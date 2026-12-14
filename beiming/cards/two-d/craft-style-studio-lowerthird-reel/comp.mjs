// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 news-package 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/news-package/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/studio-lowerthird-reel comp. Flat broadcast graphics over ink: the brand plate (sting, then corner bug),
// a rundown, a split-flap deadline board over a code-drawn harbour plate, and a line chart that crosses a dashed
// safe line, finished by a stamp. Each picture is drawn inside its own wipe clip together with its package
// (category tab, paper strap with an ink end block, source line, corner tag), then the band is laid on top.
// Only the harbour plate is graded (duotone, side shade, vignette, grain on twos); graphics never are.
// object.process() is that same plate grade as a pixel filter for any RGBA frame.
// Chinese comes only from the repo font subsets (sans for type, brush for the mark), big figures from Barlow;
// every Latin line is drawn by the chamfered block caps below, which throw on a missing glyph.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOARD,
  BRAND,
  CARD_ID,
  CHART,
  RUNDOWN,
  clockAtStep,
  evaluate,
  fleetHome,
  minutesToClose,
  PARAMS_SPEC,
} from './evaluate.mjs';

/** Design space; renderCanvas scales it to the host size. */
export const STAGE = Object.freeze([1280, 720]);

const INK = '#10151B';
const INK2 = '#18202A';
const INK3 = '#232C37';
const PAPER = '#F3EFE4';
const OLIVE = '#67541F';
const GREY = '#9AA1AA';
const GREY2 = '#6B737D';
/** Reserved alert red: only the LIVE chip may use it. */
export const ALERT = '#EE4F2C';
const TONE_LO = [12, 16, 21];
const TONE_HI = [234, 228, 211];

/** The only families this card may name; the selftest checks every drawn glyph against fonts/. */
export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', figures: 'Barlow' });

/** Lower third and package geometry in design pixels. */
export const STRAP_BOX = Object.freeze({ x: 64, tabY: 571, tabH: 32, y: 603, w: 833, h: 69, endW: 80, bar: 9 });
export const SOURCE_BOX = Object.freeze({ x: 1224, enY: 633, zhY: 652 });
export const CORNER_BOX = Object.freeze({ x: 64, y: 37, w: 222, h: 43 });
/** Everything a picture says must sit above this line so the strap never covers it. */
export const CONTENT_BOTTOM = 560;

const BAND = Object.freeze({ body: 58, hair: 3, edge: 10 });
const PLATE_W = 347;
const PLATE_H = 120;
export const PLATE_RES = Object.freeze([640, 360]);

const r1 = (v) => Math.round(v * 10) / 10;
const rgba = ([r, g, b], a) => `rgba(${r},${g},${b},${clamp(a, 0, 1).toFixed(3)})`;
const hex = ([r, g, b]) => `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;

// ---------------------------------------------------------------------------------------------------------------
// Block caps: condensed chamfered capitals stroked as polylines on a 6-unit cap grid (y down, baseline at 6).
// "x,y x,y|..." are open polylines, a trailing " z" closes one, "d x,y" is a square dot.

const CAP_SRC = {
  A: [3, '0,6 0,1 1,0 2,0 3,1 3,6|0,3.5 3,3.5'],
  B: [3, '0,6 0,0 2.3,0 3,0.7 3,2.2 2.3,2.9 0,2.9|2.3,2.9 3,3.6 3,5.3 2.3,6 0,6'],
  C: [3, '3,1.3 3,0.7 2.3,0 0.7,0 0,0.7 0,5.3 0.7,6 2.3,6 3,5.3 3,4.7'],
  D: [3, '0,0 2.1,0 3,0.9 3,5.1 2.1,6 0,6 z'],
  E: [3, '3,0 0,0 0,6 3,6|0,2.9 2.4,2.9'],
  F: [3, '3,0 0,0 0,6|0,2.9 2.4,2.9'],
  G: [3, '3,1.3 3,0.7 2.3,0 0.7,0 0,0.7 0,5.3 0.7,6 2.3,6 3,5.3 3,3.2 1.6,3.2'],
  H: [3, '0,0 0,6|3,0 3,6|0,2.9 3,2.9'],
  I: [0, '0,0 0,6'],
  J: [3, '3,0 3,5.3 2.3,6 0.7,6 0,5.3 0,4.5'],
  K: [3, '0,0 0,6|3,0 0.3,3.3|1.2,2.4 3,6'],
  L: [3, '0,0 0,6 3,6'],
  M: [4, '0,6 0,0 2,3.4 4,0 4,6'],
  N: [3, '0,6 0,0 3,6 3,0'],
  O: [3, '0.7,0 2.3,0 3,0.7 3,5.3 2.3,6 0.7,6 0,5.3 0,0.7 z'],
  P: [3, '0,6 0,0 2.3,0 3,0.7 3,2.5 2.3,3.2 0,3.2'],
  Q: [3, '0.7,0 2.3,0 3,0.7 3,5.3 2.3,6 0.7,6 0,5.3 0,0.7 z|1.8,4.6 3.2,6.2'],
  R: [3, '0,6 0,0 2.3,0 3,0.7 3,2.5 2.3,3.2 0,3.2|1.5,3.2 3,6'],
  S: [3, '3,1.1 3,0.7 2.3,0 0.7,0 0,0.7 0,2.3 0.6,2.9 2.4,2.9 3,3.5 3,5.3 2.3,6 0.7,6 0,5.3 0,4.9'],
  T: [3.2, '0,0 3.2,0|1.6,0 1.6,6'],
  U: [3, '0,0 0,5.3 0.7,6 2.3,6 3,5.3 3,0'],
  V: [3.2, '0,0 1.6,6 3.2,0'],
  W: [4.6, '0,0 1,6 2.3,1.4 3.6,6 4.6,0'],
  X: [3, '0,0 3,6|3,0 0,6'],
  Y: [3.2, '0,0 1.6,3.1 3.2,0|1.6,3.1 1.6,6'],
  Z: [3, '0,0 3,0 3,0.4 0,5.6 0,6 3,6'],
  0: [3, '0.7,0 2.3,0 3,0.7 3,5.3 2.3,6 0.7,6 0,5.3 0,0.7 z'],
  1: [1.4, '0,1.2 1.4,0 1.4,6'],
  2: [3, '0,1.1 0,0.7 0.7,0 2.3,0 3,0.7 3,2.4 0,5.4 0,6 3,6'],
  3: [3, '0,0.9 0.7,0 2.3,0 3,0.7 3,2.2 2.3,2.9 1,2.9|2.3,2.9 3,3.6 3,5.3 2.3,6 0.7,6 0,5.1'],
  4: [3.2, '2.4,6 2.4,0 0,4.1 0,4.3 3.2,4.3'],
  5: [3, '3,0 0.2,0 0,2.9 2.3,2.7 3,3.4 3,5.3 2.3,6 0.7,6 0,5.1'],
  6: [3, '3,0.9 2.3,0 0.7,0 0,0.7 0,5.3 0.7,6 2.3,6 3,5.3 3,3.6 2.3,2.9 0,2.9'],
  7: [3, '0,0 3,0 3,0.8 1.1,6'],
  8: [3, '0.7,2.9 0,2.2 0,0.7 0.7,0 2.3,0 3,0.7 3,2.2 2.3,2.9 0.7,2.9 0,3.6 0,5.3 0.7,6 2.3,6 3,5.3 3,3.6 2.3,2.9'],
  9: [3, '3,3.1 0.7,3.1 0,2.4 0,0.7 0.7,0 2.3,0 3,0.7 3,5.3 2.3,6 0.7,6 0,5.1'],
  '·': [0, 'd 0,3'],
  '.': [0, 'd 0,6'],
  ':': [0, 'd 0,1.7|d 0,5.3'],
  ',': [0.6, '0.6,5.4 0,7'],
  '/': [2.4, '2.4,0 0,6'],
  '-': [2, '0,3.1 2,3.1'],
  '−': [2.6, '0,3.1 2.6,3.1'],
  '+': [2.6, '0,3.1 2.6,3.1|1.3,1.8 1.3,4.4'],
  '%': [3.8, '0,6 3.8,0|0,0 1.1,0 1.1,1.8 0,1.8 z|2.7,4.2 3.8,4.2 3.8,6 2.7,6 z'],
  "'": [0, '0,0 0,1.6'],
};

function parseCaps(src) {
  const out = {};
  for (const [ch, [w, spec]] of Object.entries(src)) {
    const lines = [];
    const dots = [];
    for (const part of spec.split('|')) {
      const toks = part.trim().split(/\s+/);
      if (toks[0] === 'd') {
        dots.push(toks[1].split(',').map(Number));
        continue;
      }
      const closed = toks.at(-1) === 'z';
      const pts = (closed ? toks.slice(0, -1) : toks).map((p) => p.split(',').map(Number));
      lines.push({ pts, closed });
    }
    out[ch] = Object.freeze({ w, lines, dots });
  }
  return Object.freeze(out);
}

export const BLOCK_CAPS = parseCaps(CAP_SRC);

/** Stroke weight in grid units, tracking, and an optional fixed pitch (the mono dateline voice). */
export const CAP_WEIGHTS = Object.freeze({
  heavy: Object.freeze({ sw: 1.25, track: 0.7, pitch: 0 }),
  bold: Object.freeze({ sw: 0.95, track: 0.8, pitch: 0 }),
  mono: Object.freeze({ sw: 0.55, track: 0, pitch: 4.7 }),
});
const SPACE_UNITS = 2.2;

function capOf(ch, text) {
  const g = BLOCK_CAPS[ch];
  if (!g) throw new Error(`${CARD_ID}: block caps have no glyph for "${ch}" in "${text}"`);
  return g;
}

function capAdvance(ch, text, W) {
  if (ch === ' ') return W.pitch || SPACE_UNITS + W.track;
  const g = capOf(ch, text);
  return W.pitch || g.w + W.sw + W.track;
}

/** Width in px of a block-caps line at the given cap height (throws on a missing glyph). */
export function capsWidth(text, capPx, weight = 'bold', extraTrack = 0) {
  const W = CAP_WEIGHTS[weight];
  const u = capPx / (6 + W.sw);
  const chars = [...text];
  let units = 0;
  for (const ch of chars) units += capAdvance(ch, text, W);
  const tail = W.pitch ? 0 : W.track;
  return Math.max(0, (units - tail) * u + extraTrack * Math.max(0, chars.length - 1));
}

/** Draw block caps with the baseline (bottom of the strokes) at y. Returns the drawn width. */
function caps(ctx, text, x, y, capPx, color, { weight = 'bold', align = 'left', track = 0 } = {}) {
  const W = CAP_WEIGHTS[weight];
  const u = capPx / (6 + W.sw);
  const width = capsWidth(text, capPx, weight, track);
  let pen = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  const half = (W.sw * u) / 2;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = W.sw * u;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 2.2;
  for (const ch of text) {
    const adv = capAdvance(ch, text, W) * u + track;
    if (ch !== ' ') {
      const g = capOf(ch, text);
      const ox = pen + half + (W.pitch ? ((W.pitch - g.w - W.sw) * u) / 2 : 0);
      const gy = (yy) => y - half - (6 - yy) * u;
      for (const ln of g.lines) {
        ctx.beginPath();
        ln.pts.forEach(([px, py], i) => (i ? ctx.lineTo(ox + px * u, gy(py)) : ctx.moveTo(ox + px * u, gy(py))));
        if (ln.closed) ctx.closePath();
        ctx.stroke();
      }
      for (const [dx, dy] of g.dots) ctx.fillRect(ox + dx * u - half, gy(dy) - half, half * 2, half * 2);
    }
    pen += adv;
  }
  ctx.restore();
  return width;
}

// ---------------------------------------------------------------------------------------------------------------
// Font-subset type.

function zh(ctx, text, x, y, px, weight, color, align = 'left') {
  ctx.font = `${weight} ${r1(px)}px "${FONT_FAMILIES.sans}"`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  return ctx.measureText(text).width;
}

function zhWidth(ctx, text, px, weight) {
  ctx.font = `${weight} ${r1(px)}px "${FONT_FAMILIES.sans}"`;
  return ctx.measureText(text).width;
}

/** Barlow figures squeezed and stroked to read as a condensed heavy cut. Returns the drawn width. */
function fig(ctx, text, x, y, px, color, { align = 'left', squeeze = 0.86, heavy = 0.055 } = {}) {
  ctx.save();
  ctx.font = `500 ${r1(px)}px "${FONT_FAMILIES.figures}"`;
  const w = ctx.measureText(text).width * squeeze + px * heavy;
  const x0 = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  ctx.translate(x0 + (px * heavy) / 2, y);
  ctx.scale(squeeze, 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(text, 0, 0);
  if (heavy > 0) {
    ctx.strokeStyle = color;
    ctx.lineWidth = px * heavy;
    ctx.lineJoin = 'round';
    ctx.strokeText(text, 0, 0);
  }
  ctx.restore();
  return w;
}

function figWidth(ctx, text, px, { squeeze = 0.86, heavy = 0.055 } = {}) {
  ctx.font = `500 ${r1(px)}px "${FONT_FAMILIES.figures}"`;
  return ctx.measureText(text).width * squeeze + px * heavy;
}

function brush(ctx, text, x, y, px, color, align = 'center') {
  ctx.font = `400 ${r1(px)}px "${FONT_FAMILIES.brush}"`;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

/** Reveal a line by pushing it up out of a mask (never drawn at progress 0). */
function maskPush(ctx, k, x, top, w, h, draw) {
  if (k <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, top, w, h);
  ctx.clip();
  ctx.translate(0, (1 - k) * (h + 6));
  draw();
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// Palette.

function paletteOf(p) {
  const acc = parseHexColor(p.accentColor);
  const brass = parseHexColor(p.brassColor);
  return {
    accent: p.accentColor,
    accentRgb: acc,
    accentLight: hex(mixRgb(acc, [255, 255, 255], 0.28)),
    accentDark: hex(mixRgb(acc, [0, 0, 0], 0.16)),
    brass: p.brassColor,
    brassRgb: brass,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Plate grade, shared by the harbour plate and process().

/**
 * Auto levels on luma, gentle gamma and S-curve, a shade on the side where type sits, vignette, overlay grain,
 * then a duotone from near-black ink to warm paper. In place on RGBA bytes.
 */
export function gradePlate(data, w, h, { grain = 0.07, vignette = 0.5, side = 'left', shade = 0.55, seed = 0 } = {}) {
  const n = w * h;
  const lum = new Float32Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const y = 0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2];
    lum[i] = y;
    hist[Math.min(255, y | 0)]++;
  }
  const pick = (q) => {
    const target = q * n;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const lo = pick(0.004);
  const hi = Math.max(lo + 1, pick(0.995));
  const outLo = 10 / 255;
  const outSpan = 218 / 255;
  for (let y = 0, i = 0; y < h; y++) {
    const vy = h > 1 ? y / (h - 1) : 0.5;
    for (let x = 0; x < w; x++, i++) {
      const vx = w > 1 ? x / (w - 1) : 0.5;
      let v = clamp((lum[i] - lo) / (hi - lo), 0, 1);
      v **= 1 / 1.08;
      v += (v * v * (3 - 2 * v) - v) * 0.3;
      const away = side === 'left' ? vx : 1 - vx;
      v *= 1 - shade * (1 - smoothstep(0, 0.6, away));
      const dx = (vx - 0.5) * 2;
      const dy = (vy - 0.5) * 2;
      v *= 1 - vignette * smoothstep(0.5, 1.45, Math.sqrt(dx * dx + dy * dy));
      if (grain > 0) {
        const g = hash2d(x, y, seed);
        const o = v < 0.5 ? 2 * v * g : 1 - 2 * (1 - v) * (1 - g);
        v += (o - v) * grain * 2;
      }
      const tone = outLo + clamp(v, 0, 1) * outSpan;
      const j = i * 4;
      data[j] = TONE_LO[0] + (TONE_HI[0] - TONE_LO[0]) * tone;
      data[j + 1] = TONE_LO[1] + (TONE_HI[1] - TONE_LO[1]) * tone;
      data[j + 2] = TONE_LO[2] + (TONE_HI[2] - TONE_LO[2]) * tone;
    }
  }
  return data;
}

/** The harbour at dusk, painted as light only (the grade turns it into the duotone). */
function paintHarbour(img, time) {
  const { data, width: w, height: h } = img;
  const hv = 0.56;
  const lampU = 0.12;
  const lampV = 0.282;
  const beam = -Math.PI * 0.5 + Math.sin(time * 0.8) * 1.15;
  const boats = [
    [0.205, 0.034],
    [0.262, 0.046],
    [0.334, 0.04],
    [0.405, 0.052],
  ].map(([c, bw], i) => ({ c, bw, bob: Math.sin(time * 1.7 + i * 1.9) * 0.0035 }));
  for (let y = 0, j = 0; y < h; y++) {
    const v = y / (h - 1);
    for (let x = 0; x < w; x++, j += 4) {
      const u = x / (w - 1);
      let L;
      if (v < hv) {
        const lift = Math.pow(v / hv, 1.7);
        L = 0.15 + 0.5 * lift;
        const du = u - 0.3;
        const dv = v - 0.5;
        L += 0.55 * Math.exp(-(du * du * 14 + dv * dv * 60));
        L += 0.09 * (valueNoise2d(u * 5 + time * 0.03, v * 26, 17) - 0.5) * (0.4 + lift);
        const lu = (u - lampU) * 1.78;
        const lv = v - lampV;
        const dist = Math.sqrt(lu * lu + lv * lv);
        let da = Math.atan2(lv, lu) - beam;
        da = Math.atan2(Math.sin(da), Math.cos(da));
        L += 0.32 * Math.exp(-((da / 0.075) ** 2)) * Math.exp(-dist * 2.2);
        L += 0.7 * Math.exp(-(dist * dist) / 0.0005);
      } else {
        const d = v - hv;
        L = 0.14 - d * 0.12;
        const spread = 0.025 + d * 0.55;
        const column = Math.exp(-(((u - 0.3) / spread) ** 2));
        const ripple = Math.sin(Math.sqrt(d) * 170 - time * 2.2 + valueNoise2d(u * 40, v * 90, 5) * 5);
        L += column * (0.32 + 0.3 * ripple) * (1 - d * 1.2);
        L += 0.025 * Math.sin(d * 900 + u * 12 - time * 1.5);
      }
      // silhouettes: breakwater, lighthouse, moored boats
      const wallTop = hv - 0.018 + 0.012 * (u / 0.47);
      if (u < 0.47 && v >= wallTop && v <= hv + 0.03) L = 0.05;
      if (v >= 0.3 && v < wallTop) {
        const half = 0.011 + (v - 0.3) * 0.02;
        if (Math.abs(u - lampU) < half) L = 0.06;
      }
      if (v >= 0.25 && v < 0.266 && Math.abs(u - lampU) < 0.012 - (0.266 - v) * 0.5) L = 0.07;
      if (v >= 0.266 && v < 0.3 && Math.abs(u - lampU) < 0.009) L = 1;
      for (const b of boats) {
        const top = hv + 0.03 + b.bob;
        if (v >= top && v <= top + 0.022) {
          const taper = 1 - 0.45 * ((v - top) / 0.022);
          if (Math.abs(u - b.c) < (b.bw / 2) * taper) L = 0.04;
        }
        if (v >= top - 0.012 && v < top && Math.abs(u - b.c + b.bw * 0.12) < b.bw * 0.18) L = 0.05;
        if (v >= top - 0.11 && v < top && Math.abs(u - b.c) < 0.0017) L = 0.05;
      }
      const c = clamp(L, 0, 1) * 255;
      data[j] = c;
      data[j + 1] = c;
      data[j + 2] = c;
      data[j + 3] = 255;
    }
  }
}

function makeScratch(ctx2d, w, h) {
  const doc = ctx2d?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Package parts.

function dotLattice(ctx, t) {
  ctx.fillStyle = 'rgba(243,239,228,0.045)';
  const off = (t * 8) % 32;
  for (let x = 16 - off; x < 1280; x += 32) for (let y = 16; y < 720; y += 32) ctx.fillRect(x, y, 1.4, 1.4);
}

function studioBack(ctx, t, pal) {
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, 1280, 720);
  const glow = ctx.createRadialGradient(880, 250, 20, 880, 250, 820);
  glow.addColorStop(0, rgba(pal.accentRgb, 0.09));
  glow.addColorStop(1, rgba(pal.accentRgb, 0));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 1280, 720);
  for (let i = 0; i < 6; i++) {
    const x = (((i * 0.211 + t * 0.006 * (1 + i * 0.2)) % 1.3) * 1700) - 300;
    const w = 26 + hash1d(i, 7) * 80;
    ctx.fillStyle = rgba(pal.accentRgb, 0.018 + hash1d(i, 11) * 0.03);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x + w, 0);
    ctx.lineTo(x + w - 330, 720);
    ctx.lineTo(x - 330, 720);
    ctx.closePath();
    ctx.fill();
  }
  dotLattice(ctx, t);
}

function plateQuad(ctx, w, h, k) {
  ctx.beginPath();
  ctx.moveTo(-w / 2 + k, -h / 2);
  ctx.lineTo(w / 2 + k, -h / 2);
  ctx.lineTo(w / 2 - k, h / 2);
  ctx.lineTo(-w / 2 - k, h / 2);
  ctx.closePath();
}

function slantBand(ctx, x0, w, h, k, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x0 + 2 * k, -h / 2);
  ctx.lineTo(x0 + 2 * k + w, -h / 2);
  ctx.lineTo(x0 + w, h / 2);
  ctx.lineTo(x0, h / 2);
  ctx.closePath();
  ctx.fill();
}

/** The brand plate: the same object is the sting, the corner bug and the strap's end mark. */
function drawBrandPlate(ctx, P, pal) {
  const w = PLATE_W * P.scale;
  const h = PLATE_H * P.scale;
  const k = h * 0.28;
  ctx.save();
  ctx.globalAlpha = P.alpha;
  ctx.translate(P.x * 1280, P.y * 720);
  ctx.rotate(P.rot);
  ctx.save();
  ctx.translate(4 * P.scale + 1, 5 * P.scale + 1);
  plateQuad(ctx, w, h, k);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fill();
  ctx.restore();
  plateQuad(ctx, w, h, k);
  const g = ctx.createLinearGradient(0, -h / 2, 0, h / 2);
  g.addColorStop(0, pal.accentLight);
  g.addColorStop(1, pal.accentDark);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  plateQuad(ctx, w, h, k);
  ctx.clip();
  const lead = -w / 2 - k + w * 0.035;
  slantBand(ctx, lead, w * 0.075, h, k, INK);
  slantBand(ctx, lead + w * 0.075, w * 0.024, h, k, pal.brass);
  const px = h * 0.7;
  const marks = [...BRAND.mark];
  const step = px * 0.96;
  const x0 = w * 0.08 - (step * (marks.length - 1)) / 2;
  marks.forEach((m, i) => {
    const d = P.drops[i] ?? 1;
    if (d <= 0) return;
    ctx.save();
    ctx.globalAlpha = P.alpha * clamp(d * 3, 0, 1);
    brush(ctx, m, x0 + i * step, h * 0.27 - (1 - d) * h * 1.1, px, INK);
    ctx.restore();
  });
  if (P.glint >= 0) {
    const gx = lerp(-w, w, P.glint);
    const gg = ctx.createLinearGradient(gx - w * 0.16, 0, gx + w * 0.16, 0);
    gg.addColorStop(0, 'rgba(255,255,255,0)');
    gg.addColorStop(0.5, 'rgba(255,255,255,0.55)');
    gg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gg;
    ctx.fillRect(-w, -h, w * 2, h * 2);
  }
  ctx.restore();
  ctx.restore();
}

function capsRunWidth(parts, capPx, weight) {
  return parts.reduce((s, [txt]) => s + capsWidth(txt, capPx, weight), 0);
}

function capsRun(ctx, parts, x, y, capPx, weight, pal, align = 'left') {
  const total = capsRunWidth(parts, capPx, weight);
  let pen = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  for (const [txt, role] of parts) {
    caps(ctx, txt, pen, y, capPx, role === 'accent' ? pal.accent : PAPER, { weight });
    pen += capsWidth(txt, capPx, weight);
  }
  return total;
}

function drawBugWords(ctx, P, pal) {
  if (!P.docked || P.bugWords <= 0) return;
  ctx.save();
  ctx.globalAlpha = P.bugWords;
  const right = P.x * 1280 - 74;
  const y = P.y * 720 + 7;
  const wm = capsRun(ctx, BRAND.bugWords, right, y, 14, 'heavy', pal, 'right');
  const chipW = capsWidth(BRAND.live, 9, 'heavy') + 24;
  const cx = right - wm - 12 - chipW;
  ctx.fillStyle = ALERT;
  ctx.fillRect(cx, y - 17, chipW, 20);
  ctx.fillStyle = PAPER;
  ctx.beginPath();
  ctx.arc(cx + 8, y - 7, 2.6, 0, Math.PI * 2);
  ctx.fill();
  caps(ctx, BRAND.live, cx + 14, y - 2.5, 9, PAPER, { weight: 'heavy' });
  ctx.restore();
}

function drawTab(ctx, tab, flash, pal) {
  const B = STRAP_BOX;
  const zw = zhWidth(ctx, tab[0], 20, 900);
  const cw = capsWidth(tab[1], 13, 'heavy');
  const w = 14 + zw + 9 + cw + 14;
  ctx.fillStyle = pal.accent;
  ctx.fillRect(B.x, B.tabY, w, B.tabH);
  if (flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${(flash * 0.9).toFixed(3)})`;
    ctx.fillRect(B.x, B.tabY, w, B.tabH);
  }
  zh(ctx, tab[0], B.x + 14, B.tabY + 23, 20, 900, INK);
  caps(ctx, tab[1], B.x + 14 + zw + 9, B.tabY + 22.5, 13, INK, { weight: 'heavy' });
}

function strapWords(ctx, copy, dy) {
  const B = STRAP_BOX;
  zh(ctx, copy.zh, B.x + B.bar + 21, B.y + 40 + dy, 33, 900, INK);
  caps(ctx, copy.en, B.x + B.bar + 22, B.y + 60 + dy, 12.5, OLIVE, { weight: 'bold', track: 1 });
}

function drawStrap(ctx, S, pal) {
  const B = STRAP_BOX;
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(B.x + 6, B.y + 6, B.w + B.endW, B.h);
  ctx.fillStyle = PAPER;
  ctx.fillRect(B.x, B.y, B.w, B.h);
  ctx.fillStyle = pal.accent;
  ctx.fillRect(B.x, B.y, B.bar, B.h);
  ctx.fillStyle = INK;
  ctx.fillRect(B.x + B.w, B.y, B.endW, B.h);
  ctx.fillStyle = pal.accent;
  ctx.fillRect(B.x + B.w, B.y, B.endW, 4);
  brush(ctx, BRAND.mark, B.x + B.w + B.endW / 2, B.y + 49, 30, pal.accent);
  ctx.save();
  ctx.beginPath();
  ctx.rect(B.x + B.bar, B.y, B.w - B.bar, B.h);
  ctx.clip();
  if (S.prev) {
    strapWords(ctx, S.prev, -S.flip * B.h);
    strapWords(ctx, S.copy, (1 - S.flip) * B.h);
  } else {
    strapWords(ctx, S.copy, 0);
  }
  ctx.restore();
  drawTab(ctx, S.copy.tab, S.tabFlash, pal);
}

function drawSource(ctx, src, pal) {
  const B = SOURCE_BOX;
  ctx.save();
  ctx.globalAlpha = 0.78;
  caps(ctx, src.en, B.x, B.enY, 9.5, pal.brass, { weight: 'mono', align: 'right' });
  zh(ctx, src.zh, B.x, B.zhY, 11, 700, PAPER, 'right');
  ctx.restore();
}

function drawCorner(ctx, k, pal) {
  if (k <= 0) return;
  const B = CORNER_BOX;
  ctx.save();
  ctx.translate(0, B.y + B.h / 2);
  ctx.scale(1, Math.max(0.02, easeOutCubic(k)));
  ctx.translate(0, -(B.y + B.h / 2));
  ctx.fillStyle = 'rgba(16,21,27,0.82)';
  ctx.fillRect(B.x, B.y, B.w, B.h);
  ctx.fillStyle = pal.brass;
  ctx.fillRect(B.x, B.y, 5, B.h);
  caps(ctx, BOARD.corner[0], B.x + 17, B.y + 18, 10, pal.brass, { weight: 'mono' });
  caps(ctx, BOARD.corner[1], B.x + 17, B.y + 35, 10, PAPER, { weight: 'bold', track: 0.6 });
  ctx.restore();
}

function drawPackage(ctx, pkg, pal) {
  if (pkg.corner > 0) drawCorner(ctx, pkg.corner, pal);
  if (pkg.source) drawSource(ctx, pkg.source, pal);
  if (pkg.strap) drawStrap(ctx, pkg.strap, pal);
}

function drawBand(ctx, xFrac, pal) {
  const x = xFrac * 1280;
  ctx.fillStyle = pal.accent;
  ctx.fillRect(x - BAND.body, -2, BAND.body, 724);
  ctx.fillStyle = INK;
  ctx.fillRect(x, -2, BAND.hair, 724);
  ctx.fillStyle = pal.brass;
  ctx.fillRect(x + BAND.hair, -2, BAND.edge, 724);
}

/** A stamp lands from 1.9x in its cue with an expanding ellipse; accent fill, ink double frame. */
function drawStamp(ctx, cx, cy, k, ringK, zhText, enText, pal) {
  if (k <= 0) return;
  const zw = zhWidth(ctx, zhText, 30, 900);
  const ew = capsWidth(enText, 21, 'heavy');
  const w = zw + 14 + ew + 44;
  const h = 64;
  if (ringK > 0 && ringK < 1) {
    ctx.save();
    ctx.strokeStyle = rgba(pal.accentRgb, 1 - ringK);
    ctx.lineWidth = 5 * (1 - ringK) + 1;
    ctx.beginPath();
    ctx.ellipse(cx, cy, w * 0.55 + ringK * 170, h * 0.6 + ringK * 70, -0.14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
  const s = 1 + 0.9 * (1 - easeOutCubic(k));
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.14);
  ctx.scale(s, s);
  ctx.globalAlpha = clamp(k * 3, 0, 1);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(-w / 2 + 5, -h / 2 + 6, w, h);
  ctx.fillStyle = pal.accent;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.strokeRect(-w / 2 + 6, -h / 2 + 6, w - 12, h - 12);
  ctx.lineWidth = 1;
  ctx.strokeRect(-w / 2 + 10.5, -h / 2 + 10.5, w - 21, h - 21);
  const x0 = -(zw + 14 + ew) / 2;
  zh(ctx, zhText, x0, 11, 30, 900, INK);
  caps(ctx, enText, x0 + zw + 14, 10.5, 21, INK, { weight: 'heavy' });
  ctx.restore();
}

/** One split-flap tile. The upper half shows the incoming glyph as soon as the flap lifts; the flap falls over it. */
function flapTile(ctx, x, y, w, h, from, to, k, paintGlyph) {
  const hinge = y + h / 2;
  const half = (ch, upper, squash = 1, shade = 0) => {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, upper ? y : hinge, w, h / 2);
    ctx.clip();
    ctx.translate(0, hinge);
    ctx.scale(1, squash);
    ctx.translate(0, -hinge);
    ctx.fillStyle = upper ? '#2A323D' : '#242B35';
    ctx.fillRect(x, y, w, h);
    if (ch !== null && ch !== undefined) paintGlyph(ch, x + w / 2, y + h * 0.79);
    if (shade > 0) {
      ctx.fillStyle = `rgba(0,0,0,${shade.toFixed(3)})`;
      ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
  };
  if (k >= 1) {
    half(to, true);
    half(to, false);
  } else if (k <= 0) {
    half(from, true);
    half(from, false);
  } else {
    half(to, true);
    half(from, false);
    if (k < 0.5) half(from, true, 1 - k * 2, k * 0.9);
    else half(to, false, (k - 0.5) * 2, (1 - k) * 0.9);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(x, hinge - 1.5, w, 3);
}

// ---------------------------------------------------------------------------------------------------------------
// Pictures.

function drawSting(ctx, s, t, pal) {
  studioBack(ctx, t, pal);
  for (const sl of s.slashes) {
    if (sl.k <= 0 || sl.k >= 1) continue;
    ctx.save();
    ctx.translate(640, 302 + sl.dy * 720);
    ctx.rotate(-0.15);
    const x = lerp(-1300, 1300, easeInOutCubic(sl.k));
    ctx.fillStyle = pal.accent;
    ctx.fillRect(x - 470, (-sl.thick * 720) / 2, 940, sl.thick * 720);
    ctx.restore();
  }
  if (s.ring > 0 && s.ring < 1) {
    ctx.strokeStyle = rgba(pal.accentRgb, 1 - s.ring);
    ctx.lineWidth = 4 * (1 - s.ring) + 1;
    ctx.beginPath();
    ctx.ellipse(640, 302, 200 + s.ring * 470, 80 + s.ring * 200, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  const wm = s.wordmark;
  if (wm.open > 0 && wm.alpha > 0) {
    ctx.save();
    ctx.globalAlpha = wm.alpha;
    ctx.beginPath();
    ctx.rect(640 - 360 * wm.open, 382, 720 * wm.open, 100);
    ctx.clip();
    capsRun(ctx, BRAND.words, 640, 428, 30, 'heavy', pal, 'center');
    caps(ctx, BRAND.dateline, 640, 458, 11, pal.brass, { weight: 'mono', align: 'center' });
    ctx.restore();
  }
}

function drawRundown(ctx, r, t, pal) {
  studioBack(ctx, t, pal);
  ctx.save();
  ctx.translate(640, 300);
  ctx.scale(r.push, r.push);
  ctx.translate(-640, -300);
  const X = 80;
  if (r.tab > 0) {
    const zw = zhWidth(ctx, RUNDOWN.tab[0], 20, 900);
    const tw = 14 + zw + 9 + capsWidth(RUNDOWN.tab[1], 13, 'heavy') + 14;
    ctx.fillStyle = pal.accent;
    ctx.fillRect(X, 140, tw * r.tab, 33);
    if (r.tab > 0.9) {
      zh(ctx, RUNDOWN.tab[0], X + 14, 164, 20, 900, INK);
      caps(ctx, RUNDOWN.tab[1], X + 14 + zw + 9, 163.5, 13, INK, { weight: 'heavy' });
    }
  }
  maskPush(ctx, r.day, X - 10, 176, 420, 134, () => fig(ctx, RUNDOWN.day, X - 4, 300, 150, PAPER));
  maskPush(ctx, r.month, X - 10, 310, 420, 52, () => caps(ctx, RUNDOWN.month, X, 352, 40, pal.accent, { weight: 'heavy', track: 2 }));
  if (r.line > 0) {
    ctx.save();
    ctx.globalAlpha = r.line;
    caps(ctx, RUNDOWN.line, X, 386, 11, pal.brass, { weight: 'mono' });
    ctx.restore();
  }
  maskPush(ctx, r.zh, X - 10, 404, 440, 46, () => zh(ctx, RUNDOWN.zh, X, 442, 30, 900, PAPER));
  if (r.en > 0) {
    ctx.save();
    ctx.globalAlpha = r.en;
    caps(ctx, RUNDOWN.en, X + 1, 470, 12, GREY, { weight: 'bold', track: 1.5 });
    ctx.restore();
  }
  const X0 = 540;
  const RW = 676;
  const RH = 84;
  r.rows.forEach((row, i) => {
    if (row.k <= 0) return;
    const y = 150 + i * 100;
    ctx.save();
    ctx.translate(0, y);
    ctx.scale(1, Math.max(0.02, row.sy));
    ctx.translate(0, -y);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(X0 + 7, y + 7, RW, RH);
    ctx.fillStyle = INK2;
    ctx.fillRect(X0, y, RW, RH);
    ctx.fillStyle = pal.accent;
    ctx.fillRect(X0, y, 92, RH);
    fig(ctx, row.n, X0 + 46, y + 64, 58, INK, { align: 'center' });
    zh(ctx, row.zh, X0 + 118, y + 40, 27, 900, PAPER);
    caps(ctx, row.en, X0 + 119, y + 67, 12, pal.brass, { weight: 'bold', track: 1.2 });
    caps(ctx, row.when, X0 + RW - 18, y + 66, 9, GREY2, { weight: 'mono', align: 'right' });
    if (row.sweep > 0 && row.sweep < 1) {
      const gx = X0 + 92 + (RW - 92) * easeInOutCubic(row.sweep);
      const g = ctx.createLinearGradient(gx - 110, 0, gx, 0);
      g.addColorStop(0, rgba(pal.accentRgb, 0));
      g.addColorStop(1, rgba(pal.accentRgb, 0.26));
      ctx.fillStyle = g;
      const left = Math.max(X0 + 92, gx - 110);
      ctx.fillRect(left, y, gx - left, RH);
    }
    ctx.restore();
  });
  if (r.highlight > 0) {
    ctx.save();
    ctx.globalAlpha = r.pulse;
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3.5;
    ctx.strokeRect(X0 - 4, 146, (RW + 8) * r.highlight, RH + 8);
    ctx.restore();
  }
  ctx.restore();
}

const minutesOf = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
/** The board's callout, derived from the two clock values it compares. */
export const boardDelta = () => `−${minutesOf(BOARD.was) - minutesOf(BOARD.now)} MIN`;

function drawBoard(ctx, s, pal, plateDraw) {
  plateDraw(s.plate);
  const cx0 = 596 + (1 - s.card) * 700;
  const cy0 = 104;
  const cw = 620;
  const ch = 428;
  if (s.card <= 0) return;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(cx0 + 8, cy0 + 8, cw, ch);
  ctx.fillStyle = 'rgba(24,32,42,0.97)';
  ctx.fillRect(cx0, cy0, cw, ch);
  ctx.fillStyle = pal.accent;
  ctx.fillRect(cx0, cy0, cw, 4);
  if (s.eyebrow > 0) {
    ctx.save();
    ctx.globalAlpha = s.eyebrow;
    caps(ctx, BOARD.eyebrow, cx0 + 30, cy0 + 36, 11, pal.brass, { weight: 'mono' });
    ctx.restore();
  }
  maskPush(ctx, s.title, cx0 + 20, cy0 + 46, cw - 40, 44, () => {
    const w = zh(ctx, BOARD.zh, cx0 + 30, cy0 + 82, 32, 900, PAPER);
    caps(ctx, BOARD.en, cx0 + 30 + w + 14, cy0 + 80, 13, GREY, { weight: 'bold', track: 1.2 });
  });
  const tileW = 94;
  const colonW = 40;
  const gap = 8;
  const tileH = 92;
  const tx0 = cx0 + 92;
  s.rows.forEach((row, ri) => {
    const ty = cy0 + 108 + ri * 108;
    const isWas = ri === 0;
    caps(ctx, row.label, cx0 + 30, ty + tileH / 2 + 5, 11, isWas ? GREY2 : pal.brass, { weight: 'mono' });
    ctx.save();
    if (isWas) ctx.globalAlpha = 1 - 0.55 * s.strike;
    let x = tx0;
    row.tiles.forEach((tile) => {
      const w = tile.to === ':' ? colonW : tileW;
      const changedDone = !isWas && tile.from !== null && tile.k >= 1;
      const color = changedDone ? pal.accent : PAPER;
      flapTile(ctx, x, ty, w, tileH, tile.from, tile.k > 0 || tile.from !== null ? tile.to : null, tile.k, (c, gx, gy) => {
        fig(ctx, c, gx, gy, 80, color, { align: 'center' });
      });
      x += w + gap;
    });
    ctx.restore();
    if (isWas && s.strike > 0) {
      ctx.fillStyle = pal.accent;
      ctx.fillRect(tx0 - 6, ty + tileH / 2 - 3, (x - gap - tx0 + 12) * s.strike, 6);
    }
  });
  const delta = boardDelta();
  if (s.callout > 0) {
    const w = capsWidth(delta, 24, 'heavy') + 30;
    const sc = 1 + 0.6 * (1 - easeOutCubic(s.callout));
    ctx.save();
    ctx.translate(tx0 + w / 2, cy0 + 366);
    ctx.scale(sc, sc);
    ctx.globalAlpha = clamp(s.callout * 3, 0, 1);
    ctx.fillStyle = pal.accent;
    ctx.fillRect(-w / 2, -23, w, 46);
    caps(ctx, delta, 0, 12, 24, INK, { weight: 'heavy', align: 'center' });
    ctx.restore();
  }
  if (s.chip > 0) {
    const x = tx0 + capsWidth(delta, 24, 'heavy') + 30 + 16 + (1 - s.chip) * 40;
    ctx.save();
    ctx.globalAlpha = s.chip;
    const zw = zhWidth(ctx, BOARD.chip.zh, 16, 700);
    const w = 16 + zw + 10 + capsWidth(BOARD.chip.en, 11, 'bold') + 16;
    ctx.fillStyle = INK3;
    ctx.fillRect(x, cy0 + 343, w, 46);
    ctx.fillStyle = pal.brass;
    ctx.fillRect(x, cy0 + 343, 4, 46);
    zh(ctx, BOARD.chip.zh, x + 16, cy0 + 372, 16, 700, PAPER);
    caps(ctx, BOARD.chip.en, x + 16 + zw + 10, cy0 + 371, 11, pal.brass, { weight: 'bold' });
    ctx.restore();
  }
}

export const CHART_BOX = Object.freeze({ x0: 118, x1: 760, y0: 490, y100: 190 });
const chartY = (v) => CHART_BOX.y0 - (v / 100) * (CHART_BOX.y0 - CHART_BOX.y100);
const chartX = (i) => lerp(CHART_BOX.x0, CHART_BOX.x1, i / (CHART.series.length - 1));

function drawChart(ctx, c, t, pal) {
  // data graphics sit on plain ink: no fins or glow competing with the line
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, 1280, 720);
  dotLattice(ctx, t);
  const S = CHART.series;
  const B = CHART_BOX;
  ctx.save();
  ctx.translate(c.shake.dx * 1280, c.shake.dy * 720);
  ctx.save();
  ctx.translate(440, 340);
  ctx.scale(c.push, c.push);
  ctx.translate(-440, -340);
  if (c.axes > 0) {
    ctx.save();
    ctx.globalAlpha = c.axes;
    const ew = zh(ctx, CHART.eyebrowZh, B.x0, 140, 15, 700, pal.brass);
    caps(ctx, CHART.eyebrow, B.x0 + ew + 10, 139, 11, pal.brass, { weight: 'mono' });
    ctx.fillStyle = 'rgba(243,239,228,0.07)';
    for (const v of [0, 25, 50, 75, 100]) ctx.fillRect(B.x0, chartY(v) - 0.5, B.x1 - B.x0 + 30, 1);
    for (const v of [0, 50, 100]) caps(ctx, `${v}%`, B.x0 - 12, chartY(v) + 4, 9, GREY2, { weight: 'mono', align: 'right' });
    for (const i of [0, 4, 8, 12]) caps(ctx, clockAtStep(i), chartX(i), B.y0 + 28, 9, GREY2, { weight: 'mono', align: 'center' });
    ctx.restore();
  }
  if (c.threshold > 0) {
    const y = chartY(CHART.threshold);
    const flashRgb = mixRgb(pal.brassRgb, [255, 255, 255], c.flash);
    ctx.save();
    ctx.strokeStyle = hex(flashRgb);
    ctx.lineWidth = 2.2;
    ctx.setLineDash([11, 8]);
    ctx.beginPath();
    ctx.moveTo(B.x0, y);
    ctx.lineTo(lerp(B.x0, B.x1 + 30, c.threshold), y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (c.thresholdLabel > 0) {
      ctx.globalAlpha = c.thresholdLabel;
      const w = fig(ctx, `${CHART.threshold}%`, B.x0 + 6, y + 26, 19, pal.brass);
      caps(ctx, CHART.thresholdLabel, B.x0 + 6 + w + 9, y + 25, 11, pal.brass, { weight: 'bold', track: 1.4 });
    }
    ctx.restore();
  }
  const pts = [];
  for (let i = 0; i < S.length; i++) {
    const k = c.reveal[i];
    if (k <= 0) break;
    if (i === 0) {
      pts.push([chartX(0), chartY(S[0])]);
      continue;
    }
    pts.push([lerp(chartX(i - 1), chartX(i), k), lerp(chartY(S[i - 1]), chartY(S[i]), k)]);
  }
  if (pts.length > 1) {
    const area = ctx.createLinearGradient(0, B.y100, 0, B.y0);
    area.addColorStop(0, rgba(pal.accentRgb, 0.16));
    area.addColorStop(1, rgba(pal.accentRgb, 0));
    ctx.fillStyle = area;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], B.y0);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineTo(pts.at(-1)[0], B.y0);
    ctx.closePath();
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.stroke();
    if (c.broken) {
      const a = [chartX(S.length - 2), chartY(S.at(-2))];
      const e = pts.at(-1);
      ctx.strokeStyle = pal.accent;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(e[0], e[1]);
      ctx.stroke();
    }
    const head = pts.at(-1);
    ctx.save();
    ctx.globalAlpha = c.blink;
    ctx.fillStyle = c.broken ? pal.accent : PAPER;
    ctx.beginPath();
    ctx.arc(head[0], head[1], 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    if (c.ring > 0 && c.ring < 1) {
      ctx.strokeStyle = rgba(pal.accentRgb, 1 - c.ring);
      ctx.lineWidth = 6 * (1 - c.ring) + 1;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 14 + c.ring * 170, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  if (c.steps > 0) {
    const label = CHART.badgeZh;
    const zw = zhWidth(ctx, label, 17, 900);
    const fw = figWidth(ctx, c.clock, 22);
    const w = 14 + zw + 10 + fw + 14;
    ctx.save();
    ctx.translate(B.x1 + 30, 122);
    ctx.scale(c.badgePop, c.badgePop);
    ctx.fillStyle = c.broken ? pal.accent : 'rgba(35,44,55,0.95)';
    ctx.fillRect(-w, -20, w, 38);
    zh(ctx, label, -w + 14, 6, 17, 900, c.broken ? INK : PAPER);
    fig(ctx, c.clock, -w + 14 + zw + 10, 8, 22, c.broken ? INK : pal.accent);
    ctx.restore();
  }
  drawStamp(ctx, 400, 336, c.stamp, c.stampRing, CHART.stamp.zh, CHART.stamp.en, pal);
  ctx.restore();
  if (c.readout > 0) {
    const X = 868 + (1 - c.readout) * 420;
    const Y = 118;
    const R = CHART.readout;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(X + 8, Y + 8, 348, 400);
    ctx.fillStyle = 'rgba(24,32,42,0.97)';
    ctx.fillRect(X, Y, 348, 400);
    ctx.fillStyle = pal.accent;
    ctx.fillRect(X, Y, 348, 4);
    caps(ctx, `FLEET · 14 DEC 2026 · ${clockAtStep(S.length - 1)}`, X + 26, Y + 36, 11, pal.brass, { weight: 'mono' });
    maskPush(ctx, c.big, X + 10, Y + 48, 330, 104, () => fig(ctx, `${S.at(-1)}%`, X + 22, Y + 142, 116, pal.accent));
    if (c.big > 0) {
      const w = zh(ctx, R.zhA, X + 26, Y + 182, 18, 700, PAPER);
      caps(ctx, R.enA, X + 26 + w + 10, Y + 181, 12, GREY, { weight: 'bold', track: 1.2 });
    }
    ctx.fillStyle = 'rgba(243,239,228,0.12)';
    ctx.fillRect(X + 26, Y + 204, 296, 2);
    maskPush(ctx, c.home, X + 10, Y + 214, 330, 62, () => {
      const w = fig(ctx, String(fleetHome()), X + 24, Y + 268, 58, PAPER);
      caps(ctx, R.enB, X + 24 + w + 12, Y + 266, 12, GREY, { weight: 'bold', track: 1.2 });
    });
    if (c.left > 0) {
      ctx.save();
      ctx.globalAlpha = c.left;
      const w = zh(ctx, `还有 ${minutesToClose()} 分钟`, X + 26, Y + 330, 22, 700, pal.accent);
      caps(ctx, R.enC, X + 26 + w + 10, Y + 329, 12, GREY, { weight: 'bold', track: 1.2 });
      ctx.restore();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------------------------------------------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let scratch = null;
  let scratchImg = null;

  function plateDrawer(ctx2d, st, p) {
    return (plate) => {
      const [pw, ph] = PLATE_RES;
      if (!scratch) {
        scratch = makeScratch(ctx2d, pw, ph);
        if (!scratch) return;
        scratchImg = scratch.getContext('2d').createImageData(pw, ph);
      }
      paintHarbour(scratchImg, plate.time);
      gradePlate(scratchImg.data, pw, ph, {
        grain: p.plateGrain,
        vignette: p.vignette,
        side: 'right',
        shade: 0.5,
        seed: Math.floor(st.frame / 2),
      });
      scratch.getContext('2d').putImageData(scratchImg, 0, 0);
      const fx = 0.3 * 1280;
      const fy = 0.52 * 720;
      const z = plate.zoom;
      ctx2d.save();
      ctx2d.imageSmoothingEnabled = true;
      ctx2d.imageSmoothingQuality = 'high';
      ctx2d.drawImage(scratch, fx - fx * z, fy - fy * z, 1280 * z, 720 * z);
      ctx2d.restore();
    };
  }

  function drawPicture(ctx2d, L, st, pal, p) {
    if (L.key === 'sting') drawSting(ctx2d, L.state, st.t, pal);
    else if (L.key === 'rundown') drawRundown(ctx2d, L.state, st.t, pal);
    else if (L.key === 'board') drawBoard(ctx2d, L.state, pal, plateDrawer(ctx2d, st, p));
    else drawChart(ctx2d, L.state, st.t, pal);
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const pal = paletteOf(p);
    ctx2d.save();
    ctx2d.scale(W / STAGE[0], H / STAGE[1]);
    ctx2d.fillStyle = INK;
    ctx2d.fillRect(0, 0, STAGE[0], STAGE[1]);
    for (const L of st.layers) {
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(L.clip[0] * STAGE[0], -4, (L.clip[1] - L.clip[0]) * STAGE[0], STAGE[1] + 8);
      ctx2d.clip();
      drawPicture(ctx2d, L, st, pal, p);
      drawPackage(ctx2d, L.pkg, pal);
      ctx2d.restore();
    }
    if (st.band) drawBand(ctx2d, st.band.x, pal);
    if (st.plate) {
      drawBrandPlate(ctx2d, st.plate, pal);
      drawBugWords(ctx2d, st.plate, pal);
    }
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const out = new Uint8ClampedArray(rgba);
    const p = lastState.params;
    return gradePlate(out, w, h, {
      grain: p.plateGrain,
      vignette: p.vignette,
      side: 'left',
      shade: 0.55,
      seed: Math.floor(lastState.frame / 2),
    });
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
      scratch = null;
      scratchImg = null;
    },
  };
}
