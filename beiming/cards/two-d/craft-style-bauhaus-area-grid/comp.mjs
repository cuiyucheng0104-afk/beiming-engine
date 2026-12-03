// bm/bauhaus-area-grid comp implementation:
// 10s pure-code film "比例秩序：红黄蓝格律重构" + pure-JS 6-role Bauhaus posterize + grid filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, paperGrain as samplePaperGrain, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { applyPosterizePalette, parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const OCHRE = '#e4ae1d';
const AUX_SLATE = '#b4c0c7';
const INK_BLACK = '#141923';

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

function buildMattePaper(ctx, paperHex) {
  const tile = makeOffscreenCanvas(ctx, 160, 160);
  if (!tile) return null;
  const g = tile.getContext('2d');
  const img = g.createImageData(160, 160);
  const base = parseHexColor(paperHex, [243, 237, 224]);
  for (let y = 0, i = 0; y < 160; y++) {
    for (let x = 0; x < 160; x++, i += 4) {
      const n = samplePaperGrain(x, y, { scale: 0.16, fiber: 0.22, seed: 31 }) * 6.5;
      img.data[i] = clamp(Math.round(base[0] + n), 200, 255);
      img.data[i + 1] = clamp(Math.round(base[1] + n), 195, 252);
      img.data[i + 2] = clamp(Math.round(base[2] + n * 0.9), 185, 245);
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(tile, 'repeat');
}

function drawCrosshair(ctx, x, y, r, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(x - r, y);
  ctx.lineTo(x + r, y);
  ctx.moveTo(x, y - r);
  ctx.lineTo(x, y + r);
  ctx.stroke();
  ctx.restore();
}

function drawClippedSlotText(ctx, text, x, y, font, color, progress, lineH, align = 'left') {
  if (progress <= 0.01) return;
  ctx.save();
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = 'top';
  const tw = ctx.measureText(text).width + 24;
  const rx = align === 'right' ? x - tw : align === 'center' ? x - tw * 0.5 : x - 6;
  ctx.beginPath();
  ctx.rect(rx, y - 4, tw + 12, lineH + 10);
  ctx.clip();
  const dy = (1 - progress) * (lineH + 14);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + dy);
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
    const bar = p.gridBarPx;
    const m = 44;

    // 1. Static matte museum poster paper ground (>= 40% area)
    if (!cachedPaper || cachedKey !== p.paperColor) {
      cachedPaper = buildMattePaper(ctx2d, p.paperColor);
      cachedKey = p.paperColor;
    }
    ctx2d.fillStyle = cachedPaper ?? p.paperColor;
    ctx2d.fillRect(0, 0, W, H);
    ctx2d.lineCap = 'butt';
    ctx2d.lineJoin = 'miter';

    const x1 = Math.round(m + (W - m * 2) * st.railX1);
    const x2 = Math.round(m + (W - m * 2) * st.railX2);
    const y1 = Math.round(m + (H - m * 2) * st.railY1);
    const y2 = Math.round(m + (H - m * 2) * st.railY2);

    // 2. Functional construction hairlines (never intersect top-right telemetry text!)
    const earlyHud = smoothstep(0.30, 0.95, st.t) * (1 - smoothstep(6.2, 6.65, st.t));
    const hudKeepoutX = x1 + 16;
    const hudKeepoutY = m + 168;
    const gStart = st.guideRetract;
    const gEnd = st.guideIn;
    if (gEnd > gStart + 0.01) {
      ctx2d.save();
      ctx2d.strokeStyle = INK_BLACK;
      ctx2d.lineWidth = 1.1;
      const vGuides = [
        m + (W - m * 2) * (1 / 3),
        m + (W - m * 2) / p.ratioMode,
        m + (W - m * 2) * (1 - 1 / p.ratioMode),
      ];
      const hGuides = [
        m + (H - m * 2) * (1 / 3),
        m + (H - m * 2) * (2 / 3),
        m + (H - m * 2) / p.ratioMode,
      ];
      const vY0Base = lerp(m, H - m, gStart);
      const vY1 = lerp(m, H - m, gEnd);
      for (const gx of vGuides) {
        const y0 = earlyHud > 0.01 && gx >= hudKeepoutX ? Math.max(vY0Base, hudKeepoutY) : vY0Base;
        if (vY1 > y0 + 2) {
          ctx2d.beginPath();
          ctx2d.moveTo(gx, y0);
          ctx2d.lineTo(gx, vY1);
          ctx2d.stroke();
        }
      }
      const hX0 = lerp(m, W - m, gStart);
      const hX1Base = lerp(m, W - m, gEnd);
      for (const gy of hGuides) {
        const xEnd = earlyHud > 0.01 && gy <= hudKeepoutY ? Math.min(hX1Base, x1) : hX1Base;
        if (xEnd > hX0 + 2) {
          ctx2d.beginPath();
          ctx2d.moveTo(hX0, gy);
          ctx2d.lineTo(xEnd, gy);
          ctx2d.stroke();
        }
      }
      ctx2d.restore();
    }

    // 3. Auxiliary trajectory sector & compass rings (Role 5: Slate)
    const unitR = 52;
    const heroCx = Math.round(lerp(lerp(x1, x2 + 122, st.toAct2), x2 + 104, st.toAct3));
    const heroCy = Math.round(lerp(lerp(y1, y2 + 140, st.toAct2), y2 + 116, st.toAct3));

    if (st.areaStep1 > 0.15) {
      const arcSweep = smoothstep(0.15, 0.95, st.areaStep1) * Math.PI * 0.5;
      ctx2d.save();
      ctx2d.fillStyle = AUX_SLATE;
      ctx2d.beginPath();
      ctx2d.moveTo(heroCx, heroCy);
      ctx2d.arc(heroCx, heroCy, unitR * Math.SQRT2 * 1.4, -Math.PI * 0.5, -Math.PI * 0.5 + arcSweep);
      ctx2d.closePath();
      ctx2d.fill();

      if (st.areaStep2 > 0.02) {
        ctx2d.strokeStyle = INK_BLACK;
        ctx2d.lineWidth = 1.6;
        ctx2d.beginPath();
        ctx2d.arc(heroCx, heroCy, unitR * Math.SQRT2 * st.areaStep2, 0, TAU);
        ctx2d.stroke();
      }
      if (st.areaStep4 > 0.02) {
        ctx2d.strokeStyle = AUX_SLATE;
        ctx2d.lineWidth = 2.2;
        ctx2d.beginPath();
        ctx2d.arc(heroCx, heroCy, unitR * 2 * st.areaStep4, 0, TAU);
        ctx2d.stroke();
      }
      ctx2d.restore();
    }

    // 4. Primary Color Field (Role 3: Cobalt Blue — strictly in left/center geometric arena!)
    if (st.blueFieldP > 0.01) {
      ctx2d.save();
      const bx0 = Math.round(lerp(x2 + bar * 0.5, m + bar * 0.5, st.toAct3));
      const by0 = Math.round(lerp(m + bar * 0.5, y2 + bar * 0.5, st.toAct3));
      const bw = Math.round(lerp(x1 - x2 - bar, x2 - m - bar, st.toAct3)) * st.blueFieldP;
      const bh = Math.round(lerp(lerp(y1 - m - bar, y2 - m - bar, st.toAct2), y1 - y2 - bar, st.toAct3));
      ctx2d.fillStyle = p.fieldBlue;
      ctx2d.fillRect(bx0, by0, Math.max(0, bw), Math.max(0, bh));

      // Iconic cobalt quarter-arch monument inside center compartment (Act 2 & Act 3)
      const archP = smoothstep(0.15, 1.0, Math.max(st.toAct2, st.toAct3));
      if (archP > 0.01) {
        const ax = x1 - bar * 0.5;
        const ay = y1 - bar * 0.5;
        const ar = Math.min(x1 - x2 - bar, y1 - y2 - bar) * 0.90 * archP;
        if (ar > 12) {
          ctx2d.beginPath();
          ctx2d.moveTo(ax, ay);
          ctx2d.arc(ax, ay, ar, Math.PI, Math.PI * 1.5);
          ctx2d.closePath();
          ctx2d.fillStyle = p.fieldBlue;
          ctx2d.fill();
          if (st.cutoutP > 0.05) {
            const cutR = ar * 0.44 * st.cutoutP;
            const cutX = ax - ar * 0.48, cutY = ay - ar * 0.48;
            ctx2d.fillStyle = cachedPaper ?? p.paperColor;
            ctx2d.beginPath();
            ctx2d.arc(cutX, cutY, cutR, 0, TAU);
            ctx2d.fill();
            // Subtle Act 3 compass degree arc ticking inside cutout
            if (st.compassSweep > 0.02) {
              ctx2d.strokeStyle = p.heroRed;
              ctx2d.lineWidth = 2.6;
              ctx2d.beginPath();
              ctx2d.arc(cutX, cutY, cutR * 0.68, -Math.PI * 0.5, -Math.PI * 0.5 + st.compassSweep * Math.PI * 0.5);
              ctx2d.stroke();
            }
            drawCrosshair(ctx2d, cutX, cutY, 9, INK_BLACK);
          }
        }
      }
      ctx2d.restore();
    }

    // 5. Fulcrum & Base Geometric Block (Role 4: Ochre Gold)
    if (st.ochreTriP > 0.01) {
      ctx2d.save();
      const tx0 = m + bar * 0.5;
      const ty0 = y1 + bar * 0.5;
      const tw = (x1 - m - bar) * 0.64 * st.ochreTriP;
      const th = (H - m - y1 - bar) * 0.96;
      ctx2d.fillStyle = OCHRE;
      ctx2d.beginPath();
      ctx2d.moveTo(tx0, ty0 + th);
      ctx2d.lineTo(tx0 + tw, ty0 + th);
      ctx2d.lineTo(tx0, ty0);
      ctx2d.closePath();
      ctx2d.fill();

      const sqP = easeOutCubic(smoothstep(0.1, 0.95, st.toAct3));
      if (sqP > 0.01) {
        const sqS = Math.min(x2 - m - bar, y2 - m - bar) * sqP;
        ctx2d.fillRect(m + bar * 0.5, m + bar * 0.5, sqS, sqS);
      }
      ctx2d.restore();
    }

    // 6. Protagonist Unit Circle (Role 2: Hero Red — true sqrt(2) mathematical area radius)
    if (st.areaStep1 > 0.01) {
      const rNow = unitR * st.areaStep1 * lerp(1, Math.SQRT2, st.areaStep2 * 0.62);
      ctx2d.save();
      ctx2d.fillStyle = p.heroRed;
      ctx2d.beginPath();
      ctx2d.arc(heroCx, heroCy, rNow, 0, TAU);
      ctx2d.fill();
      drawCrosshair(ctx2d, heroCx, heroCy, 10, p.paperColor);

      if (st.areaStep2 > 0.25) {
        const tanP = smoothstep(0.25, 0.9, st.areaStep2);
        ctx2d.strokeStyle = INK_BLACK;
        ctx2d.lineWidth = 2.0;
        ctx2d.beginPath();
        ctx2d.moveTo(heroCx, heroCy - rNow);
        ctx2d.lineTo(lerp(heroCx, x1 - bar, tanP), heroCy - rNow);
        ctx2d.moveTo(heroCx, heroCy + rNow);
        ctx2d.lineTo(lerp(heroCx, x1 - bar, tanP), heroCy + rNow);
        ctx2d.stroke();
      }
      ctx2d.restore();
    }

    // 7. Pure-Rolling Cycloid Disc along Right Lower Horizontal Rail (strictly inside poster bounds!)
    const rollVis = smoothstep(3.15, 3.55, st.t) * (1 - smoothstep(6.35, 6.85, st.t));
    if (rollVis > 0.02) {
      const rRoll = 36;
      const rx0 = x1 + 64;
      const maxTravel = Math.max(80, (W - m - 64) - rx0);
      const distNow = st.rollP * maxTravel;
      const rcx = rx0 + distNow;
      const rcy = y1 - bar * 0.5 - rRoll;
      ctx2d.save();
      ctx2d.strokeStyle = p.heroRed;
      ctx2d.lineWidth = 2.6;
      ctx2d.beginPath();
      const steps = 48;
      for (let s = 0; s <= steps; s++) {
        const u = (s / steps) * st.rollP;
        const dist = u * maxTravel;
        const th = dist / rRoll;
        const px = rx0 + dist - Math.sin(th) * rRoll;
        const py = rcy + Math.cos(th) * rRoll;
        if (s === 0) ctx2d.moveTo(px, py);
        else ctx2d.lineTo(px, py);
      }
      ctx2d.stroke();
      ctx2d.fillStyle = INK_BLACK;
      ctx2d.beginPath();
      ctx2d.arc(rcx, rcy, rRoll * rollVis, 0, TAU);
      ctx2d.fill();
      ctx2d.strokeStyle = p.paperColor;
      ctx2d.lineWidth = 3;
      ctx2d.beginPath();
      ctx2d.moveTo(rcx, rcy);
      const ang = distNow / rRoll;
      ctx2d.lineTo(rcx - Math.sin(ang) * rRoll * rollVis, rcy + Math.cos(ang) * rRoll * rollVis);
      ctx2d.stroke();
      ctx2d.restore();
    }

    // 8. Bold Deep Blue-Black Structural Bauhaus Grid Bars (Role 6)
    if (st.barsLock > 0.01) {
      ctx2d.save();
      ctx2d.fillStyle = INK_BLACK;
      const vLen = (H - m * 2) * st.barsLock;
      const hLen = (W - m * 2) * st.barsLock;
      ctx2d.fillRect(x1 - bar * 0.5, m, bar, vLen);
      ctx2d.fillRect(x2 - bar * 0.5, m, bar * 0.72, Math.max(0, y1 - m) * st.barsLock);
      ctx2d.fillRect(m, y1 - bar * 0.5, hLen, bar);
      ctx2d.fillRect(m, y2 - bar * 0.5, Math.max(0, x1 - m) * st.barsLock, bar * 0.72);
      drawCrosshair(ctx2d, m, m, 9, INK_BLACK);
      drawCrosshair(ctx2d, W - m, m, 9, INK_BLACK);
      drawCrosshair(ctx2d, m, H - m, 9, INK_BLACK);
      ctx2d.restore();
    }

    // 9. Act 1/2 Live Ratio Readout strictly inside open right cream bay (ZERO bar/shape/hairline overlap!)
    if (earlyHud > 0.02) {
      const rx = x1 + 42;
      const ry = m + 36;
      drawClippedSlotText(ctx2d, `RATIO  1 : ${p.ratioMode.toFixed(3)}`, rx, ry, '500 22px "Barlow", sans-serif', INK_BLACK, earlyHud, 28);
      ctx2d.fillStyle = INK_BLACK;
      ctx2d.fillRect(rx, ry + 32, 340 * earlyHud, 2);
      const areaLabel = st.act === 1 ? 'A = 1.00  ·  φ 黄金分割构建' : 'A = 1 → √2 → 2  ·  面积倍增律';
      drawClippedSlotText(ctx2d, areaLabel, rx, ry + 48, '700 26px "NotoSansSC", sans-serif', p.heroRed, earlyHud, 36);
      if (st.act === 2) {
        drawClippedSlotText(ctx2d, 'CYCLOID PURE ROLL  ·  纯滚动摆线验证', rx, ry + 96, '500 15px "Barlow", "NotoSansSC", sans-serif', p.fieldBlue, earlyHud, 22);
      }
    }

    // 10. Act 3 Iconic Museum Poster Typography (open right matte cream bay, ZERO hairlines!)
    if (st.titleSlot > 0.01) {
      const tx = x1 + 42;
      const ty = m + 36;
      drawClippedSlotText(ctx2d, `02  /  RATIO  1 : √2 : ${p.ratioMode.toFixed(2)}`, tx, ty, '500 18px "Barlow", sans-serif', p.fieldBlue, st.titleSlot, 24);
      ctx2d.fillStyle = INK_BLACK;
      ctx2d.fillRect(tx, ty + 32, 396 * st.titleSlot, 2.5);

      drawClippedSlotText(ctx2d, '比例秩序', tx, ty + 52, '700 68px "NotoSansSC", sans-serif', INK_BLACK, st.titleSlot, 80);
      drawClippedSlotText(ctx2d, '红黄蓝格律重构', tx, ty + 138, '700 32px "NotoSansSC", sans-serif', p.heroRed, st.subSlot, 44);

      // Geometric area legend + dynamic horizontal proportion bars (evolves clearly from 7.6s -> 9.2s)
      if (st.legendP > 0.05) {
        const ly = ty + 214;
        const lp = st.legendP;
        ctx2d.save();
        ctx2d.fillStyle = p.heroRed;
        ctx2d.beginPath();
        ctx2d.arc(tx + 12, ly + 12, 11 * lp, 0, TAU);
        ctx2d.fill();
        ctx2d.fillStyle = OCHRE;
        ctx2d.beginPath();
        ctx2d.moveTo(tx + 126, ly + 23);
        ctx2d.lineTo(tx + 148, ly + 23);
        ctx2d.lineTo(tx + 137, ly + 2);
        ctx2d.closePath();
        ctx2d.fill();
        ctx2d.fillStyle = p.fieldBlue;
        ctx2d.fillRect(tx + 258, ly + 2, 21 * lp, 21 * lp);
        ctx2d.fillStyle = INK_BLACK;
        ctx2d.font = '500 17px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.textBaseline = 'top';
        ctx2d.fillText('A = 1', tx + 32, ly + 3);
        ctx2d.fillText('A = √2', tx + 158, ly + 3);
        ctx2d.fillText('A = φ²', tx + 288, ly + 3);

        // Proportional area scale bar beneath legend (1 : 1.414 : 2.618 exact ratios!)
        const by = ly + 44;
        const unitW = 72 * lp;
        ctx2d.fillStyle = p.heroRed;
        ctx2d.fillRect(tx, by, unitW, 10);
        ctx2d.fillStyle = OCHRE;
        ctx2d.fillRect(tx + unitW + 6, by, unitW * Math.SQRT2, 10);
        ctx2d.fillStyle = p.fieldBlue;
        ctx2d.fillRect(tx + unitW * (1 + Math.SQRT2) + 12, by, unitW * 2.15, 10);
        ctx2d.restore();
      }
    }

    // 11. Bottom-Right Caption Bar on Matte Cream Block with Left Hero-Red Vertical Stripe
    if (st.barsLock > 0.4) {
      const capP = smoothstep(0.4, 0.9, st.barsLock);
      const cw = 456, ch = 66;
      const cx = W - m - cw, cy = H - m - ch;
      ctx2d.save();
      ctx2d.fillStyle = p.paperColor;
      ctx2d.fillRect(cx, cy, cw, ch);
      ctx2d.fillStyle = p.heroRed;
      ctx2d.fillRect(cx, cy, 7, ch * capP);
      drawClippedSlotText(ctx2d, '包豪斯几何 · 面积比例与构造网格', cx + 22, cy + 8, '700 22px "NotoSansSC", sans-serif', INK_BLACK, capP, 30);
      drawClippedSlotText(ctx2d, 'BAUHAUS AREA GRID  ·  6-ROLE PALETTE  ·  30 FPS', cx + 22, cy + 40, '500 13px "Barlow", sans-serif', '#49525e', capP, 20);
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

    const palette = [p.paperColor, INK_BLACK, p.heroRed, p.fieldBlue, OCHRE, AUX_SLATE];
    const gridStep = Math.max(8, Math.round(Math.min(w, h) / (2.5 * p.ratioMode)));
    const quantized = applyPosterizePalette(rgba, [w, h], {
      palette,
      strength: 1,
      gridStep,
      gridColor: INK_BLACK,
      gridAlpha: 0.35,
    });

    const ink = parseHexColor(INK_BLACK, [20, 25, 35]);
    const vx = Math.round(clamp(st.railX1, 0.1, 0.9) * w);
    const hy = Math.round(clamp(st.railY1, 0.1, 0.9) * h);
    const barW = Math.max(1, Math.round((p.gridBarPx / 1280) * w * 4));
    for (let y = 0; y < h; y++) {
      const onH = Math.abs(y - hy) <= barW;
      for (let x = 0; x < w; x++) {
        if (onH || Math.abs(x - vx) <= barW) {
          const i = (y * w + x) * 4;
          quantized[i] = ink[0];
          quantized[i + 1] = ink[1];
          quantized[i + 2] = ink[2];
        }
      }
    }
    return quantized;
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
