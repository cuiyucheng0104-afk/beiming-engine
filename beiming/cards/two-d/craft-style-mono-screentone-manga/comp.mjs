// bm/mono-screentone-manga comp implementation:
// 100% pure-code 10s film "雨夜屋脊 · 拔刀一闪" + strict 3-color zero-gray 45-deg halftone pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyHalftoneScreentone, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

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

/** Build a tileable strict 1-bit 45-degree circular halftone screentone CanvasPattern. */
function makeScreentonePattern(ctx, cellPx, coverage, inkHex, paperHex) {
  const s = Math.max(8, Math.round(cellPx * 2));
  const tile = makeOffscreenCanvas(ctx, s, s);
  if (!tile) return inkHex;
  const g = tile.getContext('2d');
  const img = g.createImageData(s, s);
  const ink = parseHexColor(inkHex, [18, 18, 21]);
  const pap = parseHexColor(paperHex, [246, 242, 232]);
  const centers = [[0, 0], [s, 0], [0, s], [s, s], [s * 0.5, s * 0.5]];
  const invertDots = coverage > 0.5;
  const areaFrac = invertDots ? (1 - coverage) : coverage;
  const dotR = Math.sqrt((areaFrac * (s * s * 0.5)) / Math.PI);

  for (let y = 0, i = 0; y < s; y++) {
    for (let x = 0; x < s; x++, i += 4) {
      let minD = 1e9;
      for (let c = 0; c < centers.length; c++) {
        const d = Math.hypot(x + 0.5 - centers[c][0], y + 0.5 - centers[c][1]);
        if (d < minD) minD = d;
      }
      const inDot = minD <= dotR;
      const isInk = invertDots ? !inDot : inDot;
      const col = isInk ? ink : pap;
      img.data[i] = col[0];
      img.data[i + 1] = col[1];
      img.data[i + 2] = col[2];
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function drawPolygonClip(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function drawSpeedlines(ctx, cx, cy, innerR, outerR, count, boilTick, ink, seed) {
  ctx.save();
  ctx.fillStyle = ink;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU + (hash2d(i, boilTick, seed) - 0.5) * 0.045;
    const r0 = innerR * (0.76 + hash2d(i + 17, boilTick, seed + 13) * 0.52);
    const halfW = (0.004 + hash2d(i + 53, boilTick, seed + 29) * 0.011);
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a - halfW) * outerR, cy + Math.sin(a - halfW) * outerR);
    ctx.lineTo(cx + Math.cos(a + halfW) * outerR, cy + Math.sin(a + halfW) * outerR);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawMangaRain(ctx, x, y, w, h, count, boilTick, ink, paper, seed) {
  ctx.save();
  ctx.lineCap = 'butt';
  for (let i = 0; i < count; i++) {
    const rx = x + hash2d(i, boilTick, seed) * (w + 120) - 40;
    const ry = y + hash2d(i + 91, boilTick, seed + 7) * h;
    const len = 34 + hash1d(i, seed + 41) * 76;
    ctx.strokeStyle = i % 3 === 0 ? paper : ink;
    ctx.lineWidth = i % 4 === 0 ? 2.5 : 1.4;
    ctx.beginPath();
    ctx.moveTo(rx, ry);
    ctx.lineTo(rx - len * 0.24, ry + len);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRooftopRidge(ctx, x0, y0, x1, y1, ridgeDip, ink, paper, toneMid) {
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5 + ridgeDip;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x0 - 30, y0 - 18);
  ctx.quadraticCurveTo(mx, my, x1 + 30, y1 - 24);
  ctx.lineTo(x1 + 50, y1 + 320);
  ctx.lineTo(x0 - 50, y0 + 320);
  ctx.closePath();
  ctx.fillStyle = ink;
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(x0 - 18, y0 - 8);
  ctx.quadraticCurveTo(mx, my + 8, x1 + 18, y1 - 12);
  ctx.lineTo(x1 + 24, y1 + 66);
  ctx.quadraticCurveTo(mx, my + 78, x0 - 24, y0 + 62);
  ctx.closePath();
  ctx.fillStyle = toneMid;
  ctx.fill();

  ctx.strokeStyle = paper;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x0 - 22, y0 - 14);
  ctx.quadraticCurveTo(mx, my + 2, x1 + 22, y1 - 18);
  ctx.stroke();

  ctx.strokeStyle = ink;
  ctx.lineWidth = 3.2;
  for (let s = 1; s < 22; s++) {
    const u = s / 22;
    const rx = (1 - u) * (1 - u) * x0 + 2 * (1 - u) * u * mx + u * u * x1;
    const ry = (1 - u) * (1 - u) * y0 + 2 * (1 - u) * u * my + u * u * y1;
    ctx.beginPath();
    ctx.moveTo(rx, ry + 4);
    ctx.lineTo(rx - 14 + u * 28, ry + 78);
    ctx.stroke();
  }
  ctx.fillStyle = ink;
  ctx.beginPath();
  ctx.moveTo(x0 - 22, y0 - 12);
  ctx.quadraticCurveTo(x0 - 52, y0 - 46, x0 - 64, y0 - 68);
  ctx.quadraticCurveTo(x0 - 26, y0 - 40, x0 + 18, y0 - 6);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Draw expressive calligraphic brush-ink swordsman silhouette with billowing wind-whipped cloak. */
function drawSwordsman(ctx, cx, cy, scale, pose, boilTick, ink, paper, accent, glintP = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  const flutter = Math.sin(boilTick * 0.9) * (pose === 2 ? 3 : 10);
  const lean = pose === 1 ? 34 : pose === 0 ? -8 : 2;
  const hx = lean + (pose === 1 ? 26 : 0);
  const hy = pose === 0 ? -136 : pose === 1 ? -122 : -154;

  const drawSilhouette = (color, pad) => {
    ctx.fillStyle = color;
    // Flowing calligraphic wind-whipped cloak (haori) with sweeping curved tail
    const tailX = pose === 1 ? -210 : pose === 2 ? -132 : -158;
    ctx.beginPath();
    ctx.moveTo(lean - 22, hy + 18);
    ctx.bezierCurveTo(lean - 82, hy + 14 + flutter, tailX * 0.72, hy + 52 - flutter, tailX - pad, hy + 88 + flutter * 1.2);
    ctx.quadraticCurveTo(tailX * 0.56, hy + 110 + flutter * 0.5, tailX * 0.76 - pad, hy + 132 + flutter);
    ctx.quadraticCurveTo(lean - 64, hy + 150, lean - 30, 12);
    ctx.lineTo(lean + 38 + pad, 6);
    ctx.quadraticCurveTo(lean + 36, hy + 68, lean + 26, hy + 18);
    ctx.closePath();
    ctx.fill();

    // Warrior stance hakama legs with natural knee bend
    ctx.beginPath();
    ctx.moveTo(lean - 32, -10);
    ctx.quadraticCurveTo(lean - 66 - pad, 22, lean - (pose === 1 ? 82 : 52) - pad, 64 + pad);
    ctx.lineTo(lean - 18, 64 + pad);
    ctx.lineTo(lean + 4, 10);
    ctx.lineTo(lean + (pose === 1 ? 88 : 48) + pad, 64 + pad);
    ctx.lineTo(lean + 26, 64 + pad);
    ctx.quadraticCurveTo(lean + 44 + pad, 22, lean + 30, -10);
    ctx.closePath();
    ctx.fill();

    // Extended strike arm during iaido lunge (pose === 1)
    if (pose === 1) {
      ctx.beginPath();
      ctx.moveTo(lean + 16, hy + 38);
      ctx.lineTo(lean + 84 + pad, hy + 20 - pad);
      ctx.lineTo(lean + 88 + pad, hy + 38 + pad);
      ctx.lineTo(lean + 20, hy + 64);
      ctx.closePath();
      ctx.fill();
    }

    // Wide conical bamboo rain hat (斗笠)
    ctx.beginPath();
    ctx.moveTo(hx - 82 - pad, hy + 20);
    ctx.quadraticCurveTo(hx, hy - 36 - pad, hx + 82 + pad, hy + 20);
    ctx.quadraticCurveTo(hx, hy + 5, hx - 82 - pad, hy + 20);
    ctx.closePath();
    ctx.fill();
  };

  // Crisp paper-white pop-out silhouette rim ("白边出格") then solid sumi ink fill
  drawSilhouette(paper, 5);
  drawSilhouette(ink, 0);

  // Moonlight hat edge highlight & subtle crisp white waist sash line
  ctx.strokeStyle = paper;
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.moveTo(hx - 64, hy + 13);
  ctx.quadraticCurveTo(hx, hy - 22, hx + 58, hy + 11);
  ctx.stroke();
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(lean - 22, -16);
  ctx.quadraticCurveTo(lean + 4, -10, lean + 26, -18);
  ctx.stroke();

  // Katana blade / scabbard
  ctx.strokeStyle = paper;
  ctx.lineWidth = 7;
  ctx.beginPath();
  if (pose === 1) {
    ctx.moveTo(lean + 74, hy + 26);
    ctx.lineTo(lean + 235, hy - 42);
  } else {
    ctx.moveTo(lean - 72, -38);
    ctx.lineTo(lean + 60, -68);
  }
  ctx.stroke();
  ctx.strokeStyle = pose === 1 ? accent : ink;
  ctx.lineWidth = pose === 1 ? 4.0 : 3.4;
  ctx.stroke();

  // Act 3 calm sheathing spark ("叮!") at scabbard mouth
  if (pose === 2 && glintP > 0.05) {
    const gx = lean + 54, gy = -66, s = 28 * glintP;
    ctx.fillStyle = paper;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(gx, gy - s); ctx.lineTo(gx + 5, gy - 5); ctx.lineTo(gx + s * 1.2, gy);
    ctx.lineTo(gx + 5, gy + 5); ctx.lineTo(gx, gy + s); ctx.lineTo(gx - 5, gy + 5);
    ctx.lineTo(gx - s * 1.2, gy); ctx.lineTo(gx - 5, gy - 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw tapered curved calligraphic samurai slash crescent (razor-pointed ends, arched ABOVE swordsman's hat!). */
function drawCrescentSlash(ctx, p0, pc, p1, uStart, uEnd, maxHalfW, fillCol) {
  if (uEnd <= uStart + 0.01) return;
  const steps = 28;
  const upper = [], lower = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const u = lerp(uStart, uEnd, f);
    const inv = 1 - u;
    const x = inv * inv * p0[0] + 2 * inv * u * pc[0] + u * u * p1[0];
    const y = inv * inv * p0[1] + 2 * inv * u * pc[1] + u * u * p1[1];
    const tx = 2 * inv * (pc[0] - p0[0]) + 2 * u * (p1[0] - pc[0]);
    const ty = 2 * inv * (pc[1] - p0[1]) + 2 * u * (p1[1] - pc[1]);
    const tl = Math.max(1e-4, Math.hypot(tx, ty));
    const nx = -ty / tl, ny = tx / tl;
    const taper = Math.sin(f * Math.PI);
    const hw = maxHalfW * Math.pow(taper, 0.72);
    upper.push([x + nx * hw, y + ny * hw]);
    lower.push([x - nx * hw, y - ny * hw]);
  }
  ctx.fillStyle = fillCol;
  ctx.beginPath();
  ctx.moveTo(upper[0][0], upper[0][1]);
  for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i][0], upper[i][1]);
  for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1]);
  ctx.closePath();
  ctx.fill();
}

function drawTripleOutlineSfx(ctx, text, x, y, fontPx, rotRad, boilTick, ink, paper) {
  ctx.save();
  const bx = (hash1d(boilTick, 901) - 0.5) * 4.5;
  const by = (hash1d(boilTick + 19, 901) - 0.5) * 4.5;
  ctx.translate(x + bx, y + by);
  ctx.rotate(rotRad + (hash1d(boilTick + 43, 901) - 0.5) * 0.035);
  ctx.font = `400 ${fontPx}px "MaShanZheng", "NotoSansSC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(14, fontPx * 0.16);
  ctx.strokeText(text, 0, 0);
  ctx.strokeStyle = paper;
  ctx.lineWidth = Math.max(8, fontPx * 0.095);
  ctx.strokeText(text, 0, 0);
  ctx.fillStyle = ink;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let tones = null;
  let toneKey = '';

  function ensureTones(ctx2d, p, inverted) {
    const ink = inverted ? p.paperColor : p.inkColor;
    const pap = inverted ? p.inkColor : p.paperColor;
    const key = `${p.dotCellPx}|${ink}|${pap}`;
    if (!tones || toneKey !== key) {
      tones = {
        ink,
        paper: pap,
        t18: makeScreentonePattern(ctx2d, p.dotCellPx, 0.18, ink, pap),
        t38: makeScreentonePattern(ctx2d, p.dotCellPx, 0.38, ink, pap),
        t66: makeScreentonePattern(ctx2d, p.dotCellPx, 0.66, ink, pap),
        t82: makeScreentonePattern(ctx2d, p.dotCellPx, 0.82, ink, pap),
      };
      toneKey = key;
    }
    return tones;
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const T = ensureTones(ctx2d, p, st.impactFlash);
    const ink = T.ink, paper = T.paper, accent = p.accentColor;
    const bt = st.boilTick;

    const sx = st.shakeAmp > 0.1 ? (hash1d(st.frame, 307) - 0.5) * 2 * st.shakeAmp : 0;
    const sy = st.shakeAmp > 0.1 ? (hash1d(st.frame + 73, 307) - 0.5) * 2 * st.shakeAmp : 0;

    ctx2d.save();
    ctx2d.fillStyle = paper;
    ctx2d.fillRect(0, 0, W, H);
    ctx2d.translate(sx, sy);

    const pad = 26;
    const gutter = 15;
    const spread = st.spreadOpen;

    // --- PHASE A: MULTI-PANEL MANGA PAGE (Act 1 & Act 2 Pre-Strike) ---
    if (spread < 0.98) {
      const splitTop = Math.round(lerp(W * 0.61, W - pad + 40, spread));
      const splitBot = Math.round(lerp(W * 0.57, W - pad + 40, spread));
      const midY = Math.round(H * 0.45);

      // PANEL 1 (Top-Right — R->L Beat 1: Moonlit Tiled Eaves + Dense Halftone Rain)
      const p1 = [[splitTop + gutter, pad], [W - pad, pad], [W - pad, midY - 14], [splitTop + gutter - 12, midY + 10]];
      if (st.panel1Wipe > 0.01) {
        ctx2d.save();
        drawPolygonClip(ctx2d, p1);
        ctx2d.clip();
        const wipeL = lerp(W - pad, splitTop, st.panel1Wipe);
        ctx2d.beginPath();
        ctx2d.rect(wipeL, pad, W - wipeL, midY);
        ctx2d.clip();
        ctx2d.fillStyle = T.t66;
        ctx2d.fillRect(splitTop, pad, W - splitTop, midY + 20);
        ctx2d.fillStyle = paper;
        ctx2d.beginPath();
        ctx2d.arc(W - 142, pad + 108, 66, 0, TAU);
        ctx2d.fill();
        drawRooftopRidge(ctx2d, splitTop + 10, midY - 16, W - pad, midY - 46, -24, ink, paper, T.t38);
        drawMangaRain(ctx2d, splitTop, pad, W - splitTop, midY, 44, bt, ink, paper, 111);
        ctx2d.restore();
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 5;
        drawPolygonClip(ctx2d, p1);
        ctx2d.stroke();
      }

      // PANEL 2 (Bottom-Right — Beat 2: Close-up Conical Hat & Katana Hilt!)
      const p2 = [[splitTop + gutter - 14, midY + gutter + 10], [W - pad, midY + gutter - 14], [W - pad, H - pad], [splitBot + gutter, H - pad]];
      if (st.panel2Wipe > 0.01) {
        ctx2d.save();
        drawPolygonClip(ctx2d, p2);
        ctx2d.clip();
        const wipeY = lerp(midY, H - pad + 10, st.panel2Wipe);
        ctx2d.beginPath();
        ctx2d.rect(splitBot, midY, W - splitBot, wipeY - midY);
        ctx2d.clip();
        ctx2d.fillStyle = T.t38;
        ctx2d.fillRect(splitBot, midY, W - splitBot, H - midY);
        const fcx = W - 220, fcy = H - 185;
        drawSpeedlines(ctx2d, fcx, fcy, 44, 420, 48, bt, ink, 223);
        ctx2d.fillStyle = ink;
        ctx2d.beginPath();
        ctx2d.moveTo(splitBot - 10, midY + 95);
        ctx2d.quadraticCurveTo(fcx + 15, midY + 28, W - pad + 20, midY + 128);
        ctx2d.lineTo(W - pad + 20, midY - 20);
        ctx2d.lineTo(splitBot - 10, midY - 20);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.fillStyle = paper;
        ctx2d.beginPath();
        ctx2d.moveTo(fcx - 16, midY + 126);
        ctx2d.lineTo(fcx + 48, midY + 114);
        ctx2d.lineTo(fcx + 28, midY + 132);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.save();
        ctx2d.translate(fcx - 20, H - 125);
        ctx2d.rotate(-0.34);
        ctx2d.fillStyle = paper;
        ctx2d.fillRect(-168, -22, 340, 44);
        ctx2d.fillStyle = ink;
        ctx2d.fillRect(-162, -16, 328, 32);
        ctx2d.fillStyle = paper;
        for (let d = -120; d <= 70; d += 26) {
          ctx2d.beginPath();
          ctx2d.moveTo(d, -10); ctx2d.lineTo(d + 11, 0); ctx2d.lineTo(d, 10); ctx2d.lineTo(d - 11, 0);
          ctx2d.closePath();
          ctx2d.fill();
        }
        ctx2d.fillStyle = ink;
        ctx2d.fillRect(88, -36, 14, 72);
        if (st.tensionP > 0.2) {
          const sp = st.tensionP * 48;
          ctx2d.fillStyle = accent;
          ctx2d.beginPath();
          ctx2d.moveTo(108, -sp); ctx2d.lineTo(116, -6); ctx2d.lineTo(108 + sp * 1.4, 0);
          ctx2d.lineTo(116, 6); ctx2d.lineTo(108, sp); ctx2d.lineTo(100, 6);
          ctx2d.lineTo(108 - sp * 0.7, 0); ctx2d.lineTo(100, -6);
          ctx2d.closePath();
          ctx2d.fill();
        }
        ctx2d.restore();
        ctx2d.restore();
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 5;
        drawPolygonClip(ctx2d, p2);
        ctx2d.stroke();
      }

      // PANEL 3 (Left Hero Tall Panel — Waiting subtle halftone preview -> Full ink wipe!)
      const p3 = [[pad, pad], [splitTop, pad], [splitBot, H - pad], [pad, H - pad]];
      if (st.panel3Wipe > 0.01) {
        ctx2d.save();
        drawPolygonClip(ctx2d, p3);
        ctx2d.clip();
        const wipeR = lerp(pad, splitTop + 20, st.panel3Wipe);
        ctx2d.beginPath();
        ctx2d.rect(pad, pad, wipeR - pad, H - pad * 2);
        ctx2d.clip();
        ctx2d.fillStyle = T.t66;
        ctx2d.fillRect(pad, pad, splitTop, H - pad * 2);
        ctx2d.fillStyle = T.t82;
        ctx2d.fillRect(pad, pad, splitTop, 175);
        ctx2d.fillStyle = T.t18;
        ctx2d.fillRect(pad, H * 0.44, splitTop, 210);
        ctx2d.fillStyle = paper;
        ctx2d.beginPath();
        ctx2d.arc(pad + 235, pad + 215, 118, 0, TAU);
        ctx2d.fill();
        drawRooftopRidge(ctx2d, pad - 10, H * 0.73, splitBot + 30, H * 0.76, -38, ink, paper, T.t38);
        drawSwordsman(ctx2d, pad + 355, H * 0.65, 1.02, 0, bt, ink, paper, accent);
        if (st.tensionP > 0.15) {
          drawSpeedlines(ctx2d, pad + 355, H * 0.56, 170, 560, Math.round(32 + st.tensionP * 44), bt, ink, 313);
        }
        drawMangaRain(ctx2d, pad, pad, splitTop, H - pad * 2, 65, bt, ink, paper, 419);
        ctx2d.restore();
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 5;
        drawPolygonClip(ctx2d, p3);
        ctx2d.stroke();
      } else {
        // Stylistic waiting manga panel with light 18% rain-mist halftone & dashed ink border
        ctx2d.save();
        drawPolygonClip(ctx2d, p3);
        ctx2d.fillStyle = T.t18;
        ctx2d.fill();
        ctx2d.clip();
        drawMangaRain(ctx2d, pad, pad, splitTop, H - pad * 2, 30, bt, ink, paper, 431);
        ctx2d.restore();
        ctx2d.save();
        ctx2d.setLineDash([14, 10]);
        ctx2d.strokeStyle = ink;
        ctx2d.lineWidth = 3.2;
        drawPolygonClip(ctx2d, p3);
        ctx2d.stroke();
        ctx2d.restore();
      }

      if (st.tensionP > 0.35 && spread < 0.25) {
        drawTripleOutlineSfx(ctx2d, '锵!!', splitTop + 12, midY + 4, 88, -0.14, bt, ink, paper);
      }
    }

    // --- PHASE B: DOUBLE-PAGE SPREAD CLIMAX & ACT 3 "MA" HERO COMPOSITION ---
    if (spread > 0.02) {
      const m = pad;
      const spreadW = lerp(W * 0.62, W - m * 2, spread);
      const box = [[m, m], [m + spreadW, m], [m + spreadW, H - m], [m, H - m]];

      ctx2d.save();
      drawPolygonClip(ctx2d, box);
      ctx2d.clip();

      // Stratified 45-deg halftone storm night sky
      ctx2d.fillStyle = T.t82;
      ctx2d.fillRect(m, m, W - m * 2, H * 0.26);
      ctx2d.fillStyle = T.t66;
      ctx2d.fillRect(m, H * 0.26, W - m * 2, H * 0.30);
      ctx2d.fillStyle = T.t18;
      ctx2d.fillRect(m, H * 0.56, W - m * 2, H * 0.44);

      // Giant carved pure paper-white full moon behind the ridge
      ctx2d.fillStyle = paper;
      ctx2d.beginPath();
      ctx2d.arc(W * 0.56, H * 0.35, 148, 0, TAU);
      ctx2d.fill();

      if (st.aftermathP < 0.85) {
        const lineCount = Math.round(lerp(96, 16, st.aftermathP));
        drawSpeedlines(ctx2d, W * 0.50, H * 0.48, lerp(165, 340, st.aftermathP), 820, lineCount, bt, ink, 509);
      }

      drawRooftopRidge(ctx2d, m - 10, H * 0.74, W - m + 10, H * 0.78, -56, ink, paper, T.t38);

      const pose = st.aftermathP > 0.55 ? 2 : 1;
      const heroX = lerp(W * 0.41, W * 0.46, st.aftermathP);
      drawSwordsman(ctx2d, heroX, H * 0.65, 1.15, pose, bt, ink, paper, accent, st.sheathGlint);

      drawMangaRain(ctx2d, m, m, W - m * 2, H - m * 2, st.freezeStillness ? 46 : 90, bt, ink, paper, 617);
      ctx2d.restore();

      ctx2d.strokeStyle = ink;
      ctx2d.lineWidth = 6;
      drawPolygonClip(ctx2d, box);
      ctx2d.stroke();

      // ONE SWEEPING CALLIGRAPHIC VERMILION CRESCENT SLASH arching cleanly over the rooftop ("白边出格")!
      if (st.slashDraw > 0.02 && st.slashRetract < 0.96) {
        const p0 = [W * 0.04, H * 0.62];
        const pc = [W * 0.50, H * 0.14];
        const p1 = [W * 0.96, H * 0.24];
        const u0 = lerp(0.0, 0.72, st.slashRetract);
        const u1 = clamp(st.slashDraw, u0 + 0.02, 1.0);
        const thick = lerp(1.0, 0.42, st.aftermathP);
        ctx2d.save();
        drawCrescentSlash(ctx2d, p0, pc, p1, u0, u1, 30 * thick, paper);
        drawCrescentSlash(ctx2d, p0, pc, p1, u0, u1, 22 * thick, ink);
        drawCrescentSlash(ctx2d, p0, pc, p1, u0, u1, 15 * thick, accent);
        drawCrescentSlash(ctx2d, p0, pc, p1, u0, u1, 3.8 * thick, paper);

        // Sliced raindrops exploding outward along the arc in Act 2
        if (st.aftermathP < 0.65) {
          ctx2d.fillStyle = paper;
          ctx2d.strokeStyle = ink;
          ctx2d.lineWidth = 2;
          for (let k = 0; k < 14; k++) {
            const u = 0.14 + (k / 14) * 0.74 * st.slashDraw;
            const inv = 1 - u;
            const px = inv * inv * p0[0] + 2 * inv * u * pc[0] + u * u * p1[0];
            const py = inv * inv * p0[1] + 2 * inv * u * pc[1] + u * u * p1[1];
            const off = (k % 2 === 0 ? -1 : 1) * (24 + hash1d(k, 733) * 32);
            ctx2d.beginPath();
            ctx2d.moveTo(px, py + off);
            ctx2d.lineTo(px + 13, py + off - 4);
            ctx2d.lineTo(px - 8, py + off + 9);
            ctx2d.closePath();
            ctx2d.fill();
            ctx2d.stroke();
          }
        }
        ctx2d.restore();
      }

      // Act 3 calm lingering vermilion blade embers drifting slowly across the moonlit sky
      if (st.slashRetract > 0.2) {
        const ep = smoothstep(0.2, 1.0, st.slashRetract);
        ctx2d.save();
        for (let k = 0; k < 6; k++) {
          const ex = W * (0.20 + k * 0.11) + ep * 38;
          const ey = H * (0.42 - k * 0.03) + Math.sin(k * 1.9 + ep * 2) * 16;
          ctx2d.fillStyle = paper;
          ctx2d.beginPath();
          ctx2d.moveTo(ex - 16, ey + 5); ctx2d.lineTo(ex + 16, ey - 7); ctx2d.lineTo(ex + 6, ey + 6);
          ctx2d.closePath();
          ctx2d.fill();
          ctx2d.fillStyle = accent;
          ctx2d.beginPath();
          ctx2d.moveTo(ex - 11, ey + 3); ctx2d.lineTo(ex + 12, ey - 5); ctx2d.lineTo(ex + 4, ey + 4);
          ctx2d.closePath();
          ctx2d.fill();
        }
        ctx2d.restore();
      }

      // Giant kinetic triple-outlined Chinese SFX ("一闪!!") slamming upper-left during peak strike!
      if (st.sfxSlam > 0.05 && st.aftermathP < 0.85) {
        const sfxScale = st.sfxSlam * (1 - smoothstep(0.55, 0.85, st.aftermathP));
        if (sfxScale > 0.08) {
          ctx2d.save();
          ctx2d.translate(W * 0.24, H * 0.24);
          ctx2d.scale(sfxScale, sfxScale);
          drawTripleOutlineSfx(ctx2d, '一闪!!', 0, 0, 122, -0.10, bt, ink, paper);
          ctx2d.restore();
        }
      }
    }

    // --- ACT 3 VERTICAL MANGA NARRATION BOX ("旁白框": R->L vertical CJK + stamped vermilion seal) ---
    if (st.plaqueWipe > 0.02) {
      const pw = st.plaqueWipe;
      const bx = W - 186, by = 48, bw = 132, bh = 312;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(bx - 12, by - 12, bw + 28, (bh + 28) * pw);
      ctx2d.clip();
      ctx2d.fillStyle = ink;
      ctx2d.fillRect(bx + 8, by + 8, bw, bh);
      ctx2d.fillStyle = paper;
      ctx2d.fillRect(bx, by, bw, bh);
      ctx2d.strokeStyle = ink;
      ctx2d.lineWidth = 4.5;
      ctx2d.strokeRect(bx, by, bw, bh);

      const col1 = ['雨', '夜', '屋', '脊'];
      const col2 = ['拔', '刀', '一', '闪'];
      ctx2d.fillStyle = ink;
      ctx2d.font = '700 42px "NotoSansSC", sans-serif';
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      for (let i = 0; i < col1.length; i++) {
        ctx2d.fillText(col1[i], bx + bw * 0.72, by + 48 + i * 56);
      }
      ctx2d.fillRect(bx + bw * 0.50 - 1, by + 26, 2, 224);
      const c2Count = Math.ceil(col2.length * st.plaqueCol2);
      for (let i = 0; i < c2Count; i++) {
        ctx2d.fillText(col2[i], bx + bw * 0.29, by + 48 + i * 56);
      }
      if (st.sealStamp > 0.05) {
        const sx0 = bx + 37, sy0 = by + bh - 33;
        ctx2d.save();
        ctx2d.translate(sx0, sy0);
        ctx2d.scale(st.sealStamp, st.sealStamp);
        ctx2d.fillStyle = accent;
        ctx2d.fillRect(-17, -17, 34, 34);
        ctx2d.fillStyle = paper;
        ctx2d.font = '400 24px "MaShanZheng", "NotoSansSC", sans-serif';
        ctx2d.fillText('斩', 0, 1);
        ctx2d.restore();
      }
      ctx2d.restore();

      const cw = 434, ch = 64, cx = 44, cy = H - 104;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(cx - 8, cy - 8, (cw + 22) * pw, ch + 22);
      ctx2d.clip();
      ctx2d.fillStyle = ink;
      ctx2d.fillRect(cx + 6, cy + 6, cw, ch);
      ctx2d.fillStyle = paper;
      ctx2d.fillRect(cx, cy, cw, ch);
      ctx2d.strokeStyle = ink;
      ctx2d.lineWidth = 3.5;
      ctx2d.strokeRect(cx, cy, cw, ch);
      ctx2d.fillStyle = accent;
      ctx2d.fillRect(cx, cy, 10, ch);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = ink;
      ctx2d.font = '700 23px "NotoSansSC", sans-serif';
      ctx2d.fillText('黑白漫画分格 · 45° 网点与单色专红', cx + 22, cy + 8);
      ctx2d.font = '500 13px "Barlow", sans-serif';
      ctx2d.fillText(`MONO SCREENTONE MANGA  ·  0-GRAY 1-BIT  ·  ${p.boilHz} HZ BOIL`, cx + 22, cy + 40);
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
    const ink = parseHexColor(p.inkColor, [18, 18, 21]);
    const pap = parseHexColor(p.paperColor, [246, 242, 232]);
    const acc = parseHexColor(p.accentColor, [217, 38, 28]);

    const out = applyHalftoneScreentone(rgba, [w, h], {
      cellSize: p.dotCellPx,
      angleDeg: 45,
      ink: st.impactFlash ? pap : ink,
      paper: st.impactFlash ? ink : pap,
      accent: acc,
      accentMinSat: 0.42,
      contrast: 1.18,
    });

    const borderInk = st.impactFlash ? pap : ink;
    const borderPap = st.impactFlash ? ink : pap;
    const bt = st.boilTick;
    const gutterX = Math.round(lerp(w * 0.62, w * 0.50, clamp(st.u, 0, 1)));
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
          out[i] = borderInk[0]; out[i + 1] = borderInk[1]; out[i + 2] = borderInk[2];
          continue;
        }
        if (Math.abs(x - gutterX) <= 1) {
          const c = x === gutterX ? borderPap : borderInk;
          out[i] = c[0]; out[i + 1] = c[1]; out[i + 2] = c[2];
          continue;
        }
        if (out[i] === acc[0] && out[i + 1] === acc[1] && out[i + 2] === acc[2]) continue;
        const lC = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        const iR = (y * w + Math.min(w - 1, x + 1)) * 4;
        const iD = (Math.min(h - 1, y + 1) * w + x) * 4;
        const grad = Math.abs(lC - rgbLuma(rgba[iR], rgba[iR + 1], rgba[iR + 2]))
          + Math.abs(lC - rgbLuma(rgba[iD], rgba[iD + 1], rgba[iD + 2]));
        const boilJitter = (hash2d(x, y, 701 + bt * 31) - 0.5) * 0.04;
        if (grad > 0.24 + boilJitter && lC < 0.72) {
          out[i] = borderInk[0]; out[i + 1] = borderInk[1]; out[i + 2] = borderInk[2];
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
      tones = null;
    },
  };
}
