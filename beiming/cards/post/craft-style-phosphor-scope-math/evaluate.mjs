import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;

/** Evaluate exact harmonic Lissajous coordinate & beam velocity at parameter s in [0, TAU]. */
export function sampleLissajous(s, fx, fy, deltaPhi) {
  const x = Math.sin(fx * s + deltaPhi);
  const y = Math.sin(fy * s);
  const dx = fx * Math.cos(fx * s + deltaPhi);
  const dy = fy * Math.cos(fy * s);
  const speed = Math.hypot(dx, dy);
  return { x, y, speed };
}

/** Evaluate odd-harmonic Fourier square-wave synthesis sum(k=1..harmonics) at phase theta. */
export function sampleFourierWave(theta, harmonics) {
  let sum = 0;
  for (let n = 0; n < harmonics; n++) {
    const k = 2 * n + 1;
    sum += (4 / (k * Math.PI)) * Math.sin(k * theta);
  }
  return sum;
}

/** Pure analytic oscilloscope evaluation: real harmonic frequency sweep, phase lock, Fourier order & cursor. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // Act 1 sweeps cleanly from 1:2 -> 2:3 -> target fx:fy (default 3:4) in Act 2-3.
  const toMid = easeInOutCubic(clamp((t - 1.2) / 1.4, 0, 1));
  const toTarget = easeInOutCubic(clamp((t - 3.2) / 1.4, 0, 1));
  const activeFx = lerp(lerp(1, 2, toMid), p.freqRatioX, toTarget);
  const activeFy = lerp(lerp(2, 3, toMid), p.freqRatioY, toTarget);

  // Smooth phase drift in Acts 1-2, settling into clean resonant pi/4 + slow gentle breathe in Act 3.
  const freePhase = t * 0.62;
  const lockedPhase = Math.PI * 0.25 + 0.14 * Math.sin((t - 7.0) * 0.55);
  const lockMix = smoothstep(6.2, 7.6, t);
  const deltaPhi = lerp(freePhase, lockedPhase, lockMix);
  const deltaPhiWrapped = ((deltaPhi % TAU) + TAU) % TAU;

  // Fourier harmonic count rises 1 -> 3 -> 5 -> 7 across the 3 acts.
  const fourierHarmonics = t < 2.2 ? 1 : t < 4.2 ? 3 : t < 6.0 ? 5 : 7;

  // Live electron beam head parameter on [0, TAU].
  const beamHeadS = (t * 2.15) % TAU;
  const headPt = sampleLissajous(beamHeadS, activeFx, activeFy, deltaPhi);

  // Amber trigger cursor locks onto a real analytical peak node on the Lissajous curve.
  const cursorS = (Math.PI * 0.5) / Math.max(1, activeFy);
  const cursorPt = sampleLissajous(cursorS, activeFx, activeFy, deltaPhi);
  const cursorLock = smoothstep(3.3, 4.1, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/phosphor-scope-math', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      activeFx: Number(activeFx.toFixed(3)),
      activeFy: Number(activeFy.toFixed(3)),
      ratioLabel: `${p.freqRatioX}:${p.freqRatioY}`,
      deltaPhi,
      deltaPhiDeg: Number(((deltaPhiWrapped * 180) / Math.PI).toFixed(1)),
      fourierHarmonics,
      beamHeadS,
      beamHead: { x: Number(headPt.x.toFixed(4)), y: Number(headPt.y.toFixed(4)) },
      cursor: { x: Number(cursorPt.x.toFixed(4)), y: Number(cursorPt.y.toFixed(4)), lock: cursorLock },
      vppVolts: Number((7.6 + 0.2 * Math.cos(deltaPhi)).toFixed(2)),
      timeDivMs: t < 3.3 ? 10.0 : t < 7.0 ? 5.0 : 2.0,
      titleAlpha: smoothstep(6.8, 7.7, t),
    },
  };
}
