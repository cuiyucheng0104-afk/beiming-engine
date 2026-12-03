// Both ping-pong targets are owned by the handle. The returned target is borrowed until the next frame or resize.
import { create as createTimeline } from '../../../mechanism/blur-subframe/index.mjs';
import { passVariant, screenPass, textureBindingKey, withTarget } from '../../post/ao/raster.mjs';

function bad(message) {
  return Object.assign(new RangeError(message), { code: 'usage.bad-argument' });
}

function dimensions(width, height) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw bad('Expected positive integer dimensions');
}

function normalized(weights, count) {
  if ((!Array.isArray(weights) && !ArrayBuffer.isView(weights)) || weights.length !== count) throw bad('Expected one weight per subframe');
  const values = Array.from(weights);
  if (values.some(w => !Number.isFinite(w) || w <= 0)) throw bad('Shutter weights must be positive and finite');
  // Scale before summing so even an unnormalized shutter with very large weights is well defined.
  const scale = values.reduce((a,b) => Math.max(a,b), 0), scaled = values.map(w => w / scale);
  const sum = scaled.reduce((s, w) => s + w, 0);
  return scaled.map(w => w / sum);
}

export function accumulateLinear(frames) {
  if (!Array.isArray(frames) || frames.length === 0) throw bad('Expected at least one subframe');
  const planes = Array.from(frames, frame => frame instanceof Float32Array ? frame : frame?.rgba);
  const length = planes[0]?.length;
  if (!length || length % 4 || planes.some(a => !(a instanceof Float32Array) || a.length !== length || !a.every(Number.isFinite))) {
    throw bad('Expected matching finite linear RGBA planes');
  }
  const factors = normalized(frames.map(f => f.weight === undefined ? 1 : f.weight), frames.length);
  const sum = new Float64Array(length);
  for (const [i, plane] of planes.entries()) {
    for (let k = 0; k < length; k++) sum[k] += plane[k] * factors[i];
  }
  return Float32Array.from(sum);
}

export function create({ THREE, size = [1, 1], shot, fps }, { type = THREE.FloatType, ...params } = {}) {
  dimensions(...size);
  if (params.samples !== undefined && (!Number.isInteger(params.samples) || params.samples < 1 || params.samples > 64)) {
    throw bad('Expected one to sixty-four subframes');
  }
  if (type !== THREE.FloatType && type !== THREE.HalfFloatType) throw bad('Expected a floating point target');
  const timeline = createTimeline({ size, shot, fps }, params);
  const { uniformTexture, uniform, screenCoordinate } = THREE.TSL;
  const targets = Array.from({ length: 2 }, () => new THREE.RenderTarget(...size, {
    type, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false,
  }));
  const current = uniformTexture(), previous = uniformTexture(), weight = uniform(1);
  const contribution = () => current.load(screenCoordinate.xy).setUpdateMatrix(false).mul(weight);
  const first = screenPass(THREE, null), add = screenPass(THREE, null);
  const bindFirst = passVariant(first, contribution);
  const bindAdd = passVariant(add, () => previous.load(screenCoordinate.xy).setUpdateMatrix(false).add(contribution()));
  let busy = false, disposed = false;
  function available() {
    if (disposed || busy) throw bad(disposed ? 'Accumulator disposed' : 'Accumulation in progress');
  }
  function resize(width, height) {
    available(); dimensions(width, height);
    for (const target of targets) target.setSize(width, height);
  }
  function renderFrame(renderer, frame, renderAtTime, weights) {
    available();
    const schedule = timeline.object.subframeTimes(frame);
    const factors = normalized(weights === undefined ? schedule.map(s => s.weight) : weights, schedule.length);
    if (typeof renderAtTime !== 'function') throw bad('Expected a synchronous subframe texture callback');
    busy = true;
    try {
      const sceneMRT = renderer.getMRT?.();
      return withTarget(renderer, () => {
        const before = renderer.getRenderTarget(), face = renderer.getActiveCubeFace?.(), level = renderer.getActiveMipmapLevel?.();
        for (const [i, sample] of schedule.entries()) {
          renderer.setRenderTarget(before, face, level);
          if (sceneMRT) renderer.setMRT(sceneMRT);
          const input = renderAtTime(sample.t, sample);
          const dest = targets[i % 2];
          if (!input?.isTexture || input.image?.width !== dest.width || input.image?.height !== dest.height ||
              targets.some(t => input === t.texture)) throw bad('Expected a separate, matching subframe texture');
          current.value = input; weight.value = factors[i];
          const key = textureBindingKey(renderer, input);
          if (i) {
            previous.value = targets[(i - 1) % 2].texture;
            bindAdd(key);
          } else {
            bindFirst(key);
          }
          renderer.setMRT?.(null);
          renderer.setRenderTarget(dest);
          (i ? add : first).render(renderer);
        }
        return targets[(schedule.length - 1) % 2];
      });
    } finally { busy = false; }
  }
  return { ...timeline, resize, renderFrame, dispose() {
    if (disposed) return;
    available(); disposed = true;
    for (const target of targets) target.dispose();
    first.material.dispose(); add.material.dispose(); timeline.dispose();
  } };
}
