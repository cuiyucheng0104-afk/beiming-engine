// bm/curve-stick-figure comp implementation:
// 10s pure-code 60fps film "杠杆原理 · 支点与力矩实验" + pure-JS paper-ink accent filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const INK = '#1d1f24';
const WARM_GRAY = '#9e998e';
const LIGHT_GRAY = '#cbc6ba';

function drawQuadLimb(ctx, p0, ctrl, p1, color, width) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(p0[0], p0[1]);
  ctx.quadraticCurveTo(ctrl[0], ctrl[1], p1[0], p1[1]);
  ctx.stroke();
  ctx.restore();
}

/** Draw an expressive equal-weight Bezier-curve stick figure with articulated joints. */
function drawStickFigure(ctx, opts) {
  const {
    footX, footY, scale = 1, lean = 0, squashY = 1,
    leftHand, rightHand, headAccent = false, accentColor = '#e04826',
    paperTint = '#f6f2e8', strokeW = 3.8, stride = 0,
  } = opts;
  const h = 112 * scale * squashY;
  const hipX = footX + lean * 18;
  const hipY = footY - h * 0.48;
  const shX = hipX + lean * 24;
  const shY = hipY - h * 0.38;
  const headR = 14.5 * scale;
  const headX = shX + lean * 8;
  const headY = shY - headR - 7 * scale;

  const lFoot = [footX - 18 * scale - stride * 12, footY];
  const rFoot = [footX + 18 * scale + stride * 12, footY];
  const lKnee = [lerp(hipX, lFoot[0], 0.52) - 9 * scale, lerp(hipY, lFoot[1], 0.5) - 6];
  const rKnee = [lerp(hipX, rFoot[0], 0.52) + 11 * scale, lerp(hipY, rFoot[1], 0.5) - 4];

  // Legs (smooth quadratic Bezier curves through knee control points)
  drawQuadLimb(ctx, [hipX, hipY], lKnee, lFoot, INK, strokeW);
  drawQuadLimb(ctx, [hipX, hipY], rKnee, rFoot, INK, strokeW);

  // Spine (gentle curve)
  const spineCtrl = [lerp(hipX, shX, 0.5) - lean * 10, lerp(hipY, shY, 0.5)];
  drawQuadLimb(ctx, [hipX, hipY], spineCtrl, [shX, shY], INK, strokeW);

  // Arms (optional external hand targets for pushing beam or handshake)
  if (leftHand) {
    const lElbow = [lerp(shX, leftHand[0], 0.48) - 10, lerp(shY, leftHand[1], 0.52) + 14];
    drawQuadLimb(ctx, [shX, shY], lElbow, leftHand, INK, strokeW);
  }
  if (rightHand) {
    const rElbow = [lerp(shX, rightHand[0], 0.48) + 10, lerp(shY, rightHand[1], 0.52) + 14];
    drawQuadLimb(ctx, [shX, shY], rElbow, rightHand, INK, strokeW);
  }

  // Head circle: solid accent fill for hero figure, paper-white + ink ring for companion
  ctx.save();
  ctx.beginPath();
  ctx.arc(headX, headY, headR, 0, TAU);
  ctx.fillStyle = headAccent ? accentColor : paperTint;
  ctx.fill();
  ctx.strokeStyle = headAccent ? accentColor : INK;
  ctx.lineWidth = strokeW;
  ctx.stroke();
  ctx.restore();

  return { shoulder: [shX, shY], hip: [hipX, hipY], head: [headX, headY] };
}

function drawForceArrow(ctx, x0, y0, x1, y1, color, label, sub, pop) {
  if (pop <= 0.02) return;
  const s = clamp(pop, 0, 1.15);
  const ex = lerp(x0, x1, Math.min(1, s));
  const ey = lerp(y0, y1, Math.min(1, s));
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  const ang = Math.atan2(ey - y0, ex - x0);
  const hl = 15 * Math.min(1, s);
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(ex - Math.cos(ang - 0.45) * hl, ey - Math.sin(ang - 0.45) * hl);
  ctx.lineTo(ex - Math.cos(ang + 0.45) * hl, ey - Math.sin(ang + 0.45) * hl);
  ctx.closePath();
  ctx.fill();

  if (s > 0.45) {
    const lx = x0 + 18;
    const ly = lerp(y0, y1, 0.45);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 22px "Barlow", "NotoSansSC", sans-serif';
    ctx.fillText(label, lx, ly - 10);
    ctx.font = '500 14px "NotoSansSC", "Barlow", sans-serif';
    ctx.fillStyle = WARM_GRAY;
    ctx.fillText(sub, lx, ly + 12);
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
    const sw = p.strokeWeight;
    const acc = p.accentColor;

    // 1. Clean warm matte paper ground (zero vignette, zero drop shadow)
    ctx2d.fillStyle = p.paperTint;
    ctx2d.fillRect(0, 0, W, H);

    const baseY = Math.round(H * 0.78);
    const beamLeftX = Math.round(W * 0.25);
    const beamRightX = Math.round(W * 0.84);
    const fulcX = Math.round(W * st.fulcrumXNorm);
    const fulcTopY = baseY - 62;

    // 2. Top-left aligned crisp sans-serif header (zero overlap with action stage)
    if (st.introP > 0.02) {
      ctx2d.save();
      ctx2d.globalAlpha = st.introP;
      const hx = 64, hy = 38 + (1 - st.introP) * 14;
      ctx2d.fillStyle = acc;
      ctx2d.fillRect(hx, hy + 4, 5, 68);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '600 13px "Barlow", sans-serif';
      ctx2d.fillStyle = WARM_GRAY;
      ctx2d.fillText('MECHANICS LAB  ·  60 FPS DAMPED SPRING RIG', hx + 18, hy + 2);
      ctx2d.font = '700 36px "NotoSansSC", sans-serif';
      ctx2d.fillStyle = INK;
      ctx2d.fillText('杠杆原理 · 支点与力矩实验', hx + 18, hy + 22);
      ctx2d.restore();
    }

    // 3. System baseline + scale ruler ticks for L1 and L2
    ctx2d.save();
    ctx2d.strokeStyle = LIGHT_GRAY;
    ctx2d.lineWidth = 2.4;
    ctx2d.beginPath();
    ctx2d.moveTo(64, baseY);
    ctx2d.lineTo(W - 64, baseY);
    ctx2d.stroke();

    // Scale ticks along baseline
    for (let tx = beamLeftX; tx <= beamRightX; tx += 36) {
      ctx2d.beginPath();
      ctx2d.moveTo(tx, baseY);
      ctx2d.lineTo(tx, baseY + 8);
      ctx2d.stroke();
    }

    // Arm length bracket dimensions below baseline: L1 (left) and L2 (right)
    const dimY = baseY + 36;
    ctx2d.strokeStyle = acc;
    ctx2d.lineWidth = 2.2;
    ctx2d.beginPath();
    ctx2d.moveTo(beamLeftX, dimY - 6);
    ctx2d.lineTo(beamLeftX, dimY + 6);
    ctx2d.moveTo(beamLeftX, dimY);
    ctx2d.lineTo(fulcX - 4, dimY);
    ctx2d.moveTo(fulcX - 4, dimY - 6);
    ctx2d.lineTo(fulcX - 4, dimY + 6);
    ctx2d.stroke();

    ctx2d.strokeStyle = WARM_GRAY;
    ctx2d.beginPath();
    ctx2d.moveTo(fulcX + 4, dimY - 6);
    ctx2d.lineTo(fulcX + 4, dimY + 6);
    ctx2d.moveTo(fulcX + 4, dimY);
    ctx2d.lineTo(beamRightX, dimY);
    ctx2d.moveTo(beamRightX, dimY - 6);
    ctx2d.lineTo(beamRightX, dimY + 6);
    ctx2d.stroke();

    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'top';
    ctx2d.font = '700 17px "Barlow", "NotoSansSC", sans-serif';
    ctx2d.fillStyle = acc;
    ctx2d.fillText(`动力臂 L₁ = ${st.ratioVal.toFixed(1)} m`, (beamLeftX + fulcX) * 0.5, dimY + 10);
    ctx2d.fillStyle = INK;
    ctx2d.fillText('阻力臂 L₂ = 1.0 m', (fulcX + beamRightX) * 0.5, dimY + 10);
    ctx2d.restore();

    // 4. Triangular Fulcrum Wedge (slides along baseline in Act 2)
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.moveTo(fulcX, fulcTopY);
    ctx2d.lineTo(fulcX - 36, baseY);
    ctx2d.lineTo(fulcX + 36, baseY);
    ctx2d.closePath();
    ctx2d.fillStyle = p.paperTint;
    ctx2d.fill();
    ctx2d.strokeStyle = INK;
    ctx2d.lineWidth = sw;
    ctx2d.lineJoin = 'round';
    ctx2d.stroke();
    // Accent pivot pin
    ctx2d.fillStyle = acc;
    ctx2d.beginPath();
    ctx2d.arc(fulcX, fulcTopY, 6, 0, TAU);
    ctx2d.fill();
    ctx2d.restore();

    // 5. Pivoting Lever Beam + Faceted Boulder
    const ang = st.beamAngle;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const lenLeft = fulcX - beamLeftX;
    const lenRight = beamRightX - fulcX;
    const leftEnd = [fulcX - ca * lenLeft, fulcTopY - sa * lenLeft];
    const rightEnd = [fulcX + ca * lenRight, fulcTopY + sa * lenRight];

    ctx2d.save();
    ctx2d.strokeStyle = INK;
    ctx2d.lineWidth = sw * 1.9;
    ctx2d.lineCap = 'round';
    ctx2d.beginPath();
    ctx2d.moveTo(leftEnd[0], leftEnd[1]);
    ctx2d.lineTo(rightEnd[0], rightEnd[1]);
    ctx2d.stroke();
    // Accent highlight along power arm L1
    ctx2d.strokeStyle = acc;
    ctx2d.lineWidth = sw * 0.85;
    ctx2d.beginPath();
    ctx2d.moveTo(leftEnd[0], leftEnd[1]);
    ctx2d.lineTo(fulcX, fulcTopY);
    ctx2d.stroke();
    ctx2d.restore();

    // Giant Boulder sitting on right end of beam
    const bCx = rightEnd[0] - 8 + sa * 54;
    const bCy = rightEnd[1] - ca * 54;
    ctx2d.save();
    ctx2d.translate(bCx, bCy);
    ctx2d.rotate(ang);
    ctx2d.beginPath();
    ctx2d.moveTo(-48, 46);
    ctx2d.lineTo(-56, 8);
    ctx2d.lineTo(-34, -40);
    ctx2d.lineTo(14, -48);
    ctx2d.lineTo(52, -16);
    ctx2d.lineTo(50, 38);
    ctx2d.lineTo(24, 50);
    ctx2d.closePath();
    ctx2d.fillStyle = '#e7e2d6';
    ctx2d.fill();
    ctx2d.strokeStyle = INK;
    ctx2d.lineWidth = sw;
    ctx2d.lineJoin = 'round';
    ctx2d.stroke();
    // Boulder mass stamp
    ctx2d.fillStyle = INK;
    ctx2d.font = '700 20px "Barlow", sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText('120 kg', 0, 2);
    ctx2d.restore();

    // 6. Hero Curve Stick Figure (accent red-orange head) pressing down on left arm
    const heroX = lerp(beamLeftX - 90, beamLeftX + 12, st.introP);
    const pressHand = [leftEnd[0] + 10, leftEnd[1] - 4];
    const heroLean = lerp(0.15, 0.42, clamp(st.attempt1 + st.liftAmt * 0.85, 0, 1));
    const heroLeftHand = st.handshakeP > 0.05
      ? null
      : [heroX - 34, baseY - 82 + st.breath];

    const heroRig = drawStickFigure(ctx2d, {
      footX: heroX,
      footY: baseY,
      scale: 1.04,
      lean: heroLean,
      squashY: st.squashY,
      leftHand: heroLeftHand,
      rightHand: pressHand,
      headAccent: true,
      accentColor: acc,
      paperTint: p.paperTint,
      strokeW: sw,
      stride: Math.sin(st.introP * Math.PI * 3) * (1 - st.introP),
    });

    // 7. Companion Stick Figure & Tangent-Continuous Handshake Curve (Act 3)
    if (st.helperEnter > 0.02) {
      const compX = lerp(64, heroX - 108, st.helperEnter);
      const compRig = drawStickFigure(ctx2d, {
        footX: compX,
        footY: baseY,
        scale: 0.96,
        lean: 0.08,
        squashY: 1,
        leftHand: [compX - 30, baseY - 76 - st.breath],
        rightHand: null,
        headAccent: false,
        accentColor: acc,
        paperTint: p.paperTint,
        strokeW: sw,
        stride: Math.sin(st.helperEnter * Math.PI * 2) * (1 - st.helperEnter),
      });

      // Tangent-continuous S/U handshake hose from companion shoulder -> handshake point -> hero shoulder
      const hsX = lerp(compRig.shoulder[0], heroRig.shoulder[0], 0.5);
      const hsY = lerp(compRig.shoulder[1], heroRig.shoulder[1], 0.5) + 28 * st.handshakeP;
      const tang = 24;
      drawQuadLimb(ctx2d, compRig.shoulder, [hsX - tang, hsY], [hsX, hsY], INK, sw);
      drawQuadLimb(ctx2d, [hsX, hsY], [hsX + tang, hsY], heroRig.shoulder, acc, sw);

      // Signal pulse traveling across connected arms
      if (st.signalPulse > 0.01 && st.signalPulse < 0.99) {
        const u = st.signalPulse;
        const px = lerp(heroRig.shoulder[0], compRig.shoulder[0], u);
        const py = lerp(heroRig.shoulder[1], compRig.shoulder[1], u) + Math.sin(u * Math.PI) * 24;
        ctx2d.save();
        ctx2d.fillStyle = acc;
        ctx2d.beginPath();
        ctx2d.arc(px, py, 6.5, 0, TAU);
        ctx2d.fill();
        ctx2d.restore();
      }
    }

    // 8. Dynamic Force Vectors (F1 down on power arm in open sky, F2 up beside boulder)
    drawForceArrow(ctx2d, leftEnd[0] + 92, leftEnd[1] - 138, leftEnd[0] + 92, leftEnd[1] - 34, acc, 'F₁ = 400 N', '施力向下', st.forcePop);
    drawForceArrow(ctx2d, rightEnd[0] + 58, rightEnd[1] + 24, rightEnd[0] + 58, rightEnd[1] - 96, INK, 'F₂ = 1200 N', '举起巨石', st.forcePop);

    // 9. Hero Equation Callout Plaque (top-right open sky, zero overlap)
    if (st.formulaPop > 0.02) {
      const s = clamp(st.formulaPop, 0, 1.08);
      const cx = W - 265, cy = 114;
      ctx2d.save();
      ctx2d.translate(cx, cy);
      ctx2d.scale(s, s);
      const bw = 392, bh = 116;
      ctx2d.fillStyle = p.paperTint;
      ctx2d.fillRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx2d.strokeStyle = INK;
      ctx2d.lineWidth = 2.6;
      ctx2d.strokeRect(-bw * 0.5, -bh * 0.5, bw, bh);
      ctx2d.fillStyle = acc;
      ctx2d.fillRect(-bw * 0.5, -bh * 0.5, bw, 6);

      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillStyle = INK;
      ctx2d.font = '700 34px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillText('F₁ · L₁  =  F₂ · L₂', 0, -14);
      ctx2d.fillStyle = acc;
      ctx2d.font = '700 17px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.fillText('400 N × 3.0 m  =  1200 N × 1.0 m  ·  3× 省力', 0, 28);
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
    const paperRgb = parseHexColor(p.paperTint, [246, 242, 232]);
    const accRgb = parseHexColor(p.accentColor, [224, 72, 38]);
    const inkRgb = [29, 31, 36];

    const edges = applySobelInkEdges(rgba, [w, h], {
      threshold: clamp(0.24 - p.strokeWeight * 0.025, 0.08, 0.24),
      ink: inkRgb,
      paper: paperRgb,
      strength: 0.92,
    });
    const out = applyPaperGrainVignette(edges, [w, h], {
      grain: 0.018,
      fiber: 0.012,
      vignette: 0.0,
      warmth: 0.02,
      seed: 60,
      lockToPaper: true,
    });

    // Preserve/map saturated accent regions & draw dynamic spring-driven fulcrum baseline indicator
    const fulcPx = Math.round(st.fulcrumXNorm * (w - 1));
    const basePy = Math.round(h * 0.78);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        if (mx > 40 && (mx - mn) / mx > 0.45 && r > b * 1.25 && rgbLuma(r, g, b) > 0.18) {
          out[i] = accRgb[0];
          out[i + 1] = accRgb[1];
          out[i + 2] = accRgb[2];
        }
        if (y === basePy && x <= fulcPx) {
          out[i] = accRgb[0];
          out[i + 1] = accRgb[1];
          out[i + 2] = accRgb[2];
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
    dispose() {
      applied = false;
      lastState = null;
    },
  };
}
