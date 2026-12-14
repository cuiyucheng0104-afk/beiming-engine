// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 scifi-toon 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/scifi-toon/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/chunky-outline-sitcom comp side.
// renderCanvas paints 《送书》 in Canvas2D on a 1280x720 design space. Every shape is projected to the screen first,
// re-spaced evenly along its screen-space length and pushed along its normal by a periodic value-noise ribbon whose
// lattice is re-drawn per boil drawing; the ink is then stroked at one fixed screen width, so a close-up is redrawn
// at the same weight instead of scaled up. Fills are flat; each form gets one hard-edged shadow crescent made by
// re-filling the shape shifted toward the light. Only the sea-eye vortex is allowed the glow colour.
// process() is a cel finish for any RGBA footage: flat value steps that keep hue, plus band-edge ink that boils.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, lerp, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, CAST_COLORS, DESIGN_H, DESIGN_W, EYE_WHITE, INK, KID_HEAD, LETTER_AT, PARAMS_SPEC, WORLDS, evaluate,
} from './evaluate.mjs';

export const FACES = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', digits: 'Barlow' });
/** Screen-space spacing of resampled outline points, in design px. */
export const STEP_PX = 5;
/** Wavelength of the boil wobble along an outline, in design px. */
export const WAVE_PX = 30;

const toHex = (rgb) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const tint = (a, b, t) => toHex(mixRgb(parseHexColor(a), parseHexColor(b), t));

/** The device's own colours, all derived from one parameter so nothing else can borrow them. */
export function vortexInks(base) {
  return {
    main: tint(base, '#000000', 0),
    light: tint(base, '#FFFFFF', 0.55),
    deep: tint(base, INK, 0.38),
    core: tint(base, '#FFFFFF', 0.85),
  };
}

// ---------------------------------------------------------------- geometry (local units)

function ring(cx, cy, rx, ry = rx, n = 36, a0 = 0) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + (i / n) * TAU;
    out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return out;
}

function sweep(cx, cy, rx, ry, a0, a1, n = 18) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const a = lerp(a0, a1, i / n);
    out.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return out;
}

function bez(a, c, b, n = 14) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]]);
  }
  return out;
}

/** Closed curve through control points (centripetal-free uniform cubic B-spline: stays inside the hull, never kinks). */
function bloby(ctrl, per = 7) {
  const n = ctrl.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = ctrl[(i - 1 + n) % n];
    const p1 = ctrl[i];
    const p2 = ctrl[(i + 1) % n];
    const p3 = ctrl[(i + 2) % n];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const t2 = t * t;
      const t3 = t2 * t;
      const b0 = (1 - t) ** 3 / 6;
      const b1 = (3 * t3 - 6 * t2 + 4) / 6;
      const b2 = (-3 * t3 + 3 * t2 + 3 * t + 1) / 6;
      const b3 = t3 / 6;
      out.push([b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0], b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1]]);
    }
  }
  return out;
}

function pill(x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  const out = [];
  const corners = [[x + w - rr, y + rr, -Math.PI / 2], [x + w - rr, y + h - rr, 0], [x + rr, y + h - rr, Math.PI / 2], [x + rr, y + rr, Math.PI]];
  for (const [cx, cy, a0] of corners) for (let i = 0; i <= 5; i++) out.push([cx + Math.cos(a0 + (i / 5) * Math.PI / 2) * rr, cy + Math.sin(a0 + (i / 5) * Math.PI / 2) * rr]);
  return out;
}

const quadBox = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ---------------------------------------------------------------- the pen (affine + screen-space boil)

function makePen(g, st, size) {
  const s = size[0] / DESIGN_W;
  const p = st.params;
  return {
    g, s, st,
    m: [s, 0, 0, s, 0, 0],
    saved: [],
    lw: p.inkPx * s,
    amp: p.wobblePx * s,
    phase: st.boil.phase,
    uid: 0,
    glow: vortexInks(p.vortexColor),
  };
}
const keep = (k) => k.saved.push(k.m.slice());
const drop = (k) => { k.m = k.saved.pop(); };
function shift(k, x, y) {
  const m = k.m;
  m[4] += m[0] * x + m[2] * y;
  m[5] += m[1] * x + m[3] * y;
}
function turn(k, a) {
  const [a0, b0, c0, d0] = k.m;
  const c = Math.cos(a);
  const s = Math.sin(a);
  k.m[0] = a0 * c + c0 * s;
  k.m[1] = b0 * c + d0 * s;
  k.m[2] = c0 * c - a0 * s;
  k.m[3] = d0 * c - b0 * s;
}
function grow(k, sx, sy = sx) {
  k.m[0] *= sx; k.m[1] *= sx; k.m[2] *= sy; k.m[3] *= sy;
}
const project = (k, x, y) => [k.m[0] * x + k.m[2] * y + k.m[4], k.m[1] * x + k.m[3] * y + k.m[5]];
const gain = (k) => Math.sqrt(Math.abs(k.m[0] * k.m[3] - k.m[1] * k.m[2]));
/** Run a painter in a fresh screen-space frame (design px), independent of the camera. */
function screenSpace(k, fn) {
  keep(k);
  k.m = [k.s, 0, 0, k.s, 0, 0];
  fn();
  drop(k);
}

/**
 * Re-space a screen polyline to n evenly spaced points by arc length. Closed loops get exactly n points around the
 * loop (no duplicate seam point); open lines keep both ends.
 */
export function respace(pts, closed, stepPx) {
  const m = pts.length;
  if (m < 2) return pts.map((p) => p.slice());
  const segs = closed ? m : m - 1;
  const cum = [0];
  for (let i = 0; i < segs; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % m];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[segs];
  if (total < 1e-6) return pts.map((p) => p.slice());
  const n = Math.max(closed ? 6 : 2, Math.round(total / stepPx));
  const out = [];
  let seg = 0;
  const count = closed ? n : n + 1;
  for (let j = 0; j < count; j++) {
    const d = (j / n) * total;
    while (seg < segs - 1 && cum[seg + 1] < d) seg++;
    const a = pts[seg];
    const b = pts[(seg + 1) % m];
    const span = cum[seg + 1] - cum[seg] || 1;
    const u = clamp((d - cum[seg]) / span, 0, 1);
    out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
  }
  return out;
}

function lattice(i, cells, closed, key, phase) {
  const c = closed ? ((i % cells) + cells) % cells : i;
  return 2 * hash1d(c + 7919 * phase, key) - 1;
}

/**
 * Normal offset (in units of amp) at sample j of n: two octaves of smooth value noise along the outline. For closed
 * loops the lattice wraps (cells and 2*cells), so the wobble is exactly periodic and the seam never jumps.
 */
export function boilOffset(j, n, closed, key, phase, lengthPx, wavePx = WAVE_PX) {
  const cells = Math.max(2, Math.round(lengthPx / wavePx));
  const one = (oct, gainOct, salt) => {
    const cc = cells * oct;
    const x = (j / n) * cc;
    const i0 = Math.floor(x);
    const f = x - i0;
    const w = f * f * (3 - 2 * f);
    return lerp(lattice(i0, cc, closed, key + salt, phase), lattice(i0 + 1, cc, closed, key + salt, phase), w) * gainOct;
  };
  return one(1, 0.72, 0) + one(2, 0.33, 4051);
}

/** Boil a screen polyline: respace, then push each point along its normal. Pure function of its inputs. */
export function wobbleLine(screenPts, closed, ampPx, key, phase, stepPx = STEP_PX) {
  const pts = respace(screenPts, closed, stepPx);
  const n = pts.length;
  if (ampPx <= 0 || n < 3) return pts;
  const lengthPx = n * stepPx;
  const out = new Array(n);
  for (let j = 0; j < n; j++) {
    const prev = closed ? pts[(j - 1 + n) % n] : pts[Math.max(0, j - 1)];
    const next = closed ? pts[(j + 1) % n] : pts[Math.min(n - 1, j + 1)];
    let nx = prev[1] - next[1];
    let ny = next[0] - prev[0];
    const l = Math.hypot(nx, ny) || 1;
    nx /= l;
    ny /= l;
    // open strokes are pinned at their ends so joints stay attached
    const pin = closed ? 1 : Math.min(1, j / 3, (n - 1 - j) / 3);
    const d = boilOffset(j, closed ? n : n - 1, closed, key, phase, lengthPx) * ampPx * pin;
    out[j] = [pts[j][0] + nx * d, pts[j][1] + ny * d];
  }
  return out;
}

function trace(g, pts, closed) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  if (closed) g.closePath();
}

function inkStroke(k, pts, closed, weight = 1, color = INK) {
  const g = k.g;
  trace(g, pts, closed);
  g.lineWidth = k.lw * weight;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = color;
  g.stroke();
}

/**
 * Draw one closed form: flat fill, optional hard shadow crescent (the shape re-filled shifted toward the upper-left
 * light, leaving the far side dark), optional inner painter clipped to the form, then the boiled ink outline.
 */
function form(k, pts, o = {}) {
  const g = k.g;
  const key = 101 + (k.uid++) * 37;
  const scr = wobbleLine(pts.map(([x, y]) => project(k, x, y)), true, k.amp * (o.boil ?? 1), key, k.phase);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (o.alpha != null) g.globalAlpha = o.alpha;
  if (o.fill) {
    trace(g, scr, true);
    g.fillStyle = o.fill;
    g.fill();
  }
  if (o.dark || o.inner) {
    g.save();
    trace(g, scr, true);
    g.clip();
    if (o.dark) {
      const reach = (o.darkPx ?? 9) * gain(k);
      const lit = scr.map(([x, y]) => [x - reach * 0.78, y - reach * 0.62]);
      g.fillStyle = o.dark;
      g.fillRect(-4000, -4000, 9000, 9000);
      trace(g, lit, true);
      g.fillStyle = o.fill;
      g.fill();
    }
    if (o.inner) o.inner();
    g.restore();
  }
  if (o.ink !== false) inkStroke(k, scr, true, o.weight ?? 1, o.inkColor ?? INK);
  g.restore();
  return scr;
}

/** Open ink line in local units (detail lines, brows, folds). */
function line(k, pts, weight = 1, o = {}) {
  const g = k.g;
  const key = 101 + (k.uid++) * 37;
  const scr = wobbleLine(pts.map(([x, y]) => project(k, x, y)), false, k.amp * (o.boil ?? 1), key, k.phase);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  inkStroke(k, scr, false, weight, o.color ?? INK);
  g.restore();
}

/** Bendy limb: a boiled bent centreline stroked twice, ink wide then colour narrow, so the outline stays constant. */
function limb(k, a, b, bend, width, color) {
  const g = k.g;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const L = Math.hypot(dx, dy) || 1;
  const c = [(a[0] + b[0]) / 2 - (dy / L) * bend, (a[1] + b[1]) / 2 + (dx / L) * bend];
  const key = 101 + (k.uid++) * 37;
  const scr = wobbleLine(bez(a, c, b, 12).map(([x, y]) => project(k, x, y)), false, k.amp * 0.8, key, k.phase);
  const w = width * gain(k);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  trace(g, scr, false);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = INK;
  g.lineWidth = w + 2 * k.lw;
  g.stroke();
  g.strokeStyle = color;
  g.lineWidth = w;
  g.stroke();
  g.restore();
}

function flat(k, pts, color, alpha = 1) {
  const g = k.g;
  const scr = pts.map(([x, y]) => project(k, x, y));
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = alpha;
  trace(g, scr, true);
  g.fillStyle = color;
  g.fill();
  g.restore();
}

/** Flat colour bands (skies, sea): hard edges, no gradient. */
function bands(k, colors, x0, y0, x1, y1) {
  const n = colors.length;
  for (let i = 0; i < n; i++) flat(k, quadBox(x0, y0 + ((y1 - y0) * i) / n, x1 - x0, (y1 - y0) / n + 1), colors[i]);
}

function spot(k, x, y, r, color = INK) {
  const g = k.g;
  const [sx, sy] = project(k, x, y);
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = color;
  g.beginPath();
  g.arc(sx, sy, Math.max(1.6 * k.s, r * gain(k)), 0, TAU);
  g.fill();
  g.restore();
}

function worldText(k, str, x, y, { face, weight, px, color = INK, align = 'center' }) {
  const g = k.g;
  g.save();
  g.setTransform(k.m[0], k.m[1], k.m[2], k.m[3], k.m[4], k.m[5]);
  g.font = `${weight} ${px}px "${face}"`;
  g.textAlign = align;
  g.textBaseline = 'middle';
  g.fillStyle = color;
  g.fillText(str, x, y);
  g.restore();
}

// ---------------------------------------------------------------- faces

function eyeball(k, x, y, rx, ry, o = {}) {
  const { lid = 0, lower = 0, look = [0, 0], pupil = 3, skin = '#000000' } = o;
  if (lid >= 1) {
    line(k, sweep(x, y + ry * 0.1, rx * 0.85, ry * 0.4, Math.PI * 0.08, Math.PI * 0.92, 10), 0.9);
    return;
  }
  form(k, ring(x, y, rx, ry, 30), {
    fill: EYE_WHITE,
    weight: 0.9,
    inner: () => {
      spot(k, x + look[0] * rx * 0.5, y + look[1] * ry * 0.45, pupil);
      if (lid > 0) {
        const yl = y - ry + lid * 2 * ry;
        flat(k, [[x - rx * 1.4, y - ry * 1.5], [x + rx * 1.4, y - ry * 1.5], [x + rx * 1.4, yl - ry * 0.06], [x - rx * 1.4, yl + ry * 0.06]], skin);
        line(k, [[x - rx * 1.2, yl + ry * 0.06], [x + rx * 1.2, yl - ry * 0.06]], 0.85, { boil: 0.5 });
      }
      if (lower > 0) {
        const yb = y + ry - lower * 2 * ry;
        flat(k, [[x - rx * 1.4, yb], [x + rx * 1.4, yb], [x + rx * 1.4, y + ry * 1.5], [x - rx * 1.4, y + ry * 1.5]], skin);
      }
    },
  });
}

/** Elastic mouth: open 0..1.8, curve (+ smile, - frown), mouth interior with teeth and tongue. */
function mouthShape(k, x, y, w, { open = 0, curve = 0 } = {}) {
  const hw = w / 2;
  const lift = curve * w * 0.22;
  const left = [x - hw, y - lift];
  const right = [x + hw, y - lift * 0.8];
  if (open < 0.1) {
    line(k, bez(left, [x, y + lift * 1.3], right, 10), 0.85);
    return;
  }
  const depth = open * w * 0.55;
  const top = bez(left, [x, y - depth * 0.2], right, 10);
  const bottom = bez(right, [x + hw * 0.1, y + depth], left, 12);
  form(k, [...top, ...bottom], {
    fill: CAST_COLORS.kun.mouth,
    weight: 0.85,
    inner: () => {
      if (open > 0.3) flat(k, quadBox(x - hw * 1.2, y - depth, hw * 2.4, depth * 0.55 + 4), EYE_WHITE);
      flat(k, ring(x + hw * 0.12, y + depth * 0.95, hw * 0.55, depth * 0.42, 16), '#E8637A');
    },
  });
}

// ---------------------------------------------------------------- cast (local units: feet at 0, facing +x, up is -y)

function placeFigure(k, pose, fn) {
  keep(k);
  shift(k, pose.x + (pose.jitter?.[0] ?? 0), pose.y + (pose.jitter?.[1] ?? 0));
  grow(k, pose.dir * (pose.s ?? 1), pose.s ?? 1);
  const q = pose.squash ?? 0;
  const st = pose.stretch ?? 0;
  grow(k, (1 + q * 0.7) * (1 - st * 0.35), (1 - q) * (1 + st));
  fn();
  drop(k);
}

function skipper(k, pose) {
  const C = CAST_COLORS.skipper;
  placeFigure(k, pose, () => {
    // back arm and boots
    limb(k, [-30, -200], [-40, -128], -10, 22, C.coat);
    form(k, ring(-40, -122, 13, 13, 14), { fill: C.skin });
    form(k, pill(-42, -28, 36, 28, 10), { fill: C.boot });
    form(k, pill(4, -28, 40, 28, 10), { fill: C.boot });
    // long oilskin coat with a hard shadow crescent
    form(k, bloby([[-64, -30], [-60, -120], [-48, -206], [-16, -230], [32, -228], [58, -200], [64, -116], [74, -30], [4, -22]]), {
      fill: C.coat, dark: C.coatDeep, darkPx: 14,
      inner: () => {
        line(k, [[22, -222], [26, -120], [16, -30]], 0.7);
        for (const yy of [-180, -140, -100]) spot(k, 34, yy, 4.2);
      },
    });
    line(k, [[-18, -226], [8, -196], [40, -224]], 0.8);
    // head: long egg, ear, stubble, nose, eyes, brow, mouth
    keep(k);
    shift(k, 0, pose.nod ?? 0);
    form(k, ring(14, -284, 46, 58, 34), {
      fill: C.skin, dark: C.skinDeep, darkPx: 10,
      inner: () => {
        for (let i = 0; i < 9; i++) spot(k, 18 + (i % 3) * 11 + (i > 5 ? 6 : 0), -250 + Math.floor(i / 3) * 8, 1.6, C.skinDeep);
      },
    });
    form(k, ring(-26, -282, 10, 14, 14), { fill: C.skin, weight: 0.85 });
    eyeball(k, 26, -300, 17, 19, { lid: pose.lid, look: pose.look, pupil: 2.6, skin: C.skin });
    eyeball(k, 54, -302, 15, 18, { lid: pose.lid, look: pose.look, pupil: 2.6, skin: C.skin });
    line(k, sweep(26, -282, 13, 6, Math.PI * 0.15, Math.PI * 0.85, 8), 0.6);
    line(k, sweep(54, -284, 11, 5, Math.PI * 0.15, Math.PI * 0.85, 8), 0.6);
    form(k, [[6, -326], [70, -330], [70, -318], [8, -314]], { fill: C.brow, weight: 0.8 });
    form(k, ring(66, -278, 15, 13, 16), { fill: C.skin, dark: C.skinDeep, darkPx: 5, weight: 0.9 });
    mouthShape(k, 42, -252, 30, { open: pose.mouth, curve: pose.mouthCurve });
    // sou'wester: crown and a long back brim
    form(k, bloby([[-34, -318], [-60, -312], [-74, -296], [-44, -306], [-10, -318], [30, -322], [68, -326], [78, -334], [60, -350], [20, -372], [-20, -362]]), {
      fill: C.coat, dark: C.coatDeep, darkPx: 8,
    });
    line(k, [[-30, -330], [20, -338], [64, -336]], 0.7);
    drop(k);
    // front arm with the fish-shaped clicker
    const [hx, hy] = pose.hand;
    limb(k, [34, -200], [hx, hy], 12, 22, C.coat);
    keep(k);
    shift(k, hx + 14, hy - 6);
    turn(k, -0.35);
    form(k, ring(0, 0, 22, 12, 20), { fill: C.remote, dark: tint(C.remote, INK, 0.3), darkPx: 4 });
    form(k, [[-20, 0], [-34, -10], [-34, 10]], { fill: C.remote, weight: 0.9 });
    form(k, ring(8, pose.press ? -6 : -9, 6, 5, 12), { fill: C.button, weight: 0.85 });
    if (pose.press) for (let i = 0; i < 3; i++) line(k, [[8 + (i - 1) * 12, -22], [8 + (i - 1) * 18, -34]], 0.6);
    drop(k);
    form(k, ring(hx, hy, 13, 13, 14), { fill: C.skin });
  });
}

function letter(k, x, y, rot, label = null) {
  keep(k);
  shift(k, x, y);
  turn(k, rot);
  form(k, quadBox(-22, -15, 44, 30), {
    fill: WORLDS.home.paper,
    inner: () => line(k, [[-22, -15], [0, 2], [22, -15]], 0.6),
  });
  spot(k, 0, 4, 4.5, WORLDS.home.red);
  if (label) worldText(k, label, 0, 26, { face: 'NotoSansSC', weight: 900, px: 14 });
  drop(k);
}

function kid(k, pose) {
  const C = CAST_COLORS.kid;
  placeFigure(k, pose, () => {
    limb(k, [-30, -108], pose.back, -8, 16, C.sweater);
    form(k, ring(pose.back[0], pose.back[1], 10, 10, 12), { fill: C.skin });
    limb(k, [-14, -60], [-18, -14], 4, 16, C.pants);
    limb(k, [14, -60], [18, -14], -4, 16, C.pants);
    form(k, ring(-20, -8, 17, 9, 16), { fill: C.shoe });
    form(k, ring(24, -8, 17, 9, 16), { fill: C.shoe });
    form(k, ring(0, -94, 50, 44, 30), {
      fill: C.sweater, dark: C.sweaterDeep, darkPx: 12,
      inner: () => {
        flat(k, quadBox(-60, -104, 120, 9), C.stripe);
        flat(k, quadBox(-60, -84, 120, 9), C.stripe);
      },
    });
    // head, snorkel, mask with two big touching eyes, beanie
    const [hx, hy] = KID_HEAD;
    limb(k, [-34, hy + 4], [-48, hy - 62], 10, 10, C.snorkel);
    form(k, ring(hx, hy, 54, 52, 32), { fill: C.skin, dark: C.skinDeep, darkPx: 9 });
    line(k, [[-46, hy - 2], [-20, hy - 4]], 1.2, { color: C.mask });
    form(k, pill(hx - 30, hy - 27, 92, 50, 22), {
      fill: C.mask, weight: 1,
      inner: () => flat(k, pill(hx - 24, hy - 21, 80, 38, 17), C.lens),
    });
    eyeball(k, hx + 12, hy - 2, 18, 20, { lid: pose.lid, lower: pose.lower, look: pose.look, pupil: 2.4, skin: C.lens });
    eyeball(k, hx + 44, hy - 2, 17, 19, { lid: pose.lid, lower: pose.lower, look: pose.look, pupil: 2.4, skin: C.lens });
    mouthShape(k, hx + 26, hy + 40, 24, { open: pose.mouth, curve: pose.mouthCurve });
    form(k, [...sweep(hx - 2, hy - 30, 58, 44, Math.PI, TAU, 16), [hx + 56, hy - 26], [hx - 60, hy - 26]], { fill: C.hat, dark: C.hatDeep, darkPx: 8 });
    form(k, pill(hx - 62, hy - 38, 120, 16, 7), { fill: C.hat, dark: C.hatDeep, darkPx: 4, weight: 0.9 });
    form(k, ring(hx - 6, hy - 80, 12, 12, 14), { fill: C.stripe, weight: 0.9 });
    for (let i = 0; i < (pose.sweat ?? 0); i++) {
      const sx = hx - 58 + i * 108;
      const sy = hy - 14 + i * 9;
      form(k, [[sx, sy - 12], [sx + 6, sy], [sx, sy + 6], [sx - 6, sy]], { fill: C.sweat, weight: 0.7 });
    }
    // front arm, hand, and the letter
    limb(k, [28, -108], pose.front, 8, 16, C.sweater);
    if (pose.letter) letter(k, LETTER_AT[0] + 6, LETTER_AT[1] - 6, -0.12);
    form(k, ring(pose.front[0], pose.front[1], 10, 10, 12), { fill: C.skin });
  });
}

function kun(k, pose) {
  if (!pose || !pose.visible) return;
  const C = CAST_COLORS.kun;
  keep(k);
  shift(k, pose.x, pose.y);
  grow(k, pose.dir * pose.s, pose.s);
  turn(k, pose.lean);
  // tail and fins behind
  form(k, [[-110, -40], [-190, -110], [-176, -36], [-196, 20]], { fill: C.fin });
  const flap = pose.fin ? -16 : 10;
  form(k, [[-20, -150], [-70, -210 + flap], [-26, -184]], { fill: C.fin, weight: 0.9 });
  form(k, ring(0, -78, 124, 96, 40), {
    fill: C.body, dark: C.bodyDeep, darkPx: 18,
    inner: () => {
      flat(k, ring(30, -30, 90, 50, 24), C.belly);
      for (const [wx, wy, wr] of [[-60, -120, 7], [-84, -70, 5], [-30, -150, 5], [10, -112, 4]]) spot(k, wx, wy, wr, C.bodyDeep);
    },
  });
  form(k, [[30, -150], [-8, -226 + flap], [54, -176]], { fill: C.fin, weight: 0.9 });
  eyeball(k, 10, -138, 36, 38, { lid: pose.eyeClosed ? 1 : pose.lid, look: [0.6, 0.2], pupil: 3.4, skin: C.body });
  // the wide mouth, cheeks bulging while it chews
  if (pose.mouth > 0.05) {
    mouthShape(k, 84, -66, 74, { open: pose.mouth * 1.1, curve: 0.2 });
    spot(k, 70, -20, 4, C.body);
  } else {
    line(k, bez([40, -70], [84, pose.chew ? -48 : -54], [120, -76], 10), 1);
    form(k, ring(100, -50, 22 + pose.chew * 4, 16 + pose.chew * 3, 16), { fill: C.body, weight: 0.8 });
  }
  // drool: disgusting and adorable
  form(k, [[104, -42], [112, -42], [110, -18 - pose.chew * 6], [106, -10 - pose.chew * 6]], { fill: C.belly, weight: 0.7 });
  drop(k);
  if (pose.tongue) {
    const { reach, tip, from, carrying } = pose.tongue;
    const end = [lerp(from[0], tip[0], reach), lerp(from[1], tip[1], reach)];
    limb(k, from, end, -30 * reach, 20, C.tongue);
    form(k, ring(end[0], end[1], 14, 11, 14), { fill: C.tongue });
    if (carrying) letter(k, end[0], end[1] + 4, 0.4 + reach);
  }
}

// ---------------------------------------------------------------- the sea-eye vortex (the only thing that glows)

/** Spiral arms: each arm is a wedge that thins toward the core and winds by a twist that grows inward. */
function swirlArms(k, R, spin, arms = 6) {
  const ink = k.glow;
  for (let a = 0; a < arms; a++) {
    const lo = [];
    const hi = [];
    const base = (a / arms) * TAU + spin;
    for (let j = 0; j <= 16; j++) {
      const rho = R * (0.1 + 0.9 * (j / 16));
      const twist = 2.6 * (1 - rho / R) ** 1.4;
      const width = 0.56 * (rho / R) ** 0.55 + 0.06;
      lo.push([Math.cos(base + twist) * rho, Math.sin(base + twist) * rho]);
      hi.push([Math.cos(base + twist + width) * rho, Math.sin(base + twist + width) * rho]);
    }
    flat(k, [...lo, ...hi.reverse()], a % 2 ? ink.light : ink.deep);
  }
}

function vortex(k, v, f) {
  if (!v || v.open <= 0.001) return;
  const ink = k.glow;
  const R = v.r * v.open;
  keep(k);
  shift(k, v.x, v.y);
  grow(k, 0.76, 1.04);
  // halo: two flat translucent rings
  flat(k, ring(0, 0, R * 1.62, R * 1.5, 40), ink.main, 0.13);
  flat(k, ring(0, 0, R * 1.3, R * 1.24, 40), ink.main, 0.17);
  const rim = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const lump = 1 + 0.08 * (2 * hash1d(i, Math.floor(f / 3)) - 1) * 0.6 + 0.05 * Math.sin(a * 4 + f * 0.31);
    rim.push([Math.cos(a) * R * lump, Math.sin(a) * R * lump]);
  }
  form(k, bloby(rim, 5), {
    fill: ink.deep, weight: 1.2,
    inner: () => {
      flat(k, ring(0, 0, R * 0.9, R * 0.9, 36), ink.main);
      swirlArms(k, R * 0.92, v.spin);
      flat(k, ring(0, 0, R * 0.32, R * 0.32, 24), ink.core);
      flat(k, ring(0, 0, R * 0.14, R * 0.14, 16), '#FFFFFF');
    },
  });
  // orbiting sparks and rising bubbles
  for (let i = 0; i < 10; i++) {
    const a = hash1d(i, 61) * TAU + f * (0.05 + 0.05 * hash1d(i, 67));
    const d = R * (1.08 + 0.22 * ((f * 0.03 + hash1d(i, 71)) % 1));
    spot(k, Math.cos(a) * d, Math.sin(a) * d, 3 + 2.5 * hash1d(i, 73), i % 3 ? ink.light : '#FFFFFF');
  }
  if (v.open > 0.6) {
    for (let i = 0; i < 3; i++) {
      const u = (f / 40 + i / 3) % 1;
      const bx = (-0.45 + i * 0.45) * R + Math.sin(u * 9 + i) * 6;
      form(k, ring(bx, -R * (0.95 + u * 0.7), 6 + 4 * u, 6 + 4 * u, 12), { fill: ink.core, weight: 0.6, alpha: 1 - u * 0.5 });
    }
  }
  drop(k);
}

function swirlWipe(k, w) {
  if (!w) return;
  const g = k.g;
  const ink = k.glow;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.beginPath();
  g.arc(w.cx * k.s, w.cy * k.s, w.outer * k.s, 0, TAU);
  if (w.inner > 0) g.arc(w.cx * k.s, w.cy * k.s, w.inner * k.s, 0, TAU, true);
  g.clip('evenodd');
  screenSpace(k, () => {
    keep(k);
    shift(k, w.cx, w.cy);
    flat(k, ring(0, 0, w.outer + 10, w.outer + 10, 48), ink.main);
    swirlArms(k, w.outer, w.spin, 8);
    flat(k, ring(0, 0, Math.min(90, w.outer * 0.12), Math.min(90, w.outer * 0.12), 24), ink.core);
    drop(k);
  });
  g.restore();
  if (w.inner > 0) screenSpace(k, () => line(k, ring(w.cx, w.cy, w.inner, w.inner, 64).concat([[w.cx + w.inner, w.cy]]), 1.2));
  else screenSpace(k, () => line(k, ring(w.cx, w.cy, w.outer, w.outer, 64).concat([[w.cx + w.outer, w.cy]]), 1.2));
}

// ---------------------------------------------------------------- worlds

function homeSet(k, f) {
  const P = WORLDS.home;
  flat(k, quadBox(-500, -400, 2300, 1000), P.wall);
  for (let x = -350; x < 1700; x += 150) line(k, [[x, -300], [x, 580]], 0.55, { boil: 0.6 });
  flat(k, quadBox(-500, 580, 2300, 400), P.floor);
  flat(k, quadBox(-500, 690, 2300, 300), P.floorDeep);
  line(k, [[-500, 582], [1800, 582]], 1);
  // window onto the harbour: flat sky and sea bands
  form(k, quadBox(70, 90, 240, 200), {
    fill: P.winSky[0], weight: 1.1,
    inner: () => {
      bands(k, P.winSky, 70, 90, 310, 200);
      flat(k, ring(250, 200, 26, 26, 20), '#FFE3A0');
      bands(k, P.winSea, 70, 202, 310, 290);
    },
  });
  form(k, quadBox(60, 282, 260, 18), { fill: P.trim });
  line(k, [[190, 90], [190, 290]], 1);
  line(k, [[70, 190], [310, 190]], 1);
  // chart on the wall: 导航 with a dotted route and a kun doodle
  keep(k);
  shift(k, 405, 168);
  turn(k, -0.04);
  form(k, quadBox(-70, -62, 140, 120), {
    fill: P.paper, weight: 0.9,
    inner: () => {
      for (let i = 0; i < 6; i++) spot(k, -44 + i * 16, 30 - Math.sin(i * 0.9) * 14, 2.5, P.red);
      line(k, sweep(30, 4, 18, 11, 0, TAU, 14), 0.5);
    },
  });
  worldText(k, '导航', 0, -36, { face: 'NotoSansSC', weight: 900, px: 26 });
  drop(k);
  // ship clock, ticking on twos
  form(k, ring(1040, 112, 44, 44, 30), { fill: P.paper, weight: 1.1, dark: P.wallSeam, darkPx: 5 });
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    line(k, [[1040 + Math.cos(a) * 32, 112 + Math.sin(a) * 32], [1040 + Math.cos(a) * 38, 112 + Math.sin(a) * 38]], 0.5, { boil: 0.3 });
  }
  const tick = Math.floor(f / 2) * 0.09;
  line(k, [[1040, 112], [1040 + Math.sin(tick) * 30, 112 - Math.cos(tick) * 30]], 0.7);
  line(k, [[1040, 112], [1040 + 20, 112 - 8]], 0.9);
  // lifebuoy and a shelf of bottles
  form(k, ring(1180, 200, 56, 56, 32), {
    fill: EYE_WHITE, weight: 1,
    inner: () => {
      for (let q = 0; q < 4; q++) flat(k, [[1180, 200], ...sweep(1180, 200, 60, 60, (q / 4) * TAU, (q / 4) * TAU + TAU / 8, 4)], P.red);
      flat(k, ring(1180, 200, 28, 28, 20), P.wall);
    },
  });
  form(k, ring(1180, 200, 28, 28, 20), { fill: P.wall, weight: 0.9 });
  form(k, quadBox(1020, 350, 240, 14), { fill: P.trim });
  P.bottles.forEach((col, i) => {
    const bx = 1050 + i * 70;
    form(k, [[bx - 16, 350], [bx - 16, 300], [bx - 6, 290], [bx - 6, 270], [bx + 6, 270], [bx + 6, 290], [bx + 16, 300], [bx + 16, 350]], { fill: col, dark: tint(col, INK, 0.25), darkPx: 4, weight: 0.9 });
  });
}

function alienSet(k, f) {
  const P = WORLDS.alien;
  bands(k, P.sky, -500, -400, 1800, 560);
  for (let i = 0; i < 14; i++) {
    const sx = -200 + hash1d(i, 401) * 1700;
    const sy = -120 + hash1d(i, 409) * 520;
    const r = 5 + hash1d(i, 419) * 8;
    const tw = (Math.floor(f / 6) + i) % 4 === 0 ? 0.6 : 1;
    flat(k, [[sx, sy - r * tw * 1.6], [sx + r * 0.35, sy - r * 0.35], [sx + r * tw * 1.6, sy], [sx + r * 0.35, sy + r * 0.35], [sx, sy + r * tw * 1.6], [sx - r * 0.35, sy + r * 0.35], [sx - r * tw * 1.6, sy], [sx - r * 0.35, sy - r * 0.35]], P.star);
  }
  // a gold moon with a hard crater shadow
  form(k, ring(1030, 150, 80, 80, 36), {
    fill: P.star, dark: P.moonDark, darkPx: 16,
    inner: () => {
      flat(k, ring(1000, 130, 14, 11, 14), P.moonDark);
      flat(k, ring(1060, 180, 10, 8, 12), P.moonDark);
    },
  });
  bands(k, P.sea, -500, SEA_TOP, 1800, SEA_BOTTOM);
  for (let r = 0; r < 3; r++) {
    for (let x = -300 + (r % 2) * 90; x < 1700; x += 180) line(k, bez([x, 600 + r * 46], [x + 40, 588 + r * 46], [x + 80, 600 + r * 46], 6), 0.55);
  }
}

/** The floating rock the duo lands on; drawn after the water in front of the kun. */
function floatRock(k) {
  const P = WORLDS.alien;
  form(k, bloby([[40, 650], [180, 634], [380, 636], [600, 642], [650, 690], [600, 800], [300, 840], [80, 800], [20, 700]], 6), {
    fill: P.rock, dark: P.rockDeep, darkPx: 20,
    inner: () => {
      line(k, [[160, 700], [220, 740], [210, 790]], 0.6);
      line(k, [[460, 690], [500, 740]], 0.6);
    },
  });
}

const SEA_TOP = 560;
const SEA_BOTTOM = 1100;

/** The sea in front of the kun: the same bands, redrawn below its waterline, so it sits in the water. */
function waterFront(k, kunPose) {
  if (!kunPose) return;
  const P = WORLDS.alien;
  const wl = kunPose.waterline;
  const n = P.sea.length;
  for (let i = 0; i < n; i++) {
    const y0 = Math.max(wl, SEA_TOP + ((SEA_BOTTOM - SEA_TOP) * i) / n);
    const y1 = SEA_TOP + ((SEA_BOTTOM - SEA_TOP) * (i + 1)) / n + 1;
    if (y1 > y0) flat(k, quadBox(-500, y0, 2300, y1 - y0), P.sea[i]);
  }
  line(k, [[-500, wl], [1800, wl]], 0.9);
  for (let x = 700; x < 1300; x += 110) line(k, bez([x, wl + 26], [x + 30, wl + 16], [x + 60, wl + 26], 6), 0.5);
}

// ---------------------------------------------------------------- overlays (screen space)

const SPEAKER = { kid: CAST_COLORS.kid.sweater, skipper: CAST_COLORS.skipper.coat };

function subtitleBlock(k, subs) {
  if (!subs.length) return;
  const g = k.g;
  const px = 46;
  subs.forEach((s, i) => {
    const y = 664 - (subs.length - 1 - i) * 58;
    g.save();
    g.setTransform(k.s, 0, 0, k.s, 0, 0);
    g.font = `900 ${px}px "${FACES.sans}"`;
    const w = g.measureText(s.text).width;
    g.restore();
    const x0 = 640 - w / 2;
    screenSpace(k, () => {
      form(k, pill(x0 - 64, y - 14, 46, 28, 14), { fill: SPEAKER[s.who], weight: 0.9, alpha: s.dim ? 0.7 : 1 });
    });
    g.save();
    g.setTransform(k.s, 0, 0, k.s, 0, 0);
    g.globalAlpha = s.dim ? 0.7 : 1;
    g.font = `900 ${px}px "${FACES.sans}"`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = 10;
    g.strokeStyle = INK;
    g.strokeText(s.text, x0, y);
    g.fillStyle = EYE_WHITE;
    g.fillText(s.text, x0, y);
    g.restore();
  });
}

function readoutTag(k, tag) {
  if (!tag) return;
  const g = k.g;
  const glyphs = [...tag.text];
  const shown = glyphs.slice(0, tag.shown).join('');
  const px = 30;
  g.save();
  g.setTransform(k.s, 0, 0, k.s, 0, 0);
  g.font = `500 ${px}px "${FACES.digits}"`;
  const full = g.measureText(tag.text).width;
  const part = shown ? g.measureText(shown).width : 0;
  g.restore();
  screenSpace(k, () => form(k, pill(30, 26, full + 58, 48, 12), { fill: '#2A2140', weight: 0.9 }));
  g.save();
  g.setTransform(k.s, 0, 0, k.s, 0, 0);
  g.font = `500 ${px}px "${FACES.digits}"`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  g.fillStyle = tag.color;
  if (shown) g.fillText(shown, 50, 51);
  if (tag.cursor) g.fillRect(54 + part, 38, 12, 26);
  g.restore();
}

function titleCard(k, scale) {
  if (scale <= 0) return;
  const g = k.g;
  const px = 136;
  g.save();
  g.setTransform(k.s * scale, 0, 0, k.s * scale, 640 * k.s, 104 * k.s);
  g.font = `400 ${px}px "${FACES.brush}"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineJoin = 'round';
  g.lineWidth = 18;
  g.strokeStyle = INK;
  // block extrusion: a stack of ink-edged coral copies stepping down-right, then the cream face
  for (let d = 9; d >= 1; d -= 2) g.strokeText('北冥', d, d);
  g.fillStyle = '#FF6B5A';
  for (let d = 9; d >= 1; d -= 2) g.fillText('北冥', d, d);
  g.lineWidth = 12;
  g.strokeText('北冥', 0, 0);
  g.fillStyle = '#FFF1CF';
  g.fillText('北冥', 0, 0);
  g.restore();
  screenSpace(k, () => {
    for (const [sx, sy, r] of [[462, 60, 12], [826, 56, 9], [812, 160, 7]]) {
      form(k, [[sx, sy - r * 1.7], [sx + r * 0.4, sy - r * 0.4], [sx + r * 1.7, sy], [sx + r * 0.4, sy + r * 0.4], [sx, sy + r * 1.7], [sx - r * 0.4, sy + r * 0.4], [sx - r * 1.7, sy], [sx - r * 0.4, sy - r * 0.4]], { fill: '#FFF1CF', weight: 0.7 });
    }
  });
}

// ---------------------------------------------------------------- frame

function cameraOn(k, cam) {
  shift(k, 640 + cam.sx, 360 + cam.sy);
  grow(k, cam.z);
  shift(k, -cam.cx, -cam.cy);
}

const ID_BASE = { set: 0, vortex: 4000, skipper: 1000, kid: 2000, kun: 3000, front: 5000, overlay: 6000 };

/** Paint one full frame of the film for a given state (a pure function of that state). */
export function paintFrame(g, size, st) {
  const k = makePen(g, st, size);
  const f = st.frame;
  const { cast, shot } = st;
  keep(k);
  cameraOn(k, st.camera);
  k.uid = ID_BASE.set;
  if (shot.world === 'home') homeSet(k, f);
  else alienSet(k, f);
  k.uid = ID_BASE.vortex;
  vortex(k, st.vortex, f);
  k.uid = ID_BASE.kun;
  if (shot.world === 'alien') kun(k, cast.kun);
  k.uid = ID_BASE.front;
  if (shot.world === 'alien') {
    waterFront(k, cast.kun);
    floatRock(k);
  }
  k.uid = ID_BASE.skipper;
  skipper(k, cast.skipper);
  k.uid = ID_BASE.kid;
  kid(k, cast.kid);
  if (st.reply) {
    k.uid = ID_BASE.front + 500;
    letter(k, st.reply.x, st.reply.y, st.reply.rot, st.reply.landed ? '回复' : null);
  }
  drop(k);
  // flat glow wash over the scene while the vortex is open
  if (st.vortex && st.params.washAlpha > 0) {
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = st.params.washAlpha * clamp(st.vortex.open, 0, 1);
    g.fillStyle = k.glow.main;
    g.fillRect(0, 0, size[0], size[1]);
    g.restore();
  }
  k.uid = ID_BASE.overlay;
  swirlWipe(k, st.wipe);
  readoutTag(k, st.tag);
  titleCard(k, st.title);
  subtitleBlock(k, st.subs);
}

// ---------------------------------------------------------------- cel finish (pixel pass for any footage)

function celMaps(rgba, w, h, steps) {
  const n = w * h;
  const band = new Uint8Array(n);
  const luma = new Float32Array(n);
  for (let q = 0, i = 0; q < n; q++, i += 4) {
    const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    luma[q] = l;
    band[q] = Math.min(steps - 1, Math.floor((l / 256) * steps));
  }
  return { band, luma };
}

/**
 * Flat value steps that keep each pixel's hue (scale rgb to its band's level) and an ink line wherever the band
 * changes. The edge test samples through a displacement field re-drawn per boil drawing, so outlines boil on twos.
 */
export function celFinish(rgba, w, h, params, phase) {
  const steps = params.celSteps;
  const { band, luma } = celMaps(rgba, w, h, steps);
  const scale = w / DESIGN_W;
  const rad = Math.max(1, Math.round(params.inkPx * scale * 0.5));
  // at least a pixel of boil at any size, otherwise small frames round it away and the line goes dead
  const amp = params.wobblePx > 0 ? Math.max(1, params.wobblePx * scale * 1.6) : 0;
  const lam = Math.max(3, 24 * scale);
  const ink = parseHexColor(INK);
  const out = new Uint8ClampedArray(rgba.length);
  const at = (x, y) => band[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
  for (let y = 0, q = 0; y < h; y++) {
    for (let x = 0; x < w; x++, q++) {
      const i = q * 4;
      const dx = amp > 0 ? (valueNoise2d(x / lam, y / lam, 311 + phase * 97) * 2 - 1) * amp : 0;
      const dy = amp > 0 ? (valueNoise2d(x / lam, y / lam, 733 + phase * 97) * 2 - 1) * amp : 0;
      const sx = Math.round(x + dx);
      const sy = Math.round(y + dy);
      const b0 = at(sx, sy);
      const edge = at(sx - rad, sy) !== b0 || at(sx + rad, sy) !== b0 || at(sx, sy - rad) !== b0 || at(sx, sy + rad) !== b0;
      if (edge) {
        out[i] = ink[0];
        out[i + 1] = ink[1];
        out[i + 2] = ink[2];
      } else {
        const level = ((band[q] + 0.6) / steps) * 255;
        if (luma[q] < 8) {
          // too dark to carry a hue: a flat grey at the band level
          out[i] = level;
          out[i + 1] = level;
          out[i + 2] = level;
        } else {
          const ratio = level / luma[q];
          out[i] = rgba[i] * ratio;
          out[i + 1] = rgba[i + 1] * ratio;
          out[i + 2] = rgba[i + 2] * ratio;
        }
      }
      out[i + 3] = rgba[i + 3];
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
      // The film is already drawn in cel; the finish is for other footage.
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        paintFrame(ctx2d, size, externalState ?? state ?? evaluate(ctx, params, 0, 0).styleState);
      },
      /** Cel finish for any RGBA frame: hue-keeping flat value steps plus boiling band-edge ink. */
      process(rgba, size) {
        if (!state) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return celFinish(rgba, w, h, params, state.boil.phase);
      },
    },
    dispose() {
      state = null;
    },
  };
}
