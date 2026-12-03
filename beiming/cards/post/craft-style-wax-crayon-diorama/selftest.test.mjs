import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperTooth: 0.42, crayonPressure: 1.45, cadenceStep: 3, outlineColor: '#3B2340', paperColor: '#F2E7D3' },
  invalidParams: { cadenceStep: 9 },
  frames: [12, 108, 218],
});

test('post.craft-style-wax-crayon-diorama: 1-on-2 cadence quantization, train progression & sky thinning', () => {
  const ctx = makeTestCtx();
  const s0 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const s0Hold = evalMod.evaluate(ctx, {}, 25, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;

  assert.equal(s0.heldFrame, s0Hold.heldFrame, '1-on-2 cadence must hold frame pairs identically');
  assert.equal(s0.trainU, s0Hold.trainU, 'train position must quantize cleanly to 12fps cadence');
  assert.ok(s2.trainU > s0.trainU && s3.trainU > s2.trainU, 'miniature train must advance along 3D track');
  assert.ok(s3.skyThin > 0.95 && s3.titleReveal > 0.95, 'Act 3 sky must thin before handwritten title settles');
});
