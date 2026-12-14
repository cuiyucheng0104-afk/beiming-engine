// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 living-screencast 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/living-screencast/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/real-ui-recording data side: a redrawn sea-chart app on a desktop, filmed like a screen recording. 30 fps, 10 s.
// Story "吴淞口": a skipper types the port into the chart app. The app's pixel Kun climbs out of the empty-state icon,
// lands on the title, follows the caret, reads the three candidate routes (4x), leaps across to the boat marker, sits on
// the ETA badge while the skipper's cursor sets a reminder, stomps the night switch so the whole film turns to dusk,
// then rides the boat home and falls asleep.
// Two actors: the cursor is the user, the Kun is the software. The Kun only ever stands on the top edge of a UI element
// that exists in this frame's layout (elementsAt), never on a hand-placed point.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, smoothstep, smootherstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/real-ui-recording';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const SCREEN = Object.freeze([1280, 720]);
export const BPM = 96;
export const BEAT = 60 / BPM; // 0.625 s: 16 beats, four bars, chapters on bar lines
export const CUT = 2.55; // the only cut, hidden under the pixel wipe
export const SMEAR_ON = 1800; // screen px per second; slower camera moves stay sharp

// ---------------------------------------------------------------- layout (world px = screen px at zoom 1)

const box = (x0, y0, x1, y1, extra = {}) => Object.freeze({ x0, y0, x1, y1, ...extra });

export const UI = Object.freeze({
  menuBar: box(0, 0, 1280, 24),
  window: box(64, 50, 1216, 698, { r: 12 }),
  toolbar: box(64, 50, 1216, 102),
  search: box(440, 63, 840, 89, { r: 13 }),
  sidebar: box(64, 102, 344, 674),
  chart: box(344, 102, 1216, 674),
  status: box(64, 674, 1216, 698),
  icon: box(744, 190, 816, 262, { r: 16 }),
  heading: box(684, 322, 876, 418), // ink box of the brush title: comp puts the glyph tops on y0
  badge: box(990, 262, 1112, 294, { r: 10 }),
  remind: box(1126, 263, 1196, 293, { r: 8 }),
  zoomIn: box(1170, 548, 1198, 576, { r: 8 }),
  zoomOut: box(1170, 576, 1198, 604, { r: 8 }),
  toggle: box(1170, 616, 1198, 644, { r: 8 }), // day / night chart switch, bottom of the map controls
});
// Rows are tall cards with their text in the upper half: a Kun standing on row i only overlaps the graphic strip of row i-1.
export const ROW_RECTS = Object.freeze([0, 1, 2].map((i) => box(76, 140 + i * 104, 332, 236 + i * 104, { r: 10 })));
export const SEARCH_TEXT_X = UI.search.x0 + 34; // first glyph of the query
export const QUERY_GLYPH = 15; // advance of one 15 px CJK glyph in the field

// Screen-space information layers (HUD). Comp draws inside these boxes; tests keep the Kun out of them.
export const HUD = Object.freeze({
  chapter: box(24, 22, 128, 58), // number badge + a two-glyph chapter name
  caption: box(400, 646, 880, 686),
  keys: box(1112, 640, 1256, 684),
  tag: box(1148, 22, 1256, 56),
});

// ---------------------------------------------------------------- the sea chart: one scale for routes and figures

export const PX_PER_KM = 22;
export const SPEED_KMH = 30;
export const START = Object.freeze([560, 470]);
export const PORT = Object.freeze([1010, 240]);
export const COAST = Object.freeze([[676, 102], [742, 142], [820, 182], [904, 213], [968, 231], [1010, 240], [1060, 252], [1118, 275], [1170, 298], [1216, 310]]);
export const ISLAND = Object.freeze({ x: 846, y: 486, rx: 50, ry: 24 });

/** Chaikin corner cutting, endpoints kept: the chart's routes are drawn as soft polylines. */
function soften(points, rounds = 3) {
  let pts = points.map((q) => [q[0], q[1]]);
  for (let k = 0; k < rounds; k++) {
    const next = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      next.push([0.75 * ax + 0.25 * bx, 0.75 * ay + 0.25 * by], [0.25 * ax + 0.75 * bx, 0.25 * ay + 0.75 * by]);
    }
    next.push(pts[pts.length - 1]);
    pts = next;
  }
  return pts;
}

export function polyLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** Point at fraction q of a polyline's length. */
export function alongPoly(pts, q) {
  const goal = clamp(q, 0, 1) * polyLength(pts);
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (run + seg >= goal || i === pts.length - 1) {
      const k = seg > 0 ? clamp((goal - run) / seg, 0, 1) : 0;
      return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
    }
    run += seg;
  }
  return [pts[0][0], pts[0][1]];
}

const ROUTE_SKETCH = [
  { id: 'outer', via: [[690, 566], [900, 588], [1084, 488], [1112, 344]] },
  { id: 'middle', via: [[684, 486], [862, 440], [1006, 352]] },
  { id: 'inner', via: [[650, 392], [780, 322], [904, 272]] },
];

export const ROUTES = Object.freeze(ROUTE_SKETCH.map((r, i) => {
  const pts = soften([START, ...r.via, PORT]);
  const lenPx = polyLength(pts);
  const km = Math.round(lenPx / PX_PER_KM);
  return Object.freeze({ id: r.id, row: i, pts, lenPx, km, minutes: Math.round((km / SPEED_KMH) * 60) });
}));
export const CHOSEN = ROUTES.reduce((a, b) => (b.lenPx < a.lenPx ? b : a));

// ---------------------------------------------------------------- cues (seconds)

export const CUES = Object.freeze({
  fadeIn: [0, 0.35],
  emerge: [0.45, 0.95],
  cursorClick1: 2.05,
  wipe: [2.3, 2.85],
  typed: [2.95, 3.15, 3.35],
  enter: 3.6,
  results: 3.62,
  timelapse: [4.0, 4.9],
  rack: [3.95, 4.95],
  select: 4.86,
  whip: [5.0, 5.36],
  route: [5.42, 5.95],
  badge: [5.9, 6.08],
  spot: [6.28, 6.95],
  cursorClick2: 7.0,
  stomp: 8.125,
  dark: [8.125, 8.9],
  sail: [8.6, 10],
  sleep: 9.375,
  dim: [9.55, 10],
});

export const CHAPTERS = Object.freeze([
  { no: 'chap1No', name: 'chap1', t0: CUT, t1: 4.98 },
  { no: 'chap2No', name: 'chap2', t0: 5.0, t1: 7.47 },
  { no: 'chap3No', name: 'chap3', t0: 7.5, t1: 10.2 },
]);
export const CAPTIONS = Object.freeze([
  { key: 'cap1', t0: 3.0, t1: 4.9 },
  { key: 'cap2', t0: 5.45, t1: 7.4 },
  { key: 'cap3', t0: 8.45, t1: 9.85 },
]);

// Minutes on the badge while the boat sails: remaining distance over speed, so the figure is measured, not typed.
export const ETA_START = CHOSEN.minutes;
const SAIL_REACH = 0.22; // share of the route covered by the end of the film
export const ETA_END = Math.round((CHOSEN.km * (1 - SAIL_REACH) / SPEED_KMH) * 60);

// Every string the film puts on screen, with the face it is set in. Faces map to the repo font subsets only.
export const LETTERING = Object.freeze({
  menuApp: { face: 'brush', text: '北冥' },
  menu1: { face: 'ui', text: '导航' },
  menu2: { face: 'ui', text: '航距' },
  menu3: { face: 'ui', text: '提醒' },
  menu4: { face: 'ui', text: '回航' },
  clock: { face: 'fig', text: '9:41' },
  appTitle: { face: 'ui', text: '远洋导航' },
  searchHint: { face: 'uiLight', text: '导航…' },
  query: { face: 'ui', text: '吴淞口' },
  sideHeader: { face: 'ui', text: '航距' },
  statusRead: { face: 'uiLight', text: '识别中…' },
  statusDone: { face: 'uiLight', text: '已识别' },
  statusRemind: { face: 'uiLight', text: '已提醒' },
  heading: { face: 'brush', text: '北冥' },
  headingSub: { face: 'uiLight', text: '远洋导航' },
  port: { face: 'ui', text: '吴淞口' },
  scale: { face: 'figLight', text: '5km' },
  depth1: { face: 'figLight', text: '12' },
  depth2: { face: 'figLight', text: '20' },
  depth3: { face: 'figLight', text: '35' },
  ...Object.fromEntries(ROUTES.flatMap((r, i) => [
    [`row${i}Km`, { face: 'fig', text: `${r.km}km` }],
    [`row${i}Eta`, { face: 'uiLight', text: `还有${r.minutes}分钟` }],
    [`row${i}No`, { face: 'fig', text: String(i + 1) }],
  ])),
  ...Object.fromEntries(Array.from({ length: ETA_START - ETA_END + 1 }, (_, k) => ETA_START - k)
    .map((m) => [`eta${m}`, { face: 'ui', text: `还有${m}分钟` }])),
  remindOff: { face: 'ui', text: '提醒' },
  remindOn: { face: 'ui', text: '已提醒' },
  chap1No: { face: 'fig', text: '01' },
  chap1: { face: 'ui', text: '导航' },
  chap2No: { face: 'fig', text: '02' },
  chap2: { face: 'ui', text: '提醒' },
  chap3No: { face: 'fig', text: '03' },
  chap3: { face: 'ui', text: '回航' },
  cap1: { face: 'ui', text: '识别航距 · 吴淞口' },
  cap2: { face: 'ui', text: `提醒 · 还有${ETA_START}分钟` },
  cap3: { face: 'ui', text: '远洋回航' },
  keyLabel: { face: 'ui', text: '导航' },
  tagRate: { face: 'fig', text: '4' },
});

// ---------------------------------------------------------------- easing and spans

const span = (t, [a, b]) => clamp((t - a) / (b - a), 0, 1);
const glide = (x) => smootherstep(0, 1, x);
const whipEase = (x) => (x < 0.5 ? 0.5 * (2 * x) ** 4 : 1 - 0.5 * (2 - 2 * x) ** 4);
const window01 = (t, a, b, fade = 0.15) => Math.min(smoothstep(a, a + fade, t), 1 - smoothstep(b - fade, b, t));

// ---------------------------------------------------------------- camera: one take inside the screen, zoom >= 1

const CAM_MOVES = Object.freeze([
  { t0: 0.25, t1: 2.35, to: [770, 318, 1.22], ease: glide },
  { t0: CUT, t1: CUT, to: [640, 190, 1.82] },
  { t0: 2.95, t1: 3.5, to: [600, 190, 1.86], ease: glide },
  { t0: 3.6, t1: 4.2, to: [372, 250, 1.72], ease: glide },
  { t0: CUES.whip[0], t1: CUES.whip[1], to: [822, 400, 1.72], ease: whipEase },
  { t0: 5.82, t1: 6.38, to: [1013, 300, 2.4], ease: glide },
  { t0: 7.45, t1: 8.35, to: [640, 360, 1.0], ease: glide },
  { t0: 9.2, t1: 10.0, to: [690, 372, 1.05], ease: glide }, // the whole desktop holds through the poster beat, then a last settle in
]);

/** Keep the view inside the monitor: zoom never below 1, centre clamped so no edge shows past the screen. */
export function clampView(x, y, z) {
  const zz = Math.max(1, z);
  const hw = SCREEN[0] / 2 / zz, hh = SCREEN[1] / 2 / zz;
  return { x: clamp(x, hw, SCREEN[0] - hw), y: clamp(y, hh, SCREEN[1] - hh), z: zz };
}

/** Raw camera path (before the clamp): moves overlap, each starts from the value the previous one has reached. */
export function cameraPath(t) {
  let x = SCREEN[0] / 2, y = SCREEN[1] / 2, lz = 0;
  for (const m of CAM_MOVES) {
    if (t < m.t0) break;
    const k = m.t1 > m.t0 ? m.ease(clamp((t - m.t0) / (m.t1 - m.t0), 0, 1)) : 1;
    x = lerp(x, m.to[0], k);
    y = lerp(y, m.to[1], k);
    lz = lerp(lz, Math.log(m.to[2]), k);
  }
  // trackpad-hand drift, under a pixel
  return { x: x + Math.sin(t * 0.9) * 0.8, y: y + Math.cos(t * 0.67 + 1) * 0.6, z: Math.exp(lz) };
}

export function cameraAt(t) {
  const c = cameraPath(t);
  const v = clampView(c.x, c.y, c.z);
  return { ...v, view: box(v.x - SCREEN[0] / 2 / v.z, v.y - SCREEN[1] / 2 / v.z, v.x + SCREEN[0] / 2 / v.z, v.y + SCREEN[1] / 2 / v.z) };
}

/** Motion blur from the camera's screen speed: zero on pushes and drifts, a directional smear only on whips. */
export function smearAt(t, fps = NATIVE_FPS, strength = 1) {
  const dt = 1 / fps;
  const t0 = Math.max(0, t - dt);
  if (t0 < CUT && t >= CUT) return { dx: 0, dy: 0, len: 0 };
  const a = cameraAt(t0), b = cameraAt(t);
  const vx = (b.x - a.x) * b.z, vy = (b.y - a.y) * b.z;
  const speed = Math.hypot(vx, vy) / dt;
  if (speed <= SMEAR_ON || strength <= 0) return { dx: 0, dy: 0, len: 0 };
  const len = Math.min(56, ((speed - SMEAR_ON) * dt) * 0.5) * strength;
  const n = Math.hypot(vx, vy);
  return { dx: vx / n, dy: vy / n, len };
}

// ---------------------------------------------------------------- the boat marker and the live element layout

export function boatQ(t) {
  return SAIL_REACH * easeInOutCubic(span(t, CUES.sail));
}

export function boatChip(t) {
  const [x, y] = alongPoly(CHOSEN.pts, boatQ(t));
  return box(x - 26, y - 40, x + 26, y - 14, { r: 9, tipX: x, tipY: y });
}

/** The UI elements present at time t, with their live rects (rows slide in, the boat marker sails). */
export function elementsAt(t) {
  const els = { search: UI.search, toggle: UI.toggle };
  if (t < CUES.results) {
    els.icon = UI.icon;
    els.heading = UI.heading;
  } else {
    ROW_RECTS.forEach((r, i) => {
      const k = easeOutCubic(clamp((t - (CUES.results + i * 0.08)) / 0.25, 0, 1));
      if (t >= CUES.results + i * 0.08) els[`row${i}`] = box(r.x0, r.y0 + (1 - k) * 12, r.x1, r.y1 + (1 - k) * 12, { r: r.r, k });
    });
    els.boat = boatChip(t);
  }
  if (t >= CUES.badge[0]) {
    els.badge = UI.badge;
    els.remind = UI.remind;
  }
  return els;
}

// ---------------------------------------------------------------- the Kun: script of segments over elements

export const KUN_COLS = 16;
export const KUN_ROWS = 9;

const KUN_SCRIPT = Object.freeze([
  { k: 'hide', t0: 0, t1: CUES.emerge[0] },
  { k: 'emerge', t0: CUES.emerge[0], t1: CUES.emerge[1], on: 'icon', u: 0.5 },
  { k: 'stand', t0: 0.95, t1: 1.03, on: 'icon', u: 0.5, eyes: 'r' },
  { k: 'jump', t0: 1.03, t1: 1.25, from: ['icon', 0.5], to: ['heading', 0.6], h: 34 },
  { k: 'stand', t0: 1.25, t1: 1.55, on: 'heading', u: 0.6, eyes: 'n' },
  { k: 'stand', t0: 1.55, t1: 1.95, on: 'heading', u: 0.6, eyes: 'r' },
  { k: 'stand', t0: 1.95, t1: CUES.cursorClick1, on: 'heading', u: 0.6, eyes: 'u', flip: true },
  { k: 'stand', t0: CUES.cursorClick1, t1: CUT, on: 'heading', u: 0.6, eyes: 'wide', flip: true, bang: true },
  { k: 'stand', t0: CUT, t1: 2.95, on: 'search', u: 0.08, eyes: 'd', flip: false },
  { k: 'walk', t0: 2.95, t1: 3.45, on: 'search', u0: 0.08, u1: 0.2, eyes: 'd' },
  { k: 'stand', t0: 3.45, t1: CUES.enter, on: 'search', u: 0.2, eyes: 'd' },
  { k: 'stand', t0: CUES.enter, t1: 3.8, on: 'search', u: 0.2, eyes: 'happy' },
  { k: 'jump', t0: 3.8, t1: 4.05, from: ['search', 0.2], to: ['row0', 0.15], h: 8 },
  { k: 'walk', t0: 4.05, t1: 4.28, on: 'row0', u0: 0.15, u1: 0.82, eyes: 'd', read: 0 },
  { k: 'jump', t0: 4.28, t1: 4.42, from: ['row0', 0.82], to: ['row1', 0.15], h: 22 },
  { k: 'walk', t0: 4.42, t1: 4.6, on: 'row1', u0: 0.15, u1: 0.82, eyes: 'd', read: 1 },
  { k: 'jump', t0: 4.6, t1: 4.74, from: ['row1', 0.82], to: ['row2', 0.15], h: 22 },
  { k: 'walk', t0: 4.74, t1: CUES.select, on: 'row2', u0: 0.15, u1: 0.55, eyes: 'd', read: 2 },
  { k: 'stand', t0: CUES.select, t1: 5.0, on: 'row2', u: 0.55, eyes: 'happy', spout: CUES.select },
  { k: 'jump', t0: 5.0, t1: 5.4, from: ['row2', 0.55], to: ['boat', 0.5], h: 70 },
  { k: 'stand', t0: 5.4, t1: 6.02, on: 'boat', u: 0.5, eyes: 'r' },
  { k: 'jump', t0: 6.02, t1: 6.25, from: ['boat', 0.5], to: ['badge', 0.75], h: 40 },
  { k: 'stand', t0: 6.25, t1: 6.6, on: 'badge', u: 0.75, eyes: 'd' },
  { k: 'stand', t0: 6.6, t1: CUES.cursorClick2, on: 'badge', u: 0.75, eyes: 'r' },
  { k: 'stand', t0: CUES.cursorClick2, t1: 7.7, on: 'badge', u: 0.75, eyes: 'happy', spout: CUES.cursorClick2 },
  { k: 'jump', t0: 7.7, t1: CUES.stomp, from: ['badge', 0.75], to: ['toggle', 0.5], h: 24 },
  { k: 'stand', t0: CUES.stomp, t1: 8.3, on: 'toggle', u: 0.5, eyes: 'shut' },
  { k: 'stand', t0: 8.3, t1: 8.45, on: 'toggle', u: 0.5, eyes: 'd', flip: true },
  { k: 'jump', t0: 8.45, t1: 8.75, from: ['toggle', 0.5], to: ['boat', 0.5], h: 20 },
  { k: 'ride', t0: 8.75, t1: 8.95, on: 'boat', u: 0.5, eyes: 'n', flip: true },
  { k: 'ride', t0: 8.95, t1: CUES.sleep, on: 'boat', u: 0.5, eyes: 'n', flip: false },
  { k: 'ride', t0: CUES.sleep, t1: 10.5, on: 'boat', u: 0.5, eyes: 'shut', sleep: true },
]);
export const JUMPS = Object.freeze(KUN_SCRIPT.filter((s) => s.k === 'jump'));
const BLINKS = Object.freeze([1.42, 3.05, 5.62, 6.48, 8.98, 9.22]);

function segmentAt(t) {
  let last = KUN_SCRIPT[0];
  for (const s of KUN_SCRIPT) {
    if (t >= s.t0 && t < s.t1) return s;
    if (t >= s.t0) last = s;
  }
  return last;
}

function anchor(els, key, u) {
  const e = els[key];
  return e ? { x: lerp(e.x0, e.x1, u), y: e.y0 } : null;
}

const snapTo = (v, step) => Math.round(v / step) * step;

/**
 * Depth c of the bump in y = lerp(ay, by, k) - 4c k(1-k) so the highest point sits exactly h above the higher end.
 * From min_k y = ay - (4c - D)^2 / (16c) = apex, with D = by - ay; the larger root keeps the apex inside the jump.
 */
export function arcDepth(ay, by, h) {
  const D = by - ay;
  const H = ay - (Math.min(ay, by) - h);
  const b = 8 * D + 16 * H;
  return (b + Math.sqrt(Math.max(0, b * b - 64 * D * D))) / 32;
}

function kunAt(t, p, els) {
  const s = segmentAt(t);
  const cell = p.spritePx;
  const half = cell / 2;
  const out = { shown: s.k !== 'hide', mode: s.k, on: s.on ?? null, x: 0, y: 0, cell, scale: 1, flip: false, sq: 0, eyes: s.eyes ?? 'n', tail: 'rest', spout: 0, sleep: !!s.sleep, bang: !!s.bang };
  if (!out.shown) return out;
  // facing: the last horizontal travel decides, unless the segment turns the Kun on purpose
  let flip = false;
  for (const j of KUN_SCRIPT) {
    if (j.t0 > t) break;
    if (j.k === 'jump') {
      const a = anchor(elementsAt(j.t0), ...j.from), b = anchor(elementsAt(j.t1), ...j.to);
      if (a && b && Math.abs(b.x - a.x) > 2) flip = b.x < a.x;
      if (j.flip !== undefined) flip = j.flip;
    } else if (j.flip !== undefined) flip = j.flip;
    else if (j.k === 'walk') flip = j.u1 < j.u0;
  }
  out.flip = flip;

  if (s.k === 'emerge') {
    const k = span(t, [s.t0, s.t1]);
    const rise = easeOutCubic(k);
    const top = anchor(els, s.on, s.u);
    out.on = null;
    out.scale = lerp(0.5, 1, smoothstep(0, 0.7, k));
    out.x = top.x;
    out.y = lerp(UI.icon.y0 + 49.5, top.y, rise) - Math.sin(Math.PI * k) * 6;
    out.eyes = k < 0.6 ? 'shut' : 'wide';
  } else if (s.k === 'stand' || s.k === 'ride') {
    const a = anchor(els, s.on, s.u);
    out.x = snapTo(a.x, half);
    out.y = a.y;
  } else if (s.k === 'walk') {
    const k = span(t, [s.t0, s.t1]);
    const a = anchor(els, s.on, lerp(s.u0, s.u1, k));
    out.x = snapTo(a.x, half);
    out.y = a.y;
    out.tail = Math.floor(t * 10) % 2 ? 'flick' : 'rest';
    out.sq = Math.floor(t * 10) % 2 ? 0.05 : -0.03;
    if (s.read !== undefined) out.read = { row: s.read, q: k };
  } else if (s.k === 'jump') {
    const k = span(t, [s.t0, s.t1]);
    const a = anchor(elementsAt(s.t0), ...s.from), b = anchor(els, ...s.to);
    const c = arcDepth(a.y, b.y, s.h);
    out.on = null;
    out.x = snapTo(lerp(a.x, b.x, k), half);
    out.y = snapTo(lerp(a.y, b.y, k) - 4 * c * k * (1 - k), half);
    out.tail = 'flick';
    out.sq = k < 0.5 ? -0.22 * (1 - 2 * k) : -0.1 * (2 * k - 1);
    out.eyes = k < 0.5 ? 'u' : 'd';
  }
  // anticipation crouch before every take-off, damped squash after every landing
  for (const j of JUMPS) {
    if (t >= j.t0 - 0.12 && t < j.t0) out.sq = Math.max(out.sq, 0.3 * smoothstep(j.t0 - 0.12, j.t0, t));
    if (t >= j.t1 && t < j.t1 + 0.24) {
      const k = (t - j.t1) / 0.24;
      out.sq = 0.32 * (1 - k) * Math.cos(k * 7.5);
    }
  }
  // breathe on the beat while at rest
  if ((s.k === 'stand' || s.k === 'ride') && !JUMPS.some((j) => t >= j.t0 - 0.12 && t < j.t1 + 0.24)) {
    const bp = ((t % BEAT) + BEAT) % BEAT;
    if (bp < 0.14) out.sq += p.breathAmp * Math.sin((bp / 0.14) * Math.PI);
  }
  if (['n', 'r', 'd', 'u'].includes(out.eyes) && BLINKS.some((b) => t >= b && t < b + 0.08)) out.eyes = 'blink';
  if (s.spout !== undefined) out.spout = clamp((t - s.spout) / 0.5, 0, 1);
  return out;
}

// ---------------------------------------------------------------- sprite grid (shared by the film and the filter)

const KUN_BODY = Object.freeze([
  '........bb......',
  '.......bbbb.....',
  '.....bbbbbbbbb..',
  '....bbbbbbbbbbb.',
  '...bbbbbbbbbbbbb',
  '...bbbbbbbbbbbbb',
  '....bbcccccccbbb',
  '.....bbccccccbb.',
  '......ssssssss..',
]);
const KUN_TAIL = Object.freeze({
  rest: [[0, 2], [1, 2], [0, 3], [1, 3], [2, 3], [1, 4], [2, 4], [1, 5], [2, 5], [0, 6], [1, 6], [2, 6], [0, 7], [1, 7]],
  flick: [[0, 1], [1, 1], [0, 2], [1, 2], [2, 2], [1, 3], [2, 3], [1, 4], [2, 4], [1, 5], [2, 5], [1, 6], [2, 6]],
});
const KUN_EYES = Object.freeze({
  n: [[12, 3], [12, 4]],
  l: [[11, 3], [11, 4]],
  r: [[13, 3], [13, 4]],
  u: [[12, 2], [12, 3]],
  d: [[12, 4], [12, 5]],
  wide: [[12, 2], [12, 3], [12, 4], [11, 3]],
  blink: [[12, 4]],
  happy: [[11, 4], [12, 3], [13, 4]],
  shut: [[11, 4], [12, 4], [13, 4]],
});
const KUN_MOUTH = Object.freeze([[14, 6], [15, 5]]);

/** Grid cells of the Kun in one pose: [col, row, kind] with kind b body, s shade, c belly, e eye, w spout. */
export function kunGrid(pose = {}) {
  const cells = new Map();
  const put = (c, r, kind) => cells.set(`${c},${r}`, [c, r, kind]);
  KUN_BODY.forEach((row, r) => [...row].forEach((ch, c) => { if (ch !== '.') put(c, r, ch); }));
  for (const [c, r] of KUN_TAIL[pose.tail ?? 'rest'] ?? KUN_TAIL.rest) put(c, r, 'b');
  for (const [c, r] of KUN_MOUTH) put(c, r, 's');
  for (const [c, r] of KUN_EYES[pose.eyes ?? 'n'] ?? KUN_EYES.n) put(c, r, 'e');
  const sp = pose.spout ?? 0;
  if (sp > 0 && sp < 1) {
    const h = Math.min(4, Math.ceil(sp * 8));
    for (let i = 1; i <= h; i++) put(12, -i, 'w');
    if (sp > 0.35) { put(11, -h, 'w'); put(13, -h, 'w'); }
    if (sp > 0.6) { put(10, -h + 1, 'w'); put(14, -h + 1, 'w'); }
  }
  return [...cells.values()];
}

/**
 * The Kun's cells on the screen's integer pixel grid. Cell size is rounded per frame (it scales with the camera,
 * stays a whole number of pixels), and the feet point is rounded too, so the sprite never anti-aliases.
 */
export function kunCells(kun, cam, size = SCREEN, gridScale = 1) {
  if (!kun?.shown) return [];
  const k = size[0] / SCREEN[0];
  const zz = cam.z * k;
  const fx = Math.round((kun.x - cam.x) * zz + size[0] / 2);
  const fy = Math.round((kun.y - cam.y) * zz + size[1] / 2);
  const base = Math.max(1, Math.round(kun.cell * kun.scale * gridScale * zz));
  const cw = Math.max(1, Math.round(base * (1 + 0.7 * kun.sq)));
  const ch = Math.max(1, Math.round(base * (1 - kun.sq)));
  const left = fx - Math.round((cw * KUN_COLS) / 2);
  const top = fy - ch * KUN_ROWS;
  return kunGrid(kun).map(([c, r, kind]) => ({ x: left + (kun.flip ? KUN_COLS - 1 - c : c) * cw, y: top + r * ch, w: cw, h: ch, kind }));
}

// ---------------------------------------------------------------- cursor (the user)

const CURSOR_KEYS = Object.freeze([
  { t: 1.22, at: [1296, 700] },
  { t: 1.98, at: [612, 77], arc: 60 },
  { t: 6.4, at: [1300, 440], jump: true },
  { t: 6.95, at: [1161, 280], arc: 30 },
]);
const CURSOR_SHOWS = Object.freeze([[1.22, 2.42], [6.4, 7.55]]);
export const CLICKS = Object.freeze([CUES.cursorClick1, CUES.cursorClick2]);

export function cursorAt(t) {
  let op = 0;
  for (const [a, b] of CURSOR_SHOWS) op = Math.max(op, Math.min(smoothstep(a, a + 0.12, t), 1 - smoothstep(b - 0.12, b, t)));
  let x = CURSOR_KEYS[0].at[0], y = CURSOR_KEYS[0].at[1];
  for (let i = 1; i < CURSOR_KEYS.length; i++) {
    const prev = CURSOR_KEYS[i - 1], key = CURSOR_KEYS[i];
    if (t < key.t && key.jump) break;
    if (key.jump) { [x, y] = key.at; continue; }
    const k = easeInOutSine(clamp((t - prev.t) / (key.t - prev.t), 0, 1));
    const dx = key.at[0] - prev.at[0], dy = key.at[1] - prev.at[1], L = Math.hypot(dx, dy) || 1;
    const bow = Math.sin(Math.PI * k) * (key.arc ?? 0);
    x = lerp(prev.at[0], key.at[0], k) - (dy / L) * bow;
    y = lerp(prev.at[1], key.at[1], k) + (dx / L) * bow;
    if (t < key.t) break;
  }
  let press = 0, ring = 0;
  for (const c of CLICKS) {
    if (t >= c && t < c + 0.09) press = 1;
    if (t >= c && t < c + 0.45) ring = (t - c) / 0.45;
  }
  return { x, y, op, press, ring };
}

// ---------------------------------------------------------------- props on the Kun's pixel grid

function propsAt(t, kun) {
  const props = [];
  for (const j of JUMPS) {
    if (t >= j.t1 && t < j.t1 + 0.4) {
      const land = anchor(elementsAt(j.t1), ...j.to);
      if (land) props.push({ kind: 'dust', x: land.x, y: land.y, k: (t - j.t1) / 0.4, seed: Math.round(j.t1 * 100) });
    }
  }
  if (t >= 1.25 && t < 1.7) props.push({ kind: 'sparks', x: kun.x, y: kun.y - 30, k: (t - 1.25) / 0.45, n: 4 });
  if (kun.bang) props.push({ kind: 'bang', x: kun.x + (kun.flip ? -40 : 40), y: kun.y - 60, k: span(t, [CUES.cursorClick1, CUT]) });
  if (t >= CUES.select && t < 5.3) props.push({ kind: 'check', x: kun.x + 36, y: kun.y - 64, k: span(t, [CUES.select, 5.3]) });
  if (t >= CUES.stomp && t < CUES.stomp + 0.6) props.push({ kind: 'sparks', x: (UI.toggle.x0 + UI.toggle.x1) / 2, y: UI.toggle.y0 - 20, k: (t - CUES.stomp) / 0.6, n: 6 });
  if (kun.sleep) {
    for (let i = 0; i < 3; i++) {
      const k = ((t - CUES.sleep) / 1.1 + i / 3) % 1;
      if (t - CUES.sleep >= (i * 1.1) / 3) props.push({ kind: 'zee', x: kun.x + 30 + k * 26, y: kun.y - 56 - k * 46, k });
    }
  }
  return props;
}

// ---------------------------------------------------------------- the pixel wipe that hides the cut

export const WIPE_COLS = 32;
export const WIPE_ROWS = 18;

/** Coverage (0..1) of one wipe block at wipe progress p: blocks grow in a diagonal sweep, hold, then shrink away. */
export function wipeCell(p, c, r) {
  const d = 0.62 * (c / (WIPE_COLS - 1)) + 0.24 * ((WIPE_ROWS - 1 - r) / (WIPE_ROWS - 1)) + 0.14 * ((((c * 7 + r * 13) % 11) / 10));
  const delay = d * 0.36;
  const grow = clamp((p - delay) / 0.08, 0, 1);
  const shrink = clamp((p - 0.5 - delay) / 0.08, 0, 1);
  return grow * (1 - shrink);
}

// ---------------------------------------------------------------- evaluate

/** Pure data evaluation of the whole recording at frame f (time = f / fps). */
export function evaluate(ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const t = clamp((frame + sub) / fps, 0, DURATION_SEC);
  const u = t / DURATION_SEC;

  const cam = cameraAt(t);
  const els = elementsAt(t);
  const kun = kunAt(t, p, els);
  const typed = CUES.typed.filter((x) => t >= x).length;
  const resultsK = span(t, [CUES.results, CUES.results + 0.3]);
  const reading = kun.mode === 'walk' && kun.read ? kun.read : null;
  const rowsRead = [0, 1, 2].map((i) => {
    const w = KUN_SCRIPT.find((s) => s.k === 'walk' && s.read === i);
    return span(t, [w.t0, w.t1]);
  });
  const darkK = t < CUES.dark[0] ? 0 : easeOutCubic(span(t, CUES.dark));
  const minutes = Math.round((CHOSEN.km * (1 - boatQ(t)) / SPEED_KMH) * 60);
  const chapter = CHAPTERS.find((c) => t >= c.t0 && t < c.t1) ?? null;
  const caption = CAPTIONS.find((c) => t >= c.t0 && t < c.t1) ?? null;
  const act = t < CUT ? 1 : t < CUES.whip[0] ? 2 : t < 7.5 ? 3 : 4;

  const state = {
    meta: buildStyleCardMeta(card, { styleId: STYLE_ID, fps }),
    frame,
    t,
    u,
    act,
    actName: ['title', 'search', 'remind', 'night'][act - 1],
    params: p,
    beat: Math.floor(t / BEAT),
    cam,
    smear: smearAt(t, fps, p.whipBlur),
    rack: window01(t, CUES.rack[0], CUES.rack[1], 0.15),
    els,
    ui: {
      emptyState: 1 - resultsK,
      iconFilled: t < CUES.emerge[0],
      focused: t >= CUES.cursorClick1,
      typed,
      caretOn: t >= CUES.cursorClick1 && t < CUES.results && Math.floor((t - CUES.cursorClick1) / 0.5) % 2 === 0,
      results: resultsK,
      rowsRead,
      readingRow: reading ? reading.row : -1,
      selected: t >= CUES.select ? CHOSEN.row : -1,
      routeDraw: easeInOutCubic(span(t, CUES.route)),
      badge: t >= CUES.badge[0] ? easeOutCubic(span(t, CUES.badge)) : 0,
      minutes,
      etaKey: `eta${clamp(minutes, ETA_END, ETA_START)}`,
      remindOn: t >= CUES.cursorClick2,
      remindPress: t >= CUES.cursorClick2 && t < CUES.cursorClick2 + 0.12 ? 1 : 0,
      togglePress: t >= CUES.stomp && t < CUES.stomp + 0.14 ? 1 : 0,
      night: t >= CUES.stomp,
      status: t < CUES.results ? null : t < CUES.select ? 'statusRead' : t < CUES.cursorClick2 ? 'statusDone' : 'statusRemind',
    },
    theme: { dark: darkK, center: [(UI.toggle.x0 + UI.toggle.x1) / 2, (UI.toggle.y0 + UI.toggle.y1) / 2], radius: darkK * 1460 },
    kun,
    props: propsAt(t, kun),
    cursor: cursorAt(t),
    hud: {
      chapter: chapter ? { no: chapter.no, name: chapter.name, op: window01(t, chapter.t0, chapter.t1, 0.18) } : null,
      caption: caption ? { key: caption.key, op: window01(t, caption.t0, caption.t1, 0.2) } : null,
      keys: t >= 3.5 && t < 4.3 ? { key: 'keyLabel', op: window01(t, 3.5, 4.3, 0.12), down: t >= CUES.enter && t < CUES.enter + 0.12 } : null,
      tag: t >= CUES.timelapse[0] && t < CUES.timelapse[1] ? { op: window01(t, CUES.timelapse[0], CUES.timelapse[1], 0.1), blink: Math.floor(t / 0.25) % 2 === 0 } : null,
      spot: t >= CUES.spot[0] && t < CUES.spot[1] ? { op: window01(t, CUES.spot[0], CUES.spot[1], 0.18), rect: box(UI.badge.x0, UI.badge.y0, UI.remind.x1, UI.remind.y1) } : null,
      wipe: t >= CUES.wipe[0] && t < CUES.wipe[1] ? { p: span(t, CUES.wipe), no: 'chap1No', name: 'chap1' } : null,
      fade: 1 - smoothstep(CUES.fadeIn[0], CUES.fadeIn[1], t),
      dim: smoothstep(CUES.dim[0], CUES.dim[1], t) * 0.32,
    },
  };
  return { styleState: state };
}
