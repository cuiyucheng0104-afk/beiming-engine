// bm/direct-film-etch comp implementation:
// 100% pure-code 10s film "暗室刻影 · 35mm 钢针直刻" + steel-needle scratch, cross-hatching & aniline dye filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const EMULSION_DARK = '#0b0a09';
const NEEDLE_WHITE = '#fff8e8';

function hexToRgba(hex, alpha) {
  const [r, g, b] = parseHexColor(hex, [255, 240, 210]);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

/** Scratch a multi-pass hand-jittered steel-needle line with constant screen-space wobble & overshoot tails. */
function scratchLine(ctx, x0, y0, x1, y1, tick, jitterPx, width, seed, passes = 2) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const segs = Math.max(3, Math.min(18, Math.round(len / 26)));
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let pass = 0; pass < passes; pass++) {
    const over = (hash1d(seed + pass * 19 + tick * 7, 401) - 0.3) * 6;
    ctx.strokeStyle = pass === 0 ? NEEDLE_WHITE : 'rgba(255, 244, 214, 0.72)';
    ctx.lineWidth = Math.max(0.8, width * (pass === 0 ? 1.0 : 0.62));
    ctx.beginPath();
    for (let s = 0; s <= segs; s++) {
      const f = s / segs;
      const ext = s === 0 ? -over * 0.4 : s === segs ? over : 0;
      const wob = (hash2d(s + pass * 31, tick, seed) - 0.5) * 2 * jitterPx;
      const px = x0 + dx * f + ux * ext + nx * wob;
      const py = y0 + dy * f + uy * ext + ny * wob;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();
}

/** Scratch a glowing translucent aniline dye wash stroke underneath needle scratches. */
function drawDyeWash(ctx, cx, cy, rx, ry, rot, hexColor, alpha, bloomIntensity) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.scale(1, ry / Math.max(1, rx));
  const grad = ctx.createRadialGradient(0, 0, rx * 0.08, 0, 0, rx);
  grad.addColorStop(0, hexToRgba(hexColor, alpha * clamp(0.75 + bloomIntensity * 0.25, 0, 1)));
  grad.addColorStop(0.55, hexToRgba(hexColor, alpha * 0.42));
  grad.addColorStop(1, hexToRgba(hexColor, 0));
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(0, 0, rx, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Draw diagonal bi-directional hand-scratched cross-hatching inside a clipped region. */
function scratchHatchRegion(ctx, bx, by, bw, bh, spacing, tick, jitterPx, seed) {
  ctx.save();
  for (let d = -bh; d < bw + bh; d += spacing) {
    scratchLine(ctx, bx + d, by, bx + d - bh * 0.75, by + bh, tick, jitterPx * 0.8, 1.3, seed + Math.round(d), 1);
  }
  for (let d = -bh; d < bw + bh; d += spacing * 1.45) {
    scratchLine(ctx, bx + d, by, bx + d + bh * 0.65, by + bh, tick, jitterPx * 0.7, 1.0, seed + 500 + Math.round(d), 1);
  }
  ctx.restore();
}

/** Draw blazing steel-needle etching hotspot (white core + warm halo + flying emulsion chips). */
function drawHotspot(ctx, x, y, tick, intensity, bloom) {
  if (intensity <= 0.02) return;
  ctx.save();
  const r = 38 * intensity * (0.7 + bloom * 0.5);
  const g = ctx.createRadialGradient(x, y, 2, x, y, r);
  g.addColorStop(0, 'rgba(255, 252, 240, 0.96)');
  g.addColorStop(0.28, 'rgba(255, 214, 130, 0.52)');
  g.addColorStop(1, 'rgba(255, 160, 60, 0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();

  ctx.strokeStyle = NEEDLE_WHITE;
  ctx.lineWidth = 1.6;
  for (let k = 0; k < 7; k++) {
    const a = hash2d(k, tick, 907) * TAU;
    const d0 = 6 + hash2d(k + 20, tick, 907) * 10;
    const d1 = d0 + 8 + hash2d(k + 40, tick, 907) * 18 * intensity;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * d0, y + Math.sin(a) * d0);
    ctx.lineTo(x + Math.cos(a) * d1, y + Math.sin(a) * d1);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw kinetic hand-scratched flying bird with diagonal cross-hatched wings & aniline dye glow. */
function drawEtchedBird(ctx, cx, cy, scale, wingFlap, drawP, tick, p) {
  if (drawP <= 0.02) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  const wLift = wingFlap * 46;
  // Translucent cyan & amber aniline dye wash glowing behind the bird
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  drawDyeWash(ctx, -18, -14 - wLift * 0.3, 148, 76, -0.22, p.dyeCyan, 0.56 * drawP, p.bloomIntensity);
  drawDyeWash(ctx, 42, -6, 94, 52, 0.14, p.dyeAmber, 0.44 * drawP, p.bloomIntensity);
  ctx.restore();

  // Wing polygon for cross-hatching
  const upperWing = [
    [-12, -8], [-86, -68 - wLift], [-152, -32 - wLift * 1.1], [-94, 10 - wLift * 0.3], [-16, 12],
  ];
  const lowerWing = [
    [12, -10], [64, -76 - wLift * 0.85], [122, -46 - wLift * 0.9], [78, 2 - wLift * 0.25], [24, 8],
  ];
  const bodyPts = [
    [-98, 28], [-28, -4], [48, -16], [96, -8], [126, -14], [92, 4], [46, 20], [-26, 22], [-116, 48],
  ];

  // Cross-hatch bright surfaces inside wings & torso (NEVER flat solid fills!)
  for (const [poly, seedBase] of [[upperWing, 201], [lowerWing, 301], [bodyPts, 401]]) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(poly[0][0], poly[0][1]);
    for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
    ctx.closePath();
    ctx.clip();
    scratchHatchRegion(ctx, -165, -135, 310, 210, 12, tick, p.etchJitterPx, seedBase);
    ctx.restore();

    // Multi-pass steel-needle outline
    const segCount = Math.max(1, Math.floor(poly.length * drawP));
    for (let i = 0; i < segCount; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      scratchLine(ctx, a[0], a[1], b[0], b[1], tick, p.etchJitterPx, 2.5, seedBase + i * 17, 2);
    }
  }

  // Energetic tail feather scratch streaks
  for (let k = 0; k < 5; k++) {
    const ty = 18 + k * 7;
    scratchLine(ctx, -84, ty, -142 - k * 8, ty + 14 + k * 3, tick, p.etchJitterPx, 1.5, 550 + k * 13, 1);
  }
  ctx.restore();
}

/** Draw kinetic geometric fireworks & cross-hatched starbursts over glowing aniline dye washes. */
function drawGeometricFireworks(ctx, cx, cy, expandP, tick, p) {
  if (expandP <= 0.02) return;
  const rMax = lerp(40, 255, expandP);
  const rot = tick * 0.045;

  // Translucent glowing aniline dye washes (amber, magenta, cyan)
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  drawDyeWash(ctx, cx, cy, rMax * 0.95, rMax * 0.85, rot, p.dyeAmber, 0.52 * expandP, p.bloomIntensity);
  drawDyeWash(ctx, cx - 120 * expandP, cy - 54 * expandP, rMax * 0.62, rMax * 0.55, -rot, p.dyeMagenta, 0.54 * expandP, p.bloomIntensity);
  drawDyeWash(ctx, cx + 135 * expandP, cy + 36 * expandP, rMax * 0.58, rMax * 0.52, rot * 0.7, p.dyeCyan, 0.48 * expandP, p.bloomIntensity);
  ctx.restore();

  // Concentric etched geometric polygon rings
  const rings = [
    { sides: 8, r: rMax * 0.42, phase: rot, w: 2.2, seed: 610 },
    { sides: 12, r: rMax * 0.76, phase: -rot * 0.7, w: 1.8, seed: 710 },
    { sides: 6, r: rMax * 1.02, phase: rot * 0.4, w: 1.5, seed: 810 },
  ];
  for (const ring of rings) {
    for (let i = 0; i < ring.sides; i++) {
      const a0 = ring.phase + (i / ring.sides) * TAU;
      const a1 = ring.phase + ((i + 1) / ring.sides) * TAU;
      scratchLine(
        ctx,
        cx + Math.cos(a0) * ring.r,
        cy + Math.sin(a0) * ring.r,
        cx + Math.cos(a1) * ring.r,
        cy + Math.sin(a1) * ring.r,
        tick,
        p.etchJitterPx,
        ring.w,
        ring.seed + i * 19,
        2,
      );
    }
  }

  // Radial steel-needle firework rays + cross-hatched diamond sparks
  const rays = 16;
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * TAU + rot * 0.35;
    const r0 = rMax * (0.22 + (i % 2) * 0.14);
    const r1 = rMax * (0.68 + hash1d(i, 821) * 0.42);
    scratchLine(
      ctx,
      cx + Math.cos(a) * r0,
      cy + Math.sin(a) * r0,
      cx + Math.cos(a) * r1,
      cy + Math.sin(a) * r1,
      tick,
      p.etchJitterPx,
      i % 2 === 0 ? 2.1 : 1.3,
      860 + i * 11,
      1,
    );
  }
}

/** Draw resonant scratched optical soundwave stripes across the lower third. */
function drawResonantSoundwaves(ctx, W, baseY, energy, tick, p) {
  if (energy <= 0.02) return;
  const xStart = 128;
  const xEnd = W - 128;
  const steps = 42;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  drawDyeWash(ctx, W * 0.36, baseY, 260, 44, 0, p.dyeMagenta, 0.32 * energy, p.bloomIntensity);
  drawDyeWash(ctx, W * 0.66, baseY, 250, 40, 0, p.dyeCyan, 0.30 * energy, p.bloomIntensity);
  ctx.restore();

  for (let band = 0; band < 3; band++) {
    const by = baseY + (band - 1) * 26;
    const freq = 0.018 + band * 0.009;
    const amp = (22 - band * 5) * energy;
    let prevX = xStart;
    let prevY = by;
    for (let s = 1; s <= steps; s++) {
      const u = s / steps;
      const px = lerp(xStart, xEnd, u);
      const env = Math.sin(u * Math.PI);
      const py = by + Math.sin(px * freq + tick * (0.45 + band * 0.12)) * amp * env;
      scratchLine(ctx, prevX, prevY, px, py, tick, p.etchJitterPx * 0.7, band === 1 ? 2.2 : 1.4, 930 + band * 80 + s, 1);
      prevX = px;
      prevY = py;
    }
  }
}

/** Draw authentic 35mm black filmstrip sprocket holes along left & right edges + optical track. */
function draw35mmFilmSprockets(ctx, W, H, tick, p) {
  const marginW = 74;
  ctx.save();
  // Dark film edge rails
  ctx.fillStyle = '#060505';
  ctx.fillRect(0, 0, marginW, H);
  ctx.fillRect(W - marginW, 0, marginW, H);

  // Subtle etched inner frame gate lines
  ctx.strokeStyle = 'rgba(255, 240, 210, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(marginW, 0); ctx.lineTo(marginW, H);
  ctx.moveTo(W - marginW, 0); ctx.lineTo(W - marginW, H);
  ctx.stroke();

  // Scrolling 35mm rounded sprocket holes on both left & right edges
  const pitch = 72;
  const scrollY = (tick * 9) % pitch;
  const holeW = 34;
  const holeH = 24;
  for (let y = -pitch + scrollY; y < H + pitch; y += pitch) {
    for (const hx of [20, W - marginW + 20]) {
      // Soft projector backlight leaking through sprocket hole
      ctx.fillStyle = 'rgba(255, 232, 186, 0.16)';
      ctx.beginPath();
      ctx.roundRect(hx - 3, y - 3, holeW + 6, holeH + 6, 7);
      ctx.fill();
      ctx.fillStyle = '#e8dcc0';
      ctx.beginPath();
      ctx.roundRect(hx, y, holeW, holeH, 5);
      ctx.fill();
      ctx.strokeStyle = '#3a3228';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
  }

  // Authentic narrow optical audio track along inner-left edge (x = 82..94)
  ctx.strokeStyle = hexToRgba(p.dyeAmber, 0.65);
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  for (let y = 16; y < H - 16; y += 6) {
    const w = 2 + Math.abs(Math.sin(y * 0.08 + tick * 0.7)) * 7;
    ctx.moveTo(86 - w, y);
    ctx.lineTo(86 + w, y);
  }
  ctx.stroke();
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const tick = st.etchTick;

    ctx2d.save();
    // Deep warm-black 35mm emulsion base
    ctx2d.fillStyle = EMULSION_DARK;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle film gate weave
    ctx2d.save();
    ctx2d.translate(st.gateWeaveX, st.gateWeaveY);

    // Subtle organic emulsion dust speckles & micro-hairs (never long vertical scratches)
    for (let i = 0; i < 65; i++) {
      const dx = 92 + hash2d(i, tick, 113) * (W - 184);
      const dy = 22 + hash2d(i + 130, tick, 113) * (H - 44);
      const r = 0.6 + hash1d(i, 113) * 1.4;
      ctx2d.fillStyle = i % 3 === 0 ? 'rgba(255, 240, 210, 0.22)' : 'rgba(180, 155, 125, 0.12)';
      ctx2d.beginPath();
      ctx2d.arc(dx, dy, r, 0, TAU);
      ctx2d.fill();
    }

    // Scratched horizon line across film frame
    if (st.horizonDraw > 0.02) {
      const hx1 = lerp(112, W - 112, st.horizonDraw);
      scratchLine(ctx2d, 112, H * 0.64, hx1, H * 0.64, tick, p.etchJitterPx * 0.8, 1.8, 151, 2);
      if (st.horizonDraw < 0.98) {
        drawHotspot(ctx2d, hx1, H * 0.64, tick, 1.0, p.bloomIntensity);
      }
    }

    // Act 2 & Act 3 Geometric Fireworks & Starburst Halo
    const burstCx = W * 0.54;
    const burstCy = H * 0.39;
    const burstAmt = st.morphToBurst * lerp(st.burstExpand, 0.88, st.heroSettle);
    drawGeometricFireworks(ctx2d, burstCx, burstCy, burstAmt, tick, p);

    // Act 1 Flying Bird -> Act 2 swoop -> Act 3 settled soaring hero bird inside burst halo
    const birdX = lerp(lerp(245, 760, st.birdFlightP), W * 0.53, st.heroSettle);
    const birdY = lerp(lerp(425, 248, st.birdFlightP) - Math.sin(st.birdFlightP * Math.PI) * 58, H * 0.39, st.heroSettle);
    const birdScale = lerp(lerp(0.95, 1.15, st.birdFlightP), 1.08, st.heroSettle);
    const birdAlpha = clamp(1 - st.morphToBurst * 0.55 + st.heroSettle * 0.55, 0.35, 1);
    ctx2d.save();
    ctx2d.globalAlpha = birdAlpha;
    drawEtchedBird(ctx2d, birdX, birdY, birdScale, st.wingFlap, st.birdDraw, tick, p);
    ctx2d.restore();

    // Hot needle spark tracing around the hero silhouette during Act 1 & Act 2
    if (st.t > 0.4 && st.t < 7.2) {
      const spA = st.t * 2.8;
      const hx = birdX + Math.cos(spA) * 98;
      const hy = birdY + Math.sin(spA) * 56;
      drawHotspot(ctx2d, hx, hy, tick, 0.85, p.bloomIntensity);
    }

    // Resonant scratched soundwave stripes across lower area
    drawResonantSoundwaves(ctx2d, W, H * 0.72, st.waveEnergy, tick, p);

    // Act 3 Carved Emulsion Title (sub-pixel stable boil, ZERO box/shadow, clean dark bottom-left region!)
    if (st.titleEtch > 0.02) {
      const tx = 122;
      const ty = H - 118;
      const subJx = (hash1d(tick, 991) - 0.5) * 0.8;
      const subJy = (hash1d(tick + 23, 991) - 0.5) * 0.8;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(tx - 10, ty - 16, (W - 240) * st.titleEtch, 110);
      ctx2d.clip();

      // Subtle warm emulsion glow behind carved title
      ctx2d.globalCompositeOperation = 'lighter';
      drawDyeWash(ctx2d, tx + 210, ty + 28, 240, 36, 0, p.dyeAmber, 0.24, p.bloomIntensity);
      ctx2d.globalCompositeOperation = 'source-over';

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = NEEDLE_WHITE;
      ctx2d.font = '700 38px "NotoSansSC", sans-serif';
      ctx2d.fillText('暗室刻影 · 35mm 钢针直刻', tx + subJx, ty + subJy);
      ctx2d.fillStyle = 'rgba(255, 242, 214, 0.82)';
      ctx2d.font = '600 15px "Barlow", sans-serif';
      ctx2d.fillText(`DIRECT FILM ETCH  ·  ${p.boilFps} FPS HAND-SCRATCHED EMULSION  ·  ANILINE DYE`, tx + subJx, ty + 50 + subJy);
      ctx2d.restore();

      if (st.titleEtch < 0.96) {
        drawHotspot(ctx2d, tx + (W - 240) * st.titleEtch, ty + 24, tick, 0.9, p.bloomIntensity);
      }
    }

    ctx2d.restore();

    // 35mm filmstrip sprocket holes along left & right edges
    draw35mmFilmSprockets(ctx2d, W, H, tick, p);

    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const tick = st.etchTick;

    const amber = parseHexColor(p.dyeAmber, [242, 165, 40]);
    const magenta = parseHexColor(p.dyeMagenta, [224, 59, 122]);
    const cyan = parseHexColor(p.dyeCyan, [44, 201, 196]);
    const needle = parseHexColor(NEEDLE_WHITE, [255, 248, 232]);
    const sprocketMargin = Math.max(3, Math.round(w * 0.065));

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // 35mm left/right sprocket strips
        if (x < sprocketMargin || x >= w - sprocketMargin) {
          const inHole = ((y + (tick * 2)) % 8) < 4 && x > 0 && x < w - 1;
          out[i] = inHole ? 226 : 9;
          out[i + 1] = inHole ? 214 : 8;
          out[i + 2] = inHole ? 186 : 7;
          out[i + 3] = rgba[i + 3];
          continue;
        }

        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const lum = rgbLuma(r, g, b);
        const iR = (y * w + Math.min(w - 1, x + 1)) * 4;
        const iD = (Math.min(h - 1, y + 1) * w + x) * 4;
        const grad = Math.abs(lum - rgbLuma(rgba[iR], rgba[iR + 1], rgba[iR + 2]))
          + Math.abs(lum - rgbLuma(rgba[iD], rgba[iD + 1], rgba[iD + 2]));

        // Boiled needle-scratch contour & diagonal cross-hatching on bright surfaces
        const jx = Math.round((hash2d(x, y, 503 + tick * 29) - 0.5) * p.etchJitterPx);
        const hatchA = ((x + y + jx) & 3) === 0;
        const hatchB = ((x - y + 256 + jx) & 5) === 0;
        const isScratch = grad > 0.16 || (lum > 0.62 && (hatchA || (lum > 0.78 && hatchB)));

        // Translucent aniline dye wash driven by source hue + bloomIntensity
        const dye = r >= g && r >= b ? (g > b ? amber : magenta) : cyan;
        const wash = clamp((lum * 0.68 + grad * 0.5) * (0.45 + p.bloomIntensity * 0.42), 0, 0.92);
        const grain = (hash2d(x, y, 719 + tick * 13) - 0.5) * 14;

        let rr = 11 + dye[0] * wash + grain;
        let gg = 10 + dye[1] * wash + grain;
        let bb = 9 + dye[2] * wash + grain;

        if (isScratch) {
          const boost = clamp(0.65 + p.bloomIntensity * 0.35, 0.5, 1);
          rr = lerp(rr, needle[0], boost);
          gg = lerp(gg, needle[1], boost);
          bb = lerp(bb, needle[2], boost);
        }

        out[i] = clamp(Math.round(rr * st.flicker), 0, 255);
        out[i + 1] = clamp(Math.round(gg * st.flicker), 0, 255);
        out[i + 2] = clamp(Math.round(bb * st.flicker), 0, 255);
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {},
  };
}
