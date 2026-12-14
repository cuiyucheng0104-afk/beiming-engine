// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 briefing-board 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/briefing-board/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/pinned-spec-panel comp side: Canvas2D renderer for the 10 s briefing film on one enamel board, and a pure-JS
// filter that pins any RGBA frame to the board as a graded photo print.
// Layers, back to front: wall -> aluminium frame -> enamel (window fall-off, erased ghosts) -> marker ink (multiply)
// -> cut-outs and pinned prints (height, one window light) -> props (tags, magnets, ruler, stamp, eraser) -> tray
// -> screen: sliding reflection, cloud shadow, grain, smear along the camera's motion.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BENCH, BOARD, BOAT, BOAT_SIDE, HOME, KUN, LETTERING, LIMIT_X, PX_PER_KM, REACH_KM, ROUTES, ROWS, STAMP_AT, evaluate, pointAlong,
} from './evaluate.mjs';

// Faces: every one is a repo font subset. Marker lettering is one single-weight face.
export const FACES = Object.freeze({
  marker: { family: 'NotoSansSC', weight: 500 },
  print: { family: 'NotoSansSC', weight: 700 },
  printLight: { family: 'NotoSansSC', weight: 400 },
  heavy: { family: 'NotoSansSC', weight: 900 },
  figures: { family: 'Barlow', weight: 500 },
  brush: { family: 'MaShanZheng', weight: 400 },
});

const GRAPHITE = [36, 40, 47];
const DRAFT_GREY = [116, 121, 128];
const WALL = [138, 134, 126];
const PAPER = [250, 249, 244];
const LIGHT = Object.freeze([0.54, 0.84]); // one window, top-left: every shadow falls down-right
const CAM_HEIGHT = 1500; // camera height above the board at zoom 1, in board px (sets the parallax)

const ROUTE = Object.fromEntries(ROUTES.map((r) => [r.id, r]));
const COAST = Object.freeze([[690, 140], [850, 214], [1000, 258], [1130, 288], [1196, 298], [1304, 298], [1420, 272], [1560, 232], [1720, 204], [1900, 192]]);
const RIGHT = Object.freeze({
  prints: [
    { kind: 'mouth', x: 2200, y: 118, w: 300, h: 210, rot: -0.025, magnets: [[20, 18], [280, 18]] },
    { kind: 'boat', x: 2545, y: 136, w: 290, h: 200, rot: 0.018, magnets: [[145, 16]] },
    { kind: 'kun', x: 2872, y: 116, w: 300, h: 214, rot: -0.012, magnets: [[20, 18], [280, 18]] },
  ],
  source: { x: 2200, y: 420, w: 400, h: 300, rot: 0.01 },
  noteA: { x: 2660, y: 448, w: 250, h: 160, rot: 0.03 },
  noteB: { x: 2955, y: 456, w: 200, h: 150, rot: -0.035 },
  verdict: { x: 2245, y: 1075, px: 250 },
  leader: [[1318, 1362], [1990, 1362], [2232, 1002]],
  clock: { x: 2330, y: 1368, r: 88 },
  endCard: { x: 2640, y: 1252, w: 500, h: 420, rot: 0.008 },
});

const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function newCanvas(host, w, h) {
  const doc = host?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${card.id}: no canvas available for offscreen layers`);
}

// ---------------------------------------------------------------- camera placement with height parallax

function placeAt(g, cam, z, size) {
  const [w, h] = size;
  const dist = CAM_HEIGHT / cam.zoom;
  const s = (cam.zoom * dist) / Math.max(dist * 0.25, dist - z);
  const c = Math.cos(cam.roll) * s, n = Math.sin(cam.roll) * s;
  g.setTransform(c, n, -n, c, w / 2 + cam.ox - (c * cam.x - n * cam.y), h / 2 + cam.oy - (n * cam.x + c * cam.y));
  return s;
}

function shadowFor(g, s, z, lift, strength = 0.3) {
  const off = lift + z * 0.3;
  g.shadowColor = `rgba(44,38,30,${strength})`;
  g.shadowOffsetX = LIGHT[0] * off * s;
  g.shadowOffsetY = LIGHT[1] * off * s;
  g.shadowBlur = (3 + lift * 0.55 + z * 0.22) * s;
}

function clearShadow(g) {
  g.shadowColor = 'rgba(0,0,0,0)';
  g.shadowBlur = 0;
  g.shadowOffsetX = 0;
  g.shadowOffsetY = 0;
}

// ---------------------------------------------------------------- lettering (the only place text is set)

/**
 * Set one LETTERING entry. Marker lettering is revealed glyph by glyph by a left-to-right wipe, each glyph with a
 * seeded tilt and baseline wobble; printed faces sit straight. Returns the run's left edge and width.
 */
function letter(g, key, x, y, px, opts = {}) {
  const spec = LETTERING[key];
  const face = FACES[spec.face];
  const { colors = null, color = GRAPHITE, alpha = 1, progress = 1, align = 'left', wobble = spec.face === 'marker', seed = key } = opts;
  g.font = `${face.weight} ${px}px "${face.family}"`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  const glyphs = [...spec.text];
  const widths = glyphs.map((ch) => g.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0);
  const left = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  const revealed = clamp(progress) * glyphs.length;
  let cx = left;
  for (let i = 0; i < glyphs.length; i++) {
    const q = clamp(revealed - i);
    if (q <= 0) break;
    const w = widths[i];
    const tilt = wobble ? (hash1d(i, seed) - 0.5) * 0.09 : 0;
    const dy = wobble ? (hash1d(i + 17, seed) - 0.5) * px * 0.07 : 0;
    const ink = colors ? colors[Math.min(i, colors.length - 1)] : color;
    g.save();
    if (q < 1) {
      g.beginPath();
      g.rect(cx - px * 0.1, y - px * 1.25, (w + px * 0.2) * q, px * 1.7);
      g.clip();
    }
    g.translate(cx + w / 2, y + dy);
    g.rotate(tilt);
    g.fillStyle = rgba(ink, alpha);
    g.fillText(glyphs[i], -w / 2, 0);
    g.restore();
    if (q < 1 && wobble) wetTip(g, cx + w * q, y - px * 0.35, px * 0.06);
    cx += w;
  }
  return { left, width: total };
}

// ---------------------------------------------------------------- marker ink

const lengthsMemo = new WeakMap();
function lengthsOf(pts) {
  if (!lengthsMemo.has(pts)) {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    lengthsMemo.set(pts, cum);
  }
  return lengthsMemo.get(pts);
}

/** Points of a polyline between fractions q0 and q1 of its length. */
function cutPath(pts, q0, q1) {
  const cum = lengthsOf(pts);
  const total = cum[cum.length - 1];
  const a = clamp(q0) * total, b = clamp(q1) * total;
  const at = (d) => {
    for (let i = 1; i < pts.length; i++) {
      if (cum[i] >= d) {
        const k = (d - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
        return [lerp(pts[i - 1][0], pts[i][0], k), lerp(pts[i - 1][1], pts[i][1], k)];
      }
    }
    return pts[pts.length - 1];
  };
  const out = [at(a)];
  for (let i = 1; i < pts.length - 1; i++) if (cum[i] > a && cum[i] < b) out.push(pts[i]);
  out.push(at(b));
  return out;
}

function tracePath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
}

function wetTip(g, x, y, r) {
  g.save();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = 'rgba(255,255,255,0.75)';
  g.beginPath();
  g.arc(x - r * 0.4, y - r * 0.4, Math.max(1, r), 0, TAU);
  g.fill();
  g.restore();
}

/** Felt-tip stroke: multiplied flat colour at about 90 %, a lighter core, round caps, a wet glint while drawing. */
function marker(g, pts, q, color, width, { dash = null, alpha = 0.9, from = 0 } = {}) {
  if (q <= from || pts.length < 2) return;
  const run = cutPath(pts, from, q);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (dash) g.setLineDash(dash);
  g.globalCompositeOperation = 'multiply';
  g.strokeStyle = rgba(color, alpha);
  g.lineWidth = width;
  tracePath(g, run);
  g.stroke();
  if (!dash) {
    g.globalCompositeOperation = 'source-over';
    g.strokeStyle = rgba(mixRgb(color, [255, 255, 255], 0.32), 0.3);
    g.lineWidth = width * 0.36;
    tracePath(g, run);
    g.stroke();
  }
  g.restore();
  if (q < 1) {
    const tip = run[run.length - 1];
    wetTip(g, tip[0], tip[1], width * 0.32);
  }
}

/** What an eraser leaves: a soft, wide, faint trace of the stroke. */
function ghostOf(g, pts, q0, q1, color, width, level) {
  if (q1 <= q0 || level <= 0) return;
  const run = cutPath(pts, q0, q1);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.globalCompositeOperation = 'multiply';
  for (const [wMul, aMul] of [[2.6, 0.45], [1.3, 0.9]]) {
    g.strokeStyle = rgba(color, level * aMul);
    g.lineWidth = width * wMul;
    tracePath(g, run);
    g.stroke();
  }
  g.restore();
}

function arrowHead(g, x, y, angle, color, width) {
  const len = width * 4.4;
  marker(g, [[x + Math.cos(angle + 2.7) * len, y + Math.sin(angle + 2.7) * len], [x, y], [x + Math.cos(angle - 2.7) * len, y + Math.sin(angle - 2.7) * len]], 1, color, width * 0.85);
}

/** Dimension line drawn from x0 toward x1: extension ticks, open arrowheads, the far head taps on at arrival. */
function dimension(g, x0, x1, y, q, color, width) {
  if (q <= 0) return;
  marker(g, [[x0, y - 38], [x0, y + 38]], 1, color, width * 0.6);
  arrowHead(g, x0, y, Math.PI, color, width);
  marker(g, [[x0, y], [x1, y]], q, color, width);
  if (q >= 1) {
    marker(g, [[x1, y - 38], [x1, y + 38]], 1, color, width * 0.6);
    arrowHead(g, x1, y, 0, color, width);
  }
}

function circledFigure(g, key, x, y, r, color, alpha = 1, inkStyle = true) {
  if (inkStyle) {
    const loop = [];
    for (let i = 0; i <= 28; i++) {
      const a = -1.2 + (i / 28) * (TAU + 0.35);
      loop.push([x + Math.cos(a) * r * (1 + 0.04 * Math.sin(i)), y + Math.sin(a) * r]);
    }
    marker(g, loop, 1, color, Math.max(3, r * 0.16), { alpha: 0.9 * alpha });
  } else {
    g.save();
    g.strokeStyle = rgba(color, alpha);
    g.lineWidth = Math.max(2, r * 0.12);
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.stroke();
    g.restore();
  }
  letter(g, key, x, y + r * 0.42, r * 1.2, { color, alpha, align: 'center', wobble: false });
}

// ---------------------------------------------------------------- photographs and cut-outs (made once, one grade)

/** Shared print grade: a little less saturation, a touch warmer, lifted blacks. */
function gradePixels(img) {
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    const l = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
    const k = 0.76;
    d[i] = 20 + (l + (r - l) * k + 7) * 0.9;
    d[i + 1] = 20 + (l + (gg - l) * k + 2) * 0.9;
    d[i + 2] = 18 + (l + (b - l) * k - 6) * 0.9;
  }
  return img;
}

function finishPhoto(cv) {
  const g = cv.getContext('2d');
  g.putImageData(gradePixels(g.getImageData(0, 0, cv.width, cv.height)), 0, 0);
  return cv;
}

function paintSky(g, w, h, top, low, horizon) {
  const grd = g.createLinearGradient(0, 0, 0, h * horizon);
  grd.addColorStop(0, rgba(top));
  grd.addColorStop(1, rgba(low));
  g.fillStyle = grd;
  g.fillRect(0, 0, w, h * horizon + 1);
}

function paintSea(g, w, h, horizon, far, near, seed) {
  const grd = g.createLinearGradient(0, h * horizon, 0, h);
  grd.addColorStop(0, rgba(far));
  grd.addColorStop(1, rgba(near));
  g.fillStyle = grd;
  g.fillRect(0, h * horizon, w, h * (1 - horizon) + 1);
  for (let i = 0; i < 90; i++) {
    const y = h * horizon + (h * (1 - horizon)) * hash1d(i, seed) ** 1.6;
    const x = w * hash1d(i + 400, seed);
    const len = 6 + 30 * hash1d(i + 900, seed) * ((y - h * horizon) / (h * (1 - horizon)) + 0.3);
    g.strokeStyle = hash1d(i + 77, seed) > 0.5 ? 'rgba(235,240,240,0.22)' : 'rgba(30,45,55,0.18)';
    g.lineWidth = 1 + (y - h * horizon) / h * 2;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + len, y);
    g.stroke();
  }
}

function paintPhoto(host, kind, w, h) {
  const cv = newCanvas(host, w, h);
  const g = cv.getContext('2d');
  if (kind === 'mouth') {
    paintSky(g, w, h, [178, 196, 210], [226, 224, 214], 0.5);
    g.fillStyle = rgba([96, 110, 102]);
    g.beginPath();
    g.moveTo(0, h * 0.5);
    for (let x = 0; x <= w; x += 6) g.lineTo(x, h * 0.47 - 14 * valueNoise2d(x / 40, 0.5, 31) - (x > w * 0.6 ? 10 : 0));
    g.lineTo(w, h * 0.5);
    g.fill();
    paintSea(g, w, h, 0.5, [94, 120, 136], [128, 148, 156], 41);
    g.fillStyle = rgba([118, 114, 104]);
    g.fillRect(0, h * 0.53, w * 0.6, h * 0.05);
    g.fillStyle = rgba([168, 162, 150]);
    g.fillRect(0, h * 0.53, w * 0.6, h * 0.012);
    const lx = w * 0.57;
    g.fillStyle = rgba([238, 236, 228]);
    g.fillRect(lx, h * 0.33, w * 0.04, h * 0.21);
    g.fillStyle = rgba([186, 58, 44]);
    g.fillRect(lx, h * 0.4, w * 0.04, h * 0.04);
    g.fillStyle = rgba([50, 52, 54]);
    g.fillRect(lx - w * 0.004, h * 0.3, w * 0.048, h * 0.035);
  } else if (kind === 'boat') {
    paintSky(g, w, h, [196, 206, 212], [228, 226, 216], 0.6);
    paintSea(g, w, h, 0.6, [86, 112, 126], [122, 142, 150], 53);
    const wl = h * 0.7;
    g.fillStyle = rgba([60, 68, 70], 0.45);
    g.fillRect(w * 0.24, wl, w * 0.52, h * 0.12);
    g.fillStyle = rgba([40, 84, 90]);
    g.beginPath();
    g.moveTo(w * 0.2, wl - h * 0.12);
    g.lineTo(w * 0.8, wl - h * 0.15);
    g.lineTo(w * 0.74, wl);
    g.lineTo(w * 0.26, wl);
    g.closePath();
    g.fill();
    g.fillStyle = rgba([230, 228, 218]);
    g.fillRect(w * 0.22, wl - h * 0.12, w * 0.56, h * 0.018);
    g.fillStyle = rgba([212, 200, 176]);
    g.fillRect(w * 0.32, wl - h * 0.27, w * 0.2, h * 0.15);
    g.fillStyle = rgba([52, 58, 62]);
    for (let i = 0; i < 3; i++) g.fillRect(w * (0.34 + i * 0.06), wl - h * 0.24, w * 0.035, h * 0.04);
    g.strokeStyle = rgba([60, 58, 54]);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(w * 0.6, wl - h * 0.14);
    g.lineTo(w * 0.6, h * 0.16);
    g.lineTo(w * 0.78, wl - h * 0.15);
    g.moveTo(w * 0.6, h * 0.16);
    g.lineTo(w * 0.3, wl - h * 0.27);
    g.stroke();
    g.fillStyle = rgba([226, 112, 42]);
    for (let i = 0; i < 4; i++) {
      g.beginPath();
      g.arc(w * (0.3 + i * 0.12), wl - h * 0.08, w * 0.012, 0, TAU);
      g.fill();
    }
  } else {
    paintSky(g, w, h, [138, 132, 156], [226, 186, 152], 0.5);
    paintSea(g, w, h, 0.5, [70, 80, 96], [44, 56, 70], 67);
    g.fillStyle = rgba([34, 42, 52]);
    g.beginPath();
    g.moveTo(w * 0.12, h * 0.62);
    g.bezierCurveTo(w * 0.3, h * 0.28, w * 0.7, h * 0.22, w * 0.96, h * 0.56);
    g.lineTo(w * 0.96, h * 0.64);
    g.closePath();
    g.fill();
    g.strokeStyle = 'rgba(236,196,156,0.65)';
    g.lineWidth = 2.2;
    g.beginPath();
    g.moveTo(w * 0.16, h * 0.56);
    g.bezierCurveTo(w * 0.32, h * 0.29, w * 0.68, h * 0.23, w * 0.93, h * 0.53);
    g.stroke();
    for (let i = 0; i < 70; i++) {
      const x = w * (0.1 + 0.88 * hash1d(i, 'spray'));
      const y = h * (0.6 + 0.06 * hash1d(i + 5, 'spray'));
      g.fillStyle = `rgba(240,240,236,${0.25 + 0.5 * hash1d(i + 9, 'spray')})`;
      g.beginPath();
      g.arc(x, y, 1 + 3 * hash1d(i + 13, 'spray'), 0, TAU);
      g.fill();
    }
    const mist = g.createRadialGradient(w * 0.66, h * 0.16, 2, w * 0.66, h * 0.16, h * 0.18);
    mist.addColorStop(0, 'rgba(240,236,230,0.7)');
    mist.addColorStop(1, 'rgba(240,236,230,0)');
    g.fillStyle = mist;
    g.fillRect(0, 0, w, h * 0.4);
    g.fillStyle = rgba([30, 30, 34]);
    g.fillRect(w * 0.05, h * 0.49, w * 0.03, h * 0.012);
    g.fillRect(w * 0.062, h * 0.46, w * 0.004, h * 0.03);
  }
  return finishPhoto(cv);
}

/** Top-down fishing boat, cut out clean, at twice its board size. */
function paintBoatCut(host) {
  const S = 2;
  const cv = newCanvas(host, BOAT.w * S + 16, BOAT.h * S + 16);
  const g = cv.getContext('2d');
  g.translate(cv.width / 2, cv.height / 2);
  g.scale(S * BOAT.w / 160, S * BOAT.h / 62);
  const hull = () => {
    g.beginPath();
    g.moveTo(-74, -24);
    g.bezierCurveTo(-20, -33, 42, -30, 80, 0);
    g.bezierCurveTo(42, 30, -20, 33, -74, 24);
    g.quadraticCurveTo(-80, 0, -74, -24);
    g.closePath();
  };
  hull();
  const wood = g.createLinearGradient(0, -30, 0, 30);
  wood.addColorStop(0, rgba([184, 132, 84]));
  wood.addColorStop(1, rgba([120, 78, 46]));
  g.fillStyle = wood;
  g.fill();
  g.save();
  g.scale(0.86, 0.8);
  hull();
  g.fillStyle = rgba([206, 170, 122]);
  g.fill();
  g.clip();
  g.strokeStyle = 'rgba(112,78,48,0.45)';
  g.lineWidth = 0.9;
  for (let y = -30; y <= 30; y += 5.5) {
    g.beginPath();
    g.moveTo(-80, y);
    g.lineTo(80, y);
    g.stroke();
  }
  g.restore();
  hull();
  g.strokeStyle = rgba([66, 42, 24]);
  g.lineWidth = 1.6;
  g.stroke();
  g.fillStyle = rgba([118, 152, 150]);
  g.fillRect(-54, -15, 42, 30);
  g.fillStyle = 'rgba(255,255,255,0.35)';
  g.fillRect(-54, -15, 42, 3);
  g.fillStyle = 'rgba(20,30,30,0.3)';
  g.fillRect(-54, 12, 42, 3);
  g.strokeStyle = rgba([224, 206, 160]);
  g.lineWidth = 2;
  g.beginPath();
  g.arc(36, 9, 6, 0, TAU);
  g.stroke();
  g.fillStyle = rgba([70, 88, 64]);
  g.beginPath();
  g.ellipse(26, -11, 12, 7, 0.3, 0, TAU);
  g.fill();
  g.fillStyle = rgba([40, 36, 32]);
  g.beginPath();
  g.arc(8, 0, 3, 0, TAU);
  g.fill();
  g.fillStyle = rgba([232, 116, 40]);
  for (const [bx, by] of [[-66, -14], [-66, 14], [-30, -24]]) {
    g.beginPath();
    g.arc(bx, by, 3.2, 0, TAU);
    g.fill();
  }
  return finishPhoto(cv);
}

/** Side-view fishing boat, cut out clean, bow to the right, at twice its board size. */
function paintBoatSideCut(host) {
  const S = 2, L = 236, H = 110, k = BOAT_SIDE.length / L; // drawn on a 236 x 110 grid, scaled to the board size
  const cv = newCanvas(host, Math.round(L * k * S), Math.round(H * k * S));
  const g = cv.getContext('2d');
  g.scale(S * k, S * k);
  const wl = H - 8;
  g.fillStyle = rgba([150, 58, 40]);
  g.beginPath();
  g.moveTo(14, wl - 16);
  g.lineTo(L - 6, wl - 20);
  g.quadraticCurveTo(L - 22, wl + 2, L - 40, wl + 4);
  g.lineTo(30, wl + 4);
  g.closePath();
  g.fill();
  g.fillStyle = rgba([38, 82, 92]);
  g.beginPath();
  g.moveTo(6, wl - 44);
  g.quadraticCurveTo(L * 0.5, wl - 36, L, wl - 56);
  g.lineTo(L - 6, wl - 20);
  g.lineTo(14, wl - 16);
  g.closePath();
  g.fill();
  g.fillStyle = rgba([236, 234, 224]);
  g.beginPath();
  g.moveTo(8, wl - 44);
  g.quadraticCurveTo(L * 0.5, wl - 36, L - 2, wl - 55);
  g.lineTo(L - 3, wl - 51);
  g.quadraticCurveTo(L * 0.5, wl - 31, 9, wl - 39);
  g.closePath();
  g.fill();
  g.fillStyle = rgba([218, 206, 180]);
  g.fillRect(36, wl - 78, 70, 38);
  g.fillStyle = rgba([196, 182, 154]);
  g.fillRect(36, wl - 82, 74, 6);
  g.fillStyle = rgba([44, 54, 60]);
  for (let i = 0; i < 3; i++) g.fillRect(44 + i * 21, wl - 70, 14, 12);
  g.strokeStyle = rgba([54, 52, 48]);
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(138, wl - 40);
  g.lineTo(138, 6);
  g.lineTo(L - 10, wl - 54);
  g.moveTo(138, 6);
  g.lineTo(70, wl - 82);
  g.moveTo(138, 30);
  g.lineTo(186, 30);
  g.stroke();
  g.fillStyle = rgba([228, 114, 40]);
  for (let i = 0; i < 4; i++) {
    g.beginPath();
    g.arc(130 + i * 22, wl - 30, 4.5, 0, TAU);
    g.fill();
  }
  return finishPhoto(cv);
}

/** Top-down Kun breaking the surface, foam included in the cut, at twice its board size. */
function paintKunCut(host) {
  const S = 2;
  const cv = newCanvas(host, KUN.w * S + 100, KUN.h * S + 140);
  const g = cv.getContext('2d');
  g.translate(cv.width / 2, cv.height / 2);
  g.scale(S * KUN.w / 340, S * KUN.h / 128);
  const body = () => {
    g.beginPath();
    g.moveTo(152, 0);
    g.bezierCurveTo(152, -44, 70, -58, -10, -52);
    g.bezierCurveTo(-80, -46, -126, -20, -146, -8);
    g.quadraticCurveTo(-162, -30, -188, -44);
    g.quadraticCurveTo(-176, -12, -166, 0);
    g.quadraticCurveTo(-176, 12, -188, 44);
    g.quadraticCurveTo(-162, 30, -146, 8);
    g.bezierCurveTo(-126, 20, -80, 46, -10, 52);
    g.bezierCurveTo(70, 58, 152, 44, 152, 0);
    g.closePath();
  };
  for (let i = 0; i < 160; i++) {
    const a = hash1d(i, 'foam') * TAU;
    const rx = 150 + 14 * hash1d(i + 3, 'foam'), ry = 56 + 10 * hash1d(i + 7, 'foam');
    g.fillStyle = `rgba(244,246,244,${0.35 + 0.45 * hash1d(i + 11, 'foam')})`;
    g.beginPath();
    g.arc(Math.cos(a) * rx - 8, Math.sin(a) * ry, 3 + 6 * hash1d(i + 19, 'foam'), 0, TAU);
    g.fill();
  }
  body();
  const skin = g.createLinearGradient(0, -56, 0, 56);
  skin.addColorStop(0, rgba([58, 74, 90]));
  skin.addColorStop(0.45, rgba([74, 92, 106]));
  skin.addColorStop(1, rgba([40, 52, 64]));
  g.fillStyle = skin;
  g.fill();
  g.save();
  body();
  g.clip();
  for (let i = 0; i < 120; i++) {
    const x = -150 + 300 * hash1d(i, 'spots'), y = -50 + 100 * hash1d(i + 1, 'spots');
    g.fillStyle = `rgba(200,210,214,${0.08 + 0.18 * hash1d(i + 2, 'spots')})`;
    g.beginPath();
    g.arc(x, y, 1.5 + 4 * hash1d(i + 3, 'spots'), 0, TAU);
    g.fill();
  }
  g.strokeStyle = 'rgba(220,232,236,0.45)';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(-130, -2);
  g.bezierCurveTo(-40, -8, 60, -8, 140, -3);
  g.stroke();
  g.restore();
  g.fillStyle = rgba([46, 58, 70]);
  for (const sgn of [-1, 1]) {
    g.beginPath();
    g.moveTo(52, sgn * 44);
    g.quadraticCurveTo(20, sgn * 92, -12, sgn * 88);
    g.quadraticCurveTo(14, sgn * 60, 30, sgn * 46);
    g.closePath();
    g.fill();
  }
  g.fillStyle = rgba([22, 28, 34]);
  g.beginPath();
  g.ellipse(100, 0, 5, 3, 0, 0, TAU);
  g.fill();
  return finishPhoto(cv);
}

/** Pitted rubber-stamp impression in the decision red. */
function paintStamp(host, red) {
  const cv = newCanvas(host, 280, 140);
  const g = cv.getContext('2d');
  g.strokeStyle = rgba(red);
  g.lineWidth = 9;
  g.beginPath();
  g.roundRect(8, 8, 264, 124, 14);
  g.stroke();
  g.lineWidth = 2.5;
  g.beginPath();
  g.roundRect(20, 20, 240, 100, 8);
  g.stroke();
  letter(g, 'stamp', 140, 102, 82, { color: red, align: 'center', wobble: false });
  const img = g.getImageData(0, 0, 280, 140);
  const d = img.data;
  for (let y = 0, i = 0; y < 140; y++) {
    for (let x = 0; x < 280; x++, i += 4) {
      const n = valueNoise2d(x / 9, y / 9, 811);
      const pit = hash2d(x, y, 977) > 0.93 ? 0.15 : 1;
      d[i + 3] = d[i + 3] * clamp(0.45 + 0.75 * n) * pit;
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

function paintRuler(host) {
  const w = 1520, h = 60;
  const cv = newCanvas(host, w, h);
  const g = cv.getContext('2d');
  const steel = g.createLinearGradient(0, 0, 0, h);
  steel.addColorStop(0, rgba([214, 217, 220]));
  steel.addColorStop(0.5, rgba([176, 180, 184]));
  steel.addColorStop(1, rgba([198, 201, 204]));
  g.fillStyle = steel;
  g.fillRect(0, 0, w, h);
  for (let i = 0; i < 260; i++) {
    const y = h * hash1d(i, 'brush');
    g.strokeStyle = hash1d(i + 1, 'brush') > 0.5 ? 'rgba(255,255,255,0.16)' : 'rgba(60,64,70,0.1)';
    g.lineWidth = 0.8;
    const x0 = w * hash1d(i + 2, 'brush');
    g.beginPath();
    g.moveTo(x0, y);
    g.lineTo(x0 + 80 + 400 * hash1d(i + 3, 'brush'), y);
    g.stroke();
  }
  g.fillStyle = 'rgba(255,255,255,0.6)';
  g.fillRect(0, 0, w, 2);
  g.fillStyle = 'rgba(40,44,50,0.5)';
  g.fillRect(0, h - 2, w, 2);
  const zero = HOME[0] - 300;
  g.strokeStyle = rgba([58, 62, 68]);
  for (let k = 0; k <= 35; k++) {
    const x = zero + k * PX_PER_KM;
    g.lineWidth = k % 5 === 0 ? 2 : 1.3;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, k % 5 === 0 ? 24 : 13);
    g.stroke();
    if (k % 5 === 0) letter(g, `ruler${k}`, x, 50, 22, { color: [58, 62, 68], align: 'center', wobble: false });
  }
  return cv;
}

// ---------------------------------------------------------------- the enamel board (made once per parameter set)

function paintEnamel(host, p) {
  const cv = newCanvas(host, BOARD.w, BOARD.h);
  const g = cv.getContext('2d');
  g.fillStyle = rgba(parseHexColor(p.enamelColor, [241, 239, 232]));
  g.fillRect(0, 0, BOARD.w, BOARD.h);

  const mw = 160, mh = 90;
  const mottle = newCanvas(host, mw, mh);
  const mg = mottle.getContext('2d');
  const img = mg.createImageData(mw, mh);
  for (let y = 0, i = 0; y < mh; y++) {
    for (let x = 0; x < mw; x++, i += 4) {
      const n = 0.6 * valueNoise2d(x / 11, y / 11, 23) + 0.4 * valueNoise2d(x / 4, y / 4, 29);
      const v = 255 - n * 14;
      img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v - 2; img.data[i + 3] = 255;
    }
  }
  mg.putImageData(img, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.drawImage(mottle, 0, 0, BOARD.w, BOARD.h);

  // Window on the left: light falls off toward the right and the bottom.
  const fall = g.createLinearGradient(0, 0, BOARD.w, BOARD.h * 0.8);
  fall.addColorStop(0, 'rgb(255,255,255)');
  fall.addColorStop(1, 'rgb(226,222,214)');
  g.fillStyle = fall;
  g.fillRect(0, 0, BOARD.w, BOARD.h);
  g.globalCompositeOperation = 'screen';
  const glow = g.createRadialGradient(260, 220, 40, 260, 220, 1500);
  glow.addColorStop(0, 'rgba(255,252,240,0.32)');
  glow.addColorStop(1, 'rgba(255,252,240,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, BOARD.w, BOARD.h);

  // Earlier work, wiped: faint ghosts of words, boxes, arcs and arrows, and the smears the eraser left.
  g.globalCompositeOperation = 'multiply';
  for (let i = 0; i < 26; i++) {
    const cx = BOARD.w * hash1d(i, 'smear'), cy = BOARD.h * hash1d(i + 50, 'smear');
    const r = 120 + 260 * hash1d(i + 100, 'smear');
    g.save();
    g.translate(cx, cy);
    g.rotate(hash1d(i + 150, 'smear') * Math.PI);
    g.scale(1, 0.32);
    const sm = g.createRadialGradient(0, 0, 0, 0, 0, r);
    sm.addColorStop(0, `rgba(150,150,154,${0.05 + 0.04 * hash1d(i + 200, 'smear')})`);
    sm.addColorStop(1, 'rgba(150,150,154,0)');
    g.fillStyle = sm;
    g.fillRect(-r, -r, 2 * r, 2 * r);
    g.restore();
  }
  const ghostInk = (color, pass, seedTag, count) => {
    g.save();
    if ('filter' in g) g.filter = 'blur(2.2px)';
    g.strokeStyle = rgba(color, p.ghostLevel * pass);
    g.lineWidth = 8;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i < count; i++) {
      const h = (k) => hash1d(i * 13 + k, seedTag);
      const x = 60 + (BOARD.w - 120) * h(1), y = 60 + (BOARD.h - 120) * h(2);
      const kind = Math.floor(h(3) * 5);
      const sz = 80 + 280 * h(4);
      if (kind === 0) {
        g.moveTo(x, y);
        for (let s = 0; s < 14; s++) g.lineTo(x + s * sz * 0.07, y + (s % 2 ? -1 : 1) * sz * 0.08 * (0.5 + h(10 + s)));
      } else if (kind === 1) {
        g.rect(x, y, sz, sz * 0.5);
      } else if (kind === 2) {
        g.moveTo(x + sz * 0.4, y);
        g.arc(x, y, sz * 0.4, 0, TAU * (0.6 + 0.4 * h(5)));
      } else if (kind === 3) {
        g.moveTo(x, y);
        g.lineTo(x + sz, y - sz * 0.3);
        g.moveTo(x + sz - 30, y - sz * 0.3 - 18);
        g.lineTo(x + sz, y - sz * 0.3);
        g.lineTo(x + sz - 24, y - sz * 0.3 + 20);
      } else {
        g.moveTo(x, y);
        for (let s = 0; s <= 12; s++) g.lineTo(x + s * sz / 12, y + Math.sin(s * 1.3) * sz * 0.06);
      }
    }
    g.stroke();
    g.restore();
  };
  ghostInk(GRAPHITE, 1, 'ghost-a', 44);
  ghostInk(parseHexColor(p.measureBlue, [36, 83, 182]), 0.8, 'ghost-b', 14);
  ghostInk(parseHexColor(p.decisionRed, [204, 58, 34]), 0.6, 'ghost-c', 5);
  g.globalCompositeOperation = 'source-over';
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(90,90,96,${0.04 + 0.05 * hash1d(i + 3, 'speck')})`;
    g.fillRect(BOARD.w * hash1d(i, 'speck'), BOARD.h * hash1d(i + 1, 'speck'), 1.6, 1.6);
  }
  return cv;
}

function paintGrain(host) {
  const n = 256;
  const cv = newCanvas(host, n, n);
  const g = cv.getContext('2d');
  const img = g.createImageData(n, n);
  for (let y = 0, i = 0; y < n; y++) {
    for (let x = 0; x < n; x++, i += 4) {
      const v = 128 + (hash2d(x, y, 4049) - 0.5) * 90;
      img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return cv;
}

// ---------------------------------------------------------------- props

function magnet(g, s, x, y, r, z, lift, tint = [26, 27, 30]) {
  g.save();
  shadowFor(g, s, z + 6, lift * 0.4, 0.42);
  const ball = g.createRadialGradient(x - r * 0.38, y - r * 0.42, r * 0.08, x, y, r);
  ball.addColorStop(0, rgba(mixRgb(tint, [255, 255, 255], 0.7)));
  ball.addColorStop(0.35, rgba(mixRgb(tint, [255, 255, 255], 0.12)));
  ball.addColorStop(1, rgba(mixRgb(tint, [0, 0, 0], 0.35)));
  g.fillStyle = ball;
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fill();
  g.restore();
}

function withLift(g, state, size, z, fn) {
  g.save();
  const s = placeAt(g, state.cam, z, size);
  fn(s);
  g.restore();
}

/** A pinned card or print: paper slab with a shadow, its contents, then its magnets. */
function pinned(g, state, size, box, z, paint, magnets = [], alpha = 1) {
  withLift(g, state, size, z, (s) => {
    g.globalAlpha = alpha;
    g.translate(box.x + box.w / 2, box.y + box.h / 2);
    g.rotate(box.rot ?? 0);
    g.translate(-box.w / 2, -box.h / 2);
    g.save();
    shadowFor(g, s, z, state.params.printLift);
    g.fillStyle = rgba(box.paper ?? PAPER);
    g.fillRect(0, 0, box.w, box.h);
    g.restore();
    paint(s);
    for (const m of magnets) magnet(g, s, m[0], m[1], m[2] ?? 15, z, state.params.printLift, m[3]);
  });
}

// ---------------------------------------------------------------- the film

export function create(ctx = {}, params = {}) {
  const p = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let cache = null;
  const labelBoxes = [];

  function build(host) {
    const red = parseHexColor(p.decisionRed, [204, 58, 34]);
    cache = {
      enamel: paintEnamel(host, p),
      grain: paintGrain(host),
      boat: paintBoatCut(host),
      boatSide: paintBoatSideCut(host),
      kun: paintKunCut(host),
      stamp: paintStamp(host, red),
      ruler: paintRuler(host),
      photos: RIGHT.prints.map((pr) => paintPhoto(host, pr.kind, pr.w - 20, pr.h - 20)),
    };
  }

  function drawWallAndFrame(g, state, size) {
    const [w, h] = size;
    g.setTransform(1, 0, 0, 1, 0, 0);
    const wall = g.createLinearGradient(0, 0, w, 0);
    wall.addColorStop(0, rgba(mixRgb(WALL, [255, 255, 255], 0.1)));
    wall.addColorStop(1, rgba(mixRgb(WALL, [0, 0, 0], 0.12)));
    g.fillStyle = wall;
    g.fillRect(0, 0, w, h);
    withLift(g, state, size, 0, (s) => {
      const r = BOARD.rim;
      g.save();
      shadowFor(g, s, 30, 10, 0.4);
      g.fillStyle = rgba([150, 152, 154]);
      g.fillRect(-r, -r, BOARD.w + 2 * r, BOARD.h + 2 * r);
      g.restore();
      const bar = (x, y, bw, bh, vertical) => {
        const grd = vertical ? g.createLinearGradient(x, 0, x + bw, 0) : g.createLinearGradient(0, y, 0, y + bh);
        grd.addColorStop(0, rgba([222, 224, 226]));
        grd.addColorStop(0.5, rgba([182, 185, 188]));
        grd.addColorStop(1, rgba([132, 135, 140]));
        g.fillStyle = grd;
        g.fillRect(x, y, bw, bh);
      };
      bar(-r, -r, BOARD.w + 2 * r, r, false);
      bar(-r, BOARD.h, BOARD.w + 2 * r, r, false);
      bar(-r, -r, r, BOARD.h + 2 * r, true);
      bar(BOARD.w, -r, r, BOARD.h + 2 * r, true);
      g.fillStyle = rgba([70, 72, 76]);
      for (const [cx, cy] of [[-r, -r], [BOARD.w, -r], [-r, BOARD.h], [BOARD.w, BOARD.h]]) g.fillRect(cx, cy, r, r);
      g.drawImage(cache.enamel, 0, 0);
      g.strokeStyle = 'rgba(40,40,44,0.35)';
      g.lineWidth = 3;
      g.strokeRect(0, 0, BOARD.w, BOARD.h);
    });
  }

  function drawChartInk(g, state, blue, red, w) {
    // Land hatch along the coast, kept clear behind the lettering.
    g.save();
    g.beginPath();
    g.moveTo(COAST[0][0], COAST[0][1]);
    for (const [x, y] of COAST) g.lineTo(x, y);
    for (let i = COAST.length - 1; i >= 0; i--) g.lineTo(COAST[i][0], COAST[i][1] - 86);
    g.closePath();
    g.clip();
    g.beginPath();
    g.rect(0, 0, BOARD.w, BOARD.h);
    g.rect(1306, 112, 350, 106);
    g.clip('evenodd');
    g.globalCompositeOperation = 'multiply';
    g.strokeStyle = rgba(DRAFT_GREY, 0.55);
    g.lineWidth = 2.6;
    g.beginPath();
    for (let x = 560; x < 2000; x += 22) {
      g.moveTo(x, 300);
      g.lineTo(x + 200, 100);
    }
    g.stroke();
    g.restore();
    marker(g, COAST, 1, GRAPHITE, w);
    marker(g, [[1192, 294], [1202, 374]], 1, GRAPHITE, w * 1.7);
    marker(g, [[1308, 294], [1298, 374]], 1, GRAPHITE, w * 1.7);
    for (let i = 0; i < 40; i++) {
      const x = 560 + 1250 * hash1d(i, 'waves'), y = 300 + 520 * hash1d(i + 1, 'waves');
      const coastY = 140 + (x - 690) * 0.12;
      if (y < coastY + 70 || Math.abs(y - HOME[1]) < 60 || y > 640 + (x - 560) * 0.1) continue;
      const pts = [];
      for (let k = 0; k <= 8; k++) pts.push([x + k * 5, y + Math.sin(k * 0.8) * 4]);
      marker(g, pts, 1, blue, w * 0.42, { alpha: 0.5 });
    }
    letter(g, 'rule', 1318, 190, 66, { progress: state.rule.text });
    if (state.rule.underline > 0) marker(g, [[1318, 208], [1360, 211], [1405, 207], [1452, 210]], state.rule.underline, red, w * 0.9);

    // The reach: one dimension line from the boat to 26 km, its figure, the compass arc through every 26 km point.
    dimension(g, HOME[0], LIMIT_X, HOME[1], state.reach.line, blue, w);
    letter(g, 'reach', (HOME[0] + LIMIT_X) / 2, HOME[1] + 100, 88, { color: blue, progress: state.reach.label, align: 'center' });
    if (state.reach.arc > 0) {
      const R = REACH_KM * PX_PER_KM, arc = [];
      for (let a = -0.42; a <= 0.221; a += 0.01) arc.push([HOME[0] + Math.cos(a) * R, HOME[1] + Math.sin(a) * R]);
      marker(g, arc, state.reach.arc, blue, w * 0.7, { dash: [26, 18] });
    }

    // Routes. The direct one is erased to a ghost once the Kun lies across it.
    const ghost = state.params.ghostLevel;
    const rd = state.routes;
    ghostOf(g, ROUTE.direct.pts, 0, Math.min(rd.direct.erase, rd.direct.draw), blue, w, ghost * 1.6);
    marker(g, ROUTE.direct.pts, rd.direct.draw, blue, w, { from: rd.direct.erase });
    marker(g, ROUTE.outer.pts, rd.outer.draw, blue, w);
    marker(g, ROUTE.north.pts, rd.north.draw, blue, w);
    if (rd.nums > 0) {
      const tag = (route, q, dy, key, a) => {
        const pt = pointAlong(route.pts, q);
        circledFigure(g, key, pt.x, pt.y + dy, 24, blue, a);
      };
      tag(ROUTE.outer, 0.42, 50, 'n1', rd.nums);
      tag(ROUTE.north, 0.46, -48, 'n2', rd.nums);
      tag(ROUTE.direct, 0.22, 46, 'n3', rd.direct.erase > 0.22 ? ghost * 2 : rd.nums);
    }
  }

  function drawBenchInk(g, state, blue, red, w) {
    if (state.projection > 0) {
      const q = state.projection;
      const yb = lerp(BENCH.projTop, BENCH.projBottom, q);
      marker(g, [[HOME[0], BENCH.projTop], [HOME[0], yb]], 1, blue, w * 0.6, { dash: [26, 18], alpha: 0.8 });
      marker(g, [[LIMIT_X, HOME[1] + 30], [LIMIT_X, yb]], 1, blue, w * 0.6, { dash: [26, 18], alpha: 0.8 });
    }
    letter(g, 'limit', LIMIT_X + 18, BENCH.rulerY - 72, 56, { progress: state.limitLabel });

    state.rows.forEach((row, i) => {
      const geo = ROWS[i];
      dimension(g, geo.x0, geo.x1, geo.y, row.line, blue, w);
      const label = letter(g, `row${i + 1}`, geo.x1 - 10, geo.y + 100, 84, { color: blue, progress: row.label, align: 'right' });
      labelBoxes[i] = label;
      if (row.overrun > 0) {
        const yo = geo.y - 46;
        marker(g, [[LIMIT_X, yo - 16], [LIMIT_X, yo + 16]], row.overrun, red, w * 0.6);
        marker(g, [[LIMIT_X, yo], [geo.x1, yo]], row.overrun, red, w * 0.8, { dash: [20, 14] });
      }
      if (row.stamp.inked) {
        g.save();
        g.globalCompositeOperation = 'multiply';
        g.translate(STAMP_AT[0], STAMP_AT[1]);
        g.rotate(-0.12);
        const k = 1 + 0.04 * (1 - row.stamp.press);
        g.scale(k, k);
        g.drawImage(cache.stamp, -140, -70);
        g.restore();
      }
      if (row.circle > 0) {
        const cx = label.left + label.width / 2, cy = geo.y + 72;
        const loop = [];
        for (let k = 0; k <= 40; k++) {
          const a = -2.3 + (k / 40) * (TAU + 0.5);
          loop.push([cx + Math.cos(a) * (label.width * 0.62 + 14) * (1 + 0.03 * Math.sin(3 * a)), cy + Math.sin(a) * 66]);
        }
        marker(g, loop, row.circle, red, w * 0.9);
      }
    });
  }

  function drawWallInk(g, state, blue, red, w) {
    marker(g, RIGHT.leader, state.leader, GRAPHITE, w * 0.8);
    if (state.leader >= 1) {
      const [a, b] = RIGHT.leader.slice(-2);
      arrowHead(g, b[0], b[1], Math.atan2(b[1] - a[1], b[0] - a[0]), GRAPHITE, w * 0.8);
    }
    const v = RIGHT.verdict;
    letter(g, 'verdict', v.x, v.y, v.px, { colors: [red, GRAPHITE, GRAPHITE], progress: state.verdict });
    // A small sketch in the secondary layer: the clock that set the cutoff.
    const c = RIGHT.clock, ring = [];
    for (let k = 0; k <= 36; k++) ring.push([c.x + Math.cos(k / 36 * TAU) * c.r, c.y + Math.sin(k / 36 * TAU) * c.r]);
    marker(g, ring, 1, GRAPHITE, w * 0.7);
    for (let k = 0; k < 12; k++) {
      const a = k / 12 * TAU;
      marker(g, [[c.x + Math.cos(a) * c.r * 0.8, c.y + Math.sin(a) * c.r * 0.8], [c.x + Math.cos(a) * c.r * 0.92, c.y + Math.sin(a) * c.r * 0.92]], 1, DRAFT_GREY, w * 0.45);
    }
    marker(g, [[c.x, c.y], [c.x, c.y + c.r * 0.55]], 1, GRAPHITE, w * 0.8);
    marker(g, [[c.x, c.y], [c.x, c.y - c.r * 0.78]], 1, GRAPHITE, w * 0.6);
    letter(g, 'clock', c.x, c.y + c.r + 78, 56, { align: 'center', color: GRAPHITE });
  }

  function drawPrintsAndCards(g, state, size, blue, red) {
    const lift = p.printLift;
    // Kun cut-out, lowered from the camera side onto the direct route, then pinned.
    if (state.kun.shown) {
      withLift(g, state, size, 10 + state.kun.z, (s) => {
        g.globalAlpha = state.kun.alpha;
        g.translate(KUN.x, KUN.y);
        g.rotate(KUN.angle);
        shadowFor(g, s, 10 + state.kun.z, lift);
        g.drawImage(cache.kun, -cache.kun.width / 4, -cache.kun.height / 4, cache.kun.width / 2, cache.kun.height / 2);
        clearShadow(g);
        state.kun.magnets.forEach((m, k) => {
          if (m.shown) magnet(g, s, k ? -70 : 60, k ? 8 : -6, 15, 10 + m.z, lift);
        });
      });
    }
    withLift(g, state, size, 8, (s) => {
      g.translate(state.boat.x, state.boat.y);
      g.rotate(state.boat.angle);
      shadowFor(g, s, 8, lift);
      g.drawImage(cache.boat, -cache.boat.width / 4, -cache.boat.height / 4, cache.boat.width / 2, cache.boat.height / 2);
    });
    // Right zone: prints, source card, notes and the end card are pinned from the start; seen only in the reveal.
    RIGHT.prints.forEach((pr, k) => {
      pinned(g, state, size, pr, 9, () => { g.drawImage(cache.photos[k], 10, 10); }, pr.magnets.map(([x, y]) => [x, y, 14]));
    });
    const sc = RIGHT.source;
    pinned(g, state, size, sc, 7, () => {
      letter(g, 'cardTitle', 30, 76, 58, { color: GRAPHITE });
      g.fillStyle = rgba(GRAPHITE, 0.8);
      g.fillRect(30, 96, 120, 4);
      [['n1', 'card1'], ['n2', 'card2'], ['n3', 'card3']].forEach(([n, txt], k) => {
        const y = 150 + k * 58;
        circledFigure(g, n, 52, y, 20, blue, 1, false);
        letter(g, txt, 92, y + 18, 50, { color: GRAPHITE });
      });
      marker(g, [[84, 266], [236, 262]], 1, GRAPHITE, 4);
    }, [[22, 20, 13], [378, 20, 13]]);
    pinned(g, state, size, { ...RIGHT.noteA, paper: [246, 241, 214] }, 6, () => {
      letter(g, 'note1', 22, 62, 42, { color: GRAPHITE });
      marker(g, [[24, 112], [84, 112]], 1, GRAPHITE, 4);
      marker(g, [[70, 102], [84, 112], [70, 122]], 1, GRAPHITE, 4);
      letter(g, 'note1b', 98, 128, 46, { color: blue });
    }, [[125, 14, 11, [40, 76, 170]]]);
    pinned(g, state, size, { ...RIGHT.noteB, paper: [246, 241, 214] }, 6, () => {
      letter(g, 'note2', 24, 62, 46, { color: blue });
      marker(g, [[44, 96], [24, 110], [44, 124]], 1, GRAPHITE, 4);
      letter(g, 'note2b', 58, 128, 46, { color: blue });
    }, [[100, 14, 11, [40, 76, 170]]]);
    const ec = RIGHT.endCard;
    pinned(g, state, size, ec, 8, () => {
      letter(g, 'endTitle', 44, 196, 168, { color: GRAPHITE, wobble: false });
      g.fillStyle = rgba(red);
      g.fillRect(48, 226, 150, 9);
      letter(g, 'endSub', 48, 318, 68, { color: GRAPHITE });
      letter(g, 'endLine', 48, 376, 38, { color: DRAFT_GREY });
    }, [[30, 28, 15, red], [470, 28, 15]]);
  }

  function drawProps(g, state, size) {
    const lift = p.printLift;
    // Steel ruler laid along the bench: the scale both drawings share.
    if (state.ruler.shown) {
      withLift(g, state, size, 14 + state.ruler.z, (s) => {
        g.globalAlpha = state.ruler.alpha;
        g.save();
        shadowFor(g, s, 14 + state.ruler.z, lift);
        g.drawImage(cache.ruler, 300, BENCH.rulerY - 30);
        g.restore();
        state.ruler.magnets.forEach((m, k) => {
          if (m.shown) magnet(g, s, k ? 1798 : 318, BENCH.rulerY, 17, 14 + m.z, lift);
        });
      });
    }
    // The boat print rides each bench row, pushed by the line's tip, and stops where the reach runs out.
    state.rows.forEach((row, i) => {
      if (!row.boat.shown) return;
      const geo = ROWS[i];
      const z = 9 + row.boat.z;
      withLift(g, state, size, z, (s) => {
        g.globalAlpha = row.boat.alpha;
        shadowFor(g, s, z, lift);
        const bw = cache.boatSide.width / 2, bh = cache.boatSide.height / 2;
        g.drawImage(cache.boatSide, row.boat.bowX - bw, geo.y - 12 - bh, bw, bh);
        clearShadow(g);
        magnet(g, s, row.boat.bowX - bw * 0.42, geo.y - 12 - bh * 0.42, 12, z, lift);
      });
    });
    // Magnetic tags under each row's reading, swinging about their magnet.
    state.rows.forEach((row, i) => {
      if (!row.tag.shown) return;
      const geo = ROWS[i];
      const right = (labelBoxes[i]?.left ?? geo.x1 - 200) - 26;
      const pivot = [right - 112, geo.y + 70];
      withLift(g, state, size, 12 + row.tag.z, (s) => {
        g.globalAlpha = row.tag.alpha;
        g.translate(pivot[0], pivot[1]);
        g.rotate(row.tag.swing);
        g.save();
        shadowFor(g, s, 12 + row.tag.z, lift * 0.6);
        g.fillStyle = rgba([248, 247, 243]);
        g.beginPath();
        g.roundRect(-20, -30, 128, 62, 10);
        g.fill();
        g.restore();
        g.strokeStyle = 'rgba(120,120,124,0.5)';
        g.lineWidth = 1.5;
        g.beginPath();
        g.roundRect(-20, -30, 128, 62, 10);
        g.stroke();
        circledFigure(g, `n${i + 1}`, 64, 1, 22, GRAPHITE, 1, false);
        magnet(g, s, 0, 0, 13, 12 + row.tag.z, lift);
      });
    });
    // Rubber stamp block on its way down and back up toward the lens.
    const st = state.rows[0].stamp;
    if (st.block) {
      withLift(g, state, size, 30 + st.blockZ, (s) => {
        g.globalAlpha = st.blockAlpha;
        g.translate(STAMP_AT[0], STAMP_AT[1]);
        g.rotate(-0.12);
        shadowFor(g, s, 30 + st.blockZ, lift, 0.4);
        const wood = g.createLinearGradient(-150, -76, 150, 76);
        wood.addColorStop(0, rgba([170, 122, 78]));
        wood.addColorStop(1, rgba([112, 74, 44]));
        g.fillStyle = wood;
        g.beginPath();
        g.roundRect(-150, -76, 300, 152, 12);
        g.fill();
        clearShadow(g);
        g.fillStyle = rgba([86, 56, 34]);
        g.beginPath();
        g.arc(0, 0, 40, 0, TAU);
        g.fill();
        g.fillStyle = 'rgba(255,240,220,0.25)';
        g.beginPath();
        g.arc(-10, -12, 22, 0, TAU);
        g.fill();
      });
    }
    // Felt eraser riding the direct route while it wipes.
    if (state.eraser.shown) {
      const at = pointAlong(ROUTE.direct.pts, state.eraser.q);
      withLift(g, state, size, 22, (s) => {
        g.translate(at.x, at.y);
        g.rotate(at.angle + Math.PI / 2);
        shadowFor(g, s, 22, lift, 0.38);
        g.fillStyle = rgba([66, 66, 70]);
        g.beginPath();
        g.roundRect(-80, -30, 160, 60, 8);
        g.fill();
        clearShadow(g);
        g.fillStyle = rgba([196, 190, 178]);
        g.beginPath();
        g.roundRect(-76, -26, 152, 44, 6);
        g.fill();
      });
    }
  }

  function drawTray(g, state, size) {
    withLift(g, state, size, 70, (s) => {
      g.save();
      shadowFor(g, s, 70, 6, 0.35);
      const lip = g.createLinearGradient(0, BOARD.trayTop, 0, BOARD.trayBottom);
      lip.addColorStop(0, rgba([214, 216, 218]));
      lip.addColorStop(0.35, rgba([150, 153, 156]));
      lip.addColorStop(1, rgba([196, 198, 200]));
      g.fillStyle = lip;
      g.fillRect(-60, BOARD.trayTop, BOARD.w + 120, BOARD.trayBottom - BOARD.trayTop);
      g.restore();
      g.fillStyle = 'rgba(60,62,66,0.35)';
      g.fillRect(-60, BOARD.trayTop + 14, BOARD.w + 120, 10);
    });
    withLift(g, state, size, 78, (s) => {
      const pen = (x, ink) => {
        g.save();
        shadowFor(g, s, 78, 4, 0.3);
        g.fillStyle = rgba([238, 238, 236]);
        g.beginPath();
        g.roundRect(x, BOARD.trayTop + 6, 210, 30, 13);
        g.fill();
        g.restore();
        g.fillStyle = rgba(ink);
        g.beginPath();
        g.roundRect(x + 150, BOARD.trayTop + 4, 70, 34, 12);
        g.fill();
        g.fillRect(x + 40, BOARD.trayTop + 14, 60, 12);
      };
      pen(360, GRAPHITE);
      pen(700, parseHexColor(p.measureBlue, [36, 83, 182]));
      pen(1010, parseHexColor(p.decisionRed, [204, 58, 34]));
      g.save();
      shadowFor(g, s, 78, 4, 0.3);
      g.fillStyle = rgba([60, 60, 64]);
      g.fillRect(2380, BOARD.trayTop + 2, 220, 40);
      g.restore();
      g.fillStyle = rgba([150, 146, 138]);
      g.fillRect(2384, BOARD.trayTop + 4, 212, 12);
      pen(2840, GRAPHITE);
    });
  }

  function drawScreenLayers(g, state, size) {
    const [w, h] = size;
    const cam = state.cam;
    g.setTransform(1, 0, 0, 1, 0, 0);
    // Sliding diagonal reflection of the window on the enamel: it moves against the camera.
    const bx = w * 0.62 - (cam.x - 1600) * cam.zoom * 0.22;
    g.save();
    g.globalCompositeOperation = 'screen';
    g.translate(bx, h / 2);
    g.rotate(0.46);
    const band = g.createLinearGradient(-200, 0, 200, 0);
    band.addColorStop(0, 'rgba(255,255,255,0)');
    band.addColorStop(0.5, 'rgba(255,255,255,0.11)');
    band.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = band;
    g.fillRect(-200, -h * 1.2, 400, h * 2.4);
    g.restore();
    if (state.cloud > 0) {
      withLift(g, state, size, 0, () => {
        const cx = lerp(-900, 4100, state.cloud);
        g.globalCompositeOperation = 'multiply';
        g.translate(cx, 820);
        g.scale(1, 0.6);
        const cl = g.createRadialGradient(0, 0, 0, 0, 0, 1300);
        cl.addColorStop(0, 'rgba(150,150,160,0.16)');
        cl.addColorStop(1, 'rgba(150,150,160,0)');
        g.fillStyle = cl;
        g.fillRect(-1300, -1300, 2600, 2600);
      });
      g.setTransform(1, 0, 0, 1, 0, 0);
    }
    // Shutter smear along the camera's motion, only when it moves fast enough to show.
    const { ratio, shift } = state.smear;
    if (Math.hypot(shift[0], shift[1]) + Math.abs(Math.log(ratio)) * w * 0.5 > 1.5 && g.canvas) {
      g.save();
      g.globalAlpha = 0.13;
      for (const k of [-0.5, -0.375, -0.25, -0.125, 0.125, 0.25, 0.375, 0.5]) {
        const sc = ratio ** k;
        g.setTransform(sc, 0, 0, sc, (w / 2) * (1 - sc) + shift[0] * k, (h / 2) * (1 - sc) + shift[1] * k);
        g.drawImage(g.canvas, 0, 0);
      }
      g.restore();
    }
    if (p.grain > 0) {
      g.save();
      g.globalCompositeOperation = 'overlay';
      g.globalAlpha = clamp(p.grain * 5);
      const pat = g.createPattern(cache.grain, 'repeat');
      const f = state.frame | 0;
      g.translate(-Math.floor(hash1d(f, 'gx') * 256), -Math.floor(hash1d(f, 'gy') * 256));
      g.fillStyle = pat;
      g.fillRect(0, 0, w + 256, h + 256);
      g.restore();
    }
  }

  function renderCanvas(g, size, externalState = null) {
    const state = externalState ?? evaluate(ctx, p, frame ?? 0, sub).styleState;
    if (!cache) build(g);
    const blue = parseHexColor(p.measureBlue, [36, 83, 182]);
    const red = parseHexColor(p.decisionRed, [204, 58, 34]);
    const w = p.inkWidth;
    g.save();
    drawWallAndFrame(g, state, size);
    withLift(g, state, size, 0, () => {
      drawChartInk(g, state, blue, red, w);
      drawBenchInk(g, state, blue, red, w);
      drawWallInk(g, state, blue, red, w);
    });
    drawPrintsAndCards(g, state, size, blue, red);
    drawProps(g, state, size);
    drawTray(g, state, size);
    drawScreenLayers(g, state, size);
    g.restore();
  }

  /** Pin any frame to the board as a graded print: enamel and window fall-off around it, a soft shadow, two magnets. */
  function process(rgbaIn, size) {
    const [w, h] = checkRgba(rgbaIn, size, card.id);
    if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
    const out = new Uint8ClampedArray(rgbaIn.length);
    const enamel = parseHexColor(p.enamelColor, [241, 239, 232]);
    const unit = Math.max(w, h) / 1280;
    const px0 = Math.round(w * 0.09), py0 = Math.round(h * 0.12), px1 = w - px0, py1 = h - py0;
    const border = Math.max(1, Math.round(Math.min(w, h) * 0.025));
    const ix0 = px0 + border, iy0 = py0 + border, ix1 = px1 - border, iy1 = py1 - border;
    const lift = Math.max(1, p.printLift * unit * 1.4);
    const sx = LIGHT[0] * lift, sy = LIGHT[1] * lift, soft = 1 + lift * 1.2;
    const mr = Math.max(1.5, Math.min(w, h) * 0.035);
    const pins = [[px0 + mr * 2, py0 + mr * 1.4], [px1 - mr * 2, py0 + mr * 1.4]];
    const f = frame | 0;
    const bandPos = (((f * 0.006) % 1.4) - 0.2) * (w + h);
    const grainAmp = p.grain * 255 * 0.8;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        let r, g, b;
        if (x >= px0 && x < px1 && y >= py0 && y < py1) {
          if (x >= ix0 && x < ix1 && y >= iy0 && y < iy1) {
            const ux = Math.min(w - 1, Math.floor(((x - ix0) / (ix1 - ix0)) * w));
            const uy = Math.min(h - 1, Math.floor(((y - iy0) / (iy1 - iy0)) * h));
            const j = (uy * w + ux) * 4;
            const l = 0.2126 * rgbaIn[j] + 0.7152 * rgbaIn[j + 1] + 0.0722 * rgbaIn[j + 2];
            r = 20 + (l + (rgbaIn[j] - l) * 0.76 + 7) * 0.9;
            g = 20 + (l + (rgbaIn[j + 1] - l) * 0.76 + 2) * 0.9;
            b = 18 + (l + (rgbaIn[j + 2] - l) * 0.76 - 6) * 0.9;
          } else {
            [r, g, b] = PAPER;
          }
        } else {
          const fall = 1.02 - 0.07 * (x / w) - 0.05 * (y / h);
          r = enamel[0] * fall; g = enamel[1] * fall; b = enamel[2] * fall;
          const dx = Math.max(px0 + sx - x, 0, x - (px1 + sx)), dy = Math.max(py0 + sy - y, 0, y - (py1 + sy));
          const shade = 1 - 0.3 * (1 - smoothstep(0, soft, Math.hypot(dx, dy)));
          r *= shade; g *= shade; b *= shade;
        }
        for (const [mx, my] of pins) {
          const d = Math.hypot(x - mx, y - my);
          if (d < mr) {
            const hl = Math.max(0, 1 - Math.hypot(x - (mx - mr * 0.4), y - (my - mr * 0.4)) / (mr * 0.7));
            r = g = b = 24 + 200 * hl * hl;
          }
        }
        const along = x * 0.84 + y * 0.54 - bandPos;
        const sheen = 255 * 0.08 * Math.exp(-(along * along) / (2 * (0.06 * (w + h)) ** 2));
        const n = (hash2d(x, y, f * 7919 + 11) - 0.5) * 2 * grainAmp;
        out[i] = r + sheen + n;
        out[i + 1] = g + sheen + n;
        out[i + 2] = b + sheen + n;
        out[i + 3] = rgbaIn[i + 3];
      }
    }
    return out;
  }

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      cache = null;
    },
  };
}
