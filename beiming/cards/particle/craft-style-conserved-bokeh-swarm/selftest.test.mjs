import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { particleCount: 220, bokehSpread: 1.55, shutterTrail: 0.92, warmCoreColor: '#FFAA44', accentOrbColor: '#7BE89A' },
  invalidParams: { particleCount: 999 },
  frames: [30, 300, 546],
});

test('particle.craft-style-conserved-bokeh-swarm: strict conservation across acts and 5 bokeh tiers', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 60, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 300, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 546, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.equal(s1.conservedCount, s2.conservedCount);
  assert.equal(s2.conservedCount, s3.conservedCount);
  assert.equal(s1.tierCounts.length, 5);
  assert.equal(s1.tierCounts.reduce((a, b) => a + b, 0), s1.conservedCount);
  assert.ok(s1.tierCounts.every((c) => c > 0), 'all 5 bokeh pyramid tiers must be populated');
  assert.ok(s2.galaxyMix > 0.7, 'Act 2 must form twin-arm spiral galaxy');
  assert.ok(s3.constellationMix > 0.9, 'Act 3 must settle into constellation ring');
});
