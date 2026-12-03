import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { beltSpeed: 1.8, misprintOffset: 2.6, paperGrain: 0.85, accentPipe: '#C83458' },
  invalidParams: { beltSpeed: 0.05 },
  frames: [12, 120, 218],
});

test('two-d.craft-style-cutaway-factory-flow: continuous belt & sequential 4-station activation', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 24, 0).styleState;  // t = 1.0s
  const s2 = evalMod.evaluate(ctx, {}, 120, 0).styleState; // t = 5.0s
  const s3 = evalMod.evaluate(ctx, {}, 218, 0).styleState; // t ~ 9.08s

  assert.ok(s1.beltDist < s2.beltDist && s2.beltDist < s3.beltDist, 'conveyor belt must advance monotonically');
  assert.equal(s1.activeStation, 1);
  assert.equal(s2.activeStation, 3);
  assert.equal(s3.activeStation, 4);
  assert.ok(s3.stationLit.every((v) => v > 0.95), 'all 4 stations must be lit in Act 3 hero view');
  assert.ok(s3.throughput > s1.throughput);
});
