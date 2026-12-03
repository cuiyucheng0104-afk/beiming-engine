// bm/cad-cutaway-lines comp implementation:
// 10s pure-code film "涡扇核心 · 工程线稿剖面" + pure-JS 3-tier technical linework & cutaway hatch filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { projectIsometric } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const INK_T1 = '#191c22'; // Tier 1 outer silhouette
const INK_T2 = '#2e3440'; // Tier 2 component occlusion
const INK_T3 = '#6c7482'; // Tier 3 crease / hidden dashed / hatch
const GRID_LINE = 'rgba(130, 138, 150, 0.16)';
const GRID_CROSS = 'rgba(100, 108, 122, 0.34)';

function proj(pt, cx, cy, scale) {
  return projectIsometric(pt, { cx, cy, scale, pitchDeg: 24, yawDeg: -34 });
}

function drawRingArc(ctx, xPos, radius, aStart, aEnd, steps, cx, cy, scale, strokeStyle, lineWidth, dashed = false) {
  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (dashed) ctx.setLineDash([5, 4]);
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const a = lerp(aStart, aEnd, i / steps);
    const p = proj([xPos, Math.sin(a) * radius, Math.cos(a) * radius], cx, cy, scale);
    if (i === 0) ctx.moveTo(p.x, p.y);
    else ctx.lineTo(p.x, p.y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawHatchPolygon(ctx, pts, spacing, color, lineWidth = 0.9) {
  if (pts.length < 3) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = '#ebe7dc';
  ctx.fill();
  ctx.clip();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  const span = (maxX - minX) + (maxY - minY);
  ctx.beginPath();
  for (let d = -span; d <= span; d += spacing) {
    ctx.moveTo(minX + d, minY);
    ctx.lineTo(minX + d - (maxY - minY), maxY);
  }
  ctx.stroke();
  ctx.restore();
}

function drawCadLeader(ctx, ax, ay, kx, ky, ex, title, spec, progress, accent, isAccent = false) {
  if (progress <= 0.02) return;
  const lp = clamp(progress / 0.5, 0, 1);
  const tp = clamp((progress - 0.4) / 0.6, 0, 1);
  const alignRight = ex < kx;
  const col = isAccent ? accent : INK_T1;

  ctx.save();
  // Anchor dot on component
  ctx.fillStyle = col;
  ctx.beginPath();
  ctx.arc(ax, ay, 4.0, 0, TAU);
  ctx.fill();

  // Two-segment precision leader line
  const mx = lerp(ax, kx, clamp(lp * 1.6, 0, 1));
  const my = lerp(ay, ky, clamp(lp * 1.6, 0, 1));
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(mx, my);
  if (lp > 0.62) {
    const subP = (lp - 0.62) / 0.38;
    ctx.lineTo(lerp(kx, ex, subP), ky);
  }
  ctx.stroke();

  if (tp > 0.02) {
    ctx.font = '700 18px "NotoSansSC", sans-serif';
    const tw = ctx.measureText(title).width;
    ctx.font = '500 12.5px "Barlow", monospace';
    const sw = ctx.measureText(spec).width;
    const bw = Math.ceil(Math.max(tw, sw) + 18);
    const lx = alignRight ? ex - bw : ex;
    ctx.beginPath();
    ctx.rect(lx - 4, ky - 26, (bw + 8) * tp, 50);
    ctx.clip();

    // Subtle paper mask behind text so grid lines never interfere
    ctx.fillStyle = 'rgba(246, 243, 235, 0.92)';
    ctx.fillRect(lx, ky - 22, bw, 42);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = col;
    ctx.font = '700 18px "NotoSansSC", sans-serif';
    ctx.fillText(title, lx + 8, ky - 20);
    ctx.fillStyle = INK_T3;
    ctx.font = '500 12.5px "Barlow", monospace';
    ctx.fillText(spec, lx + 8, ky + 3);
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
    const tScale = p.lineTierScale;
    const w1 = 2.6 * tScale;
    const w2 = 1.55 * tScale;
    const w3 = 0.9 * tScale;
    const acc = p.pathAccent;

    // 1. Warm ivory engineering drafting sheet + crisp millimeter grid & major crosshairs
    ctx2d.fillStyle = p.paperTint;
    ctx2d.fillRect(0, 0, W, H);

    if (st.gridReveal > 0.01) {
      ctx2d.save();
      ctx2d.globalAlpha = st.gridReveal;
      ctx2d.strokeStyle = GRID_LINE;
      ctx2d.lineWidth = 1;
      const step = 32;
      ctx2d.beginPath();
      for (let x = 32; x < W; x += step) { ctx2d.moveTo(x, 24); ctx2d.lineTo(x, H - 24); }
      for (let y = 32; y < H; y += step) { ctx2d.moveTo(24, y); ctx2d.lineTo(W - 24, y); }
      ctx2d.stroke();

      // Major 128px crosshair ticks
      ctx2d.strokeStyle = GRID_CROSS;
      ctx2d.lineWidth = 1.1;
      ctx2d.beginPath();
      for (let x = 128; x < W - 40; x += 128) {
        for (let y = 128; y < H - 40; y += 128) {
          ctx2d.moveTo(x - 5, y); ctx2d.lineTo(x + 5, y);
          ctx2d.moveTo(x, y - 5); ctx2d.lineTo(x, y + 5);
        }
      }
      ctx2d.stroke();

      // Drafting sheet double border frame
      ctx2d.strokeStyle = INK_T2;
      ctx2d.lineWidth = 1.6;
      ctx2d.strokeRect(24, 20, W - 48, H - 40);
      ctx2d.strokeStyle = INK_T3;
      ctx2d.lineWidth = 0.8;
      ctx2d.strokeRect(29, 25, W - 58, H - 50);
      ctx2d.restore();
    }

    // 2. Top-Left Minimalist Engineering Sheet Header (left-to-right plotter reveal)
    if (st.gridReveal > 0.1) {
      ctx2d.save();
      const hp = smoothstep(0.1, 1.0, st.gridReveal);
      ctx2d.beginPath();
      ctx2d.rect(42, 34, 540 * hp, 86);
      ctx2d.clip();
      ctx2d.fillStyle = acc;
      ctx2d.fillRect(46, 40, 5, 64);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = INK_T3;
      ctx2d.font = '600 13px "Barlow", monospace';
      ctx2d.fillText('SECTION A-A  ·  ISO 128 THREE-TIER LINEWORK  ·  24 FPS', 62, 40);
      ctx2d.fillStyle = INK_T1;
      ctx2d.font = '700 34px "NotoSansSC", sans-serif';
      ctx2d.fillText('涡扇核心 · 工程线稿剖面', 62, 58);
      ctx2d.restore();
    }

    // 3. True 3D Isometric Cutaway Turbofan Engine centered at (W*0.47, H*0.51)
    const cx = W * 0.47;
    const cy = H * 0.51;
    const sc = 92;
    const chP = st.chassisReveal;
    const cut = st.cutawayOpen; // 0 = closed shell, 0.85 = upper-front quarter peeled open

    if (chP > 0.02) {
      // Engine axial stations along local X from -2.8 (intake) to +2.8 (exhaust nozzle)
      const xIn = -2.75, xFan = -2.05, xComp = -0.65, xComb = 0.65, xTurb = 1.65, xNoz = 2.75;
      const rOuter = 1.48;
      const rCore = 0.78;
      const rShaft = 0.22;

      // Dashed central rotational axis centerline (Tier 3)
      const axA = proj([xIn - 0.6, 0, 0], cx, cy, sc);
      const axB = proj([xNoz + 0.7, 0, 0], cx, cy, sc);
      ctx2d.save();
      ctx2d.strokeStyle = INK_T3;
      ctx2d.lineWidth = w3;
      ctx2d.setLineDash([12, 5, 3, 5]);
      ctx2d.beginPath();
      ctx2d.moveTo(axA.x, axA.y);
      ctx2d.lineTo(axB.x, axB.y);
      ctx2d.stroke();
      ctx2d.restore();

      // Back half of outer nacelle shell (always solid, drawn behind internal core)
      const backA0 = Math.PI * 0.45, backA1 = Math.PI * 1.95;
      const nacelleStations = [
        [xIn, rOuter * 0.94], [xFan, rOuter], [xComp, rOuter * 0.98],
        [xComb, rOuter * 0.86], [xTurb, rOuter * 0.72], [xNoz, rOuter * 0.50],
      ];
      // Soft architectural light-gray body fill for nacelle silhouette
      const topPts = nacelleStations.map(([x, r]) => proj([x, r, 0], cx, cy, sc));
      const botPts = nacelleStations.map(([x, r]) => proj([x, -r, 0], cx, cy, sc));
      ctx2d.save();
      ctx2d.globalAlpha = chP;
      ctx2d.fillStyle = '#efece4';
      ctx2d.beginPath();
      ctx2d.moveTo(topPts[0].x, topPts[0].y);
      for (let i = 1; i < topPts.length; i++) ctx2d.lineTo(topPts[i].x, topPts[i].y);
      for (let i = botPts.length - 1; i >= 0; i--) ctx2d.lineTo(botPts[i].x, botPts[i].y);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.restore();

      // Back structural ribs
      for (const [xs, rs] of nacelleStations) {
        drawRingArc(ctx2d, xs, rs, backA0, backA1, 24, cx, cy, sc, INK_T2, w2 * 0.9);
      }

      // 4. INTERNAL CORE ENGINE (revealed inside cutaway: shaft, compressor stages, annular combustor, turbine)
      // Central Titanium Rotor Shaft
      const shTopA = proj([xFan - 0.1, rShaft, 0], cx, cy, sc);
      const shTopB = proj([xTurb + 0.35, rShaft, 0], cx, cy, sc);
      const shBotA = proj([xFan - 0.1, -rShaft, 0], cx, cy, sc);
      const shBotB = proj([xTurb + 0.35, -rShaft, 0], cx, cy, sc);
      ctx2d.save();
      ctx2d.fillStyle = '#dde0e6';
      ctx2d.beginPath();
      ctx2d.moveTo(shTopA.x, shTopA.y);
      ctx2d.lineTo(shTopB.x, shTopB.y);
      ctx2d.lineTo(shBotB.x, shBotB.y);
      ctx2d.lineTo(shBotA.x, shBotA.y);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.strokeStyle = INK_T2;
      ctx2d.lineWidth = w2;
      ctx2d.stroke();
      ctx2d.restore();

      // Multi-stage rotating compressor & turbine rotor disks (24fps smooth spin!)
      const stages = [
        { x: -1.25, r: 0.92, blades: 14, col: INK_T2 },
        { x: -0.78, r: 0.78, blades: 16, col: INK_T2 },
        { x: -0.32, r: 0.68, blades: 16, col: INK_T2 },
        { x: 1.48, r: 0.66, blades: 14, col: INK_T2 },
        { x: 1.88, r: 0.74, blades: 14, col: INK_T2 },
      ];
      for (let sIdx = 0; sIdx < stages.length; sIdx++) {
        const sg = stages[sIdx];
        drawRingArc(ctx2d, sg.x, sg.r, 0, TAU, 24, cx, cy, sc, INK_T3, w3);
        ctx2d.save();
        ctx2d.strokeStyle = sg.col;
        ctx2d.lineWidth = w2 * 0.85;
        for (let b = 0; b < sg.blades; b++) {
          const a = st.rotorAngle * (sIdx % 2 === 0 ? 1 : -0.8) + (b / sg.blades) * TAU;
          const p0 = proj([sg.x, Math.sin(a) * rShaft, Math.cos(a) * rShaft], cx, cy, sc);
          const p1 = proj([sg.x + 0.08, Math.sin(a + 0.12) * sg.r, Math.cos(a + 0.12) * sg.r], cx, cy, sc);
          ctx2d.beginPath();
          ctx2d.moveTo(p0.x, p0.y);
          ctx2d.lineTo(p1.x, p1.y);
          ctx2d.stroke();
        }
        ctx2d.restore();
      }

      // Annular Combustion Chamber (highlighted by single-path accent when airflow arrives!)
      const combHot = smoothstep(0.25, 0.75, st.airflowP);
      const combPtsTop = [
        proj([0.08, 0.42, 0.35], cx, cy, sc),
        proj([1.15, 0.46, 0.35], cx, cy, sc),
        proj([1.15, 0.74, 0.35], cx, cy, sc),
        proj([0.08, 0.70, 0.35], cx, cy, sc),
      ];
      ctx2d.save();
      ctx2d.fillStyle = combHot > 0.05 ? `rgba(232, 74, 39, ${(0.22 * combHot).toFixed(3)})` : '#e5e2d9';
      ctx2d.beginPath();
      ctx2d.moveTo(combPtsTop[0].x, combPtsTop[0].y);
      for (let i = 1; i < combPtsTop.length; i++) ctx2d.lineTo(combPtsTop[i].x, combPtsTop[i].y);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.strokeStyle = combHot > 0.3 ? acc : INK_T2;
      ctx2d.lineWidth = w2;
      ctx2d.stroke();
      ctx2d.restore();

      // Primary Large Intake Fan Blades (front station xFan)
      drawRingArc(ctx2d, xFan, rOuter * 0.94, 0, TAU, 36, cx, cy, sc, INK_T1, w1 * 0.85);
      ctx2d.save();
      ctx2d.strokeStyle = INK_T1;
      ctx2d.lineWidth = w2 * 1.1;
      for (let b = 0; b < 18; b++) {
        const a = st.rotorAngle * 0.65 + (b / 18) * TAU;
        const p0 = proj([xFan, Math.sin(a) * 0.32, Math.cos(a) * 0.32], cx, cy, sc);
        const p1 = proj([xFan - 0.14, Math.sin(a + 0.18) * (rOuter * 0.92), Math.cos(a + 0.18) * (rOuter * 0.92)], cx, cy, sc);
        ctx2d.beginPath();
        ctx2d.moveTo(p0.x, p0.y);
        ctx2d.lineTo(p1.x, p1.y);
        ctx2d.stroke();
      }
      // Nose spinner cone
      const noseTip = proj([xFan - 0.58, 0, 0], cx, cy, sc);
      const noseTop = proj([xFan, 0.34, 0], cx, cy, sc);
      const noseBot = proj([xFan, -0.34, 0], cx, cy, sc);
      ctx2d.fillStyle = p.paperTint;
      ctx2d.beginPath();
      ctx2d.moveTo(noseTip.x, noseTip.y);
      ctx2d.lineTo(noseTop.x, noseTop.y);
      ctx2d.lineTo(noseBot.x, noseBot.y);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.strokeStyle = INK_T1;
      ctx2d.lineWidth = w1 * 0.8;
      ctx2d.stroke();
      ctx2d.restore();

      // 5. 45-DEGREE SECTION CROSS-HATCHED CUTAWAY WALLS (revealed as casing peels open)
      if (cut > 0.05) {
        const wallThick = 0.16;
        // Upper horizontal section cut wall along nacelle casing (tight 45° metal hatching)
        const wallTopPts = [
          proj([xFan + 0.15, rOuter, 0], cx, cy, sc),
          proj([xTurb + 0.3, rOuter * 0.76, 0], cx, cy, sc),
          proj([xTurb + 0.3, rOuter * 0.76 - wallThick, 0], cx, cy, sc),
          proj([xFan + 0.15, rOuter - wallThick, 0], cx, cy, sc),
        ];
        drawHatchPolygon(ctx2d, wallTopPts, 5.5, INK_T2, 0.95);
        ctx2d.save();
        ctx2d.strokeStyle = INK_T1;
        ctx2d.lineWidth = w2;
        ctx2d.beginPath();
        ctx2d.moveTo(wallTopPts[0].x, wallTopPts[0].y);
        for (let i = 1; i < wallTopPts.length; i++) ctx2d.lineTo(wallTopPts[i].x, wallTopPts[i].y);
        ctx2d.closePath();
        ctx2d.stroke();
        ctx2d.restore();

        // Lower-front section cut wall (wider 45° composite fairing hatching)
        const wallFrontPts = [
          proj([xFan + 0.15, 0, rOuter], cx, cy, sc),
          proj([xTurb + 0.3, 0, rOuter * 0.76], cx, cy, sc),
          proj([xTurb + 0.3, 0, rOuter * 0.76 - wallThick], cx, cy, sc),
          proj([xFan + 0.15, 0, rOuter - wallThick], cx, cy, sc),
        ];
        drawHatchPolygon(ctx2d, wallFrontPts, 8.5, INK_T3, 0.9);
        ctx2d.save();
        ctx2d.strokeStyle = INK_T1;
        ctx2d.lineWidth = w2;
        ctx2d.beginPath();
        ctx2d.moveTo(wallFrontPts[0].x, wallFrontPts[0].y);
        for (let i = 1; i < wallFrontPts.length; i++) ctx2d.lineTo(wallFrontPts[i].x, wallFrontPts[i].y);
        ctx2d.closePath();
        ctx2d.stroke();
        ctx2d.restore();
      }

      // 6. PEELED-AWAY UPPER-FRONT CASING PANEL (explodes upward along dashed guide lines in Act 2!)
      const liftY = cut * 1.18;
      const liftZ = cut * 0.42;
      ctx2d.save();
      // Dashed assembly guide lines connecting exploded shell to cutaway edges
      if (cut > 0.08) {
        ctx2d.strokeStyle = INK_T3;
        ctx2d.lineWidth = w3;
        ctx2d.setLineDash([4, 4]);
        for (const [gx, gr] of [[xFan + 0.2, rOuter], [xTurb + 0.25, rOuter * 0.76]]) {
          const bPt = proj([gx, gr, 0], cx, cy, sc);
          const uPt = proj([gx, gr + liftY, liftZ], cx, cy, sc);
          ctx2d.beginPath();
          ctx2d.moveTo(bPt.x, bPt.y);
          ctx2d.lineTo(uPt.x, uPt.y);
          ctx2d.stroke();
        }
        ctx2d.setLineDash([]);
      }
      // Draw the lifted cutaway casing quarter panel
      const pA = proj([xFan + 0.18, rOuter + liftY, liftZ], cx, cy, sc);
      const pB = proj([xTurb + 0.28, rOuter * 0.76 + liftY, liftZ], cx, cy, sc);
      const pC = proj([xTurb + 0.28, liftY, rOuter * 0.76 + liftZ], cx, cy, sc);
      const pD = proj([xFan + 0.18, liftY, rOuter + liftZ], cx, cy, sc);
      ctx2d.fillStyle = 'rgba(246, 243, 235, 0.86)';
      ctx2d.beginPath();
      ctx2d.moveTo(pA.x, pA.y);
      ctx2d.lineTo(pB.x, pB.y);
      ctx2d.lineTo(pC.x, pC.y);
      ctx2d.lineTo(pD.x, pD.y);
      ctx2d.closePath();
      ctx2d.fill();
      ctx2d.strokeStyle = INK_T1;
      ctx2d.lineWidth = w1 * 0.85;
      ctx2d.stroke();
      ctx2d.restore();

      // 7. TIER 1 OUTER SILHOUETTE CONTOURS (crisp bold engineering edges)
      ctx2d.save();
      ctx2d.strokeStyle = INK_T1;
      ctx2d.lineWidth = w1;
      ctx2d.lineCap = 'round';
      ctx2d.lineJoin = 'round';
      // Lower outer silhouette curve
      ctx2d.beginPath();
      for (let i = 0; i < botPts.length; i++) {
        if (i === 0) ctx2d.moveTo(botPts[i].x, botPts[i].y);
        else ctx2d.lineTo(botPts[i].x, botPts[i].y);
      }
      ctx2d.stroke();
      // Exhaust nozzle outer ring
      drawRingArc(ctx2d, xNoz, rOuter * 0.50, 0, TAU, 28, cx, cy, sc, INK_T1, w1);
      drawRingArc(ctx2d, xNoz, rCore * 0.42, 0, TAU, 24, cx, cy, sc, INK_T2, w2);
      ctx2d.restore();

      // 8. SINGLE-PATH ACCENT: Core Airflow & Thrust Streamlines (strictly one functional color!)
      if (st.airflowP > 0.02) {
        const streamPaths = [
          [[-3.2, 0.56, 0.18], [-2.0, 0.56, 0.18], [-0.5, 0.52, 0.22], [0.65, 0.58, 0.24], [1.75, 0.48, 0.18], [3.35, 0.26, 0.10]],
          [[-3.2, -0.48, 0.22], [-2.0, -0.46, 0.22], [-0.5, -0.42, 0.24], [0.65, -0.46, 0.26], [1.75, -0.38, 0.20], [3.35, -0.22, 0.12]],
        ];
        for (const path3d of streamPaths) {
          const pts2d = path3d.map((pt) => proj(pt, cx, cy, sc));
          const nDraw = Math.max(2, Math.round(pts2d.length * st.airflowP));
          ctx2d.save();
          ctx2d.strokeStyle = acc;
          ctx2d.lineWidth = 2.8 * tScale;
          ctx2d.lineCap = 'round';
          ctx2d.lineJoin = 'round';
          ctx2d.beginPath();
          ctx2d.moveTo(pts2d[0].x, pts2d[0].y);
          for (let i = 1; i < nDraw; i++) ctx2d.lineTo(pts2d[i].x, pts2d[i].y);
          ctx2d.stroke();
          // Animated chevron pulse along core airflow path
          const segF = clamp(st.flowPhase, 0, 0.99) * (nDraw - 1);
          const idx = Math.min(nDraw - 2, Math.floor(segF));
          const frac = segF - idx;
          const ax = lerp(pts2d[idx].x, pts2d[idx + 1].x, frac);
          const ay = lerp(pts2d[idx].y, pts2d[idx + 1].y, frac);
          const ang = Math.atan2(pts2d[idx + 1].y - pts2d[idx].y, pts2d[idx + 1].x - pts2d[idx].x);
          ctx2d.fillStyle = acc;
          ctx2d.beginPath();
          ctx2d.moveTo(ax + Math.cos(ang) * 9, ay + Math.sin(ang) * 9);
          ctx2d.lineTo(ax - Math.cos(ang - 0.5) * 8, ay - Math.sin(ang - 0.5) * 8);
          ctx2d.lineTo(ax - Math.cos(ang + 0.5) * 8, ay - Math.sin(ang + 0.5) * 8);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.restore();
        }
      }

      // 9. Precision Engineering Dimension Line below engine (Act 1 -> Act 3)
      if (st.dimReveal > 0.02) {
        const dA = proj([xIn, -rOuter - 0.72, 0], cx, cy, sc);
        const dB = proj([xNoz, -rOuter - 0.72, 0], cx, cy, sc);
        const dEx = lerp(dA.x, dB.x, st.dimReveal);
        const dEy = lerp(dA.y, dB.y, st.dimReveal);
        ctx2d.save();
        ctx2d.strokeStyle = INK_T2;
        ctx2d.lineWidth = 1.25;
        ctx2d.beginPath();
        ctx2d.moveTo(dA.x, dA.y);
        ctx2d.lineTo(dEx, dEy);
        ctx2d.stroke();
        // Extension ticks
        ctx2d.beginPath();
        ctx2d.moveTo(dA.x, dA.y - 14); ctx2d.lineTo(dA.x, dA.y + 8);
        if (st.dimReveal > 0.9) {
          ctx2d.moveTo(dB.x, dB.y - 14); ctx2d.lineTo(dB.x, dB.y + 8);
        }
        ctx2d.stroke();
        if (st.dimReveal > 0.6) {
          const mx = (dA.x + dB.x) * 0.5, my = (dA.y + dB.y) * 0.5;
          ctx2d.fillStyle = p.paperTint;
          ctx2d.fillRect(mx - 64, my - 11, 128, 22);
          ctx2d.fillStyle = INK_T1;
          ctx2d.font = '600 13px "Barlow", monospace';
          ctx2d.textAlign = 'center';
          ctx2d.textBaseline = 'middle';
          ctx2d.fillText('L = 2480.0 mm', mx, my);
        }
        ctx2d.restore();
      }

      // 10. Precision Engineering Leader Callouts (zero overlap, clean margins)
      const ptFan = proj([xFan - 0.1, 0.9, 0.5], cx, cy, sc);
      const ptComp = proj([-0.55, 0.72, 0.2], cx, cy, sc);
      const ptComb = proj([0.62, 0.60, 0.35], cx, cy, sc);
      const ptNoz = proj([xNoz, 0.32, 0.1], cx, cy, sc);

      drawCadLeader(ctx2d, ptFan.x, ptFan.y, 265, 198, 220, '低压风扇级', 'BYPASS RATIO 9.6:1', st.callout1, acc, false);
      drawCadLeader(ctx2d, ptComp.x, ptComp.y, 195, 534, 165, '多级压气机', 'PR 38:1 · TITANIUM', st.callout2, acc, false);
      drawCadLeader(ctx2d, ptComb.x, ptComb.y, 920, 178, 960, '环形燃烧室', 'CORE PATH · 1650 K', st.callout3, acc, true);
      drawCadLeader(ctx2d, ptNoz.x, ptNoz.y, 960, 344, 1005, '尾喷管收敛段', 'EXHAUST M = 0.92', st.callout4, acc, false);
    }

    // 11. Bottom-Right Standard Engineering Title Block (plotted left-to-right in Act 3)
    if (st.titleBlockP > 0.02) {
      const bw = 376, bh = 112;
      const bx = W - bw - 42, by = H - bh - 38;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(bx - 2, by - 2, (bw + 4) * st.titleBlockP, bh + 4);
      ctx2d.clip();
      ctx2d.fillStyle = p.paperTint;
      ctx2d.fillRect(bx, by, bw, bh);
      ctx2d.strokeStyle = INK_T1;
      ctx2d.lineWidth = 1.8;
      ctx2d.strokeRect(bx, by, bw, bh);
      // Internal drafting title block grid dividers
      ctx2d.lineWidth = 1.0;
      ctx2d.beginPath();
      ctx2d.moveTo(bx, by + 36); ctx2d.lineTo(bx + bw, by + 36);
      ctx2d.moveTo(bx, by + 76); ctx2d.lineTo(bx + bw, by + 76);
      ctx2d.moveTo(bx + 188, by + 76); ctx2d.lineTo(bx + 188, by + bh);
      ctx2d.stroke();

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillStyle = INK_T3;
      ctx2d.font = '600 12px "Barlow", monospace';
      ctx2d.fillText('DWG NO. BM-TF09-A  |  PROJ: ISO-3D', bx + 12, by + 18);
      ctx2d.fillStyle = INK_T1;
      ctx2d.font = '700 20px "NotoSansSC", sans-serif';
      ctx2d.fillText('高涵道比涡扇核心剖面', bx + 12, by + 56);
      ctx2d.fillStyle = acc;
      ctx2d.font = '700 13px "Barlow", monospace';
      ctx2d.fillText('PATH: CORE THRUST', bx + 12, by + 94);
      ctx2d.fillStyle = INK_T2;
      ctx2d.font = '600 13px "Barlow", monospace';
      ctx2d.fillText('SCALE 1:12 · UNIT mm', bx + 200, by + 94);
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
    const paperRgb = parseHexColor(p.paperTint, [246, 243, 235]);
    const accRgb = parseHexColor(p.pathAccent, [232, 74, 39]);

    const lum = new Float32Array(w * h);
    for (let k = 0, i = 0; k < lum.length; k++, i += 4) {
      lum[k] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
    }

    const out = new Uint8ClampedArray(rgba.length);
    const gridStep = Math.max(6, Math.round(w / 10));
    const cutX = Math.round(lerp(0.25, 0.88, st.u * p.cutawayDepth) * w);
    const tMul = p.lineTierScale;

    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - 1) * w;
      const y1 = y * w;
      const y2 = Math.min(h - 1, y + 1) * w;
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - 1);
        const x2 = Math.min(w - 1, x + 1);
        const gx = -lum[y0 + x0] + lum[y0 + x2] - 2 * lum[y1 + x0] + 2 * lum[y1 + x2] - lum[y2 + x0] + lum[y2 + x2];
        const gy = -lum[y0 + x0] - 2 * lum[y0 + x] - lum[y0 + x2] + lum[y2 + x0] + 2 * lum[y2 + x] + lum[y2 + x2];
        const mag = Math.hypot(gx, gy) * tMul;
        const i = (y1 + x) * 4;

        // Ivory drafting sheet base + subtle millimeter grid
        let cr = paperRgb[0], cg = paperRgb[1], cb = paperRgb[2];
        if ((x % gridStep) === 0 || (y % gridStep) === 0) {
          cr -= 14; cg -= 13; cb -= 11;
        }
        // 45-degree cutaway cross-hatching in revealed cutaway band
        if (x <= cutX && lum[y1 + x] < 0.45 && ((x + y) % 5) === 0) {
          cr = lerp(cr, 110, 0.45);
          cg = lerp(cg, 116, 0.45);
          cb = lerp(cb, 128, 0.45);
        }
        // Three-tier technical edge ink
        if (mag > 0.42) {
          cr = 25; cg = 28; cb = 34; // Tier 1 bold silhouette
        } else if (mag > 0.22) {
          cr = 52; cg = 58; cb = 70; // Tier 2 occlusion
        } else if (mag > 0.11) {
          cr = 122; cg = 130; cb = 144; // Tier 3 micro-crease
        }
        // Single-path accent highlight on cutaway front edge
        if (Math.abs(x - cutX) <= 1) {
          cr = accRgb[0]; cg = accRgb[1]; cb = accRgb[2];
        }
        out[i] = clamp(Math.round(cr), 0, 255);
        out[i + 1] = clamp(Math.round(cg), 0, 255);
        out[i + 2] = clamp(Math.round(cb), 0, 255);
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
    dispose() {
      applied = false;
      lastState = null;
    },
  };
}
