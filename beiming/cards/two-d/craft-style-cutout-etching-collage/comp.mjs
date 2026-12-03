// bm/cutout-etching-collage comp implementation:
// 10s pure-code film "机械观星 · 铜版剪贴寓言" + pure-JS copperplate contour hatching & parchment filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain as samplePaperGrain, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const CREAM_CARD = '#f5eee0';
const WARM_INK = '#1c1815';
const VERDIGRIS = '#2c6b66';
const MUSTARD = '#d8a62e';
const CUT_EDGE = '#7a6c56';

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

function buildParchmentPattern(ctx, parchmentHex) {
  const tile = makeOffscreenCanvas(ctx, 160, 160);
  if (!tile) return null;
  const g = tile.getContext('2d');
  const img = g.createImageData(160, 160);
  const base = parseHexColor(parchmentHex, [232, 220, 196]);
  for (let y = 0, i = 0; y < 160; y++) {
    for (let x = 0; x < 160; x++, i += 4) {
      const n = samplePaperGrain(x, y, { scale: 0.14, fiber: 0.42, seed: 83 }) * 12;
      const speck = hash2d(x, y, 1217) > 0.992 ? -22 : 0;
      img.data[i] = clamp(Math.round(base[0] + n + speck), 160, 250);
      img.data[i + 1] = clamp(Math.round(base[1] + n * 0.95 + speck), 150, 244);
      img.data[i + 2] = clamp(Math.round(base[2] + n * 0.85 + speck), 130, 232);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function traceDeckleRect(ctx, x, y, w, h, seed = 11, amp = 3.2) {
  const stepsX = Math.max(8, Math.round(w / 18));
  const stepsY = Math.max(6, Math.round(h / 18));
  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 1; i <= stepsX; i++) {
    const u = i / stepsX;
    const j = (hash2d(i, 1, seed) - 0.5) * 2 * amp;
    ctx.lineTo(x + u * w, y + j);
  }
  for (let i = 1; i <= stepsY; i++) {
    const u = i / stepsY;
    const j = (hash2d(2, i, seed) - 0.5) * 2 * amp;
    ctx.lineTo(x + w + j, y + u * h);
  }
  for (let i = 1; i <= stepsX; i++) {
    const u = 1 - i / stepsX;
    const j = (hash2d(i, 3, seed) - 0.5) * 2 * amp;
    ctx.lineTo(x + u * w, y + h + j);
  }
  for (let i = 1; i <= stepsY; i++) {
    const u = 1 - i / stepsY;
    const j = (hash2d(4, i, seed) - 0.5) * 2 * amp;
    ctx.lineTo(x + j, y + u * h);
  }
  ctx.closePath();
}

function drawCutoutBase(ctx, tracePath, liftPx, fillStyle = CREAM_CARD) {
  // 1. Height-dependent soft contact drop shadow
  ctx.save();
  ctx.translate(liftPx * 0.95, liftPx * 1.15);
  tracePath();
  ctx.fillStyle = 'rgba(28, 22, 16, 0.22)';
  ctx.fill();
  ctx.restore();

  // 2. Crisp paper thickness cut edge (+2.5px, +2.5px)
  ctx.save();
  ctx.translate(2.5, 2.5);
  tracePath();
  ctx.fillStyle = CUT_EDGE;
  ctx.fill();
  ctx.restore();

  // 3. Cream deckle paper body
  tracePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

function fillCopperplateHatch(ctx, bounds, spacingPx, angleDeg, color = WARM_INK, lineW = 1.0) {
  const { x, y, w, h } = bounds;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const diag = Math.hypot(w, h) * 0.65;
  const step = Math.max(2.5, spacingPx);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((angleDeg * Math.PI) / 180);
  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  ctx.beginPath();
  for (let ly = -diag; ly <= diag; ly += step) {
    ctx.moveTo(-diag, ly);
    ctx.lineTo(diag, ly);
  }
  ctx.stroke();
  ctx.restore();
}

function drawBrassPin(ctx, x, y, r = 5) {
  ctx.save();
  ctx.fillStyle = MUSTARD;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.fillStyle = CREAM_CARD;
  ctx.beginPath();
  ctx.arc(x - r * 0.3, y - r * 0.3, r * 0.28, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawTelescopeCutout(ctx, x, y, tilt, liftPx, hatchStep) {
  ctx.save();
  ctx.translate(x, y);

  // Deckle paper backing card behind whole telescope assembly
  const traceBack = () => {
    ctx.beginPath();
    ctx.moveTo(-128, -92);
    ctx.lineTo(132, -138);
    ctx.lineTo(148, -56);
    ctx.lineTo(54, 18);
    ctx.lineTo(96, 152);
    ctx.lineTo(-92, 152);
    ctx.lineTo(-54, 16);
    ctx.lineTo(-142, -14);
    ctx.closePath();
  };
  drawCutoutBase(ctx, traceBack, liftPx, CREAM_CARD);

  // Tripod legs (copperplate hatched wood)
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.2;
  const legs = [
    [[-12, 10], [-74, 138], [-58, 138], [-2, 14]],
    [[12, 10], [76, 138], [60, 138], [2, 14]],
    [[-6, 12], [-8, 130], [8, 130], [6, 12]],
  ];
  for (const pts of legs) {
    const traceLeg = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
    };
    ctx.save();
    traceLeg();
    ctx.fillStyle = '#d9c6a1';
    ctx.fill();
    ctx.clip();
    fillCopperplateHatch(ctx, { x: -85, y: 0, w: 170, h: 145 }, hatchStep * 1.1, 35, WARM_INK, 0.85);
    ctx.restore();
    traceLeg();
    ctx.stroke();
  }

  // Pivoting brass optical tube
  ctx.save();
  ctx.rotate(-0.34 + tilt);

  // Main barrel + stepped eyepiece + objective lens hood
  const segments = [
    { x: -112, y: -15, w: 48, h: 30, fill: '#dfc388' },
    { x: -64, y: -22, w: 132, h: 44, fill: '#e6cf9c' },
    { x: 68, y: -28, w: 54, h: 56, fill: '#d6b46e' },
  ];
  for (const seg of segments) {
    ctx.fillStyle = seg.fill;
    ctx.fillRect(seg.x, seg.y, seg.w, seg.h);
    ctx.save();
    ctx.beginPath();
    ctx.rect(seg.x, seg.y, seg.w, seg.h);
    ctx.clip();
    // Parallel longitudinal shading hatches along bottom half of brass cylinder
    fillCopperplateHatch(ctx, { x: seg.x, y: seg.y + seg.h * 0.45, w: seg.w, h: seg.h * 0.55 }, hatchStep, 0, WARM_INK, 0.95);
    fillCopperplateHatch(ctx, { x: seg.x, y: seg.y + seg.h * 0.72, w: seg.w, h: seg.h * 0.28 }, hatchStep * 1.25, 55, WARM_INK, 0.75);
    ctx.restore();
    ctx.strokeStyle = WARM_INK;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(seg.x, seg.y, seg.w, seg.h);
  }
  // Brass rivets & lens reflection line
  ctx.strokeStyle = CREAM_CARD;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(-58, -12);
  ctx.lineTo(62, -12);
  ctx.stroke();
  ctx.restore();

  drawBrassPin(ctx, 0, 8, 6.5);
  ctx.restore();
}

function drawCelestialGlobeCutout(ctx, x, y, spin, liftPx, hatchStep, ochreRed) {
  ctx.save();
  ctx.translate(x, y);
  const r = 92;

  const traceBack = () => {
    ctx.beginPath();
    ctx.arc(0, 0, r + 24, 0, TAU);
  };
  drawCutoutBase(ctx, traceBack, liftPx, CREAM_CARD);

  // Outer brass meridian ring
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(0, 0, r + 14, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = ochreRed;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(0, 0, r + 8, 0, TAU);
  ctx.stroke();

  // Engraved sphere with clipped copperplate cross-hatching shadow crescent
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fillStyle = '#efe5cf';
  ctx.fill();
  ctx.clip();

  // Latitude & longitude copperplate graticule lines
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 1.1;
  for (let lat = -60; lat <= 60; lat += 30) {
    const ly = (lat / 90) * r;
    ctx.beginPath();
    ctx.moveTo(-r, ly);
    ctx.lineTo(r, ly);
    ctx.stroke();
  }
  for (let m = -2; m <= 2; m++) {
    const phase = ((m * 0.36 + spin * 0.25) % 1 + 1) % 1;
    const rx = Math.max(4, Math.abs(Math.cos(phase * Math.PI)) * r);
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, r, 0, 0, TAU);
    ctx.stroke();
  }

  // Engraved ecliptic sash in terracotta wash
  ctx.strokeStyle = ochreRed;
  ctx.lineWidth = 8;
  ctx.globalAlpha = 0.68;
  ctx.beginPath();
  ctx.moveTo(-r - 10, 36);
  ctx.lineTo(r + 10, -36);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // Crescent shadow cross-hatching on lower-right side of globe
  ctx.beginPath();
  ctx.arc(24, 20, r, 0, TAU);
  ctx.clip();
  fillCopperplateHatch(ctx, { x: -r, y: -r, w: r * 2, h: r * 2 }, hatchStep, -38, WARM_INK, 0.9);
  fillCopperplateHatch(ctx, { x: -r, y: 12, w: r * 2, h: r }, hatchStep * 1.3, 42, WARM_INK, 0.75);
  ctx.restore();

  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.stroke();

  // Engraved 8-point compass star at center
  ctx.fillStyle = WARM_INK;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rr = (i & 1) === 0 ? 18 : 6;
    const a = (i * Math.PI) / 4;
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawCrescentMoonCutout(ctx, x, y, rock, liftPx, hatchStep) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rock);

  const traceBack = () => {
    ctx.beginPath();
    ctx.arc(0, 0, 74, 0, TAU);
  };
  drawCutoutBase(ctx, traceBack, liftPx, CREAM_CARD);

  // Dark hatched nocturnal disc inside cutout
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, TAU);
  ctx.fillStyle = '#2a3d42';
  ctx.fill();
  ctx.clip();
  fillCopperplateHatch(ctx, { x: -64, y: -64, w: 128, h: 128 }, hatchStep * 1.15, 22, WARM_INK, 0.9);

  // Warm engraved crescent moon
  ctx.fillStyle = '#f2dfb0';
  ctx.beginPath();
  ctx.arc(-8, 0, 44, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#2a3d42';
  ctx.beginPath();
  ctx.arc(14, -8, 38, 0, TAU);
  ctx.fill();

  // Tiny engraved stars
  ctx.fillStyle = CREAM_CARD;
  for (const [sx, sy] of [[24, -18], [32, 12], [10, 26]]) {
    ctx.beginPath();
    ctx.arc(sx, sy, 2.6, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(0, 0, 62, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

function drawBalloonCutout(ctx, x, y, liftPx, hatchStep, ochreRed) {
  ctx.save();
  ctx.translate(x, y);

  const traceBack = () => {
    ctx.beginPath();
    ctx.ellipse(0, -18, 56, 66, 0, 0, TAU);
    ctx.rect(-22, 42, 44, 42);
  };
  drawCutoutBase(ctx, traceBack, liftPx, CREAM_CARD);

  // Balloon envelope
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(0, -76);
  ctx.bezierCurveTo(54, -76, 56, -8, 16, 40);
  ctx.lineTo(-16, 40);
  ctx.bezierCurveTo(-56, -8, -54, -76, 0, -76);
  ctx.closePath();
  ctx.fillStyle = '#f2e6ce';
  ctx.fill();
  ctx.clip();

  // Vertical terracotta & verdigris gores + copperplate contour hatching
  ctx.fillStyle = ochreRed;
  ctx.fillRect(-16, -80, 32, 125);
  ctx.fillStyle = VERDIGRIS;
  ctx.globalAlpha = 0.42;
  ctx.fillRect(22, -80, 32, 125);
  ctx.globalAlpha = 1;
  fillCopperplateHatch(ctx, { x: -55, y: -80, w: 110, h: 125 }, hatchStep * 1.15, 0, WARM_INK, 0.85);
  ctx.restore();

  // Envelope outline & rigging ropes
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(0, -76);
  ctx.bezierCurveTo(54, -76, 56, -8, 16, 40);
  ctx.lineTo(-16, 40);
  ctx.bezierCurveTo(-56, -8, -54, -76, 0, -76);
  ctx.closePath();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(-12, 40); ctx.lineTo(-10, 58);
  ctx.moveTo(12, 40); ctx.lineTo(10, 58);
  ctx.stroke();

  // Hatched wicker basket
  ctx.fillStyle = MUSTARD;
  ctx.fillRect(-14, 58, 28, 20);
  ctx.strokeRect(-14, 58, 28, 20);
  ctx.restore();
}

function drawPointingHandCutout(ctx, x, y, pivot, liftPx, hatchStep) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(pivot);

  const traceBack = () => {
    ctx.beginPath();
    ctx.roundRect(-108, -36, 178, 72, 16);
  };
  drawCutoutBase(ctx, traceBack, liftPx, CREAM_CARD);

  // Victorian cuff & pointing hand silhouette pointing LEFT toward celestial globe
  ctx.fillStyle = '#2d373b';
  ctx.fillRect(14, -22, 44, 44);
  ctx.strokeStyle = WARM_INK;
  ctx.lineWidth = 2.0;
  ctx.strokeRect(14, -22, 44, 44);

  // Engraved hand & extended index finger
  const traceHand = () => {
    ctx.beginPath();
    ctx.moveTo(14, -18);
    ctx.lineTo(-92, -16);
    ctx.quadraticCurveTo(-102, -10, -92, -3);
    ctx.lineTo(-32, -2);
    ctx.quadraticCurveTo(-40, 12, -26, 22);
    ctx.lineTo(14, 20);
    ctx.closePath();
  };
  ctx.save();
  traceHand();
  ctx.fillStyle = '#efe3cb';
  ctx.fill();
  ctx.clip();
  fillCopperplateHatch(ctx, { x: -102, y: 2, w: 120, h: 24 }, hatchStep * 1.1, -20, WARM_INK, 0.85);
  ctx.restore();
  traceHand();
  ctx.stroke();

  drawBrassPin(ctx, 36, 0, 5.5);
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let cachedPaper = null;
  let cachedKey = '';

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;

    if (!cachedPaper || cachedKey !== p.parchmentColor) {
      cachedPaper = buildParchmentPattern(ctx2d, p.parchmentColor);
      cachedKey = p.parchmentColor;
    }

    // 1. Warm parchment collage workbench ground
    ctx2d.fillStyle = cachedPaper ?? p.parchmentColor;
    ctx2d.fillRect(0, 0, W, H);

    const hatchStep = clamp(5.2 / p.hatchDensity, 2.5, 9.5);
    const lift = p.shadowLiftPx;

    // 2. Torn-edge flat colored construction paper swatches (6-color restrained backdrop!)
    if (st.swatchIn > 0.02) {
      ctx2d.save();
      ctx2d.globalAlpha = clamp(st.swatchIn, 0, 1);
      // Verdigris teal torn sheet on right-center backdrop
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, 505, 118, 490, 415, 21, 5.2), lift * 0.6, VERDIGRIS);
      // Terracotta ochre-red torn accent band behind lower-left telescope base
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, 96, 368, 390, 175, 43, 4.5), lift * 0.55, p.ochreRed);
      // Mustard yellow narrow archival tab at upper right
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, 935, 78, 255, 86, 67, 3.8), lift * 0.5, MUSTARD);
      ctx2d.restore();
    }

    // Subtle engraved celestial dotted arc connecting telescope -> celestial globe -> crescent moon
    if (st.globeIn > 0.35) {
      ctx2d.save();
      ctx2d.strokeStyle = WARM_INK;
      ctx2d.lineWidth = 1.6;
      ctx2d.setLineDash([6, 6]);
      ctx2d.beginPath();
      ctx2d.moveTo(395, 325);
      ctx2d.quadraticCurveTo(640, 170, 995, 240);
      ctx2d.stroke();
      ctx2d.restore();
    }

    // 3. Engraved Montgolfier Hot-Air Balloon (upper-left quadrant, below title strip!)
    if (st.balloonIn > 0.02) {
      const by = lerp(-120, 268, clamp(st.balloonIn, 0, 1)) + st.balloonBob;
      drawBalloonCutout(ctx2d, 172 + st.jitterX, by + st.jitterY, lift * 1.1, hatchStep, p.ochreRed);
    }

    // 4. Engraved Antique Brass Tripod Telescope (left-center!)
    if (st.telescopeIn > 0.02) {
      const tx = lerp(-180, 376, clamp(st.telescopeIn, 0, 1));
      drawTelescopeCutout(ctx2d, tx + st.jitterX, 412 + st.jitterY, st.telescopeTilt, lift, hatchStep);
    }

    // 5. Engraved Celestial Armillary Globe (center hero!)
    if (st.globeIn > 0.02) {
      const gy = lerp(H + 160, 342, clamp(st.globeIn, 0, 1));
      drawCelestialGlobeCutout(ctx2d, 725 + st.jitterX * 0.8, gy + st.jitterY * 0.8, st.globeSpin, lift * 1.15, hatchStep, p.ochreRed);
    }

    // 6. Engraved Crescent Moon Disc (upper-right!)
    if (st.moonIn > 0.02) {
      const mx = lerp(W + 140, 1068, clamp(st.moonIn, 0, 1));
      drawCrescentMoonCutout(ctx2d, mx + st.jitterX, 252 + st.jitterY, st.moonRock, lift * 0.95, hatchStep);
    }

    // 7. Engraved Victorian Pointing Hand Cutout (lower-right, hinged with brass pin!)
    if (st.handIn > 0.02) {
      const hx = lerp(W + 180, 1082, clamp(st.handIn, 0, 1));
      drawPointingHandCutout(ctx2d, hx + st.jitterX, 492 + st.jitterY, st.handPivot, lift * 1.1, hatchStep);
    }

    // 8. ALL TYPOGRAPHY ON PHYSICAL PAPER STRIPS (ZERO floating naked text!)
    // Top-left Title Paper Strip (y: 36..126, well above balloon & telescope!)
    const titleP = Math.max(st.titleStripIn, st.swatchIn * 0.85);
    if (titleP > 0.02) {
      const sx = 54;
      const sy = lerp(-110, 36, clamp(titleP, 0, 1));
      const sw = 515;
      const sh = 92;
      ctx2d.save();
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, sx, sy, sw, sh, 91, 2.4), lift * 0.85, CREAM_CARD);
      ctx2d.strokeStyle = p.ochreRed;
      ctx2d.lineWidth = 2.0;
      ctx2d.strokeRect(sx + 8, sy + 8, sw - 16, sh - 16);

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 42px "NotoSansSC", serif';
      ctx2d.fillStyle = WARM_INK;
      ctx2d.fillText('机械观星 · 铜版剪贴寓言', sx + 22, sy + 14);
      ctx2d.font = '500 16px "Barlow", serif';
      ctx2d.fillStyle = p.ochreRed;
      ctx2d.fillText('COPPERPLATE ETCHING COLLAGE  ·  STOP-MOTION ON TWOS', sx + 24, sy + 64);
      ctx2d.restore();
    }

    // Top-right Mustard Archival Specimen Label (inside mustard swatch area!)
    if (st.tagStripIn > 0.02) {
      const tx = 955;
      const ty = 94;
      const tw = 220;
      const th = 50;
      ctx2d.save();
      ctx2d.globalAlpha = clamp(st.tagStripIn, 0, 1);
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, tx, ty, tw, th, 131, 2.0), lift * 0.6, CREAM_CARD);
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.font = '700 18px "Barlow", monospace';
      ctx2d.fillStyle = WARM_INK;
      ctx2d.fillText('FIG. 04 · 100% CODE', tx + tw * 0.5, ty + th * 0.5 + 1);
      ctx2d.restore();
    }

    // Bottom-left Double-Stacked Collage Subtitle Strips (y: 598..684, clear of all cutouts!)
    if (st.subStripIn > 0.02) {
      const bx = 54;
      const by = 598;
      ctx2d.save();
      ctx2d.globalAlpha = clamp(st.subStripIn, 0, 1);
      // Upper dark ink paper strip
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, bx, by, 540, 44, 157, 2.0), lift * 0.7, WARM_INK);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'middle';
      ctx2d.font = '700 22px "NotoSansSC", serif';
      ctx2d.fillStyle = CREAM_CARD;
      ctx2d.fillText('铜版平行刻线 · 撕边白纸与高度双影', bx + 18, by + 23);

      // Lower light cream archival strip
      drawCutoutBase(ctx2d, () => traceDeckleRect(ctx2d, bx + 18, by + 48, 430, 34, 181, 1.8), lift * 0.5, CREAM_CARD);
      ctx2d.font = '500 15px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillStyle = WARM_INK;
      ctx2d.fillText('CUTOUT ETCHING COLLAGE  ·  24 FPS  ·  HOLD ON 2s', bx + 34, by + 66);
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

    const parchment = parseHexColor(p.parchmentColor, [232, 220, 196]);
    const ink = parseHexColor(WARM_INK, [28, 24, 21]);
    const ochre = parseHexColor(p.ochreRed, [182, 67, 50]);

    // Step 1: Copperplate parallel + cross-hatch engraving driven by luminance, hatchDensity & stepped cadence
    const pitch = clamp(Math.round(5 / p.hatchDensity), 2, 8);
    const phase = Math.floor(st.ts * 3 + st.stepIdx) % pitch;
    const lumShift = (st.globeSpin - 0.5) * 0.08;
    const hatched = new Uint8ClampedArray(rgba.length);

    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        const lum = clamp(rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]) + lumShift, 0, 1);
        const d1 = ((x + y + phase) % pitch) === 0;
        const d2 = (((x - y) % pitch + pitch) % pitch) === 0;
        let col = parchment;
        if (lum < 0.24) {
          col = ink;
        } else if (lum < 0.50 && (d1 || d2)) {
          col = ink;
        } else if (lum < 0.76 && d1) {
          col = (rgba[i] > rgba[i + 2] + 35) ? ochre : ink;
        }
        hatched[i] = col[0];
        hatched[i + 1] = col[1];
        hatched[i + 2] = col[2];
        hatched[i + 3] = rgba[i + 3];
      }
    }

    // Step 2: Crisp copperplate contour lines + parchment fiber vignette
    const edged = applySobelInkEdges(hatched, [w, h], {
      threshold: 0.24,
      ink: WARM_INK,
      strength: 0.72,
    });
    return applyPaperGrainVignette(edged, [w, h], {
      grain: 0.04,
      fiber: 0.05,
      vignette: clamp(p.shadowLiftPx / 60, 0.06, 0.34),
      warmth: 0.04,
      seed: 41,
      frame: st.steppedFrame,
      lockToPaper: true,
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
      cachedPaper = null;
    },
  };
}
