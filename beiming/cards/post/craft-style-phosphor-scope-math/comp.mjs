import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate, sampleFourierWave, sampleLissajous } from './evaluate.mjs';

/** Draw authentic 10x8 illuminated oscilloscope graticule with 0.2-div minor center ticks (ZERO scanlines). */
function drawOscilloscopeScreen(ctx, sx, sy, sw, sh, phosRgb) {
  ctx.save();
  // Machined dark laboratory CRT recessed bezel.
  ctx.fillStyle = '#0C120F';
  ctx.fillRect(sx - 12, sy - 12, sw + 24, sh + 24);
  ctx.strokeStyle = 'rgba(130, 175, 148, 0.28)';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(sx - 12, sy - 12, sw + 24, sh + 24);

  // Deep black-green phosphor CRT glass interior with subtle curved vignette.
  const well = ctx.createRadialGradient(
    sx + sw * 0.5, sy + sh * 0.5, sw * 0.08,
    sx + sw * 0.5, sy + sh * 0.5, sw * 0.68,
  );
  well.addColorStop(0, '#07170E');
  well.addColorStop(0.72, '#040D08');
  well.addColorStop(1, '#020604');
  ctx.fillStyle = well;
  ctx.fillRect(sx, sy, sw, sh);

  // 10x8 major division lines.
  const cols = 10;
  const rows = 8;
  const dx = sw / cols;
  const dy = sh / rows;
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.16)`;
  ctx.lineWidth = 0.9;
  for (let c = 1; c < cols; c++) {
    const x = sx + c * dx;
    ctx.beginPath();
    ctx.moveTo(x, sy);
    ctx.lineTo(x, sy + sh);
    ctx.stroke();
  }
  for (let r = 1; r < rows; r++) {
    const y = sy + r * dy;
    ctx.beginPath();
    ctx.moveTo(sx, y);
    ctx.lineTo(sx + sw, y);
    ctx.stroke();
  }

  // Subtle dotted 0.5-division sub-grid intersections.
  ctx.fillStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.22)`;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillRect(sx + (c + 0.5) * dx - 0.75, sy + (r + 0.5) * dy - 0.75, 1.5, 1.5);
    }
  }

  // Center X and Y axes with authentic 0.2-division minor ticks (50 ticks horizontally, 40 vertically).
  const midX = sx + sw * 0.5;
  const midY = sy + sh * 0.5;
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.36)`;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(sx, midY);
  ctx.lineTo(sx + sw, midY);
  ctx.moveTo(midX, sy);
  ctx.lineTo(midX, sy + sh);
  ctx.stroke();

  ctx.lineWidth = 0.9;
  for (let i = 1; i < cols * 5; i++) {
    const tx = sx + (i / (cols * 5)) * sw;
    const len = i % 5 === 0 ? 7 : 3.5;
    ctx.beginPath();
    ctx.moveTo(tx, midY - len);
    ctx.lineTo(tx, midY + len);
    ctx.stroke();
  }
  for (let j = 1; j < rows * 5; j++) {
    const ty = sy + (j / (rows * 5)) * sh;
    const len = j % 5 === 0 ? 7 : 3.5;
    ctx.beginPath();
    ctx.moveTo(midX - len, ty);
    ctx.lineTo(midX + len, ty);
    ctx.stroke();
  }

  // Subtle phosphor screen border & corner range markings.
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.42)`;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(sx, sy, sw, sh);

  ctx.fillStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.58)`;
  ctx.font = '500 10px "Barlow", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('CH1 X-Y  10x8 DIV', sx + 10, sy + 8);
  ctx.textAlign = 'right';
  ctx.fillText('VECTOR PHOSPHOR P31', sx + sw - 10, sy + 8);
  ctx.restore();
}

/** Draw multi-pass phosphor-green Lissajous curve with subframe persistence ghosts & beam-velocity physics. */
function drawLissajousBeam(ctx, sx, sy, sw, sh, state, phosRgb, curRgb) {
  const cx = sx + sw * 0.5;
  const cy = sy + sh * 0.5;
  const ampX = sw * 0.39;
  const ampY = sh * 0.38;
  const glow = state.params.phosphorGlow;
  const samples = 280;

  ctx.save();
  ctx.beginPath();
  ctx.rect(sx + 1, sy + 1, sw - 2, sh - 2);
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Analytical subframe phosphor persistence trails (4 millisecond-spaced prior phases, zero flicker!).
  const ghostCount = 4;
  for (let g = ghostCount; g >= 1; g--) {
    const gPhi = state.deltaPhi - g * 0.042;
    const decay = Math.pow(0.56, g) * 0.36 * glow;
    ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},${clamp(decay, 0.03, 0.34).toFixed(3)})`;
    ctx.lineWidth = 2.8 + g * 0.9;
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const s = (i / samples) * TAU;
      const pt = sampleLissajous(s, state.activeFx, state.activeFy, gPhi);
      const x = cx + pt.x * ampX;
      const y = cy - pt.y * ampY;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Primary multi-pass phosphor bloom (outer halo -> mid beam -> crisp white-hot core).
  const passes = [
    { lw: 12 * glow, color: `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},${(0.11 * glow).toFixed(3)})` },
    { lw: 5.5 * glow, color: `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},${(0.28 * glow).toFixed(3)})` },
    { lw: 2.2, color: `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.92)` },
    { lw: 0.95, color: 'rgba(238, 255, 245, 0.96)' },
  ];
  for (const pass of passes) {
    ctx.strokeStyle = pass.color;
    ctx.lineWidth = pass.lw;
    ctx.beginPath();
    for (let i = 0; i <= samples; i++) {
      const s = (i / samples) * TAU;
      const pt = sampleLissajous(s, state.activeFx, state.activeFy, state.deltaPhi);
      const x = cx + pt.x * ampX;
      const y = cy - pt.y * ampY;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Beam-velocity turning-point dwell brightening (slower speed -> hotter phosphor flare).
  for (let i = 0; i < samples; i += 4) {
    const s = (i / samples) * TAU;
    const pt = sampleLissajous(s, state.activeFx, state.activeFy, state.deltaPhi);
    const dwell = clamp(1 - pt.speed / 5.2, 0, 1);
    if (dwell > 0.45) {
      const x = cx + pt.x * ampX;
      const y = cy - pt.y * ampY;
      ctx.fillStyle = `rgba(235, 255, 244, ${(dwell * 0.42).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, 2.4 + dwell * 2.2, 0, TAU);
      ctx.fill();
    }
  }

  // Live white-hot active electron beam tip spark.
  const hx = cx + state.beamHead.x * ampX;
  const hy = cy - state.beamHead.y * ampY;
  const tipGrad = ctx.createRadialGradient(hx, hy, 0, hx, hy, 22);
  tipGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  tipGrad.addColorStop(0.28, `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.75)`);
  tipGrad.addColorStop(1, `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0)`);
  ctx.fillStyle = tipGrad;
  ctx.beginPath();
  ctx.arc(hx, hy, 22, 0, TAU);
  ctx.fill();

  // Strict Amber Second Channel: Trigger cursor reticle & measurement hairlines!
  if (state.cursor.lock > 0.02) {
    ctx.globalCompositeOperation = 'source-over';
    const kx = cx + state.cursor.x * ampX;
    const ky = cy - state.cursor.y * ampY;
    const ca = state.cursor.lock;

    ctx.strokeStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},${(0.38 * ca).toFixed(3)})`;
    ctx.lineWidth = 1.0;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(kx, sy + 24);
    ctx.lineTo(kx, sy + sh - 10);
    ctx.moveTo(sx + 10, ky);
    ctx.lineTo(sx + sw - 10, ky);
    ctx.stroke();
    ctx.setLineDash([]);

    // Amber reticle target diamond + bracket.
    ctx.strokeStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},${(0.95 * ca).toFixed(3)})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(kx, ky, 10, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},${ca.toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(kx, ky, 2.8, 0, TAU);
    ctx.fill();

    // Clean non-overlapping amber cursor callout pill offset inside screen.
    const boxX = kx > cx ? kx - 148 : kx + 18;
    const boxY = clamp(ky - 32, sy + 28, sy + sh - 54);
    ctx.fillStyle = `rgba(10, 18, 13, ${(0.88 * ca).toFixed(3)})`;
    ctx.fillRect(boxX, boxY, 132, 38);
    ctx.strokeStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},${(0.78 * ca).toFixed(3)})`;
    ctx.lineWidth = 1.1;
    ctx.strokeRect(boxX, boxY, 132, 38);
    ctx.fillStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},${ca.toFixed(3)})`;
    ctx.font = '600 11px "Barlow", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`TRIG LOCK  Δφ ${state.deltaPhiDeg.toFixed(0)}°`, boxX + 8, boxY + 6);
    ctx.fillStyle = `rgba(255, 232, 192, ${(0.9 * ca).toFixed(3)})`;
    ctx.font = '500 10px "Barlow", sans-serif';
    ctx.fillText(`X=${state.cursor.x.toFixed(2)}  Y=${state.cursor.y.toFixed(2)}`, boxX + 8, boxY + 21);
  }
  ctx.restore();
}

/** Draw right-hand laboratory telemetry panel, CH2 Fourier epicycle sub-scope, and Chinese title plate. */
function drawInstrumentPanel(ctx, px, py, pw, ph, state, phosRgb, curRgb) {
  const phosCss = `rgb(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]})`;
  const curCss = `rgb(${curRgb[0]},${curRgb[1]},${curRgb[2]})`;

  ctx.save();
  // Panel backing frame.
  ctx.fillStyle = '#070E0A';
  ctx.fillRect(px, py, pw, ph);
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.28)`;
  ctx.lineWidth = 1.2;
  ctx.strokeRect(px, py, pw, ph);

  // 1) Top telemetry block with vertically aligned '=' signs.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = phosCss;
  ctx.font = '600 12px "Barlow", sans-serif';
  ctx.fillText('LAB OSCILLOSCOPE // TELEMETRY', px + 18, py + 16);

  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.26)`;
  ctx.beginPath();
  ctx.moveTo(px + 18, py + 38);
  ctx.lineTo(px + pw - 18, py + 38);
  ctx.stroke();

  const rows = [
    ['fx : fy', `= ${state.activeFx.toFixed(2)} : ${state.activeFy.toFixed(2)}  (${state.ratioLabel})`, phosCss],
    ['Δφ PHASE', `= ${state.deltaPhiDeg.toFixed(1)} deg`, curCss],
    ['Vpp AMP', `= ${state.vppVolts.toFixed(2)} V`, '#DDF7E7'],
    ['TIME/DIV', `= ${state.timeDivMs.toFixed(1)} ms`, '#DDF7E7'],
    ['HARMONIC', `= N=${state.fourierHarmonics} ODD SERIES`, phosCss],
    ['ACT MODE', `= 0${state.act} ${state.actName.toUpperCase()}`, 'rgba(182,230,198,0.75)'],
  ];
  ctx.font = '500 13px "Barlow", sans-serif';
  for (let i = 0; i < rows.length; i++) {
    const ry = py + 50 + i * 24;
    ctx.fillStyle = 'rgba(164, 214, 182, 0.78)';
    ctx.fillText(rows[i][0], px + 18, ry);
    ctx.fillStyle = rows[i][2];
    ctx.fillText(rows[i][1], px + 108, ry);
  }

  // 2) Middle CH2 Fourier Synthesis sub-scope (epicycles + harmonic waveform).
  const fx = px + 18;
  const fy = py + 206;
  const fw = pw - 36;
  const fh = 172;
  ctx.fillStyle = '#040A07';
  ctx.fillRect(fx, fy, fw, fh);
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.34)`;
  ctx.lineWidth = 1.0;
  ctx.strokeRect(fx, fy, fw, fh);

  ctx.fillStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.65)`;
  ctx.font = '500 10px "Barlow", sans-serif';
  ctx.fillText(`CH2 FOURIER SYNTH  ·  N=${state.fourierHarmonics}`, fx + 8, fy + 6);

  // Center baseline & epicycle circle chain on left of mini-scope.
  const midY = fy + fh * 0.56;
  ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},0.16)`;
  ctx.beginPath();
  ctx.moveTo(fx + 6, midY);
  ctx.lineTo(fx + fw - 6, midY);
  ctx.stroke();

  let ex = fx + 54;
  let ey = midY;
  const baseRad = 32;
  const phase0 = state.t * 2.4;
  for (let n = 0; n < state.fourierHarmonics; n++) {
    const k = 2 * n + 1;
    const rad = (baseRad * 4) / (k * Math.PI) * 0.65;
    ctx.strokeStyle = `rgba(${phosRgb[0]},${phosRgb[1]},${phosRgb[2]},${(0.42 / Math.sqrt(k)).toFixed(3)})`;
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(ex, ey, rad, 0, TAU);
    ctx.stroke();
    const nx = ex + Math.cos(k * phase0) * rad;
    const ny = ey - Math.sin(k * phase0) * rad;
    ctx.strokeStyle = `rgba(220, 255, 234, 0.65)`;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(nx, ny);
    ctx.stroke();
    ex = nx;
    ey = ny;
  }

  // Horizontal amber link from epicycle tip to live waveform origin.
  const waveX0 = fx + 114;
  const waveW = fw - 124;
  ctx.strokeStyle = `rgba(${curRgb[0]},${curRgb[1]},${curRgb[2]},0.65)`;
  ctx.lineWidth = 1.0;
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(waveX0, ey);
  ctx.stroke();

  // Fourier synthesized waveform trace.
  ctx.strokeStyle = phosCss;
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  const wSamples = 96;
  for (let i = 0; i <= wSamples; i++) {
    const u = i / wSamples;
    const theta = phase0 - u * TAU * 1.5;
    const val = sampleFourierWave(theta, state.fourierHarmonics);
    const wx = waveX0 + u * waveW;
    const wy = midY - val * (baseRad * 0.65);
    if (i === 0) ctx.moveTo(wx, wy);
    else ctx.lineTo(wx, wy);
  }
  ctx.stroke();

  // 3) Bottom Hero Chinese Oscilloscope Title Plate (settled cleanly in Act 3).
  const ty = py + ph - 178;
  const titleA = Math.max(0.28, state.titleAlpha);
  ctx.globalAlpha = titleA;
  ctx.fillStyle = phosCss;
  ctx.fillRect(px + 18, ty + 8, 3.5, 134);

  ctx.fillStyle = '#EAFFF1';
  ctx.font = '600 44px "NotoSansSC", sans-serif';
  ctx.fillText('利萨如共振', px + 34, ty + 6);

  ctx.fillStyle = phosCss;
  ctx.font = '500 22px "NotoSansSC", sans-serif';
  ctx.fillText('磷绿示波器数学', px + 34, ty + 68);

  ctx.fillStyle = curCss;
  ctx.font = '500 12px "Barlow", sans-serif';
  ctx.fillText(`f_x : f_y = ${state.ratioLabel}  ·  ZERO SCANLINES`, px + 34, ty + 106);

  ctx.fillStyle = 'rgba(176, 224, 194, 0.68)';
  ctx.font = '400 11px "Barlow", sans-serif';
  ctx.fillText('SUBFRAME PHOSPHOR PERSISTENCE  ·  30 FPS', px + 34, ty + 128);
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
        const phosRgb = parseHexColor(resolved.phosphorColor, [77, 242, 139]);
        const curRgb = parseHexColor(resolved.cursorColor, [242, 168, 59]);
        const glow = resolved.phosphorGlow;

        // Pure vector phosphor base: dark laboratory CRT green-black tint + 10x8 graticule (NO scanlines!).
        const out = new Uint8ClampedArray(rgba.length);
        const divX = Math.max(4, Math.round(w / 10));
        const divY = Math.max(4, Math.round(h / 8));
        for (let y = 0, i = 0; y < h; y++) {
          const onH = y % divY === 0;
          for (let x = 0; x < w; x++, i += 4) {
            const lum = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
            const gridHit = (onH || x % divX === 0) ? 0.14 : 0;
            const energy = clamp(lum * 0.42 * glow + gridHit, 0, 1);
            out[i] = Math.round(clamp(4 + phosRgb[0] * energy, 0, 255));
            out[i + 1] = Math.round(clamp(10 + phosRgb[1] * energy, 0, 255));
            out[i + 2] = Math.round(clamp(7 + phosRgb[2] * energy, 0, 255));
            out[i + 3] = rgba[i + 3];
          }
        }

        // Rasterize live Lissajous electron beam trace + amber trigger cursor directly into RGBA buffer.
        const cx = w * 0.5;
        const cy = h * 0.5;
        const ampX = w * 0.38;
        const ampY = h * 0.38;
        const steps = 160;
        for (let k = 0; k < steps; k++) {
          const s = (k / steps) * TAU;
          const pt = sampleLissajous(s, styleState.activeFx, styleState.activeFy, styleState.deltaPhi);
          const bx = Math.round(cx + pt.x * ampX);
          const by = Math.round(cy - pt.y * ampY);
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const x = bx + dx;
              const y = by + dy;
              if (x < 0 || x >= w || y < 0 || y >= h) continue;
              const wgt = dx === 0 && dy === 0 ? 0.95 : 0.42 * glow;
              const idx = (y * w + x) * 4;
              out[idx] = Math.round(clamp(lerp(out[idx], dx === 0 && dy === 0 ? 235 : phosRgb[0], wgt), 0, 255));
              out[idx + 1] = Math.round(clamp(lerp(out[idx + 1], dx === 0 && dy === 0 ? 255 : phosRgb[1], wgt), 0, 255));
              out[idx + 2] = Math.round(clamp(lerp(out[idx + 2], dx === 0 && dy === 0 ? 242 : phosRgb[2], wgt), 0, 255));
            }
          }
        }

        // Amber trigger cursor cross.
        const kx = Math.round(cx + styleState.cursor.x * ampX);
        const ky = Math.round(cy - styleState.cursor.y * ampY);
        for (let d = -2; d <= 2; d++) {
          for (const [x, y] of [[kx + d, ky], [kx, ky + d]]) {
            if (x < 0 || x >= w || y < 0 || y >= h) continue;
            const idx = (y * w + x) * 4;
            out[idx] = curRgb[0];
            out[idx + 1] = curRgb[1];
            out[idx + 2] = curRgb[2];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const phosRgb = parseHexColor(resolved.phosphorColor, [77, 242, 139]);
        const curRgb = parseHexColor(resolved.cursorColor, [242, 168, 59]);

        // Dark laboratory chassis background.
        ctx2d.fillStyle = '#040806';
        ctx2d.fillRect(0, 0, w, h);

        // Main 10x8 CRT oscilloscope screen (left) + dedicated laboratory instrument panel (right).
        const sx = 44;
        const sy = 56;
        const sw = 800;
        const sh = 608;
        drawOscilloscopeScreen(ctx2d, sx, sy, sw, sh, phosRgb);
        drawLissajousBeam(ctx2d, sx, sy, sw, sh, state, phosRgb, curRgb);
        drawInstrumentPanel(ctx2d, 876, 56, 360, 608, state, phosRgb, curRgb);
      },
    },
    dispose() {},
  };
}
