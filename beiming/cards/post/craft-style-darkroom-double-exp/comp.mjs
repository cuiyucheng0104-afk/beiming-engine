// bm/darkroom-double-exp comp implementation:
// 100% pure-code 10s film "银盐重影 · 城市与山脊双曝" + silver-halide screen double-exposure pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

function hexToRgba(hex, alpha) {
  const [r, g, b] = parseHexColor(hex, [245, 184, 85]);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

/** Build the living organically undulating hooded traveler + mountain-ridge silhouette path. */
function traceTravelerRidgePath(ctx, W, H, breathPhase, alignP) {
  const b1 = Math.sin(breathPhase) * 9 * (1 - alignP * 0.45);
  const b2 = Math.cos(breathPhase * 0.72 + 1.1) * 7 * (1 - alignP * 0.45);
  const hx = W * 0.60;
  const hy = H * 0.25 + b1 * 0.35;

  ctx.beginPath();
  // Start bottom-left, sweep up into undulating left mountain shoulder
  ctx.moveTo(W * 0.08, H + 10);
  ctx.lineTo(W * 0.08, H * 0.67 + b2 * 0.4);
  ctx.bezierCurveTo(
    W * 0.20, H * 0.54 + b1 * 0.5,
    W * 0.31, H * 0.56 - b2 * 0.4,
    W * 0.41, H * 0.46 + b1 * 0.4,
  );
  // Flowing hooded cloak rising into the traveler's silhouette profile
  ctx.bezierCurveTo(
    W * 0.48, H * 0.39 + b2 * 0.5,
    hx - 96, hy + 56,
    hx - 62, hy - 8,
  );
  // Hood crown & contemplative profile looking left toward the horizon
  ctx.bezierCurveTo(
    hx - 40, hy - 64,
    hx + 28, hy - 68,
    hx + 56, hy - 14,
  );
  // Back of hood flowing into steep windswept ridge cloak
  ctx.bezierCurveTo(
    hx + 84, hy + 46,
    W * 0.78, H * 0.38 - b1 * 0.5,
    W * 0.88, H * 0.47 + b2 * 0.6,
  );
  ctx.bezierCurveTo(
    W * 0.94, H * 0.53,
    W * 0.98, H * 0.57 + b1 * 0.3,
    W + 10, H * 0.60,
  );
  ctx.lineTo(W + 10, H + 10);
  ctx.closePath();
}

/** Draw procedural monochrome misty pine forest ridge inside the silhouette matte. */
function drawPineRidgeLayer(ctx, W, H, baseY, offsetX, scale, toneHex, seed) {
  ctx.save();
  ctx.fillStyle = toneHex;
  ctx.beginPath();
  ctx.moveTo(-20, H + 20);
  const step = 18;
  for (let x = -20; x <= W + 20; x += step) {
    const wx = (x + offsetX) * 0.0042;
    const ridge = (fbm2d(wx, seed * 0.13, { octaves: 3, seed }) - 0.5) * 110 * scale;
    ctx.lineTo(x, baseY + ridge);
  }
  ctx.lineTo(W + 20, H + 20);
  ctx.closePath();
  ctx.fill();

  // Sharp procedural pine silhouettes crowning the ridge
  const treeStep = Math.max(11, Math.round(16 * scale));
  for (let x = -20; x <= W + 20; x += treeStep) {
    const idx = Math.floor((x + offsetX) / treeStep);
    const tx = idx * treeStep - offsetX;
    const wx = (tx + offsetX) * 0.0042;
    const ry = baseY + (fbm2d(wx, seed * 0.13, { octaves: 3, seed }) - 0.5) * 110 * scale;
    const th = (18 + hash1d(idx, seed + 71) * 30) * scale;
    const tw = th * 0.34;
    ctx.beginPath();
    ctx.moveTo(tx, ry - th);
    ctx.lineTo(tx - tw, ry + 4);
    ctx.lineTo(tx + tw, ry + 4);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Draw towering monochrome arched night viaduct bridge with warm tungsten streetlights! */
function drawNightViaduct(ctx, W, H, offsetX, viaductIn, lampRevealP, lampColor) {
  if (viaductIn <= 0.02) return;
  const deckY = H * 0.58;
  const span = 126;
  const shift = ((offsetX % span) + span) % span;

  ctx.save();
  ctx.globalAlpha = clamp(viaductIn, 0, 1);

  // Bridge deck beam
  ctx.fillStyle = '#17191d';
  ctx.fillRect(0, deckY, W, 16);
  ctx.fillStyle = '#333840';
  ctx.fillRect(0, deckY, W, 3);

  // Towering concrete arches & piers descending into mist
  let lampIdx = 0;
  for (let x = -span - shift; x < W + span; x += span) {
    // Pier pillar
    ctx.fillStyle = '#15181c';
    ctx.fillRect(x - 12, deckY + 14, 24, H - deckY);
    // Arch curve
    ctx.strokeStyle = '#20242a';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(x + span * 0.5, deckY + 74, span * 0.44, Math.PI * 1.06, Math.PI * 1.94);
    ctx.stroke();

    // Streetlamp pole + sequential warm tungsten glow (ONLY saturated color in film!)
    const lx = x + span * 0.5;
    const ly = deckY - 34;
    ctx.strokeStyle = '#2d323a';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(lx, deckY);
    ctx.lineTo(lx, ly);
    ctx.stroke();

    const lampThreshold = (lampIdx % 9) / 9;
    const lit = smoothstep(lampThreshold * 0.85, lampThreshold * 0.85 + 0.16, lampRevealP);
    if (lit > 0.02) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(lx, ly, 1, lx, ly, 36 * lit);
      g.addColorStop(0, hexToRgba('#fff5db', 0.95 * lit));
      g.addColorStop(0.28, hexToRgba(lampColor, 0.72 * lit));
      g.addColorStop(1, hexToRgba(lampColor, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, 36 * lit, 0, TAU);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#fff9e6';
      ctx.beginPath();
      ctx.arc(lx, ly, 3.2 * lit, 0, TAU);
      ctx.fill();
    }
    lampIdx++;
  }

  // Distant lit city apartment windows nestled beneath the viaduct arches
  for (let k = 0; k < 28; k++) {
    const wx = ((k * 63 - offsetX * 0.65) % (W + 80) + (W + 80)) % (W + 80) - 40;
    const wy = deckY + 46 + (k % 4) * 26;
    const lit = smoothstep(((k * 7) % 13) / 15, ((k * 7) % 13) / 15 + 0.2, lampRevealP);
    if (lit > 0.05) {
      ctx.fillStyle = hexToRgba(lampColor, 0.62 * lit);
      ctx.fillRect(wx, wy, 7, 10);
    }
  }
  ctx.restore();
}

/** Draw subtle darkroom negative registration crosshairs & emulsion frame marks. */
function drawDarkroomMarks(ctx, W, H, alignP) {
  ctx.save();
  const alpha = lerp(0.32, 0.52, alignP);
  ctx.strokeStyle = `rgba(54, 50, 44, ${alpha.toFixed(3)})`;
  ctx.lineWidth = 1.2;
  const pad = 28;
  const corners = [
    [pad, pad], [W - pad, pad], [pad, H - pad], [W - pad, H - pad],
  ];
  for (const [cx, cy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx - 12, cy); ctx.lineTo(cx + 12, cy);
    ctx.moveTo(cx, cy - 12); ctx.lineTo(cx, cy + 12);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 6, 0, TAU);
    ctx.stroke();
  }
  // Top negative frame edge code
  ctx.fillStyle = `rgba(62, 56, 48, ${alpha.toFixed(3)})`;
  ctx.font = '500 12px "Barlow", monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  ctx.fillText('SILVER-HALIDE 120  ·  EXP 02A  ·  DOUBLE EXPOSURE', W - 52, 22);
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

    ctx2d.save();

    // 1. High-key silver-gelatin foggy paper exterior
    const bgGrad = ctx2d.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, p.paperTone);
    bgGrad.addColorStop(0.65, '#dcd7cd');
    bgGrad.addColorStop(1, '#c5c0b6');
    ctx2d.fillStyle = bgGrad;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle distant exterior misty mountain horizon (glides into registration alignment in Act 3!)
    const extShift = lerp(42, 0, st.alignP);
    ctx2d.save();
    ctx2d.globalAlpha = 0.24;
    drawPineRidgeLayer(ctx2d, W, H, H * 0.62 + extShift * 0.3, st.slowParallax * 0.45 + extShift, 0.85, '#8c8880', 17);
    ctx2d.restore();

    // 2. Soft outer emulsion halo around the silhouette (eliminates hard sticker edge!)
    ctx2d.save();
    traceTravelerRidgePath(ctx2d, W, H, st.breathPhase, st.alignP);
    ctx2d.strokeStyle = hexToRgba(p.lampColor, 0.14 * p.safelightGlow + 0.12 * st.alignP);
    ctx2d.lineWidth = 22;
    ctx2d.stroke();
    ctx2d.strokeStyle = 'rgba(32, 30, 28, 0.18)';
    ctx2d.lineWidth = 8;
    ctx2d.stroke();
    ctx2d.restore();

    // 3. Clipped Living Silhouette Window with Dual-Speed Monochrome Photography Inside!
    ctx2d.save();
    traceTravelerRidgePath(ctx2d, W, H, st.breathPhase, st.alignP);
    ctx2d.clip();

    // Deep silver-halide darkroom base tone inside matte (rich silver-gelatin midtones for clear pine/viaduct contrast)
    const inGrad = ctx2d.createLinearGradient(0, H * 0.12, 0, H);
    inGrad.addColorStop(0, '#5a5f66');
    inGrad.addColorStop(0.45, '#2b3038');
    inGrad.addColorStop(1, '#101318');
    ctx2d.fillStyle = inGrad;
    ctx2d.fillRect(0, 0, W, H);

    // Rising developer reveal mask during Act 1
    const devTop = lerp(H, 0, st.developP);
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(0, devTop, W, H - devTop + 10);
    ctx2d.clip();

    // Sweeping silver-gelatin clouds in upper portion of silhouette (faster parallax)
    ctx2d.save();
    ctx2d.globalCompositeOperation = 'screen';
    for (let c = 0; c < 6; c++) {
      const cx = ((c * 240 - st.fastParallax * 0.55) % (W + 320) + (W + 320)) % (W + 320) - 160;
      const cy = H * 0.24 + (c % 3) * 44;
      const g = ctx2d.createRadialGradient(cx, cy, 12, cx, cy, 155);
      g.addColorStop(0, 'rgba(225, 222, 212, 0.32)');
      g.addColorStop(1, 'rgba(225, 222, 212, 0)');
      ctx2d.fillStyle = g;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 155, 0, TAU);
      ctx2d.fill();
    }
    ctx2d.restore();

    // Layer 1 (Slow parallax): Distant misty pine mountain ridges
    drawPineRidgeLayer(ctx2d, W, H, H * 0.44, st.slowParallax * 0.75, 0.9, '#32363d', 31);
    drawPineRidgeLayer(ctx2d, W, H, H * 0.54, st.slowParallax * 1.15, 1.05, '#22262b', 53);

    // Layer 2 (Faster parallax): Towering night viaduct + sequential warm tungsten streetlamps!
    drawNightViaduct(ctx2d, W, H, st.fastParallax, st.viaductIn, st.lampRevealP, p.lampColor);

    // Foreground mist band at bottom of cloak
    const mistG = ctx2d.createLinearGradient(0, H * 0.76, 0, H);
    mistG.addColorStop(0, 'rgba(22, 24, 28, 0)');
    mistG.addColorStop(1, 'rgba(180, 178, 172, 0.28)');
    ctx2d.fillStyle = mistG;
    ctx2d.fillRect(0, H * 0.76, W, H * 0.24);

    ctx2d.restore();

    // Subtle dark inner vignette rim along silhouette contour (no sticker look!)
    traceTravelerRidgePath(ctx2d, W, H, st.breathPhase, st.alignP);
    ctx2d.strokeStyle = 'rgba(10, 12, 15, 0.62)';
    ctx2d.lineWidth = 14;
    ctx2d.stroke();
    ctx2d.restore();

    // 4. Subtle warm tungsten darkroom safelight corner bleed
    if (p.safelightGlow > 0.02) {
      ctx2d.save();
      const sg = ctx2d.createRadialGradient(W * 0.92, H * 0.1, 20, W * 0.92, H * 0.1, W * 0.55);
      sg.addColorStop(0, hexToRgba(p.lampColor, 0.22 * p.safelightGlow));
      sg.addColorStop(1, hexToRgba(p.lampColor, 0));
      ctx2d.fillStyle = sg;
      ctx2d.fillRect(0, 0, W, H);
      ctx2d.restore();
    }

    // 5. Procedural silver-halide grain flecks
    const grainCount = Math.round(280 + p.silverGrain * 900);
    for (let i = 0; i < grainCount; i++) {
      const gx = hash2d(i, st.frame, 613) * W;
      const gy = hash2d(i + 500, st.frame, 613) * H;
      ctx2d.fillStyle = i % 2 === 0
        ? `rgba(255, 250, 240, ${(p.silverGrain * 0.55).toFixed(3)})`
        : `rgba(20, 22, 26, ${(p.silverGrain * 0.65).toFixed(3)})`;
      ctx2d.fillRect(gx, gy, 1.5, 1.5);
    }

    // 6. Darkroom negative registration crosshairs
    drawDarkroomMarks(ctx2d, W, H, st.alignP);

    // 7. Poetic serif/CJK typography in bright open upper-left exterior (NEVER overlaps silhouette!)
    if (st.titleDevelop > 0.02) {
      ctx2d.save();
      ctx2d.globalAlpha = clamp(st.titleDevelop, 0, 1);
      const tx = 64;
      const ty = 78;
      ctx2d.fillStyle = '#1f1e1c';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 44px "NotoSansSC", serif';
      ctx2d.fillText('银盐重影', tx, ty);
      ctx2d.fillStyle = '#3c3934';
      ctx2d.font = '600 24px "NotoSansSC", serif';
      ctx2d.fillText('城市与山脊双曝', tx + 2, ty + 58);

      ctx2d.strokeStyle = 'rgba(42, 38, 34, 0.42)';
      ctx2d.lineWidth = 1.5;
      ctx2d.beginPath();
      ctx2d.moveTo(tx, ty + 98);
      ctx2d.lineTo(tx + 245 * st.titleDevelop, ty + 98);
      ctx2d.stroke();

      ctx2d.fillStyle = '#524e47';
      ctx2d.font = '500 14px "Barlow", sans-serif';
      ctx2d.fillText('DARKROOM DOUBLE EXPOSURE  ·  SILVER-HALIDE PARALLAX', tx + 2, ty + 108);
      ctx2d.restore();
    }

    // Brief darkroom shutter flash on opening frames
    if (st.shutterFlash > 0.01) {
      ctx2d.fillStyle = `rgba(255, 252, 242, ${(st.shutterFlash * 0.72).toFixed(3)})`;
      ctx2d.fillRect(0, 0, W, H);
    }

    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const lamp = parseHexColor(p.lampColor, [245, 184, 85]);
    const shiftX = Math.round(st.fastParallax * 0.35) % Math.max(1, w);

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / Math.max(1, w - 1);
        const i = (y * w + x) * 4;
        const sx = (x + shiftX) % w;
        const si = (y * w + sx) * 4;

        // Silver-halide monochrome conversion + screen double exposure of parallax-shifted layer
        const lA = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        const lB = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);

        // Organic undulating mountain-ridge silhouette matte mask
        const ridgeY = 0.42 + 0.14 * Math.sin(nx * Math.PI * 2.2 + st.breathPhase * 0.35);
        const inMatte = smoothstep(ridgeY - 0.08, ridgeY + 0.08, ny);

        // Screen blend inside matte, high-key silver paper exterior outside
        const screened = 1 - (1 - lA * 0.72) * (1 - lB * 0.68);
        const exterior = clamp(0.76 + lA * 0.22, 0, 1);
        const mono = lerp(exterior, screened * 0.85, inMatte);

        // Cool shadows / warm highlights silver-halide split tone
        let r = mono * 250 + mono * 6;
        let g = mono * 248 + mono * 2;
        let b = mono * 244 + (1 - mono) * 10;

        // Warm tungsten lamp highlight accent on peak bright pixels inside matte
        if (inMatte > 0.45 && lB > 0.72) {
          const wMix = smoothstep(0.72, 0.94, lB) * inMatte * 0.75;
          r = lerp(r, lamp[0], wMix);
          g = lerp(g, lamp[1], wMix);
          b = lerp(b, lamp[2], wMix);
        }

        // Subtle warm safelight bleed in upper-right corner
        const dCorner = Math.hypot(1 - nx, ny);
        const safe = clamp(1 - dCorner * 1.4, 0, 1) * p.safelightGlow * 0.28;
        r = lerp(r, lamp[0], safe);
        g = lerp(g, lamp[1], safe * 0.85);
        b = lerp(b, lamp[2], safe * 0.55);

        // Procedural silver-halide film grain
        const gn = (hash2d(x, y, 829 + st.frame * 41) - 0.5) * p.silverGrain * 110;
        out[i] = clamp(Math.round(r + gn), 0, 255);
        out[i + 1] = clamp(Math.round(g + gn), 0, 255);
        out[i + 2] = clamp(Math.round(b + gn), 0, 255);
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
