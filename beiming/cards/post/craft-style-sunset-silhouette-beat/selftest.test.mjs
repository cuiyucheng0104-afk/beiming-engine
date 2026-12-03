import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { bpm: 142, sunElevation: 0.72, rayIntensity: 0.25, waterRipple: 0.15 },
  invalidParams: { bpm: 40 },
  frames: [15, 135, 270],
});

test('post.craft-style-sunset-silhouette-beat: dual-clock climax freeze holds subject while sun sinks', () => {
  const ctx = makeTestCtx();
  const sFreezeA = evalMod.evaluate(ctx, {}, 168, 0).styleState; // t = 5.6s
  const sFreezeB = evalMod.evaluate(ctx, {}, 189, 0).styleState; // t = 6.3s
  const sHero = evalMod.evaluate(ctx, {}, 273, 0).styleState;    // t = 9.1s

  assert.equal(sFreezeA.isFrozen, true);
  assert.equal(sFreezeB.isFrozen, true);
  assert.equal(sFreezeA.subjectTime, sFreezeB.subjectTime, 'subject clock must freeze during climax');
  assert.ok(sFreezeB.sunAlt < sFreezeA.sunAlt, 'sun altitude must continue descending during freeze');
  assert.equal(sHero.act, 3);
  assert.ok(sHero.titleReveal > 0.95, 'hero title must be fully settled by t=9.1s');
});
