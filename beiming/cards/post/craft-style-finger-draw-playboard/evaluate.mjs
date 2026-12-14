// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 telestrator 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/telestrator/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/finger-draw-playboard (手绘战术标注), data side. A code-built harbour regatta is the "match footage": three
// junks race for the harbour mouth, seen by a high side camera (A) and a lighthouse camera (B). The edit sheet turns
// that footage into an analysis segment — play, tape back, stop, draw on the picture, play slow, stop again, then a
// two-angle stop on the crossing frame. Every overlay lives in world metres on the water plane, so it is projected by
// the very camera (and the very punch-in) that draws the boats. Every number on screen is measured from the same
// world model: gap and clearance in metres, the stopwatch in counted source frames, the score on the crossing frame.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-finger-draw-playboard';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
/** Design canvas; renderCanvas scales once to the host size. */
export const FRAME = Object.freeze([1280, 720]);
/** The code-built footage runs at its own frame rate; the clock and stopwatch count these frames. */
export const SOURCE_FPS = 30;

export const PARAMS_SPEC = Object.freeze({
  oursColor: { type: 'color', unit: 'none', space: 'display', default: '#FFD21F', coupling: 'view-transform' },
  rivalColor: { type: 'color', unit: 'none', space: 'display', default: '#45D3F6', coupling: 'view-transform' },
  spaceColor: { type: 'color', unit: 'none', space: 'display', default: '#F4473B', coupling: 'view-transform' },
  freezeDesat: { type: 'number', unit: 'none', range: [0, 0.8], default: 0.42, coupling: 'none' },
  punch: { type: 'number', unit: 'none', range: [1, 1.08], default: 1.035, coupling: 'none' },
  grain: { type: 'number', unit: 'none', range: [0, 0.08], default: 0.03, coupling: 'none' },
});

// ---- World (metres; y up, the water is y = 0, boats race toward -z). ----

export const HARBOUR = Object.freeze({
  mouthZ: -1, // the finish line runs between the two lighthouses
  lightX: 13.5,
  armFront: 1.6,
  armBack: -3.6,
  armHeight: 2.4,
  armOuter: 150,
  quayZ: -58,
});

export const HULL = Object.freeze({ length: 9.2, beam: 2.7, freeboard: 1.05, mast: 8.4 });

/** Source seconds over which each boat runs its quadratic course (control points in [x, z]). */
export const COURSE_SEC = 4.4;

export const BOATS = Object.freeze([
  Object.freeze({ id: 'yuan', name: '远航', no: 7, role: 'ours', course: [[12, 41], [3.6, 17], [1.0, -11]] }),
  Object.freeze({ id: 'dao', name: '导航', no: 3, role: 'rival', course: [[-2.6, 22.5], [-6.2, 10], [-10.2, -8]] }),
  Object.freeze({ id: 'wu', name: '吴淞', no: 5, role: 'rival', course: [[7.4, 21.5], [9.0, 9.5], [9.4, -8]] }),
]);
const BOAT_BY_ID = Object.fromEntries(BOATS.map((b) => [b.id, b]));

/** Position, unit heading and speed of a boat at source time s (the course extends smoothly past its ends). */
export function boatAt(id, s) {
  const [p0, p1, p2] = BOAT_BY_ID[id].course;
  const u = s / COURSE_SEC;
  const a = (1 - u) * (1 - u);
  const b = 2 * u * (1 - u);
  const c = u * u;
  const x = a * p0[0] + b * p1[0] + c * p2[0];
  const z = a * p0[1] + b * p1[1] + c * p2[1];
  const dx = (2 * (1 - u) * (p1[0] - p0[0]) + 2 * u * (p2[0] - p1[0])) / COURSE_SEC;
  const dz = (2 * (1 - u) * (p1[1] - p0[1]) + 2 * u * (p2[1] - p1[1])) / COURSE_SEC;
  const v = Math.hypot(dx, dz) || 1;
  return { x, z, hx: dx / v, hz: dz / v, speed: v };
}

/** Bow and stern points on the centreline. */
export function hullLine(id, s) {
  const p = boatAt(id, s);
  const h = HULL.length / 2;
  return [[p.x + p.hx * h, p.z + p.hz * h], [p.x - p.hx * h, p.z - p.hz * h]];
}

function segDist(a0, a1, b0, b1) {
  const pt = (p, q0, q1) => {
    const ux = q1[0] - q0[0];
    const uz = q1[1] - q0[1];
    const k = clamp(((p[0] - q0[0]) * ux + (p[1] - q0[1]) * uz) / (ux * ux + uz * uz || 1), 0, 1);
    return Math.hypot(p[0] - q0[0] - ux * k, p[1] - q0[1] - uz * k);
  };
  return Math.min(pt(a0, b0, b1), pt(a1, b0, b1), pt(b0, a0, a1), pt(b1, a0, a1));
}

/** Free water between two hulls (centreline distance minus one full beam). */
export function hullGap(idA, idB, s) {
  const [a0, a1] = hullLine(idA, s);
  const [b0, b1] = hullLine(idB, s);
  return segDist(a0, a1, b0, b1) - HULL.beam;
}

/** The first source frame on which a boat's bow is on or past the mouth line. */
export function crossingFrame(id) {
  for (let n = 0; n < SOURCE_FPS * COURSE_SEC * 2; n++) {
    if (hullLine(id, n / SOURCE_FPS)[0][1] <= HARBOUR.mouthZ) return n;
  }
  return -1;
}

// ---- Cameras. Both see the same world; A pans a little with the leader, B is a fixed high reverse on the quay. ----

export const CAMS = Object.freeze({
  A: Object.freeze({ eye: [44, 31, 60], target: [1, 0, 9], fov: 37, follow: 0.22 }),
  B: Object.freeze({ eye: [-28, 34, -46], target: [3, 0, 8], fov: 34, follow: 0 }),
});

export function cameraPose(key, s) {
  const c = CAMS[key];
  const lead = boatAt('yuan', s);
  const ref = boatAt('yuan', 1.6);
  const tx = c.target[0] + c.follow * (lead.x - ref.x);
  const tz = c.target[2] + c.follow * (lead.z - ref.z);
  return { eye: c.eye, target: [tx, 0, tz], fov: c.fov };
}

export function viewProj(key, s) {
  const p = cameraPose(key, s);
  return mat4.mul(mat4.perspective(p.fov, FRAME[0] / FRAME[1], 0.5, 4000), mat4.lookAt(p.eye, p.target, [0, 1, 0]));
}

/** World point -> picture pixel of camera `key` (before any punch-in or window slice). */
export function toPicture(key, s, pt) {
  const q = projectPerspective(pt, viewProj(key, s), FRAME[0], FRAME[1]);
  return [q.x, q.y];
}

// ---- Measured facts (computed once from the world, never typed in). ----

export const SRC = Object.freeze({
  f1: 39, // freeze one: the middle opens
  f2: 57, // freeze two: 18 counted frames later
  cross: crossingFrame('yuan'),
});
export const S1 = SRC.f1 / SOURCE_FPS;
export const S2 = SRC.f2 / SOURCE_FPS;
export const S_CROSS = SRC.cross / SOURCE_FPS;

export const FACTS = Object.freeze({
  gapM: Math.round(hullGap('dao', 'wu', S1)),
  stopwatchSec: (SRC.f2 - SRC.f1) / SOURCE_FPS,
  clearanceM: Math.round(Math.min(hullGap('yuan', 'dao', S_CROSS), hullGap('yuan', 'wu', S_CROSS))),
  nearRival: hullGap('yuan', 'dao', S_CROSS) < hullGap('yuan', 'wu', S_CROSS) ? 'dao' : 'wu',
  scoreBefore: [4, 4],
  raceClockBase: 192,
});

// ---- Edit sheet (film seconds). Every freeze follows play; cuts are hard, between segments only the wipe. ----

export const EDIT = Object.freeze({
  live: [0, 1.8],
  rewind: [1.8, 2.3],
  freeze1: [2.3, 4.3],
  slow: [4.3, 5.3],
  freeze2: [5.3, 7.1],
  wipe: [7.1, 7.44],
  splitPlay: [7.27, 8.1],
  freeze3: [8.1, 10],
});
export const LIVE_S0 = 0.2;
export const REWIND_FROM = LIVE_S0 + EDIT.live[1] - EDIT.live[0];
export const SLOW_RATE = (S2 - S1) / (EDIT.slow[1] - EDIT.slow[0]);
export const SPLIT_RATE = Object.freeze({ A: 1, B: 0.7 });
export const PUNCH = Object.freeze({ inSec: 0.35, creep: 0.012 });
export const FLASH = Object.freeze({ sec: 0.1, alpha: 0.55 });
export const TRAIL_SEC = 0.6;

/** Split windows: each is a 1:1 vertical slice of its own full camera frame. */
export const SPLIT = Object.freeze({
  divider: 4,
  A: Object.freeze({ rect: [0, 0, 638, 720], sliceX: 340 }),
  B: Object.freeze({ rect: [642, 0, 638, 720], sliceX: 280 }),
});

/** Drawing beats inside each freeze (seconds after the freeze starts): who, then what, then the one-line finding. */
export const BEATS = Object.freeze({
  freeze1: Object.freeze({ ringOurs: [0.08, 0.4], nameOurs: [0.3, 0.55], ringsRival: [0.5, 0.8], link: [0.6, 0.9], patch: [0.8, 1.1], label: [1.1, 1.35] }),
  freeze2: Object.freeze({ ringOurs: [-0.01, 0], chalk: [0.08, 0.4], plan: [0.3, 0.75], ringRival: [0.6, 0.85], drift: [0.7, 1.0], label: [0.95, 1.2] }),
  freeze3: Object.freeze({ ringOurs: [-0.01, 0], path: [0.1, 0.5], ringRival: [0.4, 0.65], nameOurs: [0.5, 0.75], label: [0.6, 0.85] }),
});

export const TEXT = Object.freeze({
  show: '回航',
  showEn: 'HARBOUR RACE',
  modes: Object.freeze({ live: 'LIVE', ana: 'ANALYSIS', rep: 'REPLAY' }),
  rewind: 'REWIND',
  stopUnit: 'SEC',
  cams: Object.freeze({ A: ['A', 'MAIN CAMERA'], B: ['B', 'QUAY CAMERA'] }),
  oursEn: 'NO. 7',
  gapEn: 'THE MIDDLE WAS LEFT OPEN',
  driftEn: 'DAOHANG NEVER CLOSED',
  clearEn: 'METRES TO SPARE',
});

// ---- Helpers. ----

const span = (x, a, b) => clamp((x - a) / (b - a), 0, 1);
const within = (t, [a, b]) => t >= a && t < b;

function sourceTimeFull(t) {
  if (t < EDIT.rewind[0]) return LIVE_S0 + t;
  if (t < EDIT.freeze1[0]) return lerp(REWIND_FROM, S1, easeInOutCubic(span(t, EDIT.rewind[0], EDIT.rewind[1])));
  if (t < EDIT.slow[0]) return S1;
  if (t < EDIT.freeze2[0]) return S1 + (t - EDIT.slow[0]) * SLOW_RATE;
  return S2;
}

function splitSourceTime(key, t) {
  return S_CROSS - Math.max(0, EDIT.freeze3[0] - t) * SPLIT_RATE[key];
}

export function sourceFrameOf(s) {
  return Math.round(s * SOURCE_FPS);
}

function clockText(s, icon) {
  const n = sourceFrameOf(s);
  const sec = n / SOURCE_FPS;
  const whole = Math.floor(sec + 1e-9);
  const cs = Math.round((sec - whole) * 100);
  const two = (v) => String(v).padStart(2, '0');
  return { icon, frameNo: n + 1, text: `${two(whole)}.${two(cs)}S  F${String(n + 1).padStart(3, '0')}` };
}

function raceClock(s) {
  const secs = FACTS.raceClockBase + Math.floor(Math.max(0, s));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}

/** Punch-in: 1.035 -> 1 over 0.35 s, then a slow creep for the rest of the hold. */
function punchZoom(t, [a, b], p) {
  const k = easeOutCubic(span(t, a, a + PUNCH.inSec));
  const creep = 1 + PUNCH.creep * span(t, a + PUNCH.inSec, b);
  return lerp(p.punch, 1, k) * creep;
}

function freezeAmount(t, [a, b]) {
  return within(t, [a, b]) ? span(t, a, a + 0.12) : 0;
}

function beat(t, t0, [a, b]) {
  return span(t - t0, a, b);
}

function gapPatch(s) {
  const [d0, d1] = hullLine('dao', s);
  const [w0, w1] = hullLine('wu', s);
  const dao = boatAt('dao', s);
  const wu = boatAt('wu', s);
  const side = HULL.beam * 0.75;
  // the inner flank of each rival, pushed 7 m ahead toward the mouth: the water nobody covers
  const ahead = 7;
  return [
    [d1[0] + dao.hz * -side, d1[1] + dao.hx * side],
    [d0[0] - dao.hz * side + dao.hx * ahead, d0[1] + dao.hx * side + dao.hz * ahead],
    [w0[0] + wu.hz * side + wu.hx * ahead, w0[1] - wu.hx * side + wu.hz * ahead],
    [w1[0] + wu.hz * side, w1[1] - wu.hx * side],
  ];
}

function coursePoints(id, s0, s1, n = 24) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const p = boatAt(id, lerp(s0, s1, i / n));
    out.push([p.x, p.z]);
  }
  return out;
}

function windowState(key, s, rect, sliceX, extra = {}) {
  return { cam: key, s, rect, sliceX, zoom: 1, focus: null, freeze: 0, spot: null, jitter: 0, overlays: [], ...extra };
}

// ---- Main entry. ----

export function evaluate(ctx, params, frame, dt = 0) {
  const p = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, params);
  const timing = frameToTime(frame, NATIVE_FPS, DURATION_SEC);
  const t = clamp(timing.t, 0, DURATION_SEC - 1e-6);
  const f = timing.frame;
  const labels = [];
  const windows = [];
  let segKey;
  let mode = 'ana';
  let clock = null;
  let stopwatch = null;
  let rewind = null;
  let flash = 0;

  const split = t >= EDIT.splitPlay[0];
  if (!split) {
    const s = sourceTimeFull(t);
    const win = windowState('A', s, [0, 0, FRAME[0], FRAME[1]], 0);
    windows.push(win);
    const gapMid = (() => {
      const q = gapPatch(S1);
      return [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
    })();
    if (t < EDIT.live[1]) {
      segKey = 'live';
      mode = 'live';
    } else if (t < EDIT.rewind[1]) {
      segKey = 'rewind';
      const k = span(t, EDIT.rewind[0], EDIT.rewind[1]);
      win.jitter = Math.round((hash1d(f, 'tape') - 0.5) * 18);
      rewind = {
        k,
        bars: [0, 1, 2, 3].map((i) => ({
          y: ((hash1d(i, 'bar') * FRAME[1] + (t - EDIT.rewind[0]) * (240 + 90 * i)) % FRAME[1]),
          h: 6 + Math.round(hash1d(i * 7 + f, 'barh') * 10),
          a: 0.35 + 0.4 * hash1d(i + f * 3, 'bara'),
        })),
      };
      clock = clockText(s, 'rewind');
    } else if (t < EDIT.freeze1[1]) {
      segKey = 'freeze1';
      const t0 = EDIT.freeze1[0];
      const B = BEATS.freeze1;
      win.freeze = freezeAmount(t, EDIT.freeze1);
      win.zoom = punchZoom(t, EDIT.freeze1, p);
      win.focus = [gapMid[0], 0, gapMid[1] + 2];
      win.spot = { at: [gapMid[0] + 1, 0, gapMid[1] + 4], rx: 330, ry: 190, k: span(t - t0, 0.05, 0.35) };
      flash = FLASH.alpha * (1 - span(t, t0, t0 + FLASH.sec));
      win.overlays.push(
        { kind: 'ring', boat: 'yuan', role: 'ours', k: beat(t, t0, B.ringOurs), s },
        { kind: 'ring', boat: 'dao', role: 'rival', k: beat(t, t0, B.ringsRival), s },
        { kind: 'ring', boat: 'wu', role: 'rival', k: beat(t, t0, B.ringsRival), s },
        { kind: 'link', a: 'dao', b: 'wu', role: 'rival', k: beat(t, t0, B.link), s },
        { kind: 'patch', role: 'space', pts: gapPatch(s), k: beat(t, t0, B.patch) },
      );
      labels.push(
        { id: 'name-ours', zh: '远航', en: TEXT.oursEn, role: 'ours', size: 'name', anchor: { boat: 'yuan', dx: 70, dy: 26 }, k: beat(t, t0, B.nameOurs) },
        { id: 'gap', zh: `距 ${FACTS.gapM} m`, en: TEXT.gapEn, role: 'space', size: 'finding', at: [70, 118], k: beat(t, t0, B.label) },
      );
      clock = clockText(s, 'pause');
    } else if (t < EDIT.slow[1]) {
      segKey = 'slow';
      win.overlays.push(
        { kind: 'trail', boat: 'yuan', role: 'ours', s0: Math.max(S1, s - TRAIL_SEC * SLOW_RATE), s1: s },
        { kind: 'ring', boat: 'yuan', role: 'ours', k: 1, s, beam: true },
      );
      clock = clockText(s, 'slow');
      stopwatch = { value: (sourceFrameOf(s) - SRC.f1) / SOURCE_FPS, held: false };
    } else {
      segKey = 'freeze2';
      const t0 = EDIT.freeze2[0];
      const B = BEATS.freeze2;
      win.freeze = freezeAmount(t, [t0, DURATION_SEC]);
      win.zoom = punchZoom(t, EDIT.freeze2, p);
      const lead = boatAt('yuan', s);
      win.focus = [lead.x - 3, 0, lead.z - 9];
      win.spot = { at: [lead.x - 4, 0, lead.z - 10], rx: 360, ry: 200, k: span(t - t0, 0.05, 0.35) };
      flash = FLASH.alpha * (1 - span(t, t0, t0 + FLASH.sec));
      const plan = coursePoints('yuan', s, S_CROSS + 0.35, 20);
      const drift = coursePoints('dao', s, s + 1.1, 10);
      win.overlays.push(
        { kind: 'chalk', pts: [[-HARBOUR.lightX, HARBOUR.mouthZ], [HARBOUR.lightX, HARBOUR.mouthZ]], k: beat(t, t0, B.chalk) },
        { kind: 'ring', boat: 'yuan', role: 'ours', k: beat(t, t0, B.ringOurs), s },
        { kind: 'path', role: 'ours', pts: plan, k: beat(t, t0, B.plan), dash: true, arrow: true },
        { kind: 'ring', boat: 'dao', role: 'rival', k: beat(t, t0, B.ringRival), s },
        { kind: 'path', role: 'rival', pts: drift, k: beat(t, t0, B.drift), dash: false, arrow: true, w: 5 },
      );
      labels.push({ id: 'drift', zh: '导航 未截', en: TEXT.driftEn, role: 'rival', size: 'finding', at: [120, 300], k: beat(t, t0, B.label) });
      clock = clockText(s, 'pause');
      stopwatch = { value: FACTS.stopwatchSec, held: true };
    }
  } else {
    segKey = t < EDIT.freeze3[0] ? 'splitPlay' : 'freeze3';
    mode = 'rep';
    const t0 = EDIT.freeze3[0];
    const B = BEATS.freeze3;
    for (const key of ['A', 'B']) {
      const s = splitSourceTime(key, t);
      const win = windowState(key, s, SPLIT[key].rect, SPLIT[key].sliceX);
      win.freeze = freezeAmount(t, EDIT.freeze3);
      if (segKey === 'splitPlay') {
        win.overlays.push(
          { kind: 'trail', boat: 'yuan', role: 'ours', s0: s - TRAIL_SEC * SPLIT_RATE[key], s1: s },
          { kind: 'ring', boat: 'yuan', role: 'ours', k: 1, s, beam: true },
        );
      } else {
        const lead = boatAt('yuan', s);
        win.zoom = punchZoom(t, EDIT.freeze3, p);
        win.focus = [lead.x, 0, lead.z];
        win.spot = { at: [lead.x, 0, lead.z + 1], rx: 250, ry: 170, k: span(t - t0, 0.05, 0.35) };
        win.overlays.push(
          { kind: 'ring', boat: 'yuan', role: 'ours', k: beat(t, t0, B.ringOurs), s },
          { kind: 'path', role: 'ours', pts: coursePoints('yuan', s - 2.2, s + 0.3, 28), k: beat(t, t0, B.path), dash: false, arrow: true },
          { kind: 'ring', boat: FACTS.nearRival, role: 'rival', k: beat(t, t0, B.ringRival), s },
        );
      }
      win.camLabel = { key, zh: TEXT.cams[key][0], en: TEXT.cams[key][1], role: key === 'A' ? 'ours' : 'rival', k: span(t, EDIT.splitPlay[0] + 0.15, EDIT.splitPlay[0] + 0.4) };
      windows.push(win);
    }
    if (segKey === 'freeze3') {
      flash = FLASH.alpha * (1 - span(t, t0, t0 + FLASH.sec));
      labels.push(
        { id: 'name-ours', zh: '远航', en: TEXT.oursEn, role: 'ours', size: 'name', win: 0, anchor: { boat: 'yuan', dx: -150, dy: -96 }, k: beat(t, t0, B.nameOurs) },
        { id: 'clear', zh: `还有 ${FACTS.clearanceM} m`, en: TEXT.clearEn, role: 'ours', size: 'finding', at: [668, 596], k: beat(t, t0, B.label) },
      );
    }
  }

  const sMain = windows[0].s;
  const crossed = sourceFrameOf(sMain) >= SRC.cross;
  const roll = crossed ? span(t, EDIT.freeze3[0], EDIT.freeze3[0] + 0.5) : 0;
  const wipe = within(t, EDIT.wipe) ? { u: span(t, EDIT.wipe[0], EDIT.wipe[1]) } : null;

  return {
    styleState: {
      frame: f,
      t,
      dt,
      seg: segKey,
      view: split ? 'split' : 'full',
      windows,
      mode,
      clock,
      stopwatch,
      rewind,
      flash,
      wipe,
      labels,
      score: {
        ours: FACTS.scoreBefore[0] + (crossed ? 1 : 0),
        rival: FACTS.scoreBefore[1],
        roll,
      },
      raceClock: raceClock(sMain),
      params: p,
    },
  };
}
