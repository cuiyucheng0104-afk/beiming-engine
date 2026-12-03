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
  paramMutation: { inkDensity: 0.55, chiselWidth: 8.5, cobaltInk: '#1c6d7a', vermilionInk: '#c2294d', paperTint: '#f2f0e8' },
  frames: [0, 120, 218],
});

test('tri-ink-marker: PARAMS_SPEC matches card.json, strict Black -> Cobalt -> Vermilion order, and 1-on-2 boil', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(6104, 'tri-ink-order');
  const act1 = evalMod.evaluate(ctx, {}, 48, 0).styleState;
  const act2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;

  assert.equal(act1.act, 1);
  assert.equal(act2.act, 2);
  assert.equal(act3.act, 3);
  assert.ok(act1.blackStreet > 0.8 && act1.cobaltShadow === 0 && act1.redStripe === 0, 'Act 1 is strictly Black marker');
  assert.ok(act2.cobaltShadow > 0.5 && act2.redStripe === 0, 'Act 2 is Cobalt shadow before Vermilion');
  assert.ok(act3.redStripe > 0.99 && act3.redArrows > 0.99 && act3.titleStamp > 0.95, 'Act 3 Vermilion focal completes by t=9.1s');

  const s0 = evalMod.evaluate(ctx, {}, 10, 0).styleState;
  const s1 = evalMod.evaluate(ctx, {}, 11, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 12, 0).styleState;
  assert.equal(s0.boilPhase, s1.boilPhase);
  assert.notEqual(s1.boilPhase, s2.boilPhase);
});
