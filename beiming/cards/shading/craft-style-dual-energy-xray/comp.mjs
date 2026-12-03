import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash2d } from '../../_style-lib/prng.mjs';
import { applyDualEnergyXray, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

/**
 * Physical 4-class Beer-Lambert dual-energy X-ray color model:
 * - Organic (low Z_eff): Warm Orange
 * - Inorganic / Al / Glass (mid Z_eff): Emerald Green
 * - Dense Metal / Steel / Battery (high Z_eff): Deep Cobalt Blue
 * - Opaque Shielding (lead / thick steel): Near-Black
 */
function drawAttenuatedShape(ctx, drawPath, { cls, thickness, hollow = false, wallWidth = 5, stripOrganic = false, atten = 1.18 }) {
  if (stripOrganic && cls === 'org') return;
  const colors = {
    org: [236, 134, 34],
    mix: [42, 168, 102],
    met: [34, 96, 198],
    hid: [20, 24, 36],
  };
  const rgb = colors[cls] ?? colors.mix;
  const eff = clamp(thickness * atten, 0.08, 1.0);
  const fillAlpha = cls === 'hid' ? clamp(0.84 + eff * 0.14, 0, 0.98) : clamp(0.22 + eff * 0.56, 0.15, 0.86);

  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  drawPath();
  ctx.fillStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(hollow ? fillAlpha * 0.42 : fillAlpha).toFixed(3)})`;
  ctx.fill();

  // Real physical wall-thickness edge attenuation (hollow shells have denser grazing rays!).
  ctx.strokeStyle = `rgba(${Math.round(rgb[0] * 0.72)},${Math.round(rgb[1] * 0.72)},${Math.round(rgb[2] * 0.72)},${clamp(fillAlpha + 0.22, 0.35, 0.95).toFixed(3)})`;
  ctx.lineWidth = hollow ? wallWidth : Math.max(1.8, wallWidth * 0.55);
  ctx.stroke();
  ctx.restore();
}

function roundRectPath(ctx, x, y, w, h, r) {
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

function drawSuitcaseContents(ctx, bx, by, bw, bh, st, grayscaleOnly) {
  const atten = st.params.attenuation;
  const stripOrg = st.stripSweep > 0.5 && !grayscaleOnly;

  ctx.save();
  if (grayscaleOnly) {
    ctx.filter = 'grayscale(100%) contrast(1.06)';
  }

  // 1. Polycarbonate carry-on suitcase outer shell (thin organic/polymer hollow shell).
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, bx, by, bw, bh, 26), {
    cls: 'org', thickness: 0.24, hollow: true, wallWidth: 7, stripOrganic: false, atten,
  });

  // 2. Telescoping metal luggage handle rails & wheel axles (dense cobalt steel).
  drawAttenuatedShape(ctx, () => {
    ctx.beginPath();
    ctx.rect(bx + 24, by + 68, bw - 48, 12);
    ctx.rect(bx + 24, by + bh - 80, bw - 48, 12);
    ctx.rect(bx - 34, by + 66, 36, 16);
    ctx.rect(bx - 34, by + bh - 82, 36, 16);
    ctx.rect(bx - 40, by + 66, 14, bh - 132);
  }, { cls: 'met', thickness: 0.72, wallWidth: 3, stripOrganic: stripOrg, atten });

  // Four caster wheel assemblies on right edge.
  for (const wy of [by + 36, by + bh - 36]) {
    drawAttenuatedShape(ctx, () => {
      ctx.beginPath();
      ctx.arc(bx + bw + 8, wy, 18, 0, TAU);
    }, { cls: 'met', thickness: 0.68, hollow: true, wallWidth: 5, atten });
  }

  // 3. Folded organic clothing bundle on left side (warm orange layered fabric + weave lines).
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, bx + 42, by + 42, 236, 178, 14), {
    cls: 'org', thickness: 0.42, hollow: false, wallWidth: 3, stripOrganic: stripOrg, atten,
  });
  if (!stripOrg) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.strokeStyle = 'rgba(218, 118, 28, 0.24)';
    ctx.lineWidth = 1.4;
    for (let y = by + 56; y < by + 210; y += 11) {
      ctx.beginPath();
      ctx.moveTo(bx + 54, y);
      ctx.lineTo(bx + 266, y + Math.sin(y * 0.08) * 3);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Fresh organic apple + travel bottle tucked in lower-left pocket.
  drawAttenuatedShape(ctx, () => {
    ctx.beginPath();
    ctx.arc(bx + 108, by + 292, 34, 0, TAU);
  }, { cls: 'org', thickness: 0.56, hollow: false, wallWidth: 3, stripOrganic: stripOrg, atten });
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, bx + 168, by + 244, 96, 102, 16), {
    cls: 'org', thickness: 0.50, hollow: true, wallWidth: 5, stripOrganic: stripOrg, atten,
  });
  // Liquid meniscus inside bottle.
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, bx + 174, by + 286, 84, 54, 8), {
    cls: 'org', thickness: 0.62, hollow: false, wallWidth: 2, stripOrganic: stripOrg, atten,
  });

  // 4. Aluminum unibody laptop (emerald green chassis + dense cobalt lithium battery cells + logic board).
  const lx = bx + 312;
  const ly = by + 46;
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, lx, ly, 268, 178, 10), {
    cls: 'mix', thickness: 0.55, hollow: true, wallWidth: 6, atten,
  });
  // Lithium-ion battery cell packs (deep cobalt blue).
  for (let c = 0; c < 4; c++) {
    drawAttenuatedShape(ctx, () => roundRectPath(ctx, lx + 18 + c * 58, ly + 108, 50, 52, 4), {
      cls: 'met', thickness: 0.78, hollow: false, wallWidth: 2.5, atten,
    });
  }
  // Cooling fan & copper heatpipe (dense blue/opaque hub).
  drawAttenuatedShape(ctx, () => {
    ctx.beginPath();
    ctx.arc(lx + 72, ly + 56, 30, 0, TAU);
  }, { cls: 'met', thickness: 0.64, hollow: true, wallWidth: 4, atten });
  drawAttenuatedShape(ctx, () => {
    ctx.beginPath();
    ctx.rect(lx + 114, ly + 26, 134, 62);
  }, { cls: 'mix', thickness: 0.66, hollow: false, wallWidth: 2, atten });

  // 5. Mirrorless camera body & multi-element optical lens in lower-right bay.
  const cx = bx + 356;
  const cy = by + 250;
  // Camera aluminum housing (emerald green).
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, cx, cy, 118, 86, 8), {
    cls: 'mix', thickness: 0.64, hollow: true, wallWidth: 5, atten,
  });
  // Multi-element glass + steel bayonet lens barrel.
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, cx + 118, cy + 12, 92, 62, 6), {
    cls: 'met', thickness: 0.76, hollow: true, wallWidth: 5.5, atten,
  });
  // Internal glass lens elements (green curved profiles).
  for (const dx of [136, 158, 182]) {
    drawAttenuatedShape(ctx, () => {
      ctx.beginPath();
      ctx.ellipse(cx + dx, cy + 43, 8, 24, 0, 0, TAU);
    }, { cls: 'mix', thickness: 0.70, hollow: false, wallWidth: 2, atten });
  }
  // Dense opaque lead/steel sensor shield & luggage TSA lock core (near-black!).
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, cx + 28, cy + 22, 42, 42, 4), {
    cls: 'hid', thickness: 0.96, hollow: false, wallWidth: 2, atten,
  });
  drawAttenuatedShape(ctx, () => roundRectPath(ctx, bx + bw - 54, by + bh * 0.5 - 24, 34, 48, 5), {
    cls: 'hid', thickness: 0.98, hollow: false, wallWidth: 2, atten,
  });

  // Perimeter metallic zipper teeth.
  ctx.save();
  ctx.strokeStyle = 'rgba(34, 96, 198, 0.58)';
  ctx.lineWidth = 2.4;
  ctx.setLineDash([4, 4]);
  roundRectPath(ctx, bx + 6, by + 6, bw - 12, bh - 12, 22);
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}

function drawCallout(ctx, ax, ay, bx, by, tag, desc, progress, side = 'left') {
  if (progress <= 0.02) return;
  const lp = clamp(progress / 0.45, 0, 1);
  const bp = clamp((progress - 0.40) / 0.60, 0, 1);

  ctx.save();
  ctx.font = '600 12px "Barlow", sans-serif';
  const w1 = ctx.measureText(tag).width;
  ctx.font = '600 15px "NotoSansSC", sans-serif';
  const w2 = ctx.measureText(desc).width;
  const boxW = Math.ceil(Math.max(w1, w2) + 22);
  const boxH = 44;
  const rx = side === 'left' ? bx : bx - boxW;
  const ry = by - boxH * 0.5;
  const lineEndX = side === 'left' ? rx + boxW : rx;
  const ex = lerp(ax, lineEndX, lp);
  const ey = lerp(ay, by, lp);

  ctx.strokeStyle = '#1E2A3A';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#1E2A3A';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(ax, ay, 4.2, 0, TAU);
  ctx.fill();
  ctx.stroke();

  if (bp > 0.02) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(rx - 2, ry - 2, (boxW + 4) * bp, boxH + 4);
    ctx.clip();
    ctx.fillStyle = 'rgba(18, 25, 36, 0.92)';
    ctx.fillRect(rx, ry, boxW, boxH);
    ctx.strokeStyle = 'rgba(148, 174, 206, 0.72)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(rx, ry, boxW, boxH);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#9BC2E8';
    ctx.font = '600 12px "Barlow", sans-serif';
    ctx.fillText(tag, rx + 10, ry + 6);
    ctx.fillStyle = '#F2F6FA';
    ctx.font = '600 15px "NotoSansSC", sans-serif';
    ctx.fillText(desc, rx + 10, ry + 22);
    ctx.restore();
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
        const out = applyDualEnergyXray(rgba, [w, h], {
          sweepX: clamp(0.18 + styleState.sweepX * 0.82, 0.1, 1),
          contrast: p.attenuation,
        });
        const bgRgb = parseHexColor(p.bgColor, [239, 243, 248]);
        // Subtle detector noise + optional organic-strip attenuation + bright scanline curtain.
        const cutX = Math.round(clamp(0.18 + styleState.sweepX * 0.82, 0.1, 1) * w);
        const edgeBoost = p.edgeEnhance;
        for (let y = 0; y < h; y++) {
          const scanMod = (y & 1) === 0 ? 1 : 0.97;
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (Math.abs(x - cutX) <= 1) {
              out[i] = 248;
              out[i + 1] = 252;
              out[i + 2] = 255;
              continue;
            }
            const noise = (hash2d(x, y, styleState.frame * 13 + 7) - 0.5) * 6;
            let r = out[i] * scanMod + noise;
            let g = out[i + 1] * scanMod + noise;
            let b = out[i + 2] * scanMod + noise;
            if (p.organicStrip && r > b + 35 && r > g + 10) {
              r = lerp(r, bgRgb[0], 0.65);
              g = lerp(g, bgRgb[1], 0.65);
              b = lerp(b, bgRgb[2], 0.65);
            }
            if (edgeBoost > 0 && x > 0) {
              const prev = i - 4;
              const diff = Math.abs(out[i] - out[prev]) * edgeBoost * 0.4;
              r -= diff;
              g -= diff;
              b -= diff;
            }
            out[i] = clamp(Math.round(r), 0, 255);
            out[i + 1] = clamp(Math.round(g), 0, 255);
            out[i + 2] = clamp(Math.round(b), 0, 255);
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const p = st.params ?? resolved;

        // 1. Dark functional airport security console surround.
        ctx2d.fillStyle = '#11161E';
        ctx2d.fillRect(0, 0, W, H);

        // 2. Clean white/light-gray X-ray conveyor tunnel display viewport.
        const vpX = 44;
        const vpY = 58;
        const vpW = W - 88;
        const vpH = H - 186;
        ctx2d.fillStyle = p.bgColor;
        ctx2d.fillRect(vpX, vpY, vpW, vpH);

        // Subtle millimeter conveyor calibration grid inside viewport.
        ctx2d.save();
        ctx2d.strokeStyle = 'rgba(140, 158, 180, 0.18)';
        ctx2d.lineWidth = 1;
        for (let x = vpX + 40; x < vpX + vpW; x += 40) {
          ctx2d.beginPath();
          ctx2d.moveTo(x, vpY);
          ctx2d.lineTo(x, vpY + vpH);
          ctx2d.stroke();
        }
        for (let y = vpY + 40; y < vpY + vpH; y += 40) {
          ctx2d.beginPath();
          ctx2d.moveTo(vpX, y);
          ctx2d.lineTo(vpX + vpW, y);
          ctx2d.stroke();
        }
        ctx2d.restore();

        // Suitcase position on conveyor.
        const bw = 616;
        const bh = 374;
        const bx = Math.round(vpX + (vpW - bw) * 0.5 + st.bagOffsetX * vpW);
        const by = Math.round(vpY + (vpH - bh) * 0.5 + 4);
        const scanCurtainX = Math.round(lerp(vpX, vpX + vpW, st.sweepX));

        // Left of curtain: full 4-class Dual-Energy Pseudo-Color.
        ctx2d.save();
        ctx2d.beginPath();
        ctx2d.rect(vpX, vpY, Math.max(0, scanCurtainX - vpX), vpH);
        ctx2d.clip();
        drawSuitcaseContents(ctx2d, bx, by, bw, bh, st, false);
        ctx2d.restore();

        // Right of curtain: grayscale pre-scan attenuation.
        if (scanCurtainX < vpX + vpW) {
          ctx2d.save();
          ctx2d.beginPath();
          ctx2d.rect(scanCurtainX, vpY, vpX + vpW - scanCurtainX, vpH);
          ctx2d.clip();
          drawSuitcaseContents(ctx2d, bx, by, bw, bh, st, true);
          ctx2d.restore();

          // Bright vertical X-ray scanning curtain line.
          const grad = ctx2d.createLinearGradient(scanCurtainX - 24, 0, scanCurtainX + 10, 0);
          grad.addColorStop(0, 'rgba(92, 188, 255, 0)');
          grad.addColorStop(0.75, 'rgba(92, 188, 255, 0.36)');
          grad.addColorStop(1, 'rgba(255, 255, 255, 0.96)');
          ctx2d.fillStyle = grad;
          ctx2d.fillRect(scanCurtainX - 24, vpY, 34, vpH);
          ctx2d.fillStyle = '#FFFFFF';
          ctx2d.fillRect(scanCurtainX - 1, vpY, 2.5, vpH);
        }

        // Act 2 -> Act 3 operator inspection reticle box (clean pale-blue/amber instrument line).
        if (st.boxReveal > 0.02) {
          const rx = bx + 306;
          const ry = by + 40;
          const rw = 282 * st.boxReveal;
          const rh = 304 * st.boxReveal;
          ctx2d.save();
          ctx2d.strokeStyle = st.verdictMode === 'CLEAR' ? '#27B06A' : '#D99B26';
          ctx2d.lineWidth = 2.0;
          ctx2d.setLineDash([8, 5]);
          ctx2d.strokeRect(rx, ry, rw, rh);
          ctx2d.setLineDash([]);
          ctx2d.restore();
        }

        // Act 3 non-overlapping Z_eff callouts placed cleanly inside the left & right viewport margins!
        if (st.calloutReveal > 0.02) {
          drawCallout(ctx2d, bx + 115, by + 112, vpX + 16, vpY + 86, 'Z-EFF 7.4 // ORGANIC', '棉织物与液体 · 有机橙', st.calloutReveal, 'left');
          drawCallout(ctx2d, bx + 442, by + 94, vpX + vpW - 16, vpY + 86, 'Z-EFF 13.0 // INORGANIC', '铝合金机身 · 轻无机绿', st.calloutReveal, 'right');
          drawCallout(ctx2d, bx + 480, by + 292, vpX + vpW - 16, vpY + 372, 'Z-EFF 26.2 // DENSE METAL', '钢制镜头与锂电 · 钴蓝', st.calloutReveal, 'right');
          drawCallout(ctx2d, bx + 382, by + 286, vpX + 16, vpY + 372, 'Z-EFF >70 // OPAQUE', '高密屏蔽芯 · 近黑衰减', st.calloutReveal, 'left');
        }

        // Viewport border.
        ctx2d.strokeStyle = '#334154';
        ctx2d.lineWidth = 1.5;
        ctx2d.strokeRect(vpX, vpY, vpW, vpH);

        // 3. Top Machine HUD Bar (strictly uppercase English monospace/Barlow, zero bilingual clutter).
        ctx2d.save();
        ctx2d.fillStyle = '#9FB2C8';
        ctx2d.font = '600 13px "Barlow", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'middle';
        ctx2d.fillText('UNIT AX-402  |  DUAL-E 140/80 KV  |  CONVENTIONAL TRANSMISSION', 44, 30);
        ctx2d.textAlign = 'right';
        ctx2d.fillStyle = st.verdictMode === 'CLEAR' ? '#3DD684' : st.verdictMode === 'REVIEW' ? '#F0B642' : '#7BC4FA';
        ctx2d.fillText(`STATE: ${st.verdictMode}  |  BELT ${st.beltSpeedMs.toFixed(2)} M/S  |  T+${st.t.toFixed(1)}S`, W - 44, 30);
        ctx2d.restore();

        // 4. Bottom Console Bar: Operator CJK Title & Log (left) + 4-Class Material Legend & Clearance Stamp (right).
        const botY = vpY + vpH + 16;
        ctx2d.save();
        // Left operator log block with white hairline accent.
        ctx2d.fillStyle = '#18202C';
        ctx2d.fillRect(44, botY, 564, 96);
        ctx2d.fillStyle = '#E8F0F8';
        ctx2d.fillRect(44, botY, 4, 96);
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = '#F2F6FA';
        ctx2d.font = '700 32px "NotoSansSC", sans-serif';
        ctx2d.fillText('双能透视 · 登机箱安检扫描', 64, botY + 14);
        ctx2d.fillStyle = '#93A8C0';
        ctx2d.font = '500 14px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.fillText('DUAL-ENERGY X-RAY  |  BEER-LAMBERT PATH ATTENUATION  |  30 FPS', 64, botY + 60);

        // Right 4-class material swatch legend (strictly 4 exclusive material colors).
        const legX = 632;
        ctx2d.fillStyle = '#18202C';
        ctx2d.fillRect(legX, botY, 376, 96);
        ctx2d.strokeStyle = '#2B384A';
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(legX, botY, 376, 96);
        ctx2d.fillStyle = '#8FA4BC';
        ctx2d.font = '600 11px "Barlow", sans-serif';
        ctx2d.fillText('ATOMIC NUMBER PSEUDO-COLOR LEGEND (Z-EFF)', legX + 16, botY + 12);
        const swatches = [
          ['#EC8622', 'ORG <10'],
          ['#2AA866', 'MIX 10-16'],
          ['#2260C6', 'MET >16'],
          ['#181C28', 'OPAQUE'],
        ];
        swatches.forEach(([col, txt], idx) => {
          const sx = legX + 16 + idx * 88;
          ctx2d.fillStyle = col;
          ctx2d.fillRect(sx, botY + 34, 72, 18);
          ctx2d.strokeStyle = 'rgba(255,255,255,0.22)';
          ctx2d.strokeRect(sx, botY + 34, 72, 18);
          ctx2d.fillStyle = '#DCE6F2';
          ctx2d.font = '600 12px "Barlow", sans-serif';
          ctx2d.fillText(txt, sx, botY + 62);
        });

        // Far-right operator clearance stamp (Act 3).
        const stX = 1028;
        ctx2d.fillStyle = '#18202C';
        ctx2d.fillRect(stX, botY, W - 44 - stX, 96);
        ctx2d.strokeStyle = st.verdictStamp > 0.1 ? '#29B86E' : '#2B384A';
        ctx2d.lineWidth = st.verdictStamp > 0.1 ? 2 : 1;
        ctx2d.strokeRect(stX, botY, W - 44 - stX, 96);
        ctx2d.textAlign = 'center';
        ctx2d.textBaseline = 'middle';
        if (st.verdictStamp > 0.05) {
          ctx2d.globalAlpha = st.verdictStamp;
          ctx2d.fillStyle = '#3AD984';
          ctx2d.font = '700 26px "NotoSansSC", sans-serif';
          ctx2d.fillText('合规放行', (stX + W - 44) * 0.5, botY + 36);
          ctx2d.font = '600 13px "Barlow", sans-serif';
          ctx2d.fillText('CLEAR // PASS', (stX + W - 44) * 0.5, botY + 68);
        } else {
          ctx2d.fillStyle = '#D99B26';
          ctx2d.font = '600 18px "NotoSansSC", sans-serif';
          ctx2d.fillText(st.verdictMode === 'REVIEW' ? '复核中' : '扫描中', (stX + W - 44) * 0.5, botY + 38);
          ctx2d.font = '600 12px "Barlow", sans-serif';
          ctx2d.fillText(st.verdictMode, (stX + W - 44) * 0.5, botY + 66);
        }
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
