// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 backrooms 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/backrooms/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 黄廊手持录像：走廊场景（纯 JS 逐像素投射）+ 镜头（景深、光晕）+ 家用录像带机芯 + 点阵屏显。
// 场景与机芯都是纯函数，只有告示的字形借浏览器画布从仓库字体子集栅格一次。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { NOTICE, SHADOW, evaluate } from './evaluate.mjs';

// ---------------------------------------------------------------- 空间：2.4 m 网格上的隔断
export const CELL = 2.4;
export const CEIL = 2.7;
const GX0 = -8;
const GX1 = 8;
const GZ0 = -15;
const GZ1 = 3;
const NX = GX1 - GX0 + 1;
const NZ = GZ1 - GZ0 + 1;
const HALL_EDGE = -6; // iz <= -6 是走廊尽头的大厅
const SEED = 7723;

const wallsX = new Uint8Array((NX + 1) * NZ); // 竖线 x = (ix + 0.5) * CELL，ix ∈ [GX0-1, GX1]
const wallsZ = new Uint8Array(NX * (NZ + 1)); // 横线 z = (iz + 0.5) * CELL，iz ∈ [GZ0-1, GZ1]

function hasX(ix, iz) {
  if (ix < GX0 - 1 || ix > GX1 || iz < GZ0 || iz > GZ1) return 0;
  return wallsX[(iz - GZ0) * (NX + 1) + (ix - GX0 + 1)];
}
function hasZ(ix, iz) {
  if (ix < GX0 || ix > GX1 || iz < GZ0 - 1 || iz > GZ1) return 0;
  return wallsZ[(iz - GZ0 + 1) * NX + (ix - GX0)];
}

(function buildPlan() {
  const leftGaps = new Set([1, -3]);
  const rightGaps = new Set([2, -4]);
  for (let iz = GZ0; iz <= GZ1; iz++) {
    for (let ix = GX0 - 1; ix <= GX1; ix++) {
      let w = 0;
      if (ix === GX0 - 1 || ix === GX1) w = 1;
      else if (iz > HALL_EDGE && ix === -1) w = leftGaps.has(iz) ? 0 : 1;
      else if (iz > HALL_EDGE && ix === 0) w = rightGaps.has(iz) ? 0 : 1;
      else if (iz > HALL_EDGE) w = hash2d(ix, iz, SEED) < 0.3 ? 1 : 0;
      wallsX[(iz - GZ0) * (NX + 1) + (ix - GX0 + 1)] = w;
    }
  }
  for (let iz = GZ0 - 1; iz <= GZ1; iz++) {
    for (let ix = GX0; ix <= GX1; ix++) {
      let w = 0;
      if (iz === GZ0 - 1 || iz === GZ1) w = 1;
      else if (iz === HALL_EDGE) w = ix === 0 || Math.abs(ix) === 5 ? 0 : 1; // 大厅前墙，只在走廊口开门
      else if (iz > HALL_EDGE && ix !== 0) w = hash2d(ix, iz, SEED + 5) < 0.26 ? 1 : 0;
      wallsZ[(iz - GZ0 + 1) * NX + (ix - GX0)] = w;
    }
  }
}());

// ---------------------------------------------------------------- 灯：每格一盏嵌顶灯盘
const NCELL = NX * NZ;
const lampBase = new Float32Array(NCELL);
const lampTint = new Float32Array(NCELL * 3);
const lampFlicker = new Uint8Array(NCELL);
const cellOf = (ix, iz) => (iz - GZ0) * NX + (ix - GX0);
const AFTER_TEAR_DEAD = cellOf(0, -3);

(function buildLamps() {
  for (let iz = GZ0; iz <= GZ1; iz++) {
    for (let ix = GX0; ix <= GX1; ix++) {
      const k = cellOf(ix, iz);
      const h = hash2d(ix, iz, SEED + 11);
      let b = 1;
      if (iz <= HALL_EDGE && iz >= -12) b = 0; // 大厅近半成片死灯：影子只能出现在这里
      else if (iz <= -13) b = h < 0.25 ? 0 : 0.8; // 死灯区背后，大厅最深处还亮着一排灯
      else if (ix === 0 && iz === -5) b = 0.75;
      else if (h < 0.04) b = 0;
      lampBase[k] = b;
      lampFlicker[k] = (b > 0 && h > 0.97) || (ix === 0 && iz === -4) ? 1 : 0;
      const warm = hash2d(ix, iz, SEED + 23) - 0.5;
      const green = hash2d(ix, iz, SEED + 29);
      lampTint[k * 3] = 1 + 0.12 * warm;
      lampTint[k * 3 + 1] = 1 + 0.05 * green;
      lampTint[k * 3 + 2] = 1 - 0.14 * warm;
    }
  }
}());

/** 每帧的灯强与“局部光”（雾色、反弹光都跟它走）。 */
function lampField(st) {
  const li = new Float32Array(NCELL);
  const step = Math.floor(st.sceneT * 15);
  for (let k = 0; k < NCELL; k++) {
    let b = lampBase[k];
    if (lampFlicker[k] && hash1d(step + k * 131, SEED) < 0.2) b *= 0.12;
    if (st.extraDead && k === AFTER_TEAR_DEAD) b = 0;
    li[k] = b * st.lightMaster;
  }
  const local = new Float32Array(NCELL);
  for (let iz = GZ0; iz <= GZ1; iz++) {
    for (let ix = GX0; ix <= GX1; ix++) {
      let s = 2 * li[cellOf(ix, iz)];
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx || dz) && ix + dx >= GX0 && ix + dx <= GX1 && iz + dz >= GZ0 && iz + dz <= GZ1) s += li[cellOf(ix + dx, iz + dz)];
        }
      }
      local[cellOf(ix, iz)] = s / 10;
    }
  }
  return { li, local };
}

function localAt(local, x, z) {
  const ix = Math.round(x / CELL);
  const iz = Math.round(z / CELL);
  if (ix < GX0 || ix > GX1 || iz < GZ0 || iz > GZ1) return 0;
  return local[cellOf(ix, iz)];
}

// ---------------------------------------------------------------- 墙上的东西
/** 两张同样的告示：一张在停步处右墙，一张重复贴在走廊更深处左墙。 */
export const NOTICES = Object.freeze([
  Object.freeze({ edge: 0, iz: -1, dir: 1, zc: -2.4, yc: 1.38, w: 0.46, h: 0.6 }),
  Object.freeze({ edge: -1, iz: -4, dir: -1, zc: -9.6, yc: 1.38, w: 0.46, h: 0.6 }),
]);
/** 唯一的饱和色：大厅尽头墙上常亮的导航灯牌。 */
export const SIGN = Object.freeze({ x: 0, y: 2.05, z: (GZ0 - 0.5) * CELL, w: 1.1, h: 0.44 });

const NOTE_W = 300;
const NOTE_H = 392;
let noticeTex = null;

/** 用仓库思源黑体子集把告示栅格成一张贴图（只在有画布的宿主里做一次）。 */
function noticeTexture() {
  if (noticeTex) return noticeTex;
  const doc = globalThis.document;
  if (!doc) return null;
  const cv = doc.createElement('canvas');
  cv.width = NOTE_W;
  cv.height = NOTE_H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = 'rgb(214,202,164)';
  g.fillRect(0, 0, NOTE_W, NOTE_H);
  const grad = g.createRadialGradient(NOTE_W * 0.45, NOTE_H * 0.4, 40, NOTE_W * 0.5, NOTE_H * 0.5, NOTE_H * 0.75);
  grad.addColorStop(0, 'rgba(255,250,230,0.25)');
  grad.addColorStop(1, 'rgba(150,120,60,0.28)');
  g.fillStyle = grad;
  g.fillRect(0, 0, NOTE_W, NOTE_H);
  g.fillStyle = 'rgb(36,32,28)';
  g.textBaseline = 'alphabetic';
  g.font = '500 54px "NotoSansSC"';
  g.fillText(NOTICE.head, 26, 78);
  g.font = '400 30px "NotoSansSC"';
  g.fillText(NOTICE.sub, 28, 128);
  g.fillRect(26, 148, NOTE_W - 52, 3);
  g.font = '400 25px "NotoSansSC"';
  NOTICE.items.forEach((line, i) => g.fillText(line, 28, 200 + i * 50));
  g.fillRect(26, NOTE_H - 46, NOTE_W - 52, 1.5);
  // 两条胶带压角
  g.fillStyle = 'rgba(250,246,225,0.55)';
  g.save();
  g.translate(18, 14);
  g.rotate(-0.6);
  g.fillRect(-28, -9, 56, 18);
  g.restore();
  g.save();
  g.translate(NOTE_W - 18, 14);
  g.rotate(0.6);
  g.fillRect(-28, -9, 56, 18);
  g.restore();
  const px = g.getImageData(0, 0, NOTE_W, NOTE_H).data;
  const rgb = new Float32Array(NOTE_W * NOTE_H * 3);
  for (let i = 0, j = 0; i < px.length; i += 4, j += 3) {
    rgb[j] = px[i] / 255;
    rgb[j + 1] = px[i + 1] / 255;
    rgb[j + 2] = px[i + 2] / 255;
  }
  noticeTex = rgb;
  return noticeTex;
}

// ---------------------------------------------------------------- 材质
const CARPET_N = 128;
const CARPET_PERIOD = 3.2;
const carpetTile = (() => {
  const a = new Float32Array(CARPET_N * CARPET_N);
  const lattice = (x, y, cells, seed) => {
    const fx = x * cells;
    const fy = y * cells;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const ux = fx - x0;
    const uy = fy - y0;
    const sx = ux * ux * (3 - 2 * ux);
    const sy = uy * uy * (3 - 2 * uy);
    const h = (i, j) => hash2d(((i % cells) + cells) % cells, ((j % cells) + cells) % cells, seed);
    const top = h(x0, y0) + (h(x0 + 1, y0) - h(x0, y0)) * sx;
    const bot = h(x0, y0 + 1) + (h(x0 + 1, y0 + 1) - h(x0, y0 + 1)) * sx;
    return top + (bot - top) * sy;
  };
  for (let y = 0; y < CARPET_N; y++) {
    for (let x = 0; x < CARPET_N; x++) {
      const u = x / CARPET_N;
      const v = y / CARPET_N;
      a[y * CARPET_N + x] = 0.55 * lattice(u, v, 4, SEED + 41) + 0.33 * lattice(u, v, 16, SEED + 43) + 0.12 * hash2d(x, y, SEED + 47);
    }
  }
  return a;
})();

function carpetAt(x, z, scale) {
  const u = (((x / (CARPET_PERIOD * scale)) % 1 + 1) % 1) * CARPET_N;
  const v = (((z / (CARPET_PERIOD * scale)) % 1 + 1) % 1) * CARPET_N;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const x1 = (x0 + 1) % CARPET_N;
  const y1 = (y0 + 1) % CARPET_N;
  const a = carpetTile[y0 * CARPET_N + x0] + (carpetTile[y0 * CARPET_N + x1] - carpetTile[y0 * CARPET_N + x0]) * fx;
  const b = carpetTile[y1 * CARPET_N + x0] + (carpetTile[y1 * CARPET_N + x1] - carpetTile[y1 * CARPET_N + x0]) * fx;
  return a + (b - a) * fy;
}

const ALB = new Float32Array(3); // 材质输出暂存

function carpet(x, z) {
  const n = carpetAt(x, z, 1);
  const damp = carpetAt(x + 7.3, z - 3.1, 3.4);
  const wet = 1 - 0.3 * smoothstep(0.5, 0.72, damp);
  const m = (0.86 + 0.22 * n) * wet;
  ALB[0] = 0.52 * m;
  ALB[1] = 0.43 * m;
  ALB[2] = 0.18 * m;
}

/** 墙纸：宽窄两道竖纹 + 一列小点；fp 是一个像素在墙面上的宽度（米），花纹细过像素就淡掉免得摩尔纹。 */
function wallpaper(u, y, seg, tint, fp) {
  const s = ((u / 0.12) % 1 + 1) % 1;
  const kStripe = clamp(1.4 - fp / 0.05, 0, 1);
  let m = 1 - kStripe * (s < 0.3 ? 0.12 : (s > 0.62 && s < 0.67 ? 0.06 : 0)) - (1 - kStripe) * 0.04;
  const kDot = clamp(1.4 - fp / 0.03, 0, 1);
  const du = (((u / 0.24) % 1) + 1) % 1 - 0.73;
  const dv = (((y / 0.2) % 1) + 1) % 1 - 0.5;
  if (du * du * 30 + dv * dv * 10 < 0.12) m *= 1 - 0.07 * kDot;
  const roll = Math.floor(u / 0.53);
  m *= 0.93 + 0.1 * hash1d(roll + seg * 977, SEED + 3);
  let r = tint[0] * m;
  let g = tint[1] * m;
  let b = tint[2] * m;
  const sh = hash1d(seg, SEED + 7);
  if (sh < 0.32) {
    const top = 0.18 + 0.24 * hash1d(seg, SEED + 9) + 0.04 * Math.sin(u * 3.1 + seg);
    if (y < top) { r *= 0.84; g *= 0.8; b *= 0.72; }
    if (Math.abs(y - top) < 0.012) { r *= 0.78; g *= 0.76; b *= 0.74; }
  }
  if (y > 2.32) {
    const q = clamp((y - 2.32) / 0.38, 0, 1);
    r *= 1 - 0.1 * q;
    g *= 1 - 0.16 * q;
    b *= 1 - 0.3 * q;
  }
  if (y < 0.1) { r = 0.3; g = 0.23; b = 0.14; }
  const ao = (1 - 0.32 * Math.exp(-y / 0.1)) * (1 - 0.26 * Math.exp(-(CEIL - y) / 0.1));
  ALB[0] = r * ao;
  ALB[1] = g * ao;
  ALB[2] = b * ao;
}

function sampleNotice(u, v) {
  const tex = noticeTex;
  if (!tex) {
    ALB[0] = 0.86; ALB[1] = 0.83; ALB[2] = 0.68;
    return;
  }
  const x = clamp(Math.floor(u * NOTE_W), 0, NOTE_W - 1);
  const y = clamp(Math.floor(v * NOTE_H), 0, NOTE_H - 1);
  const j = (y * NOTE_W + x) * 3;
  ALB[0] = tex[j]; ALB[1] = tex[j + 1]; ALB[2] = tex[j + 2];
}

/** 导航灯牌的图形：向前的箭头和三道浪。返回 1 = 发光底，0 = 暗的图形，-1 = 边框。 */
function signFace(u, v) {
  if (u < 0.035 || u > 0.965 || v < 0.07 || v > 0.93) return -1;
  const ax = Math.abs(u - 0.19);
  if (v > 0.36 && v < 0.84 && ax < 0.032) return 0;
  if (v > 0.14 && v <= 0.42 && ax < (v - 0.14) * 0.42) return 0;
  if (u > 0.38 && u < 0.92) {
    for (const v0 of [0.3, 0.52, 0.74]) if (Math.abs(v - v0 - 0.055 * Math.sin(u * 26)) < 0.045) return 0;
  }
  return 1;
}

/** 远处那条鲲的侧影（u 沿身长 -0.5..0.5，头朝 +u；v 以身长为单位）。返回覆盖度 0..1。 */
export function shadowMask(u, v, phase) {
  const s = 0.5 - u;
  if (s < 0 || s > 1) return 0;
  const c = 0.03 * Math.pow(s, 1.6) * Math.sin(2 * Math.PI * (0.9 * s - phase));
  const dv = v - c;
  const half = s < 0.1 ? 0.105 * Math.sqrt(s / 0.1) : 0.105 * (1 - 0.8 * smoothstep(0.3, 0.86, s));
  const lim = dv < 0 ? half * 1.15 : half;
  let cov = smoothstep(-0.004, 0.004, lim - Math.abs(dv));
  if (s > 0.8) {
    // 竖直的叉尾：外缘向后张开，末端切一道 V 口
    const outer = 0.02 + (s - 0.8) * 0.85;
    const notch = Math.max(0, (s - 0.9) * 1.5);
    const a = Math.abs(dv);
    cov = Math.max(cov, smoothstep(-0.004, 0.004, outer - a) * smoothstep(-0.004, 0.004, a - notch));
  }
  if (s > 0.24 && s < 0.38) {
    const depth = 0.075 * (1 - (s - 0.24) / 0.14);
    const top = -half * 1.15;
    if (dv < top && dv > top - depth) cov = 1;
  }
  return cov;
}

// ---------------------------------------------------------------- 投射
const HIT = { t: 0, kind: 0, ex: 0, ez: 0 };

function castRay(ox, oy, oz, dx, dy, dz, tLimit) {
  let tPlane = tLimit;
  let kind = 0;
  if (dy < -1e-7) {
    const tf = -oy / dy;
    if (tf < tPlane) { tPlane = tf; kind = 1; }
  } else if (dy > 1e-7) {
    const tc = (CEIL - oy) / dy;
    if (tc < tPlane) { tPlane = tc; kind = 2; }
  }
  let ix = Math.round(ox / CELL);
  let iz = Math.round(oz / CELL);
  const sx = dx > 0 ? 1 : -1;
  const sz = dz > 0 ? 1 : -1;
  const adx = Math.abs(dx);
  const adz = Math.abs(dz);
  let tx = adx > 1e-9 ? ((ix + 0.5 * sx) * CELL - ox) / dx : Infinity;
  let tz = adz > 1e-9 ? ((iz + 0.5 * sz) * CELL - oz) / dz : Infinity;
  const stepX = adx > 1e-9 ? CELL / adx : Infinity;
  const stepZ = adz > 1e-9 ? CELL / adz : Infinity;
  for (let guard = 0; guard < 120; guard++) {
    if (tx < tz) {
      if (tx >= tPlane) break;
      const e = sx > 0 ? ix : ix - 1;
      if (hasX(e, iz)) { HIT.t = tx; HIT.kind = 3; HIT.ex = e; HIT.ez = iz; return HIT; }
      ix += sx;
      tx += stepX;
    } else {
      if (tz >= tPlane) break;
      const e = sz > 0 ? iz : iz - 1;
      if (hasZ(ix, e)) { HIT.t = tz; HIT.kind = 4; HIT.ex = ix; HIT.ez = e; return HIT; }
      iz += sz;
      tz += stepZ;
    }
  }
  HIT.t = tPlane;
  HIT.kind = kind;
  return HIT;
}

const LIT = new Float32Array(3);
const LAMP_Y = 2.66;

/** 平光：最近 3×3 盏灯的发光余弦 × 朗伯 / (d² + 0.45)，不算遮挡。 */
function illuminate(li, px, py, pz, nx, ny, nz, signal) {
  const cx = Math.round(px / CELL);
  const cz = Math.round(pz / CELL);
  let r = 0;
  let g = 0;
  let b = 0;
  for (let dz = -1; dz <= 1; dz++) {
    const iz = cz + dz;
    if (iz < GZ0 || iz > GZ1) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const ix = cx + dx;
      if (ix < GX0 || ix > GX1) continue;
      const k = cellOf(ix, iz);
      const I = li[k];
      if (I <= 0) continue;
      const vx = ix * CELL - px;
      const vy = LAMP_Y - py;
      const vz = iz * CELL - pz;
      const d2 = vx * vx + vy * vy + vz * vz;
      const inv = 1 / Math.sqrt(d2);
      const lam = (nx * vx + ny * vy + nz * vz) * inv;
      if (lam <= 0 || vy <= 0) continue;
      const w = (I * vy * inv * lam) / (d2 + 0.45);
      r += w * lampTint[k * 3];
      g += w * lampTint[k * 3 + 1];
      b += w * lampTint[k * 3 + 2];
    }
  }
  r *= 2.4; g *= 2.4; b *= 2.4;
  if (pz < SIGN.z + 7) {
    const vx = SIGN.x - px;
    const vy = SIGN.y - py;
    const vz = SIGN.z + 0.1 - pz;
    const d2 = vx * vx + vy * vy + vz * vz;
    const inv = 1 / Math.sqrt(d2);
    const lam = (nx * vx + ny * vy + nz * vz) * inv;
    const em = -vz * inv;
    if (lam > 0 && em > 0) {
      const w = (1.5 * lam * em) / (d2 + 0.6);
      r += w * signal[0]; g += w * signal[1]; b += w * signal[2];
    }
  }
  LIT[0] = r; LIT[1] = g; LIT[2] = b;
}

const FOG = [0.66, 0.6, 0.38];
const FOG_LEN = 30;
const SIGN_EMIT = 3.4;
const PANEL_EMIT = 3.1;

/** 相机基：偏航 / 俯仰 / 横滚，竖直视场角（度）。 */
export function cameraBasis(pose) {
  const cp = Math.cos(pose.pitch);
  const fwd = [Math.sin(pose.yaw) * cp, Math.sin(pose.pitch), -Math.cos(pose.yaw) * cp];
  const right0 = [Math.cos(pose.yaw), 0, Math.sin(pose.yaw)];
  const up0 = vec3.cross(right0, fwd);
  const cr = Math.cos(pose.roll);
  const sr = Math.sin(pose.roll);
  const right = vec3.add(vec3.scale(right0, cr), vec3.scale(up0, sr));
  const up = vec3.sub(vec3.scale(up0, cr), vec3.scale(right0, sr));
  return { fwd, right, up, tanH: Math.tan((pose.fov * Math.PI) / 360) };
}

/** 渲染走廊场景到高动态缓冲（rw×rh×3）与深度（米）。纯函数。 */
export function traceScene(st, rw, rh) {
  const prm = st.params;
  const wallC = parseHexColor(prm.wallTint, [203, 180, 95]).map((c) => c / 255);
  const signal = parseHexColor(prm.signalColor, [37, 226, 122]).map((c) => c / 255);
  const { li, local } = lampField(st);
  const pose = st.pose;
  const { fwd, right, up, tanH } = cameraBasis(pose);
  const aspect = rw / rh;
  const ox = pose.x;
  const oy = pose.y;
  const oz = pose.z;
  const hdr = new Float32Array(rw * rh * 3);
  const depth = new Float32Array(rw * rh);
  const pixAng = (2 * tanH) / rh;

  // 影子的广告牌：竖直、正对镜头水平朝向
  const sh = st.shadow;
  const hasShadow = sh.on > 0.001;
  const hl = Math.hypot(fwd[0], fwd[2]) || 1;
  const nKx = -fwd[0] / hl;
  const nKz = -fwd[2] / hl;
  const rKx = nKz; // 广告牌的右手方向 = 镜头的水平右方
  const rKz = -nKx;
  const Kx = sh.x;
  const Kz = SHADOW.z;

  for (let y = 0; y < rh; y++) {
    const sy = (1 - (2 * (y + 0.5)) / rh) * tanH;
    for (let x = 0; x < rw; x++) {
      const sx = ((2 * (x + 0.5)) / rw - 1) * tanH * aspect;
      let dx = right[0] * sx + up[0] * sy + fwd[0];
      let dy = right[1] * sx + up[1] * sy + fwd[1];
      let dz = right[2] * sx + up[2] * sy + fwd[2];
      const il = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
      dx *= il; dy *= il; dz *= il;
      const hit = castRay(ox, oy, oz, dx, dy, dz, 70);
      const t = hit.t;
      const px = ox + dx * t;
      const py = oy + dy * t;
      const pz = oz + dz * t;
      let r = 0;
      let g = 0;
      let b = 0;
      let emissive = 0;
      if (hit.kind === 1) {
        carpet(px, pz);
        const cx = Math.round(px / CELL);
        const cz = Math.round(pz / CELL);
        const lx = px - cx * CELL;
        const lz = pz - cz * CELL;
        let dmin = 9;
        if (hasX(cx - 1, cz)) dmin = Math.min(dmin, lx + CELL / 2);
        if (hasX(cx, cz)) dmin = Math.min(dmin, CELL / 2 - lx);
        if (hasZ(cx, cz - 1)) dmin = Math.min(dmin, lz + CELL / 2);
        if (hasZ(cx, cz)) dmin = Math.min(dmin, CELL / 2 - lz);
        const ao = 1 - 0.42 * Math.exp(-dmin / 0.16);
        illuminate(li, px, py, pz, 0, 1, 0, signal);
        const amb = 0.3 * localAt(local, px, pz);
        r = ALB[0] * (LIT[0] + amb) * ao;
        g = ALB[1] * (LIT[1] + amb) * ao;
        b = ALB[2] * (LIT[2] + amb) * ao;
      } else if (hit.kind === 2) {
        const cx = Math.round(px / CELL);
        const cz = Math.round(pz / CELL);
        const lx = px - cx * CELL;
        const lz = pz - cz * CELL;
        const k = cx >= GX0 && cx <= GX1 && cz >= GZ0 && cz <= GZ1 ? cellOf(cx, cz) : -1;
        const amb = 0.66 * localAt(local, px, pz);
        if (k >= 0 && Math.abs(lx) < 0.6 && Math.abs(lz) < 0.3) {
          const I = li[k];
          const kp = clamp(1.4 - (t * pixAng) / Math.max(0.1, Math.abs(dy)) / 0.03, 0, 1);
          const prism = 0.96 + kp * 0.04 * ((((Math.floor(lx * 40) + Math.floor(lz * 40)) & 1) * 2) - 1);
          const bug = hash2d(Math.floor(lx * 30), Math.floor(lz * 30), k) > 0.985 ? 0.35 : 1;
          if (I > 0.02) {
            const e = PANEL_EMIT * I * prism * bug;
            r = e * lampTint[k * 3]; g = e * lampTint[k * 3 + 1]; b = e * lampTint[k * 3 + 2];
            emissive = 1;
          } else {
            r = g = b = 0.42 * amb * prism;
          }
          if (Math.abs(lx) > 0.57 || Math.abs(lz) > 0.27) { r *= 0.5; g *= 0.5; b *= 0.5; }
        } else {
          const tx = Math.floor(px / 0.6);
          const tz = Math.floor(pz / 1.2);
          const fx = px / 0.6 - tx;
          const fz = pz / 1.2 - tz;
          let ar = 0.8;
          let ag = 0.78;
          let ab = 0.68;
          const th = hash2d(tx, tz, SEED + 61);
          if (th < 0.006) { ar = ag = ab = 0.03; }
          else if (th < 0.045) { ag *= 0.9; ab *= 0.66; }
          if (fx < 0.03 || fz < 0.015) { ar *= 1.05; ag *= 1.05; ab *= 1.05; }
          let dmin = 9;
          if (hasX(cx - 1, cz)) dmin = Math.min(dmin, lx + CELL / 2);
          if (hasX(cx, cz)) dmin = Math.min(dmin, CELL / 2 - lx);
          if (hasZ(cx, cz - 1)) dmin = Math.min(dmin, lz + CELL / 2);
          if (hasZ(cx, cz)) dmin = Math.min(dmin, CELL / 2 - lz);
          const ao = 1 - 0.3 * Math.exp(-dmin / 0.16);
          r = ar * amb * ao; g = ag * amb * ao; b = ab * amb * ao;
        }
      } else if (hit.kind === 3 || hit.kind === 4) {
        const alongX = hit.kind === 4;
        const along = alongX ? px : pz;
        const nx = alongX ? 0 : -Math.sign(dx);
        const nz = alongX ? -Math.sign(dz) : 0;
        const seg = alongX ? hit.ez * 131 + hit.ex * 7 + 5000 : hit.ex * 131 + hit.ez * 7;
        const inc = Math.max(0.12, Math.abs(alongX ? dz : dx));
        wallpaper(along, py, seg, wallC, (t * pixAng) / inc);
        // 隔断端头：没有接续的那一端压一道暗边，读出板厚
        const cell = alongX ? hit.ex : hit.ez;
        const lc = along - cell * CELL;
        const next = alongX ? hasZ(cell + 1, hit.ez) : hasX(hit.ex, cell + 1);
        const prev = alongX ? hasZ(cell - 1, hit.ez) : hasX(hit.ex, cell - 1);
        if ((!next && lc > CELL / 2 - 0.07) || (!prev && lc < -CELL / 2 + 0.07)) {
          ALB[0] *= 0.62; ALB[1] *= 0.62; ALB[2] *= 0.62;
        }
        let sign = -2;
        if (!alongX) {
          for (const n of NOTICES) {
            if (n.edge !== hit.ex || n.iz !== hit.ez || Math.sign(dx) !== n.dir) continue;
            const u = (n.dir > 0 ? pz - n.zc : n.zc - pz) / n.w + 0.5;
            const v = (n.yc - py) / n.h + 0.5;
            if (u >= 0 && u <= 1 && v >= 0 && v <= 1) sampleNotice(u, v);
            else if (u > 1 && u < 1 + 0.05 && v > 0.04 && v < 1.04) { ALB[0] *= 0.72; ALB[1] *= 0.72; ALB[2] *= 0.72; }
            else if (v > 1 && v < 1.03 && u > 0.04 && u < 1.04) { ALB[0] *= 0.72; ALB[1] *= 0.72; ALB[2] *= 0.72; }
          }
        } else if (hit.ez === GZ0 - 1 && dz < 0) {
          const u = (px - SIGN.x) / SIGN.w + 0.5;
          const v = (SIGN.y - py) / SIGN.h + 0.5;
          if (u >= 0 && u <= 1 && v >= 0 && v <= 1) sign = signFace(u, v);
        }
        if (sign === 1) {
          r = signal[0] * SIGN_EMIT; g = signal[1] * SIGN_EMIT; b = signal[2] * SIGN_EMIT;
          emissive = 2;
        } else if (sign === 0 || sign === -1) {
          const e = sign === 0 ? 0.35 : 0.06;
          r = signal[0] * e; g = signal[1] * e; b = signal[2] * e + 0.01;
        } else {
          illuminate(li, px, py, pz, nx, 0, nz, signal);
          const amb = 0.3 * localAt(local, px - nx * 0.3, pz - nz * 0.3);
          r = ALB[0] * (LIT[0] + amb);
          g = ALB[1] * (LIT[1] + amb);
          b = ALB[2] * (LIT[2] + amb);
        }
      }

      // 雾跟着局部灯光走：死灯区的雾也是暗的，远处沉进黑里。
      const fl = 0.5 * (localAt(local, px, pz) + localAt(local, ox + dx * t * 0.6, oz + dz * t * 0.6));
      let dist = t;
      if (hit.kind === 0) {
        r = FOG[0] * 0.15 * fl; g = FOG[1] * 0.15 * fl; b = FOG[2] * 0.15 * fl;
      } else {
        const f = 1 - Math.exp(-t / FOG_LEN);
        const keep = emissive === 2 ? 1 - 0.45 * f : emissive ? 1 - 0.85 * f : 1 - f;
        r = r * keep + FOG[0] * fl * f;
        g = g * keep + FOG[1] * fl * f;
        b = b * keep + FOG[2] * fl * f;
      }

      if (hasShadow) {
        const den = dx * nKx + dz * nKz;
        if (den < -1e-6) {
          const tk = ((Kx - ox) * nKx + (Kz - oz) * nKz) / den;
          if (tk > 0 && tk < t) {
            const qx = ox + dx * tk;
            const qy = oy + dy * tk;
            const qz = oz + dz * tk;
            const u = ((qx - Kx) * rKx + (qz - Kz) * rKz) / SHADOW.length;
            const v = (qy - SHADOW.y) / SHADOW.length;
            const cov = shadowMask(u, v, sh.phase) * sh.on;
            if (cov > 0) {
              const f = 1 - Math.exp(-tk / FOG_LEN);
              const flk = 0.3 * localAt(local, qx, qz); // 影子比身后更暗：一块灯光里的洞
              const sr = 0.012 * (1 - f) + FOG[0] * flk * f;
              const sg = 0.013 * (1 - f) + FOG[1] * flk * f;
              const sb = 0.012 * (1 - f) + FOG[2] * flk * f;
              r += (sr - r) * cov; g += (sg - g) * cov; b += (sb - b) * cov;
              if (cov > 0.5) dist = tk;
            }
          }
        }
      }

      const o = (y * rw + x) * 3;
      hdr[o] = r; hdr[o + 1] = g; hdr[o + 2] = b;
      depth[y * rw + x] = dist;
    }
  }
  return { hdr, depth };
}

// ---------------------------------------------------------------- 镜头：景深、光晕、压高光
function boxBlurRgb(src, w, h, r) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += src[(y * w + clamp(i, 0, w - 1)) * 3 + c];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + c] = s * inv;
        s += src[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - src[(y * w + Math.max(0, x - r)) * 3 + c];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let i = -r; i <= r; i++) s += tmp[(clamp(i, 0, h - 1) * w + x) * 3 + c];
      for (let y = 0; y < h; y++) {
        out[(y * w + x) * 3 + c] = s * inv;
        s += tmp[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - tmp[(Math.max(0, y - r) * w + x) * 3 + c];
      }
    }
  }
  return out;
}

/** 景深（弥散圈按屈光度差）+ 高光溢出 + 软压肩，输出 8 位 RGBA。 */
export function lensPass(scene, st, rw, rh) {
  const { hdr, depth } = scene;
  const sc = rw / 480;
  const r1 = Math.max(1, Math.round(1.2 * sc));
  const r2 = Math.max(2, Math.round(3.6 * sc));
  const b1 = boxBlurRgb(boxBlurRgb(hdr, rw, rh, r1), rw, rh, r1);
  const b2 = boxBlurRgb(boxBlurRgb(b1, rw, rh, r2), rw, rh, r2);
  const invF = 1 / Math.max(0.2, st.focus);
  const lens = new Float32Array(hdr.length);
  for (let i = 0, p = 0; p < depth.length; p++, i += 3) {
    const coc = 6 * st.aperture * Math.abs(1 / Math.max(0.2, depth[p]) - invF);
    for (let c = 0; c < 3; c++) {
      const v = coc < 1 ? hdr[i + c] + (b1[i + c] - hdr[i + c]) * coc : b1[i + c] + (b2[i + c] - b1[i + c]) * Math.min(1, (coc - 1) / 3);
      lens[i + c] = v;
    }
  }
  const bright = new Float32Array(lens.length);
  for (let i = 0; i < lens.length; i++) bright[i] = Math.max(0, lens[i] - 1.05);
  const rb = Math.max(2, Math.round(5 * sc));
  const glow = boxBlurRgb(boxBlurRgb(bright, rw, rh, rb), rw, rh, rb);
  const out = new Uint8ClampedArray(rw * rh * 4);
  for (let i = 0, j = 0; i < lens.length; i += 3, j += 4) {
    for (let c = 0; c < 3; c++) {
      let v = lens[i + c] + 0.55 * glow[i + c];
      if (v > 0.75) v = 0.75 + 0.25 * (1 - Math.exp(-(v - 0.75) * 3));
      out[j + c] = Math.round(clamp(v, 0, 1) * 255);
    }
    out[j + 3] = 255;
  }
  return out;
}

/** 场景整套：投射 → 镜头，返回 rw×rh 的 8 位 RGBA（不含机芯）。 */
export function renderSceneRgba(st, rw, rh) {
  return lensPass(traceScene(st, rw, rh), st, rw, rh);
}

// ---------------------------------------------------------------- 屏显点阵（5×7，卡内手绘）
const GLYPH_ROWS = {
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '..##.', '.#...', '#....', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['..##.', '.#...', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '.#...', '.#...', '.#...'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '...#.', '.##..'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  C: ['.###.', '#...#', '#....', '#....', '#....', '#...#', '.###.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  I: ['.###.', '..#..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'],
  S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  '.': ['.....', '.....', '.....', '.....', '.....', '.##..', '.##..'],
  ':': ['.....', '.##..', '.##..', '.....', '.##..', '.##..', '.....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};
/** 屏显字形表：字符 → 7 行 5 列的点。 */
export const OSD_GLYPHS = new Map(Object.entries(GLYPH_ROWS).map(([ch, rows]) => [ch, rows.map((row) => [...row].map((c) => c === '#'))]));

function stampOsd(out, w, h, x0, ww, st) {
  const osd = st.osd;
  const s = Math.max(1, Math.round((4 * h) / 720));
  const mask = new Uint8Array(w * h); // 1 白字，2 红点
  const lit = [];
  const put = (px, py, val) => {
    for (let yy = 0; yy < s; yy++) {
      const ry = py + yy;
      if (ry < 0 || ry >= h) continue;
      for (let xx = 0; xx < s; xx++) {
        const rx = px + xx;
        if (rx < x0 || rx >= x0 + ww) continue;
        const i = ry * w + rx;
        if (!mask[i]) lit.push(i);
        mask[i] = val;
      }
    }
  };
  const text = (str, gx, gy, mul = 1) => {
    let cx = gx;
    for (const ch of str) {
      const rows = OSD_GLYPHS.get(ch);
      if (rows) {
        for (let ry = 0; ry < 7; ry++) {
          for (let rx = 0; rx < 5; rx++) {
            if (!rows[ry][rx]) continue;
            for (let my = 0; my < mul; my++) for (let mx = 0; mx < mul; mx++) put(cx + (rx * mul + mx) * s, gy + (ry * mul + my) * s, 1);
          }
        }
      }
      cx += 6 * mul * s;
    }
  };
  const width = (str, mul = 1) => (str.length * 6 - 1) * mul * s;

  const top = Math.round(h * 0.075);
  const left = x0 + Math.round(ww * 0.075);
  if (osd.rec) {
    const rad = 3.4 * s;
    const cx = left + rad;
    const cy = top + 3.5 * s;
    for (let py = Math.floor(cy - rad); py <= cy + rad; py++) {
      for (let px = Math.floor(cx - rad); px <= cx + rad; px++) {
        if ((px + 0.5 - cx) ** 2 + (py + 0.5 - cy) ** 2 <= rad * rad && px >= x0 && px < x0 + ww && py >= 0 && py < h) {
          const i = py * w + px;
          if (!mask[i]) lit.push(i);
          mask[i] = 2;
        }
      }
    }
    text('REC', Math.round(cx + rad + 2 * s), top);
  }
  if (osd.batteryVisible) {
    const bx = x0 + Math.round(ww * 0.925) - 18 * s;
    for (let ry = 0; ry < 8; ry++) {
      for (let rx = 0; rx < 16; rx++) {
        const edge = ry === 0 || ry === 7 || rx === 0 || rx === 15;
        const slot = rx >= 2 && rx <= 13 && ry >= 2 && ry <= 5 && (rx - 2) % 4 !== 3 && Math.floor((rx - 2) / 4) < osd.bars;
        if (edge || slot) put(bx + rx * s, top + ry * s, 1);
      }
    }
    for (let ry = 2; ry <= 5; ry++) for (let rx = 16; rx <= 17; rx++) put(bx + rx * s, top + ry * s, 1);
  }
  if (osd.rec) {
    const rx = x0 + Math.round(ww * 0.925);
    text(osd.clock, rx - width(osd.clock), Math.round(h * 0.8));
    text(osd.date, rx - width(osd.date), Math.round(h * 0.8) + 11 * s);
  }
  if (osd.titleLines.length) {
    let left2 = osd.titleTyped;
    osd.titleLines.forEach((line, i) => {
      const shown = line.slice(0, Math.max(0, left2));
      left2 -= line.length;
      if (shown) text(shown, x0 + Math.round((ww - width(line, 2)) / 2), Math.round(h * 0.31) + i * 20 * s, 2);
    });
  }
  // 黑色描边：点阵外扩一圈
  const ring = Math.max(1, Math.round(s * 0.6));
  for (const i of lit) {
    const py = Math.floor(i / w);
    const px = i - py * w;
    for (let dy = -ring; dy <= ring; dy++) {
      const yy = py + dy;
      if (yy < 0 || yy >= h) continue;
      for (let dx = -ring; dx <= ring; dx++) {
        const xx = px + dx;
        if (xx < x0 || xx >= x0 + ww) continue;
        const j = yy * w + xx;
        if (!mask[j]) mask[j] = 3;
      }
    }
  }
  for (const i of lit) {
    const o = i * 4;
    if (mask[i] === 2) { out[o] = 226; out[o + 1] = 32; out[o + 2] = 26; } else { out[o] = 242; out[o + 1] = 242; out[o + 2] = 236; }
  }
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 3) { const o = i * 4; out[o] = 8; out[o + 1] = 8; out[o + 2] = 8; }
  }
}

// ---------------------------------------------------------------- 录像带机芯
function rowBox(a, w, h, r) {
  if (r < 1) return;
  const row = new Float32Array(w);
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let s = 0;
    for (let i = -r; i <= r; i++) s += a[o + clamp(i, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      row[x] = s * inv;
      s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
    }
    a.set(row, o);
  }
}

/** 4:3 窗口（左右黑边）在整幅里的位置。 */
export function tapeWindow(w, h) {
  const ww = Math.min(w, Math.round((h * 4) / 3));
  return { x0: (w - ww) >> 1, ww };
}

/** 把任意画面过一遍家用录像带机芯，再压上屏显。纯函数，不改输入。 */
export function tapePass(src, w, h, st, prm) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  const { x0, ww } = tapeWindow(w, h);
  const k = h / 720;
  const wear = prm.tapeWear;
  const tf = st.tapeFrame;
  if (st.blank) {
    // 没录上的带子：黑底上零星的白道
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < ww; x++) {
        const n = hash2d(Math.floor((x + y * 13) / 5), y, tf * 3 + 1);
        if (n > 0.9975) { const o = (y * w + x0 + x) * 4; out[o] = out[o + 1] = out[o + 2] = 70; }
      }
    }
    return out;
  }

  // 每行水平偏移：时基抖动 + 底部磁头切换带 + 跟踪撕裂
  const off = new Float32Array(h);
  const rowNoise = new Float32Array(h);
  const headRows = Math.max(1, Math.round(h * 0.014));
  const jit = (0.12 + 0.3 * wear) * k;
  for (let y = 0; y < h; y++) {
    off[y] = jit * (0.7 * Math.sin(y * 0.021 + tf * 0.37) + 0.6 * (hash2d(y, tf, 31) - 0.5));
    if (y >= h - headRows) {
      const q = (y - (h - headRows)) / headRows;
      off[y] += (6 + 12 * q) * k * (0.6 + 0.4 * hash2d(y, tf, 33));
      rowNoise[y] = 0.25 + 0.35 * q;
    }
    if (st.tear > 0) {
      const half = h * 0.06 * (0.5 + st.tear);
      const d = Math.abs(y - st.tearY * h) / half;
      if (d < 1) {
        const a = st.tear * (1 - d * d);
        off[y] += a * k * (18 + 70 * hash2d(y >> 1, tf, 77));
        rowNoise[y] = Math.max(rowNoise[y], 0.85 * a);
      }
    }
  }
  const rollPx = st.rollIn * h;
  const seam = (h - rollPx) % h;
  const seamHalf = h * 0.035;

  const Y = new Float32Array(ww * h);
  const I = new Float32Array(ww * h);
  const Q = new Float32Array(ww * h);
  const vig = new Float32Array(ww * h);
  const bk = prm.barrel;
  const norm = 1 / (1 + bk * 0.35);
  for (let y = 0; y < h; y++) {
    const ny = ((y + 0.5) / h) * 2 - 1;
    const inSeam = st.rollIn > 0 && Math.abs(y - seam) < seamHalf;
    for (let x = 0; x < ww; x++) {
      const p = y * ww + x;
      const nx = ((x + 0.5) / ww) * 2 - 1;
      const r2 = (nx * nx + ny * ny) * 0.5;
      vig[p] = 1 - 0.4 * Math.pow(r2, 1.3);
      if (inSeam) continue;
      const f = (1 + bk * r2) * norm;
      const sx = (nx * f * 0.5 + 0.5) * ww - 0.5 + off[y];
      let sy = (ny * f * 0.5 + 0.5) * h - 0.5 + rollPx;
      if (sx < 0 || sx > ww - 1 || sy < 0 || sy > 2 * h - 1) continue;
      if (sy > h - 1) {
        if (st.rollIn <= 0) continue;
        sy = Math.max(0, sy - h);
      }
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;
      const ix1 = Math.min(ww - 1, ix + 1);
      const iy1 = Math.min(h - 1, iy + 1);
      const a = (iy * w + x0 + ix) * 4;
      const b = (iy * w + x0 + ix1) * 4;
      const c = (iy1 * w + x0 + ix) * 4;
      const d = (iy1 * w + x0 + ix1) * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const R = (src[a] * w00 + src[b] * w10 + src[c] * w01 + src[d] * w11) / 255;
      const G = (src[a + 1] * w00 + src[b + 1] * w10 + src[c + 1] * w01 + src[d + 1] * w11) / 255;
      const B = (src[a + 2] * w00 + src[b + 2] * w10 + src[c + 2] * w01 + src[d + 2] * w11) / 255;
      Y[p] = 0.299 * R + 0.587 * G + 0.114 * B;
      I[p] = 0.596 * R - 0.274 * G - 0.322 * B;
      Q[p] = 0.211 * R - 0.523 * G + 0.312 * B;
    }
  }

  // 亮度带宽有限 + 勾边振铃；色度大范围抹开并整体往右拖
  const r1 = Math.max(1, Math.round(1.2 * k));
  rowBox(Y, ww, h, r1);
  rowBox(Y, ww, h, r1);
  const wide = new Float32Array(Y);
  rowBox(wide, ww, h, Math.max(2, Math.round(3.5 * k)));
  const rc = Math.max(1, Math.round(11 * k));
  rowBox(I, ww, h, rc);
  rowBox(I, ww, h, rc);
  rowBox(Q, ww, h, rc);
  rowBox(Q, ww, h, rc);
  const shift = Math.round(2.2 * k);

  const gain = st.exposure;
  const [wr, wg, wb] = st.awb;
  const noiseAmp = 0.018 + 0.055 * wear;
  const decay = Math.exp(-1 / Math.max(1, 16 * k));
  const lift = 0.045;
  const drops = [];
  const nDrop = Math.min(2, Math.floor(hash1d(tf, 91) * 3 * Math.min(1, wear * 2)));
  for (let j = 0; j < nDrop; j++) {
    drops.push({
      y: Math.floor(hash1d(tf * 3 + j, 92) * h),
      x: Math.floor(hash1d(tf * 5 + j, 93) * ww),
      len: Math.max(2, Math.round((10 + 80 * hash1d(tf * 7 + j, 94)) * k)),
    });
  }
  const soft = (v) => (v > 0.82 ? 0.82 + 0.18 * (1 - Math.exp(-(v - 0.82) / 0.18)) : v);

  for (let y = 0; y < h; y++) {
    let carry = 0;
    const rn = rowNoise[y];
    const up = Math.max(0, y - 1) * ww;
    const dn = Math.min(h - 1, y + 1) * ww;
    for (let x = 0; x < ww; x++) {
      const p = y * ww + x;
      const yb = 0.25 * Y[up + x] + 0.5 * Y[p] + 0.25 * Y[dn + x];
      let yv = yb + 0.8 * (yb - wide[p]);
      const add = carry * 0.6;
      carry = Math.max(Math.max(0, yb - 0.8), carry * decay);
      yv += add;
      const n = hash2d(Math.floor((x + 37 * y) / 4), y, tf * 7 + 3) - 0.5;
      const grain = hash2d(x, y, tf * 11 + 5) - 0.5;
      yv += (n * 0.8 + grain * 0.5) * noiseAmp * (0.35 + 0.65 * (1 - clamp(yb, 0, 1))) * gain;
      const cp = y * ww + Math.max(0, x - shift);
      let iv = I[cp] * 1.06 + (hash2d(x >> 3, y, tf + 13) - 0.5) * 0.02 * wear;
      let qv = Q[cp] * 1.06;
      if (rn > 0) {
        yv += rn * (hash2d(x >> 1, y, tf + 17) - 0.5) * 1.2;
        iv *= 1 - rn;
        qv *= 1 - rn;
      }
      for (const dr of drops) {
        if (y === dr.y && x >= dr.x && x < dr.x + dr.len) {
          yv = Math.max(yv, 0.95 - 0.5 * ((x - dr.x) / dr.len));
          iv = 0;
          qv = 0;
        }
      }
      let R = (yv + 0.956 * iv + 0.621 * qv) * gain * wr;
      let G = (yv - 0.272 * iv - 0.647 * qv) * gain * wg;
      let B = (yv - 1.106 * iv + 1.703 * qv) * gain * wb;
      const vg = vig[p];
      R = lift + (1 - lift) * soft(Math.max(0, R * vg));
      G = lift + (1 - lift) * soft(Math.max(0, G * vg));
      B = lift + (1 - lift) * soft(Math.max(0, B * vg));
      const o = (y * w + x0 + x) * 4;
      out[o] = Math.round(clamp(R, 0, 1) * 255);
      out[o + 1] = Math.round(clamp(G, 0, 1) * 255);
      out[o + 2] = Math.round(clamp(B, 0, 1) * 255);
    }
  }
  // 竖滚时的场消隐黑条（压过亮度托底）
  if (st.rollIn > 0) {
    for (let y = 0; y < h; y++) {
      if (Math.abs(y - seam) >= seamHalf) continue;
      for (let x = 0; x < ww; x++) {
        const o = (y * w + x0 + x) * 4;
        const v = hash2d(x >> 2, y, tf + 19) > 0.93 ? 60 : 0;
        out[o] = out[o + 1] = out[o + 2] = v;
      }
    }
  }
  stampOsd(out, w, h, x0, ww, st);
  return out;
}

// ---------------------------------------------------------------- 宿主接口
let sceneCanvas = null;

export function create(ctx = {}, params = {}) {
  const prm = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const st = evaluate(ctx, prm, frame, sub).styleState;
        return tapePass(rgba, w, h, st, prm);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const st = externalState ?? evaluate(ctx, prm, frame ?? 0, sub).styleState;
        const doc = globalThis.document;
        if (!doc) return;
        noticeTexture();
        const { x0, ww } = tapeWindow(w, h);
        const rw = Math.max(64, Math.round(ww / 2));
        const rh = Math.max(48, Math.round(h / 2));
        const rgba = renderSceneRgba(st, rw, rh);
        if (!sceneCanvas) sceneCanvas = doc.createElement('canvas');
        if (sceneCanvas.width !== rw || sceneCanvas.height !== rh) {
          sceneCanvas.width = rw;
          sceneCanvas.height = rh;
        }
        const sctx = sceneCanvas.getContext('2d');
        const img = sctx.createImageData(rw, rh);
        img.data.set(rgba);
        sctx.putImageData(img, 0, 0);
        ctx2d.save();
        ctx2d.fillStyle = '#000000';
        ctx2d.fillRect(0, 0, w, h);
        ctx2d.imageSmoothingEnabled = true;
        ctx2d.imageSmoothingQuality = 'high';
        ctx2d.drawImage(sceneCanvas, x0, 0, ww, h);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
