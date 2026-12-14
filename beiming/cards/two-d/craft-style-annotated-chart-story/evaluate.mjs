// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 dataviz 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/dataviz/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/annotated-chart-story, data side. One sheet of paper, one series drawn mark by mark, notes pinned in data space.
// Film 「北冥 · 航距」: every dot is one day of the Kun's swim in km. Days land on a 120 BPM grid whose subdivision only
// gets finer (1, 2, 4, 6 per beat = 12, 6, 3, 2 frames at 24 fps). Day 32 pierces the top of the plot, the scale
// ratchets up in three steps, and day 33 is left as an empty dashed cell with a pencilled question mark.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import { resolveStyleParams, stageOf } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-annotated-chart-story';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BPM = 120;
export const BEAT_SEC = 60 / BPM;
export const FRAMES_PER_BEAT = NATIVE_FPS * BEAT_SEC;

export const PARAMS_SPEC = Object.freeze({
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#F4EFE4', coupling: 'view-transform' },
  memoryLead: { type: 'color', unit: 'none', space: 'display', default: '#2F5E8E', coupling: 'view-transform' },
  recordLead: { type: 'color', unit: 'none', space: 'display', default: '#A32A3C', coupling: 'view-transform' },
  rampSpanKm: { type: 'number', unit: 'km', range: [60, 400], default: 180, coupling: 'none' },
  dotRadius: { type: 'number', unit: 'px', range: [3, 10], default: 6.5, coupling: 'resolution' },
  paperGrain: { type: 'number', unit: 'none', range: [0, 1], default: 0.55, coupling: 'none' },
});

// ---------------------------------------------------------------- the record (a Beiming tale, not a measurement)
export const VOYAGE_KM = Object.freeze([
  96, 118, 104, 131, 142, 127, 150, 46, 112, 148, 163, 155, 171, 160, 184, 178,
  196, 189, 207, 214, 201, 226, 238, 222, 249, 261, 243, 274, 289, 276, 318, 620,
]);
export const STORM_DAY = 8;
export const LEAP_DAY = 32;
export const NEXT_DAY = 33;
export const REFERENCE_DAYS = 7; // colour is centred on the first week's mean, with a symmetric span
export const RAMP_CENTER_KM = VOYAGE_KM.slice(0, REFERENCE_DAYS).reduce((a, b) => a + b, 0) / REFERENCE_DAYS;

// Ramp stops (u = (v - centre) / span). Cool side below the first week, warm side above, paper-pale at the centre.
const RAMP = Object.freeze([
  [-1.0, [30, 84, 148]], [-0.7, [66, 128, 184]], [-0.42, [132, 180, 214]], [-0.18, [203, 223, 235]],
  [0, [241, 237, 229]], [0.18, [248, 214, 192]], [0.42, [238, 162, 126]], [0.7, [210, 98, 77]],
  [1.0, [171, 36, 48]], [1.6, [112, 17, 31]],
]);
export function rampColor(u) {
  if (u <= RAMP[0][0]) return [...RAMP[0][1]];
  for (let i = 1; i < RAMP.length; i++) {
    const [u1, c1] = RAMP[i];
    if (u <= u1) {
      const [u0, c0] = RAMP[i - 1];
      const k = (u - u0) / (u1 - u0);
      return [0, 1, 2].map((j) => Math.round(lerp(c0[j], c1[j], k)));
    }
  }
  return [...RAMP.at(-1)[1]];
}
export const valueColor = (v, span) => rampColor((v - RAMP_CENTER_KM) / span);

// ---------------------------------------------------------------- sheet geometry (world units = px at zoom 1)
export const SCREEN = Object.freeze({ w: 1280, h: 720, ax: 640, ay: 318, captionTop: 618 });
export const PLOT = Object.freeze({ left: -510, right: 510, top: -210, bot: 210 });
export const DAY_STEP = 30;
export const dayX = (d) => -480 + (d - 1) * DAY_STEP;
export const valueY = (v, vmax) => PLOT.bot - (v / vmax) * (PLOT.bot - PLOT.top);
export const VMAX_START = 400;
export const TITLE_AT = Object.freeze({ x: -506, y: -258 });
export const SUBTITLE_AT = Object.freeze({ x: -504, y: -228 });
export const X_LABEL_DAYS = Object.freeze([1, 5, 10, 15, 20, 25, 30, LEAP_DAY]);
export const CELL = Object.freeze({ x0: dayX(NEXT_DAY) - 13, x1: dayX(NEXT_DAY) + 13 });

// ---------------------------------------------------------------- rhythm: divide the beat, never change the tempo
function buildMarkBeats() {
  const k = [1, 5, 6];                                              // day 1 alone; days 2-3 on quarters
  for (let i = 0; i < 5; i++) k.push(6.5 + i * 0.5);                // days 4-8 on eighths (day 8: the storm)
  for (let i = 0; i < 12; i++) k.push(10.25 + i * 0.25);            // days 9-20 on sixteenths
  for (let i = 1; i <= 11; i++) k.push(13 + i / 6);                 // days 21-31 on sextuplets (2 frames)
  k.push(15);                                                        // day 32 on the downbeat: the leap
  return k;
}
export const MARK_BEATS = Object.freeze(buildMarkBeats());
export const MARK_TIMES = Object.freeze(MARK_BEATS.map((k) => k * BEAT_SEC));
export const MARK_FRAMES = Object.freeze(MARK_BEATS.map((k) => Math.round(k * FRAMES_PER_BEAT)));
export const RIPPLE_MIN_GAP = 0.1; // no ripple when the previous mark landed less than this many seconds before

const BREAK_T = MARK_TIMES[LEAP_DAY - 1];
// The scale ratchets on sextuplets half a beat after the pierce, each step eased over RATCHET_EASE.
export const RATCHET = Object.freeze([500, 600, 700].map((to, i) => ({ t: (15.5 + i / 6) * BEAT_SEC, to })));
export const RATCHET_EASE = 0.07;

export const TIMING = Object.freeze({
  noteA: [0.625, 1.5],
  drop: [1.4, 1.65],
  xAxis: [1.55, 2.3],
  yAxis: [1.95, 2.55],
  topLine: [2.3, 2.75],
  title: [1.9, 2.45],
  subtitle: [2.3, 2.7],
  noteB: [4.375, 5.0],
  breakAt: BREAK_T,
  flinch: [BREAK_T, BREAK_T + BEAT_SEC / 2],
  flipRed: [7.58, 7.8],
  valueLabel: [7.98, 8.2],
  noteD: [8.02, 8.46],
  flipBlue: [8.44, 8.58],
  endCell: [8.56, 8.9],
  exit: [8.9, 9.08],
  pullBack: [7.8, 8.55],
});

export const CAPTIONS = Object.freeze([
  { text: '醒 · 远航', t0: 0.65, t1: 2.5 },
  { text: '航距 · 有短 有远', t0: 3.0, t1: 5.15 },
  { text: '中洋 · 已远', t0: 5.4, t1: 7.35 },
  { text: '还未识', t0: 8.15, t1: 10.6 },
]);

// Everything set in type. Faces resolve to the repo font subsets in comp.mjs (FACES); nothing else is typeset.
export const LETTERING = Object.freeze({
  titleBrush: { face: 'brush', text: '北冥' },
  titleSans: { face: 'heading', text: '航距' },
  subtitle: { face: 'figures', text: 'km · 1…32' },
  valueLabel: { face: 'figuresStrong', text: `${VOYAGE_KM[LEAP_DAY - 1]} km` },
});
export const kickerText = (n) => (n <= 1 ? 'km · 1' : `km · 1…${n}`);
export const tickValues = (vmax) => {
  const out = [];
  for (let v = 0; v <= vmax + 1e-6; v += 100) out.push(v);
  return out;
};
export function allTypesetStrings() {
  const out = Object.values(LETTERING).map((l) => [l.face, l.text]);
  for (const c of CAPTIONS) out.push(['caption', c.text]);
  for (let n = 1; n <= LEAP_DAY; n++) out.push(['figures', kickerText(n)]);
  for (const v of tickValues(RATCHET.at(-1).to)) out.push(['figures', String(v)]);
  for (const d of [...X_LABEL_DAYS, NEXT_DAY]) out.push(['figures', String(d)]);
  return out;
}

// ---------------------------------------------------------------- handwriting: single-stroke glyphs drawn in code
function arcPts(cx, cy, rx, ry, a0, a1, n = 14) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + (a1 - a0) * (i / n)) * Math.PI) / 180;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}
function bow(p0, c, p1, n = 10) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = (1 - u) * (1 - u);
    const b = 2 * u * (1 - u);
    out.push([a * p0[0] + b * c[0] + u * u * p1[0], a * p0[1] + b * c[1] + u * u * p1[1]]);
  }
  return out;
}
const chain = (...parts) => parts.reduce((acc, p) => acc.concat(acc.length ? p.slice(1) : p), []);

// Glyph box: x from 0 to w, y from 0 (cap line) to 1 (baseline).
export const HAND_GLYPHS = Object.freeze({
  0: { w: 0.6, strokes: [arcPts(0.3, 0.5, 0.27, 0.49, -80, -440, 22)] },
  1: { w: 0.42, strokes: [[[0.04, 0.24], [0.28, 0], [0.28, 1]]] },
  2: { w: 0.6, strokes: [[...arcPts(0.29, 0.29, 0.25, 0.27, -170, 35, 12), [0.07, 1], [0.58, 0.97]]] },
  3: { w: 0.6, strokes: [chain(arcPts(0.27, 0.25, 0.24, 0.23, -165, 85, 10), arcPts(0.27, 0.72, 0.28, 0.27, -90, 155, 12))] },
  4: { w: 0.62, strokes: [[[0.46, 1], [0.46, 0], [0.03, 0.68], [0.62, 0.68]]] },
  5: { w: 0.6, strokes: [[[0.55, 0], [0.15, 0.01], [0.09, 0.45], ...arcPts(0.3, 0.69, 0.27, 0.29, -130, 150, 12).slice(1)]] },
  6: { w: 0.6, strokes: [chain(arcPts(0.6, 0.62, 0.55, 0.6, -100, -180, 10), arcPts(0.3, 0.72, 0.26, 0.27, 180, -170, 18))] },
  7: { w: 0.6, strokes: [[[0.02, 0.02], [0.6, 0.02], [0.22, 1]]] },
  8: { w: 0.6, strokes: [arcPts(0.3, 0.25, 0.21, 0.23, 90, -270, 16), arcPts(0.3, 0.73, 0.27, 0.26, -90, 270, 18)] },
  9: { w: 0.6, strokes: [[...arcPts(0.3, 0.3, 0.26, 0.28, 5, -355, 18), [0.47, 1]]] },
  ' ': { w: 0.12, strokes: [] },
  '-': { w: 0.5, strokes: [[[0.04, 0.57], [0.25, 0.55], [0.47, 0.53]]] },
  '?': { w: 0.6, strokes: [[...arcPts(0.29, 0.27, 0.25, 0.24, -170, 55, 12), [0.3, 0.6], [0.3, 0.74]], [[0.3, 0.93], [0.31, 0.98]]] },
});

function wingStrokes() {
  const lead = bow([0, 0.95], [0.3, 0.05], [1.35, 0.02], 12);
  const joints = [[1.35, 0.02], [1.1, 0.34], [0.82, 0.55], [0.52, 0.73], [0.22, 0.88], [0, 0.95]];
  let trail = [joints[0]];
  for (let i = 0; i < joints.length - 1; i++) {
    const [a, b] = [joints[i], joints[i + 1]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(dx, dy);
    const c = [(a[0] + b[0]) / 2 + (dy / len) * 0.1, (a[1] + b[1]) / 2 - (dx / len) * 0.1];
    trail = trail.concat(bow(a, c, b, 5).slice(1));
  }
  return [chain(lead, trail), [[1.1, 0.34], [0.92, 0.16]], [[0.82, 0.55], [0.62, 0.3]], [[0.52, 0.73], [0.36, 0.5]]];
}

// Doodles: the human scale of each note (the Kun, the storm, the wing it grows).
export const DOODLES = Object.freeze({
  fish: {
    w: 1.5,
    strokes: [
      chain(bow([0, 0.55], [0.55, 0.02], [1.05, 0.55]), bow([1.05, 0.55], [0.55, 1.06], [0, 0.55])),
      [[1.05, 0.55], [1.48, 0.2], [1.36, 0.55], [1.48, 0.9], [1.05, 0.55]],
      arcPts(0.25, 0.47, 0.045, 0.045, 0, 330, 8),
      [[0.58, 0.66], [0.72, 0.84]],
    ],
  },
  storm: {
    w: 1.2,
    strokes: [
      [...chain(arcPts(0.27, 0.44, 0.2, 0.19, 170, 290, 8), arcPts(0.6, 0.33, 0.27, 0.26, 205, 335, 10),
        arcPts(0.95, 0.48, 0.2, 0.19, 250, 400, 8)), [0.12, 0.64], [0.07, 0.47]],
      [[0.32, 0.76], [0.24, 0.98]], [[0.6, 0.76], [0.52, 0.98]], [[0.88, 0.76], [0.8, 0.98]],
    ],
  },
  wing: { w: 1.35, strokes: wingStrokes() },
});

export const HAND_H = 26;
const SLANT = 0.14;

/** Lay out handwritten text plus an optional doodle. Baseline at y = 0, x from 0; returns strokes and width. */
export function layoutHand(text, doodle, h, seed) {
  const strokes = [];
  let x = 0;
  const place = (def, idx, jitter) => {
    const rot = jitter ? (hash1d(idx, seed) - 0.5) * 0.07 : 0;
    const dy = jitter ? (hash1d(idx + 31, seed) - 0.5) * 0.06 * h : 0;
    const cx = x + (def.w * h) / 2;
    const cy = -h / 2;
    const [c, s] = [Math.cos(rot), Math.sin(rot)];
    for (const st of def.strokes) {
      strokes.push(st.map(([gx, gy]) => {
        const px = x + gx * h + (1 - gy) * SLANT * h - cx;
        const py = -h + gy * h + dy - cy;
        return [cx + px * c - py * s, cy + px * s + py * c];
      }));
    }
    x += def.w * h;
  };
  [...text].forEach((ch, i) => {
    const def = HAND_GLYPHS[ch];
    if (!def) throw new RangeError(`no handwritten glyph for "${ch}"`);
    if (i > 0) x += 0.16 * h;
    place(def, i, true);
  });
  if (doodle) {
    x += text.length ? 0.42 * h : 0;
    place(DOODLES[doodle], 99, false);
  }
  return { strokes, width: x };
}

// Notes are pinned in data space: `at` is an offset (world px) from the mark, so a rescale carries them along.
export const NOTES = Object.freeze([
  { id: 'A', day: 1, lead: 'memory', text: '1 -', doodle: 'fish', at: [30, -86], align: 'left', window: TIMING.noteA },
  { id: 'B', day: STORM_DAY, lead: 'memory', text: `${STORM_DAY} -`, doodle: 'storm', at: [-30, 16], align: 'right', window: TIMING.noteB },
  { id: 'D', day: LEAP_DAY, lead: 'record', text: `${LEAP_DAY} -`, doodle: 'wing', at: [-36, 44], align: 'right', window: TIMING.noteD },
]);
export const RING_SWEEP_DEG = 330;

/** Note geometry relative to its mark: [ring, leader, ...handwriting]. The ring around the mark is never closed. */
export function noteGeometry(note, dotR) {
  const h = HAND_H;
  const { strokes, width } = layoutHand(note.text, note.doodle, h, `note-${note.id}`);
  const ox = note.align === 'right' ? note.at[0] - width : note.at[0];
  const oy = note.at[1];
  const text = strokes.map((s) => s.map(([x, y]) => [x + ox, y + oy]));
  const box = { x0: ox - 4, x1: ox + width + 4, y0: oy - h - 4, y1: oy + 4 };
  const attach = [clamp(0, box.x0, box.x1), clamp(0, box.y0, box.y1)];
  const theta = Math.atan2(attach[1], attach[0]);
  const R = dotR + 7;
  const ring = [];
  const n = 30;
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = theta + ((25 + RING_SWEEP_DEG * u) * Math.PI) / 180;
    const r = R + 2.2 * u + (hash1d(i, `ring-${note.id}`) - 0.5) * 0.7;
    ring.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  const p0 = ring.at(-1);
  const [dx, dy] = [attach[0] - p0[0], attach[1] - p0[1]];
  const len = Math.hypot(dx, dy);
  const ctrl = [(p0[0] + attach[0]) / 2 - (dy / len) * len * 0.16, (p0[1] + attach[1]) / 2 + (dx / len) * len * 0.16];
  const leader = bow(p0, ctrl, attach, 12).map(([x, y], i) => (i === 0 || i === 12 ? [x, y]
    : [x + (hash1d(i, `lead-${note.id}`) - 0.5) * 1.2, y + (hash1d(i + 17, `lead-${note.id}`) - 0.5) * 1.2]));
  return { strokes: [ring, leader, ...text], box, attach, width };
}

/** The empty next cell (three dashed sides standing on the axis) and the pencilled question inside it. */
export function endCellStrokes() {
  const cell = [[CELL.x0, PLOT.bot], [CELL.x0, PLOT.top], [CELL.x1, PLOT.top], [CELL.x1, PLOT.bot]];
  const { strokes, width } = layoutHand('?', null, 36, 'cell-q');
  const qx = dayX(NEXT_DAY) - width / 2 - 2;
  const qy = 16;
  return [cell, ...strokes.map((s) => s.map(([x, y]) => [x + qx, y + qy]))];
}

export const polyLength = (pts) => {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
};
export function pointAlong(pts, d) {
  let rem = d;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (rem <= l) {
      const k = l > 1e-9 ? rem / l : 0;
      return [lerp(pts[i - 1][0], pts[i][0], k), lerp(pts[i - 1][1], pts[i][1], k)];
    }
    rem -= l;
  }
  return [...pts.at(-1)];
}

/** Pen-speed write-on over a stroke list (pen-up travel costs 0.6 of its length). */
export function writeFracs(strokes, p) {
  const lens = strokes.map(polyLength);
  const travel = strokes.map((s, i) => (i === 0 ? 0 : 0.6 * Math.hypot(s[0][0] - strokes[i - 1].at(-1)[0], s[0][1] - strokes[i - 1].at(-1)[1])));
  const total = lens.reduce((a, b) => a + b, 0) + travel.reduce((a, b) => a + b, 0);
  let rem = clamp(p) * total;
  const fracs = [];
  let tip = [...strokes[0][0]];
  let penUp = false;
  let done = false;
  for (let i = 0; i < strokes.length; i++) {
    if (done) { fracs.push(0); continue; }
    if (rem < travel[i]) {
      const u = travel[i] > 0 ? rem / travel[i] : 1;
      const a = strokes[i - 1].at(-1);
      tip = [lerp(a[0], strokes[i][0][0], u), lerp(a[1], strokes[i][0][1], u)];
      penUp = true;
      fracs.push(0);
      done = true;
      continue;
    }
    rem -= travel[i];
    if (rem < lens[i]) {
      fracs.push(lens[i] > 0 ? rem / lens[i] : 1);
      tip = pointAlong(strokes[i], rem);
      done = true;
      continue;
    }
    rem -= lens[i];
    fracs.push(1);
    tip = [...strokes[i].at(-1)];
  }
  return { fracs, tip, penUp };
}

// ---------------------------------------------------------------- time functions
const win = (t, [a, b]) => clamp((t - a) / (b - a));

export function vmaxAt(t) {
  let v = VMAX_START;
  let from = VMAX_START;
  for (const step of RATCHET) {
    v += (step.to - from) * easeInOutCubic(clamp((t - step.t) / RATCHET_EASE));
    from = step.to;
  }
  return v;
}
export const markPos = (i, vmax) => [dayX(i + 1), valueY(VOYAGE_KM[i], vmax)];

function travel(a, b, t, t0, t1, peak) {
  const u = clamp((t - t0) / Math.max(1e-6, t1 - t0));
  const e = easeInOutCubic(u);
  return { x: lerp(a[0], b[0], e), y: lerp(a[1], b[1], e), lift: peak * Math.sin(Math.PI * u) };
}
const at = (p, off) => [p[0] + off[0], p[1] + off[1]];
const RECOIL = [42, 66];
const EXIT_TO = [560, 430];

function noteWriter(note, t, vmax, dotR) {
  const g = noteGeometry(note, dotR);
  const m = markPos(note.day - 1, vmax);
  const strokes = g.strokes.map((s) => s.map((pt) => at(m, pt)));
  return { strokes, ...writeFracs(strokes, win(t, note.window)) };
}

/** Where the pencil is (world), how high it is lifted (0 on paper, ~1.2 high), which end shows. */
export function pencilAt(t, params) {
  const vmax = vmaxAt(t);
  const pre = (i) => markPos(i, VMAX_START);
  const T = MARK_TIMES;
  const dotR = params.dotRadius;
  const [A, B, D] = NOTES;
  let s;
  if (t < T[0]) {
    const u = easeInOutCubic(clamp(t / T[0]));
    const from = at(pre(0), [64, 52]);
    s = { x: lerp(from[0], pre(0)[0], u), y: lerp(from[1], pre(0)[1], u), lift: 1 - u };
  } else if (t < A.window[0]) {
    s = { x: pre(0)[0], y: pre(0)[1], lift: 0.14 * Math.sin(Math.PI * clamp((t - T[0]) / (A.window[0] - T[0]))) };
  } else if (t < A.window[1]) {
    const w = noteWriter(A, t, vmax, dotR);
    s = { x: w.tip[0], y: w.tip[1], lift: w.penUp ? 0.28 : 0.05 };
  } else if (t < T[1]) {
    s = travel(noteWriter(A, A.window[1], vmax, dotR).tip, pre(1), t, A.window[1], T[1], 0.55);
  } else if (t < T[LEAP_DAY - 1]) {
    let i = 1;
    while (i < LEAP_DAY - 2 && t >= T[i + 1]) i++;
    const gap = T[i + 1] - T[i];
    if (i === STORM_DAY - 1) {
      const startB = noteWriter(B, B.window[0], vmax, dotR).strokes[0][0];
      const endB = noteWriter(B, B.window[1], vmax, dotR).tip;
      if (t < B.window[0]) s = travel(pre(i), startB, t, T[i], B.window[0], 0.2);
      else if (t < B.window[1]) {
        const w = noteWriter(B, t, vmax, dotR);
        s = { x: w.tip[0], y: w.tip[1], lift: w.penUp ? 0.25 : 0.05 };
      } else s = travel(endB, pre(i + 1), t, B.window[1], T[i + 1], 0.25);
    } else {
      s = travel(pre(i), pre(i + 1), t, T[i], T[i + 1], clamp(gap * 0.9, 0.07, 0.42));
    }
  } else if (t < TIMING.flinch[1]) {
    const e = easeOutCubic(clamp(((t - T[LEAP_DAY - 1]) / BEAT_SEC) * 6));
    const m = markPos(LEAP_DAY - 1, vmax);
    s = { x: m[0] + RECOIL[0] * e, y: m[1] + RECOIL[1] * e, lift: 1.15 * e };
  } else if (t < D.window[0]) {
    const m = markPos(LEAP_DAY - 1, vmax);
    const start = noteWriter(D, D.window[0], vmax, dotR).strokes[0][0];
    const u = easeInOutCubic(win(t, [TIMING.flinch[1], D.window[0]]));
    s = { x: lerp(m[0] + RECOIL[0], start[0], u), y: lerp(m[1] + RECOIL[1], start[1], u), lift: lerp(1.15, 0.1, u) };
  } else if (t < D.window[1]) {
    const w = noteWriter(D, t, vmax, dotR);
    s = { x: w.tip[0], y: w.tip[1], lift: w.penUp ? 0.28 : 0.05 };
  } else if (t < TIMING.endCell[0]) {
    s = travel(noteWriter(D, D.window[1], vmax, dotR).tip, endCellStrokes()[0][0], t, D.window[1], TIMING.endCell[0], 0.8);
  } else if (t < TIMING.endCell[1]) {
    const w = writeFracs(endCellStrokes(), win(t, TIMING.endCell));
    s = { x: w.tip[0], y: w.tip[1], lift: w.penUp ? 0.3 : 0.06 };
  } else {
    const end = writeFracs(endCellStrokes(), 1).tip;
    const u = easeInCubic(win(t, TIMING.exit));
    s = { x: end[0] + EXIT_TO[0] * u, y: end[1] + EXIT_TO[1] * u, lift: lerp(0.3, 1.3, u) };
  }
  const flipOut = smoothstep(TIMING.flipRed[0], TIMING.flipRed[1], t);
  const flipBack = smoothstep(TIMING.flipBlue[0], TIMING.flipBlue[1], t);
  const flip = flipOut * (1 - flipBack);
  const flipLift = Math.max(Math.sin(Math.PI * win(t, TIMING.flipRed)), Math.sin(Math.PI * win(t, TIMING.flipBlue))) * 0.95;
  const frame = Math.round(t * NATIVE_FPS);
  const dense = t >= T[20] && t < TIMING.flinch[1] ? (t >= T[LEAP_DAY - 1] ? 2.2 : 1.3) : 0;
  return {
    x: s.x + (hash1d(frame, 'tremble-x') - 0.5) * 2 * dense,
    y: s.y + (hash1d(frame, 'tremble-y') - 0.5) * 2 * dense,
    lift: Math.max(s.lift, flipLift),
    flip,
    angle: lerp(0.84, 1.08, smoothstep(6.3, 6.8, t) * (1 - smoothstep(7.7, 8.2, t))),
    visible: t < TIMING.exit[1],
  };
}

// ---------------------------------------------------------------- camera: one take over one sheet
const rad = (d) => (d * Math.PI) / 180;
function mixPose(a, b, w) {
  if (w <= 0) return a;
  if (w >= 1) return b;
  return {
    x: lerp(a.x, b.x, w),
    y: lerp(a.y, b.y, w),
    zoom: Math.exp(lerp(Math.log(a.zoom), Math.log(b.zoom), w)),
    roll: lerp(a.roll, b.roll, w),
  };
}
const FOLLOW = (() => {
  const pts = [];
  for (let i = 1; i < LEAP_DAY - 1; i++) {
    pts.push([MARK_TIMES[i], ...markPos(i, VMAX_START)]);
    if (i === STORM_DAY - 1) {
      const B = NOTES[1];
      const m = markPos(i, VMAX_START);
      pts.push([(B.window[0] + B.window[1]) / 2, m[0] - 40, m[1] + 8]);
    }
  }
  return pts;
})();
function followRaw(t) {
  if (t <= FOLLOW[0][0]) return [FOLLOW[0][1], FOLLOW[0][2]];
  for (let i = 1; i < FOLLOW.length; i++) {
    if (t <= FOLLOW[i][0]) {
      const [t0, x0, y0] = FOLLOW[i - 1];
      const [t1, x1, y1] = FOLLOW[i];
      const u = (t - t0) / (t1 - t0);
      return [lerp(x0, x1, u), lerp(y0, y1, u)];
    }
  }
  return [FOLLOW.at(-1)[1], FOLLOW.at(-1)[2]];
}
function followPoint(t) {
  let x = 0;
  let y = 0;
  for (let k = -3; k <= 3; k++) {
    const [fx, fy] = followRaw(t + k * 0.1);
    x += fx;
    y += fy;
  }
  return [x / 7, y / 7];
}
export const NEWEST_AT = 0.6; // tracking keeps the newest mark at 60 % of the frame width
function trackPose(t) {
  const zoom = lerp(1.4, 1.18, smoothstep(2.8, 7.4, t));
  const [ax, ay] = followPoint(t);
  const want = ax - ((NEWEST_AT - 0.5) * SCREEN.w) / zoom;
  const minX = PLOT.left - 70 + SCREEN.ax / zoom;
  const k = 40;
  const x = 0.5 * (want + minX + Math.sqrt((want - minX) ** 2 + k * k));
  return { x, y: ay - 20, zoom, roll: rad(-1.5) * smoothstep(4.6, 7.4, t) };
}
export const FULL_VIEW = Object.freeze({ x: 0, y: -26, zoom: 1 });

export function cameraAt(t) {
  const m1 = markPos(0, VMAX_START);
  let p = { x: m1[0] + 18, y: m1[1] - 12, zoom: lerp(3.1, 2.9, clamp(t / 0.6)), roll: 0 };
  p = mixPose(p, { x: m1[0] + 58, y: m1[1] - 52, zoom: 2.55, roll: 0 }, smoothstep(0.6, 1.45, t));
  p = mixPose(p, { x: PLOT.left - 70 + SCREEN.ax / 1.08, y: -40, zoom: 1.08, roll: 0 }, smoothstep(1.45, 2.3, t));
  if (t > 2.35) p = mixPose(p, trackPose(t), smoothstep(2.35, 3.3, t));
  const leapY = markPos(LEAP_DAY - 1, vmaxAt(t))[1]; // the break shot rides the leap down through the ratchet
  p = mixPose(p, { x: 380, y: leapY + 160, zoom: 1.38, roll: rad(-1.5) }, smoothstep(BREAK_T - 1 / NATIVE_FPS, BREAK_T + 1 / NATIVE_FPS, t));
  p = mixPose(p, { x: FULL_VIEW.x, y: FULL_VIEW.y, zoom: lerp(FULL_VIEW.zoom, 1.02, smoothstep(8.75, 10, t)), roll: 0 },
    smoothstep(TIMING.pullBack[0], TIMING.pullBack[1], t));
  let sx = 0;
  let sy = 0;
  if (t >= BREAK_T) {
    const d = t - BREAK_T;
    const a = 11 * Math.exp(-d / 0.16);
    sx += a * Math.sin(2 * Math.PI * 11 * d);
    sy += a * 0.7 * Math.cos(2 * Math.PI * 8 * d);
  }
  for (const step of RATCHET) {
    if (t >= step.t) {
      const d = t - step.t;
      sy += 4.5 * Math.exp(-d / 0.06) * Math.sin(2 * Math.PI * 16 * d);
    }
  }
  return { ...p, sx, sy };
}

export function worldToScreen(cam, x, y) {
  const dx = (x - cam.x) * cam.zoom;
  const dy = (y - cam.y) * cam.zoom;
  const c = Math.cos(cam.roll);
  const s = Math.sin(cam.roll);
  return [SCREEN.ax + cam.sx + dx * c - dy * s, SCREEN.ay + cam.sy + dx * s + dy * c];
}
export function screenToWorld(cam, sx, sy) {
  const dx = sx - SCREEN.ax - cam.sx;
  const dy = sy - SCREEN.ay - cam.sy;
  const c = Math.cos(cam.roll);
  const s = Math.sin(cam.roll);
  return [cam.x + (dx * c + dy * s) / cam.zoom, cam.y + (-dx * s + dy * c) / cam.zoom];
}

// ---------------------------------------------------------------- evaluate
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, _dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? Math.max(0, frame) : 0;
  const t = f / NATIVE_FPS;
  const vmax = vmaxAt(t);
  const marks = VOYAGE_KM.map((v, i) => {
    const landedAt = MARK_TIMES[i];
    const [x, y] = markPos(i, vmax);
    return {
      day: i + 1,
      v,
      x,
      y,
      landed: t >= landedAt,
      fresh: t >= landedAt ? t - landedAt : -1,
      ripple: i === 0 || landedAt - MARK_TIMES[i - 1] >= RIPPLE_MIN_GAP,
      color: valueColor(v, params.rampSpanKm),
    };
  });
  const landedCount = marks.filter((m) => m.landed).length;
  const caption = CAPTIONS.find((c) => t >= c.t0 - 0.01 && t < c.t1 + 0.2) ?? null;
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      t,
      beat: t / BEAT_SEC,
      fps: NATIVE_FPS,
      act: stageOf(t, DURATION_SEC).act,
      cam: cameraAt(t),
      vmax,
      rampCenter: RAMP_CENTER_KM,
      marks,
      landedCount,
      axes: {
        drop: win(t, TIMING.drop),
        x: easeInOutCubic(win(t, TIMING.xAxis)),
        y: easeInOutCubic(win(t, TIMING.yAxis)),
        top: easeInOutCubic(win(t, TIMING.topLine)),
      },
      title: win(t, TIMING.title),
      subtitle: win(t, TIMING.subtitle),
      pierced: t >= BREAK_T,
      notes: Object.fromEntries(NOTES.map((n) => [n.id, win(t, n.window)])),
      valueLabel: win(t, TIMING.valueLabel),
      endCell: win(t, TIMING.endCell),
      pencil: pencilAt(t, params),
      caption: caption && { text: caption.text, t0: caption.t0, t1: caption.t1, kicker: kickerText(landedCount) },
      params,
    },
  };
}
