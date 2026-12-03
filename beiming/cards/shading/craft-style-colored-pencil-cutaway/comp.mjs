// bm/colored-pencil-cutaway comp implementation:
// 10s pure-code film "银杏古树地下根系与菌根网络剖面" + pure-JS RGBA 4-layer paper-tooth filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain as samplePaperGrain, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d, makeRng } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const GRAPHITE = '#3b332b';
const COOL_SHADE = '#4d5d73';
const DEEP_UMBER = '#4c3828';
const HYDRO_BLUE = '#396b96';
const SYMBIONT_RED = '#c55236';
const LEAF_PALE = '#f0ca59';
const PAPER_WHITE = '#faf6ec';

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

function buildPaperPattern(ctx, paperTint, grainAmt) {
  const tile = makeOffscreenCanvas(ctx, 192, 192);
  if (!tile) return null;
  const g = tile.getContext('2d');
  const img = g.createImageData(192, 192);
  const base = parseHexColor(paperTint, [244, 238, 225]);
  const amp = grainAmt * 42;
  for (let y = 0, i = 0; y < 192; y++) {
    for (let x = 0; x < 192; x++, i += 4) {
      const n = samplePaperGrain(x, y, { scale: 0.14, fiber: 0.42, seed: 73 });
      const rib = Math.sin(y * 0.24 + hash2d(x >> 3, y >> 2, 19) * 1.4) * 2.2;
      const d = n * amp + rib;
      img.data[i] = clamp(Math.round(base[0] + d), 180, 255);
      img.data[i + 1] = clamp(Math.round(base[1] + d * 0.96), 175, 252);
      img.data[i + 2] = clamp(Math.round(base[2] + d * 0.88), 165, 245);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function drawPencilHatch(ctx, x, y, w, h, angleDeg, spacing, color, alpha, seed) {
  const rad = (angleDeg * Math.PI) / 180;
  const ca = Math.cos(rad), sa = Math.sin(rad);
  const cx = x + w * 0.5, cy = y + h * 0.5;
  const span = Math.hypot(w, h) * 0.56;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  ctx.lineCap = 'round';
  let k = 0;
  for (let off = -span; off <= span; off += spacing) {
    const jitter = (hash1d(k, seed) - 0.5) * spacing * 0.45;
    const ox = cx - sa * (off + jitter);
    const oy = cy + ca * (off + jitter);
    ctx.lineWidth = 0.85 + hash1d(k + 503, seed) * 0.75;
    const segLen = 28 + hash1d(k + 911, seed) * 26;
    for (let s = -span; s < span; s += segLen * 0.88) {
      const skip = hash2d(k, Math.floor(s), seed + 31);
      if (skip < 0.14) continue;
      const s0 = s + (skip - 0.5) * 6;
      const s1 = Math.min(span, s0 + segLen * (0.68 + skip * 0.35));
      const perp = (hash2d(k + 7, Math.floor(s), seed + 67) - 0.5) * 1.4;
      ctx.beginPath();
      ctx.moveTo(ox + ca * s0 - sa * perp, oy + sa * s0 + ca * perp);
      ctx.lineTo(ox + ca * s1 + sa * perp, oy + sa * s1 - ca * perp);
      ctx.stroke();
    }
    k++;
  }
  ctx.restore();
}

function drawBoilPolyline(ctx, pts, boilPhase, amp, seed, width, color) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const jx = (hash2d(i, boilPhase, seed) - 0.5) * 2 * amp;
    const jy = (hash2d(i + 41, boilPhase, seed + 17) - 0.5) * 2 * amp;
    const px = pts[i][0] + jx, py = pts[i][1] + jy;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.restore();
}

function sampleQuadCurve(p0, p1, p2, steps, tMax = 1) {
  const pts = [];
  const n = Math.max(2, Math.round(steps * tMax));
  for (let i = 0; i <= n; i++) {
    const u = (i / steps) * tMax;
    const inv = 1 - u;
    pts.push([
      inv * inv * p0[0] + 2 * inv * u * p1[0] + u * u * p2[0],
      inv * inv * p0[1] + 2 * inv * u * p1[1] + u * u * p2[1],
    ]);
  }
  return pts;
}

function drawOrganicRoot(ctx, p0, p1, p2, wStart, wEnd, growth, fillCol, boilPhase, seed) {
  if (growth <= 0.01) return;
  const pts = sampleQuadCurve(p0, p1, p2, 14, growth);
  ctx.save();
  ctx.lineCap = 'round';
  for (let i = 0; i < pts.length - 1; i++) {
    const u = i / Math.max(1, pts.length - 1);
    ctx.strokeStyle = fillCol;
    ctx.lineWidth = lerp(wStart, wEnd, u);
    ctx.beginPath();
    ctx.moveTo(pts[i][0], pts[i][1]);
    ctx.lineTo(pts[i + 1][0], pts[i + 1][1]);
    ctx.stroke();
  }
  drawBoilPolyline(ctx, pts, boilPhase, 0.7, seed, 1.25, GRAPHITE);
  ctx.restore();
}

function drawGinkgoLeaf(ctx, x, y, size, rot, color, boilPhase, seed) {
  if (size < 1.5) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const bx = (hash1d(seed, boilPhase + 1) - 0.5) * 0.8;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(-size * 0.72, -size * 0.45, -size * 0.58, -size * 0.96);
  ctx.quadraticCurveTo(-size * 0.18, -size * 1.12, -size * 0.04, -size * 0.84);
  ctx.quadraticCurveTo(size * 0.18, -size * 1.12, size * 0.58, -size * 0.96);
  ctx.quadraticCurveTo(size * 0.72, -size * 0.45, 0, 0);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.88;
  ctx.fill();
  ctx.strokeStyle = GRAPHITE;
  ctx.lineWidth = 1.0;
  ctx.globalAlpha = 0.76;
  ctx.stroke();
  ctx.beginPath();
  for (let v = -2; v <= 2; v++) {
    ctx.moveTo(0, 0);
    ctx.lineTo(v * size * 0.22 + bx, -size * 0.76);
  }
  ctx.lineWidth = 0.65;
  ctx.globalAlpha = 0.44;
  ctx.stroke();
  ctx.restore();
}

function drawMagnifyingCutaway(ctx, cx, cy, R, reveal, fillP, amberHex, boilPhase, hatchDensity) {
  if (reveal <= 0.01) return;
  const r = R * reveal;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r + 6, 0, TAU);
  ctx.fillStyle = PAPER_WHITE;
  ctx.globalAlpha = 0.92 * reveal;
  ctx.fill();

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.clip();
  ctx.fillStyle = PAPER_WHITE;
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

  const cellR = r * fillP;
  if (cellR > 6) {
    ctx.beginPath();
    ctx.arc(cx, cy, cellR * 0.92, 0, TAU);
    ctx.fillStyle = '#efe5d2';
    ctx.fill();
    drawPencilHatch(ctx, cx - r, cy - r, r * 2, r * 2, 32, 7.5 / hatchDensity, '#c59d6d', 0.38 * fillP, 401);

    const rings = [
      { n: 12, rad: cellR * 0.70, sz: cellR * 0.16, col: '#e2c98d' },
      { n: 8, rad: cellR * 0.46, sz: cellR * 0.14, col: '#d4b168' },
    ];
    for (const rg of rings) {
      for (let k = 0; k < rg.n; k++) {
        const a = (k / rg.n) * TAU + 0.22;
        ctx.beginPath();
        ctx.ellipse(cx + Math.cos(a) * rg.rad, cy + Math.sin(a) * rg.rad, rg.sz, rg.sz * 0.78, a, 0, TAU);
        ctx.fillStyle = rg.col;
        ctx.globalAlpha = 0.84 * fillP;
        ctx.fill();
        ctx.strokeStyle = SYMBIONT_RED;
        ctx.lineWidth = 1.6;
        ctx.globalAlpha = 0.74 * fillP;
        ctx.stroke();
      }
    }
    ctx.beginPath();
    ctx.arc(cx, cy, cellR * 0.27, 0, TAU);
    ctx.fillStyle = '#dce7ee';
    ctx.globalAlpha = 0.95 * fillP;
    ctx.fill();
    ctx.strokeStyle = GRAPHITE;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    for (let k = 0; k < 5; k++) {
      const a = (k / 5) * TAU - 0.3;
      ctx.beginPath();
      ctx.arc(cx + Math.cos(a) * cellR * 0.13, cy + Math.sin(a) * cellR * 0.13, cellR * 0.065, 0, TAU);
      ctx.fillStyle = k % 2 === 0 ? HYDRO_BLUE : amberHex;
      ctx.fill();
    }
    ctx.strokeStyle = SYMBIONT_RED;
    ctx.lineWidth = 1.4;
    ctx.globalAlpha = 0.85 * fillP;
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU + hash1d(k, 809) * 0.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * cellR * 0.80, cy + Math.sin(a) * cellR * 0.80);
      ctx.quadraticCurveTo(
        cx + Math.cos(a + 0.12) * cellR * 0.94,
        cy + Math.sin(a + 0.12) * cellR * 0.94,
        cx + Math.cos(a - 0.08) * cellR * 1.05,
        cy + Math.sin(a - 0.08) * cellR * 1.05,
      );
      ctx.stroke();
    }
  }
  ctx.restore();

  const rimPts = [];
  for (let i = 0; i <= 48; i++) {
    const a = (i / 48) * TAU;
    rimPts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  drawBoilPolyline(ctx, rimPts, boilPhase, 0.9, 511, 2.8, GRAPHITE);
  if (r > 5) {
    ctx.beginPath();
    ctx.arc(cx, cy, r - 4, 0, TAU);
    ctx.strokeStyle = '#7b6e5d';
    ctx.lineWidth = 1.1;
    ctx.stroke();
  }

  const hx0 = cx - Math.cos(0.75) * r, hy0 = cy + Math.sin(0.75) * r;
  ctx.strokeStyle = '#6f5038';
  ctx.lineWidth = 9 * reveal;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(hx0, hy0);
  ctx.lineTo(hx0 - 40 * reveal, hy0 + 38 * reveal);
  ctx.stroke();
  ctx.strokeStyle = GRAPHITE;
  ctx.lineWidth = 2.0;
  ctx.stroke();

  if (fillP > 0.6) {
    ctx.fillStyle = 'rgba(250, 246, 236, 0.92)';
    ctx.fillRect(cx - 68, cy - r - 30, 136, 22);
    ctx.strokeStyle = GRAPHITE;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(cx - 68, cy - r - 30, 136, 22);
    ctx.font = '600 14px "NotoSansSC", sans-serif';
    ctx.fillStyle = GRAPHITE;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('根部菌鞘横切 40×', cx, cy - r - 19);
  }
  ctx.restore();
}

function drawLeaderLabel(ctx, ax, ay, bx, by, title, sub, progress) {
  if (progress <= 0.02) return;
  const lineP = clamp(progress / 0.42, 0, 1);
  const boxP = clamp((progress - 0.36) / 0.64, 0, 1);
  const ex = lerp(ax, bx, lineP);
  const ey = lerp(ay, by, lineP);
  ctx.save();
  const alignRight = bx < ax;
  // Paper halo beneath progressive leader line (drawn in, never alpha-faded)
  ctx.strokeStyle = PAPER_WHITE;
  ctx.lineWidth = 5.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  ctx.strokeStyle = GRAPHITE;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  ctx.fillStyle = PAPER_WHITE;
  ctx.beginPath();
  ctx.arc(ax, ay, 4.2, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = SYMBIONT_RED;
  ctx.lineWidth = 2;
  ctx.stroke();

  if (boxP > 0.01) {
    ctx.font = '700 20px "NotoSansSC", sans-serif';
    const tw = ctx.measureText(title).width;
    ctx.font = '500 13px "Barlow", "NotoSansSC", sans-serif';
    const sw = sub ? ctx.measureText(sub).width : 0;
    const padX = 12, boxW = Math.ceil(Math.max(tw, sw) + padX * 2), boxH = sub ? 48 : 32;
    const lx = alignRight ? bx - boxW : bx;
    const ly = by - boxH * 0.5;
    // Opaque paper specimen tag revealed via crisp directional clip-wipe
    ctx.save();
    const wipeW = (boxW + 6) * boxP;
    const clipX = alignRight ? lx + boxW + 3 - wipeW : lx - 3;
    ctx.beginPath();
    ctx.rect(clipX, ly - 3, wipeW, boxH + 6);
    ctx.clip();
    ctx.fillStyle = PAPER_WHITE;
    ctx.fillRect(lx, ly, boxW, boxH);
    ctx.strokeStyle = GRAPHITE;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(lx, ly, boxW, boxH);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = GRAPHITE;
    ctx.font = '700 20px "NotoSansSC", sans-serif';
    ctx.fillText(title, lx + padX, ly + 6);
    if (sub) {
      ctx.fillStyle = '#5c5247';
      ctx.font = '500 13px "Barlow", "NotoSansSC", sans-serif';
      ctx.fillText(sub, lx + padX, ly + 28);
    }
    ctx.restore();
  }
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let cachedPattern = null;
  let cachedPatternKey = '';

  const rng = makeRng('ginkgo-mycorrhiza-plate-v2');
  const leaves = [];
  for (let i = 0; i < 92; i++) {
    const a = rng.range(-Math.PI * 0.98, -Math.PI * 0.02);
    const rad = Math.sqrt(rng.next()) * 165;
    leaves.push({
      dx: Math.cos(a) * rad * 1.24,
      dy: Math.sin(a) * rad * 0.66 - 12,
      sz: rng.range(15, 27),
      rot: a + Math.PI * 0.5 + rng.range(-0.42, 0.42),
      tone: rng.next(),
      seed: 1000 + i * 13,
      phase: rng.range(0, TAU),
      order: rad / 165,
    });
  }
  leaves.sort((a, b) => a.order - b.order);

  const pebbles = [];
  for (let i = 0; i < 24; i++) {
    pebbles.push({
      nx: rng.range(0.06, 0.94),
      ny: rng.range(0.52, 0.92),
      rx: rng.range(10, 24),
      ry: rng.range(6, 13),
      rot: rng.range(-0.4, 0.4),
      cool: rng.next() > 0.45,
    });
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const bp = st.boilPhase ?? 0;
    const groundY = Math.round(H * 0.44);
    const trunkX = Math.round(W * 0.63);
    const saplingX = Math.round(W * 0.14);

    // 1. Anchored cold-pressed watercolor paper sheet (never boiling)
    const patKey = `${p.paperTint}|${p.paperGrain.toFixed(2)}`;
    if (!cachedPattern || cachedPatternKey !== patKey) {
      cachedPattern = buildPaperPattern(ctx2d, p.paperTint, p.paperGrain);
      cachedPatternKey = patKey;
    }
    ctx2d.fillStyle = cachedPattern ?? p.paperTint;
    ctx2d.fillRect(0, 0, W, H);

    // 2. Sky pencil wash + reserved paper-white clouds + rolling meadow
    const skyW = W * st.skyDraw;
    if (skyW > 4) {
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(0, 0, skyW, groundY + 4);
      ctx2d.clip();
      ctx2d.fillStyle = 'rgba(176, 206, 224, 0.24)';
      ctx2d.fillRect(0, 0, W, groundY);
      drawPencilHatch(ctx2d, 0, 0, W, groundY * 0.72, -12, 9 / p.hatchDensity, '#7ca4be', 0.22, 101);
      ctx2d.fillStyle = cachedPattern ?? p.paperTint;
      const clouds = [[W * 0.24, H * 0.12, 96, 26], [W * 0.34, H * 0.14, 72, 22], [W * 0.87, H * 0.12, 84, 24]];
      for (const [cx, cy, rx, ry] of clouds) {
        ctx2d.beginPath();
        ctx2d.ellipse(cx, cy, rx, ry, 0, 0, TAU);
        ctx2d.fill();
      }
      ctx2d.beginPath();
      ctx2d.moveTo(0, groundY);
      ctx2d.quadraticCurveTo(W * 0.28, groundY - 36, W * 0.58, groundY - 12);
      ctx2d.quadraticCurveTo(W * 0.84, groundY - 26, W, groundY - 6);
      ctx2d.lineTo(W, groundY);
      ctx2d.closePath();
      ctx2d.fillStyle = 'rgba(139, 168, 108, 0.36)';
      ctx2d.fill();
      drawPencilHatch(ctx2d, 0, groundY - 38, W, 40, 18, 7 / p.hatchDensity, '#6f8b52', 0.30, 137);
      ctx2d.restore();
    }

    // 3. Layered cutaway soil strata (L0 -> L1 -> L2 cool cross-hatch -> L3 deep creases)
    const strata = [
      { y0: groundY, y1: Math.round(H * 0.53), wash: 'rgba(116, 92, 62, 0.48)', hCol: '#695136', ang: 24, cool: false, delay: 0.0 },
      { y0: Math.round(H * 0.53), y1: Math.round(H * 0.69), wash: 'rgba(154, 104, 62, 0.50)', hCol: '#8d5932', ang: -28, cool: true, delay: 0.16 },
      { y0: Math.round(H * 0.69), y1: Math.round(H * 0.85), wash: 'rgba(92, 74, 64, 0.64)', hCol: '#4f3f36', ang: 32, cool: true, delay: 0.34 },
      { y0: Math.round(H * 0.85), y1: H, wash: 'rgba(58, 70, 86, 0.72)', hCol: '#324154', ang: -35, cool: true, delay: 0.52 },
    ];
    for (let idx = 0; idx < strata.length; idx++) {
      const s = strata[idx];
      const pLayer = clamp((st.strataDraw - s.delay) / 0.44, 0, 1);
      if (pLayer <= 0.01) continue;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.moveTo(0, s.y0);
      for (let x = 0; x <= W; x += 64) {
        const wave = Math.sin(x * 0.008 + idx * 1.9) * (idx === 0 ? 4 : 8);
        ctx2d.lineTo(x, s.y0 + wave);
      }
      ctx2d.lineTo(W, s.y1 + 14);
      ctx2d.lineTo(0, s.y1 + 14);
      ctx2d.closePath();
      ctx2d.clip();

      const drawW = W * pLayer;
      ctx2d.fillStyle = s.wash;
      ctx2d.fillRect(0, s.y0 - 12, drawW, s.y1 - s.y0 + 28);
      drawPencilHatch(ctx2d, 0, s.y0 - 8, drawW, s.y1 - s.y0 + 20, s.ang, 6.8 / p.hatchDensity, s.hCol, 0.42, 200 + idx * 31);
      if (s.cool && pLayer > 0.45) {
        drawPencilHatch(ctx2d, 0, s.y0, drawW, s.y1 - s.y0 + 16, -s.ang + 18, 9.5 / p.hatchDensity, COOL_SHADE, 0.28, 300 + idx * 37);
      }
      if (idx >= 2 && pLayer > 0.7) {
        drawPencilHatch(ctx2d, 0, s.y1 - 24, drawW, 30, 62, 8 / p.hatchDensity, DEEP_UMBER, 0.34, 410 + idx * 19);
      }
      ctx2d.restore();
    }

    // Cobalt groundwater capillary pocket (Accent #2)
    if (st.strataDraw > 0.5) {
      const aqP = smoothstep(0.5, 0.9, st.strataDraw);
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.ellipse(W * 0.78, H * 0.90, 178 * aqP, 36 * aqP, -0.04, 0, TAU);
      ctx2d.fillStyle = 'rgba(57, 107, 150, 0.46)';
      ctx2d.fill();
      ctx2d.clip();
      drawPencilHatch(ctx2d, W * 0.60, H * 0.83, 360, 90, 8, 5.5 / p.hatchDensity, HYDRO_BLUE, 0.58, 523);
      ctx2d.restore();
    }

    // Pebbles
    if (st.strataDraw > 0.35) {
      ctx2d.save();
      ctx2d.globalAlpha = smoothstep(0.35, 0.8, st.strataDraw);
      for (const pb of pebbles) {
        ctx2d.save();
        ctx2d.translate(pb.nx * W, pb.ny * H);
        ctx2d.rotate(pb.rot);
        ctx2d.beginPath();
        ctx2d.ellipse(0, 0, pb.rx, pb.ry, 0, 0, TAU);
        ctx2d.fillStyle = pb.cool ? '#959ca3' : '#b79f83';
        ctx2d.fill();
        ctx2d.strokeStyle = GRAPHITE;
        ctx2d.lineWidth = 1.25;
        ctx2d.stroke();
        ctx2d.restore();
      }
      ctx2d.restore();
    }

    // 4. Organic Curved White-Pencil Mycorrhizal Hyphae Network ("深底浅线")
    if (st.hyphaeSpread > 0.01) {
      const hp = st.hyphaeSpread;
      ctx2d.save();
      ctx2d.strokeStyle = PAPER_WHITE;
      ctx2d.lineCap = 'round';
      const tendrils = [
        [[trunkX - 96, groundY + 126], [trunkX - 185, groundY + 150], [trunkX - 275, groundY + 190]],
        [[trunkX - 275, groundY + 190], [W * 0.34, groundY + 235], [saplingX + 110, groundY + 175]],
        [[saplingX + 110, groundY + 175], [saplingX + 62, groundY + 152], [saplingX + 18, groundY + 112]],
        [[trunkX - 96, groundY + 126], [trunkX - 135, groundY + 218], [trunkX - 215, groundY + 266]],
        [[trunkX - 215, groundY + 266], [W * 0.37, groundY + 292], [W * 0.25, groundY + 240]],
        [[trunkX + 55, groundY + 165], [trunkX + 125, groundY + 225], [trunkX + 172, groundY + 286]],
        [[trunkX - 48, groundY + 190], [trunkX + 26, groundY + 252], [trunkX + 118, groundY + 268]],
      ];
      for (let e = 0; e < tendrils.length; e++) {
        const [p0, p1, p2] = tendrils[e];
        const segP = clamp(hp * 1.45 - e * 0.06, 0, 1);
        if (segP <= 0.02) continue;
        const pts = sampleQuadCurve(p0, p1, p2, 16, segP);
        ctx2d.strokeStyle = PAPER_WHITE;
        ctx2d.lineWidth = 1.85;
        ctx2d.globalAlpha = 0.88 * segP;
        ctx2d.beginPath();
        for (let i = 0; i < pts.length; i++) {
          if (i === 0) ctx2d.moveTo(pts[i][0], pts[i][1]);
          else ctx2d.lineTo(pts[i][0], pts[i][1]);
        }
        ctx2d.stroke();
        // Feathery organic white hyphae wisps branching off the curved strand
        for (let k = 2; k < pts.length - 1; k += 3) {
          const ang = hash2d(e, k, 709) * TAU;
          const len = (14 + hash2d(k, e, 733) * 20) * segP;
          ctx2d.lineWidth = 0.9;
          ctx2d.globalAlpha = 0.56 * segP;
          ctx2d.beginPath();
          ctx2d.moveTo(pts[k][0], pts[k][1]);
          ctx2d.quadraticCurveTo(
            pts[k][0] + Math.cos(ang + 0.3) * len * 0.5,
            pts[k][1] + Math.sin(ang + 0.3) * len * 0.5,
            pts[k][0] + Math.cos(ang) * len,
            pts[k][1] + Math.sin(ang) * len,
          );
          ctx2d.stroke();
        }
        // Symbiotic amber / hydro nutrient pulse moving smoothly along strand
        if (segP > 0.85) {
          const uB = (st.waterPulse * 2.4 + e * 0.17) % 1;
          const inv = 1 - uB;
          const bx = inv * inv * p0[0] + 2 * inv * uB * p1[0] + uB * uB * p2[0];
          const by = inv * inv * p0[1] + 2 * inv * uB * p1[1] + uB * uB * p2[1];
          ctx2d.fillStyle = e % 3 === 0 ? HYDRO_BLUE : p.accentAmber;
          ctx2d.globalAlpha = 0.95;
          ctx2d.beginPath();
          ctx2d.arc(bx, by, 4.0, 0, TAU);
          ctx2d.fill();
        }
        // Symbiotic terracotta nodule at endpoint
        ctx2d.fillStyle = SYMBIONT_RED;
        ctx2d.globalAlpha = 0.9 * segP;
        ctx2d.beginPath();
        ctx2d.arc(pts[pts.length - 1][0], pts[pts.length - 1][1], 4.2 * segP, 0, TAU);
        ctx2d.fill();
      }
      ctx2d.restore();
    }

    // 5. Organic Curved Tapered Roots + Fine Secondary Rootlets (growing outward in full color)
    const rg = st.rootGrowth;
    const rgSub = clamp((rg - 0.35) / 0.65, 0, 1);
    drawOrganicRoot(ctx2d, [trunkX - 12, groundY + 2], [trunkX - 88, groundY + 115], [trunkX - 285, groundY + 195], 17, 3.2, rg, '#8d643d', bp, 901);
    drawOrganicRoot(ctx2d, [trunkX + 8, groundY + 2], [trunkX + 62, groundY + 130], [trunkX + 178, groundY + 286], 15, 3.0, rg, '#8d643d', bp, 919);
    drawOrganicRoot(ctx2d, [trunkX - 2, groundY + 4], [trunkX - 28, groundY + 150], [trunkX - 148, groundY + 274], 13, 2.6, rg, '#835b36', bp, 937);
    drawOrganicRoot(ctx2d, [trunkX + 18, groundY + 2], [trunkX + 125, groundY + 72], [trunkX + 275, groundY + 178], 11, 2.2, rg, '#8d643d', bp, 953);
    // Secondary rootlets branching naturally
    drawOrganicRoot(ctx2d, [trunkX - 96, groundY + 112], [trunkX - 155, groundY + 168], [trunkX - 215, groundY + 258], 6.5, 1.5, rgSub, '#9c7349', bp, 971);
    drawOrganicRoot(ctx2d, [trunkX + 68, groundY + 128], [trunkX + 26, groundY + 182], [trunkX + 14, groundY + 246], 5.5, 1.4, rgSub, '#9c7349', bp, 983);
    // Companion sapling roots
    drawOrganicRoot(ctx2d, [saplingX, groundY + 2], [saplingX + 22, groundY + 94], [saplingX + 112, groundY + 174], 7.5, 1.8, rg, '#9e784f', bp, 991);
    drawOrganicRoot(ctx2d, [saplingX - 3, groundY + 4], [saplingX - 34, groundY + 76], [saplingX - 56, groundY + 152], 6.0, 1.5, rg, '#9e784f', bp, 997);

    // Ground cutaway border line (graphite 1-on-2 boil)
    const groundLine = [];
    for (let x = 0; x <= W * Math.max(0.35, st.strataDraw); x += 40) {
      groundLine.push([x, groundY + Math.sin(x * 0.008) * 4]);
    }
    drawBoilPolyline(ctx2d, groundLine, bp, 0.85, 811, 2.4, GRAPHITE);

    // 6. Ancient Ginkgo Trunk, Limbs & Lush Golden Fan-Leaf Canopy (uncropped, zero floating leaves!)
    const td = st.trunkDraw;
    if (td > 0.01) {
      const topY = groundY - 134 * td;
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.moveTo(trunkX - 38, groundY + 4);
      ctx2d.quadraticCurveTo(trunkX - 22, groundY - 64 * td, trunkX - 18, topY);
      ctx2d.lineTo(trunkX + 20, topY);
      ctx2d.quadraticCurveTo(trunkX + 24, groundY - 64 * td, trunkX + 42, groundY + 4);
      ctx2d.closePath();
      ctx2d.fillStyle = '#8b6c4e';
      ctx2d.fill();
      ctx2d.save();
      ctx2d.clip();
      drawPencilHatch(ctx2d, trunkX - 46, topY - 12, 96, 160, 84, 5.2 / p.hatchDensity, '#59412e', 0.52, 71);
      drawPencilHatch(ctx2d, trunkX + 4, topY - 12, 44, 160, 62, 6.2 / p.hatchDensity, COOL_SHADE, 0.34, 79);
      ctx2d.restore();
      ctx2d.strokeStyle = GRAPHITE;
      ctx2d.lineWidth = 2.0;
      ctx2d.stroke();
      ctx2d.restore();

      // Organic curved limbs extending into crown
      drawOrganicRoot(ctx2d, [trunkX - 10, groundY - 110 * td], [trunkX - 75, groundY - 156 * td], [trunkX - 142, groundY - 172 * td], 12, 3.2, td, '#7a5d42', bp, 1201);
      drawOrganicRoot(ctx2d, [trunkX + 10, groundY - 114 * td], [trunkX + 78, groundY - 158 * td], [trunkX + 148, groundY - 176 * td], 12, 3.2, td, '#7a5d42', bp, 1217);
      drawOrganicRoot(ctx2d, [trunkX, groundY - 122 * td], [trunkX - 16, groundY - 175 * td], [trunkX + 28, groundY - 216 * td], 9, 2.5, td, '#7a5d42', bp, 1223);
      // Companion sapling trunk (sits cleanly below top-left title plaque!)
      drawOrganicRoot(ctx2d, [saplingX, groundY + 2], [saplingX - 4, groundY - 38 * td], [saplingX + 6, groundY - 72 * td], 6.5, 2.2, td, '#8c6e4f', bp, 1231);

      // Golden Ginkgo Canopy blooms directly along grown limbs (NO floating leaves!)
      const lb = st.leafBloom;
      if (lb > 0.01) {
        const crownY = groundY - 134;
        // L0 soft golden base wash clipped by paper tooth behind individual leaves
        ctx2d.save();
        ctx2d.fillStyle = p.accentAmber;
        ctx2d.globalAlpha = 0.24 * lb;
        ctx2d.beginPath();
        ctx2d.ellipse(trunkX, crownY - 48, 178 * lb, 92 * lb, 0, 0, TAU);
        ctx2d.fill();
        ctx2d.restore();

        const leafCount = Math.floor(leaves.length * lb);
        for (let i = 0; i < leafCount; i++) {
          const lf = leaves[i];
          const growLocal = clamp((lb * leaves.length - i) * 0.25, 0, 1);
          const sway = Math.sin(st.leafSway * 16 + lf.phase) * 0.12;
          const col = lf.tone > 0.65 ? LEAF_PALE : lf.tone > 0.25 ? p.accentAmber : '#b8761c';
          drawGinkgoLeaf(ctx2d, trunkX + lf.dx, crownY + lf.dy, lf.sz * growLocal, lf.rot + sway, col, bp, lf.seed);
        }
        // Companion sapling leaves anchored directly to sapling tip (y ~ 236, 88px clear of title card!)
        for (let j = 0; j < 8; j++) {
          const a = -2.55 + j * 0.28;
          drawGinkgoLeaf(ctx2d, saplingX + 6 + Math.cos(a) * 26, groundY - 68 + Math.sin(a) * 18, 14 * lb, a + 1.4 + st.leafSway, p.accentAmber, bp, 1600 + j);
        }
      }

      // Gently drifting fallen golden ginkgo leaves during Act 2 & Act 3 (1-on-2 cadence)
      if (st.t > 5.0) {
        for (let d = 0; d < 5; d++) {
          const fallU = ((st.heldT - 5.0) * 0.24 + d * 0.21) % 1;
          const fx = trunkX - 110 + d * 68 + Math.sin(fallU * TAU + d) * 26;
          const fy = lerp(groundY - 120, groundY - 8, fallU);
          drawGinkgoLeaf(ctx2d, fx, fy, 15, fallU * 2.6 + d, d % 2 === 0 ? LEAF_PALE : p.accentAmber, bp, 1900 + d);
        }
      }
    }

    // 7. Interactive Botanical Magnifying Glass (Act 2 -> Act 3 hero lock)
    const lensCx = W * st.lensX;
    const lensCy = H * st.lensY;
    const lensR = 110;
    if (st.lensReveal > 0.05) {
      ctx2d.save();
      ctx2d.setLineDash([6, 5]);
      ctx2d.strokeStyle = PAPER_WHITE;
      ctx2d.lineWidth = 4;
      ctx2d.beginPath();
      ctx2d.moveTo(trunkX - 96, groundY + 126);
      ctx2d.lineTo(lensCx + lensR * 0.72, lensCy);
      ctx2d.stroke();
      ctx2d.strokeStyle = GRAPHITE;
      ctx2d.lineWidth = 1.5;
      ctx2d.stroke();
      ctx2d.restore();
    }
    drawMagnifyingCutaway(ctx2d, lensCx, lensCy, lensR, st.lensReveal, st.lensFill, p.accentAmber, bp, p.hatchDensity);

    // 8. Sequential Act 3 Botanical Leader Labels (non-overlapping, warm paper halo underneath)
    drawLeaderLabel(ctx2d, trunkX + 165, groundY + 34, W * 0.80, groundY + 46, '表土腐殖层', 'L0-L1 暖褐顺向排线', st.label1);
    drawLeaderLabel(ctx2d, trunkX - 178, groundY + 195, W * 0.55, H * 0.88, '外生菌根网', '深土白铅菌丝共生通道', st.label2);
    drawLeaderLabel(ctx2d, W * 0.78, H * 0.90, W * 0.81, H * 0.74, '地下含水层', '钴蓝毛细水文补给', st.label3);

    // 9. Upper-Left Hand-Drawn Specimen Title Plaque (dynamically measured width + crisp clip-wipe!)
    if (st.titleReveal > 0.01) {
      ctx2d.save();
      const bx = 46, by = 28, bh = 116;
      const tagStr = 'BOTANICAL CUTAWAY · 彩铅科普插画';
      const titleStr = '银杏古树 · 地下菌根剖面';
      const subStr = '暖白冷压纸齿  |  四层顺向排线与深土白铅网络';
      const tagFont = '500 14px "Barlow", "NotoSansSC", sans-serif';
      const titleFont = '400 38px "MaShanZheng", "NotoSansSC", sans-serif';
      const subFont = '500 16px "NotoSansSC", sans-serif';
      ctx2d.font = tagFont;
      const tagW = ctx2d.measureText(tagStr).width;
      ctx2d.font = titleFont;
      const titleW = ctx2d.measureText(titleStr).width;
      ctx2d.font = subFont;
      const subW = ctx2d.measureText(subStr).width;
      const bw = Math.max(472, Math.ceil(Math.max(tagW, titleW, subW) + 56));

      ctx2d.beginPath();
      ctx2d.rect(bx - 4, by - 4, (bw + 8) * st.titleReveal, bh + 8);
      ctx2d.clip();
      ctx2d.fillStyle = PAPER_WHITE;
      ctx2d.fillRect(bx, by, bw, bh);
      drawBoilPolyline(ctx2d, [[bx, by], [bx + bw, by], [bx + bw, by + bh], [bx, by + bh], [bx, by]], bp, 0.7, 2101, 1.8, GRAPHITE);
      ctx2d.fillStyle = p.accentAmber;
      ctx2d.fillRect(bx + 12, by + 15, 6, bh - 30);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = '#6f5c47';
      ctx2d.font = tagFont;
      ctx2d.fillText(tagStr, bx + 28, by + 14);
      ctx2d.fillStyle = GRAPHITE;
      ctx2d.font = titleFont;
      ctx2d.fillText(titleStr, bx + 26, by + 37);
      ctx2d.fillStyle = '#53493e';
      ctx2d.font = subFont;
      ctx2d.fillText(subStr, bx + 28, by + 84);
      ctx2d.restore();
    }

    // Bottom-left paper plate footer (crisp clip-wipe, zero alpha ghost)
    if (st.strataDraw > 0.25) {
      const fp = smoothstep(0.25, 0.65, st.strataDraw);
      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(42, H - 58, 322 * fp, 42);
      ctx2d.clip();
      ctx2d.fillStyle = PAPER_WHITE;
      ctx2d.fillRect(46, H - 54, 314, 34);
      ctx2d.strokeStyle = GRAPHITE;
      ctx2d.lineWidth = 1.2;
      ctx2d.strokeRect(46, H - 54, 314, 34);
      ctx2d.fillStyle = GRAPHITE;
      ctx2d.font = '500 15px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillText(`图版 01 · 一拍${p.cadenceStep}叶脉节拍 · 24 FPS`, 58, H - 37);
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
    const paperRgb = parseHexColor(p.paperTint, [244, 238, 225]);
    const amberRgb = parseHexColor(p.accentAmber, [216, 146, 36]);
    const coolRgb = [68, 84, 108];
    const graphiteFloor = [42, 36, 30];

    const grained = applyPaperGrainVignette(rgba, [w, h], {
      grain: p.paperGrain * 0.72,
      fiber: p.paperGrain * 0.45,
      vignette: 0.08,
      warmth: 0.05,
      seed: 73,
      lockToPaper: true,
    });

    const out = new Uint8ClampedArray(rgba.length);
    const dens = p.hatchDensity;
    const bp = st.boilPhase;
    const sweepX = Math.round(lerp(0.25, 1.0, st.strataDraw) * w);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = grained[i], g = grained[i + 1], b = grained[i + 2];
        const lum = rgbLuma(r, g, b);
        const tooth = samplePaperGrain(x, y, { scale: 0.18, fiber: 0.35, seed: 73 });
        const h1 = Math.sin((x * 0.78 + y * 0.56) * dens + tooth * 1.6);
        const h2 = Math.sin((x * 0.52 - y * 0.84) * dens * 1.15 - tooth * 1.4);
        const liftToPaper = clamp((h1 * 0.5 + 0.5) * p.paperGrain * 0.75 + (x > sweepX ? 0.35 : 0), 0, 0.65);

        let cr = lerp(r, paperRgb[0], liftToPaper * 0.58);
        let cg = lerp(g, paperRgb[1], liftToPaper * 0.58);
        let cb = lerp(b, paperRgb[2], liftToPaper * 0.58);

        if (lum < 0.48 && h2 > 0.25) {
          const coolAmt = (0.48 - lum) * 0.55;
          cr = lerp(cr, coolRgb[0], coolAmt);
          cg = lerp(cg, coolRgb[1], coolAmt);
          cb = lerp(cb, coolRgb[2], coolAmt);
        }
        if (r > b + 20 && lum > 0.32 && lum < 0.82) {
          cr = lerp(cr, amberRgb[0], 0.16);
          cg = lerp(cg, amberRgb[1], 0.16);
          cb = lerp(cb, amberRgb[2], 0.16);
        }
        const nx = Math.min(w - 1, x + 1);
        const ny = Math.min(h - 1, y + 1);
        const iR = (y * w + nx) * 4;
        const iD = (ny * w + x) * 4;
        const edge = Math.abs(lum - rgbLuma(rgba[iR], rgba[iR + 1], rgba[iR + 2]))
          + Math.abs(lum - rgbLuma(rgba[iD], rgba[iD + 1], rgba[iD + 2]));
        if (edge > 0.14 + (hash2d(x, y, 400 + bp * 97) - 0.5) * 0.05) {
          const gCol = mixRgb([cr, cg, cb], graphiteFloor, clamp(edge * 1.6, 0, 0.72));
          cr = gCol[0]; cg = gCol[1]; cb = gCol[2];
        }
        out[i] = clamp(Math.round(Math.max(graphiteFloor[0], cr)), 0, 255);
        out[i + 1] = clamp(Math.round(Math.max(graphiteFloor[1], cg)), 0, 255);
        out[i + 2] = clamp(Math.round(Math.max(graphiteFloor[2], cb)), 0, 255);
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
      cachedPattern = null;
    },
  };
}
