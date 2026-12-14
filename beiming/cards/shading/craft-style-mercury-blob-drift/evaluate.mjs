// 来源：本文件参考 肖雄 sy-style-100 固定快照里 14-liquid 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/14-liquid/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/mercury-blob-drift data evaluator: 30fps speed-ramped fluid kinematics, astrolabe cast & macro camera.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInCubic,
  easeInOutCubic,
  easeInOutSine,
  easeOutCubic,
  invLerp,
  lerp,
  smoothstep,
  TAU,
} from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

const GRAVITY = 21.5;
const RELEASE_Y = 4.35;

// Staggered mercury drops: lead heavy bead + five tributary droplets forming the tidal basin.
const DROP_SCHEDULE = Object.freeze([
  { tRelease: -0.256, x: 0.0, z: 0.04, r: 0.355, lead: true },
  { tRelease: 0.255, x: -1.16, z: -0.24, r: 0.270, lead: false },
  { tRelease: 0.485, x: 1.10, z: 0.20, r: 0.255, lead: false },
  { tRelease: 0.650, x: -0.54, z: 0.58, r: 0.225, lead: false },
  { tRelease: 0.775, x: 0.66, z: -0.52, r: 0.215, lead: false },
  { tRelease: 0.990, x: -0.14, z: -0.76, r: 0.195, lead: false },
]);

// Eight fine crown droplets ejected radially around the lead impact rim.
const SPRAY_SPECS = Object.freeze(
  Array.from({ length: 8 }, (_, idx) => {
    const angle = (idx / 8) * TAU + 0.21;
    const hSpeed = 1.18 + ((idx * 5) % 4) * 0.14;
    const vSpeed = 2.42 + ((idx * 3) % 3) * 0.24;
    const radius = 0.044 + (idx % 3) * 0.011;
    return Object.freeze({ angle, hSpeed, vSpeed, radius });
  }),
);

// Continuous macro-to-hero camera keyframes (Catmull-Rom spline in world space).
const CAM_KEYS = Object.freeze([
  { t: 0.0, pos: [0.34, 0.36, 2.55], aim: [0.0, 0.32, 0.04], focus: [0.0, 0.28, 0.04], blur: 0.38 },
  { t: 1.5, pos: [0.46, 0.42, 2.86], aim: [0.0, 0.24, 0.04], focus: [0.0, 0.24, 0.04], blur: 0.34 },
  { t: 2.6, pos: [0.86, 0.96, 4.48], aim: [0.0, 0.24, 0.0], focus: [0.0, 0.22, 0.0], blur: 0.22 },
  { t: 4.0, pos: [0.46, 0.78, 4.88], aim: [0.0, 0.66, 0.0], focus: [0.0, 0.66, 0.0], blur: 0.18 },
  { t: 5.4, pos: [-0.42, 0.68, 4.72], aim: [0.0, 0.66, 0.0], focus: [0.0, 0.86, 0.0], blur: 0.18 },
  { t: 6.9, pos: [-0.68, 0.92, 4.52], aim: [0.0, 0.68, 0.0], focus: [0.0, 0.86, 0.0], blur: 0.16 },
  { t: 8.6, pos: [0.46, 0.96, 4.34], aim: [0.0, 0.66, 0.0], focus: [0.0, 0.86, 0.0], blur: 0.14 },
  { t: 10.0, pos: [0.58, 1.00, 4.26], aim: [0.0, 0.66, 0.0], focus: [0.0, 0.86, 0.0], blur: 0.14 },
]);

function impactTimeOf(drop) {
  return drop.tRelease + Math.sqrt((2 * (RELEASE_Y - drop.r)) / GRAVITY);
}

const LEAD_IMPACT_SIM = impactTimeOf(DROP_SCHEDULE[0]);

/** Underdamped unit step spring starting at 0 with overshoot around 1. */
function dampedStep(elapsed, stiffness, damping) {
  if (elapsed <= 0) return 0;
  const zeta = damping / (2 * Math.sqrt(stiffness));
  const w0 = Math.sqrt(stiffness);
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const env = Math.exp(-zeta * w0 * elapsed);
    return 1 - env * (Math.cos(wd * elapsed) + ((zeta * w0) / wd) * Math.sin(wd * elapsed));
  }
  return 1 - Math.exp(-w0 * elapsed) * (1 + w0 * elapsed);
}

/** Smooth bell pulse in [a, b]. */
function pulseWindow(t, a, b) {
  if (t <= a || t >= b) return 0;
  return Math.sin((Math.PI * (t - a)) / (b - a));
}

/** Strictly monotonic speed-ramped fluid clock: slow-motion macro window across impact & crown. */
export function fluidSimTime(tReal) {
  const t = clamp(tReal, 0, DURATION_SEC);
  const tSlowStart = 0.30;
  const tSlowFull = 0.50;
  const tSlowHoldEnd = 1.40;
  const tRampEnd = 1.98;
  const slowRate = 0.24;

  if (t <= tSlowStart) return t;
  if (t <= tSlowFull) {
    const dt = t - tSlowStart;
    const span = tSlowFull - tSlowStart;
    return tSlowStart + dt - ((1 - slowRate) * dt * dt) / (2 * span);
  }
  const sAtFull = tSlowStart + 0.5 * (1 + slowRate) * (tSlowFull - tSlowStart);
  if (t <= tSlowHoldEnd) {
    return sAtFull + slowRate * (t - tSlowFull);
  }
  const sAtHoldEnd = sAtFull + slowRate * (tSlowHoldEnd - tSlowFull);
  if (t <= tRampEnd) {
    const dt = t - tSlowHoldEnd;
    const span = tRampEnd - tSlowHoldEnd;
    return sAtHoldEnd + slowRate * dt + ((1 - slowRate) * dt * dt) / (2 * span);
  }
  const sAtRampEnd = sAtHoldEnd + 0.5 * (1 + slowRate) * (tRampEnd - tSlowHoldEnd);
  return sAtRampEnd + (t - tRampEnd);
}

function catmull1d(p0, p1, p2, p3, u) {
  const u2 = u * u;
  const u3 = u2 * u;
  return 0.5 * (
    2 * p1
    + (-p0 + p2) * u
    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2
    + (-p0 + 3 * p1 - 3 * p2 + p3) * u3
  );
}

function sampleCamera(tReal) {
  let idx = 0;
  while (idx < CAM_KEYS.length - 2 && tReal > CAM_KEYS[idx + 1].t) idx++;
  const k0 = CAM_KEYS[Math.max(0, idx - 1)];
  const k1 = CAM_KEYS[idx];
  const k2 = CAM_KEYS[idx + 1];
  const k3 = CAM_KEYS[Math.min(CAM_KEYS.length - 1, idx + 2)];
  const u = easeInOutSine(clamp(invLerp(k1.t, k2.t, tReal), 0, 1));
  const interp3 = (field) => [0, 1, 2].map((axis) => catmull1d(k0[field][axis], k1[field][axis], k2[field][axis], k3[field][axis], u));

  const pos = interp3('pos');
  const aim = interp3('aim');
  const focus = interp3('focus');

  // Subtle organic camera breath so the hero hold feels filmed through a real macro lens.
  pos[0] += 0.011 * Math.sin(tReal * 1.25) + 0.005 * Math.sin(tReal * 2.9 + 0.8);
  pos[1] += 0.008 * Math.sin(tReal * 1.65 + 1.9);

  return {
    pos,
    aim,
    focusDist: Math.hypot(pos[0] - focus[0], pos[1] - focus[1], pos[2] - focus[2]),
    blurStrength: lerp(k1.blur, k2.blur, u),
  };
}

/** Pure deterministic evaluation of mercury droplets, crown splash, helical rise, astrolabe cast & sweep. */
export function evaluate(_ctx = {}, givenParams = {}, f = 0, dt = 0) {
  const params = resolveStyleParams(card, givenParams);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const sim = fluidSimTime(t);

  // Key choreography windows in simulation time.
  const gatherStart = 1.78;
  const gatherEnd = 2.66;
  const riseStart = 2.64;
  const morphStart = 3.56;
  const morphEnd = 4.46;

  const blobs = [];
  const pushBlob = (x, y, z, rx, ry, rz, rippleAmp = 0, ripplePhase = 0) => {
    blobs.push({ x, y, z, rx, ry, rz, rippleAmp, ripplePhase });
  };

  const detachP = easeInOutCubic(clamp(invLerp(morphStart, morphStart + 0.68, sim), 0, 1));
  const poolGrowP = easeInOutCubic(clamp(invLerp(gatherStart + 0.16, gatherEnd + 0.06, sim), 0, 1));
  const squashAnticipate = pulseWindow(sim, riseStart - 0.06, riseStart + 0.22);

  // 1. Primary and tributary mercury droplets (fall -> damped impact squash -> tidal gather).
  for (let i = 0; i < DROP_SCHEDULE.length; i++) {
    const d = DROP_SCHEDULE[i];
    const age = sim - d.tRelease;
    if (age < 0) continue;
    const hitAge = sim - impactTimeOf(d);
    if (hitAge < 0) {
      const y = RELEASE_Y - 0.5 * GRAVITY * age * age;
      const vel = GRAVITY * age;
      const stretch = 1 + 0.52 * clamp(vel / 12.5, 0, 1);
      const horiz = d.r / Math.sqrt(stretch);
      pushBlob(d.x, Math.max(y, d.r * 0.6), d.z, horiz, d.r * stretch, horiz, 0, 0);
      continue;
    }
    const spread = dampedStep(hitAge, 215, 12.5);
    const flatten = dampedStep(hitAge, 295, 10.8);
    const rx = d.r * (1 + 0.88 * spread);
    const ry = d.r * Math.max(0.24, 1 - 0.50 * flatten);
    const rippleAmp = 0.030 * Math.exp(-3.0 * hitAge) * (d.lead ? 1.35 : 1.0);
    const pullP = easeInOutCubic(clamp(invLerp(gatherStart + i * 0.055, gatherEnd - 0.08 + i * 0.025, sim), 0, 1));
    const keep = 1 - 0.82 * pullP;
    const x = lerp(d.x, 0, pullP);
    const z = lerp(d.z, 0, pullP);
    if (rx * keep > 0.015) {
      pushBlob(x, ry * 0.30 * keep, z, rx * keep, ry * keep, rx * keep, rippleAmp * (1 - pullP), hitAge * 28);
    }
  }

  // 2. Scalloped liquid-chrome impact crown & radially thrown micro-beads on lead strike.
  const crownAge = sim - LEAD_IMPACT_SIM;
  let crown = { active: false, radius: 0, height: 0, wall: 0, lobes: 10, x: 0, z: 0.04 };
  if (crownAge > 0 && crownAge < 0.48) {
    const k = crownAge / 0.48;
    const flare = easeOutCubic(k);
    const crest = Math.sin(Math.PI * clamp(k * 1.12, 0, 1)) * (1 - 0.30 * k);
    crown = {
      active: crest > 0.01,
      radius: 0.22 + 0.72 * flare,
      height: 0.45 * crest,
      wall: 0.036 * (1 - 0.50 * k),
      lobes: 10,
      x: 0.0,
      z: 0.04,
    };
  }

  for (let i = 0; i < SPRAY_SPECS.length; i++) {
    const sp = SPRAY_SPECS[i];
    const flightT = crownAge - 0.09;
    if (flightT <= 0) continue;
    const airDuration = (2 * sp.vSpeed) / GRAVITY;
    const startR = 0.22 + 0.72 * easeOutCubic(clamp(0.09 / 0.48, 0, 1));
    if (flightT < airDuration) {
      const dist = startR + sp.hSpeed * flightT;
      const y = 0.36 + sp.vSpeed * flightT - 0.5 * GRAVITY * flightT * flightT;
      const stretch = 1 + 0.55 * Math.abs(sp.vSpeed - GRAVITY * flightT) / 6.2;
      const rh = sp.radius / Math.sqrt(stretch);
      pushBlob(
        Math.cos(sp.angle) * dist,
        Math.max(y, sp.radius),
        0.04 + Math.sin(sp.angle) * dist,
        rh,
        sp.radius * stretch,
        rh,
      );
    } else {
      const settleT = flightT - airDuration;
      const recoil = easeInOutCubic(clamp(settleT / 0.78, 0, 1));
      const dist = (startR + sp.hSpeed * airDuration) * (1 - recoil);
      const rr = sp.radius * 1.48 * (1 - recoil);
      if (rr > 0.012) {
        pushBlob(
          Math.cos(sp.angle) * dist,
          sp.radius * 0.28,
          0.04 + Math.sin(sp.angle) * dist,
          rr,
          sp.radius * 0.56 * (1 - recoil),
          rr,
        );
      }
    }
  }

  // 3. Coalesced central mirror pool (grows during gather, dips for anticipation, detaches on cast).
  const poolR = (0.90 * poolGrowP + 0.08 * Math.min(1, poolGrowP * 7)) * (1 - detachP);
  const poolH = (0.38 * poolGrowP + 0.05 * Math.min(1, poolGrowP * 7)) * (1 - 0.30 * squashAnticipate) * (1 - detachP);
  if (poolR > 0.025) {
    pushBlob(0, poolH * 0.10, 0, poolR, Math.max(poolH, 0.025), poolR, 0.022 * squashAnticipate, sim * 25);
  }

  // 4. Residual pinch-off bead that falls back onto the dark deck after the astrolabe detaches.
  const pinchSim = 4.22;
  if (sim > pinchSim) {
    const w = sim - pinchSim;
    const dropY0 = 0.64;
    const dropR = 0.072;
    const fallDur = Math.sqrt((2 * (dropY0 - dropR)) / GRAVITY);
    if (w < fallDur) {
      pushBlob(0.12, dropY0 - 0.5 * GRAVITY * w * w, 0.06, dropR * 0.84, dropR * 1.32, dropR * 0.84);
    } else {
      const sp = dampedStep(w - fallDur, 250, 13.5);
      pushBlob(0.12, dropR * 0.22, 0.06, dropR * (1 + 1.05 * sp), dropR * 0.44, dropR * (1 + 1.05 * sp));
    }
  }

  // 5. Twin-strand helical mercury rise column (Act 2 dramatic ascent, cleanly framed inside headroom).
  const riseAge = sim - (riseStart + 0.08);
  const columnActive = riseAge > 0 && detachP < 0.995;
  const colHeight = columnActive ? Math.max(0.06, 1.38 * dampedStep(riseAge, 118, 8.8)) : 0;
  const swayDecay = Math.exp(-Math.max(riseAge, 0) * 2.2);
  const column = {
    active: columnActive,
    height: colHeight,
    baseY: 0.56 * detachP,
    radius: 0.34 * (1 - 0.18 * detachP),
    blendK: lerp(params.mergeTension * 1.55, params.mergeTension * 1.02, detachP),
    swayX: 0.14 * Math.sin(riseAge * 7.6) * swayDecay,
    swayZ: 0.08 * Math.cos(riseAge * 6.2) * swayDecay,
    helixTwist: 2.5 + riseAge * 2.4,
    tendrilOffset: 0.24 * (1 - detachP * 0.68) * smoothstep(0.05, 0.42, riseAge),
    tendrilRadius: 0.118 * (1 - 0.24 * detachP),
  };

  // 6. Sculpted Beiming Mercury Astrolabe Ring & Suspended Core Pearl (hovering cleanly above mirror deck).
  const morphP = clamp(easeInOutCubic(clamp(invLerp(morphStart, morphEnd, sim), 0, 1)), 0, 1);
  const settleAge = sim - morphEnd;
  const jelly = settleAge > 0 ? Math.exp(-settleAge * 3.1) * Math.sin(settleAge * 12.5) : 0;
  const astrolabeY = 0.86 + 0.025 * Math.sin(t * 1.6) + 0.048 * jelly;
  const astrolabeYaw = lerp(-0.54, 0.44, easeInOutSine(clamp(invLerp(3.6, 9.2, sim), 0, 1)));
  const astrolabePitch = 0.20 + 0.05 * Math.sin(t * 1.15);
  const meridianSpin = sim * 0.60;
  const astrolabe = {
    morph: morphP,
    y: astrolabeY,
    yaw: astrolabeYaw,
    pitch: astrolabePitch,
    outerR: 0.64 * (1 + 0.030 * jelly),
    outerTube: 0.136 * (1 - 0.042 * jelly),
    innerR: 0.45 * (1 - 0.024 * jelly),
    innerTube: 0.068 * (1 + 0.036 * jelly),
    innerSpin: meridianSpin,
    coreR: 0.200 * (1 + 0.048 * jelly),
  };

  // 7. Four orbiting mercury satellite beads peeling off and fusing back into the astrolabe rim.
  const satellites = [];
  const satStart = morphEnd - 0.08;
  const satEnd = 7.15;
  if (sim > satStart && sim < satEnd) {
    for (let i = 0; i < 4; i++) {
      const w = sim - satStart;
      const eject = easeOutCubic(clamp(w / 0.48, 0, 1));
      const reabsorb = easeInCubic(clamp(invLerp(5.62 + i * 0.20, 6.82 + i * 0.08, sim), 0, 1));
      const orbitR = lerp(0.56, 1.24 + i * 0.09, eject) * (1 - reabsorb) + 0.54 * reabsorb;
      const theta = i * (TAU / 4) + 0.45 + w * (2.05 - i * 0.20);
      const bobY = 0.30 * Math.sin(theta * 1.55 + i * 1.1) * (1 - reabsorb) * eject;
      const rad = (0.112 - i * 0.011) * clamp(w / 0.20, 0, 1) * (1 - 0.80 * reabsorb);
      if (rad > 0.012) {
        satellites.push({
          x: Math.cos(theta) * orbitR,
          y: Math.max(0.18, astrolabeY + bobY),
          z: Math.sin(theta) * orbitR * 0.52,
          r: rad,
        });
      }
    }
  }

  // 8. Tight world-space AABB for ray acceleration in comp.mjs.
  let minX = 1e3, minY = 1e3, minZ = 1e3;
  let maxX = -1e3, maxY = -1e3, maxZ = -1e3;
  const expand = (x, y, z, hx, hy, hz) => {
    if (x - hx < minX) minX = x - hx;
    if (y - hy < minY) minY = y - hy;
    if (z - hz < minZ) minZ = z - hz;
    if (x + hx > maxX) maxX = x + hx;
    if (y + hy > maxY) maxY = y + hy;
    if (z + hz > maxZ) maxZ = z + hz;
  };
  const pad = params.mergeTension * 0.45 + 0.14;
  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    expand(b.x, b.y, b.z, b.rx + pad, b.ry + pad, b.rz + pad);
  }
  if (crown.active) {
    expand(crown.x, 0.26, crown.z, crown.radius + 0.24, crown.height + 0.28, crown.radius + 0.24);
  }
  if (column.active) {
    expand(0, column.baseY + column.height * 0.5, 0, 0.85, column.height * 0.5 + 0.45, 0.85);
  }
  if (astrolabe.morph > 0.001) {
    expand(0, astrolabe.y, 0, 0.96, 0.96, 0.96);
  }
  for (let i = 0; i < satellites.length; i++) {
    const s = satellites[i];
    expand(s.x, s.y, s.z, s.r + 0.34, s.r + 0.34, s.r + 0.34);
  }
  if (minX > maxX) {
    minX = -1; minY = 0; minZ = -1; maxX = 1; maxY = 1; maxZ = 1;
  }

  // 9. Studio environment modulation: pearlescent ramp, sweep light bar & caption entrance.
  const pearlLevel = params.pearlTint * (0.20 + 0.80 * easeInOutSine(clamp(invLerp(5.8, 7.6, t), 0, 1)));
  const sweepAzimuth = lerp(-1.35, 1.35, easeInOutSine(clamp(invLerp(6.45, 8.75, t), 0, 1)));
  const sweepStrength = 3.7 * pulseWindow(t, 6.45, 8.75) + 0.85 * smoothstep(8.4, 9.2, t);
  const fadeIn = easeOutCubic(clamp(t / 0.42, 0, 1));
  const titleAlpha = easeOutCubic(clamp(invLerp(6.9, 8.0, t), 0, 1));

  // Determine clear semantic phase label for tests and diagnostics.
  const phase = t < 1.6 ? 'impact-crown'
    : t < 3.1 ? 'droplet-rain'
      : t < 4.7 ? 'helical-rise'
        : t < 6.4 ? 'astrolabe-cast'
          : 'sweep-hero';

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/mercury-blob-drift', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      sim,
      act: stage.act,
      actName: stage.name,
      phase,
      params,
      blobs,
      crown,
      column,
      astrolabe,
      satellites,
      bounds: { min: [minX, Math.max(-0.08, minY), minZ], max: [maxX, maxY, maxZ] },
      camera: sampleCamera(t),
      pearlLevel,
      sweepAzimuth,
      sweepStrength,
      fadeIn,
      titleAlpha,
    },
  };
}
