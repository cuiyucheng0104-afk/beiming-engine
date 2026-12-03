import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { cadenceIndex, clamp, easeInOutCubic, easeOutCubic, lerp, quantizeFrame, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

/** Analytic 3D track curve in diorama world coordinates (x, y, z). */
export function sampleTrackPoint(s) {
  const u = clamp(s, 0, 1);
  const x = lerp(-5.8, 5.6, u);
  const z = Math.sin(u * Math.PI * 1.35 - 0.55) * 1.85 + 0.35;
  // Arch gently over the central creek bridge around u = 0.50.
  const bridgeBump = Math.exp(-Math.pow((u - 0.50) / 0.16, 2)) * 0.62;
  const y = 0.18 + bridgeBump;
  return [x, y, z];
}

export function sampleTrackTangent(s) {
  const eps = 0.004;
  const a = sampleTrackPoint(clamp(s - eps, 0, 1));
  const b = sampleTrackPoint(clamp(s + eps, 0, 1));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dy, dz) || 1;
  return [dx / len, dy / len, dz / len];
}

/** Pure deterministic 24fps (1-on-2 quantized) diorama camera, toy train, wind & sky-thinning state. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  const heldFrame = quantizeFrame(Math.max(0, Math.floor(frame)), p.cadenceStep);
  const heldT = clamp(heldFrame / NATIVE_FPS, 0, DURATION_SEC);
  const cadenceStepIdx = cadenceIndex(Math.max(0, Math.floor(frame)), p.cadenceStep);

  // Smooth miniature train advancing along the 3D track from left hill -> bridge -> village hero spot.
  const trainU = lerp(0.11, 0.72, easeInOutCubic(clamp(heldT / 9.1, 0, 1)));
  const trainPos = sampleTrackPoint(trainU);
  const trainTan = sampleTrackTangent(trainU);
  const trainYaw = Math.atan2(trainTan[0], trainTan[2]);

  // Smooth continuous 3D camera spline (never snaps, leaves clean open sky at top for Act 3 title).
  const camU = easeInOutCubic(clamp(heldT / 9.0, 0, 1));
  const camEye = [
    lerp(-5.6, 2.1, camU) + Math.sin(camU * Math.PI) * 0.85,
    lerp(4.2, 3.45, camU) - Math.sin(camU * Math.PI) * 0.25,
    lerp(9.6, 8.8, camU),
  ];
  // Smooth gaze direction with subtle lag behind the locomotive.
  const gazePos = sampleTrackPoint(clamp(trainU - 0.04, 0.08, 0.72));
  const camTarget = [
    lerp(-1.1, gazePos[0] * 0.55 + 0.4, camU),
    lerp(1.45, 1.55, camU),
    lerp(0.1, gazePos[2] * 0.42, camU),
  ];

  // Gentle breeze & puffing crayon steam rings (zero static boiling!).
  const windPhase = heldT * 1.85;
  const puffPhase = (heldT * 1.4) % 1;
  const steamPuffs = [];
  for (let i = 0; i < 6; i++) {
    const age = (heldT * 0.72 + i / 6) % 1;
    const srcU = clamp(trainU - age * 0.04, 0.06, 0.94);
    const sp = sampleTrackPoint(srcU);
    steamPuffs.push({
      x: sp[0] - age * 0.48 + Math.sin(windPhase + i * 1.3) * 0.14,
      y: sp[1] + 0.88 + age * 1.55,
      z: sp[2] - age * 0.18,
      radius: lerp(0.14, 0.42, easeOutCubic(age)),
      alpha: clamp(Math.sin(age * Math.PI) * 1.1, 0, 1),
      seed: 300 + i * 17,
    });
  }

  // Thin out upper-left sky crayon before handwritten title appears directly on clean cream paper.
  const skyThin = easeInOutCubic(smoothstep(6.2, 7.3, t));
  const titleReveal = easeOutCubic(smoothstep(6.9, 8.2, t));
  const subtitleReveal = easeOutCubic(smoothstep(7.5, 8.6, t));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/wax-crayon-diorama', fps: NATIVE_FPS }),
      frame,
      heldFrame,
      heldT,
      cadenceStepIdx,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      trainU,
      trainPos,
      trainYaw,
      camEye,
      camTarget,
      windPhase,
      puffPhase,
      steamPuffs,
      skyThin,
      titleReveal,
      subtitleReveal,
      wheelAngle: trainU * TAU * 8,
    },
  };
}
