// 来源：本文件参考 肖雄 sy-style-100 固定快照里 15-variety 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/15-variety/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/bubble-lettering-burst comp implementation:
// 100% pure-code 10s 1280x720 film "北冥夜港 · 玄贝开珠" with multi-stroke glossy 3D bubble lettering,
// die-cut vector stickers, sunburst rays, zoom-punch impact flash, and pixel-level broadcast pop grade.
// Strictly uses only repository font subsets (NotoSansSC, MaShanZheng, Barlow) + pure vector glyphs.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const LOGICAL_W = 1280;
const LOGICAL_H = 720;

// Exact glyph inventories present in repository fonts/*.woff2 (zero system fallback permitted).
export const REPO_MASHAN_CHARS = Object.freeze(new Set([...' 北冥']));
export const REPO_NOTO_CHARS = Object.freeze(new Set([
  ...' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
]));
export const REPO_BARLOW_CHARS = Object.freeze(new Set([...' %.0123456789:AIKMkm·…']));
export const VECTOR_BUBBLE_CHARS = Object.freeze(new Set(['！', '～', '★']));

// Complete screen copy catalog (exported so selftest verifies 100% subset coverage).
export const SCREEN_TEXTS = Object.freeze({
  pillTag: '北冥·奇洋',
  cornerHandle: '北冥·短片',
  beat1Burst: '醒眼！',
  beat1bCallout: '远洋奇品',
  beat2Jitter: '乐乐乐～',
  beat2Comment: '远洋有奇品',
  beat3Salt: '奇品提分',
  beat3Hot: '100%醒眼！',
  beat4Suspense: '奇镜未止…',
  beat5Climax: '奇品发！！！',
  beat6Title: '北冥奇品',
  beat6Stamp: '100分',
  subtitles: Object.freeze([
    [0.15, 2.48, '北冥远洋奇品 · 航钟已发'],
    [2.55, 4.88, '远洋奇品 · 醒眼送乐'],
    [4.95, 6.42, '奇品提分 · 100%醒眼'],
    [7.22, 8.48, '北冥奇镜已发 · 远洋有奇品'],
    [8.54, 10.10, '北冥奇品 100分 · 远航未止'],
  ]),
});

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

function rgbToHex([r, g, b]) {
  const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function tintHex(hex, factor, bias = 0) {
  const [r, g, b] = parseHexColor(hex, [255, 200, 36]);
  return rgbToHex([r * factor + bias, g * factor + bias, b * factor + bias]);
}

function traceRoundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

// --- Pure Canvas2D custom vector bubble glyphs (！, ～, ★) ---
function traceVectorGlyph(ctx, ch, cx, cy, sz, tilt = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  if (tilt) ctx.rotate(tilt);
  if (ch === '！') {
    const topW = sz * 0.145;
    const botW = sz * 0.085;
    const topY = -sz * 0.43;
    const botY = sz * 0.10;
    const rTop = topW * 0.82;
    const rBot = botW * 0.85;
    ctx.beginPath();
    ctx.moveTo(-topW + rTop, topY);
    ctx.lineTo(topW - rTop, topY);
    ctx.quadraticCurveTo(topW, topY, topW, topY + rTop);
    ctx.lineTo(botW, botY - rBot);
    ctx.quadraticCurveTo(botW, botY, botW - rBot, botY);
    ctx.lineTo(-botW + rBot, botY);
    ctx.quadraticCurveTo(-botW, botY, -botW, botY - rBot);
    ctx.lineTo(-topW, topY + rTop);
    ctx.quadraticCurveTo(-topW, topY, -topW + rTop, topY);
    ctx.closePath();
    // Separate dot sub-path so single stroke/fill covers both seamlessly
    const dotR = sz * 0.118;
    const dotY = sz * 0.315;
    ctx.moveTo(dotR, dotY);
    ctx.arc(0, dotY, dotR, 0, TAU);
  } else if (ch === '～') {
    const hw = sz * 0.39;
    const amp = sz * 0.145;
    const halfThick = sz * 0.088;
    const steps = 18;
    const upper = [];
    const lower = [];
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const x = lerp(-hw, hw, u);
      const y = -Math.sin(u * TAU) * amp;
      const dy = -Math.cos(u * TAU) * amp * (TAU / (hw * 2));
      const len = Math.hypot(1, dy);
      const nx = -dy / len;
      const ny = 1 / len;
      const cap = Math.sin(u * Math.PI);
      const tW = halfThick * (0.68 + 0.32 * Math.pow(cap, 0.35));
      upper.push([x + nx * tW, y + ny * tW]);
      lower.push([x - nx * tW, y - ny * tW]);
    }
    ctx.beginPath();
    ctx.moveTo(upper[0][0], upper[0][1]);
    for (let i = 1; i < upper.length; i++) ctx.lineTo(upper[i][0], upper[i][1]);
    for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1]);
    ctx.closePath();
  } else if (ch === '★') {
    const rOut = sz * 0.48;
    const rIn = sz * 0.22;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI * 0.5 + (i / 10) * TAU;
      const r = i % 2 === 0 ? rOut : rIn;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
  ctx.restore();
}

function classifyChar(ch) {
  if (VECTOR_BUBBLE_CHARS.has(ch)) return 'vector';
  if (ch === '北' || ch === '冥') return 'mashan';
  if (REPO_NOTO_CHARS.has(ch)) return 'noto';
  if (REPO_BARLOW_CHARS.has(ch)) return 'barlow';
  return 'skip';
}

function fontForRun(kind, size, weight) {
  if (kind === 'mashan') return `400 ${Math.round(size * 1.16)}px "MaShanZheng"`;
  if (kind === 'barlow') return `500 ${Math.round(size)}px "Barlow"`;
  return `${weight} ${Math.round(size)}px "NotoSansSC"`;
}

function layoutMixedString(ctx, text, size, weight, spacing = 0) {
  const items = [];
  let cursor = 0;
  let exclIndex = 0;
  for (const ch of [...text]) {
    const kind = classifyChar(ch);
    if (kind === 'skip') continue;
    let w;
    let tilt = 0;
    if (kind === 'vector') {
      if (ch === '！') {
        w = size * 0.44;
        tilt = (exclIndex - 1) * 0.065;
        exclIndex++;
      } else if (ch === '～') {
        w = size * 0.88;
      } else {
        w = size * 0.96;
      }
    } else {
      ctx.font = fontForRun(kind, size, weight);
      w = ctx.measureText(ch).width;
      if (kind === 'mashan') w *= 0.96;
    }
    items.push({ ch, kind, x: cursor + w * 0.5, w, tilt });
    cursor += w + spacing;
  }
  const totalW = Math.max(0, cursor - (items.length ? spacing : 0));
  const half = totalW * 0.5;
  for (const it of items) it.x -= half;
  return { items, totalW };
}

function paintMixedItems(ctx, items, size, weight, dx, dy, mode) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const it of items) {
    if (it.kind === 'vector') {
      traceVectorGlyph(ctx, it.ch, it.x + dx, dy, size, it.tilt);
      if (mode === 'stroke') ctx.stroke();
      else ctx.fill();
    } else {
      ctx.font = fontForRun(it.kind, size, weight);
      const yAdj = it.kind === 'mashan' ? size * 0.03 : 0;
      if (mode === 'stroke') {
        ctx.strokeText(it.ch, it.x + dx, dy + yAdj);
      } else {
        ctx.fillText(it.ch, it.x + dx, dy + yAdj);
        // Subtly fatten calligraphic MaShanZheng strokes during fill so it matches 900-weight plumpness
        if (it.kind === 'mashan') {
          ctx.save();
          ctx.strokeStyle = ctx.fillStyle;
          ctx.lineWidth = Math.max(1.2, size * 0.032);
          ctx.strokeText(it.ch, it.x + dx, dy + yAdj);
          ctx.restore();
        }
      }
    }
  }
}

// --- Pure Canvas2D Illustrated Stickers (zero emoji fonts!) ---
function drawStickerArt(ctx, kind, R) {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (kind === 'shell') {
    // Cute golden-violet glossy mini Beiming pearl shell
    const gr = ctx.createRadialGradient(-R * 0.25, -R * 0.3, R * 0.1, 0, 0, R);
    gr.addColorStop(0, '#a084ff');
    gr.addColorStop(0.55, '#4b2d8a');
    gr.addColorStop(1, '#231048');
    ctx.fillStyle = gr;
    ctx.beginPath();
    ctx.arc(0, R * 0.06, R * 0.84, Math.PI * 1.05, Math.PI * 1.95);
    ctx.quadraticCurveTo(R * 0.42, R * 0.72, 0, R * 0.78);
    ctx.quadraticCurveTo(-R * 0.42, R * 0.72, -R * 0.82, -R * 0.08);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#ffd85e';
    ctx.lineWidth = R * 0.09;
    for (let i = -2; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(0, R * 0.68);
      ctx.lineTo(i * R * 0.34, -R * 0.48 + Math.abs(i) * R * 0.12);
      ctx.stroke();
    }
    const pg = ctx.createRadialGradient(-R * 0.12, R * 0.05, R * 0.05, 0, R * 0.16, R * 0.38);
    pg.addColorStop(0, '#fffdf0');
    pg.addColorStop(0.5, '#ffcf3a');
    pg.addColorStop(1, '#e67600');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.arc(0, R * 0.16, R * 0.34, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(-R * 0.11, R * 0.05, R * 0.10, R * 0.06, -0.5, 0, TAU);
    ctx.fill();
  } else if (kind === 'ok') {
    // Glossy mint-gold starburst medal with crisp golden check/sparkle
    const gr = ctx.createRadialGradient(-R * 0.2, -R * 0.25, R * 0.1, 0, 0, R * 0.92);
    gr.addColorStop(0, '#fff8b8');
    gr.addColorStop(0.55, '#ffc426');
    gr.addColorStop(1, '#e56e08');
    ctx.fillStyle = gr;
    ctx.beginPath();
    const lobes = 12;
    for (let i = 0; i < lobes * 2; i++) {
      const a = (i / (lobes * 2)) * TAU;
      const r = i % 2 === 0 ? R * 0.90 : R * 0.72;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#682100';
    ctx.lineWidth = R * 0.10;
    ctx.stroke();
    // Bold bright teal inner badge + crisp white check
    ctx.fillStyle = '#18b898';
    ctx.beginPath();
    ctx.arc(0, 0, R * 0.56, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = R * 0.18;
    ctx.beginPath();
    ctx.moveTo(-R * 0.27, R * 0.02);
    ctx.lineTo(-R * 0.04, R * 0.24);
    ctx.lineTo(R * 0.30, -R * 0.20);
    ctx.stroke();
  } else if (kind === 'kun-happy' || kind === 'kun-love') {
    // Adorable chibi Beiming Kun whale-fish sticker!
    const bg = ctx.createLinearGradient(0, -R * 0.7, 0, R * 0.7);
    bg.addColorStop(0, '#72ebff');
    bg.addColorStop(0.55, '#2596e8');
    bg.addColorStop(1, '#1246a6');
    ctx.fillStyle = bg;
    // Plump teardrop whale body + upturned tail fin
    ctx.beginPath();
    ctx.ellipse(-R * 0.08, R * 0.06, R * 0.74, R * 0.56, -0.08, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(R * 0.48, -R * 0.02);
    ctx.quadraticCurveTo(R * 0.96, -R * 0.56, R * 0.88, -R * 0.10);
    ctx.quadraticCurveTo(R * 1.02, R * 0.24, R * 0.52, R * 0.22);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = '#0c235c';
    ctx.lineWidth = R * 0.10;
    ctx.beginPath();
    ctx.ellipse(-R * 0.08, R * 0.06, R * 0.74, R * 0.56, -0.08, 0, TAU);
    ctx.stroke();
    // Creamy belly patch
    ctx.fillStyle = '#fff5d6';
    ctx.beginPath();
    ctx.ellipse(-R * 0.14, R * 0.34, R * 0.50, R * 0.24, 0, 0, TAU);
    ctx.fill();
    // Top water spout / golden crest
    ctx.fillStyle = '#ffe052';
    ctx.beginPath();
    ctx.moveTo(-R * 0.12, -R * 0.48);
    ctx.quadraticCurveTo(-R * 0.42, -R * 0.92, -R * 0.04, -R * 0.72);
    ctx.quadraticCurveTo(R * 0.32, -R * 0.92, R * 0.06, -R * 0.48);
    ctx.closePath();
    ctx.fill();
    // Rosy cheeks
    ctx.fillStyle = 'rgba(255, 110, 148, 0.78)';
    ctx.beginPath();
    ctx.ellipse(-R * 0.54, R * 0.14, R * 0.14, R * 0.09, 0, 0, TAU);
    ctx.ellipse(R * 0.18, R * 0.14, R * 0.14, R * 0.09, 0, 0, TAU);
    ctx.fill();

    if (kind === 'kun-love') {
      // Twin vivid crimson hearts for eyes!
      const drawHeart = (hx, hy, hs) => {
        ctx.save();
        ctx.translate(hx, hy);
        ctx.fillStyle = '#ff2a5f';
        ctx.strokeStyle = '#680024';
        ctx.lineWidth = hs * 0.16;
        ctx.beginPath();
        ctx.moveTo(0, hs * 0.72);
        ctx.bezierCurveTo(-hs * 1.05, hs * 0.12, -hs * 0.95, -hs * 0.78, 0, -hs * 0.22);
        ctx.bezierCurveTo(hs * 0.95, -hs * 0.78, hs * 1.05, hs * 0.12, 0, hs * 0.72);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      };
      drawHeart(-R * 0.40, -R * 0.06, R * 0.24);
      drawHeart(R * 0.04, -R * 0.06, R * 0.24);
      // Huge joyful open grin
      ctx.fillStyle = '#ff4b6e';
      ctx.strokeStyle = '#0c235c';
      ctx.lineWidth = R * 0.07;
      ctx.beginPath();
      ctx.arc(-R * 0.18, R * 0.16, R * 0.20, 0, Math.PI);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else {
      // Sparkling happy curved eyes + delighted open mouth
      ctx.strokeStyle = '#0b1c48';
      ctx.lineWidth = R * 0.10;
      ctx.beginPath();
      ctx.arc(-R * 0.40, -R * 0.04, R * 0.13, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(R * 0.04, -R * 0.04, R * 0.13, Math.PI * 1.12, Math.PI * 1.88);
      ctx.stroke();
      ctx.fillStyle = '#ff5474';
      ctx.beginPath();
      ctx.ellipse(-R * 0.18, R * 0.20, R * 0.16, R * 0.13, 0, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = '#0b1c48';
      ctx.lineWidth = R * 0.07;
      ctx.stroke();
    }
  } else if (kind === 'sparkle') {
    const drawFourStar = (sx, sy, sr, col) => {
      ctx.save();
      ctx.translate(sx, sy);
      ctx.fillStyle = col;
      ctx.strokeStyle = '#b85a00';
      ctx.lineWidth = sr * 0.16;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        const r = i % 2 === 0 ? sr : sr * 0.28;
        const px = Math.cos(a) * r;
        const py = Math.sin(a) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    };
    drawFourStar(-R * 0.12, R * 0.06, R * 0.68, '#ffe44d');
    drawFourStar(R * 0.48, -R * 0.44, R * 0.34, '#fff8c4');
    drawFourStar(R * 0.46, R * 0.48, R * 0.28, '#ffb020');
  } else if (kind === 'flame') {
    // Tri-layer cartoon roaring flame
    ctx.fillStyle = '#ff2f1a';
    ctx.strokeStyle = '#5c0c00';
    ctx.lineWidth = R * 0.10;
    ctx.beginPath();
    ctx.moveTo(0, -R * 0.90);
    ctx.bezierCurveTo(R * 0.44, -R * 0.42, R * 0.84, -R * 0.05, R * 0.66, R * 0.52);
    ctx.bezierCurveTo(R * 0.48, R * 0.92, -R * 0.48, R * 0.92, -R * 0.66, R * 0.52);
    ctx.bezierCurveTo(-R * 0.84, -R * 0.05, -R * 0.36, -R * 0.44, 0, -R * 0.90);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ff9814';
    ctx.beginPath();
    ctx.moveTo(0, -R * 0.48);
    ctx.bezierCurveTo(R * 0.34, -R * 0.10, R * 0.52, R * 0.25, R * 0.38, R * 0.62);
    ctx.bezierCurveTo(R * 0.22, R * 0.84, -R * 0.22, R * 0.84, -R * 0.38, R * 0.62);
    ctx.bezierCurveTo(-R * 0.52, R * 0.25, -R * 0.34, -R * 0.10, 0, -R * 0.48);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff59c';
    ctx.beginPath();
    ctx.ellipse(0, R * 0.44, R * 0.22, R * 0.30, 0, 0, TAU);
    ctx.fill();
  } else if (kind === 'eyes') {
    // Wide cartoon suspense peering eyes
    for (const ex of [-R * 0.40, R * 0.40]) {
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#181c38';
      ctx.lineWidth = R * 0.11;
      ctx.beginPath();
      ctx.ellipse(ex, 0, R * 0.36, R * 0.54, 0, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#121730';
      ctx.beginPath();
      ctx.ellipse(ex - R * 0.10, R * 0.08, R * 0.18, R * 0.25, 0, 0, TAU);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(ex - R * 0.16, -R * 0.02, R * 0.075, 0, TAU);
      ctx.fill();
    }
  } else if (kind === 'pearl') {
    // Radiant golden luminous pearl resting in a mini lavender-gold shell cup
    ctx.fillStyle = '#5a35a6';
    ctx.strokeStyle = '#241052';
    ctx.lineWidth = R * 0.09;
    ctx.beginPath();
    ctx.arc(0, R * 0.24, R * 0.72, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    const pg = ctx.createRadialGradient(-R * 0.16, -R * 0.26, R * 0.06, 0, -R * 0.08, R * 0.56);
    pg.addColorStop(0, '#ffffff');
    pg.addColorStop(0.32, '#fff08a');
    pg.addColorStop(0.72, '#ffab18');
    pg.addColorStop(1, '#d95700');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.arc(0, -R * 0.08, R * 0.52, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#5e1f00';
    ctx.lineWidth = R * 0.08;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.beginPath();
    ctx.ellipse(-R * 0.18, -R * 0.26, R * 0.15, R * 0.09, -0.55, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// Trace a realistic 9-lobe sculpted scalloped seashell contour centered near (0, 0)
function traceScallopValve(ctx, rx, ry, lobes = 9, amp = 11, yOffset = 0) {
  const steps = 72;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const a = u * TAU;
    // Deeper scalloping along front fan arc, smoother near rear hinge
    const frontWeight = smoothstep(-0.35, 0.55, Math.sin(a));
    const flute = Math.sin(a * lobes) * amp * frontWeight;
    const px = Math.cos(a) * (rx + flute * 0.72);
    const py = Math.sin(a) * (ry + flute) + yOffset;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

// --- Layer 1: Dark Moody Studio Close-Up Footage ("北冥夜港 · 玄贝开珠") ---
function renderStudioBackdrop(ctx, st) {
  const t = st.t;
  const cx = 640;
  const cy = 442;

  // Deep moody wet slate dock table lit by warm harbor lantern (top-left) & cool sea moon (right)
  const bg = ctx.createRadialGradient(cx - 120, cy - 130, 35, cx, cy, 850);
  bg.addColorStop(0, '#261f24');
  bg.addColorStop(0.38, '#15131b');
  bg.addColorStop(0.76, '#0b0b12');
  bg.addColorStop(1, '#050508');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Subtle wet slate wood/stone grain striations & glistening water speckles on table
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 224, 178, 0.042)';
  ctx.lineWidth = 2;
  for (let row = 0; row < 7; row++) {
    const y = 92 + row * 104;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(LOGICAL_W, y + (row - 3) * 5);
    ctx.stroke();
  }
  // Scattered glistening wet droplets on dark slate outside the dish
  for (let d = 0; d < 28; d++) {
    const dx = hash1d(d, 503) * LOGICAL_W;
    const dy = 140 + hash1d(d + 41, 503) * 520;
    const dist = Math.hypot((dx - cx) / 410, (dy - (cy + 40)) / 225);
    if (dist < 1.06) continue;
    const dr = 1.6 + hash1d(d + 83, 503) * 3.4;
    ctx.fillStyle = dx < cx ? 'rgba(255, 220, 170, 0.22)' : 'rgba(150, 215, 255, 0.20)';
    ctx.beginPath();
    ctx.ellipse(dx, dy, dr * 1.4, dr * 0.75, 0, 0, TAU);
    ctx.fill();
  }

  // Soft warm amber pool from harbor lantern top-left
  const lanternPool = ctx.createRadialGradient(310, 150, 12, 400, 250, 560);
  lanternPool.addColorStop(0, 'rgba(255, 194, 118, 0.19)');
  lanternPool.addColorStop(0.50, 'rgba(255, 148, 66, 0.06)');
  lanternPool.addColorStop(1, 'rgba(255, 140, 60, 0)');
  ctx.fillStyle = lanternPool;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

  // Cool teal moonlight specular streak from right window
  const moonRim = ctx.createRadialGradient(1060, 230, 18, 990, 320, 460);
  moonRim.addColorStop(0, 'rgba(128, 214, 255, 0.15)');
  moonRim.addColorStop(1, 'rgba(90, 160, 220, 0)');
  ctx.fillStyle = moonRim;
  ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
  ctx.restore();

  // --- Hammered Dark Bronze Tidal Dish with Asymmetric Cast Handle ---
  ctx.save();
  ctx.translate(cx, cy + 38);

  // Cast shadow beneath dish & right bronze handle
  const dishShadow = ctx.createRadialGradient(22, 38, 125, 22, 38, 430);
  dishShadow.addColorStop(0, 'rgba(0, 0, 0, 0.88)');
  dishShadow.addColorStop(0.76, 'rgba(0, 0, 0, 0.46)');
  dishShadow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = dishShadow;
  ctx.beginPath();
  ctx.ellipse(22, 38, 440, 228, 0, 0, TAU);
  ctx.fill();

  // Heavy cast-bronze right pan handle (adds authentic tactile vessel silhouette!)
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.62)';
  traceRoundedRect(ctx, 336, -12, 235, 42, 18);
  ctx.fill();
  const hGrad = ctx.createLinearGradient(340, -28, 560, 20);
  hGrad.addColorStop(0, '#3a3330');
  hGrad.addColorStop(0.45, '#1c1b20');
  hGrad.addColorStop(0.82, '#43586b');
  hGrad.addColorStop(1, '#1d2026');
  ctx.fillStyle = hGrad;
  traceRoundedRect(ctx, 330, -22, 238, 36, 16);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 228, 188, 0.25)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(352, -16);
  ctx.lineTo(548, -16);
  ctx.stroke();
  ctx.restore();

  // Outer seasoned dark-bronze flared wall
  const rimGrad = ctx.createLinearGradient(-375, -170, 375, 170);
  rimGrad.addColorStop(0, '#6a533e');
  rimGrad.addColorStop(0.24, '#2a2426');
  rimGrad.addColorStop(0.62, '#17181f');
  rimGrad.addColorStop(0.86, '#40586d');
  rimGrad.addColorStop(1, '#1a1d24');
  ctx.fillStyle = rimGrad;
  ctx.beginPath();
  ctx.ellipse(0, 14, 382, 198, 0, 0, TAU);
  ctx.fill();

  // Crisp studio softbox & window reflections along bronze lip
  ctx.strokeStyle = 'rgba(255, 228, 186, 0.38)';
  ctx.lineWidth = 4.5;
  ctx.beginPath();
  ctx.ellipse(0, 2, 372, 188, 0, Math.PI * 0.94, Math.PI * 1.68);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(158, 220, 255, 0.28)';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.ellipse(0, 2, 372, 188, 0, -Math.PI * 0.20, Math.PI * 0.30);
  ctx.stroke();

  // Dark glistening oil-like seawater pool inside dish
  const poolGrad = ctx.createRadialGradient(-82, -46, 20, 0, 0, 345);
  poolGrad.addColorStop(0, '#232833');
  poolGrad.addColorStop(0.45, '#13161f');
  poolGrad.addColorStop(1, '#08090d');
  ctx.fillStyle = poolGrad;
  ctx.beginPath();
  ctx.ellipse(0, 0, 346, 170, 0, 0, TAU);
  ctx.fill();

  // Soft wet lantern reflection crescent in bottom-left water surface
  const wetRefl = ctx.createRadialGradient(-165, -48, 8, -165, -48, 145);
  wetRefl.addColorStop(0, 'rgba(255, 222, 174, 0.22)');
  wetRefl.addColorStop(0.55, 'rgba(255, 196, 130, 0.06)');
  wetRefl.addColorStop(1, 'rgba(255, 196, 130, 0)');
  ctx.fillStyle = wetRefl;
  ctx.beginPath();
  ctx.ellipse(-150, -40, 155, 68, -0.25, 0, TAU);
  ctx.fill();

  // Warm golden pearl glow reflected across dark wet basin!
  if (st.pearlGlow > 0.04) {
    const waterGlow = ctx.createRadialGradient(0, -4, 15, 0, 12, 315);
    waterGlow.addColorStop(0, `rgba(255, 212, 86, ${0.46 * st.pearlGlow})`);
    waterGlow.addColorStop(0.44, `rgba(255, 142, 32, ${0.24 * st.pearlGlow})`);
    waterGlow.addColorStop(1, 'rgba(255, 110, 20, 0)');
    ctx.fillStyle = waterGlow;
    ctx.beginPath();
    ctx.ellipse(0, 6, 336, 162, 0, 0, TAU);
    ctx.fill();
  }

  // Concentric water splash rings & flying droplets (Beat 1)
  if (st.splashProgress > 0 && st.splashProgress < 1) {
    const sp = st.splashProgress;
    for (let ring = 0; ring < 3; ring++) {
      const rp = clamp((sp - ring * 0.11) / 0.72, 0, 1);
      if (rp <= 0 || rp >= 1) continue;
      ctx.strokeStyle = `rgba(196, 248, 255, ${(1 - rp) * 0.76})`;
      ctx.lineWidth = lerp(7.5, 1.8, rp);
      ctx.beginPath();
      ctx.ellipse(0, 8, lerp(112, 344, rp), lerp(56, 166, rp), 0, 0, TAU);
      ctx.stroke();
    }
    for (let d = 0; d < 32; d++) {
      const ang = (d / 32) * TAU + hash1d(d, 41) * 0.25;
      const spd = 165 + hash1d(d + 31, 41) * 210;
      const dx = Math.cos(ang) * spd * Math.pow(sp, 0.72);
      const dy = Math.sin(ang) * spd * 0.52 * Math.pow(sp, 0.72)
        - Math.sin(sp * Math.PI) * (96 + hash1d(d + 77, 41) * 105);
      const rad = lerp(7.8, 1.8, sp) * (0.65 + hash1d(d + 99, 41) * 0.65);
      ctx.fillStyle = `rgba(226, 252, 255, ${(1 - sp) * 0.94})`;
      ctx.beginPath();
      ctx.arc(dx, dy, rad, 0, TAU);
      ctx.fill();
    }
  }

  // Ambient sizzling sea-foam bubbles glistening around shell meniscus (Beats 2-6)
  if (st.bubbleActivity > 0.04) {
    for (let b = 0; b < 30; b++) {
      const h = hash1d(b, 809);
      const life = (t * (0.74 + h * 0.78) + h * 9.3) % 1;
      const ang = (b / 30) * TAU + Math.sin(t * 0.6 + b) * 0.08;
      const radX = 172 + hash1d(b + 17, 809) * 88;
      const radY = 82 + hash1d(b + 37, 809) * 44;
      const bx = Math.cos(ang) * radX;
      const by = Math.sin(ang) * radY + 12;
      const br = (4 + h * 9.8) * Math.sin(life * Math.PI) * st.bubbleActivity;
      if (br < 1.0) continue;
      ctx.fillStyle = `rgba(156, 246, 236, ${0.28 * (1 - life)})`;
      ctx.strokeStyle = `rgba(240, 255, 252, ${0.70 * (1 - life)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, TAU);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = `rgba(255, 255, 255, ${0.90 * (1 - life)})`;
      ctx.beginPath();
      ctx.arc(bx - br * 0.32, by - br * 0.32, br * 0.26, 0, TAU);
      ctx.fill();
    }
  }

  // --- Sculpted 9-Lobe Giant Deep-Sea Beiming Shell ("北冥玄贝") ---
  const dropY = st.shellDropY;
  const sq = st.shellSquash;
  const sx = 1 / Math.sqrt(Math.max(0.55, sq));
  const sy = sq;

  // Tight contact shadow beneath shell
  const shScale = clamp(1 - Math.abs(dropY) / 480, 0.35, 1);
  ctx.fillStyle = `rgba(0, 0, 0, ${0.74 * shScale})`;
  ctx.beginPath();
  ctx.ellipse(10, 28, 212 * shScale, 102 * shScale, 0, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.translate(0, dropY);
  ctx.scale(sx, sy);

  const openFrac = clamp((st.valveOpenRad - 0.03) / 1.03, 0, 1.12);
  // Subtle opening seam gap during pre-open beats (tight at Beat 1 -> cracks gently in Beat 2-4 -> full wide cup in Beat 5-6)
  const seamLift = openFrac < 0.2 ? openFrac * 88 : lerp(18, 114, clamp((openFrac - 0.2) / 0.8, 0, 1));

  // Lower sculpted scallop bowl (iridescent nacre cup)
  const lowerOutGrad = ctx.createLinearGradient(-200, -10, 200, 96);
  lowerOutGrad.addColorStop(0, '#382a59');
  lowerOutGrad.addColorStop(0.45, '#191430');
  lowerOutGrad.addColorStop(1, '#102136');
  ctx.fillStyle = lowerOutGrad;
  traceScallopValve(ctx, 198, 94, 9, 10, 18);
  ctx.fill();

  // Mother-of-pearl inner bowl (warm opal-peach-violet iridescent nacre)
  const nacreGrad = ctx.createRadialGradient(-24, -4, 18, 0, 12, 182);
  nacreGrad.addColorStop(0, '#fff9e6');
  nacreGrad.addColorStop(0.32, '#ffdba8');
  nacreGrad.addColorStop(0.68, '#b699dc');
  nacreGrad.addColorStop(1, '#44326e');
  ctx.fillStyle = nacreGrad;
  traceScallopValve(ctx, 178, 80, 9, 8, 10);
  ctx.fill();

  // Subtle internal nacre radial grooves inside open cup
  if (openFrac > 0.25) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 2;
    for (let r = -4; r <= 4; r++) {
      const a = Math.PI * 0.5 + r * 0.26;
      ctx.beginPath();
      ctx.moveTo(0, -18);
      ctx.lineTo(Math.cos(a) * 165, Math.sin(a) * 76 + 10);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Golden iridescent scalloped lip
  ctx.strokeStyle = `rgba(255, 214, 114, ${0.52 + 0.44 * st.rimIridescence})`;
  ctx.lineWidth = 3.8;
  traceScallopValve(ctx, 180, 82, 9, 8, 10);
  ctx.stroke();

  // Liquid golden tide-light spill flowing across nacre cup after opening!
  if (st.nectarRipple > 0.02) {
    const nr = st.nectarRipple;
    const spillGrad = ctx.createRadialGradient(0, 2, 10, 0, 16, 172 * nr);
    spillGrad.addColorStop(0, 'rgba(255, 236, 118, 0.94)');
    spillGrad.addColorStop(0.45, 'rgba(255, 166, 26, 0.72)');
    spillGrad.addColorStop(0.84, 'rgba(255, 112, 18, 0.24)');
    spillGrad.addColorStop(1, 'rgba(255, 90, 10, 0)');
    ctx.fillStyle = spillGrad;
    ctx.beginPath();
    ctx.ellipse(0, 14, 166 * nr, 72 * nr, 0, 0, TAU);
    ctx.fill();
  }

  // --- Blazing Translucent Golden Beiming Luminous Pearl ("夜明鲲珠") ---
  const pearlR = lerp(38, 72, clamp(openFrac, 0, 1));
  const pearlY = lerp(8, -14, clamp(openFrac, 0, 1)) + Math.sin(t * 5.2) * 2.2;
  if (openFrac > 0.05) {
    // Grounding soft warm shadow directly underneath the pearl on the nacre cup
    ctx.fillStyle = `rgba(110, 42, 0, ${0.42 * clamp(openFrac, 0, 1)})`;
    ctx.beginPath();
    ctx.ellipse(4, pearlY + pearlR * 0.78, pearlR * 0.92, pearlR * 0.34, 0, 0, TAU);
    ctx.fill();

    // Wide golden atmospheric subsurface aura
    const aura = ctx.createRadialGradient(0, pearlY, pearlR * 0.2, 0, pearlY, pearlR * 3.0);
    aura.addColorStop(0, `rgba(255, 246, 180, ${0.90 * st.pearlGlow})`);
    aura.addColorStop(0.32, `rgba(255, 188, 42, ${0.52 * st.pearlGlow})`);
    aura.addColorStop(0.68, `rgba(255, 118, 16, ${0.18 * st.pearlGlow})`);
    aura.addColorStop(1, 'rgba(255, 92, 0, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(0, pearlY, pearlR * 3.0, 0, TAU);
    ctx.fill();

    // Translucent glossy amber-gold pearl body
    const pGrad = ctx.createRadialGradient(
      -pearlR * 0.30,
      pearlY - pearlR * 0.32,
      pearlR * 0.06,
      0,
      pearlY,
      pearlR,
    );
    pGrad.addColorStop(0, '#fffef6');
    pGrad.addColorStop(0.22, '#ffeb82');
    pGrad.addColorStop(0.56, '#ffaa12');
    pGrad.addColorStop(0.84, '#d95804');
    pGrad.addColorStop(1, '#7c2200');
    ctx.fillStyle = pGrad;
    ctx.beginPath();
    ctx.arc(0, pearlY, pearlR, 0, TAU);
    ctx.fill();

    // Soft translucent amber internal caustic & warm subsurface lower-rim bounce
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, pearlY, pearlR * 0.95, 0, TAU);
    ctx.clip();
    const bounce = ctx.createRadialGradient(
      pearlR * 0.08,
      pearlY + pearlR * 0.56,
      4,
      0,
      pearlY + pearlR * 0.45,
      pearlR * 0.92,
    );
    bounce.addColorStop(0, 'rgba(255, 240, 140, 0.68)');
    bounce.addColorStop(0.55, 'rgba(255, 178, 36, 0.28)');
    bounce.addColorStop(1, 'rgba(255, 140, 12, 0)');
    ctx.fillStyle = bounce;
    ctx.fillRect(-pearlR, pearlY - pearlR, pearlR * 2, pearlR * 2);

    const caustic = ctx.createRadialGradient(
      Math.sin(t * 1.9) * pearlR * 0.14 - pearlR * 0.10,
      pearlY + pearlR * 0.18,
      2,
      0,
      pearlY + pearlR * 0.18,
      pearlR * 0.62,
    );
    caustic.addColorStop(0, 'rgba(255, 255, 224, 0.50)');
    caustic.addColorStop(0.55, 'rgba(255, 220, 92, 0.16)');
    caustic.addColorStop(1, 'rgba(255, 190, 40, 0)');
    ctx.fillStyle = caustic;
    ctx.beginPath();
    ctx.ellipse(0, pearlY + pearlR * 0.18, pearlR * 0.66, pearlR * 0.36, -0.25, 0, TAU);
    ctx.fill();
    ctx.restore();

    // Crisp rectangular softbox window specular highlight + pin-glint on top-left
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.beginPath();
    ctx.ellipse(-pearlR * 0.30, pearlY - pearlR * 0.32, pearlR * 0.24, pearlR * 0.13, -0.58, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.arc(-pearlR * 0.10, pearlY - pearlR * 0.48, pearlR * 0.06, 0, TAU);
    ctx.fill();
    // Cool right window rim light
    ctx.strokeStyle = 'rgba(182, 238, 255, 0.60)';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.arc(0, pearlY, pearlR * 0.93, -0.35, 0.88);
    ctx.stroke();
  }

  // --- Upper Hinged Sculpted Scallop Shell Dome ---
  // Closes tightly over lower cup at Beat 1, reveals glowing crescent gap at Beats 2-4, swings back cleanly at Beats 5-6!
  ctx.save();
  const lidY = -seamLift;
  const lidScaleY = lerp(1.0, 0.42, clamp(openFrac, 0, 1));
  ctx.translate(0, lidY);
  ctx.scale(1, lidScaleY);

  // When open, draw warm golden inner nacre glow peering beneath tilted top rim
  if (openFrac > 0.35) {
    ctx.fillStyle = 'rgba(255, 218, 148, 0.22)';
    ctx.beginPath();
    ctx.ellipse(0, 62, 182, 42, 0, 0, TAU);
    ctx.fill();
  }

  const domeGrad = ctx.createRadialGradient(-56, -24, 16, 0, 12, 220);
  domeGrad.addColorStop(0, '#5a458d');
  domeGrad.addColorStop(0.36, '#291f4d');
  domeGrad.addColorStop(0.72, '#17132f');
  domeGrad.addColorStop(1, '#0b0b1a');
  ctx.fillStyle = domeGrad;
  // Sculpted scalloped upper dome closing snugly over y = +82 lip when seamLift = 0
  ctx.beginPath();
  ctx.moveTo(-194, 18);
  ctx.bezierCurveTo(-198, -86, -98, -118, 0, -118);
  ctx.bezierCurveTo(98, -118, 198, -86, 194, 18);
  // Scalloped front wavy lip across bottom of upper valve
  const lipSegs = 18;
  for (let i = 0; i <= lipSegs; i++) {
    const u = i / lipSegs;
    const lx = lerp(194, -194, u);
    const baseArc = Math.sin(u * Math.PI) * 76;
    const wave = Math.sin(u * Math.PI * 9) * 8;
    ctx.lineTo(lx, 18 + baseArc + wave);
  }
  ctx.closePath();
  ctx.fill();

  // 9 radial sculptural fluted ribs converging toward back umbo (0, -104)
  for (let rib = -4; rib <= 4; rib++) {
    const u = rib / 4;
    const tipX = u * 168;
    const tipY = 24 + (1 - u * u) * 68;
    const ctrlX = u * 108;
    const ctrlY = -44 + Math.abs(u) * 20;
    ctx.strokeStyle = rib <= 0
      ? `rgba(255, 220, 156, ${0.28 + 0.26 * st.rimIridescence})`
      : `rgba(132, 214, 255, ${0.22 + 0.22 * st.rimIridescence})`;
    ctx.lineWidth = 7.2 - Math.abs(rib) * 0.55;
    ctx.beginPath();
    ctx.moveTo(u * 22, -102);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(8, 6, 18, 0.58)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(u * 22 + 5, -100);
    ctx.quadraticCurveTo(ctrlX + 6, ctrlY + 2, tipX + 5, tipY);
    ctx.stroke();
  }

  // Glossy wet lantern softbox sheen on upper-left shell dome
  const glossBand = ctx.createLinearGradient(-135, -86, 36, 32);
  glossBand.addColorStop(0, 'rgba(255, 246, 224, 0.44)');
  glossBand.addColorStop(0.55, 'rgba(255, 228, 185, 0.08)');
  glossBand.addColorStop(1, 'rgba(255, 228, 185, 0)');
  ctx.fillStyle = glossBand;
  ctx.beginPath();
  ctx.ellipse(-68, -36, 74, 42, -0.42, 0, TAU);
  ctx.fill();

  // Golden salted iridescent scalloped lip highlight
  ctx.strokeStyle = `rgba(255, 218, 102, ${0.46 + 0.50 * st.rimIridescence})`;
  ctx.lineWidth = 4.2;
  ctx.beginPath();
  for (let i = 0; i <= lipSegs; i++) {
    const u = i / lipSegs;
    const lx = lerp(-192, 192, u);
    const baseArc = Math.sin(u * Math.PI) * 76;
    const wave = Math.sin(u * Math.PI * 9) * 8;
    if (i === 0) ctx.moveTo(lx, 18 + baseArc + wave);
    else ctx.lineTo(lx, 18 + baseArc + wave);
  }
  ctx.stroke();

  // Sparkling star-salt crystals settled across wet shell ribs (Beats 3-6)
  if (st.saltProgress > 0.02) {
    const count = Math.floor(46 * st.saltProgress);
    for (let s = 0; s < count; s++) {
      const sx2 = (hash1d(s, 613) - 0.5) * 300;
      const sy2 = -74 + hash1d(s + 53, 613) * 145;
      const tw = 0.55 + 0.45 * Math.sin(t * 9 + s * 1.7);
      ctx.fillStyle = s % 3 === 0
        ? `rgba(255, 232, 118, ${0.94 * tw})`
        : `rgba(255, 255, 255, ${0.90 * tw})`;
      ctx.fillRect(sx2, sy2, 3.6, 3.6);
    }
  }
  ctx.restore(); // end upper lid
  ctx.restore(); // end shell transform

  // --- Brass Fisherman's Pearl-Pick entering from top-right (Suspense Beat 4 -> Climax) ---
  if (st.pickVisible) {
    const tipX = lerp(290, 26, st.pickIn) + st.pickOut * 280;
    const tipY = lerp(-240, -14, st.pickIn) - st.pickNudge * 14 - st.pickOut * 210;
    const handleX = tipX + 340;
    const handleY = tipY - 260;

    ctx.save();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.48)';
    ctx.lineWidth = 18;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(tipX + 10, tipY + 26);
    ctx.lineTo(handleX + 12, handleY + 28);
    ctx.stroke();

    const brassGrad = ctx.createLinearGradient(tipX, tipY, handleX, handleY);
    brassGrad.addColorStop(0, '#fff2b0');
    brassGrad.addColorStop(0.22, '#e2a944');
    brassGrad.addColorStop(0.65, '#8c5a1c');
    brassGrad.addColorStop(1, '#4c2f10');
    ctx.strokeStyle = brassGrad;
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(handleX, handleY);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 252, 224, 0.72)';
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(tipX + 6, tipY - 6);
    ctx.lineTo(handleX - 40, handleY + 26);
    ctx.stroke();

    if (st.pickNudge > 0.5) {
      drawFourPointSpark(ctx, tipX, tipY, 22, '#fff8c0', t * 3.5);
    }
    ctx.restore();
  }

  ctx.restore(); // end basin transform

  // --- Luminous Steam / Ocean Mist Plumes rising smoothly (Beats 2-6) ---
  if (t > 2.35) {
    const mistAlpha = clamp((t - 2.35) / 1.0, 0, 1);
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < 6; i++) {
      const ph = (t * 0.34 + i / 6) % 1;
      const mx = 490 + i * 56 + Math.sin(t * 0.95 + i * 1.4) * 32;
      const my = 445 - ph * 345;
      const rx = 44 + ph * 64;
      const ry = 28 + ph * 38;
      const a = 0.13 * Math.sin(ph * Math.PI) * mistAlpha;
      const mg = ctx.createRadialGradient(mx, my, 4, mx, my, rx);
      mg.addColorStop(0, `rgba(255, 245, 222, ${a})`);
      mg.addColorStop(1, 'rgba(255, 240, 210, 0)');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.ellipse(mx, my, rx, ry, Math.sin(i + t * 0.7) * 0.4, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  // --- Falling Golden Star-Salt Rain (Beat 3) ---
  if (t > 4.92 && t < 6.42) {
    ctx.save();
    for (let i = 0; i < 68; i++) {
      const startT = 4.92 + (i % 22) * 0.044;
      const u = t - startT;
      if (u < 0) continue;
      const x = 535 + ((i * 43) % 218) + Math.sin(i * 1.3) * 18;
      const y = 78 + u * 620 + ((i * 59) % 62);
      if (y > 465) continue;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 232, 108, 0.96)' : 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(x, y, 3.4, 7.8);
    }
    ctx.restore();
  }

  // --- Golden Floating Pearl Motes after Opening (Beats 5-6) ---
  if (st.pearlGlow > 0.35) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    for (let m = 0; m < 18; m++) {
      const h = hash1d(m, 977);
      const ph = (t * (0.42 + h * 0.4) + h * 5) % 1;
      const mx = 640 + Math.sin(m * 2.1 + t * 1.4) * (95 + ph * 165);
      const my = 435 - ph * 290;
      const mr = (2.5 + h * 4.5) * Math.sin(ph * Math.PI);
      ctx.fillStyle = `rgba(255, 228, 128, ${0.75 * Math.sin(ph * Math.PI) * st.pearlGlow})`;
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  }

  // Suspense dark dim wash on backdrop only (captions stay razor-crisp!)
  if (st.suspenseDim > 0.01) {
    ctx.fillStyle = `rgba(4, 6, 16, ${0.32 * st.suspenseDim})`;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
  }
}

// --- Layer 2: Variety Bubble Lettering & Die-Cut Overlay Kit ---
// Luminous soft-feathered radial sunburst rays (smooth alpha taper at outer tips!)
function drawSunburstRays(ctx, x, y, r0, r1, spokes, rot, alpha, cols) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const grad0 = ctx.createRadialGradient(0, 0, r0 * 0.6, 0, 0, r1);
  grad0.addColorStop(0, `${cols[0]}${(alpha * 0.95).toFixed(3)})`);
  grad0.addColorStop(0.58, `${cols[0]}${(alpha * 0.55).toFixed(3)})`);
  grad0.addColorStop(1, `${cols[0]}0)`);
  const grad1 = ctx.createRadialGradient(0, 0, r0 * 0.6, 0, 0, r1);
  grad1.addColorStop(0, `${cols[1]}${(alpha * 0.90).toFixed(3)})`);
  grad1.addColorStop(0.58, `${cols[1]}${(alpha * 0.45).toFixed(3)})`);
  grad1.addColorStop(1, `${cols[1]}0)`);

  for (let i = 0; i < spokes; i++) {
    const a0 = (i / spokes) * TAU;
    const a1 = a0 + (Math.PI / spokes) * 0.86;
    ctx.fillStyle = i % 2 === 0 ? grad0 : grad1;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a0) * r0, Math.sin(a0) * r0);
    ctx.lineTo(Math.cos(a0) * r1, Math.sin(a0) * r1);
    ctx.lineTo(Math.cos(a1) * r1, Math.sin(a1) * r1);
    ctx.lineTo(Math.cos(a1) * r0, Math.sin(a1) * r0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function drawFourPointSpark(ctx, x, y, r, color, rot = 0) {
  if (r <= 0.5) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const rr = (i % 2 === 1 ? 0.22 : 1.0) * r;
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  // Cached scratch canvases (never reallocated per frame)
  let layerCanvas = null;
  let layerW = 0;
  let layerH = 0;
  const stickerCache = new Map();

  function ensureLayerCanvas(ctx2d, w, h) {
    if (!layerCanvas || layerW !== w || layerH !== h) {
      layerCanvas = makeOffscreen(ctx2d, w, h);
      layerW = w;
      layerH = h;
    }
    return layerCanvas;
  }

  function getDieCutSticker(ctx2d, kind, diameterPx) {
    const d = Math.max(24, Math.round(diameterPx));
    const key = `${kind}:${d}`;
    if (stickerCache.has(key)) return stickerCache.get(key);
    const pad = Math.max(6, Math.ceil(d * 0.14));
    const box = d + pad * 4;
    const art = makeOffscreen(ctx2d, box, box);
    const mask = makeOffscreen(ctx2d, box, box);
    const dilated = makeOffscreen(ctx2d, box, box);
    const out = makeOffscreen(ctx2d, box, box);
    if (!art || !mask || !dilated || !out) return null;

    const ac = art.getContext('2d');
    ac.translate(box * 0.5, box * 0.5);
    drawStickerArt(ac, kind, d * 0.44);

    const mc = mask.getContext('2d');
    mc.drawImage(art, 0, 0);
    mc.globalCompositeOperation = 'source-in';
    mc.fillStyle = '#ffffff';
    mc.fillRect(0, 0, box, box);

    // Build pure solid white die-cut silhouette FIRST (zero shadow self-overlap!)
    const dc = dilated.getContext('2d');
    const ringR = pad * 0.80;
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * TAU;
      dc.drawImage(mask, Math.cos(a) * ringR, Math.sin(a) * ringR);
    }
    dc.drawImage(mask, 0, 0);

    // Cast ONE clean drop shadow from the unified die-cut silhouette, then paint crisp art on top
    const oc = out.getContext('2d');
    oc.shadowColor = 'rgba(0, 0, 0, 0.44)';
    oc.shadowBlur = pad * 0.90;
    oc.shadowOffsetY = pad * 0.38;
    oc.drawImage(dilated, 0, 0);
    oc.shadowColor = 'transparent';
    oc.drawImage(art, 0, 0);

    stickerCache.set(key, out);
    return out;
  }

  function drawDieCutSticker(ctx2d, kind, x, y, sizeLogical, rot = 0, scale = 1, alpha = 1, resK = 1) {
    if (scale <= 0.005 || alpha <= 0.005) return;
    const sprite = getDieCutSticker(ctx2d, kind, sizeLogical * resK);
    if (!sprite) return;
    const drawW = sprite.width / resK;
    const drawH = sprite.height / resK;
    ctx2d.save();
    ctx2d.globalAlpha = clamp(alpha, 0, 1);
    ctx2d.translate(x, y);
    ctx2d.rotate(rot);
    ctx2d.scale(scale, scale);
    ctx2d.drawImage(sprite, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
    ctx2d.restore();
  }

  /**
   * Core variety-show glossy 3D extruded bubble lettering renderer.
   * Renders cleanly onto a cached scratch layer so source-atop jelly gloss never bleeds onto footage.
   */
  function drawBubbleLettering(ctx2d, sizePx, str, x, y, fontPx, opts = {}) {
    const {
      fill = ['#fffbe0', '#ffc824', '#ff7a00'],
      outerStroke = '#2d0b4e',
      whiteStroke = '#ffffff',
      accentStroke = null,
      extrudeSteps = 9,
      extrudeColor = '#1b0630',
      rot = 0,
      scale = 1,
      alpha = 1,
      weight = 900,
      gloss = true,
      spacing = 0,
      outlineScale = 1.0,
    } = opts;
    if (scale <= 0.005 || alpha <= 0.005) return;

    const [W, H] = sizePx;
    const lay = ensureLayerCanvas(ctx2d, W, H);
    const sx = W / LOGICAL_W;
    const sy = H / LOGICAL_H;

    const drawInto = (g, usePixelTransform) => {
      g.save();
      if (usePixelTransform) g.setTransform(sx, 0, 0, sy, 0, 0);
      g.translate(x, y);
      g.rotate(rot);
      g.scale(scale, scale);
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.miterLimit = 2;

      const { items } = layoutMixedString(g, str, fontPx, weight, spacing);
      const wOuter = fontPx * 0.34 * outlineScale;
      const wWhite = fontPx * 0.20 * outlineScale;
      const wAccent = fontPx * 0.075 * outlineScale;
      const steps = Math.max(1, Math.round(extrudeSteps * outlineScale));

      // 1. Diagonal stepped 3D drop extrusion
      g.strokeStyle = extrudeColor;
      g.fillStyle = extrudeColor;
      g.lineWidth = wOuter;
      for (let i = steps; i >= 1; i--) {
        paintMixedItems(g, items, fontPx, weight, i * 0.54, i * 0.88, 'stroke');
      }

      // 2. Outer chromatic dark silhouette stroke
      g.strokeStyle = outerStroke;
      g.lineWidth = wOuter;
      paintMixedItems(g, items, fontPx, weight, 0, 0, 'stroke');

      // 3. Crisp die-cut white vinyl outline
      g.strokeStyle = whiteStroke;
      g.lineWidth = wWhite;
      paintMixedItems(g, items, fontPx, weight, 0, 0, 'stroke');

      // 4. Optional inner high-chroma punch contour
      if (accentStroke) {
        g.strokeStyle = accentStroke;
        g.lineWidth = wAccent;
        paintMixedItems(g, items, fontPx, weight, 0, 0, 'stroke');
      }

      // 5. 3-stop vertical candy gradient fill
      const gr = g.createLinearGradient(0, -fontPx * 0.52, 0, fontPx * 0.52);
      gr.addColorStop(0, fill[0]);
      gr.addColorStop(0.54, fill[1]);
      gr.addColorStop(1, fill[2] || fill[1]);
      g.fillStyle = gr;
      paintMixedItems(g, items, fontPx, weight, 0, 0, 'fill');

      // 6. Top-half puffy jelly specular gloss band (strictly clipped to lettering via source-atop)
      if (gloss && lay) {
        g.globalCompositeOperation = 'source-atop';
        const glossGrad = g.createLinearGradient(0, -fontPx * 0.54, 0, fontPx * 0.08);
        glossGrad.addColorStop(0, 'rgba(255, 255, 255, 0.62)');
        glossGrad.addColorStop(0.65, 'rgba(255, 255, 255, 0.18)');
        glossGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        g.fillStyle = glossGrad;
        g.fillRect(-fontPx * 8, -fontPx * 0.62, fontPx * 16, fontPx * 0.64);
      }
      g.restore();
    };

    if (lay) {
      const lg = lay.getContext('2d');
      lg.setTransform(1, 0, 0, 1, 0, 0);
      lg.clearRect(0, 0, W, H);
      drawInto(lg, true);
      ctx2d.save();
      ctx2d.setTransform(1, 0, 0, 1, 0, 0);
      ctx2d.globalAlpha = clamp(alpha, 0, 1);
      ctx2d.drawImage(lay, 0, 0, W, H);
      ctx2d.restore();
    } else {
      ctx2d.save();
      ctx2d.globalAlpha = clamp(alpha, 0, 1);
      drawInto(ctx2d, false);
      ctx2d.restore();
    }
  }

  function drawShowPillBadge(ctx2d, pillColor, resK) {
    const x = 42;
    const y = 36;
    const h = 48;
    const fontPx = 25;
    const { items, totalW } = layoutMixedString(ctx2d, SCREEN_TEXTS.pillTag, fontPx, 900, 1);
    const w = totalW + 82;

    ctx2d.save();
    ctx2d.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx2d.shadowBlur = 10;
    ctx2d.shadowOffsetY = 4;
    ctx2d.fillStyle = pillColor;
    traceRoundedRect(ctx2d, x, y, w, h, h * 0.5);
    ctx2d.fill();
    ctx2d.shadowColor = 'transparent';
    ctx2d.strokeStyle = '#ffffff';
    ctx2d.lineWidth = 3.6;
    ctx2d.stroke();

    ctx2d.fillStyle = '#ffffff';
    ctx2d.save();
    ctx2d.translate(x + 60 + totalW * 0.5, y + h * 0.5 + 1);
    paintMixedItems(ctx2d, items, fontPx, 900, 0, 0, 'fill');
    ctx2d.restore();
    ctx2d.restore();

    drawDieCutSticker(ctx2d, 'shell', x + 28, y + h * 0.5, 46, -0.12, 1, 1, resK);
  }

  function drawCornerHandle(ctx2d) {
    const fontPx = 21;
    const { items, totalW } = layoutMixedString(ctx2d, SCREEN_TEXTS.cornerHandle, fontPx, 700, 1);
    ctx2d.save();
    ctx2d.translate(LOGICAL_W - 42 - totalW * 0.5, 60);
    ctx2d.fillStyle = 'rgba(255, 255, 255, 0.88)';
    ctx2d.shadowColor = 'rgba(0, 0, 0, 0.72)';
    ctx2d.shadowBlur = 6;
    paintMixedItems(ctx2d, items, fontPx, 700, 0, 0, 'fill');
    ctx2d.restore();
  }

  function drawBottomSubtitle(ctx2d, str, alpha) {
    if (alpha <= 0.01) return;
    const fontPx = 31;
    const { items } = layoutMixedString(ctx2d, str, fontPx, 700, 1);
    ctx2d.save();
    ctx2d.globalAlpha = clamp(alpha, 0, 1);
    ctx2d.translate(LOGICAL_W * 0.5, 666);
    ctx2d.lineJoin = 'round';
    ctx2d.strokeStyle = 'rgba(10, 8, 16, 0.90)';
    ctx2d.lineWidth = 7;
    paintMixedItems(ctx2d, items, fontPx, 700, 0, 0, 'stroke');
    ctx2d.fillStyle = '#ffffff';
    paintMixedItems(ctx2d, items, fontPx, 700, 0, 0, 'fill');
    ctx2d.restore();
  }

  function drawApprovalStamp(ctx2d, x, y, scale, stampHex) {
    if (scale <= 0.01) return;
    const fontPx = 38;
    const { items } = layoutMixedString(ctx2d, SCREEN_TEXTS.beat6Stamp, fontPx, 900, 0);
    ctx2d.save();
    ctx2d.translate(x, y);
    ctx2d.rotate(-0.24);
    ctx2d.scale(scale, scale);

    // Crisp translucent bright seal backing + clean white rim so red stamp pops dramatically
    ctx2d.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx2d.shadowBlur = 10;
    ctx2d.shadowOffsetY = 4;
    ctx2d.fillStyle = 'rgba(255, 248, 244, 0.92)';
    ctx2d.beginPath();
    ctx2d.arc(0, 0, 66, 0, TAU);
    ctx2d.fill();
    ctx2d.shadowColor = 'transparent';

    ctx2d.strokeStyle = stampHex;
    ctx2d.lineWidth = 7.2;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, 61, 0, TAU);
    ctx2d.stroke();

    ctx2d.lineWidth = 2.6;
    ctx2d.beginPath();
    ctx2d.arc(0, 0, 49, 0, TAU);
    ctx2d.stroke();

    // Small decorative star pips top and bottom inside stamp ring
    ctx2d.fillStyle = stampHex;
    for (const py of [-34, 34]) {
      ctx2d.beginPath();
      ctx2d.arc(-14, py, 2.8, 0, TAU);
      ctx2d.arc(0, py, 3.6, 0, TAU);
      ctx2d.arc(14, py, 2.8, 0, TAU);
      ctx2d.fill();
    }

    ctx2d.fillStyle = stampHex;
    paintMixedItems(ctx2d, items, fontPx, 900, 0, 1, 'fill');
    ctx2d.restore();
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const t = st.t;
    const b = st.beats;
    const sx = W / LOGICAL_W;
    const sy = H / LOGICAL_H;
    const resK = Math.max(0.5, Math.min(sx, sy));

    const goldMid = p.candyGold;
    const goldTop = tintHex(goldMid, 0.35, 178);
    const goldBot = tintHex(goldMid, 0.72, -14);
    const inkOuter = p.contourInk;
    const inkDeep = tintHex(inkOuter, 0.62, 0);
    const stampRed = p.stampVermilion;

    ctx2d.save();
    ctx2d.setTransform(sx, 0, 0, sy, 0, 0);

    // --- LAYER 1: Studio Close-Up Footage with Zoom-Punch & Micro-Shake ---
    ctx2d.save();
    ctx2d.translate(LOGICAL_W * 0.5 + st.camShakeX, LOGICAL_H * 0.5 + st.camShakeY);
    ctx2d.scale(st.camZoom, st.camZoom);
    ctx2d.translate(-LOGICAL_W * 0.5, -LOGICAL_H * 0.5);
    renderStudioBackdrop(ctx2d, st);
    ctx2d.restore();

    // Full-frame impact white flash on drop/open hits
    if (st.hitFlash > 0.02) {
      ctx2d.fillStyle = `rgba(255, 252, 240, ${(st.hitFlash * 0.52).toFixed(3)})`;
      ctx2d.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    }

    // --- LAYER 2: Persistent Variety Show Chrome ---
    drawShowPillBadge(ctx2d, stampRed, resK);
    drawCornerHandle(ctx2d);

    // --- BEAT 1: Drop Splash Impact Burst ("醒眼！") ---
    if (b.beat1Impact > 0.01) {
      const sc = b.beat1Impact;
      drawSunburstRays(
        ctx2d,
        890,
        240,
        46,
        245,
        18,
        t * 0.45,
        0.58 * clamp(sc, 0, 1),
        ['rgba(255, 232, 110, ', 'rgba(255, 255, 255, '],
      );
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat1Burst, 890, 240, 118, {
        scale: sc,
        rot: -0.11 + Math.sin(t * 9.5) * 0.022,
        fill: [goldTop, goldMid, '#ff7d00'],
        outerStroke: inkOuter,
        whiteStroke: '#ffffff',
        accentStroke: stampRed,
        extrudeSteps: 11,
        extrudeColor: inkDeep,
        outlineScale: p.outlineScale,
      });
      drawFourPointSpark(ctx2d, 1052, 148, 26 * clamp(sc, 0, 1.1), '#fff6a0', t * 1.4);
      drawFourPointSpark(ctx2d, 738, 162, 18 * clamp(sc, 0, 1.1), '#ffffff', -t * 1.2);
    }

    // --- BEAT 1B: Mint-Emerald Pop Callout ("远洋奇品") + Medal Sticker ---
    if (b.beat1bMint > 0.01) {
      const sc = b.beat1bMint;
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat1bCallout, 368, 206, 78, {
        scale: sc,
        rot: 0.055,
        fill: ['#e8fff8', '#4ef2c8', '#0ea384'],
        outerStroke: '#07353d',
        whiteStroke: '#ffffff',
        extrudeSteps: 8,
        extrudeColor: '#042228',
        outlineScale: p.outlineScale,
      });
      drawDieCutSticker(
        ctx2d,
        'ok',
        588,
        146,
        82,
        0.22 + Math.sin(t * 6.2) * 0.08,
        sc,
        1,
        resK,
      );
      drawFourPointSpark(ctx2d, 188, 152, 18 * clamp(sc, 0, 1), '#9fffe8', t * 1.6);
      drawFourPointSpark(ctx2d, 558, 246, 15 * clamp(sc, 0, 1), '#ffffff', -t * 1.4);
    }

    // --- BEAT 2: Per-Character Jittering Onomatopoeia ("乐乐乐～") + Pink Commentary + Kun Sticker ---
    const jitterChars = [...SCREEN_TEXTS.beat2Jitter];
    for (let i = 0; i < jitterChars.length; i++) {
      const sc = b.beat2Chars[i] ?? 0;
      if (sc <= 0.01) continue;
      const jx = Math.sin(t * 31 + i * 2.1) * 4.2;
      const jy = Math.cos(t * 27 + i * 1.3) * 4.2 + Math.sin(t * 6.5 + i) * 7.5;
      drawBubbleLettering(ctx2d, [W, H], jitterChars[i], 196 + i * 84 + jx, 524 + jy, 84, {
        scale: sc,
        rot: i % 2 === 0 ? -0.10 : 0.12,
        fill: ['#fff4c8', '#ff9e2b', '#ff471a'],
        outerStroke: '#3d0e00',
        whiteStroke: '#ffffff',
        extrudeSteps: 7,
        extrudeColor: '#260600',
        outlineScale: p.outlineScale,
      });
    }
    if (b.beat2Pink > 0.01) {
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat2Comment, 926, 178, 56, {
        scale: b.beat2Pink,
        rot: -0.045,
        fill: ['#fff2f8', '#ff96ce', '#e6368a'],
        outerStroke: '#520c38',
        whiteStroke: '#ffffff',
        extrudeSteps: 6,
        extrudeColor: '#300520',
        gloss: true,
        outlineScale: p.outlineScale,
      });
    }
    if (b.beat2Sticker > 0.01) {
      drawDieCutSticker(
        ctx2d,
        'kun-happy',
        1132,
        128,
        88,
        -0.18 + Math.sin(t * 5.2) * 0.07,
        b.beat2Sticker,
        1,
        resK,
      );
    }

    // --- BEAT 3: Star-Salt Sprinkle Callout ("奇品提分") & Hot Fire Punch ("100%醒眼！") ---
    if (b.beat3Salt > 0.01) {
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat3Salt, 614, 114, 62, {
        scale: b.beat3Salt,
        rot: 0.015,
        fill: ['#fff69e', '#ffc214', '#ff8000'],
        outerStroke: inkOuter,
        whiteStroke: '#ffffff',
        extrudeSteps: 8,
        extrudeColor: inkDeep,
        outlineScale: p.outlineScale,
      });
      drawDieCutSticker(ctx2d, 'sparkle', 842, 96, 72, 0.18 + Math.sin(t * 7) * 0.08, b.beat3Salt, 1, resK);
    }
    if (b.beat3Hot > 0.01) {
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat3Hot, 882, 514, 76, {
        scale: b.beat3Hot,
        rot: -0.07,
        fill: ['#fff1b8', '#ff9b00', '#d43300'],
        outerStroke: '#3b0d00',
        whiteStroke: '#ffffff',
        accentStroke: stampRed,
        extrudeSteps: 9,
        extrudeColor: '#260700',
        outlineScale: p.outlineScale,
      });
      drawDieCutSticker(
        ctx2d,
        'flame',
        1138,
        444,
        84,
        0.14 + Math.sin(t * 10.5) * 0.07,
        b.beat3Hot,
        1,
        resK,
      );
    }

    // --- BEAT 4: Suspense Push-In ("奇镜未止…") + Peering Eyes Sticker ---
    if (b.beat4Suspense > 0.01) {
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat4Suspense, 616, 136, 54, {
        scale: b.beat4Suspense,
        rot: -0.015,
        fill: ['#ffffff', '#c8ddff', '#6a8cff'],
        outerStroke: '#101840',
        whiteStroke: '#ffffff',
        extrudeSteps: 6,
        extrudeColor: '#060a22',
        gloss: false,
        outlineScale: p.outlineScale,
      });
      drawDieCutSticker(ctx2d, 'eyes', 844, 122, 68, 0, b.beat4Suspense, 1, resK);
    }

    // --- BEAT 5: MEGA CLIMAX BURST ("奇品发！！！") + Feathered 28-Spoke Starburst + 2 Stickers + 9 Sparks ---
    if (b.beat5Climax > 0.01) {
      const sc = b.beat5Climax;
      const pulse = 1 + Math.sin(t * 14.5) * 0.018;
      drawSunburstRays(
        ctx2d,
        640,
        214,
        58,
        510,
        28,
        -t * 0.34,
        0.54 * clamp(sc, 0, 1),
        ['rgba(255, 214, 64, ', 'rgba(255, 255, 255, '],
      );
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat5Climax, 640, 214, 124, {
        scale: sc * pulse,
        rot: -0.05,
        fill: [goldTop, goldMid, '#ff6a00'],
        outerStroke: '#480d00',
        whiteStroke: '#ffffff',
        accentStroke: stampRed,
        extrudeSteps: 12,
        extrudeColor: '#2a0600',
        outlineScale: p.outlineScale,
      });
      drawDieCutSticker(
        ctx2d,
        'kun-love',
        210,
        166,
        112,
        -0.22 + Math.sin(t * 7.2) * 0.08,
        b.beat5StickerL,
        1,
        resK,
      );
      drawDieCutSticker(
        ctx2d,
        'pearl',
        1068,
        368,
        96,
        0.24 + Math.sin(t * 6.0) * 0.06,
        b.beat5StickerR,
        1,
        resK,
      );
      for (let i = 0; i < 9; i++) {
        const a2 = (i / 9) * TAU + t * 0.65;
        const rad = 220 + 42 * Math.sin(t * 3.2 + i);
        const spx = 640 + Math.cos(a2) * rad * 1.48;
        const spy = 214 + Math.sin(a2) * rad * 0.50;
        const sr = (14 + 9 * Math.sin(t * 9.5 + i)) * clamp(sc, 0, 1.1);
        drawFourPointSpark(ctx2d, spx, spy, sr, i % 2 === 0 ? '#fff6a6' : '#ffffff', t * 2.1 + i);
      }
    }

    // --- BEAT 6: GRAND FINALE & HERO POSTER (t = 8.54..10.0s; full glory by 9.1s!) ---
    if (b.beat6Title > 0.01) {
      const sc = b.beat6Title;
      // Soft feathered celebratory upper-sky sunburst fading cleanly BEFORE the blazing pearl below!
      drawSunburstRays(
        ctx2d,
        640,
        186,
        56,
        360,
        24,
        t * 0.20,
        0.30 * clamp(sc, 0, 1),
        ['rgba(255, 226, 98, ', 'rgba(255, 255, 255, '],
      );
      drawBubbleLettering(ctx2d, [W, H], SCREEN_TEXTS.beat6Title, 640, 178, 102, {
        scale: sc,
        rot: 0.025,
        fill: [goldTop, goldMid, goldBot],
        outerStroke: inkOuter,
        whiteStroke: '#ffffff',
        accentStroke: '#ff6624',
        extrudeSteps: 11,
        extrudeColor: inkDeep,
        outlineScale: p.outlineScale,
      });

      // Row of 5 chunky extruded golden bubble stars popping in sequentially
      for (let k = 0; k < 5; k++) {
        const stSc = b.beat6Stars[k] ?? 0;
        if (stSc <= 0.01) continue;
        drawBubbleLettering(ctx2d, [W, H], '★', 492 + k * 74, 286, 58, {
          scale: stSc,
          fill: ['#fffcd0', '#ffd224', '#ff9400'],
          outerStroke: '#591a00',
          whiteStroke: '#ffffff',
          extrudeSteps: 5,
          extrudeColor: '#300c00',
          gloss: false,
          outlineScale: p.outlineScale,
        });
      }

      // Celebratory chibi Kun sticker on left balancing the red approval stamp on right
      drawDieCutSticker(
        ctx2d,
        'kun-love',
        232,
        214,
        102,
        -0.18 + Math.sin(t * 4.8) * 0.05,
        sc,
        1,
        resK,
      );

      // Orbiting finale twinkle stars
      for (let i = 0; i < 7; i++) {
        const a2 = (i / 7) * TAU + t * 0.45;
        const spx = 640 + Math.cos(a2) * 348;
        const spy = 204 + Math.sin(a2) * 108;
        const sr = (12 + 7 * Math.sin(t * 8 + i * 1.4)) * clamp(sc, 0, 1);
        drawFourPointSpark(ctx2d, spx, spy, sr, i % 2 === 0 ? '#fff6a6' : '#ffffff', t * 1.8 + i);
      }

      // Red double-ring "100分" approval stamp slamming onto upper-right!
      if (b.beat6StampScale > 0.01) {
        drawApprovalStamp(ctx2d, 1024, 182, b.beat6StampScale, stampRed);
      }
    }

    // --- Running Bottom Variety Subtitles ---
    for (const [tStart, tEnd, line] of SCREEN_TEXTS.subtitles) {
      if (t >= tStart && t < tEnd) {
        const fade = clamp((t - tStart) / 0.12, 0, 1) * (1 - clamp((t - tEnd + 0.10) / 0.10, 0, 1));
        drawBottomSubtitle(ctx2d, line, fade);
      }
    }

    ctx2d.restore();
  }

  /**
   * Pixel-level variety-show broadcast punch pass:
   * warm glossy saturation/contrast pop, soft studio vignette, and impact-synced flash + radial chromatic split.
   */
  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const goldRgb = parseHexColor(p.candyGold, [255, 200, 36]);
    const inkRgb = parseHexColor(p.contourInk, [45, 11, 78]);
    const stampRgb = parseHexColor(p.stampVermilion, [242, 46, 62]);

    const out = new Uint8ClampedArray(rgba.length);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const invMaxR2 = 1 / Math.max(1, cx * cx + cy * cy);

    const punch = clamp(st.hitFlash * 0.42 + st.burstEnergy * 0.08 * p.punchIntensity, 0, 0.55);
    const satBoost = 1.07 + 0.06 * p.punchIntensity + 0.04 * st.burstEnergy;
    const contrast = 1.05 + 0.035 * p.outlineScale;
    const vigAmt = 0.16 + 0.06 * (1 - st.pearlGlow) + 0.04 * Math.sin(st.t * 1.8);
    const chromaShift = Math.round(clamp((st.hitFlash * 2.8 + st.dropPunch * 2.0 + st.openPunch * 2.6) * p.punchIntensity, 0, 4));
    const grainSeed = Math.imul(st.frame | 0, 197) + 31;

    // Normalize warm tint influence from color params so parameter changes visibly steer grade
    const warmR = 0.99 + (goldRgb[0] / 255) * 0.035 + (stampRgb[0] / 255) * 0.015;
    const warmG = 0.99 + (goldRgb[1] / 255) * 0.02;
    const warmB = 0.98 + (inkRgb[2] / 255) * 0.025;

    for (let y = 0; y < h; y++) {
      const dy = y + 0.5 - cy;
      const dy2 = dy * dy;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = (row + x) * 4;
        const dx = x + 0.5 - cx;
        const r2 = (dx * dx + dy2) * invMaxR2;

        let r = rgba[i];
        let g = rgba[i + 1];
        let b = rgba[i + 2];

        // Impact chromatic fringe on hit beats
        if (chromaShift > 0) {
          const rx = clamp(x + chromaShift, 0, w - 1);
          const bx = clamp(x - chromaShift, 0, w - 1);
          r = lerp(r, rgba[(row + rx) * 4], 0.45 * clamp(r2 * 1.4, 0.25, 1));
          b = lerp(b, rgba[(row + bx) * 4 + 2], 0.45 * clamp(r2 * 1.4, 0.25, 1));
        }

        // Glossy contrast + saturation boost
        const lum = rgbLuma(r, g, b) * 255;
        r = (lum + (r - lum) * satBoost - 128) * contrast + 128;
        g = (lum + (g - lum) * satBoost - 128) * contrast + 128;
        b = (lum + (b - lum) * satBoost - 128) * contrast + 128;

        // Warm broadcast highlight polish + subtle studio vignette
        const dim = 1 - vigAmt * r2;
        const n = (hash2d(x, y, grainSeed) - 0.5) * 4.5;
        r = r * warmR * dim + n;
        g = g * warmG * dim + n;
        b = b * warmB * dim + n;

        // Subtle warm impact bloom lift
        if (punch > 0.02) {
          r = lerp(r, Math.min(255, r + goldRgb[0] * 0.28 + 38), punch * 0.45);
          g = lerp(g, Math.min(255, g + goldRgb[1] * 0.26 + 34), punch * 0.45);
          b = lerp(b, Math.min(255, b + goldRgb[2] * 0.20 + 26), punch * 0.45);
        }

        out[i] = clamp(Math.round(r), 0, 255);
        out[i + 1] = clamp(Math.round(g), 0, 255);
        out[i + 2] = clamp(Math.round(b), 0, 255);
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
      applyPostToCanvas: true,
      renderCanvas,
      process,
    },
    dispose() {
      layerCanvas = null;
      stickerCache.clear();
    },
  };
}
