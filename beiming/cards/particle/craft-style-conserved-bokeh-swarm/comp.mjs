import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate, sampleConservedParticle } from './evaluate.mjs';

const COOL_STAR_RGB = [164, 206, 242];

function rgbForGroup(group, warmRgb, accentRgb) {
  if (group === 0) return warmRgb;
  if (group === 1) return accentRgb;
  return COOL_STAR_RGB;
}

/** Draw one bokeh orb with soft-shoulder linear-light feel (warm white core + color-preserved halo). */
function drawBokehOrb(ctx, x, y, r, rgb, energy, tier) {
  const [R, G, B] = rgb;
  if (tier >= 3) {
    // Large soft foreground/midground optical bokeh circles with subtle lens rim.
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    const aMid = clamp(energy * 0.62, 0.02, 0.24);
    const aRim = clamp(energy * 0.85, 0.03, 0.30);
    grad.addColorStop(0, `rgba(${R},${G},${B},${(aMid * 0.78).toFixed(3)})`);
    grad.addColorStop(0.72, `rgba(${R},${G},${B},${aMid.toFixed(3)})`);
    grad.addColorStop(0.90, `rgba(${Math.min(255, R + 22)},${Math.min(255, G + 22)},${Math.min(255, B + 14)},${aRim.toFixed(3)})`);
    grad.addColorStop(1, `rgba(${R},${G},${B},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    return;
  }

  if (tier === 2) {
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    const aCore = clamp(energy * 0.72, 0.08, 0.45);
    grad.addColorStop(0, `rgba(255,250,234,${(aCore * 0.95).toFixed(3)})`);
    grad.addColorStop(0.35, `rgba(${R},${G},${B},${(aCore * 0.78).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${R},${G},${B},0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    return;
  }

  // Sharp core sparks & soft firefly orbs (tiers 0 and 1): layered additive circles for speed + crispness.
  const haloR = r * (tier === 0 ? 2.5 : 2.1);
  ctx.fillStyle = `rgba(${R},${G},${B},${clamp(energy * 0.22, 0.04, 0.32).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, haloR, 0, TAU);
  ctx.fill();

  ctx.fillStyle = `rgba(${R},${G},${B},${clamp(energy * 0.58, 0.14, 0.72).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, r * 1.15, 0, TAU);
  ctx.fill();

  const coreR = Math.max(0.9, r * 0.52);
  ctx.fillStyle = `rgba(255,250,236,${clamp(energy * 0.92, 0.35, 0.98).toFixed(3)})`;
  ctx.beginPath();
  ctx.arc(x, y, coreR, 0, TAU);
  ctx.fill();
}

/** Draw subtle geometric constellation filaments once Act 3 astrolabe settles. */
function drawConstellationFilaments(ctx, w, h, state, warmRgb, accentRgb) {
  const mix = state.constellationMix;
  if (mix <= 0.03) return;
  const cx = w * 0.635;
  const cy = h * 0.485;
  const rx = w * 0.262;
  const ry = h * 0.354;
  const rot = (state.t - 7.0) * 0.045;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // Delicate outer zodiacal ring.
  ctx.strokeStyle = `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},${(mix * 0.22).toFixed(3)})`;
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
  ctx.stroke();

  // Inner harmonic ring.
  ctx.strokeStyle = `rgba(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]},${(mix * 0.20).toFixed(3)})`;
  ctx.lineWidth = 0.95;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx * 0.44, ry * 0.44, 0, 0, TAU);
  ctx.stroke();

  // 12-star constellation polygon chords linking outer and inner nodes.
  ctx.strokeStyle = `rgba(255,244,214,${(mix * 0.14).toFixed(3)})`;
  ctx.lineWidth = 0.8;
  for (let k = 0; k < 12; k++) {
    const a0 = rot + (k / 12) * TAU;
    const a1 = rot + ((k + 5) / 12) * TAU;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a0) * rx, cy + Math.sin(a0) * ry);
    ctx.lineTo(cx + Math.cos(a1) * rx * 0.44, cy + Math.sin(a1) * ry * 0.44);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw minimal poetic CJK title in the dark left negative space (zero overlap with constellation). */
function drawPoeticTitle(ctx, w, h, state, warmRgb, accentRgb) {
  const alpha = state.titleAlpha;
  const headerAlpha = smoothstep(0.15, 0.9, state.t);

  ctx.save();
  // Subtle top-left craft telemetry tag (always visible in spacious dark void).
  if (headerAlpha > 0.01) {
    ctx.globalAlpha = headerAlpha;
    ctx.fillStyle = `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},0.78)`;
    ctx.font = '500 12px "Barlow", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`CONSERVED BOKEH POOL  ·  N=${state.conservedCount}  ·  5-TIER OPTICS`, 56, 44);

    // 5-tier optical bokeh legend dots.
    const tierR = [2.2, 3.6, 5.2, 7.0, 9.2];
    let lx = 56;
    for (let k = 0; k < 5; k++) {
      lx += tierR[k];
      ctx.fillStyle = k % 2 === 0
        ? `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},${(0.92 - k * 0.14).toFixed(2)})`
        : `rgba(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]},${(0.90 - k * 0.14).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(lx, 74, tierR[k], 0, TAU);
      ctx.fill();
      lx += tierR[k] + 10;
    }
    ctx.fillStyle = 'rgba(232, 228, 212, 0.56)';
    ctx.font = '400 11px "Barlow", sans-serif';
    ctx.fillText(`ACT 0${state.act} / ${state.actName.toUpperCase()}  ·  60 FPS`, lx + 6, 68);
  }

  // Hero lower-left CJK title in Act 3 (settled cleanly in open midnight void).
  if (alpha > 0.01) {
    ctx.globalAlpha = alpha;
    const x = 56;
    const y = h - 224;

    ctx.fillStyle = `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},0.88)`;
    ctx.fillRect(x, y + 6, 3, 134);

    ctx.fillStyle = '#FFF7E4';
    ctx.font = '500 52px "NotoSansSC", sans-serif';
    ctx.fillText('光粒守恒', x + 20, y);

    ctx.fillStyle = `rgb(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]})`;
    ctx.font = '400 24px "NotoSansSC", sans-serif';
    ctx.fillText('五级散景星云', x + 20, y + 70);

    ctx.fillStyle = 'rgba(235, 228, 208, 0.68)';
    ctx.font = '400 12px "Barlow", sans-serif';
    ctx.fillText('ZERO HARD CUTS  ·  180 DEG SHUTTER TRAILS  ·  PURE CODE', x + 20, y + 114);
  }
  ctx.restore();
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        const warmRgb = parseHexColor(resolved.warmCoreColor, [245, 194, 87]);
        const accentRgb = parseHexColor(resolved.accentOrbColor, [174, 229, 104]);

        // Linear-light accumulator seeded from dimmed midnight input buffer.
        const acc = new Float32Array(w * h * 3);
        for (let p = 0, i = 0; p < w * h; p++, i += 4) {
          acc[p * 3] = (rgba[i] / 255) * 0.24;
          acc[p * 3 + 1] = (rgba[i + 1] / 255) * 0.24;
          acc[p * 3 + 2] = (rgba[i + 2] / 255) * 0.28;
        }

        // Splat conserved bokeh orbs into linear-light buffer (scaled to buffer resolution).
        const count = Math.min(styleState.conservedCount, 96);
        const scale = Math.min(w, h) / 720;
        for (let k = 0; k < count; k++) {
          const idx = Math.floor((k / count) * styleState.conservedCount);
          const pt = sampleConservedParticle(idx, styleState.conservedCount, styleState.t, resolved.bokehSpread);
          const rgb = rgbForGroup(pt.group, warmRgb, accentRgb);
          const cx = pt.x * w;
          const cy = pt.y * h;
          const rad = Math.max(1.2, pt.radius * scale * 1.45);
          const x0 = Math.max(0, Math.floor(cx - rad));
          const x1 = Math.min(w - 1, Math.ceil(cx + rad));
          const y0 = Math.max(0, Math.floor(cy - rad));
          const y1 = Math.min(h - 1, Math.ceil(cy + rad));
          const invR2 = 1 / Math.max(0.25, rad * rad);
          const gain = pt.energy * (0.65 + resolved.shutterTrail * 0.55);
          for (let y = y0; y <= y1; y++) {
            const dy = y - cy;
            for (let x = x0; x <= x1; x++) {
              const dx = x - cx;
              const d2 = (dx * dx + dy * dy) * invR2;
              if (d2 >= 1) continue;
              const wgt = Math.exp(-d2 * 2.8) * gain;
              const o = (y * w + x) * 3;
              acc[o] += (rgb[0] / 255) * wgt;
              acc[o + 1] += (rgb[1] / 255) * wgt;
              acc[o + 2] += (rgb[2] / 255) * wgt;
            }
          }
        }

        // Soft-shoulder tone mapping: 1 - exp(-x) preserves warm hue while letting bright cores turn creamy-white.
        const out = new Uint8ClampedArray(rgba.length);
        for (let p = 0, i = 0; p < w * h; p++, i += 4) {
          const r = 1 - Math.exp(-acc[p * 3] * 1.6);
          const g = 1 - Math.exp(-acc[p * 3 + 1] * 1.6);
          const b = 1 - Math.exp(-acc[p * 3 + 2] * 1.6);
          out[i] = Math.round(clamp(Math.pow(r, 0.88) * 255, 0, 255));
          out[i + 1] = Math.round(clamp(Math.pow(g, 0.88) * 255, 0, 255));
          out[i + 2] = Math.round(clamp(Math.pow(b, 0.88) * 255, 0, 255));
          out[i + 3] = rgba[i + 3];
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const warmRgb = parseHexColor(resolved.warmCoreColor, [245, 194, 87]);
        const accentRgb = parseHexColor(resolved.accentOrbColor, [174, 229, 104]);

        // Deep midnight velvet void (strictly dark negative space, zero sky gradients).
        ctx2d.fillStyle = '#04050B';
        ctx2d.fillRect(0, 0, w, h);

        // Very subtle central nocturnal depth glow behind the spiral/constellation.
        const nebulaX = lerp(w * 0.54, w * 0.635, state.constellationMix);
        const nebulaY = h * 0.49;
        const bgGlow = ctx2d.createRadialGradient(nebulaX, nebulaY, 12, nebulaX, nebulaY, w * 0.36);
        bgGlow.addColorStop(0, `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},0.065)`);
        bgGlow.addColorStop(0.55, `rgba(${accentRgb[0]},${accentRgb[1]},${accentRgb[2]},0.025)`);
        bgGlow.addColorStop(1, 'rgba(4, 5, 11, 0)');
        ctx2d.fillStyle = bgGlow;
        ctx2d.fillRect(0, 0, w, h);

        drawConstellationFilaments(ctx2d, w, h, state, warmRgb, accentRgb);

        // Conserved particle pool: draw back-to-front by bokeh tier (4 -> 0) with 180-deg additive shutter trails!
        const N = state.conservedCount;
        const shutterDt = (resolved.shutterTrail / 60) * 3.4;
        const particles = new Array(N);
        for (let i = 0; i < N; i++) {
          const curr = sampleConservedParticle(i, N, state.t, resolved.bokehSpread);
          const prev = sampleConservedParticle(i, N, Math.max(0, state.t - shutterDt), resolved.bokehSpread);
          particles[i] = { curr, prev };
        }

        ctx2d.save();
        ctx2d.globalCompositeOperation = 'lighter';
        ctx2d.lineCap = 'round';

        for (let tier = 4; tier >= 0; tier--) {
          for (let i = 0; i < N; i++) {
            const { curr, prev } = particles[i];
            if (curr.tier !== tier) continue;
            const x = curr.x * w;
            const y = curr.y * h;
            const px = prev.x * w;
            const py = prev.y * h;
            const rgb = rgbForGroup(curr.group, warmRgb, accentRgb);

            // 180-deg silky additive motion trail for moving orbs (skip wrap/huge jumps).
            const dist = Math.hypot(x - px, y - py);
            if (tier <= 2 && dist > 1.2 && dist < w * 0.16) {
              ctx2d.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(curr.energy * 0.34, 0.05, 0.42).toFixed(3)})`;
              ctx2d.lineWidth = Math.max(1.0, curr.radius * 0.55);
              ctx2d.beginPath();
              ctx2d.moveTo(px, py);
              ctx2d.lineTo(x, y);
              ctx2d.stroke();
            }

            drawBokehOrb(ctx2d, x, y, curr.radius, rgb, curr.energy, tier);
          }
        }

        // Brightest guide-orb leading the eye across the nocturnal canvas.
        const lx = state.leadOrb.x * w;
        const ly = state.leadOrb.y * h;
        const leadGrad = ctx2d.createRadialGradient(lx, ly, 0, lx, ly, 36);
        leadGrad.addColorStop(0, 'rgba(255, 253, 244, 0.96)');
        leadGrad.addColorStop(0.24, `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},0.65)`);
        leadGrad.addColorStop(1, `rgba(${warmRgb[0]},${warmRgb[1]},${warmRgb[2]},0)`);
        ctx2d.fillStyle = leadGrad;
        ctx2d.beginPath();
        ctx2d.arc(lx, ly, 36, 0, TAU);
        ctx2d.fill();
        ctx2d.restore();

        drawPoeticTitle(ctx2d, w, h, state, warmRgb, accentRgb);
      },
    },
    dispose() {},
  };
}
