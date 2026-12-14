// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 caption-news 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/caption-news/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/subtitle-bar-bulletin comp. Code-drawn "footage" plates (a dusk sea with a buoy, a shadow under the surface,
// night boats in two panels, a back breaking the water) go through one news grade and a bottom veil; the bulletin
// layer sits on top: channel bug, source tag, footage credit, the frame-4 number hook, chunk-slammed captions with
// one keyword block, freeze brackets with a timecode, the two-column reply ledger and a circle callout.
// object.process() is the same grade + veil + grain as a pixel filter for any RGBA frame.
// Chinese and figures come only from the repo font subsets; every Latin line is drawn by the stroke font below,
// which throws on a missing glyph instead of falling back to a system font.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { ASPECT, CARD_ID, CHROME, evaluate, KUN_HUMP, KUN_SHADOW, kunShadowPose, PARAMS_SPEC } from './evaluate.mjs';

const INK = '#101012';
const IVORY = '#F6F3EA';
const MUTED = '#8E8A80';
const INK_RGB = [16 / 255, 16 / 255, 18 / 255];

/** The only three families this card may name; the selftest checks every drawn glyph against fonts/. */
export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', figures: 'Barlow' });
const SANS = (px) => `900 ${px}px "${FONT_FAMILIES.sans}"`;
const BRUSH = (px) => `400 ${px}px "${FONT_FAMILIES.brush}"`;
const FIG = (px) => `500 ${px}px "${FONT_FAMILIES.figures}"`;

/** Plates are painted at 0.625x and scaled up, like footage prepared at display size. */
export const PLATE_SIZE = Object.freeze([800, 450]);

// ---------------------------------------------------------------------------------------------------------------
// Stroke font: a geometric monoline Latin drawn as polylines. Units: cap height 7, x-height 5, descender -2.4.

function arcPts(cx, cy, rx, ry, a0, a1) {
  const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / 12));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + (a1 - a0) * (i / n)) * Math.PI) / 180;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}
const P = (...v) => {
  const pts = [];
  for (let i = 0; i < v.length; i += 2) pts.push([v[i], v[i + 1]]);
  return pts;
};
const J = (...parts) => parts.flat();
const dot = (x, y) => P(x, y, x, y + 0.05);

function buildStrokeGlyphs() {
  const bowl = arcPts(2.5, 2.5, 2.5, 2.5, 0, 360);
  const g = {
    a: [5, bowl, P(5, 5, 5, 0)],
    b: [5, P(0, 7.4, 0, 0), bowl],
    c: [4.7, arcPts(2.5, 2.5, 2.5, 2.5, 42, 318)],
    d: [5, bowl, P(5, 7.4, 5, 0)],
    e: [5, J(P(0.1, 2.5, 5, 2.5), arcPts(2.5, 2.5, 2.5, 2.5, 0, 318))],
    f: [3.2, J(P(1.2, 0, 1.2, 5.6), arcPts(2.9, 5.6, 1.7, 1.6, 180, 55)), P(0, 5, 3, 5)],
    g: [5, bowl, J(P(5, 5, 5, -0.4), arcPts(2.5, -0.4, 2.5, 2, 0, -155))],
    h: [4.6, P(0, 7.4, 0, 0), J(arcPts(2.3, 2.7, 2.3, 2.3, 180, 0), P(4.6, 2.7, 4.6, 0))],
    i: [0, P(0, 0, 0, 5), dot(0, 6.6)],
    j: [1.2, J(P(1.2, 5, 1.2, -1), arcPts(-0.2, -1, 1.4, 1.4, 0, -130)), dot(1.2, 6.6)],
    k: [4.3, P(0, 7.4, 0, 0), P(4, 5, 0, 1.7), P(1.5, 2.8, 4.3, 0)],
    l: [0, P(0, 7.4, 0, 0)],
    m: [7, P(0, 5, 0, 0), J(arcPts(1.75, 3.25, 1.75, 1.75, 180, 0), P(3.5, 3.25, 3.5, 0)),
      J(arcPts(5.25, 3.25, 1.75, 1.75, 180, 0), P(7, 3.25, 7, 0))],
    n: [4.6, P(0, 5, 0, 0), J(arcPts(2.3, 2.7, 2.3, 2.3, 180, 0), P(4.6, 2.7, 4.6, 0))],
    o: [5, bowl],
    p: [5, P(0, 5, 0, -2.4), bowl],
    q: [5, bowl, P(5, 5, 5, -2.4)],
    r: [3, P(0, 5, 0, 0), arcPts(2.4, 2.6, 2.4, 2.4, 180, 62)],
    s: [4, J(arcPts(2, 3.75, 2, 1.25, 25, 270), arcPts(2, 1.25, 2, 1.25, 90, -155))],
    t: [3, J(P(1.2, 6.6, 1.2, 1), arcPts(2.4, 1, 1.2, 1, 180, 270)), P(0, 5, 2.8, 5)],
    u: [4.6, J(P(0, 5, 0, 2.3), arcPts(2.3, 2.3, 2.3, 2.3, 180, 360)), P(4.6, 5, 4.6, 0)],
    v: [4.6, P(0, 5, 2.3, 0, 4.6, 5)],
    w: [6.6, P(0, 5, 1.65, 0, 3.3, 5, 4.95, 0, 6.6, 5)],
    x: [4.4, P(0, 5, 4.4, 0), P(0, 0, 4.4, 5)],
    y: [4.6, P(0, 5, 2.3, 0), P(4.6, 5, 1.1, -2.4)],
    z: [4.2, P(0, 5, 4.2, 5, 0, 0, 4.2, 0)],
    A: [5.6, P(0, 0, 2.8, 7, 5.6, 0), P(1.05, 2.6, 4.55, 2.6)],
    B: [4.8, P(0, 0, 0, 7), J(P(0, 7, 2.6, 7), arcPts(2.6, 5.3, 1.7, 1.7, 90, -90), P(2.6, 3.6, 0, 3.6)),
      J(P(0, 3.6, 2.8, 3.6), arcPts(2.8, 1.8, 1.95, 1.8, 90, -90), P(2.8, 0, 0, 0))],
    C: [6.2, arcPts(3.5, 3.5, 3.5, 3.5, 45, 315)],
    D: [5.6, J(P(0, 0, 0, 7, 2.1, 7), arcPts(2.1, 3.5, 3.5, 3.5, 90, -90), P(2.1, 0, 0, 0))],
    E: [4.4, P(4.4, 7, 0, 7, 0, 0, 4.4, 0), P(0, 3.6, 3.6, 3.6)],
    F: [4.3, P(4.3, 7, 0, 7, 0, 0), P(0, 3.6, 3.6, 3.6)],
    G: [7, J(arcPts(3.5, 3.5, 3.5, 3.5, 45, 360), P(7, 3.5, 4, 3.5))],
    H: [5, P(0, 0, 0, 7), P(5, 0, 5, 7), P(0, 3.6, 5, 3.6)],
    I: [0, P(0, 0, 0, 7)],
    J: [3.6, J(P(3.6, 7, 3.6, 1.8), arcPts(1.8, 1.8, 1.8, 1.8, 0, -180))],
    K: [4.8, P(0, 0, 0, 7), P(4.6, 7, 0, 2.3), P(1.6, 3.9, 4.8, 0)],
    L: [4, P(0, 7, 0, 0, 4, 0)],
    M: [6.2, P(0, 0, 0, 7, 3.1, 1.4, 6.2, 7, 6.2, 0)],
    N: [5.2, P(0, 0, 0, 7, 5.2, 0, 5.2, 7)],
    O: [7.2, arcPts(3.6, 3.5, 3.6, 3.5, 0, 360)],
    P: [4.7, P(0, 0, 0, 7), J(P(0, 7, 2.7, 7), arcPts(2.7, 5.05, 1.95, 1.95, 90, -90), P(2.7, 3.1, 0, 3.1))],
    Q: [7.2, arcPts(3.6, 3.5, 3.6, 3.5, 0, 360), P(4.6, 1.6, 7.4, -0.7)],
    R: [4.9, P(0, 0, 0, 7), J(P(0, 7, 2.7, 7), arcPts(2.7, 5.05, 1.95, 1.95, 90, -90), P(2.7, 3.1, 0, 3.1)),
      P(2.3, 3.1, 4.9, 0)],
    S: [4.8, J(arcPts(2.4, 5.25, 2.3, 1.75, 28, 270), arcPts(2.4, 1.75, 2.4, 1.75, 90, -152))],
    T: [5.2, P(0, 7, 5.2, 7), P(2.6, 7, 2.6, 0)],
    U: [5.2, J(P(0, 7, 0, 2.6), arcPts(2.6, 2.6, 2.6, 2.6, 180, 360), P(5.2, 2.6, 5.2, 7))],
    V: [5.6, P(0, 7, 2.8, 0, 5.6, 7)],
    W: [7.8, P(0, 7, 1.95, 0, 3.9, 7, 5.85, 0, 7.8, 7)],
    X: [5.2, P(0, 7, 5.2, 0), P(0, 0, 5.2, 7)],
    Y: [5.4, P(0, 7, 2.7, 3.3, 5.4, 7), P(2.7, 3.3, 2.7, 0)],
    Z: [5, P(0, 7, 5, 7, 0, 0, 5, 0)],
    0: [4.8, arcPts(2.4, 3.5, 2.4, 3.5, 0, 360)],
    1: [2.4, P(0, 5.6, 2, 7, 2, 0)],
    2: [4.6, J(arcPts(2.3, 4.8, 2.2, 2.2, 158, -28), P(0, 0, 4.6, 0))],
    3: [4.6, J(arcPts(2.2, 5.3, 2.1, 1.7, 152, -90), arcPts(2.3, 1.8, 2.3, 1.8, 90, -152))],
    4: [4.8, P(3.5, 0, 3.5, 7, 0, 2.1, 4.8, 2.1)],
    5: [4.6, J(P(4.2, 7, 0.7, 7, 0.45, 3.9), arcPts(2.3, 2.3, 2.3, 2.2, 125, -145))],
    6: [4.7, arcPts(2.35, 2.3, 2.35, 2.3, 0, 360), P(3.6, 7, 0.45, 3.1)],
    7: [4.6, P(0, 7, 4.6, 7, 1.3, 0)],
    8: [4.6, arcPts(2.3, 5.3, 1.9, 1.7, 0, 360), arcPts(2.3, 1.8, 2.3, 1.8, 0, 360)],
    9: [4.7, arcPts(2.35, 4.7, 2.35, 2.3, 0, 360), P(4.25, 3.9, 1.1, 0)],
    '.': [0, dot(0, 0)],
    ',': [0.6, P(0.6, 0.3, 0, -1.3)],
    ':': [0, dot(0, 0), dot(0, 4.2)],
    '·': [0, dot(0, 3)],
    '-': [2.6, P(0, 2.9, 2.6, 2.9)],
    '/': [3, P(0, -0.6, 3, 7.4)],
    "'": [0, P(0, 7, 0, 5.4)],
  };
  const map = new Map();
  for (const [ch, [w, ...strokes]] of Object.entries(g)) map.set(ch, Object.freeze({ w, strokes }));
  return map;
}

export const STROKE_GLYPHS = buildStrokeGlyphs();
const TRACK = 1.55;
const SPACE = 3.2;

function glyphOf(ch, text) {
  const g = STROKE_GLYPHS.get(ch);
  if (!g) throw new Error(`${CARD_ID}: stroke font has no glyph for "${ch}" in "${text}"; add it instead of using a system font`);
  return g;
}

export function latinWidth(text, capPx) {
  const u = capPx / 7;
  let w = 0;
  let glyphs = 0;
  for (const ch of text) {
    if (ch === ' ') {
      w += SPACE * u;
      continue;
    }
    w += (glyphOf(ch, text).w + TRACK) * u;
    glyphs++;
  }
  return glyphs ? w - TRACK * u : w;
}

function drawLatin(ctx, text, x, baseline, capPx, color, { weight = 0.12, align = 'left' } = {}) {
  const u = capPx / 7;
  const total = latinWidth(text, capPx);
  let pen = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  ctx.beginPath();
  for (const ch of text) {
    if (ch === ' ') {
      pen += SPACE * u;
      continue;
    }
    const g = glyphOf(ch, text);
    for (const stroke of g.strokes) {
      for (let i = 0; i < stroke.length; i++) {
        const px = pen + stroke[i][0] * u;
        const py = baseline - stroke[i][1] * u;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
    }
    pen += (g.w + TRACK) * u;
  }
  ctx.lineWidth = capPx * weight;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  ctx.stroke();
  return total;
}

// ---------------------------------------------------------------------------------------------------------------
// Type helpers for the font subsets.

/** Figures in fixed cells so a rolling counter never jitters; a same-colour stroke thickens Barlow 500. */
function drawFigures(ctx, text, x, baseline, px, color, align = 'left') {
  ctx.font = FIG(px);
  const cell = ctx.measureText('0').width;
  const widthOf = (ch) => (ch >= '0' && ch <= '9' ? cell : ctx.measureText(ch).width);
  let total = 0;
  for (const ch of text) total += widthOf(ch);
  let pen = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = px * 0.045;
  ctx.lineJoin = 'round';
  for (const ch of text) {
    const w = widthOf(ch);
    if (ch !== ' ') {
      ctx.strokeText(ch, pen + w / 2, baseline);
      ctx.fillText(ch, pen + w / 2, baseline);
    }
    pen += w;
  }
  return total;
}

function figuresWidth(ctx, text, px) {
  ctx.font = FIG(px);
  const cell = ctx.measureText('0').width;
  let total = 0;
  for (const ch of text) total += ch >= '0' && ch <= '9' ? cell : ctx.measureText(ch).width;
  return total;
}

function sansWidth(ctx, text, px) {
  ctx.font = SANS(px);
  return ctx.measureText(text).width;
}

function drawSans(ctx, text, x, baseline, px, color, align = 'left') {
  ctx.font = SANS(px);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, baseline);
}

function softShadow(ctx, S, blur = 13, alpha = 0.6) {
  ctx.shadowColor = `rgba(0,0,0,${alpha})`;
  ctx.shadowBlur = blur * S;
  ctx.shadowOffsetY = 3 * S;
}

function noShadow(ctx) {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Plate painters. Each writes linear-ish display RGB (0..1+) into out for scene coords (u, v in frame fractions).

const smooth01 = (x) => {
  const c = x <= 0 ? 0 : x >= 1 ? 1 : x;
  return c * c * (3 - 2 * c);
};

function fbm(x, y, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2d(x, y, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    x = x * 2.03 + 17.1;
    y = y * 2.03 - 9.4;
  }
  return sum / norm;
}

function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const t = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1);
  const dx = px - ax - vx * t;
  const dy = py - ay - vy * t;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Open sea at the horizon: wave height field seen in perspective (z 0 at horizon, 1 at frame bottom). */
function seaField(u, z, t, aspect, seed) {
  const pers = 1 / (z + 0.03);
  const wx = (u - 0.5) * aspect * pers * 0.8;
  const wy = pers * 0.6;
  const swell = fbm(wx * 0.9 + t * 0.05, wy * 0.45 + t * 0.32, 3, seed);
  const chop = valueNoise2d(wx * 4.2 - t * 0.3, wy * 2.1 + t * 1.3, seed + 7);
  return swell * 0.65 + chop * 0.35;
}

/** Side view of a small boat; returns true when the pixel hit the boat or one of its lights / reflections. */
function boatSide(u, v, t, aspect, boat, lit, out) {
  const s = boat.s;
  const bob = Math.sin(t * 1.4 + boat.phase) * 0.002 * s;
  const bx = ((u - boat.u) * aspect) / s;
  const by = (v - boat.v - bob) / s;
  if (bx < -0.075 || bx > 0.075 || by < -0.12 || by > (lit ? 0.17 : 0.01)) return false;
  const topEdge = -0.02 - Math.max(0, bx - 0.02) * 0.25;
  const half = 0.05 - (by + 0.02) * 0.5;
  const inHull = by <= 0 && by >= topEdge && Math.abs(bx) < half;
  const inCabin = bx >= -0.03 && bx <= 0 && by >= -0.046 && by < -0.02;
  const inMast = Math.abs(bx + 0.005) < 0.0018 && by >= -0.095 && by < -0.046;
  const mastLight = Math.hypot(bx + 0.005, by + 0.098);
  if (lit) {
    const glow = Math.exp(-(mastLight * mastLight) / 0.00008);
    if (by > 0) {
      // reflections of the window and the masthead light, broken up by ripples
      const ripple = valueNoise2d(u * 60, v * 260 + t * 2.4, 31) > 0.42 ? 1 : 0;
      const fall = Math.pow(1 - by / 0.17, 1.5);
      const wWin = 0.009 * (1 + by * 9);
      const r1 = Math.abs(bx + 0.016) < wWin ? 0.55 : 0;
      const r2 = Math.abs(bx + 0.005) < wWin * 0.6 ? 0.35 : 0;
      const k = (r1 + r2) * fall * ripple;
      if (k <= 0) return false;
      out[0] += k * 1.0;
      out[1] += k * 0.7;
      out[2] += k * 0.36;
      return true;
    }
    if (inCabin && bx >= -0.026 && bx <= -0.006 && by >= -0.04 && by <= -0.028) {
      out[0] = 1.25;
      out[1] = 0.86;
      out[2] = 0.46;
      return true;
    }
    if (glow > 0.02 && !inHull && !inCabin) {
      out[0] += glow * 1.1;
      out[1] += glow * 0.95;
      out[2] += glow * 0.7;
      if (glow > 0.6) return true;
    }
  }
  if (inHull || inCabin || inMast) {
    const rim = inHull && by < topEdge + 0.004 ? 0.05 : 0;
    out[0] = 0.02 + rim;
    out[1] = 0.025 + rim;
    out[2] = 0.035 + rim * 1.4;
    return true;
  }
  return false;
}

// -- plate 01: dusk sea, a navigation buoy blinking, a far coast with port lights --
const DUSK = { horizon: 0.43, sunU: 0.3, sunV: 0.385, buoyU: 0.71, buoyV: 0.565 };

function sceneDusk(u, v, t, out) {
  const hz = DUSK.horizon;
  const dx = (u - DUSK.sunU) * ASPECT;
  const dy = v - DUSK.sunV;
  const dSun = Math.sqrt(dx * dx + dy * dy);
  if (v < hz) {
    const k = (hz - v) / hz;
    const a = smooth01(k / 0.38);
    const b2 = smooth01((k - 0.3) / 0.7);
    let r = lerp(lerp(1.0, 0.56, a), 0.12, b2);
    let g = lerp(lerp(0.6, 0.4, a), 0.15, b2);
    let b = lerp(lerp(0.34, 0.47, a), 0.27, b2);
    const glow = Math.exp(-dSun * 6.5) * 0.5 + Math.exp(-dSun * 28) * 0.55;
    r += glow;
    g += glow * 0.62;
    b += glow * 0.3;
    const core = smooth01((0.021 - dSun) / 0.006);
    r = lerp(r, 1.08, core);
    g = lerp(g, 0.96, core);
    b = lerp(b, 0.8, core);
    const cn = fbm(u * 2.4 + t * 0.006, v * 8.5, 4, 11);
    const cm = smooth01((cn - 0.5) / 0.2) * smooth01((k - 0.05) / 0.16) * 0.85;
    const lit = Math.exp(-dSun * 2.4);
    r = lerp(r, lerp(0.25, 0.98, lit), cm);
    g = lerp(g, lerp(0.2, 0.56, lit), cm);
    b = lerp(b, lerp(0.28, 0.38, lit), cm);
    // a far coast on the right with a handful of port lights
    if (u > 0.5) {
      const rise = smooth01((u - 0.52) / 0.1);
      const top = hz - (0.007 + 0.016 * fbm(u * 16, 3.3, 3, 23)) * rise;
      if (rise > 0 && v > top) {
        r = lerp(0.09, 1.0, 0.3);
        g = lerp(0.08, 0.6, 0.3);
        b = lerp(0.12, 0.34, 0.3);
        const cell = Math.floor(u * 150);
        if (hash1d(cell, 41) > 0.7) {
          const lu = (cell + 0.5) / 150;
          const ld = ((u - lu) * ASPECT) ** 2 + (v - (hz - 0.0035)) ** 2;
          const lamp = Math.exp(-ld / 0.000006);
          r += lamp * 1.1;
          g += lamp * 0.82;
          b += lamp * 0.5;
        }
      }
    }
    out[0] = r;
    out[1] = g;
    out[2] = b;
  } else {
    const z = (v - hz) / (1 - hz);
    const h = seaField(u, z, t, ASPECT, 5);
    const fres = Math.pow(1 - z, 3) * 0.9;
    const shade = 0.72 + (h - 0.5) * 0.9;
    let r = lerp(0.035, 0.82, fres) * shade;
    let g = lerp(0.065, 0.5, fres) * shade;
    let b = lerp(0.1, 0.36, fres) * shade;
    const gw = 0.012 + 0.2 * z;
    const column = Math.exp(-(((u - DUSK.sunU) / gw) ** 2));
    const sparkle = smooth01((h - 0.56) / 0.2) * column * (1.25 - 0.6 * z);
    r += sparkle + column * 0.3 * fres;
    g += sparkle * 0.76 + column * 0.17 * fres;
    b += sparkle * 0.48 + column * 0.08 * fres;
    const haze = Math.exp(-z * 45) * 0.55;
    out[0] = lerp(r, 0.95, haze);
    out[1] = lerp(g, 0.6, haze);
    out[2] = lerp(b, 0.38, haze);
  }
  duskBuoy(u, v, t, out);
}

function duskBuoy(u, v, t, out) {
  const bob = Math.sin(t * 2.3) * 0.004;
  const tilt = Math.sin(t * 1.7 + 0.5) * 0.07;
  const px = (u - DUSK.buoyU) * ASPECT;
  const py = v - (DUSK.buoyV + bob);
  if (px < -0.04 || px > 0.04 || py < -0.1 || py > 0.12) return;
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  const qx = px * c - py * s;
  const qy = px * s + py * c;
  const blink = (t % 1.2) < 0.32 ? 1 : 0.12;
  if (py > 0) {
    // the buoy's red body and its light, smeared in the ripples below it
    const ripple = valueNoise2d(u * 70, v * 300 + t * 2, 53);
    const fall = 1 - py / 0.12;
    if (Math.abs(qx) < 0.013 * (1 + py * 6) && py < 0.05 && ripple > 0.4) {
      out[0] = lerp(out[0], 0.3, 0.5 * fall);
      out[1] = lerp(out[1], 0.07, 0.5 * fall);
      out[2] = lerp(out[2], 0.05, 0.5 * fall);
    }
    if (Math.abs(qx) < 0.004 * (1 + py * 8) && ripple > 0.5) {
      out[0] += blink * fall * 0.9;
      out[1] += blink * fall * 0.7;
      out[2] += blink * fall * 0.25;
    }
    return;
  }
  if (Math.abs(qx) < 0.013 && qy > -0.038) {
    const cyl = 0.55 + 0.45 * Math.cos((qx / 0.013) * 1.25);
    const stripe = qy > -0.026 && qy < -0.019;
    out[0] = (stripe ? 0.86 : 0.74) * cyl;
    out[1] = (stripe ? 0.82 : 0.16) * cyl;
    out[2] = (stripe ? 0.76 : 0.1) * cyl;
    return;
  }
  const cage = Math.min(segDist(qx, qy, -0.011, -0.038, 0, -0.068), segDist(qx, qy, 0.011, -0.038, 0, -0.068));
  if (cage < 0.0017) {
    out[0] = 0.06;
    out[1] = 0.05;
    out[2] = 0.06;
  }
  const ld = Math.hypot(qx, qy + 0.071);
  const lamp = Math.exp(-ld * 160) * blink;
  out[0] += lamp * 1.6;
  out[1] += lamp * 1.25;
  out[2] += lamp * 0.45;
}

// -- plate 02: looking down into deep water; a fishing boat for scale and a vast shadow passing beneath --
function kunShadowMask(x, y, tp) {
  const pose = kunShadowPose(tp);
  const hl = KUN_SHADOW.halfLen;
  const ca = Math.cos(pose.heading);
  const sa = Math.sin(pose.heading);
  const dx = x - pose.x;
  const dy = y - pose.y;
  const along = -(dx * ca + dy * sa); // -hl at the head, +hl at the tail root
  let across = -dx * sa + dy * ca;
  const s = along / hl;
  across -= 0.035 * hl * Math.sin(s * 2.4 - tp * 1.9) * (s + 1) * 0.5;
  const aq = Math.abs(across);
  let dBody;
  if (s < -1) dBody = Math.hypot((s + 1) * hl, aq);
  else if (s > 1) dBody = Math.hypot((s - 1) * hl, aq);
  else dBody = aq - 0.17 * hl * Math.sqrt(1 - s * s) * (s > 0 ? 1 - 0.5 * s : 1);
  const dFin = segDist(along, aq, -0.42 * hl, 0.1 * hl, -0.02 * hl, 0.4 * hl) - 0.035 * hl;
  const dFluke = segDist(along, aq, 0.98 * hl, 0, 1.2 * hl, 0.18 * hl) - 0.03 * hl;
  const d = Math.min(dBody, dFin, dFluke);
  return 1 - smooth01((d + 0.015) / 0.065);
}

const DECK_BOAT = { x0: -0.45, y0: -0.24, vx: 0.03, heading: 0.08, halfLen: 0.045, halfW: 0.013 };

function deckBoat(x, y, t, out) {
  const b = DECK_BOAT;
  const ca = Math.cos(b.heading);
  const sa = Math.sin(b.heading);
  const dx = x - (b.x0 + b.vx * t);
  const dy = y - b.y0;
  const a = dx * ca + dy * sa;
  const c = -dx * sa + dy * ca;
  if (a < -0.3 || a > 0.06 || Math.abs(c) > 0.14) return;
  // wake: two foam lines opening behind the stern, fading with distance
  if (a < -b.halfLen) {
    const behind = -a - b.halfLen;
    const spread = behind * 0.36 + b.halfW;
    const line = Math.exp(-(((Math.abs(c) - spread) / 0.004) ** 2)) + 0.6 * Math.exp(-((c / (0.006 + behind * 0.08)) ** 2));
    const breakup = 0.4 + 0.9 * valueNoise2d(a * 90 - t * 3, c * 90, 71);
    const k = line * Math.exp(-behind * 7) * breakup * 0.55;
    out[0] += k * 0.75;
    out[1] += k * 0.85;
    out[2] += k * 0.85;
    return;
  }
  const taper = a > 0.015 ? 1 - ((a - 0.015) / (b.halfLen - 0.015)) ** 2 : 1;
  const hw = b.halfW * Math.max(0, taper);
  // hull shadow on the water, offset from the hull
  const sa2 = a - 0.006;
  const sc2 = c - 0.008;
  if (Math.abs(sc2) < hw && sa2 > -b.halfLen && sa2 < b.halfLen && !(Math.abs(c) < hw)) {
    out[0] *= 0.55;
    out[1] *= 0.55;
    out[2] *= 0.6;
  }
  if (Math.abs(c) < hw && a > -b.halfLen && a < b.halfLen) {
    const deck = Math.abs(c) < hw - 0.0035 && a < b.halfLen - 0.008 && a > -b.halfLen + 0.004;
    const cabin = a > -0.03 && a < -0.006 && Math.abs(c) < 0.0075;
    if (cabin) {
      out[0] = 0.9;
      out[1] = 0.9;
      out[2] = 0.88;
    } else if (deck) {
      out[0] = 0.48;
      out[1] = 0.31;
      out[2] = 0.2;
    } else {
      out[0] = 0.86;
      out[1] = 0.85;
      out[2] = 0.8;
    }
  }
}

function sceneShadow(u, v, t, out) {
  const x = (u - 0.5) * ASPECT;
  const y = v - 0.5;
  // shallower and brighter toward the top-left, falling off into deep water bottom-right
  const depth = clamp(0.95 - x * 0.22 - y * 0.45, 0.55, 1.25);
  const big = fbm(x * 1.3 + t * 0.02, y * 1.3, 3, 61);
  let r = lerp(0.035, 0.085, big) * depth;
  let g = lerp(0.14, 0.27, big) * depth;
  let b = lerp(0.17, 0.3, big) * depth;
  // soft sunlit ripples rather than sharp caustic lines
  const ridge1 = 1 - Math.abs(2 * fbm(x * 3.2 + t * 0.08, y * 3.2 - t * 0.05, 3, 71) - 1);
  const ridge2 = 1 - Math.abs(2 * fbm(x * 4.6 - t * 0.07, y * 4.1 + t * 0.05, 2, 83) - 1);
  const ripple = Math.pow(ridge1, 4) * 0.55 + Math.pow(ridge2, 6) * 0.35;
  const m = kunShadowMask(x, y, t);
  const lightLeft = (1 - m * 0.85) * depth;
  r += ripple * 0.13 * lightLeft;
  g += ripple * 0.24 * lightLeft;
  b += ripple * 0.24 * lightLeft;
  r = lerp(r, 0.01, m * 0.84);
  g = lerp(g, 0.04, m * 0.84);
  b = lerp(b, 0.055, m * 0.84);
  // sparse round sun glints that twinkle
  const gx = x * 70;
  const gy = y * 70;
  const cx = Math.floor(gx);
  const cy = Math.floor(gy);
  let glint = 0;
  if (hash2d(cx, cy, 97 + Math.floor(t * 6)) > 0.986) {
    const ox = gx - cx - hash2d(cx, cy, 5);
    const oy = gy - cy - hash2d(cx, cy, 6);
    glint = Math.exp(-(ox * ox + oy * oy) * 30) * 0.75 * (1 - m * 0.7);
  }
  out[0] = r + glint;
  out[1] = g + glint;
  out[2] = b + glint * 0.95;
  deckBoat(x, y, t, out);
}

// -- plates 03 / 04: night sea, one dark boat that has not answered vs a lit fleet that has --
const NIGHT_HORIZON = 0.5;
const DARK_FLEET = [{ u: 0.5, v: 0.515, s: 1.9, phase: 0.4 }];
const LIT_FLEET = [
  { u: 0.42, v: 0.535, s: 0.6, phase: 1.1 },
  { u: 0.84, v: 0.545, s: 0.7, phase: 2.6 },
  { u: 0.2, v: 0.565, s: 0.9, phase: 0.2 },
  { u: 0.63, v: 0.6, s: 1.2, phase: 3.3 },
  { u: 0.3, v: 0.69, s: 1.6, phase: 4.1 },
];

function sceneNight(u, v, t, lit, out) {
  const aspect = ASPECT / 2;
  const hz = NIGHT_HORIZON;
  if (v < hz) {
    // lit: sodium glow of a harbour under the horizon; dark: a cold overcast lit by a hidden moon
    const k = (hz - v) / hz;
    const e = smooth01(k / 0.7);
    out[0] = lerp(lit ? 0.4 : 0.34, lit ? 0.05 : 0.09, e);
    out[1] = lerp(lit ? 0.27 : 0.36, lit ? 0.06 : 0.1, e);
    out[2] = lerp(lit ? 0.24 : 0.4, lit ? 0.11 : 0.15, e);
    const cloud = smooth01((fbm(u * 2.6 + t * 0.01, v * 7, 3, lit ? 41 : 43) - 0.5) / 0.22) * smooth01((k - 0.08) / 0.2);
    const moon = lit ? 0 : Math.exp(-Math.hypot((u - 0.74) * aspect, v - 0.16) * 7) * 0.35;
    out[0] = lerp(out[0], out[0] * 0.55 + moon, cloud) + moon * 0.6;
    out[1] = lerp(out[1], out[1] * 0.55 + moon, cloud) + moon * 0.62;
    out[2] = lerp(out[2], out[2] * 0.6 + moon, cloud) + moon * 0.66;
    if (lit && hash2d(Math.floor(u * 420), Math.floor(v * 470), 5) > 0.9965) {
      const star = 0.45 * k;
      out[0] += star;
      out[1] += star;
      out[2] += star;
    }
  } else {
    const z = (v - hz) / (1 - hz);
    const h = seaField(u, z, t, aspect, lit ? 13 : 17);
    const fres = Math.pow(1 - z, 3);
    const shade = 0.7 + (h - 0.5) * 1.1;
    out[0] = lerp(0.02, lit ? 0.36 : 0.3, fres) * shade;
    out[1] = lerp(0.03, lit ? 0.24 : 0.32, fres) * shade;
    out[2] = lerp(0.05, lit ? 0.22 : 0.36, fres) * shade;
  }
  const fleet = lit ? LIT_FLEET : DARK_FLEET;
  for (const boat of fleet) boatSide(u, v, t, aspect, boat, lit, out);
}

// -- plate 05: blue hour, a long back breaks the water and blows; two lit boats keep sailing on the left --
const SURFACE_HORIZON = 0.4;
const FAR_BOATS = [
  { u: 0.13, v: 0.43, s: 0.45, phase: 0.7 },
  { u: 0.27, v: 0.452, s: 0.55, phase: 2.2 },
];

function sceneSurface(u, v, t, out) {
  const hz = SURFACE_HORIZON;
  if (v < hz) {
    const k = (hz - v) / hz;
    const a = smooth01(k / 0.35);
    const b2 = smooth01((k - 0.3) / 0.7);
    out[0] = lerp(lerp(0.78, 0.31, a), 0.1, b2);
    out[1] = lerp(lerp(0.63, 0.42, a), 0.15, b2);
    out[2] = lerp(lerp(0.6, 0.6, a), 0.3, b2);
    const streak = smooth01((fbm(u * 2.2 + t * 0.004, v * 11, 3, 29) - 0.55) / 0.2) * smooth01((k - 0.06) / 0.2) * 0.45;
    out[0] *= 1 - streak * 0.6;
    out[1] *= 1 - streak * 0.55;
    out[2] *= 1 - streak * 0.45;
    if (u < 0.4 && v > hz - 0.012) {
      const cell = Math.floor(u * 170);
      if (hash1d(cell, 77) > 0.6) {
        const ld = (((u - (cell + 0.5) / 170) * ASPECT) ** 2) + (v - (hz - 0.003)) ** 2;
        const lamp = Math.exp(-ld / 0.000005);
        out[0] += lamp * 1.1;
        out[1] += lamp * 0.8;
        out[2] += lamp * 0.45;
      }
    }
  } else {
    const z = (v - hz) / (1 - hz);
    const h = seaField(u, z, t, ASPECT, 37);
    const fres = Math.pow(1 - z, 2.4) * 0.85;
    const shade = 0.72 + (h - 0.5) * 1.0;
    let r = lerp(0.045, 0.62, fres) * shade;
    let g = lerp(0.095, 0.56, fres) * shade;
    let b = lerp(0.16, 0.64, fres) * shade;
    const column = Math.exp(-(((u - 0.24) / (0.02 + 0.25 * z)) ** 2));
    const sparkle = smooth01((h - 0.56) / 0.2) * column * (1 - 0.5 * z) * 0.7;
    r += sparkle * 0.7 + column * 0.08 * fres;
    g += sparkle * 0.72 + column * 0.07 * fres;
    b += sparkle * 0.85 + column * 0.08 * fres;
    const haze = Math.exp(-z * 50) * 0.45;
    out[0] = lerp(r, 0.66, haze);
    out[1] = lerp(g, 0.55, haze);
    out[2] = lerp(b, 0.56, haze);
  }
  for (const boat of FAR_BOATS) boatSide(u, v, t, ASPECT, boat, true, out);
  surfacingBack(u, v, t, out);
}

function surfacingBack(u, v, t, out) {
  const hp = KUN_HUMP;
  const xh = ((u - hp.u) * ASPECT) / hp.halfLen;
  if (xh < -1.6 || xh > 1.6 || v < hp.waterV - 0.32 || v > hp.waterV + 0.07) return;
  const rise = 0.55 + 0.45 * smooth01(t / 0.9);
  const height = hp.height * rise;
  const prof = Math.abs(xh) < 1 ? Math.pow(1 - xh * xh, 0.7) * (xh < 0 ? 1 : 1 - 0.25 * xh) : 0;
  const top = hp.waterV - height * prof;
  if (prof > 0 && v >= top && v <= hp.waterV) {
    // wet skin: dark slate with a sky-lit rim, a broad sheen band and mottled barnacle patches
    const e = (v - top) / Math.max(1e-4, hp.waterV - top);
    const rim = Math.exp(-e * 7) * 0.7;
    const sheen = Math.exp(-(((e - 0.24) / 0.09) ** 2)) * 0.32 * (0.6 + 0.4 * Math.sin(xh * 3.1 + t * 0.6));
    const mottle = smooth01((fbm(u * 60, v * 90, 3, 47) - 0.6) / 0.15) * 0.12;
    out[0] = 0.06 + rim * 0.5 + sheen * 0.75 + mottle;
    out[1] = 0.075 + rim * 0.58 + sheen * 0.85 + mottle;
    out[2] = 0.1 + rim * 0.68 + sheen + mottle * 0.9;
  } else if (v > hp.waterV && Math.abs(xh) < 1.25) {
    // the body continues under the surface as a darker green-blue mass
    const m = (1 - (v - hp.waterV) / 0.09) * (1 - (xh * xh) / 1.56);
    if (m > 0) {
      out[0] = lerp(out[0], 0.02, m * 0.55);
      out[1] = lerp(out[1], 0.06, m * 0.55);
      out[2] = lerp(out[2], 0.07, m * 0.55);
    }
  }
  // broken foam where the back cuts the water, heavier at both ends
  const breakup = valueNoise2d(u * 160 + t * 2, v * 70, 13);
  const bandW = 0.004 + 0.006 * valueNoise2d(u * 40, t * 0.8, 15);
  const ends = 0.5 + 0.8 * smooth01((Math.abs(xh) - 0.6) / 0.4);
  const foam = Math.exp(-(((v - hp.waterV) / bandW) ** 2)) * smooth01((1.22 - Math.abs(xh)) / 0.2)
    * smooth01((breakup - 0.35) / 0.3) * ends;
  out[0] += foam * 0.5;
  out[1] += foam * 0.55;
  out[2] += foam * 0.6;
  // the blow: a mist column rising from the blowhole and leaning downwind
  const holeX = -0.62;
  const holeU = hp.u + (holeX * hp.halfLen) / ASPECT;
  const holeV = hp.waterV - height * Math.pow(1 - holeX * holeX, 0.7);
  const spoutH = 0.2 * smooth01((t - 0.15) / 1.1);
  if (spoutH > 0.002 && v < holeV && v > holeV - spoutH * 1.15) {
    const hgt = (holeV - v) / spoutH;
    const width = 0.008 + 0.05 * hgt;
    const sx = (u - holeU - 0.02 * hgt * hgt) * ASPECT;
    const dens = Math.exp(-((sx / width) ** 2)) * Math.pow(Math.max(0, 1 - hgt / 1.15), 0.6)
      * (0.45 + 0.9 * fbm(u * 40, v * 30 + t * 1.5, 2, 19)) * smooth01(hgt / 0.05);
    const a = Math.min(1, dens * 0.75);
    out[0] = lerp(out[0], 0.82, a);
    out[1] = lerp(out[1], 0.86, a);
    out[2] = lerp(out[2], 0.9, a);
  }
}

const SCENES = { dusk: sceneDusk, shadow: sceneShadow, surface: sceneSurface };

function paintPlate(img, plate) {
  const { data, width: pw, height: ph } = img;
  const col = [0, 0, 0];
  const z = plate.zoom;
  const [fu, fv] = plate.focus;
  const split = plate.key === 'split';
  const scene = SCENES[plate.key];
  const reveal = 0.5 * plate.open;
  const gap = 2 / 1280;
  for (let y = 0, i = 0; y < ph; y++) {
    const sv = (y + 0.5) / ph;
    for (let x = 0; x < pw; x++, i += 4) {
      const su = (x + 0.5) / pw;
      if (split) {
        if (su < 0.5 && su >= 0.5 - reveal) sceneNight(su * 2, sv, plate.time, false, col);
        else if (su >= 0.5 + gap && su <= 0.5 + gap + reveal) sceneNight((su - 0.5) * 2, sv, plate.time, true, col);
        else {
          col[0] = INK_RGB[0];
          col[1] = INK_RGB[1];
          col[2] = INK_RGB[2];
        }
      } else {
        scene(fu + (su - fu) / z, fv + (sv - fv) / z, plate.time, col);
      }
      data[i] = col[0] * 255;
      data[i + 1] = col[1] * 255;
      data[i + 2] = col[2] * 255;
      data[i + 3] = 255;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// One grade for every plate, the darker "unanswered" panel, the veil under the captions and the chrome, and grain.

const softLight = (a, b) => (1 - 2 * b) * a * a + 2 * b * a;

function gradeInPlace(d, w, h, o) {
  const amt = o.amount;
  const contrast = 1 + 0.08 * amt;
  const satMul = (1 - 0.09 * amt) * o.sat;
  const bright = 1 - 0.025 * amt;
  const warm = 0.07 * amt;
  const lossX = Math.round(o.lossUntil * w);
  const [lr, lg, lb] = o.lossRgb;
  const cornerR = 0.62 * w;
  const grainAmp = o.grain * 2;
  const seed = (o.frame * 7919 + 3) | 0;
  for (let y = 0, i = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    const bottom = v < 0.5 ? 0 : v < 0.775 ? (0.574 * (v - 0.5)) / 0.275 : 0.574 + (0.246 * (v - 0.775)) / 0.225;
    const top = v < 0.19 ? 0.5 * (1 - v / 0.19) : 0;
    const dyc = h - (y + 0.5);
    for (let x = 0; x < w; x++, i += 4) {
      let r = d[i] / 255;
      let g = d[i + 1] / 255;
      let b = d[i + 2] / 255;
      if (x < lossX) {
        // the "bad" column: grey, darker, harder, with a red cast
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        r = ((lerp(r, l, 0.92) - 0.5) * 1.15 + 0.5) * 0.5;
        g = ((lerp(g, l, 0.92) - 0.5) * 1.15 + 0.5) * 0.5;
        b = ((lerp(b, l, 0.92) - 0.5) * 1.15 + 0.5) * 0.5;
        r = lerp(r, lr, 0.12);
        g = lerp(g, lg, 0.12);
        b = lerp(b, lb, 0.12);
      }
      r = (r - 0.5) * contrast + 0.5;
      g = (g - 0.5) * contrast + 0.5;
      b = (b - 0.5) * contrast + 0.5;
      const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = (l2 + (r - l2) * satMul) * bright;
      g = (l2 + (g - l2) * satMul) * bright;
      b = (l2 + (b - l2) * satMul) * bright;
      const rc = clamp(r, 0, 1);
      const gc = clamp(g, 0, 1);
      const bc = clamp(b, 0, 1);
      r = lerp(r, softLight(rc, 1), warm);
      g = lerp(g, softLight(gc, 0.66), warm);
      b = lerp(b, softLight(bc, 0.27), warm);
      const dc = Math.sqrt((x + 0.5) * (x + 0.5) + dyc * dyc);
      const corner = dc < cornerR ? 0.4 * (1 - dc / cornerR) : 0;
      const veil = 1 - (1 - bottom) * (1 - top) * (1 - corner);
      r = lerp(r, INK_RGB[0], veil);
      g = lerp(g, INK_RGB[1], veil);
      b = lerp(b, INK_RGB[2], veil);
      const n = (hash2d(x, y, seed) - 0.5) * grainAmp;
      d[i] = (r + n) * 255;
      d[i + 1] = (g + n) * 255;
      d[i + 2] = (b + n) * 255;
    }
  }
}

function gradeOptions(st, p) {
  const loss = parseHexColor(p.alertColor, [242, 72, 58]);
  return {
    amount: p.grade,
    sat: st.plate.sat,
    lossUntil: st.plate.key === 'split' ? 0.5 : 0,
    lossRgb: [loss[0] / 255, loss[1] / 255, loss[2] / 255],
    grain: p.grain,
    frame: st.frame,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Bulletin layer (reference frame 1280x720; S scales everything).

function drawChrome(ctx, S, W, chrome, p) {
  if (chrome.bug > 0) {
    ctx.save();
    ctx.globalAlpha = chrome.bug;
    ctx.translate(-(1 - chrome.bug) * 24 * S, 0);
    const x = 64 * S;
    const y = 35 * S;
    const h = 31 * S;
    ctx.fillStyle = p.keyColor;
    ctx.fillRect(x, y, 60 * S, h);
    ctx.font = BRUSH(Math.round(25 * S));
    ctx.fillStyle = INK;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(CHROME.channel, x + 30 * S, y + 24 * S);
    const tw = sansWidth(ctx, CHROME.topic, Math.round(18 * S));
    const enCap = 8.5 * S;
    const bw = 12 * S + tw + 10 * S + latinWidth(CHROME.topicEn, enCap) + 14 * S;
    ctx.fillStyle = 'rgba(16,16,18,0.64)';
    ctx.fillRect(x + 60 * S, y, bw, h);
    drawSans(ctx, CHROME.topic, x + 72 * S, y + 22.5 * S, Math.round(18 * S), IVORY);
    drawLatin(ctx, CHROME.topicEn, x + 72 * S + tw + 10 * S, y + 20.5 * S, enCap, p.keyColor, { weight: 0.18 });
    ctx.restore();
  }
  if (chrome.source > 0) {
    ctx.save();
    ctx.globalAlpha = chrome.source;
    const x = 64 * S - (1 - chrome.source) * 26 * S;
    const y = 72 * S;
    const h = 24 * S;
    const px = Math.round(15 * S);
    const w1 = sansWidth(ctx, CHROME.sourceWord, px) + 14 * S;
    const cap = 9 * S;
    const w2 = latinWidth(CHROME.sourceLabel, cap) + 18 * S;
    ctx.fillStyle = IVORY;
    ctx.fillRect(x, y, w1, h);
    drawSans(ctx, CHROME.sourceWord, x + 7 * S, y + 18 * S, px, INK);
    ctx.fillStyle = 'rgba(16,16,18,0.82)';
    ctx.fillRect(x + w1, y, w2, h);
    drawLatin(ctx, CHROME.sourceLabel, x + w1 + 9 * S, y + 16.5 * S, cap, IVORY, { weight: 0.13 });
    ctx.restore();
  }
  if (chrome.credit) {
    const cap = 8.5 * S;
    const w = latinWidth(chrome.credit, cap) + 14 * S;
    ctx.fillStyle = 'rgba(16,16,18,0.5)';
    ctx.fillRect(W - 47 * S - w, 36 * S, w, 20 * S);
    drawLatin(ctx, chrome.credit, W - 54 * S, 50.5 * S, cap, 'rgba(246,243,234,0.86)', { align: 'right', weight: 0.13 });
  }
}

function drawCaption(ctx, S, cap, p) {
  const size = Math.round(59 * S * cap.size);
  const x0 = 80 * S;
  const base = (632 - (cap.size > 1 ? 22 : 0)) * S;
  const pad = 8 * S * cap.size;
  let pen = x0;
  for (const c of cap.chunks) {
    const w = sansWidth(ctx, c.text, size);
    const boxW = c.key ? w + pad * 2 : w;
    if (c.shown && c.alpha > 0) {
      ctx.save();
      // each chunk slams about its own centre
      ctx.translate(pen + boxW / 2, base);
      ctx.scale(c.scale, c.scale);
      ctx.globalAlpha = c.alpha;
      const left = -boxW / 2;
      if (c.key) {
        const bw = boxW * c.wipe;
        softShadow(ctx, S, 13, 0.6);
        drawSans(ctx, c.text, left + pad, 0, size, IVORY);
        noShadow(ctx);
        ctx.fillStyle = p.keyColor;
        ctx.fillRect(left, -size * 0.9, bw, size * 1.12);
        // inside the block the word turns ink as the wipe passes it
        ctx.beginPath();
        ctx.rect(left, -size * 0.9, bw, size * 1.12);
        ctx.clip();
        drawSans(ctx, c.text, left + pad, 0, size, INK);
      } else {
        softShadow(ctx, S, 13, 0.6);
        drawSans(ctx, c.text, left, 0, size, IVORY);
      }
      ctx.restore();
    }
    pen += boxW + size * 0.06;
  }
  if (cap.enAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = cap.enAlpha;
    softShadow(ctx, S, 8, 0.7);
    const y = (676 + (cap.size > 1 ? 4 : 0)) * S + (1 - cap.enAlpha) * 7 * S;
    drawLatin(ctx, cap.en, x0, y, 15 * S * Math.min(1.08, cap.size), IVORY, { weight: 0.145 });
    ctx.restore();
  }
}

function drawHook(ctx, S, W, hk, p) {
  ctx.save();
  ctx.translate(-hk.exit * W, 0);
  const left = 80 * S;
  if (hk.kicker.alpha > 0) {
    ctx.save();
    ctx.translate(left, 313 * S);
    ctx.scale(hk.kicker.scale, hk.kicker.scale);
    ctx.globalAlpha = hk.kicker.alpha;
    softShadow(ctx, S, 15, 0.6);
    drawSans(ctx, hk.kicker.text, 0, 0, Math.round(61 * S), IVORY);
    ctx.restore();
  }
  if (hk.number.alpha > 0) {
    ctx.save();
    ctx.translate(left, 506 * S);
    ctx.scale(hk.number.scale, hk.number.scale);
    ctx.globalAlpha = hk.number.alpha;
    const npx = Math.round(176 * S);
    const upx = Math.round(80 * S);
    const digitsW = figuresWidth(ctx, '0000', npx);
    const unitW = figuresWidth(ctx, hk.number.unit, upx);
    ctx.fillStyle = p.keyColor;
    ctx.fillRect(-16 * S, -150 * S, digitsW + unitW + 52 * S, 184 * S);
    drawFigures(ctx, String(hk.number.value), digitsW, 0, npx, INK, 'right');
    drawFigures(ctx, hk.number.unit, digitsW + 18 * S, -4 * S, upx, INK, 'left');
    ctx.restore();
  }
  if (hk.enAlpha > 0) {
    ctx.save();
    ctx.globalAlpha = hk.enAlpha;
    softShadow(ctx, S, 8, 0.7);
    drawLatin(ctx, hk.en, left, 588 * S + (1 - hk.enAlpha) * 7 * S, 15 * S, IVORY, { weight: 0.145 });
    ctx.restore();
  }
  ctx.restore();
}

function drawFreeze(ctx, S, W, H, fz, p) {
  if (fz.k <= 0) return;
  const cx = fz.cx * W;
  const cy = fz.cy * H;
  const hw = (fz.w * W) / 2;
  const hh = (fz.h * H) / 2;
  const arm = 34 * S;
  ctx.save();
  ctx.globalAlpha = fz.k;
  ctx.strokeStyle = p.keyColor;
  ctx.lineWidth = 4 * S;
  ctx.lineCap = 'square';
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const x = cx + sx * hw;
    const y = cy + sy * hh;
    ctx.beginPath();
    ctx.moveTo(x - sx * arm, y);
    ctx.lineTo(x, y);
    ctx.lineTo(x, y - sy * arm);
    ctx.stroke();
  }
  const cw = 150 * S;
  const ch = 30 * S;
  const x0 = W - 47 * S - cw;
  const y0 = 64 * S;
  ctx.fillStyle = 'rgba(16,16,18,0.72)';
  ctx.fillRect(x0, y0, cw, ch);
  ctx.fillStyle = p.alertColor;
  ctx.fillRect(x0 + 11 * S, y0 + 8 * S, 5 * S, 14 * S);
  ctx.fillRect(x0 + 21 * S, y0 + 8 * S, 5 * S, 14 * S);
  drawFigures(ctx, fz.timecode, x0 + cw - 10 * S, y0 + 22 * S, Math.round(18 * S), IVORY, 'right');
  ctx.restore();
}

function drawSplit(ctx, S, W, H, sp, p) {
  const band = ctx.createLinearGradient(0, 60 * S, 0, 350 * S);
  band.addColorStop(0, 'rgba(16,16,18,0)');
  band.addColorStop(0.3, 'rgba(16,16,18,0.58)');
  band.addColorStop(1, 'rgba(16,16,18,0)');
  ctx.fillStyle = band;
  ctx.fillRect(0, 60 * S, W, 290 * S);
  ctx.fillStyle = p.keyColor;
  ctx.fillRect(W / 2 - 2 * S, 0, 4 * S, H * sp.divider);
  sp.sides.forEach((side, i) => {
    if (side.alpha <= 0) return;
    const x = i === 0 ? 80 * S : W / 2 + 80 * S;
    const tone = side.tone === 'alert' ? p.alertColor : p.keyColor;
    ctx.save();
    ctx.globalAlpha = side.alpha;
    const lpx = Math.round(36 * S);
    const lw = sansWidth(ctx, side.label, lpx) + 24 * S;
    ctx.fillStyle = tone;
    ctx.fillRect(x, 113 * S, lw, 51 * S);
    drawSans(ctx, side.label, x + 12 * S, 152 * S, lpx, INK);
    drawLatin(ctx, side.en, x + lw + 12 * S, 146 * S, 14 * S, tone, { weight: 0.17 });
    drawFigures(ctx, `${side.value}%`, x, 262 * S, Math.round(104 * S), side.arrived ? tone : IVORY, 'left');
    ctx.restore();
  });
  if (sp.dateline.alpha > 0) {
    ctx.save();
    ctx.globalAlpha = sp.dateline.alpha;
    const px = Math.round(19 * S);
    const w = figuresWidth(ctx, sp.dateline.text, px) + 30 * S;
    ctx.fillStyle = INK;
    ctx.fillRect(W / 2 - w / 2, 38 * S, w, 32 * S);
    drawFigures(ctx, sp.dateline.text, W / 2, 61 * S, px, IVORY, 'center');
    ctx.restore();
  }
  const tl = sp.tally;
  if (tl.alpha > 0) {
    ctx.save();
    const x = W / 2 + 80 * S;
    const y = 284 * S;
    ctx.translate(x, y);
    ctx.scale(tl.scale, tl.scale);
    ctx.globalAlpha = tl.alpha;
    const wpx = Math.round(23 * S);
    const npx = Math.round(28 * S);
    const ww = sansWidth(ctx, tl.word, wpx);
    const nw = figuresWidth(ctx, String(tl.count), npx);
    const tw = latinWidth(tl.tail, 10.5 * S);
    ctx.fillStyle = 'rgba(16,16,18,0.84)';
    ctx.fillRect(0, 0, 14 * S + ww + 12 * S + nw + 10 * S + tw + 14 * S, 43 * S);
    drawSans(ctx, tl.word, 14 * S, 30 * S, wpx, p.keyColor);
    drawFigures(ctx, String(tl.count), 26 * S + ww, 31 * S, npx, IVORY, 'left');
    drawLatin(ctx, tl.tail, 36 * S + ww + nw, 29 * S, 10.5 * S, MUTED, { weight: 0.15 });
    ctx.restore();
  }
}

function drawCallout(ctx, S, W, H, co, p) {
  const cx = co.cx * W;
  const cy = co.cy * H;
  const r = co.r * W;
  ctx.save();
  ctx.strokeStyle = p.keyColor;
  ctx.lineWidth = 4 * S;
  ctx.lineCap = 'round';
  const a0 = -Math.PI * 0.8;
  if (co.circle > 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a0 + Math.PI * 2 * co.circle);
    ctx.stroke();
  }
  if (co.labelAlpha > 0) {
    const ax = cx + r * Math.cos(-0.7);
    const ay = cy + r * Math.sin(-0.7);
    const lx = ax + 64 * S;
    const ly = ay - 58 * S;
    ctx.globalAlpha = co.labelAlpha;
    ctx.strokeStyle = IVORY;
    ctx.lineWidth = 2 * S;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(lx, ly);
    ctx.lineTo(lx + 12 * S, ly);
    ctx.stroke();
    ctx.translate(lx + 12 * S, ly);
    ctx.scale(co.labelScale, co.labelScale);
    const cap1 = 17 * S;
    const cap2 = 13 * S;
    const w1 = latinWidth(co.label, cap1) + 22 * S;
    const w2 = latinWidth(co.note, cap2) + 22 * S;
    ctx.fillStyle = p.keyColor;
    ctx.fillRect(0, -19 * S, w1, 38 * S);
    drawLatin(ctx, co.label, 11 * S, 8.5 * S, cap1, INK, { weight: 0.19 });
    ctx.fillStyle = 'rgba(16,16,18,0.8)';
    ctx.fillRect(w1, -19 * S, w2, 38 * S);
    drawLatin(ctx, co.note, w1 + 11 * S, 6.5 * S, cap2, IVORY, { weight: 0.14 });
  }
  ctx.restore();
}

function makeScratchCanvas(ctx2d, w, h) {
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

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let scratch = null;
  let scratchImg = null;

  function drawPlate(ctx2d, W, H, st, p) {
    if (!scratch) {
      scratch = makeScratchCanvas(ctx2d, PLATE_SIZE[0], PLATE_SIZE[1]);
      if (!scratch) return;
      scratchImg = scratch.getContext('2d').createImageData(PLATE_SIZE[0], PLATE_SIZE[1]);
    }
    paintPlate(scratchImg, st.plate);
    gradeInPlace(scratchImg.data, PLATE_SIZE[0], PLATE_SIZE[1], gradeOptions(st, p));
    scratch.getContext('2d').putImageData(scratchImg, 0, 0);
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = 'high';
    ctx2d.drawImage(scratch, 0, 0, W, H);
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const S = W / 1280;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    ctx2d.save();
    ctx2d.fillStyle = INK;
    ctx2d.fillRect(0, 0, W, H);
    drawPlate(ctx2d, W, H, st, p);
    if (st.split) drawSplit(ctx2d, S, W, H, st.split, p);
    if (st.flash > 0) {
      ctx2d.fillStyle = `rgba(255,255,255,${st.flash.toFixed(3)})`;
      ctx2d.fillRect(0, 0, W, H);
    }
    if (st.freeze) drawFreeze(ctx2d, S, W, H, st.freeze, p);
    if (st.callout) drawCallout(ctx2d, S, W, H, st.callout, p);
    if (st.hook) drawHook(ctx2d, S, W, st.hook, p);
    drawChrome(ctx2d, S, W, st.chrome, p);
    if (st.caption) drawCaption(ctx2d, S, st.caption, p);
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const out = new Uint8ClampedArray(rgba);
    gradeInPlace(out, w, h, gradeOptions(lastState, lastState.params));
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
      scratch = null;
      scratchImg = null;
    },
  };
}
