// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 circuit-board 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/circuit-board/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/trace-solder-pcb · comp half.
// renderCanvas(): a top-down printed board drawn in board space under one camera, bottom-up:
//   laminate weave → copper pour with bevelled clearances → traces → gold pads / vias → plotted silk
//   → additive light (wide + narrow bloom + sharp) → screen pass (key light, depth bands, motes, vignette, grain).
// All lettering is a routed monoline font defined below (0/45/90° strokes); no font file, no fillText.
// process(): pixel filter that re-reads any frame as three mask greens, gold highlights, silk edges and a
// travelling amber scan. Pure isomorphic ES module.
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { DURATION, FRAME_W, evaluate, isHanzi, LAYOUT, pointAt, subPath } from './evaluate.mjs';

/* ------------------------------------------------------------------ palette (display RGB) */

const TONE = Object.freeze({
  desk: [15, 13, 11],
  laminate: [6, 25, 16],
  weave: [34, 82, 54],
  pour: [27, 98, 64],
  rim: [80, 168, 118],
  traceBody: [52, 136, 90],
  gold: [212, 172, 92],
  goldHi: [248, 228, 166],
  goldLo: [146, 108, 50],
  bore: [9, 13, 11],
  silk: [238, 234, 221],
  silver: [174, 220, 232],
});

const css = (c, a = 1) => (a >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(4)})`);

/* ------------------------------------------------------------------ routed silk font */

// Latin cell 6 wide × 10 tall, hanzi box 12 × 12; y down; every run is horizontal, vertical or 45°.
export const GLYPHS = Object.freeze({
  A: [[0, 10, 0, 2, 2, 0, 4, 0, 6, 2, 6, 10], [0, 6, 6, 6]],
  B: [[0, 5, 4, 5, 6, 7, 6, 8, 4, 10, 0, 10, 0, 0, 4, 0, 6, 2, 6, 3, 4, 5]],
  C: [[6, 2, 4, 0, 2, 0, 0, 2, 0, 8, 2, 10, 4, 10, 6, 8]],
  D: [[0, 0, 0, 10, 3, 10, 6, 7, 6, 3, 3, 0, 0, 0]],
  E: [[6, 0, 0, 0, 0, 10, 6, 10], [0, 5, 4.5, 5]],
  F: [[6, 0, 0, 0, 0, 10], [0, 5, 4.5, 5]],
  G: [[6, 2, 4, 0, 2, 0, 0, 2, 0, 8, 2, 10, 4, 10, 6, 8, 6, 5, 3.5, 5]],
  H: [[0, 0, 0, 10], [6, 0, 6, 10], [0, 5, 6, 5]],
  I: [[3, 0, 3, 10], [1, 0, 5, 0], [1, 10, 5, 10]],
  J: [[6, 0, 6, 8, 4, 10, 2, 10, 0, 8]],
  K: [[0, 0, 0, 10], [6, 0, 1, 5, 6, 10], [0, 5, 1, 5]],
  L: [[0, 0, 0, 10, 6, 10]],
  M: [[0, 10, 0, 0, 3, 3, 6, 0, 6, 10]],
  N: [[0, 10, 0, 0], [0, 2, 6, 8], [6, 0, 6, 10]],
  O: [[2, 0, 4, 0, 6, 2, 6, 8, 4, 10, 2, 10, 0, 8, 0, 2, 2, 0]],
  P: [[0, 10, 0, 0, 4, 0, 6, 2, 6, 3, 4, 5, 0, 5]],
  R: [[0, 10, 0, 0, 4, 0, 6, 2, 6, 3, 4, 5, 0, 5], [3, 5, 6, 8, 6, 10]],
  S: [[6, 1, 5, 0, 1, 0, 0, 1, 0, 4, 1, 5, 5, 5, 6, 6, 6, 9, 5, 10, 1, 10, 0, 9]],
  T: [[0, 0, 6, 0], [3, 0, 3, 10]],
  U: [[0, 0, 0, 8, 2, 10, 4, 10, 6, 8, 6, 0]],
  V: [[0, 0, 0, 6, 3, 9, 6, 6, 6, 0]],
  Y: [[0, 0, 0, 2, 3, 5, 6, 2, 6, 0], [3, 5, 3, 10]],
  0: [[2, 0, 4, 0, 6, 2, 6, 8, 4, 10, 2, 10, 0, 8, 0, 2, 2, 0], [2, 6, 4, 4]],
  1: [[1, 2, 3, 0, 3, 10], [1, 10, 5, 10]],
  2: [[0, 2, 2, 0, 4, 0, 6, 2, 6, 4, 0, 10, 6, 10]],
  3: [[0, 1, 1, 0, 5, 0, 6, 1, 6, 4, 5, 5, 2, 5], [5, 5, 6, 6, 6, 9, 5, 10, 1, 10, 0, 9]],
  4: [[4, 10, 4, 0, 0, 4, 0, 6, 6, 6]],
  5: [[6, 0, 0, 0, 0, 4, 4, 4, 6, 6, 6, 8, 4, 10, 0, 10]],
  6: [[5, 0, 2, 0, 0, 2, 0, 8, 2, 10, 4, 10, 6, 8, 6, 6, 4, 4, 0, 4]],
  7: [[0, 0, 6, 0, 6, 1, 2, 5, 2, 10]],
  8: [[1, 5, 0, 4, 0, 1, 1, 0, 5, 0, 6, 1, 6, 4, 5, 5, 1, 5, 0, 6, 0, 9, 1, 10, 5, 10, 6, 9, 6, 6, 5, 5]],
  9: [[1, 10, 4, 10, 6, 8, 6, 2, 4, 0, 2, 0, 0, 2, 0, 4, 2, 6, 6, 6]],
  '.': [[3, 9.2, 3, 10]],
  '-': [[1, 5, 5, 5]],
  // 北: 竖, 横, 提 | 撇, 竖弯钩
  北: [[4.5, 1, 4.5, 11], [1, 5, 4.5, 5], [1, 10.5, 4.5, 7], [10.5, 3, 7.5, 6], [7.5, 1, 7.5, 10, 8.5, 11, 11, 11, 11, 9]],
  // 冥: 冖 | 日 | 六
  冥: [
    [1, 3, 1, 1, 11, 1, 11, 3],
    [3.5, 2.8, 3.5, 6.6], [3.5, 2.8, 8.5, 2.8, 8.5, 6.6], [3.5, 4.7, 8.5, 4.7], [3.5, 6.6, 8.5, 6.6],
    [6, 7.2, 6, 8.3], [1, 9, 11, 9], [4.5, 10, 3, 11.5], [7.5, 10, 9, 11.5],
  ],
});

/** Characters of `text` that the routed font cannot draw (spaces are fine). */
export function missingGlyphs(text) {
  return [...new Set([...text].filter((ch) => ch !== ' ' && !GLYPHS[ch]))];
}

/** Lay a label out into world-space strokes, in writing order, with its silk width. */
export function compileLabel(label) {
  const strokes = [];
  let cx = label.box.x0;
  for (const ch of label.text) {
    const hz = isHanzi(ch);
    const k = hz ? label.cap / 12 : label.cap / 10;
    for (const flat of GLYPHS[ch] ?? []) {
      const pts = [];
      for (let i = 0; i < flat.length; i += 2) pts.push([cx + flat[i] * k, label.y + flat[i + 1] * k]);
      strokes.push(pts);
    }
    cx += ch === ' ' ? label.cap * 0.6 : hz ? label.cap * 1.1 : label.cap * 0.84;
  }
  return { strokes, lw: label.cap * (isHanzi(label.text[0]) ? 0.075 : 0.088) };
}

const LABEL_INK = new Map(LAYOUT.labels.map((l) => [l.id, compileLabel(l)]));

/* ------------------------------------------------------------------ canvas helpers */

function makeLayer(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

function camMatrix(cam, w, h) {
  const zs = cam.z * (w / FRAME_W);
  const cs = Math.cos(cam.rot) * zs;
  const sn = Math.sin(cam.rot) * zs;
  return { m: [cs, sn, -sn, cs, w / 2 - (cs * cam.x - sn * cam.y), h / 2 - (sn * cam.x + cs * cam.y)], zs };
}

function useCam(g, cm) {
  g.setTransform(cm.m[0], cm.m[1], cm.m[2], cm.m[3], cm.m[4], cm.m[5]);
}

function polyPath(g, pts, close = false) {
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (close) g.closePath();
}

function strokePoly(g, pts) {
  if (pts.length < 2) return;
  g.beginPath();
  polyPath(g, pts);
  g.stroke();
}

function boardPath(g, inset) {
  const { x0, y0, x1, y1, r } = LAYOUT.board;
  const a = x0 + inset;
  const b = y0 + inset;
  const c = x1 - inset;
  const d = y1 - inset;
  const rr = Math.max(0.5, r - inset);
  g.beginPath();
  g.moveTo(a + rr, b);
  g.arcTo(c, b, c, d, rr);
  g.arcTo(c, d, a, d, rr);
  g.arcTo(a, d, a, b, rr);
  g.arcTo(a, b, c, b, rr);
  g.closePath();
}

function padPath(g, p, grow = 0) {
  g.beginPath();
  if (p.shape === 'round') g.arc(p.x, p.y, p.r + grow, 0, TAU);
  else g.rect(p.x - p.w / 2 - grow, p.y - p.h / 2 - grow, p.w + grow * 2, p.h + grow * 2);
}

/** Draw a list of polylines up to `progress` of their summed length (the silk plotter). */
function plotStrokes(g, strokes, progress) {
  if (progress <= 0) return;
  let total = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) total += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
  }
  let budget = total * clamp(progress, 0, 1);
  for (let k = 0; k < strokes.length && budget > 1e-6; k++) {
    const s = strokes[k];
    g.beginPath();
    g.moveTo(s[0][0], s[0][1]);
    for (let i = 1; i < s.length && budget > 1e-6; i++) {
      const l = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      const f = Math.min(1, budget / (l || 1));
      g.lineTo(lerp(s[i - 1][0], s[i][0], f), lerp(s[i - 1][1], s[i][1], f));
      budget -= l;
    }
    g.stroke();
  }
}

/* ------------------------------------------------------------------ procedural tiles (built once per host) */

function tileFromFn(g, size, fn) {
  const c = makeLayer(g, size, size);
  if (!c) return null;
  const tg = c.getContext('2d');
  const img = tg.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, gg, b, a] = fn(x, y);
      const i = (y * size + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = gg;
      img.data[i + 2] = b;
      img.data[i + 3] = a;
    }
  }
  tg.putImageData(img, 0, 0);
  return c;
}

function wrapNoise(x, y, period, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const h = (a, b) => hash2d(((a % period) + period) % period, ((b % period) + period) % period, seed);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), ux), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), ux), uy);
}

function buildTiles(g) {
  // Glass-weave basket: 2×2 cells of fibre bundles, alternately horizontal and vertical.
  const weave = tileFromFn(g, 64, (x, y) => {
    const across = ((x >> 5) + (y >> 5)) & 1 ? (x & 31) / 32 : (y & 31) / 32;
    const along = ((x >> 5) + (y >> 5)) & 1 ? (y & 31) / 32 : (x & 31) / 32;
    const v = Math.pow(Math.sin(Math.PI * across), 0.7) * (0.82 + 0.18 * Math.sin(TAU * 6 * across)) * (0.9 + 0.1 * Math.cos(TAU * along));
    return [TONE.weave[0], TONE.weave[1], TONE.weave[2], Math.round(255 * v)];
  });
  // Solder-mask mottling: tileable soft noise, lighter and darker blotches.
  const mottle = tileFromFn(g, 128, (x, y) => {
    const n = 0.55 * wrapNoise(x / 16, y / 16, 8, 11) + 0.3 * wrapNoise(x / 8, y / 8, 16, 23) + 0.15 * wrapNoise(x / 4, y / 4, 32, 37);
    const d = (n - 0.5) * 2;
    return d >= 0 ? [190, 245, 210, Math.round(clamp(d, 0, 1) * 46)] : [0, 18, 8, Math.round(clamp(-d, 0, 1) * 70)];
  });
  // Pinholes punched out of the silk ink.
  const pin = tileFromFn(g, 64, (x, y) => [0, 0, 0, hash2d(x, y, 71) < 0.018 ? 255 : 0]);
  // Film grain.
  const grain = tileFromFn(g, 128, (x, y) => {
    const v = Math.round(128 + (hash2d(x, y, 97) - 0.5) * 120);
    return [v, v, v, 255];
  });
  return { weave, mottle, pin, grain };
}

/** Fill `rect` (world mm) with a pattern tile whose world period crossfades between two octaves. */
function octavePattern(g, cm, tile, tilePx, basePeriodMm, minScreenPx, alpha, rect) {
  if (!tile || alpha <= 0) return;
  const pat = g.createPattern(tile, 'repeat');
  if (!pat) return;
  const kf = Math.log2((cm.zs * basePeriodMm) / minScreenPx);
  const n = Math.floor(kf);
  const fade = kf - n;
  const layers = [[basePeriodMm / 2 ** n, 1 - fade], [basePeriodMm / 2 ** (n + 1), fade]];
  for (const [period, wgt] of layers) {
    if (wgt <= 0.01) continue;
    const s = period / tilePx;
    g.save();
    useCam(g, cm);
    g.scale(s, s);
    g.globalAlpha = alpha * wgt;
    g.fillStyle = pat;
    g.fillRect(rect[0] / s, rect[1] / s, (rect[2] - rect[0]) / s, (rect[3] - rect[1]) / s);
    g.restore();
  }
}

/* ------------------------------------------------------------------ board passes */

function copperPass(cu, cm, size) {
  const [w, h] = size;
  const rim = 1.6 / cm.zs;
  cu.setTransform(1, 0, 0, 1, 0, 0);
  cu.globalCompositeOperation = 'source-over';
  cu.globalAlpha = 1;
  cu.clearRect(0, 0, w, h);
  useCam(cu, cm);
  cu.fillStyle = css(TONE.rim);
  boardPath(cu, LAYOUT.board.inset);
  cu.fill();

  // Clearances punched out of the pour.
  cu.globalCompositeOperation = 'destination-out';
  cu.fillStyle = '#000';
  cu.strokeStyle = '#000';
  cu.lineCap = 'round';
  cu.lineJoin = 'round';
  for (const poly of [LAYOUT.sea, LAYOUT.bay]) {
    cu.beginPath();
    polyPath(cu, poly, true);
    cu.fill();
  }
  for (const tr of LAYOUT.traces) {
    cu.lineWidth = tr.w + tr.clr * 2;
    strokePoly(cu, tr.pts);
  }
  for (const p of LAYOUT.pads) {
    padPath(cu, p, 0.75);
    cu.fill();
  }
  for (const [x, y, r] of LAYOUT.holes) {
    cu.beginPath();
    cu.arc(x, y, r + 1.4, 0, TAU);
    cu.fill();
  }
  for (const [x, y] of LAYOUT.fids) {
    cu.beginPath();
    cu.arc(x, y, 2.6, 0, TAU);
    cu.fill();
  }

  // Pour fill, then a lighter bevel rim along every copper edge.
  cu.globalCompositeOperation = 'source-atop';
  cu.fillStyle = css(TONE.pour);
  cu.fillRect(LAYOUT.board.x0 - 10, LAYOUT.board.y0 - 10, 380, 220);
  cu.strokeStyle = css(TONE.rim);
  cu.lineWidth = rim * 2;
  for (const poly of [LAYOUT.sea, LAYOUT.bay]) {
    cu.beginPath();
    polyPath(cu, poly, true);
    cu.stroke();
  }
  boardPath(cu, LAYOUT.board.inset);
  cu.stroke();
  for (const tr of LAYOUT.traces) {
    cu.lineWidth = tr.w + tr.clr * 2 + rim * 2;
    strokePoly(cu, tr.pts);
  }
  cu.lineWidth = rim * 2;
  for (const p of LAYOUT.pads) {
    padPath(cu, p, 0.75);
    cu.stroke();
  }
  for (const [x, y, r] of LAYOUT.holes) {
    cu.beginPath();
    cu.arc(x, y, r + 1.4, 0, TAU);
    cu.stroke();
  }
  for (const [x, y] of LAYOUT.fids) {
    cu.beginPath();
    cu.arc(x, y, 2.6, 0, TAU);
    cu.stroke();
  }
}

function tracePass(g, cm, state) {
  const rim = 1.4 / cm.zs;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const tr of LAYOUT.traces) {
    const w = tr.w * (tr.kind === 'main' ? state.traceScale : 1);
    g.strokeStyle = css(TONE.rim);
    g.lineWidth = w;
    strokePoly(g, tr.pts);
    g.strokeStyle = css(TONE.traceBody);
    g.lineWidth = Math.max(w * 0.45, w - rim * 2);
    strokePoly(g, tr.pts);
  }
}

function drawGoldPad(g, p, zs) {
  const half = p.shape === 'round' ? p.r : p.h / 2;
  const grad = g.createLinearGradient(p.x, p.y - half, p.x, p.y + half);
  grad.addColorStop(0, css(mixRgb(TONE.goldHi, TONE.gold, 0.35)));
  grad.addColorStop(0.2, css(TONE.goldHi));
  grad.addColorStop(0.36, css(TONE.gold));
  grad.addColorStop(1, css(TONE.goldLo));
  g.fillStyle = grad;
  padPath(g, p);
  g.fill();
  g.strokeStyle = 'rgba(70,46,12,0.55)';
  g.lineWidth = 0.8 / zs;
  g.stroke();
  if (p.hole) {
    g.fillStyle = css(TONE.bore);
    g.beginPath();
    g.arc(p.x, p.y, p.hole, 0, TAU);
    g.fill();
  }
}

function metalPass(g, cm, view) {
  const zs = cm.zs;
  const inView = (x, y, r) => x + r > view[0] && x - r < view[2] && y + r > view[1] && y - r < view[3];
  // Vias fade before they go sub-pixel so pull-outs never shimmer.
  const viaAlpha = smoothstep(0.7, 1.6, 0.62 * zs);
  if (viaAlpha > 0.01) {
    g.globalAlpha = viaAlpha;
    g.fillStyle = css(TONE.gold);
    g.beginPath();
    for (const [x, y, r] of LAYOUT.vias) {
      if (!inView(x, y, r)) continue;
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, TAU);
    }
    g.fill();
    g.fillStyle = css(TONE.goldHi, 0.8);
    g.beginPath();
    for (const [x, y, r] of LAYOUT.vias) {
      if (!inView(x, y, r)) continue;
      g.moveTo(x + r * 0.2, y - r * 0.55);
      g.arc(x - r * 0.1, y - r * 0.55, r * 0.32, 0, TAU);
    }
    g.fill();
    g.fillStyle = css(TONE.bore);
    g.beginPath();
    for (const [x, y, r, bore] of LAYOUT.vias) {
      if (!inView(x, y, r)) continue;
      g.moveTo(x + bore, y);
      g.arc(x, y, bore, 0, TAU);
    }
    g.fill();
    g.globalAlpha = 1;
  }
  for (const [x, y, r] of LAYOUT.holes) {
    if (!inView(x, y, r + 1)) continue;
    g.fillStyle = css(TONE.gold);
    g.beginPath();
    g.arc(x, y, r + 0.9, 0, TAU);
    g.fill();
    g.fillStyle = css(TONE.bore);
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.fill();
  }
  for (const [x, y] of LAYOUT.fids) drawGoldPad(g, { x, y, shape: 'round', r: 1.0 }, zs);
  for (const p of LAYOUT.pads) {
    const r = p.shape === 'round' ? p.r : Math.max(p.w, p.h);
    if (inView(p.x, p.y, r)) drawGoldPad(g, p, zs);
  }
}

function silkPass(sg, cm, size, state, tiles) {
  const [w, h] = size;
  sg.setTransform(1, 0, 0, 1, 0, 0);
  sg.globalCompositeOperation = 'source-over';
  sg.globalAlpha = 1;
  sg.clearRect(0, 0, w, h);
  useCam(sg, cm);
  sg.strokeStyle = css(TONE.silk);
  sg.fillStyle = css(TONE.silk);
  sg.lineCap = 'round';
  sg.lineJoin = 'round';
  const thin = Math.max(0.28, 1.15 / cm.zs);
  sg.lineWidth = thin;
  for (const item of LAYOUT.silk) {
    sg.globalAlpha = item.alpha ?? 1;
    sg.setLineDash(item.dash ?? []);
    for (const s of item.strokes ?? []) strokePoly(sg, s);
    for (const [x, y, r] of item.circles ?? []) {
      sg.beginPath();
      sg.arc(x, y, r, 0, TAU);
      sg.stroke();
    }
    for (const [x, y, r] of item.dots ?? []) {
      sg.beginPath();
      sg.arc(x, y, r, 0, TAU);
      sg.fill();
    }
  }
  sg.globalAlpha = 1;
  sg.setLineDash([]);
  sg.lineWidth = Math.max(0.42, 1.4 / cm.zs);
  plotStrokes(sg, LAYOUT.kun, state.kunPlot);
  sg.lineWidth = Math.max(0.3, 1.2 / cm.zs);
  plotStrokes(sg, LAYOUT.mark, state.markPlot);
  for (const l of LAYOUT.labels) {
    const p = state.labels[l.id] ?? 0;
    if (p <= 0) continue;
    const ink = LABEL_INK.get(l.id);
    sg.globalAlpha = smoothstep(3.5, 6.5, l.cap * cm.zs); // micro text fades out below reading size
    sg.lineWidth = Math.max(ink.lw, 1.1 / cm.zs);
    plotStrokes(sg, ink.strokes, p);
  }
  sg.globalAlpha = 1;
  if (tiles.pin) {
    sg.setTransform(1, 0, 0, 1, 0, 0);
    sg.globalCompositeOperation = 'destination-out';
    sg.globalAlpha = 0.85;
    sg.fillStyle = sg.createPattern(tiles.pin, 'repeat');
    sg.fillRect(0, 0, w, h);
    sg.globalAlpha = 1;
    sg.globalCompositeOperation = 'source-over';
  }
}

/* ------------------------------------------------------------------ light (additive) */

function lightPass(lg, cm, size, state) {
  const [w, h] = size;
  const zs = cm.zs;
  const amber = parseHexColor(state.currentColor, [255, 184, 82]);
  const core = mixRgb(amber, [255, 252, 238], 0.6);
  const t = state.t;
  const capW = (mm, px) => Math.min(mm, px / zs);
  lg.setTransform(1, 0, 0, 1, 0, 0);
  lg.globalCompositeOperation = 'source-over';
  lg.globalAlpha = 1;
  lg.clearRect(0, 0, w, h);
  useCam(lg, cm);
  lg.globalCompositeOperation = 'lighter';
  lg.lineCap = 'round';
  lg.lineJoin = 'round';

  // Second flow: the kun's song as silver streamlines across the open water.
  LAYOUT.lanes.forEach((lane, i) => {
    const front = state.laneFront[i];
    if (front <= 0) return;
    const spacing = 7.5 - Math.abs(i - 3) * 0.4;
    const dash = 3.4;
    lg.strokeStyle = css(TONE.silver, 0.12 * state.songOn);
    lg.lineWidth = capW(0.6, 2.6);
    strokePoly(lg, subPath(lane, 0, front));
    const travelled = (t - 0.45) * state.laneSpeed[i];
    const kFirst = Math.max(0, Math.ceil((travelled - lane.len - dash) / spacing));
    for (let k = kFirst; k < kFirst + 14; k++) {
      const s = travelled - k * spacing;
      if (s < 0) break;
      const glint = hash1d(k * 7 + i * 131, 5) > 0.8 ? 1 : 0;
      lg.strokeStyle = css(k === 0 || glint ? [236, 250, 255] : TONE.silver, (0.6 + 0.35 * glint) * state.songOn);
      lg.lineWidth = capW(0.8, 3.6);
      strokePoly(lg, subPath(lane, s - dash, Math.min(s, lane.len)));
    }
  });

  // H1 pads light as the song arrives; light leaves them as rocking amber on the bus.
  LAYOUT.pads.filter((p) => p.id.startsWith('H1.')).forEach((p, i) => {
    const lit = state.padLit[i];
    if (lit <= 0) return;
    lg.fillStyle = css([255, 236, 196], 0.32 * lit + 0.6 * state.padFlash[i]);
    padPath(lg, p, 0.25);
    lg.fill();
    if (state.padFlash[i] > 0.01) {
      const r = capW(6, 30);
      const grd = lg.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      grd.addColorStop(0, css([255, 244, 214], 0.85 * state.padFlash[i]));
      grd.addColorStop(1, css([255, 244, 214], 0));
      lg.fillStyle = grd;
      lg.beginPath();
      lg.arc(p.x, p.y, r, 0, TAU);
      lg.fill();
    }
  });
  LAYOUT.traces.filter((tr) => tr.kind === 'bus').forEach((tr, i) => {
    const a = state.busAmp[i];
    if (a <= 0) return;
    lg.strokeStyle = css(amber, 0.2 * a);
    lg.lineWidth = capW(0.5, 2.4);
    strokePoly(lg, tr.pts);
    const sway = 1.1 * Math.sin(TAU * 0.9 * t + i * 0.7);
    lg.strokeStyle = css(amber, 0.85 * a);
    lg.lineWidth = capW(0.55, 2.8);
    for (let s = 1.2 + sway; s < tr.m.len - 0.5; s += 3.4) strokePoly(lg, subPath(tr.m, Math.max(0, s), s + 1.4));
  });

  // U1 conducts: the amplifier symbol's edges glow.
  if (state.ampGlow > 0.01) {
    lg.strokeStyle = css(amber, state.ampGlow * (0.7 + 0.3 * Math.sin(TAU * 1.6 * t)));
    lg.lineWidth = capW(0.5, 2.6);
    for (const s of LAYOUT.silk.find((x) => x.id === 'u1-sym').strokes.slice(0, 3)) strokePoly(lg, s);
  }

  // Main route: one-way stream behind a travelling head, slow streaks inside, afterglow behind.
  if (state.streamOn > 0) {
    const m = LAYOUT.main.m;
    const head = state.head;
    const floor = state.arrived ? 0.42 : 0.24;
    const bodyW = capW(LAYOUT.main.w * 0.8 * state.traceScale, 14);
    const coreW = capW(0.4, 2.2);
    for (let s = 0; s < head; s += 1.6) {
      const e = Math.min(head, s + 1.7);
      const a = (floor + (1 - floor) * Math.exp(-(head - e) / 26)) * state.streamOn;
      const piece = subPath(m, s, e);
      lg.strokeStyle = css(amber, a);
      lg.lineWidth = bodyW;
      strokePoly(lg, piece);
      lg.strokeStyle = css(core, a * 0.55);
      lg.lineWidth = coreW;
      strokePoly(lg, piece);
    }
    if (head > 4) {
      lg.strokeStyle = css(core, 0.55 * state.streamOn);
      lg.lineWidth = capW(0.7, 3);
      const run = (t - 3.5) * 52;
      for (let k = 0; k < 24; k++) {
        const s = run - k * 15;
        if (s < 0) break;
        if (s - 5 > head) continue;
        strokePoly(lg, subPath(m, Math.max(0, s - 5), Math.min(head, s)));
      }
    }
    if (state.headActive) {
      const [hx, hy] = pointAt(m, head);
      const r = capW(4.5, 26);
      const grd = lg.createRadialGradient(hx, hy, 0, hx, hy, r);
      grd.addColorStop(0, css([255, 250, 232], 0.95));
      grd.addColorStop(0.35, css(amber, 0.7));
      grd.addColorStop(1, css(amber, 0));
      lg.fillStyle = grd;
      lg.beginPath();
      lg.arc(hx, hy, r, 0, TAU);
      lg.fill();
    }
  }

  // D1: the lighthouse flashes on arrival, then holds a steady glow; its emission marks light too.
  const lamp = LAYOUT.lamp;
  if (state.lampGlow > 0 || state.lampFlash > 0) {
    for (const p of LAYOUT.pads.filter((q) => q.id.startsWith('D1.'))) {
      lg.fillStyle = css(p.id === 'D1.lens' ? core : amber, 0.75 * state.lampGlow);
      padPath(lg, p, 0.2);
      lg.fill();
    }
    const r = capW(16, 92);
    const grd = lg.createRadialGradient(lamp.x, lamp.y, 0, lamp.x, lamp.y, r);
    grd.addColorStop(0, css([255, 248, 226], 0.35 * state.lampGlow + 0.9 * state.lampFlash));
    grd.addColorStop(0.3, css(amber, 0.22 * state.lampGlow + 0.6 * state.lampFlash));
    grd.addColorStop(1, css(amber, 0));
    lg.fillStyle = grd;
    lg.beginPath();
    lg.arc(lamp.x, lamp.y, r, 0, TAU);
    lg.fill();
    lg.strokeStyle = css(amber, 0.7 * state.lampGlow);
    lg.lineWidth = capW(0.45, 2.4);
    for (const s of LAYOUT.silk.find((x) => x.id === 'd1-rays').strokes) strokePoly(lg, s);
  }
}

/* ------------------------------------------------------------------ screen pass */

function screenPass(g, size, cm, state, layers, tiles) {
  const [w, h] = size;
  const t = state.t;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.filter = 'none';

  // Warm key light drifting in from the upper left.
  const kx = w * (0.16 + 0.05 * Math.sin(t * 0.35));
  const key = g.createRadialGradient(kx, h * 0.02, 0, kx, h * 0.02, w * 1.05);
  key.addColorStop(0, 'rgba(255,228,184,0.17)');
  key.addColorStop(0.55, 'rgba(255,228,184,0.05)');
  key.addColorStop(1, 'rgba(255,228,184,0)');
  g.globalCompositeOperation = 'screen';
  g.fillStyle = key;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'source-over';

  // Shallow depth of field: a blurred copy faded into the top and bottom bands.
  if (state.dof > 0.02 && layers.half && g.canvas) {
    const hg = layers.half.getContext('2d');
    hg.setTransform(1, 0, 0, 1, 0, 0);
    hg.globalCompositeOperation = 'source-over';
    hg.clearRect(0, 0, layers.half.width, layers.half.height);
    hg.filter = `blur(${(3 + 4 * state.dof).toFixed(2)}px)`;
    hg.drawImage(g.canvas, 0, 0, layers.half.width, layers.half.height);
    hg.filter = 'none';
    hg.globalCompositeOperation = 'destination-in';
    const band = hg.createLinearGradient(0, 0, 0, layers.half.height);
    band.addColorStop(0, 'rgba(0,0,0,1)');
    band.addColorStop(0.24, 'rgba(0,0,0,0)');
    band.addColorStop(0.76, 'rgba(0,0,0,0)');
    band.addColorStop(1, 'rgba(0,0,0,1)');
    hg.fillStyle = band;
    hg.fillRect(0, 0, layers.half.width, layers.half.height);
    hg.globalCompositeOperation = 'source-over';
    g.globalAlpha = clamp(state.dof, 0, 1);
    g.drawImage(layers.half, 0, 0, w, h);
    g.globalAlpha = 1;
  }

  // Out-of-focus motes in front of the board, moving with parallax.
  const macro = smoothstep(3.5, 8, cm.zs * (FRAME_W / w));
  g.globalCompositeOperation = 'screen';
  for (let i = 0; i < 14; i++) {
    const mx = hash1d(i, 301) * 400 - 20;
    const my = hash1d(i, 302) * 230 - 15;
    const par = 1.25 + 0.35 * hash1d(i, 303);
    const sx = w / 2 + (mx - state.cam.x) * cm.zs * par + Math.sin(t * 0.4 + i) * 6;
    const sy = h / 2 + (my - state.cam.y) * cm.zs * par + Math.cos(t * 0.33 + i * 1.7) * 5;
    const r = (8 + 18 * hash1d(i, 304)) * (w / FRAME_W) * (0.6 + 0.8 * macro);
    if (sx < -r || sy < -r || sx > w + r || sy > h + r) continue;
    const a = (0.06 + 0.08 * hash1d(i, 305)) * (0.45 + 0.55 * macro);
    const grd = g.createRadialGradient(sx, sy, 0, sx, sy, r);
    grd.addColorStop(0, `rgba(255,236,200,${a.toFixed(4)})`);
    grd.addColorStop(0.7, `rgba(255,236,200,${(a * 0.6).toFixed(4)})`);
    grd.addColorStop(1, 'rgba(255,236,200,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(sx, sy, r, 0, TAU);
    g.fill();
  }
  g.globalCompositeOperation = 'source-over';

  // Vignette.
  const diag = Math.hypot(w, h) / 2;
  const vig = g.createRadialGradient(w / 2, h / 2, diag * 0.42, w / 2, h / 2, diag);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  g.fillStyle = vig;
  g.fillRect(0, 0, w, h);

  // Grain, re-seeded every frame.
  if (tiles.grain) {
    const pat = g.createPattern(tiles.grain, 'repeat');
    if (pat) {
      const ox = Math.floor(hash1d(state.frame, 401) * 128);
      const oy = Math.floor(hash1d(state.frame, 402) * 128);
      g.globalCompositeOperation = 'overlay';
      g.globalAlpha = 0.07;
      g.translate(-ox, -oy);
      g.fillStyle = pat;
      g.fillRect(0, 0, w + 128, h + 128);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
    }
  }
}

/* ------------------------------------------------------------------ the frame */

function renderBoardFrame(g, size, state, cache) {
  const [w, h] = size;
  if (!cache.tiles) cache.tiles = buildTiles(g);
  if (!cache.layers || cache.layers.w !== w || cache.layers.h !== h) {
    cache.layers = {
      w, h,
      cu: makeLayer(g, w, h), silk: makeLayer(g, w, h), light: makeLayer(g, w, h),
      quarter: makeLayer(g, Math.max(1, w >> 2), Math.max(1, h >> 2)), half: makeLayer(g, Math.max(1, w >> 1), Math.max(1, h >> 1)),
    };
  }
  const { tiles, layers } = cache;
  const cm = camMatrix(state.cam, w, h);
  const hd = Math.hypot(w, h) / 2 / cm.zs;
  const view = [state.cam.x - hd, state.cam.y - hd, state.cam.x + hd, state.cam.y + hd];

  // Desk, board shadow, laminate and its glass weave.
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.filter = 'none';
  const desk = g.createLinearGradient(0, 0, w, h);
  desk.addColorStop(0, css([26, 22, 18]));
  desk.addColorStop(1, css(TONE.desk));
  g.fillStyle = desk;
  g.fillRect(0, 0, w, h);
  useCam(g, cm);
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.6)';
  g.shadowBlur = 24 * (w / FRAME_W);
  g.shadowOffsetY = 8 * (w / FRAME_W);
  g.fillStyle = css(TONE.laminate);
  boardPath(g, 0);
  g.fill();
  g.restore();
  g.save();
  boardPath(g, 0);
  g.clip();
  octavePattern(g, cm, tiles.weave, 64, 2.4, 9, 0.45, [view[0], view[1], view[2], view[3]]);
  useCam(g, cm);

  // Copper pour with clearances and bevel rims, mottled under the mask.
  if (layers.cu) {
    const cu = layers.cu.getContext('2d');
    copperPass(cu, cm, size);
    octavePatternAtop(cu, cm, tiles.mottle, view);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(layers.cu, 0, 0);
    useCam(g, cm);
  }
  tracePass(g, cm, state);
  metalPass(g, cm, view);
  g.restore();

  // Silk, plotted and pin-holed, slightly soft.
  if (layers.silk) {
    silkPass(layers.silk.getContext('2d'), cm, size, state, tiles);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.filter = `blur(${(0.35 * (w / FRAME_W)).toFixed(3)}px)`;
    g.drawImage(layers.silk, 0, 0);
    g.filter = 'none';
  }

  // Light: wide bloom (quarter-res), narrow bloom, then the sharp copy.
  if (layers.light) {
    lightPass(layers.light.getContext('2d'), cm, size, state);
    const gain = state.glowGain;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'lighter';
    if (layers.quarter) {
      const qg = layers.quarter.getContext('2d');
      qg.setTransform(1, 0, 0, 1, 0, 0);
      qg.globalCompositeOperation = 'source-over';
      qg.clearRect(0, 0, layers.quarter.width, layers.quarter.height);
      qg.filter = `blur(${(6 * (w / FRAME_W)).toFixed(2)}px)`;
      qg.drawImage(layers.light, 0, 0, layers.quarter.width, layers.quarter.height);
      qg.filter = 'none';
      g.globalAlpha = clamp(gain, 0, 1);
      g.drawImage(layers.quarter, 0, 0, w, h);
    }
    g.filter = `blur(${(5 * (w / FRAME_W)).toFixed(2)}px)`;
    g.globalAlpha = clamp(0.7 * gain, 0, 1);
    g.drawImage(layers.light, 0, 0);
    g.filter = 'none';
    g.globalAlpha = clamp(gain, 0, 1);
    g.drawImage(layers.light, 0, 0);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  screenPass(g, size, cm, state, layers, tiles);
}

function octavePatternAtop(cu, cm, tile, view) {
  cu.globalCompositeOperation = 'source-atop';
  octavePattern(cu, cm, tile, 128, 22, 70, 0.9, view);
  cu.globalCompositeOperation = 'source-over';
}

/* ------------------------------------------------------------------ pixel filter */

function etchPixels(rgba, w, h, state, resolved) {
  const out = new Uint8ClampedArray(rgba.length);
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; p < lum.length; i += 4, p++) lum[p] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
  const amber = parseHexColor(resolved.currentColor, [255, 184, 82]);
  const upper = 0.64 - 0.1 * (resolved.traceScale - 1);
  const scanX = ((state.t / DURATION) * 1.4 - 0.2) * w;
  const reach = Math.max(2, w * 0.07);
  for (let y = 0; y < h; y++) {
    const band = Math.max(0, 1 - Math.min(y, h - 1 - y) / (h * 0.22)) * resolved.depthOfField;
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const l = lum[p];
      const gx = lum[y * w + Math.min(w - 1, x + 1)] - lum[y * w + Math.max(0, x - 1)];
      const gy = lum[Math.min(h - 1, y + 1) * w + x] - lum[Math.max(0, y - 1) * w + x];
      let c;
      let conducts = false;
      if (l > 0.86) {
        c = TONE.gold;
        conducts = true;
      } else if (l > upper) {
        c = TONE.rim;
        conducts = true;
      } else if (l > 0.3) c = TONE.pour;
      else c = TONE.laminate;
      if (Math.abs(gx) + Math.abs(gy) > 0.22) c = mixRgb(c, TONE.silk, 0.85);
      let r = c[0];
      let g = c[1];
      let b = c[2];
      if (conducts) {
        const k = resolved.glowGain * Math.exp(-Math.abs(x - scanX) / reach);
        r += amber[0] * k * 0.8;
        g += amber[1] * k * 0.8;
        b += amber[2] * k * 0.8;
      }
      const dim = 1 - 0.28 * band;
      const i = p * 4;
      out[i] = r * dim;
      out[i + 1] = g * dim;
      out[i + 2] = b * dim;
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

/* ------------------------------------------------------------------ host contract */

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  const cache = {};
  let frame = null;
  let sub = 0;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return etchPixels(rgba, w, h, styleState, resolved);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        renderBoardFrame(ctx2d, size, state, cache);
      },
    },
    dispose() {
      cache.layers = null;
      cache.tiles = null;
    },
  };
}
