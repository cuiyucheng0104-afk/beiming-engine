// bm/dotgrid-sketchnote data evaluator: 24fps 3-act sketchnote progression & 1-on-2 fineliner boil.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutCubic, easeOutCubic, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-dotgrid-sketchnote';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  dotSpacing: { type: 'integer', unit: 'px', range: [16, 40], default: 24, coupling: 'resolution' },
  inkWobble: { type: 'number', unit: 'px', range: [0.2, 2.5], default: 1.1, coupling: 'resolution' },
  cadenceStep: { type: 'integer', unit: 'frame', range: [1, 4], default: 2, coupling: 'fps' },
  markerColor: { type: 'color', unit: 'none', space: 'display', default: '#f2c53d', coupling: 'view-transform' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#faf7ef', coupling: 'view-transform' },
});

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const heldFrame = quantizeFrame(Math.max(0, Math.floor(f)), params.cadenceStep);
  const heldT = heldFrame / NATIVE_FPS;
  const boilPhase = cadenceIndex(Math.max(0, Math.floor(f)), params.cadenceStep) % 3;

  // Act 1 (0.0 - 3.3s): Header ribbon + highlighter sweep + Node 01 (Solar) + Node 02 (Turbine)
  const headerDraw = easeOutCubic(smoothstep(0.0, 1.05, t));
  const headerHighlight = easeInOutCubic(smoothstep(0.45, 1.35, t));
  const node1Draw = easeOutCubic(smoothstep(0.55, 2.05, t));
  const arrow12 = easeInOutCubic(smoothstep(1.75, 2.55, t));
  const node2Draw = easeOutCubic(smoothstep(1.95, 3.35, t));

  // Act 2 (3.3 - 7.0s): Arrow 02->03 + Node 03 (Battery) + Arrow 03->04 + Node 04 (Grid) + Metrics
  const arrow23 = easeInOutCubic(smoothstep(3.25, 4.05, t));
  const node3Draw = easeOutCubic(smoothstep(3.55, 5.05, t));
  const batteryCharge = easeInOutCubic(smoothstep(4.35, 6.10, t));
  const arrow34 = easeInOutCubic(smoothstep(4.95, 5.75, t));
  const node4Draw = easeOutCubic(smoothstep(5.25, 6.85, t));
  const metricsDraw = easeOutCubic(smoothstep(5.95, 7.45, t));

  // Act 3 (7.0 - 10.0s): Loop arrow + main-thread amber pulse + hero summary stamp settled by 9.1s
  const loopArrow = easeInOutCubic(smoothstep(7.05, 8.05, t));
  const summaryStamp = easeOutCubic(smoothstep(7.65, 8.65, t));
  const pulsePos = clamp((t - 6.8) / 2.6, 0, 1);
  const turbineAngle = heldT * 2.4;

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      heldFrame,
      heldT,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      boilPhase,
      headerDraw,
      headerHighlight,
      node1Draw,
      arrow12,
      node2Draw,
      arrow23,
      node3Draw,
      batteryCharge,
      arrow34,
      node4Draw,
      metricsDraw,
      loopArrow,
      summaryStamp,
      pulsePos,
      turbineAngle,
      params,
    },
  };
}
