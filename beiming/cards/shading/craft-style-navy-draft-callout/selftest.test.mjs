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
  paramMutation: {
    explodeFactor: 0.55,
    lineGain: 1.55,
    paperNavy: '#134c9c',
    scanGlow: '#9ee6ff',
  },
  frames: [24, 174, 276],
});

test('navy-draft-callout: PARAMS_SPEC matches card.json and 30fps three-act choreography is monotonic', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(evalMod.NATIVE_FPS, 30);

  const ctx = makeTestCtx(9020, 'navy-draft-callout');
  const sPlot = evalMod.evaluate(ctx, {}, 24, 0).styleState;    // t = 0.8s (drawing on)
  const sCallout = evalMod.evaluate(ctx, {}, 78, 0).styleState; // t = 2.6s (full callouts)
  const sCollapse = evalMod.evaluate(ctx, {}, 135, 0).styleState; // t = 4.5s (collapsing)
  const sScan = evalMod.evaluate(ctx, {}, 174, 0).styleState;   // t = 5.8s (mid scanline wipe)
  const sHero = evalMod.evaluate(ctx, {}, 276, 0).styleState;   // t = 9.2s (dark studio hero)

  assert.ok(sPlot.revealProgress > 0.1 && sPlot.revealProgress < 0.7, 'plotter reveal progresses across Act 1');
  assert.equal(sCallout.explodeAmount, 1.0, 'stack remains fully exploded during callout beat');
  assert.ok(sCallout.calloutProgress.every((k) => k > 0.9), 'all 6 numbered callouts are fully visible by t=2.6s');
  assert.ok(sCallout.explodedDimAlpha > 0.9, 'exploded dimension lines appear cleanly');

  assert.ok(sCollapse.explodeAmount < 0.6 && sCollapse.explodeAmount > 0.05, 'parts smoothly assemble in Act 2');
  assert.ok(sScan.scanLineY > 0.25 && sScan.scanLineY < 0.75, 'horizontal scanline crosses mid-screen near t=5.8s');
  assert.ok(sScan.scanActive > 0.7, 'scanline glow is active during transition');

  assert.ok(sHero.scanLineY > 1.0, 'blueprint fully transitions to dark studio in Act 3');
  assert.ok(sHero.heroCaptionAlpha > 0.99, 'left hero caption settles cleanly in Act 3');
  assert.ok(sHero.camTarget[0] < -0.8, 'camera offsets target left so product frames on right in Act 3');
});

test('navy-draft-callout: all NotoSansSC subset strings contain only glyphs shipped in repo fonts', () => {
  const allowed = new Set([...compMod.NOTO_ALLOWED]);
  const allStrings = [
    ...compMod.CALLOUT_LABELS,
    compMod.SHEET_TITLE_ZH,
    ...compMod.HERO_TITLE_LINES,
  ];
  for (const str of allStrings) {
    for (const ch of str) {
      assert.ok(allowed.has(ch), `character ${JSON.stringify(ch)} in ${JSON.stringify(str)} is missing from repo NotoSansSC subset`);
    }
  }
});

test('navy-draft-callout: pixel process produces distinct navy blueprint vs dark studio zones around scanline', () => {
  const ctx = makeTestCtx(9021, 'navy-scan-split');
  const handle = compMod.create(ctx, {});
  const w = 64, h = 36;
  const flat = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < flat.length; i += 4) {
    flat[i] = 110; flat[i + 1] = 110; flat[i + 2] = 110; flat[i + 3] = 255;
  }

  handle.apply(174, 0); // t = 5.8s, scanline crosses mid-height
  const out = handle.object.process(flat, [w, h]);
  handle.dispose();

  // Top zone (above scanline): dark studio neutral-cool tone
  const topIdx = (3 * w + 32) * 4;
  // Bottom zone (below scanline): deep cobalt navy (blue dominates red strongly)
  const botIdx = ((h - 4) * w + 32) * 4;
  assert.ok(out[botIdx + 2] > out[botIdx] + 45, `bottom blueprint zone must be distinctly navy blue (r=${out[botIdx]}, b=${out[botIdx + 2]})`);
  assert.ok(out[botIdx + 2] > out[topIdx + 2] + 25, `blueprint zone blue (${out[botIdx + 2]}) must exceed dark studio zone blue (${out[topIdx + 2]})`);
});
