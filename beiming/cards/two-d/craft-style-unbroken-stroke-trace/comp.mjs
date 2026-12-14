// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 one-line 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/one-line/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/unbroken-stroke-trace comp: warm sheet anchored to the paper, the single trace as a pressure-width
// filled outline (bleed halo, dry-brush gaps, slow-pen pooling), the pooled eye, the pen's cast shadow,
// and a title written into empty paper. process() is a pixel filter that inks an input frame in one pass.
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor } from '../../_style-lib/raster.mjs';
import { buildTrace, evaluate, pressureOf } from './evaluate.mjs';

const CARD_ID = card.id;
const INK = [33, 28, 24];
const SHADOW = 'rgba(70, 56, 42, 1)';
const WIDTH_ZOOM_FLOOR = 1.5;
const TITLE_AT = [-506, -196];
const TITLE_SIZE = 108;
const SUBTITLE_AT = [-500, -146];
const SUBTITLE_SIZE = 30;

const sheetCache = new Map();

function surface(w, h) {
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs globalThis.OffscreenCanvas (run it in a browser host)`);
}

/** Periodic lattice value noise so sheet tiles repeat without seams. */
function loopNoise(x, y, period, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const m = (a) => ((a % period) + period) % period;
  const h = (a, b) => hash2d(m(a), m(b), seed);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}

function greyTile(size, shade) {
  const c = surface(size, size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let y = 0, i = 0; y < size; y++) {
    for (let x = 0; x < size; x++, i += 4) {
      const v = clamp(Math.round(shade(x, y)), 0, 255);
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** Sheet textures (built once): broad cloudy mottling, fibre layer, and the tooth that shows through ink. */
function sheetTextures() {
  if (sheetCache.has('tiles')) return sheetCache.get('tiles');
  const MOTTLE = 256;
  const mottle = greyTile(MOTTLE, (x, y) => {
    const a = loopNoise((x / MOTTLE) * 5, (y / MOTTLE) * 5, 5, 401);
    const b = loopNoise((x / MOTTLE) * 13, (y / MOTTLE) * 13, 13, 402);
    return 128 + (a - 0.5) * 54 + (b - 0.5) * 30;
  });

  const FIBRE = 512;
  const fibre = greyTile(FIBRE, (x, y) => 128 + (hash2d(x, y, 403) - 0.5) * 12);
  const fg = fibre.getContext('2d');
  const rng = makeRng('unbroken-stroke-trace/fibre');
  for (let i = 0; i < 1500; i++) {
    const x = rng.next() * FIBRE;
    const y = rng.next() * FIBRE;
    const len = 8 + rng.next() * 30;
    const dir = rng.next() * TAU;
    const bend = (rng.next() - 0.5) * 0.9;
    const pale = rng.next() < 0.62;
    fg.strokeStyle = pale ? `rgba(255,253,246,${(0.1 + rng.next() * 0.15).toFixed(3)})` : `rgba(70,58,44,${(0.05 + rng.next() * 0.07).toFixed(3)})`;
    fg.lineWidth = 0.5 + rng.next() * 0.8;
    fg.beginPath();
    for (const ox of [-FIBRE, 0, FIBRE]) {
      for (const oy of [-FIBRE, 0, FIBRE]) {
        const bx = x + ox;
        const by = y + oy;
        fg.moveTo(bx, by);
        fg.quadraticCurveTo(bx + Math.cos(dir + bend) * len * 0.5, by + Math.sin(dir + bend) * len * 0.5, bx + Math.cos(dir) * len, by + Math.sin(dir) * len);
      }
    }
    fg.stroke();
  }

  const TOOTH = 256;
  const tooth = surface(TOOTH, TOOTH);
  const tg = tooth.getContext('2d');
  tg.fillStyle = '#000';
  tg.fillRect(0, 0, TOOTH, TOOTH);
  const trng = makeRng('unbroken-stroke-trace/tooth');
  for (let i = 0; i < 2300; i++) {
    tg.fillStyle = `rgba(255,251,242,${(0.12 + trng.next() * 0.34).toFixed(3)})`;
    tg.beginPath();
    tg.arc(trng.next() * TOOTH, trng.next() * TOOTH, 0.35 + trng.next() * 0.9, 0, TAU);
    tg.fill();
  }

  const tiles = { mottle, fibre, tooth, sizes: { mottle: MOTTLE, fibre: FIBRE, tooth: TOOTH } };
  sheetCache.set('tiles', tiles);
  return tiles;
}

/** World (sheet units) -> screen affine for camera { x, y, zoom, roll } at frame size W x H. */
function viewOf(cam, W, H) {
  const k = cam.zoom * (W / 1280);
  const cr = Math.cos(-cam.roll);
  const sr = Math.sin(-cam.roll);
  const e = W / 2 - (cr * cam.x - sr * cam.y) * k;
  const f = H / 2 - (sr * cam.x + cr * cam.y) * k;
  return {
    k,
    m: [cr * k, sr * k, -sr * k, cr * k, e, f],
    at: (x, y) => [cr * k * x - sr * k * y + e, sr * k * x + cr * k * y + f],
  };
}

function layTile(ctx, img, tileSize, worldSize, view, op, alpha) {
  if (alpha <= 0.01) return;
  const pat = ctx.createPattern(img, 'repeat');
  const s = worldSize / tileSize;
  const [a, b, c, d, e, f] = view.m;
  pat.setTransform(new globalThis.DOMMatrix([a * s, b * s, c * s, d * s, e, f]));
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = op;
  ctx.globalAlpha = alpha;
  ctx.fillStyle = pat;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

function laySheet(ctx, W, H, view, zoom, paperRgb) {
  const tiles = sheetTextures();
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = `rgb(${paperRgb.join(',')})`;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  layTile(ctx, tiles.mottle, tiles.sizes.mottle, 1000, view, 'soft-light', 0.62);
  // Fine fibres only read up close; at wide zoom they would shimmer, so hand over to a coarse copy.
  const near = clamp((zoom - 0.85) / 1.3, 0, 1);
  layTile(ctx, tiles.fibre, tiles.sizes.fibre, 230, view, 'soft-light', 0.75 * near);
  layTile(ctx, tiles.fibre, tiles.sizes.fibre, 880, view, 'soft-light', 0.18 + 0.4 * (1 - near));
}

// ---------------------------------------------------------------- the trace

function mixRgb(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/**
 * Screen-space outline of the trace up to the fractional nib index `head`.
 * Returns parallel arrays (x, y, normal, width, colour key) for samples 0..m.
 */
function outlineOf(trace, head, view, look, W, H) {
  const n = Math.min(trace.N - 1, Math.floor(head));
  const frac = head - n;
  const m = frac > 1e-4 && n + 1 < trace.N ? n + 1 : n;
  const sx = new Float32Array(m + 1);
  const sy = new Float32Array(m + 1);
  for (let i = 0; i <= n; i++) {
    const p = view.at(trace.X[i], trace.Y[i]);
    sx[i] = p[0];
    sy[i] = p[1];
  }
  if (m > n) {
    const p = view.at(lerp(trace.X[n], trace.X[n + 1], frac), lerp(trace.Y[n], trace.Y[n + 1], frac));
    sx[m] = p[0];
    sy[m] = p[1];
  }
  const nx = new Float32Array(m + 1);
  const ny = new Float32Array(m + 1);
  const wd = new Float32Array(m + 1);
  const seen = new Uint8Array(m + 1);
  const kw = Math.max(look.zoom, WIDTH_ZOOM_FLOOR) * (W / 1280);
  const pad = 40;
  for (let i = 0; i <= m; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(m, i + 1);
    const dx = sx[b] - sx[a];
    const dy = sy[b] - sy[a];
    const l = Math.hypot(dx, dy) || 1;
    nx[i] = -dy / l;
    ny[i] = dx / l;
    const ii = Math.min(i, n);
    let w = trace.BASE_W[ii] * pressureOf(trace.V[ii], look.pressureGain) * (0.92 + 0.16 * trace.GRAIN[ii]) * look.weight * kw;
    const fromNib = m - i;
    if (fromNib < 4) w *= 0.72 + 0.07 * fromNib;
    wd[i] = Math.max(0.55, w);
    seen[i] = sx[i] > -pad && sx[i] < W + pad && sy[i] > -pad && sy[i] < H + pad ? 1 : 0;
  }
  return { n, m, sx, sy, nx, ny, wd, seen };
}

/** Split the drawn trace into fillable runs by colour, visibility and dry-brush gaps. */
function runsOf(trace, ol, strand = -1) {
  const runs = [];
  let cur = null;
  for (let i = 0; i <= ol.m; i++) {
    const ii = Math.min(i, ol.n);
    let on = ol.seen[i] || (i > 0 && ol.seen[i - 1]) || (i < ol.m && ol.seen[i + 1]);
    const dry = trace.DRY[ii];
    if (on && dry > 0.01) {
      const s = trace.S[ii];
      if (strand < 0) {
        const g = 0.68 * hashlessNoise(s / 19 + 3.3) + 0.32 * hashlessNoise(s / 6.5 + 8.1);
        if (g < dry * 0.5) on = false;
      } else if (hashlessNoise(s / (8 + strand * 3.5) + strand * 11.7) < 0.22 + dry * 0.3) {
        on = false;
      }
    }
    if (strand >= 0 && dry <= 0.01) on = false;
    const key = Math.round(trace.ACCENT[ii] * 12) * 1000 + Math.round(trace.ALPHA[ii] * 60);
    if (!on) {
      if (cur) runs.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { a: i, b: i, key, at: ii };
    else if (key !== cur.key) {
      cur.b = i;
      runs.push(cur);
      cur = { a: i, b: i, key, at: ii };
    } else cur.b = i;
  }
  if (cur) runs.push(cur);
  return runs;
}

/** 1D smooth noise in [0, 1] keyed on arc length (fixed to the sheet, so gaps never flicker). */
function hashlessNoise(x) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return lerp(hash2d(i, 0, 907), hash2d(i + 1, 0, 907), u);
}

function fillRun(ctx, ol, run, widthScale, offset, fill) {
  if (run.b <= run.a) return;
  const { sx, sy, nx, ny, wd } = ol;
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = run.a; i <= run.b; i++) {
    const half = (wd[i] * widthScale) / 2;
    const o = offset * wd[i];
    ctx.lineTo(sx[i] + nx[i] * (o + half), sy[i] + ny[i] * (o + half));
  }
  for (let i = run.b; i >= run.a; i--) {
    const half = (wd[i] * widthScale) / 2;
    const o = offset * wd[i];
    ctx.lineTo(sx[i] + nx[i] * (o - half), sy[i] + ny[i] * (o - half));
  }
  ctx.closePath();
  ctx.fill();
  for (const i of [run.a, run.b]) {
    const o = offset * wd[i];
    ctx.beginPath();
    ctx.arc(sx[i] + nx[i] * o, sy[i] + ny[i] * o, (wd[i] * widthScale) / 2, 0, TAU);
    ctx.fill();
  }
}

function colourAt(trace, i, look) {
  const base = mixRgb(INK, look.accentRgb, trace.ACCENT[i]);
  const c = mixRgb(look.paperRgb, base, trace.ALPHA[i]);
  return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
}

function layTrace(ctx, trace, head, view, look, W, H) {
  const ol = outlineOf(trace, head, view, look, W, H);
  if (ol.m < 1) return;
  const runs = runsOf(trace, ol);

  // Bleed: the same outline a little wider, softened as one layer, laid under the body.
  let bleed = sheetCache.get(`bleed:${W}x${H}`);
  if (!bleed) {
    bleed = surface(W, H);
    sheetCache.set(`bleed:${W}x${H}`, bleed);
  }
  const bg = bleed.getContext('2d');
  bg.setTransform(1, 0, 0, 1, 0, 0);
  bg.clearRect(0, 0, W, H);
  for (const r of runs) fillRun(bg, ol, r, 1 + 1.5 / Math.max(1, ol.wd[r.a]), 0, colourAt(trace, r.at, look));
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 0.2;
  ctx.filter = `blur(${Math.max(0.6, view.k * 0.85).toFixed(2)}px)`;
  ctx.drawImage(bleed, 0, 0);
  ctx.restore();

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  for (const r of runs) fillRun(ctx, ol, r, 1, 0, colourAt(trace, r.at, look));
  // Dry stretches: thin bristle tracks keep running through the gaps.
  for (const [strand, off] of [[0, -0.3], [1, 0.06], [2, 0.34]]) {
    for (const r of runsOf(trace, ol, strand)) fillRun(ctx, ol, r, 0.26, off, colourAt(trace, r.at, look));
  }
  // Slow pen pools ink: extra round deposits where the nib crawled.
  for (let i = 0; i <= ol.n; i += 2) {
    if (!ol.seen[i]) continue;
    const v = trace.V[i];
    if (v > 58) continue;
    ctx.fillStyle = colourAt(trace, i, look);
    ctx.beginPath();
    ctx.arc(ol.sx[i], ol.sy[i], ol.wd[i] * (0.55 + 0.3 * (1 - v / 58)), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** The pooled eye: ink keeps spreading after the stop, a slightly sagging disc with a darker tide line. */
function layPool(ctx, trace, state, view, look) {
  const hold = trace.holds[0];
  if (!hold || state.pool <= 0) return;
  const g = state.pool;
  const [cx, cy0] = view.at(trace.X[hold.index], trace.Y[hold.index]);
  const kw = Math.max(state.cam.zoom, WIDTH_ZOOM_FLOOR) * (ctx.canvas.width / 1280);
  const R = (trace.BASE_W[hold.index] * 0.65 * look.weight + 6.2 * g) * kw;
  const cy = cy0 + R * 0.18 * g;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.beginPath();
  const steps = 72;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * TAU;
    const sag = 1 + 0.12 * g * Math.max(0, Math.sin(a));
    const r = R * sag * (0.93 + 0.1 * hashlessNoise(i * 0.41 + 2) + 0.05 * hashlessNoise(i * 1.7 + 9) * g);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  ctx.closePath();
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 1.12);
  const ink = INK.join(',');
  grad.addColorStop(0, `rgba(${ink},0.86)`);
  grad.addColorStop(0.68, `rgba(${ink},0.72)`);
  grad.addColorStop(0.88, `rgba(${ink},0.96)`);
  grad.addColorStop(1, `rgba(${ink},0.7)`);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

/** The pen itself is never drawn: only its blurred cast shadow and, when touching, a contact dot. */
function layPenShadow(ctx, state, view) {
  if (state.penLift >= 0.999) return;
  const [x, y] = view.at(state.nib[0], state.nib[1]);
  const k = view.k;
  const dir = [0.53, 0.848];
  const nrm = [-dir[1], dir[0]];
  const lift = state.penLift;
  const start = (5 + lift * 64) * Math.max(1, k * 0.4);
  const L = 540 * k;
  const w0 = 1.2 * k + 1.4;
  const w1 = 17 * k;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = `blur(${(3 + 2.1 * k).toFixed(1)}px)`;
  ctx.globalAlpha = 0.14 * (1 - lift * 0.55);
  ctx.fillStyle = SHADOW;
  ctx.beginPath();
  ctx.moveTo(x + dir[0] * start + nrm[0] * w0, y + dir[1] * start + nrm[1] * w0);
  ctx.lineTo(x + dir[0] * L + nrm[0] * w1, y + dir[1] * L + nrm[1] * w1);
  ctx.lineTo(x + dir[0] * L - nrm[0] * w1, y + dir[1] * L - nrm[1] * w1);
  ctx.lineTo(x + dir[0] * start - nrm[0] * w0, y + dir[1] * start - nrm[1] * w0);
  ctx.closePath();
  ctx.fill();
  ctx.filter = 'none';
  ctx.globalAlpha = 1;
  if (lift < 0.04) {
    ctx.fillStyle = `rgba(${INK.join(',')},0.88)`;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1.4, 0.95 * k), 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** Text written on left to right in empty paper; anchored to the sheet so it rides the camera. */
function writeOn(ctx, view, text, font, at, progress, rgba, spacing = 0) {
  if (progress <= 0.001) return;
  ctx.save();
  ctx.setTransform(...view.m);
  ctx.font = font;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  if (spacing && 'letterSpacing' in ctx) ctx.letterSpacing = `${spacing}px`;
  const width = ctx.measureText(text).width;
  const feather = Math.max(12, width * 0.14);
  const edge = lerp(-feather, width + feather, progress);
  const grad = ctx.createLinearGradient(at[0], 0, at[0] + width + feather, 0);
  const stop = (x) => clamp(x / (width + feather), 0, 1);
  grad.addColorStop(0, `rgba(${rgba})`);
  grad.addColorStop(stop(Math.max(0, edge)), `rgba(${rgba})`);
  grad.addColorStop(stop(Math.max(0, edge) + feather), `rgba(${rgba.replace(/[^,]+$/, '0')})`);
  grad.addColorStop(1, `rgba(${rgba.replace(/[^,]+$/, '0')})`);
  ctx.fillStyle = grad;
  ctx.fillText(text, at[0], at[1]);
  ctx.restore();
}

function layTooth(ctx, view, zoom) {
  const tiles = sheetTextures();
  layTile(ctx, tiles.tooth, tiles.sizes.tooth, 80, view, 'screen', 0.3 * clamp((zoom - 1.25) / 1.3, 0, 1));
}

function layVignette(ctx, W, H) {
  const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.36, W / 2, H / 2, H * 1.04);
  g.addColorStop(0, 'rgba(96,74,52,0)');
  g.addColorStop(1, 'rgba(96,74,52,0.14)');
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function lookOf(p, zoom) {
  return {
    weight: p.strokeWeight,
    pressureGain: p.pressureGain,
    paperRgb: parseHexColor(p.paperTone, [242, 236, 224]),
    accentRgb: parseHexColor(p.accentInk, [184, 60, 42]),
    zoom,
  };
}

// ---------------------------------------------------------------- pixel filter: ink an input frame in one pass

/** Single-pass trace order over the frame: serpentine bands, so the reveal front is one moving nib. */
export function passOrder(x, y, w, h, bands) {
  const band = Math.min(bands - 1, Math.floor((y / h) * bands));
  const along = w > 1 ? x / (w - 1) : 0;
  return (band + (band % 2 === 0 ? along : 1 - along)) / bands;
}

function inkFrame(rgba, w, h, state, p) {
  const paperRgb = parseHexColor(p.paperTone, [242, 236, 224]);
  const accentRgb = parseHexColor(p.accentInk, [184, 60, 42]);
  const weight = clamp((p.strokeWeight - 0.5) / 1.5, 0, 1);
  const edges = applySobelInkEdges(rgba, [w, h], {
    threshold: lerp(0.3, 0.1, weight),
    ink: [255, 255, 255],
    paper: [0, 0, 0],
    strength: 1,
  });
  const trace = buildTrace();
  const progress = state.t < trace.T[0] ? 0 : clamp(state.arc / trace.length, 0, 1);
  const bands = Math.max(3, Math.round(h / 12));
  const out = new Uint8ClampedArray(rgba.length);
  let nibX;
  let nibY;
  {
    const band = Math.min(bands - 1, Math.floor(progress * bands));
    const along = progress * bands - band;
    nibX = (band % 2 === 0 ? along : 1 - along) * (w - 1);
    nibY = ((band + 0.5) / bands) * h;
  }
  const shadowLen = Math.max(6, w * 0.4);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let r = paperRgb[0];
      let g = paperRgb[1];
      let b = paperRgb[2];
      const e = edges[i] / 255;
      if (e > 0.02 && passOrder(x, y, w, h, bands) <= progress) {
        const chroma = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
        const warm = rgba[i] > rgba[i + 2] + 40 && chroma > 110;
        const ink = warm ? accentRgb : INK;
        const a = clamp(e * (0.75 + 0.5 * pressureOf(state.speed, p.pressureGain) - 0.5), 0, 1);
        r = lerp(r, ink[0], a);
        g = lerp(g, ink[1], a);
        b = lerp(b, ink[2], a);
      }
      // Cast shadow of the (unseen) pen, lying down-right from the reveal front.
      if (progress > 0 && progress < 1) {
        const dx = x - nibX;
        const dy = y - nibY;
        const along = dx * 0.53 + dy * 0.848;
        const across = Math.abs(-dx * 0.848 + dy * 0.53);
        if (along > 1 && along < shadowLen && across < 1 + along * 0.06) {
          const k = 1 - 0.12 * (1 - along / shadowLen);
          r *= k;
          g *= k;
          b *= k;
        }
      }
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = rgba[i + 3];
    }
  }
  return applyPaperGrainVignette(out, [w, h], { grain: 0.03, fiber: 0.04, vignette: 0.12, warmth: 0.03, seed: 77, lockToPaper: true });
}

// ---------------------------------------------------------------- card entry

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        if (frame === null) throw new Error(`${CARD_ID}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return inkFrame(rgba, w, h, styleState, resolved);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = state.params ?? resolved;
        const trace = buildTrace();
        const view = viewOf(state.cam, W, H);
        const look = lookOf(p, state.cam.zoom);

        laySheet(ctx2d, W, H, view, state.cam.zoom, look.paperRgb);
        if (state.t >= trace.T[0]) layTrace(ctx2d, trace, state.head, view, look, W, H);
        layPool(ctx2d, trace, state, view, look);
        layTooth(ctx2d, view, state.cam.zoom);
        writeOn(ctx2d, view, '北冥', `400 ${TITLE_SIZE}px "MaShanZheng"`, TITLE_AT, state.titleP, `${INK.join(',')},0.9`);
        writeOn(ctx2d, view, '远航', `300 ${SUBTITLE_SIZE}px "NotoSansSC"`, SUBTITLE_AT, state.subtitleP, `${INK.join(',')},0.78`, 14);
        layVignette(ctx2d, W, H);
        layPenShadow(ctx2d, state, view);
      },
    },
    dispose() {},
  };
}

