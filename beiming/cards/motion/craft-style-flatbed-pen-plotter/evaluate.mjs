import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;

/** Trapezoidal velocity profile mapping normalized segment progress u in [0, 1] -> position in [0, 1]. */
export function trapezoidProfile(u, accelFrac = 0.16) {
  const x = clamp(u, 0, 1);
  const a = clamp(accelFrac, 0.05, 0.45);
  const vMax = 1 / (1 - a);
  if (x < a) return 0.5 * vMax * (x * x) / a;
  if (x > 1 - a) {
    const r = 1 - x;
    return 1 - 0.5 * vMax * (r * r) / a;
  }
  return 0.5 * vMax * a + vMax * (x - a);
}

/** Normalized trapezoidal velocity magnitude in [0, 1] for dwell-bleed calculation. */
function trapezoidSpeed(u, accelFrac = 0.16) {
  const x = clamp(u, 0, 1);
  const a = clamp(accelFrac, 0.05, 0.45);
  if (x < a) return x / a;
  if (x > 1 - a) return (1 - x) / a;
  return 1;
}

/** Pure data evaluation: trapezoidal pen kinematics + 4-pen beat-cut choreography. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const speedScale = clamp(p.penSpeed / 145, 0.45, 1.85);
  const accelFrac = clamp(0.18 / Math.sqrt(speedScale), 0.08, 0.32);

  // Beat-cut machine-time schedule across 4 pens:
  // Pen 0 (black frame/dial): 0.00 -> 1.45s
  // Pen 1 (gray grid/hatching): 1.45 -> 3.25s
  // Pen 2 (sepia orbital spirograph): 3.25 -> 5.45s
  // Pen swap dock transition: 5.45 -> 5.95s
  // Pen 3 (vermilion discovery resonance & callouts): 5.95 -> 8.35s
  // Gantry park & hero hold: 8.35 -> 10.00s
  const blackRaw = clamp(t / (1.45 / Math.sqrt(speedScale)), 0, 1);
  const grayRaw = clamp((t - 1.35) / (1.90 / Math.sqrt(speedScale)), 0, 1);
  const sepiaRaw = clamp((t - 3.20) / (2.25 / Math.sqrt(speedScale)), 0, 1);
  const swapP = clamp((t - 5.45) / 0.50, 0, 1);
  const redRaw = clamp((t - 5.95) / (2.40 / Math.sqrt(speedScale)), 0, 1);
  const parkP = clamp((t - 8.35) / 0.72, 0, 1);

  const blackP = trapezoidProfile(blackRaw, accelFrac);
  const grayP = trapezoidProfile(grayRaw, accelFrac);
  const sepiaP = trapezoidProfile(sepiaRaw, accelFrac);
  const redP = trapezoidProfile(redRaw, accelFrac);

  let activePen;
  let penLift;
  let speedNorm;
  if (t < 1.45) {
    activePen = 0;
    speedNorm = trapezoidSpeed(blackRaw, accelFrac);
    penLift = blackRaw >= 0.98 ? smoothstep(0.96, 1.0, blackRaw) : 0;
  } else if (t < 3.25) {
    activePen = 1;
    speedNorm = trapezoidSpeed(grayRaw, accelFrac);
    penLift = grayRaw <= 0.03 ? 1 - grayRaw / 0.03 : 0;
  } else if (t < 5.45) {
    activePen = 2;
    speedNorm = trapezoidSpeed(sepiaRaw, accelFrac);
    penLift = sepiaRaw <= 0.025 ? 1 - sepiaRaw / 0.025 : 0;
  } else if (t < 5.95) {
    activePen = swapP < 0.5 ? 2 : 3;
    penLift = 1;
    speedNorm = Math.sin(swapP * Math.PI);
  } else if (t < 8.35) {
    activePen = 3;
    speedNorm = trapezoidSpeed(redRaw, accelFrac);
    penLift = redRaw <= 0.02 ? 1 - redRaw / 0.02 : 0;
  } else {
    activePen = 3;
    penLift = 1;
    speedNorm = Math.sin(parkP * Math.PI) * 0.65;
  }

  const titleReveal = smoothstep(6.40, 7.52, t);
  const dwellBleed = clamp(1 - speedNorm * 0.72, 0.28, 1) * p.inkDensity;
  const lampPulse = 0.96 + 0.04 * Math.sin(t * 1.1);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/flatbed-pen-plotter', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      blackP,
      grayP,
      sepiaP,
      redP,
      swapP: easeInOutCubic(swapP),
      parkP: easeInOutCubic(parkP),
      activePen,
      penLift: clamp(penLift, 0, 1),
      speedNorm: clamp(speedNorm, 0, 1),
      dwellBleed,
      titleReveal,
      lampPulse,
      kinematicsMmPerSec: Math.round(p.penSpeed * speedNorm),
      paperWarmth: p.paperWarmth,
      inkDensity: p.inkDensity,
      accentInk: p.accentInk,
      gantryProgress: lerp(0.18, 0.92, clamp(u * speedScale, 0, 1)),
    },
  };
}
