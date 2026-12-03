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
  paramMutation: { foilTilePx: 36, specularGain: 1.85, lightAngleDeg: -45, goldColor: '#e2b644' },
  frames: [0, 120, 240],
});

test('goldleaf-miniature: PARAMS_SPEC matches card.json, light sweeps across foil, and highlights cap below pure white', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9301, 'goldleaf-miniature');
  const s1 = evalMod.evaluate(ctx, {}, 30, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 180, 0).styleState;
  assert.ok(s2.lightX > s1.lightX, 'lantern lightX must sweep across the screen');
  assert.ok(s2.craneU > s1.craneU, 'cranes must glide forward across acts');

  const h = compMod.create(ctx, { specularGain: 2.0 });
  h.apply(150, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  let maxB = 0;
  let maxR = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i] > maxR) maxR = out[i];
    if (out[i + 2] > maxB) maxB = out[i + 2];
  }
  assert.ok(maxR <= 246, `gold highlight R channel must be capped below pure white (got ${maxR})`);
  assert.ok(maxB <= 225, `blue channel must stay capped to prevent whiteout (got ${maxB})`);
  h.dispose();
});
