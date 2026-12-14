// 来源：本文件参考 肖雄 sy-style-100 固定快照里 18-ink 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/18-ink/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/dry-brush-scroll comp implementation:
// 10s pure-code Xuan-paper sumi ink-wash scroll "北冥沧溟 · 飞白卷轴"
// + pure-JS RGBA Xuan-paper fiber & dry-brush ink-wash post filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  lerp,
  paperGrain as samplePaperGrain,
  smoothstep,
  TAU,
  valueNoise2d,
} from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import {
  applyPaperGrainVignette,
  applySobelInkEdges,
  parseHexColor,
  rgbLuma,
} from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

// Warm pine-soot sumi ink floor (never pure digital black)
const SUMI_RGB = Object.freeze([25, 24, 22]);
const SUMI_HEX = '#191816';

// Perspective depth planes (world z) and five-tone ink density scaling (清 -> 淡 -> 重 -> 浓 -> 焦)
const TIER_Z = Object.freeze([78, 48, 29, 16.5, 8.6]);
const TIER_INK = Object.freeze([0.21, 0.34, 0.58, 0.74, 0.94]);

// Art-directed asymmetrical Song-style coastal mountain peaks:
// [worldX, height, leftHalfWidth, rightHalfWidth, steepness]
const ARCHIPELAGO_PEAKS = Object.freeze([
  // Tier 0: Continuous far misty archipelago spanning the full horizon
  [
    [-44, 6.0, 7.0, 5.5, 1.08],
    [-29, 7.6, 5.2, 6.8, 1.14],
    [-14, 9.2, 5.6, 4.4, 1.18],
    [1.5, 7.8, 4.8, 6.2, 1.12],
    [16, 10.6, 5.4, 4.6, 1.22],
    [32, 8.2, 6.0, 5.2, 1.14],
    [47, 6.4, 5.8, 6.8, 1.08],
  ],
  // Tier 1: Mid-far coastal serrated ridges spanning across left & right
  [
    [-25, 5.4, 4.6, 3.8, 1.18],
    [-14.5, 7.6, 3.6, 4.4, 1.26],
    [-6.2, 9.2, 3.0, 3.9, 1.32],
    [-1.4, 6.2, 2.8, 3.2, 1.24],
    [10.2, 8.6, 3.8, 3.1, 1.30],
    [19.0, 6.0, 4.2, 3.6, 1.20],
    [27.5, 4.8, 4.0, 4.5, 1.15],
  ],
  // Tier 2: Monumental Beiming Main Peak (offset center-left-of-pine so summit rises unobstructed!)
  [
    [0.55, 12.2, 2.35, 3.35, 1.34],
    [3.15, 8.8, 1.75, 2.25, 1.44],
    [-1.85, 7.9, 2.05, 1.65, 1.40],
    [-4.35, 5.2, 2.25, 1.85, 1.30],
    [5.85, 6.1, 1.85, 2.30, 1.32],
  ],
  // Tier 3: Near misty rocky sea-stacks on left-midground & low reef spur
  [
    [-6.25, 2.95, 1.45, 1.15, 1.32],
    [-4.35, 4.15, 1.05, 1.45, 1.44],
    [-2.55, 2.55, 1.15, 1.35, 1.32],
    [1.85, 1.65, 1.65, 1.35, 1.22],
  ],
]);

// Procedural calligraphic brush strokes for "飞", "白", "卷" (normalized [x, y, pressure] in 0..1)
// Guarantees zero system-font fallback and authentic dry-brush tapering.
const BRUSH_GLYPHS = Object.freeze({
  飞: [
    [[0.20, 0.24, 0.88], [0.58, 0.19, 0.72], [0.52, 0.43, 0.62], [0.57, 0.73, 0.84], [0.76, 0.86, 0.96], [0.86, 0.70, 0.30]],
    [[0.76, 0.31, 0.82], [0.64, 0.46, 0.54], [0.56, 0.55, 0.20]],
    [[0.63, 0.55, 0.46], [0.74, 0.63, 0.88], [0.79, 0.69, 0.28]],
  ],
  白: [
    [[0.53, 0.08, 0.86], [0.46, 0.20, 0.56], [0.40, 0.29, 0.20]],
    [[0.27, 0.31, 0.90], [0.27, 0.58, 0.68], [0.28, 0.88, 0.82]],
    [[0.28, 0.32, 0.72], [0.72, 0.29, 0.90], [0.72, 0.58, 0.74], [0.70, 0.87, 0.84]],
    [[0.31, 0.58, 0.64], [0.50, 0.56, 0.58], [0.68, 0.55, 0.64]],
    [[0.29, 0.85, 0.74], [0.50, 0.83, 0.68], [0.70, 0.83, 0.76]],
  ],
  卷: [
    [[0.27, 0.16, 0.62], [0.35, 0.24, 0.84], [0.38, 0.29, 0.28]],
    [[0.74, 0.14, 0.82], [0.66, 0.23, 0.54], [0.60, 0.29, 0.22]],
    [[0.28, 0.35, 0.74], [0.50, 0.33, 0.66], [0.72, 0.32, 0.78]],
    [[0.16, 0.49, 0.84], [0.50, 0.46, 0.68], [0.84, 0.45, 0.88]],
    [[0.51, 0.10, 0.90], [0.47, 0.38, 0.74], [0.34, 0.58, 0.58], [0.16, 0.71, 0.20]],
    [[0.54, 0.42, 0.66], [0.67, 0.56, 0.84], [0.85, 0.68, 0.94], [0.91, 0.69, 0.22]],
    [[0.34, 0.63, 0.74], [0.64, 0.60, 0.84], [0.62, 0.72, 0.72], [0.54, 0.75, 0.32]],
    [[0.36, 0.64, 0.74], [0.35, 0.83, 0.74], [0.48, 0.89, 0.80], [0.71, 0.88, 0.86], [0.73, 0.77, 0.28]],
  ],
});

function makeOffscreen(ctx, w, h) {
  const doc = ctx?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') {
    return new globalThis.OffscreenCanvas(w, h);
  }
  return null;
}

function fastNoise2(x, y, seed = 0) {
  return valueNoise2d(x, y, seed);
}

function fastFbm3(x, y, seed = 0) {
  let s = 0;
  let a = 0.5;
  let px = x;
  let py = y;
  for (let i = 0; i < 3; i++) {
    s += a * valueNoise2d(px, py, seed + i * 71);
    const nx = 1.62 * px + 1.18 * py + 1.7;
    const ny = -1.18 * px + 1.62 * py + 8.9;
    px = nx;
    py = ny;
    a *= 0.5;
  }
  return s / 0.875;
}

function asymPeakProfile(x, p) {
  const dx = x - p[0];
  const hw = dx < 0 ? p[2] : p[3];
  const u = dx / hw;
  return p[1] * Math.pow(1 + u * u, -p[4] * 1.52);
}

function ridgeRoughness(x, h, seed) {
  let r = 0;
  let a = 0.5;
  let f = 0.50;
  for (let i = 0; i < 4; i++) {
    const n = valueNoise2d(x * f, seed * 1.7 + 2.3, seed + i * 31);
    r += a * (1 - Math.abs(n * 2 - 1));
    f *= 2.18;
    a *= 0.5;
  }
  return (r - 0.54) * (0.26 + h * 0.095);
}

function rollingFoothills(x, cell, hMax, seed) {
  const c = Math.floor(x / cell);
  let h = 0;
  for (let k = -1; k <= 1; k++) {
    const ci = c + k;
    const px = (ci + 0.5 + (hash1d(ci * 3 + 1, seed) - 0.5) * 0.58) * cell;
    const u = (x - px) / (cell * 0.46);
    const amp = hMax * (0.30 + 0.70 * hash1d(ci * 7 + 5, seed + 19));
    h = Math.max(h, amp * Math.pow(1 + u * u, -1.48));
  }
  return h;
}

function tierHeight(tier, x) {
  if (tier === 4) {
    // Rugged right coastal headland with flat rocky pavilion terrace around wx = 5.45
    const rise = Math.max(4.55 - x, 0) / 0.82;
    const mainCliff = 3.05 * Math.pow(1 + rise * rise, -1.32) * smoothstep(12.8, 10.2, x);
    const lowerSpur = 0.52 * smoothstep(2.4, 4.4, x);
    const cragStep = 0.24 * smoothstep(5.9, 7.1, x);
    // Flatten small terrace slightly around wx = 5.45 so the stone pavilion sits flush on rock
    const terraceMask = 1 - 0.65 * Math.exp(-Math.pow((x - 5.45) / 0.48, 2));
    const c = mainCliff + lowerSpur + cragStep;
    return c + ridgeRoughness(x, c, 53) * 0.95 * terraceMask;
  }
  const peaks = ARCHIPELAGO_PEAKS[tier];
  let h = 0;
  for (let i = 0; i < peaks.length; i++) {
    h = Math.max(h, asymPeakProfile(x, peaks[i]));
  }
  if (tier === 0) h = Math.max(h, rollingFoothills(x, 5.4, 3.6, 11) + 1.05);
  else if (tier === 1) h = Math.max(h, rollingFoothills(x, 3.9, 2.7, 23) + 0.65);
  else if (tier === 2) h = Math.max(h, rollingFoothills(x, 2.9, 1.65, 37) + 0.28);
  return h + ridgeRoughness(x, h, 13 + tier * 17) * (tier === 3 ? 0.85 : 1.0) - (tier === 3 ? 0.06 : 0);
}

function innerSubPeakLines(tier, x, y, envH, worldPerPx) {
  if (tier !== 1 && tier !== 2) return 0;
  const peaks = ARCHIPELAGO_PEAKS[tier];
  let line = 0;
  const w = worldPerPx * 2.0;
  for (let i = 0; i < peaks.length; i++) {
    const p = peaks[i];
    const hk = asymPeakProfile(x, p) + ridgeRoughness(x, asymPeakProfile(x, p), 101 + i * 19 + tier * 7);
    if (hk < envH - w * 2.2) {
      const dist = Math.abs(y - hk);
      if (dist < w * 4.2) {
        const ln = Math.exp(-dist / w) * smoothstep(hk - p[1] * 0.38, hk, y + p[1] * 0.02);
        const brk = smoothstep(0.26, 0.60, valueNoise2d(x * 2.9, i * 3.1 + tier, 211));
        line = Math.max(line, ln * brk);
      }
    }
  }
  return line;
}

/** Pre-bake raw Xuan paper sheet with organic cloud blotches, crossed mulberry fibers & soft vignette. */
function bakeXuanPaper(ctx, w, h, paperTint, grainAmt) {
  const cv = makeOffscreen(ctx, w, h);
  if (!cv) return null;
  const g = cv.getContext('2d');
  const img = g.createImageData(w, h);
  const data = img.data;
  const base = parseHexColor(paperTint, [243, 237, 226]);
  const gScale = clamp(grainAmt / 0.2, 0.3, 2.2);
  const invW = 1 / w;
  const invH = 1 / h;

  for (let y = 0, idx = 0; y < h; y++) {
    const ny = (y + 0.5) * invH * 2 - 1;
    for (let x = 0; x < w; x++, idx += 4) {
      const nx = (x + 0.5) * invW * 2 - 1;
      const pulp = fastFbm3(x * 0.0032 + 5.2, y * 0.0032 + 3.1, 17);
      const pulpMul = 1 - 0.032 * smoothstep(0.32, 0.88, pulp) * gScale;

      // Crossed long mulberry fiber strands (+34 deg and -58 deg)
      const r1x = 0.829 * x - 0.559 * y;
      const r1y = 0.559 * x + 0.829 * y;
      const r2x = 0.530 * x + 0.848 * y;
      const r2y = -0.848 * x + 0.530 * y;
      const f1 = smoothstep(0.84, 0.95, fastNoise2(r1x * 0.011, r1y * 0.88, 41));
      const f2 = smoothstep(0.86, 0.96, fastNoise2(r2x * 0.009 + 6, r2y * 0.82, 79));
      const fiberMul = 1 - 0.015 * (f1 + f2) * gScale;

      const fine = (hash2d(x, y, 131) - 0.5) * 0.026 * gScale;
      const rad = Math.hypot(nx, ny);
      const vig = 1 - 0.068 * smoothstep(0.58, 1.38, rad);

      const m = pulpMul * fiberMul * vig - fine;
      data[idx] = clamp(Math.round(base[0] * m), 0, 255);
      data[idx + 1] = clamp(Math.round(base[1] * m), 0, 255);
      data[idx + 2] = clamp(Math.round(base[2] * m), 0, 255);
      data[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/** Pre-bake 0.5x crisp polar capillary field for Act 1 ink-drop radial bloom with fine fiber tendrils. */
function bakeBloomField(bw, bh, impactNormX, impactNormY, fullW, fullH) {
  const cx = impactNormX * fullW;
  const cy = impactNormY * fullH;
  const sx = fullW / bw;
  const sy = fullH / bh;
  const count = bw * bh;
  const distArr = new Float32Array(count);
  const edgeModArr = new Float32Array(count);
  const fiberArr = new Float32Array(count);
  const mottleArr = new Float32Array(count);

  for (let y = 0, p = 0; y < bh; y++) {
    const dy = (y + 0.5) * sy - cy;
    for (let x = 0; x < bw; x++, p++) {
      const dx = (x + 0.5) * sx - cx;
      const dist = Math.hypot(dx, dy);
      const ang = Math.atan2(dy, dx);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      // Organic radial outline + crisp high-frequency Xuan capillary tendrils
      const eNoise = fastFbm3(ca * 2.5 + 4.0, sa * 2.5 + 2.5, 311) * 0.19
        + fastFbm3((x + 0.5) * sx * 0.020, (y + 0.5) * sy * 0.020, 353) * 0.085;
      const fib = 0.50 * fastNoise2(ang * 44.0, dist * 0.032, 389)
        + 0.50 * fastNoise2(ang * 98.0 + 3.1, dist * 0.048, 419);
      const mot = fastFbm3((x + 0.5) * sx * 0.024, (y + 0.5) * sy * 0.024, 443);

      distArr[p] = dist;
      edgeModArr[p] = 0.87 + eNoise;
      fiberArr[p] = fib;
      mottleArr[p] = mot;
    }
  }
  return { bw, bh, distArr, edgeModArr, fiberArr, mottleArr };
}

/** Update offscreen capillary bloom RGBA buffer for the current frame radius/ink. */
function renderBloomCanvas(field, bloomCv, radiusPx, coreInk, rimInk) {
  const { bw, bh, distArr, edgeModArr, fiberArr, mottleArr } = field;
  const g = bloomCv.getContext('2d');
  const img = g.createImageData(bw, bh);
  const data = img.data;
  const count = bw * bh;
  const rMax = radiusPx * 1.25 + 44;

  for (let p = 0, idx = 0; p < count; p++, idx += 4) {
    const d = distArr[p];
    if (d > rMax) {
      data[idx + 3] = 0;
      continue;
    }
    const bR = radiusPx * edgeModArr[p];
    const fib = fiberArr[p];
    const feather = 11 + 20 * fib;
    const softEdge = smoothstep(bR + feather * 0.30, bR - feather, d + (fib - 0.5) * 20);
    if (softEdge <= 0.002) {
      data[idx + 3] = 0;
      continue;
    }
    const coreFalloff = 0.34 + 0.66 * Math.pow(smoothstep(bR, 0, d), 0.70);
    const bloomMask = softEdge * coreFalloff;
    // Distinct capillary pigment tide-ring (渗化水渍墨环) along wet frontier
    const ring = Math.exp(-Math.pow((d - bR + 5.5) / 3.8, 2)) * (0.45 + 0.55 * fib);
    const alpha = clamp(
      bloomMask * coreInk * (0.70 + 0.30 * mottleArr[p]) + ring * rimInk * 1.15,
      0,
      0.95,
    );
    data[idx] = SUMI_RGB[0];
    data[idx + 1] = SUMI_RGB[1];
    data[idx + 2] = SUMI_RGB[2];
    data[idx + 3] = Math.round(alpha * 255);
  }
  g.putImageData(img, 0, 0);
}

/** Update alpha-only capillary reveal mask canvas for mountain emergence in Act 1. */
function renderBloomRevealMask(field, maskCv, radiusPx, floorAlpha) {
  const { bw, bh, distArr, edgeModArr, fiberArr } = field;
  const g = maskCv.getContext('2d');
  const img = g.createImageData(bw, bh);
  const data = img.data;
  const count = bw * bh;
  const baseA = clamp(floorAlpha, 0, 1);

  for (let p = 0, idx = 0; p < count; p++, idx += 4) {
    const d = distArr[p];
    const bR = radiusPx * edgeModArr[p];
    const fib = fiberArr[p];
    const feather = 12 + 22 * fib;
    const bloom = smoothstep(bR + feather * 0.30, bR - feather, d + (fib - 0.5) * 20);
    const a = Math.max(baseA, bloom);
    data[idx] = 255;
    data[idx + 1] = 255;
    data[idx + 2] = 255;
    data[idx + 3] = Math.round(clamp(a, 0, 1) * 255);
  }
  g.putImageData(img, 0, 0);
}

/** Pre-bake one world-anchored mountain/cliff depth plane with 焦墨 rims, 披麻皴/斧劈皴 flying-white & 苔点. */
function bakeMountainTier(ctx, tier, dryBrushStrength) {
  const specs = [
    { xMin: -66, xMax: 66, yMin: -0.2, yMax: 13.5, w: 1200, h: 210 },
    { xMin: -42, xMax: 42, yMin: -0.2, yMax: 11.8, w: 1160, h: 250 },
    { xMin: -20, xMax: 20, yMin: -0.2, yMax: 14.2, w: 1240, h: 410 },
    { xMin: -13, xMax: 11, yMin: -0.2, yMax: 5.4, w: 1020, h: 250 },
    { xMin: 1.8, xMax: 11.8, yMin: -0.6, yMax: 4.1, w: 920, h: 440 },
  ][tier];

  const { xMin, xMax, yMin, yMax, w, h } = specs;
  const cv = makeOffscreen(ctx, w, h);
  if (!cv) return null;
  const g = cv.getContext('2d');
  const img = g.createImageData(w, h);
  const data = img.data;

  const worldPerPxX = (xMax - xMin) / w;
  const worldPerPxY = (yMax - yMin) / h;
  const inkCap = TIER_INK[tier];
  const dryGain = clamp(dryBrushStrength, 0.1, 1.0);

  const colH = new Float32Array(w);
  const colSlope = new Float32Array(w);
  const colBaseWave = new Float32Array(w);
  for (let px = 0; px < w; px++) {
    const wx = xMin + (px + 0.5) * worldPerPxX;
    const hh = tierHeight(tier, wx);
    colH[px] = hh;
    colSlope[px] = (tierHeight(tier, wx + worldPerPxX * 2.5) - hh) / (worldPerPxX * 2.5);
    colBaseWave[px] = (fastNoise2(wx * 0.28, tier * 4.3, 491) - 0.5) * 0.85;
  }

  // Moss dots (苔点) clustered organically along ridge shoulders of tiers 2 & 3
  const mossDots = [];
  if (tier === 2 || tier === 3) {
    const cell = tier === 2 ? 0.50 : 0.35;
    const minH = tier === 2 ? 4.4 : 1.75;
    for (let cx = Math.floor(xMin / cell); cx <= Math.ceil(xMax / cell); cx++) {
      if (hash1d(cx * 3 + tier * 17, 701) < 0.54) continue;
      const mx = (cx + 0.5 + (hash1d(cx * 5 + 1, 733) - 0.5) * 0.55) * cell;
      const mh = tierHeight(tier, mx);
      if (mh < minH) continue;
      mossDots.push({
        wx: mx,
        wy: mh - 0.04,
        rx: (tier === 2 ? 0.105 : 0.09) * (0.72 + 0.58 * hash1d(cx * 9, 769)),
        ry: (tier === 2 ? 0.08 : 0.068) * (0.72 + 0.58 * hash1d(cx * 11, 797)),
      });
    }
  }

  for (let py = 0; py < h; py++) {
    const wy = yMax - (py + 0.5) * worldPerPxY;
    const rowOff = py * w * 4;
    for (let px = 0; px < w; px++) {
      const hh = colH[px];
      const wx = xMin + (px + 0.5) * worldPerPxX;
      const bw = worldPerPxY * (1.20 + 2.2 * fastNoise2(px * 0.08 + tier * 7, py * 0.08, 503));
      if (wy > hh + bw) continue;

      const inside = smoothstep(hh + bw, hh - bw, wy);
      if (inside <= 0.002) continue;

      const dy = Math.max(hh - wy, 0);
      const slope = colSlope[px];
      // Organic wavy misty foot fade so mountains dissolve seamlessly (zero hard straight bottom!)
      const footLo = tier === 4 ? 0.06 : (tier === 0 ? 1.15 : 0.55) + colBaseWave[px] * 0.48;
      const footHi = tier === 4 ? 0.95 : lerp(3.45, 4.65, tier / 3) + colBaseWave[px] * 0.55;
      const baseFade = smoothstep(footLo, footHi, wy);
      if (baseFade <= 0.002) continue;

      // Crisp dark summit brush rim (焦墨顶脊)
      const rimBreak = 0.50 + 0.50 * smoothstep(0.28, 0.64, fastNoise2(px * 0.048, tier * 3.1, 521));
      const rim = Math.exp(-dy / (worldPerPxY * 5.2)) * rimBreak;
      const body = Math.exp(-dy / Math.max(hh * 0.56, 0.55));

      let k;
      if (tier === 4) {
        // Foreground headland cliff: crisp chiseled diagonal axe-cut dry-brush strokes (斧劈皴)
        // Rotated at ~-38 deg so facets plunge sharply down-left toward the sea
        const ax = 0.788 * px - 0.615 * py;
        const ay = 0.615 * px + 0.788 * py;
        const mo = fastFbm3(px * 0.009 + 3.2, py * 0.009 + 1.5, 601);
        // Fine sharp rock fissures (narrow crisp hairline cracks, NOT thick worms!)
        const f1 = fastFbm3(ax * 0.008 + 7.1, ay * 0.022 + 4.3, 617);
        const fissure = smoothstep(0.015, 0.0, Math.abs(f1 - 0.5))
          * smoothstep(0.36, 0.72, fastNoise2(px * 0.018, py * 0.018, 631))
          * smoothstep(0.45, 1.85, wy);
        // Broad angled axe-cut slabs + razor dry-brush flying-white bristle splits
        const slab = smoothstep(0.46, 0.68, fastFbm3(ax * 0.009, ay * 0.048, 647));
        const facetStep = 0.35 + 0.65 * smoothstep(0.25, 0.78, ((ax * 0.011 + fastNoise2(ay * 0.018, 2.0, 661)) % 1 + 1) % 1);
        const bristleSplit = smoothstep(0.62 - dryGain * 0.16, 0.84, fastFbm3(ax * 0.022, ay * 0.115, 677));
        const nearTop = Math.exp(-dy / (worldPerPxY * 88));
        const cliffEdgeDark = smoothstep(3.6, 5.1, wx) * 0.16;
        k = Math.max(
          rim * 0.96,
          (0.08 + 0.17 * mo + (0.62 * slab * facetStep + cliffEdgeDark) * (0.34 + 0.66 * nearTop))
            * (1 - 0.74 * dryGain * bristleSplit),
        );
        k = Math.max(k, fissure * 0.78);
      } else {
        // Distant & main ranges: expressive hemp-fiber dry-brush strokes (披麻皴) + flying-white bristle channels
        const warp = Math.sin(py * 0.014 + wx * 0.74) * 0.85
          + (fastNoise2(px * 0.024, py * 0.010, 541 + tier * 13) - 0.5) * 2.1;
        const s1 = px * 0.072 + warp;
        const frac = s1 - Math.floor(s1);
        const hemp = smoothstep(0.17, 0.022, Math.abs(frac - 0.5))
          * smoothstep(0.30, 0.66, fastNoise2(Math.floor(s1) * 1.73, py * 0.025, 557 + tier * 11))
          * body;

        // Pronounced flying-white bristle gaps (枯笔飞白) along sunlit flanks
        const dryTex = fastFbm3(px * 0.052, py * 0.012 + tier * 4.7, 577);
        const dryWhite = smoothstep(0.58 - dryGain * 0.20, 0.80, dryTex);
        const mott = fastFbm3(px * 0.010 + tier * 13.1, py * 0.010 + 2.3, 593);
        const shadedFlank = smoothstep(-0.18, 0.34, -slope);

        k = (0.21 + 0.50 * mott * body + 0.32 * shadedFlank * body) * (1 - 0.84 * dryGain * dryWhite);
        k = Math.max(k, hemp * (0.72 + 0.26 * dryGain));
        k += innerSubPeakLines(tier, wx, wy, hh, worldPerPxY) * 0.70;
        k = Math.max(k, rim * 0.96);
      }

      let alpha = inside * clamp(k, 0, 1) * baseFade * inkCap;

      // Moss dots (苔点) along upper crests of tiers 2 & 3
      if (mossDots.length > 0 && dy < 0.36) {
        for (let m = 0; m < mossDots.length; m++) {
          const md = mossDots[m];
          const dxm = (wx - md.wx) / md.rx;
          if (Math.abs(dxm) > 1.4) continue;
          const dym = (wy - md.wy) / md.ry;
          const d2 = dxm * dxm + dym * dym;
          if (d2 < 1.35) {
            const jitter = (fastNoise2(px * 0.35, py * 0.35, 811) - 0.5) * 0.32;
            const dotA = smoothstep(1.05, 0.35, Math.sqrt(d2) + jitter) * 0.84;
            alpha = Math.max(alpha, dotA);
          }
        }
      }

      const idx = rowOff + px * 4;
      data[idx] = SUMI_RGB[0];
      data[idx + 1] = SUMI_RGB[1];
      data[idx + 2] = SUMI_RGB[2];
      data[idx + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return { cv, xMin, xMax, yMin, yMax, w, h };
}

/** Pre-bake seamless horizontal Xuan-paper mist cloud strip for valley fog & mountain waist-clouds. */
function bakeMistStrip(ctx, w, h, paperTint, seed) {
  const cv = makeOffscreen(ctx, w, h);
  if (!cv) return null;
  const g = cv.getContext('2d');
  const img = g.createImageData(w, h);
  const data = img.data;
  const pRgb = parseHexColor(paperTint, [243, 237, 226]);

  for (let y = 0, idx = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    const vEnv = Math.exp(-Math.pow((ny - 0.5) / 0.27, 2));
    for (let x = 0; x < w; x++, idx += 4) {
      const ang = (x / w) * TAU;
      const n1 = fastFbm3(Math.cos(ang) * 2.2 + 5.0, Math.sin(ang) * 2.2 + ny * 3.4, seed);
      const n2 = fastNoise2(Math.cos(ang) * 5.0 + 11.0, ny * 6.5, seed + 53);
      const cloud = smoothstep(0.30, 0.75, n1 * 0.72 + n2 * 0.28) * vEnv;
      data[idx] = pRgb[0];
      data[idx + 1] = pRgb[1];
      data[idx + 2] = pRgb[2];
      data[idx + 3] = Math.round(clamp(cloud, 0, 1) * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/** Pre-bake organic Xuan-paper-absorbed vermilion sun disc with soft halo & pigment tooth. */
function bakeVermilionSun(ctx, vermilionHex) {
  const size = 180;
  const cv = makeOffscreen(ctx, size, size);
  if (!cv) return null;
  const g = cv.getContext('2d');
  const img = g.createImageData(size, size);
  const data = img.data;
  const vRgb = parseHexColor(vermilionHex, [201, 59, 43]);
  const discR = clamp(Math.round(lerp(vRgb[0], 224, 0.28)), 0, 255);
  const discG = clamp(Math.round(lerp(vRgb[1], 96, 0.24)), 0, 255);
  const discB = clamp(Math.round(lerp(vRgb[2], 70, 0.22)), 0, 255);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rCore = 40;

  for (let y = 0, idx = 0; y < size; y++) {
    for (let x = 0; x < size; x++, idx += 4) {
      const dist = Math.hypot(x - cx, y - cy);
      const edgeWarp = (fastNoise2(x * 0.085, y * 0.085, 881) - 0.5) * 4.8;
      const dr = dist + edgeWarp;
      const core = smoothstep(rCore + 3.8, rCore - 2.6, dr);
      const tooth = 0.84 + 0.16 * fastNoise2(x * 0.24, y * 0.24, 907);
      const halo = smoothstep(rCore + 36, rCore - 6, dr) * 0.12;
      const a = clamp(core * 0.58 * tooth + halo, 0, 0.80);
      data[idx] = discR;
      data[idx + 1] = discG;
      data[idx + 2] = discB;
      data[idx + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

/**
 * Pre-bake gnarled coastal sea-pine (海松) as a smooth organic per-pixel ink-wash sprite!
 * Eliminates segmented straight joints & gives authentic mottled pine bark, knots, broken contours
 * and dense radiating ink pine-needle canopies cleanly framed on the right third of the scroll.
 */
function bakeSeaPineSprite(ctx, dryBrushStrength) {
  // Generous local world bounding box relative to cliff crevice root (wx=4.62, wy=2.72)
  // Wide left/top padding ensures zero clipping on outermost pine-needle fans!
  const xMin = -4.45;
  const xMax = 0.55;
  const yMin = -0.35;
  const yMax = 2.45;
  const w = 780;
  const h = 440;
  const cv = makeOffscreen(ctx, w, h);
  if (!cv) return null;
  const g = cv.getContext('2d');
  const img = g.createImageData(w, h);
  const data = img.data;
  const dryGain = clamp(dryBrushStrength, 0.1, 1.0);

  // Smooth quadratic Bezier segments for gnarled trunk + root claws + 3 arching limbs
  const branches = [
    // Main gnarled trunk emerging out of cliff fissure and sweeping gracefully left
    [0.18, -0.10, -0.58, 0.56, -1.48, 0.76, 0.155, 0.115],
    [-1.48, 0.76, -2.25, 0.92, -2.75, 0.72, 0.115, 0.072],
    [-2.75, 0.72, -3.12, 0.62, -3.42, 0.92, 0.072, 0.042],
    // Small gnarled rock-gripping fissure rootlets anchoring trunk seamlessly into crag
    [0.08, -0.02, 0.24, -0.08, 0.36, -0.22, 0.075, 0.022],
    [-0.08, 0.12, 0.12, 0.14, 0.28, 0.05, 0.055, 0.018],
    // Upward gnarled boughs supporting terraced flat needle pads
    [-0.65, 0.48, -0.82, 0.96, -1.08, 1.38, 0.068, 0.036],
    [-1.62, 0.78, -1.92, 1.18, -2.26, 1.46, 0.062, 0.032],
    [-2.48, 0.79, -2.62, 0.96, -2.78, 1.08, 0.044, 0.025],
  ];

  // Sample each Bezier into fine sub-segments for smooth exact signed-distance evaluation
  const segs = [];
  for (let b = 0; b < branches.length; b++) {
    const [x0, y0, cx, cy, x1, y1, r0, r1] = branches[b];
    const steps = 10;
    for (let s = 0; s < steps; s++) {
      const u0 = s / steps;
      const u1 = (s + 1) / steps;
      const inv0 = 1 - u0;
      const inv1 = 1 - u1;
      const ax = inv0 * inv0 * x0 + 2 * inv0 * u0 * cx + u0 * u0 * x1;
      const ay = inv0 * inv0 * y0 + 2 * inv0 * u0 * cy + u0 * u0 * y1;
      const bx = inv1 * inv1 * x0 + 2 * inv1 * u1 * cx + u1 * u1 * x1;
      const by = inv1 * inv1 * y0 + 2 * inv1 * u1 * cy + u1 * u1 * y1;
      const abx = bx - ax;
      const aby = by - ay;
      segs.push({
        ax, ay, abx, aby,
        invLen2: 1 / Math.max(1e-6, abx * abx + aby * aby),
        r0: lerp(r0, r1, u0),
        r1: lerp(r0, r1, u1),
      });
    }
  }

  // Smooth per-pixel gnarled ink-wash bark (organic silhouette, mottled wash, dark knots, broken contour)
  const wxSpan = xMax - xMin;
  const wySpan = yMax - yMin;
  for (let py = 0; py < h; py++) {
    const qy = yMax - ((py + 0.5) / h) * wySpan;
    const row = py * w * 4;
    for (let px = 0; px < w; px++) {
      const qx = xMin + ((px + 0.5) / w) * wxSpan;
      // Quick bounding box cull for trunk region
      if (qy > 1.66 || qy < -0.30 || qx > 0.46 || qx < -3.62) continue;

      let minD = 99;
      for (let k = 0; k < segs.length; k++) {
        const sg = segs[k];
        const pax = qx - sg.ax;
        const pay = qy - sg.ay;
        const t = clamp((pax * sg.abx + pay * sg.aby) * sg.invLen2, 0, 1);
        const dx = pax - sg.abx * t;
        const dy = pay - sg.aby * t;
        const rad = lerp(sg.r0, sg.r1, t) * (0.86 + 0.28 * fastNoise2(qx * 2.4, qy * 2.4, 911));
        const d = Math.hypot(dx, dy) - rad;
        if (d < minD) minD = d;
      }

      if (minD > 0.045) continue;
      // Organic hand-brushed ink contour & mottled pine bark texture; root melts naturally into cliff crevice
      const rootBlend = smoothstep(0.38, -0.10, qx);
      const edgeNoise = (fastNoise2(qx * 11, qy * 11, 929) - 0.5) * 0.036;
      const fill = smoothstep(0.016, -0.018, minD + edgeNoise);
      const contour = smoothstep(-0.048, -0.012, minD) * smoothstep(0.018, -0.008, minD)
        * smoothstep(0.24, 0.58, fastNoise2(qx * 6.5, qy * 2.8, 947)) * rootBlend;
      const grain = smoothstep(0.42, 0.74, fastNoise2(qx * 3.0, qy * 28.0, 967));
      const knot = smoothstep(0.62, 0.79, fastFbm3(qx * 3.6 + 4.1, qy * 3.6 + 1.8, 983));
      const dryBreak = smoothstep(0.66 - dryGain * 0.14, 0.86, fastNoise2(qx * 4.5, qy * 36.0, 997));

      const barkInk = fill * (0.28 + 0.28 * grain + 0.30 * knot) * (1 - 0.45 * dryGain * dryBreak) * (0.35 + 0.65 * rootBlend);
      const alpha = clamp(Math.max(barkInk, contour * 0.86), 0, 0.94);
      if (alpha <= 0.004) continue;

      const idx = row + px * 4;
      data[idx] = SUMI_RGB[0];
      data[idx + 1] = SUMI_RGB[1];
      data[idx + 2] = SUMI_RGB[2];
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  g.putImageData(img, 0, 0);

  // Paint delicate layered flat pine-needle canopies (松针扇簇) onto the same world-anchored sprite!
  const toPx = (qx, qy) => [
    ((qx - xMin) / wxSpan) * w,
    ((yMax - qy) / wySpan) * h,
  ];
  const pxPerUnit = w / wxSpan;

  const pads = [
    { x: -0.46, y: 0.94, rx: 0.48, ry: 0.14 },
    { x: -1.10, y: 1.44, rx: 0.76, ry: 0.18 },
    { x: -1.58, y: 1.00, rx: 0.62, ry: 0.15 },
    { x: -2.26, y: 1.50, rx: 0.84, ry: 0.19 },
    { x: -2.76, y: 1.08, rx: 0.70, ry: 0.16 },
    { x: -3.38, y: 0.98, rx: 0.54, ry: 0.15 },
  ];

  // Soft feathery ink under-wash blobs (irregular multi-lobe wash, NOT clean geometric ellipses!)
  for (let i = 0; i < pads.length; i++) {
    const pd = pads[i];
    const [pcx, pcy] = toPx(pd.x, pd.y);
    const prx = pd.rx * pxPerUnit;
    const pry = pd.ry * pxPerUnit;
    for (let k = 0; k < 5; k++) {
      const lx = pcx + ((k / 4) - 0.5) * prx * 1.15;
      const ly = pcy + (hash1d(i * 17 + k, 1009) - 0.5) * pry * 0.4;
      const lr = prx * (0.34 + 0.12 * hash1d(k * 7 + i, 1019));
      const grad = g.createRadialGradient(lx, ly, 2, lx, ly, lr);
      grad.addColorStop(0, 'rgba(25, 24, 22, 0.16)');
      grad.addColorStop(0.55, 'rgba(25, 24, 22, 0.07)');
      grad.addColorStop(1, 'rgba(25, 24, 22, 0)');
      g.fillStyle = grad;
      g.beginPath();
      g.ellipse(lx, ly, lr, pry * 0.95, 0, 0, TAU);
      g.fill();
    }
  }

  // Dense, ultra-fine radiating pine-needle fans layered across each flat pad
  g.lineCap = 'round';
  for (let i = 0; i < pads.length; i++) {
    const pd = pads[i];
    const [pcx, pcy] = toPx(pd.x, pd.y);
    const prx = pd.rx * pxPerUnit;
    const pry = pd.ry * pxPerUnit;
    const fanCount = 7;
    for (let j = 0; j < fanCount; j++) {
      const hs = hash1d(j * 11 + i * 29, 1031);
      const fx = pcx + ((j / (fanCount - 1)) - 0.5) * prx * 1.56;
      const fy = pcy + (hs - 0.5) * pry * 0.65 + pry * 0.32;
      const baseLen = (0.22 + 0.07 * hash1d(j * 13 + i * 5, 1049)) * pxPerUnit;
      const needles = 21;
      const a0 = -Math.PI + 0.16 + (hs - 0.5) * 0.18;
      const a1 = -0.16 + (hs - 0.5) * 0.18;

      // Dark needle-cluster knot
      g.fillStyle = 'rgba(25, 24, 22, 0.88)';
      g.beginPath();
      g.arc(fx, fy, 2.3, 0, TAU);
      g.fill();

      for (let k = 0; k < needles; k++) {
        const u = k / (needles - 1);
        const jitterA = (hash1d(k * 17 + j * 31 + i * 7, 1061) - 0.5) * 0.065;
        const ang = lerp(a0, a1, u) + jitterA;
        const nLen = baseLen * (0.68 + 0.42 * hash1d(k * 19 + j * 11 + i, 1087));
        const tipX = fx + Math.cos(ang) * nLen;
        const tipY = fy + Math.sin(ang) * nLen;
        const ng = g.createLinearGradient(fx, fy, tipX, tipY);
        ng.addColorStop(0, 'rgba(25, 24, 22, 0.86)');
        ng.addColorStop(0.65, 'rgba(25, 24, 22, 0.64)');
        ng.addColorStop(1, 'rgba(25, 24, 22, 0.18)');
        g.strokeStyle = ng;
        g.lineWidth = 1.05;
        g.beginPath();
        g.moveTo(fx, fy);
        g.lineTo(tipX, tipY);
        g.stroke();
      }
    }
  }

  return { cv, xMin, xMax, yMin, yMax, w, h, rootWx: 4.62, rootWy: 2.72 };
}

/** Project a world-space point [wx, wy, wz] onto 1280x720 screen space. */
function projectPoint(wx, wy, wz, cam, W, H, focal) {
  const d = Math.max(0.5, wz - cam.z);
  const sc = focal / d;
  return {
    sx: W * 0.5 + (wx - cam.x) * sc,
    sy: H * 0.5 - (wy - cam.y) * sc,
    sc,
    d,
  };
}

/** Draw minimalist dry-brush coastal cliff pavilion (观澜亭) perched flush on the rock terrace. */
function drawCliffPavilion(ctx, sx, sy, sc, revealAlpha) {
  if (revealAlpha <= 0.02) return;
  ctx.save();
  ctx.translate(sx, sy);
  ctx.globalAlpha = revealAlpha * 0.88;
  const u = sc * 0.0105;

  // Stone plinth anchored flush into cliff crest
  ctx.fillStyle = 'rgba(25, 24, 22, 0.78)';
  ctx.beginPath();
  ctx.moveTo(-25 * u, 1 * u);
  ctx.lineTo(25 * u, 1 * u);
  ctx.lineTo(30 * u, 10 * u);
  ctx.lineTo(-29 * u, 10 * u);
  ctx.closePath();
  ctx.fill();

  // Four slender ink pillars & faint balustrade
  ctx.strokeStyle = SUMI_HEX;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.1, 2.2 * u);
  for (const px of [-15, -5.5, 5.5, 15]) {
    ctx.beginPath();
    ctx.moveTo(px * u, 1 * u);
    ctx.lineTo(px * u, -23 * u);
    ctx.stroke();
  }
  ctx.lineWidth = Math.max(0.95, 1.7 * u);
  ctx.beginPath();
  ctx.moveTo(-17 * u, -6 * u);
  ctx.lineTo(17 * u, -6 * u);
  ctx.stroke();

  const drawEave = (ey, span, rise, archH) => {
    ctx.fillStyle = SUMI_HEX;
    ctx.beginPath();
    ctx.moveTo(-span * u, (ey - rise) * u);
    ctx.quadraticCurveTo(-span * 0.42 * u, (ey + 3) * u, 0, (ey - archH) * u);
    ctx.quadraticCurveTo(span * 0.42 * u, (ey + 3) * u, span * u, (ey - rise) * u);
    ctx.quadraticCurveTo(span * 0.36 * u, (ey + 5.5) * u, 0, (ey + 2.5) * u);
    ctx.quadraticCurveTo(-span * 0.36 * u, (ey + 5.5) * u, -span * u, (ey - rise) * u);
    ctx.closePath();
    ctx.fill();
  };
  drawEave(-24, 31, 7.5, 11);
  drawEave(-35, 21, 5.5, 12.5);

  ctx.beginPath();
  ctx.moveTo(0, -46 * u);
  ctx.lineTo(0, -54 * u);
  ctx.lineWidth = Math.max(1.0, 2.0 * u);
  ctx.stroke();
  ctx.restore();
}

/** Draw sparse perspective water-ripple dry-brush lines and near-reef broken reflection. */
function drawSeaAndRipples(ctx, cam, W, H, focal, tier3Sprite, revealP, t, dryBrushStrength) {
  if (revealP <= 0.01) return;
  const wl3 = projectPoint(0, 0, TIER_Z[3], cam, W, H, focal).sy;

  if (tier3Sprite && wl3 < H) {
    const pLeft = projectPoint(tier3Sprite.xMin, 0, TIER_Z[3], cam, W, H, focal);
    const pRight = projectPoint(tier3Sprite.xMax, 0, TIER_Z[3], cam, W, H, focal);
    const pTop = projectPoint(tier3Sprite.xMin, tier3Sprite.yMax, TIER_Z[3], cam, W, H, focal);
    const destW = pRight.sx - pLeft.sx;
    const destH = wl3 - pTop.sy;
    const strips = 22;
    ctx.save();
    for (let s = 0; s < strips; s++) {
      const f0 = s / strips;
      const f1 = (s + 1) / strips;
      const sySrc = tier3Sprite.h * (1 - f1);
      const shSrc = tier3Sprite.h * (f1 - f0);
      const dy = wl3 + destH * f0 * 0.72;
      const dh = destH * (f1 - f0) * 0.72;
      if (dy > H) break;
      const waveX = Math.sin(dy * 0.14 + t * 1.4 + s * 0.7) * (4.0 + f0 * 8.5);
      ctx.globalAlpha = revealP * 0.13 * (1 - f0 * 0.80);
      ctx.save();
      ctx.translate(pLeft.sx + waveX, dy + dh);
      ctx.scale(1, -1);
      ctx.drawImage(tier3Sprite.cv, 0, sySrc, tier3Sprite.w, shSrc, 0, 0, destW, dh);
      ctx.restore();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.lineCap = 'round';
  for (let row = 6; row <= 32; row++) {
    const zr = row * 1.05;
    if (zr <= cam.z + 2.2) continue;
    const proj = projectPoint(0, 0, zr, cam, W, H, focal);
    if (proj.sy < wl3 + 3 || proj.sy > H - 6) continue;
    if (hash1d(row * 13, 1201) < 0.36) continue;
    const distFade = smoothstep(38, 8.5, proj.d);
    const strokeCount = 2 + Math.floor(hash1d(row * 17, 1217) * 3);
    for (let k = 0; k < strokeCount; k++) {
      const seedX = hash1d(row * 31 + k * 7, 1237);
      const wxCenter = lerp(-10.5, 10.5, seedX) + Math.sin(t * 0.35 + row + k) * 0.12;
      const cx = W * 0.5 + (wxCenter - cam.x) * proj.sc;
      const halfLen = (24 + 48 * hash1d(row * 23 + k * 11, 1259)) * clamp(14 / proj.d, 0.45, 1.40);
      if (cx + halfLen < -20 || cx - halfLen > W + 20) continue;
      const ry = proj.sy + Math.sin(wxCenter * 1.2 + row * 1.9 + t * 0.75) * 1.1;
      const alpha = revealP * distFade * (0.20 + 0.18 * hash1d(row * 5 + k, 1277)) * (1 - dryBrushStrength * 0.15);
      ctx.strokeStyle = `rgba(25, 24, 22, ${alpha.toFixed(3)})`;
      ctx.lineWidth = Math.max(0.7, 1.2 * clamp(12 / proj.d, 0.55, 1.25));
      ctx.beginPath();
      ctx.moveTo(cx - halfLen, ry);
      ctx.lineTo(cx + halfLen, ry);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Draw original Beiming single-masted bamboo-battened lug-sail vessel (沧溟孤帆) + shimmering ink reflection. */
function drawBeimingSailJunk(ctx, cam, W, H, focal, junk, revealP, t, dryBrushStrength) {
  if (revealP <= 0.01) return;
  const p = projectPoint(junk.worldX, junk.bobY, junk.worldZ, cam, W, H, focal);
  const s = p.sc;

  const paintSilhouette = (isReflection) => {
    ctx.save();
    ctx.translate(p.sx, p.sy);
    if (isReflection) {
      ctx.scale(1, -0.68);
    }

    // Crescent upturned wooden hull (single dry-brush sweep)
    ctx.fillStyle = SUMI_HEX;
    ctx.beginPath();
    ctx.moveTo(-1.10 * s, -0.07 * s);
    ctx.quadraticCurveTo(-0.34 * s, 0.06 * s, 0.24 * s, 0.05 * s);
    ctx.quadraticCurveTo(0.80 * s, 0.04 * s, 1.14 * s, -0.11 * s);
    ctx.quadraticCurveTo(0.64 * s, 0.17 * s, 0.02 * s, 0.16 * s);
    ctx.quadraticCurveTo(-0.66 * s, 0.16 * s, -1.10 * s, -0.07 * s);
    ctx.closePath();
    ctx.fill();

    if (!isReflection) {
      ctx.strokeStyle = `rgba(243, 237, 226, ${(0.42 * dryBrushStrength).toFixed(3)})`;
      ctx.lineWidth = Math.max(1.0, 0.026 * s);
      ctx.beginPath();
      ctx.moveTo(-0.60 * s, 0.06 * s);
      ctx.quadraticCurveTo(0.0, 0.10 * s, 0.56 * s, 0.05 * s);
      ctx.stroke();
    }

    // Deck cabin & helmsman silhouette at stern
    ctx.fillStyle = SUMI_HEX;
    ctx.beginPath();
    ctx.moveTo(-0.65 * s, -0.01 * s);
    ctx.quadraticCurveTo(-0.45 * s, -0.22 * s, -0.24 * s, -0.01 * s);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = SUMI_HEX;
    ctx.lineWidth = Math.max(1.0, 0.024 * s);
    ctx.beginPath();
    ctx.moveTo(-0.94 * s, -0.05 * s);
    ctx.lineTo(-1.30 * s, 0.09 * s);
    ctx.stroke();

    // Tilted wooden mast
    const mastTopX = 0.08 * s;
    const mastTopY = -1.38 * s;
    ctx.strokeStyle = SUMI_HEX;
    ctx.lineWidth = Math.max(1.4, 0.036 * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0.02 * s, 0.02 * s);
    ctx.lineTo(mastTopX, mastTopY);
    ctx.stroke();

    // Curved bamboo-battened lug-sail (东方硬帆)
    const billow = (0.14 + 0.03 * junk.sailSwell) * s;
    ctx.beginPath();
    ctx.moveTo(0.08 * s, -1.32 * s);
    ctx.quadraticCurveTo(0.45 * s, -1.28 * s, 0.70 * s, -1.12 * s);
    ctx.quadraticCurveTo(0.74 * s + billow, -0.66 * s, 0.62 * s, -0.18 * s);
    ctx.quadraticCurveTo(0.24 * s, -0.16 * s, -0.22 * s, -0.24 * s);
    ctx.quadraticCurveTo(-0.14 * s + billow * 0.45, -0.76 * s, -0.12 * s, -1.14 * s);
    ctx.closePath();

    ctx.fillStyle = isReflection ? 'rgba(25, 24, 22, 0.56)' : 'rgba(25, 24, 22, 0.46)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(25, 24, 22, 0.88)';
    ctx.lineWidth = Math.max(1.15, 0.027 * s);
    ctx.stroke();

    if (!isReflection) {
      ctx.save();
      ctx.clip();
      for (let b = 1; b <= 5; b++) {
        const u = b / 6;
        const ry = lerp(-1.24 * s, -0.22 * s, u);
        ctx.strokeStyle = 'rgba(25, 24, 22, 0.76)';
        ctx.lineWidth = Math.max(0.85, 0.019 * s);
        ctx.beginPath();
        ctx.moveTo(-0.24 * s, ry + 0.03 * s);
        ctx.quadraticCurveTo(0.28 * s + billow * 0.55, ry - 0.03 * s, 0.76 * s, ry + 0.02 * s);
        ctx.stroke();
      }
      ctx.strokeStyle = `rgba(243, 237, 226, ${(0.36 * dryBrushStrength).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.8, 0.018 * s);
      for (let v = 0; v < 4; v++) {
        const vx = lerp(-0.04 * s, 0.56 * s, v / 3);
        ctx.beginPath();
        ctx.moveTo(vx, -1.22 * s);
        ctx.quadraticCurveTo(vx + billow * 0.35, -0.70 * s, vx - 0.02 * s, -0.22 * s);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.strokeStyle = 'rgba(25, 24, 22, 0.52)';
    ctx.lineWidth = Math.max(0.7, 0.013 * s);
    ctx.beginPath();
    ctx.moveTo(mastTopX, mastTopY + 0.04 * s);
    ctx.lineTo(1.04 * s, -0.09 * s);
    ctx.stroke();
    ctx.restore();
  };

  // Delicate ink-wash broken water reflection (organic tapering ripples, NOT rigid grey bars!)
  ctx.save();
  for (let band = 0; band < 12; band++) {
    const u = band / 11;
    const by = p.sy + 4 + band * 5.2;
    const bh = lerp(4.2, 1.8, u);
    const keep = smoothstep(0.24, 0.62, fastNoise2(band * 1.4, t * 0.9, 1301));
    if (keep <= 0.05) continue;
    ctx.save();
    ctx.globalAlpha = revealP * 0.19 * (1 - u * 0.82) * keep;
    ctx.beginPath();
    ctx.rect(p.sx - 1.5 * s, by, 3.0 * s, bh);
    ctx.clip();
    ctx.translate(Math.sin(t * 2.2 + band * 1.45) * (2.0 + u * 8.5), 0);
    paintSilhouette(true);
    ctx.restore();
  }
  ctx.restore();

  // Gentle trailing water wake behind stern
  ctx.save();
  ctx.strokeStyle = `rgba(25, 24, 22, ${(0.26 * revealP).toFixed(3)})`;
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i <= 18; i++) {
    const u = i / 18;
    const wx = p.sx - 1.02 * s - u * 155;
    const wy = p.sy + 4 + Math.sin(u * 10 - t * 2.5) * 1.7 * (1 - u * 0.5);
    if (i === 0) ctx.moveTo(wx, wy);
    else ctx.lineTo(wx, wy);
  }
  ctx.stroke();
  ctx.restore();

  // Main sail vessel
  ctx.save();
  ctx.globalAlpha = revealP * 0.92;
  paintSilhouette(false);
  ctx.restore();
}

/** Draw curving flock of minimalist sumi ink sea-cranes (掠海墨鹤) soaring across upper sky. */
function drawInkCranes(ctx, W, H, t) {
  ctx.save();
  ctx.strokeStyle = SUMI_HEX;
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const bt = t - 3.35 - i * 0.16;
    if (bt < 0) continue;
    const x = W * 0.78 - bt * 76 - i * 23 + (i > 2 ? 40 : 0);
    const y = H * 0.22 + (i - 2.5) * 12 + Math.sin(bt * 1.15 + i * 1.2) * 6.5 - bt * 3.8;
    if (x < -40 || x > W + 40) continue;
    const flap = Math.sin(bt * 7.8 + i * 1.65);
    const span = lerp(11.0, 6.5, i / 5);
    const fadeIn = smoothstep(0, 0.55, bt);
    ctx.globalAlpha = 0.80 * fadeIn * lerp(0.95, 0.58, i / 5);
    ctx.lineWidth = lerp(1.7, 1.1, i / 5);
    ctx.beginPath();
    ctx.moveTo(x - span, y - 2.0 - flap * 4.0);
    ctx.quadraticCurveTo(x - span * 0.45, y - 3.0 - flap * 1.3, x, y);
    ctx.quadraticCurveTo(x + span * 0.45, y - 3.0 - flap * 1.3, x + span, y - 2.0 - flap * 4.0);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw one tapered calligraphic brush stroke from normalized [x, y, pressure] control points. */
function drawCalligraphicStroke(ctx, pts, ox, oy, size, baseWidth) {
  if (pts.length < 2) return;
  const samples = [];
  const segSteps = 8;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    for (let s = 0; s < segSteps; s++) {
      const u = s / segSteps;
      samples.push([
        ox + lerp(p0[0], p1[0], u) * size,
        oy + lerp(p0[1], p1[1], u) * size,
        lerp(p0[2], p1[2], u) * baseWidth,
      ]);
    }
  }
  const last = pts[pts.length - 1];
  samples.push([ox + last[0] * size, oy + last[1] * size, last[2] * baseWidth]);

  const leftSide = [];
  const rightSide = [];
  for (let i = 0; i < samples.length; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const r = samples[i][2] * 0.5;
    leftSide.push([samples[i][0] + nx * r, samples[i][1] + ny * r]);
    rightSide.push([samples[i][0] - nx * r, samples[i][1] - ny * r]);
  }

  ctx.beginPath();
  ctx.moveTo(leftSide[0][0], leftSide[0][1]);
  for (let i = 1; i < leftSide.length; i++) ctx.lineTo(leftSide[i][0], leftSide[i][1]);
  for (let i = rightSide.length - 1; i >= 0; i--) ctx.lineTo(rightSide[i][0], rightSide[i][1]);
  ctx.closePath();
  ctx.fill();
}

/** Render vertical calligraphy ("北冥" in MaShanZheng + procedural dry-brush "飞白卷") & carved vermilion seal ("北冥"). */
function drawCalligraphyAndSeal(ctx2d, scratchCv, st, W, H, dryBrushStrength, vermilionHex) {
  const anyVisible = st.titleChars[0] > 0.005 || st.subChars[0] > 0.005 || st.seal.active;
  if (!anyVisible || !scratchCv) return;

  const cw = scratchCv.width;
  const ch = scratchCv.height;
  const g = scratchCv.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, cw, ch);

  const revealClip = (cx, cy, sz, prog, seedCode) => {
    const top = cy - sz * 0.62;
    const hgt = sz * 1.24;
    const front = top + hgt * clamp(prog, 0, 1);
    g.beginPath();
    g.moveTo(cx - sz, top);
    for (let i = 0; i <= 10; i++) {
      const xx = cx - sz + (i / 10) * sz * 2;
      const rag = prog < 0.995 ? Math.sin(i * 1.85 + seedCode) * sz * 0.065 : 0;
      g.lineTo(xx, front + rag);
    }
    g.lineTo(cx + sz, top);
    g.closePath();
    g.clip();
  };

  // 1. Main vertical brush title: "北" and "冥" strictly in repo's MaShanZheng subset (ZERO system fallback!)
  const mainChars = ['北', '冥'];
  const mainFontPx = 96;
  for (let i = 0; i < mainChars.length; i++) {
    const prog = st.titleChars[i];
    if (prog <= 0.005) continue;
    const cx = 82;
    const cy = 80 + i * 110;
    g.save();
    revealClip(cx, cy, mainFontPx, prog, mainChars[i].charCodeAt(0));
    g.font = `400 ${mainFontPx}px "MaShanZheng"`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = SUMI_HEX;
    g.fillText(mainChars[i], cx, cy);
    g.restore();
  }

  // 2. Secondary vertical colophon: "飞", "白", "卷" drawn 100% procedurally with calligraphic brush strokes
  const subList = ['飞', '白', '卷'];
  const subSz = 36;
  for (let i = 0; i < subList.length; i++) {
    const prog = st.subChars[i];
    if (prog <= 0.005) continue;
    const cx = 162;
    const cy = 94 + i * 45;
    const strokes = BRUSH_GLYPHS[subList[i]];
    g.save();
    revealClip(cx, cy, subSz * 1.1, prog, 31 + i * 17);
    g.fillStyle = SUMI_HEX;
    for (let s = 0; s < strokes.length; s++) {
      drawCalligraphicStroke(g, strokes[s], cx - subSz * 0.5, cy - subSz * 0.5, subSz, 4.9);
    }
    g.restore();
  }

  // 3. Carved vermilion square seal ("北冥" white-on-vermilion using MaShanZheng) stamped cleanly in open sky whitespace
  if (st.seal.active && st.seal.alpha > 0.01) {
    const sx = 162;
    const sy = 258;
    const sz = 54;
    g.save();
    g.translate(sx, sy);
    g.rotate(-0.036);
    g.scale(st.seal.scale, st.seal.scale);
    g.globalAlpha = st.seal.alpha;
    g.fillStyle = vermilionHex;
    g.beginPath();
    g.roundRect(-sz * 0.5, -sz * 0.5, sz, sz, 4.5);
    g.fill();

    g.globalCompositeOperation = 'destination-out';
    g.font = '400 26px "MaShanZheng"';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('北', 0, -sz * 0.21);
    g.fillText('冥', 0, sz * 0.23);
    g.strokeStyle = 'rgba(0,0,0,0.45)';
    g.lineWidth = 1.1;
    g.strokeRect(-sz * 0.44, -sz * 0.44, sz * 0.88, sz * 0.88);
    g.restore();
  }

  // 4. Compact pure-JS flying-white (飞白) dry-brush bristle erosion + wet-ink capillary bleed pass
  const img = g.getImageData(0, 0, cw, ch);
  const src = img.data;
  const out = new Uint8ClampedArray(src.length);
  const vRgb = parseHexColor(vermilionHex, [201, 59, 43]);
  const dryAmt = clamp(dryBrushStrength, 0.1, 1.0);

  for (let y = 1; y < ch - 1; y++) {
    const row = y * cw;
    for (let x = 1; x < cw - 1; x++) {
      const i = (row + x) * 4;
      const a0 = src[i + 3] / 255;
      const aL = src[(row + x - 1) * 4 + 3] / 255;
      const aR = src[(row + x + 1) * 4 + 3] / 255;
      const aU = src[((y - 1) * cw + x) * 4 + 3] / 255;
      const aD = src[((y + 1) * cw + x) * 4 + 3] / 255;
      const halo = (aL + aR + aU + aD) * 0.25;
      if (a0 < 0.01 && halo < 0.04) continue;

      const r = src[i];
      const gg = src[i + 1];
      const isSeal = r > gg + 40;
      if (isSeal) {
        const tooth = 0.82 + 0.18 * smoothstep(0.32, 0.62, fastNoise2(x * 0.42, y * 0.42, 1409))
          - 0.36 * smoothstep(0.66, 0.85, fastNoise2(x * 0.16 + 7, y * 0.16, 1427));
        const a = clamp(a0 * tooth, 0, 1);
        out[i] = vRgb[0];
        out[i + 1] = vRgb[1];
        out[i + 2] = vRgb[2];
        out[i + 3] = Math.round(a * 255);
      } else {
        const gx = aR - aL;
        const gy = aD - aU;
        const edgeMag = Math.hypot(gx, gy);
        // Crisp calligraphic flying-white bristle streaks running along brush sweep
        const streak = fastNoise2(x * 0.056, y * 0.72, 1451);
        const dryBreak = smoothstep(0.54 - dryAmt * 0.16, 0.79, streak) * (0.48 + 0.52 * clamp(edgeMag * 1.5, 0, 1));
        const a = clamp(Math.max(a0 * (1 - 0.78 * dryAmt * dryBreak), halo * 0.28), 0, 1);
        out[i] = SUMI_RGB[0];
        out[i + 1] = SUMI_RGB[1];
        out[i + 2] = SUMI_RGB[2];
        out[i + 3] = Math.round(a * 255);
      }
    }
  }
  img.data.set(out);
  g.putImageData(img, 0, 0);

  ctx2d.drawImage(scratchCv, Math.round(W * 0.030), Math.round(H * 0.048));
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  let cacheKey = '';
  let paperCv = null;
  let bloomField = null;
  let bloomCv = null;
  let maskCv = null;
  let layerWorkCv = null;
  let mountainSprites = null;
  let pineSprite = null;
  let mistStrips = null;
  let sunCv = null;
  let calligCv = null;

  function ensureCaches(ctx2d, W, H, p, bloomImpactX, bloomImpactY) {
    const key = [
      W,
      H,
      p.paperTint,
      p.vermilionAccent,
      p.paperGrain.toFixed(3),
      p.dryBrushStrength.toFixed(3),
    ].join('|');
    if (cacheKey === key && paperCv) return;
    cacheKey = key;

    paperCv = bakeXuanPaper(ctx2d, W, H, p.paperTint, p.paperGrain);
    // Crisp 0.5x capillary bloom field for razor-sharp Act 1 fibrous edges
    const bw = Math.max(240, Math.round(W * 0.5));
    const bh = Math.max(135, Math.round(H * 0.5));
    bloomField = bakeBloomField(bw, bh, bloomImpactX, bloomImpactY, W, H);
    bloomCv = makeOffscreen(ctx2d, bw, bh);
    maskCv = makeOffscreen(ctx2d, bw, bh);
    layerWorkCv = makeOffscreen(ctx2d, W, H);

    mountainSprites = [0, 1, 2, 3, 4].map((tier) => bakeMountainTier(ctx2d, tier, p.dryBrushStrength));
    pineSprite = bakeSeaPineSprite(ctx2d, p.dryBrushStrength);
    mistStrips = [
      bakeMistStrip(ctx2d, 512, 112, p.paperTint, 1103),
      bakeMistStrip(ctx2d, 512, 112, p.paperTint, 1151),
    ];
    sunCv = bakeVermilionSun(ctx2d, p.vermilionAccent);
    calligCv = makeOffscreen(ctx2d, 236, 420);
  }

  function blitMountainPlane(targetCtx, sprite, tier, cam, W, H, focal, alpha = 1) {
    if (!sprite || alpha <= 0.005) return;
    const wz = TIER_Z[tier];
    const pTL = projectPoint(sprite.xMin, sprite.yMax, wz, cam, W, H, focal);
    const pBR = projectPoint(sprite.xMax, sprite.yMin, wz, cam, W, H, focal);
    const dw = pBR.sx - pTL.sx;
    const dh = pBR.sy - pTL.sy;
    targetCtx.save();
    targetCtx.globalAlpha = clamp(alpha, 0, 1);
    targetCtx.drawImage(sprite.cv, pTL.sx, pTL.sy, dw, dh);
    targetCtx.restore();
  }

  function blitSeaPine(ctx2d, sprite, cam, W, H, focal, revealP) {
    if (!sprite || revealP <= 0.01) return;
    const wz = TIER_Z[4];
    const pTL = projectPoint(sprite.rootWx + sprite.xMin, sprite.rootWy + sprite.yMax, wz, cam, W, H, focal);
    const pBR = projectPoint(sprite.rootWx + sprite.xMax, sprite.rootWy + sprite.yMin, wz, cam, W, H, focal);
    const dw = pBR.sx - pTL.sx;
    const dh = pBR.sy - pTL.sy;

    ctx2d.save();
    // Unfurl organically from the cliff root (right) leftward & upward across Act 2
    if (revealP < 0.995) {
      const growW = dw * clamp(revealP * 1.12, 0, 1);
      ctx2d.beginPath();
      ctx2d.rect(pBR.sx - growW, pTL.sy - 8, growW + 12, dh + 16);
      ctx2d.clip();
    }
    ctx2d.globalAlpha = smoothstep(0, 0.28, revealP);
    ctx2d.drawImage(sprite.cv, pTL.sx, pTL.sy, dw, dh);
    ctx2d.restore();
  }

  function drawMistBand(ctx2d, stripCv, centerY, bandH, driftPhase, alpha, W) {
    if (!stripCv || alpha <= 0.005) return;
    const tileW = Math.round(W * 0.92);
    const shift = (((driftPhase * tileW) % tileW) + tileW) % tileW;
    ctx2d.save();
    ctx2d.globalAlpha = clamp(alpha, 0, 0.94);
    for (let x = -shift; x < W; x += tileW) {
      ctx2d.drawImage(stripCv, x, centerY - bandH * 0.5, tileW + 2, bandH);
    }
    ctx2d.restore();
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const cam = st.camera;
    const focal = W * 0.58;

    ensureCaches(ctx2d, W, H, p, st.bloom.impactNormX, st.bloom.impactNormY);

    // 1. Warm ivory Xuan paper sheet (anchored, never boiling)
    if (paperCv) {
      ctx2d.drawImage(paperCv, 0, 0, W, H);
    } else {
      ctx2d.fillStyle = p.paperTint;
      ctx2d.fillRect(0, 0, W, H);
    }

    // 2. Delicate cool-slate upper sky wash
    if (st.reveal.skyWash > 0.01) {
      const grad = ctx2d.createLinearGradient(0, 0, 0, H * 0.52);
      grad.addColorStop(0, `rgba(136, 142, 152, ${(0.075 * st.reveal.skyWash).toFixed(4)})`);
      grad.addColorStop(1, 'rgba(136, 142, 152, 0)');
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, W, H * 0.52);
    }

    // 3. Soft washed vermilion sun disc floating cleanly in open upper-left sky whitespace
    if (sunCv && st.reveal.sunDisc > 0.01) {
      const sunX = W * 0.305;
      const sunY = H * 0.210;
      const sunSz = Math.round(H * 0.242);
      ctx2d.save();
      ctx2d.globalAlpha = st.reveal.sunDisc;
      ctx2d.drawImage(sunCv, sunX - sunSz * 0.5, sunY - sunSz * 0.5, sunSz, sunSz);
      ctx2d.restore();
    }

    // 4. Layered mountain depth planes (0: far, 1: mid-far, 2: Beiming main peak, 3: near reef)
    const bloomStillOpening = st.t >= 0.44 && st.t < 2.85;
    const tierReveals = [
      st.reveal.farRange,
      st.reveal.midFarRange,
      st.reveal.mainPeak,
      st.reveal.nearReef,
    ];

    for (let tier = 0; tier < 4; tier++) {
      const rv = tierReveals[tier];
      if (rv > 0.005) {
        if (tier < 3 && bloomStillOpening && layerWorkCv && maskCv && bloomField) {
          const wg = layerWorkCv.getContext('2d');
          wg.clearRect(0, 0, W, H);
          const alphaTier = smoothstep(0.0, 0.45, rv);
          blitMountainPlane(wg, mountainSprites[tier], tier, cam, W, H, focal, alphaTier);
          renderBloomRevealMask(bloomField, maskCv, st.bloom.radiusPx, smoothstep(0.55, 1.0, rv));
          wg.save();
          wg.globalCompositeOperation = 'destination-in';
          wg.drawImage(maskCv, 0, 0, W, H);
          wg.restore();
          ctx2d.drawImage(layerWorkCv, 0, 0);
        } else if (tier === 3 && rv < 0.995 && layerWorkCv) {
          const wg = layerWorkCv.getContext('2d');
          wg.clearRect(0, 0, W, H);
          blitMountainPlane(wg, mountainSprites[tier], tier, cam, W, H, focal, 1);
          ctx2d.save();
          ctx2d.beginPath();
          ctx2d.rect(0, 0, W * clamp(rv * 1.15, 0, 1), H);
          ctx2d.clip();
          ctx2d.globalAlpha = smoothstep(0, 0.55, rv);
          ctx2d.drawImage(layerWorkCv, 0, 0);
          ctx2d.restore();
        } else {
          blitMountainPlane(ctx2d, mountainSprites[tier], tier, cam, W, H, focal, 1);
        }
      }

      // Drifting waist-cloud belts across main peak & mid-far range
      if (tier === 1 && rv > 0.15) {
        const waistP = projectPoint(0, 3.85, TIER_Z[1], cam, W, H, focal);
        drawMistBand(ctx2d, mistStrips[0], waistP.sy, 68, st.mistDrift.mid, 0.52 * p.mistDensity * rv, W);
      }
      if (tier === 2 && rv > 0.15) {
        const waistP = projectPoint(0, 5.45, TIER_Z[2], cam, W, H, focal);
        drawMistBand(ctx2d, mistStrips[1], waistP.sy, 98, st.mistDrift.waist, 0.70 * p.mistDensity * rv, W);
      }

      // Valley mist rising along each range's waterline between depth planes
      if (st.reveal.farRange > 0.05) {
        const wl = projectPoint(0, 0, TIER_Z[tier], cam, W, H, focal);
        const mistH = Math.round(115 * clamp(15 / wl.d, 0.55, 1.45));
        const mistAlpha = (0.66 - tier * 0.06) * p.mistDensity * smoothstep(0, 0.45, st.reveal.farRange);
        drawMistBand(
          ctx2d,
          mistStrips[tier & 1],
          wl.sy - 14 * clamp(14 / wl.d, 0.5, 1.4),
          mistH,
          st.mistDrift.far * (1 + tier * 0.35),
          mistAlpha,
          W,
        );
      }
    }

    // 5. Calm sea surface: broken near-reef reflections & sparse perspective dry-brush ripples
    drawSeaAndRipples(ctx2d, cam, W, H, focal, mountainSprites[3], st.reveal.seaRipples, st.t, p.dryBrushStrength);

    // 6. Original Beiming lug-sail junk gliding peacefully across the misty bay
    drawBeimingSailJunk(ctx2d, cam, W, H, focal, st.junk, st.reveal.sailJunk, st.t, p.dryBrushStrength);

    // 7. Foreground axe-cut right headland crag (斧劈皴) + flush cliff pavilion + organic ink sea-pine
    if (st.reveal.cliffCrag > 0.01) {
      const cr = st.reveal.cliffCrag;
      ctx2d.save();
      if (cr < 0.995) {
        const cutX = W * lerp(1.05, 0.48, cr);
        ctx2d.beginPath();
        ctx2d.moveTo(cutX, 0);
        ctx2d.lineTo(W + 20, 0);
        ctx2d.lineTo(W + 20, H + 20);
        ctx2d.lineTo(cutX - 180, H + 20);
        ctx2d.closePath();
        ctx2d.clip();
      }
      blitMountainPlane(ctx2d, mountainSprites[4], 4, cam, W, H, focal, smoothstep(0, 0.35, cr));
      // Place stone cliff pavilion flush on the exact ridge height at wx = 5.45!
      const pavWy = tierHeight(4, 5.45) - 0.05;
      const pavP = projectPoint(5.45, pavWy, TIER_Z[4], cam, W, H, focal);
      drawCliffPavilion(ctx2d, pavP.sx, pavP.sy, pavP.sc, smoothstep(0.45, 0.95, cr));
      ctx2d.restore();

      blitSeaPine(ctx2d, pineSprite, cam, W, H, focal, st.reveal.pineCanopy);
    }

    // 8. Act 1 Falling ink drop & crisp radial capillary ink bloom
    if (st.drop.active) {
      const dx = st.drop.normX * W;
      const dy = st.drop.normY * H;
      ctx2d.save();
      ctx2d.fillStyle = SUMI_HEX;
      ctx2d.beginPath();
      ctx2d.moveTo(dx, dy - 22);
      ctx2d.bezierCurveTo(dx + 11, dy - 4, dx + 13, dy + 11, dx, dy + 13);
      ctx2d.bezierCurveTo(dx - 13, dy + 11, dx - 11, dy - 4, dx, dy - 22);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();
    }

    if (st.bloom.coreInk > 0.008 && bloomCv && bloomField) {
      renderBloomCanvas(bloomField, bloomCv, st.bloom.radiusPx, st.bloom.coreInk, st.bloom.rimInk);
      ctx2d.drawImage(bloomCv, 0, 0, W, H);
    }

    // 9. Soaring ink sea-cranes gliding across upper mist & sun
    drawInkCranes(ctx2d, W, H, st.t);

    // 10. Act 3 Vertical dry-brush calligraphy ("北冥" / "飞白卷") & pressed vermilion seal ("北冥")
    drawCalligraphyAndSeal(ctx2d, calligCv, st, W, H, p.dryBrushStrength, p.vermilionAccent);
  }

  /**
   * Pure-JS RGBA Xuan-paper ink-wash & dry-brush flying-white pixel filter.
   * Transforms arbitrary scene-linear RGBA input into five-tone pine-soot sumi ink on warm Xuan paper,
   * carving directional dry-brush bristle streaks and preserving sole vermilion accents.
   */
  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const paperRgb = parseHexColor(p.paperTint, [243, 237, 226]);
    const vermRgb = parseHexColor(p.vermilionAccent, [201, 59, 43]);

    const edged = applySobelInkEdges(rgba, [w, h], {
      threshold: 0.14,
      ink: SUMI_RGB,
      paper: null,
      strength: 0.72,
    });
    const grained = applyPaperGrainVignette(edged, [w, h], {
      grain: p.paperGrain * 0.42,
      fiber: p.paperGrain * 0.35,
      vignette: 0.07,
      warmth: 0.04,
      seed: 317,
      lockToPaper: true,
    });

    const out = new Uint8ClampedArray(rgba.length);
    const cx = w * st.bloom.impactNormX;
    const cy = h * st.bloom.impactNormY;
    const maxR = Math.hypot(w, h) * 0.72;
    const bloomReach = lerp(0.18, 1.35, smoothstep(0.0, 0.38, st.u)) * maxR;
    const mistShift = st.mistDrift.waist * 24;
    const dryStr = p.dryBrushStrength;

    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      const mistEnv = Math.exp(-Math.pow((ny - 0.54) / 0.18, 2));
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const sr = rgba[i];
        const sg = rgba[i + 1];
        const sb = rgba[i + 2];
        const gr = grained[i];
        const gg = grained[i + 1];
        const gb = grained[i + 2];

        const lum = rgbLuma(gr, gg, gb);
        let inkAmt = clamp(1 - lum, 0, 1);
        inkAmt = lerp(inkAmt, Math.round(inkAmt * 4) / 4, 0.28);

        const tooth = samplePaperGrain(x, y, { scale: 0.16, fiber: 0.45, seed: 317 });
        const bristle = Math.sin(x * 0.85 + y * 0.22 + tooth * 2.4) * 0.5 + 0.5;
        const flyWhite = smoothstep(0.68 - dryStr * 0.22, 0.92, bristle) * dryStr * 0.55;
        inkAmt = clamp(inkAmt * (1 - flyWhite), 0, 1);

        const mistN = valueNoise2d(x * 0.06 - mistShift, y * 0.11, 509);
        const mistVeil = mistEnv * smoothstep(0.32, 0.78, mistN) * p.mistDensity * 0.62;
        inkAmt *= (1 - mistVeil);

        const dist = Math.hypot(x - cx, y - cy);
        const bloomEnv = smoothstep(bloomReach + 12, bloomReach - 10, dist);
        inkAmt *= Math.max(smoothstep(0.28, 0.55, st.u), bloomEnv);

        let cr = lerp(paperRgb[0], SUMI_RGB[0], inkAmt);
        let cg = lerp(paperRgb[1], SUMI_RGB[1], inkAmt);
        let cb = lerp(paperRgb[2], SUMI_RGB[2], inkAmt);

        const mx = Math.max(sr, sg, sb);
        const mn = Math.min(sr, sg, sb);
        const sat = mx > 24 ? (mx - mn) / mx : 0;
        if (sat > 0.48 && sr > sg * 1.32 && sr > sb * 1.32) {
          const vMix = clamp((sat - 0.45) * 1.45, 0, 0.78);
          cr = lerp(cr, vermRgb[0], vMix);
          cg = lerp(cg, vermRgb[1], vMix);
          cb = lerp(cb, vermRgb[2], vMix);
        }

        out[i] = clamp(Math.round(Math.max(SUMI_RGB[0], cr)), 0, 255);
        out[i + 1] = clamp(Math.round(Math.max(SUMI_RGB[1], cg)), 0, 255);
        out[i + 2] = clamp(Math.round(Math.max(SUMI_RGB[2], cb)), 0, 255);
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
      applied = false;
      lastState = null;
      cacheKey = '';
      paperCv = null;
      bloomField = null;
      bloomCv = null;
      maskCv = null;
      layerWorkCv = null;
      mountainSprites = null;
      pineSprite = null;
      mistStrips = null;
      sunCv = null;
      calligCv = null;
    },
  };
}
