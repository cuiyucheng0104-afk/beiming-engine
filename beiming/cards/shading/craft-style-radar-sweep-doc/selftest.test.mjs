import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { sweepRate: 0.45, phosphorDecay: 0.7, beamWidthDeg: 30, echoColor: '#38B8FF', targetColor: '#FF8A38' },
  invalidParams: { beamWidthDeg: 180 },
  frames: [12, 108, 216],
});

test('shading.craft-style-radar-sweep-doc: analytic sweep progression, radial pulses & hero vessel tracking', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 19, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 116, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 220, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.ok(s2.beamAngle > s1.beamAngle && s3.beamAngle > s2.beamAngle, 'beamAngle must advance monotonically');
  assert.equal(s2.vessels.length, 5);
  assert.equal(s2.vessels[0].hero, true);
  assert.equal(s2.vessels[0].wakes.length, 4);
  assert.ok(s2.reefAlert === true, 'shoal proximity alert must trigger as TGT-01 crosses central shoal in Act 2');
  assert.ok(s3.titleScan > 0.95, 'Act 3 documentary title scan-bar must finish revealing');
});
