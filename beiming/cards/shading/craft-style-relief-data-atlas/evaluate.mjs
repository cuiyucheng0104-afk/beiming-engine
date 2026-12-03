import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, fbm2d, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

/**
 * Deterministic synthetic Tibetan-Plateau-inspired raised-relief heightfield in [-3.2, 3.2] x [-2.4, 2.4].
 * Positive values are uplifted plateau/mountain ridges (km-scaled); negative values are marginal ocean basin.
 */
export function sampleReliefElevation(x, z) {
  // Broad uplifted plateau core in center-north-west.
  const plateau = Math.exp(-((x + 0.35) ** 2 / 5.4 + (z + 0.35) ** 2 / 2.9)) * 0.62;
  // Himalayan arc main ridge along the southern rim (curved ridge).
  const arcZ = 0.72 + Math.sin((x + 0.4) * 0.62) * 0.42;
  const himalaya = Math.exp(-((z - arcZ) ** 2 / 0.16)) * Math.exp(-(x * x) / 6.8) * 0.56;
  // Kunlun northern range.
  const kunlun = Math.exp(-((z + 1.25) ** 2 / 0.22)) * Math.exp(-((x + 0.2) ** 2) / 6.2) * 0.38;
  // Yarlung Tsangpo deep gorge carving through eastern plateau.
  const gorgeDist = Math.abs(z - (0.35 - x * 0.18)) + Math.max(0, -x - 0.5) * 0.6;
  const gorgeCut = Math.exp(-(gorgeDist * gorgeDist) / 0.045) * 0.24;
  // Southern/southeastern marginal sea basin.
  const seaDrop = smoothstep(0.95, 1.85, z + x * 0.22) * 0.68;
  const fbm = (fbm2d(x * 1.45 + 3.1, z * 1.45 + 1.7, { octaves: 4, seed: 89 }) - 0.5) * 0.30;
  return clamp(plateau + himalaya + kunlun + fbm - gorgeCut - seaDrop, -0.58, 1.15);
}

/** Pure deterministic 24fps relief atlas camera dive, cutaway & glowing data-arc progression. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  // Smooth non-stopping camera: high orbital dive -> sweeping oblique overview -> gentle hero drift.
  const camU = easeInOutCubic(clamp(t / 9.0, 0, 1));
  const drift = Math.sin(clamp((t - 7.0) / 3.0, 0, 1) * Math.PI) * 0.18;
  const camEye = [
    lerp(-4.8, 3.6, camU) + drift,
    lerp(7.6, 4.35, camU),
    lerp(8.4, 6.2, camU),
  ];
  const camTarget = [
    lerp(-0.2, 0.15, camU),
    lerp(0.35, 0.42, camU),
    lerp(0.1, 0.15, camU),
  ];

  // Low-angle warm sunlight direction from sunAzimuthDeg.
  const azRad = (p.sunAzimuthDeg * Math.PI) / 180;
  const lightDir = [Math.cos(azRad) * 0.88, 0.44, Math.sin(azRad) * 0.88];

  // Glowing data arcs ignite sequentially across Act 1 -> Act 2 -> Act 3.
  const arc1Draw = easeOutCubic(smoothstep(1.2, 3.8, t));
  const arc2Draw = easeOutCubic(smoothstep(3.2, 5.8, t));
  const arc3Draw = easeOutCubic(smoothstep(4.6, 6.9, t));
  const strataReveal = easeInOutCubic(smoothstep(0.6, 2.8, t));
  const labelReveal = easeOutCubic(smoothstep(6.4, 7.8, t));
  const titleReveal = easeOutCubic(smoothstep(6.8, 8.0, t));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/relief-data-atlas', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      camEye,
      camTarget,
      lightDir,
      arc1Draw,
      arc2Draw,
      arc3Draw,
      pulseU: (t * 0.42) % 1,
      strataReveal,
      labelReveal,
      titleReveal,
    },
  };
}
