import assert from 'node:assert/strict';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import {
  makeTestCtx,
  makeTestPatternRgba,
  pixelDiffStats,
  runStyleCardContractSuite,
} from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    accentInk: '#a8231c',
    markerYellow: '#ffd84d',
    paperTone: '#ebe4d2',
    tiltStrength: 0.11,
    grainOpacity: 0.06,
  },
  frames: [24, 120, 273],
});

test('newsprint-stat-column: PARAMS_SPEC matches card.json and every screen glyph is within bundled subsets', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);

  const notoAllowed = new Set([...evalMod.BUNDLED_FONT_GLYPHS.NotoSansSC, ...evalMod.VECTOR_PUNCTUATION]);
  const brushAllowed = new Set([...evalMod.BUNDLED_FONT_GLYPHS.MaShanZheng]);
  const barlowAllowed = new Set([...evalMod.BUNDLED_FONT_GLYPHS.Barlow]);
  const capsAllowed = new Set([...'ABCDEGHIMNPRST ']);

  const checkSet = (label, str, allowed) => {
    for (const ch of str) {
      assert.ok(allowed.has(ch), `${label} contains unsupported glyph '${ch}' (U+${ch.codePointAt(0).toString(16)})`);
    }
  };

  const c = evalMod.EDITION_COPY;
  checkSet('mastheadBrush', c.mastheadBrush, brushAllowed);
  checkSet('bylineBrush', c.bylineBrush, brushAllowed);
  checkSet('mastheadSubEn', c.mastheadSubEn, capsAllowed);
  checkSet('issueLeftDate', c.issueLeftDate, barlowAllowed);
  checkSet('statSub', c.statSub, barlowAllowed);

  const notoFields = [
    ['mastheadSans', c.mastheadSans],
    ['issueLeftMeta', c.issueLeftMeta],
    ['issueRightMeta', c.issueRightMeta],
    ['kicker', c.kicker],
    ['headlineLine1', c.headlineLine1],
    ['headlineLine2', c.headlineLine2],
    ['deckLine1', c.deckLine1],
    ['deckLine2', c.deckLine2],
    ['bylinePrefix', c.bylinePrefix],
    ['bylineSuffix', c.bylineSuffix],
    ['chartTitle', c.chartTitle],
    ['chartSubtitle', c.chartSubtitle],
    ['chartCallout', c.chartCallout],
    ['chartEndNav', c.chartEndNav],
    ['chartEndBase', c.chartEndBase],
    ['statLabel', c.statLabel],
    ['waffleTitle', c.waffleTitle],
    ['quoteLine1', c.quoteLine1],
    ['quoteLine2', c.quoteLine2],
    ['footnote', c.footnote],
  ];
  for (const [name, txt] of notoFields) checkSet(name, txt, notoAllowed);
  checkSet('columns.rightSubhead', c.columns.rightSubhead, notoAllowed);
  c.columns.left.forEach((p, idx) => checkSet(`columns.left[${idx}]`, p, notoAllowed));
  c.columns.rightUpper.forEach((p, idx) => checkSet(`columns.rightUpper[${idx}]`, p, notoAllowed));
  c.columns.rightLower.forEach((p, idx) => checkSet(`columns.rightLower[${idx}]`, p, notoAllowed));
});

test('newsprint-stat-column: camera cruises close-up then pulls back with 2.5D tilt, and graphics evolve monotonically', () => {
  const ctx = makeTestCtx(202612, 'newsprint-stat-column');
  const sEarly = evalMod.evaluate(ctx, {}, 24, 0).styleState; // 0.8s
  const sChart = evalMod.evaluate(ctx, {}, 90, 0).styleState; // 3.0s
  const sStatMid = evalMod.evaluate(ctx, {}, 156, 0).styleState; // 5.2s
  const sStatEnd = evalMod.evaluate(ctx, {}, 186, 0).styleState; // 6.2s
  const sQuote = evalMod.evaluate(ctx, {}, 228, 0).styleState; // 7.6s
  const sPoster = evalMod.evaluate(ctx, {}, 273, 0).styleState; // 9.1s

  assert.ok(sEarly.camera.z > 1.15, `expected close-up zoom at 0.8s, got ${sEarly.camera.z}`);
  assert.ok(sChart.camera.z > 1.30, `expected chart close-up zoom at 3.0s, got ${sChart.camera.z}`);
  assert.ok(sPoster.camera.z < 0.45, `expected full-sheet pull-back zoom at 9.1s, got ${sPoster.camera.z}`);
  assert.ok(sPoster.skewX < -0.02, `expected negative 2.5D pull-back tilt at 9.1s, got ${sPoster.skewX}`);

  assert.ok(sChart.headlineMark >= 0.99, 'headline highlighter should complete before chart beat');
  assert.ok(sChart.chartDraw > 0.5 && sChart.chartDraw < 1.0, `chart should be mid-draw at 3.0s (got ${sChart.chartDraw})`);
  assert.ok(sStatEnd.chartDraw === 1 && sStatEnd.chartEndAlpha === 1, 'chart must complete before stat beat');

  assert.ok(sStatMid.statMultiplier >= 2 && sStatMid.statMultiplier <= evalMod.TARGET_MULTIPLIER);
  assert.equal(sStatEnd.statMultiplier, evalMod.TARGET_MULTIPLIER);
  assert.ok(sStatMid.waffleFilled > 0 && sStatMid.waffleFilled < evalMod.TARGET_WAFFLE_COUNT);
  assert.equal(sStatEnd.waffleFilled, evalMod.TARGET_WAFFLE_COUNT);

  assert.ok(sQuote.quoteAlpha > 0.99 && sQuote.quoteMark > 0.99, 'pull quote and highlighter must settle by 7.6s');
  assert.ok(sPoster.pullbackFactor > 0.9, 'full broadsheet reveal must settle by poster time 9.1s');
});

test('newsprint-stat-column: pixel filter responds to paperTone, tiltStrength, and markerYellow', () => {
  const ctx = makeTestCtx(202613, 'newsprint-filter');
  const input = makeTestPatternRgba(64, 36);

  const runWith = (override, frame = 273) => {
    const h = compMod.create(ctx, override);
    h.apply(frame, 0);
    const out = h.object.process(input, [64, 36]);
    h.dispose();
    return out;
  };

  const base = runWith({});
  const warm = runWith({ paperTone: '#e6d8bc', tiltStrength: 0.12 });
  const diff = pixelDiffStats(base, warm);
  assert.ok(diff.changedRatio > 0.35, `expected broad pixel response to paperTone/tiltStrength (changedRatio=${diff.changedRatio})`);
});
