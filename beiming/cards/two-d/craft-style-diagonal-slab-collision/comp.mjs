// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 kino-montage 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/kino-montage/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/diagonal-slab-collision 合成：10 s 演示片《远洋》与纸墨一红的印刷调子像素滤镜。
// 画面只有四种零件：沿轴线的斜色块、装“片子”的画窗、带纸白剪边的人形、当梁用的大字；最后整幅压一层纸纤维。
// 画窗里的“片子”是逐像素算出的灰度景（船头破浪、桨、帆、绞盘、海鸥、灯塔、渔网、码头人群、鲲背、桅杆），
// 每卷一组固定黑白点 → S 形曲线 → 映到墨到纸，红只作为印上去的元素出现。
// 纯同构 ES 模块：不引宿主模块，不用不确定的全局量。

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, easeOutCubic, fbm2d, lerp, paperGrain, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d, hash3d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, FINAL_KM, GRID_ORDER, PARAMS_SPEC, TICK } from './evaluate.mjs';

const W0 = 1280;
const H0 = 720;
const SLIDE = 4 / 24; // 撞入时长 0.167 s，缓出后硬停
const STAMP = 3 / 24; // 盖数时长一格
const WIPE_BAND = 173; // 擦条宽（720 线）

const FONT_CJK = '"NotoSansSC"';
const FONT_NUM = '"Barlow"';
const FONT_BRUSH = '"MaShanZheng"';

/** 屏上全部文字，按字体分组；自测逐字核对它们都在仓库字体子集或卡内描线字形里。 */
export const SCREEN_TEXT = Object.freeze({
  cjk: Object.freeze(['远洋', '航距', '远航']),
  brush: Object.freeze(['北冥']),
  barlow: Object.freeze(['3000', 'KM', '05:30', '0123456789']),
  stroke: Object.freeze([
    'TO THE FAR SEA',
    'BEIMING FLEET · THE FAR SEA',
    'REEL 01 · BOW · 05:30',
    'SET SAIL',
    'REELS 01-08 · 9 CREWS',
    'SET SAIL 05:30 · TO THE FAR SEA',
    'REEL 12 · MAST',
    'PHOTO · KUN · NORTH SEA',
  ]),
});

// ---------------------------------------------------------------- 描线字形（窄体几何大写，宽 4 高 7）
// 每个字形是若干折线，坐标按 [x0, y0, x1, y1, ...] 平铺；`dots` 是方点。
export const STROKE_GLYPHS = Object.freeze({
  A: [[0, 7, 0, 1, 1, 0, 3, 0, 4, 1, 4, 7], [0, 4, 4, 4]],
  B: [[0, 7, 0, 0, 3, 0, 4, 1, 4, 2.5, 3, 3.5, 0, 3.5], [3, 3.5, 4, 4.5, 4, 6, 3, 7, 0, 7]],
  C: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 6, 1, 7, 3, 7, 4, 6]],
  D: [[0, 0, 3, 0, 4, 1, 4, 6, 3, 7, 0, 7, 0, 0]],
  E: [[4, 0, 0, 0, 0, 7, 4, 7], [0, 3.5, 3, 3.5]],
  F: [[4, 0, 0, 0, 0, 7], [0, 3.5, 3, 3.5]],
  G: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 6, 1, 7, 3, 7, 4, 6, 4, 4, 2, 4]],
  H: [[0, 0, 0, 7], [4, 0, 4, 7], [0, 3.5, 4, 3.5]],
  I: [[2, 0, 2, 7], [1, 0, 3, 0], [1, 7, 3, 7]],
  K: [[0, 0, 0, 7], [4, 0, 0, 4.2], [1.4, 3, 4, 7]],
  L: [[0, 0, 0, 7, 4, 7]],
  M: [[0, 7, 0, 0, 2, 3.5, 4, 0, 4, 7]],
  N: [[0, 7, 0, 0, 4, 7, 4, 0]],
  O: [[1, 0, 3, 0, 4, 1, 4, 6, 3, 7, 1, 7, 0, 6, 0, 1, 1, 0]],
  P: [[0, 7, 0, 0, 3, 0, 4, 1, 4, 2.8, 3, 3.8, 0, 3.8]],
  R: [[0, 7, 0, 0, 3, 0, 4, 1, 4, 2.8, 3, 3.8, 0, 3.8], [2, 3.8, 4, 7]],
  S: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 2.6, 1, 3.5, 3, 3.5, 4, 4.4, 4, 6, 3, 7, 1, 7, 0, 6]],
  T: [[0, 0, 4, 0], [2, 0, 2, 7]],
  U: [[0, 0, 0, 6, 1, 7, 3, 7, 4, 6, 4, 0]],
  W: [[0, 0, 0.6, 7, 2, 3, 3.4, 7, 4, 0]],
  Y: [[0, 0, 2, 3.5, 4, 0], [2, 3.5, 2, 7]],
  0: [[1, 0, 3, 0, 4, 1, 4, 6, 3, 7, 1, 7, 0, 6, 0, 1, 1, 0]],
  1: [[0.8, 1.2, 2, 0, 2, 7], [0.8, 7, 3.2, 7]],
  2: [[0, 1, 1, 0, 3, 0, 4, 1, 4, 2.6, 0, 7, 4, 7]],
  3: [[0, 1, 1, 0, 3, 0, 4, 1, 4, 2.5, 3, 3.5, 1.4, 3.5], [3, 3.5, 4, 4.5, 4, 6, 3, 7, 1, 7, 0, 6]],
  4: [[3, 7, 3, 0, 0, 5, 4, 5]],
  5: [[4, 0, 0, 0, 0, 3.2, 3, 3.2, 4, 4.2, 4, 6, 3, 7, 1, 7, 0, 6]],
  6: [[4, 1, 3, 0, 1, 0, 0, 1, 0, 6, 1, 7, 3, 7, 4, 6, 4, 4.2, 3, 3.2, 0, 3.2]],
  7: [[0, 0, 4, 0, 1.4, 7]],
  8: [[1, 3.5, 0, 2.5, 0, 1, 1, 0, 3, 0, 4, 1, 4, 2.5, 3, 3.5, 1, 3.5, 0, 4.5, 0, 6, 1, 7, 3, 7, 4, 6, 4, 4.5, 3, 3.5]],
  9: [[0, 6, 1, 7, 3, 7, 4, 6, 4, 1, 3, 0, 1, 0, 0, 1, 0, 2.8, 1, 3.8, 4, 3.8]],
  '-': [[0.6, 3.6, 3.4, 3.6]],
  ':': { dots: [[1, 2], [1, 5.4]] },
  '·': { dots: [[1, 3.6]] },
  ' ': [],
});

const GLYPH_W = 4;
const NARROW = new Set([':', '·']);

function glyphAdvance(ch, track) {
  if (ch === ' ') return 3;
  return (NARROW.has(ch) ? 2 : GLYPH_W) + track;
}

/** 描线字串宽度（以字高 7 为单位）；缺字形直接报错，不回退系统字体。 */
export function strokeTextUnits(str, track = 1.7) {
  let w = 0;
  for (const ch of str) {
    if (!Object.hasOwn(STROKE_GLYPHS, ch)) throw new RangeError(`${CARD_ID}: no stroke glyph for "${ch}"`);
    w += glyphAdvance(ch, track);
  }
  return Math.max(0, w - track);
}

function strokeText(g, str, x, y, cap, color, { track = 1.7, weight = 1.05 } = {}) {
  const s = cap / 7;
  g.save();
  g.strokeStyle = color;
  g.fillStyle = color;
  g.lineWidth = weight * s;
  g.lineCap = 'square';
  g.lineJoin = 'miter';
  let cx = x;
  for (const ch of str) {
    const gl = STROKE_GLYPHS[ch];
    if (gl === undefined) throw new RangeError(`${CARD_ID}: no stroke glyph for "${ch}"`);
    if (Array.isArray(gl)) {
      g.beginPath();
      for (const poly of gl) {
        g.moveTo(cx + poly[0] * s, y + poly[1] * s);
        for (let i = 2; i < poly.length; i += 2) g.lineTo(cx + poly[i] * s, y + poly[i + 1] * s);
      }
      g.stroke();
    } else {
      const q = weight * s * 1.25;
      for (const [dx, dy] of gl.dots) g.fillRect(cx + dx * s - q / 2, y + dy * s - q / 2, q, q);
    }
    cx += glyphAdvance(ch, track) * s;
  }
  g.restore();
  return (cx - x) - track * s;
}

// ---------------------------------------------------------------- 印刷调子
/** S 形曲线：k=0 直通；k≤0.5 时单调，0 和 1 不动。 */
export function toneCurve(x, k) {
  const c = clamp(x, 0, 1);
  return c + 2 * k * (c * c * (3 - 2 * c) - c);
}

function palette(p) {
  return {
    red: parseHexColor(p.signalRed, [207, 42, 31]),
    ink: parseHexColor(p.inkTone, [23, 19, 15]),
    paper: parseHexColor(p.paperTone, [235, 226, 204]),
    redCss: p.signalRed,
    inkCss: p.inkTone,
    paperCss: p.paperTone,
  };
}

function makeCanvas(g2d, w, h) {
  const doc = g2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs a DOM canvas or OffscreenCanvas`);
}

// ---------------------------------------------------------------- 片子：逐像素灰度景
const frac = (z) => z - Math.floor(z);
let SEG_H = 0;
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const l = vx * vx + vy * vy;
  let h = l > 0 ? (wx * vx + wy * vy) / l : 0;
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  SEG_H = h;
  const dx = wx - vx * h;
  const dy = wy - vy * h;
  return Math.sqrt(dx * dx + dy * dy);
}

function cloudSky(u, v, t, seed) {
  return 0.6 + 0.34 * (fbm2d(u * 2.6 + t * 0.03, v * 4.2, { octaves: 3, seed }) - 0.5) - 0.14 * v;
}

function reelBow(u, v, t) {
  const roll = 0.1 * Math.sin(t * 1.25);
  const hz = 0.33 + (u - 0.5) * roll + 0.02 * Math.sin(t * 0.85 + 1);
  let L;
  if (v < hz) {
    L = cloudSky(u, (v / hz) * 0.6, t, 11) + 0.1 * (v / hz);
  } else {
    const d = (v - hz) / (1 - hz);
    const z = 1 / (d + 0.035);
    const sw = Math.sin(z * 1.6 - t * 4.2 + 3 * valueNoise2d(u * 6 * (d + 0.2), z * 0.25, 7));
    L = 0.44 - 0.2 * d + 0.1 * sw * Math.min(1, d * 3) + 0.14 * (1 - Math.min(1, d / 0.06));
  }
  const apex = hz + 0.07;
  const half = (v - apex) * 0.8;
  const du = Math.abs(u - 0.5);
  if (v > apex - 0.03 && du < half + 0.09 && du > half - 0.005) {
    const n = valueNoise2d(u * 34, v * 22 - t * 6, 3);
    L = Math.max(L, 0.45 + 0.55 * n * (1 - (du - half) / 0.09));
  }
  if (v > apex && du < half) {
    const rail = half - du;
    if (rail < 0.035) L = 0.08 + 0.05 * valueNoise2d(u * 50, v * 50, 5);
    else if (rail < 0.046) L = 0.72;
    else {
      const seam = Math.abs(frac(((u - 0.5) / Math.max(1e-3, half)) * 3.5) - 0.5);
      L = 0.36 + 0.12 * (1 - v) + 0.05 * valueNoise2d(u * 40, v * 6, 9) - (seam > 0.44 ? 0.15 : 0);
    }
  }
  if (du < 0.012 && v > apex - 0.12 && v < apex + 0.03) L = 0.1;
  return L;
}

function reelOars(u, v, t, k, a) {
  const x = u * a;
  const wl = 0.62 + 0.012 * Math.sin(u * 9 + t * 2);
  let L = v < wl
    ? cloudSky(u, v * 0.8, t, 21) + 0.05
    : 0.36 - 0.14 * (v - wl) + 0.1 * (fbm2d(u * 7 - t * 0.4, v * 16, { octaves: 2, seed: 23 }) - 0.5);
  const top = 0.47 + 0.012 * Math.sin(u * 2.5 + t * 1.3);
  if (v > top && v < 0.63 && u > 0.01 && u < 0.99) {
    L = 0.12 + 0.1 * (1 - (v - top) / 0.16) + 0.04 * valueNoise2d(u * 60, v * 8, 24);
    if (v - top < 0.014) L = 0.6;
  }
  const ph = t * TAU;
  for (let i = 0; i < 6; i++) {
    const bx = (0.08 + i * 0.17) * a;
    const lean = 0.35 * Math.sin(ph - i * 0.3);
    // 躯干上宽下窄，随划桨前倾后仰；迎光的一侧亮一点
    const sx = bx - Math.sin(lean) * 0.19;
    const sy = top - Math.cos(lean) * 0.19;
    const body = segDist(x, v, bx, top + 0.01, sx, sy);
    if (body < 0.03 + 0.024 * SEG_H) L = 0.12 + 0.1 * clamp((x - bx + 0.04) / 0.08, 0, 1);
    const hx = sx - Math.sin(lean) * 0.06;
    const hy = sy - Math.cos(lean) * 0.06;
    if ((x - hx) ** 2 + (v - hy) ** 2 < 0.031 ** 2) L = 0.2;
    const ang = 1.05 + 0.3 * Math.sin(ph - i * 0.3);
    const px = bx + 0.05 + Math.cos(ang) * 0.05;
    const py = top - 0.025;
    if (segDist(x, v, sx, sy + 0.025, px, py) < 0.017) L = 0.16;
    const ex = px - Math.cos(ang) * 0.6;
    const ey = py + Math.sin(ang) * 0.6;
    if (segDist(x, v, px, py, ex, ey) < (SEG_H > 0.82 ? 0.022 : 0.007)) L = 0.09;
    if (ey > wl) {
      // 桨叶入水处一圈扁平的白沫
      const fx = (x - ex) / 0.09;
      const fy = (v - wl) / 0.018;
      const r = fx * fx + fy * fy;
      if (r < 1) L = Math.max(L, 0.3 + 0.6 * (1 - r) * fbm2d(x * 50, v * 80 - t * 6, { octaves: 2, seed: 31 }));
    }
  }
  return L;
}

function reelSail(u, v, t, k, a) {
  const x = u * a;
  let L = cloudSky(u, v, t, 31) + 0.08;
  if (v > 0.9) L = 0.36 + 0.06 * Math.sin(u * 50 + t * 3);
  const mx = 0.3;
  const belly = 1 + 0.25 * Math.sin(t * 1.6);
  if (v > 0.1 && v < 0.84) {
    const q = (v - 0.1) / 0.74;
    const right = mx + 0.012 + 0.52 * (1 - 0.3 * q) + 0.06 * Math.sin(Math.PI * q) * belly;
    if (u > mx + 0.012 && u < right) {
      const s = (u - mx) / (right - mx);
      L = 0.5 + 0.32 * Math.sin(Math.PI * s * 0.9) - 0.12 * q + 0.04 * Math.sin(v * 80 + t * 9) * s;
      if (Math.abs(frac(q * 9) - 0.5) > 0.46) L -= 0.16;
      if (s > 0.97) L = 0.2;
    }
  }
  if (Math.abs(u - mx) < 0.012 && v > 0.04) L = 0.09;
  if (segDist(x, v, mx * a, 0.04, 0.97 * a, 0.92) < 0.004) L = 0.15;
  if (segDist(x, v, mx * a, 0.04, 0.04 * a, 0.95) < 0.004) L = 0.15;
  return L;
}

function reelWinch(u, v, t, k, a) {
  let L = 0.13 + 0.06 * valueNoise2d(u * 9, v * 9, 41);
  const q = (v - 0.56) / 0.3;
  if (Math.abs(q) < 1 && u > 0.08 && u < 0.84) {
    const c = Math.cos((q * Math.PI) / 2);
    const s = frac(u * 15 + q * 1.2 + t * 1.8);
    L = (0.16 + 0.62 * Math.pow(c, 1.4)) * (s < 0.2 ? 0.4 : 0.85 + 0.15 * Math.sin(s * Math.PI));
    if (u < 0.105 || u > 0.815) L = 0.3 + 0.35 * c;
  }
  const x = u * a;
  if (segDist(x, v, 0.62 * a, 0.26, 1.05 * a, -0.05) < 0.03) L = 0.42 + 0.3 * Math.sin(SEG_H * 70 - t * 14);
  const hx = x - 0.86 * a;
  const hy = v - 0.16 - 0.02 * Math.sin(t * 3);
  if ((hx * hx) / 0.006 + (hy * hy) / 0.004 < 1) L = 0.24 + 0.16 * valueNoise2d(x * 30, v * 30, 42);
  return L;
}

function reelGulls(u, v, t, k, a) {
  const x = u * a;
  let L = 0.84 - 0.22 * v + 0.1 * (fbm2d(u * 2 + t * 0.04, v * 3, { octaves: 2, seed: 51 }) - 0.5);
  if (v > 0.8) L = 0.4 + 0.06 * Math.sin(u * 70 + t * 3 + 5 * valueNoise2d(u * 4, v * 30, 52));
  for (let i = 0; i < 11; i++) {
    const s = 0.03 + 0.03 * hash1d(i, 56);
    const bx = frac(hash1d(i, 54) + t * (0.05 + 0.06 * hash1d(i, 53))) * (a + 0.2) - 0.1;
    const by = 0.14 + 0.55 * hash1d(i, 55) + 0.025 * Math.sin(t * 1.6 + i);
    if (Math.abs(x - bx) > s * 1.3 || Math.abs(v - by) > s * 1.3) continue;
    const fl = 0.55 * Math.sin(t * (7 + 3 * hash1d(i, 57)) + i * 1.7);
    const wx = s * Math.cos(fl);
    const wy = -s * Math.sin(fl) * 0.9 - s * 0.25;
    const w = s * 0.16;
    if (segDist(x, v, bx, by, bx - wx, by + wy) < w || segDist(x, v, bx, by, bx + wx, by + wy) < w) L = 0.12;
  }
  return L;
}

function reelLight(u, v, t, k, a) {
  const x = u * a;
  const hz = 0.64;
  let L;
  if (v < hz) L = 0.22 + 0.45 * Math.pow(v / hz, 1.8) + 0.08 * (fbm2d(u * 3, v * 5 + t * 0.02, { octaves: 2, seed: 61 }) - 0.5);
  else {
    const d = (v - hz) / (1 - hz);
    L = 0.5 - 0.3 * d + 0.08 * Math.sin(u * 80 + d * 20 - t * 2);
  }
  const cx = 0.68 * a;
  const rx = x - cx;
  const ry = v - 0.7;
  if ((rx * rx) / 0.04 + (ry * ry) / 0.006 < 1 && v > 0.62) L = 0.07 + 0.05 * valueNoise2d(x * 40, v * 40, 62);
  const tw = 0.026 + (0.03 * (v - 0.28)) / 0.38;
  if (v > 0.28 && v < 0.66 && Math.abs(x - cx) < tw) L = frac(v * 14) < 0.5 ? 0.1 : 0.34;
  if (v > 0.19 && v < 0.22 && Math.abs(x - cx) < 0.04) L = 0.08;
  if (v >= 0.22 && v <= 0.28 && Math.abs(x - cx) < 0.03) L = 0.97;
  const phi = t * 1.7;
  const dx = x - cx;
  const dy = v - 0.25;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const beamAng = Math.cos(phi) >= 0 ? 0.05 : Math.PI - 0.05;
  let diff = Math.abs(Math.atan2(dy, dx) - beamAng);
  if (diff > Math.PI) diff = TAU - diff;
  const b = Math.max(0, 1 - diff / 0.09) * Math.abs(Math.cos(phi)) * Math.exp(-dist * 1.4);
  return L + 0.55 * b;
}

function reelNet(u, v, t, k, a) {
  const x = u * a;
  const wl = 0.42 + 0.01 * Math.sin(u * 12 + t * 2);
  let L = v < wl
    ? 0.82 - 0.2 * v
    : 0.42 - 0.15 * (v - wl) + 0.06 * Math.sin(u * 40 + t * 2.4 + 4 * valueNoise2d(u * 3, v * 5, 71));
  const bag = 0.44 - 0.2 * Math.max(0, v - 0.2);
  if (Math.abs(u - 0.5) < bag && v > 0.08) {
    const y = v + t * 0.09;
    const line = Math.max(Math.abs(frac((x + y) * 11) - 0.5), Math.abs(frac((x - y) * 11) - 0.5));
    if (line > 0.43) L = v < wl ? 0.14 : 0.2;
    if (v > wl) L = Math.max(L, 0.25 + 0.6 * clamp((valueNoise2d(x * 12, y * 30, 72) - 0.7) / 0.15, 0, 1));
    if (v < wl && line > 0.4 && hash2d(Math.floor(x * 200), Math.floor((v - t * 0.5) * 200), 73) > 0.96) L = 0.92;
  }
  if (Math.abs(v - 0.08) < 0.01 && Math.abs(u - 0.5) < 0.44) L = 0.1;
  return L;
}

const QUAY_ROWS = [[0.66, 0.026, 0.42, 82], [0.73, 0.034, 0.27, 86], [0.81, 0.045, 0.1, 90]];
function reelQuay(u, v, t, k, a) {
  const x = u * a;
  let L = 0.86 - 0.2 * v + 0.07 * (fbm2d(u * 2.2 + t * 0.02, v * 3, { octaves: 2, seed: 81 }) - 0.5);
  if (v > 0.8) {
    L = 0.24;
    if (frac(v * 18) < 0.1 || frac(u * 9 + (Math.floor(v * 18) % 2) * 0.5) < 0.04) L = 0.12;
  }
  for (const [vb, s, tone, seed] of QUAY_ROWS) {
    const sp = s * 2;
    const j0 = Math.floor(x / sp);
    for (let j = j0 - 1; j <= j0 + 1; j++) {
      const cx = (j + 0.5) * sp + (hash1d(j, seed) - 0.5) * sp * 0.5;
      const hg = s * (0.9 + 0.25 * hash1d(j, seed + 1));
      const top = vb - 3.2 * hg;
      const dx = x - cx;
      const hy = v - (top + 0.55 * hg);
      if (dx * dx + hy * hy < (0.55 * hg) ** 2) L = tone;
      if (v > top + 0.95 * hg && v < vb && Math.abs(dx) < 0.85 * hg) L = tone;
      if (hash1d(j, seed + 2) > 0.62) {
        const ang = 1.2 + 0.5 * Math.sin(t * 6 + j);
        const sx = cx + 0.6 * hg;
        const sy = top + 1.3 * hg;
        if (segDist(x, v, sx, sy, sx + Math.cos(ang) * 1.7 * hg, sy - Math.sin(ang) * 1.7 * hg) < 0.22 * hg) L = tone;
      }
    }
  }
  return L;
}

function reelKun(u, v, t, k, a) {
  const x = u * a;
  const hz = 0.3;
  let L;
  if (v < hz) L = 0.52 + 0.22 * (v / hz) + 0.16 * (fbm2d(u * 2.5 + t * 0.02, v * 5, { octaves: 3, seed: 91 }) - 0.5);
  else {
    const d = (v - hz) / (1 - hz);
    L = 0.46 - 0.22 * d + 0.14 * (fbm2d(u * 4 + t * 0.08, d * 9 - t * 0.4, { octaves: 4, seed: 92 }) - 0.5);
    L += 0.06 * Math.sin(u * 40 + d * 6 - t * 2) * (1 - d);
  }
  const rise = 0.85 + 0.15 * Math.sin(t * 1.3 - 1.4);
  const c = 0.48 + 0.05 * Math.sin(t * 0.45);
  const q = (u - c) / 0.42;
  const dome = Math.max(0, 1 - q * q);
  const fin = Math.exp(-(((u - c - 0.22) / 0.035) ** 2)) * (u > c + 0.22 ? 1.8 : 1);
  const wl = 0.8 + 0.01 * Math.sin(u * 30 + t * 4);
  const yb = wl - 0.44 * rise * Math.sqrt(dome) - 0.07 * rise * fin;
  if (v > yb && v < wl) {
    // 鲲背：顶上受光，往下沉进暗里；皮上有斑，背上的水顺着往下淌成细亮线
    const depth = (v - yb) / Math.max(0.02, wl - yb);
    L = 0.1 + 0.42 * Math.pow(1 - depth, 2.5) * (0.55 + 0.45 * (1 - Math.abs(q)));
    L += 0.08 * (fbm2d(x * 7, v * 7, { octaves: 3, seed: 93 }) - 0.5);
    if (valueNoise2d(x * 30, v * 30, 94) > 0.82) L += 0.12;
    if (valueNoise2d(x * 260, (v - yb) * 2 - t * 2.5, 95) > 0.84 && depth > 0.05 && depth < 0.75) L = Math.max(L, 0.62 - 0.3 * depth);
  }
  if (Math.abs(v - wl) < 0.03 && dome > 0.01) {
    const f = fbm2d(x * 26, v * 40 - t * 2, { octaves: 3, seed: 96 });
    L = Math.max(L, 0.4 + 0.55 * f * (1 - Math.abs(v - wl) / 0.03));
  }
  return L;
}

function reelMast(u, v, t, k, a) {
  const Y = v + 0.95 * (1 - k);
  const x = u * a;
  const cx = 0.5 * a;
  let L = 0.64 - 0.1 * Y + 0.18 * (fbm2d(u * 2 + t * 0.03, Y * 2.5, { octaves: 3, seed: 101 }) - 0.5);
  if (Y > 1.78) L = 0.32 + 0.08 * (fbm2d(u * 6 - t * 0.3, Y * 14, { octaves: 2, seed: 102 }) - 0.5);
  if (Y > 1.52 && Y < 1.8 && Math.abs(u - 0.5) < 0.46 - (Y - 1.52) * 0.3) L = Y < 1.54 ? 0.6 : 0.1 + 0.05 * valueNoise2d(u * 40, Y * 40, 103);
  const yards = [0.42, 0.82, 1.18];
  const spans = [0.3, 0.38, 0.44];
  for (let i = 0; i < 3; i++) {
    const top = yards[i];
    if (Y > top && Y < top + 0.32) {
      const q = (Y - top) / 0.32;
      const half = spans[i] * (1 + 0.1 * q);
      const du = Math.abs(u - 0.5);
      if (du < half) {
        // 帆布：中间鼓、两边背光，帆缝竖着走
        L = 0.46 + 0.22 * Math.cos((du / half) * 1.4) - 0.16 * q + 0.05 * Math.sin(Y * 70 + t * 8);
        L += 0.05 * (fbm2d(u * 8, Y * 8, { octaves: 2, seed: 104 }) - 0.5);
        if (frac(u * 13) < 0.06) L -= 0.1;
      }
    }
    if (Math.abs(Y - top) < 0.014 && Math.abs(u - 0.5) < spans[i] + 0.03) L = 0.1;
  }
  if (Math.abs(x - cx) < 0.02 && Y > 0.12 && Y < 1.62) L = 0.09 + (x > cx + 0.008 ? 0.1 : 0);
  if (segDist(x, Y, cx, 0.13, 0.02 * a, 1.55) < 0.004 || segDist(x, Y, cx, 0.13, 0.98 * a, 1.55) < 0.004) L = 0.14;
  const fx = (x - cx) / a;
  if (fx > 0.02 && fx < 0.26) {
    const w = 0.018 * Math.sin(fx * 22 - t * 7) * fx * 4;
    if (Y > 0.12 + w && Y < 0.21 + w) L = 0.12;
  }
  return L;
}

/** 每卷片子一组固定黑白点（整卷不变，所以不会一帧一帧地抽动）。 */
const REELS = Object.freeze({
  bow: { fn: reelBow, lo: 0.08, hi: 0.9, seed: 1 },
  oars: { fn: reelOars, lo: 0.08, hi: 0.92, seed: 2 },
  sail: { fn: reelSail, lo: 0.1, hi: 0.95, seed: 3 },
  winch: { fn: reelWinch, lo: 0.06, hi: 0.8, seed: 4 },
  gulls: { fn: reelGulls, lo: 0.12, hi: 0.95, seed: 5 },
  light: { fn: reelLight, lo: 0.06, hi: 0.95, seed: 6 },
  net: { fn: reelNet, lo: 0.1, hi: 0.9, seed: 7 },
  quay: { fn: reelQuay, lo: 0.08, hi: 0.95, seed: 8 },
  kun: { fn: reelKun, lo: 0.06, hi: 0.92, seed: 9 },
  mast: { fn: reelMast, lo: 0.08, hi: 0.95, seed: 10 },
});
export const REEL_IDS = Object.freeze(Object.keys(REELS));
const GRID_REELS = ['bow', 'oars', 'sail', 'winch', 'gulls', 'light', 'net', 'quay'];
const GRID_SPEED = [1.4, 1.8, 1.5, 1.7, 1.6, 1.4, 1.8, 1.5];

function blurPass(src, dst, w, h) {
  // [1 2 1]/4 横一遍竖一遍：把算出来的硬边揉成老片子的软边
  for (let y = 0; y < h; y++) {
    const r = y * w;
    for (let x = 0; x < w; x++) {
      const l = src[r + (x > 0 ? x - 1 : x)];
      const rr = src[r + (x < w - 1 ? x + 1 : x)];
      dst[r + x] = (l + 2 * src[r + x] + rr) * 0.25;
    }
  }
  for (let y = 0; y < h; y++) {
    const up = (y > 0 ? y - 1 : y) * w;
    const dn = (y < h - 1 ? y + 1 : y) * w;
    const r = y * w;
    for (let x = 0; x < w; x++) src[r + x] = (dst[up + x] + 2 * dst[r + x] + dst[dn + x]) * 0.25;
  }
}

function developReel(env, id, bw, bh, t, frame, { k = 0, still = false } = {}) {
  const key = `${id}:${bw}x${bh}`;
  const R = REELS[id];
  let slot = env.reels.get(key);
  if (!slot) {
    const c = makeCanvas(env.g2d, bw, bh);
    const g = c.getContext('2d');
    // 片基：暗角乘上一层不匀的曝光，整卷固定
    const base = new Float32Array(bw * bh);
    for (let y = 0, j = 0; y < bh; y++) {
      for (let x = 0; x < bw; x++, j++) {
        const du = (x + 0.5) / bw - 0.5;
        const dv = (y + 0.5) / bh - 0.5;
        const ex = 0.9 + 0.2 * fbm2d((x / bw) * 1.4, (y / bh) * 1.4, { octaves: 2, seed: R.seed * 13 });
        base[j] = (1 - 0.7 * (du * du + dv * dv)) * ex;
      }
    }
    slot = { c, g, img: g.createImageData(bw, bh), raw: new Float32Array(bw * bh), tmp: new Float32Array(bw * bh), base, stamp: '' };
    env.reels.set(key, slot);
  }
  const stamp = still ? `still:${k}` : `${frame}:${t}:${k}`;
  if (slot.stamp === stamp) return slot.c;
  const { ink, paper } = env.pal;
  const curve = env.params.printCurve;
  const flick = still ? 1 : 1 + env.params.flicker * (2 * hash1d(frame, R.seed * 977) - 1);
  const a = bw / bh;
  const { raw, tmp, base } = slot;
  for (let y = 0, j = 0; y < bh; y++) {
    const v = (y + 0.5) / bh;
    for (let x = 0; x < bw; x++, j++) raw[j] = R.fn((x + 0.5) / bw, v, t, k, a);
  }
  blurPass(raw, tmp, bw, bh);
  // 片子才有的划痕和灰尘：每帧换位置；照片不闪不划
  const fs = still ? 0 : frame * 131 + R.seed;
  const scratches = still ? [] : [0, 1].filter((i) => hash1d(fs, i + 7) < 0.45).map((i) => [hash1d(fs, i + 17) * bw, hash1d(fs, i + 27) < 0.5 ? 0.22 : -0.18]);
  if (!still) {
    for (let s = 0; s < 6; s++) {
      const dx = Math.floor(hash1d(fs, s + 41) * (bw - 2));
      const dy = Math.floor(hash1d(fs, s + 51) * (bh - 2));
      const dv = hash1d(fs, s + 61) < 0.5 ? -0.35 : 0.3;
      raw[dy * bw + dx] += dv;
      raw[dy * bw + dx + 1] += dv;
      raw[(dy + 1) * bw + dx] += dv;
    }
  }
  const data = slot.img.data;
  const span = R.hi - R.lo;
  for (let y = 0, i = 0, j = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++, i += 4, j++) {
      let L = raw[j] * base[j];
      for (const [sx, sv] of scratches) if (Math.abs(x - sx) < 0.75) L += sv;
      const grain = (still ? hash2d(x, y, R.seed) : hash3d(x, y, frame, R.seed)) - 0.5;
      const gr = clamp(toneCurve((L - R.lo) / span, curve) * flick + grain * 0.11, 0, 1);
      data[i] = ink[0] + (paper[0] - ink[0]) * gr;
      data[i + 1] = ink[1] + (paper[1] - ink[1]) * gr;
      data[i + 2] = ink[2] + (paper[2] - ink[2]) * gr;
      data[i + 3] = 255;
    }
  }
  slot.g.putImageData(slot.img, 0, 0);
  slot.stamp = stamp;
  return slot.c;
}

function drawCover(g, src, x, y, w, h, zoom = 1) {
  const sw = src.width;
  const sh = src.height;
  const s = Math.max(w / sw, h / sh) * zoom;
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, x + (w - sw * s) / 2, y + (h - sh * s) / 2, sw * s, sh * s);
}

// ---------------------------------------------------------------- 几何与动作
/** 轴线：d 沿色块方向，n 是它的法线；红擦条沿 n 伸展、沿 d 扫过，所以与色块垂直。 */
export function axisOf(p) {
  const a = (p.axisDeg * Math.PI) / 180;
  return { a, d: [Math.cos(a), Math.sin(a)], n: [-Math.sin(a), Math.cos(a)] };
}

const at = (c, ax, s, o) => [c[0] + ax.d[0] * s + ax.n[0] * o, c[1] + ax.d[1] * s + ax.n[1] * o];

function fillPoly(g, pts, color) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
  if (color) {
    g.fillStyle = color;
    g.fill();
  }
}

function band(g, c, ax, s0, s1, o0, o1, color) {
  fillPoly(g, [at(c, ax, s0, o0), at(c, ax, s1, o0), at(c, ax, s1, o1), at(c, ax, s0, o1)], color);
}

/** 撞入：从画外沿给定方向进来，缓出后硬停；返回剩余位移比例（1 = 还在画外，0 = 到位）。 */
function slideLeft(age, dur = SLIDE) {
  if (age < 0) return 1;
  return 1 - easeOutCubic(clamp(age / dur, 0, 1));
}

function stampScale(age, from = 1.35, dur = STAMP) {
  return 1 + (from - 1) * (1 - easeOutCubic(clamp(age / dur, 0, 1)));
}

function slabNumber(g, text, x, base, px, color, { condense = 0.8, weight = 0.05 } = {}) {
  g.save();
  g.font = `500 ${px}px ${FONT_NUM}`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.translate(x, base);
  g.scale(condense, 1);
  g.fillStyle = color;
  g.strokeStyle = color;
  g.lineWidth = px * weight;
  g.lineJoin = 'miter';
  g.strokeText(text, 0, 0);
  g.fillText(text, 0, 0);
  const w = g.measureText(text).width * condense;
  g.restore();
  return w;
}

function measureNumber(g, text, px, condense = 0.8) {
  g.save();
  g.font = `500 ${px}px ${FONT_NUM}`;
  const w = g.measureText(text).width * condense;
  g.restore();
  return w;
}

function cjk(g, text, x, base, px, color, weight = 900) {
  g.font = `${weight} ${px}px ${FONT_CJK}`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillStyle = color;
  g.fillText(text, x, base);
  return g.measureText(text).width;
}

function tag(g, text, x, y, cap, fg, bg) {
  const w = (strokeTextUnits(text) * cap) / 7;
  g.fillStyle = bg;
  g.fillRect(x - 6, y - 5, w + 12, cap + 10);
  strokeText(g, text, x, y, cap, fg, { weight: 1.1 });
  return w + 12;
}

/** 剪下来的工人：分件画出（裤腿、衬衫、手臂、脸、帽），外圈一道纸白剪边，再压一层受光渐变和照片颗粒。 */
const WORKER = [
  ['cap', 0.1, [[-0.05, -0.46], [-0.13, -0.22], [-0.22, 0]], 0.1],
  ['cap', 0.105, [[-0.02, -0.46], [0.1, -0.25], [0.18, 0]], 0.15],
  ['poly', 0, [[-0.27, 0.012], [-0.13, 0.012], [-0.15, -0.04], [-0.25, -0.04]], 0.05],
  ['poly', 0, [[0.12, 0.012], [0.27, 0.012], [0.24, -0.04], [0.13, -0.04]], 0.05],
  ['cap', 0.07, [[-0.03, -0.76], [0.14, -0.6], [0.4, -0.66]], 0.3],
  ['poly', 0, [[-0.12, -0.81], [0.11, -0.81], [0.07, -0.45], [-0.11, -0.45]], 0.44],
  ['cap', 0.022, [[-0.11, -0.47], [0.07, -0.47]], 0.08],
  ['cap', 0.078, [[0.06, -0.76], [0.23, -0.58], [0.44, -0.62]], 0.5],
  ['disc', 0.045, [[0.44, -0.63]], 0.72],
  ['disc', 0.04, [[0.41, -0.67]], 0.62],
  ['cap', 0.06, [[0.01, -0.82], [0.03, -0.86]], 0.55],
  ['disc', 0.07, [[0.035, -0.9]], 0.68],
  ['poly', 0, [[-0.05, -0.93], [0.12, -0.93], [0.1, -1.0], [-0.03, -1.0]], 0.12],
  ['cap', 0.022, [[0.06, -0.93], [0.17, -0.915]], 0.1],
];

function cutoutFigure(g, env, x, y, h, lean, mirror = 1) {
  const P = env.pal;
  const cs = Math.cos(lean);
  const sn = Math.sin(lean);
  const S = ([px, py]) => [x + mirror * h * (px * cs - py * sn), y + h * (px * sn + py * cs)];
  const tone = (q) => `rgb(${P.ink.map((c, i) => Math.round(c + (P.paper[i] - c) * q)).join(',')})`;
  const part = ([kind, wd, pts], extra, style) => {
    g.strokeStyle = style;
    g.fillStyle = style;
    g.beginPath();
    if (kind === 'disc') {
      const c = S(pts[0]);
      g.arc(c[0], c[1], (wd + extra / 2) * h, 0, TAU);
      g.fill();
      return;
    }
    const q = pts.map(S);
    g.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < q.length; i++) g.lineTo(q[i][0], q[i][1]);
    if (kind === 'poly') {
      g.closePath();
      g.fill();
      if (extra > 0) {
        g.lineWidth = extra * h;
        g.stroke();
      }
    } else {
      g.lineWidth = (wd + extra) * h;
      g.stroke();
    }
  };
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const p of WORKER) part(p, 0.034, P.paperCss);
  for (const p of WORKER) part(p, 0, tone(p[3]));
  const lit = S([-0.45, -1.0]);
  const dark = S([0.35, 0]);
  const grad = g.createLinearGradient(lit[0], lit[1], dark[0], dark[1]);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(1, '#8a8580');
  g.globalCompositeOperation = 'multiply';
  for (const p of WORKER) part(p, 0, grad);
  for (const p of WORKER) part(p, 0, env.photoGrain);
  g.restore();
}

// ---------------------------------------------------------------- 五个镜头
function sceneTitle(g, st, env) {
  const { pal: P, ax } = env;
  const A = st.ages;
  g.fillStyle = P.paperCss;
  g.fillRect(-80, -80, W0 + 160, H0 + 160);
  g.save();
  g.translate(640, 360);
  g.scale(st.titlePush, st.titlePush);
  g.translate(-640, -360);

  const C = [640, 520];
  const RH = 62;
  const topAt = (x) => {
    // 红块上沿与竖线 x 的交点
    const p0 = at(C, ax, 0, -RH);
    return p0[1] + ((x - p0[0]) * ax.d[1]) / ax.d[0];
  };

  // 画窗：上沿顶到画框，下沿顺着红块的上边斜切
  if (A['t.win'] >= 0) {
    const poly = [[680, 32], [1240, 32], [1240, topAt(1240)], [680, topAt(680)]];
    g.save();
    fillPoly(g, poly, null);
    g.clip();
    const reel = developReel(env, 'bow', 330, 232, st.t, st.frame);
    drawCover(g, reel, 680, 32, 560, topAt(680) - 32, 1 + 0.02 * st.t);
    if (A['t.win'] < 1 / 24) {
      g.fillStyle = P.paperCss;
      g.globalAlpha = 0.6;
      g.fillRect(600, 0, 700, 600);
      g.globalAlpha = 1;
    }
    g.restore();
    g.strokeStyle = P.inkCss;
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(680, topAt(680));
    g.lineTo(680, 32);
    g.lineTo(1240, 32);
    g.lineTo(1240, topAt(1240));
    g.stroke();
    if (A['t.tag'] >= 0) {
      const text = 'REEL 01 · BOW · 05:30';
      const w = (strokeTextUnits(text) * 9) / 7;
      tag(g, text, 1226 - w, 46, 9, P.paperCss, P.inkCss);
    }
  }

  // 墨条从右、红块从左沿轴线撞入
  if (A['t.ink'] >= 0) {
    const off = 1600 * slideLeft(A['t.ink']);
    band(g, at(C, ax, off, 0), ax, -1600, 1600, 112 - 9, 112 + 9, P.inkCss);
  }
  if (A['t.red'] >= 0) {
    const off = -1600 * slideLeft(A['t.red']);
    const c = at(C, ax, off, 0);
    band(g, c, ax, -1600, 1600, -RH, RH, P.redCss);
    if (A['t.word'] >= 0) {
      const s0 = (250 - C[0]) / ax.d[0] - 700 * slideLeft(A['t.word'], STAMP);
      const q = at(c, ax, s0, 0);
      g.save();
      g.translate(q[0], q[1]);
      g.rotate(ax.a);
      g.font = `900 84px ${FONT_CJK}`;
      g.textBaseline = 'middle';
      g.fillStyle = P.paperCss;
      g.fillText('远洋', 0, 4);
      const w = g.measureText('远洋').width;
      g.restore();
      const q2 = at(c, ax, s0 + w + 30, 0);
      g.save();
      g.translate(q2[0], q2[1]);
      g.rotate(ax.a);
      slabNumber(g, '05:30', 0, 24, 66, P.paperCss, { condense: 0.86, weight: 0.04 });
      g.restore();
    }
  }
  if (A['t.en'] >= 0) {
    const p = clamp(A['t.en'] / (6 / 24), 0, 1);
    const q = at(C, ax, (430 - C[0]) / ax.d[0], RH + 12);
    g.save();
    g.translate(q[0], q[1]);
    g.rotate(ax.a);
    const text = 'BEIMING FLEET · THE FAR SEA';
    const w = (strokeTextUnits(text) * 18) / 7;
    g.beginPath();
    g.rect(-4, -6, (w + 8) * p, 32);
    g.clip();
    strokeText(g, text, 0, 0, 18, P.inkCss);
    g.restore();
  }

  // 大数逐格盖上，单位用红
  const px = 240;
  const digits = '3000';
  let x = 48;
  for (let i = 0; i < 4; i++) {
    const w = measureNumber(g, digits[i], px);
    const age = A[`t.d${i}`];
    if (age >= 0) {
      const s = stampScale(age);
      g.save();
      g.translate(x + w / 2, 300 - px * 0.35);
      g.scale(s, s);
      slabNumber(g, digits[i], -w / 2, px * 0.35, px, P.inkCss);
      g.restore();
    }
    x += w + 4;
  }
  if (A['t.unit'] >= 0) {
    const s = stampScale(A['t.unit'], 1.5);
    g.save();
    g.translate(x + 60, 300 - 36);
    g.scale(s, s);
    slabNumber(g, 'KM', -46, 36, 108, P.redCss, { condense: 0.8, weight: 0.06 });
    g.restore();
  }
  if (A['t.en'] >= 0) {
    const p = clamp(A['t.en'] / (6 / 24), 0, 1);
    g.save();
    g.beginPath();
    g.rect(40, 318, 400 * p, 40);
    g.clip();
    strokeText(g, 'TO THE FAR SEA', 52, 328, 24, P.inkCss);
    g.restore();
  }
  g.restore();
}

const GX = 44;
const GY = 44;
const GW = 840;
const GH = 632;
const GAP = 14;

function sceneGrid(g, st, env) {
  const { pal: P } = env;
  const A = st.ages;
  g.fillStyle = P.inkCss;
  g.fillRect(-80, -80, W0 + 160, H0 + 160);
  const cw = (GW - 2 * GAP) / 3;
  const ch = (GH - 2 * GAP) / 3;
  GRID_ORDER.forEach(([r, c], i) => {
    const x = GX + c * (cw + GAP);
    const y = GY + r * (ch + GAP);
    const age = A[`g.c${i}`];
    const centre = i === GRID_ORDER.length - 1;
    if (age < 0) {
      g.strokeStyle = centre ? P.redCss : P.paperCss;
      g.globalAlpha = centre ? 1 : 0.2;
      g.lineWidth = centre ? 3 : 2;
      g.strokeRect(x + 2, y + 2, cw - 4, ch - 4);
      g.globalAlpha = 1;
      if (centre && st.grid.count > 0) {
        const w = measureNumber(g, String(st.grid.count), 150);
        slabNumber(g, String(st.grid.count), x + (cw - w) / 2, y + ch / 2 + 54, 150, P.redCss);
      }
      return;
    }
    const s = lerp(0.55, 1, easeOutBack(clamp(age / TICK, 0, 1)));
    g.save();
    g.translate(x + cw / 2, y + ch / 2);
    g.scale(s, s);
    if (centre) {
      g.fillStyle = P.redCss;
      g.fillRect(-cw / 2, -ch / 2, cw, ch);
      const w = measureNumber(g, '9', 190);
      slabNumber(g, '9', -w / 2, 68, 190, P.paperCss);
    } else {
      g.beginPath();
      g.rect(-cw / 2, -ch / 2, cw, ch);
      g.clip();
      const reel = developReel(env, GRID_REELS[i], 216, 160, st.t * GRID_SPEED[i] + i * 3.1, st.frame);
      drawCover(g, reel, -cw / 2, -ch / 2, cw, ch);
    }
    g.restore();
  });

  // 红梁从上砸下，竖排标题逐字落下，英文转 90° 贴在旁边
  if (A['g.beam'] >= 0) {
    const p = 1 - slideLeft(A['g.beam']);
    g.fillStyle = P.redCss;
    g.fillRect(900, GY, 16, GH * p);
  }
  ['远', '航'].forEach((chr, i) => {
    const age = A[`g.v${i}`];
    if (age < 0) return;
    const drop = -260 * slideLeft(age, STAMP);
    g.font = `900 150px ${FONT_CJK}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = P.paperCss;
    g.fillText(chr, 1040, 150 + i * 166 + drop);
    g.textAlign = 'left';
  });
  if (A['g.en'] >= 0) {
    const p = clamp(A['g.en'] / (6 / 24), 0, 1);
    g.save();
    g.translate(1150, 452);
    g.rotate(-Math.PI / 2);
    g.beginPath();
    g.rect(-4, -6, 220 * p, 48);
    g.clip();
    strokeText(g, 'SET SAIL', 0, 0, 30, P.paperCss);
    g.restore();
  }
  if (A['g.tag'] >= 0) tag(g, 'REELS 01-08 · 9 CREWS', 936, 640, 10, P.paperCss, P.redCss);
}

function sceneSurge(g, st, env) {
  const { pal: P, ax } = env;
  const c = st.surge;
  const ground = c.ground === 'red' ? P.redCss : P.inkCss;
  g.fillStyle = ground;
  g.fillRect(-80, -80, W0 + 160, H0 + 160);
  const dir = c.idx % 2 === 0 ? -1 : 1;
  const off = 170 * dir * slideLeft(c.age, 2 / 24);
  const ww = 1100;
  const wh = 540;
  g.save();
  g.translate(640 + ax.d[0] * off, 316 + ax.d[1] * off);
  g.rotate((c.tilt * Math.PI) / 180);
  g.save();
  g.beginPath();
  g.rect(-ww / 2, -wh / 2, ww, wh);
  g.clip();
  const reel = developReel(env, c.side, 432, 212, st.t, st.frame);
  drawCover(g, reel, -ww / 2, -wh / 2, ww, wh, c.side === 'kun' ? 1 + 0.12 * c.age : 1);
  g.restore();
  g.strokeStyle = c.ground === 'red' ? P.inkCss : P.paperCss;
  g.lineWidth = 7;
  g.strokeRect(-ww / 2, -wh / 2, ww, wh);
  if (c.side === 'oars') {
    // 剪下来的桨手一个接一个沿轴线撞进来，叠出“很多人一起使劲”
    const lean = 0.14 * Math.sin(st.t * TAU);
    [[150, 330], [310, 300], [460, 272]].forEach(([x, h], i) => {
      const age = c.idx === 0 ? c.age - i * TICK : c.age + 1;
      if (age < 0) return;
      const o = 600 * slideLeft(age, 2 / 24);
      cutoutFigure(g, env, x + o, 300, h, lean, -1);
    });
  }
  g.restore();

  // 计数块：红地上用墨，墨地上用红，绝不红压红
  const block = c.block === 'red' ? P.redCss : P.inkCss;
  g.fillStyle = block;
  g.fillRect(40, 556, 520, 144);
  cjk(g, '航距', 60, 612, 44, P.paperCss);
  const digits = String(c.km).padStart(4, '0');
  const s = stampScale(c.age, 1.18, 2 / 24);
  g.save();
  g.translate(180, 690);
  g.scale(s, s);
  const w = slabNumber(g, digits, 0, 0, 124, P.paperCss);
  slabNumber(g, 'KM', w + 14, 0, 50, P.paperCss);
  g.restore();
}

function sceneHush(g, st, env) {
  const { pal: P } = env;
  g.fillStyle = P.inkCss;
  g.fillRect(-80, -80, W0 + 160, H0 + 160);
  g.fillStyle = P.redCss;
  g.beginPath();
  g.arc(640, 360, 13, 0, TAU);
  g.fill();
}

function sceneResult(g, st, env) {
  const { pal: P, ax } = env;
  const A = st.ages;
  g.fillStyle = P.paperCss;
  g.fillRect(-80, -80, W0 + 160, H0 + 160);
  g.save();
  g.translate(640, 360);
  g.scale(st.push, st.push);
  g.translate(-640, -360);

  // 斜窗：一扇贴着画框上下出血的平行四边形，镜头在里面往上摇
  if (A['r.win'] >= 0) {
    const ox = 640 * slideLeft(A['r.win']);
    const poly = [[800 + ox, -24], [1100 + ox, -24], [1035 + ox, 744], [735 + ox, 744]];
    g.save();
    fillPoly(g, poly, null);
    g.clip();
    const reel = developReel(env, 'mast', 168, 392, st.t, st.frame, { k: st.tiltUp });
    drawCover(g, reel, 735 + ox, -24, 365, 768);
    g.restore();
    g.strokeStyle = P.inkCss;
    g.lineWidth = 10;
    g.beginPath();
    g.moveTo(poly[0][0], poly[0][1]);
    g.lineTo(poly[3][0], poly[3][1]);
    g.moveTo(poly[1][0], poly[1][1]);
    g.lineTo(poly[2][0], poly[2][1]);
    g.stroke();
    if (A['r.tag'] >= 0) tag(g, 'REEL 12 · MAST', 760 + ox, 676, 9, P.paperCss, P.inkCss);
  }

  // 红楔：尖头在左下，沿轴线变粗
  if (A['r.wedge'] >= 0) {
    const c = at([320, 668], ax, -1300 * slideLeft(A['r.wedge']), 0);
    fillPoly(g, [at(c, ax, -470, 0), at(c, ax, 560, -76), at(c, ax, 560, 76)], P.redCss);
  }

  // 斜放的照片：鲲背出水的一张定格，墨框
  if (A['r.photo'] >= 0) {
    const p = slideLeft(A['r.photo']);
    g.save();
    g.translate(1092, 452 - 380 * p);
    g.rotate(((4 + 12 * p) * Math.PI) / 180);
    g.fillStyle = P.inkCss;
    g.fillRect(-153, -106, 306, 212);
    const still = developReel(env, 'kun', 232, 156, 2.2, 0, { still: true });
    drawCover(g, still, -145, -98, 290, 196);
    g.restore();
    if (A['r.tag'] >= 0) tag(g, 'PHOTO · KUN · NORTH SEA', 968, 578, 9, P.paperCss, P.inkCss);
  }

  // 数字重击进场；收尾前单位再盖一次红
  if (A['r.num'] >= 0) {
    const o = -1100 * slideLeft(A['r.num']);
    const q = [44 + ax.d[0] * o, 232 + ax.d[1] * o];
    const rs = A['r.restamp'] >= 0 ? stampScale(A['r.restamp'], 1.12) : 1;
    g.save();
    g.translate(q[0], q[1]);
    g.scale(rs, rs);
    const w = slabNumber(g, String(FINAL_KM), 0, 0, 236, P.inkCss);
    if (A['r.unit'] >= 0) {
      const s = stampScale(A['r.unit'], 1.5);
      const uw = measureNumber(g, 'KM', 98);
      g.save();
      g.translate(w + 20 + uw / 2, -34);
      g.scale(s, s);
      const onRed = A['r.restamp'] >= 0;
      if (onRed) {
        g.fillStyle = P.redCss;
        g.fillRect(-uw / 2 - 12, -52, uw + 24, 104);
      }
      slabNumber(g, 'KM', -uw / 2, 34, 98, onRed ? P.paperCss : P.inkCss, { weight: 0.06 });
      g.restore();
    }
    g.restore();
    if (A['r.restamp'] >= 0 && A['r.restamp'] < 1 / 24) {
      g.fillStyle = P.paperCss;
      g.globalAlpha = 0.55;
      g.fillRect(30, 40, 680, 220);
      g.globalAlpha = 1;
    }
  }
  if (A['r.word'] >= 0) {
    const o = -760 * slideLeft(A['r.word'], STAMP);
    cjk(g, '远洋', 36 + o, 428, 172, P.redCss);
  }
  if (A['r.cap'] >= 0) {
    const o = -620 * slideLeft(A['r.cap'], STAMP);
    g.font = `700 38px ${FONT_CJK}`;
    const cw = g.measureText('远航').width;
    const nw = measureNumber(g, '05:30', 40, 0.86);
    const bw = cw + nw + 18 * 3;
    g.fillStyle = P.inkCss;
    g.fillRect(44 + o, 454, bw, 56);
    cjk(g, '远航', 62 + o, 496, 38, P.paperCss, 700);
    slabNumber(g, '05:30', 62 + o + cw + 18, 497, 40, P.paperCss, { condense: 0.86, weight: 0.03 });
    if (A['r.seal'] >= 0) {
      const s = stampScale(A['r.seal'], 1.5);
      g.save();
      g.translate(44 + bw + 16 + 28, 482);
      g.scale(s, s);
      g.fillStyle = P.redCss;
      g.fillRect(-28, -28, 56, 56);
      g.font = `400 25px ${FONT_BRUSH}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = P.paperCss;
      g.fillText('北', 0, -11);
      g.fillText('冥', 0, 13);
      g.textAlign = 'left';
      g.restore();
    }
  }
  if (A['r.en'] >= 0) {
    const p = clamp(A['r.en'] / (6 / 24), 0, 1);
    g.save();
    g.beginPath();
    g.rect(40, 514, 520 * p, 30);
    g.clip();
    strokeText(g, 'SET SAIL 05:30 · TO THE FAR SEA', 46, 522, 15, P.inkCss);
    g.restore();
  }
  g.restore();
}

const SCENES = { title: sceneTitle, grid: sceneGrid, surge: sceneSurge, hush: sceneHush, result: sceneResult };

// ---------------------------------------------------------------- 卡入口
export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let env = null;

  function ensureEnv(g2d, p) {
    const key = `${p.inkTone}|${p.paperTone}|${p.signalRed}|${p.printCurve}|${p.flicker}|${p.fibre}`;
    if (env && env.key === key) {
      env.g2d = g2d;
      return env;
    }
    const pal = palette(p);
    // 纸纤维：一块固定种子的噪声，整幅相乘
    const fib = makeCanvas(g2d, 256, 256);
    const fg = fib.getContext('2d');
    const fi = fg.createImageData(256, 256);
    for (let y = 0, i = 0; y < 256; y++) {
      for (let x = 0; x < 256; x++, i += 4) {
        const n = 0.5 + 0.5 * paperGrain(x, y, { scale: 0.09, fiber: 0.55, seed: 7 });
        const v = Math.round(255 * (1 - 0.12 * n));
        fi.data[i] = v;
        fi.data[i + 1] = v;
        fi.data[i + 2] = Math.round(v * 0.985);
        fi.data[i + 3] = 255;
      }
    }
    fg.putImageData(fi, 0, 0);
    // 人形里的“照片”颗粒：深墨调的斑驳
    const ph = makeCanvas(g2d, 96, 96);
    const pg = ph.getContext('2d');
    const pi = pg.createImageData(96, 96);
    for (let y = 0, i = 0; y < 96; y++) {
      for (let x = 0; x < 96; x++, i += 4) {
        const n = 0.72 + 0.22 * valueNoise2d(x * 0.15, y * 0.15, 5) + 0.12 * (hash2d(x, y, 6) - 0.5);
        const gr = clamp(toneCurve(n, p.printCurve), 0, 1);
        pi.data[i] = pal.ink[0] + (pal.paper[0] - pal.ink[0]) * gr;
        pi.data[i + 1] = pal.ink[1] + (pal.paper[1] - pal.ink[1]) * gr;
        pi.data[i + 2] = pal.ink[2] + (pal.paper[2] - pal.ink[2]) * gr;
        pi.data[i + 3] = 255;
      }
    }
    pg.putImageData(pi, 0, 0);
    env = {
      key,
      g2d,
      pal,
      params: p,
      reels: new Map(),
      fibre: g2d.createPattern(fib, 'repeat'),
      photoGrain: g2d.createPattern(ph, 'repeat'),
    };
    return env;
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const E = ensureEnv(ctx2d, p);
    E.ax = axisOf(p);
    const g = ctx2d;
    g.save();
    g.scale(W / W0, H / H0);
    g.translate(st.shake[0], st.shake[1]);
    SCENES[st.shot](g, st, E);
    if (st.wipe !== null) {
      // 红擦：垂直于轴线的红条沿轴线扫过，扫过的地方露出下一镜
      const O = [640, 360];
      const ax = E.ax;
      const span = 760 + WIPE_BAND;
      const front = lerp(-760, span, st.wipe);
      const back = front - WIPE_BAND;
      g.save();
      fillPoly(g, [at(O, ax, back, -1400), at(O, ax, back - 3000, -1400), at(O, ax, back - 3000, 1400), at(O, ax, back, 1400)], null);
      g.clip();
      const next = { ...st, shot: 'grid' };
      sceneGrid(g, next, E);
      g.restore();
      band(g, O, ax, back, front, -1400, 1400, E.pal.redCss);
    }
    g.globalCompositeOperation = 'multiply';
    g.globalAlpha = p.fibre;
    g.fillStyle = E.fibre;
    g.fillRect(-80, -80, W0 + 160, H0 + 160);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.restore();
  }

  /** 印刷调子滤镜：亮度按本帧百分位拉伸 → S 曲线 → 墨到纸；明显偏红的像素印成信号红，其余颜色一律不留。 */
  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const p = lastState.params;
    const pal = palette(p);
    const n = w * h;
    const lum = new Float32Array(n);
    const hist = new Uint32Array(256);
    for (let i = 0, j = 0; j < n; i += 4, j++) {
      const l = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
      lum[j] = l;
      hist[Math.min(255, Math.floor(l * 255))]++;
    }
    // shortcut: 百分位按每次调用算，处理一整段素材时应先对整段算一组再逐帧套用，否则会一帧一帧抽动。
    const pct = (q) => {
      let acc = 0;
      for (let b = 0; b < 256; b++) {
        acc += hist[b];
        if (acc >= q * n) return b / 255;
      }
      return 1;
    };
    const lo = pct(0.008);
    const hi = Math.max(lo + 1 / 255, pct(0.994));
    const flick = 1 + p.flicker * (2 * hash1d(lastState.frame, 977) - 1);
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0, i = 0, j = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4, j++) {
        const r = rgba[i];
        const gg = rgba[i + 1];
        const b = rgba[i + 2];
        const fib = 1 - p.fibre * 0.12 * (0.5 + 0.5 * paperGrain(x, y, { scale: 0.09, fiber: 0.55, seed: 7 }));
        if (r - Math.max(gg, b) > 70 && r > 110) {
          out[i] = pal.red[0] * fib;
          out[i + 1] = pal.red[1] * fib;
          out[i + 2] = pal.red[2] * fib;
        } else {
          const t = clamp(toneCurve((lum[j] - lo) / (hi - lo), p.printCurve) * flick, 0, 1);
          out[i] = (pal.ink[0] + (pal.paper[0] - pal.ink[0]) * t) * fib;
          out[i + 1] = (pal.ink[1] + (pal.paper[1] - pal.ink[1]) * t) * fib;
          out[i + 2] = (pal.ink[2] + (pal.paper[2] - pal.ink[2]) * t) * fib;
        }
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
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
      env = null;
    },
  };
}

