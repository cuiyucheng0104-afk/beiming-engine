// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 pictogram-motion 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/pictogram-motion/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/figure-sign-loop 合成侧：10 秒《渔人一日》——格子花纹整行错位 + 标识小人循环动作 + 代码画的大字 + 角落读数，
// 外加一个纯像素滤镜：把任意画面压成当前章节的五阶色，并按网格整行错位。
// 纯同构 ES 模块：不引宿主模块、不读时钟、不用全局随机。

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp } from '../../_style-lib/noise.mjs';
import { makeRng } from '../../_style-lib/prng.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CANVAS, CARD_ID, HUES, INK, PARAMS_SPEC, SHOTS, STAGE, TEXT_COLUMN_RIGHT, TICK_COUNT, WALL_TILES, evaluate,
} from './evaluate.mjs';

const TAU = Math.PI * 2;
const [CW, CH] = CANVAS;
const BLUR_TAPS = 8;

// ───────── 颜色与基本形 ─────────

function hexMix(a, b, t) {
  const A = parseHexColor(a);
  const B = parseHexColor(b);
  const u = clamp(t, 0, 1);
  return `#${A.map((v, i) => Math.round(lerp(v, B[i], u)).toString(16).padStart(2, '0')).join('')}`;
}

function withAlpha(hex, a) {
  const c = parseHexColor(hex);
  return `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1)})`;
}

function dot(g, x, y, r, col) {
  if (r <= 0) return;
  g.fillStyle = col;
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
  g.fill();
}

function bar(g, pts, w, col) {
  g.strokeStyle = col;
  g.lineWidth = w;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.stroke();
}

/** 每个色相的职责色：浅色相配深字深人、圆盘取更浅一阶；深色相配奶白，圆盘取更深一阶。 */
function rolesOf(hueKey, cream, farMix) {
  const h = HUES[hueKey];
  const t = h.tones;
  const fig = h.type ?? cream;
  const disc = h.light ? t[4] : t[0];
  return {
    tones: t,
    fig,
    disc,
    far: hexMix(fig, disc, farMix),
    prop: hexMix(fig, disc, 0.2),
    water: h.light ? t[1] : t[2],
    waterDeep: h.light ? t[0] : t[3],
    accent: h.accent,
    chipFg: h.light ? t[4] : t[0],
    cream,
  };
}

// ───────── 代码画的大字：圆头粗笔，和小人同一套笔画 ─────────

/** 单位方框里的笔画折线；'z' 表示闭合。字库只有这几个字，屏上大字都从这里来。 */
export const SIGN_GLYPHS = Object.freeze({
  出: [
    [[0.5, 0.04], [0.5, 0.94]],
    [[0.2, 0.15], [0.2, 0.45], [0.8, 0.45], [0.8, 0.15]],
    [[0.1, 0.6], [0.1, 0.94], [0.9, 0.94], [0.9, 0.6]],
  ],
  升: [
    [[0.7, 0.06], [0.24, 0.24]],
    [[0.06, 0.47], [0.94, 0.47]],
    [[0.38, 0.2], [0.38, 0.62], [0.3, 0.82], [0.14, 0.95]],
    [[0.7, 0.26], [0.7, 0.96]],
  ],
  收: [
    [[0.14, 0.26], [0.14, 0.66], [0.36, 0.56]],
    [[0.36, 0.06], [0.36, 0.94]],
    [[0.63, 0.06], [0.53, 0.34]],
    [[0.57, 0.26], [0.92, 0.26]],
    [[0.84, 0.26], [0.77, 0.52], [0.65, 0.74], [0.52, 0.92]],
    [[0.61, 0.5], [0.77, 0.74], [0.94, 0.92]],
  ],
  回: [
    [[0.1, 0.1], [0.9, 0.1], [0.9, 0.92], [0.1, 0.92], 'z'],
    [[0.36, 0.38], [0.64, 0.38], [0.64, 0.64], [0.36, 0.64], 'z'],
  ],
});
const GLYPH_WEIGHT = 0.145;

function strokeGlyph(g, ch, x, y, size, col) {
  const strokes = SIGN_GLYPHS[ch];
  if (!strokes) return;
  g.save();
  g.translate(x, y);
  g.scale(size, size);
  g.strokeStyle = col;
  g.lineWidth = GLYPH_WEIGHT;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const s of strokes) {
    g.beginPath();
    g.moveTo(s[0][0], s[0][1]);
    for (let i = 1; i < s.length; i++) {
      if (s[i] === 'z') g.closePath();
      else g.lineTo(s[i][0], s[i][1]);
    }
    g.stroke();
  }
  g.restore();
}

/** 遮罩上滑：内容画在一个框里，从框底升到位。 */
function slideUp(g, p, box, draw) {
  if (p <= 0.001) return;
  const [x, y, w, h] = box;
  g.save();
  g.beginPath();
  g.rect(x - 12, y - 10, w + 24, h + 20);
  g.clip();
  g.translate(0, (1 - p) * (h + 24));
  draw();
  g.restore();
}

const FONT_SC = (px) => `500 ${px}px "NotoSansSC"`;
const FONT_NUM = (px) => `500 ${px}px "Barlow"`;
const FONT_TITLE = (px) => `400 ${px}px "MaShanZheng"`;

/** 黑体子集最粗只到 500：同色描一圈把笔画加厚，读起来接近粗黑。 */
function heavyText(g, text, x, y, px, col) {
  g.font = FONT_SC(px);
  g.textBaseline = 'top';
  g.textAlign = 'left';
  g.lineJoin = 'round';
  g.lineWidth = px * 0.07;
  g.strokeStyle = col;
  g.fillStyle = col;
  g.strokeText(text, x, y);
  g.fillText(text, x, y);
}

function numText(g, text, x, y, px, col, { align = 'left', spacing = 3 } = {}) {
  g.font = FONT_NUM(px);
  g.textBaseline = 'top';
  g.textAlign = align;
  g.letterSpacing = `${spacing}px`;
  g.fillStyle = col;
  g.fillText(text, x, y);
  const w = g.measureText(text).width;
  g.letterSpacing = '0px';
  return w;
}

/** “01 / 04”：数字用子集字体，斜杠用一笔画出（子集里没有斜杠）。 */
function indexMark(g, a, b, x, y, px, col, align = 'left') {
  g.font = FONT_NUM(px);
  g.letterSpacing = '3px';
  const wa = g.measureText(a).width;
  const wb = g.measureText(b).width;
  g.letterSpacing = '0px';
  const gap = px * 0.9;
  const total = wa + gap + wb;
  const x0 = align === 'right' ? x - total : x;
  numText(g, a, x0, y, px, col);
  bar(g, [[x0 + wa + gap * 0.32, y + px * 0.95], [x0 + wa + gap * 0.68, y + px * 0.05]], Math.max(1.4, px * 0.1), col);
  numText(g, b, x0 + wa + gap, y, px, col);
}

// ───────── 格子花纹：节点大圆 + 半数格子里的小图案，五阶同色相 ─────────

function line(g, x0, y0, x1, y1) {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

const MOTIFS = {
  corner: (g, a, b) => dot(g, 0, 0, 1, b),
  half: (g, a, b) => dot(g, 0.5, 1, 0.5, b),
  scales: (g, a, b, c) => {
    // 海水鱼鳞纹：一排排同心圆错半格叠压，只露上半弧。
    for (let r = 0; r < 4; r++) {
      for (let i = -1; i <= 2; i++) {
        const x = i * 0.5 + (r % 2) * 0.25;
        const y = 0.28 + r * 0.24;
        dot(g, x, y, 0.25, b);
        dot(g, x, y, 0.17, c);
        dot(g, x, y, 0.08, b);
      }
    }
  },
  mesh: (g, a, b, c) => {
    // 渔网：两组斜线织成菱格，中间一只浮子。
    g.strokeStyle = b;
    g.lineWidth = 0.05;
    g.lineCap = 'round';
    for (let k = -4; k <= 4; k++) {
      line(g, k * 0.25, 0, k * 0.25 + 1, 1);
      line(g, k * 0.25, 1, k * 0.25 + 1, 0);
    }
    dot(g, 0.5, 0.5, 0.12, c);
  },
  fish: (g, a, b, c) => {
    g.fillStyle = b;
    g.beginPath();
    g.moveTo(0.14, 0.5);
    g.quadraticCurveTo(0.45, 0.18, 0.76, 0.5);
    g.quadraticCurveTo(0.45, 0.82, 0.14, 0.5);
    g.fill();
    g.beginPath();
    g.moveTo(0.72, 0.5);
    g.lineTo(0.93, 0.31);
    g.lineTo(0.93, 0.69);
    g.closePath();
    g.fill();
    dot(g, 0.3, 0.46, 0.04, c);
  },
  stars: (g, a, b, c) => {
    dot(g, 0.42, 0.52, 0.28, b);
    dot(g, 0.55, 0.43, 0.25, a);
    dot(g, 0.79, 0.21, 0.045, c);
    dot(g, 0.82, 0.76, 0.035, c);
    dot(g, 0.2, 0.85, 0.04, c);
  },
  whirl: (g, a, b, c) => {
    for (let k = 5; k >= 1; k--) dot(g, 0, 1, k * 0.2, k % 2 ? b : c);
  },
  sun: (g, a, b, c) => {
    dot(g, 0.5, 0.5, 0.19, b);
    g.strokeStyle = b;
    g.lineWidth = 0.07;
    g.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
      const q = (i / 8) * TAU;
      line(g, 0.5 + Math.cos(q) * 0.28, 0.5 + Math.sin(q) * 0.28, 0.5 + Math.cos(q) * 0.39, 0.5 + Math.sin(q) * 0.39);
    }
    dot(g, 0.5, 0.5, 0.08, c);
  },
  horizon: (g, a, b, c) => {
    g.save();
    g.beginPath();
    g.arc(0.5, 0.8, 0.42, Math.PI, 0);
    g.closePath();
    g.clip();
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 ? c : b;
      g.fillRect(0, 0.38 + i * 0.07, 1, 0.07);
    }
    g.restore();
    g.fillStyle = c;
    g.fillRect(0.06, 0.82, 0.88, 0.05);
  },
  boat: (g, a, b, c) => {
    g.fillStyle = b;
    g.beginPath();
    g.moveTo(0.12, 0.64);
    g.lineTo(0.88, 0.64);
    g.lineTo(0.72, 0.8);
    g.lineTo(0.28, 0.8);
    g.closePath();
    g.fill();
    g.fillRect(0.47, 0.14, 0.05, 0.5);
    g.fillStyle = c;
    g.beginPath();
    g.moveTo(0.53, 0.16);
    g.lineTo(0.53, 0.58);
    g.lineTo(0.82, 0.58);
    g.closePath();
    g.fill();
  },
  spray: (g, a, b, c) => {
    dot(g, 0.5, 0.5, 0.48, b);
    for (let j = 0; j < 5; j++) {
      for (let i = 0; i < 5; i++) {
        const x = 0.18 + i * 0.16;
        const y = 0.18 + j * 0.16;
        if ((x - 0.5) ** 2 + (y - 0.5) ** 2 < 0.16) dot(g, x, y, 0.035, c);
      }
    }
  },
  wave: (g, a, b, c) => {
    dot(g, 0, 0.5, 0.5, b);
    dot(g, 1, 0.5, 0.5, c);
  },
  fluke: (g, a, b, c) => {
    // 鲲尾：尾柄加两片斜翘的尾叶。
    g.fillStyle = b;
    g.fillRect(0.44, 0.48, 0.12, 0.44);
    g.beginPath();
    g.ellipse(0.31, 0.4, 0.25, 0.11, -0.45, 0, TAU);
    g.fill();
    g.beginPath();
    g.ellipse(0.69, 0.4, 0.25, 0.11, 0.45, 0, TAU);
    g.fill();
    dot(g, 0.5, 0.5, 0.07, c);
  },
  bars: (g, a, b, c) => {
    for (let i = 0; i < 6; i++) {
      g.fillStyle = i % 2 ? c : b;
      g.fillRect(0.08, 0.12 + i * 0.13, 0.84 * (1 - i * 0.12), 0.07);
    }
  },
};
const MOTIF_SETS = Object.freeze({
  sea: ['scales', 'scales', 'mesh', 'fish', 'whirl', 'wave', 'half', 'fluke', 'spray', 'corner'],
  sky: ['corner', 'half', 'sun', 'stars', 'horizon', 'boat', 'bars', 'wave', 'spray', 'whirl'],
  mix: ['scales', 'mesh', 'fish', 'fluke', 'sun', 'stars', 'boat', 'corner', 'half', 'wave'],
});
const UPRIGHT = new Set(['fish', 'stars', 'sun', 'boat', 'fluke', 'horizon']);

function paintFieldItem(g, it) {
  if (it.t === 'disc') {
    dot(g, it.at[0], it.at[1], it.r, it.c);
  } else if (it.t === 'target') {
    dot(g, it.at[0], it.at[1], it.r, it.c[0]);
    dot(g, it.at[0], it.at[1], it.r * 0.66, it.c[1]);
    dot(g, it.at[0], it.at[1], it.r * 0.32, it.c[2]);
  } else if (it.t === 'split') {
    const a0 = (it.rot * Math.PI) / 2;
    g.fillStyle = it.c[0];
    g.beginPath();
    g.arc(it.at[0], it.at[1], it.r, a0, a0 + Math.PI);
    g.closePath();
    g.fill();
    g.fillStyle = it.c[1];
    g.beginPath();
    g.arc(it.at[0], it.at[1], it.r, a0 + Math.PI, a0 + TAU);
    g.closePath();
    g.fill();
  } else {
    const [x, y] = it.at;
    const s = it.s;
    g.save();
    g.beginPath();
    g.rect(x, y, s, s);
    g.clip();
    g.fillStyle = it.c[0];
    g.fillRect(x, y, s, s);
    g.translate(x + s / 2, y + s / 2);
    if (!UPRIGHT.has(it.id)) g.rotate((it.rot * Math.PI) / 2);
    g.scale(s, s);
    g.translate(-0.5, -0.5);
    MOTIFS[it.id](g, ...it.c);
    g.restore();
  }
}

/** 横向首尾相接的一张花纹：周期 = 整数个格子且不窄于画面，行怎么走都不会跳。 */
function buildField(make, key, { hue, motifs, contrast, density, cell, k }) {
  const cols = Math.ceil(CW / cell) + 1;
  const period = cols * cell;
  const rows = Math.ceil(CH / cell) + 1;
  const base = HUES[hue].tones[2];
  const tones = HUES[hue].tones.map((c) => hexMix(base, c, contrast));
  const rnd = makeRng(`figure-sign-loop/field/${key}`);
  const pickTone = () => tones[Math.floor(rnd.next() * 5)];
  const items = [];
  for (let j = -1; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const r = rnd.next();
      const at = [(i + 1) * cell, (j + 1) * cell];
      if (r < 0.3) items.push({ t: 'disc', at, r: cell, c: tones[Math.floor(rnd.next() * 4)] });
      else if (r < 0.43) items.push({ t: 'target', at, r: cell, c: [tones[3], tones[0], tones[2]] });
      else if (r < 0.51) items.push({ t: 'split', at, r: cell, c: [tones[0], tones[4]], rot: Math.floor(rnd.next() * 4) });
    }
  }
  const lib = MOTIF_SETS[motifs] ?? MOTIF_SETS.mix;
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      if (rnd.next() > density) continue;
      const a = pickTone();
      let b = pickTone();
      for (let n = 0; b === a && n < 8; n++) b = pickTone();
      let c = pickTone();
      for (let n = 0; (c === b || c === a) && n < 8; n++) c = pickTone();
      items.push({ t: 'motif', id: lib[Math.floor(rnd.next() * lib.length)], at: [i * cell, j * cell], s: cell, c: [a, b, c], rot: Math.floor(rnd.next() * 4) });
    }
  }
  const canvas = make(Math.ceil(period * k), Math.ceil(rows * cell * k));
  const g = canvas.getContext('2d');
  g.scale(k, k);
  g.fillStyle = tones[1];
  g.fillRect(0, 0, period, rows * cell);
  for (const shift of [-period, 0, period]) {
    g.save();
    g.translate(shift, 0);
    for (const it of items) paintFieldItem(g, it);
    g.restore();
  }
  return { canvas, period, ground: tones[0] };
}

// ───────── 标识小人与它的道具 ─────────

function paintFigure(g, fig, roles, between = null) {
  const j = fig.joints;
  const u = fig.unit;
  const wArm = 0.086 * u;
  const wLeg = 0.1 * u;
  bar(g, [j.shoulder, j.elbowF, j.handF], wArm, roles.far);
  bar(g, [j.hip, j.kneeF, j.footF], wLeg, roles.far);
  if (between) between();
  bar(g, [j.hip, j.shoulder], 0.165 * u, roles.fig);
  bar(g, [j.hip, j.kneeN, j.footN], wLeg, roles.fig);
  bar(g, [j.shoulder, j.elbowN, j.handN], wArm, roles.fig);
  dot(g, j.head[0], j.head[1], j.headR, roles.fig);
}

function paintHull(g, hull, u, col, { bow = 1 } = {}) {
  const [x0, deck, x1, depth] = hull;
  g.fillStyle = col;
  g.beginPath();
  g.moveTo(x0, deck);
  g.lineTo(x1, deck);
  g.lineTo(x1 + bow * 0.06 * u, deck - 0.07 * u);
  g.lineTo(x1 + bow * 0.01 * u, deck + depth * 0.55);
  g.quadraticCurveTo((x0 + x1) / 2, deck + depth * 1.25, x0 + 0.04 * u, deck + depth * 0.5);
  g.closePath();
  g.fill();
}

/** 水在圆盘里：一条扇贝边的水带压在船身下半截前面。 */
function paintWater(g, level, roles, clip, u, local) {
  g.save();
  g.beginPath();
  g.arc(clip[0], clip[1], clip[2], 0, TAU);
  g.clip();
  const step = 0.16 * u;
  const shift = ((local * 0.22 * u) % step + step) % step;
  g.fillStyle = roles.water;
  g.fillRect(clip[0] - clip[2], level, clip[2] * 2, clip[2] * 2);
  for (let x = clip[0] - clip[2] - step + shift; x < clip[0] + clip[2] + step; x += step) dot(g, x, level, step * 0.5, roles.water);
  g.fillStyle = roles.waterDeep;
  g.fillRect(clip[0] - clip[2], level + 0.17 * u, clip[2] * 2, 0.035 * u);
  g.fillRect(clip[0] - clip[2], level + 0.27 * u, clip[2] * 2, 0.035 * u);
  g.restore();
}

function paintAct(g, fig, roles, clip, local) {
  const p = fig.props;
  const u = fig.unit;
  if (fig.act === 'scull') {
    paintHull(g, p.hull, u, roles.prop);
    bar(g, [p.grip, p.pivot, p.blade], 0.04 * u, roles.prop);
    bar(g, [[lerp(p.pivot[0], p.blade[0], 0.45), lerp(p.pivot[1], p.blade[1], 0.45)], p.blade], 0.1 * u, roles.prop);
    paintFigure(g, fig, roles);
    paintWater(g, p.water, roles, clip, u, local);
  } else if (fig.act === 'hoist') {
    const [mx, top, foot] = p.mast;
    paintHull(g, p.hull, u, roles.prop);
    g.fillStyle = roles.accent;
    g.beginPath();
    g.moveTo(mx + 0.03 * u, p.boom);
    g.arc(mx + 0.03 * u, p.boom, p.sail, -Math.PI / 2, 0);
    g.closePath();
    g.fill();
    bar(g, [[mx, foot], [mx, top]], 0.045 * u, roles.prop);
    bar(g, [[mx, p.boom], [mx + 0.9 * u, p.boom]], 0.035 * u, roles.prop);
    dot(g, mx, top, 0.04 * u, roles.prop);
    bar(g, p.rope, 0.016 * u, roles.prop);
    paintFigure(g, fig, roles);
    paintWater(g, p.water, roles, clip, u, local);
  } else if (fig.act === 'haul') {
    const [nx, ny] = p.net;
    const r = p.netR;
    bar(g, [p.grip, p.rail, [nx, ny - r * 0.9]], 0.02 * u, roles.prop);
    dot(g, nx, ny, r, roles.prop);
    g.save();
    g.beginPath();
    g.arc(nx, ny, r * 0.82, 0, TAU);
    g.clip();
    g.strokeStyle = roles.disc;
    g.lineWidth = 0.014 * u;
    for (let k = -5; k <= 5; k++) {
      line(g, nx + k * r * 0.34 - r, ny - r, nx + k * r * 0.34 + r, ny + r);
      line(g, nx + k * r * 0.34 + r, ny - r, nx + k * r * 0.34 - r, ny + r);
    }
    g.restore();
    for (let k = 0; k < 3; k++) {
      const fx = nx + (k - 1) * r * 0.5;
      const fy = ny + (k === 1 ? -0.2 : 0.25) * r;
      g.fillStyle = roles.accent;
      g.beginPath();
      g.ellipse(fx, fy, r * 0.3, r * 0.13, k === 1 ? 0.5 : -0.5, 0, TAU);
      g.fill();
    }
    paintHull(g, p.hull, u, roles.prop);
    bar(g, [[p.rail[0], p.hull[1]], p.rail], 0.05 * u, roles.prop);
    paintFigure(g, fig, roles);
    paintWater(g, p.water, roles, clip, u, local);
  } else if (fig.act === 'walk') {
    const plank = 0.26 * u;
    const x0 = clip[0] - clip[2] * 0.98;
    const x1 = clip[0] + clip[2] * 0.98;
    g.save();
    g.beginPath();
    g.rect(x0, p.pier - 0.02 * u, x1 - x0, 0.5 * u);
    g.clip();
    g.fillStyle = roles.prop;
    g.fillRect(x0, p.pier, x1 - x0, 0.055 * u);
    const shift = ((p.plankShift % plank) + plank) % plank;
    for (let x = x0 - plank + shift; x < x1 + plank; x += plank) {
      g.fillStyle = roles.disc;
      g.fillRect(x, p.pier, 0.018 * u, 0.055 * u);
    }
    for (let x = x0 - plank * 2 + shift * 2; x < x1 + plank * 2; x += plank * 2) {
      g.fillStyle = roles.far;
      g.fillRect(x, p.pier + 0.055 * u, 0.05 * u, 0.36 * u);
    }
    g.restore();
    paintFigure(g, fig, roles, () => {
      for (const [bx, by] of p.baskets) {
        const end = bx < p.pole[0] + (p.pole[2] - p.pole[0]) / 2 ? [p.pole[0] + 0.04 * u, p.pole[1]] : [p.pole[2] - 0.04 * u, p.pole[3]];
        bar(g, [end, [bx - p.basketR * 0.7, by], end, [bx + p.basketR * 0.7, by]], 0.012 * u, roles.prop);
        g.fillStyle = roles.accent;
        g.beginPath();
        g.moveTo(bx - p.basketR, by);
        g.arc(bx, by, p.basketR, 0, Math.PI);
        g.closePath();
        g.fill();
        g.fillStyle = roles.fig;
        g.beginPath();
        g.moveTo(bx - p.basketR * 0.2, by);
        g.lineTo(bx + p.basketR * 0.05, by - p.basketR * 0.55);
        g.lineTo(bx + p.basketR * 0.3, by);
        g.closePath();
        g.fill();
      }
      bar(g, [[p.pole[0], p.pole[1]], [p.pole[2], p.pole[3]]], 0.036 * u, roles.prop);
    });
  }
}

function paintSweep(g, cx, cy, r, p, cream) {
  g.save();
  g.beginPath();
  g.arc(cx, cy, r, 0, TAU);
  g.clip();
  const x = lerp(cx - r * 1.5, cx + r * 1.5, p);
  const grd = g.createLinearGradient(x - r * 0.45, cy - r, x + r * 0.45, cy + r);
  grd.addColorStop(0, withAlpha(cream, 0));
  grd.addColorStop(0.5, withAlpha(cream, 0.09));
  grd.addColorStop(1, withAlpha(cream, 0));
  g.fillStyle = grd;
  g.fillRect(cx - r, cy - r, r * 2, r * 2);
  g.restore();
}

function paintStage(g, sc, roles, params) {
  if (sc.act === 'wall') {
    WALL_TILES.forEach((tile, k) => {
      const tr = rolesOf(SHOTS[k].hue, params.creamColor, params.farLimbMix);
      g.fillStyle = tr.tones[2];
      g.fillRect(tile.x, tile.y, tile.s, tile.s);
      const clip = [tile.x + tile.s / 2, tile.y + tile.s * 0.48, tile.s * 0.42];
      dot(g, clip[0], clip[1], clip[2], tr.disc);
      g.save();
      g.beginPath();
      g.rect(tile.x, tile.y, tile.s, tile.s);
      g.clip();
      paintAct(g, sc.figures[k], tr, clip, sc.local);
      g.restore();
    });
    return;
  }
  const clip = [STAGE.cx, STAGE.cy, STAGE.r];
  dot(g, STAGE.cx, STAGE.cy, STAGE.r, roles.disc);
  paintSweep(g, STAGE.cx, STAGE.cy, STAGE.r, sc.sweep, params.creamColor);
  paintAct(g, sc.figures[0], roles, clip, sc.local);
}

/** 舞台层只活在文字栏右侧；新卡开头，人和圆盘切成横条从两侧交替滑进来对齐。 */
function paintStageLayer(g, sc, roles, params) {
  g.save();
  g.beginPath();
  g.rect(TEXT_COLUMN_RIGHT, 0, CW - TEXT_COLUMN_RIGHT, CH);
  g.clip();
  if (sc.bands.every((b) => b >= 1)) {
    paintStage(g, sc, roles, params);
  } else {
    const top = 70;
    const bh = (CH - 40 - top) / sc.bands.length;
    sc.bands.forEach((b, k) => {
      if (b <= 0) return;
      g.save();
      g.beginPath();
      g.rect(TEXT_COLUMN_RIGHT, top + k * bh - (k === 0 ? top : 0), CW, bh + (k === 0 ? top : 0) + (k === sc.bands.length - 1 ? 40 : 0.5));
      g.clip();
      g.translate((1 - b) * 520 * (k % 2 ? -1 : 1), 0);
      paintStage(g, sc, roles, params);
      g.restore();
    });
  }
  g.restore();
}

function paintTextColumn(g, sc, roles, st) {
  const col = roles.fig;
  const x = 84;
  if (sc.act === 'wall') {
    const size = 118;
    const pos = [[x, 132], [x + 148, 132], [x, 280], [x + 148, 280]];
    SHOTS.slice(0, 4).forEach((s, k) => {
      slideUp(g, sc.anim.glyphs[k], [pos[k][0], pos[k][1], size, size], () => strokeGlyph(g, s.glyph, pos[k][0], pos[k][1], size, col));
    });
    slideUp(g, sc.anim.line, [x, 430, 200, 70], () => {
      g.font = FONT_TITLE(66);
      g.textBaseline = 'top';
      g.textAlign = 'left';
      g.fillStyle = col;
      g.fillText('北冥', x + 2, 430);
    });
    chip(g, `${SHOTS[0].clock} · ${SHOTS[3].clock}`, x + 2, 524, sc.anim.chip, col, roles.chipFg);
    return;
  }
  if (sc.anim.meta > 0) {
    g.save();
    g.beginPath();
    g.rect(x, 126, 200 * sc.anim.meta, 30);
    g.clip();
    indexMark(g, String(sc.index + 1).padStart(2, '0'), String(4).padStart(2, '0'), x + 4, 132, 16, col);
    g.restore();
  }
  const size = 276;
  slideUp(g, sc.anim.title, [x, 170, size, size], () => strokeGlyph(g, sc.glyph, x, 170, size, col));
  slideUp(g, sc.anim.line, [x, 478, 380, 62], () => heavyText(g, sc.line, x + 2, 478, 54, col));
  chip(g, `${sc.dist} · ${sc.clock}`, x + 2, 562, sc.anim.chip, col, roles.chipFg);
}

function chip(g, text, x, y, p, bg, fg) {
  if (p <= 0.001) return;
  g.font = FONT_NUM(15);
  g.letterSpacing = '3px';
  const w = g.measureText(text).width + 30;
  g.letterSpacing = '0px';
  slideUp(g, p, [x, y, w, 32], () => {
    g.fillStyle = bg;
    g.fillRect(x, y, w, 32);
    numText(g, text, x + 15, y + 8, 15, fg);
  });
}

function paintWeather(g, kind, x, y, r, col) {
  if (kind === 'sun') {
    dot(g, x, y, r * 0.55, col);
    for (let i = 0; i < 8; i++) {
      const q = (i / 8) * TAU;
      bar(g, [[x + Math.cos(q) * r * 0.85, y + Math.sin(q) * r * 0.85], [x + Math.cos(q) * r * 1.2, y + Math.sin(q) * r * 1.2]], r * 0.2, col);
    }
  } else if (kind === 'moon') {
    g.save();
    g.beginPath();
    g.arc(x, y, r, 0, TAU);
    g.arc(x + r * 0.45, y - r * 0.3, r * 0.82, 0, TAU);
    g.fillStyle = col;
    g.fill('evenodd');
    g.restore();
  } else {
    g.strokeStyle = col;
    g.lineWidth = r * 0.28;
    g.lineCap = 'round';
    for (let k = 0; k < 2; k++) {
      g.beginPath();
      g.arc(x - r * 0.5, y + k * r * 0.7, r * 0.5, Math.PI, 0);
      g.arc(x + r * 0.5, y + k * r * 0.7, r * 0.5, Math.PI, 0, true);
      g.stroke();
    }
  }
}

function paintHud(g, st, k) {
  const hud = st.hud;
  if (hud.on <= 0.001) return;
  const p = st.params;
  const roles = rolesOf(hud.hue, p.creamColor, p.farLimbMix);
  g.save();
  g.setTransform(k, 0, 0, k, 0, 0);
  g.globalAlpha = hud.on;
  const col = roles.fig;
  g.font = FONT_TITLE(26);
  g.textBaseline = 'top';
  g.textAlign = 'left';
  g.fillStyle = col;
  g.fillText('北冥', 40, 30);
  numText(g, hud.clock, 42, 66, 15, col);
  indexMark(g, String(hud.index).padStart(2, '0'), String(hud.total).padStart(2, '0'), CW - 40, 34, 15, col, 'right');
  numText(g, hud.dist, CW - 40, 66, 15, col, { align: 'right' });
  paintWeather(g, hud.weather, CW - 150, 42, 9, col);
  const y = CH - 30;
  const span = CW - 80;
  for (let i = 0; i < TICK_COUNT; i++) {
    const x = 40 + (i * span) / (TICK_COUNT - 1);
    let h = 9;
    let a = 0.24;
    if (i < hud.tick) a = 0.55;
    if (i === hud.tick) {
      h = 9 + 9 * hud.tickGrow;
      a = 1;
    }
    g.globalAlpha = hud.on * a;
    g.fillStyle = col;
    g.fillRect(x - 1.25, y - h, 2.5, h);
  }
  g.restore();
}

// ───────── 一帧的拼装：单景、网格转场、转场里的亚帧平均 ─────────

function canvasMaker(g) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    return (w, h) => {
      const c = doc.createElement('canvas');
      c.width = w;
      c.height = h;
      return c;
    };
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return (w, h) => new globalThis.OffscreenCanvas(w, h);
  return null;
}

const ioExp = (t) => {
  const x = clamp(t, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return x < 0.5 ? 2 ** (20 * x - 10) / 2 : (2 - 2 ** (-20 * x + 10)) / 2;
};

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  const fields = new Map();
  const buffers = new Map();

  function fieldFor(make, hue, motifs, contrast, cell, k) {
    const key = `${hue}|${motifs}|${contrast}|${params.motifDensity}|${cell}|${k}`;
    if (fields.has(key)) {
      const v = fields.get(key);
      fields.delete(key);
      fields.set(key, v);
      return v;
    }
    // 只留最近用过的几张：并行渲染时每个页面都各有一份。
    if (fields.size >= 8) fields.delete(fields.keys().next().value);
    const v = buildField(make, key, { hue, motifs, contrast, density: params.motifDensity, cell, k });
    fields.set(key, v);
    return v;
  }

  function buffer(make, name, w, h) {
    let b = buffers.get(name);
    if (!b || b.width !== w || b.height !== h) {
      b = make(w, h);
      buffers.set(name, b);
    }
    return b;
  }

  function paintScene(g, sc, st, W, H, make) {
    const k = W / CW;
    const cell = st.cell;
    const p = st.params;
    const roles = rolesOf(sc.hue, p.creamColor, p.farLimbMix);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = roles.tones[0];
    g.fillRect(0, 0, W, H);
    if (make) {
      const low = fieldFor(make, sc.hue, sc.motifs, sc.contrast, cell, k);
      const full = sc.fullRows.some(Boolean) ? fieldFor(make, sc.hue, sc.motifs, 1, cell, k) : null;
      const rowsN = Math.ceil(CH / cell);
      for (let j = 0; j < rowsN; j++) {
        const src = full && sc.fullRows[j] ? full : low;
        let dx = (sc.rows[j] ?? 0) % src.period;
        if (dx > 0) dx -= src.period;
        const sy = Math.round(j * cell * k);
        const sh = Math.min(src.canvas.height, Math.round(Math.min(CH, (j + 1) * cell) * k)) - sy;
        if (sh <= 0) continue;
        const e = sc.enter[j] ?? 0;
        if (e >= 1) continue;
        g.save();
        if (e > 0) {
          // 开场：这一行还没滑到位的部分露出底色，偶数行从右进、奇数行从左进。
          g.beginPath();
          g.rect(j % 2 ? 0 : e * W, sy, (1 - e) * W, sh);
          g.clip();
        }
        g.drawImage(src.canvas, 0, sy, src.canvas.width, sh, Math.round(dx * k), sy, src.canvas.width, sh);
        g.drawImage(src.canvas, 0, sy, src.canvas.width, sh, Math.round((dx + src.period) * k), sy, src.canvas.width, sh);
        g.restore();
      }
    } else {
      g.fillStyle = roles.tones[2];
      g.fillRect(0, 0, W, H);
    }
    g.setTransform(k, 0, 0, k, 0, 0);
    const hair = sc.index === 0 ? 0.42 * (1 - clamp((sc.local - 0.3) / 0.3, 0, 1)) : 0;
    if (hair > 0.01) {
      g.strokeStyle = withAlpha(p.creamColor, hair);
      g.lineWidth = 1.2;
      for (let x = cell; x < CW; x += cell) line(g, x, 0, x, CH * sc.hairlines);
      for (let y = cell; y < CH; y += cell) line(g, 0, y, CW * sc.hairlines, y);
    }
    paintStageLayer(g, sc, roles, p);
    paintTextColumn(g, sc, roles, st);
    g.restore();
  }

  function composeFrame(g, st, W, H, make) {
    if (!st.cut) {
      paintScene(g, st.scenes[0], st, W, H, make);
      return;
    }
    if (!make) {
      paintScene(g, st.scenes[st.cut.p < 0.5 ? 0 : 1], st, W, H, null);
      return;
    }
    const A = buffer(make, 'out', W, H);
    const B = buffer(make, 'in', W, H);
    paintScene(A.getContext('2d'), st.scenes[0], st, W, H, make);
    paintScene(B.getContext('2d'), st.scenes[1], st, W, H, make);
    const k = W / CW;
    const S = st.cell * k;
    const p = st.cut.p;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (st.cut.kind === 'rows') {
      const rowsN = Math.ceil(H / S);
      for (let j = 0; j < rowsN; j++) {
        const dir = j % 2 ? -1 : 1;
        const e = ioExp(p * 1.3 - j * 0.05);
        const y = Math.round(j * S);
        const h = Math.min(H, Math.round((j + 1) * S)) - y;
        g.drawImage(A, 0, y, W, h, -dir * e * W, y, W, h);
        g.drawImage(B, 0, y, W, h, dir * (1 - e) * W, y, W, h);
      }
    } else if (st.cut.kind === 'columns') {
      g.drawImage(A, 0, 0);
      const colsN = Math.ceil(W / S);
      for (let i = 0; i < colsN; i++) {
        const e = ioExp(p * 1.5 - (i / colsN) * 0.5);
        const x = Math.round(i * S);
        const w = Math.min(W, Math.round((i + 1) * S)) - x;
        g.drawImage(B, x, 0, w, H, x, -(1 - e) * H, w, H);
      }
    } else if (st.cut.kind === 'quarters') {
      g.drawImage(A, 0, 0);
      g.beginPath();
      const colsN = Math.ceil(W / S);
      const rowsN = Math.ceil(H / S);
      for (let j = 0; j < rowsN; j++) {
        for (let i = 0; i < colsN; i++) {
          const r = ioExp(p * 1.3 - ((i + j) % 3) * 0.1) * S * 1.42;
          if (r <= 0.5) continue;
          const cx = (i + ((i + j) % 2)) * S;
          const cy = (j + (j % 2)) * S;
          g.moveTo(cx + r, cy);
          g.arc(cx, cy, r, 0, TAU);
        }
      }
      g.save();
      g.clip();
      g.drawImage(B, 0, 0);
      g.restore();
    } else {
      const roles = rolesOf(st.scenes[1].hue, st.params.creamColor, st.params.farLimbMix);
      g.fillStyle = roles.tones[0];
      g.fillRect(0, 0, W, H);
      const colsN = Math.ceil(W / S);
      const rowsN = Math.ceil(H / S);
      for (let j = 0; j < rowsN; j++) {
        for (let i = 0; i < colsN; i++) {
          const pc = clamp(p * 1.6 - ((i + j) / (colsN + rowsN)) * 0.6, 0, 1);
          const sy = Math.abs(Math.cos(Math.PI * pc));
          const src = pc < 0.5 ? A : B;
          const x = Math.round(i * S);
          const y = Math.round(j * S);
          const w = Math.min(W, Math.round((i + 1) * S)) - x;
          const h = Math.min(H, Math.round((j + 1) * S)) - y;
          const hh = h * Math.max(0.02, sy);
          g.drawImage(src, x, y, w, h, x, y + (h - hh) / 2, w, hh);
        }
      }
    }
    g.restore();
  }

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const make = canvasMaker(ctx2d);
    ctx2d.save();
    if (st.cut && make) {
      // 只在转场窗口里做运动模糊：半帧快门内取 BLUR_TAPS 个亚帧，逐张以 1/(n+1) 叠上去即等权平均。
      const acc = buffer(make, 'blur', W, H);
      const ag = acc.getContext('2d');
      for (let n = 0; n < BLUR_TAPS; n++) {
        const d = (n / (BLUR_TAPS - 1) - 0.5) * 0.5;
        composeFrame(ag, evaluate(ctx, st.params, st.frame + d, 0).styleState, W, H, make);
        ctx2d.setTransform(1, 0, 0, 1, 0, 0);
        ctx2d.globalAlpha = 1 / (n + 1);
        ctx2d.drawImage(acc, 0, 0);
      }
      ctx2d.globalAlpha = 1;
    } else {
      composeFrame(ctx2d, st, W, H, make);
    }
    ctx2d.restore();
    paintHud(ctx2d, st, W / CW);
  }

  /** 像素滤镜：亮度分七档落到“墨 + 当前色相五阶 + 奶白”，再把每一行格子整体横移当前的行错位。 */
  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const sc = st.scenes[st.scenes.length - 1];
    const ramp = [INK, ...HUES[sc.hue].tones, p.creamColor]
      .map((c) => parseHexColor(c))
      .sort((a, b) => rgbLuma(...a) - rgbLuma(...b));
    const band = h / p.gridRows;
    const out = new Uint8ClampedArray(rgba.length);
    for (let y = 0; y < h; y++) {
      const j = Math.min(sc.rows.length - 1, Math.floor(y / band));
      const shift = ((Math.round((sc.rows[j] * w) / CW) % w) + w) % w;
      for (let x = 0; x < w; x++) {
        const si = (y * w + ((x - shift + w) % w)) * 4;
        const di = (y * w + x) * 4;
        const lum = rgbLuma(rgba[si], rgba[si + 1], rgba[si + 2]);
        const c = ramp[Math.min(ramp.length - 1, Math.floor(lum * ramp.length))];
        out[di] = c[0];
        out[di + 1] = c[1];
        out[di + 2] = c[2];
        out[di + 3] = rgba[si + 3];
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
      fields.clear();
      buffers.clear();
    },
  };
}
