import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;
const VALID_MODES = new Set(['bayer8', 'atkinson', 'halftone45']);

/** Pure data evaluation: smooth continuous camera orbit, cross-media dither wipe, power-of-2 block resolve. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  if (!VALID_MODES.has(p.ditherMode)) {
    throw Object.assign(new Error(`${card.id}: ditherMode must be bayer8, atkinson, or halftone45`), {
      code: 'usage.bad-argument',
    });
  }
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // Continuous velocity-smooth camera path (Hermite/cubic, zero velocity cliffs for 1-bit comfort).
  const orbitYaw = -0.58 + u * 1.65 + 0.14 * Math.sin(u * Math.PI * 2);
  const camElev = lerp(2.15, 3.05, easeInOutCubic(smoothstep(0.0, 0.58, u)))
    - 0.40 * smoothstep(0.68, 0.95, u);
  const camDist = lerp(11.6, 9.8, smoothstep(0.18, 0.62, u))
    + 1.35 * smoothstep(0.68, 0.92, u);
  const camShiftX = lerp(0.12, -1.18, smoothstep(0.64, 0.86, u));

  const beaconAngle = t * 1.18 + 0.35;
  const prismSpinY = t * 0.92;
  const prismSpinX = Math.sin(t * 0.55) * 0.34;
  const prismBob = Math.sin(t * 1.65) * 0.14;

  // Cross-media dither transitions across 3 acts:
  // Opening block resolve (0.0-0.55s) -> Bayer 8x8 -> Fax wipe to Atkinson (3.3-4.8s)
  // -> Print wipe to 45-deg halftone (4.85-6.6s) -> 2-frame invert flash (6.65-6.73s)
  // -> Power-of-2 block resolve (6.73-7.25s) -> Locked Hero Bayer 8x8 + title plaque.
  let modeTop = p.ditherMode;
  let modeBot = p.ditherMode;
  let splitY = 0;
  let modeLabel = 'OBJECT BAYER 8x8';

  if (t >= 3.30 && t < 4.85) {
    modeTop = 'atkinson';
    modeBot = p.ditherMode === 'atkinson' ? 'bayer8' : p.ditherMode;
    splitY = easeInOutCubic(clamp((t - 3.30) / 1.45, 0, 1));
    modeLabel = 'FAX WIPE // ATKINSON';
  } else if (t >= 4.85 && t < 6.65) {
    modeTop = 'halftone45';
    modeBot = 'atkinson';
    splitY = easeInOutCubic(clamp((t - 4.85) / 1.40, 0, 1));
    modeLabel = 'PRINT // 45 DEG HALFTONE';
  } else if (t >= 6.65) {
    modeTop = p.ditherMode;
    modeBot = p.ditherMode;
    splitY = 0;
    modeLabel = 'HERO // OBJECT BAYER 8x8';
  }

  // Strict power-of-2 nested block-resolve sizes (16 -> 8 -> 4 -> 2 -> 1).
  let resolveBlock = 1;
  if (t < 0.52) {
    const step = Math.floor(clamp(t / 0.52, 0, 0.999) * 5);
    resolveBlock = 1 << Math.max(0, 4 - step);
  } else if (t >= 6.73 && t < 7.25) {
    const step = Math.floor(clamp((t - 6.73) / 0.52, 0, 0.999) * 5);
    resolveBlock = 1 << Math.max(0, 4 - step);
  }

  const invertFlash = t >= 6.65 && t < 6.73;
  const titleWipe = smoothstep(6.92, 7.52, t);
  const processSplitY = clamp(0.18 + u * 0.66, 0.05, 0.95);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/bilevel-dither-3d', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      orbitYaw,
      camElev,
      camDist,
      camShiftX,
      beaconAngle,
      prismSpinY,
      prismSpinX,
      prismBob,
      modeTop,
      modeBot,
      splitY,
      modeLabel,
      resolveBlock,
      invertFlash,
      titleWipe,
      processSplitY,
    },
  };
}
