// bm/halftone-pop-wall comp implementation:
// 10s pure-code film "波普撞色 · 复古黑胶四联画" + pure-JS 45-deg Ben-Day halftone & misregistration filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyRgbMisprint, applySobelInkEdges, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const PAPER_CREAM = '#f6efe0';
const POP_MAGENTA = '#d82874';

function makeOffscreenCanvas(ctx, w, h) {
  const doc = ctx?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') {
    return new globalThis.OffscreenCanvas(w, h);
  }
  return null;
}

function buildBenDayPattern(ctx, pitchPx, dotColor, radiusFrac = 0.28) {
  const step = clamp(Math.round(pitchPx), 6, 28);
  const sz = step * 2;
  const tile = makeOffscreenCanvas(ctx, sz, sz);
  if (!tile) return null;
  const g = tile.getContext('2d');
  g.fillStyle = dotColor;
  const r = Math.max(1.4, step * radiusFrac);
  // 45-degree staggered Ben-Day dot lattice
  const pts = [
    [step * 0.5, step * 0.5],
    [step * 1.5, step * 1.5],
    [step * 1.5, step * 0.5],
    [step * 0.5, step * 1.5],
  ];
  for (let idx = 0; idx < pts.length; idx++) {
    const [px, py] = pts[idx];
    const rr = idx < 2 ? r : r * 0.62;
    g.beginPath();
    g.arc(px, py, rr, 0, TAU);
    g.fill();
  }
  return ctx.createPattern(tile, 'repeat');
}

function drawStarburst(ctx, x, y, rOuter, rInner, spikes, fill, stroke, strokeW = 3) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const r = (i & 1) === 0 ? rOuter : rInner;
    const a = (i * Math.PI) / spikes - Math.PI * 0.5;
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = strokeW;
  ctx.lineJoin = 'miter';
  ctx.stroke();
  ctx.restore();
}

function drawTurntablePanel(ctx, rect, colors, opts) {
  const { x, y, w, h } = rect;
  const { bg, dotCol, deckCol, vinylCol, labelCol, boltCol, ink } = colors;
  const { misX, misY, spinAngle, pulse, scaleX = 1, dotPattern, keyAlpha = 1 } = opts;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Horizontal card-flip transform around panel center
  ctx.translate(x + w * 0.5, y + h * 0.5);
  ctx.scale(Math.max(0.03, scaleX), 1);
  ctx.translate(-w * 0.5, -h * 0.5);

  // 1. Flat pop background + anchored 45-deg Ben-Day halftone dots
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (dotPattern) {
    ctx.save();
    ctx.globalAlpha = 0.34;
    ctx.fillStyle = dotPattern;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
  } else {
    ctx.fillStyle = dotCol;
    ctx.globalAlpha = 0.25;
    for (let gy = 10; gy < h; gy += 16) {
      for (let gx = 10; gx < w; gx += 16) {
        ctx.beginPath();
        ctx.arc(gx + ((gy / 16) & 1) * 8, gy, 3.2, 0, TAU);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  // Diagonal dynamic pop-art sunray wedge behind turntable
  ctx.save();
  ctx.fillStyle = PAPER_CREAM;
  ctx.globalAlpha = 0.22;
  ctx.beginPath();
  ctx.moveTo(w * 0.44, h * 0.52);
  ctx.lineTo(0, 0);
  ctx.lineTo(w * 0.32, 0);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(w * 0.44, h * 0.52);
  ctx.lineTo(w, h);
  ctx.lineTo(w * 0.68, h);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // 2. Retro Turntable Deck Plinth (with deliberate plate misregistration offset!)
  const dx = w * 0.11;
  const dy = h * 0.14;
  const dw = w * 0.78;
  const dh = h * 0.72;

  // Paper-white misregistration gap + offset shadow plate
  ctx.fillStyle = PAPER_CREAM;
  ctx.fillRect(dx + misX * 1.4, dy + misY * 1.4, dw, dh);
  ctx.fillStyle = deckCol;
  ctx.fillRect(dx + misX, dy + misY, dw, dh);

  // Keyplate black outline on deck
  if (keyAlpha > 0.05) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = 4.5;
    ctx.strokeRect(dx, dy, dw, dh);
  }

  // 3. Spinning Vinyl Platter (centered slightly left of deck)
  const vx = dx + dw * 0.43;
  const vy = dy + dh * 0.50;
  const vr = Math.min(dw, dh) * 0.42;

  // Offset color plate behind vinyl
  ctx.fillStyle = vinylCol;
  ctx.beginPath();
  ctx.arc(vx - misX * 0.8, vy + misY * 0.8, vr, 0, TAU);
  ctx.fill();

  // Bold black vinyl disc
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.arc(vx, vy, vr * 0.94, 0, TAU);
  ctx.fill();

  // Concentric spinning vinyl grooves & specular wedge
  ctx.save();
  ctx.translate(vx, vy);
  ctx.rotate(spinAngle);
  ctx.strokeStyle = PAPER_CREAM;
  ctx.lineWidth = 1.6;
  for (const frac of [0.80, 0.66, 0.52]) {
    ctx.beginPath();
    ctx.arc(0, 0, vr * frac, 0.2, 1.35);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, vr * frac, Math.PI + 0.2, Math.PI + 1.35);
    ctx.stroke();
  }
  ctx.restore();

  // Center colored record label with black keyline
  ctx.fillStyle = labelCol;
  ctx.beginPath();
  ctx.arc(vx + misX * 0.5, vy - misY * 0.5, vr * 0.34, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.arc(vx, vy, vr * 0.34, 0, TAU);
  ctx.stroke();
  // Spindle hole
  ctx.fillStyle = PAPER_CREAM;
  ctx.beginPath();
  ctx.arc(vx, vy, vr * 0.07, 0, TAU);
  ctx.fill();
  ctx.stroke();

  // 4. Stylized S-Curve Tonearm on right side of deck
  const px = dx + dw * 0.84;
  const py = dy + dh * 0.22;
  ctx.fillStyle = PAPER_CREAM;
  ctx.beginPath();
  ctx.arc(px, py, vr * 0.18, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.6;
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(px, py);
  ctx.lineTo(px - dw * 0.02, dy + dh * 0.66);
  ctx.lineTo(vx + vr * 0.54, dy + dh * 0.78);
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = PAPER_CREAM;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Control knobs at bottom-right of plinth
  for (let k = 0; k < 2; k++) {
    const kx = dx + dw * 0.84;
    const ky = dy + dh * (0.64 + k * 0.18);
    ctx.fillStyle = k === 0 ? boltCol : PAPER_CREAM;
    ctx.beginPath();
    ctx.arc(kx, ky, 7.5, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }

  // 5. Kinetic Pop-Art Starburst + Lightning Bolt Badge (upper-right corner of panel)
  const burstR = (22 + pulse * 6);
  drawStarburst(ctx, x * 0 + w * 0.86, h * 0.17, burstR, burstR * 0.52, 9, boltCol, ink, 2.8);

  // Bold lightning bolt inside starburst
  ctx.save();
  ctx.translate(w * 0.86, h * 0.17);
  ctx.fillStyle = PAPER_CREAM;
  ctx.strokeStyle = ink;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(2, -13);
  ctx.lineTo(-7, 1);
  ctx.lineTo(0, 1);
  ctx.lineTo(-3, 13);
  ctx.lineTo(8, -2);
  ctx.lineTo(1, -2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Thick black keyplate border around panel
  ctx.strokeStyle = ink;
  ctx.lineWidth = 6;
  ctx.strokeRect(0, 0, w, h);

  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let cachedPatterns = null;
  let cachedKey = '';

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;

    const key = `${p.dotPitchPx}|${p.popRed}|${p.popYellow}|${p.popBlue}|${p.inkBlack}`;
    if (!cachedPatterns || cachedKey !== key) {
      cachedPatterns = {
        red: buildBenDayPattern(ctx2d, p.dotPitchPx, p.popRed, 0.27),
        blue: buildBenDayPattern(ctx2d, p.dotPitchPx, p.popBlue, 0.27),
        yellow: buildBenDayPattern(ctx2d, p.dotPitchPx, p.popYellow, 0.27),
        ink: buildBenDayPattern(ctx2d, p.dotPitchPx, p.inkBlack, 0.22),
      };
      cachedKey = key;
    }

    // 1. Warm archival screenprint paper ground
    ctx2d.fillStyle = PAPER_CREAM;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle paper-space halftone margin texture
    if (cachedPatterns.ink) {
      ctx2d.save();
      ctx2d.globalAlpha = 0.06;
      ctx2d.fillStyle = cachedPatterns.ink;
      ctx2d.fillRect(0, 0, W, H);
      ctx2d.restore();
    }

    const panelColorways = [
      {
        bg: p.popYellow,
        dotCol: p.popRed,
        deckCol: p.popRed,
        vinylCol: p.popBlue,
        labelCol: p.popYellow,
        boltCol: p.popBlue,
        ink: p.inkBlack,
        pat: cachedPatterns.red,
        mis: [p.misregPx, -p.misregPx * 0.7],
      },
      {
        bg: p.popBlue,
        dotCol: p.popYellow,
        deckCol: p.popYellow,
        vinylCol: p.popRed,
        labelCol: POP_MAGENTA,
        boltCol: p.popRed,
        ink: p.inkBlack,
        pat: cachedPatterns.yellow,
        mis: [-p.misregPx * 0.9, p.misregPx * 0.8],
      },
      {
        bg: p.popRed,
        dotCol: p.popBlue,
        deckCol: p.popBlue,
        vinylCol: p.popYellow,
        labelCol: p.popYellow,
        boltCol: p.popYellow,
        ink: p.inkBlack,
        pat: cachedPatterns.blue,
        mis: [p.misregPx * 0.85, p.misregPx * 0.85],
      },
      st.flipSwapped
        ? {
            bg: POP_MAGENTA,
            dotCol: p.popYellow,
            deckCol: p.popYellow,
            vinylCol: p.popBlue,
            labelCol: p.popRed,
            boltCol: p.popBlue,
            ink: p.inkBlack,
            pat: cachedPatterns.yellow,
            mis: [-p.misregPx, -p.misregPx * 0.8],
          }
        : {
            bg: PAPER_CREAM,
            dotCol: POP_MAGENTA,
            deckCol: POP_MAGENTA,
            vinylCol: p.popBlue,
            labelCol: p.popYellow,
            boltCol: p.popRed,
            ink: p.inkBlack,
            pat: cachedPatterns.red,
            mis: [-p.misregPx, -p.misregPx * 0.8],
          },
    ];

    // 2. Act 1 Hero Single Poster (morphs smoothly into 2x2 Wall at Act 2!)
    if (st.wallBlend < 0.98) {
      ctx2d.save();
      ctx2d.globalAlpha = 1 - st.wallBlend;
      const singleW = 680;
      const singleH = 440;
      const sx = (W - singleW) * 0.5;
      const sy = (H - singleH) * 0.5 + 14;
      ctx2d.translate(W * 0.5, H * 0.5);
      ctx2d.scale(st.introZoom, st.introZoom);
      ctx2d.translate(-W * 0.5, -H * 0.5);

      const c0 = panelColorways[0];
      drawTurntablePanel(ctx2d, { x: sx, y: sy, w: singleW, h: singleH }, c0, {
        misX: c0.mis[0] * (2.2 - st.plateR),
        misY: c0.mis[1] * (2.2 - st.plateB),
        spinAngle: st.spinAngle,
        pulse: st.beatPulse,
        dotPattern: c0.pat,
        keyAlpha: st.plateK,
      });
      ctx2d.restore();
    }

    // 3. Act 2 & Act 3: 2x2 Andy-Style Pop-Art Screenprint Wall (strictly in y: 118..624!)
    if (st.wallBlend > 0.02) {
      const marginX = 64;
      const topY = 118;
      const gap = 18;
      const cellW = Math.round((W - marginX * 2 - gap) * 0.5);
      const cellH = 244;
      const stamps = [st.stamp1, st.stamp2, st.stamp3, st.stamp4];

      ctx2d.save();
      ctx2d.globalAlpha = st.wallBlend;
      for (let idx = 0; idx < 4; idx++) {
        const s = stamps[idx];
        if (s <= 0.02) continue;
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const rx = marginX + col * (cellW + gap);
        const ry = topY + row * (cellH + gap);
        const cw = panelColorways[idx];
        const impactScale = lerp(1.12, 1.0, clamp(s, 0, 1));

        ctx2d.save();
        ctx2d.translate(rx + cellW * 0.5, ry + cellH * 0.5);
        ctx2d.scale(impactScale, impactScale);
        ctx2d.translate(-(rx + cellW * 0.5), -(ry + cellH * 0.5));
        drawTurntablePanel(ctx2d, { x: rx, y: ry, w: cellW, h: cellH }, cw, {
          misX: cw.mis[0],
          misY: cw.mis[1],
          spinAngle: st.spinAngle + idx * 0.7,
          pulse: st.beatPulse,
          scaleX: idx === 3 ? st.flipScaleX : 1,
          dotPattern: cw.pat,
          keyAlpha: 1,
        });
        ctx2d.restore();
      }
      ctx2d.restore();
    }

    // 4. Dedicated Top Pop-Art Header Band (y: 22..102, ZERO overlap with 2x2 panels!)
    const headerP = Math.max(st.headerStamp, st.wallBlend * 0.9);
    if (headerP > 0.02) {
      ctx2d.save();
      const bx = 64;
      const by = 24;
      const bw = W - 128;
      const bh = 74;
      const slide = (1 - clamp(headerP, 0, 1)) * -42;

      // Offset yellow & cyan registration shadow blocks
      ctx2d.fillStyle = p.popYellow;
      ctx2d.fillRect(bx + 6, by + 6 + slide, bw, bh);
      ctx2d.fillStyle = PAPER_CREAM;
      ctx2d.fillRect(bx, by + slide, bw, bh);
      ctx2d.strokeStyle = p.inkBlack;
      ctx2d.lineWidth = 5;
      ctx2d.strokeRect(bx, by + slide, bw, bh);

      // Left Pop Title with misregistered color shadow
      ctx2d.textBaseline = 'middle';
      ctx2d.textAlign = 'left';
      ctx2d.font = '900 42px "NotoSansSC", sans-serif';
      ctx2d.fillStyle = p.popBlue;
      ctx2d.fillText('波普撞色 · 复古黑胶四联画', bx + 28 + 3, by + bh * 0.5 + 3 + slide);
      ctx2d.fillStyle = p.popRed;
      ctx2d.fillText('波普撞色 · 复古黑胶四联画', bx + 28, by + bh * 0.5 + slide);
      ctx2d.lineWidth = 1.6;
      ctx2d.strokeStyle = p.inkBlack;
      ctx2d.strokeText('波普撞色 · 复古黑胶四联画', bx + 28, by + bh * 0.5 + slide);

      // Right Edition Tag Chip
      ctx2d.fillStyle = p.popRed;
      ctx2d.fillRect(bx + bw - 252, by + 15 + slide, 232, 44);
      ctx2d.strokeStyle = p.inkBlack;
      ctx2d.lineWidth = 3;
      ctx2d.strokeRect(bx + bw - 252, by + 15 + slide, 232, 44);
      ctx2d.font = '700 20px "Barlow", sans-serif';
      ctx2d.fillStyle = PAPER_CREAM;
      ctx2d.textAlign = 'center';
      ctx2d.fillText('EDITION 4x  ·  CMYK POP', bx + bw - 136, by + 38 + slide);
      ctx2d.restore();
    }

    // 5. Dedicated Bottom Pop-Art Paper Ribbon Caption (y: 640..694, ZERO overlap!)
    const capP = Math.max(st.ribbonStamp, st.plateK * 0.85);
    if (capP > 0.02) {
      const rw = 720;
      const rh = 50;
      const rx = Math.round((W - rw) * 0.5);
      const ry = H - 72;
      ctx2d.save();
      ctx2d.globalAlpha = clamp(capP, 0, 1);
      ctx2d.fillStyle = p.popBlue;
      ctx2d.fillRect(rx + 5, ry + 5, rw, rh);
      ctx2d.fillStyle = PAPER_CREAM;
      ctx2d.fillRect(rx, ry, rw, rh);
      ctx2d.strokeStyle = p.inkBlack;
      ctx2d.lineWidth = 4;
      ctx2d.strokeRect(rx, ry, rw, rh);

      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.font = '700 22px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.fillStyle = p.inkBlack;
      ctx2d.fillText('45° 本戴网点 · 丝网分版套印错位 · 24 FPS', W * 0.5, ry + rh * 0.5 + 1);
      ctx2d.restore();
    }
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;

    // Step 1: Plate misregistration shift scaled by params.misregPx and frame phase
    const shift = Math.max(1, Math.round(st.plateShiftX * 0.6));
    const mis = applyRgbMisprint(rgba, [w, h], { rx: shift, ry: -1, bx: -shift, by: 1, strength: 0.9 });

    // Step 2: 45-degree Ben-Day CMY/Primary halftone quantization
    const redRgb = parseHexColor(p.popRed, [229, 44, 43]);
    const yelRgb = parseHexColor(p.popYellow, [246, 201, 27]);
    const bluRgb = parseHexColor(p.popBlue, [19, 105, 200]);
    const papRgb = parseHexColor(PAPER_CREAM, [246, 239, 224]);
    const inkRgb = parseHexColor(p.inkBlack, [17, 18, 20]);

    const cell = Math.max(3, Math.round((p.dotPitchPx / 1280) * w * 8));
    const invCell = 1 / cell;
    const ca = Math.SQRT1_2;
    const sa = Math.SQRT1_2;
    const phaseShift = (st.spinAngle * 0.25) % 1;

    const halftone = new Uint8ClampedArray(rgba.length);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const r = mis[i], g = mis[i + 1], b = mis[i + 2];
        const lum = rgbLuma(r, g, b);
        const u = (x * ca - y * sa) * invCell + phaseShift;
        const v = (x * sa + y * ca) * invCell;
        const du = u - Math.floor(u) - 0.5;
        const dv = v - Math.floor(v) - 0.5;
        const dist = Math.hypot(du, dv);
        const dotR = Math.sqrt(clamp(1 - lum, 0, 1)) * 0.65;

        let chosen = papRgb;
        if (lum < 0.16) {
          chosen = inkRgb;
        } else if (dist < dotR) {
          if (r >= g && r >= b) chosen = redRgb;
          else if (b >= r && b >= g) chosen = bluRgb;
          else chosen = yelRgb;
        }
        halftone[i] = chosen[0];
        halftone[i + 1] = chosen[1];
        halftone[i + 2] = chosen[2];
        halftone[i + 3] = rgba[i + 3];
      }
    }

    // Step 3: Bold black keyplate Sobel contour lines
    return applySobelInkEdges(halftone, [w, h], {
      threshold: 0.22,
      ink: p.inkBlack,
      strength: 0.92,
    });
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
    dispose() {
      cachedPatterns = null;
    },
  };
}
