import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { gearRpm: 96, cutawayDepth: 0.32, waveProgress: 0.35, inkMix: 0.82 },
  invalidParams: { gearRpm: 2 },
  frames: [12, 120, 218],
});

test('shading.craft-style-system-coded-mech: monotonic master clock integral & exact 16:24:12 gear ratios', () => {
  const c1 = evalMod.integrateMasterClock(2.0);
  const c2 = evalMod.integrateMasterClock(5.2);
  const c3 = evalMod.integrateMasterClock(9.1);
  assert.ok(c1 < c2 && c2 < c3, 'master clock integral must be strictly monotonic');

  const ctx = makeTestCtx();
  const sSlow = evalMod.evaluate(ctx, {}, 125, 0).styleState; // t ~ 5.2s
  const sHero = evalMod.evaluate(ctx, {}, 218, 0).styleState; // t ~ 9.08s
  assert.equal(sSlow.isSlowMo, true, 'Act 2 inspection window must enter slow-mo');
  assert.equal(sHero.isSlowMo, false, 'Act 3 hero hold must resume full speed');

  // Verify exact gear ratio lock between thermal (16T) and cooling (12T).
  const ratio = sHero.gearCoolingRad / sHero.gearThermalRad;
  assert.ok(Math.abs(ratio - 16 / 12) < 1e-6, `expected 16/12 ratio, got ${ratio}`);
});
