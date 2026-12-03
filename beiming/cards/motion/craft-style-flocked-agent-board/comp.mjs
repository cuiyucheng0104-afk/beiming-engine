import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate, NUM_BINS, NUM_ROWS } from './evaluate.mjs';

// 5-step ordered matte-flocked trait palette (monotonically balanced, orthogonal to vermilion accent).
const TRAIT_COLORS = [
  '#5D658C', // dusty slate-indigo (left tail)
  '#558A94', // muted teal
  '#769B6A', // warm sage (center)
  '#D29A45', // soft ochre
  '#C46A52', // dusty terracotta (right tail)
];

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Draw one adorable matte-flocked miniature figurine with multiply contact shadow & velvety sheen! */
function drawFlockedFigurine(ctx, x, y, hopPx, colorHex, blinking, scale = 1.0) {
  const rgb = parseHexColor(colorHex, [118, 155, 106]);
  const lightRgb = mixRgb(rgb, [252, 248, 240], 0.34);
  const shadeRgb = mixRgb(rgb, [44, 38, 34], 0.28);

  // 1. Soft multiply radial contact shadow on the archival beige board.
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  const shScale = clamp(1 - hopPx * 0.018, 0.55, 1.0);
  const shGrad = ctx.createRadialGradient(x + 2, y + 2, 1, x + 2, y + 2, 11 * scale * shScale);
  shGrad.addColorStop(0, 'rgba(65, 56, 46, 0.36)');
  shGrad.addColorStop(1, 'rgba(65, 56, 46, 0)');
  ctx.fillStyle = shGrad;
  ctx.beginPath();
  ctx.ellipse(x + 2, y + 2, 11 * scale * shScale, 5.5 * scale * shScale, 0, 0, TAU);
  ctx.fill();
  ctx.restore();

  const fy = y - hopPx;

  ctx.save();
  // 2. Matte-flocked rounded tunic body (soft 3D shading + velvety rim sheen for crowd separation).
  const bodyGrad = ctx.createRadialGradient(x - 3 * scale, fy - 11 * scale, 1, x, fy - 7 * scale, 12 * scale);
  bodyGrad.addColorStop(0, `rgb(${lightRgb[0]},${lightRgb[1]},${lightRgb[2]})`);
  bodyGrad.addColorStop(0.65, `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`);
  bodyGrad.addColorStop(1, `rgb(${shadeRgb[0]},${shadeRgb[1]},${shadeRgb[2]})`);
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(x - 7.5 * scale, fy);
  ctx.quadraticCurveTo(x - 8 * scale, fy - 13 * scale, x, fy - 15 * scale);
  ctx.quadraticCurveTo(x + 8 * scale, fy - 13 * scale, x + 7.5 * scale, fy);
  ctx.closePath();
  ctx.fill();

  // Subtle matte-velvet rim sheen edge so closely packed figurines stay crisp.
  ctx.strokeStyle = 'rgba(255, 250, 242, 0.42)';
  ctx.lineWidth = 1.0;
  ctx.stroke();

  // 3. Round matte-flocked head.
  const headY = fy - 17.5 * scale;
  const headR = 6.2 * scale;
  const headGrad = ctx.createRadialGradient(x - 2 * scale, headY - 2 * scale, 0.8, x, headY, headR);
  headGrad.addColorStop(0, '#FFF8EE');
  headGrad.addColorStop(0.6, '#F2E2CC');
  headGrad.addColorStop(1, '#D6C0A6');
  ctx.fillStyle = headGrad;
  ctx.beginPath();
  ctx.arc(x, headY, headR, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = 'rgba(120, 102, 86, 0.25)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // 4. Minimalist high-contrast bead eyes (with brief natural blink transition!).
  ctx.fillStyle = '#2A2522';
  if (blinking) {
    ctx.strokeStyle = '#2A2522';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x - 3.2 * scale, headY + 0.2); ctx.lineTo(x - 1.1 * scale, headY + 0.2);
    ctx.moveTo(x + 1.1 * scale, headY + 0.2); ctx.lineTo(x + 3.2 * scale, headY + 0.2);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(x - 2.1 * scale, headY + 0.2, 1.15 * scale, 0, TAU);
    ctx.arc(x + 2.1 * scale, headY + 0.2, 1.15 * scale, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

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
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        const p = styleState.params;
        const boardRgb = parseHexColor(p.boardColor, [242, 236, 224]);
        const accRgb = parseHexColor(p.accentColor, [224, 90, 43]);

        // Warm archival paper fiber grain + matte-flocked soft tonal lift.
        const grained = applyPaperGrainVignette(rgba, [w, h], {
          grain: 0.06,
          fiber: 0.05,
          vignette: 0.10,
          warmth: 0.04,
          seed: 317,
          lockToPaper: true,
        });

        const out = new Uint8ClampedArray(rgba.length);
        const gridAlpha = p.boardGrid * 0.22;
        const waveX = lerp(0.15, 0.85, styleState.u) * w;
        const hopMod = 0.08 * p.hopHeight;
        for (let y = 0; y < h; y++) {
          const onRow = (y % 12) === 0;
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            let r = lerp(grained[i], boardRgb[0], 0.14 + hopMod * 0.4);
            let g = lerp(grained[i + 1], boardRgb[1], 0.14 + hopMod * 0.4);
            let b = lerp(grained[i + 2], boardRgb[2], 0.14 + hopMod * 0.4);
            if (gridAlpha > 0.005 && (onRow || (x % 12) === 0)) {
              r = lerp(r, 148, gridAlpha);
              g = lerp(g, 138, gridAlpha);
              b = lerp(b, 124, gridAlpha);
            }
            // Subtle traveling generation-wave accent ribbon responsive to frame & accentColor.
            const distW = Math.abs(x - waveX);
            if (distW < 2.5) {
              const boost = (1 - distW / 2.5) * 0.38;
              r = lerp(r, accRgb[0], boost);
              g = lerp(g, accRgb[1], boost);
              b = lerp(b, accRgb[2], boost);
            }
            out[i] = clamp(Math.round(r), 0, 255);
            out[i + 1] = clamp(Math.round(g), 0, 255);
            out[i + 2] = clamp(Math.round(b), 0, 255);
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;
        const accRgb = parseHexColor(p.accentColor, [224, 90, 43]);

        // 1. Soft warm studio tabletop surround.
        ctx2d.fillStyle = '#DFD7C8';
        ctx2d.fillRect(0, 0, W, H);

        // 2. Thick rounded archival beige laboratory experiment board with soft drop shadow.
        const bx = 34;
        const by = 26;
        const bw = W - 68;
        const bh = H - 52;
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(62, 52, 40, 0.14)';
        roundRect(ctx2d, bx + 4, by + 6, bw, bh, 18);
        ctx2d.fill();

        ctx2d.fillStyle = p.boardColor;
        roundRect(ctx2d, bx, by, bw, bh, 18);
        ctx2d.fill();
        ctx2d.strokeStyle = '#C9BEAC';
        ctx2d.lineWidth = 2;
        ctx2d.stroke();

        // 3. Subtle printed millimeter ruling grid clipped inside the board.
        if (p.boardGrid > 0.01) {
          ctx2d.save();
          roundRect(ctx2d, bx + 2, by + 2, bw - 4, bh - 4, 16);
          ctx2d.clip();
          const minorA = 0.14 * p.boardGrid;
          const majorA = 0.28 * p.boardGrid;
          for (let x = bx + 24; x < bx + bw; x += 24) {
            const major = ((x - bx) % 96) === 0;
            ctx2d.strokeStyle = `rgba(145, 134, 118, ${(major ? majorA : minorA).toFixed(3)})`;
            ctx2d.lineWidth = major ? 1.1 : 0.65;
            ctx2d.beginPath(); ctx2d.moveTo(x, by); ctx2d.lineTo(x, by + bh); ctx2d.stroke();
          }
          for (let y = by + 24; y < by + bh; y += 24) {
            const major = ((y - by) % 96) === 0;
            ctx2d.strokeStyle = `rgba(145, 134, 118, ${(major ? majorA : minorA).toFixed(3)})`;
            ctx2d.lineWidth = major ? 1.1 : 0.65;
            ctx2d.beginPath(); ctx2d.moveTo(bx, y); ctx2d.lineTo(bx + bw, y); ctx2d.stroke();
          }
          ctx2d.restore();
        }
        ctx2d.restore();

        // 4. Printed Board Header (cleanly anchored in top margin, zero overlap with hopper!).
        ctx2d.save();
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = '#2B2622';
        ctx2d.font = '700 34px "NotoSansSC", sans-serif';
        ctx2d.fillText('中心极限定理 · 小偶群体实验板', bx + 34, by + 20);
        ctx2d.fillStyle = '#73685B';
        ctx2d.font = '600 13px "Barlow", sans-serif';
        ctx2d.fillText(`CENTRAL LIMIT THEOREM  |  N = ${p.agentCount} AGENTS  |  24 FPS`, bx + 36, by + 62);
        // Subtle coral accent underline under title.
        ctx2d.fillStyle = p.accentColor;
        ctx2d.fillRect(bx + 34, by + 84, 168, 3);
        ctx2d.restore();

        // 5. Printed Histogram Slots & X-axis Number Line on Lower Left/Center Board.
        const boardCenterX = W * 0.42;
        const stepX = W * 0.072;
        const histTopY = H * 0.565;
        const histBotY = H * 0.878;

        ctx2d.save();
        ctx2d.strokeStyle = '#ACA08E';
        ctx2d.lineWidth = 1.4;
        // Printed horizontal baseline.
        ctx2d.beginPath();
        ctx2d.moveTo(boardCenterX - 3.65 * stepX, histBotY);
        ctx2d.lineTo(boardCenterX + 3.65 * stepX, histBotY);
        ctx2d.stroke();

        // Vertical slot dividers & printed bin labels + live counts.
        for (let b = 0; b <= NUM_BINS; b++) {
          const sx = boardCenterX + (b - NUM_BINS * 0.5) * stepX;
          ctx2d.strokeStyle = 'rgba(156, 144, 128, 0.55)';
          ctx2d.lineWidth = 1.2;
          ctx2d.beginPath();
          ctx2d.moveTo(sx, histTopY);
          ctx2d.lineTo(sx, histBotY);
          ctx2d.stroke();
        }
        ctx2d.textAlign = 'center';
        ctx2d.textBaseline = 'top';
        for (let b = 0; b < NUM_BINS; b++) {
          const cx = boardCenterX + (b - NUM_ROWS * 0.5) * stepX;
          // Soft printed slot tint.
          ctx2d.fillStyle = 'rgba(182, 170, 152, 0.14)';
          ctx2d.fillRect(cx - stepX * 0.44, histTopY, stepX * 0.88, histBotY - histTopY);

          ctx2d.fillStyle = '#5D5348';
          ctx2d.font = '700 13px "Barlow", sans-serif';
          ctx2d.fillText(`BIN ${b}`, cx, histBotY + 8);
          ctx2d.fillStyle = '#8B7F70';
          ctx2d.font = '600 12px "Barlow", sans-serif';
          ctx2d.fillText(`n=${st.settledCounts[b]}`, cx, histBotY + 26);
        }
        ctx2d.restore();

        // 6. Decision Peg-Board Pins (orthogonal coral-vermilion pegs with tiny contact shadows).
        const rowY0 = H * 0.215;
        const rowStepY = H * 0.052;
        ctx2d.save();
        for (let r = 0; r < NUM_ROWS; r++) {
          const py = rowY0 + r * rowStepY;
          for (let k = 0; k <= r; k++) {
            const px = boardCenterX + (k - r * 0.5) * stepX;
            ctx2d.fillStyle = 'rgba(65, 56, 46, 0.22)';
            ctx2d.beginPath();
            ctx2d.arc(px + 1.5, py + 2, 5.2, 0, TAU);
            ctx2d.fill();
            ctx2d.fillStyle = p.accentColor;
            ctx2d.beginPath();
            ctx2d.arc(px, py, 5.0, 0, TAU);
            ctx2d.fill();
            ctx2d.fillStyle = 'rgba(255, 245, 235, 0.65)';
            ctx2d.beginPath();
            ctx2d.arc(px - 1.5, py - 1.5, 1.6, 0, TAU);
            ctx2d.fill();
          }
        }
        ctx2d.restore();

        // 7. Depth-sorted Matte-Flocked Mini-Figurines (sorted by Y for proper 3D overlap!).
        const sortedAgents = [...st.agents].sort((a, b) => a.ny - b.ny);
        for (const ag of sortedAgents) {
          const ax = ag.nx * W;
          const ay = ag.ny * H;
          const hopPx = ag.hop * 16;
          const col = TRAIT_COLORS[ag.traitIdx % TRAIT_COLORS.length];
          drawFlockedFigurine(ctx2d, ax, ay, hopPx, col, ag.blinking, 0.96);
        }

        // 8. Act 3 Theoretical Gaussian Bell Curve traced smoothly over the emergent histogram!
        if (st.bellCurveReveal > 0.02) {
          const maxBin = Math.max(1, ...st.binTotals);
          const peakH = (Math.ceil(maxBin / 2) * 0.0235) * H + 26;
          const curvePts = [];
          const steps = 64;
          const maxK = Math.max(2, Math.floor(steps * st.bellCurveReveal));
          for (let k = 0; k <= maxK; k++) {
            const u = k / steps;
            const binF = lerp(-0.5, NUM_ROWS + 0.5, u);
            const x = boardCenterX + (binF - NUM_ROWS * 0.5) * stepX;
            const g = Math.exp(-0.5 * ((binF - 3.0) / 1.2247) ** 2);
            const y = histBotY - g * peakH;
            curvePts.push([x, y]);
          }
          ctx2d.save();
          ctx2d.strokeStyle = `rgba(${accRgb[0]},${accRgb[1]},${accRgb[2]},0.25)`;
          ctx2d.lineWidth = 8;
          ctx2d.lineCap = 'round';
          ctx2d.beginPath();
          for (let i = 0; i < curvePts.length; i++) {
            if (i === 0) ctx2d.moveTo(curvePts[i][0], curvePts[i][1]);
            else ctx2d.lineTo(curvePts[i][0], curvePts[i][1]);
          }
          ctx2d.stroke();
          ctx2d.strokeStyle = p.accentColor;
          ctx2d.lineWidth = 3.0;
          ctx2d.stroke();

          // Vertical dashed mean μ line.
          const meanX = boardCenterX + (st.meanBin - NUM_ROWS * 0.5) * stepX;
          ctx2d.setLineDash([5, 4]);
          ctx2d.strokeStyle = `rgba(${accRgb[0]},${accRgb[1]},${accRgb[2]},0.75)`;
          ctx2d.lineWidth = 1.6;
          ctx2d.beginPath();
          ctx2d.moveTo(meanX, histBotY - peakH - 18);
          ctx2d.lineTo(meanX, histBotY);
          ctx2d.stroke();
          ctx2d.setLineDash([]);
          ctx2d.restore();
        }

        // 9. Printed Right-Side Laboratory Telemetry & Statistics Column (clean archival layout!).
        const panelX = W * 0.725;
        const panelY = by + 112;
        const panelW = bx + bw - panelX - 28;
        ctx2d.save();
        ctx2d.strokeStyle = '#C9BEAC';
        ctx2d.lineWidth = 1.5;
        roundRect(ctx2d, panelX, panelY, panelW, 476, 12);
        ctx2d.stroke();

        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = '#7A6E60';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.fillText('LIVE POPULATION TELEMETRY', panelX + 22, panelY + 22);

        // Big conclusion hero counter (settled / total).
        ctx2d.fillStyle = '#2B2622';
        ctx2d.font = '700 54px "Barlow", sans-serif';
        ctx2d.fillText(`${String(st.settledTotal).padStart(2, '0')}`, panelX + 22, panelY + 46);
        ctx2d.fillStyle = '#8A7E70';
        ctx2d.font = '600 22px "Barlow", sans-serif';
        ctx2d.fillText(`/ ${p.agentCount}`, panelX + 94, panelY + 72);
        ctx2d.fillStyle = '#5C5248';
        ctx2d.font = '600 16px "NotoSansSC", sans-serif';
        ctx2d.fillText('已入槽统计小偶', panelX + 22, panelY + 112);

        // Divider.
        ctx2d.fillStyle = '#D4C9B8';
        ctx2d.fillRect(panelX + 22, panelY + 150, panelW - 44, 1.5);

        // Live empirical Mean μ & Std Dev σ readouts.
        ctx2d.fillStyle = '#7A6E60';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.fillText('EMPIRICAL MEAN (μ)', panelX + 22, panelY + 170);
        ctx2d.fillStyle = p.accentColor;
        ctx2d.font = '700 34px "Barlow", sans-serif';
        ctx2d.fillText(`${st.meanBin.toFixed(2)}`, panelX + 22, panelY + 190);
        ctx2d.fillStyle = '#8A7E70';
        ctx2d.font = '500 13px "Barlow", sans-serif';
        ctx2d.fillText('THEORY μ = 3.00', panelX + 128, panelY + 206);

        ctx2d.fillStyle = '#7A6E60';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.fillText('STD DEVIATION (σ)', panelX + 22, panelY + 248);
        ctx2d.fillStyle = '#2B2622';
        ctx2d.font = '700 34px "Barlow", sans-serif';
        ctx2d.fillText(`${st.stdBin.toFixed(2)}`, panelX + 22, panelY + 268);
        ctx2d.fillStyle = '#8A7E70';
        ctx2d.font = '500 13px "Barlow", sans-serif';
        ctx2d.fillText('THEORY σ = 1.22', panelX + 128, panelY + 284);

        ctx2d.fillStyle = '#D4C9B8';
        ctx2d.fillRect(panelX + 22, panelY + 324, panelW - 44, 1.5);

        // 5-Step Ordered Trait Color Swatch Bar.
        ctx2d.fillStyle = '#7A6E60';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.fillText('5-STEP TRAIT SPECTRUM', panelX + 22, panelY + 342);
        const swW = (panelW - 44 - 16) / 5;
        TRAIT_COLORS.forEach((col, idx) => {
          ctx2d.fillStyle = col;
          roundRect(ctx2d, panelX + 22 + idx * (swW + 4), panelY + 366, swW, 18, 4);
          ctx2d.fill();
        });
        ctx2d.fillStyle = '#6A5F53';
        ctx2d.font = '500 14px "NotoSansSC", sans-serif';
        ctx2d.fillText('每只小偶独立完成 6 次等概率', panelX + 22, panelY + 402);
        ctx2d.fillText('左右分岔，群体自发收敛正态分布', panelX + 22, panelY + 426);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
