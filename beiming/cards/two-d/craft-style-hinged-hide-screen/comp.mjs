// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 shadow-puppet 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/shadow-puppet/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 关节皮偶幕：合成侧。三步出一帧：
// 1. 透光图：画布铺白，每片皮用正片叠底按奇偶规则填色（镂空不填、岛屿回填），叠皮纹，描墨线，钉铆钉；
//    正在按上或揭下的皮偶先画到离屏层，再整体虚化、按透明度叠回去；皮牌的字在离屏层上涂白，等于刻穿。
// 2. 逐像素：透光 × 幕后灯场（每盏一大团一小团高斯，带闪烁）× 布纹 × 曝光，1−exp 压缩，暖色泛光、暖棕暗角、颗粒。
// 3. 前景：漆木台框、幕边漫光、观众后脑剪影（Canvas 2D 直接画）。
// 皮片几何（轮廓、镂空、岛屿）在模块加载时用纯 JS 生成，Node 里可测；Path2D 与皮纹贴图只在浏览器里按需建。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import { CLOTH, FISHER, PENG, PLAQUE, affine, applyM, compose, evaluate } from './evaluate.mjs';

/** 屏上出现的全部文字（只用马善政子集里的字）。 */
export const SCREEN_TEXT = Object.freeze({ plaque: PLAQUE.text });

// ---------------------------------------------------------------- 颜色

const TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  TO_LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const ENC_N = 4096;
const TO_SRGB = new Uint8ClampedArray(ENC_N + 1);
for (let i = 0; i <= ENC_N; i++) {
  const v = i / ENC_N;
  TO_SRGB[i] = Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}
/** 1 − e^(−x) 查表，x 到 12 为止。 */
const TONE_MAX = 12;
const TONE_N = 6144;
const TONE = new Float32Array(TONE_N + 1);
for (let i = 0; i <= TONE_N; i++) TONE[i] = 1 - Math.exp(-(i / TONE_N) * TONE_MAX);
const tone = (x) => (x <= 0 ? 0 : x >= TONE_MAX ? 1 : TONE[(x * (TONE_N / TONE_MAX)) | 0]);

function hexRgb(hex) {
  const s = String(hex).trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  const v = Number.parseInt(full, 16);
  if (!Number.isFinite(v) || full.length !== 6) return [128, 128, 128];
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
/** 灯色换成线性、最亮通道归一。 */
function lampRgb(hex) {
  const lin = hexRgb(hex).map((c) => TO_LIN[c]);
  const m = Math.max(...lin, 1e-6);
  return lin.map((c) => c / m);
}

// 皮的染色（显示空间，正片叠底用）：三四种饱和色 + 生皮本色 + 墨。
const DYE = Object.freeze({
  hide: '#E9C894',
  paleHide: '#EED9AE',
  ochre: '#D79A30',
  vermilion: '#BF3524',
  indigo: '#4479A8',
  seaTeal: '#3E8C96',
  jade: '#4E9A72',
  paleJade: '#63B091',
  teal: '#6FB59A',
  olive: '#9CB27A',
  brown: '#B07A3C',
  tan: '#C99450',
  wood: '#5A3A22',
  rodWood: '#3B2414',
  panel: '#2E1A10',
  ink: '#1E140C',
});
const KNOT = '#F3E3C0';
const INK_LINE = 2.0;

// ---------------------------------------------------------------- 平面几何（纯 JS）

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];

/** 闭合 Catmull-Rom 样条：过每个控制点，每段取 m 个点。 */
function crClosed(pts, m = 6) {
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let j = 0; j < m; j++) out.push(crPoint(p0, p1, p2, p3, j / m));
  }
  return out;
}
function crOpen(pts, m = 6) {
  const n = pts.length;
  const out = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p3 = pts[Math.min(n - 1, i + 2)];
    for (let j = 0; j < m; j++) out.push(crPoint(p0, pts[i], pts[i + 1], p3, j / m));
  }
  out.push([...pts[n - 1]]);
  return out;
}
function crPoint(p0, p1, p2, p3, s) {
  const s2 = s * s;
  const s3 = s2 * s;
  return [0, 1].map((c) => 0.5 * (2 * p1[c] + (p2[c] - p0[c]) * s + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * s2 + (3 * p1[c] - p0[c] - 3 * p2[c] + p3[c]) * s3));
}
function cubicPts(p0, p1, p2, p3, n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const s = i / n;
    const r = 1 - s;
    out.push([0, 1].map((c) => r * r * r * p0[c] + 3 * r * r * s * p1[c] + 3 * r * s * s * p2[c] + s * s * s * p3[c]));
  }
  return out;
}
function arcPts(cx, cy, rx, ry, a0, a1, n) {
  return Array.from({ length: n }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / (n - 1);
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });
}

export function polyArea(poly) {
  let s = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) s += (poly[j][0] + poly[i][0]) * (poly[j][1] - poly[i][1]);
  return Math.abs(s) / 2;
}
export function pointIn(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segDist(px, py, a, b) {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy || 1e-12;
  const s = clamp(((px - a[0]) * vx + (py - a[1]) * vy) / l2, 0, 1);
  return Math.hypot(px - a[0] - s * vx, py - a[1] - s * vy);
}
export function edgeDist(poly, x, y) {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, segDist(x, y, poly[j], poly[i]));
  return d;
}
/** 两个不相交多边形之间的最小缝；相交返回 −1。 */
export function polyGap(A, B) {
  for (const p of A) if (pointIn(B, p[0], p[1])) return -1;
  for (const p of B) if (pointIn(A, p[0], p[1])) return -1;
  let d = Infinity;
  for (const p of A) d = Math.min(d, edgeDist(B, p[0], p[1]));
  for (const p of B) d = Math.min(d, edgeDist(A, p[0], p[1]));
  return d;
}
function circleOf(poly) {
  let cx = 0;
  let cy = 0;
  for (const p of poly) { cx += p[0]; cy += p[1]; }
  cx /= poly.length;
  cy /= poly.length;
  let r = 0;
  for (const p of poly) r = Math.max(r, Math.hypot(p[0] - cx, p[1] - cy));
  return { x: cx, y: cy, r };
}
function bboxOf(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return [x0, y0, x1, y1];
}

// ---------------------------------------------------------------- 刻刀：镂空形状

const circleHole = (cx, cy, r, n = 14) => arcPts(cx, cy, r, r, 0, Math.PI * 2 * (1 - 1 / n), n);
/** 月牙（鳞）：圆 C1 去掉沿 dir 偏移 d 的同径圆 C2；厚的一侧背向 dir。 */
function crescent(cx, cy, r, d, ang, n = 10) {
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  const c2 = [cx + d * ux, cy + d * uy];
  const h = Math.sqrt(Math.max(0, r * r - (d * d) / 4));
  const mid = [cx + (d / 2) * ux, cy + (d / 2) * uy];
  const xp = [mid[0] - h * uy, mid[1] + h * ux];
  const xm = [mid[0] + h * uy, mid[1] - h * ux];
  const angOn = (c, p) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const sweep = (c, from, to, dirSign) => {
    let a0 = angOn(c, from);
    let a1 = angOn(c, to);
    if (dirSign > 0 && a1 < a0) a1 += Math.PI * 2;
    if (dirSign < 0 && a1 > a0) a1 -= Math.PI * 2;
    return arcPts(c[0], c[1], r, r, a0, a1, n);
  };
  // 外弧走 C1 背向 dir 的长弧，内弧走 C2 的同侧短弧回来。
  const outer = sweep([cx, cy], xp, xm, 1);
  const inner = sweep(c2, xm, xp, -1).slice(1, -1);
  const test = outer[Math.floor(n / 2)];
  if ((test[0] - cx) * ux + (test[1] - cy) * uy > 0) {
    return [...sweep([cx, cy], xp, xm, -1), ...sweep(c2, xm, xp, 1).slice(1, -1)];
  }
  return [...outer, ...inner];
}
/** 两头尖的细缝。 */
function slit(x0, y0, x1, y1, w, n = 7) {
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const left = [];
  const right = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const hw = w * Math.sin(Math.PI * s) ** 0.75;
    const px = lerp(x0, x1, s);
    const py = lerp(y0, y1, s);
    left.push([px + nx * hw, py + ny * hw]);
    if (i > 0 && i < n) right.push([px - nx * hw, py - ny * hw]);
  }
  return [...left, ...right.reverse()];
}
/** 沿折线的渐细缝（卷云、卷浪、地层）；taper = 'both' 两头尖，'tail' 头粗尾尖。 */
function curveSlit(pts, w, taper = 'both') {
  const n = pts.length;
  const left = [];
  const right = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / len;
    const ny = (b[0] - a[0]) / len;
    const s = i / (n - 1);
    const hw = taper === 'both' ? w * Math.sin(Math.PI * s) ** 0.6 : w * (1 - s) ** 0.7 * smoothstep(0, 0.08, s + 0.02);
    left.push([pts[i][0] + nx * hw, pts[i][1] + ny * hw]);
    right.push([pts[i][0] - nx * hw, pts[i][1] - ny * hw]);
  }
  return [...left, ...right.slice(1, -1).reverse()];
}
/** 卷云：从外圈往圆心收的螺旋缝，外头粗、里头细。 */
function spiralSlit(cx, cy, r, turns = 1.15, w = 3, flip = 1, a0 = 0) {
  const n = 34;
  const pts = Array.from({ length: n }, (_, i) => {
    const s = i / (n - 1);
    const a = a0 + flip * s * turns * Math.PI * 2;
    const rr = r * (1 - 0.78 * s);
    return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
  });
  return curveSlit(pts, w, 'tail');
}
const diamond = (cx, cy, sx, sy) => [[cx, cy - sy], [cx + sx, cy], [cx, cy + sy], [cx - sx, cy]];
const square = (cx, cy, s) => [[cx - s, cy - s], [cx + s, cy - s], [cx + s, cy + s], [cx - s, cy + s]];
/** 铜钱：圆孔里留一块方皮。 */
const coin = (cx, cy, r) => ({ hole: circleHole(cx, cy, r), islands: [diamond(cx, cy, r * 0.5, r * 0.5)] });

// ---------------------------------------------------------------- 皮片：轮廓 + 刻孔（只在轮廓内、彼此留皮条）

function makePiece(outline, dye, { paints = [], keep = [] } = {}) {
  return { outline, dye, paints, keep, holes: [], islands: [], circles: [], box: bboxOf(outline) };
}

/** 刻一个孔：孔的每个点都要在轮廓内、离边至少 margin，和已有孔之间至少留 gap 宽的皮条，避开铆钉位。 */
function carve(pc, hole, islands = [], margin = 2.6, gap = 2.2) {
  const c = circleOf(hole);
  for (const k of pc.keep) if (Math.hypot(c.x - k[0], c.y - k[1]) < c.r + k[2]) return false;
  for (const p of hole) {
    if (!pointIn(pc.outline, p[0], p[1]) || edgeDist(pc.outline, p[0], p[1]) < margin) return false;
  }
  for (let i = 0; i < pc.holes.length; i++) {
    const o = pc.circles[i];
    if (Math.hypot(c.x - o.x, c.y - o.y) > c.r + o.r + gap) continue;
    if (polyGap(hole, pc.holes[i]) < gap) return false;
  }
  pc.holes.push(hole);
  pc.circles.push(c);
  pc.islands.push(...islands);
  return true;
}
const carveCoin = (pc, cx, cy, r) => {
  const c = coin(cx, cy, r);
  return carve(pc, c.hole, c.islands);
};
/** 一片交错排的鳞：row 间距 0.6 步长，奇数行错半步。 */
function scaleField(pc, x0, y0, x1, y1, step, r, d, ang) {
  let row = 0;
  for (let y = y0; y <= y1; y += step * 0.6, row++) {
    for (let x = x0 + (row % 2) * step * 0.5; x <= x1; x += step) carve(pc, crescent(x, y, r, d, ang));
  }
}
/** 菱格网：只留细皮条。 */
function latticeField(pc, x0, y0, x1, y1, step, strip) {
  let row = 0;
  for (let y = y0; y <= y1; y += step / 2, row++) {
    for (let x = x0 + (row % 2) * step * 0.5; x <= x1; x += step) carve(pc, diamond(x, y, step / 2 - strip, step / 2 - strip), [], 2.4, strip * 0.9);
  }
}

/** 一片皮的镂空占比（孔面积 − 回填岛面积）/ 轮廓面积。 */
export function carveRatio(pc) {
  const holes = pc.holes.reduce((s, h) => s + polyArea(h), 0);
  const isl = pc.islands.reduce((s, h) => s + polyArea(h), 0);
  return (holes - isl) / polyArea(pc.outline);
}

// ---------------------------------------------------------------- 皮偶库

function buildHull() {
  const segs = [
    [[-228, -50], [-215, -28], [-200, -22], [-175, -20]],
    [[-175, -20], [-60, -18], [80, -18], [172, -22]],
    [[172, -22], [205, -24], [230, -40], [246, -66]],
    [[246, -66], [252, -52], [238, -22], [210, 10]],
    [[210, 10], [150, 46], [-100, 52], [-172, 22]],
    [[-172, 22], [-200, 8], [-226, -20], [-228, -50]],
  ];
  const outline = segs.flatMap((s, i) => cubicPts(...s, i === 1 || i === 4 ? 40 : 14));
  const pc = makePiece(outline, DYE.hide, {
    paints: [
      { polys: [[[-240, -40], [260, -44], [260, -6], [-240, -4]]], dye: DYE.vermilion },
      { polys: [[[-240, 16], [260, 16], [260, 70], [-240, 70]]], dye: DYE.brown },
    ],
  });
  for (let x = -150; x <= 160; x += 26) carveCoin(pc, x, -12.5, 5.6);
  for (let x = -140; x < 170; x += 58) carve(pc, slit(x, 4, x + 48, 4, 2.4));
  for (let x = -120; x < 150; x += 58) carve(pc, slit(x + 20, 13, x + 62, 13.5, 2));
  scaleField(pc, -150, 26, 170, 36, 18, 8, 4, -Math.PI / 2);
  carve(pc, spiralSlit(226, -40, 11, 1.1, 2.6, -1, 2.2));
  carve(pc, spiralSlit(-206, -28, 10, 1.1, 2.4, 1, 0.9));
  return pc;
}
function buildPole() {
  return makePiece([[186, -20], [193, -20], [193, -145], [222, -143], [222, -150], [186, -153]], DYE.wood);
}
function buildLantern() {
  const pc = makePiece(arcPts(0, 32, 13, 17, 0, Math.PI * 2 * (1 - 1 / 28), 28), DYE.vermilion);
  for (const x of [-7, 0, 7]) carve(pc, slit(x, 20, x, 44, 2.2 - Math.abs(x) * 0.08), [], 1.8, 1.8);
  return pc;
}
function buildLanternCap() {
  return makePiece([[-8, 11], [8, 11], [6, 17], [-6, 17]], DYE.ink);
}

function buildTorso() {
  const outline = crClosed([[20, 4], [26, -30], [27, -70], [19, -99], [10, -112], [5, -121], [-8, -121], [-21, -107], [-25, -70], [-23, -30], [-21, 4]], 8);
  const keep = [[FISHER.shoulderNear[0], FISHER.shoulderNear[1], 9], [FISHER.shoulderFar[0], FISHER.shoulderFar[1], 9], [0, -FISHER.torsoLen, 8], [0, 0, 7]];
  const pc = makePiece(outline, DYE.jade, {
    keep,
    paints: [
      { polys: [[[-30, -22], [32, -22], [32, -6], [-30, -6]]], dye: DYE.ochre },
      { polys: [arcPts(0, -104, 22, 12, 0, Math.PI * 2, 24)], dye: DYE.vermilion },
    ],
  });
  for (const x of [-12, 2, 16]) carveCoin(pc, x, -14, 4.6);
  scaleField(pc, -20, -92, 24, -30, 13, 7.2, 3.4, -Math.PI / 2);
  return pc;
}
function buildSkirt() {
  const pc = makePiece(crClosed([[-22, -6], [22, -6], [30, 30], [35, 68], [0, 73], [-35, 70], [-30, 30]], 6), DYE.ochre, { keep: [[0, 0, 8]] });
  latticeField(pc, -32, 8, 32, 66, 13, 2.3);
  return pc;
}
function buildHead() {
  const face = crOpen([[10, 3], [16, -8], [28, -6], [31, -20], [29, -31], [33, -35], [41, -44], [31, -51], [33, -59], [29, -67]], 5);
  const hat = [[92, -70], [90, -76], [48, -100], [6, -127], [-2, -127], [-44, -98], [-80, -68], [-78, -61]];
  const back = crOpen([[-26, -63], [-33, -42], [-26, -20], [-14, -6], [-12, 3]], 5);
  const outline = [...face, ...hat, ...back];
  const pc = makePiece(outline, DYE.hide, {
    keep: [[0, 0, 8]],
    paints: [
      { polys: [[[-90, -64], [100, -68], [100, -140], [-90, -140]]], dye: DYE.ochre },
      { polys: [[[-46, -70], [56, -73], [52, -83], [-40, -80]]], dye: DYE.vermilion },
      { polys: [[[8, -22], [32, -22], [32, -8], [26, -3], [10, 3], [4, -10]]], dye: DYE.ink },
      { polys: [[[-36, -64], [-12, -63], [-9, -42], [-14, -16], [-28, -12], [-37, -40]]], dye: DYE.ink },
    ],
  });
  // 开脸：脸部挖空只沿侧影留一条细皮，眼和眉是回填的细条。
  const faceHole = crClosed([[12, -26], [23, -30], [27, -36], [34, -44], [26, -49], [27, -57], [23, -62], [6, -62], [2, -46], [6, -33]], 4);
  const eye = crClosed([[13, -52], [19, -54.5], [25, -52.5], [19, -50.5]], 3);
  const brow = [[11, -57.6], [25, -59], [25, -57.4], [11, -56.4]];
  carve(pc, faceHole, [eye, brow], 2.4);
  for (let i = 0; i < 6; i++) {
    const bx = lerp(-64, 76, i / 5);
    const by = lerp(-68, -72, i / 5);
    const ax = 2;
    const ay = -127;
    carve(pc, slit(lerp(ax, bx, 0.22), lerp(ay, by, 0.22), lerp(ax, bx, 0.8), lerp(ay, by, 0.8), 3.4), [], 2.2, 2);
  }
  return pc;
}
function capsule(len, r0, r1) {
  return [...arcPts(0, 0, r0, r0, Math.PI / 2, (Math.PI * 3) / 2, 12), ...arcPts(len, 0, r1, r1, -Math.PI / 2, Math.PI / 2, 12)];
}
function buildUpperArm() {
  const pc = makePiece(capsule(FISHER.upperArm, 10, 8.5), DYE.vermilion, { keep: [[0, 0, 7], [FISHER.upperArm, 0, 7]] });
  carve(pc, slit(15, -3.6, 52, -3.2, 2.4));
  carve(pc, slit(15, 3.6, 52, 3.2, 2.4));
  return pc;
}
function buildForeArm() {
  const L = FISHER.foreArm;
  const pc = makePiece(capsule(L, 8.5, 6.8), DYE.vermilion, {
    keep: [[0, 0, 7], [L, 0, 6]],
    paints: [{ polys: [[[L - 16, -12], [L - 6, -12], [L - 6, 12], [L - 16, 12]]], dye: DYE.ochre }],
  });
  carve(pc, slit(12, 0, 36, 0, 2.6));
  return pc;
}
function buildHand() {
  return makePiece(crClosed([[-5, -7], [8, -8.5], [14, -3], [13, 5], [4, 8.5], [-6, 6]], 4), DYE.hide);
}
function buildRod() {
  return makePiece([[-18, -3.2], [FISHER.rodLen, -1], [FISHER.rodLen, 1], [-18, 3.4]], DYE.rodWood);
}
function buildFloat() {
  const pc = makePiece(circleHole(0, 0, 7.5, 18), DYE.vermilion);
  carve(pc, circleHole(0, 0, 2.6, 10), [], 1.5);
  return pc;
}

/** 鲲：头朝左，钝圆头、背鳍成帆、尾柄收窄；尾鳍和胸鳍是铆上的另两片。 */
function kunContour(s) {
  const bump = Math.sin(Math.PI * Math.min(0.999, s) ** 0.72) ** 0.9;
  let top = -(20 + 72 * bump);
  if (s > 0.42 && s < 0.72) {
    const q = (s - 0.42) / 0.3;
    top -= 44 * Math.sin(Math.PI * q) ** 1.2 + 5 * Math.abs(Math.sin(q * Math.PI * 7));
  }
  let bot = 16 + 52 * bump;
  if (s > 0.62 && s < 0.78) bot += 18 * Math.sin(Math.PI * ((s - 0.62) / 0.16));
  return [top, bot];
}
const KUN_X0 = -262;
const KUN_X1 = 215;
function buildKunBody() {
  const N = 90;
  const xs = (s) => lerp(KUN_X0, KUN_X1, s);
  const topPts = Array.from({ length: N + 1 }, (_, i) => [xs(i / N), kunContour(i / N)[0]]);
  const botPts = Array.from({ length: N + 1 }, (_, i) => [xs(1 - i / N), kunContour(1 - i / N)[1]]);
  const nose = arcPts(KUN_X0, -2, 10, 18, Math.PI / 2 + 0.15, (Math.PI * 3) / 2 - 0.15, 10);
  const outline = [...nose, ...topPts.slice(1), ...botPts.slice(0, -1)];
  const pc = makePiece(outline, DYE.paleJade, {
    keep: [[-118, 40, 14], [KUN_X1, -2, 16]],
    paints: [{ polys: [[[-300, -200], [260, -200], [260, -4], [-300, -10]]], dye: DYE.indigo }],
  });
  carveCoin(pc, -212, -20, 11);
  carve(pc, curveSlit(arcPts(-236, 2, 44, 52, -0.95, 0.85, 16), 4.2));
  carve(pc, curveSlit(arcPts(-246, 12, 22, 9, 0.1, 1.4, 8), 2.2));
  scaleField(pc, -175, -84, 196, 64, 22, 12, 5.6, Math.PI);
  for (let i = 0; i < 6; i++) {
    const s = 0.45 + i * 0.045;
    const x = xs(s);
    const top = kunContour(s)[0];
    carve(pc, slit(x - 4, top + 8, x + 8, top + 40, 2.6), [], 2.2, 1.8);
  }
  for (let s = 0.12; s < 0.62; s += 0.045) carve(pc, circleHole(xs(s), kunContour(s)[1] * 0.72, 3.4, 10));
  return pc;
}
function buildKunTail() {
  const pc = makePiece(crClosed([[-6, -20], [30, -24], [70, -50], [128, -86], [112, -42], [84, -2], [116, 46], [128, 76], [70, 44], [30, 22], [-6, 20], [-22, 0]], 5), DYE.jade, { keep: [[0, 0, 12]] });
  for (let i = 0; i < 7; i++) {
    const a = lerp(-0.68, 0.62, i / 6);
    const L = 62 + 34 * Math.abs(Math.sin(a * 1.6));
    carve(pc, slit(18 * Math.cos(a), 18 * Math.sin(a), (18 + L) * Math.cos(a), (18 + L) * Math.sin(a), 3.2), [], 2.4, 2);
  }
  return pc;
}
function buildKunFin() {
  const pc = makePiece(crClosed([[-12, -8], [12, -8], [40, 20], [64, 60], [30, 48], [4, 22], [-14, 6]], 5), DYE.jade, { keep: [[0, 0, 9]] });
  for (let i = 0; i < 3; i++) carve(pc, slit(8 + i * 4, 6 + i * 2, 30 + i * 8, 26 + i * 8, 2.6), [], 2, 2);
  return pc;
}

/** 鹏：头朝右，冠羽三尖，身上倒鳞，胸口一朵卷云。 */
function buildPengBody() {
  const outline = crClosed([
    [-156, -6], [-110, -30], [-40, -44], [20, -42], [60, -36], [82, -46], [98, -62], [96, -80], [80, -104], [104, -86],
    [100, -114], [118, -88], [130, -86], [142, -76], [176, -70], [190, -64], [170, -58], [140, -56], [126, -40],
    [98, -10], [70, 18], [20, 34], [-40, 32], [-110, 18], [-156, 10],
  ], 5);
  const pc = makePiece(outline, DYE.vermilion, {
    keep: [[PENG.wingRivet[0], PENG.wingRivet[1], 18], [PENG.farWingRivet[0], PENG.farWingRivet[1], 16], [PENG.tailBase[0], PENG.tailBase[1], 10]],
    paints: [{ polys: [[[-70, 2], [112, -34], [112, 60], [-70, 60]]], dye: DYE.ochre }],
  });
  carveCoin(pc, 134, -72, 6.6);
  carve(pc, spiralSlit(58, 4, 15, 1.15, 3, 1, 3.4));
  scaleField(pc, -136, -36, 60, 26, 18, 10, 4.6, 0);
  for (let x = 66; x <= 116; x += 12) carve(pc, diamond(x, -44 - (x - 66) * 0.3, 3.4, 4.6), [], 2.2, 2);
  return pc;
}
/** 翼：根部圆铆、前缘一道弧、后缘七枚羽尖。 */
const WING_TIPS = 7;
function wingTrail(s) {
  const [a, b, c] = [[-58, -272], [-104, -168], [-42, -18]];
  return [(1 - s) ** 2 * a[0] + 2 * s * (1 - s) * b[0] + s * s * c[0], (1 - s) ** 2 * a[1] + 2 * s * (1 - s) * b[1] + s * s * c[1]];
}
function buildPengWing() {
  const lead = crOpen([[-16, 14], [-2, 16], [14, 6], [20, -20], [24, -84], [14, -152], [-20, -222], [-58, -272]], 6);
  const trail = [];
  for (let k = 0; k < WING_TIPS; k++) {
    const s0 = k / WING_TIPS;
    const s1 = (k + 1) / WING_TIPS;
    const tip = wingTrail(s0);
    const notch = wingTrail((s0 + s1) / 2);
    const nx = notch[0] + 16;
    const ny = notch[1] + 4;
    trail.push(tip, [lerp(tip[0], nx, 0.55) - 6, lerp(tip[1], ny, 0.55) + 6], [nx, ny]);
  }
  trail.push(wingTrail(1), [-34, 8]);
  const pc = makePiece([...lead, ...trail.slice(1)], DYE.ochre, {
    keep: [[0, 0, 14]],
    paints: [{ polys: [arcPts(0, -10, 46, 64, 0, Math.PI * 2, 30)], dye: DYE.vermilion }],
  });
  for (let k = 0; k < WING_TIPS; k++) {
    const tip = wingTrail(k / WING_TIPS);
    const inner = [lerp(tip[0], 10, 0.62), lerp(tip[1], -40 - k * 12, 0.62)];
    carve(pc, slit(lerp(tip[0], inner[0], 0.1), lerp(tip[1], inner[1], 0.1), inner[0], inner[1], 3.4), [], 2.4, 2);
  }
  scaleField(pc, -30, -120, 16, -24, 14, 8, 2.8, -Math.PI / 2);
  return pc;
}
/** 尾羽的一节：长 plumeSeg 的柳叶，中间一道缝。 */
function buildPlumeLeaf(dye) {
  const L = PENG.plumeSeg;
  const pc = makePiece(slit(-4, 0, L + 6, 0, 8.5, 12), dye, { keep: [[0, 0, 5]] });
  carve(pc, slit(10, 0, L - 6, 0, 2.2, 8), [], 1.8);
  return pc;
}

/** 皮牌：朱红边框、深色心子、两枚铜钱角花；「北冥」在绘制时刻穿。 */
function roundRect(w, h, r) {
  const x = w / 2 - r;
  const y = h / 2 - r;
  return [
    ...arcPts(x, -y, r, r, -Math.PI / 2, 0, 6), ...arcPts(x, y, r, r, 0, Math.PI / 2, 6),
    ...arcPts(-x, y, r, r, Math.PI / 2, Math.PI, 6), ...arcPts(-x, -y, r, r, Math.PI, Math.PI * 1.5, 6),
  ];
}
function buildPlaque() {
  const { w, h } = PLAQUE;
  const pc = makePiece(roundRect(w, h, 14), DYE.vermilion, {
    keep: [[0, 0, 0]],
    paints: [{ polys: [roundRect(w - 30, h - 30, 8)], dye: DYE.panel }],
  });
  const bx = w / 2 - 7.5;
  const by = h / 2 - 7.5;
  for (let x = -bx + 14; x <= bx - 14; x += 20) {
    for (const y of [-by, by]) carve(pc, square(x, y, 3.6), [square(x, y, 1.4)], 2, 2);
  }
  for (let y = -by + 18; y <= by - 18; y += 20) {
    for (const x of [-bx, bx]) carve(pc, square(x, y, 3.6), [square(x, y, 1.4)], 2, 2);
  }
  for (const x of [-138, 138]) carveCoin(pc, x, 0, 13);
  return pc;
}

/** 远处的岛：两座峰，沿山脊刻几道地层缝，峰顶附近几个云孔。 */
const ridgeAt = (x) => {
  const peak = (cx, h, w) => h * Math.max(0, 1 - ((x - cx) / w) ** 2) ** 0.8;
  return 262 - Math.max(peak(520, 205, 150), peak(690, 160, 160), 18) - 4 * Math.sin(x / 23);
};
function buildIsland() {
  const top = [];
  for (let x = 372; x <= 840; x += 6) top.push([x, ridgeAt(x)]);
  const pc = makePiece([...top, [840, 310], [372, 310]], DYE.olive);
  for (let d = 22; d <= 140; d += 20) {
    for (let x0 = 392 + (d % 40); x0 < 820; x0 += 104) {
      const pts = [];
      for (let x = x0; x <= x0 + 86; x += 6) pts.push([x, ridgeAt(x) + d]);
      carve(pc, curveSlit(pts, 3.2), [], 3, 2.4);
    }
  }
  for (const [x, y, r] of [[512, 84, 5], [528, 96, 4], [498, 100, 3.5], [688, 128, 5], [702, 140, 4]]) carve(pc, circleHole(x, y, r), [], 2.5);
  return pc;
}
function buildCloud(flip) {
  const raw = [[-130, 10], [-112, -20], [-82, -34], [-62, -52], [-20, -54], [0, -40], [20, -60], [60, -58], [82, -36], [112, -30], [130, 0], [100, 22], [40, 18], [0, 26], [-50, 20], [-100, 24]];
  const pc = makePiece(crClosed(raw.map(([x, y]) => [x * flip, y]), 6), DYE.paleHide);
  carve(pc, spiralSlit(-66 * flip, -16, 20, 1.2, 3.2, flip, 0.4));
  carve(pc, spiralSlit(40 * flip, -26, 22, 1.2, 3.2, -flip, 2.6));
  for (const [x, y] of [[-14, -14], [92, -6], [-104, 6], [10, 8]]) carve(pc, circleHole(x * flip, y, 4), [], 3);
  return pc;
}

/** 浪条：横贯全幕、比幕宽，左右滑动；上沿是一排浪头，身上刻鱼鳞浪。 */
function buildWaves(top, period, depth, sharp, dye, scale, curls) {
  const outline = [];
  for (let x = -900; x <= 900; x += 4) {
    const c = 0.5 + 0.5 * Math.cos((2 * Math.PI * x) / period);
    outline.push([x, top - depth * c ** sharp]);
  }
  outline.push([900, 480], [-900, 480]);
  const pc = makePiece(outline, dye);
  if (curls) {
    for (let x = -900; x <= 900; x += period) carve(pc, spiralSlit(x + period * 0.08, top - depth * 0.35, depth * 0.62, 1.05, 2.8, 1, Math.PI * 1.1), [], 2.4);
  }
  scaleField(pc, -890, top + scale.y0, 890, top + scale.y1, scale.step, scale.r, scale.d, -Math.PI / 2);
  return pc;
}
function buildBorder() {
  const pc = makePiece([[-900, 400], [900, 400], [900, 480], [-900, 480]], DYE.tan);
  for (let x = -890; x < 890; x += 84) {
    carve(pc, slit(x, 408, x + 76, 408, 2, 10), [], 2, 2);
    carve(pc, slit(x + 30, 446, x + 106, 446, 1.6, 10), [], 2, 2);
  }
  for (let x = -884, i = 0; x < 890; x += 30, i++) {
    if (i % 2) carveCoin(pc, x, 428.5, 7);
    else carve(pc, square(x, 428.5, 8), [square(x, 428.5, 3.4)], 2, 2);
  }
  return pc;
}

export const PIECES = Object.freeze({
  hull: buildHull(),
  pole: buildPole(),
  lantern: buildLantern(),
  lanternCap: buildLanternCap(),
  torso: buildTorso(),
  skirt: buildSkirt(),
  head: buildHead(),
  upperArm: buildUpperArm(),
  foreArm: buildForeArm(),
  hand: buildHand(),
  rod: buildRod(),
  float: buildFloat(),
  kunBody: buildKunBody(),
  kunTail: buildKunTail(),
  kunFin: buildKunFin(),
  pengBody: buildPengBody(),
  pengWing: buildPengWing(),
  plumeA: buildPlumeLeaf(DYE.ochre),
  plumeB: buildPlumeLeaf(DYE.vermilion),
  plaque: buildPlaque(),
  island: buildIsland(),
  cloudL: buildCloud(1),
  cloudR: buildCloud(-1),
  wavesFar: buildWaves(250, 64, 13, 2, DYE.teal, { y0: 20, y1: 150, step: 26, r: 13, d: 6 }, false),
  wavesNear: buildWaves(332, 112, 24, 3, DYE.seaTeal, { y0: 16, y1: 70, step: 30, r: 15, d: 6.4 }, true),
  border: buildBorder(),
});

// ---------------------------------------------------------------- 布纹与灯场（纯 JS）

const FIB_N = 256;
const FIB_MASK = FIB_N - 1;
/** 布面纤维与小斑点：每单位一格、周期平铺，值约 −1..1。 */
const FIBRE = (() => {
  const t = new Float32Array(FIB_N * FIB_N);
  const rng = makeRng('hinged-hide-screen/cloth-fibre');
  for (let s = 0; s < 900; s++) {
    let x = rng.next() * FIB_N;
    let y = rng.next() * FIB_N;
    const vertical = rng.next() < 0.5;
    const len = 6 + rng.next() * 26;
    const amp = rng.next() < 0.6 ? 0.7 : -0.6;
    for (let k = 0; k < len; k++) {
      t[((y | 0) & FIB_MASK) * FIB_N + ((x | 0) & FIB_MASK)] += amp;
      if (vertical) { y += 1; x += (rng.next() - 0.5) * 0.6; } else { x += 1; y += (rng.next() - 0.5) * 0.6; }
    }
  }
  for (let i = 0; i < t.length; i++) t[i] = clamp(t[i] * 0.6 + (rng.next() - 0.5) * 0.5, -1, 1);
  return t;
})();
/** 布的薄厚不匀：覆盖台框以内的大块斑，8 单位一格双线性取。 */
const BLOT_CELL = 8;
const BLOT_X0 = -1000;
const BLOT_Y0 = -640;
const BLOT_W = 251;
const BLOT_H = 161;
const BLOTCH = (() => {
  const t = new Float32Array(BLOT_W * BLOT_H);
  for (let j = 0; j < BLOT_H; j++) {
    for (let i = 0; i < BLOT_W; i++) {
      const x = BLOT_X0 + i * BLOT_CELL;
      const y = BLOT_Y0 + j * BLOT_CELL;
      t[j * BLOT_W + i] = 0.55 * valueNoise2d(x / 210, y / 190, 71) + 0.3 * valueNoise2d(x / 70, y / 64, 72) + 0.15 * valueNoise2d(x / 24, y / 30, 73);
    }
  }
  return t;
})();
function blotchAt(x, y) {
  const gx = clamp((x - BLOT_X0) / BLOT_CELL, 0, BLOT_W - 1.001);
  const gy = clamp((y - BLOT_Y0) / BLOT_CELL, 0, BLOT_H - 1.001);
  const i = gx | 0;
  const j = gy | 0;
  const fx = gx - i;
  const fy = gy - j;
  const a = BLOTCH[j * BLOT_W + i];
  const b = BLOTCH[j * BLOT_W + i + 1];
  const c = BLOTCH[(j + 1) * BLOT_W + i];
  const d = BLOTCH[(j + 1) * BLOT_W + i + 1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** 灯场：每盏灯一团宽光（σ 600）加一小团热点（σ 110，峰值 2.4 倍），再加按灯数计的漫射底光。 */
export const LIGHT = Object.freeze({ sigmaBroad: 680, sigmaHot: 110, hotGain: 2.4, ambient: 0.36, hotWhite: 0.35 });
const IB = 1 / (2 * LIGHT.sigmaBroad ** 2);
const IH = 1 / (2 * LIGHT.sigmaHot ** 2);
const ROOM = [0.004, 0.0024, 0.0014];
const BLOOM_TINT = [1, 0.8, 0.56];
const VIGNETTE = [0.62, 0.42, 0.24];

/** 幕布上某点的宽光与热点强度（不含曝光与灯色）。 */
export function lightAt(st, x, y) {
  let broad = 0;
  let hot = 0;
  let sum = 0;
  for (const l of st.light.lamps) {
    const I = l.level * l.flicker;
    if (I <= 0) continue;
    const r2 = (x - l.x) ** 2 + (y - l.y) ** 2;
    broad += I * Math.exp(-r2 * IB);
    hot += I * Math.exp(-r2 * IH);
    sum += I;
  }
  return { broad: broad + LIGHT.ambient * sum, hot: LIGHT.hotGain * hot };
}

function boxBlur(src, w, h, r, out) {
  const tmp = new Float32Array(src.length);
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[(y * w + clamp(k, 0, w - 1)) * 3 + c];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + c] = acc * norm;
        acc += src[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - src[(y * w + Math.max(0, x - r)) * 3 + c];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[(clamp(k, 0, h - 1) * w + x) * 3 + c];
      for (let y = 0; y < h; y++) {
        out[(y * w + x) * 3 + c] = acc * norm;
        acc += tmp[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - tmp[(Math.max(0, y - r) * w + x) * 3 + c];
      }
    }
  }
}

/**
 * 透光图 → 画面。src 是显示空间 RGBA（白 = 全透），view = { cx, cy, k, rect }：
 * 屏幕像素 (px, py) 对应幕布坐标 (cx + (px − W/2)/k, cy + (py − H/2)/k)，rect 以外是暗的观众厅。
 */
export function shadeScreen(src, W, H, st, view) {
  const { cx, cy, k, rect } = view;
  const lc = lampRgb(st.params.lampColor);
  const hc = lc.map((c) => lerp(c, 1, LIGHT.hotWhite));
  const expo = st.light.exposure;
  const weaveK = st.params.clothWeave;
  // 灯场每 8 像素取一格，双线性插值。
  const G = 8;
  const gw = Math.ceil(W / G) + 1;
  const gh = Math.ceil(H / G) + 1;
  const LB = new Float32Array(gw * gh);
  const LH = new Float32Array(gw * gh);
  for (let j = 0; j < gh; j++) {
    for (let i = 0; i < gw; i++) {
      const L = lightAt(st, cx + (i * G - W / 2) / k, cy + (j * G - H / 2) / k);
      LB[j * gw + i] = L.broad;
      LH[j * gw + i] = L.hot;
    }
  }
  const ux = new Float32Array(W);
  const sx = new Float32Array(W);
  for (let x = 0; x < W; x++) {
    ux[x] = cx + (x + 0.5 - W / 2) / k;
    sx[x] = Math.sin(ux[x] * 2.4);
  }
  // 布纹线距约 2.6 单位：缩得太小会出摩尔纹，按每根线占几个像素淡出。
  const weaveAmp = weaveK * smoothstep(1.4, 3.2, 2.6 * k);
  const lin = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    const vy = cy + (y + 0.5 - H / 2) / k;
    const sy = Math.sin(vy * 2.4);
    const gy = y / G;
    const j = Math.min(gh - 2, gy | 0);
    const fy = gy - j;
    const fibRow = ((Math.floor(vy) & FIB_MASK) * FIB_N);
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const vx = ux[x];
      if (vx < rect.x0 || vx > rect.x1 || vy < rect.y0 || vy > rect.y1) {
        lin[o] = ROOM[0];
        lin[o + 1] = ROOM[1];
        lin[o + 2] = ROOM[2];
        continue;
      }
      const gx = x / G;
      const i = Math.min(gw - 2, gx | 0);
      const fx = gx - i;
      const q = j * gw + i;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const lb = LB[q] * w00 + LB[q + 1] * w10 + LB[q + gw] * w01 + LB[q + gw + 1] * w11;
      const lh = LH[q] * w00 + LH[q + 1] * w10 + LH[q + gw] * w01 + LH[q + gw + 1] * w11;
      const fib = FIBRE[fibRow + (Math.floor(vx) & FIB_MASK)];
      const weave = 0.5 + 0.5 * sx[x] * sy;
      const edge = Math.min(vx - rect.x0, rect.x1 - vx, vy - rect.y0, rect.y1 - vy);
      const cl = (1 - weaveAmp * (0.05 * weave + 0.035 * fib) - weaveK * 0.16 * (blotchAt(vx, vy) - 0.5)) * (0.72 + 0.28 * smoothstep(0, 60, edge));
      const si = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const L = lb * lc[c] + lh * hc[c];
        lin[o + c] = tone(expo * L * TO_LIN[src[si + c]] * cl);
      }
    }
  }
  // 暖色泛光：四分之一分辨率取亮部，两遍盒式模糊近似高斯，再加回去。
  const bloom = st.params.bloomGain;
  const w4 = Math.max(1, Math.ceil(W / 4));
  const h4 = Math.max(1, Math.ceil(H / 4));
  const small = new Float32Array(w4 * h4 * 3);
  if (bloom > 0) {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3;
        const l = 0.2126 * lin[o] + 0.7152 * lin[o + 1] + 0.0722 * lin[o + 2];
        const e = Math.max(0, l - 0.6) / Math.max(l, 1e-6);
        if (e <= 0) continue;
        const s = (((y >> 2) * w4) + (x >> 2)) * 3;
        small[s] += lin[o] * e / 16;
        small[s + 1] += lin[o + 1] * e / 16;
        small[s + 2] += lin[o + 2] * e / 16;
      }
    }
    const r = Math.max(1, Math.round(h4 * 0.035));
    boxBlur(small, w4, h4, r, small);
    boxBlur(small, w4, h4, r, small);
  }
  const out = new Uint8ClampedArray(W * H * 4);
  const hx = W / 2;
  const hy = H / 2;
  const diag = 1 / Math.hypot(hx, hy);
  const frameSeed = (st.frame | 0) & 1023;
  for (let y = 0; y < H; y++) {
    const by = clamp((y + 0.5) / 4 - 0.5, 0, h4 - 1);
    const j = Math.min(h4 - 2, by | 0);
    const fy = h4 > 1 ? by - j : 0;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      let r = lin[o];
      let g = lin[o + 1];
      let b = lin[o + 2];
      if (bloom > 0 && w4 > 1 && h4 > 1) {
        const bx = clamp((x + 0.5) / 4 - 0.5, 0, w4 - 1);
        const i = Math.min(w4 - 2, bx | 0);
        const fx = bx - i;
        const s00 = (j * w4 + i) * 3;
        const s10 = s00 + 3;
        const s01 = s00 + w4 * 3;
        const s11 = s01 + 3;
        const bl = (c) => small[s00 + c] * (1 - fx) * (1 - fy) + small[s10 + c] * fx * (1 - fy) + small[s01 + c] * (1 - fx) * fy + small[s11 + c] * fx * fy;
        r += bloom * BLOOM_TINT[0] * bl(0);
        g += bloom * BLOOM_TINT[1] * bl(1);
        b += bloom * BLOOM_TINT[2] * bl(2);
      }
      // 饱和度略提，暗角往暖棕压（不往灰）。
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * 1.08;
      g = l + (g - l) * 1.08;
      b = l + (b - l) * 1.08;
      const rr = Math.hypot(x + 0.5 - hx, y + 0.5 - hy) * diag;
      const v = 0.55 * smoothstep(0.35, 1.05, rr);
      r *= 1 - v * (1 - VIGNETTE[0]);
      g *= 1 - v * (1 - VIGNETTE[1]);
      b *= 1 - v * (1 - VIGNETTE[2]);
      const grain = (hash2d(x, y, frameSeed) - 0.5) * 5;
      const p = (y * W + x) * 4;
      const enc = (c) => {
        const s = TO_SRGB[(clamp(c, 0, 1) * ENC_N) | 0] / 255;
        return (s + 0.12 * (s * s * (3 - 2 * s) - s)) * 255 + grain;
      };
      out[p] = enc(r);
      out[p + 1] = enc(g);
      out[p + 2] = enc(b);
      out[p + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Canvas 2D：皮片、皮偶、台框（只在浏览器里跑）

const PATHS = new WeakMap();
function pathOf(pc) {
  let p = PATHS.get(pc);
  if (p) return p;
  p = { body: new globalThis.Path2D(), paints: pc.paints.map(() => new globalThis.Path2D()) };
  const addPoly = (path, poly) => {
    path.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) path.lineTo(poly[i][0], poly[i][1]);
    path.closePath();
  };
  addPoly(p.body, pc.outline);
  for (const h of pc.holes) addPoly(p.body, h);
  for (const h of pc.islands) addPoly(p.body, h);
  pc.paints.forEach((paint, i) => paint.polys.forEach((poly) => addPoly(p.paints[i], poly)));
  PATHS.set(pc, p);
  return p;
}

/** 皮纹：斑驳的厚薄与几缕纤维，接近白，正片叠底后只让皮色深浅不匀。 */
function hideTexture() {
  const N = 256;
  const c = new globalThis.OffscreenCanvas(N, N);
  const g = c.getContext('2d');
  const img = g.createImageData(N, N);
  const rng = makeRng('hinged-hide-screen/hide');
  const per = (x, y, cell, seed) => {
    const P = N / cell;
    const xi = Math.floor(x / cell);
    const yi = Math.floor(y / cell);
    const fx = x / cell - xi;
    const fy = y / cell - yi;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const h = (a, b) => hash2d(((a % P) + P) % P, ((b % P) + P) % P, seed);
    return lerp(lerp(h(xi, yi), h(xi + 1, yi), sx), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), sx), sy);
  };
  const dark = new Float32Array(N * N);
  for (let s = 0; s < 260; s++) {
    let x = rng.next() * N;
    let y = rng.next() * N;
    const a = rng.next() * Math.PI * 2;
    const len = 8 + rng.next() * 30;
    for (let k = 0; k < len; k++) {
      dark[((y | 0) & (N - 1)) * N + ((x | 0) & (N - 1))] += 0.05;
      x += Math.cos(a);
      y += Math.sin(a);
    }
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const m = 0.6 * per(x, y, 32, 5) + 0.4 * per(x, y, 8, 6);
      const v = clamp(0.8 + 0.2 * m - dark[y * N + x] - 0.04 * rng.next(), 0, 1);
      const i = (y * N + x) * 4;
      img.data[i] = 255 * v;
      img.data[i + 1] = 255 * v * 0.97;
      img.data[i + 2] = 255 * v * 0.91;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function setM(g, M) {
  g.setTransform(M[0], M[1], M[2], M[3], M[4], M[5]);
}

function drawPiece(g, pc, M, tex) {
  const p = pathOf(pc);
  const [x0, y0, x1, y1] = pc.box;
  setM(g, M);
  g.save();
  g.clip(p.body, 'evenodd');
  g.fillStyle = pc.dye;
  g.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
  pc.paints.forEach((paint, i) => {
    g.fillStyle = paint.dye;
    g.fill(p.paints[i], 'evenodd');
  });
  g.fillStyle = tex;
  g.fillRect(x0 - 2, y0 - 2, x1 - x0 + 4, y1 - y0 + 4);
  g.restore();
  g.strokeStyle = DYE.ink;
  g.lineWidth = INK_LINE;
  g.lineJoin = 'round';
  g.stroke(p.body);
}

/** 铆钉：一圈墨线加一粒浅色线结。 */
function drawRivet(g, M, x, y) {
  const [px, py] = applyM(M, x, y);
  const s = Math.hypot(M[0], M[1]);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.strokeStyle = DYE.ink;
  g.lineWidth = 1.5 * s;
  g.beginPath();
  g.arc(px, py, 3.4 * s, 0, Math.PI * 2);
  g.stroke();
  const op = g.globalCompositeOperation;
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = KNOT;
  g.beginPath();
  g.arc(px, py, 1.3 * s, 0, Math.PI * 2);
  g.fill();
  g.globalCompositeOperation = op;
}

/** 整组皮偶的矩阵：绕锚点手抖、按上揭下时的缩放。 */
function groupMatrix(base, grp) {
  return compose(base, compose(affine(grp.ax + grp.dx, grp.ay + grp.dy, grp.rot, grp.scale), affine(-grp.ax, -grp.ay, 0)));
}
const at = (G, pose) => compose(G, affine(pose[0], pose[1], pose[2]));

function drawArm(g, G, arm, tex) {
  drawPiece(g, PIECES.upperArm, at(G, [arm.shoulder[0], arm.shoulder[1], arm.upperRot]), tex);
  drawPiece(g, PIECES.foreArm, at(G, [arm.elbow[0], arm.elbow[1], arm.foreRot]), tex);
  drawPiece(g, PIECES.hand, at(G, [arm.hand[0], arm.hand[1], arm.foreRot]), tex);
  drawRivet(g, G, ...arm.shoulder);
  drawRivet(g, G, ...arm.elbow);
}

function drawFisher(g, G, f, tex) {
  drawArm(g, G, f.far, tex);
  drawPiece(g, PIECES.rod, at(G, f.rod), tex);
  drawPiece(g, PIECES.skirt, at(G, f.skirt), tex);
  drawPiece(g, PIECES.torso, at(G, f.torso), tex);
  drawPiece(g, PIECES.head, at(G, f.head), tex);
  drawRivet(g, G, ...f.neck);
  drawPiece(g, PIECES.hull, at(G, f.boat), tex);
  drawRivet(g, G, ...f.hip);
  drawPiece(g, PIECES.pole, at(G, f.boat), tex);
  // 钓线与灯笼绳：深色细线（浅色细线在亮布上会消失）。
  setM(g, G);
  g.strokeStyle = DYE.ink;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(...f.tip);
  g.lineTo(...f.hook);
  const lp = f.lanternPivot;
  const lantern = at(G, [lp[0], lp[1], -f.lanternAng]);
  g.moveTo(...lp);
  g.lineTo(...applyM(affine(lp[0], lp[1], -f.lanternAng), 0, 11));
  g.stroke();
  drawPiece(g, PIECES.float, at(G, [f.hook[0], f.hook[1], 0]), tex);
  drawPiece(g, PIECES.lanternCap, lantern, tex);
  drawPiece(g, PIECES.lantern, lantern, tex);
  drawRivet(g, G, ...lp);
  drawArm(g, G, f.near, tex);
}

function drawKun(g, G, k, tex) {
  drawPiece(g, PIECES.kunTail, at(G, k.tail), tex);
  drawPiece(g, PIECES.kunBody, at(G, k.body), tex);
  drawPiece(g, PIECES.kunFin, at(G, k.fin), tex);
  drawRivet(g, G, k.tail[0], k.tail[1]);
  drawRivet(g, G, k.fin[0], k.fin[1]);
}

function drawPeng(g, G, p, tex) {
  const B = at(G, p.body);
  drawPiece(g, PIECES.pengWing, at(G, p.wingFar), tex);
  p.plumes.forEach((chain, c) => {
    for (let j = 0; j < chain.length - 1; j++) {
      const a = chain[j];
      const b = chain[j + 1];
      const M = compose(B, affine(a[0], a[1], Math.atan2(b[1] - a[1], b[0] - a[0])));
      drawPiece(g, c ? PIECES.plumeB : PIECES.plumeA, M, tex);
      drawRivet(g, B, a[0], a[1]);
    }
  });
  drawPiece(g, PIECES.pengBody, B, tex);
  drawPiece(g, PIECES.pengWing, at(G, p.wingNear), tex);
  drawRivet(g, G, p.wingNear[0], p.wingNear[1]);
}

function drawPlaque(g, G, pl, tex) {
  const M = at(G, pl.body);
  drawPiece(g, PIECES.plaque, M, tex);
  // 刻穿的字：在透光图上涂白，等于这里没有皮。
  setM(g, M);
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#FFFFFF';
  g.font = '400 84px "MaShanZheng"';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(SCREEN_TEXT.plaque, -4, 4);
  g.globalCompositeOperation = 'multiply';
}

/** 操纵杆：从皮偶上的撑点斜着伸出幕底，幕外一点点，所以是软的灰线。 */
function rodAnchors(st) {
  const out = [];
  const f = st.fisher;
  out.push({ grp: f.group, pts: [[f.neck[0], f.neck[1], -70], [f.near.hand[0], f.near.hand[1], 40]] });
  if (st.kun.visible) {
    const [x, y] = applyM(affine(...st.kun.body), 0, 34);
    out.push({ grp: st.kun.group, pts: [[x, y, 30]] });
  }
  if (st.peng.visible) {
    const [x, y] = applyM(affine(...st.peng.body), -20, 22);
    out.push({ grp: st.peng.group, pts: [[x, y, -50]] });
  }
  if (st.plaque.visible) {
    out.push({ grp: st.plaque.group, pts: [[PLAQUE.x - 110, PLAQUE.y + 64, -40], [PLAQUE.x + 110, PLAQUE.y + 64, 40]] });
  }
  return out;
}

function drawRods(g, base, st) {
  g.save();
  g.filter = 'blur(1px)';
  g.strokeStyle = 'rgb(122, 114, 106)';
  g.lineCap = 'round';
  for (const { grp, pts } of rodAnchors(st)) {
    if (grp.alpha < 0.05) continue;
    const G = groupMatrix(base, grp);
    g.globalAlpha = grp.alpha;
    for (const [x, y, slant] of pts) {
      const [sx, sy] = applyM(G, x, y);
      const [ex, ey] = applyM(base, x + slant, CLOTH.halfH + 160);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.lineWidth = 2.6 * Math.hypot(base[0], base[1]);
      g.beginPath();
      g.moveTo(sx, sy);
      g.lineTo(ex, ey);
      g.stroke();
    }
  }
  g.restore();
}

/** 把一组皮偶画进透光图；要虚化或半透明的先画到离屏层，再整层叠回。 */
function drawGroup(g, scratch, base, grp, draw, forceLayer = false) {
  if (grp.alpha <= 0.003) return;
  const layered = forceLayer || grp.blur > 0.25 || grp.alpha < 0.999;
  const G = groupMatrix(base, grp);
  if (!layered) {
    draw(g, G);
    return;
  }
  const s = scratch.g;
  s.save();
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.globalCompositeOperation = 'source-over';
  s.fillStyle = '#FFFFFF';
  s.fillRect(0, 0, scratch.c.width, scratch.c.height);
  s.globalCompositeOperation = 'multiply';
  draw(s, G);
  s.restore();
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = grp.alpha;
  g.filter = grp.blur > 0.25 ? `blur(${(grp.blur * Math.hypot(base[0], base[1])).toFixed(2)}px)` : 'none';
  g.drawImage(scratch.c, 0, 0);
  g.restore();
}

function drawTransmission(g, st, W, H, res) {
  const k = W / st.cam.span;
  const base = [k, 0, 0, k, W / 2 - st.cam.x * k, H / 2 - st.cam.y * k];
  const tex = res.tex(g);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.filter = 'none';
  g.fillStyle = '#FFFFFF';
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'multiply';
  const scenery = (pc, dx = 0, dy = 0) => drawPiece(g, pc, compose(base, affine(dx, dy, 0)), tex);
  scenery(PIECES.cloudL, -610, -352);
  scenery(PIECES.cloudR, 610, -338);
  scenery(PIECES.island);
  scenery(PIECES.wavesFar, st.waves.far);
  const stex = res.tex(res.scratch.g);
  if (st.kun.visible) drawGroup(g, res.scratch, base, st.kun.group, (c, G) => drawKun(c, G, st.kun, c === g ? tex : stex));
  drawGroup(g, res.scratch, base, st.fisher.group, (c, G) => drawFisher(c, G, st.fisher, c === g ? tex : stex));
  scenery(PIECES.wavesNear, st.waves.near);
  scenery(PIECES.border);
  if (st.peng.visible) drawGroup(g, res.scratch, base, st.peng.group, (c, G) => drawPeng(c, G, st.peng, c === g ? tex : stex));
  if (st.plaque.visible) drawGroup(g, res.scratch, base, st.plaque.group, (c, G) => drawPlaque(c, G, st.plaque, stex), true);
  drawRods(g, base, st);
  g.restore();
  return base;
}

/** 漆木台框、幕边漫光、观众后脑：画在着色之后，不透光。 */
function drawStage(g, st, base, W, H) {
  const lit = clamp(0.18 + 0.82 * Math.min(1, st.light.total * st.light.exposure), 0, 1);
  const col = (rgb, f = 1) => `rgb(${rgb.map((c) => Math.round(c * lit * f)).join(',')})`;
  const { halfW, halfH } = CLOTH;
  g.save();
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  setM(g, base);
  // 横楣
  const lintel = g.createLinearGradient(0, -halfH - 190, 0, -halfH);
  lintel.addColorStop(0, col([26, 8, 6]));
  lintel.addColorStop(0.7, col([92, 24, 16]));
  lintel.addColorStop(1, col([120, 34, 20]));
  g.fillStyle = lintel;
  g.fillRect(-halfW - 400, -halfH - 400, 2 * halfW + 800, 400);
  // 立柱与台口
  for (const sgn of [-1, 1]) {
    const x0 = sgn < 0 ? -halfW - 400 : halfW;
    const pill = g.createLinearGradient(sgn < 0 ? -halfW : halfW, 0, sgn < 0 ? -halfW - 170 : halfW + 170, 0);
    pill.addColorStop(0, col([110, 30, 18]));
    pill.addColorStop(0.25, col([70, 18, 12]));
    pill.addColorStop(1, col([22, 7, 5]));
    g.fillStyle = pill;
    g.fillRect(x0, -halfH - 400, 400, 2 * halfH + 800);
  }
  const sill = g.createLinearGradient(0, halfH, 0, halfH + 90);
  sill.addColorStop(0, col([128, 40, 22]));
  sill.addColorStop(0.3, col([84, 22, 14]));
  sill.addColorStop(1, col([20, 6, 4]));
  g.fillStyle = sill;
  g.fillRect(-halfW, halfH, 2 * halfW, 400);
  // 金线与卷云纹
  g.strokeStyle = col([196, 146, 70]);
  g.lineWidth = 2.4;
  g.strokeRect(-halfW - 6, -halfH - 6, 2 * halfW + 12, 2 * halfH + 12);
  g.lineWidth = 1.6;
  for (const sgn of [-1, 1]) g.strokeRect(sgn * (halfW + 30) - (sgn < 0 ? 110 : 0), -halfH + 40, 110, 2 * halfH - 80);
  g.strokeStyle = col([184, 136, 62], 0.9);
  g.lineWidth = 3;
  for (let x = -halfW + 40; x <= halfW - 40; x += 96) {
    for (const flip of [-1, 1]) {
      g.beginPath();
      const cx0 = x + flip * 18;
      for (let i = 0; i <= 26; i++) {
        const a = (i / 26) * Math.PI * 2.1;
        const r = 16 * (1 - 0.7 * (i / 26));
        const px = cx0 + flip * r * Math.cos(a + Math.PI);
        const py = -halfH - 70 + r * Math.sin(a + Math.PI);
        if (i) g.lineTo(px, py); else g.moveTo(px, py);
      }
      g.stroke();
    }
  }
  // 幕边漫光：灯透过布照到框内沿。
  g.globalCompositeOperation = 'lighter';
  const spill = 0.32 * lit;
  for (const [x0, y0, x1, y1, rx, ry, rw, rh] of [
    [-halfW, 0, -halfW - 90, 0, -halfW - 90, -halfH, 90, 2 * halfH],
    [halfW, 0, halfW + 90, 0, halfW, -halfH, 90, 2 * halfH],
    [0, -halfH, 0, -halfH - 70, -halfW, -halfH - 70, 2 * halfW, 70],
    [0, halfH, 0, halfH + 50, -halfW, halfH, 2 * halfW, 50],
  ]) {
    const gr = g.createLinearGradient(x0, y0, x1, y1);
    gr.addColorStop(0, `rgba(255, 150, 70, ${spill.toFixed(3)})`);
    gr.addColorStop(1, 'rgba(255, 150, 70, 0)');
    g.fillStyle = gr;
    g.fillRect(rx, ry, rw, rh);
  }
  g.restore();
  // 观众后脑：只在观众席机位看得到，推近时往下滑出画面。
  const seat = smoothstep(1800, 2250, st.cam.span);
  if (seat > 0.01) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.filter = `blur(${Math.max(1, H * 0.006).toFixed(1)}px)`;
    g.fillStyle = 'rgb(12, 7, 5)';
    const rH = H * 0.1;
    for (const [fx, dy, s] of [[0.12, 0.02, 1.05], [0.3, 0.0, 0.95], [0.49, 0.035, 1.1], [0.68, 0.01, 0.92], [0.87, 0.025, 1.02]]) {
      const cx = W * fx;
      const cy = H * (0.9 + dy) + (1 - seat) * H * 0.35;
      g.beginPath();
      g.ellipse(cx, cy + rH * 1.45 * s, rH * 2.1 * s, rH * 1.1 * s, 0, 0, Math.PI * 2);
      g.ellipse(cx, cy, rH * 0.78 * s, rH * s, 0, 0, Math.PI * 2);
      g.fill();
    }
    g.restore();
  }
}

// ---------------------------------------------------------------- 卡接口

/** 任意画面当作一张透光图贴到幕上：整张图就是幕布。 */
export function processFrame(src, w, h, st) {
  const k = w / (2 * CLOTH.halfW);
  const rect = { x0: -w / 2 / k, x1: w / 2 / k, y0: -h / 2 / k, y1: h / 2 / k };
  return shadeScreen(src, w, h, st, { cx: 0, cy: 0, k, rect });
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let res = null;

  const resources = (W, H) => {
    if (res && res.W === W && res.H === H) return res;
    const texCanvas = res?.texCanvas ?? hideTexture();
    const c = new globalThis.OffscreenCanvas(W, H);
    const pats = new WeakMap();
    res = {
      W, H, texCanvas,
      scratch: { c, g: c.getContext('2d') },
      tex(g) {
        let p = pats.get(g);
        if (!p) {
          p = g.createPattern(texCanvas, 'repeat');
          pats.set(g, p);
        }
        return p;
      },
    };
    return res;
  };

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      // renderCanvas 已经做完整条着色与后期，宿主不要再对整帧跑 process。
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return processFrame(rgba, w, h, styleState);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const r = resources(W, H);
        const base = drawTransmission(ctx2d, st, W, H, r);
        const img = ctx2d.getImageData(0, 0, W, H);
        const view = { cx: st.cam.x, cy: st.cam.y, k: W / st.cam.span, rect: { x0: -CLOTH.halfW, x1: CLOTH.halfW, y0: -CLOTH.halfH, y1: CLOTH.halfH } };
        img.data.set(shadeScreen(img.data, W, H, st, view));
        ctx2d.putImageData(img, 0, 0);
        drawStage(ctx2d, st, base, W, H);
      },
    },
    dispose() {
      res = null;
    },
  };
}
