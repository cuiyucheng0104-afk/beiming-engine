function bad(name) {
  return Object.assign(new RangeError(`Invalid ${name}`), { code: 'usage.bad-argument' });
}

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw bad(name);
  return value;
}

// The published projection matrix already includes camera zoom and view offsets.
function projectionScale(camera) {
  if (!camera?.isPerspectiveCamera && !camera?.isOrthographicCamera) throw bad('camera');
  positive(camera.zoom, 'zoom');
  const elements = camera.projectionMatrix?.elements;
  if (elements?.length !== 16) throw bad('projection matrix');
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(elements[i])) throw bad('projection matrix');
  }
  if (elements[0] === 0 || elements[5] === 0) throw bad('projection scale');
  return Math.abs(elements[5]);
}

export function computeMinPxClamp({
  worldSize, depth, minPx = 1.25, fovYDeg = 40, viewportHeight = 1080, camera,
} = {}) {
  positive(worldSize, 'worldSize');
  positive(depth, 'depth');
  positive(minPx, 'minPx');
  positive(viewportHeight, 'viewportHeight');
  let projectionY;
  if (camera !== undefined) {
    projectionY = projectionScale(camera);
  } else {
    if (positive(fovYDeg, 'fovYDeg') >= 180) throw bad('fovYDeg');
    projectionY = 1 / Math.tan(fovYDeg * Math.PI / 360);
  }
  const pxK = positive(2 / projectionY / viewportHeight, 'pixel scale');
  const worldPerPx = positive(pxK * (camera?.isOrthographicCamera ? 1 : depth), 'pixel footprint');
  const origPx = positive(worldSize / worldPerPx, 'projected size');
  const clampedPx = Math.max(minPx, origPx);
  const minWorldSize = positive(minPx * worldPerPx, 'minimum world size');
  return {
    pxK, origPx, clampedPx, minWorldSize, clampedWorldSize: Math.max(worldSize, minWorldSize),
    energyScale: (origPx / clampedPx) ** 2,
  };
}

export function create({ THREE, TSL = THREE?.TSL, size = [1920, 1080], camera } = {}, {
  baseSizeM = 0.08, minPx = 1.25, fovYDeg = 40, viewportHeight = size[1],
} = {}) {
  if (!THREE?.MeshBasicNodeMaterial || !TSL?.uniform) throw bad('raster context');
  if (positive(baseSizeM, 'baseSizeM') < 0.001 || baseSizeM > 50) throw bad('baseSizeM');
  if (positive(minPx, 'minPx') < 0.25 || minPx > 16) throw bad('minPx');
  if (positive(fovYDeg, 'fovYDeg') < 5 || fovYDeg > 170) throw bad('fovYDeg');
  positive(viewportHeight, 'viewportHeight');
  if (camera !== undefined) projectionScale(camera);
  const uniforms = { uBaseSizeM: TSL.uniform(baseSizeM), uMinPx: TSL.uniform(minPx) };

  const projection = TSL.cameraProjectionMatrix;
  const viewCenter = TSL.modelViewMatrix.mul(TSL.vec4(0, 0, 0, 1));
  // clip.w is view depth for perspective and one for orthographic. View axes need no normalization.
  const clipW = projection.mul(viewCenter).w.max(0);
  const pixelsPerUnit = projection.element(1).y.abs().mul(TSL.viewportSize.y).mul(0.5);
  const floor = uniforms.uMinPx.mul(clipW).div(TSL.select(pixelsPerUnit.greaterThan(0), pixelsPerUnit, 1));
  const width = TSL.max(uniforms.uBaseSizeM, floor);
  const offset = TSL.positionGeometry.xy.mul(width);
  const energy = TSL.varying(uniforms.uBaseSizeM.div(width.max(1e-8)).saturate().pow(2));
  const material = new THREE.MeshBasicNodeMaterial({
    vertexNode: projection.mul(viewCenter.add(TSL.vec4(offset, 0, 0))),
    // Straight alpha blending applies the area ratio once to the accumulated radiance.
    fragmentNode: TSL.vec4(1, 1, 1, energy),
    transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide, fog: false, toneMapped: false,
  });
  const geometry = new THREE.PlaneGeometry(1, 1);
  const object = new THREE.Mesh(geometry, material);
  object.name = 'particle.minpx';
  object.frustumCulled = false;
  const viewport = new THREE.Vector4();
  object.onBeforeRender = (renderer, _scene, activeCamera) => {
    projectionScale(activeCamera);
    const target = renderer.getRenderTarget();
    viewportHeight = positive(target ? target.viewport.w : renderer.getViewport(viewport).w * renderer.getPixelRatio(), 'viewportHeight');
    camera = activeCamera;
  };
  let disposed = false;
  return {
    object, material, uniforms, entities: { quad: { object, root: true } },
    apply() {},
    meta() {
      const minPx = uniforms.uMinPx.value;
      const probe = computeMinPxClamp({ worldSize: uniforms.uBaseSizeM.value, depth: 250, minPx, fovYDeg, viewportHeight, camera });
      return { readings: { minPx, pxK: probe.pxK, farClampedPx: probe.clampedPx, farEnergyScale: probe.energyScale } };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geometry.dispose();
      material.dispose();
    },
  };
}
