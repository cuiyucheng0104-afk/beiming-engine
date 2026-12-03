import { DEFAULT_GRADE_PARAMS, evaluate } from '../../../post/grade-cl/comp.mjs';
import { checkFrame, checkRange, checkSize, finiteChannel, fullscreen } from '../hdr-chain/raster.mjs';
import { bilinear, lensNodes, lensUniforms, writeLensUniforms } from '../lens-fx/raster.mjs';

const bounds = {
  exposure: [0,16], bloom: [0,1], god: [0,4], caBase: [0,0.05], vignette: [0,1], flash: [0,8],
  fade: [0,1], shake: [0,8], kick: [0,4], fringe: [0,2], saturation: [0,2], contrast: [0,1],
  gamma: [1,3], grain: [0,0.2], time: [-Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER],
};
// Event envelopes accumulate after the card's authored parameter ranges are checked.
const stateBounds = {
  ...bounds, exposure: [0,Infinity], god: [0,Infinity],
  flash: [-Infinity,Infinity], shake: [-Infinity,Infinity], kick: [-Infinity,Infinity],
};
const vectors = ['shadowTint','highlightTint','shaftColor','ring','ringShape'];

function settings(patch = {}, base = DEFAULT_GRADE_PARAMS, limits = stateBounds) {
  const { ca, lens, ao, shaft, white, ...fields } = patch;
  if (ao !== undefined) checkRange('ao',ao,0,1);
  if (shaft !== undefined) checkRange('shaft',shaft,0,Infinity);
  if (white !== undefined) checkRange('white',white,-Infinity,Infinity);
  if (lens?.fringe !== undefined) checkRange('lens.fringe',lens.fringe,0,1);
  const p = { ...base, ...fields };
  if (fields.caBase === undefined) p.caBase = ca === undefined ? base.caBase : ca;
  const optics = lens ?? fields;
  for (const key of ['kick','fringe','ring']) p[key] = optics[key] === undefined ? base[key] : optics[key];
  const ring = p.ring;
  if (ring && typeof ring === 'object' && !Array.isArray(ring)) {
    const degrees = ring.angleDeg ?? 0;
    if (!Number.isFinite(degrees)) throw new RangeError('ring angleDeg must be finite');
    const angle = degrees * (Math.PI / 180);
    p.ring = [ring.x ?? 0.5, ring.y ?? 0.5, ring.radius ?? 0, ring.strength ?? 0];
    p.ringShape = [ring.squash ?? 1, Math.cos(angle), Math.sin(angle), ring.width ?? 0.05];
  }
  for (const [key, [lo,hi]] of Object.entries(limits)) checkRange(key,p[key],lo,hi);
  for (const key of vectors) {
    const isRing = key.startsWith('ring'), length = isRing ? 4 : 3;
    if (!Array.isArray(p[key]) || p[key].length !== length) throw new TypeError(key + ' size');
    const limit = isRing ? Infinity : 65504;
    p[key] = Array.from(p[key], v => { checkRange(key,v,-limit,limit); return v; });
  }
  if (p.ring[2] < 0 || p.ring[3] < 0 || p.ringShape[0] <= 0 || p.ringShape[3] <= 0) throw new RangeError('ring shape');
  if (p.useLensFx !== null && typeof p.useLensFx !== 'boolean') throw new TypeError('useLensFx');
  if (!['hash','triangular','none'].includes(p.ditherMode)) throw new RangeError('ditherMode');
  if (p.origin !== 'top-left') throw new RangeError('expected top-left texture rows');
  return p;
}

/** Returns display-encoded RGBA bytes using the same CPU compositor as the locked card. */
export function evaluateGrade(inputs, params, size) {
  checkSize(...size);
  const layers = {};
  for (const key of ['color','bloom','god','shaft']) {
    const layer = inputs[key];
    if (layer == null && key !== 'color') continue;
    const data = layer?.data ?? layer, w = layer?.width ?? size[0], h = layer?.height ?? size[1];
    checkSize(w,h);
    const channels = data?.length / (w*h);
    if (!(data instanceof Float32Array || data instanceof Float64Array) || ![1,3,4].includes(channels)
      || (layer.channels !== undefined && layer.channels !== channels)) {
      throw new TypeError(key + ' must contain tightly packed HDR pixels');
    }
    // Bound each source texel to the chain's signed binary16 range before filtering or exposure.
    const clean = data.every(v => Math.abs(v) <= 65504) ? data
      : data.map(v => Number.isFinite(v) ? Math.max(-65504, Math.min(65504, v)) : 0);
    layers[key] = { width:w, height:h, channels, data:clean };
  }
  return evaluate(layers, settings(params), size);
}

function aces(T, rgb) {
  const matrix = (v, rows) => T.vec3(...rows.map(row => v.dot(T.vec3(...row))));
  const v = matrix(rgb.div(0.6), [[0.59719,0.35458,0.04823],[0.076,0.90834,0.01566],[0.0284,0.13383,0.83777]]);
  const fit = v.mul(v.add(0.0245786)).sub(0.000090537)
    .div(v.mul(v.mul(0.983729).add(0.432951)).add(0.238081));
  return matrix(fit, [[1.60475,-0.53108,-0.07367],[-0.10208,1.10813,-0.00605],[-0.00327,-0.07276,1.07602]]).clamp();
}

export function create({ THREE }, params = {}) {
  let current = settings(params,DEFAULT_GRADE_PARAMS,bounds);
  const T = THREE.TSL, lens = lensUniforms(THREE);
  const uniforms = Object.fromEntries(Object.keys(bounds).map(key => [key,T.uniform(current[key])]));
  for (const key of ['shadowTint','highlightTint','shaftColor']) uniforms[key] = T.uniform(new THREE.Vector3());
  uniforms.triangular = T.uniform(false);
  function sync(p) {
    const fx = p.useLensFx ?? (p.fringe > 0 || p.ring[3] > 0 || p.kick > 1e-4 || p.shake > 0.075);
    const [squash,cos,sin,width] = p.ringShape;
    writeLensUniforms(lens, {
      center: [0.5,0.5], ring: [p.ring[0],p.ring[1],p.ring[2],fx ? p.ring[3] : 0],
      shape: [Math.max(squash,1e-4),cos,sin,Math.max(width,1e-4)], kick: p.kick, active: true,
      ca: p.caBase + (fx ? Math.min(p.shake*0.02,0.0015)+0.004*p.fringe : Math.min(p.shake*0.02+p.kick*0.012,0.010)),
      smear: fx ? Math.max(0,Math.min(p.kick-0.2,1.4))*0.020 : 0,
    });
    for (const key of Object.keys(bounds)) uniforms[key].value = p[key];
    for (const key of ['shadowTint','highlightTint','shaftColor']) uniforms[key].value.fromArray(p[key]);
    uniforms.time.value = p.time - Math.floor(p.time);
    uniforms.grain.value = p.ditherMode === 'none' ? 0 : p.grain;
    uniforms.triangular.value = p.ditherMode === 'triangular';
  }
  sync(current);

  const black = new THREE.DataTexture(new Uint8Array(4),1,1);
  black.needsUpdate = true;
  const layers = Object.fromEntries(['bloom','god','shaft'].map(key => [key,T.uniformTexture(black)]));
  const u = uniforms;
  const clean = T.Fn(([v]) => T.vec4(finiteChannel(T,v.r),finiteChannel(T,v.g),finiteChannel(T,v.b),1).clamp(-65504,65504))
    .setLayout({name:'gradeCleanTexel',type:'vec4',inputs:[{name:'pixel',type:'vec4'}]});
  const pass = fullscreen(THREE, 'post.grade-cl', input => {
    const { color, uv, r2 } = lensNodes(T,input,lens,clean);
    const coord = uv.flipY(), bloom = bilinear(T,layers.bloom,coord,clean).rgb, god = bilinear(T,layers.god,coord,clean).rgb;
    const step = T.vec2(4).div(T.screenSize);
    let shaft = T.float(0);
    for (const x of [-1,1]) for (const y of [-1,1]) {
      shaft = shaft.add(bilinear(T,layers.shaft,coord.add(step.mul(T.vec2(x,y))),clean).r);
    }
    let rgb = T.mix(color.rgb,bloom,u.bloom).add(god.mul(u.god).mul(T.vec3(1,0.72,0.46)))
      .add(shaft.mul(0.25).mul(u.shaftColor)).max(0).add(bloom.mul(u.flash).mul(0.25));
    const vig = T.float(1).sub(u.vignette.mul(T.smoothstep(0.10,0.75,r2.mul(1.25))));
    rgb = aces(T,rgb.mul(u.exposure).mul(vig));
    const luma = rgb.dot(T.vec3(0.2126,0.7152,0.0722));
    rgb = T.mix(T.vec3(luma),rgb,u.saturation).add(T.mix(u.shadowTint,u.highlightTint,luma));
    rgb = T.mix(rgb,rgb.mul(rgb).mul(T.vec3(3).sub(rgb.mul(2))),u.contrast).max(0).pow(T.float(1).div(u.gamma));
    const frag = T.vec2(T.screenCoordinate.x,T.screenSize.y.sub(T.screenCoordinate.y));
    const hash = frag.add(u.time.mul(91.7)).dot(T.vec2(12.9898,78.233)).sin().mul(43758.5453).fract().sub(0.5);
    const noise = offset => frag.add(offset).add(u.time.mul(19.37)).dot(T.vec2(0.06711056,0.00583715)).fract().mul(52.9829189).fract();
    const grain = T.select(u.triangular,noise(0).sub(noise(T.vec2(17,31))),hash).mul(u.grain);
    return T.vec4(rgb.add(grain).mul(u.fade).clamp(),1);
  }, Object.values(layers));
  let disposed = false;
  return {
    ...pass, uniforms,
    setState(patch) {
      if (disposed) throw new Error(pass.id + ' disposed');
      current = settings(patch,current);
      sync(current);
    },
    setLayers(next = {}) {
      if (disposed) throw new Error(pass.id + ' disposed');
      for (const key of Object.keys(layers)) {
        if (next[key] != null && !next[key].isTexture) throw new TypeError('expected texture for ' + key);
      }
      for (const key of Object.keys(layers)) layers[key].value = next[key] ?? black;
    },
    render(renderer, source, target) {
      checkFrame(source,target);
      if (Object.values(layers).some(layer => target.textures.includes(layer.value))) throw new Error('layer feedback');
      pass.render(renderer,source,target);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pass.dispose();
      black.dispose();
    },
  };
}
