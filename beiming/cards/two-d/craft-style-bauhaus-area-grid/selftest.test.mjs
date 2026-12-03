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
  paramMutation: { ratioMode: 1.414, gridBarPx: 18, heroRed: '#b81d18', fieldBlue: '#143c7a' },
  frames: [0, 120, 240],
});

test('bauhaus-area-grid: PARAMS_SPEC matches card.json, true sqrt(2) area scaling holds, and output quantizes cleanly', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9202, 'bauhaus-area');
  const sEarly = evalMod.evaluate(ctx, {}, 30, 0).styleState;
  const sMid = evalMod.evaluate(ctx, {}, 145, 0).styleState;
  const sLate = evalMod.evaluate(ctx, {}, 240, 0).styleState;
  assert.ok(sMid.areaScale > sEarly.areaScale, 'areaScale must expand in Act 2');
  assert.ok(Math.abs(sMid.areaScale - Math.SQRT2) < 0.25, `Act 2 radius should follow sqrt(2) area law (got ${sMid.areaScale})`);
  assert.ok(sLate.guideRetract > 0.5, 'auxiliary construction guides must retract in Act 3');

  const h = compMod.create(ctx, {});
  h.apply(120, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  const ink = parseHexColor('#141923');
  let inkPixels = 0;
  for (let i = 0; i < out.length; i += 4) {
    if (out[i] === ink[0] && out[i + 1] === ink[1] && out[i + 2] === ink[2]) inkPixels++;
  }
  assert.ok(inkPixels > 40, `structural Bauhaus ink bars must appear in processed frame (inkPixels=${inkPixels})`);
  h.dispose();
});
