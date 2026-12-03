// bm/direct-film-etch data evaluator: 30fps with 15 drawings/s (1-on-2) hand-etched boil, flying bird -> fireworks -> soundwaves.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'post.craft-style-direct-film-etch';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

export const PARAMS_SPEC = Object.freeze({
  boilFps: { type: 'integer', unit: 'Hz', range: [6, 24], default: 15, coupling: 'fps' },
  etchJitterPx: { type: 'number', unit: 'px', range: [0.5, 4.0], default: 1.8, coupling: 'resolution' },
  bloomIntensity: { type: 'number', unit: 'none', range: [0.1, 1.5], default: 0.85, coupling: 'none' },
  dyeAmber: { type: 'color', unit: 'none', space: 'display', default: '#f2a528', coupling: 'view-transform' },
  dyeMagenta: { type: 'color', unit: 'none', space: 'display', default: '#e03b7a', coupling: 'view-transform' },
  dyeCyan: { type: 'color', unit: 'none', space: 'display', default: '#2cc9c4', coupling: 'view-transform' },
});

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? frame : 0;
  const fEff = f + (Number.isFinite(dt) ? dt : 0);
  const timing = frameToTime(fEff, NATIVE_FPS, DURATION_SEC);
  const t = timing.t;

  // 1-on-2 hand-scratched drawing index (15 drawings/sec at default boilFps=15)
  const etchTick = Math.floor(t * params.boilFps);
  const gateWeaveX = (hash1d(etchTick, 311) - 0.5) * 2.2;
  const gateWeaveY = (hash1d(etchTick + 57, 311) - 0.5) * 1.8;
  const flicker = 0.94 + hash1d(etchTick + 97, 311) * 0.12;

  // Act 1 (0..3.3s): Blazing steel needle scratches horizon & flying bird into black emulsion
  const horizonDraw = easeOutCubic(smoothstep(0.0, 0.95, t));
  const birdDraw = easeOutCubic(smoothstep(0.35, 1.65, t));
  const birdFlightP = easeInOutCubic(smoothstep(0.4, 3.6, t));
  const wingFlap = Math.sin(etchTick * 0.65);

  // Act 2 (3.3..7.0s): Bird morphs into exploding geometric fireworks & resonant soundwave stripes
  const morphToBurst = easeInOutCubic(smoothstep(3.25, 4.15, t));
  const burstExpand = easeOutCubic(smoothstep(3.55, 5.85, t));
  const waveEnergy = smoothstep(3.8, 4.7, t) * (1 - 0.25 * smoothstep(7.2, 8.8, t));

  // Act 3 (7.0..10.0s): Settles into iconic hero emblem (bird + radiant geometric burst + soundwaves + carved title)
  const heroSettle = easeInOutCubic(smoothstep(6.85, 8.35, t));
  const titleEtch = easeOutCubic(smoothstep(7.25, 8.65, t));

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: timing.u,
      act: timing.stage.act,
      stage: timing.stage,
      etchTick,
      gateWeaveX,
      gateWeaveY,
      flicker,
      horizonDraw,
      birdDraw,
      birdFlightP,
      wingFlap,
      morphToBurst,
      burstExpand,
      waveEnergy: clamp(waveEnergy, 0, 1),
      heroSettle,
      titleEtch,
      params,
    },
  };
}
