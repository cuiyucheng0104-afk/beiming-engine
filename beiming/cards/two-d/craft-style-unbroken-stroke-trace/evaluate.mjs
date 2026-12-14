// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 one-line 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/one-line/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/unbroken-stroke-trace data side: one polyline from first touch to last frame.
// Sea swell -> leaping kun (pen rests on its eye) -> whirlwind -> peng -> vermilion sun -> line runs off the sheet.
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d, TAU } from '../../_style-lib/noise.mjs';

export const FPS = 24;
export const DURATION = 10;
/** Arc-length spacing of the trace samples, in sheet units (1 unit = 1 px of a 1280-wide frame at zoom 1). */
export const SAMPLE_GAP = 1.25;

// Line "voices": the stroke changes character along the path, blended over BLEND_SPAN sheet units.
const VOICE = {
  sea: { width: 2.15, alpha: 0.86, dry: 0, sway: 1 },
  kun: { width: 3.05, alpha: 0.97, dry: 0, sway: 0 },
  gust: { width: 1.85, alpha: 0.8, dry: 0.75, sway: 0 },
  peng: { width: 2.65, alpha: 0.95, dry: 0, sway: 0 },
  trail: { width: 2.25, alpha: 0.9, dry: 0, sway: 0 },
  sun: { width: 2.95, alpha: 0.97, dry: 0, sway: 0, accent: 1 },
  away: { width: 2.0, alpha: 0.88, dry: 0.3, sway: 0 },
};
const BLEND_SPAN = 26;
const TURN_SLOWDOWN = 6.5;

// ---------------------------------------------------------------- geometry primitives

/** Centripetal Catmull-Rom through `knots`, emitted densely (resampled later). */
function knotSpline(knots) {
  const n = knots.length;
  if (n < 2) return knots.slice();
  const ext = [
    [2 * knots[0][0] - knots[1][0], 2 * knots[0][1] - knots[1][1]],
    ...knots,
    [2 * knots[n - 1][0] - knots[n - 2][0], 2 * knots[n - 1][1] - knots[n - 2][1]],
  ];
  const out = [knots[0].slice()];
  const knotT = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
  for (let i = 1; i < ext.length - 2; i++) {
    const [p0, p1, p2, p3] = [ext[i - 1], ext[i], ext[i + 1], ext[i + 2]];
    const t1 = knotT(p0, p1);
    const t2 = t1 + knotT(p1, p2);
    const t3 = t2 + knotT(p2, p3);
    const steps = Math.max(4, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / (SAMPLE_GAP * 0.5)));
    for (let k = 1; k <= steps; k++) {
      const t = lerp(t1, t2, k / steps);
      const mix = (a, b, ta, tb) => [
        ((tb - t) * a[0] + (t - ta) * b[0]) / (tb - ta),
        ((tb - t) * a[1] + (t - ta) * b[1]) / (tb - ta),
      ];
      const a1 = mix(p0, p1, 0, t1);
      const a2 = mix(p1, p2, t1, t2);
      const a3 = mix(p2, p3, t2, t3);
      const b1 = mix(a1, a2, 0, t2);
      const b2 = mix(a2, a3, t1, t3);
      out.push(mix(b1, b2, t1, t2));
    }
  }
  return out;
}

/** Spiral arc around (cx, cy): angle a0 -> a1 (radians, screen y-down), radius r0 -> r1. */
function spiralArc(cx, cy, r0, r1, a0, a1, ease = (u) => u) {
  const len = Math.abs(a1 - a0) * Math.max(r0, r1, 1);
  const steps = Math.max(8, Math.ceil(len / (SAMPLE_GAP * 0.5)));
  const out = [];
  for (let k = 0; k <= steps; k++) {
    const u = k / steps;
    const a = lerp(a0, a1, u);
    const r = lerp(r0, r1, ease(u));
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

/** Rising looped gust from A to B: `turns` loops of radius r, starting on angle phase0, landing exactly on B. */
function loopedGust(A, B, turns, r, phase0) {
  const D = [B[0] - A[0], B[1] - A[1]];
  const span = Math.hypot(...D) + TAU * turns * r;
  const steps = Math.ceil(span / (SAMPLE_GAP * 0.5));
  const endPhase = phase0 + TAU * turns;
  const miss = [Math.cos(endPhase) - Math.cos(phase0), Math.sin(endPhase) - Math.sin(phase0)];
  const out = [];
  for (let k = 0; k <= steps; k++) {
    const s = k / steps;
    const ph = phase0 + TAU * turns * s;
    out.push([
      A[0] + D[0] * s + r * (Math.cos(ph) - Math.cos(phase0) - miss[0] * s),
      A[1] + D[1] * s + r * (Math.sin(ph) - Math.sin(phase0) - miss[1] * s),
    ]);
  }
  return out;
}

/** Uniform arc-length resampling at SAMPLE_GAP; always keeps both ends. */
function evenOut(pts) {
  const out = [pts[0].slice()];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg < 1e-9) continue;
    let d = SAMPLE_GAP - carry;
    while (d <= seg) {
      const u = d / seg;
      out.push([ax + (bx - ax) * u, ay + (by - ay) * u]);
      d += SAMPLE_GAP;
    }
    carry = seg - (d - SAMPLE_GAP);
  }
  const last = pts[pts.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last[0] - tail[0], last[1] - tail[1]) > SAMPLE_GAP * 0.35) out.push(last.slice());
  else out[out.length - 1] = last.slice();
  return out;
}

function headingOf(pts, fromEnd) {
  const n = pts.length;
  const k = Math.min(6, n - 1);
  const a = fromEnd ? pts[n - 1 - k] : pts[0];
  const b = fromEnd ? pts[n - 1] : pts[k];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

/** Tangent-continuous cubic bridge between two pieces (the pen never lifts, so gaps are drawn too). */
function bridge(from, to) {
  const a = from[from.length - 1];
  const b = to[0];
  const gap = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (gap < SAMPLE_GAP * 0.6) return [];
  const ta = headingOf(from, true);
  const tb = headingOf(to, false);
  const h = gap * 0.4;
  const c1 = [a[0] + ta[0] * h, a[1] + ta[1] * h];
  const c2 = [b[0] - tb[0] * h, b[1] - tb[1] * h];
  const steps = Math.max(3, Math.ceil(gap / (SAMPLE_GAP * 0.5)));
  const out = [];
  for (let k = 1; k < steps; k++) {
    const u = k / steps;
    const v = 1 - u;
    out.push([
      v * v * v * a[0] + 3 * v * v * u * c1[0] + 3 * v * u * u * c2[0] + u * u * u * b[0],
      v * v * v * a[1] + 3 * v * v * u * c1[1] + 3 * v * u * u * c2[1] + u * u * u * b[1],
    ]);
  }
  return out;
}

// ---------------------------------------------------------------- the drawing, chapter by chapter

function swellPieces() {
  // Breaking crests that grow toward the right: long back slope, a lip that curls forward and under,
  // then an S-shaped front face down into the trough.
  const crests = [[-378, 152, 6], [-290, 146, 8], [-198, 140, 10], [-104, 134, 12], [-6, 128, 13.5]];
  const pieces = [];
  let cursor = [-452, 177];
  for (const [x, top, r] of crests) {
    pieces.push(knotSpline([cursor, [cursor[0] + 26, 175], [x - 28, top + 12], [x - 8, top + 1.5], [x, top]]));
    pieces.push(spiralArc(x, top + r, r, r * 0.88, -Math.PI / 2, Math.PI * 0.55));
    const lipEnd = [x + Math.cos(Math.PI * 0.55) * r * 0.88, top + r + Math.sin(Math.PI * 0.55) * r * 0.88];
    const trough = [x + r + 16, 178];
    pieces.push(knotSpline([lipEnd, [x - r * 0.3, top + r * 2.3], [x + r * 0.35, trough[1] - 6], trough]));
    cursor = trough;
  }
  // The last swell climbs and breaks upward into the fish's lower tail lobe.
  pieces.push(knotSpline([cursor, [104, 172], [138, 156], [148, 128], [132, 108]]));
  return pieces.map((pts) => ({ pts }));
}

const KUN_EYE = [-290, 16];

function kunPieces() {
  const tailLow = [108, 96];
  const cross = [54, 46];
  const gillFoot = [-252, 84];
  const back = knotSpline([
    tailLow, cross, [8, 9], [-80, -19], [-180, -30], [-262, -18], [-318, 8], [-344, 36],
    [-340, 56], [-322, 67], [-296, 75], gillFoot,
  ]);
  const gillUp = knotSpline([gillFoot, [-241, 62], [-242, 38], [-252, 19], [-266, 6]]);
  const start = Math.atan2(6 - KUN_EYE[1], -266 - KUN_EYE[0]);
  const curl = spiralArc(KUN_EYE[0], KUN_EYE[1], Math.hypot(-266 - KUN_EYE[0], 6 - KUN_EYE[1]), 0.4,
    start, start - TAU * 1.12, (u) => u ** 1.4);
  const toEye = evenOut([...gillUp, ...curl.slice(1)]);
  const backDown = toEye.slice().reverse();
  const belly = knotSpline([gillFoot, [-200, 93], [-110, 99], [-20, 88], cross, [112, -6]]);
  return [
    { pts: back },
    { pts: toEye, holdAtEnd: 0.45, mark: 'eye' },
    { pts: backDown, retrace: true },
    { pts: belly },
  ];
}

// Peng is designed facing +x in local units, then mirrored so it flies left, sun behind it.
const PENG_ORIGIN = [70, -150];
const PENG_SCALE = 1.16;
const pengWorld = (pts) => pts.map(([x, y]) => [PENG_ORIGIN[0] - x * PENG_SCALE, PENG_ORIGIN[1] + y * PENG_SCALE]);
const PENG_TAIL_BOTTOM = pengWorld([[-60, 8]])[0];

function gustPieces() {
  return [{ pts: loopedGust([112, -6], PENG_TAIL_BOTTOM, 2.12, 23, -2.29) }];
}

function pengPieces() {
  const bodyAndHead = pengWorld([
    [-60, 8], [-20, 14], [30, 13], [70, 4], [95, -10], [112, -18], [138, -22], [114, -28],
    [98, -38], [80, -33], [62, -28],
  ]);
  const nearWing = pengWorld([
    [62, -28], [72, -70], [66, -118], [45, -160], [10, -196], [5, -170], [18, -161], [10, -138],
    [24, -130], [17, -107], [30, -99], [23, -76], [33, -67], [24, -45], [18, -26],
  ]);
  const farWing = pengWorld([
    [18, -26], [3, -60], [-20, -98], [-45, -127], [-73, -149], [-65, -124], [-52, -118],
    [-53, -96], [-40, -90], [-38, -66], [-27, -58], [-24, -22],
  ]);
  const rumpAndTail = pengWorld([[-24, -22], [-45, -17], [-62, -10], [-100, -32], [-82, -8], [-104, 16]]);
  return [bodyAndHead, nearWing, farWing, rumpAndTail].map((ctrl) => ({ pts: knotSpline(ctrl) }));
}

export const SUN_CENTER = [404, -214];
export const SUN_RADIUS = 48;

function trailPieces() {
  const tip = pengWorld([[-104, 16]])[0];
  return [{ pts: knotSpline([tip, [212, -118], [282, -118], [345, -146], [SUN_CENTER[0], SUN_CENTER[1] + SUN_RADIUS]]) }];
}

function sunPieces() {
  // One counter-clockwise turn (screen), starting and ending at the bottom heading right, slightly widening.
  return [{ pts: spiralArc(SUN_CENTER[0], SUN_CENTER[1], SUN_RADIUS, SUN_RADIUS + 3.5, Math.PI / 2, Math.PI / 2 - TAU * 1.04) }];
}

function awayPieces() {
  const s = [SUN_CENTER[0] + 10, SUN_CENTER[1] + SUN_RADIUS + 2];
  return [{ pts: knotSpline([s, [486, -176], [584, -200], [690, -214], [820, -220]]) }];
}

/** Chapter table: [id, voice, time window (s), pieces]. Windows tile the drawing time with no gaps. */
const CHAPTERS = [
  ['sea', 'sea', [0.3, 2.25], swellPieces],
  ['kun', 'kun', [2.25, 4.95], kunPieces],
  ['gust', 'gust', [4.95, 5.75], gustPieces],
  ['peng', 'peng', [5.75, 7.75], pengPieces],
  ['trail', 'trail', [7.75, 8.05], trailPieces],
  ['sun', 'sun', [8.05, 8.6], sunPieces],
  ['away', 'away', [8.6, 8.95], awayPieces],
];

export const PEN_DOWN_AT = CHAPTERS[0][2][0];
export const PEN_OFF_AT = CHAPTERS[CHAPTERS.length - 1][2][1];

// ---------------------------------------------------------------- trace assembly (cached, pure)

let TRACE = null;

function runningMean(arr, S, span) {
  const n = arr.length;
  const out = new Float64Array(n);
  let lo = 0;
  let hi = -1;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    while (hi < n - 1 && S[hi + 1] <= S[i] + span) acc += arr[++hi];
    while (S[lo] < S[i] - span) acc -= arr[lo++];
    out[i] = acc / (hi - lo + 1);
  }
  return out;
}

/** Build the whole film's single trace: positions, arc length, timing, speed, per-sample voice. */
export function buildTrace() {
  if (TRACE) return TRACE;
  const X = [];
  const Y = [];
  const chapterOf = [];
  const chapterRanges = [];
  const holds = [];
  let prevTail = null;

  CHAPTERS.forEach(([id, , , makePieces], ci) => {
    let chapterPts = [];
    const pieceEnds = [];
    for (const piece of makePieces()) {
      const pts = evenOut(piece.pts);
      if (chapterPts.length) {
        const link = bridge(chapterPts, pts);
        chapterPts = chapterPts.concat(link, pts.slice(1));
      } else {
        chapterPts = pts.slice();
      }
      pieceEnds.push({ end: chapterPts.length - 1, piece });
    }
    let offset = 0;
    if (prevTail) {
      const link = bridge(prevTail, chapterPts);
      offset = link.length;
      chapterPts = link.concat(chapterPts);
      if (Math.hypot(chapterPts[0][0] - prevTail.at(-1)[0], chapterPts[0][1] - prevTail.at(-1)[1]) < 0.05) {
        chapterPts.shift();
        offset -= 1;
      }
    }
    const base = X.length;
    for (const [x, y] of chapterPts) {
      X.push(x);
      Y.push(y);
      chapterOf.push(ci);
    }
    chapterRanges.push([base, X.length - 1]);
    for (const { end, piece } of pieceEnds) {
      if (piece.holdAtEnd) holds.push({ index: base + offset + end, dur: piece.holdAtEnd, chapter: ci, mark: piece.mark ?? id });
    }
    prevTail = chapterPts;
  });

  const N = X.length;
  const S = new Float64Array(N);
  for (let i = 1; i < N; i++) S[i] = S[i - 1] + Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);

  // Turning rate per sample, smoothed so the pen eases into and out of corners.
  const turn = new Float64Array(N);
  for (let i = 1; i < N - 1; i++) {
    const a1 = Math.atan2(Y[i] - Y[i - 1], X[i] - X[i - 1]);
    const a2 = Math.atan2(Y[i + 1] - Y[i], X[i + 1] - X[i]);
    let d = a2 - a1;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    turn[i] = Math.abs(d) / Math.max(1e-6, S[i + 1] - S[i - 1]) * 2;
  }
  const turnSoft = runningMean(turn, S, 9);

  // Time per sample: chapter window, weighted by curvature, holds inserted at marks.
  const T = new Float64Array(N);
  CHAPTERS.forEach(([, , [t0, t1]], ci) => {
    const [a, b] = chapterRanges[ci];
    const chapterHolds = holds.filter((h) => h.chapter === ci);
    const budget = t1 - t0 - chapterHolds.reduce((s, h) => s + h.dur, 0);
    const wts = [];
    let sum = 0;
    for (let i = a; i <= b; i++) {
      const ds = i === 0 ? 0 : S[i] - S[i - 1];
      const settle = ci === 0 ? 1 + 2.2 * Math.exp(-(S[i] - S[a]) / 22) : 1;
      const w = ds * (1 + TURN_SLOWDOWN * Math.min(0.6, turnSoft[i])) * settle;
      wts.push(w);
      sum += w;
    }
    let acc = t0;
    for (let i = a, k = 0; i <= b; i++, k++) {
      acc += (wts[k] / Math.max(1e-9, sum)) * budget;
      T[i] = acc;
      for (const h of chapterHolds) if (h.index === i) {
        h.t0 = acc;
        acc += h.dur;
      }
    }
  });
  T[0] = PEN_DOWN_AT;

  // Speed (sheet units / s); zero while the pen rests on a hold.
  const V = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - 2);
    const b = Math.min(N - 1, i + 2);
    const dt = T[b] - T[a];
    V[i] = dt > 1e-6 ? (S[b] - S[a]) / dt : 0;
  }
  for (const h of holds) for (let i = Math.max(0, h.index - 1); i <= Math.min(N - 1, h.index + 1); i++) V[i] = 0;

  // Voice attributes, blended along the arc.
  const raw = { width: new Float64Array(N), alpha: new Float64Array(N), dry: new Float64Array(N), sway: new Float64Array(N), accent: new Float64Array(N) };
  for (let i = 0; i < N; i++) {
    const v = VOICE[CHAPTERS[chapterOf[i]][1]];
    raw.width[i] = v.width;
    raw.alpha[i] = v.alpha;
    raw.dry[i] = v.dry;
    raw.sway[i] = v.sway;
    raw.accent[i] = v.accent ?? 0;
  }
  const BASE_W = runningMean(raw.width, S, BLEND_SPAN);
  const ALPHA = runningMean(raw.alpha, S, BLEND_SPAN);
  const DRY = runningMean(raw.dry, S, BLEND_SPAN);
  const ACCENT = runningMean(raw.accent, S, BLEND_SPAN * 0.7);
  const swayW = runningMean(raw.sway, S, BLEND_SPAN * 2);

  // Hand sway for the swell: low-frequency perpendicular drift, fixed on the sheet.
  const DX = Float64Array.from(X);
  const DY = Float64Array.from(Y);
  for (let i = 1; i < N - 1; i++) {
    if (swayW[i] <= 0) continue;
    const tx = X[i + 1] - X[i - 1];
    const ty = Y[i + 1] - Y[i - 1];
    const l = Math.hypot(tx, ty) || 1;
    const off = swayW[i] * 1.6 * ((valueNoise2d(S[i] / 31, 2.5, 71) - 0.5) * 2);
    DX[i] += (-ty / l) * off;
    DY[i] += (tx / l) * off;
  }

  const GRAIN = new Float64Array(N);
  for (let i = 0; i < N; i++) GRAIN[i] = valueNoise2d(S[i] / 3.4, 7.1, 13);

  TRACE = Object.freeze({
    N, X: DX, Y: DY, S, T, V, BASE_W, ALPHA, DRY, ACCENT, GRAIN,
    chapterOf: Uint8Array.from(chapterOf),
    chapterIds: CHAPTERS.map((c) => c[0]),
    chapterRanges,
    holds: holds.map((h) => Object.freeze({ index: h.index, t0: h.t0, dur: h.dur, mark: h.mark })),
    length: S[N - 1],
  });
  return TRACE;
}

/** Fractional sample index of the nib at time t (clamped to the trace). */
export function nibIndexAt(t, trace = buildTrace()) {
  const { T, N } = trace;
  if (t <= T[0]) return 0;
  if (t >= T[N - 1]) return N - 1;
  let lo = 0;
  let hi = N - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (T[mid] <= t) lo = mid;
    else hi = mid;
  }
  const span = T[hi] - T[lo];
  return lo + (span > 1e-9 ? (t - T[lo]) / span : 0);
}

export function nibPointAt(t, trace = buildTrace()) {
  const f = nibIndexAt(t, trace);
  const i = Math.floor(f);
  const j = Math.min(trace.N - 1, i + 1);
  const u = f - i;
  return [lerp(trace.X[i], trace.X[j], u), lerp(trace.Y[i], trace.Y[j], u)];
}

/** Pen pressure from speed: slow = full, fast = thin; `gain` 0 disables the modulation. */
export function pressureOf(speed, gain = 1) {
  const raw = 0.6 + 0.88 * Math.exp(-Math.max(0, speed) / 270);
  return lerp(1, raw, clamp(gain, 0, 1.5));
}

// ---------------------------------------------------------------- camera: composed keys blended with nib follow

// [t, x, y, zoom, rollDeg, follow]
const CAMERA_KEYS = [
  [0.0, -444, 172, 2.85, 0, 0],
  [0.3, -444, 172, 2.7, 0, 0.2],
  [1.0, -380, 170, 2.25, 0, 0.8],
  [2.0, -60, 160, 2.0, 0, 0.8],
  [2.4, -110, 40, 1.65, 0, 0.3],
  [3.3, -215, 36, 1.95, 0, 0.25],
  [4.05, -276, 26, 2.45, 0, 0.1],
  [4.9, -60, 20, 1.75, 0, 0.3],
  [5.35, 90, -60, 1.8, -3, 0.75],
  [5.95, 60, -230, 1.75, 0, 0.3],
  [7.4, 80, -215, 1.7, 0, 0.3],
  [7.95, 230, -190, 1.45, 0, 0.35],
  [8.75, 8, -98, 1.11, 0, 0.08],
  [9.2, 0, -100, 1.08, 0, 0],
  [10.0, 0, -98, 1.055, 0, 0],
];

const ease = (u) => u * u * (3 - 2 * u);

function cameraKeyAt(t) {
  const K = CAMERA_KEYS;
  if (t <= K[0][0]) return K[0];
  for (let i = 0; i < K.length - 1; i++) {
    const a = K[i];
    const b = K[i + 1];
    if (t <= b[0]) {
      const u = ease((t - a[0]) / (b[0] - a[0]));
      return [t, lerp(a[1], b[1], u), lerp(a[2], b[2], u), Math.exp(lerp(Math.log(a[3]), Math.log(b[3]), u)), lerp(a[4], b[4], u), lerp(a[5], b[5], u)];
    }
  }
  return K[K.length - 1];
}

/**
 * Camera in sheet space: { x, y, zoom, roll } (roll in radians).
 * Follow point = nib averaged over [t-0.5, t+0.35] s (lag then a little anticipation);
 * a soft clamp keeps the nib inside the central window while the pen is drawing.
 */
export function cameraAt(t, followWeight = 1, trace = buildTrace()) {
  const [, kx, ky, zoom, rollDeg, follow] = cameraKeyAt(t);
  let fx = 0;
  let fy = 0;
  let ws = 0;
  for (let j = -10; j <= 7; j++) {
    const w = Math.exp(-((j + 1.6) ** 2) / 36);
    const [px, py] = nibPointAt(t + j * 0.05, trace);
    fx += px * w;
    fy += py * w;
    ws += w;
  }
  const f = clamp(follow * followWeight, 0, 1);
  let x = lerp(kx, fx / ws, f);
  let y = lerp(ky, fy / ws, f);
  const roll = (rollDeg * Math.PI) / 180;
  const k = zoom;
  const [nx, ny] = nibPointAt(t, trace);
  const c = Math.cos(-roll);
  const s = Math.sin(-roll);
  const ox = (nx - x) * k;
  const oy = (ny - y) * k;
  const sx = c * ox - s * oy;
  const sy = s * ox + c * oy;
  const hold = 1 - smoothstep(8.3, 8.7, t);
  const push = (v, m) => (Math.abs(v) <= m ? 0 : Math.sign(v) * (Math.abs(v) - m));
  const ex = push(sx, 1280 * 0.34) * hold;
  const ey = push(sy, 720 * 0.3) * hold;
  if (ex || ey) {
    const ic = Math.cos(roll);
    const is = Math.sin(roll);
    x += (ic * ex - is * ey) / k;
    y += (is * ex + ic * ey) / k;
  }
  return { x, y, zoom, roll };
}

// ---------------------------------------------------------------- per-frame state

export const TITLE_WINDOW = [8.45, 8.95];
export const SUBTITLE_WINDOW = [8.7, 9.1];

/** Pure data evaluation: nib, pen lift, camera, eye pooling, accent and title progress for frame f. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);
  const trace = buildTrace();

  const head = nibIndexAt(t, trace);
  const hi = Math.min(trace.N - 1, Math.floor(head));
  const [nx, ny] = nibPointAt(t, trace);
  const speed = t < PEN_DOWN_AT || t > PEN_OFF_AT ? 0 : trace.V[hi];
  const chapter = trace.chapterIds[trace.chapterOf[hi]];
  const penLift = Math.max(clamp((PEN_DOWN_AT - t) / 0.3, 0, 1), smoothstep(PEN_OFF_AT, PEN_OFF_AT + 0.35, t));
  const eye = trace.holds[0];
  const pool = eye && t >= eye.t0 ? 1 - (1 - clamp((t - eye.t0) / (eye.dur + 0.7), 0, 1)) ** 2.2 : 0;
  const resting = Boolean(eye && t >= eye.t0 && t < eye.t0 + eye.dur);
  const [sa, sb] = trace.chapterRanges[trace.chapterIds.indexOf('sun')];
  const accentP = clamp((head - sa) / (sb - sa), 0, 1);
  const cam = cameraAt(t, p.followWeight, trace);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/unbroken-stroke-trace', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      chapter,
      head,
      nib: [nx, ny],
      arc: trace.S[hi],
      speed,
      pressure: pressureOf(speed, p.pressureGain),
      penLift,
      resting,
      pool,
      accentP,
      cam,
      revealP: smoothstep(7.95, 9.2, t),
      titleP: smoothstep(TITLE_WINDOW[0], TITLE_WINDOW[1], t),
      subtitleP: smoothstep(SUBTITLE_WINDOW[0], SUBTITLE_WINDOW[1], t),
    },
  };
}
