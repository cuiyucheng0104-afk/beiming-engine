import { computeSoftDepthFade } from '../../../particle/soft/three.js';
export { computeSoftDepthFade };

function bad(name) {
  return Object.assign(new RangeError(`Invalid ${name}`), { code: 'usage.bad-argument' });
}

function checkLens(near, far, orthographic) {
  if (!Number.isFinite(near) || near < 0 || (!orthographic && near === 0)
    || !Number.isFinite(far) || far <= near) throw bad('camera clipping planes');
}

/** Invert normalized WebGPU depth to positive view-space metres. */
export function linearizeDeviceDepth(depth, near, far, projection = 'perspective', reversedDepth = false) {
  if (!Number.isFinite(depth) || depth < 0 || depth > 1) throw bad('device depth');
  if (projection !== 'perspective' && projection !== 'orthographic') throw bad('projection');
  if (typeof reversedDepth !== 'boolean') throw bad('reversedDepth');
  const ortho = projection === 'orthographic';
  checkLens(near, far, ortho);
  const nearWeight = reversedDepth ? depth : 1 - depth;
  const farWeight = reversedDepth ? 1 - depth : depth;
  if (ortho) return nearWeight * near + farWeight * far;
  return far * (near / (nearWeight * far + farWeight * near));
}

// Point-load a single opaque texel. Interpolation across silhouettes mixes unrelated surfaces.
function fragment(TSL, depthTexture, mode, { uNear, uFar, uSoftness }) {
  const map = TSL.texture(depthTexture);
  const coords = TSL.ivec2(TSL.screenUV.mul(TSL.vec2(TSL.textureSize(map, 0))));
  const sample = map.load(coords).setUpdateMatrix(false).r;
  let sceneDepth = sample;
  if (mode === 'deviceDepth') {
    const projection = TSL.cameraProjectionMatrix;
    const reversed = projection.element(2).z.greaterThan(0);
    // Preserve small reversed-depth samples; 1 - (1 - sample) loses distant intersections in f32.
    const complement = sample.oneMinus();
    const nearWeight = TSL.select(reversed, sample, complement);
    const farWeight = TSL.select(reversed, complement, sample);
    const ortho = projection.element(3).w.equal(1);
    const denominator = nearWeight.mul(uFar).add(farWeight.mul(uNear));
    const perspectiveDepth = uFar.mul(uNear.div(TSL.select(ortho, 1, denominator)));
    sceneDepth = TSL.select(ortho, nearWeight.mul(uNear).add(farWeight.mul(uFar)), perspectiveDepth);
  }
  const fade = sceneDepth.add(TSL.positionView.z).div(uSoftness).saturate();
  return TSL.vec4(TSL.vec3(fade), fade);
}

/** depthTexture is borrowed. Linear maps store positive view-space metres in red. */
export function create({ THREE, TSL = THREE?.TSL, camera, depthTexture } = {}, params = {}) {
  if (!THREE?.MeshBasicNodeMaterial || !TSL?.uniform) throw bad('raster context');
  let state = { depthTexture, depthMode: 'deviceDepth', softnessM: 3, ...params };

  function lens(next, activeCamera) {
    const near = next.nearM === undefined ? activeCamera?.near ?? 0.3 : next.nearM;
    const far = next.farM === undefined ? activeCamera?.far ?? 4000 : next.farM;
    checkLens(near, far, activeCamera?.isOrthographicCamera);
    checkLens(Math.fround(near), Math.fround(far), activeCamera?.isOrthographicCamera);
    return [near, far];
  }
  function validate(next) {
    const map = next.depthTexture;
    if (!map?.isTexture || map.isCubeTexture || map.isData3DTexture || map.is3DTexture || map.isDataArrayTexture || map.isArrayTexture
      || map.compareFunction != null) throw bad('uncompared 2D depth texture');
    if (next.depthMode !== 'deviceDepth' && next.depthMode !== 'linear') throw bad('depthMode');
    if (next.depthMode === 'linear' && map.isDepthTexture) throw bad('linear depth texture');
    if (!Number.isFinite(next.softnessM) || next.softnessM < 0.01 || next.softnessM > 100) throw bad('softnessM');
    if (next.nearM !== undefined && next.nearM !== 0 && (next.nearM < 0.01 || next.nearM > 100)) throw bad('nearM');
    if (next.farM !== undefined && (next.farM < 1 || next.farM > 100000)) throw bad('farM');
    return lens(next, camera);
  }
  const [near, far] = validate(state);
  const uniforms = { uNear: TSL.uniform(near), uFar: TSL.uniform(far), uSoftness: TSL.uniform(state.softnessM) };
  const material = new THREE.MeshBasicNodeMaterial({
    fragmentNode: fragment(TSL, state.depthTexture, state.depthMode, uniforms),
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false,
  });
  const geometry = new THREE.PlaneGeometry(1, 1);
  const object = new THREE.Mesh(geometry, material);
  object.name = 'particle.soft';
  object.frustumCulled = false;
  object.onBeforeRender = (_renderer, _scene, activeCamera) => {
    [uniforms.uNear.value, uniforms.uFar.value] = lens(state, activeCamera);
    camera = activeCamera;
  };
  let disposed = false;
  return {
    object, material, uniforms, entities: { quad: { object, root: true } },
    apply() {},
    setState(patch) {
      if (disposed) throw bad('disposed particle');
      const next = { ...state, ...patch };
      const [nextNear, nextFar] = validate(next);
      if (next.depthTexture !== state.depthTexture || next.depthMode !== state.depthMode) {
        material.fragmentNode = fragment(TSL, next.depthTexture, next.depthMode, uniforms);
        material.needsUpdate = true;
      }
      uniforms.uNear.value = nextNear;
      uniforms.uFar.value = nextFar;
      uniforms.uSoftness.value = next.softnessM;
      state = next;
    },
    meta() {
      return { readings: {
        softnessM: uniforms.uSoftness.value, nearM: uniforms.uNear.value, farM: uniforms.uFar.value,
        sampleHalfFade: computeSoftDepthFade(uniforms.uSoftness.value * 0.5, 0, uniforms.uSoftness.value),
      } };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geometry.dispose();
      material.dispose();
    },
  };
}
