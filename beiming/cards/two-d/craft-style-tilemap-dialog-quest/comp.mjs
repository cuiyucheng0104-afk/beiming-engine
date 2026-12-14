// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 pixel-rpg 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/pixel-rpg/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/tilemap-dialog-quest comp side. Every frame is painted into a 320x180 buffer of palette indices and
// only turned into colour at the very end through one lookup table, so a fade, a white flash or the dawn
// swap is a table change, never an alpha blend. Gradients and glows are 4x4 ordered dither; sprites are
// built from shapes into their own layer and get an automatic 1 px ink edge; all text is the card's own
// 12x12 hanzi and 5x7 digit bitmaps (no font file, no fallback). The buffer is scaled to the output with
// nearest neighbour, 4x at 1280x720.
// process(rgba) turns any picture into the same look: native-cell blocks, Bayer-offset nearest colour in
// the current shot's palette, then the current palette step.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { BAYER_4X4, mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import { clamp } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import {
  BOAT, CARD_ID, FLOAT_AT, KUN_WATERLINE, LOW_BOX, MAP_H, MAP_W, NATIVE_H, NATIVE_W, PARAMS_SPEC,
  SCREEN_TEXT, SEA_LINE, TOP_BOX, evaluate, floodCoverage,
} from './evaluate.mjs';

// ---------- palette: fixed inks + three protected inks + three window inks from params ----------

const FIXED_INKS = [
  ['INK', '#0d0e19'],
  ['N0', '#141a31'], ['N1', '#1c2749'], ['N2', '#273a69'], ['N3', '#34528b'], ['N4', '#4a72b2'], ['N5', '#729cd4'], ['N6', '#aacbe9'],
  ['WHITE', '#f7f4e9'],
  ['SL0', '#30364f'], ['SL1', '#525a78'], ['SL2', '#858ea9'], ['SL3', '#c2c8d7'],
  ['SEA0', '#0b2735'], ['SEA1', '#11404c'], ['SEA2', '#1a5d66'], ['SEA3', '#2a8686'], ['SEA4', '#58b8aa'], ['FOAM', '#bde7da'],
  ['WD0', '#2e1c21'], ['WD1', '#553226'], ['WD2', '#875234'], ['WD3', '#b77f4e'],
  ['SD1', '#a3866a'], ['SD2', '#d3b98b'], ['SD3', '#eedcb0'],
  ['GR0', '#142e1e'], ['GR1', '#224e37'], ['GR2', '#387a46'], ['GR3', '#71ad58'],
  ['PLUM', '#48233f'], ['ROSE', '#963d5b'], ['CORAL', '#d6674d'], ['AMBER', '#eea147'], ['GOLD', '#fed679'], ['CREAM', '#fff2c6'],
  ['SK0', '#995c47'], ['SK1', '#d69771'], ['SK2', '#f1c59b'],
  ['ST0', '#6a5226'], ['ST1', '#a5873f'], ['ST2', '#d7be69'],
];
const INK_NAMES = [...FIXED_INKS.map(([n]) => n), 'KEEP_DK', 'KEEP', 'KEEP_LT', 'WIN_LO', 'WIN_MID', 'WIN_HI'];
export const IX = Object.freeze(Object.fromEntries(INK_NAMES.map((n, i) => [n, i])));
export const INK_COUNT = INK_NAMES.length;
/** Exempt from every palette effect: the fisher's scarf and float carry the thread through the film. */
export const PROTECTED = Object.freeze([IX.KEEP_DK, IX.KEEP, IX.KEEP_LT]);

// Each ramp runs dark -> light; the first ramp that lists an ink defines its one-step-darker/lighter ink.
const RAMPS = [
  ['INK', 'N0', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'WHITE'],
  ['INK', 'SL0', 'SL1', 'SL2', 'SL3', 'WHITE'],
  ['INK', 'SEA0', 'SEA1', 'SEA2', 'SEA3', 'SEA4', 'FOAM', 'WHITE'],
  ['INK', 'WD0', 'WD1', 'WD2', 'WD3', 'SD2', 'SD3', 'WHITE'],
  ['WD1', 'SD1', 'SD2', 'SD3', 'CREAM', 'WHITE'],
  ['INK', 'GR0', 'GR1', 'GR2', 'GR3', 'CREAM', 'WHITE'],
  ['INK', 'PLUM', 'ROSE', 'CORAL', 'AMBER', 'GOLD', 'CREAM', 'WHITE'],
  ['WD0', 'SK0', 'SK1', 'SK2', 'CREAM', 'WHITE'],
  ['WD0', 'ST0', 'ST1', 'ST2', 'CREAM', 'WHITE'],
  ['INK', 'WIN_LO', 'WIN_MID', 'WIN_HI', 'N6', 'WHITE'],
].map((r) => r.map((n) => IX[n]));

export const DARKER = new Uint8Array(INK_COUNT);
export const LIGHTER = new Uint8Array(INK_COUNT);
(() => {
  const seenD = new Uint8Array(INK_COUNT);
  const seenL = new Uint8Array(INK_COUNT);
  for (let i = 0; i < INK_COUNT; i++) { DARKER[i] = i; LIGHTER[i] = i; }
  for (const ramp of RAMPS) {
    ramp.forEach((ink, k) => {
      if (k > 0 && !seenD[ink]) { DARKER[ink] = ramp[k - 1]; seenD[ink] = 1; }
      if (k < ramp.length - 1 && !seenL[ink]) { LIGHTER[ink] = ramp[k + 1]; seenL[ink] = 1; }
    });
  }
  for (const p of PROTECTED) { DARKER[p] = p; LIGHTER[p] = p; }
})();

function walk(table, i) {
  const out = [i];
  for (let c = i; table[c] !== c && out.length < 16;) { c = table[c]; out.push(c); }
  return out;
}
const TO_BLACK = Array.from({ length: INK_COUNT }, (_, i) => walk(DARKER, i));
const TO_WHITE = Array.from({ length: INK_COUNT }, (_, i) => walk(LIGHTER, i));

/** Ink after `dark` / `white` palette steps out of `steps`; whole chain positions only. */
export function stepInk(i, dark, white, steps) {
  const chain = dark > 0 ? TO_BLACK[i] : white > 0 ? TO_WHITE[i] : null;
  if (!chain) return i;
  const lv = dark > 0 ? dark : white;
  return chain[Math.min(chain.length - 1, Math.ceil((lv / steps) * (chain.length - 1)))];
}

function fadeTable(fade) {
  const t = new Uint8Array(INK_COUNT);
  for (let i = 0; i < INK_COUNT; i++) t[i] = stepInk(i, fade?.dark ?? 0, fade?.white ?? 0, fade?.steps ?? 4);
  return t;
}

const scaleRgb = (c, k) => c.map((v) => clamp(Math.round(v * k), 0, 255));

/** RGB for every ink; the protected and window inks follow the params. */
export function paletteRgb(params) {
  const keep = parseHexColor(params.keepColor);
  const tint = parseHexColor(params.windowTint);
  const fixed = FIXED_INKS.map(([, hex]) => parseHexColor(hex));
  return [
    ...fixed,
    scaleRgb(keep, 0.58), keep, mixRgb(keep, [255, 238, 222], 0.45),
    scaleRgb(tint, 0.36), scaleRgb(tint, 0.66), tint,
  ];
}

// ---------- index buffers ----------

const CLEAR = 255;
const buffer = (w, h, fill = CLEAR) => ({ w, h, d: new Uint8Array(w * h).fill(fill) });
const bay = (x, y) => BAYER_4X4[((y & 3) << 2) | (x & 3)];

function dot(b, x, y, c) {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi >= 0 && yi >= 0 && xi < b.w && yi < b.h) b.d[yi * b.w + xi] = c;
}

function box(b, x, y, w, h, c) {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(b.w, Math.round(x + w));
  const y1 = Math.min(b.h, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) b.d.fill(c, yy * b.w + x0, yy * b.w + Math.max(x0, x1));
}

function line(b, x0, y0, x1, y1, c) {
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  for (let k = 0; k <= n; k++) dot(b, x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n, c);
}

/** Scanline polygon fill at pixel centres; `ink` is an index or fn(x, y) -> index | -1. */
function poly(b, pts, ink) {
  const ys = pts.map((p) => p[1]);
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const bot = Math.min(b.h - 1, Math.ceil(Math.max(...ys)));
  for (let y = top; y <= bot; y++) {
    const yc = y + 0.5;
    const xs = [];
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      if ((ay <= yc && by > yc) || (by <= yc && ay > yc)) xs.push(ax + ((yc - ay) * (bx - ax)) / (by - ay));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(b.w - 1, Math.floor(xs[k + 1] - 0.5)); x++) {
        const c = typeof ink === 'function' ? ink(x, y) : ink;
        if (c >= 0) b.d[y * b.w + x] = c;
      }
    }
  }
}

/** Fill every pixel of a rect through a shader fn(x, y) -> index | -1. */
function shade(b, x0, y0, x1, y1, fn) {
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(b.h, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(b.w, Math.ceil(x1)); x++) {
      const c = fn(x, y);
      if (c >= 0) b.d[y * b.w + x] = c;
    }
  }
}

function stamp(dst, src, ox, oy) {
  for (let y = 0; y < src.h; y++) {
    const dy = y + oy;
    if (dy < 0 || dy >= dst.h) continue;
    for (let x = 0; x < src.w; x++) {
      const c = src.d[y * src.w + x];
      const dx = x + ox;
      if (c !== CLEAR && dx >= 0 && dx < dst.w) dst.d[dy * dst.w + dx] = c;
    }
  }
}

/** 1 px ink edge around everything opaque in a sprite layer (4-neighbour, or 8 with `corners`). */
function inkEdge(layer, corners = false) {
  const { w, h, d } = layer;
  const src = d.slice();
  const solid = (x, y) => x >= 0 && y >= 0 && x < w && y < h && src[y * w + x] !== CLEAR;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (src[y * w + x] !== CLEAR) continue;
      let hit = solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1);
      if (!hit && corners) hit = solid(x - 1, y - 1) || solid(x + 1, y - 1) || solid(x - 1, y + 1) || solid(x + 1, y + 1);
      if (hit) d[y * w + x] = IX.INK;
    }
  }
}

/** Dithered vertical bands: inks[k] above edges[k]; each edge is a 2*half px Bayer ramp. */
function bandAt(x, y, inks, edges, half = 3) {
  let k = 0;
  while (k < edges.length && y >= edges[k] + half) k++;
  if (k < edges.length && y >= edges[k] - half) {
    const u = (y - (edges[k] - half) + 0.5) / (2 * half);
    return bay(x, y) < u ? inks[k + 1] : inks[k];
  }
  return inks[k];
}

/** Light as index stepping: lift every ink in a disc by up to two ramp steps through a Bayer ring. */
function glowDisc(b, cx, cy, r, squash = 1, skip = null) {
  if (r <= 0) return;
  for (let y = Math.max(0, Math.floor(cy - r / squash)); y < Math.min(b.h, Math.ceil(cy + r / squash)); y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(b.w, Math.ceil(cx + r)); x++) {
      if (skip && skip(x, y)) continue;
      const dd = Math.hypot(x - cx, (y - cy) * squash);
      const outer = clamp((r - dd) / (r * 0.55), 0, 1) * 0.85;
      const inner = clamp((r * 0.42 - dd) / (r * 0.2), 0, 1);
      const t = bay(x, y);
      const lift = (t < outer ? 1 : 0) + (t < inner ? 1 : 0);
      const q = y * b.w + x;
      for (let s = 0; s < lift; s++) b.d[q] = LIGHTER[b.d[q]];
    }
  }
}

// ---------- the card's own glyphs: 12x12 hanzi, 5x7 letters and digits ----------

export const HANZI = Object.freeze({
  北: ['...#...#....', '...#...#....', '...#...#..#.', '...#...#.#..', '####...##...', '...#...#....',
    '...#...#....', '...#...#....', '..##...#....', '.#.#...#...#', '#..#...#...#', '...#....###.'],
  冥: ['.##########.', '.#........#.', '...######...', '...#....#...', '...######...', '...#....#...',
    '...######...', '############', '....#..#....', '...#....#...', '.##......##.', '#..........#'],
  有: ['.....#......', '############', '....#.......', '...#######..', '..##.....#..', '.#.#######..',
    '#..#.....#..', '...#######..', '...#.....#..', '...#.....#..', '...#.....#..', '...#....##..'],
  鱼: ['...#........', '..#####.....', '.#....#.....', '#....#......', '.#########..', '.#...#...#..',
    '.#...#...#..', '.#########..', '.#...#...#..', '.#########..', '............', '############'],
  其: ['...#....#...', '############', '...#....#...', '...######...', '...#....#...', '...######...',
    '...#....#...', '############', '............', '...#....#...', '..#......#..', '##........##'],
  名: ['....#.......', '...#######..', '..#.....#...', '.#..#..#....', '.....##.....', '.....#......',
    '...##.......', '..#########.', '..#.......#.', '..#.......#.', '..#.......#.', '..#########.'],
  为: ['.#....#.....', '..#...#.....', '......#.....', '###########.', '......#...#.', '.....#....#.',
    '.....#.#..#.', '....#...#.#.', '...#......#.', '..#.......#.', '.#........#.', '#.......##..'],
  鲲: ['..#...######', '.####.#....#', '#..#..######', '#####.#....#', '#.#.#.######', '#####.......',
    '#.#.#.#..#..', '#####.#..#.#', '......##.##.', '....#.#..#..', '..##..#..#..', '##....##.###'],
  钓: ['..#....#....', '.####.#.....', '#....#######', '.###.......#', '..#........#', '.###...#...#',
    '..#.....#..#', '..#........#', '..#........#', '..#........#', '..#.#......#', '..##.....##.'],
  观: ['......######', '####..#....#', '...#..#.##.#', '#..#..#.##.#', '.#.#..#.##.#', '..#...#.##.#',
    '..#...#.##.#', '.#.#....##..', '#...#..#.#..', '.......#.#..', '......#..#.#', '......#..###'],
  化: ['...#...#....', '..#....#....', '..#....#..#.', '.##....#.#..', '#.#....##...', '..#...##....',
    '..#..#.#....', '..#....#....', '..#....#....', '..#....#...#', '..#....#...#', '..#.....###.'],
  而: ['############', '.....#......', '....#.......', '.##########.', '.#..#..#..#.', '.#..#..#..#.',
    '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.#..#..#..#.', '.#........#.', '.#.......##.'],
  鸟: ['....#.......', '...#........', '.#######....', '.#.....#....', '.#..#..#....', '.#...#.#....',
    '.#.....#....', '.##########.', '..........#.', '#########.#.', '..........#.', '........###.'],
});

export const LETTERS = Object.freeze({
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  V: ['#...#', '#...#', '#...#', '#...#', '.#.#.', '.#.#.', '..#..'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  '/': ['....#', '...#.', '...#.', '..#..', '.#...', '.#...', '#....'],
  0: ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  1: ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['####.', '....#', '....#', '.###.', '....#', '....#', '####.'],
  4: ['...#.', '..##.', '.#.#.', '#..#.', '#####', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
});

const CARET = ['#####', '.###.', '..#..'];

function glyphOf(ch) {
  if (HANZI[ch]) return { rows: HANZI[ch], adv: 13 };
  if (LETTERS[ch]) return { rows: LETTERS[ch], adv: 6 };
  if (ch === ' ') return { rows: null, adv: 4 };
  throw new Error(`${CARD_ID}: no bitmap glyph for "${ch}"`);
}

export function textWidth(str) {
  return [...str].reduce((w, ch) => w + glyphOf(ch).adv, 0) - 1;
}

/** Bitmap text with a 1 px drop shadow; `count` limits glyphs for typing boxes. */
function letters(b, str, x, y, ink, shadow = -1, count = Infinity) {
  let cx = Math.round(x);
  let n = 0;
  for (const ch of str) {
    if (n++ >= count) break;
    const g = glyphOf(ch);
    if (g.rows) {
      g.rows.forEach((row, ry) => {
        for (let rx = 0; rx < row.length; rx++) {
          if (row[rx] !== '#') continue;
          if (shadow >= 0) dot(b, cx + rx + 1, y + ry + 1, shadow);
          dot(b, cx + rx, y + ry, ink);
        }
      });
    }
    cx += g.adv;
  }
}

function caret(b, x, y, ink) {
  CARET.forEach((row, ry) => { for (let rx = 0; rx < row.length; rx++) if (row[rx] === '#') dot(b, x + rx, y + ry, ink); });
}

// ---------- windows ----------

/** Rounded window: ink rim, white rim, slate rim, then the tint fill in three dithered bands. */
function windowFrame(b, x, y, w, h) {
  box(b, x + 2, y, w - 4, h, IX.INK);
  box(b, x, y + 2, w, h - 4, IX.INK);
  box(b, x + 1, y + 1, w - 2, h - 2, IX.INK);
  box(b, x + 2, y + 1, w - 4, h - 2, IX.WHITE);
  box(b, x + 1, y + 2, w - 2, h - 4, IX.WHITE);
  box(b, x + 2, y + 2, w - 4, h - 4, IX.SL2);
  const inks = [IX.WIN_HI, IX.WIN_MID, IX.WIN_LO];
  const e1 = y + 3 + Math.round((h - 6) * 0.38);
  const e2 = y + 3 + Math.round((h - 6) * 0.78);
  shade(b, x + 3, y + 3, x + w - 3, y + h - 3, (px, py) => bandAt(px, py, inks, [e1, e2], 2));
  box(b, x + 3, y + 3, w - 6, 1, IX.N6);
}

function typingStrip(b, msg) {
  if (!msg) return;
  const y = TOP_BOX.y - msg.slide;
  windowFrame(b, TOP_BOX.x, y, TOP_BOX.w, TOP_BOX.h);
  const tx = TOP_BOX.x + Math.floor((TOP_BOX.w - textWidth(msg.text)) / 2);
  letters(b, msg.text, tx, y + 5, IX.WHITE, IX.N0, msg.shown);
}

// ---------- sprites ----------

/** 32x32 portrait of the fisher, three-quarter view facing the text. */
function portrait(blinkShut) {
  const L = buffer(32, 32);
  const hatInk = (x, y) => {
    if (y % 3 === 0 && y > 3) return IX.ST0;
    return x < 12 ? IX.ST2 : x > 21 ? IX.ST0 : IX.ST1;
  };
  box(L, 3, 29, 26, 3, IX.N3);
  box(L, 3, 30, 7, 2, IX.N4);
  box(L, 7, 26, 18, 3, IX.KEEP);
  for (let x = 8; x < 24; x += 3) dot(L, x, 27, IX.KEEP_DK);
  dot(L, 9, 26, IX.KEEP_LT);
  dot(L, 10, 26, IX.KEEP_LT);
  shade(L, 8, 12, 23, 26, (x, y) => {
    if ((x === 8 || x === 22) && (y === 12 || y === 25)) return -1;
    if (y < 15) return IX.SK0;
    if (x < 11) return IX.SK0;
    return x > 17 ? IX.SK2 : IX.SK1;
  });
  box(L, 23, 19, 1, 2, IX.SK1);
  box(L, 7, 18, 2, 3, IX.SK0);
  for (let x = 13; x < 21; x += 2) dot(L, x, 25, IX.SL1);
  poly(L, [[16, 1], [31.5, 13.5], [0.5, 13.5]], hatInk);
  box(L, 15, 0, 2, 2, IX.ST2);
  inkEdge(L);
  if (blinkShut) {
    box(L, 18, 18, 2, 1, IX.INK);
    box(L, 13, 18, 2, 1, IX.INK);
  } else {
    box(L, 18, 17, 2, 2, IX.INK);
    box(L, 13, 17, 1, 2, IX.INK);
  }
  box(L, 17, 15, 3, 1, IX.WD1);
  box(L, 18, 22, 3, 1, IX.SK0);
  return L;
}

function portraitPanel(b, x, y, blinkShut) {
  box(b, x - 1, y - 1, 34, 34, IX.INK);
  shade(b, x, y, x + 32, y + 32, (px, py) => bandAt(px, py, [IX.N2, IX.N1], [y + 16], 4));
  stamp(b, portrait(blinkShut), x, y);
}

/** Top-down fisher walking north (we see his back and the straw hat). drawing -1 = standing. */
function walkerSprite(drawing) {
  const L = buffer(20, 26);
  const passing = drawing === 1 || drawing === 3;
  const lift = passing ? 1 : 0;
  const legL = drawing === 2 ? 3 : drawing === 0 ? 6 : 5;
  const legR = drawing === 0 ? 3 : drawing === 2 ? 6 : 5;
  const standing = drawing < 0;
  box(L, 6, 18, 2, standing ? 6 : legL, IX.SL0);
  box(L, 11, 18, 2, standing ? 6 : legR, IX.SL0);
  dot(L, 6, 18 + (standing ? 6 : legL) - 1, IX.WD0);
  dot(L, 12, 18 + (standing ? 6 : legR) - 1, IX.WD0);
  const swing = standing ? 0 : drawing === 0 ? 1 : drawing === 2 ? -1 : 0;
  box(L, 3, 11 - lift + swing, 2, 6, IX.N2);
  box(L, 14, 11 - lift - swing, 2, 6, IX.N1);
  shade(L, 5, 10 - lift, 14, 19 - lift, (x) => (x < 7 ? IX.N3 : x > 11 ? IX.N1 : IX.N2));
  box(L, 5, 16 - lift, 9, 1, IX.WD1);
  box(L, 6, 9 - lift, 7, 2, IX.KEEP);
  box(L, 10, 11 - lift, 2, 3, IX.KEEP_DK);
  shade(L, 1, 1 - lift, 19, 12 - lift, (x, y) => {
    const nx = (x + 0.5 - 10) / 8.6;
    const ny = (y + 0.5 - (6.5 - lift)) / 5.2;
    const r = Math.hypot(nx, ny);
    if (r > 1) return -1;
    if (r < 0.2) return IX.ST2;
    const lit = nx + ny < -0.4 ? IX.ST2 : nx + ny > 0.5 ? IX.ST0 : IX.ST1;
    return r > 0.5 && r < 0.64 ? DARKER[lit] : lit;
  });
  inkEdge(L);
  return L;
}

/** Side view, standing in the boat, facing left toward the sea creature. */
function anglerSprite(breath, flutter) {
  const L = buffer(24, 30);
  const up = breath;
  box(L, 8, 22, 2, 7, IX.SL0);
  box(L, 13, 22, 2, 7, IX.SL0);
  shade(L, 7, 13 - up, 17, 23, (x) => (x < 9 ? IX.N3 : x > 14 ? IX.N1 : IX.N2));
  box(L, 7, 19, 10, 1, IX.WD1);
  box(L, 3, 15 - up, 6, 2, IX.N3);
  box(L, 2, 15 - up, 2, 2, IX.SK1);
  shade(L, 7, 7 - up, 14, 13 - up, (x) => (x < 9 ? IX.SK2 : x > 12 ? IX.SK0 : IX.SK1));
  dot(L, 6, 10 - up, IX.SK1);
  box(L, 7, 12 - up, 9, 2, IX.KEEP);
  const tail = [[16, 12], [17, 13], [18, 12]][flutter % 3];
  box(L, tail[0], tail[1] - up, 3, 1, IX.KEEP_DK);
  poly(L, [[11, 0 - up], [22.5, 7.5 - up], [-0.5, 7.5 - up]], (x, y) => {
    if (y === 7 - up) return IX.ST0;
    if ((y + up) % 3 === 2) return IX.ST0;
    return x < 8 ? IX.ST2 : x > 14 ? IX.ST0 : IX.ST1;
  });
  inkEdge(L);
  dot(L, 8, 9 - up, IX.INK);
  return L;
}

/** Tiny fish pointer for the command menu (my own cursor shape). */
const POINTER = ['g...ggg.', 'gg.ggggg', '.ggggg.g', 'gg.ggggg', 'g...ggg.'];
function pointerSprite() {
  const L = buffer(10, 7);
  POINTER.forEach((row, y) => { for (let x = 0; x < row.length; x++) if (row[x] === 'g') dot(L, x + 1, y + 1, y < 2 ? IX.CREAM : IX.GOLD); });
  inkEdge(L);
  dot(L, 7, 3, IX.INK);
  return L;
}
const POINTER_LAYER = pointerSprite();

function floatBob(b, x, y) {
  dot(b, x, y - 2, IX.KEEP_LT);
  box(b, x - 1, y - 1, 3, 1, IX.KEEP);
  box(b, x - 1, y, 3, 1, IX.KEEP_DK);
  dot(b, x, y + 1, IX.WHITE);
}

// ---------- harbour: top-down tile map ----------

const DECK = Object.freeze({ x0: 128, x1: 192, y0: 144, y1: 176 });
const WALKWAY = Object.freeze({ x0: 144, x1: 176, y0: 176, y1: 252 });
const SHORE_Y = 240;
const VILLAGE_Y = 256;
const HOUSES = Object.freeze([
  { x: 22, y: 264, w: 60, h: 44 },
  { x: 232, y: 260, w: 64, h: 48 },
  { x: 70, y: 318, w: 54, h: 34 },
]);
const LAMPS = Object.freeze([[139, 246], [181, 246], [131, 150], [189, 150]]);
const MOORED = Object.freeze([[94, 204], [212, 190]]);

const onDeck = (x, y) => (y >= DECK.y0 && y < DECK.y1 && x >= DECK.x0 && x < DECK.x1)
  || (y >= WALKWAY.y0 && y < WALKWAY.y1 && x >= WALKWAY.x0 && x < WALKWAY.x1);

function planks(x, y) {
  if (y % 4 === 3) return IX.WD0;
  const left = y < DECK.y1 ? DECK.x0 : WALKWAY.x0;
  const right = (y < DECK.y1 ? DECK.x1 : WALKWAY.x1) - 1;
  if (x === left) return IX.WD3;
  if (x === right) return IX.WD1;
  if ((x - left) % 16 === 3 && y % 4 === 1) return IX.WD1;
  return hash2d(Math.floor((x + (y >> 2) * 7) / 22), y >> 2, 41) < 0.22 ? IX.WD1 : IX.WD2;
}

/** Shadow of the great fish under the water, facing left. Returns 0..1 coverage. */
function sunkenFish(dx, dy) {
  const body = 1 - ((dx / 86) ** 2 + (dy / 23) ** 2);
  let cov = clamp(body * 3.2, 0, 1);
  if (dx > 66 && dx < 118) {
    const spread = (dx - 70) * 0.62 + 3;
    cov = Math.max(cov, clamp((spread - Math.abs(dy)) / 4, 0, 1) * (dx < 112 ? 1 : 0));
  }
  if (dx > -28 && dx < 6 && dy < 0) cov = Math.max(cov, clamp((-dy - 18 - (dx + 28) * 0.4) / -3, 0, 1) * (dy > -34 ? 1 : 0));
  return cov;
}

function water(x, y, st, shadow) {
  const depth = SHORE_Y - y;
  let c = bandAt(x, -depth, [IX.SEA0, IX.SEA1, IX.SEA2], [-44, -16], 3);
  const row = Math.floor(y / 7);
  if (y % 7 === 0) {
    const u = x + row * 5;
    const seg = Math.floor(u / 11);
    if (u % 11 < 4 && hash2d(seg, row, 7) < 0.55) {
      const lift = (seg + row + st.cycle) % 3;
      for (let s = 0; s < lift; s++) c = LIGHTER[c];
    }
  }
  if ((x >= DECK.x1 && x < DECK.x1 + 4 && y >= DECK.y0 + 3 && y < DECK.y1 + 3)
    || (x >= WALKWAY.x1 && x < WALKWAY.x1 + 3 && y >= WALKWAY.y0 && y < SHORE_Y)) c = DARKER[c];
  if (shadow) {
    const cov = sunkenFish(x - shadow.x, y - shadow.y);
    const t = bay(x, y);
    if (t < cov) c = DARKER[c];
    if (t < (cov - 0.8) * 4) c = DARKER[c];
  }
  return c;
}

function harborGround(x, y, st, shadow) {
  if (x < 0 || x >= MAP_W || y < 0 || y >= MAP_H) return IX.SEA0;
  if (onDeck(x, y)) return planks(x, y);
  if (y < SHORE_Y) return water(x, y, st, shadow);
  if (y < VILLAGE_Y) {
    const crest = SHORE_Y + 1 + ((Math.floor(x / 6) + st.cycle) % 3 === 0 ? 1 : 0);
    if (y <= crest) return IX.FOAM;
    if (y === crest + 1) return IX.SEA4;
    if (y < SHORE_Y + 7) return IX.SD1;
    const h = hash2d(x, y, 13);
    return h < 0.08 ? IX.SD1 : h > 0.95 ? IX.SD3 : IX.SD2;
  }
  const onPath = (x >= 136 && x < 184 && y < 300) || (y >= 290 && y < 306);
  if (onPath) {
    const h = hash2d(x >> 1, y >> 1, 17);
    return h < 0.07 ? IX.SL2 : h < 0.2 ? IX.SD1 : IX.SD2;
  }
  const nearPath = (x >= 134 && x < 186 && y < 302) || (y >= 288 && y < 308);
  if (nearPath) return IX.GR0;
  const h = hash2d(x >> 2, y >> 2, 23);
  if (h < 0.2 && (x & 3) === 1 && (y & 3) < 2) return (y & 3) === 0 ? IX.GR3 : IX.GR2;
  return hash2d(x, y, 29) < 0.05 ? IX.GR0 : IX.GR1;
}

function house(b, hx, hy, hw, hh, ox, oy) {
  const x = hx + ox;
  const y = hy + oy;
  const roofH = Math.round(hh * 0.6);
  const L = buffer(hw + 4, hh);
  shade(L, 2, roofH, hw + 2, hh, (px) => (px < 4 ? IX.WD3 : px > hw - 1 ? IX.WD1 : IX.WD2));
  const mid = Math.round(hw / 2) + 2;
  box(L, mid - 4, hh - 12, 8, 12, IX.WD0);
  box(L, 7, roofH + 4, 7, 6, IX.WD0);
  box(L, 8, roofH + 5, 5, 4, IX.AMBER);
  box(L, 9, roofH + 6, 3, 2, IX.GOLD);
  box(L, hw - 10, roofH + 4, 7, 6, IX.WD0);
  box(L, hw - 9, roofH + 5, 5, 4, IX.AMBER);
  shade(L, 0, 0, hw + 4, roofH + 1, (px, py) => {
    if (py <= 1) return IX.SL2;
    if (py === roofH) return IX.SL0;
    if (py % 4 === 1) return IX.SL0;
    if ((px + (Math.floor(py / 4) % 2) * 3) % 6 === 0) return IX.SL0;
    return px < 6 ? IX.SL2 : IX.SL1;
  });
  inkEdge(L);
  stamp(b, L, x - 2, y);
}

function paintHarbor(b, st) {
  const H = st.harbor;
  const [sx, sy] = st.shake;
  const ox = sx;
  const oy = sy - H.camY;
  shade(b, 0, 0, NATIVE_W, NATIVE_H, (x, y) => harborGround(x - ox, y - oy, st, H.shadow));
  for (const [mx, my] of MOORED) {
    const L = buffer(28, 12);
    shade(L, 1, 1, 27, 11, (x, y) => {
      const r = ((x - 14) / 13) ** 2 + ((y - 6) / 5) ** 2;
      if (r > 1) return -1;
      return r > 0.55 ? (y < 6 ? IX.WD3 : IX.WD1) : IX.WD0;
    });
    inkEdge(L);
    stamp(b, L, mx - 14 + ox, my - 6 + oy);
  }
  for (const p of [[143, 178], [176, 178], [143, 210], [176, 210], [127, 146], [192, 146], [127, 172], [192, 172]]) {
    box(b, p[0] + ox, p[1] + oy, 2, 3, IX.WD0);
  }
  for (const h of HOUSES) house(b, h.x, h.y, h.w, h.h, ox, oy);
  box(b, 133 + ox, 148 + oy, 9, 8, IX.WD1);
  box(b, 134 + ox, 149 + oy, 7, 6, IX.WD2);
  box(b, 134 + ox, 151 + oy, 7, 1, IX.WD0);
  for (const [lx, ly] of LAMPS) {
    box(b, lx - 1 + ox, ly + oy, 2, 5, IX.WD0);
    box(b, lx - 2 + ox, ly - 4 + oy, 5, 5, IX.INK);
    box(b, lx - 1 + ox, ly - 3 + oy, 3, 3, IX.AMBER);
    dot(b, lx + ox, ly - 2 + oy, IX.GOLD);
  }
  for (const [lx, ly] of LAMPS) {
    const flick = hash2d(lx, st.twinkle, 3) < 0.5 ? 0 : 1;
    glowDisc(b, lx + ox, ly - 2 + oy, 19 + flick);
  }
  for (const h of HOUSES) {
    glowDisc(b, h.x + 9 + ox, h.y + Math.round(h.h * 0.6) + 7 + oy, 11);
    glowDisc(b, h.x + h.w - 8 + ox, h.y + Math.round(h.h * 0.6) + 7 + oy, 11);
  }
  const F = H.fisher;
  const fx = F.x + ox;
  const fy = F.y + oy;
  stamp(b, walkerSprite(F.drawing), fx - 10, fy - 25);
  line(b, fx + 5, fy - 14, fx + 9, fy - 33, IX.WD3);
  if (H.balloon) {
    const bx = fx - 6;
    const by = fy - 46 - H.balloon.hop;
    box(b, bx + 1, by, 11, 14, IX.INK);
    box(b, bx, by + 1, 13, 12, IX.INK);
    box(b, bx + 1, by + 1, 11, 12, IX.WHITE);
    box(b, bx + 5, by + 3, 3, 5, IX.KEEP);
    box(b, bx + 5, by + 9, 3, 2, IX.KEEP);
    poly(b, [[bx + 4, by + 13], [bx + 9, by + 13], [bx + 5, by + 18]], IX.INK);
    poly(b, [[bx + 5, by + 12], [bx + 8, by + 12], [bx + 5.5, by + 15.5]], IX.WHITE);
  }
  const D = H.dialog;
  if (D) {
    const y = LOW_BOX.y + D.slide;
    windowFrame(b, LOW_BOX.x, y, LOW_BOX.w, LOW_BOX.h);
    portraitPanel(b, LOW_BOX.x + 6, y + 5, false);
    letters(b, D.text, LOW_BOX.x + 46, y + 7, IX.WHITE, IX.N0, D.shown);
    if (D.caret) caret(b, LOW_BOX.x + LOW_BOX.w - 15, y + LOW_BOX.h - 10, IX.WHITE);
  }
}

/** Encounter swirl: growing polar twist, mosaic blocks, then a Bayer wash to white. */
function swirl(src, s, cx, cy) {
  const out = buffer(src.w, src.h, IX.WHITE);
  const block = 1 + Math.floor(s * s * 10);
  const twist = 5.5 * s ** 1.5;
  const wash = clamp((s - 0.4) / 0.6, 0, 1);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const gx = Math.floor(x / block);
      const gy = Math.floor(y / block);
      if (bay(gx, gy) < wash) continue;
      const dx = gx * block + (block >> 1) - cx;
      const dy = gy * block + (block >> 1) - cy;
      const r = Math.hypot(dx, dy);
      const a = Math.atan2(dy, dx) + twist * Math.max(0, 1 - r / 260);
      const qx = clamp(Math.round(cx + r * Math.cos(a)), 0, src.w - 1);
      const qy = clamp(Math.round(cy + r * Math.sin(a)), 0, src.h - 1);
      out.d[y * src.w + x] = src.d[qy * src.w + qx];
    }
  }
  return out;
}

// ---------- encounter and dawn: side view over the sea ----------

const LOOKS = Object.freeze({
  night: Object.freeze({
    sky: [IX.N0, IX.N1, IX.N2, IX.N3, IX.N4], skyEdges: [26, 52, 76, 96],
    sea: [IX.SEA2, IX.SEA1, IX.SEA0], seaEdges: [6, 30],
    isle: IX.N1, isleRim: IX.N2, cloud: IX.N1, cloudRim: IX.N3,
    glint: [IX.N6, IX.WHITE], glintX: 262,
  }),
  dawn: Object.freeze({
    sky: [IX.PLUM, IX.ROSE, IX.CORAL, IX.AMBER, IX.GOLD], skyEdges: [12, 44, 72, 94],
    sea: [IX.AMBER, IX.CORAL, IX.ROSE, IX.PLUM], seaEdges: [3, 12, 34],
    isle: IX.PLUM, isleRim: IX.ROSE, cloud: IX.PLUM, cloudRim: IX.CORAL,
    glint: [IX.GOLD, IX.CREAM], glintX: 58,
  }),
});
const MOON = Object.freeze({ x: 262, y: 30, r: 11 });
const SUN = Object.freeze({ x: 58, y: SEA_LINE, r: 17 });
const CLOUDS = Object.freeze([[34, 40, 96], [176, 62, 128], [96, 18, 70]]);

const isleTop = (x) => SEA_LINE - 4 - Math.round(5 * Math.max(0, Math.sin((x - 196) / 22)) + 3 * Math.max(0, Math.sin((x - 230) / 9)));

function cloudAt(x, y) {
  for (const [cx, cy, len] of CLOUDS) {
    if (x < cx || x >= cx + len) continue;
    const u = (x - cx) / len;
    const top = cy - Math.round(3 * Math.sin(u * Math.PI) + 2 * Math.max(0, Math.sin(u * 9)));
    if (y >= top && y < cy + 3) return y === top ? 2 : 1;
  }
  return 0;
}

/** Backdrop ink at screen x and world row wy (wy = screen y - tilt). */
function backdrop(x, wy, look, st) {
  const K = LOOKS[look];
  if (wy < SEA_LINE) {
    let c = bandAt(x, wy, K.sky, K.skyEdges, 3);
    const cl = cloudAt(x, wy);
    if (cl) c = cl === 2 ? K.cloudRim : K.cloud;
    if (x >= 196 && wy >= isleTop(x)) c = wy === isleTop(x) ? K.isleRim : K.isle;
    if (look === 'night') {
      const dm = Math.hypot(x - MOON.x, wy - MOON.y);
      if (dm < MOON.r) {
        c = dm > MOON.r - 4 && x - MOON.x + (wy - MOON.y) > 4 ? IX.SL3 : IX.WHITE;
        if (hash2d(x >> 1, wy >> 1, 31) < 0.12) c = IX.SL3;
      } else if (dm < MOON.r * 2.2) {
        const t = bay(x, wy);
        if (t < clamp((MOON.r * 2.2 - dm) / (MOON.r * 1.2), 0, 1) * 0.7) c = LIGHTER[c];
      } else if (!cl && wy < 86 && hash2d(x, wy, 7) < 0.007) {
        c = (hash2d(x, wy, 9) * 3 + st.twinkle) % 3 < 1 ? IX.WHITE : IX.N5;
      }
    } else {
      const ds = Math.hypot(x - SUN.x, wy - SUN.y);
      if (ds < SUN.r) c = ds < SUN.r - 5 ? IX.CREAM : IX.GOLD;
      else if (ds < SUN.r * 2.6) {
        const t = bay(x, wy);
        const k = clamp((SUN.r * 2.6 - ds) / (SUN.r * 1.6), 0, 1);
        if (t < k) c = LIGHTER[c];
        if (t < k - 0.5) c = LIGHTER[c];
      }
    }
    return c;
  }
  const dy = wy - SEA_LINE;
  let c = bandAt(x, dy, K.sea, K.seaEdges, 2);
  const period = 4 + Math.floor(dy / 12);
  const row = Math.floor(dy / period);
  if (dy % period === period - 1) {
    const span = 13 + Math.floor(dy / 3);
    const u = x + Math.round(hash2d(row, 3, 5) * span);
    const seg = Math.floor(u / span);
    if (u % span < 2 + Math.floor(dy / 9) && hash2d(seg, row, 11) < 0.62) {
      const lift = (seg + row + st.cycle) % 3;
      for (let s = 0; s < lift; s++) c = LIGHTER[c];
    }
  }
  const half = 3 + dy / 5;
  if (Math.abs(x - K.glintX) < half && dy % 3 === 1 && hash2d(x >> 1, dy, (st.cycle % 4) + 40) < 0.6) {
    c = hash2d(x, dy, 51) < 0.3 ? K.glint[1] : K.glint[0];
  }
  return c;
}

function kunLayer(eye, glow) {
  const L = buffer(176, 80);
  const cx = 104;
  const cy = 42;
  const halfH = (dx) => {
    const u = (dx + 2) / 70;
    if (Math.abs(u) >= 1) return 0;
    return 26 * (u > 0 ? (1 - u ** 2.6) ** 0.5 : (1 - u * u) ** 0.62);
  };
  const tone = (x, y) => {
    const dx = x - cx;
    const h = halfH(dx);
    const yf = (y - cy) / Math.max(1, h) - dx / 520;
    const t = (bay(x, y) - 0.5) * 0.16;
    if (yf + t > 0.62) return IX.SEA2;
    if (yf + t > 0.34) return (y - cy) % 3 === 0 && dx > -34 && dx < 52 ? IX.SEA3 : IX.SEA4;
    if (yf + t > -0.06) return IX.N3;
    if (yf + t > -0.56) return yf > -0.48 && yf < -0.4 && dx > 8 ? IX.N4 : IX.N2;
    return IX.N1;
  };
  poly(L, [[cx - 6, cy - 22], [cx - 34, cy - 40], [cx - 32, cy - 20]], (x, y) => (x + y < cx + cy - 52 ? IX.N1 : IX.N2));
  poly(L, [[cx - 64, cy - 5], [cx - 100, cy - 36], [cx - 90, cy - 4], [cx - 99, cy + 26], [cx - 64, cy + 7]], (x, y) => (y < cy - 12 || y > cy + 14 ? IX.N2 : IX.N1));
  shade(L, cx - 72, cy - 28, cx + 70, cy + 28, (x, y) => (Math.abs(y + 0.5 - cy) < halfH(x + 0.5 - cx) ? tone(x, y) : -1));
  poly(L, [[cx + 18, cy + 6], [cx + 2, cy + 24], [cx - 8, cy + 9]], (x, y) => (y > cy + 16 ? IX.N1 : IX.N2));
  for (let k = 0; k < 3; k++) line(L, cx + 26 + k * 4, cy - 8, cx + 24 + k * 4, cy + 6, IX.N1);
  const spotInk = glow > 0 ? IX.CREAM : IX.N5;
  for (let gx = -56; gx < 40; gx += 8) {
    for (let gy = -20; gy < 6; gy += 7) {
      const sxp = cx + gx + ((gy / 7) & 1) * 4;
      const syp = cy + gy;
      if (Math.abs(syp - cy) < halfH(sxp - cx) - 3 && hash2d(gx, gy, 61) < 0.72) {
        dot(L, sxp, syp, spotInk);
        if (hash2d(gx, gy, 62) < 0.4) dot(L, sxp + 1, syp, spotInk);
      }
    }
  }
  inkEdge(L);
  line(L, cx + 66, cy + 3, cx + 40, cy + 8, IX.INK);
  if (eye === 'shut') box(L, cx + 44, cy - 5, 4, 1, IX.INK);
  else {
    box(L, cx + 44, cy - 7, 4, 4, IX.INK);
    box(L, cx + 45, cy - 6, 2, 2, IX.GOLD);
    dot(L, cx + 46, cy - 5, IX.INK);
  }
  return { L, cx, cy };
}

/** Upper-left light on a round form: four tones with a dithered terminator. */
function roundTone(nx, ny, x, y, tones) {
  const l = -0.62 * nx - 0.55 * ny + (bay(x, y) - 0.5) * 0.22;
  return l > 0.5 ? tones[3] : l > 0.08 ? tones[2] : l > -0.4 ? tones[1] : tones[0];
}

/** The bird, wings spread in four drawings (up, level, down, level). */
function pengLayer(wing) {
  const L = buffer(200, 104);
  const cx = 100;
  const cy = 46;
  const lift = [-40, -14, 10, -14][wing];
  for (const sign of [-1, 1]) {
    const shoulder = [cx + sign * 7, cy - 6];
    const tip = [cx + sign * 90, cy - 6 + lift];
    const root = [cx + sign * 9, cy + 9];
    const pts = [shoulder, tip];
    for (let k = 1; k <= 6; k++) {
      const t = k / 7;
      const px = tip[0] + (root[0] - tip[0]) * t;
      const py = tip[1] + (root[1] - tip[1]) * t + 14 * Math.sin(t * Math.PI) * (lift < 0 ? 1 : 0.6);
      pts.push([px, py + (k % 2 ? 6 : 0)]);
    }
    pts.push(root);
    const leadY = (x) => shoulder[1] + ((tip[1] - shoulder[1]) * (x - shoulder[0])) / (tip[0] - shoulder[0]);
    poly(L, pts, (x, y) => {
      const along = clamp((x - shoulder[0]) / (tip[0] - shoulder[0]), 0, 1);
      const dl = y - leadY(x);
      if (dl < 2 && along > 0.08) return along > 0.6 ? IX.CREAM : IX.GOLD;
      if (dl < 11 && along < 0.86) {
        // covert rows: small overlapping scallops, lit rim on top of each row
        const row = Math.floor((dl - 2) / 3);
        const cell = Math.floor((x * sign + row * 2) / 4);
        if ((dl - 2) % 3 === 0) return cell % 2 ? IX.N4 : IX.N3;
        return row % 2 ? IX.N2 : IX.N3;
      }
      if (along > 0.72) return bay(x, y) < (along - 0.72) * 4 ? IX.SEA3 : IX.SEA2;
      if (along > 0.4) return bay(x, y) < (along - 0.4) * 3 ? IX.SEA2 : IX.N2;
      return IX.N1;
    });
    for (let k = 2; k < pts.length - 1; k += 2) {
      line(L, cx + sign * 12, cy + 4, pts[k][0] - sign * 3, pts[k][1] - 3, IX.N0);
      line(L, cx + sign * 12 - sign, cy + 3, pts[k][0] - sign * 4, pts[k][1] - 5, IX.SEA4);
    }
  }
  for (let k = -2; k <= 2; k++) {
    const tx = cx + k * 9;
    const ty = cy + 50 - Math.abs(k) * 4;
    poly(L, [[cx + k * 2 - 3, cy + 16], [tx - 4, ty - 6], [tx, ty], [tx + 4, ty - 6], [cx + k * 2 + 3, cy + 16]],
      (x, y) => (y > ty - 9 ? IX.SEA3 : (x + y) % 5 === 0 ? IX.N2 : IX.N1));
    box(L, tx - 1, ty - 8, 3, 2, IX.GOLD);
  }
  inkEdge(L);
  shade(L, cx - 12, cy - 16, cx + 12, cy + 26, (x, y) => {
    const nx = (x + 0.5 - cx) / 11;
    const ny = (y + 0.5 - cy - 5) / 20;
    if (nx * nx + ny * ny > 1) return -1;
    if (nx > -0.15 && ny > 0) return (x + Math.floor(y / 3)) % 4 === 0 && y % 3 === 0 ? IX.SEA3 : IX.SEA4;
    return roundTone(nx, ny, x, y, [IX.N1, IX.N2, IX.N3, IX.N4]);
  });
  shade(L, cx - 6, cy - 30, cx + 10, cy - 14, (x, y) => {
    const nx = (x + 0.5 - cx - 2) / 7.5;
    const ny = (y + 0.5 - cy + 22) / 7.5;
    return nx * nx + ny * ny < 1 ? roundTone(nx, ny, x, y, [IX.N1, IX.N2, IX.N3, IX.N4]) : -1;
  });
  poly(L, [[cx + 8, cy - 25], [cx + 21, cy - 21], [cx + 8, cy - 19]], (x, y) => (y > cy - 22 ? IX.AMBER : IX.GOLD));
  for (const [ax, ay, bx, by] of [[cx - 2, cy - 28, cx - 9, cy - 37], [cx + 1, cy - 29, cx - 3, cy - 40], [cx + 4, cy - 29, cx + 4, cy - 39]]) {
    line(L, ax, ay, bx, by, IX.GOLD);
  }
  inkEdge(L);
  line(L, cx + 9, cy - 22, cx + 17, cy - 21, IX.INK);
  box(L, cx + 4, cy - 25, 3, 3, IX.GOLD);
  dot(L, cx + 5, cy - 24, IX.INK);
  dot(L, cx + 4, cy - 25, IX.CREAM);
  return { L, cx, cy };
}

function boatAndAngler(b, st, dy, breath) {
  const bx = BOAT.x;
  const by = BOAT.y + dy;
  const L = buffer(BOAT.w + 2, BOAT.h + 6);
  poly(L, [[1, 2], [7, 4], [BOAT.w - 2, 4], [BOAT.w + 1, 2], [BOAT.w - 3, 12], [BOAT.w - 12, 16], [12, 16], [4, 10]],
    (x, y) => (y < 6 ? IX.WD3 : y === 8 ? IX.WD2 : y > 12 ? IX.WD0 : IX.WD1));
  inkEdge(L);
  const ang = anglerSprite(breath, Math.floor(st.step) % 3);
  stamp(b, ang, bx + 22, by - 26);
  const waterRow = by + 9;
  for (let y = 0; y < L.h; y++) {
    if (by - 4 + y > waterRow) break;
    for (let x = 0; x < L.w; x++) {
      const c = L.d[y * L.w + x];
      if (c !== CLEAR) dot(b, bx - 1 + x, by - 4 + y, c);
    }
  }
  for (let x = bx - 3; x < bx + BOAT.w + 3; x++) if ((x + st.cycle) % 5 < 3) dot(b, x, waterRow + 1, IX.FOAM);
  const hx = bx + 24;
  const hy = by - 11 - breath;
  const tipX = hx - 30;
  const tipY = hy - 19;
  line(b, hx, hy, tipX, tipY, IX.WD3);
  const fy = FLOAT_AT.y + dy + st.floatBob;
  line(b, tipX, tipY, FLOAT_AT.x, fy - 2, IX.SL3);
  floatBob(b, FLOAT_AT.x, fy);
  if (st.floatBob) {
    dot(b, FLOAT_AT.x - 4, fy + 2, IX.FOAM);
    dot(b, FLOAT_AT.x + 4, fy + 2, IX.FOAM);
  }
}

function statusBox(b, E, frame) {
  const y = LOW_BOX.y + E.ui.slide;
  const x = LOW_BOX.x;
  windowFrame(b, x, y, LOW_BOX.w, LOW_BOX.h);
  portraitPanel(b, x + 6, y + 5, frame % 50 < 3);
  letters(b, SCREEN_TEXT.status[0], x + 48, y + 8, IX.WHITE, IX.N0);
  letters(b, SCREEN_TEXT.status[1], x + 48, y + 19, IX.WHITE, IX.N0);
  box(b, x + 48, y + 30, 62, 5, IX.INK);
  box(b, x + 49, y + 31, 60, 3, IX.GR3);
  box(b, x + 49, y + 33, 60, 1, IX.GR2);
  box(b, x + 206, y + 6, 1, LOW_BOX.h - 12, IX.SL3);
  box(b, x + 207, y + 6, 1, LOW_BOX.h - 12, IX.WIN_LO);
  const items = SCREEN_TEXT.menu;
  const M = E.menu;
  items.forEach((word, i) => {
    const iy = y + 6 + i * 16;
    if (M && M.flash && i === M.item) return;
    const ink = M && M.picked && i === M.item ? IX.GOLD : IX.WHITE;
    letters(b, word, x + 236, iy, ink, IX.N0);
  });
  if (M) stamp(b, POINTER_LAYER, x + 222, y + 8 + M.item * 16 + M.bob);
}

function paintEncounter(b, st) {
  const E = st.encounter;
  const [sx, sy] = st.shake;
  shade(b, 0, 0, NATIVE_W, NATIVE_H, (x, y) => backdrop(x - sx, y - sy, 'night', st));
  const K = E.kun;
  const { L, cx, cy } = kunLayer(K.eye, K.glow);
  const ox = K.x - cx;
  const oy = K.y - cy;
  for (let y = 0; y < L.h; y++) {
    const py = y + oy;
    if (py >= KUN_WATERLINE || py < 0) continue;
    for (let x = 0; x < L.w; x++) {
      const c = L.d[y * L.w + x];
      if (c !== CLEAR) dot(b, x + ox, py, c);
    }
  }
  const crossing = [];
  for (let x = 0; x < L.w; x++) {
    const ly = KUN_WATERLINE - 1 - oy;
    if (ly >= 0 && ly < L.h && L.d[ly * L.w + x] !== CLEAR) crossing.push(x + ox);
  }
  if (crossing.length) {
    const x0 = Math.min(...crossing) - 4;
    const x1 = Math.max(...crossing) + 4;
    for (let x = x0; x <= x1; x++) {
      if ((x + st.cycle) % 4 !== 0) dot(b, x, KUN_WATERLINE, IX.FOAM);
      if ((x + st.cycle) % 3 === 0) dot(b, x, KUN_WATERLINE - 1, IX.WHITE);
    }
  }
  if (K.rise > 0) {
    const age = st.frame - 88;
    for (let k = 0; k < 16; k++) {
      const vx = (hash2d(k, 1, 71) - 0.5) * 3.2;
      const vy = -2.2 - hash2d(k, 2, 71) * 2.4;
      const x0 = K.x - 50 + hash2d(k, 3, 71) * 110;
      const px = x0 + vx * age;
      const py = KUN_WATERLINE + vy * age + 0.16 * age * age;
      if (py < KUN_WATERLINE) dot(b, px, py, k % 3 ? IX.FOAM : IX.WHITE);
    }
  }
  boatAndAngler(b, st, 0, E.breath);
  if (K.glow > 0) {
    glowDisc(b, K.x, K.y - 4, K.glow, 1.5, (x, y) => y >= LOW_BOX.y);
  }
  typingStrip(b, E.msg);
  statusBox(b, E, st.frame);
}

function titleLayer() {
  const scale = 3;
  const word = SCREEN_TEXT.title;
  const gw = 12 * scale;
  const L = buffer(gw * 2 + 6 + 4, gw + 6);
  const ramp = [IX.CREAM, IX.GOLD, IX.AMBER, IX.CORAL];
  const edges = [7, 16, 27];
  [...word].forEach((ch, i) => {
    HANZI[ch].forEach((row, ry) => {
      for (let rx = 0; rx < 12; rx++) {
        if (row[rx] !== '#') continue;
        for (let k = 0; k < scale * scale; k++) {
          const px = 2 + i * (gw + 6) + rx * scale + (k % scale);
          const py = 2 + ry * scale + Math.floor(k / scale);
          dot(L, px, py, bandAt(px, py - 2, ramp, edges, 2));
        }
      }
    });
  });
  inkEdge(L, true);
  return L;
}
const TITLE_LAYER = titleLayer();

function paintDawn(b, st) {
  const D = st.dawn;
  const tilt = D.tilt;
  const R = D.flood.radius;
  shade(b, 0, 0, NATIVE_W, NATIVE_H, (x, y) => {
    const wy = y - tilt;
    const cov = floodCoverage(Math.hypot(x - D.flood.cx, wy - D.flood.cy), R);
    return backdrop(x, wy, bay(x, wy) < cov ? 'dawn' : 'night', st);
  });
  boatAndAngler(b, st, tilt, D.breath);
  const P = pengLayer(D.peng.wing);
  stamp(b, P.L, D.peng.x - P.cx, D.peng.y + tilt - P.cy);
  typingStrip(b, D.msg);
  if (D.title) {
    // title screen: the name sits in its own window, like a game's start screen
    const wy = 3 - D.title.slide;
    windowFrame(b, 102, wy, 116, 48);
    const tx = Math.round(NATIVE_W / 2 - TITLE_LAYER.w / 2);
    const ty = wy + 3;
    for (const [ox, oy, shadow] of [[1, 2, true], [0, 0, false]]) {
      for (let y = 0; y < TITLE_LAYER.h; y++) {
        for (let x = 0; x < TITLE_LAYER.w; x++) {
          const c = TITLE_LAYER.d[y * TITLE_LAYER.w + x];
          if (c !== CLEAR && bay(x, y) < D.title.dissolve) dot(b, tx + x + ox, ty + y + oy, shadow ? IX.N0 : c);
        }
      }
    }
    if (D.title.caret) caret(b, 207, wy + 38, IX.WHITE);
  }
}

// ---------- frame assembly ----------

/** Final 320x180 ink buffer for a styleState (after the palette step). */
export function nativeInks(st) {
  const b = buffer(NATIVE_W, NATIVE_H, IX.INK);
  if (st.shot === 'harbor' || st.shot === 'swirl') paintHarbor(b, st);
  else if (st.shot === 'encounter') paintEncounter(b, st);
  else paintDawn(b, st);
  const out = st.shot === 'swirl' ? swirl(b, st.swirl, st.harbor.fisher.x, st.harbor.fisher.screenY - 14) : b;
  const lut = fadeTable(st.fade);
  for (let i = 0; i < out.d.length; i++) out.d[i] = lut[out.d[i]];
  return out;
}

/** RGBA at any output size, nearest-neighbour from the native grid. */
export function renderFrame(st, W, H) {
  const inks = nativeInks(st);
  const rgb = paletteRgb(st.params);
  const out = new Uint8ClampedArray(W * H * 4);
  const colOf = new Int32Array(W);
  for (let x = 0; x < W; x++) colOf[x] = Math.min(NATIVE_W - 1, Math.floor((x * NATIVE_W) / W));
  for (let y = 0; y < H; y++) {
    const row = Math.min(NATIVE_H - 1, Math.floor((y * NATIVE_H) / H)) * NATIVE_W;
    for (let x = 0; x < W; x++) {
      const c = rgb[inks.d[row + colOf[x]]];
      const q = (y * W + x) * 4;
      out[q] = c[0];
      out[q + 1] = c[1];
      out[q + 2] = c[2];
      out[q + 3] = 255;
    }
  }
  return out;
}

// ---------- process(): any picture into the current shot's indexed look ----------

const SHOT_INKS = Object.freeze({
  harbor: ['INK', 'SEA0', 'SEA1', 'SEA2', 'SEA3', 'FOAM', 'WD0', 'WD1', 'WD2', 'WD3', 'SD1', 'SD2', 'SD3', 'GR0', 'GR1', 'GR2', 'GR3',
    'SL0', 'SL1', 'SL2', 'AMBER', 'GOLD', 'ST1', 'N2', 'N3', 'SK1', 'KEEP', 'WHITE'],
  encounter: ['INK', 'N0', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'WHITE', 'SEA0', 'SEA1', 'SEA2', 'SEA3', 'SEA4', 'FOAM', 'WD1', 'WD2', 'WD3',
    'WIN_LO', 'WIN_MID', 'WIN_HI', 'SK1', 'ST1', 'GR3', 'KEEP'],
  dawn: ['INK', 'PLUM', 'ROSE', 'CORAL', 'AMBER', 'GOLD', 'CREAM', 'N0', 'N1', 'N2', 'N3', 'SEA2', 'SEA3', 'SEA4', 'WD1', 'WD2', 'WD3',
    'ST1', 'SK1', 'KEEP', 'WHITE'],
});
export function shotInks(shot) {
  return (SHOT_INKS[shot === 'swirl' ? 'harbor' : shot] ?? SHOT_INKS.harbor).map((n) => IX[n]);
}

function restyle(rgba, w, h, st) {
  const cell = Math.max(1, Math.round(h / NATIVE_H));
  const rgb = paletteRgb(st.params);
  const inks = shotInks(st.shot);
  const lut = fadeTable(st.fade);
  const out = new Uint8ClampedArray(rgba.length);
  for (let by = 0; by < h; by += cell) {
    for (let bx = 0; bx < w; bx += cell) {
      let r = 0;
      let g = 0;
      let bl = 0;
      let n = 0;
      for (let y = by; y < Math.min(h, by + cell); y++) {
        for (let x = bx; x < Math.min(w, bx + cell); x++) {
          const i = (y * w + x) * 4;
          r += rgba[i]; g += rgba[i + 1]; bl += rgba[i + 2]; n++;
        }
      }
      const jitter = (bay(bx / cell, by / cell) - 0.5) * 36;
      r = r / n + jitter; g = g / n + jitter; bl = bl / n + jitter;
      let best = inks[0];
      let bd = Infinity;
      for (const k of inks) {
        const c = rgb[k];
        const d = 2 * (r - c[0]) ** 2 + 4 * (g - c[1]) ** 2 + 3 * (bl - c[2]) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      const c = rgb[lut[best]];
      for (let y = by; y < Math.min(h, by + cell); y++) {
        for (let x = bx; x < Math.min(w, bx + cell); x++) {
          const i = (y * w + x) * 4;
          out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2]; out[i + 3] = rgba[i + 3];
        }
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

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const img = g.createImageData(W, H);
    img.data.set(renderFrame(st, W, H));
    g.putImageData(img, 0, 0);
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return restyle(rgba, w, h, lastState);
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
    },
  };
}
