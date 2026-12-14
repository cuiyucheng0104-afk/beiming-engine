import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, pixelDiffStats, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    tiltYawDeg: -26,
    tiltPitchDeg: 13,
    depthSpread: 1.65,
    dollyScale: 1.52,
    accentColor: '#3ec7ff',
  },
  invalidParams: { tiltYawDeg: 10 },
  frames: [12, 120, 273],
});

test('camera.craft-style-tilted-card-dolly: PARAMS_SPEC matches card.json and 3-act 2.5D choreography invariants hold', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  const ctx = makeTestCtx(9416, 'tilted-card-dolly');

  const sStart = evalMod.evaluate(ctx, {}, 6, 0).styleState;
  const sPeak = evalMod.evaluate(ctx, {}, 116, 0).styleState; // t = 3.87s (peak 2.5D tilt & ripple)
  const sPlay = evalMod.evaluate(ctx, {}, 180, 0).styleState; // t = 6.00s (timeline loaded, focus racking, playing)
  const sHero = evalMod.evaluate(ctx, {}, 273, 0).styleState; // t = 9.10s (poster dolly-in hero)

  // Act 1 -> Act 2 layer separation opens up and tilts workspace in 3D perspective
  assert.ok(sPeak.layerSep > 0.95, `Act 2 peak must open layerSep (got ${sPeak.layerSep})`);
  assert.ok(sPeak.yawDeg < -16 && sPeak.pitchDeg > 6, `Act 2 must tilt workspace (yaw=${sPeak.yawDeg}, pitch=${sPeak.pitchDeg})`);

  // Z-depth ordering separates rear library (< 0), center monitor (0), and foreground timeline (> 0)
  assert.ok(sPeak.panels.lib.z < sPeak.panels.mon.z && sPeak.panels.mon.z < sPeak.panels.tl.z,
    `panels must separate along Z (lib=${sPeak.panels.lib.z}, mon=${sPeak.panels.mon.z}, tl=${sPeak.panels.tl.z})`);

  // Click ripple activates right after click beat, clips fly in, and monitor starts playing
  assert.ok(sPeak.rippleProgress > 0 && sPeak.rippleProgress < 1, `click ripple must expand at 3.87s (got ${sPeak.rippleProgress})`);
  assert.equal(sStart.isPlaying, false);
  assert.equal(sPlay.isPlaying, true);
  assert.ok(sPlay.clipProgress[0] > 0.9, 'first timeline clip must settle after click');
  assert.ok(sPlay.waveformReveal > 0.95, 'waveform must finish revealing by 6.0s');

  // Optical focus racks from foreground timeline toward central monitor (depth -> 0)
  assert.ok(sPeak.focusDepth > 40, `focus must start on foreground layer (got ${sPeak.focusDepth})`);
  assert.ok(sHero.focusDepth < 1, `focus must rack to central monitor in Act 3 (got ${sHero.focusDepth})`);

  // Act 3 dolly push-in magnifies hero monitor while preserving a visible residual 2.5D tilt for the poster
  assert.ok(sHero.dollyPush > 0.98, `dollyPush must complete before 9.1s poster (got ${sHero.dollyPush})`);
  assert.ok(sHero.cameraScale > sPeak.cameraScale * 1.25, 'dolly-in must magnify camera scale significantly');
  assert.ok(Math.abs(sHero.yawDeg) >= 9.0 && sHero.layerSep >= 0.55, 'Act 3 poster must retain visible tilted card separation');
  assert.ok(sHero.titleAlpha > 0.98, 'closing title must settle cleanly by t=9.1s');
});

test('camera.craft-style-tilted-card-dolly: process() responds to dolly zoom and renders dark studio border outside tilted card', () => {
  const ctx = makeTestCtx(9417, 'tilted-card-dolly-proc');
  const src = makeTestPatternRgba(80, 45);
  const h = compMod.create(ctx, {});

  h.apply(116, 0);
  const outPeak = h.object.process(src, [80, 45]);
  h.apply(273, 0);
  const outHero = h.object.process(src, [80, 45]);
  h.dispose();

  const delta = pixelDiffStats(outPeak, outHero);
  assert.ok(delta.changedRatio > 0.25 && delta.meanAbsDiff > 4,
    `process() must visibly shift perspective/dolly between Act 2 and Act 3 (ratio=${delta.changedRatio.toFixed(3)}, mean=${delta.meanAbsDiff.toFixed(2)})`);

  // Top-left corner pixel lies outside the tilted card at Act 2 peak -> dark studio navy tone
  const cornerLuma = (outPeak[0] + outPeak[1] + outPeak[2]) / 3;
  assert.ok(cornerLuma < 45, `outer studio backdrop corner must stay dark (luma=${cornerLuma.toFixed(1)})`);
});

test('camera.craft-style-tilted-card-dolly: comp.mjs strictly uses repository OFL font subsets without system fallback', () => {
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.equal(/sans-serif|monospace|\bserif\b/i.test(src), false, 'comp.mjs must not specify system fallback fonts');

  const allowedAll = new Set(
    [...compMod.FONT_SUBSET_GLYPHS.MaShanZheng, ...compMod.FONT_SUBSET_GLYPHS.NotoSansSC, ...compMod.FONT_SUBSET_GLYPHS.Barlow],
  );
  const literalFillTexts = [
    '北冥',
    '· 远洋导航 · 概念样片',
    'AI 概念样片',
    'AI 识别中…',
    'AI 已发送',
    '概念样片 · 08',
    '远洋 · 01',
    '吴淞口 · 02',
    '导航 · 03',
    '短片 · 04',
    '样片 · 05',
    '23km · 06',
    '05:54 · 07',
    '06:00 · 08',
    '品牌短片 · 吴淞口 23km',
    '23km · 05:54',
    '100%',
    '导航 · AI',
    '远洋',
    '导航',
    '识别',
    '提醒',
    '截止',
    '短片 · 05:54 · 06:00',
    '吴淞口 · 23km',
    '远洋导航',
    '识别中…',
    '已发送 · 06:00',
    '远洋短片 · 吴淞口 23km',
    '05:54 · 06:00',
  ];
  for (const s of literalFillTexts) {
    for (const ch of s) {
      assert.ok(allowedAll.has(ch), `glyph ${JSON.stringify(ch)} in ${JSON.stringify(s)} is missing from repository font subsets`);
    }
  }
});
