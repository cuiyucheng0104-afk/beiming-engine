function bad(name) {
  return Object.assign(new TypeError(`Invalid ${name}`), { code: 'usage.bad-argument' });
}

function number(value, name, max = Infinity) {
  if (!Number.isFinite(value) || value < 0 || value > max) throw bad(name);
  return value;
}

function channels(value, length, name) {
  if (!Array.isArray(value) || value.length !== length) throw bad(name);
  for (const channel of value) number(channel, name);
  return value;
}

function color(value, name) {
  if (typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value.trim())) {
    return value.trim().slice(1).match(/../g).map((pair) => parseInt(pair, 16) / 255);
  }
  return channels(value, 3, name);
}

export function composePremultFragment(emitRgb, smokeRgb, alphaOcc) {
  channels(emitRgb, 3, 'emitRgb');
  channels(smokeRgb, 3, 'smokeRgb');
  number(alphaOcc, 'alphaOcc', 1);
  return [...emitRgb.map((v, i) => number(v + smokeRgb[i] * alphaOcc, 'radiance')), alphaOcc];
}

export function blendPremultStep(dst, src) {
  channels(dst, 4, 'dst');
  channels(src, 4, 'src');
  number(dst[3], 'dst alpha', 1);
  number(src[3], 'src alpha', 1);
  return src.map((v, i) => number(v + dst[i] * (1 - src[3]), 'composite'));
}

export function create({ THREE, TSL = THREE?.TSL } = {}, {
  emitColor = '#ff7a1a', smokeColor = '#22262b', alphaOcc = 0.35, gain = 1,
} = {}) {
  if (!THREE?.MeshBasicNodeMaterial || !TSL?.uniform) throw bad('raster context');
  const emit = color(emitColor, 'emitColor');
  const smoke = color(smokeColor, 'smokeColor');
  number(gain, 'gain', 64);
  const center = composePremultFragment(emit.map((v) => v * gain), smoke, alphaOcc);
  for (const v of [...emit, ...smoke, ...center]) number(Math.fround(v), 'uniform range');

  const uniforms = {
    uEmitColor: TSL.uniform(new THREE.Vector3(...emit)),
    uSmokeColor: TSL.uniform(new THREE.Vector3(...smoke)),
    uAlphaOcc: TSL.uniform(alphaOcc),
    uGain: TSL.uniform(gain),
  };
  const radial = TSL.smoothstep(0, 1, TSL.uv().mul(2).sub(1).length()).oneMinus();
  const alpha = uniforms.uAlphaOcc.mul(radial).saturate();
  const light = uniforms.uEmitColor.mul(uniforms.uGain).mul(radial);
  const material = new THREE.MeshBasicNodeMaterial({
    fragmentNode: TSL.vec4(light.add(uniforms.uSmokeColor.mul(alpha)), alpha),
    premultipliedAlpha: true, transparent: true, blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
    depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false,
  });
  // The fragment already premultiplies smoke. Multiplying emission here would erase zero-alpha sparks.
  material.setupPremultipliedAlpha = (_builder, output) => output;
  const geometry = new THREE.PlaneGeometry(1, 1);
  const object = new THREE.Mesh(geometry, material);
  object.name = 'particle.premult';
  object.frustumCulled = false;
  let disposed = false;
  return {
    object, material, uniforms, entities: { quad: { object, root: true } },
    apply() {},
    meta() {
      const gain = uniforms.uGain.value, alphaOcc = uniforms.uAlphaOcc.value;
      const [outR, outG, outB, outA] = composePremultFragment(
        uniforms.uEmitColor.value.toArray().map(v => v * gain), uniforms.uSmokeColor.value.toArray(), alphaOcc,
      );
      return { readings: { alphaOcc, gain, outR, outG, outB, outA } };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geometry.dispose();
      material.dispose();
    },
  };
}
