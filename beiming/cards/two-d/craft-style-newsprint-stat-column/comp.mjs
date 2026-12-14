// 来源：本文件参考 肖雄 sy-style-100 固定快照里 17-editorial 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/17-editorial/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/newsprint-stat-column comp implementation:
// 10s pure-code 1280x720 broadsheet data-journalism film + deterministic newsprint ink pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, paperGrain as samplePaperGrain, smoothstep } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID,
  EDITION_COPY,
  evaluate,
  PARAMS_SPEC,
  SHEET_SIZE,
  VOYAGE_SERIES,
} from './evaluate.mjs';

const INK_PRIMARY = '#171513';
const INK_BODY = '#272420';
const INK_SUB = '#3c3832';
const INK_MUTED = '#7d776b';
const RULE_FAINT = 'rgba(23, 21, 19, 0.14)';
const WAFFLE_EMPTY = 'rgba(23, 21, 19, 0.12)';
const SHEET_BAKE_SCALE = 1.6;
const MARGIN_X = 76;

const VECTOR_PUNCT = new Set(['，', '。', '；', '：']);

// Clean geometric uppercase strokes for the masthead Latin subtitle (zero system fonts).
const CAPS_STROKES = Object.freeze({
  A: [[[0.08, 1], [0.5, 0], [0.92, 1]], [[0.24, 0.66], [0.76, 0.66]]],
  B: [[[0.14, 1], [0.14, 0], [0.64, 0], [0.82, 0.11], [0.82, 0.36], [0.64, 0.48], [0.14, 0.48]], [[0.64, 0.48], [0.86, 0.60], [0.86, 0.87], [0.66, 1], [0.14, 1]]],
  C: [[[0.86, 0.18], [0.68, 0.02], [0.36, 0.02], [0.14, 0.24], [0.14, 0.76], [0.36, 0.98], [0.68, 0.98], [0.86, 0.82]]],
  D: [[[0.14, 1], [0.14, 0], [0.58, 0], [0.84, 0.22], [0.84, 0.78], [0.58, 1], [0.14, 1]]],
  E: [[[0.82, 0], [0.16, 0], [0.16, 1], [0.84, 1]], [[0.16, 0.49], [0.72, 0.49]]],
  G: [[[0.86, 0.18], [0.68, 0.02], [0.36, 0.02], [0.14, 0.24], [0.14, 0.76], [0.36, 0.98], [0.72, 0.98], [0.86, 0.82], [0.86, 0.54], [0.52, 0.54]]],
  H: [[[0.16, 0], [0.16, 1]], [[0.84, 0], [0.84, 1]], [[0.16, 0.49], [0.84, 0.49]]],
  I: [[[0.5, 0], [0.5, 1]], [[0.28, 0], [0.72, 0]], [[0.28, 1], [0.72, 1]]],
  M: [[[0.10, 1], [0.10, 0], [0.50, 0.62], [0.90, 0], [0.90, 1]]],
  N: [[[0.16, 1], [0.16, 0], [0.84, 1], [0.84, 0]]],
  P: [[[0.16, 1], [0.16, 0], [0.66, 0], [0.84, 0.13], [0.84, 0.42], [0.66, 0.54], [0.16, 0.54]]],
  R: [[[0.16, 1], [0.16, 0], [0.64, 0], [0.84, 0.13], [0.84, 0.40], [0.64, 0.52], [0.16, 0.52]], [[0.56, 0.52], [0.86, 1]]],
  S: [[[0.82, 0.14], [0.66, 0.02], [0.34, 0.02], [0.16, 0.15], [0.16, 0.36], [0.34, 0.47], [0.68, 0.53], [0.84, 0.65], [0.84, 0.86], [0.66, 0.98], [0.32, 0.98], [0.14, 0.85]]],
  T: [[[0.08, 0], [0.92, 0]], [[0.50, 0], [0.50, 1]]],
});

function makeOffscreenCanvas(ctx, w, h) {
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

function rgbaCss(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(alpha, 0, 1).toFixed(4)})`;
}

function drawVectorCapsCentered(ctx, text, cx, baselineY, capH, tracking, lineW, color) {
  const charW = capH * 0.68;
  const totalW = text.length * charW + Math.max(0, text.length - 1) * tracking;
  let x = cx - totalW * 0.5;
  const topY = baselineY - capH;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineW;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const strokes = CAPS_STROKES[ch];
    if (strokes) {
      for (const poly of strokes) {
        ctx.beginPath();
        for (let k = 0; k < poly.length; k++) {
          const px = x + poly[k][0] * charW;
          const py = topY + poly[k][1] * capH;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    x += charW + tracking;
  }
  ctx.restore();
}

function drawVectorPunct(ctx, ch, x, baselineY, fontSize, color) {
  const adv = ch === '：' ? fontSize * 0.62 : fontSize * 0.68;
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  if (ch === '，') {
    const cx = x + fontSize * 0.22;
    const cy = baselineY - fontSize * 0.08;
    const r = fontSize * 0.088;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.85, cy + r * 0.15);
    ctx.quadraticCurveTo(cx + r * 0.6, cy + r * 2.1, cx - r * 1.15, cy + r * 2.55);
    ctx.quadraticCurveTo(cx - r * 0.1, cy + r * 1.45, cx - r * 0.25, cy + r * 0.55);
    ctx.closePath();
    ctx.fill();
  } else if (ch === '。') {
    const cx = x + fontSize * 0.26;
    const cy = baselineY - fontSize * 0.11;
    ctx.lineWidth = Math.max(1.5, fontSize * 0.075);
    ctx.beginPath();
    ctx.arc(cx, cy, fontSize * 0.135, 0, Math.PI * 2);
    ctx.stroke();
  } else if (ch === '；') {
    const cx = x + fontSize * 0.22;
    const r = fontSize * 0.078;
    ctx.beginPath();
    ctx.arc(cx, baselineY - fontSize * 0.42, r, 0, Math.PI * 2);
    ctx.fill();
    const cy = baselineY - fontSize * 0.11;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.8, cy + r * 0.1);
    ctx.quadraticCurveTo(cx + r * 0.5, cy + r * 2.0, cx - r * 1.1, cy + r * 2.45);
    ctx.quadraticCurveTo(cx - r * 0.1, cy + r * 1.4, cx - r * 0.2, cy + r * 0.5);
    ctx.closePath();
    ctx.fill();
  } else if (ch === '：') {
    const cx = x + fontSize * 0.24;
    const r = fontSize * 0.075;
    ctx.beginPath();
    ctx.arc(cx, baselineY - fontSize * 0.44, r, 0, Math.PI * 2);
    ctx.arc(cx, baselineY - fontSize * 0.12, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  return adv;
}

function measureTypeset(ctx, text, fontSize, fontSpec) {
  ctx.font = fontSpec;
  let total = 0;
  let run = '';
  for (const ch of text) {
    if (VECTOR_PUNCT.has(ch)) {
      if (run) {
        total += ctx.measureText(run).width;
        run = '';
      }
      total += ch === '：' ? fontSize * 0.62 : fontSize * 0.68;
    } else {
      run += ch;
    }
  }
  if (run) total += ctx.measureText(run).width;
  return total;
}

function drawTypeset(ctx, text, x, baselineY, fontSize, fontSpec, color) {
  ctx.save();
  ctx.font = fontSpec;
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  let curX = x;
  let run = '';
  const flush = () => {
    if (!run) return;
    ctx.fillText(run, curX, baselineY);
    curX += ctx.measureText(run).width;
    run = '';
  };
  for (const ch of text) {
    if (VECTOR_PUNCT.has(ch)) {
      flush();
      curX += drawVectorPunct(ctx, ch, curX, baselineY, fontSize, color);
    } else {
      run += ch;
    }
  }
  flush();
  ctx.restore();
  return curX - x;
}

function tokenizeForWrap(text) {
  const tokens = [];
  let asciiBuf = '';
  for (const ch of text) {
    if (/[0-9A-Za-z%.]/.test(ch)) {
      asciiBuf += ch;
    } else {
      if (asciiBuf) {
        tokens.push(asciiBuf);
        asciiBuf = '';
      }
      tokens.push(ch);
    }
  }
  if (asciiBuf) tokens.push(asciiBuf);
  return tokens;
}

function wrapTypeset(ctx, text, maxW, fontSize, fontSpec) {
  const tokens = tokenizeForWrap(text);
  const lines = [];
  let line = '';
  for (const tok of tokens) {
    // Avoid leading space at the start of a wrapped line
    if (!line && tok === ' ') continue;
    const cand = line + tok;
    if (line && measureTypeset(ctx, cand, fontSize, fontSpec) > maxW) {
      if (tok.length === 1 && VECTOR_PUNCT.has(tok)
        && measureTypeset(ctx, cand, fontSize, fontSpec) <= maxW + fontSize * 0.45) {
        lines.push(cand);
        line = '';
      } else {
        lines.push(line.trimEnd());
        line = tok === ' ' ? '' : tok;
      }
    } else {
      line = cand;
    }
  }
  if (line.trim()) lines.push(line.trimEnd());
  return lines;
}

function drawVectorMultiply(ctx, x, baselineY, height, strokeW, color) {
  const cy = baselineY - height * 0.42;
  const half = height * 0.30;
  const cx = x + half + strokeW * 0.4;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeW;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(cx - half, cy - half);
  ctx.lineTo(cx + half, cy + half);
  ctx.moveTo(cx + half, cy - half);
  ctx.lineTo(cx - half, cy + half);
  ctx.stroke();
  ctx.restore();
  return half * 2 + strokeW * 0.8;
}

function drawVectorOpenQuote(ctx, x, y, size, color) {
  ctx.save();
  ctx.fillStyle = color;
  const r = size * 0.185;
  for (let k = 0; k < 2; k++) {
    const ox = x + k * size * 0.44;
    const cy = y + size * 0.52;
    ctx.beginPath();
    ctx.arc(ox + r, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(ox + r * 0.08, cy - r * 0.15);
    ctx.bezierCurveTo(
      ox - r * 0.1, cy - r * 1.65,
      ox + r * 0.65, cy - r * 2.55,
      ox + r * 1.95, cy - r * 2.75,
    );
    ctx.lineTo(ox + r * 2.15, cy - r * 2.12);
    ctx.bezierCurveTo(
      ox + r * 1.32, cy - r * 1.85,
      ox + r * 0.98, cy - r * 1.15,
      ox + r * 1.38, cy - r * 0.55,
    );
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawHighlighterSweep(ctx, x, y, width, height, progress, markerRgb) {
  const u = clamp(progress, 0, 1);
  if (u <= 0.005) return;
  const span = width * u;
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = rgbaCss(markerRgb, 0.84);
  ctx.beginPath();
  ctx.moveTo(x - 2, y + 6);
  ctx.lineTo(x + span, y + 1);
  ctx.lineTo(x + span + 8, y + height - 2);
  ctx.lineTo(x - 6, y + height + 3);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function bakeBroadsheetCanvas(ctxRef, paperHex, accentHex) {
  const pw = SHEET_SIZE.width;
  const ph = SHEET_SIZE.height;
  const canvas = makeOffscreenCanvas(
    ctxRef,
    Math.round(pw * SHEET_BAKE_SCALE),
    Math.round(ph * SHEET_BAKE_SCALE),
  );
  if (!canvas) return null;
  const g = canvas.getContext('2d');
  g.setTransform(SHEET_BAKE_SCALE, 0, 0, SHEET_BAKE_SCALE, 0, 0);

  // 1. Newsprint sheet base + deterministic organic rag fibers
  g.fillStyle = paperHex;
  g.fillRect(0, 0, pw, ph);

  const fiberRng = makeRng('beiming-newsprint-fibers');
  for (let i = 0; i < 3200; i++) {
    const fx = fiberRng.range(0, pw);
    const fy = fiberRng.range(0, ph);
    const fw = fiberRng.range(1.2, 4.4);
    const fh = fiberRng.chance(0.78) ? 1.0 : fiberRng.range(1.2, 2.2);
    const alpha = fiberRng.range(0.008, 0.036);
    g.fillStyle = `rgba(92, 74, 46, ${alpha.toFixed(4)})`;
    g.fillRect(fx, fy, fw, fh);
  }
  // Faint paper-fold vertical press crease along page center (subtle broadsheet realism)
  const creaseGrad = g.createLinearGradient(pw * 0.5 - 26, 0, pw * 0.5 + 26, 0);
  creaseGrad.addColorStop(0, 'rgba(60, 48, 30, 0)');
  creaseGrad.addColorStop(0.5, 'rgba(60, 48, 30, 0.022)');
  creaseGrad.addColorStop(1, 'rgba(60, 48, 30, 0)');
  g.fillStyle = creaseGrad;
  g.fillRect(pw * 0.5 - 26, 332, 52, ph - 390);

  // 2. Masthead: MaShanZheng "北冥" + accent square seal dot + NotoSansSC 900 "远洋航书"
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  const brushFont = '400 134px "MaShanZheng"';
  const sansMastFont = '900 100px "NotoSansSC"';
  g.font = brushFont;
  const wBrush = g.measureText(EDITION_COPY.mastheadBrush).width;
  g.font = sansMastFont;
  const wSans = g.measureText(EDITION_COPY.mastheadSans).width;
  const gapMast = 32;
  const totalMastW = wBrush + gapMast + wSans;
  const mastX0 = (pw - totalMastW) * 0.5;
  const mastY = 178;

  g.fillStyle = INK_PRIMARY;
  g.font = brushFont;
  g.fillText(EDITION_COPY.mastheadBrush, mastX0, mastY + 6);

  // Small vermilion editorial diamond divider between calligraphy and bold title
  const divX = mastX0 + wBrush + gapMast * 0.5;
  const divY = mastY - 34;
  g.fillStyle = accentHex;
  g.save();
  g.translate(divX, divY);
  g.rotate(Math.PI * 0.25);
  g.fillRect(-6.5, -6.5, 13, 13);
  g.restore();

  g.fillStyle = INK_PRIMARY;
  g.font = sansMastFont;
  g.fillText(EDITION_COPY.mastheadSans, mastX0 + wBrush + gapMast, mastY);

  // Pure-vector tracked Latin subtitle under masthead (crisp at both close-up and full-page pull-back)
  drawVectorCapsCentered(g, EDITION_COPY.mastheadSubEn, pw * 0.5, 228, 16.5, 11.5, 2.5, INK_PRIMARY);

  // Classic double rule (thick over thin)
  g.fillStyle = INK_PRIMARY;
  g.fillRect(MARGIN_X, 254, pw - MARGIN_X * 2, 4.2);
  g.fillRect(MARGIN_X, 264, pw - MARGIN_X * 2, 1.5);

  // Issue date & folio bar
  const barY = 300;
  g.fillStyle = INK_MUTED;
  g.font = '500 20px "Barlow"';
  g.textAlign = 'left';
  g.fillText(EDITION_COPY.issueLeftDate, MARGIN_X, barY);
  const dateW = g.measureText(EDITION_COPY.issueLeftDate).width;
  drawTypeset(g, EDITION_COPY.issueLeftMeta, MARGIN_X + dateW, barY, 20, '500 20px "NotoSansSC"', INK_MUTED);

  const rightMetaW = measureTypeset(g, EDITION_COPY.issueRightMeta, 20, '500 20px "NotoSansSC"');
  drawTypeset(g, EDITION_COPY.issueRightMeta, pw - MARGIN_X - rightMetaW, barY, 20, '500 20px "NotoSansSC"', INK_MUTED);

  g.fillStyle = INK_PRIMARY;
  g.fillRect(MARGIN_X, 320, pw - MARGIN_X * 2, 1.5);

  // 3. Kicker + Giant Two-Line Headline + Deck + Byline (Left Hero Block)
  drawTypeset(g, EDITION_COPY.kicker, MARGIN_X, 404, 26, '700 26px "NotoSansSC"', accentHex);

  const hlFont = '900 132px "NotoSansSC"';
  drawTypeset(g, EDITION_COPY.headlineLine1, MARGIN_X - 4, 562, 132, hlFont, INK_PRIMARY);
  drawTypeset(g, EDITION_COPY.headlineLine2, MARGIN_X - 4, 722, 132, hlFont, INK_PRIMARY);

  // Two-line deck
  const deckFont = '400 31px "NotoSansSC"';
  drawTypeset(g, EDITION_COPY.deckLine1, MARGIN_X, 822, 31, deckFont, INK_SUB);
  drawTypeset(g, EDITION_COPY.deckLine2, MARGIN_X, 874, 31, deckFont, INK_SUB);

  // Byline (with MaShanZheng "北冥" seamlessly inline)
  const byY = 954;
  const byFont = '500 21px "NotoSansSC"';
  const wByPre = drawTypeset(g, EDITION_COPY.bylinePrefix, MARGIN_X, byY, 21, byFont, INK_MUTED);
  g.font = '400 25px "MaShanZheng"';
  g.fillStyle = INK_MUTED;
  g.fillText(EDITION_COPY.bylineBrush, MARGIN_X + wByPre, byY + 1);
  const wByBrush = g.measureText(EDITION_COPY.bylineBrush).width + 3;
  drawTypeset(g, EDITION_COPY.bylineSuffix, MARGIN_X + wByPre + wByBrush, byY, 21, byFont, INK_MUTED);

  // Main upper-body separator rule
  g.fillStyle = INK_PRIMARY;
  g.fillRect(MARGIN_X, 994, pw - MARGIN_X * 2, 1.6);

  // 4. Two-Column Editorial Body Copy (balanced left & right columns + 3-line vermilion drop cap)
  const colW = 656;
  const colLeftX = MARGIN_X;
  const colRightX = pw - MARGIN_X - colW;
  const bodySize = 26;
  const bodyFont = `400 ${bodySize}px "NotoSansSC"`;
  const lineH = 47;

  // Center column hairline rule
  g.fillStyle = RULE_FAINT;
  g.fillRect(pw * 0.5 - 0.5, 1028, 1.2, 1008);

  // Left column with giant 3-line vermilion drop cap "吴" (zero overlap with line 3!)
  let ly = 1072;
  EDITION_COPY.columns.left.forEach((para, idx) => {
    if (idx === 0) {
      const dropChar = para[0];
      const rest = para.slice(1);
      g.font = '900 116px "NotoSansSC"';
      g.fillStyle = accentHex;
      g.fillText(dropChar, colLeftX, ly + lineH * 2 - 4);
      const dropW = 128;
      const firstThree = wrapTypeset(g, rest, colW - dropW, bodySize, bodyFont);
      const headLines = firstThree.slice(0, 3);
      const tailText = firstThree.slice(3).join('');
      for (const ln of headLines) {
        drawTypeset(g, ln, colLeftX + dropW, ly, bodySize, bodyFont, INK_BODY);
        ly += lineH;
      }
      const tailLines = wrapTypeset(g, tailText, colW, bodySize, bodyFont);
      for (const ln of tailLines) {
        drawTypeset(g, ln, colLeftX, ly, bodySize, bodyFont, INK_BODY);
        ly += lineH;
      }
    } else {
      const indent = bodySize * 1.9;
      const firstChunk = wrapTypeset(g, para, colW - indent, bodySize, bodyFont);
      if (firstChunk.length > 0) {
        drawTypeset(g, firstChunk[0], colLeftX + indent, ly, bodySize, bodyFont, INK_BODY);
        ly += lineH;
        const remainder = firstChunk.slice(1).join('');
        for (const ln of wrapTypeset(g, remainder, colW, bodySize, bodyFont)) {
          drawTypeset(g, ln, colLeftX, ly, bodySize, bodyFont, INK_BODY);
          ly += lineH;
        }
      }
    }
    ly += 24;
  });

  // Right column upper section kicker + copy (balanced fullness above pull quote)
  drawTypeset(g, EDITION_COPY.columns.rightSubhead, colRightX, 1066, 22, '700 22px "NotoSansSC"', accentHex);
  let ry = 1114;
  EDITION_COPY.columns.rightUpper.forEach((para) => {
    const indent = bodySize * 1.9;
    const firstChunk = wrapTypeset(g, para, colW - indent, bodySize, bodyFont);
    if (firstChunk.length > 0) {
      drawTypeset(g, firstChunk[0], colRightX + indent, ry, bodySize, bodyFont, INK_BODY);
      ry += lineH;
      const remainder = firstChunk.slice(1).join('');
      for (const ln of wrapTypeset(g, remainder, colW, bodySize, bodyFont)) {
        drawTypeset(g, ln, colRightX, ry, bodySize, bodyFont, INK_BODY);
        ry += lineH;
      }
    }
    ry += 20;
  });

  // Subtle decorative horizontal divider separating upper copy from the pull-quote zone
  g.fillStyle = RULE_FAINT;
  g.fillRect(colRightX, 1546, colW, 1.2);

  // Right column lower continuation paragraph (below pull quote)
  let ryLow = 1882;
  EDITION_COPY.columns.rightLower.forEach((para) => {
    const indent = bodySize * 1.9;
    const firstChunk = wrapTypeset(g, para, colW - indent, bodySize, bodyFont);
    if (firstChunk.length > 0) {
      drawTypeset(g, firstChunk[0], colRightX + indent, ryLow, bodySize, bodyFont, INK_BODY);
      ryLow += lineH;
      const remainder = firstChunk.slice(1).join('');
      for (const ln of wrapTypeset(g, remainder, colW, bodySize, bodyFont)) {
        drawTypeset(g, ln, colRightX, ryLow, bodySize, bodyFont, INK_BODY);
        ryLow += lineH;
      }
    }
  });

  // 5. Lower graphics band rule + footer rule & editorial footnote
  g.fillStyle = INK_PRIMARY;
  g.fillRect(MARGIN_X, 2064, pw - MARGIN_X * 2, 1.8);
  g.fillStyle = RULE_FAINT;
  g.fillRect(MARGIN_X, 2444, pw - MARGIN_X * 2, 1.2);
  drawTypeset(g, EDITION_COPY.footnote, MARGIN_X, 2484, 19, '400 19px "NotoSansSC"', INK_MUTED);

  return canvas;
}

function drawComparisonChart(ctx, st, accentHex, accentRgb) {
  const alpha = st.chartBoxAlpha;
  if (alpha <= 0.005) return;

  const boxX = 1018;
  const boxY = 426;
  const boxW = 466;
  const boxH = 326;
  const count = VOYAGE_SERIES.guided.length;
  const maxKm = VOYAGE_SERIES.maxKm;
  const plotTop = boxY + 26;
  const plotH = boxH - 54;
  const plotBottom = plotTop + plotH;

  const pointAt = (series, i) => [
    boxX + (i / (count - 1)) * boxW,
    plotBottom - (series[i] / maxKm) * plotH,
  ];

  ctx.save();
  ctx.globalAlpha = alpha;

  // Chart header & subtitle
  drawTypeset(ctx, EDITION_COPY.chartTitle, boxX, boxY - 40, 24, '700 24px "NotoSansSC"', INK_PRIMARY);
  drawTypeset(ctx, EDITION_COPY.chartSubtitle, boxX, boxY - 12, 17, '400 17px "NotoSansSC"', INK_MUTED);

  // Horizontal gridlines + Y ticks
  ctx.strokeStyle = RULE_FAINT;
  ctx.lineWidth = 1.2;
  ctx.font = '500 15px "Barlow"';
  ctx.textBaseline = 'alphabetic';
  for (let v = 0; v <= maxKm; v += VOYAGE_SERIES.stepKm) {
    const yy = plotBottom - (v / maxKm) * plotH;
    ctx.beginPath();
    ctx.moveTo(boxX, yy);
    ctx.lineTo(boxX + boxW, yy);
    ctx.stroke();

    ctx.fillStyle = INK_MUTED;
    ctx.textAlign = 'right';
    ctx.fillText(String(v), boxX - 10, yy + 5);
  }

  // X ticks: 01, 03, 05, 07, 09, 11
  ctx.textAlign = 'center';
  ctx.fillStyle = INK_MUTED;
  for (let i = 0; i < count; i += 2) {
    const xx = boxX + (i / (count - 1)) * boxW;
    ctx.fillText(String(i + 1).padStart(2, '0'), xx, plotBottom + 24);
  }
  ctx.globalAlpha = 1;

  // Animated curve progression + tinted area between guided & baseline
  const drawProg = clamp(st.chartDraw, 0, 1);
  if (drawProg > 0.001) {
    const spanF = drawProg * (count - 1);
    const whole = Math.floor(spanF);
    const frac = spanF - whole;

    const sampleTip = (arr) => {
      if (whole >= count - 1) return pointAt(arr, count - 1);
      const a = pointAt(arr, whole);
      const b = pointAt(arr, whole + 1);
      return [lerp(a[0], b[0], frac), lerp(a[1], b[1], frac)];
    };

    const tipGuided = sampleTip(VOYAGE_SERIES.guided);
    const tipBase = sampleTip(VOYAGE_SERIES.baseline);

    // Difference shaded ribbon
    ctx.beginPath();
    for (let i = 0; i <= whole; i++) {
      const q = pointAt(VOYAGE_SERIES.guided, i);
      if (i === 0) ctx.moveTo(q[0], q[1]);
      else ctx.lineTo(q[0], q[1]);
    }
    ctx.lineTo(tipGuided[0], tipGuided[1]);
    ctx.lineTo(tipBase[0], tipBase[1]);
    for (let i = whole; i >= 0; i--) {
      const q = pointAt(VOYAGE_SERIES.baseline, i);
      ctx.lineTo(q[0], q[1]);
    }
    ctx.closePath();
    ctx.fillStyle = rgbaCss(accentRgb, 0.12);
    ctx.fill();

    // Baseline gray & Guided accent lines
    const tracks = [
      { arr: VOYAGE_SERIES.baseline, color: INK_MUTED, width: 2.8, tip: tipBase },
      { arr: VOYAGE_SERIES.guided, color: accentHex, width: 4.6, tip: tipGuided },
    ];
    for (const tr of tracks) {
      ctx.strokeStyle = tr.color;
      ctx.lineWidth = tr.width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = 0; i <= whole; i++) {
        const q = pointAt(tr.arr, i);
        if (i === 0) ctx.moveTo(q[0], q[1]);
        else ctx.lineTo(q[0], q[1]);
      }
      ctx.lineTo(tr.tip[0], tr.tip[1]);
      ctx.stroke();
    }
  }

  // Pivot callout at voyage 06
  const callP = st.chartCallout;
  if (callP > 0.01) {
    const pivot = pointAt(VOYAGE_SERIES.guided, VOYAGE_SERIES.pivotIndex);
    const r = Math.max(0.5, 7.2 * callP);
    ctx.fillStyle = accentHex;
    ctx.beginPath();
    ctx.arc(pivot[0], pivot[1], r, 0, Math.PI * 2);
    ctx.fill();

    const bendY = pivot[1] - 82 * clamp(callP, 0, 1.12);
    ctx.strokeStyle = INK_PRIMARY;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(pivot[0], pivot[1] - 11);
    ctx.lineTo(pivot[0] - 28, bendY);
    ctx.lineTo(pivot[0] - 166, bendY);
    ctx.stroke();

    ctx.globalAlpha = clamp(callP, 0, 1);
    drawTypeset(
      ctx,
      EDITION_COPY.chartCallout,
      pivot[0] - 166,
      bendY - 10,
      18,
      '700 18px "NotoSansSC"',
      INK_PRIMARY,
    );
    ctx.globalAlpha = 1;
  }

  // End-of-series labels
  if (st.chartEndAlpha > 0.01) {
    ctx.globalAlpha = st.chartEndAlpha;
    const endFont = '800 19px "NotoSansSC"';
    const qNav = pointAt(VOYAGE_SERIES.guided, count - 1);
    const wNav = measureTypeset(ctx, EDITION_COPY.chartEndNav, 19, endFont);
    drawTypeset(ctx, EDITION_COPY.chartEndNav, qNav[0] - wNav, qNav[1] - 16, 19, endFont, accentHex);

    const qBase = pointAt(VOYAGE_SERIES.baseline, count - 1);
    const wBase = measureTypeset(ctx, EDITION_COPY.chartEndBase, 19, endFont);
    drawTypeset(ctx, EDITION_COPY.chartEndBase, qBase[0] - wBase, qBase[1] - 15, 19, endFont, INK_MUTED);
    ctx.globalAlpha = 1;
  }

  ctx.restore();
}

function drawStatAndWaffleBand(ctx, st, accentHex) {
  const alpha = st.statBandAlpha;
  if (alpha <= 0.005) return;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Left: Giant multiplier "×7" (vector × + bold-stroked Barlow numeral)
  const numBaseY = 2342;
  const xStart = MARGIN_X + 6;
  const mulW = drawVectorMultiply(ctx, xStart, numBaseY, 190, 29, accentHex);

  const digit = String(st.statMultiplier);
  ctx.font = '500 268px "Barlow"';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 16;
  ctx.strokeStyle = accentHex;
  ctx.fillStyle = accentHex;
  ctx.strokeText(digit, xStart + mulW + 16, numBaseY);
  ctx.fillText(digit, xStart + mulW + 16, numBaseY);

  drawTypeset(ctx, EDITION_COPY.statLabel, MARGIN_X + 8, 2386, 30, '700 30px "NotoSansSC"', INK_PRIMARY);
  ctx.font = '500 20px "Barlow"';
  ctx.fillStyle = INK_MUTED;
  ctx.fillText(EDITION_COPY.statSub, MARGIN_X + 10, 2418);

  // Right: 20 x 5 = 100-cell rounded waffle matrix
  const wx = 804;
  const wy = 2158;
  const cell = 27;
  const gap = 7;
  drawTypeset(ctx, EDITION_COPY.waffleTitle, wx, wy - 20, 26, '700 26px "NotoSansSC"', INK_PRIMARY);

  const filled = st.waffleFilled;
  for (let i = 0; i < 100; i++) {
    const col = i % 20;
    const row = Math.floor(i / 20);
    const cx = wx + col * (cell + gap);
    const cy = wy + 6 + row * (cell + gap);
    const isLit = i < filled;
    const isFrontier = isLit && i === filled - 1 && st.waffleProgress < 0.99;
    const s = isFrontier ? 1.09 : 1.0;
    const dx = (cell * (1 - s)) * 0.5;
    ctx.fillStyle = isLit ? accentHex : WAFFLE_EMPTY;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(cx + dx, cy + dx, cell * s, cell * s, 5);
    } else {
      ctx.rect(cx + dx, cy + dx, cell * s, cell * s);
    }
    ctx.fill();
  }

  ctx.restore();
}

function drawPullQuoteBlock(ctx, st, accentHex, markerRgb) {
  const alpha = st.quoteAlpha;
  if (alpha <= 0.005) return;

  const qx = 828;
  const qy = 1612;
  const qFont = '900 48px "NotoSansSC"';

  ctx.save();
  ctx.globalAlpha = alpha;

  // Sculpted oversized vector opening double quote (pure editorial minimalism)
  drawVectorOpenQuote(ctx, qx - 6, qy - 18, 96, accentHex);

  // Measure quote line 1 precisely so highlighter wraps tightly around the text
  const q1Width = measureTypeset(ctx, EDITION_COPY.quoteLine1, 48, qFont);
  drawHighlighterSweep(ctx, qx + 76, qy + 20, q1Width + 14, 54, st.quoteMark, markerRgb);

  // Two-line pull quote
  drawTypeset(ctx, EDITION_COPY.quoteLine1, qx + 82, qy + 66, 48, qFont, INK_PRIMARY);
  drawTypeset(ctx, EDITION_COPY.quoteLine2, qx + 82, qy + 134, 48, qFont, INK_PRIMARY);

  // Bottom solid editorial rule
  ctx.fillStyle = INK_PRIMARY;
  ctx.fillRect(qx, qy + 178, 656, 2.2);

  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let cachedSheet = null;
  let cachedSheetKey = '';

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const accentRgb = parseHexColor(p.accentInk, [196, 49, 41]);
    const markerRgb = parseHexColor(p.markerYellow, [247, 208, 54]);

    const key = `${p.paperTone}|${p.accentInk}`;
    if (!cachedSheet || cachedSheetKey !== key) {
      cachedSheet = bakeBroadsheetCanvas(ctx2d, p.paperTone, p.accentInk);
      cachedSheetKey = key;
    }

    ctx2d.save();
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);

    // 1. Dark warm editorial desk surface with radial studio lamp falloff
    const deskGrad = ctx2d.createRadialGradient(
      W * 0.5,
      H * 0.48,
      W * 0.04,
      W * 0.5,
      H * 0.5,
      W * 0.78,
    );
    deskGrad.addColorStop(0, '#3c3730');
    deskGrad.addColorStop(0.55, '#27241f');
    deskGrad.addColorStop(1, '#161411');
    ctx2d.fillStyle = deskGrad;
    ctx2d.fillRect(0, 0, W, H);

    // 2. Broadsheet camera transform (scale + 2.5D pull-back tilt anchored at camera center)
    const cam = st.camera;
    const refScale = Math.min(W / 1920, H / 1080);
    const z = cam.z * refScale;
    const skew = st.skewX;
    const tx = W * 0.5 - (cam.x + skew * cam.y) * z;
    const ty = H * 0.5 - cam.y * z;
    ctx2d.setTransform(z, 0, skew * z, z, tx, ty);

    // Soft cast shadow beneath the broadsheet on the desk
    ctx2d.save();
    ctx2d.shadowColor = 'rgba(0, 0, 0, 0.52)';
    ctx2d.shadowBlur = Math.max(12, 56 * z);
    ctx2d.shadowOffsetX = Math.max(2, 6 * z);
    ctx2d.shadowOffsetY = Math.max(6, 22 * z);
    ctx2d.fillStyle = p.paperTone;
    ctx2d.fillRect(0, 0, SHEET_SIZE.width, SHEET_SIZE.height);
    ctx2d.restore();

    // Draw baked high-resolution broadsheet
    if (cachedSheet) {
      ctx2d.drawImage(cachedSheet, 0, 0, SHEET_SIZE.width, SHEET_SIZE.height);
    }

    // 3. Live editorial graphics drawn in page space
    // Highlighter 1 precisely measured over "航距提能" (chars 2..6 of headlineLine2)
    const hlFont = '900 132px "NotoSansSC"';
    const hlPrefixW = measureTypeset(ctx2d, EDITION_COPY.headlineLine2.slice(0, 2), 132, hlFont);
    const hlTargetW = measureTypeset(ctx2d, EDITION_COPY.headlineLine2.slice(2), 132, hlFont);
    drawHighlighterSweep(
      ctx2d,
      MARGIN_X - 4 + hlPrefixW - 8,
      642,
      hlTargetW + 18,
      78,
      st.headlineMark,
      markerRgb,
    );

    drawComparisonChart(ctx2d, st, p.accentInk, accentRgb);
    drawStatAndWaffleBand(ctx2d, st, p.accentInk);
    drawPullQuoteBlock(ctx2d, st, p.accentInk, markerRgb);

    // 4. Screen-space 24Hz subtle newsprint press grain
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);
    if (p.grainOpacity > 0.0005) {
      const tick = st.grainTick;
      const dotSize = Math.max(1.2, 2.0 * refScale);
      ctx2d.fillStyle = `rgba(18, 15, 12, ${p.grainOpacity.toFixed(4)})`;
      for (let i = 0; i < 240; i++) {
        const gx = hash2d(i, tick, 411) * W;
        const gy = hash2d(i + 503, tick, 977) * H;
        ctx2d.fillRect(gx, gy, dotSize, dotSize);
      }
    }

    ctx2d.restore();
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const paperRgb = parseHexColor(p.paperTone, [243, 239, 228]);
    const accentRgb = parseHexColor(p.accentInk, [196, 49, 41]);
    const markerRgb = parseHexColor(p.markerYellow, [247, 208, 54]);
    const inkRgb = [23, 21, 19];
    const deskRgb = [34, 31, 27];

    const out = new Uint8ClampedArray(rgba.length);
    const marginFrac = lerp(0.02, 0.14, st.pullbackFactor);
    const hlBandY0 = Math.floor(h * 0.36);
    const hlBandY1 = Math.floor(h * 0.46);
    const hlEndX = Math.floor(w * lerp(0.18, 0.84, Math.max(st.headlineMark, st.quoteMark, st.u)));
    const grainAmp = p.grainOpacity * 255 * 2.4;
    const tick = st.grainTick;
    const colRuleX = Math.floor(w * 0.5);

    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(1, h - 1);
      const skewShift = Math.round((ny - 0.5) * w * p.tiltStrength * (0.4 + st.pullbackFactor));
      const padX = Math.floor(w * marginFrac);
      const onTopRule = y === Math.max(1, Math.floor(h * 0.14)) || y === Math.max(2, Math.floor(h * 0.84));

      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = rgba[i];
        const g = rgba[i + 1];
        const b = rgba[i + 2];

        const sx = x + skewShift;
        if (sx < padX || sx >= w - padX) {
          out[i] = deskRgb[0];
          out[i + 1] = deskRgb[1];
          out[i + 2] = deskRgb[2];
          out[i + 3] = rgba[i + 3];
          continue;
        }

        const lum = rgbLuma(r, g, b);
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = mx > 16 ? (mx - mn) / mx : 0;

        // Editorial newsprint tonal mapping: warm ink to newsprint cream, preserving red accents
        let col;
        if (sat > 0.38 && r > g * 1.18 && r > b * 1.18) {
          col = mixRgb(accentRgb, paperRgb, clamp(lum * 0.28, 0, 0.35));
        } else {
          const tone = smoothstep(0.08, 0.92, lum);
          col = mixRgb(inkRgb, paperRgb, tone);
        }

        // Multiply highlighter pass across editorial key band
        if (y >= hlBandY0 && y <= hlBandY1 && x >= padX + 2 && x <= hlEndX) {
          col = [
            Math.round((col[0] * markerRgb[0]) / 255),
            Math.round((col[1] * markerRgb[1]) / 255),
            Math.round((col[2] * markerRgb[2]) / 255),
          ];
        }

        // Editorial rules & column gutter hairline
        if (onTopRule || x === colRuleX) {
          col = mixRgb(col, inkRgb, onTopRule ? 0.55 : 0.25);
        }

        // Subtle paper fiber + 24Hz print grain
        const fiber = samplePaperGrain(x, y, { scale: 0.18, fiber: 0.3, seed: 29 }) * 4.5;
        const fleck = (hash2d(x, y, 701 + tick * 17) - 0.5) * grainAmp;
        out[i] = clamp(Math.round(col[0] + fiber + fleck), 0, 255);
        out[i + 1] = clamp(Math.round(col[1] + fiber + fleck), 0, 255);
        out[i + 2] = clamp(Math.round(col[2] + fiber * 0.85 + fleck), 0, 255);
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
    dispose() {
      cachedSheet = null;
      cachedSheetKey = '';
    },
  };
}
