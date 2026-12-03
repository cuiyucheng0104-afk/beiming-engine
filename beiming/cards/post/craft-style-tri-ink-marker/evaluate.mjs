// bm/tri-ink-marker data evaluator: 24fps Black -> Cobalt -> Vermilion marker order & 1-on-2 graphic boil.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, easeInOutCubic, easeOutCubic, quantizeFrame, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'post.craft-style-tri-ink-marker';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  inkDensity: { type: 'number', unit: 'none', range: [0.4, 1.0], default: 0.85, coupling: 'view-transform' },
  chiselWidth: { type: 'number', unit: 'px', range: [2, 10], default: 5.2, coupling: 'resolution' },
  cobaltInk: { type: 'color', unit: 'none', space: 'display', default: '#2155a8', coupling: 'view-transform' },
  vermilionInk: { type: 'color', unit: 'none', space: 'display', default: '#d93829', coupling: 'view-transform' },
  paperTint: { type: 'color', unit: 'none', space: 'display', default: '#faf9f5', coupling: 'view-transform' },
});

export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const timing = frameToTime(f + sub, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;
  const heldFrame = quantizeFrame(Math.max(0, Math.floor(f)), 2);
  const boilPhase = cadenceIndex(Math.max(0, Math.floor(f)), 2) % 3;

  // Strict Black -> Cobalt Blue -> Vermilion Red progression
  // Act 1 (0.0 - 3.3s): Black structural contours (rails, street buildings, tram body, catenary wires)
  const blackStreet = easeOutCubic(smoothstep(0.0, 1.55, t));
  const blackTram = easeInOutCubic(smoothstep(0.95, 3.25, t));

  // Act 2 (3.3 - 7.0s): Cobalt blue cool shadows, window streaks, street perspective shade & specs
  const cobaltShadow = easeInOutCubic(smoothstep(3.30, 5.45, t));
  const cobaltSpec = easeOutCubic(smoothstep(4.95, 6.65, t));

  // Act 3 (7.0 - 10.0s): Vermilion red tram stripe, dynamic turning motion arrows & final title stamp
  const redStripe = easeInOutCubic(smoothstep(6.75, 7.85, t));
  const redArrows = easeOutCubic(smoothstep(7.35, 8.45, t));
  const titleStamp = easeOutCubic(smoothstep(7.75, 8.75, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      heldFrame,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      boilPhase,
      blackStreet,
      blackTram,
      cobaltShadow,
      cobaltSpec,
      redStripe,
      redArrows,
      titleStamp,
      params,
    },
  };
}
