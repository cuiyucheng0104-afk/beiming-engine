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
  paramMutation: { dotPitchPx: 20, misregPx: 8, popRed: '#d41b24', popBlue: '#0e4fa3' },
  frames: [0, 96, 192],
});

test('halftone-pop-wall: PARAMS_SPEC matches card.json, 2x2 wall stamps in Act 2, and Panel 4 flips', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9302, 'halftone-pop-wall');
  const s1 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 132, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 180, 0).styleState;
  assert.ok(s1.wallBlend < 0.2, 'Act 1 starts with single hero poster');
  assert.ok(s2.wallBlend > 0.9, 'Act 2 expands into 2x2 pop-art wall');
  assert.equal(s2.flipSwapped, false, 'Panel 4 has not flipped before t=6.15s');
  assert.equal(s3.flipSwapped, true, 'Panel 4 must complete horizontal flip by Act 3');

  const h = compMod.create(ctx, {});
  h.apply(120, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let uniqueColors = new Set();
  for (let i = 0; i < out.length; i += 4) {
    uniqueColors.add(`${out[i]},${out[i + 1]},${out[i + 2]}`);
  }
  assert.ok(uniqueColors.size >= 4, `pop-art halftone must produce primary ink plates + keyline (got ${uniqueColors.size})`);
  h.dispose();
});
