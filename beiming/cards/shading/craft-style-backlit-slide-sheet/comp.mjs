// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 archive-lighttable 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/archive-lighttable/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/backlit-slide-sheet composite: every pixel is light coming up through a sorting table. Archive pieces are
// procedural maps laid on the glass at true size (a glass plate negative, a lantern slide, a film strip, an
// echo-sounder strip, a telegram); light passes through each according to its material. A magnifier is optics, not
// a picture: inside the glass each pixel maps back to the table through magnification and a radial term, sampled
// per colour channel near the rim. Marks, readings and the catalogue list go on a Canvas 2D layer above, in the
// repo font subsets only.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import {
  AIR_SCALE, CARD_ID, DESK, DURATION_SEC, INDEX_ORDER, INDEX_READING, ITEM, ITEMS, PARAMS_SPEC, PHOTO, REF, SOUNDER,
  evaluate, nearness, rowOfDepth, texelToWorld, worldToTexel,
} from './evaluate.mjs';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- tones (display-referred, 0..1)

const TABLE_TINT = [0.955, 0.967, 0.982];
const AMBIENT = 0.03; // room light when the panel is off
const NEG_TINT = [0.985, 0.945, 0.875]; // warm silver of a developed glass negative
const POS_TINT = [1, 0.992, 0.972];
const CLEAR_GLASS = [0.93, 0.946, 0.94];
const PAPER_TONE = [0.93, 0.885, 0.795];
const FILM_TINT = [0.9, 0.925, 0.93];
const SLIDE_TINT = [0.99, 0.985, 0.968];
const FRONT_WARM = [1, 0.68, 0.42];
const FRINGE = 0.1; // per-channel spread of the radial term

export const INK = '#16181B';
export const INK_SOFT = 'rgba(22,24,27,0.62)';
export const PAPER_W = '#F6F5F1';
export const PAPER_SOFT = 'rgba(246,245,241,0.72)';
export const CAPTION_BG = 'rgba(13,14,16,0.76)';

/** Transmission of a glass negative for positive value p: dense where the scene was bright. */
export const negativeT = (p) => 0.03 + 0.9 * Math.pow(clamp(1 - p, 0, 1), 1.3);
/** The same plate printed positive (inside the developed lens). */
export const positiveT = (p) => 0.045 + 0.95 * clamp(p, 0, 1);

// ---------------------------------------------------------------- raster helpers (build time)

function sheet(w, h, fill = 0) {
  const d = new Float32Array(w * h);
  if (fill) d.fill(fill);
  return { w, h, d };
}

// Coverage iterators: fn(index, coverage 0..1).
function eachPen(s, x0, y0, x1, y1, width, fn) {
  const r = width / 2 + 1;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - r));
  const xb = Math.min(s.w - 1, Math.ceil(Math.max(x0, x1) + r));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - r));
  const yb = Math.min(s.h - 1, Math.ceil(Math.max(y0, y1) + r));
  const ex = x1 - x0;
  const ey = y1 - y0;
  const len2 = ex * ex + ey * ey || 1e-9;
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5 - x0;
      const py = y + 0.5 - y0;
      const k = clamp((px * ex + py * ey) / len2, 0, 1);
      const dx = px - ex * k;
      const dy = py - ey * k;
      const cov = clamp(width / 2 + 0.5 - Math.sqrt(dx * dx + dy * dy), 0, 1);
      if (cov > 0) fn(y * s.w + x, cov);
    }
  }
}

function insidePoly(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function eachPoly(s, pts, fn, ss = 3) {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const xa = Math.max(0, Math.floor(Math.min(...xs)));
  const xb = Math.min(s.w - 1, Math.ceil(Math.max(...xs)));
  const ya = Math.max(0, Math.floor(Math.min(...ys)));
  const yb = Math.min(s.h - 1, Math.ceil(Math.max(...ys)));
  const n = ss * ss;
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      let hit = 0;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) if (insidePoly(pts, x + (i + 0.5) / ss, y + (j + 0.5) / ss)) hit++;
      if (hit) fn(y * s.w + x, hit / n);
    }
  }
}

function eachRing(s, cx, cy, r, width, fn) {
  const o = r + width;
  for (let y = Math.max(0, Math.floor(cy - o)); y <= Math.min(s.h - 1, Math.ceil(cy + o)); y++) {
    for (let x = Math.max(0, Math.floor(cx - o)); x <= Math.min(s.w - 1, Math.ceil(cx + o)); x++) {
      const d = Math.abs(Math.hypot(x + 0.5 - cx, y + 0.5 - cy) - r);
      const cov = clamp(width / 2 + 0.5 - d, 0, 1);
      if (cov > 0) fn(y * s.w + x, cov);
    }
  }
}

function eachDisc(s, cx, cy, r, soft, fn) {
  const o = r + soft + 1;
  for (let y = Math.max(0, Math.floor(cy - o)); y <= Math.min(s.h - 1, Math.ceil(cy + o)); y++) {
    for (let x = Math.max(0, Math.floor(cx - o)); x <= Math.min(s.w - 1, Math.ceil(cx + o)); x++) {
      const cov = smoothstep(r + soft, r - soft, Math.hypot(x + 0.5 - cx, y + 0.5 - cy));
      if (cov > 0) fn(y * s.w + x, cov);
    }
  }
}

const raise = (s, v) => (i, c) => { const x = v * c; if (x > s.d[i]) s.d[i] = x; };
const toward = (s, v) => (i, c) => { s.d[i] += (v - s.d[i]) * c; };
const lower = (s, v) => (i, c) => { const x = s.d[i] + (v - s.d[i]) * c; if (x < s.d[i]) s.d[i] = x; };
const overPremul = (lum, alpha, v) => (i, c) => { lum.d[i] = v * c + lum.d[i] * (1 - c); alpha.d[i] = c + alpha.d[i] * (1 - c); };

// Utility seven-segment numerals, the way chart recorders and plate numbers were printed or scratched.
const SEGMENTS = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcfgd' };
const SEG_ENDS = { a: [0, 0, 1, 0], b: [1, 0, 1, 0.5], c: [1, 0.5, 1, 1], d: [0, 1, 1, 1], e: [0, 0.5, 0, 1], f: [0, 0, 0, 0.5], g: [0, 0.5, 1, 0.5] };
function numerals(s, text, x, y, h, lw, fn) {
  const cw = h * 0.5;
  let cx = x;
  for (const ch of text) {
    for (const seg of SEGMENTS[ch] ?? '') {
      const [a, b, c, d] = SEG_ENDS[seg];
      const lean = 0.12 * h;
      eachPen(s, cx + a * cw + lean * (1 - b), y + b * h, cx + c * cw + lean * (1 - d), y + d * h, lw, fn);
    }
    cx += cw * 1.55;
  }
}

// Stand-in type: square glyph cells with a few strokes each, typed unevenly (the document is the artefact, not a font).
function typeRow(s, x0, y0, x1, h, seed, value, { square = true, weight = 1 } = {}) {
  const cw = h * (square ? 1 : 0.6);
  const gap = h * (square ? 0.2 : 0.14);
  const lw = Math.max(1, h * (square ? 0.09 : 0.12) * weight);
  let x = x0;
  let n = 0;
  while (x + cw <= x1) {
    n++;
    if (hash1d(n, seed) < (square ? 0.06 : 0.14)) {
      x += cw * 0.9;
      continue;
    }
    const v = value * (0.78 + 0.28 * hash1d(n * 3 + 7, seed));
    const strokes = 2 + Math.floor(hash1d(n * 5 + 1, seed) * (square ? 4 : 3));
    for (let k = 0; k < strokes; k++) {
      const q = hash1d(n * 41 + k * 7, seed);
      const a = hash1d(n * 41 + k * 7 + 1, seed);
      const b = hash1d(n * 41 + k * 7 + 2, seed);
      if (q < 0.42) {
        const yy = y0 + h * (0.1 + 0.8 * a);
        eachPen(s, x + cw * 0.06, yy, x + cw * (0.3 + 0.66 * b), yy, lw, raise(s, v));
      } else if (q < 0.78) {
        const xx = x + cw * (0.1 + 0.8 * a);
        eachPen(s, xx, y0 + h * 0.06, xx, y0 + h * (0.35 + 0.6 * b), lw, raise(s, v));
      } else {
        eachPen(s, x + cw * 0.9 * a, y0 + h * 0.08, x + cw * (0.1 + 0.85 * b), y0 + h * 0.94, lw, raise(s, v));
      }
    }
    x += cw + gap;
  }
}

// Pencil hand: a wandering line with pen lifts between words.
function scrawl(s, x0, y0, len, h, seed, value, width = 2) {
  const p1 = hash1d(1, seed) * 6.283;
  const p2 = hash1d(2, seed) * 6.283;
  let px = x0;
  let py = y0;
  for (let x = 2.5; x <= len; x += 2.5) {
    const lift = hash1d(Math.floor(x / 27), seed) < 0.2;
    const nx = x0 + x;
    const ny = y0 + h * (0.45 * Math.sin(x * 0.23 + p1) + 0.3 * Math.sin(x * 0.63 + p2) + 0.2 * Math.sin(x * 0.09));
    if (!lift) eachPen(s, px, py, nx, ny, width, raise(s, value));
    px = nx;
    py = ny;
  }
}

function boxBlur(s, r) {
  const { w, h } = s;
  const tmp = new Float32Array(w * h);
  const k = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += s.d[y * w + clamp(x + i, 0, w - 1)];
      tmp[y * w + x] = acc * k;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += tmp[clamp(y + i, 0, h - 1) * w + x];
      s.d[y * w + x] = acc * k;
    }
  }
}

/** Mip chain (2x2 box) so the pulled-back table does not shimmer. */
function texture(s) {
  const levels = [{ w: s.w, h: s.h, d: s.d }];
  for (;;) {
    const p = levels[levels.length - 1];
    if (p.w < 16 || p.h < 16) break;
    const w = p.w >> 1;
    const h = p.h >> 1;
    const d = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const r0 = 2 * y * p.w;
      const r1 = r0 + p.w;
      for (let x = 0; x < w; x++) d[y * w + x] = 0.25 * (p.d[r0 + 2 * x] + p.d[r0 + 2 * x + 1] + p.d[r1 + 2 * x] + p.d[r1 + 2 * x + 1]);
    }
    levels.push({ w, h, d });
  }
  return { w: s.w, h: s.h, levels };
}

function tap(L, x, y) {
  x -= 0.5;
  y -= 0.5;
  let x0 = Math.floor(x);
  let y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  const wm = L.w - 1;
  const hm = L.h - 1;
  if (x0 < 0) x0 = 0; else if (x0 > wm) x0 = wm;
  if (x1 < 0) x1 = 0; else if (x1 > wm) x1 = wm;
  if (y0 < 0) y0 = 0; else if (y0 > hm) y0 = hm;
  if (y1 < 0) y1 = 0; else if (y1 > hm) y1 = hm;
  const d = L.d;
  const r0 = y0 * L.w;
  const r1 = y1 * L.w;
  const a = d[r0 + x0] + (d[r0 + x1] - d[r0 + x0]) * fx;
  const b = d[r1 + x0] + (d[r1 + x1] - d[r1 + x0]) * fx;
  return a + (b - a) * fy;
}

function read(tex, u, v, lod) {
  if (lod <= 0.02) return tap(tex.levels[0], u, v);
  const top = tex.levels.length - 1;
  const l = lod > top ? top : lod;
  const l0 = Math.floor(l);
  const f = l - l0;
  const k = 1 / (1 << l0);
  const a = tap(tex.levels[l0], u * k, v * k);
  if (f < 0.02 || l0 >= top) return a;
  return a + (tap(tex.levels[l0 + 1], u * k * 0.5, v * k * 0.5) - a) * f;
}

// ---------------------------------------------------------------- the archive (built once, deterministic)

function buildPlate() {
  const [W, H] = ITEM.plate.size;
  const HZ = PHOTO.horizon;
  const back = sheet(W, H);
  for (let v = 0; v < H; v++) {
    const s = v / HZ;
    const n = v < HZ ? 0 : (v - HZ) / (H - HZ);
    for (let u = 0; u < W; u++) {
      let p;
      if (v < HZ) {
        const cloud = fbm2d(u / 310, v / 62, { octaves: 4, seed: 11 });
        const du = u - 1090;
        const dv = v - (HZ - 60);
        p = 0.68 + 0.2 * s ** 1.6 + 0.16 * Math.exp(-(du * du + dv * dv) / 57800)
          + 0.05 * Math.exp(-(du * du) / 352800 - ((v - HZ + 18) ** 2) / 7200) + (cloud - 0.5) * (0.13 - 0.05 * s);
      } else {
        const fu = 1 / (14 + 150 * n);
        const fv = 1 / (2.6 + 30 * n);
        const wv = 0.64 * valueNoise2d(u * fu, v * fv, 21) + 0.36 * valueNoise2d(u * fu * 2.3 + 7.1, v * fv * 2.1, 22);
        p = 0.8 - 0.4 * n ** 0.75 + (wv - 0.5) * (0.12 + 0.2 * n);
        p += smoothstep(0.58, 0.8, wv) * Math.exp(-(((u - 1090) / (48 + 260 * n)) ** 2)) * 0.34 * (1 - 0.55 * n);
        // Fine ripple: what the magnifier finds that the eye at arm's length does not.
        p += (valueNoise2d(u / (2.6 + 16 * n), v / (1.1 + 4.5 * n), 23) - 0.5) * (0.07 + 0.05 * n);
      }
      // Silver grain of the emulsion, one value per texel.
      back.d[v * W + u] = p + (hash2d(u, v, 24) - 0.5) * 0.035;
    }
  }
  // A low headland with a light-tower on the left of the horizon: the harbour mouth.
  for (let u = 0; u < 640; u++) {
    const hgt = (16 + 30 * fbm2d(u / 95, 3.3, { octaves: 3, seed: 31 })) * smoothstep(640, 380, u);
    for (let v = Math.floor(HZ - hgt); v <= HZ; v++) {
      const i = v * W + u;
      back.d[i] += (0.43 + 0.05 * valueNoise2d(u / 7, v / 5, 32) - back.d[i]) * clamp(HZ - hgt - v + 1, 0, 1 + 0.85);
      back.d[i] = Math.min(back.d[i], 0.5);
    }
  }
  const towerTop = HZ - 64;
  eachPen(back, 232, HZ - 30, 232, towerTop, 4, lower(back, 0.34));
  eachDisc(back, 232, towerTop - 3, 4, 1, lower(back, 0.3));
  // Gulls.
  for (let k = 0; k < 7; k++) {
    const x = 260 + 1050 * hash1d(k, 51);
    const y = 120 + 230 * hash1d(k, 52);
    const sz = 6 + 9 * hash1d(k, 53);
    eachPen(back, x - sz, y - sz * 0.35, x, y, 1.8, lower(back, 0.36));
    eachPen(back, x, y, x + sz, y - sz * 0.45, 1.8, lower(back, 0.36));
  }
  // The boat's reflection: broken dark streaks under the hull.
  for (let k = 0; k < 9; k++) {
    const y = PHOTO.boat.waterline + 4 + k * 5.5 + 2 * hash1d(k, 60);
    const reach = 150 * (1 - k / 11);
    for (let j = 0; j < 4; j++) {
      if (hash1d(k * 8 + j, 63) < 0.3) continue;
      const x = 560 + reach * hash1d(k * 8 + j, 61) - 10 * k * hash1d(k, 64);
      const len = 8 + 34 * hash1d(k * 8 + j, 62) * (1 - k / 12);
      eachPen(back, x, y + (j % 2), x + len, y + (j % 2), 1.6, lower(back, 0.36 + 0.035 * k));
    }
  }

  // The shape under the surface: a long blunt-headed body, flukes and a fin, soft as if seen through water.
  const S = PHOTO.shape;
  const shape = sheet(S.x1 - S.x0, S.y1 - S.y0);
  const head = 400;
  const root = 1290;
  const yAt = (s) => S.row + 16 * Math.sin(Math.PI * s) - 6;
  for (let v = 0; v < shape.h; v++) {
    for (let u = 0; u < shape.w; u++) {
      const x = u + S.x0;
      const y = v + S.y0;
      if (x < head - 60 || x > root + 10) continue;
      const s = clamp((x - head) / (root - head), 0, 1);
      const th = 84 * Math.sin(Math.PI * Math.min(1, 0.08 + 0.92 * s)) ** 0.55 * (1 - 0.55 * s * s);
      const d = x < head ? Math.hypot(head - x, y - yAt(0)) - th : Math.abs(y - yAt(s)) - th;
      shape.d[v * shape.w + u] = smoothstep(18, -16, d);
    }
  }
  const yr = yAt(1);
  const rel = (pts) => pts.map(([x, y]) => [x - S.x0, y - S.y0]);
  eachPoly(shape, rel([[1270, yr - 6], [1470, yr - 92], [1508, yr - 74], [1330, yr + 2]]), raise(shape, 1), 2);
  eachPoly(shape, rel([[1270, yr + 6], [1460, yr + 84], [1500, yr + 64], [1330, yr - 2]]), raise(shape, 1), 2);
  eachPoly(shape, rel([[640, 905], [792, 1002], [814, 986], [724, 914]]), raise(shape, 1), 2);
  boxBlur(shape, 6);
  boxBlur(shape, 4);
  for (let v = 0; v < shape.h; v++) {
    for (let u = 0; u < shape.w; u++) {
      const i = v * shape.w + u;
      const m = fbm2d((u + S.x0) / 60, (v + S.y0) / 34, { octaves: 3, seed: 71 });
      shape.d[i] = clamp(shape.d[i] * (0.8 + 0.7 * (m - 0.5)), 0, 1) * 0.95;
    }
  }

  // The fishing junk: hull, deckhouse, two masts with battened sails, stays, one figure at the stern.
  const B = PHOTO.boat;
  const yw = B.waterline;
  const bl = sheet(B.x1 - B.x0, B.y1 - B.y0);
  const ba = sheet(B.x1 - B.x0, B.y1 - B.y0);
  const bp = (pts) => pts.map(([x, y]) => [x - B.x0, y - B.y0]);
  const bpen = (x0, y0, x1, y1, w, v) => eachPen(bl, x0 - B.x0, y0 - B.y0, x1 - B.x0, y1 - B.y0, w, overPremul(bl, ba, v));
  eachPoly(bl, bp([[594, yw - 146], [648, yw - 134], [664, yw - 36], [596, yw - 32]]), overPremul(bl, ba, 0.34), 4);
  for (let k = 1; k <= 5; k++) {
    const f = k / 6;
    bpen(595, lerp(yw - 146, yw - 32, f), lerp(648, 664, f), lerp(yw - 134, yw - 36, f), 1.8, 0.16);
  }
  eachPoly(bl, bp([[666, yw - 84], [692, yw - 76], [698, yw - 26], [667, yw - 24]]), overPremul(bl, ba, 0.3), 4);
  for (let k = 1; k <= 2; k++) bpen(667, lerp(yw - 84, yw - 24, k / 3), lerp(692, 698, k / 3), lerp(yw - 76, yw - 26, k / 3), 1.6, 0.16);
  bpen(592, yw - 16, 592, yw - 152, 3.2, 0.1);
  bpen(664, yw - 22, 664, yw - 90, 2.4, 0.1);
  bpen(592, yw - 150, 704, yw - 28, 1, 0.2);
  bpen(592, yw - 150, 526, yw - 22, 1, 0.2);
  eachPoly(bl, bp([[560, yw - 34], [612, yw - 34], [612, yw - 16], [560, yw - 16]]), overPremul(bl, ba, 0.12), 4);
  eachPoly(bl, bp([[524, yw - 20], [560, yw - 16], [640, yw - 16], [706, yw - 28], [692, yw], [540, yw]]), overPremul(bl, ba, 0.08), 4);
  eachDisc(bl, 548 - B.x0, yw - 31 - B.y0, 4.5, 0.8, overPremul(bl, ba, 0.1));
  bpen(548, yw - 28, 548, yw - 18, 4, 0.1);

  // Glass and emulsion: a broken corner (no glass), the emulsion flaking back from the break, a ragged
  // coating margin, scratches, and a plate number scratched into the coating.
  const glass = sheet(W, H, 1);
  const emul = sheet(W, H);
  const cut = [[0, 872]];
  for (let k = 1; k < 16; k++) {
    const f = k / 16;
    cut.push([300 * f + (hash1d(k, 81) - 0.5) * 26, 872 + 278 * f + (hash1d(k, 82) - 0.5) * 26]);
  }
  cut.push([300, 1150], [0, 1150]);
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const dl = u;
      const dr = W - 1 - u;
      const dt = v;
      const db = H - 1 - v;
      const edge = Math.min(dl, dr, dt, db);
      const along = edge === dl || edge === dr ? v : u;
      const side = edge === dl ? 1 : edge === dr ? 2 : edge === dt ? 3 : 4;
      const m = 22 + 18 * valueNoise2d(along / 38, side * 5, 83);
      emul.d[v * W + u] = smoothstep(m - 1.2, m + 1.2, edge);
    }
  }
  eachPoly(glass, cut, toward(glass, 0), 3);
  const flake = cut.map(([x, y], k) => (k === 0 ? [0, 836] : k > 15 ? [x + (k === 16 ? 40 : 0), y] : [x + 22 + 18 * hash1d(k, 84), y - 22 - 18 * hash1d(k, 85)]));
  eachPoly(emul, flake, toward(emul, 0), 2);
  for (let k = 0; k < 4; k++) {
    let x = 200 + 1200 * hash1d(k, 91);
    let y = 120 + 900 * hash1d(k, 92);
    const ang = (hash1d(k, 93) - 0.5) * 1.2;
    for (let j = 0; j < 6; j++) {
      const len = 60 + 80 * hash1d(k * 10 + j, 94);
      const a = ang + (hash1d(k * 10 + j, 95) - 0.5) * 0.2;
      const nx = x + Math.cos(a) * len;
      const ny = y + Math.sin(a) * len;
      eachPen(emul, x, y, nx, ny, 1.4, lower(emul, 0.25));
      x = nx;
      y = ny;
    }
  }
  numerals(emul, '57', 60, 44, 30, 2.6, lower(emul, 0.1));
  numerals(emul, '14', 1470, 1080, 24, 2.2, lower(emul, 0.15));

  return { back: texture(back), shape: texture(shape), boatL: texture(bl), boatA: texture(ba), glass: texture(glass), emul: texture(emul) };
}

function buildSlide() {
  const [W, H] = ITEM.slide.size;
  const sky = sheet(W, H);
  const cx = 280;
  const cy = 286;
  const R = 206;
  const sea = cy + 118;
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const rel = (v - (cy - R)) / (2 * R);
      let p = 0.05 + 0.08 * rel * rel + 0.06 * (fbm2d(u / 80, v / 80, { octaves: 3, seed: 101 }) - 0.5);
      if (v > sea) p = 0.035 + 0.02 * valueNoise2d(u / 30, v / 6, 102);
      p += 0.1 * Math.exp(-(((v - sea) / 3) ** 2));
      sky.d[v * W + u] = p;
    }
  }
  for (let k = 0; k < 240; k++) {
    const x = cx - R + 2 * R * hash1d(k, 111);
    const y = cy - R + 2 * R * hash1d(k, 112);
    if (y > sea - 4) continue;
    const b = 0.25 + 0.75 * hash1d(k, 113) ** 3;
    eachDisc(sky, x, y, 0.5 + 1.6 * b, 0.9, raise(sky, 0.3 + 0.7 * b));
  }
  // Seven bright stars in the north, joined the way a teaching slide draws them.
  const dipper = [[-150, -120], [-92, -108], [-40, -84], [6, -60], [24, -2], [92, 10], [106, -52]].map(([x, y]) => [cx + x, cy + y]);
  for (let k = 0; k < 6; k++) eachPen(sky, ...dipper[k], ...dipper[k + 1], 1.3, raise(sky, 0.34));
  eachPen(sky, ...dipper[6], ...dipper[3], 1.3, raise(sky, 0.34));
  for (const [x, y] of dipper) eachDisc(sky, x, y, 3.4, 1.1, raise(sky, 1));
  const trans = sheet(W, H, 0.012);
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const win = smoothstep(R + 1, R - 1, Math.hypot(u + 0.5 - cx, v + 0.5 - cy));
      const T = 0.02 + 0.95 * clamp(sky.d[v * W + u], 0, 1) ** 1.1;
      trans.d[v * W + u] = lerp(0.012, T, win);
    }
  }
  return { trans: texture(trans) };
}

function frameScene(k, x, y) {
  const hz = k === 1 ? 140 : 150;
  if (y < hz) {
    if (k === 1) return 0.1 + 0.05 * (y / hz);
    return 0.74 - 0.1 * (y / hz) + 0.05 * (fbm2d(x / 90, y / 30, { octaves: 2, seed: 120 + k }) - 0.5);
  }
  const n = (y - hz) / (250 - hz);
  const wv = valueNoise2d(x / (8 + 40 * n), y / (2 + 6 * n), 125 + k);
  if (k === 1) return 0.07 + smoothstep(0.55, 0.8, wv) * 0.6 * Math.exp(-(((x - 300) / (14 + 40 * n)) ** 2));
  return 0.5 - 0.15 * n + (wv - 0.5) * 0.16;
}

function buildStrip() {
  const [W, H] = ITEM.strip.size;
  const trans = sheet(W, H, 0.78);
  const alpha = sheet(W, H, 1);
  for (const y0 of [16, 318]) {
    for (let x = 14; x + 24 < W; x += 50) {
      eachPoly(alpha, [[x, y0 + 3], [x + 3, y0], [x + 21, y0], [x + 24, y0 + 3], [x + 24, y0 + 23], [x + 21, y0 + 26], [x + 3, y0 + 26], [x, y0 + 23]], toward(alpha, 0), 3);
    }
  }
  const FW = 420;
  const FH = 250;
  const shapes = [
    [[[60, 96], [150, 70], [200, 86], [214, 80], [232, 88], [290, 66], [380, 92], [300, 96], [236, 104], [220, 118], [206, 104], [140, 100]]],
    [],
    [[[170, 150], [186, 90], [150, 40], [190, 56], [210, 30], [222, 58], [262, 46], [226, 92], [236, 150]], [[318, 134], [356, 134], [350, 142], [322, 142]]],
  ];
  [30, 490, 950].forEach((fx, k) => {
    const pos = sheet(FW, FH);
    for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) pos.d[y * FW + x] = frameScene(k, x, y);
    if (k === 1) eachDisc(pos, 300, 70, 30, 1.2, raise(pos, 0.95));
    for (const pts of shapes[k]) eachPoly(pos, pts, toward(pos, 0.1), 3);
    if (k === 2) for (let j = 0; j < 40; j++) eachDisc(pos, 160 + 90 * hash1d(j, 131), 130 + 26 * hash1d(j, 132), 1.5 + 3 * hash1d(j, 133), 0.8, raise(pos, 0.9));
    for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) trans.d[(55 + y) * W + fx + x] = 0.04 + 0.8 * Math.pow(clamp(1 - pos.d[y * FW + x], 0, 1), 1.25);
  });
  ['12', '13', '14'].forEach((num, k) => numerals(trans, num, 440 + 460 * k, 300, 11, 1.6, lower(trans, 0.18)));
  return { trans: texture(trans), alpha: texture(alpha) };
}

/** Backlit paper body: fibre mottling, large-scale cloud, edges that glow where the sheet thins. */
function paperBody(W, H, seed) {
  const body = sheet(W, H);
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const fib = fbm2d(u / 9, v / 9, { octaves: 3, seed });
      const cloud = valueNoise2d(u / 120, v / 120, seed + 7);
      const e = Math.min(u, v, W - 1 - u, H - 1 - v);
      const streak = valueNoise2d(u / 24, v / 2.2, seed + 3);
      body.d[v * W + u] = 0.78 + 0.12 * (fib - 0.5) + 0.08 * (cloud - 0.5) + 0.06 * (streak - 0.5) + 0.04 * (hash2d(u, v, seed + 5) - 0.5) + 0.12 * Math.exp(-e / 14);
    }
  }
  return body;
}

function buildSounder() {
  const [W, H] = ITEM.sounder.size;
  const body = paperBody(W, H, 141);
  const ink = sheet(W, H);
  const alpha = sheet(W, H, 1);
  const top = SOUNDER.surfaceRow;
  const rows = (m) => rowOfDepth(m);
  eachPen(ink, 6, 30, W - 6, 30, 1.6, raise(ink, 0.55));
  eachPen(ink, 6, 532, W - 6, 532, 1.6, raise(ink, 0.55));
  for (let m = 0; rows(m) <= 520; m += 100) eachPen(ink, 48, rows(m), W - 8, rows(m), 1.1, raise(ink, m % 500 === 0 ? 0.28 : 0.16));
  for (let m = 0; rows(m) <= 520; m += 200) numerals(ink, String(m), 8, rows(m) - 5, 10, 1.3, raise(ink, 0.6));
  for (let x = 60; x < W - 10; x += 160) {
    eachPen(ink, x, 32, x, 58, 1.2, raise(ink, 0.4));
    for (let y = 72; y < 520; y += 9) eachPen(ink, x, y, x, y + 3, 1, raise(ink, 0.09));
  }
  typeRow(ink, 60, 8, 520, 16, 147, 0.7);
  numerals(ink, '0614', 1780, 9, 14, 1.8, raise(ink, 0.7));
  // The stylus: transmit line, seabed with its burn tail, a scattering layer, small fish, and the big echo.
  for (let x = 48; x < W - 6; x += 2) {
    const g = 0.78 + 0.22 * hash1d(x, 151);
    eachPen(ink, x, top - 3 + 2 * (hash1d(x, 152) - 0.5), x + 2, top + 4, 3 + 3 * hash1d(x, 153), raise(ink, 0.92 * g));
    const yb = rows(1330 + 55 * Math.sin(x / 290) + 140 * (fbm2d(x / 180, 1.7, { octaves: 3, seed: 154 }) - 0.5));
    for (let y = Math.floor(yb); y < Math.min(H - 30, yb + 52); y++) {
      const dd = y - yb;
      const v = dd < 12 ? 0.9 : 0.55 * Math.exp(-(dd - 12) / 16);
      const i = y * W + x;
      const val = v * (0.7 + 0.3 * hash2d(x, y, 155));
      if (val > ink.d[i]) ink.d[i] = val;
      if (val > ink.d[i + 1]) ink.d[i + 1] = val;
    }
    const sc = rows(430) + 7 * Math.sin(x / 210);
    for (let y = Math.floor(sc - 9); y < sc + 9; y++) {
      const val = 0.26 * hash2d(x, y, 156) ** 3 * (1 - Math.abs(y - sc) / 9);
      const i = y * W + x;
      if (val > ink.d[i]) ink.d[i] = val;
    }
  }
  // Stylus speckle over the whole record (surface clutter, plankton, noise).
  for (let y = top + 8; y < 520; y++) {
    for (let x = 50; x < W - 8; x++) {
      const q = hash2d(x, y, 158);
      if (q > 0.993) {
        const i = y * W + x;
        const val = 0.2 + 0.4 * (q - 0.993) / 0.007;
        if (val > ink.d[i]) ink.d[i] = val;
      }
    }
  }
  for (let k = 0; k < 14; k++) {
    const x = 120 + 1760 * hash1d(k, 161);
    if (Math.abs(x - SOUNDER.echo.xc) < 420) continue;
    const y = rows(300 + 800 * hash1d(k, 162));
    const len = 18 + 22 * hash1d(k, 163);
    for (let j = 0; j < len; j += 2) {
      const s = (j / len) * 2 - 1;
      eachPen(ink, x + j, y + 4 * s * s, x + j + 2, y + 4 * s * s, 3, raise(ink, 0.62));
    }
  }
  const E = SOUNDER.echo;
  const half = (E.x1 - E.x0) / 2;
  for (let x = E.x0; x <= E.x1; x++) {
    const s = (x - E.xc) / half;
    const yc = rows(E.depthM) + 70 * s * s;
    const th = 16 * (1 - 0.5 * s * s);
    for (let y = Math.floor(yc - th / 2); y < yc + th / 2 + 26 * (1 - s * s); y++) {
      const inner = y < yc + th / 2;
      const val = (inner ? 0.88 : 0.36 * fbm2d(x / 9, y / 5, { octaves: 2, seed: 171 }) * (1 - (y - yc - th / 2) / (26 * (1 - s * s) + 1))) * (0.74 + 0.26 * hash2d(x, y, 172));
      const i = y * W + x;
      if (val > ink.d[i]) ink.d[i] = val;
    }
  }
  scrawl(ink, 1600, 248, 150, 9, 181, 0.32, 2);
  eachPen(ink, 1600, 266, 1740, 262, 1.6, raise(ink, 0.3));
  // A cup ring and a torn end.
  eachRing(body, 1720, 170, 70, 7, toward(body, 0.62));
  eachDisc(body, 1720, 170, 66, 4, (i, c) => { body.d[i] *= 1 - 0.05 * c; });
  const tear = [[W + 2, 180]];
  for (let k = 1; k < 10; k++) tear.push([W - 4 - 22 * hash1d(k, 191), 180 + 13 * k]);
  tear.push([W + 2, 320]);
  eachPoly(alpha, tear, toward(alpha, 0), 3);
  return { body: texture(body), ink: texture(ink), alpha: texture(alpha) };
}

function buildCable() {
  const [W, H] = ITEM.cable.size;
  const body = paperBody(W, H, 201);
  const ink = sheet(W, H);
  const alpha = sheet(W, H, 1);
  typeRow(ink, 70, 52, 640, 42, 203, 0.86, { weight: 1.5 });
  numerals(ink, '1957', 820, 60, 30, 3, raise(ink, 0.7));
  for (let k = 0; k < 4; k++) {
    const y = 150 + 42 * k;
    eachPen(ink, 60, y, W - 60, y, 1.4, raise(ink, 0.35));
    typeRow(ink, 64, y - 16, 190, 12, 205 + k, 0.5);
  }
  // Three pasted tape strips (thicker paper, so darker against the light), typed.
  for (let k = 0; k < 3; k++) {
    const y = 330 + 58 * k;
    const x1 = 70 + 560 + 300 * hash1d(k, 207);
    eachPoly(body, [[64, y - 4], [x1, y - 6], [x1 + 2, y + 34], [66, y + 36]], (i, c) => { body.d[i] *= 1 - 0.16 * c; }, 2);
    typeRow(ink, 80, y + 6, x1 - 16, 20, 211 + k, 0.86);
  }
  for (let k = 0; k < 4; k++) typeRow(ink, 70, 560 + 30 * k, 560 + 200 * hash1d(k, 215), 13, 216 + k, 0.62, { square: false });
  // Office stamp, pencil notes, a signature.
  eachRing(ink, 880, 640, 92, 7, (i, c) => { const v = 0.55 * c * (0.55 + 0.45 * hash2d(i % W, Math.floor(i / W), 221)); if (v > ink.d[i]) ink.d[i] = v; });
  eachRing(ink, 880, 640, 70, 3, raise(ink, 0.45));
  numerals(ink, '570615', 812, 628, 20, 2.4, raise(ink, 0.5));
  scrawl(ink, 120, 740, 300, 10, 225, 0.34, 2);
  scrawl(ink, 640, 790, 220, 14, 226, 0.5, 2.6);
  // Fold crease across the middle; a dog-eared corner folded over (double paper reads darker).
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const i = v * W + u;
      body.d[i] *= (1 - 0.14 * Math.exp(-(((v - 430) / 2.2) ** 2))) * (v > 430 ? 1.02 : 1);
      const ear = W - 1 - u + v;
      if (ear < 64) alpha.d[i] = 0;
      else if (ear < 128 && v < 64 && W - 1 - u < 64) body.d[i] *= 0.74;
    }
  }
  return { body: texture(body), ink: texture(ink), alpha: texture(alpha) };
}

const DIFF_CELL = 24;
function buildDiffuser() {
  const w = Math.ceil((DESK.x1 - DESK.x0) / DIFF_CELL) + 2;
  const h = Math.ceil((DESK.y1 - DESK.y0) / DIFF_CELL) + 2;
  const s = sheet(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s.d[y * w + x] = 0.018 * (fbm2d(x / 3.5, y / 3.5, { octaves: 3, seed: 231 }) - 0.5) + 0.008 * (valueNoise2d(x / 40, y / 40, 232) - 0.5);
  return texture(s);
}

let ARCHIVE = null;
/** Lazily build the archive maps once per process (pure function of constants). */
export function archive() {
  if (!ARCHIVE) {
    ARCHIVE = Object.freeze({
      plate: buildPlate(),
      slide: buildSlide(),
      strip: buildStrip(),
      sounder: buildSounder(),
      cable: buildCable(),
      diffuser: buildDiffuser(),
    });
  }
  return ARCHIVE;
}

// ---------------------------------------------------------------- shading a world point

const PREP = ITEMS.map((it) => {
  const a = -it.rotDeg * DEG;
  const corners = [[0, 0], [it.size[0], 0], [0, it.size[1]], [it.size[0], it.size[1]]].map(([u, v]) => texelToWorld(it, u, v));
  return {
    id: it.id,
    cx: it.c[0],
    cy: it.c[1],
    ca: Math.cos(a),
    sa: Math.sin(a),
    ik: 1 / it.k,
    w: it.size[0],
    h: it.size[1],
    bx0: Math.min(...corners.map((p) => p[0])),
    bx1: Math.max(...corners.map((p) => p[0])),
    by0: Math.min(...corners.map((p) => p[1])),
    by1: Math.max(...corners.map((p) => p[1])),
  };
});
const NEAR_SHAPE = nearness(PHOTO.shape.row);
const NEAR_BOAT = nearness(PHOTO.boat.waterline);
const PANEL_CX = (DESK.x0 + DESK.x1) / 2;
const PANEL_CY = (DESK.y0 + DESK.y1) / 2;
const PANEL_HW = (DESK.x1 - DESK.x0) / 2;
const PANEL_HH = (DESK.y1 - DESK.y0) / 2;

/** Positive value of the plate photograph at flat texel (u, v), with optional per-layer offsets (photo space). */
function plateComposite(A, ub, vb, uk, vk, uf, vf, lod) {
  let p = read(A.back, ub, vb, lod);
  const S = PHOTO.shape;
  const ks = uk - S.x0;
  const kt = vk - S.y0;
  if (ks > 0 && kt > 0 && ks < S.x1 - S.x0 && kt < S.y1 - S.y0) p *= 1 - 0.62 * read(A.shape, ks, kt, lod);
  const B = PHOTO.boat;
  const fs = uf - B.x0;
  const ft = vf - B.y0;
  if (fs > 0 && ft > 0 && fs < B.x1 - B.x0 && ft < B.y1 - B.y0) {
    const a = read(A.boatA, fs, ft, lod);
    if (a > 0.001) p = p * (1 - a) + read(A.boatL, fs, ft, lod);
  }
  return p;
}

/** The plate's positive (exported for tests: what the developed glass should show). */
export function platePositiveAt(u, v) {
  return plateComposite(archive().plate, u, v, u, v, u, v, 0);
}

function plateLum(A, u, v, look) {
  const ph = look.photo;
  if (!ph || ph.enter <= 0.0005) return plateComposite(A, u, v, u, v, u, v, look.lod);
  const E = ph.enter;
  const nf = ph.focusN;
  const dz = ph.dolly * E;
  const shx = ph.shift[0] * E;
  const shy = ph.shift[1] * E;
  const fu = look.focusU;
  const fv = look.focusV;
  // Ground plane (sea and sky): flat point -> source point, solved by fixed-point steps (near-ness depends on the row).
  let us = u;
  let vs = v;
  for (let k = 0; k < 3; k++) {
    const n = nearness(vs) - nf;
    const sc = 1 + dz * n;
    us = fu + (u - fu - shx * n) / sc;
    vs = fv + (v - fv - shy * n) / sc;
  }
  const nk = NEAR_SHAPE - nf;
  const sk = 1 + dz * nk;
  const uk = fu + (u - fu - shx * nk) / sk - ph.shapeDrift[0] * E;
  const vk = fv + (v - fv - shy * nk) / sk - ph.shapeDrift[1] * E;
  const nb = NEAR_BOAT - nf;
  const sb = 1 + dz * nb;
  const ub = fu + (u - fu - shx * nb) / sb - ph.boatDrift[0] * E;
  const vb = fv + (v - fv - shy * nb) / sb - ph.boatDrift[1] * E;
  let p = plateComposite(A, us, vs, uk, vk, ub, vb, look.lod);
  if (vs > PHOTO.horizon) p += E * 0.045 * (valueNoise2d(us / 36 - look.t * 0.9, vs / 8 + look.t * 0.2, 9) - 0.5) * smoothstep(0, 0.06, nearness(vs));
  return p;
}

function lightAt(A, wx, wy, look) {
  const nx = (wx - PANEL_CX) / PANEL_HW;
  const ny = (wy - PANEL_CY) / PANEL_HH;
  const diff = read(A.diffuser, (wx - DESK.x0) / DIFF_CELL, (wy - DESK.y0) / DIFF_CELL, 0);
  const edge = Math.min(wx - DESK.x0, DESK.x1 - wx, wy - DESK.y0, DESK.y1 - wy);
  const fall = (1 - 0.1 * (nx * nx + ny * ny)) * (0.9 + 0.1 * smoothstep(0, 160, edge));
  return AMBIENT + (look.glow * fall * (1 + diff) - AMBIENT) * look.lamp;
}

function rimOrDesk(wx, wy, look, out) {
  const ox = Math.max(DESK.x0 - wx, 0, wx - DESK.x1);
  const oy = Math.max(DESK.y0 - wy, 0, wy - DESK.y1);
  const d = Math.max(ox, oy);
  if (d < DESK.rim) {
    const along = ox > oy ? wy : wx;
    const across = ox > oy ? wx : wy;
    const t = d / DESK.rim;
    const brush = valueNoise2d(along * 0.004, across * 0.9, 41);
    const v = (0.27 + 0.07 * brush) * (0.72 + 0.28 * smoothstep(0, 0.3, t)) + 0.09 * Math.exp(-(((t - 0.9) / 0.05) ** 2));
    const k = v * (0.55 + 0.45 * look.lamp);
    out[0] = k;
    out[1] = k * 1.01;
    out[2] = k * 1.03;
    return;
  }
  const spill = 0.05 * look.lamp * Math.exp(-(Math.hypot(ox, oy) - DESK.rim) / 240);
  const v = 0.042 + 0.012 * valueNoise2d(wx / 300, wy / 300, 43) + spill;
  out[0] = v * 0.95;
  out[1] = v * 0.98;
  out[2] = v * 1.05;
}

function dustAt(wx, wy) {
  let k = 0;
  const c1 = 46;
  let gx = Math.floor(wx / c1);
  let gy = Math.floor(wy / c1);
  if (hash2d(gx, gy, 71) > 0.958) {
    const ox = (gx + 0.2 + 0.6 * hash2d(gx, gy, 72)) * c1;
    const oy = (gy + 0.2 + 0.6 * hash2d(gx, gy, 74)) * c1;
    const r = 1.2 + 3.5 * hash2d(gx, gy, 73);
    k = smoothstep(r + 0.8, r * 0.4, Math.hypot(wx - ox, wy - oy)) * 0.5;
  }
  const c2 = 15;
  gx = Math.floor(wx / c2);
  gy = Math.floor(wy / c2);
  if (hash2d(gx, gy, 75) > 0.976) {
    const ox = (gx + 0.5) * c2;
    const oy = (gy + 0.5) * c2;
    const r = 0.6 + hash2d(gx, gy, 76);
    k = Math.max(k, smoothstep(r + 0.6, r * 0.3, Math.hypot(wx - ox, wy - oy)) * 0.35);
  }
  return k;
}

const SCR = [0, 0, 0];

/**
 * Colour of the table at world point (wx, wy) as seen through `look` (outer camera, or the inside of the magnifier).
 * Writes linear-ish display values into out[0..2].
 */
export function shadeWorld(wx, wy, look, out) {
  if (wx < DESK.x0 || wx > DESK.x1 || wy < DESK.y0 || wy > DESK.y1) {
    rimOrDesk(wx, wy, look, out);
    return;
  }
  const A = archive();
  const L = lightAt(A, wx, wy, look);
  let r = L * TABLE_TINT[0];
  let g = L * TABLE_TINT[1];
  let b = L * TABLE_TINT[2];
  const ppt = look.ppt;
  const lod = look.lod;
  for (let n = 0; n < PREP.length; n++) {
    const P = PREP[n];
    if (wx < P.bx0 || wx > P.bx1 || wy < P.by0 || wy > P.by1) continue;
    const dx = wx - P.cx;
    const dy = wy - P.cy;
    const u = (dx * P.ca - dy * P.sa) * P.ik + P.w / 2;
    const v = (dx * P.sa + dy * P.ca) * P.ik + P.h / 2;
    if (u < 0 || v < 0 || u > P.w || v > P.h) continue;
    const edgePx = Math.min(u, v, P.w - u, P.h - v) * ppt;
    const cover = edgePx + 0.5 > 1 ? 1 : edgePx + 0.5;
    const rimLine = 1 - 0.45 * Math.exp(-edgePx * edgePx * 0.5);
    let cr;
    let cg;
    let cb;
    let a;
    switch (P.id) {
      case 'plate': {
        const M = A.plate;
        a = read(M.glass, u, v, lod) * cover;
        if (a <= 0.002) continue;
        const e = read(M.emul, u, v, lod);
        const p = plateLum(M, u, v, look);
        const T = negativeT(p);
        const dev = look.develop;
        const pos = positiveT(p);
        const ir = T * NEG_TINT[0] + (pos * POS_TINT[0] - T * NEG_TINT[0]) * dev;
        const ig = T * NEG_TINT[1] + (pos * POS_TINT[1] - T * NEG_TINT[1]) * dev;
        const ib = T * NEG_TINT[2] + (pos * POS_TINT[2] - T * NEG_TINT[2]) * dev;
        const line = rimLine * (1 - 2 * a * (1 - a) * (cover > 0.99 ? 1 : 0));
        cr = L * (CLEAR_GLASS[0] + (ir - CLEAR_GLASS[0]) * e) * line;
        cg = L * (CLEAR_GLASS[1] + (ig - CLEAR_GLASS[1]) * e) * line;
        cb = L * (CLEAR_GLASS[2] + (ib - CLEAR_GLASS[2]) * e) * line;
        break;
      }
      case 'slide': {
        a = cover;
        const T = read(A.slide.trans, u, v, lod) * rimLine;
        cr = L * T * SLIDE_TINT[0];
        cg = L * T * SLIDE_TINT[1];
        cb = L * T * SLIDE_TINT[2];
        break;
      }
      case 'strip': {
        a = read(A.strip.alpha, u, v, lod) * cover;
        if (a <= 0.002) continue;
        const T = read(A.strip.trans, u, v, lod) * rimLine;
        cr = L * T * FILM_TINT[0];
        cg = L * T * FILM_TINT[1];
        cb = L * T * FILM_TINT[2];
        break;
      }
      default: {
        const M = P.id === 'sounder' ? A.sounder : A.cable;
        a = read(M.alpha, u, v, lod) * cover;
        if (a <= 0.002) continue;
        const body = read(M.body, u, v, lod);
        let ink = read(M.ink, u, v, lod);
        let lift = 1;
        if (look.band && P.id === 'sounder') {
          const [x0, y0, x1, y1] = SOUNDER.band;
          const reach = x0 + (x1 - x0) * look.band.lit;
          const inBand = smoothstep(x0 - 24, x0 + 6, u) * smoothstep(reach + 30, reach - 10, u) * smoothstep(y0 - 6, y0 + 2, v) * smoothstep(y1 + 6, y1 - 2, v) * (look.band.lit > 0 ? 1 : 0);
          lift = (1 + 0.08 * inBand) * (1 - look.band.dim * (1 - inBand));
          ink = ink * (1 + 0.15 * inBand);
        }
        const k = L * body * lift * (1 - 0.9 * (ink > 1 ? 1 : ink));
        cr = k * PAPER_TONE[0];
        cg = k * PAPER_TONE[1];
        cb = k * PAPER_TONE[2];
      }
    }
    r += (cr - r) * a;
    g += (cg - g) * a;
    b += (cb - b) * a;
  }
  const dust = dustAt(wx, wy) * (look.interior ? 1 - look.enter : 0.85);
  out[0] = r * (1 - dust);
  out[1] = g * (1 - dust);
  out[2] = b * (1 - dust);
}

// ---------------------------------------------------------------- the magnifier body

/** Black metal ring between the glass and the skirt; u in 0..1 across it, (nx, ny) outward normal. */
function ringShade(nx, ny, u, out) {
  const face = Math.max(0, -0.6 * nx - 0.8 * ny);
  const ridge = 0.85 * Math.exp(-(((u - 0.22) / 0.1) ** 2)) + 0.45 * Math.exp(-(((u - 0.8) / 0.08) ** 2));
  const v = 0.036 + 0.58 * face ** 4 * ridge + 0.05 * ridge;
  out[0] = v;
  out[1] = v * 1.01;
  out[2] = v * 1.04;
}

/** Clear acrylic skirt: refracted table (already in out), inner shadow, light piped down glowing at its foot. */
function skirtShade(u, lamp, out) {
  const inner = 1 - 0.42 * Math.exp(-((u / 0.07) ** 2));
  const foot = 0.2 * lamp * Math.exp(-(((u - 0.9) / 0.045) ** 2));
  const contact = 1 - 0.3 * Math.exp(-(((u - 1) / 0.02) ** 2));
  for (let c = 0; c < 3; c++) out[c] = ((out[c] * 0.92 + 0.028 * lamp) * inner + foot * (0.97 + 0.015 * c)) * contact;
}

/**
 * Composite the magnifier over a pixel. d = pixel offset from the lens centre (screen px), R = lens radius (px).
 * interior(qx, qy, ch, out) samples the inside view for screen-space offset q (after the radial term);
 * outerAt(sx, sy, out) samples the table at a screen pixel. Writes out[0..2]; returns 1 when inside the glass.
 */
function magnifier(dx, dy, R, lens, interior, outerAt, out) {
  const rho = Math.sqrt(dx * dx + dy * dy) / R;
  const base = SCR;
  outerAt(dx, dy, base);
  const lifted = (lens.air - 1) / AIR_SCALE;
  const sx = dx - 0.1 * R * lifted;
  const sy = dy - 0.14 * R * lifted;
  const rs = Math.sqrt(sx * sx + sy * sy) / R;
  const shade = (0.1 + 0.18 * lifted) * smoothstep(1.62, 1.12, rs) * lens.alpha;
  base[0] *= 1 - shade;
  base[1] *= 1 - shade;
  base[2] *= 1 - shade;
  if (rho >= 1.3) {
    out[0] = base[0];
    out[1] = base[1];
    out[2] = base[2];
    return 0;
  }
  const lc = [0, 0, 0];
  let inside = 0;
  if (rho < 1) {
    inside = 1;
    const k = lens.kappa;
    const r2 = rho * rho;
    if (k * FRINGE * r2 * R > 0.5 && rho > 0.3) {
      for (let c = 0; c < 3; c++) {
        const w = 1 / (1 + k * (1 + (c - 1) * FRINGE) * r2);
        interior(dx * w, dy * w, rho, lc, c);
      }
    } else {
      const w = 1 / (1 + k * r2);
      interior(dx * w, dy * w, rho, lc, -1);
    }
    const dev = lens.develop;
    if (dev > 0 && dev < 1.25) {
      const f = 0.2 * Math.exp(-(((rho - dev) / 0.028) ** 2));
      for (let c = 0; c < 3; c++) lc[c] += FRONT_WARM[c] * f;
    }
    const open = 1 - lens.enter;
    const vig = 1 - 0.26 * smoothstep(0.76, 1, rho) * open;
    const h1 = 0.055 * Math.exp(-((dx / R + 0.4) ** 2 + (dy / R + 0.46) ** 2) * 7) * open;
    const h2 = 0.022 * Math.exp(-((dx / R - 0.44) ** 2 + (dy / R - 0.5) ** 2) * 14) * open;
    for (let c = 0; c < 3; c++) lc[c] = lc[c] * vig + h1 + h2;
  } else if (rho < 1.065) {
    const rr = rho * R;
    ringShade(dx / rr, dy / rr, (rho - 1) / 0.065, lc);
  } else {
    const u = (rho - 1.065) / 0.235;
    const kk = 0.95 + 0.05 * u;
    outerAt(dx * kk, dy * kk, lc);
    skirtShade(u, lens.lamp, lc);
  }
  const a = lens.alpha;
  out[0] = base[0] + (lc[0] - base[0]) * a;
  out[1] = base[1] + (lc[1] - base[1]) * a;
  out[2] = base[2] + (lc[2] - base[2]) * a;
  return inside;
}

// ---------------------------------------------------------------- views (camera and glass mappings)

/** Screen mappings for a state at W x H: table world -> screen, and inside-the-glass world -> screen. */
export function viewOf(st, W, H) {
  const sc = W / REF.w;
  const cam = st.cam;
  const zs = cam.z * sc;
  const cr = Math.cos(cam.roll);
  const sr = Math.sin(cam.roll);
  const mx = W / 2;
  const my = H / 2;
  const w2s = (wx, wy) => {
    const dx = (wx - cam.x) * zs;
    const dy = (wy - cam.y) * zs;
    return [mx + cr * dx - sr * dy, my + sr * dx + cr * dy];
  };
  const s2w = (x, y) => {
    const sx = x - mx;
    const sy = y - my;
    return [cam.x + (cr * sx + sr * sy) / zs, cam.y + (-sr * sx + cr * sy) / zs];
  };
  const lp = st.loupe;
  let lens = null;
  if (lp.on) {
    const [lx, ly] = w2s(lp.wx, lp.wy);
    const R = lp.radius * zs * lp.air;
    const S = lp.scale * sc;
    const it = ITEM[lp.item];
    const [fu, fv] = worldToTexel(it, lp.icx, lp.icy);
    const in2s = (wx, wy) => {
      const dx = (wx - lp.icx) * S;
      const dy = (wy - lp.icy) * S;
      const qx = cr * dx - sr * dy;
      const qy = sr * dx + cr * dy;
      const rq = Math.hypot(qx, qy);
      let rd = rq;
      for (let k = 0; k < 6; k++) rd = rq * (1 + lp.kappa * (rd / R) ** 2);
      const f = rq > 1e-9 ? rd / rq : 1;
      return [lx + qx * f, ly + qy * f];
    };
    const q2w = (qx, qy) => [lp.icx + (cr * qx + sr * qy) / S, lp.icy + (-sr * qx + cr * qy) / S];
    lens = { x: lx, y: ly, R, S, fu, fv, in2s, q2w };
  }
  return { sc, zs, w2s, s2w, lens, mx, my };
}

// ---------------------------------------------------------------- the picture

/** Render the whole picture (no marks) for a state: RGBA bytes W x H. */
export function paintPicture(st, W, H) {
  const p = st.params;
  const view = viewOf(st, W, H);
  const { zs, s2w, lens } = view;
  const lp = st.loupe;
  const outer = { lamp: st.lamp, glow: p.tableGlow, interior: false, develop: 0, photo: null, band: null, lod: Math.max(0, Math.log2(1 / zs)), ppt: zs, t: st.t, enter: 0, focusU: 0, focusV: 0 };
  const inner = lens
    ? { ...outer, interior: true, photo: lp.photo, band: lp.band, lod: Math.max(0, Math.log2(1 / lens.S)), ppt: lens.S, enter: lp.photo ? lp.photo.enter : 0, focusU: lens.fu, focusV: lens.fv }
    : null;
  const lensInfo = lens ? { air: lp.air, alpha: lp.alpha, kappa: lp.kappa, develop: lp.develop, enter: inner.enter, lamp: st.lamp } : null;
  const out = new Uint8ClampedArray(W * H * 4);
  const col = [0, 0, 0];
  const one = [0, 0, 0];
  const seed = st.frame * 7919 + 13;
  let cx = 0;
  let cy = 0;
  const outerAt = (dx, dy, o) => {
    const [wx, wy] = s2w(cx + dx, cy + dy);
    shadeWorld(wx, wy, outer, o);
  };
  const interior = (qx, qy, rho, o, ch) => {
    const [wx, wy] = lens.q2w(qx, qy);
    const dev = lp.develop;
    inner.develop = lp.photo ? (dev >= 1.29 ? 1 : 1 - smoothstep(dev - 0.12, dev, rho)) : 0;
    shadeWorld(wx, wy, inner, one);
    if (ch < 0) {
      o[0] = one[0];
      o[1] = one[1];
      o[2] = one[2];
    } else o[ch] = one[ch];
  };
  const reach = lens ? lens.R * 1.75 + lens.R * 0.2 * ((lp.air - 1) / AIR_SCALE) : 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let inGlass = 0;
      if (lens && Math.abs(px - lens.x) < reach && Math.abs(py - lens.y) < reach) {
        cx = lens.x;
        cy = lens.y;
        inGlass = magnifier(px - lens.x, py - lens.y, lens.R, lensInfo, interior, outerAt, col);
      } else {
        const [wx, wy] = s2w(px, py);
        shadeWorld(wx, wy, outer, col);
      }
      const vx = (px - W / 2) / (0.6 * W);
      const vy = (py - H / 2) / (0.75 * H);
      const f = 1 - 0.085 * (vx * vx + vy * vy);
      const grain = (hash2d(x, y, seed) - 0.5) * 2 * p.grain * (1 + 0.9 * inGlass * (lensInfo ? lensInfo.enter : 0));
      const i = (y * W + x) * 4;
      out[i] = (col[0] * f + grain) * 255 + 0.5;
      out[i + 1] = (col[1] * f + grain) * 255 + 0.5;
      out[i + 2] = (col[2] * f + grain) * 255 + 0.5;
      out[i + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- marks, readings, list

const run = (t, f, px, w, c) => ({ t, f, px, w, c });
const isCjk = (text) => /[⺀-鿿]/.test(text);

/**
 * Everything drawn above the picture, as plain data (positions in px for W x H). Text is a list of runs, each in one
 * font role: sc (the CJK subset), num (digits and a few Latin letters), title (the two title characters).
 */
export function marksFor(st, W, H) {
  const p = st.params;
  const sig = p.signalColor;
  const rv = st.reveal;
  const lp = st.loupe;
  const view = viewOf(st, W, H);
  const { sc: s, zs, w2s, lens } = view;
  const list = [];
  const table = [];
  const glass = [];
  const free = [];

  // Item tags on the table, then flying into the catalogue list.
  const rowX = W - 300 * s;
  const rowY = (i) => 132 * s + i * 52 * s;
  ITEMS.forEach((it, n) => {
    const show = rv.tags[it.id];
    const fly = rv.index[n];
    if (show <= 0 && fly <= 0) return;
    const [tx, ty] = w2s(...texelToWorld(it, 10, -30));
    const rot = it.rotDeg * DEG + st.cam.roll;
    const k = clamp(zs / s / 0.55, 0.42, 1.25) * s;
    const tag = { x: tx, y: ty, rot, sizes: [20 * k, 19 * k, 15 * k] };
    const row = INDEX_ORDER.indexOf(it.id);
    if (fly <= 0) {
      table.push({ k: 'text', x: tag.x, y: tag.y, rot, alpha: show, gap: 8 * k, runs: [run(it.no, 'num', tag.sizes[0], 500, sig), run(it.name, 'sc', tag.sizes[1], 500, INK), run(it.code, 'num', tag.sizes[2], 400, INK_SOFT)] });
      return;
    }
    const sz = [lerp(tag.sizes[0], 18 * s, fly), lerp(tag.sizes[1], 19 * s, fly), lerp(tag.sizes[2], 16 * s, fly)];
    const landed = fly > 0.5;
    const reading = landed ? INDEX_READING[it.id] : it.code;
    free.push({
      k: 'text',
      x: lerp(tag.x, rowX, fly),
      y: lerp(tag.y, rowY(row), fly),
      rot: lerp(rot, 0, fly),
      gap: lerp(8 * k, 12 * s, fly),
      runs: [run(it.no, 'num', sz[0], 500, sig), run(it.name, 'sc', sz[1], 500, landed ? PAPER_W : INK), run(reading, isCjk(reading) ? 'sc' : 'num', sz[2], 400, landed ? PAPER_SOFT : INK_SOFT)],
    });
  });
  const firstRow = Math.max(...rv.index);
  if (firstRow > 0) free.push({ k: 'line', pts: [[rowX, 100 * s], [rowX + 236 * s * firstRow, 100 * s]], lw: 2 * s, c: sig });

  // Item headers (top-left caption plate) while the magnifier is on an item.
  const header = (it, a) => free.push({ k: 'card', x: 24 * s, y: 22 * s, alpha: a, pad: [12 * s, 9 * s], rows: [{ gap: 10 * s, runs: [run(it.no, 'num', 18 * s, 500, sig), run(it.name, 'sc', 18 * s, 500, PAPER_W), run(it.code, 'num', 15 * s, 400, PAPER_SOFT)] }] });
  if (rv.header1 > 0) header(ITEM.plate, rv.header1);
  if (rv.header2 > 0) header(ITEM.sounder, rv.header2);

  if (lens && lp.visit === 0) {
    const plate = ITEM.plate;
    // Crop corners: the frame the photograph will open to.
    if (rv.corners > 0) {
      const [u0, v0, u1, v1] = [170, 320, 1450, 1040];
      const arm = 80;
      for (const [cu, cv, du, dv] of [[u0, v0, 1, 1], [u1, v0, -1, 1], [u0, v1, 1, -1], [u1, v1, -1, -1]]) {
        const pts = [[cu + du * arm, cv], [cu, cv], [cu, cv + dv * arm]].map(([u, v]) => w2s(...texelToWorld(plate, u, v)));
        table.push({ k: 'line', pts, lw: 2.2 * s, c: sig, alpha: rv.corners });
      }
    }
    // Magnification readout on a leader off the rim.
    if (rv.magReadout > 0) {
      const a = -0.72;
      const p0 = [lens.x + 1.33 * lens.R * Math.cos(a), lens.y + 1.33 * lens.R * Math.sin(a)];
      const p1 = [p0[0] + 38 * s, p0[1] - 38 * s];
      const p2 = [p1[0] + 54 * s, p1[1]];
      free.push({ k: 'line', pts: [p0, p1, p2], lw: 1.8 * s, c: sig, alpha: rv.magReadout });
      free.push({ k: 'times', x: p2[0] + 14 * s, y: p1[1], size: 9 * s, lw: 2.2 * s, c: sig, alpha: rv.magReadout });
      free.push({ k: 'text', x: p2[0] + 26 * s, y: p1[1] + 9 * s, alpha: rv.magReadout, runs: [run(p.loupeMag.toFixed(1), 'num', 26 * s, 500, sig)] });
    }
    // In the photograph: ring on the shape, leader up into the sky, the reading.
    if (rv.ring1 > 0 && lp.photo) {
      const ph = lp.photo;
      const E = ph.enter;
      const nk = NEAR_SHAPE - ph.focusN;
      const kk = 1 + ph.dolly * E * nk;
      const [hu, hv] = PHOTO.shape.head;
      const fu = lens.fu + (hu + ph.shapeDrift[0] * E - lens.fu) * kk + ph.shift[0] * E * nk;
      const fv = lens.fv + (hv + ph.shapeDrift[1] * E - lens.fv) * kk + ph.shift[1] * E * nk;
      const [ax, ay] = lens.in2s(...texelToWorld(plate, fu, fv));
      const r = 66 * lens.S * kk;
      const a1 = rv.out1;
      glass.push({ k: 'arc', x: ax, y: ay, r, a0: -Math.PI / 2, sweep: 2 * Math.PI * rv.ring1, lw: 2.4 * s, c: sig, alpha: a1 });
      glass.push({ k: 'dot', x: ax, y: ay, r: 3.5 * s, c: sig, alpha: a1 * rv.ring1 });
      if (rv.label1 > 0) {
        const ly = 96 * s;
        const top = ay - r;
        glass.push({ k: 'line', pts: [[ax, top], [ax, top + (ly - top) * rv.label1]], lw: 1.6 * s, c: sig, alpha: a1 });
        glass.push({ k: 'line', pts: [[ax, ly], [ax - 16 * s * rv.label1, ly]], lw: 1.6 * s, c: sig, alpha: a1 });
        // The reading hangs on a caption plate on the side of the leader away from the boat, legible over sea or sky.
        glass.push({
          k: 'card',
          x: ax - 16 * s,
          y: ly - 24 * s,
          align: 'right',
          alpha: a1 * rv.label1,
          pad: [14 * s, 10 * s],
          rows: [
            { gap: 0, runs: [run('未能识别', 'sc', 30 * s, 500, PAPER_W)] },
            { gap: 10 * s, runs: [run('05:54', 'num', 20 * s, 400, PAPER_W), run(plate.no, 'num', 15 * s, 500, sig), run(plate.code, 'num', 15 * s, 400, PAPER_SOFT)] },
          ],
        });
      }
    }
  }

  if (lens && lp.visit === 1) {
    const it = ITEM.sounder;
    const at = (u, v) => lens.in2s(...texelToWorld(it, u, v));
    const a2 = rv.out2;
    if (rv.underline > 0) {
      const [x0, , x1, y1] = SOUNDER.band;
      const pts = [];
      const end = x0 + (x1 - x0) * rv.underline;
      for (let u = x0; u < end; u += 24) pts.push(at(u, y1 + 4));
      pts.push(at(end, y1 + 4));
      glass.push({ k: 'line', pts, lw: 2.4 * s, c: sig, alpha: a2 });
    }
    if (rv.gauge > 0) {
      const gx = SOUNDER.gaugeX;
      const top = SOUNDER.surfaceRow;
      const tip = rowOfDepth(rv.gaugeDepth);
      const pts = [];
      for (let v = top; v < tip; v += 16) pts.push(at(gx, v));
      pts.push(at(gx, tip));
      glass.push({ k: 'line', pts: [at(gx - 14, top), at(gx + 14, top)], lw: 2.2 * s, c: sig, alpha: a2 });
      glass.push({ k: 'line', pts, lw: 2.6 * s, c: sig, alpha: a2 });
      for (let m = SOUNDER.tickM; m <= rv.gaugeDepth; m += SOUNDER.tickM) {
        const v = rowOfDepth(m);
        glass.push({ k: 'line', pts: [at(gx - 16, v), at(gx, v)], lw: 1.8 * s, c: sig, alpha: a2 });
        if (m % 200 === 0) {
          const [lx, ly] = at(gx - 22, v);
          glass.push({ k: 'text', x: lx, y: ly + 5 * s, align: 'right', alpha: a2, runs: [run(String(m), 'num', 14 * s, 500, INK)] });
        }
      }
      const [tx, ty] = at(gx, tip);
      glass.push({ k: 'dot', x: tx, y: ty, r: 4 * s, c: sig, alpha: a2 });
    }
    if (rv.ring2 > 0) {
      const [ex, ey] = at(SOUNDER.echo.xc, rowOfDepth(SOUNDER.echo.depthM) + 6);
      glass.push({ k: 'arc', x: ex, y: ey, r: 58 * lens.S, a0: -Math.PI / 2, sweep: 2 * Math.PI * rv.ring2, lw: 2.4 * s, c: sig, alpha: a2 });
    }
  }
  if (rv.card2 > 0) {
    free.push({
      k: 'card',
      x: W - 296 * s,
      y: 150 * s,
      w: 250 * s,
      alpha: rv.card2,
      pad: [16 * s, 12 * s],
      edge: sig,
      rule: rv.gaugeLanded ? { row: 1, c: sig, lw: 2.4 * s } : null,
      rows: [
        { gap: 8 * s, runs: [run(ITEM.sounder.no, 'num', 16 * s, 500, sig), run(ITEM.sounder.name, 'sc', 18 * s, 500, PAPER_W)] },
        { gap: 0, runs: [run(`${rv.gaugeDepth} m`, 'num', 56 * s, 500, PAPER_W)] },
        { gap: 0, runs: [run(`${ITEM.sounder.code} · 05:54`, 'num', 15 * s, 400, PAPER_SOFT)] },
      ],
    });
  }

  // Title on the desk.
  if (rv.title > 0) {
    free.push({ k: 'text', x: 40 * s, y: H - 46 * s, wipe: rv.title, runs: [run('北冥', 'title', 88 * s, 400, PAPER_W)] });
    free.push({ k: 'line', pts: [[42 * s, H - 26 * s], [42 * s + 76 * s * rv.title, H - 26 * s]], lw: 3 * s, c: sig });
  }

  if (table.length) list.push({ k: 'group', clip: lens ? { out: true, x: lens.x, y: lens.y, r: lens.R * 1.3 } : null, items: table });
  if (glass.length && lens) list.push({ k: 'group', clip: { out: false, x: lens.x, y: lens.y, r: lens.R }, items: glass });
  list.push(...free);
  return list;
}

const FAMILY = { sc: '"NotoSansSC"', num: '"Barlow"', title: '"MaShanZheng"' };
const fontOf = (r) => `${r.f === 'title' ? 400 : r.w} ${Math.max(1, r.px).toFixed(2)}px ${FAMILY[r.f]}`;

function runsWidth(g, runs, gap) {
  let w = 0;
  runs.forEach((r, i) => {
    g.font = fontOf(r);
    w += g.measureText(r.t).width + (i ? gap : 0);
  });
  return w;
}

function drawRuns(g, runs, x, y, gap) {
  let cx = x;
  for (const r of runs) {
    g.font = fontOf(r);
    g.fillStyle = r.c;
    g.fillText(r.t, cx, y);
    cx += g.measureText(r.t).width + gap;
  }
}

function drawMark(g, m) {
  g.save();
  if (m.alpha !== undefined) g.globalAlpha *= clamp(m.alpha, 0, 1);
  switch (m.k) {
    case 'group':
      if (m.clip) {
        g.beginPath();
        if (m.clip.out) g.rect(-1e5, -1e5, 2e5, 2e5);
        g.arc(m.clip.x, m.clip.y, m.clip.r, 0, Math.PI * 2, true);
        g.clip(m.clip.out ? 'evenodd' : 'nonzero');
      }
      for (const c of m.items) drawMark(g, c);
      break;
    case 'line':
      if (m.pts.length > 1) {
        g.strokeStyle = m.c;
        g.lineWidth = m.lw;
        g.lineCap = 'round';
        g.lineJoin = 'round';
        g.beginPath();
        m.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.stroke();
      }
      break;
    case 'arc':
      g.strokeStyle = m.c;
      g.lineWidth = m.lw;
      g.beginPath();
      g.arc(m.x, m.y, m.r, m.a0, m.a0 + m.sweep);
      g.stroke();
      break;
    case 'dot':
      g.fillStyle = m.c;
      g.beginPath();
      g.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      g.fill();
      break;
    case 'times':
      g.strokeStyle = m.c;
      g.lineWidth = m.lw;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(m.x - m.size / 2, m.y - m.size / 2);
      g.lineTo(m.x + m.size / 2, m.y + m.size / 2);
      g.moveTo(m.x + m.size / 2, m.y - m.size / 2);
      g.lineTo(m.x - m.size / 2, m.y + m.size / 2);
      g.stroke();
      break;
    case 'text': {
      const gap = m.gap ?? 0;
      g.translate(m.x, m.y);
      if (m.rot) g.rotate(m.rot);
      g.textBaseline = 'alphabetic';
      g.textAlign = 'left';
      const w = runsWidth(g, m.runs, gap);
      const x0 = m.align === 'right' ? -w : 0;
      if (m.wipe !== undefined && m.wipe < 1) {
        g.beginPath();
        const k = clamp(m.wipe, 0, 1);
        g.rect(m.align === 'right' ? x0 - 2 + (w + 4) * (1 - k) : x0 - 2, -400, (w + 4) * k, 800);
        g.clip();
      }
      drawRuns(g, m.runs, x0, 0, gap);
      break;
    }
    case 'card': {
      g.textBaseline = 'alphabetic';
      g.textAlign = 'left';
      const [px, py] = m.pad;
      const heights = m.rows.map((r) => Math.max(...r.runs.map((x) => x.px)) * 1.18);
      const inner = m.w ? m.w - 2 * px : Math.max(...m.rows.map((r) => runsWidth(g, r.runs, r.gap)));
      const wd = inner + 2 * px + (m.edge ? 4 : 0);
      const ht = heights.reduce((a, b) => a + b, 0) + 2 * py;
      const left = m.align === 'right' ? m.x - wd : m.x;
      const textX = left + px + (m.edge ? 4 : 0);
      g.fillStyle = CAPTION_BG;
      g.beginPath();
      g.roundRect(left, m.y, wd, ht, 3);
      g.fill();
      if (m.edge) {
        g.fillStyle = m.edge;
        g.fillRect(left, m.y, 3, ht);
      }
      let y = m.y + py;
      m.rows.forEach((r, i) => {
        y += heights[i];
        const base = y - heights[i] * 0.2;
        drawRuns(g, r.runs, textX, base, r.gap);
        if (m.rule && m.rule.row === i) {
          g.strokeStyle = m.rule.c;
          g.lineWidth = m.rule.lw;
          g.beginPath();
          g.moveTo(textX, base + m.rule.lw * 2.5);
          g.lineTo(textX + runsWidth(g, r.runs, r.gap), base + m.rule.lw * 2.5);
          g.stroke();
        }
      });
      break;
    }
    default:
      break;
  }
  g.restore();
}

/** Draw a marks list onto a Canvas 2D context. */
export function drawMarks(g, list) {
  for (const m of list) drawMark(g, m);
}

/** Every text run in a marks list (for font checks). */
export function textRuns(list) {
  const out = [];
  const walk = (m) => {
    if (m.k === 'group') m.items.forEach(walk);
    if (m.k === 'text') out.push(...m.runs);
    if (m.k === 'card') m.rows.forEach((r) => out.push(...r.runs));
  };
  list.forEach(walk);
  return out;
}

// ---------------------------------------------------------------- the filter: any frame as a backlit plate

/**
 * Put any RGBA frame on the light table as a glass negative under the magnifier: dense where the frame is bright,
 * positive and magnified inside the glass. The magnifier drifts across the plate over the film's ten seconds.
 */
export function lightboxFilter(rgba, w, h, params, st) {
  const out = new Uint8ClampedArray(rgba.length);
  const m = Math.max(2, Math.round(0.07 * Math.min(w, h)));
  const iw = w - 2 * m;
  const ih = h - 2 * m;
  const ang = (2 * Math.PI * st.t) / DURATION_SEC + 0.5;
  const lx = w * (0.5 + 0.2 * Math.cos(ang));
  const ly = h * (0.5 + 0.14 * Math.sin(ang));
  const R = 0.26 * Math.min(w, h);
  const mag = params.loupeMag;
  const lumAt = (sx, sy) => {
    const x = clamp(sx, 0, w - 1);
    const y = clamp(sy, 0, h - 1);
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const x1 = Math.min(w - 1, x0 + 1);
    const y1 = Math.min(h - 1, y0 + 1);
    const fx = x - x0;
    const fy = y - y0;
    const L = (xx, yy) => {
      const i = (yy * w + xx) * 4;
      return (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
    };
    return lerp(lerp(L(x0, y0), L(x1, y0), fx), lerp(L(x0, y1), L(x1, y1), fx), fy);
  };
  // Screen pixel -> source pixel of the plate (the frame is scaled into the inset rectangle).
  const toSrc = (x, y) => [((x - m) / iw) * w, ((y - m) / ih) * h];
  const plateAt = (x, y, positive, o) => {
    const light = params.tableGlow * (1 - 0.1 * (((x - w / 2) / (w / 2)) ** 2 + ((y - h / 2) / (h / 2)) ** 2));
    let r = light * TABLE_TINT[0];
    let g = light * TABLE_TINT[1];
    let b = light * TABLE_TINT[2];
    const ex = Math.min(x - m, w - m - x);
    const ey = Math.min(y - m, h - m - y);
    const edge = Math.min(ex, ey);
    const broken = (x - m) + (h - m - y) < 0.16 * Math.min(iw, ih) * (0.85 + 0.3 * hash1d(Math.floor(x / 3), 301));
    if (edge > 0 && !broken) {
      const ragged = 0.6 + 1.4 * valueNoise2d(x / 5, y / 5, 302);
      const e = smoothstep(ragged - 0.5, ragged + 0.5, edge);
      const [sx, sy] = toSrc(x, y);
      const pv = lumAt(sx, sy);
      const T = positive ? positiveT(pv) : negativeT(pv);
      const tint = positive ? POS_TINT : NEG_TINT;
      const line = 1 - 0.45 * Math.exp(-edge * edge * 0.5);
      r = light * (CLEAR_GLASS[0] + (T * tint[0] - CLEAR_GLASS[0]) * e) * line;
      g = light * (CLEAR_GLASS[1] + (T * tint[1] - CLEAR_GLASS[1]) * e) * line;
      b = light * (CLEAR_GLASS[2] + (T * tint[2] - CLEAR_GLASS[2]) * e) * line;
    }
    o[0] = r;
    o[1] = g;
    o[2] = b;
  };
  const lens = { air: 1, alpha: 1, kappa: params.lensDistortion, develop: 1.3, enter: 0, lamp: 1 };
  const outerAt = (dx, dy, o) => plateAt(lx + dx, ly + dy, false, o);
  const one = [0, 0, 0];
  const interior = (qx, qy, rho, o, ch) => {
    plateAt(lx + qx / mag, ly + qy / mag, true, one);
    if (ch < 0) {
      o[0] = one[0];
      o[1] = one[1];
      o[2] = one[2];
    } else o[ch] = one[ch];
  };
  const col = [0, 0, 0];
  const seed = st.frame * 7919 + 29;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      if (Math.abs(px - lx) < 1.8 * R && Math.abs(py - ly) < 1.8 * R) magnifier(px - lx, py - ly, R, lens, interior, outerAt, col);
      else plateAt(px, py, false, col);
      const grain = (hash2d(x, y, seed) - 0.5) * 2 * params.grain;
      const i = (y * w + x) * 4;
      out[i] = (col[0] + grain) * 255 + 0.5;
      out[i + 1] = (col[1] + grain) * 255 + 0.5;
      out[i + 2] = (col[2] + grain) * 255 + 0.5;
      out[i + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- host contract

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
        const img = ctx2d.createImageData(W, H);
        img.data.set(paintPicture(st, W, H));
        ctx2d.putImageData(img, 0, 0);
        drawMarks(ctx2d, marksFor(st, W, H));
      },
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return lightboxFilter(rgba, w, h, params, state);
      },
    },
    dispose() {
      state = null;
    },
  };
}
