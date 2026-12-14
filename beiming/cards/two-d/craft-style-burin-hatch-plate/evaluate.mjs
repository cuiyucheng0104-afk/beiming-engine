// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 engraving 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/engraving/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/burin-hatch-plate data evaluator: 24 fps, 10 s natural-history plate "北冥 · 鲲图第九版".
// The burin cuts the fish's back in copper → the proof is laid face up → the figure builds in three passes while the
// camera pulls back → two magnified roundels (the eye; a skiff drawn at the fish's scale) → hand washes → locked plate.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-burin-hatch-plate';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

/** The sheet is the world: 1280 × 720 sheet units, drawn at any output size. */
export const SHEET_W = 1280;
export const SHEET_H = 720;

export const PARAMS_SPEC = Object.freeze({
  hatchSpacing: { type: 'number', unit: 'px', range: [2.8, 7.0], default: 4.2, coupling: 'resolution' },
  swellGain: { type: 'number', unit: 'none', range: [0.5, 1.8], default: 1.0, coupling: 'resolution' },
  washStrength: { type: 'number', unit: 'none', range: [0, 1], default: 0.8, coupling: 'none' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#ede3c7', coupling: 'view-transform' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#211914', coupling: 'view-transform' },
  accentPigment: { type: 'color', unit: 'none', space: 'display', default: '#a9483a', coupling: 'view-transform' },
});

// ---------------------------------------------------------------- the fish (sheet units)

// Spine of the kun, snout (s = 0) to tail root (s = 1), as one cubic Bézier.
const SPINE = Object.freeze([[350, 372], [520, 336], [760, 394], [912, 362]]);
export const BODY_TOP = 90;
export const BODY_BELLY = 78;

function bez(a, b, c, d, u) {
  const m = 1 - u;
  return m * m * m * a + 3 * m * m * u * b + 3 * m * u * u * c + u * u * u * d;
}
function bezD(a, b, c, d, u) {
  const m = 1 - u;
  return 3 * m * m * (b - a) + 6 * m * u * (c - b) + 3 * u * u * (d - c);
}

/** Half-height profile 0..1: quarter-ellipse head, long taper to a narrow tail root. */
export function bodyProfile(s) {
  const x = clamp(s, 0, 1);
  const head = Math.sqrt(Math.max(0, 1 - (1 - Math.min(x / 0.3, 1)) ** 2));
  const taper = x <= 0.3 ? 1 : 1 - 0.8 * ((x - 0.3) / 0.7) ** 1.35;
  return head * taper;
}

/** Spine point, unit tangent (toward the tail) and the normal pointing to the fish's back. */
export function spineFrame(s) {
  const u = clamp(s, 0, 1);
  const x = bez(SPINE[0][0], SPINE[1][0], SPINE[2][0], SPINE[3][0], u);
  const y = bez(SPINE[0][1], SPINE[1][1], SPINE[2][1], SPINE[3][1], u);
  let tx = bezD(SPINE[0][0], SPINE[1][0], SPINE[2][0], SPINE[3][0], u);
  let ty = bezD(SPINE[0][1], SPINE[1][1], SPINE[2][1], SPINE[3][1], u);
  const len = Math.hypot(tx, ty) || 1;
  tx /= len;
  ty /= len;
  return { x, y, tx, ty, nx: ty, ny: -tx };
}

/** Body coordinates → sheet point. v = +1 is the back outline, v = −1 the belly outline. */
export function bodyPoint(s, v) {
  const f = spineFrame(s);
  const h = (v >= 0 ? BODY_TOP : BODY_BELLY) * bodyProfile(s) * v;
  return [f.x + f.nx * h, f.y + f.ny * h];
}

export const EYE_SV = Object.freeze([0.075, 0.3]);
export const EYE_R = 10.5;
export const SKIFF_AT = Object.freeze([452, 514]);

/** Resample a polyline to points evenly spaced by arc length (so index progress = burin travel). */
export function resampleEven(pts, step) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[cum.length - 1];
  const n = Math.max(2, Math.round(L / step) + 1);
  const out = [];
  let k = 1;
  for (let i = 0; i < n; i++) {
    const d = (i / (n - 1)) * L;
    while (k < pts.length - 1 && cum[k] < d) k++;
    const span = Math.max(cum[k] - cum[k - 1], 1e-9);
    const u = clamp((d - cum[k - 1]) / span, 0, 1);
    out.push([lerp(pts[k - 1][0], pts[k][0], u), lerp(pts[k - 1][1], pts[k][1], u)]);
  }
  return out;
}

/** The first line of the plate: the back outline from the snout to the dorsal fin, one constant-speed cut. */
export const FIRST_CUT = Object.freeze({ s0: 0.0, s1: 0.38, t0: -1.15, t1: 2.0 });
let firstCutCache = null;
export function firstCutPath() {
  if (!firstCutCache) {
    const raw = [];
    for (let i = 0; i <= 160; i++) raw.push(bodyPoint(lerp(FIRST_CUT.s0, FIRST_CUT.s1, i / 160), 1));
    firstCutCache = Object.freeze(resampleEven(raw, 2.5).map((p) => Object.freeze(p)));
  }
  return firstCutCache;
}

// ---------------------------------------------------------------- the cutting plan (seconds)

/** Group windows: outline → first family → crossing → third family, then lettering; colour only after the print. */
export const CUT_PLAN = Object.freeze({
  precut: Object.freeze({ t0: -3.0, t1: -0.4 }),
  outline: Object.freeze({ t0: 2.55, t1: 3.55 }),
  fins: Object.freeze({ t0: 2.9, t1: 3.95 }),
  pass1: Object.freeze({ t0: 3.15, t1: 4.35 }),
  pass2: Object.freeze({ t0: 3.75, t1: 4.8 }),
  pass3: Object.freeze({ t0: 4.25, t1: 5.2 }),
  border: Object.freeze({ t0: 3.4, t1: 4.5 }),
  title: Object.freeze({ t0: 4.45, t1: 5.35 }),
  header: Object.freeze({ t0: 4.9, t1: 5.6 }),
  compass: Object.freeze({ t0: 4.6, t1: 5.6 }),
  scaleBar: Object.freeze({ t0: 5.0, t1: 5.8 }),
  caption: Object.freeze({ t0: 6.95, t1: 7.6 }),
  credits: Object.freeze({ t0: 7.3, t1: 7.72 }),
});
export const COPPER_END = 2.05;
export const PEEL_END = 2.75;
export const PULL_END = 5.25;
export const COPPER_ZOOM = 3.6;
export const POSTER_SEC = 9.1;

const eyeAt = bodyPoint(EYE_SV[0], EYE_SV[1]);
export const ROUNDELS = Object.freeze([
  Object.freeze({
    id: 'eye', from: Object.freeze([eyeAt[0], eyeAt[1]]), r0: 19, to: Object.freeze([205, 246]), R: 86, lift: 34,
    ring: Object.freeze([5.35, 5.62]), recut: Object.freeze([5.48, 5.85]), fly: Object.freeze([5.85, 6.55]),
    leader: Object.freeze([6.42, 6.72]), label: Object.freeze([6.5, 7.05]),
  }),
  Object.freeze({
    id: 'skiff', from: SKIFF_AT, r0: 16, to: Object.freeze([205, 522]), R: 82, lift: 26,
    ring: Object.freeze([6.2, 6.44]), recut: Object.freeze([6.3, 6.62]), fly: Object.freeze([6.62, 7.25]),
    leader: Object.freeze([7.1, 7.36]), label: Object.freeze([7.15, 7.7]),
  }),
]);

/** Hand washes: each blooms from where the brush touched, staggered, after every line is cut. */
export const WASHES = Object.freeze([
  Object.freeze({ id: 'body', t0: 7.76, dur: 1.12 }),
  Object.freeze({ id: 'belly', t0: 7.9, dur: 0.98 }),
  Object.freeze({ id: 'fins', t0: 8.04, dur: 0.84 }),
  Object.freeze({ id: 'eyeR', t0: 8.14, dur: 0.6 }),
  Object.freeze({ id: 'sail', t0: 8.24, dur: 0.55 }),
  Object.freeze({ id: 'sea', t0: 8.32, dur: 0.56 }),
]);

const PLATE_CENTER = Object.freeze([SHEET_W / 2, SHEET_H / 2]);

function windowP(t, w) {
  return clamp((t - w[0]) / (w[1] - w[0]), 0, 1);
}

/** Burin position along the first cut at time t (constant speed, arc-length parameter). */
export function firstCutTip(t) {
  const path = firstCutPath();
  const p = clamp((t - FIRST_CUT.t0) / (FIRST_CUT.t1 - FIRST_CUT.t0), 0, 1);
  const fpos = p * (path.length - 1);
  const k = Math.min(path.length - 2, Math.floor(fpos));
  const u = fpos - k;
  const a = path[k], b = path[k + 1];
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return { x: lerp(a[0], b[0], u), y: lerp(a[1], b[1], u), dx: dx / len, dy: dy / len, p };
}

/** Copper camera, in mirrored sheet units (the plate reads backwards until it is printed). */
function copperCamera(t) {
  const tip = firstCutTip(Math.min(t, COPPER_END));
  return { cx: SHEET_W - tip.x - 26, cy: tip.y + 10, s: COPPER_ZOOM, roll: -0.05, mirror: true };
}

function paperCamera(t) {
  const end = firstCutTip(COPPER_END);
  if (t < PULL_END) {
    // Log zoom out with a screen-linear dolly: the last cut point slides straight to where it sits on the plate.
    const e = easeInOutSine(clamp((t - PEEL_END) / (PULL_END - PEEL_END), 0, 1));
    const s = Math.exp(lerp(Math.log(COPPER_ZOOM), 0, e));
    const fx = (end.x + 26 - PLATE_CENTER[0]) * e, fy = (end.y + 10 - PLATE_CENTER[1]) * e;
    return { cx: end.x + 26 - fx / s, cy: end.y + 10 - fy / s, s, roll: lerp(0.05, 0, e), mirror: false };
  }
  // Push toward the eye as its ring is scribed, ride back out while the roundel flies.
  const up = easeInOutCubic(clamp((t - 5.25) / 0.5, 0, 1));
  const down = easeInOutCubic(clamp((t - 5.92) / 0.75, 0, 1));
  const push = up * (1 - down);
  const breath = 0.02 * smoothstep(7.6, 9.0, t);
  const focus = [470, 330];
  return {
    cx: lerp(PLATE_CENTER[0], focus[0], push),
    cy: lerp(PLATE_CENTER[1], focus[1], push),
    s: 1 + 0.42 * push + breath,
    roll: 0,
    mirror: false,
  };
}

function roundelState(r, t) {
  const fly = easeInOutCubic(windowP(t, r.fly));
  const x = lerp(r.from[0], r.to[0], fly);
  const y = lerp(r.from[1], r.to[1], fly) - r.lift * Math.sin(Math.PI * fly);
  const radius = Math.exp(lerp(Math.log(r.r0), Math.log(r.R), fly));
  return {
    id: r.id,
    visible: t >= r.ring[0],
    ringP: windowP(t, r.ring),
    recutP: windowP(t, r.recut),
    fly,
    x,
    y,
    radius,
    leaderP: windowP(t, r.leader),
    labelT: t - r.label[0],
  };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;

  let surface = 'paper';
  if (t < COPPER_END) surface = 'copper';
  else if (t < PEEL_END) surface = 'peel';
  const peel = surface === 'peel' ? { q: easeInOutSine((t - COPPER_END) / (PEEL_END - COPPER_END)) } : null;
  const tip = surface === 'paper' ? null : firstCutTip(t);

  const washes = WASHES.map((w) => ({ id: w.id, q: clamp((t - w.t0) / w.dur, 0, 1) }));
  const washMix = washes.reduce((a, w) => a + w.q, 0) / washes.length;

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      surface,
      peel,
      tip,
      // swarf curl grows with the cut and drops off every ~0.9 s
      swarf: tip ? 1.1 + 2.2 * (((t - FIRST_CUT.t0) / 0.9) % 1) : 0,
      camera: surface === 'paper' ? paperCamera(t) : copperCamera(t),
      paperCamera: surface === 'paper' ? null : paperCamera(PEEL_END),
      roundels: ROUNDELS.map((r) => roundelState(r, t)),
      washes,
      washMix: easeOutCubic(washMix),
      params,
    },
  };
}
