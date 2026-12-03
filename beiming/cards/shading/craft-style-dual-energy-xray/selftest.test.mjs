import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { sweepSpeed: 1.6, attenuation: 1.85, edgeEnhance: 0.85, organicStrip: true, bgColor: '#E5ECF5' },
  invalidParams: { attenuation: 5.0 },
  frames: [15, 135, 273],
});

test('shading.craft-style-dual-energy-xray: conveyor deceleration, curtain sweep & 4-class Z-eff clearance', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 30, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 150, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 273, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.ok(s1.beltSpeedMs > 0 && s2.beltSpeedMs === 0, 'conveyor belt must decelerate cleanly to stop');
  assert.ok(s2.sweepX > s1.sweepX && s3.sweepX >= 0.99, 'scanning curtain must sweep across full viewport');
  assert.equal(s3.verdictMode, 'CLEAR');
  assert.equal(s3.items.length, 4);
});
