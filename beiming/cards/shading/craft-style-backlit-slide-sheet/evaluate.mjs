// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 archive-lighttable 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/archive-lighttable/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/backlit-slide-sheet data evaluator: one integer-frame clock for a backlit sorting table seen by one
// continuous camera. A magnifier is set down on a glass plate (the negative develops inside the glass, then the
// camera falls through the glass into the photograph), lifted, set down on an echo-sounder strip (one row lights,
// a depth gauge counts down to the echo), and the camera pulls back over the whole table into a catalogue list.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-backlit-slide-sheet';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 90 BPM: one beat is 2/3 s, exactly 16 frames at 24 fps, so every cue lands on a whole frame. */
export const BEAT = 2 / 3;
const onBeat = (n) => n * BEAT;

export const PARAMS_SPEC = Object.freeze({
  signalColor: { type: 'color', unit: 'none', space: 'display', default: '#F25C22', coupling: 'view-transform' },
  loupeMag: { type: 'number', unit: 'none', range: [1.6, 4], default: 2.5, coupling: 'none' },
  lensDistortion: { type: 'number', unit: 'none', range: [0, 0.35], default: 0.15, coupling: 'none' },
  tableGlow: { type: 'number', unit: 'none', range: [0.8, 1], default: 0.96, coupling: 'view-transform' },
  grain: { type: 'number', unit: 'none', range: [0, 0.06], default: 0.018, coupling: 'none' },
});

/** Reference raster; camera zoom is "screen px per world unit" at this width and scales with the output width. */
export const REF = Object.freeze({ w: 1280, h: 720 });

/** Cue sheet in seconds, every entry on the half-beat grid. */
export const CUE = Object.freeze({
  lampSteady: onBeat(1),
  drop1: onBeat(2),
  develop: Object.freeze([onBeat(2.5), onBeat(3.5)]),
  push1: Object.freeze([onBeat(3.5), onBeat(5)]),
  ring1: onBeat(5),
  label1: onBeat(5.5),
  rise1: Object.freeze([onBeat(6.5), onBeat(8)]),
  lift1: onBeat(7),
  drop2: onBeat(8.5),
  push2: Object.freeze([onBeat(9), onBeat(10)]),
  band: onBeat(10),
  gauge: Object.freeze([onBeat(10.5), onBeat(11.5)]),
  ring2: onBeat(11.5),
  pullBack: Object.freeze([onBeat(12), onBeat(13.5)]),
  index: onBeat(12.5),
  title: onBeat(13),
});

/** Seconds a magnifier takes to settle onto (or come up off) the glass, and how much bigger it looks in the air. */
export const SETTLE_SEC = 0.4;
export const AIR_SCALE = 0.35;
/** Magnifier lens radius in world units (the acrylic skirt reaches 1.3 of it). */
export const LENS_RADIUS = 320;

// ---------------------------------------------------------------- the table and what lies on it

/** Light panel (world units), its aluminium rim width, then the dark desk. */
export const DESK = Object.freeze({ x0: -1860, y0: -1080, x1: 2100, y1: 1060, rim: 90 });

// One world unit = one texel at k = 1. Order = stacking order on the glass (first is lowest).
export const ITEMS = Object.freeze([
  Object.freeze({ id: 'sounder', no: '02', name: '导航', code: '57.0614·2', kind: 'paper', c: [-460, 600], rotDeg: 2, k: 1, size: [2000, 560] }),
  Object.freeze({ id: 'strip', no: '04', name: '短片', code: '57.0612·3', kind: 'film', c: [1300, 470], rotDeg: -3, k: 1, size: [1400, 360] }),
  Object.freeze({ id: 'cable', no: '03', name: '回复', code: '57.0615·1', kind: 'paper', c: [1290, -470], rotDeg: 4, k: 1, size: [1100, 860] }),
  Object.freeze({ id: 'slide', no: '05', name: '样片', code: '57.0601·5', kind: 'slide', c: [300, -560], rotDeg: -6, k: 1, size: [560, 560] }),
  Object.freeze({ id: 'plate', no: '01', name: '远洋', code: '57.0614·1', kind: 'negative', c: [-920, -360], rotDeg: -2.5, k: 1, size: [1600, 1150] }),
]);
export const ITEM = Object.freeze(Object.fromEntries(ITEMS.map((it) => [it.id, it])));

// Photograph on the plate (texels): horizon row, the boat's waterline, the animal under the surface.
export const PHOTO = Object.freeze({
  horizon: 470,
  boat: Object.freeze({ x0: 470, y0: 330, x1: 730, y1: 530, waterline: 506 }),
  shape: Object.freeze({ x0: 300, y0: 720, x1: 1520, y1: 1060, head: Object.freeze([470, 880]), row: 880 }),
});

// Echo-sounder strip (texels): depth scale, echo, the row that lights, the gauge column.
export const SOUNDER = Object.freeze({
  surfaceRow: 64,
  texPerMetre: 0.3,
  echo: Object.freeze({ x0: 820, x1: 1560, xc: 1180, depthM: 860 }),
  band: Object.freeze([600, 296, 1760, 384]),
  gaugeX: 1150,
  tickM: 100,
});
export const rowOfDepth = (m) => SOUNDER.surfaceRow + SOUNDER.texPerMetre * m;

const DEG = Math.PI / 180;

/** Item texel -> world. */
export function texelToWorld(item, u, v) {
  const a = item.rotDeg * DEG;
  const lx = (u - item.size[0] / 2) * item.k;
  const ly = (v - item.size[1] / 2) * item.k;
  return [item.c[0] + lx * Math.cos(a) - ly * Math.sin(a), item.c[1] + lx * Math.sin(a) + ly * Math.cos(a)];
}

/** World -> item texel. */
export function worldToTexel(item, x, y) {
  const a = -item.rotDeg * DEG;
  const dx = x - item.c[0];
  const dy = y - item.c[1];
  return [(dx * Math.cos(a) - dy * Math.sin(a)) / item.k + item.size[0] / 2, (dx * Math.sin(a) + dy * Math.cos(a)) / item.k + item.size[1] / 2];
}

// ---------------------------------------------------------------- monotone key tracks

/**
 * Steffen's monotone cubic through [t, v] keys: no overshoot between keys, flat at local extrema and at both
 * ends, so every glide eases in and out and every hold is a true hold.
 */
export function monotoneTrack(keys) {
  const n = keys.length;
  const ts = keys.map((k) => k[0]);
  const vs = keys.map((k) => k[1]);
  const h = [];
  const s = [];
  for (let i = 0; i < n - 1; i++) {
    h.push(ts[i + 1] - ts[i]);
    if (!(h[i] > 0)) throw new Error(`${CARD_ID}: track keys must be strictly increasing in time`);
    s.push((vs[i + 1] - vs[i]) / h[i]);
  }
  const m = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    if (s[i - 1] * s[i] <= 0) continue;
    const p = (s[i - 1] * h[i] + s[i] * h[i - 1]) / (h[i - 1] + h[i]);
    m[i] = 2 * Math.sign(s[i]) * Math.min(Math.abs(s[i - 1]), Math.abs(s[i]), 0.5 * Math.abs(p));
  }
  return (t) => {
    if (t <= ts[0]) return vs[0];
    if (t >= ts[n - 1]) return vs[n - 1];
    let i = 0;
    while (t > ts[i + 1]) i++;
    const x = (t - ts[i]) / h[i];
    const x2 = x * x;
    const x3 = x2 * x;
    return (2 * x3 - 3 * x2 + 1) * vs[i] + (x3 - 2 * x2 + x) * h[i] * m[i] + (-2 * x3 + 3 * x2) * vs[i + 1] + (x3 - x2) * h[i] * m[i + 1];
  };
}

const pairTrack = (keys) => {
  const a = monotoneTrack(keys.map(([t, p]) => [t, p[0]]));
  const b = monotoneTrack(keys.map(([t, p]) => [t, p[1]]));
  return (t) => [a(t), b(t)];
};

// ---------------------------------------------------------------- camera

export const LOUPE_SPOTS = Object.freeze({
  plate: Object.freeze([625, 480]),
  sounder: Object.freeze([SOUNDER.gaugeX, 280]),
});
const L1 = texelToWorld(ITEM.plate, ...LOUPE_SPOTS.plate);
const L2 = texelToWorld(ITEM.sounder, ...LOUPE_SPOTS.sounder);
// Final framing: the panel sits top-left, the desk shows on the right (catalogue list) and below (title).
const END_Z = 0.225;
const END_C = [DESK.x0 - DESK.rim + (REF.w / 2 - 22) / END_Z, DESK.y0 - DESK.rim + (REF.h / 2 - 22) / END_Z];
const off = (p, dx, dy) => [p[0] + dx, p[1] + dy];

// [t, centre (world), zoom (px per world unit at 1280 wide), roll (deg)]. Roll levels the item being read.
export const CAMERA_KEYS = Object.freeze([
  [0, off(L1, 330, 120), 0.4, -4],
  [CUE.drop1, off(L1, 30, 10), 0.56, 1.8],
  [CUE.push1[0], L1, 0.6, -ITEM.plate.rotDeg],
  [CUE.push1[1], L1, 3, -ITEM.plate.rotDeg],
  [CUE.rise1[0], L1, 3, -ITEM.plate.rotDeg],
  [CUE.rise1[1], [(L1[0] + L2[0]) / 2 + 60, (L1[1] + L2[1]) / 2 - 40], 0.42, 0.4],
  [CUE.drop2, off(L2, -30, -20), 0.56, -1.6],
  [CUE.push2[0], L2, 0.6, -ITEM.sounder.rotDeg],
  [CUE.push2[1], L2, 1.3, -ITEM.sounder.rotDeg],
  [CUE.pullBack[0], L2, 1.3, -ITEM.sounder.rotDeg],
  [CUE.pullBack[1], END_C, END_Z, 0],
  [DURATION_SEC, off(END_C, 24, 0), END_Z * 0.982, 0],
].map((k) => Object.freeze(k)));

const camCentre = pairTrack(CAMERA_KEYS.map((k) => [k[0], k[1]]));
const camLogZoom = monotoneTrack(CAMERA_KEYS.map((k) => [k[0], Math.log(k[2])]));
const camRoll = monotoneTrack(CAMERA_KEYS.map((k) => [k[0], k[3]]));

/** Camera at time t: centre (world), zoom at the reference width, roll (radians). */
export function cameraAt(t) {
  const [x, y] = camCentre(t);
  return { x, y, z: Math.exp(camLogZoom(t)), roll: camRoll(t) * DEG };
}

// ---------------------------------------------------------------- the magnifier

// Each visit: where it is set down, when it lands and comes up, and how the view through the glass departs from the
// physical magnification (gain multiplies loupeMag x zoom; pan moves the inside view across the item, in texels).
const VISITS = Object.freeze([
  Object.freeze({
    item: 'plate',
    at: LOUPE_SPOTS.plate,
    land: CUE.drop1,
    lift: CUE.lift1,
    gain: monotoneTrack([[CUE.push1[0], 0], [CUE.push1[1], Math.log(1 / 7.5)], [CUE.rise1[0], Math.log(1 / 7.5)], [CUE.rise1[1], 0]]),
    pan: pairTrack([[CUE.push1[0], [0, 0]], [CUE.push1[1], [155, 200]], [CUE.rise1[0], [180, 195]], [CUE.rise1[1], [0, 0]]]),
  }),
  Object.freeze({
    item: 'sounder',
    at: LOUPE_SPOTS.sounder,
    land: CUE.drop2,
    lift: null,
    gain: monotoneTrack([[CUE.push2[0], 0], [CUE.push2[1], Math.log(0.55)], [CUE.pullBack[0], Math.log(0.55)], [CUE.pullBack[1], 0]]),
    pan: pairTrack([[CUE.push2[0], [0, 0]], [CUE.push2[1], [-170, -10]], [CUE.ring2, [10, -10]], [CUE.pullBack[0], [20, -10]], [CUE.pullBack[1], [0, 0]]]),
  }),
]);

const span = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const ease = (t, a, b) => easeInOutCubic(span(t, a, b));

/** Near-ness of a photograph row: 0 at the horizon, 1 at the bottom edge of the plate (the sea is a ground plane). */
export function nearness(v) {
  return clamp((v - PHOTO.horizon) / (ITEM.plate.size[1] - PHOTO.horizon), 0, 1);
}

function photoMotion(t) {
  const enter = ease(t, CUE.push1[0] + 0.25, CUE.push1[1]) * (1 - ease(t, CUE.rise1[0], CUE.rise1[0] + 0.5));
  const travel = ease(t, CUE.push1[0] + 0.3, CUE.rise1[0] + 0.3);
  return {
    enter,
    focusN: nearness(PHOTO.boat.waterline),
    dolly: 0.42 * travel,
    shift: [-80 * travel, -36 * travel],
    shapeDrift: [64 * ease(t, CUE.push1[0], CUE.rise1[1]), 5 * travel],
    boatDrift: [-18 * travel, 2.5 * Math.sin(t * 2 * Math.PI / 1.7)],
  };
}

/** Magnifier state at time t for camera cam. Radii and scales are at the reference width. */
export function loupeAt(t, cam, params) {
  let visit = -1;
  for (let i = 0; i < VISITS.length; i++) {
    const v = VISITS[i];
    if (t >= v.land - SETTLE_SEC && (v.lift === null || t <= v.lift + SETTLE_SEC)) visit = i;
  }
  if (visit < 0) return { on: false, visit: -1 };
  const v = VISITS[visit];
  const item = ITEM[v.item];
  const down = easeOutCubic(span(t, v.land - SETTLE_SEC, v.land));
  const up = v.lift === null ? 0 : easeOutCubic(span(t, v.lift, v.lift + SETTLE_SEC));
  const alpha = down * (1 - smoothstep(0, 1, up));
  const air = 1 + AIR_SCALE * (1 - down) + AIR_SCALE * up;
  const [wx, wy] = texelToWorld(item, ...v.at);
  const [pu, pv] = v.pan(t);
  const [icx, icy] = texelToWorld(item, v.at[0] + pu, v.at[1] + pv);
  const gain = Math.exp(v.gain(t));
  const base = params.lensDistortion;
  let kappa;
  let develop = 0;
  let photo = null;
  let band = null;
  if (visit === 0) {
    kappa = base * (1 - ease(t, CUE.push1[0] + 0.2, CUE.push1[1] - 0.3) + ease(t, CUE.rise1[0] + 0.2, CUE.rise1[1]));
    // Develop front radius in lens radii: grows from the centre past the rim, then the whole lens stays positive.
    develop = t < CUE.develop[0] ? 0 : Math.min(1.3, 1.3 * easeInOutCubic(span(t, CUE.develop[0], CUE.develop[1])));
    photo = photoMotion(t);
  } else {
    kappa = base * (1 - 0.72 * ease(t, CUE.push2[0], CUE.push2[1]) + 0.72 * ease(t, CUE.pullBack[0], CUE.pullBack[1]));
    const lit = easeOutCubic(span(t, CUE.band, CUE.band + 0.45));
    const dim = 0.42 * ease(t, CUE.band, CUE.band + 0.35) * (1 - ease(t, CUE.pullBack[0], CUE.pullBack[0] + 0.6));
    band = { lit: lit * (1 - ease(t, CUE.pullBack[0] + 0.3, CUE.pullBack[1])), dim };
  }
  return {
    on: alpha > 0.001,
    visit,
    item: v.item,
    alpha,
    air,
    wx,
    wy,
    icx,
    icy,
    radius: LENS_RADIUS,
    // Inside the glass: px per world unit (reference width). In the air the lens also reads bigger.
    scale: params.loupeMag * cam.z * gain * air,
    kappa: Number(kappa.toFixed(6)),
    develop,
    photo,
    band,
  };
}

/** Lamp level: two starter flickers, then steady from the first beat. */
export function lampAt(t) {
  const blink = (a, b, lvl) => (t >= a && t < b ? lvl * Math.sin(Math.PI * (t - a) / (b - a)) : 0);
  const steady = smoothstep(CUE.lampSteady - 0.06, CUE.lampSteady + 0.08, t);
  return clamp(Math.max(blink(0.11, 0.21, 0.5), blink(0.33, 0.43, 0.82), steady), 0, 1);
}

// ---------------------------------------------------------------- reveals (marks, readings, list)

/** Depth shown by the gauge at time t (whole metres). */
export function gaugeDepthAt(t) {
  return Math.round(SOUNDER.echo.depthM * easeOutCubic(span(t, CUE.gauge[0], CUE.gauge[1])));
}

function reveals(t) {
  const fade = (a, b) => 1 - ease(t, a, b);
  return {
    header1: ease(t, 0.9, 1.25) * fade(CUE.rise1[0] + 0.2, CUE.rise1[0] + 0.5),
    header2: ease(t, CUE.drop2 - 0.2, CUE.drop2 + 0.15) * fade(CUE.pullBack[0] + 0.15, CUE.pullBack[0] + 0.45),
    corners: ease(t, CUE.drop1 + 0.1, CUE.drop1 + 0.4) * fade(CUE.push1[0] + 0.25, CUE.push1[0] + 0.55),
    magReadout: easeOutCubic(span(t, CUE.drop1 + 0.2, CUE.drop1 + 0.6)) * fade(CUE.push1[0] + 0.1, CUE.push1[0] + 0.4),
    ring1: easeOutCubic(span(t, CUE.ring1, CUE.ring1 + 0.45)),
    label1: easeOutCubic(span(t, CUE.label1, CUE.label1 + 0.4)),
    out1: fade(CUE.rise1[0], CUE.rise1[0] + 0.3),
    underline: easeInOutCubic(span(t, CUE.band + 0.1, CUE.band + 0.55)),
    gauge: span(t, CUE.gauge[0], CUE.gauge[1]),
    gaugeDepth: gaugeDepthAt(t),
    gaugeLanded: t >= CUE.gauge[1],
    card2: easeOutCubic(span(t, CUE.gauge[0] - 0.1, CUE.gauge[0] + 0.3)) * fade(CUE.index - 0.05, CUE.index + 0.25),
    ring2: easeOutCubic(span(t, CUE.ring2, CUE.ring2 + 0.4)),
    out2: fade(CUE.pullBack[0] + 0.25, CUE.pullBack[0] + 0.6),
    tags: Object.fromEntries(ITEMS.map((it) => [it.id, ease(t, ...TAG_IN[it.id])])),
    index: ITEMS.map((_, i) => easeInOutCubic(span(t, CUE.index + 0.07 * INDEX_ORDER_POS[i], CUE.index + 0.07 * INDEX_ORDER_POS[i] + 0.45))),
    title: easeOutCubic(span(t, CUE.title, CUE.title + 0.35)),
  };
}

// When each world-anchored tag shows: as the camera pulls back over the table (headers carry the item before that).
const TAG_IN = Object.freeze({
  plate: [CUE.pullBack[0], CUE.pullBack[0] + 0.25],
  sounder: [CUE.pullBack[0] + 0.05, CUE.pullBack[0] + 0.3],
  strip: [CUE.pullBack[0] + 0.05, CUE.pullBack[0] + 0.3],
  slide: [CUE.pullBack[0] + 0.1, CUE.pullBack[0] + 0.35],
  cable: [CUE.pullBack[0] + 0.15, CUE.pullBack[0] + 0.4],
});
/** Catalogue order (by number) and each ITEMS entry's row in it. */
export const INDEX_ORDER = Object.freeze([...ITEMS].sort((a, b) => a.no.localeCompare(b.no)).map((it) => it.id));
const INDEX_ORDER_POS = ITEMS.map((it) => INDEX_ORDER.indexOf(it.id));

/** The readings carried into the catalogue list (font role per run is fixed by the renderer). */
export const INDEX_READING = Object.freeze({ plate: '未能识别', sounder: '860 m', cable: '已发送', strip: '57.0612·3', slide: '57.0601·5' });

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const cam = cameraAt(t);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      actName: timing.stage.name,
      params,
      lamp: lampAt(t),
      cam,
      loupe: loupeAt(t, cam, params),
      reveal: reveals(t),
    },
  };
}

export { lerp };
