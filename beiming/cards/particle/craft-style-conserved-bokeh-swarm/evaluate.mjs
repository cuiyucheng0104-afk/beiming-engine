import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

const FPS = 60;
const DURATION = 10;

// 5 optical bokeh pyramid tiers: sharp core sparks -> huge foreground optical circles.
const TIER_RADII = [2.2, 5.2, 12.5, 28.0, 62.0];
const TIER_ENERGY = [1.0, 0.72, 0.42, 0.20, 0.095];

/** Closed-form conserved particle state at normalized coordinates [0..1]x[0..1]. */
export function sampleConservedParticle(i, total, t, bokehSpread = 1.05) {
  const h0 = hash1d(i, 101);
  const h1 = hash1d(i, 211);
  const h2 = hash1d(i, 307);
  const h3 = hash1d(i, 409);
  const h4 = hash1d(i, 521);

  // Permanent identity: 0 = warm amber-gold hero family, 1 = sprout-lime companion family, 2 = rare distant cool starlight (<7%).
  const group = h4 < 0.065 ? 2 : (i % 2 === 0 ? 0 : 1);

  // Permanent 5-tier bokeh depth assignment (weighted toward sharp/mid orbs, sparse huge foreground circles).
  const tier = h3 < 0.34 ? 0 : h3 < 0.64 ? 1 : h3 < 0.84 ? 2 : h3 < 0.945 ? 3 : 4;

  // Act 1 (0..3.3s): Dispersed firefly meadow swarm drifting along gentle multi-frequency sine arcs.
  const baseX1 = 0.08 + h0 * 0.84;
  const baseY1 = 0.14 + h1 * 0.72;
  const x1 = baseX1 + 0.028 * Math.sin(t * (0.7 + h2 * 0.6) + h0 * TAU) + 0.014 * Math.cos(t * 1.15 + h1 * TAU);
  const y1 = baseY1 + 0.032 * Math.cos(t * (0.65 + h3 * 0.5) + h1 * TAU) - 0.012 * Math.sin(t * 0.9 + h2 * TAU);

  // Act 2 (3.3..7.0s): Twin-arm luminous spiral galaxy rotating around (0.56, 0.49).
  const gCx = 0.56;
  const gCy = 0.49;
  const arm = group === 1 ? 1 : 0;
  const frac = (i + 0.5) / Math.max(1, total);
  const spiralR = 0.035 + Math.pow(frac, 0.72) * 0.36;
  const twist = spiralR * 7.8 + arm * Math.PI + (h2 - 0.5) * 0.55;
  const spin = (t - 3.3) * (0.58 + (1 - spiralR) * 0.42);
  const ang2 = twist + spin;
  const x2 = gCx + Math.cos(ang2) * spiralR * 1.16;
  const y2 = gCy + Math.sin(ang2) * spiralR * 0.76;

  // Act 3 (7.0..10.0s, settled by 9.1s): Luminous geometric constellation ring & celestial astrolabe right-of-center.
  const cCx = 0.635;
  const cCy = 0.485;
  let x3;
  let y3;
  if (group === 2) {
    // Distant cool background starfield scattered cleanly across dark void.
    x3 = 0.06 + h0 * 0.88;
    y3 = 0.07 + h1 * 0.84;
  } else if (i % 7 === 0) {
    // Inner celestial astrolabe ring (12 harmonic vertices + delicate orbit).
    const a3 = frac * TAU * 3 + (t - 7.0) * 0.07;
    const r3 = 0.115 + 0.012 * Math.sin(a3 * 6);
    x3 = cCx + Math.cos(a3) * r3 * 0.5625 * 1.78;
    y3 = cCy + Math.sin(a3) * r3 * 1.78;
  } else if (i % 3 === 0) {
    // Outer grand constellation halo ring.
    const a3 = frac * TAU + (t - 7.0) * 0.045;
    const r3 = 0.285 + (h2 - 0.5) * 0.032;
    x3 = cCx + Math.cos(a3) * r3 * 0.92;
    y3 = cCy + Math.sin(a3) * r3 * 1.24;
  } else {
    // Golden-angle harmonic rosette petals inside the constellation ring.
    const a3 = i * 2.39996323 + (t - 7.0) * 0.03;
    const petal = 0.06 + 0.195 * Math.sqrt((i % 97) / 97);
    const wave = 1 + 0.14 * Math.cos(a3 * 5);
    x3 = cCx + Math.cos(a3) * petal * wave * 0.95;
    y3 = cCy + Math.sin(a3) * petal * wave * 1.22;
  }

  // Smooth per-particle staggered transitions computed strictly from static rest anchors (zero jitter!).
  const delay12 = h0 * 0.65;
  const w12 = easeInOutCubic(clamp((t - (2.75 + delay12)) / 1.35, 0, 1));
  const delay23 = h1 * 0.68;
  const w23 = easeInOutCubic(clamp((t - (6.45 + delay23)) / 1.45, 0, 1));

  // Add subtle curved swirl arc during flights so no particle travels in a rigid straight line.
  const arc12 = Math.sin(w12 * Math.PI) * 0.055 * (h2 - 0.5);
  const arc23 = Math.sin(w23 * Math.PI) * 0.060 * (h0 - 0.5);

  const xm = lerp(x1, x2, w12) + arc12;
  const ym = lerp(y1, y2, w12) - arc12 * 0.7;
  const x = lerp(xm, x3, w23) - arc23 * 0.8;
  const y = lerp(ym, y3, w23) + arc23;

  // Dynamic rack-focus: Act 1 softer foreground bokeh, Act 2-3 sharper focus on hero rings.
  const focusShift = lerp(1.18, 0.92, w12) * lerp(1.0, 0.96, w23);
  const radius = TIER_RADII[tier] * (0.82 + h2 * 0.36) * bokehSpread * focusShift;

  // Synchronized Act 1 radial firefly pulse + gentle individual breathing luminance.
  const pulseR = clamp((t - 1.05) * 0.42, -0.2, 1.4);
  const distFromLead = Math.hypot(x - 0.50, y - 0.48);
  const radialFlash = t > 1.05 && t < 3.4 ? Math.exp(-Math.pow((distFromLead - pulseR) / 0.09, 2)) * 0.65 : 0;
  const breath = 0.62 + 0.38 * Math.sin(t * (1.8 + h3 * 1.6) + h0 * TAU);
  const energy = TIER_ENERGY[tier] * clamp(breath + radialFlash, 0.22, 1.45);

  return { x, y, tier, group, radius, energy };
}

/** Pure analytic evaluation for conserved 5-tier bokeh particle swarm. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // Guide hero orb leading the eye through all 3 acts.
  const leadX = lerp(0.24, 0.56, smoothstep(0.4, 3.6, t)) + 0.08 * Math.sin(t * 1.35) + (0.635 - 0.56) * smoothstep(6.5, 8.4, t);
  const leadY = lerp(0.62, 0.49, smoothstep(0.4, 3.6, t)) + 0.06 * Math.cos(t * 1.15);

  const tierCounts = [0, 0, 0, 0, 0];
  let sumEnergy = 0;
  // Sample deterministic summary + conserved tier histogram (full particle pool is rendered in comp.mjs).
  for (let i = 0; i < p.particleCount; i++) {
    const h3 = hash1d(i, 409);
    const tier = h3 < 0.34 ? 0 : h3 < 0.64 ? 1 : h3 < 0.84 ? 2 : h3 < 0.945 ? 3 : 4;
    tierCounts[tier]++;
    sumEnergy += TIER_ENERGY[tier];
  }

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/conserved-bokeh-swarm', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      conservedCount: p.particleCount,
      tierCounts,
      meanTierEnergy: Number((sumEnergy / Math.max(1, p.particleCount)).toFixed(4)),
      leadOrb: { x: Number(leadX.toFixed(4)), y: Number(leadY.toFixed(4)) },
      galaxyMix: smoothstep(2.8, 4.4, t) * (1 - smoothstep(6.5, 8.1, t)),
      constellationMix: smoothstep(6.6, 8.3, t),
      titleAlpha: smoothstep(7.0, 8.0, t),
    },
  };
}
