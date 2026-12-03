import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, smoothstep } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;

/** Compute a single part's drop progress, safety-yellow lock alpha, and snap click-tick burst. */
function stepMotion(t, startSec, endSec) {
  const drop = easeInOutCubic(smoothstep(startSec, endSec, t));
  // Safety yellow lights up just before drop, stays full during descent, fades cleanly to white after snap.
  const yellowIn = smoothstep(startSec - 0.25, startSec + 0.12, t);
  const yellowOut = 1 - smoothstep(endSec + 0.08, endSec + 0.55, t);
  const yellow = clamp(yellowIn * yellowOut, 0, 1);
  // Crisp radial click-tick burst immediately upon snap-fit.
  const tickAge = (t - endSec) / 0.42;
  const clickTick = tickAge >= 0 && tickAge <= 1 ? Math.sin(tickAge * Math.PI) : 0;
  return { drop, yellow, clickTick };
}

/** Pure data evaluation: 4-step mortise-and-tenon desk lamp isometric assembly schedule. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // 4-step sequential assembly across 0..7.5s, followed by hero inspection & checkmarks through 9.1..10s.
  // Step 1: Base plinth lands (0.35 -> 1.65s)
  // Step 2: Vertical mortise-and-tenon column + brass pin (1.85 -> 3.45s)
  // Step 3: Cantilever arm + locking wedge (3.70 -> 5.35s)
  // Step 4: Angled lamp shade + brass finial cap (5.60 -> 7.25s)
  const s1 = stepMotion(t, 0.35, 1.65);
  const s2 = stepMotion(t, 1.85, 3.45);
  const s3 = stepMotion(t, 3.70, 5.35);
  const s4 = stepMotion(t, 5.60, 7.25);

  let activeStep = 1;
  if (t >= 5.45) activeStep = 4;
  else if (t >= 3.55) activeStep = 3;
  else if (t >= 1.75) activeStep = 2;

  const loupeReveal = smoothstep(3.15, 3.95, t);
  const checkReveal = smoothstep(7.35, 8.15, t);
  const titleReveal = smoothstep(6.90, 7.95, t);
  const lampGlow = smoothstep(7.65, 8.45, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/ortho-assembly-guide', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      activeStep,
      steps: [s1, s2, s3, s4],
      explodeSpread: p.explodeSpread,
      lineWeight: p.lineWeight,
      safetyYellow: p.safetyYellow,
      paperTone: p.paperTone,
      loupeReveal,
      checkReveal,
      titleReveal,
      lampGlow,
    },
  };
}
