import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { agentCount: 48, hopHeight: 1.6, boardGrid: 0.9, boardColor: '#EDE4D3', accentColor: '#C83A2B' },
  invalidParams: { agentCount: 400 },
  frames: [12, 108, 218],
});

test('motion.craft-style-flocked-agent-board: deterministic Galton board settlement & empirical bell-curve stats', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 24, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 218, 0).styleState;

  assert.equal(s1.agents.length, 80);
  assert.ok(s2.settledTotal > s1.settledTotal, 'figurines must progressively settle into histogram slots');
  assert.equal(s3.settledTotal, 80, 'all 80 figurines must be settled cleanly by hero frame t=9.1s');
  assert.ok(s3.meanBin >= 2.3 && s3.meanBin <= 3.7, `empirical mean (${s3.meanBin}) should sit near binomial center 3.0`);
  assert.ok(s3.bellCurveReveal > 0.95, 'Act 3 theoretical bell curve must finish revealing');
});
