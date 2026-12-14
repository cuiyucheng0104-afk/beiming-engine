// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 dark-keynote 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/dark-keynote/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/black-stage-reveal comp: draws the ten-second black-stage product reveal in Canvas 2D vectors (no bitmaps):
// near-black stage with a cool lift and hairline grid, raised dark UI surfaces with a 1 px rim and inner top light,
// one accent, a problem colour that dies at the turn, an angular light reveal around the beacon, typed spawns,
// curved type streams into a snap grid, a glyph-noise number, toast captions and a CRT-style switch-off.
// process(rgba) puts any frame on the same stage: cool neutral grade, one surviving hue, a timed light reveal.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, GROUP_ROWS, HEAD, HOME, LABELS, MODULE, NUMBER, PARAMS_SPEC, STATUS, T, TILE, WIN,
  COUNTS, echoes, evaluate,
} from './evaluate.mjs';

// Cool neutral ladder: stage, three raised surfaces, three text greys (all slightly blue, never warm).
const N = Object.freeze({
  base: [9, 10, 15],
  lift: [22, 25, 35],
  cool: [64, 84, 210],
  s0: [17, 20, 27],
  s1: [25, 29, 39],
  s2: [33, 38, 50],
  ink: [231, 234, 241],
  ink2: [137, 144, 160],
  ink3: [91, 98, 114],
  white: [255, 255, 255],
  black: [0, 0, 0],
});
// Category codes, desaturated: they appear on content and in motion, never on the chrome.
export const STREAM = Object.freeze([[176, 168, 214], [168, 178, 122], [212, 172, 126]]);
const CARD_R = Object.freeze([10, 10, 12]);
const TILE_R = 9;
const FONT = Object.freeze({ sc: 'NotoSansSC', num: 'Barlow', title: 'MaShanZheng' });
const UP = -Math.PI / 2;

export function rgba(c, a = 1) {
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${Math.round(clamp(a, 0, 1) * 1000) / 1000})`;
}

function palette(params, k) {
  return {
    ...N,
    accent: parseHexColor(params.accentColor, [79, 227, 193]),
    problem: parseHexColor(params.problemColor, [242, 90, 80]),
    unlit: params.unlit,
    glint: params.glint,
    gridAlpha: params.gridAlpha,
    k,
    hair: 1,
  };
}

function rrect(g, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function wedge(g, a0, a1, radius = 2400) {
  g.beginPath();
  g.moveTo(HOME.x, HOME.y);
  g.arc(HOME.x, HOME.y, radius, a0, a1);
  g.closePath();
}

function text(g, str, x, y, { fam = FONT.sc, wt = 400, px = 12, color, align = 'left', base = 'middle', track = 0 }) {
  g.font = `${wt} ${Math.round(px * 10) / 10}px "${fam}"`;
  g.textAlign = align;
  g.textBaseline = base;
  g.fillStyle = color;
  g.letterSpacing = `${track}px`;
  g.fillText(str, x, y);
  g.letterSpacing = '0px';
}

/** Digits on a fixed 0.6 em pitch, so the big number, the badge and the status counter hand off exactly. */
function digitsRow(g, digits, cx, cy, px, color, { smear = false, glow = null } = {}) {
  const adv = 0.6 * px;
  const x0 = cx - (adv * (digits.length - 1)) / 2;
  g.font = `500 ${Math.round(px * 10) / 10}px "${FONT.num}"`;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.letterSpacing = '0px';
  digits.forEach((d, i) => {
    const x = x0 + i * adv;
    const y = cy + 0.36 * px + (d.dy ?? 0) * px;
    if (smear && !d.locked) {
      g.fillStyle = rgba(color, 0.22);
      g.fillText(d.ch, x, y - 0.17 * px);
      g.fillText(d.ch, x, y + 0.17 * px);
    }
    if (glow) {
      g.shadowColor = glow.color;
      g.shadowBlur = glow.blur;
    }
    g.fillStyle = rgba(color, 1);
    g.fillText(d.ch, x, y);
    if (glow) g.shadowBlur = 0;
  });
}

function hline(g, x0, x1, y, style, lw) {
  g.beginPath();
  g.moveTo(x0, y);
  g.lineTo(x1, y);
  g.strokeStyle = style;
  g.lineWidth = lw;
  g.stroke();
}

/** Raised dark UI surface: soft stacked shadow, top-lit fill, 1 px rim, 1 px inner top light. */
function panel(g, x, y, w, h, r, P, { lvl = 1, shadow = 'card', tint = null, tintAmt = 0 } = {}) {
  if (shadow) {
    const layers = shadow === 'big' ? [[10, 4, 0.18], [22, 12, 0.12], [40, 26, 0.07]] : [[4, 1, 0.24], [10, 5, 0.12]];
    for (const [dy, grow, a] of layers) {
      rrect(g, x - grow, y + dy - grow * 0.6, w + 2 * grow, h + 1.4 * grow, r + grow);
      g.fillStyle = rgba(P.black, a);
      g.fill();
    }
  }
  const ladder = [P.s0, P.s1, P.s2];
  let top = mixRgb(ladder[Math.min(2, lvl)], P.white, 0.025);
  let bot = ladder[Math.max(0, lvl - 1)];
  if (tint) {
    top = mixRgb(top, tint, tintAmt);
    bot = mixRgb(bot, tint, tintAmt * 0.7);
  }
  const gr = g.createLinearGradient(0, y, 0, y + h);
  gr.addColorStop(0, rgba(top));
  gr.addColorStop(1, rgba(bot));
  rrect(g, x, y, w, h, r);
  g.fillStyle = gr;
  g.fill();
  g.lineWidth = P.hair;
  g.strokeStyle = rgba(P.white, 0.08);
  g.stroke();
  hline(g, x + r, x + w - r, y + 1.5 * P.hair, rgba(P.white, 0.07), P.hair);
}

// ---- Code-drawn content glyphs (no icon fonts, no bitmaps) ----
function fishGlyph(g, cx, cy, s, color) {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(cx - 0.08 * s, cy, 0.34 * s, 0.19 * s, 0, 0, TAU);
  g.fill();
  g.beginPath();
  g.moveTo(cx + 0.18 * s, cy);
  g.lineTo(cx + 0.46 * s, cy - 0.2 * s);
  g.lineTo(cx + 0.46 * s, cy + 0.2 * s);
  g.closePath();
  g.fill();
}

function reefGlyph(g, cx, cy, s, color) {
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(cx - 0.46 * s, cy + 0.3 * s);
  g.lineTo(cx - 0.2 * s, cy - 0.22 * s);
  g.lineTo(cx + 0.02 * s, cy + 0.06 * s);
  g.lineTo(cx + 0.2 * s, cy - 0.34 * s);
  g.lineTo(cx + 0.46 * s, cy + 0.3 * s);
  g.closePath();
  g.fill();
}

function boatGlyph(g, cx, cy, s, color) {
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(cx - 0.44 * s, cy + 0.08 * s);
  g.lineTo(cx + 0.44 * s, cy + 0.08 * s);
  g.lineTo(cx + 0.28 * s, cy + 0.3 * s);
  g.lineTo(cx - 0.28 * s, cy + 0.3 * s);
  g.closePath();
  g.fill();
  g.beginPath();
  g.moveTo(cx + 0.02 * s, cy - 0.38 * s);
  g.lineTo(cx + 0.32 * s, cy + 0.02 * s);
  g.lineTo(cx + 0.02 * s, cy + 0.02 * s);
  g.closePath();
  g.fill();
  g.fillRect(cx - 0.03 * s, cy - 0.38 * s, 0.05 * s, 0.46 * s);
}

const GLYPHS = [fishGlyph, reefGlyph, boatGlyph];

/** A snapped tile (content, not chrome): 40 px, radius 9, one per echo. */
function drawTile(g, e, cx, cy, size, P, { iconAlpha = 1, flash = 0 } = {}) {
  const x = cx - size / 2;
  const y = cy - size / 2;
  const col = STREAM[e.kind];
  if (e.kind === 1) {
    // a depth thumbnail: lit sky band over a dark seabed ridge, hue varied per tile
    const vary = [[205, 160, 128], [150, 176, 150], [134, 152, 196]][Math.floor(e.salt * 3) % 3];
    const top = mixRgb(mixRgb(col, vary, 0.45), N.white, 0.12);
    const gr = g.createLinearGradient(0, y, 0, y + size);
    gr.addColorStop(0, rgba(top));
    gr.addColorStop(1, rgba(mixRgb(col, N.base, 0.8)));
    rrect(g, x, y, size, size, TILE_R);
    g.fillStyle = gr;
    g.fill();
    g.save();
    rrect(g, x, y, size, size, TILE_R);
    g.clip();
    g.globalAlpha *= iconAlpha;
    reefGlyph(g, cx, cy + 0.12 * size, size * 1.15, rgba(N.base, 0.62));
    g.beginPath();
    g.arc(cx + (e.salt - 0.5) * 0.4 * size, cy - 0.22 * size, 0.06 * size, 0, TAU);
    g.fillStyle = rgba(N.white, 0.7);
    g.fill();
    g.restore();
    g.lineWidth = P.hair;
    g.strokeStyle = rgba(N.white, 0.08);
    rrect(g, x, y, size, size, TILE_R);
    g.stroke();
  } else {
    panel(g, x, y, size, size, TILE_R, P, { lvl: 1, shadow: null, tint: col, tintAmt: 0.13 });
    g.save();
    g.globalAlpha *= iconAlpha;
    if (e.kind === 0) {
      const n = 1 + Math.floor(e.salt * 3);
      for (let i = 0; i < n; i++) fishGlyph(g, cx + (i - (n - 1) / 2) * 0.12 * size, cy + (i - (n - 1) / 2) * 0.2 * size, size * (0.5 - 0.06 * n), rgba(col, 0.95));
    } else {
      boatGlyph(g, cx, cy - 0.04 * size, size * 0.62, rgba(col, 0.95));
      hline(g, cx - 0.3 * size, cx + 0.3 * size, cy + 0.27 * size, rgba(col, 0.45), P.hair * 1.2);
    }
    g.restore();
  }
  if (flash > 0.01) {
    rrect(g, x, y, size, size, TILE_R);
    g.fillStyle = rgba(N.white, 0.28 * flash);
    g.fill();
  }
}

/** One unidentified echo card, local origin at its top-left. */
function drawCard(g, e, P) {
  const { w, h } = e;
  const col = STREAM[e.kind];
  panel(g, 0, 0, w, h, CARD_R[e.kind], P, { lvl: 1 });
  if (e.kind === 0) {
    rrect(g, 8, 8, w - 16, 36, 6);
    g.fillStyle = rgba(N.black, 0.32);
    g.fill();
    g.lineWidth = P.hair;
    g.strokeStyle = rgba(col, 0.35);
    for (const r of [10, 20, 30]) {
      g.beginPath();
      g.arc(w / 2, 42, r, -0.84 * Math.PI, -0.16 * Math.PI);
      g.stroke();
    }
    const n = 4 + Math.floor(e.salt * 5);
    g.fillStyle = rgba(col, 0.9);
    for (let i = 0; i < n; i++) {
      const a = (-0.78 + 0.56 * (((i * 0.618 + e.salt) % 1))) * Math.PI;
      const rr = 9 + 21 * (((i * 0.382 + e.salt * 1.7) % 1));
      g.beginPath();
      g.arc(w / 2 + Math.cos(a) * rr, 42 + Math.sin(a) * rr, 1.7, 0, TAU);
      g.fill();
    }
    text(g, `${20 + Math.floor(e.salt * 60)} m`, 10, 57, { fam: FONT.num, px: 11, color: rgba(N.ink3) });
  } else if (e.kind === 1) {
    rrect(g, 8, 8, w - 16, 26, 5);
    g.fillStyle = rgba(N.black, 0.32);
    g.fill();
    g.beginPath();
    g.moveTo(8, 34);
    for (let i = 0; i <= 12; i++) {
      const v = 0.5 + 0.32 * Math.sin(i * 1.3 + e.salt * 9) + 0.18 * Math.sin(i * 3.1 + e.salt * 4);
      g.lineTo(8 + (i / 12) * (w - 16), 31 - 18 * v);
    }
    g.lineTo(w - 8, 34);
    g.closePath();
    g.fillStyle = rgba(col, 0.32);
    g.fill();
    g.strokeStyle = rgba(col, 0.8);
    g.lineWidth = P.hair;
    g.stroke();
    text(g, `${(8 + e.salt * 10).toFixed(1)} m`, 10, 45, { fam: FONT.num, px: 11, color: rgba(N.ink3) });
    text(g, `05:5${Math.floor(e.salt * 10)}`, w - 10, 45, { fam: FONT.num, px: 11, color: rgba(N.ink3), align: 'right' });
  } else {
    panel(g, 10, 11, 32, 32, 8, P, { lvl: 2, shadow: null, tint: col, tintAmt: 0.18 });
    boatGlyph(g, 26, 27, 20, rgba(col, 0.95));
    text(g, LABELS.problem, 52, 20, { wt: 500, px: 13, color: rgba(N.ink) });
    text(g, `05:5${Math.floor(e.salt * 10)} · ${10 + Math.floor(e.salt * 30)} km`, 52, 38, { fam: FONT.num, px: 11, color: rgba(N.ink2) });
  }
  // The problem mark: only on echoes nobody has identified yet.
  g.beginPath();
  g.arc(w - 6, 6, 8, 0, TAU);
  g.fillStyle = rgba(P.problem);
  g.fill();
  text(g, String(e.badge), w - 6, 6.5, { fam: FONT.num, wt: 500, px: 10, color: rgba(N.white), align: 'center' });
}

function kindIcon(g, kind, cx, cy, s, P) {
  rrect(g, cx - s / 2, cy - s / 2, s, s, s * 0.28);
  g.fillStyle = rgba(mixRgb(P.s2, STREAM[kind], 0.25));
  g.fill();
  GLYPHS[kind](g, cx, cy, s * 0.7, rgba(STREAM[kind]));
}

function checkMark(g, cx, cy, s, P) {
  if (s <= 0.01) return;
  g.beginPath();
  g.arc(cx, cy, 7 * s, 0, TAU);
  g.fillStyle = rgba(P.accent);
  g.fill();
  g.beginPath();
  g.moveTo(cx - 3.2 * s, cy + 0.2 * s);
  g.lineTo(cx - 0.8 * s, cy + 2.6 * s);
  g.lineTo(cx + 3.4 * s, cy - 2.4 * s);
  g.strokeStyle = rgba(P.base);
  g.lineWidth = 1.8 * s;
  g.lineCap = 'round';
  g.stroke();
  g.lineCap = 'butt';
}

/** The product window (title bar, sidebar, group headers, status bar) in world coordinates. */
function drawChrome(g, st, P) {
  const { x, y, w, h, r, bar, side, status } = WIN;
  panel(g, x, y, w, h, r, P, { lvl: 1, shadow: 'big' });
  g.save();
  rrect(g, x, y, w, h, r);
  g.clip();
  g.fillStyle = rgba(N.black, 0.16);
  g.fillRect(x, y + bar, side, h - bar - status);
  g.fillStyle = rgba(N.black, 0.1);
  g.fillRect(x, y + h - status, w, status);
  g.restore();
  hline(g, x, x + w, y + bar, rgba(N.white, 0.06), P.hair);
  hline(g, x, x + w, y + h - status, rgba(N.white, 0.06), P.hair);
  g.beginPath();
  g.moveTo(x + side, y + bar);
  g.lineTo(x + side, y + h - status);
  g.strokeStyle = rgba(N.white, 0.05);
  g.stroke();

  // title bar: product mark (squircle + beacon), brand, window title, the call to action
  rrect(g, x + 14, y + 10, 20, 20, 6);
  g.fillStyle = rgba(P.s2);
  g.fill();
  g.beginPath();
  g.arc(x + 24, y + 20, 3.4, 0, TAU);
  g.fillStyle = rgba(P.accent);
  g.fill();
  text(g, '北冥', x + 42, y + 21, { fam: FONT.title, px: 17, color: rgba(N.ink) });
  text(g, HEAD.text, x + w / 2, y + 20, { wt: 500, px: 13, color: rgba(N.ink2), align: 'center' });
  rrect(g, x + w - 76, y + 9, 62, 22, 11);
  g.fillStyle = rgba(P.accent);
  g.fill();
  text(g, '识别', x + w - 45, y + 20, { wt: 500, px: 12, color: rgba(P.base), align: 'center' });

  // sidebar
  text(g, '识别', x + 16, y + 62, { px: 11, color: rgba(N.ink3), track: 2 });
  for (let i = 0; i < 3; i++) {
    const cy = y + 88 + i * 34;
    if (i === 0) {
      rrect(g, x + 8, cy - 14, side - 16, 28, 7);
      g.fillStyle = rgba(P.s2);
      g.fill();
    }
    kindIcon(g, i, x + 28, cy, 16, P);
    text(g, String(COUNTS[i]), x + 46, cy + 0.5, { fam: FONT.num, wt: 500, px: 13, color: rgba(N.ink) });
    checkMark(g, x + side - 22, cy, st.checks[i], P);
  }
  text(g, '提醒', x + 16, y + 204, { px: 11, color: rgba(N.ink3), track: 2 });
  text(g, LABELS.problem, x + 16, y + 230, { px: 12, color: rgba(N.ink2) });
  text(g, '0', x + side - 16, y + 230.5, { fam: FONT.num, wt: 500, px: 12, color: rgba(N.ink3), align: 'right' });
  text(g, '已发送', x + 16, y + 258, { px: 12, color: rgba(N.ink2) });
  text(g, '12', x + side - 16, y + 258.5, { fam: FONT.num, wt: 500, px: 12, color: rgba(N.ink3), align: 'right' });
  text(g, '05:54', x + 16, y + h - status - 18, { fam: FONT.num, px: 11, color: rgba(N.ink3) });

  // content group headers
  for (let k = 0; k < 3; k++) {
    const hy = GROUP_ROWS[k][0] * MODULE - 24;
    const hx = TILE.col0 * MODULE + 4;
    kindIcon(g, k, hx + 7, hy, 14, P);
    const n = String(COUNTS[k]);
    text(g, n, hx + 20, hy + 0.5, { fam: FONT.num, wt: 500, px: 13, color: rgba(N.ink) });
    text(g, `· ${LABELS.solved}`, hx + 20 + n.length * 7.6 + 6, hy, { px: 11, color: rgba(N.ink3) });
  }

  // status bar: the beacon lands in the socket at the left
  g.beginPath();
  g.arc(STATUS.dotX, STATUS.y, 5, 0, TAU);
  g.strokeStyle = rgba(N.white, 0.12);
  g.lineWidth = P.hair;
  g.stroke();
  text(g, LABELS.solved, STATUS.labelX, STATUS.y, { px: 12, color: rgba(N.ink2) });
  digitsRow(g, [...NUMBER].map((ch) => ({ ch, locked: true, dy: 0 })), STATUS.countX, STATUS.y, STATUS.px, P.accent);
  text(g, '· 距吴淞口 36 km', STATUS.tailX, STATUS.y, { px: 12, color: rgba(N.ink2) });
  text(g, '06:00', x + w - 16, STATUS.y + 0.5, { fam: FONT.num, px: 12, color: rgba(N.ink3), align: 'right' });
}

/** Angular light reveal around the beacon: only what the light has passed turns on; the rest sits at `unlit`. */
function revealChrome(g, st, P) {
  if (st.chrome.swept) {
    drawChrome(g, st, P);
    return;
  }
  const th = st.chrome.theta;
  g.save();
  g.globalAlpha = P.unlit;
  drawChrome(g, st, P);
  g.restore();
  if (th <= 0) return;
  const soft = 0.45;
  const full = th - soft;
  if (full > 0) {
    g.save();
    wedge(g, UP, UP + full);
    g.clip();
    drawChrome(g, st, P);
    g.restore();
  }
  const n = 5;
  for (let i = 0; i < n; i++) {
    const s0 = Math.max(0, full + (soft * i) / n);
    const s1 = full + (soft * (i + 1)) / n;
    if (s1 <= s0) continue;
    g.save();
    wedge(g, UP + s0, UP + s1);
    g.clip();
    g.globalAlpha = P.unlit + (1 - P.unlit) * (1 - (i + 0.5) / n);
    drawChrome(g, st, P);
    g.restore();
  }
  // soft glint riding the front, on the product surface only (never a hard white sticker)
  for (const [a, b, k] of [[0.2, 0.12, 0.45], [0.12, 0.04, 1], [0.04, 0, 0.5]]) {
    g.save();
    rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
    g.clip();
    wedge(g, UP + th - a, UP + th - b);
    g.clip();
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = rgba(N.white, P.glint * k);
    g.fillRect(WIN.x, WIN.y, WIN.w, WIN.h);
    g.restore();
  }
}

function drawRings(g, st, P) {
  g.save();
  if (st.chrome.theta > 0) {
    wedge(g, UP + st.chrome.theta, UP + TAU);
    g.clip();
  }
  g.lineWidth = P.hair;
  g.strokeStyle = rgba(N.white, 0.05);
  for (let r = 96; r <= 480; r += 96) {
    g.beginPath();
    g.arc(HOME.x, HOME.y, r, 0, TAU);
    g.stroke();
  }
  hline(g, HOME.x - 520, HOME.x + 520, HOME.y, rgba(N.white, 0.035), P.hair);
  g.beginPath();
  g.moveTo(HOME.x, HOME.y - 520);
  g.lineTo(HOME.x, HOME.y + 520);
  g.stroke();
  for (let i = 1; i <= 5; i++) {
    text(g, `${i * 2} km`, HOME.x + 5, HOME.y - i * 96 - 7, { fam: FONT.num, px: 10, color: rgba(N.ink3, 0.8) });
  }
  g.restore();
}

function drawBeam(g, st, P) {
  const b = st.beam;
  if (!b) return;
  const ang = UP + b.theta;
  const L = 1500 * b.len;
  g.save();
  g.globalCompositeOperation = 'lighter';
  if (typeof g.createConicGradient === 'function') {
    const span = 1.0;
    const cg = g.createConicGradient(ang - span, HOME.x, HOME.y);
    // soft light behind the front: rises slowly, no hard edge on either side
    const f = span / TAU;
    cg.addColorStop(0, rgba(P.accent, 0));
    cg.addColorStop(0.6 * f, rgba(P.accent, 0.025));
    cg.addColorStop(0.97 * f, rgba(P.accent, 0.085));
    cg.addColorStop(f, rgba(P.accent, 0.02));
    cg.addColorStop(f + 0.004, rgba(P.accent, 0));
    cg.addColorStop(1, rgba(P.accent, 0));
    wedge(g, ang - span, ang, L);
    g.fillStyle = cg;
    g.fill();
  }
  g.beginPath();
  g.moveTo(HOME.x, HOME.y);
  g.lineTo(HOME.x + Math.cos(ang) * L, HOME.y + Math.sin(ang) * L);
  g.strokeStyle = rgba(N.white, 0.32);
  g.lineWidth = 1.6 * P.hair;
  g.stroke();
  g.restore();
}

function drawTrail(g, pts, color, P) {
  g.save();
  g.globalCompositeOperation = 'lighter';
  g.lineCap = 'round';
  for (let k = 0; k < pts.length - 1; k++) {
    g.beginPath();
    g.moveTo(pts[k][0], pts[k][1]);
    g.lineTo(pts[k + 1][0], pts[k + 1][1]);
    g.strokeStyle = rgba(color, 0.55 * (1 - k / pts.length));
    g.lineWidth = Math.max(P.hair, 3.6 - 0.32 * k);
    g.stroke();
  }
  g.restore();
}

function drawWorld(g, st, P) {
  const cam = st.camera;
  const E = echoes();
  g.save();
  g.translate(640, 360);
  g.rotate(cam.rot);
  g.scale(cam.z, cam.z);
  g.translate(-cam.x, -cam.y);
  P.hair = 1 / cam.z;

  // hairline grid in world space: it only moves when the camera moves
  const half = Math.hypot(640, 360) / cam.z + MODULE;
  const i0 = Math.floor((cam.x - half) / MODULE);
  const i1 = Math.ceil((cam.x + half) / MODULE);
  const j0 = Math.floor((cam.y - half) / MODULE);
  const j1 = Math.ceil((cam.y + half) / MODULE);
  for (const major of [false, true]) {
    g.beginPath();
    for (let i = i0; i <= i1; i++) {
      if ((i % 4 === 0) !== major) continue;
      g.moveTo(i * MODULE, j0 * MODULE);
      g.lineTo(i * MODULE, j1 * MODULE);
    }
    for (let j = j0; j <= j1; j++) {
      if ((j % 4 === 0) !== major) continue;
      g.moveTo(i0 * MODULE, j * MODULE);
      g.lineTo(i1 * MODULE, j * MODULE);
    }
    g.strokeStyle = rgba(N.white, P.gridAlpha * (major ? 2 : 1));
    g.lineWidth = P.hair;
    g.stroke();
  }

  if (st.rings) drawRings(g, st, P);

  const crt = st.crt;
  if (!crt.gone) {
    g.save();
    if (crt.sy < 1 || crt.sx < 1) {
      g.translate(WIN.x + WIN.w / 2, WIN.y + WIN.h / 2);
      g.scale(Math.max(crt.sx, 1e-4), Math.max(crt.sy, 1e-4));
      g.translate(-(WIN.x + WIN.w / 2), -(WIN.y + WIN.h / 2));
    }
    revealChrome(g, st, P);
    for (const s of st.echoes) {
      if (s.slotGlow > 0.01 && s.phase !== 'tile') {
        const e = E[s.id];
        rrect(g, e.slot.col * MODULE + TILE.inset, e.slot.row * MODULE + TILE.inset, TILE.size, TILE.size, TILE_R);
        g.strokeStyle = rgba(P.accent, s.slotGlow);
        g.lineWidth = 1.5 * P.hair;
        g.stroke();
      }
    }
    for (const s of st.echoes) {
      if (s.phase === 'tile') drawTile(g, E[s.id], s.x, s.y, TILE.size, P, { flash: s.flash });
    }
    if (crt.glow > 0) {
      rrect(g, WIN.x, WIN.y, WIN.w, WIN.h, WIN.r);
      g.fillStyle = rgba([226, 238, 255], crt.glow);
      g.fill();
    }
    g.restore();
  }

  for (const s of st.echoes) {
    if (s.phase !== 'card') continue;
    const e = E[s.id];
    g.save();
    g.globalAlpha = s.a;
    g.translate(s.x, s.y);
    g.scale(s.s, s.s);
    g.translate(-e.w / 2, -e.h / 2);
    drawCard(g, e, P);
    g.restore();
  }
  for (const s of st.echoes) if (s.trail) drawTrail(g, s.trail, STREAM[E[s.id].kind], P);
  for (const s of st.echoes) {
    if (s.phase !== 'flight') continue;
    const e = E[s.id];
    // morph: the card surface becomes the uniform tile in the first third of the flight
    const r = lerp(CARD_R[e.kind], TILE_R, s.m);
    panel(g, s.x - s.w / 2, s.y - s.h / 2, s.w, s.h, r, P, { lvl: 1, shadow: 'card', tint: STREAM[e.kind], tintAmt: 0.13 * s.m });
    if (s.m > 0.05) drawTile(g, e, s.x, s.y, Math.min(s.w, s.h), P, { iconAlpha: s.m });
  }

  const b = st.beacon.badge;
  if (b) {
    g.save();
    g.translate(b.x, b.y);
    g.scale(b.s, b.s);
    rrect(g, -29, -11, 58, 22, 11);
    g.fillStyle = rgba(P.problem);
    g.fill();
    digitsRow(g, [...NUMBER].map((ch) => ({ ch, locked: true, dy: 0 })), 0, 0, 14, N.white);
    g.restore();
  }
  drawBeam(g, st, P);
  g.restore();
  P.hair = 1;
}

function drawStage(g, P) {
  g.fillStyle = rgba(P.base);
  g.fillRect(0, 0, 1280, 720);
  let gr = g.createRadialGradient(640, 110, 0, 640, 110, 820);
  gr.addColorStop(0, rgba(P.lift, 1));
  gr.addColorStop(1, rgba(P.lift, 0));
  g.fillStyle = gr;
  g.fillRect(0, 0, 1280, 720);
  gr = g.createRadialGradient(1030, 140, 0, 1030, 140, 600);
  gr.addColorStop(0, rgba(P.cool, 0.08));
  gr.addColorStop(1, rgba(P.cool, 0));
  g.fillStyle = gr;
  g.fillRect(0, 0, 1280, 720);
}

function drawVignette(g) {
  const gr = g.createRadialGradient(640, 360, 320, 640, 360, 860);
  gr.addColorStop(0, rgba(N.black, 0));
  gr.addColorStop(1, rgba(N.black, 0.52));
  g.fillStyle = gr;
  g.fillRect(0, 0, 1280, 720);
}

function drawBeacon(g, b, P) {
  if (b.hidden) return;
  if (b.ping !== null) {
    g.beginPath();
    g.arc(b.x, b.y, b.r * (1 + 5 * b.ping), 0, TAU);
    g.strokeStyle = rgba(P.accent, 0.32 * (1 - b.ping) ** 2);
    g.lineWidth = 1.5;
    g.stroke();
  }
  const gr = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r * 4.2);
  gr.addColorStop(0, rgba(P.accent, 0.38 * b.level));
  gr.addColorStop(1, rgba(P.accent, 0));
  g.fillStyle = gr;
  g.fillRect(b.x - b.r * 4.2, b.y - b.r * 4.2, b.r * 8.4, b.r * 8.4);
  g.beginPath();
  g.ellipse(b.x, b.y, b.r * b.sx, b.r * b.sy, 0, 0, TAU);
  g.fillStyle = rgba(mixRgb(P.accent, N.base, 1 - (0.3 + 0.7 * b.level)));
  g.fill();
  g.beginPath();
  g.arc(b.x - 0.25 * b.r * b.sx, b.y - 0.25 * b.r * b.sy, 0.3 * b.r, 0, TAU);
  g.fillStyle = rgba(N.white, 0.45 * b.level);
  g.fill();
}

function drawToast(g, toast, P) {
  g.font = `500 20px "${FONT.sc}"`;
  g.letterSpacing = '0px';
  const tw = g.measureText(toast.text).width;
  const h = 44;
  const w = tw + 58;
  const x = 640 - w / 2;
  const y = 650 - h / 2 + toast.rise;
  g.save();
  g.globalAlpha = toast.alpha;
  rrect(g, x - 2, y + 6, w + 4, h + 4, h / 2 + 2);
  g.fillStyle = rgba(N.black, 0.3);
  g.fill();
  rrect(g, x, y, w, h, h / 2);
  g.fillStyle = rgba([12, 14, 19], 0.74);
  g.fill();
  g.strokeStyle = rgba(N.white, 0.09);
  g.lineWidth = 1;
  g.stroke();
  g.beginPath();
  g.arc(x + 22, y + h / 2, 4, 0, TAU);
  g.fillStyle = rgba(P.accent);
  g.fill();
  text(g, toast.text, x + 36, y + h / 2 + 1, { wt: 500, px: 20, color: rgba(N.ink) });
  g.restore();
}

/** The number as a card: full frame, or collapsing into the badge / status counter it stands for. */
function drawNumberCard(g, c, P) {
  const { rect } = c;
  const scale = c.px / 250;
  g.save();
  rrect(g, rect.x, rect.y, rect.w, rect.h, rect.r);
  g.clip();
  drawStage(g, P);
  // the number screen keeps the stage grid, scaled with the card
  g.beginPath();
  const m = MODULE * scale;
  if (m > 3) {
    for (let x = c.cx % m; x < 1280; x += m) {
      g.moveTo(x, 0);
      g.lineTo(x, 720);
    }
    for (let y = c.cy % m; y < 720; y += m) {
      g.moveTo(0, y);
      g.lineTo(1280, y);
    }
    g.strokeStyle = rgba(N.white, P.gridAlpha);
    g.lineWidth = 1;
    g.stroke();
  }
  if (c.collapse === 0) drawVignette(g);
  if (c.tint > 0) {
    g.fillStyle = rgba(c.mode === 'open' ? P.problem : P.s0, c.tint);
    g.fillRect(0, 0, 1280, 720);
  }
  if (c.mode === 'open') {
    digitsRow(g, c.digits, c.cx, c.cy, c.px, N.ink, { smear: true });
  } else {
    const glow = { color: rgba(P.accent, 0.55), blur: 30 * scale * P.k };
    if (c.front === null) {
      digitsRow(g, c.digits, c.cx, c.cy, c.px, c.lit >= 1 ? P.accent : N.ink, c.lit >= 1 ? { glow } : {});
    } else {
      // linear light sweep across the digits: behind the soft front they turn the accent
      const x0 = c.cx - 1.4 * c.px;
      const span = 2.8 * c.px;
      const fx = x0 - 0.3 * c.px + c.front * (span + 0.6 * c.px);
      digitsRow(g, c.digits, c.cx, c.cy, c.px, N.ink);
      const soft = 0.3 * c.px;
      for (let i = 0; i < 4; i++) {
        g.save();
        g.beginPath();
        g.rect(0, 0, fx - soft + (soft * i) / 4, 720);
        g.clip();
        g.globalAlpha = i === 0 ? 1 : 0.35;
        digitsRow(g, c.digits, c.cx, c.cy, c.px, P.accent, i === 0 ? { glow } : {});
        g.restore();
      }
      // glint on the glyphs only, just behind the front (soft, at most `glint`)
      for (const [a, b, k] of [[0.9, 0.55, 0.5], [0.55, 0.15, 1], [0.15, -0.1, 0.5]]) {
        g.save();
        g.beginPath();
        g.rect(fx - a * soft, 0, (a - b) * soft, 720);
        g.clip();
        g.globalCompositeOperation = 'lighter';
        g.globalAlpha = P.glint * k;
        digitsRow(g, c.digits, c.cx, c.cy, c.px, N.white);
        g.restore();
      }
    }
  }
  const lab = c.label;
  if (lab.shown > 0) {
    const px = 0.104 * c.px;
    const str = [...lab.text].slice(0, lab.shown).join('');
    const color = lab.role === 'problem' ? rgba(P.problem) : rgba(N.ink2);
    text(g, str, c.cx, c.cy - 0.62 * c.px, { px, color, align: 'center', track: 0.3 * px });
  }
  g.restore();
  if (c.collapse > 0) {
    rrect(g, rect.x, rect.y, rect.w, rect.h, rect.r);
    g.strokeStyle = rgba(N.white, 0.1 * (1 - c.tint));
    g.lineWidth = 1;
    g.stroke();
  }
}

function drawTitleCard(g, end, P) {
  const chars = [...HEAD.text];
  for (let i = 0; i < end.typed; i++) {
    text(g, chars[i], HEAD.x0 + i * HEAD.adv, HEAD.y + 4, { wt: 500, px: 88, color: rgba(N.ink) });
  }
  if (end.overline > 0) {
    const y = 226 + 8 * (1 - end.overline);
    g.font = `400 24px "${FONT.title}"`;
    g.letterSpacing = '0px';
    const w1 = g.measureText('北冥').width;
    g.font = `400 16px "${FONT.sc}"`;
    g.letterSpacing = '6px';
    const w2 = g.measureText('· 概念样片').width;
    g.letterSpacing = '0px';
    const x = 640 - (w1 + 14 + w2) / 2;
    g.save();
    g.globalAlpha = end.overline;
    text(g, '北冥', x, y + 1, { fam: FONT.title, px: 24, color: rgba(N.ink2) });
    text(g, '· 概念样片', x + w1 + 14, y, { px: 16, color: rgba(N.ink3), track: 6 });
    g.restore();
  }
}

/** Render one full frame of the film into a Canvas 2D context of any 16:9 size. */
export function renderFrame(g, W, H, st) {
  const P = palette(st.params, Math.min(W / 1280, H / 720));
  g.save();
  g.scale(P.k, P.k);
  drawStage(g, P);
  if (st.showWorld) drawWorld(g, st, P);
  drawVignette(g);
  if (st.crt.dot) {
    const gr = g.createRadialGradient(st.crt.dot.x, st.crt.dot.y, 0, st.crt.dot.x, st.crt.dot.y, 18);
    gr.addColorStop(0, rgba([226, 238, 255], 0.9));
    gr.addColorStop(1, rgba([226, 238, 255], 0));
    g.fillStyle = gr;
    g.fillRect(st.crt.dot.x - 18, st.crt.dot.y - 18, 36, 36);
  }
  drawBeacon(g, st.beacon, P);
  if (st.toast) drawToast(g, st.toast, P);
  if (st.numberCard) drawNumberCard(g, st.numberCard, P);
  if (st.end) drawTitleCard(g, st.end, P);
  g.restore();
}

/** Hue in turns [0, 1) of an RGB triple. */
function hueOf(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d < 1e-6) return 0;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h /= 6;
  return h < 0 ? h + 1 : h;
}

/**
 * Any frame onto the black stage: cool neutral grade, only the accent's hue family keeps its colour,
 * the picture stays at `unlit` until the press, then a soft light band with a glint reveals it left to right.
 */
export function blackStage(rgba8, w, h, params, t) {
  const out = new Uint8ClampedArray(rgba8.length);
  const acc = parseHexColor(params.accentColor, [79, 227, 193]);
  const accHue = hueOf(acc[0], acc[1], acc[2]);
  const soft = 0.18;
  const front = t < T.press ? -soft : t >= T.press + params.sweepSec ? 2 : lerp(-soft, 1 + soft, (t - T.press) / params.sweepSec);
  const sweeping = front > -soft && front < 1 + soft;
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h - 0.5;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const nx = (x + 0.5) / w;
      const r = rgba8[i];
      const g = rgba8[i + 1];
      const b = rgba8[i + 2];
      const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
      let dh = Math.abs(hueOf(r, g, b) - accHue);
      dh = Math.min(dh, 1 - dh);
      const keep = chroma * Math.exp(-((dh / 0.08) ** 2));
      let R = lerp(L * 0.93, r, keep);
      let G = lerp(L * 0.96, g, keep);
      let B = lerp(L * 1.05, b, keep);
      const lit = front >= 2 ? 1 : 1 - smoothstep(front - soft, front, nx);
      const level = params.unlit + (1 - params.unlit) * lit;
      const glint = sweeping ? params.glint * 255 * Math.exp(-(((nx - front + 0.03) / 0.05) ** 2)) : 0;
      const dx = nx - 0.5;
      const v = 1 - 0.52 * smoothstep(0.25, 0.75, Math.hypot(dx, ny * 0.9));
      R = Math.max(N.base[0], R * level + glint) * v;
      G = Math.max(N.base[1], G * level + glint) * v;
      B = Math.max(N.base[2], B * level + glint) * v;
      out[i] = R;
      out[i + 1] = G;
      out[i + 2] = B;
      out[i + 3] = 255;
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;
  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState;
        renderFrame(ctx2d, W, H, st);
      },
      process(rgba8, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba8, size, CARD_ID);
        return blackStage(rgba8, w, h, params, state.t);
      },
    },
    dispose() {
      state = null;
    },
  };
}

