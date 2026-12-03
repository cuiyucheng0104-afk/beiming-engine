import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, applyPosterizePalette, applyRgbMisprint, parseHexColor } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

const INK = '#191E28';
const PAPER = '#F5F1E6';
const VOID_BG = '#1F2838';
const ROOM_BG = '#FBF8F0';
const SHELL_WALL = '#D7CFC0';
const HARD_SHADOW = 'rgba(25, 30, 40, 0.22)';

/** Draw a flat color-filled rect with print misregistration offset + locked black ink outline. */
function drawPrintRect(ctx, x, y, w, h, fill, misOff, lineW = 2.2) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.fillRect(x + misOff, y + misOff * 0.75, w, h);
  ctx.strokeStyle = INK;
  ctx.lineWidth = lineW;
  ctx.lineJoin = 'round';
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

/** Draw an industrial pipe with outer ink border, spot-color fill, top-left highlight strip, and flanges. */
function drawIndustrialPipe(ctx, pts, pipeW, color, misOff, flowPhase) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Misregistered spot-color fill layer.
  ctx.save();
  ctx.translate(misOff, misOff * 0.7);
  ctx.strokeStyle = color;
  ctx.lineWidth = pipeW;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();

  // Outer black ink pipe casing (drawn as wider stroke behind or double-edge stroke).
  ctx.strokeStyle = INK;
  ctx.lineWidth = pipeW + 4.4;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();

  // Inner spot-color fill.
  ctx.strokeStyle = color;
  ctx.lineWidth = pipeW - 0.5;
  ctx.stroke();

  // Crisp flat top-left inner highlight strip (zero gradient).
  ctx.strokeStyle = 'rgba(255, 253, 245, 0.45)';
  ctx.lineWidth = Math.max(2, pipeW * 0.24);
  ctx.save();
  ctx.translate(-1.8, -1.8);
  ctx.stroke();
  ctx.restore();

  // Moving flow beads along segments.
  ctx.fillStyle = '#FFFDF6';
  for (let s = 0; s < pts.length - 1; s++) {
    const x0 = pts[s][0], y0 = pts[s][1];
    const x1 = pts[s + 1][0], y1 = pts[s + 1][1];
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 30) continue;
    const count = Math.max(1, Math.floor(len / 52));
    for (let k = 0; k < count; k++) {
      const f = ((k + flowPhase) / count) % 1;
      ctx.beginPath();
      ctx.arc(lerp(x0, x1, f), lerp(y0, y1, f), 2.5, 0, TAU);
      ctx.fill();
    }
  }

  // Bolted flange collars at intermediate elbows.
  for (let i = 1; i < pts.length - 1; i++) {
    drawPrintRect(ctx, pts[i][0] - pipeW * 0.72, pts[i][1] - 4, pipeW * 1.44, 8, '#E4DED0', misOff * 0.5, 1.8);
  }
  ctx.restore();
}

/** Draw a faceless stylized factory technician performing a crisp 2-frame mechanical pose. */
function drawTinyWorker(ctx, x, footY, suitColor, pose, misOff) {
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.0;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Legs.
  const step = pose === 0 ? 3 : -3;
  ctx.beginPath();
  ctx.moveTo(x - 4, footY - 16);
  ctx.lineTo(x - 5 + step, footY);
  ctx.moveTo(x + 4, footY - 16);
  ctx.lineTo(x + 5 - step, footY);
  ctx.stroke();

  // Torso jumpsuit.
  drawPrintRect(ctx, x - 7, footY - 34, 14, 19, suitColor, misOff * 0.6, 1.9);

  // Arms (2-frame lever/inspect action).
  const armLift = pose === 0 ? -5 : 4;
  ctx.beginPath();
  ctx.moveTo(x + 7, footY - 29);
  ctx.lineTo(x + 17, footY - 27 + armLift);
  ctx.moveTo(x - 7, footY - 29);
  ctx.lineTo(x - 14, footY - 22 - armLift * 0.4);
  ctx.stroke();

  // Faceless cleanroom helmet/head.
  ctx.fillStyle = '#FAF8F2';
  ctx.beginPath();
  ctx.arc(x, footY - 42, 7.5, 0, TAU);
  ctx.fill();
  ctx.stroke();
  // Hard-hat visor band.
  ctx.fillStyle = suitColor;
  ctx.fillRect(x - 7, footY - 49, 14, 4);
  ctx.strokeRect(x - 7, footY - 49, 14, 4);
  ctx.restore();
}

function drawGearSmall(ctx, cx, cy, r, teeth, rot, color, misOff) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * TAU;
    const a1 = a0 + (0.45 / teeth) * TAU;
    const rOut = r + 4;
    if (i === 0) ctx.moveTo(Math.cos(a0) * r, Math.sin(a0) * r);
    else ctx.lineTo(Math.cos(a0) * r, Math.sin(a0) * r);
    ctx.lineTo(Math.cos(a0) * rOut, Math.sin(a0) * rOut);
    ctx.lineTo(Math.cos(a1) * rOut, Math.sin(a1) * rOut);
    ctx.lineTo(Math.cos(a1) * r, Math.sin(a1) * r);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.save();
  ctx.translate(misOff * 0.6, misOff * 0.5);
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.35, 0, TAU);
  ctx.fillStyle = ROOM_BG;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawConveyorAndItems(ctx, beltX, beltY, beltW, state, colors) {
  const beltH = 22;
  const mis = state.misprintOffset;

  // Hard offset flat shadow under belt.
  ctx.fillStyle = HARD_SHADOW;
  ctx.fillRect(beltX + 5, beltY + 5, beltW, beltH);

  // Belt chassis.
  drawPrintRect(ctx, beltX, beltY, beltW, beltH, '#495364', mis * 0.5, 2.4);

  // Moving cleat ticks along top of conveyor belt.
  ctx.save();
  ctx.beginPath();
  ctx.rect(beltX + 4, beltY + 2, beltW - 8, beltH - 4);
  ctx.clip();
  const spacing = 28;
  const shift = (state.beltDist * 78) % spacing;
  ctx.strokeStyle = '#9EA7B5';
  ctx.lineWidth = 2.2;
  for (let x = beltX - spacing + shift; x < beltX + beltW + spacing; x += spacing) {
    ctx.beginPath();
    ctx.moveTo(x, beltY + 3);
    ctx.lineTo(x + 6, beltY + 11);
    ctx.lineTo(x, beltY + beltH - 3);
    ctx.stroke();
  }
  ctx.restore();

  // Rotating belt pulleys along underside.
  for (let i = 0; i <= 8; i++) {
    const px = beltX + 16 + (i / 8) * (beltW - 32);
    const py = beltY + beltH * 0.5;
    ctx.save();
    ctx.fillStyle = '#E6E0D2';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(px, py, 7, 0, TAU);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(px - Math.cos(state.rollerRad) * 5, py - Math.sin(state.rollerRad) * 5);
    ctx.lineTo(px + Math.cos(state.rollerRad) * 5, py + Math.sin(state.rollerRad) * 5);
    ctx.stroke();
    ctx.restore();
  }

  // Animated items transforming through the 4 stations along the conveyor!
  const itemCount = 7;
  const stride = beltW / itemCount;
  const itemShift = (state.beltDist * 96) % stride;
  for (let k = -1; k <= itemCount; k++) {
    const ix = beltX + k * stride + itemShift;
    if (ix < beltX + 18 || ix > beltX + beltW - 18) continue;
    const u = (ix - beltX) / beltW;
    const iy = beltY - 2;

    if (u < 0.25) {
      // Stage 1: Raw silicon ingot block (Ochre-Amber).
      drawPrintRect(ctx, ix - 16, iy - 22, 32, 22, colors[0], mis * 0.8, 2.0);
    } else if (u < 0.50) {
      // Stage 2: Heated / polished wafer disc (Vermilion glow rim).
      drawPrintRect(ctx, ix - 20, iy - 10, 40, 10, colors[1], mis * 0.8, 2.0);
      drawPrintRect(ctx, ix - 12, iy - 16, 24, 6, '#F7D27A', mis * 0.5, 1.6);
    } else if (u < 0.75) {
      // Stage 3: Precision etched optical wafer (Cobalt-Teal).
      drawPrintRect(ctx, ix - 20, iy - 10, 40, 10, colors[2], mis * 0.8, 2.0);
      ctx.strokeStyle = '#FFFDF5';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(ix - 12, iy - 5);
      ctx.lineTo(ix + 12, iy - 5);
      ctx.stroke();
    } else {
      // Stage 4: Sealed cleanroom cassette box (Emerald with checkmark badge).
      drawPrintRect(ctx, ix - 20, iy - 26, 40, 26, colors[3], mis * 0.8, 2.1);
      ctx.strokeStyle = '#FFFDF6';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(ix - 7, iy - 13);
      ctx.lineTo(ix - 2, iy - 8);
      ctx.lineTo(ix + 8, iy - 18);
      ctx.stroke();
    }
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
        const mis = Math.max(1, Math.round(resolved.misprintOffset));
        const poster = applyPosterizePalette(rgba, [w, h], {
          palette: [PAPER, INK, '#E39B28', resolved.accentPipe, '#2A93A8', '#339A64'],
          strength: 0.78,
        });
        const shifted = applyRgbMisprint(poster, [w, h], {
          rx: mis,
          ry: 0,
          bx: -mis,
          by: Math.round(mis * 0.5),
          strength: clamp(resolved.misprintOffset / 2.2, 0.2, 1),
        });
        const grained = applyPaperGrainVignette(shifted, [w, h], {
          grain: 0.03 + resolved.paperGrain * 0.05,
          fiber: 0.03,
          vignette: 0.1,
          warmth: 0.03,
          seed: 77,
          frame,
          lockToPaper: true,
        });
        // Moving conveyor pulse bar along lower third so pixel output evolves deterministically across frames.
        const beltY = Math.round(h * 0.72);
        const tickX = Math.round(((styleState.beltDist * 0.35) % 1) * (w - 1));
        const acc = parseHexColor(resolved.accentPipe, [224, 90, 52]);
        for (let dx = -2; dx <= 2; dx++) {
          const x = clamp(tickX + dx, 0, w - 1);
          const i = (beltY * w + x) * 4;
          grained[i] = acc[0];
          grained[i + 1] = acc[1];
          grained[i + 2] = acc[2];
        }
        return grained;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const mis = state.misprintOffset;
        const colors = ['#E39B28', state.accentPipe || '#E05A34', '#2A93A8', '#339A64'];
        const stationNames = ['原料进料', '精密热抛', '光学检测', '自动封装'];
        const stationEn = ['RAW INTAKE', 'THERMAL POLISH', 'OPTICAL LASER', 'AUTO PACK'];

        // 1. Clean warm off-white paper exterior (zero gradients).
        ctx2d.fillStyle = PAPER;
        ctx2d.fillRect(0, 0, w, h);

        // 2. Architectural Cutaway Factory Outer Shell (hard flat drop shadow + double-inked shell wall).
        const fx = 52;
        const fy = 122;
        const fw = w - 104;
        const fh = 456;
        ctx2d.fillStyle = HARD_SHADOW;
        ctx2d.fillRect(fx + 8, fy + 8, fw, fh);

        drawPrintRect(ctx2d, fx, fy, fw, fh, SHELL_WALL, mis * 0.4, 3.2);
        // Deep slate-indigo interior void framing the 4 station rooms cleanly.
        ctx2d.fillStyle = VOID_BG;
        ctx2d.fillRect(fx + 14, fy + 14, fw - 28, fh - 28);
        ctx2d.strokeStyle = INK;
        ctx2d.lineWidth = 2.4;
        ctx2d.strokeRect(fx + 14, fy + 14, fw - 28, fh - 28);

        // 3. In-world Gantry Title Plaque bolted on top of factory roof (clear of Station 02 roof tank!).
        const gx = fx + 18;
        const gy = 26;
        const gw = 382;
        const gh = 74;
        // Steel roof struts bolting the sign to the factory shell.
        ctx2d.fillStyle = '#495364';
        ctx2d.strokeStyle = INK;
        ctx2d.lineWidth = 2.2;
        ctx2d.fillRect(gx + 28, gy + gh, 12, fy - (gy + gh));
        ctx2d.strokeRect(gx + 28, gy + gh, 12, fy - (gy + gh));
        ctx2d.fillRect(gx + gw - 40, gy + gh, 12, fy - (gy + gh));
        ctx2d.strokeRect(gx + gw - 40, gy + gh, 12, fy - (gy + gh));

        ctx2d.fillStyle = HARD_SHADOW;
        ctx2d.fillRect(gx + 5, gy + 5, gw, gh);
        drawPrintRect(ctx2d, gx, gy, gw, gh, ROOM_BG, mis * 0.4, 2.6);
        ctx2d.fillStyle = colors[1];
        ctx2d.fillRect(gx + 2, gy + 2, 10, gh - 4);
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = INK;
        ctx2d.font = '700 26px "NotoSansSC", sans-serif';
        ctx2d.fillText('晶圆工坊 · 洁净产线剖面', gx + 22, gy + 12);
        ctx2d.fillStyle = '#535C6A';
        ctx2d.font = '600 12px "Barlow", sans-serif';
        ctx2d.fillText('CUTAWAY FACTORY FLOW  ·  4-STATION LINE', gx + 22, gy + 48);

        // 4. Roof Supply Tanks & Color-Coded Pipes (Pipes = Visual Legend!) on top-right roof.
        const pipeFlow = (state.beltDist * 0.65) % 1;
        const roomGap = 18;
        const roomW = Math.floor((fw - 28 - roomGap * 5) / 4);
        const roomY = fy + 48;
        const roomH = fh - 78;

        for (let i = 0; i < 4; i++) {
          const rx = fx + 14 + roomGap + i * (roomW + roomGap);
          const tankX = rx + roomW * 0.5 - 24;
          const tankY = 58;
          // Small roof header tank for stations 2, 3, 4 (and intake hopper for station 1).
          if (i > 0) {
            drawPrintRect(ctx2d, tankX, tankY, 48, 34, colors[i], mis * 0.7, 2.2);
          }
          // Color-coded overhead supply pipe dropping cleanly into station ceiling.
          drawIndustrialPipe(
            ctx2d,
            [[rx + roomW * 0.5, i === 0 ? 100 : tankY + 34], [rx + roomW * 0.5, roomY + 12]],
            12,
            colors[i],
            mis * 0.6,
            (pipeFlow + i * 0.25) % 1,
          );
        }

        // 5. Four Color-Framed Station Rooms inside the deep-indigo cutaway void.
        const beltY = roomY + roomH - 86;
        for (let i = 0; i < 4; i++) {
          const rx = fx + 14 + roomGap + i * (roomW + roomGap);
          const lit = state.stationLit[i];

          // Hard-edged room shadow + cream room backing.
          ctx2d.fillStyle = 'rgba(10, 14, 22, 0.45)';
          ctx2d.fillRect(rx + 6, roomY + 6, roomW, roomH);
          drawPrintRect(ctx2d, rx, roomY, roomW, roomH, ROOM_BG, mis * 0.35, 2.4);

          // Color-coded top header bar inside each room (zero overlap with machine).
          ctx2d.fillStyle = colors[i];
          ctx2d.fillRect(rx + 2, roomY + 2, roomW - 4, 8);
          ctx2d.strokeStyle = INK;
          ctx2d.lineWidth = 1.6;
          ctx2d.beginPath();
          ctx2d.moveTo(rx, roomY + 58);
          ctx2d.lineTo(rx + roomW, roomY + 58);
          ctx2d.stroke();

          // Numbered circular station badge (hollow until hero wafer arrives, then fills & pops!).
          const badgeR = 16 + (lit > 0.01 ? (lit - 1) * 3.5 : 0);
          const bx = rx + 28;
          const by = roomY + 34;
          ctx2d.beginPath();
          ctx2d.arc(bx, by, clamp(badgeR, 14, 20), 0, TAU);
          ctx2d.fillStyle = lit > 0.15 ? colors[i] : ROOM_BG;
          ctx2d.fill();
          ctx2d.strokeStyle = INK;
          ctx2d.lineWidth = 2.2;
          ctx2d.stroke();

          ctx2d.fillStyle = lit > 0.15 ? '#FFFDF6' : INK;
          ctx2d.font = '700 14px "Barlow", sans-serif';
          ctx2d.textAlign = 'center';
          ctx2d.textBaseline = 'middle';
          ctx2d.fillText(`0${i + 1}`, bx, by + 1);

          // Crisp bilingual station nameplate.
          ctx2d.textAlign = 'left';
          ctx2d.textBaseline = 'top';
          ctx2d.fillStyle = INK;
          ctx2d.font = '700 17px "NotoSansSC", sans-serif';
          ctx2d.fillText(stationNames[i], rx + 54, roomY + 17);
          ctx2d.fillStyle = '#586270';
          ctx2d.font = '600 11px "Barlow", sans-serif';
          ctx2d.fillText(stationEn[i], rx + 54, roomY + 39);

          // Bespoke flat-vector machine mechanism inside each station!
          const mCx = rx + roomW * 0.5;
          const catwalkY = beltY - 2;
          if (i === 0) {
            // Station 01: Raw intake chute + rotating dosing wheel.
            drawPrintRect(ctx2d, mCx - 42, roomY + 76, 84, 52, colors[0], mis, 2.2);
            drawPrintRect(ctx2d, mCx - 22, roomY + 128, 44, 48, '#DDD5C4', mis * 0.6, 2.0);
            drawGearSmall(ctx2d, mCx + 52, roomY + 132, 18, 10, state.rollerRad, colors[0], mis);
            drawTinyWorker(ctx2d, rx + 36, catwalkY, colors[0], state.workerPose, mis);
          } else if (i === 1) {
            // Station 02: Twin reciprocating thermal polishing heads.
            const dropPx = state.polishStroke * 34;
            drawPrintRect(ctx2d, mCx - 58, roomY + 76, 116, 28, '#495364', mis * 0.5, 2.2);
            // Pistons.
            drawPrintRect(ctx2d, mCx - 38, roomY + 104, 14, 24 + dropPx, '#C6BEB0', mis * 0.4, 2.0);
            drawPrintRect(ctx2d, mCx + 24, roomY + 104, 14, 24 + dropPx, '#C6BEB0', mis * 0.4, 2.0);
            // Heated platen head.
            drawPrintRect(ctx2d, mCx - 54, roomY + 128 + dropPx, 108, 26, colors[1], mis, 2.2);
            drawGearSmall(ctx2d, rx + 36, roomY + 112, 15, 8, -state.rollerRad * 1.2, colors[1], mis);
          } else if (i === 2) {
            // Station 03: Optical laser inspection emitter + sweeping fan beam.
            drawPrintRect(ctx2d, mCx - 32, roomY + 78, 64, 34, colors[2], mis, 2.2);
            const scanX = mCx + state.laserSweep * 54;
            ctx2d.save();
            ctx2d.fillStyle = 'rgba(42, 147, 168, 0.24)';
            ctx2d.beginPath();
            ctx2d.moveTo(mCx, roomY + 112);
            ctx2d.lineTo(scanX - 24, beltY - 2);
            ctx2d.lineTo(scanX + 24, beltY - 2);
            ctx2d.closePath();
            ctx2d.fill();
            ctx2d.strokeStyle = colors[2];
            ctx2d.lineWidth = 2.4;
            ctx2d.beginPath();
            ctx2d.moveTo(mCx, roomY + 112);
            ctx2d.lineTo(scanX, beltY - 2);
            ctx2d.stroke();
            ctx2d.restore();
            drawTinyWorker(ctx2d, rx + roomW - 36, catwalkY, colors[2], (state.workerPose + 1) % 2, mis);
          } else {
            // Station 04: Automated cassette stamping press & output gauge.
            const stampY = state.packStamp * 32;
            drawPrintRect(ctx2d, mCx - 48, roomY + 76, 96, 32, '#495364', mis * 0.5, 2.2);
            drawPrintRect(ctx2d, mCx - 16, roomY + 108, 32, 22 + stampY, '#C6BEB0', mis * 0.4, 2.0);
            drawPrintRect(ctx2d, mCx - 44, roomY + 130 + stampY, 88, 24, colors[3], mis, 2.2);
            drawGearSmall(ctx2d, rx + roomW - 34, roomY + 116, 16, 10, state.rollerRad * 0.9, colors[3], mis);
          }
        }

        // 6. Continuous horizontal conveyor belt spanning all 4 stations!
        drawConveyorAndItems(ctx2d, fx + 24, beltY, fw - 48, state, colors);

        // 7. Bottom Work-Order Ticket Strip (cleanly below cutaway shell, zero overlap).
        const wy = fy + fh + 22;
        const wx = fx;
        const ww = 660;
        const wh = 82;
        ctx2d.fillStyle = HARD_SHADOW;
        ctx2d.fillRect(wx + 5, wy + 5, ww, wh);
        drawPrintRect(ctx2d, wx, wy, ww, wh, ROOM_BG, mis * 0.4, 2.4);

        // Left colored station ticket stub.
        const stIdx = state.activeStation - 1;
        drawPrintRect(ctx2d, wx, wy, 92, wh, colors[stIdx], mis * 0.5, 2.4);
        ctx2d.fillStyle = '#FFFDF6';
        ctx2d.textAlign = 'center';
        ctx2d.textBaseline = 'middle';
        ctx2d.font = '700 28px "Barlow", sans-serif';
        ctx2d.fillText(`0${state.activeStation}`, wx + 46, wy + 34);
        ctx2d.font = '600 11px "Barlow", sans-serif';
        ctx2d.fillText('STATION', wx + 46, wy + 60);

        // Ticket telemetry text.
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = INK;
        ctx2d.font = '700 20px "NotoSansSC", "Barlow", sans-serif';
        ctx2d.fillText(`当前工位：${stationNames[stIdx]}  ·  ${stationEn[stIdx]}`, wx + 110, wy + 16);
        ctx2d.fillStyle = '#4B5564';
        ctx2d.font = '600 14px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.fillText(
          `THROUGHPUT ${String(state.throughput).padStart(3, '0')} UNITS   ·   CLEANROOM YIELD 99.4%   ·   24 FPS`,
          wx + 110,
          wy + 48,
        );

        // Bottom-right compact Pipe Color Legend pill strip (aligned with ticket strip).
        const lx = fx + fw - 444;
        ctx2d.fillStyle = HARD_SHADOW;
        ctx2d.fillRect(lx + 5, wy + 5, 444, wh);
        drawPrintRect(ctx2d, lx, wy, 444, wh, ROOM_BG, mis * 0.4, 2.4);
        ctx2d.fillStyle = '#4B5564';
        ctx2d.font = '700 12px "Barlow", "NotoSansSC", sans-serif';
        ctx2d.fillText('PIPE COLOR LEGEND  /  管道即图例', lx + 18, wy + 14);
        for (let k = 0; k < 4; k++) {
          const sx = lx + 18 + k * 104;
          const sy = wy + 44;
          ctx2d.fillStyle = colors[k];
          ctx2d.fillRect(sx, sy, 18, 18);
          ctx2d.strokeStyle = INK;
          ctx2d.lineWidth = 1.6;
          ctx2d.strokeRect(sx, sy, 18, 18);
          ctx2d.fillStyle = INK;
          ctx2d.font = '600 13px "NotoSansSC", sans-serif';
          ctx2d.fillText(stationNames[k], sx + 24, sy + 2);
        }
      },
    },
    dispose() {},
  };
}
