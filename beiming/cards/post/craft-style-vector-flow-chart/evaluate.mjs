import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, fbm2d, lerp, smoothstep } from '../../_style-lib/noise.mjs';

const FPS = 30;
const DURATION = 10;

/** Synthetic Pacific archipelago islands (normalized chart space [0..1]x[0..1], purely fictional bathymetry). */
export const SYNTHETIC_ISLANDS = Object.freeze([
  { name: '青岚岛', en: 'QINGLAN ATOLL', x: 0.25, y: 0.36, r: 0.115, h: 0.92 },
  { name: '南溟礁', en: 'NANMING RIDGE', x: 0.38, y: 0.21, r: 0.088, h: 0.78 },
  { name: '东汐屿', en: 'DONGXI ISLE', x: 0.84, y: 0.72, r: 0.105, h: 0.85 },
  { name: '白沙湾', en: 'BAISHA SHOAL', x: 0.87, y: 0.24, r: 0.082, h: 0.68 },
]);

/** Analytical synthetic island terrain height in [0, 1]. */
export function islandElevation(nx, ny) {
  let elev = 0;
  for (let i = 0; i < SYNTHETIC_ISLANDS.length; i++) {
    const isl = SYNTHETIC_ISLANDS[i];
    const dx = (nx - isl.x) * 1.45;
    const dy = (ny - isl.y);
    const d2 = (dx * dx + dy * dy) / (isl.r * isl.r);
    elev += isl.h * Math.exp(-d2 * 1.55);
  }
  const n = (fbm2d(nx * 6.5 + 2.1, ny * 6.5 + 4.3, { octaves: 3, seed: 89 }) - 0.5) * 0.24;
  return clamp(elev + n * clamp(elev * 1.8, 0, 1), 0, 1);
}

/** Analytical cyclone center at time t (tracks cleanly NW from SE Pacific into hero right-of-center framing). */
export function sampleCycloneCenter(t) {
  const s = easeInOutCubic(clamp(t / 8.8, 0, 1));
  const x = lerp(0.76, 0.615, s) + 0.028 * Math.sin(s * Math.PI);
  const y = lerp(0.64, 0.455, s) - 0.032 * Math.sin(s * Math.PI * 0.85);
  return [x, y];
}

/** Analytical physical wind velocity field [vx, vy, speedNorm] with Rankine cyclone + trade winds + island deflection. */
export function sampleWindField(nx, ny, cycloneX, cycloneY, intensity, t) {
  // Base Pacific monsoon trade flow (gently curving NE -> WNW).
  let vx = -0.34 + 0.10 * Math.sin(ny * 4.5 + t * 0.18);
  let vy = -0.09 + 0.08 * Math.cos(nx * 3.8 - t * 0.14);

  // Cyclonic Rankine vortex (counter-clockwise Northern Hemisphere inflow + calm eye).
  const dx = (nx - cycloneX) * 1.62;
  const dy = (ny - cycloneY);
  const r = Math.hypot(dx, dy);
  const eyeR = 0.058;
  const maxR = 0.34;
  if (r > 1e-4) {
    // Tangential speed ramps linearly inside eye, decays smoothly outside eyewall.
    const profile = r < eyeR
      ? (r / eyeR) * 0.62
      : Math.exp(-((r - eyeR) / maxR) * 1.45);
    const swirl = profile * intensity * 1.12;
    const inflow = profile * intensity * 0.24;
    const tx = dy / r;
    const ty = -dx / r;
    vx += (tx * swirl - (dx / r) * inflow) / 1.62;
    vy += (ty * swirl - (dy / r) * inflow);
  }

  // Topographic deflection & surface friction slowdown over synthetic archipelago islands.
  for (let i = 0; i < SYNTHETIC_ISLANDS.length; i++) {
    const isl = SYNTHETIC_ISLANDS[i];
    const ix = (nx - isl.x) * 1.45;
    const iy = (ny - isl.y);
    const d = Math.hypot(ix, iy);
    if (d < isl.r * 1.55 && d > 1e-4) {
      const k = 1 - clamp((d - isl.r * 0.45) / (isl.r * 1.1), 0, 1);
      // Push flow tangentially around island slope and damp speed over land.
      const push = k * 0.32;
      vx += (ix / d) * push * 0.55;
      vy += (iy / d) * push * 0.80;
      const damp = 1 - k * 0.52;
      vx *= damp;
      vy *= damp;
    }
  }

  const speed = Math.hypot(vx * 1.35, vy);
  const speedNorm = clamp(speed / 1.32, 0, 1.15);
  return [vx, vy, speedNorm];
}

/** Pure analytic evaluation for Pacific monsoon vector-flow chart. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  const [cycloneX, cycloneY] = sampleCycloneCenter(t);
  // Cyclone intensifies from tropical depression (Act 1) -> mature typhoon (Act 2-3).
  const cycloneIntensity = p.vortexStrength * lerp(0.42, 1.0, smoothstep(0.6, 5.4, t));
  const peakWindMs = Number((18.5 + cycloneIntensity * 27.4).toFixed(1));
  const centralHpa = Number((1004 - cycloneIntensity * 46.5).toFixed(0));

  // Dated historical cyclone track beads along path up to current time t.
  const track = [];
  const dayMarks = [0.0, 2.0, 4.0, 6.0, 8.2];
  for (let k = 0; k < dayMarks.length; k++) {
    const dtMark = dayMarks[k];
    const [tx, ty] = sampleCycloneCenter(dtMark);
    track.push({
      day: `D0${k + 1}`,
      x: Number(tx.toFixed(4)),
      y: Number(ty.toFixed(4)),
      reached: t >= dtMark - 0.1,
    });
  }

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/vector-flow-chart', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cycloneX: Number(cycloneX.toFixed(4)),
      cycloneY: Number(cycloneY.toFixed(4)),
      cycloneIntensity: Number(cycloneIntensity.toFixed(4)),
      peakWindMs,
      centralHpa,
      flowClock: Number((t * p.flowSpeed).toFixed(4)),
      track,
      titleAlpha: smoothstep(6.8, 7.7, t),
    },
  };
}
