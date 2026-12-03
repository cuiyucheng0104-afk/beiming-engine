import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

const COLORS = {
  ground: '#F1EFE9',
  chassisLit: '#D4D8DD',
  chassisShade: '#B4BBC4',
  chassisInk: '#4A515C',
  thermalLit: '#EC7A38',
  thermalShade: '#D64F24',
  thermalInk: '#782610',
  electricLit: '#429AE0',
  electricShade: '#266BAE',
  electricInk: '#12365A',
  coolingLit: '#3CB295',
  coolingShade: '#1F876F',
  coolingInk: '#0E4438',
};

function mixHex(a, b, t) {
  const c = mixRgb(parseHexColor(a), parseHexColor(b), t);
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Build an involute-style spur gear path (crisp flat-topped teeth, zero bevels). */
function traceInvoluteGear(ctx, cx, cy, teeth, pitchR, rot) {
  const addendum = pitchR / teeth * 0.95;
  const dedendum = pitchR / teeth * 1.18;
  const outerR = pitchR + addendum;
  const rootR = Math.max(8, pitchR - dedendum);
  const step = TAU / teeth;

  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = rot + i * step;
    const a1 = a0 + step * 0.16;
    const a2 = a0 + step * 0.28;
    const a3 = a0 + step * 0.50;
    const a4 = a0 + step * 0.62;
    const a5 = a0 + step * 0.84;
    const pts = [
      [cx + Math.cos(a0) * rootR, cy + Math.sin(a0) * rootR],
      [cx + Math.cos(a1) * rootR, cy + Math.sin(a1) * rootR],
      [cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR],
      [cx + Math.cos(a3) * outerR, cy + Math.sin(a3) * outerR],
      [cx + Math.cos(a4) * rootR, cy + Math.sin(a4) * rootR],
      [cx + Math.cos(a5) * rootR, cy + Math.sin(a5) * rootR],
    ];
    if (i === 0) ctx.moveTo(pts[0][0], pts[0][1]);
    else ctx.lineTo(pts[0][0], pts[0][1]);
    for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
  }
  ctx.closePath();
}

function drawGearAssembly(ctx, cx, cy, teeth, pitchR, rot, litHex, shadeHex, inkHex, spokes = 5) {
  ctx.save();
  // Extruded rear rim (2-tone toon depth without glossy specular).
  ctx.translate(6, 7);
  traceInvoluteGear(ctx, cx, cy, teeth, pitchR, rot);
  ctx.fillStyle = shadeHex;
  ctx.fill();
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = 2.0;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();

  // Front face of gear.
  ctx.save();
  traceInvoluteGear(ctx, cx, cy, teeth, pitchR, rot);
  ctx.fillStyle = litHex;
  ctx.fill();
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = 2.1;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Recessed web ring + cutout spokes.
  const webR = pitchR * 0.68;
  ctx.beginPath();
  ctx.arc(cx, cy, webR, 0, TAU);
  ctx.fillStyle = shadeHex;
  ctx.fill();
  ctx.stroke();

  // Spoke windows (light studio ground peek-through for authentic mechanical skeleton).
  const holeR = pitchR * 0.16;
  const holeDist = pitchR * 0.43;
  ctx.fillStyle = '#E6E3DC';
  for (let s = 0; s < spokes; s++) {
    const a = rot + (s / spokes) * TAU;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * holeDist, cy + Math.sin(a) * holeDist, holeR, 0, TAU);
    ctx.fill();
    ctx.stroke();
  }

  // Center shaft hub + keyway.
  ctx.beginPath();
  ctx.arc(cx, cy, pitchR * 0.21, 0, TAU);
  ctx.fillStyle = litHex;
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, pitchR * 0.08, 0, TAU);
  ctx.fillStyle = inkHex;
  ctx.fill();
  ctx.restore();
}

function drawFlowPipe(ctx, pts, pipeW, litHex, shadeHex, inkHex, flowPhase, active) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Outer self-colored ink casing.
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = pipeW + 4.5;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();

  // Shaded body.
  ctx.strokeStyle = shadeHex;
  ctx.lineWidth = pipeW;
  ctx.stroke();

  // Upper lit band (flat toon split, zero specular).
  ctx.strokeStyle = litHex;
  ctx.lineWidth = pipeW * 0.46;
  ctx.stroke();

  // Animated directional flow chevrons along pipe segments.
  if (active > 0.15) {
    ctx.strokeStyle = '#FFFDF7';
    ctx.lineWidth = 2.0;
    ctx.globalAlpha = clamp(active * 0.92, 0, 1);
    for (let s = 0; s < pts.length - 1; s++) {
      const x0 = pts[s][0], y0 = pts[s][1];
      const x1 = pts[s + 1][0], y1 = pts[s + 1][1];
      const len = Math.hypot(x1 - x0, y1 - y0);
      if (len < 24) continue;
      const ux = (x1 - x0) / len;
      const uy = (y1 - y0) / len;
      const nx = -uy;
      const ny = ux;
      const count = Math.max(1, Math.floor(len / 44));
      for (let k = 0; k < count; k++) {
        const f = ((k + flowPhase) / count) % 1;
        const px = x0 + (x1 - x0) * f;
        const py = y0 + (y1 - y0) * f;
        ctx.beginPath();
        ctx.moveTo(px - ux * 6 + nx * 4.5, py - uy * 6 + ny * 4.5);
        ctx.lineTo(px + ux * 3, py + uy * 3);
        ctx.lineTo(px - ux * 6 - nx * 4.5, py - uy * 6 - ny * 4.5);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

function drawPistonCylinder(ctx, cx, baseY, crankX, crankY, phase, litHex, shadeHex, inkHex) {
  ctx.save();
  const crankR = 28;
  const pinX = crankX + Math.cos(phase) * crankR;
  const pinY = crankY + Math.sin(phase) * crankR;
  const pistonY = baseY - 126 + Math.sin(phase) * 26;

  // Cylinder bore cutout wall.
  ctx.fillStyle = '#E4E2DC';
  ctx.strokeStyle = COLORS.chassisInk;
  ctx.lineWidth = 2.2;
  ctx.fillRect(cx - 32, baseY - 190, 64, 118);
  ctx.strokeRect(cx - 32, baseY - 190, 64, 118);

  // Combustion chamber pulse glow at top dead center.
  const fire = clamp((-Math.sin(phase) - 0.55) / 0.45, 0, 1);
  if (fire > 0.05) {
    ctx.fillStyle = `rgba(240, 138, 60, ${(fire * 0.55).toFixed(3)})`;
    ctx.fillRect(cx - 29, baseY - 187, 58, Math.max(8, pistonY - (baseY - 187)));
  }

  // Connecting rod.
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(pinX, pinY);
  ctx.lineTo(cx, pistonY + 18);
  ctx.stroke();
  ctx.strokeStyle = shadeHex;
  ctx.lineWidth = 5.5;
  ctx.stroke();

  // Piston crown with compression rings.
  ctx.fillStyle = litHex;
  ctx.strokeStyle = inkHex;
  ctx.lineWidth = 2.1;
  ctx.fillRect(cx - 28, pistonY - 10, 56, 36);
  ctx.strokeRect(cx - 28, pistonY - 10, 56, 36);
  ctx.beginPath();
  ctx.moveTo(cx - 28, pistonY - 2);
  ctx.lineTo(cx + 28, pistonY - 2);
  ctx.moveTo(cx - 28, pistonY + 5);
  ctx.lineTo(cx + 28, pistonY + 5);
  ctx.stroke();

  // Wrist pin & crank pin.
  ctx.fillStyle = inkHex;
  ctx.beginPath();
  ctx.arc(cx, pistonY + 16, 4.5, 0, TAU);
  ctx.arc(pinX, pinY, 5.2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawStudioGround(ctx, w, h) {
  const bg = ctx.createRadialGradient(w * 0.38, h * 0.42, 60, w * 0.5, h * 0.5, w * 0.72);
  bg.addColorStop(0, '#F7F5F0');
  bg.addColorStop(1, '#E6E4DD');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural drafting border & hairline grid.
  ctx.save();
  ctx.strokeStyle = 'rgba(74, 81, 92, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 48; x < w; x += 48) {
    ctx.beginPath();
    ctx.moveTo(x, 24);
    ctx.lineTo(x, h - 24);
    ctx.stroke();
  }
  for (let y = 48; y < h; y += 48) {
    ctx.beginPath();
    ctx.moveTo(24, y);
    ctx.lineTo(w - 24, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(74, 81, 92, 0.35)';
  ctx.lineWidth = 1.4;
  ctx.strokeRect(24, 24, w - 48, h - 48);
  ctx.restore();
}

function drawChassisCutaway(ctx, cx, cy, openFrac) {
  ctx.save();
  // Soft contact shadow directly under housing baseplate.
  ctx.fillStyle = 'rgba(42, 48, 58, 0.11)';
  ctx.beginPath();
  ctx.ellipse(cx + 28, cy + 196, 375, 22, 0, 0, TAU);
  ctx.fill();

  // Main rear cutaway structural housing block.
  const hx = cx - 355;
  const hy = cy - 175;
  const hw = 740;
  const hh = 345;
  ctx.fillStyle = COLORS.chassisLit;
  ctx.strokeStyle = COLORS.chassisInk;
  ctx.lineWidth = 2.4;
  ctx.fillRect(hx, hy, hw, hh);
  ctx.strokeRect(hx, hy, hw, hh);

  // Inner dark recessed chamber showing mechanical depth.
  ctx.fillStyle = '#E8E6E0';
  ctx.fillRect(hx + 24, hy + 24, hw - 48, hh - 48);
  ctx.strokeRect(hx + 24, hy + 24, hw - 48, hh - 48);

  // World-space 45-degree cutaway cross-section hatching on the thick housing rim!
  ctx.save();
  ctx.beginPath();
  ctx.rect(hx, hy, hw, 24);
  ctx.rect(hx, hy + hh - 24, hw, 24);
  ctx.rect(hx, hy, 24, hh);
  ctx.rect(hx + hw - 24, hy, 24, hh);
  ctx.clip();
  ctx.strokeStyle = 'rgba(74, 81, 92, 0.34)';
  ctx.lineWidth = 1.2;
  for (let d = -hh; d < hw + hh; d += 12) {
    ctx.beginPath();
    ctx.moveTo(hx + d, hy);
    ctx.lineTo(hx + d - hh, hy + hh);
    ctx.stroke();
  }
  ctx.restore();

  // Sliding front inspection cover panel peeling away cleanly to the left as cutaway opens.
  if (openFrac < 0.96) {
    const coverW = hw * (1 - openFrac * 0.86);
    ctx.fillStyle = COLORS.chassisShade;
    ctx.strokeStyle = COLORS.chassisInk;
    ctx.lineWidth = 2.4;
    ctx.fillRect(hx, hy, coverW, hh);
    ctx.strokeRect(hx, hy, coverW, hh);
    // Inspection bolts on cover.
    ctx.fillStyle = COLORS.chassisInk;
    for (const by of [hy + 22, hy + hh - 22]) {
      ctx.beginPath();
      ctx.arc(hx + 20, by, 4, 0, TAU);
      if (coverW > 50) ctx.arc(hx + coverW - 20, by, 4, 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawLegendAndTypography(ctx, w, h, state) {
  // Top-left header (clean engineering title strip, zero overlap with cutaway).
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#4A515C';
  ctx.font = '600 13px "Barlow", sans-serif';
  ctx.fillText('PLATE 02  ·  HYBRID POWERTRAIN SYSTEM-CODED CUTAWAY', 52, 42);
  ctx.fillStyle = '#242930';
  ctx.font = '700 28px "NotoSansSC", sans-serif';
  ctx.fillText('混动总成 · 三系分色传动', 52, 64);

  // Slow-mo indicator badge when active in Act 2.
  if (state.isSlowMo) {
    ctx.fillStyle = '#D64F24';
    ctx.fillRect(52, 108, 224, 26);
    ctx.fillStyle = '#FFFDF7';
    ctx.font = '700 13px "Barlow", sans-serif';
    ctx.fillText('0.35x SLOW-MO MESH CHECK', 64, 114);
  }

  // Dedicated right-side Subsystem Legend column (x = 964..1224, zero overlap with mechanism).
  const lx = 964;
  const ly = 136;
  const lw = 262;
  ctx.fillStyle = '#FAF8F3';
  ctx.strokeStyle = '#9AA2AD';
  ctx.lineWidth = 1.6;
  ctx.fillRect(lx, ly, lw, 412);
  ctx.strokeRect(lx, ly, lw, 412);

  ctx.fillStyle = '#2B313B';
  ctx.font = '700 14px "Barlow", "NotoSansSC", sans-serif';
  ctx.fillText('SUBSYSTEM CODING  /  子系统图例', lx + 16, ly + 18);
  ctx.strokeStyle = '#CBD0D6';
  ctx.beginPath();
  ctx.moveTo(lx + 16, ly + 44);
  ctx.lineTo(lx + lw - 16, ly + 44);
  ctx.stroke();

  const items = [
    {
      name: '热力驱动 · THERMAL',
      desc: '双缸活塞 / 16齿主动轮',
      lit: COLORS.thermalLit,
      ink: COLORS.thermalInk,
      active: state.thermalLit,
    },
    {
      name: '电驱母线 · ELECTRIC',
      desc: '永磁转子 / 24齿行星轮',
      lit: COLORS.electricLit,
      ink: COLORS.electricInk,
      active: state.electricLit,
    },
    {
      name: '液冷循环 · COOLING',
      desc: '泵叶轮 / 12齿散热回路',
      lit: COLORS.coolingLit,
      ink: COLORS.coolingInk,
      active: state.coolingLit,
    },
    {
      name: '结构壳体 · CHASSIS',
      desc: '中性剖壳 / 45°剖面线',
      lit: COLORS.chassisLit,
      ink: COLORS.chassisInk,
      active: 1,
    },
  ];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const iy = ly + 62 + i * 68;
    const swColor = mixHex(COLORS.chassisLit, it.lit, it.active);
    ctx.fillStyle = swColor;
    ctx.strokeStyle = it.ink;
    ctx.lineWidth = 2;
    ctx.fillRect(lx + 16, iy, 22, 42);
    ctx.strokeRect(lx + 16, iy, 22, 42);

    ctx.fillStyle = '#232830';
    ctx.font = '700 15px "NotoSansSC", "Barlow", sans-serif';
    ctx.fillText(it.name, lx + 50, iy + 2);
    ctx.fillStyle = '#5B6470';
    ctx.font = '500 13px "NotoSansSC", sans-serif';
    ctx.fillText(it.desc, lx + 50, iy + 24);
  }

  // Live telemetry box at bottom of right panel.
  const ty = ly + 338;
  ctx.strokeStyle = '#CBD0D6';
  ctx.beginPath();
  ctx.moveTo(lx + 16, ty);
  ctx.lineTo(lx + lw - 16, ty);
  ctx.stroke();
  ctx.fillStyle = '#4A515C';
  ctx.font = '600 12px "Barlow", sans-serif';
  ctx.fillText('GEAR RATIO  16 : 24 : 12', lx + 16, ty + 14);
  ctx.fillStyle = '#20252C';
  ctx.font = '700 22px "Barlow", sans-serif';
  ctx.fillText(`${String(state.effectiveRpm).padStart(3, '0')} RPM`, lx + 16, ty + 34);
  ctx.fillStyle = state.isSlowMo ? '#D64F24' : '#1F876F';
  ctx.font = '700 14px "Barlow", sans-serif';
  ctx.fillText(`${state.speedMult.toFixed(2)}x CLK`, lx + 148, ty + 40);

  // Bottom-left settled hero title plaque (Act 3).
  if (state.titleReveal > 0.02) {
    ctx.globalAlpha = state.titleReveal;
    ctx.fillStyle = '#242930';
    ctx.font = '700 32px "NotoSansSC", sans-serif';
    ctx.fillText('混动总成', 52, h - 104);
    ctx.fillStyle = '#58616D';
    ctx.font = '500 15px "Barlow", "NotoSansSC", sans-serif';
    ctx.fillText('SYSTEM-CODED POWERTRAIN  ·  24 FPS MASTER CLOCK', 52, h - 62);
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
        const lum = new Float32Array(w * h);
        for (let p = 0, i = 0; p < lum.length; p++, i += 4) {
          lum[p] = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        }
        const out = new Uint8ClampedArray(rgba.length);
        const cx = w * 0.38;
        const cy = h * 0.52;
        const maxR = Math.hypot(w, h) * 0.62;
        const waveR = styleState.waveRadius * maxR;
        const inkMix = resolved.inkMix;

        for (let y = 0; y < h; y++) {
          const y0 = Math.max(0, y - 1) * w;
          const y1 = y * w;
          const y2 = Math.min(h - 1, y + 1) * w;
          for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - 1);
            const x2 = Math.min(w - 1, x + 1);
            const gx = -lum[y0 + x0] + lum[y0 + x2] - 2 * lum[y1 + x0] + 2 * lum[y1 + x2] - lum[y2 + x0] + lum[y2 + x2];
            const gy = -lum[y0 + x0] - 2 * lum[y0 + x] - lum[y0 + x2] + lum[y2 + x0] + 2 * lum[y2 + x] + lum[y2 + x2];
            const edge = clamp((Math.hypot(gx, gy) - 0.14) / 0.55, 0, 1);

            const i = (y1 + x) * 4;
            const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
            // 2-tone flat toon quantization.
            const q = lum[y1 + x] > 0.52 ? 1.04 : 0.80;
            let tr = clamp(Math.round(r * q), 0, 255);
            let tg = clamp(Math.round(g * q), 0, 255);
            let tb = clamp(Math.round(b * q), 0, 255);

            // Spherical wavefront system-color tint outside/inside wave.
            const dist = Math.hypot(x - cx, y - cy);
            if (dist > waveR) {
              const gray = Math.round(lum[y1 + x] * 215 + 24);
              tr = gray; tg = gray; tb = gray;
            } else if (Math.abs(dist - waveR) < 3.5) {
              tr = 236; tg = 122; tb = 56;
            }

            // Self-colored darkened ink outline (NOT pure black).
            const inkR = Math.round(tr * (1 - inkMix) + 22 * inkMix * 0.45);
            const inkG = Math.round(tg * (1 - inkMix) + 24 * inkMix * 0.45);
            const inkB = Math.round(tb * (1 - inkMix) + 30 * inkMix * 0.45);

            out[i] = Math.round(lerp(tr, inkR, edge));
            out[i + 1] = Math.round(lerp(tg, inkG, edge));
            out[i + 2] = Math.round(lerp(tb, inkB, edge));
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const mechCx = 468;
        const mechCy = 376;

        drawStudioGround(ctx2d, w, h);
        drawChassisCutaway(ctx2d, mechCx, mechCy, state.cutawayOpen);

        // Interpolated subsystem colors driven by spherical wavefront.
        const thLit = mixHex(COLORS.chassisLit, COLORS.thermalLit, state.thermalLit);
        const thShade = mixHex(COLORS.chassisShade, COLORS.thermalShade, state.thermalLit);
        const thInk = mixHex(COLORS.chassisInk, COLORS.thermalInk, state.thermalLit);

        const elLit = mixHex(COLORS.chassisLit, COLORS.electricLit, state.electricLit);
        const elShade = mixHex(COLORS.chassisShade, COLORS.electricShade, state.electricLit);
        const elInk = mixHex(COLORS.chassisInk, COLORS.electricInk, state.electricLit);

        const coLit = mixHex(COLORS.chassisLit, COLORS.coolingLit, state.coolingLit);
        const coShade = mixHex(COLORS.chassisShade, COLORS.coolingShade, state.coolingLit);
        const coInk = mixHex(COLORS.chassisInk, COLORS.coolingInk, state.coolingLit);

        // Gear centers calculated from exact pitch radii so teeth mesh cleanly:
        // R1 (16T) = 72, R2 (24T) = 108 -> dist = 180
        // R2 (24T) = 108, R3 (12T) = 54 -> dist = 162
        const g1X = mechCx - 165;
        const g1Y = mechCy + 42;
        const g2X = g1X + 180;
        const g2Y = g1Y;
        const g3X = g2X + 148;
        const g3Y = g2Y - 66;

        // Cooling hydraulic loop pipes behind gears.
        drawFlowPipe(
          ctx2d,
          [[g3X, g3Y - 56], [g3X, mechCy - 122], [g1X - 96, mechCy - 122], [g1X - 96, g1Y + 82], [g3X, g1Y + 82], [g3X, g3Y + 46]],
          13,
          coLit,
          coShade,
          coInk,
          state.flowPhase,
          state.coolingLit,
        );

        // Electric busbar conduit from stator ring to upper right battery bus terminal.
        drawFlowPipe(
          ctx2d,
          [[g2X, g2Y - 108], [g2X, mechCy - 140], [g3X + 92, mechCy - 140], [g3X + 92, mechCy - 30]],
          14,
          elLit,
          elShade,
          elInk,
          (state.flowPhase + 0.35) % 1,
          state.electricLit,
        );

        // Thermal twin reciprocating pistons driving primary crankshaft gear.
        drawPistonCylinder(ctx2d, g1X - 38, g1Y + 12, g1X, g1Y, state.pistonPhaseA, thLit, thShade, thInk);
        drawPistonCylinder(ctx2d, g1X + 38, g1Y + 12, g1X, g1Y, state.pistonPhaseB, thLit, thShade, thInk);

        // 3 meshed involute gears.
        drawGearAssembly(ctx2d, g1X, g1Y, 16, 72, state.gearThermalRad, thLit, thShade, thInk, 4);
        drawGearAssembly(ctx2d, g2X, g2Y, 24, 108, state.gearElectricRad, elLit, elShade, elInk, 6);
        drawGearAssembly(ctx2d, g3X, g3Y, 12, 54, state.gearCoolingRad, coLit, coShade, coInk, 3);

        // Spherical wavefront ring visual pulse during Act 1-2 coloring transition.
        if (state.waveRadius > 0.05 && state.waveRadius < 0.82) {
          ctx2d.save();
          ctx2d.strokeStyle = 'rgba(236, 122, 56, 0.45)';
          ctx2d.lineWidth = 3;
          ctx2d.setLineDash([8, 6]);
          ctx2d.beginPath();
          ctx2d.arc(g1X, g1Y, state.waveRadius * 480, 0, TAU);
          ctx2d.stroke();
          ctx2d.restore();
        }

        // Slow-mo mesh contact inspection reticle at pitch point between Gear 1 and Gear 2.
        if (state.isSlowMo) {
          const mx = g1X + 72;
          const my = g1Y;
          ctx2d.save();
          ctx2d.strokeStyle = '#D64F24';
          ctx2d.lineWidth = 2.2;
          ctx2d.beginPath();
          ctx2d.arc(mx, my, 24, 0, TAU);
          ctx2d.stroke();
          ctx2d.beginPath();
          ctx2d.moveTo(mx - 32, my);
          ctx2d.lineTo(mx - 14, my);
          ctx2d.moveTo(mx + 14, my);
          ctx2d.lineTo(mx + 32, my);
          ctx2d.stroke();
          ctx2d.restore();
        }

        drawLegendAndTypography(ctx2d, w, h, state);
      },
    },
    dispose() {},
  };
}
