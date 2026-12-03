import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { hatchDensity: 1.85, shadowLiftPx: 14, cadenceStep: 3, ochreRed: '#9e2e20' },
  frames: [0, 96, 192],
});

test('cutout-etching-collage: PARAMS_SPEC matches card.json, on-twos quantization holds, and copperplate hatching renders', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9303, 'cutout-etching-collage');
  const sA = evalMod.evaluate(ctx, {}, 40, 0).styleState;
  const sB = evalMod.evaluate(ctx, {}, 41, 0).styleState;
  const sC = evalMod.evaluate(ctx, {}, 42, 0).styleState;
  assert.equal(sA.steppedFrame, sB.steppedFrame, 'frames 40 and 41 must share the same on-twos steppedFrame');
  assert.notEqual(sA.steppedFrame, sC.steppedFrame, 'frame 42 must advance to the next on-twos step');

  const h = compMod.create(ctx, {});
  h.apply(120, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let warmInkPixels = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i] < 65 && out[i + 1] < 60 && out[i + 2] < 55) warmInkPixels++;
  }
  assert.ok(warmInkPixels > 120, `copperplate hatching must draw dense warm-ink lines (got ${warmInkPixels})`);
  h.dispose();
});
