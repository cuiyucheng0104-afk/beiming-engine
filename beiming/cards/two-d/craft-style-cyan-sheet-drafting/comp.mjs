// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 blueprint 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/blueprint/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/cyan-sheet-drafting comp.
// renderCanvas: a cyanotype sheet on a dark table. All line work goes onto one ink layer in sheet units (solids erase
// what lies behind them before their own edges are stroked), the ink layer gets paper-grain breakup and a soft bleed,
// then is laid over a procedural sheet. One beam of real light and one red seal are the only things off the line language.
// process(rgba): any frame -> pale line work plus fine 45-degree shading on a procedural sheet, revealed in drafting order.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, fbm2d, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, LAYOUT, NATIVE_FPS, PARAMS_SPEC, evaluate } from './evaluate.mjs';

const D2R = Math.PI / 180;
export const LINE_RGB = Object.freeze([227, 237, 247]);
const LINE_CSS = `rgb(${LINE_RGB.join(',')})`;
const DESK_RGB = Object.freeze([11, 15, 20]);
/** Line weights in sheet units. */
export const WEIGHTS = Object.freeze({ contour: 3.2, detail: 1.9, thin: 1.2, hair: 0.8 });
/** Dash patterns in sheet units, so the pattern stays on the paper at any zoom. */
export const DASHES = Object.freeze({
  center: Object.freeze([30, 6, 7, 6]),
  hidden: Object.freeze([11, 6]),
  phantom: Object.freeze([26, 5, 5, 5, 5, 5]),
});
const OBLIQUE_ANGLE = Math.PI / 4;
const PRINTED_ALPHA = 0.9;
export const MAX_NIBS = 5;

/** Repo font subsets: the only glyphs fillText may ever ask for. */
export const FONT_SUBSETS = Object.freeze({
  NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
  MaShanZheng: '北冥',
  Barlow: '0123456789:·…%. kmAIKM',
});

/** Screen width of a line: sheet width times zoom to a sub-linear power, so close-ups stay crisp and wides stay visible. */
export function screenLineWidth(wSu, zoom, exponent, scale = 1) {
  return wSu * Math.pow(zoom, exponent) * scale;
}

// ---------------------------------------------------------------- small 2D helpers

function polyLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

/** Keep the first `frac` of a polyline by arc length; head = the pen position. */
export function cutPolyline(pts, frac) {
  if (frac >= 1) return { pts, head: null };
  if (frac <= 0 || pts.length < 2) return { pts: [], head: null };
  let left = polyLength(pts) * frac;
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg >= left) {
      const t = seg > 0 ? left / seg : 0;
      const q = [ax + (bx - ax) * t, ay + (by - ay) * t];
      out.push(q);
      return { pts: out, head: q };
    }
    left -= seg;
    out.push(pts[i]);
  }
  return { pts: out, head: out[out.length - 1] };
}

function arcPts(cx, cy, rx, ry, a0, a1, steps) {
  const n = steps ?? Math.max(3, Math.ceil(Math.abs(a1 - a0) / 12));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = (a0 + ((a1 - a0) * i) / n) * D2R;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}
const ringPts = (cx, cy, r, n = 28) => arcPts(cx, cy, r, r, -90, 270, n);
const boxPts = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const closePoly = (poly) => [...poly, poly[0]];
const sub = (p, a, b) => clamp((p - a) / (b - a), 0, 1);

function mmul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}
const mapPt = (m, p) => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
const asDict = (m) => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] });

/** Screen matrices: world (desk) and sheet (paper + ink), both in the canvas [a,b,c,d,e,f] order. */
export function viewMatrices(st, W, H) {
  const S = W / 1280;
  const z = st.cam.zoom * S;
  const world = [z, 0, 0, z, W / 2 + st.cam.bx * S - st.cam.cx * z, H / 2 + st.cam.by * S - st.cam.cy * z];
  const { w: SW, h: SH } = LAYOUT.sheet;
  const { dx, dy, rot, scale } = st.sheetPose;
  const c = Math.cos(rot) * scale;
  const s = Math.sin(rot) * scale;
  const pose = [c, s, -s, c, SW / 2 + dx - (c * SW / 2 - s * SH / 2), SH / 2 + dy - (s * SW / 2 + c * SH / 2)];
  return { S, z, world, sheet: mmul(world, pose) };
}

// ---------------------------------------------------------------- single-stroke drafting lettering
// Glyphs live on a 6-unit cap height, y down; every glyph is a few open polylines a technical pen can follow.

function buildStrokeFont() {
  const A = arcPts;
  const g = new Map();
  const def = (ch, w, ...strokes) => g.set(ch, Object.freeze({ w, strokes }));
  def('A', 4, [[0, 6], [2, 0], [4, 6]], [[0.75, 3.8], [3.25, 3.8]]);
  def('B', 4, [[0, 6], [0, 0], [2.4, 0], ...A(2.4, 1.5, 1.3, 1.5, -90, 90), [0, 3]], [[0, 3], [2.6, 3], ...A(2.6, 4.5, 1.4, 1.5, -90, 90), [0, 6]]);
  def('C', 4, A(2.2, 3, 2.1, 3, -40, -320));
  def('D', 4, [[0, 0], [0, 6], [1.8, 6], ...A(1.8, 3, 2.2, 3, 90, -90), [0, 0]]);
  def('E', 3.6, [[3.6, 0], [0, 0], [0, 6], [3.6, 6]], [[0, 3], [2.8, 3]]);
  def('F', 3.6, [[3.6, 0], [0, 0], [0, 6]], [[0, 3], [2.8, 3]]);
  def('G', 4.2, [...A(2.2, 3, 2.1, 3, -40, -360), [2.5, 3]]);
  def('H', 4, [[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]);
  def('I', 2, [[1, 0], [1, 6]], [[0, 0], [2, 0]], [[0, 6], [2, 6]]);
  def('K', 4, [[0, 0], [0, 6]], [[4, 0], [0, 4]], [[1.4, 2.6], [4, 6]]);
  def('L', 3.6, [[0, 0], [0, 6], [3.6, 6]]);
  def('M', 4.6, [[0, 6], [0, 0], [2.3, 4], [4.6, 0], [4.6, 6]]);
  def('N', 4, [[0, 6], [0, 0], [4, 6], [4, 0]]);
  def('O', 4.2, A(2.1, 3, 2.1, 3, 0, 360));
  def('P', 4, [[0, 6], [0, 0], [2.5, 0], ...A(2.5, 1.6, 1.5, 1.6, -90, 90), [0, 3.2]]);
  def('Q', 4.2, A(2.1, 3, 2.1, 3, 0, 360), [[2.6, 4.6], [4.2, 6.3]]);
  def('R', 4, [[0, 6], [0, 0], [2.5, 0], ...A(2.5, 1.6, 1.5, 1.6, -90, 90), [0, 3.2]], [[2.2, 3.2], [4, 6]]);
  def('S', 4, [...A(2, 1.5, 1.85, 1.5, -25, -270), ...A(2, 4.5, 2, 1.5, -90, 155)]);
  def('T', 4, [[0, 0], [4, 0]], [[2, 0], [2, 6]]);
  def('U', 4, [[0, 0], [0, 4], ...A(2, 4, 2, 2, 180, 0), [4, 0]]);
  def('V', 4, [[0, 0], [2, 6], [4, 0]]);
  def('W', 5, [[0, 0], [1.2, 6], [2.5, 2], [3.8, 6], [5, 0]]);
  def('Y', 4, [[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]);
  def('0', 3.8, A(1.9, 3, 1.9, 3, 0, 360));
  def('1', 2.6, [[0.4, 1.2], [1.8, 0], [1.8, 6]]);
  def('2', 4, [...A(2, 1.8, 1.9, 1.8, -165, 15), [0, 6], [4, 6]]);
  def('3', 4, [...A(2, 1.5, 1.8, 1.5, -160, 90), ...A(2, 4.5, 2, 1.5, -90, 160)]);
  def('4', 4, [[3, 6], [3, 0], [0, 4.2], [4, 4.2]]);
  def('5', 4, [[3.8, 0], [0.6, 0], [0.5, 2.75], ...A(2, 4.2, 2, 1.8, -130, 150)]);
  def('6', 4, [...A(2.2, 3.2, 2.1, 3.2, -55, -180), [0.1, 4.4], ...A(2, 4.4, 1.9, 1.6, 180, 540)]);
  def('7', 4, [[0, 0], [4, 0], [1.4, 6]]);
  def('8', 4, A(2, 1.5, 1.7, 1.5, 90, 450), A(2, 4.5, 2, 1.5, -90, 270));
  def('9', 4, [...A(2, 1.7, 1.9, 1.7, 0, 360), [3.9, 2.6], ...A(1.7, 2.6, 2.2, 3.4, 0, 115)]);
  def('.', 0.8, A(0.4, 5.6, 0.35, 0.35, 0, 360, 8));
  def(':', 0.8, A(0.4, 1.9, 0.35, 0.35, 0, 360, 8), A(0.4, 5.6, 0.35, 0.35, 0, 360, 8));
  def('·', 0.8, A(0.4, 3.2, 0.35, 0.35, 0, 360, 8));
  def('/', 3, [[0, 6], [3, 0]]);
  def('-', 3.2, [[0.4, 3.2], [2.8, 3.2]]);
  def('°', 1.8, A(0.9, 0.9, 0.8, 0.8, 0, 360, 10));
  def('k', 3.2, [[0, 0], [0, 6]], [[3, 2.4], [0, 4.5]], [[1.2, 3.75], [3.2, 6]]);
  def('m', 4.4, [[0, 6], [0, 2.6]], [[0, 3.6], ...A(1.1, 3.6, 1.1, 1.1, 180, 360), [2.2, 6]], [[2.2, 3.6], ...A(3.3, 3.6, 1.1, 1.1, 180, 360), [4.4, 6]]);
  def(' ', 2.4);
  return g;
}
export const STROKE_FONT = buildStrokeFont();

/** Lay out single-stroke lettering in sheet units; throws on any glyph the stroke font does not have. */
export function lettering(text, x, y, cap, { spacing = 1.3, align = 'left', rot = 0, wobble = 0.07, seed = 7 } = {}) {
  const s = cap / 6;
  const placed = [];
  let adv = 0;
  [...text].forEach((ch, i) => {
    const gl = STROKE_FONT.get(ch);
    if (!gl) throw new Error(`${CARD_ID}: stroke font has no glyph for "${ch}" in "${text}"`);
    placed.push({ gl, x0: adv, i });
    adv += gl.w + spacing;
  });
  const widthU = Math.max(0, adv - spacing);
  const ox = align === 'center' ? -widthU / 2 : align === 'right' ? -widthU : 0;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const strokes = [];
  for (const { gl, x0, i } of placed) {
    const jx = (hash2d(i, 1, seed) - 0.5) * wobble;
    const jy = (hash2d(i, 2, seed) - 0.5) * wobble;
    gl.strokes.forEach((stroke, si) => {
      strokes.push(stroke.map(([gx, gy], k) => {
        const lx = (gx + x0 + ox + jx + (hash2d(i * 31 + si * 7 + k, 3, seed) - 0.5) * wobble * 0.5) * s;
        const ly = (gy + jy) * s;
        return [x + lx * cr - ly * sr, y + lx * sr + ly * cr];
      }));
    });
  }
  return { strokes, width: widthU * s };
}

// ---------------------------------------------------------------- oblique octagonal solids

const OCT = Array.from({ length: 8 }, (_, i) => (22.5 + 45 * i) * D2R);
const HALF_FACET = 22.5 * D2R;

/** Oblique projection: the picture plane (d = 0) keeps its true shape, depth recedes up and to the right. */
export function obliquePoint(x, y, d, k) {
  return [x + k * d * Math.cos(OBLIQUE_ANGLE), y - k * d * Math.sin(OBLIQUE_ANGLE)];
}
/** A face is seen when its outward normal points against the oblique viewing ray (-k cos a, k sin a, 1). */
function faces(nx, ny, nd, k) {
  return -nx * k * Math.cos(OBLIQUE_ANGLE) + ny * k * Math.sin(OBLIQUE_ANGLE) + nd < -1e-9;
}

const TOWER = Object.freeze({ yTop: 560, yBot: 1080, rTop: 74, rBot: 112 });
export const SOLIDS = Object.freeze({
  tower: TOWER,
  plinth: Object.freeze({ yTop: 1062, yBot: 1080, rTop: 124, rBot: 124 }),
  gallery: Object.freeze({ yTop: 540, yBot: 560, rTop: 104, rBot: 104 }),
  dome: Object.freeze({ yTop: 404, yBot: 436, rTop: 22, rBot: 66 }),
});
const towerR = (y) => TOWER.rBot + ((TOWER.rTop - TOWER.rBot) * (TOWER.yBot - y)) / (TOWER.yBot - TOWER.yTop);
const ringVert = (r, y, i) => [LAYOUT.axisX + r * Math.cos(OCT[i]), y, r * Math.sin(OCT[i])];

/** Visible faces (as 2D polygons) and the unique edges between them for an octagonal frustum. */
export function octSolid({ yTop, yBot, rTop, rBot }, k) {
  const P = (v) => obliquePoint(v[0], v[1], v[2], k);
  const top = OCT.map((_, i) => ringVert(rTop, yTop, i));
  const bot = OCT.map((_, i) => ringVert(rBot, yBot, i));
  const lean = (rBot - rTop) / Math.max(1e-6, yBot - yTop);
  const polys = [];
  const edgeMap = new Map();
  const addEdge = (ka, a, kb, b) => {
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    if (!edgeMap.has(key)) edgeMap.set(key, [P(a), P(b)]);
  };
  for (let i = 0; i < 8; i++) {
    const j = (i + 1) % 8;
    const phi = OCT[i] + HALF_FACET;
    if (!faces(Math.cos(phi), -lean, Math.sin(phi), k)) continue;
    polys.push([P(bot[i]), P(bot[j]), P(top[j]), P(top[i])]);
    addEdge(`b${i}`, bot[i], `b${j}`, bot[j]);
    addEdge(`b${j}`, bot[j], `t${j}`, top[j]);
    addEdge(`t${j}`, top[j], `t${i}`, top[i]);
    addEdge(`t${i}`, top[i], `b${i}`, bot[i]);
  }
  const topSeen = faces(0, -1, 0, k);
  if (topSeen) {
    polys.push(top.map(P));
    for (let i = 0; i < 8; i++) addEdge(`t${i}`, top[i], `t${(i + 1) % 8}`, top[(i + 1) % 8]);
  }
  return { polys, edges: [...edgeMap.values()], topSeen };
}

/** See-through octagonal frame (railing, lantern glazing bars): every bar, tagged front or back. */
function octWire(rings, k, { posts = true } = {}) {
  const P = (v) => obliquePoint(v[0], v[1], v[2], k);
  const out = [];
  for (const { r, y } of rings) {
    for (let i = 0; i < 8; i++) {
      const phi = OCT[i] + HALF_FACET;
      out.push({ pts: [P(ringVert(r, y, i)), P(ringVert(r, y, (i + 1) % 8))], front: faces(Math.cos(phi), 0, Math.sin(phi), k) });
    }
  }
  if (posts) {
    const a = rings[0];
    const b = rings[rings.length - 1];
    for (let i = 0; i < 8; i++) {
      out.push({ pts: [P(ringVert(a.r, a.y, i)), P(ringVert(b.r, b.y, i))], front: Math.sin(OCT[i]) < 0 });
    }
  }
  return out;
}

/** A point on the tower's front facet (the one facing the viewer) at lateral offset u and height y. */
function onFront(u, y, k) {
  return obliquePoint(LAYOUT.axisX + u, y, -towerR(y) * Math.cos(HALF_FACET), k);
}

// ---------------------------------------------------------------- hatching

/** Parallel hatch segments clipped to a closed polygon (even-odd). */
export function hatchSegments(poly, angleDeg, spacing) {
  const a = angleDeg * D2R;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  const nx = -dy;
  const ny = dx;
  let lo = Infinity;
  let hi = -Infinity;
  for (const [x, y] of poly) {
    const s = x * nx + y * ny;
    lo = Math.min(lo, s);
    hi = Math.max(hi, s);
  }
  const segs = [];
  for (let s = Math.ceil(lo / spacing) * spacing; s <= hi; s += spacing) {
    const ts = [];
    for (let i = 0; i < poly.length; i++) {
      const A = poly[i];
      const B = poly[(i + 1) % poly.length];
      const sa = A[0] * nx + A[1] * ny - s;
      const sb = B[0] * nx + B[1] * ny - s;
      if ((sa < 0) !== (sb < 0)) {
        const t = sa / (sa - sb);
        ts.push((A[0] + (B[0] - A[0]) * t) * dx + (A[1] + (B[1] - A[1]) * t) * dy);
      }
    }
    ts.sort((p, q) => p - q);
    for (let j = 0; j + 1 < ts.length; j += 2) {
      segs.push([[s * nx + ts[j] * dx, s * ny + ts[j] * dy], [s * nx + ts[j + 1] * dx, s * ny + ts[j + 1] * dy]]);
    }
  }
  return segs;
}

// ---------------------------------------------------------------- the drawing (display list)

const ROCK = Object.freeze([
  [430, 1150], [452, 1112], [488, 1094], [520, 1082], [760, 1082], [800, 1098], [836, 1118], [862, 1150],
  [884, 1182], [870, 1220], [830, 1246], [700, 1258], [560, 1254], [470, 1236], [420, 1204], [412, 1172],
]);
const HULL = Object.freeze([[1584, 1124], [1780, 1124], [1758, 1164], [1610, 1164]]);
const CABIN = Object.freeze([[1650, 1094], [1700, 1094], [1700, 1124], [1650, 1124]]);
function boatStrokes() {
  return [
    closePoly(HULL),
    closePoly(CABIN),
    [[1720, 1124], [1720, 1010]],
    [[1724, 1020], [1724, 1106], [1782, 1106], [1724, 1020]],
    [[1720, 1010], [1744, 1016], [1720, 1022]],
    ringPts(1622, 1096, 5, 12),
    [[1622, 1101], [1622, 1118], [1616, 1124]],
    [[1622, 1118], [1628, 1124]],
    [[1622, 1106], [1560, 1078], [1556, 1150]],
  ];
}

const BALLOONS = Object.freeze([
  { n: '1', c: [430, 400], label: 'LANTERN', anchor: (k) => obliquePoint(LAYOUT.axisX + 58 * Math.cos(OCT[4]), 470, 58 * Math.sin(OCT[4]), k) },
  { n: '2', c: [400, 540], label: 'GALLERY', anchor: (k) => obliquePoint(LAYOUT.axisX + 104 * Math.cos(OCT[4]), 550, 104 * Math.sin(OCT[4]), k) },
  {
    n: '3',
    c: [380, 800],
    label: 'TOWER',
    anchor: (k) => {
      const a = towerR(800) * Math.cos(HALF_FACET);
      return obliquePoint(LAYOUT.axisX + a * Math.cos(225 * D2R), 800, a * Math.sin(225 * D2R), k);
    },
  },
  { n: '4', c: [300, 1040], label: 'ROCK', anchor: () => [470, 1118] },
]);

const lineOp = (pts, w, p, x = {}) => ({
  kind: 'line', pts, w, p, dash: x.dash ?? null, alpha: x.alpha ?? 1, nib: x.nib ?? true, tag: x.tag ?? null,
});

function arrowHead(tip, from, len = 20, half = 5) {
  const ux = tip[0] - from[0];
  const uy = tip[1] - from[1];
  const l = Math.hypot(ux, uy) || 1;
  const ax = ux / l;
  const ay = uy / l;
  return [tip, [tip[0] - ax * len - ay * half, tip[1] - ay * len + ax * half], [tip[0] - ax * len + ay * half, tip[1] - ay * len - ax * half]];
}

function guardCjk(text, font) {
  const set = FONT_SUBSETS[font];
  if (!set) throw new Error(`${CARD_ID}: font ${font} is not one of the repo subsets`);
  for (const ch of text) {
    if (ch !== ' ' && !set.includes(ch)) throw new Error(`${CARD_ID}: "${ch}" is not in the ${font} subset; it would fall back to a system font`);
  }
}

/**
 * Build the frame's display list in sheet units, back to front.
 * ops: line (draw-on by arc length), paper (erase what lies behind a solid), fill (arrowheads, dots), cjk (subset text).
 */
export function buildPlates(st) {
  const P = st.p;
  const k = st.oblique;
  const W = WEIGHTS;
  const ops = [];
  const strokeTexts = [];
  const cjkTexts = [];
  const { w: SW, h: SH } = LAYOUT.sheet;
  const ax = LAYOUT.axisX;
  const L = LAYOUT.lens;

  const write = (text, x, y, cap, p, o = {}) => {
    strokeTexts.push(text);
    const { strokes, width } = lettering(text, x, y, cap, o);
    const lens = strokes.map(polyLength);
    const total = lens.reduce((a, b) => a + b, 0) || 1;
    let acc = 0;
    strokes.forEach((s, i) => {
      ops.push(lineOp(s, o.weight ?? W.thin, p >= 1 ? 1 : clamp((p * total - acc) / Math.max(1e-6, lens[i]), 0, 1), {
        alpha: o.alpha, nib: o.nib, tag: o.tag ?? 'text',
      }));
      acc += lens[i];
    });
    return width;
  };
  const writeCjk = (text, font, size, x, y, p, tag) => {
    guardCjk(text, font);
    cjkTexts.push([font, text]);
    ops.push({ kind: 'cjk', text, font, size, x, y, p, alpha: 1, tag });
  };
  const group = (items, w, p, x = {}) => {
    const n = items.length;
    const span = n > 1 ? Math.max(0.3, Math.min(1, 1.8 / n)) : 1;
    items.forEach((pts, i) => {
      const start = n > 1 ? (i / (n - 1)) * (1 - span) : 0;
      ops.push(lineOp(pts, w, clamp((p - start) / span, 0, 1), x));
    });
  };
  const paper = (poly, on, tag) => ops.push({ kind: 'paper', poly, on, tag });
  const fill = (poly, on, tag, alpha = 1) => ops.push({ kind: 'fill', poly, on, tag, alpha });
  const printed = { alpha: PRINTED_ALPHA, nib: false, tag: 'printed' };

  // 1. the printed form: frame, zone marks, title block grid and field names, notes heading
  ops.push(lineOp(boxPts(28, 28, SW - 28, SH - 28), W.thin, 1, printed));
  ops.push(lineOp(boxPts(60, 60, SW - 60, SH - 60), W.contour, 1, printed));
  const colW = (SW - 120) / 6;
  const rowH = (SH - 120) / 3;
  for (let i = 0; i < 6; i++) {
    const cx = 60 + (i + 0.5) * colW;
    write(`${i + 1}`, cx, 36, 16, 1, { ...printed, align: 'center', weight: W.hair });
    write(`${i + 1}`, cx, SH - 52, 16, 1, { ...printed, align: 'center', weight: W.hair });
    if (i > 0) {
      ops.push(lineOp([[60 + i * colW, 28], [60 + i * colW, 60]], W.hair, 1, printed));
      ops.push(lineOp([[60 + i * colW, SH - 60], [60 + i * colW, SH - 28]], W.hair, 1, printed));
    }
  }
  for (let j = 0; j < 3; j++) {
    const cy = 60 + (j + 0.5) * rowH - 8;
    write('ABC'[j], 44, cy, 16, 1, { ...printed, align: 'center', weight: W.hair });
    write('ABC'[j], SW - 44, cy, 16, 1, { ...printed, align: 'center', weight: W.hair });
    if (j > 0) {
      ops.push(lineOp([[28, 60 + j * rowH], [60, 60 + j * rowH]], W.hair, 1, printed));
      ops.push(lineOp([[SW - 60, 60 + j * rowH], [SW - 28, 60 + j * rowH]], W.hair, 1, printed));
    }
  }
  const tb = LAYOUT.titleBlock;
  ops.push(lineOp(boxPts(tb.x0, tb.y0, tb.x1, tb.y1), W.contour, 1, printed));
  ops.push(lineOp([[tb.x0, 1290], [tb.x1, 1290]], W.thin, 1, printed));
  ops.push(lineOp([[tb.x0, 1340], [tb.x1, 1340]], W.thin, 1, printed));
  ops.push(lineOp([[2200, 1290], [2200, tb.y1]], W.thin, 1, printed));
  for (const [t, x, y] of [['TITLE', 1894, 1210], ['SCALE', 1894, 1298], ['SHEET', 2214, 1298], ['DRAWN', 1894, 1348], ['APPROVED', 2214, 1348]]) {
    write(t, x, y, 13, 1, { ...printed, weight: W.hair });
  }
  write('GENERAL NOTES', 1900, 112, 26, 1, { ...printed, weight: W.thin });
  ops.push(lineOp([[1900, 150], [2480, 150]], W.thin, 1, printed));

  // 2. hand-lettered header, title-block values and notes
  const headW = write('HARBOUR LIGHT', 110, 100, 64, P.header, { weight: W.contour, spacing: 1.5, tag: 'header' });
  ops.push(lineOp([[100, 186], [124 + headW, 186]], W.contour, sub(P.header, 0.7, 1), { tag: 'header' }));
  ops.push(lineOp([[100, 196], [124 + headW, 196]], W.thin, sub(P.header, 0.78, 1), { tag: 'header' }));
  write('BEIMING PORT WORKS · DWG 07', 112, 214, 22, P.headerSub, { weight: W.thin, tag: 'header' });
  write('HARBOUR LIGHT', 1904, 1236, 34, sub(P.tbValues, 0, 0.6), { weight: W.detail });
  write('1:250', 1990, 1304, 22, sub(P.tbValues, 0.6, 0.8), { weight: W.thin });
  write('1/1', 2310, 1304, 22, sub(P.tbValues, 0.8, 1), { weight: W.thin });
  write('BEIMING', 1906, 1376, 30, P.drawnBy, { weight: W.detail, tag: 'end-card' });
  write('1.', 1904, 178, 26, sub(P.note1Sheet, 0, 0.2), { weight: W.detail });
  writeCjk('远洋导航', 'NotoSansSC', 44, 1960, 214, sub(P.note1Sheet, 0.2, 1), 'note');
  write('2.', 1904, 250, 26, sub(P.note2Sheet, 0, 0.2), { weight: W.detail });
  writeCjk('距 23km', 'NotoSansSC', 44, 1960, 286, sub(P.note2Sheet, 0.2, 1), 'note');

  // 3. sea: datum, water symbols and waves, surface line
  ops.push(lineOp([[140, LAYOUT.seaY], [SW - 140, LAYOUT.seaY]], W.thin, P.datum, { dash: DASHES.center, tag: 'datum' }));
  const water = [];
  for (const [x, y] of [[300, 1180], [1010, 1184], [1240, 1206], [1480, 1182], [2020, 1168]]) {
    water.push([[x - 30, y], [x + 30, y]], [[x - 18, y + 10], [x + 18, y + 10]], [[x - 7, y + 20], [x + 7, y + 20]]);
  }
  for (let x = 940; x < 2400; x += 130) if (x < 1560 || x > 1800) water.push(arcPts(x, LAYOUT.seaY - 2, 16, 5, 200, 340, 8));
  group(water, W.hair, P.hatch, { tag: 'water' });
  ops.push(lineOp([[180, LAYOUT.seaY], [SW - 180, LAYOUT.seaY]], W.detail, P.outline, { tag: 'sea' }));

  // 4. the boat: a phantom outline until the light finds it, then solid
  const boat = boatStrokes();
  group(boat, W.thin, P.phantomBoat, { dash: DASHES.phantom, alpha: 1 - st.found, tag: 'boat-phantom' });
  paper(HULL, st.found > 0, 'boat');
  paper(CABIN, st.found > 0, 'boat');
  group(boat, W.detail, st.found, { tag: 'boat' });

  // 5. rock in section
  paper(ROCK, P.outline > 0, 'rock');
  ops.push(lineOp(closePoly(ROCK), W.contour, P.outline, { tag: 'rock' }));
  group(hatchSegments(ROCK, 45, 13), W.hair, P.hatch, { tag: 'rock-hatch' });

  // 6. the light: tower, plinth, gallery, railing, lens, lantern, dome, vent; each solid fills with paper before its edges
  const solid = (name, w) => {
    const s = octSolid(SOLIDS[name], k);
    for (const poly of s.polys) paper(poly, P.outline > 0, name);
    group(s.edges, w, P.outline, { tag: name });
  };
  solid('tower', W.contour);
  const courses = [];
  for (const y of [720, 900]) {
    const r = towerR(y) + 2;
    for (let i = 0; i < 8; i++) {
      const phi = OCT[i] + HALF_FACET;
      if (!faces(Math.cos(phi), 0, Math.sin(phi), k)) continue;
      const a = ringVert(r, y, i);
      const b = ringVert(r, y, (i + 1) % 8);
      courses.push([obliquePoint(a[0], a[1], a[2], k), obliquePoint(b[0], b[1], b[2], k)]);
    }
  }
  const windows = [700, 850, 980].map((y) => closePoly([onFront(-10, y - 18, k), onFront(10, y - 18, k), onFront(10, y + 18, k), onFront(-10, y + 18, k)]));
  const door = [[-22, 1062], [-22, 1004], ...arcPts(0, 1004, 22, 22, 180, 360, 10), [22, 1062]].map(([u, y]) => onFront(u, y, k));
  const stair = [];
  for (let i = 0; i <= 120; i++) {
    const s = i / 120;
    const y = 1056 - s * 480;
    const r = 0.58 * towerR(y);
    const phi = s * 2.5 * TAU;
    stair.push(obliquePoint(ax + r * Math.cos(phi), y, r * Math.sin(phi), k));
  }
  group([...courses, ...windows, door], W.detail, P.detail, { tag: 'tower-detail' });
  ops.push(lineOp(stair, W.thin, P.detail, { dash: DASHES.hidden, tag: 'stair-hidden' }));
  solid('plinth', W.contour);
  solid('gallery', W.contour);
  const rail = octWire([{ r: 98, y: 540 }, { r: 98, y: 523 }, { r: 98, y: 506 }], k);
  group(rail.map((e) => e.pts), W.hair, P.detail, { tag: 'rail' });
  const lens = [arcPts(L[0], L[1], 20, 24, 0, 360, 24), [[L[0] - 19, L[1] - 9], [L[0] + 19, L[1] - 9]], [[L[0] - 20, L[1]], [L[0] + 20, L[1]]], [[L[0] - 19, L[1] + 9], [L[0] + 19, L[1] + 9]], [[L[0] - 10, L[1] + 24], [L[0] - 14, L[1] + 40], [L[0] + 14, L[1] + 40], [L[0] + 10, L[1] + 24]]];
  group(lens, W.thin, P.detail, { tag: 'lens' });
  const lantern = octWire([{ r: 58, y: 506 }, { r: 58, y: 436 }], k);
  group(lantern.filter((e) => e.front).map((e) => e.pts), W.detail, P.outline, { tag: 'lantern' });
  group(lantern.filter((e) => !e.front).map((e) => e.pts), W.hair, P.outline, { tag: 'lantern-back' });
  const glazing = [];
  for (let i = 0; i < 8; i++) {
    const phi = OCT[i] + HALF_FACET;
    if (!faces(Math.cos(phi), 0, Math.sin(phi), k)) continue;
    const a = ringVert(58, 506, i);
    const b = ringVert(58, 436, (i + 1) % 8);
    const m0 = ringVert(58, 471, i);
    const m1 = ringVert(58, 471, (i + 1) % 8);
    glazing.push([obliquePoint(a[0], a[1], a[2], k), obliquePoint(b[0], b[1], b[2], k)]);
    glazing.push([obliquePoint(m0[0], m0[1], m0[2], k), obliquePoint(m1[0], m1[1], m1[2], k)]);
  }
  group(glazing, W.hair, P.detail, { tag: 'glazing' });
  solid('dome', W.contour);
  const vent = ringPts(ax, 392, 12, 20);
  paper(vent, P.outline > 0, 'vent');
  ops.push(lineOp(vent, W.detail, P.outline, { tag: 'vent' }));
  group([[[ax, 380], [ax, 330]], [[ax - 5, 344], [ax, 330], [ax + 5, 344]]], W.thin, P.detail, { tag: 'rod' });

  // 7. the axis centre line is drawn over the solids
  ops.push(lineOp([[ax, 300], [ax, 1300]], W.thin, P.datum, { dash: DASHES.center, tag: 'datum' }));

  // 8. dimensions: values count up while the lines are drawn
  const dimP = P.dims;
  group([[[760, 1080], [884, 1080]], [[652, 330], [884, 330]], [[664, L[1]], [962, L[1]]]], W.hair, dimP, { tag: 'dim' });
  ops.push(lineOp([[866, 1080], [866, 330]], W.hair, dimP, { tag: 'dim' }));
  ops.push(lineOp([[944, LAYOUT.seaY], [944, L[1]]], W.hair, dimP, { tag: 'dim' }));
  for (const [tip, from] of [[[866, 1080], [866, 900]], [[866, 330], [866, 500]], [[944, LAYOUT.seaY], [944, 900]], [[944, L[1]], [944, 700]]]) {
    fill(arrowHead(tip, from), dimP >= 1, 'dim');
  }
  write(st.dims.height.toFixed(1), 866 - 8 - 24, 705, 24, sub(dimP, 0.25, 1), { rot: -Math.PI / 2, align: 'center', tag: 'dim' });
  write(st.dims.focal.toFixed(1), 944 - 8 - 24, 808, 24, sub(dimP, 0.35, 1), { rot: -Math.PI / 2, align: 'center', tag: 'dim' });

  // 9. balloons and leaders follow their parts; then the part names
  BALLOONS.forEach((b, i) => {
    const bp = sub(P.balloons, i * 0.12, i * 0.12 + 0.64);
    const anchor = b.anchor(k);
    const dir = Math.atan2(anchor[1] - b.c[1], anchor[0] - b.c[0]);
    const start = [b.c[0] + 24 * Math.cos(dir), b.c[1] + 24 * Math.sin(dir)];
    ops.push(lineOp(ringPts(b.c[0], b.c[1], 24, 24), W.thin, bp, { tag: 'balloon' }));
    ops.push(lineOp([start, anchor], W.hair, sub(bp, 0.3, 1), { tag: 'leader' }));
    fill(ringPts(anchor[0], anchor[1], 3.5, 8), bp >= 1, 'leader');
    write(b.n, b.c[0], b.c[1] - 11, 22, sub(bp, 0.5, 1), { align: 'center', tag: 'balloon' });
    write(b.label, b.c[0] - 36, b.c[1] - 12, 24, sub(P.labels, i * 0.15, i * 0.15 + 0.55), { align: 'right', weight: W.detail, tag: 'label' });
  });

  // 10. figure caption: FIG. 1 struck through and rewritten when the drawing turns oblique
  const figW = write('FIG. 1  ELEVATION', 420, 1318, 28, P.figLabel, { weight: W.detail, tag: 'fig' });
  const strikeX = 420 + lettering('FIG. ', 0, 0, 28).width + 10;
  ops.push(lineOp([[strikeX, 1333], [420 + figW + 6, 1329]], W.detail, P.figStrike, { tag: 'fig' }));
  write('FIG. 2  OBLIQUE', 420 + figW + 50, 1318, 28, P.figRewrite, { weight: W.detail, tag: 'fig' });

  // 11. the beam-sector symbol; after the light is born only a pale imprint stays
  const a0 = LAYOUT.symbolAngleDeg;
  const half = LAYOUT.beamHalfDeg;
  const ray = (deg, r) => [L[0] + r * Math.cos(deg * D2R), L[1] + r * Math.sin(deg * D2R)];
  const symAlpha = st.symbolAlpha;
  group([[ray(a0 - half, 30), ray(a0 - half, LAYOUT.symbolLen)], [ray(a0 + half, 30), ray(a0 + half, LAYOUT.symbolLen)]], W.thin, sub(P.symbol, 0, 0.6), { dash: DASHES.phantom, alpha: symAlpha, tag: 'symbol' });
  ops.push(lineOp(arcPts(L[0], L[1], 400, 400, a0 - half, a0 + half, 8), W.thin, sub(P.symbol, 0.4, 0.75), { alpha: symAlpha, tag: 'symbol' }));
  const sweepArc = arcPts(L[0], L[1], 480, 480, a0 - 3, a0 + 24, 14);
  ops.push(lineOp(sweepArc, W.thin, sub(P.symbol, 0.5, 0.9), { alpha: symAlpha, tag: 'symbol' }));
  fill(arrowHead(sweepArc[sweepArc.length - 1], sweepArc[sweepArc.length - 3], 18, 5), P.symbol >= 0.9, 'symbol', symAlpha);
  write('14°', ...ray(a0, 330), 22, sub(P.symbol, 0.7, 1), { align: 'center', alpha: symAlpha, tag: 'symbol' });

  // 12. range to the boat, measured once the light has found it
  const dd = P.distDim;
  const bx = LAYOUT.boat.mastX;
  group([[[ax, 1266], [ax, 1302]], [[bx, 1172], [bx, 1302]]], W.hair, dd, { tag: 'dist' });
  ops.push(lineOp([[ax, 1286], [bx, 1286]], W.hair, dd, { tag: 'dist' }));
  fill(arrowHead([ax, 1286], [ax + 100, 1286]), dd >= 1, 'dist');
  fill(arrowHead([bx, 1286], [bx - 100, 1286]), dd >= 1, 'dist');
  write(`${st.dims.distance} km`, (ax + bx) / 2, 1250, 26, sub(dd, 0.3, 1), { align: 'center', weight: W.detail, tag: 'dist' });

  const heads = [];
  for (const op of ops) {
    if (op.kind === 'line' && op.nib && op.p > 0 && op.p < 1 && op.alpha > 0.5) {
      const { head } = cutPolyline(op.pts, op.p);
      if (head) heads.push(head);
    }
  }
  // one hand, a few pens: never more than MAX_NIBS glowing heads at once
  return { ops, heads: heads.slice(0, MAX_NIBS), strokeTexts, cjkTexts };
}

// ---------------------------------------------------------------- the sheet itself (procedural cyanotype)

export function cyanTones(midRgb) {
  const dark = midRgb.map((v) => v * 0.6);
  const light = midRgb.map((v) => Math.min(255, v * 1.14 + 4));
  const pale = light.map((v, i) => lerp(v, [236, 243, 250][i], 0.45));
  return { dark, light, pale };
}

/** Sheet colour at a point in sheet units: coating mottle and streaks, fibres, thirds-and-half folds, bleached edges, specks. */
export function sheetColor(sx, sy, T) {
  const { w: SW, h: SH } = LAYOUT.sheet;
  const n1 = fbm2d(sx / 720, sy / 720, { octaves: 3, seed: 11 });
  const n2 = valueNoise2d(sx / 1800, sy / 95, 29);
  const n3 = valueNoise2d(sx / 160, sy / 160, 41);
  const faded = 1 - (0.62 * sx / SW + 0.38 * sy / SH);
  const m = clamp(0.42 + 0.72 * (n1 - 0.5) + 0.12 * (n2 - 0.5) + 0.1 * (n3 - 0.5) + 0.16 * faded, 0, 1);
  const fib = 0.96 + 0.065 * valueNoise2d(sx * 0.55, sy * 0.55, 53);
  const strand = smoothstep(0.9, 1, valueNoise2d(sx * 0.013 + sy * 0.004, sy * 0.42, 67));
  let shade = fib * (1 + 0.1 * strand);
  let ridge = 0;
  // folded once down the middle and in thirds across
  {
    const s = sx - SW / 2 + 6 * (valueNoise2d(sy * 0.011, 1.3, 71) - 0.5);
    shade *= 1 + 0.05 * Math.sign(s) * Math.exp(-(s * s) / 320);
    ridge = Math.max(ridge, Math.exp(-(s * s) / 14));
  }
  for (const fy of [SH / 3, (2 * SH) / 3]) {
    const s = sy - fy + 6 * (valueNoise2d(sx * 0.011, fy * 0.01, 73) - 0.5);
    shade *= 1 + 0.045 * Math.sign(s) * Math.exp(-(s * s) / 320);
    ridge = Math.max(ridge, Math.exp(-(s * s) / 14));
  }
  const wear = 0.6 * ridge * smoothstep(0.55, 0.9, valueNoise2d(sx / 6, sy / 6, 83));
  const edge = Math.min(sx, SW - sx, sy, SH - sy) + 64 * (fbm2d(sx / 48, sy / 48, { octaves: 2, seed: 97 }) - 0.5);
  const bleach = smoothstep(80, 0, edge) * 0.8;
  const speck = hash2d(Math.floor(sx / 4), Math.floor(sy / 4), 101);
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let v = lerp(T.dark[c], T.light[c], m) * shade + 3 * strand;
    v = lerp(v, T.pale[c], clamp(0.55 * wear + bleach, 0, 0.9));
    if (speck > 0.9992) v *= 0.8;
    else if (speck < 0.00025) v = lerp(v, T.pale[c], 0.4);
    out[c] = v;
  }
  return out;
}

/** The whole sheet as an RGBA raster at `res` pixels per sheet unit. */
export function makeSheetRaster(paperRgb, res = 0.75) {
  const { w: SW, h: SH } = LAYOUT.sheet;
  const w = Math.max(2, Math.round(SW * res));
  const h = Math.max(2, Math.round(SH * res));
  const data = new Uint8ClampedArray(w * h * 4);
  const T = cyanTones(paperRgb);
  for (let j = 0, i = 0; j < h; j++) {
    const sy = ((j + 0.5) * SH) / h;
    for (let x = 0; x < w; x++, i += 4) {
      const c = sheetColor(((x + 0.5) * SW) / w, sy, T);
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return { w, h, data };
}

function noiseTile(size, fn) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      const [r, g, b, a] = fn(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { w: size, h: size, data };
}
// Ink breakup: alpha 0.7..1 from paper tooth, so lines are slightly broken where the coating is rough.
const grainTile = () => noiseTile(128, (x, y) => {
  const n = 0.6 * valueNoise2d(x * 0.35, y * 0.35, 211) + 0.4 * hash2d(x, y, 223);
  return [255, 255, 255, Math.round(255 * (0.7 + 0.3 * smoothstep(0.25, 0.75, n)))];
});
const deskTile = () => noiseTile(96, (x, y) => {
  const weave = 0.5 + 0.5 * Math.sin((x + y) * 0.9) * Math.sin((x - y) * 0.9);
  const n = 0.7 * hash2d(x, y, 307) + 0.3 * weave;
  return [DESK_RGB[0] + 5 * n, DESK_RGB[1] + 6 * n, DESK_RGB[2] + 7 * n, 255];
});

// ---------------------------------------------------------------- Canvas2D painter

function makeCanvas(ctx2d, w, h) {
  const doc = ctx2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs a host that can create canvases`);
}

function rasterCanvas(ctx2d, r) {
  const c = makeCanvas(ctx2d, r.w, r.h);
  const g = c.getContext('2d');
  const img = g.createImageData(r.w, r.h);
  img.data.set(r.data);
  g.putImageData(img, 0, 0);
  return c;
}

function sealCanvas(ctx2d, rgb) {
  const w = LAYOUT.seal.w * 3;
  const h = LAYOUT.seal.h * 3;
  const c = makeCanvas(ctx2d, w, h);
  const g = c.getContext('2d');
  const css = `rgb(${rgb.join(',')})`;
  g.fillStyle = css;
  g.strokeStyle = css;
  g.lineWidth = 18;
  g.strokeRect(12, 12, w - 24, h - 24);
  g.font = '400 196px "MaShanZheng"';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText('北', w / 2, h * 0.29);
  g.fillText('冥', w / 2, h * 0.71);
  // rubber-stamp grain: ink gaps knocked out of the impression
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 520; i++) {
    g.globalAlpha = 0.35 + 0.6 * hash2d(i, 4, 77);
    g.beginPath();
    g.arc(hash2d(i, 1, 77) * w, hash2d(i, 2, 77) * h, 1 + 3.2 * hash2d(i, 3, 77) ** 2, 0, TAU);
    g.fill();
  }
  g.globalAlpha = 0.22;
  g.fillRect(0, h * 0.56, w, h * 0.1);
  return c;
}

function tracePath(g, pts, close) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

function paintInk(ic, ops, lwScale, heads) {
  ic.lineCap = 'round';
  ic.lineJoin = 'round';
  ic.strokeStyle = LINE_CSS;
  ic.fillStyle = LINE_CSS;
  for (const op of ops) {
    if (op.kind === 'paper') {
      if (!op.on) continue;
      ic.globalCompositeOperation = 'destination-out';
      ic.globalAlpha = 1;
      tracePath(ic, op.poly, true);
      ic.fill();
      ic.globalCompositeOperation = 'source-over';
    } else if (op.kind === 'fill') {
      if (!op.on || op.alpha <= 0) continue;
      ic.globalAlpha = op.alpha;
      tracePath(ic, op.poly, true);
      ic.fill();
    } else if (op.kind === 'line') {
      if (op.p <= 0 || op.alpha <= 0 || op.pts.length < 2) continue;
      const { pts } = cutPolyline(op.pts, op.p);
      if (pts.length < 2) continue;
      ic.globalAlpha = op.alpha;
      ic.lineWidth = op.w * lwScale;
      ic.setLineDash(op.dash ? [...op.dash] : []);
      tracePath(ic, pts, false);
      ic.stroke();
    } else if (op.kind === 'cjk') {
      if (op.p <= 0) continue;
      ic.save();
      ic.font = `400 ${op.size}px "${op.font}"`;
      ic.textBaseline = 'alphabetic';
      const tw = ic.measureText(op.text).width;
      ic.beginPath();
      ic.rect(op.x - 4, op.y - op.size * 1.15, (tw + 8) * op.p, op.size * 1.5);
      ic.clip();
      ic.globalAlpha = op.alpha;
      ic.fillText(op.text, op.x, op.y);
      ic.restore();
      if (op.p < 1) heads.push([op.x + tw * op.p, op.y - op.size * 0.35]);
    }
  }
  ic.setLineDash([]);
  ic.globalAlpha = 1;
}

function glowDot(g, x, y, r, alpha) {
  const rg = g.createRadialGradient(x, y, 0, x, y, r);
  rg.addColorStop(0, `rgba(244,249,255,${alpha.toFixed(3)})`);
  rg.addColorStop(0.35, `rgba(214,231,252,${(alpha * 0.45).toFixed(3)})`);
  rg.addColorStop(1, 'rgba(200,222,250,0)');
  g.fillStyle = rg;
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fill();
}

function paintBeam(g, st, M, z, ink) {
  const b = st.beam;
  if (b.on <= 0.001 || b.length < 1) return;
  const L = LAYOUT.lens;
  const a = b.angleDeg * D2R;
  const cone = (half, len) => {
    const pts = [L];
    for (let i = 0; i <= 12; i++) {
      const t = a - half + (2 * half * i) / 12;
      pts.push([L[0] + len * Math.cos(t), L[1] + len * Math.sin(t)]);
    }
    return pts.map((p) => mapPt(M, p));
  };
  const half = b.halfDeg * D2R;
  const outer = cone(half, b.length);
  const core = cone(half * 0.42, b.length * 0.96);
  const Ls = mapPt(M, L);
  const Fs = mapPt(M, [L[0] + b.length * Math.cos(a), L[1] + b.length * Math.sin(a)]);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  // lines inside the light are lit up
  g.save();
  tracePath(g, outer, true);
  g.clip();
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha = 0.5 * b.on;
  g.drawImage(ink, 0, 0);
  g.restore();
  // one soft volume, one gradient along the whole cone
  g.globalCompositeOperation = 'screen';
  const shaft = (pts, blur, a0, a1) => {
    const lg = g.createLinearGradient(Ls[0], Ls[1], Fs[0], Fs[1]);
    lg.addColorStop(0, `rgba(216,232,251,${(a0 * b.on).toFixed(3)})`);
    lg.addColorStop(0.6, `rgba(198,220,247,${(a1 * b.on).toFixed(3)})`);
    lg.addColorStop(1, 'rgba(184,208,243,0)');
    g.filter = `blur(${Math.max(1, blur).toFixed(2)}px)`;
    g.fillStyle = lg;
    tracePath(g, pts, true);
    g.fill();
  };
  shaft(outer, 14 * z, 0.5, 0.2);
  shaft(core, 5 * z, 0.45, 0.16);
  g.filter = 'none';
  glowDot(g, Ls[0], Ls[1], 120 * z, 0.85 * b.on);
  if (st.found > 0) {
    const T = mapPt(M, LAYOUT.boat.target);
    glowDot(g, T[0], T[1] + 30 * z, 190 * z, 0.32 * st.found);
  }
  g.restore();
}

function paintNote(g, note, W, H, S) {
  const x = note.box[0] * W;
  const y = note.box[1] * H;
  const textPx = 40 * S;
  const cell = 92 * S;
  const pad = 20 * S;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = `400 ${textPx.toFixed(1)}px "NotoSansSC"`;
  const tw = g.measureText(note.text).width;
  const bw = cell + 2 * pad + tw;
  const bh = 84 * S;
  g.globalAlpha = note.alpha;
  g.fillStyle = 'rgba(14,32,72,0.56)';
  g.fillRect(x, y, bw, bh);
  g.strokeStyle = LINE_CSS;
  g.lineWidth = 1.4 * S;
  g.strokeRect(x, y, bw, bh);
  g.globalAlpha = note.alpha * 0.7;
  g.lineWidth = 0.8 * S;
  g.strokeRect(x + 5 * S, y + 5 * S, bw - 10 * S, bh - 10 * S);
  g.beginPath();
  g.moveTo(x + cell, y + 5 * S);
  g.lineTo(x + cell, y + bh - 5 * S);
  g.moveTo(x, y + bh);
  g.lineTo(x - 22 * S, y + bh + 20 * S);
  g.stroke();
  g.globalAlpha = note.alpha;
  g.lineWidth = 1.5 * S;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const s of [...lettering('NOTE', x + 16 * S, y + 14 * S, 14 * S).strokes, ...lettering(`${note.id}`, x + cell / 2, y + 38 * S, 30 * S, { align: 'center' }).strokes]) {
    tracePath(g, s, false);
    g.stroke();
  }
  g.beginPath();
  g.rect(x + cell + pad - 2, y, (tw + 4) * note.write, bh);
  g.clip();
  g.fillStyle = LINE_CSS;
  g.textBaseline = 'alphabetic';
  g.fillText(note.text, x + cell + pad, y + bh * 0.68);
  g.restore();
  if (note.write < 1) glowDot(g, x + cell + pad + tw * note.write, y + bh * 0.52, 9 * S, 0.9 * note.alpha);
}

export function paintFrame(g, size, st, assets) {
  const [W, H] = size;
  const { S, z, world, sheet } = viewMatrices(st, W, H);
  const e = st.params.weightExponent;
  const zoom = st.cam.zoom;
  const { w: SW, h: SH } = LAYOUT.sheet;
  const plates = buildPlates(st);
  const mid = parseHexColor(st.params.paperBlue);

  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.filter = 'none';
  g.fillStyle = `rgb(${DESK_RGB.join(',')})`;
  g.fillRect(0, 0, W, H);
  const deskPat = g.createPattern(assets.desk, 'repeat');
  deskPat?.setTransform?.(asDict(mmul(world, [1.8, 0, 0, 1.8, 0, 0])));
  g.fillStyle = deskPat ?? g.fillStyle;
  g.fillRect(0, 0, W, H);

  // the sheet lies on the table with a soft drop shadow
  g.setTransform(...sheet);
  g.shadowColor = 'rgba(0,0,0,0.6)';
  g.shadowBlur = 26 * S;
  g.shadowOffsetX = 9 * S;
  g.shadowOffsetY = 14 * S;
  g.fillStyle = `rgb(${mid.join(',')})`;
  g.fillRect(0, 0, SW, SH);
  g.shadowColor = 'rgba(0,0,0,0)';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(assets.sheet, 0, 0, SW, SH);

  // ink layer
  const ic = assets.ink.getContext('2d');
  ic.setTransform(1, 0, 0, 1, 0, 0);
  ic.globalCompositeOperation = 'source-over';
  ic.globalAlpha = 1;
  ic.clearRect(0, 0, W, H);
  ic.setTransform(...sheet);
  const heads = [...plates.heads];
  paintInk(ic, plates.ops, Math.pow(zoom, e - 1), heads);
  ic.globalCompositeOperation = 'destination-in';
  const grain = ic.createPattern(assets.grain, 'repeat');
  grain?.setTransform?.(asDict([1.4, 0, 0, 1.4, 0, 0]));
  ic.fillStyle = grain ?? '#ffffff';
  ic.fillRect(-10, -10, SW + 20, SH + 20);
  ic.globalCompositeOperation = 'source-over';

  g.setTransform(1, 0, 0, 1, 0, 0);
  const bleed = Math.max(0.6, 1.1 * screenLineWidth(WEIGHTS.contour, zoom, e, S));
  if (st.params.lineGlow > 0) {
    g.globalAlpha = 0.8 * st.params.lineGlow;
    g.filter = `blur(${bleed.toFixed(2)}px)`;
    g.drawImage(assets.ink, 0, 0);
    g.filter = 'none';
  }
  g.globalAlpha = 0.97;
  g.drawImage(assets.ink, 0, 0);
  g.globalAlpha = 1;

  paintBeam(g, st, sheet, z, assets.ink);

  // the pen: a small glowing nib at every stroke being drawn
  g.globalCompositeOperation = 'screen';
  for (const h of heads) {
    const [hx, hy] = mapPt(sheet, h);
    glowDot(g, hx, hy, 5.5 * S * Math.pow(zoom, 0.4), 0.85);
  }
  g.globalCompositeOperation = 'source-over';

  // the one red thing: the seal on the title block
  if (st.seal.alpha > 0) {
    const { cx, cy, w, h, tilt } = LAYOUT.seal;
    g.setTransform(...mmul(sheet, [Math.cos(tilt) * st.seal.scale, Math.sin(tilt) * st.seal.scale, -Math.sin(tilt) * st.seal.scale, Math.cos(tilt) * st.seal.scale, cx, cy]));
    g.globalAlpha = 0.95 * st.seal.alpha;
    g.drawImage(assets.seal, -w / 2, -h / 2, w, h);
    g.globalAlpha = 1;
  }

  for (const note of st.notes) paintNote(g, note, W, H, S);

  g.setTransform(1, 0, 0, 1, 0, 0);
  const vg = g.createRadialGradient(W / 2, H / 2, W * 0.32, W / 2, H / 2, W * 0.78);
  vg.addColorStop(0, 'rgba(0,0,0,0)');
  vg.addColorStop(1, 'rgba(0,0,0,0.38)');
  g.fillStyle = vg;
  g.fillRect(0, 0, W, H);
  g.restore();
  return plates;
}

function ensureAssets(prev, ctx2d, W, H, params) {
  const key = `${params.paperBlue}|${params.sealColor}`;
  const a = prev && prev.key === key ? prev : {
    key,
    sheet: rasterCanvas(ctx2d, makeSheetRaster(parseHexColor(params.paperBlue))),
    desk: rasterCanvas(ctx2d, deskTile()),
    grain: rasterCanvas(ctx2d, grainTile()),
    seal: sealCanvas(ctx2d, parseHexColor(params.sealColor)),
    ink: null,
  };
  if (!a.ink || a.ink.width !== W || a.ink.height !== H) a.ink = makeCanvas(ctx2d, W, H);
  return a;
}

// ---------------------------------------------------------------- still filter

/**
 * Any frame -> a cyanotype drawing: luminance edges become pale lines, dark areas get fine 45-degree shading,
 * both laid on the procedural sheet and revealed left to right over the first four seconds like a drafting pass.
 */
export function cyanotypeFilter(src, w, h, params, frame) {
  const T = cyanTones(parseHexColor(params.paperBlue));
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = (0.2126 * src[i * 4] + 0.7152 * src[i * 4 + 1] + 0.0722 * src[i * 4 + 2]) / 255;
  const at = (x, y) => lum[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
  const edge = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      edge[y * w + x] = smoothstep(0.06, 0.3, Math.hypot(gx, gy) / 4);
    }
  }
  const reveal = clamp(frame / (NATIVE_FPS * 4), 0, 1) * 1.3;
  const toSu = LAYOUT.sheet.w / Math.max(1, w);
  const glow = params.lineGlow;
  const out = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let halo = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) halo += edge[clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)];
      halo /= 9;
      const order = 0.7 * (x / w) + 0.3 * hash2d(x >> 3, y >> 3, 5);
      const lineOn = clamp((reveal - order) / 0.12, 0, 1);
      const hatchOn = clamp((reveal - order - 0.18) / 0.12, 0, 1);
      const l = lum[i];
      const spacing = l < 0.2 ? 4 : 7;
      const hatch = l < 0.42 && (x + y) % spacing === 0 ? 0.55 * smoothstep(0.42, 0.1, l) + 0.25 : 0;
      const grainK = 0.82 + 0.18 * valueNoise2d(x * 0.9, y * 0.9, 9);
      const a = clamp((edge[i] * 0.95 * lineOn + hatch * hatchOn) * grainK + halo * 0.35 * glow * lineOn, 0, 0.97);
      const paper = sheetColor(x * toSu, y * toSu, T);
      for (let c = 0; c < 3; c++) out[i * 4 + c] = lerp(paper[c], LINE_RGB[c], a);
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- card entry

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;
  let assets = null;
  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState;
        assets = ensureAssets(assets, ctx2d, W, H, st.params ?? params);
        return paintFrame(ctx2d, [W, H], st, assets);
      },
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return cyanotypeFilter(rgba, w, h, params, state.f);
      },
    },
    dispose() {
      state = null;
      assets = null;
    },
  };
}
