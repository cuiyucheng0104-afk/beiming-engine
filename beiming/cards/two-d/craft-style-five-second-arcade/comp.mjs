// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 microgame 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/microgame/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/five-second-arcade comp side. renderCanvas draws the 10 s harbour game show in a 1920x1080 design
// space: a flat-toon home stage (one near-black outline, one hard shadow, a rotating burst) around a brass
// game screen, and three games each rendered as its own medium into an offscreen buffer:
//   wax   - transparent canvas where alpha = crayon pressure, deposited against a fixed paper tooth;
//   ink   - R = wet ink (blurred, rim-pooled), G = dry brush (broken by fibre), one vermilion dot on top;
//   pixel - indexed low-res buffer, auto 1 px ink outline, ordered dither, nearest-neighbour upscale.
// process(rgba) re-draws any frame in the medium of the current shot (wax, ink, pixel or home toon).
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { BAYER_4X4, mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { clamp, lerp, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { CARD_ID, PARAMS_SPEC, evaluate } from './evaluate.mjs';

export const DESIGN_W = 1920;
export const DESIGN_H = 1080;
/** Game screen on the home stage, 2/5 of the frame: [x, y, w, h] in design space. */
export const SCREEN_RECT = Object.freeze([576, 290, 768, 432]);
const SCREEN_CX = SCREEN_RECT[0] + SCREEN_RECT[2] / 2;
const SCREEN_CY = SCREEN_RECT[1] + SCREEN_RECT[3] / 2;

export const HOME = Object.freeze({
  ink: '#10142A',
  coral: '#FF6F59',
  citron: '#FFD23F',
  aqua: '#2EC4B6',
  cream: '#FFF6E6',
  navy: '#1B2B5E',
  brass: '#F2B233',
  slate: '#8C93A8',
  win: '#3DDC84',
  lose: '#FF3B3B',
});
const WAX = Object.freeze({
  outline: '#2B2D6E', sun: '#F28C28', ray: '#FFC83D', sea: '#3A7BD5', deep: '#1F4E9C', boat: '#A0522D',
  shirt: '#3E6FD8', skin: '#F4B183', hat: '#E2AC32', cloud: '#7FB2E5', paper: [244, 238, 226],
});
const RICE = Object.freeze({ paper: [238, 229, 208], ink: [22, 20, 24] });

const toHex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
const shadeOf = (hex, t = 0.32) => toHex(mixRgb(parseHexColor(hex), parseHexColor(HOME.ink), t));
const font = (weight, px, family) => `${weight} ${Math.round(px)}px "${family}"`;

// ---------- canvases and fixed paper fields ----------

function makeCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument ?? globalThis.document;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

/** Screen-fixed paper fields (never boil): tooth for wax, fibre for rice paper. */
function paperField(cache, kind, w, h) {
  const key = `${kind}:${w}x${h}`;
  if (cache.has(key)) return cache.get(key);
  const out = new Float32Array(w * h);
  const s = 1280 / w;
  for (let y = 0, q = 0; y < h; y++) {
    for (let x = 0; x < w; x++, q++) {
      const X = x * s;
      const Y = y * s;
      out[q] = kind === 'tooth'
        ? 0.5 * valueNoise2d(X * 0.23, Y * 0.23, 11) + 0.3 * valueNoise2d(X * 0.71, Y * 0.6, 23) + 0.2 * hash2d(x, y, 5)
        : 0.55 * valueNoise2d(X * 0.018, Y * 0.42, 31) + 0.45 * valueNoise2d(X * 0.16, Y * 0.7, 37);
    }
  }
  cache.set(key, out);
  return out;
}

/** Wax deposit: crayon only sticks where the paper tooth rises above 1 - gain * pressure. */
export function waxCoverage(pressure, tooth, gain) {
  const thr = 1 - gain * clamp(pressure, 0, 1);
  return clamp((tooth - thr) / 0.08 + 0.5, 0, 1);
}

/** Separable box blur (running sums), in place on a copy. */
function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let x = -r; x <= r; x++) acc += src[row + clamp(x, 0, w - 1)];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / n;
      acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let y = -r; y <= r; y++) acc += tmp[clamp(y, 0, h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n;
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
    }
  }
  return out;
}

// ---------- shared path helpers ----------

function roundRect(g, x, y, w, h, r) {
  const q = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + q, y);
  g.arcTo(x + w, y, x + w, y + h, q);
  g.arcTo(x + w, y + h, x, y + h, q);
  g.arcTo(x, y + h, x, y, q);
  g.arcTo(x, y, x + w, y, q);
  g.closePath();
}

function poly(g, pts) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
}

function disc(g, x, y, r) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
}

/** Home toon fill: shade colour first, then the base colour clipped and nudged up-left, then the outline. */
function toon(k, trace, fill, shade = shadeOf(fill)) {
  const { g } = k;
  trace();
  g.fillStyle = shade;
  g.fill();
  g.save();
  trace();
  g.clip();
  g.translate(-k.sh, -k.sh);
  trace();
  g.fillStyle = fill;
  g.fill();
  g.restore();
  trace();
  g.lineWidth = k.ol;
  g.strokeStyle = k.ink;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.stroke();
}

function inkLine(k, pts, w, color) {
  const { g } = k;
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = k.ink;
  g.lineWidth = w + k.ol * 2;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = w;
  g.stroke();
}

// Banner letters drawn as code strokes (the font subsets have no such Latin letters). 1-em box,
// y 0 = cap height, y 1 = baseline; ops: M/L x y, C x1 y1 x2 y2 x y.
export const STROKE_LETTERS = Object.freeze({
  S: { w: 0.58, d: [['M', 0.56, 0.16], ['C', 0.46, -0.04, 0.02, -0.02, 0.04, 0.26], ['C', 0.06, 0.5, 0.58, 0.46, 0.58, 0.73], ['C', 0.58, 1.04, 0.1, 1.04, 0, 0.84]] },
  P: { w: 0.52, d: [['M', 0, 1], ['L', 0, 0], ['L', 0.28, 0], ['C', 0.68, 0, 0.68, 0.54, 0.28, 0.54], ['L', 0, 0.54]] },
  E: { w: 0.5, d: [['M', 0.5, 0], ['L', 0, 0], ['L', 0, 1], ['L', 0.5, 1], ['M', 0, 0.5], ['L', 0.4, 0.5]] },
  D: { w: 0.6, d: [['M', 0, 0], ['L', 0, 1], ['L', 0.22, 1], ['C', 0.78, 1, 0.78, 0, 0.22, 0], ['L', 0, 0]] },
  U: { w: 0.56, d: [['M', 0, 0], ['L', 0, 0.62], ['C', 0, 1.06, 0.56, 1.06, 0.56, 0.62], ['L', 0.56, 0]] },
  '!': { w: 0, d: [['M', 0, 0], ['L', 0, 0.6], ['M', 0, 0.97], ['L', 0, 0.975]] },
  ' ': { w: 0.1, d: [] },
});
export const BANNER_WORD = 'SPEED UP!';

function strokeLetters(g, word, cx, base, em, gap = 0.3) {
  const glyphs = [...word].map((ch) => {
    const gl = STROKE_LETTERS[ch];
    if (!gl) throw new RangeError(`${CARD_ID}: no stroke letter for "${ch}"`);
    return gl;
  });
  const total = glyphs.reduce((s, gl) => s + gl.w, 0) + gap * (glyphs.length - 1);
  g.beginPath();
  let x0 = cx / em - total / 2;
  for (const gl of glyphs) {
    for (const [op, ...a] of gl.d) {
      const P = (i) => [(x0 + a[i]) * em, base + (a[i + 1] - 1) * em];
      if (op === 'M') g.moveTo(...P(0));
      else if (op === 'L') g.lineTo(...P(0));
      else g.bezierCurveTo(...P(0), ...P(2), ...P(4));
    }
    x0 += gl.w + gap;
  }
}

// ---------- home stage ----------

function drawBackdrop(k, st) {
  const { g } = k;
  g.fillStyle = k.ground;
  g.fillRect(0, 0, DESIGN_W, DESIGN_H);
  g.fillStyle = k.burst;
  const n = 20;
  for (let i = 0; i < n; i += 2) {
    const a = st.burst + (i * TAU) / n;
    g.beginPath();
    g.moveTo(SCREEN_CX, 470);
    g.arc(SCREEN_CX, 470, 1700, a, a + TAU / n);
    g.closePath();
    g.fill();
  }
  g.fillStyle = k.floor;
  g.fillRect(0, 850, DESIGN_W, 230);
  g.strokeStyle = k.burst;
  g.lineWidth = 3;
  for (const y of [880, 918, 968, 1032]) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(DESIGN_W, y);
    g.stroke();
  }
  for (let i = -8; i <= 8; i++) {
    g.beginPath();
    g.moveTo(SCREEN_CX + i * 70, 850);
    g.lineTo(SCREEN_CX + i * 260, DESIGN_H);
    g.stroke();
  }
}

function drawScreenSet(k, st, tvCanvas) {
  const { g } = k;
  const [sx, sy, sw, sh] = SCREEN_RECT;
  toon(k, () => { g.beginPath(); g.ellipse(SCREEN_CX, 905, 820, 76, 0, 0, TAU); }, HOME.coral);
  toon(k, () => poly(g, [[880, 760], [1040, 760], [1100, 905], [820, 905]]), HOME.navy);
  toon(k, () => roundRect(g, sx - 44, sy - 44, sw + 88, sh + 110, 46), HOME.brass);
  g.fillStyle = k.ink;
  roundRect(g, sx - 16, sy - 16, sw + 32, sh + 32, 24);
  g.fill();
  if (tvCanvas) g.drawImage(tvCanvas, sx, sy, sw, sh);
  else {
    g.fillStyle = HOME.cream;
    g.fillRect(sx, sy, sw, sh);
  }
  g.fillStyle = 'rgba(255, 255, 255, 0.10)';
  poly(g, [[sx, sy], [sx + 200, sy], [sx, sy + 150]]);
  g.fill();
  for (let i = 0; i < 8; i++) {
    const x = sx - 22 + (i * (sw + 44)) / 7;
    for (const y of [sy - 26, sy + sh + 46]) toon(k, () => disc(g, x, y, 9), HOME.citron, HOME.brass);
  }
  for (let i = 0; i < 9; i++) inkLine(k, [[sx + 30 + i * 16, sy + sh + 30], [sx + 30 + i * 16, sy + sh + 56]], 3, HOME.navy);
  toon(k, () => disc(g, sx + sw - 70, sy + sh + 44, 17), HOME.coral);
  toon(k, () => disc(g, sx + sw - 24, sy + sh + 44, 17), HOME.aqua);
}

function drawStamp(k, result, popK) {
  if (popK <= 0) return;
  const { g } = k;
  const cx = SCREEN_RECT[0] + SCREEN_RECT[2] - 120;
  const cy = SCREEN_RECT[1] + SCREEN_RECT[3] - 110;
  g.save();
  g.translate(cx, cy);
  g.rotate(-0.2);
  g.scale(popK, popK);
  toon(k, () => disc(g, 0, 0, 96), result === 'win' ? HOME.win : HOME.lose);
  const mark = result === 'win' ? [[-46, 2], [-12, 38], [50, -36]] : [[-38, -38], [38, 38], null, [38, -38], [-38, 38]];
  for (const w of [44, 26]) {
    g.beginPath();
    let pen = false;
    for (const p of mark) {
      if (!p) { pen = false; continue; }
      if (pen) g.lineTo(...p);
      else g.moveTo(...p);
      pen = true;
    }
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.lineWidth = w;
    g.strokeStyle = w > 30 ? k.ink : HOME.cream;
    g.stroke();
  }
  g.restore();
}

function hatPath(g, x, y, s) {
  poly(g, [[x - 62 * s, y], [x + 62 * s, y], [x, y - 46 * s]]);
}

function drawLives(k, st) {
  const { g } = k;
  toon(k, () => roundRect(g, 70, 64, 430, 140, 28), HOME.navy);
  for (let i = 0; i < st.lives.total; i++) {
    const lost = i >= st.lives.total - st.lives.lost;
    const age = st.lives.crackAge;
    const shake = lost && age < 8 ? Math.sin(age * 2.6) * 10 * (1 - age / 8) : 0;
    const x = 160 + i * 125 + shake;
    const y = 162;
    g.save();
    g.translate(x, y);
    if (lost) g.rotate(0.22);
    toon(k, () => hatPath(g, 0, 0, 1), lost ? HOME.slate : HOME.citron);
    if (lost) inkLine(k, [[-14, -40], [6, -26], [-8, -14], [12, 0]], 4, HOME.cream);
    else {
      inkLine(k, [[30, -6], [30, 22]], 2, HOME.cream);
      toon(k, () => disc(g, 30, 30, 11), k.floatColor);
    }
    g.restore();
  }
}

function drawBadge(k, st) {
  const { g } = k;
  toon(k, () => roundRect(g, 1600, 64, 250, 140, 28), HOME.citron);
  toon(k, () => poly(g, [[1636, 96], [1636, 176], [1690, 136]]), HOME.coral);
  g.save();
  g.translate(1775, 136);
  g.scale(1, Math.max(0.05, st.badge.flip));
  g.font = font(500, 104, 'Barlow');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = k.ink;
  g.fillText(String(st.badge.n).padStart(2, '0'), 0, 4);
  g.restore();
}

function drawMarquee(k, st) {
  const { g } = k;
  const [x, y, w, h] = [650, 50, 620, 150];
  toon(k, () => roundRect(g, x, y, w, h, 34), HOME.navy);
  g.lineWidth = 12;
  g.strokeStyle = HOME.coral;
  roundRect(g, x + 14, y + 14, w - 28, h - 28, 24);
  g.stroke();
  const bulbs = [];
  for (let i = 0; i < 12; i++) bulbs.push([x + 30 + (i * (w - 60)) / 11, y + 14], [x + 30 + (i * (w - 60)) / 11, y + h - 14]);
  bulbs.forEach(([bx, by], i) => {
    const on = (i + st.chase) % 3 !== 0;
    g.fillStyle = on ? HOME.citron : shadeOf(HOME.brass, 0.5);
    disc(g, bx, by, on ? 9 : 7);
    g.fill();
  });
  g.font = font(400, 112, 'MaShanZheng');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.fillStyle = HOME.coral;
  g.fillText('北冥', x + w / 2 + 6, y + h / 2 + 10);
  g.lineWidth = 12;
  g.strokeStyle = k.ink;
  g.strokeText('北冥', x + w / 2, y + h / 2 + 4);
  g.fillStyle = HOME.citron;
  g.fillText('北冥', x + w / 2, y + h / 2 + 4);
}

function drawWheel(k, st) {
  const { g } = k;
  toon(k, () => poly(g, [[276, 800], [324, 800], [344, 960], [256, 960]]), HOME.navy);
  g.save();
  g.translate(300, 720);
  g.rotate(st.wheel);
  for (let i = 0; i < 8; i++) {
    const a = (i * TAU) / 8;
    inkLine(k, [[0, 0], [Math.cos(a) * 160, Math.sin(a) * 160]], 14, HOME.brass);
    toon(k, () => disc(g, Math.cos(a) * 168, Math.sin(a) * 168, 15), HOME.coral);
  }
  g.lineWidth = 40;
  g.strokeStyle = k.ink;
  disc(g, 0, 0, 118);
  g.stroke();
  g.lineWidth = 24;
  g.strokeStyle = HOME.brass;
  g.stroke();
  toon(k, () => disc(g, 0, 0, 34), HOME.citron);
  g.restore();
}

function drawHost(k, st) {
  const { g } = k;
  const h = st.host;
  const cx = 1665;
  const lamp = [cx, 540];
  g.save();
  g.translate(cx, 1010);
  g.scale(1.12, 1.12);
  g.translate(-cx, -1010);
  if (h.beam !== null) {
    g.fillStyle = 'rgba(255, 228, 120, 0.28)';
    g.beginPath();
    g.moveTo(...lamp);
    g.arc(...lamp, 900, h.beam - 0.13, h.beam + 0.13);
    g.closePath();
    g.fill();
  }
  const tower = () => poly(g, [[cx - 110, 1010], [cx + 110, 1010], [cx + 68, 640], [cx - 68, 640]]);
  toon(k, tower, HOME.cream);
  g.save();
  tower();
  g.clip();
  g.fillStyle = HOME.coral;
  for (const y of [700, 820, 940]) g.fillRect(cx - 140, y, 280, 56);
  g.restore();
  tower();
  g.lineWidth = k.ol;
  g.strokeStyle = k.ink;
  g.stroke();
  inkLine(k, [[cx - 60, 760], [cx - 190, 700], [cx - 270, h.mood === 'still' ? 760 : 650]], 14, HOME.cream);
  toon(k, () => disc(g, cx - 280, h.mood === 'still' ? 768 : 640, 26), '#FFFFFF');
  const swing = st.stage?.bell ?? 0;
  inkLine(k, [[cx + 60, 760], [cx + 150, 700], [cx + 170, 610]], 14, HOME.cream);
  g.save();
  g.translate(cx + 172, 600);
  g.rotate(swing * 0.6);
  toon(k, () => poly(g, [[-34, 0], [34, 0], [56, 74], [-56, 74]]), HOME.brass);
  toon(k, () => disc(g, 0, 84, 12), HOME.coral);
  g.restore();
  toon(k, () => roundRect(g, cx - 104, 616, 208, 34, 8), HOME.navy);
  toon(k, () => roundRect(g, cx - 82, 466, 164, 150, 30), '#FFF2B8', HOME.citron);
  toon(k, () => poly(g, [[cx - 100, 474], [cx + 100, 474], [cx, 392]]), HOME.coral);
  toon(k, () => disc(g, cx, 388, 16), HOME.citron);
  const ey = 525;
  g.fillStyle = k.ink;
  g.strokeStyle = k.ink;
  g.lineWidth = 7;
  g.lineCap = 'round';
  if (h.mood === 'still') {
    for (const dx of [-34, 34]) {
      g.beginPath();
      g.moveTo(cx + dx - 14, ey);
      g.lineTo(cx + dx + 14, ey);
      g.stroke();
    }
    disc(g, cx, 578, 9);
    g.stroke();
  } else if (h.mood === 'cheer') {
    for (const dx of [-34, 34]) {
      g.beginPath();
      g.moveTo(cx + dx - 15, ey + 6);
      g.lineTo(cx + dx, ey - 8);
      g.lineTo(cx + dx + 15, ey + 6);
      g.stroke();
    }
    g.beginPath();
    g.arc(cx, 560, 30, 0.1, Math.PI - 0.1);
    g.closePath();
    g.fill();
  } else {
    const r = h.mood === 'wild' ? 14 : 10;
    for (const dx of [-34, 34]) {
      disc(g, cx + dx, ey, r);
      g.fill();
    }
    g.beginPath();
    if (h.mood === 'wild') g.ellipse(cx, 574, 22, 26, 0, 0, TAU);
    else g.arc(cx, 556, 24, 0.2, Math.PI - 0.2);
    if (h.mood === 'wild') g.fill();
    else g.stroke();
  }
  g.restore();
}

function drawBanner(k, u) {
  if (u < 0) return;
  const { g } = k;
  const x = u < 0.3 ? lerp(-1100, SCREEN_CX, 1 - (1 - u / 0.3) ** 3)
    : u < 0.75 ? SCREEN_CX + (u - 0.3) * 120 : lerp(SCREEN_CX + 54, 3100, ((u - 0.75) / 0.25) ** 3);
  g.save();
  g.translate(x, 560);
  g.transform(1, 0, -0.16, 1, 0, 0);
  toon(k, () => poly(g, [[-760, -120], [760, -120], [760, 110], [-760, 110]]), HOME.coral);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const [dx, w, c] of [[12, 46, k.ink], [0, 46, k.ink], [0, 24, HOME.citron]]) {
    g.save();
    g.translate(dx, dx);
    strokeLetters(g, BANNER_WORD, 0, 80, 170);
    g.lineWidth = w;
    g.strokeStyle = c;
    g.stroke();
    g.restore();
  }
  g.restore();
}

function drawConfetti(k, age) {
  if (age < 0) return;
  const { g } = k;
  const cols = [HOME.coral, HOME.citron, HOME.aqua, HOME.cream, HOME.win];
  for (let i = 0; i < 80; i++) {
    const vx = (hash1d(i, 3) - 0.5) * 34;
    const vy = -16 - hash1d(i, 7) * 22;
    const x = SCREEN_CX + (hash1d(i, 1) - 0.5) * 600 + vx * age;
    const y = 300 + vy * age + 0.9 * age * age;
    if (y > DESIGN_H + 40) continue;
    g.save();
    g.translate(x, y);
    g.rotate(age * (0.2 + hash1d(i, 9) * 0.4) + i);
    g.fillStyle = cols[i % cols.length];
    g.fillRect(-12, -7, 24, 14);
    g.restore();
  }
}

// ---------- game HUD (full-screen games only) ----------

function drawCommand(k, cmd) {
  const { g } = k;
  const sx = lerp(1, 0.34, cmd.tag) * cmd.scale;
  const x = lerp(SCREEN_CX, 210, cmd.tag);
  const y = lerp(500, 130, cmd.tag);
  const px = 250;
  g.save();
  g.translate(x, y);
  g.scale(sx, sx);
  if (cmd.tag < 1) {
    const s = 1 - cmd.tag;
    g.save();
    g.rotate(cmd.scale * 0.3);
    g.beginPath();
    for (let i = 0; i < 28; i++) {
      const r = (i % 2 ? 230 : 330) * s;
      const a = (i * Math.PI) / 14;
      g.lineTo(Math.cos(a) * r * 1.35, Math.sin(a) * r);
    }
    g.closePath();
    g.fillStyle = HOME.citron;
    g.fill();
    g.lineWidth = 8;
    g.strokeStyle = k.ink;
    g.stroke();
    g.restore();
  }
  g.transform(1, 0, -0.1, 1, 0, 0);
  g.rotate(-0.06);
  g.font = font(900, px, 'NotoSansSC');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  const tw = g.measureText(cmd.word).width;
  const bx = tw / 2 + 40;
  const bang = () => {
    poly(g, [[bx - 26, -110], [bx + 26, -110], [bx + 14, 40], [bx - 14, 40]]);
    g.moveTo(bx + 24, 92);
    g.arc(bx, 92, 24, 0, TAU);
  };
  const tx = -20;
  // drop: the outlined word shifted down-right in coral; top: ink outline and white face
  for (const [dx, lines, fill] of [[24, [[k.ink, 0.2 * px + 12], [HOME.coral, 0.2 * px]], HOME.coral], [0, [[k.ink, 0.2 * px]], '#FFFFFF']]) {
    g.save();
    g.translate(dx, dx);
    for (const [color, lw] of lines) {
      g.lineWidth = lw;
      g.strokeStyle = color;
      g.strokeText(cmd.word, tx, 0);
      bang();
      g.stroke();
    }
    g.fillStyle = fill;
    g.fillText(cmd.word, tx, 0);
    bang();
    g.fill();
    g.restore();
  }
  g.restore();
}

function drawFloatTimer(k, timer, frame) {
  const { g } = k;
  const [x0, x1, y] = [200, 1720, 1030];
  inkLine(k, [[x0, y], [x1, y]], 4, HOME.cream);
  inkLine(k, [[x0 - 30, y - 34], [x0 - 30, y + 10], [x0, y + 16], [x0 + 6, y]], 5, HOME.slate);
  const sx = lerp(x0, x1, timer.p);
  for (let i = 1; i <= timer.floats; i++) {
    const fx = lerp(x0, x1, i / timer.floats);
    const passed = sx >= fx;
    const fy = y + (passed ? 10 : 0);
    g.save();
    g.translate(fx, fy);
    g.beginPath();
    g.arc(0, 0, 20, Math.PI, 0);
    g.closePath();
    g.fillStyle = passed ? HOME.slate : k.floatColor;
    g.fill();
    g.beginPath();
    g.arc(0, 0, 20, 0, Math.PI);
    g.closePath();
    g.fillStyle = HOME.cream;
    g.fill();
    disc(g, 0, 0, 20);
    g.lineWidth = 5;
    g.strokeStyle = k.ink;
    g.stroke();
    g.restore();
  }
  g.save();
  g.translate(sx, y);
  g.rotate(frame * 0.5);
  g.beginPath();
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 12 : 30;
    g.lineTo(Math.cos((i * Math.PI) / 8) * r, Math.sin((i * Math.PI) / 8) * r);
  }
  g.closePath();
  g.fillStyle = HOME.citron;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = k.ink;
  g.stroke();
  g.restore();
}

// ---------- medium 1: wax crayon ----------

function wobblePts(pts, seed, boil, amp) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    out.push([x + (hash2d(i, boil, seed) - 0.5) * amp, y + (hash2d(i, boil, seed + 7) - 0.5) * amp]);
    const nx = pts[i + 1];
    if (nx) {
      const n = Math.floor(Math.hypot(nx[0] - x, nx[1] - y) / 46);
      for (let j = 1; j <= n; j++) {
        const t = j / (n + 1);
        out.push([lerp(x, nx[0], t) + (hash2d(i * 31 + j, boil, seed) - 0.5) * amp, lerp(y, nx[1], t) + (hash2d(i * 31 + j, boil, seed + 3) - 0.5) * amp]);
      }
    }
  }
  return out;
}

function waxStroke(g, pts, color, width, pressure, seed, boil, closed = false) {
  const p = closed ? [...pts, pts[0]] : pts;
  for (let pass = 0; pass < 2; pass++) {
    const q = wobblePts(p, seed + pass * 13, boil, 7);
    g.beginPath();
    q.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.globalAlpha = pressure * (pass ? 0.6 : 1);
    g.strokeStyle = color;
    g.lineWidth = width * (pass ? 0.6 : 1);
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.stroke();
  }
  g.globalAlpha = 1;
}

/** Wax fill: a light rub, zig-zag hatching across the shape, a heavier rub past the edge. */
function waxFill(g, pts, color, pressure, angle, seed, boil, knock = true) {
  if (knock) {
    g.globalCompositeOperation = 'destination-out';
    poly(g, pts);
    g.fill();
    g.globalCompositeOperation = 'source-over';
  }
  poly(g, pts);
  g.globalAlpha = pressure * 0.42;
  g.fillStyle = color;
  g.fill();
  g.save();
  poly(g, pts);
  g.clip();
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const span = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2 + 20;
  const [ux, uy, vx, vy] = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle)];
  g.beginPath();
  for (let i = 0, s = -span; s <= span; s += 15, i++) {
    const side = (i % 2 ? 1 : -1) * span;
    const j = (hash2d(i, boil, seed) - 0.5) * 10;
    g.lineTo(cx + ux * side + vx * (s + j), cy + uy * side + vy * (s + j));
  }
  g.globalAlpha = pressure * 0.75;
  g.strokeStyle = color;
  g.lineWidth = 9;
  g.stroke();
  g.restore();
  g.globalAlpha = 1;
  waxStroke(g, pts, color, 14, pressure * 0.5, seed + 5, boil, true);
}

function paintWake(g, s, P) {
  const b = s.boil;
  const out = WAX.outline;
  for (const [cx, cy] of [[520, 200], [1180, 150]]) {
    const c = [];
    for (let i = 0; i < 12; i++) {
      const a = (i * TAU) / 12;
      c.push([cx + Math.cos(a) * (90 + (i % 2) * 26), cy + Math.sin(a) * (34 + (i % 2) * 12)]);
    }
    waxStroke(g, c, WAX.cloud, 6, 0.9, cx, b, true);
  }
  const sunY = 640 - 380 * s.sun;
  if (s.sun > 0) {
    for (let i = 0; i < 12; i++) {
      const a = (i * TAU) / 12 + 0.1;
      const r0 = 150;
      const r1 = 150 + 90 * Math.min(1, s.sun);
      waxStroke(g, [[1500 + Math.cos(a) * r0, sunY + Math.sin(a) * r0], [1500 + Math.cos(a) * r1, sunY + Math.sin(a) * r1]], WAX.ray, 12, 0.95, 40 + i, b);
    }
  }
  const sun = [];
  for (let i = 0; i < 16; i++) sun.push([1500 + Math.cos((i * TAU) / 16) * 120, sunY + Math.sin((i * TAU) / 16) * 120]);
  waxFill(g, sun, WAX.sun, 0.85, -0.5, 3, b);
  waxStroke(g, sun, out, 7, 1, 4, b, true);
  const sea = [[0, 640], [1920, 640], [1920, 1080], [0, 1080]];
  waxFill(g, sea, WAX.sea, 0.7, -0.35, 9, b);
  for (let i = 0; i < 5; i++) {
    const y = 700 + i * 70;
    const wave = [];
    for (let x = 0; x <= 1920; x += 120) wave.push([x + (i % 2) * 60, y + ((x / 120) % 2 ? 14 : -14)]);
    waxStroke(g, wave, WAX.deep, 8, 0.85, 20 + i, b);
  }
  g.save();
  g.translate(1000, 650);
  g.scale(1.3, 1.3);
  g.translate(-1000, -650);
  const by = 650 + s.bob;
  const hull = [[700, by - 40], [1300, by - 40], [1210, by + 60], [790, by + 60]];
  waxFill(g, hull, WAX.boat, 0.9, 0.6, 31, b);
  waxStroke(g, hull, out, 8, 1, 32, b, true);
  const float = (x, y) => {
    waxStroke(g, [[x, y - 40], [x, y - 14]], out, 4, 1, 77, b);
    const c = [];
    for (let i = 0; i < 10; i++) c.push([x + Math.cos((i * TAU) / 10) * 22, y + Math.sin((i * TAU) / 10) * 22]);
    waxFill(g, c, P.floatColor, 1, 0.3, 78, b);
  };
  if (!s.awake) {
    const body = [[830, by - 120], [1060, by - 120], [1060, by - 44], [830, by - 44]];
    waxFill(g, body, WAX.shirt, 0.85, 1.2, 41, b);
    waxStroke(g, body, out, 7, 1, 42, b, true);
    const head = [];
    for (let i = 0; i < 12; i++) head.push([1110 + Math.cos((i * TAU) / 12) * 46, by - 96 + Math.sin((i * TAU) / 12) * 46]);
    waxFill(g, head, WAX.skin, 0.8, 0.2, 43, b);
    waxStroke(g, head, out, 6, 1, 44, b, true);
    const hat = [[1080, by - 190], [1210, by - 92], [1060, by - 70]];
    waxFill(g, hat, WAX.hat, 0.95, 0.9, 45, b);
    waxStroke(g, hat, out, 7, 1, 46, b, true);
    waxStroke(g, [[860, by - 70], [700, by - 330]], out, 7, 1, 47, b);
    waxStroke(g, [[700, by - 330], [672, by - 170]], out, 3, 0.9, 48, b);
    float(672, by - 128);
    if (s.zzz >= 0) {
      for (let i = 0; i < 3; i++) {
        const u = (s.zzz + i / 3) % 1;
        const zx = 1170 + u * 120 + i * 20;
        const zy = by - 200 - u * 230;
        const z = 22 + i * 8;
        waxStroke(g, [[zx - z, zy - z], [zx + z, zy - z], [zx - z, zy + z], [zx + z, zy + z]], out, 6, 1 - u * 0.6, 50 + i, b);
      }
    }
  } else {
    const fy = by - 44 - s.lift;
    const body = [[950, fy - 150], [1050, fy - 150], [1062, fy], [938, fy]];
    waxFill(g, body, WAX.shirt, 0.85, 1.2, 41, b);
    for (let i = 0; i < 3; i++) waxStroke(g, [[944, fy - 115 + i * 40], [1056, fy - 115 + i * 40]], '#FFFFFF', 12, 0.95, 60 + i, b);
    waxStroke(g, body, out, 7, 1, 42, b, true);
    const arm = s.armsUp ? [[-90, -280], [90, -280]] : [[-80, -60], [80, -60]];
    waxStroke(g, [[955, fy - 130], [1000 + arm[0][0], fy + arm[0][1]]], out, 9, 1, 63, b);
    waxStroke(g, [[1045, fy - 130], [1000 + arm[1][0], fy + arm[1][1]]], out, 9, 1, 64, b);
    const head = [];
    for (let i = 0; i < 12; i++) head.push([1000 + Math.cos((i * TAU) / 12) * 50, fy - 200 + Math.sin((i * TAU) / 12) * 50]);
    waxFill(g, head, WAX.skin, 0.8, 0.2, 43, b);
    waxStroke(g, head, out, 6, 1, 44, b, true);
    for (const dx of [-18, 18]) waxStroke(g, [[1000 + dx, fy - 212], [1000 + dx, fy - 196]], out, 8, 1, 65 + dx, b);
    waxStroke(g, [[982, fy - 172], [1000, fy - 160], [1018, fy - 172]], out, 6, 1, 67, b);
    const hy = fy - 236 - s.hatLift;
    const hat = [[912, hy], [1088, hy], [1000, hy - 84]];
    waxFill(g, hat, WAX.hat, 0.95, 0.9, 45, b);
    waxStroke(g, hat, out, 7, 1, 46, b, true);
    const tip = [1000 + arm[1][0] + 140, fy + arm[1][1] - 160];
    waxStroke(g, [[1000 + arm[1][0], fy + arm[1][1]], tip], out, 7, 1, 47, b);
    waxStroke(g, [tip, [tip[0] + 30, tip[1] + 120]], out, 3, 0.9, 48, b);
    float(tip[0] + 30, tip[1] + 162);
  }
  g.restore();
}

function waxPass(img, field, gain) {
  const d = img.data;
  for (let q = 0, i = 0; q < field.length; q++, i += 4) {
    const t = field[q];
    const pr = WAX.paper;
    const shade = 0.93 + 0.1 * t;
    const a = d[i + 3] / 255;
    const cov = a > 0 ? waxCoverage(a, t, gain) * 0.96 : 0;
    d[i] = pr[0] * shade + (d[i] - pr[0] * shade) * cov;
    d[i + 1] = pr[1] * shade + (d[i + 1] - pr[1] * shade) * cov;
    d[i + 2] = pr[2] * shade + (d[i + 2] - pr[2] * shade) * cov;
    d[i + 3] = 255;
  }
}

// ---------- medium 2: ink wash on rice paper ----------

/** A brush stroke: wet body as one ribbon (pressure swells then tapers), dry bristle tracks at the tail. */
function brush(g, pts, width, wet, dry, seed) {
  const n = 28;
  const path = [];
  const segs = pts.length - 1;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const k = Math.min(segs - 1, Math.floor(t * segs));
    const u = t * segs - k;
    path.push([lerp(pts[k][0], pts[k + 1][0], u), lerp(pts[k][1], pts[k + 1][1], u), t]);
  }
  const prof = (t) => Math.min(1, t * 6) * (1 - 0.75 * t * t);
  const left = [];
  const right = [];
  for (let i = 0; i <= n; i++) {
    const [x, y, t] = path[i];
    const [ax, ay] = path[Math.max(0, i - 1)];
    const [bx, by] = path[Math.min(n, i + 1)];
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / len;
    const ny = (bx - ax) / len;
    const w = (width * prof(t)) / 2;
    left.push([x + nx * w, y + ny * w]);
    right.push([x - nx * w, y - ny * w]);
  }
  if (wet > 0) {
    poly(g, [...left, ...right.reverse()]);
    g.fillStyle = `rgb(${Math.round(255 * wet)}, 0, 0)`;
    g.fill();
    right.reverse();
  }
  if (dry > 0) {
    for (let k = 0; k < 9; k++) {
      const off = k / 8 - 0.5;
      const dens = dry * (0.45 + 0.55 * hash1d(k, seed));
      g.beginPath();
      for (let i = 0; i <= n; i++) {
        g.lineTo(lerp(left[i][0], right[i][0], 0.5 + off), lerp(left[i][1], right[i][1], 0.5 + off));
      }
      g.strokeStyle = `rgb(0, ${Math.round(255 * dens)}, 0)`;
      g.lineWidth = Math.max(2, width / 9);
      g.stroke();
    }
  }
}

function blot(g, x, y, r, wet, seed) {
  g.beginPath();
  for (let i = 0; i < 24; i++) {
    const a = (i * TAU) / 24;
    const rr = r * (1 + 0.14 * Math.sin(a * 3 + seed) + 0.08 * Math.sin(a * 7 + seed * 2.3) + 0.06 * (hash1d(i, seed) - 0.5));
    g.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  g.closePath();
  g.fillStyle = `rgb(${Math.round(255 * wet)}, 0, 0)`;
  g.fill();
}

/** Returns where the vermilion float and the hero's eyes sit, for the overlay after the ink pass. */
function paintHaul(g, s) {
  g.fillStyle = '#000000';
  g.fillRect(0, 0, DESIGN_W, DESIGN_H);
  g.globalCompositeOperation = 'lighter';
  brush(g, [[180, 560], [520, 470], [760, 540]], 120, 0.12, 0, 1);
  brush(g, [[620, 560], [900, 500], [1240, 560]], 90, 0.08, 0, 2);
  for (let i = 0; i < 5; i++) {
    const y = 740 + i * 62;
    brush(g, [[120 + i * 80, y], [900 + i * 60, y + 6], [1700 - i * 40, y - 4]], 16, 0, 0.55 - i * 0.06, 10 + i);
  }
  const by = 720 + s.bob;
  brush(g, [[640, by - 24], [900, by + 34], [1160, by - 24]], 54, 0.85, 0.5, 20);
  const hx = 900;
  brush(g, [[hx - 10, by - 240], [hx + 6, by - 140], [hx - 4, by - 30]], 70, 0.9, 0.3, 21);
  blot(g, hx, by - 280, 36, 0.32, 3);
  brush(g, [[hx - 90, by - 300], [hx, by - 352], [hx + 96, by - 296]], 30, 0.6, 0.7, 22);
  brush(g, [[hx - 96, by - 300], [hx + 100, by - 300]], 12, 0, 0.9, 23);
  const rodAng = -0.5 - 0.75 * s.pull;
  const hand = [hx + 30, by - 180];
  const tip = [hand[0] + Math.cos(rodAng) * 420, hand[1] + Math.sin(rodAng) * 420];
  brush(g, [[hx - 4, by - 200], hand], 22, 0.7, 0.2, 24);
  brush(g, [hand, tip], 10, 0, 1, 25);
  const lineEnd = [tip[0] + 40, lerp(by + 20, tip[1] + 160, s.net)];
  brush(g, [tip, lineEnd], 4, 0, 0.9, 26);
  if (s.net > 0) {
    for (let i = 0; i < 5; i++) {
      brush(g, [[lineEnd[0] - 70 + i * 34, lineEnd[1] + 10], [lineEnd[0] - 40 + i * 20, lineEnd[1] + 110]], 6, 0, 0.8, 30 + i);
      brush(g, [[lineEnd[0] - 80, lineEnd[1] + 20 + i * 22], [lineEnd[0] + 80, lineEnd[1] + 20 + i * 18]], 6, 0, 0.7, 40 + i);
    }
  }
  const kx = 1340;
  const ky = 760;
  if (s.blot > 0 && s.tail < 0.15) blot(g, kx, ky - 40 * s.blot, 60 + 150 * s.blot, 0.95, 7);
  if (s.tail > 0) {
    const t = s.tail;
    brush(g, [[kx + 40, ky + 60], [kx, ky - 140 * t], [kx - 30, ky - 300 * t]], 170 * t + 40, 1, 0.4, 50);
    brush(g, [[kx - 30, ky - 300 * t], [kx - 260, ky - 520 * t], [kx - 340, ky - 470 * t]], 150 * t, 1, 0.8, 51);
    brush(g, [[kx - 30, ky - 300 * t], [kx + 150, ky - 560 * t], [kx + 260, ky - 540 * t]], 140 * t, 0.85, 0.9, 52);
    blot(g, kx - 10, ky + 40, 120, 0.6, 8);
  }
  if (s.splash > 0) {
    for (let i = 0; i < 16; i++) {
      const a = 2.6 + (hash1d(i, 11) - 0.5) * 1.4;
      const d = (200 + hash1d(i, 12) * 520) * s.splash;
      blot(g, kx - 200 + Math.cos(a) * d, ky - 460 + Math.sin(a) * d * 0.4 + d * 0.5, 10 + hash1d(i, 13) * 34, 0.9, 60 + i);
    }
  }
  if (s.inked) {
    blot(g, hx, by - 250, 140, 1, 70);
    blot(g, hx + 20, by - 110, 110, 1, 71);
  }
  g.globalCompositeOperation = 'source-over';
  return { tip, lineEnd, eyes: s.inked ? [hx - 34, by - 262] : null };
}

function inkPass(img, field, w, h) {
  const d = img.data;
  const n = w * h;
  const wet = new Float32Array(n);
  for (let q = 0; q < n; q++) wet[q] = d[q * 4] / 255;
  const wb = boxBlur(wet, w, h, Math.max(1, Math.round((w / 1280) * 4)));
  for (let q = 0, i = 0; q < n; q++, i += 4) {
    const fib = field[q];
    const dry = d[i + 1] / 255;
    const rim = Math.max(0, wet[q] - wb[q]);
    let dens = wb[q] * (0.72 + 0.3 * fib) + rim * 1.2;
    if (dry > 0) dens += fib > 1 - dry * 1.25 ? dry : dry * 0.1;
    dens = clamp(dens, 0, 1);
    const tone = 0.94 + 0.1 * fib;
    for (let c = 0; c < 3; c++) {
      const p = RICE.paper[c] * tone;
      d[i + c] = p + (RICE.ink[c] - p) * dens;
    }
    d[i + 3] = 255;
  }
}

function inkOverlay(g, marks, s, P) {
  g.fillStyle = P.floatColor;
  disc(g, marks.lineEnd[0], marks.lineEnd[1] - 6, 18);
  g.fill();
  if (marks.eyes && !s.blink) {
    g.fillStyle = 'rgb(238, 229, 208)';
    for (const dx of [0, 64]) {
      g.beginPath();
      g.ellipse(marks.eyes[0] + dx, marks.eyes[1], 16, 22, 0, 0, TAU);
      g.fill();
    }
  }
  g.save();
  g.translate(1700, 900);
  g.rotate(-0.04);
  g.fillStyle = P.floatColor;
  g.fillRect(-70, -70, 140, 140);
  g.font = font(400, 64, 'MaShanZheng');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = 'rgb(238, 229, 208)';
  g.fillText('北', 0, -30);
  g.fillText('冥', 0, 34);
  g.restore();
}

// ---------- medium 3: pixel ----------

const PIX = ['#000000', '#0B1033', '#1C2357', '#123A6B', '#1F5C96', '#8FD3FF', '#FFE9A3', '#05060F', '#F2C14E',
  '#F7C59F', '#E8402F', '#59627A', '#8A94AD', '#0F2A40', '#2E6F8E', '#FFFFFF', '#9C5A2E', '#3E7BFA', '#2B3470'];
export const PX = Object.freeze({ none: 0, night: 1, sky: 2, deep: 3, sea: 4, foam: 5, moon: 6, ink: 7, hat: 8, skin: 9,
  float: 10, rock: 11, rockLit: 12, kun: 13, belly: 14, white: 15, wood: 16, shirt: 17, glow: 18 });
// 3x5 pixel digits for the score, one string per row.
const PIXEL_DIGITS = Object.freeze({
  0: ['111', '101', '101', '101', '111'], 3: ['111', '001', '111', '001', '111'], 8: ['111', '101', '111', '101', '111'],
});

export function paintPixelGame(s, LW, LH, P) {
  const bg = new Uint8Array(LW * LH);
  const sp = new Uint8Array(LW * LH);
  const sx = LW / 160;
  const set = (buf, x, y, c) => {
    const X = Math.round(x);
    const Y = Math.round(y);
    if (X >= 0 && Y >= 0 && X < LW && Y < LH) buf[Y * LW + X] = c;
  };
  const rect = (buf, x, y, w, h, c) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) set(buf, x + i, y + j, c);
  };
  const horizon = Math.round(LH * 0.58);
  const [mx, my, mr] = [LW * 0.8, LH * 0.2, 5 * sx];
  for (let y = 0; y < LH; y++) {
    for (let x = 0; x < LW; x++) {
      const bay = BAYER_4X4[(y & 3) * 4 + (x & 3)];
      let c;
      if (y < horizon) {
        c = y / horizon > 0.3 + bay * 0.5 ? PX.sky : PX.night;
        const dm = Math.hypot(x - mx, y - my);
        if (dm < mr) c = PX.moon;
        else if (dm < mr * 2.6 && 1 - (dm - mr) / (mr * 1.6) > bay) c = PX.glow;
        if (c !== PX.moon && hash2d(x, y, 41) > 0.99 && hash2d(x, Math.floor(s.lf / 2), 42) > 0.3) c = PX.white;
      } else {
        c = (y - horizon) / (LH - horizon) > 0.25 + bay * 0.4 ? PX.deep : PX.sea;
        const wave = (x + Math.floor(s.scroll / 8) + y * 7) % 23;
        if ((y - horizon) % 4 === 1 && wave < 3) c = PX.foam;
      }
      bg[y * LW + x] = c;
    }
  }
  // sprites run 1.6x the base grid so the hero reads at a glance
  const z = sx * 1.6;
  const bx = Math.round(LW * 0.36);
  const deck = Math.round(LH * 0.66 - s.lift * 13 * z);
  const reefX = Math.round((s.reefX / 1920) * LW);
  for (let j = 0; j < 14 * z; j++) {
    const w = Math.round((14 - j / z) * z * (0.8 + 0.3 * hash1d(j, 9)));
    rect(sp, reefX - w / 2, LH * 0.74 - j, w, 1, j > 10 * z ? PX.rockLit : PX.rock);
  }
  if (s.kun > 0) {
    const ky = LH * 0.76 - s.kun * 11 * z;
    for (let y = -8 * z; y <= 8 * z; y++) {
      for (let x = -26 * z; x <= 26 * z; x++) {
        const e = (x / (26 * z)) ** 2 + (y / (7 * z)) ** 2;
        if (e <= 1) set(sp, bx + x, ky + y, y > 2 * z ? PX.belly : PX.kun);
      }
    }
    for (let j = 0; j < 8 * z; j++) rect(sp, bx - 26 * z - j, ky - j * 0.8, 1, 2 + j * 1.2, PX.kun);
    rect(sp, bx + 14 * z, ky - 3 * z, 3 * z, 3 * z, PX.white);
    rect(sp, bx + 15 * z, ky - 2 * z, 1.5 * z, 1.5 * z, PX.ink);
  }
  for (let j = 0; j < 4 * z; j++) {
    const hw = (12 - j / z) * z;
    rect(sp, bx - hw, deck + j, 2 * hw, 1, PX.wood);
  }
  rect(sp, bx - 2 * z, deck - 9 * z, 4 * z, 9 * z, PX.shirt);
  rect(sp, bx - 2 * z, deck - 13 * z, 4 * z, 4 * z, PX.skin);
  for (let j = 0; j < 3 * z; j++) {
    const hw = (j / (3 * z)) * 4 * z;
    rect(sp, bx - hw - 1, deck - 16 * z + j, 2 * hw + 2, 1, PX.hat);
  }
  for (let j = 0; j < 14 * z; j++) set(sp, bx + 3 * z + j * 0.6, deck - 6 * z - j, PX.wood);
  rect(sp, bx + 11.4 * z - 1, deck - 20 * z - 1, 2 * z, 2 * z, PX.float);
  if (s.safe) {
    for (const [dx, dy] of [[-16, -20], [14, -24], [20, -6]]) {
      const c = s.lf % 4 < 2 ? PX.white : PX.moon;
      for (let k = -2; k <= 2; k++) {
        set(sp, bx + dx * z + k, deck + dy * z, c);
        set(sp, bx + dx * z, deck + dy * z + k, c);
      }
    }
  }
  const out = bg;
  for (let y = 0; y < LH; y++) {
    for (let x = 0; x < LW; x++) {
      const q = y * LW + x;
      if (sp[q]) out[q] = sp[q];
      else if ((x > 0 && sp[q - 1]) || (x < LW - 1 && sp[q + 1]) || (y > 0 && sp[q - LW]) || (y < LH - 1 && sp[q + LW])) out[q] = PX.ink;
    }
  }
  const digits = String(s.score).padStart(4, '0');
  [...digits].forEach((ch, i) => {
    PIXEL_DIGITS[ch].forEach((row, ry) => [...row].forEach((bit, rx) => {
      if (bit === '1') rect(out, LW - 20 * sx + i * 4 * sx + rx * sx, 4 * sx + ry * sx, sx, sx, PX.white);
    }));
  });
  const pal = PIX.map((c, i) => (i === PX.float ? parseHexColor(P.floatColor) : parseHexColor(c)));
  return { idx: out, pal };
}

// ---------- game buffer ----------

function renderGame(env, screen, W, H) {
  const key = `${screen.id}:${screen.lf}:${screen.boil}`;
  const hit = env.cache.find((c) => c.key === key);
  if (hit) return hit.canvas;
  const main = makeCanvas(env.host, W, H);
  if (!main) return null;
  const gm = main.getContext('2d', { willReadFrequently: true });
  const P = env.params;
  if (screen.medium === 'pixel') {
    const LW = Math.round(DESIGN_W / P.pixelScale);
    const LH = Math.round(DESIGN_H / P.pixelScale);
    const { idx, pal } = paintPixelGame(screen, LW, LH, P);
    const tiny = makeCanvas(env.host, LW, LH);
    const tg = tiny.getContext('2d');
    const img = tg.createImageData(LW, LH);
    for (let q = 0; q < idx.length; q++) {
      const c = pal[idx[q]];
      img.data.set([c[0], c[1], c[2], 255], q * 4);
    }
    tg.putImageData(img, 0, 0);
    gm.imageSmoothingEnabled = false;
    gm.drawImage(tiny, 0, 0, W, H);
  } else {
    gm.setTransform(W / DESIGN_W, 0, 0, H / DESIGN_H, 0, 0);
    if (screen.medium === 'wax') paintWake(gm, screen, P);
    const marks = screen.medium === 'ink' ? paintHaul(gm, screen) : null;
    gm.setTransform(1, 0, 0, 1, 0, 0);
    const img = gm.getImageData(0, 0, W, H);
    if (screen.medium === 'wax') waxPass(img, paperField(env.fields, 'tooth', W, H), P.waxGain);
    else inkPass(img, paperField(env.fields, 'fibre', W, H), W, H);
    gm.putImageData(img, 0, 0);
    if (marks) {
      gm.setTransform(W / DESIGN_W, 0, 0, H / DESIGN_H, 0, 0);
      inkOverlay(gm, marks, screen, P);
      gm.setTransform(1, 0, 0, 1, 0, 0);
    }
  }
  env.cache.unshift({ key, canvas: main });
  env.cache.length = Math.min(env.cache.length, 3);
  return main;
}

// ---------- process(): re-draw any frame in the current shot's medium ----------

function nearest(pal, r, g, b) {
  let best = 0;
  let bd = Infinity;
  for (let j = 0; j < pal.length; j++) {
    const c = pal[j];
    const d = 2 * (r - c[0]) ** 2 + 4 * (g - c[1]) ** 2 + 3 * (b - c[2]) ** 2;
    if (d < bd) {
      bd = d;
      best = j;
    }
  }
  return best;
}

function processMedium(rgba, w, h, st, fields) {
  const P = st.params;
  const medium = st.mode === 'game' ? st.screen.medium : 'home';
  const out = new Uint8ClampedArray(rgba.length);
  const n = w * h;
  if (medium === 'pixel') {
    const blk = Math.max(1, Math.round((P.pixelScale * w) / DESIGN_W));
    const pal = PIX.slice(1).map((c, i) => (i + 1 === PX.float ? parseHexColor(P.floatColor) : parseHexColor(c)));
    const bw = Math.ceil(w / blk);
    const bh = Math.ceil(h / blk);
    const lab = new Uint8Array(bw * bh);
    for (let by = 0; by < bh; by++) {
      for (let bx = 0; bx < bw; bx++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let c = 0;
        for (let y = by * blk; y < Math.min(h, (by + 1) * blk); y++) {
          for (let x = bx * blk; x < Math.min(w, (bx + 1) * blk); x++) {
            const i = (y * w + x) * 4;
            r += rgba[i];
            g += rgba[i + 1];
            b += rgba[i + 2];
            c++;
          }
        }
        lab[by * bw + bx] = nearest(pal, r / c, g / c, b / c);
      }
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const bx = Math.floor(x / blk);
        const by = Math.floor(y / blk);
        const l = lab[by * bw + bx];
        const edge = (bx + 1 < bw && lab[by * bw + bx + 1] !== l) || (by + 1 < bh && lab[(by + 1) * bw + bx] !== l);
        const c = edge && rgbLuma(...pal[l]) > 0.35 ? parseHexColor(PIX[PX.ink]) : pal[l];
        out.set([c[0], c[1], c[2], rgba[(y * w + x) * 4 + 3]], (y * w + x) * 4);
      }
    }
    return out;
  }
  const field = paperField(fields, medium === 'ink' ? 'fibre' : 'tooth', w, h);
  const red = parseHexColor(P.floatColor);
  const homePal = [HOME.ink, P.groundColor, HOME.coral, HOME.citron, HOME.aqua, HOME.cream, HOME.navy].map((c) => parseHexColor(c));
  const lab = medium === 'home' ? new Uint8Array(n) : null;
  for (let q = 0, i = 0; q < n; q++, i += 4) {
    const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
    const luma = rgbLuma(r, g, b);
    let c;
    if (medium === 'wax') {
      const m = (r + g + b) / 3;
      const col = [m + (r - m) * 1.4, m + (g - m) * 1.4, m + (b - m) * 1.4].map((v) => clamp(v, 0, 255));
      const cov = waxCoverage((1 - luma) * 1.3, field[q], P.waxGain);
      c = mixRgb(WAX.paper, col, cov);
    } else if (medium === 'ink') {
      const vermilion = r > g + 70 && r > b + 70;
      const dens = 1 - luma;
      const dep = field[q] > 1 - dens * 1.3 ? dens : dens * 0.25;
      c = vermilion ? red : mixRgb(RICE.paper, RICE.ink, dep);
    } else {
      lab[q] = nearest(homePal, r, g, b);
      c = homePal[lab[q]];
    }
    out[i] = c[0];
    out[i + 1] = c[1];
    out[i + 2] = c[2];
    out[i + 3] = rgba[i + 3];
  }
  if (lab) {
    const ink = homePal[0];
    const reach = Math.max(0, Math.round((P.outlinePx * w) / DESIGN_W / 2));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const q = y * w + x;
        let edge = false;
        for (let d = 1; d <= reach + 1 && !edge; d++) {
          edge = (x + d < w && lab[q + d] !== lab[q]) || (y + d < h && lab[q + d * w] !== lab[q]);
        }
        if (edge) out.set(ink, q * 4);
      }
    }
  }
  return out;
}

// ---------- entry ----------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  const fields = new Map();
  const env = { params, cache: [], fields, host: null };

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const P = st.params ?? params;
    env.host = g;
    const ground = P.groundColor;
    const k = {
      g,
      ink: HOME.ink,
      ol: P.outlinePx,
      sh: P.shadowPx,
      ground,
      burst: toHex(mixRgb(parseHexColor(ground), parseHexColor(HOME.aqua), 0.22)),
      floor: shadeOf(ground, 0.45),
      floatColor: P.floatColor,
    };
    const tv = renderGame(env, st.screen, W, H);
    g.save();
    if (st.mode === 'game') {
      if (tv) g.drawImage(tv, 0, 0, W, H);
      g.scale(W / DESIGN_W, H / DESIGN_H);
      drawFloatTimer(k, st.timer, st.frame);
      drawCommand(k, st.command);
    } else {
      g.scale(W / DESIGN_W, H / DESIGN_H);
      const z = st.stage.zoom;
      const u = (z - 1) / (2.5 - 1);
      g.save();
      g.translate(lerp(SCREEN_CX, DESIGN_W / 2, u), lerp(SCREEN_CY, DESIGN_H / 2, u));
      g.scale(z, z);
      g.translate(-SCREEN_CX, -SCREEN_CY);
      drawBackdrop(k, st);
      drawScreenSet(k, st, tv);
      if (st.stage.stamp) drawStamp(k, st.stage.stamp.result, st.stage.stamp.pop);
      drawWheel(k, st);
      drawHost(k, st);
      drawMarquee(k, st);
      drawLives(k, st);
      drawBadge(k, st);
      g.restore();
      drawConfetti(k, st.stage.confetti);
      drawBanner(k, st.stage.banner);
    }
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return processMedium(rgba, w, h, lastState, fields);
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
      env.cache.length = 0;
      fields.clear();
    },
  };
}
