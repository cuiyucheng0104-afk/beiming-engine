import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

const FPS = 24;
const DURATION = 10;

function wrapPos(rad) {
  return ((rad % TAU) + TAU) % TAU;
}

function sampleVesselPos(idx, t) {
  const s = clamp(t / DURATION, 0, 1);
  if (idx === 0) {
    // Hero survey vessel TGT-01 curving cleanly through the central archipelago strait.
    const x = lerp(-0.62, 0.56, s) + 0.09 * Math.sin(s * Math.PI * 2);
    const y = lerp(0.56, -0.44, s) - 0.08 * Math.sin(s * Math.PI);
    return [x, y];
  }
  const paths = [
    [[-0.78, -0.18], [-0.14, -0.66]],
    [[0.74, 0.36], [0.22, 0.72]],
    [[-0.30, 0.76], [0.46, 0.16]],
    [[0.16, -0.78], [0.74, -0.12]],
  ];
  const [a, b] = paths[(idx - 1) % paths.length];
  return [lerp(a[0], b[0], s), lerp(a[1], b[1], s)];
}

/** Pure analytic radar evaluation: angular beam lag, radial sonar pulses, vessel wakes, zero history. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const startAngle = -Math.PI * 0.5;
  const sweptRad = 0.42 + t * p.sweepRate * TAU;
  const beamAngle = startAngle + sweptRad;
  const beamAzimuthDeg = ((beamAngle + Math.PI * 0.5) * 180 / Math.PI % 360 + 360) % 360;

  // Periodic analytic outward radial lidar/sonar pulses (Act 1 soft ping, Act 2 & Act 3 full bursts).
  let pulseRadius = -1;
  let pulseStrength = 0;
  for (const [t0, dur, amp] of [[1.30, 1.55, 0.55], [3.35, 1.85, 1.0], [6.95, 1.95, 0.95]]) {
    if (t >= t0 && t <= t0 + dur) {
      const k = (t - t0) / dur;
      pulseRadius = k * 1.12;
      pulseStrength = amp * Math.sin(k * Math.PI);
    }
  }

  const vessels = [];
  const names = ['TGT-01', 'VES-02', 'VES-03', 'VES-04', 'VES-05'];
  const speeds = [14.8, 11.2, 9.6, 13.4, 10.5];
  for (let i = 0; i < 5; i++) {
    const [x, y] = sampleVesselPos(i, t);
    const [nx, ny] = sampleVesselPos(i, Math.min(DURATION, t + 0.15));
    const hdgDeg = ((Math.atan2(ny - y, nx - x) + Math.PI * 0.5) * 180 / Math.PI % 360 + 360) % 360;
    const ang = Math.atan2(y, x);
    const r = Math.hypot(x, y);
    const lag = wrapPos(beamAngle - ang);
    const visited = sweptRad >= wrapPos(ang - startAngle);
    const decayRate = 1.65 / Math.max(0.35, p.phosphorDecay);
    const beamFlare = visited ? Math.exp(-lag * decayRate * 1.8) : 0;
    const ringHit = pulseStrength > 0 ? Math.exp(-Math.pow((r - pulseRadius) / 0.06, 2)) * pulseStrength : 0;

    const wakes = [];
    for (let w = 1; w <= 4; w++) {
      const wt = Math.max(0, t - w * 0.65);
      const [wx, wy] = sampleVesselPos(i, wt);
      wakes.push({ x: wx, y: wy, alpha: clamp(1 - w * 0.22, 0.12, 0.85) });
    }
    vessels.push({
      id: names[i],
      hero: i === 0,
      x,
      y,
      r,
      ang,
      rngNm: Number((r * 25).toFixed(1)),
      brgDeg: Number((((ang + Math.PI * 0.5) * 180 / Math.PI % 360 + 360) % 360).toFixed(1)),
      hdgDeg: Number(hdgDeg.toFixed(1)),
      sogKn: speeds[i],
      visited,
      flare: clamp(beamFlare + ringHit * 0.75, 0, 1.25),
      wakes,
    });
  }

  // Hero vessel distance to synthetic submerged central shoal near (-0.01, -0.02).
  const hero = vessels[0];
  const shoalDist = Math.hypot(hero.x + 0.01, hero.y + 0.02);
  const waterDepthM = Number((16.8 + clamp(shoalDist / 0.50, 0, 1) * 28.4).toFixed(1));
  const reefAlert = waterDepthM < 22.0 && t >= 3.6 && t <= 7.0;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/radar-sweep-doc', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      startAngle,
      sweptRad,
      beamAngle,
      beamAzimuthDeg: Number(beamAzimuthDeg.toFixed(1)),
      pulseRadius,
      pulseStrength,
      vessels,
      waterDepthM,
      reefAlert,
      headerScan: smoothstep(0.10, 0.72, t),
      targetScan: smoothstep(3.20, 3.92, t),
      titleScan: smoothstep(6.82, 7.50, t),
    },
  };
}
