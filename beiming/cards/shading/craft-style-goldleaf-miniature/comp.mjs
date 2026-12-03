// bm/goldleaf-miniature comp implementation:
// 10s pure-code film "金碧山海 · 鎏金微绘屏风" + pure-JS square-tiled gold-leaf specular mask filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const MALACHITE = '#246b56';
const MALACHITE_DARK = '#154437';
const AZURITE_MID = '#1d4678';
const VERMILION = '#c23626';
const VERMILION_DARK = '#7e2017';
const BOLE_RED = '#7b2a1e';
const INK_GALL = '#231712';
const LEAD_WHITE = '#f4edd9';
const PARCHMENT = '#efe3c5';
const PARCHMENT_EDGE = '#c9b184';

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

function buildGoldLeafTilePattern(ctx, tilePx, goldHex) {
  const sz = clamp(Math.round(tilePx), 12, 48);
  const grid = 4;
  const dim = sz * grid;
  const tile = makeOffscreenCanvas(ctx, dim, dim);
  if (!tile) return null;
  const g = tile.getContext('2d');
  const base = parseHexColor(goldHex, [214, 168, 60]);

  for (let ty = 0; ty < grid; ty++) {
    for (let tx = 0; tx < grid; tx++) {
      const h1 = hash2d(tx, ty, 401);
      const h2 = hash2d(tx, ty, 907);
      const r = clamp(Math.round(base[0] + (h1 - 0.5) * 28), 140, 232);
      const gr = clamp(Math.round(base[1] + (h2 - 0.5) * 24), 108, 198);
      const b = clamp(Math.round(base[2] + (h1 - 0.5) * 16), 34, 96);
      const x0 = tx * sz;
      const y0 = ty * sz;
      g.fillStyle = `rgb(${r},${gr},${b})`;
      g.fillRect(x0, y0, sz, sz);

      // Subtle bole-red undercoat showing at leaf corners
      if (h2 > 0.72) {
        g.fillStyle = BOLE_RED;
        g.fillRect(x0 + 1, y0 + 1, Math.max(2, Math.round(sz * 0.14)), Math.max(2, Math.round(sz * 0.1)));
      }
      // Overlap dark seam + bright ridge
      g.fillStyle = 'rgba(72, 42, 14, 0.34)';
      g.fillRect(x0, y0, sz, 1);
      g.fillRect(x0, y0, 1, sz);
      g.fillStyle = 'rgba(248, 224, 142, 0.30)';
      g.fillRect(x0 + 1, y0 + 1, sz - 2, 1);

      // Hammered punchwork micro-dots
      g.fillStyle = 'rgba(92, 54, 16, 0.28)';
      const dots = 3;
      for (let d = 0; d < dots; d++) {
        const dx = x0 + 3 + hash2d(tx * 7 + d, ty * 5, 1301) * (sz - 6);
        const dy = y0 + 3 + hash2d(tx * 5, ty * 7 + d, 1777) * (sz - 6);
        g.beginPath();
        g.arc(dx, dy, 1.0, 0, TAU);
        g.fill();
      }
    }
  }
  return ctx.createPattern(tile, 'repeat');
}

function drawTripleBead(ctx, x, y, r = 2.2) {
  ctx.fillStyle = LEAD_WHITE;
  ctx.beginPath();
  ctx.arc(x, y - r * 1.4, r, 0, TAU);
  ctx.arc(x - r * 1.3, y + r * 0.9, r, 0, TAU);
  ctx.arc(x + r * 1.3, y + r * 0.9, r, 0, TAU);
  ctx.fill();
}

function drawGoldSpecularOverlay(ctx, clipFn, bounds, st, tilePx, goldRgb) {
  const { x0, y0, x1, y1 } = bounds;
  const lx = st.lightX * 1280;
  const ly = st.lightY * 720;
  const sz = clamp(Math.round(tilePx), 12, 48);
  const startTx = Math.floor(x0 / sz);
  const endTx = Math.ceil(x1 / sz);
  const startTy = Math.floor(y0 / sz);
  const endTy = Math.ceil(y1 / sz);

  ctx.save();
  clipFn();
  ctx.clip();

  for (let ty = startTy; ty <= endTy; ty++) {
    for (let tx = startTx; tx <= endTx; tx++) {
      const cx = (tx + 0.5) * sz;
      const cy = (ty + 0.5) * sz;
      const dx = cx - lx;
      const dy = cy - ly;
      const dist = Math.hypot(dx, dy);
      if (dist > 340) continue;

      const falloff = Math.exp(-(dist * dist) / (2 * 165 * 165));
      // Per-tile micro-tilt normal dot product with incoming light direction
      const tiltX = (hash2d(tx, ty, 521) - 0.5) * 0.9;
      const tiltY = (hash2d(tx, ty, 883) - 0.5) * 0.9;
      const invD = 1 / Math.max(1, dist);
      const ndl = clamp(0.68 + (dx * invD) * tiltX + (dy * invD) * tiltY, 0.12, 1.0);
      const spec = clamp(falloff * ndl * st.lightIntensity * 0.85, 0, 0.78);
      if (spec < 0.04) continue;

      // Capped warm gold highlight (never burns to pure white!)
      const hr = Math.min(246, Math.round(lerp(goldRgb[0], 246, spec)));
      const hg = Math.min(220, Math.round(lerp(goldRgb[1], 216, spec)));
      const hb = Math.min(138, Math.round(lerp(goldRgb[2], 128, spec)));
      ctx.fillStyle = `rgba(${hr},${hg},${hb},${(spec * 0.82).toFixed(3)})`;
      ctx.fillRect(tx * sz + 1, ty * sz + 1, sz - 2, sz - 2);

      // Subtle inner specular ridge on brightest tiles
      if (spec > 0.42) {
        ctx.fillStyle = `rgba(250, 234, 168, ${((spec - 0.4) * 0.75).toFixed(3)})`;
        ctx.fillRect(tx * sz + 2, ty * sz + 2, sz - 4, 2);
      }
    }
  }
  ctx.restore();
}

function traceMountainPath(ctx, points, baseY) {
  ctx.beginPath();
  ctx.moveTo(points[0][0], baseY);
  for (let i = 0; i < points.length; i++) {
    const [px, py] = points[i];
    if (i === 0) {
      ctx.lineTo(px, py);
    } else {
      const [prevX, prevY] = points[i - 1];
      const mx = (prevX + px) * 0.5;
      ctx.quadraticCurveTo(prevX + (px - prevX) * 0.35, prevY, mx, (prevY + py) * 0.5);
      ctx.quadraticCurveTo(px - (px - prevX) * 0.35, py, px, py);
    }
  }
  ctx.lineTo(points[points.length - 1][0], baseY);
  ctx.closePath();
}

function drawMineralMountain(ctx, points, baseY, opts) {
  const { fill, darkEdge, isGold, goldPattern, st, tilePx, goldRgb, revealP } = opts;
  if (revealP <= 0.01) return;
  const shiftY = (1 - revealP) * 90;
  const shifted = points.map(([x, y]) => [x, y + shiftY]);

  ctx.save();
  // Step 1: Bole-red undercoat or flat mineral fill
  traceMountainPath(ctx, shifted, baseY);
  ctx.fillStyle = isGold ? (goldPattern ?? '#d6a83c') : fill;
  ctx.fill();

  // Step 2: Clipped inner dark shadow band on shadowed flank (zero soft gradient!)
  ctx.save();
  traceMountainPath(ctx, shifted, baseY);
  ctx.clip();
  ctx.translate(14, 12);
  traceMountainPath(ctx, shifted, baseY);
  ctx.strokeStyle = darkEdge;
  ctx.lineWidth = 18;
  ctx.stroke();
  ctx.restore();

  // Optional gold leaf dynamic specular sweep strictly inside gold mountain mask
  if (isGold) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity;
    for (const [x, y] of shifted) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
    }
    drawGoldSpecularOverlay(
      ctx,
      () => traceMountainPath(ctx, shifted, baseY),
      { x0: minX, y0: minY, x1: maxX, y1: baseY },
      st,
      tilePx,
      goldRgb,
    );
  }

  // Step 3: Firm iron-gall ink contour
  traceMountainPath(ctx, shifted, baseY);
  ctx.strokeStyle = INK_GALL;
  ctx.lineWidth = 3.0;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Step 4: Lead-white rim line along lit ridge crest
  ctx.beginPath();
  for (let i = 0; i < shifted.length; i++) {
    const [px, py] = shifted[i];
    if (i === 0) ctx.moveTo(px, py + 4);
    else ctx.lineTo(px, py + 4);
  }
  ctx.strokeStyle = LEAD_WHITE;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Step 5: Lead-white triple-dot bead clusters near peaks
  for (let i = 1; i < shifted.length - 1; i += 2) {
    const [px, py] = shifted[i];
    if (py < baseY - 60) {
      drawTripleBead(ctx, px, py + 24, 2.0);
    }
  }
  ctx.restore();
}

function drawAuspiciousCloud(ctx, x, y, scale, goldPattern, st, tilePx, goldRgb) {
  const trace = () => {
    ctx.beginPath();
    ctx.moveTo(x - 46 * scale, y + 6 * scale);
    ctx.bezierCurveTo(x - 52 * scale, y - 16 * scale, x - 20 * scale, y - 24 * scale, x - 12 * scale, y - 8 * scale);
    ctx.bezierCurveTo(x - 4 * scale, y - 30 * scale, x + 28 * scale, y - 28 * scale, x + 26 * scale, y - 6 * scale);
    ctx.bezierCurveTo(x + 48 * scale, y - 14 * scale, x + 62 * scale, y + 8 * scale, x + 38 * scale, y + 12 * scale);
    ctx.lineTo(x - 36 * scale, y + 12 * scale);
    ctx.closePath();
  };
  ctx.save();
  trace();
  ctx.fillStyle = goldPattern ?? '#d6a83c';
  ctx.fill();
  drawGoldSpecularOverlay(
    ctx,
    trace,
    { x0: x - 55 * scale, y0: y - 32 * scale, x1: x + 64 * scale, y1: y + 16 * scale },
    st,
    tilePx,
    goldRgb,
  );
  trace();
  ctx.strokeStyle = INK_GALL;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();
}

function drawCrane(ctx, x, y, scale, wingPhase, flipX = 1) {
  const flap = Math.sin(wingPhase) * 14;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale * flipX, scale);

  // Back wing (lead-white + ink tip)
  ctx.fillStyle = LEAD_WHITE;
  ctx.strokeStyle = INK_GALL;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(-4, -2);
  ctx.quadraticCurveTo(-22, -32 + flap, -42, -14 + flap * 0.7);
  ctx.quadraticCurveTo(-20, -4, -4, 4);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Body & slender neck
  ctx.beginPath();
  ctx.moveTo(-22, 6);
  ctx.quadraticCurveTo(0, -10, 26, -6);
  ctx.quadraticCurveTo(38, -8, 46, -14);
  ctx.lineTo(56, -12);
  ctx.lineTo(45, -8);
  ctx.quadraticCurveTo(32, 0, 14, 6);
  ctx.quadraticCurveTo(-6, 12, -22, 6);
  ctx.closePath();
  ctx.fillStyle = LEAD_WHITE;
  ctx.fill();
  ctx.stroke();

  // Vermilion crown & black tail plumes
  ctx.fillStyle = VERMILION;
  ctx.beginPath();
  ctx.arc(43, -13, 3.2, 0, TAU);
  ctx.fill();
  ctx.fillStyle = INK_GALL;
  ctx.beginPath();
  ctx.moveTo(-20, 4);
  ctx.lineTo(-34, 9);
  ctx.lineTo(-26, 13);
  ctx.lineTo(-14, 8);
  ctx.closePath();
  ctx.fill();

  // Front wing
  ctx.fillStyle = LEAD_WHITE;
  ctx.beginPath();
  ctx.moveTo(4, -2);
  ctx.quadraticCurveTo(-8, -36 - flap * 0.85, -34, -22 - flap * 0.6);
  ctx.quadraticCurveTo(-14, -4, 2, 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

function drawPavilion(ctx, x, y, scale, goldPattern, st, tilePx, goldRgb) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);

  // Vermilion pillars & base
  ctx.fillStyle = VERMILION;
  ctx.strokeStyle = INK_GALL;
  ctx.lineWidth = 2.0;
  ctx.fillRect(-34, 0, 68, 14);
  ctx.strokeRect(-34, 0, 68, 14);
  for (const px of [-24, -8, 8, 24]) {
    ctx.fillStyle = VERMILION;
    ctx.fillRect(px - 3, -34, 6, 34);
    ctx.strokeRect(px - 3, -34, 6, 34);
  }

  // Swept gilded roof
  const traceRoof = () => {
    ctx.beginPath();
    ctx.moveTo(-50, -32);
    ctx.quadraticCurveTo(-18, -42, 0, -64);
    ctx.quadraticCurveTo(18, -42, 50, -32);
    ctx.lineTo(36, -28);
    ctx.lineTo(-36, -28);
    ctx.closePath();
  };
  traceRoof();
  ctx.fillStyle = goldPattern ?? '#d6a83c';
  ctx.fill();
  drawGoldSpecularOverlay(
    ctx,
    traceRoof,
    { x0: x - 52 * scale, y0: y - 66 * scale, x1: x + 52 * scale, y1: y - 26 * scale },
    st,
    tilePx,
    goldRgb,
  );
  traceRoof();
  ctx.stroke();

  // Finial bead
  drawTripleBead(ctx, 0, -68, 2.0);
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let cachedGold = null;
  let cachedKey = '';

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const goldRgb = parseHexColor(p.goldColor, [214, 168, 60]);
    const key = `${p.foilTilePx}|${p.goldColor}`;
    if (!cachedGold || cachedKey !== key) {
      cachedGold = buildGoldLeafTilePattern(ctx2d, p.foilTilePx, p.goldColor);
      cachedKey = key;
    }

    // 1. Deep lapis-mineral indigo night sky (NEVER pure black or modern gradient!)
    ctx2d.fillStyle = p.lapisColor;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle lapis pigment stipple bands (matte hand-ground mineral feel)
    ctx2d.save();
    ctx2d.fillStyle = AZURITE_MID;
    ctx2d.globalAlpha = 0.24;
    ctx2d.fillRect(36, 36, W - 72, H * 0.42);
    ctx2d.restore();

    // Subtle gilded stars (lead-white & gold triple-beads) in upper lapis vault
    for (let s = 0; s < 22; s++) {
      const sx = 86 + hash2d(s, 3, 211) * (W - 172);
      const sy = 64 + hash2d(s, 9, 577) * (H * 0.34);
      const sr = 1.4 + hash2d(s, 15, 811) * 1.6;
      ctx2d.fillStyle = s % 3 === 0 ? p.goldColor : LEAD_WHITE;
      ctx2d.beginPath();
      ctx2d.arc(sx, sy, sr, 0, TAU);
      ctx2d.fill();
    }

    // 2. Central Gilded Solar/Lunar Halo Disc behind distant peaks
    const discX = W * 0.5;
    const discY = H * 0.37;
    const discR = 112 * lerp(0.92, 1.0, st.screenPull);
    const traceDisc = () => {
      ctx2d.beginPath();
      ctx2d.arc(discX, discY, discR, 0, TAU);
    };
    ctx2d.save();
    traceDisc();
    ctx2d.fillStyle = cachedGold ?? p.goldColor;
    ctx2d.fill();
    drawGoldSpecularOverlay(
      ctx2d,
      traceDisc,
      { x0: discX - discR, y0: discY - discR, x1: discX + discR, y1: discY + discR },
      st,
      p.foilTilePx,
      goldRgb,
    );
    traceDisc();
    ctx2d.strokeStyle = INK_GALL;
    ctx2d.lineWidth = 3.0;
    ctx2d.stroke();
    // Concentric filigree ring around disc
    ctx2d.strokeStyle = p.goldColor;
    ctx2d.lineWidth = 1.5;
    ctx2d.beginPath();
    ctx2d.arc(discX, discY, discR + 10, 0, TAU);
    ctx2d.stroke();
    ctx2d.restore();

    // 3. Auspicious Gold-Leaf Clouds drifting across lapis vault
    const drift = st.cloudDrift;
    drawAuspiciousCloud(ctx2d, 210 + drift * 0.65, 225, 1.05, cachedGold, st, p.foilTilePx, goldRgb);
    drawAuspiciousCloud(ctx2d, 1045 - drift * 0.6, 215, 0.95, cachedGold, st, p.foilTilePx, goldRgb);
    drawAuspiciousCloud(ctx2d, 355 + drift * 0.35, 310, 0.72, cachedGold, st, p.foilTilePx, goldRgb);
    drawAuspiciousCloud(ctx2d, 935 - drift * 0.35, 305, 0.76, cachedGold, st, p.foilTilePx, goldRgb);

    // 4. Layered Gold-Leaf & Mineral Malachite Mountains (5-step pigment craft!)
    const baseY = H - 32;
    drawMineralMountain(ctx2d, [
      [36, 480], [160, 345], [290, 415], [430, 325], [565, 430], [720, 330], [875, 415], [1035, 340], [1244, 465],
    ], baseY, {
      fill: p.goldColor,
      darkEdge: BOLE_RED,
      isGold: true,
      goldPattern: cachedGold,
      st,
      tilePx: p.foilTilePx,
      goldRgb,
      revealP: smoothstep(0.0, 0.65, st.mountainLayerP),
    });

    drawMineralMountain(ctx2d, [
      [36, 535], [140, 420], [265, 475], [385, 395], [520, 500], [640, 435], [790, 385], [955, 485], [1110, 410], [1244, 520],
    ], baseY, {
      fill: MALACHITE,
      darkEdge: MALACHITE_DARK,
      isGold: false,
      goldPattern: cachedGold,
      st,
      tilePx: p.foilTilePx,
      goldRgb,
      revealP: smoothstep(0.22, 0.88, st.mountainLayerP),
    });

    // Mid-ground vermilion pavilion nestled on right malachite terrace
    if (st.pigmentStepP > 0.25) {
      const pavP = smoothstep(0.25, 0.85, st.pigmentStepP);
      ctx2d.save();
      ctx2d.globalAlpha = pavP;
      drawPavilion(ctx2d, 955, 468, 0.82, cachedGold, st, p.foilTilePx, goldRgb);
      drawPavilion(ctx2d, 265, 465, 0.72, cachedGold, st, p.foilTilePx, goldRgb);
      ctx2d.restore();
    }

    // Foreground gilded crags framing left & right flanks (leaves center sea open for scroll!)
    drawMineralMountain(ctx2d, [
      [36, 585], [118, 492], [235, 558], [345, 520], [450, 625],
    ], baseY, {
      fill: p.goldColor,
      darkEdge: BOLE_RED,
      isGold: true,
      goldPattern: cachedGold,
      st,
      tilePx: p.foilTilePx,
      goldRgb,
      revealP: smoothstep(0.45, 1.0, st.mountainLayerP),
    });
    drawMineralMountain(ctx2d, [
      [830, 625], [945, 518], [1065, 560], [1165, 488], [1244, 578],
    ], baseY, {
      fill: p.goldColor,
      darkEdge: BOLE_RED,
      isGold: true,
      goldPattern: cachedGold,
      st,
      tilePx: p.foilTilePx,
      goldRgb,
      revealP: smoothstep(0.45, 1.0, st.mountainLayerP),
    });

    // 5. Stylized Sea Waves in lower foreground (flat indigo + gold scalloped crests)
    ctx2d.save();
    ctx2d.fillStyle = '#183663';
    ctx2d.fillRect(36, 575, W - 72, H - 607);
    ctx2d.strokeStyle = p.goldColor;
    ctx2d.lineWidth = 2.0;
    for (let row = 0; row < 3; row++) {
      const wy = 590 + row * 24;
      const wxOff = (row % 2) * 26 + Math.sin(st.t * 1.4 + row) * 8;
      ctx2d.beginPath();
      for (let x = 20; x < W - 20; x += 52) {
        ctx2d.arc(x + wxOff, wy, 26, Math.PI * 1.15, Math.PI * 1.85);
      }
      ctx2d.stroke();
    }
    ctx2d.restore();

    // 6. Pair of Painted Cranes gliding over the gilded peaks (clear of title & scroll!)
    const c1x = lerp(240, 470, st.craneU);
    const c1y = 295 - Math.sin(st.craneU * Math.PI) * 32;
    const c2x = lerp(1040, 815, st.craneU);
    const c2y = 315 - Math.sin(st.craneU * Math.PI) * 26;
    drawCrane(ctx2d, c1x, c1y, 1.05, st.craneWingPhase, 1);
    drawCrane(ctx2d, c2x, c2y, 0.92, st.craneWingPhase + 1.1, -1);

    // 7. Sweeping Lantern Light Orb (subtle warm beacon on the foil sweep path, Act 1-2)
    const orbAlpha = smoothstep(0.5, 1.4, st.t) * (1 - smoothstep(7.2, 8.2, st.t));
    if (orbAlpha > 0.02) {
      const lx = st.lightX * W;
      const ly = st.lightY * H;
      ctx2d.save();
      ctx2d.globalAlpha = orbAlpha * 0.85;
      ctx2d.strokeStyle = '#f4d984';
      ctx2d.lineWidth = 2.0;
      ctx2d.beginPath();
      ctx2d.arc(lx, ly, 26, 0, TAU);
      ctx2d.stroke();
      ctx2d.beginPath();
      ctx2d.arc(lx, ly, 14, 0, TAU);
      ctx2d.stroke();
      ctx2d.fillStyle = '#f8e6a8';
      ctx2d.beginPath();
      ctx2d.arc(lx, ly, 5, 0, TAU);
      ctx2d.fill();
      ctx2d.restore();
    }

    // 8. Illuminated Manuscript Filigree Border & Vermilion Lacquer Frame
    const bm = 26;
    ctx2d.save();
    ctx2d.strokeStyle = VERMILION;
    ctx2d.lineWidth = 14;
    ctx2d.strokeRect(bm, bm, W - bm * 2, H - bm * 2);
    ctx2d.strokeStyle = p.goldColor;
    ctx2d.lineWidth = 3;
    ctx2d.strokeRect(bm - 7, bm - 7, W - (bm - 7) * 2, H - (bm - 7) * 2);
    ctx2d.strokeRect(bm + 7, bm + 7, W - (bm + 7) * 2, H - (bm + 7) * 2);
    ctx2d.strokeStyle = INK_GALL;
    ctx2d.lineWidth = 1.6;
    ctx2d.strokeRect(bm + 11, bm + 11, W - (bm + 11) * 2, H - (bm + 11) * 2);

    // Corner filigree medallions
    const corners = [
      [bm + 24, bm + 24],
      [W - bm - 24, bm + 24],
      [bm + 24, H - bm - 24],
      [W - bm - 24, H - bm - 24],
    ];
    for (const [cx, cy] of corners) {
      ctx2d.fillStyle = VERMILION_DARK;
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, 16, 0, TAU);
      ctx2d.fill();
      ctx2d.strokeStyle = p.goldColor;
      ctx2d.lineWidth = 2.2;
      ctx2d.stroke();
      drawTripleBead(ctx2d, cx, cy, 1.8);
    }
    ctx2d.restore();

    // 9. Act 3 Hero Imperial Cartouche Title in open upper-center lapis arch (ZERO overlap!)
    if (st.titleWipe > 0.02) {
      const cw = 436;
      const ch = 128;
      const cx = Math.round((W - cw) * 0.5);
      const cy = 54;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(cx - 4, cy - 4, (cw + 8) * st.titleWipe, ch + 8);
      ctx2d.clip();

      ctx2d.fillStyle = 'rgba(20, 37, 76, 0.92)';
      ctx2d.fillRect(cx, cy, cw, ch);
      ctx2d.strokeStyle = p.goldColor;
      ctx2d.lineWidth = 2.6;
      ctx2d.strokeRect(cx, cy, cw, ch);
      ctx2d.strokeStyle = VERMILION;
      ctx2d.lineWidth = 1.5;
      ctx2d.strokeRect(cx + 5, cy + 5, cw - 10, ch - 10);

      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 54px "NotoSansSC", serif';
      ctx2d.fillStyle = '#f3d884';
      ctx2d.fillText('金碧山海', W * 0.5, cy + 16);

      ctx2d.font = '500 22px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.fillStyle = LEAD_WHITE;
      ctx2d.fillText('鎏金微绘屏风  ·  GOLDLEAF MINIATURE', W * 0.5, cy + 84);
      ctx2d.restore();
    }

    // 10. Fixed Bottom-Center Parchment Scroll Subtitle (steady position, brush-wipe text!)
    if (st.scrollWipe > 0.02) {
      const sw = 560;
      const sh = 54;
      const sx = Math.round((W - sw) * 0.5);
      const sy = H - bm - sh - 18;
      ctx2d.save();
      // Scroll dowel ends
      ctx2d.fillStyle = VERMILION_DARK;
      ctx2d.strokeStyle = p.goldColor;
      ctx2d.lineWidth = 1.8;
      ctx2d.fillRect(sx - 12, sy - 3, 12, sh + 6);
      ctx2d.strokeRect(sx - 12, sy - 3, 12, sh + 6);
      ctx2d.fillRect(sx + sw, sy - 3, 12, sh + 6);
      ctx2d.strokeRect(sx + sw, sy - 3, 12, sh + 6);

      // Parchment body
      ctx2d.fillStyle = PARCHMENT;
      ctx2d.fillRect(sx, sy, sw, sh);
      ctx2d.strokeStyle = PARCHMENT_EDGE;
      ctx2d.lineWidth = 2;
      ctx2d.strokeRect(sx, sy, sw, sh);
      ctx2d.strokeStyle = INK_GALL;
      ctx2d.lineWidth = 1;
      ctx2d.strokeRect(sx + 4, sy + 4, sw - 8, sh - 8);

      // Brush-wipe text clip
      ctx2d.beginPath();
      ctx2d.rect(sx + 8, sy, (sw - 16) * st.scrollWipe, sh);
      ctx2d.clip();
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.font = '700 22px "NotoSansSC", serif';
      ctx2d.fillStyle = INK_GALL;
      const caption = st.act3ScrollWipe > 0.45
        ? '方片鎏金逐片闪耀 · 矿物颜料哑光映衬'
        : st.act === 2
          ? '画内提灯掠过金箔 · 微倾角高光封顶防白'
          : '青金石底平涂矿物 · 铁胆墨线铅白点珠';
      ctx2d.fillText(caption, W * 0.5, sy + sh * 0.5 + 1);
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
    const lapis = parseHexColor(p.lapisColor, [20, 37, 76]);
    const gold = parseHexColor(p.goldColor, [214, 168, 60]);
    const tile = Math.max(4, Math.round((p.foilTilePx / 1280) * w * 4));
    const lx = st.lightX * w;
    const ly = st.lightY * h;
    const radius = Math.max(8, Math.min(w, h) * 0.45);
    const invR2 = 1 / (2 * radius * radius);

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0, i = 0; y < h; y++) {
      const ty = Math.floor(y / tile);
      const onHSeam = (y % tile) === 0;
      for (let x = 0; x < w; x++, i += 4) {
        const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
        const lum = rgbLuma(r, g, b);
        const warmth = (r - b) / 255;
        const isGoldMask = lum > 0.42 || warmth > 0.16;

        if (isGoldMask) {
          const tx = Math.floor(x / tile);
          const onVSeam = (x % tile) === 0;
          const dx = x - lx;
          const dy = y - ly;
          const dist2 = dx * dx + dy * dy;
          const falloff = Math.exp(-dist2 * invR2);
          const tilt = 0.55 + hash2d(tx, ty, 613) * 0.45;
          const glint = clamp(falloff * tilt * st.lightIntensity * 0.72, 0, 0.78);
          const seamDim = (onHSeam || onVSeam) ? 0.78 : 1.0;

          // Capped warm gold output (never burns to 255 pure white!)
          out[i] = clamp(Math.round(lerp(r * 0.45 + gold[0] * 0.55, 244, glint) * seamDim), 0, 246);
          out[i + 1] = clamp(Math.round(lerp(g * 0.45 + gold[1] * 0.55, 214, glint) * seamDim), 0, 224);
          out[i + 2] = clamp(Math.round(lerp(b * 0.4 + gold[2] * 0.6, 126, glint) * seamDim), 0, 160);
        } else {
          // Matte mineral pigment shift toward lapis indigo (strictly unaffected by lantern glint!)
          out[i] = clamp(Math.round(lerp(r, lapis[0], 0.42)), 0, 220);
          out[i + 1] = clamp(Math.round(lerp(g, lapis[1], 0.38)), 0, 220);
          out[i + 2] = clamp(Math.round(lerp(b, lapis[2], 0.46)), 0, 225);
        }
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
      cachedGold = null;
    },
  };
}
