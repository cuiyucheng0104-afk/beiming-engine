// 来源：本文件参考 肖雄 sy-style-100 固定快照里 09-collage 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/09-collage/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 撕边剪贴：合成侧。浏览器页面里只用 Canvas 2D：首帧把台面、每张纸、邮戳、朱印和黄昏树影各烘成离屏画布，
// 之后每张定格按贴的先后「压接触影 → 压落影 → 贴纸」，再画蜡笔线、印章和窗光；同一张定格只画一次，其余帧复用。
// object.process 是逐像素后期（曝光微闪、分调、暗角、锁在定格上的颗粒），也能单独套在任何画面上。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, fbm2d, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { BOARD, DESIGN, MARKS, SCRAPS, evaluate, lightAt, shadowOf } from './evaluate.mjs';

/** 只用仓库 fonts/ 的三套子集；屏上每一个字都从 TEXT 里取，自测逐字查覆盖。 */
export const FONT = Object.freeze({ brush: 'MaShanZheng', sans: 'NotoSansSC', num: 'Barlow' });
export const TEXT = Object.freeze({
  chipBei: '北',
  chipMing: '冥',
  chipYuan: '远',
  chipHang: '航',
  ticketHead: '远洋 · 航距',
  ticketBig: '1200 km',
  ticketStub: '12:14',
  ticketDate: '2026·12·14',
  photoDate: '2026 12 14',
  stampValue: '12',
  postmarkDay: '12·14',
  postmarkYear: '2026',
  seal: '北冥',
  depths: Object.freeze(['12', '38', '56', '84', '120', '210', '300', '45', '60']),
});
/** 每套字体实际要用到的字（自测拿它对字体子集的字表）。 */
export const SCREEN_TEXT = Object.freeze({
  [FONT.brush]: TEXT.chipBei + TEXT.chipMing + TEXT.seal,
  [FONT.sans]: TEXT.chipYuan + TEXT.chipHang + TEXT.ticketHead,
  [FONT.num]: TEXT.ticketBig + TEXT.ticketStub + TEXT.ticketDate + TEXT.photoDate + TEXT.stampValue
    + TEXT.postmarkDay + TEXT.postmarkYear + TEXT.depths.join(''),
});
const font = (weight, px, family) => `${weight} ${px}px "${family}"`;

/** 精灵分辨率：每设计像素 1.25 个精灵像素，推镜到 1.085 倍仍然清楚。 */
const RES = 1.25;
const BOARD_RES = 1.1;
const SHADE = 'rgb(44, 27, 13)';
const WHITE_CORE = '#f4f0e5';
const NEWS = '#e7dfca';
const NEWS_INK = '#201c18';
const SEA_DEEP = '#22408f';
const SEA_TEAL = '#2a8a87';
const SUN = '#ec6a2d';
const RISO_BLUE = '#2a5fb8';
const RISO_ORANGE = '#ff6a3d';
const PENCIL_RED = '#dd3a2a';
const POST_INK = '#2b3f8f';
const SEAL_RED = '#c21f24';
/** 黄昏树影覆盖的范围（设计像素），比台面宽，留出往右滑的余量。 */
const GOBO = Object.freeze({ x: -420, y: -80, w: 1800, h: 880 });

// ---------------------------------------------------------------- 纯几何（Node 里可测）

/**
 * 一张矩形纸的轮廓。sides 依次是上、右、下、左：t = 手撕，c = 剪刀剪。
 * 手撕边有粗细两级起伏（swell 再叠一道长波，用来撕出浪头），并往里缩一条宽窄不匀的白芯带（inner 是印刷层边界）；
 * 剪刀边是直线，长边中间留一两个小折点。hairs 是撕边上冒纤维的位置与外法线。
 */
export function tornOutline(w, h, { sides = 'tttt', amp = 5, band = 6, seed = 1, corner = 2, swell = 0, swellPeriod = 120 } = {}) {
  const rng = makeRng(`scrap-edge/${seed}`);
  const cn = [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y]) => [x + rng.range(-corner, corner), y + rng.range(-corner, corner)]);
  const outer = [];
  const inner = [];
  const hairs = [];
  for (let s = 0; s < 4; s++) {
    const [x0, y0] = cn[s];
    const [x1, y1] = cn[(s + 1) % 4];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const tx = (x1 - x0) / len;
    const ty = (y1 - y0) / len;
    const nx = ty;
    const ny = -tx;
    if (sides[s] !== 't') {
      outer.push([x0, y0]);
      inner.push([x0, y0]);
      const snips = len > 200 ? 2 : 1;
      for (let k = 1; k <= snips; k++) {
        const u = k / (snips + 1) + rng.range(-0.05, 0.05);
        const off = rng.range(-0.8, 0.8);
        const pt = [x0 + tx * len * u + nx * off, y0 + ty * len * u + ny * off];
        outer.push(pt);
        inner.push(pt);
      }
      continue;
    }
    const n = Math.max(6, Math.round(len / 2.4));
    const phase = rng.range(0, TAU);
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const along = u * len;
      const ease = Math.sin(Math.PI * u) ** 0.35;
      const coarse = valueNoise2d(along / 46, s * 17 + 3.1, seed) - 0.5;
      const fine = valueNoise2d(along / 9, s * 29 + 7, seed + 5) - 0.5;
      const wave = swell * Math.sin(phase + (along / swellPeriod) * TAU);
      const d = ease * (amp * (coarse * 1.5 + fine * 0.6) + wave) + rng.range(-0.08, 0.08) * amp;
      const bx = x0 + tx * along + nx * d;
      const by = y0 + ty * along + ny * d;
      outer.push([bx, by]);
      const bw = band * ease * clamp(0.3 + 1.1 * (valueNoise2d(along / 23, s * 41 + 3, seed + 9) - 0.2), 0, 1);
      inner.push([bx - nx * bw, by - ny * bw]);
      if (rng.next() < 0.5) hairs.push([bx, by, nx, ny]);
    }
  }
  return { outer, inner, hairs };
}

/** 圆角矩形（剪刀剪的明信片、船票）。 */
function roundedRect(w, h, r, steps = 5) {
  const pts = [];
  const corners = [[w - r, r, -Math.PI / 2], [w - r, h - r, 0], [r, h - r, Math.PI / 2], [r, r, Math.PI]];
  for (const [cx, cy, a0] of corners) {
    for (let k = 0; k <= steps; k++) {
      const a = a0 + (k / steps) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  return pts;
}

/** 邮票齿孔边：沿某几条边每隔 pitch 咬一个半圆缺口。edges 依次是上、右、下、左是否打孔。 */
export function perforatedOutline(w, h, { pitch = 11, r = 4.2, edges = [true, true, true, true] } = {}) {
  const pts = [];
  const cn = [[0, 0], [w, 0], [w, h], [0, h]];
  for (let s = 0; s < 4; s++) {
    const [x0, y0] = cn[s];
    const [x1, y1] = cn[(s + 1) % 4];
    const len = Math.hypot(x1 - x0, y1 - y0);
    const tx = (x1 - x0) / len;
    const ty = (y1 - y0) / len;
    pts.push([x0, y0]);
    if (!edges[s]) continue;
    const count = Math.floor((len - pitch) / pitch);
    const start = (len - count * pitch) / 2;
    for (let i = 0; i <= count; i++) {
      const c = start + i * pitch;
      // 缺口朝纸里咬：内法线 = (-ty, tx)
      for (let k = 0; k <= 6; k++) {
        const a = Math.PI - (k / 6) * Math.PI;
        const along = c + Math.cos(a) * r;
        const depth = Math.sin(a) * r;
        pts.push([x0 + tx * along - ty * depth, y0 + ty * along + tx * depth]);
      }
    }
  }
  return pts;
}

/** 鲲的外形（局部 0..1，头朝左），按顺时针排。 */
const KUN_SHAPE = Object.freeze([
  [0.0, 0.48], [0.03, 0.32], [0.11, 0.2], [0.3, 0.13], [0.5, 0.15], [0.61, 0.15], [0.65, 0.1], [0.69, 0.19],
  [0.83, 0.33], [0.9, 0.3], [0.96, 0.17], [1.0, 0.21], [0.96, 0.37], [1.0, 0.52], [0.95, 0.55], [0.89, 0.44],
  [0.82, 0.45], [0.66, 0.58], [0.5, 0.67], [0.45, 0.7], [0.5, 0.95], [0.43, 0.97], [0.34, 0.74],
  [0.17, 0.72], [0.05, 0.62],
]);

/** 闭合 Catmull-Rom 加密。 */
function smoothClosed(pts, per = 8) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

/** 鲲剪报：body 是印出来的鲲，cut 是剪刀沿鲲外留白剪下的多边形（每隔几个点一刀直线）。 */
export function kunCutout(w, h, { margin = 7, seed = 26 } = {}) {
  const pad = margin + 3;
  const body = smoothClosed(KUN_SHAPE.map(([u, v]) => [pad + u * (w - 2 * pad), pad + v * (h - 2 * pad)]), 8);
  const rng = makeRng(`kun-cut/${seed}`);
  const n = body.length;
  const cut = [];
  for (let i = 0; i < n; i += 6) {
    const a = body[(i - 2 + n) % n];
    const b = body[(i + 2) % n];
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const l = Math.hypot(tx, ty) || 1;
    const off = margin + rng.range(-1.5, 1.5);
    cut.push([body[i][0] + (ty / l) * off, body[i][1] - (tx / l) * off]);
  }
  return { body, cut };
}

// ---------------------------------------------------------------- 画布工具（只在页面里跑）

function canvasMaker(ctx2d) {
  const doc = ctx2d?.canvas?.ownerDocument;
  return (w, h) => {
    const cw = Math.max(1, Math.ceil(w));
    const ch = Math.max(1, Math.ceil(h));
    if (doc && typeof doc.createElement === 'function') {
      const c = doc.createElement('canvas');
      c.width = cw;
      c.height = ch;
      return c;
    }
    if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(cw, ch);
    throw new Error(`${card.id}: renderCanvas needs a browser canvas`);
  };
}

function tracePolys(g, polys) {
  g.beginPath();
  for (const pts of polys) {
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.closePath();
  }
}

/** 纸面颜色斑（浆料不匀），亮暗各半。 */
function mottle(g, w, h, rng, count, alpha) {
  for (let i = 0; i < count; i++) {
    const x = rng.range(0, w);
    const y = rng.range(0, h);
    const r = rng.range(0.1, 0.45) * Math.max(w, h);
    const a = alpha * rng.range(0.4, 1.3);
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, rng.chance(0.5) ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
}

/** 纸纤维：短弯线，颜色从调色组里随机取。 */
function fibres(g, w, h, rng, count, colors, len = 8, width = 0.6) {
  g.lineCap = 'round';
  for (let i = 0; i < count; i++) {
    const x = rng.range(0, w);
    const y = rng.range(0, h);
    const a = rng.range(0, TAU);
    const l = rng.range(2, len);
    g.lineWidth = width * rng.range(0.5, 1.4);
    g.strokeStyle = rng.pick(colors);
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + rng.range(-1.5, 1.5), y + Math.sin(a) * l * 0.5 + rng.range(-1.5, 1.5), x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
}

function specks(g, w, h, rng, count, color, rMax = 0.8) {
  g.fillStyle = color;
  g.beginPath();
  for (let i = 0; i < count; i++) {
    const x = rng.range(0, w);
    const y = rng.range(0, h);
    const r = rng.range(0.25, rMax);
    g.moveTo(x + r, y);
    g.arc(x, y, r, 0, TAU);
  }
  g.fill();
}

/** 剪报上的灰色「假字」行：一段段长短不一的短条，读起来像排好的正文。 */
function greekRows(g, x, y, w, h, rowH, color, rng) {
  g.fillStyle = color;
  for (let yy = y; yy + rowH * 0.6 < y + h; yy += rowH) {
    let xx = x;
    const end = rng.chance(0.15) ? x + w * rng.range(0.3, 0.8) : x + w;
    while (xx < end) {
      const seg = Math.min(end - xx, rng.range(6, 26));
      g.fillRect(xx, yy, seg, rowH * 0.42);
      xx += seg + rng.range(2.5, 4.5);
    }
  }
}

/**
 * 网点印刷：把灰度底版按旋转网格采样，每格画一个面积正比于墨量的圆点。
 * plate 是同尺寸的离屏画布（白底黑墨），offset 用来做套色错版。
 */
function screenPrint(g, plate, x, y, w, h, { step = 3.4, angle = Math.PI / 4, ink = NEWS_INK, offset = [0, 0], gain = 1, seed = 1 } = {}) {
  const pw = plate.width;
  const ph = plate.height;
  const data = plate.getContext('2d').getImageData(0, 0, pw, ph).data;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const reach = Math.hypot(w, h) / 2 + step;
  g.fillStyle = ink;
  g.beginPath();
  let row = 0;
  for (let v = -reach; v <= reach; v += step, row++) {
    let col = 0;
    for (let u = -reach; u <= reach; u += step, col++) {
      const px = w / 2 + u * ca - v * sa;
      const py = h / 2 + u * sa + v * ca;
      if (px < -2 || py < -2 || px > w + 2 || py > h + 2) continue;
      const ix = clamp(Math.floor((px / w) * pw), 0, pw - 1);
      const iy = clamp(Math.floor((py / h) * ph), 0, ph - 1);
      const k = ((255 - data[(iy * pw + ix) * 4]) / 255) * gain;
      if (k < 0.03) continue;
      const r = step * 0.6 * Math.sqrt(Math.min(1.3, k)) * (0.9 + 0.2 * hash2d(col, row, seed));
      const cx = x + px + offset[0];
      const cy = y + py + offset[1];
      g.moveTo(cx + r, cy);
      g.arc(cx, cy, r, 0, TAU);
    }
  }
  g.fill();
}

/** 一块边长可整除的无缝纸纹起伏图：灰 128 不变，亮暗随纸纹朝窗（左上）还是背窗。 */
function bakeTooth(make, size = 192, seed = 7) {
  const c = make(size, size);
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  const tile = (x, y, cell, s) => {
    const period = size / cell;
    const fx = x / cell;
    const fy = y / cell;
    const xi = Math.floor(fx);
    const yi = Math.floor(fy);
    const xf = fx - xi;
    const yf = fy - yi;
    const sx = xf * xf * (3 - 2 * xf);
    const sy = yf * yf * (3 - 2 * yf);
    const at = (a, b) => hash2d(((a % period) + period) % period, ((b % period) + period) % period, s);
    return lerp(lerp(at(xi, yi), at(xi + 1, yi), sx), lerp(at(xi, yi + 1), at(xi + 1, yi + 1), sx), sy);
  };
  const height = (x, y) => tile(x, y, 4, seed) * 0.5 + tile(x, y, 2, seed + 1) * 0.35 + tile(x, y, 8, seed + 2) * 0.3;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const gx = height(x + 1, y) - height(x - 1, y);
      const gy = height(x, y + 1) - height(x, y - 1);
      // 光从左上来：朝左上的坡亮
      const v = clamp(128 + (-gx * 0.75 - gy * 0.66) * 260, 0, 255);
      const i = (y * size + x) * 4;
      img.data[i] = v;
      img.data[i + 1] = v;
      img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function overlayTooth(g, tooth, polys, w, h, amount) {
  if (amount <= 0) return;
  g.save();
  tracePolys(g, polys);
  g.clip();
  g.globalCompositeOperation = 'overlay';
  g.globalAlpha = amount;
  g.fillStyle = g.createPattern(tooth, 'repeat');
  g.fillRect(-20, -20, w + 40, h + 40);
  g.restore();
}

/** 印泥磨损：按噪声把墨的透明度打散，再随机挖几处没沾上墨的点。 */
function inkWear(canvas, seed, wear) {
  const g = canvas.getContext('2d');
  const img = g.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  const w = canvas.width;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const x = (i / 4) % w;
    const y = Math.floor(i / 4 / w);
    let k = 0.55 + 0.5 * valueNoise2d(x * 0.2, y * 0.2, seed) + 0.25 * valueNoise2d(x * 0.85, y * 0.85, seed + 3)
      - wear * Math.max(0, valueNoise2d(x * 0.05, y * 0.05, seed + 7) - 0.35) * 2;
    if (hash2d(x, y, seed + 11) < 0.035) k *= 0.3;
    d[i + 3] = d[i + 3] * clamp(k, 0, 1);
  }
  g.putImageData(img, 0, 0);
}

function jitterPoly(pts, amp, rng, step = 6) {
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const j = k === 0 ? 0 : amp;
      out.push([lerp(a[0], b[0], t) + rng.range(-j, j), lerp(a[1], b[1], t) + rng.range(-j, j)]);
    }
  }
  return out;
}

/** 字形按墨迹外框居中（不同字体的基线位置差很多）。 */
function centeredGlyph(g, ch, cx, cy) {
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  const m = g.measureText(ch);
  const left = m.actualBoundingBoxLeft ?? 0;
  const right = m.actualBoundingBoxRight ?? m.width;
  const up = m.actualBoundingBoxAscent ?? 0;
  const down = m.actualBoundingBoxDescent ?? 0;
  g.fillText(ch, cx - (right - left) / 2, cy + (up - down) / 2);
}

// ---------------------------------------------------------------- 每张纸长什么样

const OFFCUT_TINT = Object.freeze({ mustard: '#d9a62e', blue: '#2d4fb0', cream: '#efe8d6', red: '#cf4130', teal: '#2b8a86', pink: '#e8738f' });

function paintHarbor(g, w, h, rng) {
  const sky = g.createLinearGradient(0, 0, 0, h * 0.63);
  sky.addColorStop(0, '#2c557f');
  sky.addColorStop(0.55, '#c88e78');
  sky.addColorStop(1, '#f3cf95');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h * 0.64);
  const glow = g.createRadialGradient(w * 0.66, h * 0.6, 0, w * 0.66, h * 0.6, h * 0.3);
  glow.addColorStop(0, 'rgba(255,236,180,0.95)');
  glow.addColorStop(1, 'rgba(255,236,180,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#56678a';
  g.beginPath();
  g.moveTo(w * 0.4, h * 0.62);
  for (let k = 0; k <= 12; k++) {
    const x = lerp(w * 0.4, w, k / 12);
    g.lineTo(x, h * 0.6 - Math.sin(k * 0.9) * 4 - (k > 6 ? 8 : 2));
  }
  g.lineTo(w, h * 0.64);
  g.lineTo(w * 0.4, h * 0.64);
  g.fill();
  const sea = g.createLinearGradient(0, h * 0.6, 0, h);
  sea.addColorStop(0, '#3d6283');
  sea.addColorStop(1, '#19304a');
  g.fillStyle = sea;
  g.fillRect(0, h * 0.62, w, h * 0.4);
  for (let i = 0; i < 16; i++) {
    const len = rng.range(8, 34) * (1 - i / 22);
    g.fillStyle = `rgba(255,214,150,${0.75 - i * 0.04})`;
    g.fillRect(w * 0.66 - len / 2 + rng.range(-5, 5), h * 0.65 + i * 4.2, len, 1.4);
  }
  // 码头与房子
  g.fillStyle = '#272c38';
  g.fillRect(0, h * 0.6, w * 0.42, h * 0.13);
  const roofs = ['#8d3b2c', '#6b5844', '#3e5868', '#8a6a2e', '#7a6f60'];
  const walls = ['#b65a42', '#dacaa6', '#6f8fa0', '#c99b4b', '#e4dccb'];
  let hx = 6;
  for (let i = 0; i < 5; i++) {
    const hw = rng.range(18, 26);
    const hh = rng.range(16, 26);
    const base = h * 0.6;
    g.fillStyle = walls[i];
    g.fillRect(hx, base - hh, hw, hh);
    g.fillStyle = roofs[i];
    g.beginPath();
    g.moveTo(hx - 2, base - hh);
    g.lineTo(hx + hw / 2, base - hh - rng.range(8, 12));
    g.lineTo(hx + hw + 2, base - hh);
    g.fill();
    g.fillStyle = 'rgba(255,214,120,0.95)';
    g.fillRect(hx + hw * 0.3, base - hh * 0.6, 3, 4);
    if (rng.chance(0.6)) g.fillRect(hx + hw * 0.62, base - hh * 0.6, 3, 4);
    hx += hw + rng.range(2, 6);
  }
  // 灯塔
  const lx = w * 0.85;
  const top = h * 0.24;
  const base = h * 0.62;
  g.fillStyle = '#efe9dc';
  g.beginPath();
  g.moveTo(lx - 9, base);
  g.lineTo(lx - 5.5, top);
  g.lineTo(lx + 5.5, top);
  g.lineTo(lx + 9, base);
  g.fill();
  g.fillStyle = '#b63a2c';
  for (let k = 0; k < 3; k++) {
    const y0 = lerp(top, base, 0.18 + k * 0.28);
    const y1 = y0 + (base - top) * 0.12;
    const half0 = lerp(5.5, 9, (y0 - top) / (base - top));
    const half1 = lerp(5.5, 9, (y1 - top) / (base - top));
    g.beginPath();
    g.moveTo(lx - half0, y0);
    g.lineTo(lx + half0, y0);
    g.lineTo(lx + half1, y1);
    g.lineTo(lx - half1, y1);
    g.fill();
  }
  g.fillStyle = '#2b2f3a';
  g.fillRect(lx - 7, top - 12, 14, 3);
  g.fillRect(lx - 4, top - 22, 8, 4);
  const lamp = g.createRadialGradient(lx, top - 15, 0, lx, top - 15, 26);
  lamp.addColorStop(0, 'rgba(255,246,200,1)');
  lamp.addColorStop(0.25, 'rgba(255,220,140,0.75)');
  lamp.addColorStop(1, 'rgba(255,220,140,0)');
  g.fillStyle = lamp;
  g.fillRect(lx - 30, top - 45, 60, 60);
  // 两条小船、几只鸥
  g.fillStyle = '#1d2535';
  for (const [bx, by, s] of [[w * 0.5, h * 0.78, 1], [w * 0.3, h * 0.86, 0.8]]) {
    g.beginPath();
    g.moveTo(bx - 14 * s, by);
    g.lineTo(bx + 14 * s, by);
    g.lineTo(bx + 10 * s, by + 5 * s);
    g.lineTo(bx - 10 * s, by + 5 * s);
    g.fill();
    g.fillRect(bx - 0.6, by - 18 * s, 1.2, 18 * s);
    g.beginPath();
    g.moveTo(bx + 1, by - 17 * s);
    g.lineTo(bx + 11 * s, by - 2);
    g.lineTo(bx + 1, by - 2);
    g.fill();
  }
  g.strokeStyle = 'rgba(30,34,48,0.8)';
  g.lineWidth = 1.1;
  for (const [gx, gy] of [[w * 0.3, h * 0.2], [w * 0.36, h * 0.27], [w * 0.55, h * 0.16]]) {
    g.beginPath();
    g.moveTo(gx - 5, gy);
    g.quadraticCurveTo(gx - 2.5, gy - 3, gx, gy);
    g.quadraticCurveTo(gx + 2.5, gy - 3, gx + 5, gy);
    g.stroke();
  }
}

/** 鹏邮票的两块孔版底版：蓝版（天、鹏、海）与橙版（日、翅膀前缘、海面反光），各自白底黑墨。 */
function stampPlates(make, w, h) {
  const blue = make(w, h);
  const orange = make(w, h);
  const b = blue.getContext('2d');
  const o = orange.getContext('2d');
  for (const g of [b, o]) {
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
  }
  const sky = b.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, 'rgb(150,150,150)');
  sky.addColorStop(0.75, 'rgb(215,215,215)');
  b.fillStyle = sky;
  b.fillRect(0, 0, w, h * 0.8);
  b.fillStyle = 'rgb(245,245,245)';
  for (const [cx, cy, rx, ry] of [[w * 0.22, h * 0.2, 26, 9], [w * 0.8, h * 0.3, 22, 7], [w * 0.3, h * 0.62, 30, 8]]) {
    b.beginPath();
    b.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    b.fill();
  }
  b.fillStyle = 'rgb(70,70,70)';
  b.fillRect(0, h * 0.8, w, h * 0.2);
  b.strokeStyle = 'rgb(230,230,230)';
  b.lineWidth = 1.6;
  for (let k = 0; k < 3; k++) {
    b.beginPath();
    for (let x = 0; x <= w; x += 4) {
      const y = h * (0.84 + k * 0.055) + Math.sin(x * 0.18 + k) * 2;
      x ? b.lineTo(x, y) : b.moveTo(x, y);
    }
    b.stroke();
  }
  // 鹏：俯看展翅，头朝上
  const cx = w * 0.5;
  const cy = h * 0.47;
  const wing = (sgn) => [
    [cx + sgn * 6, cy - 8], [cx + sgn * 34, cy - 30], [cx + sgn * 62, cy - 28], [cx + sgn * 70, cy - 18],
    [cx + sgn * 62, cy - 14], [cx + sgn * 68, cy - 6], [cx + sgn * 58, cy - 4], [cx + sgn * 62, cy + 5],
    [cx + sgn * 50, cy + 3], [cx + sgn * 46, cy + 13], [cx + sgn * 10, cy + 14],
  ];
  const bird = (g, color) => {
    g.fillStyle = color;
    for (const sgn of [-1, 1]) {
      tracePolys(g, [wing(sgn)]);
      g.fill();
    }
    g.beginPath();
    g.ellipse(cx, cy + 4, 11, 30, 0, 0, TAU);
    g.fill();
    g.beginPath();
    g.arc(cx, cy - 30, 8, 0, TAU);
    g.fill();
    tracePolys(g, [[[cx - 3, cy - 37], [cx + 3, cy - 37], [cx, cy - 47]], [[cx - 10, cy + 30], [cx - 14, cy + 52], [cx, cy + 46], [cx + 14, cy + 52], [cx + 10, cy + 30]]]);
    g.fill();
  };
  bird(b, 'rgb(28,28,28)');
  b.strokeStyle = 'rgb(200,200,200)';
  b.lineWidth = 1;
  for (const sgn of [-1, 1]) {
    for (let k = 0; k < 4; k++) {
      b.beginPath();
      b.moveTo(cx + sgn * (16 + k * 11), cy - 12 - k * 3);
      b.lineTo(cx + sgn * (18 + k * 12), cy + 8);
      b.stroke();
    }
  }
  // 橙版：日轮、翅膀前缘、海面反光与天底的暖色网点
  const warm = o.createLinearGradient(0, 0, 0, h);
  warm.addColorStop(0, 'rgb(255,255,255)');
  warm.addColorStop(0.75, 'rgb(170,170,170)');
  o.fillStyle = warm;
  o.fillRect(0, 0, w, h * 0.8);
  o.fillStyle = 'rgb(25,25,25)';
  o.beginPath();
  o.arc(cx, cy - 2, 44, 0, TAU);
  o.fill();
  // 鹏在橙版上镂空，叠印后是干净的蓝鸟压在橙日上
  bird(o, 'rgb(255,255,255)');
  o.strokeStyle = '#000';
  o.lineWidth = 3.2;
  o.lineCap = 'round';
  for (const sgn of [-1, 1]) {
    o.beginPath();
    o.moveTo(cx + sgn * 8, cy - 10);
    o.lineTo(cx + sgn * 34, cy - 31);
    o.lineTo(cx + sgn * 62, cy - 29);
    o.stroke();
  }
  o.fillStyle = 'rgb(120,120,120)';
  for (let k = 0; k < 7; k++) o.fillRect(cx - 30 + k * 3, h * 0.82 + k * 4, 60 - k * 6, 2);
  return { blue, orange };
}

/** 鲲剪报的灰度底版：鲲身上深下浅、喉褶、眼、胸鳍，下面是翻起的白浪，留白处是一层很淡的海面网点。 */
function kunPlate(make, w, h, body, rng) {
  const c = make(w, h);
  const g = c.getContext('2d');
  g.fillStyle = 'rgb(232,232,232)';
  g.fillRect(0, 0, w, h);
  const xs = body.map((p) => p[0]);
  const ys = body.map((p) => p[1]);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const shade = g.createLinearGradient(0, top, 0, bottom);
  shade.addColorStop(0, 'rgb(10,10,10)');
  shade.addColorStop(0.45, 'rgb(48,48,48)');
  shade.addColorStop(0.75, 'rgb(150,150,150)');
  shade.addColorStop(1, 'rgb(205,205,205)');
  tracePolys(g, [body]);
  g.fillStyle = shade;
  g.fill();
  g.save();
  tracePolys(g, [body]);
  g.clip();
  g.strokeStyle = 'rgba(205,205,205,0.9)';
  g.lineWidth = 1.6;
  for (let k = 0; k < 7; k++) {
    const y = lerp(top, bottom, 0.62 + k * 0.05);
    g.beginPath();
    g.moveTo(left + 6, y);
    g.quadraticCurveTo(lerp(left, right, 0.25), y + 4, lerp(left, right, 0.48), y - 2);
    g.stroke();
  }
  g.fillStyle = 'rgba(230,230,230,0.6)';
  for (let k = 0; k < 18; k++) {
    g.beginPath();
    g.arc(lerp(left, right, rng.range(0.05, 0.4)), lerp(top, bottom, rng.range(0.1, 0.4)), rng.range(0.8, 2), 0, TAU);
    g.fill();
  }
  g.restore();
  g.fillStyle = 'rgb(245,245,245)';
  g.beginPath();
  g.arc(lerp(left, right, 0.12), lerp(top, bottom, 0.46), 3.4, 0, TAU);
  g.fill();
  g.fillStyle = '#000';
  g.beginPath();
  g.arc(lerp(left, right, 0.12), lerp(top, bottom, 0.46), 1.6, 0, TAU);
  g.fill();
  // 白浪：鲲腹下翻起的水花
  g.strokeStyle = 'rgb(250,250,250)';
  g.lineCap = 'round';
  for (let k = 0; k < 5; k++) {
    g.lineWidth = rng.range(2.5, 5);
    const y = lerp(top, bottom, 0.86 + k * 0.03);
    g.beginPath();
    g.moveTo(left + rng.range(10, 60), y);
    g.bezierCurveTo(lerp(left, right, 0.3), y - 6, lerp(left, right, 0.55), y + 5, right - rng.range(40, 90), y - 2);
    g.stroke();
  }
  return c;
}

/** 按纸的种类给出烘焙说明：轮廓、白芯、怎么画、纸纹与受光边的强度。 */
function scrapRecipe(s, make, rough) {
  const { w, h } = s;
  const rng = makeRng(`scrap-paint/${s.id}`);
  const base = { pad: 14, tooth: 0.45, cockle: 0.06, gloss: 0, rimLight: 0.22, rimDark: 0.16, shadowK: 1, hairColor: 'rgba(250,247,238,0.65)', core: null };
  if (s.kind === 'offcut') {
    const tint = OFFCUT_TINT[s.tint] ?? OFFCUT_TINT.cream;
    const outer = [[0, h * rng.range(0, 0.4)], [w, 0], [w * rng.range(0.6, 0.95), h], [rng.range(0, 8), h * rng.range(0.7, 1)]];
    return {
      ...base, pad: 6, outer: [outer], inner: null, hairs: [],
      paint: (g) => {
        g.fillStyle = tint;
        g.fillRect(-4, -4, w + 8, h + 8);
        fibres(g, w, h, rng, 24, ['rgba(0,0,0,0.08)', 'rgba(255,255,255,0.18)'], 4);
      },
    };
  }
  if (s.kind === 'sun') {
    const r = w / 2;
    const pts = [];
    let kink = 0;
    for (let i = 0; i < 120; i++) {
      if (i % 10 === 0) kink = rng.range(-1.6, 1.6) * rough;
      const a = (i / 120) * TAU;
      const rr = r - 2.5 + kink + rng.range(-0.25, 0.25);
      pts.push([r + Math.cos(a) * rr, r + Math.sin(a) * rr]);
    }
    return {
      ...base, outer: [pts], inner: null, hairs: [], tooth: 0.5, cockle: 0.1, rimLight: 0.3,
      paint: (g) => {
        g.fillStyle = SUN;
        g.fillRect(-10, -10, w + 20, h + 20);
        mottle(g, w, h, rng, 26, 0.05);
        fibres(g, w, h, rng, 1100, ['rgba(255,214,150,0.32)', 'rgba(170,60,10,0.2)', 'rgba(255,255,255,0.16)'], 9);
        specks(g, w, h, rng, 30, 'rgba(140,50,10,0.35)');
      },
    };
  }
  if (s.kind === 'seaDeep' || s.kind === 'seaNear') {
    const deep = s.kind === 'seaDeep';
    const ol = tornOutline(w, h, deep
      ? { sides: 'tctc', amp: 8 * rough, band: 6 * rough, seed: s.seed, corner: 3, swell: 5, swellPeriod: 150 }
      : { sides: 'tctc', amp: 6 * rough, band: 8 * rough, seed: s.seed, corner: 3, swell: 3, swellPeriod: 110 });
    return {
      ...base, pad: 18, outer: [ol.outer], inner: ol.inner, hairs: ol.hairs, tooth: deep ? 0.6 : 0.35, cockle: 0.1, rimLight: 0.3,
      core: deep ? '#93a3d6' : WHITE_CORE,
      hairColor: deep ? 'rgba(170,186,236,0.6)' : 'rgba(246,242,232,0.7)',
      paint: (g) => {
        g.fillStyle = deep ? SEA_DEEP : SEA_TEAL;
        g.fillRect(-10, -10, w + 20, h + 20);
        mottle(g, w, h, rng, 30, 0.06);
        if (deep) {
          fibres(g, w, h, rng, 1500, ['rgba(120,150,255,0.22)', 'rgba(10,20,80,0.22)', 'rgba(255,255,255,0.07)'], 9);
          specks(g, w, h, rng, 26, 'rgba(10,20,70,0.4)');
          return;
        }
        // 青绿海纸是从画报上撕下的：细网点底纹加几道印出来的浅色浪线
        const plate = make(w, h);
        const pg = plate.getContext('2d');
        pg.fillStyle = '#fff';
        pg.fillRect(0, 0, w, h);
        for (let k = 0; k < 6; k++) {
          pg.fillStyle = `rgb(${150 + k * 12},${150 + k * 12},${150 + k * 12})`;
          pg.fillRect(0, (k * h) / 6, w, h / 6 + 1);
        }
        screenPrint(g, plate, 0, 0, w, h, { step: 3.2, angle: 0.26, ink: 'rgba(12,70,74,0.55)', seed: 5 });
        g.strokeStyle = 'rgba(232,248,240,0.5)';
        g.lineWidth = 1.6;
        for (let k = 0; k < 4; k++) {
          g.beginPath();
          for (let x = 0; x <= w; x += 6) {
            const y = 16 + k * 16 + Math.sin(x * 0.045 + k * 1.7) * 4;
            x ? g.lineTo(x, y) : g.moveTo(x, y);
          }
          g.stroke();
        }
      },
    };
  }
  if (s.kind === 'chart') {
    const ol = tornOutline(w, h, { sides: 'tttt', amp: 7 * rough, band: 4 * rough, seed: s.seed });
    return {
      ...base, pad: 18, outer: [ol.outer], inner: ol.inner, hairs: ol.hairs, core: '#f3eedd', cockle: 0.1, tooth: 0.4,
      paint: (g) => {
        g.fillStyle = '#e8e1c3';
        g.fillRect(-10, -10, w + 20, h + 20);
        mottle(g, w, h, rng, 18, 0.05);
        fibres(g, w, h, rng, 260, ['rgba(120,100,60,0.08)', 'rgba(255,255,255,0.2)'], 6);
        // 左边是陆地
        g.fillStyle = '#cdb985';
        g.beginPath();
        g.moveTo(-10, -10);
        for (let y = -10; y <= h + 10; y += 8) g.lineTo(46 + (valueNoise2d(y / 30, 1, 77) - 0.5) * 60 + Math.sin(y / 40) * 10, y);
        g.lineTo(-10, h + 10);
        g.fill();
        g.strokeStyle = 'rgba(110,90,50,0.35)';
        g.lineWidth = 0.8;
        for (let k = 0; k < 26; k++) {
          const y = rng.range(0, h);
          g.beginPath();
          g.moveTo(2, y);
          g.lineTo(rng.range(12, 30), y + rng.range(-4, 4));
          g.stroke();
        }
        // 等深线
        g.strokeStyle = 'rgba(70,110,128,0.65)';
        for (let k = 1; k <= 5; k++) {
          g.lineWidth = k === 3 ? 1.4 : 0.9;
          g.beginPath();
          for (let i = 0; i <= 64; i++) {
            const a = (i / 64) * TAU;
            const rr = 18 + k * 24 + (valueNoise2d(Math.cos(a) * 2 + 5, Math.sin(a) * 2 + k, 31) - 0.5) * 22;
            const x = 236 + Math.cos(a) * rr * 1.3;
            const y = 132 + Math.sin(a) * rr * 0.8;
            i ? g.lineTo(x, y) : g.moveTo(x, y);
          }
          g.stroke();
        }
        // 经纬网格与刻度
        g.strokeStyle = 'rgba(40,40,40,0.32)';
        g.lineWidth = 0.7;
        for (let x = 60; x < w; x += 64) {
          g.beginPath();
          g.moveTo(x, 0);
          g.lineTo(x, h);
          g.stroke();
        }
        for (let y = 40; y < h; y += 56) {
          g.beginPath();
          g.moveTo(0, y);
          g.lineTo(w, y);
          g.stroke();
        }
        g.fillStyle = 'rgba(40,40,40,0.55)';
        for (let x = 0; x < w; x += 8) g.fillRect(x, 4, 0.8, x % 32 === 0 ? 7 : 3.5);
        g.fillStyle = 'rgba(40,52,60,0.8)';
        g.font = font(300, 11, FONT.num);
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        TEXT.depths.forEach((d, i) => g.fillText(d, 96 + ((i * 97) % 240), 30 + ((i * 61) % 200)));
        // 罗盘
        const rx = 150;
        const ry = 66;
        g.strokeStyle = 'rgba(40,40,40,0.7)';
        g.lineWidth = 0.9;
        g.beginPath();
        g.arc(rx, ry, 30, 0, TAU);
        g.stroke();
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * TAU - Math.PI / 2;
          const long = k % 4 === 0 ? 36 : k % 2 === 0 ? 24 : 15;
          const side = a + Math.PI / 2;
          g.fillStyle = k % 2 === 0 ? 'rgba(40,40,40,0.82)' : 'rgba(200,60,40,0.7)';
          g.beginPath();
          g.moveTo(rx + Math.cos(a) * long, ry + Math.sin(a) * long);
          g.lineTo(rx + Math.cos(side) * 3.5, ry + Math.sin(side) * 3.5);
          g.lineTo(rx - Math.cos(side) * 3.5, ry - Math.sin(side) * 3.5);
          g.fill();
        }
        // 对折压痕
        g.fillStyle = 'rgba(255,255,255,0.25)';
        g.fillRect(w * 0.52, -10, 1.4, h + 20);
        g.fillStyle = 'rgba(90,70,40,0.14)';
        g.fillRect(w * 0.52 + 1.4, -10, 1.6, h + 20);
      },
    };
  }
  if (s.kind === 'postcard') {
    const outer = roundedRect(w, h, 6);
    return {
      ...base, outer: [outer], inner: null, hairs: [], gloss: 0.6, tooth: 0.12, rimLight: 0.3,
      paint: (g) => {
        g.fillStyle = '#f6f3ea';
        g.fillRect(-4, -4, w + 8, h + 8);
        g.save();
        g.translate(10, 10);
        g.beginPath();
        g.rect(0, 0, w - 20, h - 20);
        g.clip();
        paintHarbor(g, w - 20, h - 20, rng);
        g.fillStyle = 'rgba(255,140,60,0.92)';
        g.font = font(500, 11, FONT.num);
        g.textAlign = 'right';
        g.textBaseline = 'alphabetic';
        g.fillText(TEXT.photoDate, w - 30, h - 28);
        g.restore();
        g.fillStyle = 'rgba(0,0,0,0.16)';
        g.fillRect(10, 10, w - 20, 1);
      },
    };
  }
  if (s.kind === 'stamp') {
    const outer = perforatedOutline(w, h, { pitch: 11, r: 4 });
    return {
      ...base, pad: 12, outer: [outer], inner: null, hairs: [], tooth: 0.3, rimLight: 0.25,
      paint: (g) => {
        g.fillStyle = '#fbf8ef';
        g.fillRect(-4, -4, w + 8, h + 8);
        const px = 13;
        const py = 13;
        const pw = w - 26;
        const ph = h - 26;
        const { blue, orange } = stampPlates(make, pw, ph);
        g.save();
        g.beginPath();
        g.rect(px, py, pw, ph);
        g.clip();
        g.globalCompositeOperation = 'multiply';
        screenPrint(g, orange, px, py, pw, ph, { step: 2.8, angle: 0.26, ink: RISO_ORANGE, seed: 3, gain: 1.05 });
        screenPrint(g, blue, px, py, pw, ph, { step: 2.8, angle: 1.31, ink: RISO_BLUE, offset: [1.3, -0.9], seed: 4 });
        g.globalCompositeOperation = 'source-over';
        // 孔版印刷的漏墨白点
        specks(g, w, h, rng, 160, 'rgba(251,248,239,0.55)', 0.7);
        g.restore();
        g.strokeStyle = RISO_BLUE;
        g.lineWidth = 1;
        g.strokeRect(px - 3, py - 3, pw + 6, ph + 6);
        g.fillStyle = RISO_BLUE;
        g.font = font(500, 20, FONT.num);
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillText(TEXT.stampValue, px + 6, py + 22);
      },
    };
  }
  if (s.kind === 'kun') {
    const { body, cut } = kunCutout(w, h, { seed: s.seed });
    return {
      ...base, outer: [cut], inner: null, hairs: [], tooth: 0.35, cockle: 0.08, rimLight: 0.3,
      paint: (g) => {
        g.fillStyle = NEWS;
        g.fillRect(-10, -10, w + 20, h + 20);
        mottle(g, w, h, rng, 10, 0.05);
        fibres(g, w, h, rng, 220, ['rgba(120,100,70,0.08)', 'rgba(255,255,255,0.18)'], 6);
        screenPrint(g, kunPlate(make, w, h, body, rng), 0, 0, w, h, { step: 3.4, angle: Math.PI / 4, ink: 'rgba(32,28,24,0.94)', seed: 9 });
        g.fillStyle = 'rgba(120,90,40,0.08)';
        g.fillRect(-10, -10, w + 20, h + 20);
      },
    };
  }
  if (s.kind === 'boat') {
    const sailA = jitterPoly([[61, 4], [63, 60], [106, 60]], 0.9 * rough, rng);
    const sailB = jitterPoly([[56, 14], [56, 60], [22, 60]], 0.9 * rough, rng);
    const mast = [[57.5, 2], [61, 2], [61, 64], [57.5, 64]];
    const hull = jitterPoly([[2, 61], [118, 59], [102, 90], [18, 91]], 1.3 * rough, rng, 5);
    return {
      ...base, pad: 10, outer: [sailA, sailB, mast, hull], inner: null, hairs: [], tooth: 0.5, rimLight: 0.32,
      paint: (g) => {
        g.fillStyle = '#f2eee2';
        tracePolys(g, [sailA]);
        g.fill();
        g.fillStyle = '#e6dcc2';
        tracePolys(g, [sailB]);
        g.fill();
        g.fillStyle = '#6b4a2b';
        tracePolys(g, [mast]);
        g.fill();
        g.save();
        g.translate(1.2, 1.6);
        g.fillStyle = 'rgba(40,25,12,0.28)';
        tracePolys(g, [hull]);
        g.fill();
        g.restore();
        g.fillStyle = '#c63f2e';
        tracePolys(g, [hull]);
        g.fill();
        g.save();
        tracePolys(g, [hull]);
        g.clip();
        fibres(g, w, h, rng, 140, ['rgba(255,200,170,0.25)', 'rgba(90,20,10,0.2)'], 6);
        g.fillStyle = 'rgba(245,240,226,0.9)';
        g.fillRect(0, 70, w, 4);
        g.restore();
      },
    };
  }
  if (s.kind === 'chip') return chipRecipe(s, base, rng, rough);
  if (s.kind === 'ticket') {
    const perfLeft = perforatedOutline(w, h, { pitch: 9, r: 3, edges: [false, false, false, true] });
    return {
      ...base, outer: [perfLeft], inner: null, hairs: [], tooth: 0.35, rimLight: 0.28,
      paint: (g) => {
        g.fillStyle = '#efe4c8';
        g.fillRect(-4, -4, w + 8, h + 8);
        mottle(g, w, h, rng, 8, 0.05);
        fibres(g, w, h, rng, 120, ['rgba(120,100,60,0.08)', 'rgba(255,255,255,0.2)'], 5);
        g.fillStyle = '#9c2c26';
        g.fillRect(-4, -4, 60, h + 8);
        g.fillStyle = 'rgba(90,60,30,0.55)';
        for (let y = 4; y < h; y += 7) g.fillRect(60, y, 1.2, 3.5);
        g.save();
        g.translate(30, h / 2);
        g.rotate(-Math.PI / 2);
        g.fillStyle = '#f3e7cf';
        g.font = font(500, 17, FONT.num);
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(TEXT.ticketStub, 0, 0);
        g.restore();
        g.textAlign = 'left';
        g.textBaseline = 'alphabetic';
        g.fillStyle = '#3a3128';
        g.font = font(500, 15, FONT.sans);
        g.fillText(TEXT.ticketHead, 74, 25);
        g.fillStyle = 'rgba(60,50,40,0.7)';
        g.fillRect(74, 32, 150, 1.2);
        g.fillRect(74, 35, 150, 0.6);
        g.fillStyle = '#1f2c55';
        g.font = font(500, 40, FONT.num);
        g.fillText(TEXT.ticketBig, 72, 72);
        g.fillStyle = '#5a4c3c';
        g.font = font(400, 12, FONT.num);
        g.fillText(TEXT.ticketDate, 75, 88);
      },
    };
  }
  if (s.kind === 'tape') {
    const outer = [];
    for (let k = 0; k <= 8; k++) outer.push([(k / 8) * w, rng.range(-0.5, 0.5)]);
    for (let k = 1; k <= 7; k++) outer.push([w + (k % 2 ? rng.range(2, 5) : rng.range(-3, 0)), (k / 8) * h]);
    for (let k = 8; k >= 0; k--) outer.push([(k / 8) * w, h + rng.range(-0.5, 0.5)]);
    for (let k = 7; k >= 1; k--) outer.push([k % 2 ? rng.range(-5, -2) : rng.range(0, 3), (k / 8) * h]);
    return {
      ...base, pad: 8, outer: [outer], inner: null, hairs: [], tooth: 0.12, cockle: 0, rimLight: 0.12, rimDark: 0.06, shadowK: 0.35,
      paint: (g) => {
        g.fillStyle = 'rgba(236,224,188,0.72)';
        g.fillRect(-6, -6, w + 12, h + 12);
        for (let k = 0; k < 60; k++) {
          g.fillStyle = rng.chance(0.5) ? 'rgba(160,140,100,0.08)' : 'rgba(255,255,255,0.12)';
          g.fillRect(rng.range(0, w), rng.range(0, h), rng.range(8, 40), rng.range(0.4, 1.1));
        }
        g.fillStyle = 'rgba(255,255,255,0.08)';
        g.fillRect(0, h * 0.24, w, h * 0.14);
      },
    };
  }
  throw new Error(`${card.id}: no recipe for scrap ${s.id}`);
}

/** 剪报拼字：每个字一张不同纸、不同字体，垫泡沫胶。 */
const CHIP_LOOK = Object.freeze({
  'chip-bei': { text: TEXT.chipBei, family: FONT.brush, weight: 400, px: 84, bg: NEWS, fg: '#b8261d', sides: 'tttt', news: true },
  'chip-ming': { text: TEXT.chipMing, family: FONT.brush, weight: 400, px: 90, bg: '#1c2a57', fg: '#f3eee0', sides: 'cccc', gloss: 0.5 },
  'chip-dot': { round: true, bg: SUN },
  'chip-yuan': { text: TEXT.chipYuan, family: FONT.sans, weight: 900, px: 74, bg: '#e2b03c', fg: '#1a1612', sides: 'ctcc', dots: 'rgba(170,96,20,0.5)', gloss: 0.12 },
  'chip-hang': { text: TEXT.chipHang, family: FONT.sans, weight: 500, px: 82, bg: '#f7f4ec', fg: '#1d6d70', sides: 'tctt', rule: PENCIL_RED, gloss: 0.55 },
});

function chipRecipe(s, base, rng, rough) {
  const { w, h } = s;
  const look = CHIP_LOOK[s.id];
  if (look.round) {
    const pts = [];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * TAU;
      const rr = w / 2 - 1 + rng.range(-0.5, 0.5);
      pts.push([w / 2 + Math.cos(a) * rr, h / 2 + Math.sin(a) * rr]);
    }
    return {
      ...base, pad: 8, outer: [pts], inner: null, hairs: [], tooth: 0.6, rimLight: 0.4, rimDark: 0.25,
      paint: (g) => {
        g.fillStyle = look.bg;
        g.fillRect(-4, -4, w + 8, h + 8);
        fibres(g, w, h, rng, 60, ['rgba(255,214,150,0.3)', 'rgba(170,60,10,0.2)'], 5);
      },
    };
  }
  const ol = tornOutline(w, h, { sides: look.sides, amp: 4 * rough, band: 5 * rough, seed: s.seed, corner: 4 });
  return {
    ...base, pad: 12, outer: [ol.outer], inner: ol.inner, hairs: ol.hairs, core: WHITE_CORE, gloss: look.gloss ?? 0.05,
    tooth: look.news ? 0.4 : 0.18, rimLight: 0.45, rimDark: 0.25,
    paint: (g) => {
      g.fillStyle = look.bg;
      g.fillRect(-10, -10, w + 20, h + 20);
      if (look.news) {
        fibres(g, w, h, rng, 60, ['rgba(120,100,70,0.08)', 'rgba(255,255,255,0.2)'], 5);
        greekRows(g, 4, 5, w - 8, h - 8, 9, 'rgba(50,44,36,0.32)', rng);
      }
      if (look.dots) {
        g.fillStyle = look.dots;
        g.beginPath();
        for (let y = 3; y < h; y += 6) {
          for (let x = ((y / 6) % 2) * 3 + 2; x < w; x += 6) {
            g.moveTo(x + 1.4, y);
            g.arc(x, y, 1.4, 0, TAU);
          }
        }
        g.fill();
      }
      g.fillStyle = look.fg;
      g.font = font(look.weight, look.px, look.family);
      centeredGlyph(g, look.text, w / 2, h / 2);
      if (look.rule) {
        g.fillStyle = look.rule;
        g.fillRect(10, h - 15, w - 20, 5);
      }
    },
  };
}

// ---------------------------------------------------------------- 烘焙

/** 把一张纸烘成精灵：纸面（含白芯、纤维毛、纸纹、起伏、光泽、受光边与背光边）和同形的影子剪影。 */
function bakeScrap(make, tooth, s, recipe, shadowDir) {
  const { w, h } = s;
  const { pad } = recipe;
  const cw = (w + pad * 2) * RES;
  const ch = (h + pad * 2) * RES;
  const img = make(cw, ch);
  const g = img.getContext('2d');
  g.setTransform(RES, 0, 0, RES, pad * RES, pad * RES);
  g.save();
  tracePolys(g, recipe.outer);
  g.clip();
  if (recipe.core) {
    g.fillStyle = recipe.core;
    g.fillRect(-pad, -pad, w + pad * 2, h + pad * 2);
    const rng = makeRng(`scrap-core/${s.id}`);
    fibres(g, w, h, rng, 80, ['rgba(0,0,0,0.05)', 'rgba(255,255,255,0.3)'], 5);
    g.save();
    tracePolys(g, [recipe.inner]);
    g.clip();
    recipe.paint(g);
    g.restore();
  } else {
    recipe.paint(g);
  }
  g.restore();
  // 撕边上冒出的纤维
  if (recipe.hairs.length) {
    const rng = makeRng(`scrap-hair/${s.id}`);
    g.strokeStyle = recipe.hairColor;
    g.lineCap = 'round';
    for (const [x, y, nx, ny] of recipe.hairs) {
      const l = rng.range(0.8, 3.4);
      const a = Math.atan2(ny, nx) + rng.range(-0.9, 0.9);
      g.lineWidth = rng.range(0.35, 0.8);
      g.beginPath();
      g.moveTo(x - nx * 0.8, y - ny * 0.8);
      g.quadraticCurveTo(x + Math.cos(a) * l * 0.6 + rng.range(-0.6, 0.6), y + Math.sin(a) * l * 0.6 + rng.range(-0.6, 0.6), x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  }
  overlayTooth(g, tooth, recipe.outer, w, h, recipe.tooth);
  if (recipe.cockle > 0) {
    const rng = makeRng(`scrap-cockle/${s.id}`);
    g.save();
    tracePolys(g, recipe.outer);
    g.clip();
    g.globalCompositeOperation = 'soft-light';
    mottle(g, w, h, rng, 12, recipe.cockle * 2.2);
    g.restore();
  }
  if (recipe.gloss > 0) {
    g.save();
    tracePolys(g, recipe.outer);
    g.clip();
    const sheen = g.createLinearGradient(0, 0, w, h);
    sheen.addColorStop(0, `rgba(255,255,255,${0.16 * recipe.gloss})`);
    sheen.addColorStop(0.42, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.7, `rgba(255,255,255,${0.1 * recipe.gloss})`);
    sheen.addColorStop(1, 'rgba(0,0,0,0.04)');
    g.fillStyle = sheen;
    g.fillRect(-pad, -pad, w + pad * 2, h + pad * 2);
    g.restore();
  }
  // 影子剪影
  const sil = make(cw, ch);
  const sg = sil.getContext('2d');
  sg.setTransform(RES, 0, 0, RES, pad * RES, pad * RES);
  sg.fillStyle = SHADE;
  tracePolys(sg, recipe.outer);
  sg.fill('nonzero');
  // 受光边与背光边：纸边朝窗那一侧亮一线、背窗一侧暗一线（按落定时的转角换到纸的局部方向）
  const ca = Math.cos(-s.rot);
  const sa = Math.sin(-s.rot);
  const lx = (shadowDir[0] * ca - shadowDir[1] * sa) * 1.6 * RES;
  const ly = (shadowDir[0] * sa + shadowDir[1] * ca) * 1.6 * RES;
  const edge = make(cw, ch);
  const eg = edge.getContext('2d');
  for (const [sign, color, alpha] of [[1, 'rgb(255,250,238)', recipe.rimLight], [-1, 'rgb(30,18,8)', recipe.rimDark]]) {
    if (alpha <= 0) continue;
    eg.globalCompositeOperation = 'source-over';
    eg.clearRect(0, 0, cw, ch);
    eg.drawImage(sil, 0, 0);
    eg.globalCompositeOperation = 'destination-out';
    eg.drawImage(sil, lx * sign, ly * sign);
    eg.globalCompositeOperation = 'source-in';
    eg.fillStyle = color;
    eg.fillRect(0, 0, cw, ch);
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalAlpha = alpha;
    g.drawImage(edge, 0, 0);
    g.restore();
  }
  return { img, sil, w, h, pad, shadowK: recipe.shadowK };
}

function bakeBoard(make, tooth, colorHex) {
  const c = make(BOARD.w * BOARD_RES, BOARD.h * BOARD_RES);
  const g = c.getContext('2d');
  g.setTransform(BOARD_RES, 0, 0, BOARD_RES, 0, 0);
  const { w, h } = BOARD;
  const rng = makeRng('kraft-board');
  const [r, gr, b] = parseHexColor(colorHex, [162, 113, 64]);
  g.fillStyle = `rgb(${r},${gr},${b})`;
  g.fillRect(0, 0, w, h);
  mottle(g, w, h, rng, 70, 0.05);
  const dark = `rgba(${Math.round(r * 0.45)},${Math.round(gr * 0.4)},${Math.round(b * 0.35)},0.22)`;
  const mid = `rgba(${Math.round(r * 0.6)},${Math.round(gr * 0.55)},${Math.round(b * 0.5)},0.18)`;
  const light = `rgba(${Math.min(255, r + 70)},${Math.min(255, gr + 60)},${Math.min(255, b + 45)},0.18)`;
  fibres(g, w, h, rng, 16000, [dark, mid, light, 'rgba(60,35,15,0.14)', 'rgba(232,204,156,0.14)'], 13, 0.85);
  specks(g, w, h, rng, 650, 'rgba(48,28,12,0.5)', 1);
  for (const color of ['rgba(40,60,140,0.4)', 'rgba(150,40,30,0.35)', 'rgba(250,240,220,0.5)']) specks(g, w, h, rng, 14, color, 1.4);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'overlay';
  g.globalAlpha = 0.2;
  g.fillStyle = g.createPattern(tooth, 'repeat');
  g.fillRect(0, 0, c.width, c.height);
  return c;
}

/** 黄昏树影：沿光线方向拉长的斑驳叶影（只落在窗边那半张桌）加一道窗棂影。四分之一分辨率，画时放大自然变柔。 */
function bakeGobo(make) {
  const s = 0.25;
  const cw = Math.ceil(GOBO.w * s);
  const ch = Math.ceil(GOBO.h * s);
  const c = make(cw, ch);
  const g = c.getContext('2d');
  const img = g.createImageData(cw, ch);
  const az = 0.3;
  const ux = Math.cos(az);
  const uy = Math.sin(az);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const X = GOBO.x + x / s;
      const Y = GOBO.y + y / s;
      const along = X * ux + Y * uy;
      const across = -X * uy + Y * ux;
      const n = fbm2d(along * 0.0034 + 3.1, across * 0.0068 + 7.7, { octaves: 4, seed: 61 }) + (valueNoise2d(along * 0.02, across * 0.02, 67) - 0.5) * 0.08;
      const leaf = smoothstep(0.47, 0.53, n);
      const reach = 1 - smoothstep(380, 1060, X);
      const mullion = (1 - smoothstep(14, 40, Math.abs(across - 120))) * smoothstep(-200, 300, 1100 - X);
      const a = clamp(leaf * reach * 0.9 + mullion * 0.7, 0, 0.92);
      const i = (y * cw + x) * 4;
      img.data[i] = 112;
      img.data[i + 1] = 96;
      img.data[i + 2] = 138;
      img.data[i + 3] = Math.round(a * 255);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/** 蓝色邮戳：双圈里印日期，左边拖五道波纹注销线。圆心在 (cx, cy)。 */
function bakePostmark(make) {
  const w = 236;
  const h = 112;
  const cx = 178;
  const cy = 56;
  const c = make(w * RES, h * RES);
  const g = c.getContext('2d');
  g.scale(RES, RES);
  g.strokeStyle = POST_INK;
  g.fillStyle = POST_INK;
  g.lineWidth = 3;
  g.beginPath();
  g.arc(cx, cy, 46, 0, TAU);
  g.stroke();
  g.lineWidth = 1.3;
  g.beginPath();
  g.arc(cx, cy, 39, 0, TAU);
  g.stroke();
  g.fillRect(cx - 30, cy - 1, 60, 1.4);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.font = font(400, 13, FONT.num);
  g.fillText(TEXT.postmarkYear, cx, cy - 10);
  g.font = font(500, 19, FONT.num);
  g.fillText(TEXT.postmarkDay, cx, cy + 22);
  g.lineWidth = 2.6;
  for (let k = 0; k < 5; k++) {
    g.beginPath();
    for (let x = 0; x <= 124; x += 3) {
      const y = 22 + k * 17 + Math.sin(x * 0.11 + k * 0.6) * 4;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  }
  inkWear(c, 19, 0.45);
  return { c, w, h, cx, cy };
}

/** 朱印：竖长方印，北冥两字和内框是刻掉的阴文。 */
function bakeSeal(make, size) {
  const w = Math.round(size * 0.84);
  const h = Math.round(size * 1.32);
  const c = make(w * RES, h * RES);
  const g = c.getContext('2d');
  g.scale(RES, RES);
  g.fillStyle = SEAL_RED;
  g.beginPath();
  g.roundRect(2, 2, w - 4, h - 4, 4);
  g.fill();
  g.globalCompositeOperation = 'destination-out';
  g.strokeStyle = '#000';
  g.lineWidth = 2;
  g.beginPath();
  g.roundRect(6, 6, w - 12, h - 12, 2);
  g.stroke();
  g.fillStyle = '#000';
  g.font = font(400, Math.round(w * 0.7), FONT.brush);
  centeredGlyph(g, TEXT.seal[0], w / 2, h * 0.3);
  centeredGlyph(g, TEXT.seal[1], w / 2, h * 0.7);
  g.globalCompositeOperation = 'source-over';
  inkWear(c, 23, 0.35);
  return { c, w, h };
}

/** 蜡笔纹理：红色里随机掉色和漏白，描边时当图案用，画出的线断断续续像蜡笔擦过纸纹。 */
function bakeCrayon(make) {
  const n = 64;
  const c = make(n, n);
  const g = c.getContext('2d');
  const img = g.createImageData(n, n);
  const [r, gr, b] = parseHexColor(PENCIL_RED, [200, 53, 43]);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4;
      const v = valueNoise2d(x * 0.35, y * 0.35, 5);
      const hole = hash2d(x, y, 9) < 0.08 ? 0.2 : 1;
      img.data[i] = r;
      img.data[i + 1] = gr;
      img.data[i + 2] = b;
      img.data[i + 3] = Math.round(255 * clamp(0.45 + v * 0.6, 0, 1) * hole);
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function bakeAssets(make, p) {
  const tooth = bakeTooth(make);
  const restDir = lightAt(0, 0, p).dir;
  const sprites = new Map();
  for (const s of SCRAPS) sprites.set(s.id, bakeScrap(make, tooth, s, scrapRecipe(s, make, p.tearRoughness), restDir));
  return {
    board: bakeBoard(make, tooth, p.boardColor),
    gobo: bakeGobo(make),
    postmark: bakePostmark(make),
    seal: bakeSeal(make, MARKS.seal.size),
    crayon: bakeCrayon(make),
    sprites,
  };
}

// ---------------------------------------------------------------- 每张定格怎么画

function place(g, spr, canvas, x, y, rot, scale, alpha, blurPx) {
  if (alpha <= 0.003) return;
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.scale(scale, scale);
  g.globalAlpha = Math.min(1, alpha);
  if (blurPx > 0.35) g.filter = `blur(${blurPx.toFixed(2)}px)`;
  g.drawImage(canvas, -(spr.w / 2 + spr.pad), -(spr.h / 2 + spr.pad), spr.w + spr.pad * 2, spr.h + spr.pad * 2);
  g.restore();
}

/** 折线按弧长截到 frac，返回截出的点列。 */
function cutPath(pts, frac) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  const want = total * clamp(frac, 0, 1);
  const out = [pts[0]];
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (run + seg >= want) {
      const t = seg > 0 ? (want - run) / seg : 0;
      out.push([lerp(pts[i - 1][0], pts[i][0], t), lerp(pts[i - 1][1], pts[i][1], t)]);
      return out;
    }
    run += seg;
    out.push(pts[i]);
  }
  return out;
}

function crayonStroke(g, pts, crayon, width, dash) {
  if (pts.length < 2) return;
  const path = () => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  };
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  if (dash) g.setLineDash(dash);
  // 蜡有厚度：先压一道很淡的影
  g.translate(0.7, 0.9);
  path();
  g.strokeStyle = 'rgba(40,20,10,0.16)';
  g.lineWidth = width;
  g.stroke();
  g.translate(-0.7, -0.9);
  path();
  g.strokeStyle = g.createPattern(crayon, 'repeat');
  g.lineWidth = width;
  g.stroke();
  g.restore();
}

const ROUTE_DENSE = smoothOpen(MARKS.route.points, 10);
function smoothOpen(pts, per) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < per; k++) {
      const t = k / per;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
const RING_DENSE = (() => {
  const { cx, cy, rx, ry, start, sweep } = MARKS.ring;
  const pts = [];
  for (let i = 0; i <= 90; i++) {
    const u = i / 90;
    const a = start + u * sweep;
    const wob = 1 + 0.035 * Math.sin(a * 3 + 1) + 0.05 * u;
    pts.push([cx + Math.cos(a) * rx * wob, cy + Math.sin(a) * ry * wob - u * 6]);
  }
  return pts;
})();

function drawMarks(g, st, assets) {
  const { marks } = st;
  if (marks.route > 0) {
    const pts = cutPath(ROUTE_DENSE, marks.route);
    crayonStroke(g, pts, assets.crayon, 4.4, [14, 8]);
    if (marks.route >= 1) {
      const [x1, y1] = pts[pts.length - 1];
      const [x0, y0] = pts[pts.length - 4];
      const a = Math.atan2(y1 - y0, x1 - x0);
      for (const side of [-1, 1]) {
        crayonStroke(g, [[x1, y1], [x1 - Math.cos(a + side * 0.5) * 18, y1 - Math.sin(a + side * 0.5) * 18]], assets.crayon, 4.4, null);
      }
    }
  }
  if (marks.ring > 0) crayonStroke(g, cutPath(RING_DENSE, marks.ring), assets.crayon, 4, null);
  const stampInk = (sprite, x, y, rot, ox, oy) => {
    g.save();
    g.translate(x, y);
    g.rotate(rot);
    g.globalCompositeOperation = 'multiply';
    g.globalAlpha = 0.92;
    g.drawImage(sprite.c, -ox, -oy, sprite.w, sprite.h);
    g.restore();
  };
  if (marks.postmark) {
    const m = MARKS.postmark;
    stampInk(assets.postmark, m.x, m.y, m.rot, assets.postmark.cx, assets.postmark.cy);
  }
  if (marks.seal) {
    const m = MARKS.seal;
    stampInk(assets.seal, m.x, m.y, m.rot, assets.seal.w / 2, assets.seal.h / 2);
  }
}

function paintFrame(g, W, H, st, assets) {
  const S = W / DESIGN[0];
  const { camera: cam, light } = st;
  const sc = S * cam.zoom;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-over';
  g.globalAlpha = 1;
  g.fillStyle = '#2a1d12';
  g.fillRect(0, 0, W, H);
  g.setTransform(sc, 0, 0, sc, W / 2 - sc * cam.cx + cam.jx * S, H / 2 - sc * cam.cy + cam.jy * S);
  g.drawImage(assets.board, BOARD.x, BOARD.y, BOARD.w, BOARD.h);
  for (const sp of st.scraps) {
    const spr = assets.sprites.get(sp.id);
    if (!spr) continue;
    const height = sp.z + sp.lift;
    const sh = shadowOf(height, light);
    const grow = 1 + sp.lift / 1500;
    place(g, spr, spr.sil, sp.x + light.dir[0] * 0.4, sp.y + light.dir[1] * 0.4, sp.rot, grow, sh.contactAlpha * spr.shadowK, sh.contactBlur * sc);
    place(g, spr, spr.sil, sp.x + sh.dx, sp.y + sh.dy, sp.rot, grow, sh.alpha * spr.shadowK, sh.blur * sc);
    place(g, spr, spr.img, sp.x, sp.y, sp.rot, grow, 1, sp.lift * 0.022 * sc);
  }
  drawMarks(g, st, assets);
  // 黄昏树影落在台面坐标里，随镜头一起推
  if (light.k > 0.002) {
    g.save();
    g.globalCompositeOperation = 'multiply';
    g.globalAlpha = 0.5 * light.k;
    g.drawImage(assets.gobo, GOBO.x + light.goboShift[0], GOBO.y + light.goboShift[1], GOBO.w, GOBO.h);
    g.restore();
  }
  // 窗光衰减：靠窗（左上）亮、远处（右下）暗；黄昏整体转暖，窗边泛一层暖光
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.save();
  g.globalCompositeOperation = 'multiply';
  const fall = g.createLinearGradient(0, 0, W, H);
  fall.addColorStop(0, 'rgb(255,255,255)');
  fall.addColorStop(0.55, 'rgb(240,234,228)');
  fall.addColorStop(1, 'rgb(186,172,160)');
  g.fillStyle = fall;
  g.fillRect(0, 0, W, H);
  if (light.k > 0.002) {
    g.globalAlpha = 0.45 * light.k;
    g.fillStyle = 'rgb(255,200,140)';
    g.fillRect(0, 0, W, H);
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'screen';
    const glow = g.createRadialGradient(W * 0.05, H * 0.1, 0, W * 0.05, H * 0.1, W * 0.85);
    glow.addColorStop(0, `rgba(255,150,70,${0.3 * light.k})`);
    glow.addColorStop(0.6, `rgba(255,150,70,${0.1 * light.k})`);
    glow.addColorStop(1, 'rgba(255,150,70,0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, W, H);
  }
  g.restore();
}

// ---------------------------------------------------------------- 像素后期

/** 曝光微闪、轻 S 曲线、高光偏暖阴影偏冷（黄昏加重）、椭圆暗角、锁在定格张号上的颗粒。 */
export function gradePixels(rgba, size, st) {
  const [w, h] = checkRgba(rgba, size, card.id);
  const p = st.params;
  const k = st.light.k;
  const expo = st.light.exposure;
  const seed = (st.drawing * 7919 + 13) | 0;
  const out = new Uint8ClampedArray(rgba.length);
  const hx = w / 2;
  const hy = h / 2;
  const warmR = 0.035 * (1 + k);
  const warmG = 0.012 * (1 + k * 0.6);
  const warmB = -0.03 * (1 + k);
  for (let y = 0, i = 0; y < h; y++) {
    const dy = (y - hy) / hy;
    for (let x = 0; x < w; x++, i += 4) {
      const dx = (x - hx) / hx;
      const vig = 1 - p.vignette * clamp((dx * dx * 0.75 + dy * dy) * 0.62, 0, 1.4);
      let r = (rgba[i] / 255) * expo;
      let g = (rgba[i + 1] / 255) * expo;
      let b = (rgba[i + 2] / 255) * expo;
      r += (r - r * r) * (2 * r - 1) * 0.35;
      g += (g - g * g) * (2 * g - 1) * 0.35;
      b += (b - b * b) * (2 * b - 1) * 0.35;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const hi = smoothstep(0.4, 0.95, l);
      const lo = 1 - smoothstep(0, 0.42, l);
      r += warmR * hi - 0.008 * lo;
      g += warmG * hi - 0.002 * lo;
      b += warmB * hi + 0.016 * lo;
      const grain = (hash2d(x, y, seed) - 0.5) * p.grain;
      out[i] = (r * vig + grain) * 255;
      out[i + 1] = (g * vig + grain) * 255;
      out[i + 2] = (b * vig + grain) * 255;
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}

// ---------------------------------------------------------------- 卡入口

export function create(ctx, params = {}) {
  const p = resolveStyleParams(card, params);
  let lastState = null;
  let assets = null;
  let cacheKey = null;
  let cache = null;

  function renderCanvas(ctx2d, size, state) {
    const [W, H] = size;
    const st = state && Array.isArray(state.scraps) ? state : (lastState ?? evaluate(ctx, p, 0, 0).styleState);
    const make = canvasMaker(ctx2d);
    if (!assets) assets = bakeAssets(make, p);
    const key = `${st.drawing}|${W}x${H}`;
    if (key === cacheKey && cache) {
      ctx2d.save();
      ctx2d.setTransform(1, 0, 0, 1, 0, 0);
      ctx2d.drawImage(cache, 0, 0);
      ctx2d.restore();
      return;
    }
    ctx2d.save();
    paintFrame(ctx2d, W, H, st, assets);
    ctx2d.restore();
    if (!cache || cache.width !== W || cache.height !== H) cache = make(W, H);
    const cg = cache.getContext('2d');
    cg.setTransform(1, 0, 0, 1, 0, 0);
    cg.drawImage(ctx2d.canvas, 0, 0);
    cacheKey = key;
  }

  function process(rgba, size) {
    if (!lastState) throw new Error(`${card.id}: call apply(frame, dt) before process()`);
    return gradePixels(rgba, size, lastState);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, p, frame, dt).styleState;
    },
    object: {
      renderCanvas,
      process,
    },
    dispose() {
      assets = null;
      cache = null;
      cacheKey = null;
    },
  };
}

