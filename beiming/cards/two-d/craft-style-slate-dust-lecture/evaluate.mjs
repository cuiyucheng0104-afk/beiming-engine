// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 chalkboard 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/chalkboard/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/slate-dust-lecture · data side.
// A ten-second tide lesson on a dark slate. Every chalk stroke, the single felt-eraser pass and the flat-on
// camera are plain data on a 30 fps integer-frame clock. Characters are centre-line skeletons authored here
// (never a font outline); the hand's habits (rising horizontals, a slight bow, a pressed entry, a slow wobble)
// are applied once when the lesson is built, so a half-written stroke and a finished one share one path.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-slate-dust-lecture';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
/** Camera scales below are quoted for a frame this many pixels wide. */
export const FRAME_W = 1280;

export const PARAMS_SPEC = Object.freeze({
  slateTint: { type: 'color', unit: 'none', space: 'display', default: '#16261e', coupling: 'view-transform' },
  accentChalk: { type: 'color', unit: 'none', space: 'display', default: '#f39a52', coupling: 'view-transform' },
  chalkLoad: { type: 'number', unit: 'none', range: [0.6, 1.4], default: 1, coupling: 'none' },
  grainBite: { type: 'number', unit: 'none', range: [0, 1], default: 0.55, coupling: 'none' },
  eraseHaze: { type: 'number', unit: 'none', range: [0, 0.3], default: 0.08, coupling: 'none' },
});

// ── The room in world units (one unit is one pixel when the camera scale is 1 on a 1280-wide frame).
export const BOARD = Object.freeze({
  slate: Object.freeze([0, 0, 2200, 1040]), // x0, y0, x1, y1
  frame: 36, // wooden frame width around the slate
  ledge: Object.freeze([1040, 1068, 1112]), // tray: top face from, front face from, bottom
  raster: Object.freeze([-320, -260, 2560, 1420]), // everything the widest shot can see
});

/** Painted tian-zi squares behind the title: dull board paint, never chalk. [x, y, side] */
export const PAINTED_GRIDS = Object.freeze([
  Object.freeze([118, 78, 232]),
  Object.freeze([362, 78, 232]),
]);

// ── Glyph skeletons: centre lines through anchor points in a 100-unit box (y down), standard stroke order.
// kind: h 横 · s 竖 · p 撇 · n 捺 · d 点 · t 提 · z 折 (every inner anchor a corner) · zg 折带钩 (last leg a hook)
//       hp 横撇 (first inner anchor a corner, then a sweep) · c smooth curve · cz smooth curve ending in a corner
const WATER = [['d', 8, 14, 17, 23], ['d', 4, 40, 14, 48], ['t', 6, 88, 23, 64]];

export const GLYPHS = Object.freeze({
  潮: Object.freeze([
    ...WATER,
    ['h', 29, 17, 59, 16], ['s', 44, 5, 44, 28],
    ['s', 33, 30, 33, 61], ['z', 33, 30, 55, 30, 55, 61], ['h', 34, 45, 54, 45], ['h', 34, 60, 54, 60],
    ['h', 28, 75, 60, 73], ['s', 44, 61, 44, 97],
    ['p', 69, 9, 69, 62, 61, 95], ['zg', 69, 9, 93, 9, 93, 90, 86, 84], ['h', 70, 35, 92, 35], ['h', 70, 59, 92, 59],
  ]),
  汐: Object.freeze([
    ['d', 9, 16, 18, 25], ['d', 5, 42, 15, 50], ['t', 7, 88, 24, 64],
    ['p', 58, 6, 37, 44], ['hp', 47, 24, 82, 24, 66, 58, 35, 94], ['d', 48, 46, 60, 58],
  ]),
  引: Object.freeze([
    ['z', 10, 12, 52, 12, 52, 38], ['h', 14, 40, 52, 40], ['zg', 14, 40, 12, 66, 54, 66, 52, 94, 40, 88],
    ['s', 78, 6, 78, 96],
  ]),
  力: Object.freeze([['zg', 14, 30, 84, 30, 80, 88, 68, 80], ['p', 50, 6, 49, 48, 14, 94]]),
  一: Object.freeze([['h', 8, 51, 92, 49]]),
  天: Object.freeze([['h', 22, 25, 78, 23], ['h', 8, 50, 92, 48], ['p', 50, 24, 50, 50, 12, 94], ['n', 54, 56, 92, 94]]),
  次: Object.freeze([
    ['d', 10, 22, 21, 32], ['t', 8, 84, 26, 58],
    ['p', 52, 6, 36, 38], ['zg', 46, 26, 84, 26, 77, 40], ['p', 63, 30, 61, 56, 32, 94], ['n', 64, 58, 94, 94],
  ]),
  两: Object.freeze([
    ['h', 8, 12, 92, 12], ['s', 16, 30, 16, 95], ['zg', 16, 30, 86, 30, 86, 90, 76, 84],
    ['p', 37, 18, 35, 48, 24, 70], ['d', 37, 50, 47, 64], ['p', 63, 18, 61, 48, 50, 70], ['d', 63, 50, 73, 64],
  ]),
  月: Object.freeze([['p', 28, 8, 28, 60, 14, 95], ['zg', 28, 8, 80, 8, 80, 88, 70, 81], ['h', 29, 35, 79, 35], ['h', 29, 60, 79, 60]]),
  '?': Object.freeze([['c', 28, 30, 36, 14, 56, 9, 72, 18, 72, 36, 54, 50, 50, 66], ['d', 49, 84, 52, 91]]),
  '✓': Object.freeze([['z', 10, 52, 36, 84, 92, 12]]),
  0: Object.freeze([['c', 50, 8, 74, 22, 79, 50, 72, 80, 50, 93, 28, 80, 21, 50, 26, 22, 50, 8, 56, 12]]),
  1: Object.freeze([['z', 34, 24, 54, 8, 54, 93]]),
  2: Object.freeze([['cz', 24, 28, 36, 12, 58, 9, 74, 24, 70, 44, 22, 92, 82, 92]]),
  4: Object.freeze([['z', 62, 8, 16, 66, 86, 66], ['s', 62, 34, 62, 95]]),
  '.': Object.freeze([['d', 47, 84, 52, 90]]),
});

/** Stroke counts in the standard order, for the characters the lesson writes. */
export const STANDARD_STROKES = Object.freeze({ 潮: 15, 汐: 6, 引: 4, 力: 2, 一: 1, 天: 4, 次: 6, 两: 7, 月: 4 });

const FAMILY = Object.freeze({ h: 'even', s: 'even', z: 'even', zg: 'even', c: 'even', cz: 'even', p: 'taper', hp: 'taper', t: 'taper', n: 'foot', d: 'drop' });
const HANDS = Object.freeze({ teacher: { wobble: 0.2, tilt: 0 }, pupil: { wobble: 0.75, tilt: -5 } });

// ── The lesson: one hand, one block after another. Times in seconds.
export const LESSON = Object.freeze([
  { id: 'date', kind: 'text', text: '12.14', x: 1716, y: 66, size: 64, adv: 0.6, ink: 'white', role: 'note', t: [-1.2, -0.2] },
  { id: 'title', kind: 'text', text: '潮汐', x: 129, y: 89, size: 210, adv: 1.162, ink: 'white', role: 'title', t: [0.12, 1.7] },
  { id: 'earth', kind: 'ring', cx: 820, cy: 560, rx: 130, ry: 130, from: -100, sweep: 374, hw: 5.2, ink: 'white', role: 'diagram', t: [1.8, 2.25] },
  { id: 'moon', kind: 'ring', cx: 1640, cy: 560, rx: 62, ry: 62, from: -110, sweep: 370, hw: 4.6, ink: 'white', role: 'diagram', t: [2.3, 2.55] },
  { id: 'craters', kind: 'rings', at: [[1622, 543, 14], [1663, 584, 10]], hw: 3.6, ink: 'white', role: 'diagram', t: [2.57, 2.68] },
  { id: 'moonName', kind: 'text', text: '月', x: 1601, y: 648, size: 78, ink: 'white', role: 'label', t: [2.7, 2.88] },
  { id: 'pull', kind: 'arrow', from: [1072, 562], to: [1556, 558], head: 34, hw: 4.6, ink: 'white', role: 'diagram', t: [2.92, 3.2] },
  { id: 'pullName', kind: 'text', text: '引力', x: 1226, y: 466, size: 78, ink: 'white', role: 'label', t: [3.22, 3.52] },
  { id: 'tideNear', kind: 'arc', cx: 820, cy: 560, rx: 228, ry: 152, from: -90, sweep: 180, hw: 6.6, ink: 'accent', role: 'tide', t: [3.56, 3.86] },
  { id: 'claim', kind: 'text', text: '一天一次', x: 270, y: 815, size: 130, adv: 1.24, ink: 'white', role: 'claim', wipeFrom: 2, t: [3.92, 4.75] },
  { id: 'doubt', kind: 'text', text: '?', x: 905, y: 818, size: 118, ink: 'pale', hand: 'pupil', role: 'doubt', wipeFrom: 0, t: [4.8, 5.12] },
  { id: 'fix', kind: 'text', text: '两次', x: 592.4, y: 815, size: 130, adv: 1.24, ink: 'white', role: 'fix', t: [5.95, 6.78] },
  { id: 'tideFar', kind: 'arc', cx: 820, cy: 560, rx: 228, ry: 152, from: 90, sweep: 180, hw: 6.6, ink: 'accent', role: 'tide', t: [6.82, 7.1] },
  { id: 'tick', kind: 'text', text: '✓', x: 911, y: 826, size: 108, ink: 'white', role: 'verdict', t: [7.12, 7.3] },
  { id: 'axis', kind: 'line', from: [1254, 930], to: [2066, 927], hw: 4, ink: 'white', role: 'diagram', t: [7.4, 7.58] },
  { id: 'wave', kind: 'wave', x0: 1262, x1: 2058, cy: 852, amp: 62, cycles: 2, hw: 4.6, ink: 'white', role: 'diagram', t: [7.6, 8.05] },
  { id: 'highs', kind: 'rings', at: [[1461, 790, 18], [1859, 790, 18]], hw: 4.6, ink: 'accent', role: 'tide', t: [8.07, 8.26] },
  { id: 'hours', kind: 'labels', items: [['0', 1262], ['12', 1660], ['24', 2058]], y: 950, size: 54, adv: 0.6, ink: 'white', role: 'label', t: [8.3, 8.56] },
]);

/** One felt pass, never seen itself: it lifts the wrong half of the claim and the pupil's question. */
export const ERASER = Object.freeze({
  t: Object.freeze([5.45, 5.9]),
  path: Object.freeze([[616, 890], [740, 876], [866, 884], [985, 870]]),
  rx: 50,
  ry: 88,
});

/** Flat-on camera keys (no tilt): close on the title, pull to the question frame, hold, open to the wall. */
export const CAMERA_KEYS = Object.freeze([
  Object.freeze({ t: 0, cx: 460, cy: 245, s: 1.3 }),
  Object.freeze({ t: 1.75, cx: 460, cy: 245, s: 1.3 }),
  Object.freeze({ t: 2.5, cx: 1010, cy: 520, s: 0.655 }),
  Object.freeze({ t: 7.2, cx: 1010, cy: 520, s: 0.655 }),
  Object.freeze({ t: 7.95, cx: 1100, cy: 570, s: 0.5 }),
  Object.freeze({ t: DURATION_SEC, cx: 1100, cy: 570, s: 0.5 }),
]);

// ── geometry helpers
const DEG = Math.PI / 180;
const wave1 = (x, seed) => valueNoise2d(x, 0.37, seed);

function hermiteRun(run, sub) {
  if (run.length < 3) return run.map(([x, y]) => [x, y]);
  const out = [];
  const last = run.length - 1;
  for (let i = 0; i < last; i++) {
    const a = run[Math.max(0, i - 1)], b = run[i], c = run[i + 1], d = run[Math.min(last, i + 2)];
    const mx0 = (c[0] - a[0]) * 0.5, my0 = (c[1] - a[1]) * 0.5, mx1 = (d[0] - b[0]) * 0.5, my1 = (d[1] - b[1]) * 0.5;
    for (let k = 0; k < sub; k++) {
      const t = k / sub, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = 3 * t2 - 2 * t3, h11 = t3 - t2;
      out.push([h00 * b[0] + h10 * mx0 + h01 * c[0] + h11 * mx1, h00 * b[1] + h10 * my0 + h01 * c[1] + h11 * my1]);
    }
  }
  out.push([run[last][0], run[last][1]]);
  return out;
}

/** Smooth through anchors, keeping the listed inner anchors as hard corners. Returns dense points + corner indices. */
function traceAnchors(anchors, corners) {
  const runs = [[anchors[0]]];
  for (let i = 1; i < anchors.length; i++) {
    runs[runs.length - 1].push(anchors[i]);
    if (corners.has(i) && i < anchors.length - 1) runs.push([anchors[i]]);
  }
  const dense = [];
  const cornerIdx = [];
  runs.forEach((run, r) => {
    const pts = hermiteRun(run, 10);
    if (r > 0) cornerIdx.push(dense.length - 1);
    for (let k = r > 0 ? 1 : 0; k < pts.length; k++) dense.push(pts[k]);
  });
  return { dense, cornerIdx };
}

function arcTable(pts) {
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return cum;
}

function evenSpacing(pts, cum, step) {
  const total = cum[cum.length - 1];
  const n = Math.max(2, Math.ceil(total / step) + 1);
  const out = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const s = (total * i) / (n - 1);
    while (j < cum.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j] || 1;
    const f = clamp((s - cum[j]) / seg, 0, 1);
    out.push([lerp(pts[j][0], pts[j + 1][0], f), lerp(pts[j][1], pts[j + 1][1], f)]);
  }
  return out;
}

function cornerSet(kind, count) {
  const inner = [];
  for (let i = 1; i < count - 1; i++) inner.push(i);
  if (kind === 'z' || kind === 'zg') return new Set(inner);
  if (kind === 'hp') return new Set(inner.slice(0, 1));
  if (kind === 'cz') return new Set(inner.slice(-1));
  return new Set();
}

/** Text half-width: small writing gets relatively heavier chalk so nothing reads thinner than a hand's line. */
export function chalkHalfWidth(size) {
  return size * 0.036 + 1.7;
}

/**
 * Turn anchors into one hand-made chalk path: rise, bow, pressed entry, smoothing, even spacing, slow wobble.
 * Exported so the selftest can check the hand's habits on the finished geometry.
 */
export function shapeStroke(kind, anchorsIn, hw, seed, hand = HANDS.teacher) {
  let anchors = anchorsIn.map(([x, y]) => [x, y]);
  const startsLevel = kind === 'h' || kind === 'z' || kind === 'zg' || kind === 'hp';
  if (startsLevel) {
    const k = Math.tan((1.7 + 0.8 * hash1d(seed, 5)) * DEG);
    const x0 = anchors[0][0];
    anchors = anchors.map(([x, y]) => [x, y - (x - x0) * k]);
  }
  let corners = cornerSet(kind, anchors.length);
  if (anchors.length === 2 && kind !== 'd') {
    const [a, b] = anchors;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const bow = (hash1d(seed, 7) < 0.5 ? -1 : 1) * (0.012 + 0.01 * hash1d(seed, 8)) * len;
    anchors = [a, [(a[0] + b[0]) / 2 - ((b[1] - a[1]) / len) * bow, (a[1] + b[1]) / 2 + ((b[0] - a[0]) / len) * bow], b];
  }
  if (kind === 'h' || kind === 's' || kind === 'z' || kind === 'zg') {
    const [x, y] = anchors[0];
    const entry = kind === 's' ? [x - 0.4 * hw, y - 0.25 * hw] : [x - 0.25 * hw, y - 0.4 * hw];
    anchors = [entry, ...anchors];
    corners = new Set([...corners].map((i) => i + 1));
  }
  const { dense, cornerIdx } = traceAnchors(anchors, corners);
  const denseCum = arcTable(dense);
  const cornerS = cornerIdx.map((i) => denseCum[i]);
  const step = Math.max(0.6, hw * 0.22);
  let pts = evenSpacing(dense, denseCum, step);
  if (hand.wobble > 0 && pts.length > 3) {
    const cum0 = arcTable(pts);
    const wl = Math.max(60, hw * 22);
    pts = pts.map((p, i) => {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const tx = b[0] - a[0], ty = b[1] - a[1], tl = Math.hypot(tx, ty) || 1;
      const ramp = Math.min(1, cum0[i] / (hw * 2));
      const off = hand.wobble * hw * ramp * ((wave1(cum0[i] / wl, seed) - 0.5) * 2 + 0.3 * (wave1(cum0[i] / (wl * 0.2), seed + 1) - 0.5) * 2);
      return [p[0] - (ty / tl) * off, p[1] + (tx / tl) * off];
    });
  }
  const cum = arcTable(pts);
  const len = Math.max(0.5, cum[cum.length - 1]);
  const hookS = kind === 'zg' && cornerS.length ? cornerS[cornerS.length - 1] : -1;
  return { pts, cum, len, cornerS, hookS, family: FAMILY[kind] ?? 'even' };
}

function ellipsePoints(cx, cy, rx, ry, fromDeg, sweepDeg, seed, flare = 0) {
  const n = Math.max(12, Math.ceil(Math.abs(sweepDeg) / 4));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = (fromDeg + sweepDeg * u) * DEG;
    const r = 1 + 0.012 * (wave1(u * 3.1, seed) - 0.5) * 2 + flare * Math.max(0, u - 0.9) * 10;
    pts.push([cx + Math.cos(a) * rx * r, cy + Math.sin(a) * ry * r]);
  }
  return pts;
}

function glyphJobs(block, text, x0, y0, handName) {
  const jobs = [];
  const size = block.size;
  const advance = size * (block.adv ?? 1.12);
  const hand = HANDS[handName];
  const tilt = hand.tilt * DEG;
  [...text].forEach((ch, ci) => {
    const strokes = GLYPHS[ch];
    if (!strokes) throw new Error(`${CARD_ID}: no skeleton for "${ch}"`);
    const bx = x0 + ci * advance;
    const cxBox = bx + size * 0.5, cyBox = y0 + size * 0.5;
    const glyphScale = ch.charCodeAt(0) < 128 && ch !== '?' ? size * 0.6 : size; // digits sit in a narrow box
    strokes.forEach((spec, si) => {
      const [kind, ...flat] = spec;
      const anchors = [];
      for (let i = 0; i < flat.length; i += 2) {
        let x = bx + (flat[i] / 100) * glyphScale;
        let y = y0 + (flat[i + 1] / 100) * size;
        if (tilt) {
          const dx = x - cxBox, dy = y - cyBox;
          x = cxBox + dx * Math.cos(tilt) - dy * Math.sin(tilt);
          y = cyBox + dx * Math.sin(tilt) + dy * Math.cos(tilt);
        }
        anchors.push([x, y]);
      }
      jobs.push({ kind, anchors, ch, charIndex: ci, strokeIndex: si, size, air: si === 0 && ci > 0 ? 0.45 * size : 0.3 * size });
    });
  });
  return jobs;
}

function blockJobs(block) {
  const textHw = (b) => chalkHalfWidth(b.size);
  switch (block.kind) {
    case 'text':
      return glyphJobs(block, block.text, block.x, block.y, block.hand ?? 'teacher').map((j) => ({ ...j, hw: textHw(block) }));
    case 'labels': {
      const jobs = [];
      block.items.forEach(([text, cx], li) => {
        const width = [...text].length * block.size * block.adv;
        glyphJobs(block, text, cx - width / 2, block.y, 'teacher').forEach((j, k) => {
          jobs.push({ ...j, hw: textHw(block), air: k === 0 && li > 0 ? 1.2 * block.size : j.air });
        });
      });
      return jobs;
    }
    case 'ring':
      return [{ kind: 'c', anchors: ellipsePoints(block.cx, block.cy, block.rx, block.ry, block.from, block.sweep, block.cx | 0, 0.025), hw: block.hw, air: 0 }];
    case 'rings':
      return block.at.map(([x, y, r], i) => ({ kind: 'c', anchors: ellipsePoints(x, y, r, r, -120 + 40 * i, 372, (x + y) | 0, 0.04), hw: block.hw, air: 50 }));
    case 'arc':
      return [{ kind: 'c', anchors: ellipsePoints(block.cx, block.cy, block.rx, block.ry, block.from, block.sweep, 77 + block.from, 0), hw: block.hw, air: 0 }];
    case 'line':
      return [{ kind: 'c', anchors: [block.from, block.to], hw: block.hw, air: 0 }];
    case 'arrow': {
      const [ax, ay] = block.from, [bx, by] = block.to;
      const ang = Math.atan2(by - ay, bx - ax);
      const wing = (sgn) => [bx + Math.cos(ang + Math.PI - sgn * 0.5) * block.head, by + Math.sin(ang + Math.PI - sgn * 0.5) * block.head];
      return [
        { kind: 'c', anchors: [block.from, block.to], hw: block.hw, air: 0 },
        { kind: 'c', anchors: [wing(1), block.to], hw: block.hw * 0.9, air: 30 },
        { kind: 'c', anchors: [wing(-1), block.to], hw: block.hw * 0.9, air: 24 },
      ];
    }
    case 'wave': {
      const pts = [];
      for (let i = 0; i <= 64; i++) {
        const u = i / 64;
        pts.push([lerp(block.x0, block.x1, u), block.cy - block.amp * Math.sin(block.cycles * 2 * Math.PI * u - Math.PI / 2)]);
      }
      return [{ kind: 'c', anchors: pts, hw: block.hw, air: 0 }];
    }
    default:
      throw new Error(`${CARD_ID}: unknown block kind ${block.kind}`);
  }
}

let PLAN = null;

/** Build (once) every stroke of the lesson with its finished path, ink, role and write window. */
export function lessonPlan() {
  if (PLAN) return PLAN;
  const strokes = [];
  LESSON.forEach((block, bi) => {
    const hand = HANDS[block.hand ?? 'teacher'];
    const jobs = blockJobs(block);
    const shaped = jobs.map((job, ji) => {
      const seed = 1000 * (bi + 1) + ji * 7 + 3;
      const geo = shapeStroke(job.kind, job.anchors, job.hw, seed, hand);
      return { job, geo, seed };
    });
    const weights = shaped.map(({ job, geo }, i) => geo.len + (i > 0 ? job.air : 0));
    const total = weights.reduce((a, b) => a + b, 0);
    const [ta, tb] = block.t;
    let clock = ta;
    shaped.forEach(({ job, geo, seed }, i) => {
      const lead = i > 0 ? (job.air / total) * (tb - ta) : 0;
      const t0 = clock + lead;
      const t1 = t0 + (geo.len / total) * (tb - ta);
      clock = t1;
      const wipe = Number.isInteger(block.wipeFrom) && (job.charIndex ?? 0) >= block.wipeFrom;
      strokes.push(Object.freeze({
        index: strokes.length,
        block: block.id,
        role: block.role,
        ink: block.ink,
        hand: block.hand ?? 'teacher',
        ch: job.ch ?? null,
        charIndex: job.charIndex ?? 0,
        kind: job.kind,
        family: geo.family,
        hw: job.hw,
        size: job.size ?? null,
        seed,
        pts: geo.pts,
        cum: geo.cum,
        len: geo.len,
        cornerS: geo.cornerS,
        hookS: geo.hookS,
        t0,
        t1,
        wipe,
      }));
    });
  });
  PLAN = Object.freeze({ strokes: Object.freeze(strokes) });
  return PLAN;
}

/** Hand speed inside one stroke: a slow landing, a quick middle, a slow lift. */
export function penEase(u) {
  const x = clamp(u, 0, 1);
  return 0.35 * x + 0.65 * x * x * (3 - 2 * x);
}

/** Arc length the chalk has reached on a stroke at time t (-1 before it lands, Infinity once lifted). */
export function strokeReach(st, t) {
  if (t < st.t0) return -1;
  if (t >= st.t1) return Infinity;
  return st.len * penEase((t - st.t0) / (st.t1 - st.t0));
}

/** Eraser travel along its path in [0, 1]; -1 before the pass starts. */
export function eraserTravel(t) {
  const [a, b] = ERASER.t;
  if (t < a) return -1;
  return easeInOutCubic(clamp((t - a) / (b - a), 0, 1));
}

/** Flat-on camera at time t: centre in world units, scale for a 1280-wide frame, shot index. */
export function cameraAt(t) {
  const keys = CAMERA_KEYS;
  const tt = clamp(t, 0, DURATION_SEC);
  let i = 0;
  while (i < keys.length - 2 && tt >= keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1];
  const e = easeInOutCubic(clamp((tt - a.t) / Math.max(1e-6, b.t - a.t), 0, 1));
  return {
    cx: lerp(a.cx, b.cx, e),
    cy: lerp(a.cy, b.cy, e),
    s: Math.exp(lerp(Math.log(a.s), Math.log(b.s), e)),
    shot: 0,
  };
}

function phaseAt(t) {
  if (t < 1.75) return 'title';
  if (t < 3.9) return 'diagram';
  if (t < ERASER.t[0]) return 'claim';
  if (t < 5.95) return 'wipe';
  if (t < 7.2) return 'rewrite';
  return 'summary';
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? clamp(dt, 0, 0.999) : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const { strokes } = lessonPlan();
  let done = 0;
  let active = -1;
  let activeReach = 0;
  for (const st of strokes) {
    if (t >= st.t1) done++;
    else if (t >= st.t0 && active < 0) {
      active = st.index;
      activeReach = strokeReach(st, t) / st.len;
    }
  }
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      actName: timing.stage.name,
      phase: phaseAt(t),
      camera: cameraAt(t),
      strokesDone: done,
      strokeActive: active,
      strokeReach: activeReach,
      eraser: eraserTravel(t),
      params,
    },
  };
}
