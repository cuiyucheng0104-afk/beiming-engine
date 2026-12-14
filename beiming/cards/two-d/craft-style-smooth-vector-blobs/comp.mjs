// 来源：本文件参考 肖雄 sy-style-100 固定快照里 03-flat 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/03-flat/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/smooth-vector-blobs comp side.
// renderCanvas paints 《镜中远航》 in Canvas2D, 1280x720 design space. Every shape is a filled, rounded path: discs,
// capsules, rounded rects, arc-cornered polygons and spline blobs. No outlines, no gradients, no blur, no bitmaps.
// Depth is built from stepped tints (concentric halo discs, horizontal bands, one darker plane clipped inside a shape)
// and translucent flat overlays (soft offset shadows, glass glare, light beams).
// Worlds nest through portals: each world paints its back layers, then the next world inside its portal (clipped,
// scaled by the portal), then the furniture in front of the portal. Only the world filling the screen gets parallax.
// process() is a flattening pass for any RGBA frame: every pixel is pulled toward the nearest ink of the current world.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { applyPosterizePalette, mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, DESIGN_H, DESIGN_W, INKS, LAYER_DEPTH, ON_SCREEN, PARAMS_SPEC, WORLDS, evaluate, layerScale,
} from './evaluate.mjs';

export const FACES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng' });
/** Worlds drawn per frame at most: the one on screen plus three nested inside its portals. */
export const MAX_NEST = 3;

const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
/** A stepped tint of `a` toward `b`. */
export const tint = (a, b, u) => toHex(mixRgb(parseHexColor(a), parseHexColor(b), u));
const rgbaOf = (hex, a) => {
  const [r, g, b] = parseHexColor(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.round(clamp(a) * 1000) / 1000})`;
};
const frac = (v) => v - Math.floor(v);

/** n concentric halo inks from just above `base` toward `light`, outermost first. */
export function haloSteps(base, light, n) {
  return Array.from({ length: n }, (_, i) => tint(base, light, (i + 1) / (n + 1)));
}

// ---------------------------------------------------------------- shape kit (fills only)

function kit(g, st, live) {
  const p = st.params;
  return {
    g,
    t: st.t,
    R: p.roundness,
    shadow: p.shadowAlpha,
    par: p.parallax,
    accent: st.accent,
    live,
    z: live ? st.zoom : 1,
    focus: st.focus,
  };
}

function paint(k, color, rule) {
  k.g.fillStyle = color;
  if (rule) k.g.fill(rule);
  else k.g.fill();
}

function disc(k, x, y, r, color) {
  k.g.beginPath();
  k.g.arc(x, y, Math.max(0.01, r), 0, TAU);
  paint(k, color);
}

function pebble(k, x, y, w, h, r, color) {
  k.g.beginPath();
  k.g.roundRect(x, y, w, h, Math.max(0.5, Math.min(r * k.R, w / 2, h / 2)));
  paint(k, color);
}

function capsule(k, x0, y0, x1, y1, r, color) {
  const a = Math.atan2(y1 - y0, x1 - x0);
  const g = k.g;
  g.beginPath();
  g.arc(x0, y0, r, a + Math.PI / 2, a + Math.PI * 1.5);
  g.arc(x1, y1, r, a - Math.PI / 2, a + Math.PI / 2);
  g.closePath();
  paint(k, color);
}

function ellipse(k, x, y, rx, ry, rot, color) {
  k.g.beginPath();
  k.g.ellipse(x, y, rx, ry, rot, 0, TAU);
  paint(k, color);
}

/** A ring (annulus); the inner circle winds the other way so it stays open under the default fill rule. */
function ring(k, x, y, rIn, rOut, color) {
  const g = k.g;
  g.beginPath();
  g.arc(x, y, rOut, 0, TAU);
  g.moveTo(x + rIn, y);
  g.arc(x, y, rIn, 0, TAU, true);
  paint(k, color);
}

/** A curved band along a circle (closed eye, mouth, highlight sweep) with rounded ends. */
function arcBand(k, x, y, r, a0, a1, th, color) {
  const g = k.g;
  g.beginPath();
  g.arc(x, y, r + th / 2, a0, a1);
  g.arc(x, y, r - th / 2, a1, a0, true);
  g.closePath();
  paint(k, color);
  disc(k, x + r * Math.cos(a0), y + r * Math.sin(a0), th / 2, color);
  disc(k, x + r * Math.cos(a1), y + r * Math.sin(a1), th / 2, color);
}

/** Closed smooth spline through the points (Catmull-Rom as cubic Béziers); roundness swells the handles. */
function blobPath(k, pts) {
  const g = k.g;
  const n = pts.length;
  const s = clamp(k.R, 0.4, 1.6) / 6;
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const d = pts[(i + 2) % n];
    g.bezierCurveTo(b[0] + (c[0] - a[0]) * s, b[1] + (c[1] - a[1]) * s, c[0] - (d[0] - b[0]) * s, c[1] - (d[1] - b[1]) * s, c[0], c[1]);
  }
  g.closePath();
}

function blob(k, pts, color) {
  blobPath(k, pts);
  paint(k, color);
}

/** Polygon whose every corner is an arc of radius r (scaled by roundness). */
function softPolyPath(k, pts, r) {
  const g = k.g;
  const n = pts.length;
  const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const start = mid(pts[n - 1], pts[0]);
  g.beginPath();
  g.moveTo(start[0], start[1]);
  for (let i = 0; i < n; i++) {
    const m = mid(pts[i], pts[(i + 1) % n]);
    g.arcTo(pts[i][0], pts[i][1], m[0], m[1], r * k.R);
  }
  g.closePath();
}

function softPoly(k, pts, r, color) {
  softPolyPath(k, pts, r);
  paint(k, color);
}

/** Water band whose top edge is a row of shallow humps (a flat-vector wave), sliding by `shift` px. */
function humps(k, y, half, height, shift, color, bottom = 1500) {
  const g = k.g;
  const period = half * 2;
  const rho = (half * half + height * height) / (2 * height);
  const span = Math.asin(half / rho);
  let x = -560 + frac(shift / period) * period - period;
  g.beginPath();
  g.moveTo(x, bottom);
  for (; x < 1860; x += period) g.arc(x + half, y + rho - height, rho, -Math.PI / 2 - span, -Math.PI / 2 + span);
  g.lineTo(x, bottom);
  g.closePath();
  paint(k, color);
}

/** Four-point star with concave sides. */
function sparkle(k, x, y, r, color) {
  const g = k.g;
  g.beginPath();
  g.moveTo(x, y - r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.quadraticCurveTo(x, y, x, y + r);
  g.quadraticCurveTo(x, y, x - r, y);
  g.quadraticCurveTo(x, y, x, y - r);
  g.closePath();
  paint(k, color);
}

/** Two crescent wings meeting at the body; `flap` in [-1, 1]. */
function gull(k, x, y, s, flap, color) {
  const g = k.g;
  const lift = flap * s * 0.35;
  g.beginPath();
  g.moveTo(x, y);
  g.quadraticCurveTo(x - s * 0.45, y - s * 0.55 - lift, x - s, y - s * 0.1 - lift * 0.6);
  g.quadraticCurveTo(x - s * 0.5, y - s * 0.26 - lift, x, y + s * 0.16);
  g.quadraticCurveTo(x + s * 0.5, y - s * 0.26 - lift, x + s, y - s * 0.1 - lift * 0.6);
  g.quadraticCurveTo(x + s * 0.45, y - s * 0.55 - lift, x, y);
  g.closePath();
  paint(k, color);
}

/** A cloud: a capsule base with two domes. */
function cloud(k, x, y, s, color) {
  capsule(k, x - 70 * s, y, x + 70 * s, y, 24 * s, color);
  disc(k, x - 24 * s, y - 18 * s, 34 * s, color);
  disc(k, x + 30 * s, y - 8 * s, 26 * s, color);
}

/** Soft drop shadow: the same shape, offset, in translucent night ink. */
function shade(k, dx, dy, draw) {
  if (k.shadow <= 0.001) return;
  k.g.save();
  k.g.translate(dx, dy);
  draw(rgbaOf('#141834', k.shadow));
  k.g.restore();
}

/** Paint a far layer so it lags the zoom (only for the world that fills the screen). */
function layer(k, depth, draw) {
  if (!k.live || k.z <= 1 || depth <= 0 || k.par <= 0) {
    draw();
    return;
  }
  const q = layerScale(k.z, depth, k.par);
  const [fx, fy] = k.focus;
  k.g.save();
  k.g.translate(fx, fy);
  k.g.scale(q, q);
  k.g.translate(-fx, -fy);
  draw();
  k.g.restore();
}

function band(k, color, y) {
  k.g.fillStyle = color;
  k.g.fillRect(-560, y, 2400, 2000);
}

// ---------------------------------------------------------------- world 0: the fisherman's spyglass

const LENS = WORLDS[0].portal;
const EYEPIECE = [388, 256];

function tubeOutline(f0, f1, w0 = 22, w1 = 160) {
  const [ex, ey] = EYEPIECE;
  const dx = LENS.cx - ex;
  const dy = LENS.cy - ey;
  const len = Math.hypot(dx, dy);
  const nx = -dy / len;
  const ny = dx / len;
  const at = (f, side) => {
    const w = w0 + (w1 - w0) * f;
    return [ex + dx * f + side * nx * w, ey + dy * f + side * ny * w];
  };
  return [at(f0, -1), at(f1, -1), at(f1, 1), at(f0, 1)];
}

function spyglassBack(k) {
  const c = INKS.spyglass;
  const D = LAYER_DEPTH.spyglass;
  const { g, t } = k;
  const sun = [1090, 452];
  layer(k, D.sky, () => {
    band(k, c.sky, -560);
    const steps = haloSteps(c.sky, c.sun, 3);
    [310, 228, 156].forEach((r, i) => disc(k, sun[0], sun[1], r, steps[i]));
    disc(k, sun[0], sun[1], 92, c.sun);
  });
  layer(k, D.cloud, () => {
    cloud(k, 230 + t * 9, 118, 1.1, c.cloud);
    cloud(k, 790 + t * 13, 64, 0.8, c.cloud);
    cloud(k, 1230 + t * 6, 214, 0.95, c.cloud);
    cloud(k, -170 + t * 11, 300, 0.7, c.cloud);
  });
  layer(k, D.gull, () => {
    for (let i = 0; i < 3; i++) {
      gull(k, 1000 - t * 24 + i * 66, 166 + i * 30 + 6 * Math.sin(t * 1.7 + i), 22 - i * 3, Math.sin(t * 7 + i * 1.9), c.gull);
    }
  });
  layer(k, D.sea, () => {
    band(k, c.sea, 452);
    for (let j = 0; j < 5; j++) {
      const half = (80 - j * 12) * (0.78 + 0.22 * Math.sin(t * 3.1 + j * 1.3));
      const mid = sun[0] + 12 * Math.sin(j * 2.1 + t * 1.3);
      capsule(k, mid - half, 472 + j * 16, mid + half, 472 + j * 16, 4.5, tint(c.sea, c.sun, 0.6));
    }
    humps(k, 540, 30, 7, t * 14, c.crest);
    humps(k, 546, 30, 7, t * 14, c.seaMid);
    humps(k, 640, 42, 10, -t * 18, c.crest);
    humps(k, 647, 42, 10, -t * 18, c.seaDeep);
  });

  // the boat: its dark inside behind him, the hull in front hides his legs
  ellipse(k, 480, 548, 420, 30, 0, tint(k.accent, c.rim, 0.45));
  blob(k, [[200, 575], [186, 460], [212, 378], [272, 338], [366, 336], [420, 374], [436, 462], [430, 575]], c.coat);
  for (let i = 0; i < 3; i++) disc(k, 330, 412 + i * 40, 6, c.cream);
  const hull = [[52, 508], [220, 552], [480, 562], [740, 552], [910, 508], [850, 636], [480, 664], [110, 636]];
  shade(k, 0, 16, (col) => blob(k, hull, col));
  blob(k, hull, k.accent);
  capsule(k, 170, 598, 790, 598, 7, c.cream);

  const w = Math.sin(t * 4.3) * 7;
  blob(k, [[276, 348], [252, 400 + w * 0.5], [236, 452 + w], [264, 446 + w], [292, 372]], c.scarf);
  capsule(k, 262, 340, 382, 340, 17, c.scarf);
  disc(k, 324, 268, 64, c.skin);
  disc(k, 266, 280, 15, c.skinShade);
  disc(k, 300, 294, 14, c.blush);
  arcBand(k, 314, 252, 12, 0.18 * Math.PI, 0.82 * Math.PI, 5, c.coat);
  capsule(k, 298, 232, 328, 228, 4, c.coat);
  disc(k, 384, 286, 12, c.skinShade);
  arcBand(k, 352, 294, 13, 0.25 * Math.PI, 0.75 * Math.PI, 4, c.rim);
  softPoly(k, [[206, 242], [336, 154], [466, 242]], 16, c.hat);
  capsule(k, 242, 236, 430, 236, 8, c.hatBand);
  disc(k, 336, 162, 9, c.hatBand);

  // the spyglass: a tapering brass tube from his eye toward us, ending in the lens ring
  softPoly(k, tubeOutline(0, 1), 18, c.brass);
  disc(k, EYEPIECE[0], EYEPIECE[1], 20, c.brassDark);
  capsule(k, 350, 430, 418, 300, 28, c.coat);
  disc(k, 432, 282, 24, c.skin);
  capsule(k, 420, 264, 452, 262, 9, c.skin);
  capsule(k, 424, 284, 456, 282, 9, c.skin);
  capsule(k, 428, 302, 452, 300, 8, c.skinShade);

  const { cx, cy } = LENS;
  disc(k, cx, cy, 182, c.brass);
  arcBand(k, cx, cy, 175, 1.05 * Math.PI, 1.42 * Math.PI, 5, rgbaOf(c.cream, 0.55));
  disc(k, cx, cy, 170, c.brassDark);
  disc(k, cx, cy, 160, c.rim);
  disc(k, cx, cy, LENS.r, c.glass);
}

function spyglassFront(k, veil) {
  const c = INKS.spyglass;
  const { g, t } = k;
  const { cx, cy, r } = LENS;
  if (veil > 0.01) {
    g.save();
    g.beginPath();
    g.arc(cx, cy, r, 0, TAU);
    g.clip();
    g.beginPath();
    g.arc(cx, cy, r - 4, 0, TAU);
    g.arc(cx + 26, cy + 30, r - 4, 0, TAU, true);
    paint(k, rgbaOf('#FFFFFF', 0.2 * veil));
    g.restore();
    disc(k, cx - 86, cy - 80, 16, rgbaOf('#FFFFFF', 0.5 * veil));
    disc(k, cx - 54, cy - 106, 7, rgbaOf('#FFFFFF', 0.5 * veil));
  }
  capsule(k, 468, 522, 556, 556, 34, c.coat);
  pebble(k, 544, 528, 72, 50, 24, c.skin);
  disc(k, 606, 538, 13, c.skinShade);
  humps(k, 618, 36, 9, t * 22, c.crest);
  humps(k, 626, 36, 9, t * 22, c.sea);
  humps(k, 690, 50, 10, -t * 16, c.crest);
  humps(k, 698, 50, 10, -t * 16, c.seaMid);
}

// ---------------------------------------------------------------- world 1: the harbour at sunset

const WINDOW = WORLDS[1].portal;
const LAMP = [WINDOW.cx, WINDOW.cy];
const TOWN_LEFT = [
  [-60, 70, 62, 'house0'], [20, 58, 80, 'house1'], [86, 76, 54, 'house2'], [170, 60, 70, 'house0'],
  [240, 82, 90, 'house1'], [330, 56, 58, 'house2'], [392, 70, 76, 'house0'],
];
const TOWN_RIGHT = [[1020, 64, 66, 'house2'], [1092, 80, 84, 'house0'], [1180, 60, 60, 'house1'], [1248, 74, 78, 'house2']];

function houseRow(k, list, base, salt) {
  const c = INKS.harbour;
  list.forEach(([x, w, h, body], i) => {
    const top = base - h;
    pebble(k, x, top, w, h, 12, c[body]);
    softPoly(k, [[x - 6, top + 4], [x + w / 2, top - 32], [x + w + 6, top + 4]], 8, i % 3 === 1 ? k.accent : c.roof);
    for (let j = 0; j < 2; j++) {
      const lit = hash1d(i * 7 + j + salt, 3) > 0.3 && Math.floor(k.t * 0.7 + hash1d(i + salt, 9) * 5) % 5 !== j;
      pebble(k, x + w * (0.22 + j * 0.36), top + 16, 13, 18, 5, lit ? c.lit : c.unlit);
    }
  });
}

function sailboat(k, x, y, s, hull) {
  const c = INKS.harbour;
  softPoly(k, [[x - 46 * s, y], [x + 46 * s, y], [x + 34 * s, y + 20 * s], [x - 34 * s, y + 20 * s]], 8 * s, hull);
  capsule(k, x, y, x, y - 70 * s, 3 * s, c.roof);
  softPoly(k, [[x + 6 * s, y - 66 * s], [x + 6 * s, y - 8 * s], [x + 46 * s, y - 8 * s]], 6 * s, c.house0);
}

function harbourBack(k) {
  const c = INKS.harbour;
  const D = LAYER_DEPTH.harbour;
  const { g, t } = k;
  const sun = [300, 440];
  layer(k, D.sky, () => {
    [[c.band0, -560], [c.band1, 96], [c.band2, 190], [c.band3, 272], [c.band4, 344], [c.band5, 404]].forEach(([col, y]) => band(k, col, y));
    disc(k, sun[0], sun[1], 190, rgbaOf(c.beam, 0.12));
    disc(k, sun[0], sun[1], 132, rgbaOf(c.beam, 0.16));
    disc(k, sun[0], sun[1], 78, c.sun);
  });
  layer(k, D.cloud, () => {
    capsule(k, 120 + t * 10, 150, 380 + t * 10, 150, 14, tint(c.band1, '#FFFFFF', 0.22));
    capsule(k, 860 - t * 8, 232, 1180 - t * 8, 232, 12, tint(c.band2, '#FFFFFF', 0.22));
    capsule(k, 1040 + t * 6, 118, 1220 + t * 6, 118, 10, tint(c.band1, '#FFFFFF', 0.22));
  });
  layer(k, D.hills, () => {
    blob(k, [[-420, 820], [-400, 500], [-200, 440], [20, 430], [180, 470], [300, 520], [380, 820]], c.hillFar);
    blob(k, [[880, 820], [950, 500], [1080, 440], [1260, 410], [1460, 430], [1700, 500], [1720, 820]], c.hillFar);
    blob(k, [[1000, 820], [1050, 520], [1180, 480], [1320, 500], [1420, 820]], c.hillNear);
  });
  layer(k, D.sea, () => {
    band(k, c.sea, 512);
    for (let j = 0; j < 5; j++) {
      const half = (60 - j * 9) * (0.75 + 0.25 * Math.sin(t * 2.7 + j));
      capsule(k, sun[0] - half, 530 + j * 15, sun[0] + half, 530 + j * 15, 4, tint(c.sea, c.sun, 0.55));
    }
    humps(k, 512, 26, 5, t * 10, c.crest);
    humps(k, 518, 26, 5, t * 10, c.sea);
    sailboat(k, 200 + 6 * Math.sin(t * 0.9), 566 + 4 * Math.sin(t * 2.1), 1, k.accent);
    sailboat(k, 1150 - 5 * Math.sin(t * 0.8), 596 + 3 * Math.sin(t * 1.7 + 1), 0.8, c.house1);
    humps(k, 600, 38, 8, -t * 14, c.crest);
    humps(k, 606, 38, 8, -t * 14, c.seaDeep);
  });
  layer(k, D.town, () => {
    blob(k, [[-420, 660], [-400, 522], [120, 512], [500, 516], [600, 560], [560, 660]], c.hillNear);
    houseRow(k, TOWN_LEFT, 522, 0);
    blob(k, [[940, 680], [960, 548], [1200, 538], [1500, 548], [1700, 680]], c.hillNear);
    houseRow(k, TOWN_RIGHT, 546, 40);
  });

  // lighthouse beams sweep behind the tower
  for (const off of [0, Math.PI]) {
    const a = -0.6 + t * 0.55 + off;
    for (const [spread, alpha] of [[0.075, 0.13], [0.032, 0.13]]) {
      g.beginPath();
      g.moveTo(LAMP[0], LAMP[1]);
      g.arc(LAMP[0], LAMP[1], 1600, a - spread, a + spread);
      g.closePath();
      paint(k, rgbaOf(c.beam, alpha));
    }
  }
  blob(k, [[640, 820], [660, 650], [740, 612], [900, 606], [1000, 640], [1040, 820]], c.rock);
  const tower = [[764, 312], [908, 312], [950, 650], [722, 650]];
  softPoly(k, tower, 12, c.tower);
  g.save();
  softPolyPath(k, tower, 12);
  g.clip();
  for (const y of [372, 470, 568]) pebble(k, 690, y, 300, 44, 22, k.accent);
  g.restore();
  pebble(k, 812, 586, 48, 64, 24, c.lamp);
  for (const y of [426, 524]) {
    disc(k, 836, y, 14, c.lamp);
    disc(k, 836, y, 9, c.lit);
  }
  pebble(k, 760, 316, 152, 16, 8, c.roof);
  capsule(k, 734, 308, 938, 308, 11, c.lamp);
  pebble(k, 750, 192, 172, 116, 20, c.lamp);
  g.beginPath();
  g.arc(836, 194, 80, Math.PI, 0);
  g.closePath();
  paint(k, k.accent);
  capsule(k, 836, 114, 836, 98, 5, c.lamp);
  disc(k, 836, 92, 9, k.accent);
  pebble(k, WINDOW.x, WINDOW.y, WINDOW.w, WINDOW.h, WINDOW.radius, c.lit);
}

function harbourFront(k, veil) {
  const c = INKS.harbour;
  const { t } = k;
  if (veil > 0.01) {
    capsule(k, LAMP[0], WINDOW.y + 2, LAMP[0], WINDOW.y + WINDOW.h - 2, 4.5, rgbaOf(c.lamp, veil));
    capsule(k, WINDOW.x + 2, LAMP[1], WINDOW.x + WINDOW.w - 2, LAMP[1], 4.5, rgbaOf(c.lamp, veil));
  }
  blob(k, [[-420, 820], [-400, 650], [80, 640], [330, 672], [420, 820]], c.rock);
  pebble(k, 60, 606, 26, 44, 12, c.rock);
  pebble(k, 220, 622, 24, 38, 11, c.rock);
  blob(k, [[1060, 820], [1100, 690], [1220, 668], [1380, 700], [1420, 820]], c.rock);
  gull(k, 640 + t * 18, 150 + 5 * Math.sin(t * 2), 18, Math.sin(t * 6.5), c.house0);
  gull(k, 990 - t * 12, 118 + 4 * Math.sin(t * 2.4 + 1), 14, Math.sin(t * 7.3 + 2), c.house0);
}

// ---------------------------------------------------------------- world 2: the keeper's desk in the lamp room

const PAGE = WORLDS[2].portal;
const FRESNEL = [256, 300];
const PORTHOLE = [1062, 232];

function studyBack(k) {
  const c = INKS.study;
  const D = LAYER_DEPTH.study;
  const { g, t } = k;
  layer(k, D.wall, () => {
    band(k, c.wall, -560);
    band(k, c.wallLow, 430);
    band(k, c.floor, 600);
    // the chart pinned to the wall
    shade(k, 8, 10, (col) => pebble(k, 548, 64, 280, 176, 22, col));
    pebble(k, 548, 64, 280, 176, 22, c.chart);
    blob(k, [[600, 120], [640, 100], [690, 118], [676, 160], [624, 166]], c.island);
    blob(k, [[730, 170], [770, 150], [800, 176], [774, 206], [736, 200]], c.island);
    for (let i = 0; i < 7; i++) {
      const u = i / 6;
      disc(k, 640 + 120 * u, 140 + 40 * u - 26 * Math.sin(Math.PI * u), 3.5, c.route);
    }
    capsule(k, 772, 168, 788, 184, 3, c.route);
    capsule(k, 788, 168, 772, 184, 3, c.route);
    disc(k, 566, 82, 7, k.accent);
    disc(k, 810, 82, 7, k.accent);
    // the porthole looks out on the night sea
    const [px, py] = PORTHOLE;
    disc(k, px, py, 124, c.brass);
    disc(k, px, py, 110, c.brassDark);
    for (let i = 0; i < 8; i++) disc(k, px + 117 * Math.cos((i * TAU) / 8), py + 117 * Math.sin((i * TAU) / 8), 4, c.brassDark);
    g.save();
    g.beginPath();
    g.arc(px, py, 100, 0, TAU);
    g.clip();
    disc(k, px, py, 100, c.portSky);
    disc(k, px + 38, py - 42, 22, c.moon);
    humps(k, py + 30, 20, 5, t * 16, c.portSea, py + 120);
    humps(k, py + 66, 26, 6, -t * 12, c.floor, py + 120);
    g.restore();
  });
  layer(k, D.lamp, () => {
    const [lx, ly] = FRESNEL;
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.2);
    disc(k, lx, ly, 250, rgbaOf(c.halo, 0.08 + 0.04 * pulse));
    disc(k, lx, ly, 196, rgbaOf(c.halo, 0.12 + 0.04 * pulse));
    pebble(k, lx - 30, 440, 60, 110, 20, c.brassDark);
    disc(k, lx, ly, 152, c.gold);
    [[138, c.goldLight], [124, c.gold], [108, c.goldLight], [92, c.gold], [74, c.goldLight], [54, c.gold], [32, c.halo]]
      .forEach(([r, col]) => disc(k, lx, ly, r, col));
    g.save();
    g.beginPath();
    g.arc(lx, ly, 152, 0, TAU);
    g.clip();
    const a = t * 0.8;
    const [ux, uy] = [Math.cos(a), Math.sin(a)];
    capsule(k, lx - ux * 170 - uy * 46, ly - uy * 170 + ux * 46, lx + ux * 170 - uy * 46, ly + uy * 170 + ux * 46, 16, rgbaOf('#FFFFFF', 0.3));
    g.restore();
    pebble(k, lx - 60, ly - 166, 120, 28, 14, c.brassDark);
    pebble(k, lx - 60, ly + 144, 120, 28, 14, c.brassDark);
  });

  pebble(k, 210, 600, 40, 320, 16, c.deskShade);
  pebble(k, 1170, 600, 40, 320, 16, c.deskShade);
  pebble(k, 140, 540, 1140, 40, 20, c.desk);
  pebble(k, 170, 572, 1080, 64, 16, c.deskShade);
  // a pocket spyglass lies on the desk
  capsule(k, 226, 526, 300, 523, 13, c.brass);
  capsule(k, 300, 523, 360, 520, 11, c.brassDark);
  capsule(k, 360, 520, 410, 518, 9, c.brass);
  disc(k, 226, 526, 15, c.brassDark);
  // the logbook, open on the illustration
  shade(k, 10, 10, (col) => pebble(k, 428, 384, 476, 178, 24, col));
  pebble(k, 428, 384, 476, 178, 24, k.accent);
  pebble(k, 442, 394, 216, 158, 20, c.page);
  pebble(k, 652, 394, 242, 158, 20, c.page);
  capsule(k, 655, 402, 655, 544, 5, c.pageShade);
  for (let i = 0; i < 7; i++) {
    const len = 150 - hash1d(i, 77) * 60;
    capsule(k, 468, 420 + i * 18, 468 + len, 420 + i * 18, 3.5, c.pageLine);
  }
  pebble(k, PAGE.x, PAGE.y, PAGE.w, PAGE.h, PAGE.radius, c.pageShade);
  // a mug, still steaming
  shade(k, 10, 8, (col) => pebble(k, 968, 466, 86, 92, 24, col));
  ring(k, 1054, 510, 16, 28, c.mug);
  pebble(k, 968, 466, 86, 92, 24, c.mug);
  ellipse(k, 1011, 474, 36, 8, 0, c.coffee);
  for (let i = 0; i < 5; i++) {
    const p = frac(t * 0.45 + i / 5);
    const a = 0.55 * (1 - p) * Math.min(1, p * 6);
    disc(k, 1011 + 14 * Math.sin(p * 7 + i * 1.7), 452 - p * 140, 9 + p * 10, rgbaOf(c.steam, a));
  }
}

function studyFront(k, veil) {
  const { g } = k;
  if (veil <= 0.01) return;
  g.save();
  g.beginPath();
  g.roundRect(PAGE.x, PAGE.y, PAGE.w, PAGE.h, PAGE.radius);
  g.clip();
  capsule(k, PAGE.x + 40, PAGE.y + PAGE.h + 40, PAGE.x + PAGE.w - 30, PAGE.y - 30, 24, rgbaOf('#FFFFFF', 0.16 * veil));
  g.restore();
  capsule(k, 846, 388, 846, 470, 7, rgbaOf(tint(k.accent, '#1C2548', 0.2), veil));
}

// ---------------------------------------------------------------- world 3: a kun surfacing under the moon

const EYE = WORLDS[3].portal;
const MOON = [1050, 160];
const KUN_BODY = [
  [205, 520], [214, 432], [268, 352], [378, 294], [522, 262], [702, 256], [884, 298], [1012, 378],
  [1082, 476], [1092, 600], [640, 640], [200, 604],
];
const KUN_SPOTS = [[640, 300, 12], [700, 334, 9], [760, 306, 14], [822, 350, 10], [884, 334, 8], [596, 338, 8], [946, 392, 11], [704, 282, 7]];

function peng(k, x, y, s, flap, color) {
  const lift = flap * 34 * s;
  ellipse(k, x, y, 34 * s, 12 * s, -0.08, color);
  disc(k, x - 34 * s, y - 6 * s, 10 * s, color);
  softPoly(k, [[x - 44 * s, y - 8 * s], [x - 60 * s, y - 2 * s], [x - 42 * s, y]], 2 * s, color);
  blob(k, [[x - 14 * s, y - 4 * s], [x + 6 * s, y - 40 * s - lift], [x + 40 * s, y - 70 * s - lift * 1.4], [x + 22 * s, y - 24 * s - lift * 0.5], [x + 14 * s, y]], color);
  blob(k, [[x - 10 * s, y + 2 * s], [x - 2 * s, y - 30 * s - lift * 0.6], [x - 24 * s, y - 58 * s - lift], [x - 6 * s, y - 12 * s], [x + 6 * s, y + 4 * s]], color);
  softPoly(k, [[x + 30 * s, y - 4 * s], [x + 66 * s, y - 16 * s], [x + 58 * s, y + 4 * s], [x + 66 * s, y + 18 * s], [x + 30 * s, y + 6 * s]], 4 * s, color);
}

function kunBack(k) {
  const c = INKS.kun;
  const D = LAYER_DEPTH.kun;
  const { g, t } = k;
  layer(k, D.sky, () => {
    [[c.sky0, -560], [c.sky1, 90], [c.sky2, 210], [c.sky3, 330]].forEach(([col, y]) => band(k, col, y));
    disc(k, MOON[0], MOON[1], 170, rgbaOf(c.moon, 0.07));
    disc(k, MOON[0], MOON[1], 116, rgbaOf(c.moon, 0.1));
    disc(k, MOON[0], MOON[1], 64, c.moon);
    const crater = tint(c.moon, c.sky3, 0.16);
    disc(k, MOON[0] - 20, MOON[1] - 12, 12, crater);
    disc(k, MOON[0] + 22, MOON[1] + 18, 9, crater);
    disc(k, MOON[0] + 10, MOON[1] - 28, 6, crater);
  });
  layer(k, D.stars, () => {
    for (let i = 0; i < 30; i++) {
      const x = -100 + hash1d(i, 11) * 1480;
      const y = -80 + hash1d(i, 23) * 420;
      const r = 3 + hash1d(i, 37) * 5;
      const tw = 0.65 + 0.35 * Math.sin(t * 2.6 + i * 1.3);
      if (r > 5.5) sparkle(k, x, y, r * tw * 1.8, c.star);
      else disc(k, x, y, r * 0.5 * tw, c.star);
    }
  });
  layer(k, D.peng, () => peng(k, 1380 - t * 78, 250 + 14 * Math.sin(t * 0.9), 1, Math.sin(t * 4.2), c.peng));
  layer(k, D.sea, () => {
    band(k, c.sea, 430);
    for (let j = 0; j < 5; j++) {
      const half = (54 - j * 8) * (0.75 + 0.25 * Math.sin(t * 2.4 + j * 1.1));
      capsule(k, MOON[0] - half, 448 + j * 15, MOON[0] + half, 448 + j * 15, 4, tint(c.sea, c.moon, 0.5));
    }
    humps(k, 430, 24, 5, t * 12, c.crest);
    humps(k, 436, 24, 5, t * 12, c.sea);
    humps(k, 520, 34, 8, -t * 16, c.crest);
    humps(k, 527, 34, 8, -t * 16, c.seaMid);
  });

  // tail flukes rise behind, the body breaks the water in front
  const sway = 6 * Math.sin(t * 1.2);
  blob(k, [[1150, 560], [1166 + sway * 0.3, 452], [1120 + sway, 380], [1180 + sway, 404], [1214 + sway, 352], [1246 + sway, 404],
    [1300 + sway, 384], [1262 + sway * 0.3, 460], [1250, 560]], c.back);
  // the spout
  const top = 112 + 8 * Math.sin(t * 5.3);
  capsule(k, 600, 262, 600, top + 30, 13, c.spout);
  disc(k, 600, top + 18, 30, c.spout);
  disc(k, 572, top + 30, 20, c.spout);
  disc(k, 628, top + 28, 22, c.spout);
  for (let i = 0; i < 12; i++) {
    const p = frac(t * 0.9 + i / 12);
    const side = i % 2 ? -1 : 1;
    disc(k, 600 + side * (26 + 130 * p), top + 20 - 70 * p + 230 * p * p, 9 * (1 - p * 0.6), c.spout);
  }
  softPoly(k, [[770, 268], [842, 186], [880, 288]], 14, c.back);
  blob(k, KUN_BODY, c.body);
  g.save();
  blobPath(k, KUN_BODY);
  g.clip();
  ellipse(k, 700, 226, 460, 90, 0, c.back);
  ellipse(k, 600, 650, 560, 150, 0, c.belly);
  g.restore();
  for (const [x, y, r] of KUN_SPOTS) disc(k, x, y, r, c.spot);
  // throat pleats: lighter capsules following the jaw
  for (let i = 0; i < 4; i++) arcBand(k, 330, 368, 152 + i * 16, 0.38 * Math.PI, 0.6 * Math.PI, 6, tint(c.body, c.belly, 0.45));
  arcBand(k, 330, 368, 140, 0.5 * Math.PI, 0.86 * Math.PI, 7, c.iris);
  blob(k, [[560, 505], [650, 520], [716, 590], [626, 596], [566, 560]], c.back);
  // the eye sits in stepped rings of the body colour, the flat way of saying "look here"
  haloSteps(c.body, c.belly, 3).forEach((col, i) => disc(k, EYE.cx, EYE.cy, 128 - i * 14, col));
  disc(k, EYE.cx, EYE.cy, 82, c.sclera);
  disc(k, EYE.cx, EYE.cy, 68, c.iris);
  disc(k, EYE.cx, EYE.cy, EYE.r, c.iris);
}

function kunFront(k, veil) {
  const c = INKS.kun;
  const { t } = k;
  if (veil > 0.01) {
    disc(k, EYE.cx + 26, EYE.cy - 28, 13, rgbaOf('#FFFFFF', 0.9 * veil));
    disc(k, EYE.cx - 22, EYE.cy + 24, 6, rgbaOf('#FFFFFF', 0.6 * veil));
  }
  humps(k, 536, 30, 8, t * 20, c.crest);
  humps(k, 543, 30, 8, t * 20, c.sea);
  const foam = tint(c.crest, '#FFFFFF', 0.4);
  for (let i = 0; i < 9; i++) disc(k, 230 + i * 104, 540 + 3 * Math.sin(t * 3 + i), 8 + 5 * hash1d(i, 5), foam);
  humps(k, 610, 40, 9, -t * 14, c.crest);
  humps(k, 617, 40, 9, -t * 14, c.seaMid);
  humps(k, 690, 50, 10, t * 18, c.crest);
  humps(k, 698, 50, 10, t * 18, c.seaDeep);
}

// ---------------------------------------------------------------- nesting, title, frame

const ART = Object.freeze({
  spyglass: { back: spyglassBack, front: spyglassFront },
  harbour: { back: harbourBack, front: harbourFront },
  study: { back: studyBack, front: studyFront },
  kun: { back: kunBack, front: kunFront },
});

/** Clip path of a portal. Frames grow by 0.3 × their corner radius so the rounded corners clear the screen at hand-over. */
function portalPath(g, P) {
  g.beginPath();
  if (P.shape === 'circle') {
    g.arc(P.cx, P.cy, P.r, 0, TAU);
    return;
  }
  const m = P.radius * 0.3;
  g.roundRect(P.x - m, P.y - m, P.w + 2 * m, P.h + 2 * m, P.radius);
}

function drawWorld(k, level, nest, screenScale, veil) {
  const W = WORLDS[level % WORLDS.length];
  const art = ART[W.key];
  art.back(k);
  const P = W.portal;
  if (nest < MAX_NEST && P.w * screenScale > 2) {
    const g = k.g;
    g.save();
    portalPath(g, P);
    g.clip();
    g.translate(P.x, P.y);
    g.scale(P.s, P.s);
    drawWorld({ ...k, live: false, z: 1 }, (level + 1) % WORLDS.length, nest + 1, screenScale * P.s, 1);
    g.restore();
  }
  art.front(k, veil);
}

function titlePlate(k, st) {
  const T = st.title;
  const c = INKS.spyglass;
  const g = k.g;
  if (T.plateAlpha > 0) {
    g.save();
    g.globalAlpha = T.plateAlpha;
    g.translate(1012, 236);
    g.scale(T.plate, T.plate);
    shade(k, 8, 10, (col) => pebble(k, -170, -76, 340, 152, 76, col));
    pebble(k, -170, -76, 340, 152, 76, c.cream);
    g.font = `900 92px "${FACES.sans}"`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = c.coat;
    g.fillText(ON_SCREEN.title, 0, 6);
    g.restore();
  }
  if (T.sealAlpha > 0) {
    g.save();
    g.globalAlpha = T.sealAlpha;
    g.translate(1166, 318);
    g.scale(T.seal, T.seal);
    disc(k, 0, 0, 48, k.accent);
    g.font = `400 34px "${FACES.brush}"`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = c.cream;
    g.fillText(ON_SCREEN.seal, 0, 2);
    g.restore();
  }
}

/** Paint one full frame of the film for a given state (a pure function of that state). */
export function paintFrame(g, size, st) {
  const [W, H] = size;
  const k = kit(g, st, true);
  const z = st.zoom;
  const [fx, fy] = st.focus;
  g.save();
  g.scale(W / DESIGN_W, H / DESIGN_H);
  g.save();
  g.transform(z, 0, 0, z, fx * (1 - z), fy * (1 - z));
  drawWorld(k, st.level, 0, z, st.veil);
  g.restore();
  titlePlate(k, st);
  g.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;
  return {
    apply(frame, dt = 0) {
      state = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      // the film is already pure vector; the flattening pass is for footage brought into this look
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        paintFrame(ctx2d, size, externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState);
      },
      /** Flatten any RGBA frame toward the inks of the world currently on screen (strength = flatten). */
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        checkRgba(rgba, size, CARD_ID);
        return applyPosterizePalette(rgba, size, { palette: state.palette, strength: params.flatten });
      },
    },
    dispose() {
      state = null;
    },
  };
}
