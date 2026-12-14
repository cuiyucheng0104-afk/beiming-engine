// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 silkscreen-poster 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/silkscreen-poster/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/stencil-layer-landscape comp: a ten-second stencil-print film "北冥 · 远航" drawn with Canvas2D,
// every colour an opaque flat ink laid by its own squeegee pull onto cream paper, plus a pure-JS
// filter that turns any RGBA frame into a stepped, misregistered flat-ink print.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals. No Path2D: shapes are
// polygon loops traced straight into the context so the same code runs against any 2D context.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  ART_H, ART_W, BAND, CARD_ID, evaluate, HORIZON, INFO_ITEMS, inksFor, KUN, MOON, PARAMS_SPEC, pickTextInk,
  PLATES, SEA_STRIPES, SKY_STRIPES, TITLE, WATERLINE,
} from './evaluate.mjs';

/** Each face names exactly one repo font subset, never a fallback stack. */
export const FACES = Object.freeze({
  label: Object.freeze({ family: 'NotoSansSC', weight: 600, track: 0.32 }),
  number: Object.freeze({ family: 'Barlow', weight: 500, track: 0.02 }),
  title: Object.freeze({ family: 'MaShanZheng', weight: 400, track: 0.12 }),
});

const BLEED = 90;           // stencils run past the art edge so a loose plate never bares the border
const TAIL = 28;            // ragged length of a pull front (art px)
const GHOST = [2.0, 1.4];   // overprint ghost offset (art px)
const RIM = 1.4;            // ink-film thickness rim (art px)
const FILL_BOX = [-6000, -6000, 13000, 13000];

// ---------------------------------------------------------------- polygon loops
function loopArea(pts) {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return a / 2;
}
/** solid loops have positive area, holes negative; nonzero winding then does union and knock-out. */
function orient(pts, solid) {
  return (loopArea(pts) > 0) === solid ? pts : pts.slice().reverse();
}
function box(x, y, w, h) {
  return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
}
function disc(cx, cy, r, n = 64) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}
function stencil(fill, cut = []) {
  return { fill: fill.map((p) => orient(p, true)), cut };
}
const holes = (loops) => loops.map((p) => orient(p, false));
/** Concentric knock-out: radii descending, alternating hole / island. */
function ringCut(cx, cy, radii) {
  return radii.map((r, i) => orient(disc(cx, cy, r, 96), i % 2 === 1));
}
const BIG_HOLE = orient(box(...FILL_BOX), false);

function trace(g, loops, dx = 0, dy = 0) {
  for (const L of loops) {
    g.moveTo(L[0][0] + dx, L[0][1] + dy);
    for (let i = 1; i < L.length; i++) g.lineTo(L[i][0] + dx, L[i][1] + dy);
    g.closePath();
  }
}
function clipPoly(g, pts) {
  g.beginPath();
  trace(g, [pts]);
  g.clip();
}
/** Clip to (fill − cut). The first clip keeps cut loops lying outside the fill from adding area. */
function clipStencil(g, s, dx, dy) {
  g.beginPath();
  trace(g, s.fill, dx, dy);
  g.clip();
  if (s.cut.length) {
    g.beginPath();
    trace(g, s.fill, dx, dy);
    trace(g, s.cut, dx, dy);
    g.clip();
  }
}
function flood(g, s, dx, dy, style, alpha = 1, op = 'source-over') {
  g.save();
  clipStencil(g, s, dx, dy);
  g.globalCompositeOperation = op;
  g.globalAlpha = alpha;
  g.fillStyle = style;
  g.fillRect(...FILL_BOX);
  g.restore();
}

// ---------------------------------------------------------------- stepped bands (the gradient substitute)
/**
 * Stripes between y0 and y1 that thin out in one direction: 'down' = thick at y0, hair-thin near y1.
 * Returns [top, bottom] pairs.
 */
export function stepStripes(y0, y1, n, thinning = 'down') {
  const slot = (y1 - y0) / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    if (thinning === 'down') {
      const th = (slot * (n - i)) / (n + 1);
      const top = y0 + i * slot;
      out.push([top, top + th]);
    } else {
      const th = (slot * (i + 1)) / (n + 1);
      const bottom = y0 + (i + 1) * slot;
      out.push([bottom - th, bottom]);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the stencils
const RIDGE = [
  [-BLEED, 470], [-BLEED, 446], [120, 440], [260, 418], [330, 400], [400, 412], [470, 386], [540, 404],
  [610, 396], [690, 424], [780, 418], [860, 392], [930, 410], [1010, 366], [1070, 330], [1120, 300],
  [1170, 322], [1230, 350], [1290, 338], [ART_W + BLEED, 360], [ART_W + BLEED, 470],
];
const RIDGE_FACETS = [
  [[330, 400], [400, 412], [382, 418], [362, 432], [346, 414]],
  [[470, 386], [540, 404], [520, 412], [500, 410], [488, 430], [478, 404]],
  [[860, 392], [930, 410], [904, 418], [886, 432], [872, 410]],
  [[1120, 300], [1170, 322], [1230, 350], [1204, 356], [1172, 350], [1152, 384], [1138, 346]],
];
const HEADLAND = [
  [-BLEED, 248], [-20, 256], [40, 268], [100, 290], [150, 320], [196, 360], [232, 406], [262, 450],
  [292, 490], [328, 528], [340, 552], [300, 604], [226, 664], [170, ART_H + BLEED], [-BLEED, ART_H + BLEED],
];
const PINES = [[8, 122], [58, 98], [108, 130], [158, 88], [204, 72]];

function groundY(x) {
  for (let i = 0; i < 10; i++) {
    const [x0, y0] = HEADLAND[i], [x1, y1] = HEADLAND[i + 1];
    if (x >= x0 && x <= x1) return lerp(y0, y1, (x - x0) / (x1 - x0));
  }
  return HEADLAND[0][1];
}

/** A pine is one outline of drooping tiers over a short trunk. */
function pineLoops(cx, h) {
  const gy = groundY(cx) + 4;
  const w = h * 0.44;
  const loops = [box(cx - 2.5, gy - h * 0.32, 5, h * 0.32 + 8)];
  for (let j = 0; j < 4; j++) {
    const base = gy - h * (0.18 + 0.19 * j);
    const hw = w * (1 - 0.2 * j);
    const th = h * 0.34;
    const droop = th * 0.22;
    loops.push([
      [cx - hw, base + droop], [cx - hw * 0.45, base + droop * 0.2], [cx, base + droop * 0.9],
      [cx + hw * 0.45, base + droop * 0.2], [cx + hw, base + droop], [cx + hw * 0.55, base - th * 0.18],
      [cx + hw * 0.22, base - th * 0.62], [cx, base - th], [cx - hw * 0.22, base - th * 0.62],
      [cx - hw * 0.55, base - th * 0.18],
    ]);
  }
  return loops;
}

function glintBars() {
  const out = [];
  for (let j = 0; j < 10; j++) {
    const w = (150 - 12 * j) * (0.68 + 0.32 * hash1d(j, 5));
    const x = MOON.x - w / 2 + (j % 2 ? 10 : -10) * (1 + j * 0.2);
    out.push(box(x, HORIZON + 14 + 12 * j, w, 3.4));
  }
  return out;
}

const STATIC_CACHE = new Map();
function staticStencils(n) {
  if (STATIC_CACHE.has(n)) return STATIC_CACHE.get(n);
  const W2 = ART_W + 2 * BLEED;
  const moonCut = ringCut(MOON.x, MOON.y, [...MOON.rings, MOON.r]);
  const band = (pairs) => pairs.map(([a, b]) => box(-BLEED, a, W2, b - a));
  const inset = (k) => box(BAND.x + k, BAND.y + k, BAND.w - 2 * k, BAND.h - 2 * k);
  const out = {
    skyLow: stencil([box(-BLEED, -BLEED, W2, HORIZON + BLEED + 18)], moonCut),
    skyHigh: stencil([box(-BLEED, -BLEED, W2, SKY_STRIPES.y0 + BLEED), ...band(stepStripes(SKY_STRIPES.y0, SKY_STRIPES.y1, n, 'down'))], moonCut),
    ridge: stencil([RIDGE]),
    ridgeLit: stencil(RIDGE_FACETS),
    sea: stencil([box(-BLEED, HORIZON, W2, ART_H - HORIZON + BLEED)], holes(glintBars())),
    shore: stencil([
      HEADLAND,
      ...PINES.flatMap(([x, h]) => pineLoops(x, h)),
      ...band(stepStripes(SEA_STRIPES.y0, SEA_STRIPES.y1, n, 'up')),
      box(-BLEED, SEA_STRIPES.y1, W2, BLEED),
    ]),
    // the info band carries a paper hairline frame knocked out of it
    band: stencil([box(BAND.x, BAND.y, BAND.w, BAND.h)], [orient(inset(7), false), orient(inset(9), true)]),
  };
  STATIC_CACHE.set(n, out);
  return out;
}

function kunTop(u) {
  const body = Math.pow(Math.sin(Math.PI * (0.05 + 0.95 * u)), 0.7);
  const brow = u < 0.12 ? 0.62 + 0.38 * Math.sin((u / 0.12) * (Math.PI / 2)) : 1;
  return WATERLINE - KUN.h * body * brow;
}

/** The Kun is printed whole; it rises through a waterline window as a loose plate. */
function kunStencils(rise) {
  const dy = (1 - rise) * (KUN.h + 46);
  const X = (u) => lerp(KUN.x0, KUN.x1, u);
  const N = 48;
  const body = [[KUN.x0 - 4, WATERLINE + 40 + dy]];
  for (let i = 0; i <= N; i++) body.push([X(i / N), kunTop(i / N) + dy]);
  body.push([KUN.x1 + 10, WATERLINE + 40 + dy]);
  const uf = 0.58, xf = X(uf), yf = kunTop(uf) + dy;
  const fin = [[xf - 30, yf + 6], [xf - 4, yf - 32], [xf + 4, yf - 30], [xf + 22, yf + 8]];
  const eye = disc(X(0.06) + 10, kunTop(0.06) + dy + 22, 5.5, 20);
  // the tail breaks the surface behind the back: a stem and two flukes
  const fluke = [
    [826, 488], [836, 452], [846, 428], [826, 404], [812, 390], [840, 394], [858, 412], [874, 396], [900, 388],
    [886, 406], [868, 430], [860, 456], [858, 488],
  ].map(([x, y]) => [x, y + dy]);
  const upper = [], lower = [];
  const M = 30;
  for (let i = 0; i <= M; i++) {
    const s = i / M, u = lerp(0.1, 0.72, s);
    const y = kunTop(u) + dy + 1;
    upper.push([X(u), y]);
    lower.push([X(u), y + 11 * Math.sin(Math.PI * s)]);
  }
  const foam = [];
  if (rise > 0.02) {
    let x = KUN.x0 - 26;
    for (let j = 0; x < KUN.x1 + 20; j++) {
      const w = (14 + 70 * hash1d(j, 41) ** 2) * Math.min(1, rise * 1.6);
      const y = WATERLINE - 5 + 4 * hash1d(j, 43);
      foam.push([[x, y], [x + w, y + 0.6], [x + w - 3, y + 3.6], [x + 2, y + 3.2]]);
      x += w + 8 + 40 * hash1d(j, 42);
    }
  }
  return {
    kun: stencil([body, fin, fluke], holes([eye])),
    kunLit: stencil([[...upper, ...lower.reverse()]]),
    foam: stencil(foam),
  };
}

function boatStencils(bx, by) {
  return {
    boat: stencil([
      [[bx - 50, by - 8], [bx + 54, by - 10], [bx + 40, by + 9], [bx - 38, by + 9]],
      box(bx - 16, by - 26, 26, 19),
      box(bx + 16, by - 80, 3, 72),
      [[bx + 19, by - 78], [bx + 58, by - 30], [bx + 19, by - 22]],
      box(bx - 44, by - 34, 2, 26),
    ]),
    // accent: moon (one size up from its knock-out, so a slip shows a paper crescent), lamp, window, lamp reflection
    moon: stencil([
      disc(MOON.x, MOON.y, MOON.r + 1.5, 96),
      disc(bx - 43, by - 36, 5, 20),
      box(bx - 11, by - 21, 7, 6),
      ...[0, 1, 2, 3, 4].map((j) => {
        const w = 16 - 2.5 * j;
        return box(bx - 43 - w / 2, by + 15 + 8 * j, w, 2.6);
      }),
    ]),
  };
}

// ---------------------------------------------------------------- squeegee pulls
const DIRS = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0], sweep: [0.85, 0.527] };
const FRAMES = {};
function pullFrame(dir) {
  if (FRAMES[dir]) return FRAMES[dir];
  const [vx, vy] = DIRS[dir];
  const m = Math.hypot(vx, vy);
  const dx = vx / m, dy = vy / m, ax = -dy, ay = dx;
  const pts = [[-BLEED, -BLEED], [ART_W + BLEED, -BLEED], [ART_W + BLEED, ART_H + BLEED], [-BLEED, ART_H + BLEED]];
  const along = pts.map(([x, y]) => x * dx + y * dy), across = pts.map(([x, y]) => x * ax + y * ay);
  FRAMES[dir] = {
    dx, dy, ax, ay,
    b0: Math.min(...along), b1: Math.max(...along), a0: Math.min(...across), a1: Math.max(...across),
  };
  return FRAMES[dir];
}
const at2 = (fr, a, b) => [fr.ax * a + fr.dx * b, fr.ay * a + fr.dy * b];
function frontAt(fr, p) {
  return fr.b0 - TAIL + p * (fr.b1 - fr.b0 + 2 * TAIL);
}
/** The printed area of a pull: everything behind a ragged front (streaks where the ink was not pulled evenly). */
export function pullRegion(dir, p, seed = 1) {
  const fr = pullFrame(dir);
  const front = frontAt(fr, p);
  const pts = [];
  let k = 0;
  for (let a = fr.a0; a <= fr.a1 + 6; a += 6, k++) {
    const lag = TAIL * (0.6 * hash1d(k, seed) + 0.4 * hash1d(k >> 2, seed + 13));
    pts.push(at2(fr, a, front - lag));
  }
  pts.push(at2(fr, fr.a1 + 6, fr.b0 - 400), at2(fr, fr.a0, fr.b0 - 400));
  return pts;
}

function rgbOf(hex) {
  return parseHexColor(hex);
}
function tint(hex, toward, k) {
  const c = rgbOf(hex);
  const t = toward === 'white' ? 255 : 0;
  return `rgb(${c.map((v) => Math.round(v + (t - v) * k)).join(',')})`;
}

/** Blade, a sliver of the wooden handle and a round ink bead (split into several inks for a split fountain). */
function drawSqueegee(g, dir, p, inks, roll) {
  const fr = pullFrame(dir);
  const b = frontAt(fr, p) + 4;
  const R = 14;
  const strip = (s0, s1, a0 = fr.a0, a1 = fr.a1) => [at2(fr, a0, s0), at2(fr, a1, s0), at2(fr, a1, s1), at2(fr, a0, s1)];
  const fillPoly = (pts, style) => {
    g.beginPath();
    trace(g, [pts]);
    g.fillStyle = style;
    g.fill();
  };
  g.save();
  g.translate(6, 9);
  fillPoly(strip(b - 26, b + 4 + 2 * R + 6), 'rgba(12,10,18,0.24)');
  g.restore();
  fillPoly(strip(b - 26, b - 4), '#A8794A');
  fillPoly(strip(b - 26, b - 23), '#C49663');
  fillPoly(strip(b - 15, b - 13.4), '#8A5F36');
  fillPoly(strip(b - 4, b + 4), '#26221F');
  fillPoly(strip(b - 4, b - 2.4), '#5C5650');
  const span = (fr.a1 - fr.a0) / inks.length;
  inks.forEach((hex, s) => {
    const a0 = fr.a0 + s * span, a1 = a0 + span + 0.5;
    fillPoly(strip(b + 4, b + 4 + 2 * R, a0, a1), hex);
    fillPoly(strip(b + 4 + R * 0.2, b + 4 + R * 0.95, a0, a1), tint(hex, 'white', 0.28));
    fillPoly(strip(b + 4 + R * 1.5, b + 4 + 2 * R, a0, a1), tint(hex, 'black', 0.38));
  });
  const len = fr.a1 - fr.a0;
  for (let k = 0; k < Math.ceil(len / 230); k++) {
    const a = fr.a0 + ((((k * 230 + 97 * hash1d(k, 61) + roll) % len) + len) % len);
    fillPoly(strip(b + 4 + R * 0.35, b + 4 + R * 0.6, a, a + 34), 'rgba(255,255,255,0.8)');
  }
}

// ---------------------------------------------------------------- one ink layer
/**
 * Print one opaque ink through a stencil: overprint ghost under it, the flat fill, a light rim on the
 * top-left and a dark rim on the bottom-right (ink-film thickness, fills only), and a fading wet sheen.
 * While the stack is loose the plate also casts a thickness shadow and shows a paper edge.
 */
function printInk(g, s, color, o) {
  const [dx, dy] = o.off;
  g.save();
  if (o.window) clipPoly(g, o.window);
  if (o.p < 1) clipPoly(g, pullRegion(o.dir, o.p, o.seed));
  if (o.loose > 0) {
    flood(g, s, dx + 5 * o.loose, dy + 7 * o.loose, 'rgba(10,8,20,0.28)');
    flood(g, s, dx - 2.2 * o.loose, dy - 2.2 * o.loose, o.paper);
  }
  if (!o.bare) flood(g, s, dx + GHOST[0], dy + GHOST[1], color, 0.34, 'multiply');
  g.save();
  clipStencil(g, s, dx, dy);
  g.fillStyle = color;
  g.fillRect(...FILL_BOX);
  if (!o.bare) {
    const rim = (sx, style, alpha) => {
      g.beginPath();
      trace(g, [BIG_HOLE]);
      trace(g, s.fill, dx + sx, dy + sx);
      trace(g, s.cut, dx + sx, dy + sx);
      g.globalAlpha = alpha;
      g.fillStyle = style;
      g.fill();
    };
    rim(RIM, '#ffffff', 0.2);
    rim(-RIM, '#000000', 0.16);
    if (o.wet > 0) {
      g.globalAlpha = 0.13 * o.wet;
      g.fillStyle = '#ffffff';
      g.fillRect(...FILL_BOX);
    }
  }
  g.restore();
  g.restore();
}

function measureSpaced(g, text, size, face) {
  const F = FACES[face];
  g.font = `${F.weight} ${size}px "${F.family}"`;
  let w = 0;
  for (const ch of text) w += g.measureText(ch).width + F.track * size;
  return w - F.track * size;
}
function setSpaced(g, text, x, y, size, face, color) {
  const F = FACES[face];
  g.font = `${F.weight} ${size}px "${F.family}"`;
  g.fillStyle = color;
  g.textBaseline = 'top';
  g.textAlign = 'left';
  let cx = x;
  for (const ch of text) {
    g.fillText(ch, cx, y);
    cx += g.measureText(ch).width + F.track * size;
  }
}

/** Info items stamp left to right on the band, each with a quick hard-edged reveal; text ink is picked by contrast. */
function printInfo(g, st, inks, off) {
  INFO_ITEMS.forEach((it, i) => {
    const p = st.info[i].p;
    if (p <= 0) return;
    const x = it.x + off[0], y = it.y + off[1];
    g.save();
    if (!it.face) {
      clipPoly(g, box(x - 2, y - 2, it.w + 4, (it.h + 4) * p));
      g.fillStyle = inks.accent;
      g.fillRect(x, y, it.w, it.h);
      g.restore();
      return;
    }
    const ink = pickTextInk(inks.near, [inks.paper, inks.lit, inks.accent], it.accent ? inks.accent : inks.paper);
    const w = measureSpaced(g, it.text, it.size, it.face);
    const uSize = Math.round(it.size * 0.46);
    const uw = it.unit ? measureSpaced(g, it.unit, uSize, it.face) + 10 : 0;
    clipPoly(g, box(x - 6, y - 6, (w + uw + 12) * p, it.size + 14));
    setSpaced(g, it.text, x, y, it.size, it.face, ink);
    if (it.unit) setSpaced(g, it.unit, x + w + 10, y + it.size * 0.47, uSize, it.face, ink);
    g.restore();
  });
}

function titleInk(inks) {
  return pickTextInk(inks.sky2, [inks.near, inks.accent, inks.paper]);
}
function printTitle(g, st, inks, off) {
  const p = st.title.p;
  if (p <= 0) return;
  const ink = titleInk(inks);
  g.save();
  if (p < 1) clipPoly(g, pullRegion(TITLE.dir, p, 808));
  const x = TITLE.x + off[0], y = TITLE.y + off[1];
  g.globalCompositeOperation = 'multiply';
  g.globalAlpha = 0.34;
  setSpaced(g, TITLE.text, x + GHOST[0], y + GHOST[1], TITLE.size, TITLE.face, ink);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  setSpaced(g, TITLE.text, x, y, TITLE.size, TITLE.face, ink);
  g.restore();
}

/** One print run (night or dawn) of every plate in print order. */
function printRun(g, st, run, inks, statics) {
  const plates = st[run];
  const rise = run === 'dawn' ? 1 : st.kunRise;
  const dyn = { ...kunStencils(rise), ...boatStencils(st.boat.x, st.boat.y) };
  const seaOff = plates[PLATES.findIndex((pl) => pl.key === 'sea')].off;
  const waterWindow = box(-BLEED + seaOff[0], -BLEED + seaOff[1], ART_W + 2 * BLEED, WATERLINE + BLEED);
  const loose = run === 'night' ? st.looseness : 0;
  PLATES.forEach((pl, i) => {
    const ps = plates[i];
    if (ps.p <= 0) return;
    if (pl.key === 'kun' && rise <= 0) return;
    const s = statics[pl.key] ?? dyn[pl.key];
    const underWater = pl.key === 'kun' || pl.key === 'kunLit';
    printInk(g, s, inks[pl.role], {
      p: ps.p,
      dir: pl.dir,
      seed: i * 17 + 3,
      off: ps.off,
      wet: ps.wet,
      window: underWater ? waterWindow : null,
      loose: pl.depth > 0 ? loose : 0,
      paper: inks.paper,
      bare: pl.role === 'paper',
    });
    if (pl.key === 'band') printInfo(g, st, inks, ps.off);
  });
  if (run === 'dawn') printTitle(g, st, inks, plates[PLATES.length - 1].off);
}

// ---------------------------------------------------------------- paper and ink finish
const TEX_CACHE = new Map();
/** Paper fibre, ink mottle and pinholes, anchored to the art (they travel with the print, not the screen). */
export function printTextures(amount) {
  const key = amount.toFixed(4);
  if (TEX_CACHE.has(key)) return TEX_CACHE.get(key);
  const n = ART_W * ART_H;
  const mottle = new Float32Array(n), pin = new Uint8Array(n), fibre = new Int8Array(n);
  for (let y = 0, i = 0; y < ART_H; y++) {
    for (let x = 0; x < ART_W; x++, i++) {
      const lo = valueNoise2d(x / 96, y / 64, 31), mid = valueNoise2d(x / 22, y / 18, 32), hi = hash2d(x, y, 33);
      mottle[i] = 1 - amount * (0.13 * lo + 0.06 * mid + 0.03 * hi);
      pin[i] = amount > 0 && (hash2d(x, y, 34) < 0.0009 * amount || hash2d(x >> 1, y >> 1, 37) < 0.00025 * amount) ? 1 : 0;
      const fib = (valueNoise2d(x / 3, y / 34, 35) + valueNoise2d(x / 34, y / 3, 38)) * 0.5 - 0.5;
      fibre[i] = Math.round(amount * (fib * 9 + (hash2d(x, y, 36) - 0.5) * 4));
    }
  }
  const tex = { mottle, pin, fibre };
  TEX_CACHE.set(key, tex);
  return tex;
}

/** Mottle and pinholes show only on ink; bare paper only gets its fibre. */
function finishPixel(d, o, i, paper, tex, isPaper) {
  if (isPaper) {
    const f = tex.fibre[i];
    d[o] = d[o] + f; d[o + 1] = d[o + 1] + f; d[o + 2] = d[o + 2] + f;
  } else if (tex.pin[i]) {
    d[o] += (paper[0] - d[o]) * 0.75; d[o + 1] += (paper[1] - d[o + 1]) * 0.75; d[o + 2] += (paper[2] - d[o + 2]) * 0.75;
  } else {
    const m = tex.mottle[i];
    d[o] *= m; d[o + 1] *= m; d[o + 2] *= m;
  }
}

function finishCanvas(g, W, H, cam, jolt, paperHex, tex) {
  const img = g.getImageData(0, 0, W, H);
  const d = img.data;
  const paper = rgbOf(paperHex);
  const kx = (W / ART_W) * cam.s, ky = (H / ART_H) * cam.s;
  const ox = W / 2 + jolt[0] * (W / ART_W), oy = H / 2 + jolt[1] * (H / ART_H);
  for (let y = 0; y < H; y++) {
    const ay = clamp(Math.floor(cam.cy + (y + 0.5 - oy) / ky), 0, ART_H - 1);
    const row = ay * ART_W;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const ax = clamp(Math.floor(cam.cx + (x + 0.5 - ox) / kx), 0, ART_W - 1);
      const isPaper = Math.abs(d[o] - paper[0]) + Math.abs(d[o + 1] - paper[1]) + Math.abs(d[o + 2] - paper[2]) < 14;
      finishPixel(d, o, row + ax, paper, tex, isPaper);
    }
  }
  g.putImageData(img, 0, 0);
}

// ---------------------------------------------------------------- pixel filter: any frame → stencil print
const LADDER_ROLES = ['lit', 'sky1', 'far', 'sky2', 'mid', 'near'];

/**
 * Re-print an RGBA frame as flat opaque inks: tone is split across the run's inks light → dark, each
 * ink sampled through its own registration offset; tones between two inks become stepped stripes
 * (never a ramp); strongly warm pixels print last in the accent; rims, mottle, pinholes and fibre finish it.
 */
export function screenPrint(rgba, w, h, { inks, offsets = {}, bandSteps = 6, tex }) {
  const ladder = LADDER_ROLES.map((r) => ({ role: r, rgb: rgbOf(inks[r]) }))
    .sort((a, b) => rgbLuma(...b.rgb) - rgbLuma(...a.rgb));
  const paper = rgbOf(inks.paper);
  const accent = rgbOf(inks.accent);
  const anchors = [rgbLuma(...paper), ...ladder.map((l) => rgbLuma(...l.rgb))];
  const n = ladder.length;
  const lightest = anchors[0], darkest = anchors[n];
  const scale = h / ART_H;
  const period = Math.max(3, Math.round((60 / bandSteps) * scale));
  const lum = new Float32Array(w * h);
  for (let i = 0, o = 0; i < w * h; i++, o += 4) lum[i] = darkest + rgbLuma(rgba[o], rgba[o + 1], rgba[o + 2]) * (lightest - darkest);
  const level = (T) => {
    for (let k = 0; k < n; k++) {
      if (T >= anchors[k + 1]) return k + (anchors[k] - T) / Math.max(1e-6, anchors[k] - anchors[k + 1]);
    }
    return n;
  };
  const offs = ladder.map((l) => (offsets[l.role] ?? [0, 0]).map((v) => Math.round(v * scale)));
  const accOff = (offsets.accent ?? [0, 0]).map((v) => Math.round(v * scale));
  const idx = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const q = (y % period) / period;
    for (let x = 0; x < w; x++) {
      let top = 0;
      for (let k = 1; k <= n; k++) {
        const sx = clamp(x - offs[k - 1][0], 0, w - 1), sy = clamp(y - offs[k - 1][1], 0, h - 1);
        const frac = level(lum[sy * w + sx]) - (k - 1);
        if (frac >= 1 || (frac > 0 && q < clamp((frac - 0.2) / 0.6, 0, 1))) top = k;
      }
      const ax = clamp(x - accOff[0], 0, w - 1), ay = clamp(y - accOff[1], 0, h - 1);
      const ao = (ay * w + ax) * 4;
      if (rgba[ao] > 120 && rgba[ao] - Math.max(rgba[ao + 1], rgba[ao + 2]) > 60) top = n + 1;
      idx[y * w + x] = top;
    }
  }
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < h; y++) {
    const ay = Math.min(ART_H - 1, Math.floor((y * ART_H) / h));
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4, top = idx[i];
      const c = top === 0 ? paper : top === n + 1 ? accent : ladder[top - 1].rgb;
      let r = c[0], gg = c[1], b = c[2];
      if (top > 0) {
        const up = x > 0 && y > 0 ? idx[i - w - 1] : top;
        const dn = x < w - 1 && y < h - 1 ? idx[i + w + 1] : top;
        if (up < top) { r += (255 - r) * 0.18; gg += (255 - gg) * 0.18; b += (255 - b) * 0.18; }
        else if (dn < top) { r *= 0.86; gg *= 0.86; b *= 0.86; }
      }
      out[o] = r; out[o + 1] = gg; out[o + 2] = b; out[o + 3] = 255;
      const ax = Math.min(ART_W - 1, Math.floor((x * ART_W) / w));
      finishPixel(out, o, ay * ART_W + ax, paper, tex, top === 0);
    }
  }
  return out;
}

// ---------------------------------------------------------------- card entry
export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const statics = staticStencils(p.bandSteps);
    const night = inksFor('night', p), dawn = inksFor('dawn', p);
    const cam = st.camera, jolt = st.jolt;
    const sx = W / ART_W, sy = H / ART_H;
    const sweepP = st.sweep.p;
    const toArt = () => g.setTransform(sx * cam.s, 0, 0, sy * cam.s,
      W / 2 - sx * cam.s * cam.cx + jolt[0] * sx, H / 2 - sy * cam.s * cam.cy + jolt[1] * sy);

    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = p.paperColor;
    g.fillRect(0, 0, W, H);
    toArt();
    if (sweepP < 1) printRun(g, st, 'night', night, statics);
    if (sweepP > 0) {
      g.save();
      if (sweepP < 1) clipPoly(g, pullRegion('sweep', sweepP, 991));
      g.fillStyle = p.paperColor;
      g.fillRect(...FILL_BOX);
      printRun(g, st, 'dawn', dawn, statics);
      g.restore();
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    finishCanvas(g, W, H, cam, jolt, p.paperColor, printTextures(p.textureAmount));

    // the tools ride on top of the print, unprinted
    toArt();
    const roll = st.t * 260;
    if (sweepP < 1) {
      PLATES.forEach((pl, i) => {
        const ps = st.night[i];
        if (pl.at !== null && ps.p > 0 && ps.p < 1) drawSqueegee(g, pl.dir, ps.p, [night[pl.role]], roll);
      });
    }
    if (sweepP > 0 && sweepP < 1) drawSqueegee(g, 'sweep', sweepP, [dawn.sky1, dawn.sky2, dawn.accent, dawn.far, dawn.mid], roll);
    if (st.title.p > 0 && st.title.p < 1) drawSqueegee(g, TITLE.dir, st.title.p, [titleInk(dawn)], roll);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    return screenPrint(rgba, w, h, {
      inks: inksFor(st.run, p),
      offsets: st.inkOffsets,
      bandSteps: p.bandSteps,
      tex: printTextures(p.textureAmount),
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
    },
  };
}
