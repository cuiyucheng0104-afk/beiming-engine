// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 hologram-hud 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/hologram-hud/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/cyan-projection-readout data evaluator: a trawler of the Beiming fleet is read off a harbour projector table.
// One integer-frame clock on a 120 BPM grid drives the scan front, two part locks (bridge, engine room), their
// open/close slides, leaders, rolling read-outs, the dock rail, the ignition into a solid projection, a turntable
// and the closing title. The vessel itself is a wire model built here from rings and stringers.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4 } from '../../_style-lib/math3d.mjs';
import { TAU, clamp, easeInCubic, easeInOutCubic, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';
import { hash3d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'shading.craft-style-cyan-projection-readout';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;

export const PARAMS_SPEC = Object.freeze({
  holoColor: { type: 'color', unit: 'none', space: 'display', default: '#34E2F5', coupling: 'view-transform' },
  lockColor: { type: 'color', unit: 'none', space: 'display', default: '#FFB347', coupling: 'view-transform' },
  glow: { type: 'number', unit: 'none', range: [0.2, 1.6], default: 1, coupling: 'none' },
  farFade: { type: 'number', unit: 'none', range: [0.1, 0.8], default: 0.28, coupling: 'none' },
  interlace: { type: 'number', unit: 'none', range: [0, 0.9], default: 0.6, coupling: 'none' },
});

// 120 BPM at 24 fps: one beat = 12 frames, one bar = 48 frames. Every lock, value lock and the ignition sit on it.
export const BEAT = 12;
export const BAR = 48;

export const TL = Object.freeze({
  scan: Object.freeze([0, 40]),
  scanTop: 1.2,
  calls: Object.freeze([
    Object.freeze({
      part: 'bridge', idx: '01', label: '导航', value: '46', unit: 'km', detail: 'RADAR · X BAND',
      lock: 48, open: [50, 62], close: [96, 104], leader: [56, 68], card: [60, 68], roll: [62, 72], valueLock: 72, dock: [92, 100],
    }),
    Object.freeze({
      part: 'engine', idx: '02', label: '远洋', value: '1800', unit: 'km', detail: 'DIESEL · 6 CYL',
      lock: 108, open: [110, 122], close: [150, 158], leader: [114, 126], card: [118, 126], roll: [122, 132], valueLock: 132, dock: [156, 164],
    }),
  ]),
  snap: 5, // a lock box snaps from oversized to fit in ~0.2 s
  flash: 3, // and flashes for 3 frames on the beat
  whip: Object.freeze([97, 109]),
  ignite: 168,
  solidIn: Object.freeze([168, 180]),
  wave: Object.freeze([168, 192]),
  title: Object.freeze({ roll: [204, 216], lock: 216, text: '北冥', code: 'BM-07 · DEEP SEA TRAWLER' }),
  markers: Object.freeze([212, 222]),
});

// Screen layout in the 1280x720 reference frame. Plates keep the subject clear (selftest checks every key frame).
export const LAYOUT = Object.freeze({
  W: 1280,
  H: 720,
  inset: 28,
  card: Object.freeze({ x: 846, y: 150, w: 380, h: 184 }),
  rail: Object.freeze({ x: 974, y: 392, w: 258, h: 60, step: 72 }),
  title: Object.freeze({ x: 52, y: 78, w: 380, h: 196 }),
});

export const FOV_DEG = 32;

// Glyphs that may scramble before a value locks: all of them exist in the Barlow subset under fonts/.
export const VALUE_NOISE = '0123456789AKM%';
// The title scrambles in the code-drawn stroke face (the brush face only carries the two title glyphs).
export const TITLE_NOISE = 'ABDEKMNRSTVXZ0123456789';

/** Every [face, string] that reaches fillText (selftest checks each glyph against the subset files). */
export function lettering() {
  const out = [];
  for (const c of TL.calls) out.push(['label', c.label], ['value', c.value], ['unit', c.unit]);
  out.push(['value', VALUE_NOISE], ['title', TL.title.text], ['label', '识别中'], ['label', '已识别']);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The vessel: a 2 m model (bow at +x, deck ~0.47 above the projector table), every tube a set of hoops + stringers.

function kit() {
  const v = [];
  const e = [];
  const q = [];
  const put = (x, y, z) => {
    v.push(x, y, z);
    return v.length / 3 - 1;
  };
  const tie = (a, b) => e.push(a, b);
  const thread = (ids, closed = false) => {
    for (let i = 0; i + 1 < ids.length; i++) tie(ids[i], ids[i + 1]);
    if (closed && ids.length > 2) tie(ids[ids.length - 1], ids[0]);
  };
  const face = (a, b, c, d) => q.push(a, b, c, d);
  return { v, e, q, put, tie, thread, face };
}

function frameOf(d) {
  const n = Math.hypot(d[0], d[1], d[2]) || 1;
  const a = [d[0] / n, d[1] / n, d[2] / n];
  const ref = Math.abs(a[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u = [a[1] * ref[2] - a[2] * ref[1], a[2] * ref[0] - a[0] * ref[2], a[0] * ref[1] - a[1] * ref[0]];
  const un = Math.hypot(u[0], u[1], u[2]);
  u = [u[0] / un, u[1] / un, u[2] / un];
  const w = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
  return { a, u, w };
}

function hoop(k, c, axis, r, sides) {
  const { u, w } = frameOf(axis);
  const ids = [];
  for (let s = 0; s < sides; s++) {
    const t = (s / sides) * TAU;
    const cs = Math.cos(t) * r;
    const sn = Math.sin(t) * r;
    ids.push(k.put(c[0] + u[0] * cs + w[0] * sn, c[1] + u[1] * cs + w[1] * sn, c[2] + u[2] * cs + w[2] * sn));
  }
  k.thread(ids, true);
  return ids;
}

/** A tube from a to b: hoops every `step` plus one stringer per side, quads between hoops. */
function pipe(k, a, b, r, sides = 8, step = 0.07) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  const n = Math.max(2, Math.ceil(len / step) + 1);
  const rings = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    rings.push(hoop(k, [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t], d, r, sides));
  }
  for (let i = 0; i + 1 < n; i++) {
    for (let s = 0; s < sides; s++) {
      const s1 = (s + 1) % sides;
      k.tie(rings[i][s], rings[i + 1][s]);
      k.face(rings[i][s], rings[i + 1][s], rings[i + 1][s1], rings[i][s1]);
    }
  }
  return rings;
}

/** Axis-aligned block between two corners; `open` leaves the top face out. */
function block(k, lo, hi, { open = false } = {}) {
  const [x0, y0, z0] = lo;
  const [x1, y1, z1] = hi;
  const c = [
    k.put(x0, y0, z0), k.put(x1, y0, z0), k.put(x1, y0, z1), k.put(x0, y0, z1),
    k.put(x0, y1, z0), k.put(x1, y1, z0), k.put(x1, y1, z1), k.put(x0, y1, z1),
  ];
  k.thread([c[0], c[1], c[2], c[3]], true);
  k.thread([c[4], c[5], c[6], c[7]], true);
  for (let i = 0; i < 4; i++) k.tie(c[i], c[i + 4]);
  k.face(c[0], c[1], c[5], c[4]);
  k.face(c[1], c[2], c[6], c[5]);
  k.face(c[2], c[3], c[7], c[6]);
  k.face(c[3], c[0], c[4], c[7]);
  k.face(c[0], c[3], c[2], c[1]);
  if (!open) k.face(c[4], c[5], c[6], c[7]);
  return c;
}

function frameRect(k, pts) {
  k.thread(pts.map((p) => k.put(p[0], p[1], p[2])), true);
}

// Hull lines: half-breadth, sheer, keel rise and section fullness as functions of x in [-1, 1].
const HULL = Object.freeze({ stations: 30, ribs: 12, beam: 0.3 });
function halfBreadth(x) {
  if (x > 0.2) return HULL.beam * Math.sqrt(Math.max(0, 1 - ((x - 0.2) / 0.8) ** 2));
  if (x < -0.55) return HULL.beam * (1 - 0.22 * ((-0.55 - x) / 0.45) ** 2);
  return HULL.beam;
}
export function sheerAt(x) {
  return 0.47 + 0.11 * Math.max(0, (x - 0.25) / 0.75) ** 2 + 0.02 * Math.max(0, (-0.6 - x) / 0.4) ** 2;
}
function keelAt(x) {
  return 0.15 + 0.24 * Math.max(0, (x - 0.55) / 0.45) ** 2 + 0.05 * Math.max(0, (-0.7 - x) / 0.3) ** 2;
}
function fullness(x) {
  return 0.42 + 1.1 * Math.max(0, (x - 0.3) / 0.7) + 0.2 * Math.max(0, (-0.6 - x) / 0.4);
}

function hullShell() {
  const k = kit();
  const S = HULL.stations;
  const K = HULL.ribs;
  const grid = [];
  for (let i = 0; i <= S; i++) {
    const x = -1 + (2 * i) / S;
    const hb = halfBreadth(x);
    const sh = sheerAt(x);
    const kl = keelAt(x);
    const p = fullness(x);
    const row = [];
    for (let j = 0; j <= K; j++) {
      const phi = -Math.PI / 2 + (Math.PI * j) / K;
      const c = Math.max(0, Math.cos(phi));
      row.push(k.put(x, sh - (sh - kl) * c ** p, hb * Math.sin(phi)));
    }
    k.thread(row);
    grid.push(row);
  }
  for (let j = 0; j <= K; j++) k.thread(grid.map((row) => row[j]));
  for (let i = 0; i < S; i++) for (let j = 0; j < K; j++) k.face(grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]);
  for (let j = 1; j < K / 2; j++) k.tie(grid[0][j], grid[0][K - j]); // transom plating
  return k;
}

function deckAndRail() {
  const k = kit();
  const S = HULL.stations;
  const port = [];
  const stbd = [];
  const railP = [];
  const railS = [];
  const mid = [];
  for (let i = 0; i <= S; i++) {
    const x = -1 + (2 * i) / S;
    const hb = halfBreadth(x);
    const y = sheerAt(x);
    port.push(k.put(x, y, -hb));
    stbd.push(k.put(x, y, hb));
    mid.push(k.put(x, y, 0));
    railP.push(k.put(x, y + 0.05, -hb));
    railS.push(k.put(x, y + 0.05, hb));
    if (i % 2 === 0) {
      k.tie(port[i], stbd[i]);
      k.tie(port[i], railP[i]);
      k.tie(stbd[i], railS[i]);
    }
  }
  k.thread(port);
  k.thread(stbd);
  k.thread(mid);
  k.thread(railP);
  k.thread(railS);
  for (let i = 0; i < S; i++) {
    k.face(port[i], port[i + 1], mid[i + 1], mid[i]);
    k.face(mid[i], mid[i + 1], stbd[i + 1], stbd[i]);
  }
  return k;
}

function skegAndRudder() {
  const k = kit();
  block(k, [-0.96, 0.1, -0.012], [-0.5, 0.17, 0.012]);
  block(k, [-1.13, 0.14, -0.012], [-1.07, 0.42, 0.012]);
  block(k, [-1.13, 0.42, -0.01], [-0.99, 0.44, 0.01]);
  return k;
}

function bridgeWalls() {
  const k = kit();
  block(k, [0, 0.47, -0.16], [0.4, 0.72, 0.16], { open: true });
  for (const [z0, z1] of [[-0.14, -0.055], [-0.04, 0.04], [0.055, 0.14]]) {
    frameRect(k, [[0.4, 0.6, z0], [0.4, 0.6, z1], [0.4, 0.69, z1], [0.4, 0.69, z0]]);
  }
  for (const z of [-0.16, 0.16]) {
    for (const [x0, x1] of [[0.05, 0.17], [0.22, 0.34]]) frameRect(k, [[x0, 0.6, z], [x1, 0.6, z], [x1, 0.69, z], [x0, 0.69, z]]);
    frameRect(k, [[0, 0.58, z], [0.4, 0.58, z], [0.4, 0.585, z], [0, 0.585, z]]);
  }
  hoop(k, [0.11, 0.52, 0.165], [0, 0, 1], 0.036, 14);
  hoop(k, [0.11, 0.52, 0.165], [0, 0, 1], 0.022, 14);
  return k;
}

function bridgeRoof() {
  const k = kit();
  block(k, [-0.03, 0.72, -0.19], [0.44, 0.745, 0.19]);
  pipe(k, [0.2, 0.745, 0], [0.2, 1.1, 0], 0.016, 6, 0.06);
  pipe(k, [0.2, 1.0, -0.13], [0.2, 1.0, 0.13], 0.008, 4, 0.065);
  hoop(k, [0.2, 1.08, 0], [0, 1, 0], 0.03, 10);
  return k;
}

function radarBar() {
  const k = kit();
  block(k, [0.07, 1.1, -0.015], [0.33, 1.125, 0.015]);
  return k;
}

function wheelhouseConsole() {
  const k = kit();
  block(k, [0.27, 0.47, -0.11], [0.37, 0.56, 0.11]);
  frameRect(k, [[0.33, 0.56, -0.09], [0.33, 0.56, 0.09], [0.37, 0.62, 0.09], [0.37, 0.62, -0.09]]);
  const scope = hoop(k, [0.3, 0.562, -0.05], [0, 1, 0], 0.035, 18);
  k.tie(scope[0], scope[9]);
  k.tie(scope[4], scope[13]);
  pipe(k, [0.235, 0.47, 0], [0.235, 0.6, 0], 0.01, 5, 0.06);
  const wheel = hoop(k, [0.245, 0.6, 0], [1, 0, 0], 0.045, 12);
  const hub = k.put(0.245, 0.6, 0);
  for (let s = 0; s < 12; s += 2) k.tie(hub, wheel[s]);
  return k;
}

function engineHatch() {
  const k = kit();
  block(k, [-0.5, 0.47, -0.13], [-0.14, 0.53, 0.13], { open: true });
  block(k, [-0.52, 0.53, -0.15], [-0.12, 0.55, 0.15]);
  for (const z of [-0.08, 0.08]) {
    pipe(k, [-0.45, 0.55, z], [-0.45, 0.68, z], 0.02, 8, 0.045);
    hoop(k, [-0.45, 0.69, z], [0, 1, 0], 0.03, 10);
  }
  return k;
}

function engineBlock() {
  const k = kit();
  block(k, [-0.46, 0.22, -0.08], [-0.18, 0.38, 0.08]);
  block(k, [-0.44, 0.38, -0.05], [-0.2, 0.41, 0.05]);
  for (let c = 0; c < 6; c++) hoop(k, [-0.42 + c * 0.04, 0.412, 0], [0, 1, 0], 0.016, 8);
  hoop(k, [-0.47, 0.28, 0], [1, 0, 0], 0.07, 20);
  hoop(k, [-0.47, 0.28, 0], [1, 0, 0], 0.025, 10);
  return k;
}

function propShaft() {
  const k = kit();
  pipe(k, [-0.47, 0.27, 0], [-1.0, 0.2, 0], 0.012, 5, 0.12);
  return k;
}

function propeller() {
  const k = kit();
  pipe(k, [-1.0, 0.2, 0], [-1.06, 0.2, 0], 0.022, 8, 0.03);
  for (let b = 0; b < 4; b++) {
    const a0 = (b / 4) * TAU;
    const pts = [];
    const outline = [[0.02, 0, -1.012], [0.05, -0.25, -1.02], [0.085, 0.1, -1.03], [0.075, 0.45, -1.045], [0.04, 0.55, -1.05], [0.02, 0.4, -1.05]];
    for (const [r, da, x] of outline) {
      const a = a0 + da;
      pts.push(k.put(x, 0.2 + Math.cos(a) * r, Math.sin(a) * r));
    }
    k.thread(pts, true);
    k.face(pts[0], pts[1], pts[2], pts[5]);
    k.face(pts[2], pts[3], pts[4], pts[5]);
  }
  return k;
}

function funnel() {
  const k = kit();
  pipe(k, [-0.06, 0.47, 0], [-0.09, 0.86, 0], 0.05, 10, 0.05);
  hoop(k, [-0.09, 0.86, 0], [0, 1, 0], 0.058, 10);
  return k;
}

function gantry() {
  const k = kit();
  pipe(k, [-0.86, 0.49, -0.2], [-0.98, 0.98, -0.16], 0.018, 6, 0.07);
  pipe(k, [-0.86, 0.49, 0.2], [-0.98, 0.98, 0.16], 0.018, 6, 0.07);
  pipe(k, [-0.98, 0.98, -0.17], [-0.98, 0.98, 0.17], 0.016, 6, 0.06);
  hoop(k, [-0.98, 0.94, 0], [0, 0, 1], 0.035, 12);
  return k;
}

function netDrum() {
  const k = kit();
  pipe(k, [-0.68, 0.56, -0.16], [-0.68, 0.56, 0.16], 0.075, 16, 0.04);
  hoop(k, [-0.68, 0.56, -0.165], [0, 0, 1], 0.1, 16);
  hoop(k, [-0.68, 0.56, 0.165], [0, 0, 1], 0.1, 16);
  block(k, [-0.72, 0.47, -0.19], [-0.64, 0.56, -0.17]);
  block(k, [-0.72, 0.47, 0.17], [-0.64, 0.56, 0.19]);
  return k;
}

function trawlWarps() {
  const k = kit();
  const block0 = k.put(-0.98, 0.975, 0);
  for (const z of [-0.1, 0, 0.1]) k.tie(k.put(-0.68, 0.635, z), block0);
  const tail = k.put(-1.16, 0.62, 0);
  k.tie(block0, tail);
  k.tie(tail, k.put(-1.2, 0.36, 0));
  return k;
}

function foremast() {
  const k = kit();
  pipe(k, [0.7, 0.51, 0], [0.7, 0.95, 0], 0.012, 5, 0.08);
  hoop(k, [0.7, 0.92, 0], [0, 1, 0], 0.022, 8);
  const top = k.put(0.7, 0.95, 0);
  k.tie(top, k.put(1.0, 0.58, 0));
  k.tie(top, k.put(0.6, 0.53, -0.25));
  k.tie(top, k.put(0.6, 0.53, 0.25));
  return k;
}

function piece(id, k, extra = {}) {
  return Object.freeze({
    id,
    v: Float64Array.from(k.v),
    e: Uint32Array.from(k.e),
    q: Uint32Array.from(k.q),
    explode: extra.explode ?? [0, 0, 0],
    axis: extra.axis ?? null,
    spin: extra.spin ?? null,
    internal: Boolean(extra.internal),
    hot: Boolean(extra.hot),
    box: extra.box !== false,
  });
}

let vesselMemo = null;
/** The wire model (memoized, independent of params). Parts are what a lock can target; pieces move on their own. */
export function vessel() {
  if (vesselMemo) return vesselMemo;
  const lift = [0, 0.24, 0];
  const parts = [
    { id: 'hull', anchor: [0, 0.3, 0.3], center: [0, 0.35, 0], pieces: [piece('hull-shell', hullShell()), piece('deck', deckAndRail()), piece('skeg', skegAndRudder())] },
    {
      id: 'bridge', anchor: [0.4, 0.645, 0], center: [0.2, 0.62, 0],
      pieces: [
        piece('bridge-walls', bridgeWalls()),
        piece('bridge-roof', bridgeRoof(), { explode: lift, axis: { c: [0.2, 0, 0], d: [0, 1, 0] } }),
        piece('radar', radarBar(), { explode: lift, axis: { c: [0.2, 0, 0], d: [0, 1, 0] }, spin: 'radar' }),
        piece('console', wheelhouseConsole(), { internal: true, hot: true }),
      ],
    },
    {
      id: 'engine', anchor: [-0.32, 0.55, 0.15], center: [-0.32, 0.42, 0],
      pieces: [
        piece('hatch', engineHatch(), { explode: [0, 0.26, 0], axis: { c: [-0.32, 0, 0], d: [0, 1, 0] } }),
        piece('engine-block', engineBlock(), { internal: true, hot: true }),
        piece('shaft', propShaft(), { internal: true, hot: true }),
        piece('propeller', propeller(), { axis: { c: [-1.03, 0.2, 0], d: [1, 0, 0] }, spin: 'prop', box: false }),
      ],
    },
    {
      id: 'gear', anchor: [-0.98, 0.98, 0], center: [-0.8, 0.7, 0],
      pieces: [piece('funnel', funnel()), piece('gantry', gantry()), piece('net-drum', netDrum()), piece('warps', trawlWarps()), piece('foremast', foremast())],
    },
  ];
  const byId = {};
  for (const p of parts) {
    p.pieces = Object.freeze(p.pieces);
    byId[p.id] = Object.freeze(p);
  }
  vesselMemo = Object.freeze({ parts: Object.freeze(parts.map((p) => byId[p.id])), byId: Object.freeze(byId) });
  return vesselMemo;
}

// ---------------------------------------------------------------------------------------------------------------
// Camera: an orbit (yaw, pitch, distance) about a target, plus where on screen the target sits (cx, cy in 0..1).

const CAM_KEYS = Object.freeze([
  { f: 0, tgt: [0, 0.5, 0], yaw: 0.92, pitch: 0.52, dist: 4.9, cx: 0.54, cy: 0.54 },
  { f: 40, tgt: [0, 0.52, 0], yaw: 0.8, pitch: 0.3, dist: 4.3, cx: 0.54, cy: 0.55, ease: 'io' },
  { f: 72, tgt: [0.2, 0.62, 0], yaw: 1.15, pitch: 0.22, dist: 2.6, cx: 0.34, cy: 0.56, ease: 'out' },
  { f: 97, tgt: [0.2, 0.62, 0], yaw: 1.06, pitch: 0.2, dist: 2.5, cx: 0.34, cy: 0.56, ease: 'lin' },
  { f: 109, tgt: [-0.32, 0.42, 0], yaw: -1.25, pitch: 0.3, dist: 3.1, cx: 0.45, cy: 0.52, ease: 'io' },
  { f: 156, tgt: [-0.32, 0.42, 0], yaw: -1.55, pitch: 0.36, dist: 3.0, cx: 0.45, cy: 0.52, ease: 'io' },
  { f: 168, tgt: [0, 0.5, 0], yaw: -1.3, pitch: 0.05, dist: 5.1, cx: 0.47, cy: 0.58, ease: 'io' },
  { f: 214, tgt: [0, 0.52, 0], yaw: 0.8 - TAU, pitch: 0.18, dist: 4.1, cx: 0.535, cy: 0.57, ease: 'io' },
  { f: 240, tgt: [0, 0.52, 0], yaw: 0.77 - TAU, pitch: 0.18, dist: 4.0, cx: 0.535, cy: 0.57, ease: 'lin' },
]);
const EASE = { io: easeInOutCubic, out: easeOutCubic, lin: (x) => x };

/** Camera at a (possibly fractional) frame. */
export function cameraAt(fr) {
  const f = clamp(fr, 0, CAM_KEYS[CAM_KEYS.length - 1].f);
  let i = 0;
  while (i + 2 < CAM_KEYS.length && CAM_KEYS[i + 1].f <= f) i++;
  const a = CAM_KEYS[i];
  const b = CAM_KEYS[i + 1];
  const u = EASE[b.ease ?? 'io'](clamp((f - a.f) / (b.f - a.f), 0, 1));
  return {
    tgt: [lerp(a.tgt[0], b.tgt[0], u), lerp(a.tgt[1], b.tgt[1], u), lerp(a.tgt[2], b.tgt[2], u)],
    yaw: lerp(a.yaw, b.yaw, u),
    pitch: lerp(a.pitch, b.pitch, u),
    dist: lerp(a.dist, b.dist, u),
    cx: lerp(a.cx, b.cx, u),
    cy: lerp(a.cy, b.cy, u),
  };
}

/** Perspective view for a camera: project(x, y, z, out) writes [screenX, screenY, depth] and returns false behind the lens. */
export function viewOf(cam, W, H) {
  const cp = Math.cos(cam.pitch);
  const eye = [
    cam.tgt[0] + cam.dist * cp * Math.sin(cam.yaw),
    cam.tgt[1] + cam.dist * Math.sin(cam.pitch),
    cam.tgt[2] + cam.dist * cp * Math.cos(cam.yaw),
  ];
  const m = mat4.mul(mat4.perspective(FOV_DEG, W / H, 0.05, 60), mat4.lookAt(eye, cam.tgt));
  const ox = cam.cx * W;
  const oy = cam.cy * H;
  const project = (x, y, z, out) => {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    if (w <= 0.05) return false;
    out[0] = ox + ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * W * 0.5;
    out[1] = oy - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * H * 0.5;
    out[2] = w;
    return true;
  };
  return { eye, project, dist: cam.dist };
}

/** Depth fade: near the lens full strength, the far side of the model down to `far` (params.farFade). */
export function fogOf(depth, dist, far) {
  const k = clamp((depth - (dist - 1.05)) / 2.1, 0, 1);
  return 1 + (far - 1) * k;
}

// ---------------------------------------------------------------------------------------------------------------
// Timeline helpers.

const win = (f, [a, b]) => clamp((f - a) / Math.max(1e-6, b - a), 0, 1);

/** How far a call's part is opened (slides along its axis over a beat, closes faster). */
export function openOf(call, f) {
  return easeInOutCubic(win(f, call.open)) * (1 - easeInCubic(win(f, call.close)));
}

function engineOpenAt(f) {
  return openOf(TL.calls[1], f);
}

/** Integrated propeller angle (rad): idles slowly, spins up while the engine room is open. */
export function propAngleAt(f) {
  const whole = Math.floor(f);
  let a = 0;
  for (let i = 0; i < whole; i++) a += (1.2 + 13 * engineOpenAt(i)) / NATIVE_FPS;
  return a + (f - whole) * ((1.2 + 13 * engineOpenAt(whole)) / NATIVE_FPS);
}

function rollChars(text, f, [r0, r1], lockAt, salt, pool) {
  if (f < r0) return null;
  const n = [...text].length;
  const lockedCount = f >= lockAt ? n : Math.floor(win(f, [r0, r1]) * n);
  return [...text].map((ch, i) => {
    const locked = i >= n - lockedCount; // characters lock from the right
    return { ch: locked ? ch : pool[Math.floor(hash3d(f, i, salt) * pool.length) % pool.length], locked };
  });
}

/** Ink role of a read-out: only a fully locked value may use the lock colour. */
export function valueInk(chars, f, lockAt) {
  if (!chars) return 'none';
  return f >= lockAt && chars.every((c) => c.locked) ? 'lock' : 'roll';
}

function lockBox(call, f) {
  const start = call.lock - TL.snap;
  if (f < start || f >= call.dock[1]) return null;
  const k = easeOutCubic(win(f, [start, call.lock]));
  return {
    part: call.part,
    idx: call.idx,
    scale: Number(lerp(1.9, 1, k).toFixed(5)),
    rot: Number(lerp(Math.PI / 4, 0, k).toFixed(5)),
    alpha: Number((lerp(0.3, 1, k) * (1 - win(f, call.dock))).toFixed(5)),
    flash: f >= call.lock && f < call.lock + TL.flash,
    tag: `TGT ${call.idx} · LOCK`,
  };
}

function cardState(call, f) {
  if (f < call.card[0] || f >= call.dock[1]) return null;
  const chars = rollChars(call.value, f, call.roll, call.valueLock, call.idx === '01' ? 11 : 23, VALUE_NOISE);
  return {
    part: call.part,
    idx: call.idx,
    label: call.label,
    unit: call.unit,
    detail: call.detail,
    reveal: Number(easeOutCubic(win(f, call.card)).toFixed(5)),
    fade: Number((1 - win(f, [call.dock[0], call.dock[0] + 6])).toFixed(5)),
    leader: Number(easeInOutCubic(win(f, call.leader)).toFixed(5)),
    chars,
    ink: valueInk(chars, f, call.valueLock),
    flash: f === call.valueLock,
  };
}

function statusAt(f, scanP) {
  if (f < 44) return [['mono', ''], ['label', '识别中'], ['mono', ` ${String(Math.round(scanP * 100)).padStart(3, '0')}%`]];
  if (f < 92) return [['mono', 'TGT 1/2 · '], ['label', TL.calls[0].label]];
  if (f < 156) return [['mono', 'TGT 2/2 · '], ['label', TL.calls[1].label]];
  if (f < TL.ignite) return [['mono', 'STANDBY']];
  if (f < TL.title.lock) return [['mono', 'HOLO SOLID · 360']];
  return [['label', '已识别'], ['mono', ' · READY']];
}

/** Deterministic per-frame state; any frame can be evaluated alone and out of order. */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f0 = Number.isFinite(frame) ? frame : 0;
  const f = f0 + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  const scanP = easeInOutCubic(win(f, TL.scan));
  const scanning = f < TL.scan[1] + 2;
  const open = {};
  let focus = null;
  let partFlash = null;
  for (const c of TL.calls) {
    open[c.part] = Number(openOf(c, f).toFixed(5));
    if (f >= c.lock - TL.snap && f < c.dock[0]) focus = c.part;
    if (f >= c.lock && f < c.lock + TL.flash) partFlash = c.part;
  }
  const ig = TL.ignite;
  const solid = easeOutCubic(win(f, TL.solidIn));
  const sinceIg = f - ig;
  const chips = TL.calls
    .filter((c) => f >= c.dock[0])
    .map((c, i) => ({
      idx: c.idx, label: c.label, value: c.value, unit: c.unit, slot: i,
      slide: Number(easeOutCubic(win(f, c.dock)).toFixed(5)), ink: 'lock',
    }));
  const title = f >= TL.title.roll[0]
    ? {
        chars: rollChars(TL.title.text, f, TL.title.roll, TL.title.lock, 41, TITLE_NOISE),
        code: TL.title.code,
        reveal: Number(easeOutCubic(win(f, [TL.title.roll[0], TL.title.roll[0] + 6])).toFixed(5)),
      }
    : null;
  const whip = f > TL.whip[0] && f < TL.whip[1];
  const cam = cameraAt(f);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f0,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      actName: timing.stage.name,
      params,
      cam,
      // Shutter samples (half a frame, 180 degrees) only inside the whip; everywhere else one sample.
      shutter: whip ? [-0.5, -0.333, -0.167, 0].map((d) => f + d) : [f],
      scan: scanning ? { y: Number((scanP * TL.scanTop).toFixed(5)), p: Number(scanP.toFixed(5)), band: 0.06 } : null,
      open,
      focus,
      partFlash,
      radarAngle: Number(((2.2 * t) % TAU).toFixed(5)),
      propAngle: Number((propAngleAt(f) % TAU).toFixed(5)),
      padAngle: Number((0.14 * t).toFixed(5)),
      solid: Number(solid.toFixed(5)),
      lineGain: Number((1 + (sinceIg >= 0 ? 0.42 * Math.exp(-sinceIg / 7) + 0.12 * solid : 0)).toFixed(5)),
      wave: f >= TL.wave[0] && f < TL.wave[1] ? { y: Number((win(f, TL.wave) * 1.35).toFixed(5)), w: 0.07 } : null,
      beam: Number(easeOutCubic(win(f, [ig, ig + 12])).toFixed(5)),
      glitch: f0 >= ig && f0 < ig + 3 ? f0 - ig + 1 : 0,
      boxes: TL.calls.map((c) => lockBox(c, f)).filter(Boolean),
      cards: TL.calls.map((c) => cardState(c, f)).filter(Boolean),
      chips,
      title,
      markers: f >= TL.markers[0] ? { k: Number(easeOutCubic(win(f, TL.markers)).toFixed(5)), parts: TL.calls.map((c) => ({ part: c.part, idx: c.idx })) } : null,
      hud: {
        head: 'BM-07 // HOLO SCAN',
        status: statusAt(f, scanP),
        foot: `HOLO.${String(f0).padStart(4, '0')} · Y ${(scanning ? scanP * TL.scanTop : TL.scanTop).toFixed(2)} M`,
        cam: `${(((((cam.yaw * 180) / Math.PI) % 360) + 360) % 360).toFixed(1)} · ${((cam.pitch * 180) / Math.PI).toFixed(1)} · ${cam.dist.toFixed(2)} M`,
      },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Shared geometry queries (used by the renderer and by the selftest).

function rotateAbout(p, axis, ang, out) {
  const [cx, cy, cz] = axis.c;
  const [dx, dy, dz] = axis.d;
  const x = p[0] - cx;
  const y = p[1] - cy;
  const z = p[2] - cz;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const dot = x * dx + y * dy + z * dz;
  out[0] = cx + x * c + (dy * z - dz * y) * s + dx * dot * (1 - c);
  out[1] = cy + y * c + (dz * x - dx * z) * s + dy * dot * (1 - c);
  out[2] = cz + z * c + (dx * y - dy * x) * s + dz * dot * (1 - c);
  return out;
}

/** World-space vertices of a piece in the current pose (explode offset + own spin). */
export function posePiece(part, pc, st) {
  const k = st.open?.[part.id] ?? 0;
  const off = pc.explode;
  const ang = pc.spin === 'radar' ? st.radarAngle : pc.spin === 'prop' ? st.propAngle : 0;
  const out = new Float64Array(pc.v.length);
  const tmp = [0, 0, 0];
  for (let i = 0; i < pc.v.length; i += 3) {
    tmp[0] = pc.v[i];
    tmp[1] = pc.v[i + 1];
    tmp[2] = pc.v[i + 2];
    if (ang && pc.axis) rotateAbout([tmp[0], tmp[1], tmp[2]], pc.axis, ang, tmp);
    out[i] = tmp[0] + off[0] * k;
    out[i + 1] = tmp[1] + off[1] * k;
    out[i + 2] = tmp[2] + off[2] * k;
  }
  return out;
}

/** Screen-space rest-pose box of a part (internal pieces and box:false pieces left out, so boxes never balloon). */
export function partScreenBox(partId, cam, W, H) {
  const part = vessel().byId[partId];
  const view = viewOf(cam, W, H);
  const p = [0, 0, 0];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const pc of part.pieces) {
    if (pc.internal || !pc.box) continue;
    for (let i = 0; i < pc.v.length; i += 3) {
      if (!view.project(pc.v[i], pc.v[i + 1], pc.v[i + 2], p)) continue;
      x0 = Math.min(x0, p[0]);
      y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]);
      y1 = Math.max(y1, p[1]);
    }
  }
  return { x0, y0, x1, y1 };
}

/** Projected points of every visible vertex in a state (internal pieces only while opened; nothing above the scan). */
export function visibleScreenPoints(st, W, H) {
  const view = viewOf(st.cam, W, H);
  const pts = [];
  const p = [0, 0, 0];
  for (const part of vessel().parts) {
    for (const pc of part.pieces) {
      if (pc.internal && (st.open[part.id] ?? 0) <= 0.02) continue;
      const v = posePiece(part, pc, st);
      for (let i = 0; i < v.length; i += 3) {
        if (st.scan && v[i + 1] > st.scan.y) continue;
        if (view.project(v[i], v[i + 1], v[i + 2], p)) pts.push(p[0], p[1]);
      }
    }
  }
  return pts;
}

/** Rectangles of every text plate on screen in a state, in reference pixels. */
export function plateRects(st) {
  const out = [];
  const { card, rail, title } = LAYOUT;
  for (const c of st.cards) if (c.reveal > 0.05 && c.fade > 0.05) out.push({ kind: 'card', ...card });
  for (const c of st.chips) out.push({ kind: 'chip', x: rail.x, y: rail.y + c.slot * rail.step, w: rail.w, h: rail.h });
  if (st.title) out.push({ kind: 'title', ...title });
  return out;
}
