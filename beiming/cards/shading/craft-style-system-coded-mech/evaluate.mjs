import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

const FPS = 24;
const DURATION = 10;

/** Smooth speed multiplier profile with a 0.35x slow-mo inspection window in Act 2 (4.6s..6.0s). */
export function speedMultiplierAt(tSec) {
  const t = clamp(tSec, 0, DURATION);
  const enter = smoothstep(4.2, 4.75, t);
  const exit = smoothstep(5.85, 6.4, t);
  const slowBand = enter * (1 - exit);
  return lerp(1.0, 0.35, slowBand);
}

/** Deterministic Simpson numerical integral of speedMultiplierAt from 0 to tSec (zero gear jump). */
export function integrateMasterClock(tSec) {
  const t = clamp(tSec, 0, DURATION);
  const steps = 48;
  const h = t / steps;
  let sum = speedMultiplierAt(0) + speedMultiplierAt(t);
  for (let i = 1; i < steps; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * speedMultiplierAt(i * h);
  }
  return (sum * h) / 3;
}

/** Pure data evaluation: master clock integral, exact gear ratios (16:24:12), cutaway & wavefront coloring. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const speedMult = speedMultiplierAt(t);
  const clockSec = integrateMasterClock(t);
  const omega = (p.gearRpm / 60) * TAU;

  // Exact involute gear angles locked by tooth counts: Z1=16 (thermal), Z2=24 (electric), Z3=12 (cooling).
  const gearThermalRad = clockSec * omega;
  const gearElectricRad = -gearThermalRad * (16 / 24) + Math.PI / 24;
  const gearCoolingRad = gearThermalRad * (16 / 12);

  // Outer chassis cutaway peels open in Act 1, stays open for inspection, settles crisp in Act 3.
  const cutawayOpen = easeInOutCubic(smoothstep(0.25, 2.35, t)) * p.cutawayDepth;

  // Spherical wavefront coloring spreads from thermal crankshaft -> electric bus -> cooling loop.
  const waveRadius = smoothstep(0.6, 5.4, t) * p.waveProgress;
  const thermalLit = smoothstep(0.55, 1.85, t) * p.waveProgress;
  const electricLit = smoothstep(2.15, 3.65, t) * p.waveProgress;
  const coolingLit = smoothstep(3.45, 4.85, t) * p.waveProgress;

  const isSlowMo = speedMult < 0.72;
  const flowPhase = (clockSec * (p.gearRpm / 48) * 1.15) % 1;
  const titleReveal = smoothstep(6.7, 7.8, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/system-coded-mech', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      speedMult,
      clockSec,
      isSlowMo,
      gearThermalRad,
      gearElectricRad,
      gearCoolingRad,
      pistonPhaseA: gearThermalRad,
      pistonPhaseB: gearThermalRad + Math.PI,
      cutawayOpen,
      waveRadius,
      thermalLit: clamp(thermalLit, 0, 1),
      electricLit: clamp(electricLit, 0, 1),
      coolingLit: clamp(coolingLit, 0, 1),
      flowPhase,
      titleReveal,
      effectiveRpm: Math.round(p.gearRpm * speedMult),
      inkMix: p.inkMix,
    },
  };
}
