// bm/paper-puppet-chronicle comp implementation:
// 100% pure-code 10s film "纸偶史话 · 指南车迷途记" + cardstock cutout & height-shadow pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applyPosterizePalette, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const CREAM_EDGE = '#fbf6e9';
const INK_DARK = '#261e18';
const BRASS_GOLD = '#d9a441';
const BRASS_RING = '#7c5518';
const PARCHMENT_BG = '#efe3c8';
const WOOD_WARM = '#b97b42';
const WOOD_DARK = '#764821';

function drawBrassBrad(ctx, x, y, r = 5.5) {
  ctx.save();
  ctx.fillStyle = BRASS_RING;
  ctx.beginPath();
  ctx.arc(x + 1.2, y + 1.5, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = BRASS_GOLD;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = BRASS_RING;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath();
  ctx.arc(x - r * 0.28, y - r * 0.28, r * 0.28, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawCutoutShape(ctx, drawPath, fill, edgePx, shadowDist, shadowAlpha = 0.24) {
  ctx.save();
  ctx.translate(shadowDist * 0.7, shadowDist);
  ctx.fillStyle = `rgba(42, 28, 16, ${shadowAlpha})`;
  drawPath(ctx);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = CREAM_EDGE;
  ctx.lineWidth = edgePx * 2 + 2;
  drawPath(ctx);
  ctx.stroke();
  ctx.fillStyle = fill;
  drawPath(ctx);
  ctx.fill();
  ctx.strokeStyle = INK_DARK;
  ctx.lineWidth = 2.2;
  drawPath(ctx);
  ctx.stroke();
  ctx.restore();
}

function drawPaperMapBackdrop(ctx, W, H, st, p) {
  // Base warm parchment map table
  ctx.fillStyle = PARCHMENT_BG;
  ctx.fillRect(0, 0, W, H);

  // Subtle printed vintage map latitude/longitude dashed grid
  ctx.save();
  ctx.strokeStyle = 'rgba(116, 94, 68, 0.22)';
  ctx.lineWidth = 1.2;
  ctx.setLineDash([7, 7]);
  for (let x = 90; x < W; x += 120) {
    ctx.beginPath();
    ctx.moveTo(x, 42);
    ctx.lineTo(x, H - 32);
    ctx.stroke();
  }
  for (let y = 96; y < H - 30; y += 105) {
    ctx.beginPath();
    ctx.moveTo(32, y);
    ctx.lineTo(W - 32, y);
    ctx.stroke();
  }
  ctx.restore();

  // Subtle paper speckle dots (deterministic, locked to paper)
  ctx.save();
  for (let i = 0; i < 160; i++) {
    const px = hash1d(i, 101) * W;
    const py = hash1d(i + 200, 101) * H;
    const r = 0.8 + hash1d(i + 400, 101) * 1.8;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(130, 98, 62, 0.14)' : 'rgba(255, 250, 238, 0.26)';
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();

  // Compass rose printed in upper-left corner of map
  const crx = 112, cry = 132;
  ctx.save();
  ctx.translate(crx, cry);
  ctx.strokeStyle = 'rgba(66, 48, 34, 0.42)';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(0, 0, 38, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, 30, 0, TAU);
  ctx.stroke();
  for (let k = 0; k < 4; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 2);
    ctx.fillStyle = k === 2 ? p.accentColor : 'rgba(66, 48, 34, 0.55)';
    ctx.beginPath();
    ctx.moveTo(0, -34);
    ctx.lineTo(7, 0);
    ctx.lineTo(0, 7);
    ctx.lineTo(-7, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = p.accentColor;
  ctx.font = '700 18px "NotoSansSC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('南', 0, 52);
  ctx.fillStyle = 'rgba(66, 48, 34, 0.65)';
  ctx.font = '700 14px "NotoSansSC", sans-serif';
  ctx.fillText('北', 0, -50);
  ctx.restore();

  // Layered cutout hills in background
  const sd = 8 * p.shadowDepth;
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.moveTo(-20, 445);
    c.quadraticCurveTo(180, 295, 390, 372);
    c.quadraticCurveTo(580, 275, 810, 365);
    c.quadraticCurveTo(1040, 285, W + 20, 395);
    c.lineTo(W + 20, 500);
    c.lineTo(-20, 500);
    c.closePath();
  }, '#c7b88d', p.paperEdgePx, sd, 0.18);

  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.moveTo(-20, 485);
    c.quadraticCurveTo(260, 378, 520, 442);
    c.quadraticCurveTo(790, 368, 1060, 435);
    c.lineTo(W + 20, 448);
    c.lineTo(W + 20, 555);
    c.lineTo(-20, 555);
    c.closePath();
  }, '#b1a97f', p.paperEdgePx, sd * 0.85, 0.2);

  // Paper-cut ancient palace wall & gatehouse on the right horizon
  const px = 985, py = 266;
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.rect(px, py + 44, 240, 128);
  }, '#d4c2a1', p.paperEdgePx, sd * 0.9, 0.22);
  // Sweeping eaves roof
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.moveTo(px - 22, py + 48);
    c.quadraticCurveTo(px + 120, py - 14, px + 262, py + 48);
    c.lineTo(px + 236, py + 62);
    c.lineTo(px + 4, py + 62);
    c.closePath();
  }, '#53626e', p.paperEdgePx, sd * 0.8, 0.24);
  // Archway door
  ctx.fillStyle = '#4e3726';
  ctx.beginPath();
  ctx.arc(px + 120, py + 122, 34, Math.PI, 0);
  ctx.lineTo(px + 154, py + 172);
  ctx.lineTo(px + 86, py + 172);
  ctx.closePath();
  ctx.fill();

  // Suspended cutout clouds on thin theater strings
  const cloudDrift = Math.sin(st.tHeld * 0.9) * 18;
  const clouds = [
    [350 + cloudDrift, 124, 1.0],
    [680 - cloudDrift * 0.7, 108, 0.88],
  ];
  for (const [cx, cy, sc] of clouds) {
    ctx.strokeStyle = 'rgba(72, 54, 36, 0.45)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, cy - 12 * sc);
    ctx.stroke();
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.moveTo(cx - 52 * sc, cy + 16 * sc);
      c.quadraticCurveTo(cx - 60 * sc, cy - 8 * sc, cx - 34 * sc, cy - 12 * sc);
      c.quadraticCurveTo(cx - 24 * sc, cy - 38 * sc, cx + 4 * sc, cy - 34 * sc);
      c.quadraticCurveTo(cx + 28 * sc, cy - 32 * sc, cx + 34 * sc, cy - 12 * sc);
      c.quadraticCurveTo(cx + 60 * sc, cy - 8 * sc, cx + 52 * sc, cy + 16 * sc);
      c.closePath();
    }, '#f8f2e2', p.paperEdgePx * 0.8, sd * 1.15, 0.16);
    drawBrassBrad(ctx, cx, cy - 6 * sc, 4);
  }

  // Curved parchment road loop across the stage floor
  ctx.save();
  ctx.fillStyle = '#e5d4b0';
  ctx.beginPath();
  ctx.rect(0, 468, W, H - 468);
  ctx.fill();
  ctx.strokeStyle = '#9a7e56';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(0, 468);
  ctx.lineTo(W, 468);
  ctx.stroke();

  // Dashed winding chariot track on the stage floor
  ctx.strokeStyle = 'rgba(136, 72, 46, 0.42)';
  ctx.lineWidth = 3.2;
  ctx.setLineDash([12, 10]);
  ctx.beginPath();
  ctx.ellipse(655, 535, 225, 44, 0, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

/** Draw an expressive hinged paper-puppet character with brass brads, googly eyes & flapping jaw. */
function drawPaperPuppet(ctx, x, y, opts) {
  const {
    coatColor,
    hatStyle,
    facing = 1,
    hop = 0,
    armAngle = 0,
    jawFlap = 0,
    eyeLookX = 0,
    eyeLookY = 0,
    sweatDrop = false,
    edgePx = 4,
    shadowDepth = 0.85,
  } = opts;

  ctx.save();
  ctx.translate(x, y - hop);
  ctx.scale(facing, 1);

  const sd = (6 + hop * 0.45) * shadowDepth;

  // Ground shadow tightens when landed, widens when hopping
  ctx.save();
  ctx.translate(0, hop + 64);
  ctx.fillStyle = `rgba(42, 28, 16, ${clamp(0.28 - hop * 0.006, 0.1, 0.3)})`;
  ctx.beginPath();
  ctx.ellipse(0, 0, 42 + hop * 0.6, 11 + hop * 0.15, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Legs (hinged cutout)
  const legSwing = Math.sin(hop * 0.25) * 0.18;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(side * 14, 24);
    ctx.rotate(side * legSwing);
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.roundRect(-8, 0, 16, 38, 6);
    }, '#483b32', edgePx * 0.75, sd * 0.5, 0.2);
    ctx.restore();
  }

  // Robe / torso
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.moveTo(-28, -42);
    c.lineTo(28, -42);
    c.lineTo(38, 32);
    c.lineTo(-38, 32);
    c.closePath();
  }, coatColor, edgePx, sd, 0.22);

  // Waist sash & brass hip brads
  ctx.fillStyle = '#e7d2a2';
  ctx.fillRect(-31, 4, 62, 10);
  drawBrassBrad(ctx, -14, 24, 4.2);
  drawBrassBrad(ctx, 14, 24, 4.2);

  // Head upper cranium
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.arc(0, -74, 30, Math.PI * 0.92, Math.PI * 2.08);
    c.lineTo(28, -60);
    c.lineTo(-28, -60);
    c.closePath();
  }, '#f2d3b1', edgePx, sd * 0.9, 0.2);

  // Hinged flapping lower jaw!
  ctx.save();
  ctx.translate(-12, -59);
  ctx.rotate(jawFlap * 0.38);
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.roundRect(-14, -3, 48, 22, 8);
  }, '#eac59e', edgePx * 0.7, sd * 0.5, 0.16);
  // Goofy paper mouth / beard line
  ctx.fillStyle = '#752924';
  ctx.beginPath();
  ctx.ellipse(14, 6, 10, 4 + jawFlap * 5, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
  drawBrassBrad(ctx, -12, -59, 4);

  // Expressive googly eyes
  for (const ex of [-4, 15]) {
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = INK_DARK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(ex, -77, 8.5, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = INK_DARK;
    ctx.beginPath();
    ctx.arc(ex + 2 + eyeLookX * 3.5, -77 + eyeLookY * 3, 3.6, 0, TAU);
    ctx.fill();
  }

  // Hat (Inventor scholar cap vs Charioteer conical straw/cloth cap)
  if (hatStyle === 'inventor') {
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.roundRect(-24, -124, 48, 28, 6);
      c.rect(-40, -104, 80, 10);
    }, '#2d3748', edgePx * 0.85, sd * 0.7, 0.2);
    // Scholar side-wings
    ctx.fillStyle = '#2d3748';
    ctx.strokeStyle = INK_DARK;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(-44, -104, 16, 6, -0.15, 0, TAU);
    ctx.ellipse(44, -104, 16, 6, 0.15, 0, TAU);
    ctx.fill();
    ctx.stroke();
  } else {
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.moveTo(-42, -94);
      c.quadraticCurveTo(0, -132, 42, -94);
      c.closePath();
    }, '#c49449', edgePx * 0.85, sd * 0.7, 0.2);
  }

  // Comical cutout sweat drop for bewildered charioteer
  if (sweatDrop) {
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.moveTo(-38, -96);
      c.quadraticCurveTo(-48, -74, -38, -70);
      c.quadraticCurveTo(-28, -74, -38, -96);
      c.closePath();
    }, '#6ec1e4', 2.5, 3, 0.16);
  }

  // Hinged front gesturing arm with brass shoulder brad
  ctx.save();
  ctx.translate(16, -28);
  ctx.rotate(armAngle);
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.roundRect(-8, -8, 52, 18, 8);
  }, coatColor, edgePx * 0.8, sd * 0.75, 0.2);
  ctx.fillStyle = '#f2d3b1';
  ctx.strokeStyle = INK_DARK;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(46, 1, 9, 0, TAU);
  ctx.fill();
  ctx.stroke();
  drawBrassBrad(ctx, 0, 0, 5);
  ctx.restore();

  ctx.restore();
}

/** Draw the Wooden South-Pointing Chariot whose compass pointer stubbornly points SOUTH! */
function drawSouthPointingChariot(ctx, cx, cy, cartAngleRad, pointerWorldAngle, p) {
  const sd = 8 * p.shadowDepth;
  ctx.save();
  ctx.translate(cx, cy);

  // Ground shadow under chariot
  ctx.fillStyle = 'rgba(42, 28, 16, 0.24)';
  ctx.beginPath();
  ctx.ellipse(0, 62, 92, 18, 0, 0, TAU);
  ctx.fill();

  // Horizontal perspective flip/wobble as cart spins around
  const dirScale = Math.cos(cartAngleRad);
  const visualFlip = Math.abs(dirScale) < 0.22 ? (dirScale >= 0 ? 0.22 : -0.22) : dirScale;
  const wheelSpin = cartAngleRad * 2.2;

  ctx.save();
  ctx.scale(visualFlip, 1);

  // Wooden carriage body
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.roundRect(-72, -32, 144, 62, 8);
  }, WOOD_WARM, p.paperEdgePx, sd, 0.22);

  // Decorative wooden railing & differential gear box window
  ctx.fillStyle = WOOD_DARK;
  ctx.fillRect(-58, -20, 116, 36);
  // Visible spinning brass differential gears inside!
  for (const [gx, gy, gr, dir] of [[-22, -2, 14, 1], [8, -2, 14, -1], [34, -2, 11, 1]]) {
    ctx.save();
    ctx.translate(gx, gy);
    ctx.rotate(wheelSpin * dir);
    ctx.fillStyle = BRASS_GOLD;
    ctx.strokeStyle = INK_DARK;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a0 = (k / 8) * TAU;
      const a1 = ((k + 0.4) / 8) * TAU;
      ctx.lineTo(Math.cos(a0) * gr, Math.sin(a0) * gr);
      ctx.lineTo(Math.cos(a1) * (gr - 4), Math.sin(a1) * (gr - 4));
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Pull shafts
  ctx.strokeStyle = WOOD_DARK;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(70, 6);
  ctx.lineTo(118, 12);
  ctx.stroke();

  // Two wooden spoked wheels with brass hub brads
  for (const wx of [-46, 46]) {
    ctx.save();
    ctx.translate(wx, 34);
    ctx.rotate(wheelSpin);
    drawCutoutShape(ctx, (c) => {
      c.beginPath();
      c.arc(0, 0, 30, 0, TAU);
    }, '#8e5a2b', p.paperEdgePx * 0.75, sd * 0.6, 0.2);
    ctx.fillStyle = PARCHMENT_BG;
    ctx.beginPath();
    ctx.arc(0, 0, 21, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = WOOD_DARK;
    ctx.lineWidth = 3;
    for (let s = 0; s < 6; s++) {
      const a = (s / 6) * TAU;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * 22, Math.sin(a) * 22);
      ctx.stroke();
    }
    drawBrassBrad(ctx, 0, 0, 6);
    ctx.restore();
  }

  ctx.restore();

  // Top pedestal & stubborn South-Pointing Jade/Wood Pointer (NEVER flips with cart!)
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.rect(-14, -76, 28, 46);
  }, '#9c6430', p.paperEdgePx * 0.7, sd * 0.7, 0.2);

  ctx.save();
  ctx.translate(0, -82);
  ctx.rotate(pointerWorldAngle);
  // Little wooden sage figurine pointing straight right-south with bold red arrow!
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.arc(0, -24, 15, 0, TAU);
    c.roundRect(-14, -10, 28, 28, 6);
  }, '#d8ae62', p.paperEdgePx * 0.75, sd * 0.7, 0.2);
  // Extended pointing arm & crimson arrow badge
  drawCutoutShape(ctx, (c) => {
    c.beginPath();
    c.moveTo(6, -6);
    c.lineTo(66, -6);
    c.lineTo(66, -16);
    c.lineTo(94, 2);
    c.lineTo(66, 20);
    c.lineTo(66, 10);
    c.lineTo(6, 10);
    c.closePath();
  }, p.accentColor, p.paperEdgePx * 0.7, sd * 0.75, 0.22);
  ctx.fillStyle = CREAM_EDGE;
  ctx.font = '700 16px "NotoSansSC", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('南', 42, 2);
  drawBrassBrad(ctx, 0, 2, 4.5);
  ctx.restore();

  ctx.restore();
}

function drawSpeechBubble(ctx, x, y, text, tailDx, tailDy, alpha, accentColor) {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.font = '700 28px "NotoSansSC", sans-serif';
  const tw = ctx.measureText(text).width;
  const bw = tw + 46;
  const bh = 58;
  const bx = x - bw * 0.5;
  const by = y - bh * 0.5;

  // Hard paper shadow
  ctx.fillStyle = 'rgba(38, 30, 24, 0.22)';
  ctx.beginPath();
  ctx.roundRect(bx + 6, by + 7, bw, bh, 18);
  ctx.fill();

  // Bubble body + tail
  ctx.fillStyle = CREAM_EDGE;
  ctx.strokeStyle = INK_DARK;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, 18);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x - 10, by + bh - 1);
  ctx.lineTo(x + tailDx, by + bh + tailDy);
  ctx.lineTo(x + 12, by + bh - 1);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = accentColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 1);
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
    drawPaperMapBackdrop(ctx2d, W, H, st, p);

    // Chariot position & kinematics
    const chariotBaseX = lerp(640, 685, st.settleP);
    const chariotX = chariotBaseX + st.cartOrbitX * (1 - st.settleP);
    const chariotY = 478 + st.cartOrbitY * (1 - st.settleP);

    // Inventor puppet on the left
    const invX = lerp(-90, 245, st.inventorEnter);
    const invArm = st.act1Bubble > 0.2 ? -0.55 + Math.sin(st.puppetStep * 0.9) * 0.28 : -0.35;
    drawPaperPuppet(ctx2d, invX, 494, {
      coatColor: p.primaryColor,
      hatStyle: 'inventor',
      facing: 1,
      hop: st.inventorHop,
      armAngle: invArm,
      jawFlap: st.jawFlapInventor,
      eyeLookX: 0.7,
      eyeLookY: -0.1,
      edgePx: p.paperEdgePx,
      shadowDepth: p.shadowDepth,
    });

    // South-pointing chariot center-stage
    drawSouthPointingChariot(ctx2d, chariotX, chariotY, st.cartAngleRad, st.pointerWorldAngle, p);

    // Charioteer puppet on the right (enters & reacts during Act 2 & Act 3)
    const charEnter = smoothstep(2.2, 3.3, st.tHeld);
    if (charEnter > 0.02) {
      const charX = lerp(W + 100, 1020, charEnter);
      const charArm = st.act2Bubble > 0.2 ? -0.9 + Math.sin(st.puppetStep * 1.1) * 0.35 : -0.5;
      drawPaperPuppet(ctx2d, charX, 496, {
        coatColor: p.secondaryColor,
        hatStyle: 'charioteer',
        facing: -1,
        hop: st.charioteerHop,
        armAngle: charArm,
        jawFlap: st.jawFlapCharioteer,
        eyeLookX: -0.7,
        eyeLookY: Math.sin(st.puppetStep * 0.8) * 0.5,
        sweatDrop: st.t > 3.8,
        edgePx: p.paperEdgePx,
        shadowDepth: p.shadowDepth,
      });
    }

    // Act 3 Red Map Pin anchoring the chariot's arrival on the map
    if (st.pinDrop > 0.02) {
      const pinY = lerp(240, 412, st.pinDrop);
      ctx2d.save();
      ctx2d.translate(822, pinY);
      ctx2d.strokeStyle = '#5c544b';
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.moveTo(0, 0);
      ctx2d.lineTo(0, 44);
      ctx2d.stroke();
      ctx2d.fillStyle = p.accentColor;
      ctx2d.strokeStyle = INK_DARK;
      ctx2d.lineWidth = 2.5;
      ctx2d.beginPath();
      ctx2d.arc(0, 0, 16, 0, TAU);
      ctx2d.fill();
      ctx2d.stroke();
      ctx2d.fillStyle = '#ffdbd6';
      ctx2d.beginPath();
      ctx2d.arc(-5, -5, 4.5, 0, TAU);
      ctx2d.fill();
      ctx2d.restore();
    }

    // Comical speech bubbles (at most ONE on screen at a time, crisp & clear of faces!)
    drawSpeechBubble(ctx2d, 315, 245, '指南车! 必指正南!', -35, 38, st.act1Bubble, p.accentColor);
    drawSpeechBubble(ctx2d, 875, 228, '拐弯了... 怎么还指着南?!', 45, 40, st.act2Bubble, p.accentColor);

    // Paper theater top scalloped curtain valance
    const valanceY = lerp(-75, 0, st.stageLift);
    ctx2d.save();
    ctx2d.translate(0, valanceY);
    ctx2d.fillStyle = 'rgba(38, 22, 16, 0.25)';
    ctx2d.fillRect(0, 0, W, 56);
    ctx2d.fillStyle = '#7e2a23';
    ctx2d.fillRect(0, 0, W, 44);
    ctx2d.fillStyle = '#99332a';
    for (let sx = 0; sx < W + 80; sx += 80) {
      ctx2d.beginPath();
      ctx2d.arc(sx + 40, 42, 42, 0, Math.PI);
      ctx2d.fill();
      ctx2d.strokeStyle = BRASS_GOLD;
      ctx2d.lineWidth = 3;
      ctx2d.stroke();
    }
    ctx2d.restore();

    // Act 3 Bottom cardstock ink-framed title plaque (clear safe zone below puppet feet!)
    if (st.bannerIn > 0.02) {
      const bw = 720, bh = 88;
      const bx = Math.round((W - bw) * 0.5);
      const by = Math.round(lerp(H + 20, H - bh - 22, st.bannerIn));
      ctx2d.save();
      ctx2d.fillStyle = 'rgba(38, 30, 24, 0.28)';
      ctx2d.fillRect(bx + 7, by + 7, bw, bh);
      ctx2d.fillStyle = '#f8f0d8';
      ctx2d.fillRect(bx, by, bw, bh);
      ctx2d.strokeStyle = INK_DARK;
      ctx2d.lineWidth = 3.5;
      ctx2d.strokeRect(bx, by, bw, bh);
      ctx2d.fillStyle = p.accentColor;
      ctx2d.fillRect(bx, by, 12, bh);

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = INK_DARK;
      ctx2d.font = '700 34px "NotoSansSC", sans-serif';
      ctx2d.fillText('纸偶史话 · 指南车迷途记', bx + 30, by + 11);
      ctx2d.fillStyle = '#5a4a3a';
      ctx2d.font = '600 15px "Barlow", sans-serif';
      ctx2d.fillText(`PAPER PUPPET CHRONICLE  ·  1-ON-${p.puppetHoldFrames} CUTOUT STAGE  ·  24 FPS`, bx + 32, by + 56);

      // Stamped red seal on right side of banner
      if (st.sealStamp > 0.05) {
        ctx2d.save();
        ctx2d.translate(bx + bw - 48, by + bh * 0.5);
        ctx2d.scale(st.sealStamp, st.sealStamp);
        ctx2d.rotate(-0.08);
        ctx2d.fillStyle = p.accentColor;
        ctx2d.fillRect(-22, -22, 44, 44);
        ctx2d.strokeStyle = CREAM_EDGE;
        ctx2d.lineWidth = 2;
        ctx2d.strokeRect(-18, -18, 36, 36);
        ctx2d.fillStyle = CREAM_EDGE;
        ctx2d.font = '400 26px "MaShanZheng", "NotoSansSC", sans-serif';
        ctx2d.textAlign = 'center';
        ctx2d.textBaseline = 'middle';
        ctx2d.fillText('南', 0, 1);
        ctx2d.restore();
      }
      ctx2d.restore();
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

    // 1. Posterize toward warm printed paper-cutout palette
    const pal = [PARCHMENT_BG, CREAM_EDGE, INK_DARK, p.primaryColor, p.secondaryColor, p.accentColor, '#d4b47c'];
    const poster = applyPosterizePalette(rgba, [w, h], { palette: pal, strength: 0.78 });

    // 2. Cold-pressed paper grain & subtle warm vignette
    const grained = applyPaperGrainVignette(poster, [w, h], {
      grain: 0.06,
      fiber: 0.05,
      vignette: 0.16,
      warmth: 0.05,
      seed: 409,
      frame: st.puppetStep,
      lockToPaper: false,
    });

    // 3. Cutout white paper rim + height-shifted drop shadow on high-contrast silhouette edges
    const out = new Uint8ClampedArray(grained);
    const edgeShift = Math.max(1, Math.round(p.shadowDepth * 2));
    const cream = parseHexColor(CREAM_EDGE, [251, 246, 233]);
    const stepShift = (st.puppetStep % 3) - 1;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = (y * w + x) * 4;
        const lC = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        const iL = (y * w + Math.max(0, x - edgeShift)) * 4;
        const iU = (Math.max(0, y - edgeShift) * w + x) * 4;
        const lL = rgbLuma(rgba[iL], rgba[iL + 1], rgba[iL + 2]);
        const lU = rgbLuma(rgba[iU], rgba[iU + 1], rgba[iU + 2]);
        const grad = Math.abs(lC - lL) + Math.abs(lC - lU);
        const tooth = paperGrain(x + stepShift, y, { scale: 0.18, seed: 73 }) * 6;
        if (grad > 0.28) {
          // Cream paper cutout border highlight
          out[i] = clamp(Math.round(lerp(grained[i], cream[0], 0.65) + tooth), 0, 255);
          out[i + 1] = clamp(Math.round(lerp(grained[i + 1], cream[1], 0.65) + tooth), 0, 255);
          out[i + 2] = clamp(Math.round(lerp(grained[i + 2], cream[2], 0.65) + tooth), 0, 255);
        } else if (lL < 0.35 && lC > 0.55) {
          // Cast cutout shadow to lower-right
          const dim = clamp(1 - 0.24 * p.shadowDepth, 0.55, 0.95);
          out[i] = Math.round(grained[i] * dim);
          out[i + 1] = Math.round(grained[i + 1] * dim);
          out[i + 2] = Math.round(grained[i + 2] * dim);
        } else if (hash2d(x, y, 811 + st.puppetStep * 17) < 0.015) {
          out[i] = clamp(out[i] + Math.round(tooth), 0, 255);
        }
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
