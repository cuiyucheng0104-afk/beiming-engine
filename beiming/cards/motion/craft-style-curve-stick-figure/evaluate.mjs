// bm/curve-stick-figure data evaluator: 60fps deterministic damped-spring lever & stick-figure kinematics.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutBack, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'motion.craft-style-curve-stick-figure';
export const NATIVE_FPS = 60;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  springStiffness: { type: 'number', unit: 'none', range: [4, 24], default: 12, coupling: 'fps' },
  strokeWeight: { type: 'number', unit: 'px', range: [2, 6], default: 3.8, coupling: 'resolution' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#e04826', coupling: 'view-transform' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#f6f2e8', coupling: 'view-transform' },
});

/** Closed-form underdamped spring response from 0 -> 1 starting at t0. */
export function dampedSpringStep(t, t0, stiffness = 12, damping = 0.58) {
  if (t <= t0) return 0;
  const dt = t - t0;
  const w0 = Math.sqrt(Math.max(1, stiffness));
  const wd = w0 * Math.sqrt(Math.max(0.05, 1 - damping * damping));
  const env = Math.exp(-damping * w0 * dt);
  return 1 - env * (Math.cos(wd * dt) + (damping * w0 / wd) * Math.sin(wd * dt));
}

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const k = params.springStiffness;

  // Act 1 (0.0 - 3.3s): Hero approaches, tries 1:1 fulcrum, boulder barely budges
  const introP = easeOutCubic(smoothstep(0.0, 0.85, t));
  const attempt1 = smoothstep(1.2, 1.85, t) * (1 - smoothstep(2.35, 2.95, t));

  // Act 2 (3.3 - 7.0s): Fulcrum shifts right (ratio 1:1 -> 3:1), hero leaps & pushes beam down!
  const fulcrumShift = easeInOutCubic(smoothstep(3.25, 4.75, t));
  const fulcrumXNorm = lerp(0.54, 0.69, fulcrumShift);
  const pushSpring = dampedSpringStep(t, 5.05, k * 1.4, 0.46);
  const liftAmt = clamp(pushSpring, 0, 1.18);

  // Beam tilt in radians: positive tilts right end down (heavy boulder), negative lifts boulder up!
  const beamAngle = lerp(0.14 - attempt1 * 0.04, -0.175, liftAmt);

  // Squash & stretch anticipation before the big push at t=4.8..5.2s
  const squashAnticip = Math.sin(smoothstep(4.65, 5.15, t) * Math.PI) * 0.22;
  const recoilStretch = Math.sin(smoothstep(5.05, 5.65, t) * Math.PI) * 0.16;
  const squashY = 1 - squashAnticip + recoilStretch;

  // Companion stick figure enters on the left in Act 3 and forms tangent-continuous handshake
  const helperEnter = easeOutCubic(smoothstep(6.75, 7.65, t));
  const handshakeP = clamp(dampedSpringStep(t, 7.45, k * 1.2, 0.54), 0, 1.08);
  const signalPulse = clamp((t - 7.75) / 1.15, 0, 1);

  // Callout badges & formula pop with bounce easing
  const formulaPop = easeOutBack(smoothstep(6.25, 7.15, t));
  const forcePop = easeOutBack(smoothstep(5.20, 5.95, t));
  const ratioVal = lerp(1.0, 3.0, fulcrumShift);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      introP,
      attempt1,
      fulcrumShift,
      fulcrumXNorm,
      liftAmt,
      beamAngle,
      squashY,
      helperEnter,
      handshakeP,
      signalPulse,
      formulaPop,
      forcePop,
      ratioVal,
      breath: Math.sin(t * 3.2) * 2.2,
      params,
    },
  };
}
