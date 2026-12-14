// 来源：本文件参考 肖雄 sy-style-100 固定快照里 17-editorial 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/17-editorial/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/newsprint-stat-column data evaluator:
// 30fps editorial broadsheet camera cruise (log-space zoom + pull-back 2.5D tilt),
// highlighter sweeps, comparative telemetry line chart, big-figure counter, waffle grid & pull quote.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInOutCubic,
  easeInOutSine,
  easeOutBack,
  easeOutCubic,
  invLerp,
  lerp,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-newsprint-stat-column';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const SHEET_SIZE = Object.freeze({ width: 1560, height: 2520 });

export const PARAMS_SPEC = Object.freeze({
  accentInk: { type: 'color', unit: 'none', space: 'display', default: '#c43129', coupling: 'view-transform' },
  markerYellow: { type: 'color', unit: 'none', space: 'display', default: '#f7d036', coupling: 'view-transform' },
  paperTone: { type: 'color', unit: 'none', space: 'display', default: '#f3efe4', coupling: 'view-transform' },
  tiltStrength: { type: 'number', unit: 'none', range: [0.0, 0.14], default: 0.055, coupling: 'view-transform' },
  grainOpacity: { type: 'number', unit: 'none', range: [0.0, 0.08], default: 0.028, coupling: 'resolution' },
});

// Character whitelists matching the exact glyph subsets shipped in repository fonts/.
export const BUNDLED_FONT_GLYPHS = Object.freeze({
  MaShanZheng: ' 冥北',
  Barlow: ' %.0123456789:AIKMkm·…',
  NotoSansSC: ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
});

// Pure-vector punctuation marks drawn by code (never passed to ctx.fillText).
export const VECTOR_PUNCTUATION = Object.freeze('，。；：');

// Original Beiming maritime dispatch copy (every glyph strictly within bundled fonts or vector punctuation).
export const EDITION_COPY = Object.freeze({
  mastheadBrush: '北冥',
  mastheadSans: '远洋航书',
  mastheadSubEn: 'BEIMING MARITIME DISPATCH',
  issueLeftDate: '2026·12·14',
  issueLeftMeta: ' · 吴淞口发 · 024',
  issueRightMeta: '分样 4 片 · 100%',
  kicker: '远洋 · 航距分样',
  headlineLine1: '识镜导航，',
  headlineLine2: '远洋航距提能',
  deckLine1: '吴淞口发航 12 分样：未有识镜导航，短距止 210km；',
  deckLine2: '已有导钟识镜，远洋复航提能 1480km。',
  bylinePrefix: '书：吴淞口航识    片：',
  bylineBrush: '北冥',
  bylineSuffix: '导钟分样',
  chartTitle: '远洋航距 · km',
  chartSubtitle: '吴淞口分样 · 12 回',
  chartCallout: '06 回：已发导镜',
  chartEndNav: '导航 1480km',
  chartEndBase: '未导 210km',
  statLabel: '远洋航距提能',
  statSub: '210km · 1480km',
  waffleTitle: '72% 航牌已有识镜导航',
  quoteLine1: '镜钟能导远，',
  quoteLine2: '远洋能回还。',
  footnote: '概书：分样 12 回 · 吴淞口远洋航距样片 · 100%',
  columns: Object.freeze({
    left: Object.freeze([
      '吴淞口远洋分样已发 12 回，航钟未止。未有识镜导航，远航短距止 210km，还航回口，远送有截，眼识未远。',
      '已有导钟识镜，航牌分样有概。06 回发航，导航已醒，航距提能 1480km，远洋复航未止，还口有钟。远送提能分样，短距已别。',
      '中洋分样 100 片，72% 航牌已有导镜。短距截分，远距能提，航识回复有样，远送奇能，回航有念。吴淞口发航，分片有书。',
      '航钟能醒眼，识镜能导远。未有航识，远洋止口；已有航识，远洋能还。分样复提，航距分别 210km · 1480km，远洋航能已醒。',
      '吴淞口远洋航牌分样概书：12 回复航未止，短距 210km · 远导 1480km，分别有样，航识远送未截。',
      '回航有钟，远送有镜：分样 100 片中，远洋复航已有概样，导航提能未有止。',
    ]),
    rightSubhead: '导镜 · 分样概书',
    rightUpper: Object.freeze([
      '吴淞口书：航牌远送，有钟有镜，分样未止。远洋奇概，品别有样，复航提能，乐识远洋。',
      '12 回分样分别发书：未导短航止中洋，已导复航还远口，航牌提能 72% 分样有概。',
      '远洋有镜，航钟未止；短距已提，复航能回。分样 100 片中，72 片已发导镜航牌。',
    ]),
    rightLower: Object.freeze([
      '分样概书：短距还口 210km，远导复航 1480km，航能已提，导镜未止；吴淞口远洋分样 12 回复书有样。',
    ]),
  }),
});

// 12-voyage comparison series in kilometers (illustrative Beiming maritime survey).
export const VOYAGE_SERIES = Object.freeze({
  maxKm: 1500,
  stepKm: 500,
  pivotIndex: 5,
  baseline: Object.freeze([180, 210, 195, 230, 200, 215, 240, 190, 220, 205, 225, 210]),
  guided: Object.freeze([190, 215, 240, 290, 420, 640, 820, 960, 1120, 1260, 1380, 1480]),
});

export const TARGET_MULTIPLIER = 7;
export const TARGET_WAFFLE_COUNT = 72;

// Reader's-eye camera waypoints in broadsheet page coordinates [x, y, zoom].
const CAMERA_WAYPOINTS = Object.freeze([
  { t: 0.0, x: 590, y: 545, z: 1.36 },
  { t: 1.35, x: 645, y: 590, z: 1.24 },
  { t: 2.05, x: 1120, y: 555, z: 1.44 },
  { t: 4.05, x: 1180, y: 585, z: 1.38 },
  { t: 4.85, x: 780, y: 2180, z: 1.24 },
  { t: 6.15, x: 780, y: 2195, z: 1.20 },
  { t: 6.95, x: 1105, y: 1710, z: 1.34 },
  { t: 7.90, x: 1120, y: 1720, z: 1.30 },
  { t: 9.05, x: 780, y: 1260, z: 0.405 },
  { t: 10.0, x: 780, y: 1260, z: 0.398 },
]);

function sampleCamera(t) {
  let idx = 0;
  while (idx < CAMERA_WAYPOINTS.length - 2 && t > CAMERA_WAYPOINTS[idx + 1].t) idx++;
  const a = CAMERA_WAYPOINTS[idx];
  const b = CAMERA_WAYPOINTS[idx + 1];
  const rawU = clamp(invLerp(a.t, b.t, t), 0, 1);
  const u = easeInOutCubic(rawU);
  // Log-space zoom keeps apparent angular speed steady during big pull-backs.
  const z = Math.exp(lerp(Math.log(a.z), Math.log(b.z), u));
  return {
    x: lerp(a.x, b.x, u),
    y: lerp(a.y, b.y, u),
    z,
  };
}

function windowEase(t, start, dur, easeFn = easeOutCubic) {
  return easeFn(clamp((t - start) / Math.max(1e-4, dur), 0, 1));
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  const camera = sampleCamera(t);
  const pullbackFactor = clamp((1.0 - camera.z) / 0.62, 0, 1);
  const skewX = -params.tiltStrength * pullbackFactor;

  // Stage beats synced to camera stops:
  // 1. Headline highlighter sweep (mid-sweep right at contact-sheet t=0.8s!)
  const headlineMark = windowEase(t, 0.55, 0.52, easeInOutSine);

  // 2. Comparative line chart reveal, trace, pivot callout, end labels
  const chartBoxAlpha = windowEase(t, 1.42, 0.45, easeOutCubic);
  const chartDraw = clamp((t - 1.70) / 1.65, 0, 1);
  const chartCallout = windowEase(t, 2.68, 0.38, easeOutBack);
  const chartEndAlpha = windowEase(t, 3.30, 0.34, easeOutCubic);

  // 3. Big multiplier counter + 100-cell waffle grid
  const statBandAlpha = windowEase(t, 4.45, 0.42, easeOutCubic);
  const counterProgress = clamp((t - 4.58) / 0.88, 0, 1);
  const statMultiplier = Math.min(
    TARGET_MULTIPLIER,
    1 + Math.floor(counterProgress * (TARGET_MULTIPLIER - 0.001)),
  );
  const waffleProgress = clamp((t - 4.88) / 1.08, 0, 1);
  const waffleFilled = Math.min(
    TARGET_WAFFLE_COUNT,
    Math.floor(waffleProgress * (TARGET_WAFFLE_COUNT + 0.999)),
  );

  // 4. Right-column pull quote & second highlighter sweep
  const quoteAlpha = windowEase(t, 6.38, 0.46, easeOutCubic);
  const quoteMark = windowEase(t, 6.98, 0.48, easeInOutSine);

  // 5. Film-cadence print grain tick (24Hz discrete refresh over 30fps smooth camera)
  const grainTick = Math.floor(t * 24);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      camera,
      pullbackFactor,
      skewX,
      headlineMark,
      chartBoxAlpha,
      chartDraw,
      chartCallout,
      chartEndAlpha,
      statBandAlpha,
      statMultiplier,
      waffleProgress,
      waffleFilled,
      quoteAlpha,
      quoteMark,
      grainTick,
      params,
    },
  };
}
