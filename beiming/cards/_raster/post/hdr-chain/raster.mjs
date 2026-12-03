// Use the host's three/webgpu instance so texture bindings and TSL nodes share its renderer.
export function checkSize(width, height) {
  for (const value of [width, height]) {
    if (!Number.isInteger(value) || value < 1 || value > 0x7fffffff) {
      throw new RangeError('width and height must be positive signed integers');
    }
  }
}

export function checkRange(name, value, lo, hi) {
  if (!Number.isFinite(value) || value < lo || value > hi) throw new RangeError(`${name} outside [${lo}, ${hi}]`);
}

// Test exponent bits before shader arithmetic so NaN and either infinity become zero.
export function finiteChannel(T, value) {
  const bits = T.floatBitsToUint(value).bitAnd(T.uint(0x7fffffff));
  return T.select(bits.lessThan(T.uint(0x7f800000)), value, 0);
}

export function hdrTarget(THREE, width, height, depth = false) {
  checkSize(width, height);
  return new THREE.RenderTarget(width, height, {
    format: THREE.RGBAFormat, type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
    depthBuffer: depth, depthTexture: depth ? new THREE.DepthTexture(width, height, THREE.FloatType) : null,
  });
}

export function checkFrame(source, target) {
  if (!source?.isTexture || !target?.isRenderTarget) throw new TypeError('expected a source texture and a render target');
  checkSize(target.width, target.height);
  if (target.textures.includes(source)) throw new Error('texture feedback');
  if (source.image?.width !== target.width || source.image?.height !== target.height) throw new RangeError('source size mismatch');
}

// Fullscreen passes borrow their inputs, destination and the shared QuadMesh geometry.
export function fullscreen(THREE, id, fragment, auxiliary = []) {
  const input = THREE.TSL.uniformTexture();
  const empty = input.value;
  const material = new THREE.NodeMaterial();
  material.fragmentNode = fragment(input);
  material.depthTest = material.depthWrite = material.toneMapped = false;
  material.blending = THREE.NoBlending;
  // r187 caches bind group layouts across uniformTexture swaps, including float32 vs half-float.
  let layout = '';
  const nodeKey = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => nodeKey() + '/' + layout;
  const object = new THREE.QuadMesh(material);
  object.name = id;
  let disposed = false;
  return {
    id, object,
    render(renderer, source, target) {
      if (disposed) throw new Error(id + ' disposed');
      if (target.textures.includes(source)) throw new Error('texture feedback');
      const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
      const mrt = renderer.getMRT(), vertex = material.vertexNode;
      try {
        input.value = source;
        const next = [input, ...auxiliary].map(({value: t}) =>
          [t.type, t.format, t.minFilter, t.magFilter].join(',')).join('/');
        if (next !== layout) {
          layout = next;
          material.needsUpdate = true;
        }
        renderer.setMRT(null);
        renderer.setRenderTarget(target);
        object.render(renderer);
      } finally {
        material.vertexNode = vertex;
        renderer.setRenderTarget(previous, face, mip);
        renderer.setMRT(mrt);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      material.dispose();
      for (const binding of [input, ...auxiliary]) binding.value = empty;
    },
  };
}

// An explicit before/after edge requires its other pass to be in this graph.
function ordered(passes) {
  if (!Array.isArray(passes)) throw new TypeError('passes must be an array');
  const seen = new Set();
  for (const pass of passes) {
    if (!pass || typeof pass.id !== 'string' || !pass.id.trim() || typeof pass.render !== 'function') {
      throw new TypeError('each pass needs an id and render(renderer, source, target, depth)');
    }
    if (seen.has(pass.id)) throw new Error('duplicate pass ' + pass.id);
    if (seen.has('post.grade-cl')) throw new Error('display grade must be last');
    if (pass.after !== undefined && (!Array.isArray(pass.after) || !pass.after.every(id => seen.has(id)))) {
      throw new Error('missing or unordered prerequisite for ' + pass.id);
    }
    seen.add(pass.id);
  }
  const later = new Set();
  for (let i = passes.length - 1; i >= 0; i--) {
    const pass = passes[i];
    if (pass.before !== undefined && (!Array.isArray(pass.before) || !pass.before.every(id => later.has(id)))) {
      throw new Error('missing or unordered successor for ' + pass.id);
    }
    later.add(pass.id);
  }
  return passes.slice();
}

/** Target descriptors may be created before renderer.init(). Resize and draw require device limits.
 * Render the scene into sceneTarget, then call render(renderer) to get the final texture.
 * Passes are borrowed. Intermediate color targets are owned and reused until dispose(). */
export function create({ THREE, size: [width, height], device, renderer: hostRenderer }, { passes = [], ao = false, bloom = false } = {}) {
  if (ao !== false || bloom !== false) throw new Error('supply effects as explicit passes');
  function checkTargetSize(w, h, renderer) {
    checkSize(w, h);
    const limit = Math.min(device?.limits?.maxTextureDimension2D ?? Infinity,
      renderer?.backend?.device?.limits?.maxTextureDimension2D ?? Infinity);
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new Error('maxTextureDimension2D unavailable: await renderer.init() or supply a device');
    }
    if (w > limit || h > limit) throw new RangeError(`${w}x${h} exceeds maxTextureDimension2D ${limit}`);
  }
  if (device || hostRenderer?.backend?.device) checkTargetSize(width, height, hostRenderer);
  let steps = ordered(passes);
  const sceneTarget = hdrTarget(THREE, width, height, true);
  const { ivec2, screenCoordinate } = THREE.TSL;
  const copy = fullscreen(THREE, 'post.hdr-chain', input => input.load(ivec2(screenCoordinate)));
  const buffers = [];
  let disposed = false;
  function live() { if (disposed) throw new Error('post.hdr-chain disposed'); }

  return {
    sceneTarget,
    setPasses(next) { live(); steps = ordered(next); },
    resize(w, h) {
      live();
      checkTargetSize(w, h, hostRenderer);
      if (w === sceneTarget.width && h === sceneTarget.height) return;
      for (const rt of [sceneTarget, ...buffers]) rt.setSize(w, h);
      Object.assign(sceneTarget.depthTexture.image, { width: w, height: h });
    },
    render(renderer, source = sceneTarget.texture) {
      live();
      const { width: w, height: h } = sceneTarget;
      checkTargetSize(w, h, renderer);
      hostRenderer = renderer;
      if (!source?.isTexture || source.image?.width !== w || source.image?.height !== h) throw new RangeError('source size mismatch');
      let index = buffers[0]?.texture === source ? 1 : 0;
      const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
      const mrt = renderer.getMRT();
      try {
        renderer.setMRT(null);
        for (const pass of steps.length ? steps : [copy]) {
          const target = buffers[index] ??= hdrTarget(THREE, w, h);
          pass.render(renderer, source, target, sceneTarget.depthTexture);
          source = target.texture;
          index = 1 - index;
        }
        return source;
      } finally {
        renderer.setRenderTarget(previous, face, mip);
        renderer.setMRT(mrt);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      copy.dispose();
      for (const rt of [sceneTarget, ...buffers]) rt.dispose();
      buffers.length = steps.length = 0;
    },
  };
}
