import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, lerp, smoothstep } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;

/** Snap beat phase [0, 1) to crisp pose-hold envelope with subtle overshoot. */
export function beatPoseEnvelope(phase) {
  const p = clamp(phase, 0, 1);
  if (p < 0.24) return easeOutBack(p / 0.24, 1.35);
  return 1;
}

/** Pure data evaluation: BPM beat grid, dual-clock climax freeze, and warm sunset elevation clock. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // Dual-clock freeze window in Act 2 peak (5.35s to 6.55s):
  // Subject action & water ripple clock freeze completely while sun & sky color keep sinking.
  const freezeStart = 5.35;
  const freezeEnd = 6.55;
  const isFrozen = t >= freezeStart && t <= freezeEnd;
  let subjectTime;
  if (t < freezeStart) {
    subjectTime = t;
  } else if (t <= freezeEnd) {
    subjectTime = freezeStart;
  } else {
    subjectTime = t - (freezeEnd - freezeStart);
  }

  const beatsPerSec = p.bpm / 60;
  const beatExact = subjectTime * beatsPerSec;
  const beatIndex = Math.floor(beatExact);
  const beatPhase = beatExact - beatIndex;
  const beatSnap = beatPoseEnvelope(beatPhase);
  const beatPulse = Math.exp(-beatPhase * 5.2) * (isFrozen ? 0.25 : 1);

  // Sky clock NEVER freezes: sun descends from high golden hover to low molten horizon kiss by t=9.1s.
  const sunStart = clamp(p.sunElevation + 0.16, 0.22, 0.78);
  const sunEnd = clamp(p.sunElevation - 0.18, 0.06, 0.42);
  const sunAlt = lerp(sunStart, sunEnd, smoothstep(0.0, 9.2, t));
  const skyWarmthShift = smoothstep(0.0, 9.5, t);

  // Hero cyclist crosses left-to-right across the sun disc and settles in hero silhouette position by t=8.6s.
  const rideX = lerp(0.16, 0.57, smoothstep(0.0, 8.6, subjectTime));
  const runnerX = lerp(0.06, 0.36, smoothstep(0.2, 8.7, subjectTime));
  const gullPhase = subjectTime * 1.15;

  const titleReveal = smoothstep(7.1, 8.2, t);
  const freezeGlow = isFrozen
    ? Math.sin(((t - freezeStart) / (freezeEnd - freezeStart)) * Math.PI)
    : 0;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/sunset-silhouette-beat', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      subjectTime,
      isFrozen,
      freezeGlow,
      beatIndex,
      beatPhase,
      beatSnap,
      beatPulse,
      sunAlt,
      skyWarmthShift,
      rayIntensity: p.rayIntensity * (0.85 + 0.15 * beatPulse),
      waterRipple: p.waterRipple,
      rideX,
      runnerX,
      gullPhase,
      titleReveal,
      bpm: p.bpm,
    },
  };
}
