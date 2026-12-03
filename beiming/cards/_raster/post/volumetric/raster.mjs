// One quarter-size texel stores signed inscattering and the metric end-depth guide.
import { checkEncoding, checkTarget, compositeMesh, depthNodes, passVariant, projection, screenPass, textureBindingKey, withTarget } from '../ao/raster.mjs';

function settings({ enabled = true, steps = 14, intensity = 1, beamGain = 7, mode = 'correction', extinction = 0, anisotropy = 0 } = {}) {
  if (typeof enabled !== 'boolean' || !Number.isInteger(steps) || steps < 0 || steps > 128 ||
      ![intensity, beamGain, extinction, anisotropy].every(Number.isFinite) || intensity < 0 ||
      beamGain < 0 || beamGain > 64 || extinction < 0 || extinction > 10 || Math.abs(anisotropy) > 0.95 ||
      !['standalone', 'correction'].includes(mode)) throw new RangeError('Invalid volumetric controls');
  return { enabled, steps, intensity, beamGain, mode, extinction, anisotropy };
}

function vector(v, length, name) {
  if (!v || v.length !== length || !Array.from(v).every(Number.isFinite)) throw new RangeError('Invalid ' + name);
  return v;
}

function cameraData(frame, camera, width, height) {
  let lens = camera;
  if (!camera) {
    const focal = vector(frame.inverseFocal, 2, 'inverseFocal');
    if (focal.some(v => v <= 0)) throw new RangeError('Invalid inverse focal length');
    lens = { near: frame.near ?? 0.1, far: frame.far ?? 1e10,
      fov: Math.atan(focal[1]) * 360 / Math.PI, aspect: focal[0] / focal[1] };
  }
  const proj = projection(lens, width, height);
  camera?.updateWorldMatrix?.(true, false);
  return { proj, matrix: vector(camera?.matrixWorld?.elements ?? frame.cameraWorld, 16, 'camera world matrix') };
}

// CPU quadrature of one world-space ray. The light field returns visible light minus the fog baseline.
export function integrateRay({ origin, ray, end, jitter, sunDirection = [0, 0, -1], source = () => 1 }, params) {
  const { enabled, steps, intensity, extinction, anisotropy: g } = settings(params);
  vector(origin, 3, 'origin'); vector(ray, 3, 'ray'); vector(sunDirection, 3, 'sunDirection');
  const meters = Math.hypot(...ray), sunLength = Math.hypot(...sunDirection);
  if (!meters || !sunLength || !Number.isFinite(end) || end < 0 || !(jitter >= 0 && jitter < 1)) throw new RangeError('Invalid ray');
  if (!enabled || !steps || !intensity || !end) return 0;
  const cosine = ray.reduce((s, v, k) => s + v * sunDirection[k], 0) / (meters * sunLength);
  const phase = (1 - g*g) / (1 + g*g - 2*g*Math.max(-1, Math.min(1, cosine)))**1.5;
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + jitter) / steps, z = end * t * (0.35 + 0.65 * t);
    const point = origin.map((v, k) => v + z * ray[k]);
    sum += source(point) * (0.1 + Math.exp(-0.03 * Math.max(0, point[1]))) *
      (0.35 + 1.3 * t) * Math.exp(-extinction * z * meters);
  }
  return sum * phase * end * (0.004 / steps) * intensity;
}

export function create({ THREE, camera: sceneCamera }, params = {}) {
  const p = settings(params), active = p.enabled && p.steps > 0 && p.intensity > 0;
  const { Fn, Loop, float, vec2, vec4, ivec2, uv, uniform, uniformTexture, select, smoothstep, mix, screenCoordinate, textureSize } = THREE.TSL;
  const cam = depthNodes(THREE), world = uniform(new THREE.Matrix4()), light = uniform(new THREE.Vector3());
  const sun = uniform(new THREE.Vector3(0, 0, -1)), skyDepth = uniform(1), color = uniformTexture();
  const shadowMap = uniformTexture(), shadowMatrix = uniform(new THREE.Matrix4()), cloudMap = uniformTexture();
  const slope = uniform(new THREE.Vector2()), azimuth = uniform(new THREE.Vector2()), offset = uniform(new THREE.Vector2());
  const storm = uniform(new THREE.Vector4()), radii = uniform(new THREE.Vector2()), field = uniform(new THREE.Vector4());
  const segments = Array.from({ length: 6 }, () => uniform(new THREE.Vector4()));
  const shaft = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false });
  const low = uniformTexture(shaft.texture), fullSize = uniform(new THREE.Vector2()), lowSize = uniform(new THREE.Vector2());
  let frame, disposed = false;
  const baseline = p.mode === 'correction' ? 1 : 0;
  function scatter(point, shadow, packed, clouds) {
    let vis = float(1);
    if (shadow) {
      const q = shadowMatrix.mul(vec4(point, 1)).xyz, st = vec2(q.x, q.y.oneMinus()), size = vec2(textureSize(shadowMap));
      const d = vec4(shadowMap.load(ivec2(st.mul(size).clamp(0, size.sub(1)))).setUpdateMatrix(false));
      const stored = packed ? d.dot(vec4(255/256,255/65536,255/16777216,1/16777216)) : d.r;
      const inside = q.x.greaterThan(0).and(q.y.greaterThan(0)).and(q.x.lessThan(1)).and(q.y.lessThan(1)).and(q.z.lessThan(1));
      vis = select(inside.and(q.z.sub(0.0015).greaterThan(stored)), 0, 1);
    }
    if (!clouds) return vis.sub(baseline);
    const ground = point.xz.sub(point.y.mul(slope)), tileUV = ground.mul(field.x).add(offset).fract();
    const tile = cloudMap.sample(vec2(tileUV.x, tileUV.y.oneMinus())).level(0);
    const rough = tile.g.sub(0.5).mul(70), direct = mix(1, tile.r, field.y), rim = tile.b.mul(field.y);
    const distance = seg => {
      const a = ground.sub(seg.xy), v = seg.zw.sub(seg.xy);
      return a.sub(v.mul(a.dot(v).div(v.dot(v).max(0.001)).saturate())).length();
    };
    const gap = start => distance(segments[start]).min(distance(segments[start+1])).min(distance(segments[start+2]));
    const closure = smoothstep(radii.sub(14), radii.add(14), vec2(gap(0), gap(3)).add(rough.mul(0.45)));
    const hole = closure.x.min(closure.y).oneMinus();
    const layer = storm.y.mul(smoothstep(storm.x.sub(field.w), storm.x.add(field.w), ground.y.add(rough)).oneMinus())
      .mul(smoothstep(field.z.sub(9), field.z.add(9), point.y.add(rough.mul(0.3))).oneMinus());
    const dusk = storm.w.mul(smoothstep(storm.z.sub(20), storm.z.add(20), ground.dot(azimuth).add(rough)));
    const daylight = direct.mul(layer.mul(hole.oneMinus()).oneMinus()).mul(dusk.oneMinus());
    return daylight.mul(vis.mul(rim.mul(4.5).add(1)).sub(baseline)).add(vis.mul(p.beamGain).mul(direct).mul(hole).mul(layer));
  }
  function distanceAt(st, hasHitMask) {
    const d = cam.unpack(st);
    const inRange = d.r.greaterThanEqual(0).and(d.r.lessThan(skyDepth));
    // RedFormat loads a scalar in r187. Only RGBA captures store a separate hit flag.
    const hit = hasHitMask ? inRange.and(d.a.greaterThan(0)) : inRange;
    return select(cam.device, cam.meters(d.r), select(hit, d.r, cam.far));
  }
  function march(shadow, packed, clouds, hasHitMask) {
    return Fn(() => {
      const at = uv(), pixel = fullSize.reciprocal(), guide = float(0).toVar();
      for (const x of [-1, 1]) for (const y of [-1, 1]) guide.assign(guide.max(distanceAt(at.add(pixel.mul(vec2(x, y))), hasHitMask)));
      const end = select(guide.greaterThanEqual(skyDepth), 110, guide.min(240)).toVar();
      const originView = cam.position(at, float(0)), dirView = cam.position(at, float(1)).sub(originView);
      const origin = world.mul(vec4(originView, 1)).xyz, ray = world.mul(vec4(dirView, 0)).xyz;
      const meters = ray.length(), g = p.anisotropy, cosine = ray.dot(sun).div(meters.max(1e-20)).clamp(-1, 1);
      const phase = float(1-g*g).div(float(1+g*g).sub(cosine.mul(2*g)).pow(1.5));
      const frag = vec2(screenCoordinate.x, lowSize.y.sub(screenCoordinate.y));
      const jitter = frag.dot(vec2(0.06711056, 0.00583715)).fract().mul(52.9829189).fract();
      const sum = float(0).toVar();
      Loop(p.steps, ({ i }) => {
        const t = float(i).add(jitter).div(p.steps), z = end.mul(t).mul(t.mul(0.65).add(0.35));
        const point = origin.add(ray.mul(z)).toVar(), density = point.y.max(0).mul(-0.03).exp().add(0.1);
        const trans = z.mul(meters).mul(-p.extinction).exp();
        sum.addAssign(scatter(point, shadow, packed, clouds).mul(density).mul(t.mul(1.3).add(0.35)).mul(trans));
      });
      return vec4(sum.mul(phase).mul(end).mul(0.004 * p.intensity / p.steps), guide, 0, 1);
    })();
  }
  const marcher = screenPass(THREE, null);
  function compose(hasHitMask) {
    return Fn(() => {
      const base = color.load(screenCoordinate.xy).setUpdateMatrix(false);
      if (!active) return base;
      const guide = distanceAt(uv(), hasHitMask), pos = uv().mul(lowSize).sub(0.5), f = pos.fract();
      const sum = float(0).toVar(), total = float(0).toVar();
      for (const x of [0, 1]) for (const y of [0, 1]) {
        const idx = pos.floor().add(vec2(x, y)).clamp(0, lowSize.sub(1)), sample = low.load(ivec2(idx)).setUpdateMatrix(false);
        const spatial = (x ? f.x : f.x.oneMinus()).mul(y ? f.y : f.y.oneMinus());
        const w = select(sample.g.sub(guide).abs().lessThanEqual(guide.mul(0.035).add(1e-5)), spatial, 0);
        sum.addAssign(w.mul(sample.r)); total.addAssign(w);
      }
      return vec4(base.rgb.add(light.mul(base.a).mul(sum.div(total.max(1e-10)))).max(0), base.a);
    })();
  }
  const finish = screenPass(THREE, compose());
  const bindMarch = passVariant(marcher, march), bindFinish = passVariant(finish, compose);
  const object = compositeMesh(THREE, finish, (renderer, args) => passes(renderer, args, false));
  object.name = 'post.volumetric';

  function setFrame(next) {
    if (disposed) throw new Error('Volumetric disposed');
    const { shadow, clouds } = next;
    vector(next.lightColor, 3, 'lightColor');
    if (p.anisotropy || next.sunDirection) {
      vector(next.sunDirection, 3, 'sunDirection');
      if (!Math.hypot(...next.sunDirection)) throw new RangeError('Zero sun direction');
    }
    if (next.skyDepth !== undefined && !(Number.isFinite(next.skyDepth) && next.skyDepth > 0)) throw new RangeError('Invalid sky depth');
    if (shadow !== null) {
      if (!shadow?.texture?.isTexture) throw new TypeError('Supply a shadow texture or null');
      vector(shadow.matrix?.elements ?? shadow.matrix, 16, 'shadow matrix');
    }
    if (clouds) {
      if (!clouds.texture?.isTexture) throw new TypeError('Missing cloud texture');
      for (const [k,n] of [['slope',2],['azimuth',2],['offset',2],['radii',2],['storm',4],['segments',24]]) vector(clouds[k], n, k);
      vector([clouds.frequency, clouds.cover, clouds.ceiling, clouds.edge], 4, 'cloud settings');
      if (!(clouds.edge > 0)) throw new RangeError('Invalid cloud edge');
    }
    const camera = next.camera ?? sceneCamera;
    cameraData(next, camera, 1, 1);
    frame = { ...next, camera };
    light.value.fromArray(next.lightColor);
    if (next.sunDirection) sun.value.fromArray(next.sunDirection).normalize();
    if (shadow) shadowMatrix.value.fromArray(shadow.matrix.elements ?? shadow.matrix);
    if (clouds) {
      for (const [node, data] of [[slope, clouds.slope], [azimuth, clouds.azimuth], [offset, clouds.offset], [radii, clouds.radii], [storm, clouds.storm]]) node.value.fromArray(data);
      for (const [i, node] of segments.entries()) node.value.fromArray(clouds.segments, i * 4);
      field.value.set(clouds.frequency, clouds.cover, clouds.ceiling, clouds.edge);
    }
  }
  function passes(renderer, { color: input, depth, target, camera = frame?.camera,
    depthEncoding = depth?.isDepthTexture ? 'device' : 'linear-meters' }, composeOutput) {
    if (disposed) throw new Error('Volumetric disposed');
    checkTarget(input, depth, target); checkEncoding(depthEncoding);
    if ([input, depth, target.texture].includes(shaft.texture)) throw new RangeError('Volumetric target feedback');
    const colorKey = textureBindingKey(renderer, input);
    if (active) {
      if (!frame) throw new Error('Call setFrame before rendering');
      const { width, height } = target;
      const { shadow, clouds } = frame;
      const { proj, matrix } = cameraData(frame, camera, width, height);
      world.value.fromArray(matrix); cam.sync(proj, depthEncoding, depth);
      skyDepth.value = Math.min(frame.skyDepth ?? proj.far, proj.far);
      fullSize.value.set(width, height);
      lowSize.value.set(Math.max(2, Math.floor(width/4)), Math.max(2, Math.floor(height/4)));
      shaft.setSize(lowSize.value.x, lowSize.value.y);
      const hasHitMask = depth.format === THREE.RGBAFormat;
      const depthKey = textureBindingKey(renderer, depth);
      if (shadow) shadowMap.value = shadow.texture;
      if (clouds) cloudMap.value = clouds.texture;
      const key = [depthKey, textureBindingKey(renderer, shadow?.texture), !!shadow?.packed, textureBindingKey(renderer, clouds?.texture)].join('/');
      bindMarch(key, !!shadow, !!shadow?.packed, !!clouds, hasHitMask);
      bindFinish([colorKey, depthKey].join('/'), hasHitMask);
    } else {
      bindFinish(colorKey, false);
    }
    color.value = input;
    withTarget(renderer, () => {
      if (active) { renderer.setRenderTarget(shaft); marcher.render(renderer); }
      if (composeOutput) { renderer.setRenderTarget(target); finish.render(renderer); }
    });
    return shaft;
  }
  return { object, setFrame, render: (renderer, args) => passes(renderer, args, true), dispose() {
    if (disposed) return;
    disposed = true;
    shaft.dispose(); marcher.material.dispose(); object.material.dispose();
  } };
}
