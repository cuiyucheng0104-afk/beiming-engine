// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 countdown 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/countdown/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/split-clock-race (分屏计时赛), data side. Two places, one second: a harbour where the fleet waits for the
// bell and an open sea where the Kun sleeps, each with its own big clock counting to zero, side by side. One mission clock
// M = t - zeroAt drives everything (screen time is event time, never cut or re-timed). Every layout change lands on
// a spoken call or a visible event; the number of cells rises toward zero, the cells fold into one picture at zero,
// the clock flips to the accent colour, then a few cells come back for the consequences and the title.
// Every value is a pure function of the frame index.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-split-clock-race';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
/** Design space: every rectangle in the state is in these pixels; the comp scales to the host size. */
export const FRAME = Object.freeze([1280, 720]);

export const PARAMS_SPEC = Object.freeze({
  zeroAt: { type: 'number', unit: 's', range: [6, 7.5], default: 7, coupling: 'none' },
  accent: { type: 'color', unit: 'none', space: 'display', default: '#FF6326', coupling: 'view-transform' },
  grade: { type: 'number', unit: 'none', range: [0, 1.5], default: 1, coupling: 'none' },
  grain: { type: 'number', unit: 'none', range: [0, 0.1], default: 0.03, coupling: 'none' },
});

/** Motion timings (seconds). */
export const TIMING = Object.freeze({
  relayout: 0.34,
  pop: 0.3,
  merge: 0.42,
  landFlash: 0.2,
  digitDrop: 0.12,
  wordFade: 0.08,
  flagIn: 0.24,
});

// ---- Cell geometry: a 4 x 3 master grid, 17 px outer margin, 6 px gutters. ----

export const GRID = Object.freeze({ x: Object.freeze([17, 330, 643, 956]), y: Object.freeze([16, 247, 478]), w: 307, h: 225, gutter: 6 });
const slot = (c, r, cw = 1, rh = 1) => Object.freeze([
  GRID.x[c], GRID.y[r], GRID.x[c + cw - 1] + GRID.w - GRID.x[c], GRID.y[r + rh - 1] + GRID.h - GRID.y[r],
]);
/** The opening face-off row: harbour clock | live call | sea clock. */
const FACE = Object.freeze({ clockL: Object.freeze([17, 478, 400, 225]), call: Object.freeze([423, 478, 434, 225]), clockR: Object.freeze([863, 478, 400, 225]) });
/** Plates over full-screen footage after zero. */
export const PLATES = Object.freeze({ clock: Object.freeze([17, 586, 430, 117]), call: Object.freeze([453, 586, 810, 117]) });
const FULL = Object.freeze([0, 0, 1280, 720]);

/** What each cell id is. cam = code-drawn footage, data = drawn by us, hud = the clocks and the live call. */
export const CELL_KIND = Object.freeze({
  PORT: 'cam', SEA: 'cam', BELL: 'cam', SKY: 'cam', BOW: 'cam', DEEP: 'cam',
  LIST: 'data', DEPTH: 'data',
  clockL: 'hud', clockR: 'hud', call: 'hud',
});

/** Camera chips: code, Chinese name (only glyphs in the repo subset), stroke-font name, sync honesty. */
export const CAMS = Object.freeze({
  PORT: Object.freeze({ code: '镜1', zh: '', en: 'PORT', sync: 'live' }),
  SEA: Object.freeze({ code: '镜2', zh: '洋', en: 'OPEN SEA', sync: 'live' }),
  BELL: Object.freeze({ code: '镜3', zh: '钟', en: 'BELL', sync: 'live' }),
  SKY: Object.freeze({ code: '镜4', zh: '', en: 'SKY', sync: 'live' }),
  BOW: Object.freeze({ code: '镜5', zh: '', en: 'BOW', sync: 'live' }),
  // the deep camera has no clock of its own: labelled honestly instead of pretending to be frame-synced
  DEEP: Object.freeze({ code: '镜6', zh: '眼', en: 'DEEP', sync: 'window' }),
});

/** Calls heard on the radio and events seen in the footage; every layout change sits on one of them. */
export const EVENTS = Object.freeze([
  Object.freeze({ key: 'bell', m: -6.6, kind: 'call' }),
  Object.freeze({ key: 'ping', m: -5.6, kind: 'seen' }),
  Object.freeze({ key: 'cutoff', m: -4.8, kind: 'call' }),
  Object.freeze({ key: 'three', m: -3, kind: 'call' }),
  Object.freeze({ key: 'two', m: -2, kind: 'call' }),
  Object.freeze({ key: 'reply', m: -2, kind: 'seen' }),
  Object.freeze({ key: 'one', m: -1, kind: 'call' }),
  Object.freeze({ key: 'depart', m: 0, kind: 'call' }),
  Object.freeze({ key: 'eye', m: 0.3, kind: 'seen' }),
  Object.freeze({ key: 'sail', m: 1.4, kind: 'call' }),
]);

const TOP3 = { BELL: slot(0, 0, 1, 2), PORT: slot(1, 0, 1, 2) };
const GRID_BASE = {
  BELL: slot(0, 0), PORT: slot(1, 0), SEA: slot(2, 0), LIST: slot(0, 1),
  clockL: slot(1, 1), clockR: slot(2, 1), DEPTH: slot(3, 1), call: slot(1, 2, 2, 1),
};
const AFTER = { SEA: Object.freeze([17, 16, 820, 564]), DEEP: Object.freeze([843, 16, 420, 279]), LIST: Object.freeze([843, 301, 420, 279]) };

/** Layout keyframes in mission seconds. on = the event it lands on. */
export const LAYOUTS = Object.freeze([
  { m: -7, on: null, cells: { PORT: slot(0, 0, 2, 2), SEA: slot(2, 0, 2, 2), ...FACE } },
  { m: -6.6, on: 'bell', cells: { ...TOP3, SEA: slot(2, 0, 2, 2), ...FACE } },
  { m: -5.6, on: 'ping', cells: { ...TOP3, SEA: slot(2, 0, 1, 2), DEPTH: slot(3, 0, 1, 2), ...FACE } },
  { m: -4.8, on: 'cutoff', grid: true, cells: { ...GRID_BASE }, standby: { SKY: slot(3, 0), BOW: slot(0, 2), DEEP: slot(3, 2) } },
  { m: -3, on: 'three', grid: true, cells: { ...GRID_BASE, SKY: slot(3, 0) }, standby: { BOW: slot(0, 2), DEEP: slot(3, 2) } },
  { m: -2, on: 'two', grid: true, cells: { ...GRID_BASE, SKY: slot(3, 0), BOW: slot(0, 2) }, standby: { DEEP: slot(3, 2) } },
  { m: -1, on: 'one', grid: true, cells: { ...GRID_BASE, SKY: slot(3, 0), BOW: slot(0, 2), DEEP: slot(3, 2) } },
  { m: 0, on: 'depart', merge: true, cells: { SEA: FULL, clockL: PLATES.clock, call: PLATES.call } },
  { m: 1.4, on: 'sail', cells: { ...AFTER, clockL: PLATES.clock, call: PLATES.call } },
].map((l) => Object.freeze({ ...l, cells: Object.freeze(l.cells), standby: Object.freeze(l.standby ?? {}) })));

/** The live call (the subtitle): English word by word in the stroke font, Chinese built per spoken count. */
export const CUES = Object.freeze([
  { who: 'nav', m0: -6.6, m1: -4.8, words: [['BELL', -6.6], ['ONE.', -6.3]], zh: [['提醒', -6.6]] },
  { who: 'nav', m0: -4.8, m1: -3, words: [['CUTOFF.', -4.8], ['ALL', -4.25], ['ABOARD.', -4.05]], zh: [['截止', -4.8]] },
  { who: 'nav', m0: -3, m1: 0, words: [['THREE,', -3], ['TWO,', -2], ['ONE,', -1]], zh: [['3', -3], [' · 2', -2], [' · 1', -1]] },
  { who: 'nav', m0: 0, m1: 1.4, words: [['DEPART.', 0]], zh: [['发航', 0]] },
  { who: 'nav', m0: 1.4, m1: 3, words: [['SHE', 1.4], ['IS', 1.56], ['UP.', 1.68], ['SAIL', 2.1], ['ON.', 2.3]], zh: [['已醒', 1.4], [' · 远航', 2.1]] },
].map((c) => Object.freeze(c)));
export const SPEAKERS = Object.freeze({ nav: Object.freeze({ zh: '导航', en: 'NAV CALL' }) });

/** Orange event bars at the foot of the cell where the thing happens. */
export const FLAGS = Object.freeze([
  Object.freeze({ cell: 'BELL', m0: -6.6, m1: -4.2, zh: '提醒', en: 'BELL', at: -6.6 }),
  Object.freeze({ cell: 'PORT', m0: -2, m1: -0.05, zh: '回复', en: 'LIGHT', at: -2 }),
  Object.freeze({ cell: 'DEEP', m0: 1.4, m1: 3.2, zh: '已醒', en: 'EYE', at: 0.3 }),
]);

/** Planned harbour schedule against what was actually heard or seen. */
export const LIST_ROWS = Object.freeze([
  Object.freeze({ m: -7, zh: '提醒', en: 'BELL', heard: -6.6 }),
  Object.freeze({ m: -5, zh: '截止', en: 'CUTOFF', heard: -4.8 }),
  Object.freeze({ m: -2, zh: '回复', en: 'REPLY', heard: -2 }),
  Object.freeze({ m: 0, zh: '发航', en: 'DEPART', heard: 0.1 }),
]);

/** Control strip in the harbour clock: harbour -> helm on the bell, helm -> the Kun at zero. */
export const CONTROL = Object.freeze({
  steps: Object.freeze([Object.freeze({ m: -Infinity, i: 0 }), Object.freeze({ m: -6.6, i: 1 }), Object.freeze({ m: 0, i: 2 })]),
  labels: Object.freeze(['PORT', 'HELM', 'KUN']),
  icons: Object.freeze(['anchor', 'wheel', 'fish']),
});

/** The sounding: the Kun's depth below the surface, read off a schematic gauge drawn by time. */
export const DEPTH = Object.freeze({ from: 420, m0: -7, m1: 0.6, ticks: Object.freeze([100, 200, 300, 400]) });

export const TITLE = Object.freeze({ brush: '北冥', zh: '远航', en: 'TWO CLOCKS, ONE SECOND', line: '12.14 · 05:52', t0: 0.3, t1: 2.6 });
export const END = Object.freeze({ m0: 1.6, brush: '北冥', zh: '远航', en: 'SPLIT CLOCK RACE', line: 'BEIMING · CODE-DRAWN' });

// ---- Clock helpers. ----

const span = (x, a, b) => clamp((x - a) / (b - a), 0, 1);
const rectLerp = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k), lerp(a[3], b[3], k)];

export function layoutIndexAt(m) {
  let idx = 0;
  for (let i = 0; i < LAYOUTS.length; i++) if (m >= LAYOUTS[i].m) idx = i;
  return idx;
}

function nearest(arr, v) {
  let best = 0;
  for (let i = 1; i < arr.length; i++) if (Math.abs(arr[i] - v) < Math.abs(arr[best] - v)) best = i;
  return best;
}

/** The tile of the full frame that a grid cell lands on when the grid folds into one picture. */
export function tileOf(rect) {
  const [x, y, w, h] = rect;
  const c0 = nearest(GRID.x, x);
  const r0 = nearest(GRID.y, y);
  const c1 = nearest(GRID.x, x + w - GRID.w);
  const r1 = nearest(GRID.y, y + h - GRID.h);
  const tw = FRAME[0] / GRID.x.length;
  const th = FRAME[1] / GRID.y.length;
  return [c0 * tw, r0 * th, (c1 - c0 + 1) * tw, (r1 - r0 + 1) * th];
}

/** The whole-second clock: digits, tenths, the ten-segment bar, the drop of a new second and the inversion. */
export function clockState(m) {
  const neg = m < 0;
  const a = Math.abs(m);
  const secs = Math.floor(a + 1e-9);
  const frac = Math.max(0, a - secs);
  const tenth = Math.min(9, Math.floor(frac * 10 + 1e-9));
  const since = neg ? 1 - frac : frac;
  const segs = neg ? Math.ceil(frac * 10 - 1e-6) : Math.min(10, Math.floor(frac * 10 + 1e-9) + 1);
  return {
    m,
    neg,
    secs,
    tenth,
    mmss: `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`,
    segs: clamp(segs, 0, 10) || 0,
    drop: 1 - easeOutCubic(span(since, 0, TIMING.digitDrop)),
    inverted: !neg,
    flipFlash: neg ? 0 : Math.exp(-m * 6),
  };
}

function controlState(m) {
  let step = CONTROL.steps[0];
  for (const s of CONTROL.steps) if (m >= s.m) step = s;
  const since = m - step.m;
  return {
    active: step.i,
    fill: Number.isFinite(since) ? easeOutCubic(span(since, 0, 0.3)) : 1,
    flash: Number.isFinite(since) && since < 0.6 ? 0.35 * (1 - since / 0.6) : 0,
  };
}

function cellsAt(m) {
  const i = layoutIndexAt(m);
  const cur = LAYOUTS[i];
  const prev = LAYOUTS[Math.max(0, i - 1)];
  const since = m - cur.m;
  const cells = [];
  const standby = [];
  let merge = null;

  if (cur.merge && since < TIMING.merge) {
    // Many into one: every grid cell travels to its tile of the full frame while cross-fading into the same
    // full-screen shot; chips and borders go in the first half; the clocks and the call slide to the plates.
    const k = clamp(since / TIMING.merge, 0, 1);
    const e = easeInOutCubic(k);
    const mix = easeInOutCubic(span(k, 0.12, 0.85));
    const chipA = 1 - span(k, 0, 0.5);
    merge = { k, mix };
    for (const [id, rect] of Object.entries(prev.cells)) {
      const kind = CELL_KIND[id];
      const tile = tileOf(rect);
      if (kind === 'hud') {
        cells.push({ id: `ghost:${id}`, kind: 'ghost', rect: rectLerp(rect, tile, e), open: 1, alpha: 1, chipA: 0, mix, land: 0 });
        const plate = id === 'call' ? PLATES.call : PLATES.clock;
        const alpha = id === 'clockR' ? 1 - span(k, 0.45, 1) : 1;
        cells.push({ id, kind, rect: rectLerp(rect, plate, e), open: 1, alpha, chipA: 1, mix: 0, land: 0, plate: e });
      } else {
        cells.push({ id, kind, rect: rectLerp(rect, tile, e), open: 1, alpha: 1, chipA, mix, land: 0 });
      }
    }
    return { cells, standby, merge, layout: i };
  }

  const k = easeInOutCubic(span(since, 0, TIMING.relayout));
  const openDur = cur.grid ? TIMING.pop : TIMING.relayout;
  const openK = easeInOutCubic(span(since, 0, openDur));
  for (const [id, rect] of Object.entries(cur.cells)) {
    const kind = CELL_KIND[id];
    const before = prev !== cur ? prev.cells[id] : rect;
    const isFull = rect === FULL;
    const chipA = isFull ? span(since, TIMING.merge, TIMING.merge + 0.3) : 1;
    const plate = kind === 'hud' && (rect === PLATES.clock || rect === PLATES.call) ? 1 : 0;
    if (before) {
      cells.push({ id, kind, rect: rectLerp(before, rect, k), open: 1, alpha: 1, chipA, mix: 0, land: 0, plate });
    } else {
      const land = since >= openDur && since < openDur + TIMING.landFlash ? 1 - (since - openDur) / TIMING.landFlash : 0;
      cells.push({ id, kind, rect: [...rect], open: openK, alpha: 1, chipA, mix: 0, land, plate });
    }
  }
  if (prev !== cur) {
    for (const [id, rect] of Object.entries(prev.cells)) {
      if (cur.cells[id] || k >= 1) continue;
      cells.push({ id, kind: CELL_KIND[id], rect: [...rect], open: 1 - k, alpha: 1, chipA: 1, mix: 0, land: 0, closing: true, plate: 0 });
    }
  }
  for (const [id, rect] of Object.entries(cur.standby)) {
    standby.push({ id, rect: [...rect], alpha: prev.standby?.[id] ? 1 : k });
  }
  // a standby frame stays under the camera that opens out of it until the camera has landed
  if (prev !== cur) {
    for (const [id, rect] of Object.entries(prev.standby)) {
      if (!cur.standby[id] && openK < 1) standby.push({ id, rect: [...rect], alpha: 1 - openK });
    }
  }
  return { cells, standby, merge, layout: i };
}

function callState(m) {
  let cue = null;
  for (const c of CUES) if (m >= c.m0 && m < c.m1) cue = c;
  if (!cue) return null;
  const words = cue.words.map(([w, at]) => ({ w, a: m >= at ? easeOutCubic(span(m, at, at + TIMING.wordFade)) : 0 }));
  const zh = cue.zh.map(([s, at]) => ({ s, a: m >= at ? 1 : 0 }));
  let lastAt = -Infinity;
  for (const [, at] of cue.words) if (m >= at) lastAt = at;
  const speaking = m - lastAt < 0.45 ? 1 - (m - lastAt) / 0.45 : 0;
  return { who: cue.who, words, zh, speaking, cursor: Math.floor(m * 4) % 2 === 0 || speaking > 0 };
}

function listState(m) {
  const rows = LIST_ROWS.map((r) => ({
    ...r,
    passed: m >= r.m,
    fill: easeOutCubic(span(m, r.m, r.m + 0.25)),
    heardA: r.heard !== undefined && m >= r.heard ? easeOutCubic(span(m, r.heard, r.heard + 0.3)) : 0,
  }));
  const done = rows.filter((r) => r.passed).length;
  return { rows, done, left: rows.length - done };
}

function flagsAt(m) {
  return FLAGS.filter((f) => m >= f.m0 && m < f.m1).map((f) => ({
    ...f,
    slide: easeOutCubic(span(m, f.m0, f.m0 + TIMING.flagIn)),
    a: 1 - span(m, f.m1 - 0.15, f.m1),
  }));
}

export function depthAt(m) {
  const s = span(m, DEPTH.m0, DEPTH.m1);
  return DEPTH.from * Math.pow(1 - s, 1.6);
}

/**
 * Evaluate the whole film state at an integer frame.
 * @returns {{ styleState: object }}
 */
export function evaluate(ctx, params, frame, dt = 0) {
  const p = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  const f = Number.isFinite(frame) ? frame : 0;
  const t = f / NATIVE_FPS;
  const m = t - p.zeroAt;
  const { cells, standby, merge, layout } = cellsAt(m);
  const titleA = span(t, TITLE.t0, TITLE.t0 + 0.25) * (1 - span(t, TITLE.t1 - 0.25, TITLE.t1));
  const endK = span(m, END.m0, END.m0 + 0.5);
  return {
    styleState: {
      frame: f,
      t,
      m,
      dt,
      layout,
      cells,
      standby,
      merge,
      zeroFlash: m >= 0 ? 0.62 * Math.exp(-m / 0.12) : 0,
      clock: clockState(m),
      control: controlState(m),
      sea: { awake: m >= 0, status: m >= 0 ? '已醒' : '未醒' },
      list: listState(m),
      call: callState(m),
      flags: flagsAt(m),
      depth: { meters: depthAt(m) },
      title: { a: titleA, rise: easeOutCubic(span(t, TITLE.t0, TITLE.t0 + 0.4)) },
      end: { a: endK, rule: easeOutCubic(span(m, END.m0 + 0.15, END.m0 + 0.6)) },
      params: p,
    },
  };
}
