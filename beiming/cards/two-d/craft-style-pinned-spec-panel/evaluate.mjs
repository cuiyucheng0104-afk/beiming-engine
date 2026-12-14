// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 briefing-board 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/briefing-board/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/pinned-spec-panel data side: one enamel briefing board, 24 fps, 10 s, one continuous camera.
// Story "回航": a fishing boat must be back through the harbour mouth before the 06:00 cutoff. Three
// routes are inked on the chart, the one the Kun lies across is erased to a ghost, the other two are
// unrolled onto one scale under the chart and judged against the reach line; the pull-back shows the wall.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutSine } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const STYLE_ID = 'bm/pinned-spec-panel';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const SCREEN = Object.freeze([1280, 720]);

// Board space: 16:9 so the closing pull-back fills the frame; frame and tray sit outside it.
export const BOARD = Object.freeze({ w: 3200, h: 1800, rim: 34, trayTop: 1834, trayBottom: 1902 });
export const REVEAL_ZONE_X = 2150; // prints, cards, notes, verdict and end card live right of this line
export const PX_PER_KM = 42; // one scale for the chart and the bench below it
export const REACH_KM = 26; // 52 minutes left at 30 km per hour
export const HOME = Object.freeze([330, 560]);
export const MOUTH = Object.freeze([1250, 362]);
export const LIMIT_X = HOME[0] + REACH_KM * PX_PER_KM;
export const BENCH = Object.freeze({ rowY: [1060, 1340], rulerY: 1630, projTop: 640, projBottom: 1700 });

// Centripetal-free uniform Catmull-Rom through hand-placed chart points, sampled densely enough to measure.
function splineThrough(ctrl, per = 16) {
  const at = (i) => ctrl[Math.max(0, Math.min(ctrl.length - 1, i))];
  const out = [];
  for (let i = 0; i < ctrl.length - 1; i++) {
    const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2);
    for (let s = 0; s < per; s++) {
      const u = s / per, u2 = u * u, u3 = u2 * u;
      const coord = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * u
        + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u2 + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * u3);
      out.push([coord(0), coord(1)]);
    }
  }
  out.push([...ctrl[ctrl.length - 1]]);
  return out;
}

export function pathLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** Point and heading at fraction q of a polyline's length. */
export function pointAlong(pts, q) {
  const target = clamp(q, 0, 1) * pathLength(pts);
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const seg = Math.hypot(x1 - x0, y1 - y0);
    if (run + seg >= target || i === pts.length - 1) {
      const k = seg > 0 ? clamp((target - run) / seg, 0, 1) : 0;
      return { x: x0 + (x1 - x0) * k, y: y0 + (y1 - y0) * k, angle: Math.atan2(y1 - y0, x1 - x0) };
    }
    run += seg;
  }
  return { x: pts[0][0], y: pts[0][1], angle: 0 };
}

const ROUTE_SKETCH = [
  { id: 'outer', num: 1, ctrl: [[330, 560], [540, 680], [860, 730], [1180, 690], [1380, 560], [1250, 362]] },
  { id: 'north', num: 2, ctrl: [[330, 560], [500, 455], [680, 382], [880, 348], [1060, 342], [1180, 352], [1250, 362]] },
  { id: 'direct', num: 3, ctrl: [[330, 560], [790, 462], [1250, 362]] },
];

export const ROUTES = Object.freeze(ROUTE_SKETCH.map((r) => {
  const pts = splineThrough(r.ctrl);
  const lenPx = pathLength(pts);
  return Object.freeze({ id: r.id, num: r.num, pts, lenPx, km: Math.round(lenPx / PX_PER_KM), withinReach: lenPx <= REACH_KM * PX_PER_KM });
}));
const ROUTE = Object.fromEntries(ROUTES.map((r) => [r.id, r]));

// Bench rows: the outer route is judged first, then the northern one. The direct route never reaches the bench.
export const ROWS = Object.freeze([
  Object.freeze({ route: 'outer', y: BENCH.rowY[0], x0: HOME[0], x1: HOME[0] + ROUTE.outer.lenPx }),
  Object.freeze({ route: 'north', y: BENCH.rowY[1], x0: HOME[0], x1: HOME[0] + ROUTE.north.lenPx }),
]);

export const STAMP_AT = Object.freeze([(LIMIT_X + ROWS[0].x1) / 2, ROWS[0].y - 125]);
export const KUN = Object.freeze({ x: 770, y: 470, angle: -0.25, w: 330, h: 124 });
export const BOAT = Object.freeze({ w: 150, h: 58 });
export const BOAT_SIDE = Object.freeze({ length: 320 }); // side-view print riding each bench row

// Every string the film puts on screen, with the face it is set in. Faces map to the repo font subsets only.
export const LETTERING = Object.freeze({
  reach: { face: 'marker', text: `${REACH_KM}km` },
  rule: { face: 'marker', text: '截止06:00' },
  limit: { face: 'marker', text: '截止' },
  row1: { face: 'marker', text: `${ROUTE.outer.km}km` },
  row2: { face: 'marker', text: `${ROUTE.north.km}km` },
  verdict: { face: 'marker', text: '能回航' },
  clock: { face: 'marker', text: '06:00' },
  stamp: { face: 'heavy', text: '未能' },
  cardTitle: { face: 'print', text: '导航' },
  card1: { face: 'figures', text: `${ROUTE.outer.km}km` },
  card2: { face: 'figures', text: `${ROUTE.north.km}km` },
  card3: { face: 'figures', text: `${ROUTE.direct.km}km` },
  note1: { face: 'printLight', text: `还有${(REACH_KM / 30) * 60}分钟` },
  note1b: { face: 'figures', text: `${REACH_KM}km` },
  note2: { face: 'figures', text: `${ROUTE.north.km}km` },
  note2b: { face: 'figures', text: `${REACH_KM}km` },
  endTitle: { face: 'brush', text: '北冥' },
  endSub: { face: 'print', text: '回航' },
  endLine: { face: 'printLight', text: '远洋·导航' },
  n1: { face: 'figures', text: '1' },
  n2: { face: 'figures', text: '2' },
  n3: { face: 'figures', text: '3' },
  ...Object.fromEntries([0, 5, 10, 15, 20, 25, 30, 35].map((k) => [`ruler${k}`, { face: 'figures', text: String(k) }])),
});

// Seconds. One continuous camera; every mark lands, draws or swings within one or two beats of the last.
export const CUES = Object.freeze({
  reachLine: [0.12, 0.36],
  reachLabel: [0.5, 1.0],
  reachArc: [0.95, 1.45],
  rule: [1.2, 1.75],
  ruleUnderline: [1.78, 1.95],
  direct: [1.5, 1.86],
  kunLand: 2.0,
  kunMagnets: [2.14, 2.27],
  erase: [2.34, 2.8],
  outer: [2.55, 3.05],
  north: [2.72, 3.12],
  routeNums: [3.0, 3.24],
  projection: [3.0, 3.45],
  rulerLand: 3.42,
  rulerMagnets: [3.56, 3.66],
  limitLabel: [3.5, 3.72],
  tag1: 3.6,
  row1Line: [3.78, 4.38],
  row1Label: [4.38, 4.7],
  row1Overrun: [4.56, 4.78],
  stamp: 4.95,
  tag2: 5.3,
  row2Line: [5.45, 5.92],
  row2Label: [5.92, 6.22],
  circle: [6.42, 6.82],
  leader: [6.9, 7.5],
  pullBack: [7.15, 8.4],
  verdict: [7.7, 8.5],
  boatSail: [8.55, 9.9],
  cloud: [8.1, 10.0],
});

// Camera: centre (board px), zoom (screen px per board px), roll (rad). Moves add their deltas, so they overlap.
const CAM_START = Object.freeze({ x: 450, y: 560, z: 1.9, r: -0.045 });
const CAM_MOVES = Object.freeze([
  { t0: 0.12, t1: 0.62, x: 1060, y: 530, z: 1.2, r: 0, a: 1.8, b: 2.6 }, // whip with the snapping line
  { t0: 0.55, t1: 1.25, x: 930, y: 520, z: 1.24, r: 0.006, a: 2, b: 3 }, // settle back from the overshoot
  { t0: 1.12, t1: 2.05, x: 1010, y: 425, z: 1.0, r: 0, a: 2, b: 3 }, // up to the harbour mouth and the rule
  { t0: 2.3, t1: 3.05, x: 830, y: 480, z: 0.95, r: 0, a: 2, b: 3 }, // wider, all three routes
  { t0: 3.0, t1: 3.85, x: 1010, y: 1060, z: 0.86, r: 0, a: 2.2, b: 3 }, // tilt down the projection lines
  { t0: 3.9, t1: 4.5, x: 1105, y: 1190, z: 0.765, r: 0, a: 2, b: 3 }, // ride out with the line, then judge
  { t0: 4.6, t1: 7.1, x: 1095, y: 1215, z: 0.78, r: 0, a: 1.5, b: 1.5 }, // slow push through both judgements
  { t0: 7.15, t1: 8.4, x: 1600, y: 930, z: 0.362, r: 0, a: 2, b: 3.6 }, // the only pull-back, to the whole wall
  { t0: 8.45, t1: 10.0, x: 1600, y: 928, z: 0.368, r: 0, a: 1.5, b: 1.5 }, // slow push that keeps the wall whole
]);
const IMPACTS = Object.freeze([
  { t: 2.0, amp: 4.5 },
  { t: 3.42, amp: 2.5 },
  { t: 4.95, amp: 8 },
]);

const normCache = new Map();
function powerArea(u, a, b) {
  const n = 48;
  const f = (x) => (x ** a) * ((1 - x) ** b);
  const h = u / n;
  let s = f(0) + f(u);
  for (let i = 1; i < n; i++) s += f(i * h) * (i % 2 ? 4 : 2);
  return (s * h) / 3;
}
/** Eased move whose velocity is proportional to u^a (1-u)^b: speed and acceleration never jump. */
export function velocityEase(u, a, b) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const key = `${a}/${b}`;
  if (!normCache.has(key)) normCache.set(key, powerArea(1, a, b));
  return powerArea(u, a, b) / normCache.get(key);
}

/** Camera path before hand-held breath and impacts. */
export function cameraPath(t) {
  let x = CAM_START.x, y = CAM_START.y, lz = Math.log(CAM_START.z), r = CAM_START.r;
  let px = x, py = y, plz = lz, pr = r;
  for (const m of CAM_MOVES) {
    const e = velocityEase(clamp((t - m.t0) / (m.t1 - m.t0)), m.a, m.b);
    const mlz = Math.log(m.z);
    x += (m.x - px) * e;
    y += (m.y - py) * e;
    lz += (mlz - plz) * e;
    r += (m.r - pr) * e;
    px = m.x; py = m.y; plz = mlz; pr = m.r;
  }
  return { x, y, zoom: Math.exp(lz), roll: r };
}

/** Screen-space breath (at most 3 px) plus damped jolts after landings and the stamp. */
export function cameraOffset(t) {
  let ox = 1.6 * Math.sin(1.45 * t + 0.4) + 0.9 * Math.sin(3.8 * t + 2.1);
  let oy = 1.3 * Math.sin(1.95 * t + 1.1) + 0.7 * Math.sin(4.6 * t + 0.3);
  let roll = 0;
  for (const hit of IMPACTS) {
    const tau = t - hit.t;
    if (tau < 0 || tau > 0.7) continue;
    const env = hit.amp * Math.exp(-9 * tau);
    ox += env * Math.sin(69 * tau);
    oy += env * 0.6 * Math.cos(57 * tau);
    roll += env * 0.0008 * Math.sin(48 * tau);
  }
  return { ox, oy, roll };
}

/** Full camera at time t, with the board rectangle it shows (at board height 0). */
export function cameraAt(t, size = SCREEN) {
  const base = cameraPath(t);
  const off = cameraOffset(t);
  const cam = { x: base.x, y: base.y, zoom: base.zoom, roll: base.roll + off.roll, ox: off.ox, oy: off.oy };
  return { ...cam, view: viewRect(cam, size) };
}

/** Board-space bounding box of the screen for a camera (roll included). */
export function viewRect(cam, [w, h] = SCREEN) {
  const c = Math.cos(cam.roll), s = Math.sin(cam.roll);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [sx, sy] of [[0, 0], [w, 0], [0, h], [w, h]]) {
    const dx = (sx - w / 2 - cam.ox) / cam.zoom, dy = (sy - h / 2 - cam.oy) / cam.zoom;
    const bx = cam.x + c * dx + s * dy, by = cam.y - s * dx + c * dy;
    x0 = Math.min(x0, bx); x1 = Math.max(x1, bx); y0 = Math.min(y0, by); y1 = Math.max(y1, by);
  }
  return { x0, y0, x1, y1 };
}

const span = (t, [a, b]) => clamp((t - a) / (b - a));
const hand = (t, cue) => easeInOutSine(span(t, cue));

/** A thing lowered from the camera side: height above the board, then a damped bounce. */
export function landing(t, tHit, { fall = 0.26, height = 260, bounce = 9 } = {}) {
  if (t < tHit - fall) return { shown: false, z: height, alpha: 0, settle: 0 };
  if (t < tHit) {
    const u = (t - (tHit - fall)) / fall;
    return { shown: true, z: height * (1 - u * u), alpha: clamp(u / 0.25), settle: 0 };
  }
  const tau = t - tHit;
  return { shown: true, z: bounce * Math.exp(-7 * tau) * Math.abs(Math.sin(tau * 15)), alpha: 1, settle: clamp(tau / 0.5) };
}

/** Hanging tag: lands, then swings about its magnet and settles. */
function tagState(t, tHit) {
  const l = landing(t, tHit, { fall: 0.18, height: 140, bounce: 5 });
  const tau = Math.max(0, t - tHit);
  return { ...l, swing: l.shown ? 0.42 * Math.exp(-4 * tau) * Math.cos(10 * tau + 0.3) : 0 };
}

function magnetsAt(t, times) {
  return times.map((tm) => landing(t, tm, { fall: 0.08, height: 60, bounce: 3 }));
}

/** The rubber stamp: block comes down from the lens, presses, lifts away; the impression stays. */
function stampState(t, tHit) {
  const down = 0.2, up = 0.24;
  if (t < tHit - down) return { block: false, blockZ: 0, blockAlpha: 0, inked: false, press: 0 };
  if (t < tHit) {
    const u = (t - (tHit - down)) / down;
    return { block: true, blockZ: 320 * (1 - u * u), blockAlpha: clamp(u / 0.3), inked: false, press: 0 };
  }
  const tau = t - tHit;
  const lift = clamp((tau - 0.04) / up);
  return { block: lift < 1, blockZ: 360 * lift * lift, blockAlpha: 1 - lift, inked: true, press: clamp(tau / 0.12) };
}

/** The boat print on a bench row: lowered at the start, then pushed along by the line's tip until the reach runs out. */
function rowBoat(t, i, tLand, lineQ) {
  const row = ROWS[i];
  const tip = row.x0 + lineQ * (row.x1 - row.x0);
  const first = row.x0 + BOAT_SIDE.length;
  return { ...landing(t, tLand, { fall: 0.22, height: 200, bounce: 6 }), bowX: Math.max(first, Math.min(tip, LIMIT_X)) };
}

/** Pure data evaluation of the whole board at frame f (time = f / fps). */
export function evaluate(ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const t = clamp((frame + sub) / fps, 0, DURATION_SEC);
  const u = t / DURATION_SEC;

  const cam = cameraAt(t);
  // Shutter open for half a frame: how the board moves on screen while it is open (slide and scale).
  const e = 1 / (4 * fps);
  const before = cameraPath(Math.max(0, t - e)), after = cameraPath(Math.min(DURATION_SEC, t + e));
  const smear = { ratio: after.zoom / before.zoom, shift: [-(after.x - before.x) * cam.zoom, -(after.y - before.y) * cam.zoom] };

  const eraseQ = hand(t, CUES.erase);
  const boatQ = easeInOutSine(span(t, CUES.boatSail));
  const boatAt = boatQ > 0 ? pointAlong(ROUTE.north.pts, boatQ) : { x: HOME[0], y: HOME[1], angle: -0.42 };

  const reveal = velocityEase(span(t, CUES.pullBack), 2, 3.6);
  const act = t < 3.0 ? 1 : t < CUES.pullBack[0] ? 2 : 3;

  const state = {
    meta: buildStyleCardMeta(card, { styleId: STYLE_ID, fps }),
    frame,
    t,
    u,
    act,
    actName: ['chart', 'bench', 'wall'][act - 1],
    params: p,
    cam,
    smear,
    reach: { line: hand(t, CUES.reachLine), label: span(t, CUES.reachLabel), arc: hand(t, CUES.reachArc) },
    rule: { text: span(t, CUES.rule), underline: hand(t, CUES.ruleUnderline) },
    routes: {
      direct: { draw: hand(t, CUES.direct), erase: eraseQ },
      outer: { draw: hand(t, CUES.outer) },
      north: { draw: hand(t, CUES.north) },
      nums: span(t, CUES.routeNums),
    },
    eraser: { shown: eraseQ > 0 && eraseQ < 1, q: eraseQ },
    kun: { ...landing(t, CUES.kunLand), magnets: magnetsAt(t, CUES.kunMagnets) },
    boat: { x: boatAt.x, y: boatAt.y, angle: boatAt.angle, sailing: boatQ > 0 },
    projection: hand(t, CUES.projection),
    limitLabel: span(t, CUES.limitLabel),
    ruler: { ...landing(t, CUES.rulerLand, { fall: 0.24, height: 220, bounce: 6 }), magnets: magnetsAt(t, CUES.rulerMagnets) },
    rows: [
      {
        tag: tagState(t, CUES.tag1),
        boat: rowBoat(t, 0, CUES.tag1 - 0.12, span(t, CUES.row1Line)),
        line: span(t, CUES.row1Line),
        label: span(t, CUES.row1Label),
        overrun: hand(t, CUES.row1Overrun),
        stamp: stampState(t, CUES.stamp),
        circle: 0,
      },
      {
        tag: tagState(t, CUES.tag2),
        boat: rowBoat(t, 1, CUES.tag2 - 0.12, span(t, CUES.row2Line)),
        line: span(t, CUES.row2Line),
        label: span(t, CUES.row2Label),
        overrun: 0,
        stamp: stampState(t, Infinity),
        circle: hand(t, CUES.circle),
      },
    ],
    leader: hand(t, CUES.leader),
    verdict: span(t, CUES.verdict),
    reveal,
    cloud: span(t, CUES.cloud),
  };
  state.redMarks = redMarksIn(state);
  return { styleState: state };
}

// Where each red mark sits (board px) and when it counts as drawn: red stays rare.
export const RED_MARKS = Object.freeze([
  { id: 'rule-underline', x: 1385, y: 205, on: (s) => s.rule.underline > 0 },
  { id: 'overrun', x: (LIMIT_X + ROWS[0].x1) / 2, y: ROWS[0].y - 46, on: (s) => s.rows[0].overrun > 0 },
  { id: 'stamp', x: STAMP_AT[0], y: STAMP_AT[1], on: (s) => s.rows[0].stamp.inked },
  { id: 'circle', x: ROWS[1].x1 - 90, y: ROWS[1].y + 78, on: (s) => s.rows[1].circle > 0 },
  { id: 'verdict-key', x: 2370, y: 980, on: (s) => s.verdict > 0 },
  { id: 'end-card-magnet', x: 2680, y: 1280, on: () => true },
]);

function redMarksIn(s) {
  const v = s.cam.view;
  return RED_MARKS.filter((m) => m.on(s) && m.x >= v.x0 && m.x <= v.x1 && m.y >= v.y0 && m.y <= v.y1).length;
}
