import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

const KRYPTON_AMBER = [255, 184, 56];

/** Draw dark rainy brick facade, mortar joints, conduit pipes, rolling shutter & transformers. */
function drawAlleyFacade(ctx, w, horizonY, state, redRgb, cyanRgb) {
  ctx.save();
  // Deep midnight brick wall backdrop.
  const wallGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  wallGrad.addColorStop(0, '#070910');
  wallGrad.addColorStop(0.65, '#0D1019');
  wallGrad.addColorStop(1, '#121520');
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, w, horizonY);

  // Subtle horizontal brick courses + staggered mortar lines.
  const brickH = 18;
  const brickW = 46;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.032)';
  ctx.lineWidth = 1;
  for (let y = 0, row = 0; y < horizonY - 56; y += brickH, row++) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    const off = (row & 1) * (brickW * 0.5);
    for (let x = off; x < w; x += brickW) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + brickH);
      ctx.stroke();
    }
  }

  // Lower alley metal rolling shutter door band just above the wet curb.
  const shutterY = horizonY - 58;
  ctx.fillStyle = '#0A0D14';
  ctx.fillRect(0, shutterY, w, 58);
  ctx.strokeStyle = 'rgba(130, 148, 175, 0.09)';
  ctx.lineWidth = 1;
  for (let y = shutterY; y < horizonY; y += 8) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Dark metal electrical conduit pipes & transformer boxes mounting the neon signs.
  ctx.strokeStyle = '#181C26';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(0, 44);
  ctx.lineTo(w, 44);
  ctx.moveTo(306, 44);
  ctx.lineTo(306, horizonY);
  ctx.moveTo(816, 44);
  ctx.lineTo(816, horizonY);
  ctx.stroke();

  // Ambient noble-gas wall wash illuminating the wet bricks behind each active sign!
  ctx.globalCompositeOperation = 'lighter';
  const washes = [
    { x: 172, y: 225, r: 230, rgb: redRgb, on: state.signs.bistro },
    { x: 562, y: 220, r: 290, rgb: cyanRgb, on: state.signs.ramen },
    { x: 562, y: 155, r: 190, rgb: KRYPTON_AMBER, on: state.signs.ramen * 0.72 },
    { x: 1020, y: 145, r: 220, rgb: cyanRgb, on: state.signs.coffee },
    { x: 1024, y: 318, r: 195, rgb: KRYPTON_AMBER, on: state.signs.h24 },
  ];
  for (const wsh of washes) {
    if (wsh.on <= 0.02) continue;
    const g = ctx.createRadialGradient(wsh.x, wsh.y, 14, wsh.x, wsh.y, wsh.r);
    g.addColorStop(0, `rgba(${wsh.rgb[0]},${wsh.rgb[1]},${wsh.rgb[2]},${(0.24 * wsh.on).toFixed(3)})`);
    g.addColorStop(0.5, `rgba(${wsh.rgb[0]},${wsh.rgb[1]},${wsh.rgb[2]},${(0.08 * wsh.on).toFixed(3)})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, horizonY);
  }
  ctx.restore();
}

/** Draw physical cylindrical glass neon stroke: unlit dark glass + gas halo + glass tube + white-hot core. */
function drawGlassTubePath(ctx, pathFn, rgb, lit, tubeWidth = 8) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Physical dark glass body & shadow (always visible even when switched off!).
  ctx.strokeStyle = 'rgba(6, 8, 12, 0.85)';
  ctx.lineWidth = tubeWidth + 3;
  ctx.beginPath();
  pathFn(ctx);
  ctx.stroke();

  if (lit <= 0.02) {
    // Unlit translucent glass / phosphor-coated off-tube rim.
    ctx.strokeStyle = 'rgba(90, 102, 118, 0.34)';
    ctx.lineWidth = tubeWidth * 0.82;
    ctx.beginPath();
    pathFn(ctx);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(175, 192, 212, 0.22)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    pathFn(ctx);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Multi-layer noble-gas bloom + cylindrical glass tube + white-hot plasma core.
  ctx.globalCompositeOperation = 'lighter';
  const [R, G, B] = rgb;
  const layers = [
    { lw: tubeWidth * 4.4, style: `rgba(${R},${G},${B},${(0.11 * lit).toFixed(3)})` },
    { lw: tubeWidth * 2.5, style: `rgba(${R},${G},${B},${(0.26 * lit).toFixed(3)})` },
    { lw: tubeWidth * 1.25, style: `rgba(${R},${G},${B},${(0.82 * lit).toFixed(3)})` },
    { lw: tubeWidth * 0.56, style: `rgba(255,252,246,${(0.96 * lit).toFixed(3)})` },
  ];
  for (const lay of layers) {
    ctx.strokeStyle = lay.style;
    ctx.lineWidth = lay.lw;
    ctx.beginPath();
    pathFn(ctx);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw physical cylindrical neon text with dark backing glass, noble-gas halo, and white-hot plasma core. */
function drawNeonTextSign(ctx, text, x, y, font, rgb, lit) {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Dark return-bend shadow offset.
  ctx.fillStyle = 'rgba(5, 7, 12, 0.85)';
  ctx.fillText(text, x + 3, y + 4);

  if (lit <= 0.02) {
    ctx.strokeStyle = 'rgba(95, 108, 122, 0.35)';
    ctx.lineWidth = 3;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = 'rgba(42, 48, 58, 0.45)';
    ctx.fillText(text, x, y);
    ctx.restore();
    return;
  }

  const [R, G, B] = rgb;
  // Noble-gas outer halo via layered shadowBlur.
  ctx.shadowColor = `rgba(${R},${G},${B},${(0.95 * lit).toFixed(3)})`;
  ctx.shadowBlur = 28;
  ctx.fillStyle = `rgba(${R},${G},${B},${(0.75 * lit).toFixed(3)})`;
  ctx.fillText(text, x, y);

  ctx.shadowBlur = 12;
  ctx.strokeStyle = `rgba(${R},${G},${B},${(0.95 * lit).toFixed(3)})`;
  ctx.lineWidth = 4.5;
  ctx.strokeText(text, x, y);

  // White-hot inner cylindrical plasma core.
  ctx.shadowBlur = 4;
  ctx.fillStyle = `rgba(255, 253, 248, ${(0.96 * lit).toFixed(3)})`;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** Draw metallic backing signboard with electrode end-caps & black-painted return-bend jumpers. */
function drawSignBackboard(ctx, x, y, w, h, fillHex, borderRgb, lit) {
  ctx.save();
  ctx.fillStyle = fillHex;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(130, 145, 165, 0.22)';
  ctx.lineWidth = 2;
  ctx.strokeRect(x, y, w, h);

  // Black-painted return-bend jumper tubes & metallic electrode caps at top/bottom corners.
  ctx.strokeStyle = '#14171F';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x + 16, y + 12);
  ctx.lineTo(x + 16, y + h - 12);
  ctx.stroke();

  const caps = [[x + 16, y + 14], [x + 16, y + h - 14], [x + w - 16, y + 14], [x + w - 16, y + h - 14]];
  for (const [cx, cy] of caps) {
    ctx.fillStyle = '#2B313E';
    ctx.fillRect(cx - 5, cy - 4, 10, 8);
    ctx.fillStyle = '#5B6578';
    ctx.fillRect(cx - 3, cy - 2, 6, 4);
  }

  // Outer cylindrical glass neon frame tube around the signboard.
  drawGlassTubePath(ctx, (c) => {
    const r = 10;
    c.moveTo(x + r + 8, y + 8);
    c.lineTo(x + w - r - 8, y + 8);
    c.quadraticCurveTo(x + w - 8, y + 8, x + w - 8, y + r + 8);
    c.lineTo(x + w - 8, y + h - r - 8);
    c.quadraticCurveTo(x + w - 8, y + h - 8, x + w - r - 8, y + h - 8);
    c.lineTo(x + r + 8, y + h - 8);
    c.quadraticCurveTo(x + 8, y + h - 8, x + 8, y + h - r - 8);
    c.lineTo(x + 8, y + r + 8);
    c.quadraticCurveTo(x + 8, y + 8, x + r + 8, y + 8);
  }, borderRgb, lit, 5.5);
  ctx.restore();
}

/** Draw all 4 bespoke neon signs: 夜宵, steaming ramen bowl icon, 咖啡, and 24H. */
function drawNeonSigns(ctx, state, redRgb, cyanRgb) {
  // 1) Left vertical neon box: 夜宵 (Neon Coral-Red).
  drawSignBackboard(ctx, 74, 58, 198, 340, '#190A0F', redRgb, state.signs.bistro);
  drawNeonTextSign(ctx, '夜', 173, 146, '700 94px "NotoSansSC", sans-serif', redRgb, state.signs.bistro);
  drawNeonTextSign(ctx, '宵', 173, 272, '700 94px "NotoSansSC", sans-serif', redRgb, state.signs.bistro);
  ctx.fillStyle = state.signs.bistro > 0.2 ? 'rgba(255, 205, 198, 0.85)' : 'rgba(110, 100, 108, 0.45)';
  ctx.font = '600 13px "Barlow", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('MIDNIGHT BISTRO', 173, 358);

  // 2) Center hero wide neon sign: Stylized Steaming Ramen Bowl Icon (Argon Cyan + Krypton Amber + Red Marquee).
  drawSignBackboard(ctx, 344, 68, 436, 308, '#09111B', redRgb, state.signs.marqueeFrameOn ? state.signs.ramen : 0);

  // Ramen bowl rim + curved lower bowl body (Argon Electric-Cyan).
  const bx = 562;
  const by = 248;
  drawGlassTubePath(ctx, (c) => {
    c.moveTo(bx - 122, by);
    c.lineTo(bx + 122, by);
  }, cyanRgb, state.signs.ramen, 8.5);
  drawGlassTubePath(ctx, (c) => {
    c.moveTo(bx - 110, by + 6);
    c.bezierCurveTo(bx - 102, by + 94, bx + 102, by + 94, bx + 110, by + 6);
  }, cyanRgb, state.signs.ramen, 8.5);
  // Bowl foot base.
  drawGlassTubePath(ctx, (c) => {
    c.moveTo(bx - 48, by + 84);
    c.lineTo(bx + 48, by + 84);
  }, cyanRgb, state.signs.ramen, 7.0);

  // Diagonal chopsticks resting on the bowl rim (Neon Coral-Red).
  drawGlassTubePath(ctx, (c) => {
    c.moveTo(bx - 84, by - 20);
    c.lineTo(bx + 132, by - 56);
    c.moveTo(bx - 76, by - 6);
    c.lineTo(bx + 136, by - 36);
  }, redRgb, state.signs.ramen, 5.5);

  // 3 Beat-synced circuit hard-cut rising steam curls (Krypton Warm-Amber, strict step switching!).
  const steamOffsets = [-64, 0, 64];
  for (let s = 0; s < 3; s++) {
    const sx = bx + steamOffsets[s];
    const lit = state.signs.ramen > 0.2
      ? (state.t >= 7.0 || s <= state.steamStep ? state.signs.ramen : 0.14)
      : 0;
    const shiftY = ((state.steamStep + s) % 3) * -7;
    drawGlassTubePath(ctx, (c) => {
      c.moveTo(sx, by - 34 + shiftY);
      c.bezierCurveTo(sx - 18, by - 62 + shiftY, sx + 18, by - 88 + shiftY, sx - 6, by - 122 + shiftY);
    }, KRYPTON_AMBER, lit, 6.5);
  }

  // 3) Top-right neon box: 咖啡 (Argon Electric-Cyan).
  drawSignBackboard(ctx, 848, 62, 348, 164, '#081520', cyanRgb, state.signs.coffee);
  drawNeonTextSign(ctx, '咖啡', 1022, 134, '700 84px "NotoSansSC", sans-serif', cyanRgb, state.signs.coffee);
  ctx.fillStyle = state.signs.coffee > 0.2 ? 'rgba(186, 242, 255, 0.85)' : 'rgba(100, 118, 128, 0.45)';
  ctx.font = '600 13px "Barlow", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('NEON ROASTERY  ·  COFFEE', 1022, 198);

  // 4) Mid-right neon box: 24H (Krypton Warm-Amber) + beat-synced chaser arrow bulbs!
  drawSignBackboard(ctx, 888, 252, 288, 126, '#171108', KRYPTON_AMBER, state.signs.h24);
  drawNeonTextSign(ctx, '24H', 1004, 316, '700 72px "Barlow", sans-serif', KRYPTON_AMBER, state.signs.h24);

  // 3 Chaser chevrons stepping on quarter beats.
  for (let k = 0; k < 3; k++) {
    const cx = 1104 + k * 18;
    const cy = 316;
    const active = state.signs.h24 > 0.2 && (state.chaserStep === k || state.chaserStep === 3);
    drawGlassTubePath(ctx, (c) => {
      c.moveTo(cx - 6, cy - 14);
      c.lineTo(cx + 6, cy);
      c.lineTo(cx - 6, cy + 14);
    }, redRgb, active ? 1 : 0, 4.5);
  }
}

/** Draw wet asphalt street puddle with shimmering rippled neon reflections & concentric raindrop rings. */
function drawWetPuddleReflections(ctx, w, h, horizonY, state, redRgb, cyanRgb) {
  const streetH = h - horizonY;
  const refl = state.params.wetReflect;
  ctx.save();

  // Dark wet asphalt base gradient.
  const roadGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  roadGrad.addColorStop(0, '#070910');
  roadGrad.addColorStop(0.25, '#0B0F18');
  roadGrad.addColorStop(1, '#05070C');
  ctx.fillStyle = roadGrad;
  ctx.fillRect(0, horizonY, w, streetH);

  // Crisp wet curb specular highlight line at horizon.
  ctx.fillStyle = 'rgba(165, 195, 225, 0.16)';
  ctx.fillRect(0, horizonY, w, 2);

  // Horizontally sheared & rippled vertical neon reflections in puddles!
  ctx.globalCompositeOperation = 'lighter';
  const sources = [
    { x: 173, span: 94, rgb: redRgb, on: state.signs.bistro, depth: 0.92 },
    { x: 562, span: 185, rgb: cyanRgb, on: state.signs.ramen, depth: 0.96 },
    { x: 562, span: 120, rgb: KRYPTON_AMBER, on: state.signs.ramen * 0.78, depth: 0.75 },
    { x: 1022, span: 145, rgb: cyanRgb, on: state.signs.coffee, depth: 0.88 },
    { x: 1024, span: 118, rgb: KRYPTON_AMBER, on: state.signs.h24, depth: 0.94 },
  ];

  const stripH = 4;
  for (let y = horizonY + 4; y < h; y += stripH) {
    const v = (y - horizonY) / Math.max(1, streetH);
    const wave = Math.sin(v * 34 - state.t * 5.8) * (5 + v * 12)
      + Math.cos(v * 19 + state.t * 3.4) * 4;
    const shimmer = 0.65 + 0.35 * Math.sin(v * 52 + state.t * 8.2);
    const fade = Math.pow(1 - v, 0.65) * refl;

    for (const src of sources) {
      if (src.on <= 0.02 || v > src.depth) continue;
      const sx = src.x + wave;
      const halfW = src.span * (0.76 + v * 0.48);
      const a = clamp(0.28 * src.on * fade * shimmer, 0, 0.48);
      const g = ctx.createLinearGradient(sx - halfW, y, sx + halfW, y);
      g.addColorStop(0, `rgba(${src.rgb[0]},${src.rgb[1]},${src.rgb[2]},0)`);
      g.addColorStop(0.32, `rgba(${src.rgb[0]},${src.rgb[1]},${src.rgb[2]},${(a * 0.88).toFixed(3)})`);
      g.addColorStop(0.5, `rgba(${Math.min(255, src.rgb[0] + 95)},${Math.min(255, src.rgb[1] + 95)},${Math.min(255, src.rgb[2] + 95)},${(a * 0.95).toFixed(3)})`);
      g.addColorStop(0.68, `rgba(${src.rgb[0]},${src.rgb[1]},${src.rgb[2]},${(a * 0.88).toFixed(3)})`);
      g.addColorStop(1, `rgba(${src.rgb[0]},${src.rgb[1]},${src.rgb[2]},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(sx - halfW, y, halfW * 2, stripH - 0.5);
    }
  }

  // Animated concentric raindrop ripples across the wet puddle surface.
  const rippleCount = Math.round(10 * state.params.rainIntensity);
  for (let k = 0; k < rippleCount; k++) {
    const period = 1.4 + hash1d(k, 811) * 1.1;
    const life = ((state.t + hash1d(k, 823) * period) % period) / period;
    const rx = (0.08 + hash1d(k, 829) * 0.84) * w;
    const ry = horizonY + (0.14 + hash1d(k, 839) * 0.76) * streetH;
    const rad = 8 + life * 48;
    const a = (1 - life) * 0.28 * refl;
    ctx.strokeStyle = k % 3 === 0
      ? `rgba(${redRgb[0]},${redRgb[1]},${redRgb[2]},${a.toFixed(3)})`
      : k % 3 === 1
        ? `rgba(${cyanRgb[0]},${cyanRgb[1]},${cyanRgb[2]},${a.toFixed(3)})`
        : `rgba(255, 220, 150, ${a.toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(rx, ry, rad, rad * 0.24, 0, 0, TAU);
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw subtle falling midnight rain streaks + clean lower-left title plaque. */
function drawRainAndTitle(ctx, w, h, state, redRgb, cyanRgb) {
  ctx.save();
  // Diagonal falling rain streaks.
  const dropCount = Math.round(85 * state.params.rainIntensity);
  ctx.strokeStyle = 'rgba(198, 224, 248, 0.22)';
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  for (let i = 0; i < dropCount; i++) {
    const speed = 520 + hash1d(i, 907) * 320;
    const x0 = ((hash1d(i, 911) * w + state.t * 48) % (w + 60)) - 30;
    const y0 = ((hash1d(i, 919) * h + state.t * speed) % (h + 40)) - 20;
    const len = 14 + hash1d(i, 929) * 16;
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + len * 0.14, y0 + len);
  }
  ctx.stroke();

  // Clean lower-left dark rain-glass title plaque (never overlaps neon signs).
  const alpha = state.titleAlpha;
  if (alpha > 0.01) {
    ctx.globalAlpha = alpha;
    const px = 40;
    const pw = 352;
    const ph = 112;
    const py = h - ph - 30;

    ctx.fillStyle = 'rgba(7, 10, 17, 0.88)';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = `rgba(${cyanRgb[0]},${cyanRgb[1]},${cyanRgb[2]},0.48)`;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(px, py, pw, ph);
    ctx.fillStyle = `rgb(${redRgb[0]},${redRgb[1]},${redRgb[2]})`;
    ctx.fillRect(px, py, 4, ph);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#FFF7F2';
    ctx.font = '700 36px "NotoSansSC", sans-serif';
    ctx.fillText('雨夜霓虹', px + 18, py + 12);

    ctx.fillStyle = `rgb(${cyanRgb[0]},${cyanRgb[1]},${cyanRgb[2]})`;
    ctx.font = '500 18px "NotoSansSC", sans-serif';
    ctx.fillText('玻璃灯管倒影', px + 18, py + 58);

    ctx.fillStyle = 'rgba(205, 220, 238, 0.72)';
    ctx.font = '500 11px "Barlow", sans-serif';
    ctx.fillText(`CIRCUIT HARD-CUT  ·  ${state.params.bpm} BPM  ·  30 FPS`, px + 18, py + 86);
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
        const redRgb = parseHexColor(resolved.neonRedColor, [255, 69, 58]);
        const cyanRgb = parseHexColor(resolved.argonCyanColor, [56, 228, 255]);
        const horizon = Math.floor(h * 0.66);
        const refl = resolved.wetReflect;
        const pulse = 0.72 + 0.28 * (styleState.beatIndex % 2 === 0 ? 1 : 0.45);

        const out = new Uint8ClampedArray(rgba.length);
        // Upper 66%: moody midnight brick grade + noble-gas neon highlight glow.
        for (let y = 0; y < horizon; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const lum = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
            const side = x < w * 0.5 ? redRgb : cyanRgb;
            const glow = Math.pow(clamp(lum, 0, 1), 1.6) * pulse * 0.78;
            out[i] = Math.round(clamp(rgba[i] * 0.34 + side[0] * glow, 0, 255));
            out[i + 1] = Math.round(clamp(rgba[i + 1] * 0.34 + side[1] * glow, 0, 255));
            out[i + 2] = Math.round(clamp(rgba[i + 2] * 0.38 + side[2] * glow, 0, 255));
            out[i + 3] = rgba[i + 3];
          }
        }

        // Lower 34%: rippled wet-asphalt puddle mirror reflection of the upper neon facade.
        for (let y = horizon; y < h; y++) {
          const v = (y - horizon) / Math.max(1, h - horizon);
          const srcY = clamp(horizon - 1 - Math.round((y - horizon) * 1.45), 0, horizon - 1);
          const ripple = Math.round(Math.sin(v * 22 - styleState.t * 6.0) * (1.5 + resolved.rainIntensity * 2.2));
          const atten = clamp((1 - v * 0.65) * refl, 0.12, 0.95);
          for (let x = 0; x < w; x++) {
            const sx = clamp(x + ripple, 0, w - 1);
            const si = (srcY * w + sx) * 4;
            const i = (y * w + x) * 4;
            out[i] = Math.round(clamp(lerp(8, out[si], atten), 0, 255));
            out[i + 1] = Math.round(clamp(lerp(11, out[si + 1], atten), 0, 255));
            out[i + 2] = Math.round(clamp(lerp(18, out[si + 2], atten), 0, 255));
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const redRgb = parseHexColor(resolved.neonRedColor, [255, 69, 58]);
        const cyanRgb = parseHexColor(resolved.argonCyanColor, [56, 228, 255]);
        const horizonY = Math.round(h * 0.66);

        drawAlleyFacade(ctx2d, w, horizonY, state, redRgb, cyanRgb);
        drawNeonSigns(ctx2d, state, redRgb, cyanRgb);
        drawWetPuddleReflections(ctx2d, w, h, horizonY, state, redRgb, cyanRgb);
        drawRainAndTitle(ctx2d, w, h, state, redRgb, cyanRgb);
      },
    },
    dispose() {},
  };
}
