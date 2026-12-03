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
  paramMutation: { colorOffset: 14, toothThreshold: 0.65, coralAccent: '#2b7a9b', canvasTint: '#efe8d6' },
  frames: [0, 108, 218],
});

test('stylus-offset-sketch: PARAMS_SPEC matches card.json, steady non-boiling progression, stylus exits by t=9.1s', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(5103, 'stylus-progression');
  const act1 = evalMod.evaluate(ctx, {}, 36, 0).styleState;
  const act2 = evalMod.evaluate(ctx, {}, 138, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.equal(act1.act, 1);
  assert.equal(act2.act, 2);
  assert.equal(act3.act, 3);
  assert.ok(act1.kettleDraw > 0.3 && act1.washKettle === 0, 'kettle contours must precede pastel offset wash');
  assert.ok(act2.pourFlow > 0.25 && act2.curveDraw > 0.1, 'Act 2 pours coffee and plots extraction curve');
  assert.ok(act3.wheelDraw > 0.99 && act3.stylusExit > 0.95, 'Flavor wheel completes and stylus exits cleanly by t=9.1s');
});
