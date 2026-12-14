// 来源：本文件参考 肖雄 sy-style-100 固定快照里 16-pagecam 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/16-pagecam/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/tilted-card-dolly comp implementation:
// 10s 1280x720 30fps pure-Canvas2D 2.5D floating dark-UI card workspace ("北冥远洋航迹剪辑台")
// projected via pure-JS 3D perspective mesh triangles (math3d.mjs) + pure-JS homography pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.
// All on-screen glyphs strictly use repository OFL font subsets (MaShanZheng, NotoSansSC, Barlow) with zero system-font fallback.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PANEL_LAYOUT, PARAMS_SPEC } from './evaluate.mjs';

const FOCAL_DIST = 1520;
const FONT_TITLE = '"MaShanZheng"';
const FONT_CN = '"NotoSansSC"';
const FONT_NUM = '"Barlow"';

// Strict glyph whitelist matching fonts/LICENSE.md subsets (exported for automated selftest verification).
export const FONT_SUBSET_GLYPHS = Object.freeze({
  MaShanZheng: '北冥 ',
  NotoSansSC: '05:54 远洋聘书·回复截止06:00 识别中…未能识别 导航·吴淞口23km AI眼镜·品牌短片·概念样片 提醒距还有分钟已发送0123456789%',
  Barlow: '0123456789:·…%. kmAIKM',
});

const THUMB_SCENES = Object.freeze([
  { label: '远洋 · 01', kind: 'dawnSea' },
  { label: '吴淞口 · 02', kind: 'lighthouse' },
  { label: '导航 · 03', kind: 'abyssKun' },
  { label: '短片 · 04', kind: 'crimsonCloud' },
  { label: '样片 · 05', kind: 'starChart' },
  { label: '23km · 06', kind: 'jadeBoat' },
  { label: '05:54 · 07', kind: 'harborNight' },
  { label: '06:00 · 08', kind: 'auroraIce' },
]);

const SLIDER_LABELS = Object.freeze(['远洋', '导航', '识别', '提醒', '截止']);

const TIMELINE_CLIPS = Object.freeze([
  { thumb: 0, track: 1, x: 76, w: 148 },
  { thumb: 1, track: 1, x: 229, w: 132 },
  { thumb: 2, track: 1, x: 366, w: 162 },
  { thumb: 3, track: 1, x: 533, w: 144 },
  { thumb: 4, track: 1, x: 682, w: 170 },
  { thumb: 5, track: 1, x: 857, w: 186 },
  { thumb: 6, track: 0, x: 118, w: 142 },
  { thumb: 7, track: 0, x: 468, w: 182 },
]);

const CAPTION_PILLS = Object.freeze([
  { x: 92, w: 186, text: '吴淞口 · 23km' },
  { x: 326, w: 152, text: '远洋导航' },
  { x: 544, w: 148, text: '识别中…' },
  { x: 758, w: 204, text: '已发送 · 06:00' },
]);

const MESH_SUBDIV = Object.freeze({
  top: [8, 1],
  lib: [4, 5],
  mon: [8, 5],
  ins: [4, 5],
  tl: [10, 3],
});

function makeSurface(hostCtx, w, h) {
  const doc = hostCtx?.canvas?.ownerDocument ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : null);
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

function rgbaStr(rgb, a = 1) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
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

/** Draw one of 8 vivid procedural Beiming maritime miniature paintings for thumbnails & filmstrips. */
function paintMiniScene(ctx, w, h, kind) {
  ctx.save();
  if (kind === 'dawnSea') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#1a274c');
    g.addColorStop(0.54, '#e07a47');
    g.addColorStop(0.58, '#f7c86b');
    g.addColorStop(0.62, '#1d375c');
    g.addColorStop(1, '#0b152a');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Sun glow + water reflection path
    ctx.fillStyle = '#ffe59c';
    ctx.beginPath();
    ctx.arc(w * 0.56, h * 0.52, h * 0.16, 0, TAU);
    ctx.fill();
    for (let k = 0; k < 8; k++) {
      const y = h * (0.61 + k * 0.045);
      const sw = w * (0.24 - k * 0.015);
      ctx.fillStyle = `rgba(255, 212, 126, ${(0.55 - k * 0.05).toFixed(2)})`;
      ctx.fillRect(w * 0.56 - sw * 0.5, y, sw, 2.2);
    }
    // Soaring Peng bird silhouettes
    ctx.strokeStyle = '#181c30';
    ctx.lineWidth = 2;
    for (let b = 0; b < 3; b++) {
      const bx = w * (0.28 + b * 0.14);
      const by = h * (0.28 + (b % 2) * 0.09);
      ctx.beginPath();
      ctx.moveTo(bx - 10, by + 3);
      ctx.quadraticCurveTo(bx - 4, by - 4, bx, by);
      ctx.quadraticCurveTo(bx + 4, by - 4, bx + 10, by + 3);
      ctx.stroke();
    }
  } else if (kind === 'lighthouse') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#10243e');
    g.addColorStop(0.62, '#224c6b');
    g.addColorStop(1, '#0c1828');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Sweeping light cone
    const cone = ctx.createLinearGradient(w * 0.34, h * 0.32, w, h * 0.18);
    cone.addColorStop(0, 'rgba(255, 232, 148, 0.72)');
    cone.addColorStop(1, 'rgba(255, 232, 148, 0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(w * 0.34, h * 0.31);
    ctx.lineTo(w, h * 0.06);
    ctx.lineTo(w, h * 0.44);
    ctx.closePath();
    ctx.fill();
    // Rocky pier + striped lighthouse
    ctx.fillStyle = '#0e1622';
    ctx.fillRect(0, h * 0.72, w * 0.55, h * 0.28);
    ctx.fillStyle = '#f2ede2';
    ctx.fillRect(w * 0.29, h * 0.32, w * 0.09, h * 0.42);
    ctx.fillStyle = '#d94d42';
    ctx.fillRect(w * 0.29, h * 0.40, w * 0.09, h * 0.09);
    ctx.fillRect(w * 0.29, h * 0.56, w * 0.09, h * 0.09);
    ctx.fillStyle = '#ffdf78';
    ctx.beginPath();
    ctx.arc(w * 0.335, h * 0.31, 5.5, 0, TAU);
    ctx.fill();
  } else if (kind === 'abyssKun') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#186a8c');
    g.addColorStop(0.55, '#0b3656');
    g.addColorStop(1, '#061528');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Underwater light shafts
    for (let r = 0; r < 4; r++) {
      ctx.fillStyle = 'rgba(130, 238, 255, 0.14)';
      ctx.beginPath();
      ctx.moveTo(w * (0.14 + r * 0.2), 0);
      ctx.lineTo(w * (0.24 + r * 0.2), 0);
      ctx.lineTo(w * (0.42 + r * 0.2), h);
      ctx.lineTo(w * (0.26 + r * 0.2), h);
      ctx.closePath();
      ctx.fill();
    }
    // Sweeping Kun silhouette
    ctx.fillStyle = '#071b30';
    ctx.beginPath();
    ctx.moveTo(w * 0.16, h * 0.62);
    ctx.quadraticCurveTo(w * 0.45, h * 0.28, w * 0.78, h * 0.48);
    ctx.quadraticCurveTo(w * 0.90, h * 0.56, w * 0.84, h * 0.68);
    ctx.quadraticCurveTo(w * 0.50, h * 0.62, w * 0.22, h * 0.78);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(116, 234, 255, 0.75)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  } else if (kind === 'crimsonCloud') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#361a47');
    g.addColorStop(0.45, '#d44d69');
    g.addColorStop(0.75, '#f29f67');
    g.addColorStop(1, '#1d394f');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255, 224, 180, 0.35)';
    for (let c = 0; c < 5; c++) {
      ctx.beginPath();
      ctx.ellipse(w * (0.15 + c * 0.2), h * (0.36 + (c % 2) * 0.1), w * 0.22, h * 0.12, 0, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = '#18243a';
    ctx.beginPath();
    ctx.moveTo(0, h);
    ctx.lineTo(0, h * 0.72);
    ctx.quadraticCurveTo(w * 0.32, h * 0.54, w * 0.62, h * 0.70);
    ctx.quadraticCurveTo(w * 0.84, h * 0.58, w, h * 0.68);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
  } else if (kind === 'starChart') {
    ctx.fillStyle = '#0d152c';
    ctx.fillRect(0, 0, w, h);
    for (let r = 1; r <= 4; r++) {
      ctx.strokeStyle = `rgba(126, 176, 255, ${(0.18 + r * 0.08).toFixed(2)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(w * 0.52, h * 0.58, r * h * 0.18, Math.PI * 1.05, Math.PI * 1.95);
      ctx.stroke();
    }
    for (let s = 0; s < 22; s++) {
      const sx = hash1d(s, 301) * w;
      const sy = hash1d(s, 709) * h * 0.78;
      ctx.fillStyle = s % 4 === 0 ? '#ffd773' : '#d6e6ff';
      ctx.beginPath();
      ctx.arc(sx, sy, s % 5 === 0 ? 2.1 : 1.1, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = '#16284a';
    ctx.fillRect(0, h * 0.76, w, h * 0.24);
  } else if (kind === 'jadeBoat') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#1b4757');
    g.addColorStop(0.5, '#2b8a88');
    g.addColorStop(1, '#0e2d3b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Layered stylized swells
    for (let l = 0; l < 3; l++) {
      ctx.fillStyle = l === 0 ? '#1d6973' : l === 1 ? '#144c5c' : '#0a2938';
      ctx.beginPath();
      ctx.moveTo(0, h);
      for (let x = 0; x <= w; x += 8) {
        const y = h * (0.50 + l * 0.14) + Math.sin(x * 0.055 + l * 1.9) * 8;
        ctx.lineTo(x, y);
      }
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();
    }
    // Skiff with glowing warm lantern
    ctx.fillStyle = '#241b1a';
    ctx.beginPath();
    ctx.moveTo(w * 0.36, h * 0.58);
    ctx.lineTo(w * 0.64, h * 0.58);
    ctx.lineTo(w * 0.58, h * 0.68);
    ctx.lineTo(w * 0.42, h * 0.68);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#ffb84d';
    ctx.beginPath();
    ctx.arc(w * 0.58, h * 0.50, 4.5, 0, TAU);
    ctx.fill();
  } else if (kind === 'harborNight') {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#0d1429');
    g.addColorStop(0.58, '#1e2c4f');
    g.addColorStop(1, '#0a1120');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    // Harbor skyline & gantry silhouettes
    ctx.fillStyle = '#0d1526';
    for (let i = 0; i < 6; i++) {
      const bx = i * w * 0.17 + 4;
      const bh = h * (0.20 + hash1d(i, 41) * 0.24);
      ctx.fillRect(bx, h * 0.62 - bh, w * 0.12, bh);
    }
    // Glowing amber dock lamps & water reflections
    for (let i = 0; i < 7; i++) {
      const lx = w * (0.1 + i * 0.13);
      ctx.fillStyle = i % 2 === 0 ? '#ffae45' : '#63c7ff';
      ctx.fillRect(lx, h * 0.59, 4, 4);
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 174, 69, 0.36)' : 'rgba(99, 199, 255, 0.34)';
      ctx.fillRect(lx - 1, h * 0.65, 6, h * 0.28);
    }
  } else {
    // auroraIce
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#091124');
    g.addColorStop(0.65, '#122944');
    g.addColorStop(1, '#09182c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const aur = ctx.createLinearGradient(0, h * 0.12, w, h * 0.42);
    aur.addColorStop(0, 'rgba(62, 232, 178, 0.08)');
    aur.addColorStop(0.45, 'rgba(62, 232, 178, 0.72)');
    aur.addColorStop(0.78, 'rgba(136, 114, 255, 0.62)');
    aur.addColorStop(1, 'rgba(136, 114, 255, 0.05)');
    ctx.strokeStyle = aur;
    ctx.lineWidth = h * 0.16;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(w * 0.06, h * 0.42);
    ctx.bezierCurveTo(w * 0.35, h * 0.12, w * 0.62, h * 0.46, w * 0.94, h * 0.18);
    ctx.stroke();
    ctx.fillStyle = '#9fd8f5';
    ctx.beginPath();
    ctx.moveTo(w * 0.12, h * 0.84);
    ctx.lineTo(w * 0.44, h * 0.74);
    ctx.lineTo(w * 0.52, h * 0.86);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** Paint the live animated Beiming maritime voyage film inside the central Preview Monitor card. */
function paintLiveMonitorFootage(ctx, w, h, st, accentRgb) {
  const pt = st.playTimeSec;
  ctx.save();

  // 1. Twilight pelagic sky gradient (warm amber horizon rising to deep slate-indigo zenith)
  const sky = ctx.createLinearGradient(0, 0, 0, h * 0.64);
  sky.addColorStop(0, '#0f1b38');
  sky.addColorStop(0.48, '#233b68');
  sky.addColorStop(0.78, '#b85c52');
  sky.addColorStop(1, '#f4b566');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, h * 0.64);

  // Subtle stars in upper twilight zenith
  for (let i = 0; i < 24; i++) {
    const sx = hash1d(i, 107) * w;
    const sy = hash1d(i, 211) * h * 0.32;
    const tw = 0.45 + 0.55 * Math.sin(pt * 2.4 + i * 1.7);
    ctx.fillStyle = `rgba(225, 238, 255, ${(0.45 * tw).toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(sx, sy, i % 5 === 0 ? 1.8 : 1.0, 0, TAU);
    ctx.fill();
  }

  // Rising golden sun disc & atmospheric halo near horizon
  const sunX = w * 0.60 + pt * 4.0;
  const sunY = h * 0.54 - pt * 2.2;
  const sunHalo = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, h * 0.34);
  sunHalo.addColorStop(0, 'rgba(255, 238, 178, 0.92)');
  sunHalo.addColorStop(0.32, 'rgba(248, 166, 94, 0.48)');
  sunHalo.addColorStop(1, 'rgba(248, 166, 94, 0)');
  ctx.fillStyle = sunHalo;
  ctx.fillRect(0, 0, w, h * 0.72);

  ctx.fillStyle = '#fff0bc';
  ctx.beginPath();
  ctx.arc(sunX, sunY, h * 0.088, 0, TAU);
  ctx.fill();

  // Soft layered twilight cloud banks with warm sunlit underside (painterly silhouettes)
  const cloudBanks = [
    { x: 0.18, y: 0.25, w: 96, h: 16, spd: 8 },
    { x: 0.54, y: 0.19, w: 120, h: 18, spd: 6 },
    { x: 0.84, y: 0.28, w: 92, h: 15, spd: 10 },
    { x: 0.36, y: 0.35, w: 78, h: 12, spd: 11 },
  ];
  for (let c = 0; c < cloudBanks.length; c++) {
    const cb = cloudBanks[c];
    const cx = ((w * cb.x + pt * cb.spd) % (w + 220)) - 110;
    const cy = h * cb.y;
    const cg = ctx.createLinearGradient(cx, cy - cb.h, cx, cy + cb.h);
    cg.addColorStop(0, 'rgba(62, 82, 134, 0.32)');
    cg.addColorStop(0.65, 'rgba(228, 146, 118, 0.28)');
    cg.addColorStop(1, 'rgba(255, 208, 144, 0.38)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.moveTo(cx - cb.w, cy + cb.h * 0.4);
    ctx.quadraticCurveTo(cx - cb.w * 0.55, cy - cb.h * 1.05, cx - cb.w * 0.12, cy - cb.h * 0.55);
    ctx.quadraticCurveTo(cx + cb.w * 0.22, cy - cb.h * 1.35, cx + cb.w * 0.62, cy - cb.h * 0.35);
    ctx.quadraticCurveTo(cx + cb.w * 0.92, cy - cb.h * 0.15, cx + cb.w, cy + cb.h * 0.45);
    ctx.closePath();
    ctx.fill();
  }

  // 2. Distant Wusongkou rocky cape + lighthouse with sweeping golden beacon cone
  const lhX = w * 0.22;
  const lhBaseY = h * 0.62;
  const beamAngle = -0.22 + Math.sin(pt * 1.15) * 0.28;
  ctx.save();
  ctx.translate(lhX, lhBaseY - 62);
  ctx.rotate(beamAngle);
  const beamGrad = ctx.createLinearGradient(0, 0, w * 0.72, 0);
  beamGrad.addColorStop(0, 'rgba(255, 236, 160, 0.56)');
  beamGrad.addColorStop(0.6, 'rgba(255, 224, 136, 0.18)');
  beamGrad.addColorStop(1, 'rgba(255, 224, 136, 0)');
  ctx.fillStyle = beamGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w * 0.72, -52);
  ctx.lineTo(w * 0.72, 34);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Harbor cliff silhouette
  ctx.fillStyle = '#131d33';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.63);
  ctx.lineTo(0, h * 0.54);
  ctx.quadraticCurveTo(w * 0.12, h * 0.50, w * 0.27, h * 0.59);
  ctx.lineTo(w * 0.34, h * 0.63);
  ctx.closePath();
  ctx.fill();

  // Lighthouse tower
  ctx.fillStyle = '#eae5d8';
  ctx.beginPath();
  ctx.moveTo(lhX - 8, lhBaseY - 4);
  ctx.lineTo(lhX - 5, lhBaseY - 64);
  ctx.lineTo(lhX + 5, lhBaseY - 64);
  ctx.lineTo(lhX + 8, lhBaseY - 4);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#d94e43';
  ctx.fillRect(lhX - 6.5, lhBaseY - 48, 13, 12);
  ctx.fillRect(lhX - 7.3, lhBaseY - 24, 14.6, 12);
  ctx.fillStyle = '#ffe588';
  ctx.beginPath();
  ctx.arc(lhX, lhBaseY - 63, 6.2, 0, TAU);
  ctx.fill();

  // 3. Layered deep pelagic ocean with golden sun shimmer path
  const sea = ctx.createLinearGradient(0, h * 0.61, 0, h);
  sea.addColorStop(0, '#1c3b63');
  sea.addColorStop(0.45, '#102847');
  sea.addColorStop(1, '#081529');
  ctx.fillStyle = sea;
  ctx.fillRect(0, h * 0.61, w, h * 0.39);

  // Sun reflection bars dancing on the water
  for (let r = 0; r < 14; r++) {
    const ry = h * (0.63 + r * 0.026);
    const rw = (58 + (14 - r) * 6) * (0.78 + 0.22 * Math.sin(pt * 4.5 + r * 1.4));
    const rx = sunX + Math.sin(pt * 2.2 + r) * 9 - rw * 0.5;
    ctx.fillStyle = `rgba(255, 206, 122, ${(0.44 - r * 0.025).toFixed(2)})`;
    ctx.fillRect(rx, ry, rw, 2.5);
  }

  // 4. Hero subject: Graceful luminous Kun whale-leviathan breaching the twilight swells
  const kunU = clamp(pt / 4.7, 0, 1);
  const kunX = lerp(w * 0.38, w * 0.70, kunU);
  const kunArcY = h * 0.635 - Math.sin(kunU * Math.PI * 0.92 + 0.16) * h * 0.155;
  const kunRot = lerp(-0.24, 0.16, kunU);
  ctx.save();
  ctx.translate(kunX, kunArcY);
  ctx.rotate(kunRot);

  // Soft bioluminescent cyan-amber aura behind Kun body
  const kunAura = ctx.createRadialGradient(8, -8, 10, 8, -4, 128);
  kunAura.addColorStop(0, 'rgba(98, 228, 250, 0.34)');
  kunAura.addColorStop(0.55, 'rgba(255, 198, 118, 0.14)');
  kunAura.addColorStop(1, 'rgba(92, 224, 248, 0)');
  ctx.fillStyle = kunAura;
  ctx.beginPath();
  ctx.arc(8, -4, 128, 0, TAU);
  ctx.fill();

  // Streamlined organic Kun silhouette with sculpted cyan-navy gradient
  const bodyGrad = ctx.createLinearGradient(0, -34, 0, 26);
  bodyGrad.addColorStop(0, '#1e5078');
  bodyGrad.addColorStop(0.45, '#0f2b4b');
  bodyGrad.addColorStop(1, '#08162a');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(-104, 14);
  ctx.bezierCurveTo(-56, -34, 34, -32, 92, -6);
  ctx.quadraticCurveTo(110, 3, 104, 14);
  ctx.bezierCurveTo(64, 25, -18, 24, -104, 14);
  ctx.closePath();
  ctx.fill();

  // Subtle pale-cyan underbelly grooves
  ctx.strokeStyle = 'rgba(136, 224, 248, 0.22)';
  ctx.lineWidth = 1.2;
  for (let g = 0; g < 3; g++) {
    ctx.beginPath();
    ctx.moveTo(20, 12 + g * 3.5);
    ctx.quadraticCurveTo(60, 15 + g * 2.5, 92, 11 + g * 1.2);
    ctx.stroke();
  }

  // Sweeping sunlit-cyan rim highlight along dorsal crest
  const rimGrad = ctx.createLinearGradient(-90, 0, 102, 0);
  rimGrad.addColorStop(0, 'rgba(110, 232, 255, 0.45)');
  rimGrad.addColorStop(0.5, '#96f2ff');
  rimGrad.addColorStop(1, '#ffe49e');
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(-94, 11);
  ctx.bezierCurveTo(-52, -32, 34, -30, 92, -5);
  ctx.quadraticCurveTo(106, 2, 104, 10);
  ctx.stroke();

  // Sweeping crescent tail fluke
  ctx.fillStyle = '#0e2948';
  ctx.beginPath();
  ctx.moveTo(-94, 12);
  ctx.quadraticCurveTo(-124, -12, -134, -27);
  ctx.quadraticCurveTo(-112, 2, -110, 16);
  ctx.quadraticCurveTo(-124, 32, -130, 40);
  ctx.quadraticCurveTo(-104, 26, -90, 16);
  ctx.closePath();
  ctx.fill();

  // Flowing swept crescent pectoral fin pulsing gracefully
  const finFlap = Math.sin(pt * 3.6) * 5.5;
  const finGrad = ctx.createLinearGradient(28, 10, -44, 48);
  finGrad.addColorStop(0, '#17426b');
  finGrad.addColorStop(0.55, '#1f5d8c');
  finGrad.addColorStop(1, 'rgba(116, 228, 250, 0.68)');
  ctx.fillStyle = finGrad;
  ctx.beginPath();
  ctx.moveTo(28, 10);
  ctx.bezierCurveTo(10, 28 + finFlap * 0.5, -18, 44 + finFlap, -46, 46 + finFlap);
  ctx.bezierCurveTo(-24, 34 + finFlap * 0.4, -6, 22 + finFlap * 0.2, 2, 12);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(168, 240, 255, 0.68)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(26, 11);
  ctx.bezierCurveTo(8, 28 + finFlap * 0.5, -18, 43 + finFlap, -45, 45 + finFlap);
  ctx.stroke();

  // Warm golden eye glint
  ctx.fillStyle = '#ffe592';
  ctx.beginPath();
  ctx.arc(74, 2, 2.8, 0, TAU);
  ctx.fill();
  ctx.restore();

  // Sparkling water spray droplets rising ONLY along the wake behind & below Kun at waterline
  for (let p = 0; p < 16; p++) {
    const px = kunX - 118 + hash1d(p, 503) * 105;
    const rise = (pt * 24 + hash1d(p, 809) * 32) % 32;
    const py = h * 0.69 - rise;
    const alpha = (1 - rise / 32) * 0.85;
    const pr = 1.1 + (p % 3) * 0.7;
    ctx.fillStyle = p % 2 === 0
      ? `rgba(148, 242, 255, ${alpha.toFixed(2)})`
      : `rgba(255, 228, 162, ${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, TAU);
    ctx.fill();
  }

  // 5. Foreground rolling parallax ocean waves
  for (let layer = 0; layer < 3; layer++) {
    const baseY = h * (0.69 + layer * 0.105);
    const speed = (1.6 + layer * 1.1) * pt;
    ctx.fillStyle = layer === 0 ? 'rgba(20, 52, 86, 0.88)' : layer === 1 ? 'rgba(13, 35, 62, 0.92)' : '#09182e';
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 12) {
      const y = baseY + Math.sin(x * (0.018 + layer * 0.005) - speed) * (6 + layer * 3)
        + Math.cos(x * 0.041 + speed * 0.7) * 2.5;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();
    // Crisp cyan-gold wave crest highlight
    ctx.strokeStyle = layer === 0 ? 'rgba(135, 226, 252, 0.42)' : 'rgba(255, 212, 138, 0.25)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 12) {
      const y = baseY + Math.sin(x * (0.018 + layer * 0.005) - speed) * (6 + layer * 3)
        + Math.cos(x * 0.041 + speed * 0.7) * 2.5;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // 6. Subtle expedition telemetry corner brackets inside monitor
  ctx.strokeStyle = 'rgba(235, 242, 255, 0.42)';
  ctx.lineWidth = 1.5;
  const m = 14;
  const bl = 14;
  ctx.beginPath();
  ctx.moveTo(m, m + bl); ctx.lineTo(m, m); ctx.lineTo(m + bl, m);
  ctx.moveTo(w - m - bl, m); ctx.lineTo(w - m, m); ctx.lineTo(w - m, m + bl);
  ctx.moveTo(m, h - m - bl); ctx.lineTo(m, h - m); ctx.lineTo(m + bl, h - m);
  ctx.moveTo(w - m - bl, h - m); ctx.lineTo(w - m, h - m); ctx.lineTo(w - m, h - m - bl);
  ctx.stroke();

  ctx.fillStyle = 'rgba(240, 246, 255, 0.82)';
  ctx.font = `500 13px ${FONT_NUM}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('23km · 05:54', m + 8, m + 6);

  // Recording dot when playing
  if (st.isPlaying) {
    const pulse = 0.55 + 0.45 * Math.sin(pt * 6.0);
    ctx.fillStyle = `rgba(255, 86, 108, ${pulse.toFixed(2)})`;
    ctx.beginPath();
    ctx.arc(w - m - 14, m + 12, 4.5, 0, TAU);
    ctx.fill();
  } else {
    // Pre-playback dimmed veil + frosted play circle button
    ctx.fillStyle = 'rgba(8, 12, 22, 0.46)';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = rgbaStr(accentRgb, 0.24);
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.5, 36, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(w * 0.5 - 10, h * 0.5 - 14);
    ctx.lineTo(w * 0.5 + 16, h * 0.5);
    ctx.lineTo(w * 0.5 - 10, h * 0.5 + 14);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function paintCardBase(ctx, w, h, radius = 12) {
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  roundedRectPath(ctx, 0.5, 0.5, w - 1, h - 1, radius);
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, 'rgba(28, 32, 46, 0.97)');
  bg.addColorStop(1, 'rgba(18, 21, 31, 0.98)');
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.clip();

  // Top edge specular sheen line inside glass card
  ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.fillRect(0, 0, w, 1.5);
  ctx.restore();
}

function paintPanelHeader(ctx, w, h, titleText) {
  ctx.save();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.07)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, h - 0.5);
  ctx.lineTo(w, h - 0.5);
  ctx.stroke();

  ctx.fillStyle = '#adb5ca';
  ctx.font = `500 12.5px ${FONT_CN}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleText, 14, h * 0.52);
  ctx.restore();
}

/** Paint Top Window Bar card texture (1066 x 40). */
function paintTopCard(ctx, w, h, st, accentRgb) {
  paintCardBase(ctx, w, h, 11);
  ctx.save();
  roundedRectPath(ctx, 0, 0, w, h, 11);
  ctx.clip();

  // Three window control dots
  const dotCols = ['#ff5f57', '#febc2e', '#28c840'];
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = dotCols[i];
    ctx.beginPath();
    ctx.arc(20 + i * 16, h * 0.5, 4.6, 0, TAU);
    ctx.fill();
  }

  // Calligraphic Beiming emblem + project subtitle
  ctx.fillStyle = '#eef2ff';
  ctx.font = `400 20px ${FONT_TITLE}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('北冥', 74, h * 0.52);

  ctx.fillStyle = '#7e88a6';
  ctx.font = `400 13px ${FONT_CN}`;
  ctx.fillText('· 远洋导航 · 概念样片', 124, h * 0.52);

  // Glowing gradient AI action pill on right side
  const btnW = 128;
  const btnH = 26;
  const btnCx = w - 16 - btnW * 0.5;
  const btnCy = h * 0.5;
  ctx.save();
  ctx.translate(btnCx, btnCy);
  ctx.scale(st.buttonPress, st.buttonPress);

  // Outer pill glow halo
  const halo = ctx.createRadialGradient(0, 0, 6, 0, 0, btnW * 0.72);
  halo.addColorStop(0, rgbaStr(accentRgb, st.buttonPhase >= 1 ? 0.55 : 0.35));
  halo.addColorStop(1, rgbaStr(accentRgb, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(-btnW * 0.75, -24, btnW * 1.5, 48);

  const pillG = ctx.createLinearGradient(-btnW * 0.5, -btnH * 0.5, btnW * 0.5, btnH * 0.5);
  pillG.addColorStop(0, rgbaStr(accentRgb, 1));
  pillG.addColorStop(1, st.buttonPhase === 2 ? '#42c49e' : '#9c5cff');
  roundedRectPath(ctx, -btnW * 0.5, -btnH * 0.5, btnW, btnH, 13);
  ctx.fillStyle = pillG;
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // Four-point sparkle icon inside button
  const sx = -btnW * 0.5 + 16;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(sx, -6.5);
  ctx.lineTo(sx + 2, -2);
  ctx.lineTo(sx + 6.5, 0);
  ctx.lineTo(sx + 2, 2);
  ctx.lineTo(sx, 6.5);
  ctx.lineTo(sx - 2, 2);
  ctx.lineTo(sx - 6.5, 0);
  ctx.lineTo(sx - 2, -2);
  ctx.closePath();
  ctx.fill();

  const btnText = st.buttonPhase === 0 ? 'AI 概念样片' : st.buttonPhase === 1 ? 'AI 识别中…' : 'AI 已发送';
  ctx.fillStyle = '#ffffff';
  ctx.font = `500 12.5px ${FONT_CN}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(btnText, sx + 11, 0.5);
  ctx.restore();

  ctx.restore();
}

/** Paint Left Media Library card texture (240 x 344). */
function paintLibCard(ctx, w, h, thumbCanvases) {
  paintCardBase(ctx, w, h, 12);
  ctx.save();
  roundedRectPath(ctx, 0, 0, w, h, 12);
  ctx.clip();
  paintPanelHeader(ctx, w, 30, '概念样片 · 08');

  const tw = 98;
  const th = 55;
  for (let i = 0; i < THUMB_SCENES.length; i++) {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const tx = 14 + col * 112;
    const ty = 40 + row * 74;

    ctx.save();
    roundedRectPath(ctx, tx, ty, tw, th, 6);
    ctx.clip();
    if (thumbCanvases[i]) {
      ctx.drawImage(thumbCanvases[i], tx, ty, tw, th);
    } else {
      paintMiniScene(ctx, tw, th, THUMB_SCENES[i].kind);
    }
    ctx.restore();

    roundedRectPath(ctx, tx, ty, tw, th, 6);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#929bb3';
    ctx.font = `400 10.5px ${FONT_CN}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(THUMB_SCENES[i].label, tx + 2, ty + th + 4);
  }
  ctx.restore();
}

/** Paint Center Preview Monitor card texture (566 x 344). */
function paintMonitorCard(ctx, w, h, st, accentRgb) {
  paintCardBase(ctx, w, h, 12);
  ctx.save();
  roundedRectPath(ctx, 0, 0, w, h, 12);
  ctx.clip();
  paintPanelHeader(ctx, w, 30, '品牌短片 · 吴淞口 23km');

  // 16:9 Live viewport canvas inside monitor card
  const vx = 27;
  const vy = 40;
  const vw = 512;
  const vh = 274;
  ctx.save();
  roundedRectPath(ctx, vx, vy, vw, vh, 8);
  ctx.clip();
  ctx.translate(vx, vy);
  paintLiveMonitorFootage(ctx, vw, vh, st, accentRgb);
  ctx.restore();

  roundedRectPath(ctx, vx, vy, vw, vh, 8);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  // Live Barlow timecode footer
  const secs = Math.floor(st.playTimeSec);
  const frms = Math.floor((st.playTimeSec % 1) * 30);
  const tcText = `00:00:${String(secs).padStart(2, '0')}:${String(frms).padStart(2, '0')}  ·  00:00:10:00`;
  ctx.fillStyle = st.isPlaying ? '#d8e0f5' : '#8a93ac';
  ctx.font = `500 11.5px ${FONT_NUM}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(tcText, vx + 2, h - 14);

  ctx.fillStyle = '#6f7996';
  ctx.textAlign = 'right';
  ctx.fillText('100%', vx + vw - 2, h - 14);
  ctx.restore();
}

/** Paint Right Inspector card texture (240 x 344). */
function paintInspectorCard(ctx, w, h, st, accentRgb) {
  paintCardBase(ctx, w, h, 12);
  ctx.save();
  roundedRectPath(ctx, 0, 0, w, h, 12);
  ctx.clip();
  paintPanelHeader(ctx, w, 30, '导航 · AI');

  for (let i = 0; i < SLIDER_LABELS.length; i++) {
    const val = st.sliderValues[i];
    const rowY = 48 + i * 58;

    ctx.fillStyle = '#c5cce0';
    ctx.font = `400 12.5px ${FONT_CN}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(SLIDER_LABELS[i], 18, rowY);

    ctx.fillStyle = '#8b95b3';
    ctx.font = `500 12px ${FONT_NUM}`;
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(val * 100)}%`, w - 18, rowY + 1);

    // Track rail
    const rx = 18;
    const rw = w - 36;
    const ry = rowY + 26;
    roundedRectPath(ctx, rx, ry, rw, 5, 2.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
    ctx.fill();

    // Active glowing gradient fill
    const fw = rw * val;
    const sg = ctx.createLinearGradient(rx, ry, rx + rw, ry);
    sg.addColorStop(0, rgbaStr(accentRgb, 1));
    sg.addColorStop(1, '#a06bff');
    roundedRectPath(ctx, rx, ry, Math.max(6, fw), 5, 2.5);
    ctx.fillStyle = sg;
    ctx.fill();

    // Crisp white slider knob
    const kx = rx + fw;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.arc(kx, ry + 3.5, 8.2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(kx, ry + 2.5, 7.2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = rgbaStr(accentRgb, 0.85);
    ctx.beginPath();
    ctx.arc(kx, ry + 2.5, 2.4, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

/** Paint Bottom Multi-Track Timeline card texture (1066 x 196). */
function paintTimelineCard(ctx, w, h, st, thumbCanvases) {
  paintCardBase(ctx, w, h, 12);
  ctx.save();
  roundedRectPath(ctx, 0, 0, w, h, 12);
  ctx.clip();
  paintPanelHeader(ctx, w, 28, '短片 · 05:54 · 06:00');

  // Time ruler ticks along top of track lanes
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  for (let x = 74; x < w - 16; x += 24) {
    const major = ((x - 74) % 96) === 0;
    ctx.beginPath();
    ctx.moveTo(x, 28);
    ctx.lineTo(x, major ? 36 : 32);
    ctx.stroke();
  }

  // Four horizontal recessed track lanes
  const trackYs = [38, 76, 114, 152];
  const trackLabels = ['02', '01', '提醒', '03'];
  for (let r = 0; r < 4; r++) {
    const ty = trackYs[r];
    roundedRectPath(ctx, 72, ty, w - 86, 32, 6);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.036)';
    ctx.fill();

    // Left track badge
    ctx.fillStyle = r === 2 ? '#e8a254' : '#7f89a6';
    ctx.font = r === 2 ? `500 11.5px ${FONT_CN}` : `500 11.5px ${FONT_NUM}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(trackLabels[r], 16, ty + 16);
  }

  // Landed filmstrip clips on tracks 01 & 02 (in-flight clips draw unclipped in true 3D space!)
  for (let i = 0; i < TIMELINE_CLIPS.length; i++) {
    const clip = TIMELINE_CLIPS[i];
    const prog = st.clipProgress[i];
    if (prog < 0.94) continue;
    const cx = clip.x;
    const cy = trackYs[clip.track] + 2;
    const cw = clip.w;
    const ch = 28;

    ctx.save();
    roundedRectPath(ctx, cx, cy, cw, ch, 5);
    ctx.clip();
    const tc = thumbCanvases[clip.thumb];
    const tileW = 50;
    for (let tx = 0; tx < cw; tx += tileW) {
      if (tc) ctx.drawImage(tc, cx + tx, cy, tileW, ch);
      else {
        ctx.fillStyle = '#2d4675';
        ctx.fillRect(cx + tx, cy, tileW, ch);
      }
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.82)';
    ctx.fillRect(cx, cy, 3, ch);
    roundedRectPath(ctx, cx + 0.5, cy + 0.5, cw - 1, ch - 1, 5);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  // Warm amber/coral caption pills popping into track 2 ("提醒")
  for (let i = 0; i < CAPTION_PILLS.length; i++) {
    const cap = CAPTION_PILLS[i];
    const prog = st.captionProgress[i];
    if (prog <= 0.01) continue;
    const sc = clamp(prog, 0, 1.10);
    const cy = trackYs[2] + 4;
    const ch = 24;
    ctx.save();
    ctx.globalAlpha = clamp(prog * 2.8, 0, 1);
    ctx.translate(cap.x + cap.w * 0.5, cy + ch * 0.5);
    ctx.scale(sc, sc);
    ctx.translate(-cap.w * 0.5, -ch * 0.5);

    const cg = ctx.createLinearGradient(0, 0, cap.w, ch);
    cg.addColorStop(0, '#ffbd54');
    cg.addColorStop(1, '#ff7840');
    roundedRectPath(ctx, 0, 0, cap.w, ch, 6);
    ctx.fillStyle = cg;
    ctx.fill();

    ctx.fillStyle = '#261002';
    ctx.font = `500 12px ${FONT_CN}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(cap.text, 10, ch * 0.53);
    ctx.restore();
  }

  // Emerald audio waveform wiping left-to-right on track 3
  const waveX = 76;
  const waveW = w - 94;
  const waveY = trackYs[3] + 16;
  const revealW = waveW * st.waveformReveal;
  if (revealW > 1) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(waveX, trackYs[3], revealW, 32);
    ctx.clip();
    for (let x = 0; x < waveW; x += 3.5) {
      const env = Math.abs(Math.sin(x * 0.043) * Math.sin(x * 0.011 + 0.9));
      const amp = 4 + 17 * env + 4 * hash1d(Math.floor(x), 917);
      ctx.fillStyle = x % 7 === 0 ? 'rgba(116, 245, 200, 0.90)' : 'rgba(66, 214, 166, 0.78)';
      ctx.fillRect(waveX + x, waveY - amp * 0.5, 2, amp);
    }
    ctx.restore();
  }

  // Glowing crimson vertical playhead sweeping smoothly across tracks
  const phX = 74 + st.playheadU * (w - 92);
  ctx.save();
  const phGlow = ctx.createLinearGradient(phX - 10, 0, phX + 10, 0);
  phGlow.addColorStop(0, 'rgba(255, 76, 108, 0)');
  phGlow.addColorStop(0.5, 'rgba(255, 76, 108, 0.42)');
  phGlow.addColorStop(1, 'rgba(255, 76, 108, 0)');
  ctx.fillStyle = phGlow;
  ctx.fillRect(phX - 10, 30, 20, h - 34);

  ctx.fillStyle = '#ff4c6c';
  ctx.fillRect(phX - 1.2, 32, 2.4, h - 36);
  // Playhead cap diamond
  ctx.beginPath();
  ctx.moveTo(phX - 6, 28);
  ctx.lineTo(phX + 6, 28);
  ctx.lineTo(phX + 6, 35);
  ctx.lineTo(phX, 41);
  ctx.lineTo(phX - 6, 35);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.restore();
}

/** Build the 3D workspace model-view-projection matrix via math3d.mjs. */
function buildCameraMvp(st, W, H) {
  const fovDeg = 2 * Math.atan((H * 0.5) / FOCAL_DIST) * (180 / Math.PI);
  const proj = mat4.perspective(fovDeg, W / H, 60, 8000);
  const view = mat4.lookAt([0, 0, FOCAL_DIST], [0, 0, 0], [0, 1, 0]);

  const yawRad = (st.yawDeg * Math.PI) / 180;
  const pitchRad = (st.pitchDeg * Math.PI) / 180;

  let world = mat4.scale(st.cameraScale, st.cameraScale, st.cameraScale);
  world = mat4.mul(mat4.rotateY(yawRad), world);
  world = mat4.mul(mat4.rotateX(-pitchRad), world);
  world = mat4.mul(mat4.translate(st.panX, -st.panY, 0), world);

  return {
    mvp: mat4.mul(proj, mat4.mul(view, world)),
    mv: mat4.mul(view, world),
  };
}

function projectWorkspacePt(wx, wy, wz, mvp, W, H) {
  return projectPerspective([wx, -wy, wz], mvp, W, H);
}

/** Sample a smooth rounded-rectangle perimeter polyline in local card space [0..w] x [0..h]. */
function sampleRoundedPerimeter(w, h, r, segsPerCorner = 4) {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  const pts = [];
  const corners = [
    { cx: w - rr, cy: rr, a0: -Math.PI * 0.5, a1: 0 },
    { cx: w - rr, cy: h - rr, a0: 0, a1: Math.PI * 0.5 },
    { cx: rr, cy: h - rr, a0: Math.PI * 0.5, a1: Math.PI },
    { cx: rr, cy: rr, a0: Math.PI, a1: Math.PI * 1.5 },
  ];
  for (let c = 0; c < 4; c++) {
    const corner = corners[c];
    for (let s = 0; s <= segsPerCorner; s++) {
      const a = lerp(corner.a0, corner.a1, s / segsPerCorner);
      pts.push([corner.cx + Math.cos(a) * rr, corner.cy + Math.sin(a) * rr]);
    }
  }
  return pts;
}

/** Draw one affine-mapped triangle from source canvas onto screen with slight seam-sealing clip dilation. */
function drawTexturedTriangle(ctx, img, u0, v0, u1, v1, u2, v2, x0, y0, x1, y1, x2, y2, dilatePx = 0.72) {
  const du1 = u1 - u0;
  const dv1 = v1 - v0;
  const du2 = u2 - u0;
  const dv2 = v2 - v0;
  const det = du1 * dv2 - du2 * dv1;
  if (Math.abs(det) < 1e-6) return;
  const invDet = 1 / det;

  const dx1 = x1 - x0;
  const dy1 = y1 - y0;
  const dx2 = x2 - x0;
  const dy2 = y2 - y0;

  const a = (dx1 * dv2 - dx2 * dv1) * invDet;
  const b = (dy1 * dv2 - dy2 * dv1) * invDet;
  const c = (dx2 * du1 - dx1 * du2) * invDet;
  const d = (dy2 * du1 - dy1 * du2) * invDet;
  const e = x0 - a * u0 - c * v0;
  const f = y0 - b * u0 - d * v0;

  const mx = (x0 + x1 + x2) / 3;
  const my = (y0 + y1 + y2) / 3;
  const expand = (px, py) => {
    const vx = px - mx;
    const vy = py - my;
    const len = Math.hypot(vx, vy) || 1;
    return [px + (vx / len) * dilatePx, py + (vy / len) * dilatePx];
  };
  const [ex0, ey0] = expand(x0, y0);
  const [ex1, ey1] = expand(x1, y1);
  const [ex2, ey2] = expand(x2, y2);

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ex0, ey0);
  ctx.lineTo(ex1, ey1);
  ctx.lineTo(ex2, ey2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(a, b, c, d, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/** Render a single floating UI card in true 3D perspective (shadow + thick glass bevel + warped texture + rim). */
function drawCardInPerspective(ctx, spec, pState, texCanvas, blurScratch, mvp, W, H, radius) {
  if (pState.opacity <= 0.01) return;
  const wx0 = spec.x;
  const wy0 = spec.y + pState.yOffset;
  const wz = pState.z;
  const perim = sampleRoundedPerimeter(spec.w, spec.h, radius, 4);

  const tracePoly = (offsetX, offsetY, zVal) => {
    ctx.beginPath();
    for (let i = 0; i < perim.length; i++) {
      const p = projectWorkspacePt(wx0 + perim[i][0] + offsetX, wy0 + perim[i][1] + offsetY, zVal, mvp, W, H);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
  };

  ctx.save();
  ctx.globalAlpha = pState.opacity;

  // 1. Multi-layer soft 3D cast drop shadow floating behind the tilted card
  const shDist = 22 + Math.max(0, wz) * 0.25;
  for (let s = 2; s >= 0; s--) {
    const spread = (s + 1) * 7;
    tracePoly(shDist * 0.55 + spread * 0.4, shDist * 0.75 + spread * 0.4, wz - 24 - s * 10);
    ctx.fillStyle = `rgba(3, 5, 11, ${(0.24 - s * 0.065).toFixed(3)})`;
    ctx.fill();
  }

  // 2. Tangible 3D obsidian-glass edge slab behind card face (clearly readable rim on oblique tilt)
  const thick = 6.5;
  tracePoly(0, 0, wz - thick);
  ctx.fillStyle = 'rgba(17, 22, 36, 0.96)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(150, 174, 245, 0.26)';
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // 3. Prepare source texture (optional GPU-accelerated optical DoF blur on padded scratch canvas)
  let srcImg = texCanvas;
  let pad = 0;
  const useBlur = pState.blurPx > 0.35 && blurScratch;
  if (useBlur) {
    pad = 14;
    const bw = spec.w + pad * 2;
    const bh = spec.h + pad * 2;
    if (blurScratch.width < bw) blurScratch.width = bw;
    if (blurScratch.height < bh) blurScratch.height = bh;
    const bctx = blurScratch.getContext('2d');
    bctx.save();
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, bw, bh);
    bctx.filter = `blur(${pState.blurPx.toFixed(1)}px)`;
    bctx.drawImage(texCanvas, pad, pad);
    bctx.filter = 'none';
    bctx.restore();
    srcImg = blurScratch;
  }

  // 4. Perspective-subdivided mesh projection of the card surface
  const [nx, ny] = MESH_SUBDIV[spec.id] ?? [6, 4];
  const grid = new Array((ny + 1) * (nx + 1));
  for (let iy = 0; iy <= ny; iy++) {
    const v = iy / ny;
    const ly = lerp(-pad, spec.h + pad, v);
    const sv = ly + pad;
    for (let ix = 0; ix <= nx; ix++) {
      const u = ix / nx;
      const lx = lerp(-pad, spec.w + pad, u);
      const su = lx + pad;
      const proj = projectWorkspacePt(wx0 + lx, wy0 + ly, wz, mvp, W, H);
      grid[iy * (nx + 1) + ix] = { x: proj.x, y: proj.y, u: su, v: sv };
    }
  }

  ctx.save();
  if (!useBlur) {
    // Razor-sharp perspective rounded-rectangle silhouette clip when in focus
    tracePoly(0, 0, wz);
    ctx.clip();
  }
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = grid[iy * (nx + 1) + ix];
      const b = grid[iy * (nx + 1) + ix + 1];
      const c = grid[(iy + 1) * (nx + 1) + ix + 1];
      const d = grid[(iy + 1) * (nx + 1) + ix];
      drawTexturedTriangle(ctx, srcImg, a.u, a.v, b.u, b.v, c.u, c.v, a.x, a.y, b.x, b.y, c.x, c.y);
      drawTexturedTriangle(ctx, srcImg, a.u, a.v, c.u, c.v, d.u, d.v, a.x, a.y, c.x, c.y, d.x, d.y);
    }
  }
  ctx.restore();

  // 5. Crisp screen-space projected glass rim & top specular highlight (fades cleanly with DoF blur)
  const rimAlpha = clamp(1 - pState.blurPx * 0.18, 0.35, 1);
  tracePoly(0, 0, wz);
  ctx.strokeStyle = `rgba(218, 230, 255, ${(0.22 * rimAlpha).toFixed(3)})`;
  ctx.lineWidth = 1.25;
  ctx.stroke();

  // Bright top specular rim highlight along top edge of each card
  const tlP = projectWorkspacePt(wx0 + radius, wy0 + 0.5, wz, mvp, W, H);
  const trP = projectWorkspacePt(wx0 + spec.w - radius, wy0 + 0.5, wz, mvp, W, H);
  const topSheen = ctx.createLinearGradient(tlP.x, tlP.y, trP.x, trP.y);
  topSheen.addColorStop(0, 'rgba(255, 255, 255, 0)');
  topSheen.addColorStop(0.28, `rgba(255, 255, 255, ${(0.38 * rimAlpha).toFixed(3)})`);
  topSheen.addColorStop(0.76, `rgba(186, 212, 255, ${(0.28 * rimAlpha).toFixed(3)})`);
  topSheen.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.strokeStyle = topSheen;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(tlP.x, tlP.y);
  ctx.lineTo(trP.x, trP.y);
  ctx.stroke();

  ctx.restore();
}

/** Draw in-flight timeline clips soaring in true 3D perspective from Left Library across depth into Timeline slots. */
function drawFlyingClips3d(ctx, st, thumbCanvases, mvp, W, H, accentRgb) {
  const trackYs = [38, 76, 114, 152];
  const tlSpec = PANEL_LAYOUT[4];
  const libSpec = PANEL_LAYOUT[0];
  const tlZ = st.panels.tl.z + 4;
  const libZ = st.panels.lib.z + 18;

  for (let i = 0; i < TIMELINE_CLIPS.length; i++) {
    const prog = st.clipProgress[i];
    if (prog <= 0.02 || prog >= 0.94) continue;
    const clip = TIMELINE_CLIPS[i];
    const u = clamp(prog, 0, 1);

    // Start coordinates in the Left Library thumbnail grid
    const col = clip.thumb % 2;
    const row = Math.floor(clip.thumb / 2);
    const sx = libSpec.x + 14 + col * 112;
    const sy = libSpec.y + 40 + row * 74;

    // Destination coordinates on the foreground Timeline card
    const dx = tlSpec.x + clip.x;
    const dy = tlSpec.y + trackYs[clip.track] + 2;

    // Graceful elevated parabolic arc across 3D Z-space
    const arcLift = Math.sin(u * Math.PI) * 58;
    const curX = lerp(sx, dx, u);
    const curY = lerp(sy, dy, u) - Math.sin(u * Math.PI) * 34;
    const curZ = lerp(libZ, tlZ, u) + arcLift;
    const cw = lerp(98, clip.w, u);
    const ch = lerp(55, 28, u);

    const p0 = projectWorkspacePt(curX, curY, curZ, mvp, W, H);
    const p1 = projectWorkspacePt(curX + cw, curY, curZ, mvp, W, H);
    const p2 = projectWorkspacePt(curX + cw, curY + ch, curZ, mvp, W, H);
    const p3 = projectWorkspacePt(curX, curY + ch, curZ, mvp, W, H);

    ctx.save();
    ctx.globalAlpha = clamp(prog * 3.0, 0, 0.96);

    // Subtle luminous motion trail back toward library
    const trailP = projectWorkspacePt(lerp(sx, dx, Math.max(0, u - 0.14)), lerp(sy, dy, Math.max(0, u - 0.14)) - Math.sin(Math.max(0, u - 0.14) * Math.PI) * 34, curZ - 14, mvp, W, H);
    ctx.strokeStyle = rgbaStr(accentRgb, 0.42 * (1 - u * 0.5));
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(trailP.x, trailP.y);
    ctx.lineTo((p0.x + p2.x) * 0.5, (p0.y + p2.y) * 0.5);
    ctx.stroke();

    // Soft cast shadow beneath flying clip
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath();
    ctx.moveTo(p0.x + 6, p0.y + 10);
    ctx.lineTo(p1.x + 6, p1.y + 10);
    ctx.lineTo(p2.x + 6, p2.y + 10);
    ctx.lineTo(p3.x + 6, p3.y + 10);
    ctx.closePath();
    ctx.fill();

    // Textured flying card (two perspective triangles)
    const tc = thumbCanvases?.[clip.thumb];
    if (tc) {
      drawTexturedTriangle(ctx, tc, 0, 0, tc.width, 0, tc.width, tc.height, p0.x, p0.y, p1.x, p1.y, p2.x, p2.y, 0.6);
      drawTexturedTriangle(ctx, tc, 0, 0, tc.width, tc.height, 0, tc.height, p0.x, p0.y, p2.x, p2.y, p3.x, p3.y, 0.6);
    }

    // Crisp glowing border around flying clip card
    ctx.strokeStyle = 'rgba(220, 232, 255, 0.85)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.lineTo(p3.x, p3.y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }
}

/** Draw floating 3D click ripple ring & crisp arrow pointer cursor with cast shadow. */
function drawCursorAndRipple(ctx, st, mvp, W, H, accentRgb) {
  // Expanding dual-ring click ripple anchored on the top-bar AI action pill in 3D space
  if (st.rippleProgress > 0.01 && st.rippleProgress < 0.99) {
    const rP = st.rippleProgress;
    const topZ = st.panels.top.z + 6;
    const btnX = 452;
    const btnY = -280 + st.panels.top.yOffset;
    const radii = [56 * rP, 34 * rP];
    for (let k = 0; k < radii.length; k++) {
      const rad = radii[k];
      if (rad < 2) continue;
      ctx.save();
      ctx.strokeStyle = rgbaStr(accentRgb, (1 - rP) * (k === 0 ? 0.88 : 0.52));
      ctx.lineWidth = k === 0 ? 2.6 : 1.6;
      ctx.beginPath();
      for (let s = 0; s <= 28; s++) {
        const ang = (s / 28) * TAU;
        const p = projectWorkspacePt(btnX + Math.cos(ang) * rad, btnY + Math.sin(ang) * rad, topZ, mvp, W, H);
        if (s === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  }

  // Floating 3D arrow cursor
  if (st.cursor.alpha > 0.01) {
    const curPt = projectWorkspacePt(st.cursor.x, st.cursor.y, st.cursor.z, mvp, W, H);
    const shPt = projectWorkspacePt(st.cursor.x + 12, st.cursor.y + 16, st.cursor.z - 55, mvp, W, H);
    const sc = (FOCAL_DIST / Math.max(200, curPt.w)) * st.cursor.scale * 1.15;

    ctx.save();
    ctx.globalAlpha = st.cursor.alpha;
    // Soft cast shadow on cards below
    ctx.save();
    ctx.translate(shPt.x, shPt.y);
    ctx.scale(sc, sc);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(20, 12);
    ctx.lineTo(10, 14.5);
    ctx.lineTo(5.8, 24);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Crisp white pointer with dark edge outline
    ctx.translate(curPt.x, curPt.y);
    ctx.scale(sc, sc);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#111622';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(19, 11.5);
    ctx.lineTo(9.8, 14);
    ctx.lineTo(5.6, 23.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  let thumbCanvases = null;
  let panelSurfaces = null;
  let blurScratch = null;

  function ensureSurfaces(hostCtx) {
    if (!thumbCanvases) {
      thumbCanvases = THUMB_SCENES.map((scene) => {
        const c = makeSurface(hostCtx, 196, 110);
        if (!c) return null;
        const tctx = c.getContext('2d');
        paintMiniScene(tctx, 196, 110, scene.kind);
        return c;
      });
    }
    if (!panelSurfaces) {
      panelSurfaces = {};
      for (const spec of PANEL_LAYOUT) {
        panelSurfaces[spec.id] = makeSurface(hostCtx, spec.w, spec.h);
      }
      blurScratch = makeSurface(hostCtx, 1100, 390);
    }
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const accentRgb = parseHexColor(p.accentColor, [104, 126, 255]);

    ensureSurfaces(ctx2d);

    ctx2d.save();
    ctx2d.setTransform(1, 0, 0, 1, 0, 0);

    // 1. Deep dark studio backdrop radial vignette (richer studio slate core contrasting dark cards)
    const bgGrad = ctx2d.createRadialGradient(W * 0.50, H * 0.42, 40, W * 0.50, H * 0.46, W * 0.72);
    bgGrad.addColorStop(0, '#27314f');
    bgGrad.addColorStop(0.55, '#13192b');
    bgGrad.addColorStop(1, '#080b13');
    ctx2d.fillStyle = bgGrad;
    ctx2d.fillRect(0, 0, W, H);

    // 2. Floating soft luminous cool-indigo ambient studio halo behind the workspace cards
    const haloCx = W * 0.50 + st.panX * 0.35;
    const haloCy = H * 0.46 + st.panY * 0.25;
    const haloGrad = ctx2d.createRadialGradient(haloCx, haloCy, 24, haloCx, haloCy, W * 0.48);
    haloGrad.addColorStop(0, rgbaStr(accentRgb, 0.44));
    haloGrad.addColorStop(0.45, rgbaStr(accentRgb, 0.19));
    haloGrad.addColorStop(1, rgbaStr(accentRgb, 0));
    ctx2d.fillStyle = haloGrad;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle secondary studio grid horizon dots for depth scale cue
    ctx2d.fillStyle = 'rgba(176, 196, 255, 0.05)';
    for (let gx = 48; gx < W; gx += 64) {
      for (let gy = 48; gy < H; gy += 64) {
        ctx2d.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    // 3. Paint crisp 2D card textures onto reusable offscreen surfaces
    if (panelSurfaces?.top) {
      paintTopCard(panelSurfaces.top.getContext('2d'), 1066, 40, st, accentRgb);
      paintLibCard(panelSurfaces.lib.getContext('2d'), 240, 344, thumbCanvases);
      paintMonitorCard(panelSurfaces.mon.getContext('2d'), 566, 344, st, accentRgb);
      paintInspectorCard(panelSurfaces.ins.getContext('2d'), 240, 344, st, accentRgb);
      paintTimelineCard(panelSurfaces.tl.getContext('2d'), 1066, 196, st, thumbCanvases);
    }

    // 4. True 3D perspective camera transform & painter-order depth sorting (back -> front)
    const { mvp, mv } = buildCameraMvp(st, W, H);
    const orderedPanels = PANEL_LAYOUT.map((spec) => {
      const ps = st.panels[spec.id];
      const cx = spec.x + spec.w * 0.5;
      const cy = spec.y + spec.h * 0.5 + ps.yOffset;
      const camPt = mat4.transformPoint(mv, [cx, -cy, ps.z]);
      return { spec, ps, camZ: camPt[2] };
    }).sort((a, b) => a.camZ - b.camZ);

    for (let i = 0; i < orderedPanels.length; i++) {
      const { spec, ps } = orderedPanels[i];
      const surf = panelSurfaces?.[spec.id];
      if (surf) {
        drawCardInPerspective(ctx2d, spec, ps, surf, blurScratch, mvp, W, H, spec.id === 'top' ? 11 : 12);
      }
    }

    // 5. In-flight 3D clips soaring from Library into Timeline + Floating 3D cursor & click ripple
    drawFlyingClips3d(ctx2d, st, thumbCanvases, mvp, W, H, accentRgb);
    drawCursorAndRipple(ctx2d, st, mvp, W, H, accentRgb);

    // 6. Act 3 hero bottom title lockup (strict OFL font subsets, zero system fallback)
    if (st.titleAlpha > 0.01) {
      const ta = st.titleAlpha;
      const slideY = (1 - ta) * 12;
      ctx2d.save();
      ctx2d.globalAlpha = ta;

      // Compact bottom studio gradient strip preserving full timeline & caption pills above
      const foot = ctx2d.createLinearGradient(0, H - 72, 0, H);
      foot.addColorStop(0, 'rgba(8, 10, 18, 0)');
      foot.addColorStop(0.55, 'rgba(8, 10, 18, 0.78)');
      foot.addColorStop(1, 'rgba(8, 10, 18, 0.96)');
      ctx2d.fillStyle = foot;
      ctx2d.fillRect(0, H - 72, W, 72);

      const baseY = H - 28 + slideY;
      ctx2d.textBaseline = 'middle';

      // Center balanced lockup: "北冥" (MaShanZheng) + "远洋短片 · 吴淞口 23km" (NotoSansSC) + "05:54 · 06:00" (Barlow)
      ctx2d.font = `400 38px ${FONT_TITLE}`;
      const wBrand = ctx2d.measureText('北冥').width;
      ctx2d.font = `500 24px ${FONT_CN}`;
      const wSub = ctx2d.measureText('远洋短片 · 吴淞口 23km').width;
      ctx2d.font = `500 16px ${FONT_NUM}`;
      const wTime = ctx2d.measureText('05:54 · 06:00').width;
      const gap = 18;
      const totalW = wBrand + gap + wSub + gap + wTime;
      let cursorX = (W - totalW) * 0.5;

      ctx2d.textAlign = 'left';
      ctx2d.fillStyle = '#ffffff';
      ctx2d.font = `400 38px ${FONT_TITLE}`;
      ctx2d.fillText('北冥', cursorX, baseY);
      cursorX += wBrand + gap;

      ctx2d.fillStyle = rgbaStr(accentRgb, 0.95);
      ctx2d.fillRect(cursorX - gap * 0.55, baseY - 12, 2.6, 24);

      ctx2d.fillStyle = '#eef3ff';
      ctx2d.font = `500 24px ${FONT_CN}`;
      ctx2d.fillText('远洋短片 · 吴淞口 23km', cursorX, baseY + 1);
      cursorX += wSub + gap;

      ctx2d.fillStyle = '#a4b1d4';
      ctx2d.font = `500 16px ${FONT_NUM}`;
      ctx2d.fillText('05:54 · 06:00', cursorX, baseY + 2);
      ctx2d.restore();
    }

    ctx2d.restore();
  }

  /**
   * Pure-JS tilted floating-card perspective pixel pass for Node/comp pipeline:
   * Maps any input RGBA frame onto a 3D perspective-tilted dark glass UI card floating above
   * a cool-indigo studio halo with offset cast shadow, window dots header, and smooth dolly zoom.
   */
  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const acc = parseHexColor(p.accentColor, [104, 126, 255]);

    const yawRad = (st.yawDeg * Math.PI) / 180;
    const pitchRad = (st.pitchDeg * Math.PI) / 180;
    const zoom = clamp(st.cameraScale * 0.78, 0.55, 1.55);

    // Build orthonormal plane basis (eX, eY, normal) of the tilted card in camera space.
    let rot = mat4.rotateY(yawRad);
    rot = mat4.mul(mat4.rotateX(-pitchRad), rot);
    const ex = [rot[0], rot[1], rot[2]];
    const ey = [rot[4], rot[5], rot[6]];
    const nz = [rot[8], rot[9], rot[10]];

    const camDist = 2.55;
    const fovScale = 1.05;
    const aspect = w / Math.max(1, h);
    const viewHalfW = (aspect / fovScale) * camDist;
    const viewHalfH = (1.0 / fovScale) * camDist;
    const cardZ = (0.24 * st.layerSep * p.depthSpread) + (st.dollyPush * 0.42);
    const planeOrigin = [st.panX * 0.0022, -st.panY * 0.0022, cardZ];
    const halfW = viewHalfW * 0.72 * zoom;
    const halfH = viewHalfH * 0.72 * zoom;

    // Precompute numerator for ray-plane intersection from camera eye = (0, 0, camDist)
    const eyeToPlane = [planeOrigin[0], planeOrigin[1], planeOrigin[2] - camDist];
    const denomBase = eyeToPlane[0] * nz[0] + eyeToPlane[1] * nz[1] + eyeToPlane[2] * nz[2];

    const out = new Uint8ClampedArray(rgba.length);
    const headerFrac = 0.11;

    for (let y = 0; y < h; y++) {
      const ny = (0.5 - (y + 0.5) / h) * 2.0 / fovScale;
      for (let x = 0; x < w; x++) {
        const nx = ((x + 0.5) / w - 0.5) * 2.0 * aspect / fovScale;
        const idx = (y * w + x) * 4;

        // Ray direction from camera eye (0, 0, camDist) through image plane z = camDist - 1
        const dx = nx;
        const dy = ny;
        const dz = -1.0;

        // Studio backdrop + luminous indigo radial halo
        const rRad = Math.hypot((x / w - 0.5) * 1.4, (y / h - 0.45) * 1.6);
        const halo = Math.exp(-rRad * rRad * 2.6) * 0.42;
        const vig = clamp(1 - rRad * 0.52, 0.25, 1);
        let bgR = Math.round(14 * vig + acc[0] * halo);
        let bgG = Math.round(18 * vig + acc[1] * halo);
        let bgB = Math.round(30 * vig + acc[2] * halo);

        const rdn = dx * nz[0] + dy * nz[1] + dz * nz[2];
        let hitCard = false;

        if (Math.abs(rdn) > 1e-5) {
          const tHit = denomBase / rdn;
          if (tHit > 0.1) {
            const hx = dx * tHit - planeOrigin[0];
            const hy = dy * tHit - planeOrigin[1];
            const hz = (camDist + dz * tHit) - planeOrigin[2];
            const lu = (hx * ex[0] + hy * ex[1] + hz * ex[2]) / halfW;
            const lv = (hx * ey[0] + hy * ey[1] + hz * ey[2]) / halfH;

            // Cast drop shadow slightly offset behind card
            const su = lu - 0.06;
            const sv = lv + 0.08;
            if (Math.abs(su) <= 1.07 && Math.abs(sv) <= 1.07) {
              const edgeS = Math.max(Math.abs(su) - 0.94, Math.abs(sv) - 0.94, 0);
              const shAlpha = clamp(1 - edgeS / 0.13, 0, 1) * 0.55;
              bgR = Math.round(bgR * (1 - shAlpha));
              bgG = Math.round(bgG * (1 - shAlpha));
              bgB = Math.round(bgB * (1 - shAlpha));
            }

            if (Math.abs(lu) <= 1.0 && Math.abs(lv) <= 1.0) {
              hitCard = true;
              const u01 = (lu + 1) * 0.5;
              const v01 = (1 - lv) * 0.5; // 0 = top, 1 = bottom
              const border = Math.abs(lu) > 0.96 || Math.abs(lv) > 0.95;

              if (border) {
                const topLit = lv > 0.95 ? 1.55 : 0.85;
                out[idx] = clamp(Math.round(78 * topLit + acc[0] * 0.25), 0, 255);
                out[idx + 1] = clamp(Math.round(88 * topLit + acc[1] * 0.25), 0, 255);
                out[idx + 2] = clamp(Math.round(112 * topLit + acc[2] * 0.35), 0, 255);
              } else if (v01 < headerFrac) {
                // Dark window title bar with glowing accent pill on right
                const inPill = u01 > 0.74 && u01 < 0.94 && v01 > 0.025 && v01 < headerFrac - 0.025;
                if (inPill) {
                  out[idx] = acc[0];
                  out[idx + 1] = acc[1];
                  out[idx + 2] = acc[2];
                } else {
                  out[idx] = 26;
                  out[idx + 1] = 30;
                  out[idx + 2] = 44;
                }
              } else {
                // Bilinear sample from input RGBA mapped into card viewport
                const cv = (v01 - headerFrac) / (1 - headerFrac);
                const sx = clamp(u01 * (w - 1), 0, w - 1);
                const sy = clamp(cv * (h - 1), 0, h - 1);
                const x0 = Math.floor(sx);
                const y0 = Math.floor(sy);
                const x1 = Math.min(w - 1, x0 + 1);
                const y1 = Math.min(h - 1, y0 + 1);
                const fx = sx - x0;
                const fy = sy - y0;
                const i00 = (y0 * w + x0) * 4;
                const i10 = (y0 * w + x1) * 4;
                const i01 = (y1 * w + x0) * 4;
                const i11 = (y1 * w + x1) * 4;
                // Subtle oblique sheen across tilted glass face
                const sheen = (1 - u01) * 0.08 * Math.abs(st.layerSep);
                for (let c = 0; c < 3; c++) {
                  const top = lerp(rgba[i00 + c], rgba[i10 + c], fx);
                  const bot = lerp(rgba[i01 + c], rgba[i11 + c], fx);
                  out[idx + c] = clamp(Math.round(lerp(top, bot, fy) * (1 - sheen) + acc[c] * sheen), 0, 255);
                }
              }
              out[idx + 3] = rgba[idx + 3];
            }
          }
        }

        if (!hitCard) {
          // Subtle film grain floor to avoid banding on dark studio vignette
          const dither = (hash2d(x, y, 73) - 0.5) * 2.0;
          out[idx] = clamp(Math.round(bgR + dither), 0, 255);
          out[idx + 1] = clamp(Math.round(bgG + dither), 0, 255);
          out[idx + 2] = clamp(Math.round(bgB + dither), 0, 255);
          out[idx + 3] = rgba[idx + 3];
        }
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
      thumbCanvases = null;
      panelSurfaces = null;
      blurScratch = null;
    },
  };
}
