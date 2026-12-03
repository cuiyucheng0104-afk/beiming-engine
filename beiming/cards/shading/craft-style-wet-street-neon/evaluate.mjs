import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

const FPS = 30;
const DURATION = 10;

/** Authentic gas-discharge neon startup hard-cut flicker sequence (0 = off, 1 = on, subtle 60Hz hum). */
function neonIgnitionState(t, startSec, frame, seed) {
  if (t < startSec) return 0;
  const elapsed = t - startSec;
  // Multi-pulse hard-cut gas-discharge startup flicker in first 0.55s.
  if (elapsed < 0.55) {
    const slot = Math.floor(elapsed / 0.065);
    const pattern = [1, 0, 1, 1, 0, 1, 0, 1, 1];
    return pattern[slot % pattern.length];
  }
  // Subtle 60Hz transformer hum micro-shimmer once lit (never drops below 0.92).
  const hum = 0.95 + 0.05 * Math.sin(frame * 1.9 + hash1d(seed, 17) * 6.28);
  return hum;
}

/** Pure analytic evaluation for beat-synced wet-street neon circuit switching & rain ripples. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const beatsPerSec = p.bpm / 60;
  const beatPos = t * beatsPerSec;
  const beatIndex = Math.floor(beatPos);
  const eighthIndex = Math.floor(beatPos * 2);

  // Staggered Act 1 -> Act 2 beat-synced ignition, all solidly lit in Act 3 hero state (t >= 7.0s).
  const bistroOn = neonIgnitionState(t, 0.35, frame, 1);
  const h24On = neonIgnitionState(t, 1.45, frame, 2);
  const ramenOn = neonIgnitionState(t, 2.55, frame, 3);
  const coffeeOn = neonIgnitionState(t, 3.65, frame, 4);

  // Strict circuit hard-cut step states (NO tweening!):
  // 3 discrete steam curl frames for the ramen bowl, stepping on eighth notes.
  const steamStep = eighthIndex % 3;
  // Chaser arrow index (0..3) marching on quarter beats.
  const chaserStep = beatIndex % 4;
  // Occasional brief rhythmic blink on the outer ramen marquee border during Act 2 peak.
  const marqueeFrameOn = ramenOn > 0.5 && (t >= 6.8 || (beatIndex % 4 !== 3));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/wet-street-neon', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      beatIndex,
      eighthIndex,
      signs: {
        bistro: Number(bistroOn.toFixed(3)),
        h24: Number(h24On.toFixed(3)),
        ramen: Number(ramenOn.toFixed(3)),
        coffee: Number(coffeeOn.toFixed(3)),
        marqueeFrameOn,
      },
      steamStep,
      chaserStep,
      titleAlpha: smoothstep(6.8, 7.6, t),
    },
  };
}
