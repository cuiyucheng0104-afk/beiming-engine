// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 isometric-picture-book 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/isometric-picture-book/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 斜角剖屋绘本：把求值状态画成一页斜角平涂绘本。
// 画法：先铺地面层（海、鲲背、渔船、码头、地面记号、地上的字），再把立体件和人按落地位置从远到近排好画，
// 最后画棚顶盖板。所有东西都是 Canvas2D 平涂多边形：每种颜色三档（亮面偏纸、本色、暗面偏暖棕），
// 不描边、不投影、不加渐变；地上的字是卡里写好的衬线笔画，不加载字体。纯同构模块。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { projectIsometric } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOAT, CARD_ID, CRATE, LINE_X, OLD_SLOTS, PARAMS_SPEC, PHRASES, QUAY_EDGE_X, ROW_OFFSET,
  SHED, SLOT_COLS, SPOTS_Z, STACK, WATER_H, evaluate, rollPath,
} from './evaluate.mjs';

// ───────────────────────── 颜色 ─────────────────────────
/** 固定颜色；纸色、强调色和主题色由参数给。 */
export const FIXED_COLORS = Object.freeze({
  ink: '#2a2c2b',
  umber: '#5d3f2a',
  sea: '#c5d4cd',
  marking: '#dba23b',
  wall: '#ebe0ca',
  hull: '#f5efe4',
  skin: '#d6a184',
  hair: '#2d2724',
  straw: '#dcc38c',
  rope: '#9a7a52',
});
/** 四种上衣颜色：都比主题色浅、和记号色分得开，满屋人织成四色。 */
export const TOPS = Object.freeze(['#c38945', '#8f7b92', '#d4c199', '#8a8a57']);
export const LEGS = Object.freeze(['#3d424c', '#6a6457']);
const FISHERS = Object.freeze([
  { top: 0, legs: 0, hat: false, h: 1.74 },
  { top: 2, legs: 1, hat: true, h: 1.69 },
  { top: 1, legs: 0, hat: false, h: 1.78 },
  { top: 3, legs: 1, hat: true, h: 1.71 },
  { top: 1, legs: 1, hat: false, h: 1.73 },
]);

const hex = (c, fb) => parseHexColor(c, fb);

/** 暗面在往暖棕混之后再压的亮度比例（按 umberDepth 计）：深色本身和暖棕一样暗，光靠混色压不下去。 */
export const SHADE_DIM = 0.35;

/** 一种颜色的三档：亮面往浅纸色提，暗面往暖棕压再压暗一点（不往灰紫）。 */
export function tri(rgb, pal) {
  const k = 1 - SHADE_DIM * pal.umberDepth;
  return Object.freeze({
    top: mixRgb(rgb, pal.paperLight, 0.42),
    side: rgb,
    shade: mixRgb(rgb, pal.umber, pal.umberDepth).map((c) => Math.round(c * k)),
  });
}

export function makePalette(P) {
  const pal = {
    paper: hex(P.paperColor, [239, 229, 209]),
    accent: hex(P.accentColor, [207, 74, 45]),
    subject: hex(P.subjectColor, [47, 75, 102]),
    umberDepth: P.umberDepth,
  };
  for (const [k, v] of Object.entries(FIXED_COLORS)) pal[k] = hex(v);
  pal.paperLight = mixRgb(pal.paper, [255, 252, 244], 0.55);
  pal.subjectPale = mixRgb(pal.subject, pal.paper, 0.4);
  pal.ghost = mixRgb(pal.ink, pal.paper, 0.72);
  pal.indoor = mixRgb(pal.paper, pal.umber, 0.07);
  pal.seaLine = mixRgb(pal.sea, pal.subject, 0.16);
  pal.glass = mixRgb(pal.sea, pal.paper, 0.25);
  pal.lane = mixRgb(pal.paper, pal.marking, 0.22);
  pal.t = {};
  for (const k of ['subject', 'subjectPale', 'wall', 'hull', 'marking', 'straw', 'paper']) pal.t[k] = tri(pal[k], pal);
  pal.tops = TOPS.map((c) => tri(hex(c), pal));
  pal.legs = LEGS.map((c) => hex(c));
  return pal;
}

/** 斜面朝向 → 四档里的一档：朝天最亮，朝左下本色，朝右下最暗，中间夹一档。 */
export function toneIndex([nx, nh, nz]) {
  const s = nh - 0.5 * nx + 0.12 * nz;
  if (s >= 0.8) return 3;
  if (s >= 0.36) return 2;
  if (s >= -0.25) return 1;
  return 0;
}
const toneOf = (T, i) => (i === 3 ? T.top : i === 2 ? mixRgb(T.side, T.top, 0.5) : i === 1 ? T.side : T.shade);

// ───────────────────────── 投影 ─────────────────────────
/** 固定斜角（真等距）投影：镜头只给焦点和每米像素数。 */
export function makeView(cam, W, H) {
  const k = (cam.k * W) / 1280;
  const o = projectIsometric([0, 0, 0]);
  const axis = (v) => {
    const p = projectIsometric(v);
    return [(p.x - o.x) * k, (p.y - o.y) * k];
  };
  const ex = axis([1, 0, 0]);
  const eh = axis([0, 1, 0]);
  const ez = axis([0, 0, 1]);
  const ox = W / 2 - (cam.x * ex[0] + cam.z * ez[0]);
  const oy = H / 2 - (cam.x * ex[1] + cam.z * ez[1]);
  return {
    W, H, k, ex, eh, ez,
    P: (x, h, z) => [ox + x * ex[0] + h * eh[0] + z * ez[0], oy + x * ex[1] + h * eh[1] + z * ez[1]],
    /** 地面上（h=0）屏幕点 → 世界 x、z。 */
    floorAt(sx, sy) {
      const dx = sx - ox, dy = sy - oy;
      const det = ex[0] * ez[1] - ez[0] * ex[1];
      return [(dx * ez[1] - ez[0] * dy) / det, (ex[0] * dy - dx * ex[1]) / det];
    },
  };
}
/** 真等距下指向镜头的方向（x、h、z 三个分量相等）。 */
const TOWARD_VIEWER = [1 / Math.sqrt(3), 1 / Math.sqrt(3), 1 / Math.sqrt(3)];
const depthOf = (x, h, z) => x * TOWARD_VIEWER[0] + h * TOWARD_VIEWER[1] + z * TOWARD_VIEWER[2];

// ───────────────────────── 画单 ─────────────────────────
/** 画单的一项：屏幕多边形、颜色、透明度、用途标签；solid 项补一圈同色细边防接缝。 */
function put(list, pts, rgb, a = 1, tag = 'solid', solid = true) {
  if (a <= 0.002 || pts.length < 6) return;
  list.push({ pts, rgb, a: clamp(a, 0, 1), tag, solid });
}
const flat = (arr) => arr.flat();

function quad(list, V, corners, rgb, a, tag) {
  put(list, flat(corners.map(([x, h, z]) => V.P(x, h, z))), rgb, a, tag);
}

/** 轴对齐盒子：只画朝镜头的三面（+z 面本色、+x 面暗档、顶面亮档）。 */
function box(list, V, x, h, z, sx, sh, sz, T, tag = 'solid', a = 1) {
  const x1 = x + sx, h1 = h + sh, z1 = z + sz;
  quad(list, V, [[x, h, z1], [x1, h, z1], [x1, h1, z1], [x, h1, z1]], T.side, a, tag);
  quad(list, V, [[x1, h, z1], [x1, h, z], [x1, h1, z], [x1, h1, z1]], T.shade, a, tag);
  quad(list, V, [[x, h1, z], [x1, h1, z], [x1, h1, z1], [x, h1, z1]], T.top, a, tag);
}

/** 任意平面多边形（世界坐标），按朝向取档；背面不画。返回是否画了。 */
function facet(list, V, pts3, T, tag = 'solid', a = 1, out = null) {
  const [p0, p1, p2] = pts3;
  const u = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
  const v = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
  let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const l = Math.hypot(n[0], n[1], n[2]) || 1;
  n = [n[0] / l, n[1] / l, n[2] / l];
  if (out && n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0) n = [-n[0], -n[1], -n[2]];
  if (n[0] * TOWARD_VIEWER[0] + n[1] * TOWARD_VIEWER[1] + n[2] * TOWARD_VIEWER[2] <= 0.002) return false;
  quad(list, V, pts3, toneOf(T, toneIndex(n)), a, tag);
  return true;
}

/** 立着的正多边形柱（系缆桩、圆柱用它的多面近似）。 */
function prism(list, V, cx, cz, r, h0, h1, sides, T, tag) {
  const faces = [];
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const q = [[cx + r * Math.cos(a0), h0, cz + r * Math.sin(a0)], [cx + r * Math.cos(a1), h0, cz + r * Math.sin(a1)],
      [cx + r * Math.cos(a1), h1, cz + r * Math.sin(a1)], [cx + r * Math.cos(a0), h1, cz + r * Math.sin(a0)]];
    const mid = (a0 + a1) / 2;
    faces.push({ q, out: [Math.cos(mid), 0, Math.sin(mid)], d: depthOf(cx + r * Math.cos(mid), h0, cz + r * Math.sin(mid)) });
  }
  faces.sort((a, b) => a.d - b.d);
  for (const f of faces) facet(list, V, f.q, T, tag, 1, f.out);
  const cap = [];
  for (let i = 0; i < sides; i++) cap.push(V.P(cx + r * Math.cos((i / sides) * Math.PI * 2), h1, cz + r * Math.sin((i / sides) * Math.PI * 2)));
  put(list, flat(cap), T.top, 1, tag);
}

/** 地面（h 固定）上的矩形。 */
function floorRect(list, V, x0, z0, x1, z1, h, rgb, a, tag, solid = false) {
  put(list, flat([V.P(x0, h, z0), V.P(x1, h, z0), V.P(x1, h, z1), V.P(x0, h, z1)]), rgb, a, tag, solid);
}

function ellipseOnFloor(V, cx, cz, rx, rz, h, n = 28) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push(V.P(cx + rx * Math.cos(a), h, cz + rz * Math.sin(a)));
  }
  return flat(out);
}

// ───────────────────────── 衬线字形 ─────────────────────────
// 字在 10×10 的格子里写（x 向右、y 向下）。竖粗横细，横画收尾带三角，撇由粗到尖，捺由细到粗、收一个平脚。
const W_V = 1.3;
const W_H = 0.74;

function ribbon(pts) {
  const left = [], right = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    dx /= l; dy /= l;
    const hw = pts[i][2] / 2;
    left.push([pts[i][0] - dy * hw, pts[i][1] + dx * hw]);
    right.push([pts[i][0] + dy * hw, pts[i][1] - dx * hw]);
  }
  return [...left, ...right.reverse()];
}

/** 二次曲线取样，宽度由 wf(s) 给。 */
function curve(x0, y0, cx, cy, x1, y1, wf, n = 14) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n, r = 1 - s;
    pts.push([r * r * x0 + 2 * r * s * cx + s * s * x1, r * r * y0 + 2 * r * s * cy + s * s * y1, wf(s)]);
  }
  return ribbon(pts);
}

const serifCap = (x1, y) => [[x1 - 1.0, y - W_H / 2], [x1 - 0.42, y - 0.98], [x1 + 0.1, y - 0.12], [x1 - 0.05, y + W_H / 2]];

const STROKE_KINDS = {
  /** 横：右端三角。 */
  h: (x0, y, x1) => [[[x0, y - W_H / 2], [x1 - 0.9, y - W_H / 2], ...serifCap(x1, y).slice(1), [x0, y + W_H / 2]]],
  /** 竖：顶上斜切入笔。 */
  v: (x, y0, y1, w = W_V) => [[[x - w / 2, y0 + 0.32], [x + w / 2 - 0.12, y0 - 0.14], [x + w / 2, y0 + 0.18],
    [x + w / 2, y1 - 0.1], [x + w / 2 - 0.25, y1 + 0.12], [x - w / 2, y1 - 0.02]]],
  /** 撇：先往下再甩向左下，粗到尖。 */
  p: (x0, y0, x1, y1) => [curve(x0, y0, x0 - (x0 - x1) * 0.12, y0 + (y1 - y0) * 0.62, x1, y1, (s) => 0.14 + 1.0 * (1 - s) ** 0.8)],
  /** 捺：细起、渐粗、平脚收尖。 */
  n: (x0, y0, x1, y1) => [curve(x0, y0, x0 + (x1 - x0) * 0.32, y0 + (y1 - y0) * 0.72, x1, y1,
    (s) => (s < 0.84 ? 0.3 + 1.05 * (s / 0.84) ** 1.3 : 1.35 * (1 - s) / 0.16 + 0.05))],
  /** 点：小头大尾的水滴。 */
  d: (x0, y0, x1, y1) => [curve(x0, y0, lerp(x0, x1, 0.35), lerp(y0, y1, 0.6), x1, y1, (s) => 0.32 + 0.98 * Math.sin(Math.PI * Math.min(1, s * 0.62 + 0.25)))],
  /** 提：粗起尖收，往右上。 */
  t: (x0, y0, x1, y1) => [ribbon([[x0, y0, 1.1], [lerp(x0, x1, 0.5), lerp(y0, y1, 0.5), 0.7], [x1, y1, 0.12]])],
  /** 横折：横、折角的肩、粗竖。 */
  hz: (x0, y, x1, y1) => [
    [[x0, y - W_H / 2], [x1 - 0.6, y - W_H / 2], [x1 - 0.2, y - 0.78], [x1 + W_V / 2 + 0.1, y - 0.12],
      [x1 + W_V / 2, y1 - 0.1], [x1 + W_V / 2 - 0.25, y1 + 0.12], [x1 - W_V / 2, y1 - 0.02], [x1 - W_V / 2, y + W_H / 2], [x0, y + W_H / 2]],
  ],
  /** 横钩：横到头往左下一勾。 */
  hg: (x0, y, x1, hx, hy) => [
    [[x0, y - W_H / 2], [x1 - 0.7, y - W_H / 2], [x1 - 0.25, y - 0.8], [x1 + 0.45, y - 0.05], [x1 + 0.1, y + W_H / 2], [x0, y + W_H / 2]],
    ribbon([[x1 + 0.05, y - 0.05, 1.0], [x1 + hx * 0.5, y + hy * 0.5, 0.7], [x1 + hx, y + hy, 0.12]]),
  ],
  /** 竖弯钩：竖下来圆转成横，再往上一勾。 */
  swg: (x, y0, y1, x2) => [
    STROKE_KINDS.v(x, y0, y1 - 1.1)[0],
    curve(x, y1 - 1.3, x, y1, x + 1.3, y1, (s) => lerp(W_V, 0.78, s), 10),
    ribbon([[x + 1.2, y1, 0.78], [x2 - 0.2, y1, 0.74], [x2 + 0.05, y1 - 0.15, 0.95]]),
    ribbon([[x2 - 0.1, y1 + 0.05, 0.95], [x2 + 0.05, y1 - 0.7, 0.55], [x2 + 0.15, y1 - 1.45, 0.1]]),
  ],
  /** 自由笔：一串 [x, y, 宽]。 */
  path: (...pts) => [ribbon(pts)],
};

/** 用到的六个字：笔数和规范笔画数一致。 */
export const TYPE_GLYPHS = Object.freeze({
  北: [['v', 3.7, 0.8, 8.6], ['h', 0.9, 3.9, 3.7], ['t', 0.4, 7.9, 3.9, 6.3], ['p', 8.9, 2.5, 6.6, 4.2], ['swg', 6.4, 0.7, 8.8, 9.3]],
  冥: [
    ['d', 0.9, 0.5, 1.25, 2.3], ['hg', 0.9, 1.2, 8.9, -0.55, 1.05],
    ['v', 3.0, 2.6, 5.5, 1.0], ['hz', 3.0, 2.6, 7.0, 5.5], ['h', 3.0, 4.05, 6.6], ['h', 3.0, 5.35, 6.6],
    ['d', 4.7, 5.85, 5.3, 6.6], ['h', 0.7, 7.0, 9.3], ['p', 3.9, 7.35, 1.7, 9.6], ['d', 6.0, 7.5, 7.9, 9.3],
  ],
  只: [['v', 2.5, 1.0, 5.4], ['hz', 2.5, 1.0, 7.5, 5.4], ['h', 2.5, 5.25, 7.1], ['p', 4.0, 6.3, 1.3, 9.4], ['n', 5.9, 6.3, 8.9, 9.1]],
  传: [
    ['p', 3.2, 0.5, 0.6, 4.6], ['v', 2.0, 3.1, 9.6, 1.05],
    ['h', 4.3, 2.35, 8.9], ['h', 3.6, 4.55, 9.7],
    ['path', [6.9, 0.6, 0.95], [6.35, 3.4, 1.0], [5.75, 6.2, 1.0], [7.0, 6.2, 0.62], [8.55, 6.15, 0.66], [7.6, 7.7, 0.62], [6.4, 9.6, 0.12]],
    ['d', 7.7, 7.9, 8.9, 9.2],
  ],
  不: [['h', 0.8, 1.5, 9.2], ['p', 6.1, 1.6, 0.8, 7.6], ['v', 5.2, 3.6, 9.7], ['d', 6.4, 4.7, 8.9, 6.7]],
  走: [
    ['h', 2.4, 2.0, 7.6], ['v', 5.0, 0.4, 4.25], ['h', 0.8, 4.25, 9.2],
    ['v', 5.0, 5.05, 7.7, 1.0], ['h', 5.0, 6.25, 8.1], ['p', 3.4, 5.1, 0.9, 8.7], ['n', 2.2, 7.3, 9.6, 9.5],
  ],
});

const glyphCache = new Map();
/** 一个字的全部多边形（字格坐标）。 */
export function glyphPolys(ch) {
  if (!glyphCache.has(ch)) {
    const strokes = TYPE_GLYPHS[ch];
    if (!strokes) throw new RangeError(`${CARD_ID}: no drawn glyph for ${ch}`);
    glyphCache.set(ch, strokes.flatMap(([kind, ...args]) => STROKE_KINDS[kind](...args)));
  }
  return glyphCache.get(ch);
}

/** 一句字里每个字在地面上的格子：x 从字头（远）到字脚（近），z 沿读的方向往右上减小。 */
export function phraseLayout(key) {
  const P = PHRASES[key];
  let zc = P.z;
  return P.chars.map(([ch, size, accent]) => {
    const cell = { ch, size, accent, x0: P.x - size, x1: P.x, z1: zc, z0: zc - size };
    zc -= size + P.gap;
    return cell;
  });
}

/** 整句字在地面上占的矩形（让开立体件和人用）。 */
export function phraseWorldBox(key) {
  const cells = phraseLayout(key);
  return {
    x0: Math.min(...cells.map((c) => c.x0)), x1: Math.max(...cells.map((c) => c.x1)),
    z0: Math.min(...cells.map((c) => c.z0)), z1: Math.max(...cells.map((c) => c.z1)),
  };
}

function drawPhrase(list, V, pal, ph) {
  phraseLayout(ph.key).forEach((cell, i) => {
    const p = ph.land[i];
    if (p <= 0) return;
    const sc = 1 + 0.24 * (1 - easeOutCubic(p));
    const a = smoothstep(0, 0.3, p) * ph.fade;
    const final = cell.accent ? pal.accent : pal.ink;
    const rgb = mixRgb(mixRgb(final, pal.paper, 0.7), final, smoothstep(0.15, 0.9, p));
    const xc = (cell.x0 + cell.x1) / 2, zc = (cell.z0 + cell.z1) / 2;
    const s = cell.size / 10;
    for (const poly of glyphPolys(cell.ch)) {
      const pts = poly.map(([u, v]) => {
        const x = cell.x0 + v * s, z = cell.z1 - u * s;
        return V.P(xc + (x - xc) * sc, 0, zc + (z - zc) * sc);
      });
      put(list, flat(pts), rgb, a, cell.accent ? 'rule-accent' : 'type', false);
    }
  });
}

// ───────────────────────── 场景件 ─────────────────────────
function drawSea(list, V, pal, st) {
  put(list, [0, 0, V.W, 0, V.W, V.H, 0, V.H], pal.sea, 1, 'sea', false);
  // 海面只留成排的短水纹，慢慢往右上漂。
  const c = st.camera;
  const drift = st.seaDrift % 2.4;
  for (let i = 0; i < 16; i++) {
    for (let j = -10; j < 12; j++) {
      const x = QUAY_EDGE_X - 1.2 - i * 1.55;
      const z = c.z - 6 + j * 2.4 + (i % 2) * 1.2 - drift;
      const len = 0.55 + 0.25 * ((i * 7 + j * 3) % 3);
      const [ax, ay] = V.P(x, WATER_H, z - len / 2);
      if (ax < -80 || ax > V.W + 80 || ay < -40 || ay > V.H + 40) continue;
      floorRect(list, V, x - 0.035, z - len / 2, x + 0.035, z + len / 2, WATER_H, pal.seaLine, 0.85, 'sea');
    }
  }
}

/** 远海鲲背：沿身长方向的一条条平涂色带（像绘本里画圆筒的办法），露出水的部分才画，背上一片短鳍。 */
const KUN = Object.freeze({ cx: -8.6, cz: -6.9, ax: 1.25, ah: 1.0, az: 3.4 });
function drawKun(list, V, pal, rise) {
  if (rise <= 0.001) return;
  const { cx, cz, ax, ah, az } = KUN;
  const hc = lerp(WATER_H - 1.15, WATER_H - 0.4, rise);
  for (let r = 0; r < 2; r++) {
    const g = clamp(rise * 1.3 - r * 0.35, 0, 1);
    if (g <= 0) continue;
    const s = 1 + g * (0.3 + r * 0.3);
    put(list, ellipseOnFloor(V, cx, cz, ax * s + 0.3, az * s + 0.3, WATER_H, 40), pal.seaLine, 0.55 * (1 - g * 0.6), 'sea', false);
    put(list, ellipseOnFloor(V, cx, cz, ax * s + 0.18, az * s + 0.18, WATER_H, 40), pal.sea, 1, 'sea', false);
  }
  const T = pal.t.subject;
  const nA = 10, nZ = 16;
  const prof = (z) => Math.max(0, 1 - ((z - cz) / az) ** 2) ** 0.62;
  const pt = (i, k) => {
    const a = -0.35 + (i / nA) * (Math.PI + 0.7);
    const z = cz - az + (k / nZ) * 2 * az;
    const r = prof(z);
    return [cx + ax * r * Math.cos(a), Math.max(WATER_H, hc + ah * r * Math.sin(a)), z];
  };
  for (let i = 0; i < nA; i++) {
    const am = -0.35 + ((i + 0.5) / nA) * (Math.PI + 0.7);
    let n = [Math.cos(am) / ax, Math.sin(am) / ah, 0];
    const l = Math.hypot(...n);
    n = n.map((c) => c / l);
    // 截面朝向决定整条色带的档，色带边界就是一条干净的长线。
    if (n[0] * TOWARD_VIEWER[0] + n[1] * TOWARD_VIEWER[1] <= 0) continue;
    const rgb = toneOf(T, toneIndex(n));
    for (let k = 0; k < nZ; k++) {
      const q = [pt(i, k), pt(i + 1, k), pt(i + 1, k + 1), pt(i, k + 1)];
      if (q.every((p) => p[1] <= WATER_H + 1e-6)) continue;
      quad(list, V, q, rgb, 1, 'kun');
    }
  }
  const top = hc + ah * prof(cz - 1.0);
  if (top > WATER_H) {
    quad(list, V, [[cx, top - 0.05, cz - 1.45], [cx, top - 0.05, cz - 0.35], [cx, top + 0.62 * rise, cz - 1.25]], T.shade, 1, 'kun');
  }
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.4;
    const x = cx + (ax + 0.15) * Math.cos(a), z = cz + (az + 0.15) * Math.sin(a);
    floorRect(list, V, x - 0.05, z - 0.35, x + 0.05, z + 0.35, WATER_H, pal.paper, 0.9 * smoothstep(0.25, 0.7, rise), 'sea');
  }
}

/** 渔船：船身按几个横截面放样，只画朝镜头的面；甲板与码头齐平，上面一堆鱼箱、驾驶舱和桅杆。 */
function drawBoat(list, V, pal, st) {
  const bob = st.bob;
  const deck = BOAT.deckH + bob;
  const stations = [[BOAT.z1, 1.2], [BOAT.z1 - 1.0, 1.32], [3.9, 1.35], [1.3, 1.18], [-0.6, 0.62], [BOAT.z0, 0.0]];
  const chineH = deck - 0.55;
  const side = (sgn) => {
    const faces = [];
    for (let i = 0; i < stations.length - 1; i++) {
      const [za, wa] = stations[i], [zb, wb] = stations[i + 1];
      const r = (w) => BOAT.cx + sgn * w;
      const c = (w) => BOAT.cx + sgn * w * 0.86;
      faces.push([[r(wa), deck, za], [r(wb), deck, zb], [c(wb), chineH, zb], [c(wa), chineH, za]]);
      faces.push([[c(wa), chineH, za], [c(wb), chineH, zb], [c(wb) - sgn * 0.12, WATER_H, zb], [c(wa) - sgn * 0.12, WATER_H, za]]);
    }
    return faces;
  };
  const hullFaces = [...side(1), ...side(-1)].map((q) => ({ q, d: depthOf(...q[0]) }));
  // 船尾板（+z）
  hullFaces.push({ q: [[BOAT.cx - 1.2, deck, BOAT.z1], [BOAT.cx + 1.2, deck, BOAT.z1], [BOAT.cx + 1.03, WATER_H, BOAT.z1], [BOAT.cx - 1.03, WATER_H, BOAT.z1]], d: 99 });
  hullFaces.sort((a, b) => a.d - b.d);
  for (const f of hullFaces) {
    const cxm = f.q.reduce((m, p) => m + p[0], 0) / 4;
    facet(list, V, f.q, pal.t.hull, 'boat', 1, [cxm - BOAT.cx, 0, f.d === 99 ? 1 : 0]);
  }
  // 船舷一条主题色带（近侧和船尾）
  for (let i = 0; i < stations.length - 1; i++) {
    const [za, wa] = stations[i], [zb, wb] = stations[i + 1];
    const q = [[BOAT.cx + wa * 0.985, deck - 0.06, za], [BOAT.cx + wb * 0.985, deck - 0.06, zb],
      [BOAT.cx + wb * 0.955, deck - 0.24, zb], [BOAT.cx + wa * 0.955, deck - 0.24, za]];
    facet(list, V, q, pal.t.subject, 'boat', 1, [1, 0, 0]);
  }
  quad(list, V, [[BOAT.cx - 1.19, deck - 0.06, BOAT.z1], [BOAT.cx + 1.19, deck - 0.06, BOAT.z1], [BOAT.cx + 1.16, deck - 0.24, BOAT.z1], [BOAT.cx - 1.16, deck - 0.24, BOAT.z1]], pal.subject, 1, 'boat');
  // 甲板
  const rim = [...stations.map(([z, w]) => [BOAT.cx + w, deck, z]), ...stations.slice(0, -1).reverse().map(([z, w]) => [BOAT.cx - w, deck, z])];
  put(list, flat(rim.map((p) => V.P(...p))), mixRgb(pal.paper, pal.umber, 0.16), 1, 'boat');
  // 甲板上的件，按落地位置排
  const items = [];
  items.push({ key: -5.5 + 5.0, draw: () => {
    box(list, V, -5.45, deck, 5.0, 1.55, 1.42, 1.9, pal.t.hull, 'boat');
    box(list, V, -5.55, deck + 1.42, 4.9, 1.75, 0.14, 2.1, pal.t.subject, 'boat');
    for (const z of [5.35, 6.2]) quad(list, V, [[-3.9, deck + 0.75, z + 0.55], [-3.9, deck + 0.75, z], [-3.9, deck + 1.15, z], [-3.9, deck + 1.15, z + 0.55]], pal.glass, 1, 'boat');
    quad(list, V, [[-5.15, deck + 0.75, 6.9], [-4.15, deck + 0.75, 6.9], [-4.15, deck + 1.15, 6.9], [-5.15, deck + 1.15, 6.9]], pal.glass, 1, 'boat');
  } });
  items.push({ key: -4.8 + 3.7, draw: () => {
    box(list, V, -4.86, deck, 3.64, 0.12, 4.0, 0.12, pal.t.hull, 'boat');
    quad(list, V, [[-4.8, deck + 3.95, 3.7], [-4.8, deck + 3.6, 3.7], [-4.8, deck + 3.78, 2.9]], pal.marking, 1, 'boat');
  } });
  for (const c of st.crates) if (c.phase === 'stack') items.push({ key: c.x + c.z, draw: () => drawCrate(list, V, pal, c, false) });
  items.sort((a, b) => a.key - b.key);
  for (const it of items) it.draw();
}

/** 鱼箱：主题色三档。新到的箱顶上露一块冰色内衬；棚里的存货盖着盖，整块是浅一档的主题色。 */
function drawCrate(list, V, pal, c, old) {
  const T = old ? pal.t.subjectPale : pal.t.subject;
  const x = c.x - CRATE.sx / 2, z = c.z - CRATE.sz / 2;
  box(list, V, x, c.h, z, CRATE.sx, CRATE.sh, CRATE.sz, T, 'crate');
  if (old) return;
  const top = c.h + CRATE.sh, m = 0.09;
  quad(list, V, [[x + m, top, z + m], [x + CRATE.sx - m, top, z + m], [x + CRATE.sx - m, top, z + CRATE.sz - m], [x + m, top, z + CRATE.sz - m]], pal.glass, 1, 'crate');
}

function drawQuay(list, V, pal, st) {
  const E = QUAY_EDGE_X;
  floorRect(list, V, E, -80, 80, 80, 0, pal.paper, 1, 'ground', true);
  // 淡石板格，只在码头上
  const c = st.camera;
  const g = 2.5;
  for (let i = Math.ceil((E) / g); i * g < c.x + 30; i++) floorRect(list, V, i * g - 0.025, c.z - 40, i * g + 0.025, c.z + 40, 0, pal.ink, 0.07, 'ground');
  for (let j = Math.floor((c.z - 40) / g); j * g < c.z + 40; j++) floorRect(list, V, E, j * g - 0.025, c.x + 30, j * g + 0.025, 0, pal.ink, 0.07, 'ground');
  // 岸边一条记号色
  floorRect(list, V, E, -80, E + 0.16, 80, 0, pal.marking, 1, 'marking', true);
}

function drawShedFloor(list, V, pal) {
  const S = SHED;
  floorRect(list, V, S.x0, S.z0, S.x1, S.z1, 0, pal.indoor, 1, 'ground', true);
  // 滚道：门口进来、拐上横贯的滚道，铺成浅色带加横档
  const lanes = [[LINE_X - 0.42, S.laneZ - 0.5, LINE_X + 0.42, S.z1 + 0.6], [LINE_X - 0.42, S.laneZ - 0.5, S.x1 - 0.25, S.laneZ + 0.5]];
  for (const [x0, z0, x1, z1] of lanes) floorRect(list, V, x0, z0, x1, z1, 0.002, pal.lane, 1, 'marking');
  for (let z = S.laneZ + 0.6; z < S.z1 + 0.5; z += 0.32) floorRect(list, V, LINE_X - 0.38, z - 0.03, LINE_X + 0.38, z + 0.03, 0.004, pal.marking, 0.55, 'marking');
  for (let x = LINE_X + 0.5; x < S.x1 - 0.3; x += 0.32) floorRect(list, V, x - 0.03, S.laneZ - 0.46, x + 0.03, S.laneZ + 0.46, 0.004, pal.marking, 0.55, 'marking');
  // 箱位细框
  for (const cx of SLOT_COLS) {
    for (const row of [-1, 1]) {
      const cz = S.laneZ + row * ROW_OFFSET;
      const hx = CRATE.sx / 2 + 0.08, hz = CRATE.sz / 2 + 0.08, w = 0.035;
      floorRect(list, V, cx - hx, cz - hz, cx + hx, cz - hz + w, 0.003, pal.ink, 0.22, 'marking');
      floorRect(list, V, cx - hx, cz + hz - w, cx + hx, cz + hz, 0.003, pal.ink, 0.22, 'marking');
      floorRect(list, V, cx - hx, cz - hz, cx - hx + w, cz + hz, 0.003, pal.ink, 0.22, 'marking');
      floorRect(list, V, cx + hx - w, cz - hz, cx + hx, cz + hz, 0.003, pal.ink, 0.22, 'marking');
    }
  }
}

/** 站位格：先按顺序点亮成强调色的框，站上人以后退成淡墨。 */
function drawSpots(list, V, pal, st) {
  st.spots.forEach((s, j) => {
    if (s.lit <= 0) return;
    const half = lerp(0.68, 0.46, easeOutCubic(s.lit));
    const z = SPOTS_Z[j], x = LINE_X, w = 0.075;
    const rgb = mixRgb(pal.accent, pal.ink, s.taken);
    const a = s.lit * lerp(1, 0.3, s.taken);
    const tag = s.taken > 0.999 ? 'marking' : 'spot';
    floorRect(list, V, x - half, z - half, x + half, z - half + w, 0.004, rgb, a, tag);
    floorRect(list, V, x - half, z + half - w, x + half, z + half, 0.004, rgb, a, tag);
    floorRect(list, V, x - half, z - half + w, x - half + w, z + half - w, 0.004, rgb, a, tag);
    floorRect(list, V, x + half - w, z - half + w, x + half, z + half - w, 0.004, rgb, a, tag);
  });
}

/** 地上的强调箭头：只标首箱正走的那一段，头在前，尾巴在后面淡掉。 */
function drawArrow(list, V, pal, ar) {
  if (ar.alpha <= 0.002) return;
  const x = LINE_X + 0.95, w = 0.11;
  const tip = Math.max(ar.toZ, ar.head);
  const step = 0.25;
  for (let z = ar.fromZ; z > tip + 0.5; z -= step) {
    const z1 = Math.max(tip + 0.5, z - step);
    const behind = (z + z1) / 2 - tip;
    const a = ar.alpha * (1 - smoothstep(1.4, 3.6, behind));
    floorRect(list, V, x - w, z1, x + w, z, 0.005, pal.accent, a, 'arrow');
  }
  put(list, flat([V.P(x - 0.32, 0.005, tip + 0.55), V.P(x + 0.32, 0.005, tip + 0.55), V.P(x, 0.005, tip - 0.05)]), pal.accent, ar.alpha, 'arrow', false);
}

function drawShedFar(list, V, pal) {
  const S = SHED;
  const T = pal.t.wall;
  box(list, V, S.x0, 0, S.z0, S.x1 - S.x0, S.wallH, S.wall, T, 'shed');
  box(list, V, S.x0, 0, S.z0 + S.wall, S.wall, S.wallH, S.z1 - S.z0 - S.wall, T, 'shed');
  // 远墙内侧的窗与一条主题色檐边
  const zi = S.z0 + S.wall, xi = S.x0 + S.wall;
  for (const xc of [-1.4, 0.45, 2.3]) quad(list, V, [[xc - 0.55, 1.35, zi], [xc + 0.55, 1.35, zi], [xc + 0.55, 2.3, zi], [xc - 0.55, 2.3, zi]], pal.glass, 1, 'shed');
  for (const zc of [-9.4, -7.6, -5.95]) quad(list, V, [[xi, 1.35, zc + 0.5], [xi, 1.35, zc - 0.5], [xi, 2.3, zc - 0.5], [xi, 2.3, zc + 0.5]], mixRgb(pal.glass, pal.umber, 0.12), 1, 'shed');
  quad(list, V, [[xi, S.wallH - 0.32, zi], [S.x1, S.wallH - 0.32, zi], [S.x1, S.wallH - 0.12, zi], [xi, S.wallH - 0.12, zi]], pal.subject, 1, 'shed');
  quad(list, V, [[xi, S.wallH - 0.32, zi], [xi, S.wallH - 0.32, S.z1], [xi, S.wallH - 0.12, S.z1], [xi, S.wallH - 0.12, zi]], pal.t.subject.shade, 1, 'shed');
}

function drawShedNear(list, V, pal) {
  const S = SHED;
  const T = pal.t.wall;
  const doorR = S.doorX[1];
  box(list, V, S.x1 - S.wall, 0, S.z0, S.wall, S.lowH, S.z1 - S.z0 - S.wall, T, 'shed');
  box(list, V, doorR, 0, S.z1 - S.wall, S.x1 - doorR, S.lowH, S.wall, T, 'shed');
  // 矮墙外侧底下一条主题色踢脚
  quad(list, V, [[doorR, 0, S.z1], [S.x1, 0, S.z1], [S.x1, 0.14, S.z1], [doorR, 0.14, S.z1]], pal.subject, 1, 'shed');
  quad(list, V, [[S.x1, 0, S.z1], [S.x1, 0, S.z0], [S.x1, 0.14, S.z0], [S.x1, 0.14, S.z1]], pal.t.subject.shade, 1, 'shed');
  // 近角一根柱子撑棚顶
  box(list, V, S.x1 - S.wall, S.lowH, S.z1 - S.wall, S.wall, S.wallH - S.lowH, S.wall, pal.t.subject, 'shed');
}

/** 棚顶盖板：绕远边（-x 上沿）翻转，顶面主题色、底面纸色。 */
export function lidCorners(lid) {
  const S = SHED;
  const o = 0.15, th = 0.22;
  const hx = S.x0 - o, hh = S.wallH;
  const xs = [S.x0 - o, S.x1 + o], hs = [S.wallH, S.wallH + th], zs = [S.z0 - o, S.z1 + o];
  const c = Math.cos(lid.angle), s = Math.sin(lid.angle);
  const rot = (x, h, z) => {
    const dx = x - hx, dh = h - hh;
    return [hx + dx * c - dh * s - 9 * lid.glide, hh + dx * s + dh * c + 1.4 * lid.glide, z];
  };
  const v = {};
  for (const i of [0, 1]) for (const j of [0, 1]) for (const k of [0, 1]) v[`${i}${j}${k}`] = rot(xs[i], hs[j], zs[k]);
  return v;
}

function drawLid(list, V, pal, lid) {
  if (lid.alpha <= 0.002) return;
  const v = lidCorners(lid);
  const T = pal.t.subject, Tp = pal.t.paper;
  const faces = [
    { q: [v['010'], v['110'], v['111'], v['011']], T, out: 'top' },
    { q: [v['000'], v['001'], v['101'], v['100']], T: Tp, out: 'bottom' },
    { q: [v['001'], v['101'], v['111'], v['011']], T, out: 'z+' },
    { q: [v['000'], v['100'], v['110'], v['010']], T, out: 'z-' },
    { q: [v['100'], v['101'], v['111'], v['110']], T, out: 'x+' },
    { q: [v['000'], v['010'], v['011'], v['001']], T, out: 'x-' },
  ];
  const center = [0, 0, 0];
  for (const p of Object.values(v)) for (let i = 0; i < 3; i++) center[i] += p[i] / 8;
  const vis = faces.map((f) => {
    const c = f.q.reduce((m, p) => [m[0] + p[0] / 4, m[1] + p[1] / 4, m[2] + p[2] / 4], [0, 0, 0]);
    return { ...f, c, d: depthOf(...c), outV: [c[0] - center[0], c[1] - center[1], c[2] - center[2]] };
  }).sort((a, b) => a.d - b.d);
  for (const f of vis) facet(list, V, f.q, f.T, 'lid', lid.alpha, f.outV);
}

const ARM_IDLE = [[-0.25, 0.86], [0.25, 0.86]];

/** 背影小人：脚下锚定的立牌，单位是米；没有脸和手，上衣两档，腿剪刀步。 */
function drawFisher(list, V, pal, f, crates) {
  const look = FISHERS[f.j];
  const g = look.h / 1.72;
  const [fx, fy] = V.P(f.x, 0, f.z);
  const s = V.k * 0.8165;
  const B = (lx, ly) => [fx + lx * s, fy - ly * s];
  const poly = (pts, rgb, tag = 'person') => put(list, flat(pts.map(([x, y]) => B(x, y))), rgb, 1, tag);
  const T = pal.tops[look.top];
  const legRgb = pal.legs[look.legs];
  // 腿：往右上（-z）走，前脚在屏上往右上去
  const sw = f.walking ? 0.17 * Math.sin(f.phase) : 0;
  const feet = [[-0.085 + 0.866 * sw, 0.5 * sw + (f.walking ? 0.04 * Math.max(0, Math.cos(f.phase)) : 0)],
    [0.085 - 0.866 * sw, -0.5 * sw + (f.walking ? 0.04 * Math.max(0, -Math.cos(f.phase)) : 0)]];
  feet.forEach(([ax, ay], i) => {
    const hip = [(i ? 0.09 : -0.09) * g, 0.86 * g];
    const ankle = [ax * g, ay + 0.1 * g];
    poly([[hip[0] - 0.068 * g, hip[1]], [hip[0] + 0.068 * g, hip[1]], [ankle[0] + 0.052 * g, ankle[1]], [ankle[0] - 0.052 * g, ankle[1]]], i ? mixRgb(legRgb, pal.umber, 0.25) : legRgb);
    poly([[ankle[0] - 0.075 * g, ay], [ankle[0] + 0.075 * g, ay], [ankle[0] + 0.07 * g, ay + 0.17 * g], [ankle[0] - 0.07 * g, ay + 0.17 * g]], pal.ink);
  });
  // 上身两档
  poly([[-0.165 * g, 0.8 * g], [0.05 * g, 0.8 * g], [0.05 * g, 1.475 * g], [-0.17 * g, 1.462 * g], [-0.208 * g, 1.4 * g]], T.side);
  poly([[0.05 * g, 0.8 * g], [0.165 * g, 0.8 * g], [0.208 * g, 1.4 * g], [0.17 * g, 1.462 * g], [0.05 * g, 1.475 * g]], T.shade);
  // 手臂：附近有箱子就伸过去扶着，否则垂下（走路时反向摆）
  let hold = null, wBest = 0;
  for (const c of crates) {
    if (c.phase !== 'chain') continue;
    const w = 1 - Math.abs(c.s - (f.j + 1)) / 0.9;
    if (w > wBest) { wBest = w; hold = c; }
  }
  const swing = f.walking ? 0.06 * Math.sin(f.phase) : 0;
  const hands = ARM_IDLE.map(([x, y], i) => [x * g + (i ? -swing : swing), y * g]);
  if (hold) {
    const [cxs, cys] = V.P(hold.x, hold.h + CRATE.sh * 0.55, hold.z);
    const lx = (cxs - fx) / s, ly = -(cys - fy) / s;
    const k = smoothstep(0, 0.45, wBest);
    hands[0] = [lerp(hands[0][0], lx - 0.24, k), lerp(hands[0][1], ly, k)];
    hands[1] = [lerp(hands[1][0], lx + 0.24, k), lerp(hands[1][1], ly, k)];
  }
  [[-0.185, 1.38], [0.185, 1.38]].forEach(([sx0, sy0], i) => {
    const sh = [sx0 * g, sy0 * g];
    const [hx, hy] = hands[i];
    const dx = hx - sh[0], dy = hy - sh[1], l = Math.hypot(dx, dy) || 1;
    const nx = (-dy / l) * 0.05 * g, ny = (dx / l) * 0.05 * g;
    poly([[sh[0] + nx, sh[1] + ny], [sh[0] - nx, sh[1] - ny], [hx - nx * 0.8, hy - ny * 0.8], [hx + nx * 0.8, hy + ny * 0.8]], i ? T.shade : mixRgb(T.side, T.shade, 0.35));
  });
  // 头：后脑勺一团深发，耳边露一线肤色
  const circ = (cx, cy, r, rgb, n = 16) => poly(Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * Math.PI * 2), cy + r * Math.sin((i / n) * Math.PI * 2)]), rgb);
  circ(0.104 * g, 1.552 * g, 0.033 * g, pal.skin, 10);
  circ(0, 1.575 * g, 0.113 * g, pal.hair);
  if (look.hat) {
    const St = pal.t.straw;
    poly(Array.from({ length: 20 }, (_, i) => [0.27 * g * Math.cos((i / 20) * Math.PI * 2), 1.655 * g + 0.07 * g * Math.sin((i / 20) * Math.PI * 2)]), St.side);
    poly(Array.from({ length: 11 }, (_, i) => [0.13 * g * Math.cos((i / 10) * Math.PI), 1.665 * g + 0.11 * g * Math.sin((i / 10) * Math.PI)]), St.top);
  }
}

function drawBollard(list, V, pal, z) {
  prism(list, V, QUAY_EDGE_X + 0.3, z, 0.17, 0, 0.42, 8, pal.t.marking, 'quay');
}

function drawRope(list, V, pal, a, b) {
  const [ax, ay] = V.P(...a), [bx, by] = V.P(...b);
  const mx = (ax + bx) / 2, my = (ay + by) / 2 + 6 * (V.k / 60);
  const pts = [];
  const w = 1.6 * (V.k / 60);
  for (let i = 0; i <= 8; i++) {
    const s = i / 8, r = 1 - s;
    pts.push([r * r * ax + 2 * r * s * mx + s * s * bx, r * r * ay + 2 * r * s * my + s * s * by]);
  }
  const poly = [...pts.map(([x, y]) => [x, y - w / 2]), ...pts.reverse().map(([x, y]) => [x, y + w / 2])];
  put(list, flat(poly), pal.rope, 1, 'quay', false);
}

const isInside = (c) => c.phase === 'roll' || c.phase === 'placed' ? c.z < SHED.z1 : false;

/** 整页画单：从远到近、从地面到立体件，返回多边形清单。 */
export function buildPage(st, W, H) {
  const pal = makePalette(st.params);
  const V = makeView(st.camera, W, H);
  const list = [];
  drawSea(list, V, pal, st);
  drawKun(list, V, pal, st.kunRise);
  drawBoat(list, V, pal, st);
  drawQuay(list, V, pal, st);
  drawShedFloor(list, V, pal);
  drawSpots(list, V, pal, st);
  drawArrow(list, V, pal, st.arrow);
  drawPhrase(list, V, pal, st.title);
  drawPhrase(list, V, pal, st.rule);
  // 系缆绳在码头地面之上
  drawRope(list, V, pal, [QUAY_EDGE_X + 0.3, 0.38, 4.9], [BOAT.cx + 1.25, BOAT.deckH + st.bob + 0.1, 6.0]);
  drawRope(list, V, pal, [QUAY_EDGE_X + 0.3, 0.38, -1.5], [BOAT.cx + 0.9, BOAT.deckH + st.bob + 0.1, -0.4]);

  // 棚：远墙 → 棚里的箱子（按落地位置）→ 矮墙与柱
  drawShedFar(list, V, pal);
  const inside = [];
  for (const [col, row] of OLD_SLOTS) {
    const c = { x: SLOT_COLS[col], h: 0, z: SHED.laneZ + row * ROW_OFFSET };
    inside.push({ key: c.x + c.z, draw: () => drawCrate(list, V, pal, c, true) });
  }
  // 靠后墙码两层存货，棚里才有一排排重复的节奏。
  for (const x of SLOT_COLS) {
    for (const layer of [0, 1]) {
      const c = { x, h: layer * CRATE.sh, z: SHED.z0 + SHED.wall + 0.6 };
      inside.push({ key: c.x + c.z + layer * 1e-3, draw: () => drawCrate(list, V, pal, c, true) });
    }
  }
  for (const c of st.crates) if (isInside(c)) inside.push({ key: c.x + c.z, draw: () => drawCrate(list, V, pal, c, false) });
  inside.sort((a, b) => a.key - b.key).forEach((o) => o.draw());
  drawShedNear(list, V, pal);

  // 棚外：人、手里和半空的箱子、系缆桩，按落地位置排
  const outside = [];
  for (const f of st.fishers) outside.push({ key: f.x + f.z, draw: () => drawFisher(list, V, pal, f, st.crates) });
  for (const c of st.crates) {
    if (c.phase === 'chain' || ((c.phase === 'roll' || c.phase === 'placed') && !isInside(c))) {
      outside.push({ key: c.x + c.z, draw: () => drawCrate(list, V, pal, c, false) });
    }
  }
  for (const z of [4.9, -1.5]) outside.push({ key: QUAY_EDGE_X + 0.3 + z, draw: () => drawBollard(list, V, pal, z) });
  outside.sort((a, b) => a.key - b.key).forEach((o) => o.draw());

  drawLid(list, V, pal, st.lid);
  return list;
}

const css = ([r, g, b]) => `rgb(${r},${g},${b})`;

function paint(ctx2d, list) {
  ctx2d.lineJoin = 'round';
  for (const it of list) {
    const p = it.pts;
    ctx2d.globalAlpha = it.a;
    ctx2d.fillStyle = css(it.rgb);
    ctx2d.beginPath();
    ctx2d.moveTo(p[0], p[1]);
    for (let i = 2; i < p.length; i += 2) ctx2d.lineTo(p[i], p[i + 1]);
    ctx2d.closePath();
    ctx2d.fill();
    if (it.solid && it.a >= 0.999) {
      // 同色细边只为盖住相邻面之间的抗锯齿缝，不是描边。
      ctx2d.strokeStyle = ctx2d.fillStyle;
      ctx2d.lineWidth = 0.7;
      ctx2d.stroke();
    }
  }
  ctx2d.globalAlpha = 1;
}

// ───────────────────────── 像素滤镜 ─────────────────────────
/** 任意画面 → 平涂纸色：每个像素归到调色板里最近的一档，再压一层跟着镜头走的淡石板格。 */
export function bookFilter(rgba, w, h, st) {
  const pal = makePalette(st.params);
  const tones = [];
  for (const T of [pal.t.paper, pal.t.subject, pal.t.subjectPale, pal.t.marking, pal.t.wall, tri(pal.accent, pal), tri(pal.ink, pal), tri(pal.sea, pal), ...pal.tops]) {
    tones.push(T.top, T.side, T.shade);
  }
  const V = makeView(st.camera, w, h);
  const cell = 2.5;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, o = 0; y < h; y++) {
    for (let x = 0; x < w; x++, o += 4) {
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      let best = tones[0], bd = Infinity;
      for (const c of tones) {
        const d = 2 * (c[0] - r) ** 2 + 4 * (c[1] - g) ** 2 + 3 * (c[2] - b) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      const [wx, wz] = V.floorAt(x + 0.5, y + 0.5);
      const ex = Math.abs(wx / cell - Math.round(wx / cell)) * cell * V.k;
      const ez = Math.abs(wz / cell - Math.round(wz / cell)) * cell * V.k;
      const line = ex < 0.6 || ez < 0.6 ? 0.92 : 1;
      out[o] = Math.round(best[0] * line);
      out[o + 1] = Math.round(best[1] * line);
      out[o + 2] = Math.round(best[2] * line);
      out[o + 3] = rgba[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      // 整页由 renderCanvas 画好，宿主不要再把滤镜叠到成片上。
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
        paint(ctx2d, buildPage(st, W, H));
      },
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return bookFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
    },
  };
}

/** 测试用：一处地面点在某帧的屏幕位置。 */
export function screenOf(st, W, H, x, h, z) {
  return makeView(st.camera, W, H).P(x, h, z);
}
export { rollPath };
