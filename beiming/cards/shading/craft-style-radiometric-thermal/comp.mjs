import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyThermalIronbow, sampleIronbowLut } from '../../_style-lib/raster.mjs';
import { evaluate, sampleUrbanTempC } from './evaluate.mjs';

const SENSOR_W = 288;
const SENSOR_H = 162;

function makeOffscreen(ctx, w, h) {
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

/** Render low-res microbolometer thermal sensor grid with NETD noise, column FPN & Ironbow LUT. */
function renderThermalSensor(sensorCanvas, st) {
  const g = sensorCanvas.getContext('2d');
  const img = g.createImageData(SENSOR_W, SENSOR_H);
  const p = st.params;
  const span = Math.max(5, p.tempMaxC - p.tempMinC);
  const isoNorm = (p.isothermC - p.tempMinC) / span;
  const seed = Math.imul(st.frame | 0, 1009) + 37;

  // Fixed column pattern noise (characteristic of microbolometer readout lines).
  const colFpn = new Float32Array(SENSOR_W);
  for (let x = 0; x < SENSOR_W; x++) {
    colFpn[x] = (hash1d(x, 701) - 0.5) * p.noiseAmp * 0.45;
  }

  for (let y = 0, i = 0; y < SENSOR_H; y++) {
    const ny = (y + 0.5) / SENSOR_H;
    const vy = (ny - 0.5) * 2;
    for (let x = 0; x < SENSOR_W; x++, i += 4) {
      const nx = (x + 0.5) / SENSOR_W;
      const vx = (nx - 0.5) * 2;
      const tempC = sampleUrbanTempC(nx, ny, st.t, p.emissivity);
      const netd = (hash2d(x, y, seed) - 0.5) * p.noiseAmp * 1.4;
      const vig = 1 - 0.08 * (vx * vx + vy * vy);
      const norm = clamp(((tempC - p.tempMinC) / span) * vig + netd + colFpn[x], 0, 1);

      let rgb;
      if (st.isothermActive && norm >= isoNorm) {
        rgb = [46, 232, 108]; // Exclusive saturated green isotherm threshold alarm!
      } else {
        rgb = sampleIronbowLut(norm);
      }
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
}

/** Natural cool visible-light nighttime urban scene (matched 1:1 to thermal geometry!). */
function drawVisibleNightScene(ctx, W, H) {
  ctx.save();
  // Deep cool night sky gradient.
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.78);
  sky.addColorStop(0, '#0C1422');
  sky.addColorStop(1, '#1A273B');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, H);

  // Left mid-rise office tower.
  ctx.fillStyle = '#243040';
  ctx.fillRect(W * 0.08, H * 0.22, W * 0.38, H * 0.56);
  ctx.fillStyle = '#314256';
  ctx.fillRect(W * 0.22, H * 0.185, W * 0.10, H * 0.035); // Rooftop HVAC box
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      ctx.fillStyle = (r + c) % 3 === 0 ? '#506478' : '#182434';
      ctx.fillRect(W * (0.125 + c * 0.085), H * (0.28 + r * 0.115), W * 0.055, H * 0.062);
    }
  }

  // Right commercial building.
  ctx.fillStyle = '#212C3A';
  ctx.fillRect(W * 0.50, H * 0.30, W * 0.35, H * 0.48);
  ctx.fillStyle = '#2F3F52';
  ctx.fillRect(W * 0.62, H * 0.265, W * 0.10, H * 0.035);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#405468' : '#16202E';
      ctx.fillRect(W * (0.542 + c * 0.078), H * (0.36 + r * 0.11), W * 0.050, H * 0.058);
    }
  }

  // Night asphalt road + painted lane stripe.
  ctx.fillStyle = '#181E27';
  ctx.fillRect(0, H * 0.78, W, H * 0.22);
  ctx.fillStyle = '#4B5868';
  ctx.fillRect(0, H * 0.87, W, 3);

  // Foreground parked/idling sedan silhouette.
  ctx.fillStyle = '#2B3646';
  ctx.beginPath();
  ctx.moveTo(W * 0.39, H * 0.81);
  ctx.lineTo(W * 0.41, H * 0.76);
  ctx.lineTo(W * 0.48, H * 0.74);
  ctx.lineTo(W * 0.58, H * 0.74);
  ctx.lineTo(W * 0.63, H * 0.77);
  ctx.lineTo(W * 0.63, H * 0.82);
  ctx.closePath();
  ctx.fill();
  // Headlight glow in visible spectrum.
  ctx.fillStyle = '#DCE8F5';
  ctx.fillRect(W * 0.395, H * 0.775, 10, 7);

  // Streetlamp pole.
  ctx.strokeStyle = '#3C4B5E';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(W * 0.78, H * 0.78);
  ctx.lineTo(W * 0.78, H * 0.52);
  ctx.stroke();
  ctx.fillStyle = '#F5DFAA';
  ctx.beginPath();
  ctx.arc(W * 0.78, H * 0.52, 7, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawSpotReticle(ctx, x, y, spot, offsetX, offsetY, reveal) {
  if (reveal <= 0.02) return;
  const r = lerp(22, 11, reveal);
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.moveTo(x - r - 6, y); ctx.lineTo(x - r + 4, y);
  ctx.moveTo(x + r - 4, y); ctx.lineTo(x + r + 6, y);
  ctx.moveTo(x, y - r - 6); ctx.lineTo(x, y - r + 4);
  ctx.moveTo(x, y + r - 4); ctx.lineTo(x, y + r + 6);
  ctx.stroke();

  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.6;
  ctx.stroke();

  const bx = x + offsetX;
  const by = y + offsetY;
  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(x + (offsetX > 0 ? r + 4 : -r - 4), y);
  ctx.lineTo(bx, by + 18);
  ctx.stroke();

  const boxW = 190;
  const boxH = 44;
  const rx = offsetX >= 0 ? bx : bx - boxW;
  ctx.fillStyle = 'rgba(10, 12, 20, 0.84)';
  ctx.fillRect(rx, by, boxW, boxH);
  ctx.strokeStyle = spot.kind === 'max' ? '#FFCC44' : spot.kind === 'cold' ? '#70B8FF' : '#FF8444';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(rx, by, boxW, boxH);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 16px "Barlow", sans-serif';
  ctx.fillText(`${spot.id}  ${spot.tempC.toFixed(1)} °C`, rx + 10, by + 5);
  ctx.fillStyle = '#CBD6E4';
  ctx.font = '500 13px "NotoSansSC", sans-serif';
  ctx.fillText(spot.label, rx + 10, by + 24);
  ctx.restore();
}

function drawIronbowScaleBar(ctx, W, H, st) {
  const barW = 24;
  const barH = 380;
  const bx = W - 82;
  const by = Math.round((H - barH) * 0.5 - 10);

  ctx.save();
  // Dark instrument backing strip.
  ctx.fillStyle = 'rgba(8, 10, 18, 0.82)';
  ctx.fillRect(bx - 16, by - 44, 86, barH + 88);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx - 16, by - 44, 86, barH + 88);

  const span = Math.max(5, st.params.tempMaxC - st.params.tempMinC);
  const isoNorm = (st.params.isothermC - st.params.tempMinC) / span;
  for (let py = 0; py < barH; py++) {
    const norm = 1 - py / (barH - 1);
    const rgb = (st.isothermActive && norm >= isoNorm) ? [46, 232, 108] : sampleIronbowLut(norm);
    ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.fillRect(bx, by + py, barW, 1.5);
  }
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(bx, by, barW, barH);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '700 14px "Barlow", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText(`${st.params.tempMaxC.toFixed(1)}°C`, bx + barW * 0.5 + 4, by - 10);
  ctx.textBaseline = 'top';
  ctx.fillText(`${st.params.tempMinC.toFixed(1)}°C`, bx + barW * 0.5 + 4, by + barH + 10);

  // Mid tick marks.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '500 11px "Barlow", sans-serif';
  for (const frac of [0.25, 0.5, 0.75]) {
    const ty = by + (1 - frac) * barH;
    const tc = lerp(st.params.tempMinC, st.params.tempMaxC, frac);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(bx + barW, ty, 5, 1.2);
    ctx.fillStyle = '#DCE4F0';
    ctx.fillText(`${tc.toFixed(0)}°`, bx + barW + 8, ty);
  }
  ctx.restore();
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let sensorCanvas = null;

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
        const span = Math.max(5, p.tempMaxC - p.tempMinC);
        const gain = clamp(48.5 / span, 0.45, 2.2) * p.emissivity;
        const bias = clamp((14 - p.tempMinC) / 60, -0.35, 0.35);
        const isoNorm = styleState.isothermActive ? clamp((p.isothermC - p.tempMinC) / span, 0.05, 0.98) : null;
        return applyThermalIronbow(rgba, [w, h], {
          gain,
          bias,
          isotherm: isoNorm,
          isothermBand: 0.03,
          noiseAmp: p.noiseAmp,
          frame: styleState.frame,
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;

        if (!sensorCanvas) sensorCanvas = makeOffscreen(ctx2d, SENSOR_W, SENSOR_H);
        if (sensorCanvas) renderThermalSensor(sensorCanvas, st);

        const splitPx = Math.round(st.thermalSplitX * W);

        // 1. Draw visible night channel & Ironbow thermal channel according to split mode.
        drawVisibleNightScene(ctx2d, W, H);
        if (sensorCanvas) {
          ctx2d.save();
          ctx2d.beginPath();
          if (st.splitMode === 'thermal-left') {
            ctx2d.rect(0, 0, splitPx, H);
          } else {
            ctx2d.rect(splitPx, 0, W - splitPx, H);
          }
          ctx2d.clip();
          ctx2d.imageSmoothingEnabled = true;
          ctx2d.drawImage(sensorCanvas, 0, 0, W, H);
          ctx2d.restore();
        }

        // Crisp split-wipe line with mode tags.
        if (splitPx > 8 && splitPx < W - 8) {
          ctx2d.save();
          ctx2d.fillStyle = 'rgba(255, 240, 210, 0.95)';
          ctx2d.fillRect(splitPx - 1.5, 0, 3, H);
          ctx2d.fillStyle = 'rgba(10, 12, 20, 0.80)';
          ctx2d.fillRect(splitPx - 96, 66, 86, 24);
          ctx2d.fillRect(splitPx + 10, 66, 98, 24);
          ctx2d.fillStyle = '#E8F0FA';
          ctx2d.font = '600 12px "Barlow", sans-serif';
          ctx2d.textAlign = 'center';
          ctx2d.textBaseline = 'middle';
          ctx2d.fillText(st.splitMode === 'thermal-left' ? 'LWIR THERMAL' : 'VISIBLE RGB', splitPx - 53, 78);
          ctx2d.fillText(st.splitMode === 'thermal-left' ? 'VISIBLE RGB' : 'LWIR THERMAL', splitPx + 59, 78);
          ctx2d.restore();
        }

        // 2. Viewfinder top telemetry bar.
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(8, 10, 18, 0.78)';
        ctx2d.fillRect(28, 20, W - 56, 34);
        ctx2d.fillStyle = '#FFFFFF';
        ctx2d.font = '600 14px "Barlow", sans-serif';
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'middle';
        ctx2d.fillText(`LWIR 8-14μm  |  ε=${st.params.emissivity.toFixed(2)}  |  MAX ${st.maxSpotC.toFixed(1)}°C  |  MIN ${st.minSpotC.toFixed(1)}°C`, 44, 37);
        ctx2d.textAlign = 'right';
        ctx2d.fillStyle = st.isothermActive ? '#3DE878' : '#F4C458';
        ctx2d.fillText(st.isothermActive ? `ISOTHERM >${st.params.isothermC.toFixed(1)}°C ON  |  6Hz READOUT` : `IRONBOW LUT  |  30 FPS`, W - 44, 37);
        ctx2d.restore();

        // 3. Anchored spot-meter crosshairs (non-overlapping positions!).
        if (st.reticleReveal > 0.02) {
          const [sp1, sp2, sp3] = st.spots;
          drawSpotReticle(ctx2d, sp1.nx * W, sp1.ny * H, sp1, 46, -16, st.reticleReveal);
          drawSpotReticle(ctx2d, sp2.nx * W, sp2.ny * H, sp2, 130, -86, st.reticleReveal);
          drawSpotReticle(ctx2d, sp3.nx * W, sp3.ny * H, sp3, 46, 18, st.reticleReveal);
        }

        // 4. Calibrated vertical Ironbow color scale bar on far right.
        drawIronbowScaleBar(ctx2d, W, H, st);

        // 5. FFC (Flat-Field Correction) shutter calibration blip overlay in Act 2.
        if (st.ffcActive) {
          ctx2d.save();
          ctx2d.fillStyle = 'rgba(18, 16, 26, 0.55)';
          ctx2d.fillRect(0, 0, W, H);
          ctx2d.fillStyle = 'rgba(10, 12, 20, 0.92)';
          ctx2d.fillRect(W * 0.5 - 150, H * 0.5 - 28, 300, 56);
          ctx2d.strokeStyle = '#FFCC44';
          ctx2d.lineWidth = 1.5;
          ctx2d.strokeRect(W * 0.5 - 150, H * 0.5 - 28, 300, 56);
          ctx2d.fillStyle = '#FFCC44';
          ctx2d.font = '700 18px "Barlow", sans-serif';
          ctx2d.textAlign = 'center';
          ctx2d.textBaseline = 'middle';
          ctx2d.fillText('FFC SHUTTER CALIBRATION...', W * 0.5, H * 0.5);
          ctx2d.restore();
        }

        // 6. Lower-left viewfinder title plaque & timestamp (Act 3 settled cleanly).
        ctx2d.save();
        const tx = 36;
        const ty = H - 108;
        ctx2d.fillStyle = 'rgba(8, 10, 18, 0.84)';
        ctx2d.fillRect(tx, ty, 456, 82);
        ctx2d.fillStyle = '#F89834';
        ctx2d.fillRect(tx, ty, 5, 82);
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = '#FFFFFF';
        ctx2d.font = '700 30px "NotoSansSC", sans-serif';
        ctx2d.fillText('红外热场 · 夜间城市热岛实测', tx + 20, ty + 10);
        ctx2d.fillStyle = '#B8C6D8';
        ctx2d.font = '500 14px "Barlow", sans-serif';
        ctx2d.fillText(`RADIOMETRIC THERMAL  |  T+${st.t.toFixed(1)}S  |  320×180 MICROBOLOMETER`, tx + 20, ty + 52);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
