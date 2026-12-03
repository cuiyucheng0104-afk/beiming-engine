// bm/formula-grid-sheet comp implementation:
// 100% pure-code 10s film "算表韵律 · 单元格波纹矩阵" + wide-cell conditional-formatting pixel grid filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp } from '../../_style-lib/noise.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const CHROME_BG = '#eae9e4';
const CHROME_BORDER = '#c3c1b8';
const GRID_LINE = '#dcdad2';
const CELL_WHITE = '#fcfcf9';
const INK_TEXT = '#1b1d21';
const ROWS = 18;

function colLetter(idx) {
  return String.fromCharCode(65 + (idx % 26));
}

function rgbStr(rgb) {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

/** Map normalized heatwave value [0..1] into emerald -> amber -> coral conditional format palette. */
function sampleHeatColor(val, emRgb, amRgb, coRgb) {
  const v = clamp(val, 0, 1);
  if (v < 0.5) return mixRgb(emRgb, amRgb, v * 2);
  return mixRgb(amRgb, coRgb, (v - 0.5) * 2);
}

/** Compute prefix-sum column X positions (including dynamic hidden/unhidden column I!). */
function computeColumnLayout(cols, gridX, gridW, unhideColI) {
  const weights = new Float64Array(cols);
  let totalW = 0;
  const hiddenIdx = Math.min(cols - 1, 8); // Column I
  for (let c = 0; c < cols; c++) {
    const w = c === hiddenIdx ? lerp(0.08, 1.0, unhideColI) : 1.0;
    weights[c] = w;
    totalW += w;
  }
  const xs = new Float64Array(cols + 1);
  let acc = gridX;
  for (let c = 0; c < cols; c++) {
    xs[c] = acc;
    acc += (weights[c] / totalW) * gridW;
  }
  xs[cols] = gridX + gridW;
  return xs;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const cols = p.cols;
    const emRgb = parseHexColor(p.emeraldColor, [42, 168, 118]);
    const amRgb = parseHexColor(p.amberColor, [229, 163, 36]);
    const coRgb = parseHexColor(p.coralColor, [217, 80, 59]);

    ctx2d.save();
    ctx2d.fillStyle = CHROME_BG;
    ctx2d.fillRect(0, 0, W, H);

    // 1. Generic hand-crafted spreadsheet window top title bar (ZERO commercial brand colors!)
    const titleH = 34;
    const formulaH = 36;
    const colHdrH = 26;
    const statusH = 30;
    const rowHdrW = 46;

    ctx2d.fillStyle = '#2c3038';
    ctx2d.fillRect(0, 0, W, titleH);
    // Window control dots (neutral monochrome)
    for (let k = 0; k < 3; k++) {
      ctx2d.fillStyle = k === 0 ? '#7a8290' : '#575e6b';
      ctx2d.beginPath();
      ctx2d.arc(20 + k * 18, titleH * 0.5, 5, 0, Math.PI * 2);
      ctx2d.fill();
    }
    ctx2d.fillStyle = '#f2f1ec';
    ctx2d.font = '600 14px "NotoSansSC", "Barlow", sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText('算表韵律 · 单元格波纹矩阵.sheet  [24 FPS]', W * 0.5, titleH * 0.5);

    // 2. Formula Bar (Name Box + fx badge + live typed formula)
    const fbY = titleH;
    ctx2d.fillStyle = '#f5f4f0';
    ctx2d.fillRect(0, fbY, W, formulaH);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.lineWidth = 1;
    ctx2d.beginPath();
    ctx2d.moveTo(0, fbY + formulaH);
    ctx2d.lineTo(W, fbY + formulaH);
    ctx2d.stroke();

    // Name box showing active discrete cell address
    const cellAddr = `${colLetter(st.cursorCol)}${st.cursorRow + 1}`;
    ctx2d.fillStyle = CELL_WHITE;
    ctx2d.fillRect(10, fbY + 5, 68, formulaH - 10);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.strokeRect(10, fbY + 5, 68, formulaH - 10);
    ctx2d.fillStyle = INK_TEXT;
    ctx2d.font = '700 15px "Barlow", monospace';
    ctx2d.textAlign = 'center';
    ctx2d.fillText(cellAddr, 44, fbY + formulaH * 0.5);

    // fx pill
    ctx2d.fillStyle = '#5c6470';
    ctx2d.font = 'italic 700 15px serif';
    ctx2d.fillText('fx', 98, fbY + formulaH * 0.5);

    // Formula input box
    ctx2d.fillStyle = CELL_WHITE;
    ctx2d.fillRect(118, fbY + 5, W - 130, formulaH - 10);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.strokeRect(118, fbY + 5, W - 130, formulaH - 10);
    ctx2d.fillStyle = '#183d6b';
    ctx2d.font = '600 15px "Barlow", monospace';
    ctx2d.textAlign = 'left';
    ctx2d.fillText(st.formulaText, 128, fbY + formulaH * 0.5);

    // 3. Grid geometry with Prefix-Sum variable column widths!
    const gridX = rowHdrW;
    const gridY = fbY + formulaH + colHdrH;
    const gridW = W - rowHdrW;
    const gridH = H - gridY - statusH;
    const rowH = gridH / ROWS;
    const colXs = computeColumnLayout(cols, gridX, gridW, st.unhideColI);

    // Column Headers A..P
    ctx2d.fillStyle = CHROME_BG;
    ctx2d.fillRect(0, fbY + formulaH, W, colHdrH);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.strokeRect(0, fbY + formulaH, rowHdrW, colHdrH);
    for (let c = 0; c < cols; c++) {
      const x0 = colXs[c];
      const cw = colXs[c + 1] - x0;
      const isActive = c === st.cursorCol;
      ctx2d.fillStyle = isActive ? '#d8e3dc' : CHROME_BG;
      ctx2d.fillRect(x0, fbY + formulaH, cw, colHdrH);
      ctx2d.strokeStyle = CHROME_BORDER;
      ctx2d.strokeRect(x0, fbY + formulaH, cw, colHdrH);
      if (cw > 18) {
        ctx2d.fillStyle = isActive ? '#103526' : '#434852';
        ctx2d.font = '700 13px "Barlow", sans-serif';
        ctx2d.textAlign = 'center';
        ctx2d.fillText(colLetter(c), x0 + cw * 0.5, fbY + formulaH + colHdrH * 0.5);
      }
    }

    // Row Headers 1..18
    for (let r = 0; r < ROWS; r++) {
      const y0 = gridY + r * rowH;
      const isActive = r === st.cursorRow;
      ctx2d.fillStyle = isActive ? '#d8e3dc' : CHROME_BG;
      ctx2d.fillRect(0, y0, rowHdrW, rowH);
      ctx2d.strokeStyle = CHROME_BORDER;
      ctx2d.strokeRect(0, y0, rowHdrW, rowH);
      ctx2d.fillStyle = isActive ? '#103526' : '#434852';
      ctx2d.font = '600 12px "Barlow", monospace';
      ctx2d.textAlign = 'center';
      ctx2d.fillText(String(r + 1), rowHdrW * 0.5, y0 + rowH * 0.5);
    }

    // 4. Live Spreadsheet Cells: Conditional-Formatting Heatwave Ripple + Discrete Bar-Chart Sort!
    let liveSum = 0;
    let livePeak = 0;
    let activeCells = 0;
    const centerC = cols * 0.5;
    const centerR = ROWS * 0.5;

    // Precompute unsorted vs sorted column bar heights for Act 2 discrete sort
    const unsortedHeights = [5, 12, 3, 14, 7, 11, 4, 15, 9, 6, 13, 8, 10, 4, 12, 6, 11, 5, 13, 7];

    for (let r = 0; r < ROWS; r++) {
      const y0 = gridY + r * rowH;
      for (let c = 0; c < cols; c++) {
        const x0 = colXs[c];
        const cw = colXs[c + 1] - x0;
        const dist = Math.hypot((c - centerC) * 0.9, (r - centerR) * 1.15);
        const wave = 0.5 + 0.5 * Math.sin(r * 0.4 + c * 0.3 - st.wavePhase);

        // Discrete sort bar height per column during Act 2
        const rawH = unsortedHeights[c % unsortedHeights.length];
        const sortedH = Math.round(lerp(3, 15, c / Math.max(1, cols - 1)));
        const curBarH = Math.round(lerp(rawH, sortedH, st.sortP));
        const inBar = (ROWS - 1 - r) < curBarH;

        const triggered = dist <= st.rippleRadius;
        const justTriggered = Math.abs(dist - st.rippleRadius) < 1.3 && st.rippleRadius > 0.2;

        let fillStyle = CELL_WHITE;
        let textColor = '#5b6068';
        let numVal = wave * 99.4;

        if (triggered) {
          activeCells++;
          const barBoost = st.act >= 2 ? (inBar ? 0.22 : -0.18) : 0;
          const v = clamp(wave * 0.82 + barBoost, 0, 1);
          numVal = v * 99.4;
          liveSum += numVal;
          if (numVal > livePeak) livePeak = numVal;

          if (justTriggered || st.enterFlash > 0.35) {
            fillStyle = '#ffffff';
            textColor = INK_TEXT;
          } else if (st.act >= 2 && !inBar && st.sortP > 0.1) {
            // Crisp white negative space above sorted bar columns
            fillStyle = '#f6f5f0';
            textColor = '#8f949c';
          } else {
            const colRgb = sampleHeatColor(v, emRgb, amRgb, coRgb);
            fillStyle = rgbStr(colRgb);
            textColor = v > 0.32 && v < 0.72 ? '#1d1c17' : '#ffffff';
          }
        }

        ctx2d.fillStyle = fillStyle;
        ctx2d.fillRect(x0, y0, cw, rowH);
        ctx2d.strokeStyle = triggered ? 'rgba(24, 28, 34, 0.18)' : GRID_LINE;
        ctx2d.lineWidth = 1;
        ctx2d.strokeRect(x0, y0, cw, rowH);

        // Draw crisp cell numeric value or '####' if column is too narrow (un-hiding column I!)
        if (cw >= 16) {
          ctx2d.fillStyle = textColor;
          ctx2d.font = '600 11px "Barlow", monospace';
          ctx2d.textAlign = 'right';
          ctx2d.textBaseline = 'middle';
          const label = cw < 38 ? '###' : numVal.toFixed(1);
          ctx2d.fillText(label, x0 + cw - 6, y0 + rowH * 0.5);
        }
      }
    }

    // 5. Act 3 Merged-Cell Title Stage (B2:I5) & Merged Summary Metrics Block (K12:O15)
    if (st.heroMergeP > 0.02) {
      const mC0 = 1, mC1 = Math.min(cols - 1, 9);
      const mR0 = 1, mR1 = 5;
      const mx = colXs[mC0];
      const my = gridY + mR0 * rowH;
      const mw = (colXs[mC1] - mx) * st.heroMergeP;
      const mh = (mR1 - mR0) * rowH;

      ctx2d.save();
      ctx2d.beginPath();
      ctx2d.rect(mx - 2, my - 2, mw + 4, mh + 4);
      ctx2d.clip();
      ctx2d.fillStyle = '#fbfaf5';
      ctx2d.fillRect(mx, my, colXs[mC1] - mx, mh);
      ctx2d.strokeStyle = INK_TEXT;
      ctx2d.lineWidth = 2.6;
      ctx2d.strokeRect(mx, my, colXs[mC1] - mx, mh);
      // Colored conditional reference left stripe
      ctx2d.fillStyle = p.emeraldColor;
      ctx2d.fillRect(mx, my, 8, mh);

      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillStyle = INK_TEXT;
      ctx2d.font = '700 36px "NotoSansSC", sans-serif';
      ctx2d.fillText('算表韵律 · 单元格波纹矩阵', mx + 24, my + 20);
      ctx2d.fillStyle = '#4e5560';
      ctx2d.font = '600 15px "Barlow", sans-serif';
      ctx2d.fillText('FORMULA GRID SHEET  ·  PREFIX-SUM COLUMNS & DISCRETE CELL HOPS', mx + 26, my + 72);
      ctx2d.restore();

      // Merged KPI summary cell (K12:O15)
      if (cols >= 12) {
        const kC0 = cols - 6, kC1 = cols - 1;
        const kR0 = 11, kR1 = 15;
        const kx = colXs[kC0];
        const ky = gridY + kR0 * rowH;
        const kw = colXs[kC1] - kx;
        const kh = (kR1 - kR0) * rowH;
        ctx2d.save();
        ctx2d.globalAlpha = st.heroMergeP;
        ctx2d.fillStyle = '#1f242c';
        ctx2d.fillRect(kx, ky, kw, kh);
        ctx2d.strokeStyle = p.amberColor;
        ctx2d.lineWidth = 2.4;
        ctx2d.strokeRect(kx, ky, kw, kh);
        ctx2d.textAlign = 'left';
        ctx2d.textBaseline = 'top';
        ctx2d.fillStyle = p.amberColor;
        ctx2d.font = '700 13px "Barlow", monospace';
        ctx2d.fillText('MERGED KPI · LIVE MATRIX', kx + 16, ky + 14);
        ctx2d.fillStyle = '#ffffff';
        ctx2d.font = '700 30px "Barlow", monospace';
        ctx2d.fillText(`PEAK ${livePeak.toFixed(1)}`, kx + 16, ky + 40);
        ctx2d.fillStyle = '#b9c2cf';
        ctx2d.font = '600 14px "Barlow", monospace';
        ctx2d.fillText(`GRID ${cols}x${ROWS}  ·  SORT ${st.sortStep}/8`, kx + 16, ky + 84);
        ctx2d.restore();
      }
    }

    // 6. Active Cell Selection Cursor Box + Fill Handle (strictly snapped to discrete cell!)
    const cx0 = colXs[st.cursorCol];
    const cw0 = colXs[st.cursorCol + 1] - cx0;
    const cy0 = gridY + st.cursorRow * rowH;
    ctx2d.save();
    ctx2d.strokeStyle = INK_TEXT;
    ctx2d.lineWidth = 3;
    ctx2d.strokeRect(cx0, cy0, cw0, rowH);
    // Corner fill handle square
    ctx2d.fillStyle = INK_TEXT;
    ctx2d.fillRect(cx0 + cw0 - 5, cy0 + rowH - 5, 9, 9);
    ctx2d.restore();

    // 7. Act 3 Pale-Yellow Cell Comment Callout with Red Corner Triangle (bottom-left)
    if (st.commentIn > 0.02) {
      const bx = gridX + 18;
      const by = gridY + 14 * rowH + 4;
      const bw = 390;
      const bh = 74;
      ctx2d.save();
      ctx2d.globalAlpha = st.commentIn;
      ctx2d.fillStyle = '#fdf4c8';
      ctx2d.fillRect(bx, by, bw, bh);
      ctx2d.strokeStyle = '#9e8f56';
      ctx2d.lineWidth = 1.6;
      ctx2d.strokeRect(bx, by, bw, bh);
      // Signature red spreadsheet comment corner triangle
      ctx2d.fillStyle = p.coralColor;
      ctx2d.beginPath();
      ctx2d.moveTo(bx + bw - 14, by);
      ctx2d.lineTo(bx + bw, by);
      ctx2d.lineTo(bx + bw, by + 14);
      ctx2d.closePath();
      ctx2d.fill();

      ctx2d.fillStyle = INK_TEXT;
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.font = '700 20px "NotoSansSC", sans-serif';
      ctx2d.fillText('批注: 前缀和列宽 · 离散格跳重组', bx + 16, by + 12);
      ctx2d.fillStyle = '#5c553b';
      ctx2d.font = '600 13px "Barlow", monospace';
      ctx2d.fillText('CONDITIONAL FORMAT: EMERALD -> AMBER -> CORAL', bx + 16, by + 44);
      ctx2d.restore();
    }

    // 8. Bottom Spreadsheet Status Bar with live COUNT / SUM / AVG
    const sbY = H - statusH;
    ctx2d.fillStyle = CHROME_BG;
    ctx2d.fillRect(0, sbY, W, statusH);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.beginPath();
    ctx2d.moveTo(0, sbY);
    ctx2d.lineTo(W, sbY);
    ctx2d.stroke();

    // Sheet tab pill
    ctx2d.fillStyle = CELL_WHITE;
    ctx2d.fillRect(14, sbY, 122, statusH - 4);
    ctx2d.strokeStyle = CHROME_BORDER;
    ctx2d.strokeRect(14, sbY, 122, statusH - 4);
    ctx2d.fillStyle = p.emeraldColor;
    ctx2d.fillRect(14, sbY + statusH - 7, 122, 3);
    ctx2d.fillStyle = INK_TEXT;
    ctx2d.font = '700 13px "NotoSansSC", sans-serif';
    ctx2d.textAlign = 'center';
    ctx2d.textBaseline = 'middle';
    ctx2d.fillText('Sheet1 · 波纹', 75, sbY + statusH * 0.48);

    const avgVal = activeCells > 0 ? liveSum / activeCells : 0;
    ctx2d.fillStyle = '#404650';
    ctx2d.font = '600 13px "Barlow", monospace';
    ctx2d.textAlign = 'right';
    ctx2d.fillText(
      `COUNT: ${activeCells}   |   SUM: ${liveSum.toFixed(1)}   |   AVG: ${avgVal.toFixed(1)}   |   100%`,
      W - 22,
      sbY + statusH * 0.5,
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
    const emRgb = parseHexColor(p.emeraldColor, [42, 168, 118]);
    const amRgb = parseHexColor(p.amberColor, [229, 163, 36]);
    const coRgb = parseHexColor(p.coralColor, [217, 80, 59]);

    // Wide spreadsheet cells (~2.5:1 aspect ratio) driven by cols
    const cellW = Math.max(3, Math.floor(w / Math.max(4, Math.min(p.cols, Math.floor(w / 3)))));
    const cellH = Math.max(2, Math.round(cellW * 0.45));
    const nCols = Math.ceil(w / cellW);
    const nRows = Math.ceil(h / cellH);
    const actC = st.cursorCol % Math.max(1, nCols);
    const actR = st.cursorRow % Math.max(1, nRows);

    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      const rIdx = Math.floor(y / cellH);
      const onHLine = (y % cellH) === 0;
      const sy = Math.min(h - 1, rIdx * cellH + (cellH >> 1));
      for (let x = 0; x < w; x++) {
        const cIdx = Math.floor(x / cellW);
        const onVLine = (x % cellW) === 0;
        const sx = Math.min(w - 1, cIdx * cellW + (cellW >> 1));
        const si = (sy * w + sx) * 4;
        const i = (y * w + x) * 4;

        const lum = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);
        const wave = 0.5 + 0.5 * Math.sin(rIdx * 0.4 + cIdx * 0.3 - st.wavePhase);
        const heat = clamp(lum * 0.72 + wave * 0.28, 0, 1);
        const col = sampleHeatColor(heat, emRgb, amRgb, coRgb);

        const isCursorCell = cIdx === actC && rIdx === actR;
        const isCursorBorder = isCursorCell && (
          x === cIdx * cellW || x === Math.min(w - 1, (cIdx + 1) * cellW - 1)
          || y === rIdx * cellH || y === Math.min(h - 1, (rIdx + 1) * cellH - 1)
        );

        if (isCursorBorder) {
          out[i] = 24; out[i + 1] = 26; out[i + 2] = 30;
        } else if (onHLine || onVLine) {
          out[i] = Math.round(col[0] * 0.72);
          out[i + 1] = Math.round(col[1] * 0.72);
          out[i + 2] = Math.round(col[2] * 0.72);
        } else {
          out[i] = col[0];
          out[i + 1] = col[1];
          out[i + 2] = col[2];
        }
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
