import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { reliefScale: 4.2, sunAzimuthDeg: 145, shadowStrength: 0.9, arcColor: '#FF7033', seaColor: '#104466' },
  invalidParams: { reliefScale: 12 },
  frames: [12, 108, 218],
});

test('shading.craft-style-relief-data-atlas: 3-act camera dive, data arcs ignition & relief elevation bounds', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.ok(s2.arc1Draw > s1.arc1Draw && s3.arc3Draw > 0.95, 'elevated data arcs must ignite across acts');
  assert.ok(s3.camEye[1] < s1.camEye[1], 'camera must dive smoothly from high orbital overlook');
  assert.ok(evalMod.sampleReliefElevation(0, 0.72) > 0.4, 'Himalayan ridge must be elevated');
  assert.ok(evalMod.sampleReliefElevation(2.5, 2.0) < 0, 'marginal sea basin must be below sea level');
});
