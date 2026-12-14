// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 microscope 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/microscope/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/petri-dish-closeup (培养皿视野), data side.
// A glass culture dish holding an iodine-fixed drop of open sea from the 北冥 rests on a lit stage. One camera dives
// from the whole dish into one golden fleck, clicking through four objective steps (each with a breath of focus),
// lands on the plankton, sweeps the focal plane across, counts what it can name inside one drawn circle and rings the
// largest disc diatom. Every number on screen is computed here from the specimen table and the camera, never typed in.
// Every value is a pure function of the frame index.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { makeRng } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'camera.craft-style-petri-dish-closeup';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** Design space: every screen value in the state is in these pixels; the comp scales once to the host size. */
export const FRAME = Object.freeze([1280, 720]);

export const PARAMS_SPEC = Object.freeze({
  accent: { type: 'color', unit: 'none', space: 'display', default: '#62E3C0', coupling: 'view-transform' },
  glass: { type: 'color', unit: 'none', space: 'display', default: '#F2EEE5', coupling: 'view-transform' },
  landingFov: { type: 'number', unit: 'mm', range: [1.1, 1.9], default: 1.4, coupling: 'none' },
  focusBreath: { type: 'number', unit: 'px', range: [0, 5], default: 2.6, coupling: 'none' },
  stain: { type: 'number', unit: 'none', range: [0, 1.5], default: 1, coupling: 'none' },
  vignette: { type: 'number', unit: 'none', range: [0, 0.8], default: 0.3, coupling: 'none' },
});

/** Story beats in seconds. */
export const BEATS = Object.freeze({
  iris: Object.freeze([0, 1.0]),
  rack: Object.freeze([0.05, 0.9]),
  panelsIn: Object.freeze([0.3, 0.8]),
  dive: Object.freeze([2.0, 4.1]),
  soften: Object.freeze([3.9, 4.2]),
  sweep: Object.freeze([4.2, 5.05]),
  circle: Object.freeze([5.0, 5.6]),
  scan: Object.freeze([5.65, 6.65]),
  countLand: 6.72,
  ring: Object.freeze([7.1, 7.7]),
  ringRoll: Object.freeze([7.5, 7.92]),
  ringLand: 7.92,
  title: Object.freeze([8.4, 8.8]),
  rule: Object.freeze([8.55, 9.05]),
});

// ---- World: millimetres, y down, dish centre at the origin. ----

export const DISH = Object.freeze({ r: 45, wall: 1.6, medium: 43.7 });
/** The golden fleck the camera dives into. */
export const TARGET = Object.freeze([13.5, -8.2]);
/** Roll of the landing frame (degrees); marks are laid out in that frame. */
export const ROLL_END = 24;
const COLONY_SIGMA = 1.3;

const rad = (deg) => (deg * Math.PI) / 180;
/** A point given in the landing frame (screen-aligned mm around the target) in world mm. */
export function landingToWorld([lx, ly]) {
  const c = Math.cos(rad(ROLL_END));
  const s = Math.sin(rad(ROLL_END));
  return [TARGET[0] + c * lx + s * ly, TARGET[1] - s * lx + c * ly];
}
/** World mm into the landing frame. */
export function worldToLanding([wx, wy]) {
  const dx = wx - TARGET[0];
  const dy = wy - TARGET[1];
  const c = Math.cos(rad(ROLL_END));
  const s = Math.sin(rad(ROLL_END));
  return [c * dx - s * dy, s * dx + c * dy];
}

/** The counting circle and the ringed diatom, fixed to the specimen. */
export const MARKS = Object.freeze({
  circle: Object.freeze({ local: Object.freeze([-0.19, -0.004]), r: 0.212 }),
  hero: Object.freeze({ local: Object.freeze([0.278, -0.058]), r: 0.081 }),
});

// ---- The specimen table: built once from a fixed seed. ----

const POPULATION = Object.freeze([
  // perMm2 is the density at the colony centre; size is the body radius range in mm (half-length for rods and strands)
  Object.freeze({ type: 'horn', perMm2: 4.5, size: [0.017, 0.024], farShare: 0.25 }),
  Object.freeze({ type: 'gel', perMm2: 4, size: [0.03, 0.058], farShare: 0.4 }),
  Object.freeze({ type: 'disc', perMm2: 70, size: [0.01, 0.036], farShare: 0.34 }),
  Object.freeze({ type: 'pennate', perMm2: 90, size: [0.016, 0.05], farShare: 0.34 }),
  Object.freeze({ type: 'chain', perMm2: 18, size: [0.0042, 0.0066], farShare: 0.3 }),
  Object.freeze({ type: 'debris', perMm2: 46, size: [0.003, 0.019], farShare: 0.4 }),
  Object.freeze({ type: 'strand', perMm2: 9, size: [0.05, 0.16], farShare: 0.5 }),
  Object.freeze({ type: 'green', perMm2: 380, size: [0.0028, 0.0055], farShare: 0.34 }),
  Object.freeze({ type: 'rod', perMm2: 520, size: [0.0014, 0.0032], farShare: 0.3 }),
]);
/** Kinds the count can name; debris is counted apart as "not identified"; rods and strands are too small or not cells. */
export const NAMED_TYPES = Object.freeze(['horn', 'gel', 'disc', 'pennate', 'chain', 'green']);
export const UNNAMED_TYPES = Object.freeze(['debris']);
const LOOSE_TYPES = new Set(['green', 'debris', 'rod', 'strand']);

function bodyRadius(cell) {
  if (cell.type === 'pennate') return cell.r * 0.55;
  if (cell.type === 'strand') return 0;
  if (cell.type === 'chain') return cell.r * cell.n * 0.9;
  return cell.r;
}

function buildSpecimen() {
  const rng = makeRng('bm/petri-dish-closeup/specimen/v1');
  const area = 2 * Math.PI * COLONY_SIGMA * COLONY_SIGMA;
  const heroW = landingToWorld(MARKS.hero.local);
  const cells = [];
  const grid = new Map();
  const GRID = 0.12;
  const keyOf = (x, y) => `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
  const place = (cell) => {
    cells.push(cell);
    const k = keyOf(cell.x, cell.y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(cell);
  };
  const clashes = (x, y, r, small) => {
    if (Math.hypot(x - heroW[0], y - heroW[1]) < MARKS.hero.r * 1.22 + r) return true;
    const gx = Math.floor(x / GRID);
    const gy = Math.floor(y / GRID);
    for (let ix = gx - 1; ix <= gx + 1; ix++) {
      for (let iy = gy - 1; iy <= gy + 1; iy++) {
        for (const o of grid.get(`${ix},${iy}`) ?? []) {
          if (o.depth > 0) continue;
          const d = Math.hypot(x - o.x, y - o.y);
          const ob = bodyRadius(o);
          if (small ? d < ob * 0.9 + r * 0.4 : d < (ob + r) * 0.62) return true;
        }
      }
    }
    return false;
  };

  place(Object.freeze({ id: 0, type: 'disc', hero: true, x: heroW[0], y: heroW[1], r: MARKS.hero.r, n: 1, rot: 0.4, depth: 0, seed: 7, aspect: 1, rings: 11 }));

  for (const pop of POPULATION) {
    const want = Math.round(pop.perMm2 * area);
    for (let i = 0; i < want; i++) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const x = TARGET[0] + rng.gaussian() * COLONY_SIGMA;
        const y = TARGET[1] + rng.gaussian() * COLONY_SIGMA;
        const r = rng.range(pop.size[0], pop.size[1]);
        const depth = rng.chance(pop.farShare) ? (rng.chance(0.4) ? 2 : 1) : 0;
        const n = pop.type === 'chain' ? rng.int(3, 7) : pop.type === 'gel' ? rng.int(9, 22) : 1;
        const probe = { type: pop.type, r, n };
        if (depth === 0 && pop.type !== 'strand' && clashes(x, y, bodyRadius(probe), LOOSE_TYPES.has(pop.type))) continue;
        place(Object.freeze({
          id: cells.length,
          type: pop.type,
          hero: false,
          x,
          y,
          r,
          n,
          rot: rng.range(0, Math.PI * 2),
          depth,
          seed: rng.int(1, 1 << 20),
          aspect: pop.type === 'pennate' ? rng.range(0.26, 0.4) : pop.type === 'rod' ? rng.range(0.3, 0.5) : 1,
          rings: pop.type === 'disc' ? rng.int(4, 8) : 0,
        }));
        break;
      }
    }
  }
  // the rest of the dish: sparse specks, seen only from far away
  const specks = [];
  for (let i = 0; i < 2600; i++) {
    const a = rng.range(0, Math.PI * 2);
    const d = Math.sqrt(rng.next()) * (DISH.medium - 0.6);
    specks.push(Object.freeze([Math.cos(a) * d, Math.sin(a) * d, rng.range(0.012, 0.05), rng.range(0.2, 0.75)]));
  }
  return Object.freeze({ cells: Object.freeze(cells), specks: Object.freeze(specks) });
}

export const SPECIMEN = buildSpecimen();

/** Count table: in-focus cells whose centres lie inside the counting circle, ordered along the scan axis. */
function buildCountTable() {
  const { local, r } = MARKS.circle;
  const rows = [];
  for (const cell of SPECIMEN.cells) {
    if (cell.depth > 0 || cell.hero) continue;
    const named = NAMED_TYPES.includes(cell.type);
    if (!named && !UNNAMED_TYPES.includes(cell.type)) continue;
    const [lx, ly] = worldToLanding([cell.x, cell.y]);
    const dx = lx - local[0];
    const dy = ly - local[1];
    if (dx * dx + dy * dy > r * r) continue;
    rows.push(Object.freeze({ id: cell.id, along: dx, named }));
  }
  rows.sort((a, b) => a.along - b.along || a.id - b.id);
  return Object.freeze(rows);
}
export const COUNT_TABLE = buildCountTable();
export const COUNT_TOTALS = Object.freeze({
  named: COUNT_TABLE.filter((row) => row.named).length,
  unnamed: COUNT_TABLE.filter((row) => !row.named).length,
});

// ---- Camera: z = a * w + b (complex, screen px from world mm); keys interpolate as a log spiral. ----

const MAG_STEPS = Object.freeze([
  Object.freeze({ minFov: 26, mag: 1 }),
  Object.freeze({ minFov: 7, mag: 4 }),
  Object.freeze({ minFov: 2.4, mag: 10 }),
  Object.freeze({ minFov: 0, mag: 20 }),
]);
export const SCALE_LADDER = Object.freeze([50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02]);
export const SCALE_BAR_MAX_PX = 170;

function keyFrame(t, p, fov, rollDeg, ease) {
  const k = FRAME[0] / fov;
  const th = rad(rollDeg);
  const ar = k * Math.cos(th);
  const ai = k * Math.sin(th);
  const sx = FRAME[0] / 2;
  const sy = FRAME[1] / 2;
  return { t, ar, ai, br: sx - (ar * p[0] - ai * p[1]), bi: sy - (ai * p[0] + ar * p[1]), lnK: Math.log(k), th, ease };
}

const keyCache = new Map();
function keysFor(landingFov) {
  let keys = keyCache.get(landingFov);
  if (!keys) {
    const open = [1.5, 1.0];
    keys = Object.freeze([
      keyFrame(0, open, 176, -5, 'lin'),
      keyFrame(BEATS.dive[0], open, 167, -3.5, 'dive'),
      keyFrame(BEATS.dive[1], TARGET, landingFov * 1.045, ROLL_END - 0.7, 'lin'),
      keyFrame(DURATION_SEC, TARGET, landingFov, ROLL_END, 'lin'),
    ]);
    keyCache.set(landingFov, keys);
  }
  return keys;
}

const cmulR = (pr, pi, qr, qi) => pr * qr - pi * qi;
const cmulI = (pr, pi, qr, qi) => pr * qi + pi * qr;

/** Camera at time t: the similarity map and its readouts. */
export function cameraAt(t, landingFov = PARAMS_SPEC.landingFov.default) {
  const keys = keysFor(landingFov);
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const raw = clamp((t - k1.t) / (k2.t - k1.t), 0, 1);
  // a sine ease keeps the log-speed even enough that the objective clicks come about evenly spaced
  const u = k1.ease === 'dive' ? 0.5 - 0.5 * Math.cos(Math.PI * raw) : raw;
  // relative map A z + B taking key 1's screen to key 2's screen
  const den = k1.ar * k1.ar + k1.ai * k1.ai;
  const Ar = (k2.ar * k1.ar + k2.ai * k1.ai) / den;
  const Ai = (k2.ai * k1.ar - k2.ar * k1.ai) / den;
  const Br = k2.br - cmulR(Ar, Ai, k1.br, k1.bi);
  const Bi = k2.bi - cmulI(Ar, Ai, k1.br, k1.bi);
  const lnMag = (k2.lnK - k1.lnK) * u;
  const turn = (k2.th - k1.th) * u;
  const Ur = Math.exp(lnMag) * Math.cos(turn);
  const Ui = Math.exp(lnMag) * Math.sin(turn);
  let ar;
  let ai;
  let br;
  let bi;
  if (Math.hypot(Ar - 1, Ai) < 1e-9) {
    ar = k1.ar;
    ai = k1.ai;
    br = k1.br + Br * u;
    bi = k1.bi + Bi * u;
  } else {
    // the fixed point of the relative map: the dive heads straight at it
    const oneR = 1 - Ar;
    const oneI = -Ai;
    const od = oneR * oneR + oneI * oneI;
    const fr = (Br * oneR + Bi * oneI) / od;
    const fi = (Bi * oneR - Br * oneI) / od;
    ar = cmulR(Ur, Ui, k1.ar, k1.ai);
    ai = cmulI(Ur, Ui, k1.ar, k1.ai);
    br = fr + cmulR(Ur, Ui, k1.br - fr, k1.bi - fi);
    bi = fi + cmulI(Ur, Ui, k1.br - fr, k1.bi - fi);
  }
  const k = Math.hypot(ar, ai);
  return { ar, ai, br, bi, k, roll: Math.atan2(ai, ar), fov: FRAME[0] / k };
}

/** World mm to design screen px. */
export function toScreen(cam, [wx, wy]) {
  return [cam.ar * wx - cam.ai * wy + cam.br, cam.ai * wx + cam.ar * wy + cam.bi];
}

export function magnificationOf(fov) {
  return MAG_STEPS.find((s) => fov >= s.minFov).mag;
}

const eventCache = new Map();
/** Objective changes: the moments the field of view crosses a step during the dive (found, not scheduled). */
export function objectiveEvents(landingFov = PARAMS_SPEC.landingFov.default) {
  let events = eventCache.get(landingFov);
  if (events) return events;
  const list = [];
  const [t0, t1] = BEATS.dive;
  for (let s = 0; s < MAG_STEPS.length - 1; s++) {
    const edge = MAG_STEPS[s].minFov;
    if (!(cameraAt(t0, landingFov).fov >= edge && cameraAt(t1, landingFov).fov < edge)) continue;
    let lo = t0;
    let hi = t1;
    for (let it = 0; it < 40; it++) {
      const mid = (lo + hi) / 2;
      if (cameraAt(mid, landingFov).fov >= edge) lo = mid;
      else hi = mid;
    }
    list.push(Object.freeze({ t: hi, from: MAG_STEPS[s].mag, to: MAG_STEPS[s + 1].mag }));
  }
  events = Object.freeze(list);
  eventCache.set(landingFov, events);
  return events;
}

/** The largest 1-2-5 length that fits the bar; its length in px follows the camera exactly. */
export function scaleBarOf(fov) {
  const pxPerMm = FRAME[0] / fov;
  const mm = SCALE_LADDER.find((v) => v * pxPerMm <= SCALE_BAR_MAX_PX) ?? SCALE_LADDER.at(-1);
  return { mm, px: mm * pxPerMm, label: `${mm} mm` };
}

export function formatFov(fov) {
  const digits = fov >= 100 ? 0 : fov >= 10 ? 1 : fov >= 1 ? 2 : 3;
  return `${fov.toFixed(digits)} mm`;
}

const pulse = (t, at, width) => Math.exp(-(((t - at) / width) ** 2));
const spring = (t, at) => (t < at ? 0 : Math.exp(-(t - at) * 6.5) * Math.sin((t - at) * 19));
const window01 = (t, [a, b]) => clamp((t - a) / (b - a), 0, 1);

export const SUBTITLES = Object.freeze([
  Object.freeze({ t0: 0.45, t1: 2.35, text: '北冥 · 远洋样片' }),
  Object.freeze({ t0: 4.55, t1: 6.6, text: '识别中…' }),
  Object.freeze({ t0: 6.8, t1: 8.35, text: `已识别 ${COUNT_TOTALS.named} · 未能识别 ${COUNT_TOTALS.unnamed}` }),
]);
export const CREDIT_TEXT = '样片 03';
export const TITLE_TEXT = '北冥';
export const TAPE_TEXT = Object.freeze({ brush: '北冥', figures: '03' });

function subtitleAt(t) {
  for (const s of SUBTITLES) {
    if (t >= s.t0 - 0.2 && t <= s.t1 + 0.2) {
      const a = Math.min(smoothstep(s.t0 - 0.2, s.t0, t), 1 - smoothstep(s.t1, s.t1 + 0.2, t));
      if (a > 0) return { text: s.text, a };
    }
  }
  return null;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const t = clamp(f / fps, 0, DURATION_SEC);
  void dt;

  const cam = cameraAt(t, params.landingFov);
  const events = objectiveEvents(params.landingFov);

  // focus: rack in from soft, a breath at each objective change, a softened frame the focal plane sweeps clean
  let blur = 9 * (1 - easeOutCubic(window01(t, BEATS.rack)));
  for (const e of events) blur += params.focusBreath * pulse(t, e.t + 0.03, 0.075);
  const sweepP = window01(t, BEATS.sweep);
  const soft = 2.2 * smoothstep(BEATS.soften[0], BEATS.soften[1], t) * (t < BEATS.sweep[1] ? 1 : 0);
  const sweepFront = soft > 0 && t >= BEATS.sweep[0] ? lerp(-0.12, 1.12, easeInOutCubic(sweepP)) : null;

  // objective: which step is on, the nosepiece turning a quarter per change, the new number said once, large
  let turns = 0;
  let flash = null;
  for (const e of events) {
    turns += smoothstep(e.t, e.t + 0.16, t);
    if (t >= e.t && t < e.t + 0.75) flash = { mag: e.to, age: (t - e.t) / 0.75 };
  }

  // the count: circle drawn on, a front crossing it left to right, every named cell behind the front counted
  const circleP = easeInOutCubic(window01(t, BEATS.circle));
  const scanP = window01(t, BEATS.scan);
  const r = MARKS.circle.r;
  const front = t < BEATS.scan[0] ? -r * 1.2 : lerp(-r * 1.02, r * 1.02, easeInOutCubic(scanP));
  let named = 0;
  let unnamed = 0;
  for (const row of COUNT_TABLE) {
    if (row.along > front) break;
    if (row.named) named++;
    else unnamed++;
  }
  const countLanded = t >= BEATS.countLand;

  // the ring: one disc diatom, its diameter rolled up and landed
  const ringP = easeInOutCubic(window01(t, BEATS.ring));
  const ringRoll = easeOutCubic(window01(t, BEATS.ringRoll));
  const heroMm = MARKS.hero.r * 2;

  const panelsA = smoothstep(BEATS.panelsIn[0], BEATS.panelsIn[1], t);
  const irisR = lerp(0.16, 1.3, easeOutCubic(window01(t, BEATS.iris)));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps,
      t,
      params,
      cam,
      irisR,
      pool: { x: lerp(0.4, 0.62, smoothstep(0, 3.2, t)), y: 0.36 },
      lamp: { x: 0.5 + 0.025 * Math.sin(t * 0.6), y: 0.5 + 0.02 * Math.cos(t * 0.45) },
      focus: { blur, soft, sweepFront, tilt: 0.24 },
      objective: { mag: magnificationOf(cam.fov), turns, flash },
      scaleBar: scaleBarOf(cam.fov),
      fovLabel: formatFov(cam.fov),
      panelsA,
      creditText: CREDIT_TEXT,
      count: {
        drawP: circleP,
        labelA: smoothstep(BEATS.circle[0] + 0.3, BEATS.circle[1] + 0.1, t),
        scanning: t >= BEATS.scan[0] && t <= BEATS.scan[1],
        front,
        shown: named,
        unnamedShown: unnamed,
        landed: countLanded,
        spring: spring(t, BEATS.countLand),
        panelA: smoothstep(BEATS.scan[0] - 0.25, BEATS.scan[0] + 0.05, t),
        subA: smoothstep(BEATS.countLand, BEATS.countLand + 0.25, t),
        traceA: lerp(1, 0.75, smoothstep(8.4, 9.2, t)),
        diameterLabel: `${(r * 2).toFixed(2)} mm`,
      },
      ring: {
        drawP: ringP,
        panelA: smoothstep(BEATS.ringRoll[0] - 0.1, BEATS.ringRoll[0] + 0.15, t),
        valueLabel: `${(heroMm * ringRoll).toFixed(2)}`,
        landed: t >= BEATS.ringLand,
        spring: spring(t, BEATS.ringLand),
      },
      subtitle: subtitleAt(t),
      title: { a: smoothstep(BEATS.title[0], BEATS.title[1], t), rule: easeInOutCubic(window01(t, BEATS.rule)), text: TITLE_TEXT },
    },
  };
}
