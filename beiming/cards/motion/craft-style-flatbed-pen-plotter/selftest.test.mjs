import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { penSpeed: 220, inkDensity: 0.45, paperWarmth: 0.15, accentInk: '#1F5FA8' },
  invalidParams: { penSpeed: 10 },
  frames: [15, 135, 270],
});

test('motion.craft-style-flatbed-pen-plotter: trapezoidal kinematics monotonic & 4-pen progression', () => {
  assert.equal(evalMod.trapezoidProfile(0), 0);
  assert.equal(evalMod.trapezoidProfile(1), 1);
  assert.ok(evalMod.trapezoidProfile(0.25) < evalMod.trapezoidProfile(0.5));
  assert.ok(evalMod.trapezoidProfile(0.5) < evalMod.trapezoidProfile(0.75));

  const ctx = makeTestCtx();
  const act1 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const act2 = evalMod.evaluate(ctx, {}, 125, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 276, 0).styleState;

  assert.equal(act1.act, 1);
  assert.equal(act2.act, 2);
  assert.equal(act3.act, 3);
  assert.equal(act1.redP, 0, 'accent red pen must wait in dock during Act 1');
  assert.ok(act2.sepiaP > 0.25, 'sepia spirograph must progress in Act 2');
  assert.ok(act3.redP > 0.95 && act3.parkP > 0.85, 'red pen completes and parks cleanly in Act 3');
});
