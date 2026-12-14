// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 news-package 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/news-package/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/studio-lowerthird-reel, data side. A harbour station's 17:00 bulletin cut on a beat grid: the brand plate
// punches in and docks as the corner bug, a rundown of tonight's stories flips in row by row, then two stories,
// each reduced to one graphic (a split-flap deadline board, a line that crosses a dashed safe line). Every
// picture owns its package (lower-third strap with category tab, source line, corner tag), so a band wipe
// brushes the old headline off with the old picture. Every value is a pure function of the frame index.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-studio-lowerthird-reel';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  bpm: { type: 'number', unit: 'bpm', range: [100, 140], default: 120, coupling: 'none' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#F4AE1A', coupling: 'view-transform' },
  brassColor: { type: 'color', unit: 'none', space: 'display', default: '#C49E5E', coupling: 'view-transform' },
  wipeBeats: { type: 'number', unit: 'beat', range: [0.4, 1], default: 0.6, coupling: 'none' },
  plateGrain: { type: 'number', unit: 'none', range: [0, 0.15], default: 0.07, coupling: 'none' },
  vignette: { type: 'number', unit: 'none', range: [0, 0.8], default: 0.5, coupling: 'none' },
});

// ---- The reel. Times are beats; a picture's cues are local beats from its own start (negative = under the band).

export const REEL = Object.freeze([
  Object.freeze({ key: 'sting', start: 0, end: 3 }),
  Object.freeze({ key: 'rundown', start: 3, end: 7 }),
  Object.freeze({ key: 'board', start: 7, end: 12 }),
  Object.freeze({ key: 'chart', start: 12, end: 20 }),
]);

/** Half-width of the wipe band (accent body + ink hairline + brass edge) as a fraction of frame width. */
export const BAND_SPAN = 0.06;
/** Strap words flip in this many beats (0.32 s at 120 bpm). */
export const FLIP_BEATS = 0.64;

export const CUES = Object.freeze({
  sting: Object.freeze({
    slashA: [0.08, 0.52],
    slashB: [0.2, 0.52],
    punch: [0.32, 0.52],
    ring: [0.84, 0.76],
    shake: [0.84, 0.56],
    marks: [0.6, 0.8],
    wordmark: [1.0, 0.6],
    wordmarkOut: [2.1, 0.26],
    glint: [1.7, 0.54],
    dock: [2.24, 0.66],
    bugWords: [2.9, 0.3],
  }),
  rundown: Object.freeze({
    tab: [-0.4, 0.4],
    day: [-0.2, 0.5],
    month: [0, 0.5],
    line: [0.3, 0.4],
    zh: [0.5, 0.5],
    en: [0.8, 0.4],
    row0: [0.5, 0.6],
    row1: [1, 0.6],
    row2: [1.5, 0.6],
    highlight: [3, 0.5],
  }),
  board: Object.freeze({
    corner: [-0.6, 0.4],
    card: [-0.5, 0.5],
    eyebrow: [-0.2, 0.4],
    title: [0, 0.4],
    wasLand: [0.1, 0.5],
    nowLand: [0.2, 0.5],
    change: [1, 0.52],
    strike: [2, 0.3],
    callout: [2.5, 0.32],
    chip: [3.5, 0.4],
  }),
  chart: Object.freeze({
    axes: [-0.55, 0.3],
    threshold: [-0.4, 0.6],
    thresholdLabel: [0.2, 0.3],
    silence: [3, 1],
    cross: [4, 0.28],
    shake: [4, 0.8],
    ring: [4.1, 1.1],
    readout: [4.1, 0.5],
    big: [4.2, 0.4],
    home: [4.6, 0.4],
    left: [5, 0.4],
    stamp: [5.2, 0.32],
  }),
});

export const BRAND = Object.freeze({
  mark: '北冥',
  words: Object.freeze([['BEIMING ', 'paper'], ['HARBOUR ', 'accent'], ['NEWS', 'paper']]),
  bugWords: Object.freeze([['HARBOUR ', 'paper'], ['NEWS', 'accent']]),
  dateline: 'MON 14 DEC 2026 · 17:00',
  live: 'LIVE',
});
/** Plate centre and scale (1 = sting size) as frame fractions; the docked plate is the corner bug. */
export const PLATE_HOME = Object.freeze({ x: 0.5, y: 0.42, scale: 1 });
export const PLATE_BUG = Object.freeze({ x: 0.9055, y: 0.079, scale: 0.327 });

export const RUNDOWN = Object.freeze({
  tab: Object.freeze(['远洋', 'SEA DESK']),
  day: '14',
  month: 'DEC 2026',
  line: 'MON · 17:00 BULLETIN',
  zh: '远洋 · 导航 · 回航',
  en: '3 STORIES TONIGHT',
  rows: Object.freeze([
    Object.freeze({ n: '01', zh: '回航截止 17:50', en: 'HARBOUR CLOSES EARLY', when: '17:10' }),
    Object.freeze({ n: '02', zh: '远洋回航', en: 'THE FLEET COMES HOME', when: '17:46' }),
    Object.freeze({ n: '03', zh: '远洋识别', en: 'SOMETHING BIG AT SEA', when: 'LATER' }),
  ]),
});

export const BOARD = Object.freeze({
  corner: Object.freeze(['ILLUSTRATION', 'CODE-DRAWN PLATE']),
  eyebrow: 'NAV NET · MON 14 DEC 2026 · 17:10',
  zh: '回航截止',
  en: 'RETURN DEADLINE',
  was: '18:30',
  now: '17:50',
  labels: Object.freeze(['WAS', 'NOW']),
  chip: Object.freeze({ zh: '已发送', en: '448 BOATS ALERTED' }),
});

export const CHART = Object.freeze({
  fleet: 448,
  startMin: 17 * 60 + 10,
  stepMin: 3,
  deadlineMin: 17 * 60 + 50,
  /** Share of the fleet back inside, one reading per step; only the last reading may cross the safe line. */
  series: Object.freeze([0, 5, 12, 21, 32, 44, 55, 64, 72, 78, 83, 86, 96]),
  threshold: 90,
  eyebrowZh: '已回航',
  eyebrow: '% OF 448 BOATS · 14 DEC 2026',
  thresholdLabel: 'SAFE LINE',
  badgeZh: '回航中',
  readout: Object.freeze({ zhA: '已回航', enA: 'BOATS HOME', enB: 'OF 448 BOATS', enC: 'TO CLOSE' }),
  stamp: Object.freeze({ zh: '远航已止', en: 'SEAS CLEARED' }),
});

/** Local beat at which each reading's segment starts drawing, and how long it takes. */
export const CHART_STEPS = Object.freeze(CHART.series.map((_, i) => {
  if (i === 0) return Object.freeze([-0.5, 0.1]);
  if (i <= 7) return Object.freeze([-0.4 + (i - 1) * 0.13, 0.12]);
  if (i < CHART.series.length - 1) return Object.freeze([1 + (i - 8) * 0.5, 0.36]);
  return Object.freeze([...CUES.chart.cross]);
}));

export const clockText = (min) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
export const clockAtStep = (i) => clockText(CHART.startMin + i * CHART.stepMin);
export const fleetHome = () => Math.round((CHART.series.at(-1) / 100) * CHART.fleet);
export const minutesToClose = () => CHART.deadlineMin - (CHART.startMin + (CHART.series.length - 1) * CHART.stepMin);

/** One strap group per story; later entries flip in at their local beat. */
export const STRAPS = Object.freeze({
  board: Object.freeze([
    Object.freeze({ at: 0, tab: ['导航', 'NAV'], zh: '已发送回航提醒 · 截止 17:50', en: 'RETURN ALERT SENT · HARBOUR CLOSES 17:50' }),
  ]),
  chart: Object.freeze([
    Object.freeze({ at: 0, tab: ['回航', 'FLEET'], zh: '远洋回航中', en: 'THE FLEET IS RACING HOME' }),
    Object.freeze({
      at: 4.5,
      tab: ['回航', 'FLEET'],
      zh: `已回航 ${CHART.series.at(-1)}% · 距截止还有 ${minutesToClose()} 分钟`,
      en: `${CHART.series.at(-1)}% OF THE FLEET IS HOME · ${minutesToClose()} MIN TO CLOSE`,
    }),
  ]),
});

export const SOURCES = Object.freeze({
  board: Object.freeze({ en: 'SOURCE: HARBOUR NAV NET', zh: '导航 · 已发送' }),
  chart: Object.freeze({ en: 'SOURCE: FLEET RETURN LOG', zh: `回航 · ${clockAtStep(CHART.series.length - 1)}` }),
});

// ---- Clock helpers. ----

const win = (x, [a, d]) => clamp((x - a) / d, 0, 1);
const winAt = (x, a, d) => clamp((x - a) / d, 0, 1);

export function pictureIndexAt(beat) {
  let idx = 0;
  for (let i = 0; i < REEL.length; i++) if (beat >= REEL[i].start) idx = i;
  return idx;
}

/** Absolute beat of every package action (an entry, a flip, a step, a stamp), for the rhythm checks. */
export function actionBeats(wipeBeats = PARAMS_SPEC.wipeBeats.default) {
  const out = [];
  for (const pic of REEL) {
    for (const [a] of Object.values(CUES[pic.key])) out.push(pic.start + a);
    if (pic.start > 0) out.push(pic.start - wipeBeats);
  }
  for (const [a] of CHART_STEPS.slice(8)) out.push(REEL[3].start + a);
  for (const list of Object.entries(STRAPS)) {
    const start = REEL.find((p) => p.key === list[0]).start;
    for (const s of list[1]) out.push(start + s.at);
  }
  return [...new Set(out)].sort((x, y) => x - y);
}

// ---- Per-picture state. ----

function stingState(lb) {
  const C = CUES.sting;
  return {
    slashes: [
      { k: win(lb, C.slashA), thick: 0.034, dy: -0.085 },
      { k: win(lb, C.slashB), thick: 0.012, dy: 0.06 },
    ],
    ring: win(lb, C.ring),
    wordmark: { open: easeOutCubic(win(lb, C.wordmark)), alpha: 1 - win(lb, C.wordmarkOut) },
  };
}

function rundownState(lb) {
  const C = CUES.rundown;
  const rows = RUNDOWN.rows.map((row, i) => {
    const cue = C[`row${i}`];
    const k = win(lb, cue);
    return { ...row, k, sy: k > 0 ? easeOutBack(k, 2.2) : 0, sweep: winAt(lb, cue[0] + 0.1, 0.8) };
  });
  return {
    push: lerp(1, 1.03, winAt(lb, 0, 4)),
    tab: easeOutCubic(win(lb, C.tab)),
    day: easeOutCubic(win(lb, C.day)),
    month: easeOutCubic(win(lb, C.month)),
    line: win(lb, C.line),
    zh: easeOutCubic(win(lb, C.zh)),
    en: win(lb, C.en),
    rows,
    highlight: easeOutCubic(win(lb, C.highlight)),
    pulse: lb >= C.highlight[0] ? 0.62 + 0.38 * Math.cos((lb - C.highlight[0]) * Math.PI) : 1,
  };
}

function boardState(lb, bps) {
  const C = CUES.board;
  const { was, now } = BOARD;
  let order = 0;
  const flipAt = [...now].map((c, j) => (c !== was[j] ? C.change[0] + 0.16 * order++ : null));
  const land = (j, cue) => winAt(lb, cue[0] + j * 0.08, cue[1]);
  const wasTiles = [...was].map((c, j) => ({ from: null, to: c, k: land(j, C.wasLand) }));
  const nowTiles = [...was].map((c, j) => {
    if (flipAt[j] !== null && lb >= flipAt[j]) return { from: c, to: now[j], k: winAt(lb, flipAt[j], C.change[1]) };
    return { from: null, to: c, k: land(j, C.nowLand) };
  });
  return {
    plate: { time: (lb - C.corner[0]) / bps, zoom: lerp(1, 1.06, winAt(lb, C.corner[0], 5.6)) },
    card: easeOutCubic(win(lb, C.card)),
    eyebrow: win(lb, C.eyebrow),
    title: easeOutCubic(win(lb, C.title)),
    rows: [
      { label: BOARD.labels[0], tiles: wasTiles },
      { label: BOARD.labels[1], tiles: nowTiles },
    ],
    strike: easeOutCubic(win(lb, C.strike)),
    callout: win(lb, C.callout),
    chip: easeOutCubic(win(lb, C.chip)),
  };
}

function chartState(lb) {
  const C = CUES.chart;
  const reveal = CHART_STEPS.map((cue) => win(lb, cue));
  let head = 0;
  let steps = 0;
  for (let i = 0; i < reveal.length; i++) {
    if (reveal[i] > 0) head = i;
    if (i > 0 && reveal[i] >= 1) steps = i;
  }
  const crossAt = C.cross[0];
  const broken = lb >= crossAt;
  const silent = lb >= C.silence[0] && lb < crossAt;
  const shakeAmp = broken ? (1 - win(lb, C.shake)) * 0.011 : 0;
  const lastStepAt = steps > 0 ? CHART_STEPS[steps][0] + CHART_STEPS[steps][1] : -10;
  return {
    push: broken ? lerp(1.04, 1.07, winAt(lb, crossAt, 4)) : lerp(1, 1.04, easeInOutCubic(winAt(lb, 0, crossAt - 0.1))),
    axes: easeOutCubic(win(lb, C.axes)),
    threshold: easeInOutCubic(win(lb, C.threshold)),
    thresholdLabel: win(lb, C.thresholdLabel),
    reveal,
    head,
    steps,
    clock: clockAtStep(steps),
    badgePop: 1 + 0.22 * (1 - easeOutCubic(winAt(lb, lastStepAt, 0.4))),
    blink: silent ? (Math.floor(lb * 8) % 2 ? 1 : 0.3) : 1,
    broken,
    flash: broken && lb < crossAt + 0.6 ? 0.5 + 0.5 * Math.cos((lb - crossAt) * 15) : 0,
    shake: { dx: Math.sin(lb * 41.7) * shakeAmp, dy: Math.cos(lb * 35.3) * shakeAmp * 0.7 },
    ring: win(lb, C.ring),
    readout: easeOutCubic(win(lb, C.readout)),
    big: win(lb, C.big),
    home: easeOutCubic(win(lb, C.home)),
    left: easeOutCubic(win(lb, C.left)),
    stamp: win(lb, C.stamp),
    stampRing: winAt(lb, C.stamp[0], 0.8),
  };
}

function strapState(key, lb) {
  const list = STRAPS[key];
  if (!list) return null;
  let cur = 0;
  for (let i = 1; i < list.length; i++) if (lb >= list[i].at) cur = i;
  const flip = cur > 0 ? winAt(lb, list[cur].at, FLIP_BEATS) : 1;
  const newCategory = cur === 0 || list[cur].tab[0] !== list[cur - 1].tab[0];
  const flashFrom = list[cur].at;
  return {
    copy: list[cur],
    prev: flip < 1 ? list[cur - 1] : null,
    flip: easeOutCubic(flip),
    tabFlash: newCategory && lb >= flashFrom ? 1 - winAt(lb, flashFrom, 0.3) : 0,
  };
}

function packageState(key, lb) {
  return {
    strap: strapState(key, lb),
    source: SOURCES[key] ?? null,
    corner: key === 'board' ? win(lb, CUES.board.corner) : 0,
  };
}

function pictureState(key, lb, bps) {
  if (key === 'sting') return stingState(lb);
  if (key === 'rundown') return rundownState(lb);
  if (key === 'board') return boardState(lb, bps);
  return chartState(lb);
}

function plateState(b) {
  const C = CUES.sting;
  const k = win(b, C.punch);
  if (k <= 0) return null;
  const dock = easeInOutCubic(win(b, C.dock));
  const shakeAmp = b >= C.shake[0] ? (1 - win(b, C.shake)) * 0.012 * (1 - dock) : 0;
  const drop = win(b, C.marks);
  return {
    x: lerp(PLATE_HOME.x, PLATE_BUG.x, dock) + Math.sin(b * 47.3) * shakeAmp,
    y: lerp(PLATE_HOME.y, PLATE_BUG.y, dock) + Math.cos(b * 38.1) * shakeAmp * 0.6,
    scale: lerp(PLATE_HOME.scale * easeOutBack(k, 2), PLATE_BUG.scale, dock),
    rot: (1 - easeOutCubic(k)) * -0.16 * (1 - dock),
    alpha: clamp(k * 4, 0, 1) * lerp(1, 0.95, dock),
    drops: [...BRAND.mark].map((_, i) => easeOutCubic(clamp(drop * 2 - i, 0, 1))),
    glint: b >= C.glint[0] && b < C.glint[0] + C.glint[1] ? win(b, C.glint) : -1,
    docked: dock >= 1,
    bugWords: win(b, C.bugWords),
  };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, sub = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(sub) ? sub : 0), fps, DURATION_SEC);
  const bps = params.bpm / 60;
  const b = timing.t * bps;
  const wb = params.wipeBeats;
  const idx = pictureIndexAt(b);
  const cur = REEL[idx];
  const next = REEL[idx + 1];

  const layer = (pic, side, clip, pkgBeat) => ({
    key: pic.key,
    side,
    clip,
    lb: b - pic.start,
    state: pictureState(pic.key, b - pic.start, bps),
    pkg: packageState(pic.key, pkgBeat - pic.start),
  });

  let layers;
  let band = null;
  if (next && b >= next.start - wb) {
    const p = easeInOutCubic(winAt(b, next.start - wb, wb));
    const x = lerp(-BAND_SPAN, 1 + BAND_SPAN, p);
    band = { x, p };
    // the old side keeps its package as it was just before the band started
    layers = [layer(next, 'new', [-1, x], b), layer(cur, 'old', [x, 2], next.start - wb - 1e-3)];
  } else {
    layers = [layer(cur, 'full', [-1, 2], b)];
  }

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps,
      t: timing.t,
      beat: b,
      act: timing.stage.act,
      params,
      picture: { index: idx, key: cur.key },
      layers,
      band,
      plate: plateState(b),
    },
  };
}
