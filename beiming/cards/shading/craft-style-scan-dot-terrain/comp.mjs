// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 lidar-survey 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/lidar-survey/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 扫描点地形 · 合成侧：全部用逐像素 JS 画在浮点缓冲里，再交给 Canvas2D 补仪表字。
// 一帧分四层：凝面（海床高度场三角形光栅化：斜阳黏土、等深细线、琥珀犁沟与剖面线、凝面前锋亮缝）
// → 回波点（按深度测试的软圆点：海藻按离底高度上色、海床沙色、扫描前锋发亮、被切割面切到的向上飘散）
// → 幽影（海藻长回与鲲影，叠加不写深度）→ 高阈值辉光、曝光、暗角，最后写成 8 位 RGBA。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4 } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  KELP_MAX_M, SECTION, SITE, SURVEY, TRACK, TRACK_LEN_M, baseFloor, evaluate, grooveProfile, kelpPatch, surveyWeight,
  trackAt,
} from './evaluate.mjs';

/** 屏上全部文字：只能用仓库字体子集里有的字（自测逐字核对）。乘号、上标、箭头和小图标都用代码画。 */
export const SCREEN_TEXT = Object.freeze({
  brush: Object.freeze(['北冥']),
  sans: Object.freeze(['航距', '已识别']),
  latin: Object.freeze(['0', '10', '20', 'm', 'km', '2', 'A', 'A·A', '2026.11', '0123456789.', 'M']),
});

const BRUSH = '"MaShanZheng"';
const SANS = '"NotoSansSC"';
const LATIN = '"Barlow"';

export const HEX = Object.freeze({
  void: '#04090C', fog: '#0B151A',
  kelpLo: '#173A3F', kelpMid: '#3F8A86', kelpHi: '#CBEAE2',
  sand: '#B4A78E', clay: '#BAB1A0', cool: '#2A333C', front: '#D8F6FF',
  ink: '#E3ECEA', dim: '#9DAEAB', faint: '#6C7D7A', bar: '#6DB39C',
});
const unit = (hex) => parseHexColor(hex).map((c) => c / 255);
const C = Object.freeze(Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, unit(v)])));

const FAR_HALF = 5e5;

// ---------- 海床高度场（1 米格，真实米）----------
const FLOOR_CELL = 1;
let floorMemo = null;

/** 海床高度、到犁沟中线的有符号距离、最近点的弧长比例，三张 1 米格。 */
export function floorGrid() {
  if (floorMemo) return floorMemo;
  const x0 = SITE.x0, z0 = SITE.z0;
  const nx = Math.round((SITE.x1 - x0) / FLOOR_CELL) + 1;
  const nz = Math.round((SITE.z1 - z0) / FLOOR_CELL) + 1;
  const height = new Float32Array(nx * nz);
  const dist = new Float32Array(nx * nz).fill(99);
  const arc = new Float32Array(nx * nz);
  // 逐段把影响范围（两侧 45 米）盖到格子上，只留最近的那段。
  const reach = 45;
  const { pts, cum, length } = TRACK;
  for (let s = 0; s < pts.length - 1; s++) {
    const [ax, az] = pts[s];
    const [bx, bz] = pts[s + 1];
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const segLen = Math.sqrt(len2);
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / FLOOR_CELL));
    const i1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / FLOOR_CELL));
    const j0 = Math.max(0, Math.floor((Math.min(az, bz) - reach - z0) / FLOOR_CELL));
    const j1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + reach - z0) / FLOOR_CELL));
    for (let j = j0; j <= j1; j++) {
      const qz = z0 + j * FLOOR_CELL;
      for (let i = i0; i <= i1; i++) {
        const qx = x0 + i * FLOOR_CELL;
        const w = clamp(((qx - ax) * ex + (qz - az) * ez) / len2, 0, 1);
        const d = Math.hypot(qx - ax - ex * w, qz - az - ez * w);
        const k = j * nx + i;
        if (d < Math.abs(dist[k])) {
          dist[k] = (ex * (qz - az) - ez * (qx - ax)) >= 0 ? d : -d;
          arc[k] = (cum[s] + w * segLen) / length;
        }
      }
    }
  }
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      height[k] = baseFloor(x0 + i * FLOOR_CELL, z0 + j * FLOOR_CELL) + grooveProfile(dist[k], arc[k]);
    }
  }
  floorMemo = { x0, z0, nx, nz, height, dist, arc };
  return floorMemo;
}

/** 在 1 米格上双线性取值。 */
export function sampleGrid(g, arr, x, z) {
  const fx = clamp((x - g.x0) / FLOOR_CELL, 0, g.nx - 1.0001);
  const fz = clamp((z - g.z0) / FLOOR_CELL, 0, g.nz - 1.0001);
  const i = Math.floor(fx), j = Math.floor(fz);
  const u = fx - i, v = fz - j;
  const k = j * g.nx + i;
  const top = arr[k] + (arr[k + 1] - arr[k]) * u;
  const bot = arr[k + g.nx] + (arr[k + g.nx + 1] - arr[k + g.nx]) * u;
  return top + (bot - top) * v;
}

// ---------- 回波点 ----------
const returnsMemo = new Map();

/**
 * 全部回波点（与时间无关，生成一次）：海床回波沿斜向扫描行排开（行距、点距都是真实米，带轻抖动与隔行明暗差），
 * 海藻回波是一根根茎上的稀疏点加冠顶一团。y 是显示高度（海床起伏乘夸张倍数，海藻离底高度不夸张）。
 */
export function surveyReturns(exag) {
  const key = exag.toFixed(4);
  if (returnsMemo.has(key)) return returnsMemo.get(key);
  const g = floorGrid();
  const X = [], Y = [], Z = [], HAG = [], CLS = [], INT = [];
  const inSite = (x, z) => x >= SITE.x0 && x <= SITE.x1 && z >= SITE.z0 && z <= SITE.z1;

  // 海床：扫描行与东西向成 8 度，行距 0.74 米、点距 0.70 米。
  const tilt = 0.14, ct = Math.cos(tilt), st = Math.sin(tilt);
  const lineGap = 0.74, dotGap = 0.7, uMax = 262, vMax = 194;
  let row = 0;
  for (let v = -vMax; v <= vMax; v += lineGap, row++) {
    const rowBias = row % 9 === 0 ? -0.11 : row % 9 === 4 ? 0.05 : 0;
    let col = 0;
    for (let s = -uMax; s <= uMax; s += dotGap, col++) {
      const su = s + (hash2d(row, col, 901) - 0.5) * 0.36;
      const sv = v + (hash2d(row, col, 902) - 0.5) * 0.14;
      const x = su * ct - sv * st, z = su * st + sv * ct;
      if (!inSite(x, z)) continue;
      // 海藻冠下只有一部分激光打到海床：按林密度稀疏。
      if (hash2d(row, col, 904) < 0.55 * smoothstep(0.4, 0.56, kelpPatch(x, z))) continue;
      const h = sampleGrid(g, g.height, x, z);
      X.push(x); Y.push(h * exag); Z.push(z); HAG.push(0); CLS.push(0);
      INT.push(clamp(0.5 + 0.36 * hash2d(row, col, 903) + rowBias, 0, 1));
    }
  }
  const seabedCount = X.length;

  // 海藻：5.4 米抖动格，按大尺度斑块留出林间空地。
  const gap = 4.8;
  const ni = Math.floor((SITE.x1 - SITE.x0) / gap), nj = Math.floor((SITE.z1 - SITE.z0) / gap);
  const hist = new Float32Array(Math.ceil((KELP_MAX_M + 2) * 2));
  for (let i = 0; i < ni; i++) {
    for (let j = 0; j < nj; j++) {
      const x = SITE.x0 + (i + 0.5) * gap + (hash2d(i, j, 711) - 0.5) * gap * 0.8;
      const z = SITE.z0 + (j + 0.5) * gap + (hash2d(i, j, 712) - 0.5) * gap * 0.8;
      const patch = kelpPatch(x, z);
      if (patch < 0.4 || hash2d(i, j, 713) < 0.12) continue;
      const tall = clamp(7 + (patch - 0.4) * 40 + (hash2d(i, j, 714) - 0.5) * 6, 5, KELP_MAX_M);
      const ground = sampleGrid(g, g.height, x, z) * exag;
      const lx = (hash2d(i, j, 715) - 0.5) * 0.16, lz = (hash2d(i, j, 716) - 0.5) * 0.16;
      const id = i * 1000 + j;
      const push = (px, hag, pz, inten) => {
        if (!inSite(px, pz)) return;
        X.push(px); Y.push(ground + hag); Z.push(pz); HAG.push(hag); CLS.push(1); INT.push(inten);
        hist[Math.min(hist.length - 1, Math.floor(hag * 2))] += 1;
      };
      const stalk = Math.floor((0.8 * tall) / 0.85);
      for (let k = 0; k < stalk; k++) {
        const hy = (k + 0.5) * 0.85;
        push(x + lx * hy, hy, z + lz * hy, 0.35 + 0.4 * hash2d(id, k, 717));
      }
      const crownR = 2 + 0.13 * tall, crownDepth = 0.32 * tall;
      const leaves = 24 + Math.floor(26 * hash2d(i, j, 718));
      for (let k = 0; k < leaves; k++) {
        const q = hash2d(id, k, 719);
        const hag = tall - crownDepth * q * q;
        const r = crownR * Math.sqrt(hash2d(id, k, 720)) * (1 - 0.35 * q * q);
        const a = TAU * hash2d(id, k, 721);
        push(x + lx * hag + r * Math.cos(a), hag, z + lz * hag + r * Math.sin(a), 0.45 + 0.55 * hash2d(id, k, 722));
      }
    }
  }

  const n = X.length;
  const out = {
    n, seabedCount,
    x: Float32Array.from(X), y: Float32Array.from(Y), z: Float32Array.from(Z),
    hag: Float32Array.from(HAG), cls: Uint8Array.from(CLS), inten: Float32Array.from(INT),
    weight: new Float32Array(n), hist,
  };
  for (let i = 0; i < n; i++) out.weight[i] = surveyWeight(out.x[i], out.z[i]);
  returnsMemo.set(key, out);
  return out;
}

// ---------- 凝面网格（3 米格）----------
const SHELL_CELL = 2;
const shellMemo = new Map();

/** 太阳从西北方向低位照来（北为 -z）。 */
function sunDir(elevDeg) {
  const e = (elevDeg * Math.PI) / 180;
  const c = Math.cos(e) * Math.SQRT1_2;
  return [-c, Math.sin(e), -c];
}

/**
 * 凝面顶点：显示位置、预先算好的受光颜色（斜阳 + 天光 + 凹处压暗 + 脊上提亮）、量区权重、
 * 到犁沟的有符号距离与弧长比例、相对剖面线的沿线坐标与垂距。
 */
export function surveyShell(exag, sunElevDeg) {
  const key = `${exag.toFixed(4)}|${sunElevDeg.toFixed(3)}`;
  if (shellMemo.has(key)) return shellMemo.get(key);
  const g = floorGrid();
  const nx = Math.round((SITE.x1 - SITE.x0) / SHELL_CELL) + 1;
  const nz = Math.round((SITE.z1 - SITE.z0) / SHELL_CELL) + 1;
  const n = nx * nz;
  const vx = new Float32Array(n), vy = new Float32Array(n), vz = new Float32Array(n);
  const lr = new Float32Array(n), lg = new Float32Array(n), lb = new Float32Array(n);
  const wgt = new Float32Array(n), sd = new Float32Array(n), arc = new Float32Array(n);
  const sa = new Float32Array(n), sp = new Float32Array(n);
  const L = sunDir(sunElevDeg);
  const H = (x, z) => sampleGrid(g, g.height, x, z);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = SITE.x0 + i * SHELL_CELL, z = SITE.z0 + j * SHELL_CELL;
      const h = H(x, z);
      const gx = ((H(x + 1.5, z) - H(x - 1.5, z)) / 3) * exag;
      const gz = ((H(x, z + 1.5) - H(x, z - 1.5)) / 3) * exag;
      const inv = 1 / Math.hypot(gx, 1, gz);
      const nX = -gx * inv, nY = inv, nZ = -gz * inv;
      const ndl = Math.max(0, nX * L[0] + nY * L[1] + nZ * L[2]);
      let ring = 0;
      for (let a = 0; a < 8; a++) ring += H(x + 6 * Math.cos((a * TAU) / 8), z + 6 * Math.sin((a * TAU) / 8));
      const cup = (ring / 8 - h) * exag; // 正值：凹处
      const ao = clamp(1 - cup * 0.2, 0.55, 1.08);
      const crest = clamp(-cup * 0.16, 0, 0.22);
      const lit = (0.2 + 0.12 * nY + 1.02 * ndl) * ao;
      const cool = 0.2 * (1 - Math.min(1, ndl * 2.2));
      lr[k] = C.clay[0] * (lit + crest) + C.cool[0] * cool;
      lg[k] = C.clay[1] * (lit + crest) + C.cool[1] * cool;
      lb[k] = C.clay[2] * (lit + crest) + C.cool[2] * cool;
      vx[k] = x; vy[k] = h * exag; vz[k] = z;
      wgt[k] = surveyWeight(x, z);
      sd[k] = sampleGrid(g, g.dist, x, z);
      arc[k] = sampleGrid(g, g.arc, x, z);
      const rx = x - SECTION.cx, rz = z - SECTION.cz;
      sa[k] = rx * SECTION.dx + rz * SECTION.dz;
      sp[k] = -rx * SECTION.dz + rz * SECTION.dx;
    }
  }
  const out = { nx, nz, n, vx, vy, vz, lr, lg, lb, wgt, sd, arc, sa, sp };
  shellMemo.set(key, out);
  return out;
}

// ---------- 剖面：从真实回波点算深宽 ----------
const sectionMemo = new Map();

function profileStats(samples, binW) {
  // samples: [[a, h], ...]，按沿线坐标分箱取中位数，再找谷底、两侧土埂和半深宽。
  const half = SECTION.half;
  const nb = Math.round((2 * half) / binW);
  const bins = Array.from({ length: nb }, () => []);
  for (const [a, h] of samples) bins[Math.min(nb - 1, Math.max(0, Math.floor((a + half) / binW)))].push(h);
  const mid = bins.map((b) => {
    if (!b.length) return null;
    const s = [...b].sort((p, q) => p - q);
    return s.length % 2 ? s[(s.length - 1) / 2] : 0.5 * (s[s.length / 2 - 1] + s[s.length / 2]);
  });
  const at = (i) => -half + (i + 0.5) * binW;
  let lo = -1;
  for (let i = 0; i < nb; i++) if (mid[i] !== null && Math.abs(at(i)) < 15 && (lo < 0 || mid[i] < mid[lo])) lo = i;
  let leftTop = -Infinity, rightTop = -Infinity;
  for (let i = 0; i < nb; i++) {
    if (mid[i] === null) continue;
    if (i < lo) leftTop = Math.max(leftTop, mid[i]);
    if (i > lo) rightTop = Math.max(rightTop, mid[i]);
  }
  const crest = 0.5 * (leftTop + rightTop);
  const depth = crest - mid[lo];
  const level = mid[lo] + depth / 2;
  const cross = (dir) => {
    for (let i = lo; dir < 0 ? i > 0 : i < nb - 1; i += dir) {
      const j = i + dir;
      if (mid[i] === null || mid[j] === null) continue;
      if (mid[i] <= level && mid[j] > level) return at(i) + ((level - mid[i]) / (mid[j] - mid[i])) * (at(j) - at(i));
    }
    return at(dir < 0 ? 0 : nb - 1);
  };
  const left = cross(-1), right = cross(1);
  return { mid, binW, depth, width: right - left, left, right, lo: at(lo), troughH: mid[lo], crest, level };
}

/** 横切线两侧 1.4 米内的海床回波（真实米），以及据此算出的深与半深宽。 */
export function sectionFromReturns(exag) {
  const key = exag.toFixed(4);
  if (sectionMemo.has(key)) return sectionMemo.get(key);
  const R = surveyReturns(exag);
  const raw = [];
  for (let i = 0; i < R.seabedCount; i++) {
    const rx = R.x[i] - SECTION.cx, rz = R.z[i] - SECTION.cz;
    const a = rx * SECTION.dx + rz * SECTION.dz;
    const p = -rx * SECTION.dz + rz * SECTION.dx;
    if (Math.abs(p) < 1.4 && Math.abs(a) <= SECTION.half) raw.push([a, R.y[i] / exag]);
  }
  const stats = profileStats(raw, 1.5);
  const out = { pts: raw, ...stats };
  sectionMemo.set(key, out);
  return out;
}

/** 同一位置直接在高度场上细采样得到的深宽，作为自测的对照。 */
export function sectionFromGrid() {
  const g = floorGrid();
  const s = [];
  for (let a = -SECTION.half; a <= SECTION.half; a += 0.25) {
    s.push([a, sampleGrid(g, g.height, SECTION.cx + a * SECTION.dx, SECTION.cz + a * SECTION.dz)]);
  }
  return profileStats(s, 0.5);
}

// ---------- 相机 ----------
/** 视图：lookAt 矩阵、焦距（像素）与屏幕中心。 */
export function makeView(cam, W, H) {
  const m = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const focal = (H / 2) / Math.tan((cam.fov * Math.PI) / 360);
  return {
    m, focal, cx: W / 2, cy: H / 2,
    project(x, y, z) {
      const ex = m[0] * x + m[4] * y + m[8] * z + m[12];
      const ey = m[1] * x + m[5] * y + m[9] * z + m[13];
      const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
      if (depth < 1) return null;
      return { x: W / 2 + (focal * ex) / depth, y: H / 2 - (focal * ey) / depth, depth };
    },
  };
}

// ---------- 凝面光栅化 ----------
function drawShell(buf, zb, W, H, view, shell, st, accent) {
  const F2 = st.fuseX;
  if (F2 < -FAR_HALF) return;
  const { m, focal } = view;
  const { n, nx, nz, vx, vy, vz } = shell;
  const sx = new Float32Array(n), sy = new Float32Array(n), dep = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const x = vx[k], y = vy[k], z = vz[k];
    const ex = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ey = m[1] * x + m[5] * y + m[9] * z + m[13];
    const d = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
    dep[k] = d;
    if (d < 1) continue;
    sx[k] = W / 2 + (focal * ex) / d;
    sy[k] = H / 2 - (focal * ey) / d;
  }
  const exag = st.params.reliefExag;
  const contourStep = exag; // 每 1 真实米一条等深细线
  const traceU = st.traceU;
  const headSpan = 6 / TRACK_LEN_M;
  const secA = st.section.alpha, secReach = SECTION.half * st.section.draw;
  // 每个三角形要插值的量：深度、受光三色、显示高度、犁沟距离、弧长、x、量区、剖面两坐标
  const attrs = [dep, shell.lr, shell.lg, shell.lb, vy, shell.sd, shell.arc, vx, shell.wgt, shell.sa, shell.sp];
  const NA = attrs.length;
  const base = new Float64Array(NA), gxA = new Float64Array(NA), gyA = new Float64Array(NA), val = new Float64Array(NA);

  const tri = (a, b, c) => {
    if (dep[a] < 1 || dep[b] < 1 || dep[c] < 1) return;
    if (shell.wgt[a] < 0.004 && shell.wgt[b] < 0.004 && shell.wgt[c] < 0.004) return;
    if (vx[a] > F2 && vx[b] > F2 && vx[c] > F2) return;
    const x0 = sx[a], y0 = sy[a], x1 = sx[b], y1 = sy[b], x2 = sx[c], y2 = sy[c];
    const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
    if (Math.abs(area) < 1e-6) return;
    let minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    let maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
    let minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    let maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
    if (minX > maxX || minY > maxY) return;
    const inv = 1 / area;
    for (let q = 0; q < NA; q++) {
      const A = attrs[q];
      const a0 = A[a], d1 = A[b] - a0, d2 = A[c] - a0;
      base[q] = a0;
      gxA[q] = (d1 * (y2 - y0) - d2 * (y1 - y0)) * inv;
      gyA[q] = (d2 * (x1 - x0) - d1 * (x2 - x0)) * inv;
    }
    // 细线宽度按屏幕导数换算：远近都是一两像素。
    const fwH = (Math.abs(gxA[4]) + Math.abs(gyA[4])) / contourStep + 1e-6;
    const fwD = Math.abs(gxA[5]) + Math.abs(gyA[5]) + 1e-6;
    const fwP = Math.abs(gxA[10]) + Math.abs(gyA[10]) + 1e-6;
    // 有符号距离在中轴两侧会翻号，只有三个顶点都贴着犁沟的三角形才画细线，免得冒出假线。
    const nearTrack = Math.max(Math.abs(shell.sd[a]), Math.abs(shell.sd[b]), Math.abs(shell.sd[c])) < 9;
    const sgn = area > 0 ? 1 : -1;
    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const e0 = ((x1 - x0) * (cy - y0) - (y1 - y0) * (cx - x0)) * sgn;
        const e1 = ((x2 - x1) * (cy - y1) - (y2 - y1) * (cx - x1)) * sgn;
        const e2 = ((x0 - x2) * (cy - y2) - (y0 - y2) * (cx - x2)) * sgn;
        if (e0 < 0 || e1 < 0 || e2 < 0) continue;
        const dx = cx - x0, dy = cy - y0;
        for (let q = 0; q < NA; q++) val[q] = base[q] + gxA[q] * dx + gyA[q] * dy;
        const depth = val[0];
        const idx = py * W + px;
        if (depth >= zb[idx]) continue;
        const behind = F2 - val[7];
        if (behind < 0) continue;
        const w = val[8];
        if (w < 0.004) continue;
        let r = val[1], g = val[2], bl = val[3];
        // 等深细线：每 5 条一条略重，远处淡出。
        const hc = val[4] / contourStep;
        const fr = hc - Math.floor(hc);
        const near = smoothstep(1100, 280, depth);
        const line = (1 - smoothstep(0.45, 1.3, Math.min(fr, 1 - fr) / fwH)) * near;
        const major = Math.abs(Math.round(hc)) % 5 === 0 ? 0.2 : 0.1;
        const dk = 1 - major * line;
        r *= dk; g *= dk; bl *= dk;
        // 凝面前锋：一道冷白亮缝，缝后几十米是一段半透的冷青过渡带，再往后才是满的黏土色。
        const fill = smoothstep(1.5, 45, behind);
        const glaze = (1 - smoothstep(4, 40, behind)) * 0.55;
        r = lerp(r, C.kelpMid[0] * 1.6 * r / (C.clay[0] + 1e-6) * 0.62, glaze);
        g = lerp(g, C.kelpMid[1] * 1.6 * g / (C.clay[1] + 1e-6) * 0.62, glaze);
        bl = lerp(bl, C.kelpMid[2] * 1.6 * bl / (C.clay[2] + 1e-6) * 0.62, glaze);
        r = lerp(C.front[0] * 0.08, r, fill); g = lerp(C.front[1] * 0.08, g, fill); bl = lerp(C.front[2] * 0.08, bl, fill);
        const seam = 1.6 * Math.exp(-behind / 1.1);
        r += C.front[0] * seam; g += C.front[1] * seam; bl += C.front[2] * seam;
        // 犁沟：琥珀细线沿弧长依次点亮，亮头更亮更宽。
        if (traceU > 0) {
          const sd = Math.abs(val[5]);
          const halo = (1 - smoothstep(0, 5, sd)) * 0.07;
          if (nearTrack && val[6] <= traceU + 0.002) {
            const cov = 1 - smoothstep(0.55, 1.35, sd / fwD);
            const head = traceU < 0.999 ? Math.exp(-Math.abs(val[6] - traceU) / headSpan) : 0;
            const glow = 1 - smoothstep(0.8, 3.2, sd / fwD);
            r = lerp(r, accent[0], cov * 0.88) + accent[0] * (head * glow * 1.7 + halo);
            g = lerp(g, accent[1], cov * 0.88) + accent[1] * (head * glow * 1.7 + halo);
            bl = lerp(bl, accent[2], cov * 0.88) + accent[2] * (head * glow * 1.7 + halo);
          }
        }
        // 剖面线：沿剖面方向从中点向两端划开。
        if (secA > 0 && Math.abs(val[9]) <= secReach) {
          const cov = (1 - smoothstep(0.6, 1.6, Math.abs(val[10]) / fwP)) * secA;
          r = lerp(r, accent[0] * 1.15, cov); g = lerp(g, accent[1] * 1.15, cov); bl = lerp(bl, accent[2] * 1.15, cov);
        }
        const fog = 0.7 * (1 - Math.exp(-depth / 1700));
        r = lerp(r, C.fog[0], fog); g = lerp(g, C.fog[1], fog); bl = lerp(bl, C.fog[2], fog);
        const o = idx * 3;
        buf[o] = lerp(C.void[0], r, w); buf[o + 1] = lerp(C.void[1], g, w); buf[o + 2] = lerp(C.void[2], bl, w);
        zb[idx] = depth;
      }
    }
  };

  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      tri(a, b, d);
      tri(a, d, c);
    }
  }
}

// ---------- 回波点 ----------
function kelpRamp(u, out) {
  const t = clamp(u, 0, 1);
  if (t < 0.42) {
    const k = t / 0.42;
    for (let c = 0; c < 3; c++) out[c] = lerp(C.kelpLo[c], C.kelpMid[c], k);
  } else {
    const k = (t - 0.42) / 0.58;
    for (let c = 0; c < 3; c++) out[c] = lerp(C.kelpMid[c], C.kelpHi[c], k);
  }
  return out;
}

/** 一个点在这一帧的存在量与飘升（纯函数，自测直接调用）。返回 [k, lift, glow]。 */
export function returnPresence(cls, x, hag, weight, st, out = [0, 0, 0]) {
  out[0] = 0; out[1] = 0; out[2] = 0;
  if (x >= st.sweepX) return out;
  let k = 1, lift = 0, glow = 0;
  if (cls === 1) {
    const above = hag - st.cutY;
    if (above > 0 && weight > 0) {
      lift = (above * 1.9 + above * above * 0.3) * weight;
      k *= 1 - weight * smoothstep(0, 4.5, above);
      glow = weight * smoothstep(0, 3, above);
    }
    if (st.cutY < 40) glow += weight * Math.exp(-Math.abs(above) / 0.8) * 0.7;
  } else if (st.fuseX > -FAR_HALF) {
    k *= 1 - weight * smoothstep(-1, 9, st.fuseX - x);
  }
  out[0] = k; out[1] = lift; out[2] = glow;
  return out;
}

function splat(buf, zb, W, H, sx, sy, depth, rad, r, g, b, cover, additive) {
  if (rad < 0.75) {
    const px = Math.floor(sx), py = Math.floor(sy);
    if (px < 0 || py < 0 || px >= W || py >= H) return;
    const idx = py * W + px;
    if (depth >= zb[idx] + 0.4) return;
    const a = cover * clamp((rad / 0.75) ** 2, 0.25, 1);
    const o = idx * 3;
    if (additive) { buf[o] += r * a; buf[o + 1] += g * a; buf[o + 2] += b * a; return; }
    buf[o] = lerp(buf[o], r, a); buf[o + 1] = lerp(buf[o + 1], g, a); buf[o + 2] = lerp(buf[o + 2], b, a);
    if (a > 0.5) zb[idx] = depth;
    return;
  }
  const x0 = Math.max(0, Math.floor(sx - rad)), x1 = Math.min(W - 1, Math.floor(sx + rad));
  const y0 = Math.max(0, Math.floor(sy - rad)), y1 = Math.min(H - 1, Math.floor(sy + rad));
  const r2 = rad * rad;
  for (let py = y0; py <= y1; py++) {
    const dy = py + 0.5 - sy;
    for (let px = x0; px <= x1; px++) {
      const dx = px + 0.5 - sx;
      const q = (dx * dx + dy * dy) / r2;
      if (q > 1) continue;
      const idx = py * W + px;
      if (depth >= zb[idx] + 0.4) continue;
      const shade = 1 - 0.32 * q; // 圆点边缘略暗，读成一颗颗小球
      const o = idx * 3;
      if (additive) {
        buf[o] += r * shade * cover; buf[o + 1] += g * shade * cover; buf[o + 2] += b * shade * cover;
      } else {
        buf[o] = lerp(buf[o], r * shade, cover); buf[o + 1] = lerp(buf[o + 1], g * shade, cover); buf[o + 2] = lerp(buf[o + 2], b * shade, cover);
        if (cover > 0.5) zb[idx] = depth;
      }
    }
  }
}

function drawReturns(buf, zb, W, H, view, R, st) {
  const { m, focal } = view;
  const dot = st.params.dotSizeM;
  const sweeping = st.sweepX > -FAR_HALF && st.sweepX < FAR_HALF;
  const pres = [0, 0, 0];
  const rgb = [0, 0, 0];
  for (let i = 0; i < R.n; i++) {
    const x = R.x[i];
    if (x >= st.sweepX) continue;
    const cls = R.cls[i], w = R.weight[i];
    returnPresence(cls, x, R.hag[i], w, st, pres);
    const k = pres[0];
    if (k < 0.02) continue;
    const y = R.y[i] + pres[1], z = R.z[i];
    const ex = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ey = m[1] * x + m[5] * y + m[9] * z + m[13];
    const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
    if (depth < 1) continue;
    const sx = W / 2 + (focal * ex) / depth, sy = H / 2 - (focal * ey) / depth;
    if (sx < -6 || sy < -6 || sx > W + 6 || sy > H + 6) continue;
    const hot = sweeping ? Math.exp(-(st.sweepX - x) / 5) : 0;
    const inten = R.inten[i];
    if (cls === 1) {
      kelpRamp(R.hag[i] / KELP_MAX_M, rgb);
      const v = lerp(0.55, 1.18, inten);
      rgb[0] *= v; rgb[1] *= v; rgb[2] *= v;
    } else {
      const v = lerp(0.42, 1.0, inten);
      rgb[0] = C.sand[0] * v; rgb[1] = C.sand[1] * v; rgb[2] = C.sand[2] * v;
    }
    const dim = lerp(0.36, 1, w); // 量区外只留暗点
    const gl = clamp(pres[2], 0, 1) * 0.85, ht = clamp(hot, 0, 1);
    const fog = 0.72 * (1 - Math.exp(-depth / 1500));
    for (let c = 0; c < 3; c++) {
      let v = rgb[c] * dim;
      v = lerp(v, C.front[c] * 1.3, gl);
      v = lerp(v, C.front[c] * 1.8, ht);
      rgb[c] = lerp(v, C.fog[c], fog);
    }
    const rad = clamp((dot * 0.5 * focal) / depth, 0.45, 3.4) * (0.55 + 0.45 * k) * (1 + 0.7 * ht);
    splat(buf, zb, W, H, sx, sy, depth, rad, rgb[0], rgb[1], rgb[2], Math.min(1, k * 1.2), false);
  }
}

// ---------- 幽影：海藻长回与鲲影 ----------
let kunMemo = null;
const GHOST = C.front.map((v, c) => lerp(v, C.kelpMid[c], 0.45));

/** 鲲的点影（局部坐标：u 向前、v 向右、w 向上；单位米）。 */
export function kunCloud() {
  if (kunMemo) return kunMemo;
  const P = [];
  const len = 64;
  for (let i = 0; i < 1500; i++) {
    const s = hash2d(i, 1, 931);
    const a = TAU * hash2d(i, 2, 931);
    const girth = 7.2 * Math.pow(Math.sin(Math.PI * (0.06 + 0.9 * s)), 0.7) * (s > 0.8 ? 1 - (s - 0.8) * 1.6 : 1);
    P.push([(s - 0.5) * len, girth * Math.cos(a), 0.78 * girth * Math.sin(a)]);
  }
  for (let i = 0; i < 360; i++) {
    const q = hash2d(i, 3, 931), side = hash2d(i, 4, 931) < 0.5 ? -1 : 1, spread = hash2d(i, 5, 931);
    P.push([-len / 2 - 15 * q, (spread - 0.5) * 1.2, side * (2 + 11 * q) * (0.35 + 0.65 * spread)]);
  }
  for (let i = 0; i < 320; i++) {
    const q = hash2d(i, 6, 931), side = i % 2 ? -1 : 1, sp = hash2d(i, 7, 931);
    P.push([6 - 10 * q - 6 * sp, side * (6 + 16 * sp), -1.5 - 2 * q]);
  }
  kunMemo = P;
  return P;
}

function drawGhosts(buf, zb, W, H, view, R, st) {
  const { m, focal } = view;
  const project = (x, y, z) => {
    const ex = m[0] * x + m[4] * y + m[8] * z + m[12];
    const ey = m[1] * x + m[5] * y + m[9] * z + m[13];
    const depth = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
    return depth < 1 ? null : [W / 2 + (focal * ex) / depth, H / 2 - (focal * ey) / depth, depth];
  };
  if (st.ghostA > 0) {
    for (let i = R.seabedCount; i < R.n; i++) {
      const w = R.weight[i];
      if (w < 0.05 || R.hag[i] > st.regrowY) continue;
      const q = project(R.x[i], R.y[i], R.z[i]);
      if (!q) continue;
      const a = st.ghostA * w * (0.025 + 0.035 * R.inten[i]) * (1 - smoothstep(st.regrowY - 3, st.regrowY, R.hag[i]) * 0.6);
      const rad = Math.max(0.8, clamp((st.params.dotSizeM * 0.6 * focal) / q[2], 0.5, 3));
      splat(buf, zb, W, H, q[0], q[1], q[2], rad, GHOST[0], GHOST[1], GHOST[2], a, true);
    }
  }
  if (st.kunA > 0) {
    const g = floorGrid();
    const end = trackAt(1);
    const run = -40 + 110 * st.kunU;
    const ox = end.x + end.tx * run, oz = end.z + end.tz * run;
    const oy = sampleGrid(g, g.height, ox, oz) * st.params.reliefExag + 9;
    const fx = end.tx, fz = end.tz, rx = -end.tz, rz = end.tx;
    for (const [u, v, w] of kunCloud()) {
      const sway = 2.4 * Math.sin(st.t * 3.1 - u * 0.09) * clamp((-u + 10) / 50, 0, 1);
      const q = project(ox + fx * u + rx * (v + sway), oy + w, oz + fz * u + rz * (v + sway));
      if (!q) continue;
      const rad = Math.max(0.9, clamp((0.6 * focal) / q[2], 0.5, 2.2));
      splat(buf, zb, W, H, q[0], q[1], q[2], rad, GHOST[0], GHOST[1], GHOST[2], 0.11 * st.kunA, true);
    }
  }
}

/** 逐像素画一帧（不含仪表字）。返回线性浮点缓冲、深度缓冲与视图。 */
export function renderSurveyFrame(st, W, H) {
  const p = st.params;
  const R = surveyReturns(p.reliefExag);
  const shell = surveyShell(p.reliefExag, p.sunElevDeg);
  const view = makeView(st.camera, W, H);
  const buf = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { buf[i * 3] = C.void[0]; buf[i * 3 + 1] = C.void[1]; buf[i * 3 + 2] = C.void[2]; }
  const zb = new Float32Array(W * H).fill(Infinity);
  const accent = unit(p.accentColor);
  drawShell(buf, zb, W, H, view, shell, st, accent);
  drawReturns(buf, zb, W, H, view, R, st);
  drawGhosts(buf, zb, W, H, view, R, st);
  return { buf, zb, view };
}

// ---------- 后期：高阈值辉光、曝光、暗角、软肩 ----------
const BLOOM_KNEE = 0.82;

/** 软肩：shoulder 以上按指数收向 1，亮缝不会切成一块死白。 */
function toByte(val, shoulder) {
  const v = val > shoulder ? shoulder + (1 - shoulder) * (1 - Math.exp(-(val - shoulder) / (1 - shoulder))) : val;
  return Math.round(clamp(v, 0, 1) * 255);
}

export function gradeFrame(buf, W, H, post, out) {
  const q = 4;
  const qw = Math.ceil(W / q), qh = Math.ceil(H / q);
  let glow = new Float32Array(qw * qh * 3);
  if (post.bloom > 0) {
    for (let y = 0; y < H; y++) {
      const by = Math.floor(y / q);
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 3;
        const r = buf[o], g = buf[o + 1], b = buf[o + 2];
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum <= BLOOM_KNEE) continue;
        const k = (lum - BLOOM_KNEE) / lum / (q * q);
        const t = (by * qw + Math.floor(x / q)) * 3;
        glow[t] += r * k; glow[t + 1] += g * k; glow[t + 2] += b * k;
      }
    }
    const tmp = new Float32Array(glow.length);
    const blur = (src, dst, horiz, rad) => {
      const n = 2 * rad + 1;
      for (let y = 0; y < qh; y++) {
        for (let x = 0; x < qw; x++) {
          let r = 0, g = 0, b = 0;
          for (let s = -rad; s <= rad; s++) {
            const xx = horiz ? clamp(x + s, 0, qw - 1) : x;
            const yy = horiz ? y : clamp(y + s, 0, qh - 1);
            const o = (yy * qw + xx) * 3;
            r += src[o]; g += src[o + 1]; b += src[o + 2];
          }
          const o = (y * qw + x) * 3;
          dst[o] = r / n; dst[o + 1] = g / n; dst[o + 2] = b / n;
        }
      }
    };
    for (let pass = 0; pass < 2; pass++) { blur(glow, tmp, true, 3); blur(tmp, glow, false, 3); }
  } else {
    glow = null;
  }
  const exposure = post.exposure, vig = post.vignette, gain = post.bloom;
  const shoulder = 0.84;
  for (let y = 0; y < H; y++) {
    const fy = Math.min(qh - 1.001, Math.max(0, (y + 0.5) / q - 0.5));
    const y0 = Math.floor(fy), v = fy - y0;
    const ny = (y + 0.5) / H - 0.5;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      let r = buf[o], g = buf[o + 1], b = buf[o + 2];
      if (glow) {
        const fx = Math.min(qw - 1.001, Math.max(0, (x + 0.5) / q - 0.5));
        const x0 = Math.floor(fx), u = fx - x0;
        const i00 = (y0 * qw + x0) * 3, i10 = i00 + 3, i01 = i00 + qw * 3, i11 = i01 + 3;
        for (let c = 0; c < 3; c++) {
          const top = glow[i00 + c] + (glow[i10 + c] - glow[i00 + c]) * u;
          const bot = glow[i01 + c] + (glow[i11 + c] - glow[i01 + c]) * u;
          const add = (top + (bot - top) * v) * gain;
          if (c === 0) r += add; else if (c === 1) g += add; else b += add;
        }
      }
      const nx = ((x + 0.5) / W - 0.5) * 1.55;
      const fall = 1 - vig * smoothstep(0.3, 0.95, Math.hypot(nx, ny) * 1.25);
      const k = exposure * fall;
      const px = (y * W + x) * 4;
      out[px] = toByte(r * k, shoulder);
      out[px + 1] = toByte(g * k, shoulder);
      out[px + 2] = toByte(b * k, shoulder);
      out[px + 3] = 255;
    }
  }
  return out;
}

// ---------- Canvas2D 仪表层 ----------
function rgbaCss(rgb, a = 1) {
  return `rgba(${Math.round(rgb[0] * 255)},${Math.round(rgb[1] * 255)},${Math.round(rgb[2] * 255)},${clamp(a, 0, 1).toFixed(3)})`;
}

function text(ctx, s, x, y, font, rgb, a, align = 'left') {
  if (a <= 0.003) return 0;
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.font = font;
  ctx.fillStyle = rgbaCss(rgb);
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0,0,0,0.65)';
  ctx.shadowBlur = 6;
  ctx.fillText(s, x, y);
  const w = ctx.measureText(s).width;
  ctx.restore();
  return w;
}

function stroke(ctx, pts, rgb, width, a) {
  if (a <= 0.003 || pts.length < 2) return;
  ctx.save();
  ctx.globalAlpha = clamp(a, 0, 1);
  ctx.strokeStyle = rgbaCss(rgb);
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();
}

/** 软暗底，只压在读数后面。 */
function plate(ctx, x, y, r, a) {
  if (a <= 0) return;
  const g = ctx.createRadialGradient(x, y, r * 0.05, x, y, r);
  g.addColorStop(0, `rgba(3,7,9,${(0.7 * a).toFixed(3)})`);
  g.addColorStop(1, 'rgba(3,7,9,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
}

// 小图标：点阵（回波数）、方框（面积）、上下箭头（垂直夸张）、乘号、海藻
function iconDots(ctx, x, y, s, rgb, a) {
  ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = rgbaCss(rgb);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) ctx.fillRect(x + i * 4 * s, y - 10 * s + j * 4 * s, 1.6 * s, 1.6 * s);
  ctx.restore();
}
function iconSquare(ctx, x, y, s, rgb, a) {
  ctx.save(); ctx.globalAlpha = a; ctx.strokeStyle = rgbaCss(rgb); ctx.lineWidth = 1.1 * s;
  ctx.strokeRect(x + 0.5, y - 10 * s, 9.5 * s, 9.5 * s); ctx.restore();
}
function iconUpDown(ctx, x, y, s, rgb, a) {
  stroke(ctx, [[x + 4 * s, y - 12 * s], [x + 4 * s, y + 1 * s]], rgb, 1.2 * s, a);
  stroke(ctx, [[x + 1 * s, y - 9 * s], [x + 4 * s, y - 12 * s], [x + 7 * s, y - 9 * s]], rgb, 1.2 * s, a);
  stroke(ctx, [[x + 1 * s, y - 2 * s], [x + 4 * s, y + 1 * s], [x + 7 * s, y - 2 * s]], rgb, 1.2 * s, a);
}
function glyphTimes(ctx, x, y, s, rgb, a) {
  stroke(ctx, [[x, y - 8 * s], [x + 7 * s, y - 1 * s]], rgb, 1.3 * s, a);
  stroke(ctx, [[x + 7 * s, y - 8 * s], [x, y - 1 * s]], rgb, 1.3 * s, a);
}
function iconKelp(ctx, x, y, s, rgb, a) {
  stroke(ctx, [[x, y], [x + 1 * s, y - 9 * s], [x, y - 17 * s]], rgb, 1.2 * s, a);
  ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = rgbaCss(rgb);
  for (const [dx, dy] of [[-3, -17], [2, -19], [4, -15], [-1, -21], [-4, -13]]) ctx.fillRect(x + dx * s, y + dy * s, 1.8 * s, 1.8 * s);
  ctx.restore();
}

function fmtExag(v) {
  return Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1);
}

function drawPanels(ctx, st, W, H, view) {
  const s = H / 720;
  const p = st.params;
  const accent = unit(p.accentColor);
  const R = surveyReturns(p.reliefExag);
  const ins = st.instruments;
  const proj = (x, z, up = 0) => {
    const g = floorGrid();
    return view.project(x, sampleGrid(g, g.height, x, z) * p.reliefExag + up, z);
  };

  // 仪表角（左上）：采集年月、回波数（随扫描滚动）、量区面积、夸张倍数。
  {
    const a = ins.alpha;
    const x = 38 * s;
    text(ctx, '2026.11', x, 46 * s, `400 ${15 * s}px ${LATIN}`, C.faint, a);
    iconDots(ctx, x, 70 * s, s, C.dim, a);
    const count = ((R.n * ins.scanned) / 1e6).toFixed(2);
    let w = text(ctx, count, x + 18 * s, 70 * s, `400 ${16 * s}px ${LATIN}`, C.dim, a);
    w += text(ctx, 'M', x + 18 * s + w + 1 * s, 70 * s, `400 ${16 * s}px ${LATIN}`, C.dim, a);
    const ax = x + 18 * s + w + 22 * s;
    iconSquare(ctx, ax, 70 * s, s, C.dim, a);
    const area = (((SURVEY.x1 - SURVEY.x0) * (SURVEY.z1 - SURVEY.z0)) / 1e6).toFixed(3);
    let aw = text(ctx, area, ax + 18 * s, 70 * s, `400 ${16 * s}px ${LATIN}`, C.dim, a);
    aw += text(ctx, 'km', ax + 18 * s + aw + 1 * s, 70 * s, `400 ${16 * s}px ${LATIN}`, C.dim, a);
    text(ctx, '2', ax + 18 * s + aw + 2 * s, 62 * s, `400 ${10 * s}px ${LATIN}`, C.dim, a);
    const ea = a * ins.exagAlpha;
    iconUpDown(ctx, x, 94 * s, s, C.faint, ea);
    glyphTimes(ctx, x + 16 * s, 94 * s, s, C.faint, ea);
    text(ctx, fmtExag(p.reliefExag), x + 26 * s, 94 * s, `400 ${15 * s}px ${LATIN}`, C.faint, ea);
  }

  // 剥层量尺（右缘）：0–25 米刻度、当前切割高度、海藻高度直方图（已剥掉的部分变淡）。
  if (st.ruler.alpha > 0.003) {
    const a = st.ruler.alpha;
    const rx = W - 112 * s, y0 = 520 * s, y1 = 250 * s, top = 25;
    const yAt = (h) => lerp(y0, y1, h / top);
    plate(ctx, rx + 20 * s, (y0 + y1) / 2, 190 * s, a * 0.8);
    stroke(ctx, [[rx, y0], [rx, y1]], C.ink, 1.2 * s, a * 0.8);
    for (let h = 0; h <= top; h += 1) {
      const big = h % 10 === 0, mid = h % 5 === 0;
      const len = (big ? 12 : mid ? 8 : 4) * s;
      stroke(ctx, [[rx - len, yAt(h)], [rx, yAt(h)]], C.ink, 1 * s, a * (big ? 0.9 : 0.45));
      if (big) text(ctx, String(h), rx - 18 * s, yAt(h) + 5 * s, `400 ${14 * s}px ${LATIN}`, C.dim, a, 'right');
    }
    text(ctx, 'm', rx - 18 * s, yAt(top) + 5 * s, `400 ${14 * s}px ${LATIN}`, C.faint, a, 'right');
    const peak = Math.max(...R.hist.slice(4));
    ctx.save();
    for (let i = 4; i < R.hist.length; i++) {
      const h = i / 2;
      if (h > top) break;
      const len = (R.hist[i] / peak) * 64 * s;
      ctx.globalAlpha = a * (h > st.cutY ? 0.22 : 0.85);
      ctx.fillStyle = rgbaCss(h > st.cutY ? C.front : C.bar);
      ctx.fillRect(rx + 6 * s, yAt(h + 0.5) + 0.5, len, Math.max(1, yAt(h) - yAt(h + 0.5) - 1));
    }
    ctx.restore();
    const ch = clamp(st.cutY, -1.5, top + 4);
    const yc = yAt(Math.max(0, ch));
    stroke(ctx, [[rx - 30 * s, yc], [rx + 76 * s, yc]], C.front, 2 * s, a * (st.cutY < top + 4 ? 1 : 0));
    iconKelp(ctx, rx + 2 * s, y1 - 18 * s, s, C.bar, a);
  }

  // 读数（右三分之一，压在犁沟下方的空地上）：航距滚动落定，引线向上指到犁沟。
  const rd = st.reading;
  const rx = 856 * s, ry = 478 * s;
  if (rd.alpha > 0.003) {
    plate(ctx, rx + 130 * s, ry - 30 * s, 300 * s, rd.alpha);
    text(ctx, '航距', rx, ry - 76 * s, `500 ${22 * s}px ${SANS}`, C.ink, rd.alpha);
    ctx.save();
    ctx.translate(rx, ry);
    ctx.scale(rd.pop, rd.pop);
    const vw = text(ctx, String(rd.valueM), 0, 0, `300 ${70 * s}px ${LATIN}`, accent, rd.alpha);
    text(ctx, 'm', vw + 6 * s, 0, `400 ${28 * s}px ${LATIN}`, accent, rd.alpha);
    ctx.restore();
    iconDots(ctx, rx, ry + 30 * s, s, C.dim, rd.alpha);
    text(ctx, '已识别', rx + 18 * s, ry + 30 * s, `400 ${16 * s}px ${SANS}`, C.dim, rd.alpha);
    const anchor = trackAt(0.78);
    const q = proj(anchor.x, anchor.z, 0.5);
    if (q && q.x > 0 && q.x < W && q.y > 0 && q.y < ry - 100 * s) {
      const la = rd.alpha * 0.7;
      stroke(ctx, [[rx + 4 * s, ry - 104 * s], [q.x, q.y]], C.ink, 1 * s, la);
      ctx.save(); ctx.globalAlpha = la; ctx.fillStyle = rgbaCss(C.ink);
      ctx.beginPath(); ctx.arc(q.x, q.y, 2.4 * s, 0, TAU); ctx.fill(); ctx.restore();
    }
  }

  // 剖面插图：由横切线两侧的海床回波点画成，纵向放大 4 倍，标出深与半深宽。
  const sc = st.section;
  if (sc.alpha > 0.003) {
    const S = sectionFromReturns(p.reliefExag);
    const gx = rx, gy = ry + 130 * s, pxm = 4.2 * s, vz = 4 * pxm;
    plate(ctx, gx + SECTION.half * pxm, gy - 20 * s, 230 * s, sc.alpha * 0.9);
    const midX = gx + SECTION.half * pxm;
    const base = S.crest;
    const X = (a) => midX + a * pxm, Y = (h) => gy - (h - base) * vz;
    const hy = gy - 34 * s;
    text(ctx, 'A·A', gx, hy, `500 ${15 * s}px ${LATIN}`, C.ink, sc.alpha);
    iconUpDown(ctx, gx + 40 * s, hy, s * 0.9, C.faint, sc.alpha);
    glyphTimes(ctx, gx + 54 * s, hy, s * 0.9, C.faint, sc.alpha);
    text(ctx, '4', gx + 63 * s, hy, `400 ${14 * s}px ${LATIN}`, C.faint, sc.alpha);
    // 原始回波点：先画、偏淡，中位剖面线压在上面。
    ctx.save();
    ctx.globalAlpha = sc.alpha * 0.75;
    ctx.fillStyle = rgbaCss(C.dim);
    for (const [a, h] of S.pts) {
      if (Math.abs(a) > SECTION.half * sc.draw) continue;
      ctx.beginPath();
      ctx.arc(X(a), Y(h), 1.5 * s, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    const line = [];
    S.mid.forEach((h, i) => {
      const a = -SECTION.half + (i + 0.5) * S.binW;
      if (h !== null && Math.abs(a) <= SECTION.half * sc.draw) line.push([X(a), Y(h)]);
    });
    stroke(ctx, line, accent, 1.5 * s, sc.alpha);
    const da = sc.alpha * sc.dims;
    const dxL = X(S.lo) + 34 * s;
    stroke(ctx, [[dxL, Y(S.crest)], [dxL, Y(S.troughH)]], C.ink, 1 * s, da);
    stroke(ctx, [[dxL - 5 * s, Y(S.crest)], [dxL + 5 * s, Y(S.crest)]], C.ink, 1 * s, da);
    stroke(ctx, [[dxL - 5 * s, Y(S.troughH)], [dxL + 5 * s, Y(S.troughH)]], C.ink, 1 * s, da);
    text(ctx, `${S.depth.toFixed(1)}m`, dxL + 8 * s, (Y(S.crest) + Y(S.troughH)) / 2 + 6 * s, `500 ${17 * s}px ${LATIN}`, C.ink, da);
    stroke(ctx, [[X(S.left), Y(S.level)], [X(S.right), Y(S.level)]], C.ink, 1 * s, da);
    text(ctx, `${Math.round(S.width)}m`, X(S.left) - 6 * s, Y(S.level) + 5 * s, `500 ${17 * s}px ${LATIN}`, C.ink, da, 'right');
    // 地面上剖面线两端的 A 标记与引线
    for (const sign of [-1, 1]) {
      const ex = SECTION.cx + sign * SECTION.half * sc.draw * SECTION.dx;
      const ez = SECTION.cz + sign * SECTION.half * sc.draw * SECTION.dz;
      const q = proj(ex, ez, 1.5);
      if (q) text(ctx, 'A', q.x, q.y - 6 * s, `500 ${15 * s}px ${LATIN}`, accent, sc.alpha * sc.draw, 'center');
    }
  }

  // 片尾题字（左下）：北冥，下方一道琥珀短线。
  if (st.titleA > 0.003) {
    const tx = 58 * s, ty = 640 * s;
    const g = ctx.createLinearGradient(0, 0, 560 * s, 0);
    g.addColorStop(0, `rgba(3,7,9,${(0.55 * st.titleA).toFixed(3)})`);
    g.addColorStop(1, 'rgba(3,7,9,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 540 * s, 560 * s, 180 * s);
    text(ctx, '北冥', tx, ty, `400 ${62 * s}px ${BRUSH}`, C.ink, st.titleA);
    ctx.save();
    ctx.globalAlpha = st.titleA;
    ctx.fillStyle = rgbaCss(accent);
    ctx.fillRect(tx + 2 * s, ty + 18 * s, 1 + 74 * s * st.ruleGrow, 2 * s);
    ctx.restore();
  }
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  const current = () => evaluate(ctx, resolved, frame ?? 0, sub).styleState;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      /** 只做后期：高阈值辉光、曝光与暗角（强度随这一帧的状态变化）。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const st = current();
        const buf = new Float32Array(w * h * 3);
        for (let i = 0, o = 0; i < w * h; i++, o += 3) {
          buf[o] = rgba[i * 4] / 255; buf[o + 1] = rgba[i * 4 + 1] / 255; buf[o + 2] = rgba[i * 4 + 2] / 255;
        }
        const out = new Uint8ClampedArray(rgba.length);
        gradeFrame(buf, w, h, st.post, out);
        for (let i = 3; i < rgba.length; i += 4) out[i] = rgba[i];
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState?.camera ? externalState : current();
        const { buf, view } = renderSurveyFrame(st, W, H);
        const img = ctx2d.createImageData(W, H);
        gradeFrame(buf, W, H, st.post, img.data);
        ctx2d.putImageData(img, 0, 0);
        drawPanels(ctx2d, st, W, H, view);
      },
    },
    dispose() {},
  };
}
