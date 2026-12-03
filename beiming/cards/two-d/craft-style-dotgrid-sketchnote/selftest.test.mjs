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
  paramMutation: { dotSpacing: 32, inkWobble: 2.0, cadenceStep: 3, markerColor: '#56c298', paperTint: '#f3efe2' },
  frames: [0, 96, 218],
});

test('dotgrid-sketchnote: PARAMS_SPEC matches card.json, 1-on-2 boil cadence holds, and 3-act nodes progress', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(3101, 'dotgrid-cadence');
  const s0 = evalMod.evaluate(ctx, {}, 12, 0).styleState;
  const s1 = evalMod.evaluate(ctx, {}, 13, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 14, 0).styleState;
  assert.equal(s0.boilPhase, s1.boilPhase, '1-on-2 cadence must hold boilPhase across frame pairs');
  assert.notEqual(s1.boilPhase, s2.boilPhase, '1-on-2 cadence must step boilPhase on next pair');

  const act1 = evalMod.evaluate(ctx, {}, 36, 0).styleState;
  const act3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;
  assert.equal(act1.act, 1);
  assert.equal(act3.act, 3);
  assert.ok(act1.node1Draw > 0.5 && act1.node4Draw === 0, 'Node 04 must wait until Act 2');
  assert.ok(act3.node4Draw > 0.99 && act3.summaryStamp > 0.95, 'Hero poster settles cleanly by t=9.1s');
});
