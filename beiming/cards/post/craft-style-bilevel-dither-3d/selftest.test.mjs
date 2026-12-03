import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, pixelDiffStats, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { ditherMode: 'atkinson', pixelScale: 4, contrastBias: -0.18, inkColor: '#0E1520', paperColor: '#FAF4E0' },
  invalidParams: { ditherMode: 'invalid-mode' },
  frames: [20, 120, 260],
});

test('post.craft-style-bilevel-dither-3d: strict <= 2 unique RGB colors across all dither modes', () => {
  const ctx = makeTestCtx();
  const img = makeTestPatternRgba(64, 36);
  const modes = ['bayer8', 'atkinson', 'halftone45'];
  const outputs = {};

  for (const ditherMode of modes) {
    const h = compMod.create(ctx, { ditherMode, pixelScale: 2 });
    h.apply(120, 0);
    const out = h.object.process(img, [64, 36]);
    h.dispose();
    const colors = new Set();
    for (let i = 0; i < out.length; i += 4) {
      colors.add(`${out[i]},${out[i + 1]},${out[i + 2]}`);
    }
    assert.ok(colors.size <= 2, `${ditherMode} produced ${colors.size} unique colors (must be <= 2)`);
    assert.ok(colors.size === 2, `${ditherMode} should use both ink and paper on rich input`);
    outputs[ditherMode] = out;
  }

  assert.ok(pixelDiffStats(outputs.bayer8, outputs.atkinson).changedPixels > 20, 'bayer8 and atkinson must differ');
  assert.ok(pixelDiffStats(outputs.bayer8, outputs.halftone45).changedPixels > 20, 'bayer8 and halftone45 must differ');
});

test('post.craft-style-bilevel-dither-3d: cross-media transitions & power-of-2 block resolve schedule', () => {
  const ctx = makeTestCtx();
  const sOpen = evalMod.evaluate(ctx, {}, 3, 0).styleState;
  const sAct2a = evalMod.evaluate(ctx, {}, 120, 0).styleState;
  const sAct2b = evalMod.evaluate(ctx, {}, 174, 0).styleState;
  const sFlash = evalMod.evaluate(ctx, {}, 201, 0).styleState;
  const sAct3 = evalMod.evaluate(ctx, {}, 276, 0).styleState;

  assert.ok([1, 2, 4, 8, 16].includes(sOpen.resolveBlock) && sOpen.resolveBlock > 1);
  assert.equal(sAct2a.modeTop, 'atkinson');
  assert.equal(sAct2b.modeTop, 'halftone45');
  assert.equal(sFlash.invertFlash, true);
  assert.equal(sAct3.resolveBlock, 1);
  assert.equal(sAct3.invertFlash, false);
});
