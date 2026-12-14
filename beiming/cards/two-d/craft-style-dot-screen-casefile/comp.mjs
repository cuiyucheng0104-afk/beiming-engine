// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 halftone-dossier 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/halftone-dossier/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 网点案卷（bm/dot-screen-casefile）合成侧：10 秒纯代码短片《案卷 A 0917：未识别》，外加把任意画面印成网点案卷页的像素滤镜。
// 画法：奶黄档案纸打底 → 平涂专色与按密度场定点径的网点（两层不同网角，第二层正片叠底）→ 粗墨线角色（只有角色和手绘道具沸腾）
// → 逐字弹入的大标题与错位套印影 → 字幕条、档案角标 → 闪光、网点转场 → 整页乘上纸张斑驳、暗角与折痕 → 每两帧换一次的纸屑。
// 纯同构 ES 模块：不引宿主模块，不用随机数和时钟。

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, easeOutCubic, lerp, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import {
  CARD_ID, LAYOUT, PARAMS_SPEC, SCRIPT, STAGE, WIPE,
  evaluate, glyphPose, landSquash, wipeDotRadius,
} from './evaluate.mjs';

// 纸以外的专色：海蓝（套印影与网点）、芥黄（重点字与数字）、印章红由参数给；鲲自带两种青。
export const INKS = Object.freeze({
  cobalt: '#2C64B4',
  mustard: '#F0B429',
  cream: '#FFF6E4',
  kun: '#55A89C',
  kunDeep: '#2F7F78',
});

// 字体只认仓库 fonts/ 子集，不写回退字体栈。
export const FAMILY = Object.freeze({ sans: '"NotoSansSC"', brush: '"MaShanZheng"', num: '"Barlow"' });
const DEFAULT_WEIGHT = { sans: 900, brush: 400, num: 500 };
const fontOf = (kind, size, weight = DEFAULT_WEIGHT[kind]) => `${weight} ${Math.round(size)}px ${FAMILY[kind]}`;

const W0 = STAGE.w;
const H0 = STAGE.h;
const DEG = Math.PI / 180;

// ---------- 小工具 ----------

function scratchCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

/** 三次贝塞尔串采样成折线：spec = [起点, 控1, 控2, 终点, 控1, 控2, 终点, ...]。 */
function bezierLoop(spec, n) {
  const out = [];
  for (let k = 0; k + 3 < spec.length; k += 3) {
    const [a, b, c, d] = [spec[k], spec[k + 1], spec[k + 2], spec[k + 3]];
    for (let i = 0; i < n; i++) {
      const s = i / n;
      const m = 1 - s;
      const w0 = m * m * m, w1 = 3 * m * m * s, w2 = 3 * m * s * s, w3 = s * s * s;
      out.push([w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0], w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]]);
    }
  }
  return out;
}

/** 部件挂到身体上：绕锚点旋转并平移（单位坐标）。 */
function hinge(pts, ax, ay, rot) {
  const c = Math.cos(rot), s = Math.sin(rot);
  return pts.map(([x, y]) => [ax + x * c - y * s, ay + x * s + y * c]);
}

/** 单位坐标 → 页面坐标；带 boil 时沿轮廓加平滑抖动（只给角色和手绘道具用）。 */
function onPage(pts, pose, boil = null) {
  const { x, y, unit, rot = 0, sx = 1, sy = 1, flip = 1 } = pose;
  const c = Math.cos(rot), s = Math.sin(rot);
  return pts.map(([px, py], i) => {
    let lx = px * unit * sx * flip;
    let ly = py * unit * sy;
    if (boil) {
      lx += (valueNoise2d(i * 0.23, boil.tick * 3.7, boil.seed) - 0.5) * 2 * boil.amp;
      ly += (valueNoise2d(i * 0.23 + 57, boil.tick * 3.7, boil.seed) - 0.5) * 2 * boil.amp;
    }
    return [x + lx * c - ly * s, y + lx * s + ly * c];
  });
}
const pointOn = (ux, uy, pose) => onPage([[ux, uy]], pose)[0];

function tracePoly(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}

function inkShape(g, pts, fill, ink, lw) {
  tracePoly(g, pts);
  g.fillStyle = fill;
  g.fill();
  g.lineJoin = 'round';
  g.lineWidth = lw;
  g.strokeStyle = ink;
  g.stroke();
}

/** 墨被纸吃掉一点：在填色里撒少量纸色细点（随沸腾节拍换位）。 */
function inkBite(g, pts, tick, seed, n) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  g.save();
  tracePoly(g, pts);
  g.clip();
  g.fillStyle = INKS.cream;
  g.globalAlpha = 0.62;
  g.beginPath();
  for (let i = 0; i < n; i++) {
    const px = lerp(x0, x1, hash1d(i * 2 + 1, seed + tick * 131));
    const py = lerp(y0, y1, hash1d(i * 2 + 2, seed + tick * 131));
    const r = 0.5 + hash1d(i, seed + 7 + tick) * 1.0;
    g.moveTo(px + r, py);
    g.arc(px, py, r, 0, TAU);
  }
  g.fill();
  g.restore();
}

// ---------- 网点 ----------

const radialField = (cx, cy, R, pw = 1.2, k = 1) => (x, y) => k * Math.pow(clamp(1 - Math.hypot(x - cx, y - cy) / R), pw);
const ovalField = (cx, cy, rx, ry, pw = 1.2, k = 1) => (x, y) => k * Math.pow(clamp(1 - Math.hypot((x - cx) / rx, (y - cy) / ry)), pw);
const rampField = (ya, yb, da, db) => (x, y) => lerp(da, db, clamp((y - ya) / (yb - ya)));
const rimField = (k) => (x, y) => k * Math.pow(clamp(Math.hypot((x - W0 / 2) / W0, (y - H0 / 2) / H0) * 2.2 - 0.62), 1.5);

/** 一层网点：旋转的格点上画圆，点径 = 密度 × 网距 × dotReach（约 0.7 时相邻点连成实地）。 */
function dotScreen(g, { pitch, angleDeg, color, field, reach, box = [-60, -60, W0 + 120, H0 + 120], mode = 'source-over' }) {
  const ux = Math.cos(angleDeg * DEG), uy = Math.sin(angleDeg * DEG);
  const [bx, by, bw, bh] = box;
  const ox = bx + bw / 2, oy = by + bh / 2;
  const span = Math.ceil(Math.hypot(bw, bh) / (2 * pitch)) + 1;
  g.save();
  g.globalCompositeOperation = mode;
  g.fillStyle = color;
  g.beginPath();
  for (let i = -span; i <= span; i++) {
    for (let j = -span; j <= span; j++) {
      const x = ox + (i * ux - j * uy) * pitch;
      const y = oy + (i * uy + j * ux) * pitch;
      if (x < bx - pitch || x > bx + bw + pitch || y < by - pitch || y > by + bh + pitch) continue;
      const d = field(x, y);
      if (!(d > 0.04)) continue;
      const r = Math.min(d, 1) * pitch * reach;
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, TAU);
    }
  }
  g.fill();
  g.restore();
}

// ---------- 纸 ----------

/** 纸张乘法层：低频斑驳、逐像素细噪（略偏暖）、四角压暗、正中一道折痕。写 [r,g,b] 乘数到 out。 */
function paperTone(x, y, w, h, out) {
  const sx = (x * W0) / w, sy = (y * H0) / h;
  const mottle = valueNoise2d(sx / 22, sy / 22, 41) * 0.6 + valueNoise2d(sx / 74, sy / 74, 7) * 0.4;
  const base = 0.952 + mottle * 0.048 + (hash2d(x, y, 913) - 0.5) * 0.07;
  const v = clamp((Math.hypot(((sx - W0 / 2) / (W0 / 2)) * 0.9, ((sy - H0 / 2) / (H0 / 2)) * 0.75) - 0.35) / 0.85);
  const vig = v * v * 0.36;
  const fold = Math.abs(sx - (W0 / 2 + (sy - H0 / 2) * 0.004)) < 1.6 ? 0.92 : 1;
  out[0] = base * (1 - vig * 0.52) * fold;
  out[1] = base * (1 - vig * 0.6) * fold;
  out[2] = (base - 0.018) * (1 - vig * 0.68) * fold;
}

function bakePaperPixels(w, h) {
  const px = new Uint8ClampedArray(w * h * 4);
  const tone = [1, 1, 1];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      paperTone(x, y, w, h, tone);
      px[i] = tone[0] * 255;
      px[i + 1] = tone[1] * 255;
      px[i + 2] = tone[2] * 255;
      px[i + 3] = 255;
    }
  }
  return px;
}

/** 纸屑：每两帧换一批，浅色多、墨色少；返回 [x, y, r, 是否墨色]（设计坐标）。 */
export function grainSpecks(tick, count = 360) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const seed = 7001 + tick * 977;
    out.push([
      hash1d(i * 3, seed) * W0,
      hash1d(i * 3 + 1, seed) * H0,
      0.5 + hash1d(i * 3 + 2, seed) * 1.3,
      i % 6 === 0,
    ]);
  }
  return out;
}

// ---------- 字 ----------

/** 大标题逐字弹入，先压一层错位的套印影（叠底），再印主色。 */
function popTitle(g, text, { x, baseline, size, ink, shadow, offset, shadowMode = 'multiply', pops, kind = 'sans', tracking = 2 }) {
  g.font = fontOf(kind, size);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  let cx = x;
  Array.from(text).forEach((ch, i) => {
    const w = g.measureText(ch).width;
    const pose = glyphPose(pops ? pops[i] ?? 1 : 1);
    if (pose.visible && ch !== ' ') {
      g.save();
      g.translate(cx + w / 2, baseline + pose.dy);
      g.scale(pose.scale, pose.scale);
      if (shadow) {
        g.globalCompositeOperation = shadowMode;
        g.fillStyle = shadow;
        g.fillText(ch, -w / 2 + offset, offset);
        g.globalCompositeOperation = 'source-over';
      }
      g.fillStyle = ink;
      g.fillText(ch, -w / 2, 0);
      g.restore();
    }
    cx += w + tracking;
  });
}

/** 字幕条：深色圆角条 + 错位影，浅字，关键词用芥黄；夜景反过来。 */
function captionBar(g, st, parts, p, cy = 664, size = 28) {
  if (p <= 0) return;
  const ink = st.params.inkColor;
  const runs = parts.map(([text, role, kind = 'sans']) => ({ text, role, kind, size: kind === 'brush' ? size * 1.2 : size }));
  let total = 0;
  for (const r of runs) {
    g.font = fontOf(r.kind, r.size);
    r.w = g.measureText(r.text).width;
    total += r.w;
  }
  const padX = 22, h = size * 1.66, w = total + padX * 2;
  const e = easeOutBack(p, 1.6);
  g.save();
  g.translate(W0 / 2 + st.camera.shakeX * 0.6, cy + 26 * (1 - easeOutCubic(p)) + st.camera.shakeY * 0.6);
  g.rotate((-1.2 * (1 - p) - 0.6) * DEG);
  g.scale(lerp(0.8, 1, e), lerp(0.8, 1, e));
  g.fillStyle = st.dark ? INKS.mustard : INKS.cobalt;
  g.globalCompositeOperation = st.dark ? 'source-over' : 'multiply';
  g.beginPath();
  g.roundRect(-w / 2 + 5, -h / 2 + 5, w, h, 10);
  g.fill();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = st.dark ? INKS.cream : ink;
  g.beginPath();
  g.roundRect(-w / 2, -h / 2, w, h, 10);
  g.fill();
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  let x = -w / 2 + padX;
  for (const r of runs) {
    g.font = fontOf(r.kind, r.size);
    g.fillStyle = r.role === 'key' ? (st.dark ? INKS.cobalt : INKS.mustard) : (st.dark ? ink : INKS.cream);
    g.fillText(r.text, x, 1);
    x += r.w;
  }
  g.restore();
}

/** 芥黄大数字：先加粗填色，再在字形里套印一层红点（只落在字形上）。 */
function numeralPlate(g, text, size, reach, pitch, stampColor) {
  g.font = fontOf('num', size);
  const tw = g.measureText(text).width;
  const pad = Math.round(size * 0.08);
  const w = Math.ceil(tw + pad * 2), h = Math.ceil(size * 0.86 + pad * 2);
  const c = scratchCanvas(g, w, h);
  if (!c) return null;
  const x = c.getContext('2d');
  x.font = fontOf('num', size);
  x.textAlign = 'left';
  x.textBaseline = 'alphabetic';
  x.lineJoin = 'round';
  x.lineWidth = size * 0.06;
  x.fillStyle = INKS.mustard;
  x.strokeStyle = INKS.mustard;
  x.fillText(text, pad, h - pad);
  x.strokeText(text, pad, h - pad);
  dotScreen(x, { pitch, angleDeg: 20, color: stampColor, reach, field: rampField(0, h, 0.12, 0.62), box: [0, 0, w, h], mode: 'source-atop' });
  return { canvas: c, w, h, pad };
}

// ---------- 印章 ----------

/** 双线圆角框 + 粗字，再过一遍墨斑与毛边（只烤一次）。 */
function bakeStamp(g, text, color) {
  const size = 84, padX = 34, padY = 18, border = 11, m = 14;
  g.font = fontOf('sans', size);
  const tw = g.measureText(text).width;
  const w = Math.ceil(tw + padX * 2), h = Math.ceil(size * 1.08 + padY * 2);
  const cw = w + m * 2, ch = h + m * 2;
  const c = scratchCanvas(g, cw, ch);
  if (!c) return null;
  const x = c.getContext('2d');
  x.strokeStyle = color;
  x.fillStyle = color;
  x.lineWidth = border;
  x.beginPath();
  x.roundRect(m, m, w, h, 16);
  x.stroke();
  x.lineWidth = border * 0.35;
  x.beginPath();
  x.roundRect(m + border * 1.7, m + border * 1.7, w - border * 3.4, h - border * 3.4, 9);
  x.stroke();
  x.font = fontOf('sans', size);
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText(text, cw / 2, ch / 2 + size * 0.03);
  const img = x.getImageData(0, 0, cw, ch);
  const src = new Uint8ClampedArray(img.data);
  const d = img.data;
  for (let py = 0, i = 0; py < ch; py++) {
    for (let px = 0; px < cw; px++, i += 4) {
      const qx = Math.round(px + (valueNoise2d(px / 5, py / 5, 301) - 0.5) * 5);
      const qy = Math.round(py + (valueNoise2d(px / 5 + 31, py / 5, 301) - 0.5) * 5);
      const a = qx >= 0 && qy >= 0 && qx < cw && qy < ch ? src[(qy * cw + qx) * 4 + 3] : 0;
      const grain = valueNoise2d(px / 2.2, py / 2.2, 309);
      const holes = grain < 0.16 ? 0.2 : grain < 0.24 ? 0.7 : 1;
      const blot = 0.86 + 0.14 * valueNoise2d(px / 15, py / 15, 317);
      d[i + 3] = a * holes * blot;
    }
  }
  x.putImageData(img, 0, 0);
  return { canvas: c, w: cw, h: ch };
}

// ---------- 角色与道具（会沸腾） ----------

const KUN_BODY = bezierLoop([
  [-3.0, 0.15],
  [-3.0, -0.9], [-2.1, -1.4], [-0.9, -1.4],
  [0.3, -1.4], [1.2, -0.95], [1.95, -0.42],
  [2.2, -0.25], [2.35, -0.18], [2.45, -0.14],
  [2.5, 0.0], [2.5, 0.12], [2.45, 0.2],
  [2.2, 0.32], [1.8, 0.62], [1.3, 0.82],
  [0.4, 1.12], [-1.0, 1.25], [-1.9, 1.05],
  [-2.6, 0.9], [-3.0, 0.6], [-3.0, 0.15],
], 12);
const KUN_TAIL = bezierLoop([
  [0, -0.14],
  [0.4, -0.32], [0.75, -0.78], [1.08, -1.02],
  [0.98, -0.55], [0.82, -0.16], [0.74, 0.03],
  [0.82, 0.26], [0.98, 0.62], [1.08, 1.02],
  [0.75, 0.78], [0.4, 0.34], [0, 0.16],
  [-0.05, 0.05], [-0.05, -0.05], [0, -0.14],
], 8);
const KUN_DORSAL = bezierLoop([
  [-0.55, 0.14], [-0.25, -0.3], [0.15, -0.55], [0.6, -0.62],
  [0.45, -0.32], [0.4, -0.06], [0.5, 0.16],
  [0.1, 0.22], [-0.3, 0.22], [-0.55, 0.14],
], 8);
const KUN_FIN = bezierLoop([
  [0, 0], [0.3, 0.05], [0.68, 0.32], [0.92, 0.7],
  [0.5, 0.7], [0.15, 0.42], [0, 0],
], 8);
// 背上的深青斑点：[x, y, 半径]（单位坐标）
const KUN_SPOTS = [[-1.25, -1.0, 0.09], [-0.7, -1.12, 0.13], [-0.1, -1.08, 0.1], [0.45, -0.98, 0.14], [0.95, -0.72, 0.09], [-0.35, -0.72, 0.07], [0.2, -0.62, 0.08], [1.35, -0.5, 0.07], [-0.95, -0.7, 0.06]];
const KUN_FACE = bezierLoop([
  [-3.0, 0.15],
  [-3.0, -1.25], [-1.6, -1.7], [0, -1.7],
  [1.6, -1.7], [3.0, -1.25], [3.0, 0.15],
  [3.0, 1.15], [1.6, 1.5], [0, 1.5],
  [-1.6, 1.5], [-3.0, 1.15], [-3.0, 0.15],
], 12);

function glossyEye(g, cx, cy, rx, ry, open, closed, ink, lw) {
  if (closed) {
    g.beginPath();
    g.arc(cx, cy + ry * 0.35, rx * 1.1, Math.PI * 1.12, Math.PI * 1.88);
    g.lineCap = 'round';
    g.lineWidth = lw;
    g.strokeStyle = ink;
    g.stroke();
    return;
  }
  const o = Math.max(0.08, open);
  g.save();
  g.translate(cx, cy);
  g.scale(1, o);
  g.beginPath();
  g.ellipse(0, 0, rx, ry, 0, 0, TAU);
  g.fillStyle = ink;
  g.fill();
  if (o > 0.5) {
    g.fillStyle = INKS.cream;
    g.beginPath();
    g.arc(-rx * 0.3, -ry * 0.36, rx * 0.36, 0, TAU);
    g.fill();
    g.beginPath();
    g.arc(rx * 0.32, ry * 0.3, rx * 0.16, 0, TAU);
    g.fill();
  }
  g.restore();
}

function strokeLine(g, pts, ink, lw) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = lw;
  g.strokeStyle = ink;
  g.stroke();
}

/** 侧身的鲲：圆头朝左（flip=-1 朝右），粗墨线、平涂青、奶白肚、背上一片海蓝网点。 */
function drawKun(g, st, pose, { eyeOpen = 1, closed = false, t = 0, lw = 5, shade = true, pitch, reach }) {
  const ink = st.params.inkColor;
  const boil = { tick: st.boilTick, amp: 2.2, seed: 11 };
  const sway = Math.sin(t * 3.1) * 0.13;
  const flap = 0.15 + Math.sin(t * 5.2) * 0.22;
  const tail = onPage(hinge(KUN_TAIL, 2.33, 0.03, sway), pose, { ...boil, seed: 13 });
  const dorsal = onPage(hinge(KUN_DORSAL, 0.2, -1.3, 0), pose, { ...boil, seed: 17 });
  const fin = onPage(hinge(KUN_FIN, -1.15, 0.5, flap), pose, { ...boil, seed: 19 });
  const body = onPage(KUN_BODY, pose, boil);
  inkShape(g, tail, INKS.kunDeep, ink, lw);
  inkShape(g, dorsal, INKS.kunDeep, ink, lw);
  tracePoly(g, body);
  g.fillStyle = INKS.kun;
  g.fill();
  g.save();
  tracePoly(g, body);
  g.clip();
  const belly = pointOn(-0.7, 1.15, pose);
  g.beginPath();
  g.ellipse(belly[0], belly[1], 2.4 * pose.unit, 0.62 * pose.unit * (pose.sy ?? 1), pose.rot ?? 0, 0, TAU);
  g.fillStyle = INKS.cream;
  g.fill();
  if (shade) {
    const top = pointOn(0.4, -1.4, pose);
    dotScreen(g, {
      pitch, reach, angleDeg: 15, color: INKS.cobalt, mode: 'multiply',
      field: ovalField(top[0], top[1], 3.2 * pose.unit, 1.3 * pose.unit, 1.1, 0.75),
      box: [top[0] - 3.4 * pose.unit, top[1] - 1.4 * pose.unit, 6.8 * pose.unit, 3 * pose.unit],
    });
  }
  g.fillStyle = INKS.kunDeep;
  for (const [sx, sy, sr] of KUN_SPOTS) {
    const q = pointOn(sx, sy, pose);
    g.beginPath();
    g.arc(q[0], q[1], sr * pose.unit, 0, TAU);
    g.fill();
  }
  inkBite(g, body, st.boilTick, 29, Math.round(pose.unit * 3.6));
  g.restore();
  tracePoly(g, body);
  g.lineJoin = 'round';
  g.lineWidth = lw;
  g.strokeStyle = ink;
  g.stroke();
  // 鳃线、嘴、眼、胸鳍
  const gill = [];
  for (let k = 0; k <= 8; k++) {
    const a = -0.75 + (1.5 * k) / 8;
    gill.push([-2.3 + Math.cos(a) * 0.62, 0.15 + Math.sin(a) * 0.62]);
  }
  strokeLine(g, onPage(gill, pose, { ...boil, seed: 31 }), ink, lw * 0.7);
  strokeLine(g, onPage([[-2.93, 0.42], [-2.75, 0.56], [-2.55, 0.6], [-2.36, 0.48]], pose, { ...boil, seed: 37 }), ink, lw * 0.7);
  const eye = pointOn(-2.15, -0.22, pose);
  glossyEye(g, eye[0], eye[1], 0.17 * pose.unit, 0.21 * pose.unit, eyeOpen, closed, ink, lw * 0.8);
  inkShape(g, fin, INKS.kunDeep, ink, lw * 0.85);
}

/** 正脸的鲲（证物照里的大头）：两只大眼隔得很开。 */
function drawKunFace(g, st, pose, { eyeOpen, pitch, reach }) {
  const ink = st.params.inkColor;
  const boil = { tick: st.boilTick, amp: 2.2, seed: 41 };
  const face = onPage(KUN_FACE, pose, boil);
  tracePoly(g, face);
  g.fillStyle = INKS.kun;
  g.fill();
  g.save();
  tracePoly(g, face);
  g.clip();
  const ys = face.map((p) => p[1]);
  dotScreen(g, {
    pitch, reach, angleDeg: 15, color: INKS.cobalt, mode: 'multiply',
    field: rampField(Math.min(...ys), Math.max(...ys), 0.1, 0.72),
    box: [pose.x - 3.2 * pose.unit, pose.y - 1.9 * pose.unit, 6.4 * pose.unit, 3.6 * pose.unit],
  });
  const jaw = pointOn(0, 1.28, pose);
  g.beginPath();
  g.ellipse(jaw[0], jaw[1], 2.3 * pose.unit, 0.78 * pose.unit, pose.rot, 0, TAU);
  g.fillStyle = INKS.cream;
  g.fill();
  g.fillStyle = INKS.kunDeep;
  for (const [sx, sy, sr] of [[-0.6, -1.3, 0.1], [0, -1.42, 0.13], [0.6, -1.3, 0.1], [-0.3, -1.05, 0.07], [0.32, -1.05, 0.07]]) {
    const q = pointOn(sx, sy, pose);
    g.beginPath();
    g.arc(q[0], q[1], sr * pose.unit, 0, TAU);
    g.fill();
  }
  inkBite(g, face, st.boilTick, 47, 420);
  g.restore();
  tracePoly(g, face);
  g.lineJoin = 'round';
  g.lineWidth = 5;
  g.strokeStyle = ink;
  g.stroke();
  const smile = [];
  for (let k = 0; k <= 10; k++) {
    const a = Math.PI * (0.2 + 0.6 * (k / 10));
    smile.push([Math.cos(a) * 0.62, 0.66 + Math.sin(a) * 0.34]);
  }
  strokeLine(g, onPage(smile, pose, { ...boil, seed: 53 }), ink, 4.5);
  for (const side of [-1, 1]) {
    const e = pointOn(side * LAYOUT.eyeCard.eyeDx, LAYOUT.eyeCard.eyeDy, pose);
    glossyEye(g, e[0], e[1], 0.36 * pose.unit, 0.44 * pose.unit, eyeOpen, false, ink, 4);
  }
}

function drawBoat(g, st, x, y, rock) {
  const ink = st.params.inkColor;
  const pose = { x, y, unit: 30, rot: rock };
  const boil = { tick: st.boilTick, amp: 1.4, seed: 61 };
  strokeLine(g, onPage([[0.1, 0], [0.1, -1.7]], pose, boil), ink, 3);
  inkShape(g, onPage([[0.15, -1.6], [0.95, -0.4], [0.15, -0.35]], pose, { ...boil, seed: 62 }), INKS.cream, ink, 3);
  inkShape(g, onPage([[0.1, -1.7], [-0.45, -1.52], [0.1, -1.36]], pose, { ...boil, seed: 63 }), st.params.stampColor, ink, 2.5);
  inkShape(g, onPage([[-0.85, -0.55], [-0.2, -0.55], [-0.2, 0], [-0.85, 0]], pose, { ...boil, seed: 64 }), INKS.cream, ink, 3);
  inkShape(g, onPage([[-1.4, 0], [1.4, 0], [1.05, 0.55], [-1.1, 0.55]], pose, { ...boil, seed: 65 }), INKS.mustard, ink, 3.5);
}

/** 警示星芒 + 代码画的感叹号（字体子集里没有感叹号）。 */
function drawBurst(g, st, x, y, p) {
  if (p <= 0) return;
  const ink = st.params.inkColor;
  const s = easeOutBack(p, 1.8);
  const pts = [];
  for (let i = 0; i < 36; i++) {
    const a = (i / 36) * TAU - Math.PI / 2;
    const r = i % 2 === 0 ? 1 : 0.68;
    pts.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  const pose = { x, y, unit: 66 * s, rot: -0.12 };
  inkShape(g, onPage(pts, pose, { tick: st.boilTick, amp: 1.8, seed: 71 }), INKS.mustard, ink, 4);
  const red = st.params.stampColor;
  const bar = onPage([[-0.11, -0.5], [0.11, -0.5], [0.07, 0.18], [-0.07, 0.18]], pose);
  inkShape(g, bar, red, red, 1);
  const dot = pointOn(0, 0.38, pose);
  g.beginPath();
  g.arc(dot[0], dot[1], 0.1 * pose.unit, 0, TAU);
  g.fillStyle = red;
  g.fill();
}

function drawMoon(g, st, x, y, r) {
  const d = -0.5, r2 = 0.92;
  const ix = (d * d + 1 - r2 * r2) / (2 * d);
  const iy = Math.sqrt(1 - ix * ix);
  const a = Math.atan2(iy, ix), b = Math.atan2(iy, ix - d);
  const pts = [];
  for (let k = 0; k <= 24; k++) {
    const th = -a + (2 * a * k) / 24;
    pts.push([Math.cos(th), Math.sin(th)]);
  }
  for (let k = 0; k <= 24; k++) {
    const th = b - (2 * b * k) / 24;
    pts.push([d + r2 * Math.cos(th), r2 * Math.sin(th)]);
  }
  inkShape(g, onPage(pts, { x, y, unit: r, rot: -0.35 }, { tick: st.boilTick, amp: 1.5, seed: 81 }), INKS.cream, st.params.inkColor, 4);
}

function sparkle(g, x, y, r, color) {
  g.beginPath();
  g.moveTo(x, y - r);
  g.quadraticCurveTo(x, y, x + r, y);
  g.quadraticCurveTo(x, y, x, y + r);
  g.quadraticCurveTo(x, y, x - r, y);
  g.quadraticCurveTo(x, y, x, y - r);
  g.fillStyle = color;
  g.fill();
}

// ---------- 四页 ----------

function pageAlert(g, st, kit) {
  const { params: p, t, page } = st;
  const ink = p.inkColor;
  const hy = LAYOUT.horizonY;
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 15, color: INKS.cobalt, mode: 'multiply', field: rampField(hy, H0, 0.3, 0.86), box: [-60, hy, W0 + 120, H0 - hy + 80] });
  const sx = lerp(990, 860, page.shadow);
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 70, color: ink, mode: 'multiply', field: ovalField(sx, 572, 120 + 250 * page.shadow, 58 + 70 * page.shadow, 1.15, 0.98 * page.shadow), box: [-60, hy, W0 + 120, H0 - hy + 80] });
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 40, color: p.stampColor, mode: 'multiply', field: radialField(0, H0, 330, 1.3, 0.95) });
  strokeLine(g, [[-60, hy], [W0 + 60, hy]], ink, 3);
  for (let k = 0; k < 7; k++) {
    const wx = 120 + k * 170 + Math.sin(t * 2 + k) * 6;
    strokeLine(g, [[wx, hy + 22 + (k % 2) * 14], [wx + 26, hy + 16 + (k % 2) * 14], [wx + 52, hy + 22 + (k % 2) * 14]], ink, 2.5);
  }
  drawBoat(g, st, LAYOUT.boat.x, LAYOUT.boat.y + Math.sin(t * 3.2) * 3, Math.sin(t * 2.1) * 0.07);
  drawBurst(g, st, LAYOUT.burst.x, LAYOUT.burst.y, page.burst);
  popTitle(g, SCRIPT.alertTitle, { x: 66, baseline: 262, size: 134, ink, shadow: INKS.mustard, offset: p.misregPx, pops: page.title });
}

function pageEye(g, st, kit) {
  const { params: p, page } = st;
  const ink = p.inkColor;
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 40, color: p.stampColor, mode: 'multiply', field: radialField(0, H0, 320, 1.3, 0.9) });
  const num = kit.numeral01;
  if (num && page.numeral > 0) {
    const lift = (1 - easeOutBack(page.numeral, 1.5)) * 640;
    g.drawImage(num.canvas, W0 - num.w * 0.8, H0 + 10 - num.h + lift);
  }
  const c = LAYOUT.eyeCard;
  if (page.card > 0) {
    const lift = (1 - easeOutBack(page.card, 1.5)) * 560;
    const cy = c.cy + lift;
    const tilt = c.tiltDeg * DEG;
    g.save();
    g.translate(c.cx, cy);
    g.rotate(tilt);
    g.fillStyle = INKS.cream;
    g.beginPath();
    g.rect(-c.w / 2, -c.h / 2, c.w, c.h);
    g.fill();
    g.restore();
    g.save();
    g.translate(c.cx, cy);
    g.rotate(tilt);
    g.beginPath();
    g.rect(-c.w / 2 + 12, -c.h / 2 + 12, c.w - 24, c.h - 24);
    g.restore();
    g.save();
    g.clip();
    const pose = { x: c.cx, y: cy, unit: c.unit, rot: tilt };
    drawKunFace(g, st, pose, { eyeOpen: page.eyeOpen, pitch: kit.pitch, reach: kit.reach });
    if (page.caliper > 0) {
      const half = LAYOUT.eyeCard.eyeDx * page.caliper;
      const yy = LAYOUT.eyeCard.eyeDy - 0.95;
      const a = pointOn(-half, yy, pose), b = pointOn(half, yy, pose);
      strokeLine(g, [a, b], ink, 3);
      for (const [q, dir] of [[a, 1], [b, -1]]) {
        strokeLine(g, [[q[0], q[1] - 12], [q[0], q[1] + 12]], ink, 3);
        strokeLine(g, [[q[0] + dir * 14, q[1] - 7], [q[0], q[1]], [q[0] + dir * 14, q[1] + 7]], ink, 3);
      }
      if (page.tag > 0) {
        const m = pointOn(0, yy, pose);
        const s = easeOutBack(page.tag, 1.8);
        g.save();
        g.translate(m[0], m[1] - 2);
        g.rotate(tilt);
        g.scale(s, s);
        g.font = fontOf('num', 30);
        const tw = g.measureText(SCRIPT.eyeTag).width;
        g.fillStyle = ink;
        g.beginPath();
        g.roundRect(-tw / 2 - 12, -21, tw + 24, 40, 8);
        g.fill();
        g.fillStyle = INKS.mustard;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(SCRIPT.eyeTag, 0, 1);
        g.restore();
      }
    }
    g.restore();
    g.save();
    g.translate(c.cx, cy);
    g.rotate(tilt);
    g.lineWidth = 4;
    g.strokeStyle = ink;
    g.strokeRect(-c.w / 2, -c.h / 2, c.w, c.h);
    g.strokeRect(-c.w / 2 + 12, -c.h / 2 + 12, c.w - 24, c.h - 24);
    g.rotate(5 * DEG);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = INKS.mustard;
    g.fillRect(-52, -c.h / 2 - 16, 104, 30);
    g.restore();
  }
  popTitle(g, SCRIPT.eyeTitle, { x: 66, baseline: 214, size: 112, ink, shadow: INKS.cobalt, offset: p.misregPx, pops: page.title });
}

function pageVoyage(g, st, kit) {
  const { params: p, t, page } = st;
  const ink = p.inkColor;
  const nightDot = kit.nightDot;
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 30, color: nightDot, field: rampField(360, H0, 0.18, 0.8) });
  for (let i = 0; i < 26; i++) {
    const x = hash1d(i, 501) * W0, y = 40 + hash1d(i, 503) * 300;
    const tw = 0.55 + 0.45 * Math.sin(t * 6 + i * 1.7);
    sparkle(g, x, y, (3 + hash1d(i, 505) * 5) * tw, INKS.cream);
  }
  drawMoon(g, st, 1096, 136, 50);
  // 航线：一串点沿弧线铺开，鲲游在最前端
  const A = [120, 560], C = [540, 130], B = [1140, 330];
  const at = (s) => [(1 - s) ** 2 * A[0] + 2 * (1 - s) * s * C[0] + s * s * B[0], (1 - s) ** 2 * A[1] + 2 * (1 - s) * s * C[1] + s * s * B[1]];
  g.fillStyle = INKS.cream;
  g.beginPath();
  const n = Math.floor(page.route * 64);
  for (let k = 0; k <= n; k++) {
    const [x, y] = at(k / 64);
    g.moveTo(x + 3.4, y);
    g.arc(x, y, 3.4, 0, TAU);
  }
  g.fill();
  if (page.route > 0) {
    const [hx, hy] = at(page.route);
    const [nx, ny] = at(Math.min(1, page.route + 0.01));
    const ang = Math.atan2(ny - hy, nx - hx);
    drawKun(g, st, { x: hx, y: hy - 4, unit: 24, flip: -1, rot: ang }, { t, lw: 3.5, shade: false });
  }
  // 计数大字
  const plate = numeralPlate(g, String(page.count), 150, kit.reach, Math.max(8, kit.pitch * 0.8), p.stampColor);
  if (plate) {
    const [sxq, syq] = landSquash(page.landAge, 0.16);
    const right = 1110, base = 560;
    g.save();
    g.translate(right, base);
    g.scale(sxq, syq);
    g.drawImage(plate.canvas, -plate.w + plate.pad, -plate.h + plate.pad);
    g.restore();
  }
  g.font = fontOf('num', 58);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = INKS.cream;
  g.fillText(SCRIPT.voyageUnit, 1124, 556);
  popTitle(g, SCRIPT.voyageTitle, { x: 66, baseline: 200, size: 122, ink: INKS.cream, shadow: INKS.mustard, shadowMode: 'source-over', offset: p.misregPx, pops: page.title });
}

function pageMugshot(g, st, kit) {
  const { params: p, t, page } = st;
  const ink = p.inkColor;
  dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 20, color: INKS.cobalt, mode: 'multiply', field: radialField(LAYOUT.kun.x, LAYOUT.kun.y, 370, 1.1, 0.8 + 0.3 * page.bloom) });
  if (page.bloom > 0) {
    dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 65, color: INKS.mustard, mode: 'multiply', field: radialField(LAYOUT.kun.x, LAYOUT.kun.y, 120 + 220 * page.bloom, 1.2, 0.8 * page.bloom) });
  }
  const tension = page.caption.which === 'scan' ? clamp((t - 7.6) / 0.9) : 0;
  if (tension > 0) {
    dotScreen(g, { pitch: kit.pitch, reach: kit.reach, angleDeg: 45, color: ink, mode: 'multiply', field: rimField(tension) });
  }
  // 身高尺，单位是公里
  g.font = fontOf('num', 21);
  g.textBaseline = 'middle';
  LAYOUT.rulerY.forEach((y, i) => {
    strokeLine(g, [[92, y], [W0 - 92, y]], kit.paleInk, 2.5);
    if (i < LAYOUT.rulerY.length - 1) strokeLine(g, [[92, y + 47.5], [W0 - 92, y + 47.5]], kit.paleInk, 1.2);
    g.fillStyle = ink;
    g.textAlign = 'right';
    g.fillText(SCRIPT.rulerMarks[i], 80, y);
    g.textAlign = 'left';
    g.fillText(SCRIPT.rulerMarks[i], W0 - 80, y);
  });
  g.textAlign = 'left';
  g.fillText(SCRIPT.rulerUnit, W0 - 80, LAYOUT.rulerY[0] - 30);
  const k = LAYOUT.kun;
  const breathe = 1 + 0.02 * Math.sin(t * 2.6);
  drawKun(g, st, { x: k.x, y: k.y, unit: k.unit, sx: 1 / Math.sqrt(breathe), sy: breathe }, { eyeOpen: page.eyeOpen, closed: page.squint, t, pitch: kit.pitch, reach: kit.reach });
  // 左栏：两件样品的结论
  SCRIPT.profile.forEach(([label, value], i) => {
    const pose = glyphPose(page.profile[i], 30);
    if (!pose.visible) return;
    const y0 = 186 + i * 95;
    g.save();
    g.translate(132, y0 + pose.dy);
    g.scale(pose.scale, pose.scale);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.font = fontOf('sans', 22, 700);
    g.fillStyle = INKS.cobalt;
    g.fillText(label, 0, 0);
    g.font = fontOf('num', 46);
    g.fillStyle = ink;
    g.fillText(value, 0, 48);
    g.restore();
  });
  // 名牌
  if (page.plate > 0) {
    const pl = LAYOUT.plate;
    const lift = (1 - easeOutBack(page.plate, 1.5)) * 320;
    g.save();
    g.translate(pl.x, pl.y + lift);
    g.rotate(pl.tiltDeg * DEG);
    g.globalCompositeOperation = 'multiply';
    g.fillStyle = INKS.cobalt;
    g.beginPath();
    g.roundRect(-pl.w / 2 + 6, -pl.h / 2 + 6, pl.w, pl.h, 12);
    g.fill();
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = ink;
    g.beginPath();
    g.roundRect(-pl.w / 2, -pl.h / 2, pl.w, pl.h, 12);
    g.fill();
    g.fillStyle = INKS.cream;
    for (const bx of [-pl.w / 2 + 22, pl.w / 2 - 22]) {
      g.beginPath();
      g.arc(bx, -pl.h / 2 + 20, 6, 0, TAU);
      g.fill();
    }
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = fontOf('brush', 62);
    g.fillText(SCRIPT.plateName, 0, 16);
    g.font = fontOf('num', 22);
    g.fillStyle = INKS.mustard;
    g.fillText(SCRIPT.plateCode, 0, 42);
    g.restore();
  }
  // 印章
  const sp = page.stamp;
  if (sp.visible && kit.stamp) {
    const s = LAYOUT.stamp;
    g.save();
    g.translate(s.x, s.y);
    g.rotate(s.tiltDeg * DEG);
    g.scale(sp.scale, sp.scale);
    g.globalAlpha = sp.alpha;
    g.drawImage(kit.stamp.canvas, -kit.stamp.w / 2, -kit.stamp.h / 2);
    g.restore();
  }
}

const PAGES = { alert: pageAlert, eye: pageEye, voyage: pageVoyage, mugshot: pageMugshot };

// ---------- 角标、闪光、转场、纸屑 ----------

function drawHud(g, st) {
  const ink = st.params.inkColor;
  const fg = st.dark ? INKS.cream : ink;
  g.save();
  g.lineWidth = 2;
  g.strokeStyle = fg;
  g.beginPath();
  g.moveTo(40, 30);
  g.lineTo(48, 30);
  g.lineTo(51, 33);
  g.lineTo(62, 33);
  g.lineTo(62, 47);
  g.lineTo(40, 47);
  g.closePath();
  g.stroke();
  g.font = fontOf('num', 21);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = fg;
  g.fillText(SCRIPT.caseNo, 70, 47);
  const [head, ...rest] = st.shot.chip.split(' · ');
  const tail = rest.length ? ` · ${rest.join(' · ')}` : '';
  g.font = fontOf('sans', 17, 800);
  const hw = g.measureText(head).width;
  const tw = tail ? g.measureText(tail).width : 0;
  g.fillStyle = st.dark ? INKS.cream : ink;
  g.beginPath();
  g.roundRect(40, 57, hw + tw + 22, 29, 6);
  g.fill();
  g.textBaseline = 'middle';
  g.fillStyle = st.dark ? INKS.cobalt : INKS.mustard;
  g.fillText(head, 51, 72);
  if (tail) {
    g.fillStyle = st.dark ? ink : INKS.cream;
    g.fillText(tail, 51 + hw, 72);
  }
  g.font = fontOf('num', 21);
  const dw = g.measureText(SCRIPT.date).width;
  const bx = W0 - 40 - (dw + 46);
  g.strokeStyle = fg;
  g.lineWidth = 2.5;
  g.beginPath();
  g.roundRect(bx, 28, dw + 46, 36, 8);
  g.stroke();
  if (st.rec) {
    g.fillStyle = st.params.stampColor;
    g.beginPath();
    g.arc(bx + 18, 46, 6.5, 0, TAU);
    g.fill();
  }
  g.fillStyle = fg;
  g.fillText(SCRIPT.date, bx + 32, 47);
  g.restore();
}

function drawWipe(g, st) {
  const w = st.wipe;
  if (!w) return;
  g.save();
  g.fillStyle = w.ink === 'ink' ? st.params.inkColor : INKS.mustard;
  g.beginPath();
  const cell = WIPE.cell;
  for (let y = 0; y <= H0 + cell; y += cell) {
    for (let x = 0; x <= W0 + cell; x += cell) {
      const r = wipeDotRadius(x, y, w.s);
      if (r <= 0.2) continue;
      g.moveTo(x + r, y);
      g.arc(x, y, r, 0, TAU);
    }
  }
  g.fill();
  g.restore();
}

function drawGrain(g, st) {
  const specks = grainSpecks(st.grainTick);
  g.save();
  g.globalAlpha = 0.72;
  g.fillStyle = INKS.cream;
  g.beginPath();
  for (const [x, y, r, dark] of specks) if (!dark) { g.moveTo(x + r, y); g.arc(x, y, r, 0, TAU); }
  g.fill();
  g.globalAlpha = 0.3;
  g.fillStyle = st.params.inkColor;
  g.beginPath();
  for (const [x, y, r, dark] of specks) if (dark) { g.moveTo(x + r, y); g.arc(x, y, r * 0.8, 0, TAU); }
  g.fill();
  g.restore();
}

// ---------- 像素滤镜：任意画面 → 网点案卷页 ----------

function cellDistance(x, y, c, s, pitch) {
  const u = (x * c + y * s) / pitch;
  const v = (y * c - x * s) / pitch;
  return Math.hypot(u - Math.round(u), v - Math.round(v)) * pitch;
}

function hueOf(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx === mn) return 0;
  const d = mx - mn;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * 把画面印成网点案卷页：纸色打底；有彩度的地方按色相挑一种专色，在 70° 网上按彩度定点径；
 * 暗部用墨色在 15° 网上按暗度定点径（两层都正片叠底）；最后乘纸张斑驳暗角、撒纸屑。
 */
export function printScreen(rgba, size, st) {
  const [w, h] = checkRgba(rgba, size, CARD_ID);
  const p = st.params;
  const paper = parseHexColor(p.paperColor);
  const ink = parseHexColor(p.inkColor);
  const spots = [INKS.cobalt, INKS.mustard, p.stampColor].map((c) => {
    const rgb = parseHexColor(c);
    return { rgb, hue: hueOf(...rgb) };
  });
  const pitch = Math.max(3, (p.screenPitchPx * w) / W0);
  const reach = p.dotReach;
  const kc = Math.cos(15 * DEG), ks = Math.sin(15 * DEG);
  const sc = Math.cos(70 * DEG), ss = Math.sin(70 * DEG);
  const out = new Uint8ClampedArray(rgba.length);
  const tone = [1, 1, 1];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const L = rgbLuma(r, g, b);
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const sat = mx > 0 ? (mx - mn) / mx : 0;
      let cr = paper[0], cg = paper[1], cb = paper[2];
      if (sat > 0.18) {
        const hu = hueOf(r, g, b);
        let best = spots[0], bestD = 999;
        for (const s of spots) {
          const d = Math.min(Math.abs(hu - s.hue), 360 - Math.abs(hu - s.hue));
          if (d < bestD) { bestD = d; best = s; }
        }
        const dS = clamp((sat - 0.18) / 0.55);
        if (cellDistance(x, y, sc, ss, pitch) < dS * pitch * reach) {
          cr = (cr * best.rgb[0]) / 255; cg = (cg * best.rgb[1]) / 255; cb = (cb * best.rgb[2]) / 255;
        }
      }
      const dK = clamp((0.72 - L) / 0.6);
      if (L < 0.1 || cellDistance(x, y, kc, ks, pitch) < dK * pitch * reach) {
        cr = (cr * ink[0]) / 255; cg = (cg * ink[1]) / 255; cb = (cb * ink[2]) / 255;
      }
      paperTone(x, y, w, h, tone);
      out[i] = cr * tone[0];
      out[i + 1] = cg * tone[1];
      out[i + 2] = cb * tone[2];
      out[i + 3] = rgba[i + 3];
    }
  }
  const cream = parseHexColor(INKS.cream);
  const sxk = w / W0, syk = h / H0;
  for (const [gx, gy, gr, dark] of grainSpecks(st.grainTick, Math.max(24, Math.round((w * h) / 2600)))) {
    const cx = Math.floor(gx * sxk), cy = Math.floor(gy * syk);
    const rr = Math.max(0, Math.ceil(gr * Math.max(sxk, syk)) - 1);
    const col = dark ? ink : cream;
    const a = dark ? 0.3 : 0.72;
    for (let yy = cy - rr; yy <= cy + rr; yy++) {
      for (let xx = cx - rr; xx <= cx + rr; xx++) {
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = (yy * w + xx) * 4;
        const mixed = mixRgb([out[j], out[j + 1], out[j + 2]], col, a);
        out[j] = mixed[0]; out[j + 1] = mixed[1]; out[j + 2] = mixed[2];
      }
    }
  }
  return out;
}

// ---------- 入口 ----------

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  let paperCache = null;
  let kitCache = null;

  function paperLayer(g, w, h) {
    if (paperCache && paperCache.w === w && paperCache.h === h) return paperCache.canvas;
    const c = scratchCanvas(g, w, h);
    if (!c) return null;
    const x = c.getContext('2d');
    const img = x.createImageData(w, h);
    img.data.set(bakePaperPixels(w, h));
    x.putImageData(img, 0, 0);
    paperCache = { w, h, canvas: c };
    return c;
  }

  function kitFor(g, p) {
    if (kitCache) return kitCache;
    const pitch = p.screenPitchPx;
    kitCache = {
      pitch,
      reach: p.dotReach,
      paleInk: `rgb(${mixRgb(parseHexColor(p.paperColor), parseHexColor(p.inkColor), 0.42).join(',')})`,
      nightDot: `rgb(${mixRgb(parseHexColor(p.inkColor), parseHexColor(INKS.cobalt), 0.55).join(',')})`,
      numeral01: numeralPlate(g, SCRIPT.eyeNumeral, 470, p.dotReach, pitch, p.stampColor),
      stamp: bakeStamp(g, SCRIPT.stamp, p.stampColor),
    };
    return kitCache;
  }

  function renderCanvas(ctx2d, size, state) {
    const st = state?.cardId === CARD_ID ? state : lastState;
    if (!st) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before renderCanvas()`);
    const [W, H] = size;
    const kx = W / W0, ky = H / H0;
    const g = ctx2d;
    const p = st.params;
    const kit = kitFor(g, p);
    g.save();
    g.setTransform(kx, 0, 0, ky, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = st.dark ? p.inkColor : p.paperColor;
    g.fillRect(-20, -20, W0 + 40, H0 + 40);
    const cam = st.camera;
    g.save();
    g.translate(W0 / 2 + cam.shakeX, H0 / 2 + cam.shakeY);
    g.scale(cam.zoom, cam.zoom);
    g.translate(-cam.fx, -cam.fy);
    PAGES[st.shot.key](g, st, kit);
    g.restore();
    const pg = st.page;
    if (st.shot.key === 'alert') captionBar(g, st, SCRIPT.alertCaption, pg.caption);
    if (st.shot.key === 'eye') captionBar(g, st, SCRIPT.eyeCaption, pg.caption);
    if (st.shot.key === 'voyage') captionBar(g, st, SCRIPT.voyageCaption, pg.caption);
    if (st.shot.key === 'mugshot') captionBar(g, st, pg.caption.which === 'done' ? SCRIPT.doneCaption : SCRIPT.scanCaption, pg.caption.p);
    drawHud(g, st);
    if (st.flash > 0) {
      g.fillStyle = '#FFFFFF';
      g.globalAlpha = st.flash;
      g.fillRect(-20, -20, W0 + 40, H0 + 40);
      g.globalAlpha = 1;
    }
    drawWipe(g, st);
    const paper = paperLayer(g, W, H);
    if (paper) {
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'multiply';
      g.drawImage(paper, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.setTransform(kx, 0, 0, ky, 0, 0);
    }
    drawGrain(g, st);
    g.restore();
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
        return printScreen(rgba, size, lastState);
      },
    },
    dispose() {
      paperCache = null;
      kitCache = null;
      lastState = null;
    },
  };
}

