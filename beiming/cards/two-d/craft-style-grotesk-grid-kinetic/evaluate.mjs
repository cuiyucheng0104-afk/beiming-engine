// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 swiss-motion 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/swiss-motion/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/grotesk-grid-kinetic data side: a beat clock at 120 quarter notes per minute, one press curve for every snap,
// and the spread layout (frame columns, a 6 x 16 chart sheet) that every frame of the film is drawn from.
// Story (10 s): 鲲 sits on the chart as one red module; the programme types 3 (水击三千里) then 9 (九万里);
// the red module refuses the grid, flies off it linearly and becomes a disc (鹏); the chart turns 90° to read
// as altitude; end card PENG / 6 (去以六月息).
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-grotesk-grid-kinetic';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TEMPO = 120; // one beat = 0.5 s = 12 frames at 24 fps; a sixteenth = 3 whole frames

export const STAGE = Object.freeze({ w: 1280, h: 720, margin: 64, top: 40, bottom: 680 });
export const SHEET = Object.freeze({ inset: 24, months: 6, rows: 16, trim: 6 });
const ROW_H = (STAGE.bottom - STAGE.top - 2 * SHEET.inset) / SHEET.rows;
const BLEED = SHEET.inset / ROW_H; // rows needed to run a bar off the sheet edge

export const PARAMS_SPEC = Object.freeze({
  columns: { type: 'integer', unit: 'none', range: [10, 14], default: 12, coupling: 'resolution' },
  gutterPx: { type: 'integer', unit: 'px', range: [8, 28], default: 16, coupling: 'resolution' },
  signalColor: { type: 'color', unit: 'none', space: 'display', default: '#dc2a1c', coupling: 'view-transform' },
  pageColor: { type: 'color', unit: 'none', space: 'display', default: '#e8e6df', coupling: 'view-transform' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#161616', coupling: 'view-transform' },
});

// ---------------------------------------------------------------- the one curve
// Bezier with control points (0.7, 0) and (0.2, 1): slow lift-off, hard drive, dead stop. Its y(s) is 3s² − 2s³,
// so it never leaves [0, 1]; we only have to invert x(s).
const CX1 = 0.7;
const CX2 = 0.2;
const bezX = (s) => 3 * (1 - s) * (1 - s) * s * CX1 + 3 * (1 - s) * s * s * CX2 + s * s * s;
const bezDX = (s) => 3 * (1 - s) * (1 - s) * CX1 + 6 * (1 - s) * s * (CX2 - CX1) + 3 * s * s * (1 - CX2);

export function pressCurve(u) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  let s = u;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 16; k++) {
    const err = bezX(s) - u;
    if (Math.abs(err) < 1e-9) break;
    if (err > 0) hi = s; else lo = s;
    const slope = bezDX(s);
    let next = slope > 1e-6 ? s - err / slope : (lo + hi) / 2;
    if (!(next > lo && next < hi)) next = (lo + hi) / 2;
    s = next;
  }
  return s * s * (3 - 2 * s);
}

// time is counted in beats; `at` is the beat a move lands on, `len` how many beats before it the move starts
const land = (b, at, len = 0.5) => pressCurve((b - (at - len)) / len);
const sweep = (b, from, to) => clamp((b - from) / (to - from), 0, 1);
const stepUp = (b, lands, len = 0.25) => lands.reduce((acc, at) => acc + land(b, at, len), 0) / lands.length;

// ---------------------------------------------------------------- layout
/** Frame grid: `columns` columns between 64 px margins; left page = first half, chart sheet = last columns after one gap column. */
export function frameGrid(columns, gutter) {
  const { w, margin, top, bottom } = STAGE;
  const col = (w - 2 * margin - (columns - 1) * gutter) / columns;
  const edges = [];
  for (let i = 0; i < columns; i++) {
    const x0 = margin + i * (col + gutter);
    edges.push([x0, x0 + col]);
  }
  const half = Math.floor(columns / 2);
  const sx = edges[half + 1][0];
  return {
    col,
    gutter,
    edges,
    page: { x0: margin, x1: edges[half - 1][1] },
    sheet: { x: sx, y: top, w: edges[columns - 1][1] - sx, h: bottom - top },
  };
}

export function sheetModule(sheetW) {
  return { monthW: (sheetW - 2 * SHEET.inset) / SHEET.months, rowH: ROW_H };
}

// bars: [month, firstRow, rowSpan, tone]; tone 1 = ink, 0 = second-voice grey
export const CALM_BARS = Object.freeze([
  [0, 3, 3, 1], [1, 6, 1, 1], [2, 7, 3, 1], [3, 10, 1, 1], [4, 11, 3, 1], [5, 14, 1, 1],
  [0, 6, 3, 0], [2, 10, 2, 0], [4, 14, 2, 0],
].map(Object.freeze));
// after the break: one rising diagonal, long/short rhythm, bars running off the top and bottom edges
export const LIFT_BARS = Object.freeze([
  [0, 12, 4 + BLEED, 1], [1, 10, 2, 1], [2, 6, 4, 1], [3, 5, 1, 1], [4, 2, 3, 1], [5, -BLEED, 2 + BLEED, 1],
  [1, 12, 4 + BLEED, 0], [3, 6, 3, 0], [5, 2, 3, 0],
].map(Object.freeze));

// the red module: two rows tall in month 0; it ends as a disc 3.4 months wide, off every grid line
const HERO_CALM = Object.freeze({ month: 0, row: 13, span: 2 });
export const DISC = Object.freeze({ month: 0.65, row: 3.4, diameterMonths: 3.4 });

// cue sheet (beats). Every snap landing sits on a sixteenth, so it hits a whole frame.
const BEAT = Object.freeze({
  heroIn: 0.25, captionRule: [0.5, 1.0], captionIn: 1.0, paper: 1.5, sheetHair: [1.5, 2.0], sheetHead: 1.75,
  sheetInfo: 2.0, headA: 2.0, climb3: [2.5, 3.0, 3.5, 4.0], inkBars: [2.0, 2.5, 3.0, 3.5, 4.0, 4.5],
  greyBars: [4.75, 5.0, 5.25], noteRule: [3.75, 4.25], note1A: 4.0, note2A: 4.25,
  knife: [5.75, 6.0], collapse: 6.5, climb9: [6.75, 7.0, 7.25, 7.5], note1B: 7.0, readoutIn: 6.75,
  twitchUp: [7.0, 7.25], twitchBack: 7.75, leave: 8.5, pan: 9.0, extend: [9.0, 9.75],
  flight: { start: 8.75, pauseFrom: 10.1, pauseTo: 10.6, end: 12.25, pauseAt: 0.45 },
  reflow: 12.5, readoutOut: 13.25, headMorph: 13.5, turn: 15.0, labelsIn: 15.25, altRule: [15.25, 16.0],
  labelsOut: 16.25, clear: [16.0, 16.75], back: 17.0, captionE: 17.0, endRule: [17.0, 17.5], headE: 17.25,
  climb6: [17.25, 17.5, 17.75, 18.0], note1E: 18.0, note2E: 18.25,
});

/** Every beat a snap lands on (for the whole-frame check). */
export const SNAP_LANDINGS = Object.freeze([
  BEAT.heroIn, BEAT.captionIn, BEAT.paper, BEAT.sheetHead, BEAT.sheetInfo, BEAT.headA, ...BEAT.climb3,
  ...BEAT.inkBars, ...BEAT.greyBars, BEAT.note1A, BEAT.note2A, BEAT.collapse, ...BEAT.climb9, BEAT.note1B,
  BEAT.readoutIn, BEAT.twitchBack, BEAT.leave, BEAT.pan, BEAT.reflow, BEAT.reflow + 0.25, BEAT.reflow + 0.5,
  BEAT.reflow + 0.75, BEAT.reflow + 1.0, BEAT.readoutOut, BEAT.headMorph, BEAT.turn, BEAT.labelsIn,
  BEAT.labelsOut, BEAT.back, BEAT.captionE, BEAT.headE, ...BEAT.climb6, BEAT.note1E, BEAT.note2E,
]);

/** Linear flight progress of the red module with one eighth-note pause; same speed before and after the pause. */
export function flightProgress(b) {
  const f = BEAT.flight;
  if (b <= f.start) return 0;
  if (b < f.pauseFrom) return f.pauseAt * (b - f.start) / (f.pauseFrom - f.start);
  if (b < f.pauseTo) return f.pauseAt;
  if (b < f.end) return f.pauseAt + (1 - f.pauseAt) * (b - f.pauseTo) / (f.end - f.pauseTo);
  return 1;
}

function centerOf(bar, monthW) {
  const [m, r, span] = bar;
  return [SHEET.inset + (m + 0.5) * monthW, SHEET.inset + (r + span / 2) * ROW_H];
}

// re-flow ripple: bars move two at a time on sixteenths, nearest to the landed disc first
function reflowLandings(monthW) {
  const dx = SHEET.inset + DISC.month * monthW;
  const dy = SHEET.inset + DISC.row * ROW_H;
  const order = CALM_BARS.map((bar, i) => {
    const [cx, cy] = centerOf(bar, monthW);
    return { i, d: Math.hypot(cx - dx, cy - dy) };
  }).sort((a, z) => a.d - z.d || a.i - z.i);
  const at = new Array(CALM_BARS.length);
  order.forEach(({ i }, rank) => { at[i] = BEAT.reflow + Math.floor(rank / 2) * 0.25; });
  return at;
}

const pad2 = (v) => String(Math.floor(clamp(v, 0, 99))).padStart(2, '0');
const coord = (v) => Math.max(0, v).toFixed(2).padStart(5, '0');

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  void dt;
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const f = Number.isFinite(frame) ? frame : 0;
  const t = clamp(f / fps, 0, DURATION_SEC);
  const b = t * TEMPO / 60;
  const grid = frameGrid(params.columns, params.gutterPx);
  const { monthW } = sheetModule(grid.sheet.w);
  const late = b >= 12; // left-page content of the end card
  const section = b < 6 ? 1 : late ? 3 : 2;

  // ---- camera: pan to the sheet, quarter turn, then back to the spread
  const homeIn = land(b, BEAT.back, 1);
  const pan = land(b, BEAT.pan, 1) * (1 - homeIn);
  const rot = (Math.PI / 2) * land(b, BEAT.turn, 1.5) * (1 - homeIn);
  const cam = { fx: lerp(STAGE.w / 2, grid.sheet.x + grid.sheet.w / 2, pan), fy: STAGE.h / 2, rot, pan };

  // ---- hero (sheet-local pixels)
  const heroCalmCx = SHEET.inset + (HERO_CALM.month + 0.5) * monthW;
  const heroCalmCy = SHEET.inset + (HERO_CALM.row + HERO_CALM.span / 2) * ROW_H;
  const calmW = monthW - SHEET.trim;
  const calmH = HERO_CALM.span * ROW_H;
  const discCx = SHEET.inset + DISC.month * monthW;
  const discCy = SHEET.inset + DISC.row * ROW_H;
  const discD = DISC.diameterMonths * monthW;
  const twitch = -0.4 * ROW_H * sweep(b, ...BEAT.twitchUp) * (1 - land(b, BEAT.twitchBack, 0.5));
  const s = flightProgress(b);
  const hw = lerp(calmW, discD, s);
  const hh = lerp(calmH, discD, s);
  const hcx = lerp(heroCalmCx, discCx, s);
  const hcy = lerp(heroCalmCy, discCy, s) + twitch;
  const col = (hcx - SHEET.inset) / monthW - 0.5;
  const row = (hcy - SHEET.inset) / ROW_H - 1;
  const onGrid = s === 0 && twitch === 0;
  const hero = {
    appear: land(b, BEAT.heroIn, 0.25),
    cx: hcx, cy: hcy, w: hw, h: hh, radius: (Math.min(hw, hh) / 2) * s,
    flight: s, onGrid, col, row,
  };
  const heroWorldY = grid.sheet.y + heroCalmCy;
  const heroWorldX = grid.sheet.x + heroCalmCx;

  // ---- frame grid hairlines grow out of the red module's row, ordered by distance, four lines per sixteenth
  const xs = grid.edges.flat();
  const perGroup = Math.ceil(xs.length / 6);
  const ranked = xs.map((x, i) => ({ x, i, d: Math.abs(x - heroWorldX) })).sort((a, z) => a.d - z.d || a.i - z.i);
  const clear = sweep(b, ...BEAT.clear);
  const frameLines = ranked.map(({ x }, rank) => {
    const start = 0.25 + 0.25 * Math.floor(rank / perGroup);
    return { x, reach: sweep(b, start, start + 0.5) * (1 - clear) };
  }).sort((a, z) => a.x - z.x);
  const extend = sweep(b, ...BEAT.extend) * (1 - sweep(b, 16.0, 16.5));

  // ---- chart bars: calm entrance, then the ripple into the lifted layout
  const reflowAt = reflowLandings(monthW);
  const bars = CALM_BARS.map((calm, i) => {
    const lift = LIFT_BARS[i];
    const grow = calm[3] ? land(b, BEAT.inkBars[i], 0.5) : land(b, BEAT.greyBars[i - 6], 0.25);
    const k = land(b, reflowAt[i], 0.5);
    return {
      month: lerp(calm[0], lift[0], k),
      row: lerp(calm[1], lift[1], k),
      span: lerp(calm[2], lift[2], k),
      tone: calm[3],
      grow,
      moving: k > 0 && k < 1,
    };
  });

  // ---- left page (programme)
  const leaveQ = late ? 0 : land(b, BEAT.leave, 0.5);
  const caption = {
    inP: late ? land(b, BEAT.captionE, 0.25) : land(b, BEAT.captionIn, 0.25),
    outQ: leaveQ,
    rule: late ? [0, sweep(b, 16.75, 17.25)] : [sweep(b, 8.0, 8.5), sweep(b, ...BEAT.captionRule)],
    counter: `0${section} / 03`,
    barTag: `BAR ${pad2(Math.floor(b / 4) + 1)}.${Math.floor(b) % 4 + 1}`,
  };
  const head = late
    ? { text: 'PENG', inP: land(b, BEAT.headE, 0.25), outQ: 0 }
    : { text: 'KUN', inP: land(b, BEAT.headA, 0.25), outQ: leaveQ };
  let numeral;
  if (b < BEAT.collapse) {
    numeral = {
      glyph: '3', climb: stepUp(b, BEAT.climb3), knife: sweep(b, ...BEAT.knife),
      collapse: land(b, BEAT.collapse, 0.5), outQ: 0,
    };
  } else if (!late) {
    numeral = { glyph: '9', climb: stepUp(b, BEAT.climb9), knife: 0, collapse: 0, outQ: leaveQ };
  } else {
    numeral = { glyph: '6', climb: stepUp(b, BEAT.climb6), knife: 0, collapse: 0, outQ: 0 };
  }
  let note1;
  if (b < BEAT.collapse) note1 = { text: 'LI 3000', inP: land(b, BEAT.note1A, 0.25), outQ: land(b, BEAT.collapse, 0.5) };
  else if (!late) note1 = { text: 'LI 90000', inP: land(b, BEAT.note1B, 0.25), outQ: leaveQ };
  else note1 = { text: 'LI 90000', inP: land(b, BEAT.note1E, 0.25), outQ: 0 };
  const note2 = { text: 'GRID 6 · 16', inP: late ? land(b, BEAT.note2E, 0.25) : land(b, BEAT.note2A, 0.25), outQ: leaveQ };
  const noteRule = late ? [0, sweep(b, 17.75, 18.25)] : [sweep(b, 8.0, 8.5), sweep(b, ...BEAT.noteRule)];
  const endRule = late ? sweep(b, ...BEAT.endRule) : 0;

  // ---- the sheet itself
  const sheet = {
    wipe: land(b, BEAT.paper, 1),
    hair: sweep(b, ...BEAT.sheetHair) * (1 - sweep(b, 16.0, 16.5)),
    headIn: land(b, BEAT.sheetHead, 0.25),
    headMorph: land(b, BEAT.headMorph, 1),
    infoIn: land(b, BEAT.sheetInfo, 0.25),
  };

  // ---- coordinate readout beside the red module
  const searching = b >= BEAT.twitchUp[0] && b < BEAT.flight.start;
  const lost = b >= BEAT.flight.start;
  const readout = {
    inP: land(b, BEAT.readoutIn, 0.25),
    outQ: land(b, BEAT.readoutOut, 0.25),
    coords: `${coord(col)} · ${coord(row)}`,
    alarm: !onGrid,
    note: lost ? '未能识别' : searching ? '识别中…' : '',
    noteP: lost ? land(b, 9.0, 0.25) : searching ? land(b, 7.25, 0.25) : 0,
  };

  // ---- the quarter turn: the depth axis becomes an altitude axis
  const labels = {
    inP: land(b, BEAT.labelsIn, 0.25),
    outQ: land(b, BEAT.labelsOut, 0.25),
    rule: sweep(b, ...BEAT.altRule),
    from: [heroCalmCx, heroCalmCy],
    to: [discCx, discCy],
  };

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps,
      t,
      beat: b,
      section,
      cam,
      grid: { col: grid.col, gutter: grid.gutter, page: grid.page, sheet: grid.sheet, monthW, rowH: ROW_H },
      frameLines,
      extend,
      rowExtend: extend,
      heroWorldY,
      hero,
      bars,
      caption,
      head,
      numeral,
      notes: [note1, note2],
      noteRule,
      endRule,
      sheet,
      readout,
      labels,
      params,
    },
  };
}
