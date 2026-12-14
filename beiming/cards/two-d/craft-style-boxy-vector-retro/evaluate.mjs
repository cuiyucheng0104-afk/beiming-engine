// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 midcentury-toon 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/midcentury-toon/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/boxy-vector-retro data side: 《远航提醒》, a 10 s reminder card told the way a 1950s classroom cartoon would.
// A boxy harbour fisherman presents his boat, the number 1 stamps onto it and opens as an iris into step one
// (tap the compass, the needle settles on 45° inside a round call-out), then the manual turns its page to a
// row of three numbered medallions that is held dead still to the end.
// 24 fps on a 120 BPM grid (12 frames a beat). Poses, pop-ins and the colour-cel register change on twos;
// the camera, the iris, the page wipe and the arrows run on ones. Every value is recomputed from the frame alone.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeInOutSine, easeOutBack, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-boxy-vector-retro';
export const STYLE_ID = 'bm/boxy-vector-retro';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const BPM = 120;
export const BEAT_FRAMES = (NATIVE_FPS * 60) / BPM;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
/** Colour cels land down-right of their ink line, this many radians below the x axis. */
export const REGISTER_ANGLE = 0.6;
/** The heading the compass needle settles on after the tap (clockwise from north). */
export const HEADING = Math.PI / 4;

export const PARAMS_SPEC = Object.freeze({
  registerPx: { type: 'number', unit: 'px', range: [0, 10], default: 4, coupling: 'resolution' },
  registerJitterPx: { type: 'number', unit: 'px', range: [0, 4], default: 1.2, coupling: 'resolution' },
  inkPx: { type: 'number', unit: 'px', range: [1.5, 8], default: 3.4, coupling: 'resolution' },
  lineBreaks: { type: 'number', unit: 'none', range: [0, 0.4], default: 0.18, coupling: 'none' },
  holdFrames: { type: 'integer', unit: 'frames', range: [1, 3], default: 2, coupling: 'fps' },
  grainAmount: { type: 'number', unit: 'none', range: [0, 0.2], default: 0.07, coupling: 'resolution' },
  vignette: { type: 'number', unit: 'none', range: [0, 0.5], default: 0.18, coupling: 'none' },
  productColor: { type: 'color', unit: 'none', space: 'display', default: '#3E9C8F', coupling: 'view-transform' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#D65A3A', coupling: 'view-transform' },
});

/** Soft atomic-age inks on a warm oatmeal paper; nothing pure, nothing neon. */
export const PALETTE = Object.freeze({
  paper: '#EFE5CB', paperLight: '#F8F1DE', paperShade: '#DED0AF', paperDeep: '#C7B58E',
  ink: '#2D2521',
  mustard: '#DDA63B', mustardLight: '#EBC56F', mustardDark: '#B98527',
  blue: '#8EA8C3', blueLight: '#B8CADB', blueDark: '#6C87A4',
  olive: '#9DA350', oliveDark: '#767C33',
  navy: '#3A4562', navyDark: '#2A3249', navyLight: '#55618A',
  skin: '#EDC29C', blush: '#E59A80', beard: '#3F2D25', boot: '#4F3B2D', rope: '#C4935E',
});

/** One ground colour per scene: the product and the presenter's accent never stand on their own colour. */
export const SCENE_GROUND = Object.freeze({ hook: PALETTE.mustard, step: PALETTE.blue, lockup: PALETTE.paper });

/** Every cue sits on the half-beat grid (6 frames). */
export const CUES = Object.freeze({
  kicker: [6, 24],
  title: 24,
  pill: 30,
  present: Object.freeze({ antic: 12, cock: 18, hit: 24, recoil: 28, settle: 32 }),
  sparkles: Object.freeze([24, 30, 36]),
  hookBlink: 36,
  stamp: 42,
  iris: Object.freeze([48, 60]),
  header: 60,
  callout: 66,
  caption: Object.freeze([66, 132]),
  tap: Object.freeze({ lift: 78, cock: 90, hit: 96, recoil: 100, settle: 104, away: 108, rest: 120 }),
  tag: 96,
  stepBlink: 114,
  wipe: Object.freeze([120, 132]),
  medals: Object.freeze([132, 138, 144]),
  arrows: Object.freeze([144, 156]),
  tipRaise: Object.freeze([144, 150]),
  still: 156,
});

/** Everything that is printed on screen, by font family (each family is a subset under fonts/). */
export const ON_SCREEN = Object.freeze({
  kicker: '北冥',
  title: '远航提醒',
  pill: '1 · 2 · 3',
  caption: '远洋导航',
  steps: Object.freeze([
    Object.freeze({ label: '导航', detail: '45', degree: true }),
    Object.freeze({ label: '发送', detail: '3 km', degree: false }),
    Object.freeze({ label: '回航', detail: '12:00', degree: false }),
  ]),
});

// Figure anchors (feet), in design px. The body is a held drawing: these never change inside a scene.
export const ANCHOR = Object.freeze({
  hook: Object.freeze({ x: 1010, y: 600, s: 0.88, dir: -1 }),
  step: Object.freeze({ x: 380, y: 640, s: 0.95, dir: 1 }),
  lockup: Object.freeze({ x: 1130, y: 604, s: 0.6, dir: -1 }),
});
/** Where the number 1 stamps onto the boat in the hook (it becomes the iris). */
export const STAMP_AT = Object.freeze({ x: 620, y: 498, r: 46 });
const HOOK_FOCUS = [620, 470];
const STEP_FOCUS = [640, 360];

// Hand targets in the figure's own units (facing right, feet at 0, up is negative).
const REST_NEAR = [50, -206];
const REST_FAR = [-44, -208];
const GRIP_NEAR = [124, -296];

/** Colour-cel offset for one cel on one drawing: a fixed down-right register plus a re-rolled wobble. */
export function celShift(drawing, seed, p) {
  const j = p.registerJitterPx;
  const wob = (salt) => (2 * hash1d(drawing * 131 + seed * 17, salt) - 1) * j;
  return [
    p.registerPx * Math.cos(REGISTER_ANGLE) + wob(4049),
    p.registerPx * Math.sin(REGISTER_ANGLE) + wob(9173),
  ];
}

/** Scale-in with a strong back-ease overshoot; quantised by the caller to twos. */
export function popScale(h, start, frames = 6) {
  if (h < start) return 0;
  const u = (h - start) / frames;
  return u >= 1 ? 1 : easeOutBack(u, 2.6);
}

function keyed(h, keys) {
  if (h <= keys[0][0]) return keys[0][1].slice();
  for (let i = 1; i < keys.length; i++) {
    const [f1, v1, ease = 'io'] = keys[i];
    if (h < f1) {
      const [f0, v0] = keys[i - 1];
      const u = (h - f0) / (f1 - f0);
      const e = ease === 'out' ? easeOutCubic(u) : easeInOutSine(u);
      return [lerp(v0[0], v1[0], e), lerp(v0[1], v1[1], e)];
    }
  }
  return keys[keys.length - 1][1].slice();
}

/** Compass needle: wanders before the tap, then swings and settles exactly on the heading. */
export function needleAt(h) {
  if (h < CUES.tap.hit) return -0.9 + 0.35 * Math.sin(h * 0.37);
  const dt = (h - CUES.tap.hit) / NATIVE_FPS;
  const env = 1.1 * Math.exp(-5.2 * dt);
  return env < 0.012 ? HEADING : HEADING - env * Math.cos(15 * dt);
}

function hookPose(h) {
  const P = CUES.present;
  const near = keyed(h, [
    [P.antic, REST_NEAR],
    [P.cock, [22, -182]],
    [P.hit, [214, -372], 'out'],
    [P.recoil, [206, -366]],
    [P.settle, [209, -369]],
  ]);
  const presenting = h >= P.hit && h < P.hit + 10;
  const blink = h >= CUES.hookBlink && h < CUES.hookBlink + 4;
  return {
    ...ANCHOR.hook,
    near: { to: near, hand: 'open' },
    far: { to: REST_FAR.slice(), hand: 'open' },
    eye: blink ? 'shut' : presenting ? 'happy' : 'open',
    look: [3, 1],
    mouth: presenting ? 'open' : 'smile',
  };
}

/** Where the pointing hand lands on the compass bezel (figure units), exactly on the tap beat. */
export const TAP_HIT = Object.freeze([100, -366]);

function stepPose(h) {
  const T = CUES.tap;
  // The finger hovers over the bezel, lifts up and back, then strikes down onto it exactly on the beat.
  const far = keyed(h, [
    [T.lift, [92, -392]],
    [T.cock, [112, -444]],
    [T.hit, TAP_HIT.slice(), 'out'],
    [T.recoil, [95, -373]],
    [T.settle, [97, -370]],
    [T.away, [97, -370]],
    [T.rest, [92, -400]],
  ]);
  const blink = h >= CUES.stepBlink && h < CUES.stepBlink + 4;
  return {
    ...ANCHOR.step,
    near: { to: GRIP_NEAR.slice(), hand: 'grip' },
    far: { to: far, hand: 'point', elbowUp: true },
    eye: blink ? 'shut' : 'open',
    look: [3, 3],
    mouth: h >= T.recoil ? 'smile' : 'flat',
  };
}

function lockupPose(h) {
  const [r0, r1] = CUES.tipRaise;
  const near = keyed(h, [[r0, REST_NEAR], [r1, [74, -548], 'out']]);
  const cheer = h >= r1;
  return {
    ...ANCHOR.lockup,
    near: { to: near, hand: h >= r0 ? 'point' : 'open' },
    far: { to: REST_FAR.slice(), hand: 'open' },
    eye: cheer ? 'happy' : 'open',
    look: [3, 0],
    mouth: cheer ? 'open' : 'smile',
  };
}

function cameraAt(focus, z) {
  return { cx: focus[0], cy: focus[1], z };
}

/** Pure deterministic state for one frame. */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = clamp(Number.isFinite(frame) ? Math.floor(frame) : 0, 0, TOTAL_FRAMES - 1);
  const sub = Number.isFinite(dt) ? dt : 0;
  const hold = params.holdFrames;
  const drawing = Math.floor(f / hold);
  const h = drawing * hold; // held frame: everything drawn by hand changes on this clock
  const [shiftX, shiftY] = celShift(drawing, 0, params);

  // ---- hook: the boat on its stage, the kicker writes on, the arm presents ----
  const hookCam = cameraAt(HOOK_FOCUS, 1 + 0.04 * easeInOutSine(clamp(f / 56, 0, 1)));
  const titleU = clamp((h - CUES.title) / 10, 0, 1);
  const hook = {
    camera: hookCam,
    rays: f * 0.0035,
    kicker: clamp((h - CUES.kicker[0]) / (CUES.kicker[1] - CUES.kicker[0]), 0, 1),
    titleShift: h < CUES.title ? null : -240 * (1 - easeOutBack(titleU, 1.4)),
    pill: popScale(h, CUES.pill),
    sparkles: CUES.sparkles.map((start, i) => ({
      scale: popScale(h, start) * (1 + 0.12 * Math.sin(drawing * 1.7 + i * 2.1)),
      rot: drawing * 0.21 + i * 0.7,
    })),
    stamp: popScale(h, CUES.stamp),
    fisher: hookPose(h),
  };

  // ---- step one: tap the compass, the needle settles inside the call-out ----
  const step = {
    camera: cameraAt(STEP_FOCUS, 1 + 0.03 * easeInOutSine(clamp((f - CUES.header) / 72, 0, 1))),
    header: popScale(h, CUES.header),
    titleShift: h < CUES.header ? null : -160 * (1 - easeOutBack(clamp((h - CUES.header) / 10, 0, 1), 1.4)),
    callout: popScale(h, CUES.callout),
    leader: clamp((f - CUES.callout) / 12, 0, 1),
    needle: needleAt(h),
    tag: popScale(h, CUES.tag),
    caption: f < CUES.caption[0] || f >= CUES.caption[1] ? 0 : clamp((f - CUES.caption[0] + 1) / 4, 0, 1),
    starSpin: drawing * 0.5,
    fisher: stepPose(h),
  };

  // ---- lockup: three medallions stamp on, then the frame holds dead still ----
  const lockup = {
    camera: cameraAt([DESIGN_W / 2, DESIGN_H / 2], 1),
    medals: CUES.medals.map((start) => popScale(h, start)),
    arrows: [0, 1].map((i) => {
      const a0 = CUES.arrows[0] + i * 6;
      return easeInOutSine(clamp((f - a0) / 6, 0, 1));
    }),
    fisher: lockupPose(h),
  };

  // ---- layers: which scene is the base and which one opens over it ----
  let base = 'hook';
  let over = null;
  if (f >= CUES.wipe[1]) base = 'lockup';
  else if (f >= CUES.wipe[0]) {
    base = 'step';
    const u = easeInOutCubic((f - CUES.wipe[0]) / (CUES.wipe[1] - CUES.wipe[0]));
    over = { scene: 'lockup', kind: 'wipe', edge: lerp(DESIGN_H + 48, -48, u) };
  } else if (f >= CUES.iris[1]) base = 'step';
  else if (f >= CUES.iris[0]) {
    const u = easeInOutCubic((f - CUES.iris[0]) / (CUES.iris[1] - CUES.iris[0]));
    const z = hookCam.z;
    const cx = hookCam.cx + (STAMP_AT.x - hookCam.cx) * z;
    const cy = hookCam.cy + (STAMP_AT.y - hookCam.cy) * z;
    over = { scene: 'step', kind: 'iris', cx, cy, r: lerp(STAMP_AT.r * z, 1500, u) };
  }

  return {
    styleState: {
      cardId: CARD_ID,
      styleId: STYLE_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: (f + sub) / NATIVE_FPS,
      drawing,
      heldFrame: h,
      params,
      register: { dx: shiftX, dy: shiftY },
      productColor: params.productColor,
      accentColor: params.accentColor,
      layers: { base, over },
      hook,
      step,
      lockup,
    },
  };
}
