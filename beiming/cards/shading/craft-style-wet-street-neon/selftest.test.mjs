import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { bpm: 148, rainIntensity: 1.35, wetReflect: 0.45, neonRedColor: '#FF2D55', argonCyanColor: '#00F0FF' },
  invalidParams: { bpm: 240 },
  frames: [15, 145, 273],
});

test('shading.craft-style-wet-street-neon: beat-synced circuit ignition, steam step-cut & hero settle', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 6, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 150, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 273, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.equal(s1.signs.coffee, 0, 'coffee sign should not be lit yet at t=0.2s');
  assert.ok(s2.signs.bistro > 0.9 && s2.signs.ramen > 0.9 && s2.signs.coffee > 0.9, 'all signs must ignite by Act 2');
  assert.ok(s3.signs.bistro > 0.9 && s3.signs.h24 > 0.9 && s3.signs.ramen > 0.9 && s3.signs.coffee > 0.9, 'all hero signs solidly lit at t=9.1s');
  assert.ok(s3.steamStep >= 0 && s3.steamStep <= 2, 'steamStep must be discrete 0..2 circuit state');
  assert.ok(s3.titleAlpha > 0.95, 'Act 3 title plaque must settle by t=9.1s');
});
