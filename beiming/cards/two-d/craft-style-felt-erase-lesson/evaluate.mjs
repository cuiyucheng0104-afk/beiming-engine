// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 whiteboard 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/whiteboard/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/felt-erase-lesson · data side.
// A ten-second sounding lesson on one glossy dry-erase board: three felt markers write it stroke by stroke,
// a felt eraser lifts the wrong half of a sum, a round magnet marks the hero, and a keyed 2D camera travels
// over the board as one map before pulling back to the whole lesson on the wall.
// Characters are centre-line skeletons authored here (never a font). The hand's habits (wobble, overshoot,
// circles that run past closure) are baked into each path once, so a half-written stroke and a finished one
// share one path. Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smootherstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-felt-erase-lesson';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** Camera scales are quoted for a frame this many pixels wide. */
export const FRAME_W = 1280;

export const PARAMS_SPEC = Object.freeze({
  accentInk: { type: 'color', unit: 'none', space: 'display', default: '#d4694b', coupling: 'view-transform' },
  inkLoad: { type: 'number', unit: 'none', range: [0.6, 1.3], default: 1, coupling: 'none' },
  dryness: { type: 'number', unit: 'none', range: [0, 1], default: 0.45, coupling: 'none' },
  sheen: { type: 'number', unit: 'none', range: [0, 0.3], default: 0.13, coupling: 'none' },
  ghostLevel: { type: 'number', unit: 'none', range: [0, 0.2], default: 0.075, coupling: 'none' },
});

/** Fixed marker inks: dark for things and structure, blue for signals and measurement. The accent is a param. */
export const DARK_INK = Object.freeze([34, 38, 47]);
export const SIGNAL_INK = Object.freeze([44, 96, 180]);

// ── The wall unit in world units (one unit = one pixel at camera scale 1 on a 1280-wide frame).
export const SURFACE = Object.freeze({
  board: Object.freeze([0, 0, 3200, 1800]), // glossy writing area x0, y0, x1, y1
  rim: 34, // aluminium frame width
  tray: Object.freeze([1834, 1852, 1882]), // top face from, front lip from, bottom
  raster: Object.freeze([-300, -200, 3500, 2040]), // everything the widest shot can see
});
const TRAY_Y = 1843;

// ── Glyph skeletons: centre lines in a 100-unit box (y down), standard stroke order.
// A stroke is a list of runs; run = [mode, x0, y0, x1, y1, ...], mode 'l' straight with corners, 'c' smooth.
// A run ['d', x, y] is a dot.
const L = (...p) => ['l', ...p];
const C = (...p) => ['c', ...p];
const DOT = (x, y) => [['d', x, y]];
const SANZUI = [[L(9, 12, 17, 22)], [L(5, 36, 14, 45)], [L(6, 88, 22, 62)]];

export const GLYPHS = Object.freeze({
  测: [
    ...SANZUI,
    [L(33, 14, 33, 70)], [L(33, 14, 64, 14, 64, 68)], [C(49, 28, 49, 56, 44, 74, 30, 92)], [L(54, 76, 68, 92)],
    [L(77, 22, 77, 68)], [L(92, 6, 92, 94, 84, 87)],
  ],
  深: [
    ...SANZUI,
    [L(34, 12, 36, 26)], [L(34, 12, 92, 12, 86, 24)], [C(54, 22, 50, 32, 42, 42)], [L(70, 24, 80, 38)],
    [L(32, 56, 96, 55)], [L(64, 44, 64, 98)], [C(62, 58, 52, 74, 34, 90)], [C(67, 60, 80, 74, 94, 86)],
  ],
  秒: [
    [L(36, 6, 12, 16)], [L(5, 34, 42, 32)], [L(24, 14, 24, 97)], [C(23, 38, 16, 54, 5, 70)], [L(27, 42, 40, 58)],
    [L(71, 6, 71, 50)], [L(58, 20, 52, 38)], [L(84, 18, 92, 36)], [C(88, 46, 72, 74, 46, 96)],
  ],
  米: [
    [L(24, 12, 34, 30)], [L(76, 10, 66, 30)], [L(8, 44, 92, 43)], [L(50, 4, 50, 98)],
    [C(48, 47, 32, 68, 10, 88)], [C(53, 47, 70, 68, 93, 86)],
  ],
  0: [[C(44, 14, 30, 5, 14, 14, 6, 46, 12, 84, 30, 95, 48, 84, 54, 48, 48, 16, 34, 6)]],
  1: [[L(12, 22, 32, 5, 32, 95)]],
  2: [[C(6, 28, 14, 10, 30, 4, 48, 12, 52, 30, 40, 52, 4, 94), L(4, 94, 58, 93)]],
  3: [[C(8, 14, 26, 4, 46, 12, 46, 32, 26, 46), C(26, 46, 48, 54, 54, 74, 40, 92, 20, 95, 4, 86)]],
  5: [[L(14, 6, 10, 46), C(10, 46, 30, 38, 50, 50, 54, 72, 38, 93, 18, 94, 4, 86)], [L(14, 6, 52, 5)]],
  '×': [[L(10, 30, 54, 78)], [L(54, 30, 10, 78)]],
  '÷': [[L(4, 54, 58, 54)], DOT(31, 28), DOT(31, 80)],
  '=': [[L(6, 42, 56, 41)], [L(6, 66, 56, 65)]],
});

/** Standard stroke counts for the characters the lesson writes (checked by the selftest). */
export const STANDARD_STROKES = Object.freeze({ 测: 9, 深: 11, 秒: 9, 米: 6 });
const ADVANCE = Object.freeze({ 1: 0.5, 测: 1.04, 深: 1.04, 秒: 1.04, 米: 1.04 });
const advanceOf = (ch) => ADVANCE[ch] ?? 0.64;

// ── The lesson as blocks on one board. pen: dark | signal | accent. region: the board area it belongs to.
// role: structure (dark), signal (blue), hero (accent: the one thing that matters in that region).
export const LESSON = Object.freeze([
  { id: 'title', kind: 'text', text: '测深', x: 150, y: 110, size: 300, pen: 'dark', role: 'structure', region: 'title', t: [0.15, 1.85] },
  { id: 'underline', kind: 'line', pts: [120, 462, 470, 458, 800, 452], pen: 'accent', role: 'hero', region: 'title', t: [1.9, 2.12] },
  { id: 'sea', kind: 'wave', x0: 980, x1: 2000, y: 330, amp: 11, cycles: 3.5, pen: 'dark', role: 'structure', region: 'diagram', t: [2.2, 2.62] },
  { id: 'boat', kind: 'shapes', pen: 'dark', role: 'structure', region: 'diagram', t: [2.66, 3.1],
    shapes: [
      [L(1300, 296, 1332, 342, 1488, 342, 1520, 296)],
      [L(1294, 296, 1526, 296)],
      [L(1410, 296, 1410, 148)],
      [L(1418, 160, 1492, 280, 1418, 280, 1418, 166)],
    ] },
  { id: 'ping', kind: 'dashes', x: 1410, y0: 372, y1: 1212, dash: 40, gap: 26, pen: 'signal', role: 'signal', region: 'diagram', t: [3.18, 4.02] },
  { id: 'kun', kind: 'shapes', pen: 'accent', role: 'hero', region: 'diagram', t: [4.12, 4.82],
    shapes: [
      [C(1252, 1330, 1300, 1282, 1380, 1264, 1470, 1266, 1548, 1292, 1600, 1330, 1544, 1370, 1450, 1394, 1340, 1390, 1270, 1356, 1250, 1326, 1262, 1308)],
      [L(1598, 1330, 1652, 1282, 1636, 1330, 1654, 1382, 1598, 1332)],
      [C(1398, 1382, 1388, 1414, 1376, 1428), L(1376, 1428, 1432, 1394)],
      [L(1256, 1340, 1294, 1348)],
      DOT(1300, 1316),
    ] },
  { id: 'echo', kind: 'arcs', cx: 1410, cy: 1262, radii: [42, 72, 104], from: 218, sweep: 104, pen: 'signal', role: 'signal', region: 'diagram', t: [5.36, 5.58] },
  { id: 'arrow', kind: 'shapes', pen: 'signal', role: 'signal', region: 'diagram', t: [5.62, 6.0],
    shapes: [[L(1510, 1200, 1510, 412)], [L(1480, 452, 1510, 404, 1540, 454)]] },
  { id: 'time', kind: 'text', text: '2秒', x: 1560, y: 690, size: 100, pen: 'signal', role: 'signal', region: 'diagram', t: [6.03, 6.41] },
  { id: 'speed', kind: 'text', text: '1500×2', x: 2000, y: 862, size: 112, pen: 'dark', role: 'structure', region: 'sum', t: [6.7, 7.05] },
  { id: 'wrong', kind: 'text', text: '=3000米', x: 2450, y: 862, size: 112, pen: 'dark', role: 'structure', region: 'sum', wipe: true, t: [7.08, 7.55] },
  { id: 'half', kind: 'text', text: '÷2', x: 2450, y: 862, size: 112, pen: 'signal', role: 'signal', region: 'sum', t: [8.12, 8.3] },
  { id: 'equals', kind: 'text', text: '=', x: 2594, y: 862, size: 112, pen: 'dark', role: 'structure', region: 'sum', t: [8.33, 8.42] },
  { id: 'answer', kind: 'text', text: '1500米', x: 2710, y: 862, size: 112, pen: 'accent', role: 'hero', region: 'sum', t: [8.44, 8.86] },
  { id: 'ring', kind: 'ellipse', cx: 2904, cy: 920, rx: 226, ry: 104, from: 196, sweep: 384, pen: 'accent', role: 'hero', region: 'sum', t: [8.88, 9.0] },
]);

/** One felt eraser pass: lifts the wrong half of the sum at constant speed, leaving a faint ghost. */
export const WIPE = Object.freeze({
  t: Object.freeze([7.62, 8.08]),
  path: Object.freeze([[2472, 912], [2552, 936], [2636, 900], [2726, 936], [2814, 900], [2904, 932]]),
  hx: 40, // half size of the felt footprint along the travel
  hy: 108, // half size across it
  ghost: 0.1, // share of ink that always remains
  rest: Object.freeze([760, 1806]), // leaning on the tray
});

/** The round magnet: rests on the board, lifts, slides over and drops onto the hero. */
export const MAGNET = Object.freeze({
  rest: Object.freeze([1930, 1210]),
  target: Object.freeze([1452, 1300]),
  t: Object.freeze([4.9, 4.98, 5.2, 5.3]), // lift starts, slide starts, drop starts, impact
  radius: 30,
});

/** Three markers; their parking spot is a slot in the pen tray. */
export const PENS = Object.freeze([
  Object.freeze({ id: 'dark', tray: Object.freeze([2050, TRAY_Y]), angle: -0.92 }),
  Object.freeze({ id: 'signal', tray: Object.freeze([2330, TRAY_Y]), angle: -0.84 }),
  Object.freeze({ id: 'accent', tray: Object.freeze([2610, TRAY_Y]), angle: -0.98 }),
]);
const PARK_GAP = 0.7; // longer pauses send the pen back to the tray
const LEAVE_SEC = 0.32;
const RETURN_SEC = 0.4; // the pen is back over the board this long before its next stroke
const HOP_LIFT_MAX = 0.5;
const HOP_LIFT_PER_UNIT = 1 / 900;

/** Keyed 2D camera (centre and scale): one board, travelling between regions, no cuts. */
export const CAMERA_KEYS = Object.freeze([
  Object.freeze({ t: 0, cx: 530, cy: 300, s: 1.25 }),
  Object.freeze({ t: 1.95, cx: 575, cy: 312, s: 1.22 }),
  Object.freeze({ t: 2.62, cx: 1400, cy: 430, s: 1 }),
  Object.freeze({ t: 3.18, cx: 1440, cy: 480, s: 1 }),
  Object.freeze({ t: 4.08, cx: 1430, cy: 1120, s: 0.92 }),
  Object.freeze({ t: 5.58, cx: 1432, cy: 1126, s: 0.92 }),
  Object.freeze({ t: 6.02, cx: 1470, cy: 720, s: 0.95 }),
  Object.freeze({ t: 6.42, cx: 1478, cy: 722, s: 0.95 }),
  Object.freeze({ t: 6.64, cx: 2560, cy: 900, s: 1 }),
  Object.freeze({ t: 8.52, cx: 2566, cy: 904, s: 1 }),
  Object.freeze({ t: 9.05, cx: 1600, cy: 925, s: 0.355 }),
  Object.freeze({ t: DURATION_SEC, cx: 1600, cy: 925, s: 0.36 }),
]);

// ── hand speed: slow landing, fast middle, slow lift
const HAND_K = 0.78;
export function handProgress(u) {
  const x = clamp(u, 0, 1);
  return x - (HAND_K * Math.sin(2 * Math.PI * x)) / (2 * Math.PI);
}

// ── geometry
function smoothRun(pts) {
  if (pts.length < 3) return pts.map((p) => p.slice());
  const out = [];
  const n = pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(n, i + 2)];
    const steps = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 6));
    for (let k = 0; k < steps; k++) {
      const u = k / steps, u2 = u * u, u3 = u2 * u;
      const b0 = -0.5 * u3 + u2 - 0.5 * u, b1 = 1.5 * u3 - 2.5 * u2 + 1, b2 = -1.5 * u3 + 2 * u2 + 0.5 * u, b3 = 0.5 * u3 - 0.5 * u2;
      out.push([b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0], b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1]]);
    }
  }
  out.push(pts[n].slice());
  return out;
}

const pairs = (flat) => {
  const out = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push([flat[i], flat[i + 1]]);
  return out;
};

/** Turn a list of runs (in final world coords) into one dense raw path. */
function runsToPath(runs) {
  const path = [];
  for (const run of runs) {
    const [mode, ...flat] = run;
    if (mode === 'd') return { dot: true, pts: [[flat[0], flat[1]]] };
    const pts = pairs(flat);
    const dense = mode === 'c' ? smoothRun(pts) : pts;
    if (path.length) dense.shift();
    path.push(...dense);
  }
  return { dot: false, pts: path };
}

function resample(pts, step) {
  const out = [pts[0].slice()];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg < 1e-9) continue;
    let d = step - carry;
    while (d <= seg) {
      const f = d / seg;
      out.push([ax + (bx - ax) * f, ay + (by - ay) * f]);
      d += step;
    }
    carry = seg - (d - step);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > step * 0.2) out.push(last.slice());
  return out;
}

const arcLengths = (pts) => {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return cum;
};

/** Marker half width for a lettering size (small writing gets relatively heavier ink). */
export function nibHalfWidth(size) {
  return clamp(0.034 * size + 1.8, 4, 11);
}

/** Apply the hand: overshoot past the last point, a slow wobble and a fine tremor along the normal. */
function handPath(raw, { hw, seed, wobble, overshoot }) {
  const pts = raw.map((p) => p.slice());
  if (overshoot > 0 && pts.length >= 2) {
    const a = pts[pts.length - 2], b = pts[pts.length - 1];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    pts.push([b[0] + ((b[0] - a[0]) / d) * overshoot, b[1] + ((b[1] - a[1]) / d) * overshoot]);
  }
  const dense = resample(pts, Math.max(1.5, hw * 0.45));
  const cum = arcLengths(dense);
  const n = dense.length;
  const out = dense.map((p, i) => {
    const a = dense[Math.max(0, i - 1)], b = dense[Math.min(n - 1, i + 1)];
    const tl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / tl, ny = (b[0] - a[0]) / tl;
    const s = cum[i];
    const off = wobble * (2.1 * (valueNoise2d(s / 240, 0.5, seed) - 0.5) * 2 + 0.45 * (valueNoise2d(s / 28, 4.5, seed + 7) - 0.5) * 2);
    return [p[0] + nx * off, p[1] + ny * off];
  });
  return out;
}

function finishStroke(base, raw, opts) {
  const { hw, seed } = opts;
  const pts = raw.dot ? [raw.pts[0].slice(), [raw.pts[0][0] + 0.8, raw.pts[0][1] + 0.6]] : handPath(raw.pts, opts);
  const cum = arcLengths(pts);
  return { ...base, hw, seed, dot: raw.dot, pts, cum, len: cum[cum.length - 1] };
}

// ── block → strokes (geometry only; timing comes after)
export function glyphStrokes(block) {
  const out = [];
  const size = block.size;
  const hw = nibHalfWidth(size);
  let pen = block.x;
  let gi = 0;
  for (const ch of block.text) {
    const g = GLYPHS[ch];
    if (!g) throw new Error(`${CARD_ID}: no skeleton for "${ch}"`);
    const gseed = 1000 + block.x * 7 + gi * 131;
    const rot = (hash1d(gseed, 1) - 0.5) * 4 * (Math.PI / 180); // ±2°
    const sc = 1 + (hash1d(gseed, 2) - 0.5) * 0.06;
    const dy = (hash1d(gseed, 3) - 0.5) * 0.06 * size;
    const k = (size / 100) * sc;
    const ox = pen, oy = block.y + dy;
    const cxl = 50, cyl = 50;
    const place = (x, y) => {
      const lx = (x - cxl) * k, ly = (y - cyl) * k;
      return [ox + cxl * k + lx * Math.cos(rot) - ly * Math.sin(rot), oy + cyl * k + lx * Math.sin(rot) + ly * Math.cos(rot)];
    };
    g.forEach((stroke, si) => {
      const runs = stroke.map(([mode, ...flat]) => {
        const p = pairs(flat).map(([x, y]) => place(x, y));
        return [mode, ...p.flat()];
      });
      const raw = runsToPath(runs);
      const seed = gseed + si * 17;
      out.push(finishStroke(
        { block: block.id, ch, glyph: gi, index: si, kind: 'glyph', size },
        raw,
        { hw, seed, wobble: Math.min(1, size / 160), overshoot: raw.dot ? 0 : hw * 0.4 },
      ));
    });
    pen += advanceOf(ch) * size;
    gi++;
  }
  return out;
}

export function shapeStrokes(block) {
  const hw = block.hw ?? 5.2;
  const mk = (runs, i, overshoot = hw * 0.8, kind = 'shape') => finishStroke(
    { block: block.id, index: i, kind, size: 0 },
    runsToPath(runs),
    { hw, seed: 5000 + i * 23 + block.id.length * 101, wobble: 1, overshoot },
  );
  if (block.kind === 'line') return [mk([['c', ...block.pts]], 0)];
  if (block.kind === 'shapes') return block.shapes.map((runs, i) => mk(runs, i));
  if (block.kind === 'wave') {
    const pts = [];
    const n = 40;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      pts.push(lerp(block.x0, block.x1, u), block.y - block.amp * Math.sin(u * block.cycles * 2 * Math.PI) - 8 * u);
    }
    return [mk([['c', ...pts]], 0)];
  }
  if (block.kind === 'dashes') {
    const out = [];
    let y = block.y0, i = 0;
    while (y < block.y1 - 4) {
      const y1 = Math.min(block.y1, y + block.dash);
      out.push(mk([['l', block.x, y, block.x + 1.5, y1]], i, 0, 'dash'));
      y = y1 + block.gap;
      i++;
    }
    return out;
  }
  const arc = (cx, cy, rx, ry, from, sweep, i) => {
    const pts = [];
    const n = Math.max(12, Math.ceil(Math.abs(sweep) / 8));
    for (let k = 0; k <= n; k++) {
      const a = ((from + (sweep * k) / n) * Math.PI) / 180;
      pts.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
    }
    return mk([['c', ...pts]], i, 0);
  };
  if (block.kind === 'arcs') return block.radii.map((r, i) => arc(block.cx, block.cy, r, r, block.from, block.sweep, i));
  if (block.kind === 'ellipse') return [arc(block.cx, block.cy, block.rx, block.ry, block.from, block.sweep, 0)];
  throw new Error(`${CARD_ID}: unknown block kind ${block.kind}`);
}

/** Share a block's time window over its strokes: ink time ~ length + a floor, air time ~ hop distance. */
function scheduleBlock(block, strokes) {
  const [ta, tb] = block.t;
  const floor = (st) => (st.kind === 'dash' ? st.hw : st.dot ? 6 * st.hw : 3 * st.hw);
  const hops = strokes.map((st, i) => (i === 0 ? 0 : Math.hypot(st.pts[0][0] - strokes[i - 1].pts.at(-1)[0], st.pts[0][1] - strokes[i - 1].pts.at(-1)[1])));
  const weights = strokes.map((st, i) => ({ air: 0.22 * hops[i], ink: st.len + floor(st) }));
  const total = weights.reduce((a, w) => a + w.air + w.ink, 0);
  let t = ta;
  strokes.forEach((st, i) => {
    t += ((tb - ta) * weights[i].air) / total;
    st.t0 = t;
    t += ((tb - ta) * weights[i].ink) / total;
    st.t1 = t;
  });
  strokes.at(-1).t1 = tb;
}

let PLAN = null;
/** The whole lesson as timed strokes in writing order (cached; identical for every call). */
export function lessonPlan() {
  if (PLAN) return PLAN;
  const strokes = [];
  for (const block of LESSON) {
    const own = block.kind === 'text' ? glyphStrokes(block) : shapeStrokes(block);
    scheduleBlock(block, own);
    for (const st of own) {
      st.pen = block.pen;
      st.role = block.role;
      st.region = block.region;
      st.wipe = Boolean(block.wipe);
      strokes.push(st);
    }
  }
  strokes.sort((a, b) => a.t0 - b.t0);
  strokes.forEach((st, i) => { st.order = i; });
  const byPen = Object.fromEntries(PENS.map((p) => [p.id, strokes.filter((s) => s.pen === p.id)]));
  const wipePath = buildWipePath();
  PLAN = { strokes, byPen, wipePath };
  return PLAN;
}

/** How far along its own path (arc length) a stroke's nib has travelled at time t; -1 before it starts. */
export function revealReach(st, t) {
  if (t < st.t0) return -1;
  if (t >= st.t1) return Infinity;
  return st.len * handProgress((t - st.t0) / (st.t1 - st.t0));
}

export function pointAtArc(st, s) {
  const { pts, cum } = st;
  if (s <= 0) return pts[0];
  if (s >= st.len) return pts[pts.length - 1];
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid; else hi = mid;
  }
  const f = (s - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
  return [lerp(pts[lo][0], pts[hi][0], f), lerp(pts[lo][1], pts[hi][1], f)];
}

// ── the eraser path, dense and arc-length parameterised
function buildWipePath() {
  const dense = resample(smoothRun(WIPE.path.map((p) => p.slice())), 3);
  const cum = arcLengths(dense);
  return { pts: dense, cum, len: cum[cum.length - 1] };
}

/** Eraser travel along its path, 0..1, constant speed; -1 before the pass. */
export function wipeTravel(t) {
  if (t < WIPE.t[0]) return -1;
  return clamp((t - WIPE.t[0]) / (WIPE.t[1] - WIPE.t[0]), 0, 1);
}

// ── poses of the physical props (world units)
function flight(from, to, u, angleFrom, angleTo, liftPeak = 1) {
  const e = smootherstep(0, 1, u);
  return {
    x: lerp(from[0], to[0], e),
    y: lerp(from[1], to[1], e),
    lift: liftPeak * Math.sin(Math.PI * clamp(u, 0, 1)),
    angle: lerp(angleFrom, angleTo, smootherstep(0.15, 0.85, u)),
  };
}

export function penPose(pen, t, plan = lessonPlan()) {
  const list = plan.byPen[pen.id];
  const nibAngle = pen.angle;
  let prev = null, next = null;
  for (const st of list) {
    if (t >= st.t0 && t <= st.t1) {
      const [x, y] = pointAtArc(st, st.len * handProgress((t - st.t0) / (st.t1 - st.t0)));
      return { id: pen.id, x, y, lift: 0, angle: nibAngle + 0.05 * Math.sin(t * 7.3 + pen.tray[0]), writing: st.order, inTray: false };
    }
    if (st.t1 < t) prev = st;
    else if (!next && st.t0 > t) next = st;
  }
  const from = prev ? prev.pts[prev.pts.length - 1] : null;
  const to = next ? next.pts[0] : null;
  const a = prev ? prev.t1 : -Infinity;
  const b = next ? next.t0 : Infinity;
  const base = { id: pen.id, writing: -1, inTray: false };
  if (prev && next && b - a <= PARK_GAP) {
    const u = (t - a) / (b - a);
    const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const f = flight(from, to, u, nibAngle, nibAngle, Math.min(HOP_LIFT_MAX, dist * HOP_LIFT_PER_UNIT));
    return { ...base, ...f };
  }
  if (prev && t < a + LEAVE_SEC) return { ...base, ...flight(from, pen.tray, (t - a) / LEAVE_SEC, nibAngle, 0) };
  if (next && t > b - RETURN_SEC) return { ...base, ...flight(pen.tray, to, 1 - (b - t) / RETURN_SEC, 0, nibAngle) };
  return { ...base, x: pen.tray[0], y: pen.tray[1], lift: 0, angle: 0, inTray: true };
}

export function eraserPose(t, plan = lessonPlan()) {
  const [t0, t1] = WIPE.t;
  const path = plan.wipePath;
  const start = path.pts[0], end = path.pts[path.pts.length - 1];
  const fly = 0.32;
  if (t < t0 - fly || t > t1 + 0.35) return { x: WIPE.rest[0], y: WIPE.rest[1], lift: 0, angle: Math.PI / 2, mode: 'tray', travel: wipeTravel(t) };
  if (t < t0) return { ...flight(WIPE.rest, start, (t - (t0 - fly)) / fly, Math.PI / 2, 0), mode: 'air', travel: -1 };
  if (t > t1) return { ...flight(end, WIPE.rest, (t - t1) / 0.35, 0, Math.PI / 2), mode: 'air', travel: 1 };
  const u = wipeTravel(t);
  const s = u * path.len;
  const fake = { pts: path.pts, cum: path.cum, len: path.len };
  const [x, y] = pointAtArc(fake, s);
  const [x2, y2] = pointAtArc(fake, s + 6);
  const tilt = clamp(Math.atan2(y2 - y, x2 - x) * 0.35, -0.2, 0.2);
  return { x, y, lift: 0, angle: tilt, mode: 'wipe', travel: u };
}

export function magnetPose(t) {
  const [tl, ts, td, ti] = MAGNET.t;
  const { rest, target } = MAGNET;
  if (t < tl) return { x: rest[0], y: rest[1], lift: 0 };
  if (t < ts) return { x: rest[0], y: rest[1], lift: 0.6 * smootherstep(tl, ts, t) };
  if (t < td) {
    const e = smootherstep(ts, td, t);
    return { x: lerp(rest[0], target[0], e), y: lerp(rest[1], target[1], e), lift: 0.6 };
  }
  if (t < ti) {
    const u = (t - td) / (ti - td);
    return { x: target[0], y: target[1], lift: 0.6 * (1 - u * u) };
  }
  const bounce = t < ti + 0.1 ? 0.06 * Math.sin((Math.PI * (t - ti)) / 0.1) : 0;
  return { x: target[0], y: target[1], lift: bounce };
}

// ── camera: position eased, zoom interpolated in 1/s so pushes feel like dollies
export function cameraAt(t) {
  const keys = CAMERA_KEYS;
  if (t <= keys[0].t) return { cx: keys[0].cx, cy: keys[0].cy, s: keys[0].s };
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (t <= b.t) {
      const e = easeInOutCubic((t - a.t) / (b.t - a.t));
      return { cx: lerp(a.cx, b.cx, e), cy: lerp(a.cy, b.cy, e), s: 1 / lerp(1 / a.s, 1 / b.s, e) };
    }
  }
  const z = keys[keys.length - 1];
  return { cx: z.cx, cy: z.cy, s: z.s };
}

/** Frame-local data for one integer frame. */
export function evaluate(ctx, params, frame, dt = 0) {
  const P = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const { t, stage } = frameToTime(frame, fps, DURATION_SEC);
  const plan = lessonPlan();
  const writing = plan.strokes.filter((st) => t >= st.t0 && t < st.t1).map((st) => ({
    block: st.block, pen: st.pen, order: st.order, progress: Number(handProgress((t - st.t0) / (st.t1 - st.t0)).toFixed(4)),
  }));
  const done = plan.strokes.filter((st) => t >= st.t1).length;
  return {
    styleState: {
      kind: 'felt-erase-lesson',
      frame,
      fps,
      t,
      dt,
      act: stage.act,
      stage: stage.name,
      params: P,
      camera: cameraAt(t),
      writing,
      strokesDone: done,
      pens: PENS.map((p) => penPose(p, t, plan)),
      eraser: eraserPose(t, plan),
      magnet: magnetPose(t),
    },
  };
}
