// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 ukiyoe 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/ukiyoe/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/woodblock-wave-tint comp: a ten-second handscroll of two woodblock sheets, "北冥 · 远航", in Canvas2D.
// Every sheet is washi paper plus four separately cut blocks (key line, blue, green, red). Each block is
// composed per frame (its static carving + the moving figures and waves cut into the same block), textured
// with woodgrain, baren rubbing and sesame specks, revealed through a noisy diagonal sweep and laid down a
// pixel or two out of register. All white is unprinted paper: foam, spray, mist and the moon are knock-outs.
// Also exports a pure-JS filter that re-prints any RGBA frame as flat pigment blocks under a sumi key line.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, evaluate, FRAME_BOX, PARAMS_SPEC, REG_DIR, SHEET_H, SHEET_LEFT, SHEET_W, TITLE_TEXT,
} from './evaluate.mjs';

/** Each face names exactly one repo font subset, never a fallback stack. */
export const FACES = Object.freeze({
  subtitle: Object.freeze({ family: 'NotoSansSC', weight: 600 }),
  title: Object.freeze({ family: 'MaShanZheng', weight: 400 }),
});

const FB = FRAME_BOX;
const PIGMENT_ALPHA = 0.95; // a printed pigment lets a little paper through
const MASK_W = 640, MASK_H = 360;

// ---------------------------------------------------------------- colour
function toHex(c) {
  return `#${c.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('')}`;
}
function blend(a, b, t) {
  const A = parseHexColor(a), B = parseHexColor(b);
  return toHex(A.map((v, i) => v + (B[i] - v) * t));
}

/** The pigment set of one impression: 6–9 flat hues over the paper ground, blue carrying sky and water. */
export function pigmentSet(params, impression = 'day') {
  const { paperColor: paper, keyColor: key, blueColor: blue, beniColor: beni } = params;
  const wood = '#7b5c3c';
  const day = {
    paper, key, beni,
    beniPale: blend(beni, paper, 0.58),
    skyBand: blue,
    skyWash: blend(blue, paper, 0.86),
    seaFar: blend(blue, paper, 0.7),
    seaMid: blend(blue, paper, 0.42),
    seaNear: blue,
    seaDeep: blend(blue, key, 0.3),
    rowA: blue,
    rowB: blend(blue, key, 0.14),
    kunBody: blend(blue, key, 0.52),
    kunLight: blend(blue, paper, 0.42),
    kunScale: blend(blue, paper, 0.2),
    cloth: blend(blue, key, 0.12),
    pine: '#4e6a3d',
    pineLight: '#75904f',
    grass: blend('#8f9d59', paper, 0.35),
    rock: '#6c7563',
    ochre: '#c5984e',
    wood,
    hull: blend(wood, '#c5984e', 0.35),
    skin: '#ebd3ae',
  };
  if (impression === 'day') return day;
  return {
    ...day,
    skyBand: blend(blue, key, 0.34),
    skyWash: blend(blend(blue, beni, 0.3), paper, 0.5),
    seaFar: blend(blend(blue, beni, 0.32), paper, 0.42),
    seaMid: blend(blend(blue, beni, 0.12), paper, 0.2),
    seaNear: blend(blue, key, 0.26),
    seaDeep: blend(blue, key, 0.55),
    rowA: blend(blue, key, 0.3),
    rowB: blend(blue, key, 0.42),
    kunBody: blend(blue, key, 0.66),
    kunLight: blend(blue, key, 0.12),
    kunScale: blend(blue, key, 0.32),
    cloth: blend(blue, key, 0.3),
    hull: blend(wood, beni, 0.22),
    grass: blend(blend(blue, beni, 0.4), key, 0.2),
  };
}

// ---------------------------------------------------------------- canvases
function makeCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs a DOM or OffscreenCanvas host`);
}
const ctx2d = (c) => c.getContext('2d', { willReadFrequently: true });

// ---------------------------------------------------------------- paths and carved lines
/** Catmull-Rom densification of a control polyline. */
function spline(pts, closed = false, per = 6) {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const P = (i) => (closed ? pts[((i % n) + n) % n] : pts[Math.min(n - 1, Math.max(0, i))]);
  const out = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = P(i - 1), b = P(i), c = P(i + 1), d = P(i + 2);
    for (let s = 0; s < per; s++) {
      const t = s / per, t2 = t * t, t3 = t2 * t;
      const q = (k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t2
        + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t3);
      out.push([q(0), q(1)]);
    }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}
function tracePts(g, pts, closed = true) {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (closed) g.closePath();
}
function fillShape(g, pts, color, smooth = true) {
  g.beginPath();
  tracePts(g, smooth ? spline(pts, true) : pts);
  g.fillStyle = color;
  g.fill();
}
function knock(g, draw) {
  g.save();
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = '#000';
  g.strokeStyle = '#000';
  draw();
  g.restore();
}

/** Width of a carved line at arc position s ∈ [0, 1]: thin at both ends, full in the middle. */
export function carveProfile(s, taper = 0.22) {
  if (taper <= 0) return 1;
  const a = Math.sin(Math.min(1, s / taper) * Math.PI / 2);
  const b = Math.sin(Math.min(1, (1 - s) / taper) * Math.PI / 2);
  return 0.18 + 0.82 * Math.min(a, b);
}

/** A key line cut in wood: a filled band whose width swells and wanders, tapered at both ends. */
function carve(g, pts, width, { taper = 0.22, jitter = 0.28, seed = 3, closed = false, smooth = true } = {}) {
  const p = smooth ? spline(pts, closed) : pts;
  const n = p.length;
  if (n < 2 || width <= 0) return;
  const L = [0];
  for (let i = 1; i < n; i++) L.push(L[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = L[n - 1] || 1;
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const a = p[Math.max(0, i - 1)], b = p[Math.min(n - 1, i + 1)];
    let tx = b[0] - a[0], ty = b[1] - a[1];
    const m = Math.hypot(tx, ty) || 1;
    tx /= m; ty /= m;
    const prof = closed ? 1 : carveProfile(L[i] / total, taper);
    const swell = 1 + jitter * (valueNoise2d(L[i] * 0.03, seed * 1.37, 811) - 0.5) * 2;
    const hw = 0.5 * width * prof * swell;
    left.push([p[i][0] - ty * hw, p[i][1] + tx * hw]);
    right.push([p[i][0] + ty * hw, p[i][1] - tx * hw]);
  }
  g.beginPath();
  tracePts(g, [...left, ...right.reverse()]);
  g.fill();
}

/** Hand-wiped gradation: the start edge of the wipe wanders per column (no strips, no seams). */
export function bokashiEdge(x, seed = 1, wander = 22) {
  return (valueNoise2d(x / 190, 0.37, seed) - 0.5) * 2 * wander
    + (valueNoise2d(x / 37, 5.1, seed + 3) - 0.5) * 0.35 * wander;
}
function bokashi(env, g, { x0 = FB.x0, x1 = FB.x1, yA, yB, color, aA, aB, wander = 22, seed = 1, y0, y1, ease = 1 }) {
  const ry0 = Math.floor(y0 ?? Math.min(yA, yB) - wander * 1.6);
  const ry1 = Math.ceil(y1 ?? Math.max(yA, yB) + wander * 1.6);
  const w = Math.ceil(x1 - x0), h = ry1 - ry0;
  if (w <= 0 || h <= 0) return;
  const c = makeCanvas(env.g, w, h);
  const cg = ctx2d(c);
  const img = cg.createImageData(w, h);
  const d = img.data;
  const [r, gg, b] = parseHexColor(color);
  for (let i = 0; i < w; i++) {
    const off = bokashiEdge(x0 + i, seed, wander);
    for (let j = 0; j < h; j++) {
      let u = clamp((ry0 + j - (yA + off)) / (yB - yA), 0, 1);
      if (ease !== 1) u = u ** ease;
      const o = (j * w + i) * 4;
      d[o] = r; d[o + 1] = gg; d[o + 2] = b;
      d[o + 3] = 255 * (aA + (aB - aA) * u);
    }
  }
  cg.putImageData(img, 0, 0);
  g.drawImage(c, x0, ry0);
}

/** Suyari mist: a long flat band with rounded ends, left as paper. */
function mistBand(g, { cx, cy, w, h }) {
  const r = h / 2;
  g.beginPath();
  g.moveTo(cx - w / 2 + r, cy - r);
  g.lineTo(cx + w / 2 - r, cy - r);
  g.arc(cx + w / 2 - r, cy, r, -Math.PI / 2, Math.PI / 2);
  g.lineTo(cx - w / 2 + r, cy + r);
  g.arc(cx - w / 2 + r, cy, r, Math.PI / 2, Math.PI * 1.5);
  g.closePath();
  g.fill();
}

// ---------------------------------------------------------------- textures (built once per create)
function buildTextures(env, p) {
  const { g } = env;
  const paperRgb = parseHexColor(p.paperColor);

  // washi: low mottling, aged edges, long fibres
  const paper = makeCanvas(g, SHEET_W, SHEET_H);
  {
    const lw = 320, lh = 180;
    const lo = makeCanvas(g, lw, lh), lg = ctx2d(lo), img = lg.createImageData(lw, lh);
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        const m = fbm2d(x / 38, y / 38, { octaves: 3, seed: 17 }) - 0.5;
        const ex = Math.min(x, lw - 1 - x) / lw, ey = Math.min(y, lh - 1 - y) / lh;
        const age = 1 - 0.055 * (1 - clamp(Math.min(ex * 9, ey * 6), 0, 1));
        const o = (y * lw + x) * 4;
        img.data[o] = (paperRgb[0] + m * 18) * age;
        img.data[o + 1] = (paperRgb[1] + m * 17) * age;
        img.data[o + 2] = (paperRgb[2] + m * 13) * (age - 0.01);
        img.data[o + 3] = 255;
      }
    }
    lg.putImageData(img, 0, 0);
    const pg = ctx2d(paper);
    pg.imageSmoothingEnabled = true;
    pg.drawImage(lo, 0, 0, SHEET_W, SHEET_H);
    drawFibres(pg, 2400, blend(p.paperColor, '#ffffff', 0.55), 0.35, 1, 71);
    drawFibres(pg, 700, blend(p.paperColor, '#6b5434', 0.28), 0.18, 0.8, 72);
  }

  // light fibres that show through the finished ink
  const fibre = makeCanvas(g, SHEET_W, SHEET_H);
  drawFibres(ctx2d(fibre), 2200, blend(p.paperColor, '#ffffff', 0.3), 0.5, 0.8, 73);

  // woodgrain: iso-lines of a warped field plus broad tonal bands (alpha only, used source-atop)
  const grain = makeCanvas(g, SHEET_W, SHEET_H);
  {
    const gw = SHEET_W / 2, gh = SHEET_H / 2;
    const lo = makeCanvas(g, gw, gh), lg = ctx2d(lo), img = lg.createImageData(gw, gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const warp = fbm2d(x / 240, y / 34, { octaves: 3, seed: 29 });
        const u = y * 0.085 + warp * 3.4 + 0.7 * Math.sin(x * 0.0042 + y * 0.003);
        const fr = u - Math.floor(u);
        const dd = Math.abs(fr - 0.5) * 2;
        const line = dd > 0.86 ? ((dd - 0.86) / 0.14) ** 1.4 : 0;
        const band = 0.5 + 0.5 * Math.sin(u * 0.75);
        const o = (y * gw + x) * 4;
        img.data[o] = 30; img.data[o + 1] = 24; img.data[o + 2] = 34;
        img.data[o + 3] = 255 * clamp(line * 0.8 + band * 0.26, 0, 1);
      }
    }
    lg.putImageData(img, 0, 0);
    ctx2d(grain).drawImage(lo, 0, 0, SHEET_W, SHEET_H);
  }

  // baren: soft circular rubbing arcs and zigzag sweeps (alpha only, used destination-out)
  const baren = makeCanvas(g, SHEET_W, SHEET_H);
  {
    const bw = 320, bh = 180, k = SHEET_W / bw;
    const lo = makeCanvas(g, bw, bh), lg = ctx2d(lo);
    lg.lineCap = 'round';
    for (let i = 0; i < 150; i++) {
      const cx = hash1d(i, 401) * bw, cy = hash1d(i, 402) * bh, r = (32 + hash1d(i, 403) * 150) / k;
      const a0 = hash1d(i, 404) * Math.PI * 2;
      lg.strokeStyle = `rgba(0,0,0,${0.05 + hash1d(i, 405) * 0.11})`;
      lg.lineWidth = (10 + hash1d(i, 406) * 30) / k;
      lg.beginPath();
      lg.arc(cx, cy, r, a0, a0 + 0.8 + hash1d(i, 407) * 3.2);
      lg.stroke();
    }
    for (let i = 0; i < 40; i++) {
      let x = hash1d(i, 411) * bw, y = hash1d(i, 412) * bh;
      lg.strokeStyle = `rgba(0,0,0,${0.04 + hash1d(i, 413) * 0.07})`;
      lg.lineWidth = (16 + hash1d(i, 414) * 24) / k;
      lg.beginPath();
      lg.moveTo(x, y);
      for (let s = 0; s < 5; s++) {
        x += (44 + hash1d(i * 7 + s, 415) * 60) / k;
        y += (s % 2 ? 1 : -1) * (24 + hash1d(i * 7 + s, 416) * 40) / k;
        lg.lineTo(x, y);
      }
      lg.stroke();
    }
    const bg = ctx2d(baren);
    bg.imageSmoothingEnabled = true;
    bg.drawImage(lo, 0, 0, SHEET_W, SHEET_H);
  }

  // goma-zuri specks: sparse grains where the pigment did not take (alpha only, used destination-out)
  const speck = makeCanvas(g, SHEET_W, SHEET_H);
  {
    const sw = SHEET_W / 2, sh = SHEET_H / 2;
    const lo = makeCanvas(g, sw, sh), lg = ctx2d(lo), img = lg.createImageData(sw, sh);
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const n = 0.6 * valueNoise2d(x / 26, y / 26, 51) + 0.4 * valueNoise2d(x / 8, y / 8, 52);
        const prob = 0.012 + 0.3 * n ** 4;
        img.data[(y * sw + x) * 4 + 3] = hash2d(x, y, 53) < prob ? 110 + hash2d(x, y, 54) * 140 : 0;
      }
    }
    lg.putImageData(img, 0, 0);
    const sg = ctx2d(speck);
    sg.imageSmoothingEnabled = false;
    sg.drawImage(lo, 0, 0, SHEET_W, SHEET_H);
  }

  return { paper, fibre, grain, baren, speck };
}

function drawFibres(g, n, color, alpha, lw, seed) {
  g.save();
  g.strokeStyle = color;
  g.lineCap = 'round';
  for (let i = 0; i < n; i++) {
    let x = hash1d(i, seed) * SHEET_W, y = hash1d(i, seed + 1) * SHEET_H;
    let a = hash1d(i, seed + 2) * Math.PI * 2;
    const len = 12 + hash1d(i, seed + 3) * 46;
    g.globalAlpha = alpha * (0.35 + 0.65 * hash1d(i, seed + 4));
    g.lineWidth = lw * (0.5 + hash1d(i, seed + 5));
    g.beginPath();
    g.moveTo(x, y);
    for (let s = 0; s < 4; s++) {
      a += (hash1d(i * 5 + s, seed + 6) - 0.5) * 1.1;
      x += Math.cos(a) * len / 4;
      y += Math.sin(a) * len / 4;
      g.lineTo(x, y);
    }
    g.stroke();
  }
  g.restore();
}

// ---------------------------------------------------------------- reveal masks
/** Sweep field for a block being rubbed onto the paper: diagonal from the top-left, with a noisy front. */
export function revealField(x, y) {
  return 0.7 * x + 0.3 * y + (fbm2d(x * 7.5, y * 4.2, { octaves: 3, seed: 61 }) - 0.5) * 0.44;
}
/** Coverage of a block at a sweep progress p ∈ [0, 1] (0 = nothing printed, 1 = all printed). */
export function revealAlpha(field, p) {
  return clamp((lerp(-0.26, 1.27, p) - field) / 0.035, 0, 1);
}
function buildRevealField() {
  const f = new Float32Array(MASK_W * MASK_H);
  for (let y = 0; y < MASK_H; y++) {
    for (let x = 0; x < MASK_W; x++) f[y * MASK_W + x] = revealField(x / MASK_W, y / MASK_H);
  }
  return f;
}
function maskCanvas(env, p) {
  const { mask, maskImg, field } = env;
  const d = maskImg.data;
  for (let i = 0, o = 3; i < field.length; i++, o += 4) d[o] = 255 * revealAlpha(field[i], p);
  ctx2d(mask).putImageData(maskImg, 0, 0);
  return mask;
}

// ---------------------------------------------------------------- scene geometry (sheet-local px)
const HORIZON = Object.freeze({ A: 330, B: 252 });
const MIST_A = Object.freeze([
  { cx: 770, cy: 322, w: 540, h: 20 }, { cx: 1135, cy: 284, w: 290, h: 15 }, { cx: 330, cy: 304, w: 400, h: 17 },
]);
const SUN_A = Object.freeze({ x: 846, y: 298, r: 38 });
const MOON_B = Object.freeze({ x: 1008, y: 134, r: 30 });
const ISLE_A = [[930, 330], [946, 306], [988, 288], [1022, 284], [1058, 296], [1096, 306], [1142, 296],
  [1188, 292], [1236, 302], [1262, 312], [1262, 330]];
const HEADLAND_A = [[18, 330], [18, 300], [90, 296], [170, 304], [262, 296], [360, 308], [450, 314], [540, 330]];
const ISLE_B = [[64, 252], [88, 240], [124, 234], [160, 237], [196, 233], [232, 241], [262, 252]];
const ROCK_A = [[18, 566], [70, 546], [128, 540], [186, 556], [238, 590], [286, 636], [312, 712], [18, 712]];
const POSTS_A = Object.freeze([258, 322, 384, 440]);
const DECK_A = Object.freeze({ x0: 236, x1: 458, y: 606, h: 13 });
const TRUNK_A = [[150, 712], [172, 600], [164, 470], [176, 352], [218, 236], [270, 120], [300, 10]];
const PADS_A = Object.freeze([
  { x: 112, y: 452, w: 118, h: 26, from: 2 }, { x: 92, y: 336, w: 128, h: 28, from: 3 },
  { x: 268, y: 262, w: 150, h: 30, from: 4 }, { x: 118, y: 176, w: 140, h: 28, from: 4 },
  { x: 380, y: 128, w: 176, h: 32, from: 5 }, { x: 188, y: 70, w: 150, h: 28, from: 5 },
  { x: 548, y: 58, w: 150, h: 28, from: 6 },
]);

const ROWS_A = rowSet(HORIZON.A, [350, 374, 404, 440, 484, 536, 598, 668]);
const ROWS_B = rowSet(HORIZON.B, [270, 290, 314, 344, 380, 424, 474, 530, 594, 666]);
function rowSet(horizon, ys) {
  return ys.map((y, i) => {
    const d = i / (ys.length - 1);
    return Object.freeze({
      y, d, i,
      L: lerp(40, 214, d ** 1.15),
      A: lerp(2.2, 17, d ** 1.25),
      speed: lerp(9, 34, d),
      keyW: d < 0.12 ? 0 : lerp(0.9, 2.3, d),
      next: i + 1 < ys.length ? ys[i + 1] : 712,
    });
  });
}

// Kun at full rise: the back contour from snout to where it leaves the frame on the right.
const KUN_BACK = [[396, 468], [404, 440], [426, 406], [466, 368], [516, 342], [578, 322], [660, 305],
  [760, 297], [868, 304], [978, 326], [1078, 360], [1168, 404], [1272, 462]];
const KUN_FIN = [[818, 304], [846, 250], [866, 254], [902, 310]];
const KUN_FLIPPER = [[596, 446], [628, 402], [652, 404], [656, 448]];
const KUN_EYE = Object.freeze({ x: 460, y: 410, r: 8.5 });
const KUN_WATER = 455;
const KUN_DROP = 205;
const BLOW_A = Object.freeze([548, 332]);

function kunOutline(dy) {
  const back = spline(KUN_BACK, false, 8).map(([x, y]) => [x, y + dy]);
  return [...back, [1272, 620 + dy], [396, 620 + dy]];
}
function kunWaterline(x, phase) {
  return KUN_WATER + 4 * Math.sin(x * 0.021 + phase * 3.1) + 2 * Math.sin(x * 0.057 - phase * 2.3);
}
function clipAboveWater(g, phase) {
  g.beginPath();
  g.moveTo(FB.x0 - 4, 0);
  for (let x = FB.x0 - 4; x <= FB.x1 + 4; x += 8) g.lineTo(x, kunWaterline(x, phase));
  g.lineTo(FB.x1 + 4, 0);
  g.closePath();
  g.clip();
}

// ---------------------------------------------------------------- wave rows (浪纹)
function crestShape(u) {
  const uu = u < 0.62 ? 0.5 * u / 0.62 : 0.5 + 0.5 * (u - 0.62) / 0.38;
  return Math.sin(Math.PI * uu) ** 1.7;
}
/** Wave segments of a row at phase (px): each wave rises on a long back slope to a forward-leaning crest. */
export function rowWaves(row, phasePx, x0 = FB.x0, x1 = FB.x1) {
  const shift = ((phasePx % row.L) + row.L) % row.L;
  const base = Math.floor(phasePx / row.L);
  const waves = [];
  for (let k = -1, xk = x0 - row.L + shift; xk < x1 + row.L; k++, xk += row.L) {
    const id = k - base;
    const amp = row.A * (0.72 + 0.5 * hash1d(id, 300 + row.i));
    const pts = [];
    for (let s = 0; s <= 12; s++) {
      const u = s / 12;
      pts.push([xk + u * row.L, row.y - amp * crestShape(u)]);
    }
    waves.push({ id, x: xk, amp, pts });
  }
  return waves;
}
function rowPhase(row, t) {
  return t * row.speed + row.i * 37;
}
function drawRowBand(g, row, waves, color) {
  g.beginPath();
  g.moveTo(waves[0].pts[0][0], row.next + 2);
  for (const w of waves) for (const pt of w.pts) g.lineTo(pt[0], pt[1]);
  const last = waves[waves.length - 1].pts.at(-1);
  g.lineTo(last[0], row.next + 2);
  g.closePath();
  const top = row.y - row.A * 1.2, bottom = lerp(row.y, row.next, 0.9);
  const wipe = g.createLinearGradient(0, top, 0, bottom);
  const [r, gg, b] = parseHexColor(color);
  wipe.addColorStop(0, `rgba(${r},${gg},${b},0.85)`);
  wipe.addColorStop(0.55, `rgba(${r},${gg},${b},0.35)`);
  wipe.addColorStop(1, `rgba(${r},${gg},${b},0)`);
  g.fillStyle = wipe;
  g.fill();
}
/** Paper foam under each crest (a tapered crescent) and, on near rows, a second thinner flow line. */
function knockRowFoam(g, row, waves) {
  knock(g, () => {
    for (const w of waves) {
      const lines = row.d > 0.45 ? [[0.36, 0.8, 0.03, 0.3], [0.44, 0.72, 0.5, 0.13]] : [[0.4, 0.78, 0.05, 0.26]];
      for (const [u0, u1, depth, thick] of lines) {
        const top = [], bot = [];
        for (let s = 0; s <= 10; s++) {
          const u = lerp(u0, u1, s / 10);
          const x = w.x + u * row.L;
          const y = row.y - w.amp * crestShape(u) + depth * w.amp + 0.6;
          const th = Math.max(0.6, thick * w.amp * Math.sin(Math.PI * s / 10));
          top.push([x, y]);
          bot.push([x, y + th]);
        }
        g.beginPath();
        tracePts(g, [...top, ...bot.reverse()]);
        g.fill();
      }
      if (row.d > 0.7) {
        // spray beads thrown off the nearest crests: one big, a few small
        const cx = w.x + 0.66 * row.L, cy = row.y - w.amp - 3;
        for (let j = 0; j < 4; j++) {
          const r = j === 0 ? 2.6 : 1.2 + hash1d(w.id * 4 + j, 333) * 0.9;
          g.beginPath();
          g.arc(cx + (hash1d(w.id * 4 + j, 334) - 0.2) * 18, cy - hash1d(w.id * 4 + j, 335) * 12, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  });
}
function drawRowKey(g, row, waves) {
  if (row.keyW <= 0) return;
  g.globalAlpha = row.d < 0.35 ? 0.55 : 1; // far water gets a grey key line
  for (const w of waves) carve(g, w.pts.slice(1, 12), row.keyW, { taper: 0.3, jitter: 0.3, seed: w.id + row.i * 31 });
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- figures
const HULL = [[-62, -13], [-20, -14], [30, -15], [58, -18], [70, -29], [63, -8], [50, 1], [0, 4], [-48, 3], [-64, -4]];
/** The boat and its sculler, split into blocks: key, cloth (blue), hull (green or red), skin (red), lantern (red). */
function drawBoat(g, part, boat, pig, scale, set) {
  const tf = (fn) => {
    g.save();
    g.translate(boat.x, boat.y);
    g.rotate(boat.tilt);
    g.scale(boat.dir * scale, scale);
    fn();
    g.restore();
  };
  const handle = [-45 + 10 * boat.oar, -42];
  const blade = [-114 - 9 * boat.oar, 11];
  const pivot = [-62, -14];
  tf(() => {
    if (part === 'hull') {
      fillShape(g, HULL, pig.hull, false);
      g.fillStyle = pig.wood;
      carve(g, [handle, pivot, blade], 3.6, { taper: 0.1, jitter: 0.1, seed: 5 });
      g.beginPath();
      g.ellipse(blade[0] + 6, blade[1] - 3, 9, 3.2, 0.5, 0, Math.PI * 2);
      g.fill();
      g.fillRect(57, -56, 2.6, 40);
    } else if (part === 'cloth') {
      fillShape(g, [[-37, -53], [-25, -53], [-26, -32], [-40, -32]], pig.cloth, false);
      g.fillStyle = pig.cloth;
      carve(g, [[-36, -33], [-38, -24], [-37, -15]], 6.4, { taper: 0.05, jitter: 0, seed: 7 });
      carve(g, [[-28, -33], [-30, -24], [-30, -15]], 6.4, { taper: 0.05, jitter: 0, seed: 8 });
      carve(g, [[-28, -50], [-38, -45], handle], 5.2, { taper: 0.05, jitter: 0, seed: 9 });
    } else if (part === 'skin') {
      g.fillStyle = pig.skin;
      g.beginPath();
      g.arc(-30, -60, 5.6, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.arc(handle[0], handle[1], 2.6, 0, Math.PI * 2);
      g.fill();
    } else if (part === 'accent') {
      g.fillStyle = pig.beni;
      g.fillRect(-36, -65, 12, 3);
      carve(g, [[-35, -64], [-41, -61], [-46, -58 + boat.oar * 3]], 2.4, { taper: 0.3, jitter: 0, seed: 11 });
      g.fillRect(59, -53, 9, 3);
      if (set === 'dusk' && boat.lantern) {
        g.beginPath();
        g.ellipse(63.5, -44, 5, 7, 0, 0, Math.PI * 2);
        g.fill();
      }
    } else if (part === 'key') {
      g.fillStyle = pig.key;
      g.lineJoin = 'round';
      carve(g, [[-62, -13], [-20, -14], [30, -15], [58, -18], [70, -29]], 2.2, { taper: 0.08, seed: 13 });
      carve(g, [[70, -29], [63, -8], [50, 1], [0, 4], [-48, 3], [-64, -4], [-62, -13]], 2.2, { taper: 0.08, seed: 14 });
      carve(g, [[-54, -6], [0, -6], [56, -9]], 1.1, { taper: 0.3, seed: 15 });
      carve(g, [handle, pivot, blade], 1.2, { taper: 0.1, jitter: 0.1, seed: 16 });
      g.strokeStyle = pig.key;
      g.lineWidth = 1.3;
      g.beginPath();
      g.moveTo(-37, -53); g.lineTo(-25, -53); g.lineTo(-26, -32); g.lineTo(-40, -32); g.closePath();
      g.moveTo(-34, -15); g.lineTo(-37, -26);
      g.moveTo(-29, -15); g.lineTo(-30, -26);
      g.moveTo(-28, -50); g.lineTo(-38, -45); g.lineTo(handle[0], handle[1]);
      g.stroke();
      g.beginPath();
      g.arc(-30, -60, 5.6, 0, Math.PI * 2);
      g.stroke();
      g.beginPath();
      g.moveTo(-26.5, -60.5); g.lineTo(-24.6, -59.5);
      g.moveTo(58.3, -56); g.lineTo(58.3, -16);
      g.moveTo(56, -54); g.lineTo(68, -54);
      g.stroke();
      g.beginPath();
      g.ellipse(63.5, -44, 5, 7, 0, 0, Math.PI * 2);
      g.stroke();
    }
  });
}
function drawBird(g, b, size, key) {
  g.fillStyle = key;
  const s = size;
  const wing = b.up ? -0.9 : 0.25;
  carve(g, [[b.x - s, b.y + wing * s * 0.7], [b.x - s * 0.45, b.y + wing * s * 0.2 - s * 0.18], [b.x, b.y]], 2.3,
    { taper: 0.35, jitter: 0, seed: 21 });
  carve(g, [[b.x, b.y], [b.x + s * 0.45, b.y + wing * s * 0.2 - s * 0.18], [b.x + s, b.y + wing * s * 0.7]], 2.3,
    { taper: 0.35, jitter: 0, seed: 22 });
}

// ---------------------------------------------------------------- the Kun and its spout
function drawKunBody(g, pig, dy, phase) {
  g.save();
  clipAboveWater(g, phase);
  fillShape(g, kunOutline(dy), pig.kunBody, false);
  // wave-pattern scales (concentric arcs) across the back: the fish is made of the sea
  g.save();
  g.beginPath();
  tracePts(g, kunOutline(dy));
  g.clip();
  g.strokeStyle = pig.kunScale;
  g.lineWidth = 1.3;
  const S = 34;
  for (let r = 0; r < 9; r++) {
    const cy = 300 + r * S * 0.5 + dy;
    for (let c = -1; c < 28; c++) {
      const cx = 400 + c * S + (r % 2 ? S / 2 : 0);
      g.fillStyle = pig.kunBody;
      g.beginPath();
      g.arc(cx, cy, S * 0.5, Math.PI, 0);
      g.fill();
      for (const k of [0.5, 0.34, 0.18]) {
        g.beginPath();
        g.arc(cx, cy, S * k, Math.PI, 0);
        g.stroke();
      }
    }
  }
  g.restore();
  // a flat wet band along the back
  const back = spline(KUN_BACK, false, 8);
  const band = [...back.map(([x, y]) => [x, y + dy]), ...back.slice().reverse().map(([x, y]) => [x + 4, y + dy + 15])];
  fillShape(g, band, pig.kunLight, false);
  fillShape(g, KUN_FIN.map(([x, y]) => [x, y + dy]), pig.kunLight, false);
  fillShape(g, KUN_FLIPPER.map(([x, y]) => [x, y + dy]), pig.kunBody, false);
  g.restore();
}
function knockKunWhites(g, dy, rise, phase) {
  knock(g, () => {
    g.save();
    clipAboveWater(g, phase);
    g.beginPath();
    g.arc(KUN_EYE.x, KUN_EYE.y + dy, KUN_EYE.r, 0, Math.PI * 2);
    g.fill();
    // grouped flow lines: water streaming off the back
    const back = spline(KUN_BACK, false, 8);
    for (const [i0, i1] of [[34, 50], [58, 74], [80, 92]]) {
      for (const off of [24, 31, 38]) {
        const seg = back.slice(i0, i1).map(([x, y]) => [x, y + dy + off + (x - back[i0][0]) * 0.18]);
        carve(g, seg, 2.2, { taper: 0.35, jitter: 0.2, seed: i0 + off });
      }
    }
    g.restore();
    // foam where the body breaks the surface: lobes and beads, growing with the rise
    if (rise > 0.02) {
      for (let x = 404, j = 0; x < FB.x1; j++) {
        const w = (12 + 22 * hash1d(j, 351)) * Math.min(1, rise * 1.4);
        const y = kunWaterline(x, phase) - 2;
        g.beginPath();
        g.ellipse(x + w / 2, y, w / 2, (3 + 4 * hash1d(j, 352)) * rise, 0, Math.PI, Math.PI * 2);
        g.fill();
        if (hash1d(j, 353) < 0.5) {
          g.beginPath();
          g.arc(x + w * hash1d(j, 354), y - 8 - 8 * hash1d(j, 355), 1.3 + 1.4 * hash1d(j, 356), 0, Math.PI * 2);
          g.fill();
        }
        x += w + 4 + 18 * hash1d(j, 357);
      }
    }
  });
}
function drawKunKey(g, pig, dy, phase) {
  g.save();
  clipAboveWater(g, phase);
  g.fillStyle = pig.key;
  carve(g, KUN_BACK.map(([x, y]) => [x, y + dy]), 2.8, { taper: 0.04, jitter: 0.3, seed: 41 });
  carve(g, KUN_FIN.map(([x, y]) => [x, y + dy]), 2.0, { taper: 0.1, seed: 42 });
  carve(g, KUN_FLIPPER.map(([x, y]) => [x, y + dy]), 1.8, { taper: 0.1, seed: 43 });
  carve(g, [[404, 440], [432, 444], [474, 446]].map(([x, y]) => [x, y + dy]), 1.8, { taper: 0.3, seed: 44 });
  carve(g, [[506, 362], [494, 392], [498, 428]].map(([x, y]) => [x, y + dy]), 1.6, { taper: 0.3, seed: 45 });
  g.strokeStyle = pig.key;
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(KUN_EYE.x, KUN_EYE.y + dy, KUN_EYE.r, 0, Math.PI * 2);
  g.stroke();
  g.beginPath();
  g.arc(KUN_EYE.x + 1.5, KUN_EYE.y + dy, 3.8, 0, Math.PI * 2);
  g.fill();
  g.restore();
}
/** The spout: a column widening into a crown of lobes, fingers arcing out and falling, droplets in clusters. */
function spoutGeometry(spout, dy) {
  const [bx, by0] = BLOW_A;
  const by = by0 + dy;
  const h = 236 * spout.grow * (1 - 0.75 * spout.fall);
  if (h < 2) return null;
  const top = by - h;
  const ph = spout.phase;
  const col = [];
  for (let s = 0; s <= 10; s++) {
    const q = s / 10;
    const hw = 6 + 20 * q * q + 2 * Math.sin(q * 9 + ph * 7);
    col.push([bx - hw, by - q * h]);
  }
  for (let s = 10; s >= 0; s--) {
    const q = s / 10;
    const hw = 6 + 20 * q * q + 2 * Math.sin(q * 8 - ph * 6);
    col.push([bx + hw, by - q * h]);
  }
  const lobes = [];
  for (let i = 0; i < 9; i++) {
    const a = Math.PI * (1.0 + i / 8);
    const rr = (11 + 6 * hash1d(i, 361)) * (0.6 + 0.4 * spout.grow);
    lobes.push([bx + Math.cos(a) * 34, top + 16 + Math.sin(a) * 18 + 2 * Math.sin(ph * 9 + i), rr]);
  }
  lobes.push([bx, top + 18, 20 * (0.6 + 0.4 * spout.grow)]);
  const fingers = [];
  for (let i = 0; i < 10; i++) {
    const side = i % 2 ? 1 : -1;
    const reach = (44 + 50 * hash1d(i, 362)) * spout.grow;
    const sag = spout.fall * 70;
    const x0 = bx + side * (16 + 5 * (i >> 1));
    const y0 = top + 4 + 3 * (i >> 1);
    const xe = x0 + side * reach, ye = y0 + 40 + sag * 1.4 + 6 * (i >> 1);
    const pts = [[x0, y0], [x0 + side * reach * 0.45, y0 - 22 + sag * 0.3], [x0 + side * reach * 0.9, y0 + 8 + sag],
      [xe, ye], [xe - side * 7, ye + 4], [xe - side * 8, ye - 3]];
    fingers.push({ pts, w: 6.5 - 0.8 * (i >> 1) });
  }
  const drops = [];
  for (let c = 0; c < 6; c++) {
    const side = c % 2 ? 1 : -1;
    const cx = bx + side * (70 + 40 * hash1d(c, 363)) * spout.grow;
    const cy = top + 30 + 50 * hash1d(c, 364) + spout.fall * 120;
    for (let j = 0; j < 7; j++) {
      const r = j === 0 ? 4.2 : j < 3 ? 2.4 : 1.2;
      drops.push([cx + (hash1d(c * 9 + j, 365) - 0.5) * 34, cy + (hash1d(c * 9 + j, 366) - 0.5) * 26, r]);
    }
  }
  return { col, lobes, fingers, drops };
}
function knockSpout(g, sp, outlineColor) {
  if (!sp) return;
  const shape = () => {
    g.beginPath();
    tracePts(g, sp.col);
    for (const [x, y, r] of sp.lobes) {
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, Math.PI * 2);
    }
  };
  // outline first (slightly larger), then cut the paper white inside it
  g.save();
  g.strokeStyle = outlineColor;
  g.fillStyle = outlineColor;
  g.lineWidth = 3;
  shape();
  g.stroke();
  for (const fgr of sp.fingers) carve(g, fgr.pts, fgr.w + 2.6, { taper: 0.4, jitter: 0.15, seed: 71 });
  for (const [x, y, r] of sp.drops) {
    g.beginPath();
    g.arc(x, y, r + 1.1, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  knock(g, () => {
    shape();
    g.fill();
    for (const fgr of sp.fingers) carve(g, fgr.pts, fgr.w, { taper: 0.4, jitter: 0.15, seed: 71 });
    for (const [x, y, r] of sp.drops) {
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    }
  });
}

// ---------------------------------------------------------------- static carving of each block
function paintStatic(env, g, sheet, set, block, pig) {
  if (block === 'key') {
    g.fillStyle = pig.key;
    g.strokeStyle = pig.key;
    // the picture border: a thick key line and a hairline just outside
    g.lineWidth = 2.6;
    g.strokeRect(FB.x0, FB.y0, FB.x1 - FB.x0, FB.y1 - FB.y0);
    g.lineWidth = 0.9;
    g.strokeRect(FB.x0 - 6, FB.y0 - 6, FB.x1 - FB.x0 + 12, FB.y1 - FB.y0 + 12);
    if (sheet === 'A') {
      g.globalAlpha = 0.45;
      carve(g, ISLE_A.slice(0, -1), 1.3, { taper: 0.1, seed: 81 });
      carve(g, HEADLAND_A.slice(1), 1.2, { taper: 0.1, seed: 82 });
      g.globalAlpha = 1;
      paintPine(g, pig, 'key');
      carve(g, ROCK_A.slice(0, -1), 2.6, { taper: 0.05, seed: 83 });
      for (const [a, b] of [[[60, 600], [104, 650]], [[150, 580], [176, 640]], [[220, 612], [236, 680]]]) {
        carve(g, [a, [(a[0] + b[0]) / 2 + 6, (a[1] + b[1]) / 2], b], 1.5, { seed: a[0] });
      }
      g.strokeStyle = pig.key;
      g.lineWidth = 1.8;
      g.strokeRect(DECK_A.x0, DECK_A.y, DECK_A.x1 - DECK_A.x0, DECK_A.h);
      for (const x of POSTS_A) {
        g.strokeRect(x - 8, DECK_A.y - 18, 16, 140);
        g.beginPath();
        g.moveTo(x - 8, DECK_A.y - 12);
        g.lineTo(x + 8, DECK_A.y - 12);
        g.stroke();
      }
    } else {
      g.globalAlpha = 0.45;
      carve(g, ISLE_B, 1.2, { taper: 0.1, seed: 84 });
      g.globalAlpha = 1;
    }
    return;
  }
  g.save();
  g.beginPath();
  g.rect(FB.x0, FB.y0, FB.x1 - FB.x0, FB.y1 - FB.y0);
  g.clip();
  const H = HORIZON[sheet];
  if (sheet === 'A') {
    if (block === 'blue') {
      bokashi(env, g, { yA: FB.y0 + 4, yB: 172, color: pig.skyBand, aA: 0.96, aB: 0, wander: 22, seed: 3, y0: FB.y0, ease: 0.85 });
      seaGround(env, g, pig, H);
      fillShape(g, ISLE_A, pig.seaFar, false);
    } else if (block === 'green') {
      fillShape(g, HEADLAND_A.concat([[540, 336], [18, 336]]), pig.grass, false);
      fillShape(g, ROCK_A, pig.rock, false);
      g.fillStyle = blend(pig.rock, pig.pine, 0.6);
      for (let i = 0; i < 26; i++) {
        g.beginPath();
        g.arc(40 + hash1d(i, 91) * 230, 580 + hash1d(i, 92) * 110, 2 + 3 * hash1d(i, 93), 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = pig.ochre;
      g.fillRect(DECK_A.x0, DECK_A.y, DECK_A.x1 - DECK_A.x0, DECK_A.h);
      g.fillStyle = pig.wood;
      for (const x of POSTS_A) g.fillRect(x - 8, DECK_A.y - 18, 16, 140);
      paintPine(g, pig, 'green');
    } else if (block === 'red') {
      bokashi(env, g, { yA: H + 2, yB: 176, color: pig.beniPale, aA: 0.88, aB: 0, wander: 26, seed: 5, y1: H + 12 });
      g.save();
      g.beginPath();
      g.rect(FB.x0, FB.y0, FB.x1 - FB.x0, H - FB.y0);
      g.clip();
      g.fillStyle = pig.beni;
      g.beginPath();
      g.arc(SUN_A.x, SUN_A.y, SUN_A.r, 0, Math.PI * 2);
      g.fill();
      g.restore();
    }
    // mist bands are unprinted paper in every colour block
    knock(g, () => MIST_A.forEach((m) => mistBand(g, m)));
  } else {
    if (block === 'blue') {
      g.fillStyle = pig.skyWash;
      g.fillRect(FB.x0, FB.y0, FB.x1 - FB.x0, H - FB.y0 + 2);
      if (set === 'day') {
        bokashi(env, g, { yA: FB.y0 + 4, yB: 214, color: pig.skyBand, aA: 1, aB: 0, wander: 24, seed: 7, y0: FB.y0, y1: H });
      } else {
        bokashi(env, g, { yA: FB.y0 + 4, yB: 236, color: pig.skyBand, aA: 1, aB: 0.12, wander: 24, seed: 8, y0: FB.y0, y1: H });
      }
      seaGround(env, g, pig, H);
      if (set === 'dusk') knock(g, () => { g.beginPath(); g.arc(MOON_B.x, MOON_B.y, MOON_B.r, 0, Math.PI * 2); g.fill(); });
    } else if (block === 'green') {
      fillShape(g, ISLE_B.concat([[262, 256], [64, 256]]), pig.grass, false);
    } else if (block === 'red') {
      if (set === 'day') {
        bokashi(env, g, { yA: H + 2, yB: 196, color: pig.beniPale, aA: 0.42, aB: 0, wander: 20, seed: 9, y1: H + 4 });
      } else {
        bokashi(env, g, { yA: H + 2, yB: 120, color: pig.beniPale, aA: 0.95, aB: 0, wander: 26, seed: 10, y1: H + 2 });
        bokashi(env, g, { yA: H, yB: H + 96, color: pig.beniPale, aA: 0.55, aB: 0, wander: 18, seed: 11, y0: H });
        fillShape(g, ISLE_B.concat([[262, 256], [64, 256]]), pig.grass, false);
        knock(g, () => { g.beginPath(); g.arc(MOON_B.x, MOON_B.y, MOON_B.r, 0, Math.PI * 2); g.fill(); });
      }
    }
  }
  g.restore();
}
function seaGround(env, g, pig, H) {
  g.fillStyle = pig.seaMid;
  g.fillRect(FB.x0, H, FB.x1 - FB.x0, FB.y1 - H);
  bokashi(env, g, { yA: H, yB: H + 170, color: pig.seaFar, aA: 1, aB: 0, wander: 18, seed: 12, y0: H });
  bokashi(env, g, { yA: FB.y1, yB: FB.y1 - 230, color: pig.seaDeep, aA: 0.85, aB: 0, wander: 22, seed: 13, y1: FB.y1 });
}
function paintPine(g, pig, block) {
  if (block === 'green') {
    g.fillStyle = pig.wood;
    carve(g, TRUNK_A, 26, { taper: 0.04, jitter: 0.18, seed: 101 });
    for (const pad of PADS_A) carve(g, [TRUNK_A[pad.from], [(TRUNK_A[pad.from][0] + pad.x) / 2, pad.y + 18], [pad.x, pad.y + 4]], 7, { taper: 0.2, seed: pad.x });
    for (const pad of PADS_A) {
      fillShape(g, padOutline(pad), pig.pine, false);
      fillShape(g, padOutline({ ...pad, w: pad.w * 0.78, h: pad.h * 0.42, y: pad.y - pad.h * 0.4 }), pig.pineLight, false);
    }
  } else {
    g.fillStyle = pig.key;
    const left = TRUNK_A.map(([x, y], i) => [x - 13 + i * 0.9, y]);
    const right = TRUNK_A.map(([x, y], i) => [x + 13 - i * 0.9, y]);
    carve(g, left, 2.2, { taper: 0.05, seed: 102 });
    carve(g, right, 2.2, { taper: 0.05, seed: 103 });
    for (let i = 0; i < 14; i++) {
      const k = 1 + Math.floor(hash1d(i, 104) * (TRUNK_A.length - 2));
      const [x, y] = TRUNK_A[k];
      carve(g, [[x - 8, y + 10 + i * 3], [x - 1, y + 4 + i * 3], [x + 7, y + 9 + i * 3]], 1.2, { taper: 0.4, seed: i });
    }
    for (const pad of PADS_A) {
      const [tx, ty] = TRUNK_A[pad.from];
      for (const side of [-3.6, 3.6]) {
        carve(g, [[tx, ty + side], [(tx + pad.x) / 2, pad.y + 18 + side], [pad.x, pad.y + 4 + side * 0.5]], 1.3, { taper: 0.25, seed: pad.x + side });
      }
    }
    for (const pad of PADS_A) {
      const bottom = [];
      for (let s = 0; s <= 10; s++) {
        const u = s / 10, e = 1 - (2 * u - 1) ** 2;
        bottom.push([pad.x - pad.w / 2 + u * pad.w, pad.y + pad.h * 0.14 * e]);
      }
      carve(g, bottom, 1.8, { taper: 0.12, jitter: 0.25, seed: pad.y });
      // needle rosettes: each tuft is a half-wheel of short cuts fanning up from a point inside the pad
      const n = Math.max(5, Math.round(pad.w / 16));
      g.strokeStyle = pig.key;
      g.lineWidth = 0.9;
      g.lineCap = 'round';
      g.beginPath();
      for (let j = 0; j < n; j++) {
        const u = (j + 0.5) / n, e = Math.max(0, 1 - (2 * u - 1) ** 2);
        const x = pad.x - pad.w / 2 + u * pad.w;
        const crown = pad.h * e ** 0.45;
        const fy = pad.y - crown * 0.3;
        const len = Math.max(5, crown * 0.62);
        for (let a = -1.3; a <= 1.31; a += 0.325) {
          g.moveTo(x + Math.sin(a) * 1.5, fy - Math.cos(a) * 1.5);
          g.lineTo(x + Math.sin(a) * len, fy - Math.cos(a) * len * 0.9);
        }
      }
      g.stroke();
    }
  }
}
/** Wave key lines stop where the rocks, the jetty and the pine stand in front of the sea. */
function knockForegroundA(g) {
  knock(g, () => {
    fillShape(g, ROCK_A, '#000', false);
    g.fillRect(DECK_A.x0 - 10, DECK_A.y - 20, DECK_A.x1 - DECK_A.x0 + 20, 200);
    carve(g, TRUNK_A, 30, { taper: 0.04, jitter: 0, seed: 101 });
    for (const pad of PADS_A) fillShape(g, padOutline(pad), '#000', false);
  });
}

/** A pine needle pad: nearly flat underside, a crown of needle tufts along the top (not a smooth dome). */
function padOutline(pad) {
  const n = Math.max(5, Math.round(pad.w / 16));
  const top = [], bottom = [];
  for (let s = 0; s <= 2 * n; s++) {
    const u = s / (2 * n), x = pad.x - pad.w / 2 + u * pad.w, e = Math.max(0, 1 - (2 * u - 1) ** 2);
    const crown = pad.h * e ** 0.45;
    top.push([x, pad.y - (s % 2 ? crown : crown * 0.82)]);
  }
  for (let s = 0; s <= 10; s++) {
    const u = s / 10, e = 1 - (2 * u - 1) ** 2;
    bottom.push([pad.x - pad.w / 2 + u * pad.w, pad.y + pad.h * 0.14 * e]);
  }
  return [...top, ...bottom.reverse()];
}

// ---------------------------------------------------------------- moving parts cut into each block
function paintDynamic(env, g, sheet, set, block, pig, st, layer) {
  const rows = sheet === 'A' ? ROWS_A : ROWS_B;
  const tw = st.waterT;
  const boat = st.boats[sheet];
  const scale = sheet === 'A' ? 1 : 0.8;
  const kunDy = (1 - st.kun.rise) * KUN_DROP + st.kun.bob;
  const backRows = sheet === 'B' ? rows.filter((r) => r.y < KUN_WATER) : rows;
  const frontRows = sheet === 'B' ? rows.filter((r) => r.y >= KUN_WATER) : [];
  const waves = (r) => rowWaves(r, rowPhase(r, tw));
  const showKun = sheet === 'B' && st.kun.rise > 0;
  if (block === 'blue' && layer === 'under') {
    for (const r of backRows) {
      const w = waves(r);
      drawRowBand(g, r, w, r.i % 2 ? pig.rowB : pig.rowA);
      knockRowFoam(g, r, w);
    }
    if (showKun) {
      drawKunBody(g, pig, kunDy, tw);
      knockKunWhites(g, kunDy, st.kun.rise, tw);
    }
    for (const r of frontRows) {
      const w = waves(r);
      drawRowBand(g, r, w, r.i % 2 ? pig.rowB : pig.rowA);
      knockRowFoam(g, r, w);
    }
    drawBoat(g, 'cloth', boat, pig, scale, set);
    if (sheet === 'B' && set === 'day') knockSpout(g, spoutGeometry(st.spout, kunDy), pig.seaMid);
  } else if (block === 'green' && layer === 'over') {
    drawBoat(g, 'hull', boat, pig, scale, set);
  } else if (block === 'red' && layer === 'over') {
    if (set === 'dusk') drawBoat(g, 'hull', boat, pig, scale, set);
    drawBoat(g, 'skin', boat, pig, scale, set);
    drawBoat(g, 'accent', boat, pig, scale, set);
  } else if (block === 'key' && layer === 'under') {
    g.fillStyle = pig.key;
    for (const r of backRows) drawRowKey(g, r, waves(r));
    if (sheet === 'A') knockForegroundA(g);
    if (showKun) {
      knock(g, () => { g.save(); clipAboveWater(g, tw); fillShape(g, kunOutline(kunDy), '#000', false); g.restore(); });
      drawKunKey(g, pig, kunDy, tw);
      g.fillStyle = pig.key;
    }
    for (const r of frontRows) drawRowKey(g, r, waves(r));
    knock(g, () => drawBoat(g, 'hull', boat, { ...pig, hull: '#000', wood: '#000' }, scale, set));
  } else if (block === 'key' && layer === 'over') {
    drawBoat(g, 'key', boat, pig, scale, set);
    const flock = sheet === 'A' ? st.gulls : set === 'day' && st.frame < 170 ? st.birds : [];
    for (const b of flock) drawBird(g, b, sheet === 'A' ? 9 : 11, pig.key);
  }
}

// ---------------------------------------------------------------- cartouche, seal, subtitle
const CART = Object.freeze({ x: 1156, y: 48, w: 66, h: 214, tab: 64 });
const SEAL = Object.freeze({ x: 1167, y: 276, s: 44 });

function numeralStrokes(n, cx, cy, size) {
  const rows = { 1: [[0, 1]], 2: [[-0.32, 0.72], [0.34, 1]], 3: [[-0.5, 0.8], [0, 0.62], [0.5, 1]] }[n] ?? [];
  return rows.map(([dy, len]) => {
    const hw = size * 0.5 * len;
    const y = cy + dy * size;
    return [[cx - hw, y + 1.5], [cx, y - 0.6], [cx + hw, y - 1.8]];
  });
}
/** Seal: red block with chipped edges and a carved fish over two wave lines, cut to paper. */
function drawSeal(g, x, y, s, pig, alpha = 1, scale = 1) {
  if (alpha <= 0) return;
  g.save();
  g.globalAlpha = alpha;
  g.translate(x + s / 2, y + s / 2);
  g.scale(scale, scale);
  const edge = [];
  const n = 36;
  for (let i = 0; i < n; i++) {
    const u = i / n;
    const side = Math.floor(u * 4), q = u * 4 - side;
    const chip = (hash1d(i, 501) - 0.5) * s * 0.05 - (hash1d(i, 502) < 0.15 ? s * 0.05 : 0);
    const h = s / 2 + chip;
    const pt = [[-h + q * s, -h], [h, -h + q * s], [h - q * s, h], [-h, h - q * s]][side];
    edge.push(pt);
  }
  fillShape(g, edge, pig.beni, false);
  g.fillStyle = pig.paper;
  const k = s / 44;
  g.save();
  g.scale(k, k);
  carve(g, [[-14, -4], [-4, -12], [8, -10], [14, -4], [8, 2], [-4, 2], [-14, -4]], 3, { closed: true, jitter: 0.15, seed: 503, smooth: false });
  carve(g, [[14, -4], [19, -10]], 2.6, { taper: 0, seed: 504 });
  carve(g, [[14, -4], [19, 1]], 2.6, { taper: 0, seed: 505 });
  g.beginPath();
  g.arc(-8, -6, 1.6, 0, Math.PI * 2);
  g.fill();
  for (const yy of [8, 14]) carve(g, [[-16, yy], [-8, yy - 4], [0, yy], [8, yy - 4], [16, yy]], 2.2, { taper: 0.15, seed: 506 + yy });
  g.restore();
  g.restore();
}
function drawCartouche(g, cart, pig, sealState) {
  if (cart.alpha > 0) {
    g.save();
    g.globalAlpha = cart.alpha;
    g.translate(0, cart.dy);
    const { x, y, w, h, tab } = CART;
    g.fillStyle = blend(pig.paper, '#fff8e2', 0.45);
    g.fillRect(x, y, w, h);
    g.fillStyle = pig.beniPale;
    g.fillRect(x + 5, y + 5, w - 10, tab - 5);
    g.strokeStyle = pig.key;
    g.lineWidth = 2.4;
    g.strokeRect(x, y, w, h);
    g.lineWidth = 0.9;
    g.strokeRect(x + 5, y + 5, w - 10, h - 10);
    g.beginPath();
    g.moveTo(x + 5, y + tab);
    g.lineTo(x + w - 5, y + tab);
    g.stroke();
    g.fillStyle = pig.key;
    for (const stroke of numeralStrokes(cart.numeral, x + w / 2, y + tab / 2 + 2, 30)) {
      carve(g, stroke, 4.6, { taper: 0.32, jitter: 0.12, seed: 600 + cart.numeral });
    }
    const F = FACES.title;
    g.font = `${F.weight} 44px "${F.family}"`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const chars = Array.from(TITLE_TEXT);
    chars.forEach((ch, i) => g.fillText(ch, x + w / 2, y + tab + 44 + i * 52));
    g.restore();
  }
  drawSeal(g, SEAL.x, SEAL.y, SEAL.s, pig, sealState.alpha, sealState.scale);
}
function drawSubtitle(g, sub, pig) {
  if (!sub || sub.alpha <= 0) return;
  const F = FACES.subtitle;
  const size = 32, track = 0.28 * size;
  g.save();
  g.font = `${F.weight} ${size}px "${F.family}"`;
  const chars = Array.from(sub.text);
  const adv = chars.map((c) => g.measureText(c).width);
  const textW = adv.reduce((a, b) => a + b, 0) + track * (chars.length - 1);
  const w = Math.round(textW + 116), h = 62;
  const x = Math.round((SHEET_W - w) / 2), y = SHEET_H - h - 42;
  g.globalAlpha = sub.alpha;
  g.beginPath();
  g.rect(x - 4, y - 4, (w + 8) * sub.reveal, h + 8);
  g.clip();
  g.fillStyle = blend(pig.paper, '#fff8e2', 0.45);
  g.fillRect(x, y, w, h);
  g.strokeStyle = pig.key;
  g.lineWidth = 2.4;
  g.strokeRect(x, y, w, h);
  g.lineWidth = 0.9;
  g.strokeRect(x + 5, y + 5, w - 10, h - 10);
  drawSeal(g, x + 14, y + 17, 28, pig);
  g.fillStyle = pig.key;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  let cx = x + 66;
  chars.forEach((c, i) => {
    g.fillText(c, cx, y + h / 2 + 1);
    cx += adv[i] + track;
  });
  g.restore();
}

// ---------------------------------------------------------------- per-frame composite
const LAYERS = Object.freeze({ key: ['under', 'static', 'over'], blue: ['static', 'under'], green: ['static', 'over'], red: ['static', 'over'] });

function composeBlock(env, sheet, set, block, pig, st, grainAmount) {
  const { temp, tex } = env;
  const tg = ctx2d(temp);
  tg.save();
  tg.setTransform(1, 0, 0, 1, 0, 0);
  tg.globalCompositeOperation = 'source-over';
  tg.globalAlpha = 1;
  tg.clearRect(0, 0, SHEET_W, SHEET_H);
  if (block !== 'key') {
    tg.beginPath();
    tg.rect(FB.x0, FB.y0, FB.x1 - FB.x0, FB.y1 - FB.y0);
    tg.clip();
  }
  for (const layer of LAYERS[block]) {
    if (layer === 'static') {
      tg.drawImage(staticCanvas(env, sheet, set, block, pig), 0, 0);
    } else {
      tg.save();
      if (block === 'key') {
        tg.beginPath();
        tg.rect(FB.x0, FB.y0, FB.x1 - FB.x0, FB.y1 - FB.y0);
        tg.clip();
      }
      paintDynamic(env, tg, sheet, set, block, pig, st, layer);
      tg.restore();
    }
  }
  // print texture, anchored to the sheet (each block sees the grain at its own offset)
  const gx = { key: 0, blue: -37, green: 53, red: 19 }[block];
  if (block !== 'key' && grainAmount > 0) {
    tg.globalCompositeOperation = 'source-atop';
    tg.globalAlpha = clamp(0.16 * grainAmount, 0, 1);
    tg.drawImage(tex.grain, gx, 0);
    tg.drawImage(tex.grain, gx + (gx < 0 ? SHEET_W : -SHEET_W), 0);
    tg.globalCompositeOperation = 'destination-out';
    tg.globalAlpha = clamp(0.3 * grainAmount, 0, 1);
    tg.drawImage(tex.baren, gx * 2, 0);
    tg.drawImage(tex.baren, gx * 2 + (gx < 0 ? SHEET_W : -SHEET_W), 0);
  }
  if (grainAmount > 0) {
    tg.globalCompositeOperation = 'destination-out';
    tg.globalAlpha = clamp((block === 'key' ? 0.12 : 0.26) * grainAmount, 0, 1);
    tg.drawImage(tex.speck, 0, 0);
  }
  tg.restore();
  return temp;
}
function staticCanvas(env, sheet, set, block, pig) {
  const key = `${sheet}:${set}:${block}`;
  if (!env.statics.has(key)) {
    const c = makeCanvas(env.g, SHEET_W, SHEET_H);
    const cg = ctx2d(c);
    paintStatic(env, cg, sheet, set, block, pig);
    env.statics.set(key, c);
  }
  return env.statics.get(key);
}

/** Lay one composed block onto the sheet: partial sweeps go through the reveal mask; ink stays slightly translucent. */
function printBlock(env, g, entry, pig, st, grainAmount) {
  if (entry.p <= 0 || entry.out >= 1) return;
  const c = composeBlock(env, entry.sheet, entry.set, entry.block, pig, st, grainAmount);
  const cg = ctx2d(c);
  if (entry.p < 1) {
    cg.save();
    cg.setTransform(1, 0, 0, 1, 0, 0);
    cg.globalCompositeOperation = 'destination-in';
    cg.drawImage(maskCanvas(env, entry.p), 0, 0, SHEET_W, SHEET_H);
    cg.restore();
  }
  if (entry.out > 0) {
    cg.save();
    cg.setTransform(1, 0, 0, 1, 0, 0);
    cg.globalCompositeOperation = 'destination-out';
    cg.drawImage(maskCanvas(env, entry.out), 0, 0, SHEET_W, SHEET_H);
    cg.restore();
  }
  g.globalAlpha = entry.block === 'key' ? 1 : PIGMENT_ALPHA;
  g.drawImage(c, entry.off[0], entry.off[1]);
  g.globalAlpha = 1;
}

// ---------------------------------------------------------------- pixel filter: any frame → woodblock print
const FIELD_CACHE = new Map();
function grainField(w, h) {
  const key = `${w}x${h}`;
  if (FIELD_CACHE.has(key)) return FIELD_CACHE.get(key);
  const f = new Float32Array(w * h);
  const sx = SHEET_W / w, sy = SHEET_H / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const X = x * sx, Y = y * sy;
      const u = Y * 0.0425 + fbm2d(X / 480, Y / 68, { octaves: 3, seed: 29 }) * 3.4;
      const dd = Math.abs(u - Math.floor(u) - 0.5) * 2;
      f[y * w + x] = (dd > 0.86 ? 0.8 : 0) + 0.26 * (0.5 + 0.5 * Math.sin(u * 0.75));
    }
  }
  FIELD_CACHE.set(key, f);
  return f;
}
const GROUP_OF = Object.freeze({
  seaFar: 'blue', seaMid: 'blue', seaNear: 'blue', seaDeep: 'blue',
  grass: 'green', pine: 'green', ochre: 'green', wood: 'green',
  beniPale: 'red', beni: 'red', skin: 'red',
});
/**
 * Re-print an RGBA frame: every pixel takes the nearest pigment of the impression (pale tones become bare
 * paper), each colour group is read through its own register offset, a sumi key line is cut where tone
 * breaks hard, and the colour gets woodgrain, sesame specks and paper fibre.
 */
export function woodblockPrint(rgba, w, h, { pig, registerPx = 1.6, grainAmount = 1, keyThreshold = 0.16 }) {
  const paper = parseHexColor(pig.paper), key = parseHexColor(pig.key);
  const inks = Object.keys(GROUP_OF).map((role) => ({ rgb: parseHexColor(pig[role]), group: GROUP_OF[role] }));
  const paperL = rgbLuma(...paper);
  const n = w * h;
  const lum = new Float32Array(n);
  const pick = new Int8Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    lum[i] = rgbLuma(r, g, b);
    if (lum[i] > paperL - 0.06) { pick[i] = -1; continue; }
    let best = 0, bd = Infinity;
    for (let k = 0; k < inks.length; k++) {
      const c = inks[k].rgb;
      const dr = r - c[0], dg = g - c[1], db = b - c[2];
      const d = 0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db;
      if (d < bd) { bd = d; best = k; }
    }
    pick[i] = best;
  }
  const s = h / SHEET_H;
  const off = Object.fromEntries(['blue', 'green', 'red'].map((gname) => [gname,
    REG_DIR[gname].map((v) => Math.round(v * registerPx * Math.max(1, s)))]));
  const grain = grainField(w, h);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      let c = paper;
      let isInk = false;
      for (const gname of ['blue', 'green', 'red']) {
        const sx = clamp(x - off[gname][0], 0, w - 1), sy = clamp(y - off[gname][1], 0, h - 1);
        const k = pick[sy * w + sx];
        if (k >= 0 && inks[k].group === gname) { c = inks[k].rgb; isInk = true; }
      }
      let r = c[0], g = c[1], b = c[2];
      if (isInk) {
        const dark = 1 - 0.13 * grainAmount * grain[i];
        r *= dark; g *= dark; b *= dark;
        if (hash2d(x, y, 53) < 0.03 * grainAmount) {
          r += (paper[0] - r) * 0.6; g += (paper[1] - g) * 0.6; b += (paper[2] - b) * 0.6;
        }
      } else {
        const fib = (hash2d(x >> 1, y, 73) - 0.5) * 6 * grainAmount;
        r += fib; g += fib; b += fib;
      }
      // key line: a hard tone break cut in sumi
      if (x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        const gx = lum[i + 1] - lum[i - 1], gy = lum[i + w] - lum[i - w];
        if (Math.hypot(gx, gy) > keyThreshold) { r = key[0]; g = key[1]; b = key[2]; }
      }
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- card entry
export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let env = null;

  function ensureEnv(g, p) {
    const key = `${p.paperColor}|${p.keyColor}|${p.blueColor}|${p.beniColor}`;
    if (env && env.key === key) return env;
    env = { key, g, statics: new Map() };
    env.tex = buildTextures(env, p);
    env.temp = makeCanvas(g, SHEET_W, SHEET_H);
    env.mask = makeCanvas(g, MASK_W, MASK_H);
    env.maskImg = ctx2d(env.mask).createImageData(MASK_W, MASK_H);
    env.field = buildRevealField();
    return env;
  }

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const E = ensureEnv(g, p);
    const k = W / SHEET_W;
    const cam = st.camera;
    const pigs = { day: pigmentSet(p, 'day'), dusk: pigmentSet(p, 'dusk') };

    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = blend(p.paperColor, '#7d5f3c', 0.36);
    g.fillRect(0, 0, W, H);

    for (const sheet of ['A', 'B']) {
      const s = k * cam.zoom;
      const ox = W / 2 + (SHEET_LEFT[sheet] - cam.cx) * s;
      const oy = H / 2 + (0 - cam.cy) * s;
      if (ox > W || ox + SHEET_W * s < 0) continue;
      g.setTransform(s, 0, 0, s, ox, oy);
      g.fillStyle = 'rgba(40,28,16,0.28)';
      g.fillRect(5, 6, SHEET_W, SHEET_H);
      g.drawImage(E.tex.paper, 0, 0);
      g.save();
      g.beginPath();
      g.rect(0, 0, SHEET_W, SHEET_H);
      g.clip();
      const entries = st.blocks.filter((b) => b.sheet === sheet);
      // z-order: colour blocks under the key block; within colours blue, green, red
      for (const name of ['blue', 'green', 'red', 'key']) {
        for (const e of entries) {
          if (e.block === name) printBlock(E, g, e, pigs[e.set], st, p.grainAmount);
        }
      }
      g.globalAlpha = 0.1;
      g.drawImage(E.tex.fibre, 0, 0);
      g.globalAlpha = 1;
      drawCartouche(g, st.cartouches[sheet], pigs.day, st.seals[sheet]);
      g.restore();
    }

    g.setTransform(k, 0, 0, k, 0, 0);
    drawSubtitle(g, st.subtitle, pigs.day);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const p = lastState.params;
    return woodblockPrint(rgba, w, h, {
      pig: pigmentSet(p, lastState.impression),
      registerPx: p.registerPx,
      grainAmount: p.grainAmount,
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
      lastState = null;
      applied = false;
      env = null;
    },
  };
}
