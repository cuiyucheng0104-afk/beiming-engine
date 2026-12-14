// 来源：本文件参考 肖雄 sy-style-100 固定快照里 10-glass 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/10-glass/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 磨砂渐变珠 · 合成侧。三层：
//   1. paintBackdrop：Canvas2D 画弥散渐变背景——大半径柔边色团、极光带、海图细线、星点、鲲星、
//      地平线与海面反光、网绳和毛笔大字。玻璃要弯的就是这些清晰的细东西。
//   2. glassPass：读回像素后纯 JS 逐像素盖玻璃。每个形体是圆角矩形的有向距离，按各自的融合半径做平滑并集；
//      边缘斜面向内折射、透镜珠中心放大、最外一圈红蓝分离、磨砂模糊加乳白、左上主高光与右下内反光、
//      形体下方软投影，最后整帧加约四分之三级的抖动防色阶。
//   3. paintOverlay：玻璃之上的面板文字、小图标、浮球网线和滑轨刻度。
// 纯同构模块：不读时钟、不用全局随机数；只在 renderCanvas 里碰画布。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { TAU, clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BIG_TITLE, CAPTION_TEXT, DESIGN, KUN_LINKS, KUN_STARS, LAYOUT, PANEL_TEXT, START_KM, evaluate,
} from './evaluate.mjs';

// ---------- 玻璃的几何 ----------

/** 圆角矩形的有向距离（设计像素，内负外正）。 */
export function roundBoxDistance(dx, dy, hw, hh, corner) {
  const qx = Math.abs(dx) - hw + corner;
  const qy = Math.abs(dy) - hh + corner;
  const ox = qx > 0 ? qx : 0;
  const oy = qy > 0 ? qy : 0;
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - corner;
}

/** 带半径 k 的平滑并集：两形体相距小于 k 时长出液桥；k=0 退化成硬并集。 */
export function meltUnion(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
  return b + (a - b) * h - k * h * (1 - h);
}

/** 整组形体在设计坐标 (x, y) 处的距离。 */
export function fieldDistance(shapes, x, y) {
  let d = 1e9;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    d = meltUnion(d, roundBoxDistance(x - s.x, y - s.y, s.hw, s.hh, s.corner), s.melt);
  }
  return d;
}

// 按距离加权混合各形体的材质：融合处两边的磨砂、斜面宽度、透镜量平滑过渡。
function surfaceAt(shapes, x, y, out) {
  let wsum = 0;
  let frost = 0;
  let bevel = 0;
  let lensW = 0;
  out.lens = 0;
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    const di = roundBoxDistance(x - s.x, y - s.y, s.hw, s.hh, s.corner);
    const w = Math.exp(-Math.max(di, 0) / 9);
    wsum += w;
    frost += w * s.frost;
    bevel += w * s.bevel;
    if (s.lens * w > lensW) {
      lensW = s.lens * w;
      out.lens = s.lens;
      out.lx = s.x;
      out.ly = s.y;
      out.lr = Math.max(s.hw, 1);
    }
  }
  out.frost = wsum > 0 ? frost / wsum : 0;
  out.bevel = wsum > 0 ? Math.max(bevel / wsum, 2) : 20;
  return out;
}

// ---------- 采样 ----------

let BLUR = null;

/** 两遍可分离方框模糊（近似高斯），供磨砂采样。缓冲按尺寸复用。 */
function blurredBackdrop(src, w, h, r) {
  if (!BLUR || BLUR.w !== w || BLUR.h !== h) {
    BLUR = { w, h, a: new Float32Array(w * h * 4), b: new Float32Array(w * h * 4) };
  }
  const { a, b } = BLUR;
  const run = (from, to, horizontal) => {
    const n = horizontal ? w : h;
    const lines = horizontal ? h : w;
    const step = horizontal ? 4 : 4 * w;
    const inv = 1 / (2 * r + 1);
    for (let line = 0; line < lines; line++) {
      const base = horizontal ? line * w * 4 : line * 4;
      for (let ch = 0; ch < 3; ch++) {
        let acc = 0;
        for (let i = -r; i <= r; i++) acc += from[base + clamp(i, 0, n - 1) * step + ch];
        for (let i = 0; i < n; i++) {
          to[base + i * step + ch] = acc * inv;
          const add = i + r + 1 < n ? i + r + 1 : n - 1;
          const sub = i - r > 0 ? i - r : 0;
          acc += from[base + add * step + ch] - from[base + sub * step + ch];
        }
      }
    }
  };
  run(src, a, true);
  run(a, b, false);
  run(b, a, true);
  run(a, b, false);
  return b;
}

function bilinear(buf, w, h, fx, fy, ch) {
  const x = clamp(fx - 0.5, 0, w - 1);
  const y = clamp(fy - 0.5, 0, h - 1);
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = x - x0;
  const ty = y - y0;
  const top = buf[(y0 * w + x0) * 4 + ch] * (1 - tx) + buf[(y0 * w + x1) * 4 + ch] * tx;
  const bot = buf[(y1 * w + x0) * 4 + ch] * (1 - tx) + buf[(y1 * w + x1) * 4 + ch] * tx;
  return top + (bot - top) * ty;
}

function nearest(buf, w, h, fx, fy, ch) {
  const x = clamp(Math.floor(fx), 0, w - 1);
  const y = clamp(Math.floor(fy), 0, h - 1);
  return buf[(y * w + x) * 4 + ch];
}

// ---------- 玻璃着色 ----------

const SHADOW = Object.freeze({ drop: 12, reach: 26, depth: 0.22 }); // 软投影：下移 12，向外 26 内淡尽
const KEY = Object.freeze({ x: -0.6, y: -0.8 }); // 主光从左上来
const FROST_RADIUS = 10; // 设计像素

function rowSpans(shapes, sx, sy, w, h) {
  return shapes.map((s) => {
    const m = 0.3 * s.melt + 50;
    return {
      x0: clamp(Math.floor((s.x - s.hw - m) * sx), 0, w - 1),
      x1: clamp(Math.ceil((s.x + s.hw + m) * sx), 0, w - 1),
      y0: clamp(Math.floor((s.y - s.hh - m) * sy), 0, h - 1),
      y1: clamp(Math.ceil((s.y + s.hh + m + SHADOW.drop) * sy), 0, h - 1),
    };
  });
}

/**
 * 把一组玻璃形体盖到 src 上，返回新缓冲。形体在 1280×720 设计坐标里，按画幅缩放。
 * look: { frost, refraction, dispersion, rimLight }。
 */
export function glassPass(src, w, h, shapes, look, frame = 0) {
  checkRgba(src, [w, h], card.id);
  const out = new Uint8ClampedArray(src);
  const sx = w / DESIGN.w;
  const sy = h / DESIGN.h;
  const s = Math.min(sx, sy);
  const live = (shapes ?? []).filter((q) => q.hw > 0.01 && q.hh > 0.01);
  if (live.length) {
    const fr = Math.round(FROST_RADIUS * s);
    const blur = fr >= 1 && look.frost > 0 ? blurredBackdrop(src, w, h, fr) : src;
    const boxes = rowSpans(live, sx, sy, w, h);
    const surf = { frost: 0, bevel: 20, lens: 0, lx: 0, ly: 0, lr: 1 };
    const shadePixel = (x, y) => {
      const px = (x + 0.5) / sx;
      const py = (y + 0.5) / sy;
      const d = fieldDistance(live, px, py);
      const i = (y * w + x) * 4;
      let r = src[i];
      let g = src[i + 1];
      let b = src[i + 2];
      if (d > -2) {
        const ds = fieldDistance(live, px, py - SHADOW.drop);
        const k = SHADOW.depth * (1 - smoothstep(-6, SHADOW.reach, ds)) * smoothstep(-4, 10, d);
        r *= 1 - k;
        g *= 1 - k;
        b *= 1 - k;
      }
      const cover = clamp(0.5 - d * s, 0, 1);
      if (cover > 0) {
        const e = 0.75;
        let nx = fieldDistance(live, px + e, py) - fieldDistance(live, px - e, py);
        let ny = fieldDistance(live, px, py + e) - fieldDistance(live, px, py - e);
        const nl = Math.hypot(nx, ny);
        if (nl > 1e-6) {
          nx /= nl;
          ny /= nl;
        } else {
          nx = 0;
          ny = 0;
        }
        surfaceAt(live, px, py, surf);
        const edge = 1 - clamp(-d / surf.bevel, 0, 1);
        // 斜面折射：越靠边弯得越狠，中间只整体轻推一点（看起来微微放大）。
        const bend = look.refraction * (1.45 * Math.min(surf.bevel, 30) * edge ** 2.5 + 2.5);
        let ox = -nx * bend;
        let oy = -ny * bend;
        let lensSpot = 0;
        let lensRing = 0;
        if (surf.lens > 0) {
          const qx = px - surf.lx;
          const qy = py - surf.ly;
          const rr = Math.hypot(qx, qy) / surf.lr;
          if (rr < 1.05) {
            const wq = surf.lens * smoothstep(1.05, 0.9, rr);
            const mag = 0.46 * (1 - Math.min(rr, 1) ** 2);
            const lip = (1 - clamp(-d / 22, 0, 1)) ** 2;
            ox += (-qx * mag - nx * 20 * lip * look.refraction - ox) * wq;
            oy += (-qy * mag - ny * 20 * lip * look.refraction - oy) * wq;
            const hx = qx / surf.lr + 0.36;
            const hy = (qy / surf.lr + 0.5) * 1.6;
            lensSpot = surf.lens * smoothstep(0.26, 0, Math.hypot(hx, hy) - 0.04);
            lensRing = surf.lens * smoothstep(0.74, 0.97, rr);
          }
        }
        const disp = 0.085 * look.dispersion * edge ** 1.4;
        const fx = x + 0.5;
        const fy = y + 0.5;
        const frost = clamp(surf.frost * look.frost, 0, 1);
        const pick = (k, ch) => {
          const qx = fx + ox * k * sx;
          const qy = fy + oy * k * sy;
          const sharp = bilinear(src, w, h, qx, qy, ch);
          return frost > 0 ? sharp + (nearest(blur, w, h, qx, qy, ch) - sharp) * frost : sharp;
        };
        let cr = pick(1 + disp, 0);
        let cg = pick(1, 1);
        let cb = pick(1 - disp, 2);
        // 珠身：一点乳白，磨砂越重越白，整体略提亮。
        const milk = 0.03 + 0.1 * frost;
        cr = (cr + (255 - cr) * milk) * 1.04;
        cg = (cg + (255 - cg) * milk) * 1.04;
        cb = (cb + (255 - cb) * milk) * 1.04;
        const sheen = edge * edge * edge;
        const facing = nx * KEY.x + ny * KEY.y;
        const key = Math.max(facing, 0) ** 2;
        const inner = Math.max(-facing, 0) ** 3;
        let lift = 255 * (0.065 * sheen + 0.05 * smoothstep(0, -1, ny) * edge + 0.1 * look.rimLight * key * edge ** 4);
        const shade = 1 - 0.2 * sheen * smoothstep(-0.2, 0.8, ny) - 0.12 * lensRing;
        // 贴着轮廓里侧的一道细亮线：左上最亮（主光），右下一道弱的内反光。
        const band = smoothstep(2.4, 0.4, Math.abs(d * s + 1.3));
        lift += 255 * look.rimLight * (band * (0.14 + 0.95 * key + 0.42 * inner) + 0.5 * lensSpot);
        cr = cr * shade + lift;
        cg = cg * shade + lift;
        cb = cb * shade + lift;
        r += (cr - r) * cover;
        g += (cg - g) * cover;
        b += (cb - b) * cover;
      }
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
    };
    const spans = [];
    for (let y = 0; y < h; y++) {
      spans.length = 0;
      for (const b of boxes) if (y >= b.y0 && y <= b.y1) spans.push([b.x0, b.x1]);
      if (!spans.length) continue;
      spans.sort((p, q) => p[0] - q[0]);
      let cursor = -1;
      for (const [a0, a1] of spans) {
        for (let x = Math.max(a0, cursor + 1); x <= a1; x++) {
          shadePixel(x, y);
        }
        if (a1 > cursor) cursor = a1;
      }
    }

  }
  // 整帧抖动（幅度约四分之三级）：大面积渐变不出色阶断层。
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      let q = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(frame + 1, 1442695041);
      q = Math.imul(q ^ (q >>> 13), 1274126177);
      const n = (((q ^ (q >>> 16)) & 1023) / 1023 - 0.5) * 1.5;
      out[i] += n;
      out[i + 1] += n;
      out[i + 2] += n;
    }
  }
  return out;
}

// ---------- 背景 ----------

const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(4)})`;
const ROSE = [242, 56, 127];
const SEA_CYAN = [25, 185, 232];
const VIOLET = [148, 70, 255];
const RIBBON_TINTS = [[70, 230, 190], [190, 140, 255]];

function hazeSpots(params) {
  return [
    { x: 0.12, y: 0.22, r: 0.4, rgb: ROSE, ph: 0.4 },
    { x: 0.86, y: 0.14, r: 0.46, rgb: parseHexColor(params.coolGlow), ph: 1.9 },
    { x: 0.7, y: 0.66, r: 0.44, rgb: parseHexColor(params.warmGlow), ph: 3.3 },
    { x: 0.2, y: 0.88, r: 0.38, rgb: SEA_CYAN, ph: 4.6 },
    { x: 0.48, y: 0.4, r: 0.3, rgb: VIOLET, ph: 2.6 },
  ];
}

/** 背景层，全部在 1280×720 设计坐标里画。 */
export function paintBackdrop(c, w, h, st) {
  const t = st.t;
  const bd = st.backdrop;
  const H0 = LAYOUT.horizon;
  const warm = parseHexColor(st.params.warmGlow);
  c.save();
  c.scale(w / DESIGN.w, h / DESIGN.h);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 1;
  const base = c.createLinearGradient(0, 0, 0, DESIGN.h);
  base.addColorStop(0, '#070a24');
  base.addColorStop(0.5, '#170f44');
  base.addColorStop(0.65, '#251049');
  base.addColorStop(1, '#0d0820');
  c.fillStyle = base;
  c.fillRect(0, 0, DESIGN.w, DESIGN.h);

  // 弥散色团：大半径柔边径向渐变，滤色叠加，慢慢漂。
  c.globalCompositeOperation = 'screen';
  for (const q of hazeSpots(st.params)) {
    const cx = (q.x + 0.05 * Math.sin(0.31 * t + q.ph)) * DESIGN.w;
    const cy = (q.y + 0.04 * Math.cos(0.27 * t + 1.4 * q.ph)) * DESIGN.h;
    const rr = q.r * DESIGN.w * (0.96 + 0.06 * Math.sin(0.45 * t + q.ph));
    const gr = c.createRadialGradient(cx, cy, 0, cx, cy, rr);
    gr.addColorStop(0, rgba(q.rgb, 0.78));
    gr.addColorStop(0.45, rgba(q.rgb, 0.34));
    gr.addColorStop(1, rgba(q.rgb, 0));
    c.fillStyle = gr;
    c.fillRect(0, 0, DESIGN.w, DESIGN.h);
  }
  // 极光带：同一条曲线叠几层由宽到窄的淡描边，边缘自然发虚。
  for (let j = 0; j < 2; j++) {
    c.beginPath();
    for (let i = -4; i <= 52; i++) {
      const x = (i / 48) * DESIGN.w; // 两端伸出画外，宽描边的断口不进画面
      const y = 190 + 95 * j + 26 * Math.sin(i * 0.31 + 0.55 * t + 2 * j) + 48 * Math.sin(i * 0.12 - 0.35 * t + j);
      if (i === -4) c.moveTo(x, y);
      else c.lineTo(x, y);
    }
    [[84, 0.045], [56, 0.06], [34, 0.07], [16, 0.08]].forEach(([lw, a]) => {
      c.strokeStyle = rgba(RIBBON_TINTS[j], a);
      c.lineWidth = lw;
      c.stroke();
    });
  }
  c.globalCompositeOperation = 'source-over';

  // 海图细线与星点：只在天上。
  c.strokeStyle = 'rgba(255,255,255,0.06)';
  c.lineWidth = 1;
  c.beginPath();
  for (let x = 64; x < DESIGN.w; x += 64) {
    c.moveTo(x + 0.5, 0);
    c.lineTo(x + 0.5, H0);
  }
  for (let y = 64; y < H0; y += 64) {
    c.moveTo(0, y + 0.5);
    c.lineTo(DESIGN.w, y + 0.5);
  }
  c.stroke();
  for (let i = 0; i < 90; i++) {
    const x = hash1d(i, 11) * DESIGN.w;
    const y = hash1d(i, 23) * (H0 - 24);
    const sz = 1 + 1.5 * hash1d(i, 37);
    c.fillStyle = `rgba(255,255,255,${(0.3 + 0.55 * Math.abs(Math.sin(1.7 * t + i))).toFixed(3)})`;
    c.fillRect(x, y, sz, sz);
  }

  // 鲲星：透镜飘到时整组亮起来。
  const glow = bd.kunGlow;
  c.strokeStyle = `rgba(220,235,255,${(0.16 + 0.5 * glow).toFixed(3)})`;
  c.lineWidth = 1.2;
  c.beginPath();
  for (const [a, b] of KUN_LINKS) {
    c.moveTo(KUN_STARS[a][0], KUN_STARS[a][1]);
    c.lineTo(KUN_STARS[b][0], KUN_STARS[b][1]);
  }
  c.stroke();
  KUN_STARS.forEach(([x, y], i) => {
    const halo = 6 + 10 * glow;
    const hg = c.createRadialGradient(x, y, 0, x, y, halo);
    hg.addColorStop(0, `rgba(235,245,255,${(0.35 + 0.5 * glow).toFixed(3)})`);
    hg.addColorStop(1, 'rgba(235,245,255,0)');
    c.fillStyle = hg;
    c.fillRect(x - halo, y - halo, 2 * halo, 2 * halo);
    c.fillStyle = 'rgba(255,255,255,0.95)';
    c.beginPath();
    c.arc(x, y, i === 0 ? 2.8 + glow : 1.9 + glow, 0, TAU);
    c.fill();
  });

  // 海面：压暗，地平线一道亮线，越近越宽越疏的反光短线，靠近霞光处带暖色。
  const sea = c.createLinearGradient(0, H0, 0, DESIGN.h);
  sea.addColorStop(0, 'rgba(6,8,26,0.22)');
  sea.addColorStop(1, 'rgba(3,4,16,0.58)');
  c.fillStyle = sea;
  c.fillRect(0, H0, DESIGN.w, DESIGN.h - H0);
  c.fillStyle = rgba([255, 214, 196], 0.42);
  c.fillRect(0, H0, DESIGN.w, 1.2);
  for (let j = 0; j < 30; j++) {
    const y = H0 + 5 + 7 * j + 0.2 * j * j;
    if (y > DESIGN.h) break;
    c.lineWidth = 1 + 0.06 * j;
    for (let m = 0; m < 10; m++) {
      const x = hash1d(j * 31 + m, 5) * DESIGN.w + 26 * Math.sin(0.6 * t + j + m);
      const len = (8 + 30 * hash1d(j * 31 + m, 9)) * (1 + 0.08 * j);
      const sun = 1 - smoothstep(60, 300, Math.abs(x - 900));
      c.strokeStyle = sun > 0.05 ? rgba(warm, 0.16 + 0.45 * sun) : 'rgba(170,190,255,0.16)';
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + len, y);
      c.stroke();
    }
  }

  // 网绳：穿过各个浮球，球与球之间下垂。画在背景里，玻璃会把它弯过去。
  const pts = bd.rope;
  if (bd.ropeAlpha > 0.003 && pts.length >= 2) {
    c.strokeStyle = `rgba(240,230,255,${(0.6 * bd.ropeAlpha).toFixed(3)})`;
    c.lineWidth = 2.4;
    c.beginPath();
    c.moveTo(-20, pts[0][1] + 14);
    c.quadraticCurveTo((pts[0][0] - 20) / 2, pts[0][1] + 24, pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1];
      const [bx, by] = pts[i];
      c.quadraticCurveTo((ax + bx) / 2, Math.max(ay, by) + 16, bx, by);
    }
    const [lx, ly] = pts[pts.length - 1];
    c.quadraticCurveTo((lx + DESIGN.w + 20) / 2, ly + 24, DESIGN.w + 20, ly + 14);
    c.stroke();
  }

  // 毛笔大字“北冥”，和后来写进背景的一行字幕。
  const T = LAYOUT.bigTitle;
  c.fillStyle = 'rgba(255,255,255,0.95)';
  c.font = `400 ${T.px}px "MaShanZheng"`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(BIG_TITLE, T.x, T.y);
  if (bd.captionAlpha > 0.003) {
    c.font = '700 30px "NotoSansSC"';
    c.letterSpacing = '16px';
    c.fillStyle = `rgba(255,255,255,${(0.92 * bd.captionAlpha).toFixed(3)})`;
    c.fillText(CAPTION_TEXT, LAYOUT.caption.x + 8, LAYOUT.caption.y);
    c.letterSpacing = '0px';
  }
  c.restore();
}

// ---------- 玻璃之上 ----------

function kunIcon(c, x, y, s) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.fillStyle = 'rgba(255,255,255,0.96)';
  c.beginPath();
  c.ellipse(-2, 0, 15, 8, 0, 0, TAU);
  c.fill();
  c.beginPath();
  c.moveTo(10, 0);
  c.lineTo(22, -9);
  c.lineTo(19, 0);
  c.lineTo(22, 9);
  c.closePath();
  c.fill();
  c.fillStyle = 'rgba(40,20,90,0.9)';
  c.beginPath();
  c.arc(-10, -2, 1.8, 0, TAU);
  c.fill();
  c.restore();
}

function widthOf(c, text, fallbackPx) {
  const m = typeof c.measureText === 'function' ? c.measureText(text) : null;
  return m && Number.isFinite(m.width) ? m.width : text.length * fallbackPx;
}

/** 玻璃上的内容：面板文字与航线、浮球网线、滑轨两端刻度。 */
export function paintOverlay(c, w, h, st) {
  c.save();
  c.scale(w / DESIGN.w, h / DESIGN.h);
  c.globalCompositeOperation = 'source-over';
  c.textAlign = 'left';
  c.textBaseline = 'alphabetic';
  const p = st.panel;
  if (p && p.contentAlpha > 0.003) {
    const a = p.contentAlpha;
    const x0 = p.cx - p.hw;
    const x1 = p.cx + p.hw;
    c.globalAlpha = a;
    const bx = x0 + 66;
    const badge = c.createLinearGradient(bx - 38, p.cy - 38, bx + 38, p.cy + 38);
    badge.addColorStop(0, rgba(parseHexColor(st.params.warmGlow), 1));
    badge.addColorStop(0.5, rgba(ROSE, 1));
    badge.addColorStop(1, rgba(parseHexColor(st.params.coolGlow), 1));
    c.fillStyle = badge;
    c.beginPath();
    c.arc(bx, p.cy, 38, 0, TAU);
    c.fill();
    kunIcon(c, bx, p.cy, 1.25);

    const tx = x0 + 124;
    c.font = '700 30px "NotoSansSC"';
    c.fillStyle = 'rgba(255,255,255,0.96)';
    if (p.swap < 1) {
      c.globalAlpha = a * (1 - p.swap);
      c.fillText(PANEL_TEXT.seeking, tx, p.cy - 6);
    }
    if (p.swap > 0) {
      c.globalAlpha = a * p.swap;
      c.fillText(PANEL_TEXT.home, tx, p.cy - 6);
    }
    c.globalAlpha = a;
    c.font = '500 19px "NotoSansSC"';
    c.fillStyle = 'rgba(255,255,255,0.74)';
    c.fillText(PANEL_TEXT.to, tx, p.cy + 30);
    const nx = tx + widthOf(c, PANEL_TEXT.to, 19) + 10;
    const num = String(p.km);
    c.font = '500 26px "Barlow"';
    c.fillStyle = 'rgba(255,255,255,0.96)';
    c.fillText(num, nx, p.cy + 31);
    c.font = '400 18px "Barlow"';
    c.fillStyle = 'rgba(255,255,255,0.74)';
    c.fillText(PANEL_TEXT.unit, nx + widthOf(c, num, 13) + 6, p.cy + 31);

    // 右侧小航线：虚线从远洋到港口，亮点按剩余里程走。
    const ra = x1 - 210;
    const rb = x1 - 46;
    const ry = p.cy + 4;
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 2;
    c.setLineDash?.([5, 6]);
    c.beginPath();
    c.moveTo(ra, ry);
    c.lineTo(rb, ry);
    c.stroke();
    c.setLineDash?.([]);
    c.beginPath();
    c.arc(ra, ry, 6, 0, TAU);
    c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.9)';
    c.fillRect(rb - 5, ry - 5, 10, 10);
    const boat = ra + (rb - ra) * (1 - p.km / START_KM);
    c.fillStyle = 'rgba(255,255,255,1)';
    c.beginPath();
    c.arc(boat, ry, 5.5, 0, TAU);
    c.fill();
    c.globalAlpha = 1;
  }

  // 浮球外面那层网：一圈赤道、一圈经线；变成透镜或滑珠（磨砂减轻）时淡出。
  for (const s of st.shapes) {
    if (!s.id.startsWith('float') && s.id !== 'lens') continue;
    const a = smoothstep(0.45, 0.65, s.frost) * smoothstep(6, 20, s.hw);
    if (a < 0.01) continue;
    c.lineWidth = 1.3;
    c.strokeStyle = `rgba(255,255,255,${(0.34 * a).toFixed(3)})`;
    c.beginPath();
    c.ellipse(s.x, s.y + 2, s.hw * 0.97, s.hh * 0.3, 0, 0, TAU);
    c.stroke();
    c.strokeStyle = `rgba(255,255,255,${(0.2 * a).toFixed(3)})`;
    c.beginPath();
    c.ellipse(s.x, s.y, s.hw * 0.32, s.hh * 0.97, 0, 0, TAU);
    c.stroke();
  }

  // 滑轨两端：起点 23，终点 0。
  if (st.trackAlpha > 0.003) {
    const T = LAYOUT.track;
    c.font = '400 18px "Barlow"';
    c.textBaseline = 'middle';
    c.fillStyle = `rgba(255,255,255,${(0.72 * st.trackAlpha).toFixed(3)})`;
    c.textAlign = 'right';
    c.fillText(String(START_KM), T.x0 - 40, T.y);
    c.textAlign = 'left';
    c.fillText('0', T.x1 + 40, T.y);
  }
  c.restore();
}

// ---------- 卡的入口 ----------

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let state = null;
  return {
    apply(f, dt = 0) {
      state = evaluate(ctx, resolved, f, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      /** 把当前帧的玻璃形体盖到任意画面上（不画文字）。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (!state) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return glassPass(rgba, w, h, state.shapes, resolved, state.frame);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const st = externalState ?? state ?? evaluate(ctx, resolved, 0, 0).styleState;
        paintBackdrop(ctx2d, w, h, st);
        const img = ctx2d.getImageData(0, 0, w, h);
        img.data.set(glassPass(img.data, w, h, st.shapes, st.params ?? resolved, st.frame));
        ctx2d.putImageData(img, 0, 0);
        paintOverlay(ctx2d, w, h, st);
      },
    },
    dispose() {
      state = null;
      BLUR = null;
    },
  };
}
