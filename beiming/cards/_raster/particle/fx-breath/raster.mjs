import { evaluate as evaluateBreath } from '../../../particle/fx-breath/index.mjs';
import { computeMinPxClamp } from '../minpx/raster.mjs';
import { composePremultFragment } from '../premult/raster.mjs';
import { computeSoftDepthFade, linearizeDeviceDepth } from '../soft/raster.mjs';

const HOT = [4.2, 2.3, 0.7], MID = [3, 0.62, 0.06], COOL = [0.9, 0.06, 0.015];
const SMOKE = [0.18, 0.14, 0.12];

function bad(name) {
  return Object.assign(new TypeError('Invalid ' + name), { code: 'usage.bad-argument' });
}

function number(value, name, min = -Infinity, max = Infinity) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value)) || value < min || value > max) throw bad(name);
  return value;
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Linear premultiplied RGBA at a pixel center, offset in physical pixels from the projected center. */
export function evaluateBreathPixel({
  offsetPx = [0, 0], worldSize, depth, weight, life, minPx = 1.25, alphaOcc = 0.15,
  camera, viewportHeight = 1080, pxK, deviceDepth, softnessM = 3,
  near = camera?.near ?? 0.3, far = camera?.far ?? 4000, reversedDepth = camera?.reversedDepth ?? false,
} = {}) {
  number(worldSize, 'worldSize', 0);
  number(weight, 'weight', 0);
  number(life, 'life', 0, 1);
  number(alphaOcc, 'alphaOcc', 0, 1);
  if (!(number(depth, 'depth') > 0) || !(number(minPx, 'minPx') > 0)
    || !(number(softnessM, 'softnessM') > 0)) throw bad('particle dimensions');
  if (!Array.isArray(offsetPx) || offsetPx.length !== 2) throw bad('offsetPx');
  const radius = Math.hypot(number(offsetPx[0], 'offsetPx'), number(offsetPx[1], 'offsetPx'));
  const projection = camera?.isOrthographicCamera ? 'orthographic' : 'perspective';
  const fade = deviceDepth == null ? 1 : computeSoftDepthFade(
    linearizeDeviceDepth(deviceDepth, near, far, projection, reversedDepth), depth, softnessM,
  );
  if (worldSize === 0 || weight === 0) return [0, 0, 0, 0];
  const factor = pxK ?? computeMinPxClamp({ worldSize, depth, minPx, camera, viewportHeight }).pxK;
  const perPixel = number(factor, 'pxK') * (projection === 'orthographic' ? 1 : Math.max(depth, 1e-4));
  if (!(number(perPixel, 'pixel footprint') > 0)) throw bad('pixel footprint');
  const width = Math.max(worldSize, minPx * perPixel);
  // Locked fx.breath/minpx parity: the 1 px draw floor does not enter the area ratio, even for minPx < 1.
  const diameter = Math.max(1, width / Math.max(perPixel, 1e-5));
  const w = (1 - smoothstep(0, 1, 2 * radius / diameter)) * weight
    * (worldSize / Math.max(width, 1e-8)) ** 2 * fade;
  const first = smoothstep(0, 0.3, life), last = smoothstep(0.3, 0.85, life);
  const emit = HOT.map((hot, i) => ((hot + (MID[i] - hot) * first) * (1 - last) + COOL[i] * last) * w);
  return composePremultFragment(emit, SMOKE, Math.min(1, alphaOcc * w * smoothstep(0.3, 0.9, life)));
}

function softFade(T, map, viewZ, { uRes, uNear, uFar, uSoftness }) {
  if (!map) return T.float(1);
  return T.Fn(() => {
    const uv = T.screenCoordinate.div(uRes);
    const dimensions = T.textureSize(map, 0).toVar();
    const coords = T.ivec2(uv.mul(T.vec2(dimensions))).clamp(T.ivec2(0), T.ivec2(dimensions).sub(1));
    // r187 emits mip zero for a single-sampled texture, sample zero for an MSAA depth attachment.
    const d = map.load(coords).setUpdateMatrix(false).r.toVar();
    const projection = T.cameraProjectionMatrix;
    const reversed = projection.element(2).z.greaterThan(0);
    const ortho = projection.element(3).w.equal(1);
    const nearWeight = T.select(reversed, d, d.oneMinus()).toVar();
    const farWeight = T.select(reversed, d.oneMinus(), d).toVar();
    const denominator = nearWeight.mul(uFar).add(farWeight.mul(uNear));
    const sceneDepth = T.select(ortho, nearWeight.mul(uNear).add(farWeight.mul(uFar)),
      uFar.mul(uNear.div(T.select(ortho, 1, denominator))));
    return sceneDepth.add(viewZ).div(uSoftness).saturate();
  })();
}

function checkMap(map, THREE) {
  if (map === null) return;
  if (!map?.isTexture || map.compareFunction != null || map.isCubeTexture
    || map.isArrayTexture || map.isDataArrayTexture || map.isCompressedArrayTexture
    || map.is3DTexture || map.isData3DTexture || map.isVideoTexture) throw bad('tDepth');
  const { type, format, internalFormat } = map;
  let gpuFormat;
  if (map.isDepthTexture) {
    if (format === THREE.DepthFormat) {
      if (type === THREE.FloatType) gpuFormat = 'depth32float';
      if (type === THREE.UnsignedIntType) gpuFormat = 'depth24plus';
      if (type === THREE.UnsignedShortType) gpuFormat = 'depth16unorm';
    } else if (format === THREE.DepthStencilFormat) {
      if (type === THREE.FloatType) gpuFormat = 'depth32float-stencil8';
      if (type === THREE.UnsignedInt248Type) gpuFormat = 'depth24plus-stencil8';
    }
  } else {
    const channels = format === THREE.RGBAFormat ? 'rgba' : format === THREE.RGFormat ? 'rg' : format === THREE.RedFormat ? 'r' : '';
    const bits = type === THREE.HalfFloatType ? 16 : type === THREE.FloatType ? 32 : 0;
    if (channels && bits) gpuFormat = channels + bits + 'float';
  }
  if (!gpuFormat || (internalFormat != null && internalFormat !== gpuFormat)) throw bad('tDepth texture format');
}

function pixelFactor(camera, height) {
  if (!camera?.projectionMatrix || camera.isCamera) {
    return computeMinPxClamp({ worldSize: 1, depth: 1, viewportHeight: height, camera: camera?.isCamera ? camera : undefined }).pxK;
  }
  // The locked evaluator also accepts camera matrices as column-major arrays.
  const projection = camera.projectionMatrix.elements ?? camera.projectionMatrix;
  const scaleY = Math.abs(projection[5]);
  if (!Number.isFinite(scaleY) || scaleY === 0) throw bad('camera projection');
  return 2 / (height * scaleY);
}

// Track the active camera until a host assigns the corresponding legacy uniform.
function cameraUniform(T, read) {
  const node = T.uniform(read());
  let override;
  Object.defineProperty(node, 'value', {
    get: () => override ?? read(),
    set: value => { override = number(value, 'camera uniform', 0); },
  });
  return node;
}

export function create(ctx, params = {}) {
  const THREE = ctx?.THREE, T = ctx?.TSL ?? THREE?.TSL;
  if (!THREE?.MeshBasicNodeMaterial || !T?.uniform) throw bad('raster context');
  const spec = { count: 64, drag: 2.6, ...params?.spec };
  const count = number(spec.count, 'spec.count', 1, 4096);
  number(spec.drag, 'spec.drag', 1e-4, 50);
  if (!Number.isInteger(count)) throw bad('spec.count');
  for (const key of ['mouth', 'direction']) {
    if (spec[key] == null) continue;
    if (!Array.isArray(spec[key]) || spec[key].length !== 3) throw bad(key);
    for (const v of spec[key]) number(v, key);
  }
  const softness = number(spec.softnessM ?? 3, 'spec.softnessM', 0.01, 100);
  const minPx = number(spec.minPx ?? 1.25, 'spec.minPx', 0.25, 16);
  const size = ctx.size ?? [1920, 1080];
  if (!Array.isArray(size) || size.length !== 2) throw bad('size');
  for (const v of size) if (!(number(v, 'size') > 0)) throw bad('size');
  const initialDepth = ctx.depthTexture ?? null;
  checkMap(initialDepth, THREE);
  let camera = ctx.camera, pxK = pixelFactor(camera, size[1]);
  function frame(f, sub) {
    const matrix = camera?.matrixWorldInverse, projection = camera?.projectionMatrix;
    return evaluateBreath({ fps: ctx.fps, size, camera: {
      matrixWorldInverse: matrix?.elements ?? matrix, projectionMatrix: projection?.elements ?? projection,
    } }, { spec }, f, sub);
  }
  const first = frame(0, 0);
  const uniforms = {
    uNear: cameraUniform(T, () => camera?.near ?? 0.3), uFar: cameraUniform(T, () => camera?.far ?? 4000),
    uRes: T.uniform(new THREE.Vector2(...size)), uPxK: cameraUniform(T, () => pxK),
    uMinPx: T.uniform(minPx), uSoftness: T.uniform(softness), uAlphaOcc: T.uniform(0.15),
  };

  const geometry = new THREE.InstancedBufferGeometry().copy(new THREE.PlaneGeometry(1, 1));
  function attribute(name, width) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(count * width), width);
    geometry.setAttribute(name, attr.setUsage(THREE.DynamicDrawUsage));
    return attr;
  }
  const center = attribute('aCenter', 3), sizes = attribute('aSize', 1);
  const weights = attribute('aWeight', 1), lives = attribute('aLife', 1);
  function upload({ particles }) {
    geometry.instanceCount = particles.length;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      center.setXYZ(i, ...p.world);
      sizes.setX(i, p.sizeM);
      weights.setX(i, p.weight);
      lives.setX(i, p.lifeNorm);
    }
    for (const attr of [center, sizes, weights, lives]) attr.needsUpdate = true;
  }
  upload(first);

  const mv = T.modelViewMatrix.mul(T.vec4(T.attribute('aCenter', 'vec3'), 1));
  const clip = T.cameraProjectionMatrix.mul(mv);
  const worldSize = T.attribute('aSize', 'float');
  const perPixel = clip.w.max(1e-4).mul(uniforms.uPxK);
  const width = worldSize.max(uniforms.uMinPx.mul(perPixel));
  const energy = T.varying(worldSize.div(width.max(1e-8)).saturate().pow(2));
  const diameter = width.div(perPixel.max(1e-5)).max(1);
  const offset = T.positionGeometry.xy.mul(2).mul(diameter).div(T.viewportSize).mul(clip.w);
  const radial = T.smoothstep(0, 1, T.uv().mul(2).sub(1).length()).oneMinus();
  const viewZ = T.varying(mv.z), weight = T.varying(T.attribute('aWeight', 'float'));
  const life = T.varying(T.attribute('aLife', 'float'));
  const hot = T.mix(T.vec3(...HOT), T.vec3(...MID), T.smoothstep(0, 0.3, life));
  const emit = T.mix(hot, T.vec3(...COOL), T.smoothstep(0.3, 0.85, life));
  function fragment(map) {
    const w = radial.mul(weight).mul(energy).mul(softFade(T, map, viewZ, uniforms));
    const alpha = uniforms.uAlphaOcc.mul(w).mul(T.smoothstep(0.3, 0.9, life)).saturate();
    return T.vec4(emit.mul(w).add(T.vec3(...SMOKE).mul(alpha)), alpha);
  }
  const material = new THREE.MeshBasicNodeMaterial({
    vertexNode: clip.add(T.vec4(offset, 0, 0)), fragmentNode: fragment(null),
    transparent: true, premultipliedAlpha: true, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
    depthTest: false, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, fog: false, toneMapped: false,
  });
  material.setupPremultipliedAlpha = (_builder, output) => output;
  let disposed = false, binding = null, layout = '';
  function bindDepth(map, renderer) {
    if (disposed) throw bad('disposed particle');
    checkMap(map, THREE);
    const samples = map && (renderer?.backend.utils.getTextureSampleData(map).primarySamples
      ?? (map.isDepthTexture ? map.renderTarget?.samples || 1 : 1));
    // Borrowed prepasses change format by replacement or by target.dispose(), reconfiguration and redraw.
    // r187 advances the attachment version on allocation, including recreation with the same Three texture.
    const next = map ? [map.renderTarget ? map.id : '', map.renderTarget ? map.version : '',
      map.isDepthTexture === true, map.type, map.format, map.internalFormat, map.normalized, map.minFilter, map.magFilter, samples].join('/') : '';
    if (next !== layout) {
      // A new node gives r187 a new pipeline key even if only this texture's sample count changed.
      binding = map ? T.uniformTexture(map) : null;
      material.fragmentNode = fragment(binding);
      material.needsUpdate = true;
      layout = next;
    } else if (binding) binding.value = map;
  }
  uniforms.tDepth = { get value() { return binding?.value ?? null; }, set value(map) { bindDepth(map); } };
  material.uniforms = uniforms;
  bindDepth(initialDepth);

  const points = new THREE.Mesh(geometry, material), group = new THREE.Group();
  points.name = 'fx.breath.points';
  points.frustumCulled = false;
  group.name = 'fx.breath';
  group.add(points);
  const viewport = new THREE.Vector4(), lastSize = uniforms.uRes.value.clone();
  points.onBeforeRender = (renderer, _scene, activeCamera) => {
    const target = renderer.getRenderTarget() ?? renderer.getOutputRenderTarget();
    const map = uniforms.tDepth.value;
    if (map && target && (target.depthTexture === map || target.textures.includes(map))) {
      throw bad('tDepth: sample an independent prepass, outside the active render target');
    }
    const height = target ? target.viewport.w : renderer.getViewport(viewport).w * renderer.getPixelRatio();
    pxK = pixelFactor(activeCamera, height);
    camera = activeCamera;
    if (uniforms.uRes.value.equals(lastSize)) {
      if (target) lastSize.set(target.width, target.height);
      else renderer.getDrawingBufferSize(lastSize);
      uniforms.uRes.value.copy(lastSize);
    }
    bindDepth(map, renderer);
  };
  return {
    object: group, points, material, uniforms, entities: { plume: { object: group, root: true } },
    apply(f, sub = 0) {
      if (disposed) throw bad('disposed particle');
      upload(frame(f, sub));
    },
    meta(f) { return { readings: frame(f, 0).readings }; },
    dispose() {
      if (disposed) return;
      disposed = true;
      points.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
