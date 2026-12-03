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
  paramMutation: { paperGrain: 0.40, hatchDensity: 1.75, cadenceStep: 3, paperTint: '#ebe2cc' },
  frames: [0, 72, 180],
});

test('colored-pencil-cutaway: PARAMS_SPEC matches card.json, 1-on-2 cadence holds boilPhase, and non-black graphite floor holds', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9101, 'cp-cadence');
  const s0 = evalMod.evaluate(ctx, {}, 10, 0).styleState;
  const s1 = evalMod.evaluate(ctx, {}, 11, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 12, 0).styleState;
  assert.equal(s0.boilPhase, s1.boilPhase, '1-on-2 cadence should hold boilPhase across frame pairs');
  assert.notEqual(s1.boilPhase, s2.boilPhase, '1-on-2 cadence should step boilPhase on the next pair');

  const h = compMod.create(ctx, {});
  h.apply(120, 0);
  const darkInput = new Uint8ClampedArray(64 * 36 * 4);
  for (let i = 0; i < darkInput.length; i += 4) darkInput[i + 3] = 255;
  const out = h.object.process(darkInput, [64, 36]);
  let minR = 255;
  for (let i = 0; i < out.length; i += 4) if (out[i] < minR) minR = out[i];
  assert.ok(minR >= 30, `colored pencil must maintain non-black graphite floor (got minR=${minR})`);

  const pat = makeTestPatternRgba(64, 36);
  const outPat = h.object.process(pat, [64, 36]);
  assert.equal(outPat.length, pat.length);
  h.dispose();
});
