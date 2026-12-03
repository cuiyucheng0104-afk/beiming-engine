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
  paramMutation: { cutawayDepth: 0.45, lineTierScale: 1.5, pathAccent: '#1877b8', paperTint: '#ebe7da' },
  frames: [0, 120, 218],
});

test('cad-cutaway-lines: PARAMS_SPEC matches card.json, cutaway peels open in Act 2, and rotor rotates continuously', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(7105, 'cad-cutaway');
  const act1 = evalMod.evaluate(ctx, {}, 36, 0).styleState;
  const act2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.equal(act1.act, 1);
  assert.equal(act2.act, 2);
  assert.equal(act3.act, 3);
  assert.equal(act1.cutawayOpen, 0, 'casing stays closed in Act 1');
  assert.ok(act2.cutawayOpen > 0.65, 'casing peels open in Act 2');
  assert.ok(act3.airflowP > 0.99 && act3.titleBlockP > 0.95, 'core airflow & engineering title block settle by t=9.1s');
  assert.notEqual(act1.rotorAngle, act2.rotorAngle, 'rotor blades spin smoothly across frames');
});
