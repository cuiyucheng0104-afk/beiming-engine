// bm/stylus-offset-sketch comp implementation:
// 10s pure-code film "咖啡萃取 · 冲煮曲线速写" + pure-JS offset color-wash & pencil-tooth filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const GRAPHITE = '#3a322d';
const CONSTRUCT = 'rgba(130, 120, 110, 0.34)';
const MUSTARD = '#f0c44d';
const SLATE_WASH = '#8ba8be';
const TERRA_WASH = '#d88c6a';
const COFFEE_WASH = '#b5723c';
const SAGE_WASH = '#96ba98';

/** Draw steady (non-boiling) graphite pencil stroke with subtle textured grain. */
function drawPencilPolyline(ctx, pts, progress, width = 2.4, color = GRAPHITE, seed = 11) {
  if (pts.length < 2 || progress <= 0.005) return;
  let total = 0;
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(l);
    total += l;
  }
  const target = total * clamp(progress, 0, 1);
  if (target <= 0.5) return;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalAlpha = 0.90;
  ctx.beginPath();
  let rem = target;
  for (let i = 0; i < pts.length; i++) {
    const jx = (hash1d(i * 3, seed) - 0.5) * 1.1;
    const jy = (hash1d(i * 3 + 1, seed + 17) - 0.5) * 1.1;
    const px = pts[i][0] + jx, py = pts[i][1] + jy;
    if (i === 0) { ctx.moveTo(px, py); continue; }
    const sl = segs[i - 1];
    if (rem >= sl) {
      ctx.lineTo(px, py);
      rem -= sl;
    } else {
      const frac = sl > 1e-4 ? rem / sl : 0;
      const p0x = pts[i - 1][0] + (hash1d((i - 1) * 3, seed) - 0.5) * 1.1;
      const p0y = pts[i - 1][1] + (hash1d((i - 1) * 3 + 1, seed + 17) - 0.5) * 1.1;
      ctx.lineTo(lerp(p0x, px, frac), lerp(p0y, py, frac));
      break;
    }
  }
  ctx.stroke();
  // Soft dry-tooth pencil second pass
  ctx.lineWidth = width * 0.55;
  ctx.globalAlpha = 0.28;
  ctx.translate(0.7, 0.5);
  ctx.stroke();
  ctx.restore();
}

/** Offset pastel color-wash fill revealed with boustrophedon (back-and-forth) vertical clip sweep. */
function drawOffsetWashPoly(ctx, pts, offsetPx, color, progress, alpha = 0.62) {
  if (progress <= 0.01 || pts.length < 3) return;
  let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  ctx.save();
  ctx.translate(offsetPx, offsetPx);
  ctx.beginPath();
  ctx.rect(minX - 10, minY - 10, (maxX - minX) + 20, ((maxY - minY) + 20) * clamp(progress, 0, 1));
  ctx.clip();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawStylusPen(ctx, x, y, alpha) {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);
  ctx.rotate(-0.68);
  // Subtle contact shadow on glass canvas
  ctx.fillStyle = 'rgba(58, 50, 45, 0.14)';
  ctx.beginPath();
  ctx.ellipse(6, 12, 16, 4.5, 0.15, 0, TAU);
  ctx.fill();
  // Minimalist matte-graphite stylus barrel
  ctx.fillStyle = '#e7e2d7';
  ctx.strokeStyle = GRAPHITE;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(18, -5);
  ctx.lineTo(132, -5.5);
  ctx.lineTo(136, 0);
  ctx.lineTo(132, 5.5);
  ctx.lineTo(18, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  // Dark nib & subtle accent grip ring
  ctx.fillStyle = GRAPHITE;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(12, -3.2);
  ctx.lineTo(12, 3.2);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#e05844';
  ctx.fillRect(28, -5, 5, 10);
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
    const off = p.colorOffset;
    const coral = p.coralAccent;

    // 1. Warm cream-white digital sketchbook canvas + subtle anchored paper grain speckles
    ctx2d.fillStyle = p.canvasTint;
    ctx2d.fillRect(0, 0, W, H);

    ctx2d.save();
    ctx2d.fillStyle = 'rgba(136, 122, 104, 0.08)';
    for (let i = 0; i < 180; i++) {
      const gx = hash1d(i, 71) * W;
      const gy = hash1d(i + 300, 97) * H;
      ctx2d.fillRect(gx, gy, 2.2, 1.4);
    }
    ctx2d.restore();

    // Subtle minimal tablet canvas chrome indicator (top-right corner pill, zero distraction)
    ctx2d.save();
    ctx2d.fillStyle = 'rgba(58, 50, 45, 0.08)';
    ctx2d.beginPath();
    ctx2d.roundRect(W - 196, 26, 152, 28, 14);
    ctx2d.fill();
    ctx2d.fillStyle = coral;
    ctx2d.beginPath();
    ctx2d.arc(W - 178, 40, 4.5, 0, TAU);
    ctx2d.fill();
    ctx2d.fillStyle = '#6c6259';
    ctx2d.font = '600 12px "Barlow", sans-serif';
    ctx2d.textAlign = 'left';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText('CANVAS 2X · 92°C', W - 166, 40);
    ctx2d.restore();

    // 2. Title Block (Top-Left, mustard offset keyword block + graphite hand-title)
    if (st.titleP > 0.02) {
      ctx2d.save();
      const tx = 58, ty = 30;
      ctx2d.beginPath();
      ctx2d.rect(tx - 10, ty - 10, 560 * st.titleP, 110);
      ctx2d.clip();
      // Mustard-yellow offset keyword highlight behind "咖啡萃取"
      ctx2d.save();
      ctx2d.globalCompositeOperation = 'multiply';
      ctx2d.fillStyle = MUSTARD;
      ctx2d.globalAlpha = 0.65;
      ctx2d.fillRect(tx + 4, ty + 16, 158, 30);
      ctx2d.restore();

      ctx2d.fillStyle = GRAPHITE;
      ctx2d.font = '700 36px "NotoSansSC", sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillText('咖啡萃取 · 冲煮曲线速写', tx, ty);
      ctx2d.fillStyle = '#74695f';
      ctx2d.font = '500 14px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillText('POUR-OVER EXTRACTION SKETCH  ·  错位叠乘色块与铅笔纸齿', tx + 2, ty + 50);
      ctx2d.restore();
    }

    // 3. Light construction guide lines (drawn fastest in Act 1)
    if (st.constructP > 0.02) {
      drawPencilPolyline(ctx2d, [[380, 185], [380, 645]], st.constructP, 1.1, CONSTRUCT, 21);
      drawPencilPolyline(ctx2d, [[110, 395], [520, 395]], st.constructP, 1.1, CONSTRUCT, 22);
      drawPencilPolyline(ctx2d, [[255, 628], [505, 628]], st.constructP, 1.1, CONSTRUCT, 23);
    }

    // 4. Pour-Over Kettle (Left) + V60 Dripper + Glass Server (Center-Left)
    const kettleBody = [[118, 226], [234, 226], [250, 336], [104, 336], [118, 226]];
    const kettleLid = [[130, 226], [148, 206], [204, 206], [222, 226]];
    const kettleHandle = [[112, 240], [74, 246], [70, 308], [108, 320]];
    const kettleSpout = [[242, 314], [278, 286], [298, 246], [326, 240]];

    const dripperCone = [[306, 344], [454, 344], [404, 444], [356, 444], [306, 344]];
    const dripperBase = [[298, 444], [462, 444], [462, 456], [298, 456], [298, 444]];
    const serverBody = [[324, 456], [436, 456], [468, 608], [454, 628], [306, 628], [292, 608], [324, 456]];
    const serverHandle = [[444, 478], [486, 484], [488, 566], [462, 578]];

    // Offset pastel color-wash fills (STRICTLY beneath graphite contours!)
    drawOffsetWashPoly(ctx2d, kettleBody, off, SLATE_WASH, st.washKettle, 0.58);
    drawOffsetWashPoly(ctx2d, dripperCone, off, TERRA_WASH, st.washDripper, 0.62);
    // Coffee liquid rising inside server as pourFlow progresses
    const liqLevel = lerp(618, 520, st.pourFlow);
    const coffeePoly = [[304, liqLevel], [456, liqLevel], [466, 608], [452, 626], [308, 626], [294, 608]];
    if (st.pourFlow > 0.05) {
      drawOffsetWashPoly(ctx2d, coffeePoly, off * 0.7, COFFEE_WASH, smoothstep(0.05, 0.9, st.pourFlow), 0.68);
    }

    // Energetic graphite contours on top of offset washes
    drawPencilPolyline(ctx2d, kettleBody, st.kettleDraw, 2.8, GRAPHITE, 101);
    drawPencilPolyline(ctx2d, kettleLid, st.kettleDraw, 2.4, GRAPHITE, 102);
    drawPencilPolyline(ctx2d, kettleHandle, st.kettleDraw, 2.8, GRAPHITE, 103);
    drawPencilPolyline(ctx2d, kettleSpout, st.kettleDraw, 2.6, GRAPHITE, 104);

    drawPencilPolyline(ctx2d, dripperCone, st.dripperDraw, 2.8, GRAPHITE, 111);
    drawPencilPolyline(ctx2d, dripperBase, st.dripperDraw, 2.4, GRAPHITE, 112);
    drawPencilPolyline(ctx2d, serverBody, st.dripperDraw, 2.8, GRAPHITE, 113);
    drawPencilPolyline(ctx2d, serverHandle, st.dripperDraw, 2.6, GRAPHITE, 114);

    // Animated pouring water stream + bloom dome + rising steam curls
    if (st.pourFlow > 0.02) {
      const pStream = clamp(st.pourFlow * 1.4, 0, 1);
      const streamPts = [];
      for (let i = 0; i <= 14; i++) {
        const u = i / 14;
        const sx = lerp(326, 378, u);
        const sy = 240 + u * u * 124;
        streamPts.push([sx, sy]);
      }
      drawPencilPolyline(ctx2d, streamPts, pStream, 2.6, SLATE_WASH, 121);
      drawPencilPolyline(ctx2d, [[380, 456], [380, liqLevel]], pStream, 2.2, COFFEE_WASH, 122);

      // Bloom coffee grounds dome inside V60
      ctx2d.save();
      ctx2d.globalCompositeOperation = 'multiply';
      ctx2d.fillStyle = '#7c4d2d';
      ctx2d.globalAlpha = 0.55 * pStream;
      ctx2d.beginPath();
      ctx2d.ellipse(380 + off * 0.5, 366 + off * 0.5, 42, 13, 0, 0, TAU);
      ctx2d.fill();
      ctx2d.restore();

      // Gentle steam curls above dripper
      for (let k = 0; k < 3; k++) {
        const sx0 = 352 + k * 28;
        const pts = [];
        for (let i = 0; i <= 10; i++) {
          const u = i / 10;
          pts.push([sx0 + Math.sin(u * 4.5 + st.steamPhase + k) * 7, 326 - u * 44]);
        }
        drawPencilPolyline(ctx2d, pts, pStream, 1.5, 'rgba(130, 118, 108, 0.55)', 130 + k);
      }
    }

    // 5. Top-Right: Pour-Over Extraction Curve (温度与萃取率曲线)
    const cx0 = 640, cy0 = 132, cw = 556, ch = 236;
    if (st.curveDraw > 0.02) {
      // Offset soft wash panel behind chart
      drawOffsetWashPoly(ctx2d, [
        [cx0, cy0], [cx0 + cw, cy0], [cx0 + cw, cy0 + ch], [cx0, cy0 + ch],
      ], off * 0.7, '#e8e0cf', clamp(st.curveDraw * 1.6, 0, 1), 0.42);

      // Axes
      const axL = cx0 + 48, axB = cy0 + ch - 36, axR = cx0 + cw - 24, axT = cy0 + 44;
      drawPencilPolyline(ctx2d, [[axL, axT], [axL, axB], [axR, axB]], clamp(st.curveDraw * 1.8, 0, 1), 2.2, GRAPHITE, 201);

      // Stage zone washes under curve
      const zW = (axR - axL) / 3;
      const zCols = [MUSTARD, TERRA_WASH, SAGE_WASH];
      for (let z = 0; z < 3; z++) {
        const zp = clamp(st.curveDraw * 1.5 - z * 0.25, 0, 1);
        if (zp <= 0.02) continue;
        drawOffsetWashPoly(ctx2d, [
          [axL + z * zW + 4, axT + 36], [axL + (z + 1) * zW - 4, axT + 36],
          [axL + (z + 1) * zW - 4, axB - 2], [axL + z * zW + 4, axB - 2],
        ], 4, zCols[z], zp, 0.24);
      }

      // Coral-red extraction curve plotted progressively
      const curvePts = [];
      for (let i = 0; i <= 28; i++) {
        const u = i / 28;
        const x = lerp(axL, axR, u);
        // S-curve extraction yield rising from 0% -> 20.5% sweet spot
        const yNorm = 1 - Math.exp(-3.4 * u) * (1 + 0.55 * u) + Math.sin(u * Math.PI * 2) * 0.03;
        const y = lerp(axB - 6, axT + 14, clamp(yNorm, 0, 1));
        curvePts.push([x, y]);
      }
      drawPencilPolyline(ctx2d, curvePts, st.curveDraw, 3.2, coral, 210);

      // Chart labels
      ctx2d.save();
      ctx2d.fillStyle = GRAPHITE;
      ctx2d.font = '700 18px "NotoSansSC", sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillText('萃取曲线 · EXTRACTION YIELD', cx0 + 18, cy0 + 10);

      ctx2d.font = '500 13px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.fillStyle = '#685e55';
      ctx2d.textAlign = 'center';
      ctx2d.fillText('闷蒸 0:30', axL + zW * 0.5, axB + 10);
      ctx2d.fillText('主注 1:30', axL + zW * 1.5, axB + 10);
      ctx2d.fillText('收尾 2:30', axL + zW * 2.5, axB + 10);
      ctx2d.fillStyle = coral;
      ctx2d.font = '700 14px "Barlow", sans-serif';
      ctx2d.fillText('20.4% SWEET SPOT', axR - 72, axT + 2);
      ctx2d.restore();
    }

    // 6. Bottom-Right: Flavor Wheel Sketch (风味轮速写) + Coral Annotations
    const wx = 758, wy = 542, wr = 92;
    if (st.wheelDraw > 0.02) {
      const wedges = [
        { a0: -Math.PI * 0.5, a1: 0, col: MUSTARD, label: '柑橘 · 酸质明亮' },
        { a0: 0, a1: Math.PI * 0.5, col: TERRA_WASH, label: '焦糖 · 甜感醇厚' },
        { a0: Math.PI * 0.5, a1: Math.PI, col: COFFEE_WASH, label: '坚果 · 烘焙余韵' },
        { a0: Math.PI, a1: Math.PI * 1.5, col: SAGE_WASH, label: '白花 · 清雅香气' },
      ];
      for (let k = 0; k < wedges.length; k++) {
        const wdg = wedges[k];
        const wp = clamp(st.wheelDraw * 1.6 - k * 0.16, 0, 1);
        if (wp <= 0.02) continue;
        // Offset pastel wedge fill
        ctx2d.save();
        ctx2d.globalCompositeOperation = 'multiply';
        ctx2d.fillStyle = wdg.col;
        ctx2d.globalAlpha = 0.58 * wp;
        ctx2d.beginPath();
        ctx2d.moveTo(wx + off * 0.8, wy + off * 0.8);
        ctx2d.arc(wx + off * 0.8, wy + off * 0.8, wr * wp, wdg.a0, wdg.a1);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.restore();
      }
      // Graphite wheel outer circle + spokes
      const rimPts = [];
      for (let i = 0; i <= 32; i++) {
        const a = (i / 32) * TAU;
        rimPts.push([wx + Math.cos(a) * wr, wy + Math.sin(a) * wr]);
      }
      drawPencilPolyline(ctx2d, rimPts, st.wheelDraw, 2.4, GRAPHITE, 301);
      drawPencilPolyline(ctx2d, [[wx - wr, wy], [wx + wr, wy]], st.wheelDraw, 1.8, GRAPHITE, 302);
      drawPencilPolyline(ctx2d, [[wx, wy - wr], [wx, wy + wr]], st.wheelDraw, 1.8, GRAPHITE, 303);

      // Clean legend list to the right of flavor wheel (zero overlap!)
      if (st.notesDraw > 0.02) {
        ctx2d.save();
        const lx = 892, ly = 446;
        ctx2d.beginPath();
        ctx2d.rect(lx - 8, ly - 8, 330 * st.notesDraw, 210);
        ctx2d.clip();
        ctx2d.fillStyle = GRAPHITE;
        ctx2d.font = '700 20px "NotoSansSC", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillText('风味平衡笔记', lx, ly);
        // Coral underline
        ctx2d.strokeStyle = coral;
        ctx2d.lineWidth = 2.6;
        ctx2d.beginPath();
        ctx2d.moveTo(lx, ly + 28);
        ctx2d.lineTo(lx + 124, ly + 28);
        ctx2d.stroke();

        for (let k = 0; k < wedges.length; k++) {
          const ry = ly + 46 + k * 34;
          ctx2d.save();
          ctx2d.globalCompositeOperation = 'multiply';
          ctx2d.fillStyle = wedges[k].col;
          ctx2d.fillRect(lx + 2, ry + 3, 18, 14);
          ctx2d.restore();
          ctx2d.strokeStyle = GRAPHITE;
          ctx2d.lineWidth = 1.2;
          ctx2d.strokeRect(lx, ry + 1, 18, 14);
          ctx2d.fillStyle = GRAPHITE;
          ctx2d.font = '500 16px "NotoSansSC", sans-serif';
          ctx2d.fillText(wedges[k].label, lx + 28, ry);
        }
        ctx2d.restore();
      }
    }

    // 7. Coral Annotation Callout on Kettle/Dripper (Act 3)
    if (st.notesDraw > 0.1) {
      const np = smoothstep(0.1, 0.9, st.notesDraw);
      drawPencilPolyline(ctx2d, [[310, 386], [248, 434], [198, 434]], np, 2.0, coral, 401);
      ctx2d.save();
      ctx2d.globalAlpha = np;
      ctx2d.fillStyle = coral;
      ctx2d.font = '700 17px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.textAlign = 'right';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillText('92°C 螺旋注水', 190, 426);
      ctx2d.fillStyle = '#6f645a';
      ctx2d.font = '500 13.5px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.fillText('粉水比 1 : 15 · 18g 豆', 190, 448);
      ctx2d.restore();
    }

    // 8. Stylus Pen Cursor (glides smoothly, parks cleanly off-subject by t=9.1s)
    const stylusAlpha = 1 - smoothstep(0.75, 1.0, st.stylusExit);
    drawStylusPen(ctx2d, st.stylusX * W, st.stylusY * H, stylusAlpha);
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const canvasRgb = parseHexColor(p.canvasTint, [248, 243, 232]);
    const coralRgb = parseHexColor(p.coralAccent, [224, 88, 68]);
    const dx = Math.max(1, Math.round(p.colorOffset * (w / 640) * 1.6));
    const dy = dx;

    // Graphite pencil edges via Sobel
    const edges = applySobelInkEdges(rgba, [w, h], {
      threshold: clamp(0.14 + p.toothThreshold * 0.22, 0.08, 0.42),
      ink: [58, 50, 45],
      paper: canvasRgb,
      strength: 0.85,
    });
    const grained = applyPaperGrainVignette(edges, [w, h], {
      grain: 0.035,
      fiber: 0.025,
      vignette: 0.03,
      warmth: 0.04,
      seed: 150,
      lockToPaper: true,
    });

    // Offset pastel color-wash multiply layer revealed progressively by boustrophedon sweep
    const out = new Uint8ClampedArray(rgba.length);
    const sweepY = Math.round(lerp(0.25, 1.0, st.u) * h);
    for (let y = 0; y < h; y++) {
      const sy = clamp(y - dy, 0, h - 1);
      for (let x = 0; x < w; x++) {
        const sx = clamp(x - dx, 0, w - 1);
        const i = (y * w + x) * 4;
        const si = (sy * w + sx) * 4;
        const tooth = paperGrain(x, y, { scale: 0.22, fiber: 0.3, seed: 150 }) * 0.5 + 0.5;
        let r = grained[i], g = grained[i + 1], b = grained[i + 2];
        if (y <= sweepY && tooth >= p.toothThreshold * 0.55) {
          // Multiply misregistered pastel wash from shifted source pixel
          const wr = lerp(255, rgba[si], 0.46);
          const wg = lerp(255, rgba[si + 1], 0.46);
          const wb = lerp(255, rgba[si + 2], 0.46);
          r = Math.round((r * wr) / 255);
          g = Math.round((g * wg) / 255);
          b = Math.round((b * wb) / 255);
        }
        // Subtle coral accent mark at active stylus sweep line
        if (Math.abs(y - sweepY) <= 1 && x >= Math.floor(w * 0.15) && x <= Math.floor(w * 0.85)) {
          r = Math.round(lerp(r, coralRgb[0], 0.45));
          g = Math.round(lerp(g, coralRgb[1], 0.45));
          b = Math.round(lerp(b, coralRgb[2], 0.45));
        }
        out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = rgba[i + 3];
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
