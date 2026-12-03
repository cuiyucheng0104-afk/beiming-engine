import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { minExponent: -8, maxExponent: 18, parallaxWeight: 0.9, sunYellow: '#ffd242' },
  frames: [0, 96, 192],
});

test('log-scale-voyage: PARAMS_SPEC matches card.json, log10Meters grows monotonically, and yellow target ring renders', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9304, 'log-scale-voyage');
  const s0 = evalMod.evaluate(ctx, {}, 12, 0).styleState;
  const s1 = evalMod.evaluate(ctx, {}, 108, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 216, 0).styleState;
  assert.ok(s1.log10Meters > s0.log10Meters, 'log10Meters must increase from Act 1 to Act 2');
  assert.ok(s2.log10Meters > s1.log10Meters, 'log10Meters must reach cosmic scale by Act 3');
  assert.ok(s2.activeWorldIdx === 4, `Act 3 must settle on Spiral Galaxy (idx=4, got ${s2.activeWorldIdx})`);

  const h = compMod.create(ctx, {});
  h.apply(108, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  const yel = parseHexColor('#f4c73b');
  let yellowRingPx = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i] === yel[0] && out[i + 1] === yel[1] && out[i + 2] === yel[2]) yellowRingPx++;
  }
  assert.ok(yellowRingPx > 12, `logarithmic target yellow ring must render in processed frame (got ${yellowRingPx})`);
  h.dispose();
});
