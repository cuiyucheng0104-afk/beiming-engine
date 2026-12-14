// bm/knife-cut-block comp implementation:
// 10s pure-code woodblock fable "北冥 · 灯与鲲" — a black block whose every light is a knife gouge,
// printed onto cream paper with fixed margins, plus a pure-JS knife-cut/print filter for arbitrary RGBA.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, DESIGN_H, DESIGN_W, evaluate, IMAGE_RECT, PARAMS_SPEC,
} from './evaluate.mjs';

/** Three knife tiers in design px at 720 lines: hairline contour, hatch, wedge gouge. */
export const CUT_TIERS = Object.freeze({ fine: 1.7, mid: 3.6, wide: 12 });
const WHITE = '#ffffff';
const BLACK = '#000000';
const PAD = 48;

// ---------------------------------------------------------------- knife strokes

/** Width profile along a cut (s = 0 head … 1 tail): blunt head, sharp tail. */
export function cutProfile(kind, s) {
  if (kind === 'wedge') return (0.8 + 0.2 * smoothstep(0, 0.07, s)) * Math.pow(Math.max(0, 1 - s), 0.85);
  if (kind === 'line') {
    const tail = s > 0.72 ? Math.pow(Math.max(0, 1 - (s - 0.72) / 0.28), 0.9) : 1;
    return (0.72 + 0.28 * smoothstep(0, 0.1, s)) * tail;
  }
  const tail = s > 0.42 ? Math.pow(Math.max(0, 1 - (s - 0.42) / 0.58), 1.15) : 1;
  return (0.78 + 0.22 * smoothstep(0, 0.12, s)) * tail;
}

function mk(kind, pts, w, o = {}) {
  return { kind, pts, w, t0: o.t0 ?? -1, dur: o.dur ?? 0.2, seed: (o.seed ?? 1) | 0, boil: o.boil ?? 0, prep: null };
}

function prepStroke(st) {
  const P = st.pts;
  const n0 = P.length;
  const cum = new Float64Array(n0);
  for (let i = 1; i < n0; i++) cum[i] = cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
  const L = Math.max(cum[n0 - 1], 1e-6);
  const n = clamp(Math.ceil(L / clamp(L / 26, 1.5, 5)) + 1, 3, 110);
  const xs = new Float32Array(n), ys = new Float32Array(n);
  const nx = new Float32Array(n), ny = new Float32Array(n);
  const hl = new Float32Array(n), hr = new Float32Array(n);
  let seg = 1;
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * L;
    while (seg < n0 - 1 && cum[seg] < d) seg++;
    const a = P[seg - 1], b = P[seg];
    const sl = Math.max(cum[seg] - cum[seg - 1], 1e-6);
    const u = clamp((d - cum[seg - 1]) / sl, 0, 1);
    xs[i] = a[0] + (b[0] - a[0]) * u;
    ys[i] = a[1] + (b[1] - a[1]) * u;
  }
  const seed = st.seed;
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1);
    const dx = xs[i1] - xs[i0], dy = ys[i1] - ys[i0];
    const len = Math.hypot(dx, dy) || 1;
    nx[i] = -dy / len;
    ny[i] = dx / len;
  }
  for (let i = 0; i < n; i++) {
    const s = i / (n - 1);
    const half = st.w * 0.5 * cutProfile(st.kind, s);
    // Knife chips: occasional bites out of either edge, never mirrored, plus a slight hand wobble.
    const rl = hash2d(i, seed, 71), rr = hash2d(i, seed, 73);
    hl[i] = half * (rl < 0.15 ? 0.5 + 0.3 * hash2d(i, seed, 72) : 0.93 + 0.14 * rl);
    hr[i] = half * (rr < 0.15 ? 0.5 + 0.3 * hash2d(i, seed, 74) : 0.93 + 0.14 * rr);
    const wob = (valueNoise2d(i * 0.35, seed * 0.13, 75) - 0.5) * 0.18 * st.w;
    xs[i] += nx[i] * wob;
    ys[i] += ny[i] * wob;
  }
  st.prep = { n, xs, ys, nx, ny, hl, hr };
  return st.prep;
}

/** Append one gouge outline (carved up to progress p) to the current path. */
function addStroke(g, st, p = 1, ox = 0, oy = 0) {
  const r = st.prep ?? prepStroke(st);
  const { n, xs, ys, nx, ny, hl, hr } = r;
  let k = n - 1;
  let tip = null;
  if (p < 1) {
    const fpos = p * (n - 1);
    k = Math.max(1, Math.floor(fpos));
    if (k < n - 1) {
      const u = fpos - k;
      tip = [xs[k] + (xs[k + 1] - xs[k]) * u, ys[k] + (ys[k + 1] - ys[k]) * u];
    }
  }
  g.moveTo(xs[0] + nx[0] * hl[0] + ox, ys[0] + ny[0] * hl[0] + oy);
  for (let i = 1; i <= k; i++) g.lineTo(xs[i] + nx[i] * hl[i] + ox, ys[i] + ny[i] * hl[i] + oy);
  if (tip) g.lineTo(tip[0] + ox, tip[1] + oy);
  for (let i = k; i >= 0; i--) g.lineTo(xs[i] - nx[i] * hr[i] + ox, ys[i] - ny[i] * hr[i] + oy);
  // Blunt chamfered head where the knife went in.
  const tx = ny[0], ty = -nx[0];
  g.lineTo(xs[0] - nx[0] * hr[0] * 0.55 - tx * hr[0] * 0.45 + ox, ys[0] - ny[0] * hr[0] * 0.55 - ty * hr[0] * 0.45 + oy);
  g.lineTo(xs[0] + nx[0] * hl[0] * 0.55 - tx * hl[0] * 0.45 + ox, ys[0] + ny[0] * hl[0] * 0.55 - ty * hl[0] * 0.45 + oy);
  g.closePath();
}

function strokeProgress(st, tC) {
  if (st.t0 < 0) return 1;
  const p = (tC - st.t0) / st.dur;
  if (p <= 0) return 0;
  return p >= 1 ? 1 : smoothstep(0, 1, p);
}

function fillStrokes(g, list, color, tC = 99, boilIdx = 0) {
  g.beginPath();
  for (const st of list) {
    const p = strokeProgress(st, tC);
    if (p <= 0) continue;
    let ox = 0, oy = 0;
    if (st.boil) {
      ox = (hash2d(boilIdx, st.seed, 91) - 0.5) * st.boil;
      oy = (hash2d(boilIdx, st.seed, 92) - 0.5) * st.boil * 0.5;
    }
    addStroke(g, st, p, ox, oy);
  }
  g.fillStyle = color;
  g.fill();
}

// ---------------------------------------------------------------- polyline helpers

function catmull(pts, closed = true, steps = 5) {
  const n = pts.length;
  const get = (i) => (closed ? pts[(i + n) % n] : pts[clamp(i, 0, n - 1)]);
  const out = [];
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    for (let s = 0; s < steps; s++) {
      // 均匀 Catmull-Rom：埃尔米特基函数，两端切线取相邻点差的一半
      const t = s / steps, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      const herm = (k) => h00 * p1[k] + h10 * 0.5 * (p2[k] - p0[k]) + h01 * p2[k] + h11 * 0.5 * (p3[k] - p1[k]);
      out.push([herm(0), herm(1)]);
    }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

function arcPts(cx, cy, rx, ry, a0, a1, step = 6) {
  const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / step) + 1);
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = ((a0 + (a1 - a0) * (i / (n - 1))) * Math.PI) / 180;
    out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return out;
}

function cumLen(pts) {
  const c = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) c[i] = c[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return c;
}

function pointAt(pts, cum, d) {
  let i = 1;
  while (i < pts.length - 1 && cum[i] < d) i++;
  const sl = Math.max(cum[i] - cum[i - 1], 1e-6);
  const u = clamp((d - cum[i - 1]) / sl, 0, 1);
  return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * u, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * u];
}

function sampleRange(pts, cum, d0, d1, step = 3) {
  const n = Math.max(2, Math.ceil((d1 - d0) / step) + 1);
  const out = [];
  for (let i = 0; i < n; i++) out.push(pointAt(pts, cum, d0 + ((d1 - d0) * i) / (n - 1)));
  return out;
}

function pathPoly(g, pts, ox = 0, oy = 0) {
  g.moveTo(pts[0][0] + ox, pts[0][1] + oy);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0] + ox, pts[i][1] + oy);
  g.closePath();
}

function fillPoly(g, pts, color) {
  g.beginPath();
  pathPoly(g, pts);
  g.fillStyle = color;
  g.fill();
}

function xform(pts, tx, ty, rot = 0, sc = 1) {
  const c = Math.cos(rot) * sc, s = Math.sin(rot) * sc;
  return pts.map(([x, y]) => [tx + c * x - s * y, ty + s * x + c * y]);
}

/** Isolation contour: a black form on black ground is separated by an almost unbroken chain of overlapping cuts. */
function outlineCuts(poly, o = {}) {
  const { closed = true, w = 2.8, seed = 1, minLen = 45, maxLen = 125, gapP = 0.04, t0 = -1, tSpan = 0 } = o;
  const pts = closed ? poly.concat([poly[0]]) : poly;
  const cum = cumLen(pts);
  const L = cum[cum.length - 1];
  const out = [];
  let d = 0;
  let k = 0;
  while (d < L - 2) {
    const len = lerp(minLen, maxLen, hash2d(k, seed, 501));
    const d1 = Math.min(L, d + len);
    if (d1 - d > 4) {
      out.push(mk('line', sampleRange(pts, cum, d, d1, 3), w * (0.9 + 0.25 * hash2d(k, seed, 502)), {
        seed: seed * 131 + k,
        t0: t0 >= 0 ? t0 + tSpan * (d / L) + 0.05 * hash2d(k, seed, 503) : -1,
        dur: 0.1 + 0.2 * hash2d(k, seed, 504),
      }));
    }
    // the next cut starts back over this one's tapered tail so the line reads continuous
    d = d1 + (hash2d(k, seed, 505) < gapP ? 2 + 3 * hash2d(k, seed, 506) : -Math.min(12, 0.22 * (d1 - d)));
    k++;
  }
  return out;
}

function resampleClosed(poly, step) {
  const pts = poly.concat([poly[0]]);
  const cum = cumLen(pts);
  return sampleRange(pts, cum, 0, cum[cum.length - 1], step).slice(0, -1);
}

/**
 * Bundles of short parallel cuts that follow a form's contour on the side facing `light` (unit vector toward the
 * light, in the poly's space); deeper rows only where the light hits squarely, so the shadow side stays solid black.
 */
function formHatch(poly, light, o = {}) {
  const { rows = 4, gap = 7, w = 4.4, seed = 1, reach = 0.15, fall = 0.15 } = o;
  const pts = resampleClosed(poly, 4);
  const n = pts.length;
  const sg = shoelace(poly) > 0 ? 1 : -1;
  const nrm = pts.map((p, i) => {
    const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n];
    const tx = b[0] - a[0], ty = b[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    return [(sg * ty) / l, (-sg * tx) / l];
  });
  const out = [];
  for (let k = 1; k <= rows; k++) {
    const need = reach + (k - 1) * fall;
    const d = k * gap;
    const wk = w * (1 - (k - 1) / (rows + 1));
    let run = [];
    let target = 0;
    const flush = () => {
      if (run.length >= 3) {
        if (hash2d(out.length, seed, 702) < 0.5) run.reverse();
        out.push(mk('cut', run, wk * (0.8 + 0.4 * hash2d(out.length, seed, 701)), { seed: seed * 977 + out.length }));
      }
      run = [];
    };
    for (let i = 0; i < n; i++) {
      const [nx, ny] = nrm[i];
      if (nx * light[0] + ny * light[1] < need) {
        flush();
        continue;
      }
      if (!run.length) target = 4 + Math.floor(11 * hash2d(i, k, seed));
      run.push([pts[i][0] - nx * d, pts[i][1] - ny * d]);
      if (run.length >= target) {
        flush();
        i += Math.floor(1 + 2 * hash2d(i, k, seed + 1));
      }
    }
    flush();
  }
  return out;
}

/** Fill strokes clipped to a form, so interior hatching never spills past its silhouette. */
function fillClipped(g, poly, list, color = WHITE) {
  g.save();
  g.beginPath();
  pathPoly(g, poly);
  g.clip();
  fillStrokes(g, list, color);
  g.restore();
}

/**
 * Glow at a light source on the horizon, built only from gouges: overlapping wide wedges merge into solid white at
 * the horizon, then thin and part into woven grey higher up, then stop at uncut black.
 */
function glowSweeps({ horizon, cx, x0 = -20, x1 = IMAGE_RECT.w + 20, rows = 9, wMax = 15, seed = 3, carve0 = -1 }) {
  const out = [];
  let dy = 3;
  for (let k = 0; k < rows; k++) {
    const u = k / (rows - 1);
    const w = lerp(wMax, 2.2, Math.pow(u, 0.8));
    for (const dir of [-1, 1]) {
      const limit = (dir < 0 ? cx - x0 : x1 - cx) * (1 - 0.6 * u);
      let dist = 8 * hash2d(k, dir, seed);
      let j = 0;
      while (dist < limit) {
        const len = lerp(260, 80, u) * (0.6 + 0.8 * hash2d(k, j * 2 + (dir > 0 ? 1 : 0), seed + 1));
        const yy = horizon - dy + (hash2d(k, j, seed + 2) - 0.5) * 2;
        const xs = cx + dir * dist;
        out.push(mk('wedge', [[xs, yy], [xs + dir * len * 0.5, yy - 1], [xs + dir * len, yy + 0.6]], w * (0.85 + 0.3 * hash2d(k, j, seed + 3)), {
          seed: seed * 700 + k * 41 + j * 2 + (dir > 0 ? 1 : 0),
          t0: carve0 >= 0 ? carve0 + 0.07 * k + 0.3 * (dist / Math.max(limit, 1)) : -1,
          dur: 0.15 + 0.15 * hash2d(k, j, seed + 4),
        }));
        dist += len * lerp(0.55, 1.25, u);
        j++;
      }
    }
    dy += lerp(0.7 * w, 1.7 * w, u) + 1;
  }
  return out;
}

function withT0(list, t0, span, seed) {
  list.forEach((st, i) => {
    st.t0 = t0 + span * (i / Math.max(1, list.length)) + 0.08 * hash2d(i, seed, 611);
    st.dur = 0.1 + 0.23 * hash2d(i, seed, 612);
  });
  return list;
}

// ---------------------------------------------------------------- shared scene pieces

function buildMoon({ x, y, r, horizon, density, carve0 = -1, seed = 7, rays = [], span = 300, minW = 2, step = 1 }) {
  const rings = [];
  let rr = r + 12;
  let k = 0;
  while (rr < r + span) {
    const xN = (rr - r - 12) / (span - 12);
    const pitch = ((7.5 + (rr - r) * 0.055) * step) / density;
    // inner rings are wider than their pitch and merge into a solid white corona; outer ones part into black
    const w = lerp(pitch * 1.3, minW, Math.pow(xN, 0.6));
    let a = hash2d(k, seed, 11) * TAU;
    const aEnd = a + TAU;
    let j = 0;
    while (a < aEnd) {
      const segLen = lerp(45, 170, hash2d(k, j, seed + 12)) * (1 - 0.35 * xN);
      const da = segLen / rr;
      const keep = hash2d(k, j, seed + 13) < 1 - 0.55 * xN;
      const ac = a + da * 0.5;
      const yy = y + Math.sin(ac) * rr;
      if (keep && yy < horizon - 4) {
        const pts = [];
        const steps = Math.max(3, Math.ceil(segLen / 7));
        for (let s = 0; s <= steps; s++) {
          const aa = a + (da * s) / steps;
          pts.push([x + Math.cos(aa) * rr, y + Math.sin(aa) * rr]);
        }
        if (hash2d(k, j, seed + 14) < 0.5) pts.reverse();
        rings.push(mk('cut', pts, w * (0.85 + 0.3 * hash2d(k, j, seed + 15)), {
          seed: seed * 1000 + k * 37 + j,
          t0: carve0 >= 0 ? carve0 + 0.95 * xN + 0.14 * hash2d(k, j, seed + 16) : -1,
          dur: 0.1 + 0.23 * hash2d(k, j, seed + 17),
        }));
      }
      a += da + lerp(6, 40, hash2d(k, j, seed + 18) * (0.3 + xN)) / rr;
      j++;
    }
    rr += pitch;
    k++;
  }
  const rayStrokes = rays.map((ray, i) => {
    const a = (ray.a * Math.PI) / 180;
    const r0 = r + 12 + 8 * hash2d(i, seed, 21);
    return mk('wedge', [[x + Math.cos(a) * r0, y + Math.sin(a) * r0], [x + Math.cos(a) * (r0 + ray.len), y + Math.sin(a) * (r0 + ray.len)]], ray.w, {
      seed: seed * 77 + i,
      t0: carve0 >= 0 ? (ray.t0 ?? carve0 + 0.3 + i * 0.05 + 0.08 * hash2d(i, seed, 22)) : -1,
      dur: ray.dur ?? 0.15 + 0.15 * hash2d(i, seed, 23),
    });
  });
  // Limb shading: uncut wood left standing as arcs that wrap the sphere, thick at the dark rim.
  const limb = [];
  const c2 = [x + r * 0.46, y - r * 0.12];
  const ws = Math.pow(r / 80, 0.6);
  for (let i = 0; i < 6; i++) {
    const rho = r * (1.02 + i * 0.07);
    const pts = arcPts(c2[0], c2[1], rho, rho, 104 + i * 4 + 9 * hash2d(i, seed, 52), 258 - i * 4 - 9 * hash2d(i, seed, 53), 4);
    limb.push(mk('cut', i % 2 ? pts : pts.reverse(), (1.8 + i * 1.4) * ws, { seed: seed * 51 + i }));
  }
  const craters = [[-0.42, 0.08, 0.5], [-0.52, -0.24, 0.34], [-0.3, 0.46, 0.3], [-0.2, -0.56, 0.24], [-0.6, 0.34, 0.22], [-0.08, 0.18, 0.16]].map(([u, v, len], i) => {
    const tl = Math.hypot(u, v) || 1;
    const tx = -v / tl, ty = u / tl;
    const cx = x + u * r, cy = y + v * r, hl = len * r * 0.5;
    return mk('cut', [[cx - tx * hl, cy - ty * hl], [cx + u * 0.04 * r, cy + v * 0.04 * r], [cx + tx * hl, cy + ty * hl]], (2.2 + 2.2 * hash2d(i, seed, 62)) * ws, { seed: seed * 61 + i });
  });
  return { x, y, r, rings, rays: rayStrokes, limb, craters, carve0 };
}

function drawMoonDisc(g, m, tC) {
  const grow = m.carve0 >= 0 ? smoothstep(m.carve0 + 0.22, m.carve0 + 0.7, tC) : 1;
  if (grow <= 0) return;
  g.save();
  g.beginPath();
  g.arc(m.x, m.y, m.r * grow, 0, TAU);
  g.clip();
  g.beginPath();
  g.arc(m.x, m.y, m.r, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  fillStrokes(g, m.limb, BLACK);
  fillStrokes(g, m.craters, BLACK);
  g.restore();
}

function buildSea({ y0, y1, x0 = -20, x1 = IMAGE_RECT.w + 20, glitter = [], density, carve0 = -1, keepFar = 0.45, keepNear = 0.5, seed = 3 }) {
  const out = [];
  let y = y0 + 2;
  let row = 0;
  while (y < y1 + 24) {
    const z = clamp((y - y0) / (y1 - y0), 0, 1);
    let x = x0 - 30 * hash2d(row, 0, seed);
    let j = 0;
    while (x < x1) {
      let len = (12 + 72 * z) * (0.55 + 0.9 * hash2d(row, j, seed + 1));
      let w = 1.8 + 7 * z;
      let gl = 0;
      for (const gp of glitter) {
        const half = gp.w0 + gp.w1 * z;
        gl = Math.max(gl, 1 - Math.abs(x + len * 0.5 - gp.x) / half);
      }
      gl = clamp(gl, 0, 1);
      const keepP = gl > 0 ? Math.max(lerp(keepFar, keepNear, z), 0.5 + 0.48 * gl) : lerp(keepFar, keepNear, z);
      if (gl > 0) {
        // the light's reflection: gouges widen and close up until they merge into a white column
        w *= 1 + 3.2 * gl;
        len *= 1 + 1.4 * gl;
      }
      if (hash2d(row, j, seed + 2) < keepP) {
        const sag = len * (0.04 + 0.04 * hash2d(row, j, seed + 3));
        let pts = [[x, y], [x + len * 0.5, y - sag], [x + len, y + sag * 0.3]];
        if (hash2d(row, j, seed + 4) < 0.5) pts = pts.reverse();
        const dist = gl > 0 ? 0 : Math.min(...glitter.map((gp) => Math.abs(x - gp.x)), 900) / 900;
        out.push(mk('cut', pts, w * (0.8 + 0.4 * hash2d(row, j, seed + 5)), {
          seed: seed * 5000 + row * 97 + j,
          boil: 1 + 2.6 * z,
          t0: carve0 >= 0 ? carve0 + 0.75 * dist + 0.25 * z + 0.2 * hash2d(row, j, seed + 6) : -1,
          dur: 0.1 + 0.2 * hash2d(row, j, seed + 7),
        }));
      }
      x += len + (((6 + 34 * z) * (0.3 + hash2d(row, j, seed + 8))) / density) * (1 - 0.85 * gl);
      j++;
    }
    y += (3.2 + 18 * z) / density;
    row++;
  }
  return out;
}

function buildStars(x0, y0, x1, y1, count, seed, carve0 = -1, avoid = null) {
  const out = [];
  for (let i = 0; i < count * 3 && out.length < count * 1.6; i++) {
    const x = lerp(x0, x1, hash2d(i, seed, 31)), y = lerp(y0, y1, hash2d(i, seed, 32));
    if (avoid && avoid(x, y)) continue;
    const big = hash2d(i, seed, 33) < 0.18;
    const a = hash2d(i, seed, 34) * Math.PI;
    const len = big ? 9 : 3 + 4 * hash2d(i, seed, 35);
    const w = big ? 3.2 : 2.2 + hash2d(i, seed, 36);
    const t0 = carve0 >= 0 ? carve0 + 0.6 * hash2d(i, seed, 37) : -1;
    out.push(mk('cut', [[x - Math.cos(a) * len * 0.5, y - Math.sin(a) * len * 0.5], [x + Math.cos(a) * len * 0.5, y + Math.sin(a) * len * 0.5]], w, { seed: seed * 300 + i, t0, dur: 0.1 }));
    if (big) {
      const b = a + Math.PI / 2;
      out.push(mk('cut', [[x - Math.cos(b) * 5, y - Math.sin(b) * 5], [x + Math.cos(b) * 5, y + Math.sin(b) * 5]], 2.4, { seed: seed * 300 + i + 7001, t0: t0 >= 0 ? t0 + 0.05 : -1, dur: 0.1 }));
    }
  }
  return out;
}

// Small sampan with the lamp keeper — reused far away in shots 1, 3 and 4.
function buildSmallBoat(seed = 5) {
  const hull = catmull([[-122, -25], [-104, -12], [-70, -1], [0, 3], [70, -1], [104, -10], [121, -26], [100, -19], [60, -13], [-60, -13], [-98, -19]], true, 4);
  const coat = [[-77, -13], [-71, -24], [-74, -38], [-70, -58], [-52, -61], [-47, -42], [-45, -24], [-41, -13]];
  const hat = [[-61, -97], [-88, -71], [-60, -74], [-30, -73]];
  const arm = [[-54, -59], [-22, -70], [-20, -63], [-50, -51]];
  const face = [[-59, -73], [-46, -73], [-44, -70], [-39, -67], [-44, -65], [-45, -61], [-50, -59], [-58, -61]];
  const pole = [[-22, -66], [40, -101], [42, -97], [-20, -62]];
  const lantern = [40, -83];
  const rays = [];
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * TAU + 0.3 * hash2d(i, seed, 51);
    const r0 = 12;
    const len = 16 + 22 * hash2d(i, seed, 52);
    rays.push(mk('wedge', [[lantern[0] + Math.cos(a) * r0, lantern[1] + Math.sin(a) * r0], [lantern[0] + Math.cos(a) * (r0 + len), lantern[1] + Math.sin(a) * (r0 + len)]], 4.6, { seed: seed * 90 + i }));
  }
  const reflect = [];
  for (let i = 0; i < 5; i++) {
    const yy = 8 + i * 7;
    const half = 8 + i * 3 + 4 * hash2d(i, seed, 55);
    reflect.push(mk('cut', [[lantern[0] - half, yy], [lantern[0], yy - 1.5], [lantern[0] + half, yy]], 3.4 - i * 0.3, { seed: seed * 95 + i, boil: 2 }));
  }
  const cuts = [
    mk('cut', [[104, -15], [60, -9], [12, -7]], 3.0, { seed: seed * 7 + 1 }),
    mk('cut', [[92, -7], [50, -3], [20, -2]], 2.2, { seed: seed * 7 + 2 }),
    mk('cut', [[-46, -56], [-45, -40], [-44, -26]], 2.2, { seed: seed * 7 + 3 }),
    mk('cut', [[-50, -52], [-49, -36], [-48, -22]], 1.9, { seed: seed * 7 + 4 }),
    mk('cut', [[-35, -74], [-48, -84], [-58, -93]], 2.4, { seed: seed * 7 + 5 }),
  ];
  const outlines = [
    ...outlineCuts(hull, { seed: seed + 1, minLen: 30, maxLen: 80 }),
    ...outlineCuts(coat, { seed: seed + 2, minLen: 20, maxLen: 50 }),
    ...outlineCuts(hat, { seed: seed + 3, minLen: 20, maxLen: 45 }),
    ...outlineCuts(arm, { seed: seed + 4, minLen: 20, maxLen: 40 }),
    ...outlineCuts([pole[0], pole[1]], { closed: false, seed: seed + 5, minLen: 25, maxLen: 50 }),
    ...outlineCuts([pole[3], pole[2]], { closed: false, seed: seed + 6, minLen: 25, maxLen: 50 }),
  ];
  const cord = mk('line', [[41, -99], [40, -92]], 1.6, { seed: seed * 9 });
  return { hull, coat, hat, arm, face, pole, lantern, rays, reflect, cuts, outlines, cord };
}

function drawSmallBoat(g, a, b, tx, ty, sc, st, tC = 99, carve0 = -1) {
  if (carve0 >= 0 && !b.timed) {
    withT0([...b.outlines, ...b.cuts, ...b.rays, ...b.reflect, b.cord], carve0, 0.7, 77);
    b.timed = true;
  }
  g.save();
  g.translate(tx, ty);
  g.scale(sc, sc);
  fillStrokes(g, b.reflect, WHITE, tC, st.boilIdx);
  fillStrokes(g, b.rays, WHITE, tC);
  g.beginPath();
  for (const poly of [b.hull, b.coat, b.hat, b.arm, b.face]) pathPoly(g, poly);
  g.lineWidth = 9;
  g.lineJoin = 'round';
  g.strokeStyle = BLACK;
  g.stroke();
  for (const poly of [b.hull, b.coat, b.hat, b.arm, b.pole]) fillPoly(g, poly, BLACK);
  fillStrokes(g, [...b.outlines, ...b.cuts], WHITE, tC);
  const faceOn = carve0 < 0 || tC > carve0 + 0.5;
  if (faceOn) {
    fillPoly(g, b.face, WHITE);
    g.beginPath();
    g.arc(-48.5, -69.5, 1.6, 0, TAU);
    g.fillStyle = BLACK;
    g.fill();
    g.fillRect(-51, -73, 6, 1.6);
    g.fillRect(-48, -63.4, 4, 1.3);
  }
  fillStrokes(g, [b.cord], WHITE, tC);
  if (carve0 < 0 || tC > carve0 + 0.35) {
    g.beginPath();
    g.ellipse(b.lantern[0], b.lantern[1], 6.5, 8.5, 0, 0, TAU);
    g.fillStyle = WHITE;
    g.fill();
    g.fillStyle = BLACK;
    g.fillRect(b.lantern[0] - 6, b.lantern[1] - 1, 12, 1.6);
  }
  g.restore();
  if (a) {
    const lx = tx + b.lantern[0] * sc, ly = ty + b.lantern[1] * sc;
    accentDisc(a, lx, ly, 70 * sc, st.accent);
    accentDisc(a, lx, ly + 110 * sc, 46 * sc, st.accent * 0.8);
  }
}

/** The accent block is a flat, hard-edged cut shape (no falloff): strength only sets how far the block reaches. */
function accentDisc(a, x, y, r, strength) {
  if (strength <= 0) return;
  const rr = r * (0.55 + 0.45 * clamp(strength, 0, 1));
  const pts = [];
  for (let k = 0; k < 36; k++) {
    const ang = (k / 36) * TAU;
    const j = rr * (1 + 0.09 * (hash2d(k, 77, 1) - 0.5));
    pts.push([x + Math.cos(ang) * j, y + Math.sin(ang) * j]);
  }
  fillPoly(a, pts, WHITE);
}

function ragged(x0, y0, x1, y1, seed, amp = 3) {
  const pts = [];
  const push = (x, y, i) => pts.push([x + (hash2d(i, seed, 1) - 0.5) * amp * 2, y + (hash2d(i, seed, 2) - 0.5) * amp * 2]);
  let i = 0;
  for (let x = x0; x < x1; x += 14) push(x, y0, i++);
  for (let y = y0; y < y1; y += 14) push(x1, y, i++);
  for (let x = x1; x > x0; x -= 14) push(x, y1, i++);
  for (let y = y1; y > y0; y -= 14) push(x0, y, i++);
  return pts;
}

// ---------------------------------------------------------------- serif letterforms
// The repo font subsets carry only digits and a handful of capitals and no serif face, so the movable-type
// captions and the carved title are built here as strokes: vertical stress (thick verticals, thin horizontals),
// bracketed slab serifs for print, wedge serifs and knife overcuts for the carved title.

const THICK = 1.8;
const THIN = 0.62;
const TRACK = 1.15;
const SPACE = 4.4;
const A = (cx, cy, rx, ry, a0, a1) => arcPts(cx, cy, rx, ry, a0, a1, 10);
const R = (pts, o = {}) => ({ pts, ...o });

const GLYPHS = {
  A: { w: 8.4, s: [R([[0.6, 10], [4.2, 0]], { ns: [0, 1] }), R([[4.2, 0], [7.8, 10]], { ns: [1, 0] }), R([[2.1, 6.6], [6.3, 6.6]])] },
  B: { w: 7.2, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [3.9, 0.32], ...A(3.9, 2.55, 2.25, 2.23, -90, 90), [1.2, 4.78]]), R([[1.2, 4.78], [4.3, 4.78], ...A(4.3, 7.23, 2.55, 2.45, -90, 90), [1.2, 9.68]])] },
  C: { w: 7.6, s: [R(A(4.2, 5, 3.6, 4.7, -48, -312), { b: ['d', null] })] },
  D: { w: 8.0, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [3.6, 0.32], ...A(3.6, 5, 3.6, 4.68, -90, 90), [1.2, 9.68]])] },
  E: { w: 6.8, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [6.2, 0.32]], { b: [null, 'd'] }), R([[1.2, 4.9], [5.2, 4.9]], { b: [null, 'b'] }), R([[1.2, 9.68], [6.5, 9.68]], { b: [null, 'u'] })] },
  F: { w: 6.4, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [6.1, 0.32]], { b: [null, 'd'] }), R([[1.2, 4.9], [5.1, 4.9]], { b: [null, 'b'] })] },
  G: { w: 8.2, s: [R(A(4.3, 5, 3.8, 4.7, -45, -325), { b: ['d', null] }), R([[7.6, 5.4], [7.6, 9.2]]), R([[5.4, 5.5], [8.5, 5.5]])] },
  H: { w: 8.2, s: [R([[1.2, 0], [1.2, 10]]), R([[7.0, 0], [7.0, 10]]), R([[1.2, 4.9], [7.0, 4.9]])] },
  I: { w: 2.4, s: [R([[1.2, 0], [1.2, 10]])] },
  J: { w: 5.2, s: [R([[4.0, 0], [4.0, 7.0], ...A(2.4, 7.0, 1.6, 2.68, 0, 160)])] },
  K: { w: 7.8, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 6.6], [6.8, 0]], { wf: 0.45 }), R([[3.0, 4.6], [7.2, 10]])] },
  L: { w: 6.4, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 9.68], [6.2, 9.68]], { b: [null, 'u'] })] },
  M: { w: 9.8, s: [R([[1.0, 0], [1.0, 10]], { wf: 0.3 }), R([[1.0, 0], [4.9, 10]], { ns: [0, 1] }), R([[4.9, 10], [8.8, 0]], { ns: [1, 0], wf: 0.3 }), R([[8.8, 0], [8.8, 10]])] },
  N: { w: 8.4, s: [R([[1.0, 0], [1.0, 10]], { wf: 0.3 }), R([[1.0, 0], [7.4, 10]], { ns: [0, 1] }), R([[7.4, 0], [7.4, 10]], { ns: [0, 1], wf: 0.3 })] },
  O: { w: 8.6, s: [R(A(4.3, 5, 3.85, 4.72, -90, 270))] },
  P: { w: 7.0, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [4.0, 0.32], ...A(4.0, 2.75, 2.45, 2.43, -90, 90), [1.2, 5.18]])] },
  Q: { w: 8.6, s: [R(A(4.3, 5, 3.85, 4.72, -90, 270)), R([[4.8, 8.4], [8.2, 11.2]], { wf: 0.8 })] },
  R: { w: 7.6, s: [R([[1.2, 0], [1.2, 10]]), R([[1.2, 0.32], [4.0, 0.32], ...A(4.0, 2.75, 2.45, 2.43, -90, 90), [1.2, 5.18]]), R([[3.6, 5.18], [7.0, 10]])] },
  S: { w: 6.8, s: [R([...A(3.4, 2.62, 2.6, 2.3, -28, -270), ...A(3.4, 7.38, 2.8, 2.46, -90, 152).slice(1)], { b: ['d', 'u'] })] },
  T: { w: 7.6, s: [R([[0.3, 0.32], [7.3, 0.32]], { b: ['d', 'd'] }), R([[3.8, 0], [3.8, 10]], { ns: [1, 0] })] },
  U: { w: 8.2, s: [R([[1.2, 0], [1.2, 6.4], ...A(4.1, 6.4, 2.9, 3.28, 180, 0), [7.0, 6.4], [7.0, 0]])] },
  V: { w: 8.0, s: [R([[0.4, 0], [4.0, 10]], { ns: [0, 1] }), R([[4.0, 10], [7.6, 0]], { ns: [1, 0], wf: 0.4 })] },
  W: { w: 11.4, s: [R([[0.4, 0], [3.0, 10]], { ns: [0, 1] }), R([[3.0, 10], [5.7, 0.6]], { ns: [1, 1], wf: 0.4 }), R([[5.7, 0.6], [8.4, 10]], { ns: [1, 1] }), R([[8.4, 10], [11.0, 0]], { ns: [1, 0], wf: 0.4 })] },
  X: { w: 7.8, s: [R([[0.6, 0], [7.2, 10]]), R([[7.2, 0], [0.6, 10]], { wf: 0.4 })] },
  Y: { w: 7.8, s: [R([[0.5, 0], [3.9, 5.2]], { ns: [0, 1] }), R([[7.3, 0], [3.9, 5.2]], { ns: [0, 1], wf: 0.4 }), R([[3.9, 5.2], [3.9, 10]], { ns: [1, 0] })] },
  Z: { w: 7.0, s: [R([[0.8, 0.32], [6.4, 0.32]], { b: ['d', null] }), R([[6.4, 0.32], [0.6, 9.68]]), R([[0.6, 9.68], [6.6, 9.68]], { b: [null, 'u'] })] },
  '.': { w: 2.4, s: [], dot: [1.2, 9.05, 0.95] },
  ',': { w: 2.4, s: [R([[1.4, 9.0], [0.7, 11.2]], { wf: 0.6, ns: [1, 1] })], dot: [1.2, 9.05, 0.95] },
  '-': { w: 4.2, s: [R([[0.6, 6.0], [3.6, 6.0]])] },
};

function shoelace(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s;
}

function canon(pts) {
  return shoelace(pts) > 0 ? pts.slice().reverse() : pts;
}

function glyphPolys(ch, mode) {
  const gdef = GLYPHS[ch];
  if (!gdef) return null;
  const carve = mode === 'carve';
  const polys = [];
  gdef.s.forEach((stroke, si) => {
    const raw = stroke.pts;
    const cum = cumLen(raw);
    const L = cum[cum.length - 1];
    const n = Math.max(2, Math.ceil(L / 0.22) + 1);
    const pts = sampleRange(raw, cum, 0, L, L / (n - 1));
    const endsAt = (endN) => {
      const idx = endN ? pts.length - 1 : 0;
      const a = pts[endN ? idx - 1 : idx + 1];
      const [x, y] = pts[idx];
      const ty = Math.abs(y - a[1]) / (Math.hypot(x - a[0], y - a[1]) || 1);
      return (y <= 0.05 || y >= 9.95) && ty >= 0.55 && !(stroke.ns && stroke.ns[endN]);
    };
    // carved letters keep a blunt serif where a stem meets the cap line or baseline; any other stroke end tapers off
    const tailTaper = carve && !endsAt(1);
    const left = [], right = [];
    const widths = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      const w = THIN + (THICK - THIN) * Math.pow(Math.abs(dy / l), 1.3) * (stroke.wf ?? 1);
      let wl = w * 0.5, wr = w * 0.5;
      if (carve) {
        // knife-cut letters: chipped edges (each side on its own), a wobbling hand, and a tail that narrows as the blade lifts
        const key = si * 31 + ch.charCodeAt(0);
        const seg = Math.floor(i / 3);
        const wob = 0.9 + 0.2 * valueNoise2d(i * 0.35, key, 885);
        const s = i / (pts.length - 1);
        const tail = tailTaper && s > 0.78 ? 1 - (0.55 * (s - 0.78)) / 0.22 : 1;
        wl *= (hash2d(seg, key, 881) < 0.2 ? 0.5 + 0.25 * hash2d(seg, key, 883) : wob) * tail;
        wr *= (hash2d(seg, key, 882) < 0.2 ? 0.5 + 0.25 * hash2d(seg, key, 884) : wob) * tail;
      }
      widths.push(wl + wr);
      const nx = -dy / l, ny = dx / l;
      left.push([pts[i][0] + nx * wl, pts[i][1] + ny * wl]);
      right.push([pts[i][0] - nx * wr, pts[i][1] - ny * wr]);
    }
    polys.push(canon(left.concat(right.reverse())));
    // serifs at stems that land on the cap line or the baseline
    [0, pts.length - 1].forEach((idx, endN) => {
      const [x, y] = pts[idx];
      const a = pts[endN ? idx - 1 : idx + 1];
      const ty = Math.abs(y - a[1]) / (Math.hypot(x - a[0], y - a[1]) || 1);
      const wEnd = widths[idx];
      const atEdge = y <= 0.05 || y >= 9.95;
      if (tailTaper && endN === 1) {
        // the blade slides out past the stroke end: a sharp sliver instead of a second serif
        const ux = (x - a[0]) / (Math.hypot(x - a[0], y - a[1]) || 1), uy = (y - a[1]) / (Math.hypot(x - a[0], y - a[1]) || 1);
        const hw = wEnd * 0.5;
        polys.push(canon([[x - uy * hw, y + ux * hw], [x + ux * 0.9 + uy * 0.15, y + uy * 0.9 - ux * 0.15], [x + uy * hw, y - ux * hw]]));
      } else if (atEdge && ty >= 0.55 && !(stroke.ns && stroke.ns[endN])) {
        const top = y <= 0.05;
        const e = top ? 0 : 10;
        const sgn = top ? 1 : -1;
        const hw = wEnd * 0.5;
        if (carve) {
          polys.push(canon([[x - hw - 1.45, e], [x + hw + 1.45, e], [x + hw + 0.1, e + sgn * 1.6], [x - hw - 0.1, e + sgn * 1.6]]));
          const side = hash2d(idx, si + ch.charCodeAt(0), 883) < 0.5 ? -1 : 1;
          if (hash2d(idx, si + ch.charCodeAt(0), 884) < 0.55) {
            const cx = x + side * (hw + 1.45);
            polys.push(canon([[cx, e + sgn * 0.02], [cx + side * 1.3, e + sgn * 0.1], [cx, e + sgn * 0.34]]));
          }
        } else {
          polys.push(canon([
            [x - hw - 1.15, e], [x + hw + 1.15, e], [x + hw + 1.15, e + sgn * 0.55], [x + hw + 0.3, e + sgn * 0.72],
            [x + hw, e + sgn * 1.35], [x - hw, e + sgn * 1.35], [x - hw - 0.3, e + sgn * 0.72], [x - hw - 1.15, e + sgn * 0.55],
          ]));
        }
      }
      const beak = stroke.b?.[endN];
      if (beak) {
        const dirX = Math.sign(x - a[0]) || 1;
        const bx0 = dirX > 0 ? x - 0.62 : x, bx1 = dirX > 0 ? x : x + 0.62;
        const [ya, yb] = beak === 'd' ? [y - 0.3, y + 1.9] : beak === 'u' ? [y - 1.9, y + 0.3] : [y - 1.2, y + 1.2];
        polys.push(canon(carve ? [[bx0, ya], [bx1, ya], [bx1, yb], [(bx0 + bx1) / 2, yb + (beak === 'u' ? -0.5 : 0.5)]] : [[bx0, ya], [bx1, ya], [bx1, yb], [bx0, yb]]));
      }
    });
  });
  if (gdef.dot) {
    const [cx, cy, r] = gdef.dot;
    polys.push(canon(arcPts(cx, cy, r, r, 0, 360, 30).slice(0, -1)));
  }
  return { adv: gdef.w, polys };
}

const glyphCache = new Map();
function glyph(ch, mode) {
  const key = `${mode}:${ch}`;
  if (!glyphCache.has(key)) glyphCache.set(key, glyphPolys(ch, mode));
  return glyphCache.get(key);
}

function layoutText(text, mode) {
  const items = [];
  let x = 0;
  for (const ch of text.toUpperCase()) {
    if (ch === ' ') {
      x += SPACE;
      continue;
    }
    const gl = glyph(ch, mode);
    if (!gl) continue;
    items.push({ gl, x });
    x += gl.adv + TRACK;
  }
  return { items, width: Math.max(0, x - TRACK) };
}

/** Draw serif capitals; `reveal(i)` returns 0..1 carving progress per letter (top-down knife wipe). */
function drawSerifText(g, text, x0, baseline, capH, { mode = 'print', color = BLACK, align = 'left', mirror = false, reveal = null } = {}) {
  const lay = layoutText(text, mode);
  const sc = capH / 10;
  const width = lay.width * sc;
  const left = align === 'center' ? x0 - width / 2 : x0;
  g.save();
  if (mirror) {
    g.translate(left * 2 + width, 0);
    g.scale(-1, 1);
  }
  g.fillStyle = color;
  lay.items.forEach((it, i) => {
    const pr = reveal ? reveal(i) : 1;
    if (pr <= 0) return;
    g.save();
    if (pr < 1) {
      g.beginPath();
      g.rect(left + it.x * sc - capH, baseline - capH - capH * 0.2, (it.gl.adv + 4) * sc + capH, capH * 1.3 * pr);
      g.clip();
    }
    g.beginPath();
    for (const poly of it.gl.polys) {
      g.moveTo(left + (it.x + poly[0][0]) * sc, baseline - capH + poly[0][1] * sc);
      for (let k = 1; k < poly.length; k++) g.lineTo(left + (it.x + poly[k][0]) * sc, baseline - capH + poly[k][1] * sc);
      g.closePath();
    }
    g.fill();
    g.restore();
  });
  g.restore();
  return width;
}

// ---------------------------------------------------------------- shot 1: the block (still mirrored)

function buildShot1(density) {
  const horizon = 360;
  const moon = buildMoon({
    x: 880, y: 170, r: 80, horizon, density, carve0: 0.2, seed: 7,
    rays: [
      { a: -32, len: 232, w: 26, t0: 0.05, dur: 0.33 },
      { a: -62, len: 190, w: 16 }, { a: -95, len: 150, w: 14 }, { a: -128, len: 205, w: 24 },
      { a: -158, len: 240, w: 18 }, { a: -178, len: 260, w: 14 }, { a: 4, len: 230, w: 22 },
      { a: -8, len: 170, w: 12 }, { a: 168, len: 190, w: 12 }, { a: -112, len: 120, w: 10 },
    ],
  });
  const sky = [
    ...glowSweeps({ horizon, cx: 880, rows: 11, wMax: 18, seed: 3, carve0: 0.45 }),
    ...glowSweeps({ horizon: 250, cx: 300, x0: -20, x1: 640, rows: 5, wMax: 10, seed: 4, carve0: 0.6 }),
  ];
  const stars = buildStars(20, 18, 1216, horizon - 70, 46, 9, 1.35, (x, y) => Math.hypot(x - 880, y - 170) < 330 || (x < 500 && y < 150));
  const sea = buildSea({ y0: horizon, y1: IMAGE_RECT.h, glitter: [{ x: 880, w0: 26, w1: 150 }, { x: 388, w0: 12, w1: 40 }], density, carve0: 0.85, seed: 13 });
  const boat = buildSmallBoat(5);
  return { horizon, moon, sky, stars, sea, boat };
}

function drawShot1(g, a, st, env) {
  const s = env.scenes.s1;
  const tC = st.carveT;
  const h = s.horizon;
  g.save();
  g.beginPath();
  g.rect(-2000, -2000, 5000, 2000 + h);
  g.clip();
  fillStrokes(g, s.moon.rings, WHITE, tC);
  fillStrokes(g, [...s.moon.rays, ...s.sky, ...s.stars], WHITE, tC);
  g.restore();
  drawMoonDisc(g, s.moon, tC);
  g.save();
  g.beginPath();
  g.rect(-2000, h, 5000, 3000);
  g.clip();
  fillStrokes(g, s.sea, WHITE, tC, st.boilIdx);
  g.restore();
  drawSmallBoat(g, a, s.boat, 330, h + 14, 1.45, st, tC, 1.45);
  // The title is cut into the block back to front: it reads only once printed.
  fillPoly(g, env.scenes.cart1, BLACK);
  drawSerifText(g, 'BEIMING', 52, 116, 58, {
    mode: 'carve', color: WHITE, mirror: true,
    reveal: (i) => clamp((tC - (1.75 + i * 0.1 + 0.05 * hash2d(i, 3, 901))) / (0.14 + 0.1 * hash2d(i, 3, 902)), 0, 1),
  });
}

// ---------------------------------------------------------------- shot 2: the keeper raises his lamp

function buildShot2(density) {
  const horizon = 470;
  const sea = buildSea({ y0: horizon, y1: IMAGE_RECT.h, glitter: [{ x: 840, w0: 30, w1: 120 }], density, seed: 23, keepFar: 0.34 });
  const sky = [
    ...glowSweeps({ horizon, cx: 860, rows: 12, wMax: 20, seed: 21 }),
    // cloud banks carved as bundles of horizontal strokes, so the night sky weaves a grey instead of sitting dead black
    ...glowSweeps({ horizon: 150, cx: 980, x0: 640, x1: 1300, rows: 5, wMax: 11, seed: 22 }),
    ...glowSweeps({ horizon: 330, cx: 1040, x0: 780, x1: 1300, rows: 4, wMax: 9, seed: 24 }),
    ...glowSweeps({ horizon: 120, cx: 120, x0: -20, x1: 380, rows: 4, wMax: 8, seed: 25 }),
  ];
  const stars = buildStars(20, 18, 1216, 300, 26, 29, -1, (x) => x > 240 && x < 740);
  // Lamp rays live in lamp-local space and are swung by the lamp every frame.
  const rays = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU + 0.1 * (hash2d(i, 2, 31) - 0.5);
    rays.push({ a, len: 160 + 260 * hash2d(i, 2, 32), w: 18 + 16 * hash2d(i, 2, 33), seed: 2200 + i });
  }

  const hat = catmull([[452, 38], [600, 140], [716, 186], [718, 194], [600, 199], [470, 206], [330, 214], [248, 214], [246, 206], [310, 140]], true, 4);
  const hatCuts = [];
  // straw ribs fanning from the crown: wide and long toward the lamp, short and sparse on the shadow side
  for (let i = 0; i < 18; i++) {
    const u = i / 17;
    if (hash2d(i, 6, 53) > 0.35 + 0.65 * u) continue;
    const bx = lerp(285, 700, u);
    const by = bx < 470 ? lerp(212, 206, (bx - 248) / 222) : lerp(204, 190, (bx - 470) / 246);
    const f = (0.3 + 0.45 * u) * (0.75 + 0.5 * hash2d(i, 6, 51));
    hatCuts.push(mk('cut', [[bx, by - 7], [lerp(bx, 452, f * 0.5), lerp(by, 40, f * 0.5)], [lerp(bx, 452, f), lerp(by, 40, f)]], lerp(2.2, 5.2, u) * (0.85 + 0.3 * hash2d(i, 6, 52)), { seed: 2400 + i }));
  }
  hatCuts.push(mk('line', [[478, 204], [600, 197], [712, 193]], 2.0, { seed: 2410 }));
  const face = catmull([[548, 206], [596, 206], [606, 236], [604, 250], [616, 264], [641, 288], [631, 297], [627, 303], [633, 311], [624, 317], [630, 323], [623, 333], [628, 351], [606, 364], [570, 356], [550, 318], [546, 262]], true, 4);
  const faceShadow = [[544, 203], [602, 203], [606, 220], [586, 225], [560, 234], [545, 246]];
  const eye = [[584, 254], [594, 249], [606, 253], [598, 260], [588, 260]];
  // stern profile: heavy brow pressing toward the nose, crow's feet, nostril wing, deep fold, set mouth turned down
  const faceBlack = [
    mk('wedge', [[576, 237], [595, 239], [614, 248]], 8, { seed: 2501 }),
    mk('line', [[583, 256], [572, 251]], 2.4, { seed: 2504 }),
    mk('line', [[583, 258], [572, 265]], 2.4, { seed: 2505 }),
    mk('cut', [[630, 283], [623, 291], [628, 297]], 3.6, { seed: 2502 }),
    mk('cut', [[621, 297], [613, 309], [614, 324]], 3.2, { seed: 2506 }),
    mk('wedge', [[632, 313], [620, 315], [607, 318]], 4.6, { seed: 2503 }),
    mk('line', [[608, 318], [603, 324]], 2.6, { seed: 2507 }),
    ...[0, 1, 2, 3, 4].map((k) => mk('cut', [[549, 300 + k * 13], [560, 304 + k * 13], [572 + k * 2, 306 + k * 12]], 3.6 - k * 0.3, { seed: 2510 + k })),
    mk('cut', [[574, 246], [566, 258], [568, 270]], 3, { seed: 2520 }),
  ];
  const earCuts = [
    mk('line', catmull([[566, 266], [558, 262], [552, 274], [553, 288], [560, 296]], false, 4), 3.2, { seed: 2521 }),
    mk('line', [[562, 274], [558, 281], [561, 288]], 2.2, { seed: 2522 }),
  ];
  const beard = catmull([[600, 326], [634, 330], [641, 362], [628, 402], [610, 444], [588, 430], [570, 402], [560, 362], [568, 340], [585, 336]], true, 4);
  const beardCuts = [0, 1, 2, 3, 4, 5].map((k) => {
    const x = 604 + k * 5.5;
    return mk('line', [[x, 336 + k * 2], [x + 2, 372 + k * 3], [x - 6 - k, 408 + k * 4]], 1.9, { seed: 2530 + k });
  });
  const coat = catmull([[548, 360], [470, 398], [430, 452], [398, 540], [372, 640], [738, 640], [714, 524], [692, 452], [662, 400], [626, 378]], true, 4);
  // straw cape: hanging strands on the lamp side only
  const straw = [];
  [430, 482, 534, 586].forEach((y0, r) => {
    const xr = lerp(670, 722, r / 3);
    const xl = xr - 150;
    for (let x = xl + 30; x < xr; x += 9 / density) {
      const u = (x - xl) / (xr - xl);
      if (hash2d(Math.round(x), r, 61) < u * 1.1) {
        const len = 26 + 22 * hash2d(Math.round(x), r, 62);
        const fan = (x - 560) * 0.06;
        straw.push(mk('cut', [[x, y0 + 4], [x + fan * 0.5, y0 + 4 + len * 0.5], [x + fan, y0 + 4 + len]], 2.4 + 1.4 * u, { seed: 2600 + r * 100 + Math.round(x) }));
      }
    }
  });
  return {
    horizon, sea, sky, stars, rays, hat, hatCuts, face, faceShadow, eye, faceBlack, earCuts, beard, beardCuts, coat, straw,
    coatHatch: formHatch(coat, [0.96, -0.28], { rows: 11, gap: 8, w: 6.8, seed: 28, reach: 0.1, fall: 0.075 }),
    hatHatch: formHatch(hat, [0.6, -0.8], { rows: 5, gap: 8, w: 4.4, seed: 29, fall: 0.1 }),
    hatOut: outlineCuts(hat, { seed: 2801 }),
    coatOut: outlineCuts(coat, { seed: 2802 }),
    beardOut: outlineCuts(beard, { seed: 2803, minLen: 30, maxLen: 70 }),
  };
}

function ik2(S, T, l1, l2) {
  const dx = T[0] - S[0], dy = T[1] - S[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(l1 - l2) + 1, l1 + l2 - 1);
  const ang = Math.atan2(dy, dx);
  const A = Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const E = [S[0] + Math.cos(ang + A) * l1, S[1] + Math.sin(ang + A) * l1];
  const W = [S[0] + Math.cos(ang) * d, S[1] + Math.sin(ang) * d];
  return { E, W };
}

function drawShot2(g, a, st, env) {
  const s = env.scenes.s2;
  const lift = st.pose.lift;
  const b = st.pose.breath;
  const S = [650, 416 + b];
  const T = [lerp(772, 812, lift), lerp(480, 318, lift)];
  const { E, W } = ik2(S, T, 118, 112);
  const L = [W[0] + 6, W[1] + 60];

  g.save();
  g.beginPath();
  g.rect(-2000, -2000, 5000, 2000 + s.horizon);
  g.clip();
  fillStrokes(g, [...s.sky, ...s.stars], WHITE);
  g.restore();
  g.save();
  g.beginPath();
  g.rect(-2000, s.horizon, 5000, 3000);
  g.clip();
  fillStrokes(g, s.sea, WHITE, 99, st.boilIdx);
  g.restore();

  // Lamp light: swung with the lamp (twos), flickering on ones like a live flame. Around the flame the wood is cleared
  // to solid white, closed back toward black by broken uncut rings, with wide gouged rays beyond.
  const reach = 0.55 + 0.45 * clamp(lift, 0, 1.1);
  const Rg = 62 + 52 * clamp(lift, 0, 1.1);
  g.beginPath();
  g.arc(L[0], L[1], Rg, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  const ridges = [];
  [0.62, 0.78, 0.93].forEach((f, k) => {
    let a0 = hash2d(k, 4, 41) * TAU;
    for (let j = 0; j < 7; j++) {
      const da = (0.45 + 0.4 * hash2d(k, j, 42)) * (TAU / 7);
      ridges.push(mk('cut', arcPts(L[0], L[1], Rg * f, Rg * f, (a0 * 180) / Math.PI, ((a0 + da) * 180) / Math.PI, 6), 1.8 + k * 1.7, { seed: 2300 + k * 10 + j }));
      a0 += TAU / 7;
    }
  });
  fillStrokes(g, ridges, BLACK);
  g.beginPath();
  s.rays.forEach((ray, i) => {
    const len = ray.len * reach * (0.88 + 0.24 * hash2d(st.frame, i, 77)) * (Math.cos(ray.a) < -0.5 ? 0.4 : 1);
    g.save();
    g.translate(L[0], L[1]);
    g.rotate(ray.a);
    addStroke(g, mk('wedge', [[Rg * 0.85, 0], [Rg * 0.85 + len, 0]], ray.w, { seed: ray.seed }), 1);
    g.restore();
  });
  g.fillStyle = WHITE;
  g.fill();

  // coat, arm, face, beard, hat — black forms each fenced by a continuous white cut, lit side woven with short cuts
  fillPoly(g, s.coat, BLACK);
  fillClipped(g, s.coat, [...s.coatHatch, ...s.straw]);
  fillStrokes(g, s.coatOut, WHITE);

  const n1 = [-(E[1] - S[1]), E[0] - S[0]];
  const n2 = [-(W[1] - E[1]), W[0] - E[0]];
  const nl = (v) => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
  const u1 = nl(n1), u2 = nl(n2), ue = nl([u1[0] + u2[0], u1[1] + u2[1]]);
  const top = [[S[0] - u1[0] * 26, S[1] - u1[1] * 26], [E[0] - ue[0] * 23, E[1] - ue[1] * 23], [W[0] - u2[0] * 17, W[1] - u2[1] * 17]];
  const bot = [[W[0] + u2[0] * 17, W[1] + u2[1] * 17], [E[0] + ue[0] * 23, E[1] + ue[1] * 23], [S[0] + u1[0] * 26, S[1] + u1[1] * 26]];
  fillPoly(g, [...top, ...bot], BLACK);
  const armCuts = [
    ...outlineCuts(top, { closed: false, seed: 2901, minLen: 40, maxLen: 90 }),
    ...outlineCuts(bot, { closed: false, seed: 2902, minLen: 40, maxLen: 90 }),
  ];
  // straw on the lit (upper) side of the forearm, cut along the limb
  for (let k = 0; k < 4; k++) {
    const t0 = 0.2 + k * 0.17;
    const p0 = [lerp(E[0], W[0], t0) - u2[0] * 11, lerp(E[1], W[1], t0) - u2[1] * 11];
    const p1 = [lerp(E[0], W[0], t0 + 0.2) - u2[0] * 6, lerp(E[1], W[1], t0 + 0.2) - u2[1] * 6];
    armCuts.push(mk('cut', [p0, p1], 2.8, { seed: 2910 + k }));
  }
  fillStrokes(g, armCuts, WHITE);

  fillPoly(g, s.face, WHITE);
  fillPoly(g, s.faceShadow, BLACK);
  fillPoly(g, s.eye, BLACK);
  fillStrokes(g, [...s.faceBlack, ...s.earCuts], BLACK);
  fillPoly(g, s.beard, BLACK);
  fillStrokes(g, [...s.beardOut, ...s.beardCuts], WHITE);
  fillPoly(g, s.hat, BLACK);
  fillClipped(g, s.hat, [...s.hatHatch, ...s.hatCuts]);
  fillStrokes(g, s.hatOut, WHITE);

  // hand: skin cut white, knuckles left black
  const hand = catmull([[W[0] - 15, W[1] - 11], [W[0] + 3, W[1] - 18], [W[0] + 17, W[1] - 10], [W[0] + 19, W[1] + 4], [W[0] + 11, W[1] + 16], [W[0] - 5, W[1] + 17], [W[0] - 16, W[1] + 7]], true, 4);
  fillPoly(g, hand, WHITE);
  fillStrokes(g, [
    mk('line', [[W[0] + 3, W[1] - 7], [W[0] + 16, W[1] - 4]], 2.2, { seed: 2950 }),
    mk('line', [[W[0] + 3, W[1] + 1], [W[0] + 17, W[1] + 4]], 2.2, { seed: 2951 }),
    mk('line', [[W[0] + 2, W[1] + 9], [W[0] + 13, W[1] + 12]], 2.0, { seed: 2952 }),
    mk('line', [[W[0] - 12, W[1] - 2], [W[0] - 4, W[1] + 6]], 2.0, { seed: 2953 }),
  ], BLACK);
  fillStrokes(g, [mk('line', [[W[0] + 4, W[1] + 16], [L[0], L[1] - 40]], 1.8, { seed: 2960 })], WHITE);

  // the paper lamp: white body, black ribs wrapping the sphere, black caps
  g.beginPath();
  g.ellipse(L[0], L[1], 27, 34, 0, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  fillStrokes(g, [-17, 0, 17].map((dy, k) => mk('line', arcPts(L[0], L[1] + dy, 27 * Math.sqrt(1 - (dy / 34) ** 2) - 1, 4, 180, 0, 10), 2.6, { seed: 2970 + k })), BLACK);
  g.fillStyle = BLACK;
  g.fillRect(L[0] - 15, L[1] - 41, 30, 9);
  g.fillRect(L[0] - 12, L[1] + 31, 24, 8);
  fillStrokes(g, [0, 1, 2].map((k) => mk('line', [[L[0] - 5 + k * 5, L[1] + 40], [L[0] - 6 + k * 6, L[1] + 62]], 1.8, { seed: 2980 + k })), WHITE);

  if (a) accentDisc(a, L[0], L[1], Rg * 0.8, st.accent);
}

// ---------------------------------------------------------------- shot 3: Kun rises under the boat

function buildShot3(density) {
  const surface = 140;
  const boat = buildSmallBoat(41);
  const lamp = [470 + 40, surface + 6 - 83];
  const beams = [];
  for (let i = 0; i < 15; i++) {
    const a = ((60 + (60 * i) / 14 + 2.5 * (hash2d(i, 8, 1) - 0.5)) * Math.PI) / 180;
    const r0 = (surface + 6 - lamp[1]) / Math.sin(a);
    const len = 420 + 300 * hash2d(i, 8, 2);
    beams.push(mk(i % 2 ? 'cut' : 'wedge', [[lamp[0] + Math.cos(a) * r0, lamp[1] + Math.sin(a) * r0], [lamp[0] + Math.cos(a) * (r0 + len), lamp[1] + Math.sin(a) * (r0 + len)]], i % 2 ? 8 : 38 + 20 * hash2d(i, 8, 3), { seed: 3100 + i }));
  }
  const surf = [];
  let x = -10;
  let j = 0;
  while (x < IMAGE_RECT.w + 10) {
    const len = 30 + 90 * hash2d(j, 9, 1);
    const near = 1 - clamp(Math.abs(x - 470) / 500, 0, 1);
    surf.push(mk('cut', [[x, surface + 2], [x + len * 0.5, surface], [x + len, surface + 2.5]], 2.6 + 9 * near, { seed: 3200 + j, boil: 2 }));
    surf.push(mk('cut', [[x + 10, surface + 9], [x + len * 0.7, surface + 8]], 1.6 + 1.2 * near, { seed: 3300 + j, boil: 2 }));
    x += len + 4 + 14 * hash2d(j, 9, 2);
    j++;
  }
  const currents = buildSea({ y0: surface + 30, y1: IMAGE_RECT.h, density, seed: 37, keepFar: 0.45, keepNear: 0.4 });
  const stars = buildStars(20, 14, 1216, surface - 30, 16, 33);
  const sky = glowSweeps({ horizon: surface, cx: 510, rows: 7, wMax: 13, seed: 34 });

  // Kun, head to the left, in fish-local space.
  const topC = [[-440, 12], [-432, -24], [-404, -66], [-350, -108], [-262, -140], [-140, -154], [0, -144], [130, -116], [248, -80], [338, -52], [392, -40]];
  const botC = [[392, 32], [338, 44], [248, 72], [130, 106], [0, 128], [-140, 132], [-262, 114], [-350, 84], [-404, 54], [-432, 32]];
  const body = catmull([...topC, ...botC], true, 5);
  const topS = catmull(topC, false, 6);
  const botS = catmull([...botC].reverse(), false, 6);
  const yAt = (curve, xx) => {
    for (let i = 1; i < curve.length; i++) {
      const a0 = curve[i - 1], a1 = curve[i];
      if ((a0[0] - xx) * (a1[0] - xx) <= 0) return lerp(a0[1], a1[1], (xx - a0[0]) / ((a1[0] - a0[0]) || 1));
    }
    return curve[curve.length - 1][1];
  };
  // lamp light from above: bundles of cuts along the back; the belly stays uncut black
  const bodyCuts = formHatch(body, [-0.25, -0.97], { rows: 12, gap: 10, w: 7, seed: 34, reach: 0.05, fall: 0.065 });
  // scales: overlapping arcs open toward the head, wide on the lit back, gone on the dark belly
  const step = 24 / density;
  let col = 0;
  for (let xx = -228; xx < 340; xx += step, col++) {
    const yt = yAt(topS, xx), yb = yAt(botS, xx);
    for (let v = 0.22; v < 0.6; v += 0.085) {
      const vn = (v - 0.22) / 0.38;
      const keep = 1 - vn * 0.75 - (xx > 260 ? 0.3 : 0);
      if (hash2d(col, Math.round(v * 100), 71) > keep) continue;
      const cx = xx + (Math.round(v / 0.085) % 2 ? step * 0.5 : 0);
      const cy = lerp(yt, yb, v);
      const sz = 1 - 0.3 * vn;
      bodyCuts.push(mk('cut', [[cx - 5 * sz, cy - 11 * sz], [cx + 4 * sz, cy - 6 * sz], [cx + 7 * sz, cy], [cx + 4 * sz, cy + 6 * sz], [cx - 5 * sz, cy + 11 * sz]], lerp(3.8, 1.7, vn), { seed: 3500 + col * 10 + Math.round(v * 20) }));
    }
  }
  // dotted lateral line
  for (let xx = -250; xx < 370; xx += 26) {
    const ym = lerp(yAt(topS, xx), yAt(botS, xx), 0.52);
    bodyCuts.push(mk('line', [[xx, ym], [xx + 16, ym + 0.8]], 1.9, { seed: 3700 + xx }));
  }
  bodyCuts.push(mk('cut', [[-262, -104], [-286, -50], [-290, 10], [-272, 70]], 5, { seed: 3801 }));
  bodyCuts.push(mk('cut', [[-246, -96], [-268, -44], [-270, 12], [-254, 62]], 2.8, { seed: 3802 }));
  bodyCuts.push(mk('line', [[-436, 15], [-404, 26], [-382, 20]], 2.4, { seed: 3803 }));
  const tail = catmull([[-6, -40], [60, -86], [132, -150], [118, -78], [92, -6], [120, 78], [132, 142], [60, 80], [-6, 34]], true, 4);
  const tailRays = [];
  for (let i = 0; i < 9; i++) {
    const tip = i < 4 ? [lerp(70, 124, i / 3), lerp(-70, -140, i / 3)] : i > 4 ? [lerp(70, 124, (i - 5) / 3), lerp(64, 132, (i - 5) / 3)] : [86, -2];
    tailRays.push(mk('line', [[8, lerp(-24, 22, i / 8)], [tip[0] * 0.5 + 4, tip[1] * 0.5], [tip[0] - 6, tip[1] * 0.93]], 1.9, { seed: 3900 + i }));
  }
  const dorsal = catmull([[-96, -146], [-44, -212], [40, -238], [112, -214], [150, -124]], true, 4);
  const dorsalRays = [];
  for (let i = 0; i < 8; i++) {
    const bx = lerp(-80, 140, i / 7);
    const tip = [lerp(-50, 130, i / 7), lerp(-205, -150, Math.abs(i / 7 - 0.3) * 1.3) - 20];
    dorsalRays.push(mk('line', [[bx, -140], [tip[0], tip[1]]], 1.9, { seed: 4000 + i }));
  }
  const pec = catmull([[0, 0], [-22, 30], [26, 112], [86, 122], [72, 70], [42, 10]], true, 4);
  const pecRays = [0, 1, 2, 3, 4].map((i) => mk('line', [[6, 8], [lerp(10, 80, i / 4), lerp(102, 112, i / 4)]], 1.8, { seed: 4100 + i }));
  // water torn open by the surge: wide gouges streaming back off the flanks, and a bow wave at the snout
  const wake = [];
  const flank = [...topS, ...botS].filter(([px]) => px < 250);
  for (let i = 0; i < 32; i++) {
    const [px, py] = flank[Math.floor(hash2d(i, 12, 1) * flank.length)];
    const side = py < 0 ? -1 : 1;
    const len = 90 + 210 * hash2d(i, 12, 2);
    const x0 = px + 4, y0 = py + side * (12 + 10 * hash2d(i, 12, 4));
    wake.push(mk('wedge', [[x0, y0], [x0 + len * 0.5, y0 + side * len * 0.05], [x0 + len, y0 + side * len * 0.15]], 12 + 18 * hash2d(i, 12, 3), { seed: 3150 + i }));
  }
  for (let i = 0; i < 7; i++) {
    const ang = ((150 + (70 * i) / 6) * Math.PI) / 180;
    const sx = -440 + Math.cos(ang) * 18, sy = 12 + Math.sin(ang) * 18;
    const len = 60 + 90 * hash2d(i, 13, 1);
    wake.push(mk('wedge', [[sx, sy], [sx + Math.cos(ang) * len, sy + Math.sin(ang) * len]], 12 + 10 * hash2d(i, 13, 2), { seed: 3180 + i }));
  }
  return {
    surface, boat, lamp, beams, surf, currents, stars, sky, body, bodyCuts, tail, tailRays, dorsal, dorsalRays, pec, pecRays, wake,
    bodyOut: outlineCuts(body, { seed: 4201, minLen: 60, maxLen: 150 }),
    tailOut: outlineCuts(tail, { seed: 4202 }),
    dorsalOut: outlineCuts(dorsal, { seed: 4203 }),
    pecOut: outlineCuts(pec, { seed: 4204, minLen: 30, maxLen: 70 }),
  };
}

function drawShot3(g, a, st, env) {
  const s = env.scenes.s3;
  g.save();
  g.beginPath();
  g.rect(-2000, -2000, 5000, 2000 + s.surface);
  g.clip();
  fillStrokes(g, [...s.stars, ...s.sky], WHITE);
  g.restore();
  g.save();
  g.beginPath();
  g.rect(-2000, s.surface, 5000, 3000);
  g.clip();
  fillStrokes(g, s.beams, WHITE);
  fillStrokes(g, s.currents, WHITE, 99, st.boilIdx);
  g.restore();
  fillStrokes(g, s.surf, WHITE, 99, st.boilIdx);
  drawSmallBoat(g, a, s.boat, 470, s.surface + 6, 1.0, st);
  if (a) {
    a.save();
    a.beginPath();
    a.moveTo(s.lamp[0], s.lamp[1]);
    a.lineTo(s.lamp[0] - 330, IMAGE_RECT.h + 200);
    a.lineTo(s.lamp[0] + 330, IMAGE_RECT.h + 200);
    a.closePath();
    a.clip();
    accentDisc(a, s.lamp[0], s.lamp[1], 230, st.accent);
    a.restore();
  }

  // Kun: fins behind, body, cuts, eye, front fin
  const p = st.pose;
  g.save();
  g.translate(p.fishX, p.fishY);
  g.rotate(p.fishTilt);
  fillStrokes(g, s.wake, WHITE);
  g.save();
  g.translate(392, -4);
  g.rotate(p.fishTail);
  fillPoly(g, s.tail, BLACK);
  fillStrokes(g, [...s.tailOut, ...s.tailRays], WHITE);
  g.restore();
  fillPoly(g, s.dorsal, BLACK);
  fillStrokes(g, [...s.dorsalOut, ...s.dorsalRays], WHITE);
  fillPoly(g, s.body, BLACK);
  fillStrokes(g, s.bodyOut, WHITE);
  g.save();
  g.beginPath();
  pathPoly(g, s.body);
  g.clip();
  fillStrokes(g, s.bodyCuts, WHITE);
  g.restore();
  g.beginPath();
  g.arc(-345, -30, 23, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  g.beginPath();
  g.arc(-342, -29, 13.5, 0, TAU);
  g.fillStyle = BLACK;
  g.fill();
  g.beginPath();
  g.arc(-347, -34, 3.6, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  g.save();
  g.translate(-215, 70);
  g.rotate(0.15 * Math.sin(st.ts * 7));
  fillPoly(g, s.pec, BLACK);
  fillStrokes(g, [...s.pecOut, ...s.pecRays], WHITE);
  g.restore();
  g.restore();

  // bubbles drift up on ones from the mouth once it has surged
  const rise = clamp((st.t - 6.45) / 1.5, 0, 1);
  if (rise > 0) {
    const c = Math.cos(p.fishTilt), sn = Math.sin(p.fishTilt);
    const mx = p.fishX + c * -430 - sn * 18, my = p.fishY + sn * -430 + c * 18;
    const list = [];
    for (let i = 0; i < 12; i++) {
      const age = (st.t - 6.45 - i * 0.09);
      if (age <= 0) continue;
      const bx = mx - 20 + 40 * hash2d(i, 5, 1) + Math.sin(age * 6 + i) * 6;
      const by = my - age * (90 + 60 * hash2d(i, 5, 2));
      if (by < s.surface + 6) continue;
      const r = 2.5 + 3.5 * hash2d(i, 5, 3);
      list.push(mk('line', arcPts(bx, by, r, r, 200, 520, 30), 1.8, { seed: 4300 + i }));
    }
    fillStrokes(g, list, WHITE);
  }
}

// ---------------------------------------------------------------- shot 4: the fish became a bird

function buildShot4(density) {
  const horizon = 455;
  const moon = buildMoon({
    x: 850, y: 222, r: 150, horizon, density, seed: 17, span: 250, minW: 3.2, step: 1.45,
    rays: [{ a: -20, len: 150, w: 24 }, { a: -60, len: 110, w: 18 }, { a: -124, len: 120, w: 20 }, { a: -160, len: 170, w: 26 }, { a: 10, len: 150, w: 20 }, { a: 172, len: 140, w: 16 }],
  });
  const sea = buildSea({ y0: horizon, y1: IMAGE_RECT.h, glitter: [{ x: 850, w0: 40, w1: 170 }, { x: 600, w0: 10, w1: 34 }], density, seed: 47 });
  const stars = buildStars(20, 14, 1216, horizon - 60, 30, 49, -1, (x, y) => Math.hypot(x - 850, y - 222) < 470 || (x < 600 && y > 200));
  const sky = [
    // the glow stops short of the title block so the block sinks into the night instead of reading as a pasted box
    ...glowSweeps({ horizon, cx: 850, x0: 480, rows: 11, wMax: 18, seed: 51 }),
    ...glowSweeps({ horizon: 118, cx: 240, x0: -20, x1: 600, rows: 4, wMax: 10, seed: 52 }),
  ];
  const boat = buildSmallBoat(61);
  // Peng: back-lit by the moon, so only its rims and feather splits are cut.
  const wing = [[0, 0], [-96, -62], [-206, -120], [-306, -152], [-374, -162], [-352, -142], [-366, -128], [-338, -116], [-350, -100], [-318, -92], [-326, -74], [-292, -70], [-282, -50], [-246, -48], [-236, -28], [-198, -26], [-186, -8], [-150, -6], [-138, 10], [-100, 12], [-86, 30], [-50, 30], [-34, 48], [0, 46]];
  const wingCuts = [];
  const tips = [[-374, -162], [-366, -128], [-350, -100], [-326, -74], [-282, -50], [-236, -28], [-186, -8], [-138, 10], [-86, 30]];
  tips.forEach((tp, i) => {
    const root = [lerp(-150, -40, i / 8), lerp(-96, -18, i / 8)];
    wingCuts.push(mk('cut', [[lerp(root[0], tp[0], 0.25), lerp(root[1], tp[1], 0.25)], [lerp(root[0], tp[0], 0.65), lerp(root[1], tp[1], 0.65) - 2], [tp[0] + 6, tp[1] - 4]], i < 4 ? 4.2 : 3.2, { seed: 4400 + i }));
  });
  for (let k = 0; k < 9; k++) {
    const u = 0.12 + k * 0.095;
    const p0 = [lerp(-10, -330, u), lerp(-8, -150, u) + 9];
    wingCuts.push(mk('cut', [p0, [p0[0] - 34, p0[1] - 15]], 2.4, { seed: 4450 + k }));
  }
  const body = catmull([[-20, -70], [-38, -20], [-34, 40], [-18, 88], [0, 104], [18, 88], [34, 40], [38, -20], [20, -70]], true, 4);
  const head = catmull([[-22, -86], [-50, -96], [-20, -104], [0, -118], [20, -108], [24, -86], [12, -70], [-12, -70]], true, 4);
  const tail = catmull([[-14, 84], [-60, 172], [-22, 160], [0, 186], [22, 160], [60, 172], [14, 84]], true, 3);
  const bodyCuts = [
    mk('cut', [[24, -60], [32, -18], [30, 30], [16, 80]], 3.4, { seed: 4501 }),
    mk('cut', [[14, 92], [30, 140], [50, 166]], 2.6, { seed: 4502 }),
    mk('cut', [[-6, 100], [-18, 150], [-40, 168]], 2.2, { seed: 4503 }),
    mk('line', [[-46, -96], [-26, -94]], 1.6, { seed: 4504 }),
  ];
  const crown = [];
  for (let i = 0; i < 11; i++) {
    const ang = ((-160 + (140 * i) / 10) * Math.PI) / 180;
    crown.push({ a: ang, len: 50 + 90 * hash2d(i, 7, 1) * (1 - Math.abs(i - 5) / 7), w: 8 + 4 * hash2d(i, 7, 2), seed: 4600 + i });
  }
  return {
    horizon, moon, sea, stars, sky, boat, wing, wingCuts, body, head, tail, bodyCuts, crown,
    wingHatch: formHatch(wing, [0.15, -0.99], { rows: 3, gap: 7, w: 3.8, seed: 44 }),
    bodyHatch: formHatch(body, [0, -1], { rows: 3, gap: 7, w: 3.4, seed: 45 }),
    wingOut: outlineCuts(wing, { seed: 4701, minLen: 35, maxLen: 90 }),
    bodyOut: outlineCuts(body, { seed: 4702 }),
    headOut: outlineCuts(head, { seed: 4703, minLen: 25, maxLen: 60 }),
    tailOut: outlineCuts(tail, { seed: 4704 }),
  };
}

function drawShot4(g, a, st, env) {
  const s = env.scenes.s4;
  const tC = st.carveT;
  const h = s.horizon;
  g.save();
  g.beginPath();
  g.rect(-2000, -2000, 5000, 2000 + h);
  g.clip();
  fillStrokes(g, [...s.moon.rings, ...s.moon.rays, ...s.sky, ...s.stars], WHITE);
  g.restore();
  drawMoonDisc(g, s.moon, 99);
  g.save();
  g.beginPath();
  g.rect(-2000, h, 5000, 3000);
  g.clip();
  fillStrokes(g, s.sea, WHITE, 99, st.boilIdx);
  g.restore();

  // splash crown where the fish left the sea (on twos) and the falling drops (on ones)
  const sp = st.pose.splash;
  g.beginPath();
  s.crown.forEach((c) => {
    g.save();
    g.translate(850, h + 3);
    g.rotate(c.a);
    addStroke(g, mk('wedge', [[0, 0], [Math.max(6, c.len * (1 - (0.65 * clamp(st.ts - 8.0, 0, 1.5)) / 1.5)), 0]], c.w, { seed: c.seed }), 1);
    g.restore();
  });
  g.fillStyle = WHITE;
  g.fill();
  g.beginPath();
  for (let i = 0; i < 30; i++) {
    const age = 0.15 + sp * 1.6;
    const ang = (-90 + (hash2d(i, 3, 1) - 0.5) * 120) * (Math.PI / 180);
    const v = 160 + 260 * hash2d(i, 3, 2);
    const x = 850 + (hash2d(i, 3, 3) - 0.5) * 60 + Math.cos(ang) * v * age;
    const y = h - 4 + Math.sin(ang) * v * age + 0.5 * 560 * age * age;
    if (y > h + 6) continue;
    const r = 2 + 2.6 * hash2d(i, 3, 4);
    g.moveTo(x + r, y);
    g.ellipse(x, y, r, r * 1.25, 0, 0, TAU);
  }
  g.fillStyle = WHITE;
  g.fill();

  drawSmallBoat(g, a, s.boat, 560, h + 10, 1.0, st);

  // Peng over the moon: black on white where it crosses the disc, hairline-fenced where it crosses the night
  const wingA = st.pose.wing;
  g.save();
  g.translate(850, 262 + st.pose.birdBob);
  g.scale(0.82, 0.82);
  for (const side of [-1, 1]) {
    g.save();
    g.translate(side * 24, -28);
    g.scale(-side, 1);
    g.rotate(wingA);
    fillPoly(g, s.wing, BLACK);
    fillClipped(g, s.wing, s.wingHatch);
    fillStrokes(g, [...s.wingOut, ...s.wingCuts], WHITE);
    g.restore();
  }
  fillPoly(g, s.tail, BLACK);
  fillPoly(g, s.body, BLACK);
  fillPoly(g, s.head, BLACK);
  fillClipped(g, s.body, s.bodyHatch);
  fillStrokes(g, [...s.tailOut, ...s.bodyOut, ...s.headOut, ...s.bodyCuts], WHITE);
  g.beginPath();
  g.arc(-8, -96, 4.2, 0, TAU);
  g.fillStyle = WHITE;
  g.fill();
  g.beginPath();
  g.arc(-8.6, -96, 1.8, 0, TAU);
  g.fillStyle = BLACK;
  g.fill();
  g.restore();

  // title block: cut into a black field, letter by letter, readable now that it is printed
  fillPoly(g, env.scenes.cart4, BLACK);
  const rv = (i, base) => titleCarve(i, base, tC);
  g.save();
  const zp = rv(0, 0.05);
  if (zp > 0) {
    g.beginPath();
    g.rect(30, 236, 220, 78 * Math.max(zp, rv(1, 0.05)));
    g.clip();
    g.font = '400 64px "MaShanZheng"';
    g.textBaseline = 'alphabetic';
    g.fillStyle = WHITE;
    g.fillText('北冥', 48, 300);
  }
  g.restore();
  drawSerifText(g, 'BEIMING', 48, 398, 70, { mode: 'carve', color: WHITE, reveal: (i) => rv(i, 0.12) });
}

/** Carving progress of title letter i in the last shot (tC = seconds since the shot began); done by tC ≈ 0.8. */
export function titleCarve(i, base, tC) {
  return clamp((tC - (base + i * 0.07 + 0.04 * hash2d(i, 4, 911))) / (0.1 + 0.1 * hash2d(i, 4, 912)), 0, 1);
}

// ---------------------------------------------------------------- print pass

function buildEdgePoly() {
  const { x, y, w, h } = IMAGE_RECT;
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const pts = [];
  let seed = 0;
  for (let e = 0; e < 4; e++) {
    const a = corners[e], b = corners[(e + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
    const nx = uy, ny = -ux;
    let d = 0;
    let bite = 0;
    let depth = 0;
    while (d < len) {
      seed++;
      let off = (hash2d(seed, e, 4402) - 0.62) * 3.4;
      if (bite > 0) {
        off -= depth;
        bite--;
      } else if (hash2d(seed, e, 4401) < 0.045) {
        bite = 1 + Math.floor(hash2d(seed, e, 4404) * 3);
        depth = 2.5 + 5 * hash2d(seed, e, 4405);
      }
      pts.push([a[0] + ux * d + nx * off, a[1] + uy * d + ny * off]);
      d += 4 + 8 * hash2d(seed, e, 4403);
    }
  }
  return pts;
}

const EDGE_POLY = buildEdgePoly();

/** Scanline-rasterize the chewed image edge into a W×H inside mask (pure JS, Node and browser alike). */
function rasterizeInside(W, H, jx = 0, jy = 0) {
  const sx = W / DESIGN_W, sy = H / DESIGN_H;
  const poly = EDGE_POLY.map(([x, y]) => [(x + jx) * sx, (y + jy) * sy]);
  const mask = new Uint8Array(W * H);
  const xs = [];
  for (let y = 0; y < H; y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if ((a[1] <= yc && b[1] > yc) || (b[1] <= yc && a[1] > yc)) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(W - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = x0; x <= x1; x++) mask[y * W + x] = 1;
    }
  }
  return mask;
}

/** Paper, ink, edge-threshold, speck and accent-grain textures, padded so each print can shift them. */
function buildPrintTextures(W, H, p) {
  const TW = W + PAD, TH = H + PAD;
  const k = H / DESIGN_H;
  const paperC = parseHexColor(p.paperColor, [239, 230, 208]);
  const inkC = parseHexColor(p.inkColor, [22, 19, 17]);
  const paper = new Uint8Array(TW * TH * 3);
  const ink = new Uint8Array(TW * TH * 3);
  const thr = new Uint8Array(TW * TH);
  const speck = new Uint8Array(TW * TH);
  const agrain = new Uint8Array(TW * TH);
  for (let y = 0; y < TH; y++) {
    const dy = y / k;
    for (let x = 0; x < TW; x++) {
      const dx = x / k;
      const j = y * TW + x;
      const big = valueNoise2d(dx * 0.006, dy * 0.009, 301) - 0.5;
      const fib = paperGrain(dx, dy, { scale: 0.32, fiber: 0.6, seed: 303 });
      const pv = big * 9 + fib * 5;
      paper[j * 3] = clamp(Math.round(paperC[0] + pv), 0, 255);
      paper[j * 3 + 1] = clamp(Math.round(paperC[1] + pv * 0.96), 0, 255);
      paper[j * 3 + 2] = clamp(Math.round(paperC[2] + pv * 0.88), 0, 255);
      // ink: uneven pressure plus faint horizontal wood-grain filaments
      const grain = valueNoise2d(dx * 0.011, dy * 0.85, 305);
      const press = valueNoise2d(dx * 0.03, dy * 0.045, 307) - 0.5;
      const fil = grain > 0.74 ? (grain - 0.74) * 62 : 0;
      const iv = press * 9 + fil + (hash2d(x, y, 309) - 0.5) * 4;
      ink[j * 3] = clamp(Math.round(inkC[0] + iv), 0, 255);
      ink[j * 3 + 1] = clamp(Math.round(inkC[1] + iv * 0.95), 0, 255);
      ink[j * 3 + 2] = clamp(Math.round(inkC[2] + iv * 0.9), 0, 255);
      thr[j] = clamp(Math.round(128 + (valueNoise2d(dx * 0.75, dy * 0.75, 311) - 0.5) * 64 + (hash2d(x, y, 313) - 0.5) * 22), 60, 196);
      const cx = Math.floor(dx / 2), cy = Math.floor(dy / 2);
      if (hash2d(cx, cy, 315) > 0.99855 || (grain > 0.86 && hash2d(Math.floor(dx), Math.floor(dy), 317) > 0.985)) speck[j] = 1;
      else if (hash2d(cx, cy, 319) > 0.99935 || hash2d(Math.floor(dx / 3), Math.floor(dy / 3), 321) > 0.99975) speck[j] = 2;
      agrain[j] = clamp(Math.round(255 * (0.5 * valueNoise2d(dx * 0.08, dy * 0.08, 323) + 0.3 * valueNoise2d(dx * 0.5, dy * 0.5, 327) + 0.32 * hash2d(x, y, 325) - 0.04)), 0, 255);
    }
  }
  return { W, H, TW, paper, ink, thr, speck, agrain, inside: rasterizeInside(W, H), accentC: parseHexColor(p.accentColor, [226, 98, 42]) };
}

/**
 * Bi-level print: plate luminance → ink or paper (ragged threshold), white specks only on ink, ink specks only on
 * paper, and one accent pressed from a second, slightly misregistered block that only shows where the paper is bare.
 */
function printify(T, lum, acc, out, st, p) {
  const { W, H, TW, paper, ink, thr, speck, agrain, inside, accentC } = T;
  const pi = st.printIdx ?? 0;
  const oxT = (pi * 29 + 7) % PAD, oyT = (pi * 17 + 3) % PAD;
  const k = H / DESIGN_H;
  const rox = Math.round(p.registerOffsetPx * 0.8 * k), roy = Math.round(p.registerOffsetPx * 0.6 * k);
  for (let y = 0; y < H; y++) {
    const trow = (y + oyT) * TW + oxT;
    const ys = Math.max(0, y - roy) * W;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const j = trow + x;
      const o = i * 4;
      let src;
      let isPaper = false;
      if (lum[i] < thr[j]) {
        src = speck[j] === 1 && inside[i] ? paper : ink;
        isPaper = src === paper;
      } else if (speck[j] === 2 && inside[i]) {
        src = ink;
      } else {
        src = paper;
        isPaper = true;
      }
      let r = src[j * 3], gg = src[j * 3 + 1], b = src[j * 3 + 2];
      if (acc && isPaper && inside[i] && acc[i] > agrain[j] && lum[ys + Math.max(0, x - rox)] >= thr[j]) {
        r = (r * accentC[0]) / 255;
        gg = (gg * accentC[1]) / 255;
        b = (b * accentC[2]) / 255;
      }
      out[o] = r;
      out[o + 1] = gg;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
  return out;
}

function makeOffscreenCanvas(g, w, h) {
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

// ---------------------------------------------------------------- card entry

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let env = null;
  let texKey = '';
  let tex = null;

  function textures(W, H, p) {
    const key = `${W}x${H}:${p.paperColor}:${p.inkColor}:${p.accentColor}`;
    if (key !== texKey) {
      tex = buildPrintTextures(W, H, p);
      texKey = key;
    }
    return tex;
  }

  function ensureEnv(g, W, H, p) {
    if (env && env.W === W && env.H === H && env.density === p.cutDensity) return env;
    const mkC = () => {
      const c = makeOffscreenCanvas(g, W, H);
      return { c, g: c.getContext('2d', { willReadFrequently: true }) };
    };
    const acc = mkC();
    const back = mkC();
    const sheet = mkC();
    const scenes = {
      s1: buildShot1(p.cutDensity),
      s2: buildShot2(p.cutDensity),
      s3: buildShot3(p.cutDensity),
      s4: buildShot4(p.cutDensity),
      cart1: ragged(26, 34, 470, 132, 5101, 3),
      cart4: ragged(28, 224, 456, 436, 5103, 3.5),
    };
    env = { W, H, density: p.cutDensity, acc, back, sheet, scenes };
    return env;
  }

  const SHOT_DRAW = [drawShot1, drawShot2, drawShot3, drawShot4];

  function drawPrint(g, st, shotIdx, { caption, cam, jolt, printIdx, carveT }) {
    const { W, H } = env;
    const p = st.params ?? params;
    const sx = W / DESIGN_W, sy = H / DESIGN_H;
    const a = env.acc.g;
    a.setTransform(1, 0, 0, 1, 0, 0);
    a.fillStyle = BLACK;
    a.fillRect(0, 0, W, H);
    g.save();
    g.setTransform(sx, 0, 0, sy, 0, 0);
    g.fillStyle = WHITE;
    g.fillRect(0, 0, DESIGN_W, DESIGN_H);
    g.save();
    g.translate(jolt[0], jolt[1]);
    g.beginPath();
    pathPoly(g, EDGE_POLY);
    g.clip();
    g.fillStyle = BLACK;
    g.fillRect(0, 0, DESIGN_W, DESIGN_H);
    const camT = (c) => {
      c.translate(IMAGE_RECT.x, IMAGE_RECT.y);
      c.translate(IMAGE_RECT.w / 2, IMAGE_RECT.h / 2);
      c.scale(cam.s, cam.s);
      c.translate(-cam.cx, -cam.cy);
    };
    camT(g);
    a.save();
    a.setTransform(sx, 0, 0, sy, 0, 0);
    a.translate(jolt[0], jolt[1]);
    camT(a);
    const shotState = { ...st, carveT: carveT ?? st.carveT };
    SHOT_DRAW[shotIdx].call(env, g, a, shotState, env);
    a.restore();
    g.restore();
    if (caption) {
      const capH = Math.round(DESIGN_H * 0.04);
      drawSerifText(g, caption, DESIGN_W / 2, IMAGE_RECT.y + IMAGE_RECT.h + (DESIGN_H - IMAGE_RECT.y - IMAGE_RECT.h + capH) / 2, capH, { align: 'center' });
    }
    g.restore();

    const img = g.getImageData(0, 0, W, H);
    const accImg = a.getImageData(0, 0, W, H).data;
    const n = W * H;
    const lum = new Uint8Array(n);
    const acc = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      lum[i] = img.data[i * 4];
      acc[i] = accImg[i * 4] * 0.74;
    }
    printify(textures(W, H, p), lum, acc, img.data, { printIdx }, p);
    g.putImageData(img, 0, 0);
  }

  /** Back of the laid sheet: bare paper with the wet ink showing through as a sparse fibre stipple, never a grey wash. */
  function ghostSheet(p) {
    const { W, H } = env;
    const T = textures(W, H, p);
    const back = env.back.g.getImageData(0, 0, W, H).data;
    const img = env.sheet.g.createImageData(W, H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const j = (y + 11) * T.TW + x + 5, o = (y * W + x) * 4;
        const bleed = back[o] < 110 && hash2d(x, y, 331) < 0.34;
        const f = bleed ? 0.83 : 1;
        img.data[o] = T.paper[j * 3] * f;
        img.data[o + 1] = T.paper[j * 3 + 1] * f;
        img.data[o + 2] = T.paper[j * 3 + 2] * f;
        img.data[o + 3] = 255;
      }
    }
    env.sheet.g.putImageData(img, 0, 0);
    return env.sheet.c;
  }

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    ensureEnv(g, W, H, p);
    const tr = st.transition;
    if (!tr) {
      drawPrint(g, st, st.shot, { caption: st.caption, cam: st.camera, jolt: st.jolt, printIdx: st.printIdx });
      return;
    }
    // Paper laid on the inked block, then peeled toward the lens; its back shows the image faintly reversed.
    const B = env.back;
    drawPrint(B.g, st, 0, { caption: null, cam: st.fromCamera, jolt: [0, 0], printIdx: 0, carveT: 9 });
    const sheet = ghostSheet(p);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (tr.phase === 'drop') {
      g.drawImage(B.c, 0, 0);
      const yCover = H * clamp(tr.q, 0, 1);
      g.save();
      g.beginPath();
      g.rect(0, 0, W, yCover);
      g.clip();
      g.drawImage(sheet, 0, 0);
      g.restore();
      g.fillStyle = BLACK;
      g.fillRect(0, yCover - 1.5, W, 2);
      g.restore();
      return;
    }
    g.restore();
    drawPrint(g, st, 1, { caption: null, cam: st.camera, jolt: [0, 0], printIdx: 1 });
    const q = clamp(tr.q, 0, 1);
    const diag = Math.hypot(W, H);
    const m = [-W / diag, -H / diag];
    const C = [W, H];
    const d = q * diag * 1.06;
    const kFold = lerp(0.82, 0.55, q);
    const dot = (pt) => (pt[0] - C[0]) * m[0] + (pt[1] - C[1]) * m[1];
    const rect = [[0, 0], [W, 0], [W, H], [0, H]];
    const clipHalf = (poly, keepBelow) => {
      const res = [];
      for (let i = 0; i < poly.length; i++) {
        const P = poly[i], Q = poly[(i + 1) % poly.length];
        const dp = dot(P) - d, dq = dot(Q) - d;
        const inP = keepBelow ? dp < 0 : dp >= 0;
        const inQ = keepBelow ? dq < 0 : dq >= 0;
        if (inP) res.push(P);
        if (inP !== inQ) {
          const u = dp / (dp - dq);
          res.push([P[0] + (Q[0] - P[0]) * u, P[1] + (Q[1] - P[1]) * u]);
        }
      }
      return res;
    };
    const flat = clipHalf(rect, false);
    const peeled = clipHalf(rect, true);
    // affine: reflect across the fold, then foreshorten toward the fold as the sheet lifts at the lens
    const mm = [[m[0] * m[0], m[0] * m[1]], [m[0] * m[1], m[1] * m[1]]];
    const c0 = m[0] * C[0] + m[1] * C[1] + d;
    const Rm = [[1 - 2 * mm[0][0], -2 * mm[0][1]], [-2 * mm[1][0], 1 - 2 * mm[1][1]]];
    const Rb = [2 * c0 * m[0], 2 * c0 * m[1]];
    const Km = [[1 - (1 - kFold) * mm[0][0], -(1 - kFold) * mm[0][1]], [-(1 - kFold) * mm[1][0], 1 - (1 - kFold) * mm[1][1]]];
    const Kb = [(1 - kFold) * c0 * m[0], (1 - kFold) * c0 * m[1]];
    const M = [
      [Km[0][0] * Rm[0][0] + Km[0][1] * Rm[1][0], Km[0][0] * Rm[0][1] + Km[0][1] * Rm[1][1]],
      [Km[1][0] * Rm[0][0] + Km[1][1] * Rm[1][0], Km[1][0] * Rm[0][1] + Km[1][1] * Rm[1][1]],
    ];
    const Mb = [Km[0][0] * Rb[0] + Km[0][1] * Rb[1] + Kb[0], Km[1][0] * Rb[0] + Km[1][1] * Rb[1] + Kb[1]];
    const apply = (pt) => [M[0][0] * pt[0] + M[0][1] * pt[1] + Mb[0], M[1][0] * pt[0] + M[1][1] * pt[1] + Mb[1]];
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (flat.length > 2) {
      g.save();
      g.beginPath();
      pathPoly(g, flat);
      g.clip();
      g.drawImage(sheet, 0, 0);
      g.restore();
    }
    if (peeled.length > 2) {
      const flap = peeled.map(apply);
      g.save();
      g.beginPath();
      pathPoly(g, flap);
      g.clip();
      g.setTransform(M[0][0], M[1][0], M[0][1], M[1][1], Mb[0], Mb[1]);
      g.drawImage(B.c, 0, 0);
      g.restore();
      g.beginPath();
      pathPoly(g, flap);
      g.lineWidth = 2;
      g.strokeStyle = BLACK;
      g.stroke();
    }
    g.restore();
  }

  function process(rgba, size) {
    if (!applied) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const T = textures(w, h, p);
    const n = w * h;
    const lum = new Uint8Array(n);
    const acc = new Uint8Array(n);
    // Tone becomes knife width: dark stays uncut, mid tones are tapered gouges, light runs together into paper.
    const k = h / DESIGN_H;
    const pitch = Math.max(3, (8.5 / p.cutDensity) * k);
    const ca = Math.cos(st.hatchAngle), sa = Math.sin(st.hatchAngle);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const o = i * 4;
        if (!T.inside[i]) {
          lum[i] = 255;
          continue;
        }
        const L = rgbLuma(rgba[o], rgba[o + 1], rgba[o + 2]);
        const along = -x * sa + y * ca;
        const across = x * ca + y * sa + Math.sin(along * 0.03 / Math.max(k, 0.05)) * pitch * 0.35;
        const row = Math.floor(across / pitch);
        const fr = across / pitch - row - 0.5;
        const segLen = pitch * (7 + 9 * hash2d(row, 3, 951));
        const bb = along + hash2d(row, 4, 952) * segLen;
        const s = bb / segLen - Math.floor(bb / segLen);
        const prof = s < 0.9 ? cutProfile('cut', s / 0.9) : 0;
        const tone = smoothstep(0.16, 0.86, L);
        const white = L > 0.9 || Math.abs(fr) < 0.55 * tone * prof;
        lum[i] = white ? 255 : 0;
        if (rgba[o] - rgba[o + 2] > 70 && rgba[o] > 130) acc[i] = 230;
      }
    }
    return printify(T, lum, acc, new Uint8ClampedArray(rgba.length), st, p);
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
      env = null;
      tex = null;
      texKey = '';
    },
  };
}
