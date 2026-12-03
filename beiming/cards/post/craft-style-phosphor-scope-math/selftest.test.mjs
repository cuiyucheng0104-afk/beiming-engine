import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { freqRatioX: 2, freqRatioY: 5, phosphorGlow: 1.35, phosphorColor: '#36FF9E', cursorColor: '#FF9A2E' },
  invalidParams: { freqRatioX: 12 },
  frames: [15, 145, 273],
});

test('post.craft-style-phosphor-scope-math: real harmonic Lissajous lock, Fourier order & amber cursor', () => {
  const ctx = makeTestCtx();
  const s1 = evalMod.evaluate(ctx, {}, 18, 0).styleState;
  const s2 = evalMod.evaluate(ctx, {}, 150, 0).styleState;
  const s3 = evalMod.evaluate(ctx, {}, 273, 0).styleState;

  assert.equal(s1.act, 1);
  assert.equal(s2.act, 2);
  assert.equal(s3.act, 3);
  assert.equal(s1.fourierHarmonics, 1);
  assert.ok(s2.fourierHarmonics >= 3 && s3.fourierHarmonics === 7, 'Fourier odd harmonics must climb to N=7');
  assert.equal(s3.activeFx, 3);
  assert.equal(s3.activeFy, 4);
  assert.ok(s3.cursor.lock > 0.95, 'amber trigger cursor must lock onto peak node');
  assert.ok(s3.titleAlpha > 0.95, 'Act 3 title must settle by t=9.1s');
});
