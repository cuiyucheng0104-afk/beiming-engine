// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 memphis-diorama 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/memphis-diorama/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  COAST_Z,
  DECK_Y,
  FIELDS,
  HOUSES,
  ISLET,
  LAMPS,
  LANE,
  PIERS,
  PLAZA,
  QUAY,
  SEA_Y,
  TOWER,
  TREES,
  distToTower,
  evaluate,
  frameOpen,
  rateOf,
  GRAIN_FPS,
} from './evaluate.mjs';

// 彩屑几何舞台 · 合成侧：Canvas2D 上的透视沙盘。
// 每个面只取亮 / 中 / 暗三档平涂色，面面都描深靛墨线；影子是冷紫色相乘的硬边块，影里排浅色网点。
// 夜、昼两套颜色画同一批几何：天光圈以内画白天，圈外画夜里。画框和它边缘的颗粒在 process() 里逐像素做。

// 屏上文字白名单：只用仓库 fonts/ 子集里已有的字（自测逐字核对）；分隔点和三个标记用线条画。
export const ON_SCREEN = Object.freeze({
  sans: Object.freeze(['远洋回航', '钟未醒', '钟醒', '远航已回', '已回', '未回']),
  brush: Object.freeze(['北冥']),
  latin: Object.freeze(['0123456789', ':']),
});
const TITLE_BRUSH = '北冥';
const TITLE_SANS = '远洋回航';

// —— 画框（宽占 78%、高占 66%，略高于画面中心）与其下的字区 ——
export const FRAME_BOX = Object.freeze({ cx: 0.5, cy: 0.425, hw: 0.39, hh: 0.33, r: 0.075 });
export const TYPE_TOP = 0.81;
const WOBBLE_PX = 8;

// —— 颜色：暖白纸、深靛墨，其余是饱和撞色加几种粉彩 ——
export const PAPER = Object.freeze([255, 250, 240]);
export const INK = Object.freeze([40, 33, 82]);
const WHITE = [255, 255, 252];
const LIFT = [255, 255, 255];
const SEA = [104, 194, 242];
const SEA_SHALLOW = [156, 222, 248];
const SEA_DEEP = [72, 156, 232];
const GRASS = [146, 224, 140];
const GRASS_DOT = [112, 204, 118];
const QUAY_STONE = [255, 224, 180];
const FLECKS = [[255, 126, 170], [86, 146, 255], [255, 196, 52], [70, 200, 160]];
const LANE_SAND = [255, 204, 152];
const LANE_DOT = [246, 174, 122];
const PLAZA_TOP = [255, 178, 164];
const FIELD_TONES = [[[255, 206, 58], [255, 236, 140]], [[112, 212, 168], [176, 238, 204]], [[194, 168, 255], [236, 222, 255]]];
const WALLS = [[255, 212, 90], [255, 150, 190], [110, 218, 178], [188, 162, 255], [255, 164, 112], [112, 198, 255]];
const ROOFS = [[58, 96, 240], [255, 94, 96], [255, 198, 40], [40, 178, 168], [126, 72, 156], [255, 120, 72]];
const ACCENTS = [[255, 94, 96], [58, 96, 240], [255, 198, 40], [40, 178, 168], [255, 126, 170], [126, 72, 156]];
const GLASS = [196, 230, 255];
const TRUNK = [158, 96, 76];
const CROWNS = [[62, 198, 120], [70, 196, 196], [255, 206, 62], [255, 150, 196], [44, 166, 96], [255, 128, 88]];
const CORAL = [255, 96, 96];
const COBALT = [58, 96, 240];
const LILAC = [190, 164, 255];
const ROCK = [176, 160, 214];
const GOLD = [255, 200, 48];
const PIER_WOOD = [255, 196, 148];
const HULLS = [CORAL, COBALT, [255, 198, 40], [40, 178, 168], [255, 140, 190]];
const KUN_BODY = [70, 96, 206];
const KUN_SPINE = [150, 192, 255];
const SKIN = [255, 206, 170];
const SHIRTS = [[255, 94, 96], [58, 96, 240], [255, 198, 40]];
const POST = [92, 80, 150];
const TYPE_GREY = [112, 104, 146];
const DATA_GREY = [150, 144, 178];

export const PALETTE = Object.freeze({
  sea: SEA, shallow: SEA_SHALLOW, deep: SEA_DEEP, grass: GRASS, quay: QUAY_STONE, lane: LANE_SAND, plaza: PLAZA_TOP,
  glass: GLASS, trunk: TRUNK, coral: CORAL, cobalt: COBALT, lilac: LILAC, rock: ROCK, gold: GOLD, pier: PIER_WOOD,
  kun: KUN_BODY, post: POST,
  ...Object.fromEntries(WALLS.map((c, i) => [`wall${i}`, c])),
  ...Object.fromEntries(ROOFS.map((c, i) => [`roof${i}`, c])),
  ...Object.fromEntries(CROWNS.map((c, i) => [`crown${i}`, c])),
  ...Object.fromEntries(FIELD_TONES.map((c, i) => [`field${i}`, c[0]])),
});

// 太阳方向全片不变：从东南高处照过来，影子落向西北；镜头在西南，于是南墙是本色、西墙是暗档。
export const SUN = Object.freeze(vec3.norm([0.45, 0.78, 0.43]));
// 影子不是叠黑，而是乘一层冷紫（蓝 > 红 > 绿）。
export const SHADE_MUL = Object.freeze([0.74, 0.62, 0.9]);

const mix = (a, b, k) => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
export const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const css = (c, a = 1) => (a >= 1
  ? `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
  : `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a.toFixed(3)})`);

/** 三档色：朝天最亮，迎光的侧面保持本色，背光面压暗并偏紫。 */
export const toneTop = (c) => mix(c, LIFT, 0.24);
export const toneShade = (c) => [c[0] * 0.8, c[1] * 0.74, c[2] * 0.9];
export function toneFor(c, n) {
  const l = n[0] * SUN[0] + n[1] * SUN[1] + n[2] * SUN[2];
  if (l >= 0.72) return toneTop(c);
  return l >= 0.2 ? c : toneShade(c);
}

/** 夜色：按亮度往紫里挪（蓝通道按亮度补一截），不是整体压暗，所以黄色不会发橄榄绿。 */
export function nightOf(c, depth) {
  const L = luma(c);
  return mix(c, [0.4 * c[0] + 0.12 * L, 0.38 * c[1] + 0.1 * L, Math.min(255, 0.55 * c[2] + 0.42 * L + 30)], depth);
}

// —— 镜头：math3d 的 lookAt + perspective，画面中心下移到画框中心 ——
export function makeView(cam, W, H) {
  const cp = Math.cos(cam.pitch);
  const sp = Math.sin(cam.pitch);
  const target = [cam.tx, 0, cam.tz];
  const eye = [cam.tx + cam.dist * cp * Math.sin(cam.yaw), cam.dist * sp, cam.tz + cam.dist * cp * Math.cos(cam.yaw)];
  const mvp = mat4.mul(mat4.perspective(cam.fov, W / H, 0.5, 1000), mat4.lookAt(eye, target));
  const oy = (FRAME_BOX.cy - 0.5) * H;
  const tanH = Math.tan((cam.fov * Math.PI) / 360);
  const focal = H / 2 / tanH;
  const fwd = vec3.norm(vec3.sub(target, eye));
  const right = vec3.norm(vec3.cross(fwd, [0, 1, 0]));
  const up = vec3.cross(right, fwd);
  const P = (x, y, z) => {
    const q = projectPerspective([x, y, z], mvp, W, H);
    return [q.x, q.y + oy];
  };
  const depth = (p) => (p[0] - eye[0]) * fwd[0] + (p[1] - eye[1]) * fwd[1] + (p[2] - eye[2]) * fwd[2];
  const ppu = (p) => focal / Math.max(0.5, depth(p));
  return { W, H, eye, fwd, right, up, tanH, focal, oy, P, depth, ppu };
}

/** 屏幕上一点沿视线打到高度 planeY 的水平面上，返回世界坐标；打不到返回 null。 */
export function groundAt(view, sx, sy, planeY = 0) {
  const nx = (sx / view.W) * 2 - 1;
  const ny = 1 - ((sy - view.oy) / view.H) * 2;
  const a = view.W / view.H;
  const d = [0, 1, 2].map((i) => view.fwd[i] + view.right[i] * nx * view.tanH * a + view.up[i] * ny * view.tanH);
  if (d[1] >= -1e-6) return null;
  const k = (planeY - view.eye[1]) / d[1];
  return [view.eye[0] + d[0] * k, planeY, view.eye[2] + d[2] * k];
}

export function frameCorners(W, H, pad = 0) {
  const x0 = (FRAME_BOX.cx - FRAME_BOX.hw) * W - pad;
  const x1 = (FRAME_BOX.cx + FRAME_BOX.hw) * W + pad;
  const y0 = (FRAME_BOX.cy - FRAME_BOX.hh) * H - pad;
  const y1 = (FRAME_BOX.cy + FRAME_BOX.hh) * H + pad;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

/** 画框里能看到的地面离钟楼最远多远：天光圈要长过它，夜色才算全部退掉。 */
export function coverRadius(view) {
  const pad = (WOBBLE_PX + 30) * (view.H / 720);
  let m = 0;
  for (const [sx, sy] of frameCorners(view.W, view.H, pad)) {
    const g = groundAt(view, sx, sy, SEA_Y);
    m = Math.max(m, g ? distToTower(g[0], g[2]) : Infinity);
  }
  return m;
}

function groundBounds(view) {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const [sx, sy] of frameCorners(view.W, view.H, 48 * (view.H / 720))) {
    const g = groundAt(view, sx, sy, 0) ?? [0, 0, -200];
    x0 = Math.min(x0, g[0]);
    x1 = Math.max(x1, g[0]);
    z0 = Math.min(z0, g[2]);
    z1 = Math.max(z1, g[2]);
  }
  return { x0: x0 - 3, x1: x1 + 3, z0: Math.max(z0 - 3, -160), z1: z1 + 3 };
}

/** 把多边形裁到镜头前面（深度 ≥ near），地面大片和天光圈都靠它避免投到镜头背后。 */
function clipNear(view, pts, near = 2) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const da = view.depth(a) - near;
    const db = view.depth(b) - near;
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const k = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
    }
  }
  return out;
}

// —— 绘制指令：几何每帧只投影一次，夜、昼两遍只换颜色 ——
const ident = (p) => p;
const polyOp = (view, pts, c, o = {}) => ({
  k: 'poly',
  p: pts.map((q) => view.P(q[0], q[1], q[2])),
  c,
  ink: o.ink ?? 1,
  glow: !!o.glow,
  pool: !!o.pool,
  only: o.only ?? null,
});
const lineOp = (view, pts, c, w, o = {}) => ({ k: 'line', p: pts.map((q) => view.P(q[0], q[1], q[2])), c, w, closed: !!o.closed, only: o.only ?? null });

/** 一个平面面片：背向镜头就不画；朝向决定三档色里取哪一档。返回单位法线（不可见返回 null）。 */
function face(ops, view, pts, c, o = {}) {
  const n = vec3.cross(vec3.sub(pts[1], pts[0]), vec3.sub(pts[2], pts[0]));
  if (vec3.dot(n, vec3.sub(view.eye, pts[0])) <= 0) return null;
  const nn = vec3.norm(n);
  ops.push(polyOp(view, pts, o.flat ? c : toneFor(c, nn), o));
  return nn;
}

/** 面片按外向法线摆正绕向后再画（棱柱、棱台、棱锥用）。 */
function faceOut(ops, view, pts, centre, c, o = {}) {
  const n = vec3.cross(vec3.sub(pts[1], pts[0]), vec3.sub(pts[2], pts[0]));
  const mid = pts.reduce((s, p) => vec3.add(s, p), [0, 0, 0]).map((v) => v / pts.length);
  return face(ops, view, vec3.dot(n, vec3.sub(mid, centre)) < 0 ? pts.slice().reverse() : pts, c, o);
}

function box(ops, view, a, b, c, o = {}) {
  const tf = o.tf ?? ident;
  const C = (i, j, k) => tf([i ? b[0] : a[0], j ? b[1] : a[1], k ? b[2] : a[2]]);
  return {
    px: face(ops, view, [C(1, 0, 0), C(1, 1, 0), C(1, 1, 1), C(1, 0, 1)], c, o),
    nx: face(ops, view, [C(0, 0, 0), C(0, 0, 1), C(0, 1, 1), C(0, 1, 0)], c, o),
    pz: face(ops, view, [C(0, 0, 1), C(1, 0, 1), C(1, 1, 1), C(0, 1, 1)], c, o),
    nz: face(ops, view, [C(0, 0, 0), C(0, 1, 0), C(1, 1, 0), C(1, 0, 0)], c, o),
    top: o.top === false ? null : face(ops, view, [C(0, 1, 0), C(0, 1, 1), C(1, 1, 1), C(1, 1, 0)], o.topColor ?? c, o),
  };
}

export function ringXZ(cx, cz, r, n, rot = 0, jitter = 0, seed = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i * TAU) / n;
    const rr = r * (1 + jitter * (hash1d(i, seed) - 0.5));
    out.push([cx + rr * Math.cos(a), cz + rr * Math.sin(a)]);
  }
  return out;
}

/** 棱台：底环半径 r0、顶环半径 r1；r1 为 0 就是棱锥。 */
function frustum(ops, view, cx, cz, r0, r1, y0, y1, n, c, o = {}) {
  const tf = o.tf ?? ident;
  const centre = tf([cx, (y0 + y1) / 2, cz]);
  const b = ringXZ(cx, cz, r0, n, o.rot ?? 0, o.jitter ?? 0, o.seed ?? 0);
  const t = r1 > 0 ? ringXZ(cx, cz, r1, n, o.rot ?? 0, o.jitter ?? 0, o.seed ?? 0) : null;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const pts = t
      ? [[b[i][0], y0, b[i][1]], [b[j][0], y0, b[j][1]], [t[j][0], y1, t[j][1]], [t[i][0], y1, t[i][1]]]
      : [[b[i][0], y0, b[i][1]], [b[j][0], y0, b[j][1]], [cx, y1, cz]];
    faceOut(ops, view, pts.map(tf), centre, c, o);
  }
  if (t && o.cap !== false) faceOut(ops, view, t.map(([x, z]) => tf([x, y1, z])), centre, o.capColor ?? c, o);
}

// —— 影子：把顶点顺着阳光压到地面，取凸包；所有凸包同一绕向，一次填充就是并集 ——
const dropToPlane = (p, planeY) => {
  const k = (p[1] - planeY) / SUN[1];
  return [p[0] - k * SUN[0], p[2] - k * SUN[2]];
};
export function hullXZ(points) {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
function castShadow(shadows, pts3, planeY = 0) {
  shadows.push({ y: planeY, hull: hullXZ(pts3.map((p) => dropToPlane(p, planeY))) });
}
function insideHull(h, x, z) {
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    if ((b[0] - a[0]) * (z - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
  }
  return true;
}

// —— 地面：海三层、岸边白浪线、漂着的小白波纹；码头水磨石碎点、街面圆点、草地点阵、田垄条纹与折线 ——
function wavyEdge(x0, x1, step, fn) {
  const out = [];
  for (let x = x0; x <= x1 + 1e-9; x += step) out.push([x, fn(x)]);
  return out;
}

function buildGround(view, st, bd) {
  const ops = [];
  const { t } = st;
  const S = view.H / 720;
  const BIG = 400;
  const gpoly = (xz, y, c, o = {}) => {
    const pts = clipNear(view, xz.map(([x, z]) => [x, y, z]));
    if (pts.length >= 3) ops.push(polyOp(view, pts, c, { ink: 0, ...o }));
  };
  const X0 = bd.x0 - 6;
  const X1 = bd.x1 + 6;

  // 海：底色、远处深水、近岸浅水、岛边浅滩
  gpoly([[-BIG, -BIG], [BIG, -BIG], [BIG, COAST_Z], [-BIG, COAST_Z]], SEA_Y, SEA);
  const deep = wavyEdge(X0, X1, 2, (x) => -25 + 1.8 * Math.sin(0.19 * x + 0.5));
  gpoly([...deep, [X1, -BIG], [X0, -BIG]], SEA_Y, SEA_DEEP);
  const shallow = wavyEdge(X0, X1, 1.5, (x) => -8.6 + 0.9 * Math.sin(0.27 * x + 1.2));
  gpoly([...shallow, [X1, COAST_Z], [X0, COAST_Z]], SEA_Y, SEA_SHALLOW);
  gpoly(ringXZ(ISLET.x, ISLET.z, ISLET.r + 2.4, 18, 0.3, 0.25, 17), SEA_Y, SEA_SHALLOW);

  // 白浪线：岸线外一道连续的，浅滩边一串虚的，码头两侧和小岛一圈
  const foamW = 1.5 * S;
  ops.push(lineOp(view, wavyEdge(Math.max(X0, -80), Math.min(X1, 80), 0.8, (x) => COAST_Z - 0.55 + 0.1 * Math.sin(1.4 * x + 2.2 * t)).map(([x, z]) => [x, SEA_Y, z]), WHITE, foamW));
  for (let x = Math.floor(X0 / 3) * 3; x < X1; x += 3) {
    const xa = x + ((0.6 * t) % 3);
    const z = (u) => -8.6 + 0.9 * Math.sin(0.27 * u + 1.2) + 0.35;
    ops.push(lineOp(view, [[xa, SEA_Y, z(xa)], [xa + 1.2, SEA_Y, z(xa + 1.2)]], WHITE, foamW * 0.85));
  }
  for (const pr of PIERS) {
    const wob = (z) => 0.08 * Math.sin(2 * z + 2.5 * t);
    ops.push(lineOp(view, wavyEdge(pr.z0 - 0.4, pr.z1, 0.7, (z) => z).map(([z]) => [pr.x0 - 0.32 + wob(z), SEA_Y, z]), WHITE, foamW * 0.9));
    ops.push(lineOp(view, wavyEdge(pr.z0 - 0.4, pr.z1, 0.7, (z) => z).map(([z]) => [pr.x1 + 0.32 - wob(z), SEA_Y, z]), WHITE, foamW * 0.9));
  }
  ops.push(lineOp(view, ringXZ(ISLET.x, ISLET.z, ISLET.r + 0.75 + 0.08 * Math.sin(2 * t), 22, 0.3, 0.12, 17).map(([x, z]) => [x, SEA_Y, z]), WHITE, foamW, { closed: true }));

  // 漂在海面的小白波纹：按世界坐标固定，跟着水流慢慢往东漂
  for (let i = 0; i < 120; i++) {
    const span = 130;
    const x = -65 + ((hash1d(i, 401) * span + 0.45 * t) % span);
    const z = -78 + hash1d(i, 409) * 70;
    if (x < bd.x0 || x > bd.x1 || z < bd.z0 || z > COAST_Z - 1.6) continue;
    if (PIERS.some((p) => x > p.x0 - 2.2 && x < p.x1 + 1 && z > p.z0 - 1.6)) continue;
    if (Math.hypot(x - ISLET.x, z - ISLET.z) < ISLET.r + 3.4) continue;
    const pts = [];
    for (let k = 0; k <= 6; k++) pts.push([x + k * 0.26, SEA_Y, z + 0.13 * Math.sin(k * 1.4 + 1.3 * t + i)]);
    ops.push(lineOp(view, pts, WHITE, 1.3 * S));
  }

  // 陆地、田、码头、街、通往钟楼广场的小路
  gpoly([[-BIG, COAST_Z], [BIG, COAST_Z], [BIG, BIG], [-BIG, BIG]], 0, GRASS);
  for (const f of FIELDS) {
    const [base, light] = FIELD_TONES[f.hue];
    gpoly([[f.x0, f.z0], [f.x1, f.z0], [f.x1, f.z1], [f.x0, f.z1]], 0.005, base);
    if (f.kind === 'rows') {
      for (let z = f.z0 + 0.45; z < f.z1 - 0.3; z += 1.0) gpoly([[f.x0 + 0.3, z], [f.x1 - 0.3, z], [f.x1 - 0.3, z + 0.42], [f.x0 + 0.3, z + 0.42]], 0.01, light);
    } else {
      for (let z = f.z0 + 0.7; z < f.z1 - 0.4; z += 1.1) {
        const pts = [];
        for (let x = f.x0 + 0.4, k = 0; x <= f.x1 - 0.4; x += 0.55, k++) pts.push([x, 0.01, z + (k % 2 ? 0.28 : -0.28)]);
        const mid = [(f.x0 + f.x1) / 2, 0, z];
        ops.push(lineOp(view, pts, light, clamp(0.17 * view.ppu(mid), 0.8, 4)));
      }
    }
  }
  gpoly([[X0, COAST_Z], [X1, COAST_Z], [X1, QUAY.z1], [X0, QUAY.z1]], 0.004, QUAY_STONE);
  gpoly([[X0, LANE.z0], [X1, LANE.z0], [X1, LANE.z1], [X0, LANE.z1]], 0.004, LANE_SAND);

  // 水磨石碎点（码头）与街面圆点
  const flecks = FLECKS.map(() => []);
  for (let gx = Math.floor(bd.x0 / 1.1); gx * 1.1 < bd.x1; gx++) {
    for (let gz = 0; gz < 3; gz++) {
      const x = gx * 1.1 + hash2d(gx, gz, 11) * 0.9;
      const z = COAST_Z + 0.35 + gz * 1.0 + hash2d(gx, gz, 13) * 0.7;
      const s = 0.13 + 0.06 * hash2d(gx, gz, 19);
      const a = hash2d(gx, gz, 23) * TAU;
      flecks[Math.floor(hash2d(gx, gz, 29) * FLECKS.length)].push([0, 1, 2, 3].map((k) => [x + s * Math.cos(a + k * 1.7), 0.01, z + s * 0.8 * Math.sin(a + k * 1.7)]));
    }
  }
  flecks.forEach((list, i) => list.forEach((pts) => ops.push(polyOp(view, pts, FLECKS[i], { ink: 0 }))));
  ops.push(dotGrid(view, 0.92, (x, z) => z > LANE.z0 + 0.25 && z < LANE.z1 - 0.25 && x > bd.x0 && x < bd.x1, bd, 0.012, 0.12, LANE_DOT, LANE.z0, LANE.z1));

  // 草地点阵：跳过码头、街、广场和田
  const onGrass = (x, z) => z > QUAY.z1 + 0.3
    && !(z > LANE.z0 - 0.3 && z < LANE.z1 + 0.3)
    && Math.hypot(x - PLAZA.x, z - PLAZA.z) > PLAZA.r + 0.4
    && !FIELDS.some((f) => x > f.x0 - 0.3 && x < f.x1 + 0.3 && z > f.z0 - 0.3 && z < f.z1 + 0.3);
  ops.push(dotGrid(view, 1.45, onGrass, bd, 0.006, 0.17, GRASS_DOT, QUAY.z1, bd.z1));

  // 岸线：陆地比海面高一截，这道台阶描墨线
  ops.push({ ...lineOp(view, [[X0, 0, COAST_Z], [X1, 0, COAST_Z]], INK, 1), ink: true });

  // 钟楼广场：抬高一点的圆台，侧边取暗档，台面一圈圆点
  const plazaRing = ringXZ(PLAZA.x, PLAZA.z, PLAZA.r, 40);
  ops.push(polyOp(view, plazaRing.map(([x, z]) => [x, 0, z]), toneShade(PLAZA_TOP)));
  ops.push(polyOp(view, plazaRing.map(([x, z]) => [x, PLAZA.h, z]), toneTop(PLAZA_TOP)));
  for (const [rr, n] of [[2.45, 14], [3.75, 22]]) {
    for (const [x, z] of ringXZ(PLAZA.x, PLAZA.z, rr, n, 0.1)) {
      const p = [x, PLAZA.h + 0.005, z];
      const [sx, sy] = view.P(...p);
      const r = 0.14 * view.ppu(p);
      ops.push({ k: 'disc', x: sx, y: sy, rx: r, ry: r * 0.6, c: WHITE, ink: 0 });
    }
  }

  // 夜里的路灯光斑：一块平涂圆片，夜里是暖光，天光圈扫过就没了
  for (const l of LAMPS) {
    ops.push(polyOp(view, ringXZ(l.x, (LANE.z0 + LANE.z1) / 2, 1.6, 24).map(([x, z]) => [x, 0.012, z]), LANE_SAND, { ink: 0, pool: true, only: 'night' }));
  }
  return ops;
}

/** 世界坐标里的交错点阵；点在远处自然变小，小于半个像素就不画，远处不闪。 */
function dotGrid(view, pitch, keep, bd, y, rWorld, c, zMin, zMax) {
  const out = [];
  const rowH = pitch * 0.866;
  const j0 = Math.floor(Math.max(bd.z0, zMin) / rowH);
  const j1 = Math.ceil(Math.min(bd.z1, zMax) / rowH);
  for (let j = j0; j <= j1; j++) {
    const z = j * rowH;
    const off = (j & 1) * pitch * 0.5;
    for (let i = Math.floor(bd.x0 / pitch) - 1; i * pitch < bd.x1; i++) {
      const x = i * pitch + off;
      if (!keep(x, z)) continue;
      const p = [x, y, z];
      const r = rWorld * view.ppu(p);
      if (r < 0.5) continue;
      const [sx, sy] = view.P(x, y, z);
      out.push([sx, sy, r, r * 0.6]);
    }
  }
  return { k: 'dots', d: out, c };
}

// —— 房子：底座、木板墙、白护角、带护窗板和花箱的窗、带雨篷的门、两坡条纹屋顶、山墙圆窗、烟囱 ——
const wallAt = (O, U, N) => (u, v, d = 0.025) => [O[0] + U[0] * u + N[0] * d, O[1] + v, O[2] + U[2] * u + N[2] * d];
const rectOn = (at, u0, v0, u1, v1, d) => [at(u0, v0, d), at(u1, v0, d), at(u1, v1, d), at(u0, v1, d)];

function windowOn(ops, view, at, n, uc, v0, v1, w, accent, shutter, lit, flowers) {
  const tn = (c) => toneFor(c, n);
  if (shutter) {
    ops.push(polyOp(view, rectOn(at, uc - w / 2 - 0.34, v0 - 0.04, uc - w / 2 - 0.08, v1 + 0.04, 0.03), tn(shutter), { ink: 0.7 }));
    ops.push(polyOp(view, rectOn(at, uc + w / 2 + 0.08, v0 - 0.04, uc + w / 2 + 0.34, v1 + 0.04, 0.03), tn(shutter), { ink: 0.7 }));
  }
  ops.push(polyOp(view, rectOn(at, uc - w / 2 - 0.08, v0 - 0.08, uc + w / 2 + 0.08, v1 + 0.08, 0.035), tn(WHITE), { ink: 0.7 }));
  ops.push(polyOp(view, rectOn(at, uc - w / 2, v0, uc + w / 2, v1, 0.045), tn(GLASS), { ink: 0.5, glow: lit }));
  ops.push(lineOp(view, [at(uc, v0, 0.05), at(uc, v1, 0.05)], INK, 0.9 * (view.H / 720)));
  ops.push(lineOp(view, [at(uc - w / 2, (v0 + v1) / 2, 0.05), at(uc + w / 2, (v0 + v1) / 2, 0.05)], INK, 0.9 * (view.H / 720)));
  if (flowers) {
    ops.push(polyOp(view, rectOn(at, uc - w / 2 - 0.05, v0 - 0.32, uc + w / 2 + 0.05, v0 - 0.1, 0.16), tn(accent), { ink: 0.7 }));
    for (let k = 0; k < 3; k++) {
      const p = at(uc - w / 3 + (k * w) / 3, v0 - 0.04, 0.16);
      const [sx, sy] = view.P(...p);
      const r = 0.1 * view.ppu(p);
      ops.push({ k: 'disc', x: sx, y: sy, rx: r, ry: r, c: k === 1 ? [255, 236, 90] : [255, 120, 176], ink: 0.5 });
    }
  }
}

function facade(ops, view, at, n, width, hs, wall, accent, roof, kind) {
  const tn = (c) => toneFor(c, n);
  const h = hs.h;
  const mid = at(width / 2, h / 2, 0);
  const ppu = view.ppu(mid);
  ops.push(polyOp(view, rectOn(at, 0, 0, width, 0.34, 0.01), tn(mix(wall, INK, 0.22)), { ink: 0 }));
  if (ppu > 6) {
    for (let v = 0.76; v < h - 0.15; v += 0.42) ops.push(lineOp(view, [at(0.18, v, 0.012), at(width - 0.18, v, 0.012)], tn(mix(wall, INK, 0.14)), clamp(0.045 * ppu, 0.6, 1.8)));
  }
  ops.push(polyOp(view, rectOn(at, 0, 0.34, 0.17, h, 0.015), tn(WHITE), { ink: 0 }));
  ops.push(polyOp(view, rectOn(at, width - 0.17, 0.34, width, h, 0.015), tn(WHITE), { ink: 0 }));
  const lit = (k) => hash2d(hs.i, k, 33) < 0.74;
  if (kind === 'front') {
    const uc = width / 2;
    ops.push(polyOp(view, rectOn(at, uc - 0.53, 0.34, uc + 0.53, 2.23, 0.02), tn(WHITE), { ink: 0.7 }));
    ops.push(polyOp(view, rectOn(at, uc - 0.45, 0.34, uc + 0.45, 2.15, 0.03), tn(accent), { ink: 0.7 }));
    ops.push(polyOp(view, rectOn(at, uc - 0.62, 0.17, uc + 0.62, 0.34, 0.3), tn(WHITE), { ink: 0.7 }));
    const knob = at(uc + 0.28, 1.2, 0.04);
    const [kx, ky] = view.P(...knob);
    ops.push({ k: 'disc', x: kx, y: ky, rx: 0.06 * ppu, ry: 0.06 * ppu, c: GOLD, ink: 0 });
    // 雨篷：从墙上斜挑出来，两色条纹
    const aw = [at(uc - 0.72, 2.5, 0), at(uc + 0.72, 2.5, 0), at(uc + 0.72, 2.22, 0.62), at(uc - 0.72, 2.22, 0.62)];
    ops.push(polyOp(view, aw, toneTop(roof), { ink: 0.8 }));
    for (let k = 0; k < 3; k++) {
      const a = uc - 0.72 + (k * 2 + 0.5) * 0.24;
      ops.push(polyOp(view, [at(a, 2.5, 0.005), at(a + 0.24, 2.5, 0.005), at(a + 0.24, 2.22, 0.625), at(a, 2.22, 0.625)], toneTop(WHITE), { ink: 0 }));
    }
    const lamp = at(uc + 0.78, 1.95, 0.14);
    const [lx, ly] = view.P(...lamp);
    ops.push({ k: 'disc', x: lx, y: ly, rx: 0.13 * ppu, ry: 0.13 * ppu, c: GLASS, ink: 0.7, glow: true });
    windowOn(ops, view, at, n, 0.95, 1.0, 1.9, 0.82, accent, roof, lit(0), true);
    windowOn(ops, view, at, n, width - 0.95, 1.0, 1.9, 0.82, accent, roof, lit(1), true);
    if (h >= 3.55) {
      windowOn(ops, view, at, n, 0.95, 2.75, h - 0.45, 0.78, accent, null, lit(2), false);
      windowOn(ops, view, at, n, width - 0.95, 2.75, h - 0.45, 0.78, accent, null, lit(3), false);
    }
  } else {
    windowOn(ops, view, at, n, width / 2, 1.35, 2.25, 0.82, accent, roof, lit(4), true);
  }
}

function buildHouse(view, hs, shadows) {
  const ops = [];
  const wall = WALLS[hs.i % WALLS.length];
  const roof = ROOFS[hs.i % ROOFS.length];
  const accent = ACCENTS[(hs.i + 2) % ACCENTS.length];
  const { x0, x1, z0, z1, h, ridge } = hs;
  const zm = (z0 + z1) / 2;
  const wd = x1 - x0;
  const vis = box(ops, view, [x0, 0, z0], [x1, h, z1], wall, { top: false });
  if (vis.pz) facade(ops, view, wallAt([x0, 0, z1], [1, 0, 0], [0, 0, 1]), vis.pz, wd, hs, wall, accent, roof, 'front');
  if (vis.px) facade(ops, view, wallAt([x1, 0, z1], [0, 0, -1], [1, 0, 0]), vis.px, z1 - z0, hs, wall, accent, roof, 'side');
  if (vis.nx) facade(ops, view, wallAt([x0, 0, z0], [0, 0, 1], [-1, 0, 0]), vis.nx, z1 - z0, hs, wall, accent, roof, 'side');

  // 山墙与圆窗
  for (const [gx, side] of [[x1, 1], [x0, -1]]) {
    const tri = side > 0 ? [[gx, h, z1], [gx, h, z0], [gx, ridge, zm]] : [[gx, h, z0], [gx, h, z1], [gx, ridge, zm]];
    const n = face(ops, view, tri, wall);
    if (!n) continue;
    const cy = h + (ridge - h) * 0.4;
    const circ = ringXZ(zm, cy, 0.34, 16).map(([zz, yy]) => [gx + side * 0.03, yy, zz]);
    ops.push(polyOp(view, ringXZ(zm, cy, 0.44, 16).map(([zz, yy]) => [gx + side * 0.02, yy, zz]), toneFor(WHITE, n), { ink: 0.7 }));
    ops.push(polyOp(view, circ, toneFor(GLASS, n), { ink: 0.5, glow: hash2d(hs.i, 9, 33) < 0.5 }));
  }

  // 屋顶：先北坡后南坡；南坡压两色条纹，檐口一道封檐板，山墙端露出板厚
  const ox = 0.3;
  const oz = 0.42;
  const eave = h - 0.12;
  face(ops, view, [[x1 + ox, eave, z0 - oz], [x0 - ox, eave, z0 - oz], [x0 - ox, ridge, zm], [x1 + ox, ridge, zm]], roof);
  const nS = face(ops, view, [[x0 - ox, eave, z1 + oz], [x1 + ox, eave, z1 + oz], [x1 + ox, ridge, zm], [x0 - ox, ridge, zm]], roof);
  if (nS) {
    const span = wd + 2 * ox;
    const count = Math.round(span / 0.46);
    const step = span / count;
    const lift = (p) => [p[0] + nS[0] * 0.02, p[1] + nS[1] * 0.02, p[2] + nS[2] * 0.02];
    for (let k = 0; k < count; k++) {
      const xa = x0 - ox + (k + 0.29) * step;
      const xb = xa + step * 0.42;
      ops.push(polyOp(view, [[xa, eave, z1 + oz], [xb, eave, z1 + oz], [xb, ridge, zm], [xa, ridge, zm]].map(lift), toneFor(mix(roof, LIFT, 0.32), nS), { ink: 0 }));
    }
  }
  face(ops, view, [[x0 - ox, eave - 0.22, z1 + oz], [x1 + ox, eave - 0.22, z1 + oz], [x1 + ox, eave, z1 + oz], [x0 - ox, eave, z1 + oz]], mix(roof, INK, 0.22), { flat: true });
  const centre = [(x0 + x1) / 2, h, zm];
  for (const gx of [x0 - ox, x1 + ox]) {
    for (const ze of [z0 - oz, z1 + oz]) {
      faceOut(ops, view, [[gx, eave - 0.22, ze], [gx, ridge - 0.22, zm], [gx, ridge, zm], [gx, eave, ze]], centre, mix(roof, INK, 0.3), { flat: true });
    }
  }
  if (hs.chimney) {
    box(ops, view, [x1 - 1.25, eave, 1.72], [x1 - 0.7, ridge + 0.38, 2.28], mix(accent, WHITE, 0.15), { topColor: mix(INK, accent, 0.3) });
  }
  castShadow(shadows, [
    [x0, 0, z0], [x1, 0, z0], [x1, 0, z1], [x0, 0, z1],
    [x0 - ox, eave, z0 - oz], [x1 + ox, eave, z0 - oz], [x1 + ox, eave, z1 + oz], [x0 - ox, eave, z1 + oz],
    [x0 - ox, ridge, zm], [x1 + ox, ridge, zm],
  ]);
  return { key: view.depth([(x0 + x1) / 2, h * 0.6, zm]), pos: [(x0 + x1) / 2, zm], ops };
}

// —— 钟楼：条纹塔身、钟面、四柱钟亭里的金钟、白檐、蓝尖顶和小旗；蹲弹时整座按底面中心缩放 ——
function buildTower(view, st, shadows) {
  const ops = [];
  const { sy, sxz, bell } = st.squash;
  const { x: cx, z: cz, half: hf } = TOWER;
  const tf = (p) => [cx + (p[0] - cx) * sxz, p[1] * sy, cz + (p[2] - cz) * sxz];
  const S = view.H / 720;
  const sides = box(ops, view, [cx - hf, 0, cz - hf], [cx + hf, TOWER.shaft, cz + hf], LILAC, { tf, topColor: mix(LILAC, INK, 0.35) });
  const frames = [
    [sides.pz, [cx - hf, 0, cz + hf], [1, 0, 0], [0, 0, 1]],
    [sides.px, [cx + hf, 0, cz + hf], [0, 0, -1], [1, 0, 0]],
    [sides.nx, [cx - hf, 0, cz - hf], [0, 0, 1], [-1, 0, 0]],
  ];
  for (const [n, O, U, N] of frames) {
    if (!n) continue;
    const at = wallAt(O, U, N);
    const atT = (u, v, d) => tf(at(u, v, d));
    for (let k = 0; k < 5; k++) {
      const u0 = 0.18 + k * 0.52;
      ops.push(polyOp(view, rectOn(atT, u0, 0.3, u0 + 0.22, TOWER.shaft - 0.25, 0.01), toneFor(mix(LILAC, LIFT, 0.35), n), { ink: 0 }));
    }
    if (N[2] === 1) {
      // 钟面和指针跟着第三行的钟点走
      const cy = TOWER.shaft - 1.2;
      const disc = (r, d) => ringXZ(hf, cy, r, 24).map(([u, v]) => atT(u, v, d));
      ops.push(polyOp(view, disc(0.86, 0.03), toneFor(GOLD, n), { ink: 0.8 }));
      ops.push(polyOp(view, disc(0.7, 0.05), toneFor(WHITE, n), { ink: 0.6 }));
      const mins = st.clock.m;
      const hour = ((st.clock.h % 12) + mins / 60) / 12;
      for (const [frac, len] of [[hour, 0.38], [mins / 60, 0.58]]) {
        const a = frac * TAU;
        ops.push(lineOp(view, [atT(hf, cy, 0.07), atT(hf + len * Math.sin(a), cy + len * Math.cos(a), 0.07)], INK, 1.6 * S));
      }
      ops.push(polyOp(view, [...ringXZ(hf, 1.25, 0.42, 10, Math.PI).slice(0, 6).map(([u, v]) => atT(u, v, 0.03)), atT(hf - 0.42, 0.32, 0.03), atT(hf + 0.42, 0.32, 0.03)], toneFor(COBALT, n), { ink: 0.7 }));
    }
  }

  // 钟亭：四根柱，远的两根先画，然后是钟，再画近的两根
  const pillars = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
    const px = cx + a * (hf - 0.22);
    const pz = cz + b * (hf - 0.22);
    return { px, pz, d: view.depth(tf([px, TOWER.belfry - 1, pz])) };
  }).sort((a, b) => b.d - a.d);
  const pillar = (q) => box(ops, view, [q.px - 0.22, TOWER.shaft, q.pz - 0.22], [q.px + 0.22, TOWER.belfry, q.pz + 0.22], WHITE, { tf, top: false });
  pillar(pillars[0]);
  pillar(pillars[1]);
  const pivot = tf([cx, TOWER.belfry - 0.2, cz]);
  const [bx, by] = view.P(...pivot);
  ops.push({ k: 'bell', x: bx, y: by, s: 1.25 * view.ppu(pivot) * sy, a: bell, c: GOLD });
  pillar(pillars[2]);
  pillar(pillars[3]);
  box(ops, view, [cx - hf - 0.24, TOWER.belfry, cz - hf - 0.24], [cx + hf + 0.24, TOWER.cornice, cz + hf + 0.24], WHITE, { tf });
  frustum(ops, view, cx, cz, (hf + 0.12) * Math.SQRT2, 0, TOWER.cornice, TOWER.apex, 4, COBALT, { tf, rot: Math.PI / 4 });
  const tip = tf([cx, TOWER.apex + 0.12, cz]);
  const [tx, ty] = view.P(...tip);
  const tr = 0.2 * view.ppu(tip);
  ops.push({ k: 'disc', x: tx, y: ty, rx: tr, ry: tr, c: GOLD, ink: 1 });
  const pole = tf([cx, TOWER.apex + 1.25, cz]);
  ops.push(lineOp(view, [tip, pole], INK, 1.5 * S));
  const flap = 0.18 * Math.sin(st.t * 7);
  const flag = [pole, tf([cx + 0.85, TOWER.apex + 1.02 + flap, cz + 0.2]), tf([cx, TOWER.apex + 0.8, cz])];
  ops.push(polyOp(view, flag, CORAL, { ink: 0.8 }));
  castShadow(shadows, [
    ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => tf([cx + a * hf, 0, cz + b * hf])),
    ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => tf([cx + a * (hf + 0.24), TOWER.cornice, cz + b * (hf + 0.24)])),
    tf([cx, TOWER.apex, cz]),
  ]);
  return { key: view.depth(tf([cx, 3, cz])), pos: [cx, cz], ops };
}

// —— 灯塔：岛礁、红白相间的塔身、蓝回廊、夜里亮的灯室、红尖顶 ——
function buildLighthouse(view, shadows) {
  const ops = [];
  const { x, z } = ISLET;
  frustum(ops, view, x, z, ISLET.r, ISLET.r * 0.86, SEA_Y - 0.2, ISLET.top, 9, ROCK, { jitter: 0.3, seed: 5 });
  const bands = 4;
  for (let k = 0; k < bands; k++) {
    const y0 = ISLET.top + k * 1.2;
    frustum(ops, view, x, z, 1.02 - k * 0.055, 1.02 - (k + 1) * 0.055, y0, y0 + 1.2, 12, k % 2 ? WHITE : CORAL, { cap: k === bands - 1 });
  }
  const top = ISLET.top + bands * 1.2;
  frustum(ops, view, x, z, 1.3, 1.3, top, top + 0.24, 12, COBALT);
  frustum(ops, view, x, z, 0.6, 0.6, top + 0.24, top + 1.05, 10, GLASS, { glow: true, capColor: COBALT });
  frustum(ops, view, x, z, 0.92, 0, top + 1.05, top + 2.0, 10, CORAL);
  castShadow(shadows, [
    ...ringXZ(x, z, ISLET.r * 0.86, 9).map(([a, b]) => [a, ISLET.top, b]),
    ...ringXZ(x, z, 1.3, 8).map(([a, b]) => [a, top + 0.2, b]),
    [x, top + 2.0, z],
  ], SEA_Y);
  return { key: view.depth([x, 3, z]), pos: [x, z], ops };
}

// —— 码头：按两单位一段切开入画家队列，船才能排在它前后 ——
function buildPiers(view, shadows) {
  const items = [];
  const S = view.H / 720;
  for (const pr of PIERS) {
    for (let z = pr.z0; z < pr.z1 - 1e-6; z += 2.2) {
      const ze = Math.min(pr.z1, z + 2.2);
      const ops = [];
      const v = box(ops, view, [pr.x0, SEA_Y - 0.15, z], [pr.x1, DECK_Y, ze], PIER_WOOD);
      if (v.top) {
        for (let pz = z + 0.4; pz < ze - 0.1; pz += 0.45) ops.push(lineOp(view, [[pr.x0 + 0.05, DECK_Y + 0.01, pz], [pr.x1 - 0.05, DECK_Y + 0.01, pz]], toneTop(mix(PIER_WOOD, INK, 0.2)), 0.9 * S));
      }
      if (Math.round((z - pr.z0) / 2.2) % 2 === 0) {
        box(ops, view, [pr.x1 - 0.36, DECK_Y, z + 0.25], [pr.x1 - 0.1, DECK_Y + 0.42, z + 0.51], POST);
        box(ops, view, [pr.x0 + 0.1, DECK_Y, z + 0.25], [pr.x0 + 0.36, DECK_Y + 0.42, z + 0.51], POST);
      }
      castShadow(shadows, [[pr.x0, DECK_Y, z], [pr.x1, DECK_Y, z], [pr.x1, DECK_Y, ze], [pr.x0, DECK_Y, ze], [pr.x0, SEA_Y, z], [pr.x1, SEA_Y, ze]], SEA_Y);
      items.push({ key: view.depth([(pr.x0 + pr.x1) / 2, 0, (z + ze) / 2]), pos: [(pr.x0 + pr.x1) / 2, (z + ze) / 2], ops });
    }
  }
  return items;
}

// —— 渔船：船身、白舷边、驾驶舱、桅杆和三角小旗；走着的时候拖两道白尾浪 ——
const HULL_FOOT = [[-1.45, -0.62], [0.9, -0.62], [1.6, 0], [0.9, 0.62], [-1.45, 0.62]];
function prismAt(ops, view, foot, y0, y1, c, o = {}) {
  const centre = [foot.reduce((s, p) => s + p[0], 0) / foot.length, (y0 + y1) / 2, foot.reduce((s, p) => s + p[1], 0) / foot.length];
  for (let i = 0; i < foot.length; i++) {
    const a = foot[i];
    const b = foot[(i + 1) % foot.length];
    faceOut(ops, view, [[a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]]], centre, c, o);
  }
  faceOut(ops, view, foot.map(([x, z]) => [x, y1, z]), centre, o.topColor ?? c, o);
}

function buildBoat(view, i, pose, t, shadows) {
  const ops = [];
  const S = view.H / 720;
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  const place = ([u, v]) => [pose.x + u * c - v * s, pose.z + u * s + v * c];
  const y = pose.y;
  if (pose.speed > 0.02) {
    const len = 1.2 + 1.6 * pose.speed;
    for (const side of [-1, 1]) {
      const a = place([-1.5, side * 0.5]);
      const b = place([-1.5 - len, side * (0.9 + 0.5 * pose.speed)]);
      ops.push(lineOp(view, [[a[0], SEA_Y, a[1]], [b[0], SEA_Y, b[1]]], WHITE, 1.5 * S));
    }
  }
  prismAt(ops, view, HULL_FOOT.map(place), y - 0.2, y + 0.3, HULLS[i % HULLS.length]);
  prismAt(ops, view, HULL_FOOT.map(([u, v]) => place([u * 0.97, v * 0.97])), y + 0.3, y + 0.42, WHITE, { topColor: PIER_WOOD });
  prismAt(ops, view, [[-1.1, -0.42], [-0.15, -0.42], [-0.15, 0.42], [-1.1, 0.42]].map(place), y + 0.42, y + 1.1, WHITE);
  prismAt(ops, view, [[-1.22, -0.5], [-0.05, -0.5], [-0.05, 0.5], [-1.22, 0.5]].map(place), y + 1.1, y + 1.22, ACCENTS[(i + 1) % ACCENTS.length]);
  const m = place([0.42, 0]);
  prismAt(ops, view, [[-0.07, -0.07], [0.07, -0.07], [0.07, 0.07], [-0.07, 0.07]].map(([u, v]) => [m[0] + u, m[1] + v]), y + 0.42, y + 2.05, POST);
  const tipU = place([0.42, 0]);
  const tail = place([-0.38, 0.12 * Math.sin(8 * t + i)]);
  ops.push(polyOp(view, [[tipU[0], y + 2.02, tipU[1]], [tail[0], y + 1.86, tail[1]], [tipU[0], y + 1.7, tipU[1]]], [255, 236, 90], { ink: 0.7 }));
  const lamp = [m[0], y + 2.12, m[1]];
  const [lx, ly] = view.P(...lamp);
  const lr = 0.15 * view.ppu(lamp);
  ops.push({ k: 'disc', x: lx, y: ly, rx: lr, ry: lr, c: WHITE, ink: 0.7, glow: true });
  castShadow(shadows, [...HULL_FOOT.map(place).map(([a, b]) => [a, y + 0.42, b]), ...[[-1.22, -0.5], [-0.05, 0.5]].map(place).map(([a, b]) => [a, y + 1.22, b])], SEA_Y);
  return { key: view.depth([pose.x, 0, pose.z]), pos: [pose.x, pose.z], ops };
}

// —— 路灯：杆子不能细到只剩墨线，灯头白天是玻璃、夜里是暖光 ——
function buildLamp(view, l, shadows) {
  const ops = [];
  box(ops, view, [l.x - 0.14, 0, l.z - 0.14], [l.x + 0.14, l.h, l.z + 0.14], POST, { top: false });
  box(ops, view, [l.x - 0.28, l.h, l.z - 0.28], [l.x + 0.28, l.h + 0.46, l.z + 0.28], GLASS, { glow: true });
  frustum(ops, view, l.x, l.z, 0.48, 0, l.h + 0.46, l.h + 0.8, 4, COBALT, { rot: Math.PI / 4 });
  castShadow(shadows, [[l.x - 0.14, 0, l.z - 0.14], [l.x + 0.14, 0, l.z + 0.14], [l.x - 0.14, l.h, l.z + 0.14], [l.x + 0.14, l.h, l.z - 0.14], [l.x, l.h + 0.8, l.z]]);
  return { key: view.depth([l.x, 1.4, l.z]), pos: [l.x, l.z], ops };
}

// —— 树：树干加一簇球团；每团向阳一侧再叠一个更亮的小团；五种冠形 ——
const CROWN_SHAPES = Object.freeze({
  round: [[0, 1.2, 0, 1.25], [-0.85, 0.7, 0.3, 0.8], [0.8, 0.8, -0.25, 0.85]],
  cloud: [[-1.0, 0.8, 0.1, 0.95], [0.95, 0.85, -0.1, 1.0], [0, 1.6, 0, 1.1], [0.1, 0.7, 0.85, 0.85]],
  egg: [[0, 0.95, 0, 1.0], [0, 1.85, 0, 0.92], [0, 2.6, 0, 0.62]],
  tiers: [[0, 0.8, 0, 1.25], [0, 1.75, 0, 0.95], [0, 2.55, 0, 0.66], [0, 3.15, 0, 0.36]],
  column: [[0, 0.75, 0, 0.72], [0, 1.55, 0, 0.74], [0, 2.35, 0, 0.7], [0, 3.1, 0, 0.56]],
});
export const CROWN_SHAPE_NAMES = Object.freeze(Object.keys(CROWN_SHAPES));
const TRUNK_H = Object.freeze({ round: 1.3, cloud: 1.2, egg: 1.1, tiers: 0.9, column: 0.8 });

function buildTree(view, tr, t, shadows) {
  const ops = [];
  const s = tr.s;
  const th = TRUNK_H[tr.shape] * s;
  box(ops, view, [tr.x - 0.2 * s, 0, tr.z - 0.2 * s], [tr.x + 0.2 * s, th + 0.4, tr.z + 0.2 * s], TRUNK, { top: false });
  const sway = 0.07 * Math.sin(1.7 * t + tr.phase);
  const col = CROWNS[tr.hue];
  const lobes = CROWN_SHAPES[tr.shape].map(([dx, dy, dz, r], k) => {
    const c = [tr.x + dx * s + sway * dy, th + dy * s, tr.z + dz * s];
    return { c, r: r * s, k, d: view.depth(c) };
  }).sort((a, b) => b.d - a.d);
  for (const L of lobes) {
    const [sx, sy] = view.P(...L.c);
    const rp = L.r * view.ppu(L.c);
    ops.push({ k: 'disc', x: sx, y: sy, rx: rp, ry: rp, c: col, ink: 1 });
    const dots = [];
    for (let q = 0; q < 4; q++) {
      const a = hash2d(tr.i, L.k * 7 + q, 71) * TAU;
      const rr = rp * (0.25 + 0.5 * hash2d(tr.i, L.k * 7 + q, 73));
      dots.push([sx + rr * Math.cos(a), sy + rr * Math.sin(a) * 0.9, Math.max(0.8, rp * 0.08), Math.max(0.8, rp * 0.08)]);
    }
    ops.push({ k: 'dots', d: dots, c: toneShade(col) });
    const hc = vec3.add(L.c, vec3.scale(SUN, L.r * 0.45));
    const [hx, hy] = view.P(...hc);
    const hr = rp * 0.52;
    ops.push({ k: 'disc', x: hx, y: hy, rx: hr, ry: hr, c: toneTop(mix(col, LIFT, 0.18)), ink: 0.8 });
  }
  const pts = [[tr.x, 0, tr.z]];
  for (const [dx, dy, dz, r] of CROWN_SHAPES[tr.shape]) {
    for (const [x, z] of ringXZ(tr.x + dx * s, tr.z + dz * s, r * s * 0.95, 10)) pts.push([x, th + dy * s, z]);
  }
  castShadow(shadows, pts);
  return { key: view.depth([tr.x, th + 1, tr.z]), pos: [tr.x, tr.z], ops };
}

// —— 远处的人：一根彩色身子、一颗头、两条腿，只走路 ——
function buildWalker(view, w, i) {
  const ops = [];
  const hip = [w.x, 0.52, w.z];
  const k = view.ppu(hip);
  const [hx, hy] = view.P(...hip);
  for (const side of [-1, 1]) {
    const foot = view.P(w.x + side * w.stride * 0.2 * w.dir, 0, w.z);
    ops.push({ k: 'stick', p: [[hx, hy], foot], w: 0.12 * k, c: INK });
  }
  const [sx, sy] = view.P(w.x, 1.02, w.z);
  ops.push({ k: 'stick', p: [[hx, hy - 0.05 * k], [sx, sy]], w: 0.4 * k, c: SHIRTS[i % SHIRTS.length] });
  const [ex, ey] = view.P(w.x, 1.32, w.z);
  ops.push({ k: 'disc', x: ex, y: ey, rx: 0.2 * k, ry: 0.2 * k, c: SKIN, ink: 0.8 });
  return { key: view.depth(hip), pos: [w.x, w.z], ops };
}

// —— 鲲：一块浮出水面的半个椭球，背上一道浅色折线和白斑；喷水的白团、甩起的尾鳍和一圈圈涟漪 ——
function buildKun(view, k) {
  const ops = [];
  const S = view.H / 720;
  const hx = Math.cos(k.head);
  const hz = Math.sin(k.head);
  const ax = -hz;
  const az = hx;
  const L = 4.6 * (0.7 + 0.3 * k.rise);
  const Wd = 1.7;
  const Hh = 1.9 * k.rise;
  const at = (s, a, y) => [k.x + hx * s + ax * a, SEA_Y + y, k.z + hz * s + az * a];
  for (let j = 0; j < 3; j++) {
    const age = k.age - j * 0.55;
    if (age <= 0 || age >= 2.4) continue;
    const r = 1.2 + 2.6 * age;
    const ring = [];
    for (let q = 0; q < 28; q++) {
      const a = (q / 28) * TAU;
      ring.push(at((L * 0.8 + r) * Math.cos(a), (Wd + r) * Math.sin(a), 0));
    }
    ops.push({ ...lineOp(view, ring, WHITE, 1.8 * S * (1 - age / 2.4) + 0.3, { closed: true }) });
  }
  if (k.tail > 0.01) {
    const base = -L * 0.95;
    const shape = [[-0.25, 0], [-1.65, 1.55], [-1.15, 2.0], [0, 1.25], [1.15, 2.0], [1.65, 1.55], [0.25, 0]];
    ops.push(polyOp(view, shape.map(([a, b]) => at(base, a * (0.6 + 0.4 * k.tail), b * k.tail)), KUN_BODY, { ink: 1 }));
  }
  if (Hh > 0.03) {
    const pts = [];
    for (let iu = 0; iu <= 5; iu++) {
      const u = (iu / 5) * (Math.PI / 2);
      for (let iv = 0; iv < 20; iv++) {
        const v = (iv / 20) * TAU;
        pts.push(view.P(...at(L * Math.cos(u) * Math.cos(v), Wd * Math.cos(u) * Math.sin(v), Hh * Math.sin(u))));
      }
    }
    const hull = hullXZ(pts);
    ops.push({ k: 'poly', p: hull, c: toneFor(KUN_BODY, [0, 1, 0]), ink: 1, glow: false, pool: false, only: null });
    const spine = [];
    for (let q = 0; q <= 10; q++) {
      const sN = -0.72 + (1.44 * q) / 10;
      spine.push(at(L * sN, (q % 2 ? 0.22 : -0.22) * Wd, Hh * Math.sqrt(Math.max(0, 1 - sN * sN)) * 0.97));
    }
    ops.push(lineOp(view, spine, KUN_SPINE, clamp(0.16 * view.ppu(at(0, 0, Hh)), 1, 5)));
    for (let q = 0; q < 6; q++) {
      const sN = -0.6 + 0.24 * q;
      const side = q % 2 ? 0.45 : -0.15;
      const p = at(L * sN, Wd * side, Hh * Math.sqrt(Math.max(0, 1 - sN * sN - side * side)) * 0.9);
      const [sx, sy] = view.P(...p);
      const r = 0.15 * view.ppu(p) * k.rise;
      ops.push({ k: 'disc', x: sx, y: sy, rx: r, ry: r * 0.7, c: WHITE, ink: 0 });
    }
    const eye = at(L * 0.72, Wd * 0.42, Hh * 0.5);
    const [ex, ey] = view.P(...eye);
    const er = 0.14 * view.ppu(eye) * k.rise;
    ops.push({ k: 'disc', x: ex, y: ey, rx: er, ry: er, c: INK, ink: 0 });
  }
  if (k.spout > 0 && k.spout < 1) {
    const hole = at(L * 0.5, 0, Hh);
    for (let j = 0; j < 7; j++) {
      const a = k.spout * 1.5 - j * 0.11;
      if (a <= 0 || a >= 1) continue;
      const p = [hole[0] + ax * 0.5 * a * (j % 2 ? 1 : -1), hole[1] + 3.4 * a, hole[2] + az * 0.5 * a * (j % 2 ? 1 : -1)];
      const [sx, sy] = view.P(...p);
      const r = view.ppu(p) * 0.72 * Math.sin(Math.PI * a) * (0.45 + 0.55 * a);
      if (r > 0.3) ops.push({ k: 'disc', x: sx, y: sy, rx: r, ry: r, c: WHITE, ink: 1 });
    }
  }
  return ops.length ? { key: view.depth([k.x, 0, k.z]), pos: [k.x, k.z], ops } : null;
}

/** 海鸥：宿在屋脊上是一颗白团，飞起来是一道压在墨线上的白色宽笔。飞起来的一律按白天上色。 */
function buildGulls(view, gulls) {
  return gulls.map((g) => {
    const ops = [];
    const p = [g.x, g.y, g.z];
    const k = view.ppu(p);
    const [x, y] = view.P(...p);
    if (g.perched) {
      ops.push({ k: 'disc', x, y: y - 0.16 * k, rx: 0.34 * k, ry: 0.22 * k, c: WHITE, ink: 0.8 });
      ops.push({ k: 'disc', x: x + 0.34 * k, y: y - 0.2 * k, rx: 0.08 * k, ry: 0.06 * k, c: GOLD, ink: 0 });
    } else {
      const s = 0.7 * k;
      const lift = g.flap * 0.45 * s;
      ops.push({ k: 'stick', p: [[x - s, y - lift], [x - s * 0.45, y - 0.22 * s], [x, y], [x + s * 0.45, y - 0.22 * s], [x + s, y - lift]], w: Math.max(1.4, 0.16 * k), c: WHITE });
    }
    return { pos: [g.x, g.z], day: !g.perched, ops };
  });
}

// —— 整帧几何：地面、影子、画家队列、空中 ——
const CLOUD_LOBES = Object.freeze([[0, 0, 5.2], [4.6, 1.2, 4.0], [-4.2, 0.8, 3.6], [1.4, -2.8, 3.4]]);

function buildShadowOp(view, shadows, st, pitch) {
  const polys = [];
  const dots = [];
  const seen = new Set();
  const rowH = pitch * 0.866;
  const addDots = (planeY, x0, x1, z0, z1, inside) => {
    for (let j = Math.floor(z0 / rowH); j * rowH <= z1; j++) {
      const z = j * rowH;
      const off = (j & 1) * pitch * 0.5;
      for (let i = Math.floor((x0 - off) / pitch); i * pitch + off <= x1; i++) {
        const x = i * pitch + off;
        const key = `${planeY}|${i}|${j}`;
        if (seen.has(key) || !inside(x, z)) continue;
        seen.add(key);
        const p = [x, planeY + 0.01, z];
        const r = 0.2 * pitch * view.ppu(p);
        if (r < 0.45) continue;
        const [sx, sy] = view.P(...p);
        dots.push([sx, sy, r, r * 0.6]);
      }
    }
  };
  for (const s of shadows) {
    if (s.hull.length < 3) continue;
    polys.push(s.hull.map(([x, z]) => view.P(x, s.y + 0.01, z)));
    const xs = s.hull.map((p) => p[0]);
    const zs = s.hull.map((p) => p[1]);
    addDots(s.y, Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs), (x, z) => insideHull(s.hull, x, z));
  }
  const cl = st.cloud;
  for (const [dx, dz, r] of CLOUD_LOBES) {
    const cx = cl.x + dx;
    const cz = cl.z + dz;
    polys.push(ringXZ(cx, cz, r, 30).map(([x, z]) => view.P(x, 0.01, z)));
    addDots(0, cx - r, cx + r, cz - r, cz + r, (x, z) => Math.hypot(x - cx, z - cz) < r);
  }
  return { k: 'shadow', polys, dots, only: 'day' };
}

export function buildScene(view, st, p) {
  const bd = groundBounds(view);
  const shadows = [];
  const items = [];
  for (const hs of HOUSES) items.push(buildHouse(view, hs, shadows));
  items.push(buildTower(view, st, shadows));
  items.push(buildLighthouse(view, shadows));
  items.push(...buildPiers(view, shadows));
  st.boats.forEach((pose, i) => items.push(buildBoat(view, i, pose, st.t, shadows)));
  for (const l of LAMPS) items.push(buildLamp(view, l, shadows));
  for (const tr of TREES) items.push(buildTree(view, tr, st.t, shadows));
  st.walkers.forEach((w, i) => items.push(buildWalker(view, w, i)));
  const kun = buildKun(view, st.kun);
  if (kun) items.push(kun);
  for (const puff of st.smoke) {
    const q = [puff.x, puff.y, puff.z];
    const [sx, sy] = view.P(...q);
    const r = puff.r * view.ppu(q);
    if (r > 0.4) items.push({ key: view.depth(q), pos: [puff.x, puff.z], ops: [{ k: 'disc', x: sx, y: sy, rx: r, ry: r, c: WHITE, ink: 0.9 }] });
  }
  items.sort((a, b) => b.key - a.key);
  return {
    ground: buildGround(view, st, bd),
    shade: buildShadowOp(view, shadows, st, p.shadeDotPitch),
    items,
    air: buildGulls(view, st.gulls),
  };
}

// —— 上色：同一批指令，夜、昼两套颜色 ——
function makePalette(night, p) {
  const lamp = parseHexColor(p.lampColor, [255, 199, 90]);
  const depth = p.nightDepth;
  return {
    night,
    color(o) {
      if (!night) return o.c;
      if (o.glow) return lamp;
      if (o.pool) return mix(nightOf(o.c, depth), lamp, 0.42);
      return nightOf(o.c, depth);
    },
  };
}

function trace(g, pts, closed) {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (closed) g.closePath();
}

function paintOps(g, ops, pal, inkW) {
  const ink = css(INK);
  for (const o of ops) {
    if (o.only === 'day' && pal.night) continue;
    if (o.only === 'night' && !pal.night) continue;
    switch (o.k) {
      case 'poly': {
        if (o.p.length < 3) break;
        g.beginPath();
        trace(g, o.p, true);
        g.fillStyle = css(pal.color(o));
        g.fill();
        if (o.ink > 0) {
          g.lineWidth = inkW * o.ink;
          g.strokeStyle = ink;
          g.stroke();
        }
        break;
      }
      case 'disc': {
        g.beginPath();
        g.ellipse(o.x, o.y, Math.max(0.3, o.rx), Math.max(0.3, o.ry), 0, 0, TAU);
        g.fillStyle = css(pal.color(o));
        g.fill();
        if (o.ink > 0) {
          g.lineWidth = inkW * o.ink;
          g.strokeStyle = ink;
          g.stroke();
        }
        break;
      }
      case 'line': {
        if (o.ink === true) {
          g.beginPath();
          trace(g, o.p, false);
          g.lineWidth = inkW;
          g.strokeStyle = ink;
          g.stroke();
          break;
        }
        g.beginPath();
        trace(g, o.p, o.closed);
        g.lineCap = 'round';
        g.lineWidth = o.w;
        g.strokeStyle = css(pal.color(o));
        g.stroke();
        break;
      }
      case 'dots': {
        if (!o.d.length) break;
        g.beginPath();
        for (const [x, y, rx, ry] of o.d) {
          g.moveTo(x + rx, y);
          g.ellipse(x, y, rx, ry, 0, 0, TAU);
        }
        g.fillStyle = css(pal.color(o));
        g.fill();
        break;
      }
      case 'stick': {
        g.beginPath();
        trace(g, o.p, false);
        g.lineCap = 'round';
        g.lineWidth = o.w + 2 * inkW;
        g.strokeStyle = ink;
        g.stroke();
        if (o.c !== INK) {
          g.lineWidth = o.w;
          g.strokeStyle = css(pal.color(o));
          g.stroke();
        }
        break;
      }
      case 'bell': {
        const s = o.s;
        g.save();
        g.translate(o.x, o.y);
        g.rotate(o.a);
        g.beginPath();
        g.moveTo(-0.42 * s, 0.7 * s);
        g.lineTo(0.42 * s, 0.7 * s);
        g.quadraticCurveTo(0.3 * s, 0.56 * s, 0.28 * s, 0.22 * s);
        g.quadraticCurveTo(0.26 * s, -0.04 * s, 0, -0.05 * s);
        g.quadraticCurveTo(-0.26 * s, -0.04 * s, -0.28 * s, 0.22 * s);
        g.quadraticCurveTo(-0.3 * s, 0.56 * s, -0.42 * s, 0.7 * s);
        g.closePath();
        g.fillStyle = css(pal.color(o));
        g.fill();
        g.lineWidth = inkW;
        g.strokeStyle = ink;
        g.stroke();
        g.beginPath();
        g.arc(0, 0.74 * s, 0.09 * s, 0, TAU);
        g.fillStyle = ink;
        g.fill();
        g.restore();
        break;
      }
      case 'shadow': {
        if (!o.polys.length) break;
        g.save();
        g.beginPath();
        for (const poly of o.polys) trace(g, poly, true);
        g.globalCompositeOperation = 'multiply';
        g.fillStyle = css(SHADE_MUL.map((v) => v * 255));
        g.fill('nonzero');
        g.globalCompositeOperation = 'source-over';
        g.clip('nonzero');
        g.beginPath();
        for (const [x, y, rx, ry] of o.dots) {
          g.moveTo(x + rx, y);
          g.ellipse(x, y, rx, ry, 0, 0, TAU);
        }
        g.fillStyle = 'rgba(255,255,255,0.34)';
        g.fill();
        g.restore();
        break;
      }
      default:
        break;
    }
  }
}

/**
 * 天光圈：地面先整块画夜色，再裁到圈里画白天（影子只在白天有）；
 * 房子、树、船这些立着的东西各按自己离钟楼多远整件换色，高处不会被地面上的圈切成两半。
 */
function paintScene(g, view, scene, st, p) {
  const inkW = p.inkPx * (view.H / 720);
  const night = makePalette(true, p);
  const day = makePalette(false, p);
  const r = st.wave.r;
  const allDay = r >= coverRadius(view);
  g.lineJoin = 'round';
  if (allDay) {
    paintOps(g, scene.ground, day, inkW);
    paintOps(g, [scene.shade], day, inkW);
  } else {
    paintOps(g, scene.ground, night, inkW);
    const ring = r > 0 ? clipNear(view, ringXZ(st.wave.x, st.wave.z, r, 120).map(([x, z]) => [x, 0, z])) : [];
    if (ring.length >= 3) {
      g.save();
      g.beginPath();
      trace(g, ring.map((q) => view.P(q[0], q[1], q[2])), true);
      g.clip();
      paintOps(g, scene.ground, day, inkW);
      paintOps(g, [scene.shade], day, inkW);
      g.restore();
    }
  }
  const palFor = (it) => (allDay || it.day || distToTower(it.pos[0], it.pos[1]) <= r ? day : night);
  for (const it of scene.items) paintOps(g, it.ops, palFor(it), inkW);
  for (const it of scene.air) paintOps(g, it.ops, palFor(it), inkW);
}

// —— 画框下的三行字：三个标记、标题、一句话、一行小数据；字跟着画框淡入淡出，从不移动 ——
function drawType(g, W, H, st) {
  const a = st.type;
  if (a <= 0.001) return;
  const S = H / 720;
  const cx = W / 2;
  g.save();
  g.globalAlpha = a;
  const my = 0.835 * H;
  g.fillStyle = css(CORAL);
  g.beginPath();
  g.arc(cx - 17 * S, my, 4.2 * S, 0, TAU);
  g.fill();
  g.fillStyle = css(GOLD);
  g.beginPath();
  g.moveTo(cx, my - 4.6 * S);
  g.lineTo(cx + 4.8 * S, my + 3.8 * S);
  g.lineTo(cx - 4.8 * S, my + 3.8 * S);
  g.closePath();
  g.fill();
  g.strokeStyle = css(COBALT);
  g.lineWidth = 1.9 * S;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.beginPath();
  for (let k = 0; k <= 4; k++) g[k ? 'lineTo' : 'moveTo'](cx + 11 * S + k * 3.4 * S, my + (k % 2 ? -3 : 3) * S);
  g.stroke();

  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillStyle = css(INK);
  const fBrush = `400 ${Math.round(27 * S)}px "MaShanZheng"`;
  const fTitle = `600 ${Math.round(19 * S)}px "NotoSansSC"`;
  g.font = fBrush;
  const wb = g.measureText(TITLE_BRUSH).width;
  g.font = fTitle;
  const wt = g.measureText(TITLE_SANS).width;
  const gap = 10 * S;
  const l1 = 0.876 * H;
  const x1 = cx - (wb + gap + wt) / 2;
  g.font = fBrush;
  g.fillText(TITLE_BRUSH, x1, l1 + 1 * S);
  g.font = fTitle;
  g.fillText(TITLE_SANS, x1 + wb + gap, l1);

  g.textAlign = 'center';
  g.font = `400 ${Math.round(14 * S)}px "NotoSansSC"`;
  g.fillStyle = css(TYPE_GREY);
  for (const c of st.captions) {
    g.globalAlpha = a * c.alpha;
    g.fillText(c.text, cx, 0.909 * H);
  }

  // 第三行：钟点和船数；数字逐格等宽，换数时不跳
  g.globalAlpha = a;
  g.fillStyle = css(DATA_GREY);
  const fNum = `400 ${Math.round(13 * S)}px "Barlow"`;
  const fZh = `400 ${Math.round(12 * S)}px "NotoSansSC"`;
  const cell = 7.6 * S;
  const mm = String(st.clock.m).padStart(2, '0');
  const segs = [
    { kind: 'num', s: `0${st.clock.h}:${mm}` },
    { kind: 'dot' },
    { kind: 'zh', s: '已回' },
    { kind: 'num', s: String(st.docked) },
    { kind: 'dot' },
    { kind: 'zh', s: '未回' },
    { kind: 'num', s: String(st.atSea) },
  ];
  g.font = fZh;
  const widths = segs.map((sg) => (sg.kind === 'num' ? sg.s.length * cell : sg.kind === 'dot' ? 18 * S : g.measureText(sg.s).width + 4 * S));
  let x = cx - widths.reduce((s, v) => s + v, 0) / 2;
  const l3 = 0.942 * H;
  segs.forEach((sg, i) => {
    if (sg.kind === 'num') {
      g.font = fNum;
      g.textAlign = 'center';
      [...sg.s].forEach((ch, k) => g.fillText(ch, x + (k + 0.5) * cell, l3));
    } else if (sg.kind === 'dot') {
      g.beginPath();
      g.arc(x + 9 * S, l3 - 4 * S, 1.3 * S, 0, TAU);
      g.fill();
    } else {
      g.font = fZh;
      g.textAlign = 'left';
      g.fillText(sg.s, x, l3);
    }
    x += widths[i];
  });
  g.restore();
}

/** 画一整帧（画框遮罩在 process() 里做）。 */
function drawFrame(g, W, H, st, p) {
  const view = makeView(st.cam, W, H);
  const scene = buildScene(view, st, p);
  g.fillStyle = css(PAPER);
  g.fillRect(0, 0, W, H);
  paintScene(g, view, scene, st, p);
  const top = Math.floor(TYPE_TOP * H);
  g.fillStyle = css(PAPER);
  g.fillRect(0, top, W, H - top);
  drawType(g, W, H, st);
}

/**
 * 画框遮罩：圆角框（边缘带固定的低频起伏）以外刷成纸色；边缘一圈按像素抛硬币，
 * 越往外越可能是纸，于是画面碎成颗粒散进纸里。颗粒每秒翻 12 次；字区（TYPE_TOP 以下）原样保留。
 */
export function grainFrame(rgba, w, h, open, step, bandPx) {
  const out = new Uint8ClampedArray(rgba);
  const S = h / 720;
  const top = Math.min(h, Math.floor(TYPE_TOP * h));
  const cx = FRAME_BOX.cx * w;
  const cy = FRAME_BOX.cy * h;
  const hw = FRAME_BOX.hw * w * open;
  const hh = FRAME_BOX.hh * h * open;
  const rad = Math.min(hw, hh, FRAME_BOX.r * h);
  const band = Math.max(1.2, bandPx * S);
  const wob = WOBBLE_PX * S * open;
  const reach = band + wob * 1.35;
  const seed = 7001 + step * 7919;
  for (let y = 0; y < top; y++) {
    const dy = Math.abs(y + 0.5 - cy) - (hh - rad);
    for (let x = 0; x < w; x++) {
      let d = Infinity;
      if (open > 0) {
        const dx = Math.abs(x + 0.5 - cx) - (hw - rad);
        d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - rad;
      }
      if (d < -reach) continue;
      if (d <= reach) {
        d += wob * (2 * valueNoise2d(x * 0.011, y * 0.011, 97) - 1) + 0.35 * wob * (2 * valueNoise2d(x * 0.05, y * 0.05, 131) - 1);
        if (d < -band) continue;
        if (d < band && hash2d(x, y, seed) >= smoothstep(-band, band, d)) continue;
      }
      const i = (y * w + x) * 4;
      out[i] = PAPER[0];
      out[i + 1] = PAPER[1];
      out[i + 2] = PAPER[2];
    }
  }
  return out;
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  const fps = rateOf(ctx);
  let frame = null;
  let sub = 0;
  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: true,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const t = clamp(frame / fps, 0, 10);
        return grainFrame(rgba, w, h, frameOpen(t), Math.floor(t * GRAIN_FPS + 1e-9), resolved.edgeGrainPx);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        drawFrame(ctx2d, W, H, st, st.params ?? resolved);
      },
    },
    dispose() {},
  };
}
