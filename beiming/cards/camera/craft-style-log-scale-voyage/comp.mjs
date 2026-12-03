// bm/log-scale-voyage comp implementation:
// 10s pure-code film "十的次方 · 从细胞到星系" + pure-JS flat two-tone posterize & log-scale ring filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { applyPosterizePalette, parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const HALO_1 = '#162a54';
const HALO_2 = '#203c73';
const OCEAN_BLUE = '#3a84d6';
const OCEAN_DARK = '#245b9e';
const MINT_GREEN = '#3ec496';
const MINT_DARK = '#238767';
const CORAL_RED = '#e65d52';
const CORAL_DARK = '#a83b34';
const CREAM_WHITE = '#f3efe2';
const LAVENDER_GRAY = '#a5b0cc';

const WORLD_META = [
  { exp: -6, label: '叶绿体细胞', en: 'CHLOROPLAST CELL' },
  { exp: 0, label: '植物叶片', en: 'BOTANICAL LEAF' },
  { exp: 4, label: '生态穹顶城', en: 'CITY BIOSPHERE DOME' },
  { exp: 7, label: '蔚蓝行星', en: 'BLUE PLANET EARTH' },
  { exp: 21, label: '旋涡星系', en: 'SPIRAL GALAXY' },
];

function drawTwoToneDisc(ctx, x, y, r, lightCol, darkCol, lightOffset = 0.16) {
  ctx.save();
  ctx.fillStyle = darkCol;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.clip();
  ctx.fillStyle = lightCol;
  ctx.beginPath();
  ctx.arc(x - r * lightOffset, y - r * lightOffset, r * 0.96, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawWorldCell(ctx, r) {
  // Mint chloroplast capsule with crisp two-tone crescent shading & stacked thylakoids
  ctx.save();
  drawTwoToneDisc(ctx, 0, 0, r, MINT_GREEN, MINT_DARK, 0.14);
  // Inner fluid lumen
  drawTwoToneDisc(ctx, 0, 0, r * 0.78, '#2b9d78', '#1c6d54', 0.12);
  // Coral nucleus
  drawTwoToneDisc(ctx, -r * 0.24, -r * 0.12, r * 0.26, CORAL_RED, CORAL_DARK, 0.18);
  // Stacked thylakoid pill discs
  ctx.fillStyle = '#79e0ba';
  for (let stack = 0; stack < 3; stack++) {
    const sx = r * (0.18 + stack * 0.12);
    const sy = r * (-0.28 + stack * 0.22);
    for (let k = 0; k < 3; k++) {
      ctx.beginPath();
      ctx.roundRect(sx - r * 0.14, sy + k * r * 0.08, r * 0.28, r * 0.055, r * 0.03);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawWorldLeaf(ctx, r) {
  // Mid-century flat-vector botanical leaf with hard-edge two-tone half shading
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.92);
  ctx.quadraticCurveTo(r * 0.86, -r * 0.2, 0, r * 0.92);
  ctx.quadraticCurveTo(-r * 0.86, -r * 0.2, 0, -r * 0.92);
  ctx.closePath();
  ctx.fillStyle = MINT_DARK;
  ctx.fill();

  ctx.save();
  ctx.clip();
  ctx.fillStyle = MINT_GREEN;
  ctx.fillRect(-r, -r, r, r * 2);
  // Flat crisp midrib & side veins
  ctx.fillStyle = CREAM_WHITE;
  ctx.fillRect(-r * 0.028, -r * 0.76, r * 0.056, r * 1.62);
  for (let v = -2; v <= 2; v++) {
    const vy = v * r * 0.24;
    ctx.beginPath();
    ctx.moveTo(0, vy);
    ctx.lineTo(r * 0.42, vy - r * 0.18);
    ctx.lineTo(r * 0.42, vy - r * 0.12);
    ctx.lineTo(0, vy + r * 0.05);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, vy);
    ctx.lineTo(-r * 0.42, vy - r * 0.18);
    ctx.lineTo(-r * 0.42, vy - r * 0.12);
    ctx.lineTo(0, vy + r * 0.05);
    ctx.fill();
  }
  ctx.restore();
  ctx.restore();
}

function drawWorldCityDome(ctx, r) {
  // Crisp flat biosphere dome housing mid-century vector towers
  ctx.save();
  drawTwoToneDisc(ctx, 0, 0, r, '#244785', '#17305c', 0.16);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.92, 0, TAU);
  ctx.clip();

  // Ground terrace
  ctx.fillStyle = MINT_DARK;
  ctx.fillRect(-r, r * 0.28, r * 2, r * 0.8);
  ctx.fillStyle = MINT_GREEN;
  ctx.fillRect(-r, r * 0.28, r * 1.15, r * 0.8);

  // Mid-century flat towers (two-tone hard edge)
  const towers = [
    { x: -0.58, w: 0.22, h: 0.56, l: OCEAN_BLUE, d: OCEAN_DARK },
    { x: -0.30, w: 0.24, h: 0.82, l: CORAL_RED, d: CORAL_DARK },
    { x: 0.02, w: 0.26, h: 0.68, l: CREAM_WHITE, d: '#cfc9b8' },
    { x: 0.34, w: 0.22, h: 0.48, l: OCEAN_BLUE, d: OCEAN_DARK },
  ];
  for (const tw of towers) {
    const bx = tw.x * r;
    const bw = tw.w * r;
    const bh = tw.h * r;
    const by = r * 0.28 - bh;
    ctx.fillStyle = tw.d;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = tw.l;
    ctx.fillRect(bx, by, bw * 0.58, bh);
  }
  ctx.restore();
  ctx.restore();
}

function drawWorldPlanet(ctx, r) {
  // Blue planet with mint continents, cream clouds & crisp hard-edge terminator crescent
  ctx.save();
  drawTwoToneDisc(ctx, 0, 0, r, OCEAN_BLUE, OCEAN_DARK, 0.18);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.clip();

  // Flat continents
  ctx.fillStyle = MINT_GREEN;
  ctx.beginPath();
  ctx.roundRect(-r * 0.62, -r * 0.45, r * 0.72, r * 0.42, r * 0.2);
  ctx.roundRect(-r * 0.18, r * 0.06, r * 0.54, r * 0.48, r * 0.22);
  ctx.fill();

  // Cream flat cloud pills
  ctx.fillStyle = CREAM_WHITE;
  ctx.beginPath();
  ctx.roundRect(-r * 0.78, -r * 0.14, r * 0.52, r * 0.12, r * 0.06);
  ctx.roundRect(r * 0.08, -r * 0.52, r * 0.48, r * 0.11, r * 0.055);
  ctx.roundRect(-r * 0.34, r * 0.44, r * 0.62, r * 0.11, r * 0.055);
  ctx.fill();

  // Night terminator crescent overlay (hard-edge flat clip!)
  ctx.fillStyle = 'rgba(14, 27, 56, 0.42)';
  ctx.beginPath();
  ctx.arc(r * 0.34, r * 0.22, r * 1.04, 0, TAU);
  ctx.fill();
  ctx.restore();
  ctx.restore();
}

function drawWorldGalaxy(ctx, r, rot, sunYellow) {
  // Hard-edge concentric glow rings + spiral galaxy arms
  ctx.save();
  ctx.rotate(rot);

  // Two-step hard-edge concentric blue halo discs (ZERO blur!)
  ctx.fillStyle = HALO_1;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.28, 0, TAU);
  ctx.fill();
  ctx.fillStyle = HALO_2;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.96, 0, TAU);
  ctx.fill();

  // Four crisp spiral arms
  for (let arm = 0; arm < 4; arm++) {
    const baseA = (arm * Math.PI) / 2;
    ctx.strokeStyle = arm % 2 === 0 ? OCEAN_BLUE : CREAM_WHITE;
    ctx.lineWidth = Math.max(4, r * 0.095);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let s = 0; s <= 26; s++) {
      const u = s / 26;
      const a = baseA + u * 2.55;
      const rad = r * (0.12 + u * 0.86);
      const px = Math.cos(a) * rad;
      const py = Math.sin(a) * rad * 0.72;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }

  // Luminous flat golden-cream galactic core (two hard-edge concentric discs)
  ctx.fillStyle = sunYellow;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.24, 0, TAU);
  ctx.fill();
  ctx.fillStyle = CREAM_WHITE;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.13, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawLensGuide(ctx, x, y, sunYellow, blink, smileP, targetX, targetY, dashOff) {
  ctx.save();
  // Dotted yellow sightline to target ring
  ctx.strokeStyle = sunYellow;
  ctx.lineWidth = 3.2;
  ctx.setLineDash([6, 10]);
  ctx.lineDashOffset = dashOff;
  ctx.beginPath();
  ctx.moveTo(x + 36, y);
  ctx.lineTo(targetX, targetY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Rounded Sunlight Yellow body with hard-edge crescent shade
  ctx.translate(x, y);
  drawTwoToneDisc(ctx, 0, 0, 38, sunYellow, '#c2941a', 0.16);

  // Camera zoom-lens eye barrel
  ctx.fillStyle = '#1b2d52';
  ctx.beginPath();
  ctx.arc(6, 0, 21, 0, TAU);
  ctx.fill();
  ctx.fillStyle = OCEAN_BLUE;
  ctx.beginPath();
  ctx.arc(7, 0, 14, 0, TAU);
  ctx.fill();

  // Expressive iris: smiling upward arc in Act 3, or blinking lid
  if (smileP > 0.35) {
    ctx.strokeStyle = CREAM_WHITE;
    ctx.lineWidth = 3.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(7, 4, 8, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
  } else {
    const eyeH = Math.max(1.5, 8.5 * (1 - blink));
    ctx.fillStyle = CREAM_WHITE;
    ctx.beginPath();
    ctx.ellipse(9, -2, 5.5, eyeH, 0, 0, TAU);
    ctx.fill();
  }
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

    // 1. Deep midnight blue cosmic ground (ZERO pure black or gradients!)
    ctx2d.fillStyle = p.nightBlue;
    ctx2d.fillRect(0, 0, W, H);

    const cx = W * 0.54;
    const cy = H * 0.47;

    // 2. Overscanned fixed starfield with subtle logarithmic parallax (NEVER flickers!)
    const starScale = 1 + (st.worldCoord * 0.08 * p.parallaxWeight);
    for (let s = 0; s < 64; s++) {
      const bx = (hash2d(s, 3, 191) - 0.5) * W * 1.45;
      const by = (hash2d(s, 11, 419) - 0.5) * H * 1.45;
      const sx = cx + bx / starScale;
      const sy = cy + by / starScale;
      if (sx < 8 || sx > W - 8 || sy < 8 || sy > H - 8) continue;
      const sr = 1.4 + hash2d(s, 23, 733) * 2.1;
      ctx2d.fillStyle = s % 7 === 0 ? p.sunYellow : (s % 3 === 0 ? LAVENDER_GRAY : CREAM_WHITE);
      ctx2d.beginPath();
      ctx2d.arc(sx, sy, sr, 0, TAU);
      ctx2d.fill();
    }

    // 3. Two-step hard-edge concentric blue background halo discs around center stage
    ctx2d.fillStyle = HALO_1;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, 248, 0, TAU);
    ctx2d.fill();
    ctx2d.fillStyle = HALO_2;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, 172, 0, TAU);
    ctx2d.fill();

    // 4. Nested Worlds rendered via continuous logarithmic scale coordinate!
    // Each world k has screen radius = 152 * 4^(worldCoord - k) so zooming out shrinks inner world smoothly!
    const drawFns = [
      (r) => drawWorldCell(ctx2d, r),
      (r) => drawWorldLeaf(ctx2d, r),
      (r) => drawWorldCityDome(ctx2d, r),
      (r) => drawWorldPlanet(ctx2d, r),
      (r) => drawWorldGalaxy(ctx2d, r, st.t * 0.12, p.sunYellow),
    ];

    for (let k = 4; k >= 0; k--) {
      const delta = st.worldCoord - k; // 0 when world k is hero size!
      // When zooming OUT (worldCoord increases), inner worlds (k < worldCoord) shrink into the center,
      // and outer worlds (k > worldCoord) pull in from offscreen!
      const relScale = Math.pow(3.8, -delta);
      const radius = 158 * relScale;
      if (radius < 4 || radius > 980) continue;

      const alpha = clamp(
        smoothstep(4, 16, radius) * (1 - smoothstep(420, 880, radius)),
        0,
        1,
      );
      if (alpha <= 0.02) continue;

      ctx2d.save();
      ctx2d.globalAlpha = alpha;
      ctx2d.translate(cx, cy);
      drawFns[k](radius);
      ctx2d.restore();
    }

    // 5. Yellow target focus ring around the active nested world
    const frac = st.worldCoord - Math.floor(st.worldCoord);
    const ringR = lerp(176, 198, Math.sin(frac * Math.PI));
    ctx2d.save();
    ctx2d.strokeStyle = p.sunYellow;
    ctx2d.lineWidth = 3.0;
    ctx2d.setLineDash([12, 10]);
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, ringR, 0, TAU);
    ctx2d.stroke();
    ctx2d.restore();

    // 6. Rounded Sunlight-Yellow Lens-Eye Guide Character on left flank
    const guideX = 212;
    const guideY = cy + st.guideBob;
    drawLensGuide(ctx2d, guideX, guideY, p.sunYellow, st.blink, st.smileP, cx - ringR, cy, st.sightlineDashOffset);

    // 7. Top-Left Active Order-of-Magnitude Callout (clean open corner, ZERO overlap!)
    if (st.labelWipe > 0.02) {
      const meta = WORLD_META[st.activeWorldIdx];
      const expStr = st.log10Meters >= 0
        ? `10^${st.log10Meters.toFixed(1)} m`
        : `10^(${st.log10Meters.toFixed(1)}) m`;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(48, 36, 460 * st.labelWipe, 130);
      ctx2d.clip();

      ctx2d.fillStyle = p.sunYellow;
      ctx2d.fillRect(48, 44, 6, 98);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 44px "Barlow", sans-serif';
      ctx2d.fillStyle = p.sunYellow;
      ctx2d.fillText(expStr, 70, 40);

      ctx2d.font = '700 32px "NotoSansSC", sans-serif';
      ctx2d.fillStyle = CREAM_WHITE;
      ctx2d.fillText(meta.label, 70, 92);

      ctx2d.font = '500 15px "Barlow", sans-serif';
      ctx2d.fillStyle = LAVENDER_GRAY;
      ctx2d.fillText(meta.en, 70, 132);
      ctx2d.restore();
    }

    // 8. Bottom-Left Fixed Subtitle Block (Sunlight-Yellow left bar, clear of guide & ruler!)
    ctx2d.save();
    const subX = 48;
    const subY = H - 108;
    ctx2d.fillStyle = 'rgba(14, 27, 56, 0.88)';
    ctx2d.fillRect(subX, subY, 470, 70);
    ctx2d.fillStyle = p.sunYellow;
    ctx2d.fillRect(subX, subY, 6, 70);
    ctx2d.textAlign = 'left';
    ctx2d.textBaseline = 'top';
    ctx2d.font = '700 28px "NotoSansSC", sans-serif';
    ctx2d.fillStyle = CREAM_WHITE;
    ctx2d.fillText('十的次方 · 从细胞到星系', subX + 20, subY + 8);
    ctx2d.font = '500 14px "Barlow", sans-serif';
    ctx2d.fillStyle = LAVENDER_GRAY;
    ctx2d.fillText('LOG-SCALE VOYAGE  ·  27 ORDERS OF MAGNITUDE  ·  24 FPS', subX + 20, subY + 44);
    ctx2d.restore();

    // 9. Bottom-Right Live Logarithmic Scale Ruler Instrument (linked to st.voyageU & st.log10Meters!)
    ctx2d.save();
    const rx = W - 520;
    const ry = H - 108;
    const rw = 472;
    const rh = 70;
    ctx2d.fillStyle = HALO_1;
    ctx2d.fillRect(rx, ry, rw, rh);

    // Track rail
    const trackX = rx + 26;
    const trackW = rw - 52;
    const trackY = ry + 34;
    ctx2d.fillStyle = HALO_2;
    ctx2d.fillRect(trackX, trackY - 3, trackW, 6);
    ctx2d.fillStyle = p.sunYellow;
    ctx2d.fillRect(trackX, trackY - 3, trackW * st.voyageU, 6);

    // 5 scale stop pips & exponent labels
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'top';
    ctx2d.font = '600 12px "Barlow", sans-serif';
    for (let i = 0; i < WORLD_META.length; i++) {
      const px = trackX + (i / 4) * trackW;
      const reached = st.voyageU >= i / 4 - 0.02;
      ctx2d.fillStyle = reached ? p.sunYellow : LAVENDER_GRAY;
      ctx2d.beginPath();
      ctx2d.arc(px, trackY, reached ? 6 : 4, 0, TAU);
      ctx2d.fill();
      ctx2d.fillStyle = reached ? CREAM_WHITE : LAVENDER_GRAY;
      ctx2d.fillText(`10^${WORLD_META[i].exp}`, px, trackY + 13);
    }

    // Active yellow scale cursor triangle above track
    const curX = trackX + st.voyageU * trackW;
    ctx2d.fillStyle = p.sunYellow;
    ctx2d.beginPath();
    ctx2d.moveTo(curX, trackY - 8);
    ctx2d.lineTo(curX - 7, trackY - 20);
    ctx2d.lineTo(curX + 7, trackY - 20);
    ctx2d.closePath();
    ctx2d.fill();
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;

    // Step 1: Hard-edge flat 6-color mid-century science palette quantization
    const palette = [p.nightBlue, HALO_2, OCEAN_BLUE, MINT_GREEN, CORAL_RED, p.sunYellow, CREAM_WHITE];
    const quant = applyPosterizePalette(rgba, [w, h], { palette, strength: 0.92 });

    // Step 2: Concentric logarithmic scale ring & bottom-right scale cursor driven by st.voyageU & parallaxWeight
    const yellow = parseHexColor(p.sunYellow, [244, 199, 59]);
    const halo = parseHexColor(HALO_2, [32, 60, 115]);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.min(w, h) * 0.44;
    const ringR = maxR * (0.35 + ((st.voyageU * (1.2 + p.parallaxWeight)) % 0.65));

    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      for (let x = 0; x < w; x++) {
        const dx = x - cx;
        const r = Math.hypot(dx, dy);
        const i = (y * w + x) * 4;
        if (Math.abs(r - ringR) < 1.35) {
          quant[i] = yellow[0];
          quant[i + 1] = yellow[1];
          quant[i + 2] = yellow[2];
        } else if (Math.abs(r - maxR * 0.78) < 1.1) {
          quant[i] = halo[0];
          quant[i + 1] = halo[1];
          quant[i + 2] = halo[2];
        }
      }
    }
    return quant;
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
