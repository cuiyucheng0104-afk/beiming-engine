// bm/plasticine-stopframe data evaluator: 24fps stop-frame choreography for "远洋奇航".
// A little clay kun hops sand -> pebble -> boat; every drawing is held N frames and nothing moves inside a hold.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutSine, easeOutCubic, lerp, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'shading.craft-style-plasticine-stopframe';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
/** Kun puppet scale over its local sculpt units. */
export const KUN_SCALE = 1.1;
/** Standing kun height from feet to head top in design px (dorsal fin excluded). */
export const KUN_STAND_HEIGHT = 244 * KUN_SCALE;

export const PARAMS_SPEC = Object.freeze({
  holdFrames: { type: 'integer', unit: 'frames', range: [1, 4], default: 2, coupling: 'fps' },
  placementJitter: { type: 'number', unit: 'frame-width', range: [0, 0.01], default: 0.004, coupling: 'resolution' },
  flickerAmp: { type: 'number', unit: 'none', range: [0, 0.08], default: 0.03, coupling: 'none' },
  squashDepth: { type: 'number', unit: 'none', range: [0.05, 0.3], default: 0.15, coupling: 'none' },
  stretchDepth: { type: 'number', unit: 'none', range: [0.03, 0.25], default: 0.1, coupling: 'none' },
  focusDepth: { type: 'number', unit: 'none', range: [0, 2], default: 1, coupling: 'resolution' },
  grainAmount: { type: 'number', unit: 'none', range: [0, 0.12], default: 0.035, coupling: 'resolution' },
  vignette: { type: 'number', unit: 'none', range: [0, 0.6], default: 0.26, coupling: 'none' },
  clayColor: { type: 'color', unit: 'none', space: 'display', default: '#E9792C', coupling: 'view-transform' },
});

// Set layout in design px (1280x720). Feet positions of the kun on each surface.
export const SET = Object.freeze({
  plate: { cx: 640, cy: 505, rx: 468, ry: 46, thick: 48, lip: 11 },
  pebble: { x: 594, y: 492, rx: 66, ry: 29 },
  boat: { x: 820, y: 466, rx: 152, ry: 62, top: 448, pivotX: 820, pivotY: 522 },
  sandFeet: { x: 428, y: 516 },
  pebbleFeet: { x: 594, y: 467 },
  boatFeet: { x: 790, y: 488 },
  pushCenter: { x: 700, y: 420 },
});

const T = Object.freeze({
  antic1: [1.3, 1.85], take1: 2.4, land1: 3.15,
  antic2: [4.55, 5.0], take2: 5.25, land2: 6.3,
  raise: [6.95, 7.4], waveEnd: 9.3,
  hop1: 118, hop2: 178,
  blinks: [[1.0, 1.15], [4.08, 4.24], [8.8, 8.97]],
  title: 7.85,
});

const ARM_REST = 1.2;

function keys(dt, table) {
  if (dt <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    const [t1, v1] = table[i];
    if (dt <= t1) {
      const [t0, v0] = table[i - 1];
      return lerp(v0, v1, (dt - t0) / Math.max(1e-6, t1 - t0));
    }
  }
  return table[table.length - 1][1];
}

/** Landing: squash, rebound overshoot, settle (seconds since touchdown). */
function landScale(dt, sq, st) {
  return keys(dt, [[0, 1 - sq], [0.09, 1 - sq * 0.85], [0.17, 1 + st * 0.45], [0.26, 1 + st * 0.15], [0.34, 1 - sq * 0.18], [0.45, 1]]);
}

/** Boat rock after the kun lands in it (radians, negative = left side dips); exactly 0 once settled. */
export function boatRock(t) {
  if (t < T.land2) return { angle: 0, dy: 0 };
  const dt = t - T.land2;
  let angle = -0.075 * Math.exp(-1.6 * dt) * Math.cos(7.2 * dt);
  let dy = 4.5 * Math.exp(-2.4 * dt);
  if (Math.abs(angle) < 0.0025) angle = 0;
  if (dy < 0.35) dy = 0;
  return { angle, dy };
}

/** Raw kun pose at a (held) time in seconds, before hand-placement jitter. */
export function kunPose(t, p) {
  const sq = p.squashDepth;
  const st = p.stretchDepth;
  let x = SET.sandFeet.x;
  let y = SET.sandFeet.y;
  let sy = 1;
  let lean = 0;
  let arm = ARM_REST;
  let eye = [3, 0];
  let mouthO = false;
  let airborne = false;
  let inBoat = false;
  let surface = 'plate';
  let phase = 'stand';

  const hop = (from, to, t0, t1, peak) => {
    const u = clamp((t - t0) / (t1 - t0), 0, 1);
    x = lerp(from.x, to.x, u);
    y = lerp(from.y, to.y, u) - 4 * peak * u * (1 - u);
    sy = 1 + st * (1 - 0.18 * Math.sin(Math.PI * u));
    lean = lerp(0.14, -0.05, u);
    arm = u < 0.55 ? -0.65 : lerp(-0.65, 0.7, (u - 0.55) / 0.45);
    eye = [3, 3];
    mouthO = true;
    airborne = true;
    phase = 'air';
    return u;
  };
  const antic = (a0, a1) => {
    const e = easeOutCubic(smoothstep(a0, a1, t));
    sy = 1 - sq * e;
    lean = 0.07 * e;
    arm = lerp(ARM_REST, 2.25, e);
    eye = [2, 2];
    phase = 'antic';
  };
  const land = (dt) => {
    sy = landScale(dt, sq, st);
    lean = keys(dt, [[0, 0.09], [0.26, -0.03], [0.45, 0]]);
    arm = keys(dt, [[0, 0.7], [0.2, 1.65], [0.45, ARM_REST]]);
    phase = dt < 0.45 ? 'land' : 'stand';
  };

  if (t < T.antic1[0]) {
    phase = 'stand';
  } else if (t < T.take1) {
    antic(T.antic1[0], T.antic1[1]);
  } else if (t < T.land1) {
    hop(SET.sandFeet, SET.pebbleFeet, T.take1, T.land1, T.hop1);
  } else if (t < T.antic2[0]) {
    x = SET.pebbleFeet.x;
    y = SET.pebbleFeet.y;
    surface = 'pebble';
    land(t - T.land1);
  } else if (t < T.take2) {
    x = SET.pebbleFeet.x;
    y = SET.pebbleFeet.y;
    surface = 'pebble';
    antic(T.antic2[0], T.antic2[1]);
  } else if (t < T.land2) {
    const u = hop(SET.pebbleFeet, SET.boatFeet, T.take2, T.land2, T.hop2);
    surface = u > 0.6 ? 'boat' : 'pebble';
  } else {
    x = SET.boatFeet.x;
    y = SET.boatFeet.y;
    inBoat = true;
    surface = 'boat';
    land(t - T.land2);
    eye = [1, 0];
    if (t >= T.raise[0]) {
      const e = easeOutCubic(smoothstep(T.raise[0], T.raise[1], t));
      arm = lerp(ARM_REST, -0.7, e);
      phase = 'wave';
      if (t >= T.raise[1] && t < T.waveEnd) {
        // Waving alternates pose every 1/6 s (two drawings at 12 per second).
        arm = Math.floor(t * 6 + 1e-6) % 2 === 0 ? -0.45 : -0.98;
      } else if (t >= T.waveEnd) {
        arm = -0.7;
        phase = 'stand';
      }
    }
    const rock = boatRock(t);
    const c = Math.cos(rock.angle);
    const s = Math.sin(rock.angle);
    const dx = x - SET.boat.pivotX;
    const dy = y - SET.boat.pivotY;
    x = SET.boat.pivotX + dx * c - dy * s;
    y = SET.boat.pivotY + dx * s + dy * c + rock.dy;
    lean += rock.angle;
  }

  const blink = T.blinks.some(([b0, b1]) => t >= b0 - 1e-6 && t < b1 - 1e-6);
  const sx = 1 / Math.sqrt(sy);
  // Far arm swings with the near arm, but mirrors it upward once the kun cheers in the boat.
  const farArm = inBoat && t >= T.raise[0] ? -Math.PI - arm : arm + 0.8;
  return { x, y, sx, sy, lean, arm, farArm, eye, blink, mouthO, airborne, inBoat, surface, phase };
}

function poseKey(k) {
  return [k.x, k.y, k.sy, k.lean, k.arm].map((v) => v.toFixed(4)).join('|');
}

function jitterFor(drawing, seed, magPx) {
  const ang = hash1d(drawing, seed) * Math.PI * 2;
  const mag = magPx * (0.55 + 0.45 * hash1d(drawing, seed + 1));
  return [Math.cos(ang) * mag, Math.sin(ang) * mag];
}

/** Title pop-in on held time (stepped like everything else). */
export function titleScale(t) {
  if (t < T.title - 1e-6) return 0;
  return keys(t - T.title, [[0, 0.55], [0.083, 1.12], [0.166, 0.96], [0.25, 1]]);
}

/** Pure deterministic 24fps stop-frame state: every value derives from the held drawing only (except t/frame bookkeeping). */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? Math.max(0, Math.floor(frame)) : 0;
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const hold = params.holdFrames;
  const heldFrame = quantizeFrame(f, hold);
  const drawing = cadenceIndex(f, hold);
  const heldT = clamp(heldFrame / NATIVE_FPS, 0, DURATION_SEC);
  const prevT = clamp((heldFrame - hold) / NATIVE_FPS, 0, DURATION_SEC);

  const pose = kunPose(heldT, params);
  const prevPose = kunPose(prevT, params);
  const kunMoving = drawing > 0 && poseKey(pose) !== poseKey(prevPose);
  const jitterPx = params.placementJitter * DESIGN_W;
  const [jx, jy] = kunMoving ? jitterFor(drawing, 101, jitterPx) : [0, 0];

  const rock = boatRock(heldT);
  const prevRock = boatRock(prevT);
  const boatMoving = rock.angle !== prevRock.angle || rock.dy !== prevRock.dy;
  const [bjx, bjy] = boatMoving ? jitterFor(drawing, 707, jitterPx * 0.6) : [0, 0];

  const push = 1 + 0.065 * easeInOutSine(clamp((heldT - 0.5) / 9.0, 0, 1));
  const flicker = 1 + params.flickerAmp * (2 * hash1d(drawing, 303) - 1);

  return {
    styleState: {
      cardId: CARD_ID,
      styleId: 'bm/plasticine-stopframe',
      frame: f,
      fps: NATIVE_FPS,
      t: timing.t,
      u: timing.u,
      act: timing.stage.act,
      actName: timing.stage.name,
      heldFrame,
      heldT,
      drawing,
      params,
      camera: { push, cx: SET.pushCenter.x, cy: SET.pushCenter.y },
      kun: { ...pose, jx: jx + (pose.inBoat ? bjx : 0), jy: jy + (pose.inBoat ? bjy : 0), moving: kunMoving },
      boat: { angle: rock.angle, dy: rock.dy, jx: bjx, jy: bjy, moving: boatMoving },
      flicker,
      grainSeed: drawing * 7919 + 17,
      boilZ: drawing,
      title: { text: '远洋奇航', scale: titleScale(heldT) },
    },
  };
}
