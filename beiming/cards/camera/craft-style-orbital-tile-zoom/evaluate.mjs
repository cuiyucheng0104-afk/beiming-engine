// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 satellite-briefing 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/satellite-briefing/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/orbital-tile-zoom (轨道图块缩放), data side.
// A survey satellite over the 北冥 looks down from orbit, locks on an empty patch of the northern sea and drops through
// a pyramid of image tiles (below the coast level, each a 4 x 4 cell of the one above) to a locked nadir frame. Four
// passes then sweep over the same frame: each pass prints the outline of a dark shape under the water a little
// further north-east. A ticked line measures the track, the reading lands, the shape alone gets its colour back, and
// the lock brackets open into the title as the camera climbs away.
// Every value is a pure function of the frame index; every number on screen is computed from the camera and the track.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutBack, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'camera.craft-style-orbital-tile-zoom';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** Design space for every overlay value; the comp scales once to the host size. */
export const FRAME = Object.freeze([1280, 720]);
export const EARTH_KM = 6371;
export const VFOV_DEG = 34;

export const PARAMS_SPEC = Object.freeze({
  accent: { type: 'color', unit: 'none', space: 'display', default: '#F4B24E', coupling: 'view-transform' },
  greyChroma: { type: 'number', unit: 'none', range: [0, 0.5], default: 0.2, coupling: 'none' },
  landingAltKm: { type: 'number', unit: 'km', range: [120, 170], default: 150, coupling: 'none' },
  passMinutes: { type: 'integer', unit: 'min', range: [2, 10], default: 6, coupling: 'none' },
  grain: { type: 'number', unit: 'none', range: [0, 0.08], default: 0.03, coupling: 'none' },
});

/** Story beats in seconds. */
export const BEATS = Object.freeze({
  orbit: Object.freeze([0, 1.3]),
  search: Object.freeze([0.12, 0.9]),
  dive: Object.freeze([1.3, 4.1]),
  passes: Object.freeze([
    Object.freeze([4.3, 4.92]),
    Object.freeze([5.02, 5.56]),
    Object.freeze([5.66, 6.12]),
    Object.freeze([6.22, 6.6]),
  ]),
  probe: Object.freeze([4.95, 5.3]),
  range: Object.freeze([6.68, 7.72]),
  colour: Object.freeze([7.72, 8.3]),
  climb: Object.freeze([8.6, 10]),
  title: Object.freeze([8.45, 9.05]),
});

/** Transcript strip: every glyph lives in the repo sans subset. */
export const STRIP = Object.freeze([
  Object.freeze({ t0: 0.35, t1: 2.9, text: '远洋 · 识别中…' }),
  Object.freeze({ t0: 4.95, t1: 6.5, text: '未能识别' }),
  Object.freeze({ t0: 8.0, t1: 10.2, text: '已识别 · 已发送' }),
]);

// ---- World: an azimuthal-equidistant plane in km around the anchor, x east, y north. ----

/**
 * The tile pyramid. Level 0 covers the visible globe and level 1 the coast; from there each finer level is exactly
 * one cell of its parent's 4 x 4 grid, so the overlay can show the parent splitting and the one cell that loads next.
 */
export const PLATES = Object.freeze([
  Object.freeze({ level: 0, cx: 0, cy: 0, half: 11000, texels: 2048 }),
  Object.freeze({ level: 1, cx: 520, cy: 300, half: 1600, texels: 1600 }),
  Object.freeze({ level: 2, cx: 120, cy: -100, half: 400, texels: 1280 }),
  Object.freeze({ level: 3, cx: 20, cy: 0, half: 100, texels: 1600 }),
]);
export const texelKm = (plate) => (plate.half * 2) / plate.texels;

/** Column and row (row 0 = north) of a child plate inside its parent's 4 x 4 grid. */
export function cellOf(parent, child) {
  const cell = (parent.half * 2) / 4;
  return [
    Math.round((child.cx - child.half - (parent.cx - parent.half)) / cell),
    Math.round((parent.cy + parent.half - (child.cy + child.half)) / cell),
  ];
}

/** Where the dark shape sits at each pass (km); pass k shows TRACK[k - 1]. */
export const TRACK = Object.freeze([
  Object.freeze([-30, -22]),
  Object.freeze([-6, -12]),
  Object.freeze([17, 0]),
  Object.freeze([38, 16]),
]);
export const SHAPE_HALF_KM = 8.5;
/** The landing frame centre: the track sits left of centre so the reading has the right third. */
export const LANDING_TARGET = Object.freeze([25.5, -3]);
const ORBIT_FROM = Object.freeze([-230, 760]);
const ORBIT_TO = Object.freeze([-160, 620]);
const CLIMB_DRIFT = Object.freeze([30, 70]);

/** Heading of the shape at each pass (radians from east, counter-clockwise), along the track. */
export const TRACK_HEADINGS = Object.freeze(TRACK.map((_, i) => {
  const a = TRACK[Math.max(0, i - 1)];
  const b = TRACK[Math.min(TRACK.length - 1, i + 1)];
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
}));

/** Measured length of the track, pass 1 to pass 4, along the drawn chords (km). */
export const TRACK_KM = TRACK.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - TRACK[i][0], p[1] - TRACK[i][1]), 0);

function shapeHalfWidth(s) {
  // s runs from +1 (snout) to -0.86 (tail stalk); the pectoral lobes swell the outline just behind the head
  const body = 2.35 * Math.sqrt(Math.max(0, 1 - s * s)) * (0.7 + 0.3 * s);
  const fin = 1.55 * Math.exp(-(((s - 0.1) / 0.13) ** 2));
  return body + fin;
}

/** The silhouette in local km (u forward, v to the left), one closed polygon shared by the raster and the outline. */
export const SHAPE_OUTLINE = Object.freeze((() => {
  const L = SHAPE_HALF_KM;
  const steps = 26;
  const top = [];
  for (let i = 0; i <= steps; i++) {
    const s = lerp(0.985, -0.86, i / steps);
    top.push([s * L, shapeHalfWidth(s)]);
  }
  const tail = [[-1.47 * L, 2.25], [-1.36 * L, 1.1], [-1.16 * L, 0], [-1.36 * L, -1.1], [-1.47 * L, -2.25]];
  const bottom = top.slice().reverse().map(([u, v]) => [u, -v]);
  return [...top, ...tail, ...bottom].map((p) => Object.freeze(p));
})());

/** A shape-local point at pass k (1..4) in world km. */
export function shapeToWorld(k, [u, v]) {
  const [cx, cy] = TRACK[k - 1];
  const a = TRACK_HEADINGS[k - 1];
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [cx + c * u - s * v, cy + s * u + c * v];
}

// ---- Sphere and camera ----

/** Azimuthal-equidistant km to a 3D point; the sphere centre is (0, 0, -R), the anchor sits at the origin. */
export function surfacePoint(x, y) {
  const rho = Math.hypot(x, y);
  const d = rho / EARTH_KM;
  const k = rho > 1e-9 ? (Math.sin(d) * EARTH_KM) / rho : 1;
  return [x * k, y * k, EARTH_KM * Math.cos(d) - EARTH_KM];
}

/** 3D point on (or near) the sphere back to azimuthal-equidistant km. */
export function surfaceToKm(p) {
  const nx = p[0];
  const ny = p[1];
  const nz = p[2] + EARTH_KM;
  const h = Math.hypot(nx, ny);
  if (h < 1e-12) return [0, 0];
  const d = Math.atan2(h, nz) * EARTH_KM;
  return [(nx / h) * d, (ny / h) * d];
}

const rad = (deg) => (deg * Math.PI) / 180;
const span = (t, [a, b]) => clamp((t - a) / (b - a), 0, 1);

/** How much the camera has crept in after landing: it speeds up with the passes and slows after them. */
function creepAt(t) {
  const passes = BEATS.passes;
  let done = 0;
  for (const [a, b] of passes) done += smoothstep(a - 0.1, b, t);
  const settle = span(t, [BEATS.dive[1], BEATS.passes[0][0]]);
  const after = span(t, [passes[3][1], BEATS.climb[0]]);
  return 0.006 * settle + 0.011 * done + 0.008 * after;
}

/** Camera keys: target on the ground (km), distance from it (km), tilt from nadir and heading (degrees). */
export function cameraAt(t, landingAltKm = PARAMS_SPEC.landingAltKm.default) {
  const tt = clamp(t, 0, DURATION_SEC);
  const dOrbit0 = 5600;
  const dOrbit1 = 5300;
  if (tt <= BEATS.orbit[1]) {
    const u = tt / BEATS.orbit[1];
    return {
      target: [lerp(ORBIT_FROM[0], ORBIT_TO[0], u), lerp(ORBIT_FROM[1], ORBIT_TO[1], u)],
      dist: lerp(dOrbit0, dOrbit1, u),
      tilt: lerp(49, 48, u),
      heading: lerp(9, 7.4, u),
    };
  }
  if (tt <= BEATS.dive[1]) {
    const u = span(tt, BEATS.dive);
    const e = easeInOutSine(u);
    const eT = 1 - (1 - u) ** 3;
    return {
      target: [lerp(ORBIT_TO[0], LANDING_TARGET[0], eT), lerp(ORBIT_TO[1], LANDING_TARGET[1], eT)],
      dist: Math.exp(lerp(Math.log(dOrbit1), Math.log(landingAltKm), e)),
      tilt: 48 * (1 - smoothstep(0.04, 0.88, u)),
      heading: 7.4 * (1 - easeInOutCubic(u)),
    };
  }
  const landed = landingAltKm * (1 - creepAt(tt));
  const turn = -3 * easeInOutSine(span(tt, [BEATS.dive[1], BEATS.climb[0]]));
  if (tt <= BEATS.climb[0]) {
    return { target: [...LANDING_TARGET], dist: landed, tilt: 0, heading: turn };
  }
  const u = span(tt, BEATS.climb);
  const e = u * u * (1.6 - 0.6 * u);
  return {
    target: [LANDING_TARGET[0] + CLIMB_DRIFT[0] * e, LANDING_TARGET[1] + CLIMB_DRIFT[1] * e],
    dist: Math.exp(lerp(Math.log(landed), Math.log(900), e)),
    tilt: 26 * smoothstep(0.15, 1, u),
    heading: turn + 7 * easeInOutSine(u),
  };
}

/** Camera basis and pixel model for one frame. */
export function viewOf(cam, size = FRAME) {
  const [W, H] = size;
  const T = surfacePoint(cam.target[0], cam.target[1]);
  const n = vec3.norm([T[0], T[1], T[2] + EARTH_KM]);
  const eps = 0.01;
  const pe = surfacePoint(cam.target[0] + eps, cam.target[1]);
  const pn = surfacePoint(cam.target[0], cam.target[1] + eps);
  let north = vec3.sub(pn, T);
  north = vec3.norm(vec3.sub(north, vec3.scale(n, vec3.dot(n, north))));
  let east = vec3.sub(pe, T);
  east = vec3.norm(vec3.sub(east, vec3.add(vec3.scale(n, vec3.dot(n, east)), vec3.scale(north, vec3.dot(north, east)))));
  const hd = rad(cam.heading);
  const tl = rad(cam.tilt);
  const h = vec3.add(vec3.scale(north, Math.cos(hd)), vec3.scale(east, Math.sin(hd)));
  const fwd = vec3.norm(vec3.sub(vec3.scale(h, Math.sin(tl)), vec3.scale(n, Math.cos(tl))));
  const up = vec3.norm(vec3.add(vec3.scale(h, Math.cos(tl)), vec3.scale(n, Math.sin(tl))));
  const right = vec3.cross(fwd, up);
  const pos = vec3.sub(T, vec3.scale(fwd, cam.dist));
  const focal = H / 2 / Math.tan(rad(VFOV_DEG) / 2);
  const centre = [pos[0], pos[1], pos[2] + EARTH_KM];
  return {
    size: [W, H],
    pos,
    fwd,
    up,
    right,
    focal,
    cx: W / 2,
    cy: H / 2,
    altKm: Math.hypot(centre[0], centre[1], centre[2]) - EARTH_KM,
    pxPerKm: focal / cam.dist,
    footprintKm: cam.dist / (focal * Math.sqrt(Math.max(0.05, Math.cos(tl)))),
  };
}

/** Ground km to screen pixels; null behind the camera, `hidden` set when the globe itself hides the point. */
export function projectKm(view, x, y) {
  const P = surfacePoint(x, y);
  const vx = P[0] - view.pos[0];
  const vy = P[1] - view.pos[1];
  const vz = P[2] - view.pos[2];
  const zc = vx * view.fwd[0] + vy * view.fwd[1] + vz * view.fwd[2];
  if (zc <= 1e-6) return null;
  const sx = view.cx + (view.focal * (vx * view.right[0] + vy * view.right[1] + vz * view.right[2])) / zc;
  const sy = view.cy - (view.focal * (vx * view.up[0] + vy * view.up[1] + vz * view.up[2])) / zc;
  const facing = (P[0] * vx + P[1] * vy + (P[2] + EARTH_KM) * vz) < 0;
  return { x: sx, y: sy, hidden: !facing };
}

// ---- The pyramid: which tile is loaded is decided by texel size against the ground footprint of a pixel ----

/** Weight of a finer tile given footprint / texel: absent when it would be minified 2.4x or more, full at 1:1. */
export function loadWeight(ratio) {
  return 1 - smoothstep(1.0, 2.4, ratio);
}

const pyramidCache = new Map();
/** When each finer tile starts and finishes loading during the dive (seconds), from the camera, not hand-placed. */
export function pyramidEvents(landingAltKm = PARAMS_SPEC.landingAltKm.default) {
  const key = landingAltKm.toFixed(4);
  if (pyramidCache.has(key)) return pyramidCache.get(key);
  const out = [];
  for (let k = 1; k < PLATES.length; k++) {
    let onset = null;
    let full = null;
    for (let i = 0; i <= 900; i++) {
      const t = lerp(BEATS.orbit[1] - 0.2, BEATS.dive[1] + 0.2, i / 900);
      const w = loadWeight(viewOf(cameraAt(t, landingAltKm)).footprintKm / texelKm(PLATES[k]));
      if (onset === null && w > 0.05) onset = t;
      if (full === null && w > 0.95) full = t;
    }
    out.push(Object.freeze({ level: k, onset: onset ?? BEATS.dive[1], full: full ?? BEATS.dive[1] }));
  }
  const frozen = Object.freeze(out);
  pyramidCache.set(key, frozen);
  return frozen;
}

// ---- Instruments ----

export const SCALE_LADDER = Object.freeze([1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]);
export const SCALE_BAR_MAX_PX = 190;

export function scaleBarOf(pxPerKm) {
  let km = SCALE_LADDER[0];
  for (const v of SCALE_LADDER) if (v * pxPerKm <= SCALE_BAR_MAX_PX) km = v;
  return { km, px: km * pxPerKm, label: `${km} km` };
}

/** Readout text for the camera's height above the ground. */
export function altitudeLabel(altKm) {
  const v = altKm >= 1000 ? Math.round(altKm / 10) * 10 : Math.round(altKm);
  return `${v} km`;
}

/** Image time of pass k (0 = the frame we landed on). */
export function clockOf(k, passMinutes = PARAMS_SPEC.passMinutes.default) {
  const m = 5 * 60 + 36 + k * passMinutes;
  const hh = String(Math.floor(m / 60) % 24).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** The scan front of pass k (1..4) as a northing in km: passes sweep the landing tile from north to south. */
export function frontOf(k, t) {
  const [a, b] = BEATS.passes[k - 1];
  const reach = PLATES[3].half + 12;
  return lerp(PLATES[3].cy + reach, PLATES[3].cy - reach, easeInOutSine(span(t, [a, b])));
}

function window01(t, a, b, fadeIn = 0.25, fadeOut = 0.3) {
  return smoothstep(a, a + fadeIn, t) * (1 - smoothstep(b - fadeOut, b, t));
}

function reticleSearch(t) {
  // brackets wander over the sea with a shrinking swing, then snap onto the anchor with an overshoot
  const [a, b] = BEATS.search;
  const u = span(t, [a, b]);
  const swing = (1 - u) ** 1.6;
  const off = [
    Math.sin(u * 13.1 + 0.7) * 140 * swing,
    Math.cos(u * 9.3 + 0.2) * 80 * swing,
  ];
  const locked = t >= b;
  const snap = locked ? easeOutBack(span(t, [b, b + 0.22]), 2.4) : 0;
  return { offPx: off, sizePx: locked ? lerp(70, 54, snap) : lerp(96, 76, u), locked, snap };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const t = clamp(f / fps, 0, DURATION_SEC);
  void dt;

  const cam = cameraAt(t, params.landingAltKm);
  const view = viewOf(cam);
  const events = pyramidEvents(params.landingAltKm);

  // the pyramid at the frame centre: how far each tile has loaded, the tile frames and the parent grid flashes
  const tiles = PLATES.map((p, k) => {
    if (k === 0) return { level: 0, load: 1, frame: 0, grid: 0 };
    const ev = events[k - 1];
    const load = loadWeight(view.footprintKm / texelKm(p));
    const frameA = smoothstep(ev.onset - 0.32, ev.onset, t) * (1 - smoothstep(ev.full + 0.12, ev.full + 0.5, t));
    const gridA = k >= 2 ? smoothstep(ev.onset - 0.36, ev.onset - 0.12, t) * (1 - smoothstep(ev.onset + 0.1, ev.onset + 0.45, t)) : 0;
    return { level: k, load, frame: frameA, grid: gridA };
  });
  const level = tiles.reduce((acc, tl) => (tl.load > 0.5 ? tl.level : acc), 0);

  // passes: fronts, the soft swath behind each, and how much of each outline has been printed
  const passes = BEATS.passes.map(([a, b], i) => {
    const k = i + 1;
    const front = frontOf(k, t);
    const p = span(t, [a, b]);
    const pts = SHAPE_OUTLINE.map((q) => shapeToWorld(k, q));
    const printed = pts.filter((q) => q[1] > front).length / pts.length;
    return { k, front, p, glow: p > 0 && p < 1 ? Math.sin(Math.PI * p) : 0, printed, clock: clockOf(k, params.passMinutes) };
  });
  let latest = 0;
  for (const ps of passes) if (t >= BEATS.passes[ps.k - 1][0]) latest = ps.k;

  // the range line along the track, the rolling reading and its landing pop
  const rangeP = easeInOutSine(span(t, BEATS.range));
  const landed = t >= BEATS.range[1];
  const rolled = landed ? Math.round(TRACK_KM) : Math.floor(TRACK_KM * rangeP);
  const pop = landed ? Math.exp(-((t - BEATS.range[1]) / 0.12)) : 0;

  // reticles: the orbit lock, the probe on the first shape, the final lock that opens into the title frame
  const search = reticleSearch(t);
  const reticles = {
    orbit: { ...search, alpha: window01(t, BEATS.search[0], 2.45, 0.15, 0.4), at: [-6, -4] },
    probe: {
      alpha: window01(t, BEATS.probe[0], 6.1, 0.1, 0.35),
      lockP: easeOutBack(span(t, [BEATS.probe[1] - 0.12, BEATS.probe[1] + 0.12]), 2.2),
      wander: (1 - span(t, BEATS.probe)) ** 1.5,
      at: [...TRACK[0]],
    },
    final: {
      alpha: smoothstep(BEATS.colour[0] + 0.1, BEATS.colour[0] + 0.3, t),
      lockP: easeOutBack(span(t, [BEATS.colour[0] + 0.1, BEATS.colour[0] + 0.34]), 2.2),
      openP: easeInOutCubic(span(t, BEATS.title)),
      at: [...TRACK[3]],
    },
  };

  const strip = STRIP.map((s) => ({ text: s.text, alpha: window01(t, s.t0, s.t1, 0.18, 0.28) })).filter((s) => s.alpha > 0.001);

  return {
    styleState: {
      id: CARD_ID,
      t,
      fps,
      frame: f,
      params,
      cam,
      view,
      altLabel: altitudeLabel(view.altKm),
      scaleBar: scaleBarOf(view.pxPerKm),
      level,
      tiles,
      events,
      grey: smoothstep(1.9, 3.5, t) * (1 - 0.55 * smoothstep(8.3, DURATION_SEC, t)),
      atmosphere: smoothstep(700, 4200, view.altKm),
      colourBack: easeOutCubic(span(t, BEATS.colour)),
      instrumentsIn: smoothstep(0.1, 0.5, t),
      clockIn: smoothstep(3.7, 4.1, t),
      clock: clockOf(latest, params.passMinutes),
      latest,
      passes,
      range: {
        p: rangeP,
        alpha: smoothstep(BEATS.range[0] - 0.12, BEATS.range[0], t),
        rolled,
        landed,
        pop,
        totalKm: Math.round(TRACK_KM),
        label: `${params.passMinutes * 3} 分钟`,
        note: `${clockOf(1, params.passMinutes)} · ${clockOf(4, params.passMinutes)}`,
      },
      reticles,
      strip,
      title: { p: easeOutCubic(span(t, [BEATS.title[0] + 0.2, BEATS.title[1] + 0.25])) },
    },
  };
}
