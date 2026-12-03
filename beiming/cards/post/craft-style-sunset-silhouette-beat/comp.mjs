import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { mixRgb, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

function drawSunsetSky(ctx, w, h, horizonY, sunX, sunY, sunR, state) {
  const shift = state.skyWarmthShift;
  const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
  // Strictly warm palette: deep plum-violet -> magenta -> coral-orange -> molten gold.
  const topR = Math.round(lerp(42, 24, shift));
  const topG = Math.round(lerp(14, 8, shift));
  const topB = Math.round(lerp(66, 44, shift));
  const midR = Math.round(lerp(168, 138, shift));
  const midG = Math.round(lerp(36, 22, shift));
  const midB = Math.round(lerp(78, 66, shift));
  const lowR = Math.round(lerp(244, 232, shift));
  const lowG = Math.round(lerp(116, 76, shift));
  const lowB = Math.round(lerp(56, 44, shift));
  const horR = Math.round(lerp(255, 255, shift));
  const horG = Math.round(lerp(212, 168, shift));
  const horB = Math.round(lerp(108, 72, shift));

  skyGrad.addColorStop(0.0, `rgb(${topR},${topG},${topB})`);
  skyGrad.addColorStop(0.36, `rgb(${midR},${midG},${midB})`);
  skyGrad.addColorStop(0.74, `rgb(${lowR},${lowG},${lowB})`);
  skyGrad.addColorStop(1.0, `rgb(${horR},${horG},${horB})`);
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, w, horizonY + 2);

  // Outer solar atmospheric halo.
  const haloR = sunR * (3.1 + 0.25 * state.beatPulse);
  const halo = ctx.createRadialGradient(sunX, sunY, sunR * 0.4, sunX, sunY, haloR);
  halo.addColorStop(0, `rgba(255, 244, 194, ${(0.72 * state.rayIntensity).toFixed(3)})`);
  halo.addColorStop(0.45, `rgba(255, 164, 72, ${(0.34 * state.rayIntensity).toFixed(3)})`);
  halo.addColorStop(1, 'rgba(255, 92, 64, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, horizonY + 2);

  // Volumetric Tyndall sun rays fanning from sun center.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, horizonY);
  ctx.clip();
  const rayCount = 14;
  for (let i = 0; i < rayCount; i++) {
    const a = -Math.PI + (i / (rayCount - 1)) * Math.PI;
    const wobble = Math.sin(i * 2.3 + state.subjectTime * 0.45) * 0.035;
    const spread = 0.042 + (i % 3) * 0.016;
    const len = w * 0.95;
    ctx.beginPath();
    ctx.moveTo(sunX, sunY);
    ctx.lineTo(sunX + Math.cos(a + wobble - spread) * len, sunY + Math.sin(a + wobble - spread) * len);
    ctx.lineTo(sunX + Math.cos(a + wobble + spread) * len, sunY + Math.sin(a + wobble + spread) * len);
    ctx.closePath();
    const alpha = (0.045 + 0.045 * ((i + 1) % 2)) * state.rayIntensity;
    ctx.fillStyle = `rgba(255, 232, 162, ${alpha.toFixed(3)})`;
    ctx.fill();
  }

  // Molten gold sun disc (pulsing gently on beat).
  const pulseR = sunR * (1 + 0.035 * state.beatPulse);
  const sunGrad = ctx.createRadialGradient(sunX, sunY - pulseR * 0.15, pulseR * 0.1, sunX, sunY, pulseR);
  sunGrad.addColorStop(0, '#FFFDF0');
  sunGrad.addColorStop(0.65, '#FFE07A');
  sunGrad.addColorStop(1, '#FFA142');
  ctx.fillStyle = sunGrad;
  ctx.beginPath();
  ctx.arc(sunX, sunY, pulseR, 0, TAU);
  ctx.fill();

  // Horizontal backlit sunset cloud bands.
  const drift = state.subjectTime * 11;
  const clouds = [
    { x: 0.18, y: 0.18, rw: 210, rh: 15, alpha: 0.42 },
    { x: 0.78, y: 0.22, rw: 240, rh: 18, alpha: 0.38 },
    { x: 0.34, y: 0.33, rw: 185, rh: 12, alpha: 0.34 },
    { x: 0.86, y: 0.41, rw: 205, rh: 14, alpha: 0.36 },
  ];
  for (let i = 0; i < clouds.length; i++) {
    const c = clouds[i];
    const cx = ((c.x * w + drift * (0.4 + i * 0.15)) % (w + 360)) - 180;
    const cy = c.y * horizonY;
    // Warm sunlit underside rim.
    ctx.fillStyle = `rgba(255, 206, 118, ${(c.alpha * 0.85).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 3, c.rw, c.rh * 0.85, 0, 0, TAU);
    ctx.fill();
    // Deep plum cloud core.
    ctx.fillStyle = `rgba(68, 18, 58, ${c.alpha.toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(cx, cy, c.rw * 0.96, c.rh * 0.76, 0, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawPalmSilhouette(ctx, baseX, baseY, height, lean, sway, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineCap = 'round';
  const tipX = baseX + lean + sway * 10;
  const tipY = baseY - height;
  const ctrlX = baseX + lean * 0.45 + sway * 4;
  const ctrlY = baseY - height * 0.55;

  // Tapered curved trunk.
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(baseX, baseY);
  ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
  ctx.stroke();

  // 7 sweeping palm fronds.
  const frondAngles = [-2.55, -2.05, -1.45, -0.75, -0.25, 0.25, 0.72];
  for (let i = 0; i < frondAngles.length; i++) {
    const a = frondAngles[i] + sway * 0.08;
    const flen = height * (0.34 + (i % 2) * 0.08);
    const ex = tipX + Math.cos(a) * flen;
    const ey = tipY + Math.sin(a) * flen + flen * 0.24;
    const mx = tipX + Math.cos(a) * flen * 0.55;
    const my = tipY + Math.sin(a) * flen * 0.42;
    ctx.lineWidth = 5.5;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.stroke();
    // Leaflets.
    ctx.lineWidth = 2.2;
    for (let k = 1; k <= 5; k++) {
      const f = k / 6;
      const lx = lerp(tipX, ex, f);
      const ly = lerp(tipY, ey, f) - Math.sin(f * Math.PI) * 6;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + Math.cos(a + 1.1) * 14, ly + 15);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawCoastalPierAndArch(ctx, w, horizonY, state, color, rimColor) {
  ctx.save();
  // Distant coastal headland & bridge arches on the far right & left framing the sun.
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  ctx.lineTo(0, horizonY - 34);
  ctx.quadraticCurveTo(w * 0.08, horizonY - 58, w * 0.17, horizonY - 22);
  ctx.lineTo(w * 0.24, horizonY);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(w * 0.78, horizonY);
  ctx.quadraticCurveTo(w * 0.87, horizonY - 54, w, horizonY - 40);
  ctx.lineTo(w, horizonY);
  ctx.closePath();
  ctx.fill();

  // Horizontal promenade pier deck & rhythmic arch pilings.
  const deckY = horizonY - 6;
  ctx.fillStyle = color;
  ctx.fillRect(0, deckY, w, 10);
  // Warm rim highlight along top of deck under the sun.
  ctx.fillStyle = rimColor;
  ctx.fillRect(w * 0.25, deckY, w * 0.55, 2);

  // Pier lamp posts & bridge cable silhouette on right.
  const postXs = [w * 0.14, w * 0.31, w * 0.72, w * 0.89];
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.2;
  for (const px of postXs) {
    ctx.beginPath();
    ctx.moveTo(px, deckY);
    ctx.lineTo(px, deckY - 56);
    ctx.lineTo(px + 10, deckY - 62);
    ctx.stroke();
    ctx.fillStyle = '#FFE89E';
    ctx.beginPath();
    ctx.arc(px + 10, deckY - 60, 3.2, 0, TAU);
    ctx.fill();
  }

  // Swaying palms framing left & right edges (clear of central sun disc).
  const sway = Math.sin(state.subjectTime * 1.45) * 0.7 + state.beatPulse * 0.45;
  drawPalmSilhouette(ctx, w * 0.055, deckY + 2, 168, 22, sway, color);
  drawPalmSilhouette(ctx, w * 0.105, deckY + 2, 122, 34, sway * 0.8, color);
  drawPalmSilhouette(ctx, w * 0.935, deckY + 2, 178, -28, -sway, color);
  drawPalmSilhouette(ctx, w * 0.875, deckY + 2, 126, -34, -sway * 0.85, color);
  ctx.restore();
}

function drawCyclistSilhouette(ctx, cx, groundY, state, color, rimColor) {
  ctx.save();
  const beatBounce = Math.sin(state.beatSnap * Math.PI) * 5.5;
  const wheelR = 23;
  const rearX = cx - 34;
  const frontX = cx + 34;
  const wheelY = groundY - wheelR;
  const crankX = cx - 4;
  const crankY = groundY - 24 - beatBounce * 0.35;
  const seatX = cx - 18;
  const seatY = groundY - 56 - beatBounce * 0.5;
  const barX = cx + 22;
  const barY = groundY - 60 - beatBounce * 0.5;

  // Rim glow behind cyclist for crisp sun-backlit separation.
  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 5.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.arc(rearX, wheelY, wheelR + 1, 0, TAU);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(frontX, wheelY, wheelR + 1, 0, TAU);
  ctx.stroke();

  // Solid near-black bike frame & spinning spokes.
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 4.2;
  for (const wx of [rearX, frontX]) {
    ctx.beginPath();
    ctx.arc(wx, wheelY, wheelR, 0, TAU);
    ctx.stroke();
    ctx.lineWidth = 1.6;
    const rot = state.subjectTime * 5.5;
    for (let s = 0; s < 6; s++) {
      const a = rot + (s / 6) * TAU;
      ctx.beginPath();
      ctx.moveTo(wx, wheelY);
      ctx.lineTo(wx + Math.cos(a) * wheelR, wheelY + Math.sin(a) * wheelR);
      ctx.stroke();
    }
    ctx.lineWidth = 4.2;
  }

  // Frame triangle.
  ctx.beginPath();
  ctx.moveTo(rearX, wheelY);
  ctx.lineTo(crankX, crankY);
  ctx.lineTo(seatX, seatY);
  ctx.closePath();
  ctx.moveTo(crankX, crankY);
  ctx.lineTo(barX, barY);
  ctx.lineTo(frontX, wheelY);
  ctx.moveTo(seatX, seatY);
  ctx.lineTo(barX, barY);
  ctx.stroke();

  // Articulated rider silhouette snapping posture on the beat.
  const hipX = seatX - 2;
  const hipY = seatY - 4;
  const leanF = 18 + (state.beatIndex % 2 === 0 ? 5 : -2) * state.beatSnap;
  const shX = hipX + leanF;
  const shY = hipY - 36 - beatBounce * 0.4;
  const headX = shX + 7;
  const headY = shY - 14;

  // Torso & head.
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.moveTo(hipX, hipY);
  ctx.lineTo(shX, shY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(headX, headY, 9.5, 0, TAU);
  ctx.fill();

  // Flowing scarf ribbon trailing behind rider's neck on the beat.
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  ctx.moveTo(shX - 2, shY - 2);
  ctx.quadraticCurveTo(
    shX - 22,
    shY - 10 + Math.sin(state.subjectTime * 8) * 6,
    shX - 42,
    shY - 4 + Math.cos(state.subjectTime * 7) * 7,
  );
  ctx.stroke();

  // Arms to handlebars.
  ctx.lineWidth = 6.2;
  ctx.beginPath();
  ctx.moveTo(shX, shY + 2);
  ctx.lineTo((shX + barX) * 0.5 + 4, (shY + barY) * 0.5 + 4);
  ctx.lineTo(barX, barY);
  ctx.stroke();

  // Pedaling legs (2-segment articulated).
  const pedA = state.subjectTime * 6.4;
  for (const phaseOff of [0, Math.PI]) {
    const px = crankX + Math.cos(pedA + phaseOff) * 11;
    const py = crankY + Math.sin(pedA + phaseOff) * 11;
    const kneeX = (hipX + px) * 0.5 + 12;
    const kneeY = (hipY + py) * 0.5 - 8;
    ctx.lineWidth = 7.0;
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(px, py);
    ctx.stroke();
  }
  ctx.restore();
}

function drawRunnerSilhouette(ctx, cx, groundY, state, color, rimColor) {
  ctx.save();
  const stride = state.beatIndex % 2 === 0 ? 1 : -1;
  const pose = (state.beatSnap * 2 - 1) * stride;
  const hop = Math.sin(state.beatSnap * Math.PI) * 11;
  const hipX = cx;
  const hipY = groundY - 42 - hop;
  const shX = hipX + 7;
  const shY = hipY - 30;

  ctx.strokeStyle = rimColor;
  ctx.lineWidth = 11.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(hipX + 1.5, hipY);
  ctx.lineTo(shX + 1.5, shY);
  ctx.stroke();

  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 9.5;
  ctx.beginPath();
  ctx.moveTo(hipX, hipY);
  ctx.lineTo(shX, shY);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(shX + 4, shY - 12, 8.5, 0, TAU);
  ctx.fill();

  // Legs with beat-snapped stride.
  ctx.lineWidth = 6.5;
  for (const sgn of [1, -1]) {
    const legA = pose * sgn;
    const kneeX = hipX + legA * 15 + 4;
    const kneeY = hipY + 21 - Math.abs(legA) * 3;
    const footX = kneeX + legA * 13 - 4;
    const footY = Math.min(groundY, kneeY + 21);
    ctx.beginPath();
    ctx.moveTo(hipX, hipY);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(footX, footY);
    ctx.stroke();
  }
  // Swinging arms.
  ctx.lineWidth = 5.2;
  for (const sgn of [1, -1]) {
    const armA = -pose * sgn;
    const elbX = shX + armA * 12;
    const elbY = shY + 13;
    const handX = elbX + armA * 11 + 5;
    const handY = elbY - 4 + armA * 4;
    ctx.beginPath();
    ctx.moveTo(shX, shY + 2);
    ctx.lineTo(elbX, elbY);
    ctx.lineTo(handX, handY);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSeagulls(ctx, w, horizonY, state, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  const gulls = [
    { x0: 0.36, y0: 0.24, sc: 1.05, spd: 0.032, ph: 0.0 },
    { x0: 0.44, y0: 0.19, sc: 0.82, spd: 0.026, ph: 1.4 },
    { x0: 0.66, y0: 0.26, sc: 0.92, spd: 0.030, ph: 2.7 },
    { x0: 0.74, y0: 0.17, sc: 0.72, spd: 0.022, ph: 4.1 },
  ];
  for (const g of gulls) {
    const gx = ((g.x0 + state.gullPhase * g.spd) % 1.15 - 0.07) * w;
    const flap = Math.sin(state.gullPhase * 5.2 + g.ph) * 0.7 + state.beatPulse * 0.45;
    const gy = g.y0 * horizonY + Math.sin(state.gullPhase * 1.8 + g.ph) * 8;
    const span = 18 * g.sc;
    const lift = -9 * g.sc * flap;
    ctx.lineWidth = 2.8 * g.sc;
    ctx.beginPath();
    ctx.moveTo(gx - span, gy + lift);
    ctx.quadraticCurveTo(gx - span * 0.45, gy - 7 * g.sc, gx, gy);
    ctx.quadraticCurveTo(gx + span * 0.45, gy - 7 * g.sc, gx + span, gy + lift);
    ctx.stroke();
  }
  ctx.restore();
}

function drawWaterAndReflections(ctx, w, h, horizonY, sunX, sunR, state) {
  const waterH = h - horizonY;
  // Base dark warm-plum water gradient.
  const wGrad = ctx.createLinearGradient(0, horizonY, 0, h);
  wGrad.addColorStop(0.0, '#6B2446');
  wGrad.addColorStop(0.28, '#3B1536');
  wGrad.addColorStop(0.68, '#1F0C24');
  wGrad.addColorStop(1.0, '#120718');
  ctx.fillStyle = wGrad;
  ctx.fillRect(0, horizonY, w, waterH);

  // Dual-octave solar glitter column under the sun disc.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, horizonY, w, waterH);
  ctx.clip();

  const bands = 42;
  for (let i = 0; i < bands; i++) {
    const frac = i / bands;
    const y = horizonY + 3 + frac * frac * (waterH - 6);
    const wave1 = Math.sin(frac * 28 - state.subjectTime * 4.2 + i * 0.7);
    const wave2 = Math.cos(frac * 51 + state.subjectTime * 2.9 - i * 1.1);
    const shear = (wave1 * 0.65 + wave2 * 0.35) * 26 * state.waterRipple * (0.25 + frac);
    const bw = sunR * (1.85 - frac * 0.65) * (0.72 + 0.28 * Math.abs(wave1));
    const bh = Math.max(1.8, 2.2 + frac * 5.2);
    const alpha = clamp((0.88 - frac * 0.58) * (0.65 + 0.35 * state.rayIntensity), 0.12, 0.92);
    ctx.fillStyle = frac < 0.32
      ? `rgba(255, 232, 146, ${alpha.toFixed(3)})`
      : `rgba(255, 142, 72, ${(alpha * 0.85).toFixed(3)})`;
    ctx.fillRect(sunX - bw * 0.5 + shear, y, bw, bh);
  }

  // Inverted silhouette reflection of cyclist & runner with horizontal wave ripple shear.
  const reflColor = 'rgba(14, 6, 20, 0.72)';
  ctx.save();
  ctx.translate(0, horizonY * 2);
  ctx.scale(1, -0.78);
  const shearX = Math.sin(state.subjectTime * 3.4) * 5 * state.waterRipple;
  ctx.translate(shearX, 0);
  drawCyclistSilhouette(ctx, state.rideX * w, horizonY - 6, state, reflColor, 'rgba(255,190,110,0.12)');
  drawRunnerSilhouette(ctx, state.runnerX * w, horizonY - 6, state, reflColor, 'rgba(255,190,110,0.10)');
  ctx.restore();

  // Concentric beat-triggered water ripples below the figures.
  const rippleCount = 3;
  for (let r = 0; r < rippleCount; r++) {
    const rp = (state.beatPhase + r / rippleCount) % 1;
    const rx = (18 + rp * 86) * (0.65 + 0.45 * state.waterRipple);
    const ry = rx * 0.18;
    const a = (1 - rp) * 0.55;
    ctx.strokeStyle = `rgba(255, 224, 152, ${a.toFixed(3)})`;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(state.rideX * w, horizonY + 18 + r * 8, rx, ry, 0, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(state.runnerX * w, horizonY + 14 + r * 6, rx * 0.72, ry * 0.72, 0, 0, TAU);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTypography(ctx, w, h, state) {
  // Subtle top-left beat telemetry strip (clear of sun and palms).
  ctx.save();
  const topAlpha = smoothstep(0.15, 0.8, state.t);
  ctx.globalAlpha = topAlpha * 0.9;
  ctx.fillStyle = '#FFEAD2';
  ctx.font = '600 13px "Barlow", sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const freezeTag = state.isFrozen ? '  ·  TIME FREEZE' : '';
  ctx.fillText(
    `SUNSET SILHOUETTE BEAT  ·  ${Math.round(state.bpm)} BPM  ·  BEAT ${String(state.beatIndex + 1).padStart(2, '0')}${freezeTag}`,
    58,
    34,
  );
  // Subtle horizontal beat progress tick line.
  ctx.fillStyle = 'rgba(255, 234, 210, 0.25)';
  ctx.fillRect(58, 56, 210, 2);
  ctx.fillStyle = '#FFD27A';
  ctx.fillRect(58, 56, 210 * clamp(state.u, 0, 1), 2);
  ctx.restore();

  // Bottom-left hero title in dark water zone (sunlight cream, zero overlap with central reflection).
  if (state.titleReveal > 0.02) {
    ctx.save();
    ctx.globalAlpha = state.titleReveal;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    const tx = 58;
    const ty = h - 152;
    ctx.fillStyle = '#FFF5E4';
    ctx.font = '700 44px "NotoSansSC", sans-serif';
    ctx.fillText('落日海岸', tx, ty);
    ctx.fillStyle = '#FFD494';
    ctx.font = '500 19px "NotoSansSC", "Barlow", sans-serif';
    ctx.fillText('剪影节拍漫步  ·  SILHOUETTE BEAT', tx, ty + 54);

    // Minimal rhythmic beat bars under subtitle.
    for (let b = 0; b < 8; b++) {
      const active = (state.beatIndex % 8) === b;
      const bh = active ? 16 + state.beatPulse * 8 : 7 + (b % 3) * 3;
      ctx.fillStyle = active ? '#FFE494' : 'rgba(255, 224, 168, 0.42)';
      ctx.fillRect(tx + b * 14, ty + 104 - bh, 8, bh);
    }
    ctx.restore();
  }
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
        const out = new Uint8ClampedArray(rgba.length);
        const horizonY = Math.round(h * 0.62);
        const sunX = w * 0.60;
        const sunY = horizonY * (1 - styleState.sunAlt * 0.72);
        const maxR = Math.hypot(w, h) * 0.65;
        const silRgb = [17, 10, 20];

        for (let y = 0; y < h; y++) {
          const isWater = y >= horizonY;
          const srcY = isWater
            ? clamp(horizonY - Math.round((y - horizonY) * 0.9), 0, h - 1)
            : y;
          const waveShift = isWater
            ? Math.round(
              Math.sin((y - horizonY) * 0.45 + styleState.subjectTime * 4.0) * 3.5 * styleState.waterRipple,
            )
            : 0;
          for (let x = 0; x < w; x++) {
            const sx = clamp(x + waveShift, 0, w - 1);
            const si = (srcY * w + sx) * 4;
            const i = (y * w + x) * 4;
            const lum = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);
            const dist = Math.hypot(x - sunX, y - sunY) / maxR;
            const rayBoost = clamp(1 - dist, 0, 1) * styleState.rayIntensity * 0.55;

            let c;
            if (lum < 0.24) {
              c = mixRgb(silRgb, [255, 178, 86], rayBoost * 0.35);
            } else {
              const skyA = [98, 24, 72];
              const skyB = [255, 152, 68];
              const skyC = [255, 232, 138];
              const base = lum < 0.62
                ? mixRgb(skyA, skyB, (lum - 0.24) / 0.38)
                : mixRgb(skyB, skyC, (lum - 0.62) / 0.38);
              c = mixRgb(base, [255, 242, 186], rayBoost);
            }
            if (isWater) {
              c = mixRgb(c, [24, 10, 32], 0.36);
            }
            out[i] = c[0];
            out[i + 1] = c[1];
            out[i + 2] = c[2];
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const horizonY = Math.round(h * 0.62);
        const sunX = w * 0.60;
        const sunR = Math.min(w, h) * 0.235;
        const sunY = horizonY - state.sunAlt * horizonY * 0.56 + sunR * 0.24;
        const silColor = '#120A16';
        const rimColor = 'rgba(255, 212, 128, 0.72)';

        drawSunsetSky(ctx2d, w, h, horizonY, sunX, sunY, sunR, state);
        drawSeagulls(ctx2d, w, horizonY, state, silColor);
        drawCoastalPierAndArch(ctx2d, w, horizonY, state, silColor, rimColor);
        drawRunnerSilhouette(ctx2d, state.runnerX * w, horizonY - 6, state, silColor, rimColor);
        drawCyclistSilhouette(ctx2d, state.rideX * w, horizonY - 6, state, silColor, rimColor);
        drawWaterAndReflections(ctx2d, w, h, horizonY, sunX, sunR, state);
        drawTypography(ctx2d, w, h, state);
      },
    },
    dispose() {},
  };
}
