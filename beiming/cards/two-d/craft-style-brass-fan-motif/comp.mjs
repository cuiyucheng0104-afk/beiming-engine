// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 art-deco 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/art-deco/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/brass-fan-motif comp side: the 10 s Canvas2D film 「北冥 · 远洋」 plus a gold-toning pixel pass.
// Engraved brass keylines on warm lacquer, airbrushed hard-edged volumes, fans and rays built on one
// vertical axis; doors and the sea go through a real pinhole camera (math3d). Pure, no host imports.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import { archHalf, CARD_ID, evaluate, GATE, KUN, PARAMS_SPEC, SCREEN_TEXT } from './evaluate.mjs';

const W0 = 1280;
const H0 = 720;
const HORIZON_Y = 440; // lens shift: eye-level horizon sits 80 px under frame centre, verticals stay parallel
const FOCAL = H0 / 2 / Math.tan((20 * Math.PI) / 180);

const LACQUER = [14, 10, 7];
const UMBER = [52, 36, 18];
const CUT = [46, 31, 12];
const IVORY = [239, 228, 204];
const BRASS = Object.freeze({ shadow: [94, 67, 26], base: [191, 148, 64], light: [235, 207, 133], hot: [255, 241, 204] });

const css = (c, a = 1) => (a >= 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(3)})`);
const shade = (c, k) => mixRgb(c, [0, 0, 0], k);
const tint = (c, k) => mixRgb(c, [255, 255, 255], k);

// ---------- metal and lines ----------

/** Banded brass ramp: shadow → base → light → hot (at `s`) → light → base → shadow → base. */
export function brassStops(s) {
  const at = clamp(s, 0.1, 0.9);
  return [
    { at: 0, rgb: BRASS.shadow },
    { at: clamp(at - 0.34), rgb: BRASS.base },
    { at: clamp(at - 0.12), rgb: BRASS.light },
    { at, rgb: BRASS.hot },
    { at: clamp(at + 0.1), rgb: BRASS.light },
    { at: clamp(at + 0.3), rgb: BRASS.base },
    { at: clamp(at + 0.48), rgb: BRASS.shadow },
    { at: 1, rgb: BRASS.base },
  ];
}

function brassGradient(g, x0, y0, x1, y1, s = 0.42) {
  const gr = g.createLinearGradient(x0, y0, x1, y1);
  for (const stop of brassStops(s)) gr.addColorStop(stop.at, css(stop.rgb));
  return gr;
}

function trace(g, pts, closed = false, fresh = true) {
  if (fresh) g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (closed) g.closePath();
}

function polyLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

/** Leading fraction of a polyline, so a line can engrave itself. */
export function trimPolyline(pts, f) {
  if (f >= 1) return pts;
  const goal = polyLength(pts) * Math.max(0, f);
  const out = [pts[0]];
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (run + seg >= goal) {
      const k = seg > 0 ? (goal - run) / seg : 0;
      out.push([lerp(pts[i - 1][0], pts[i][0], k), lerp(pts[i - 1][1], pts[i][1], k)]);
      return out;
    }
    run += seg;
    out.push(pts[i]);
  }
  return out;
}

/** Parallel copy of an open polyline at signed distance d, mitred at the joints. */
function shiftPolyline(pts, d) {
  const n = pts.length;
  const normal = (a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1;
    return [-dy / L, dx / L];
  };
  return pts.map((p, i) => {
    const na = i > 0 ? normal(pts[i - 1], p) : null;
    const nb = i < n - 1 ? normal(p, pts[i + 1]) : null;
    let m = na && nb ? [na[0] + nb[0], na[1] + nb[1]] : (na ?? nb);
    const L = Math.hypot(m[0], m[1]) || 1;
    m = [m[0] / L, m[1] / L];
    const cos = na && nb ? Math.max(0.3, m[0] * na[0] + m[1] * na[1]) : 1;
    return [p[0] + (m[0] * d) / cos, p[1] + (m[1] * d) / cos];
  });
}

/**
 * Engraved brass line: a dark cut 1.8 px wider than the line, the banded metal line, then a hairline
 * glint on top (lines under 1.6 px skip the glint). `part` draws it on; `twin` adds parallel rails.
 */
export function engrave(g, pts, o = {}) {
  const { w = 2.2, part = 1, closed = false, twin = 0, glow = 0, sheen = 0.42, alpha = 1, color = null, box = null } = o;
  if (part <= 0 || pts.length < 2) return;
  const loop = closed ? [...pts, pts[0]] : pts;
  const path = trimPolyline(loop, part);
  if (path.length < 2) return;
  const [bx0, by0, bx1, by1] = box ?? [0, 0, W0, H0];
  g.save();
  g.globalAlpha *= alpha;
  g.lineJoin = 'miter';
  g.miterLimit = 5;
  g.lineCap = 'butt';
  trace(g, path);
  if (glow > 0) {
    g.shadowColor = color ? css(color, 0.75 * glow) : css([255, 198, 108], 0.75 * glow);
    g.shadowBlur = 5 + 13 * glow;
  }
  g.strokeStyle = css(color ? shade(color, 0.62) : CUT);
  g.lineWidth = w + 1.8;
  g.stroke();
  g.shadowBlur = 0;
  g.shadowColor = 'rgba(0,0,0,0)';
  g.strokeStyle = color ? css(color) : brassGradient(g, bx0, by0, bx1, by1, sheen);
  g.lineWidth = w;
  g.stroke();
  if (w >= 1.6) {
    g.strokeStyle = css(color ? tint(color, 0.6) : BRASS.hot, 0.55);
    g.lineWidth = Math.max(0.5, w * 0.3);
    g.stroke();
  }
  if (twin) {
    for (const d of [-twin, twin]) {
      trace(g, shiftPolyline(path, d));
      g.strokeStyle = color ? css(color) : brassGradient(g, bx0, by0, bx1, by1, sheen + 0.12);
      g.lineWidth = w * 0.55;
      g.stroke();
    }
  }
  g.restore();
}

/** Hard-edged lacquer volume: airbrushed lit → base → shade inside the edge, brass rim on the lit side. */
function lacquer(g, pts, { base, lit = null, dark = null, light = -2.35, rim = 0, rimRgb = BRASS.light, alpha = 1 }) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, R = Math.max(x1 - x0, y1 - y0) / 2 || 1;
  const ux = Math.cos(light), uy = Math.sin(light);
  const gr = g.createLinearGradient(cx + ux * R, cy + uy * R, cx - ux * R, cy - uy * R);
  gr.addColorStop(0, css(lit ?? tint(base, 0.34)));
  gr.addColorStop(0.45, css(base));
  gr.addColorStop(1, css(dark ?? shade(base, 0.6)));
  g.save();
  g.globalAlpha *= alpha;
  trace(g, pts, true);
  g.fillStyle = gr;
  g.fill();
  if (rim > 0) {
    g.clip();
    g.translate(-ux * rim * 1.5, -uy * rim * 1.5);
    trace(g, pts, true);
    g.strokeStyle = css(rimRgb, 0.9);
    g.lineWidth = rim * 2;
    g.stroke();
  }
  g.restore();
}

// ---------- ornaments ----------

/** Radial ray field centred on (cx, cy), symmetric about the vertical through it. */
function rayBurst(g, cx, cy, o) {
  const { n: nIn, r0, r1, wedge = 0.06, w = 2, alpha = 1, sheen = 0.45, glow = 0, short = 0.64 } = o;
  if (r1 <= r0 + 1) return;
  const n = Math.max(8, nIn - (nIn % 2));
  const step = TAU / n;
  g.save();
  g.globalAlpha *= alpha;
  if (wedge > 0) {
    g.beginPath();
    for (let i = 0; i < n; i += 2) {
      const a = -Math.PI / 2 + i * step;
      const p = a - step / 2, q = a + step / 2;
      g.moveTo(cx + Math.cos(p) * r0, cy + Math.sin(p) * r0);
      g.lineTo(cx + Math.cos(p) * r1, cy + Math.sin(p) * r1);
      g.lineTo(cx + Math.cos(q) * r1, cy + Math.sin(q) * r1);
      g.lineTo(cx + Math.cos(q) * r0, cy + Math.sin(q) * r0);
      g.closePath();
    }
    g.fillStyle = css(BRASS.base, wedge);
    g.fill();
  }
  if (glow > 0) {
    g.shadowColor = css([255, 198, 108], 0.6 * glow);
    g.shadowBlur = 8 * glow;
  }
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + i * step;
    const long = i % 2 === 0;
    const re = long ? r1 : r0 + (r1 - r0) * short;
    const hw = (long ? w : w * 0.6) * 0.5;
    const nx = -Math.sin(a), ny = Math.cos(a), ca = Math.cos(a), sa = Math.sin(a);
    g.moveTo(cx + ca * r0 + nx * 0.3, cy + sa * r0 + ny * 0.3);
    g.lineTo(cx + ca * re + nx * hw, cy + sa * re + ny * hw);
    g.lineTo(cx + ca * re - nx * hw, cy + sa * re - ny * hw);
    g.lineTo(cx + ca * r0 - nx * 0.3, cy + sa * r0 - ny * 0.3);
    g.closePath();
  }
  g.fillStyle = brassGradient(g, cx - r1, cy - r1, cx + r1, cy + r1, sheen);
  g.fill();
  g.restore();
}

function arcPoints(cx, cy, r, a0, a1, n = 32) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = lerp(a0, a1, i / n);
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/** A folding fan pivoting at (cx, cy) facing `dir`: airbrushed leaf, brass ribs, double rim. */
function brassFan(g, cx, cy, { rIn = 0, rOut, dir, half, ribs, fill, sheen = 0.42, glow = 0, lw = 1, box = null }) {
  if (half <= 0.002 || rOut <= rIn + 1) return;
  const a0 = dir - half, a1 = dir + half;
  const outer = arcPoints(cx, cy, rOut, a0, a1, 36);
  const inner = rIn > 0 ? arcPoints(cx, cy, rIn, a1, a0, 18) : [[cx, cy]];
  const leaf = [...outer, ...inner];
  const gr = g.createRadialGradient(cx, cy, rIn, cx, cy, rOut);
  gr.addColorStop(0, css(shade(fill, 0.55)));
  gr.addColorStop(0.62, css(fill));
  gr.addColorStop(1, css(tint(fill, 0.3)));
  g.save();
  trace(g, leaf, true);
  g.fillStyle = gr;
  g.fill();
  g.restore();
  const b = box ?? [cx - rOut, cy - rOut, cx + rOut, cy + rOut];
  for (let i = 0; i <= ribs; i++) {
    const a = lerp(a0, a1, i / ribs);
    const r0 = Math.max(rIn, rOut * 0.16);
    engrave(g, [[cx + Math.cos(a) * r0, cy + Math.sin(a) * r0], [cx + Math.cos(a) * rOut, cy + Math.sin(a) * rOut]],
      { w: 1.25 * lw, sheen, box: b });
  }
  engrave(g, outer, { w: 2.2 * lw, twin: 3.2 * lw, sheen, glow, box: b });
  engrave(g, arcPoints(cx, cy, Math.max(rIn, rOut * 0.3), a0, a1, 16), { w: 1.4 * lw, sheen, box: b });
}

/** Four-point star glint. */
function glint(g, x, y, r, a = 1) {
  if (a <= 0.01 || r <= 0.3) return;
  g.save();
  g.globalAlpha *= clamp(a, 0, 1);
  const k = r * 0.2;
  g.beginPath();
  g.moveTo(x, y - r);
  g.quadraticCurveTo(x + k, y - k, x + r, y);
  g.quadraticCurveTo(x + k, y + k, x, y + r);
  g.quadraticCurveTo(x - k, y + k, x - r, y);
  g.quadraticCurveTo(x - k, y - k, x, y - r);
  g.fillStyle = css(BRASS.hot);
  g.shadowColor = css([255, 210, 130], 0.8);
  g.shadowBlur = r * 0.8;
  g.fill();
  g.restore();
}

function halo(g, x, y, r, rgb, a) {
  if (a <= 0.005 || r <= 1) return;
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, css(rgb, a));
  gr.addColorStop(1, css(rgb, 0));
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
}

function fontOf(weight, px, family) {
  return `${weight} ${Math.round(px)}px "${family}"`;
}

// ---------- camera ----------

/** Pinhole camera on the axis looking down -Z, horizon shifted to HORIZON_Y. */
export function makeView(eyeZ) {
  const vp = mat4.mul(mat4.perspective(40, W0 / H0, 1, 80000), mat4.lookAt([0, 0, eyeZ], [0, 0, eyeZ - 1], [0, 1, 0]));
  return {
    eyeZ,
    at(X, Y, Z) {
      const p = projectPerspective([X, Y, Z], vp, W0, H0);
      return p.w > 1 ? [p.x, p.y + (HORIZON_Y - H0 / 2)] : null;
    },
    scale(Z) {
      return eyeZ - Z > 1 ? FOCAL / (eyeZ - Z) : Infinity;
    },
  };
}

/** Screen corners of one door leaf (side -1 left, +1 right) hinged at the jamb, swung into depth. */
export function doorLeafPoint(view, side, angle, u, v) {
  const r = u * GATE.holeHalfW;
  const X = side * GATE.holeHalfW - side * r * Math.cos(angle);
  const Z = -r * Math.sin(angle);
  return view.at(X, lerp(GATE.holeBottom, GATE.holeTop, v), Z);
}

export function doorLeafCorners(view, side, angle) {
  return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => doorLeafPoint(view, side, angle, u, v));
}

// ---------- scene layers ----------

function drawSky(g, st) {
  const sky = g.createLinearGradient(0, 0, 0, HORIZON_Y);
  sky.addColorStop(0, css(shade(LACQUER, 0.4)));
  sky.addColorStop(1, css(mixRgb(LACQUER, UMBER, 0.45 + 0.4 * st.dawn)));
  g.fillStyle = sky;
  g.fillRect(0, 0, W0, H0);
  halo(g, W0 / 2, HORIZON_Y, 560, [205, 150, 70], 0.16 + 0.22 * st.dawn);
}

function drawStars(g, st) {
  for (let i = 0; i < 9; i++) {
    const dx = 120 + hash1d(i, 'bf-star-x') * 500;
    const y = 36 + hash1d(i, 'bf-star-y') * 300;
    const r = 3 + hash1d(i, 'bf-star-r') * 6;
    const tw = 0.55 + 0.45 * Math.sin(st.t * (2 + hash1d(i, 'bf-star-s') * 3) + i * 1.7);
    for (const s of [-1, 1]) glint(g, W0 / 2 + s * dx, y, r * (0.7 + 0.3 * tw), 0.45 + 0.5 * tw);
  }
}

function drawFanCrown(g, st, pal, p) {
  const cx = W0 / 2, cy = HORIZON_Y;
  for (const fan of st.fans) {
    if (fan.open <= 0.001) continue;
    const odd = Math.abs(fan.j) % 2 === 1;
    brassFan(g, cx, cy, {
      rIn: 150,
      rOut: lerp(250, 334, Math.min(1, fan.open)),
      dir: fan.dir,
      half: fan.half * fan.open,
      ribs: p.fanRibs,
      fill: odd ? mixRgb(LACQUER, pal.jewel, 0.35) : pal.jewel,
      sheen: st.crownSheen,
      glow: 0.25 * p.glow,
      box: [cx - 340, cy - 340, cx + 340, cy],
    });
    const tip = [cx + Math.cos(fan.dir) * 350, cy + Math.sin(fan.dir) * 350];
    glint(g, tip[0], tip[1], 7 * Math.min(1, fan.open), Math.min(1, fan.open));
  }
  // nested half rings close the crown into one architectural arch, drawn from both horizon ends to the top
  for (const [r, w] of [[364, 2.4], [382, 1.4]]) {
    engrave(g, arcPoints(cx, cy, r, Math.PI, Math.PI * 1.5, 40), { w, part: st.crownArcs, glow: 0.3 * p.glow, sheen: st.crownSheen });
    engrave(g, arcPoints(cx, cy, r, TAU, Math.PI * 1.5, 40), { w, part: st.crownArcs, glow: 0.3 * p.glow, sheen: st.crownSheen });
  }
}

function drawSun(g, st, p) {
  const cx = W0 / 2, cy = HORIZON_Y, r = 118;
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
  gr.addColorStop(0, css(BRASS.hot));
  gr.addColorStop(0.55, css(mixRgb(BRASS.light, IVORY, 0.4)));
  gr.addColorStop(1, css(BRASS.base));
  g.save();
  g.beginPath();
  g.arc(cx, cy, r, Math.PI, TAU);
  g.closePath();
  g.fillStyle = gr;
  g.globalAlpha = 0.55 + 0.45 * st.dawn;
  g.fill();
  g.restore();
  for (const [k, rr] of [[0, 130], [1, 140]]) {
    engrave(g, arcPoints(cx, cy, rr, Math.PI, TAU, 40), { w: k ? 1.2 : 2, part: st.horizonRays, glow: 0.3 * p.glow });
  }
}

function seaRows(st, view) {
  const rows = [];
  const frac = st.seaPhase % 1;
  for (let k = 0; k < 24; k++) {
    const Z = -(150 * Math.pow(1.27, k - frac));
    const d = view.eyeZ - Z;
    if (d < 60 || -Z > 26000) continue;
    const lam = 150 + 0.09 * d;
    const amp = (8 + 0.004 * d) * clamp(1.15 - d / 22000, 0, 1);
    const half = (d * W0) / 2 / FOCAL + lam;
    const pts = [];
    const n = Math.ceil(half / (lam / 2));
    for (let i = -n; i <= n; i++) {
      const X = (i * lam) / 2;
      const Y = KUN.seaY + (i % 2 === 0 ? amp : 0);
      const s = view.at(X, Y, Z);
      if (s) pts.push(s);
    }
    if (pts.length > 1) rows.push({ Z, d, pts, k });
  }
  return rows.sort((a, b) => a.Z - b.Z);
}

function drawSeaBand(g, far, near, pal, d, lift = false) {
  const depth = clamp(d / 9000, 0, 1);
  const base = mixRgb(shade(pal.jewel, lift ? 0.05 : 0.4), LACQUER, 0.25 + 0.5 * depth);
  const poly = [...near.pts, ...[...far.pts].reverse()];
  const ys = poly.map((q) => q[1]);
  const gr = g.createLinearGradient(0, Math.min(...ys), 0, Math.max(...ys));
  gr.addColorStop(0, css(tint(base, 0.08)));
  gr.addColorStop(1, css(shade(base, 0.45)));
  trace(g, poly, true);
  g.fillStyle = gr;
  g.fill();
}

function drawKun(g, st, view, pal, p) {
  const s = view.scale(KUN.z);
  const c = view.at(0, st.kun.y, KUN.z);
  const wl = view.at(0, KUN.seaY, KUN.z);
  if (!c || !wl || c[1] - 520 * s > wl[1]) return;
  const lw = 1 / s;
  g.save();
  g.beginPath();
  g.rect(0, 0, W0, wl[1]);
  g.clip();
  g.translate(c[0], c[1]);
  g.scale(s, s);
  const box = [-260, -520, 260, 520];

  // tail and fins are fans; drawn first so the body sits over their roots
  brassFan(g, 0, 236, { rOut: 236, dir: Math.PI / 2, half: 1.05 * st.kun.tail, ribs: p.fanRibs, fill: pal.accent, lw: lw * 1.3, box });
  for (const side of [-1, 1]) {
    brassFan(g, side * 126, -104, {
      rOut: 150, dir: Math.PI / 2 - side * 0.95, half: 0.6 * st.kun.fin, ribs: 5, fill: pal.jewel, lw: lw * 1.2, box,
    });
  }
  const body = kunOutline();
  lacquer(g, body, { base: pal.accent, rim: 7, rimRgb: BRASS.light });
  g.save();
  trace(g, body, true);
  g.clip();
  g.fillStyle = 'rgba(0,0,0,0.24)';
  g.fillRect(0, -520, 260, 1040);
  for (let row = 0; row < 16; row++) {
    const y = -190 + row * 27;
    const off = row % 2 ? 31 : 0;
    for (let x = -186 + off; x < 200; x += 62) {
      g.beginPath();
      g.arc(x, y, 31, 0, Math.PI);
      g.strokeStyle = css(BRASS.light, 0.5);
      g.lineWidth = 1.5 * lw;
      g.stroke();
      g.beginPath();
      g.arc(x, y, 18, 0.2 * Math.PI, 0.8 * Math.PI);
      g.lineWidth = 0.9 * lw;
      g.stroke();
    }
  }
  g.restore();
  engrave(g, [[0, -405], [0, 232]], { w: 1.2 * lw, alpha: 0.7, box });
  for (const yy of [-268, -238]) engrave(g, [[-140, yy], [0, yy + 58], [140, yy]], { w: 1.8 * lw, box });
  for (const side of [-1, 1]) {
    const ex = side * 72, ey = -336;
    const eye = [];
    for (let i = 0; i <= 20; i++) {
      const a = (i / 20) * TAU;
      const outward = Math.max(0, Math.cos(a) * side);
      eye.push([ex + Math.cos(a) * 30, ey + Math.sin(a) * 12 * (1 - 0.35 * outward) - Math.cos(a) * side * 6]);
    }
    trace(g, eye, true);
    g.fillStyle = css(IVORY);
    g.fill();
    g.beginPath();
    g.arc(ex - side * 4, ey, 8, 0, TAU);
    g.fillStyle = css(shade(LACQUER, 0.5));
    g.fill();
    engrave(g, eye, { w: 1.6 * lw, closed: true, box });
  }
  engrave(g, arcPoints(0, -470, 34, 0.2 * Math.PI, 0.8 * Math.PI, 10), { w: 1.6 * lw, box });
  engrave(g, body, { w: 2.6 * lw, closed: true, glow: 0.55 * p.glow, box });
  g.restore();
}

let kunCache = null;
/** Streamlined body, nose up, smoothed through mirrored control points. */
function kunOutline() {
  if (kunCache) return kunCache;
  const right = [[0, -482], [60, -462], [114, -404], [150, -318], [163, -212], [158, -98], [139, 22], [106, 132], [68, 206], [36, 246]];
  const ctrl = [...right, [0, 252], ...right.slice(1).reverse().map(([x, y]) => [-x, y])];
  const pts = [];
  const n = ctrl.length;
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n], p1 = ctrl[i], p2 = ctrl[(i + 1) % n], p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < 6; k++) {
      const t = k / 6, t2 = t * t, t3 = t2 * t;
      pts.push([0, 1].map((a) => 0.5 * ((2 * p1[a]) + (-p0[a] + p2[a]) * t + (2 * p0[a] - 5 * p1[a] + 4 * p2[a] - p3[a]) * t2
        + (-p0[a] + 3 * p1[a] - 3 * p2[a] + p3[a]) * t3)));
    }
  }
  kunCache = pts;
  return pts;
}

function drawSplash(g, st, view) {
  if (st.splash <= 0 || st.splash >= 1) return;
  const wl = view.at(0, KUN.seaY, KUN.z);
  const s = view.scale(KUN.z);
  const head = Math.min(1, st.splash * 1.8);
  const tail = Math.max(0, st.splash * 1.8 - 0.8);
  for (let i = 0; i < 5; i++) {
    const ang = (0.16 + i * 0.13) * Math.PI;
    const len = (240 + i * 60) * s;
    for (const side of [-1, 1]) {
      const x0 = W0 / 2 + side * (60 + i * 26) * s;
      const ux = side * Math.sin(ang), uy = -Math.cos(ang);
      const a = [x0 + ux * len * tail, wl[1] + uy * len * tail];
      const b = [x0 + ux * len * head, wl[1] + uy * len * head];
      engrave(g, [a, b], { w: 1.6, alpha: 1 - tail });
      if (i % 2 === 0) glint(g, b[0], b[1], 5, 1 - tail);
    }
  }
}

function drawWorld(g, st, view, pal, p) {
  drawSky(g, st);
  drawStars(g, st);
  rayBurst(g, W0 / 2, HORIZON_Y, {
    n: p.rayCount, r0: 160, r1: 170 + 860 * st.horizonRays, wedge: 0.07, w: 2.6, alpha: 0.85, sheen: 0.5, glow: 0.3 * p.glow,
  });
  drawFanCrown(g, st, pal, p);
  drawSun(g, st, p);
  const rows = seaRows(st, view);
  let kunDone = false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i > 0) drawSeaBand(g, rows[i - 1], row, pal, row.d, row.k % 2 === 0);
    // the band that straddles the 鲲's depth is water behind it; the clip at the waterline hides the rest
    if (!kunDone && row.Z > KUN.z) {
      drawKun(g, st, view, pal, p);
      drawSplash(g, st, view);
      kunDone = true;
    }
    const w = clamp(0.6 + 900 / row.d, 0.7, 3);
    engrave(g, row.pts, { w, alpha: clamp(0.5 + 1200 / row.d, 0.5, 1), twin: row.k % 2 === 0 && w > 1.3 ? w * 1.5 : 0, sheen: 0.55 });
    const c = view.at(0, KUN.seaY, row.Z);
    const half = clamp(5200 / row.d, 4, 90) * (0.6 + 0.4 * st.dawn);
    if (c) engrave(g, [[c[0] - half, c[1] + 3], [c[0] + half, c[1] + 3]], { w: clamp(500 / row.d, 0.6, 2.2), alpha: 0.8 });
  }
  if (!kunDone) {
    drawKun(g, st, view, pal, p);
    drawSplash(g, st, view);
  }
  const near = rows[rows.length - 1];
  if (near) {
    const bottom = { pts: near.pts.map(([x]) => [x, H0 + 40]) };
    drawSeaBand(g, near, bottom, pal, 0);
  }
}

function drawDoors(g, st, view, pal, sheen) {
  const ang = st.doorAngle;
  for (const side of [-1, 1]) {
    const P = (u, v) => doorLeafPoint(view, side, ang, u, v);
    const top = st.doorPanels;
    if (top <= 0.001) continue;
    const quad = [P(0, 0), P(1, 0), P(1, top), P(0, top)];
    if (quad.some((q) => !q)) continue;
    const xs = quad.map((q) => q[0]), ys = quad.map((q) => q[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    const facing = Math.cos(ang);
    lacquer(g, quad, { base: mixRgb(shade(pal.jewel, 0.1), LACQUER, 0.55 * (1 - facing)), light: side < 0 ? -2.4 : -0.9, rim: 2.5 * facing });
    g.save();
    trace(g, quad, true);
    g.clip();
    const fanR = 150 / 380;
    const ribs = 11;
    const hub = [1, 0.36];
    for (let i = 0; i <= ribs; i++) {
      const a = (Math.PI / 2) * (i / ribs);
      const pts = [];
      for (const r of [0.14, 1]) {
        pts.push(P(hub[0] - (Math.cos(a) * r * 150) / GATE.holeHalfW, hub[1] + Math.sin(a) * r * fanR));
      }
      if (pts.every(Boolean)) engrave(g, pts, { w: 1.3, sheen, box });
    }
    for (const r of [1, 0.55, 0.16]) {
      const arc = [];
      for (let i = 0; i <= 18; i++) {
        const a = (Math.PI / 2) * (i / 18);
        arc.push(P(hub[0] - (Math.cos(a) * r * 150) / GATE.holeHalfW, hub[1] + Math.sin(a) * r * fanR));
      }
      if (arc.every(Boolean)) engrave(g, arc, { w: r === 1 ? 2.2 : 1.3, twin: r === 1 ? 3 : 0, sheen, box });
    }
    for (const u of [0.25, 0.5, 0.75]) {
      const a = P(u, 0.06), b = P(u, 0.3);
      if (a && b) engrave(g, [a, b], { w: 1.4, sheen, box });
    }
    for (const v of [0.86, 0.91]) {
      const zig = [];
      for (let i = 0; i <= 6; i++) zig.push(P(0.08 + (i / 6) * 0.84, v + (i % 2 ? 0.035 : 0)));
      if (zig.every(Boolean)) engrave(g, zig, { w: 1.3, sheen, box });
    }
    g.restore();
    engrave(g, quad, { w: 2.4, closed: true, sheen, box });
    const inset = [P(0.07, 0.03), P(0.93, 0.03), P(0.93, top - 0.03), P(0.07, top - 0.03)];
    if (top > 0.1 && inset.every(Boolean)) engrave(g, inset, { w: 1.3, closed: true, twin: 3, sheen, box });
  }
}

function drawFacade(g, st, view, pal, p) {
  const s = view.scale(0);
  const at = (X, Y) => view.at(X, Y, 0);
  const hole = [at(-GATE.holeHalfW, GATE.holeBottom), at(GATE.holeHalfW, GATE.holeBottom), at(GATE.holeHalfW, GATE.holeTop), at(-GATE.holeHalfW, GATE.holeTop)];
  const hub = at(0, GATE.hubY);
  const lw = clamp(s, 1, 3);

  drawDoors(g, st, view, pal, st.doorSheen);

  // the wall (and its rays) runs through the opening until the door lacquer has wiped up over it
  const filled = st.doorAngle > 0.002 ? 1 : st.doorPanels;
  const fillTop = lerp(GATE.holeBottom, GATE.holeTop, filled);
  const opening = [hole[0], hole[1], at(GATE.holeHalfW, fillTop), at(-GATE.holeHalfW, fillTop)];
  g.save();
  g.beginPath();
  g.rect(-20, -20, W0 + 40, H0 + 40);
  trace(g, opening, true, false);
  g.clip('evenodd');
  const wall = g.createRadialGradient(hub[0], hub[1], 0, hub[0], hub[1], 820 * s);
  wall.addColorStop(0, css(mixRgb(LACQUER, UMBER, 0.75)));
  wall.addColorStop(1, css(LACQUER));
  g.fillStyle = wall;
  g.fillRect(-20, -20, W0 + 40, H0 + 40);
  rayBurst(g, hub[0], hub[1], {
    n: p.rayCount, r0: 168 * s, r1: (172 + 1500 * st.wallRays) * s, wedge: 0.075, w: 2.2 * lw, alpha: 0.7, sheen: 0.4, glow: 0.2 * p.glow,
  });
  // transom lacquer behind the grille so rays stop at the arch
  const inner = archHalf(0).map(([x, y]) => at(x, y));
  const innerLoop = [...inner, ...[...inner].reverse().map(([x, y]) => [2 * hub[0] - x, y])];
  trace(g, innerLoop, true);
  g.fillStyle = css(mixRgb(LACQUER, UMBER, 0.35), clamp(st.arch * 1.5, 0, 1));
  g.fill();
  const jamb = [at(-GATE.holeHalfW, GATE.holeBottom), at(-GATE.holeHalfW, GATE.holeTop), at(0, GATE.holeTop)];
  for (const side of [-1, 1]) {
    const pts = side < 0 ? jamb : jamb.map(([x, y]) => [2 * hub[0] - x, y]);
    engrave(g, pts, { w: 2.6 * lw, part: st.arch, sheen: st.doorSheen });
  }
  for (let k = 0; k < 3; k++) {
    const half = archHalf(k).map(([x, y]) => at(x, y));
    const part = clamp(st.arch * 1.25 - k * 0.12, 0, 1);
    for (const side of [-1, 1]) {
      const pts = side < 0 ? half : half.map(([x, y]) => [2 * hub[0] - x, y]);
      engrave(g, pts, { w: (k === 1 ? 1.5 : 2.4) * lw, part, twin: k === 1 ? 3 * lw : 0, glow: k === 0 ? 0.35 * p.glow : 0, sheen: st.doorSheen });
    }
  }
  // fan grille in the transom doubles as a gauge: 0 · 3 · 6 · 9
  const gr = GATE.grilleR * s;
  const grillePart = st.grille;
  if (grillePart > 0) {
    const ribs = p.fanRibs * 2 + 1;
    for (let i = 0; i <= ribs; i++) {
      const a = Math.PI + (i / ribs) * Math.PI;
      engrave(g, [[hub[0] + Math.cos(a) * gr * 0.2, hub[1] + Math.sin(a) * gr * 0.2], [hub[0] + Math.cos(a) * gr, hub[1] + Math.sin(a) * gr]],
        { w: 1.1 * lw, part: grillePart, alpha: 0.85 });
    }
    engrave(g, arcPoints(hub[0], hub[1], gr, Math.PI, TAU, 40), { w: 2.2 * lw, twin: 3 * lw, part: grillePart });
    engrave(g, arcPoints(hub[0], hub[1], gr * 0.2, Math.PI, TAU, 16), { w: 1.6 * lw, part: grillePart });
    g.save();
    g.globalAlpha *= grillePart;
    g.font = fontOf(400, 17 * s, SCREEN_TEXT.gauge.family);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    SCREEN_TEXT.gauge.labels.forEach((label, i) => {
      const a = Math.PI + (i / 3) * Math.PI;
      const r = gr * 0.72;
      g.fillStyle = css(IVORY, 0.9);
      g.fillText(label, hub[0] + Math.cos(a) * r, hub[1] + Math.sin(a) * r - (i === 0 || i === 3 ? 12 * s : 0));
    });
    g.restore();
    const na = Math.PI + (clamp(st.gaugeValue, 0, 9.6) / 9) * Math.PI;
    engrave(g, [[hub[0], hub[1]], [hub[0] + Math.cos(na) * gr * 0.9, hub[1] + Math.sin(na) * gr * 0.9]],
      { w: 3 * lw, part: grillePart, glow: 0.6 * p.glow, color: BRASS.hot });
  }
  g.restore();

  // the axis: first hairline of the film, later the door seam
  const up = st.axis * 300;
  const down = st.axis * 400 * (st.doorAngle > 0.001 ? 0 : 1);
  if (st.axis > 0) engrave(g, [at(0, GATE.hubY + up), at(0, GATE.hubY - down)], { w: 1.4 * lw, glow: 0.3 * p.glow });
  halo(g, hub[0], hub[1], (30 + 60 * st.spark) * s, [255, 205, 120], 0.55 * st.spark * (0.4 + p.glow));
  glint(g, hub[0], hub[1], (34 * st.spark + 6) * s, 0.4 + 0.6 * st.spark);
  g.beginPath();
  g.arc(hub[0], hub[1], 7 * s, 0, TAU);
  g.fillStyle = brassGradient(g, hub[0] - 8 * s, hub[1] - 8 * s, hub[0] + 8 * s, hub[1] + 8 * s, 0.4);
  g.fill();
}

function plaqueOutline(cx, cy, hw, hh) {
  const k = clamp(hh / 64, 0, 1);
  const s1 = 18, s2 = 14 * k;
  const right = [[0, -hh], [hw - 2 * s1, -hh], [hw - 2 * s1, -hh + s2], [hw - s1, -hh + s2], [hw - s1, -hh + 2 * s2], [hw, -hh + 2 * s2],
    [hw, hh - 2 * s2], [hw - s1, hh - 2 * s2], [hw - s1, hh - s2], [hw - 2 * s1, hh - s2], [hw - 2 * s1, hh], [0, hh]];
  const left = [...right].reverse().slice(1, -1).map(([x, y]) => [-x, y]);
  return [...right, ...left].map(([x, y]) => [cx + x, cy + y]);
}

function drawBulb(g, x, y, level, glowAmt) {
  g.beginPath();
  g.arc(x, y, 9, 0, TAU);
  g.fillStyle = css(shade(LACQUER, 0.3));
  g.fill();
  engrave(g, arcPoints(x, y, 9, 0, TAU, 20), { w: 1.4 });
  if (level <= 0.1) {
    g.beginPath();
    g.arc(x - 2.5, y - 2.5, 2.2, 0, TAU);
    g.fillStyle = css(BRASS.shadow, 0.9);
    g.fill();
    return;
  }
  const L = clamp(level, 0, 2);
  g.save();
  g.globalCompositeOperation = 'lighter';
  halo(g, x, y, 14 + 26 * L, [255, 196, 96], 0.32 * L * (0.4 + glowAmt));
  g.restore();
  const core = g.createRadialGradient(x - 1.5, y - 1.5, 0, x, y, 7.5);
  core.addColorStop(0, css(mixRgb(BRASS.hot, [255, 255, 255], clamp(L - 1, 0, 0.6))));
  core.addColorStop(0.6, css(BRASS.light));
  core.addColorStop(1, css(BRASS.base));
  g.beginPath();
  g.arc(x, y, 7.5, 0, TAU);
  g.fillStyle = core;
  g.fill();
}

function drawPlaque(g, st, pal, p) {
  const cx = W0 / 2, cy = 590;
  const pq = st.plaque;
  const lineP = clamp((pq - 0.18) / 0.32, 0, 1);
  const openP = clamp((pq - 0.5) / 0.5, 0, 1);
  const eo = (x) => 1 - (1 - x) ** 3;
  const hw = 320 * eo(lineP);
  const hh = 64 * eo(openP);
  halo(g, cx, cy, 60 + 220 * lineP, [255, 200, 110], 0.35 * (1 - openP * 0.6) * clamp(pq / 0.18, 0, 1));
  if (hw < 2) {
    glint(g, cx, cy, 16 * clamp(pq / 0.18, 0, 1), 1);
    return;
  }
  // wings: three stepped speed rails and a small fan at each tip
  if (st.wings > 0) {
    for (const side of [-1, 1]) {
      [[-18, 1], [0, 0.78], [18, 0.56]].forEach(([dy, len]) => {
        const x0 = cx + side * (hw + 12);
        const x1 = x0 + side * 170 * len * st.wings;
        engrave(g, [[x0, cy + dy], [x1, cy + dy]], { w: dy === 0 ? 2.2 : 1.4, sheen: st.titleSheen });
      });
      brassFan(g, cx + side * (hw + 12 + 170 * st.wings + 6), cy, {
        rOut: 30 * Math.min(1, st.wings), dir: side > 0 ? 0 : Math.PI, half: 1.25 * Math.min(1, st.wings), ribs: 5, fill: pal.jewel, lw: 0.8,
      });
    }
  }
  const box = [cx - 320, cy - 64, cx + 320, cy + 64];
  if (hh < 3) {
    engrave(g, [[cx - hw, cy], [cx + hw, cy]], { w: 2.2, glow: 0.5 * p.glow, sheen: st.titleSheen, box });
    return;
  }
  const outline = plaqueOutline(cx, cy, hw, hh);
  {
    trace(g, outline, true);
    g.fillStyle = css(shade(LACQUER, 0.2), 0.93);
    g.fill();
  }
  engrave(g, outline, { w: 2.4, closed: true, twin: hh > 8 ? 4 : 0, glow: 0.4 * p.glow, sheen: st.titleSheen, box });
  if (hh > 20) engrave(g, plaqueOutline(cx, cy, hw - 14, hh - 12), { w: 1.1, closed: true, sheen: st.titleSheen, box, alpha: 0.8 });

  if (hh > 4) {
    g.save();
    trace(g, plaqueOutline(cx, cy, hw - 2, hh - 2), true);
    g.clip();
    const ty = cy - 14 + (1 - st.titleRise) * 90;
    g.font = fontOf(400, 96, SCREEN_TEXT.title.family);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.strokeStyle = css(CUT);
    g.lineWidth = 6;
    g.strokeText(SCREEN_TEXT.title.text, cx, ty);
    g.fillStyle = brassGradient(g, cx - 130, ty - 50, cx + 130, ty + 50, st.titleSheen);
    g.fillText(SCREEN_TEXT.title.text, cx, ty);
    const sy = cy + 41 + (1 - st.subtitle) * 40;
    g.font = fontOf(500, 21, SCREEN_TEXT.subtitle.family);
    g.fillStyle = css(mixRgb(IVORY, BRASS.light, 0.4), st.subtitle);
    const chars = [...SCREEN_TEXT.subtitle.text];
    chars.forEach((ch, i) => g.fillText(ch, cx + (i - (chars.length - 1) / 2) * 54, sy));
    g.restore();
    if (st.subtitle > 0) {
      for (const side of [-1, 1]) {
        engrave(g, [[cx + side * 58, cy + 42], [cx + side * (58 + 130 * st.subtitle), cy + 42]], { w: 1.2, sheen: st.titleSheen });
      }
    }
  }
  for (const b of st.bulbs) {
    if (Math.abs(b.dx) > hw - 20) continue;
    drawBulb(g, cx + b.dx, cy + hh, b.level, p.glow);
  }
  const spark = clamp((st.t - 8.4) / 0.25, 0, 1) * (1 - clamp((st.t - 8.9) / 0.5, 0, 1) * 0.6);
  for (const side of [-1, 1]) glint(g, cx + side * (hw - 18), cy - hh, 16 * spark, spark);
}

function drawVignette(g) {
  const gr = g.createRadialGradient(W0 / 2, 380, 280, W0 / 2, 380, 820);
  gr.addColorStop(0, 'rgba(0,0,0,0)');
  gr.addColorStop(1, 'rgba(0,0,0,0.5)');
  g.fillStyle = gr;
  g.fillRect(0, 0, W0, H0);
}

// ---------- pixel pass ----------

function hueSat(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  const sat = mx > 0 ? (mx - mn) / mx : 0;
  if (mx === mn) return [0, 0];
  let h;
  if (mx === r) h = ((g - b) / (mx - mn)) % 6;
  else if (mx === g) h = (b - r) / (mx - mn) + 2;
  else h = (r - g) / (mx - mn) + 4;
  return [(h * 60 + 360) % 360, sat];
}

/**
 * Turn any frame into the card's palette: luminance onto the brass ramp over warm lacquer, the accent
 * hue kept as the one colour, cold saturated areas onto the jewel ramp, plus a diagonal sheen band.
 */
export function goldTone(rgba, w, h, st) {
  const p = st.params;
  const accent = parseHexColor(p.accentColor);
  const jewel = parseHexColor(p.jewelColor);
  const [accentHue] = hueSat(...accent);
  const ramp = [LACQUER, BRASS.shadow, BRASS.base, BRASS.light, BRASS.hot];
  const out = new Uint8ClampedArray(rgba.length);
  const band = st.postSheen;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const L = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const [hue, sat] = hueSat(r, g, b);
      let c;
      const dh = Math.min(Math.abs(hue - accentHue), 360 - Math.abs(hue - accentHue));
      if (sat > 0.45 && dh < 28) {
        c = L < 0.5 ? mixRgb(shade(accent, 0.55), accent, L * 2) : mixRgb(accent, tint(accent, 0.4), (L - 0.5) * 2);
      } else if (sat > 0.35 && hue > 150 && hue < 260) {
        c = mixRgb(shade(jewel, 0.6), tint(jewel, 0.35), L);
      } else {
        const q = clamp(L, 0, 1) * (ramp.length - 1);
        const k = Math.min(ramp.length - 2, Math.floor(q));
        c = mixRgb(ramp[k], ramp[k + 1], q - k);
        const d = Math.abs((x + y * 0.6) / (w + h * 0.6) - band);
        if (d < 0.07) c = mixRgb(c, BRASS.hot, (1 - d / 0.07) * 0.45 * p.glow * clamp(L * 2, 0, 1));
      }
      out[i] = c[0];
      out[i + 1] = c[1];
      out[i + 2] = c[2];
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const pal = { accent: parseHexColor(p.accentColor), jewel: parseHexColor(p.jewelColor) };
    const g = ctx2d;
    g.save();
    g.scale(W / W0, H / H0);
    const view = makeView(st.eyeZ);
    const facadeOn = view.scale(0) < 4.4;
    if (st.doorAngle > 0.002 || !facadeOn) drawWorld(g, st, view, pal, p);
    if (facadeOn) drawFacade(g, st, view, pal, p);
    if (st.plaque > 0) drawPlaque(g, st, pal, p);
    drawVignette(g);
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    return goldTone(rgba, w, h, lastState);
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
