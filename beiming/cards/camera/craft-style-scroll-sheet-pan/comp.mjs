// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 printed-long-take 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/printed-long-take/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 卷轴长摇 · 合成侧。
// 一、逐像素求视线落在哪一层（天、远山锥、林带与雪岸、鲲背、海面），每层自己决定「墨地刻纸线」还是「纸地刻墨线」，
//     刻线的间距钉在世界（米）或方向空间（弧度）里，镜头怎么走线都不游；远处线挤进一个像素前先并成实墨或实纸。
// 二、Canvas2D 按深度画近处的东西：鲲的喷汽、海鸟、渔船与渔人、码头桩；红只给渔灯一处。
// 三、纸白转场与印刷一遍（纸纤维、墨面斑驳、顶上淡淡的纸渍、按固定频率跳的呼吸、很轻的暗角）。
// 纯同构模块：不读时钟、不用全局随机数；逐像素部分不依赖画布，可在 node 里直接跑。

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOAT, CARD_ID, CONES, DESIGN_H, FOREST, KUN, KUN_RIDGE, LIGHT, NET_POLE, PARAMS_SPEC, PLATE, PLATE_TEXT, POSTS, SUN,
  evaluate, kunTopAt, makeView,
} from './evaluate.mjs';

/** 屏上文字：只有天上墨版里的两个字，用仓库马善政子集。 */
export const SCREEN_TEXT = Object.freeze({ brush: Object.freeze([PLATE_TEXT]), sans: Object.freeze([]), latin: Object.freeze([]) });

/** 每层的类别号，测试和取景检查用。 */
export const LAYER = Object.freeze({ sky: 0, cone: 1, trees: 2, bank: 3, kun: 4, sea: 5, plate: 6 });

// ---------------------------------------------------------------- 小工具
function hu(a, b) {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x632be5ab, 0x85ebca77);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

/**
 * 一刀的截面：起刀钝（很快到满宽），收刀尖（后段慢慢收成零）。s 是沿刀走的 0..1。
 * tail 越小，收尖开始得越早。
 */
export function knifeProfile(s, tail = 0.45) {
  if (s <= 0 || s >= 1) return 0;
  if (s < 0.04) return 0.55 + 0.45 * (s / 0.04);
  if (s < tail) return 1;
  return Math.max(0, 1 - (s - tail) / (1 - tail));
}

/**
 * 一行行平行刀痕的覆盖率（0..1，按像素框滤波）。v 是行坐标（行数），along 是沿刀方向的坐标，
 * aa 是一个像素跨过多少行；seg 是刀长范围（along 的单位），keep 是下刀的概率，w0..w1 是半宽（行的比例）。
 */
function rowCut(v, along, aa, seed, keep, segLo, segHi, w0, w1) {
  const row = Math.floor(v);
  const fr = v - row - 0.5;
  const segL = segLo + hu(row, seed) * (segHi - segLo);
  const sv = along / segL + hu(row, seed + 1) * 11;
  const j = Math.floor(sv);
  if (hu(j, row * 7919 + seed + 2) > keep) return 0;
  const prof = knifeProfile(sv - j, 0.3 + 0.4 * hu(j, row + seed + 5));
  if (prof <= 0) return 0;
  const w = (w0 + (w1 - w0) * hu(j, row + seed + 3)) * prof;
  const half = Math.max(aa, 1e-4) * 0.5;
  const ov = Math.min(w, fr + half) - Math.max(-w, fr - half);
  return ov > 0 ? Math.min(1, ov / (2 * half)) : 0;
}

/** 线挤进一个像素之前先退成底色：aa 是一个像素跨过多少行。 */
function keepLines(aa) {
  return 1 - smoothstep(0.26, 0.7, aa);
}

// ---------------------------------------------------------------- 预先算好的世界表
const FOREST_CELLS = (() => {
  const n = Math.ceil((FOREST.x1 - FOREST.x0) / FOREST.cell) + 2;
  const tx = new Float32Array(n), th = new Float32Array(n), tw = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const big = hu(c, 401) > 0.82;
    tx[c] = FOREST.x0 + (c + 0.2 + 0.6 * hu(c, 402)) * FOREST.cell;
    th[c] = (big ? 19 : 9) + (big ? 8 : 7) * hu(c, 403);
    tw[c] = th[c] * (0.2 + 0.08 * hu(c, 404));
    // 头尾两端林子变矮，岬角收进海里
    const edge = Math.min(tx[c] - FOREST.x0, FOREST.x1 - tx[c]);
    th[c] *= smoothstep(0, 60, edge) * 0.7 + 0.3;
  }
  return { n, tx, th, tw };
})();

function bankHeight(x) {
  return 2.4 + 1.5 * valueNoise2d(x / 41, 3.5, 77) + 0.7 * valueNoise2d(x / 9, 8.5, 78);
}

const CONE_FACETS = CONES.map((c) => {
  // 面界按圆周角均分再抖一点；每个面按法线和光的夹角定受光还是背光
  const b = [-1];
  for (let i = 1; i < c.facets; i++) {
    const phi = -Math.PI / 2 + (Math.PI * (i + (hu(c.id, 50 + i) - 0.5) * 0.5)) / c.facets;
    b.push(Math.sin(phi));
  }
  b.push(1);
  const lit = [];
  const ndl = [];
  const slope = Math.atan2(c.h, (c.rl + c.rr) / 2);
  for (let i = 0; i < c.facets; i++) {
    const phi = Math.asin(clamp((b[i] + b[i + 1]) / 2, -1, 1));
    const n = [Math.sin(phi) * Math.sin(slope), Math.cos(slope), -Math.cos(phi) * Math.sin(slope)];
    const d = n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2];
    ndl.push(d);
    lit.push(d > 0.4);
  }
  return { b: Float32Array.from(b), lit, ndl };
});
const CONE_ORDER = CONES.map((c, i) => i).sort((a, b) => CONES[a].z - CONES[b].z);

const KUN_STEP = 0.1;
const KUN_N = Math.round((KUN.tail - KUN.head) / KUN_STEP) + 1;
const KUN_FACET = (() => {
  const out = new Uint8Array(KUN_N);
  for (let i = 0; i < KUN_N; i++) {
    const p = (i * KUN_STEP) / (KUN.tail - KUN.head);
    let s = 1;
    while (s < KUN_RIDGE.length - 1 && KUN_RIDGE[s][0] < p) s++;
    out[i] = s;
  }
  return out;
})();
const KUN_LEN = KUN.tail - KUN.head;
/** 背上受光带的宽（米）：朝光（往头那边升起）的面宽，背光往尾巴落下的面只剩一道窄沿。 */
const KUN_BAND = (() => {
  const out = new Float32Array(KUN_RIDGE.length);
  for (let i = 1; i < KUN_RIDGE.length; i++) {
    const dp = (KUN_RIDGE[i][0] - KUN_RIDGE[i - 1][0]) * KUN_LEN;
    const dh = (KUN_RIDGE[i][1] - KUN_RIDGE[i - 1][1]) * KUN.height;
    const slope = dh / Math.max(0.01, dp);
    out[i] = clamp(0.55 + slope * 2.4, 0.18, 2.4) * (0.85 + 0.3 * hu(i, 3101));
  }
  // 按 0.1 米一格展开并前后各平均 1.5 米，面与面交界处纸带宽窄连续，身侧的刀就不会在折痕处错位成一节节车厢
  const raw = new Float32Array(KUN_N);
  for (let i = 0; i < KUN_N; i++) raw[i] = out[KUN_FACET[i]];
  const smooth = new Float32Array(KUN_N);
  const r = 15;
  for (let i = 0; i < KUN_N; i++) {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - r); j <= Math.min(KUN_N - 1, i + r); j++) { sum += raw[j]; n++; }
    smooth[i] = sum / n;
  }
  return smooth;
})();
const KUN_EYE_X = KUN.head + 0.155 * KUN_LEN;
/** 嘴线：从鲲头前缘斜着往后，高度按身高的比例；返回 -1 表示这里没有嘴线。 */
function kunMouthY(X, top) {
  const p = (X - KUN.head) / KUN_LEN;
  if (p < 0.006 || p > 0.19) return -1;
  return top * (0.36 + 0.5 * (p - 0.006) * (0.19 - p) * 9);
}

// ---------------------------------------------------------------- 调色
function palette(p) {
  return {
    ink: parseHexColor(p.inkColor, [23, 23, 27]),
    paper: parseHexColor(p.paperColor, [236, 227, 203]),
    red: parseHexColor(p.redColor, [195, 52, 44]),
    warm: parseHexColor(p.warmColor, [222, 164, 69]),
  };
}
const css = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

// 着色函数把「暖色占纸的比例」「红的比例」放在这里，返回纸的比例。
let gWarm = 0;
let gRed = 0;

// ---------------------------------------------------------------- 各层
function skyTone(az, el, st, f, dens, plate) {
  const S = st.sky;
  gWarm = 0;
  // 方向空间里的墨版：版上清出一块墨，字是纸，按刀从左往右出现
  if (plate && st.plate.on) {
    const u = (az - PLATE.az0) / (PLATE.az1 - PLATE.az0);
    const v = (PLATE.el1 - el) / (PLATE.el1 - PLATE.el0);
    if (u > -0.05 && u < 1.05 && v > -0.1 && v < 1.1) {
      const amt = st.plate.amt;
      const cx = Math.floor(az * 700), cy = Math.floor(el * 700);
      const rag = (hu(cx, cy + 9001) - 0.5) * 0.02;
      const inside = Math.min(u + 0.05, 1.05 - u) * 3 + rag > 0 && Math.min(v + 0.1, 1.1 - v) + rag > 0;
      const opened = clamp(amt * 2.2, 0, 1);
      if (inside && (u + 0.05) / 1.1 < opened * 1.02) {
        let k = 0;
        if (u >= 0 && u <= 1 && v >= 0 && v <= 1 && u < amt * 1.03) k = samplePlate(plate, u, v);
        // 刀口处崩出的小纸屑
        if (amt < 1 && Math.abs(u - amt) < 0.035 && hu(cx, cy + 77) > 0.86) k = 1;
        gPlateHit = true;
        return k;
      }
    }
  }
  // 夜里的风：稀疏、起伏的长刀
  let night = 0;
  if (S.stars > 0.001 || S.front < 0.6) {
    const rowsN = 62 * dens;
    const vN = el * rowsN + 0.32 * Math.sin(az * 3.1 + el * 41) + 0.21 * Math.sin(az * 7.7 - el * 19);
    night = rowCut(vN, az, rowsN / f, 211, 0.4, 0.09, 0.42, 0.04, 0.13) * keepLines(rowsN / f);
  }
  // 天亮：从地平线往上一行一行刻出，近地平线刀宽、头顶刀细，亮是靠刀宽出来的
  const rowsD = 215 * dens;
  const vD = el * rowsD + 0.09 * Math.sin(az * 2.2 + el * 37);
  const rowD = Math.floor(vD);
  const rowEl = (rowD + 0.5) / rowsD;
  const gl = Math.max(0, Math.cos(az - SUN.az));
  const glow = gl * gl * gl * gl * gl * gl * gl * gl * gl * gl * gl * gl * (1 - smoothstep(0, 0.3, el)) * S.warm;
  let dawn = 0;
  if (rowEl < S.front) {
    const run = clamp((S.front - rowEl) * rowsD, 0, 1);
    if (az < -1.3 + run * 2.6) {
      const cover = lerp(0.52, 0.21, smoothstep(0, 0.45, el)) + glow * 0.3;
      dawn = rowCut(vD, az, rowsD / f, 307, 0.9, 0.35, 1.3, cover * 0.55, cover);
      night *= 0.25;
    }
  }
  // 方形的星
  let star = 0;
  if (S.stars > 0.01 && el > 0.03) {
    const sx = az * 110, sy = el * 110;
    const ix = Math.floor(sx), iy = Math.floor(sy);
    const hs = hu(ix, iy + 5003);
    if (hs > 0.972) {
      const sz = hs > 0.995 ? 0.24 : 0.14;
      if (Math.abs(sx - ix - 0.5) < sz && Math.abs(sy - iy - 0.5) < sz) star = S.stars;
    }
  }
  let k = Math.max(night, dawn, star);
  gWarm = clamp(glow * 1.35, 0, 0.85);
  // 太阳：一个暖色平盘，外面一圈细放射线
  const dEl = el - S.sunEl;
  const dAz = (az - SUN.az) * Math.cos(el);
  const dd = Math.hypot(dAz, dEl);
  if (S.warm > 0.02 && dd < SUN.r * 3.6) {
    if (dd < SUN.r) {
      gWarm = 1;
      return 1;
    }
    if (el > 0.004) {
      const ang = Math.atan2(dEl, dAz);
      const q = (dd - SUN.r * 1.18) / (SUN.r * 2.4);
      if (q > 0 && q < 1) {
        const ray = rowCut(ang * (72 / Math.PI) + 0.5, q, (72 / Math.PI) / (dd * f), 613, 0.8, 1.2, 1.2, 0.12, 0.22) * S.warm;
        if (ray > 0.05) {
          gWarm = 1;
          k = Math.max(k, ray);
        }
      }
    }
  }
  return k;
}
let gPlateHit = false;

function samplePlate(plate, u, v) {
  const x = u * (plate.w - 1), y = v * (plate.h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(plate.w - 1, x0 + 1), y1 = Math.min(plate.h - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  const a = plate.alpha;
  const top = a[y0 * plate.w + x0] * (1 - fx) + a[y0 * plate.w + x1] * fx;
  const bot = a[y1 * plate.w + x0] * (1 - fx) + a[y1 * plate.w + x1] * fx;
  return (top * (1 - fy) + bot * fy) / 255;
}

function seaTone(X, Z, Dx, Dy, Dz, Py, f, t, st, dens) {
  gWarm = 0;
  // 近处：顺浪峰的刀，钉在世界里，浪峰慢慢朝岸边推
  const rowsZ = 0.95 * dens;
  const aaNear = (rowsZ * Py) / (f * Dy * Dy);
  const vZ = (Z + 0.32 * t) * rowsZ + 0.3 * Math.sin(X * 0.21 + Z * 0.047) + 0.18 * Math.sin(X * 0.63 - Z * 0.11);
  const near = rowCut(vZ, X + 0.4 * Math.sin(t * 0.7 + Z), aaNear, 101, 0.58, 0.7, 3.4, 0.06, 0.19) * keepLines(aaNear);
  // 远处：退成天的倒影，方向空间里的细刀，比天更稀更暗
  const far = smoothstep(0.24, 0.65, aaNear);
  const S0 = st.sky;
  let refl = 0;
  const elR = -Dy;
  const azR = Dx / Dz;
  if (far > 0) {
    const rowsR = 205 * dens;
    const vR = elR * rowsR + 0.06 * Math.sin(azR * 3.0);
    refl = rowCut(vR, azR, rowsR / f, 151, 0.34 + 0.24 * S0.warm, 0.04, 0.2, 0.05, 0.12 + 0.07 * S0.warm) * far * keepLines(rowsR / f * 0.6);
  }
  let k = Math.max(near, refl);
  // 太阳在水上的路
  const S = st.sky;
  if (S.warm > 0.02) {
    const c = (Dx * Math.sin(SUN.az) + Dz * Math.cos(SUN.az)) / Math.hypot(Dx, Dz);
    if (c > 0.97) {
      let r = (c - 0.97) / 0.03;
      r = r * r * r * r * r * r * S.warm * smoothstep(SUN.el0, SUN.el1 * 0.7, S.sunEl);
      if (r > 0.02) {
        const rowsR = 120 * dens;
        const road = rowCut(elR * rowsR, azR, rowsR / f, 171, 0.35 + 0.6 * r, 0.02, 0.09, 0.12 * r, 0.42 * r);
        if (road > k) {
          k = road;
          gWarm = Math.min(1, r * 2.2);
        }
      }
    }
  }
  return k;
}

function coneTone(ci, X, Y, foot, dens) {
  const c = CONES[ci];
  const cf = CONE_FACETS[ci];
  const r = X < c.x ? c.rl : c.rr;
  const span = r * (1 - Y / c.h);
  const s = (X - c.x) / span;
  let fi = 0;
  while (fi < c.facets - 1 && s > cf.b[fi + 1]) fi++;
  const q = 1 - Y / c.h; // 0 在山尖，1 在山脚
  const rows = 34 * dens;
  const aa = (rows * foot) / span;
  const v = (s + 1) * rows * 0.5;
  if (cf.lit[fi]) {
    // 受光面是纸，靠近明暗交界的面上有几道细墨刀
    if (cf.ndl[fi] > 0.62) return 1;
    const row = Math.floor(v);
    const qs = 0.1 + 0.3 * hu(row, ci * 31 + 3);
    const qe = qs + 0.25 + 0.4 * hu(row, ci * 31 + 4);
    const cut = rowCut(v, (q - qs) / (qe - qs) * 0.999, aa, 811 + ci, 0.34, 1, 1, 0.05, 0.11) * keepLines(aa);
    return 1 - cut;
  }
  // 背光面是墨，纸刀顺坡往下：起刀在山尖下面一点，越往山脚越尖
  const row = Math.floor(v);
  const qs = 0.04 + 0.22 * hu(row, ci * 31 + 1);
  const qe = 0.5 + 0.5 * hu(row, ci * 31 + 2);
  const along = (q - qs) / (qe - qs);
  if (along <= 0 || along >= 1) return 0;
  return rowCut(v, along * 0.999, aa, 733 + ci, 0.78, 1, 1, 0.1, 0.27) * keepLines(aa);
}

function forestTone(X, Y, foot, dens) {
  const bank = bankHeight(X);
  if (Y < bank) {
    // 雪岸：纸地，稀疏不齐的墨刀顺着积雪
    const rows = 1.25 * dens;
    const aa = rows * foot;
    gLayer = LAYER.bank;
    if (Y > bank - foot * 1.2) return 0.15; // 岸沿一道墨边，把纸岸和墨林分开
    return 1 - rowCut(Y * rows + 0.4 * Math.sin(X * 0.05), X, aa, 901, 0.3, 4, 15, 0.06, 0.14) * keepLines(aa);
  }
  const ci = Math.floor((X - FOREST.x0) / FOREST.cell);
  const scrub = bank + 2.6 + 1.6 * valueNoise2d(X / 13, 1.5, 79);
  let hit = Y < scrub;
  let tree = -1;
  for (let d = -2; d <= 2 && !hit; d++) {
    const c = ci + d;
    if (c < 0 || c >= FOREST_CELLS.n) continue;
    const dx = Math.abs(X - FOREST_CELLS.tx[c]);
    if (dx < FOREST_CELLS.tw[c] && Y < bank + FOREST_CELLS.th[c] * (1 - dx / FOREST_CELLS.tw[c])) {
      hit = true;
      tree = c;
    }
  }
  if (!hit) return -1;
  gLayer = LAYER.trees;
  if (tree < 0) return 0;
  // 林带是实墨；受光的左侧枝层上挑出几道纸刀
  const dxs = X - FOREST_CELLS.tx[tree];
  if (dxs > 0) return 0;
  const tierH = 1.7 / Math.sqrt(dens);
  const local = -dxs / FOREST_CELLS.tw[tree];
  const v = (Y - bank + 0.6 * (-dxs)) / tierH;
  const aa = foot / tierH;
  const row = Math.floor(v);
  if (hu(row, tree + 905) < 0.4) return 0;
  return rowCut(v, local * 0.999, aa, 907 + tree, 0.9, 1, 1, 0.1, 0.2) * keepLines(aa);
}
let gLayer = 0;

function kunTone(X, Y, top, bandW, foot, st, dens) {
  const d = top - Y;
  const rise = st.kunRise;
  const t = st.t;
  // 吃水线上的白沫：纸，断断续续
  const foam = 0.34 + 0.16 * Math.sin(X * 1.7 + t * 2.6) + 0.09 * Math.sin(X * 4.3 - t * 3.3);
  if (Y < foam * rise) return hu(Math.floor(X * 2.1), 3001) > 0.22 ? 1 : 0;
  // 眼：嘴角上方，纸圈墨瞳
  const eTop = kunTopAt(KUN_EYE_X, rise);
  const ex = X - KUN_EYE_X;
  const ey = Y - (kunMouthY(KUN_EYE_X, eTop) + 0.75);
  const er = Math.hypot(ex, ey * 1.1);
  if (er < 0.6) return er < 0.28 ? 0 : er < 0.47 ? 1 : 0;
  // 嘴线一刀，嘴线下面是一排排顺着嘴的喉褶（纸刀密、刀长）
  const my = kunMouthY(X, top);
  if (my > 0) {
    const p = (X - KUN.head) / KUN_LEN;
    const wm = 0.13 * knifeProfile((p - 0.006) / 0.184, 0.55) + foot * 0.4;
    if (Math.abs(Y - my) < wm) return 1;
    if (Y < my - 0.2) {
      const rows = 3.0 * dens;
      const aa = rows * foot;
      return rowCut((my - Y) * rows, X, aa, 3401, 0.92, 6, 14, 0.12, 0.24) * keepLines(aa);
    }
  }
  // 头顶一簇藤壶：纸点
  if (d < 1.4 && X < KUN.head + 0.11 * KUN_LEN && X > KUN.head + 0.02 * KUN_LEN) {
    const bx = Math.floor(X / 0.32), by = Math.floor(d / 0.32);
    if (hu(bx, by + 3501) > 0.72) {
      const fx = X / 0.32 - bx - 0.5, fy = d / 0.32 - by - 0.5;
      if (fx * fx + fy * fy * 1.8 < 0.09) return 1;
    }
  }
  // 背脊一条受光的纸带，每个面宽窄不同，上面零星几道细墨刀
  const band = bandW * (0.35 + 0.65 * rise);
  if (d < band) {
    const rows = 3.4 * dens;
    const aa = rows * foot;
    return 1 - rowCut(d * rows, X, aa, 3103, 0.24, 1.2, 4.5, 0.05, 0.12) * keepLines(aa);
  }
  // 浮出时顺重力往下流的水痕
  if (st.runnels > 0.01) {
    const col = X / 1.3;
    const ci = Math.floor(col);
    if (hu(ci, 3201) > 0.7) {
      const off = (hu(ci, 3203) - 0.5) * 0.6;
      const len = (0.6 + 3.2 * hu(ci, 3202)) * st.runnels;
      const wcol = (0.03 + 0.03 * hu(ci, 3204)) * (1 - (d - band) / Math.max(0.01, len));
      if (d - band < len && Math.abs(col - ci - 0.5 - off) < wcol + (foot / 1.3) * 0.25) return 1;
    }
  }
  // 身侧是墨，纸刀顺着身体的走向，跟着背上纸带的下沿一起起伏
  const rows = 2.3 * dens;
  const aa = rows * foot;
  const v = (d - band) * rows + 0.15 * Math.sin(X * 0.09);
  return rowCut(v, X, aa, 3301, 0.6, 2.2, 8.5, 0.06, 0.21) * keepLines(aa);
}

// ---------------------------------------------------------------- 逐像素的世界
/**
 * 把一帧的世界画进 out（RGBA）。layers 可选，按像素写 LAYER 的类别号。
 * opts.plate 是「北冥」字模（{ w, h, alpha }），没有时墨版只出空版。
 */
export function renderField(st, W, H, out, opts = {}) {
  const p = st.params;
  const pal = palette(p);
  const view = makeView(st.camera, W, H);
  const { F, R, U, f } = view;
  const [Px, Py, Pz] = st.camera.pos;
  const dens = 4.6 / p.cutPitch;
  const plate = opts.plate ?? (st.plate.on ? { w: 2, h: 2, alpha: new Uint8Array(4) } : null);
  const layers = opts.layers ?? null;
  const t = st.t;

  // 本帧鲲背高度表
  const rise = st.kunRise;
  const kunTop = new Float32Array(KUN_N);
  for (let i = 0; i < KUN_N; i++) kunTop[i] = kunTopAt(KUN.head + i * KUN_STEP + 1e-6, rise);
  const kunMax = KUN.height * rise;

  // 渔灯在水里的红色倒影：一条断续的竖带
  const boat = st.boat;
  const lampW = [boat.x + 2.75, 0, BOAT.z];
  const water = view.project(lampW);
  const mirror = view.project([lampW[0], -BOAT.lampY, BOAT.z]);
  let reflBox = null;
  if (water && mirror) {
    const halfW = Math.max(1.6 * (H / DESIGN_H), 0.13 * water.scale);
    reflBox = { x0: water.x - halfW * 2, x1: water.x + halfW * 2, y0: water.y, y1: water.y + (mirror.y - water.y) * 0.62, cx: water.x, halfW };
  }

  const ink = pal.ink, paper = pal.paper, warm = pal.warm, red = pal.red;
  const cx = W / 2, cy = H / 2;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const sy = cy - (y + 0.5);
    const bx = F[0] * f + U[0] * sy, by = F[1] * f + U[1] * sy, bz = F[2] * f + U[2] * sy;
    for (let x = 0; x < W; x++, o += 4) {
      const sx = x + 0.5 - cx;
      let Dx = bx + R[0] * sx, Dy = by + R[1] * sx, Dz = bz + R[2] * sx;
      const inv = 1 / Math.hypot(Dx, Dy, Dz);
      Dx *= inv; Dy *= inv; Dz *= inv;
      let k = -1;
      let layer = LAYER.sky;
      gWarm = 0;
      gRed = 0;
      if (Dz > 1e-5) {
        // 鲲背
        if (rise > 0.001) {
          const tk = (KUN.z - Pz) / Dz;
          const Y = Py + tk * Dy;
          if (tk > 0 && Y >= 0 && Y < kunMax + 0.01) {
            const X = Px + tk * Dx;
            const ix = Math.round((X - KUN.head) / KUN_STEP);
            if (ix > 0 && ix < KUN_N - 1 && Y < kunTop[ix]) {
              k = kunTone(X, Y, kunTop[ix], KUN_BAND[ix], tk / f, st, dens);
              layer = LAYER.kun;
            }
          }
        }
        // 林带与雪岸
        if (k < 0) {
          const tf = (FOREST.z - Pz) / Dz;
          const Y = Py + tf * Dy;
          if (tf > 0 && Y >= 0 && Y < 40) {
            const X = Px + tf * Dx;
            if (X > FOREST.x0 && X < FOREST.x1) {
              gLayer = LAYER.trees;
              const kk = forestTone(X, Y, tf / f, dens);
              if (kk >= 0) {
                k = kk;
                layer = gLayer;
              }
            }
          }
        }
        // 远山
        if (k < 0) {
          for (let n = 0; n < CONE_ORDER.length; n++) {
            const ci = CONE_ORDER[n];
            const c = CONES[ci];
            const tc = (c.z - Pz) / Dz;
            const Y = Py + tc * Dy;
            if (tc <= 0 || Y < 0 || Y >= c.h * (c.crater > 0 ? c.crater : 1)) continue;
            const X = Px + tc * Dx;
            const q = 1 - Y / c.h;
            if (X < c.x - c.rl * q || X > c.x + c.rr * q) continue;
            k = coneTone(ci, X, Y, tc / f, dens);
            layer = LAYER.cone;
            break;
          }
        }
      }
      if (k < 0 && Dy < 0) {
        const ts = -Py / Dy;
        const X = Px + ts * Dx;
        const Z = Pz + ts * Dz;
        k = seaTone(X, Z, Dx, Dy, Dz, Py, f, t, st, dens);
        layer = LAYER.sea;
        if (reflBox && x >= reflBox.x0 && x <= reflBox.x1 && y >= reflBox.y0 && y <= reflBox.y1) {
          // 倒影是灯自己的痕迹，可以带红；横着断成一截一截，越远越窄
          const fall = (y - reflBox.y0) / Math.max(1, reflBox.y1 - reflBox.y0);
          const wob = reflBox.halfW * (0.9 + 0.8 * Math.sin(Z * 2.3 + t * 3.1));
          const vz = (Z + 0.32 * t) * 2.6;
          const fr = vz - Math.floor(vz) - 0.5;
          if (Math.abs(x + 0.5 - reflBox.cx) < wob * (1 - 0.6 * fall) && Math.abs(fr) < 0.2 - 0.1 * fall && hu(Math.floor(vz), 1201) > 0.3) gRed = 1;
        }
      }
      if (k < 0) {
        gPlateHit = false;
        k = skyTone(Math.atan2(Dx, Dz), Math.asin(clamp(Dy, -1, 1)), st, f, dens, plate);
        layer = gPlateHit ? LAYER.plate : LAYER.sky;
      }
      const wk = gWarm * k;
      const pk = k - wk;
      const ik = 1 - k;
      let r = ink[0] * ik + paper[0] * pk + warm[0] * wk;
      let g = ink[1] * ik + paper[1] * pk + warm[1] * wk;
      let b = ink[2] * ik + paper[2] * pk + warm[2] * wk;
      if (gRed > 0) {
        r = lerp(r, red[0], gRed);
        g = lerp(g, red[1], gRed);
        b = lerp(b, red[2], gRed);
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
      if (layers) layers[o >> 2] = layer;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 近处的东西（Canvas2D）
/** 一刀：沿折线走，起刀钝、收刀尖，按宽度剖面出一个多边形。 */
function knifeStroke(g, pts, width, tail = 0.5) {
  if (pts.length < 2) return;
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = lens[lens.length - 1] || 1;
  const left = [];
  const right = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    let nx = -(b[1] - a[1]), ny = b[0] - a[0];
    const nl = Math.hypot(nx, ny) || 1;
    nx /= nl; ny /= nl;
    const s = clamp(lens[i] / L, 0.001, 0.999);
    const w = (width / 2) * Math.max(0.05, knifeProfile(s, tail));
    left.push([pts[i][0] + nx * w, pts[i][1] + ny * w]);
    right.push([pts[i][0] - nx * w, pts[i][1] - ny * w]);
  }
  g.beginPath();
  g.moveTo(left[0][0], left[0][1]);
  for (let i = 1; i < left.length; i++) g.lineTo(left[i][0], left[i][1]);
  for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
  g.closePath();
  g.fill();
}

function polyPath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}

function drawPosts(g, view, pal, st, kpx) {
  const pts = [];
  for (let i = 0; i < POSTS.xs.length; i++) {
    const x = POSTS.xs[i];
    const top = POSTS.top - 0.35 * hu(i, 41);
    const b = view.project([x, 0, POSTS.z]);
    const a = view.project([x, top, POSTS.z]);
    if (!a || !b) continue;
    pts.push({ a, b, i });
  }
  // 桩间的缆绳：墨线，垂一点
  g.strokeStyle = css(pal.ink);
  for (let n = 0; n + 1 < pts.length; n++) {
    const A = pts[n].a, B = pts[n + 1].a;
    g.lineWidth = Math.max(1, 0.06 * A.scale);
    g.beginPath();
    g.moveTo(A.x, A.y + 0.25 * A.scale);
    g.quadraticCurveTo((A.x + B.x) / 2, (A.y + B.y) / 2 + 0.9 * A.scale, B.x, B.y + 0.25 * B.scale);
    g.stroke();
  }
  for (const { a, b, i } of pts) {
    const w = POSTS.w * b.scale;
    if (b.x + w < -40 || b.x - w > view.W + 40) continue;
    drawPole(g, a, b, w, pal, kpx, i);
  }
}

/** 一根立着的木桩：背光半边墨、受光半边纸，纸面上几道横向墨刀（磨痕），水线一道白沫。 */
function drawPole(g, a, b, w, pal, kpx, seed) {
  const slant = (hu(seed, 43) - 0.5) * 0.3 * w;
  g.fillStyle = css(pal.ink);
  polyPath(g, [[b.x - w / 2, b.y], [a.x - w / 2, a.y + slant], [a.x + w / 2, a.y - slant], [b.x + w / 2, b.y]]);
  g.fill();
  const lit = 0.42;
  g.fillStyle = css(pal.paper);
  polyPath(g, [[b.x - w / 2, b.y], [a.x - w / 2, a.y + slant + w * 0.15], [a.x - w / 2 + w * lit, a.y + w * 0.1], [b.x - w / 2 + w * lit * 0.9, b.y]]);
  g.fill();
  g.fillStyle = css(pal.ink);
  const n = Math.max(2, Math.min(9, Math.round(Math.abs(b.y - a.y) / Math.max(6 * kpx, w * 0.9))));
  for (let m = 0; m < n; m++) {
    const yy = lerp(a.y + w * 0.3, b.y, (m + 0.3 + 0.4 * hu(seed, 47 + m)) / n);
    const len = w * lit * (0.5 + 0.55 * hu(seed, 49 + m));
    knifeStroke(g, [[b.x - w / 2 - 0.5, yy], [b.x - w / 2 + len, yy + w * 0.04]], Math.max(1 * kpx, w * 0.06), 0.35);
  }
  g.fillStyle = css(pal.paper);
  knifeStroke(g, [[b.x - w * 1.3, b.y - 0.5 * kpx], [b.x - w * 0.1, b.y - 1.2 * kpx], [b.x + w * 1.1, b.y - 0.3 * kpx]], Math.max(1.4 * kpx, w * 0.12), 0.45);
}

/** 晒网杆与垂下来的网：杆是前景里最近的一层，网线细、浮子是纸点。 */
function drawNetPole(g, view, pal, st, kpx) {
  const a = view.project([NET_POLE.x, NET_POLE.top, NET_POLE.z]);
  const b = view.project([NET_POLE.x, 0, NET_POLE.z]);
  if (!a || !b || b.depth < 2.5) return;
  const w = NET_POLE.w * b.scale;
  if (b.x + w < -40 || b.x - w > view.W + 40) return;
  // 网从杆上斜着垂向画外的另一根杆
  const ropeY = NET_POLE.top - 1.4;
  const far = NET_POLE.far;
  const samples = [];
  for (let i = 0; i <= 24; i++) {
    const u = i / 24;
    const x = lerp(NET_POLE.x, far[0], u);
    const z = lerp(NET_POLE.z, far[2], u);
    const y = lerp(ropeY, far[1], u) - 1.6 * Math.sin(Math.PI * u);
    const top = view.project([x, y, z]);
    const bot = view.project([x, y - 2.6 - 0.6 * Math.sin(Math.PI * u), z]);
    if (top && bot) samples.push({ top, bot });
  }
  g.strokeStyle = css(pal.ink);
  if (samples.length > 1) {
    g.lineWidth = Math.max(1.2 * kpx, 0.05 * samples[0].top.scale);
    g.beginPath();
    samples.forEach((s, i) => (i ? g.lineTo(s.top.x, s.top.y) : g.moveTo(s.top.x, s.top.y)));
    g.stroke();
    // 菱形网眼：两组斜线
    g.lineWidth = Math.max(0.8 * kpx, 0.02 * samples[0].top.scale);
    g.beginPath();
    for (let i = 0; i + 1 < samples.length; i++) {
      const p = samples[i], q = samples[i + 1];
      g.moveTo(p.top.x, p.top.y);
      g.lineTo(q.bot.x, q.bot.y);
      g.moveTo(q.top.x, q.top.y);
      g.lineTo(p.bot.x, p.bot.y);
    }
    g.stroke();
    g.fillStyle = css(pal.paper);
    for (let i = 2; i < samples.length; i += 4) {
      const s = samples[i].bot;
      g.beginPath();
      g.ellipse(s.x, s.y, Math.max(2 * kpx, 0.14 * s.scale), Math.max(1.4 * kpx, 0.09 * s.scale), 0, 0, Math.PI * 2);
      g.fill();
    }
  }
  drawPole(g, a, b, w, pal, kpx, 97);
}

function drawSpout(g, view, pal, st, kpx) {
  const s = st.spout;
  if (s <= 0 || s >= 1) return;
  const bx = KUN.head + KUN.blowP * (KUN.tail - KUN.head);
  const base = kunTopAt(bx, st.kunRise);
  // 喷汽：一簇横向的纸缕，越往上越长越散，每缕里刻一两道墨
  for (let i = 0; i < 30; i++) {
    const life = clamp(s * 1.25 - i * 0.018, 0, 1);
    if (life <= 0) continue;
    const h = base + 0.6 + life * (3 + 9 * hu(i, 61));
    const x = bx + (hu(i, 62) - 0.5) * (1.2 + 6 * life) + life * 2.2;
    const c = view.project([x, h, KUN.z - 0.6]);
    if (!c) continue;
    const len = (1.2 + 3.6 * hu(i, 63)) * (0.4 + life) * c.scale;
    const th = Math.max(2 * kpx, (0.25 + 0.35 * hu(i, 64)) * c.scale);
    g.fillStyle = css(pal.paper);
    knifeStroke(g, [[c.x - len / 2, c.y + th * 0.2], [c.x, c.y - th * 0.1], [c.x + len / 2, c.y + th * 0.15]], th, 0.35);
    if (hu(i, 65) > 0.45) {
      g.fillStyle = css(pal.ink);
      knifeStroke(g, [[c.x - len * 0.3, c.y + th * 0.15], [c.x + len * 0.25, c.y + th * 0.1]], Math.max(0.8 * kpx, th * 0.18), 0.3);
    }
  }
}

function drawBirds(g, view, pal, st, kpx) {
  for (const bd of st.birds) {
    const c = view.project([bd.x, bd.y, bd.z]);
    if (!c) continue;
    // 远处的鸟按版画家的比例放大，不让它小到认不出
    const span = Math.max(26 * kpx, 3.6 * c.scale);
    const half = span / 2;
    const lift = [0.75, 0.05, -0.55, 0.0][bd.wing];
    const fold = bd.wing === 3;
    for (const side of [-1, 1]) {
      const tip = fold ? [c.x + side * half * 0.35, c.y - half * 0.05] : [c.x + side * half, c.y - lift * half * 0.7];
      const elbow = fold ? [c.x + side * half * 0.25, c.y - half * 0.12] : [c.x + side * half * 0.48, c.y - lift * half * 0.42 - half * 0.08];
      // 翅膀是纸，翅尖一截墨，外沿一道墨刀，这样在墨天和亮的刀痕上都认得出
      g.fillStyle = css(pal.paper);
      polyPath(g, [[c.x - half * 0.08, c.y - half * 0.04], elbow, tip, [elbow[0], elbow[1] + half * 0.16], [c.x, c.y + half * 0.09]]);
      g.fill();
      g.fillStyle = css(pal.ink);
      polyPath(g, [[lerp(elbow[0], tip[0], 0.45), lerp(elbow[1], tip[1], 0.45)], tip, [lerp(elbow[0], tip[0], 0.55), lerp(elbow[1] + half * 0.16, tip[1], 0.55)]]);
      g.fill();
      knifeStroke(g, [[c.x - half * 0.04, c.y - half * 0.06], elbow, tip], Math.max(1.1 * kpx, half * 0.05), 0.7);
    }
    g.fillStyle = css(pal.paper);
    g.beginPath();
    g.ellipse(c.x - half * 0.04, c.y + half * 0.02, half * 0.3, half * 0.11, -0.12, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = css(pal.ink);
    g.beginPath();
    g.ellipse(c.x - half * 0.34, c.y - half * 0.02, half * 0.08, half * 0.06, 0, 0, Math.PI * 2);
    g.fill();
  }
}

/** 渔灯在屏上的半径：再远也不小于 redMinPx。 */
export function lampRadiusPx(scale, H, redMinPx) {
  return Math.max(redMinPx * (H / DESIGN_H), BOAT.lampR * scale);
}

function boatFrame(view, st) {
  const b = st.boat;
  const o = view.project([b.x, b.bob, BOAT.z]);
  if (!o) return null;
  return { o, s: o.scale, roll: b.roll };
}

function drawBoat(g, view, pal, st, kpx) {
  const B = boatFrame(view, st);
  if (!B) return null;
  const { o, s } = B;
  if (o.x < -8 * s || o.x > view.W + 8 * s) return null;
  g.save();
  g.translate(o.x, o.y);
  g.rotate(B.roll);
  g.scale(s, -s); // 以米为单位、y 朝上画
  g.beginPath();
  g.rect(-6, -0.03, 14, 12);
  g.clip();
  const px = 1 / s; // 一个像素是多少米
  const inkC = css(pal.ink);
  const paperC = css(pal.paper);
  // 船身：墨，船板两道纸刀，船舷一道纸沿
  g.fillStyle = inkC;
  polyPath(g, [[-3.05, 0.98], [-2.3, 0.84], [1.5, 0.88], [2.75, 1.06], [3.4, 1.36], [3.05, 0.42], [2.25, -0.1], [-2.45, -0.1], [-3.0, 0.5]]);
  g.fill();
  g.fillStyle = paperC;
  knifeStroke(g, [[-2.9, 0.9], [-2.2, 0.78], [1.5, 0.82], [2.7, 0.99], [3.3, 1.27]], Math.max(1.3 * px * kpx, 0.07), 0.8);
  knifeStroke(g, [[-2.6, 0.5], [-0.5, 0.44], [1.6, 0.48], [2.75, 0.62]], Math.max(1 * px * kpx, 0.06), 0.55);
  knifeStroke(g, [[-2.2, 0.22], [0.4, 0.18], [2.3, 0.26]], Math.max(1 * px * kpx, 0.05), 0.4);
  // 船篷：纸，竹骨一道道墨刀
  g.fillStyle = paperC;
  g.beginPath();
  g.moveTo(-1.0, 0.86);
  g.bezierCurveTo(-0.95, 1.95, 1.05, 1.95, 1.1, 0.88);
  g.closePath();
  g.fill();
  g.fillStyle = inkC;
  for (let i = 0; i < 7; i++) {
    const x = -0.85 + i * 0.29;
    const top = 0.88 + 0.95 * (1 - ((x - 0.05) / 1.06) ** 2);
    knifeStroke(g, [[x, top - 0.08], [x + 0.02, 0.92]], Math.max(1 * px * kpx, 0.05), 0.5);
  }
  knifeStroke(g, [[-1.0, 0.92], [0.05, 0.98], [1.1, 0.92]], Math.max(1.2 * px * kpx, 0.06), 0.9);
  // 渔人：纸蓑衣上竖着刻草茎，斗笠纸面墨沿，手和橹是墨；三个摇橹姿势轮换，不在中间过渡
  const pose = st.boat.pose;
  const lean = [-0.12, 0.0, 0.14][pose] ?? 0;
  const hx = -2.15 + lean;
  g.fillStyle = inkC;
  g.fillRect(-2.35, 0.84, 0.12, 0.55);
  g.fillRect(-2.05, 0.84, 0.12, 0.55);
  const handX = hx + [0.55, 0.75, 0.95][pose];
  const handY = 1.95;
  g.strokeStyle = inkC;
  g.lineWidth = Math.max(1.6 * px * kpx, 0.11);
  g.beginPath();
  g.moveTo(hx + 0.05, 2.3);
  g.lineTo(handX, handY);
  g.stroke();
  // 橹：从手里斜插进船尾后面的水
  g.lineWidth = Math.max(1.4 * px * kpx, 0.08);
  g.beginPath();
  g.moveTo(handX + 0.1, handY + 0.08);
  g.lineTo(-3.9 + [0.15, 0, -0.18][pose], -0.05);
  g.stroke();
  g.fillStyle = paperC;
  polyPath(g, [[hx - 0.42, 1.32], [hx - 0.3, 2.35], [hx + 0.05, 2.55], [hx + 0.38, 2.35], [hx + 0.48, 1.32]]);
  g.fill();
  g.fillStyle = inkC;
  for (let i = 0; i < 5; i++) {
    const x = hx - 0.3 + i * 0.17;
    knifeStroke(g, [[x + 0.02, 2.3], [x - 0.02, 1.4]], Math.max(1 * px * kpx, 0.035), 0.4);
  }
  g.fillStyle = inkC;
  g.fillRect(hx - 0.14, 2.32, 0.3, 0.26);
  // 斗笠
  g.fillStyle = paperC;
  polyPath(g, [[hx - 0.62, 2.55], [hx + 0.04, 2.98], [hx + 0.7, 2.55]]);
  g.fill();
  g.fillStyle = inkC;
  knifeStroke(g, [[hx - 0.66, 2.54], [hx + 0.72, 2.54]], Math.max(1.3 * px * kpx, 0.07), 0.85);
  knifeStroke(g, [[hx + 0.04, 2.92], [hx - 0.25, 2.62]], Math.max(1 * px * kpx, 0.04), 0.4);
  // 船头的灯杆
  g.fillStyle = inkC;
  g.fillRect(2.42, 1.0, Math.max(1.6 * px * kpx, 0.08), 2.4);
  g.strokeStyle = inkC;
  g.lineWidth = Math.max(1.2 * px * kpx, 0.05);
  g.beginPath();
  g.moveTo(2.45, 3.38);
  g.lineTo(2.78, 3.62);
  g.lineTo(2.78, BOAT.lampY + 0.12);
  g.stroke();
  g.restore();
  // 船底的水线白沫
  g.fillStyle = paperC;
  const w0 = view.project([st.boat.x - 2.6, 0, BOAT.z]);
  const w1 = view.project([st.boat.x + 2.6, 0, BOAT.z]);
  if (w0 && w1) {
    knifeStroke(g, [[w0.x - 0.3 * s, w0.y - 0.6 * kpx], [lerp(w0.x, w1.x, 0.5), w0.y + 0.4 * kpx], [w1.x + 0.6 * s, w1.y - 0.8 * kpx]], Math.max(1.6 * kpx, 0.1 * s), 0.6);
  }
  return lampScreen(view, st);
}

function lampScreen(view, st) {
  const p = view.project([st.boat.x + 2.78, BOAT.lampY + st.boat.bob, BOAT.z]);
  if (!p) return null;
  return { x: p.x, y: p.y, r: lampRadiusPx(p.scale, view.H, st.params.redMinPx) };
}

/** 红灯：平的一点红，不描边、不高光、不渐变；落在墨上时外面一圈细纸环。 */
function drawLamp(g, lamp, pal, kpx) {
  if (!lamp) return;
  g.fillStyle = css(pal.paper);
  g.beginPath();
  g.arc(lamp.x, lamp.y, lamp.r + 1.3 * kpx, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = css(pal.red);
  g.beginPath();
  g.arc(lamp.x, lamp.y, lamp.r, 0, Math.PI * 2);
  g.fill();
}

/** 穿过喷汽：纸缕从汽团中心向外长满画面，满白时只剩几道横着掠过的墨刀。 */
function drawWhiteout(g, view, pal, st, kpx) {
  const w = st.whiteout;
  if (w <= 0.001) return;
  const W = view.W, H = view.H;
  const bx = KUN.head + KUN.blowP * (KUN.tail - KUN.head);
  const c = st.camera.take === 0 ? view.project([bx, kunTopAt(bx, st.kunRise) + 5, KUN.z]) : null;
  const ox = c ? c.x : W * 0.45;
  const oy = c ? c.y : H * 0.45;
  const rowH = 7 * kpx;
  g.fillStyle = css(pal.paper);
  for (let y = 0, r = 0; y < H + rowH; y += rowH, r++) {
    const reach = (w * w * (1.25 + 0.5 * hu(r, 71)) * W) - Math.abs(y - oy) * (1 - w) * 2.2;
    if (reach <= 0) continue;
    const x0 = ox - reach * (0.8 + 0.3 * hu(r, 72));
    const x1 = ox + reach * (0.9 + 0.3 * hu(r, 73));
    g.fillRect(x0, y - 0.5, x1 - x0, rowH + 1);
  }
  // 掠过的墨刀，往左边滑
  g.fillStyle = css(pal.ink);
  const drift = st.t * 900 * kpx;
  for (let i = 0; i < 22; i++) {
    const y = (hu(i, 81) * H);
    const len = (60 + 220 * hu(i, 82)) * kpx;
    const x = ((hu(i, 83) * (W + 600 * kpx) - drift * (0.6 + 0.8 * hu(i, 84))) % (W + 600 * kpx) + W + 600 * kpx) % (W + 600 * kpx) - 300 * kpx;
    const a = clamp(w * 1.6 - 0.5, 0, 1);
    if (a <= 0 || hu(i, 85) > 0.55 + 0.45 * w) continue;
    knifeStroke(g, [[x, y], [x + len * 0.5, y + 1.5 * kpx], [x + len, y]], (1.5 + 3 * hu(i, 86)) * kpx * a, 0.35);
  }
}

// ---------------------------------------------------------------- 印刷一遍
function buildPrintTextures(W, H) {
  const PAD = 48;
  const TW = W + PAD * 2, TH = H + PAD * 2;
  const fib = new Float32Array(TW * TH);
  const mot = new Float32Array(TW * TH);
  const spk = new Uint8Array(TW * TH);
  const k = H / DESIGN_H;
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      const i = y * TW + x;
      // 纸纤维：横向拉长的细纹加一层颗粒
      fib[i] = (valueNoise2d(x / (5.5 * k), y / (1.3 * k), 501) - 0.5) * 1.3 + (hu(x, y + 503) - 0.5) * 0.7;
      // 墨面不匀：大块起伏
      mot[i] = (valueNoise2d(x / (38 * k), y / (31 * k), 507) - 0.5) * 1.4 + (valueNoise2d(x / (9 * k), y / (7 * k), 509) - 0.5) * 0.6;
      spk[i] = hu(x, y + 511) > 0.99935 ? 1 : 0;
    }
  }
  // 纸渍：只在纸张上沿，很淡
  const blotch = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const top = (1 - y / H) ** 2.2;
    for (let x = 0; x < W; x++) {
      blotch[y * W + x] = top * smoothstep(0.45, 0.8, valueNoise2d(x / (150 * k), y / (90 * k), 513));
    }
  }
  return { W, H, PAD, TW, fib, mot, spk, blotch };
}

/** 印刷一遍：in 与 out 可以是同一块缓冲。纸纹按 printIdx 跳动（固定频率），与输出帧率无关。 */
export function printPass(src, out, tex, printIdx, pal) {
  const { W, H, PAD, TW, fib, mot, spk, blotch } = tex;
  const ox = Math.floor(hu(printIdx, 601) * PAD * 2);
  const oy = Math.floor(hu(printIdx, 602) * PAD * 2);
  const inkL = 0.2126 * pal.ink[0] + 0.7152 * pal.ink[1] + 0.0722 * pal.ink[2];
  const papL = 0.2126 * pal.paper[0] + 0.7152 * pal.paper[1] + 0.0722 * pal.paper[2];
  const span = Math.max(1, papL - inkL);
  const flick = 1 + (hu(printIdx, 603) - 0.5) * 0.016;
  const cx = W / 2, cy = H / 2, rr = 1 / (cx * cx + cy * cy);
  for (let y = 0; y < H; y++) {
    const row = (y + oy) * TW + ox;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const r = src[o], g = src[o + 1], b = src[o + 2];
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const q = clamp((papL - L) / span, 0, 1); // 1 = 墨
      const ti = row + x;
      let m = flick * (1 + (1 - q) * (0.028 * fib[ti] - 0.032 * blotch[y * W + x]) + q * 0.12 * mot[ti]);
      const dx = x - cx, dy = y - cy;
      m *= 1 - 0.07 * Math.max(0, (dx * dx + dy * dy) * rr - 0.35);
      let R = r * m, G = g * m, B = b * m;
      if (q > 0.6 && spk[ti]) {
        R = lerp(R, pal.paper[0], 0.45);
        G = lerp(G, pal.paper[1], 0.45);
        B = lerp(B, pal.paper[2], 0.45);
      }
      out[o] = R;
      out[o + 1] = G;
      out[o + 2] = B;
      out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 「北冥」字模
const PLATE_PX = Object.freeze({ w: 560, h: 240 });
function buildPlateMask(g) {
  const doc = g?.canvas?.ownerDocument;
  let c = null;
  if (doc && typeof doc.createElement === 'function') {
    c = doc.createElement('canvas');
    c.width = PLATE_PX.w;
    c.height = PLATE_PX.h;
  } else if (typeof globalThis.OffscreenCanvas === 'function') {
    c = new globalThis.OffscreenCanvas(PLATE_PX.w, PLATE_PX.h);
  }
  if (!c) return null;
  const x = c.getContext('2d');
  x.clearRect(0, 0, PLATE_PX.w, PLATE_PX.h);
  x.fillStyle = '#ffffff';
  x.textBaseline = 'middle';
  x.textAlign = 'left';
  x.font = `400 ${Math.round(PLATE_PX.h * 0.8)}px "MaShanZheng"`;
  x.fillText(PLATE_TEXT, PLATE_PX.w * 0.06, PLATE_PX.h * 0.54);
  const d = x.getImageData(0, 0, PLATE_PX.w, PLATE_PX.h).data;
  const alpha = new Uint8Array(PLATE_PX.w * PLATE_PX.h);
  for (let i = 0; i < alpha.length; i++) alpha[i] = d[i * 4 + 3];
  return { w: PLATE_PX.w, h: PLATE_PX.h, alpha };
}

// ---------------------------------------------------------------- 任意画面的滤镜：调子变成横刀宽窄
function filterToCuts(rgba, w, h, st, pal) {
  const p = st.params;
  const k = h / DESIGN_H;
  const pitch = Math.max(2.5, p.cutPitch * k);
  const drift = st.t * 14 * k;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
      const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const v = (y + 0.5) / pitch + 0.2 * Math.sin(x * 0.011 / k + Math.floor(y / pitch) * 1.7);
      const tone = smoothstep(0.08, 0.9, L);
      const row = Math.floor(v);
      const segL = (50 + 120 * hu(row, 701)) * k;
      const sv = (x + drift) / segL + hu(row, 702) * 9;
      const j = Math.floor(sv);
      const prof = knifeProfile(sv - j, 0.55);
      const wHalf = 0.52 * tone * (0.55 + 0.45 * prof) * (hu(j, row + 703) < 0.92 ? 1 : 0.3);
      const fr = Math.abs(v - row - 0.5);
      const half = 0.5 / pitch;
      const ov = Math.min(wHalf, fr + half) - Math.max(-wHalf, fr - half);
      let kk = L > 0.93 ? 1 : ov > 0 ? Math.min(1, ov / (2 * half)) : 0;
      const isRed = r > 110 && r > g * 1.7 && r > b * 1.7;
      const isWarm = !isRed && r > 150 && g > 95 && b < g * 0.62;
      let R = pal.ink[0] + (pal.paper[0] - pal.ink[0]) * kk;
      let G = pal.ink[1] + (pal.paper[1] - pal.ink[1]) * kk;
      let B = pal.ink[2] + (pal.paper[2] - pal.ink[2]) * kk;
      if (isWarm) {
        R = pal.ink[0] + (pal.warm[0] - pal.ink[0]) * kk;
        G = pal.ink[1] + (pal.warm[1] - pal.ink[1]) * kk;
        B = pal.ink[2] + (pal.warm[2] - pal.ink[2]) * kk;
      }
      if (isRed) {
        R = pal.red[0]; G = pal.red[1]; B = pal.red[2];
        kk = 1;
      }
      out[o] = R; out[o + 1] = G; out[o + 2] = B; out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 入口
export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let tex = null;
  let plateMask = null;
  let plateTried = false;
  let frameBuf = null;

  const texFor = (W, H) => {
    if (!tex || tex.W !== W || tex.H !== H) tex = buildPrintTextures(W, H);
    return tex;
  };

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const pal = palette(st.params);
    const kpx = H / DESIGN_H;
    if (!plateTried) {
      plateMask = buildPlateMask(g);
      plateTried = true;
    }
    if (!frameBuf || frameBuf.width !== W || frameBuf.height !== H) frameBuf = g.createImageData(W, H);
    renderField(st, W, H, frameBuf.data, { plate: plateMask });
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.putImageData(frameBuf, 0, 0);
    const view = makeView(st.camera, W, H);
    drawSpout(g, view, pal, st, kpx);
    drawBirds(g, view, pal, st, kpx);
    const lamp = drawBoat(g, view, pal, st, kpx);
    drawLamp(g, lamp, pal, kpx);
    drawPosts(g, view, pal, st, kpx);
    drawNetPole(g, view, pal, st, kpx);
    drawWhiteout(g, view, pal, st, kpx);
    // 镜头跟着红穿过纸白时，红留在纸上面
    if (st.whiteout > 0.001) drawLamp(g, lampScreen(view, st), pal, kpx);
    const img = g.getImageData(0, 0, W, H);
    printPass(img.data, img.data, texFor(W, H), st.printIdx, pal);
    g.putImageData(img, 0, 0);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const pal = palette(st.params);
    const cut = filterToCuts(rgba, w, h, st, pal);
    return printPass(cut, cut, texFor(w, h), st.printIdx, pal);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      tex = null;
      plateMask = null;
      plateTried = false;
      frameBuf = null;
    },
  };
}
