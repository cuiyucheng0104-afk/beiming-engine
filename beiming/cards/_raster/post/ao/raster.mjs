// Pixel rows start at the top. Device Z follows the scene camera; metric depth is positive view-axis distance.
export function projection(camera, width, height) {
  const { near, far, isOrthographicCamera: ortho = false } = camera;
  if (![near, far].every(Number.isFinite) || near < 0 || (!ortho && near === 0) || near >= far) {
    throw new RangeError('Expected finite, ordered clip planes');
  }
  camera.updateProjectionMatrix?.();
  const m = camera.projectionMatrix?.elements ?? camera.projectionMatrix;
  const iy = m ? 1 / m[5] : Math.tan(camera.fov * Math.PI / 360);
  const ix = m ? 1 / m[0] : iy * (camera.aspect ?? width / height);
  const ox = m ? (ortho ? -m[12] : m[8]) : 0;
  const oy = m ? (ortho ? -m[13] : m[9]) : 0;
  if (!(ix > 0 && iy > 0) || ![ix, iy, ox, oy].every(Number.isFinite) || (ortho && !m)) {
    throw new RangeError('Invalid camera projection');
  }
  return { near, far, ortho, ix, iy, ox, oy, reversed: camera.reversedDepth === true || camera.reversedDepthBuffer === true };
}

export function checkEncoding(encoding) {
  if (!['device', 'linear-meters'].includes(encoding)) throw new RangeError('Unknown depth encoding');
}

export function viewDepth(d, encoding, { near, far, ortho, reversed }) {
  checkEncoding(encoding);
  if (encoding === 'linear-meters') return d > 0 && d < far ? d : far;
  const fromFar = reversed ? d : 1 - d;
  if (!(d >= 0 && d <= 1 && fromFar > 0)) return far;
  return ortho ? near + (reversed ? 1 - d : d) * (far - near) : near * far / (near + fromFar * (far - near));
}

export function viewPosition(u, v, z, p) {
  const scale = p.ortho ? 1 : z;
  return [(2 * u - 1 + p.ox) * p.ix * scale, (1 - 2 * v + p.oy) * p.iy * scale, -z];
}

export function checkTarget(color, depth, target) {
  const { width, height } = target ?? {};
  if (!target?.isRenderTarget || ![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![color, depth].every(t => t?.isTexture && t.image?.width === width && t.image?.height === height &&
        !target.textures.includes(t) && t !== target.depthTexture)) throw new RangeError('Expected matching inputs and a separate output');
}

export function withTarget(renderer, draw) {
  const before = renderer.getRenderTarget(), face = renderer.getActiveCubeFace?.(), level = renderer.getActiveMipmapLevel?.();
  const mrt = renderer.getMRT?.();
  try {
    if (mrt) renderer.setMRT(null);
    return draw();
  } finally {
    renderer.setRenderTarget(before, face, level);
    renderer.setMRT?.(mrt ?? null);
  }
}

function screenMaterial(THREE, fragmentNode) {
  const material = new THREE.NodeMaterial();
  Object.assign(material, { fragmentNode, depthWrite: false, depthTest: false, toneMapped: false, blending: THREE.NoBlending });
  return material;
}

export function screenPass(THREE, fragmentNode) {
  return new THREE.QuadMesh(screenMaterial(THREE,fragmentNode));
}

// r187 builds both the WGSL declaration and the bind-group layout from the bound texture.
export function textureBindingKey(renderer, t) {
  if (!t) return '';
  const { primarySamples } = renderer.backend.utils.getTextureSampleData(t);
  return [t.format, t.internalFormat, t.type, t.normalized, !!t.isDepthTexture, t.compareFunction,
    primarySamples, t.minFilter, t.magFilter, t.wrapS, t.wrapT, t.colorSpace,
    renderer.hasFeature('float32-filterable'), renderer.backend.compatibilityMode].join(':');
}

export function passVariant(pass, build) {
  let previous;
  return (key, ...args) => {
    if (key === previous) return;
    pass.material.fragmentNode = build(...args);
    pass.material.needsUpdate = true;
    previous = key;
  };
}

// The host may draw the composite mesh in its own scene, with an unrelated camera.
export function compositeMesh(THREE, pass, prepare) {
  const { vec4, positionLocal } = THREE.TSL;
  const object = new THREE.QuadMesh(pass.material);
  object.frustumCulled = false;
  object.material.vertexNode = vec4(positionLocal.xy, 0, 1);
  object.material.uniforms = { tInput: { value: null }, tDepth: { value: null } };
  object.onBeforeRender = renderer => {
    const { tInput, tDepth } = object.material.uniforms;
    prepare(renderer, { color: tInput.value, depth: tDepth.value, target: renderer.getRenderTarget() });
  };
  return object;
}

// Both post passes share this depth decoder. Loads are nearest even for a filterable color texture.
export function depthNodes(THREE) {
  const { uniformTexture, uniform, vec2, vec3, vec4, ivec2, textureSize, select } = THREE.TSL;
  const depth = uniformTexture(), clip = uniform(new THREE.Vector2()), lens = uniform(new THREE.Vector4());
  const ortho = uniform(false), device = uniform(false), reversed = uniform(false);
  const near = clip.x, far = clip.y;
  const load = coord => vec4(depth.load(coord).setUpdateMatrix(false));
  function unpack(uv) {
    const size = vec2(textureSize(depth));
    return load(ivec2(uv.mul(size).floor().clamp(0, size.sub(1))));
  }
  // Pass the sampled scalar by value. Inlining it into nested TSL selects
  // re-emits the same texture read in both the XY and Z paths of each tangent.
  const decode = THREE.TSL.wgslFn(`fn postViewDepth(d:f32, clip:vec2f, device:bool, ortho:bool, reversed:bool)->f32 {
    let n=clip.x; let f=clip.y;
    if (!device) { return select(f,d,d>0. && d<f); }
    let fromFar=select(1.-d,d,reversed);
    if (!(d>=0. && d<=1. && fromFar>0.)) { return f; }
    if (ortho) { return n+select(d,1.-d,reversed)*(f-n); }
    return n*f/select(f-(f-n)*d,n+d*(f-n),reversed);
  }`);
  const meters = d => decode(d,clip,device,ortho,reversed);
  function position(uv, z) {
    const xy = uv.mul(vec2(2, -2)).add(vec2(-1, 1)).add(lens.zw).mul(lens.xy);
    return vec3(xy.mul(select(ortho, 1, z)), z.negate());
  }
  function glPosition(uv,z) {
    return vec3(uv.mul(2).sub(1).add(lens.zw).mul(lens.xy).mul(select(ortho,1,z)),z.negate());
  }
  function sync(p, encoding, map) {
    clip.value.set(p.near, p.far);
    lens.value.set(p.ix, p.iy, p.ox, p.oy);
    ortho.value = p.ortho;
    reversed.value = p.reversed;
    device.value = encoding === 'device';
    depth.value = map;
  }
  return { load, unpack, meters, position, glPosition, sync, near, far, lens, ortho, device, reversed };
}

// ANGLE rasterizes this triangle bottom-up. Matching the physical rasterization
// preserves the interpolated UV at texel boundaries on both axes.
export function glDepthSampler(THREE, cam) {
  const T = THREE.TSL, geometry = new THREE.BufferGeometry(), material = screenMaterial(THREE,null);
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([-1,-1,0, 3,-1,0, -1,3,0],3));
  material.vertexNode = T.vec4(T.positionGeometry.x,T.positionGeometry.y.negate(),0,1);
  material.side = THREE.DoubleSide;
  const mesh = new THREE.Mesh(geometry,material), scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1,1,1,-1,0,1), flip = screenPass(THREE,null);
  mesh.frustumCulled = false; scene.add(mesh);
  let scratch, disposed = false;
  function axis(vertical) {
    const tex = new THREE.DataTexture(new Uint8Array(2),1,1,THREE.RGFormat);
    // r187 lowers NearestFilter/NearestFilter to floor(uv*size) + textureLoad.
    // Nearest-mipmap-nearest at explicit LOD zero emits a real point sampler.
    tex.minFilter = THREE.NearestMipmapNearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.needsUpdate = true;
    const map = T.texture(tex);
    return {
      resize(n) {
        if (n===(vertical ? tex.image.height : tex.image.width)) return;
        const data = new Uint8Array(n*2);
        for (let i=0; i<n; i++) { data[2*i]=i&255; data[2*i+1]=i>>8; }
        tex.dispose();
        tex.image = {width:vertical ? 1 : n,height:vertical ? n : 1,data};
        tex.needsUpdate = true;
      },
      index(u) {
        const uv = vertical ? T.vec2(0.5,u) : T.vec2(u,0.5);
        const bytes = map.sample(uv).level(0).rg.mul(255).round();
        return T.int(bytes.dot(T.vec2(1,256)));
      },
      dispose() { tex.dispose(); },
    };
  }
  const x = axis(false), y = axis(true), lastRow = T.uniform(0,'int'), frag = T.screenCoordinate.xy;
  return {
    mesh, frag,
    uv:T.varying(T.positionGeometry.xy.mul(0.5).add(0.5)),
    sample(at) { return cam.load(T.ivec2(x.index(at.x),lastRow.sub(y.index(at.y)))); },
    resize(w,h) { x.resize(w); y.resize(h); lastRow.value=h-1; },
    render(renderer,dest) {
      if (disposed) throw new Error('Depth sampler disposed');
      const {width,height,texture:{type,format}} = dest;
      if (!scratch || scratch.texture.type!==type || scratch.texture.format!==format) {
        scratch?.dispose();
        scratch = new THREE.RenderTarget(width,height,{type,format,depthBuffer:false,
          minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
        const src = T.texture(scratch.texture), pixel = T.ivec2(frag);
        const row = T.int(T.textureSize(src).y).sub(1).sub(pixel.y);
        flip.material.fragmentNode = src.load(T.ivec2(pixel.x,row)).setUpdateMatrix(false);
        flip.material.needsUpdate = true;
      } else scratch.setSize(width,height);
      withTarget(renderer,()=>{
        renderer.setRenderTarget(scratch); renderer.render(scene,camera);
        renderer.setRenderTarget(dest); flip.render(renderer);
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      x.dispose(); y.dispose(); scratch?.dispose(); flip.material.dispose(); geometry.dispose(); material.dispose();
    },
  };
}

const defaults = { enabled: true, radius: 1, bias: 0.03, strength: 0.9, samples: 12 };
function controls(p) {
  const within = (n, lo, hi) => Number.isFinite(n) && n >= lo && n <= hi;
  if (!['obscurance', 'hbao'].includes(p.method) || typeof p.enabled !== 'boolean' || !within(p.radius, 0.01, 10) || !within(p.bias, 0, 2) ||
      !within(p.strength, 0, 1) || !Number.isInteger(p.samples) || !within(p.samples, 1, 32)) throw new RangeError('Invalid AO controls');
  return p;
}

// One weighted obscurance sample from the original card.
export function horizonTap(delta, normal, z, radius, bias) {
  const len = Math.hypot(...normal), dd = delta.reduce((sum, v) => sum + v * v, 0);
  if (!(len > 0) || !Number.isFinite(len + dd)) return 0;
  const lift = delta.reduce((sum, v, i) => sum + v * normal[i], 0) / len - 0.0004 * z - bias;
  const t = Math.max(0, Math.min(1, (2.5 - dd / (radius * radius)) / 1.9));
  return Math.max(0, lift) / (dd + 0.02) * t * t * (3 - 2 * t);
}

/** Replay one raw half-resolution texel, before half-float storage and bilateral filtering. */
export function evaluateAOPixel({ depth, width, height, camera, depthEncoding = 'linear-meters', ...params }, x, y) {
  const p = projection(camera, width, height), c = controls({ ...defaults, method: 'obscurance', ...params });
  const w = Math.max(2, Math.floor(width/2)), h = Math.max(2, Math.floor(height/2));
  if (![width,height].every(n => Number.isSafeInteger(n) && n > 0) || depth.length !== width*height ||
      !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= w || y < 0 || y >= h) throw new RangeError('Invalid AO pixel');
  const u = (x+0.5)/w, v = (y+0.5)/h;
  const index = (s, n) => Math.min(n-1, Math.max(0, Math.floor(s*n)));
  const read = (s,t) => viewDepth(depth[index(t,height)*width + index(s,width)], depthEncoding, p);
  const surface = (s,t) => viewPosition(s,t,read(s,t),p);
  const z = read(u,v), center = viewPosition(u,v,z,p);
  const guide = p.ortho ? (p.far-z)/(p.far-p.near) : Math.min(1,p.near*(p.far/z-1)/(p.far-p.near));
  if (guide <= 1e-5) return [1,0];
  const sub = (a,b) => a.map((n,i) => n-b[i]);
  function tangent(du,dv) {
    const a = sub(surface(u+du,v+dv),center), b = sub(center,surface(u-du,v-dv));
    return Math.abs(a[2]) < Math.abs(b[2]) ? a : b;
  }
  const a = tangent(1/w,0), b = tangent(0,-1/h);
  const normal = [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
  const normalLength = Math.max(1e-20, Math.hypot(...normal)), hbao = c.method === 'hbao';
  const r = c.radius*Math.max(0.5, Math.min(5,z*0.035)), fract = n => n-Math.floor(n), f = Math.fround;
  const noise = fract(f(52.9829189*fract(f(f((x+0.5)*0.06711056)+f((h-y-0.5)*0.00583715)))));
  let sum = 0;
  for (let j=0; j<c.samples; j++) {
    const t = (j+0.5)/c.samples, angle = 2*Math.PI*(noise+(hbao ? t : 3.7*t));
    const taps = hbao ? 4 : 1;
    let horizon = 0;
    for (let k=1; k<=taps; k++) {
      const step = (hbao ? k/taps : Math.sqrt(t))*0.5*r/(p.ortho ? 1 : z);
      const s = u+Math.cos(angle)*step/p.ix, row = v-Math.sin(angle)*step/p.iy;
      if (hbao && (s < 0 || s >= 1 || row < 0 || row >= 1 || read(s,row) >= p.far)) continue;
      const delta = sub(surface(s,row),center);
      if (hbao) {
        const distance = Math.hypot(...delta);
        if (distance <= 0 || distance >= r) continue;
        const height = delta.reduce((v,d,i) => v+d*normal[i],0)/normalLength;
        const sine = Math.max(0,(height-z*0.0004-c.bias)/distance);
        sum += Math.max(0,sine-horizon)*(1-(distance/r)**2);
        horizon = Math.max(horizon,sine);
      } else {
        sum += horizonTap(delta,normal,z,r,c.bias);
      }
    }
  }
  const fade = Math.min(1, Math.max(0, (z-180)/240));
  return [1-Math.min(1,sum*(hbao ? 1 : r*1.5)/c.samples)*(1-fade*fade*(3-2*fade)),guide];
}

export function create({ THREE, camera: sceneCamera, tracks }, params = {}) {
  const { Fn, Loop, If, float, vec2, vec3, vec4, uv, uniform, uniformTexture, select, smoothstep, mix, screenCoordinate } = THREE.TSL;
  let state = controls({ ...defaults, method: 'obscurance', ...params }), disposed = false;
  const fallback = new THREE.PerspectiveCamera(params.fovYDeg ?? 40, 1, params.nearM ?? 0.1, params.farM ?? 100);
  projection(fallback, 1, 1);
  const uniforms = Object.fromEntries(Object.keys(defaults).map(k => [k, uniform(state[k], k === 'samples' ? 'int' : undefined)]));
  const { radius, bias, samples, strength, enabled } = uniforms;
  const cam = depthNodes(THREE), color = uniformTexture(), pixel = uniform(new THREE.Vector2());
  const gl = glDepthSampler(THREE,cam);
  const rt = () => new THREE.RenderTarget(1, 1, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false,
  });
  const raw = rt(), blurX = rt(), filtered = rt();
  function guide(z) {
    return select(cam.ortho, cam.far.sub(z).div(cam.far.sub(cam.near)),
      cam.near.mul(cam.far.div(z.max(1e-20)).sub(1)).div(cam.far.sub(cam.near))).saturate();
  }
  const rawNode = (hbao = state.method === 'hbao') => Fn(() => {
    const at = hbao ? vec2(gl.uv.x,gl.uv.y.oneMinus()) : gl.uv;
    const unpack = hbao ? cam.unpack : gl.sample, position = hbao ? cam.position : cam.glPosition;
    const d = unpack(at).r.toVar(), z = cam.meters(d).toVar();
    const deviceGuide = select(d.greaterThanEqual(0).and(d.lessThanEqual(1)), select(cam.reversed,d,d.oneMinus()), 0);
    const g = select(cam.device,deviceGuide,guide(z)).toVar();
    const blocked = float(0).toVar();
    If(g.greaterThan(1e-5), () => {
      const center = position(at, z).toVar();
      const surface = st => position(st,cam.meters(unpack(st).r).toVar());
      const tangent = offset => {
        const a = surface(at.add(offset)).sub(center).toVar(), b = center.sub(surface(at.sub(offset))).toVar();
        return select(a.z.abs().lessThan(b.z.abs()), a, b);
      };
      const n = tangent(vec2(pixel.x, 0)).cross(tangent(vec2(0, hbao ? pixel.y.negate() : pixel.y))).toVar();
      const normal = n.div(n.length().max(1e-20));
      const r = radius.mul(z.mul(0.035).clamp(0.5, 5)).toVar();
      const noise = gl.frag.dot(vec2(0.06711056, 0.00583715)).fract().mul(52.9829189).fract();
      Loop(samples, ({ i }) => {
        const t = float(i).add(0.5).div(float(samples)), tau = 2*Math.PI;
        const angle = noise.mul(tau).add(t.mul(tau).mul(hbao ? 1 : 3.7));
        const direction = vec2(angle.cos(),hbao ? angle.sin().negate() : angle.sin());
        const scale = r.mul(0.5).div(select(cam.ortho,1,z).max(1e-20));
        const horizon = hbao ? float(0).toVar() : null;
        function accumulate(fraction) {
          const tap = at.add(direction.mul(fraction).mul(scale).div(cam.lens.xy));
          const distance = cam.meters(unpack(tap).r).toVar();
          const delta = position(tap, distance).sub(center).toVar(), dd = delta.dot(delta);
          const lift = delta.dot(normal).sub(z.mul(0.0004)).sub(bias).max(0);
          const relative = dd.div(r.mul(r));
          if (hbao) {
            const inside = tap.x.greaterThanEqual(0).and(tap.y.greaterThanEqual(0)).and(tap.x.lessThan(1)).and(tap.y.lessThan(1));
            const sine = select(inside.and(distance.lessThan(cam.far)).and(relative.lessThan(1)), lift.div(dd.max(1e-20).sqrt()), 0);
            blocked.addAssign(sine.sub(horizon).max(0).mul(relative.oneMinus().saturate()));
            horizon.assign(horizon.max(sine));
          } else {
            const rr = r.mul(r), fade = smoothstep(rr.mul(0.6),rr.mul(2.5),dd).oneMinus();
            // The original kernel extends the edge depth while reconstructing along the requested ray.
            blocked.addAssign(lift.div(dd.add(0.02)).mul(fade));
          }
        }
        if (hbao) Loop({ start: 1, end: 5, name: 'k' }, ({ k }) => accumulate(float(k).mul(0.25)));
        else accumulate(t.sqrt());
      });
      blocked.assign(blocked.mul(hbao ? 1 : r.mul(1.5)).div(float(samples)).saturate().mul(smoothstep(180, 420, z).oneMinus()));
    });
    return vec4(blocked.oneMinus(), select(g.greaterThan(1e-5), g, 0), 0, 1);
  })();
  const blur = (input, axis) => {
    const field = uniformTexture(input);
    return screenPass(THREE, Fn(() => {
      const center = field.sample(uv()).rg, sum = center.r.mul(0.3).toVar(), weight = float(0.3).toVar();
      for (const side of [-1, 1]) for (const [j, band] of [0.22, 0.10, 0.03].entries()) {
        const tap = field.sample(uv().add(axis.mul(side * 1.35 * (j + 1)))).rg;
        const w = select(tap.g.sub(center.g).abs().lessThanEqual(center.g.mul(0.035).add(1e-7)), band, 0);
        sum.addAssign(tap.r.mul(w)); weight.addAssign(w);
      }
      return vec4(sum.div(weight), center.g, 0, 1);
    })());
  };
  const horizontal = blur(raw.texture, vec2(pixel.x, 0)), vertical = blur(blurX.texture, vec2(0, pixel.y));
  const field = uniformTexture(filtered.texture);
  const compose = () => Fn(() => {
    const base = color.load(screenCoordinate.xy).setUpdateMatrix(false), visible = field.sample(uv()).r;
    return select(enabled, vec4(base.rgb.mul(mix(1, visible, strength)).min(vec3(250)), base.a), base);
  })();
  const finish = screenPass(THREE, compose());
  const object = compositeMesh(THREE, finish, (renderer, args) => passes(renderer, args, false));
  object.name = 'post.ao';
  const bindRaw = passVariant(gl.mesh, rawNode), bindFinish = passVariant(finish, compose);
  function setState(patch) {
    if (disposed) throw new Error('AO disposed');
    const next = controls({ ...state, ...patch });
    for (const k of Object.keys(uniforms)) uniforms[k].value = next[k];
    state = next;
  }
  function passes(renderer, { color: input, depth, camera = tracks?.camera ?? sceneCamera ?? fallback,
    depthEncoding = depth?.isDepthTexture ? 'device' : 'linear-meters', target }, composeOutput) {
    if (disposed) throw new Error('AO disposed');
    checkTarget(input, depth, target); checkEncoding(depthEncoding);
    const { width, height } = target;
    if (camera === fallback) fallback.aspect = width / height;
    const p = projection(camera, width, height), w = Math.max(2, Math.floor(width/2)), h = Math.max(2, Math.floor(height/2));
    for (const layer of [raw, blurX, filtered]) {
      if ([input, depth, target.texture].includes(layer.texture)) throw new RangeError('AO target feedback');
    }
    cam.sync(p, depthEncoding, depth); gl.resize(width,height); color.value = input;
    const depthKey = textureBindingKey(renderer, depth);
    bindRaw([depthKey, state.method].join('/'));
    bindFinish(textureBindingKey(renderer, input));
    pixel.value.set(1 / w, 1 / h);
    for (const layer of [raw, blurX, filtered]) layer.setSize(w, h);
    withTarget(renderer, () => {
      gl.render(renderer,raw);
      for (const [pass, dest] of [[horizontal, blurX], [vertical, filtered]]) {
        renderer.setRenderTarget(dest); pass.render(renderer);
      }
      if (composeOutput) { renderer.setRenderTarget(target); finish.render(renderer); }
    });
    return { raw, blurX, filtered };
  }
  return { object, uniforms, setState, render: (renderer, args) => passes(renderer, args, true), dispose() {
    if (disposed) return;
    disposed = true;
    gl.dispose();
    for (const layer of [raw, blurX, filtered]) layer.dispose();
    for (const pass of [horizontal, vertical, object]) pass.material.dispose();
  } };
}
