// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 countdown 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/countdown/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/split-clock-race (分屏计时赛) comp. Six code-drawn "cameras" (the harbour, the open sea where the Kun sleeps,
// the harbour bell, the dawn sky, the bow of the lead boat, the deep eye) are painted per pixel at footage size,
// go through one shared grade (cool shadows, warm highlights, a light vignette, grain) and are cropped into hard
// rectangles on a near-black ground. Over them: camera chips, sync badges (one honest "same window" cell), the two
// big clocks counting to zero, drawn digit by digit in fixed slots, the planned-vs-heard list, the depth gauge, the live call,
// event bars, standby slots, the fold of every cell into one picture at zero and the inverted clock after it.
// object.process() is the same grade as a pixel filter for any RGBA frame.
// Chinese and figures come only from the repo font subsets; every Latin label is drawn by the stroke font below,
// which throws on a missing glyph instead of falling back to a system font.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CAMS, CARD_ID, CONTROL, DEPTH, END, FRAME, PARAMS_SPEC, SPEAKERS, TITLE, evaluate } from './evaluate.mjs';

const HUE = Object.freeze({
  ground: '#07090B',
  panel: '#0C1014',
  line: 'rgba(220,232,240,0.15)',
  ink: '#EEF3F5',
  dim: '#7B868C',
  faint: 'rgba(238,243,245,0.5)',
  speak: '#FF4034',
  plate: 'rgba(7,9,11,0.82)',
  chip: 'rgba(7,9,11,0.84)',
  dark: '#0B0C0D',
});

/** The only three families this card may name; the selftest checks every drawn glyph against fonts/. */
export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', figures: 'Barlow' });
const px1 = (v) => Math.max(1, Math.round(v * 10) / 10);
const SANS = (w, px) => `${w} ${px1(px)}px "${FONT_FAMILIES.sans}"`;
const BRUSH = (px) => `400 ${px1(px)}px "${FONT_FAMILIES.brush}"`;
const FIG = (w, px) => `${w} ${px1(px)}px "${FONT_FAMILIES.figures}"`;
/** Clock digits are Barlow squeezed into a condensed slot: the clock reads tall and never jitters. */
const SQUEEZE = 0.8;
const ASP = FRAME[0] / FRAME[1];

// ---------------------------------------------------------------------------------------------------------------
// Monoline label font: capitals, figures and a little punctuation on a 4 x 6 cell, advance 5. Flat [x, y, ...]
// polylines with y up from the baseline.

const LABEL_GLYPHS = Object.freeze({
  A: [[0, 0, 0, 4, 2, 6, 4, 4, 4, 0], [0, 2.6, 4, 2.6]],
  B: [[0, 0, 0, 6, 3, 6, 4, 5, 4, 4, 3, 3, 0, 3], [3, 3, 4, 2, 4, 1, 3, 0, 0, 0]],
  C: [[4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0, 3, 0, 4, 1]],
  D: [[0, 0, 0, 6, 2.6, 6, 4, 4.6, 4, 1.4, 2.6, 0, 0, 0]],
  E: [[4, 6, 0, 6, 0, 0, 4, 0], [0, 3, 3, 3]],
  F: [[4, 6, 0, 6, 0, 0], [0, 3, 3, 3]],
  G: [[4, 5, 3, 6, 1, 6, 0, 5, 0, 1, 1, 0, 3, 0, 4, 1, 4, 2.8, 2.2, 2.8]],
  H: [[0, 0, 0, 6], [4, 0, 4, 6], [0, 3, 4, 3]],
  I: [[1, 6, 3, 6], [2, 6, 2, 0], [1, 0, 3, 0]],
  J: [[1, 6, 4, 6], [3, 6, 3, 1, 2, 0, 1, 0, 0, 1]],
  K: [[0, 0, 0, 6], [4, 6, 0, 2], [1.3, 3.3, 4, 0]],
  L: [[0, 6, 0, 0, 4, 0]],
  M: [[0, 0, 0, 6, 2, 3, 4, 6, 4, 0]],
  N: [[0, 0, 0, 6, 4, 0, 4, 6]],
  O: [[1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 1, 3, 0, 1, 0]],
  P: [[0, 0, 0, 6, 3, 6, 4, 5, 4, 4, 3, 3, 0, 3]],
  Q: [[1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 1, 3, 0, 1, 0], [2.4, 1.6, 4, -0.4]],
  R: [[0, 0, 0, 6, 3, 6, 4, 5, 4, 4, 3, 3, 0, 3], [2, 3, 4, 0]],
  S: [[4, 5, 3, 6, 1, 6, 0, 5, 0, 4, 1, 3, 3, 3, 4, 2, 4, 1, 3, 0, 1, 0, 0, 1]],
  T: [[0, 6, 4, 6], [2, 6, 2, 0]],
  U: [[0, 6, 0, 1, 1, 0, 3, 0, 4, 1, 4, 6]],
  V: [[0, 6, 2, 0, 4, 6]],
  W: [[0, 6, 1, 0, 2, 4, 3, 0, 4, 6]],
  X: [[0, 6, 4, 0], [4, 6, 0, 0]],
  Y: [[0, 6, 2, 3, 4, 6], [2, 3, 2, 0]],
  Z: [[0, 6, 4, 6, 0, 0, 4, 0]],
  0: [[1, 0, 0, 1, 0, 5, 1, 6, 3, 6, 4, 5, 4, 1, 3, 0, 1, 0], [3.2, 4.8, 0.8, 1.2]],
  1: [[0.8, 4.8, 2, 6, 2, 0], [0.8, 0, 3.2, 0]],
  2: [[0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 0, 0, 4, 0]],
  3: [[0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 3, 3, 1.4, 3], [3, 3, 4, 2, 4, 1, 3, 0, 1, 0, 0, 1]],
  4: [[3, 0, 3, 6, 0, 1.8, 4, 1.8]],
  5: [[4, 6, 0, 6, 0, 3.4, 3, 3.4, 4, 2.4, 4, 1, 3, 0, 1, 0, 0, 1]],
  6: [[3.6, 6, 1, 6, 0, 5, 0, 1, 1, 0, 3, 0, 4, 1, 4, 2.4, 3, 3.4, 0, 3.4]],
  7: [[0, 6, 4, 6, 1.4, 0]],
  8: [[1, 3, 0, 4, 0, 5, 1, 6, 3, 6, 4, 5, 4, 4, 3, 3, 1, 3, 0, 2, 0, 1, 1, 0, 3, 0, 4, 1, 4, 2, 3, 3]],
  9: [[0.4, 0, 3, 0, 4, 1, 4, 5, 3, 6, 1, 6, 0, 5, 0, 3.6, 1, 2.6, 4, 2.6]],
  '.': [[1.6, 0, 2.4, 0, 2.4, 0.8, 1.6, 0.8, 1.6, 0]],
  ',': [[2.2, 0.8, 2.2, 0, 1.4, -1.2]],
  ':': [[1.6, 0, 2.4, 0, 2.4, 0.8, 1.6, 0.8, 1.6, 0], [1.6, 3.6, 2.4, 3.6, 2.4, 4.4, 1.6, 4.4, 1.6, 3.6]],
  '-': [[0.8, 3, 3.2, 3]],
  '+': [[0.6, 3, 3.4, 3], [2, 1.6, 2, 4.4]],
  '/': [[0.6, 0, 3.4, 6]],
  '·': [[1.7, 2.7, 2.3, 2.7, 2.3, 3.3, 1.7, 3.3, 1.7, 2.7]],
  ' ': [],
});
const LABEL_ADVANCE = 5;

function labelGlyph(ch, text) {
  const g = LABEL_GLYPHS[ch];
  if (!g) throw new Error(`${CARD_ID}: stroke font has no glyph for "${ch}" in "${text}"`);
  return g;
}

/** Width of a stroke-font label at a cap height (px). Throws on a missing glyph. */
export function latinWidth(text, capPx, track = 0.6) {
  const s = capPx / 6;
  let n = 0;
  for (const ch of String(text)) {
    labelGlyph(ch, text);
    n++;
  }
  return n ? (n * (LABEL_ADVANCE + track) - 1 - track) * s : 0;
}

function drawLabel(c, text, x, base, capPx, color, align = 'left', track = 0.6) {
  const w = latinWidth(text, capPx, track);
  const s = capPx / 6;
  let cx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  c.strokeStyle = color;
  c.lineWidth = Math.max(1, capPx * 0.14);
  c.lineCap = 'square';
  c.lineJoin = 'miter';
  c.beginPath();
  for (const ch of String(text)) {
    for (const poly of labelGlyph(ch, text)) {
      for (let i = 0; i < poly.length; i += 2) {
        const gx = cx + poly[i] * s;
        const gy = base - poly[i + 1] * s;
        if (i === 0) c.moveTo(gx, gy);
        else c.lineTo(gx, gy);
      }
    }
    cx += (LABEL_ADVANCE + track) * s;
  }
  c.stroke();
  return w;
}

// ---------------------------------------------------------------------------------------------------------------
// Text from the font subsets. Runs are split by script: figures and the few Latin letters Barlow carries go to
// Barlow, everything else to the sans; spaces are fixed gaps so no space glyph is ever asked of a fallback font.

const FIG_CHARS = new Set([...'0123456789.:%·AIKMkm']);

function runsOf(text) {
  const runs = [];
  for (const ch of String(text)) {
    const kind = ch === ' ' ? 'gap' : FIG_CHARS.has(ch) ? 'fig' : 'zh';
    const last = runs.at(-1);
    if (last && last.kind === kind) last.s += ch;
    else runs.push({ kind, s: ch });
  }
  return runs;
}

function mixedWidth(c, text, px, zhWeight = 700, figWeight = 500) {
  let w = 0;
  for (const r of runsOf(text)) {
    if (r.kind === 'gap') w += r.s.length * px * 0.28;
    else {
      c.font = r.kind === 'fig' ? FIG(figWeight, px) : SANS(zhWeight, px);
      w += c.measureText(r.s).width;
    }
  }
  return w;
}

function drawMixed(c, text, x, base, px, color, { align = 'left', zhWeight = 700, figWeight = 500 } = {}) {
  const w = mixedWidth(c, text, px, zhWeight, figWeight);
  let cx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  c.fillStyle = color;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  for (const r of runsOf(text)) {
    if (r.kind === 'gap') {
      cx += r.s.length * px * 0.28;
      continue;
    }
    c.font = r.kind === 'fig' ? FIG(figWeight, px) : SANS(zhWeight, px);
    c.fillText(r.s, cx, base);
    cx += c.measureText(r.s).width;
  }
  return w;
}

/** Code-drawn T, minus and plus, matched to the condensed Barlow figures (Barlow's subset has none of them). */
function drawSign(c, kind, x, base, cap, color) {
  c.fillStyle = color;
  const t = cap * 0.15;
  if (kind === 'T') {
    c.fillRect(x, base - cap, cap * 0.64, t);
    c.fillRect(x + cap * 0.32 - t / 2, base - cap, t, cap);
    return cap * 0.72;
  }
  const y = base - cap * 0.5 - t / 2;
  c.fillRect(x + cap * 0.04, y, cap * 0.5, t);
  if (kind === '+') c.fillRect(x + cap * 0.29 - t / 2, base - cap * 0.75, t, cap * 0.5);
  return cap * 0.6;
}

/** Figures in fixed slots so a ticking second never shifts its neighbours. Returns the drawn width. */
function slotWidth(c, px) {
  c.font = FIG(500, px);
  let w = 0;
  for (const d of '0123456789') w = Math.max(w, c.measureText(d).width);
  return w * SQUEEZE;
}

function drawSlots(c, str, x, base, px, color) {
  const dw = slotWidth(c, px);
  c.font = FIG(500, px);
  c.fillStyle = color;
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  let cx = x;
  for (const ch of str) {
    const sw = /[0-9]/.test(ch) ? dw : c.measureText(ch).width * SQUEEZE;
    c.save();
    c.translate(cx + sw / 2, base);
    c.scale(SQUEEZE, 1);
    c.fillText(ch, 0, 0);
    c.restore();
    cx += sw;
  }
  c.textAlign = 'left';
  return cx - x;
}

/** x offsets of every character slot of a clock string; the selftest uses it to prove the digits never move. */
export function slotLayout(c, str, px) {
  const dw = slotWidth(c, px);
  c.font = FIG(500, px);
  const xs = [];
  let cx = 0;
  for (const ch of str) {
    xs.push(cx);
    cx += /[0-9]/.test(ch) ? dw : c.measureText(ch).width * SQUEEZE;
  }
  return xs;
}

// ---------------------------------------------------------------------------------------------------------------
// Pictograms for the control strip and the sea clock.

function pictogram(c, kind, cx, cy, r, color) {
  c.save();
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = Math.max(1, r * 0.22);
  c.lineCap = 'round';
  c.beginPath();
  if (kind === 'anchor') {
    c.arc(cx, cy - r * 0.72, r * 0.22, 0, Math.PI * 2);
    c.moveTo(cx, cy - r * 0.5);
    c.lineTo(cx, cy + r * 0.85);
    c.moveTo(cx - r * 0.45, cy - r * 0.2);
    c.lineTo(cx + r * 0.45, cy - r * 0.2);
    c.moveTo(cx - r * 0.8, cy + r * 0.25);
    c.quadraticCurveTo(cx - r * 0.6, cy + r * 0.9, cx, cy + r * 0.85);
    c.quadraticCurveTo(cx + r * 0.6, cy + r * 0.9, cx + r * 0.8, cy + r * 0.25);
  } else if (kind === 'wheel') {
    c.arc(cx, cy, r * 0.58, 0, Math.PI * 2);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      c.moveTo(cx + Math.cos(a) * r * 0.15, cy + Math.sin(a) * r * 0.15);
      c.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
  } else if (kind === 'fish') {
    c.ellipse(cx - r * 0.15, cy, r * 0.62, r * 0.36, 0, 0, Math.PI * 2);
    c.moveTo(cx + r * 0.45, cy);
    c.lineTo(cx + r * 0.95, cy - r * 0.4);
    c.lineTo(cx + r * 0.95, cy + r * 0.4);
    c.closePath();
  } else if (kind === 'eye-open' || kind === 'eye-shut') {
    c.moveTo(cx - r, cy);
    c.quadraticCurveTo(cx, cy - r * (kind === 'eye-open' ? 0.9 : 0.15), cx + r, cy);
    c.quadraticCurveTo(cx, cy + r * (kind === 'eye-open' ? 0.9 : 0.15), cx - r, cy);
  }
  c.stroke();
  if (kind === 'eye-open') {
    c.beginPath();
    c.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
    c.fill();
  }
  c.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// Code-drawn footage. Each scene writes display RGB in 0..1 for frame coordinates (u, v) at mission second m.

const smooth01 = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
const win = (x, a, b) => clamp((x - a) / (b - a), 0, 1);

function dawnSky(u, v, hz, m, out, sunU = 0.72, warmth = 1) {
  const g = clamp(v / hz, 0, 1);
  const top = [0.05, 0.08, 0.14];
  const mid = [0.2, 0.21, 0.29];
  const low = [0.74 * warmth + 0.2 * (1 - warmth), 0.5, 0.36 + 0.1 * (1 - warmth)];
  const k = g < 0.6 ? g / 0.6 : 1;
  let r = g < 0.6 ? lerp(top[0], mid[0], k) : lerp(mid[0], low[0], (g - 0.6) / 0.4);
  let gg = g < 0.6 ? lerp(top[1], mid[1], k) : lerp(mid[1], low[1], (g - 0.6) / 0.4);
  let b = g < 0.6 ? lerp(top[2], mid[2], k) : lerp(mid[2], low[2], (g - 0.6) / 0.4);
  const dx = (u - sunU) * ASP;
  const dy = v - (hz - 0.015);
  const d2 = dx * dx + dy * dy * 3;
  const sun = Math.exp(-d2 / 0.0016) * 0.9 + Math.exp(-d2 / 0.04) * 0.3 * warmth;
  r += sun;
  gg += sun * 0.72;
  b += sun * 0.45;
  const cloud = valueNoise2d(u * 3.2 + m * 0.012, v * 15, 11);
  const band = smooth01((cloud - 0.55) / 0.25) * (1 - g * 0.6);
  r = lerp(r, r * 0.55 + 0.05, band);
  gg = lerp(gg, gg * 0.55 + 0.05, band);
  b = lerp(b, b * 0.6 + 0.07, band);
  out[0] = r;
  out[1] = gg;
  out[2] = b;
}

function glowAt(u, v, x, y, rad) {
  const dx = (u - x) * ASP;
  const dy = v - y;
  return Math.exp(-(dx * dx + dy * dy) / (rad * rad));
}

const HARBOUR_BOATS = Object.freeze([
  Object.freeze({ x: 0.3, y: 0.66, s: 0.9, ph: 0.4 }),
  Object.freeze({ x: 0.47, y: 0.62, s: 0.7, ph: 2.1 }),
  Object.freeze({ x: 0.63, y: 0.7, s: 1.15, ph: 1.2 }),
  Object.freeze({ x: 0.84, y: 0.64, s: 0.85, ph: 3.3 }),
]);
const PORT_HZ = 0.55;

function lighthouseLamp(m, phase = 0) {
  const pulse = Math.pow(Math.max(0, Math.cos((m + phase) * Math.PI)), 12) * 0.6;
  const reply = 3 * Math.exp(-(((m + 2) / 0.22) ** 2));
  return 0.25 + pulse + reply;
}

function boatShape(u, v, bx, by, s) {
  // returns 0 water / 1 hull / 2 cabin / 3 mast, in aspect-corrected boat space
  const x = ((u - bx) * ASP) / s;
  const y = (v - by) / s;
  if (y <= 0 && y > -0.032) {
    const half = lerp(0.055, 0.085, (y + 0.032) / 0.032 < 0 ? 0 : 1 - (y + 0.032) / 0.032);
    if (Math.abs(x) < half && x > -0.09 + (-y) * 0.6) return 1;
  }
  if (y <= -0.032 && y > -0.06 && x > -0.018 && x < 0.03) return 2;
  if (Math.abs(x + 0.035) < 0.003 && y <= -0.032 && y > -0.15) return 3;
  return 0;
}

function scenePort(u, v, m, out) {
  const hz = PORT_HZ;
  if (v < hz) {
    dawnSky(u, v, hz, m, out);
    const hill = hz - 0.03 - 0.035 * valueNoise2d(u * 5, 3, 5);
    if (u > 0.36 && v > hill) {
      out[0] = lerp(0.08, out[0], 0.28);
      out[1] = lerp(0.09, out[1], 0.28);
      out[2] = lerp(0.13, out[2], 0.28);
      const cell = Math.floor(u * 140);
      if (hash1d(cell, 9) > 0.72 && v > hz - 0.012) {
        const lamp = Math.exp(-((((u - (cell + 0.5) / 140) * ASP) ** 2) + (v - hz + 0.006) ** 2) / 0.000008);
        out[0] += lamp * 0.9;
        out[1] += lamp * 0.62;
        out[2] += lamp * 0.3;
      }
    }
    // the breakwater and its lighthouse
    if (u < 0.4 && v > hz - 0.012) {
      out[0] = 0.04;
      out[1] = 0.045;
      out[2] = 0.055;
    }
    if (Math.abs(u - 0.12) < 0.0065 && v > hz - 0.12 && v < hz - 0.012) {
      const lit = 0.35 + 0.4 * win(u, 0.1135, 0.1265);
      out[0] = 0.52 * lit;
      out[1] = 0.49 * lit;
      out[2] = 0.46 * lit;
    }
  } else {
    const z = (v - hz) / (1 - hz);
    const wob = (valueNoise2d(u * 70, v * 260 + m * 1.4, 21) - 0.5) * (0.01 + 0.03 * z);
    dawnSky(u + wob * 0.4, hz - (v - hz) * 0.9 + wob, hz, m, out);
    out[0] *= 0.5;
    out[1] *= 0.56;
    out[2] *= 0.66;
    const col = Math.exp(-(((u - 0.72) / (0.012 + 0.07 * z)) ** 2));
    const glint = smooth01((valueNoise2d(u * 90, v * 300 + m * 2, 23) - 0.62) / 0.15) * col;
    out[0] += glint * 0.9;
    out[1] += glint * 0.7;
    out[2] += glint * 0.45;
  }
  // lighthouse lamp (the reply at T-2 is its long flash)
  const lamp = lighthouseLamp(m);
  const lg = glowAt(u, v, 0.12, hz - 0.128, 0.01) + glowAt(u, v, 0.12, hz - 0.128, 0.05) * 0.25;
  out[0] += lg * lamp * 0.95;
  out[1] += lg * lamp * 0.85;
  out[2] += lg * lamp * 0.7;
  if (v > hz) {
    const refl = Math.exp(-((((u - 0.12) * ASP) / 0.006) ** 2)) * Math.exp(-(v - hz) / 0.12) * lamp * 0.35;
    out[0] += refl;
    out[1] += refl * 0.85;
    out[2] += refl * 0.65;
  }
  // moored boats; after zero they sail out to the right
  for (let i = 0; i < HARBOUR_BOATS.length; i++) {
    const b = HARBOUR_BOATS[i];
    const bx = b.x + (m > 0 ? 0.03 * m * (1 + i * 0.25) : 0);
    const by = b.y + 0.004 * Math.sin(m * 1.7 + b.ph);
    const shape = boatShape(u, v, bx, by, b.s);
    if (shape) {
      const rim = shape === 1 ? 0.05 * win(by - v, 0.03 * b.s, 0) : 0;
      out[0] = 0.03 + rim;
      out[1] = 0.03 + rim * 0.8;
      out[2] = 0.04 + rim * 0.7;
    } else if (v > by && v < by + 0.03 * b.s && Math.abs((u - bx) * ASP) < 0.08 * b.s) {
      const k = 0.55 * (1 - (v - by) / (0.03 * b.s));
      out[0] *= 1 - k;
      out[1] *= 1 - k;
      out[2] *= 1 - k;
    }
    const lx = bx - (0.035 * b.s) / ASP;
    const ly = by - 0.148 * b.s;
    const flick = 0.85 + 0.15 * Math.sin(m * 9 + b.ph * 5);
    const lg2 = glowAt(u, v, lx, ly, 0.006 * b.s) + glowAt(u, v, lx, ly, 0.03 * b.s) * 0.3;
    out[0] += lg2 * 1.1 * flick;
    out[1] += lg2 * 0.7 * flick;
    out[2] += lg2 * 0.3 * flick;
    if (v > by) {
      const streak = Math.exp(-((((u - lx) * ASP) / (0.004 + 0.02 * (v - by))) ** 2)) * Math.exp(-(v - by) / 0.09)
        * (0.5 + valueNoise2d(u * 40, v * 400 + m * 3, 31));
      out[0] += streak * 0.45 * flick;
      out[1] += streak * 0.3 * flick;
      out[2] += streak * 0.12 * flick;
    }
  }
}

// --- the open sea and the Kun ---

const SEA_HZ = 0.4;
const KUN = Object.freeze({ u: 0.6, v: 0.63, half: 0.36 });

/** Two-octave value noise on equal x/y scales, so foam and hide never read as stretched blocks. */
function fbm2(x, y, seed) {
  return valueNoise2d(x, y, seed) * 0.62 + valueNoise2d(x * 2.13 + 7.1, y * 2.13 + 3.7, seed + 1) * 0.38;
}

function kunRise(m) {
  return 0.15 + 0.6 * win(m, -7, 0);
}

export function backHeight(m) {
  return m < 0 ? 0 : 0.15 * (1 - (1 - win(m, 0, 1.1)) ** 3) + 0.02 * win(m, 1.1, 3);
}

function sceneSea(u, v, m, out) {
  const hz = SEA_HZ;
  if (v < hz) {
    const g = v / hz;
    out[0] = lerp(0.11, 0.55, g * g);
    out[1] = lerp(0.14, 0.5, g * g);
    out[2] = lerp(0.18, 0.47, g * g);
    const smear = glowAt(u, v, 0.3, hz - 0.06, 0.18) * 0.35;
    out[0] += smear;
    out[1] += smear * 0.8;
    out[2] += smear * 0.6;
    const cl = valueNoise2d(u * 2.5 + m * 0.01, v * 8, 41) * 0.6 + valueNoise2d(u * 7, v * 22, 43) * 0.4;
    const shade = 0.75 + 0.45 * (cl - 0.5);
    out[0] *= shade;
    out[1] *= shade;
    out[2] *= shade;
  } else {
    const z = (v - hz) / (1 - hz);
    const pz = 1 / (z + 0.06);
    const X = (u - 0.5) * ASP * pz * 1.4;
    const Y = pz * 2.2 + m * 0.55;
    const n = valueNoise2d(X, Y, 51) * 0.62 + valueNoise2d(X * 2.4 + m * 0.2, Y * 2.4, 53) * 0.38;
    const fres = Math.pow(1 - z, 3);
    const shade = 0.72 + (n - 0.5) * 1.1;
    out[0] = lerp(0.03, 0.46, fres) * shade;
    out[1] = lerp(0.075, 0.43, fres) * shade;
    out[2] = lerp(0.095, 0.42, fres) * shade;
    // the sleeping shape below, darker as it rises
    const bx = (u - KUN.u - 0.004 * m) * ASP;
    const ex = bx / KUN.half;
    const ey = (v - KUN.v - 0.02) / 0.06;
    const body = smooth01(1 - Math.sqrt(ex * ex + ey * ey));
    const dark = m < 0 ? kunRise(m) * body : body * 0.7;
    out[0] *= 1 - dark;
    out[1] *= 1 - dark * 0.9;
    out[2] *= 1 - dark * 0.85;
    // the sounding ping: a foam ring spreading on the surface
    const age = m + 5.6;
    if (age > 0 && age < 2.2) {
      const ry = (v - KUN.v) * 3.2;
      const r = Math.sqrt(bx * bx + ry * ry);
      const ring = Math.exp(-(((r - age * 0.12) / 0.008) ** 2)) * (1 - age / 2.2);
      const broken = smooth01((valueNoise2d(Math.atan2(ry, bx) * 9, age * 2, 57) - 0.3) / 0.4);
      out[0] += ring * broken * 0.6;
      out[1] += ring * broken * 0.65;
      out[2] += ring * broken * 0.7;
    }
    // the water starts to boil over it in the last second and a half
    const boil = win(m, -1.5, 0) * (m < 0.6 ? 1 : 1 - win(m, 0.6, 2.5));
    if (boil > 0 && body > 0.02) {
      const f = smooth01((fbm2(bx * 34, (v - KUN.v) * 34 * 2.4 + m * 0.9, 59) - (0.78 - 0.3 * boil)) / 0.2) * body;
      out[0] += f * 0.5;
      out[1] += f * 0.54;
      out[2] += f * 0.57;
    }
  }
  if (m >= 0) breach(u, v, m, out);
}

function backTop(X, H) {
  if (Math.abs(X) >= 1) return 0;
  const hump = Math.pow(1 - X * X, 0.55) * (X < 0 ? 1 : 1 - 0.28 * X);
  const ridge = Math.pow(Math.max(0, Math.sin(X * 17 + 0.6)), 6) * 0.05 * (1 - Math.abs(X));
  return H * (hump + ridge);
}

function breach(u, v, m, out) {
  const H = backHeight(m);
  const bx = (u - KUN.u) * ASP;
  const by = v - KUN.v; // positive below the waterline
  const X = bx / KUN.half;
  const ax = Math.abs(X);
  const top = backTop(X, H);
  // the back: dark wet hide, a thin sky rim, a broad soft sheen, sheets of water running down
  if (ax < 1 && by >= -top && by <= 0) {
    const e = (by + top) / Math.max(1e-4, top);
    const rim = Math.exp(-e * 16) * 0.42;
    const warm = smooth01(-X * 1.5) * 0.5 + 0.5;
    const sheen = Math.exp(-(((e - 0.28) / 0.16) ** 2)) * 0.09;
    const hide = (fbm2(bx * 22, by * 22, 61) - 0.5) * 0.05;
    const sheet = smooth01((valueNoise2d(bx * 70, by * 9 - m * 1.6, 63) - 0.58) / 0.3) * 0.07 * (0.3 + e);
    const r = 0.04 + rim * (0.55 + 0.35 * warm) + sheen + hide + sheet;
    const g = 0.05 + rim * (0.58 + 0.12 * warm) + sheen * 1.05 + hide + sheet * 1.05;
    const b = 0.062 + rim * 0.66 + sheen * 1.15 + hide + sheet * 1.1;
    out[0] = r;
    out[1] = g;
    out[2] = b;
  }
  // churned white water where the back cuts the surface: a bright lip on the cut and foam trailing below it,
  // streaky along the surface (it lies flat in perspective), heavier at both ends
  const near = Math.exp(-Math.max(0, ax - 1) / 0.12);
  if (near > 0.02 && by > -0.07 && by < 0.14) {
    const ends = 0.5 + 0.7 * smooth01((ax - 0.55) / 0.45);
    const band = 0.006 + 0.01 * ends;
    const churn = fbm2(bx * 24 + m * 0.5, by * 95 - m * 0.6, 65);
    const lip = Math.exp(-((by / band) ** 2)) * (0.55 + 0.45 * churn);
    const below = by > 0 ? Math.exp(-by / (0.012 + 0.02 * ends)) * smooth01((churn - 0.42) / 0.3) * 0.75 : 0;
    const foam = Math.min(1, (lip + below) * near * win(m, 0, 0.2));
    out[0] = lerp(out[0], 0.78, foam);
    out[1] = lerp(out[1], 0.8, foam);
    out[2] = lerp(out[2], 0.82, foam);
  }
  // spray veil lifting off the back, strongest at the ends, gone after two seconds
  const above = -by - top;
  if (above > 0 && near > 0.02) {
    const where = 0.35 + 0.65 * Math.exp(-(((ax - 0.85) / 0.3) ** 2));
    const life = win(m, 0, 0.2) * (1 - win(m, 0.8, 2.4));
    const veil = Math.exp(-above / (0.03 + 0.05 * win(m, 0, 1))) * where * near * life
      * smooth01((fbm2(bx * 16, (by + m * 0.05) * 16, 69) - 0.35) / 0.35);
    const a = Math.min(1, veil * 0.45);
    out[0] = lerp(out[0], 0.76, a);
    out[1] = lerp(out[1], 0.79, a);
    out[2] = lerp(out[2], 0.82, a);
  }
  // the blow, rising from the head and leaning downwind
  const holeX = -0.62;
  const holeBx = holeX * KUN.half;
  const holeBy = -backTop(holeX, H);
  const tall = 0.2 * win(m, 0.4, 1.6);
  const hy = holeBy - by;
  if (tall > 0.003 && hy > 0 && hy < tall * 1.2) {
    const h = hy / tall;
    const sx = bx - holeBx - 0.05 * h * h;
    const wide = 0.008 + 0.05 * h;
    const d = Math.exp(-((sx / wide) ** 2)) * Math.pow(Math.max(0, 1 - h / 1.2), 0.5)
      * (0.45 + fbm2(bx * 30, by * 30 + m * 1.5, 71)) * smooth01(h / 0.06);
    const a = Math.min(1, d * 0.65);
    out[0] = lerp(out[0], 0.84, a);
    out[1] = lerp(out[1], 0.86, a);
    out[2] = lerp(out[2], 0.88, a);
  }
  // birds lifting off the spray and climbing away
  if (m > 0.6) {
    const age = m - 0.6;
    for (let i = 0; i < 7; i++) {
      const bu = KUN.u - 0.1 + 0.035 * i + 0.035 * age * (0.6 + hash1d(i, 73));
      const bv = KUN.v - 0.1 - 0.012 * (i % 3) - 0.07 * age * (0.6 + hash1d(i, 75));
      const sz = 0.009 + 0.004 * hash1d(i, 77) + 0.0015 * age;
      const flap = 0.35 + 0.45 * Math.sin(m * 11 + i * 1.7);
      const dx = ((u - bu) * ASP) / sz;
      const dy = (v - bv) / sz;
      const adx = Math.abs(dx);
      if (adx < 1.2 && Math.abs(dy + adx * flap) < 0.16 + 0.1 * (1 - adx)) {
        out[0] = 0.04;
        out[1] = 0.045;
        out[2] = 0.055;
      }
    }
  }
}

// --- the harbour bell ---

const STRIKES = Object.freeze([-6.6, -4.8]);

export function bellSwing(m) {
  let a = 0;
  for (const s of STRIKES) {
    if (m > s) a += 0.17 * Math.exp(-1.1 * (m - s)) * Math.sin(2 * Math.PI * 0.9 * (m - s));
  }
  return a;
}

function sceneBell(u, v, m, out) {
  // dawn behind the tower, timber posts and a cross beam
  const g = v;
  out[0] = lerp(0.26, 0.62, g);
  out[1] = lerp(0.25, 0.44, g);
  out[2] = lerp(0.33, 0.33, g);
  const glow = glowAt(u, v, 0.66, 0.95, 0.35) * 0.4;
  out[0] += glow;
  out[1] += glow * 0.7;
  out[2] += glow * 0.4;
  const post = (u > 0.06 && u < 0.19) || (u > 0.81 && u < 0.94);
  if (post || v < 0.11) {
    const grainLine = valueNoise2d(post ? u * 9 : u * 80, post ? v * 70 : v * 9, 81);
    const edge = post ? (u < 0.5 ? win(u, 0.06, 0.19) : win(u, 0.81, 0.94)) : win(v, 0, 0.11);
    const shade = 0.6 + 0.5 * grainLine;
    out[0] = (0.15 + 0.05 * edge) * shade;
    out[1] = (0.095 + 0.03 * edge) * shade;
    out[2] = (0.06 + 0.02 * edge) * shade;
  }
  // the bell, swinging about its yoke
  const th = bellSwing(m);
  const dx = (u - 0.5) * ASP;
  const dy = v - 0.1;
  const lx = dx * Math.cos(th) + dy * Math.sin(th);
  const ly = -dx * Math.sin(th) + dy * Math.cos(th);
  const s = (ly - 0.08) / 0.58;
  if (ly > 0.02 && ly < 0.09 && Math.abs(lx) < 0.03) {
    out[0] = 0.12;
    out[1] = 0.09;
    out[2] = 0.07;
  }
  if (s > 0 && s < 1) {
    // rounded shoulders, a straight waist and a flared lip: a temple bell, not a cone
    const w = s < 0.16 ? 0.15 * Math.sqrt(1 - ((0.16 - s) / 0.16) ** 2) : 0.15 + 0.05 * ((s - 0.16) / 0.84) ** 1.6 + (s > 0.86 ? 0.03 * ((s - 0.86) / 0.14) ** 2 : 0);
    if (Math.abs(lx) < w) {
      const nx = lx / w;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx));
      const shoulder = s < 0.16 ? 0.25 * (1 - s / 0.16) : 0;
      let diff = clamp(0.5 * nx + 0.62 * nz + 0.12 + shoulder, 0, 1.1);
      let spec = Math.exp(-(((nx - 0.45) / 0.08) ** 2)) * 0.6 * (1 + 0.8 * Math.exp(-(((m + 6.6) * 3) ** 2)));
      // a lattice of cast bosses on the upper body
      if (s > 0.3 && s < 0.6) {
        const gx = nx * 3.5 + 0.5;
        const gy = (s - 0.3) * 13.3;
        const dx2 = gx - Math.round(gx);
        const dy2 = (gy - Math.floor(gy) - 0.5) * 0.7;
        const r2 = dx2 * dx2 + dy2 * dy2;
        if (r2 < 0.045 && Math.abs(nx) < 0.85) {
          const bump = 1 - r2 / 0.045;
          diff += 0.25 * bump * (0.5 + 0.5 * nx);
          spec += 0.5 * Math.exp(-((dx2 - 0.06) ** 2 + (dy2 + 0.06) ** 2) / 0.004) * (nx > -0.3 ? 1 : 0.3);
        }
      }
      const pat = smooth01((fbm2(lx * 30, ly * 30, 83) - 0.58) / 0.16) * 0.5;
      const band = Math.abs(s - 0.27) < 0.012 || Math.abs(s - 0.64) < 0.012 || Math.abs(s - 0.8) < 0.016 ? 0.5 : 1;
      let r = lerp(0.48, 0.2, pat) * diff * band + spec * 0.9;
      let gg = lerp(0.31, 0.29, pat) * diff * band + spec * 0.74;
      let b = lerp(0.14, 0.24, pat) * diff * band + spec * 0.5;
      if (s > 0.975) {
        r *= 0.35;
        gg *= 0.35;
        b *= 0.35;
      }
      out[0] = r;
      out[1] = gg;
      out[2] = b;
    }
  }
}

// --- the deep camera: the eye ---

export function eyeOpen(m) {
  if (m < -1) return 0.04;
  if (m < -0.4) return 0.04 + 0.12 * Math.sin(Math.PI * win(m, -1, -0.4));
  return 0.04 + 0.86 * smooth01(win(m, -0.2, 0.4));
}

function sceneDeep(u, v, m, out) {
  out[0] = lerp(0.05, 0.008, v);
  out[1] = lerp(0.19, 0.03, v);
  out[2] = lerp(0.21, 0.05, v);
  const ray = Math.pow(valueNoise2d((u - 0.5 - v * 0.35) * 7, m * 0.12, 91), 3) * (1 - v) * 0.45;
  out[0] += ray * 0.4;
  out[1] += ray * 0.75;
  out[2] += ray * 0.7;
  // drifting specks
  const gx = Math.floor(u * 48);
  const gy = Math.floor(v * 27);
  const h = hash2d(gx, gy, 93);
  if (h > 0.75) {
    const sx = (gx + hash2d(gx, gy, 95)) / 48;
    const sy = ((gy + hash2d(gx, gy, 97) - m * 0.3 * (0.3 + h)) % 27 + 27) % 27 / 27;
    const d = glowAt(u, v, sx, sy, 0.003);
    out[0] += d * 0.4;
    out[1] += d * 0.6;
    out[2] += d * 0.6;
  }
  // the hide around the eye
  const ex = ((u - 0.5) * ASP) / 0.34;
  const ey = (v - 0.55) / 0.2;
  const hide = smooth01(1.6 - Math.sqrt(ex * ex + ey * ey * 1.6));
  if (hide > 0) {
    const fold = 0.7 + 0.5 * valueNoise2d(u * 18 + valueNoise2d(u * 4, v * 4, 99) * 2, v * 40, 101);
    out[0] = lerp(out[0], 0.07 * fold, hide);
    out[1] = lerp(out[1], 0.1 * fold, hide);
    out[2] = lerp(out[2], 0.1 * fold, hide);
  }
  const open = eyeOpen(m);
  const ax = ((u - 0.5) * ASP) / 0.19;
  const ay = (v - 0.55) / 0.19;
  const lid = open * (1 - ax * ax);
  if (Math.abs(ax) < 1 && Math.abs(ay) < lid) {
    const ix = (u - 0.5) * ASP;
    const iy = v - 0.55;
    const rr = Math.sqrt(ix * ix + iy * iy) / 0.11;
    if (rr < 1) {
      const streak = valueNoise2d(Math.atan2(iy, ix) * 14, rr * 3, 103);
      const k = 0.55 + 0.45 * streak;
      out[0] = lerp(0.95, 0.62, rr) * k;
      out[1] = lerp(0.7, 0.36, rr) * k;
      out[2] = lerp(0.25, 0.08, rr) * k;
      if ((ix / 0.022) ** 2 + (iy / 0.085) ** 2 < 1) {
        out[0] = 0.01;
        out[1] = 0.012;
        out[2] = 0.015;
      }
      const hl = glowAt(u, v, 0.5 - 0.03 / ASP, 0.52, 0.012);
      out[0] += hl * 0.9;
      out[1] += hl * 0.9;
      out[2] += hl * 0.85;
    } else {
      out[0] = 0.09;
      out[1] = 0.07;
      out[2] = 0.05;
    }
  } else if (Math.abs(ax) < 1 && Math.abs(Math.abs(ay) - lid) < 0.06) {
    out[0] *= 0.4;
    out[1] *= 0.4;
    out[2] *= 0.4;
  }
}

// --- the dawn sky and the Dipper ---

const DIPPER = Object.freeze([[0.3, 0.3], [0.38, 0.27], [0.45, 0.31], [0.52, 0.35], [0.6, 0.33], [0.64, 0.46], [0.55, 0.49]]);

function sceneSky(u, v, m, out) {
  out[0] = lerp(0.02, 0.3, v * v);
  out[1] = lerp(0.04, 0.23, v * v);
  out[2] = lerp(0.1, 0.27, v * v);
  const dawn = Math.exp(-(1 - v) / 0.16) * (0.4 + 0.12 * win(m, -3, 3));
  out[0] += dawn;
  out[1] += dawn * 0.6;
  out[2] += dawn * 0.35;
  const gx = Math.floor(u * 80);
  const gy = Math.floor(v * 45);
  const h = hash2d(gx, gy, 111);
  if (h > 0.9 && v < 0.8) {
    const tw = 0.6 + 0.4 * Math.sin(m * (3 + h * 5) + h * 40);
    const d = glowAt(u, v, (gx + 0.5) / 80, (gy + 0.5) / 45, 0.0022) * tw * (1 - v);
    out[0] += d;
    out[1] += d;
    out[2] += d * 1.1;
  }
  for (let i = 0; i < DIPPER.length; i++) {
    const [sx, sy] = DIPPER[i];
    const tw = 0.8 + 0.2 * Math.sin(m * 4 + i * 2);
    const d = (glowAt(u, v, sx, sy, 0.004) + glowAt(u, v, sx, sy, 0.02) * 0.15) * tw;
    out[0] += d * 0.95;
    out[1] += d * 0.97;
    out[2] += d * 1.05;
  }
  const streak = smooth01((valueNoise2d(u * 4 + m * 0.03, v * 42, 113) - 0.62) / 0.2) * win(v, 0.62, 0.9);
  out[0] = lerp(out[0], 0.07, streak * 0.5);
  out[1] = lerp(out[1], 0.07, streak * 0.5);
  out[2] = lerp(out[2], 0.09, streak * 0.5);
}

// --- the bow of the lead boat ---

function sceneBow(u, v, m, out) {
  const roll = 0.025 * Math.sin(m * 1.3);
  const heave = 0.012 * Math.sin(m * 1.9 + 0.5);
  const cu = (u - 0.5) * ASP;
  const cv = v - 0.8;
  const ru = cu * Math.cos(roll) - cv * Math.sin(roll);
  const rv = cu * Math.sin(roll) + cv * Math.cos(roll);
  const U = ru / ASP + 0.5;
  const V = rv + 0.8 + heave;
  const hz = 0.45;
  const run = m > 0 ? m * 2.5 : 0;
  if (V < hz) {
    dawnSky(U, V, hz, m, out, 0.62, 0.8);
    if (V > hz - 0.018 && (U < 0.36 || U > 0.66)) {
      out[0] = 0.04;
      out[1] = 0.045;
      out[2] = 0.055;
    }
  } else {
    const z = (V - hz) / (1 - hz);
    const pz = 1 / (z + 0.05);
    const n = valueNoise2d((U - 0.5) * ASP * pz * 1.6, pz * 2.5 + m * 0.5 + run, 121);
    const fres = Math.pow(1 - z, 2.6);
    const sh = 0.75 + (n - 0.5);
    out[0] = lerp(0.04, 0.5, fres) * sh;
    out[1] = lerp(0.065, 0.42, fres) * sh;
    out[2] = lerp(0.085, 0.38, fres) * sh;
  }
  const lamp = lighthouseLamp(m, 0.3);
  const lg = glowAt(U, V, 0.36, hz - 0.03, 0.008) + glowAt(U, V, 0.36, hz - 0.03, 0.04) * 0.3;
  out[0] += lg * lamp;
  out[1] += lg * lamp * 0.85;
  out[2] += lg * lamp * 0.7;
  const rg = glowAt(U, V, 0.66, hz - 0.022, 0.006) * 0.9;
  out[0] += rg * 0.7;
  out[1] += rg * 0.85;
  out[2] += rg;
  // the prow, rising out of the bottom of the frame, with its lantern post
  const pv = v - 0.6;
  const half = pv * 0.95;
  const pxu = (u - 0.5) * ASP;
  if (pv > 0 && Math.abs(pxu) < half) {
    const plank = valueNoise2d(pxu * 8, v * 90, 123);
    const edge = smooth01((half - Math.abs(pxu)) / 0.02);
    const rim = (1 - edge) * 0.25;
    out[0] = 0.07 * (0.7 + 0.5 * plank) + rim * 0.8;
    out[1] = 0.05 * (0.7 + 0.5 * plank) + rim * 0.6;
    out[2] = 0.04 * (0.7 + 0.5 * plank) + rim * 0.4;
    if (m > 0) {
      const spray = smooth01((valueNoise2d(u * 60, v * 50 - m * 6, 125) - 0.55) / 0.2) * (1 - edge) * win(m, 0, 0.6);
      out[0] += spray * 0.5;
      out[1] += spray * 0.55;
      out[2] += spray * 0.6;
    }
  }
  if (Math.abs(pxu) < 0.006 && v > 0.5 && v < 0.62) {
    out[0] = 0.06;
    out[1] = 0.05;
    out[2] = 0.04;
  }
  const bl = glowAt(u, v, 0.5, 0.5, 0.008) + glowAt(u, v, 0.5, 0.5, 0.05) * 0.2;
  out[0] += bl * 1.1;
  out[1] += bl * 0.7;
  out[2] += bl * 0.3;
}

export const SCENES = Object.freeze({ PORT: scenePort, SEA: sceneSea, BELL: sceneBell, DEEP: sceneDeep, SKY: sceneSky, BOW: sceneBow });

// ---------------------------------------------------------------------------------------------------------------
// One grade for every source: a little contrast, a little less saturation, cool shadows, warm highlights, a light
// radial vignette and fine grain. Works on 0..255 bytes in place.

export function gradeOptions(state, p) {
  return { strength: p.grade, grain: p.grain, seed: (state?.frame ?? 0) * 7919 + 17 };
}

function gradeBytes(data, w, h, { strength, grain, seed }, x0 = 0, y0 = 0, fw = w, fh = h) {
  const con = 1 + 0.09 * strength;
  const sat = 1 - 0.12 * strength;
  const vig = 0.36 * Math.min(1, strength);
  for (let y = 0, i = 0; y < h; y++) {
    const vy = (y0 + y + 0.5) / fh - 0.5;
    for (let x = 0; x < w; x++, i += 4) {
      let r = data[i] / 255;
      let g = data[i + 1] / 255;
      let b = data[i + 2] / 255;
      r = (r - 0.5) * con + 0.5;
      g = (g - 0.5) * con + 0.5;
      b = (b - 0.5) * con + 0.5;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * sat;
      g = l + (g - l) * sat;
      b = l + (b - l) * sat;
      const hi = smoothstep(0.22, 0.78, l);
      r += strength * (0.032 * hi - 0.02 * (1 - hi));
      g += strength * 0.004 * hi;
      b += strength * (0.04 * (1 - hi) - 0.028 * hi);
      const vx = (x0 + x + 0.5) / fw - 0.5;
      const d = Math.sqrt(vx * vx * 1.1 + vy * vy * 1.25);
      const v = 1 - vig * smoothstep(0.2, 0.72, d);
      const n = grain > 0 ? (hash2d(x0 + x, y0 + y, seed) - 0.5) * grain * 2 : 0;
      data[i] = clamp((r * v + n) * 255, 0, 255);
      data[i + 1] = clamp((g * v + n) * 255, 0, 255);
      data[i + 2] = clamp((b * v + n) * 255, 0, 255);
    }
  }
}

function paintScene(img, scene, m, opts) {
  const { data, width: pw, height: ph } = img;
  const col = [0, 0, 0];
  for (let y = 0, i = 0; y < ph; y++) {
    const v = (y + 0.5) / ph;
    for (let x = 0; x < pw; x++, i += 4) {
      scene((x + 0.5) / pw, v, m, col);
      data[i] = clamp(col[0], 0, 1) * 255;
      data[i + 1] = clamp(col[1], 0, 1) * 255;
      data[i + 2] = clamp(col[2], 0, 1) * 255;
      data[i + 3] = 255;
    }
  }
  gradeBytes(data, pw, ph, opts);
}

/** Footage sizes: small cells get a 448-wide source, the big sea shot a 768-wide one. */
export const SOURCE_SIZE = Object.freeze({ lo: Object.freeze([448, 252]), hi: Object.freeze([768, 432]) });

function makeScratchCanvas(c, w, h) {
  const doc = c?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const cv = doc.createElement('canvas');
    cv.width = w;
    cv.height = h;
    return cv;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// HUD pieces. All coordinates are design pixels (1280 x 720); renderCanvas scales once.

function rgbaOf(hex, a) {
  const [r, g, b] = parseHexColor(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function chip(c, x, y, cam, accent) {
  const enW = latinWidth(cam.en, 7);
  c.font = SANS(700, 13);
  const codeW = c.measureText(cam.code).width;
  c.font = SANS(700, 14);
  const zhW = cam.zh ? c.measureText(cam.zh).width + 7 : 0;
  const w = 10 + 6 + 7 + codeW + 7 + zhW + enW + 10;
  c.fillStyle = HUE.chip;
  c.fillRect(x, y, w, 22);
  c.fillStyle = cam.sync === 'live' ? accent : HUE.dim;
  c.fillRect(x + 8, y + 8, 6, 6);
  c.font = SANS(700, 13);
  c.fillStyle = accent;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillText(cam.code, x + 21, y + 16);
  let cx = x + 21 + codeW + 7;
  if (cam.zh) {
    c.font = SANS(700, 14);
    c.fillStyle = HUE.ink;
    c.fillText(cam.zh, cx, y + 16.5);
    cx += zhW;
  }
  drawLabel(c, cam.en, cx, y + 14.5, 7, HUE.dim);
}

function syncBadge(c, x1, y, kind, accent) {
  const text = kind === 'live' ? 'LIVE SYNC' : 'SAME WINDOW';
  const w = 10 + 9 + 6 + latinWidth(text, 7) + 9;
  const x = x1 - w;
  c.fillStyle = HUE.chip;
  c.fillRect(x, y, w, 20);
  if (kind === 'window') {
    c.save();
    c.beginPath();
    c.rect(x, y, w, 20);
    c.clip();
    c.strokeStyle = 'rgba(123,134,140,0.3)';
    c.lineWidth = 1.5;
    for (let k = -24; k < w + 24; k += 6) {
      c.beginPath();
      c.moveTo(x + k, y + 20);
      c.lineTo(x + k + 20, y);
      c.stroke();
    }
    c.restore();
    c.strokeStyle = HUE.dim;
    c.lineWidth = 1;
    c.strokeRect(x + 0.5, y + 0.5, w - 1, 19);
    c.beginPath();
    c.arc(x + 12, y + 10, 3.2, 0, Math.PI * 2);
    c.stroke();
    drawLabel(c, text, x + 19, y + 13.5, 7, HUE.ink);
  } else {
    c.fillStyle = accent;
    c.beginPath();
    c.arc(x + 12, y + 10, 3.2, 0, Math.PI * 2);
    c.fill();
    drawLabel(c, text, x + 19, y + 13.5, 7, accent);
  }
}

function cropCover(sw, sh, w, h, fx = 0.5, fy = 0.5) {
  const a = w / h;
  let cw = sw;
  let ch = sh;
  if (sw / sh > a) cw = sh * a;
  else ch = sw / a;
  return [clamp(fx * sw - cw / 2, 0, sw - cw), clamp(fy * sh - ch / 2, 0, sh - ch), cw, ch];
}

const FOCUS = Object.freeze({ PORT: [0.5, 0.55], SEA: [0.58, 0.6], BELL: [0.5, 0.45], DEEP: [0.5, 0.55], SKY: [0.48, 0.45], BOW: [0.5, 0.6] });

function cellBorder(c, r, a, land, accent) {
  const [x, y, w, h] = r;
  if (a > 0.01) {
    c.globalAlpha = a;
    c.strokeStyle = HUE.line;
    c.lineWidth = 1;
    c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    c.globalAlpha = 1;
  }
  if (land > 0.01) {
    c.globalAlpha = land;
    c.strokeStyle = accent;
    c.lineWidth = 3;
    c.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3);
    c.globalAlpha = 1;
  }
}

function flagBar(c, rect, flag, accent) {
  const [x, y, , h] = rect;
  c.font = SANS(700, 17);
  const zhW = c.measureText(flag.zh).width;
  const tag = `${flag.en}  T${flag.at < 0 ? '-' : '+'}${Math.abs(flag.at).toFixed(1)}`;
  const w = 12 + zhW + 10 + latinWidth(tag, 7) + 14;
  const bh = 30;
  const by = y + h - bh - 10;
  c.save();
  c.globalAlpha = flag.a;
  c.beginPath();
  c.rect(x + 10, by, w * flag.slide, bh);
  c.clip();
  c.fillStyle = accent;
  c.fillRect(x + 10, by, w, bh);
  c.fillStyle = HUE.dark;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.fillText(flag.zh, x + 22, by + 21.5);
  drawLabel(c, tag, x + 22 + zhW + 10, by + 19, 7, HUE.dark);
  c.restore();
}

function standbySlot(c, sb) {
  const [x, y, w, h] = sb.rect;
  c.save();
  c.globalAlpha = sb.alpha;
  c.fillStyle = 'rgba(12,16,20,0.6)';
  c.fillRect(x, y, w, h);
  c.strokeStyle = 'rgba(123,134,140,0.55)';
  c.lineWidth = 1;
  c.setLineDash([6, 5]);
  c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  c.setLineDash([]);
  c.font = SANS(700, 15);
  c.fillStyle = HUE.dim;
  c.textAlign = 'center';
  c.fillText(CAMS[sb.id].code, x + w / 2, y + h / 2 - 6);
  c.textAlign = 'left';
  drawLabel(c, 'STANDBY', x + w / 2, y + h / 2 + 16, 7, HUE.dim, 'center');
  c.restore();
}

function controlStrip(c, x1, y, st, inverted, accent) {
  const segW = CONTROL.labels.map((l) => 22 + latinWidth(l, 6) + 8);
  const total = segW.reduce((a, b) => a + b + 3, -3);
  let x = x1 - total;
  for (let i = 0; i < segW.length; i++) {
    const w = segW[i];
    const act = i === st.active;
    const past = i < st.active;
    c.fillStyle = inverted ? 'rgba(11,12,13,0.12)' : 'rgba(255,255,255,0.06)';
    c.fillRect(x, y, w, 20);
    if (act) {
      c.fillStyle = inverted ? HUE.dark : accent;
      c.fillRect(x, y, w * st.fill, 20);
    }
    const fg = act ? (inverted ? accent : HUE.dark) : inverted ? 'rgba(11,12,13,0.6)' : past ? HUE.faint : HUE.dim;
    pictogram(c, CONTROL.icons[i], x + 11, y + 10, 6, fg);
    drawLabel(c, CONTROL.labels[i], x + 21, y + 13, 6, fg);
    x += w + 3;
  }
  return total;
}

function drawClock(c, rect, st, which, opts, accent) {
  const [x, y, w, h] = rect;
  if (w < 8 || h < 8) return;
  const ck = st.clock;
  const inv = ck.inverted;
  c.save();
  c.globalAlpha = opts.alpha;
  c.fillStyle = inv ? accent : opts.plate > 0.5 ? HUE.plate : HUE.panel;
  c.fillRect(x, y, w, h);
  if (ck.flipFlash > 0.01) {
    c.fillStyle = `rgba(255,255,255,${(ck.flipFlash * 0.8).toFixed(3)})`;
    c.fillRect(x, y, w, h);
  }
  c.strokeStyle = inv ? accent : HUE.line;
  c.lineWidth = 1;
  c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  const ink = inv ? HUE.dark : HUE.ink;
  const acc = inv ? HUE.dark : accent;
  const dim = inv ? 'rgba(11,12,13,0.62)' : HUE.dim;
  // header: the harbour clock says what it counts to and who has control; the sea clock says whether it is awake
  if (which === 'L') {
    drawMixed(c, inv ? '已发航' : '距发航', x + 14, y + 22, 13, dim, { zhWeight: 500 });
    if (w > 260) controlStrip(c, x + w - 12, y + 8, st.control, inv, accent);
    if (st.control.flash > 0.01) {
      c.fillStyle = `rgba(255,246,232,${st.control.flash.toFixed(3)})`;
      c.fillRect(x, y, w, h);
    }
  } else {
    const awake = st.sea.awake;
    c.font = SANS(700, 13);
    const pw = c.measureText(st.sea.status).width + 34;
    c.fillStyle = awake ? accent : 'rgba(255,255,255,0.07)';
    c.fillRect(x + 12, y + 8, pw, 20);
    pictogram(c, awake ? 'eye-open' : 'eye-shut', x + 24, y + 18, 7, awake ? HUE.dark : HUE.dim);
    drawMixed(c, st.sea.status, x + 36, y + 23, 13, awake ? HUE.dark : HUE.ink);
    drawLabel(c, 'SEA CLOCK', x + w - 14, y + 21.5, 7, dim, 'right');
  }
  // the digits fit the cell: sign + mm:ss in slots + a small tenth
  const head = 34;
  const foot = 18;
  const availH = h - head - foot;
  const probe = 100;
  const probeW = (0.72 + 0.6 + 0.08) * 0.7 * probe + slotWidth(c, probe) * 4 + c.measureText(':').width * SQUEEZE
    + slotWidth(c, probe * 0.42) * 1.4 + 0.05 * probe;
  const fs = Math.max(10, Math.min(availH / 0.8, ((w - 28) / probeW) * probe));
  const cap = fs * 0.7;
  const base = y + head + (availH + cap) / 2;
  let cx = x + 14;
  cx += drawSign(c, 'T', cx, base, cap, acc);
  cx += drawSign(c, ck.neg ? '-' : '+', cx, base, cap, acc) + cap * 0.08;
  c.save();
  c.beginPath();
  c.rect(x, base - cap * 1.08, w, cap * 1.16);
  c.clip();
  const dw = drawSlots(c, ck.mmss, cx, base - ck.drop * 0.12 * fs, fs, ink);
  c.restore();
  cx += dw + fs * 0.04;
  drawSlots(c, `.${ck.tenth}`, cx, base, fs * 0.42, dim);
  // ten segments: empties one per tenth before zero, fills after
  const n = 10;
  const gap = 3;
  const bw = (w - 28 - (n - 1) * gap) / n;
  const by = Math.min(base + Math.max(6, fs * 0.09), y + h - 9);
  for (let i = 0; i < n; i++) {
    c.fillStyle = i < ck.segs ? acc : inv ? 'rgba(11,12,13,0.18)' : 'rgba(255,255,255,0.1)';
    c.fillRect(x + 14 + i * (bw + gap), by, bw, Math.max(3, fs * 0.035));
  }
  c.restore();
}

function heardLabel(mm) {
  return `${mm < 0 ? '-' : '+'}${Math.abs(mm).toFixed(1)}`;
}

function drawList(c, rect, list, accent) {
  const [x, y, w, h] = rect;
  c.fillStyle = HUE.panel;
  c.fillRect(x, y, w, h);
  c.fillStyle = accent;
  c.fillRect(x + 12, y + 13, 6, 6);
  drawLabel(c, 'LIST', x + 24, y + 20, 8, accent);
  drawMixed(c, `已 ${list.done} · 未 ${list.left}`, x + w - 14, y + 22, 13, HUE.dim, { align: 'right', zhWeight: 500 });
  const top = y + 36;
  const rh = Math.min(46, (h - 46) / list.rows.length);
  list.rows.forEach((r, i) => {
    const ry = top + i * rh;
    const mid = ry + rh / 2;
    c.strokeStyle = r.passed ? accent : 'rgba(123,134,140,0.6)';
    c.lineWidth = 1.5;
    c.strokeRect(x + 14.5, mid - 7.5, 15, 15);
    if (r.passed) {
      c.fillStyle = accent;
      c.fillRect(x + 14, mid - 8, 16 * r.fill, 16);
      c.strokeStyle = HUE.dark;
      c.lineWidth = 2.2;
      c.beginPath();
      c.moveTo(x + 17.5, mid);
      c.lineTo(x + 21, mid + 3.5);
      c.lineTo(x + 27, mid - 4);
      c.stroke();
    }
    const fg = r.passed ? HUE.ink : HUE.dim;
    let cx = x + 40;
    cx += drawSign(c, 'T', cx, mid + 7, 13, fg);
    cx += drawSign(c, r.m < 0 ? '-' : '+', cx, mid + 7, 13, fg);
    drawMixed(c, String(Math.abs(r.m)), cx, mid + 7, 19, fg);
    drawMixed(c, r.zh, x + 92, mid + 7, 17, fg);
    c.font = SANS(700, 17);
    const zw = c.measureText(r.zh).width;
    if (w > 340) drawLabel(c, r.en, x + 100 + zw, mid + 6, 6, r.passed ? HUE.faint : 'rgba(123,134,140,0.7)');
    if (r.heardA > 0) {
      const lab = heardLabel(r.heard);
      const lw = latinWidth(lab, 7) + 30;
      c.globalAlpha = r.heardA;
      c.fillStyle = 'rgba(255,64,52,0.18)';
      c.fillRect(x + w - lw - 12, mid - 10, lw, 20);
      c.fillStyle = HUE.speak;
      [5, 10, 7, 12].forEach((bh, b) => c.fillRect(x + w - lw - 6 + b * 3.5, mid - bh / 2, 2, bh));
      drawLabel(c, lab, x + w - 18, mid + 3.5, 7, HUE.ink, 'right');
      c.globalAlpha = 1;
    }
    c.fillStyle = 'rgba(220,232,240,0.07)';
    c.fillRect(x + 12, ry + rh - 1, w - 24, 1);
  });
}

function drawDepth(c, rect, depth, m, accent) {
  const [x, y, w, h] = rect;
  c.fillStyle = HUE.panel;
  c.fillRect(x, y, w, h);
  c.fillStyle = accent;
  c.fillRect(x + 12, y + 13, 6, 6);
  drawLabel(c, 'DEPTH', x + 24, y + 20, 8, accent);
  drawLabel(c, 'SOUNDING · BY TIME', x + w - 14, y + 19.5, 6, HUE.dim, 'right');
  const gx = x + 34;
  const g0 = y + 44;
  const g1 = y + h - 18;
  const toY = (d) => lerp(g0, g1, d / DEPTH.from);
  c.strokeStyle = 'rgba(220,232,240,0.22)';
  c.lineWidth = 1;
  c.beginPath();
  c.moveTo(gx + 0.5, g0);
  c.lineTo(gx + 0.5, g1);
  c.stroke();
  c.strokeStyle = accent;
  c.setLineDash([4, 4]);
  c.beginPath();
  c.moveTo(gx - 14, g0 + 0.5);
  c.lineTo(x + w - 14, g0 + 0.5);
  c.stroke();
  c.setLineDash([]);
  for (const t of DEPTH.ticks) {
    const ty = toY(t);
    c.fillStyle = 'rgba(220,232,240,0.3)';
    c.fillRect(gx - 5, ty, 10, 1);
    drawMixed(c, String(t), gx - 9, ty + 4, 10, HUE.dim, { align: 'right', figWeight: 400 });
  }
  const d = depth.meters;
  const dy = toY(d);
  c.fillStyle = rgbaOf(accent, 0.35);
  c.fillRect(gx - 1, dy, 3, g1 - dy);
  pictogram(c, 'fish', gx + 18, dy, 9, accent);
  c.fillStyle = accent;
  c.beginPath();
  c.arc(gx + 0.5, dy, 4, 0, Math.PI * 2);
  c.fill();
  const big = Math.min(64, h * 0.3);
  const val = String(Math.round(d)).padStart(3, '0');
  const tx = x + w - 14 - slotWidth(c, big) * 3 - 20;
  drawSlots(c, val, tx, y + h * 0.62, big, HUE.ink);
  drawMixed(c, 'm', x + w - 14, y + h * 0.62, big * 0.4, HUE.dim, { align: 'right' });
  drawLabel(c, m < 0 ? 'BELOW SURFACE' : 'SURFACED', x + w - 14, y + h * 0.62 + 22, 7, m < 0 ? HUE.dim : accent, 'right');
}

function drawCall(c, rect, call, plate, accent) {
  const [x, y, w, h] = rect;
  if (w < 8 || h < 8) return;
  c.save();
  c.fillStyle = plate ? HUE.plate : HUE.panel;
  c.fillRect(x, y, w, h);
  c.strokeStyle = HUE.line;
  c.lineWidth = 1;
  c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  const who = SPEAKERS[call?.who ?? 'nav'];
  const sp = call?.speaking ?? 0;
  c.fillStyle = sp > 0 ? HUE.speak : 'rgba(255,64,52,0.35)';
  c.beginPath();
  c.arc(x + 18, y + 17, 4 + 1.5 * sp, 0, Math.PI * 2);
  c.fill();
  drawMixed(c, who.zh, x + 30, y + 22, 14, HUE.speak);
  c.font = SANS(700, 14);
  drawLabel(c, who.en, x + 38 + c.measureText(who.zh).width, y + 20.5, 7, HUE.dim);
  drawLabel(c, 'LIVE TRANSCRIPT', x + w - 14, y + 20.5, 7, HUE.dim, 'right');
  if (call) {
    const enCap = h > 160 ? 15 : 11;
    const enBase = h > 160 ? y + h * 0.42 : y + 54;
    let cx = x + 18;
    for (const wd of call.words) {
      if (wd.a <= 0) break;
      c.globalAlpha = wd.a;
      cx += drawLabel(c, wd.w, cx, enBase, enCap, HUE.ink) + enCap * 0.9;
      c.globalAlpha = 1;
    }
    if (call.cursor) {
      c.fillStyle = accent;
      c.fillRect(cx, enBase - enCap * 1.25, enCap * 0.62, enCap * 1.4);
    }
    const zhPx = h > 160 ? 52 : 34;
    const zhBase = h > 160 ? y + h - 34 : y + h - 16;
    const line = call.zh.filter((z) => z.a > 0).map((z) => z.s).join('');
    if (line) drawMixed(c, line, x + 18, zhBase, zhPx, HUE.ink);
  }
  c.restore();
}

function titlePackage(c, rect, title) {
  if (!rect || title.a <= 0.01) return;
  const [x, y, , h] = rect;
  const lift = (1 - title.rise) * 10;
  c.save();
  c.globalAlpha = title.a;
  const gy = y + h - 150;
  const gr = c.createLinearGradient(0, gy, 0, y + h);
  gr.addColorStop(0, 'rgba(7,9,11,0)');
  gr.addColorStop(1, 'rgba(7,9,11,0.82)');
  c.fillStyle = gr;
  c.fillRect(x, gy, rect[2], y + h - gy);
  c.fillStyle = HUE.ink;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.font = BRUSH(54);
  c.fillText(TITLE.brush, x + 18, y + h - 64 + lift);
  const bw = c.measureText(TITLE.brush).width;
  drawMixed(c, TITLE.zh, x + 26 + bw, y + h - 66 + lift, 26, HUE.ink);
  drawLabel(c, TITLE.en, x + 20, y + h - 38 + lift, 8, HUE.faint);
  drawMixed(c, TITLE.line, x + 20, y + h - 16 + lift, 13, HUE.dim, { figWeight: 400 });
  c.restore();
}

function endCard(c, rect, end, accent) {
  if (!rect || end.a <= 0.01) return;
  const [x, y, w, h] = rect;
  c.save();
  c.globalAlpha = end.a;
  const gy = y + h - 230;
  const gr = c.createLinearGradient(0, gy, 0, y + h);
  gr.addColorStop(0, 'rgba(7,9,11,0)');
  gr.addColorStop(1, 'rgba(7,9,11,0.86)');
  c.fillStyle = gr;
  c.fillRect(x, gy, w, y + h - gy);
  c.fillStyle = HUE.ink;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  c.font = BRUSH(92);
  c.fillText(END.brush, x + 26, y + h - 84);
  const bw = c.measureText(END.brush).width;
  drawMixed(c, END.zh, x + 38 + bw, y + h - 88, 40, HUE.ink);
  c.fillStyle = accent;
  c.fillRect(x + 28, y + h - 66, 260 * end.rule, 2);
  drawLabel(c, END.en, x + 28, y + h - 38, 11, HUE.ink);
  drawLabel(c, END.line, x + 28, y + h - 18, 7, HUE.dim);
  c.restore();
}

// ---------------------------------------------------------------------------------------------------------------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  const sources = new Map();

  function source(c, id, size, m, opts) {
    const key = `${id}:${size}`;
    let s = sources.get(key);
    if (!s) {
      const [w, h] = SOURCE_SIZE[size];
      const cv = makeScratchCanvas(c, w, h);
      if (!cv) return null;
      s = { cv, img: cv.getContext('2d').createImageData(w, h), w, h, stamp: '' };
      sources.set(key, s);
    }
    const stamp = `${m}|${opts.seed}|${opts.strength}|${opts.grain}`;
    if (s.stamp !== stamp) {
      paintScene(s.img, SCENES[id], m, opts);
      s.cv.getContext('2d').putImageData(s.img, 0, 0);
      s.stamp = stamp;
    }
    return s;
  }

  function drawCam(c, cell, st, p, accent) {
    const [x, y, w, h] = cell.rect;
    if (w < 2 || h < 2) return;
    const opts = gradeOptions(st, p);
    const size = w > 640 ? 'hi' : 'lo';
    c.save();
    c.beginPath();
    c.rect(x, y, w * cell.open, h);
    c.clip();
    if (cell.mix < 1) {
      const s = source(c, cell.id, size, st.m, opts);
      if (s) {
        const [fx, fy] = FOCUS[cell.id];
        const [sx, sy, sw, sh] = cropCover(s.w, s.h, w, h, fx, fy);
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        c.drawImage(s.cv, sx, sy, sw, sh, x, y, w, h);
      }
    }
    if (cell.mix > 0) mergeWindow(c, cell.rect, cell.mix, st, opts);
    c.restore();
    if (cell.chipA > 0.01 && w > 120) {
      c.save();
      c.globalAlpha = cell.chipA;
      c.beginPath();
      c.rect(x, y, w * cell.open, h);
      c.clip();
      chip(c, x + 10, y + 10, CAMS[cell.id], accent);
      if (w > 250) syncBadge(c, x + w - 10, y + 11, CAMS[cell.id].sync, accent);
      c.restore();
    }
    cellBorder(c, [x, y, w * cell.open, h], cell.chipA, cell.land, accent);
  }

  // A window onto the one full-screen picture at the cell's current place on screen.
  function mergeWindow(c, rect, mix, st, opts) {
    const s = source(c, 'SEA', 'hi', st.m, opts);
    if (!s) return;
    const [x, y, w, h] = rect;
    const kx = s.w / FRAME[0];
    const ky = s.h / FRAME[1];
    c.globalAlpha = mix;
    c.drawImage(s.cv, Math.max(0, x * kx), Math.max(0, y * ky), w * kx, h * ky, x, y, w, h);
    c.globalAlpha = 1;
  }

  function drawData(c, cell, st, p, accent) {
    const [x, y, w, h] = cell.rect;
    if (w < 2 || h < 2) return;
    c.save();
    c.beginPath();
    c.rect(x, y, w * cell.open, h);
    c.clip();
    if (cell.mix < 1) {
      if (cell.id === 'LIST') drawList(c, cell.rect, st.list, accent);
      else drawDepth(c, cell.rect, st.depth, st.m, accent);
    }
    if (cell.mix > 0) {
      c.fillStyle = HUE.ground;
      c.globalAlpha = cell.mix;
      c.fillRect(x, y, w, h);
      c.globalAlpha = 1;
      mergeWindow(c, cell.rect, cell.mix, st, gradeOptions(st, p));
    }
    c.restore();
    cellBorder(c, [x, y, w * cell.open, h], cell.chipA, cell.land, accent);
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const accent = p.accent;
    const c = ctx2d;
    c.save();
    c.scale(W / FRAME[0], H / FRAME[1]);
    c.fillStyle = HUE.ground;
    c.fillRect(0, 0, FRAME[0], FRAME[1]);
    for (const sb of st.standby) standbySlot(c, sb);
    const rects = {};
    for (const cell of st.cells) {
      rects[cell.id] = cell.rect;
      if (cell.kind === 'cam') drawCam(c, cell, st, p, accent);
      else if (cell.kind === 'data') drawData(c, cell, st, p, accent);
      else if (cell.kind === 'ghost') {
        c.save();
        c.beginPath();
        c.rect(...cell.rect);
        c.clip();
        mergeWindow(c, cell.rect, cell.mix, st, gradeOptions(st, p));
        c.restore();
      }
    }
    for (const f of st.flags) if (rects[f.cell] && !st.merge) flagBar(c, rects[f.cell], f, accent);
    // plates over full-screen footage get a dark ramp under them
    const plated = st.cells.find((cell) => cell.kind === 'hud' && cell.plate > 0);
    if (plated && rects.SEA && rects.SEA[2] >= FRAME[0] - 1) {
      const gr = c.createLinearGradient(0, 520, 0, FRAME[1]);
      gr.addColorStop(0, 'rgba(0,0,0,0)');
      gr.addColorStop(1, `rgba(0,0,0,${(0.75 * plated.plate).toFixed(3)})`);
      c.fillStyle = gr;
      c.fillRect(0, 520, FRAME[0], FRAME[1] - 520);
    }
    titlePackage(c, rects.PORT, st.title);
    for (const cell of st.cells) {
      if (cell.kind !== 'hud') continue;
      if (cell.id === 'call') {
        c.save();
        c.beginPath();
        c.rect(cell.rect[0], cell.rect[1], cell.rect[2] * cell.open, cell.rect[3]);
        c.clip();
        drawCall(c, cell.rect, st.call, cell.plate > 0.5, accent);
        c.restore();
      } else {
        drawClock(c, cell.rect, st, cell.id === 'clockL' ? 'L' : 'R', { alpha: cell.alpha, plate: cell.plate }, accent);
      }
    }
    if (!st.merge) endCard(c, rects.SEA, st.end, accent);
    if (st.zeroFlash > 0.005) {
      c.fillStyle = `rgba(255,246,232,${st.zeroFlash.toFixed(3)})`;
      c.fillRect(0, 0, FRAME[0], FRAME[1]);
    }
    c.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const out = new Uint8ClampedArray(rgba);
    gradeBytes(out, w, h, gradeOptions(lastState, lastState.params));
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
      sources.clear();
    },
  };
}
