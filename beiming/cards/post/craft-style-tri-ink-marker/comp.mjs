// bm/tri-ink-marker comp implementation:
// 10s pure-code film "速写工坊 · 城市电车三色速写" + pure-JS tri-ink nonlinear transmission filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const BLACK_INK = '#1c1e24';

/** Draw a bold chisel-tip marker stroke with multiply overlap darkening & subtle 1-on-2 graphic boil. */
function drawMarkerStroke(ctx, pts, progress, width, color, alpha, bp, seed, boilAmp = 0.85) {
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
  ctx.globalCompositeOperation = 'multiply';
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let rem = target;
  for (let i = 0; i < pts.length; i++) {
    const jx = boilAmp > 0 ? (hash2d(i, bp, seed) - 0.5) * 2 * boilAmp : 0;
    const jy = boilAmp > 0 ? (hash2d(i + 53, bp, seed + 17) - 0.5) * 2 * boilAmp : 0;
    const px = pts[i][0] + jx, py = pts[i][1] + jy;
    if (i === 0) { ctx.moveTo(px, py); continue; }
    const sl = segs[i - 1];
    if (rem >= sl) {
      ctx.lineTo(px, py);
      rem -= sl;
    } else {
      const frac = sl > 1e-4 ? rem / sl : 0;
      const p0x = pts[i - 1][0] + (boilAmp > 0 ? (hash2d(i - 1, bp, seed) - 0.5) * 2 * boilAmp : 0);
      const p0y = pts[i - 1][1] + (boilAmp > 0 ? (hash2d(i - 1 + 53, bp, seed + 17) - 0.5) * 2 * boilAmp : 0);
      ctx.lineTo(lerp(p0x, px, frac), lerp(p0y, py, frac));
      break;
    }
  }
  ctx.stroke();

  // Authentic corner/start marker dwell dot (detected on un-jittered start point)
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha * 0.45;
  ctx.beginPath();
  ctx.arc(pts[0][0], pts[0][1], width * 0.55, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** Chisel-tip broad diagonal marker wash band (multiply overlap darkens naturally at crossings). */
function drawChiselBand(ctx, x0, y0, x1, y1, bandW, color, progress, density) {
  if (progress <= 0.01) return;
  const ex = lerp(x0, x1, clamp(progress, 0, 1));
  const ey = lerp(y0, y1, clamp(progress, 0, 1));
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.strokeStyle = color;
  ctx.lineWidth = bandW;
  ctx.lineCap = 'butt';
  ctx.globalAlpha = clamp(density * 0.72, 0.25, 0.85);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(ex, ey);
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
    const bp = st.boilPhase ?? 0;
    const cw = p.chiselWidth;
    const dens = p.inkDensity;
    const cobalt = p.cobaltInk;
    const vermilion = p.vermilionInk;

    // 1. Crisp matte white marker paper (zero vignette, zero texture grime)
    ctx2d.fillStyle = p.paperTint;
    ctx2d.fillRect(0, 0, W, H);

    // 2. ACT 1 — BLACK MARKER: Street corner architecture, curved tram rails, overhead wires, vintage tram body
    const bs = st.blackStreet;
    if (bs > 0.01) {
      // Background street corner buildings (quick expressive architectural vertical & roofline lines)
      drawMarkerStroke(ctx2d, [[76, 515], [76, 175], [270, 148], [270, 488]], bs, cw * 0.7, BLACK_INK, dens * 0.85, bp, 101);
      drawMarkerStroke(ctx2d, [[270, 180], [412, 208], [412, 462]], bs, cw * 0.6, BLACK_INK, dens * 0.80, bp, 102);
      drawMarkerStroke(ctx2d, [[885, 485], [885, 192], [1165, 152], [1165, 535]], bs, cw * 0.7, BLACK_INK, dens * 0.85, bp, 103);
      // Building window grid marks
      for (let row = 0; row < 3; row++) {
        const wy = 210 + row * 56;
        drawMarkerStroke(ctx2d, [[106, wy], [156, wy - 6]], bs, cw * 0.5, BLACK_INK, dens * 0.72, bp, 110 + row);
        drawMarkerStroke(ctx2d, [[184, wy - 9], [234, wy - 15]], bs, cw * 0.5, BLACK_INK, dens * 0.72, bp, 120 + row);
        drawMarkerStroke(ctx2d, [[924, wy + 12], [984, wy + 3]], bs, cw * 0.5, BLACK_INK, dens * 0.72, bp, 130 + row);
        drawMarkerStroke(ctx2d, [[1024, wy - 3], [1104, wy - 15]], bs, cw * 0.5, BLACK_INK, dens * 0.72, bp, 140 + row);
      }
      // Curved steel tram rails sweeping around the street corner
      const rail1 = [], rail2 = [];
      for (let i = 0; i <= 20; i++) {
        const u = i / 20;
        const inv = 1 - u;
        rail1.push([
          inv * inv * 68 + 2 * inv * u * 540 + u * u * 1190,
          inv * inv * 642 + 2 * inv * u * 578 + u * u * 518,
        ]);
        rail2.push([
          inv * inv * 135 + 2 * inv * u * 610 + u * u * 1210,
          inv * inv * 676 + 2 * inv * u * 616 + u * u * 546,
        ]);
      }
      drawMarkerStroke(ctx2d, rail1, bs, cw * 0.8, BLACK_INK, dens * 0.9, bp, 151);
      drawMarkerStroke(ctx2d, rail2, bs, cw * 0.8, BLACK_INK, dens * 0.9, bp, 152);
      // Overhead catenary wires
      drawMarkerStroke(ctx2d, [[54, 156], [568, 174], [1220, 124]], bs, cw * 0.42, BLACK_INK, dens * 0.75, bp, 153);
      drawMarkerStroke(ctx2d, [[270, 148], [578, 174]], bs, cw * 0.35, BLACK_INK, dens * 0.6, bp, 154);
    }

    // Hero Vintage Tram in dynamic 3/4 cornering perspective
    const bt = st.blackTram;
    if (bt > 0.01) {
      // Front face of tram (facing bottom-left)
      const frontBox = [[332, 266], [526, 250], [534, 520], [326, 540], [332, 266]];
      // Right receding side wall of tram
      const sideBox = [[526, 250], [872, 294], [866, 492], [534, 520]];
      // Rounded roof dome
      const roof = [[342, 266], [372, 232], [516, 222], [852, 270], [872, 294]];
      // Pantograph diamond reaching overhead wire
      const panto = [[572, 236], [536, 198], [584, 173], [634, 198], [596, 238]];

      drawMarkerStroke(ctx2d, frontBox, bt, cw * 1.15, BLACK_INK, dens, bp, 201);
      drawMarkerStroke(ctx2d, sideBox, bt, cw * 1.05, BLACK_INK, dens, bp, 202);
      drawMarkerStroke(ctx2d, roof, bt, cw * 0.95, BLACK_INK, dens, bp, 203);
      drawMarkerStroke(ctx2d, panto, bt, cw * 0.75, BLACK_INK, dens, bp, 204);

      // Front windshield + destination box + single round headlight
      drawMarkerStroke(ctx2d, [[354, 298], [504, 286], [508, 392], [352, 404], [354, 298]], bt, cw * 0.85, BLACK_INK, dens, bp, 205);
      drawMarkerStroke(ctx2d, [[428, 292], [430, 398]], bt, cw * 0.65, BLACK_INK, dens, bp, 206);
      // Destination sign box
      drawMarkerStroke(ctx2d, [[382, 254], [478, 246], [478, 274], [382, 282], [382, 254]], bt, cw * 0.65, BLACK_INK, dens, bp, 207);
      // Headlight circle
      const hlPts = [];
      for (let i = 0; i <= 16; i++) {
        const a = (i / 16) * TAU;
        hlPts.push([432 + Math.cos(a) * 18, 466 + Math.sin(a) * 18]);
      }
      drawMarkerStroke(ctx2d, hlPts, bt, cw * 0.8, BLACK_INK, dens, bp, 208);

      // Side passenger windows (4 bays receding along perspective)
      for (let k = 0; k < 4; k++) {
        const u0 = 0.08 + k * 0.22;
        const u1 = u0 + 0.17;
        const x0 = lerp(530, 864, u0), x1 = lerp(530, 864, u1);
        const yT0 = lerp(290, 318, u0), yT1 = lerp(290, 318, u1);
        const yB0 = lerp(392, 402, u0), yB1 = lerp(392, 402, u1);
        drawMarkerStroke(ctx2d, [[x0, yT0], [x1, yT1], [x1, yB1], [x0, yB0], [x0, yT0]], bt, cw * 0.72, BLACK_INK, dens, bp, 220 + k);
      }

      // Undercarriage bogie & wheels
      drawMarkerStroke(ctx2d, [[348, 540], [348, 566], [516, 550], [516, 522]], bt, cw * 0.9, BLACK_INK, dens, bp, 230);
      drawMarkerStroke(ctx2d, [[548, 522], [846, 496], [846, 518], [548, 546]], bt, cw * 0.9, BLACK_INK, dens, bp, 231);
    }

    // 3. ACT 2 — COBALT BLUE MARKER: Cool shadows, window streaks, street shade & route specs
    const cs = st.cobaltShadow;
    if (cs > 0.01) {
      // Broad diagonal chisel-tip cobalt shadow strokes across receding right wall (overlap darkens!)
      for (let k = 0; k < 7; k++) {
        const pLocal = clamp(cs * 1.4 - k * 0.08, 0, 1);
        const sx = 548 + k * 46;
        drawChiselBand(ctx2d, sx, 286 + k * 4, sx - 24, 502 - k * 3, cw * 4.8, cobalt, pLocal, dens * 0.62);
      }
      // Cool cast shadow under tram on street corner
      drawChiselBand(ctx2d, 318, 564, 874, 520, cw * 6.2, cobalt, cs, dens * 0.70);
      drawChiselBand(ctx2d, 384, 588, 790, 554, cw * 4.4, cobalt, clamp(cs * 1.2 - 0.15, 0, 1), dens * 0.55);
      // Windshield diagonal reflection streaks
      drawChiselBand(ctx2d, 366, 392, 422, 304, cw * 3.0, cobalt, cs, dens * 0.45);
      drawChiselBand(ctx2d, 444, 386, 494, 298, cw * 2.6, cobalt, cs, dens * 0.40);
      // Cool architectural side shadow on right corner building
      drawChiselBand(ctx2d, 902, 206, 902, 478, cw * 5.2, cobalt, cs, dens * 0.36);
      drawChiselBand(ctx2d, 926, 200, 926, 480, cw * 4.2, cobalt, cs, dens * 0.28);
    }

    if (st.cobaltSpec > 0.02) {
      ctx2d.save();
      const sp = st.cobaltSpec;
      ctx2d.beginPath();
      ctx2d.rect(916, 594, 320 * sp, 108);
      ctx2d.clip();
      ctx2d.fillStyle = cobalt;
      ctx2d.font = '700 20px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillText('LINE 07 · 环城电车', 922, 600);
      ctx2d.font = '600 15px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillText('V = 18 km/h  ·  冷影蓝标定', 922, 630);
      ctx2d.fillText('轨距 1435 mm · 街角入弯', 922, 654);
      ctx2d.restore();
    }

    // 4. ACT 3 — VERMILION RED MARKER: Focal tram stripe, dynamic cornering arrows & title stamp
    const rs = st.redStripe;
    if (rs > 0.01) {
      // Vibrant vermilion waist stripe wrapping front -> side of tram
      drawChiselBand(ctx2d, 330, 422, 532, 404, cw * 5.2, vermilion, rs, dens * 0.92);
      drawChiselBand(ctx2d, 532, 404, 868, 412, cw * 4.4, vermilion, clamp(rs * 1.3 - 0.2, 0, 1), dens * 0.88);
      // Destination sign highlight
      drawChiselBand(ctx2d, 386, 266, 474, 258, cw * 3.4, vermilion, rs, dens * 0.85);
      // Red bumper accent
      drawChiselBand(ctx2d, 332, 520, 526, 502, cw * 2.8, vermilion, rs, dens * 0.90);
    }

    const ra = st.redArrows;
    if (ra > 0.01) {
      // Dynamic curved cornering motion arrow sweeping below tram front
      const arrowPts = [];
      for (let i = 0; i <= 18; i++) {
        const u = i / 18;
        const inv = 1 - u;
        arrowPts.push([
          inv * inv * 620 + 2 * inv * u * 405 + u * u * 184,
          inv * inv * 604 + 2 * inv * u * 646 + u * u * 598,
        ]);
      }
      drawMarkerStroke(ctx2d, arrowPts, ra, cw * 1.35, vermilion, dens, bp, 401);
      if (ra > 0.72) {
        const tip = arrowPts[arrowPts.length - 1];
        drawMarkerStroke(ctx2d, [[tip[0] + 24, tip[1] - 16], tip, [tip[0] + 26, tip[1] + 18]], smoothstep(0.72, 1.0, ra), cw * 1.35, vermilion, dens, bp, 402);
      }
      // Focal vermilion callout label cleanly above curved arrow
      if (ra > 0.45) {
        const lp = smoothstep(0.45, 1.0, ra);
        ctx2d.save();
        ctx2d.globalAlpha = lp;
        ctx2d.fillStyle = vermilion;
        ctx2d.font = '700 22px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'middle';
        ctx2d.fillText('R = 24 m 弯道切线', 96, 542);
        ctx2d.restore();
      }
    }

    // 5. Title Block & Page Badge (ZERO boil on text! Crisp hand-lettered stamp)
    const headP = smoothstep(0.05, 0.95, st.blackStreet);
    if (headP > 0.02) {
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(48, 22, 680 * headP, 102);
      ctx2d.clip();
      ctx2d.fillStyle = BLACK_INK;
      ctx2d.font = '700 38px "NotoSansSC", sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillText('速写工坊 · 城市电车三色速写', 54, 28);
      ctx2d.fillStyle = cobalt;
      ctx2d.font = '600 14px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillText('TRI-INK MARKER  ·  黑结构 / 钴蓝冷影 / 朱红动势  ·  24 FPS', 56, 78);
      ctx2d.restore();

      // Top-right circled page badge
      ctx2d.save();
      ctx2d.strokeStyle = BLACK_INK;
      ctx2d.lineWidth = 3.2;
      ctx2d.beginPath();
      ctx2d.arc(W - 64, 58, 24, 0, TAU);
      ctx2d.stroke();
      ctx2d.fillStyle = BLACK_INK;
      ctx2d.font = '700 20px "Barlow", sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillText('04', W - 64, 59);
      ctx2d.restore();
    }

    // Final Vermilion Stamp & Tri-Ink Swatch Legend (Bottom-Left)
    if (st.titleStamp > 0.02) {
      ctx2d.save();
      const sp = st.titleStamp;
      ctx2d.beginPath();
      ctx2d.rect(48, H - 64, 440 * sp, 48);
      ctx2d.clip();
      const swatches = [
        { col: BLACK_INK, name: '碳黑 · 结构' },
        { col: cobalt, name: '钴蓝 · 冷影' },
        { col: vermilion, name: '朱红 · 动势' },
      ];
      for (let k = 0; k < 3; k++) {
        const sx = 54 + k * 136;
        ctx2d.fillStyle = swatches[k].col;
        ctx2d.fillRect(sx, H - 48, 24, 14);
        ctx2d.fillStyle = BLACK_INK;
        ctx2d.font = '700 15px "NotoSansSC", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'middle';
        ctx2d.fillText(swatches[k].name, sx + 32, H - 41);
      }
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
    const paperRgb = parseHexColor(p.paperTint, [250, 249, 245]);
    const cobRgb = parseHexColor(p.cobaltInk, [33, 85, 168]);
    const redRgb = parseHexColor(p.vermilionInk, [217, 56, 41]);
    const blkRgb = [28, 30, 36];

    // Nonlinear Beer-Lambert tri-ink density transmission on matte white paper
    const out = new Uint8ClampedArray(rgba.length);
    const dens = p.inkDensity;
    const redRevealX = Math.round(lerp(0.18, 0.95, st.u) * w);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const lum = rgbLuma(r, g, b);

        // Density separation into 3 marker channels: Black (dark/edge), Cobalt (cool), Vermilion (warm)
        const dBlack = clamp((0.46 - lum) * 2.4, 0, 1.4) * dens;
        const dBlue = clamp(((b - r) / 255 + 0.12) * 1.8, 0, 1.2) * dens * (lum < 0.85 ? 1 : 0);
        const dRed = x <= redRevealX ? clamp(((r - b) / 255 - 0.14) * 2.2, 0, 1.3) * dens : 0;

        // Nonlinear transmission T = exp(-density * absorption)
        const tB = Math.exp(-dBlack * 1.9);
        const tC = Math.exp(-dBlue * 1.35);
        const tR = Math.exp(-dRed * 1.55);

        let cr = paperRgb[0] * tB + blkRgb[0] * (1 - tB);
        let cg = paperRgb[1] * tB + blkRgb[1] * (1 - tB);
        let cb = paperRgb[2] * tB + blkRgb[2] * (1 - tB);

        cr = (cr * lerp(255, cobRgb[0], 1 - tC)) / 255;
        cg = (cg * lerp(255, cobRgb[1], 1 - tC)) / 255;
        cb = (cb * lerp(255, cobRgb[2], 1 - tC)) / 255;

        cr = (cr * lerp(255, redRgb[0], 1 - tR)) / 255;
        cg = (cg * lerp(255, redRgb[1], 1 - tR)) / 255;
        cb = (cb * lerp(255, redRgb[2], 1 - tR)) / 255;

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
