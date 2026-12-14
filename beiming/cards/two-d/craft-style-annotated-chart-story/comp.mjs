// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 dataviz 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/dataviz/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/annotated-chart-story, comp side. Canvas2D renderer for the 10 s film and a pure-JS paper pass.
// Layers, back to front: paper + world dot grid -> gridlines, reference line, axes, ticks, torn top edge
// -> headline (world) -> series line, value-coloured dots (pop, ripple) -> pencilled notes (ring, leader,
// handwriting, doodle) -> empty next cell -> frozen tick strip -> caption band -> red-blue pencil (screen space).
// process(): multiplies any RGBA frame by a paper fibre texture fixed in world space (it moves with the camera).
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, CELL, LEAP_DAY, LETTERING, NEXT_DAY, NOTES, PARAMS_SPEC, PLOT, SCREEN, SUBTITLE_AT, TITLE_AT, X_LABEL_DAYS,
  dayX, endCellStrokes, evaluate, noteGeometry, polyLength, screenToWorld, tickValues, valueY, worldToScreen, writeFracs,
} from './evaluate.mjs';

// Every face is a repo font subset; there is no generic fallback, so a missing glyph fails the coverage test.
export const FACES = Object.freeze({
  brush: { family: 'MaShanZheng', weight: 400 },
  heading: { family: 'NotoSansSC', weight: 700 },
  caption: { family: 'NotoSansSC', weight: 500 },
  figures: { family: 'Barlow', weight: 400 },
  figuresStrong: { family: 'Barlow', weight: 500 },
});

const INK = [43, 38, 33];
const INK_SOFT = [116, 107, 96];
const GRIDLINE = [222, 214, 200];
const REFLINE = [194, 184, 168];
const DOT_GRID = [221, 213, 198];
const WOOD = [229, 200, 158];
const WOOD_SHADE = [198, 163, 118];
const POP_SEC = 0.24;
const RIPPLE_SEC = 0.4;

const css = (c, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1)})`;
const lw = (n, zoom) => n * Math.pow(zoom, -0.45); // world line width that thickens gently, not linearly, when close

/** The only place type is set. Per-glyph reveal with a short rise; returns the advance width. */
function letter(g, text, faceKey, px, x, y, opts = {}) {
  const face = FACES[faceKey];
  const { color = INK, alpha = 1, progress = 1, align = 'left', rise = 0.18 } = opts;
  g.font = `${face.weight} ${px}px "${face.family}"`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  const glyphs = [...text];
  const widths = glyphs.map((ch) => g.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0);
  let cx = align === 'right' ? x - total : align === 'center' ? x - total / 2 : x;
  const shown = clamp(progress) * glyphs.length;
  for (let i = 0; i < glyphs.length; i++) {
    const q = clamp((shown - i) * 1.6);
    if (q > 0 && glyphs[i] !== ' ') {
      g.fillStyle = css(color, alpha * q);
      g.fillText(glyphs[i], cx, y + (1 - easeOutCubic(q)) * rise * px);
    }
    cx += widths[i];
  }
  return total;
}

function resample(pts, upto, step) {
  const out = [[pts[0][0], pts[0][1], 0]];
  let s = 0;
  for (let i = 1; i < pts.length && s < upto; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const l = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.ceil(l / step));
    for (let k = 1; k <= n; k++) {
      const d = s + (l * k) / n;
      if (d > upto) {
        const u = (upto - s) / l;
        out.push([lerp(ax, bx, u), lerp(ay, by, u), upto]);
        return out;
      }
      out.push([lerp(ax, bx, k / n), lerp(ay, by, k / n), d]);
    }
    s += l;
  }
  return out;
}

/** A polyline in graphite: short segments with grainy alpha, tapered ends, a faint second pass beside the core. */
function graphite(g, pts, frac, rgb, width, seed) {
  if (frac <= 0 || pts.length < 2) return;
  const L = polyLength(pts);
  const seg = resample(pts, L * clamp(frac), 2.4);
  if (seg.length < 2) return;
  g.lineCap = 'round';
  for (let pass = 0; pass < 2; pass++) {
    const off = pass ? 0.5 : 0;
    for (let i = 1; i < seg.length; i++) {
      const [ax, ay] = seg[i - 1];
      const [bx, by, s] = seg[i];
      const taper = L > 0 ? 0.55 + 0.45 * Math.sin(Math.PI * clamp(s / L * 0.92 + 0.04)) : 1;
      const grain = 0.5 + 0.42 * hash1d(i * 3 + pass, seed);
      g.strokeStyle = css(rgb, (pass ? 0.3 : 1) * grain);
      g.lineWidth = width * taper * (pass ? 0.55 : 1);
      g.beginPath();
      g.moveTo(ax + off, ay + off * 0.6);
      g.lineTo(bx + off, by + off * 0.6);
      g.stroke();
    }
  }
}

function polyline(g, pts, frac) {
  const L = polyLength(pts);
  const seg = resample(pts, L * clamp(frac), 1e9);
  g.beginPath();
  g.moveTo(seg[0][0], seg[0][1]);
  for (let i = 1; i < seg.length; i++) g.lineTo(seg[i][0], seg[i][1]);
  g.stroke();
}

function applyCamera(g, cam, k) {
  g.setTransform(k, 0, 0, k, 0, 0);
  g.translate(SCREEN.ax + cam.sx, SCREEN.ay + cam.sy);
  g.rotate(cam.roll);
  g.scale(cam.zoom, cam.zoom);
  g.translate(-cam.x, -cam.y);
}

function visibleWorld(cam) {
  const corners = [[0, 0], [SCREEN.w, 0], [0, SCREEN.h], [SCREEN.w, SCREEN.h]].map(([x, y]) => screenToWorld(cam, x, y));
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}

function drawSheet(g, st, view) {
  const step = 24;
  const r = 1.05;
  g.fillStyle = css(DOT_GRID);
  g.beginPath();
  for (let y = Math.floor(view.y0 / step) * step; y <= view.y1; y += step) {
    for (let x = Math.floor(view.x0 / step) * step; x <= view.x1; x += step) {
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, Math.PI * 2);
    }
  }
  g.fill();
}

function drawFrame(g, st) {
  const { axes, cam, vmax } = st;
  const z = cam.zoom;
  const ticks = tickValues(vmax);
  const yTip = lerp(PLOT.bot, PLOT.top, axes.y);
  const tickAlpha = (v) => (axes.y > 0 ? clamp((valueY(v, vmax) - yTip) / 12 + (axes.y >= 1 ? 1 : 0)) : 0);
  // gridlines and the reference line (first-week mean: the centre of the colour ramp)
  g.lineWidth = lw(1, z);
  for (const v of ticks) {
    if (v === 0) continue;
    const a = tickAlpha(v) * clamp((vmax - v) / 40 + 1);
    if (a <= 0) continue;
    g.strokeStyle = css(GRIDLINE, a);
    g.beginPath();
    g.moveTo(PLOT.left, valueY(v, vmax));
    g.lineTo(PLOT.right, valueY(v, vmax));
    g.stroke();
  }
  const ry = valueY(st.rampCenter, vmax);
  g.strokeStyle = css(REFLINE, tickAlpha(st.rampCenter));
  g.lineWidth = lw(1.3, z);
  g.beginPath();
  g.moveTo(PLOT.left, ry);
  g.lineTo(PLOT.right, ry);
  g.stroke();

  // the first mark's drop line becomes the x axis
  const m1 = st.marks[0];
  if (axes.drop > 0 && axes.x < 1) {
    g.save();
    g.setLineDash([lw(3, z), lw(3, z)]);
    g.strokeStyle = css(INK_SOFT, 0.8 * (1 - axes.x));
    g.lineWidth = lw(1, z);
    polyline(g, [[m1.x, m1.y], [m1.x, PLOT.bot]], axes.drop);
    g.restore();
  }
  g.strokeStyle = css(INK);
  g.lineWidth = lw(1.5, z);
  if (axes.x > 0) {
    g.beginPath();
    g.moveTo(lerp(dayX(1), PLOT.left, axes.x), PLOT.bot);
    g.lineTo(lerp(dayX(1), PLOT.right, axes.x), PLOT.bot);
    g.stroke();
  }
  if (axes.y > 0) {
    g.beginPath();
    g.moveTo(PLOT.left, PLOT.bot);
    g.lineTo(PLOT.left, yTip);
    g.stroke();
  }
  // top edge of the plot: pierced by the leap, the tear stays as a scar
  if (axes.top > 0) {
    const xEnd = lerp(PLOT.left, PLOT.right, axes.top);
    g.lineWidth = lw(1.2, z);
    g.strokeStyle = css(INK, 0.85);
    const bx = dayX(LEAP_DAY);
    const gap = 15;
    g.beginPath();
    if (st.pierced) {
      g.moveTo(PLOT.left, PLOT.top);
      g.lineTo(bx - gap, PLOT.top);
      g.lineTo(bx - gap + 6, PLOT.top - 11);
      g.lineTo(bx - gap + 9, PLOT.top - 4);
      g.moveTo(bx + gap - 9, PLOT.top - 5);
      g.lineTo(bx + gap - 5, PLOT.top - 13);
      g.lineTo(bx + gap, PLOT.top);
      g.lineTo(xEnd, PLOT.top);
      for (const [dx, dy] of [[-4, 7], [3, 9], [8, 5]]) {
        g.moveTo(bx + dx * 0.6, PLOT.top + 1);
        g.lineTo(bx + dx, PLOT.top + dy);
      }
    } else {
      g.moveTo(PLOT.left, PLOT.top);
      g.lineTo(xEnd, PLOT.top);
    }
    g.stroke();
  }
  // ticks and their figures
  g.lineWidth = lw(1.2, z);
  for (const v of ticks) {
    const a = tickAlpha(v) * clamp((vmax - v) / 40 + 1);
    if (a <= 0) continue;
    const y = valueY(v, vmax);
    g.strokeStyle = css(INK, a);
    g.beginPath();
    g.moveTo(PLOT.left - 6, y);
    g.lineTo(PLOT.left, y);
    g.stroke();
    letter(g, String(v), 'figures', 15, PLOT.left - 12, y + 5, { color: INK_SOFT, alpha: a, align: 'right' });
  }
  for (const d of X_LABEL_DAYS) {
    const m = st.marks[d - 1];
    if (!m.landed) continue;
    const a = clamp(m.fresh / 0.15) * (d === 1 ? axes.x : 1);
    const strong = d === LEAP_DAY;
    letter(g, String(d), strong ? 'figuresStrong' : 'figures', 15, dayX(d), PLOT.bot + 24, { color: strong ? INK : INK_SOFT, alpha: a, align: 'center' });
  }
  if (st.endCell > 0.3) {
    letter(g, String(NEXT_DAY), 'figures', 15, dayX(NEXT_DAY), PLOT.bot + 24, { color: INK_SOFT, alpha: clamp((st.endCell - 0.3) * 4), align: 'center' });
  }
}

function drawHeadline(g, st) {
  if (st.title <= 0) return;
  const p = st.title;
  const w = letter(g, LETTERING.titleBrush.text, 'brush', 58, TITLE_AT.x, TITLE_AT.y, { progress: p * 2, rise: 0.12 });
  letter(g, LETTERING.titleSans.text, 'heading', 44, TITLE_AT.x + w + 16, TITLE_AT.y - 2, { progress: p * 2 - 1, rise: 0.12 });
  if (st.subtitle > 0) {
    letter(g, LETTERING.subtitle.text, 'figures', 16, SUBTITLE_AT.x, SUBTITLE_AT.y, { color: INK_SOFT, progress: st.subtitle });
  }
}

function drawSeries(g, st, p) {
  const z = st.cam.zoom;
  const ms = st.marks;
  g.strokeStyle = css(INK);
  g.lineWidth = lw(2.2, z);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  for (let i = 1; i < ms.length; i++) {
    if (!ms[i].landed) break;
    const grow = clamp(ms[i].fresh / 0.07);
    g.beginPath();
    g.moveTo(ms[i - 1].x, ms[i - 1].y);
    g.lineTo(lerp(ms[i - 1].x, ms[i].x, grow), lerp(ms[i - 1].y, ms[i].y, grow));
    g.stroke();
  }
  for (const m of ms) {
    if (!m.landed) continue;
    const pop = m.fresh < POP_SEC ? 1 + 0.45 * Math.sin((Math.PI * m.fresh) / POP_SEC) : 1;
    const r = p.dotRadius * pop;
    if (m.ripple && m.fresh < RIPPLE_SEC) {
      const u = m.fresh / RIPPLE_SEC;
      g.strokeStyle = css(INK_SOFT, 0.55 * (1 - u));
      g.lineWidth = lw(1, z);
      g.beginPath();
      g.arc(m.x, m.y, r + 30 * easeOutCubic(u), 0, Math.PI * 2);
      g.stroke();
    }
    g.fillStyle = css(m.color);
    g.beginPath();
    g.arc(m.x, m.y, r, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = css(INK);
    g.lineWidth = lw(1.5, z);
    g.stroke();
  }
}

function drawNotes(g, st, p, leads) {
  const z = st.cam.zoom;
  for (const note of NOTES) {
    const prog = st.notes[note.id];
    if (prog <= 0) continue;
    const m = st.marks[note.day - 1];
    const geo = noteGeometry(note, p.dotRadius);
    const strokes = geo.strokes.map((s) => s.map(([x, y]) => [m.x + x, m.y + y]));
    const { fracs } = writeFracs(strokes, prog);
    const rgb = leads[note.lead];
    strokes.forEach((s, i) => graphite(g, s, fracs[i], rgb, lw(i < 2 ? 1.5 : 2.3, z), `${note.id}-${i}`));
  }
  if (st.valueLabel > 0) {
    const m = st.marks[LEAP_DAY - 1];
    letter(g, LETTERING.valueLabel.text, 'figuresStrong', 16, m.x - 14, m.y - 18, { color: INK_SOFT, progress: st.valueLabel, align: 'right' });
  }
}

function drawEndCell(g, st, leads) {
  if (st.endCell <= 0) return;
  const z = st.cam.zoom;
  const strokes = endCellStrokes();
  const { fracs } = writeFracs(strokes, st.endCell);
  g.save();
  g.setLineDash([lw(6, z), lw(5, z)]);
  g.strokeStyle = css(INK_SOFT, 0.9);
  g.lineWidth = lw(1.3, z);
  polyline(g, strokes[0], fracs[0]);
  g.restore();
  for (let i = 1; i < strokes.length; i++) graphite(g, strokes[i], fracs[i], leads.memory, lw(2.6, z), `cell-${i}`);
}

function drawFrozenTicks(g, st, paper) {
  const cam = st.cam;
  const axisX = worldToScreen(cam, PLOT.left, PLOT.bot)[0];
  const a = smoothstep(70, 20, axisX) * (st.axes.y >= 1 ? 1 : 0);
  if (a <= 0) return;
  // the strip spans only the plot's own height on screen, so it never covers the headline
  const y0 = clamp(worldToScreen(cam, PLOT.left, PLOT.top)[1] - 12, 0, SCREEN.captionTop);
  const y1 = clamp(worldToScreen(cam, PLOT.left, PLOT.bot)[1] + 12, 0, SCREEN.captionTop);
  if (y1 - y0 < 2) return;
  g.fillStyle = css(paper, 0.94 * a);
  g.fillRect(0, y0, 60, y1 - y0);
  g.strokeStyle = css(INK_SOFT, 0.5 * a);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(60.5, y0);
  g.lineTo(60.5, y1);
  g.stroke();
  for (const v of tickValues(st.vmax)) {
    const y = worldToScreen(cam, PLOT.left, valueY(v, st.vmax))[1];
    if (y < Math.max(14, y0 + 6) || y > Math.min(SCREEN.captionTop - 6, y1)) continue;
    letter(g, String(v), 'figures', 14, 52, y + 5, { color: INK_SOFT, alpha: a, align: 'right' });
  }
}

function drawCaption(g, st, paper) {
  const grad = g.createLinearGradient(0, SCREEN.captionTop - 18, 0, SCREEN.captionTop + 8);
  grad.addColorStop(0, css(paper, 0));
  grad.addColorStop(1, css(paper, 0.95));
  g.fillStyle = grad;
  g.fillRect(0, SCREEN.captionTop - 18, SCREEN.w, SCREEN.h - SCREEN.captionTop + 18);
  const c = st.caption;
  if (!c) return;
  const x = 130;
  const out = clamp((st.t - c.t1) / 0.125);
  const lift = -10 * out;
  const alpha = 1 - out;
  const ruleIn = clamp((st.t - c.t0) / 0.2);
  g.strokeStyle = css(INK_SOFT, 0.7 * alpha);
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(x, SCREEN.captionTop + 10.5);
  g.lineTo(x + 300 * easeOutCubic(ruleIn), SCREEN.captionTop + 10.5);
  g.stroke();
  letter(g, c.kicker, 'figures', 14, x, SCREEN.captionTop + 32 + lift, { color: INK_SOFT, alpha });
  const glyphs = [...c.text].length;
  const shown = clamp((st.t - c.t0) / (0.06 * glyphs));
  letter(g, c.text, 'caption', 28, x, SCREEN.captionTop + 72 + lift, { color: INK, alpha, progress: shown, rise: 0.22 });
}

/** The red-blue pencil, tip end only, entering from the lower right; its shadow drifts and softens with lift. */
function drawPencil(g, st, leads) {
  const pen = st.pencil;
  if (!pen.visible) return;
  const [sx, sy] = worldToScreen(st.cam, pen.x, pen.y);
  const end = pen.flip < 0.5 ? leads.memory : leads.record;
  const squash = Math.max(0.1, Math.abs(Math.cos(Math.PI * pen.flip)));
  const s = 1 + 0.08 * pen.lift;
  const half = 9.5;
  const outline = [[0, 0], [9.5, -2.3], [42, -half], [1400, -half], [1400, half], [42, half], [9.5, 2.3]];
  const shape = (ox, oy) => {
    g.beginPath();
    outline.forEach(([u, v], i) => (i ? g.lineTo(u + ox, v + oy) : g.moveTo(u + ox, v + oy)));
    g.closePath();
  };
  // shadow: farther and softer the higher the pencil is
  g.save();
  g.translate(sx + 3 + pen.lift * 30, sy + 5 + pen.lift * 24);
  g.rotate(pen.angle);
  g.scale(s * squash, s);
  g.filter = `blur(${(1.2 + pen.lift * 7).toFixed(2)}px)`;
  g.fillStyle = css([70, 56, 40], 0.24 - 0.08 * Math.min(1, pen.lift));
  shape(0, 0);
  g.fill();
  g.restore();

  g.save();
  g.translate(sx, sy);
  g.rotate(pen.angle);
  g.scale(s * squash, s);
  // wood cone with two grain lines
  g.fillStyle = css(WOOD);
  g.beginPath();
  g.moveTo(9.5, -2.3);
  g.lineTo(44, -half);
  g.lineTo(44, half);
  g.lineTo(9.5, 2.3);
  g.closePath();
  g.fill();
  g.strokeStyle = css(WOOD_SHADE, 0.7);
  g.lineWidth = 0.8;
  g.beginPath();
  g.moveTo(14, -1.2);
  g.lineTo(40, -5);
  g.moveTo(16, 1.6);
  g.lineTo(41, 4.5);
  g.stroke();
  // painted hex body: three visible facets, scalloped where the knife stopped
  const bands = [[-half, -3.2, mixRgb(end, [255, 255, 255], 0.3)], [-3.2, 3.2, end], [3.2, half, mixRgb(end, [0, 0, 0], 0.28)]];
  for (const [v0, v1, col] of bands) {
    g.fillStyle = css(col);
    g.beginPath();
    g.moveTo(44 + 4 * Math.cos(((v0 + half) / (2 * half)) * Math.PI * 3), v0);
    for (let k = 1; k <= 6; k++) {
      const v = lerp(v0, v1, k / 6);
      g.lineTo(44 + 4 * Math.cos(((v + half) / (2 * half)) * Math.PI * 3), v);
    }
    g.lineTo(1400, v1);
    g.lineTo(1400, v0);
    g.closePath();
    g.fill();
  }
  // lead
  g.fillStyle = css(mixRgb(end, [20, 18, 16], 0.25));
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(9.8, -2.5);
  g.lineTo(9.8, 2.5);
  g.closePath();
  g.fill();
  g.restore();
}

// ---------------------------------------------------------------- paper fibre, fixed in world space
const TILE = 256;
let tileCache = null;
function periodicNoise(x, y, period, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const h = (a, b) => hash2d(((a % period) + period) % period, ((b % period) + period) % period, seed);
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}
/** 256 x 256 wrapping fibre texture in [-1, 1]: soft mottling, fine tooth, short curled fibres. */
export function paperTile() {
  if (tileCache) return tileCache;
  const t = new Float32Array(TILE * TILE);
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const mottle = periodicNoise(x / 32, y / 32, TILE / 32, 7) - 0.5;
      const tooth = hash2d(x, y, 41) - 0.5;
      t[y * TILE + x] = mottle * 0.75 + tooth * 0.5;
    }
  }
  for (let k = 0; k < 240; k++) {
    let x = hash1d(k, 'fx') * TILE;
    let y = hash1d(k, 'fy') * TILE;
    let a = hash1d(k, 'fa') * Math.PI * 2;
    const curl = (hash1d(k, 'fc') - 0.5) * 0.12;
    const len = 10 + hash1d(k, 'fl') * 30;
    const sign = hash1d(k, 'fs') < 0.6 ? -1 : 1;
    for (let s = 0; s < len; s += 0.7) {
      const xi = ((Math.round(x) % TILE) + TILE) % TILE;
      const yi = ((Math.round(y) % TILE) + TILE) % TILE;
      t[yi * TILE + xi] += sign * 0.6 * Math.sin((Math.PI * s) / len);
      x += Math.cos(a) * 0.7;
      y += Math.sin(a) * 0.7;
      a += curl;
    }
  }
  for (let i = 0; i < t.length; i++) t[i] = clamp(t[i], -1, 1);
  tileCache = t;
  return t;
}
function sampleTile(t, wx, wy) {
  const x = wx - Math.floor(wx / TILE) * TILE;
  const y = wy - Math.floor(wy / TILE) * TILE;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const x1 = (x0 + 1) % TILE;
  const y1 = (y0 + 1) % TILE;
  const r0 = y0 * TILE;
  const r1 = y1 * TILE;
  return lerp(lerp(t[r0 + x0], t[r0 + x1], fx), lerp(t[r1 + x0], t[r1 + x1], fx), fy);
}

/** Multiply an RGBA frame by the world-anchored paper and a light vignette. Never mutates its input. */
export function paperPass(src, W, H, cam, params, { vignette = 0.06 } = {}) {
  const out = new Uint8ClampedArray(src.length);
  const tile = paperTile();
  const k = SCREEN.w / W;
  const c = Math.cos(cam.roll);
  const s = Math.sin(cam.roll);
  const amp = params.paperGrain * 0.055;
  for (let y = 0; y < H; y++) {
    const dy = (y + 0.5) * k - SCREEN.ay - cam.sy;
    const vy = ((y + 0.5) / H - 0.5) * 2;
    for (let x = 0; x < W; x++) {
      const dx = (x + 0.5) * k - SCREEN.ax - cam.sx;
      const wx = cam.x + (dx * c + dy * s) / cam.zoom;
      const wy = cam.y + (-dx * s + dy * c) / cam.zoom;
      const vx = ((x + 0.5) / W - 0.5) * 2;
      const f = (1 + amp * sampleTile(tile, wx, wy)) * (1 - vignette * (vx * vx * 0.6 + vy * vy * 0.4));
      const i = (y * W + x) * 4;
      out[i] = src[i] * f;
      out[i + 1] = src[i + 1] * f;
      out[i + 2] = src[i + 2] * f;
      out[i + 3] = src[i + 3];
    }
  }
  return out;
}

// ---------------------------------------------------------------- comp entry
export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let state = null;

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const paper = parseHexColor(p.paperTint);
    const leads = { memory: parseHexColor(p.memoryLead), record: parseHexColor(p.recordLead) };
    const k = W / SCREEN.w;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = css(paper);
    g.fillRect(0, 0, W, H);
    applyCamera(g, st.cam, k);
    drawSheet(g, st, visibleWorld(st.cam));
    drawFrame(g, st);
    drawHeadline(g, st);
    drawSeries(g, st, p);
    drawNotes(g, st, p, leads);
    drawEndCell(g, st, leads);
    g.setTransform(k, 0, 0, k, 0, 0);
    drawFrozenTicks(g, st, paper);
    drawCaption(g, st, paper);
    drawPencil(g, st, leads);
    g.restore();
  }

  return {
    object: {
      renderCanvas,
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame) before process()`);
        const [W, H] = checkRgba(rgba, size, CARD_ID);
        return paperPass(rgba, W, H, state.cam, params);
      },
    },
    apply(frame = 0, sub = 0) {
      state = evaluate(ctx, params, frame, sub).styleState;
      return state;
    },
    dispose() {
      state = null;
    },
  };
}
