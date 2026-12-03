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
  paramMutation: { bpm: 168, invertStrength: 0.25, crimsonRed: '#b8141c' },
  frames: [0, 120, 240],
});

test('mincho-flash-cut: PARAMS_SPEC matches card.json, red-black inversion emits zero cyan, and Act 3 locks poster', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9305, 'mincho-flash-cut');
  const sEarly = evalMod.evaluate(ctx, {}, 18, 0).styleState;
  const sLate = evalMod.evaluate(ctx, {}, 260, 0).styleState;
  assert.notEqual(sEarly.sceneMode, 'poster', 'Act 1 must flash-cut before settling');
  assert.equal(sLate.sceneMode, 'poster', 'Act 3 must lock into settled poster mode');

  const h = compMod.create(ctx, { invertStrength: 1.0 });
  h.apply(105, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let cyanPixels = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 1] > out[i] + 15 && out[i + 2] > out[i] + 15) cyanPixels++;
  }
  assert.equal(cyanPixels, 0, `red-black inversion must produce ZERO cyan pixels (got ${cyanPixels})`);
  h.dispose();
});
