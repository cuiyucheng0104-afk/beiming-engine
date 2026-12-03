// Fast pure-JS RGBA Uint8ClampedArray craft pixel passes for Node comp.mjs and browser post-pass.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba } from './card-kit.mjs';
import { clamp, lerp } from './noise.mjs';
import { hash2d } from './prng.mjs';

export const BAYER_4X4 = Object.freeze([
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
].map((v) => (v + 0.5) / 16));

export const BAYER_8X8 = Object.freeze([
  0, 32, 8, 40, 2, 34, 10, 42,
  48, 16, 56, 24, 50, 18, 58, 26,
  12, 44, 4, 36, 14, 46, 6, 38,
  60, 28, 52, 20, 62, 30, 54, 22,
  3, 35, 11, 43, 1, 33, 9, 41,
  51, 19, 59, 27, 49, 17, 57, 25,
  15, 47, 7, 39, 13, 45, 5, 37,
  63, 31, 55, 23, 61, 29, 53, 21,
].map((v) => (v + 0.5) / 64));

/** Parse #RGB / #RRGGBB hex string or [r,g,b] array into [r, g, b] integers 0..255. */
export function parseHexColor(color, fallback = [20, 20, 22]) {
  if (Array.isArray(color) && color.length >= 3) {
    return [clamp(Math.round(color[0]), 0, 255), clamp(Math.round(color[1]), 0, 255), clamp(Math.round(color[2]), 0, 255)];
  }
  if (typeof color !== 'string') return [...fallback];
  const s = color.trim().replace(/^#/, '');
  if (s.length === 3) {
    return [parseInt(s[0] + s[0], 16), parseInt(s[1] + s[1], 16), parseInt(s[2] + s[2], 16)];
  }
  if (s.length >= 6) {
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  return [...fallback];
}

export function rgbLuma(r, g, b) {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function mixRgb(a, b, t) {
  const u = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
  ];
}

/** Bayer 4x4 or 8x8 ordered dithering (strict 2-color or multi-level). */
export function applyBayerDither(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyBayerDither');
  const {
    matrix = 4,
    levels = 2,
    dark = [16, 18, 22],
    light = [244, 240, 232],
    blockSize = 1,
    invert = false,
    bias = 0,
  } = opts;
  const dRgb = parseHexColor(dark, [16, 18, 22]);
  const lRgb = parseHexColor(light, [244, 240, 232]);
  const mat = matrix === 8 ? BAYER_8X8 : BAYER_4X4;
  const dim = matrix === 8 ? 8 : 4;
  const bs = Math.max(1, Math.round(blockSize));
  const lv = Math.max(2, Math.round(levels));
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const by = Math.floor(y / bs);
    const sy = Math.min(h - 1, by * bs + (bs >> 1));
    const mRow = (by % dim) * dim;
    for (let x = 0; x < w; x++) {
      const bx = Math.floor(x / bs);
      const sx = Math.min(w - 1, bx * bs + (bs >> 1));
      const si = (sy * w + sx) * 4;
      const i = (y * w + x) * 4;
      const lum = clamp(rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]) + bias, 0, 1);
      const thr = mat[mRow + (bx % dim)];
      let q;
      if (lv === 2) {
        q = lum > thr ? 1 : 0;
      } else {
        const scaled = lum * (lv - 1) + (thr - 0.5);
        q = clamp(Math.round(scaled), 0, lv - 1) / (lv - 1);
      }
      if (invert) q = 1 - q;
      out[i] = Math.round(dRgb[0] + (lRgb[0] - dRgb[0]) * q);
      out[i + 1] = Math.round(dRgb[1] + (lRgb[1] - dRgb[1]) * q);
      out[i + 2] = Math.round(dRgb[2] + (lRgb[2] - dRgb[2]) * q);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Floyd-Steinberg or Atkinson error-diffusion bilevel quantizer. */
export function applyErrorDiffusion(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyErrorDiffusion');
  const {
    kernel = 'atkinson',
    dark = [16, 18, 22],
    light = [244, 240, 232],
    blockSize = 1,
    threshold = 0.5,
    invert = false,
  } = opts;
  const dRgb = parseHexColor(dark, [16, 18, 22]);
  const lRgb = parseHexColor(light, [244, 240, 232]);
  const bs = Math.max(1, Math.round(blockSize));
  const gw = Math.ceil(w / bs);
  const gh = Math.ceil(h / bs);
  const buf = new Float32Array(gw * gh);
  for (let by = 0; by < gh; by++) {
    const sy = Math.min(h - 1, by * bs + (bs >> 1));
    for (let bx = 0; bx < gw; bx++) {
      const sx = Math.min(w - 1, bx * bs + (bs >> 1));
      const si = (sy * w + sx) * 4;
      buf[by * gw + bx] = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);
    }
  }
  const bits = new Uint8Array(gw * gh);
  const isAtkinson = kernel !== 'floyd-steinberg';
  for (let y = 0; y < gh; y++) {
    const row = y * gw;
    for (let x = 0; x < gw; x++) {
      const idx = row + x;
      const oldV = buf[idx];
      const q = oldV >= threshold ? 1 : 0;
      bits[idx] = invert ? 1 - q : q;
      const err = oldV - q;
      if (isAtkinson) {
        const e = err * 0.125;
        if (x + 1 < gw) buf[idx + 1] += e;
        if (x + 2 < gw) buf[idx + 2] += e;
        if (y + 1 < gh) {
          if (x > 0) buf[idx + gw - 1] += e;
          buf[idx + gw] += e;
          if (x + 1 < gw) buf[idx + gw + 1] += e;
        }
        if (y + 2 < gh) buf[idx + gw * 2] += e;
      } else {
        if (x + 1 < gw) buf[idx + 1] += err * (7 / 16);
        if (y + 1 < gh) {
          if (x > 0) buf[idx + gw - 1] += err * (3 / 16);
          buf[idx + gw] += err * (5 / 16);
          if (x + 1 < gw) buf[idx + gw + 1] += err * (1 / 16);
        }
      }
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const by = Math.floor(y / bs);
    for (let x = 0; x < w; x++) {
      const bx = Math.floor(x / bs);
      const q = bits[by * gw + bx];
      const c = q ? lRgb : dRgb;
      const i = (y * w + x) * 4;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** 45-degree rotated halftone dot screentone (strict zero-gray ink/paper + optional accent). */
export function applyHalftoneScreentone(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyHalftoneScreentone');
  const {
    cellSize = 6,
    angleDeg = 45,
    ink = [16, 16, 18],
    paper = [248, 244, 234],
    accent = null,
    accentMinSat = 0.45,
    contrast = 1.15,
  } = opts;
  const inkRgb = parseHexColor(ink, [16, 16, 18]);
  const papRgb = parseHexColor(paper, [248, 244, 234]);
  const accRgb = accent ? parseHexColor(accent, [215, 42, 34]) : null;
  const rad = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(rad), sa = Math.sin(rad);
  const cell = Math.max(2, cellSize);
  const invCell = 1 / cell;
  const out = new Uint8ClampedArray(rgba.length);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      if (accRgb) {
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = mx > 12 ? (mx - mn) / mx : 0;
        if (sat >= accentMinSat && r > g * 1.15 && r > b * 1.15) {
          out[i] = accRgb[0]; out[i + 1] = accRgb[1]; out[i + 2] = accRgb[2]; out[i + 3] = rgba[i + 3];
          continue;
        }
      }
      const lum = clamp((rgbLuma(r, g, b) - 0.5) * contrast + 0.5, 0, 1);
      const u = (x * ca - y * sa) * invCell;
      const v = (x * sa + y * ca) * invCell;
      const du = u - Math.floor(u) - 0.5;
      const dv = v - Math.floor(v) - 0.5;
      const dist = Math.hypot(du, dv);
      const radius = Math.sqrt(clamp(1 - lum, 0, 1)) * 0.68;
      const isInk = dist < radius;
      const c = isInk ? inkRgb : papRgb;
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Cold-pressed paper fiber grain, subtle warmth tint, and radial vignette. */
export function applyPaperGrainVignette(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyPaperGrainVignette');
  const {
    grain = 0.08,
    fiber = 0.05,
    vignette = 0.18,
    warmth = 0.04,
    seed = 0,
    frame = 0,
    lockToPaper = true,
  } = opts;
  const s = lockToPaper ? (seed | 0) : ((seed | 0) + Math.imul(frame | 0, 131));
  const cx = w * 0.5, cy = h * 0.5;
  const invCorner = 1 / Math.max(1, cx * cx + cy * cy);
  const gAmp = grain * 255;
  const fAmp = fiber * 255;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    const dy2 = (y + 0.5 - cy) * (y + 0.5 - cy);
    const fyBand = Math.floor(y * 0.25);
    for (let x = 0; x < w; x++, i += 4) {
      const dx = x + 0.5 - cx;
      const dim = 1 - vignette * ((dx * dx + dy2) * invCorner);
      const gVal = (hash2d(x, y, s) - 0.5) * gAmp;
      const fVal = (hash2d(x >> 2, fyBand, s + 911) - 0.5) * fAmp;
      const n = gVal + fVal;
      out[i] = Math.round(rgba[i] * dim * (1 + warmth) + n);
      out[i + 1] = Math.round(rgba[i + 1] * dim * (1 + warmth * 0.35) + n);
      out[i + 2] = Math.round(rgba[i + 2] * dim * (1 - warmth * 0.85) + n);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

const IRONBOW_STOPS = [
  [0.00, [8, 6, 28]],
  [0.20, [58, 12, 118]],
  [0.42, [154, 24, 124]],
  [0.64, [224, 84, 42]],
  [0.84, [252, 190, 38]],
  [1.00, [255, 252, 232]],
];

/** Sample monotonic ironbow radiometric thermal LUT at normalized temperature t in [0, 1]. */
export function sampleIronbowLut(t) {
  const u = clamp(t, 0, 1);
  for (let k = 0; k < IRONBOW_STOPS.length - 1; k++) {
    const [t0, c0] = IRONBOW_STOPS[k];
    const [t1, c1] = IRONBOW_STOPS[k + 1];
    if (u <= t1) {
      const f = (u - t0) / Math.max(1e-6, t1 - t0);
      return mixRgb(c0, c1, f);
    }
  }
  return [255, 252, 232];
}

/** Ironbow thermal LUT pass with optional isotherm green band and sensor noise. */
export function applyThermalIronbow(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyThermalIronbow');
  const {
    gain = 1,
    bias = 0,
    isotherm = null,
    isothermBand = 0.025,
    isothermColor = [36, 235, 92],
    noiseAmp = 0.02,
    frame = 0,
  } = opts;
  const isoRgb = parseHexColor(isothermColor, [36, 235, 92]);
  const out = new Uint8ClampedArray(rgba.length);
  const seed = Math.imul(frame | 0, 7919) + 13;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const jitter = noiseAmp > 0 ? (hash2d(x, y, seed) - 0.5) * noiseAmp : 0;
      const temp = clamp(rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]) * gain + bias + jitter, 0, 1);
      const c = (isotherm !== null && Math.abs(temp - isotherm) <= isothermBand)
        ? isoRgb
        : sampleIronbowLut(temp);
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Dual-energy X-ray atomic-number pseudo-color absorption LUT (organic orange / mixed green / metal blue). */
export function sampleDualEnergyXray(density, zNorm) {
  const d = clamp(density, 0, 1);
  const z = clamp(zNorm, 0, 1);
  if (d > 0.92) return [18, 22, 34];
  let base;
  if (z < 0.38) base = [240, 146, 48];
  else if (z < 0.68) base = [64, 192, 118];
  else base = [52, 128, 236];
  const atten = Math.exp(-d * 1.9);
  const bg = [242, 246, 252];
  return [
    Math.round(lerp(base[0] * (0.35 + 0.65 * atten), bg[0], atten * 0.82)),
    Math.round(lerp(base[1] * (0.35 + 0.65 * atten), bg[1], atten * 0.82)),
    Math.round(lerp(base[2] * (0.35 + 0.65 * atten), bg[2], atten * 0.82)),
  ];
}

/** Apply dual-energy security X-ray absorption LUT across frame (with optional sweepX wipe). */
export function applyDualEnergyXray(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyDualEnergyXray');
  const { sweepX = 1, contrast = 1.15 } = opts;
  const cutX = Math.round(clamp(sweepX, 0, 1) * w);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (x > cutX) {
        out[i] = rgba[i]; out[i + 1] = rgba[i + 1]; out[i + 2] = rgba[i + 2]; out[i + 3] = rgba[i + 3];
        continue;
      }
      const r = rgba[i] / 255, g = rgba[i + 1] / 255, b = rgba[i + 2] / 255;
      const density = clamp((1 - rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2])) * contrast, 0, 1);
      const zNorm = clamp(0.5 + (b - r) * 0.9 + (g - 0.5) * 0.25, 0, 1);
      const c = sampleDualEnergyXray(density, zNorm);
      out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** CRT phosphor bloom, tint, and horizontal scanline modulation. */
export function applyCrtPhosphor(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyCrtPhosphor');
  const {
    scanline = 0.28,
    bloom = 0.28,
    tint = [110, 255, 165],
    tintMix = 0.35,
  } = opts;
  const tRgb = parseHexColor(tint, [110, 255, 165]);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const scan = 1 - scanline * ((y & 1) === 0 ? 0 : 1);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = (row + x) * 4;
      const iL = (row + Math.max(0, x - 2)) * 4;
      const iR = (row + Math.min(w - 1, x + 2)) * 4;
      const lum = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
      const halo = (rgbLuma(rgba[iL], rgba[iL + 1], rgba[iL + 2])
        + rgbLuma(rgba[iR], rgba[iR + 1], rgba[iR + 2])) * 0.5 * bloom;
      for (let c = 0; c < 3; c++) {
        const base = lerp(rgba[i + c], lum * tRgb[c], tintMix);
        out[i + c] = Math.round((base + halo * tRgb[c]) * scan);
      }
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Sobel ink edge contour detector (either ink-on-paper or multiplied onto original). */
export function applySobelInkEdges(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applySobelInkEdges');
  const {
    threshold = 0.18,
    ink = [20, 22, 26],
    paper = null,
    strength = 0.85,
  } = opts;
  const inkRgb = parseHexColor(ink, [20, 22, 26]);
  const papRgb = paper ? parseHexColor(paper, [246, 242, 234]) : null;
  const lum = new Float32Array(w * h);
  for (let p = 0, i = 0; p < lum.length; p++, i += 4) {
    lum[p] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - 1) * w;
    const y1 = y * w;
    const y2 = Math.min(h - 1, y + 1) * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - 1);
      const x2 = Math.min(w - 1, x + 1);
      const gx = -lum[y0 + x0] + lum[y0 + x2] - 2 * lum[y1 + x0] + 2 * lum[y1 + x2] - lum[y2 + x0] + lum[y2 + x2];
      const gy = -lum[y0 + x0] - 2 * lum[y0 + x] - lum[y0 + x2] + lum[y2 + x0] + 2 * lum[y2 + x] + lum[y2 + x2];
      const mag = Math.hypot(gx, gy);
      const edge = clamp((mag - threshold) / Math.max(0.05, 1 - threshold), 0, 1) * strength;
      const i = (y1 + x) * 4;
      const baseR = papRgb ? papRgb[0] : rgba[i];
      const baseG = papRgb ? papRgb[1] : rgba[i + 1];
      const baseB = papRgb ? papRgb[2] : rgba[i + 2];
      out[i] = Math.round(lerp(baseR, inkRgb[0], edge));
      out[i + 1] = Math.round(lerp(baseG, inkRgb[1], edge));
      out[i + 2] = Math.round(lerp(baseB, inkRgb[2], edge));
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** RGB print-plate registration offset / chromatic misprint pass. */
export function applyRgbMisprint(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyRgbMisprint');
  const { rx = 2, ry = 0, bx = -2, by = 1, strength = 1 } = opts;
  const rxi = Math.round(rx), ryi = Math.round(ry);
  const bxi = Math.round(bx), byi = Math.round(by);
  const u = clamp(strength, 0, 1);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const ryC = clamp(y + ryi, 0, h - 1) * w;
    const byC = clamp(y + byi, 0, h - 1) * w;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = (row + x) * 4;
      const ir = (ryC + clamp(x + rxi, 0, w - 1)) * 4;
      const ib = (byC + clamp(x + bxi, 0, w - 1)) * 4;
      out[i] = Math.round(lerp(rgba[i], rgba[ir], u));
      out[i + 1] = rgba[i + 1];
      out[i + 2] = Math.round(lerp(rgba[i + 2], rgba[ib + 2], u));
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Quantize pixels to a discrete craft color palette with optional construction hairline grid. */
export function applyPosterizePalette(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyPosterizePalette');
  const {
    palette = ['#f4f0e4', '#16181f', '#cf2d24', '#1f53a4', '#e8b622'],
    strength = 1,
    gridStep = 0,
    gridColor = [22, 24, 30],
    gridAlpha = 0.2,
  } = opts;
  const pal = palette.map((c) => parseHexColor(c));
  const gRgb = parseHexColor(gridColor, [22, 24, 30]);
  const u = clamp(strength, 0, 1);
  const step = Math.max(0, Math.round(gridStep));
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    const onH = step > 0 && (y % step === 0);
    for (let x = 0; x < w; x++, i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      let best = pal[0];
      let bestD = Infinity;
      for (let k = 0; k < pal.length; k++) {
        const p = pal[k];
        const dr = r - p[0], dg = g - p[1], db = b - p[2];
        const d = dr * dr + dg * dg + db * db;
        if (d < bestD) { bestD = d; best = p; }
      }
      let rr = lerp(r, best[0], u);
      let gg = lerp(g, best[1], u);
      let bb = lerp(b, best[2], u);
      if (onH || (step > 0 && x % step === 0)) {
        rr = lerp(rr, gRgb[0], gridAlpha);
        gg = lerp(gg, gRgb[1], gridAlpha);
        bb = lerp(bb, gRgb[2], gridAlpha);
      }
      out[i] = Math.round(rr); out[i + 1] = Math.round(gg); out[i + 2] = Math.round(bb);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/** Polar radar sweep beam illumination with exponential phosphor decay and range rings. */
export function applyRadarPolarSweep(rgba, size, opts = {}) {
  const [w, h] = checkRgba(rgba, size, 'applyRadarPolarSweep');
  const {
    angleRad = 0,
    decayRad = 2.4,
    beamColor = [120, 245, 220],
    trailBoost = 1.35,
    ringCount = 4,
    cx = 0.5,
    cy = 0.5,
  } = opts;
  const bRgb = parseHexColor(beamColor, [120, 245, 220]);
  const ox = w * cx, oy = h * cy;
  const maxR = Math.min(w, h) * 0.46;
  const twoPi = Math.PI * 2;
  const normAngle = ((angleRad % twoPi) + twoPi) % twoPi;
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, i = 0; y < h; y++) {
    const dy = y - oy;
    for (let x = 0; x < w; x++, i += 4) {
      const dx = x - ox;
      const r = Math.hypot(dx, dy);
      const a = ((Math.atan2(dy, dx) % twoPi) + twoPi) % twoPi;
      const delta = ((normAngle - a) % twoPi + twoPi) % twoPi;
      const inDisc = r <= maxR;
      const decay = inDisc ? Math.exp(-delta * (2.6 / Math.max(0.2, decayRad))) : 0.08;
      const beamEdge = inDisc && delta < 0.06 ? (1 - delta / 0.06) * 0.65 : 0;
      const ringPhase = (r / Math.max(1, maxR)) * ringCount;
      const ringDist = Math.abs(ringPhase - Math.round(ringPhase));
      const ringHit = inDisc && ringDist < 0.018 ? 0.25 : 0;
      const lum = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
      const energy = clamp((0.12 + lum * trailBoost) * decay + beamEdge + ringHit, 0, 1);
      out[i] = Math.round(clamp(rgba[i] * decay * 0.35 + bRgb[0] * energy, 0, 255));
      out[i + 1] = Math.round(clamp(rgba[i + 1] * decay * 0.35 + bRgb[1] * energy, 0, 255));
      out[i + 2] = Math.round(clamp(rgba[i + 2] * decay * 0.35 + bRgb[2] * energy, 0, 255));
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}
