// bm/knife-cut-block data evaluator: 24fps four-shot woodblock fable "北冥 · 灯与鲲".
// Objects pose on twos (anticipation → fast action → hold with small settle); camera, light, drops stay on ones.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  cadenceIndex, clamp, easeInOutSine, easeOutCubic, easeOutExpo, lerp, quantizeFrame, smoothstep,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-knife-cut-block';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

// Design space and the fixed cream paper margins (sides/top ≈ 3% of height, bottom = 1/8 of height).
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
export const MARGIN_SIDE = Math.round(DESIGN_H * 0.03);
export const MARGIN_BOTTOM = Math.round(DESIGN_H / 8);
export const IMAGE_RECT = Object.freeze({
  x: MARGIN_SIDE,
  y: MARGIN_SIDE,
  w: DESIGN_W - MARGIN_SIDE * 2,
  h: DESIGN_H - MARGIN_SIDE - MARGIN_BOTTOM,
});

export const PARAMS_SPEC = Object.freeze({
  cutDensity: { type: 'number', unit: 'none', range: [0.6, 1.8], default: 1.0, coupling: 'resolution' },
  registerOffsetPx: { type: 'number', unit: 'px', range: [0, 8], default: 4, coupling: 'resolution' },
  cadenceStep: { type: 'integer', unit: 'frames', range: [1, 3], default: 2, coupling: 'fps' },
  paperColor: { type: 'color', unit: 'none', space: 'display', default: '#efe6d0', coupling: 'view-transform' },
  inkColor: { type: 'color', unit: 'none', space: 'display', default: '#161311', coupling: 'view-transform' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#e2622a', coupling: 'view-transform' },
});

// Four prints. Shot 1 is the block itself (title still mirrored); the paper is laid and peeled to reveal shot 2;
// shots 2→3→4 are hard cuts that jolt the print by a few pixels for two frames.
export const SHOTS = Object.freeze([
  Object.freeze({ id: 'block', f0: 0, f1: 72, capF0: 8, capF1: 70, caption: 'I.  THE NORTH SEA LAY DARK' }),
  Object.freeze({ id: 'keeper', f0: 77, f1: 144, capF0: 92, capF1: 141, caption: 'II.  AN OLD MAN RAISED HIS LAMP' }),
  Object.freeze({ id: 'kun', f0: 144, f1: 192, capF0: 146, capF1: 190, caption: 'III.  SOMETHING VAST ROSE TO MEET IT' }),
  Object.freeze({ id: 'peng', f0: 192, f1: 240, capF0: 196, capF1: 240, caption: 'IV.  THE FISH BECAME A BIRD' }),
]);
export const PEEL = Object.freeze({ f0: 72, dropEnd: 77, f1: 92 });
export const JOLT_FRAMES = Object.freeze({ 92: [-4, 3], 93: [-1, 1], 144: [5, -3], 145: [2, -1], 192: [-5, -3], 193: [-2, -1] });

// Kun (the fish) in shot 3: rest pose and the local eye position the camera snaps onto.
export const FISH_REST = Object.freeze({ x: 770, y: 385, tilt: -0.3 });
export const FISH_START = Object.freeze({ x: 840, y: 610, tilt: -0.2 });
export const FISH_EYE = Object.freeze([-345, -30]);
const IMG_CENTER = [IMAGE_RECT.w / 2, IMAGE_RECT.h / 2];

/** Anticipate → act → settle: returns a pose value that dips before rising, overshoots, then rings down. */
export function anticipate(t, { t0, tAct, tHit, dip, over, decay = 6, freq = 13 }) {
  if (t <= t0) return 0;
  if (t < tAct) return -dip * easeInOutSine((t - t0) / (tAct - t0));
  if (t < tHit) return lerp(-dip, 1 + over, easeOutCubic((t - tAct) / (tHit - tAct)));
  const x = t - tHit;
  return 1 + over * Math.exp(-decay * x) * Math.cos(freq * x);
}

function shotIndexAt(f) {
  if (f < PEEL.f0) return 0;
  if (f < SHOTS[2].f0) return 1;
  if (f < SHOTS[3].f0) return 2;
  return 3;
}

function fishPose(ts) {
  const p = anticipate(ts, { t0: 6.0, tAct: 6.33, tHit: 6.57, dip: 0.12, over: 0.07, decay: 5, freq: 9 });
  return {
    x: lerp(FISH_START.x, FISH_REST.x, p),
    y: lerp(FISH_START.y, FISH_REST.y, p),
    tilt: lerp(FISH_START.tilt, FISH_REST.tilt, p),
    tail: Math.sin(ts * 9.5) * (0.07 + 0.1 * smoothstep(6.3, 6.5, ts) * (1 - smoothstep(6.7, 7.4, ts))),
    rise: p,
  };
}

function cameraAt(shot, t) {
  if (shot === 0) {
    // Start a hand's width from the first gouge, then pull back until the cuts become a whole sea.
    const e = easeInOutSine(clamp((t - 0.1) / 2.25, 0, 1));
    const s = Math.exp(lerp(Math.log(6.5), 0, e));
    return { cx: lerp(1006, IMG_CENTER[0], e), cy: lerp(96, IMG_CENTER[1], e), s };
  }
  if (shot === 1) {
    const e = smoothstep(3.2, 6.0, t);
    return { cx: lerp(IMG_CENTER[0], 700, e), cy: lerp(IMG_CENTER[1], 292, e), s: 1 + 0.12 * e };
  }
  if (shot === 2) {
    // One fast push that stops dead on the eye.
    const e = easeOutExpo(clamp((t - 6.36) / 0.22, 0, 1));
    const c = Math.cos(FISH_REST.tilt), sn = Math.sin(FISH_REST.tilt);
    const ex = FISH_REST.x + c * FISH_EYE[0] - sn * FISH_EYE[1];
    const ey = FISH_REST.y + sn * FISH_EYE[0] + c * FISH_EYE[1];
    return { cx: lerp(IMG_CENTER[0], ex + 190, e), cy: lerp(IMG_CENTER[1], ey + 20, e), s: 1 + 0.62 * e };
  }
  return { cx: IMG_CENTER[0], cy: IMG_CENTER[1], s: 1 };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Math.max(0, Number.isFinite(frame) ? Math.floor(frame) : 0);
  const timing = frameToTime(f + (Number.isFinite(dt) ? dt : 0), NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;

  // Puppets and props pose on twos; camera, light flicker, carving and drops run on ones.
  const steppedFrame = quantizeFrame(f, params.cadenceStep);
  const stepIdx = cadenceIndex(f, params.cadenceStep);
  const ts = steppedFrame / NATIVE_FPS;
  const boilIdx = cadenceIndex(f, 3);

  const shot = shotIndexAt(f);
  const sh = SHOTS[shot];
  let transition = null;
  if (f >= PEEL.f0 && f < PEEL.f1) {
    transition = f < PEEL.dropEnd
      ? { phase: 'drop', q: (f - PEEL.f0 + 1) / (PEEL.dropEnd - PEEL.f0), from: 0, to: 1 }
      : { phase: 'peel', q: easeInOutSine((f - PEEL.dropEnd + 1) / (PEEL.f1 - PEEL.dropEnd)), from: 0, to: 1 };
  }

  const jolt = JOLT_FRAMES[f] ?? [0, 0];
  const caption = f >= sh.capF0 && f < sh.capF1 && !transition ? sh.caption : null;

  const lift = anticipate(ts, { t0: 4.3, tAct: 4.6, tHit: 4.8, dip: 0.22, over: 0.09 });
  const fish = fishPose(ts);
  const wing = anticipate(ts, { t0: 8.0, tAct: 8.25, tHit: 8.42, dip: 0.6, over: 0.18, decay: 5, freq: 11 });

  const accent = shot === 0 ? 0.42
    : shot === 1 ? lerp(0.45, 1.0, clamp(lift, 0, 1))
      : shot === 2 ? 0.8
        : lerp(0.55, 0.3, smoothstep(8.2, 9.0, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      steppedFrame,
      stepIdx,
      ts,
      boilIdx,
      shot,
      shotId: sh.id,
      transition,
      camera: cameraAt(shot, t),
      fromCamera: transition ? cameraAt(0, t) : null,
      jolt,
      carveT: shot === 0 ? t : shot === 3 ? t - 8.0 : 99,
      caption,
      pose: {
        lift,
        breath: Math.sin(ts * 2.2) * 1.5,
        fishX: fish.x,
        fishY: fish.y,
        fishTilt: fish.tilt,
        fishTail: fish.tail,
        fishRise: fish.rise,
        // positive = wing tips up; anticipation lifts them, the downstroke snaps them below level, then they ring
        wing: lerp(0.06, -0.2, wing),
        birdBob: Math.sin(ts * 3.1) * 3 - 10 * clamp(wing, 0, 1.2),
        splash: clamp((t - 7.85) / 1.6, 0, 1),
      },
      accent,
      printIdx: transition ? 1 : shot,
      hatchAngle: [0.08, 0.62, -0.48, 1.18][shot] + 0.02 * Math.sin(ts * 1.3),
      params,
    },
  };
}
