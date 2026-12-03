import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { projectIsometric } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, TAU } from '../../_style-lib/noise.mjs';
import { applySobelInkEdges, mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

const INK = '#191C22';
const BLUE_GUIDE = '#4E8FD0';
const CHECK_BLUE = '#2B75C4';
const CROSS_RED = '#D13B32';

function iso(x, y, z, origin) {
  return projectIsometric([x, y, z], origin);
}

function rgbStr(c) {
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** Draw an axis-aligned 3D isometric box with 3-level flat shading (top/left/right) and crisp black ink. */
function drawIsoBox(ctx, origin, x0, y0, z0, sx, sy, sz, palette, lineW) {
  const p = [
    iso(x0, y0, z0, origin),
    iso(x0 + sx, y0, z0, origin),
    iso(x0 + sx, y0, z0 + sz, origin),
    iso(x0, y0, z0 + sz, origin),
    iso(x0, y0 + sy, z0, origin),
    iso(x0 + sx, y0 + sy, z0, origin),
    iso(x0 + sx, y0 + sy, z0 + sz, origin),
    iso(x0, y0 + sy, z0 + sz, origin),
  ];

  // Visible faces for yaw=45, pitch=35.264 looking from (+X, +Y, +Z):
  // Top face (y+sy): 4,5,6,7; Right face (+X): 1,2,6,5; Front-left face (+Z): 3,2,6,7.
  const faces = [
    { idxs: [3, 2, 6, 7], fill: palette.left },
    { idxs: [1, 2, 6, 5], fill: palette.right },
    { idxs: [4, 5, 6, 7], fill: palette.top },
  ];

  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = lineW;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  for (const f of faces) {
    ctx.beginPath();
    ctx.moveTo(p[f.idxs[0]].x, p[f.idxs[0]].y);
    for (let k = 1; k < f.idxs.length; k++) {
      ctx.lineTo(p[f.idxs[k]].x, p[f.idxs[k]].y);
    }
    ctx.closePath();
    ctx.fillStyle = f.fill;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** Draw an isometric vertical cylinder/pin (e.g., brass dowel or shade finial). */
function drawIsoCylinder(ctx, origin, cx, y0, cz, r, h, palette, lineW) {
  const bot = iso(cx, y0, cz, origin);
  const top = iso(cx, y0 + h, cz, origin);
  const rx = r * origin.scale * 0.92;
  const ry = rx * 0.577;

  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = lineW;
  ctx.lineJoin = 'round';

  // Cylinder body.
  ctx.fillStyle = palette.left;
  ctx.beginPath();
  ctx.moveTo(top.x - rx, top.y);
  ctx.lineTo(bot.x - rx, bot.y);
  ctx.ellipse(bot.x, bot.y, rx, ry, 0, Math.PI, 0, true);
  ctx.lineTo(top.x + rx, top.y);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Top elliptical cap.
  ctx.fillStyle = palette.top;
  ctx.beginPath();
  ctx.ellipse(top.x, top.y, rx, ry, 0, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function makePartPalette(yellowBlend, safetyYellowHex, isBrass = false) {
  const yRgb = parseHexColor(safetyYellowHex, [242, 201, 46]);
  const yTop = yRgb;
  const yLeft = mixRgb(yRgb, [214, 162, 18], 0.35);
  const yRight = mixRgb(yRgb, [170, 122, 14], 0.55);

  const baseTop = isBrass ? [232, 212, 152] : [253, 252, 249];
  const baseLeft = isBrass ? [204, 178, 114] : [234, 232, 226];
  const baseRight = isBrass ? [172, 146, 86] : [210, 208, 201];

  return {
    top: rgbStr(mixRgb(baseTop, yTop, yellowBlend)),
    left: rgbStr(mixRgb(baseLeft, yLeft, yellowBlend)),
    right: rgbStr(mixRgb(baseRight, yRight, yellowBlend)),
  };
}

function drawGuideArrow(ctx, pFrom, pTo, alpha) {
  if (alpha <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.strokeStyle = BLUE_GUIDE;
  ctx.fillStyle = BLUE_GUIDE;
  ctx.lineWidth = 2.0;
  ctx.setLineDash([6, 5]);
  ctx.beginPath();
  ctx.moveTo(pFrom.x, pFrom.y);
  ctx.lineTo(pTo.x, pTo.y);
  ctx.stroke();
  ctx.setLineDash([]);

  // Crisp arrowhead at destination end.
  const dx = pTo.x - pFrom.x;
  const dy = pTo.y - pFrom.y;
  const len = Math.max(1e-4, Math.hypot(dx, dy));
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  ctx.beginPath();
  ctx.moveTo(pTo.x, pTo.y);
  ctx.lineTo(pTo.x - ux * 11 + nx * 5.5, pTo.y - uy * 11 + ny * 5.5);
  ctx.lineTo(pTo.x - ux * 11 - nx * 5.5, pTo.y - uy * 11 - ny * 5.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawClickTicks(ctx, pt, strength, safetyYellowHex) {
  if (strength <= 0.03) return;
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.2;
  ctx.lineCap = 'round';
  ctx.globalAlpha = clamp(strength, 0, 1);
  const r0 = 14 + (1 - strength) * 10;
  const r1 = r0 + 13;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + 0.2;
    ctx.beginPath();
    ctx.moveTo(pt.x + Math.cos(a) * r0, pt.y + Math.sin(a) * r0);
    ctx.lineTo(pt.x + Math.cos(a) * r1, pt.y + Math.sin(a) * r1);
    ctx.stroke();
  }
  ctx.fillStyle = safetyYellowHex;
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, 4.5 * strength, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawPaperBackground(ctx, w, h, paperTone) {
  const r = Math.round(lerp(252, 245, paperTone));
  const g = Math.round(lerp(251, 241, paperTone));
  const b = Math.round(lerp(249, 232, paperTone));
  ctx.fillStyle = `rgb(${r},${g},${b})`;
  ctx.fillRect(0, 0, w, h);

  // Subtle printing manual margin border & corner crop ticks.
  ctx.save();
  ctx.strokeStyle = 'rgba(25, 28, 34, 0.22)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(26, 26, w - 52, h - 52);

  // Faint isometric construction hairlines in background.
  ctx.strokeStyle = 'rgba(78, 143, 208, 0.07)';
  ctx.lineWidth = 1;
  for (let i = -8; i <= 14; i++) {
    const x0 = i * 96;
    ctx.beginPath();
    ctx.moveTo(x0, 26);
    ctx.lineTo(x0 + h * 1.732, h - 26);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x0, h - 26);
    ctx.lineTo(x0 + h * 1.732, 26);
    ctx.stroke();
  }
  ctx.restore();
}

function drawStepBadgesAndInventory(ctx, state) {
  const glyphs = ['①', '②', '③', '④'];
  const labels = ['底座榫槽', '立柱黄铜销', '悬臂锁楔', '灯罩顶帽'];
  const startX = 54;
  const topY = 44;

  ctx.save();
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#535A64';
  ctx.font = '600 13px "Barlow", sans-serif';
  ctx.fillText('MANUAL 03  ·  TRUE ISOMETRIC 45° ASSEMBLY GUIDE', startX, topY);

  // 4 circled step badges across top-left.
  for (let i = 0; i < 4; i++) {
    const bx = startX + i * 116;
    const by = topY + 28;
    const isActive = state.activeStep === i + 1;
    const isDone = state.steps[i].drop > 0.96;

    ctx.beginPath();
    ctx.arc(bx + 17, by + 17, 17, 0, TAU);
    ctx.fillStyle = isActive ? state.safetyYellow : isDone ? '#E8E6DF' : '#FAF9F5';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = isActive ? 2.4 : 1.6;
    ctx.stroke();

    ctx.fillStyle = INK;
    ctx.font = '700 16px "Barlow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), bx + 17, by + 18);

    ctx.textAlign = 'left';
    ctx.font = isActive ? '700 13px "NotoSansSC", sans-serif' : '500 13px "NotoSansSC", sans-serif';
    ctx.fillStyle = isActive ? INK : '#5A616B';
    ctx.fillText(labels[i], bx + 40, by + 18);
  }

  // Left-side Parts Inventory Box (clean schematic count card).
  const ix = 54;
  const iy = 152;
  const iw = 204;
  const ih = 258;
  ctx.fillStyle = '#FCFBF8';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.8;
  ctx.fillRect(ix, iy, iw, ih);
  ctx.strokeRect(ix, iy, iw, ih);

  ctx.fillStyle = INK;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.font = '700 13px "Barlow", "NotoSansSC", sans-serif';
  ctx.fillText('PARTS LIST  /  装配件清单', ix + 14, iy + 14);
  ctx.beginPath();
  ctx.moveTo(ix + 12, iy + 38);
  ctx.lineTo(ix + iw - 12, iy + 38);
  ctx.stroke();

  const parts = [
    { qty: '1×', name: `${glyphs[0]} 底座榫台`, done: state.steps[0].drop > 0.95 },
    { qty: '1×', name: `${glyphs[1]} 榫卯立柱`, done: state.steps[1].drop > 0.95 },
    { qty: '2×', name: `${glyphs[1]} 黄铜定位销`, done: state.steps[1].drop > 0.95 },
    { qty: '1×', name: `${glyphs[2]} 悬臂与木楔`, done: state.steps[2].drop > 0.95 },
    { qty: '1×', name: `${glyphs[3]} 折面灯罩`, done: state.steps[3].drop > 0.95 },
  ];
  for (let k = 0; k < parts.length; k++) {
    const py = iy + 52 + k * 39;
    ctx.font = '700 15px "Barlow", sans-serif';
    ctx.fillStyle = parts[k].done ? CHECK_BLUE : INK;
    ctx.fillText(parts[k].qty, ix + 16, py);
    ctx.font = '500 14px "NotoSansSC", sans-serif';
    ctx.fillStyle = '#252930';
    ctx.fillText(parts[k].name, ix + 48, py);
    if (parts[k].done) {
      ctx.strokeStyle = CHECK_BLUE;
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(ix + iw - 30, py + 7);
      ctx.lineTo(ix + iw - 24, py + 13);
      ctx.lineTo(ix + iw - 14, py + 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawMagnifierAndCheckPair(ctx, w, h, state) {
  // Right-side 2.0x Circular Magnifier Loupe showing mortise-and-tenon brass pin lock.
  if (state.loupeReveal > 0.02) {
    const lx = w - 186;
    const ly = 248;
    const lr = 104;
    ctx.save();
    ctx.globalAlpha = state.loupeReveal;

    // Leader line from mortise joint to loupe rim.
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(w * 0.51, h * 0.45);
    ctx.lineTo(lx - lr, ly);
    ctx.stroke();
    ctx.setLineDash([]);

    // Loupe interior clip.
    ctx.save();
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, TAU);
    ctx.fillStyle = '#FCFBF7';
    ctx.fill();
    ctx.clip();

    const detailOrigin = { cx: lx - 6, cy: ly + 32, scale: 68, pitchDeg: 35.264, yawDeg: 45 };
    const neutralPal = makePartPalette(0, state.safetyYellow, false);
    const brassPal = makePartPalette(state.steps[1].yellow, state.safetyYellow, true);
    drawIsoBox(ctx, detailOrigin, -0.5, -0.4, -0.5, 1.0, 1.5, 1.0, neutralPal, 2.2);
    const pinOff = (1 - state.steps[1].drop) * 0.85;
    drawIsoCylinder(ctx, detailOrigin, 0.0, 0.72 + pinOff, 0.0, 0.24, 0.42, brassPal, 2.0);
    // Rotation/lock circular arrow inside loupe.
    ctx.strokeStyle = BLUE_GUIDE;
    ctx.lineWidth = 2.0;
    ctx.beginPath();
    ctx.arc(lx, ly - 24, 34, -0.6, 1.4);
    ctx.stroke();
    ctx.restore();

    // Loupe outer ring & 2.0x badge.
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.arc(lx, ly, lr, 0, TAU);
    ctx.stroke();

    ctx.fillStyle = '#FAF9F5';
    ctx.fillRect(lx - 42, ly + lr - 14, 84, 24);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(lx - 42, ly + lr - 14, 84, 24);
    ctx.fillStyle = INK;
    ctx.font = '700 13px "Barlow", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('2.0x  DETAIL', lx, ly + lr - 2);
    ctx.restore();
  }

  // Right-bottom Red X / Blue Check verification pair (signature manual grammar).
  if (state.checkReveal > 0.02) {
    const bx = w - 294;
    const by = h - 188;
    const bw = 104;
    const bh = 98;
    ctx.save();
    ctx.globalAlpha = state.checkReveal;

    // Left box: Red X (misaligned tenon warning).
    ctx.fillStyle = '#FCFBF8';
    ctx.strokeStyle = CROSS_RED;
    ctx.lineWidth = 2.2;
    ctx.fillRect(bx, by, bw, bh);
    ctx.strokeRect(bx, by, bw, bh);
    // Mini skewed sketch + Red X.
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.strokeRect(bx + 24, by + 44, 30, 32);
    ctx.strokeRect(bx + 44, by + 26, 26, 24);
    ctx.strokeStyle = CROSS_RED;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(bx + bw - 26, by + 12);
    ctx.lineTo(bx + bw - 10, by + 28);
    ctx.moveTo(bx + bw - 10, by + 12);
    ctx.lineTo(bx + bw - 26, by + 28);
    ctx.stroke();

    // Right box: Blue Check (flush mortise lock confirmed).
    const rx = bx + bw + 18;
    ctx.fillStyle = '#FCFBF8';
    ctx.strokeStyle = CHECK_BLUE;
    ctx.lineWidth = 2.2;
    ctx.fillRect(rx, by, bw, bh);
    ctx.strokeRect(rx, by, bw, bh);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.strokeRect(rx + 34, by + 44, 30, 32);
    ctx.strokeRect(rx + 34, by + 22, 30, 22);
    ctx.strokeStyle = CHECK_BLUE;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(rx + bw - 28, by + 20);
    ctx.lineTo(rx + bw - 20, by + 28);
    ctx.lineTo(rx + bw - 8, by + 12);
    ctx.stroke();

    ctx.fillStyle = '#4B525C';
    ctx.font = '600 12px "NotoSansSC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText('错位禁装', bx + bw * 0.5, by + bh + 8);
    ctx.fillStyle = CHECK_BLUE;
    ctx.fillText('齐平落锁', rx + bw * 0.5, by + bh + 8);
    ctx.restore();
  }
}

function drawTitlePlaque(ctx, h, state) {
  if (state.titleReveal <= 0.02) return;
  ctx.save();
  ctx.globalAlpha = state.titleReveal;
  const tx = 54;
  const ty = h - 128;
  // Soft paper-colored backing so title stays razor-clean over any background grid.
  ctx.fillStyle = 'rgba(250, 249, 245, 0.94)';
  ctx.fillRect(tx, ty, 368, 86);
  // Signature safety-yellow vertical bar on left.
  ctx.fillStyle = state.safetyYellow;
  ctx.fillRect(tx, ty, 7, 86);
  ctx.strokeStyle = 'rgba(25, 28, 34, 0.25)';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(tx, ty, 368, 86);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = INK;
  ctx.font = '700 34px "NotoSansSC", sans-serif';
  ctx.fillText('榫卯灯座', tx + 20, ty + 10);
  ctx.fillStyle = '#4B525C';
  ctx.font = '500 15px "NotoSansSC", "Barlow", sans-serif';
  ctx.fillText('等轴装配件图  ·  ORTHO ASSEMBLY GUIDE', tx + 20, ty + 54);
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
        const paperRgb = [
          Math.round(lerp(252, 244, resolved.paperTone)),
          Math.round(lerp(251, 240, resolved.paperTone)),
          Math.round(lerp(249, 231, resolved.paperTone)),
        ];
        const yRgb = parseHexColor(resolved.safetyYellow, [242, 201, 46]);
        const edges = applySobelInkEdges(rgba, [w, h], {
          threshold: clamp(0.24 - resolved.lineWeight * 0.04, 0.07, 0.22),
          ink: [25, 28, 34],
          paper: paperRgb,
          strength: 0.92,
        });
        // Apply 3-step flat manual shading + active-step safety-yellow vertical highlight band.
        const bandY = Math.round(clamp(0.18 + styleState.u * 0.64, 0.1, 0.9) * h);
        const bandHalf = Math.max(2, Math.round(h * 0.09 * resolved.explodeSpread));
        for (let y = 0; y < h; y++) {
          const inBand = Math.abs(y - bandY) <= bandHalf;
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const lum = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
            const stepShade = lum > 0.66 ? 1.0 : lum > 0.34 ? 0.91 : 0.81;
            let r = Math.round(edges[i] * stepShade);
            let g = Math.round(edges[i + 1] * stepShade);
            let b = Math.round(edges[i + 2] * stepShade);
            if (inBand && lum < 0.72 && edges[i] > 120) {
              const m = mixRgb([r, g, b], yRgb, 0.45);
              r = m[0]; g = m[1]; b = m[2];
            }
            edges[i] = r;
            edges[i + 1] = g;
            edges[i + 2] = b;
          }
        }
        return edges;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const lineW = state.lineWeight;
        const spread = state.explodeSpread;
        const origin = { cx: w * 0.47, cy: h * 0.66, scale: 56, pitchDeg: 35.264, yawDeg: 45 };

        drawPaperBackground(ctx2d, w, h, state.paperTone);

        // Ground shadow footprint ellipse under lamp base.
        const baseShadowPt = iso(0, 0, 0, origin);
        ctx2d.save();
        ctx2d.fillStyle = 'rgba(25, 28, 34, 0.08)';
        ctx2d.beginPath();
        ctx2d.ellipse(baseShadowPt.x, baseShadowPt.y + 8, 124, 68, 0, 0, TAU);
        ctx2d.fill();
        ctx2d.restore();

        const [s1, s2, s3, s4] = state.steps;

        // Part 1: Base Plinth with mortise recess.
        const y1 = (1 - s1.drop) * 1.4 * spread;
        const pal1 = makePartPalette(s1.yellow, state.safetyYellow, false);
        if (s1.drop < 0.96) {
          drawGuideArrow(ctx2d, iso(0, y1, 0, origin), iso(0, 0.05, 0, origin), 1 - s1.drop);
        }
        drawIsoBox(ctx2d, origin, -1.6, y1, -1.2, 3.2, 0.48, 2.4, pal1, lineW);
        // Mortise socket collar on top of base.
        drawIsoBox(ctx2d, origin, -0.58, y1 + 0.48, -0.58, 1.16, 0.20, 1.16, pal1, lineW);
        drawClickTicks(ctx2d, iso(0, 0.45, 0, origin), s1.clickTick, state.safetyYellow);

        // Part 2: Vertical Mortise-and-Tenon Column + Brass Alignment Dowel.
        const y2 = (1 - s2.drop) * 1.85 * spread;
        const pal2 = makePartPalette(s2.yellow, state.safetyYellow, false);
        const palBrass = makePartPalette(s2.yellow, state.safetyYellow, true);
        if (s2.drop < 0.96 && s1.drop > 0.65) {
          drawGuideArrow(ctx2d, iso(0, 0.68 + y2, 0, origin), iso(0, 0.72, 0, origin), 1 - s2.drop);
        }
        drawIsoBox(ctx2d, origin, -0.36, 0.68 + y2, -0.36, 0.72, 2.85, 0.72, pal2, lineW);
        // Brass locking collar + dowel pin.
        drawIsoCylinder(ctx2d, origin, 0, 1.35 + y2, 0, 0.46, 0.22, palBrass, lineW);
        drawIsoCylinder(ctx2d, origin, 0, 3.53 + y2, 0, 0.22, 0.26, palBrass, lineW);
        drawClickTicks(ctx2d, iso(0, 0.75, 0, origin), s2.clickTick, state.safetyYellow);

        // Part 3: Cantilever Arm & Locking Wedge sliding along +X isometric axis.
        const x3 = (1 - s3.drop) * 1.9 * spread;
        const pal3 = makePartPalette(s3.yellow, state.safetyYellow, false);
        if (s3.drop < 0.96 && s2.drop > 0.65) {
          drawGuideArrow(ctx2d, iso(1.5 + x3, 3.18, 0, origin), iso(0.45, 3.18, 0, origin), 1 - s3.drop);
        }
        drawIsoBox(ctx2d, origin, -0.65 + x3, 2.95, -0.28, 2.85, 0.44, 0.56, pal3, lineW);
        // Locking tenon wedge on rear tail of cantilever.
        drawIsoBox(ctx2d, origin, -0.82 + x3, 2.86, -0.18, 0.22, 0.62, 0.36, palBrass, lineW);
        drawClickTicks(ctx2d, iso(0, 3.2, 0, origin), s3.clickTick, state.safetyYellow);

        // Part 4: Faceted Desk Lamp Shade & Brass Finial Cap dropping onto cantilever tip.
        const y4 = (1 - s4.drop) * 1.65 * spread;
        const pal4 = makePartPalette(s4.yellow, state.safetyYellow, false);
        const palFinial = makePartPalette(s4.yellow, state.safetyYellow, true);
        if (s4.drop < 0.96 && s3.drop > 0.65) {
          drawGuideArrow(ctx2d, iso(1.92, 2.85 + y4, 0, origin), iso(1.92, 2.85, 0, origin), 1 - s4.drop);
        }
        // Subtle warm cone of light once fully assembled in Act 3.
        if (state.lampGlow > 0.05) {
          const bulb = iso(1.92, 2.1, 0, origin);
          const coneGrad = ctx2d.createRadialGradient(bulb.x, bulb.y + 42, 10, bulb.x, bulb.y + 65, 130);
          coneGrad.addColorStop(0, `rgba(242, 201, 46, ${(0.28 * state.lampGlow).toFixed(3)})`);
          coneGrad.addColorStop(1, 'rgba(242, 201, 46, 0)');
          ctx2d.fillStyle = coneGrad;
          ctx2d.beginPath();
          ctx2d.moveTo(bulb.x - 42, bulb.y + 12);
          ctx2d.lineTo(bulb.x - 108, bulb.y + 148);
          ctx2d.lineTo(bulb.x + 108, bulb.y + 148);
          ctx2d.lineTo(bulb.x + 42, bulb.y + 12);
          ctx2d.closePath();
          ctx2d.fill();
        }
        // Upper & lower faceted shade tiers + brass finial cap.
        drawIsoBox(ctx2d, origin, 1.32, 2.05 + y4, -0.60, 1.20, 0.52, 1.20, pal4, lineW);
        drawIsoBox(ctx2d, origin, 1.54, 2.57 + y4, -0.38, 0.76, 0.42, 0.76, pal4, lineW);
        drawIsoCylinder(ctx2d, origin, 1.92, 2.99 + y4, 0, 0.24, 0.24, palFinial, lineW);
        drawClickTicks(ctx2d, iso(1.92, 3.0, 0, origin), s4.clickTick, state.safetyYellow);

        drawStepBadgesAndInventory(ctx2d, state);
        drawMagnifierAndCheckPair(ctx2d, w, h, state);
        drawTitlePlaque(ctx2d, h, state);
      },
    },
    dispose() {},
  };
}
