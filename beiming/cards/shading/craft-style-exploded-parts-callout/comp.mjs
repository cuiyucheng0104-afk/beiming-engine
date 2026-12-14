// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 teardown 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/teardown/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 零件爆炸标注 · 合成侧：逐像素光线求交的影棚器物渲染 + Canvas2D 标注层。
// 器物全部是绕 y 轴回转的截面（车削轮廓）加一根菱形指针，逐像素求交、按材质着色；
// 标注、尺寸线、片名在 Canvas2D 上按三维锚点逐帧投影后画出。
// 纯同构模块：不读时钟、不用全局随机数、不引入宿主模块。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import card from './card.json' with { type: 'json' };
import {
  CARD_ID, MODEL, NORTH_ANGLE, evaluate, makeView, placeCallouts,
} from './evaluate.mjs';

// ───────── 屏上文字：只用仓库三套子集里有的字；零件名用代码画的等线字 ─────────
export const SCREEN_TEXT = Object.freeze({
  brush: Object.freeze(['北冥']),
  sans: Object.freeze(['远洋导航']),
  latin: Object.freeze(['01', '02', '03', '04', '05', '87 mm', '62', '9 mm', '68 mm', '86', '18 mm', '96', '8 mm', '31 mm', '96 mm']),
});

/** 等线工程字：单位方框（y 向下）里的笔画折线，'z' 表示闭合。 */
export const PART_GLYPHS = Object.freeze({
  上: [
    [[0.47, 0.07], [0.47, 0.9]],
    [[0.47, 0.47], [0.8, 0.47]],
    [[0.07, 0.9], [0.93, 0.9]],
  ],
  盖: [
    [[0.33, 0.04], [0.39, 0.13]],
    [[0.67, 0.04], [0.61, 0.13]],
    [[0.2, 0.19], [0.8, 0.19]],
    [[0.27, 0.32], [0.73, 0.32]],
    [[0.5, 0.19], [0.5, 0.46]],
    [[0.08, 0.46], [0.92, 0.46]],
    [[0.17, 0.58], [0.17, 0.9]],
    [[0.17, 0.58], [0.83, 0.58], [0.83, 0.9]],
    [[0.39, 0.58], [0.39, 0.9]],
    [[0.61, 0.58], [0.61, 0.9]],
    [[0.06, 0.91], [0.94, 0.91]],
  ],
  指: [
    [[0.04, 0.31], [0.32, 0.29]],
    [[0.19, 0.05], [0.19, 0.89], [0.11, 0.83]],
    [[0.04, 0.68], [0.33, 0.53]],
    [[0.8, 0.1], [0.46, 0.25]],
    [[0.46, 0.04], [0.46, 0.37], [0.89, 0.37], [0.89, 0.28]],
    [[0.48, 0.49], [0.87, 0.49], [0.87, 0.94], [0.48, 0.94], 'z'],
    [[0.48, 0.715], [0.87, 0.715]],
  ],
  针: [
    [[0.21, 0.04], [0.06, 0.27]],
    [[0.13, 0.2], [0.35, 0.2]],
    [[0.06, 0.42], [0.34, 0.42]],
    [[0.2, 0.42], [0.2, 0.88], [0.36, 0.77]],
    [[0.42, 0.43], [0.96, 0.43]],
    [[0.69, 0.05], [0.69, 0.96]],
  ],
  方: [
    [[0.47, 0.03], [0.54, 0.13]],
    [[0.07, 0.24], [0.93, 0.24]],
    [[0.37, 0.47], [0.78, 0.47], [0.76, 0.85], [0.62, 0.93]],
    [[0.39, 0.24], [0.37, 0.58], [0.13, 0.93]],
  ],
  位: [
    [[0.31, 0.04], [0.06, 0.47]],
    [[0.19, 0.29], [0.19, 0.96]],
    [[0.62, 0.03], [0.67, 0.13]],
    [[0.37, 0.22], [0.93, 0.22]],
    [[0.48, 0.36], [0.55, 0.72]],
    [[0.83, 0.35], [0.74, 0.72]],
    [[0.33, 0.88], [0.96, 0.88]],
  ],
  盘: [
    [[0.45, 0.03], [0.36, 0.11]],
    [[0.3, 0.12], [0.3, 0.42], [0.21, 0.5]],
    [[0.3, 0.12], [0.75, 0.12], [0.75, 0.45], [0.66, 0.41]],
    [[0.47, 0.18], [0.51, 0.24]],
    [[0.13, 0.29], [0.88, 0.29]],
    [[0.48, 0.35], [0.52, 0.41]],
    [[0.17, 0.58], [0.17, 0.9]],
    [[0.17, 0.58], [0.83, 0.58], [0.83, 0.9]],
    [[0.39, 0.58], [0.39, 0.9]],
    [[0.61, 0.58], [0.61, 0.9]],
    [[0.06, 0.91], [0.94, 0.91]],
  ],
  外: [
    [[0.31, 0.04], [0.09, 0.42]],
    [[0.2, 0.22], [0.49, 0.22], [0.39, 0.6], [0.1, 0.93]],
    [[0.18, 0.43], [0.31, 0.55]],
    [[0.68, 0.04], [0.68, 0.96]],
    [[0.7, 0.42], [0.92, 0.6]],
  ],
  壳: [
    [[0.15, 0.13], [0.85, 0.13]],
    [[0.5, 0.03], [0.5, 0.29]],
    [[0.3, 0.29], [0.7, 0.29]],
    [[0.09, 0.5], [0.09, 0.4], [0.91, 0.4], [0.91, 0.5]],
    [[0.36, 0.52], [0.36, 0.7], [0.11, 0.94]],
    [[0.36, 0.52], [0.63, 0.52], [0.63, 0.86], [0.71, 0.92], [0.93, 0.92], [0.93, 0.8]],
  ],
  木: [
    [[0.07, 0.3], [0.93, 0.3]],
    [[0.5, 0.04], [0.5, 0.96]],
    [[0.48, 0.32], [0.08, 0.8]],
    [[0.52, 0.32], [0.93, 0.78]],
  ],
  座: [
    [[0.51, 0.02], [0.55, 0.1]],
    [[0.15, 0.15], [0.94, 0.15]],
    [[0.15, 0.15], [0.15, 0.6], [0.05, 0.94]],
    [[0.4, 0.25], [0.28, 0.5]],
    [[0.35, 0.36], [0.44, 0.5]],
    [[0.75, 0.25], [0.63, 0.5]],
    [[0.7, 0.36], [0.81, 0.5]],
    [[0.34, 0.66], [0.84, 0.66]],
    [[0.59, 0.24], [0.59, 0.9]],
    [[0.24, 0.9], [0.95, 0.9]],
  ],
  // 规格行里 Barlow 子集没有的两个符号
  '⌀': [
    [[0.5, 0.32], [0.72, 0.41], [0.81, 0.62], [0.72, 0.83], [0.5, 0.92], [0.28, 0.83], [0.19, 0.62], [0.28, 0.41], 'z'],
    [[0.16, 0.98], [0.84, 0.26]],
  ],
  '×': [
    [[0.24, 0.42], [0.76, 0.86]],
    [[0.76, 0.42], [0.24, 0.86]],
  ],
});
const GLYPH_WEIGHT = 0.092;

// ───────── 材质编号 ─────────
const M_WOOD = 1;
const M_BRASS = 2;
const M_MACHINED = 3;
const M_KNURL = 4;
const M_CARD = 5;
const M_STEEL = 6;
const M_PAINT = 7;
const M_SCREW = 8;

// 层编号与 state.lifts 的键
const PART_KEYS = ['base', 'bowl', 'card', 'needle', 'cover'];
const SCREW_PART0 = 5;

// ───────── 车削轮廓：(r, y) 从底面绕到顶面再回到轴（或首尾相接的环） ─────────
const SEG = 8;
function lathe(part, ax, az, pts, mats, closed = false) {
  const n = closed ? pts.length : pts.length - 1;
  const segs = new Float64Array(n * SEG);
  let rMax = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (let i = 0; i < n; i++) {
    const [r0, y0] = pts[i];
    const [r1, y1] = pts[(i + 1) % pts.length];
    const o = i * SEG;
    const kind = Math.abs(y1 - y0) < 1e-9 ? 0 : Math.abs(r1 - r0) < 1e-9 ? 1 : 2;
    segs.set([kind, r0, y0, r1, y1, mats[Math.min(i, mats.length - 1)]], o);
    if (kind === 0) { segs[o + 6] = Math.min(r0, r1) ** 2; segs[o + 7] = Math.max(r0, r1) ** 2; }
    else if (kind === 1) segs[o + 6] = r0 * r0;
    else {
      segs[o + 6] = (r1 - r0) / (y1 - y0);
      const nl = Math.hypot(y1 - y0, r1 - r0);
      segs[o + 7] = nl;
    }
    rMax = Math.max(rMax, r0, r1);
    yMin = Math.min(yMin, y0, y1);
    yMax = Math.max(yMax, y0, y1);
  }
  return { part, ax, az, segs, n, rMax2: (rMax + 0.01) ** 2, yMin: yMin - 0.01, yMax: yMax + 0.01 };
}

function buildScene() {
  const B = MODEL.base;
  const W = MODEL.bowl;
  const P = MODEL.pin;
  const C = MODEL.card;
  const N = MODEL.needle;
  const Z = MODEL.bezel;
  const S = MODEL.screw;
  const list = [
    lathe(0, 0, 0, [[0, 0], [B.r - 1.5, 0], [B.r, 1.5], [B.r, B.h - B.chamfer], [B.r - B.chamfer, B.h], [0, B.h]],
      [M_WOOD]),
    lathe(1, 0, 0, [[0, W.bottom], [W.r - W.foot, W.bottom], [W.r, W.bottom + W.foot], [W.r, W.top], [W.innerR, W.top],
      [W.innerR, W.floor], [0, W.floor]], [M_BRASS, M_BRASS, M_BRASS, M_MACHINED, M_BRASS, M_BRASS]),
    lathe(1, 0, 0, [[0, W.floor], [P.r, W.floor], [P.r, P.top - 2], [0, P.top]], [M_STEEL]),
    lathe(2, 0, 0, [[C.hole, C.y], [C.r, C.y], [C.r, C.y + C.t], [C.hole, C.y + C.t]], [M_CARD, M_CARD, M_CARD, M_STEEL], true),
    lathe(3, 0, 0, [[0, N.y - 0.3], [N.capR, N.y - 0.3], [N.capR, N.y + N.t + 0.4], [N.capR * 0.7, N.y + N.capH - 0.3],
      [0, N.y + N.capH]], [M_BRASS]),
    lathe(4, 0, 0, [[Z.innerR, Z.bottom], [Z.r, Z.bottom], [Z.r, Z.top - Z.bevel], [Z.r - Z.bevel, Z.top], [Z.innerR, Z.top]],
      [M_BRASS, M_KNURL, M_BRASS, M_MACHINED, M_BRASS], true),
  ];
  for (let k = 0; k < S.count; k++) {
    const a = Math.PI / 4 + (k * 2 * Math.PI) / S.count;
    list.push(lathe(SCREW_PART0 + k, S.ringR * Math.cos(a), S.ringR * Math.sin(a), [[0, S.shaftBottom], [S.shaftR, S.shaftBottom],
      [S.shaftR, Z.top], [S.headR, Z.top], [S.headR, S.headTop - 0.4], [S.headR - 0.35, S.headTop], [0, S.headTop]], [M_SCREW]));
  }
  return list;
}
const SCENE = buildScene();

// ───────── 逐帧场景：升起量、指针平面、灯光方向（世界坐标） ─────────
const LIFT = new Float64Array(SCREW_PART0 + MODEL.screw.count);
const NEEDLE_PLANES = new Float64Array(24);
const NEEDLE_AXES = new Float64Array(4); // ux, uz, vx, vz
let needleLift = 0;
let glassY = 0;
const FR = {
  ca: 1, sa: 0,
  kx: 0, ky: 1, kz: 0, keyI: 1,
  rx: 0, ry: 1, rz: 0, rimI: 1,
  topI: 0.4, lume: 0,
  sweep: 0, sweepPhi: 0,
  accent: [1, 0.3, 0.1],
  pixelAngle: 0.001,
};

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function toWorld(lx, ly, lz) {
  // 灯架坐标：+z 指向镜头，+x 镜头右手
  const x = lx * FR.ca + lz * FR.sa;
  const z = -lx * FR.sa + lz * FR.ca;
  const l = Math.hypot(x, ly, z);
  return [x / l, ly / l, z / l];
}

function setupFrame(st, view) {
  const L = st.lifts;
  PART_KEYS.forEach((k, i) => { LIFT[i] = L[k]; });
  for (let k = 0; k < MODEL.screw.count; k++) LIFT[SCREW_PART0 + k] = L.screws[k];
  needleLift = L.needle;
  glassY = MODEL.glass.top + L.cover;
  const h = st.needle.heading;
  const ux = Math.cos(h);
  const uz = Math.sin(h);
  const vx = -uz;
  const vz = ux;
  NEEDLE_AXES.set([ux, uz, vx, vz]);
  const yTop = MODEL.needle.y + MODEL.needle.t + needleLift;
  const yBot = MODEL.needle.y + needleLift;
  const iL = 1 / MODEL.needle.halfL;
  const iW = 1 / MODEL.needle.halfW;
  const planes = [[0, 1, 0, yTop], [0, -1, 0, -yBot]];
  for (const [su, sv] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    planes.push([su * ux * iL + sv * vx * iW, 0, su * uz * iL + sv * vz * iW, 1]);
  }
  planes.forEach((pl, i) => NEEDLE_PLANES.set(pl, i * 4));

  FR.ca = Math.cos(st.camera.az);
  FR.sa = Math.sin(st.camera.az);
  const key = toWorld(-0.5, 0.8, 0.45);
  FR.kx = key[0]; FR.ky = key[1]; FR.kz = key[2];
  const rim = toWorld(0.6, 0.42, -0.68);
  FR.rx = rim[0]; FR.ry = rim[1]; FR.rz = rim[2];
  FR.keyI = st.lights.key;
  FR.rimI = st.lights.rim;
  FR.topI = st.lights.top;
  FR.lume = st.lights.lume;
  FR.sweep = st.lights.sweep;
  FR.sweepPhi = Math.PI - st.lights.sweepAngle;
  FR.accent = parseHexColor(st.params.accentColor, [240, 104, 58]).map(srgbToLinear);
  FR.pixelAngle = 1 / view.focal;
}

// ───────── 求交 ─────────
let hT = Infinity;
let hMat = 0;
let hNx = 0;
let hNy = 0;
let hNz = 0;
let hLx = 0;
let hLy = 0;
let hLz = 0;
let hId = 0;
let hPart = -1;
const EPS = 1e-4;

function hitLathes(ox, oy, oz, dx, dy, dz, best, any) {
  const A = dx * dx + dz * dz;
  for (let li = 0; li < SCENE.length; li++) {
    const S = SCENE[li];
    const lift = LIFT[S.part];
    const lx = ox - S.ax;
    const ly = oy - lift;
    const lz = oz - S.az;
    const B = lx * dx + lz * dz;
    const C = lx * lx + lz * lz;
    // 包围圆柱 + 高度板
    let t0 = -Infinity;
    let t1 = Infinity;
    if (A > 1e-12) {
      const disc = B * B - A * (C - S.rMax2);
      if (disc < 0) continue;
      const q = Math.sqrt(disc);
      t0 = (-B - q) / A;
      t1 = (-B + q) / A;
    } else if (C > S.rMax2) continue;
    if (Math.abs(dy) > 1e-12) {
      let a = (S.yMin - ly) / dy;
      let b = (S.yMax - ly) / dy;
      if (a > b) { const s = a; a = b; b = s; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
    } else if (ly < S.yMin || ly > S.yMax) continue;
    if (t0 > t1 || t1 < EPS || t0 > best) continue;

    const segs = S.segs;
    for (let si = 0; si < S.n; si++) {
      const o = si * SEG;
      const kind = segs[o];
      let t = Infinity;
      if (kind === 0) {
        if (Math.abs(dy) < 1e-12) continue;
        const tt = (segs[o + 2] - ly) / dy;
        if (tt < EPS || tt >= best) continue;
        const rho2 = C + 2 * B * tt + A * tt * tt;
        if (rho2 < segs[o + 6] || rho2 > segs[o + 7]) continue;
        t = tt;
      } else if (kind === 1) {
        if (A < 1e-12) continue;
        const disc = B * B - A * (C - segs[o + 6]);
        if (disc < 0) continue;
        const q = Math.sqrt(disc);
        const ya = Math.min(segs[o + 2], segs[o + 4]);
        const yb = Math.max(segs[o + 2], segs[o + 4]);
        let tt = (-B - q) / A;
        let y = ly + tt * dy;
        if (!(tt > EPS && tt < best && y >= ya && y <= yb)) {
          tt = (-B + q) / A;
          y = ly + tt * dy;
          if (!(tt > EPS && tt < best && y >= ya && y <= yb)) continue;
        }
        t = tt;
      } else {
        const k = segs[o + 6];
        const r0 = segs[o + 1];
        const y0 = segs[o + 2];
        const a0 = r0 + (ly - y0) * k;
        const a1 = dy * k;
        const qa = A - a1 * a1;
        const qb = B - a0 * a1;
        const qc = C - a0 * a0;
        const ya = Math.min(y0, segs[o + 4]);
        const yb = Math.max(y0, segs[o + 4]);
        let r1t = Infinity;
        let r2t = Infinity;
        if (Math.abs(qa) < 1e-12) {
          if (Math.abs(qb) < 1e-12) continue;
          r1t = -qc / (2 * qb);
        } else {
          const disc = qb * qb - qa * qc;
          if (disc < 0) continue;
          const q = Math.sqrt(disc);
          r1t = (-qb - q) / qa;
          r2t = (-qb + q) / qa;
          if (r1t > r2t) { const s = r1t; r1t = r2t; r2t = s; }
        }
        if (r1t > EPS && r1t < best) {
          const y = ly + r1t * dy;
          if (y >= ya && y <= yb && a0 + a1 * r1t >= 0) t = r1t;
        }
        if (t === Infinity && r2t > EPS && r2t < best) {
          const y = ly + r2t * dy;
          if (y >= ya && y <= yb && a0 + a1 * r2t >= 0) t = r2t;
        }
        if (t === Infinity) continue;
      }
      if (any) return t;
      best = t;
      hT = t;
      hMat = segs[o + 5];
      hPart = S.part;
      hId = li * 32 + si + 1;
      hLx = lx + t * dx;
      hLy = ly + t * dy;
      hLz = lz + t * dz;
      if (kind === 0) { hNx = 0; hNy = segs[o + 3] < segs[o + 1] ? 1 : -1; hNz = 0; }
      else {
        const rho = Math.hypot(hLx, hLz) || 1;
        if (kind === 1) {
          const s = segs[o + 4] > segs[o + 2] ? 1 : -1;
          hNx = (s * hLx) / rho; hNy = 0; hNz = (s * hLz) / rho;
        } else {
          const nr = (segs[o + 4] - segs[o + 2]) / segs[o + 7];
          const ny = -(segs[o + 3] - segs[o + 1]) / segs[o + 7];
          hNx = (nr * hLx) / rho; hNy = ny; hNz = (nr * hLz) / rho;
        }
      }
    }
  }
  return best;
}

function hitNeedle(ox, oy, oz, dx, dy, dz, best, any) {
  let tn = -Infinity;
  let tf = Infinity;
  let enter = -1;
  for (let i = 0; i < 6; i++) {
    const nx = NEEDLE_PLANES[i * 4];
    const ny = NEEDLE_PLANES[i * 4 + 1];
    const nz = NEEDLE_PLANES[i * 4 + 2];
    const d = NEEDLE_PLANES[i * 4 + 3];
    const den = nx * dx + ny * dy + nz * dz;
    const num = d - (nx * ox + ny * oy + nz * oz);
    if (Math.abs(den) < 1e-12) { if (num < 0) return best; continue; }
    const t = num / den;
    if (den < 0) { if (t > tn) { tn = t; enter = i; } }
    else if (t < tf) tf = t;
    if (tn > tf) return best;
  }
  if (tn < EPS || tn >= best || enter < 0) return best;
  if (any) return tn;
  hT = tn;
  hPart = 3;
  hId = 900 + enter;
  hLx = ox + tn * dx;
  hLy = oy + tn * dy - needleLift;
  hLz = oz + tn * dz;
  const u = hLx * NEEDLE_AXES[0] + hLz * NEEDLE_AXES[1];
  const v = hLx * NEEDLE_AXES[2] + hLz * NEEDLE_AXES[3];
  hMat = u > 0 ? M_PAINT : M_STEEL;
  let nx = NEEDLE_PLANES[enter * 4];
  let ny = NEEDLE_PLANES[enter * 4 + 1];
  let nz = NEEDLE_PLANES[enter * 4 + 2];
  if (enter === 0) {
    // 顶面做成沿中脊的两个斜面：一明一暗
    const s = v >= 0 ? 0.3 : -0.3;
    nx += s * NEEDLE_AXES[2];
    nz += s * NEEDLE_AXES[3];
    hId = v >= 0 ? 907 : 908;
  }
  const l = Math.hypot(nx, ny, nz);
  hNx = nx / l; hNy = ny / l; hNz = nz / l;
  return tn;
}

function traceNearest(ox, oy, oz, dx, dy, dz) {
  hT = Infinity;
  hMat = 0;
  hId = 0;
  hPart = -1;
  let best = hitLathes(ox, oy, oz, dx, dy, dz, Infinity, false);
  best = hitNeedle(ox, oy, oz, dx, dy, dz, best, false);
  return best;
}

function occluded(ox, oy, oz, dx, dy, dz) {
  return occluderDistance(ox, oy, oz, dx, dy, dz) < Infinity;
}

/** 沿方向最近遮挡物的距离；没有遮挡返回 Infinity。 */
function occluderDistance(ox, oy, oz, dx, dy, dz) {
  const a = hitLathes(ox, oy, oz, dx, dy, dz, Infinity, true);
  if (a < 6) return a;
  return Math.min(a, hitNeedle(ox, oy, oz, dx, dy, dz, Infinity, true));
}

/** 面光源的软影近似：遮挡越远影子越淡。 */
function softVis(dist, floor, reach) {
  return dist === Infinity ? 1 : 1 - (1 - floor) * Math.exp(-dist / reach);
}

// ───────── 影棚环境：顶前柔光箱、背后两条冷色灯条、一条扫过的灯条 ─────────
const ENV = new Float64Array(3);
function wrapPi(a) {
  return a - 2 * Math.PI * Math.floor((a + Math.PI) / (2 * Math.PI));
}
function stripAt(phi, ly, phi0, w, soft, lo, hi) {
  const d = Math.abs(wrapPi(phi - phi0));
  return smoothstep(w + soft, w, d) * smoothstep(lo - 0.12, lo + 0.04, ly) * (1 - smoothstep(hi - 0.15, hi + 0.05, ly));
}
function envAt(wx, wy, wz, rough) {
  // 灯架坐标：+z 指向镜头，+x 镜头右手
  const lx = wx * FR.ca - wz * FR.sa;
  const lz = wx * FR.sa + wz * FR.ca;
  const ly = wy;
  let r;
  let g;
  let b;
  if (ly > 0) { r = 0.012 + 0.03 * ly; g = 0.013 + 0.031 * ly; b = 0.015 + 0.034 * ly; }
  else { const f = 0.022 + 0.012 * ly; r = f * 1.05; g = f; b = f * 0.95; }
  // 顶前柔光箱（与主光同向）
  const kc = (-0.5 * lx + 0.8 * ly + 0.45 * lz) / 1.0368;
  const box = smoothstep(Math.cos(0.55 + rough * 0.6), Math.cos(0.36), kc) * 2.6 * FR.keyI;
  r += box; g += box * 0.94; b += box * 0.84;
  // 顶后大片柔光：给玻璃与朝上的面一道渐变
  const bc = (0.8 * ly - 0.6 * lz);
  const back = smoothstep(Math.cos(0.75 + rough * 0.4), Math.cos(0.3), bc) * 0.45 * (0.6 + 0.4 * FR.keyI);
  r += back; g += back; b += back * 1.04;
  const phi = Math.atan2(lx, lz);
  // 前左竖条：圆柱面上的长条高光
  const front = stripAt(phi, ly, -0.8, 0.2 + rough * 0.2, 0.12, -0.5, 0.6) * 1.1 * FR.keyI;
  r += front; g += front * 0.95; b += front * 0.88;
  // 背后两条冷色灯条
  const w = 0.06 + rough * 0.25;
  const rim = (stripAt(phi, ly, 2.5, w, 0.05, -0.15, 0.8) + stripAt(phi, ly, -2.5, w, 0.05, -0.15, 0.8)) * 3.0 * FR.rimI;
  r += rim * 0.62; g += rim * 0.76; b += rim;
  if (FR.sweep > 0) {
    const s = stripAt(phi, ly, FR.sweepPhi, 0.05 + rough * 0.25, 0.06, 0.0, 1.0) * 3.2 * FR.sweep;
    r += s; g += s * 0.97; b += s * 0.92;
  }
  ENV[0] = r; ENV[1] = g; ENV[2] = b;
}

// ───────── 方位盘印刷：刻度、三角、N、四角星、夜光点 ─────────
const CARD_OUT = { ink: 0, pale: 0, lume: 0, hole: 0 };
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const s = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy));
  return Math.hypot(px - ax - s * vx, py - ay - s * vy);
}
const N_STROKES = [[-2.1, 21.6, -2.1, 27.4], [-2.1, 27.4, 2.1, 21.6], [2.1, 21.6, 2.1, 27.4]];
function cardPrint(x, z, aa) {
  CARD_OUT.ink = 0; CARD_OUT.pale = 0; CARD_OUT.lume = 0;
  const r = Math.hypot(x, z);
  let th = Math.atan2(z, x) - NORTH_ANGLE;
  th -= 2 * Math.PI * Math.floor(th / (2 * Math.PI));
  const line = (dist, w) => smoothstep(w + aa, w - aa * 0.5, dist);
  let ink = 0;
  ink = Math.max(ink, line(Math.abs(r - 33.4), 0.2), line(Math.abs(r - 28.8), 0.16), line(Math.abs(r - 2.8), 0.22));
  if (r > 30.9 && r < 33.4) {
    const step = Math.PI / 36;
    const d = Math.abs(th - step * Math.round(th / step)) * r;
    ink = Math.max(ink, line(d, 0.17));
  }
  if (r > 28.8 && r < 33.4) {
    const step = Math.PI / 6;
    const d = Math.abs(th - step * Math.round(th / step)) * r;
    ink = Math.max(ink, line(d, 0.34));
  }
  // 最近的正方位：along 沿半径向外，across 垂直于它
  const q = Math.PI / 2;
  const qi = Math.round(th / q) % 4;
  const dq = th - q * Math.round(th / q);
  const along = r * Math.cos(dq);
  const across = r * Math.sin(dq);
  if (qi === 0) {
    if (along > 20.5 && along < 28.5 && Math.abs(across) < 3) {
      let dmin = Infinity;
      for (const s of N_STROKES) dmin = Math.min(dmin, segDist(across, along, s[0], s[1], s[2], s[3]));
      ink = Math.max(ink, line(dmin, 0.48));
    }
  } else if (along > 20.6 && along < 28.4) {
    const half = (2.3 * (28.4 - along)) / 7.8;
    ink = Math.max(ink, smoothstep(half + aa, half - aa, Math.abs(across)));
  }
  // 四角星：主星指正方位，次星指四隅
  if (r < 17.5) {
    const main = (a, c, R, waist) => {
      const ac = Math.abs(c);
      const edge = Math.min(a - ac, ((R - a) * waist) / (R - waist) - ac);
      return smoothstep(-aa, aa, edge);
    };
    const inMain = main(along, across, 17, 2.9);
    const dd = th - q / 2 - q * Math.floor(th / q);
    const a2 = r * Math.cos(dd);
    const c2 = r * Math.sin(dd);
    const inMinor = main(a2, c2, 10.5, 2.4) * (1 - inMain);
    if (across >= 0) ink = Math.max(ink, inMain);
    else CARD_OUT.pale = Math.max(CARD_OUT.pale, inMain);
    CARD_OUT.pale = Math.max(CARD_OUT.pale, inMinor * 0.8);
  }
  // 夜光点：每 30° 一颗，正方位上让给三角与 N
  if (r > 25 && r < 27.8) {
    const step = Math.PI / 6;
    const k = Math.round(th / step);
    if (k % 3 !== 0) {
      const d = Math.hypot(r * Math.cos(th - k * step) - 26.4, r * Math.sin(th - k * step));
      CARD_OUT.lume = smoothstep(0.95 + aa, 0.95 - aa, d);
    }
  }
  CARD_OUT.ink = ink;
}

// ───────── 着色 ─────────
const SHADE = new Float64Array(3);
const MAT_TABLE = {
  [M_BRASS]: { metal: true, f0: [0.86, 0.62, 0.3], rough: 0.24 },
  [M_MACHINED]: { metal: true, f0: [0.9, 0.67, 0.34], rough: 0.16 },
  [M_KNURL]: { metal: true, f0: [0.8, 0.58, 0.28], rough: 0.3 },
  [M_STEEL]: { metal: true, f0: [0.6, 0.62, 0.66], rough: 0.2 },
  [M_SCREW]: { metal: true, f0: [0.52, 0.54, 0.58], rough: 0.24 },
  [M_WOOD]: { metal: false, albedo: [0.07, 0.036, 0.02], rough: 0.32 },
  [M_CARD]: { metal: false, albedo: [0.78, 0.72, 0.58], rough: 0.65 },
  [M_PAINT]: { metal: false, albedo: null, rough: 0.22 },
};
const PAPER_INK = [0.012, 0.02, 0.06];
const PAPER_PALE = [0.3, 0.34, 0.42];
const LUME_PAINT = [0.62, 0.66, 0.46];
const LUME_GLOW = [0.5, 1.15, 0.78];

function shadeHit(ox, oy, oz, dx, dy, dz) {
  const t = hT;
  const px = ox + t * dx;
  const py = oy + t * dy;
  const pz = oz + t * dz;
  let nx = hNx;
  let ny = hNy;
  let nz = hNz;
  if (nx * dx + ny * dy + nz * dz > 0) { nx = -nx; ny = -ny; nz = -nz; }
  const mat = hMat;
  const spec = MAT_TABLE[mat];
  let rough = spec.rough;
  const aa = Math.max(0.06, t * FR.pixelAngle * 0.9);
  const rho = Math.hypot(hLx, hLz);

  // 表面纹理与法线扰动
  let tint = 1;
  if (mat === M_KNURL) {
    const th = Math.atan2(hLz, hLx);
    const w = Math.sin(th * 150) * 0.2 * smoothstep(1.0, 0.3, aa);
    nx += -Math.sin(th) * w; nz += Math.cos(th) * w;
    const l = Math.hypot(nx, ny, nz);
    nx /= l; ny /= l; nz /= l;
  } else if (mat === M_MACHINED && ny > 0.9) {
    tint = 1 + 0.07 * Math.sin(rho * 11) * smoothstep(0.5, 0.15, aa);
  }

  const vx = -dx;
  const vy = -dy;
  const vz = -dz;
  const ndv = Math.max(1e-3, nx * vx + ny * vy + nz * vz);
  const rx = 2 * ndv * nx - vx;
  const ry = 2 * ndv * ny - vy;
  const rz = 2 * ndv * nz - vz;
  envAt(rx, ry, rz, rough);
  let er = ENV[0];
  let eg = ENV[1];
  let eb = ENV[2];
  // 反射被近处零件挡住时压暗（金属内壁、碗底）
  if (spec.metal && ry > -0.2 && occluded(px + nx * 0.05, py + ny * 0.05, pz + nz * 0.05, rx, ry, rz)) {
    er *= 0.22; eg *= 0.22; eb *= 0.22;
  }

  // 主光阴影与顶光遮蔽
  const ndk = nx * FR.kx + ny * FR.ky + nz * FR.kz;
  let keyVis = 0;
  if (ndk > 0) keyVis = softVis(occluderDistance(px + nx * 0.05, py + ny * 0.05, pz + nz * 0.05, FR.kx, FR.ky, FR.kz), 0.1, 26);
  let topVis = 1;
  if (ny > 0.3) topVis = softVis(occluderDistance(px + nx * 0.05, py + ny * 0.05, pz + nz * 0.05, 0, 1, 0), 0.3, 16);
  const ndr = Math.max(0, nx * FR.rx + ny * FR.ry + nz * FR.rz);

  // Blinn 高光（主光与轮廓光）
  const hkx = FR.kx + vx;
  const hky = FR.ky + vy;
  const hkz = FR.kz + vz;
  const hkl = Math.hypot(hkx, hky, hkz);
  const ndhk = Math.max(0, (nx * hkx + ny * hky + nz * hkz) / hkl);
  const shin = 2 / (rough * rough * rough * rough + 1e-3);
  const blinnK = (ndk > 0 ? keyVis : 0) * ndhk ** shin * (shin + 8) / 25 * FR.keyI;
  const hrx = FR.rx + vx;
  const hry = FR.ry + vy;
  const hrz = FR.rz + vz;
  const hrl = Math.hypot(hrx, hry, hrz);
  const ndhr = Math.max(0, (nx * hrx + ny * hry + nz * hrz) / hrl);
  const blinnR = ndhr ** shin * (shin + 8) / 25 * FR.rimI * 0.6;

  const fres = (1 - ndv) ** 5;
  if (spec.metal) {
    const f0 = spec.f0;
    const diffish = 0.06 * (Math.max(0, ndk) * keyVis * FR.keyI + 0.5 * FR.topI * topVis);
    for (let c = 0; c < 3; c++) {
      const F = f0[c] + (1 - f0[c]) * fres;
      const e = c === 0 ? er : c === 1 ? eg : eb;
      const kc = c === 0 ? 1 : c === 1 ? 0.93 : 0.82;
      const rc = c === 0 ? 0.62 : c === 1 ? 0.76 : 1;
      SHADE[c] = tint * (F * (e + blinnK * kc + blinnR * rc) + f0[c] * diffish);
    }
  } else {
    let alb = spec.albedo;
    let emit = 0;
    if (mat === M_PAINT) alb = FR.accent;
    else if (mat === M_WOOD) {
      // 顺着 z 走的木纹：低频噪声让纹线缓缓弯曲，细纹只调一点明暗
      const bend = 6 * valueNoise2d(hLz * 0.035, hLy * 0.2 + 3, 17);
      const gx = hLx * 0.42 + bend;
      const grain = 0.5 + 0.5 * Math.sin(gx);
      const fine = valueNoise2d(hLx * 1.6, hLz * 0.08, 29);
      const m = 0.78 + 0.34 * grain * grain + 0.12 * (fine - 0.5);
      alb = [alb[0] * m, alb[1] * m, alb[2] * m];
    } else if (mat === M_CARD && ny > 0.9) {
      cardPrint(hLx, hLz, aa);
      const ink = CARD_OUT.ink;
      const pale = CARD_OUT.pale * (1 - ink);
      const lm = CARD_OUT.lume;
      const base = spec.albedo;
      alb = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        let v = base[c] * (1 - ink) * (1 - pale) + PAPER_INK[c] * ink + PAPER_PALE[c] * pale;
        v = v * (1 - lm) + LUME_PAINT[c] * lm;
        alb[c] = v;
      }
      emit = lm * FR.lume;
      // 碗内越靠壁越暗
      tint = 1 - 0.3 * smoothstep(26, 34, rho) * (1 - smoothstep(4, 18, LIFT[2] - LIFT[1]));
    }
    const kd = Math.max(0, ndk) * keyVis * FR.keyI;
    const amb = 0.03 + FR.topI * (0.5 + 0.5 * ny) * topVis * 0.55 + ndr * 0.22 * FR.rimI;
    const F = 0.04 + 0.96 * fres;
    for (let c = 0; c < 3; c++) {
      const kc = c === 0 ? 1 : c === 1 ? 0.93 : 0.82;
      const rc = c === 0 ? 0.62 : c === 1 ? 0.76 : 1;
      const e = c === 0 ? er : c === 1 ? eg : eb;
      SHADE[c] = tint * (alb[c] * (kd * kc + amb) + F * (e * 0.8 + blinnK * kc * 0.7 + blinnR * rc * 0.5))
        + emit * LUME_GLOW[c] * 6;
    }
  }
  // 螺钉头上的一字槽
  if (mat === M_SCREW && ny > 0.9) {
    const k = hPart - SCREW_PART0;
    const a = 0.6 + k * 1.1;
    const across = Math.abs(-Math.sin(a) * hLx + Math.cos(a) * hLz);
    const slot = smoothstep(0.3 + aa, 0.3 - aa, across);
    for (let c = 0; c < 3; c++) SHADE[c] *= 1 - 0.85 * slot;
  }
}

// ───────── 背景：屏幕空间的石墨灰无缝背景，地面只以软阴影出现 ─────────
const BG_CENTER = [50, 52, 56];
const CASTERS = new Float64Array(8);
function setupCasters() {
  CASTERS.set([LIFT[1] + 17, MODEL.bowl.r, LIFT[2] + 13, MODEL.card.r, LIFT[3] + 20, MODEL.needle.halfL * 0.6,
    LIFT[4] + 29, MODEL.bezel.r]);
}
const BG_EDGE = [10, 11, 13];

function floorShadow(fx, fz) {
  const sx = -FR.kx / FR.ky;
  const sz = -FR.kz / FR.ky;
  const rho = Math.hypot(fx, fz);
  let vis = 1;
  const R = MODEL.base.r;
  vis *= 1 - 0.55 * smoothstep(R + 1.5, R - 1, rho);
  const c0 = Math.hypot(fx - sx * 3, fz - sz * 3);
  vis *= 1 - 0.45 * smoothstep(R + 16, R - 6, c0);
  for (let k = 0; k < 4; k++) {
    const h = CASTERS[k * 2];
    const r = CASTERS[k * 2 + 1];
    if (h < 22) continue;
    const c = Math.hypot(fx - sx * h * 0.45, fz - sz * h * 0.45);
    vis *= 1 - 0.2 * Math.exp(-h / 140) * smoothstep(r + 0.3 * h + 12, r * 0.4, c);
  }
  return vis;
}

// ───────── 主渲染：逐像素求交 + 边缘补采样 + 高光泛光 + 色调映射 ─────────
let BUF = null;
function buffers(W, H) {
  if (!BUF || BUF.W !== W || BUF.H !== H) {
    BUF = {
      W, H,
      hdr: new Float32Array(W * H * 3),
      ids: new Int32Array(W * H),
      bg: new Uint8Array(W * H),
      out: new Uint8ClampedArray(W * H * 4),
      edge: new Uint8Array(W * H),
      bgShade: new Float32Array(W * H * 3),
      glow: new Float32Array(Math.ceil(W / 4) * Math.ceil(H / 4) * 3),
      tmp: new Float32Array(Math.ceil(W / 4) * Math.ceil(H / 4) * 3),
    };
  }
  return BUF;
}

const PIX = new Float64Array(4); // r g b id
function samplePixel(view, sx, sy) {
  const x = (sx - view.cx) / view.focal;
  const y = -(sy - view.cy) / view.focal;
  let dx = view.f[0] + x * view.r[0] + y * view.u[0];
  let dy = view.f[1] + y * view.u[1];
  let dz = view.f[2] + x * view.r[2] + y * view.u[2];
  const l = Math.hypot(dx, dy, dz);
  dx /= l; dy /= l; dz /= l;
  const [ox, oy, oz] = view.eye;
  const t = traceNearest(ox, oy, oz, dx, dy, dz);
  let r;
  let g;
  let b;
  let id = hId;
  if (t < Infinity) {
    shadeHit(ox, oy, oz, dx, dy, dz);
    r = SHADE[0]; g = SHADE[1]; b = SHADE[2];
  } else {
    // 背景以负值标记：在色调映射后按屏幕坐标补上渐变
    r = -1; g = -1; b = -1;
    id = 0;
    if (dy < 0) {
      const tf = -oy / dy;
      g = -floorShadow(ox + tf * dx, oz + tf * dz);
    } else g = -1;
  }
  // 上盖玻璃：只算反射与轻微吸收
  if (Math.abs(dy) > 1e-9) {
    const tg = (glassY - oy) / dy;
    if (tg > EPS && tg < t) {
      const gx = ox + tg * dx;
      const gz = oz + tg * dz;
      if (gx * gx + gz * gz < MODEL.glass.r * MODEL.glass.r) {
        const ndv = Math.abs(dy);
        const F = 0.04 + 0.96 * (1 - ndv) ** 5;
        envAt(dx, -dy, dz, 0.02);
        const keep = 0.93 * (1 - F);
        if (r >= 0) { r = r * keep + ENV[0] * F; g = g * keep + ENV[1] * F; b = b * keep + ENV[2] * F; }
        else { PIX[3] = -2; PIX[0] = ENV[0] * F; PIX[1] = g; PIX[2] = ENV[2] * F; return; }
        id += 5000;
      }
    }
  }
  PIX[0] = r; PIX[1] = g; PIX[2] = b; PIX[3] = id;
}

function tone(v) {
  const x = Math.max(0, v) * 1.15;
  const y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return 255 * Math.min(1, y) ** (1 / 2.2);
}

/** 渲染一帧影棚画面（不含标注层），返回 RGBA。 */
export function renderScene(st, W, H) {
  const view = makeView(st.camera, W, H);
  setupFrame(st, view);
  setupCasters();
  const Bf = buffers(W, H);
  const { hdr, ids, bg, out, edge, bgShade } = Bf;
  // 背景像素在 hdr 里存：[地面可见度, 玻璃反射 r, 玻璃反射 b]
  const bgTag = (i) => {
    bg[i] = 1;
    hdr[i * 3] = PIX[3] === -2 ? PIX[0] : 0;
    hdr[i * 3 + 1] = -PIX[1];
    hdr[i * 3 + 2] = PIX[3] === -2 ? PIX[2] : 0;
    ids[i] = PIX[3] === -2 ? 4999 : 0;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      samplePixel(view, x + 0.5, y + 0.5);
      if (PIX[0] < 0 || PIX[3] === -2) { bgTag(i); continue; }
      bg[i] = 0;
      hdr[i * 3] = PIX[0]; hdr[i * 3 + 1] = PIX[1]; hdr[i * 3 + 2] = PIX[2];
      ids[i] = PIX[3];
    }
  }
  // 边缘补采样：与右、下邻居表面编号不同的像素再采 4 个旋转网格点
  const OFF = [[0.125, 0.375], [0.375, -0.125], [-0.125, -0.375], [-0.375, 0.125]];
  edge.fill(0);
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W - 1; x++) {
      const i = y * W + x;
      if (ids[i] !== ids[i + 1]) { edge[i] = 1; edge[i + 1] = 1; }
      if (ids[i] !== ids[i + W]) { edge[i] = 1; edge[i + W] = 1; }
    }
  }
  const gx0 = W / 2 - st.camera.shift * W;
  const gy0 = H * 0.46;
  const gR = Math.hypot(W, H) * 0.62;
  const bgAt = (x, y, vis, gr, gb, k) => {
    const d = Math.min(1, Math.hypot(x - gx0, (y - gy0) * 1.15) / gR);
    const w = 1 - d * d * (3 - 2 * d);
    const o = k * 3;
    for (let c = 0; c < 3; c++) {
      const lin = srgbToLinear(BG_EDGE[c] + (BG_CENTER[c] - BG_EDGE[c]) * w);
      bgShade[o + c] = lin * vis + (c === 0 ? gr : c === 2 ? gb : (gr + gb) / 2);
    }
  };
  for (let i = 0; i < W * H; i++) {
    if (!bg[i]) continue;
    const x = i % W;
    const y = (i / W) | 0;
    bgAt(x + 0.5, y + 0.5, hdr[i * 3 + 1], hdr[i * 3], hdr[i * 3 + 2], i);
  }
  for (let i = 0; i < W * H; i++) {
    if (!edge[i]) continue;
    const x = i % W;
    const y = (i / W) | 0;
    let r = bg[i] ? bgShade[i * 3] : hdr[i * 3];
    let g = bg[i] ? bgShade[i * 3 + 1] : hdr[i * 3 + 1];
    let b = bg[i] ? bgShade[i * 3 + 2] : hdr[i * 3 + 2];
    for (const [ox, oy] of OFF) {
      samplePixel(view, x + 0.5 + ox, y + 0.5 + oy);
      if (PIX[0] < 0 || PIX[3] === -2) {
        const tmp = bgShade.slice(i * 3, i * 3 + 3);
        bgAt(x + 0.5 + ox, y + 0.5 + oy, -PIX[1], PIX[3] === -2 ? PIX[0] : 0, PIX[3] === -2 ? PIX[2] : 0, i);
        r += bgShade[i * 3]; g += bgShade[i * 3 + 1]; b += bgShade[i * 3 + 2];
        bgShade.set(tmp, i * 3);
      } else { r += PIX[0]; g += PIX[1]; b += PIX[2]; }
    }
    bg[i] = 0;
    hdr[i * 3] = r / 5; hdr[i * 3 + 1] = g / 5; hdr[i * 3 + 2] = b / 5;
  }
  for (let i = 0; i < W * H; i++) {
    if (bg[i]) { hdr[i * 3] = bgShade[i * 3]; hdr[i * 3 + 1] = bgShade[i * 3 + 1]; hdr[i * 3 + 2] = bgShade[i * 3 + 2]; }
  }
  bloom(Bf, W, H);
  // 色调映射 + 暗角
  const vx0 = W / 2;
  const vy0 = H / 2;
  const vR = Math.hypot(vx0, vy0);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const d = Math.hypot(x - vx0, y - vy0) / vR;
      const vig = 1 - 0.32 * smoothstep(0.5, 1.05, d);
      out[i * 4] = tone(hdr[i * 3]) * vig;
      out[i * 4 + 1] = tone(hdr[i * 3 + 1]) * vig;
      out[i * 4 + 2] = tone(hdr[i * 3 + 2]) * vig;
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

/** 只给发光件与最亮高光的泛光：四分之一分辨率阈值 → 两次盒式模糊 → 加回。 */
function bloom(Bf, W, H) {
  const { hdr, glow, tmp } = Bf;
  const gw = Math.ceil(W / 4);
  const gh = Math.ceil(H / 4);
  glow.fill(0);
  const thr = 1.6;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const lum = 0.2126 * hdr[i] + 0.7152 * hdr[i + 1] + 0.0722 * hdr[i + 2];
      if (lum <= thr) continue;
      const k = (lum - thr) / lum / 16;
      const j = (((y >> 2) * gw) + (x >> 2)) * 3;
      for (let c = 0; c < 3; c++) glow[j + c] += hdr[i + c] * k;
    }
  }
  const blur = (src, dst, dxs, dys) => {
    const rad = 2;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let r = 0; let g = 0; let b = 0; let n = 0;
        for (let k = -rad; k <= rad; k++) {
          const xx = x + k * dxs;
          const yy = y + k * dys;
          if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
          const j = (yy * gw + xx) * 3;
          r += src[j]; g += src[j + 1]; b += src[j + 2]; n++;
        }
        const o = (y * gw + x) * 3;
        dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n;
      }
    }
  };
  blur(glow, tmp, 1, 0); blur(tmp, glow, 0, 1);
  blur(glow, tmp, 1, 0); blur(tmp, glow, 0, 1);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / 4 - 0.5));
    const y0 = fy | 0;
    const ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / 4 - 0.5));
      const x0 = fx | 0;
      const tx = fx - x0;
      const i = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = glow[(y0 * gw + x0) * 3 + c] * (1 - tx) + glow[(y0 * gw + x0 + 1) * 3 + c] * tx;
        const b = glow[((y0 + 1) * gw + x0) * 3 + c] * (1 - tx) + glow[((y0 + 1) * gw + x0 + 1) * 3 + c] * tx;
        hdr[i + c] += (a * (1 - ty) + b * ty) * 2.4;
      }
    }
  }
}

// ───────── 标注层 ─────────
const INK = 'rgba(239, 236, 228, 1)';
const INK_DIM = 'rgba(239, 236, 228, 0.6)';
const LEADER = 'rgba(239, 236, 228, 0.78)';
const PLATE = 'rgba(12, 13, 15, 0.74)';

function strokeGlyph(g, ch, x, y, size) {
  const strokes = PART_GLYPHS[ch];
  if (!strokes) return;
  g.save();
  g.translate(x, y);
  g.scale(size, size);
  g.lineWidth = GLYPH_WEIGHT;
  g.lineCap = 'butt';
  g.lineJoin = 'miter';
  for (const s of strokes) {
    g.beginPath();
    g.moveTo(s[0][0], s[0][1]);
    for (let i = 1; i < s.length; i++) {
      if (s[i] === 'z') g.closePath();
      else g.lineTo(s[i][0], s[i][1]);
    }
    g.stroke();
  }
  g.restore();
}

/** 规格行：Barlow 子集里的字照常排，⌀ 与 × 用代码画。返回宽度。 */
function drawSpec(g, text, x, baseline, size, color) {
  g.fillStyle = color;
  g.strokeStyle = color;
  g.font = `400 ${size}px "Barlow"`;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  let cx = x;
  let run = '';
  const flush = () => {
    if (!run) return;
    g.fillText(run, cx, baseline);
    cx += g.measureText(run).width;
    run = '';
  };
  for (const ch of text) {
    if (PART_GLYPHS[ch]) {
      flush();
      strokeGlyph(g, ch, cx, baseline - size * 0.86, size * 0.9);
      cx += size * 0.72;
    } else run += ch;
  }
  flush();
  return cx - x;
}

function drawCallouts(g, st, W, H) {
  const items = placeCallouts(st, W, H);
  const nameSize = Math.round(0.034 * H);
  const specSize = Math.round(0.02 * H);
  const idxSize = Math.round(0.017 * H);
  for (const it of items) {
    if (it.leader <= 0) continue;
    const { ax, ay, x: col, y } = it;
    const elbow = col - 30;
    g.save();
    g.fillStyle = INK;
    g.beginPath(); g.arc(ax, ay, 2.6, 0, 2 * Math.PI); g.fill();
    g.strokeStyle = 'rgba(239, 236, 228, 0.35)';
    g.lineWidth = 1;
    g.beginPath(); g.arc(ax, ay, 2.6 + 5 * it.leader, 0, 2 * Math.PI); g.stroke();
    const l1 = Math.hypot(elbow - ax, y - ay);
    const l2 = col - 10 - elbow;
    let len = (l1 + l2) * it.leader;
    g.strokeStyle = LEADER;
    g.lineWidth = 1.1;
    g.beginPath();
    g.moveTo(ax, ay);
    if (len <= l1) g.lineTo(ax + ((elbow - ax) * len) / l1, ay + ((y - ay) * len) / l1);
    else { g.lineTo(elbow, y); len -= l1; g.lineTo(elbow + len, y); }
    g.stroke();
    if (it.text > 0) {
      const dx = (1 - it.text) * 10;
      g.globalAlpha = it.text;
      g.fillStyle = st.params.accentColor;
      g.font = `500 ${idxSize}px "Barlow"`;
      g.textBaseline = 'alphabetic';
      g.fillText(it.index, col + dx, y - nameSize * 0.32);
      g.strokeStyle = INK;
      let gx = col + 28 + dx;
      for (const ch of it.name) { strokeGlyph(g, ch, gx, y - nameSize * 0.82, nameSize); gx += nameSize * 1.06; }
      drawSpec(g, it.spec, col + 28 + dx, y + specSize * 1.45, specSize, INK_DIM);
    }
    g.restore();
  }
}

function drawDimensions(g, st, W, H) {
  const view = makeView(st.camera, W, H);
  const size = Math.round(0.022 * H);
  for (const d of st.dims) {
    if (d.draw <= 0 || d.alpha <= 0) continue;
    const a = view.project(d.a);
    const b = view.project(d.b);
    if (!a || !b) continue;
    const k = d.draw;
    g.save();
    g.globalAlpha = d.alpha;
    g.strokeStyle = st.params.accentColor;
    g.lineWidth = 1.3;
    for (const [p, q] of d.ext) {
      const P = view.project(p);
      const Q = view.project(q);
      if (!P || !Q) continue;
      g.beginPath(); g.moveTo(P.x, P.y); g.lineTo(P.x + (Q.x - P.x) * k, P.y + (Q.y - P.y) * k); g.stroke();
    }
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    g.beginPath();
    g.moveTo(mx + (a.x - mx) * k, my + (a.y - my) * k);
    g.lineTo(mx + (b.x - mx) * k, my + (b.y - my) * k);
    g.stroke();
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    for (const p of [a, b]) {
      g.save(); g.translate(mx + (p.x - mx) * k, my + (p.y - my) * k); g.rotate(ang + Math.PI / 4);
      g.beginPath(); g.moveTo(-5, 0); g.lineTo(5, 0); g.stroke(); g.restore();
    }
    const ta = clamp((k - 0.55) / 0.45);
    if (ta > 0) {
      let ra = ang;
      if (ra > Math.PI / 2) ra -= Math.PI;
      if (ra < -Math.PI / 2) ra += Math.PI;
      // 字牌放在尺寸线背离器物的一侧，字永远不倒
      const c = view.project([0, MODEL.bezel.top * 0.5 + st.lifts.bowl, 0]);
      const side = c && (-(c.x - mx) * Math.sin(ra) + (c.y - my) * Math.cos(ra)) < 0 ? 1 : -1;
      g.translate(mx, my);
      g.rotate(ra);
      g.globalAlpha = d.alpha * ta;
      g.font = `500 ${size}px "Barlow"`;
      const w = g.measureText(d.text).width;
      const y0 = side < 0 ? -size * 1.55 : size * 0.3;
      g.fillStyle = PLATE;
      g.fillRect(-w / 2 - 7, y0, w + 14, size * 1.35);
      g.fillStyle = INK;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(d.text, 0, y0 + size * 1.05);
    }
    g.restore();
  }
}

function drawTitle(g, st, W, H) {
  const a = st.title.alpha;
  if (a <= 0) return;
  g.save();
  g.globalAlpha = a;
  const x = Math.round(0.06 * W);
  const big = Math.round(0.1 * H);
  g.fillStyle = INK;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.font = `400 ${big}px "MaShanZheng"`;
  g.fillText(st.title.brush, x, Math.round(0.19 * H));
  g.font = `500 ${Math.round(0.028 * H)}px "NotoSansSC"`;
  g.fillStyle = INK_DIM;
  g.fillText(st.title.line, x + 2, Math.round(0.245 * H));
  g.fillStyle = st.params.accentColor;
  g.fillRect(x + 2, Math.round(0.272 * H), Math.round(0.03 * W) * a, 2);
  g.restore();
}

/** 通用后期：影棚石墨调子、随主光变化的曝光、暗角与高光晕（glow 由 cardGlow 控制）。 */
export function studioFinish(rgba, w, h, st) {
  const out = new Uint8ClampedArray(rgba.length);
  const expo = 0.82 + 0.2 * st.lights.key;
  const halo = 0.18 + 0.32 * st.params.cardGlow;
  const cx = w / 2;
  const cy = h / 2;
  const R = Math.hypot(cx, cy);
  const sweepX = (0.5 + 0.35 * st.lights.sweepAngle) * w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const l = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
      const deep = 0.78 + 0.22 * l;
      const vig = 1 - 0.34 * smoothstep(0.45, 1.05, Math.hypot(x - cx, y - cy) / R);
      const lift = 1 + halo * smoothstep(0.62, 0.95, l) + 0.4 * st.lights.sweep * smoothstep(0.12 * w, 0, Math.abs(x - sweepX));
      for (let c = 0; c < 3; c++) out[i + c] = rgba[i + c] * deep * vig * expo * lift + (c === 2 ? 3 : 2) * (1 - l);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams(card, givenParams);
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const rgba = renderScene(st, W, H);
    const img = ctx2d.createImageData(W, H);
    img.data.set(rgba);
    ctx2d.putImageData(img, 0, 0);
    drawDimensions(ctx2d, st, W, H);
    drawCallouts(ctx2d, st, W, H);
    drawTitle(ctx2d, st, W, H);
  }

  function process(rgba, size) {
    if (!lastState) throw new Error(`${CARD_ID}: call apply(frame) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return studioFinish(rgba, w, h, lastState);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      lastState = null;
    },
  };
}
