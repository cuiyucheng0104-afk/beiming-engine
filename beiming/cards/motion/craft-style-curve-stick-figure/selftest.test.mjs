import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { springStiffness: 20, strokeWeight: 5.2, accentColor: '#1f6fb2', paperTint: '#efe9d8' },
  frames: [0, 320, 546],
});

test('curve-stick-figure: PARAMS_SPEC matches card.json, dampedSpringStep converges, and lever lifts boulder in Act 2-3', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(evalMod.dampedSpringStep(1.0, 2.0, 12), 0);
  const settled = evalMod.dampedSpringStep(6.0, 1.0, 12);
  assert.ok(Math.abs(settled - 1) < 0.02, `spring should converge near 1 (got ${settled})`);

  const ctx = makeTestCtx(4102, 'lever-kinematics');
  const act1 = evalMod.evaluate(ctx, {}, 90, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 546, 0).styleState;
  assert.equal(act1.act, 1);
  assert.equal(act3.act, 3);
  assert.ok(act1.beamAngle > 0, 'boulder initially weighs beam down in Act 1');
  assert.ok(act3.beamAngle < -0.12 && act3.ratioVal >= 2.95, 'shifted fulcrum lifts boulder cleanly in Act 3');
  assert.ok(act3.handshakeP > 0.9 && act3.formulaPop > 0.95, 'handshake & equation settled by t=9.1s');
});
