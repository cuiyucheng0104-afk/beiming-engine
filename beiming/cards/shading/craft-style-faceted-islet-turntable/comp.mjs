// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 lowpoly-island 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/lowpoly-island/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { makeBox, makeCylinder, makeIcosahedron } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CAP_THICK,
  CELL_INSET,
  CELLS,
  GNOMON,
  HOUSE_FLOOR_H,
  HOUSE_W,
  HOUSES,
  NATIVE_FPS,
  PIER,
  PROPS,
  SURFACE_SPRING,
  TAIL_EVENT,
  TAIL_SPRING,
  TITLE_GLYPHS,
  cellByKey,
  cellOffset,
  evaluate,
  lightAt,
  propPose,
  springLead,
  springOffset,
} from './evaluate.mjs';

// 屏上文字白名单：片名两字只用书法子集，钟点只用拉丁数字子集（自测逐字核对）。
export const SCREEN_TEXT = Object.freeze({
  brush: Object.freeze(['北冥']),
  latin: Object.freeze(['0123456789:']),
});

const DEG = Math.PI / 180;
const WATER_CLIP = -0.03;
const FOG_TOP = 0.1;
const FOG_BOTTOM = 0.46;
const SKY_BEND = 0.42;

// 反照率（0–255），一面一色，不贴图
const ALB = {
  sandTop: [240, 224, 180], sandSide: [212, 186, 140], sandLip: [228, 208, 160],
  grassTop: [142, 200, 120], hillTop: [122, 186, 110], grassLip: [106, 164, 92], earth: [192, 148, 106],
  rockTop: [196, 200, 206], rockLip: [176, 180, 188], rockSide: [152, 158, 170],
  walls: [[250, 245, 234], [198, 226, 208], [246, 222, 172], [244, 206, 190]],
  roofs: [[206, 82, 62], [72, 102, 170], [56, 140, 132], [112, 92, 152]],
  pine: [[58, 128, 92], [74, 150, 104]], leaf: [132, 196, 106], trunk: [128, 90, 62],
  stone: [228, 222, 208], stoneDark: [196, 188, 172], bronze: [172, 130, 74], glass: [84, 100, 126], door: [112, 78, 56],
  wood: [166, 122, 84], woodDark: [118, 84, 58], hull: [198, 74, 60], deck: [236, 226, 206], sail: [248, 242, 230],
  kun: [96, 122, 156], kunPale: [176, 196, 216],
};
const GROUND_LOOK = {
  rock: { top: ALB.rockTop, lip: ALB.rockLip, side: ALB.rockSide },
  hill: { top: ALB.hillTop, lip: ALB.grassLip, side: ALB.earth },
  grass: { top: ALB.grassTop, lip: ALB.grassLip, side: ALB.earth },
  sand: { top: ALB.sandTop, lip: ALB.sandLip, side: ALB.sandSide },
};
const WHITE = [255, 255, 255];

const css = (c, a = 1) => (a >= 1
  ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`
  : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a.toFixed(3)})`);
const mixRgb = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 一面一色的光照：半球天光 + 日 + 月；颜色只由法线和钟点决定。 */
export function shadeFacet(albedo, n, light, tone = 1) {
  const hemi = 0.62 + 0.38 * n[1];
  const ds = Math.max(0, dot3(n, light.sun)) * light.sunI;
  const dm = Math.max(0, dot3(n, light.moon)) * light.moonI;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const v = albedo[c] * tone * (light.amb[c] * hemi + light.sunCol[c] * ds + light.moonCol[c] * dm);
    out[c] = v > 255 ? 255 : v;
  }
  return out;
}
/** 卡里用到的全部反照率，自测拿来查「任何时段都不出纯黑」。 */
export const ALL_ALBEDOS = Object.freeze(Object.values(ALB).flatMap((v) => (Array.isArray(v[0]) ? v : [v])));

// —— 正交视图 ——
function orthoView(cam, W, H) {
  const az = cam.azDeg * DEG;
  const el = cam.elDeg * DEG;
  const sa = Math.sin(az);
  const ca = Math.cos(az);
  const se = Math.sin(el);
  const ce = Math.cos(el);
  const k = H / cam.frustumH;
  const cx = W / 2;
  const cy = H * cam.anchorY;
  const [tx, ty, tz] = cam.target;
  const toEye = [sa * ce, se, ca * ce];
  return {
    k,
    se,
    toEye,
    W,
    H,
    px(p) {
      const x = p[0] - tx;
      const y = p[1] - ty;
      const z = p[2] - tz;
      return [cx + (x * ca - z * sa) * k, cy - (-x * sa * se + y * ce - z * ca * se) * k];
    },
    /** 地面上离相机的远近：越大越近，画家算法按它从小到大画。 */
    groundKey: (x, z) => x * sa + z * ca,
  };
}

function newellNormal(poly) {
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const l = Math.hypot(nx, ny, nz);
  return l < 1e-10 ? null : [nx / l, ny / l, nz / l];
}
function centroid(pts) {
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of pts) { x += p[0]; y += p[1]; z += p[2]; }
  return [x / pts.length, y / pts.length, z / pts.length];
}
/** 把多边形裁到 y ≥ yc 的一侧（水面以下的部分不画）。 */
function clipAbove(poly, yc) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ina = a[1] >= yc;
    if (ina) out.push(a);
    if (ina !== (b[1] >= yc)) {
      const u = (yc - a[1]) / (b[1] - a[1]);
      out.push([a[0] + (b[0] - a[0]) * u, yc, a[2] + (b[2] - a[2]) * u]);
    }
  }
  return out;
}
function tracePoly(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}
function fillFacet(g, pts, rgb) {
  tracePoly(g, pts);
  const c = css(rgb);
  g.fillStyle = c;
  g.fill();
  g.strokeStyle = c; // 同色细描边盖住相邻面之间的抗锯齿缝
  g.lineWidth = 0.8;
  g.stroke();
}
function hull2d(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const hi = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop();
    hi.push(q);
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

// —— 单位体块（底面在 y = 0）——
const raised = (m, dy) => ({ verts: m.verts.map((v) => [v[0], v[1] + dy, v[2]]), faces: m.faces });
const BLOCK = raised(makeBox(1, 1, 1), 0.5);
const CONE6 = raised(makeCylinder(0, 0.5, 1, 6, true), 0.5);
const STICK5 = raised(makeCylinder(0.5, 0.5, 1, 5, true), 0.5);
const GEM = raised(makeIcosahedron(0.5, 0), 0.5);
const TAIL_STALK = raised(makeCylinder(0.14, 0.32, 1.9, 5, true), 0.45);
const GABLE = {
  verts: [[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5], [-0.5, 1, 0], [0.5, 1, 0]],
  faces: [[0, 1, 2, 3], [0, 1, 5, 4], [3, 2, 5, 4], [0, 3, 4], [1, 2, 5]],
  ends: new Set([3, 4]),
};
const HULL = {
  verts: [[-0.5, 1, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5], [-0.34, 0, -0.12], [0.34, 0, -0.12], [0.34, 0, 0.12], [-0.34, 0, 0.12]],
  faces: [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
};
function slab(tri, th) {
  const verts = [...tri.map(([x, y]) => [x, y, -th]), ...tri.map(([x, y]) => [x, y, th])];
  return { verts, faces: [[0, 1, 2], [3, 4, 5], [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]] };
}
const FLUKE_R = slab([[0.04, 1.32], [1.42, 2.08], [0.32, 1.92]], 0.05);
const FLUKE_L = slab([[-0.04, 1.32], [-1.42, 2.08], [-0.32, 1.92]], 0.05);
const SAIL = slab([[0.02, 0.24], [0.02, 0.92], [0.4, 0.26]], 0.008);

/** 缩放 → 绕局部 z 摆 → 绕 y 转 → 平移；轴心在底面中心。 */
function place(mesh, x, y, z, yaw = 0, sx = 1, sy = 1, sz = 1, roll = 0) {
  const cy = Math.cos(yaw);
  const syw = Math.sin(yaw);
  const cr = Math.cos(roll);
  const sr = Math.sin(roll);
  return mesh.verts.map(([vx, vy, vz]) => {
    const px = vx * sx;
    const py = vy * sy;
    const pz = vz * sz;
    const rx = px * cr - py * sr;
    const ry = px * sr + py * cr;
    return [x + rx * cy + pz * syw, y + ry, z - rx * syw + pz * cy];
  });
}
const rotY = (v, yaw) => [v[0] * Math.cos(yaw) + v[2] * Math.sin(yaw), v[1], -v[0] * Math.sin(yaw) + v[2] * Math.cos(yaw)];

/** 画一个凸体：只画朝相机的面，凸体的可见面互不遮挡，所以不用排序。 */
function drawSolid(g, view, part, light, clipY = null) {
  const c = centroid(part.verts);
  for (let fi = 0; fi < part.faces.length; fi++) {
    const poly = part.faces[fi].map((i) => part.verts[i]);
    let n = newellNormal(poly);
    if (!n) continue;
    const fc = centroid(poly);
    if ((fc[0] - c[0]) * n[0] + (fc[1] - c[1]) * n[1] + (fc[2] - c[2]) * n[2] < 0) n = [-n[0], -n[1], -n[2]];
    if (dot3(n, view.toEye) <= 1e-4) continue;
    const kept = clipY === null ? poly : clipAbove(poly, clipY);
    if (kept.length < 3) continue;
    const rgb = part.emit?.(fi) ?? shadeFacet(part.albedo(fi), n, light, part.tone ?? 1);
    fillFacet(g, kept.map(view.px), rgb);
    part.after?.(g, fi, n);
  }
}

// —— 海 ——
const SEA_CELL = 0.8;
export function waveHeight(x, z, t) {
  return 0.07 * Math.sin(0.83 * x + 1.1 * t + 0.4)
    + 0.055 * Math.sin(0.69 * z - 0.9 * t + 2.1)
    + 0.04 * Math.sin(1.37 * (x - 0.6 * z) + 1.7 * t)
    + 0.025 * Math.sin(2.1 * z + 1.6 * x - 2.3 * t + 0.9);
}

function skyRgb(light, y, H) {
  return mixRgb(light.zenith, light.horizon, smoothstep(0, H * SKY_BEND, y));
}

function drawSky(g, light, W, H, t) {
  const grad = g.createLinearGradient(0, 0, 0, H);
  for (const u of [0, 0.12, 0.24, 0.34, SKY_BEND, 1]) grad.addColorStop(u, css(skyRgb(light, u * H, H)));
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
}

function drawStars(g, light, W, H, t) {
  if (light.night < 0.02) return;
  for (let i = 0; i < 160; i++) {
    const y = hash1d(i, 'star-y') ** 1.5 * H * 0.4;
    const x = hash1d(i, 'star-x') * W;
    const tw = 0.55 + 0.45 * Math.sin(t * (1.3 + 3 * hash1d(i, 'tw')) + hash1d(i, 'ph') * TAU);
    const a = light.night * tw * (1 - y / (H * 0.42)) * (0.35 + 0.65 * hash1d(i, 'mag'));
    if (a < 0.02) continue;
    const s = 0.7 + 1.3 * hash1d(i, 'size');
    g.fillStyle = css([255, 250, 236], a);
    g.fillRect(x - s / 2, y - s / 2, s, s);
  }
}

/** 已出水的地块给周围的海染上浅滩色（随地块升起而扩开）。 */
function shoalAt(x, z, risen) {
  let best = 0;
  for (const r of risen) {
    const d = Math.hypot(x - r.x, z - r.z);
    if (d > 2.6) continue;
    const v = r.amount * (1 - smoothstep(0.8, 2.5, d));
    if (v > best) best = v;
  }
  return best;
}

function drawSea(g, view, st, risen) {
  const { W, H } = view;
  const L = st.light;
  const t = st.t;
  const span = Math.hypot((st.cam.frustumH * W) / H / 2, st.cam.frustumH / (2 * view.se)) + 1.6;
  const i0 = Math.floor(-span / SEA_CELL) - 1;
  const n = Math.ceil((2 * span) / SEA_CELL) + 3;
  const count = n * n;
  const wx = new Float64Array(count);
  const wy = new Float64Array(count);
  const wz = new Float64Array(count);
  const sx = new Float64Array(count);
  const sy = new Float64Array(count);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const gi = i0 + i;
      const gj = i0 + j;
      const id = j * n + i;
      const x = (gi + (hash2d(gi, gj, 11) - 0.5) * 0.38) * SEA_CELL;
      const z = (gj + (hash2d(gi, gj, 23) - 0.5) * 0.38) * SEA_CELL;
      const y = waveHeight(x, z, t);
      wx[id] = x;
      wy[id] = y;
      wz[id] = z;
      const p = view.px([x, y, z]);
      sx[id] = p[0];
      sy[id] = p[1];
    }
  }
  const half = [L.sun[0] + view.toEye[0], L.sun[1] + view.toEye[1], L.sun[2] + view.toEye[2]];
  const hl = Math.hypot(...half);
  const hv = half.map((v) => v / hl);
  const yCut = H * FOG_TOP;
  const tri = (a, b, c) => {
    const minY = Math.min(sy[a], sy[b], sy[c]);
    const maxY = Math.max(sy[a], sy[b], sy[c]);
    if (maxY < yCut || minY > H + 2) return;
    const minX = Math.min(sx[a], sx[b], sx[c]);
    const maxX = Math.max(sx[a], sx[b], sx[c]);
    if (maxX < -2 || minX > W + 2) return;
    const ux = wx[b] - wx[a];
    const uy = wy[b] - wy[a];
    const uz = wz[b] - wz[a];
    const vx = wx[c] - wx[a];
    const vy = wy[c] - wy[a];
    const vz = wz[c] - wz[a];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) * (ny < 0 ? -1 : 1);
    nx /= l; ny /= l; nz /= l;
    const cx = (wx[a] + wx[b] + wx[c]) / 3;
    const cz = (wz[a] + wz[b] + wz[c]) / 3;
    const base = mixRgb(L.deep, L.shoal, 0.92 * shoalAt(cx, cz, risen));
    const sun = Math.max(0, nx * L.sun[0] + ny * L.sun[1] + nz * L.sun[2]) * L.sunI;
    const moon = Math.max(0, nx * L.moon[0] + ny * L.moon[1] + nz * L.moon[2]) * L.moonI;
    const spec = Math.max(0, nx * hv[0] + ny * hv[1] + nz * hv[2]) ** 70 * (L.sunI * 1.1 + L.moonI * 0.5);
    const hemi = 0.72 + 0.28 * ny;
    const rgb = [0, 0, 0];
    for (let ch = 0; ch < 3; ch++) {
      rgb[ch] = Math.min(255, base[ch] * (L.amb[ch] * 1.3 * hemi + L.sunCol[ch] * sun * 0.62 + L.moonCol[ch] * moon * 0.5) + 255 * spec * 0.55);
    }
    fillFacet(g, [[sx[a], sy[a]], [sx[b], sy[b]], [sx[c], sy[c]]], rgb);
  };
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = a + n;
      if (((i0 + i + i0 + j) & 1) === 0) { tri(a, b, c); tri(a, c, d); } else { tri(a, b, d); tri(b, c, d); }
    }
  }
  // 远处融进同一条天色渐变：没有地平线
  const fog = g.createLinearGradient(0, 0, 0, H * FOG_BOTTOM);
  const stops = [[0, 1], [FOG_TOP / FOG_BOTTOM, 1], [0.5, 0.82], [0.72, 0.42], [0.88, 0.14], [1, 0]];
  for (const [u, a] of stops) fog.addColorStop(u, css(skyRgb(L, u * H * FOG_BOTTOM, H), a));
  g.fillStyle = fog;
  g.fillRect(0, 0, W, H * FOG_BOTTOM);
  // 近处的海压暗一点，夜里更明显
  const near = g.createLinearGradient(0, H * 0.6, 0, H);
  near.addColorStop(0, css([18, 24, 60], 0));
  near.addColorStop(1, css([18, 24, 60], 0.1 + 0.3 * L.night));
  g.fillStyle = near;
  g.fillRect(0, H * 0.6, W, H * 0.4);
}

// —— 地块 ——
const HEX_DIRS = Array.from({ length: 6 }, (_, i) => [Math.cos((30 + 60 * i) * DEG), Math.sin((30 + 60 * i) * DEG)]);
const SIDE_N = Array.from({ length: 6 }, (_, i) => [Math.cos((60 + 60 * i) * DEG), 0, Math.sin((60 + 60 * i) * DEG)]);
const hexRing = (x, z, r, y) => HEX_DIRS.map(([c, s]) => [x + c * r, y, z + s * r]);

function drawCellBody(g, view, cell, top, light, jitter) {
  const look = GROUND_LOOK[cell.ground];
  const tone = 1 + cell.tone * jitter;
  const r = 1 - CELL_INSET;
  const capY = Math.max(WATER_CLIP, top - CAP_THICK);
  const lowRing = hexRing(cell.x, cell.z, r, WATER_CLIP);
  const capRing = hexRing(cell.x, cell.z, r, capY);
  const topRing = hexRing(cell.x, cell.z, r, top);
  for (let i = 0; i < 6; i++) {
    const n = SIDE_N[i];
    if (dot3(n, view.toEye) <= 1e-4) continue;
    const j = (i + 1) % 6;
    if (capY > WATER_CLIP + 1e-4) {
      const pts = [lowRing[i], lowRing[j], capRing[j], capRing[i]].map(view.px);
      const lit = shadeFacet(look.side, n, light, tone);
      const a = view.px([(lowRing[i][0] + lowRing[j][0]) / 2, WATER_CLIP, (lowRing[i][2] + lowRing[j][2]) / 2]);
      const b = view.px([(capRing[i][0] + capRing[j][0]) / 2, capY, (capRing[i][2] + capRing[j][2]) / 2]);
      const grad = g.createLinearGradient(a[0], a[1], b[0], b[1]);
      grad.addColorStop(0, css(mixRgb(lit, [20, 26, 60], 0.32)));
      grad.addColorStop(Math.min(0.9, 0.35 / Math.max(0.35, capY - WATER_CLIP)), css(lit));
      grad.addColorStop(1, css(lit));
      tracePoly(g, pts);
      g.fillStyle = grad;
      g.fill();
      g.strokeStyle = css(lit);
      g.lineWidth = 0.8;
      g.stroke();
    }
    fillFacet(g, [capRing[i], capRing[j], topRing[j], topRing[i]].map(view.px), shadeFacet(look.lip, n, light, tone));
  }
  const topPts = topRing.map(view.px);
  fillFacet(g, topPts, shadeFacet(look.top, [0, 1, 0], light, tone));
  return topPts;
}

// —— 道具 ——
const ITEMS_BY_CELL = (() => {
  const m = new Map();
  const add = (key, item) => {
    if (!m.has(key)) m.set(key, []);
    m.get(key).push(item);
  };
  add('0,0', { type: 'gnomon', x: 0, z: 0 });
  for (const [hid, h] of Object.entries(HOUSES)) {
    const c = cellByKey(h.cell);
    add(h.cell, { type: 'house', hid, x: c.x + h.off[0], z: c.z + h.off[1] });
  }
  for (const p of PROPS) {
    if (p.kind === 'pine' || p.kind === 'roundTree') {
      const c = cellByKey(p.cell);
      add(p.cell, { type: 'tree', prop: p, x: c.x + p.off[0], z: c.z + p.off[1] });
    }
  }
  return m;
})();
const propById = new Map(PROPS.map((p) => [p.id, p]));

function windowQuads(x, y, z, yaw, w, h, ground) {
  const quads = [];
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
  for (let s = 0; s < 4; s++) {
    const nl = sides[s];
    const tl = [-nl[2], 0, nl[0]];
    const slots = ground && s === 2 ? [[-0.17, 'door'], [0.2, 'win']] : [[-0.19, 'win'], [0.19, 'win']];
    for (const [off, kind] of slots) {
      const hw = kind === 'door' ? 0.075 : 0.068;
      const cyl = kind === 'door' ? 0.15 : h * 0.56;
      const hh = kind === 'door' ? 0.15 : 0.09;
      const corner = (a, b) => {
        const local = [nl[0] * (w / 2 + 0.006) + tl[0] * (off * w / HOUSE_W + a * hw), cyl + b * hh, nl[2] * (w / 2 + 0.006) + tl[2] * (off * w / HOUSE_W + a * hw)];
        const r = rotY(local, yaw);
        return [x + r[0], y + r[1], z + r[2]];
      };
      quads.push({ n: rotY(nl, yaw), kind, pts: [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)] });
    }
  }
  return quads;
}

function houseParts(item, tileTop, ctx) {
  const h = HOUSES[item.hid];
  const wall = ALB.walls[h.wall];
  const roofRgb = ALB.roofs[h.roof];
  const parts = [];
  let base = tileTop;
  let floorsDone = 0;
  for (let level = 0; level < h.floors; level++) {
    const pose = propPose(propById.get(`house-${item.hid}-${level}`), ctx.t);
    if (!pose) return parts;
    const y = base + pose.lift;
    const w = HOUSE_W * pose.sxz;
    const fh = HOUSE_FLOOR_H * pose.sy;
    const verts = place(BLOCK, item.x, y, item.z, h.yaw, w, fh, w);
    const quads = windowQuads(item.x, y, item.z, h.yaw, w, fh, level === 0);
    parts.push({
      verts,
      faces: BLOCK.faces,
      albedo: () => wall,
      after: (g, _fi, n) => {
        for (const q of quads) {
          if (Math.abs(dot3(q.n, n) - 1) > 1e-3) continue;
          const pts = q.pts.map(ctx.view.px);
          let rgb;
          if (q.kind === 'door') rgb = shadeFacet(ALB.door, q.n, ctx.light);
          else {
            const glow = ctx.lit[item.hid] ?? 0;
            rgb = mixRgb(shadeFacet(ALB.glass, q.n, ctx.light), ctx.lamp, glow);
            if (glow > 0.01) ctx.glows.push({ p: centroid2(pts), r: 0.34, a: glow });
          }
          fillFacet(g, pts, rgb);
        }
      },
    });
    if (level === 0 && (ctx.lit[item.hid] ?? 0) > 0.01) {
      ctx.glows.push({ p: ctx.view.px([item.x, y + 0.2, item.z]), r: 1.5, a: 0.38 * ctx.lit[item.hid], soft: true });
    }
    base = y + fh;
    floorsDone++;
  }
  if (floorsDone === h.floors) {
    const pose = propPose(propById.get(`house-${item.hid}-roof`), ctx.t);
    if (pose) {
      const verts = place(GABLE, item.x, base + pose.lift, item.z, h.yaw, (HOUSE_W + 0.12) * pose.sxz, 0.42 * pose.sy, (HOUSE_W + 0.16) * pose.sxz);
      parts.push({ verts, faces: GABLE.faces, albedo: (fi) => (GABLE.ends.has(fi) ? wall : roofRgb) });
    }
  }
  return parts;
}
const centroid2 = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];

function treeParts(item, tileTop, ctx) {
  const p = item.prop;
  const pose = propPose(p, ctx.t);
  if (!pose || pose.sy <= 0.01) return [];
  const s = p.size * pose.sy;
  const { x, z } = item;
  const seed = hash1d(p.slot, 'tree');
  if (p.kind === 'pine') {
    const pine = (px, pz, k) => [
      { verts: place(STICK5, px, tileTop, pz, 0, 0.1 * k, 0.26 * k, 0.1 * k), faces: STICK5.faces, albedo: () => ALB.trunk },
      { verts: place(CONE6, px, tileTop + 0.18 * k, pz, seed * 2, 0.64 * k, 0.6 * k, 0.64 * k), faces: CONE6.faces, albedo: () => ALB.pine[0] },
      { verts: place(CONE6, px, tileTop + 0.5 * k, pz, seed * 2 + 0.5, 0.46 * k, 0.5 * k, 0.46 * k), faces: CONE6.faces, albedo: () => ALB.pine[1] },
    ];
    // 一件「树丛」里可以带一棵小的，跟着同一拍一起弹出
    if (!p.twin) return pine(x, z, s);
    const tw = [x + p.twin[0], z + p.twin[1]];
    const twinParts = pine(tw[0], tw[1], s * 0.72);
    return ctx.view.groundKey(tw[0], tw[1]) < ctx.view.groundKey(x, z) ? [...twinParts, ...pine(x, z, s)] : [...pine(x, z, s), ...twinParts];
  }
  return [
    { verts: place(STICK5, x, tileTop, z, 0, 0.1 * s, 0.3 * s, 0.1 * s), faces: STICK5.faces, albedo: () => ALB.trunk },
    { verts: place(GEM, x, tileTop + 0.22 * s, z, seed * 6, 0.68 * s, 0.68 * s, 0.68 * s), faces: GEM.faces, albedo: () => ALB.leaf },
  ];
}

function gnomonParts(tileTop, ctx) {
  const parts = [];
  const g = GNOMON;
  const base = propPose(propById.get('gnomon-base'), ctx.t);
  if (!base) return parts;
  parts.push({ verts: place(BLOCK, 0, tileTop + base.lift, 0, 0, g.baseW * base.sxz, g.baseH * base.sy, g.baseW * base.sxz), faces: BLOCK.faces, albedo: () => ALB.stone });
  const deck = tileTop + g.baseH;
  const ruler = propPose(propById.get('gnomon-ruler'), ctx.t);
  if (ruler) {
    const len = g.rulerSouth - g.rulerNorth;
    const zc = (g.rulerSouth + g.rulerNorth) / 2;
    const y = deck + ruler.lift;
    parts.push({
      verts: place(BLOCK, 0, y, zc, 0, g.rulerW * ruler.sxz, g.rulerH * ruler.sy, len * ruler.sxz),
      faces: BLOCK.faces,
      albedo: () => ALB.stoneDark,
      after: (cg, _fi, n) => {
        if (n[1] < 0.9) return;
        // 圭面刻度：一格一条
        const top = y + g.rulerH * ruler.sy + 0.002;
        cg.strokeStyle = css(shadeFacet([96, 84, 70], n, ctx.light));
        cg.lineWidth = Math.max(0.8, ctx.view.k * 0.012);
        cg.beginPath();
        for (let zz = g.rulerSouth - 0.12; zz > g.rulerNorth + 0.04; zz -= 0.1) {
          const a = ctx.view.px([-g.rulerW * 0.32, top, zz]);
          const b = ctx.view.px([g.rulerW * 0.32, top, zz]);
          cg.moveTo(a[0], a[1]);
          cg.lineTo(b[0], b[1]);
        }
        cg.stroke();
      },
    });
  }
  const post = propPose(propById.get('gnomon-post'), ctx.t);
  if (post && post.sy > 0.01) {
    parts.push({ verts: place(BLOCK, 0, deck, g.rulerSouth, 0, g.postW, g.postH * post.sy, g.postW), faces: BLOCK.faces, albedo: () => ALB.bronze });
  }
  return parts;
}

/** 道具影子：按光的方向把顶点压到地块顶面上，取凸包，裁进顶面。 */
function drawShadows(g, view, topPts, tileTop, partsList, light) {
  const useSun = light.sunI >= light.moonI;
  const dir = useSun ? light.sun : light.moon;
  const alpha = useSun ? 0.34 * clamp(light.sunI / 0.35, 0, 1) : 0.2 * clamp(light.moonI / 0.3, 0, 1);
  if (alpha < 0.01 || dir[1] < 0.06) return;
  g.save();
  tracePoly(g, topPts);
  g.clip();
  g.fillStyle = css([28, 34, 72], alpha);
  // 每个凸体各取一个凸包，合成一条路径一次填满（非零环绕），重叠处不会叠暗
  g.beginPath();
  for (const parts of partsList) {
    for (const part of parts) {
      const pts = part.verts.map((v) => {
        const h = Math.max(0, v[1] - tileTop);
        return view.px([v[0] - (dir[0] / dir[1]) * h, tileTop, v[2] - (dir[2] / dir[1]) * h]);
      });
      const hull = hull2d(pts);
      if (hull.length < 3) continue;
      g.moveTo(hull[0][0], hull[0][1]);
      for (let i = 1; i < hull.length; i++) g.lineTo(hull[i][0], hull[i][1]);
      g.closePath();
    }
  }
  g.fill();
  g.restore();
}

function contactShade(g, view, x, y, z, radius, alpha) {
  const c = view.px([x, y, z]);
  const r = radius * view.k;
  g.save();
  g.translate(c[0], c[1]);
  g.scale(1, view.se);
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, r);
  grad.addColorStop(0, css([24, 30, 64], alpha));
  grad.addColorStop(1, css([24, 30, 64], 0));
  g.fillStyle = grad;
  g.fillRect(-r, -r, 2 * r, 2 * r);
  g.restore();
}

function drawCellAndItems(g, cell, top, ctx) {
  const topPts = drawCellBody(g, ctx.view, cell, top, ctx.light, ctx.jitter);
  const items = (ITEMS_BY_CELL.get(cell.key) ?? []).slice().sort((a, b) => ctx.view.groundKey(a.x, a.z) - ctx.view.groundKey(b.x, b.z));
  const built = items.map((it) => {
    if (it.type === 'house') return houseParts(it, top, ctx);
    if (it.type === 'tree') return treeParts(it, top, ctx);
    return gnomonParts(top, ctx);
  });
  g.save();
  tracePoly(g, topPts);
  g.clip();
  for (let i = 0; i < items.length; i++) {
    if (built[i].length) contactShade(g, ctx.view, items[i].x, top, items[i].z, items[i].type === 'gnomon' ? 0.9 : 0.55, 0.24);
  }
  g.restore();
  drawShadows(g, ctx.view, topPts, top, built, ctx.light);
  for (const parts of built) for (const part of parts) drawSolid(g, ctx.view, part, ctx.light);
}

// —— 码头、灯、船、鲲尾 ——
const PIER_YAW = Math.atan2(-PIER.dir[1], PIER.dir[0]);
const pierPoint = (along, side = 0) => [
  PIER.origin[0] + PIER.dir[0] * along - PIER.dir[1] * side,
  PIER.origin[1] + PIER.dir[1] * along + PIER.dir[0] * side,
];

function plankParts(prop, ctx) {
  const pose = propPose(prop, ctx.t);
  if (!pose) return null;
  const along = PIER.firstAt + PIER.plank * prop.index;
  const [x, z] = pierPoint(along);
  const y = PIER.deckY + pose.lift;
  const parts = [{ verts: place(BLOCK, x, y - 0.06 * pose.sy, z, PIER_YAW, (PIER.plank - 0.03) * pose.sxz, 0.06 * pose.sy, 0.52 * pose.sxz), faces: BLOCK.faces, albedo: () => ALB.wood, tone: 0.96 + 0.08 * hash1d(prop.index, 'plank') }];
  for (const side of [-0.22, 0.22]) {
    const [px, pz] = pierPoint(along + PIER.plank * 0.4, side);
    parts.unshift({ verts: place(BLOCK, px, y - 0.06 - 0.7, pz, PIER_YAW, 0.07, 0.7, 0.07), faces: BLOCK.faces, albedo: () => ALB.woodDark });
  }
  return { key: ctx.view.groundKey(x, z), parts };
}

function lampParts(ctx) {
  const pose = propPose(propById.get('pier-lamp'), ctx.t);
  if (!pose || pose.sy <= 0.01) return null;
  const [x, z] = pierPoint(PIER.firstAt + PIER.plank * 2.3, 0.2);
  const s = pose.sy;
  const y0 = PIER.deckY;
  const glow = ctx.lit.lamp ?? 0;
  const lanternY = y0 + 0.72 * s;
  const lantern = {
    verts: place(BLOCK, x, lanternY, z, PIER_YAW, 0.13 * s, 0.15 * s, 0.13 * s),
    faces: BLOCK.faces,
    albedo: () => ALB.glass,
    emit: glow > 0.01 ? () => mixRgb(shadeFacet(ALB.glass, [0, 1, 0], ctx.light), ctx.lamp, glow) : null,
  };
  if (glow > 0.01) {
    const c = ctx.view.px([x, lanternY + 0.075 * s, z]);
    ctx.glows.push({ p: c, r: 1.0, a: glow, reflect: ctx.view.px([x, 0, z]) });
  }
  return {
    key: ctx.view.groundKey(x, z),
    parts: [
      { verts: place(BLOCK, x, y0, z, PIER_YAW, 0.05 * s, 0.72 * s, 0.05 * s), faces: BLOCK.faces, albedo: () => ALB.woodDark },
      lantern,
      { verts: place(CONE6, x, lanternY + 0.15 * s, z, 0, 0.22 * s, 0.12 * s, 0.22 * s), faces: CONE6.faces, albedo: () => ALB.roofs[0] },
    ],
  };
}

function boatParts(ctx) {
  const prop = propById.get('boat');
  const pose = propPose(prop, ctx.t);
  if (!pose) return null;
  const [x, z] = pierPoint(PIER.firstAt + PIER.plank * 1.3, -0.62);
  const bob = waveHeight(x, z, ctx.t) * 0.9;
  const roll = 0.07 * Math.sin(1.4 * ctx.t + 0.6);
  const y = -0.12 + bob + pose.lift;
  const along = [Math.cos(PIER_YAW), Math.sin(PIER_YAW)];
  const mastX = x + along[0] * 0.08;
  const mastZ = z - along[1] * 0.08;
  return {
    key: ctx.view.groundKey(x, z),
    clip: WATER_CLIP + bob,
    parts: [
      { verts: place(HULL, x, y, z, PIER_YAW, 0.95 * pose.sxz, 0.34 * pose.sy, 0.4 * pose.sxz, roll), faces: HULL.faces, albedo: (fi) => (fi === 0 ? ALB.deck : ALB.hull) },
      { verts: place(BLOCK, mastX, y + 0.3, mastZ, PIER_YAW, 0.035, 0.9 * pose.sy, 0.035, roll), faces: BLOCK.faces, albedo: () => ALB.woodDark },
      { verts: place(SAIL, mastX, y + 0.3, mastZ, PIER_YAW, 1, pose.sy, 1, roll), faces: SAIL.faces, albedo: () => ALB.sail },
    ],
  };
}

function tailParts(ctx) {
  const tail = ctx.st.tail;
  if (!tail.visible) return null;
  const [x, , z] = tail.pos;
  const y = tail.rise;
  return {
    key: ctx.view.groundKey(x, z),
    clip: WATER_CLIP,
    parts: [
      { verts: place(TAIL_STALK, x, y, z, tail.yaw, 1, 1, 1, tail.sway), faces: TAIL_STALK.faces, albedo: () => ALB.kun },
      { verts: place(FLUKE_L, x, y, z, tail.yaw, 1, 1, 1, tail.sway), faces: FLUKE_L.faces, albedo: (fi) => (fi < 2 ? ALB.kun : ALB.kunPale) },
      { verts: place(FLUKE_R, x, y, z, tail.yaw, 1, 1, 1, tail.sway), faces: FLUKE_R.faces, albedo: (fi) => (fi < 2 ? ALB.kun : ALB.kunPale) },
    ],
  };
}

// —— 水花：破水那一刻一圈扩散的环 + 一把棱形水珠 ——
function crossingTime(depth, top, spring) {
  let lo = 0;
  let hi = springLead(spring);
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (springOffset(mid, depth, spring) + top > 0) hi = mid; else lo = mid;
  }
  return hi;
}
const SPLASHES = (() => {
  const out = CELLS.map((c, i) => ({ id: i, x: c.x, z: c.z, t0: c.start + crossingTime(c.depth, c.h, SURFACE_SPRING), r0: 0.9, r1: 1.75, sides: 6, drops: 10, size: 1 }));
  const boat = PROPS.find((p) => p.kind === 'boat');
  const [bx, bz] = pierPoint(PIER.firstAt + PIER.plank * 1.3, -0.62);
  out.push({ id: 90, x: bx, z: bz, t0: boat.te, r0: 0.35, r1: 1.0, sides: 10, drops: 8, size: 0.7 });
  return out;
})();
const TAIL_BREAK = TAIL_EVENT.te - springLead(TAIL_SPRING) + crossingTime(TAIL_EVENT.depth, 2.08, TAIL_SPRING);

function splashList(st) {
  const list = SPLASHES.filter((s) => st.t >= s.t0 && st.t < s.t0 + 0.9);
  if (st.tail.visible && st.t >= TAIL_BREAK && st.t < TAIL_BREAK + 1.3) {
    list.push({ id: 99, x: st.tail.pos[0], z: st.tail.pos[2], t0: TAIL_BREAK, r0: 0.5, r1: 2.6, sides: 12, drops: 18, size: 1.5 });
  }
  return list;
}

function drawSplashRings(g, view, st, foam) {
  for (const s of splashList(st)) {
    const u = (st.t - s.t0) / (0.7 * s.size);
    if (u > 1) continue;
    const r = lerp(s.r0, s.r1, 1 - (1 - u) ** 2);
    const ring = [];
    for (let i = 0; i < s.sides; i++) {
      const a = ((s.sides === 6 ? 30 : 0) + (360 / s.sides) * i) * DEG;
      ring.push(view.px([s.x + Math.cos(a) * r, 0.02, s.z + Math.sin(a) * r]));
    }
    tracePoly(g, ring);
    g.strokeStyle = css(foam, 0.7 * (1 - u));
    g.lineWidth = Math.max(1, view.k * 0.07 * (1 - u * 0.6));
    g.stroke();
  }
}

function drawDroplets(g, view, st, foam) {
  for (const s of splashList(st)) {
    const age = st.t - s.t0;
    for (let i = 0; i < s.drops; i++) {
      const h = (n) => hash1d(s.id * 97 + i * 13 + n, 'drop');
      const ang = h(1) * TAU;
      const vh = (0.9 + 1.1 * h(2)) * s.size;
      const vv = (2.4 + 1.6 * h(3)) * Math.sqrt(s.size);
      const delay = h(4) * 0.06;
      const a = age - delay;
      if (a <= 0) continue;
      const y = vv * a - 4.9 * a * a;
      if (y < 0) continue;
      const rr = s.r0 * 0.9 + vh * a;
      const p = view.px([s.x + Math.cos(ang) * rr, y, s.z + Math.sin(ang) * rr]);
      const sz = Math.max(1.2, view.k * 0.045 * (0.7 + 0.6 * h(5)));
      g.fillStyle = css(foam, 0.9);
      g.beginPath();
      g.moveTo(p[0], p[1] - sz);
      g.lineTo(p[0] + sz * 0.7, p[1]);
      g.lineTo(p[0], p[1] + sz);
      g.lineTo(p[0] - sz * 0.7, p[1]);
      g.closePath();
      g.fill();
    }
  }
}

/** 鲲尾出水后从两片尾鳍尖往下滴水。 */
function drawTailDrips(g, view, st, foam) {
  const tail = st.tail;
  if (!tail.visible || st.t < TAIL_BREAK + 0.25) return;
  for (const side of [-1, 1]) {
    const tip = place({ verts: [[side * 1.36, 2.02, 0]] }, tail.pos[0], tail.rise, tail.pos[2], tail.yaw, 1, 1, 1, tail.sway)[0];
    for (let k = 0; k < 4; k++) {
      const period = 0.5 + 0.2 * hash1d(k + (side > 0 ? 10 : 0), 'drip');
      const a = (st.t - TAIL_BREAK - 0.25 + hash1d(k, side > 0 ? 'dr' : 'dl') * period) % period;
      const y = tip[1] - 4.9 * a * a;
      if (y <= 0) continue;
      const p = view.px([tip[0] + side * 0.05 * k, y, tip[2]]);
      const sz = Math.max(1.2, view.k * 0.035);
      g.fillStyle = css(foam, 0.85);
      g.beginPath();
      g.moveTo(p[0], p[1] - sz * 1.3);
      g.lineTo(p[0] + sz * 0.6, p[1]);
      g.lineTo(p[0], p[1] + sz);
      g.lineTo(p[0] - sz * 0.6, p[1]);
      g.closePath();
      g.fill();
    }
  }
}

function drawShoreline(g, view, risen, light) {
  const foam = mixRgb(WHITE, light.shoal, 0.25);
  for (const r of risen) {
    // 浅滩光晕：同一片海里地块周围亮一圈
    const c = view.px([r.x, 0, r.z]);
    const rad = 2.1 * view.k;
    g.save();
    g.translate(c[0], c[1]);
    g.scale(1, view.se);
    const grad = g.createRadialGradient(0, 0, rad * 0.3, 0, 0, rad);
    grad.addColorStop(0, css(light.shoal, 0.22 * r.amount));
    grad.addColorStop(1, css(light.shoal, 0));
    g.fillStyle = grad;
    g.fillRect(-rad, -rad, 2 * rad, 2 * rad);
    g.restore();
  }
  for (const r of risen) {
    const ring = hexRing(r.x, r.z, 1.07, 0.02).map(view.px);
    tracePoly(g, ring);
    g.strokeStyle = css(foam, 0.38 * r.amount);
    g.lineWidth = Math.max(1, view.k * 0.06);
    g.stroke();
  }
}

function drawGulls(g, view, st) {
  if (st.gulls < 0.01) return;
  const t = st.t;
  for (let i = 0; i < 3; i++) {
    const ang = 0.5 * t + (i * TAU) / 3 + 0.4;
    const rad = 3.4 + 0.5 * Math.sin(i * 1.7);
    const p = [Math.cos(ang) * rad, 3.1 + 0.25 * Math.sin(1.3 * t + i), Math.sin(ang) * rad];
    const c = view.px(p);
    const f = view.px([p[0] - Math.sin(ang) * 0.3, p[1], p[2] + Math.cos(ang) * 0.3]);
    let dx = f[0] - c[0];
    let dy = f[1] - c[1];
    const l = Math.hypot(dx, dy) || 1;
    dx /= l; dy /= l;
    const span = view.k * 0.24;
    const flap = Math.sin(11 * t + i * 2.1) * span * 0.45;
    const nose = [c[0] + dx * span * 0.25, c[1] + dy * span * 0.25];
    const tailP = [c[0] - dx * span * 0.2, c[1] - dy * span * 0.2];
    g.fillStyle = css([250, 250, 246], 0.92 * st.gulls);
    for (const sgn of [-1, 1]) {
      g.beginPath();
      g.moveTo(nose[0], nose[1]);
      g.lineTo(c[0] - dy * span * sgn, c[1] + dx * span * sgn - flap);
      g.lineTo(tailP[0], tailP[1]);
      g.closePath();
      g.fill();
    }
  }
}

function drawGlows(g, view, st, glows, lamp) {
  if (!glows.length) return;
  const strength = 0.35 + 0.65 * st.light.night;
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (const gl of glows) {
    const r = gl.r * view.k;
    const grad = g.createRadialGradient(gl.p[0], gl.p[1], 0, gl.p[0], gl.p[1], r);
    if (gl.soft) {
      // 屋前地面被窗光照暖的一片
      grad.addColorStop(0, css(lamp, 0.3 * gl.a * strength));
      grad.addColorStop(1, css(lamp, 0));
    } else {
      grad.addColorStop(0, css(lamp, 0.55 * gl.a * strength));
      grad.addColorStop(0.35, css(lamp, 0.16 * gl.a * strength));
      grad.addColorStop(1, css(lamp, 0));
    }
    g.fillStyle = grad;
    g.fillRect(gl.p[0] - r, gl.p[1] - r, 2 * r, 2 * r);
    if (gl.reflect) {
      // 灯在水里的倒影：竖着拉长的一条
      const q = gl.reflect;
      g.save();
      g.translate(q[0], q[1] + view.k * 0.35);
      g.scale(0.32, 1.6);
      const rr = view.k * 0.6;
      const rg = g.createRadialGradient(0, 0, 0, 0, 0, rr);
      rg.addColorStop(0, css(lamp, 0.42 * gl.a * strength));
      rg.addColorStop(1, css(lamp, 0));
      g.fillStyle = rg;
      g.fillRect(-rr, -rr, 2 * rr, 2 * rr);
      g.restore();
    }
  }
  g.restore();
}

/** 轻移轴：画面上下边缘一点模糊，中间清楚（只在有离屏画布的宿主里做）。 */
function tiltShift(g, W, H, px, getLayer) {
  if (px < 0.25 || !g.canvas) return;
  const layer = getLayer(W, H);
  if (!layer) return;
  const lg = layer.getContext('2d');
  lg.setTransform(1, 0, 0, 1, 0, 0);
  lg.globalCompositeOperation = 'copy';
  lg.filter = `blur(${px.toFixed(2)}px)`;
  lg.drawImage(g.canvas, 0, 0);
  lg.filter = 'none';
  lg.globalCompositeOperation = 'destination-in';
  const mask = lg.createLinearGradient(0, 0, 0, H);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(0.22, 'rgba(0,0,0,0)');
  mask.addColorStop(0.8, 'rgba(0,0,0,0)');
  mask.addColorStop(1, 'rgba(0,0,0,1)');
  lg.fillStyle = mask;
  lg.fillRect(0, 0, W, H);
  lg.globalCompositeOperation = 'source-over';
  g.drawImage(layer, 0, 0);
}

// —— 屏上字 ——
const INK_WARM = [255, 251, 242];
const SHADOW_NAVY = 'rgba(18,22,64,0.55)';

function iconTopRgb(minutes) {
  const keys = [[340, [246, 192, 186]], [620, [142, 200, 120]], [1040, [142, 200, 120]], [1130, [250, 160, 106]], [1190, [255, 196, 124]]];
  if (minutes <= keys[0][0]) return keys[0][1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (minutes <= keys[i + 1][0]) return mixRgb(keys[i][1], keys[i + 1][1], smoothstep(keys[i][0], keys[i + 1][0], minutes));
  }
  return keys[keys.length - 1][1];
}

function drawClock(g, st, H) {
  const x = 52;
  const y = H - 54;
  const s = 13;
  const top = iconTopRgb(st.light.minutes);
  const pt = (a, dy = 0, sc = 1) => [x + Math.cos(a) * s * sc, y + Math.sin(a) * s * 0.56 * sc + dy];
  const ring = Array.from({ length: 6 }, (_, i) => pt((30 + 60 * i) * DEG));
  const drop = s * 0.62;
  g.save();
  g.shadowColor = SHADOW_NAVY;
  g.shadowBlur = 10;
  g.shadowOffsetY = 2;
  // 小六边形柱：两个侧面 + 顶面，顶色跟着时段走
  const sides = [[0, 1, 0.7], [1, 2, 0.58], [5, 0, 0.82]];
  for (const [a, b, k] of sides) {
    tracePoly(g, [ring[a], ring[b], [ring[b][0], ring[b][1] + drop], [ring[a][0], ring[a][1] + drop]]);
    g.fillStyle = css(top.map((v) => v * k));
    g.fill();
  }
  tracePoly(g, ring);
  g.fillStyle = css(top);
  g.fill();
  g.font = '500 30px "Barlow"';
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = css(INK_WARM);
  g.fillText(st.clock, x + 26, y + 3);
  g.restore();
}

function drawTitle(g, st, W, H) {
  if (!st.title.some((c) => c.shown)) return;
  const size = Math.round(H * 0.135);
  const lineY = Math.round(H * 0.2);
  const restY = lineY - size * 0.1;
  const gap = size * 1.08;
  const cx = W / 2;
  if (st.titleRule > 0) {
    const half = size * 1.45 * st.titleRule;
    g.fillStyle = css(INK_WARM, 0.85 * st.titleRule);
    g.fillRect(cx - half, lineY + 8, 2 * half, 2);
  }
  g.save();
  g.beginPath();
  g.rect(0, 0, W, lineY + 6);
  g.clip();
  g.font = `400 ${size}px "MaShanZheng"`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.shadowColor = SHADOW_NAVY;
  g.shadowBlur = 16;
  g.shadowOffsetY = 3;
  g.fillStyle = css(INK_WARM);
  st.title.forEach((c, i) => {
    if (!c.shown) return;
    g.fillText(c.ch, cx + (i - 0.5) * gap, restY - c.rise * size * 1.05);
  });
  g.restore();
  // 字破水线时的一圈小涟漪
  st.title.forEach((c, i) => {
    const age = st.t - (TITLE_GLYPHS[i].te - 0.1);
    if (!c.shown || age < 0 || age > 0.6) return;
    const u = age / 0.6;
    g.strokeStyle = css(INK_WARM, 0.6 * (1 - u));
    g.lineWidth = 1.5;
    g.beginPath();
    g.ellipse(cx + (i - 0.5) * gap, lineY + 9, size * (0.3 + 0.5 * u), size * 0.06 * (1 + u), 0, 0, TAU);
    g.stroke();
  });
}

// —— 后期：随时段变化的粉彩调色 + 暗角 ——
export function gradeAt(t, params) {
  const light = lightAt(t, params);
  const m = light.minutes;
  const night = light.night;
  const dawn = 1 - smoothstep(340, 540, m);
  const dusk = smoothstep(1000, 1120, m) * (1 - smoothstep(1150, 1230, m));
  return {
    sat: params.gradeSaturation + 0.04 * night,
    contrast: 0.12,
    lift: [0.012 + 0.02 * night, 0.012 + 0.016 * night, 0.02 + 0.05 * night],
    gain: [1 + 0.03 * dawn + 0.035 * dusk - 0.02 * night, 1 - 0.008 * dusk, 1 - 0.03 * dawn - 0.025 * dusk + 0.02 * night],
    vignette: 0.16 + 0.08 * night,
  };
}

function gradeRgba(rgba, w, h, grade) {
  const lut = [new Uint8ClampedArray(256), new Uint8ClampedArray(256), new Uint8ClampedArray(256)];
  for (let c = 0; c < 3; c++) {
    for (let v = 0; v < 256; v++) {
      let x = v / 255;
      x = lerp(x, x * x * (3 - 2 * x), grade.contrast);
      x = x * grade.gain[c] + grade.lift[c] * (1 - x);
      lut[c][v] = Math.round(clamp(x, 0, 1) * 255);
    }
  }
  const colTerm = new Float32Array(w);
  const rowTerm = new Float32Array(h);
  for (let x = 0; x < w; x++) colTerm[x] = ((x + 0.5) / w - 0.5) ** 2 * 1.6;
  for (let y = 0; y < h; y++) rowTerm[y] = ((y + 0.5) / h - 0.5) ** 2 * 1.6;
  const out = new Uint8ClampedArray(rgba.length);
  const sat = grade.sat;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const r = rgba[i];
      const gg = rgba[i + 1];
      const b = rgba[i + 2];
      const l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      const vig = 1 - grade.vignette * (colTerm[x] + rowTerm[y]);
      out[i] = lut[0][clamp(Math.round(l + (r - l) * sat), 0, 255)] * vig;
      out[i + 1] = lut[1][clamp(Math.round(l + (gg - l) * sat), 0, 255)] * vig;
      out[i + 2] = lut[2][clamp(Math.round(l + (b - l) * sat), 0, 255)] * vig;
      out[i + 3] = 255;
    }
  }
  return out;
}

// —— 整帧 ——
function drawWorld(g, st, p, W, H) {
  const view = orthoView(st.cam, W, H);
  const light = st.light;
  const t = st.t;
  const lamp = parseHexColor(p.lampColor, [255, 194, 122]);
  const ctx = { t, st, view, light, lit: st.lit, lamp, glows: [], jitter: p.facetJitter };

  drawSky(g, light, W, H, t);
  const risen = [];
  const cellsUp = [];
  for (const cell of CELLS) {
    const off = cellOffset(cell, t);
    if (off === null) continue;
    const top = cell.h + off;
    if (top > WATER_CLIP + 0.005) {
      cellsUp.push({ cell, top });
      risen.push({ x: cell.x, z: cell.z, amount: clamp(top / cell.h, 0, 1) });
    }
  }
  drawSea(g, view, st, risen);
  drawStars(g, light, W, H, t);
  const foam = mixRgb(WHITE, light.shoal, 0.2);
  drawShoreline(g, view, risen, light);
  drawSplashRings(g, view, st, foam);

  const drawables = cellsUp.map(({ cell, top }) => ({
    key: view.groundKey(cell.x, cell.z),
    draw: () => drawCellAndItems(g, cell, top, ctx),
  }));
  const loose = [
    ...PROPS.filter((pr) => pr.kind === 'plank').map((pr) => plankParts(pr, ctx)),
    lampParts(ctx),
    boatParts(ctx),
    tailParts(ctx),
  ].filter(Boolean);
  for (const item of loose) {
    drawables.push({ key: item.key, draw: () => { for (const part of item.parts) drawSolid(g, view, part, light, item.clip ?? WATER_CLIP); } });
  }
  drawables.sort((a, b) => a.key - b.key);
  for (const d of drawables) d.draw();

  drawDroplets(g, view, st, foam);
  drawTailDrips(g, view, st, foam);
  drawGulls(g, view, st);
  drawGlows(g, view, st, ctx.glows, lamp);
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let layer = null;
  const getLayer = (W, H) => {
    if (typeof globalThis.OffscreenCanvas === 'undefined') return null;
    if (!layer || layer.width !== W || layer.height !== H) layer = new globalThis.OffscreenCanvas(W, H);
    return layer;
  };

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: true,
      /** 后期：时段调色（拂晓偏暖、入夜抬一点蓝紫）、柔和对比、轻暗角；无颗粒（平涂面上颗粒会闪）。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return gradeRgba(rgba, w, h, gradeAt((frame + sub) / NATIVE_FPS, resolved));
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        drawWorld(ctx2d, st, p, W, H);
        tiltShift(ctx2d, W, H, p.tiltShiftPx * (W / 1280), getLayer);
        drawTitle(ctx2d, st, W, H);
        drawClock(ctx2d, st, H);
      },
    },
    dispose() {
      layer = null;
    },
  };
}
