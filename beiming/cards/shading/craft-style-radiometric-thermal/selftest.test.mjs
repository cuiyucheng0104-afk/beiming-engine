import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { tempMinC: 18.0, tempMaxC: 55.0, noiseAmp: 0.08, isothermC: 44.0, emissivity: 0.78 },
  invalidParams: { emissivity: 1.5 },
  frames: [18, 156, 273],
});

test('shading.craft-style-radiometric-thermal: 6Hz readout quantization, cold glass reflection & FFC pulse', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 60, 0).styleState;
  const s1Same = evalMod.evaluate(ctx, {}, 62, 0).styleState;
  const sFfc = evalMod.evaluate(ctx, {}, 138, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 273, 0).styleState;

  assert.equal(s1.tick6Hz, s1Same.tick6Hz, '6Hz readout counter must hold across 5-frame blocks at 30fps');
  assert.equal(s1.maxSpotC, s1Same.maxSpotC, 'spot-meter digital readout must quantize at 6Hz');
  assert.equal(sFfc.ffcActive, true, 'FFC shutter calibration blip must trigger around t=4.6s');
  assert.ok(s3.spots[0].tempC > 48 && s3.spots[2].tempC < 21, 'HVAC vent must read hot while glass window reflects cold sky');
  assert.equal(s3.isothermActive, true);
});
