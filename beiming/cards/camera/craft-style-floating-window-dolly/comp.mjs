// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 desktop-flythrough 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/desktop-flythrough/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 浮窗穿行 · 合成侧：先逐像素求视线与桌面、纸垫、各浮窗顶面的交点（地板、点阵、航线、透视正确的窗面印刷、
// 按太阳方向投到两层高度的软影、窗光斑、远处雾），再用 Canvas2D 按深度补画窗片侧壁、体素格子、道具和药丸。
// 纯同构模块：renderCanvas 只用 Canvas2D 与逐像素 JS，process 是逐像素后期。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BAR_LEN, BAR_SLOTS, BELL_SPOT, BELL_SPRITE, CELL, DOT_PITCH, KUN_SPRITE, MAT, PANE_TOP, PANES, ROUTE_DOTS,
  SLAB, TITLE_PANE, evaluate, makeView, paneToWorld,
} from './evaluate.mjs';

/** 屏上全部文字：只能用仓库字体子集里有的字（自测逐字核对）。brush 用马善政，sans 用思源黑体，latin 用 Barlow。 */
export const SCREEN_TEXT = Object.freeze({
  brush: Object.freeze(['北冥']),
  sans: Object.freeze(['导航', '航距', '提醒', '远洋导航']),
  latin: Object.freeze(['08:30', '01', '02', '03', '1', '2', '3', '12.6', 'km', '0123456789.', '01·02·03']),
});

const BRUSH = '"MaShanZheng"';
const SANS = '"NotoSansSC"';
const LATIN = '"Barlow"';

const HEX = Object.freeze({
  paper: '#d7d7e3', dot: '#babdd0', oak: '#d6b189', seam: '#8f6a47', edge: '#e9e6df',
  card: '#fbfaf6', ink: '#162030', mute: '#8693a2', rule: '#e1e5e9', ghost: '#edf1f3',
  accent: '#0e87a7', accentSoft: '#d4ecf2', water: '#cfe6ec', island: '#f5f1e6',
  coral: '#ef8548', coralDeep: '#cf5f2c', cream: '#fbe4c6', eye: '#141a24',
  mustard: '#efbd3e', mustardDeep: '#c9921f', clapper: '#5b4a2e', seafoam: '#7fc6ad',
  bezel: '#1b2230', screen: '#fdfdfb', haze: '#e7e4df',
  celadon: '#a9c9b8', tea: '#6b4a2b', brass: '#c9a35a', dial: '#f7f4ea', pencil: '#2c3d5e', wood: '#e3c59c',
  graphite: '#3b3b3b', sticky: '#f3cf55',
});
const RGB = Object.freeze(Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, parseHexColor(v)])));

// 布光：影里只有冷天光，受光面再加一份暖太阳；n·s 到 0.6 就算满光，免得低位太阳把迎光竖面打爆。
const SKY = [0.78, 0.82, 0.91];
const BOUNCE = [0.66, 0.6, 0.56];
const SUN = [0.41, 0.33, 0.17];
const SUN_FULL = 0.6;
const WINDOW_TINT = [0.1, 0.075, 0.03];

const PPC = 56; // 窗面印刷每厘米像素
const MASK = Object.freeze({ x0: -62, z0: -44, cell: 0.25, w: 512, h: 368 });

const css = (c, a = 1) => (a >= 0.999
  ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`
  : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1).toFixed(3)})`);

export function faceLight(n, s) {
  const k = 0.5 + 0.5 * n[1];
  const d = clamp((n[0] * s[0] + n[1] * s[1] + n[2] * s[2]) / SUN_FULL, 0, 1);
  return [0, 1, 2].map((i) => BOUNCE[i] + (SKY[i] - BOUNCE[i]) * k + SUN[i] * d);
}

const lit = (rgb, L, gain = 1) => [rgb[0] * L[0] * gain, rgb[1] * L[1] * gain, rgb[2] * L[2] * gain];

// ---------- 体素小角色 ----------
function spriteCells(rows, palette, blinkFill) {
  const H = rows.length;
  const W = rows[0].length;
  const filled = (i, j) => j >= 0 && j < H && i >= 0 && i < W && rows[j][i] !== '.';
  // 离轮廓越远越厚：四邻域距离场
  const dist = rows.map((r) => [...r].map(() => 0));
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) dist[j][i] = filled(i, j) ? 99 : 0;
  for (let pass = 0; pass < 6; pass++) {
    for (let j = 0; j < H; j++) {
      for (let i = 0; i < W; i++) {
        if (!filled(i, j)) continue;
        const nb = [[i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]].map(([a, b]) => (filled(a, b) ? dist[b][a] : 0));
        dist[j][i] = Math.min(dist[j][i], Math.min(...nb) + 1);
      }
    }
  }
  const cells = [];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const ch = rows[j][i];
      if (ch === '.') continue;
      const above = filled(i, j - 1) && rows[j - 1][i] !== 'k' ? palette[rows[j - 1][i]] : blinkFill;
      cells.push({
        i, j, rgb: palette[ch], blinkRgb: above, eye: ch === 'k',
        depth: CELL * (1 + 0.75 * Math.min(dist[j][i] - 1, 3)),
      });
    }
  }
  return { W, H, cells };
}

const KUN = spriteCells(KUN_SPRITE, { o: RGB.coral, O: RGB.coralDeep, c: RGB.cream, k: RGB.eye, w: [255, 255, 255] }, RGB.coral);
const BELL = spriteCells(BELL_SPRITE, { Y: RGB.mustardDeep, y: RGB.mustard, d: RGB.clapper }, RGB.mustard);

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** 把一个像素画按铰链、挤出、挤压、偏航摆成一组长方体格子（中心 + 三个半轴向量）。 */
export function spriteBoxes(sprite, st, cellScale = 1) {
  const th = (st.hinge * Math.PI) / 2;
  const sth = Math.sin(th);
  const cth = Math.cos(th);
  const tilt = st.tilt ?? 0;
  const ct = Math.cos(tilt);
  const stl = Math.sin(tilt);
  let A = [1, 0, 0];
  let B = [0, sth, -cth];
  const N = [0, cth, sth];
  [A, B] = [[A[0] * ct - B[0] * stl, A[1] * ct - B[1] * stl, A[2] * ct - B[2] * stl],
    [B[0] * ct + A[0] * stl, B[1] * ct + A[1] * stl, B[2] * ct + A[2] * stl]];
  const cy = Math.cos(st.yaw);
  const sy = Math.sin(st.yaw);
  const rot = (v) => [v[0] * cy + v[2] * sy, v[1], -v[0] * sy + v[2] * cy];
  A = rot(A);
  B = rot(B);
  const Nn = rot(N);
  const c = CELL * cellScale;
  const sa = 1 / Math.sqrt(Math.max(0.2, st.sq));
  const sb = st.sq;
  const out = [];
  for (const q of sprite.cells) {
    const a = (q.i - (sprite.W - 1) / 2) * c * sa;
    const b = (sprite.H - q.j - 0.5) * c * sb;
    const full = q.depth * cellScale + (q.eye ? 0.6 * c : 0);
    const d = 0.14 * c + (full - 0.14 * c) * st.e;
    const off = (d / 2) * Math.max(0, cth);
    const center = add(add(add(st.pos, A, a), B, b), Nn, off);
    out.push({
      c: center,
      hx: [A[0] * c * sa * 0.5, A[1] * c * sa * 0.5, A[2] * c * sa * 0.5],
      hy: [B[0] * c * sb * 0.5, B[1] * c * sb * 0.5, B[2] * c * sb * 0.5],
      hz: [Nn[0] * d * 0.5, Nn[1] * d * 0.5, Nn[2] * d * 0.5],
      rgb: st.blink && q.eye ? q.blinkRgb : q.rgb,
      bevel: true,
    });
  }
  return out;
}

function boxCorners(b) {
  const pts = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    pts.push([
      b.c[0] + b.hx[0] * sx + b.hy[0] * sy + b.hz[0] * sz,
      b.c[1] + b.hx[1] * sx + b.hy[1] * sy + b.hz[1] * sz,
      b.c[2] + b.hx[2] * sx + b.hy[2] * sy + b.hz[2] * sz,
    ]);
  }
  return pts;
}

const unit = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};

function boxFaces(b) {
  const P = (sx, sy, sz) => [
    b.c[0] + b.hx[0] * sx + b.hy[0] * sy + b.hz[0] * sz,
    b.c[1] + b.hx[1] * sx + b.hy[1] * sy + b.hz[1] * sz,
    b.c[2] + b.hx[2] * sx + b.hy[2] * sy + b.hz[2] * sz,
  ];
  const nx = unit(b.hx);
  const ny = unit(b.hy);
  const nz = unit(b.hz);
  const neg = (v) => [-v[0], -v[1], -v[2]];
  return [
    { n: ny, pts: [P(-1, 1, -1), P(1, 1, -1), P(1, 1, 1), P(-1, 1, 1)] },
    { n: neg(ny), pts: [P(-1, -1, -1), P(-1, -1, 1), P(1, -1, 1), P(1, -1, -1)] },
    { n: nz, pts: [P(-1, -1, 1), P(-1, 1, 1), P(1, 1, 1), P(1, -1, 1)] },
    { n: neg(nz), pts: [P(-1, -1, -1), P(1, -1, -1), P(1, 1, -1), P(-1, 1, -1)] },
    { n: nx, pts: [P(1, -1, -1), P(1, -1, 1), P(1, 1, 1), P(1, 1, -1)] },
    { n: neg(nx), pts: [P(-1, -1, -1), P(-1, 1, -1), P(-1, 1, 1), P(-1, -1, 1)] },
  ];
}

/** 竖直或任意轴的棱柱：底面多边形 + 拉伸向量；圆柱就是边数多的棱柱。 */
function prism(base, axis, rgb, capRgb = rgb) {
  const top = base.map((p) => add(p, axis));
  const c = base.reduce((a, p) => add(a, p, 1 / base.length), [0, 0, 0]);
  const faces = [];
  for (let i = 0; i < base.length; i++) {
    const a = base[i];
    const b = base[(i + 1) % base.length];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const out = [mid[0] - c[0], mid[1] - c[1], mid[2] - c[2]];
    const along = unit(axis);
    const k = out[0] * along[0] + out[1] * along[1] + out[2] * along[2];
    faces.push({ n: unit([out[0] - along[0] * k, out[1] - along[1] * k, out[2] - along[2] * k]), pts: [a, b, top[(i + 1) % base.length], top[i]], rgb });
  }
  const ax = unit(axis);
  faces.push({ n: ax, pts: top.slice().reverse(), rgb: capRgb, cap: true });
  faces.push({ n: [-ax[0], -ax[1], -ax[2]], pts: base.slice(), rgb: capRgb, cap: true });
  return { faces, pts: [...base, ...top], top: Math.max(...base.map((p) => p[1]), ...top.map((p) => p[1])), center: add(c, axis, 0.5) };
}

const ring = (cx, y, cz, r, n, start = 0) => Array.from({ length: n }, (_, i) => {
  const a = start + (i / n) * Math.PI * 2;
  return [cx + Math.cos(a) * r, y, cz + Math.sin(a) * r];
});

// ---------- 桌面道具：茶杯、便笺、铅笔、黄铜罗盘 ----------
const PROPS = (() => {
  const items = [];
  const mug = { x: 34, z: -19, r: 3.9, h: 8.8 };
  const body = prism(ring(mug.x, MAT.top, mug.z, mug.r, 30), [0, mug.h, 0], RGB.celadon, RGB.celadon);
  const tea = prism(ring(mug.x, MAT.top + mug.h - 0.55, mug.z, mug.r - 0.45, 30), [0, 0.02, 0], RGB.tea, RGB.tea);
  const handle = { c: [mug.x + mug.r + 0.55, MAT.top + mug.h * 0.55, mug.z], hx: [0.6, 0, 0], hy: [0, 2.1, 0], hz: [0, 0, 0.45], rgb: RGB.celadon };
  items.push({ name: 'mug', parts: [{ faces: body.faces }, { faces: tea.faces.filter((f) => f.cap && f.n[1] > 0) }, { faces: boxFaces(handle).map((f) => ({ ...f, rgb: RGB.celadon })) }],
    occ: [{ pts: body.pts, top: body.top }, { pts: boxCorners(handle), top: handle.c[1] + 2.1 }], center: body.center });

  const sy = 0.25;
  const sticky = { c: [-33, MAT.top + 0.35, -17], hx: [3.8 * Math.cos(sy), 0, -3.8 * Math.sin(sy)], hy: [0, 0.35, 0], hz: [3.8 * Math.sin(sy), 0, 3.8 * Math.cos(sy)] };
  items.push({ name: 'sticky', parts: [{ faces: boxFaces(sticky).map((f) => ({ ...f, rgb: RGB.sticky })) }], occ: [{ pts: boxCorners(sticky), top: MAT.top + 0.7 }], center: sticky.c });

  const dir = unit([0.92, 0, -0.39]);
  const side = unit([dir[2], 0, -dir[0]]);
  const pr = 0.45;
  const p0 = [-42, MAT.top + pr, 25];
  const hex = Array.from({ length: 6 }, (_, i) => {
    const a = (i / 6) * Math.PI * 2 + 0.3;
    return add(add(p0, side, Math.cos(a) * pr), [0, 1, 0], Math.sin(a) * pr);
  });
  const shaft = prism(hex, [dir[0] * 14, 0, dir[2] * 14], RGB.pencil, RGB.wood);
  const tipBase = hex.map((p) => add(p, dir, 14));
  const apex = add(add(p0, dir, 15.9), [0, 0, 0]);
  const tipFaces = tipBase.map((a, i) => {
    const b = tipBase[(i + 1) % 6];
    const mid = [(a[0] + b[0] + apex[0]) / 3, (a[1] + b[1] + apex[1]) / 3, (a[2] + b[2] + apex[2]) / 3];
    const axisPt = add(p0, dir, 14.6);
    return { n: unit([mid[0] - axisPt[0], mid[1] - axisPt[1], mid[2] - axisPt[2]]), pts: [a, b, apex], rgb: RGB.wood };
  });
  items.push({ name: 'pencil', parts: [{ faces: shaft.faces.filter((f) => !f.cap || f.n[0] * dir[0] + f.n[2] * dir[2] < 0) }, { faces: tipFaces }],
    occ: [{ pts: [...shaft.pts, apex], top: MAT.top + 2 * pr }], center: add(p0, dir, 8) });

  const cmp = { x: 37, z: 20, r: 3.1, h: 1.1 };
  const disc = prism(ring(cmp.x, MAT.top, cmp.z, cmp.r, 28), [0, cmp.h, 0], RGB.brass, RGB.brass);
  const dial = prism(ring(cmp.x, MAT.top + cmp.h, cmp.z, cmp.r - 0.45, 28), [0, 0.01, 0], RGB.dial, RGB.dial);
  items.push({ name: 'compass', parts: [{ faces: disc.faces }, { faces: dial.faces.filter((f) => f.cap && f.n[1] > 0) }],
    occ: [{ pts: disc.pts, top: disc.top }], center: disc.center, needle: { x: cmp.x, y: MAT.top + cmp.h + 0.02, z: cmp.z, r: cmp.r - 0.7 } });
  return items;
})();

// ---------- 窗面印刷 ----------
function makeCanvas(ref, w, h) {
  const doc = ref?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

const cm = (v) => v * PPC;
function font(g, weight, sizeCm, fam) {
  g.font = `${weight} ${Math.round(cm(sizeCm))}px ${fam}`;
}
function rrect(g, x, y, w, h, r) {
  g.beginPath();
  g.roundRect(cm(x), cm(y), cm(w), cm(h), cm(r));
}

function printHead(g, x, y, digits, word) {
  g.fillStyle = HEX.accent;
  g.fillRect(cm(x), cm(y), cm(0.3), cm(0.3));
  font(g, 400, 0.34, LATIN);
  g.letterSpacing = `${Math.round(cm(0.09))}px`;
  g.fillStyle = HEX.mute;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText(digits, cm(x + 0.5), cm(y + 0.16));
  g.letterSpacing = '0px';
  font(g, 800, 0.66, SANS);
  g.fillStyle = HEX.ink;
  g.textBaseline = 'alphabetic';
  g.fillText(word, cm(x), cm(y + 1.15));
}

function phoneShell(g, p) {
  g.fillStyle = HEX.card;
  g.fillRect(0, 0, cm(p.w), cm(p.d));
  rrect(g, 0.2, 0.2, p.w - 0.4, p.d - 0.4, 1.1);
  g.fillStyle = HEX.bezel;
  g.fill();
  rrect(g, 0.5, 0.5, p.w - 1, p.d - 1, 0.85);
  g.fillStyle = HEX.screen;
  g.fill();
  rrect(g, p.w / 2 - 1.0, 0.75, 2.0, 0.36, 0.18);
  g.fillStyle = HEX.bezel;
  g.fill();
  font(g, 500, 0.34, LATIN);
  g.fillStyle = HEX.ink;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.fillText('08:30', cm(1.05), cm(0.95));
  for (let k = 0; k < 4; k++) g.fillRect(cm(p.w - 2.55 + k * 0.17), cm(1.08 - 0.07 * (k + 1)), cm(0.11), cm(0.07 * (k + 1)));
  g.strokeStyle = HEX.ink;
  g.lineWidth = cm(0.035);
  rrect(g, p.w - 1.75, 0.82, 0.62, 0.28, 0.07);
  g.stroke();
  g.fillRect(cm(p.w - 1.7), cm(0.87), cm(0.42), cm(0.18));
  rrect(g, p.w / 2 - 1.3, p.d - 1.05, 2.6, 0.14, 0.07);
  g.fillStyle = 'rgba(22,32,48,0.55)';
  g.fill();
}

function printNav(g, p) {
  phoneShell(g, p);
  printHead(g, 1.05, 1.6, '01', '导航');
  rrect(g, 0.95, 3.3, p.w - 1.9, 8.9, 0.45);
  g.save();
  g.clip();
  g.fillStyle = HEX.water;
  g.fillRect(0, 0, cm(p.w), cm(p.d));
  g.strokeStyle = 'rgba(255,255,255,0.75)';
  g.lineWidth = cm(0.03);
  for (let y = 4.2; y < 12.2; y += 1.3) {
    g.beginPath();
    g.moveTo(cm(0.9), cm(y));
    g.lineTo(cm(p.w - 0.9), cm(y + 0.4));
    g.stroke();
  }
  const isles = [[1.7, 5.1, 1.2, 0.7], [6.9, 7.6, 1.0, 1.4], [2.6, 8.4, 0.6, 0.45], [7.4, 11.4, 1.3, 0.6]];
  for (const [x, y, a, b] of isles) {
    g.beginPath();
    g.ellipse(cm(x), cm(y), cm(a), cm(b), 0.4, 0, Math.PI * 2);
    g.fillStyle = HEX.island;
    g.fill();
    g.strokeStyle = 'rgba(134,147,162,0.6)';
    g.lineWidth = cm(0.03);
    g.stroke();
  }
  g.restore();
  // 印出来的航线：从船标到右上出口
  g.fillStyle = HEX.accent;
  for (let s = 0; s <= 1.0001; s += 1 / 22) {
    const x = 1.8 + 4.4 * s + 1.2 * Math.sin(s * 3);
    const y = 11.4 - 7.2 * s;
    g.beginPath();
    g.arc(cm(x), cm(y), cm(0.09), 0, Math.PI * 2);
    g.fill();
  }
  g.beginPath();
  g.moveTo(cm(1.45), cm(11.75));
  g.lineTo(cm(2.15), cm(11.6));
  g.lineTo(cm(1.65), cm(11.05));
  g.closePath();
  g.fill();
  g.beginPath();
  g.arc(cm(7.2), cm(4.25), cm(0.3), 0, Math.PI * 2);
  g.lineWidth = cm(0.07);
  g.strokeStyle = HEX.accent;
  g.stroke();
  g.fillStyle = HEX.rule;
  rrect(g, 1.0, 12.85, 5.0, 0.32, 0.16);
  g.fill();
  rrect(g, 1.0, 13.5, 3.4, 0.32, 0.16);
  g.fill();
  rrect(g, 1.0, 14.45, p.w - 2, 1.15, 0.57);
  g.fillStyle = HEX.accent;
  g.fill();
  g.strokeStyle = '#ffffff';
  g.lineWidth = cm(0.09);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(cm(p.w / 2 - 0.55), cm(15.02));
  g.lineTo(cm(p.w / 2 + 0.5), cm(15.02));
  g.moveTo(cm(p.w / 2 + 0.15), cm(14.72));
  g.lineTo(cm(p.w / 2 + 0.5), cm(15.02));
  g.lineTo(cm(p.w / 2 + 0.15), cm(15.32));
  g.stroke();
}

function printRange(g, p, pr) {
  g.fillStyle = HEX.card;
  g.fillRect(0, 0, cm(p.w), cm(p.d));
  printHead(g, 0.85, 0.7, '02', '航距');
  g.fillStyle = HEX.rule;
  g.fillRect(cm(0.85), cm(2.4), cm(p.w - 1.7), cm(0.04));
  font(g, 500, 2.5, LATIN);
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillStyle = HEX.ink;
  g.fillText(pr.counter, cm(0.8), cm(6.0));
  const wNum = g.measureText(pr.counter).width;
  font(g, 500, 0.85, LATIN);
  g.fillStyle = HEX.accent;
  g.fillText('km', cm(0.8) + wNum + cm(0.25), cm(6.0));
  g.fillStyle = HEX.rule;
  for (let x = 0.85; x < 7.6; x += 0.42) g.fillRect(cm(x), cm(6.75), cm(0.22), cm(0.04));
  BAR_SLOTS.forEach((s, i) => {
    rrect(g, s.x, s.base - BAR_LEN[i], s.w, BAR_LEN[i], 0.08);
    g.fillStyle = HEX.ghost;
    g.fill();
    g.strokeStyle = HEX.rule;
    g.lineWidth = cm(0.03);
    g.stroke();
  });
  g.fillStyle = HEX.ink;
  g.fillRect(cm(8.4), cm(8.7), cm(5.1), cm(0.05));
}

function printAlarm(g, p, pr) {
  phoneShell(g, p);
  printHead(g, 1.05, 1.6, '03', '提醒');
  font(g, 500, 1.7, LATIN);
  g.fillStyle = HEX.ink;
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.fillText('08:30', cm(p.w / 2), cm(7.0));
  g.textAlign = 'left';
  g.fillStyle = HEX.rule;
  g.fillRect(cm(1.0), cm(7.65), cm(p.w - 2), cm(0.04));
  for (let k = 0; k < 3; k++) {
    const y = 8.3 + k * 0.95;
    g.fillStyle = HEX.rule;
    g.beginPath();
    g.arc(cm(1.35), cm(y + 0.18), cm(0.2), 0, Math.PI * 2);
    g.fill();
    rrect(g, 1.8, y + 0.04, 3.4 - k * 0.6, 0.28, 0.14);
    g.fill();
  }
  rrect(g, p.w - 2.15, 8.28, 1.05, 0.5, 0.25);
  g.fillStyle = HEX.accent;
  g.fill();
  g.beginPath();
  g.arc(cm(p.w - 1.38), cm(8.53), cm(0.19), 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  rrect(g, 1.0, 11.3, p.w - 2, 3.7, 0.5);
  g.fillStyle = '#f1f5f7';
  g.fill();
  if (pr.banner > 0) {
    const y = -1.9 + (3.1 + 1.9) * pr.banner;
    rrect(g, 0.5, 0.5, p.w - 1, p.d - 1, 0.85);
    g.save();
    g.clip();
    rrect(g, 0.85, y, p.w - 1.7, 1.6, 0.45);
    g.fillStyle = HEX.accentSoft;
    g.fill();
    g.fillStyle = HEX.accent;
    g.fillRect(cm(0.85), cm(y + 0.3), cm(0.12), cm(1.0));
    font(g, 700, 0.46, SANS);
    g.fillStyle = HEX.ink;
    g.textBaseline = 'alphabetic';
    g.fillText('航距', cm(1.3), cm(y + 0.72));
    font(g, 500, 0.52, LATIN);
    g.fillStyle = HEX.accent;
    g.fillText('12.6', cm(1.3), cm(y + 1.38));
    const w = g.measureText('12.6').width;
    g.fillText('km', cm(1.3) + w + cm(0.14), cm(y + 1.38));
    g.restore();
  }
}

function printTitle(g, p) {
  g.fillStyle = HEX.card;
  g.fillRect(0, 0, cm(p.w), cm(p.d));
  font(g, 400, 5.4, BRUSH);
  g.fillStyle = HEX.ink;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  g.fillText('北冥', cm(1.5), cm(7.7));
  font(g, 700, 1.15, SANS);
  g.letterSpacing = `${Math.round(cm(0.28))}px`;
  g.fillStyle = HEX.accent;
  g.fillText('远洋导航', cm(13.4), cm(5.0));
  g.letterSpacing = `${Math.round(cm(0.12))}px`;
  font(g, 400, 0.5, LATIN);
  g.fillStyle = HEX.mute;
  g.fillText('01·02·03', cm(13.45), cm(7.35));
  g.letterSpacing = '0px';
  g.fillStyle = HEX.accent;
  g.fillRect(cm(13.4), cm(5.75), cm(6.6), cm(0.13));
}

function buildMips(img) {
  const levels = [{ w: img.width, h: img.height, d: img.data }];
  while (levels.length < 8) {
    const s = levels[levels.length - 1];
    if (s.w < 8 || s.h < 8) break;
    const w = s.w >> 1;
    const h = s.h >> 1;
    const d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = ((y * 2) * s.w + x * 2) * 4;
        const b = a + s.w * 4;
        const o = (y * w + x) * 4;
        for (let c = 0; c < 4; c++) d[o + c] = (s.d[a + c] + s.d[a + 4 + c] + s.d[b + c] + s.d[b + 4 + c] + 2) >> 2;
      }
    }
    levels.push({ w, h, d });
  }
  return levels;
}

// ---------- 软影遮罩：把挡光物沿太阳方向压到某一高度的平面上 ----------
function hull2d(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const hi = [];
  for (let i = p.length - 1; i >= 0; i--) {
    while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], p[i]) <= 0) hi.pop();
    hi.push(p[i]);
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

/** 影长与物高之比：太阳越低影子越长。 */
export const shadowRatio = (elevDeg) => 1 / Math.tan((elevDeg * Math.PI) / 180);

function buildMask(B, occluders, h, s, skipPanes) {
  const g = B.maskRaw.ctx;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, MASK.w, MASK.h);
  g.fillStyle = '#000';
  for (const o of occluders) {
    if (o.top <= h + 0.03 || (skipPanes && o.pane)) continue;
    const proj = o.pts.map((p) => {
      const y = Math.max(p[1], h);
      const k = (y - h) / s[1];
      return [(p[0] - k * s[0] - MASK.x0) / MASK.cell, (p[2] - k * s[2] - MASK.z0) / MASK.cell];
    });
    const hl = hull2d(proj);
    if (hl.length < 3) continue;
    g.beginPath();
    g.moveTo(hl[0][0], hl[0][1]);
    for (let i = 1; i < hl.length; i++) g.lineTo(hl[i][0], hl[i][1]);
    g.closePath();
    g.fill();
  }
  const b = B.maskBlur.ctx;
  b.setTransform(1, 0, 0, 1, 0, 0);
  b.clearRect(0, 0, MASK.w, MASK.h);
  b.filter = 'blur(2.2px)';
  b.drawImage(B.maskRaw.canvas, 0, 0);
  b.filter = 'none';
  const d = b.getImageData(0, 0, MASK.w, MASK.h).data;
  const a = new Uint8Array(MASK.w * MASK.h);
  for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3];
  return a;
}

function maskAt(a, x, z) {
  const gx = (x - MASK.x0) / MASK.cell - 0.5;
  const gz = (z - MASK.z0) / MASK.cell - 0.5;
  if (gx < 0 || gz < 0 || gx >= MASK.w - 1 || gz >= MASK.h - 1) return 0;
  const x0 = gx | 0;
  const z0 = gz | 0;
  const fx = gx - x0;
  const fz = gz - z0;
  const i = z0 * MASK.w + x0;
  const top = a[i] + (a[i + 1] - a[i]) * fx;
  const bot = a[i + MASK.w] + (a[i + MASK.w + 1] - a[i + MASK.w]) * fx;
  return (top + (bot - top) * fz) / 255;
}

// ---------- 逐像素：桌面、纸垫、浮窗顶面 ----------
// 两扇落在桌面上的窗光：四格窗，沿影子方向拉长。
const WINDOWS = [
  { o: [4, -6], e1: [17, -7], e2: [8.5, 15.5] },
  { o: [-46, -24], e1: [12, -5], e2: [6, 11] },
].map((w) => {
  const det = w.e1[0] * w.e2[1] - w.e1[1] * w.e2[0];
  return { o: w.o, i00: w.e2[1] / det, i01: -w.e2[0] / det, i10: -w.e1[1] / det, i11: w.e1[0] / det };
});

const soft = (e0, e1, x) => {
  const k = clamp((x - e0) / (e1 - e0), 0, 1);
  return k * k * (3 - 2 * k);
};

function windowLight(x, z) {
  let sum = 0;
  for (const w of WINDOWS) {
    const px = x - w.o[0];
    const pz = z - w.o[1];
    const a = w.i00 * px + w.i01 * pz;
    const b = w.i10 * px + w.i11 * pz;
    if (a < -0.1 || a > 1.1 || b < -0.1 || b > 1.1) continue;
    const edge = soft(-0.06, 0.08, a) * soft(-0.06, 0.08, 1 - a) * soft(-0.05, 0.08, b) * soft(-0.05, 0.08, 1 - b);
    const mull = soft(0.015, 0.05, Math.abs(a - 0.5)) * soft(0.015, 0.05, Math.abs(b - 0.5));
    sum += edge * (0.35 + 0.65 * mull);
  }
  return sum;
}

function rrSd(u, v, hw, hd, r) {
  const qx = (u < 0 ? -u : u) - hw + r;
  const qy = (v < 0 ? -v : v) - hd + r;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  const inner = qx > qy ? qx : qy;
  return Math.sqrt(ox * ox + oy * oy) + (inner < 0 ? inner : 0) - r;
}

const scratch = new Float64Array(4);

function bilinear(L, x, y, wgt) {
  const fx0 = x - 0.5;
  const fy0 = y - 0.5;
  let x0 = Math.floor(fx0);
  let y0 = Math.floor(fy0);
  const fx = fx0 - x0;
  const fy = fy0 - y0;
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  const mw = L.w - 1;
  const mh = L.h - 1;
  x0 = x0 < 0 ? 0 : x0 > mw ? mw : x0;
  x1 = x1 < 0 ? 0 : x1 > mw ? mw : x1;
  y0 = y0 < 0 ? 0 : y0 > mh ? mh : y0;
  y1 = y1 < 0 ? 0 : y1 > mh ? mh : y1;
  const d = L.d;
  const a = (y0 * L.w + x0) * 4;
  const b = (y0 * L.w + x1) * 4;
  const c = (y1 * L.w + x0) * 4;
  const e = (y1 * L.w + x1) * 4;
  const w00 = (1 - fx) * (1 - fy) * wgt;
  const w10 = fx * (1 - fy) * wgt;
  const w01 = (1 - fx) * fy * wgt;
  const w11 = fx * fy * wgt;
  scratch[0] += d[a] * w00 + d[b] * w10 + d[c] * w01 + d[e] * w11;
  scratch[1] += d[a + 1] * w00 + d[b + 1] * w10 + d[c + 1] * w01 + d[e + 1] * w11;
  scratch[2] += d[a + 2] * w00 + d[b + 2] * w10 + d[c + 2] * w01 + d[e + 2] * w11;
}

function sampleTex(levels, tu, tv, lod) {
  scratch[0] = 0;
  scratch[1] = 0;
  scratch[2] = 0;
  const top = levels.length - 1;
  const l = lod < 0 ? 0 : lod > top ? top : lod;
  const l0 = l | 0;
  const f = l - l0;
  const k0 = 1 / (1 << l0);
  bilinear(levels[l0], tu * k0, tv * k0, 1 - f);
  if (f > 0.001 && l0 < top) bilinear(levels[l0 + 1], tu * k0 * 0.5, tv * k0 * 0.5, f);
}

function shadeGround(out, W, H, view, S) {
  const { eye, F, R, U, focal } = view;
  const ex = eye[0];
  const ey = eye[1];
  const ez = eye[2];
  const inv = 1 / focal;
  const panes = S.panes;
  const nP = panes.length;
  const hw = MAT.w / 2;
  const hd = MAT.d / 2;
  const paper = RGB.paper;
  const dotC = RGB.dot;
  const haze = RGB.haze;
  const litK = S.litK;
  const dotAvg = (Math.PI * 0.085 * 0.085) / (DOT_PITCH * DOT_PITCH);
  const rings = S.rings;
  const dots = S.dots;
  const grid = S.dotGrid;
  // 图层模式：只画浮窗顶面、别处透明，给悬在半空的标题卡单独做一层，好按深度压住后面的立体物。
  const layer = S.layer === true;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const vy = (H * 0.5 - (y + 0.5)) * inv;
    const bx = F[0] + U[0] * vy;
    const by = F[1] + U[1] * vy;
    const bz = F[2] + U[2] * vy;
    for (let x = 0; x < W; x++, o += 4) {
      const vx = (x + 0.5 - W * 0.5) * inv;
      const dx = bx + R[0] * vx;
      const dy = by + R[1] * vx;
      const dz = bz + R[2] * vx;
      const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (dy > -1e-4) {
        if (layer) {
          out[o + 3] = 0;
          continue;
        }
        const k = clamp(0.5 + (dy / len) * 2, 0, 1);
        out[o] = haze[0] * (1 - 0.04 * k);
        out[o + 1] = haze[1] * (1 - 0.03 * k);
        out[o + 2] = haze[2] * (1 + 0.01 * k);
        out[o + 3] = 255;
        continue;
      }
      const cosI = -dy / len;
      const fpk = inv / Math.sqrt(cosI);

      // 1) 浮窗顶面
      let hit = -1;
      let hitT = 1e30;
      let cov = 0;
      let hu = 0;
      let hv = 0;
      let hsd = 0;
      for (let k = 0; k < nP; k++) {
        const P = panes[k];
        const t = (P.top - ey) / dy;
        if (t <= 0.3 || t >= hitT) continue;
        const px = ex + t * dx - P.x;
        const pz = ez + t * dz - P.z;
        const u = px * P.c - pz * P.s;
        const v = px * P.s + pz * P.c;
        const fp = t * fpk;
        if (u > P.hw + fp || u < -P.hw - fp || v > P.hd + fp || v < -P.hd - fp) continue;
        const sd = rrSd(u, v, P.hw, P.hd, P.r);
        const c = 0.5 - sd / fp;
        if (c <= 0) continue;
        hit = k;
        hitT = t;
        cov = c > 1 ? 1 : c;
        hu = u;
        hv = v;
        hsd = sd;
      }

      let r = 0;
      let g = 0;
      let b = 0;
      if (layer && cov <= 0) {
        out[o + 3] = 0;
        continue;
      }
      if (!layer && cov < 1) {
        // 2) 纸垫或桌面
        const tm = (MAT.top - ey) / dy;
        const mx = ex + tm * dx;
        const mz = ez + tm * dz;
        const fpm = tm * fpk;
        const sdm = rrSd(mx, mz, hw, hd, MAT.r);
        let mc = 0.5 - sdm / fpm;
        mc = mc < 0 ? 0 : mc > 1 ? 1 : mc;
        let ar = 0;
        let ag = 0;
        let ab = 0;
        if (mc > 0) {
          // 点阵
          const gx = (mx + hw) / DOT_PITCH;
          const gz = (mz + hd) / DOT_PITCH;
          const fx = gx - Math.floor(gx) - 0.5;
          const fz = gz - Math.floor(gz) - 0.5;
          const dd = Math.sqrt(fx * fx + fz * fz) * DOT_PITCH;
          let dc = 0.5 + (0.085 - dd) / fpm;
          dc = dc < 0 ? 0 : dc > 1 ? 1 : dc;
          const far = soft(0.25 * DOT_PITCH, 0.7 * DOT_PITCH, fpm);
          dc = dc + (dotAvg - dc) * far;
          let pr = paper[0] + (dotC[0] - paper[0]) * dc;
          let pg = paper[1] + (dotC[1] - paper[1]) * dc;
          let pb = paper[2] + (dotC[2] - paper[2]) * dc;
          // 航线点
          const cx = Math.floor((mx - grid.x0) / grid.cell);
          const cz = Math.floor((mz - grid.z0) / grid.cell);
          if (cx >= 0 && cz >= 0 && cx < grid.nx && cz < grid.nz) {
            const bucket = grid.cells[cz * grid.nx + cx];
            if (bucket) {
              for (let q = 0; q < bucket.length; q++) {
                const D = dots[bucket[q]];
                if (D.rad <= 0) continue;
                const ddx = mx - D.x;
                const ddz = mz - D.z;
                const dist = Math.sqrt(ddx * ddx + ddz * ddz);
                let c = 0.5 + (D.rad - dist) / fpm;
                if (c <= 0) continue;
                c = c > 1 ? 1 : c;
                // 点下沿压一道暗边，读成有厚度的圆片
                const rim = dist > D.rad * 0.72 && ddz > 0 ? 0.82 : 1;
                pr += (D.rgb[0] * rim - pr) * c;
                pg += (D.rgb[1] * rim - pg) * c;
                pb += (D.rgb[2] * rim - pb) * c;
              }
            }
          }
          ar = pr;
          ag = pg;
          ab = pb;
        }
        if (mc < 1) {
          const td = -ey / dy;
          const qx = ex + td * dx;
          const qz = ez + td * dz;
          const fpd = td * fpk;
          const xx = qx + 1000;
          const plank = Math.floor(xx / 13.5);
          const fxp = xx - plank * 13.5;
          const tint = 0.9 + 0.14 * hash1d(plank, 17);
          const gk = 0.08 * (1 - soft(0.08, 0.45, fpd));
          const grain = 0.5 + 0.5 * Math.sin(qx * 3.1 + 2.2 * Math.sin(qz * 0.045 + plank * 1.7) + plank * 5.0);
          const edgeD = fxp < 13.5 - fxp ? fxp : 13.5 - fxp;
          let seam = 0.5 + (0.05 - edgeD) / fpd;
          seam = seam < 0 ? 0 : seam > 1 ? 1 : seam;
          const ao = 1 - 0.22 * Math.exp(-(sdm > 0 ? sdm : 0) / 0.5);
          const kk = tint * (1 - gk * grain) * ao;
          let wr = RGB.oak[0] * kk;
          let wg = RGB.oak[1] * kk;
          let wb = RGB.oak[2] * kk;
          wr += (RGB.seam[0] - wr) * seam * 0.6;
          wg += (RGB.seam[1] - wg) * seam * 0.6;
          wb += (RGB.seam[2] - wb) * seam * 0.6;
          ar = wr + (ar - wr) * mc;
          ag = wg + (ag - wg) * mc;
          ab = wb + (ab - wb) * mc;
        }
        // 光：冷天光 + 暖太阳（被影子挡掉）+ 窗光
        const sh = maskAt(S.mask0, mx, mz) * 0.92;
        const sun = 1 - sh;
        const win = windowLight(mx, mz) * sun;
        ar *= SKY[0] + SUN[0] * litK * sun + WINDOW_TINT[0] * win;
        ag *= SKY[1] + SUN[1] * litK * sun + WINDOW_TINT[1] * win;
        ab *= SKY[2] + SUN[2] * litK * sun + WINDOW_TINT[2] * win;
        // 冲击环（落在纸垫上的）
        for (let q = 0; q < rings.length; q++) {
          const Rg = rings[q];
          if (Rg.onPane) continue;
          const dd = Math.abs(Math.sqrt((mx - Rg.x) * (mx - Rg.x) + (mz - Rg.z) * (mz - Rg.z)) - Rg.r);
          let c = 0.5 + (Rg.w * 0.5 - dd) / fpm;
          if (c <= 0) continue;
          c = (c > 1 ? 1 : c) * Rg.a;
          ar += (S.accentLit[0] - ar) * c;
          ag += (S.accentLit[1] - ag) * c;
          ab += (S.accentLit[2] - ab) * c;
        }
        const dist = tm * len;
        const fog = 1 - Math.exp(-(dist > S.fogNear ? dist - S.fogNear : 0) / S.fogFar);
        ar += (haze[0] - ar) * fog;
        ag += (haze[1] - ag) * fog;
        ab += (haze[2] - ab) * fog;
        r = ar;
        g = ag;
        b = ab;
      }
      if (cov > 0) {
        const P = panes[hit];
        const fp = hitT * fpk;
        const lod = Math.log2(Math.max(1e-6, fp * PPC));
        sampleTex(P.tex, (hu + P.hw) * PPC, (hv + P.hd) * PPC, lod);
        let cr = scratch[0];
        let cg = scratch[1];
        let cb = scratch[2];
        if (hsd > -0.09) {
          // 纸边的一道倒角亮线
          cr += (255 - cr) * 0.35;
          cg += (255 - cg) * 0.35;
          cb += (255 - cb) * 0.35;
        }
        const wx = ex + hitT * dx;
        const wz = ez + hitT * dz;
        const sh = maskAt(S.mask1, wx, wz) * 0.92;
        const sun = 1 - sh;
        const win = windowLight(wx, wz) * sun;
        cr *= SKY[0] + SUN[0] * litK * sun + WINDOW_TINT[0] * win;
        cg *= SKY[1] + SUN[1] * litK * sun + WINDOW_TINT[1] * win;
        cb *= SKY[2] + SUN[2] * litK * sun + WINDOW_TINT[2] * win;
        for (let q = 0; q < rings.length; q++) {
          const Rg = rings[q];
          if (!Rg.onPane) continue;
          const dd = Math.abs(Math.sqrt((wx - Rg.x) * (wx - Rg.x) + (wz - Rg.z) * (wz - Rg.z)) - Rg.r);
          let c = 0.5 + (Rg.w * 0.5 - dd) / fp;
          if (c <= 0) continue;
          c = (c > 1 ? 1 : c) * Rg.a;
          cr += (S.accentLit[0] - cr) * c;
          cg += (S.accentLit[1] - cg) * c;
          cb += (S.accentLit[2] - cb) * c;
        }
        const dist = hitT * len;
        const fog = 1 - Math.exp(-(dist > S.fogNear ? dist - S.fogNear : 0) / S.fogFar);
        cr += (haze[0] - cr) * fog;
        cg += (haze[1] - cg) * fog;
        cb += (haze[2] - cb) * fog;
        if (layer) {
          out[o] = cr;
          out[o + 1] = cg;
          out[o + 2] = cb;
          out[o + 3] = cov * 255;
          continue;
        }
        r += (cr - r) * cov;
        g += (cg - g) * cov;
        b += (cb - b) * cov;
      }
      out[o] = r;
      out[o + 1] = g;
      out[o + 2] = b;
      out[o + 3] = 255;
    }
  }
}

// ---------- Canvas2D 立体部分 ----------
function drawFaces(g, view, faces, s, opt = {}) {
  const e = view.eye;
  for (const f of faces) {
    const p0 = f.pts[0];
    if ((e[0] - p0[0]) * f.n[0] + (e[1] - p0[1]) * f.n[1] + (e[2] - p0[2]) * f.n[2] <= 1e-6) continue;
    const q = f.pts.map(view.project);
    if (q.some((z) => !z)) continue;
    const col = lit(f.rgb ?? opt.rgb, faceLight(f.n, s));
    g.beginPath();
    g.moveTo(q[0].x, q[0].y);
    for (let i = 1; i < q.length; i++) g.lineTo(q[i].x, q[i].y);
    g.closePath();
    g.fillStyle = css(col);
    g.fill();
    if (opt.bevel) {
      const up = f.n[1] > 0.45;
      g.strokeStyle = up ? css(col.map((v) => v + (255 - v) * 0.35), 0.9) : css(col.map((v) => v * 0.72), 0.8);
      g.lineWidth = opt.bevel;
      g.stroke();
    } else {
      g.strokeStyle = css(col);
      g.lineWidth = 0.6;
      g.stroke();
    }
  }
}

function paneOutline(p, n = 5) {
  const pts = [];
  const hw = p.w / 2;
  const hd = p.d / 2;
  const r = p.r;
  const corners = [[hw - r, -hd + r, -Math.PI / 2], [hw - r, hd - r, 0], [-hw + r, hd - r, Math.PI / 2], [-hw + r, -hd + r, Math.PI]];
  for (const [cu, cv, a0] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = a0 + (i / n) * (Math.PI / 2);
      pts.push([cu + Math.cos(a) * r, cv + Math.sin(a) * r]);
    }
  }
  return pts;
}

function paneWallItem(view, p, top, s) {
  const outline = paneOutline(p);
  const bot = top - SLAB;
  const W = outline.map(([u, v]) => {
    const [x, z] = paneToWorld(p, u, v);
    return [x, z];
  });
  let depth = Infinity;
  for (const [x, z] of W) {
    const q = view.project([x, top, z]);
    if (q) depth = Math.min(depth, q.depth);
  }
  return {
    depth,
    draw(g) {
      const e = view.eye;
      for (let i = 0; i < W.length; i++) {
        const a = W[i];
        const b = W[(i + 1) % W.length];
        const mx = (a[0] + b[0]) / 2;
        const mz = (a[1] + b[1]) / 2;
        let nx = b[1] - a[1];
        let nz = -(b[0] - a[0]);
        if (nx * (mx - p.x) + nz * (mz - p.z) < 0) {
          nx = -nx;
          nz = -nz;
        }
        const l = Math.hypot(nx, nz) || 1;
        nx /= l;
        nz /= l;
        if (nx * (e[0] - mx) + nz * (e[2] - mz) <= 0) continue;
        const q = [[a[0], top, a[1]], [b[0], top, b[1]], [b[0], bot, b[1]], [a[0], bot, a[1]]].map(view.project);
        if (q.some((z) => !z)) continue;
        const col = lit(RGB.edge, faceLight([nx, 0, nz], s), 0.97);
        g.beginPath();
        g.moveTo(q[0].x, q[0].y);
        g.lineTo(q[1].x, q[1].y);
        g.lineTo(q[2].x, q[2].y);
        g.lineTo(q[3].x, q[3].y);
        g.closePath();
        g.fillStyle = css(col);
        g.fill();
        g.strokeStyle = css(col);
        g.lineWidth = 0.7;
        g.stroke();
        g.beginPath();
        g.moveTo(q[0].x, q[0].y);
        g.lineTo(q[1].x, q[1].y);
        g.strokeStyle = 'rgba(255,255,255,0.85)';
        g.lineWidth = 1;
        g.stroke();
      }
    },
  };
}

function boxItems(view, boxes, s, items) {
  for (const b of boxes) {
    const q = view.project(b.c);
    if (!q) continue;
    const px = (CELL * view.focal) / q.depth;
    const bevel = clamp(px * 0.09, 0.45, 2.4);
    items.push({ depth: q.depth, draw: (g) => drawFaces(g, view, boxFaces(b).map((f) => ({ ...f, rgb: b.rgb })), s, { bevel: b.bevel ? bevel : 0 }) });
  }
}

function paneLocalBox(p, top, u0, u1, v0, v1, h) {
  const uc = (u0 + u1) / 2;
  const vc = (v0 + v1) / 2;
  const [x, z] = paneToWorld(p, uc, vc);
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  return {
    c: [x, top + h / 2, z],
    hx: [((u1 - u0) / 2) * c, 0, (-(u1 - u0) / 2) * s],
    hy: [0, h / 2, 0],
    hz: [((v1 - v0) / 2) * s, 0, ((v1 - v0) / 2) * c],
  };
}

function barBoxes(st, top) {
  const p = PANES[1];
  const out = [];
  st.print.bars.forEach((bar, i) => {
    if (bar.len <= 0.02 || bar.lift <= 0.005) return;
    const slot = BAR_SLOTS[i];
    const u0 = slot.x - p.w / 2;
    const v1 = slot.base - p.d / 2;
    const b = paneLocalBox(p, top, u0, u0 + slot.w, v1 - bar.len, v1, bar.lift);
    b.rgb = i === BAR_SLOTS.length - 1 ? RGB.accent : RGB.seafoam;
    b.bevel = true;
    out.push(b);
  });
  return out;
}

function drawPill(g, view, anchor, pill, H) {
  const q = view.project(anchor);
  if (!q) return;
  const k = (H / 720) * pill.s;
  const h = 40 * k;
  g.save();
  g.translate(q.x, q.y);
  g.font = `700 ${Math.round(22 * k)}px ${SANS}`;
  const tw = g.measureText(pill.word).width;
  const w = h * 0.18 + h * 0.78 + 10 * k + tw + h * 0.42;
  g.beginPath();
  g.roundRect(-w / 2, -h / 2, w, h, h / 2);
  g.fillStyle = HEX.accent;
  g.fill();
  const cx = -w / 2 + h * 0.18 + h * 0.39;
  g.beginPath();
  g.arc(cx, 0, h * 0.34, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.fillStyle = HEX.ink;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `500 ${Math.round(22 * k)}px ${LATIN}`;
  g.fillText(pill.digit, cx, 1 * k);
  g.fillStyle = '#ffffff';
  g.textAlign = 'left';
  g.font = `700 ${Math.round(22 * k)}px ${SANS}`;
  g.fillText(pill.word, cx + h * 0.39 + 10 * k, 1 * k);
  g.restore();
}

function drawMarks(g, view, at, amt, H) {
  const q = view.project(at);
  if (!q || amt <= 0) return;
  const k = H / 720;
  g.save();
  g.strokeStyle = css(RGB.ink, 0.75 * amt);
  g.lineCap = 'round';
  g.lineWidth = 2.6 * k;
  for (const side of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const r = (26 + i * 13) * k * (0.85 + 0.15 * amt);
      g.beginPath();
      g.arc(q.x, q.y, r, side < 0 ? Math.PI - 0.5 : -0.5, side < 0 ? Math.PI + 0.5 : 0.5);
      g.stroke();
    }
  }
  g.restore();
}

function drawNeedle(g, view, n, s) {
  const pts = [[0.0, n.r], [0.22, 0], [0, -n.r], [-0.22, 0]].map(([a, b]) => [n.x + a, n.y, n.z + b]).map(view.project);
  if (pts.some((p) => !p)) return;
  g.beginPath();
  g.moveTo(pts[0].x, pts[0].y);
  g.lineTo(pts[1].x, pts[1].y);
  g.lineTo(pts[3].x, pts[3].y);
  g.closePath();
  g.fillStyle = css(lit(RGB.accent, faceLight([0, 1, 0], s)));
  g.fill();
  g.beginPath();
  g.moveTo(pts[2].x, pts[2].y);
  g.lineTo(pts[1].x, pts[1].y);
  g.lineTo(pts[3].x, pts[3].y);
  g.closePath();
  g.fillStyle = css(lit(RGB.ink, faceLight([0, 1, 0], s)));
  g.fill();
}

function makeDotGrid(dots) {
  const cell = 1.4;
  const x0 = -48;
  const z0 = -32;
  const nx = 72;
  const nz = 48;
  const cells = new Array(nx * nz).fill(null);
  dots.forEach((d, i) => {
    if (d.rad <= 0) return;
    for (let a = Math.floor((d.x - d.rad - x0) / cell); a <= Math.floor((d.x + d.rad - x0) / cell); a++) {
      for (let b = Math.floor((d.z - d.rad - z0) / cell); b <= Math.floor((d.z + d.rad - z0) / cell); b++) {
        if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
        const k = b * nx + a;
        (cells[k] ??= []).push(i);
      }
    }
  });
  return { cell, x0, z0, nx, nz, cells };
}

function routeDotsNow(st) {
  const glow = st.route.glow;
  return ROUTE_DOTS.map((d) => {
    const reveal = d.leg === 0 ? st.route.ab : st.route.bc;
    let rad = 0.3 * clamp((reveal - d.k) * 10, 0, 1);
    let rgb = RGB.accent;
    if (glow >= 0) {
      const b = Math.exp(-(((d.s - glow) / 0.08) ** 2));
      rad *= 1 + 0.3 * b;
      rgb = RGB.accent.map((v) => v + (255 - v) * 0.55 * b);
    }
    return { x: d.x, z: d.z, rad, rgb };
  });
}

/** 后期：横甩方向拖影 → 轻暖 → 对比与饱和 → 浅暗角（贴近时略重）。 */
export function gradeFrame(rgba, w, h, opt) {
  const { warm = 0.5, smear = [0, 0], closeness = 0 } = opt ?? {};
  const k = h / 720;
  const sx = smear[0] * k;
  const sy = smear[1] * k;
  const slen = Math.hypot(sx, sy);
  let src = rgba;
  if (slen > 0.35) {
    const taps = Math.min(9, Math.ceil(slen) + 1);
    const tmp = new Uint8ClampedArray(rgba.length);
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let t = 0; t < taps; t++) {
          const f = taps === 1 ? 0 : t / (taps - 1) - 0.5;
          const xx = clamp(Math.round(x + sx * f), 0, w - 1);
          const yy = clamp(Math.round(y + sy * f), 0, h - 1);
          const j = (yy * w + xx) * 4;
          r += rgba[j];
          g += rgba[j + 1];
          b += rgba[j + 2];
        }
        tmp[i] = r / taps;
        tmp[i + 1] = g / taps;
        tmp[i + 2] = b / taps;
        tmp[i + 3] = rgba[i + 3];
      }
    }
    src = tmp;
  }
  const out = new Uint8ClampedArray(rgba.length);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const inv = 1 / (cx * cx + cy * cy || 1);
  const vig = 0.1 + 0.06 * closeness;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let r = src[i] / 255;
      let g = src[i + 1] / 255;
      let b = src[i + 2] / 255;
      r *= 1 + 0.035 * warm;
      g *= 1 + 0.008 * warm;
      b *= 1 - 0.045 * warm;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * 1.08;
      g = l + (g - l) * 1.08;
      b = l + (b - l) * 1.08;
      const dx = x - cx;
      const dy = y - cy;
      const v = 1 - vig * (dx * dx + dy * dy) * inv;
      const curve = (c) => {
        const q = clamp(c, 0, 1);
        return (q + 0.12 * (q * q * (3 - 2 * q) - q)) * v;
      };
      out[i] = Math.round(clamp(curve(r), 0, 1) * 255);
      out[i + 1] = Math.round(clamp(curve(g), 0, 1) * 255);
      out[i + 2] = Math.round(clamp(curve(b), 0, 1) * 255);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

const PRINTERS = { nav: printNav, range: printRange, alarm: printAlarm, title: printTitle };

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let B = null;
  let bufKey = '';
  const texCache = new Map();

  const ensure = (ref, W, H) => {
    const key = `${W}x${H}`;
    if (B && bufKey === key) return B;
    const mk = (w, h, read = false) => {
      const canvas = makeCanvas(ref, w, h);
      return canvas ? { canvas, ctx: canvas.getContext('2d', read ? { willReadFrequently: true } : undefined) } : null;
    };
    B = {
      ground: mk(W, H),
      blur: mk(Math.ceil(W / 2), Math.ceil(H / 2)),
      frame: mk(W, H),
      far: mk(W, H),
      maskRaw: mk(MASK.w, MASK.h),
      maskBlur: mk(MASK.w, MASK.h, true),
      img: null,
    };
    B.lift = mk(W, H);
    if (B.ground) B.img = B.ground.ctx.createImageData(W, H);
    if (B.lift) B.liftImg = B.lift.ctx.createImageData(W, H);
    bufKey = key;
    return B;
  };

  const textureFor = (ref, p, st) => {
    const key = p.id === 'range' ? `range:${st.print.counter}` : p.id === 'alarm' ? `alarm:${st.print.banner}` : p.id;
    const hit = texCache.get(p.id);
    if (hit && hit.key === key) return hit.levels;
    const w = Math.round(p.w * PPC);
    const h = Math.round(p.d * PPC);
    const c = hit?.canvas ?? makeCanvas(ref, w, h);
    const g = c.getContext('2d', { willReadFrequently: true });
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    PRINTERS[p.id](g, p, st.print);
    const levels = buildMips(g.getImageData(0, 0, w, h));
    texCache.set(p.id, { key, levels, canvas: c });
    return levels;
  };

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState: st } = evaluate(ctx, resolved, frame, sub);
        return gradeFrame(rgba, w, h, {
          warm: st.params.warmGrade,
          smear: st.smear,
          closeness: clamp((42 - st.cam.dist) / 24, 0, 1),
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const buf = ensure(ctx2d, W, H);
        if (!buf.ground) return;
        const view = makeView(st.cam, W, H);
        const s = st.sun.dir;
        const litK = clamp(s[1] / SUN_FULL, 0, 1);

        // 几何
        const live = PANES.map((p, i) => ({ p, top: PANE_TOP + st.panes[i].lift }));
        if (st.title.on) live.push({ p: TITLE_PANE, top: PANE_TOP + st.title.lift });
        // 落桌前的标题卡悬得比别的立体物高：从地面那一遍拿出来，单独成层按深度排
        const airborne = st.title.on && st.title.lift > 1.2 ? live[live.length - 1] : null;
        const liftOf = (id) => st.panes.find((q) => q.id === id)?.lift ?? 0;
        const kunBoxes = spriteBoxes(KUN, { ...st.kun, tilt: 0 });
        const bellBoxes = spriteBoxes(BELL, {
          pos: [BELL_SPOT[0], BELL_SPOT[1] + liftOf('alarm'), BELL_SPOT[2]], yaw: -0.15, hinge: 1, e: 1, sq: 1, tilt: st.bell.tilt, blink: false,
        }, 1.05);
        const bars = barBoxes(st, PANE_TOP + liftOf('range'));

        // 软影
        const occ = [];
        for (const { p, top } of live) {
          const pts = [];
          for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            const [x, z] = paneToWorld(p, (u * p.w) / 2, (v * p.d) / 2);
            pts.push([x, top, z], [x, top - SLAB, z]);
          }
          occ.push({ pts, top, pane: p.id !== 'title' });
        }
        for (const b of [...kunBoxes, ...bellBoxes, ...bars]) {
          const pts = boxCorners(b);
          occ.push({ pts, top: Math.max(...pts.map((q) => q[1])) });
        }
        for (const it of PROPS) occ.push(...it.occ);
        const mask0 = buildMask(buf, occ, MAT.top, s, false);
        const mask1 = buildMask(buf, occ, PANE_TOP, s, true);

        // 逐像素地面
        const dots = routeDotsNow(st);
        const accentLit = lit(RGB.accent, [SKY[0] + SUN[0] * litK, SKY[1] + SUN[1] * litK, SKY[2] + SUN[2] * litK]);
        const scene = {
          litK,
          mask0,
          mask1,
          dots,
          dotGrid: makeDotGrid(dots),
          rings: st.rings.map((r) => ({ ...r, onPane: r.y > MAT.top + 0.1 })),
          accentLit,
          fogNear: st.cam.dist * 1.15 + 12,
          fogFar: 230,
          panes: live.filter((q) => q !== airborne).map(({ p, top }) => ({
            x: p.x, z: p.z, c: Math.cos(p.yaw), s: Math.sin(p.yaw), hw: p.w / 2, hd: p.d / 2, r: p.r, top,
            tex: textureFor(ctx2d, p, st),
          })),
        };
        shadeGround(buf.img.data, W, H, view, scene);
        let liftItem = null;
        if (airborne) {
          const { p, top } = airborne;
          shadeGround(buf.liftImg.data, W, H, view, {
            ...scene,
            layer: true,
            panes: [{ x: p.x, z: p.z, c: Math.cos(p.yaw), s: Math.sin(p.yaw), hw: p.w / 2, hd: p.d / 2, r: p.r, top, tex: textureFor(ctx2d, p, st) }],
          });
          buf.lift.ctx.putImageData(buf.liftImg, 0, 0);
          const wall = paneWallItem(view, p, top, s);
          liftItem = { depth: wall.depth - 1e-3, draw: (g) => g.drawImage(buf.lift.canvas, 0, 0) };
        }
        buf.ground.ctx.putImageData(buf.img, 0, 0);

        // 景深：只糊焦点以后的部分；水平面上一整行的视深相同，按行混合
        const fc = buf.frame.ctx;
        fc.setTransform(1, 0, 0, 1, 0, 0);
        fc.globalAlpha = 1;
        fc.filter = 'none';
        fc.drawImage(buf.ground.canvas, 0, 0);
        const dof = st.params.dofScale;
        if (dof > 0) {
          const bc = buf.blur.ctx;
          const bw = buf.blur.canvas.width;
          const bh = buf.blur.canvas.height;
          bc.setTransform(1, 0, 0, 1, 0, 0);
          bc.filter = `blur(${(1.7 * Math.min(1.4, dof)).toFixed(2)}px)`;
          bc.drawImage(buf.ground.canvas, 0, 0, bw, bh);
          bc.filter = 'none';
          const band = 6;
          for (let y0 = 0; y0 < H; y0 += band) {
            const vy = (H * 0.5 - (y0 + band / 2)) / view.focal;
            const dyc = view.F[1] + view.U[1] * vy;
            const depth = dyc < -1e-4 ? (MAT.top - view.eye[1]) / dyc : 1e6;
            const wgt = clamp(dof * 1.7 * Math.max(0, (depth - st.cam.focus) / depth), 0, 1);
            if (wgt < 0.03) continue;
            fc.globalAlpha = wgt;
            const hh = Math.min(band, H - y0);
            fc.drawImage(buf.blur.canvas, 0, y0 / 2, bw, hh / 2, 0, y0, W, hh);
          }
          fc.globalAlpha = 1;
        }

        // 立体部分按深度从远到近
        const items = [];
        for (const { p, top } of live) items.push(paneWallItem(view, p, top, s));
        if (liftItem) items.push(liftItem);
        boxItems(view, kunBoxes, s, items);
        boxItems(view, bellBoxes, s, items);
        boxItems(view, bars, s, items);
        for (const it of PROPS) {
          const q = view.project(it.center);
          if (!q) continue;
          items.push({
            depth: q.depth,
            draw: (g) => {
              for (const part of it.parts) drawFaces(g, view, part.faces, s);
              if (it.needle) drawNeedle(g, view, it.needle, s);
            },
          });
        }
        items.sort((a, b) => b.depth - a.depth);
        const farLimit = dof > 0 ? st.cam.focus * (1 + 0.9 / Math.max(0.2, dof)) : Infinity;
        const farItems = items.filter((it) => it.depth > farLimit);
        if (farItems.length) {
          const g = buf.far.ctx;
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.clearRect(0, 0, W, H);
          for (const it of farItems) it.draw(g);
          fc.filter = `blur(${(1.6 * Math.min(1.4, dof)).toFixed(2)}px)`;
          fc.drawImage(buf.far.canvas, 0, 0);
          fc.filter = 'none';
        }
        for (const it of items) if (it.depth <= farLimit) it.draw(fc);

        // 面向镜头的步骤药丸与铃响短弧：不投影、不进景深
        for (const pill of st.pills) {
          const p = PANES.find((q) => q.id === pill.pane);
          const [x, z] = paneToWorld(p, -p.w / 2 + 1.8, -p.d / 2 + 0.9);
          drawPill(fc, view, [x, PANE_TOP + 2.8, z], pill, H);
        }
        drawMarks(fc, view, [BELL_SPOT[0], BELL_SPOT[1] + 1.1, BELL_SPOT[2]], st.marks, H);

        ctx2d.drawImage(buf.frame.canvas, 0, 0, W, H);
      },
    },
    dispose() {
      B = null;
      texCache.clear();
    },
  };
}
