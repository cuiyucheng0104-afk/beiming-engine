import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

const PAPER_CACHE = new Map();
const PROGRAM_CACHE = new Map();

function buildCircle(cx, cy, r, steps = 96, startA = 0, sweepA = TAU) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = startA + (i / steps) * sweepA;
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return pts;
}

function buildSpirograph(cx, cy, R, r, d, turns, steps, rot = 0) {
  const pts = [];
  const ratio = (R - r) / r;
  for (let i = 0; i <= steps; i++) {
    const th = (i / steps) * TAU * turns;
    const lx = (R - r) * Math.cos(th) + d * Math.cos(ratio * th);
    const ly = (R - r) * Math.sin(th) - d * Math.sin(ratio * th);
    const cr = Math.cos(rot), sr = Math.sin(rot);
    pts.push([cx + lx * cr - ly * sr, cy + lx * sr + ly * cr]);
  }
  return pts;
}

function measureProgram(strokes) {
  let total = 0;
  const lengths = strokes.map((pts) => {
    let s = 0;
    for (let i = 1; i < pts.length; i++) {
      s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    total += s;
    return s;
  });
  return { strokes, lengths, total: Math.max(1e-3, total) };
}

function getStrokePrograms(w, h) {
  const key = `${w}x${h}`;
  if (PROGRAM_CACHE.has(key)) return PROGRAM_CACHE.get(key);

  const px = w * 0.125, py = h * 0.108, pw = w * 0.765, ph = h * 0.785;
  const ax = px + pw * 0.61, ay = py + ph * 0.50;
  const R = Math.min(pw, ph) * 0.386;

  // Pen 0: Carbon black drafting border, registration marks, compass dial, title frame.
  const black = [];
  const m = 18;
  black.push([[px + m, py + m], [px + pw - m, py + m], [px + pw - m, py + ph - m], [px + m, py + ph - m], [px + m, py + m]]);
  black.push([[px + m + 5, py + m + 5], [px + pw - m - 5, py + m + 5], [px + pw - m - 5, py + ph - m - 5], [px + m + 5, py + ph - m - 5], [px + m + 5, py + m + 5]]);
  for (const [cx, cy] of [[px + 34, py + 34], [px + pw - 34, py + 34], [px + 34, py + ph - 34], [px + pw - 34, py + ph - 34]]) {
    black.push([[cx - 9, cy], [cx + 9, cy]]);
    black.push([[cx, cy - 9], [cx, cy + 9]]);
  }
  // Top & bottom millimeter ruler ticks on paper border.
  for (let i = 0; i <= 40; i++) {
    const tx = px + m + 28 + (i / 40) * (pw - m * 2 - 56);
    const tl = i % 5 === 0 ? 11 : 5;
    black.push([[tx, py + m + 5], [tx, py + m + 5 + tl]]);
    black.push([[tx, py + ph - m - 5], [tx, py + ph - m - 5 - tl]]);
  }
  // Outer astrolabe compass ring & degree ticks.
  black.push(buildCircle(ax, ay, R, 110));
  black.push(buildCircle(ax, ay, R * 0.94, 96));
  for (let d = 0; d < 72; d++) {
    const a = (d / 72) * TAU;
    const r0 = d % 6 === 0 ? R * 0.875 : d % 2 === 0 ? R * 0.91 : R * 0.925;
    black.push([[ax + Math.cos(a) * r0, ay + Math.sin(a) * r0], [ax + Math.cos(a) * R, ay + Math.sin(a) * R]]);
  }
  black.push([[ax - R * 1.015, ay], [ax + R * 1.015, ay]]);
  black.push([[ax, ay - R * 1.015], [ax, ay + R * 1.015]]);
  // Left technical legend border & horizontal dividers.
  const lx = px + 52, ly = py + ph * 0.56, lw = pw * 0.275, lh = ph * 0.34;
  black.push([[lx, ly], [lx + lw, ly], [lx + lw, ly + lh], [lx, ly + lh], [lx, ly]]);
  black.push([[lx, ly + lh * 0.56], [lx + lw, ly + lh * 0.56]]);

  // Pen 1: Pale slate-gray declination rings, ecliptic grid, and true diagonal cross-hatching.
  const gray = [];
  for (const frac of [0.26, 0.44, 0.62, 0.78]) gray.push(buildCircle(ax, ay, R * frac, 84));
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * TAU + Math.PI / 12;
    gray.push([[ax + Math.cos(a) * R * 0.26, ay + Math.sin(a) * R * 0.26], [ax + Math.cos(a) * R * 0.94, ay + Math.sin(a) * R * 0.94]]);
  }
  // Parallel hatching strokes inside crescent lunar/shadow arc (pure plotted lines, zero fills!).
  for (let i = -18; i <= 18; i++) {
    const off = i * 7.8;
    const pts = [];
    for (let s = -24; s <= 24; s++) {
      const t = s * 7.5;
      const gx = ax + t * 0.707 - off * 0.707;
      const gy = ay + t * 0.707 + off * 0.707;
      const rMain = Math.hypot(gx - ax, gy - ay);
      const rCut = Math.hypot(gx - (ax - R * 0.24), gy - (ay - R * 0.16));
      if (rMain < R * 0.85 && rCut > R * 0.68) pts.push([gx, gy]);
      else if (pts.length > 1) { gray.push(pts.slice()); pts.length = 0; }
      else pts.length = 0;
    }
    if (pts.length > 1) gray.push(pts);
  }
  // Secondary counter-hatch on lower-right limb for deeper shadow density.
  for (let i = -10; i <= 10; i++) {
    const off = i * 9.5;
    const pts = [];
    for (let s = -18; s <= 18; s++) {
      const t = s * 8.0;
      const gx = ax + t * 0.707 + off * 0.707;
      const gy = ay - t * 0.707 + off * 0.707;
      const rMain = Math.hypot(gx - ax, gy - ay);
      const rCut = Math.hypot(gx - (ax - R * 0.32), gy - (ay - R * 0.22));
      if (rMain < R * 0.84 && rCut > R * 0.80) pts.push([gx, gy]);
      else if (pts.length > 1) { gray.push(pts.slice()); pts.length = 0; }
      else pts.length = 0;
    }
    if (pts.length > 1) gray.push(pts);
  }
  // Upper-left mini ephemeris elevation plot ticks (pure lines).
  const ex = px + 52, ey = py + 150, ew = pw * 0.272, eh = 92;
  for (let g = 0; g <= 4; g++) gray.push([[ex, ey + (g / 4) * eh], [ex + ew, ey + (g / 4) * eh]]);
  for (let g = 0; g <= 6; g++) gray.push([[ex + (g / 6) * ew, ey], [ex + (g / 6) * ew, ey + eh]]);

  // Pen 2: Warm sepia celestial spirograph weaves, inclined orbital ellipses, ephemeris curve.
  const sepia = [];
  sepia.push(buildSpirograph(ax, ay, R * 0.78, R * 0.195, R * 0.30, 1, 320, 0.12));
  sepia.push(buildSpirograph(ax, ay, R * 0.58, R * 0.232, R * 0.34, 2, 300, 0.42));
  for (const tilt of [-0.46, 0.46]) {
    const ell = [];
    const ct = Math.cos(tilt), st = Math.sin(tilt);
    for (let i = 0; i <= 88; i++) {
      const a = (i / 88) * TAU;
      const lx0 = Math.cos(a) * R * 0.86;
      const ly0 = Math.sin(a) * R * 0.37;
      ell.push([ax + lx0 * ct - ly0 * st, ay + lx0 * st + ly0 * ct]);
    }
    sepia.push(ell);
  }
  // Ephemeris harmonic curve in upper-left chart.
  const eph = [];
  for (let i = 0; i <= 64; i++) {
    const f = i / 64;
    const yv = Math.sin(f * TAU * 1.5) * 0.34 + Math.cos(f * TAU * 3.0) * 0.12;
    eph.push([ex + f * ew, ey + eh * (0.5 - yv)]);
  }
  sepia.push(eph);

  // Pen 3: Signature Vermilion Red resonance discovery curve (double-stroked) + target nodes + callout.
  const red = [];
  red.push(buildSpirograph(ax, ay, R * 0.67, R * 0.251, R * 0.36, 3, 280, -0.22));
  red.push(buildSpirograph(ax, ay, R * 0.675, R * 0.251, R * 0.363, 3, 280, -0.215));
  const nodeA = [ax - R * 0.56, ay - R * 0.32];
  const nodeB = [ax + R * 0.48, ay + R * 0.36];
  for (const [nx, ny] of [nodeA, nodeB]) {
    red.push(buildCircle(nx, ny, 14, 32));
    red.push(buildCircle(nx, ny, 21, 36));
    for (let k = -2; k <= 2; k++) {
      red.push([[nx - 8, ny + k * 3.6], [nx + 8, ny + k * 3.6 - 5]]);
    }
  }
  // Callout leader line from perihelion node to left legend block.
  red.push([nodeA, [lx + lw + 26, nodeA[1]], [lx + lw, ly + 26]]);
  red.push([[ex + ew * 0.62, ey + eh * 0.14], [ex + ew * 0.62, ey + eh]]);
  red.push(buildCircle(ex + ew * 0.62, ey + eh * 0.18, 6, 18));

  const data = {
    paper: { px, py, pw, ph, ax, ay, R, lx, ly, lw, lh, ex, ey, ew, eh },
    programs: [measureProgram(black), measureProgram(gray), measureProgram(sepia), measureProgram(red)],
  };
  PROGRAM_CACHE.set(key, data);
  return data;
}

function drawProgramPartial(ctx, prog, progress, strokeStyle, lineWidth, dwellAlpha) {
  const targetLen = prog.total * clamp(progress, 0, 1);
  if (targetLen <= 0.1) return null;
  let rem = targetLen;
  let tip = prog.strokes[0][0];

  ctx.save();
  ctx.strokeStyle = strokeStyle;
  ctx.fillStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.globalCompositeOperation = 'multiply';

  for (let s = 0; s < prog.strokes.length; s++) {
    if (rem <= 0) break;
    const pts = prog.strokes[s];
    const slen = prog.lengths[s];
    // Wet pen-down dwell dot at stroke start.
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], lineWidth * 0.85, 0, TAU);
    ctx.globalAlpha = clamp(dwellAlpha * 0.85, 0, 1);
    ctx.fill();
    ctx.globalAlpha = 1;

    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    if (rem >= slen) {
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
      tip = pts[pts.length - 1];
      rem -= slen;
    } else {
      for (let i = 1; i < pts.length; i++) {
        const dx = pts[i][0] - pts[i - 1][0];
        const dy = pts[i][1] - pts[i - 1][1];
        const seg = Math.hypot(dx, dy);
        if (rem <= seg) {
          const frac = seg > 1e-5 ? rem / seg : 0;
          const nx = pts[i - 1][0] + dx * frac;
          const ny = pts[i - 1][1] + dy * frac;
          ctx.lineTo(nx, ny);
          tip = [nx, ny];
          break;
        }
        ctx.lineTo(pts[i][0], pts[i][1]);
        rem -= seg;
      }
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
  return tip;
}

function drawDeskAndFlatbed(ctx, w, h, paper, state, penColors) {
  // Moody studio tabletop with warm top-left lamp pool & cool slate far corner.
  const bgGrad = ctx.createRadialGradient(w * 0.22, h * 0.14, 40, w * 0.52, h * 0.52, w * 0.86);
  bgGrad.addColorStop(0, '#36332E');
  bgGrad.addColorStop(0.55, '#22242A');
  bgGrad.addColorStop(1, '#14171D');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // Machined anodized flatbed chassis.
  const fx = w * 0.052, fy = h * 0.044, fw = w * 0.896, fh = h * 0.912;
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 26;
  ctx.shadowOffsetY = 10;
  ctx.fillStyle = '#2B2F37';
  ctx.fillRect(fx, fy, fw, fh);
  ctx.restore();

  // Top & bottom brushed aluminum linear guide rails.
  for (const ry of [fy + 6, fy + fh - 26]) {
    const rail = ctx.createLinearGradient(0, ry, 0, ry + 20);
    rail.addColorStop(0, '#787F8A');
    rail.addColorStop(0.35, '#B4BCC6');
    rail.addColorStop(0.7, '#585F69');
    rail.addColorStop(1, '#363B43');
    ctx.fillStyle = rail;
    ctx.fillRect(fx + 10, ry, fw - 20, 20);
  }

  // Left 4-slot magnetic pen dock (shows empty cradle for whichever pen is active!).
  const dockX = fx + 18, dockW = w * 0.052;
  ctx.fillStyle = '#1E2228';
  ctx.fillRect(dockX, fy + 44, dockW, fh - 88);
  ctx.strokeStyle = 'rgba(200,210,224,0.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(dockX, fy + 44, dockW, fh - 88);
  for (let k = 0; k < 4; k++) {
    const sy = fy + 92 + k * 124;
    ctx.fillStyle = '#12151A';
    ctx.fillRect(dockX + 8, sy, dockW - 16, 78);
    ctx.strokeStyle = '#6A717C';
    ctx.strokeRect(dockX + 8, sy, dockW - 16, 78);
    if (state.activePen !== k) {
      // Docked fineliner pen barrel with color cap.
      ctx.fillStyle = '#3B4049';
      ctx.fillRect(dockX + 16, sy + 12, dockW - 32, 54);
      ctx.fillStyle = penColors[k];
      ctx.fillRect(dockX + 15, sy + 8, dockW - 30, 18);
      ctx.fillStyle = '#D2B06A';
      ctx.fillRect(dockX + 18, sy + 64, dockW - 36, 7);
    } else {
      // Empty brass dock clips.
      ctx.fillStyle = 'rgba(210,176,106,0.45)';
      ctx.fillRect(dockX + 12, sy + 32, dockW - 24, 4);
    }
  }

  // Warm archival cotton paper sheet with subtle fiber texture.
  const { px, py, pw, ph } = paper;
  const warmth = state.paperWarmth;
  const pr = Math.round(lerp(240, 248, warmth));
  const pg = Math.round(lerp(238, 240, warmth));
  const pb = Math.round(lerp(234, 224, warmth));
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetX = 4;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = `rgb(${pr},${pg},${pb})`;
  ctx.fillRect(px, py, pw, ph);
  ctx.restore();

  // Deterministic lightweight paper fiber tooth lines.
  const toothKey = `${w}x${h}`;
  let fibers = PAPER_CACHE.get(toothKey);
  if (!fibers) {
    fibers = [];
    for (let i = 0; i < 160; i++) {
      const fx0 = px + ((i * 73) % 997) / 997 * pw;
      const fy0 = py + ((i * 211) % 991) / 991 * ph;
      const g = paperGrain(fx0 * 0.08, fy0 * 0.08, { seed: 41 });
      fibers.push([fx0, fy0, 14 + Math.abs(g) * 28, g > 0 ? 0.045 : 0.03]);
    }
    PAPER_CACHE.set(toothKey, fibers);
  }
  ctx.save();
  ctx.strokeStyle = '#9C8E78';
  ctx.lineWidth = 0.7;
  for (const [x0, y0, len, a] of fibers) {
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x0 + len, y0 + 0.8);
    ctx.stroke();
  }
  ctx.restore();

  // 4 brass spring corner clamps pinning the archival sheet.
  ctx.fillStyle = '#C9A762';
  ctx.strokeStyle = '#574523';
  ctx.lineWidth = 1.2;
  for (const [cx, cy] of [[px - 4, py - 4], [px + pw - 22, py - 4], [px - 4, py + ph - 14], [px + pw - 22, py + ph - 14]]) {
    ctx.fillRect(cx, cy, 26, 18);
    ctx.strokeRect(cx, cy, 26, 18);
  }
}

function drawPlottedTypography(ctx, paper, state, penColors) {
  const { px, py, pw, ax, ay, R, lx, ly, lw, lh } = paper;
  // Cardinal celestial degree numerals plotted around astrolabe perimeter once black dial finishes.
  if (state.blackP > 0.72) {
    ctx.save();
    ctx.fillStyle = '#2B2F36';
    ctx.font = '500 11px "Barlow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('000°', ax, ay - R - 16);
    ctx.fillText('180°', ax, ay + R + 16);
    ctx.fillText('090°', ax + R + 25, ay);
    ctx.fillText('270°', ax - R - 25, ay);
    ctx.restore();
  }
  // Upper-left machine telemetry header (plotted reveal in Act 1, clear of corner registration cross).
  const headP = smoothstep(0.08, 0.72, state.t);
  if (headP > 0.02) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(px + 52, py + 44, pw * 0.30 * headP, 96);
    ctx.clip();
    ctx.fillStyle = '#23262C';
    ctx.font = '500 13px "Barlow", sans-serif';
    ctx.fillText('PLATE 04 // FLATBED ASTROLABE', px + 54, py + 60);
    ctx.font = '700 22px "NotoSansSC", sans-serif';
    ctx.fillText('天球赤道绘测记录', px + 54, py + 88);
    ctx.fillStyle = '#6B543D';
    ctx.font = '500 13px "Barlow", "NotoSansSC", sans-serif';
    const penTag = ['PEN #01 碳黑', 'PEN #02 淡灰', 'PEN #03 棕褐', 'PEN #04 朱红'][state.activePen] ?? 'PEN #04';
    ctx.fillText(`${penTag}  ·  V=${String(state.kinematicsMmPerSec).padStart(3, '0')} mm/s  ·  ACT 0${state.act}`, px + 54, py + 114);
    ctx.restore();
  }

  // Lower-left archival title block inside plotted black border (Act 3 crisp reveal).
  if (state.titleReveal > 0.02) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(lx + 4, ly + 4, (lw - 8) * state.titleReveal, lh - 8);
    ctx.clip();
    ctx.fillStyle = '#1E2026';
    ctx.font = '700 38px "NotoSansSC", sans-serif';
    ctx.fillText('浑天星轨', lx + 16, ly + 52);
    ctx.fillStyle = '#6B4224';
    ctx.font = '500 18px "NotoSansSC", sans-serif';
    ctx.fillText('机械臂精密绘测', lx + 16, ly + 86);

    ctx.fillStyle = '#3B4048';
    ctx.font = '500 11.5px "Barlow", sans-serif';
    ctx.fillText('RESONANCE 5:3  ·  TRAPEZOID KINEMATICS', lx + 16, ly + lh * 0.56 + 24);

    // 4-pen plotted ink legend swatches.
    const names = ['框线', '排线', '星轨', '共振'];
    for (let k = 0; k < 4; k++) {
      const sx = lx + 16 + k * 60;
      const sy = ly + lh * 0.56 + 48;
      ctx.strokeStyle = penColors[k];
      ctx.lineWidth = k === 3 ? 2.6 : 1.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + 15, sy);
      ctx.stroke();
      ctx.fillStyle = '#2B2E35';
      ctx.font = '500 12px "NotoSansSC", sans-serif';
      ctx.fillText(names[k], sx + 19, sy + 4);
    }
    ctx.restore();
  }
}

function drawGantryAndCarriage(ctx, w, h, paper, tipPos, state, penColors) {
  const fy = h * 0.044, fh = h * 0.912;
  const dockTarget = [w * 0.092, fy + 92 + state.activePen * 124 + 38];
  const parkTarget = [paper.px + paper.pw - 18, paper.py + 72];

  let gx = tipPos[0], gy = tipPos[1];
  if (state.t >= 5.45 && state.t < 5.95) {
    const s = state.swapP < 0.5 ? state.swapP * 2 : (1 - state.swapP) * 2;
    gx = lerp(tipPos[0], dockTarget[0], s);
    gy = lerp(tipPos[1], dockTarget[1], s);
  } else if (state.parkP > 0) {
    gx = lerp(tipPos[0], parkTarget[0], state.parkP);
    gy = lerp(tipPos[1], parkTarget[1], state.parkP);
  }

  // Gantry cast shadow onto paper (offset toward bottom-right from top-left desk lamp).
  ctx.save();
  ctx.fillStyle = 'rgba(26, 22, 18, 0.17)';
  ctx.fillRect(gx + 10, fy + 26, 24, fh - 52);

  // Moving vertical aluminum X-gantry beam.
  const beamGrad = ctx.createLinearGradient(gx - 12, 0, gx + 14, 0);
  beamGrad.addColorStop(0, '#5E6670');
  beamGrad.addColorStop(0.35, '#D4DCE5');
  beamGrad.addColorStop(0.7, '#7D8692');
  beamGrad.addColorStop(1, '#3D434C');
  ctx.fillStyle = beamGrad;
  ctx.fillRect(gx - 10, fy + 10, 22, fh - 20);

  // Twin chrome cylindrical linear shafts on gantry.
  ctx.fillStyle = '#E8EEF4';
  ctx.fillRect(gx - 5, fy + 26, 3, fh - 52);
  ctx.fillRect(gx + 5, fy + 26, 3, fh - 52);

  // Flexible matte-black stepper ribbon drag chain.
  ctx.strokeStyle = '#1B1E23';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(w * 0.064, fy + 26);
  ctx.quadraticCurveTo(gx * 0.55, fy + 16, gx, fy + 26);
  ctx.stroke();

  // Brass & charcoal Z-axis pen carriage riding along gantry at (gx, gy).
  const liftPx = state.penLift * 7;
  // Pen-tip contact shadow tightens when penDown, offsets when lifted.
  ctx.fillStyle = `rgba(20, 18, 16, ${lerp(0.36, 0.14, state.penLift)})`;
  ctx.beginPath();
  ctx.ellipse(gx + 6 + liftPx * 1.1, gy + 5 + liftPx * 0.9, 10 + liftPx * 0.5, 6 + liftPx * 0.3, 0.25, 0, TAU);
  ctx.fill();

  // Carriage housing.
  ctx.fillStyle = '#2A2E35';
  ctx.fillRect(gx - 20, gy - 26, 40, 52);
  ctx.strokeStyle = '#9AA3AE';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(gx - 20, gy - 26, 40, 52);

  // Brass solenoid clamp & active color-coded pen barrel.
  ctx.fillStyle = '#CCA861';
  ctx.fillRect(gx - 12, gy - 14 - liftPx * 0.5, 24, 28);
  ctx.fillStyle = penColors[state.activePen] ?? '#C83424';
  ctx.beginPath();
  ctx.arc(gx, gy - liftPx * 0.7, 9, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = '#181A1F';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Bright metallic pen nib center + tiny amber status LED.
  ctx.fillStyle = '#F5F2EA';
  ctx.beginPath();
  ctx.arc(gx, gy - liftPx * 0.7, 2.6, 0, TAU);
  ctx.fill();
  ctx.fillStyle = state.penLift < 0.2 ? '#42E695' : '#F2A93B';
  ctx.beginPath();
  ctx.arc(gx + 13, gy - 19, 2.5, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Subtle warm top-left desk lamp optical falloff across entire tabletop.
  const lamp = ctx.createRadialGradient(w * 0.18, h * 0.12, 30, w * 0.35, h * 0.35, w * 0.85);
  lamp.addColorStop(0, `rgba(255, 226, 178, ${(0.11 * state.lampPulse).toFixed(3)})`);
  lamp.addColorStop(0.55, 'rgba(255, 220, 170, 0.02)');
  lamp.addColorStop(1, 'rgba(10, 16, 28, 0.24)');
  ctx.fillStyle = lamp;
  ctx.fillRect(0, 0, w, h);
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
        const warm = resolved.paperWarmth;
        const paperRgb = [
          Math.round(lerp(238, 248, warm)),
          Math.round(lerp(236, 240, warm)),
          Math.round(lerp(232, 222, warm)),
        ];
        const accRgb = parseHexColor(resolved.accentInk, [200, 52, 36]);
        const edges = applySobelInkEdges(rgba, [w, h], {
          threshold: lerp(0.22, 0.08, resolved.inkDensity),
          ink: [28, 30, 36],
          paper: paperRgb,
          strength: resolved.inkDensity,
        });
        const grained = applyPaperGrainVignette(edges, [w, h], {
          grain: 0.045,
          fiber: 0.055,
          vignette: 0.18,
          warmth: warm * 0.06,
          seed: 31,
          frame,
          lockToPaper: true,
        });
        // Add moving plotter carriage hairline & accent ink highlight on active scan column.
        const beamX = Math.round(styleState.gantryProgress * (w - 1));
        for (let y = 0; y < h; y++) {
          const i = (y * w + beamX) * 4;
          grained[i] = Math.round(lerp(grained[i], accRgb[0], 0.45));
          grained[i + 1] = Math.round(lerp(grained[i + 1], accRgb[1], 0.45));
          grained[i + 2] = Math.round(lerp(grained[i + 2], accRgb[2], 0.45));
        }
        return grained;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const { paper, programs } = getStrokePrograms(w, h);
        const penColors = ['#1E2026', '#6D747E', '#744624', state.accentInk || resolved.accentInk];

        drawDeskAndFlatbed(ctx2d, w, h, paper, state, penColors);

        const inkAlpha = clamp(state.inkDensity, 0.4, 1);
        const tip0 = drawProgramPartial(ctx2d, programs[0], state.blackP, penColors[0], 1.55, inkAlpha);
        const tip1 = drawProgramPartial(ctx2d, programs[1], state.grayP, penColors[1], 1.05, inkAlpha * 0.72);
        const tip2 = drawProgramPartial(ctx2d, programs[2], state.sepiaP, penColors[2], 1.50, inkAlpha * 0.95);
        const tip3 = drawProgramPartial(ctx2d, programs[3], state.redP, penColors[3], 2.05, inkAlpha);

        drawPlottedTypography(ctx2d, paper, state, penColors);

        const tips = [tip0, tip1, tip2, tip3];
        const tipPos = tips[state.activePen] ?? tip3 ?? tip2 ?? tip1 ?? tip0 ?? [paper.ax, paper.ay];
        drawGantryAndCarriage(ctx2d, w, h, paper, tipPos, state, penColors);
      },
    },
    dispose() {},
  };
}
