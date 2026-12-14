// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 newsreel 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/newsreel/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/jittery-reel-bulletin, comp side.
// Three layers, in this order:
//   1. picture: ident packaging, the printed page, the chart, soft "archive" footage and grease-pencil marks,
//      all drawn in gate space and moved together by the gate weave and the slam jolts;
//   2. one silver print pass over the whole frame (1.37:1 gate mask, warm two-point tone ramp with a mild S-curve,
//      per-frame flicker, vignette, scratches that live several frames, one-frame dust, grain);
//   3. type: place cards, subtitle strip, chart labels and the clock odometer, sharp and steady on top.
// Every Latin line is drawn by the condensed stroke font below; Chinese and digits use only the repo font subsets.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, GATE_ASPECT, PARAMS_SPEC, evaluate } from './evaluate.mjs';

const REF_H = 720;
const REF_W = REF_H * GATE_ASPECT;
const SOFT = 2.3; // archive footage is drawn small and enlarged 2.3x: soft like an old transfer

const FACE = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', num: 'Barlow' });
const font = (weight, px, family) => `${weight} ${px}px "${family}"`;

const INK = 'rgb(30,29,27)';
const CREAM = 'rgb(243,238,228)';
const CREAM_DIM = 'rgb(214,207,193)';
const PLATE = 'rgba(13,12,10,0.82)';
const RULE = 'rgb(216,208,192)';
const OUTLINE = 'rgba(8,7,6,0.92)';
const PENCIL = 'rgba(248,245,236,0.94)';

/** The projected gate inside a frame of any size (pixels). */
export function gateBox(w, h) {
  const gw = Math.min(w, Math.round(h * GATE_ASPECT));
  return { x: Math.round((w - gw) / 2), w: gw, h, r: Math.max(2, Math.round(h * 0.024)) };
}

// ---- Condensed stroke font (cap height 1, y down, baseline at 1). ----

function arc(cx, cy, r, a0, a1, n = 10) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}
const glyph = (w, ...strokes) => Object.freeze({ w, strokes });
const P_BOWL = [[0, 1], [0, 0], [0.23, 0], ...arc(0.23, 0.27, 0.27, -90, 90), [0, 0.54]];
const C_OPEN = [...arc(0.26, 0.26, 0.26, -30, -180), [0, 0.74]];

export const STROKE_FONT = Object.freeze({
  A: glyph(0.54, [[0, 1], [0.27, 0], [0.54, 1]], [[0.1, 0.66], [0.44, 0.66]]),
  B: glyph(0.52, [[0, 0.5], [0, 0], [0.26, 0], ...arc(0.26, 0.25, 0.25, -90, 90), [0, 0.5]],
    [[0, 0.5], [0.27, 0.5], ...arc(0.27, 0.75, 0.25, -90, 90), [0, 1], [0, 0.5]]),
  C: glyph(0.52, [...C_OPEN, ...arc(0.26, 0.74, 0.26, 180, 30)]),
  D: glyph(0.52, [[0, 0], [0.26, 0], ...arc(0.26, 0.26, 0.26, -90, 0), [0.52, 0.74], ...arc(0.26, 0.74, 0.26, 0, 90), [0, 1], [0, 0]]),
  E: glyph(0.46, [[0.46, 0], [0, 0], [0, 1], [0.46, 1]], [[0, 0.5], [0.38, 0.5]]),
  F: glyph(0.44, [[0.44, 0], [0, 0], [0, 1]], [[0, 0.5], [0.36, 0.5]]),
  G: glyph(0.52, [...C_OPEN, ...arc(0.26, 0.74, 0.26, 180, 0), [0.52, 0.54], [0.3, 0.54]]),
  H: glyph(0.52, [[0, 0], [0, 1]], [[0.52, 0], [0.52, 1]], [[0, 0.5], [0.52, 0.5]]),
  I: glyph(0, [[0, 0], [0, 1]]),
  K: glyph(0.5, [[0, 0], [0, 1]], [[0.5, 0], [0, 0.64]], [[0.17, 0.46], [0.5, 1]]),
  M: glyph(0.64, [[0, 1], [0, 0], [0.32, 0.72], [0.64, 0], [0.64, 1]]),
  N: glyph(0.52, [[0, 1], [0, 0], [0.52, 1], [0.52, 0]]),
  O: glyph(0.52, [...arc(0.26, 0.26, 0.26, 180, 360), ...arc(0.26, 0.74, 0.26, 0, 180), [0, 0.26]]),
  P: glyph(0.5, P_BOWL),
  R: glyph(0.52, P_BOWL, [[0.24, 0.54], [0.52, 1]]),
  S: glyph(0.5, [...arc(0.25, 0.25, 0.24, -15, -270), ...arc(0.25, 0.745, 0.255, -90, 165)]),
  T: glyph(0.5, [[0, 0], [0.5, 0]], [[0.25, 0], [0.25, 1]]),
  U: glyph(0.52, [[0, 0], [0, 0.74], ...arc(0.26, 0.74, 0.26, 180, 0), [0.52, 0]]),
  W: glyph(0.72, [[0, 0], [0.18, 1], [0.36, 0.28], [0.54, 1], [0.72, 0]]),
  0: glyph(0.48, [...arc(0.24, 0.24, 0.24, 180, 360), ...arc(0.24, 0.76, 0.24, 0, 180), [0, 0.24]]),
  1: glyph(0.3, [[0, 0.2], [0.26, 0], [0.26, 1]]),
  2: glyph(0.48, [...arc(0.24, 0.25, 0.24, 195, 380), [0, 1], [0.48, 1]]),
  3: glyph(0.48, [[0.02, 0], [0.46, 0], [0.2, 0.42], ...arc(0.22, 0.7, 0.27, -90, 150)]),
  4: glyph(0.5, [[0.36, 1], [0.36, 0], [0, 0.68], [0.5, 0.68]]),
  5: glyph(0.48, [[0.45, 0], [0.06, 0], [0.03, 0.47], ...arc(0.22, 0.69, 0.26, -125, 150)]),
  6: glyph(0.48, [[0.38, 0], [0.05, 0.56]], arc(0.24, 0.74, 0.24, 0, 360, 16)),
  7: glyph(0.48, [[0, 0], [0.48, 0], [0.15, 1]]),
  8: glyph(0.48, arc(0.24, 0.24, 0.22, 0, 360, 16), arc(0.24, 0.735, 0.255, 0, 360, 16)),
  9: glyph(0.48, arc(0.24, 0.26, 0.24, 0, 360, 16), [[0.44, 0.42], [0.12, 1]]),
  '·': glyph(0.12, [[0.06, 0.52]]),
  ':': glyph(0.1, [[0.05, 0.3]], [[0.05, 0.95]]),
  '.': glyph(0.1, [[0.05, 0.95]]),
  '!': glyph(0.1, [[0.05, 0], [0.05, 0.64]], [[0.05, 0.95]]),
  ',': glyph(0.12, [[0.08, 0.92], [0.02, 1.14]]),
  ' ': glyph(0.34),
});

function glyphOf(ch) {
  const g = STROKE_FONT[ch];
  if (!g) throw new RangeError(`${CARD_ID}: stroke font has no glyph for "${ch}"`);
  return g;
}

/** Width in px of a Latin line in the stroke font; throws on any character the font does not draw. */
export function strokeTextWidth(text, capH, spacing = 0.2) {
  const chars = [...text];
  let w = 0;
  chars.forEach((ch, i) => {
    w += glyphOf(ch).w + (i < chars.length - 1 ? spacing : 0);
  });
  return w * capH;
}

export function drawStrokeText(c, text, x, baseline, capH, opts = {}) {
  const { spacing = 0.2, weight = 0.14, align = 'left', fill = CREAM, outline = 0, outlineColor = OUTLINE } = opts;
  const width = strokeTextWidth(text, capH, spacing);
  let px = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  const top = baseline - capH;
  c.beginPath();
  for (const ch of text) {
    const g = glyphOf(ch);
    for (const st of g.strokes) {
      st.forEach(([gx, gy], i) => {
        if (i === 0) c.moveTo(px + gx * capH, top + gy * capH);
        else c.lineTo(px + gx * capH, top + gy * capH);
      });
      if (st.length === 1) c.lineTo(px + st[0][0] * capH + 0.01, top + st[0][1] * capH);
    }
    px += (g.w + spacing) * capH;
  }
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (outline > 0) {
    c.lineWidth = weight * capH + outline * 2;
    c.strokeStyle = outlineColor;
    c.stroke();
  }
  c.lineWidth = weight * capH;
  c.strokeStyle = fill;
  c.stroke();
  return width;
}

/** Packaging silver: bright top, a hard metal break at the middle, light again at the foot. */
function silverFill(c, baseline, capH) {
  const g = c.createLinearGradient(0, baseline - capH, 0, baseline);
  g.addColorStop(0, 'rgb(251,250,246)');
  g.addColorStop(0.46, 'rgb(212,207,197)');
  g.addColorStop(0.54, 'rgb(143,137,127)');
  g.addColorStop(1, 'rgb(233,228,218)');
  return g;
}

function textLine(c, text, x, y, fontStr, { fill = CREAM, align = 'left', spacing = 0, outline = 0, alpha = 1 } = {}) {
  c.save();
  c.globalAlpha *= alpha;
  c.font = fontStr;
  c.letterSpacing = `${spacing}px`;
  c.textAlign = align;
  c.textBaseline = 'alphabetic';
  const dx = align === 'center' ? spacing / 2 : 0;
  if (outline > 0) {
    c.lineJoin = 'round';
    c.lineWidth = outline;
    c.strokeStyle = OUTLINE;
    c.strokeText(text, x + dx, y);
  }
  c.fillStyle = fill;
  c.fillText(text, x + dx, y);
  c.restore();
}

// ---- Shared picture helpers. ----

function irisMask(c, cx, cy, r) {
  c.save();
  c.beginPath();
  c.rect(-60, -60, REF_W + 120, REF_H + 120);
  c.arc(cx, cy, Math.max(0, r), 0, TAU, true);
  c.fillStyle = '#000';
  c.fill('evenodd');
  c.restore();
}

/** A waxy grease-pencil loop drawn on by u (just over one turn, slightly spiralling, hand wobble). */
function greaseLoop(c, cx, cy, rx, ry, u, lw, seed) {
  if (u <= 0) return;
  const n = 72;
  const end = Math.max(2, Math.round(n * u));
  for (const [pass, off, a] of [[0, 0, 1], [1, 0.9, 0.45]]) {
    c.beginPath();
    for (let i = 0; i <= end; i++) {
      const q = i / n;
      const ang = -2.3 + q * TAU * 1.12;
      const wob = 1 + (valueNoise2d(i * 0.21, seed + pass, 17) - 0.5) * 0.12 + q * 0.06;
      const x = cx + Math.cos(ang) * rx * wob + off;
      const y = cy + Math.sin(ang) * ry * wob + off * 0.6;
      if (i === 0) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.lineWidth = pass === 0 ? lw : lw * 0.55;
    c.strokeStyle = PENCIL;
    c.globalAlpha = a;
    c.stroke();
  }
  c.globalAlpha = 1;
}

function greaseArrow(c, x0, y0, x1, y1, u, lw) {
  if (u <= 0) return;
  const mx = (x0 + x1) / 2 + (y1 - y0) * 0.18;
  const my = (y0 + y1) / 2 - (x1 - x0) * 0.18;
  const k = Math.min(1, u / 0.8);
  c.save();
  c.strokeStyle = PENCIL;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.lineWidth = lw;
  c.beginPath();
  for (let i = 0; i <= 24; i++) {
    const q = (i / 24) * k;
    const x = (1 - q) * (1 - q) * x0 + 2 * (1 - q) * q * mx + q * q * x1;
    const y = (1 - q) * (1 - q) * y0 + 2 * (1 - q) * q * my + q * q * y1;
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.stroke();
  if (u > 0.8) {
    const h = ((u - 0.8) / 0.2) * 26;
    const ang = Math.atan2(y1 - my, x1 - mx);
    c.beginPath();
    c.moveTo(x1 + Math.cos(ang + 2.6) * h, y1 + Math.sin(ang + 2.6) * h);
    c.lineTo(x1, y1);
    c.lineTo(x1 + Math.cos(ang - 2.5) * h, y1 + Math.sin(ang - 2.5) * h);
    c.stroke();
  }
  c.restore();
}

function offscreen(w, h) {
  return typeof globalThis.OffscreenCanvas === 'undefined' ? null : new globalThis.OffscreenCanvas(Math.ceil(w), Math.ceil(h));
}

// ---- 1. Ident: sunburst, two searchlights, a wire globe with an orbit ring, the silver name. ----

function paintGlobe(c, cx, cy, R, spin, alpha) {
  if (alpha <= 0 || R <= 1) return;
  c.save();
  c.globalAlpha = alpha;
  const body = c.createRadialGradient(cx - R * 0.32, cy - R * 0.38, R * 0.08, cx, cy, R);
  body.addColorStop(0, 'rgb(238,235,227)');
  body.addColorStop(0.6, 'rgb(158,153,144)');
  body.addColorStop(1, 'rgb(46,43,39)');
  c.fillStyle = body;
  c.beginPath();
  c.arc(cx, cy, R, 0, TAU);
  c.fill();
  const tilt = 0.42;
  const ct = Math.cos(tilt);
  const stl = Math.sin(tilt);
  const proj = (lat, lon) => {
    const x = Math.cos(lat) * Math.sin(lon + spin);
    const y = Math.sin(lat);
    const z = Math.cos(lat) * Math.cos(lon + spin);
    return [cx + R * x, cy - R * (y * ct - z * stl), y * stl + z * ct];
  };
  const trace = (pts) => {
    c.beginPath();
    let pen = false;
    for (const [x, y, z] of pts) {
      if (z > 0) {
        if (pen) c.lineTo(x, y);
        else c.moveTo(x, y);
        pen = true;
      } else pen = false;
    }
    c.stroke();
  };
  c.strokeStyle = 'rgba(22,20,17,0.72)';
  c.lineWidth = Math.max(1, R * 0.011);
  for (let m = 0; m < 10; m++) {
    const pts = [];
    for (let a = -90; a <= 90; a += 5) pts.push(proj((a * Math.PI) / 180, (m * TAU) / 10));
    trace(pts);
  }
  for (const lat of [-50, -25, 25, 50]) {
    const pts = [];
    for (let a = 0; a <= 360; a += 5) pts.push(proj((lat * Math.PI) / 180, (a * Math.PI) / 180));
    trace(pts);
  }
  c.lineWidth = Math.max(1.6, R * 0.02);
  const eq = [];
  for (let a = 0; a <= 360; a += 4) eq.push(proj(0, (a * Math.PI) / 180));
  trace(eq);
  c.lineWidth = Math.max(2, R * 0.024);
  c.strokeStyle = 'rgba(10,9,8,0.9)';
  c.beginPath();
  c.arc(cx, cy, R, 0, TAU);
  c.stroke();
  // the emblem's own orbit ring, tilted across the globe
  c.save();
  c.translate(cx, cy);
  c.rotate(-0.32);
  c.strokeStyle = 'rgba(236,231,220,0.85)';
  c.lineWidth = Math.max(2, R * 0.03);
  c.beginPath();
  c.ellipse(0, 0, R * 1.42, R * 0.3, 0, 0, Math.PI);
  c.stroke();
  c.restore();
  c.restore();
}

function paintIdent(c, s) {
  c.fillStyle = 'rgb(19,18,16)';
  c.fillRect(-40, -40, REF_W + 80, REF_H + 80);
  const cx = REF_W / 2;
  const cy = REF_H * 0.41;
  if (s.beams > 0) {
    c.save();
    c.globalAlpha = s.beams;
    const n = 40;
    for (let i = 0; i < n; i++) {
      const a0 = s.burstRot + (i * TAU) / n;
      c.fillStyle = i % 2 ? 'rgb(44,41,37)' : 'rgb(29,27,24)';
      c.beginPath();
      c.moveTo(cx, cy);
      c.arc(cx, cy, 1400, a0, a0 + TAU / n);
      c.closePath();
      c.fill();
    }
    c.restore();
    c.save();
    c.globalCompositeOperation = 'lighter';
    for (const side of [-1, 1]) {
      const ox = cx + side * 360;
      const oy = REF_H + 30;
      const swing = 0.38 + 0.2 * Math.sin(s.sweep * 1.7 + (side > 0 ? 1.3 : 0));
      const ang = -Math.PI / 2 - side * swing;
      const len = 1300;
      const half = 0.075;
      const g = c.createLinearGradient(ox, oy, ox + Math.cos(ang) * len, oy + Math.sin(ang) * len);
      g.addColorStop(0, `rgba(255,251,238,${0.5 * s.beams})`);
      g.addColorStop(0.65, `rgba(255,250,236,${0.14 * s.beams})`);
      g.addColorStop(1, 'rgba(255,250,236,0)');
      c.fillStyle = g;
      c.beginPath();
      c.moveTo(ox, oy);
      c.lineTo(ox + Math.cos(ang - half) * len, oy + Math.sin(ang - half) * len);
      c.lineTo(ox + Math.cos(ang + half) * len, oy + Math.sin(ang + half) * len);
      c.closePath();
      c.fill();
    }
    c.restore();
  }
  paintGlobe(c, cx, cy, s.globeR, s.globeSpin, clamp(s.beams * 1.3, 0, 1));
  if (s.title.alpha > 0) {
    const capH = 62;
    c.save();
    c.translate(cx, REF_H * 0.735);
    c.scale(s.title.scale, s.title.scale);
    c.globalAlpha = s.title.alpha;
    drawStrokeText(c, 'BEIMING NEWS', 0, capH / 2, capH, {
      align: 'center', spacing: 0.24, weight: 0.17, outline: 5, outlineColor: 'rgb(12,11,10)', fill: silverFill(c, capH / 2, capH),
    });
    c.restore();
  }
  if (s.zh > 0) {
    textLine(c, '北冥', cx, REF_H * 0.875, font(400, 50, FACE.brush), {
      align: 'center', spacing: 26, outline: 7, fill: 'rgb(236,231,220)', alpha: s.zh,
    });
  }
  if (s.date > 0) {
    textLine(c, '2026 · 12 · 14', cx, REF_H * 0.95, font(400, 17, FACE.num), { align: 'center', spacing: 7, fill: 'rgb(185,178,164)', alpha: s.date });
  }
  if (s.flash > 0) {
    c.fillStyle = `rgba(255,255,250,${s.flash * 0.55})`;
    c.fillRect(-40, -40, REF_W + 80, REF_H + 80);
  }
  if (s.iris < 1) irisMask(c, cx, cy, s.iris * 900);
}

// ---- 2. The harbour paper: masthead, headline, a halftone photo, columns of print. ----

const PAGE = Object.freeze({ w: 900, h: 640, center: [450, 320], headline: [450, 245], kun: [260, 462], photo: [40, 340, 392, 220] });
const PAGE_RES = 2.4;

/** The photo printed on the page, as a tone field (0 dark, 1 light) over the photo box. */
export function photoTone(u, v) {
  const horizon = 0.42;
  let l;
  if (v < horizon) {
    l = 0.6 + 0.28 * (v / horizon);
    const hill = u < 0.33 ? horizon - 0.07 * Math.max(0, Math.sin(((u + 0.05) * Math.PI) / 0.38)) : horizon;
    if (v > hill) l = 0.32;
  } else {
    l = 0.5 - 0.2 * ((v - horizon) / (1 - horizon)) + 0.05 * Math.sin(v * 140 + Math.sin(u * 9) * 2);
  }
  const q = (u - 0.56) / 0.27;
  if (Math.abs(q) < 1) {
    const top = 0.63 - 0.17 * Math.pow(1 - q * q, 0.6);
    if (v > top && v < 0.63) l = v - top < 0.012 ? 0.55 : 0.12;
  }
  const sx = (u - 0.66) / (0.025 + (0.46 - v) * 0.12);
  if (v > 0.16 && v < 0.47 && Math.abs(sx) < 1) l = Math.max(l, 0.95 - 0.4 * sx * sx);
  if (v > 0.615 && v < 0.65 && u > 0.26 && u < 0.86) l = Math.max(l, 0.85);
  if (u > 0.12 && u < 0.2 && v > 0.45 && v < 0.49) l = 0.15;
  if (Math.abs(u - 0.16) < 0.004 && v > 0.33 && v < 0.46) l = 0.2;
  return clamp(l, 0, 1);
}

function paintPage(c) {
  c.fillStyle = 'rgb(212,207,196)';
  c.fillRect(0, 0, PAGE.w, PAGE.h);
  for (let i = 0; i < 14; i++) {
    const x = hash1d(i, 21) * PAGE.w;
    const y = hash1d(i, 23) * PAGE.h;
    const r = 40 + hash1d(i, 25) * 140;
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(150,140,120,0.12)');
    g.addColorStop(1, 'rgba(150,140,120,0)');
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  c.fillStyle = 'rgba(255,255,255,0.18)';
  c.fillRect(0, 331, PAGE.w, 2);
  c.fillStyle = 'rgba(60,55,48,0.12)';
  c.fillRect(0, 333, PAGE.w, 2);
  // masthead with two ears
  textLine(c, '北冥', 450, 100, font(400, 86, FACE.brush), { align: 'center', spacing: 14, fill: INK });
  c.strokeStyle = INK;
  c.lineWidth = 1.2;
  for (const [x, label] of [[44, '12 · 14'], [736, '2026']]) {
    c.strokeRect(x, 40, 120, 54);
    textLine(c, label, x + 60, 74, font(500, 18, FACE.num), { align: 'center', spacing: 3, fill: INK });
  }
  c.fillStyle = INK;
  c.fillRect(30, 116, 840, 2.6);
  c.fillRect(30, 122, 840, 1);
  textLine(c, '远洋', 450, 168, font(700, 32, FACE.sans), { align: 'center', spacing: 12, fill: INK });
  c.fillRect(300, 155, 100, 1.4);
  c.fillRect(500, 155, 100, 1.4);
  textLine(c, '未识别', 450, 302, font(900, 132, FACE.sans), { align: 'center', spacing: 20, fill: INK });
  c.fillRect(30, 322, 840, 2);
  // halftone photo
  const [px, py, pw, ph] = PAGE.photo;
  const cell = 3.6;
  c.fillStyle = INK;
  for (let y = 0; y < ph; y += cell) {
    for (let x = 0; x < pw; x += cell) {
      const r = (1 - photoTone((x + cell / 2) / pw, (y + cell / 2) / ph)) * 2.25;
      if (r < 0.25) continue;
      c.beginPath();
      c.arc(px + x + cell / 2, py + y + cell / 2, r, 0, TAU);
      c.fill();
    }
  }
  c.strokeStyle = INK;
  c.lineWidth = 1;
  c.strokeRect(px, py, pw, ph);
  c.fillStyle = 'rgba(30,29,27,0.7)';
  c.fillRect(px, py + ph + 12, pw * 0.92, 3.6);
  c.fillRect(px, py + ph + 22, pw * 0.6, 3.6);
  // three columns of body text, as print reads from a distance
  for (let col = 0; col < 3; col++) {
    const x0 = 452 + col * 148;
    const cw = 132;
    let line = 0;
    let para = 6 + Math.floor(hash1d(col, 41) * 6);
    for (let y = 344; y < 620; y += 10.5, line++) {
      const head = line === 0 && col !== 1;
      const last = line === para;
      const len = head ? cw * 0.62 : last ? cw * (0.3 + hash1d(col * 97 + line, 43) * 0.4) : cw * (0.86 + hash1d(col * 97 + line, 45) * 0.14);
      c.fillStyle = head ? 'rgba(30,29,27,0.9)' : 'rgba(30,29,27,0.55)';
      c.fillRect(x0, y, len, head ? 6.5 : 4);
      if (last) {
        line = -1;
        para = 6 + Math.floor(hash1d(col * 13 + Math.round(y), 47) * 6);
      }
    }
    if (col > 0) c.fillRect(x0 - 8, 344, 0.8, 272);
  }
  c.fillStyle = 'rgba(30,29,27,0.6)';
  c.fillRect(444, 344, 0.8, 272);
}

function pageImage(cache) {
  if (cache.page !== undefined) return cache.page;
  const oc = offscreen(PAGE.w * PAGE_RES, PAGE.h * PAGE_RES);
  if (oc) {
    const pc = oc.getContext('2d');
    pc.scale(PAGE_RES, PAGE_RES);
    paintPage(pc);
  }
  cache.page = oc;
  return oc;
}

function paintPaper(c, s, cache) {
  const desk = c.createRadialGradient(REF_W / 2, REF_H * 0.46, 80, REF_W / 2, REF_H / 2, 900);
  desk.addColorStop(0, 'rgb(92,88,82)');
  desk.addColorStop(1, 'rgb(20,19,18)');
  c.fillStyle = desk;
  c.fillRect(-40, -40, REF_W + 80, REF_H + 80);
  const img = pageImage(cache);
  const fit = (REF_W - 70) / PAGE.w;
  const pt = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k)];
  const focus = pt(pt(PAGE.center, PAGE.headline, s.push), PAGE.kun, s.punch);
  const zoom = lerp(lerp(1, 1.24, s.push), 2.5, s.punch);
  const place = (scale, rot, alpha, f, drawRing) => {
    c.save();
    c.globalAlpha = alpha;
    c.translate(REF_W / 2, REF_H / 2);
    c.rotate(rot);
    c.scale(scale * fit, scale * fit);
    c.translate(-f[0], -f[1]);
    if (img) c.drawImage(img, 0, 0, PAGE.w, PAGE.h);
    else paintPage(c);
    if (drawRing) greaseLoop(c, PAGE.kun[0], PAGE.kun[1] - 6, 118, 50, s.ring, 5 / (scale * fit), 3);
    c.restore();
  };
  if (s.spinU < 1) {
    for (const g of s.ghosts) place(g.scale, g.rot, g.alpha, PAGE.center, false);
    place(s.scale, s.rot, 1, PAGE.center, false);
  } else {
    place(s.bounce * zoom, 0, 1, focus, true);
  }
}

// ---- 3. The chart: an invented Beiming coast, graticule, water-lining, the track tapped out dot by dot. ----

function roughen(points, depth, amp, seed) {
  let pts = points;
  for (let d = 0; d < depth; d++) {
    const next = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      const len = Math.hypot(x1 - x0, y1 - y0) || 1;
      const off = (hash2d(i, d, seed) - 0.5) * amp * (len / 80);
      next.push([(x0 + x1) / 2 + (-(y1 - y0) / len) * off, (y0 + y1) / 2 + ((x1 - x0) / len) * off], pts[i]);
    }
    pts = next;
  }
  return pts;
}

const CHART = Object.freeze({
  harbor: [296, 465],
  sea: [812, 182],
  ctrl: [716, 488],
  coast: roughen([[-40, 96], [70, 110], [150, 152], [214, 226], [196, 300], [238, 352], [262, 410], [300, 448], [284, 478],
    [330, 500], [356, 548], [318, 606], [350, 660], [404, 700], [430, 770]], 4, 26, 311),
  islands: [[520, 610, 26, 331], [640, 104, 17, 337], [586, 136, 9, 339]].map(([cx, cy, r, seed]) => roughen(
    Array.from({ length: 9 }, (_, i) => [cx + Math.cos((i / 8) * TAU) * r, cy + Math.sin((i / 8) * TAU) * r * 0.7]), 3, 10, seed)),
});

const TRACK = Object.freeze(Array.from({ length: 36 }, (_, i) => {
  const q = i / 35;
  const [a, b, k] = [CHART.sea, CHART.ctrl, CHART.harbor];
  return [(1 - q) * (1 - q) * a[0] + 2 * (1 - q) * q * b[0] + q * q * k[0], (1 - q) * (1 - q) * a[1] + 2 * (1 - q) * q * b[1] + q * q * k[1]];
}));

function chartCamera(s) {
  const z = lerp(1, 1.3, s.push);
  const fx = lerp(REF_W / 2, CHART.harbor[0], s.push);
  const fy = lerp(REF_H / 2, CHART.harbor[1], s.push);
  return { z, fx, fy, map: ([x, y]) => [REF_W / 2 + (x - fx) * z, REF_H / 2 + (y - fy) * z] };
}

function tracePath(c, pts, close = false) {
  c.beginPath();
  pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
  if (close) c.closePath();
}

function paintChart(c, s) {
  const cam = chartCamera(s);
  c.save();
  c.translate(REF_W / 2, REF_H / 2);
  c.scale(cam.z, cam.z);
  c.translate(-cam.fx, -cam.fy);
  c.fillStyle = 'rgb(203,198,187)';
  c.fillRect(-200, -200, REF_W + 400, REF_H + 400);
  for (let i = 0; i < 10; i++) {
    const x = hash1d(i, 61) * REF_W;
    const y = hash1d(i, 63) * REF_H;
    const r = 90 + hash1d(i, 65) * 200;
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(120,110,95,0.08)');
    g.addColorStop(1, 'rgba(120,110,95,0)');
    c.fillStyle = g;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // graticule of a conic sheet: meridians lean in towards the top, parallels bow
  c.strokeStyle = 'rgba(40,38,34,0.22)';
  c.lineWidth = 1;
  for (let i = -2; i <= 9; i++) {
    const xb = 40 + i * 118;
    c.beginPath();
    c.moveTo(REF_W / 2 + (xb - REF_W / 2) * 0.84, -60);
    c.lineTo(xb, REF_H + 60);
    c.stroke();
  }
  for (let j = 0; j < 7; j++) {
    c.beginPath();
    c.arc(REF_W / 2, -1700, 1740 + j * 118, Math.PI * 0.36, Math.PI * 0.64);
    c.stroke();
  }
  // land
  const land = [...CHART.coast, [-200, 800], [-200, 60]];
  tracePath(c, land, true);
  c.fillStyle = 'rgb(132,127,118)';
  c.fill();
  c.save();
  c.clip();
  c.strokeStyle = 'rgba(40,38,34,0.3)';
  for (let d = -800; d < 900; d += 8) {
    c.beginPath();
    c.moveTo(d, -100);
    c.lineTo(d + 700, 800);
    c.stroke();
  }
  c.restore();
  for (const [dx, a] of [[7, 0.36], [14, 0.22], [22, 0.12]]) {
    c.save();
    c.translate(dx, 0);
    tracePath(c, CHART.coast);
    c.strokeStyle = `rgba(40,38,34,${a})`;
    c.lineWidth = 1;
    c.stroke();
    c.restore();
  }
  tracePath(c, CHART.coast);
  c.strokeStyle = 'rgb(36,34,31)';
  c.lineWidth = 2.4;
  c.stroke();
  for (const isl of CHART.islands) {
    tracePath(c, isl, true);
    c.fillStyle = 'rgb(132,127,118)';
    c.fill();
    c.strokeStyle = 'rgb(36,34,31)';
    c.lineWidth = 1.8;
    c.stroke();
  }
  // compass rose
  c.save();
  c.translate(880, 452);
  c.strokeStyle = 'rgba(36,34,31,0.75)';
  c.lineWidth = 1.2;
  for (let i = 0; i < 8; i++) {
    const r = i % 2 ? 16 : 34;
    const a = (i * TAU) / 8 - Math.PI / 2;
    c.beginPath();
    c.moveTo(Math.cos(a - 0.3) * 6, Math.sin(a - 0.3) * 6);
    c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    c.lineTo(Math.cos(a + 0.3) * 6, Math.sin(a + 0.3) * 6);
    c.stroke();
  }
  c.beginPath();
  c.arc(0, 0, 22, 0, TAU);
  c.stroke();
  c.restore();
  // sea mark and harbour mark
  c.strokeStyle = INK;
  c.lineWidth = 2.4;
  const [sx, sy] = CHART.sea;
  c.beginPath();
  c.moveTo(sx - 9, sy - 9);
  c.lineTo(sx + 9, sy + 9);
  c.moveTo(sx + 9, sy - 9);
  c.lineTo(sx - 9, sy + 9);
  c.stroke();
  const [hx, hy] = CHART.harbor;
  c.lineWidth = 2;
  c.beginPath();
  c.arc(hx, hy, 7, 0, TAU);
  c.stroke();
  // the track
  const shown = Math.round(s.dots * TRACK.length);
  c.fillStyle = INK;
  for (let i = 0; i < shown; i++) {
    c.beginPath();
    c.arc(TRACK[i][0], TRACK[i][1], i === shown - 1 && s.dots < 1 ? 4.4 : 3.2, 0, TAU);
    c.fill();
  }
  if (s.star > 0) {
    c.save();
    c.translate(hx, hy);
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = (i % 2 ? 7 : 18) * s.star;
      const a = (i * Math.PI) / 5 - Math.PI / 2;
      c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    }
    c.closePath();
    c.fillStyle = 'rgb(244,240,230)';
    c.fill();
    c.strokeStyle = INK;
    c.lineWidth = 2;
    c.stroke();
    if (s.starRing < 1) {
      c.globalAlpha = 1 - s.starRing;
      c.beginPath();
      c.arc(0, 0, 12 + 46 * s.starRing, 0, TAU);
      c.stroke();
    }
    c.restore();
  }
  c.restore();
}

// ---- 4. Harbour footage (soft): evening sea, pier and lighthouse, a boat, the Kun's back breaking the surface. ----

const KUN = Object.freeze({ x0: 360, x1: 790, water: 440, height: 105 });

function kunTop(q, rise) {
  return KUN.water - KUN.height * rise * Math.pow(Math.sin(Math.PI * q), 0.8) * (0.85 + 0.25 * q);
}

function paintHarborScene(c, s) {
  const tm = s.time;
  c.save();
  c.translate(REF_W / 2 + s.shakeX, REF_H / 2 + s.shakeY);
  c.scale(s.push, s.push);
  c.translate(-REF_W / 2, -REF_H / 2);
  const sky = c.createLinearGradient(0, -40, 0, 302);
  sky.addColorStop(0, 'rgb(136,134,128)');
  sky.addColorStop(1, 'rgb(232,229,221)');
  c.fillStyle = sky;
  c.fillRect(-60, -60, REF_W + 120, 364);
  for (let i = 0; i < 6; i++) {
    const x = ((hash1d(i, 71) * 1200 + tm * 6) % 1200) - 100;
    const y = 60 + hash1d(i, 73) * 170;
    const rx = 120 + hash1d(i, 75) * 160;
    const g = c.createRadialGradient(x, y, 0, x, y, rx);
    const lightCloud = hash1d(i, 77) > 0.5;
    g.addColorStop(0, lightCloud ? 'rgba(236,234,228,0.5)' : 'rgba(112,110,105,0.35)');
    g.addColorStop(1, 'rgba(180,178,172,0)');
    c.fillStyle = g;
    c.save();
    c.translate(x, y);
    c.scale(1, 0.22);
    c.translate(-x, -y);
    c.fillRect(x - rx, y - rx, rx * 2, rx * 2);
    c.restore();
  }
  c.fillStyle = 'rgb(98,96,92)';
  c.beginPath();
  c.moveTo(-60, 302);
  for (let x = -60; x <= 380; x += 20) c.lineTo(x, 302 - 26 * Math.max(0, Math.sin(((x + 60) / 440) * Math.PI)) - 8 * hash1d(x, 79));
  c.lineTo(380, 302);
  c.moveTo(760, 302);
  for (let x = 760; x <= REF_W + 60; x += 20) c.lineTo(x, 302 - 12 * Math.max(0, Math.sin(((x - 760) / 300) * Math.PI)));
  c.lineTo(REF_W + 60, 302);
  c.fill();
  const sea = c.createLinearGradient(0, 300, 0, REF_H);
  sea.addColorStop(0, 'rgb(132,130,124)');
  sea.addColorStop(1, 'rgb(34,33,31)');
  c.fillStyle = sea;
  c.fillRect(-60, 300, REF_W + 120, REF_H - 240);
  // waves: rows get wider and further apart towards the lens
  for (let y = 304, row = 0; y < REF_H + 20; row++) {
    const depth = (y - 300) / 420;
    const n = 14;
    for (let j = 0; j < n; j++) {
      const len = (10 + 46 * depth) * (0.6 + hash2d(row, j, 81));
      const x = ((hash2d(row, j, 83) * 1150 + tm * (14 + 30 * depth)) % 1150) - 80;
      const glint = x > 560 && x < 860 && depth < 0.4 ? 0.22 : 0;
      c.strokeStyle = `rgba(214,212,204,${0.14 + 0.18 * depth + glint})`;
      c.lineWidth = 1 + depth * 2.4;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + len, y + Math.sin(tm * 1.5 + j) * depth * 2);
      c.stroke();
      c.strokeStyle = `rgba(30,29,27,${0.12 + 0.16 * depth})`;
      c.beginPath();
      c.moveTo(x + len * 0.3, y + 2 + depth * 4);
      c.lineTo(x + len * 1.1, y + 2 + depth * 4);
      c.stroke();
    }
    y += 3 + (y - 300) * 0.05;
  }
  // the boat
  const by = 398 + Math.sin(tm * 2.2) * 3.5;
  c.save();
  c.translate(862, by);
  c.rotate(Math.sin(tm * 1.6) * 0.04);
  c.fillStyle = 'rgb(40,39,37)';
  c.beginPath();
  c.moveTo(-46, -6);
  c.lineTo(46, -9);
  c.lineTo(34, 8);
  c.lineTo(-38, 8);
  c.closePath();
  c.fill();
  c.fillRect(-14, -22, 24, 16);
  c.fillRect(2, -76, 2.6, 70);
  c.fillRect(-26, -56, 30, 2);
  c.restore();
  // the Kun
  if (s.rise > 0.001) {
    const flank = c.createLinearGradient(0, KUN.water - KUN.height, 0, KUN.water);
    flank.addColorStop(0, 'rgb(72,71,68)');
    flank.addColorStop(1, 'rgb(26,25,24)');
    c.fillStyle = flank;
    c.beginPath();
    c.moveTo(KUN.x0, KUN.water + 4);
    for (let i = 0; i <= 40; i++) {
      const q = i / 40;
      c.lineTo(lerp(KUN.x0, KUN.x1, q), kunTop(q, s.rise));
    }
    c.lineTo(KUN.x1, KUN.water + 4);
    c.closePath();
    c.fill();
    c.strokeStyle = 'rgba(210,208,200,0.55)';
    c.lineWidth = 3;
    c.beginPath();
    for (let i = 4; i <= 36; i++) {
      const q = i / 40;
      const x = lerp(KUN.x0, KUN.x1, q);
      if (i === 4) c.moveTo(x, kunTop(q, s.rise) + 2);
      else c.lineTo(x, kunTop(q, s.rise) + 2);
    }
    c.stroke();
    c.fillStyle = 'rgb(44,43,41)';
    for (const q of [0.24, 0.31, 0.38, 0.45]) {
      c.beginPath();
      c.arc(lerp(KUN.x0, KUN.x1, q), kunTop(q, s.rise) + 1, 5 * s.rise, Math.PI, TAU);
      c.fill();
    }
    c.fillStyle = 'rgba(200,198,190,0.35)';
    for (let i = 0; i < 9; i++) {
      const q = 0.2 + hash1d(i, 87) * 0.6;
      c.beginPath();
      c.arc(lerp(KUN.x0, KUN.x1, q), lerp(kunTop(q, s.rise), KUN.water, 0.3 + hash1d(i, 89) * 0.4), 2.2, 0, TAU);
      c.fill();
    }
    if (s.rise > 0.15 && s.rise < 0.98) {
      c.strokeStyle = 'rgba(225,223,216,0.45)';
      c.lineWidth = 1.6;
      for (let i = 0; i < 14; i++) {
        const q = 0.12 + hash1d(i, 91) * 0.76;
        const x = lerp(KUN.x0, KUN.x1, q);
        const y0 = kunTop(q, s.rise) + 4;
        c.beginPath();
        c.moveTo(x, y0);
        c.lineTo(x + 1.5, y0 + (KUN.water - y0) * (0.4 + 0.5 * hash1d(i, 93)));
        c.stroke();
      }
    }
    c.fillStyle = 'rgba(236,234,226,0.62)';
    for (let i = 0; i < 46; i++) {
      const x = lerp(KUN.x0 - 26, KUN.x1 + 22, hash1d(i, 95)) + Math.sin(tm * 3 + i) * 3;
      const r = (2 + hash1d(i, 97) * 6) * (0.4 + 0.6 * s.rise);
      c.beginPath();
      c.ellipse(x, KUN.water + 2 + (hash1d(i, 99) - 0.5) * 7, r * 1.8, r * 0.6, 0, 0, TAU);
      c.fill();
    }
  }
  // the spout: droplets thrown up from the blowhole and falling back
  if (s.spoutSec > 0) {
    const q0 = 0.79;
    const x0 = lerp(KUN.x0, KUN.x1, q0);
    const y0 = kunTop(q0, s.rise) - 2;
    const mist = c.createRadialGradient(x0, y0 - 120, 4, x0, y0 - 110, 120);
    mist.addColorStop(0, `rgba(240,238,232,${0.35 * Math.min(1, s.spoutSec * 2)})`);
    mist.addColorStop(1, 'rgba(240,238,232,0)');
    c.fillStyle = mist;
    c.fillRect(x0 - 130, y0 - 240, 260, 250);
    for (let i = 0; i < 90; i++) {
      const age = s.spoutSec - hash1d(i, 101) * 0.5;
      if (age < 0 || age > 2.2) continue;
      const x = x0 + (hash1d(i, 103) - 0.5) * 70 * age;
      const y = y0 - (230 + hash1d(i, 105) * 150) * age + 0.5 * 260 * age * age;
      if (y > KUN.water) continue;
      c.fillStyle = `rgba(242,240,234,${0.7 * (1 - age / 2.2)})`;
      c.beginPath();
      c.arc(x, y, 2 + hash1d(i, 107) * 4 + age * 3, 0, TAU);
      c.fill();
    }
  }
  // pier, lighthouse, the people pointing
  c.fillStyle = 'rgb(42,40,38)';
  c.beginPath();
  c.moveTo(-60, 466);
  c.lineTo(300, 472);
  c.lineTo(310, 548);
  c.lineTo(-60, 560);
  c.closePath();
  c.fill();
  c.strokeStyle = 'rgba(25,24,23,0.6)';
  c.lineWidth = 1.4;
  for (let x = -40; x < 300; x += 34) {
    c.beginPath();
    c.moveTo(x, 470);
    c.lineTo(x + 3, 552);
    c.stroke();
  }
  const tower = c.createLinearGradient(80, 0, 144, 0);
  tower.addColorStop(0, 'rgb(214,211,204)');
  tower.addColorStop(1, 'rgb(150,147,141)');
  c.fillStyle = tower;
  c.beginPath();
  c.moveTo(80, 470);
  c.lineTo(91, 230);
  c.lineTo(133, 230);
  c.lineTo(144, 470);
  c.closePath();
  c.fill();
  c.fillStyle = 'rgb(54,52,49)';
  c.fillRect(86, 292, 52, 16);
  c.fillRect(83, 384, 58, 16);
  c.fillRect(84, 222, 56, 6);
  c.fillRect(94, 192, 36, 30);
  c.beginPath();
  c.arc(112, 192, 19, Math.PI, TAU);
  c.fill();
  const lamp = c.createRadialGradient(112, 206, 1, 112, 206, 34);
  lamp.addColorStop(0, `rgba(255,252,240,${0.85 + 0.1 * Math.sin(tm * 5)})`);
  lamp.addColorStop(1, 'rgba(255,252,240,0)');
  c.fillStyle = lamp;
  c.fillRect(70, 166, 84, 84);
  c.fillStyle = 'rgb(34,33,31)';
  for (const [x, h] of [[206, 36], [232, 40], [258, 34]]) {
    c.fillRect(x - 6, 470 - h, 12, h - 8);
    c.fillRect(x - 5, 462, 4, 9);
    c.fillRect(x + 1, 462, 4, 9);
    c.beginPath();
    c.arc(x, 470 - h - 5, 5.6, 0, TAU);
    c.fill();
  }
  c.strokeStyle = 'rgb(34,33,31)';
  c.lineWidth = 3.4;
  c.lineCap = 'round';
  const point = s.rise > 0.2 ? 0.55 + 0.12 * Math.sin(tm * 6) : -1.2;
  c.beginPath();
  c.moveTo(236, 438);
  c.lineTo(236 + Math.cos(point) * 24, 438 - Math.sin(point) * 24);
  c.stroke();
  const wave = s.rise > 0.4 ? Math.sin(tm * 9) * 0.5 : 0;
  c.beginPath();
  c.moveTo(262, 444);
  c.lineTo(262 + Math.sin(wave) * 20, 444 - Math.cos(wave) * 20);
  c.stroke();
  c.restore();
}

/** Photographic mottling laid over the footage so flat fills read as filmed surfaces, not vector shapes. */
function sceneTexture(cache, ow, oh) {
  if (cache.tex !== undefined) return cache.tex;
  const oc = offscreen(ow, oh);
  if (oc) {
    const tc = oc.getContext('2d');
    const img = tc.createImageData(ow, oh);
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        const n = fbm2d(x / 18, y / 13, { octaves: 4, seed: 404 });
        const v = clamp(128 + (n - 0.5) * 150 + (hash2d(x, y, 405) - 0.5) * 40, 0, 255);
        const i = (y * ow + x) * 4;
        img.data[i] = v;
        img.data[i + 1] = v;
        img.data[i + 2] = v;
        img.data[i + 3] = 255;
      }
    }
    tc.putImageData(img, 0, 0);
  }
  cache.tex = oc;
  return oc;
}

function paintHarbor(c, s, cache) {
  const ow = Math.ceil(REF_W / SOFT);
  const oh = Math.ceil(REF_H / SOFT);
  if (cache.soft === undefined) cache.soft = offscreen(ow, oh);
  if (!cache.soft) {
    paintHarborScene(c, s);
    return;
  }
  const sc = cache.soft.getContext('2d');
  sc.setTransform(1 / SOFT, 0, 0, 1 / SOFT, 0, 0);
  paintHarborScene(sc, s);
  sc.setTransform(1, 0, 0, 1, 0, 0);
  sc.globalCompositeOperation = 'overlay';
  sc.globalAlpha = 0.4;
  sc.drawImage(sceneTexture(cache, ow, oh), 0, 0);
  sc.globalCompositeOperation = 'source-over';
  sc.globalAlpha = 1;
  // enlarge with an old lens's softness, then a faint halation around the highlights
  c.save();
  c.imageSmoothingEnabled = true;
  c.imageSmoothingQuality = 'high';
  c.filter = 'blur(1.1px)';
  c.drawImage(cache.soft, 0, 0, ow, oh, 0, 0, ow * SOFT, oh * SOFT);
  c.globalCompositeOperation = 'screen';
  c.globalAlpha = 0.2;
  c.filter = 'blur(10px)';
  c.drawImage(cache.soft, 0, 0, ow, oh, 0, 0, ow * SOFT, oh * SOFT);
  c.restore();
}

const KUN_RING = Object.freeze({ cx: 590, cy: 404, rx: 250, ry: 92 });

function paintFreezeMarks(c, s) {
  greaseLoop(c, KUN_RING.cx, KUN_RING.cy, KUN_RING.rx, KUN_RING.ry, s.ring, 5.5, 9);
  greaseArrow(c, 880, 150, 735, 300, s.arrow, 5);
  if (s.iris < 1) irisMask(c, KUN_RING.cx, KUN_RING.cy, s.iris * 1000);
}

function paintScene(c, key, st, cache) {
  if (key === 'ident') paintIdent(c, st.ident);
  else if (key === 'paper') paintPaper(c, st.paper, cache);
  else if (key === 'chart') paintChart(c, st.chart);
  else {
    paintHarbor(c, st.harbor, cache);
    if (key === 'freeze') paintFreezeMarks(c, st.freeze);
  }
}

function paintPicture(c, st, cache) {
  const tr = st.transition;
  if (!tr) {
    paintScene(c, st.shot.key, st, cache);
    return;
  }
  paintScene(c, tr.from, st, cache);
  c.save();
  c.beginPath();
  let edge;
  if (tr.type === 'wipe') {
    // 斜切硬划：一条斜边从左扫到右，边上压一道亮线
    const e = tr.u * (REF_W + 520) - 260;
    c.moveTo(-20, -20);
    c.lineTo(e + 260, -20);
    c.lineTo(e - 260, REF_H + 20);
    c.lineTo(-20, REF_H + 20);
    edge = [[e + 260, -20], [e - 260, REF_H + 20]];
  } else {
    // clock wipe from twelve o'clock
    const cx = REF_W / 2;
    const cy = REF_H / 2;
    const a = -Math.PI / 2 + tr.u * TAU;
    c.moveTo(cx, cy);
    c.arc(cx, cy, 1400, -Math.PI / 2, a);
    edge = [[cx, cy], [cx + Math.cos(a) * 1400, cy + Math.sin(a) * 1400]];
  }
  c.closePath();
  c.clip();
  paintScene(c, tr.to, st, cache);
  c.restore();
  c.strokeStyle = 'rgba(255,250,236,0.88)';
  c.lineWidth = 4;
  c.beginPath();
  c.moveTo(edge[0][0], edge[0][1]);
  c.lineTo(edge[1][0], edge[1][1]);
  c.stroke();
}

// ---- Type layer: sharp, steady, never weaves. ----

function plate(c, x, y, w, h) {
  c.fillStyle = PLATE;
  c.fillRect(x, y, w, h);
  c.strokeStyle = RULE;
  c.lineWidth = 1.4;
  c.strokeRect(x + 4.5, y + 4.5, w - 9, h - 9);
}

function zhFont(face, px) {
  return face === 'brush' ? font(400, Math.round(px * 1.3), FACE.brush) : font(500, px, FACE.sans);
}

function paintPlaceCard(c, card) {
  const x = 30;
  const y = 34;
  const h = 70;
  const enW = strokeTextWidth(card.en, 17, 0.3);
  c.save();
  c.font = zhFont(card.zhFace, 18);
  c.letterSpacing = '3px';
  const zhW = c.measureText(card.zh).width;
  c.restore();
  const w = Math.max(enW, zhW, 150) + 34;
  c.save();
  c.globalAlpha = card.alpha;
  c.beginPath();
  c.rect(x - 3, y - 5, w * card.pull + 6, h + 10);
  c.clip();
  plate(c, x, y, w, h);
  drawStrokeText(c, card.en, x + 17, y + 30, 17, { spacing: 0.3, weight: 0.15 });
  textLine(c, card.zh, x + 17, y + 59, zhFont(card.zhFace, 18), { spacing: 3, fill: CREAM_DIM });
  c.restore();
}

function paintSubtitles(c, sub) {
  if (sub.band > 0) {
    const g = c.createLinearGradient(0, REF_H - 122, 0, REF_H);
    g.addColorStop(0, 'rgba(10,9,8,0)');
    g.addColorStop(0.26, `rgba(10,9,8,${0.93 * sub.band})`);
    g.addColorStop(1, `rgba(10,9,8,${0.96 * sub.band})`);
    c.fillStyle = g;
    c.fillRect(-10, REF_H - 122, REF_W + 20, 132);
  }
  const cue = sub.cue;
  if (!cue || cue.alpha <= 0) return;
  c.save();
  c.globalAlpha = cue.alpha;
  textLine(c, cue.zh, REF_W / 2, REF_H - 56, font(600, 27, FACE.sans), { align: 'center', spacing: 1, outline: 5, fill: 'rgb(251,248,241)' });
  drawStrokeText(c, cue.en, REF_W / 2, REF_H - 24, 14, { align: 'center', spacing: 0.26, weight: 0.15, outline: 2, fill: 'rgb(236,230,218)' });
  c.restore();
}

/** HH:MM rolling like a mechanical counter: a digit that is about to change slides up into the next one. */
export function odometerDigits(minutes) {
  const fmt = (m) => {
    const mm = ((Math.floor(m) % 1440) + 1440) % 1440;
    return `${String(Math.floor(mm / 60)).padStart(2, '0')}${String(mm % 60).padStart(2, '0')}`;
  };
  const now = fmt(minutes);
  const next = fmt(minutes + 1);
  const roll = minutes - Math.floor(minutes);
  return [...now].map((d, i) => ({ d, next: next[i], roll: d === next[i] ? 0 : roll }));
}

function paintOdometer(c, s) {
  if (s.odometerAlpha <= 0) return;
  const w = 150;
  const h = 58;
  const x = REF_W - 30 - w;
  const y = 34;
  c.save();
  c.globalAlpha = s.odometerAlpha;
  plate(c, x, y, w, h);
  c.beginPath();
  c.rect(x + 8, y + 8, w - 16, h - 16);
  c.clip();
  const digits = odometerDigits(s.minutes);
  const cellW = 22;
  const cols = [x + 26, x + 26 + cellW, x + 84, x + 84 + cellW];
  const base = y + 41;
  digits.forEach((dg, i) => {
    textLine(c, dg.d, cols[i], base - dg.roll * 34, font(500, 30, FACE.num), { align: 'center', fill: CREAM });
    if (dg.roll > 0) textLine(c, dg.next, cols[i], base + 34 - dg.roll * 34, font(500, 30, FACE.num), { align: 'center', fill: CREAM });
  });
  textLine(c, ':', x + 70, base - 3, font(500, 28, FACE.num), { align: 'center', fill: CREAM_DIM });
  c.restore();
}

function paintChartLabels(c, s) {
  const cam = chartCamera(s);
  for (const l of s.labels) {
    if (l.alpha <= 0) continue;
    const [ax, ay] = cam.map(l.id === 'sea' ? CHART.sea : CHART.harbor);
    const right = l.id === 'sea';
    const x = right ? ax - 18 : ax + 20;
    c.save();
    c.globalAlpha = l.alpha;
    drawStrokeText(c, l.en, x, ay + (right ? 6 : -4), 15, { align: right ? 'right' : 'left', spacing: 0.3, weight: 0.15, outline: 2.5 });
    textLine(c, l.zh, x, ay + (right ? 34 : 26), zhFont(l.zhFace, 19), { align: right ? 'right' : 'left', spacing: 2, outline: 4, fill: CREAM_DIM });
    c.restore();
  }
}

function paintType(c, st) {
  if (st.chart && st.shot.key === 'chart') {
    paintChartLabels(c, st.chart);
    paintOdometer(c, st.chart);
  }
  if (st.type.placeCard) paintPlaceCard(c, st.type.placeCard);
  paintSubtitles(c, st.type.subtitle);
}

// ---- The silver print pass. ----

function vignetteFor(cache, w, h) {
  const key = `${w}x${h}`;
  let v = cache.vig.get(key);
  if (v) return v;
  const g = gateBox(w, h);
  const cx = g.x + g.w / 2;
  const cy = h / 2;
  v = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      v[y * w + x] = 1 - 0.64 * smoothstep(0.4, 0.96, Math.hypot(x - cx, y - cy) / h);
    }
  }
  cache.vig.set(key, v);
  return v;
}

/** Rows inside the rounded gate: [left, right) per row. */
function gateRow(g, y) {
  let inset = 0;
  const dy = y < g.r ? g.r - y - 0.5 : y >= g.h - g.r ? y - (g.h - g.r) + 0.5 : -1;
  if (dy >= 0) inset = g.r - Math.sqrt(Math.max(0, g.r * g.r - dy * dy));
  return [Math.ceil(g.x + inset), Math.floor(g.x + g.w - inset)];
}

export function silverPrint(src, w, h, st, withWeave, vig) {
  const g = gateBox(w, h);
  const k = h / REF_H;
  const pr = st.print;
  const p = st.params;
  const lo = parseHexColor(p.printShadow, [17, 15, 12]);
  const hi = parseHexColor(p.printHighlight, [241, 235, 221]);
  const lut = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    const sCurve = x + 0.2 * (x - 0.5) * (1 - Math.abs(2 * x - 1));
    const v = clamp(sCurve * pr.flicker, 0, 1);
    lut[i * 4] = lo[0] + (hi[0] - lo[0]) * v;
    lut[i * 4 + 1] = lo[1] + (hi[1] - lo[1]) * v;
    lut[i * 4 + 2] = lo[2] + (hi[2] - lo[2]) * v;
    lut[i * 4 + 3] = 0.45 + 0.55 * (1 - Math.abs(2 * v - 1));
  }
  const lum = new Float32Array(w * h);
  for (let j = 0, i = 0; j < lum.length; j++, i += 4) lum[j] = 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
  const dx = withWeave ? pr.weave.x * k : 0;
  const dy = withWeave ? pr.weave.y * k : 0;
  const amp = p.grain * 255;
  const seed = pr.grainSeed | 0;
  const out = new Uint8ClampedArray(src.length);
  for (let y = 0; y < h; y++) {
    const [x0, x1] = gateRow(g, y);
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      out[i + 3] = src[i + 3];
      if (x < x0 || x >= x1) continue;
      let L;
      if (dx === 0 && dy === 0) L = lum[y * w + x];
      else {
        const sx = clamp(x - dx, 0, w - 1);
        const sy = clamp(y - dy, 0, h - 1);
        const ix = Math.min(w - 2, Math.floor(sx));
        const iy = Math.min(h - 2, Math.floor(sy));
        const fx = sx - ix;
        const fy = sy - iy;
        const a = lum[iy * w + ix];
        const b = lum[iy * w + ix + 1];
        const cc = lum[(iy + 1) * w + ix];
        const d = lum[(iy + 1) * w + ix + 1];
        L = (a + (b - a) * fx) * (1 - fy) + (cc + (d - cc) * fx) * fy;
      }
      const li = clamp(Math.round(L), 0, 255) * 4;
      // grain: a fine layer plus a 2 px clump layer, strongest in the mid-tones
      let hh = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ seed;
      hh = Math.imul(hh ^ (hh >>> 15), 0x85ebca6b);
      hh ^= hh >>> 13;
      let hc = Math.imul(x >> 1, 0x2c1b3c6d) ^ Math.imul(y >> 1, 0x297a2d39) ^ (seed * 7);
      hc = Math.imul(hc ^ (hc >>> 15), 0x85ebca6b);
      hc ^= hc >>> 13;
      const n = (((hh & 1023) + (hc & 1023)) / 2046 - 0.5) * 1.4 * amp * lut[li + 3];
      const vv = vig[y * w + x];
      out[i] = lut[li] * vv + n;
      out[i + 1] = lut[li + 1] * vv + n;
      out[i + 2] = lut[li + 2] * vv + n;
    }
  }
  for (const sc of pr.scratches) {
    const cx = Math.round(g.x + sc.x * g.w);
    const sw = Math.max(1, Math.round(sc.w * k));
    const delta = sc.tone * sc.alpha * 255;
    for (let y = Math.round(sc.y0 * h); y < Math.round(sc.y1 * h); y++) {
      const [x0, x1] = gateRow(g, y);
      for (let x = Math.max(cx, x0); x < Math.min(cx + sw, x1); x++) {
        const i = (y * w + x) * 4;
        out[i] += delta;
        out[i + 1] += delta;
        out[i + 2] += delta;
      }
    }
  }
  for (const d of pr.dust) {
    const cx = g.x + d.x * g.w;
    const cy = d.y * h;
    const rx = Math.max(0.6, d.r * k);
    const ry = rx * d.squash;
    const col = d.dark ? [lo[0] * 0.6, lo[1] * 0.6, lo[2] * 0.6] : hi;
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      if (y < 0 || y >= h) continue;
      const [x0, x1] = gateRow(g, y);
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        if (x < x0 || x >= x1) continue;
        const q = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
        if (q > 1) continue;
        const i = (y * w + x) * 4;
        const a = 0.75 * (1 - q * 0.5);
        out[i] = lerp(out[i], col[0], a);
        out[i + 1] = lerp(out[i + 1], col[1], a);
        out[i + 2] = lerp(out[i + 2], col[2], a);
      }
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  const cache = { page: undefined, soft: undefined, tex: undefined, vig: new Map() };

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const g = gateBox(W, H);
    const kx = g.w / REF_W;
    const ky = H / REF_H;
    const clipGate = () => {
      ctx2d.beginPath();
      ctx2d.roundRect(g.x, 0, g.w, H, g.r);
      ctx2d.clip();
    };
    ctx2d.save();
    ctx2d.fillStyle = '#000';
    ctx2d.fillRect(0, 0, W, H);
    // 1. picture layer, carried by the gate weave and the slam jolts
    ctx2d.save();
    clipGate();
    ctx2d.translate(g.x + st.print.weave.x * ky, (st.print.weave.y + st.print.jolt) * ky);
    ctx2d.scale(kx, ky);
    paintPicture(ctx2d, st, cache);
    ctx2d.restore();
    // 2. one silver print pass (a recording context in tests has no pixels to read)
    if (typeof ctx2d.getImageData === 'function') {
      const img = ctx2d.getImageData(0, 0, W, H);
      img.data.set(silverPrint(img.data, W, H, st, false, vignetteFor(cache, W, H)));
      ctx2d.putImageData(img, 0, 0);
    }
    // 3. type layer, sharp and steady
    ctx2d.save();
    clipGate();
    ctx2d.translate(g.x, 0);
    ctx2d.scale(kx, ky);
    paintType(ctx2d, st);
    ctx2d.restore();
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!lastState) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return silverPrint(rgba, w, h, lastState, true, vignetteFor(cache, w, h));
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
      cache.page = undefined;
      cache.soft = undefined;
      cache.tex = undefined;
      cache.vig.clear();
    },
  };
}
