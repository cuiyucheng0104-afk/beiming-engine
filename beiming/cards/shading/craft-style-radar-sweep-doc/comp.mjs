import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyRadarPolarSweep, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

let CONTOUR_CACHE = null;

function wrapPos(rad) {
  return ((rad % TAU) + TAU) % TAU;
}

/** Deterministic synthetic coastal archipelago heightfield in scope space [-1, 1]^2. */
function archipelagoHeight(nx, ny) {
  const islands = [
    [-0.44, -0.34, 0.25, 0.92],
    [0.42, 0.36, 0.27, 0.88],
    [0.52, -0.42, 0.16, 0.68],
    [-0.56, 0.24, 0.15, 0.62],
    [0.04, 0.04, 0.11, 0.21], // central submerged shoal
  ];
  let h = 0;
  for (const [ix, iy, rad, amp] of islands) {
    const d2 = ((nx - ix) * (nx - ix) + (ny - iy) * (ny - iy)) / (rad * rad);
    h += amp * Math.exp(-d2 * 1.45);
  }
  const detail = (fbm2d(nx * 3.1 + 4.2, ny * 3.1 + 1.7, { octaves: 3, seed: 53 }) - 0.5) * 0.22;
  // Carve clean navigable deep-water shipping strait along diagonal y = -0.82x.
  const straitDist = Math.abs(ny + 0.82 * nx) / 1.29;
  const carve = clamp((straitDist - 0.10) / 0.18, 0.15, 1);
  return clamp((h + detail) * carve, 0, 1);
}

/** Marching-squares topographic contour segment builder (cached once). */
function getArchipelagoContours() {
  if (CONTOUR_CACHE) return CONTOUR_CACHE;
  const N = 64;
  const grid = new Float32Array((N + 1) * (N + 1));
  for (let iy = 0; iy <= N; iy++) {
    const ny = (iy / N) * 2 - 1;
    for (let ix = 0; ix <= N; ix++) {
      const nx = (ix / N) * 2 - 1;
      grid[iy * (N + 1) + ix] = Math.hypot(nx, ny) > 0.96 ? 0 : archipelagoHeight(nx, ny);
    }
  }
  const levels = [
    { v: 0.14, kind: 'bathymetry', lw: 0.85 },
    { v: 0.26, kind: 'coast', lw: 1.75 },
    { v: 0.44, kind: 'ridge', lw: 1.15 },
    { v: 0.62, kind: 'ridge', lw: 1.05 },
    { v: 0.78, kind: 'peak', lw: 0.95 },
  ];
  const segments = [];
  const step = 2 / N;
  const interp = (a, b, va, vb, lv) => {
    const d = vb - va;
    return Math.abs(d) < 1e-6 ? (a + b) * 0.5 : a + ((lv - va) / d) * (b - a);
  };

  for (const lv of levels) {
    for (let iy = 0; iy < N; iy++) {
      const y0 = -1 + iy * step;
      const y1 = y0 + step;
      const r0 = iy * (N + 1);
      const r1 = (iy + 1) * (N + 1);
      for (let ix = 0; ix < N; ix++) {
        const x0 = -1 + ix * step;
        const x1 = x0 + step;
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
          const [ax, ay] = pts[k], [bx, by] = pts[k + 1];
          const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
          const r = Math.hypot(mx, my);
          if (r > 0.94) continue;
          segments.push({ ax, ay, bx, by, r, ang: Math.atan2(my, mx), kind: lv.kind, lw: lv.lw });
        }
      }
    }
  }
  CONTOUR_CACHE = segments;
  return segments;
}

/** Craft-manual scan-bar left-to-right text reveal with glowing white-cyan leading edge (zero fade!). */
function drawScanReveal(ctx, x, y, w, h, progress, drawFn, rgb) {
  const p = clamp(progress, 0, 1);
  if (p <= 0.01) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 2, y - 2, w * p + 4, h + 4);
  ctx.clip();
  drawFn();
  ctx.restore();

  if (p > 0.02 && p < 0.985) {
    const sx = x + w * p;
    ctx.save();
    const grad = ctx.createLinearGradient(sx - 12, 0, sx + 4, 0);
    grad.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0)`);
    grad.addColorStop(0.75, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},0.45)`);
    grad.addColorStop(1, 'rgba(245,253,255,0.95)');
    ctx.fillStyle = grad;
    ctx.fillRect(sx - 12, y, 16, h);
    ctx.fillStyle = '#F5FDFF';
    ctx.fillRect(sx - 1, y, 2, h);
    ctx.restore();
  }
}

function drawScopeGraticule(ctx, cx, cy, R, state, echoRgb) {
  const er = `rgb(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]})`;
  ctx.save();
  // Dark instrument circular bezel & subtle radial well.
  const well = ctx.createRadialGradient(cx, cy, 10, cx, cy, R);
  well.addColorStop(0, `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.05)`);
  well.addColorStop(0.85, 'rgba(5, 13, 19, 0.85)');
  well.addColorStop(1, 'rgba(2, 5, 9, 0.98)');
  ctx.fillStyle = well;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, TAU);
  ctx.fill();

  // Concentric range rings (flare briefly as the outward radial pulse ring crosses each radius!).
  for (let k = 1; k <= 5; k++) {
    const frac = k / 5;
    const rad = frac * R;
    const pulseHit = state.pulseStrength > 0
      ? Math.exp(-Math.pow((frac - state.pulseRadius) / 0.045, 2)) * state.pulseStrength
      : 0;
    ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},${(0.16 + pulseHit * 0.62).toFixed(3)})`;
    ctx.lineWidth = k === 5 ? 1.8 : 1 + pulseHit * 1.1;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},${(0.45 + pulseHit * 0.45).toFixed(3)})`;
    ctx.font = '500 10px "Barlow", sans-serif';
    ctx.fillText(`${k * 5}NM`, cx + 6, cy - rad + 12);
  }

  // Hairline crosshairs & 30-deg radial sectors.
  ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.12)`;
  ctx.lineWidth = 0.85;
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (R * 0.08), cy + Math.sin(a) * (R * 0.08));
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();
  }

  // Outer 5-deg azimuth bezel ticks + cardinal degree markers.
  for (let d = 0; d < 72; d++) {
    const a = (d / 72) * TAU - Math.PI * 0.5;
    const len = d % 6 === 0 ? 11 : d % 2 === 0 ? 6 : 3.5;
    ctx.strokeStyle = d % 6 === 0 ? `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.62)` : `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.24)`;
    ctx.lineWidth = d % 6 === 0 ? 1.4 : 0.8;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.lineTo(cx + Math.cos(a) * (R + len), cy + Math.sin(a) * (R + len));
    ctx.stroke();
  }
  ctx.fillStyle = er;
  ctx.font = '500 11px "Barlow", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('000° N', cx, cy - R - 20);
  ctx.fillText('180° S', cx, cy + R + 20);
  ctx.fillText('090° E', cx + R + 28, cy);
  ctx.fillText('270° W', cx - R - 28, cy);
  ctx.restore();
}

function drawArchipelagoAndBeam(ctx, cx, cy, R, state, echoRgb, targetRgb) {
  const segs = getArchipelagoContours();
  const decayK = 1.65 / Math.max(0.35, state.params.phosphorDecay);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R - 1, 0, TAU);
  ctx.clip();

  // Analytic rotating phosphor decay beam wedge (28 smooth exponential slices).
  const widthRad = (state.params.beamWidthDeg * Math.PI) / 180;
  const slices = 28;
  for (let s = 0; s < slices; s++) {
    const f0 = s / slices;
    const f1 = (s + 1) / slices;
    const a0 = state.beamAngle - f1 * widthRad;
    const a1 = state.beamAngle - f0 * widthRad;
    const alpha = Math.exp(-f0 * 3.2) * 0.24;
    ctx.fillStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},${alpha.toFixed(4)})`;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, R, a0, a1);
    ctx.closePath();
    ctx.fill();
  }

  // Topographic marching-squares archipelago contours lit strictly by analytic sweep lag + radial pulse!
  ctx.lineCap = 'round';
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const visited = state.sweptRad >= wrapPos(seg.ang - state.startAngle);
    if (!visited) continue;
    const lag = wrapPos(state.beamAngle - seg.ang);
    const beamGlow = Math.exp(-lag * decayK * 0.78);
    const pulseGlow = state.pulseStrength > 0
      ? Math.exp(-Math.pow((seg.r - state.pulseRadius) / 0.055, 2)) * state.pulseStrength
      : 0;
    const floorA = seg.kind === 'coast' ? 0.28 : seg.kind === 'bathymetry' ? 0.14 : 0.20;
    const intensity = clamp(floorA + beamGlow * 0.76 + pulseGlow * 0.65, 0, 1);
    const hot = clamp(Math.exp(-lag * 12) + pulseGlow * 0.55, 0, 1);
    const rC = Math.round(lerp(echoRgb[0], 245, hot));
    const gC = Math.round(lerp(echoRgb[1], 253, hot));
    const bC = Math.round(lerp(echoRgb[2], 255, hot));
    const baseA = seg.kind === 'coast' ? 0.98 : seg.kind === 'bathymetry' ? 0.52 : 0.80;
    ctx.strokeStyle = `rgba(${rC},${gC},${bC},${(intensity * baseA).toFixed(3)})`;
    ctx.lineWidth = seg.lw + hot * 0.9;
    ctx.beginPath();
    ctx.moveTo(cx + seg.ax * R, cy + seg.ay * R);
    ctx.lineTo(cx + seg.bx * R, cy + seg.by * R);
    ctx.stroke();
  }

  // Deep-water dashed navigation channel centerline (visible once swept).
  if (state.sweptRad > 0.9) {
    ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.22)`;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.moveTo(cx - 0.68 * R, cy + 0.62 * R);
    ctx.quadraticCurveTo(cx - 0.04 * R, cy + 0.02 * R, cx + 0.64 * R, cy - 0.50 * R);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Outward analytic radial sonar/lidar pulse wave ring.
  if (state.pulseStrength > 0.02 && state.pulseRadius > 0.02 && state.pulseRadius < 1.05) {
    const pr = state.pulseRadius * R;
    ctx.strokeStyle = `rgba(225,252,255,${(state.pulseStrength * 0.85).toFixed(3)})`;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(cx, cy, pr, 0, TAU);
    ctx.stroke();
    if (pr > 14) {
      ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},${(state.pulseStrength * 0.35).toFixed(3)})`;
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc(cx, cy, pr - 10, 0, TAU);
      ctx.stroke();
    }
  }

  // Razor-sharp pure white-hot leading radar sweep line.
  const bx = cx + Math.cos(state.beamAngle) * R;
  const by = cy + Math.sin(state.beamAngle) * R;
  ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.45)`;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(bx, by);
  ctx.stroke();
  ctx.strokeStyle = '#F5FDFF';
  ctx.lineWidth = 1.9;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(bx, by);
  ctx.stroke();

  // Vessels, decaying wireframe wake echo ghosts, and warm amber-gold hero lock-on!
  for (const v of state.vessels) {
    if (!v.visited) continue;
    const vx = cx + v.x * R;
    const vy = cy + v.y * R;
    const rgb = v.hero ? targetRgb : echoRgb;
    const vis = clamp(0.32 + v.flare * 0.68, 0.25, 1);

    // Decaying analytic wake echo ghosts.
    for (let k = v.wakes.length - 1; k >= 0; k--) {
      const wk = v.wakes[k];
      const wx = cx + wk.x * R, wy = cy + wk.y * R;
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(wk.alpha * vis * 0.58).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.arc(wx, wy, v.hero ? 4.2 - k * 0.5 : 2.6, 0, TAU);
      ctx.stroke();
    }

    // Phosphor flare ring on sweep contact.
    if (v.flare > 0.35) {
      const ringR = 7 + (1 - v.flare) * 26;
      ctx.strokeStyle = `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${(v.flare * 0.75).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(vx, vy, ringR, 0, TAU);
      ctx.stroke();
    }

    // Vessel core diamond marker.
    ctx.fillStyle = v.flare > 0.72 ? '#FFFBF0' : `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${vis.toFixed(3)})`;
    ctx.beginPath();
    ctx.moveTo(vx, vy - (v.hero ? 6 : 4));
    ctx.lineTo(vx + (v.hero ? 6 : 4), vy);
    ctx.lineTo(vx, vy + (v.hero ? 6 : 4));
    ctx.lineTo(vx - (v.hero ? 6 : 4), vy);
    ctx.closePath();
    ctx.fill();

    // Hero target amber-gold corner reticle brackets + in-scope tactical callout.
    if (v.hero) {
      const b = 15;
      ctx.strokeStyle = `rgba(${targetRgb[0]},${targetRgb[1]},${targetRgb[2]},0.95)`;
      ctx.lineWidth = 1.5;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.beginPath();
        ctx.moveTo(vx + sx * b, vy + sy * (b - 5));
        ctx.lineTo(vx + sx * b, vy + sy * b);
        ctx.lineTo(vx + sx * (b - 5), vy + sy * b);
        ctx.stroke();
      }
      ctx.fillStyle = 'rgba(4, 10, 16, 0.82)';
      ctx.fillRect(vx + 18, vy - 26, 114, 22);
      ctx.strokeStyle = `rgba(${targetRgb[0]},${targetRgb[1]},${targetRgb[2]},0.65)`;
      ctx.lineWidth = 1;
      ctx.strokeRect(vx + 18, vy - 26, 114, 22);
      ctx.fillStyle = `rgb(${targetRgb[0]},${targetRgb[1]},${targetRgb[2]})`;
      ctx.font = '500 11px "Barlow", "NotoSansSC", sans-serif';
      ctx.fillText(`TGT-01 · ${v.sogKn}KN`, vx + 24, vy - 11);
    }
  }

  // Center radar origin transmitter dot.
  ctx.fillStyle = '#F5FDFF';
  ctx.beginPath();
  ctx.arc(cx, cy, 3.2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawDocumentaryColumn(ctx, state, echoRgb, targetRgb) {
  const echoCss = `rgb(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]})`;
  const targetCss = `rgb(${targetRgb[0]},${targetRgb[1]},${targetRgb[2]})`;
  const hero = state.vessels[0];

  // Top telemetry block (Act 1 scan-bar reveal).
  drawScanReveal(ctx, 48, 48, 386, 152, state.headerScan, () => {
    ctx.fillStyle = echoCss;
    ctx.font = '500 13px "Barlow", sans-serif';
    ctx.fillText('SURVEY RADAR // CH-04 EAST CHANNEL', 50, 64);
    ctx.fillStyle = '#E4F7FF';
    ctx.font = '500 22px "NotoSansSC", sans-serif';
    ctx.fillText('脉冲回波水文实测', 50, 96);
    ctx.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.38)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(50, 112);
    ctx.lineTo(418, 112);
    ctx.stroke();

    ctx.font = '400 13px "Barlow", sans-serif';
    ctx.fillStyle = 'rgba(186,232,244,0.86)';
    ctx.fillText(`AZIMUTH   ${String(state.beamAzimuthDeg.toFixed(1)).padStart(5, '0')} DEG`, 50, 138);
    ctx.fillText(`SWEEP     ${(state.params.sweepRate * 360).toFixed(0)} DEG/S`, 236, 138);
    ctx.fillText(`DECAY τ   ${state.params.phosphorDecay.toFixed(2)} S`, 50, 162);
    ctx.fillText(`TARGETS   05 TRACKED`, 236, 162);
    ctx.fillStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.65)`;
    ctx.fillText(`ACT 0${state.act} // ${state.actName.toUpperCase()} · T=${state.t.toFixed(2)}S`, 50, 186);
  }, echoRgb);

  // Mid hero-vessel telemetry plate (Act 2 scan-bar reveal, amber-gold accent + optional red shoal alert).
  drawScanReveal(ctx, 48, 232, 386, 174, state.targetScan, () => {
    ctx.fillStyle = 'rgba(8, 17, 26, 0.88)';
    ctx.fillRect(50, 234, 372, 166);
    ctx.strokeStyle = `rgba(${targetRgb[0]},${targetRgb[1]},${targetRgb[2]},0.45)`;
    ctx.lineWidth = 1;
    ctx.strokeRect(50, 234, 372, 166);
    ctx.fillStyle = targetCss;
    ctx.fillRect(50, 234, 4, 166);

    ctx.font = '500 12px "Barlow", sans-serif';
    ctx.fillText('PRIORITY TARGET LOCK // AMBER CHANNEL', 66, 256);
    ctx.fillStyle = '#FFF5DF';
    ctx.font = '500 20px "NotoSansSC", sans-serif';
    ctx.fillText('TGT-01 科研测绘船', 66, 286);

    ctx.font = '400 13px "Barlow", sans-serif';
    ctx.fillStyle = '#D5E9F0';
    ctx.fillText(`BRG ${hero.brgDeg.toFixed(1)}°`, 66, 316);
    ctx.fillText(`RNG ${hero.rngNm.toFixed(1)} NM`, 166, 316);
    ctx.fillText(`HDG ${hero.hdgDeg.toFixed(0)}°`, 268, 316);
    ctx.fillText(`SOG ${hero.sogKn.toFixed(1)} KN`, 66, 340);
    ctx.fillText(`DEPTH ${state.waterDepthM.toFixed(1)} M`, 166, 340);

    // Live echo strength bar graph.
    const barW = Math.round(clamp(hero.flare, 0.08, 1) * 140);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(66, 356, 140, 6);
    ctx.fillStyle = targetCss;
    ctx.fillRect(66, 356, barW, 6);

    // Reserved Alert-Red readout strictly when water depth crosses shoal safety threshold.
    if (state.reefAlert) {
      ctx.fillStyle = 'rgba(239, 71, 71, 0.16)';
      ctx.fillRect(66, 370, 336, 20);
      ctx.fillStyle = '#F25555';
      ctx.font = '500 12px "Barlow", "NotoSansSC", sans-serif';
      ctx.fillText(`WARN // 浅滩警戒 DEPTH ${state.waterDepthM.toFixed(1)}m < 22.0m`, 72, 384);
    } else {
      ctx.fillStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.78)`;
      ctx.font = '400 12px "Barlow", "NotoSansSC", sans-serif';
      ctx.fillText('CHANNEL CLEAR // 航道水深安全', 66, 384);
    }
  }, targetRgb);

  // Lower-left hero documentary title (Act 3 scan-bar reveal, left-aligned, never centered).
  drawScanReveal(ctx, 48, 492, 390, 178, state.titleScan, () => {
    ctx.fillStyle = echoCss;
    ctx.fillRect(50, 502, 3, 140);
    ctx.fillStyle = '#EEF9FF';
    ctx.font = '500 50px "NotoSansSC", sans-serif';
    ctx.fillText('东海航道', 68, 550);
    ctx.fillStyle = echoCss;
    ctx.font = '400 24px "NotoSansSC", sans-serif';
    ctx.fillText('脉冲回波实测', 68, 592);
    ctx.fillStyle = 'rgba(182, 224, 236, 0.72)';
    ctx.font = '400 12px "Barlow", sans-serif';
    ctx.fillText('ANALYTIC RADAR SWEEP  ·  24 FPS  ·  SYNTHETIC SURVEY', 68, 628);
  }, echoRgb);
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
        const echoRgb = parseHexColor(resolved.echoColor, [82, 229, 216]);
        const targetRgb = parseHexColor(resolved.targetColor, [242, 182, 73]);
        const beamDecay = (resolved.beamWidthDeg / 45) * resolved.phosphorDecay;
        const out = applyRadarPolarSweep(rgba, [w, h], {
          angleRad: styleState.beamAngle,
          decayRad: beamDecay,
          beamColor: echoRgb,
          trailBoost: 1.35,
          ringCount: 5,
          cx: 0.56,
          cy: 0.50,
        });
        // Accentuate tracked amber-gold hero target blip in pixel buffer.
        const hero = styleState.vessels[0];
        const maxR = Math.min(w, h) * 0.44;
        const hx = Math.round(w * 0.56 + hero.x * maxR);
        const hy = Math.round(h * 0.50 + hero.y * maxR);
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const x = hx + dx, y = hy + dy;
            if (x < 0 || x >= w || y < 0 || y >= h || dx * dx + dy * dy > 5) continue;
            const i = (y * w + x) * 4;
            out[i] = Math.round(lerp(out[i], targetRgb[0], 0.85));
            out[i + 1] = Math.round(lerp(out[i + 1], targetRgb[1], 0.85));
            out[i + 2] = Math.round(lerp(out[i + 2], targetRgb[2], 0.85));
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const echoRgb = parseHexColor(resolved.echoColor, [82, 229, 216]);
        const targetRgb = parseHexColor(resolved.targetColor, [242, 182, 73]);

        // Pure deep-black unscanned instrument void.
        ctx2d.fillStyle = '#03060A';
        ctx2d.fillRect(0, 0, w, h);

        // Subtle outer corner frame registration ticks.
        ctx2d.strokeStyle = `rgba(${echoRgb[0]},${echoRgb[1]},${echoRgb[2]},0.22)`;
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(22, 22, w - 44, h - 44);

        const cx = Math.round(w * 0.642);
        const cy = Math.round(h * 0.505);
        const R = Math.round(Math.min(w, h) * 0.425);

        drawScopeGraticule(ctx2d, cx, cy, R, state, echoRgb);
        drawArchipelagoAndBeam(ctx2d, cx, cy, R, state, echoRgb, targetRgb);
        drawDocumentaryColumn(ctx2d, state, echoRgb, targetRgb);
      },
    },
    dispose() {},
  };
}
