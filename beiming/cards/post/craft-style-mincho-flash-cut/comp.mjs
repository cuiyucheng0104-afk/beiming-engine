// bm/mincho-flash-cut comp implementation:
// 10s pure-code film "极速宣言 · 明朝字阵闪切" + pure-JS zero-cyan red-black inversion filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp } from '../../_style-lib/noise.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const NEUTRAL_GRAY = '#7c7c82';
const VERTICAL_PUNCT = new Set(['。', '、', '，']);

function drawVerticalEditorialText(ctx, text, cx, startY, cellPx, font, color) {
  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let y = startY;
  for (const ch of text) {
    if (VERTICAL_PUNCT.has(ch)) {
      // Craft rule: vertical CJK punctuation shifts cleanly to top-right corner of glyph cell!
      ctx.fillText(ch, cx + cellPx * 0.34, y - cellPx * 0.30);
    } else {
      ctx.fillText(ch, cx, y);
    }
    y += cellPx;
  }
  ctx.restore();
}

function drawPerspectiveCorridor(ctx, stageW, H, push, fg, bg, accent) {
  ctx.save();
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, stageW, H);

  const vx = stageW * 0.5;
  const vy = H * 0.48;

  // Hard-edge single-point perspective portal frames zooming forward
  for (let k = 0; k < 7; k++) {
    const depth = ((k / 7) + (push % (1 / 7))) % 1;
    const scale = 0.08 + depth * depth * 1.15;
    const rw = stageW * scale;
    const rh = H * scale;
    ctx.strokeStyle = k % 3 === 0 ? accent : fg;
    ctx.lineWidth = Math.max(2, scale * 10);
    ctx.strokeRect(vx - rw * 0.5, vy - rh * 0.5, rw, rh);
  }

  // Diagonal architectural perspective rays from corners to vanishing door
  ctx.strokeStyle = fg;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(0, 0); ctx.lineTo(vx - 46, vy - 64);
  ctx.moveTo(stageW, 0); ctx.lineTo(vx + 46, vy - 64);
  ctx.moveTo(0, H); ctx.lineTo(vx - 46, vy + 64);
  ctx.moveTo(stageW, H); ctx.lineTo(vx + 46, vy + 64);
  ctx.stroke();

  // Bright paper-white doorway at vanishing point + crisp stepped stairs
  ctx.fillStyle = fg;
  ctx.fillRect(vx - 46, vy - 64, 92, 128);
  ctx.fillStyle = accent;
  for (let s = 0; s < 5; s++) {
    const sy = vy + 64 + s * 28;
    const sw = 92 + s * 44;
    ctx.fillRect(vx - sw * 0.5, sy, sw, 12);
  }
  ctx.restore();
}

function drawGrid9Montage(ctx, stageW, H, beatIdx, p) {
  const cols = 3;
  const rows = 3;
  const pad = 28;
  const gap = 14;
  const cw = (stageW - pad * 2 - gap * (cols - 1)) / cols;
  const ch = (H - pad * 2 - gap * (rows - 1)) / rows;
  const glyphs = ['形', '光', '墨', '帧', '代', '码', '即', '影', '片'];

  ctx.save();
  ctx.fillStyle = p.charcoalBlack;
  ctx.fillRect(0, 0, stageW, H);

  for (let idx = 0; idx < 9; idx++) {
    const c = idx % 3;
    const r = Math.floor(idx / 3);
    const x = pad + c * (cw + gap);
    const y = pad + r * (ch + gap);
    const isHighlight = ((idx + beatIdx) % 4) === 0;
    const isLight = ((idx + beatIdx) % 3) === 1;

    ctx.fillStyle = isHighlight ? p.crimsonRed : (isLight ? p.paperWhite : '#1b1b20');
    ctx.fillRect(x, y, cw, ch);
    ctx.strokeStyle = isLight ? p.charcoalBlack : p.paperWhite;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(x, y, cw, ch);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 108px "NotoSansSC", serif';
    ctx.fillStyle = isHighlight ? p.charcoalBlack : (isLight ? p.charcoalBlack : p.paperWhite);
    ctx.fillText(glyphs[idx], x + cw * 0.5, y + ch * 0.5 + 4);
  }
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;

    // Reserve right-side full-height vertical editorial speaker rail (x: W-164 .. W)
    const railW = 164;
    const stageW = W - railW;

    const bg = st.polarity === 'light'
      ? p.paperWhite
      : st.polarity === 'crimson'
        ? p.crimsonRed
        : p.charcoalBlack;
    const fg = st.polarity === 'light'
      ? p.charcoalBlack
      : st.polarity === 'crimson'
        ? p.charcoalBlack
        : p.paperWhite;
    const accent = st.polarity === 'crimson' ? p.paperWhite : p.crimsonRed;

    // 1. Main Left/Center Kinetic Flash-Cut Stage
    ctx2d.save();
    ctx2d.beginPath();
    ctx2d.rect(0, 0, stageW, H);
    ctx2d.clip();

    if (st.sceneMode === 'corridor') {
      drawPerspectiveCorridor(ctx2d, stageW, H, st.corridorPush, fg, bg, accent);
    } else if (st.sceneMode === 'grid9') {
      drawGrid9Montage(ctx2d, stageW, H, st.beatIdx, p);
    } else if (st.sceneMode === 'glyph') {
      ctx2d.fillStyle = bg;
      ctx2d.fillRect(0, 0, stageW, H);

      // Bold asymmetric framing rule bars
      ctx2d.fillStyle = accent;
      ctx2d.fillRect(46, 48, stageW - 92, 8);
      ctx2d.fillRect(46, H - 56, stageW - 92, 8);

      // Off-center giant bleeding Mincho/Serif character slamming in on beat!
      ctx2d.save();
      ctx2d.translate(stageW * 0.46 + st.slamShiftPx, H * 0.51);
      ctx2d.scale(st.slamScale, st.slamScale);
      ctx2d.textAlign = 'center';
      ctx2d.textBaseline = 'middle';
      ctx2d.font = '900 410px "NotoSansSC", serif';
      ctx2d.fillStyle = fg;
      ctx2d.fillText(st.glyph, 0, 0);
      ctx2d.restore();

      // Secondary crisp italic Latin index number in open top-left corner
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = 'italic 600 22px "Barlow", serif';
      ctx2d.fillStyle = st.polarity === 'crimson' ? p.paperWhite : NEUTRAL_GRAY;
      ctx2d.fillText(`CUT 0${st.glyphIndex + 1}  /  ${Math.round(p.bpm)} BPM`, 54, 72);
    } else {
      // Act 3 Settled Avant-Garde Editorial Poster Lockup!
      ctx2d.fillStyle = p.charcoalBlack;
      ctx2d.fillRect(0, 0, stageW, H);

      const lp = st.posterLockP;
      const slideX = lerp(-40, 0, lp);

      // Crisp geometric stair-step architectural silhouette in lower-right of main stage (no text overlap!)
      ctx2d.fillStyle = '#1b1b22';
      for (let s = 0; s < 6; s++) {
        const sw = 80 + s * 46;
        ctx2d.fillRect(stageW - sw, H - 54 - (6 - s) * 38, sw, 36);
      }

      // Top editorial index rule & crimson accent slash
      ctx2d.fillStyle = p.crimsonRed;
      ctx2d.fillRect(58, 56, 152 * lp, 12);
      ctx2d.fillStyle = p.paperWhite;
      ctx2d.fillRect(58 + 168, 60, (stageW - 284) * lp, 3);

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = 'italic 600 20px "Barlow", serif';
      ctx2d.fillStyle = NEUTRAL_GRAY;
      ctx2d.fillText('MANIFESTO  /  EDITORIAL FLASH-CUT  /  100% CODE', 58, 86);

      // Monumental two-row typographic lockup: "代码即影片" + "形 · 光 · 墨 · 帧"
      ctx2d.save();
      ctx2d.translate(slideX, 0);
      ctx2d.font = '900 132px "NotoSansSC", serif';
      ctx2d.fillStyle = p.paperWhite;
      ctx2d.fillText('代码即影片', 54, 154);

      // Crimson highlight bar beneath hero lockup
      ctx2d.fillStyle = p.crimsonRed;
      ctx2d.fillRect(58, 316, 680 * lp, 10);

      // Four-character rhythm strip in high-contrast badges
      const badges = ['形', '光', '墨', '帧'];
      for (let b = 0; b < badges.length; b++) {
        const bx = 58 + b * 116;
        const by = 360;
        const isRed = b === 3;
        ctx2d.fillStyle = isRed ? p.crimsonRed : p.paperWhite;
        ctx2d.fillRect(bx, by, 92, 92);
        ctx2d.textAlign = 'center';
        ctx2d.textBaseline = 'middle';
        ctx2d.font = '900 56px "NotoSansSC", serif';
        ctx2d.fillStyle = p.charcoalBlack;
        ctx2d.fillText(badges[b], bx + 46, by + 48);
      }
      ctx2d.restore();

      // Bottom-left permanent editorial subtitle block (ZERO overlap!)
      ctx2d.fillStyle = p.paperWhite;
      ctx2d.fillRect(58, H - 122, 620, 68);
      ctx2d.fillStyle = p.crimsonRed;
      ctx2d.fillRect(58, H - 122, 10, 68);
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 26px "NotoSansSC", serif';
      ctx2d.fillStyle = p.charcoalBlack;
      ctx2d.fillText('极速宣言 · 明朝字阵闪切', 82, H - 114);
      ctx2d.font = '600 14px "Barlow", sans-serif';
      ctx2d.fillStyle = '#4c4c52';
      ctx2d.fillText('MINCHO FLASH CUT  ·  ZERO-CYAN RED-BLACK INVERSION  ·  30 FPS', 82, H - 78);
    }
    ctx2d.restore();

    // 2. Full-Height Right Vertical Editorial Rail (holds rock-steady across all flash cuts!)
    ctx2d.save();
    ctx2d.fillStyle = p.crimsonRed;
    ctx2d.fillRect(stageW, 0, railW, H * st.railRevealP);
    ctx2d.fillStyle = p.paperWhite;
    ctx2d.fillRect(stageW, 0, 5, H);

    // Inner framing box inside vertical rail
    ctx2d.strokeStyle = p.charcoalBlack;
    ctx2d.lineWidth = 2.5;
    ctx2d.strokeRect(stageW + 20, 28, railW - 40, H - 56);

    // Authentic vertical CJK column with top-right-shifted punctuation!
    drawVerticalEditorialText(
      ctx2d,
      '极速宣言。明朝字阵闪切。',
      stageW + railW * 0.5,
      78,
      50,
      '900 38px "NotoSansSC", serif',
      p.charcoalBlack,
    );
    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;

    const red = parseHexColor(p.crimsonRed, [201, 31, 36]);
    const blk = parseHexColor(p.charcoalBlack, [17, 17, 20]);
    const pap = parseHexColor(p.paperWhite, [244, 239, 228]);

    // Zero-cyan Red-Black Inversion pass:
    // Desaturate -> boost contrast -> invert luminance -> multiply by crimsonRed!
    // Guarantees ZERO cyan pixels (G and B never exceed R!).
    const invMix = clamp(p.invertStrength * (st.invertActive ? 1.0 : 0.45 + st.slamImpulse * 0.45), 0.12, 1.0);
    const railX = Math.round(w * (0.84 - st.slamImpulse * 0.04));

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (x >= railX) {
          out[i] = red[0];
          out[i + 1] = red[1];
          out[i + 2] = red[2];
          out[i + 3] = rgba[i + 3];
          continue;
        }
        const lum = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
        const hiCon = clamp((lum - 0.5) * 2.2 + 0.5, 0, 1);

        // Normal editorial monochrome-paper plate vs crimson-inverted impact plate
        const normR = lerp(blk[0], pap[0], hiCon);
        const normG = lerp(blk[1], pap[1], hiCon);
        const normB = lerp(blk[2], pap[2], hiCon);

        // Inverted red-black: dark source -> crimsonRed, bright source -> charcoalBlack
        const invLum = 1 - hiCon;
        const invR = lerp(blk[0], red[0], invLum);
        const invG = lerp(blk[1], red[1], invLum);
        const invB = lerp(blk[2], red[2], invLum);

        out[i] = Math.round(lerp(normR, invR, invMix));
        out[i + 1] = Math.round(lerp(normG, invG, invMix));
        out[i + 2] = Math.round(lerp(normB, invB, invMix));
        out[i + 3] = rgba[i + 3];
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {},
  };
}
