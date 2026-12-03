import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { vortexStrength: 2.1, streamDensity: 200, flowSpeed: 1.75, calmInkColor: '#16283B', stormColor: '#D92B2B' },
  invalidParams: { vortexStrength: 5.0 },
  frames: [15, 140, 273],
});

test('post.craft-style-vector-flow-chart: cyclone intensification, NW tracking & physical wind field', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 18, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 150, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 273, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.ok(s2.cycloneIntensity > s1.cycloneIntensity, 'cyclone must intensify from Act 1 to Act 2');
  assert.ok(s3.cycloneX < s1.cycloneX && s3.cycloneY < s1.cycloneY, 'cyclone must track northwest across chart');
  assert.ok(s3.centralHpa < s1.centralHpa, 'central pressure must deepen as storm matures');
  assert.ok(s3.titleAlpha > 0.95, 'Act 3 cartouche title must settle by t=9.1s');
});
