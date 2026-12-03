// bm/cad-cutaway-lines data evaluator: 24fps precision 3D turbofan cutaway, rotor kinematics & airflow path.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'shading.craft-style-cad-cutaway-lines';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  cutawayDepth: { type: 'number', unit: 'none', range: [0.2, 1.0], default: 0.85, coupling: 'resolution' },
  lineTierScale: { type: 'number', unit: 'none', range: [0.6, 1.8], default: 1.0, coupling: 'resolution' },
  pathAccent: { type: 'color', unit: 'none', space: 'display', default: '#e84a27', coupling: 'view-transform' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#f6f3eb', coupling: 'view-transform' },
});

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // Act 1 (0.0 - 3.3s): Drafting grid + turbofan outer nacelle & spinning intake fan + overall dimensions
  const gridReveal = easeOutCubic(smoothstep(0.0, 0.75, t));
  const chassisReveal = easeInOutCubic(smoothstep(0.25, 2.25, t));
  const dimReveal = easeOutCubic(smoothstep(1.65, 3.05, t));

  // Act 2 (3.3 - 7.0s): Quarter-casing cutaway peels open revealing internal cross-hatching & core airflow
  const cutawayOpen = easeInOutCubic(smoothstep(3.15, 5.15, t)) * params.cutawayDepth;
  const airflowP = easeInOutCubic(smoothstep(4.55, 6.85, t));

  // Act 3 (7.0 - 10.0s): Precision leader callouts + engineering title block plot cleanly by t=9.1s
  const callout1 = easeOutCubic(smoothstep(6.65, 7.35, t));
  const callout2 = easeOutCubic(smoothstep(7.05, 7.75, t));
  const callout3 = easeOutCubic(smoothstep(7.45, 8.15, t));
  const callout4 = easeOutCubic(smoothstep(7.85, 8.55, t));
  const titleBlockP = easeOutCubic(smoothstep(7.25, 8.65, t));

  // Continuous smooth 24fps rotor shaft rotation (zero boil, crisp mechanical motion)
  const rotorAngle = (t * 1.45 * TAU) % TAU;
  const flowPhase = (t * 1.25) % 1;

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      gridReveal,
      chassisReveal,
      dimReveal,
      cutawayOpen: clamp(cutawayOpen, 0, 1),
      airflowP,
      callout1,
      callout2,
      callout3,
      callout4,
      titleBlockP,
      rotorAngle,
      flowPhase,
      params,
    },
  };
}
