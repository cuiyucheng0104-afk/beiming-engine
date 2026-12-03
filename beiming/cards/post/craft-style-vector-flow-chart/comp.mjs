import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate, islandElevation, sampleWindField, SYNTHETIC_ISLANDS } from './evaluate.mjs';

let CHART_CONTOUR_CACHE = null;

/** Single warm hydrographic wind-speed threshold ramp (slate-blue-black -> slate-teal -> ochre -> golden-amber -> crimson). */
function windThresholdRgb(speedNorm, calmRgb, stormRgb) {
  const s = clamp(speedNorm, 0, 1);
  const teal = [45, 92, 108];
  const ochre = [160, 114, 52];
  const amber = [208, 122, 40];
  if (s < 0.28) return mixRgb(calmRgb, teal, s / 0.28);
  if (s < 0.54) return mixRgb(teal, ochre, (s - 0.28) / 0.26);
  if (s < 0.78) return mixRgb(ochre, amber, (s - 0.54) / 0.24);
  return mixRgb(amber, stormRgb, (s - 0.78) / 0.22);
}

/** Marching-squares synthetic archipelago contour segments + elevation wash cells (cached once). */
function getChartContours() {
  if (CHART_CONTOUR_CACHE) return CHART_CONTOUR_CACHE;
  const nxN = 72;
  const nyN = 42;
  const grid = new Float32Array((nxN + 1) * (nyN + 1));
  for (let iy = 0; iy <= nyN; iy++) {
    const ny = iy / nyN;
    for (let ix = 0; ix <= nxN; ix++) {
      grid[iy * (nxN + 1) + ix] = islandElevation(ix / nxN, ny);
    }
  }
  const levels = [
    { v: 0.14, kind: 'bathy', lw: 0.85, dash: [4, 4] },
    { v: 0.26, kind: 'coastOuter', lw: 1.8, dash: [] },
    { v: 0.31, kind: 'coastInner', lw: 0.9, dash: [] },
    { v: 0.48, kind: 'topo', lw: 0.95, dash: [] },
    { v: 0.66, kind: 'topo', lw: 0.85, dash: [] },
    { v: 0.80, kind: 'peak', lw: 0.8, dash: [] },
  ];
  const segments = [];
  const dx = 1 / nxN;
  const dy = 1 / nyN;
  const interp = (a, b, va, vb, lv) => {
    const d = vb - va;
    return Math.abs(d) < 1e-6 ? (a + b) * 0.5 : a + ((lv - va) / d) * (b - a);
  };

  for (const lv of levels) {
    const segList = [];
    for (let iy = 0; iy < nyN; iy++) {
      const y0 = iy * dy;
      const y1 = y0 + dy;
      const r0 = iy * (nxN + 1);
      const r1 = (iy + 1) * (nxN + 1);
      for (let ix = 0; ix < nxN; ix++) {
        const x0 = ix * dx;
        const x1 = x0 + dx;
        const v00 = grid[r0 + ix], v10 = grid[r0 + ix + 1];
        const v11 = grid[r1 + ix + 1], v01 = grid[r1 + ix];
        const mask = (v00 >= lv.v ? 1 : 0) | (v10 >= lv.v ? 2 : 0) | (v11 >= lv.v ? 4 : 0) | (v01 >= lv.v ? 8 : 0);
        if (mask === 0 || mask === 15) continue;
        const pts = [];
        if ((v00 >= lv.v) !== (v10 >= lv.v)) pts.push([interp(x0, x1, v00, v10, lv.v), y0]);
        if ((v10 >= lv.v) !== (v11 >= lv.v)) pts.push([x1, interp(y0, y1, v10, v11, lv.v)]);
        if ((v11 >= lv.v) !== (v01 >= lv.v)) pts.push([interp(x1, x0, v11, v01, lv.v), y1]);
        if ((v01 >= lv.v) !== (v00 >= lv.v)) pts.push([x0, interp(y1, y0, v01, v00, lv.v)]);
        for (let k = 0; k + 1 < pts.length; k += 2) {
          segList.push([pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]]);
        }
      }
    }
    segments.push({ ...lv, segList });
  }
  CHART_CONTOUR_CACHE = { grid, nxN, nyN, segments };
  return CHART_CONTOUR_CACHE;
}

/** Draw warm hydrographic parchment base, sea wash, island hillshades, contours & lat/lon graticule. */
function drawHydrographicChart(ctx, w, h) {
  const { grid, nxN, nyN, segments } = getChartContours();

  // Warm vintage parchment paper background.
  const paperGrad = ctx.createLinearGradient(0, 0, w, h);
  paperGrad.addColorStop(0, '#F3EDE0');
  paperGrad.addColorStop(0.55, '#EFE8D8');
  paperGrad.addColorStop(1, '#E8DFCC');
  ctx.fillStyle = paperGrad;
  ctx.fillRect(0, 0, w, h);

  // Subtle cool-gray hydrographic sea wash tint + parchment land wash cells.
  const cw = w / nxN;
  const ch = h / nyN;
  for (let iy = 0; iy < nyN; iy++) {
    for (let ix = 0; ix < nxN; ix++) {
      const v = grid[iy * (nxN + 1) + ix];
      if (v >= 0.26) {
        const landShade = clamp((v - 0.26) / 0.65, 0, 1);
        const r = Math.round(lerp(225, 198, landShade));
        const g = Math.round(lerp(214, 182, landShade));
        const b = Math.round(lerp(190, 152, landShade));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ix * cw, iy * ch, cw + 0.8, ch + 0.8);
      } else if (v >= 0.14) {
        ctx.fillStyle = 'rgba(186, 198, 194, 0.24)';
        ctx.fillRect(ix * cw, iy * ch, cw + 0.8, ch + 0.8);
      }
    }
  }

  // Subtle paper tooth stipple (deterministic).
  ctx.fillStyle = 'rgba(120, 102, 74, 0.045)';
  for (let k = 0; k < 280; k++) {
    const sx = hash1d(k, 701) * w;
    const sy = hash1d(k, 709) * h;
    ctx.fillRect(sx, sy, 2.2, 1.4);
  }

  // Latitude / longitude graticule lines & degree labels along chart margin.
  ctx.save();
  ctx.strokeStyle = 'rgba(72, 84, 92, 0.18)';
  ctx.lineWidth = 0.85;
  const lonLabels = ['125°E', '130°E', '135°E', '140°E', '145°E', '150°E'];
  for (let i = 0; i < lonLabels.length; i++) {
    const gx = Math.round(((i + 1) / (lonLabels.length + 1)) * w);
    ctx.beginPath();
    ctx.moveTo(gx, 22);
    ctx.lineTo(gx, h - 22);
    ctx.stroke();
    ctx.fillStyle = 'rgba(66, 76, 82, 0.72)';
    ctx.font = '500 10px "Barlow", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(lonLabels[i], gx, 16);
  }
  const latLabels = ['30°N', '25°N', '20°N', '15°N'];
  for (let j = 0; j < latLabels.length; j++) {
    const gy = Math.round(((j + 1) / (latLabels.length + 1)) * h);
    ctx.beginPath();
    ctx.moveTo(22, gy);
    ctx.lineTo(w - 22, gy);
    ctx.stroke();
    ctx.fillStyle = 'rgba(66, 76, 82, 0.72)';
    ctx.font = '500 10px "Barlow", sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(latLabels[j], w - 28, gy - 4);
  }

  // Marching-squares bathymetry, double-line coastlines, and topographic contours.
  for (const lv of segments) {
    ctx.strokeStyle = lv.kind === 'bathy'
      ? 'rgba(76, 102, 114, 0.34)'
      : lv.kind === 'coastOuter'
        ? 'rgba(42, 52, 58, 0.76)'
        : lv.kind === 'coastInner'
          ? 'rgba(94, 84, 66, 0.42)'
          : 'rgba(116, 94, 68, 0.48)';
    ctx.lineWidth = lv.lw;
    ctx.setLineDash(lv.dash);
    ctx.beginPath();
    for (let k = 0; k < lv.segList.length; k++) {
      const [ax, ay, bx, by] = lv.segList[k];
      ctx.moveTo(ax * w, ay * h);
      ctx.lineTo(bx * w, by * h);
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Archipelago island names printed cleanly on land masses.
  ctx.textAlign = 'center';
  for (const isl of SYNTHETIC_ISLANDS) {
    const ix = isl.x * w;
    const iy = isl.y * h;
    ctx.fillStyle = 'rgba(54, 46, 36, 0.84)';
    ctx.font = '600 13px "NotoSansSC", sans-serif';
    ctx.fillText(isl.name, ix, iy - 2);
    ctx.fillStyle = 'rgba(84, 72, 56, 0.68)';
    ctx.font = '500 9px "Barlow", sans-serif';
    ctx.fillText(isl.en, ix, iy + 11);
  }

  // Neat double copperplate outer chart border.
  ctx.strokeStyle = 'rgba(46, 54, 60, 0.55)';
  ctx.lineWidth = 1.6;
  ctx.strokeRect(20, 20, w - 40, h - 40);
  ctx.strokeStyle = 'rgba(46, 54, 60, 0.25)';
  ctx.lineWidth = 0.8;
  ctx.strokeRect(25, 25, w - 50, h - 50);
  ctx.restore();
}

/** World-anchored RK2 streamlines with comet-tapered moving wind strokes colored by velocity threshold. */
function drawWorldStreamlines(ctx, w, h, state, calmRgb, stormRgb) {
  const N = state.params.streamDensity;
  const cols = Math.round(Math.sqrt(N * (w / h)));
  const rows = Math.max(8, Math.round(N / cols));
  const steps = 22;
  const hStep = 0.0095;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const jx = (hash2d(rx, ry, 131) - 0.5) * 0.85;
      const jy = (hash2d(rx, ry, 257) - 0.5) * 0.85;
      let px = clamp((rx + 0.5 + jx) / cols, 0.025, 0.975);
      let py = clamp((ry + 0.5 + jy) / rows, 0.035, 0.965);

      // Fixed-step RK2 integration from world-anchored seed (zero flickering!).
      const pts = [[px, py, 0]];
      let avgSpeed = 0;
      for (let s = 0; s < steps; s++) {
        const [vx1, vy1, sp1] = sampleWindField(px, py, state.cycloneX, state.cycloneY, state.cycloneIntensity, state.t);
        const mx = px + vx1 * hStep * 0.5;
        const my = py + vy1 * hStep * 0.5;
        const [vx2, vy2, sp2] = sampleWindField(mx, my, state.cycloneX, state.cycloneY, state.cycloneIntensity, state.t);
        px += vx2 * hStep;
        py += vy2 * hStep;
        if (px < 0.015 || px > 0.985 || py < 0.025 || py > 0.975) break;
        const sp = (sp1 + sp2) * 0.5;
        avgSpeed += sp;
        pts.push([px, py, sp]);
      }
      if (pts.length < 5) continue;
      avgSpeed /= (pts.length - 1);

      // Comet-tapered moving phase along the streamline driven by global flow clock.
      const phaseSeed = hash2d(rx, ry, 503);
      const speedRate = 0.35 + Math.pow(clamp(avgSpeed, 0.05, 1.15), 0.72) * 1.15;
      const headFrac = ((state.flowClock * speedRate + phaseSeed) % 1 + 1) % 1;
      const tailLen = 0.52;

      const rgb = windThresholdRgb(avgSpeed, calmRgb, stormRgb);
      const eyeDist = Math.hypot((pts[0][0] - state.cycloneX) * 1.62, pts[0][1] - state.cycloneY);
      const eyeFade = smoothstep(0.028, 0.072, eyeDist);
      const baseAlpha = clamp((0.46 + avgSpeed * 0.56) * eyeFade, 0.14, 0.96);

      // Draw faint continuous copperplate guide thread + bright moving comet head stroke.
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(baseAlpha * 0.34).toFixed(3)})`;
      ctx.lineWidth = 0.95 + avgSpeed * 0.65;
      ctx.beginPath();
      ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
      for (let k = 1; k < pts.length; k++) {
        ctx.lineTo(pts[k][0] * w, pts[k][1] * h);
      }
      ctx.stroke();

      // Comet-tapered advecting ink stroke along the active phase window.
      const maxIdx = pts.length - 1;
      const headIdx = Math.max(1, Math.min(maxIdx, Math.floor(headFrac * maxIdx)));
      const tailIdx = Math.max(0, headIdx - Math.max(2, Math.floor(tailLen * maxIdx)));
      for (let k = tailIdx; k < headIdx; k++) {
        const segT = (k - tailIdx + 1) / Math.max(1, headIdx - tailIdx);
        const taperAlpha = baseAlpha * segT * segT;
        const taperW = 0.9 + segT * (1.2 + avgSpeed * 1.45);
        ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${taperAlpha.toFixed(3)})`;
        ctx.lineWidth = taperW;
        ctx.beginPath();
        ctx.moveTo(pts[k][0] * w, pts[k][1] * h);
        ctx.lineTo(pts[k + 1][0] * w, pts[k + 1][1] * h);
        ctx.stroke();
      }
    }
  }

  // Cyclone storm-track dashed path + dated beads + calm eye annotation.
  ctx.strokeStyle = `rgba(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]},0.72)`;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.beginPath();
  for (let k = 0; k < state.track.length; k++) {
    const pt = state.track[k];
    if (k === 0) ctx.moveTo(pt.x * w, pt.y * h);
    else ctx.lineTo(pt.x * w, pt.y * h);
  }
  ctx.stroke();
  ctx.setLineDash([]);

  for (const pt of state.track) {
    if (!pt.reached) continue;
    const tx = pt.x * w;
    const ty = pt.y * h;
    ctx.fillStyle = '#F3EDE0';
    ctx.beginPath();
    ctx.arc(tx, ty, 4.2, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = `rgb(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Active cyclone eye ring & live central pressure pill.
  const cx = state.cycloneX * w;
  const cy = state.cycloneY * h;
  ctx.strokeStyle = `rgba(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]},0.88)`;
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.arc(cx, cy, 18, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 5, 0, TAU);
  ctx.fillStyle = `rgb(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]})`;
  ctx.fill();

  // Opaque parchment tag beside cyclone eye (never crosses core text).
  ctx.fillStyle = 'rgba(243, 237, 224, 0.92)';
  ctx.fillRect(cx + 26, cy - 26, 134, 42);
  ctx.strokeStyle = `rgba(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]},0.72)`;
  ctx.lineWidth = 1.1;
  ctx.strokeRect(cx + 26, cy - 26, 134, 42);
  ctx.fillStyle = `rgb(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]})`;
  ctx.font = '600 12px "Barlow", "NotoSansSC", sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`气旋中心  ${state.centralHpa} hPa`, cx + 34, cy - 10);
  ctx.fillStyle = '#2B3842';
  ctx.font = '500 11px "Barlow", sans-serif';
  ctx.fillText(`PEAK ${state.peakWindMs.toFixed(1)} M/S`, cx + 34, cy + 7);
  ctx.restore();
}

/** Draw opaque double-bordered parchment cartouches: top-left wind scale legend + lower-left hero title. */
function drawCartouches(ctx, w, h, state, calmRgb, stormRgb) {
  ctx.save();
  // Top-left meteorological wind-speed scale bar & CJK legend (always opaque parchment backing).
  const lx = 38;
  const ly = 36;
  const lw = 344;
  const lh = 104;
  ctx.fillStyle = 'rgba(245, 240, 228, 0.94)';
  ctx.fillRect(lx, ly, lw, lh);
  ctx.strokeStyle = 'rgba(42, 54, 64, 0.72)';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(lx, ly, lw, lh);
  ctx.strokeStyle = 'rgba(42, 54, 64, 0.28)';
  ctx.lineWidth = 0.8;
  ctx.strokeRect(lx + 4, ly + 4, lw - 8, lh - 8);

  ctx.fillStyle = '#1D2C3D';
  ctx.font = '600 13px "NotoSansSC", "Barlow", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('风速阈值标尺  ·  WIND VELOCITY (M/S)', lx + 16, ly + 14);

  // Continuous 5-band warm threshold color bar.
  const barX = lx + 16;
  const barY = ly + 40;
  const barW = lw - 32;
  const barH = 14;
  const bands = 24;
  for (let b = 0; b < bands; b++) {
    const frac = b / (bands - 1);
    const c = windThresholdRgb(frac, calmRgb, stormRgb);
    ctx.fillStyle = `rgb(${c[0]},${c[1]},${c[2]})`;
    ctx.fillRect(barX + (b / bands) * barW, barY, barW / bands + 1, barH);
  }
  ctx.strokeStyle = 'rgba(29, 44, 61, 0.45)';
  ctx.lineWidth = 0.9;
  ctx.strokeRect(barX, barY, barW, barH);

  // Scale tick labels.
  ctx.fillStyle = '#36444E';
  ctx.font = '500 10px "Barlow", "NotoSansSC", sans-serif';
  const ticks = [
    [0.00, '0 静风'],
    [0.25, '15 季风'],
    [0.50, '30 强风'],
    [0.75, '45 烈风'],
    [1.00, '60 狂风'],
  ];
  for (const [f, label] of ticks) {
    ctx.textAlign = f === 0 ? 'left' : f === 1 ? 'right' : 'center';
    ctx.fillText(label, barX + f * barW, barY + 20);
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(54, 68, 78, 0.72)';
  ctx.font = '500 10px "Barlow", sans-serif';
  ctx.fillText(`ACT 0${state.act} // ${state.actName.toUpperCase()}  ·  RK2 WORLD-ANCHORED  ·  T=${state.t.toFixed(1)}S`, lx + 16, ly + 80);

  // Lower-left Hero Title Cartouche (appears cleanly in Act 3, settled by 9.1s).
  const alpha = state.titleAlpha;
  if (alpha > 0.01) {
    ctx.globalAlpha = alpha;
    const tx = 38;
    const tw = 384;
    const th = 166;
    const ty = h - th - 38;

    ctx.fillStyle = 'rgba(246, 241, 230, 0.95)';
    ctx.fillRect(tx, ty, tw, th);
    ctx.strokeStyle = 'rgba(29, 44, 61, 0.80)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(tx, ty, tw, th);
    ctx.strokeStyle = 'rgba(29, 44, 61, 0.28)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(tx + 5, ty + 5, tw - 10, th - 10);

    // Crimson left accent bar.
    ctx.fillStyle = `rgb(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]})`;
    ctx.fillRect(tx + 5, ty + 5, 5, th - 10);

    ctx.fillStyle = '#192635';
    ctx.font = '700 46px "NotoSansSC", sans-serif';
    ctx.fillText('季风海图', tx + 24, ty + 20);

    ctx.fillStyle = `rgb(${stormRgb[0]},${stormRgb[1]},${stormRgb[2]})`;
    ctx.font = '500 22px "NotoSansSC", sans-serif';
    ctx.fillText('太平洋流场风线', tx + 24, ty + 82);

    ctx.fillStyle = '#4B5962';
    ctx.font = '500 11px "Barlow", sans-serif';
    ctx.fillText('SYNOPTIC VECTOR FLOW  ·  30 FPS  ·  HYDROGRAPHIC CHART', tx + 24, ty + 128);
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
        const calmRgb = parseHexColor(resolved.calmInkColor, [29, 44, 61]);
        const stormRgb = parseHexColor(resolved.stormColor, [196, 54, 40]);

        // Step 1: Warm vintage parchment paper grain base.
        const out = applyPaperGrainVignette(rgba, [w, h], {
          grain: 0.06,
          fiber: 0.04,
          vignette: 0.14,
          warmth: 0.09,
          seed: 41,
          lockToPaper: true,
        });

        // Step 2: Blend hydrographic wind-speed threshold tint & moving flow phase bands into RGBA pixels.
        for (let y = 0, i = 0; y < h; y++) {
          const ny = y / Math.max(1, h - 1);
          for (let x = 0; x < w; x++, i += 4) {
            const nx = x / Math.max(1, w - 1);
            const [vx, vy, sp] = sampleWindField(
              nx, ny, styleState.cycloneX, styleState.cycloneY, styleState.cycloneIntensity, styleState.t,
            );
            const rgb = windThresholdRgb(sp, calmRgb, stormRgb);
            const phase = Math.sin((nx * vx + ny * vy) * 26 - styleState.flowClock * 5.2);
            const strokeMask = smoothstep(0.55, 0.96, phase) * clamp(0.24 + sp * 0.52, 0.15, 0.78);
            const paperMix = 0.25;
            const pr = lerp(out[i], 242, paperMix);
            const pg = lerp(out[i + 1], 236, paperMix);
            const pb = lerp(out[i + 2], 224, paperMix);
            out[i] = Math.round(lerp(pr, rgb[0], strokeMask));
            out[i + 1] = Math.round(lerp(pg, rgb[1], strokeMask));
            out[i + 2] = Math.round(lerp(pb, rgb[2], strokeMask));
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const calmRgb = parseHexColor(resolved.calmInkColor, [29, 44, 61]);
        const stormRgb = parseHexColor(resolved.stormColor, [196, 54, 40]);

        drawHydrographicChart(ctx2d, w, h);
        drawWorldStreamlines(ctx2d, w, h, state, calmRgb, stormRgb);
        drawCartouches(ctx2d, w, h, state, calmRgb, stormRgb);
      },
    },
    dispose() {},
  };
}
