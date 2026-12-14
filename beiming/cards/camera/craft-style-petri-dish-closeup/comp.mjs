// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 microscope 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/microscope/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/petri-dish-closeup (培养皿视野), comp side.
// renderCanvas paints the whole 10 s film from the data side's state: the culture dish on a lit stage seen through an
// opening field iris, the log-spiral dive into one golden fleck, the plankton drawn cell by cell (a blurred far layer
// under a sharp near layer), focus that breathes at every objective change and a focal plane that sweeps the landing
// clean, then hairline marks anchored to the specimen, an accent scan that lights every named cell it counts, frosted
// reading panels, the instrument corner, subtitles and the title. process() is the reusable look: bright-field white
// point on the glass, iodine warmth in the darks, an uneven lamp and the round field iris.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, COUNT_TABLE, DISH, FRAME, MARKS, PARAMS_SPEC, ROLL_END, SPECIMEN, TAPE_TEXT, TARGET,
  evaluate, landingToWorld, toScreen,
} from './evaluate.mjs';

/** The only three families this card may name; the selftest checks every drawn glyph against fonts/. */
export const FONT_FAMILIES = Object.freeze({ sans: 'NotoSansSC', figures: 'Barlow', brush: 'MaShanZheng' });
const FIGURE_CHARS = new Set([...'0123456789.:%·…kmAIKM']);
const BRUSH_CHARS = new Set([...'北冥']);
const fontOf = (family, weight, px) => `${weight} ${Math.max(1, Math.round(px * 10) / 10)}px "${family}"`;

/** Scratch margin around the specimen plate (design px) so blurred edges never pull in black. */
const MARGIN = 28;
const PANEL_FILL = 'rgba(12, 14, 18, 0.72)';
const PANEL_RIM = 'rgba(255, 255, 255, 0.14)';
const TYPE_WHITE = 'rgba(244, 241, 234, 0.94)';
const TYPE_DIM = 'rgba(222, 218, 210, 0.72)';
const HALO = 'rgba(14, 16, 20, 0.55)';
const IRIS_DARK = [11, 13, 15];
const IODINE = [146, 88, 34];

const css = (rgb, a = 1) => `rgba(${rgb[0] | 0}, ${rgb[1] | 0}, ${rgb[2] | 0}, ${Math.round(clamp(a, 0, 1) * 1000) / 1000})`;
const mix3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

function buildPalette(p) {
  // transmission colours: bodies multiply onto the lit glass, so these are how much light each part lets through
  const stainTo = (rgb, k) => mix3(rgb, IODINE, clamp(k * p.stain, 0, 0.85));
  const glass = parseHexColor(p.glass);
  return {
    glass,
    accent: parseHexColor(p.accent),
    medium: stainTo(mix3(glass, [238, 226, 186], 0.14), 0.1),
    mediumEdge: stainTo(mix3(glass, [206, 198, 178], 0.35), 0.1),
    pale: stainTo([246, 232, 192], 0.16),
    body: stainTo([226, 192, 128], 0.24),
    edge: stainTo([178, 134, 72], 0.24),
    rim: stainTo([104, 74, 40], 0.2),
    plastid: stainTo([198, 146, 70], 0.3),
    grain: stainTo([132, 96, 54], 0.2),
    green: stainTo([150, 186, 110], 0.4),
    greenPale: stainTo([206, 226, 168], 0.35),
    greenRim: stainTo([86, 120, 62], 0.38),
    horn: stainTo([228, 182, 132], 0.28),
    hornDeep: stainTo([186, 128, 78], 0.28),
    hornRim: stainTo([112, 70, 38], 0.26),
    gel: stainTo([246, 242, 226], 0.1),
    gelEdge: stainTo([222, 212, 186], 0.14),
    debris: stainTo([186, 176, 160], 0.14),
    debrisRim: stainTo([108, 98, 86], 0.14),
    rod: stainTo([138, 126, 108], 0.16),
    strand: stainTo([218, 204, 176], 0.16),
    cloud: stainTo([176, 150, 84], 0.35),
  };
}

function makeCanvas(c, w, h) {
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
// Text: runs split by family (brush for the two title glyphs, Barlow for figures and the few Latin letters it carries,
// the sans for the rest); spaces are fixed gaps so no space glyph is ever asked of a fallback.

export function splitRuns(text) {
  const runs = [];
  for (const ch of String(text)) {
    const family = ch === ' ' ? null : BRUSH_CHARS.has(ch) ? 'brush' : FIGURE_CHARS.has(ch) ? 'figures' : 'sans';
    const last = runs.at(-1);
    if (last && last.family === family) last.s += ch;
    else runs.push({ family, s: ch });
  }
  return runs;
}

function runFont(family, px, weight) {
  if (family === 'brush') return fontOf(FONT_FAMILIES.brush, 400, px * 1.14);
  if (family === 'figures') return fontOf(FONT_FAMILIES.figures, weight === 400 ? 400 : 500, px);
  return fontOf(FONT_FAMILIES.sans, weight, px);
}

function runsWidth(c, runs, px, weight) {
  let w = 0;
  for (const r of runs) {
    if (r.family === null) {
      w += px * 0.32 * r.s.length;
      continue;
    }
    c.font = runFont(r.family, px, weight);
    w += c.measureText(r.s).width;
  }
  return w;
}

/** Draw mixed-family text on a baseline; returns its width. */
function drawRuns(c, text, x, base, px, color, { weight = 500, align = 'left', halo = false } = {}) {
  const runs = splitRuns(text);
  const w = runsWidth(c, runs, px, weight);
  let cx = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  for (const r of runs) {
    if (r.family === null) {
      cx += px * 0.32 * r.s.length;
      continue;
    }
    c.font = runFont(r.family, px, weight);
    if (halo) {
      c.lineWidth = Math.max(2, px * 0.16);
      c.lineJoin = 'round';
      c.strokeStyle = HALO;
      c.strokeText(r.s, cx, base);
    }
    c.fillStyle = color;
    c.fillText(r.s, cx, base);
    cx += c.measureText(r.s).width;
  }
  return w;
}

// ---------------------------------------------------------------------------------------------------------------
// Code-drawn signs (no font in the repo carries them).

function signTimes(c, x, base, size, color) {
  const h = size * 0.42;
  c.strokeStyle = color;
  c.lineWidth = Math.max(1.2, size * 0.085);
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(x, base - h);
  c.lineTo(x + h, base);
  c.moveTo(x + h, base - h);
  c.lineTo(x, base);
  c.stroke();
  return h;
}

function signDiameter(c, cx, cy, r, color, lw = 1.4) {
  c.strokeStyle = color;
  c.lineWidth = lw;
  c.beginPath();
  c.arc(cx, cy, r, 0, TAU);
  c.moveTo(cx - r * 1.05, cy + r * 1.05);
  c.lineTo(cx + r * 1.05, cy - r * 1.05);
  c.stroke();
}

function signField(c, cx, cy, r, color) {
  c.strokeStyle = color;
  c.lineWidth = 1.3;
  c.beginPath();
  c.arc(cx, cy, r, 0, TAU);
  for (let q = 0; q < 4; q++) {
    const a = (q * Math.PI) / 2;
    c.moveTo(cx + Math.cos(a) * r * 0.45, cy + Math.sin(a) * r * 0.45);
    c.lineTo(cx + Math.cos(a) * r * 1.35, cy + Math.sin(a) * r * 1.35);
  }
  c.stroke();
}

function signNosepiece(c, cx, cy, r, angle, color) {
  c.strokeStyle = color;
  c.fillStyle = color;
  c.lineWidth = 1.3;
  c.beginPath();
  c.arc(cx, cy, r, 0, TAU);
  c.stroke();
  for (let i = 0; i < 4; i++) {
    const a = angle + (i * Math.PI) / 2 - Math.PI / 2;
    c.beginPath();
    c.arc(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55, r * (i === 0 ? 0.3 : 0.2), 0, TAU);
    if (i === 0) c.fill();
    else c.stroke();
  }
}

function roundedPath(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y);
  c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r);
  c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

// ---------------------------------------------------------------------------------------------------------------
// Plankton, drawn in design px around the cell centre, already rotated. R is the body radius on screen.
// Bright-field light passes through the cells, so bodies absorb (multiply onto the glass) and overlaps darken; only
// refraction glints and the thin phase halo lighten.

function ellipsePath(c, x, y, rx, ry, rot = 0) {
  c.beginPath();
  c.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot, 0, TAU);
}

const absorb = (c) => { c.globalCompositeOperation = 'multiply'; };
const glint = (c) => { c.globalCompositeOperation = 'screen'; };

/** Irregular lumps of pigment inside a body of radius R (rx, ry: the body's half-extents). */
function plastids(c, seed, n, rx, ry, size, color, a) {
  c.fillStyle = css(color, a);
  for (let i = 0; i < n; i++) {
    const ang = hash1d(seed + i * 13, 3) * TAU;
    const d = 0.25 + 0.55 * Math.sqrt(hash1d(seed + i * 13, 5));
    const px = Math.cos(ang) * d * rx;
    const py = Math.sin(ang) * d * ry;
    c.beginPath();
    for (let j = 0; j < 3; j++) {
      const jx = px + (hash1d(seed + i * 7 + j, 21) - 0.5) * size * 1.4;
      const jy = py + (hash1d(seed + i * 7 + j, 22) - 0.5) * size * 1.4;
      const jr = size * (0.45 + 0.4 * hash1d(seed + i * 7 + j, 23));
      c.moveTo(jx + jr, jy);
      c.arc(jx, jy, jr, 0, TAU);
    }
    c.fill();
  }
}

function granules(c, seed, n, rx, ry, color, a) {
  c.fillStyle = css(color, a);
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const ang = hash1d(seed + i * 31, 41) * TAU;
    const d = Math.sqrt(hash1d(seed + i * 31, 42)) * 0.86;
    const gr = 0.45 + 0.7 * hash1d(seed + i * 31, 43);
    const gx = Math.cos(ang) * d * rx;
    const gy = Math.sin(ang) * d * ry;
    c.moveTo(gx + gr, gy);
    c.arc(gx, gy, gr, 0, TAU);
  }
  c.fill();
}

function droplets(c, seed, n, rx, ry, R) {
  glint(c);
  for (let i = 0; i < n; i++) {
    const ang = hash1d(seed + i * 17, 51) * TAU;
    const d = 0.2 + 0.5 * hash1d(seed + i * 17, 52);
    const x = Math.cos(ang) * d * rx;
    const y = Math.sin(ang) * d * ry;
    const r = Math.max(0.8, R * (0.04 + 0.04 * hash1d(seed + i, 53)));
    const g = c.createRadialGradient(x, y, 0, x, y, r * 1.6);
    g.addColorStop(0, 'rgba(255, 252, 236, 0.75)');
    g.addColorStop(1, 'rgba(255, 252, 236, 0)');
    c.fillStyle = g;
    ellipsePath(c, x, y, r * 1.6, r * 1.6);
    c.fill();
  }
  absorb(c);
}

function phaseHalo(c, pathFn, lw, a = 0.22) {
  glint(c);
  pathFn();
  c.lineWidth = lw;
  c.strokeStyle = `rgba(255, 253, 244, ${a})`;
  c.stroke();
  absorb(c);
}

function drawDiscDiatom(c, R, cell, pal) {
  if (R > 3) phaseHalo(c, () => ellipsePath(c, 0, 0, R * 1.05, R * 1.05), Math.max(1, R * 0.06));
  const g = c.createRadialGradient(-R * 0.18, -R * 0.22, R * 0.05, 0, 0, R);
  g.addColorStop(0, css(pal.pale));
  g.addColorStop(0.7, css(pal.body));
  g.addColorStop(0.94, css(pal.edge));
  g.addColorStop(1, css(pal.rim));
  c.fillStyle = g;
  ellipsePath(c, 0, 0, R, R);
  c.fill();
  if (R > 6) plastids(c, cell.seed, 5 + (cell.seed % 8), R * 0.8, R * 0.8, R * 0.13, pal.plastid, 0.6);
  if (R > 13) {
    const rings = cell.rings;
    c.lineWidth = Math.max(0.6, R * (cell.hero ? 0.02 : 0.026));
    c.strokeStyle = css(pal.rim, cell.hero ? 0.42 : 0.3);
    for (let k = 1; k <= rings; k++) {
      const rr = R * (0.16 + (0.76 * k) / rings);
      const dot = Math.max(0.7, rr * 0.05);
      c.setLineDash([dot, dot * 1.3]);
      ellipsePath(c, 0, 0, rr, rr);
      c.stroke();
    }
    if (cell.hero) {
      // radial rows of pores cross the rings: the valve reads as a lattice
      c.lineWidth = Math.max(0.6, R * 0.011);
      c.strokeStyle = css(pal.rim, 0.26);
      c.setLineDash([R * 0.026, R * 0.038]);
      c.beginPath();
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * TAU;
        c.moveTo(Math.cos(a) * R * 0.15, Math.sin(a) * R * 0.15);
        c.lineTo(Math.cos(a) * R * 0.9, Math.sin(a) * R * 0.9);
      }
      c.stroke();
      c.setLineDash([]);
      c.lineWidth = Math.max(0.8, R * 0.018);
      c.strokeStyle = css(pal.rim, 0.5);
      ellipsePath(c, 0, 0, R * 0.12, R * 0.12);
      c.stroke();
    }
    c.setLineDash([]);
  }
  if (R > 5) granules(c, cell.seed, Math.round(clamp(R * 0.9, 4, 30)), R, R, pal.grain, 0.42);
  c.lineWidth = Math.max(0.8, R * 0.045);
  c.strokeStyle = css(pal.rim, 0.9);
  ellipsePath(c, 0, 0, R, R);
  c.stroke();
  if (R > 6) {
    glint(c);
    c.lineWidth = Math.max(0.6, R * 0.03);
    c.strokeStyle = 'rgba(255, 250, 230, 0.28)';
    ellipsePath(c, 0, 0, R * 0.9, R * 0.9);
    c.stroke();
    absorb(c);
    droplets(c, cell.seed, 1 + (cell.seed % 3), R * 0.7, R * 0.7, R);
  }
}

function pennatePath(c, L, w) {
  c.beginPath();
  c.moveTo(-L, 0);
  c.bezierCurveTo(-L * 0.55, -w * 1.33, L * 0.55, -w * 1.33, L, 0);
  c.bezierCurveTo(L * 0.55, w * 1.33, -L * 0.55, w * 1.33, -L, 0);
  c.closePath();
}

function drawPennate(c, R, cell, pal) {
  const L = R;
  const w = R * cell.aspect;
  if (R > 4) phaseHalo(c, () => pennatePath(c, L * 1.04, w * 1.14), Math.max(1, w * 0.14));
  const g = c.createLinearGradient(0, -w, 0, w);
  g.addColorStop(0, css(pal.rim));
  g.addColorStop(0.16, css(pal.edge));
  g.addColorStop(0.5, css(pal.pale));
  g.addColorStop(0.84, css(pal.edge));
  g.addColorStop(1, css(pal.rim));
  pennatePath(c, L, w);
  c.fillStyle = g;
  c.fill();
  if (R > 6) {
    c.fillStyle = css(pal.plastid, 0.62);
    for (const side of [-1, 1]) {
      c.beginPath();
      c.moveTo(-L * 0.68, side * w * 0.2);
      c.quadraticCurveTo(0, side * w * 0.95, L * 0.68, side * w * 0.2);
      c.quadraticCurveTo(0, side * w * 0.42, -L * 0.68, side * w * 0.2);
      c.fill();
    }
  }
  if (R > 14) {
    c.setLineDash([Math.max(0.6, L * 0.022), Math.max(0.9, L * 0.032)]);
    c.lineWidth = w * 0.55;
    c.strokeStyle = css(pal.rim, 0.13);
    c.beginPath();
    c.moveTo(-L * 0.8, -w * 0.48);
    c.lineTo(L * 0.8, -w * 0.48);
    c.moveTo(-L * 0.8, w * 0.48);
    c.lineTo(L * 0.8, w * 0.48);
    c.stroke();
    c.setLineDash([]);
  }
  if (R > 8) {
    c.lineWidth = Math.max(0.6, w * 0.06);
    c.strokeStyle = css(pal.rim, 0.6);
    c.beginPath();
    c.moveTo(-L * 0.86, 0);
    c.lineTo(-L * 0.07, 0);
    c.moveTo(L * 0.07, 0);
    c.lineTo(L * 0.86, 0);
    c.stroke();
    c.fillStyle = css(pal.rim, 0.5);
    ellipsePath(c, 0, 0, w * 0.15, w * 0.2);
    c.fill();
    granules(c, cell.seed, Math.round(clamp(R * 0.4, 3, 16)), L * 0.8, w * 0.7, pal.grain, 0.4);
  }
  pennatePath(c, L, w);
  c.lineWidth = Math.max(0.8, w * 0.08);
  c.strokeStyle = css(pal.rim, 0.9);
  c.stroke();
  if (R > 10) droplets(c, cell.seed, 1 + (cell.seed % 2), L * 0.6, w * 0.4, w * 1.6);
}

function drawChain(c, R, cell, pal) {
  const step = R * 2.1;
  const n = cell.n;
  c.lineWidth = Math.max(0.5, R * 0.09);
  c.strokeStyle = css(pal.hornRim, 0.55);
  c.beginPath();
  for (let j = 0; j <= n; j++) {
    const jx = (j - n / 2) * step;
    for (const sgn of [-1, 1]) {
      const len = R * (4 + 3 * hash1d(cell.seed + j * 7 + (sgn > 0 ? 1 : 0), 11));
      const lean = sgn * (j < n / 2 ? -1 : 1);
      c.moveTo(jx, sgn * R * 0.7);
      c.quadraticCurveTo(jx + lean * R * 1.4, sgn * len * 0.55, jx + lean * R * 2.6, sgn * len);
    }
  }
  c.stroke();
  for (let i = 0; i < n; i++) {
    const cx = (i - (n - 1) / 2) * step;
    roundedPath(c, cx - R * 0.95, -R * 0.8, R * 1.9, R * 1.6, R * 0.38);
    c.fillStyle = css(pal.body);
    c.fill();
    c.lineWidth = Math.max(0.7, R * 0.1);
    c.strokeStyle = css(pal.rim, 0.85);
    c.stroke();
    if (R > 3) {
      c.fillStyle = css(pal.plastid, 0.7);
      ellipsePath(c, cx + R * 0.15 * (hash1d(cell.seed + i, 2) - 0.5), 0, R * 0.46, R * 0.36, hash1d(cell.seed + i, 3));
      c.fill();
    }
  }
}

function drawHorned(c, R, cell, pal) {
  const g = c.createLinearGradient(-R, -R, R, R);
  g.addColorStop(0, css(pal.horn));
  g.addColorStop(1, css(pal.hornDeep));
  c.fillStyle = g;
  c.strokeStyle = css(pal.hornRim, 0.9);
  c.lineWidth = Math.max(0.7, R * 0.05);
  c.beginPath();
  // apical horn and two antapical horns, then the body
  c.moveTo(-R * 0.14, -R * 0.85);
  c.lineTo(R * 0.02, -R * 3.4);
  c.lineTo(R * 0.16, -R * 0.85);
  c.moveTo(-R * 0.75, R * 0.35);
  c.lineTo(-R * 1.25, R * 2.5);
  c.lineTo(-R * 0.42, R * 0.55);
  c.moveTo(R * 0.5, R * 0.68);
  c.lineTo(R * 0.85, R * 1.9);
  c.lineTo(R * 0.76, R * 0.42);
  c.fill();
  c.stroke();
  c.beginPath();
  c.moveTo(0, -R * 0.95);
  c.quadraticCurveTo(R * 1.02, -R * 0.62, R * 0.95, R * 0.15);
  c.quadraticCurveTo(R * 0.62, R * 0.95, R * 0.08, R * 0.9);
  c.quadraticCurveTo(-R * 0.6, R * 0.85, -R * 0.92, R * 0.2);
  c.quadraticCurveTo(-R * 1.02, -R * 0.55, 0, -R * 0.95);
  c.closePath();
  c.fill();
  c.stroke();
  if (R > 6) {
    plastids(c, cell.seed, 7, R * 0.7, R * 0.6, R * 0.16, pal.plastid, 0.5);
    c.lineWidth = Math.max(0.8, R * 0.07);
    c.strokeStyle = css(pal.hornRim, 0.6);
    c.beginPath();
    c.moveTo(-R * 0.94, R * 0.02);
    c.quadraticCurveTo(0, R * 0.22, R * 0.96, -R * 0.06);
    c.stroke();
    granules(c, cell.seed, 14, R * 0.75, R * 0.7, pal.grain, 0.4);
    droplets(c, cell.seed, 2, R * 0.6, R * 0.5, R);
  }
}

function drawGel(c, R, cell, pal) {
  const g = c.createRadialGradient(0, 0, R * 0.6, 0, 0, R);
  g.addColorStop(0, css(pal.gel));
  g.addColorStop(0.92, css(pal.gelEdge));
  g.addColorStop(1, 'rgba(255, 255, 255, 1)');
  c.fillStyle = g;
  ellipsePath(c, 0, 0, R, R * 0.92);
  c.fill();
  if (R > 3) phaseHalo(c, () => ellipsePath(c, 0, 0, R, R * 0.92), Math.max(0.8, R * 0.025), 0.3);
  const n = cell.n;
  const cr = Math.max(0.7, R * 0.07);
  for (let i = 0; i < n; i++) {
    const ang = hash1d(cell.seed + i * 3, 61) * TAU;
    const d = (0.82 + 0.12 * hash1d(cell.seed + i * 3, 62)) * R;
    c.fillStyle = css(pal.body);
    ellipsePath(c, Math.cos(ang) * d, Math.sin(ang) * d * 0.92, cr, cr);
    c.fill();
    if (R > 20) {
      c.fillStyle = css(pal.plastid, 0.6);
      ellipsePath(c, Math.cos(ang) * d, Math.sin(ang) * d * 0.92, cr * 0.55, cr * 0.55);
      c.fill();
    }
  }
}

function drawGreen(c, R, cell, pal) {
  const g = c.createRadialGradient(-R * 0.3, -R * 0.3, 0, 0, 0, R);
  g.addColorStop(0, css(pal.greenPale));
  g.addColorStop(1, css(pal.green));
  c.fillStyle = g;
  ellipsePath(c, 0, 0, R, R);
  c.fill();
  c.lineWidth = Math.max(0.6, R * 0.14);
  c.strokeStyle = css(pal.greenRim, 0.8);
  c.stroke();
  if (R > 3) {
    c.fillStyle = css(pal.greenRim, 0.45);
    c.beginPath();
    c.arc(0, 0, R * 0.78, Math.PI * 0.15, Math.PI * 1.05);
    c.arc(R * 0.1, -R * 0.05, R * 0.5, Math.PI * 1.05, Math.PI * 0.15, true);
    c.fill();
    glint(c);
    c.fillStyle = 'rgba(255, 252, 236, 0.45)';
    ellipsePath(c, -R * 0.3, -R * 0.32, R * 0.2, R * 0.2);
    c.fill();
    absorb(c);
  }
}

function debrisPath(c, R, seed) {
  const n = 6 + (seed % 4);
  c.beginPath();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU;
    const rr = R * (0.5 + 0.5 * hash1d(seed + i * 5, 17));
    if (i === 0) c.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
    else c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  c.closePath();
}

function drawDebris(c, R, cell, pal) {
  debrisPath(c, R, cell.seed);
  c.fillStyle = css(pal.debris);
  c.fill();
  c.lineWidth = Math.max(0.6, R * 0.07);
  c.strokeStyle = css(pal.debrisRim, 0.7);
  c.stroke();
  if (R > 4) granules(c, cell.seed, Math.round(clamp(R, 3, 12)), R * 0.6, R * 0.6, pal.debrisRim, 0.5);
}

function drawRod(c, R, cell, pal) {
  c.lineCap = 'round';
  c.lineWidth = Math.max(0.8, R * cell.aspect * 2);
  c.strokeStyle = css(pal.rod, 0.85);
  c.beginPath();
  c.moveTo(-R, 0);
  c.lineTo(R, 0);
  c.stroke();
  c.lineCap = 'butt';
}

function drawStrand(c, R, cell, pal) {
  const bend = (hash1d(cell.seed, 71) - 0.5) * R * 0.8;
  c.lineCap = 'round';
  c.lineWidth = Math.max(0.8, R * 0.035);
  c.strokeStyle = css(pal.strand, 0.6);
  c.beginPath();
  c.moveTo(-R, 0);
  c.bezierCurveTo(-R * 0.3, bend, R * 0.3, -bend, R, bend * 0.4);
  c.stroke();
  c.lineWidth = Math.max(0.6, R * 0.012);
  c.strokeStyle = css(pal.rod, 0.4);
  c.stroke();
  c.lineCap = 'butt';
}

const DRAWERS = Object.freeze({
  disc: drawDiscDiatom,
  pennate: drawPennate,
  chain: drawChain,
  horn: drawHorned,
  gel: drawGel,
  green: drawGreen,
  debris: drawDebris,
  rod: drawRod,
  strand: drawStrand,
});
const REACH = Object.freeze({ disc: 1.1, pennate: 1.1, chain: 6, horn: 3.5, gel: 1.1, green: 1.1, debris: 1.1, rod: 1.1, strand: 1.2 });

function cellReach(cell) {
  return cell.type === 'chain' ? cell.r * (cell.n * 1.1 + 5) : cell.r * REACH[cell.type];
}

function drawCells(c, cells, cam, pal, depth) {
  const k = cam.k;
  absorb(c);
  for (const cell of cells) {
    if (cell.depth !== depth) continue;
    const reach = cellReach(cell) * k;
    const [x, y] = toScreen(cam, [cell.x, cell.y]);
    if (x < -MARGIN - reach || x > FRAME[0] + MARGIN + reach || y < -MARGIN - reach || y > FRAME[1] + MARGIN + reach) continue;
    const R = cell.r * k;
    if (R < 1.1) {
      const col = cell.type === 'green' ? pal.green : cell.type === 'rod' || cell.type === 'strand' ? pal.rod : pal.edge;
      c.fillStyle = css(col, clamp(R * 0.8, 0.1, 0.8));
      const s = Math.max(1, R * 2);
      c.fillRect(x - s / 2, y - s / 2, s, s);
      continue;
    }
    c.save();
    c.translate(x, y);
    c.rotate(cell.rot + cam.roll);
    DRAWERS[cell.type](c, R, cell, pal);
    c.restore();
  }
  c.globalCompositeOperation = 'source-over';
}

/** A filled outline that covers one cell on screen (used for the counted-cell mask). */
function silhouettePath(c, cell, R) {
  if (cell.type === 'pennate') ellipsePath(c, 0, 0, R * 1.02, R * cell.aspect * 1.05);
  else if (cell.type === 'chain') ellipsePath(c, 0, 0, R * 1.08 * cell.n, R * 0.95);
  else if (cell.type === 'debris') debrisPath(c, R * 1.06, cell.seed);
  else ellipsePath(c, 0, 0, R * 1.04, R * 1.04);
}

// ---------------------------------------------------------------------------------------------------------------
// The medium between the cells: one periodic tile of soft mottling and fine particles, laid in world space.

function periodicNoise(u, v, cells, seed) {
  const x = u * cells;
  const y = v * cells;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const at = (ix, iy) => hash2d(((ix % cells) + cells) % cells, ((iy % cells) + cells) % cells, seed);
  return lerp(lerp(at(x0, y0), at(x0 + 1, y0), sx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), sx), sy);
}

function buildMediumTile(c, pal, size = 160) {
  const cv = makeCanvas(c, size, size);
  const tc = cv?.getContext?.('2d');
  if (!tc || typeof tc.createImageData !== 'function') return null;
  const img = tc.createImageData(size, size);
  const d = img.data;
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      const u = x / size;
      const v = y / size;
      const n = periodicNoise(u, v, 4, 31) * 0.5 + periodicNoise(u, v, 8, 32) * 0.3 + periodicNoise(u, v, 16, 33) * 0.2;
      let a = clamp((n - 0.42) * 0.32, 0, 0.11);
      let col = pal.cloud;
      if (hash2d(x, y, 47) > 0.9955) {
        a = 0.32;
        col = pal.rim;
      }
      d[i] = col[0];
      d[i + 1] = col[1];
      d[i + 2] = col[2];
      d[i + 3] = Math.round(a * 255);
    }
  }
  tc.putImageData(img, 0, 0);
  return cv;
}

const TILE_MM = 0.42;

function screenToWorld(cam, x, y) {
  const dx = x - cam.br;
  const dy = y - cam.bi;
  const den = cam.ar * cam.ar + cam.ai * cam.ai;
  return [(dx * cam.ar + dy * cam.ai) / den, (dy * cam.ar - dx * cam.ai) / den];
}

function worldBounds(cam) {
  const pts = [[-MARGIN, -MARGIN], [FRAME[0] + MARGIN, -MARGIN], [-MARGIN, FRAME[1] + MARGIN], [FRAME[0] + MARGIN, FRAME[1] + MARGIN]]
    .map(([x, y]) => screenToWorld(cam, x, y));
  return {
    pts,
    x0: Math.min(...pts.map((p) => p[0])),
    x1: Math.max(...pts.map((p) => p[0])),
    y0: Math.min(...pts.map((p) => p[1])),
    y1: Math.max(...pts.map((p) => p[1])),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The specimen plate: bench, dish, medium, specks, far cells (blurred) and near cells, onto a margin-padded canvas.

function setWorld(c, cam, sx, sy) {
  c.setTransform(sx * cam.ar, sy * cam.ai, -sx * cam.ai, sy * cam.ar, sx * (cam.br + MARGIN), sy * (cam.bi + MARGIN));
}

function setDesign(c, sx, sy) {
  c.setTransform(sx, 0, 0, sy, sx * MARGIN, sy * MARGIN);
}

function paintDish(c, st, pal, sx, sy, bounds) {
  const { cam } = st;
  const inside = bounds.pts.every(([x, y]) => Math.hypot(x, y) < DISH.medium - 0.3);
  setDesign(c, sx, sy);
  if (inside) {
    c.fillStyle = css(pal.medium);
    c.fillRect(-MARGIN, -MARGIN, FRAME[0] + 2 * MARGIN, FRAME[1] + 2 * MARGIN);
    return;
  }
  // graphite bench under a slow pool of light (screen space: it has no texture to give away the roll)
  const lx = st.pool.x * FRAME[0];
  const ly = st.pool.y * FRAME[1];
  const bench = c.createRadialGradient(lx, ly, 40, lx, ly, FRAME[0] * 1.05);
  bench.addColorStop(0, '#2C3238');
  bench.addColorStop(0.5, '#161A1E');
  bench.addColorStop(1, '#0A0C0E');
  c.fillStyle = bench;
  c.fillRect(-MARGIN, -MARGIN, FRAME[0] + 2 * MARGIN, FRAME[1] + 2 * MARGIN);

  setWorld(c, cam, sx, sy);
  const shadow = c.createRadialGradient(1.6, 2.2, DISH.r * 0.9, 1.6, 2.2, DISH.r * 1.12);
  shadow.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
  shadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  c.fillStyle = shadow;
  ellipsePath(c, 1.6, 2.2, DISH.r * 1.12, DISH.r * 1.12);
  c.fill();
  // the dish bottom, lit from below: warm glass, a touch greyer at the edge
  const lit = c.createRadialGradient(-6, -8, 4, 0, 0, DISH.r);
  lit.addColorStop(0, css(pal.medium));
  lit.addColorStop(0.82, css(pal.medium));
  lit.addColorStop(1, css(pal.mediumEdge));
  c.fillStyle = lit;
  ellipsePath(c, 0, 0, DISH.r, DISH.r);
  c.fill();
  // meniscus and the wall: dark refraction lines either side of a pale band, one specular arc toward the lamp
  c.lineWidth = 0.9;
  c.strokeStyle = 'rgba(96, 88, 70, 0.28)';
  ellipsePath(c, 0, 0, DISH.medium + 0.4, DISH.medium + 0.4);
  c.stroke();
  c.lineWidth = DISH.wall;
  c.strokeStyle = 'rgba(206, 212, 216, 0.32)';
  ellipsePath(c, 0, 0, DISH.r + 0.4, DISH.r + 0.4);
  c.stroke();
  c.lineWidth = 0.28;
  c.strokeStyle = 'rgba(28, 32, 36, 0.55)';
  ellipsePath(c, 0, 0, DISH.r - 0.35, DISH.r - 0.35);
  c.stroke();
  ellipsePath(c, 0, 0, DISH.r + 1.2, DISH.r + 1.2);
  c.stroke();
  c.lineCap = 'round';
  c.lineWidth = 0.55;
  c.strokeStyle = 'rgba(255, 255, 252, 0.7)';
  c.beginPath();
  c.arc(0, 0, DISH.r + 0.4, -2.55, -1.55);
  c.stroke();
  c.lineWidth = 0.3;
  c.strokeStyle = 'rgba(255, 255, 252, 0.35)';
  c.beginPath();
  c.arc(0, 0, DISH.r + 0.4, 0.55, 1.2);
  c.stroke();
  c.lineCap = 'butt';
}

function paintMedium(c, st, pal, tile, sx, sy, bounds) {
  const { cam } = st;
  const fov = cam.fov;
  // the golden fleck seen from afar
  const cloudA = smoothstep(5, 16, fov);
  if (cloudA > 0.01) {
    setWorld(c, cam, sx, sy);
    const g = c.createRadialGradient(TARGET[0], TARGET[1], 0, TARGET[0], TARGET[1], 3.8);
    g.addColorStop(0, css(pal.cloud, 0.55 * cloudA));
    g.addColorStop(0.45, css(pal.cloud, 0.28 * cloudA));
    g.addColorStop(1, css(pal.cloud, 0));
    c.fillStyle = g;
    ellipsePath(c, TARGET[0], TARGET[1], 3.8, 3.8);
    c.fill();
  }
  // mottled medium, only once it is big enough to see
  const tileA = 1 - smoothstep(4, 10, fov);
  if (tile && tileA > 0.01) {
    setWorld(c, cam, sx, sy);
    c.globalAlpha = tileA;
    const ix0 = Math.floor(bounds.x0 / TILE_MM);
    const ix1 = Math.floor(bounds.x1 / TILE_MM);
    const iy0 = Math.floor(bounds.y0 / TILE_MM);
    const iy1 = Math.floor(bounds.y1 / TILE_MM);
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) c.drawImage(tile, ix * TILE_MM, iy * TILE_MM, TILE_MM * 1.002, TILE_MM * 1.002);
    }
    c.globalAlpha = 1;
  }
  // the rest of the dish: specks
  const speckA = smoothstep(3, 9, fov);
  if (speckA > 0.01) {
    setDesign(c, sx, sy);
    const k = cam.k;
    for (const [wx, wy, size, a] of SPECIMEN.specks) {
      const [x, y] = toScreen(cam, [wx, wy]);
      if (x < -MARGIN || x > FRAME[0] + MARGIN || y < -MARGIN || y > FRAME[1] + MARGIN) continue;
      const R = size * k;
      c.fillStyle = css(pal.rim, a * speckA * clamp(R * 1.4, 0.15, 1));
      const s = Math.max(1, R * 2);
      c.fillRect(x - s / 2, y - s / 2, s, s);
    }
  }
}

function paintTape(c, st, sx, sy) {
  const { cam } = st;
  const ang = 2.48;
  const wx = Math.cos(ang) * (DISH.r - 3.2);
  const wy = Math.sin(ang) * (DISH.r - 3.2);
  const [x, y] = toScreen(cam, [wx, wy]);
  const k = cam.k;
  const tw = 24 * k;
  const th = 9 * k;
  if (th > 900 || x < -tw || x > FRAME[0] + tw || y < -tw || y > FRAME[1] + tw) return;
  setDesign(c, sx, sy);
  c.save();
  c.translate(x, y);
  c.rotate(cam.roll - 0.16); // stuck on square to the bench, not to the rim: it reads upright
  c.fillStyle = 'rgba(0, 0, 0, 0.35)';
  c.fillRect(-tw / 2 + 0.6 * k, -th / 2 + 0.8 * k, tw, th);
  c.fillStyle = 'rgba(236, 230, 214, 0.96)';
  c.fillRect(-tw / 2, -th / 2, tw, th);
  c.textBaseline = 'alphabetic';
  c.textAlign = 'left';
  c.fillStyle = 'rgba(28, 30, 36, 0.92)';
  c.font = fontOf(FONT_FAMILIES.brush, 400, 6.4 * k);
  c.fillText(TAPE_TEXT.brush, -tw / 2 + 2 * k, th * 0.28);
  c.font = fontOf(FONT_FAMILIES.figures, 500, 4.2 * k);
  c.textAlign = 'right';
  c.fillText(TAPE_TEXT.figures, tw / 2 - 2 * k, th * 0.22);
  c.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// Marks and readings (design px on the main canvas).

const screenOf = (st, local) => toScreen(st.cam, landingToWorld(local));
const markTwist = (st) => st.cam.roll - (ROLL_END * Math.PI) / 180;

function hairline(c, draw, lw = 1.6) {
  c.lineCap = 'round';
  c.strokeStyle = HALO;
  c.lineWidth = lw + 2.2;
  draw();
  c.stroke();
  c.strokeStyle = 'rgba(250, 249, 244, 0.95)';
  c.lineWidth = lw;
  draw();
  c.stroke();
}

function drawCountMask(c, st, pal) {
  const { cam, count } = st;
  const r = MARKS.circle.r;
  for (const row of COUNT_TABLE) {
    if (row.along > count.front) break;
    const cell = SPECIMEN.cells[row.id];
    const [x, y] = toScreen(cam, [cell.x, cell.y]);
    const R = cell.r * cam.k;
    c.save();
    c.translate(x, y);
    c.rotate(cell.rot + cam.roll);
    silhouettePath(c, cell, R);
    if (row.named) {
      const fresh = Math.exp(-(count.front - row.along) / (0.16 * r));
      c.fillStyle = css(pal.accent, count.traceA * (0.3 + 0.42 * fresh));
      c.fill();
      c.lineWidth = 1;
      c.strokeStyle = css(pal.accent, count.traceA * 0.8);
      c.stroke();
    } else {
      c.setLineDash([3, 3]);
      c.lineWidth = 1.2;
      c.strokeStyle = 'rgba(250, 249, 244, 0.85)';
      c.stroke();
      c.setLineDash([]);
    }
    c.restore();
  }
}

function drawCircleMark(c, st, pal) {
  const { cam, count } = st;
  if (count.drawP <= 0) return null;
  const [cx, cy] = screenOf(st, MARKS.circle.local);
  const R = MARKS.circle.r * cam.k;
  const tw = markTwist(st);
  const a0 = -Math.PI / 2 + tw;
  const sweep = TAU * count.drawP;
  hairline(c, () => {
    c.beginPath();
    c.arc(cx, cy, R, a0, a0 + sweep);
  });
  for (let q = 0; q < 4; q++) {
    if (count.drawP < q / 4 + 0.02) continue;
    const a = a0 + (q * Math.PI) / 2;
    hairline(c, () => {
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * (R + 3), cy + Math.sin(a) * (R + 3));
      c.lineTo(cx + Math.cos(a) * (R + 12), cy + Math.sin(a) * (R + 12));
    });
  }
  if (count.scanning) {
    // the scan front: a chord across the circle, perpendicular to the scan axis
    const half = Math.sqrt(Math.max(0, MARKS.circle.r ** 2 - count.front ** 2));
    const [x0, y0] = screenOf(st, [MARKS.circle.local[0] + count.front, MARKS.circle.local[1] - half]);
    const [x1, y1] = screenOf(st, [MARKS.circle.local[0] + count.front, MARKS.circle.local[1] + half]);
    c.lineCap = 'round';
    c.strokeStyle = css(pal.accent, 0.28);
    c.lineWidth = 7;
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.stroke();
    c.strokeStyle = css(pal.accent, 0.95);
    c.lineWidth = 2;
    c.stroke();
  }
  if (count.labelA > 0.01) {
    c.save();
    c.globalAlpha = count.labelA;
    const base = cy - R - 18;
    const w = 22 + runsWidth(c, splitRuns(count.diameterLabel), 17, 500);
    const x = cx - w / 2;
    c.strokeStyle = HALO;
    signDiameter(c, x + 7, base - 6, 6.5, HALO, 3.4);
    signDiameter(c, x + 7, base - 6, 6.5, 'rgba(250, 249, 244, 0.95)', 1.4);
    drawRuns(c, count.diameterLabel, x + 22, base, 17, 'rgba(250, 249, 244, 0.95)', { halo: true });
    c.restore();
  }
  return { cx, cy, R };
}

function drawRingMark(c, st) {
  const { cam, ring } = st;
  if (ring.drawP <= 0) return null;
  const [cx, cy] = screenOf(st, MARKS.hero.local);
  const R = MARKS.hero.r * cam.k + 7;
  const tw = markTwist(st);
  const a0 = Math.PI + tw;
  hairline(c, () => {
    c.beginPath();
    c.arc(cx, cy, R, a0, a0 + TAU * ring.drawP);
  }, 1.5);
  // caliper ticks at the two ends of the measured diameter
  const tick = smoothstep(0.55, 0.9, ring.drawP);
  if (tick > 0) {
    for (const end of [0, Math.PI]) {
      const a = tw + end;
      const ex = cx + Math.cos(a) * R;
      const ey = cy + Math.sin(a) * R;
      const nx = -Math.sin(a) * 8 * tick;
      const ny = Math.cos(a) * 8 * tick;
      hairline(c, () => {
        c.beginPath();
        c.moveTo(ex - nx, ey - ny);
        c.lineTo(ex + nx, ey + ny);
      }, 1.5);
    }
  }
  return { cx, cy, R };
}

function frostedPanel(c, frost, x, y, w, h, a) {
  if (a <= 0.01) return;
  c.save();
  c.globalAlpha = a;
  roundedPath(c, x, y, w, h, 7);
  c.save();
  c.clip();
  if (frost) c.drawImage(frost.cv, x * frost.k, y * frost.k, w * frost.k, h * frost.k, x, y, w, h);
  c.fillStyle = PANEL_FILL;
  c.fillRect(x, y, w, h);
  c.restore();
  c.strokeStyle = PANEL_RIM;
  c.lineWidth = 1;
  roundedPath(c, x + 0.5, y + 0.5, w - 1, h - 1, 7);
  c.stroke();
  c.restore();
}

function leader(c, pts, a) {
  c.save();
  c.globalAlpha = a;
  hairline(c, () => {
    c.beginPath();
    c.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts.slice(1)) c.lineTo(p[0], p[1]);
  }, 1.2);
  c.restore();
}

function scaleAbout(c, x, y, s) {
  c.translate(x, y);
  c.scale(s, s);
  c.translate(-x, -y);
}

function drawCountPanel(c, st, pal, frost, circle) {
  const { count } = st;
  if (!circle || count.panelA <= 0.01) return;
  const w = 198;
  const h = 128;
  const x = Math.max(20, circle.cx - circle.R - 42 - w);
  const y = circle.cy - h / 2;
  leader(c, [[circle.cx - circle.R - 3, circle.cy], [x + w, circle.cy]], count.panelA);
  frostedPanel(c, frost, x, y, w, h, count.panelA);
  c.save();
  c.globalAlpha = count.panelA;
  drawRuns(c, '已识别', x + 16, y + 30, 16, TYPE_WHITE);
  c.save();
  scaleAbout(c, x + 14, y + 92, 1 + 0.12 * count.spring);
  c.font = fontOf(FONT_FAMILIES.figures, 300, 60);
  c.fillStyle = css(pal.accent);
  c.textAlign = 'left';
  c.fillText(String(count.shown), x + 14, y + 92);
  c.restore();
  if (count.subA > 0.01) {
    c.globalAlpha = count.panelA * count.subA;
    drawRuns(c, `未能识别 ${count.unnamedShown}`, x + 16, y + 116, 14, TYPE_DIM, { weight: 400 });
  }
  c.restore();
}

function drawRingPanel(c, st, pal, frost, ringMark) {
  const { ring } = st;
  if (!ringMark || ring.panelA <= 0.01) return;
  const w = 178;
  const h = 96;
  const x = Math.min(FRAME[0] - 24 - w, ringMark.cx + ringMark.R + 54);
  const y = ringMark.cy + ringMark.R * 0.32;
  const a = 0.42;
  const sx0 = ringMark.cx + Math.cos(a) * (ringMark.R + 3);
  const sy0 = ringMark.cy + Math.sin(a) * (ringMark.R + 3);
  leader(c, [[sx0, sy0], [x - 16, y + 26], [x, y + 26]], ring.panelA);
  frostedPanel(c, frost, x, y, w, h, ring.panelA);
  c.save();
  c.globalAlpha = ring.panelA;
  signDiameter(c, x + 24, y + 22, 7, TYPE_WHITE, 1.4);
  c.save();
  scaleAbout(c, x + 14, y + 78, 1 + 0.12 * ring.spring);
  c.font = fontOf(FONT_FAMILIES.figures, 300, 50);
  c.fillStyle = css(pal.accent);
  c.textAlign = 'left';
  c.fillText(ring.valueLabel, x + 14, y + 78);
  const vw = c.measureText(ring.valueLabel).width;
  c.font = fontOf(FONT_FAMILIES.figures, 400, 20);
  c.fillStyle = TYPE_WHITE;
  c.fillText('mm', x + 20 + vw, y + 78);
  c.restore();
  c.restore();
}

function drawInstruments(c, st, frost) {
  const a = st.panelsA;
  if (a <= 0.01) return;
  const x = 24;
  const y = 604;
  const w = 296;
  const h = 92;
  frostedPanel(c, frost, x, y, w, h, a);
  c.save();
  c.globalAlpha = a;
  const bar = st.scaleBar;
  drawRuns(c, bar.label, x + 18, y + 30, 21, TYPE_WHITE, { weight: 400 });
  const by = y + 46;
  c.strokeStyle = TYPE_WHITE;
  c.lineWidth = 2;
  c.lineCap = 'butt';
  c.beginPath();
  c.moveTo(x + 18, by);
  c.lineTo(x + 18 + bar.px, by);
  c.moveTo(x + 18, by - 7);
  c.lineTo(x + 18, by + 1);
  c.moveTo(x + 18 + bar.px, by - 7);
  c.lineTo(x + 18 + bar.px, by + 1);
  c.moveTo(x + 18 + bar.px / 2, by - 4);
  c.lineTo(x + 18 + bar.px / 2, by + 1);
  c.stroke();
  signField(c, x + 26, y + 72, 6, TYPE_DIM);
  drawRuns(c, st.fovLabel, x + 42, y + 78, 15, TYPE_DIM, { weight: 400 });
  const ob = st.objective;
  signNosepiece(c, x + 198, y + 72, 9, (ob.turns * Math.PI) / 2, TYPE_DIM);
  const mw = drawRuns(c, String(ob.mag), x + 214, y + 78, 17, TYPE_WHITE);
  signTimes(c, x + 218 + mw, y + 78, 17, TYPE_WHITE);
  if (ob.flash) {
    // the new magnification, said once and large
    const k = ob.flash.age;
    c.save();
    c.globalAlpha = a * (1 - smoothstep(0.55, 1, k));
    scaleAbout(c, x + 214, y + 40, lerp(1.3, 1, smoothstep(0, 0.35, k)));
    c.font = fontOf(FONT_FAMILIES.figures, 500, 34);
    c.fillStyle = TYPE_WHITE;
    c.textAlign = 'left';
    c.fillText(String(ob.flash.mag), x + 214, y + 40);
    const fw = c.measureText(String(ob.flash.mag)).width;
    signTimes(c, x + 219 + fw, y + 40, 34, TYPE_WHITE);
    c.restore();
  }
  c.restore();
}

function drawCredit(c, st, frost) {
  const a = st.panelsA;
  if (a <= 0.01) return;
  const w = runsWidth(c, splitRuns(st.creditText), 15, 500) + 30;
  const x = FRAME[0] - 24 - w;
  frostedPanel(c, frost, x, 24, w, 36, a);
  c.save();
  c.globalAlpha = a;
  drawRuns(c, st.creditText, x + 15, 48, 15, TYPE_DIM);
  c.restore();
}

function drawSubtitle(c, st, frost) {
  const sub = st.subtitle;
  if (!sub) return;
  const px = 25;
  const w = runsWidth(c, splitRuns(sub.text), px, 500) + 56;
  const x = FRAME[0] / 2 - w / 2;
  frostedPanel(c, frost, x, 640, w, 50, sub.a);
  c.save();
  c.globalAlpha = sub.a;
  drawRuns(c, sub.text, FRAME[0] / 2, 674, px, TYPE_WHITE, { align: 'center' });
  c.restore();
}

function drawTitle(c, st, frost) {
  const ti = st.title;
  if (ti.a <= 0.01) return;
  const w = 228;
  const h = 104;
  const x = FRAME[0] / 2 - w / 2;
  frostedPanel(c, frost, x, 22, w, h, ti.a);
  c.save();
  c.globalAlpha = ti.a;
  c.font = fontOf(FONT_FAMILIES.brush, 400, 58);
  c.fillStyle = TYPE_WHITE;
  c.textAlign = 'center';
  c.textBaseline = 'alphabetic';
  c.fillText(ti.text, FRAME[0] / 2, 22 + 70);
  c.strokeStyle = TYPE_DIM;
  c.lineWidth = 1.2;
  c.beginPath();
  c.moveTo(x + 40, 22 + 88);
  c.lineTo(x + 40 + (w - 80) * ti.rule, 22 + 88);
  c.stroke();
  c.restore();
}

// ---------------------------------------------------------------------------------------------------------------
// The reusable look as pixels: bright-field white point, iodine warmth in the darks, an uneven lamp, the field iris.

/** Grade an RGBA buffer into a new one. look = { glass, stain, vignette, lamp: {x, y}, irisR }. */
export function gradeBytes(src, w, h, look) {
  const out = new Uint8ClampedArray(src.length);
  const [gr, gg, gb] = look.glass;
  const halfDiag = 0.5 * Math.hypot(w, h);
  const lx = look.lamp.x * w;
  const ly = look.lamp.y * h;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let r = (src[i] * gr) / 255;
      let g = (src[i + 1] * gg) / 255;
      let b = (src[i + 2] * gb) / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const warm = look.stain * 0.32 * (1 - lum / 255);
      r = lerp(r, lum * 1.16, warm);
      g = lerp(g, lum * 0.95, warm);
      b = lerp(b, lum * 0.66, warm);
      const lit = 1 - look.vignette * smoothstep(0.3, 1.2, Math.hypot(x - lx, y - ly) / halfDiag);
      r *= lit;
      g *= lit;
      b *= lit;
      const shut = smoothstep(look.irisR - 0.035, look.irisR + 0.02, Math.hypot(x - w / 2, y - h / 2) / halfDiag);
      out[i] = lerp(r, IRIS_DARK[0], shut);
      out[i + 1] = lerp(g, IRIS_DARK[1], shut);
      out[i + 2] = lerp(b, IRIS_DARK[2], shut);
      out[i + 3] = src[i + 3];
    }
  }
  return out;
}

function lookOf(st) {
  const p = st.params;
  return { glass: parseHexColor(p.glass), stain: p.stain, vignette: p.vignette, lamp: st.lamp, irisR: st.irisR };
}

function drawLampAndIris(c, st) {
  const p = st.params;
  const halfDiag = 0.5 * Math.hypot(FRAME[0], FRAME[1]);
  if (p.vignette > 0) {
    const lx = st.lamp.x * FRAME[0];
    const ly = st.lamp.y * FRAME[1];
    const g = c.createRadialGradient(lx, ly, halfDiag * 0.3, lx, ly, halfDiag * 1.2);
    g.addColorStop(0, 'rgba(48, 36, 22, 0)');
    g.addColorStop(1, `rgba(48, 36, 22, ${Math.round(p.vignette * 0.62 * 1000) / 1000})`);
    c.fillStyle = g;
    c.fillRect(0, 0, FRAME[0], FRAME[1]);
  }
  if (st.irisR < 1.05) {
    const R = st.irisR * halfDiag;
    const g = c.createRadialGradient(FRAME[0] / 2, FRAME[1] / 2, Math.max(0, R - 0.035 * halfDiag), FRAME[0] / 2, FRAME[1] / 2, R + 0.02 * halfDiag);
    g.addColorStop(0, 'rgba(11, 13, 15, 0)');
    g.addColorStop(1, 'rgba(11, 13, 15, 1)');
    c.fillStyle = g;
    c.fillRect(0, 0, FRAME[0], FRAME[1]);
  }
}

// ---------------------------------------------------------------------------------------------------------------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const pal = buildPalette(params);
  let applied = false;
  let lastState = null;
  let scratch = null;

  function ensureScratch(c, W, H) {
    const key = `${W}x${H}`;
    if (scratch && scratch.key === key) return scratch;
    const sx = W / FRAME[0];
    const sy = H / FRAME[1];
    const pw = Math.round(W + 2 * MARGIN * sx);
    const ph = Math.round(H + 2 * MARGIN * sy);
    const spec = makeCanvas(c, pw, ph);
    const far = makeCanvas(c, pw, ph);
    const mask = makeCanvas(c, W, H);
    const frostK = 0.25;
    const frost = makeCanvas(c, Math.round(FRAME[0] * frostK), Math.round(FRAME[1] * frostK));
    scratch = spec && far && mask && frost
      ? {
        key, sx, sy, pw, ph,
        spec, far, mask,
        frost: { cv: frost, k: frostK },
        tile: buildMediumTile(c, pal),
      }
      : { key, sx, sy, pw, ph, spec: null };
    return scratch;
  }

  function paintSpecimen(sc, st) {
    const c = sc.spec.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.filter = 'none';
    const bounds = worldBounds(st.cam);
    paintDish(c, st, pal, sc.sx, sc.sy, bounds);
    paintMedium(c, st, pal, sc.tile, sc.sx, sc.sy, bounds);
    if (st.cam.fov < 26) {
      setDesign(c, sc.sx, sc.sy);
      if (st.cam.fov < 12) {
        // cells outside the focal plane: same drawing, then defocused and laid under the sharp layer by absorption
        for (const [depth, blurPx, alpha] of [[2, 6.5, 0.55], [1, 2.6, 0.75]]) {
          const fc = sc.far.getContext('2d');
          fc.setTransform(1, 0, 0, 1, 0, 0);
          fc.clearRect(0, 0, sc.pw, sc.ph);
          setDesign(fc, sc.sx, sc.sy);
          drawCells(fc, SPECIMEN.cells, st.cam, pal, depth);
          c.setTransform(1, 0, 0, 1, 0, 0);
          c.globalAlpha = alpha;
          c.globalCompositeOperation = 'multiply';
          c.filter = `blur(${(blurPx * sc.sx).toFixed(2)}px)`;
          c.drawImage(sc.far, 0, 0);
          c.filter = 'none';
          c.globalCompositeOperation = 'source-over';
          c.globalAlpha = 1;
        }
        setDesign(c, sc.sx, sc.sy);
      } else {
        drawCells(c, SPECIMEN.cells, st.cam, pal, 2);
        drawCells(c, SPECIMEN.cells, st.cam, pal, 1);
      }
      drawCells(c, SPECIMEN.cells, st.cam, pal, 0);
    }
    paintTape(c, st, sc.sx, sc.sy);
  }

  function compositeSpecimen(c, sc, st, W, H) {
    const { blur, soft, sweepFront, tilt } = st.focus;
    const ox = -MARGIN * sc.sx;
    const oy = -MARGIN * sc.sy;
    const total = (blur + soft) * sc.sx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.filter = total > 0.2 ? `blur(${total.toFixed(2)}px)` : 'none';
    c.drawImage(sc.spec, ox, oy);
    c.filter = 'none';
    if (sweepFront === null || soft <= 0.05) return;
    // the part of the frame the focal plane has already crossed is sharp
    const m = sc.mask.getContext('2d');
    m.setTransform(1, 0, 0, 1, 0, 0);
    m.globalCompositeOperation = 'source-over';
    m.clearRect(0, 0, W, H);
    m.filter = blur * sc.sx > 0.2 ? `blur(${(blur * sc.sx).toFixed(2)}px)` : 'none';
    m.drawImage(sc.spec, ox, oy);
    m.filter = 'none';
    m.globalCompositeOperation = 'destination-in';
    const fx = sweepFront * W;
    const fy = H / 2;
    const band = 0.09 * W;
    const dx = Math.cos(tilt) * band;
    const dy = Math.sin(tilt) * band;
    const g = m.createLinearGradient(fx - dx, fy - dy, fx + dx, fy + dy);
    g.addColorStop(0, 'rgba(0, 0, 0, 1)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    m.fillStyle = g;
    m.fillRect(0, 0, W, H);
    m.globalCompositeOperation = 'source-over';
    c.drawImage(sc.mask, 0, 0);
  }

  function renderCanvas(c, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const sc = ensureScratch(c, W, H);
    c.save();
    if (sc.spec) {
      paintSpecimen(sc, st);
      compositeSpecimen(c, sc, st, W, H);
    }
    c.setTransform(sc.sx, 0, 0, sc.sy, 0, 0);
    c.filter = 'none';
    c.globalAlpha = 1;
    drawLampAndIris(c, st);
    drawCountMask(c, st, pal);
    const circle = drawCircleMark(c, st, pal);
    const ringMark = drawRingMark(c, st);
    let frost = null;
    if (sc.spec && c.canvas) {
      const fc = sc.frost.cv.getContext('2d');
      fc.setTransform(1, 0, 0, 1, 0, 0);
      fc.filter = 'blur(2px)';
      fc.drawImage(c.canvas, 0, 0, W, H, 0, 0, sc.frost.cv.width, sc.frost.cv.height);
      fc.filter = 'none';
      frost = sc.frost;
    }
    drawCountPanel(c, st, pal, frost, circle);
    drawRingPanel(c, st, pal, frost, ringMark);
    drawInstruments(c, st, frost);
    drawCredit(c, st, frost);
    drawSubtitle(c, st, frost);
    drawTitle(c, st, frost);
    c.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return gradeBytes(rgba, w, h, lookOf(lastState));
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
    },
  };
}
