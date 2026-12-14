// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 data-physical 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/data-physical/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  KUN_EYE,
  PUCK_H,
  PUCK_R,
  SLAB_TOP,
  TILE_D,
  TILE_W,
  TOTAL_KM,
  evaluate,
  planColumns,
  tilePose,
} from './evaluate.mjs';

// 屏上文字白名单：只用仓库 fonts/ 子集里有的字（自测逐字核对）；= 和 + 用线条画。
export const SCREEN_TEXT = Object.freeze({
  sans: Object.freeze(['距', '还有', '远洋', '概念样片', '已回', '·']),
  latin: Object.freeze(['km', '…', '·', '01…12']),
  brush: Object.freeze(['北冥']),
});
/** 数字只出阿拉伯数字（拉丁子集里没有逗号）。 */
export const formatKm = (v) => String(Math.max(0, Math.round(v)));
export const monthLabel = (m) => String(m + 1).padStart(2, '0');

const F_SANS = (px, w = 500) => `${w} ${px}px "NotoSansSC"`;
const F_LATIN = (px, w = 400) => `${w} ${px}px "Barlow"`;
const F_BRUSH = (px) => `400 ${px}px "MaShanZheng"`;

const INK = [29, 28, 26];
const SWEEP_TOP = [200, 192, 181];
const SWEEP_LOW = [222, 214, 202];
const SWEEP_POOL = [236, 228, 214];
const SLAB_LIT = [108, 100, 91];
const SLAB_DIM = [80, 74, 68];
const SLAB_WALL = [64, 60, 56];
const INLAY = [232, 222, 202];
const BRONZE = [150, 110, 58];
const PUCK_RGB = [180, 138, 78];
const PATINA = [64, 44, 22];
const KEY_RGB = [1.0, 0.93, 0.82];
const RIM_RGB = [0.7, 0.8, 1.0];
const AMB_RGB = [0.95, 0.95, 0.96];

const GLAZE = { amb: 0.44, diff: 0.84, rim: 0.4, spec: 0.22, gloss: 40, metal: false };
const METAL = { amb: 0.36, diff: 0.78, rim: 0.46, spec: 0.62, gloss: 12, metal: true };

const rgbCss = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

// —— 鲲形石板轮廓（侧身剪影平放：+X 头，−X 尾，−Z 背，+Z 腹）——
const KUN_KEYS = [
  [3.8, 0.04], [3.55, -0.42], [3.05, -0.78], [2.3, -1.0], [1.3, -1.13], [0.2, -1.17], [-0.9, -1.08],
  [-1.9, -0.86], [-2.75, -0.56], [-3.25, -0.33], [-3.7, -0.8], [-4.28, -1.24], [-4.05, -0.58],
  [-3.84, -0.02], [-4.05, 0.56], [-4.28, 1.2], [-3.7, 0.78], [-3.25, 0.34], [-2.75, 0.6],
  [-1.9, 0.92], [-0.9, 1.12], [0.2, 1.17], [1.3, 1.12], [2.3, 0.96], [3.05, 0.74], [3.55, 0.42],
];
function chaikin(pts, rounds) {
  let cur = pts;
  for (let r = 0; r < rounds; r++) {
    const next = [];
    for (let i = 0; i < cur.length; i++) {
      const a = cur[i];
      const b = cur[(i + 1) % cur.length];
      next.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      next.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    cur = next;
  }
  return cur;
}
const KUN_OUTLINE = (() => {
  const pts = chaikin(KUN_KEYS, 3);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area > 0 ? pts : pts.reverse();
})();
// 轮廓按弧长取刻度点：位置与向内法线
const KUN_TICKS = (() => {
  const out = [];
  const pts = KUN_OUTLINE;
  const step = 0.085;
  let carry = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // 正向绕行（x→z 逆时针）时，向内法线是 (−dz, dx)
    const nx = -(b[1] - a[1]) / len;
    const nz = (b[0] - a[0]) / len;
    let s = carry;
    while (s < len) {
      const u = s / len;
      out.push({ x: lerp(a[0], b[0], u), z: lerp(a[1], b[1], u), nx, nz });
      s += step;
    }
    carry = s - len;
  }
  return out;
})();

function hull2d(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function shadeRgb(albedo, n, view, mat, light, tone = 1, keyScale = 1) {
  const kd = keyScale * Math.max(0, vec3.dot(n, light.key));
  const kr = Math.max(0, vec3.dot(n, light.rim));
  const sky = 0.55 + 0.45 * n[1];
  const h = vec3.norm(vec3.add(light.key, view));
  const sp = keyScale * mat.spec * Math.max(0, vec3.dot(n, h)) ** mat.gloss;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const lit = mat.amb * sky * AMB_RGB[c] + mat.diff * kd * KEY_RGB[c] + mat.rim * kr * RIM_RGB[c];
    out[c] = albedo[c] * tone * lit + 255 * sp * (mat.metal ? (albedo[c] / 255) * 1.3 : 0.9);
  }
  return out;
}

function polyPath(g, pts) {
  g.beginPath();
  if (pts.length < 3) return;
  g.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
  g.closePath();
}

function makeView(st, W, H) {
  const { eye, target, fovDeg, dist } = st.cam;
  const vp = mat4.mul(mat4.perspective(fovDeg, W / H, 0.05, 80), mat4.lookAt(eye, target, [0, 1, 0]));
  const project = (p) => projectPerspective(p, vp, W, H);
  const pxPerUnit = H / (2 * dist * Math.tan((fovDeg * Math.PI) / 360));
  const fwd = vec3.norm(vec3.sub(target, eye));
  const ahead = (q) => vec3.dot(vec3.sub(q, eye), fwd) - 0.08;
  /** 世界多边形先按近裁面裁掉相机身后的部分，再投到屏幕。 */
  const poly = (pts3) => {
    const kept = [];
    for (let i = 0; i < pts3.length; i++) {
      const a = pts3[i];
      const b = pts3[(i + 1) % pts3.length];
      const da = ahead(a);
      const db = ahead(b);
      if (da >= 0) kept.push(a);
      if ((da >= 0) !== (db >= 0)) kept.push(vec3.lerp(a, b, da / (da - db)));
    }
    return kept.map(project);
  };
  return { eye, target, dist, project, poly, pxPerUnit };
}

/** 平放在水平面 y 上的文字：用该点的局部仿射近似透视，像嵌刻在台面里。 */
function planeText(g, view, x, y, z, text, font, worldPx, { align = 'center', rot = 0, color = INLAY, alpha = 1 } = {}) {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const d = 0.05;
  const p0 = view.project([x, y, z]);
  const pu = view.project([x + c * d, y, z - s * d]);
  const pv = view.project([x + s * d, y, z + c * d]);
  if (!p0.visible || !pu.visible || !pv.visible) return;
  const k = worldPx / d;
  g.save();
  g.setTransform((pu.x - p0.x) * k, (pu.y - p0.y) * k, (pv.x - p0.x) * k, (pv.y - p0.y) * k, p0.x, p0.y);
  g.font = font;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = rgbCss(color, alpha);
  g.fillText(text, 0, 0);
  g.restore();
}

function worldPolyline(g, view, pts3) {
  let started = false;
  g.beginPath();
  for (const p of pts3) {
    const q = view.project(p);
    if (!q.visible) continue;
    if (!started) { g.moveTo(q.x, q.y); started = true; } else g.lineTo(q.x, q.y);
  }
}

function drawBackdrop(g, W, H) {
  const lin = g.createLinearGradient(0, 0, 0, H);
  lin.addColorStop(0, rgbCss(SWEEP_TOP));
  lin.addColorStop(1, rgbCss(SWEEP_LOW));
  g.fillStyle = lin;
  g.fillRect(0, 0, W, H);
  const pool = g.createRadialGradient(W * 0.3, H * 0.42, 0, W * 0.3, H * 0.42, W * 0.72);
  pool.addColorStop(0, rgbCss(SWEEP_POOL, 0.85));
  pool.addColorStop(1, rgbCss(SWEEP_POOL, 0));
  g.fillStyle = pool;
  g.fillRect(0, 0, W, H);
}

function slabTopScreen(view) {
  return view.poly(KUN_OUTLINE.map(([x, z]) => [x, SLAB_TOP, z]));
}

function drawSlab(g, view, light, W, H) {
  const top = slabTopScreen(view);
  // 石板投在背景上的影
  const ox = -SLAB_TOP * (light.key[0] / light.key[1]);
  const oz = -SLAB_TOP * (light.key[2] / light.key[1]);
  const blur = clamp(view.pxPerUnit * 0.05, 1.5, 12);
  g.save();
  g.filter = `blur(${blur.toFixed(1)}px)`;
  g.fillStyle = 'rgba(52,40,30,0.4)';
  polyPath(g, view.poly(KUN_OUTLINE.map(([x, z]) => [x + ox * 1.6, 0, z + oz * 1.6])));
  g.fill();
  g.restore();

  // 侧壁：朝向相机的一圈，由远到近
  const walls = [];
  for (let i = 0; i < KUN_OUTLINE.length; i++) {
    const a = KUN_OUTLINE[i];
    const b = KUN_OUTLINE[(i + 1) % KUN_OUTLINE.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = [(b[1] - a[1]) / len, 0, -(b[0] - a[0]) / len];
    const mid = [(a[0] + b[0]) / 2, SLAB_TOP / 2, (a[1] + b[1]) / 2];
    const toEye = vec3.sub(view.eye, mid);
    if (vec3.dot(n, toEye) <= 0) continue;
    walls.push({ a, b, n, d: vec3.len(toEye) });
  }
  walls.sort((p, q) => q.d - p.d);
  for (const w of walls) {
    const lit = 0.55 + 0.75 * Math.max(0, vec3.dot(w.n, light.key)) + 0.35 * Math.max(0, vec3.dot(w.n, light.rim));
    const pts = view.poly([
      [w.a[0], SLAB_TOP, w.a[1]],
      [w.b[0], SLAB_TOP, w.b[1]],
      [w.b[0], 0, w.b[1]],
      [w.a[0], 0, w.a[1]],
    ]);
    g.fillStyle = rgbCss(SLAB_WALL.map((c) => c * lit));
    polyPath(g, pts);
    g.fill();
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 0.8;
    g.stroke();
  }

  // 顶面：迎光一侧略亮
  const pA = view.project([-3.8, SLAB_TOP, 1.2]);
  const pB = view.project([3.4, SLAB_TOP, -1.2]);
  const grad = g.createLinearGradient(pA.x, pA.y, pB.x, pB.y);
  grad.addColorStop(0, rgbCss(SLAB_LIT));
  grad.addColorStop(1, rgbCss(SLAB_DIM));
  g.fillStyle = grad;
  polyPath(g, top);
  g.fill();

  // 石纹：几条确定的细脉
  g.save();
  polyPath(g, top);
  g.clip();
  g.lineWidth = clamp(view.pxPerUnit * 0.006, 0.6, 2.2);
  for (let v = 0; v < 7; v++) {
    const z0 = -1.1 + v * 0.36;
    const pts = [];
    for (let s = 0; s <= 24; s++) {
      const x = -4.3 + (s / 24) * 8.2;
      pts.push([x, SLAB_TOP, z0 + 0.22 * Math.sin(x * (0.6 + v * 0.13) + v * 1.7) + 0.06 * Math.sin(x * 3.1 + v)]);
    }
    g.strokeStyle = `rgba(236,226,210,${(0.035 + (v % 3) * 0.015).toFixed(3)})`;
    worldPolyline(g, view, pts);
    g.stroke();
  }
  g.restore();

  // 磨光倒角：沿顶面外缘一线亮
  g.strokeStyle = 'rgba(238,228,210,0.32)';
  g.lineWidth = clamp(view.pxPerUnit * 0.008, 0.8, 2.4);
  polyPath(g, top);
  g.stroke();
  return top;
}

function drawInlay(g, view, plan, top) {
  g.save();
  polyPath(g, top);
  g.clip();
  const lw = clamp(view.pxPerUnit * 0.0065, 0.7, 2.6);
  g.lineCap = 'butt';
  // 外缘刻度：沿轮廓向内，每五格一根长的
  KUN_TICKS.forEach((tk, i) => {
    const major = i % 5 === 0;
    const r0 = 0.06;
    const r1 = major ? 0.17 : 0.11;
    const a = view.project([tk.x + tk.nx * r0, SLAB_TOP, tk.z + tk.nz * r0]);
    const b = view.project([tk.x + tk.nx * r1, SLAB_TOP, tk.z + tk.nz * r1]);
    if (!a.visible || !b.visible) return;
    g.strokeStyle = rgbCss(INLAY, major ? 0.62 : 0.42);
    g.lineWidth = major ? lw * 1.5 : lw;
    g.beginPath();
    g.moveTo(a.x, a.y);
    g.lineTo(b.x, b.y);
    g.stroke();
  });
  // 脊线：柱子沿着走的虚线
  g.strokeStyle = rgbCss(INLAY, 0.5);
  g.lineWidth = lw;
  for (let x = -3.2; x < 2.35; x += 0.11) {
    const x1 = Math.min(2.35, x + 0.06);
    const leg0 = plan.legs[0];
    const zAt = (xx) => leg0.z + (0.09 * Math.sin(xx * 0.72 + 0.5) - 0.09 * Math.sin(leg0.x * 0.72 + 0.5));
    worldPolyline(g, view, [[x, SLAB_TOP, zAt(x)], [x1, SLAB_TOP, zAt(x1)]]);
    g.stroke();
  }
  // 鳃线
  const gill = [];
  for (let s = 0; s <= 20; s++) {
    const z = -0.86 + (s / 20) * 1.7;
    gill.push([2.3 + 0.14 * Math.cos((z / 0.86) * (Math.PI / 2)), SLAB_TOP, z]);
  }
  g.strokeStyle = rgbCss(INLAY, 0.5);
  g.lineWidth = lw * 1.2;
  worldPolyline(g, view, gill);
  g.stroke();
  // 鲲眼：双圈与刻度，圆饼会落在这里
  const [ex, ez] = KUN_EYE;
  for (const r of [PUCK_R + 0.05, PUCK_R + 0.13]) {
    const ring = [];
    for (let s = 0; s <= 64; s++) ring.push([ex + r * Math.cos((s / 64) * TAU), SLAB_TOP, ez + r * Math.sin((s / 64) * TAU)]);
    worldPolyline(g, view, ring);
    g.strokeStyle = rgbCss(INLAY, 0.55);
    g.stroke();
  }
  for (let s = 0; s < 48; s++) {
    const a = (s / 48) * TAU;
    const r1 = PUCK_R + (s % 4 === 0 ? 0.13 : 0.09);
    worldPolyline(g, view, [
      [ex + (PUCK_R + 0.05) * Math.cos(a), SLAB_TOP, ez + (PUCK_R + 0.05) * Math.sin(a)],
      [ex + r1 * Math.cos(a), SLAB_TOP, ez + r1 * Math.sin(a)],
    ]);
    g.strokeStyle = rgbCss(INLAY, 0.45);
    g.stroke();
  }
  // 月份：嵌刻在每根柱子腹侧
  for (const leg of plan.legs) {
    planeText(g, view, leg.x, SLAB_TOP, leg.z + 0.3, monthLabel(leg.m), F_LATIN(100, 500), 0.0012, { alpha: 0.72 });
  }
  g.restore();
}

function columnHeight(plan, st, m) {
  return st.landed[m] * plan.tileH;
}

function drawShadows(g, view, plan, st, light, top) {
  const sx = -light.key[0] / light.key[1];
  const sz = -light.key[2] / light.key[1];
  const blur = clamp(view.pxPerUnit * 0.028, 1.2, 10);
  g.save();
  polyPath(g, top);
  g.clip();
  // 接触暗角
  g.filter = `blur(${(blur * 0.8).toFixed(1)}px)`;
  g.fillStyle = 'rgba(16,12,10,0.5)';
  g.beginPath();
  for (const leg of plan.legs) {
    if (st.landed[leg.m] === 0) continue;
    const c = Math.cos(leg.yaw);
    const s = Math.sin(leg.yaw);
    const corners = view.poly([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
      const hx = a * (TILE_W / 2 + 0.02);
      const hz = b * (TILE_D / 2 + 0.02);
      return [leg.x + hx * c + hz * s, SLAB_TOP, leg.z - hx * s + hz * c];
    }));
    if (corners.length < 3) continue;
    g.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) g.lineTo(corners[i].x, corners[i].y);
    g.closePath();
  }
  g.fill();
  // 主光长软影
  g.filter = `blur(${blur.toFixed(1)}px)`;
  g.fillStyle = 'rgba(30,22,16,0.52)';
  g.beginPath();
  const addHull = (pts2) => {
    const hull = view.poly(hull2d(pts2).map(([x, z]) => [x, SLAB_TOP, z]));
    if (hull.length < 3) return;
    g.moveTo(hull[0].x, hull[0].y);
    for (let i = 1; i < hull.length; i++) g.lineTo(hull[i].x, hull[i].y);
    g.closePath();
  };
  for (const leg of plan.legs) {
    const h = columnHeight(plan, st, leg.m);
    if (h <= 0) continue;
    const c = Math.cos(leg.yaw);
    const s = Math.sin(leg.yaw);
    const pts = [];
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const hx = (a * TILE_W) / 2;
      const hz = (b * TILE_D) / 2;
      const x = leg.x + hx * c + hz * s;
      const z = leg.z - hx * s + hz * c;
      pts.push([x, z], [x + sx * h, z + sz * h]);
    }
    addHull(pts);
  }
  if (st.puck.visible) {
    const h = st.puck.y + PUCK_H / 2 - SLAB_TOP;
    const pts = [];
    const lift = Math.max(0, h - PUCK_H);
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      const x = KUN_EYE[0] + PUCK_R * Math.cos(a);
      const z = KUN_EYE[1] + PUCK_R * Math.sin(a);
      pts.push([x + sx * lift, z + sz * lift], [x + sx * h, z + sz * h]);
    }
    if (lift < 0.6) addHull(pts);
  }
  g.fill();
  g.restore();
}

function tileBasis(pose) {
  const cy = Math.cos(pose.yaw);
  const sy = Math.sin(pose.yaw);
  let ex = [cy, 0, -sy];
  let ey = [0, 1, 0];
  let ez = [sy, 0, cy];
  if (pose.tiltX || pose.tiltZ) {
    const ca = Math.cos(pose.tiltX);
    const sa = Math.sin(pose.tiltX);
    const ey1 = vec3.add(vec3.scale(ey, ca), vec3.scale(ez, sa));
    ez = vec3.sub(vec3.scale(ez, ca), vec3.scale(ey, sa));
    const cb = Math.cos(pose.tiltZ);
    const sb = Math.sin(pose.tiltZ);
    const ex2 = vec3.add(vec3.scale(ex, cb), vec3.scale(ey1, sb));
    ey = vec3.sub(vec3.scale(ey1, cb), vec3.scale(ex, sb));
    ex = ex2;
  }
  return [ex, ey, ez];
}

const BOX_FACES = [
  { axis: 0, sign: 1, idx: [1, 3, 7, 5] },
  { axis: 0, sign: -1, idx: [0, 4, 6, 2] },
  { axis: 1, sign: 1, idx: [2, 3, 7, 6] },
  { axis: 1, sign: -1, idx: [0, 1, 5, 4] },
  { axis: 2, sign: 1, idx: [4, 5, 7, 6] },
  { axis: 2, sign: -1, idx: [0, 2, 3, 1] },
];

/** 一片砖：可见面按材质受光，侧面底边一道发丝暗缝、顶边一线高光。 */
/** occluder：左边上一根柱子的顶高与右缘；落在它斜影线以下的面不受主光。 */
function drawTile(g, view, light, pose, half, albedo, mat, tone, haze, occluder = null) {
  const basis = tileBasis(pose);
  const c = [pose.x, pose.y, pose.z];
  const corners = [];
  const screen = [];
  for (let i = 0; i < 8; i++) {
    const p = vec3.add(c, vec3.add(
      vec3.scale(basis[0], (i & 1 ? 1 : -1) * half[0]),
      vec3.add(vec3.scale(basis[1], (i & 2 ? 1 : -1) * half[1]), vec3.scale(basis[2], (i & 4 ? 1 : -1) * half[2])),
    ));
    corners.push(p);
    const q = view.project(p);
    if (!q.visible) return;
    screen.push(q);
  }
  const thick = Math.hypot(screen[2].x - screen[0].x, screen[2].y - screen[0].y);
  const seam = clamp((thick - 0.7) / 3.2, 0.1, 0.62);
  for (const f of BOX_FACES) {
    const n = vec3.scale(basis[f.axis], f.sign);
    const fc = vec3.add(c, vec3.scale(n, half[f.axis]));
    const toEye = vec3.sub(view.eye, fc);
    if (vec3.dot(n, toEye) <= 0) continue;
    let keyScale = 1;
    if (occluder && fc[0] > occluder.rightX && light.key[0] < -1e-3) {
      const edgeY = occluder.topY - (fc[0] - occluder.rightX) * (light.key[1] / -light.key[0]);
      if (fc[1] < edgeY) keyScale = 0.12;
    }
    let rgb = shadeRgb(albedo, n, vec3.norm(toEye), mat, light, tone, keyScale);
    if (haze > 0) rgb = mix3(rgb, SWEEP_LOW, haze);
    const pts = f.idx.map((i) => screen[i]);
    if (mat.metal && f.axis !== 1) {
      // 金属侧面：横向一道环境反光带
      const band = g.createLinearGradient(pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      band.addColorStop(0, rgbCss(rgb.map((v) => clamp(v * 1.35, 0, 255))));
      band.addColorStop(0.45, rgbCss(rgb.map((v) => clamp(v * 0.8, 0, 255))));
      band.addColorStop(1, rgbCss(rgb.map((v) => clamp(v * 1.2, 0, 255))));
      g.fillStyle = band;
    } else {
      g.fillStyle = rgbCss(rgb.map((v) => clamp(v, 0, 255)));
    }
    polyPath(g, pts);
    g.fill();
    if (f.axis === 1) continue;
    // 侧面：idx 里 ey− 的两个角是底边，ey+ 的两个是顶边
    const lo = f.idx.filter((i) => !(i & 2)).map((i) => screen[i]);
    const hi = f.idx.filter((i) => i & 2).map((i) => screen[i]);
    g.lineWidth = 1;
    g.strokeStyle = `rgba(18,16,14,${seam.toFixed(3)})`;
    g.beginPath();
    g.moveTo(lo[0].x, lo[0].y);
    g.lineTo(lo[1].x, lo[1].y);
    g.stroke();
    g.strokeStyle = `rgba(255,252,244,${(seam * 0.55).toFixed(3)})`;
    g.lineWidth = 0.8;
    g.beginPath();
    g.moveTo(hi[0].x, hi[0].y);
    g.lineTo(hi[1].x, hi[1].y);
    g.stroke();
  }
}

function drawPuck(g, view, light, st) {
  const [ex, ez] = KUN_EYE;
  const yTop = st.puck.y + PUCK_H / 2;
  const yBot = st.puck.y - PUCK_H / 2;
  const seg = 56;
  const ring = (y) => {
    const out = [];
    for (let i = 0; i < seg; i++) {
      const a = (i / seg) * TAU;
      out.push(view.project([ex + PUCK_R * Math.cos(a), y, ez + PUCK_R * Math.sin(a)]));
    }
    return out;
  };
  const tops = ring(yTop);
  const bots = ring(yBot);
  if (tops.some((q) => !q.visible) || bots.some((q) => !q.visible)) return;
  for (let i = 0; i < seg; i++) {
    const a = ((i + 0.5) / seg) * TAU;
    const n = [Math.cos(a), 0, Math.sin(a)];
    const mid = [ex + PUCK_R * n[0], st.puck.y, ez + PUCK_R * n[2]];
    const toEye = vec3.sub(view.eye, mid);
    if (vec3.dot(n, toEye) <= 0) continue;
    const rgb = shadeRgb(PUCK_RGB, n, vec3.norm(toEye), METAL, light);
    const j = (i + 1) % seg;
    g.fillStyle = rgbCss(rgb.map((v) => clamp(v, 0, 255)));
    polyPath(g, [tops[i], tops[j], bots[j], bots[i]]);
    g.fill();
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 0.6;
    g.stroke();
  }
  const topRgb = shadeRgb(PUCK_RGB, [0, 1, 0], vec3.norm(vec3.sub(view.eye, [ex, yTop, ez])), METAL, light);
  const ctr = view.project([ex, yTop, ez]);
  const far = view.project([ex - PUCK_R, yTop, ez + PUCK_R]);
  const sheen = g.createLinearGradient(far.x, far.y, 2 * ctr.x - far.x, 2 * ctr.y - far.y);
  sheen.addColorStop(0, rgbCss(topRgb.map((v) => clamp(v * 1.18, 0, 255))));
  sheen.addColorStop(1, rgbCss(topRgb.map((v) => clamp(v * 0.82, 0, 255))));
  g.fillStyle = sheen;
  polyPath(g, tops);
  g.fill();
  // 刻字：深色铜锈
  g.save();
  polyPath(g, tops);
  g.clip();
  const rot = st.puck.spin;
  const lw = clamp(view.pxPerUnit * 0.006, 0.6, 2);
  for (let s = 0; s < 60; s++) {
    const a = (s / 60) * TAU + rot;
    const r1 = PUCK_R * (s % 5 === 0 ? 0.8 : 0.86);
    worldPolyline(g, view, [
      [ex + PUCK_R * 0.92 * Math.cos(a), yTop, ez + PUCK_R * 0.92 * Math.sin(a)],
      [ex + r1 * Math.cos(a), yTop, ez + r1 * Math.sin(a)],
    ]);
    g.strokeStyle = rgbCss(PATINA, 0.7);
    g.lineWidth = lw;
    g.stroke();
  }
  const ox = (dx, dz) => [ex + dx * Math.cos(rot) + dz * Math.sin(rot), ez - dx * Math.sin(rot) + dz * Math.cos(rot)];
  const [nx, nz] = ox(0, 0.02);
  planeText(g, view, nx, yTop, nz, formatKm(TOTAL_KM), F_LATIN(100, 300), 0.0021, { rot, color: PATINA, alpha: 0.9 });
  const [kx, kz] = ox(0, 0.2);
  planeText(g, view, kx, yTop, kz, 'km', F_LATIN(100, 500), 0.0009, { rot, color: PATINA, alpha: 0.85 });
  const [bx, bz] = ox(0, -0.2);
  planeText(g, view, bx, yTop, bz, '北冥', F_BRUSH(100), 0.0011, { rot, color: PATINA, alpha: 0.85 });
  g.restore();
}

function textRun(g, x, y, parts) {
  let cx = x;
  for (const part of parts) {
    if (part.draw) {
      part.draw(g, cx, y);
      cx += part.width + (part.gap ?? 0);
      continue;
    }
    g.font = part.font;
    g.fillStyle = part.color;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillText(part.text, cx, y);
    cx += g.measureText(part.text).width + (part.gap ?? 0);
  }
  return cx;
}

function equalsMark(size, color) {
  const w = size * 0.55;
  return {
    width: w,
    gap: size * 0.28,
    draw(g, x, y) {
      g.fillStyle = color;
      const t = Math.max(1, size * 0.07);
      g.fillRect(x, y - size * 0.42, w, t);
      g.fillRect(x, y - size * 0.24, w, t);
    },
  };
}

function plusMark(size, color) {
  const w = size * 0.5;
  return {
    width: w,
    gap: size * 0.12,
    draw(g, x, y) {
      g.fillStyle = color;
      const t = Math.max(1, size * 0.075);
      g.fillRect(x, y - size * 0.36 - t / 2, w, t);
      g.fillRect(x + w / 2 - t / 2, y - size * 0.36 - w / 2, t, w);
    },
  };
}

/** 材质小样：一片迷你砖。 */
function swatchMark(size, rgb, gap = 10) {
  return {
    width: size * 1.25,
    gap,
    draw(g, x, y) {
      const w = size * 1.0;
      const d = size * 0.34;
      const h = size * 0.26;
      const y0 = y - size * 0.62;
      const topC = rgb.map((v) => clamp(v * 1.02, 0, 255));
      const frontC = rgb.map((v) => clamp(v * 0.86, 0, 255));
      const sideC = rgb.map((v) => clamp(v * 0.62, 0, 255));
      g.fillStyle = rgbCss(topC);
      g.beginPath();
      g.moveTo(x, y0 + d);
      g.lineTo(x + d * 0.7, y0);
      g.lineTo(x + w + d * 0.7, y0);
      g.lineTo(x + w, y0 + d);
      g.closePath();
      g.fill();
      g.fillStyle = rgbCss(frontC);
      g.fillRect(x, y0 + d, w, h);
      g.fillStyle = rgbCss(sideC);
      g.beginPath();
      g.moveTo(x + w, y0 + d);
      g.lineTo(x + w + d * 0.7, y0);
      g.lineTo(x + w + d * 0.7, y0 + h);
      g.lineTo(x + w, y0 + d + h);
      g.closePath();
      g.fill();
    },
  };
}

const inkCss = (a) => rgbCss(INK, a);

function paperPlate(g, x, y, w, h, alpha) {
  g.fillStyle = `rgba(244,239,229,${(0.84 * alpha).toFixed(3)})`;
  g.fillRect(x, y, w, h);
}

/** 一片砖侧边的方括号 + 引线 + 单位读数。 */
function drawUnitTag(g, view, light, plan, m, k, swatchRgb, valueKm, alpha, label, W, H) {
  if (alpha <= 0.01) return null;
  const tile = plan.tiles[plan.legs[m].first + k];
  const pose = tilePose(plan, tile, 99);
  const basis = tileBasis(pose);
  const half = [TILE_W / 2, plan.tileH / 2, TILE_D / 2];
  // 取屏幕上最靠右的那条竖棱
  let best = null;
  for (const [a, b] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const base = vec3.add([pose.x, pose.y, pose.z], vec3.add(vec3.scale(basis[0], a * half[0]), vec3.scale(basis[2], b * half[2])));
    const lo = view.project(vec3.sub(base, vec3.scale(basis[1], half[1])));
    const hi = view.project(vec3.add(base, vec3.scale(basis[1], half[1])));
    if (!best || lo.x > best.lo.x) best = { lo, hi };
  }
  const bx = best.lo.x + 5;
  const yTop = Math.min(best.lo.y, best.hi.y) - 2;
  const yBot = Math.max(best.lo.y, best.hi.y) + 2;
  const mid = (yTop + yBot) / 2;
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = inkCss(0.85);
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(bx, yTop);
  g.lineTo(bx + 6, yTop);
  g.lineTo(bx + 6, yBot);
  g.lineTo(bx, yBot);
  g.stroke();
  const lx = clamp(bx + label.x, 40, W - 250);
  let ly = clamp(mid + label.y, 96, H - 90);
  if (label.avoid && Math.abs(lx - 14 - label.avoid.x) < label.avoid.w && Math.abs(ly - 46 - label.avoid.y) < label.avoid.h + 12) {
    ly = label.avoid.y + label.avoid.h + 58;
  }
  g.beginPath();
  g.moveTo(bx + 6, mid);
  g.lineTo(lx - 8, ly - 14);
  g.stroke();
  g.fillStyle = inkCss(0.9);
  g.beginPath();
  g.arc(bx + 6, mid, 2.4, 0, TAU);
  g.fill();
  paperPlate(g, lx - 14, ly - 46, 224, 62, 1);
  textRun(g, lx, ly, [
    swatchMark(30, swatchRgb, 14),
    equalsMark(30, inkCss(0.88)),
    { text: formatKm(valueKm), font: F_LATIN(38, 300), color: inkCss(0.92), gap: 6 },
    { text: 'km', font: F_LATIN(20, 400), color: inkCss(0.6) },
  ]);
  g.restore();
  return { x: lx - 14, y: ly - 46, w: 224, h: 62 };
}

function drawCounter(g, st, alpha) {
  if (alpha <= 0.01) return;
  const x = 58;
  const y = 74;
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = inkCss(0.85);
  g.fillRect(x - 16, y - 24, 2, 96);
  textRun(g, x, y, [
    { text: '距', font: F_SANS(19), color: inkCss(0.66), gap: 3 },
    { text: '北冥', font: F_BRUSH(25), color: inkCss(0.78), gap: 3 },
    { text: '还有', font: F_SANS(19), color: inkCss(0.66) },
  ]);
  textRun(g, x - 3, y + 64, [
    { text: formatKm(st.remainingKm), font: F_LATIN(62, 300), color: inkCss(0.94), gap: 8 },
    { text: 'km', font: F_LATIN(22, 400), color: inkCss(0.6) },
  ]);
  g.restore();
}

function drawSourceLine(g, W, alpha) {
  if (alpha <= 0.01) return;
  g.save();
  g.globalAlpha = alpha;
  const parts = [
    { text: '概念样片', font: F_SANS(15), color: inkCss(0.6), gap: 8 },
    { text: '·', font: F_LATIN(15, 400), color: inkCss(0.6), gap: 8 },
    { text: '远洋', font: F_SANS(15), color: inkCss(0.6), gap: 6 },
    { text: '01…12', font: F_LATIN(15, 500), color: inkCss(0.6) },
  ];
  let w = 0;
  for (const p of parts) {
    g.font = p.font;
    w += g.measureText(p.text).width + (p.gap ?? 0);
  }
  textRun(g, W - 48 - w, 46, parts);
  g.restore();
}

function drawLastReading(g, view, plan, st, tileRgb, accent, W, H) {
  const alpha = st.readingIn;
  if (alpha <= 0.01) return;
  const leg = plan.legs[plan.legs.length - 1];
  const yTop = SLAB_TOP + st.landed[leg.m] * plan.tileH;
  const c = Math.cos(leg.yaw);
  const s = Math.sin(leg.yaw);
  const hx = TILE_W / 2;
  const hz = TILE_D / 2;
  const anchor = view.project([leg.x + hx * c + hz * s, yTop, leg.z - hx * s + hz * c]);
  if (!anchor.visible) return;
  const pw = 330;
  const ph = 168;
  // 读数放在柱顶右上方的空背景里，不压住柱子
  const px = clamp(anchor.x + 70, W * 0.5, W - pw - 36);
  const py = clamp(anchor.y - ph - 24, 96, H - ph - 60);
  const rise = (1 - alpha) * 16;
  g.save();
  g.globalAlpha = alpha;
  g.strokeStyle = inkCss(0.8);
  g.lineWidth = 1.4;
  g.beginPath();
  g.moveTo(anchor.x, anchor.y);
  g.lineTo(px - 18, py + ph + rise);
  g.stroke();
  g.fillStyle = inkCss(0.9);
  g.beginPath();
  g.arc(anchor.x, anchor.y, 3.2, 0, TAU);
  g.fill();
  paperPlate(g, px - 18, py + rise, pw, ph, 1);
  textRun(g, px, py + 34 + rise, [
    swatchMark(22, tileRgb, 10),
    { text: '远洋', font: F_SANS(18), color: inkCss(0.64), gap: 6 },
    { text: '·', font: F_LATIN(18, 400), color: inkCss(0.64), gap: 6 },
    { text: monthLabel(leg.m), font: F_LATIN(19, 500), color: inkCss(0.72) },
  ]);
  textRun(g, px - 4, py + 116 + rise, [
    { text: formatKm(st.lastReadingKm), font: F_LATIN(92, 300), color: accent, gap: 8 },
    { text: 'km', font: F_LATIN(24, 400), color: accent },
  ]);
  if (st.deltaIn > 0.01) {
    g.globalAlpha = alpha * st.deltaIn;
    textRun(g, px, py + 150 + rise, [
      plusMark(22, inkCss(0.62)),
      { text: formatKm(st.lastDeltaKm), font: F_LATIN(22, 400), color: inkCss(0.62), gap: 5 },
      { text: 'km', font: F_LATIN(18, 400), color: inkCss(0.55) },
    ]);
  }
  g.restore();
}

function drawVerdict(g, view, st, accent) {
  if (st.verdictIn <= 0.01) return;
  const x = 60;
  const y = 158 + (1 - st.verdictIn) * 16;
  g.save();
  g.globalAlpha = st.verdictIn;
  const end = textRun(g, x, y, [
    { text: '已回', font: F_SANS(38), color: accent, gap: 6 },
    { text: '北冥', font: F_BRUSH(48), color: accent },
  ]);
  const ruleW = (end - x) * st.verdictRule;
  g.fillStyle = accent;
  g.fillRect(x, y + 16, ruleW, 2.4);
  if (st.puck.landed && st.verdictRule > 0.98) {
    const pc = view.project([KUN_EYE[0], st.puck.y + PUCK_H / 2, KUN_EYE[1]]);
    if (pc.visible) {
      g.strokeStyle = accent;
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(end + 14, y - 12);
      g.lineTo(pc.x, pc.y);
      g.stroke();
      g.beginPath();
      g.arc(pc.x, pc.y, 3.4, 0, TAU);
      g.fillStyle = accent;
      g.fill();
    }
  }
  g.restore();
}

function drawTitle(g, H, alpha) {
  if (alpha <= 0.01) return;
  const x = 60;
  const y = H - 214;
  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = inkCss(0.94);
  g.font = F_BRUSH(104);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillText('北冥', x - 4, y + (1 - alpha) * 12);
  textRun(g, x, y + 58, [
    { text: formatKm(TOTAL_KM), font: F_LATIN(42, 300), color: inkCss(0.86), gap: 8 },
    { text: 'km', font: F_LATIN(19, 400), color: inkCss(0.6) },
  ]);
  g.fillStyle = inkCss(0.4);
  g.fillRect(x, y + 80, 300, 1.2);
  textRun(g, x, y + 112, [
    { text: '远洋', font: F_SANS(16), color: inkCss(0.62), gap: 6 },
    { text: '01…12', font: F_LATIN(16, 500), color: inkCss(0.62), gap: 8 },
    { text: '·', font: F_LATIN(16, 400), color: inkCss(0.62), gap: 8 },
    { text: '概念样片', font: F_SANS(16), color: inkCss(0.62) },
  ]);
  g.restore();
}

/** 整个三维场景：背景、石板、刻线、影子、柱与圆饼。 */
function drawStage(g, gNear, view, plan, st, p, W, H) {
  const light = st.light;
  const tileRgb = parseHexColor(p.tileColor, [173, 196, 182]);
  drawBackdrop(g, W, H);
  const top = drawSlab(g, view, light, W, H);
  if (top.length >= 3) {
    drawInlay(g, view, plan, top);
    drawShadows(g, view, plan, st, light, top);
  }
  const half = [TILE_W / 2, plan.tileH * 0.47, TILE_D / 2];
  const items = [];
  for (const leg of plan.legs) {
    const tiles = [];
    for (let i = leg.first; i < leg.first + leg.n; i++) {
      const tile = plan.tiles[i];
      const pose = tilePose(plan, tile, st.t);
      if (pose) tiles.push({ tile, pose });
    }
    if (!tiles.length) continue;
    const centre = [leg.x, SLAB_TOP + (leg.n * plan.tileH) / 2, leg.z];
    const prev = plan.legs[leg.m - 1];
    const occluder = prev ? { topY: SLAB_TOP + st.landed[prev.m] * plan.tileH, rightX: prev.x + TILE_W / 2 } : null;
    items.push({ kind: 'leg', tiles, occluder, d: vec3.dist(view.eye, centre) });
  }
  if (st.puck.visible) items.push({ kind: 'puck', d: vec3.dist(view.eye, [KUN_EYE[0], st.puck.y, KUN_EYE[1]]) });
  items.sort((a, b) => b.d - a.d);
  const focus = view.dist;
  for (const it of items) {
    const sharp = gNear && it.d < focus * 1.3;
    const ctx = sharp ? gNear : g;
    if (it.kind === 'puck') {
      drawPuck(ctx, view, light, st);
      continue;
    }
    const haze = clamp((it.d - focus) / (focus * 3.2), 0, 0.2);
    const eyeY = view.eye[1];
    it.tiles.sort((a, b) => Math.abs(b.pose.y - eyeY) - Math.abs(a.pose.y - eyeY));
    for (const { tile, pose } of it.tiles) {
      drawTile(ctx, view, light, pose, half, tile.marker ? BRONZE : tileRgb, tile.marker ? METAL : GLAZE, tile.tone, haze, it.occluder);
    }
  }
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let farLayer = null;
  let nearLayer = null;

  const layers = (W, H) => {
    if (typeof globalThis.OffscreenCanvas === 'undefined') return null;
    if (!farLayer || farLayer.width !== W || farLayer.height !== H) {
      farLayer = new globalThis.OffscreenCanvas(W, H);
      nearLayer = new globalThis.OffscreenCanvas(W, H);
    }
    return [farLayer.getContext('2d'), nearLayer.getContext('2d')];
  };

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: true,
      /** 后期：很轻的颗粒（随帧变）、暗角与一点暖调。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return applyPaperGrainVignette(rgba, [w, h], {
          grain: resolved.grain,
          fiber: 0.004,
          vignette: 0.16,
          warmth: 0.012,
          seed: 7151,
          frame: Math.round(frame),
          lockToPaper: false,
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        const plan = planColumns(p.unitKm);
        const view = makeView(st, W, H);
        const accent = rgbCss(parseHexColor(p.accentColor, [204, 74, 28]));
        const tileRgb = parseHexColor(p.tileColor, [173, 196, 182]);

        const pair = st.defocusPx > 0.25 ? layers(W, H) : null;
        if (pair) {
          const [gFar, gNear] = pair;
          gFar.setTransform(1, 0, 0, 1, 0, 0);
          gNear.setTransform(1, 0, 0, 1, 0, 0);
          gFar.clearRect(0, 0, W, H);
          gNear.clearRect(0, 0, W, H);
          drawStage(gFar, gNear, view, plan, st, p, W, H);
          ctx2d.save();
          ctx2d.filter = `blur(${st.defocusPx.toFixed(2)}px)`;
          ctx2d.drawImage(farLayer, 0, 0);
          ctx2d.restore();
          ctx2d.drawImage(nearLayer, 0, 0);
        } else {
          drawStage(ctx2d, null, view, plan, st, p, W, H);
        }

        drawSourceLine(ctx2d, W, st.sourceIn);
        drawCounter(ctx2d, st, st.counterIn);
        const unitBox = drawUnitTag(ctx2d, view, st.light, plan, 0, 7, tileRgb, plan.unitKm, st.unitTagIn, { x: 70, y: -230 }, W, H);
        const markerOffset = { x: 70, y: -230, avoid: unitBox };
        drawUnitTag(ctx2d, view, st.light, plan, 1, 9, BRONZE, plan.unitKm * 10, st.markerTagIn, markerOffset, W, H);
        drawLastReading(ctx2d, view, plan, st, tileRgb, accent, W, H);
        drawVerdict(ctx2d, view, st, accent);
        drawTitle(ctx2d, H, st.titleIn);
      },
    },
    dispose() {
      farLayer = null;
      nearLayer = null;
    },
  };
}

