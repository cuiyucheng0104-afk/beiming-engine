// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 brick-toy 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/brick-toy/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 颗粒积木定格 · 合成侧：自投影画家算法 + 分层景深，在真实木桌上画亮面凸点积木。
// 纯同构模块：renderCanvas 只用 Canvas2D，process 是逐像素调色。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BLOWHOLE, BOAT, BRICK_H, FISHER_FEET, PILE_AT, PLATE_H, SEA_RECT, SEA_TOP, evaluate, seatY,
} from './evaluate.mjs';

/** 屏上全部文字：只能用仓库字体子集里有的字（自测逐字核对）。 */
export const SCREEN_TEXT = Object.freeze({ title: '北冥', tag: '概念样片' });

const STUD_R = 0.24;
const STUD_H = 0.18;
const WALL_Z = -120;
const DESK = Object.freeze({ x0: -170, x1: 170, z0: WALL_Z, z1: 110 });
const PLANK = 13;
const COC_LEVELS = [0, 1.5, 3, 5, 8, 12, 18];
const SEP_EPS = 0.06;
const WHITE = [255, 253, 248];

const hexes = {
  belly: '#f1f0ea', hide: '#1d55a8', back: '#163c7c', spot: '#8fd6ef', sea: '#3f8fd2',
  hull: '#c3291f', cabin: '#efeee8', lamp: '#f4c531', coat: '#ec7a1c', skin: '#e2a878',
  legs: '#26375a', hip: '#8c9296', hat: '#d8b878', rod: '#40464c', water: '#7fd0ee', foam: '#e3f4fa',
  wood: '#b18a60', woodDark: '#7f5d3c', wallTop: '#5f5c57', wallLow: '#a8a39a', mug: '#d9d3c6',
  coffee: '#3a2a20', pages: '#e8e1cd', bookA: '#8b4b40', bookB: '#4c5e72', bookC: '#6d7350',
  pencil: '#d2a43e', pencilWood: '#e0c39a', graphite: '#3a3a3a', ferrule: '#a9adb0', eraser: '#c98a86',
};
const RGB = Object.freeze(Object.fromEntries(Object.entries(hexes).map(([k, v]) => [k, parseHexColor(v)])));
const PILE_TINTS = ['hull', 'lamp', 'pileGreen', 'cabin', 'coat', 'hide', 'pileLime'];
const PILE_RGB = { ...RGB, pileGreen: parseHexColor('#2b8a4c'), pileLime: parseHexColor('#9bc53d') };

// 布光：左上前方暖白主光、右后偏冷补光、正前上方柔光箱（只决定亮面高光的落点和强弱）。
const KEY = vec3.norm([-0.52, 0.76, 0.4]);
const KEY_TINT = [1, 0.95, 0.88];
const FILL = vec3.norm([0.55, 0.45, -0.7]);
const FILL_TINT = [0.8, 0.88, 1];
const SOFTBOX = vec3.norm([-0.3, 0.72, 0.62]);

const MUG = Object.freeze({ x: -4, z: -30, r: 5.2, h: 11.5 });
const PENCIL = Object.freeze({ c: [3, 0.55, 17], ang: 0.38, len: 21, r: 0.55 });
const BOOKS = Object.freeze([
  { w: 28, d: 20, h: 3.4, yaw: 0.02, tint: 'bookA', dx: 0, dz: 0 },
  { w: 26, d: 19, h: 4.2, yaw: 0.09, tint: 'bookB', dx: 0.8, dz: -0.6 },
  { w: 24, d: 17, h: 3.0, yaw: -0.05, tint: 'bookC', dx: 0.2, dz: 0.4 },
]);
const BOOKS_AT = Object.freeze([27, -22]);

// 零件堆：桌面上一小堆散积木，飞来的零件从这里起飞。按高度图堆叠，保证每块都压在桌面或别的积木上。
const PILE = (() => {
  const sizes = [[2, 4], [2, 2], [1, 4], [2, 3], [1, 2], [2, 6], [1, 3], [2, 2], [1, 1], [2, 4], [1, 2], [2, 3]];
  const top = new Map();
  return Object.freeze(sizes.map(([a, b], k) => {
    const turned = hash1d(k, 61) > 0.5;
    const w = turned ? b : a;
    const d = turned ? a : b;
    const x = Math.round(PILE_AT[0] - w / 2 + (hash1d(k, 67) - 0.5) * 7);
    const z = Math.round(PILE_AT[2] - d / 2 + (hash1d(k, 71) - 0.5) * 6);
    let y = 0;
    for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) y = Math.max(y, top.get(`${x + i},${z + j}`) ?? 0);
    const h = k % 4 === 3 ? PLATE_H : BRICK_H;
    for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) top.set(`${x + i},${z + j}`, y + h);
    return Object.freeze({ x, y, z, w, d, h, tint: PILE_TINTS[k % PILE_TINTS.length] });
  }));
})();

const css = (c, a = 1) => (a >= 0.999
  ? `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`
  : `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a, 0, 1).toFixed(3)})`);
const scaleRgb = (c, k) => [clamp(c[0] * k, 0, 255), clamp(c[1] * k, 0, 255), clamp(c[2] * k, 0, 255)];
const towards = (c, t, k) => [c[0] + (t[0] - c[0]) * k, c[1] + (t[1] - c[1]) * k, c[2] + (t[2] - c[2]) * k];
const add3 = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];

function lit(rgb, n) {
  const kd = Math.max(0, vec3.dot(n, KEY));
  const kf = Math.max(0, vec3.dot(n, FILL));
  const amb = 0.36 + 0.14 * (0.5 + 0.5 * n[1]);
  return [0, 1, 2].map((i) => clamp(rgb[i] * (amb + 0.66 * kd * KEY_TINT[i] + 0.24 * kf * FILL_TINT[i]), 0, 255));
}

function mirrorToBox(n, toEye) {
  const d = vec3.dot(n, toEye);
  return vec3.dot([2 * d * n[0] - toEye[0], 2 * d * n[1] - toEye[1], 2 * d * n[2] - toEye[2]], SOFTBOX);
}
/** 窄高光瓣：视线镜像正好落进柔光箱。 */
const gloss = (n, toEye) => clamp((mirrorToBox(n, toEye) - 0.3) / 0.65, 0, 1) ** 1.6;
/** 宽反射瓣：亮面塑料几乎任何角度都映出一块柔光箱，只是强弱不同。 */
const sheenLobe = (n, toEye) => clamp((mirrorToBox(n, toEye) + 0.35) / 1.1, 0, 1) ** 2;

// ---------- 相机：自己做透视、近裁剪与弥散圈 ----------
function makeRig(cam, W, H, pad) {
  const m = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const f = 1 / Math.tan((cam.fov * Math.PI) / 360);
  const sx = (f / (W / H)) * 0.5 * W;
  const sy = f * 0.5 * H;
  const near = 0.3;
  const toView = (p) => [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
  const projV = (v) => {
    const d = -v[2];
    return { x: pad + W * 0.5 + (v[0] / d) * sx, y: pad + H * 0.5 - (v[1] / d) * sy, d };
  };
  return {
    eye: cam.eye, W, H, pad, near, sy, toView, projV,
    worldDir: (d) => [m[0] * d[0] + m[1] * d[1] + m[2] * d[2], m[4] * d[0] + m[5] * d[1] + m[6] * d[2], m[8] * d[0] + m[9] * d[1] + m[10] * d[2]],
    project(p) {
      const v = toView(p);
      return v[2] > -near ? null : projV(v);
    },
    depth: (p) => -toView(p)[2],
    ppu: (d) => sy / Math.max(near, d),
    coc: (d) => clamp(cam.aperture * Math.abs(1 / cam.focus - 1 / Math.max(near, d)) * (H / 720), 0, 18),
  };
}

function clipNear(vs, near) {
  const out = [];
  for (let i = 0; i < vs.length; i++) {
    const a = vs[i];
    const b = vs[(i + 1) % vs.length];
    const ain = a[2] <= -near;
    const bin = b[2] <= -near;
    if (ain) out.push(a);
    if (ain !== bin) {
      const t = (-near - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -near]);
    }
  }
  return out;
}

function tracePoly(g, R, pts) {
  const c = clipNear(pts.map(R.toView), R.near);
  if (c.length < 3) return false;
  g.beginPath();
  c.forEach((v, i) => {
    const q = R.projV(v);
    if (i) g.lineTo(q.x, q.y);
    else g.moveTo(q.x, q.y);
  });
  g.closePath();
  return true;
}

function traceSegment(g, R, a, b) {
  let va = R.toView(a);
  let vb = R.toView(b);
  const lim = -R.near;
  if (va[2] > lim && vb[2] > lim) return false;
  if (va[2] > lim || vb[2] > lim) {
    const t = (lim - va[2]) / (vb[2] - va[2]);
    const cut = [va[0] + (vb[0] - va[0]) * t, va[1] + (vb[1] - va[1]) * t, lim];
    if (va[2] > lim) va = cut;
    else vb = cut;
  }
  const qa = R.projV(va);
  const qb = R.projV(vb);
  g.moveTo(qa.x, qa.y);
  g.lineTo(qb.x, qb.y);
  return true;
}

function ellipsePath(g, c, e1, e2) {
  g.setTransform(e1.x, e1.y, e2.x, e2.y, c.x, c.y);
  g.beginPath();
  g.arc(0, 0, 1, 0, TAU);
  g.setTransform(1, 0, 0, 1, 0, 0);
}

function hull2d(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) {
    while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  const hi = [];
  for (let i = p.length - 1; i >= 0; i--) {
    while (hi.length >= 2 && cross(hi[hi.length - 2], hi[hi.length - 1], p[i]) <= 0) hi.pop();
    hi.push(p[i]);
  }
  return lo.slice(0, -1).concat(hi.slice(0, -1));
}

// ---------- 几何：任意朝向的长方体与圆柱 ----------
function axisBox(x, y, z, w, h, d) {
  return { c: [x + w / 2, y + h / 2, z + d / 2], ex: [1, 0, 0], ey: [0, 1, 0], ez: [0, 0, 1], hx: w / 2, hy: h / 2, hz: d / 2 };
}

function boxPoint(b, u, v, w) {
  return [
    b.c[0] + b.ex[0] * u + b.ey[0] * v + b.ez[0] * w,
    b.c[1] + b.ex[1] * u + b.ey[1] * v + b.ez[1] * w,
    b.c[2] + b.ex[2] * u + b.ey[2] * v + b.ez[2] * w,
  ];
}

function boxFaces(b) {
  const { hx, hy, hz } = b;
  const P = (u, v, w) => boxPoint(b, u, v, w);
  const neg = (a) => [-a[0], -a[1], -a[2]];
  // 每个面按 [左下, 右下, 右上, 左上] 排（从面外看）；顶面按 [前左, 前右, 后右, 后左]。
  return [
    { kind: 'top', n: b.ey, q: [P(-hx, hy, hz), P(hx, hy, hz), P(hx, hy, -hz), P(-hx, hy, -hz)] },
    { kind: 'bottom', n: neg(b.ey), q: [P(-hx, -hy, -hz), P(hx, -hy, -hz), P(hx, -hy, hz), P(-hx, -hy, hz)] },
    { kind: 'side', n: b.ez, q: [P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, hy, hz), P(-hx, hy, hz)] },
    { kind: 'side', n: neg(b.ez), q: [P(hx, -hy, -hz), P(-hx, -hy, -hz), P(-hx, hy, -hz), P(hx, hy, -hz)] },
    { kind: 'side', n: b.ex, q: [P(hx, -hy, hz), P(hx, -hy, -hz), P(hx, hy, -hz), P(hx, hy, hz)] },
    { kind: 'side', n: neg(b.ex), q: [P(-hx, -hy, -hz), P(-hx, -hy, hz), P(-hx, hy, hz), P(-hx, hy, -hz)] },
  ];
}

function boxBounds(b) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const u of [-b.hx, b.hx]) for (const v of [-b.hy, b.hy]) for (const w of [-b.hz, b.hz]) {
    const p = boxPoint(b, u, v, w);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  return { min, max };
}

/** 一个面：底色受光 → 天光反射 → 柔光箱矩形高光 → 底边接缝暗角 → 倒角亮线与接缝描边。 */
function paintFace(g, R, face, rgb, o) {
  const { n, q, kind } = face;
  const fc = [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2, (q[0][2] + q[2][2]) / 2];
  const toEyeRaw = vec3.sub(R.eye, fc);
  if (vec3.dot(n, toEyeRaw) <= 1e-6) return false;
  const toEye = vec3.norm(toEyeRaw);
  const base = lit(rgb, n);
  const pts = q.map((p) => R.project(p));
  const alpha = o.alpha ?? 1;
  if (pts.some((p) => !p)) {
    if (tracePoly(g, R, q)) {
      g.fillStyle = css(base, alpha);
      g.fill();
    }
    return true;
  }
  const [a, b, c, d] = pts;
  const area = Math.abs((b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x));
  g.save();
  g.globalAlpha = alpha;
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.lineTo(c.x, c.y);
  g.lineTo(d.x, d.y);
  g.closePath();
  g.fillStyle = css(base);
  g.fill();
  const sheen = o.gloss ?? 0;
  const print = o.print ? o.print(face) : null;
  if (area > 24 && (sheen > 0 || print)) {
    g.clip();
    g.setTransform(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y, a.x, a.y);
    const s = gloss(n, toEye) * sheen;
    const wide = sheenLobe(n, toEye) * sheen;
    if (kind === 'side') {
      let gr = g.createLinearGradient(0, 1, 0, 0.38);
      gr.addColorStop(0, `rgba(232,240,255,${(0.16 * sheen + 0.2 * wide).toFixed(3)})`);
      gr.addColorStop(1, 'rgba(232,240,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 1, 1);
      const ra = 0.1 * sheen + 0.42 * wide + 0.45 * s;
      if (ra > 0.02) {
        // 柔光箱在亮面上的倒影：一块边缘清楚的竖长方形，落在迎光一侧。
        const uHat = vec3.norm(vec3.sub(q[1], q[0]));
        const span = Math.hypot(b.x - a.x, b.y - a.y);
        const bw = clamp(26 / Math.max(1, span), 0.12, 0.3);
        const u0 = vec3.dot(uHat, KEY) < 0 ? 0.08 : 0.92 - bw;
        gr = g.createLinearGradient(u0, 0, u0 + bw, 0);
        gr.addColorStop(0, 'rgba(255,252,246,0)');
        gr.addColorStop(0.18, `rgba(255,252,246,${Math.min(0.85, ra).toFixed(3)})`);
        gr.addColorStop(0.82, `rgba(255,252,246,${Math.min(0.85, ra).toFixed(3)})`);
        gr.addColorStop(1, 'rgba(255,252,246,0)');
        g.fillStyle = gr;
        g.fillRect(u0, 0.14, bw, 0.72);
      }
      const ao = o.ao ?? 0.42;
      if (ao > 0) {
        gr = g.createLinearGradient(0, 0, 0, 0.22);
        gr.addColorStop(0, `rgba(8,10,16,${ao})`);
        gr.addColorStop(1, 'rgba(8,10,16,0)');
        g.fillStyle = gr;
        g.fillRect(0, 0, 1, 0.22);
      }
    } else if (kind === 'top' && sheen > 0) {
      const gr = g.createLinearGradient(0, 0, 0, 1);
      gr.addColorStop(0, 'rgba(255,253,248,0)');
      gr.addColorStop(0.55, `rgba(255,253,248,${(0.06 * sheen + 0.24 * wide + 0.45 * s).toFixed(3)})`);
      gr.addColorStop(0.9, 'rgba(255,253,248,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 1, 1);
    }
    if (print) print(g);
  }
  g.restore();

  const lw = clamp(R.ppu(R.depth(fc)) * 0.03, 0.5, 2.4);
  g.save();
  g.globalAlpha = alpha;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.strokeStyle = css(scaleRgb(base, 0.5), 0.55);
  g.lineWidth = lw * 0.8;
  g.beginPath();
  g.moveTo(a.x, a.y);
  g.lineTo(b.x, b.y);
  g.lineTo(c.x, c.y);
  g.lineTo(d.x, d.y);
  g.closePath();
  g.stroke();
  if (sheen > 0 && kind !== 'bottom') {
    // 倒角亮线：顶边接住柔光箱，比面本身亮一截。
    g.strokeStyle = css(towards(base, WHITE, 0.78), 0.95 * sheen);
    g.lineWidth = lw * 1.25;
    g.beginPath();
    if (kind === 'side') {
      g.moveTo(d.x, d.y);
      g.lineTo(c.x, c.y);
    } else {
      g.moveTo(a.x, a.y);
      g.lineTo(b.x, b.y);
    }
    g.stroke();
  }
  g.restore();
  return true;
}

/** 凸点：接触暗环 → 侧壁 → 顶面 → 迎光一侧的弧形亮边。 */
function paintStud(g, R, x, y, z, rgb, sheen, alpha = 1) {
  const c0 = R.project([x, y, z]);
  const c1 = R.project([x, y + STUD_H, z]);
  const px = R.project([x + STUD_R, y + STUD_H, z]);
  const pz = R.project([x, y + STUD_H, z + STUD_R]);
  if (!c0 || !c1 || !px || !pz) return;
  const e1 = { x: px.x - c1.x, y: px.y - c1.y };
  const e2 = { x: pz.x - c1.x, y: pz.y - c1.y };
  const ext = Math.hypot(e1.x, e2.x);
  if (ext < 0.7) return;
  const side = lit(rgb, vec3.norm([R.eye[0] - x, 0, R.eye[2] - z]));
  const top = towards(lit(rgb, [0, 1, 0]), WHITE, 0.06 * sheen);
  g.save();
  g.globalAlpha = alpha;
  ellipsePath(g, c0, { x: e1.x * 1.22, y: e1.y * 1.22 }, { x: e2.x * 1.22, y: e2.y * 1.22 });
  g.fillStyle = 'rgba(6,8,14,0.24)';
  g.fill();
  g.fillStyle = css(scaleRgb(side, 0.92));
  ellipsePath(g, c0, e1, e2);
  g.fill();
  g.beginPath();
  g.moveTo(c0.x - ext, c0.y);
  g.lineTo(c1.x - ext, c1.y);
  g.lineTo(c1.x + ext, c1.y);
  g.lineTo(c0.x + ext, c0.y);
  g.closePath();
  g.fill();
  ellipsePath(g, c1, e1, e2);
  g.fillStyle = css(top);
  g.fill();
  if (sheen > 0 && ext > 2) {
    g.setTransform(e1.x, e1.y, e2.x, e2.y, c1.x, c1.y);
    g.beginPath();
    g.arc(0, 0, 0.8, 1.85, 3.25);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.strokeStyle = `rgba(255,253,248,${(0.75 * sheen).toFixed(3)})`;
    g.lineWidth = clamp(ext * 0.16, 0.6, 3);
    g.lineCap = 'round';
    g.stroke();
  }
  g.restore();
}

/** 圆柱或圆台：侧面按 9 个法线采样做受光与亮面高光渐变，远端盖补圆，近端盖单独着色。 */
function paintCylinder(g, R, o) {
  const { b, a, h, rb, rt, rgb } = o;
  const sheen = o.gloss ?? 1;
  const top = add3(b, a, h);
  const mid = add3(b, a, h / 2);
  const v = vec3.norm(vec3.sub(R.eye, mid));
  const along = vec3.dot(a, v);
  let vp = vec3.sub(v, vec3.scale(a, along));
  if (vec3.len(vp) < 1e-4) vp = Math.abs(a[1]) < 0.9 ? vec3.cross(a, [0, 1, 0]) : vec3.cross(a, [1, 0, 0]);
  vp = vec3.norm(vp);
  const p = vec3.norm(vec3.cross(a, vp));
  const across = vec3.cross(p, a);
  const rm = (rb + rt) / 2;
  const L = R.project(add3(mid, p, -rm));
  const Rr = R.project(add3(mid, p, rm));
  const B0 = R.project(add3(b, p, -rb));
  const B1 = R.project(add3(b, p, rb));
  const T0 = R.project(add3(top, p, -rt));
  const T1 = R.project(add3(top, p, rt));
  if (!L || !Rr || !B0 || !B1 || !T0 || !T1) return;
  const slope = (rb - rt) / Math.max(1e-3, h);
  const grad = g.createLinearGradient(L.x, L.y, Rr.x, Rr.y);
  for (let k = 0; k <= 8; k++) {
    const th = -Math.PI / 2 + (k * Math.PI) / 8;
    const n = vec3.norm(add3(add3(vec3.scale(vp, Math.cos(th)), p, Math.sin(th)), a, slope));
    const col = towards(lit(rgb, n), WHITE, 0.78 * gloss(n, v) * sheen);
    grad.addColorStop(0.5 + 0.5 * Math.sin(th), css(col));
  }
  const capPt = (c, r) => {
    const cc = R.project(c);
    const q1 = R.project(add3(c, p, r));
    const q2 = R.project(add3(c, across, r));
    return cc && q1 && q2 ? [cc, { x: q1.x - cc.x, y: q1.y - cc.y }, { x: q2.x - cc.x, y: q2.y - cc.y }] : null;
  };
  const nearTop = along > 0;
  const far = nearTop ? capPt(b, rb) : capPt(top, rt);
  const near = nearTop ? capPt(top, rt) : capPt(b, rb);
  g.save();
  g.globalAlpha = o.alpha ?? 1;
  g.fillStyle = grad;
  if (far) {
    ellipsePath(g, ...far);
    g.fill();
  }
  g.beginPath();
  g.moveTo(B0.x, B0.y);
  g.lineTo(T0.x, T0.y);
  g.lineTo(T1.x, T1.y);
  g.lineTo(B1.x, B1.y);
  g.closePath();
  g.fill();
  if (near && Math.abs(along) > 0.02) {
    const capN = nearTop ? a : vec3.scale(a, -1);
    ellipsePath(g, ...near);
    g.fillStyle = css(o.cap ?? towards(lit(rgb, capN), WHITE, 0.08 * sheen));
    g.fill();
    if (sheen > 0) {
      g.strokeStyle = css(towards(lit(rgb, capN), WHITE, 0.55), 0.7 * sheen);
      g.lineWidth = clamp(R.ppu(near[0].d) * 0.03, 0.5, 2.2);
      g.stroke();
    }
  }
  g.restore();
}

// ---------- 场景物件（可排序的画家算法单元） ----------
// vol：投影用的凸体顶点集。圆的东西给圆环，斜放的长条给沿轴的圆环，不再用包围盒糊一大块影子。
function ring(c, a, r, n = 10) {
  const u = vec3.norm(Math.abs(a[1]) < 0.9 ? vec3.cross(a, [0, 1, 0]) : vec3.cross(a, [1, 0, 0]));
  const v = vec3.cross(a, u);
  const out = [];
  for (let k = 0; k < n; k++) {
    const th = (k * TAU) / n;
    out.push(add3(add3(c, u, r * Math.cos(th)), v, r * Math.sin(th)));
  }
  return out;
}

function boxCorners(b) {
  const out = [];
  for (const u of [-b.hx, b.hx]) for (const v of [-b.hy, b.hy]) for (const w of [-b.hz, b.hz]) out.push(boxPoint(b, u, v, w));
  return out;
}

const aabbCorners = (it) => boxCorners({
  c: [0, 1, 2].map((k) => (it.min[k] + it.max[k]) / 2), ex: [1, 0, 0], ey: [0, 1, 0], ez: [0, 0, 1],
  hx: (it.max[0] - it.min[0]) / 2, hy: (it.max[1] - it.min[1]) / 2, hz: (it.max[2] - it.min[2]) / 2,
});

function brickItem(R, box, rgb, opt = {}) {
  const { min, max } = boxBounds(box);
  const studs = opt.studs ?? [];
  return {
    min, max, depth: R.depth(box.c), cast: opt.cast ?? true, vol: [boxCorners(box)],
    draw(g) {
      let topSeen = false;
      for (const face of boxFaces(box)) {
        const drawn = paintFace(g, R, face, rgb, opt);
        if (drawn && face.kind === 'top') topSeen = true;
      }
      if (topSeen && studs.length) {
        const sorted = studs.map((s) => ({ s, d: R.depth(s) })).sort((u, w) => w.d - u.d);
        for (const { s } of sorted) paintStud(g, R, s[0], s[1], s[2], rgb, opt.gloss ?? 1, opt.alpha ?? 1);
      }
    },
  };
}

function gridStuds(x, y, z, w, d) {
  const out = [];
  for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) out.push([x + i + 0.5, y, z + j + 0.5]);
  return out;
}

function toyBrick(R, x, y, z, w, h, d, rgb, opt = {}) {
  return brickItem(R, axisBox(x, y, z, w, h, d), rgb, { gloss: 1, ...opt, studs: opt.noStuds ? [] : gridStuds(x, y + h, z, w, d) });
}

function roundItem(R, cx, y, cz, r, h, rgb, opt = {}) {
  const b = [cx, y, cz];
  return {
    min: [cx - r, y, cz - r], max: [cx + r, y + h, cz + r], depth: R.depth([cx, y + h / 2, cz]), cast: opt.cast ?? true,
    vol: [[...ring(b, [0, 1, 0], r), ...ring([cx, y + h, cz], [0, 1, 0], r)]],
    draw(g) {
      paintCylinder(g, R, { b, a: [0, 1, 0], h, rb: r, rt: r, rgb, gloss: 1, alpha: opt.alpha ?? 1 });
      if (R.eye[1] > y + h && !opt.noStud) paintStud(g, R, cx, y + h, cz, rgb, 1, opt.alpha ?? 1);
      if (opt.alpha && opt.alpha < 1) {
        const glint = R.project([cx - r * 0.45, y + h * 0.7, cz + r * 0.55]);
        if (glint) {
          const rad = clamp(R.ppu(glint.d) * r * 0.22, 0.6, 6);
          g.fillStyle = 'rgba(255,255,255,0.75)';
          g.beginPath();
          g.ellipse(glint.x, glint.y, rad * 0.55, rad, 0, 0, TAU);
          g.fill();
        }
      }
    },
  };
}

function cylinderItem(R, o, extraDraw = null) {
  const top = add3(o.b, o.a, o.h);
  const r = Math.max(o.rb, o.rt);
  const min = [0, 1, 2].map((k) => Math.min(o.b[k], top[k]) - r);
  const max = [0, 1, 2].map((k) => Math.max(o.b[k], top[k]) + r);
  return {
    min, max, depth: R.depth(add3(o.b, o.a, o.h / 2)), cast: o.cast ?? true,
    vol: [[...ring(o.b, o.a, o.rb), ...ring(top, o.a, o.rt)]],
    draw(g) {
      paintCylinder(g, R, o);
      if (extraDraw) extraDraw(g);
    },
  };
}

function printEye(face) {
  if (face.n[2] < 0.9) return null;
  return (g) => {
    g.fillStyle = '#14171c';
    g.beginPath();
    g.ellipse(0.5, 0.56, 0.3, 0.26, 0, 0, TAU);
    g.fill();
    g.fillStyle = '#ffffff';
    g.beginPath();
    g.ellipse(0.4, 0.66, 0.08, 0.07, 0, 0, TAU);
    g.fill();
  };
}

function printPages(face) {
  if (face.kind !== 'side' || face.n === undefined) return null;
  return (g) => {
    g.fillStyle = css(RGB.pages);
    g.fillRect(-0.01, 0.16, 1.02, 0.68);
    g.strokeStyle = 'rgba(120,105,80,0.25)';
    g.lineWidth = 0.02;
    for (let k = 1; k < 5; k++) {
      g.beginPath();
      g.moveTo(0, 0.16 + k * 0.136);
      g.lineTo(1, 0.16 + k * 0.136);
      g.stroke();
    }
  };
}

function kunItems(R, st) {
  const items = [];
  for (const q of st.parts) {
    if (q.state === 'waiting') continue;
    if (q.shape === 'round-plate') {
      items.push(roundItem(R, q.x + 0.5, q.y, q.z + 0.5, 0.47, q.h, RGB.spot, { alpha: 0.72 }));
      continue;
    }
    const rgb = q.tint === 'eye' ? RGB.belly : RGB[q.tint];
    items.push(toyBrick(R, q.x, q.y, q.z, q.w, q.h, q.d, rgb, { print: q.tint === 'eye' ? printEye : null }));
  }
  return items;
}

function boatItems(R, st) {
  const bob = st.boatBob;
  const y0 = SEA_TOP + bob;
  return [
    toyBrick(R, BOAT.x, y0, BOAT.z, BOAT.w, BRICK_H, BOAT.d, RGB.hull),
    toyBrick(R, BOAT.cabinX, y0 + BRICK_H, BOAT.z, 2, BRICK_H, BOAT.d, RGB.cabin),
    roundItem(R, BOAT.cabinX + 1.5, y0 + 2 * BRICK_H, BOAT.z + 0.5, 0.47, BRICK_H, RGB.lamp),
  ];
}

function fisherItems(R, st) {
  const pose = st.fisher;
  const F = [FISHER_FEET[0], FISHER_FEET[1] + st.boatBob + pose.hop * 0.9, FISHER_FEET[2]];
  const s = Math.sin(pose.yaw);
  const c = Math.cos(pose.yaw);
  const fw = [s, 0, c];
  const rt = [c, 0, -s];
  const up = [0, 1, 0];
  const at = (lx, ly, lz) => [F[0] + rt[0] * lx + fw[0] * lz, F[1] + ly, F[2] + rt[2] * lx + fw[2] * lz];
  const part = (lx, ly, lz, hx, hy, hz, rgb) => brickItem(
    R, { c: at(lx, ly, lz), ex: rt, ey: up, ez: fw, hx, hy, hz }, rgb, { gloss: 1 },
  );
  const items = [
    part(-0.5, 0.6, 0, 0.47, 0.6, 0.47, RGB.legs),
    part(0.5, 0.6, 0, 0.47, 0.6, 0.47, RGB.legs),
    part(0, 1.4, 0, 0.97, 0.2, 0.47, RGB.hip),
    part(0, 2.2, 0, 0.97, 0.6, 0.47, RGB.coat),
  ];
  let rodHand = null;
  for (const side of [-1, 1]) {
    const [swing, raise] = side < 0 ? pose.armL : pose.armR;
    const dx = side * Math.sin(raise);
    const dy = -Math.cos(raise);
    const local = [dx, dy * Math.cos(swing), -dy * Math.sin(swing)];
    const dir = vec3.norm([rt[0] * local[0] + fw[0] * local[2], local[1], rt[2] * local[0] + fw[2] * local[2]]);
    const pivot = at(side * 1.36, 2.66, 0);
    items.push(cylinderItem(R, { b: pivot, a: dir, h: 1.25, rb: 0.4, rt: 0.4, rgb: RGB.coat }));
    const hand = add3(pivot, dir, 1.25);
    items.push(cylinderItem(R, { b: hand, a: dir, h: 0.32, rb: 0.3, rt: 0.3, rgb: RGB.skin }));
    if (side > 0) rodHand = add3(hand, dir, 0.16);
  }
  const headBase = at(0, 2.8, 0);
  const look = pose.yaw + pose.head;
  const fd = [Math.sin(look), 0, Math.cos(look)];
  const fr = [Math.cos(look), 0, -Math.sin(look)];
  items.push(cylinderItem(R, { b: headBase, a: up, h: 0.95, rb: 0.56, rt: 0.56, rgb: RGB.skin }, (g) => {
    for (const e of [-1, 1]) {
      const nrm = vec3.norm(add3(vec3.scale(fd, Math.cos(0.38)), fr, Math.sin(0.38) * e));
      const pt = add3(add3(headBase, up, 0.55), nrm, 0.57);
      if (vec3.dot(nrm, vec3.sub(R.eye, pt)) <= 0) continue;
      const q = R.project(pt);
      if (!q) continue;
      const rad = clamp(R.ppu(q.d) * 0.075, 0.6, 8);
      g.fillStyle = '#15181d';
      g.beginPath();
      g.ellipse(q.x, q.y, rad * 0.8, rad, 0, 0, TAU);
      g.fill();
    }
  }));
  items.push(cylinderItem(R, { b: at(0, 3.72, 0), a: up, h: 0.62, rb: 1.2, rt: 0.12, rgb: RGB.hat, gloss: 0.35 }));

  if (pose.rod === 'held' && rodHand) {
    const rodDir = vec3.norm(add3(add3(vec3.scale(fw, 0.8), up, 0.55), rt, 0.2));
    const tip = add3(rodHand, rodDir, 4.2);
    items.push(cylinderItem(R, { b: rodHand, a: rodDir, h: 4.2, rb: 0.1, rt: 0.07, rgb: RGB.rod, gloss: 0.5 }, (g) => {
      g.save();
      g.strokeStyle = 'rgba(235,238,240,0.7)';
      g.lineWidth = 1;
      g.beginPath();
      if (traceSegment(g, R, tip, [tip[0] + 0.3, SEA_TOP + 0.05, tip[2] + 0.2])) g.stroke();
      g.restore();
    }));
  } else {
    const y = SEA_TOP + BRICK_H + st.boatBob + 0.1;
    items.push(cylinderItem(R, { b: [BOAT.x + 0.3, y, BOAT.z + 1.75], a: [1, 0, 0], h: 3.6, rb: 0.1, rt: 0.07, rgb: RGB.rod, gloss: 0.5 }));
  }
  return items;
}

function effectItems(R, st) {
  const items = [];
  for (const w of st.waves) {
    items.push(roundItem(R, w.x + 0.5, SEA_TOP, w.z + 0.5, 0.47, PLATE_H, w.foam ? RGB.foam : RGB.water, { alpha: 0.66, cast: false }));
  }
  const { column, spray, drops } = st.spout;
  const bx = BLOWHOLE[0] + 0.5;
  const bz = BLOWHOLE[1] + 0.5;
  for (let k = 0; k < column; k++) {
    items.push(roundItem(R, bx, seatY(5) + k * BRICK_H, bz, 0.47, BRICK_H, RGB.water, { alpha: 0.6, cast: false, noStud: k < column - 1 }));
  }
  for (const sp of spray) items.push(roundItem(R, sp.x + 0.5, sp.y, sp.z + 0.5, 0.47, PLATE_H, RGB.foam, { alpha: 0.66, cast: false }));
  for (const dp of drops) items.push(roundItem(R, dp.x, dp.y, dp.z, 0.47, PLATE_H, RGB.water, { alpha: 0.66, cast: false }));
  return items;
}

function pileItems(R) {
  return PILE.map((b) => toyBrick(R, b.x, b.y, b.z, b.w, b.h, b.d, PILE_RGB[b.tint]));
}

function propItems(R) {
  const items = [];
  // 陶瓷杯：哑光釉面、杯口一圈亮边、杯里是咖啡。
  const mugBase = [MUG.x, 0, MUG.z];
  const hd = vec3.norm([1, 0, 0.35]);
  const handle = (g) => {
    const pts = [];
    for (let k = 0; k <= 16; k++) {
      const th = -Math.PI / 2 + (k * Math.PI) / 16;
      pts.push(R.project([
        MUG.x + hd[0] * (MUG.r - 0.3 + 2.5 * Math.cos(th)),
        5.8 + 2.9 * Math.sin(th),
        MUG.z + hd[2] * (MUG.r - 0.3 + 2.5 * Math.cos(th)),
      ]));
    }
    if (pts.some((q) => !q)) return;
    g.save();
    g.lineCap = 'round';
    g.strokeStyle = css(lit(RGB.mug, hd));
    g.lineWidth = Math.max(1, R.ppu(pts[8].d) * 1.1);
    g.beginPath();
    pts.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y)));
    g.stroke();
    g.restore();
  };
  const handleBehind = vec3.dot(hd, vec3.sub(R.eye, mugBase)) < 0;
  items.push({
    min: [MUG.x - MUG.r - 3, 0, MUG.z - MUG.r - 3], max: [MUG.x + MUG.r + 3, MUG.h, MUG.z + MUG.r + 3],
    depth: R.depth([MUG.x, MUG.h / 2, MUG.z]), cast: true,
    vol: [
      [...ring(mugBase, [0, 1, 0], MUG.r, 14), ...ring([MUG.x, MUG.h, MUG.z], [0, 1, 0], MUG.r, 14)],
      [3, 8.7].flatMap((y) => [MUG.r - 0.3, MUG.r + 2.3].map((rr) => [MUG.x + hd[0] * rr, y, MUG.z + hd[2] * rr])),
    ],
    draw(g) {
      if (handleBehind) handle(g);
      paintCylinder(g, R, { b: mugBase, a: [0, 1, 0], h: MUG.h, rb: MUG.r, rt: MUG.r, rgb: RGB.mug, gloss: 0.45 });
      if (R.eye[1] > MUG.h) {
        const c = R.project([MUG.x, MUG.h, MUG.z]);
        const q1 = R.project([MUG.x + MUG.r * 0.86, MUG.h, MUG.z]);
        const q2 = R.project([MUG.x, MUG.h, MUG.z + MUG.r * 0.86]);
        if (c && q1 && q2) {
          ellipsePath(g, c, { x: q1.x - c.x, y: q1.y - c.y }, { x: q2.x - c.x, y: q2.y - c.y });
          g.fillStyle = css(RGB.coffee);
          g.fill();
        }
      }
      if (!handleBehind) handle(g);
    },
  });

  // 一摞布面精装书：封面哑光，三面露出书页。
  let y = 0;
  for (const bk of BOOKS) {
    const c = Math.cos(bk.yaw);
    const s = Math.sin(bk.yaw);
    const box = {
      c: [BOOKS_AT[0] + bk.dx, y + bk.h / 2, BOOKS_AT[1] + bk.dz],
      ex: [c, 0, -s], ey: [0, 1, 0], ez: [s, 0, c], hx: bk.w / 2, hy: bk.h / 2, hz: bk.d / 2,
    };
    items.push(brickItem(R, box, RGB[bk.tint], { gloss: 0, ao: 0.18, print: (face) => (face.kind === 'side' && face.n[0] * c + face.n[2] * -s > -0.9 ? printPages(face) : null) }));
    y += bk.h;
  }

  // 铅笔：躺在桌面前景。
  const ax = [Math.cos(PENCIL.ang), 0, Math.sin(PENCIL.ang)];
  const tail = add3(PENCIL.c, ax, -PENCIL.len / 2);
  const segs = [
    { b: add3(tail, ax, -2.6), h: 1.4, rb: PENCIL.r, rt: PENCIL.r, rgb: RGB.eraser, gloss: 0.1 },
    { b: add3(tail, ax, -1.2), h: 1.2, rb: PENCIL.r * 1.06, rt: PENCIL.r * 1.06, rgb: RGB.ferrule, gloss: 0.9 },
    { b: tail, h: PENCIL.len, rb: PENCIL.r, rt: PENCIL.r, rgb: RGB.pencil, gloss: 0.35 },
    { b: add3(tail, ax, PENCIL.len), h: 2.2, rb: PENCIL.r, rt: 0.16, rgb: RGB.pencilWood, gloss: 0.05 },
    { b: add3(tail, ax, PENCIL.len + 2.2), h: 0.6, rb: 0.16, rt: 0.03, rgb: RGB.graphite, gloss: 0.3 },
  ];
  items.push({
    min: [tail[0] - 3, 0, tail[2] - 3], max: [tail[0] + ax[0] * (PENCIL.len + 3), 1.2, tail[2] + ax[2] * (PENCIL.len + 3)],
    depth: R.depth(PENCIL.c), cast: true,
    vol: [[...ring(add3(tail, ax, -2.6), ax, PENCIL.r, 8), ...ring(add3(tail, ax, PENCIL.len + 2.8), ax, 0.05, 8)]],
    draw(g) {
      const order = segs.map((sg) => ({ sg, d: R.depth(add3(sg.b, ax, sg.h / 2)) })).sort((u, w) => w.d - u.d);
      for (const { sg } of order) paintCylinder(g, R, { ...sg, a: ax });
    },
  });
  return items;
}

// ---------- 画家顺序：按分离轴定先后，再拓扑排序 ----------
function screenBox(it, R) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const x of [it.min[0], it.max[0]]) for (const y of [it.min[1], it.max[1] + 0.22]) for (const z of [it.min[2], it.max[2]]) {
    const q = R.project([x, y, z]);
    if (!q) return { x0: -1e9, y0: -1e9, x1: 1e9, y1: 1e9 };
    x0 = Math.min(x0, q.x);
    y0 = Math.min(y0, q.y);
    x1 = Math.max(x1, q.x);
    y1 = Math.max(y1, q.y);
  }
  return { x0, y0, x1, y1 };
}

function drawsBefore(A, B, eye) {
  for (const k of [1, 0, 2]) {
    if (A.max[k] <= B.min[k] + SEP_EPS) return eye[k] > (A.max[k] + B.min[k]) / 2;
    if (B.max[k] <= A.min[k] + SEP_EPS) return eye[k] <= (B.max[k] + A.min[k]) / 2;
  }
  return A.depth >= B.depth;
}

export function paintOrder(items, R) {
  const n = items.length;
  const boxes = items.map((it) => screenBox(it, R));
  const succ = Array.from({ length: n }, () => []);
  const indeg = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) continue;
      if (drawsBefore(items[i], items[j], R.eye)) {
        succ[i].push(j);
        indeg[j]++;
      } else {
        succ[j].push(i);
        indeg[i]++;
      }
    }
  }
  const done = new Uint8Array(n);
  const out = [];
  for (let k = 0; k < n; k++) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && indeg[i] === 0 && (pick < 0 || items[i].depth > items[pick].depth)) pick = i;
    if (pick < 0) for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || items[i].depth > items[pick].depth)) pick = i;
    done[pick] = 1;
    out.push(items[pick]);
    for (const s of succ[pick]) indeg[s]--;
  }
  return out;
}

// ---------- 地面层：墙、木桌、底板海面与投影，按行深度做景深 ----------
function castShadows(g, R, casters, groundY, buf, scale) {
  const sg = buf.ctx;
  sg.setTransform(1, 0, 0, 1, 0, 0);
  sg.clearRect(0, 0, buf.canvas.width, buf.canvas.height);
  sg.fillStyle = '#000';
  for (const it of casters) {
    if (it.max[1] <= groundY + 0.01) continue;
    for (const vol of it.vol ?? [aabbCorners(it)]) {
      const pts = vol.map(([x, y, z]) => {
        const t = Math.max(0, y - groundY) / KEY[1];
        return [x - KEY[0] * t, z - KEY[2] * t];
      });
      if (tracePoly(sg, R, hull2d(pts).map(([x, z]) => [x, groundY, z]))) sg.fill();
    }
  }
  g.save();
  g.globalAlpha = 0.3;
  g.filter = `blur(${(3 * scale).toFixed(2)}px)`;
  g.drawImage(buf.canvas, 0, 0);
  g.restore();

  sg.clearRect(0, 0, buf.canvas.width, buf.canvas.height);
  for (const it of casters) {
    if (it.min[1] > groundY + 0.35) continue;
    for (const vol of it.vol ?? [aabbCorners(it)]) {
      const foot = vol.filter((p) => p[1] <= it.min[1] + 0.6).map(([x, , z]) => [x, z]);
      if (foot.length >= 3 && tracePoly(sg, R, hull2d(foot).map(([x, z]) => [x, groundY, z]))) sg.fill();
    }
  }
  g.save();
  g.globalAlpha = 0.34;
  g.filter = `blur(${(1.6 * scale).toFixed(2)}px)`;
  g.drawImage(buf.canvas, 0, 0);
  g.restore();
}

function paintDesk(g, R, Wp, Hp) {
  const wall = g.createLinearGradient(0, 0, 0, Hp);
  wall.addColorStop(0, css(RGB.wallTop));
  wall.addColorStop(0.75, css(RGB.wallLow));
  g.fillStyle = wall;
  g.fillRect(0, 0, Wp, Hp);
  const win = g.createRadialGradient(Wp * 0.8, Hp * 0.1, 0, Wp * 0.8, Hp * 0.1, Wp * 0.5);
  win.addColorStop(0, 'rgba(232,238,244,0.45)');
  win.addColorStop(1, 'rgba(232,238,244,0)');
  g.fillStyle = win;
  g.fillRect(0, 0, Wp, Hp);

  if (!tracePoly(g, R, [[DESK.x0, 0, DESK.z1], [DESK.x1, 0, DESK.z1], [DESK.x1, 0, DESK.z0], [DESK.x0, 0, DESK.z0]])) return;
  g.fillStyle = css(lit(RGB.wood, [0, 1, 0]));
  g.fill();
  g.save();
  g.clip();
  let k = 0;
  for (let z = DESK.z0; z < DESK.z1; z += PLANK, k++) {
    if (tracePoly(g, R, [[DESK.x0, 0, z + PLANK], [DESK.x1, 0, z + PLANK], [DESK.x1, 0, z], [DESK.x0, 0, z]])) {
      const v = hash1d(k, 401);
      g.fillStyle = v > 0.5 ? `rgba(255,236,205,${(0.05 + 0.08 * v).toFixed(3)})` : `rgba(70,45,25,${(0.05 + 0.1 * (1 - v)).toFixed(3)})`;
      g.fill();
    }
    for (let sIdx = 0; sIdx < 9; sIdx++) {
      const zs = z + 0.6 + hash1d(k * 31 + sIdx, 409) * (PLANK - 1.2);
      const ph = hash1d(k * 31 + sIdx, 419) * TAU;
      const dark = hash1d(k * 31 + sIdx, 421) > 0.35;
      const mid = R.project([0, 0, zs]);
      const w = mid ? clamp(R.ppu(mid.d) * 0.07, 0.4, 2.6) : 0.8;
      g.strokeStyle = dark
        ? `rgba(80,52,30,${(0.12 + 0.12 * hash1d(sIdx, k)).toFixed(3)})`
        : `rgba(250,226,190,${(0.08 + 0.08 * hash1d(sIdx, k + 7)).toFixed(3)})`;
      g.lineWidth = w;
      g.beginPath();
      let open = false;
      for (let i = 0; i <= 24; i++) {
        const x = DESK.x0 + (i / 24) * (DESK.x1 - DESK.x0);
        const q = R.project([x, 0, zs + Math.sin(x * 0.045 + ph) * 0.7 + Math.sin(x * 0.012 + ph * 2) * 1.6]);
        if (!q) {
          open = false;
          continue;
        }
        if (open) g.lineTo(q.x, q.y);
        else g.moveTo(q.x, q.y);
        open = true;
      }
      g.stroke();
    }
  }
  g.strokeStyle = 'rgba(55,36,20,0.55)';
  for (let z = DESK.z0 + PLANK; z < DESK.z1; z += PLANK) {
    const q = R.project([0, 0, z]);
    g.lineWidth = q ? clamp(R.ppu(q.d) * 0.12, 0.5, 3) : 1;
    g.beginPath();
    if (traceSegment(g, R, [DESK.x0, 0, z], [DESK.x1, 0, z])) g.stroke();
  }
  const pool = R.project([0, 0, -4]);
  if (pool) {
    const rad = R.ppu(pool.d) * 75;
    const gr = g.createRadialGradient(pool.x, pool.y, 0, pool.x, pool.y, rad);
    gr.addColorStop(0, 'rgba(255,238,212,0.16)');
    gr.addColorStop(1, 'rgba(25,16,8,0.24)');
    g.fillStyle = gr;
    g.fillRect(0, 0, Wp, Hp);
  }
  g.restore();
  g.strokeStyle = 'rgba(30,22,14,0.6)';
  g.lineWidth = 2;
  g.beginPath();
  if (traceSegment(g, R, [DESK.x0, 0, WALL_Z], [DESK.x1, 0, WALL_Z])) g.stroke();
}

function paintSea(g, R, st) {
  const { x0, x1, z0, z1 } = SEA_RECT;
  const plate = axisBox(x0, 0, z0, x1 - x0, SEA_TOP, z1 - z0);
  for (const face of boxFaces(plate)) {
    if (vec3.dot(face.n, vec3.sub(R.eye, face.q[0])) <= 0) continue;
    if (!tracePoly(g, R, face.q)) continue;
    g.fillStyle = css(lit(RGB.sea, face.n));
    g.fill();
    if (face.kind === 'top') {
      const far = R.project([0, SEA_TOP, z0]);
      const nearQ = R.project([0, SEA_TOP, z1]);
      if (far && nearQ) {
        const gr = g.createLinearGradient(0, far.y, 0, nearQ.y);
        gr.addColorStop(0, 'rgba(225,238,250,0.16)');
        gr.addColorStop(1, 'rgba(10,20,40,0.08)');
        g.fillStyle = gr;
        g.fill();
      }
    }
  }
  const covered = new Set();
  const cover = (x, z, w, d) => {
    for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) covered.add(`${x + i},${z + j}`);
  };
  for (const q of st.parts) if (q.layer === 0 && q.state !== 'waiting' && q.state !== 'flying') cover(q.x, q.z, q.w, q.d);
  cover(BOAT.x, BOAT.z, BOAT.w, BOAT.d);
  const Wp = R.W + 2 * R.pad;
  const Hp = R.H + 2 * R.pad;
  const studs = [];
  for (let i = x0; i < x1; i++) {
    for (let j = z0; j < z1; j++) {
      if (covered.has(`${i},${j}`)) continue;
      const p = [i + 0.5, SEA_TOP, j + 0.5];
      const q = R.project(p);
      if (!q || q.x < -30 || q.y < -30 || q.x > Wp + 30 || q.y > Hp + 30) continue;
      studs.push({ p, d: q.d });
    }
  }
  studs.sort((a, b) => b.d - a.d);
  for (const { p } of studs) paintStud(g, R, p[0], p[1], p[2], RGB.sea, 0.3);
}

function groundDepth(R, ys) {
  const dir = R.worldDir([0, (R.pad + R.H * 0.5 - ys) / R.sy, -1]);
  let best = 600;
  if (dir[1] < -1e-6) {
    const t = (SEA_TOP * 0.5 - R.eye[1]) / dir[1];
    if (t > 0) best = t;
  }
  if (dir[2] < -1e-6) {
    const tw = (WALL_Z - R.eye[2]) / dir[2];
    if (tw > 0 && tw < best) best = tw;
  }
  return best;
}

function blurOnto(dst, src, px, half) {
  if (px < 0.4) {
    dst.drawImage(src, 0, 0);
    return;
  }
  if (px < 3) {
    dst.save();
    dst.filter = `blur(${px.toFixed(2)}px)`;
    dst.drawImage(src, 0, 0);
    dst.restore();
    return;
  }
  const hc = half.ctx;
  const hw = half.canvas.width;
  const hh = half.canvas.height;
  hc.setTransform(1, 0, 0, 1, 0, 0);
  hc.clearRect(0, 0, hw, hh);
  hc.filter = `blur(${(px / 2).toFixed(2)}px)`;
  hc.drawImage(src, 0, 0, hw, hh);
  hc.filter = 'none';
  dst.drawImage(half.canvas, 0, 0, hw, hh, 0, 0, src.width, src.height);
}

function compositeGround(dst, ground, R, bufs) {
  const Wp = ground.width;
  const Hp = ground.height;
  const band = 6;
  const level = new Map();
  const getLevel = (li) => {
    if (li === 0) return ground;
    if (!level.has(li)) {
      const lb = bufs.levels[li];
      lb.ctx.setTransform(1, 0, 0, 1, 0, 0);
      lb.ctx.clearRect(0, 0, lb.canvas.width, lb.canvas.height);
      blurOnto(lb.ctx, ground, COC_LEVELS[li], bufs.half);
      level.set(li, lb.canvas);
    }
    return level.get(li);
  };
  for (let y0 = 0; y0 < Hp; y0 += band) {
    const coc = R.coc(groundDepth(R, y0 + band / 2));
    let li = 0;
    while (li < COC_LEVELS.length - 1 && COC_LEVELS[li + 1] <= coc) li++;
    const next = Math.min(li + 1, COC_LEVELS.length - 1);
    const frac = next === li ? 0 : clamp((coc - COC_LEVELS[li]) / (COC_LEVELS[next] - COC_LEVELS[li]), 0, 1);
    const h = Math.min(band, Hp - y0);
    dst.globalAlpha = 1;
    dst.drawImage(getLevel(li), 0, y0, Wp, h, 0, y0, Wp, h);
    if (frac > 0.03) {
      dst.globalAlpha = frac;
      dst.drawImage(getLevel(next), 0, y0, Wp, h, 0, y0, Wp, h);
    }
  }
  dst.globalAlpha = 1;
}

function nearestLevel(coc) {
  if (coc < 0.8) return 0;
  let best = 0;
  for (let i = 1; i < COC_LEVELS.length; i++) if (Math.abs(COC_LEVELS[i] - coc) < Math.abs(COC_LEVELS[best] - coc)) best = i;
  return best;
}

// ---------- 字幕药丸与积木图标 ----------
function paintBrickIcon(g, x, y, w, rgb) {
  const h = w * 0.5;
  const top = lit(rgb, [0, 1, 0]);
  const front = lit(rgb, [0, 0.3, 1]);
  g.fillStyle = css(front);
  g.beginPath();
  g.roundRect(x, y - h * 0.5, w, h, h * 0.18);
  g.fill();
  g.fillStyle = css(towards(front, WHITE, 0.25));
  g.fillRect(x + w * 0.08, y - h * 0.38, w * 0.2, h * 0.7);
  for (const k of [0.27, 0.73]) {
    g.fillStyle = css(top);
    g.beginPath();
    g.roundRect(x + w * k - w * 0.14, y - h * 0.5 - h * 0.34, w * 0.28, h * 0.4, h * 0.08);
    g.fill();
  }
}

function paintTitle(g, W, H, st) {
  const pop = st.title.scale;
  if (pop <= 0) return;
  const k = H / 720;
  const titleFont = `400 ${Math.round(52 * k)}px "MaShanZheng"`;
  const tagFont = `500 ${Math.round(22 * k)}px "NotoSansSC"`;
  g.save();
  g.font = titleFont;
  const tw = g.measureText(SCREEN_TEXT.title).width;
  g.font = tagFont;
  const sw = g.measureText(SCREEN_TEXT.tag).width;
  const icon = 46 * k;
  const gap = 20 * k;
  const padX = 30 * k;
  const pillH = 76 * k;
  const pillW = padX * 2 + icon + gap + tw + gap * 1.4 + sw;
  g.translate(W / 2, H - 96 * k);
  g.scale(pop, pop);
  g.fillStyle = 'rgba(18,21,28,0.66)';
  g.beginPath();
  g.roundRect(-pillW / 2, -pillH / 2, pillW, pillH, pillH / 2);
  g.fill();
  let x = -pillW / 2 + padX;
  paintBrickIcon(g, x, 4 * k, icon, RGB.lamp);
  x += icon + gap;
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  g.font = titleFont;
  g.fillStyle = '#ffffff';
  g.fillText(SCREEN_TEXT.title, x, 2 * k);
  x += tw + gap * 1.4;
  if (st.title.tag > 0) {
    g.save();
    g.translate(x + sw / 2, 4 * k);
    g.scale(st.title.tag, st.title.tag);
    g.font = tagFont;
    g.textAlign = 'center';
    g.fillStyle = css(RGB.lamp);
    g.fillText(SCREEN_TEXT.tag, 0, 0);
    g.restore();
  }
  g.restore();
}

function makeOffscreen(ctx, w, h) {
  const doc = ctx?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let bufs = null;
  let bufKey = '';

  const ensureBuffers = (ctx2d, Wp, Hp) => {
    const key = `${Wp}x${Hp}`;
    if (bufs && bufKey === key) return bufs;
    const mk = (w, h) => {
      const canvas = makeOffscreen(ctx2d, w, h);
      return canvas ? { canvas, ctx: canvas.getContext('2d') } : null;
    };
    const hw = Math.ceil(Wp / 2);
    const hh = Math.ceil(Hp / 2);
    bufs = {
      frame: mk(Wp, Hp),
      ground: mk(Wp, Hp),
      scratch: mk(Wp, Hp),
      shadow: mk(Wp, Hp),
      half: mk(hw, hh),
      levels: COC_LEVELS.map((lv) => (lv === 0 ? null : mk(Wp, Hp))),
    };
    bufKey = key;
    return bufs;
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
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return gradeStopMotion(rgba, w, h, styleState.params.coolGrade, styleState.flickerGain);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const scale = H / 720;
        const pad = Math.round(28 * scale);
        const Wp = W + pad * 2;
        const Hp = H + pad * 2;
        const B = ensureBuffers(ctx2d, Wp, Hp);
        if (!B.frame) return;
        const R = makeRig(st.cam, W, H, pad);

        const kun = kunItems(R, st);
        const boat = boatItems(R, st);
        const fisher = fisherItems(R, st);
        const pile = pileItems(R);
        const props = propItems(R);
        const fx = effectItems(R, st);

        const g = B.ground.ctx;
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalAlpha = 1;
        g.filter = 'none';
        paintDesk(g, R, Wp, Hp);
        const seaFootprint = { min: [SEA_RECT.x0, 0, SEA_RECT.z0], max: [SEA_RECT.x1, SEA_TOP, SEA_RECT.z1] };
        castShadows(g, R, [...pile, ...props, seaFootprint], 0, B.shadow, scale);
        paintSea(g, R, st);
        castShadows(g, R, [...kun, ...boat, ...fisher].filter((it) => it.cast), SEA_TOP, B.shadow, scale);

        const fc = B.frame.ctx;
        fc.setTransform(1, 0, 0, 1, 0, 0);
        fc.globalAlpha = 1;
        fc.filter = 'none';
        compositeGround(fc, B.ground.canvas, R, B);

        const order = paintOrder([...props, ...pile, ...kun, ...boat, ...fisher, ...fx], R);
        const sc = B.scratch.ctx;
        sc.setTransform(1, 0, 0, 1, 0, 0);
        sc.clearRect(0, 0, Wp, Hp);
        let cur = 0;
        let dirty = false;
        const flush = () => {
          if (!dirty) return;
          blurOnto(fc, B.scratch.canvas, COC_LEVELS[cur], B.half);
          sc.clearRect(0, 0, Wp, Hp);
          dirty = false;
        };
        for (const it of order) {
          const lvl = nearestLevel(R.coc(it.depth));
          if (lvl !== cur) {
            flush();
            cur = lvl;
          }
          if (lvl === 0) it.draw(fc);
          else {
            it.draw(sc);
            dirty = true;
          }
        }
        flush();

        ctx2d.drawImage(B.frame.canvas, pad, pad, W, H, 0, 0, W, H);
        paintTitle(ctx2d, W, H, st);
      },
    },
    dispose() {
      bufs = null;
    },
  };
}

/** 调色：按张曝光微闪 → 高光端偏冷保白 → 饱和略提 → 软对比 → 轻暗角。 */
export function gradeStopMotion(rgba, w, h, cool, flicker) {
  const out = new Uint8ClampedArray(rgba.length);
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const inv = 1 / (cx * cx + cy * cy || 1);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let r = (rgba[i] / 255) * flicker;
      let g = (rgba[i + 1] / 255) * flicker;
      let b = (rgba[i + 2] / 255) * flicker;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const hi = clamp((lum - 0.35) / 0.65, 0, 1);
      const k = cool * hi * hi * (3 - 2 * hi);
      r -= 0.05 * k;
      g -= 0.006 * k;
      b += 0.045 * k;
      const l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l2 + (r - l2) * 1.1;
      g = l2 + (g - l2) * 1.1;
      b = l2 + (b - l2) * 1.1;
      const dx = x - cx;
      const dy = y - cy;
      const vig = 1 - 0.14 * (dx * dx + dy * dy) * inv;
      const curve = (v) => {
        const c = clamp(v, 0, 1);
        return (c + 0.22 * (c * c * (3 - 2 * c) - c)) * vig;
      };
      out[i] = Math.round(clamp(curve(r), 0, 1) * 255);
      out[i + 1] = Math.round(clamp(curve(g), 0, 1) * 255);
      out[i + 2] = Math.round(clamp(curve(b), 0, 1) * 255);
      out[i + 3] = rgba[i + 3];
    }
  }
  return out;
}
