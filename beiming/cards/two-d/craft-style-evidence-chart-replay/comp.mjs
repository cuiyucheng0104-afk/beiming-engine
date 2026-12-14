// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 visual-investigation 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/visual-investigation/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 证据地图复盘 · comp side: a cold evidence desk drawn in Canvas2D, plus a pixel filter that develops any
// frame into a greyscale evidence still with rotating grain and a red sync line.
// Pure isomorphic ES module: no host imports, no clocks, no global randomness.
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { AXIS_SPAN, MOMENT, WIRES, clockText, evaluate, hydrophoneLevel } from './evaluate.mjs';

const STAGE_W = 1280;
const STAGE_H = 720;

/** Desk tones. Sources are greyscale; the only colour is the pointer red (a param). */
const TONE = Object.freeze({
  ground: '#090B0E',
  panel: '#12161B',
  hair: '#2C3239',
  ink: '#ECE9E1',
  mute: '#868C94',
  faint: '#464C55',
  paper: '#DCD8CC',
  paperInk: '#1A1B19',
});

/** How a source is developed: footage and photos get contrast and full grain; paper gets a lighter touch. */
const FOOTAGE_LOOK = Object.freeze({ contrast: 1.2, lift: 0.95, grainScale: 1 });
const PAPER_LOOK = Object.freeze({ contrast: 1.04, lift: 0.88, grainScale: 0.45 });

/** Glyph coverage of the three repo font subsets (checked against the real files by the selftest). */
export const GLYPHS = Object.freeze({
  NotoSansSC: ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
  Barlow: ' %.0123456789:AIKMkm·…',
  MaShanZheng: ' 北冥',
});

/** Faces the card sets type in. Numbers and Latin go to Barlow, Chinese to Noto, the place name to the brush face. */
export const FACES = Object.freeze({
  sans: Object.freeze({ family: 'NotoSansSC', weight: 500 }),
  num: Object.freeze({ family: 'Barlow', weight: 400 }),
  numThin: Object.freeze({ family: 'Barlow', weight: 300 }),
  numBold: Object.freeze({ family: 'Barlow', weight: 500 }),
  brush: Object.freeze({ family: 'MaShanZheng', weight: 400 }),
});

/** Every fixed word that appears on screen (clock readings and soundings are generated from digits). */
export const SCREEN_WORDS = Object.freeze([
  '北冥', '38.41 · 122.73', '4 分钟', '眼镜', '识别中…', '未能识别', '已识别', '远洋', '距 2.3km', '导航', '2',
  ...WIRES.map((w) => w.kind), ...WIRES.map((w) => w.body),
]);

const glyphSets = Object.fromEntries(Object.entries(GLYPHS).map(([k, v]) => [k, new Set(v)]));

/**
 * Split text into runs by face. Brush text must be entirely in the brush subset; otherwise ASCII-range
 * glyphs Barlow has go to Barlow and the rest must be in the Noto subset. A missing glyph throws — never
 * a silent fallback to a system font.
 */
export function typeRuns(text, { brush = false, numFace = 'num' } = {}) {
  const runs = [];
  for (const ch of String(text)) {
    let face;
    if (brush) {
      if (!glyphSets.MaShanZheng.has(ch)) throw new RangeError(`${card.id}: "${ch}" is not in the brush subset`);
      face = 'brush';
    } else if (ch === '…' && runs.length && runs[runs.length - 1].face === 'sans') {
      face = 'sans'; // a CJK ellipsis after Chinese, centred like the Chinese around it
    } else if (glyphSets.Barlow.has(ch) && ch.codePointAt(0) < 0x3000) {
      face = numFace;
    } else if (glyphSets.NotoSansSC.has(ch)) {
      face = 'sans';
    } else {
      throw new RangeError(`${card.id}: "${ch}" has no glyph in the repo font subsets — reword or draw it in code`);
    }
    const last = runs[runs.length - 1];
    if (last && last.face === face) last.text += ch;
    else runs.push({ face, text: ch });
  }
  return runs;
}

function fontOf(face, size, weightOverride) {
  const f = FACES[face];
  return `${weightOverride && f.family === 'NotoSansSC' ? weightOverride : f.weight} ${size}px "${f.family}"`;
}

/** The only place text is drawn. */
function setType(ctx, text, x, y, opt = {}) {
  const { size = 14, color = TONE.ink, align = 'left', baseline = 'alphabetic', brush = false, numFace = 'num', sansWeight = 0 } = opt;
  if (!text || size < 4) return 0;
  const runs = typeRuns(text, { brush, numFace });
  ctx.textBaseline = baseline;
  ctx.textAlign = 'left';
  let total = 0;
  for (const r of runs) {
    ctx.font = fontOf(r.face, size, sansWeight);
    r.width = ctx.measureText(r.text).width;
    total += r.width;
  }
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  ctx.fillStyle = color;
  for (const r of runs) {
    ctx.font = fontOf(r.face, size, sansWeight);
    ctx.fillText(r.text, cx, y);
    cx += r.width;
  }
  return total;
}

// ---------------------------------------------------------------------------------------------
// Grain and grade (pixel side). Grain coordinates are device pixels; five tiles cycle per frame.

const TILE_SHIFT = [[0, 0], [97, 41], [53, 173], [181, 89], [29, 211]];

function speckle(x, y, tile) {
  const [ox, oy] = TILE_SHIFT[tile];
  const gx = (x + ox) & 255;
  const gy = (y + oy) & 255;
  return hash2d(gx, gy, 911 + tile * 131) + hash2d(gx, gy, 4027 + tile * 71) - 1;
}

function developInto(src, dst, w, h, baseX, baseY, tile, grain, look) {
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const l = 0.2126 * src[i] + 0.7152 * src[i + 1] + 0.0722 * src[i + 2];
      let v = ((l - 128) * look.contrast + 128) * look.lift;
      const lum = clamp(v / 255, 0, 1);
      v += speckle(baseX + x, baseY + y, tile) * grain * look.grainScale * 255 * (0.35 + 2.4 * lum * (1 - lum));
      const g = v < 0 ? 0 : v > 255 ? 255 : v;
      dst[i] = g;
      dst[i + 1] = g;
      dst[i + 2] = g;
      dst[i + 3] = src[i + 3];
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Line-work primitives.

function rule(ctx, x0, y0, x1, y1, color, width = 1, dash = null) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.restore();
}

function frameRect(ctx, r, color = TONE.hair, width = 1, dash = null) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
  ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
  ctx.restore();
}

function flashOver(ctx, r, level) {
  if (level <= 0) return;
  ctx.save();
  ctx.fillStyle = `rgba(255,255,255,${level.toFixed(3)})`;
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.restore();
}

/** Stroke the first fraction `k` of a polyline (by length). */
function tracePart(ctx, pts, k, color, width = 1, dash = null) {
  if (k <= 0 || pts.length < 2) return;
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let left = total * clamp(k, 0, 1);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length && left > 0; i++) {
    const [ax, ay] = pts[i - 1];
    const [bx, by] = pts[i];
    const seg = Math.hypot(bx - ax, by - ay);
    const f = seg > 0 ? Math.min(1, left / seg) : 1;
    ctx.lineTo(ax + (bx - ax) * f, ay + (by - ay) * f);
    left -= seg;
  }
  ctx.stroke();
  ctx.restore();
}

/** Circle drawn clockwise from twelve o'clock. */
function sweepRing(ctx, cx, cy, r, k, color, width = 2) {
  if (k <= 0) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(k, 0, 1));
  ctx.stroke();
  ctx.restore();
}

function speakerMark(ctx, x, y, s, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.12);
  ctx.beginPath();
  ctx.moveTo(x, y - s * 0.22);
  ctx.lineTo(x + s * 0.22, y - s * 0.22);
  ctx.lineTo(x + s * 0.5, y - s * 0.48);
  ctx.lineTo(x + s * 0.5, y + s * 0.48);
  ctx.lineTo(x + s * 0.22, y + s * 0.22);
  ctx.lineTo(x, y + s * 0.22);
  ctx.closePath();
  ctx.fill();
  for (const rr of [0.42, 0.68]) {
    ctx.beginPath();
    ctx.arc(x + s * 0.5, y, s * rr, -0.75, 0.75);
    ctx.stroke();
  }
  ctx.restore();
}

/** "≈" drawn as two short waves (no font has it here). */
function approxMark(ctx, x, y, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.11);
  ctx.lineCap = 'round';
  for (const dy of [-s * 0.16, s * 0.16]) {
    ctx.beginPath();
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      const px = x - s * 0.4 + u * s * 0.8;
      const py = y + dy - Math.sin(u * TAU) * s * 0.1;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function timesMark(ctx, x, y, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.13);
  ctx.beginPath();
  ctx.moveTo(x - s * 0.3, y - s * 0.3);
  ctx.lineTo(x + s * 0.3, y + s * 0.3);
  ctx.moveTo(x + s * 0.3, y - s * 0.3);
  ctx.lineTo(x - s * 0.3, y + s * 0.3);
  ctx.stroke();
  ctx.restore();
}

/** Corroboration tick: a red square with a drawn check, no words. */
function tickBadge(ctx, x, y, s, red, age, flashFrames) {
  if (age < 0) return;
  ctx.save();
  ctx.fillStyle = TONE.ground;
  ctx.fillRect(x, y, s, s);
  ctx.strokeStyle = red;
  ctx.lineWidth = 1.4;
  ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + s * 0.22, y + s * 0.52);
  ctx.lineTo(x + s * 0.42, y + s * 0.72);
  ctx.lineTo(x + s * 0.8, y + s * 0.26);
  ctx.stroke();
  ctx.restore();
  const k = Math.floor(age * 30 + 1e-6);
  if (k < flashFrames) flashOver(ctx, { x, y, w: s, h: s }, 0.9 * (1 - k / flashFrames));
}

/** One short source tag above a panel: a small bar plus a few words (or a drawn mark). */
function sourceTag(ctx, x, y, text, { speaker = false, magnify = false } = {}) {
  ctx.save();
  ctx.fillStyle = TONE.mute;
  ctx.fillRect(x, y - 10, 4, 10);
  ctx.restore();
  let cx = x + 11;
  if (speaker) {
    speakerMark(ctx, cx, y - 5, 11, TONE.ink);
    cx += 18;
  }
  if (magnify) {
    timesMark(ctx, cx + 5, y - 5, 11, TONE.ink);
    cx += 13;
  }
  setType(ctx, text, cx, y, { size: 13, color: TONE.ink });
}

// ---------------------------------------------------------------------------------------------
// Sources painted in code: glasses footage, hydrophone trace, paper wires, sea chart, plan, side view.

const HORIZON = 0.42;
const FOOT_TILT = -0.018;
const FOOT_ZOOM = 1.045;
const BACK_SPAN = [0.46, 0.85];
const BACK_PEAK = 0.436; // fraction along the back where the crest sits

function backProfile(x) {
  return Math.sin(Math.PI * Math.pow(clamp(x, 0, 1), 0.836));
}

function backRise(eventSec) {
  return easeOutCubic(clamp((eventSec - (MOMENT - 0.5)) / 0.5 + 0.35, 0, 1));
}

/** Where a point of the footage frame (u, v in 0..1) lands on screen, after the handheld tilt. */
export function footagePoint(rect, u, v) {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const px = rect.x + u * rect.w - cx;
  const py = rect.y + v * rect.h - cy;
  const c = Math.cos(FOOT_TILT);
  const s = Math.sin(FOOT_TILT);
  return [cx + FOOT_ZOOM * (c * px - s * py), cy + FOOT_ZOOM * (s * px + c * py)];
}

/** The ring around the breach, in screen space, for a footage rect. */
function breachRing(rect) {
  const crestU = BACK_SPAN[0] + (BACK_SPAN[1] - BACK_SPAN[0]) * BACK_PEAK;
  const [cx, cy] = footagePoint(rect, crestU, HORIZON - 0.05);
  return { cx, cy, r: rect.w * 0.12 };
}

function paintFootage(ctx, rect, eventSec) {
  const U = (u) => rect.x + u * rect.w;
  const V = (v) => rect.y + v * rect.h;
  const W = rect.w;
  const rise = backRise(eventSec);
  const playing = eventSec < MOMENT;
  const sx = playing ? Math.sin(eventSec * 41) * 1.6 : 0;
  const sy = playing ? Math.cos(eventSec * 29) * 1.2 : 0;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.fillStyle = '#20262c';
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.translate(cx + sx, cy + sy);
  ctx.rotate(FOOT_TILT);
  ctx.scale(FOOT_ZOOM, FOOT_ZOOM);
  ctx.translate(-cx, -cy);

  // Sky, low sun, a few cloud bars.
  const sky = ctx.createLinearGradient(0, V(-0.05), 0, V(HORIZON));
  sky.addColorStop(0, '#56616c');
  sky.addColorStop(1, '#d9dee2');
  ctx.fillStyle = sky;
  ctx.fillRect(U(-0.06), V(-0.06), W * 1.12, (HORIZON + 0.07) * rect.h);
  const sun = ctx.createRadialGradient(U(0.24), V(0.35), 0, U(0.24), V(0.35), W * 0.3);
  sun.addColorStop(0, 'rgba(255,255,255,0.6)');
  sun.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sun;
  ctx.fillRect(U(-0.06), V(-0.06), W * 1.12, (HORIZON + 0.07) * rect.h);
  ctx.fillStyle = 'rgba(52,60,70,0.2)';
  for (let i = 0; i < 7; i++) {
    ctx.beginPath();
    ctx.ellipse(U(hash1d(i, 61) * 1.1 - 0.05), V(0.05 + hash1d(i, 67) * 0.26), W * (0.07 + 0.13 * hash1d(i, 71)), rect.h * (0.008 + 0.02 * hash1d(i, 73)), 0, 0, TAU);
    ctx.fill();
  }

  // Sea, haze on the horizon, wave streaks thicker towards the camera.
  const sea = ctx.createLinearGradient(0, V(HORIZON), 0, V(1.06));
  sea.addColorStop(0, '#6e7983');
  sea.addColorStop(1, '#141a1f');
  ctx.fillStyle = sea;
  ctx.fillRect(U(-0.06), V(HORIZON), W * 1.12, (1.07 - HORIZON) * rect.h);
  ctx.fillStyle = 'rgba(235,240,244,0.28)';
  ctx.fillRect(U(-0.06), V(HORIZON) - 1, W * 1.12, 3);
  ctx.lineCap = 'round';
  for (let i = 0; i < 190; i++) {
    const depth = Math.pow(hash1d(i, 11), 1.6);
    const v = HORIZON + 0.006 + depth * (1.04 - HORIZON);
    const len = (0.008 + 0.06 * depth) * W;
    const drift = (hash1d(i, 23) + eventSec * 0.011 * (0.3 + depth)) % 1.2;
    const x0 = U(drift - 0.1);
    const y0 = V(v);
    const dark = i % 3 === 0;
    ctx.strokeStyle = dark ? `rgba(8,12,16,${(0.25 + 0.25 * hash1d(i, 31)).toFixed(3)})` : `rgba(226,232,238,${(0.12 + 0.32 * hash1d(i, 37)).toFixed(3)})`;
    ctx.lineWidth = 0.5 + 1.7 * depth;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(x0 + len / 2, y0 - 2 * depth - 0.5, x0 + len, y0);
    ctx.stroke();
  }

  // The back breaking the surface: a dark hump, wet rim, sheeting water, foam and spray.
  const backPts = [];
  for (let k = 0; k <= 56; k++) {
    const x = k / 56;
    backPts.push([U(BACK_SPAN[0] + (BACK_SPAN[1] - BACK_SPAN[0]) * x), V(HORIZON + 0.006 - 0.111 * rise * backProfile(x))]);
  }
  const crestU = BACK_SPAN[0] + (BACK_SPAN[1] - BACK_SPAN[0]) * BACK_PEAK;
  const crestV = HORIZON + 0.006 - 0.111 * rise;
  const backPath = () => {
    ctx.beginPath();
    ctx.moveTo(backPts[0][0], backPts[0][1]);
    for (const [x, y] of backPts) ctx.lineTo(x, y);
    ctx.closePath();
  };
  // Back-lit from the low sun on the left: lighter shoulder, dark flank, darkest at the waterline.
  const flank = ctx.createLinearGradient(U(BACK_SPAN[0]), V(crestV), U(BACK_SPAN[1]), V(HORIZON));
  flank.addColorStop(0, '#3a434b');
  flank.addColorStop(0.45, '#1c2227');
  flank.addColorStop(1, '#0d1013');
  ctx.fillStyle = flank;
  backPath();
  ctx.fill();
  ctx.save();
  backPath();
  ctx.clip();
  const shade = ctx.createLinearGradient(0, V(crestV), 0, V(HORIZON));
  shade.addColorStop(0, 'rgba(160,172,182,0.28)');
  shade.addColorStop(0.35, 'rgba(160,172,182,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = shade;
  ctx.fillRect(U(BACK_SPAN[0]), V(crestV), (BACK_SPAN[1] - BACK_SPAN[0]) * W, V(HORIZON) - V(crestV) + 4);
  for (let i = 0; i < 70; i++) {
    const x = 0.08 + 0.84 * hash1d(i, 83);
    const top = HORIZON + 0.006 - 0.111 * rise * backProfile(x);
    const v = top + (HORIZON - top) * (0.1 + 0.85 * hash1d(i, 89));
    const lightPatch = hash1d(i, 97) > 0.6;
    ctx.fillStyle = lightPatch ? `rgba(150,160,168,${(0.05 + 0.08 * hash1d(i, 99)).toFixed(3)})` : `rgba(4,6,8,${(0.1 + 0.14 * hash1d(i, 99)).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(U(BACK_SPAN[0] + (BACK_SPAN[1] - BACK_SPAN[0]) * x), V(v), 2 + 9 * hash1d(i, 101), 1 + 3 * hash1d(i, 103), 0, 0, TAU);
    ctx.fill();
  }
  // Water running off the shoulder: short, thin, only in the upper part of the back.
  for (let i = 0; i < 16; i++) {
    const x = 0.2 + 0.6 * hash1d(i, 105);
    const top = HORIZON + 0.006 - 0.111 * rise * backProfile(x);
    const px = U(BACK_SPAN[0] + (BACK_SPAN[1] - BACK_SPAN[0]) * x);
    const run = (HORIZON - top) * (0.2 + 0.35 * hash1d(i, 109));
    ctx.strokeStyle = `rgba(225,232,238,${(0.12 + 0.22 * hash1d(i, 107)).toFixed(3)})`;
    ctx.lineWidth = 0.6 + 0.6 * hash1d(i, 111);
    ctx.beginPath();
    ctx.moveTo(px, V(top + 0.003));
    ctx.quadraticCurveTo(px + (hash1d(i, 113) - 0.5) * 4, V(top + run / 2), px + (hash1d(i, 127) - 0.5) * 3, V(top + run));
    ctx.stroke();
  }
  ctx.restore();
  // Dorsal fin just behind the crest: what makes the hump a creature and not a rock.
  const finTop = crestV - 0.078 * rise;
  ctx.fillStyle = '#1e252b';
  ctx.beginPath();
  ctx.moveTo(U(crestU - 0.006), V(crestV + 0.004));
  ctx.quadraticCurveTo(U(crestU + 0.006), V(crestV - 0.055 * rise), U(crestU + 0.04), V(finTop));
  ctx.quadraticCurveTo(U(crestU + 0.03), V(crestV - 0.025 * rise), U(crestU + 0.05), V(crestV + 0.012));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(214,222,229,0.5)';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(U(crestU - 0.004), V(crestV + 0.002));
  ctx.quadraticCurveTo(U(crestU + 0.006), V(crestV - 0.055 * rise), U(crestU + 0.04), V(finTop));
  ctx.stroke();
  // Wet rim along the top edge.
  ctx.strokeStyle = 'rgba(214,222,229,0.6)';
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  for (let k = 4; k < backPts.length - 4; k++) {
    if (k === 4) ctx.moveTo(backPts[k][0], backPts[k][1]);
    else ctx.lineTo(backPts[k][0], backPts[k][1]);
  }
  ctx.stroke();
  // Foam where the back meets the sea: a bright band broken into clumps.
  for (let i = 0; i < 140; i++) {
    const u = 0.43 + 0.47 * hash1d(i, 131);
    const edge = Math.min(u - 0.43, 0.9 - u) / 0.47;
    ctx.fillStyle = `rgba(240,244,247,${((0.2 + 0.5 * hash1d(i, 137)) * clamp(edge * 4, 0.2, 1)).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(U(u), V(HORIZON + 0.003 + 0.016 * hash1d(i, 139)), 1.5 + 5 * hash1d(i, 149), 0.7 + 1.5 * hash1d(i, 151), 0, 0, TAU);
    ctx.fill();
  }
  // Spray: a soft plume above the crest, fine droplets on top, falling sheets on the sides.
  for (let i = 0; i < 14; i++) {
    const hgt = hash1d(i, 181);
    ctx.fillStyle = `rgba(236,240,244,${(0.05 + 0.07 * (1 - hgt)).toFixed(3)})`;
    ctx.beginPath();
    ctx.ellipse(U(crestU + (hash1d(i, 179) - 0.5) * (0.05 + 0.12 * hgt)), V(crestV - 0.16 * hgt * rise), W * (0.018 + 0.03 * hash1d(i, 191)), W * (0.012 + 0.02 * hash1d(i, 193)), 0, 0, TAU);
    ctx.fill();
  }
  for (let i = 0; i < 420; i++) {
    const hgt = Math.pow(hash1d(i, 157), 0.8);
    const spread = 0.02 + 0.085 * hgt;
    const px = U(crestU + (hash1d(i, 163) - 0.5) * 2 * spread);
    const py = V(crestV - 0.19 * hgt * rise + 0.006);
    ctx.fillStyle = `rgba(246,248,250,${(0.12 + 0.4 * (1 - hgt) * hash1d(i, 167)).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(px, py, 0.4 + 1.3 * hash1d(i, 173), 0, TAU);
    ctx.fill();
  }


  // Far gulls.
  ctx.strokeStyle = 'rgba(30,36,42,0.8)';
  ctx.lineWidth = 1.2;
  for (const [gu, gv, gs] of [[0.74, 0.16, 1], [0.78, 0.12, 0.8], [0.7, 0.1, 0.7]]) {
    const s = 0.008 * W * gs;
    ctx.beginPath();
    ctx.moveTo(U(gu) - s, V(gv) - s * 0.4);
    ctx.quadraticCurveTo(U(gu) - s * 0.4, V(gv) - s * 0.5, U(gu), V(gv));
    ctx.quadraticCurveTo(U(gu) + s * 0.4, V(gv) - s * 0.5, U(gu) + s, V(gv) - s * 0.4);
    ctx.stroke();
  }

  // The fishing boat's rail in the glasses' foreground.
  ctx.fillStyle = '#0b0e11';
  ctx.beginPath();
  ctx.moveTo(U(-0.06), V(0.8));
  ctx.lineTo(U(0.18), V(0.865));
  ctx.lineTo(U(0.42), V(0.975));
  ctx.lineTo(U(0.53), V(1.07));
  ctx.lineTo(U(-0.06), V(1.07));
  ctx.closePath();
  ctx.fill();
  rule(ctx, U(-0.06), V(0.795), U(0.54), V(1.06), 'rgba(184,192,200,0.38)', 3);
  ctx.strokeStyle = 'rgba(140,150,160,0.5)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(U(0.05), V(0.86));
  ctx.quadraticCurveTo(U(0.16), V(1.02), U(0.33), V(0.95));
  ctx.stroke();
  ctx.restore();

  // Lens falloff, in frame space.
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  const vig = ctx.createRadialGradient(cx, cy, rect.w * 0.32, cx, cy, rect.w * 0.74);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.55)');
  ctx.fillStyle = vig;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.restore();
}

/** Hydrophone trace across a ten-second window centred on the moment; `play` is the play-line fraction. */
function paintTrace(ctx, rect, play, red) {
  ctx.save();
  ctx.fillStyle = TONE.panel;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  frameRect(ctx, rect);
  const pad = 12;
  const n = Math.max(8, Math.floor((rect.w - pad * 2) / 3));
  const mid = rect.y + rect.h / 2;
  for (let i = 0; i < n; i++) {
    const s = i / (n - 1);
    const sec = MOMENT + (s - 0.6) * 10;
    const lvl = hydrophoneLevel(sec) * (0.55 + 0.45 * hash1d(i, 211));
    const amp = Math.max(1, clamp(lvl * 1.3, 0, 1) * rect.h * 0.4);
    const x = rect.x + pad + i * 3;
    ctx.fillStyle = s <= play ? TONE.ink : TONE.faint;
    ctx.fillRect(x, mid - amp, 1.6, amp * 2);
  }
  const px = rect.x + pad + play * (n - 1) * 3;
  ctx.restore();
  rule(ctx, px, rect.y + 6, px, rect.y + rect.h - 6, red, 2);
  return { px, top: rect.y + 6 };
}

/** A typeset message on paper: time, kind, a row of dits and dahs, then the body typed out. */
function paintWire(ctx, rect, wire, typed) {
  ctx.save();
  ctx.fillStyle = TONE.paper;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  const s = rect.w / 250;
  setType(ctx, clockText(wire.stamp), rect.x + 14 * s, rect.y + 27 * s, { size: 16 * s, color: TONE.paperInk, numFace: 'numBold' });
  setType(ctx, wire.kind, rect.x + rect.w - 14 * s, rect.y + 27 * s, { size: 16 * s, color: TONE.paperInk, align: 'right' });
  rule(ctx, rect.x + 14 * s, rect.y + 38 * s, rect.x + rect.w - 14 * s, rect.y + 38 * s, 'rgba(26,27,25,0.35)', 1);
  ctx.fillStyle = 'rgba(26,27,25,0.7)';
  let mx = rect.x + 14 * s;
  for (let i = 0; i < 22 && mx < rect.x + rect.w - 24 * s; i++) {
    const dah = hash1d(i + wire.stamp, 223) > 0.55;
    if (dah) ctx.fillRect(mx, rect.y + 52 * s, 9 * s, 2.4 * s);
    else {
      ctx.beginPath();
      ctx.arc(mx + 1.3 * s, rect.y + 53.2 * s, 1.5 * s, 0, TAU);
      ctx.fill();
    }
    mx += (dah ? 14 : 7) * s + (i % 4 === 3 ? 6 * s : 0);
  }
  const body = [...wire.body].slice(0, typed).join('');
  setType(ctx, body, rect.x + 14 * s, rect.y + 100 * s, { size: 30 * s, color: TONE.paperInk, numFace: 'numBold' });
  ctx.restore();
}

const ISLES = [
  { u: 0.16, v: 0.3, r: 0.15, ph: [0.4, 2.1, 4.4] },
  { u: 0.88, v: 0.13, r: 0.06, ph: [1.7, 0.3, 2.9] },
  { u: 0.33, v: 0.87, r: 0.035, ph: [3.1, 1.2, 0.6] },
];
export const CHART_FOCUS = Object.freeze({ u: 0.6, v: 0.52 });

function isleRing(cx, cy, r, ph) {
  const pts = [];
  for (let k = 0; k <= 96; k++) {
    const a = (k / 96) * TAU;
    const rr = r * (1 + 0.16 * Math.sin(3 * a + ph[0]) + 0.09 * Math.sin(5 * a + ph[1]) + 0.05 * Math.sin(11 * a + ph[2]));
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  return pts;
}

/** Sea chart as a dark line drawing: grid, coast and depth contours, soundings, a compass, the boat's track. */
function paintSeaChart(ctx, rect, zoom) {
  const U = (u) => rect.x + u * rect.w;
  const V = (v) => rect.y + v * rect.h;
  const fx = U(CHART_FOCUS.u);
  const fy = V(CHART_FOCUS.v);
  const lw = 1 / zoom;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.fillStyle = TONE.panel;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.translate(fx, fy);
  ctx.scale(zoom, zoom);
  ctx.translate(-fx, -fy);
  ctx.strokeStyle = 'rgba(70,76,85,0.45)';
  ctx.lineWidth = lw;
  ctx.beginPath();
  for (let i = 0; i <= 10; i++) {
    ctx.moveTo(U(i / 10), V(0));
    ctx.lineTo(U(i / 10), V(1));
    ctx.moveTo(U(0), V(i / 10));
    ctx.lineTo(U(1), V(i / 10));
  }
  ctx.stroke();
  for (let k = 1; k <= 7; k++) {
    const iso = [];
    for (let i = 0; i <= 60; i++) {
      const u = i / 60;
      iso.push([U(u), V(0.1 + 0.125 * k + 0.035 * Math.sin(u * 7.3 + k * 1.9) + 0.02 * Math.sin(u * 17.1 + k))]);
    }
    tracePart(ctx, iso, 1, 'rgba(120,127,136,0.32)', lw, [2 * lw, 5 * lw]);
  }
  for (const isle of ISLES) {
    const r = isle.r * rect.w;
    for (let k = 4; k >= 1; k--) {
      const ring = isleRing(U(isle.u), V(isle.v), r * (1 + 0.24 * k), isle.ph);
      tracePart(ctx, ring, 1, 'rgba(120,127,136,0.5)', lw, [4 * lw, 4 * lw]);
    }
    const coast = isleRing(U(isle.u), V(isle.v), r, isle.ph);
    ctx.fillStyle = '#1b2026';
    ctx.beginPath();
    coast.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fill();
    tracePart(ctx, coast, 1, 'rgba(236,233,225,0.8)', 1.3 * lw);
  }
  if (rect.w >= 400) {
    for (let i = 0; i < 64; i++) {
      const u = 0.04 + 0.92 * hash1d(i, 229);
      const v = 0.05 + 0.9 * hash1d(i, 233);
      if (ISLES.some((s) => Math.hypot((u - s.u) * rect.w, (v - s.v) * rect.h) < s.r * rect.w * 1.9)) continue;
      if (Math.hypot(u - CHART_FOCUS.u, v - CHART_FOCUS.v) < 0.06) continue;
      setType(ctx, String(8 + Math.floor(hash1d(i, 239) * 88)), U(u), V(v), { size: 10, color: 'rgba(134,140,148,0.8)', numFace: 'numThin', align: 'center' });
    }
    const rx = U(0.9);
    const ry = V(0.8);
    const rr = 0.045 * rect.w;
    ctx.strokeStyle = 'rgba(134,140,148,0.8)';
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.arc(rx, ry, rr, 0, TAU);
    ctx.moveTo(rx + rr * 0.66, ry);
    ctx.arc(rx, ry, rr * 0.66, 0, TAU);
    for (let k = 0; k < 32; k++) {
      const a = (k / 32) * TAU;
      const l = k % 8 === 0 ? 0.55 : 0.85;
      ctx.moveTo(rx + Math.cos(a) * rr, ry + Math.sin(a) * rr);
      ctx.lineTo(rx + Math.cos(a) * rr * l, ry + Math.sin(a) * rr * l);
    }
    ctx.moveTo(rx, ry - rr * 1.25);
    ctx.lineTo(rx, ry + rr * 1.25);
    ctx.stroke();
  }
  tracePart(ctx, [[U(0.34), V(0.98)], [U(0.47), V(0.75)], [U(0.56), V(0.6)]], 1, TONE.mute, 1.2 * lw, [5 * lw, 4 * lw]);
  ctx.fillStyle = TONE.ink;
  ctx.beginPath();
  ctx.moveTo(U(0.56) + 6 * lw, V(0.6) - 7 * lw);
  ctx.lineTo(U(0.56) + 4 * lw, V(0.6) + 5 * lw);
  ctx.lineTo(U(0.56) - 6 * lw, V(0.6) + 1 * lw);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  ctx.save();
  frameRect(ctx, rect);
  ctx.restore();
  return [fx, fy];
}

/** Plan positions (fractions of the plan panel). The zone is where the glasses' cone and the buoy's bearing cross. */
export const PLAN = Object.freeze({
  boat: [0.3, 0.74],
  buoy: [0.8, 0.8],
  zone: [0.6, 0.36],
  track: [[0.06, 0.97], [0.16, 0.88], [0.24, 0.8], [0.3, 0.74]],
  coneHalf: 0.21,
});

function paintPlan(ctx, rect, draw, red, { labels = true } = {}) {
  const s = rect.w / 720;
  const P = ([u, v]) => [rect.x + u * rect.w, rect.y + v * rect.h];
  const B = P(PLAN.boat);
  const H = P(PLAN.buoy);
  const Z = P(PLAN.zone);
  const dist = Math.hypot(Z[0] - B[0], Z[1] - B[1]);
  const aim = Math.atan2(Z[1] - B[1], Z[0] - B[0]);
  ctx.save();
  ctx.fillStyle = TONE.panel;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.strokeStyle = 'rgba(70,76,85,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let g = 40 * s; g < rect.w; g += 40 * s) {
    ctx.moveTo(rect.x + g, rect.y);
    ctx.lineTo(rect.x + g, rect.y + rect.h);
  }
  for (let g = 40 * s; g < rect.h; g += 40 * s) {
    ctx.moveTo(rect.x, rect.y + g);
    ctx.lineTo(rect.x + rect.w, rect.y + g);
  }
  ctx.stroke();

  tracePart(ctx, PLAN.track.map(P), draw.track, TONE.mute, 1.3, [5, 4]);
  if (draw.track >= 1) {
    ctx.fillStyle = TONE.mute;
    for (const q of PLAN.track.slice(0, -1).map(P)) {
      ctx.beginPath();
      ctx.arc(q[0], q[1], 2.2 * s + 0.6, 0, TAU);
      ctx.fill();
    }
  }
  if (draw.ring > 0) {
    ctx.strokeStyle = TONE.mute;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 5]);
    ctx.beginPath();
    ctx.arc(B[0], B[1], dist, aim, aim + TAU * draw.ring);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  if (draw.cone > 0) {
    const L = dist * 1.3 * draw.cone;
    const edges = [aim - PLAN.coneHalf, aim + PLAN.coneHalf].map((a) => [B[0] + Math.cos(a) * L, B[1] + Math.sin(a) * L]);
    if (draw.cone >= 1) {
      ctx.fillStyle = 'rgba(236,233,225,0.05)';
      ctx.beginPath();
      ctx.moveTo(B[0], B[1]);
      ctx.lineTo(edges[0][0], edges[0][1]);
      ctx.lineTo(edges[1][0], edges[1][1]);
      ctx.closePath();
      ctx.fill();
    }
    for (const e of edges) rule(ctx, B[0], B[1], e[0], e[1], TONE.ink, 1, [6, 5]);
  }
  if (draw.boat) {
    ctx.save();
    ctx.translate(B[0], B[1]);
    ctx.rotate(aim);
    ctx.fillStyle = TONE.ink;
    ctx.beginPath();
    ctx.moveTo(11 * s + 2, 0);
    ctx.lineTo(-7 * s - 1, -6 * s - 1);
    ctx.lineTo(-7 * s - 1, 6 * s + 1);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  if (draw.buoy) {
    ctx.strokeStyle = TONE.ink;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(H[0], H[1], 6 * s + 1, 0, TAU);
    ctx.stroke();
    ctx.fillStyle = TONE.ink;
    ctx.beginPath();
    ctx.arc(H[0], H[1], 2 * s + 0.5, 0, TAU);
    ctx.fill();
  }
  if (draw.bearing > 0) {
    const reach = Math.hypot(Z[0] - H[0], Z[1] - H[1]) * 1.18;
    const a = Math.atan2(Z[1] - H[1], Z[0] - H[0]);
    tracePart(ctx, [H, [H[0] + Math.cos(a) * reach, H[1] + Math.sin(a) * reach]], draw.bearing, red, 1.5);
  }
  if (draw.zone > 0) {
    if (draw.zone >= 1) {
      ctx.fillStyle = red;
      ctx.globalAlpha = 0.38;
      ctx.beginPath();
      ctx.arc(Z[0], Z[1], 15 * s + 2, 0, TAU);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    sweepRing(ctx, Z[0], Z[1], 15 * s + 2, draw.zone, red, 1.8);
  }
  ctx.restore();
  frameRect(ctx, rect);

  if (labels) {
    if (draw.boat) setType(ctx, '眼镜', B[0] + 14, B[1] + 22, { size: 14, color: TONE.ink });
    if (draw.buoy) speakerMark(ctx, H[0] + 14, H[1] + 16, 13, TONE.ink);
    if (draw.ring >= 0.8) {
      const a = aim - 0.62;
      setType(ctx, '距 2.3km', B[0] + Math.cos(a) * (dist + 10), B[1] + Math.sin(a) * (dist + 10), { size: 15, color: TONE.mute, align: 'right' });
    }
    if (draw.cone >= 1) {
      const a = aim + PLAN.coneHalf + 0.1;
      approxMark(ctx, B[0] + Math.cos(a) * dist * 0.62, B[1] + Math.sin(a) * dist * 0.62, 16, TONE.ink);
    }
    if (draw.zone >= 1) setType(ctx, clockText(MOMENT), Z[0] + 24, Z[1] - 14, { size: 16, color: TONE.ink, numFace: 'numBold' });
  }
  return { zone: Z };
}

/** Side view of the water column with the creature as thin line work: known part solid, inferred tail dashed. */
const KNOWN_TO = 0.62;
const ZONE_SPAN = [0.33, 0.47];
const CREST_AT = 0.4;

function bodyGeom(rect) {
  const surface = rect.y + 0.34 * rect.h;
  const x = (s) => rect.x + (0.05 + 0.9 * s) * rect.w;
  const spine = (s) => surface + rect.h * (0.16 + 0.2 * s * s);
  const thick = (s) => {
    const front = Math.sqrt(clamp(s / 0.22, 0, 1));
    const t = clamp((s - 0.35) / 0.65, 0, 1);
    return 0.18 * rect.h * front * (1 - 0.92 * t * t * (3 - 2 * t));
  };
  const hump = (s) => 0.05 * rect.h * Math.exp(-(((s - CREST_AT) / 0.07) ** 2));
  const top = (s) => spine(s) - thick(s) - hump(s);
  const bot = (s) => spine(s) + 0.85 * thick(s);
  return { surface, x, top, bot };
}

function paintWaterColumn(ctx, rect, draw, red) {
  const g = bodyGeom(rect);
  const sample = (fn, a, b, n = 60) => Array.from({ length: n + 1 }, (_, i) => {
    const s = a + ((b - a) * i) / n;
    return [g.x(s), fn(s)];
  });
  // Surface, with three faint depth lines below it.
  const surf = Array.from({ length: 81 }, (_, i) => [rect.x + (i / 80) * rect.w, g.surface + Math.sin(i * 0.9) * 1.2]);
  tracePart(ctx, surf, draw.surface, 'rgba(236,233,225,0.75)', 1.2);
  if (draw.surface >= 1) {
    for (let k = 1; k <= 3; k++) {
      const y = g.surface + k * 0.2 * rect.h;
      rule(ctx, rect.x, y, rect.x + rect.w, y, 'rgba(70,76,85,0.6)', 1, [2, 6]);
      rule(ctx, rect.x + rect.w - 10, y, rect.x + rect.w, y, TONE.mute, 1);
    }
  }
  if (draw.zone) {
    ctx.save();
    ctx.beginPath();
    const outline = [...sample(g.top, 0, 1), ...sample(g.bot, 1, 0)];
    outline.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = red;
    ctx.globalAlpha = 0.55;
    const x0 = g.x(ZONE_SPAN[0]);
    const x1 = g.x(ZONE_SPAN[1]);
    ctx.fillRect(x0, g.top(CREST_AT) - 4, x1 - x0, g.surface + 22 - (g.top(CREST_AT) - 4));
    ctx.restore();
  }
  // Ribs across the known part.
  const reach = draw.body;
  if (reach > 0) {
    for (let s = 0.12; s <= KNOWN_TO; s += 0.06) {
      if (s > reach) break;
      rule(ctx, g.x(s), g.top(s) + 2, g.x(s), g.bot(s) - 2, 'rgba(70,76,85,0.9)', 1);
    }
    const known = Math.min(reach, KNOWN_TO);
    tracePart(ctx, sample(g.top, 0, known), 1, TONE.ink, 1.3);
    tracePart(ctx, sample(g.bot, 0, known), 1, TONE.ink, 1.3);
    if (reach > KNOWN_TO) {
      tracePart(ctx, sample(g.top, KNOWN_TO, reach, 30), 1, TONE.mute, 1.1, [5, 5]);
      tracePart(ctx, sample(g.bot, KNOWN_TO, reach, 30), 1, TONE.mute, 1.1, [5, 5]);
    }
    if (reach >= 1) {
      const tx = g.x(1);
      const ty = (g.top(1) + g.bot(1)) / 2;
      rule(ctx, tx, ty, tx + 34, ty - 30, TONE.mute, 1.1, [5, 5]);
      rule(ctx, tx, ty, tx + 30, ty + 26, TONE.mute, 1.1, [5, 5]);
    }
    if (reach >= 0.3) {
      // Eye, mouth line and pectoral fin.
      ctx.save();
      ctx.strokeStyle = TONE.ink;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(g.x(0.06), g.top(0.06) + 9, 2.6, 0, TAU);
      ctx.moveTo(g.x(0.012), (g.top(0.012) + g.bot(0.012)) / 2 + 3);
      ctx.lineTo(g.x(0.07), (g.top(0.07) + g.bot(0.07)) / 2 + 8);
      ctx.moveTo(g.x(0.22), g.bot(0.22) - 2);
      ctx.lineTo(g.x(0.3), g.bot(0.22) + 30);
      ctx.lineTo(g.x(0.31), g.bot(0.31) - 2);
      ctx.stroke();
      ctx.restore();
    }
  }
  const crest = [g.x(CREST_AT), g.top(CREST_AT)];
  if (draw.zoneLabel) {
    rule(ctx, crest[0] + 4, crest[1] - 6, crest[0] + 40, crest[1] - 40, red, 1.2);
    setType(ctx, '距 2.3km', crest[0] + 46, crest[1] - 44, { size: 22, color: TONE.ink, numFace: 'numBold' });
  }
  if (draw.tailLabel) {
    const tx = g.x(0.8);
    const ty = g.bot(0.8) + 34;
    approxMark(ctx, tx - 14, ty - 6, 16, TONE.mute);
    setType(ctx, '未能识别', tx, ty, { size: 15, color: TONE.mute });
  }
  return { crest };
}

// ---------------------------------------------------------------------------------------------
// The five layouts.

const CHART = Object.freeze({ panel: { x: 40, y: 382, w: 1200, h: 248 }, x0: 64, x1: 1216, y0: 418, y1: 578 });
const chartX = (sec) => CHART.x0 + ((sec - AXIS_SPAN[0]) / (AXIS_SPAN[1] - AXIS_SPAN[0])) * (CHART.x1 - CHART.x0);
const WIRE_SIZE = { w: 250, h: 120, y: 180 };

function wireRect(i) {
  const cx = clamp(chartX(WIRES[i].stamp), 40 + WIRE_SIZE.w / 2, 1240 - WIRE_SIZE.w / 2);
  return { x: cx - WIRE_SIZE.w / 2, y: WIRE_SIZE.y, w: WIRE_SIZE.w, h: WIRE_SIZE.h };
}

function layoutWireChart(ctx, st, red, look) {
  // Place marker: red bar, the place name in the brush face, one line of coordinates.
  ctx.fillStyle = red;
  ctx.fillRect(40, 48, 5, 70);
  setType(ctx, '北冥', 58, 94, { size: 46, brush: true });
  setType(ctx, '38.41 · 122.73', 60, 116, { size: 15, color: TONE.mute });

  const p = CHART.panel;
  ctx.fillStyle = TONE.panel;
  ctx.fillRect(p.x, p.y, p.w, p.h);
  frameRect(ctx, p);
  for (let k = 1; k <= 3; k++) {
    const y = CHART.y1 - (k / 4) * (CHART.y1 - CHART.y0);
    rule(ctx, CHART.x0, y, CHART.x1, y, 'rgba(70,76,85,0.5)', 1, [2, 5]);
  }
  rule(ctx, CHART.x0, CHART.y1, CHART.x1, CHART.y1, TONE.mute, 1);
  for (let m = 50; m <= 54; m++) {
    const x = chartX(5 * 3600 + m * 60);
    rule(ctx, x, CHART.y1, x, CHART.y1 + 6, TONE.mute, 1);
    setType(ctx, `05:${m}`, x, CHART.y1 + 24, { size: 13, color: TONE.mute, align: 'center' });
  }
  const playX = chartX(st.clock);
  const bandFrom = chartX(WIRES[1].stamp);
  if (st.wires[1].landed && playX > bandFrom) {
    ctx.fillStyle = 'rgba(40,46,54,0.75)';
    ctx.fillRect(bandFrom, CHART.y0, playX - bandFrom, CHART.y1 - CHART.y0);
    setType(ctx, '识别中…', bandFrom + 8, CHART.y0 + 18, { size: 13, color: TONE.mute });
  }
  // The recorded line exists only up to the playhead.
  const line = [];
  for (let x = CHART.x0; x <= playX; x += 2) {
    const sec = AXIS_SPAN[0] + ((x - CHART.x0) / (CHART.x1 - CHART.x0)) * (AXIS_SPAN[1] - AXIS_SPAN[0]);
    line.push([x, CHART.y1 - hydrophoneLevel(sec) * 0.92 * (CHART.y1 - CHART.y0)]);
  }
  tracePart(ctx, line, 1, TONE.ink, 1.5);

  if (st.spanBracket > 0) {
    const a = chartX(WIRES[0].stamp);
    const b = chartX(MOMENT);
    const e = a + (b - a) * st.spanBracket;
    rule(ctx, a, 406, e, 406, red, 1.5);
    rule(ctx, a, 401, a, 411, red, 1.5);
    if (st.spanBracket >= 1) {
      rule(ctx, b, 401, b, 411, red, 1.5);
      setType(ctx, '4 分钟', (a + b) / 2, 398, { size: 20, color: TONE.ink, align: 'center' });
      ctx.save();
      ctx.strokeStyle = red;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(b, CHART.y1 - 6);
      ctx.lineTo(b + 6, CHART.y1);
      ctx.lineTo(b, CHART.y1 + 6);
      ctx.lineTo(b - 6, CHART.y1);
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
    }
  }

  st.wires.forEach((w, i) => {
    if (!w.landed) return;
    const r = wireRect(i);
    paintWire(ctx, r, WIRES[i], w.typed);
    look.develop(r, PAPER_LOOK);
    flashOver(ctx, r, w.flash);
    const pin = chartX(WIRES[i].stamp);
    tracePart(ctx, [[r.x + r.w / 2, r.y + r.h], [pin, CHART.y1]], w.leader, red, 1.2, [5, 4]);
    if (w.leader >= 1) {
      ctx.fillStyle = TONE.ink;
      ctx.beginPath();
      ctx.moveTo(pin, CHART.y1 - 5);
      ctx.lineTo(pin + 5, CHART.y1);
      ctx.lineTo(pin, CHART.y1 + 5);
      ctx.lineTo(pin - 5, CHART.y1);
      ctx.closePath();
      ctx.fill();
    }
  });

  // The playhead carries the clock.
  rule(ctx, playX, CHART.y0 - 4, playX, CHART.y1, red, 2);
  const chipW = 132;
  const chipX = clamp(playX - chipW / 2, 40, 1240 - chipW);
  ctx.fillStyle = TONE.ground;
  ctx.fillRect(chipX, 340, chipW, 32);
  frameRect(ctx, { x: chipX, y: 340, w: chipW, h: 32 }, red, 1.5);
  setType(ctx, st.clockLabel, chipX + chipW / 2, 363, { size: 21, color: TONE.ink, align: 'center', numFace: 'numBold' });
}

const FREEZE = Object.freeze({
  foot: { x: 40, y: 100, w: 760, h: 428 },
  loupe: { x: 840, y: 100, w: 400, h: 250 },
  trace: { x: 840, y: 406, w: 400, h: 122 },
});

function layoutFreeze(ctx, st, red, look) {
  const { foot, loupe, trace } = FREEZE;
  sourceTag(ctx, foot.x, foot.y - 12, '眼镜');
  paintFootage(ctx, foot, st.clock);
  look.develop(foot, FOOTAGE_LOOK);
  flashOver(ctx, foot, st.freezeFlash);
  const ring = breachRing(foot);

  if (st.loupe) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(loupe.x, loupe.y, loupe.w, loupe.h);
    ctx.clip();
    ctx.translate(loupe.x, loupe.y);
    ctx.scale(2, 2);
    ctx.translate(-(ring.cx - loupe.w / 4), -(ring.cy - loupe.h / 4));
    paintFootage(ctx, foot, st.clock);
    ctx.restore();
    look.develop(loupe, FOOTAGE_LOOK);
    frameRect(ctx, loupe, red, 1.5);
    sourceTag(ctx, loupe.x, loupe.y - 12, '2', { magnify: true });
    rule(ctx, ring.cx + ring.r * Math.cos(-0.5), ring.cy + ring.r * Math.sin(-0.5), loupe.x, loupe.y, red, 1);
    rule(ctx, ring.cx + ring.r * Math.cos(0.5), ring.cy + ring.r * Math.sin(0.5), loupe.x, loupe.y + loupe.h, red, 1);
    flashOver(ctx, loupe, st.loupeFlash);
  }
  sweepRing(ctx, ring.cx, ring.cy, ring.r, st.ringSweep, red, 2.2);
  if (st.ringLabel) {
    const a = Math.PI * 0.78;
    const sx = ring.cx + ring.r * Math.cos(a);
    const sy = ring.cy + ring.r * Math.sin(a);
    rule(ctx, sx, sy, sx - 40, sy + 40, red, 1.2);
    rule(ctx, sx - 40, sy + 40, sx - 70, sy + 40, red, 1.2);
    setType(ctx, '识别中…', sx - 76, sy + 47, { size: 22, color: TONE.ink, align: 'right' });
  }
  if (st.trace) {
    sourceTag(ctx, trace.x, trace.y - 12, clockText(MOMENT), { speaker: true });
    const head = paintTrace(ctx, trace, 0.6, red);
    flashOver(ctx, trace, st.traceFlash);
    if (st.syncLink > 0) tracePart(ctx, [[ring.cx, ring.cy + ring.r], [head.px, head.top]], st.syncLink, red, 1.2, [5, 4]);
  }
  setType(ctx, st.clockFine, foot.x - 2, 610, { size: 60, color: TONE.ink, numFace: 'numThin' });
}

function layoutChartPush(ctx, st, red) {
  const r = { x: 40, y: 60, w: 1200, h: 560 };
  const [fx, fy] = paintSeaChart(ctx, r, st.chartZoom);
  if (st.targetBox > 0) {
    const h = 26;
    tracePart(ctx, [[fx - h, fy - h], [fx + h, fy - h], [fx + h, fy + h], [fx - h, fy + h], [fx - h, fy - h]], st.targetBox, red, 1.8);
  }
  ctx.fillStyle = TONE.ground;
  ctx.fillRect(56, 74, 62, 26);
  sourceTag(ctx, 62, 93, '远洋');
}

const PLAN_LAYOUT = Object.freeze({
  plan: { x: 40, y: 60, w: 720, h: 560 },
  inset: { x: 56, y: 76, w: 150, h: 100 },
  foot: { x: 800, y: 92, w: 440, h: 248 },
  trace: { x: 800, y: 400, w: 440, h: 120 },
});

function layoutPlan(ctx, st, red, look) {
  const L = PLAN_LAYOUT;
  paintPlan(ctx, L.plan, st.planDraw, red);
  const [fx, fy] = paintSeaChart(ctx, L.inset, 1);
  frameRect(ctx, { x: fx - 6, y: fy - 6, w: 12, h: 12 }, red, 1.2);
  sourceTag(ctx, L.foot.x, L.foot.y - 12, `眼镜 · ${clockText(MOMENT)}`);
  paintFootage(ctx, L.foot, MOMENT);
  look.develop(L.foot, FOOTAGE_LOOK);
  const ring = breachRing(L.foot);
  sweepRing(ctx, ring.cx, ring.cy, ring.r, 1, red, 2);
  sourceTag(ctx, L.trace.x, L.trace.y - 12, clockText(MOMENT), { speaker: true });
  paintTrace(ctx, L.trace, 0.6, red);
}

const MAP_LAYOUT = Object.freeze({
  plan: { x: 40, y: 116, w: 420, h: 327 },
  side: { x: 520, y: 112, w: 720, h: 320 },
  thumbs: [0, 1, 2, 3].map((i) => ({ x: 520 + i * 184, y: 470, w: 166, h: 128 })),
  timeline: { y: 536, x0: 60, x1: 440 },
});

/** Broken-axis mini timeline: minutes compressed on the left, the decisive seconds on the right. */
function miniTimeline(ctx, red) {
  const T = MAP_LAYOUT.timeline;
  const segA = [5 * 3600 + 50 * 60, 5 * 3600 + 52 * 60 + 40];
  const segB = [MOMENT - 17, MOMENT + 3];
  const xA = (s) => T.x0 + ((s - segA[0]) / (segA[1] - segA[0])) * 230;
  const xB = (s) => 318 + ((s - segB[0]) / (segB[1] - segB[0])) * (T.x1 - 318);
  rule(ctx, T.x0, T.y, 292, T.y, TONE.mute, 1);
  rule(ctx, 318, T.y, T.x1, T.y, TONE.mute, 1);
  rule(ctx, 296, T.y + 6, 302, T.y - 6, TONE.mute, 1);
  rule(ctx, 306, T.y + 6, 312, T.y - 6, TONE.mute, 1);
  const marks = [
    { x: xA(WIRES[0].stamp), label: WIRES[0].kind, hot: false },
    { x: xA(WIRES[1].stamp), label: WIRES[1].kind, hot: false },
    { x: xB(MOMENT), label: clockText(MOMENT), hot: true },
  ];
  for (const m of marks) {
    ctx.fillStyle = m.hot ? red : TONE.ink;
    ctx.beginPath();
    ctx.moveTo(m.x, T.y - 6);
    ctx.lineTo(m.x + 6, T.y);
    ctx.lineTo(m.x, T.y + 6);
    ctx.lineTo(m.x - 6, T.y);
    ctx.closePath();
    ctx.fill();
    setType(ctx, m.label, m.x, T.y + 28, { size: 15, color: m.hot ? red : TONE.ink, align: m.hot ? 'right' : 'center', numFace: 'numBold' });
  }
  setType(ctx, '4 分钟', (marks[0].x + marks[2].x) / 2, T.y - 16, { size: 18, color: TONE.mute, align: 'center' });
}

function layoutEvidence(ctx, st, red, look) {
  const M = MAP_LAYOUT;
  const d = st.mapDraw;
  setType(ctx, '已识别', 40, 84, { size: 34, color: TONE.ink, sansWeight: 600 });
  const full = { track: 1, boat: 1, ring: 1, cone: 1, buoy: 1, bearing: 1, zone: 1 };
  const plan = paintPlan(ctx, M.plan, full, red, { labels: false });
  miniTimeline(ctx, red);
  const side = paintWaterColumn(ctx, M.side, d, red);

  const tags = [['眼镜', {}], ['', { speaker: true }], [WIRES[0].kind, {}], ['导航', {}]];
  M.thumbs.forEach((r, i) => {
    const age = d.thumbs[i];
    if (age < 0) return;
    if (i === 0) {
      paintFootage(ctx, r, MOMENT);
      look.develop(r, FOOTAGE_LOOK);
      const ring = breachRing(r);
      sweepRing(ctx, ring.cx, ring.cy, ring.r, 1, red, 1.6);
    } else if (i === 1) {
      paintTrace(ctx, r, 0.6, red);
    } else if (i === 2) {
      paintWire(ctx, r, WIRES[0], 99);
      look.develop(r, PAPER_LOOK);
    } else {
      const [fx, fy] = paintSeaChart(ctx, r, 2.2);
      frameRect(ctx, { x: fx - 5, y: fy - 5, w: 10, h: 10 }, red, 1.2);
    }
    frameRect(ctx, r);
    const [word, opt] = tags[i];
    sourceTag(ctx, r.x, r.y + r.h + 22, word, opt);
    const k = Math.floor(age * 30 + 1e-6);
    if (k < st.flashFrames) flashOver(ctx, r, 0.9 * (1 - k / st.flashFrames));
  });

  const sources = [
    ...M.thumbs.map((r) => [r.x + r.w / 2, r.y]),
    [plan.zone[0], plan.zone[1]],
  ];
  sources.forEach((src, i) => {
    tracePart(ctx, [src, side.crest], st.links[i], red, 1.2, [5, 4]);
  });
  M.thumbs.forEach((r, i) => tickBadge(ctx, r.x + r.w - 24, r.y + r.h - 24, 18, red, st.badges[i], st.flashFrames));
  tickBadge(ctx, M.plan.x + M.plan.w - 24, M.plan.y + 6, 18, red, st.badges[4], st.flashFrames);
}

/** Link sources and their single target in the evidence map (for checks). */
export function evidenceLinks() {
  const M = MAP_LAYOUT;
  const P = ([u, v]) => [M.plan.x + u * M.plan.w, M.plan.y + v * M.plan.h];
  const g = bodyGeom(M.side);
  const crest = [g.x(CREST_AT), g.top(CREST_AT)];
  return {
    sources: [...M.thumbs.map((r) => [r.x + r.w / 2, r.y]), P(PLAN.zone)],
    target: crest,
    zoneSpan: [g.x(ZONE_SPAN[0]), g.x(ZONE_SPAN[1])],
  };
}

const LAYOUT_PAINTERS = {
  'wire-chart': layoutWireChart,
  'freeze-loupe': layoutFreeze,
  'chart-push': layoutChartPush,
  'plan-cones': layoutPlan,
  'evidence-map': layoutEvidence,
};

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
      // Grain and grade belong to sources only; type and red line work stay clean.
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const st = evaluate(ctx, resolved, frame, sub).styleState;
        const out = new Uint8ClampedArray(rgba.length);
        developInto(rgba, out, w, h, 0, 0, st.grainTile, resolved.sourceGrain, FOOTAGE_LOOK);
        const [r, g, b] = parseHexColor(resolved.pointerRed, [240, 71, 44]);
        const sx = Math.round(st.syncSweep * (w - 1));
        for (let y = 0; y < h; y++) {
          if (((y >> 2) & 1) === 1) continue; // dashed: four on, four off
          for (let dx = 0; dx < 2; dx++) {
            const x = Math.min(w - 1, sx + dx);
            const i = (y * w + x) * 4;
            out[i] = r;
            out[i + 1] = g;
            out[i + 2] = b;
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const red = st.pointerRed ?? resolved.pointerRed;
        const grain = st.sourceGrain ?? resolved.sourceGrain;
        const kx = w / STAGE_W;
        const ky = h / STAGE_H;
        const look = {
          develop(r, tone) {
            const x0 = Math.max(0, Math.floor(r.x * kx));
            const y0 = Math.max(0, Math.floor(r.y * ky));
            const x1 = Math.min(w, Math.ceil((r.x + r.w) * kx));
            const y1 = Math.min(h, Math.ceil((r.y + r.h) * ky));
            if (x1 - x0 < 1 || y1 - y0 < 1) return;
            const img = ctx2d.getImageData(x0, y0, x1 - x0, y1 - y0);
            developInto(img.data, img.data, x1 - x0, y1 - y0, x0, y0, st.grainTile ?? 0, grain, tone);
            ctx2d.putImageData(img, x0, y0);
          },
        };
        ctx2d.save();
        ctx2d.setTransform(kx, 0, 0, ky, 0, 0);
        ctx2d.fillStyle = TONE.ground;
        ctx2d.fillRect(0, 0, STAGE_W, STAGE_H);
        LAYOUT_PAINTERS[st.layout](ctx2d, st, red, look);
        if (st.cutFlash > 0) flashOver(ctx2d, { x: 0, y: 0, w: STAGE_W, h: STAGE_H }, st.cutFlash);
        ctx2d.restore();
      },
    },
    dispose() {},
  };
}
