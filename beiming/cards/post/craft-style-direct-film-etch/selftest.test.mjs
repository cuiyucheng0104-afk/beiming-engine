import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { rgbLuma } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { boilFps: 10, etchJitterPx: 3.2, bloomIntensity: 1.35, dyeAmber: '#ffba33', dyeCyan: '#1ee6d6' },
  frames: [0, 120, 240],
});

test('direct-film-etch: 15fps 1-on-2 boil cadence and dark warm-black emulsion base', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(6202, 'direct-film-etch-boil');

  // At 30fps with default boilFps=15, frame 30 and frame 31 share the same etchTick (1-on-2)
  const s30 = evalMod.evaluate(ctx, {}, 30, 0).styleState;
  const s31 = evalMod.evaluate(ctx, {}, 31, 0).styleState;
  const s32 = evalMod.evaluate(ctx, {}, 32, 0).styleState;
  assert.equal(s30.etchTick, s31.etchTick, '15fps boil at 30fps must hold etchTick for 2 frames');
  assert.equal(s32.etchTick, s30.etchTick + 1, 'etchTick must advance every 2 frames');

  // Verify dark emulsion base on low-luma input in process()
  const darkIn = new Uint8ClampedArray(64 * 36 * 4);
  for (let i = 0; i < darkIn.length; i += 4) {
    darkIn[i] = 10; darkIn[i + 1] = 10; darkIn[i + 2] = 10; darkIn[i + 3] = 255;
  }
  const h = compMod.create(ctx, {});
  h.apply(120, 0);
  const out = h.object.process(darkIn, [64, 36]);
  let innerSum = 0;
  let innerCount = 0;
  for (let y = 0; y < 36; y++) {
    for (let x = 8; x < 56; x++) {
      const i = (y * 64 + x) * 4;
      innerSum += rgbLuma(out[i], out[i + 1], out[i + 2]);
      innerCount++;
    }
  }
  const meanLuma = innerSum / innerCount;
  assert.ok(meanLuma < 0.18, `dark emulsion interior should stay deep black (meanLuma=${meanLuma.toFixed(3)})`);

  // Verify bright pattern produces scratched highlights
  const patOut = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let brightCount = 0;
  for (let i = 0; i < patOut.length; i += 4) {
    if (rgbLuma(patOut[i], patOut[i + 1], patOut[i + 2]) > 0.72) brightCount++;
  }
  assert.ok(brightCount > 40, `bright test pattern should trigger steel-needle etched highlights (count=${brightCount})`);
  h.dispose();
});
