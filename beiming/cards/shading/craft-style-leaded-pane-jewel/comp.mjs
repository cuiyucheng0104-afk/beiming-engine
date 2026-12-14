// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 stained-glass 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/stained-glass/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 铅条镶嵌窗：合成侧。纯 JS 逐像素：
// 1. 每块玻璃是一个有向距离场。从前往后找第一块盖住这个点的玻璃，铅条只算它和排在它前面那几块的边界，
//    所以被挡住的玻璃的边不会透出来；没盖住就落到手切菱形底格上。边框是外沿铅条、带金珠的红边、带卷草的白边。
// 2. 玻璃色 = 背光 × 透射色 × 片纹（各片自己的拉丝方向、色偏、厚薄云、气泡、近铅条的老化暗边）× 棕色釉绘线，
//    再加一层风化雾。背光 = 很弱的天光 + 日光带（只有光带照到的那一格才透出宝石色）。
// 3. 石墙、窗洞斜面、铁拉条、窗台、腰线、墙脚按室内弱光 + 亮窗溢光着色；地面是大块不规则石板。
// 4. 每帧先在低分辨率算出被照窗的透射光图，模糊去饱和后按日高反投到地面成光斑、沿光路积分成光柱、撒浮尘。
// 5. 泛光（亮玻璃吃掉铅条）、裂纹闪白、焊花、暗角，最后保色相色调映射、抖动、编码 sRGB。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import {
  COURSE, CREATURE, CRACK_ORIGIN, DIPPER, DIPPER_LINKS, FLOOR_VIEW, FLOOR_Y, PANE, PANE_X, PLINTH_Y,
  RIM_DEPTH, ROSETTE, SADDLE_BARS, SILL, SURROUND, TITLE, evaluate,
} from './evaluate.mjs';

/** 屏上出现的全部文字（只用马善政子集里的字）。 */
export const SCREEN_TEXT = Object.freeze({ title: TITLE.text });

// ---------------------------------------------------------------- 色彩

const TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  TO_LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const ENC_N = 4096;
const ENC_LUT = new Float32Array(ENC_N + 1);
for (let i = 0; i <= ENC_N; i++) {
  const v = i / ENC_N;
  ENC_LUT[i] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
}

export function hexToRgb(hex) {
  const s = String(hex).trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  const v = Number.parseInt(full, 16);
  if (!Number.isFinite(v) || full.length !== 6) return [128, 128, 128];
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const linOf = (hex) => hexToRgb(hex).map((c) => TO_LIN[c]);

/** 玻璃色序号（片表里用序号，逐像素时少查表）。ground、hot 由参数决定，其余固定。 */
export const GLASS = Object.freeze({ ground: 0, hot: 1, deep: 2, gold: 3, teal: 4, tealDeep: 5, murrey: 6, white: 7, sky: 8, iron: 9 });
const FIXED_HEX = Object.freeze({
  deep: '#182C74', gold: '#DE9F2C', teal: '#21806C', tealDeep: '#155447', murrey: '#6C2B68', white: '#D2DDC8', sky: '#5F86C6', iron: '#2A2E33',
});
const AMBER_STAR = linOf('#FFD08A');
const MOON_TINT = [0.55, 0.66, 1.0];
const SKY_TINT = [0.62, 0.72, 0.95];
const LEAD_LIN = 0.0045;
const ROOM = [0.034, 0.032, 0.03];
const GILT = linOf('#E8B45A');

export function glassPalette(params) {
  const keys = Object.keys(GLASS);
  const out = new Array(keys.length);
  for (const k of keys) {
    const hex = k === 'ground' ? params.groundColor : k === 'hot' ? params.hotColor : FIXED_HEX[k];
    out[GLASS[k]] = linOf(hex);
  }
  return out;
}

/**
 * 保色相色调映射：先按最大通道整体压缩（深蓝仍是深蓝，不会变粉蓝），
 * 只在极亮处才渐渐改成逐通道压缩，让太阳盘可以烧成白。输入输出都是线性值。
 */
export function toneMap(r, g, b, out = [0, 0, 0]) {
  const m = Math.max(r, g, b);
  if (m <= 1e-7) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  const k = (1 - Math.exp(-m)) / m;
  let r1 = r * k;
  let g1 = g * k;
  let b1 = b * k;
  const w = smoothstep(2.4, 7.5, m);
  if (w > 0) {
    r1 = lerp(r1, 1 - Math.exp(-r), w);
    g1 = lerp(g1, 1 - Math.exp(-g), w);
    b1 = lerp(b1, 1 - Math.exp(-b), w);
  }
  out[0] = r1; out[1] = g1; out[2] = b1;
  return out;
}

// ---------------------------------------------------------------- 平铺噪声（模块加载时生成一次）

const NT = 256;
const NMASK = NT - 1;
const NOISE = (() => {
  const t = new Float32Array(NT * NT);
  const rng = makeRng('leaded-pane-jewel/cloud');
  for (const [cells, amp] of [[8, 0.5], [16, 0.26], [32, 0.15], [64, 0.09]]) {
    const lat = Float32Array.from({ length: cells * cells }, () => rng.next());
    const span = NT / cells;
    for (let y = 0; y < NT; y++) {
      const gy = y / span;
      const iy = Math.floor(gy);
      let fy = gy - iy;
      fy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < NT; x++) {
        const gx = x / span;
        const ix = Math.floor(gx);
        let fx = gx - ix;
        fx = fx * fx * (3 - 2 * fx);
        const a = lat[(iy % cells) * cells + (ix % cells)];
        const b = lat[(iy % cells) * cells + ((ix + 1) % cells)];
        const c = lat[((iy + 1) % cells) * cells + (ix % cells)];
        const d = lat[((iy + 1) % cells) * cells + ((ix + 1) % cells)];
        t[y * NT + x] += amp * lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
      }
    }
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of t) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < t.length; i++) t[i] = (t[i] - lo) / (hi - lo);
  return t;
})();

function nz(x, y) {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const ax = x - fx;
  const ay = y - fy;
  const x0 = fx & NMASK;
  const y0 = fy & NMASK;
  const x1 = (x0 + 1) & NMASK;
  const y1 = (y0 + 1) & NMASK;
  const a = NOISE[y0 * NT + x0];
  const b = NOISE[y0 * NT + x1];
  const c = NOISE[y1 * NT + x0];
  const d = NOISE[y1 * NT + x1];
  return a + (b - a) * ax + (c - a) * ay + (a - b - c + d) * ax * ay;
}

const fract = (v) => v - Math.floor(v);

// ---------------------------------------------------------------- 距离场与暂存

// 最近一次求距离时的片内坐标、沿轴参数和带符号的横向偏移；逐像素循环里不分配对象。
let SX = 0;
let SY = 0;
let SH = 0;
let SQ = 0;

function sdTaper(px, py, ax, ay, bx, by, ra, rb) {
  const ex = bx - ax;
  const ey = by - ay;
  const l2 = ex * ex + ey * ey;
  let h = ((px - ax) * ex + (py - ay) * ey) / l2;
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  const qx = px - ax - ex * h;
  const qy = py - ay - ey * h;
  SH = h;
  SQ = (qx * ey - qy * ex) / Math.sqrt(l2);
  return Math.sqrt(qx * qx + qy * qy) - (ra + (rb - ra) * h);
}

function segDist(px, py, ax, ay, bx, by) {
  const ex = bx - ax;
  const ey = by - ay;
  let h = ((px - ax) * ex + (py - ay) * ey) / (ex * ex + ey * ey);
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  return Math.hypot(px - ax - ex * h, py - ay - ey * h);
}

/** 尖拱窗洞的有向距离（窗内坐标，里面为负）：两段圆心在对侧起拱点、半径为窗宽的圆弧 + 直边 + 窗台。 */
export function lancetSd(u, v) {
  const au = Math.abs(u);
  const dv = v - PANE.spring;
  if (dv < 0) return Math.hypot(au + PANE.half, dv) - 2 * PANE.half;
  return Math.max(au - PANE.half, v - PANE.sill);
}

/** 外圈大尖拱的有向距离（世界坐标）。 */
function surroundSd(x, y) {
  const ax = Math.abs(x);
  const dy = y - SURROUND.spring;
  const c = SURROUND.radius - SURROUND.half;
  if (dy < 0) return Math.hypot(ax + c, dy) - SURROUND.radius;
  return Math.max(ax - SURROUND.half, y - SILL.bottom);
}

const inkLine = (dist, w, aa) => smoothstep(w + aa, w - aa, dist);

// ---------------------------------------------------------------- 玻璃片

function boundOf(pc, cx, cy, r, pad) {
  pc.bx = cx;
  pc.by = cy;
  pc.br2 = (r + pad) * (r + pad);
  return pc;
}

/** 鲲 / 鹏的一片玻璃：形状在片内坐标里定死，只随刚体变换平移转动。 */
function creaturePiece(def, tr, glassOf, leadHalf, paneSeed, idx) {
  const c = Math.cos(tr.rot);
  const sn = Math.sin(tr.rot);
  const inv = 1 / tr.scale;
  const sc = tr.scale;
  const ax = def.a[0];
  const ay = def.a[1];
  const bx = def.b ? def.b[0] : ax;
  const by = def.b ? def.b[1] : ay;
  const body = CREATURE.find((p) => p.id === 'body');
  const disc = def.shape === 'disc';
  const sd = (u, v) => {
    const dx = u - tr.cx;
    const dy = v - tr.cy;
    const lx = (c * dx + sn * dy) * inv;
    const ly = (-sn * dx + c * dy) * inv;
    let d;
    if (disc) {
      d = Math.hypot(lx - ax, ly - ay) - def.ra;
    } else if (def.clip) {
      const dc = sdTaper(lx, ly, body.a[0], body.a[1], body.b[0], body.b[1], body.ra, body.rb);
      d = Math.max(sdTaper(lx, ly, ax, ay, bx, by, def.ra, def.rb), dc);
    } else {
      d = sdTaper(lx, ly, ax, ay, bx, by, def.ra, def.rb);
    }
    SX = lx;
    SY = ly;
    return d * sc;
  };
  const mx = (ax + bx) / 2;
  const my = (ay + by) / 2;
  const rad = Math.hypot(bx - ax, by - ay) / 2 + Math.max(def.ra, def.rb);
  const pc = {
    glass: glassOf(def.glass), lead: leadHalf * (def.shape === 'disc' ? 0.6 : 1), sd, scale: sc,
    paint: PAINT[def.id] ?? paintBlade, seed: paneSeed * 31 + idx * 7 + 3, angle: 0.4 + idx * 0.9, scar: false, moving: true,
  };
  return boundOf(pc, tr.cx + sc * (c * mx - sn * my), tr.cy + sc * (sn * mx + c * my), rad * sc, leadHalf + 3);
}

// 釉绘：每个函数读 SX、SY（片内坐标）、SH、SQ，返回墨量写进 PAINT_OUT。
const PAINT_OUT = { ink: 0, scrape: 0 };

function paintBlade(aa, def) {
  const r = def.ra + (def.rb - def.ra) * SH;
  let ink = 0;
  if (SH > 0.08 && SH < 0.93) {
    const w = 0.2 + 0.16 * (1 - SH);
    const d = Math.min(Math.abs(SQ), Math.abs(SQ - 0.47 * r), Math.abs(SQ + 0.47 * r));
    ink = 0.78 * inkLine(d, w, aa);
  }
  PAINT_OUT.ink = ink;
  PAINT_OUT.scrape = SH > 0.12 && SH < 0.8 ? inkLine(Math.abs(SQ - 0.76 * r), 0.2, aa) : 0;
}

const PAINT = {
  body(aa) {
    let ink = 0;
    if (SX > -13 && SX < 7) {
      const row = Math.round(SY / 2.9);
      const off = (row & 1) * 1.8;
      const col = Math.round((SX - off) / 3.6);
      const cx = col * 3.6 + off;
      const cy = row * 2.9;
      const r = Math.hypot(SX - cx, SY - cy);
      if (SY - cy > -0.3) ink = 0.82 * inkLine(Math.abs(r - 1.85), 0.26, aa);
    }
    const h = clamp((SX + 14) / 19, 0, 1);
    const rad = 4.4 + 5.2 * h;
    ink = Math.max(ink, 0.22 * smoothstep(-0.2 * rad, rad, SY));
    PAINT_OUT.ink = ink;
    PAINT_OUT.scrape = h > 0.15 && h < 0.85 ? inkLine(Math.abs(SY + rad - 1.7), 0.26, aa) : 0;
  },
  belly(aa) {
    const d = Math.abs(SX - Math.round(SX / 2.5) * 2.5);
    PAINT_OUT.ink = 0.66 * inkLine(d, 0.26, aa);
    PAINT_OUT.scrape = 0;
  },
  head(aa) {
    let ink = inkLine(segDist(SX, SY, 17.8, 1.8, 13.2, 3.1), 0.36, aa);
    const g = Math.hypot(SX - 2.5, SY - 0.3);
    if (SX > 9.2) ink = Math.max(ink, 0.9 * inkLine(Math.abs(g - 8.4), 0.32, aa));
    PAINT_OUT.ink = ink;
    const e = Math.hypot(SX - 12.6, SY + 2.6);
    PAINT_OUT.scrape = SY < -3.6 ? inkLine(Math.abs(e - 3.3), 0.24, aa) : 0;
  },
  eye(aa) {
    const p = Math.hypot(SX - 12.95, SY + 2.45);
    const glint = Math.hypot(SX - 12.45, SY + 3.05);
    PAINT_OUT.ink = 0.95 * inkLine(p, 1.05, aa) * (1 - inkLine(glint, 0.32, aa));
    PAINT_OUT.scrape = inkLine(glint, 0.32, aa);
  },
};

/** 一排浪（或云）：一串相切的半圆鼓包压在一条水平线上，下面一直铺到窗底；前排盖住后排。每个鼓包一块玻璃。 */
function rowPiece(glass, base, r, period, offset, leadHalf, seed, curl) {
  const pc = {
    glass, lead: leadHalf, seed, angle: seed * 0.37, scar: true, moving: false,
    sd(u, v) {
      const k = Math.round((u - offset) / period);
      const cx = offset + k * period;
      SX = u - cx;
      SY = v - base;
      return Math.min(Math.hypot(SX, SY) - r, base - v);
    },
    split(u, v) {
      if (v < base - 0.3 * r) return 1e9;
      const fr = (u - offset) / period - Math.round((u - offset) / period);
      return (0.5 - Math.abs(fr)) * period - leadHalf * 0.9;
    },
    paint(aa) {
      const rho = Math.hypot(SX, SY);
      let ink = 0;
      if (SY < 0.12 * r) {
        ink = 0.85 * inkLine(Math.abs(rho - curl * r), 0.3, aa);
        if (curl < 0.5) ink = Math.max(ink, 0.85 * inkLine(Math.hypot(SX + 0.25 * r, SY + 0.1 * r), 0.55, aa));
      }
      if (SY > 0.2 * r) ink = Math.max(ink, 0.5 * inkLine(Math.abs(fract(SY / (0.42 * r)) - 0.5) * 0.42 * r, 0.2, aa) * smoothstep(0.2 * r, 0.5 * r, SY));
      PAINT_OUT.ink = ink;
      PAINT_OUT.scrape = SY < -0.3 * r ? inkLine(Math.abs(rho - 0.84 * r), 0.24, aa) : 0;
    },
  };
  // 一排横贯整个窗：包围圆给大一点。
  return boundOf(pc, 0, base + 40, 80, 0);
}

function discPiece(glass, x, y, r, leadHalf, seed, paint = null) {
  const pc = {
    glass, lead: leadHalf, seed, angle: seed, scar: true, moving: false,
    sd(u, v) {
      SX = u - x;
      SY = v - y;
      return Math.hypot(SX, SY) - r;
    },
    paint: paint ?? (() => { PAINT_OUT.ink = 0; PAINT_OUT.scrape = 0; }),
  };
  return boundOf(pc, x, y, r, leadHalf + 2);
}

function ringPiece(glass, x, y, r0, r1, leadHalf, seed, dots = 0) {
  const mid = (r0 + r1) / 2;
  const hw = (r1 - r0) / 2;
  const pc = {
    glass, lead: leadHalf, seed, angle: seed, scar: true, moving: false,
    sd(u, v) {
      SX = u - x;
      SY = v - y;
      return Math.abs(Math.hypot(SX, SY) - mid) - hw;
    },
    split: dots > 0 ? (u, v) => {
      const a = Math.atan2(v - y, u - x) / (2 * Math.PI) * dots;
      return Math.abs(a - Math.round(a)) * (2 * Math.PI * mid) / dots - leadHalf;
    } : null,
    paint(aa) {
      const a = Math.atan2(SY, SX) / (2 * Math.PI) * (dots || 12) * 2;
      const t = Math.abs(a - Math.round(a)) * (2 * Math.PI * mid) / ((dots || 12) * 2);
      PAINT_OUT.ink = 0.8 * inkLine(Math.hypot(t, Math.hypot(SX, SY) - mid), 0.75, aa);
      PAINT_OUT.scrape = 0;
    },
  };
  return boundOf(pc, x, y, r1, leadHalf + 2);
}

function crescentPiece(glass, x, y, r, leadHalf, seed) {
  const pc = {
    glass, lead: leadHalf, seed, angle: 1.2, scar: true, moving: false,
    sd(u, v) {
      SX = u - x;
      SY = v - y;
      const outer = Math.hypot(SX, SY) - r;
      const bite = Math.hypot(SX - 0.42 * r, SY + 0.22 * r) - 0.82 * r;
      return Math.max(outer, -bite);
    },
    paint(aa) {
      PAINT_OUT.ink = 0;
      PAINT_OUT.scrape = inkLine(Math.abs(Math.hypot(SX, SY) - 0.8 * r), 0.22, aa);
    },
  };
  return boundOf(pc, x, y, r, leadHalf + 2);
}

/** 太阳的一根尖芒：极坐标里一个越往外越窄的三角。 */
function rayPiece(glass, x, y, ang, r0, r1, half, leadHalf, seed) {
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const pc = {
    glass, lead: leadHalf, seed, angle: ang, scar: true, moving: false,
    sd(u, v) {
      const dx = u - x;
      const dy = v - y;
      const along = dx * ca + dy * sa;
      const across = -dx * sa + dy * ca;
      SX = along;
      SY = across;
      const w = half * clamp((r1 - along) / (r1 - r0), 0, 1);
      return Math.max(r0 - along, along - r1, (Math.abs(across) - w) * 0.92);
    },
    paint(aa) {
      PAINT_OUT.ink = 0;
      PAINT_OUT.scrape = SX > r0 + 1 && SX < r1 - 2 ? inkLine(Math.abs(SY), 0.22, aa) : 0;
    },
  };
  const m = (r0 + r1) / 2;
  return boundOf(pc, x + ca * m, y + sa * m, (r1 - r0) / 2 + half, leadHalf + 2);
}

/** 浪花水滴：一端圆一端尖的小白片。 */
function dropPiece(glass, ax, ay, bx, by, ra, rb, leadHalf, seed) {
  const pc = {
    glass, lead: leadHalf, seed, angle: seed, scar: true, moving: false,
    sd(u, v) {
      SX = u;
      SY = v;
      return sdTaper(u, v, ax, ay, bx, by, ra, rb);
    },
    paint(aa) {
      PAINT_OUT.ink = 0;
      PAINT_OUT.scrape = SH > 0.1 && SH < 0.7 ? inkLine(Math.abs(SQ - 0.45 * ra), 0.2, aa) : 0;
    },
  };
  return boundOf(pc, (ax + bx) / 2, (ay + by) / 2, Math.hypot(bx - ax, by - ay) / 2 + ra, leadHalf + 2);
}

/** 四角星：北斗的星点。 */
function starPiece(glass, x, y, r, leadHalf, seed, emitIdx) {
  const pc = {
    glass, lead: leadHalf, seed, angle: seed, scar: false, moving: false, emit: emitIdx,
    sd(u, v) {
      SX = u - x;
      SY = v - y;
      const rho = Math.hypot(SX, SY);
      const a = Math.atan2(SY, SX);
      const k = Math.abs(Math.cos(2 * a));
      return (rho - r * (0.38 + 0.62 * k * k * k)) * 0.8;
    },
    paint() { PAINT_OUT.ink = 0; PAINT_OUT.scrape = 0; },
  };
  return boundOf(pc, x, y, r, leadHalf + 2);
}

// ---------------------------------------------------------------- 三扇窗与圆窗的片表（每帧按状态生成）

const QUARRY = Object.freeze({ dw: 11, dh: 14.5 });

export function buildPanes(st) {
  const lw = st.params.leadWidth;
  const L = 1.05 * lw;
  const pal = (name) => GLASS[name];
  const { one, two, three } = st.figures;
  const creature = (pieces, seed) => pieces.map((tr, i) => creaturePiece(CREATURE[i], tr, pal, L, seed, i)).reverse();

  const paneOne = [
    ...one.bubbles.map((b, k) => discPiece(GLASS.white, b.x, b.y, b.r, 0.55 * lw, 70 + k, ringScrape(b.r))),
    ...creature(one.pieces, 1),
    rowPiece(GLASS.teal, 96, 7.5, 15, 7.5, L, 11, 0.5),
    rowPiece(GLASS.deep, 80, 8.5, 17, 0, L, 12, 0.56),
    crescentPiece(GLASS.white, -1.5, -146, 8.2, 0.7 * lw, 13),
    discPiece(GLASS.deep, 0, -146, 12.6, 0.8 * lw, 14),
    ringPiece(GLASS.gold, 0, -146, 12.6, 16.6, 0.8 * lw, 15, 8),
  ];

  const splash = [[-3, 33, -16, 20], [0, 32, -6, 16], [3, 32, 8, 17], [6, 33, 18, 22]].map(
    ([ax, ay, bx, by], k) => dropPiece(GLASS.white, ax, ay, bx, by, 2.4, 0.8, 0.7 * lw, 80 + k));
  const paneTwo = [
    ...splash,
    rowPiece(GLASS.ground, 100, 7.5, 15, 3, L, 21, 0.55),
    rowPiece(GLASS.teal, 86, 8, 16, 11, L, 22, 0.52),
    rowPiece(GLASS.deep, 70, 8.5, 17, 2, L, 23, 0.56),
    rowPiece(GLASS.teal, 54, 8, 16, 10, L, 24, 0.5),
    ...creature(two.pieces, 2),
    rowPiece(GLASS.ground, 37, 8.5, 17, 0, L, 25, 0.55),
    sunPiece(discPiece(GLASS.gold, 0, -134, 10.5, L, 26, sunFace(10.5))),
    ...Array.from({ length: 8 }, (_, k) => rayPiece(k % 2 ? GLASS.gold : GLASS.hot, 0, -134, (k / 8) * 2 * Math.PI + Math.PI / 8, 12.4, 22.5, 3.6, 0.85 * lw, 30 + k)),
  ];

  const paneThree = [
    ...creature(three.pieces, 3),
    rowPiece(GLASS.white, 100, 8, 16, 4, L, 41, 0.45),
    rowPiece(GLASS.murrey, 84, 9, 18, 13, L, 42, 0.42),
    rowPiece(GLASS.sky, 66, 10, 20, 0, L, 43, 0.45),
    sunPiece(discPiece(GLASS.gold, 9, -98, 11.5, L, 44, sunFace(11.5))),
    ringPiece(GLASS.hot, 9, -98, 11.5, 18.5, L, 45, 6),
  ];

  return [
    { pieces: paneOne, quarry: { glass: GLASS.ground, motif: 0, seed: 101 } },
    { pieces: paneTwo, quarry: { glass: GLASS.sky, motif: 2, seed: 202 } },
    { pieces: paneThree, quarry: { glass: GLASS.ground, motif: 1, seed: 303 } },
  ];
}

const sunPiece = (pc) => Object.assign(pc, { sun: true });

function ringScrape(r) {
  return (aa) => {
    PAINT_OUT.ink = 0;
    PAINT_OUT.scrape = SY < 0 ? inkLine(Math.abs(Math.hypot(SX, SY) - 0.62 * r), 0.2, aa) : 0;
  };
}
function sunFace(r) {
  return (aa) => {
    const rho = Math.hypot(SX, SY);
    let ink = 0.7 * inkLine(Math.abs(rho - 0.72 * r), 0.28, aa);
    const a = Math.atan2(SY, SX) / (2 * Math.PI) * 16;
    const t = Math.abs(a - Math.round(a)) * (2 * Math.PI * rho) / 16;
    if (rho < 0.62 * r && rho > 0.25 * r) ink = Math.max(ink, 0.45 * inkLine(t, 0.22, aa));
    PAINT_OUT.ink = ink;
    PAINT_OUT.scrape = inkLine(Math.abs(rho - 0.86 * r), 0.2, aa) * (SY < 0 ? 1 : 0);
  };
}

/** 圆窗：外圈七段金边，内圈深蓝夜空，北斗七星是七块自己发光的小星片。 */
function buildRosette(lw) {
  const L = 0.85 * lw;
  const stars = DIPPER.map(([x, y], k) => starPiece(GLASS.white, x, y, 4.6, 0.6 * lw, 500 + k, k));
  const inner = discPiece(GLASS.deep, 0, 0, ROSETTE.inner, L, 520, (aa) => {
    let ink = 0;
    for (const [i, j] of DIPPER_LINKS) {
      const [ax, ay] = DIPPER[i];
      const [bx, by] = DIPPER[j];
      ink = Math.max(ink, 0.75 * inkLine(segDist(SX, SY, ax, ay, bx, by), 0.32, aa));
    }
    const cx = Math.round(SX / 7);
    const cy = Math.round(SY / 7);
    const h = hash2d(cx, cy, 77);
    if (h < 0.3) ink = Math.max(ink, 0.6 * inkLine(Math.hypot(SX - (cx + h * 1.6 - 0.25) * 7, SY - (cy + 0.3) * 7), 0.4, aa));
    PAINT_OUT.ink = ink;
    PAINT_OUT.scrape = 0;
  });
  const band = ringPiece(GLASS.gold, 0, 0, ROSETTE.inner, ROSETTE.r, L, 530, 7);
  band.paint = (aa) => {
    const rho = Math.hypot(SX, SY);
    const a = Math.atan2(SY, SX);
    const wave = (ROSETTE.inner + ROSETTE.r) / 2 + 1.6 * Math.sin(a * 21);
    PAINT_OUT.ink = 0.8 * inkLine(Math.abs(rho - wave), 0.34, aa);
    PAINT_OUT.scrape = inkLine(Math.abs(rho - ROSETTE.r + 1.6), 0.22, aa);
  };
  return { pieces: [...stars, inner, band], quarry: null };
}

// ---------------------------------------------------------------- 取样一块玻璃

/** 玻璃取样结果：透射色（含片纹与釉绘）、铅条遮罩、是否发光星点、是否可落裂痕。 */
const HIT = { piece: null, lead: 0, glass: 0, seed: 0, angle: 0, lx: 0, ly: 0, motif: -1, mx: 0, my: 0, scar: true, emit: -1 };

function quarryHit(q, u, v, lw) {
  const wa = 1 / QUARRY.dw;
  const wb = 1 / QUARRY.dh;
  const n1 = nz(u * 0.21 + q.seed, v * 0.21);
  const n2 = nz(u * 0.21 + 91, v * 0.21 + q.seed);
  const a = u * wa + v * wb + 0.08 * (n1 - 0.5);
  const b = u * wa - v * wb + 0.08 * (n2 - 0.5);
  const ia = Math.floor(a);
  const ib = Math.floor(b);
  const fa = a - ia;
  const fb = b - ib;
  const g = 1 / Math.sqrt(wa * wa + wb * wb);
  const da = Math.min(fa, 1 - fa) * g;
  const db = Math.min(fb, 1 - fb) * g;
  const lh = 0.72 * lw;
  let lead = Math.min(da, db) - lh;
  // 四条铅条相交处一滴焊锡。
  lead = Math.min(lead, Math.hypot(da, db) - 1.75 * lh);
  HIT.glass = q.glass;
  HIT.seed = q.seed + ia * 13 + ib * 7;
  HIT.angle = hash2d(ia, ib, q.seed) * Math.PI;
  HIT.lx = u;
  HIT.ly = v;
  const ca = ia + 0.5;
  const cb = ib + 0.5;
  HIT.mx = u - (ca + cb) * 0.5 * QUARRY.dw;
  HIT.my = v - (ca - cb) * 0.5 * QUARRY.dh;
  HIT.motif = q.motif;
  HIT.scar = true;
  return lead;
}

function borderHit(u, v, depth, lw) {
  const R = 2 * PANE.half;
  const au = Math.abs(u);
  const side = PANE.sill - PANE.spring;
  const arc = (R - depth) * Math.PI / 3;
  let s;
  if (v < PANE.spring) {
    s = (R - depth) * (Math.PI / 3 - Math.atan2(PANE.spring - v, au + PANE.half));
  } else if (PANE.sill - v < PANE.half - au) {
    s = arc + side - depth + (PANE.half - depth - au);
  } else {
    s = arc + (v - PANE.spring);
  }
  HIT.piece = null;
  HIT.emit = -1;
  const lh = 0.85 * lw;
  const came = RIM_DEPTH.came * lw;
  const bandEdge = RIM_DEPTH.band;
  const fillEdge = RIM_DEPTH.fillet;
  HIT.lx = u;
  HIT.ly = v;
  HIT.motif = -1;
  HIT.scar = true;
  HIT.mx = s;
  HIT.my = depth;
  let lead = Math.min(depth - came, Math.abs(depth - bandEdge) - lh, Math.abs(depth - fillEdge) - 1.1 * lh);
  if (depth < bandEdge) {
    const pitch = 7.4;
    const k = Math.round(s / pitch);
    const pd = Math.hypot(s - k * pitch, depth - (came + bandEdge) / 2) - 2.3;
    const seg = Math.round(s / (3 * pitch) - 0.5);
    lead = Math.min(lead, Math.abs(s - (seg + 0.5) * 3 * pitch) - lh);
    if (s > 6 && pd < 0) {
      HIT.glass = GLASS.gold;
      HIT.seed = 900 + k;
      HIT.angle = k;
      return Math.min(Math.abs(pd) - 0.55 * lw, lead);
    }
    if (s > 6) lead = Math.min(lead, Math.abs(pd) - 0.55 * lw);
    HIT.glass = GLASS.hot;
    HIT.seed = 950 + seg;
    HIT.angle = 0.3 + seg;
    HIT.motif = -1;
    return lead;
  }
  const seg = Math.round(s / 23);
  lead = Math.min(lead, Math.abs(s - (seg + 0.5) * 23) - lh);
  HIT.glass = GLASS.white;
  HIT.seed = 990 + seg;
  HIT.angle = 1.4 + seg;
  HIT.motif = 9;
  return lead;
}

/**
 * 在一扇窗里取样：只认最前一块盖住这里的玻璃，铅条只算它和它前面各块的边界。
 * 返回铅条距离（负数在铅条里）；HIT 里放玻璃色、片纹种子、片内坐标、釉绘图案。
 */
export function paneHit(scene, u, v, depth, lw, aa) {
  if (depth < RIM_DEPTH.fillet && scene.quarry) return borderHit(u, v, depth, lw);
  let lead = scene.quarry ? depth - RIM_DEPTH.fillet - 0.95 * lw : depth - 1.4 * lw;
  const list = scene.pieces;
  for (let k = 0; k < list.length; k++) {
    const pc = list[k];
    const dx = u - pc.bx;
    const dy = v - pc.by;
    if (dx * dx + dy * dy > pc.br2) continue;
    const d = pc.sd(u, v);
    const e = Math.abs(d) - pc.lead;
    if (e < lead) lead = e;
    if (d < 0) {
      if (pc.split) {
        const sp = pc.split(u, v);
        if (sp < lead) lead = sp;
      }
      HIT.piece = pc;
      HIT.glass = pc.glass;
      HIT.seed = pc.seed;
      HIT.angle = pc.angle;
      HIT.lx = SX;
      HIT.ly = SY;
      HIT.motif = -2;
      HIT.scar = pc.scar;
      HIT.emit = pc.emit ?? -1;
      pc.paint(pc.scale ? aa / pc.scale : aa);
      return lead;
    }
  }
  HIT.piece = null;
  HIT.emit = -1;
  if (!scene.quarry) return lead;
  return Math.min(lead, quarryHit(scene.quarry, u, v, lw));
}

// 鳍和尾这类长片共用一套釉绘（肋纹 + 一道刮亮），按各自的粗细取半径。
for (const def of CREATURE) {
  if (!PAINT[def.id]) PAINT[def.id] = (aa) => paintBlade(aa, def);
}

/** 背景菱格和白边上的小纹样。 */
function motifInk(kind, mx, my, aa) {
  if (kind === 0) {
    const rho = Math.hypot(mx, my);
    return my < 1.0 ? 0.6 * Math.max(inkLine(Math.abs(rho - 2.3), 0.3, aa), inkLine(Math.hypot(mx - 0.6, my + 0.2), 0.55, aa)) : 0;
  }
  if (kind === 1) {
    let d = 1e9;
    for (const [ox, oy] of [[1.9, 0], [-1.9, 0], [0, 2.3], [0, -2.3]]) d = Math.min(d, Math.hypot(mx - ox, my - oy));
    return 0.55 * inkLine(d, 0.55, aa);
  }
  if (kind === 2) {
    const d = Math.min(Math.hypot(mx, my) - 0.55, Math.max(Math.abs(mx), Math.abs(my)) < 2 ? Math.min(Math.abs(mx), Math.abs(my)) - 0.12 : 1e9);
    return 0.42 * inkLine(Math.max(d, 0), 0.12, aa);
  }
  if (kind === 9) {
    // 白边上的卷草：一条正弦藤加交替的叶点。
    const q = my - (RIM_DEPTH.band + RIM_DEPTH.fillet) / 2;
    const w = 1.25 * Math.sin(mx * 0.7);
    let ink = inkLine(Math.abs(q - w), 0.3, aa);
    const k = Math.round(mx / 4.49);
    ink = Math.max(ink, inkLine(Math.hypot(mx - k * 4.49, q + (k & 1 ? 1.7 : -1.7)), 0.7, aa));
    return 0.78 * ink;
  }
  return 0;
}

const TRANS = [0, 0, 0];

/**
 * 透射色（线性）：玻璃本色 × 色偏 × 拉丝厚薄 × 云纹 × 气泡 × 近铅条老化暗边 × 釉绘。
 * detail = 0 时省掉气泡和纹样（低分辨率光图用）。
 */
function transmit(pal, leadEdge, aa, detail) {
  const base = pal[HIT.glass];
  const sd = HIT.seed;
  const h1 = hash2d(sd, 1, 4242);
  const h2 = hash2d(sd, 2, 4242);
  const h3 = hash2d(sd, 3, 4242);
  const lx = HIT.lx;
  const ly = HIT.ly;
  const ca = Math.cos(HIT.angle);
  const sa = Math.sin(HIT.angle);
  const along = lx * ca + ly * sa;
  const across = -lx * sa + ly * ca;
  const streak = nz(across * 5.2 + h1 * 200, along * 0.45 + h2 * 200);
  const cloud = nz(lx * 2.1 + h3 * 150, ly * 2.1 + h1 * 90);
  let k = (0.74 + 0.52 * streak) * (0.78 + 0.44 * cloud);
  // 釉绘的底色抹：一层薄薄的棕色雾，贴着铅条最厚，往片心用獾毛刷抹开。
  const matte = 0.5 * Math.exp(-Math.max(0, leadEdge) / 2.2) + 0.3 * nz(lx * 1.3 + h2 * 70, ly * 1.3 + h3 * 70);
  k *= 1 - 0.62 * Math.min(1, matte);
  if (detail > 0) {
    const bx = Math.floor(lx / 2.6);
    const by = Math.floor(ly / 2.6);
    const hb = hash2d(bx, by, sd * 3 + 11);
    if (hb < 0.14) {
      const ox = (bx + 0.25 + 0.5 * hash2d(bx, by, 5)) * 2.6;
      const oy = (by + 0.25 + 0.5 * hash2d(bx, by, 6)) * 2.6;
      const rb = 0.24 + 0.32 * hash2d(bx, by, 7);
      const d = Math.hypot(lx - ox, ly - oy);
      k *= 1 + detail * (0.3 * inkLine(d, rb * 0.6, aa) - 0.25 * inkLine(Math.abs(d - rb), 0.09, aa));
    }
  }
  let ink = 0;
  let scrape = 0;
  if (HIT.motif === -2) {
    ink = PAINT_OUT.ink;
    scrape = PAINT_OUT.scrape;
  } else if (HIT.motif >= 0 && detail > 0) {
    ink = motifInk(HIT.motif, HIT.mx, HIT.my, aa) * detail;
  }
  k *= (1 - 0.86 * ink) * (1 + 0.6 * scrape);
  TRANS[0] = base[0] * k * (1 + 0.1 * (h1 - 0.5));
  TRANS[1] = base[1] * k * (1 + 0.08 * (h2 - 0.5));
  TRANS[2] = base[2] * k * (1 + 0.1 * (h3 - 0.5));
  return TRANS;
}

// ---------------------------------------------------------------- 日光与背光

function bandCover(sun, x, y) {
  if (sun.on <= 0) return 0;
  const soft = Math.min(9, 0.25 + sun.half * 0.4);
  const xs = x - sun.skew * (y + 40);
  const c = smoothstep(sun.half + soft, sun.half - soft, Math.abs(xs - sun.x));
  return c * sun.on * smoothstep(sun.reach + 6, sun.reach - 6, y);
}

// ---------------------------------------------------------------- 裂纹

/** 九条从冲击点炸开的折线（中窗坐标），模块加载时生成一次。 */
export const CRACK_LINES = Object.freeze((() => {
  const rng = makeRng('leaded-pane-jewel/crack');
  const out = [];
  for (let k = 0; k < 9; k++) {
    let ang = (k / 9) * 2 * Math.PI + (rng.next() - 0.5) * 0.5;
    let [x, y] = CRACK_ORIGIN;
    const pts = [[x, y]];
    const total = 24 + rng.next() * 34;
    let len = 0;
    while (len < total) {
      const step = 4 + rng.next() * 5;
      ang += (rng.next() - 0.5) * 0.9;
      x += Math.cos(ang) * step;
      y += Math.sin(ang) * step;
      len += step;
      pts.push([x, y]);
    }
    out.push(Object.freeze({ pts: Object.freeze(pts.map((p) => Object.freeze(p))), length: len }));
  }
  return out;
})());

function crackDist(u, v, reach) {
  let best = 1e9;
  for (const line of CRACK_LINES) {
    let left = line.length * reach;
    const p = line.pts;
    for (let i = 1; i < p.length && left > 0; i++) {
      const sl = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      const f = Math.min(1, left / sl);
      const bx = p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f;
      const by = p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f;
      const d = segDist(u, v, p[i - 1][0], p[i - 1][1], bx, by);
      if (d < best) best = d;
      left -= sl;
    }
  }
  return best;
}

// ---------------------------------------------------------------- 地面投影与光柱

/** 地面上一点（世界坐标，y > FLOOR_Y）离墙的距离与地面横坐标。 */
export function floorPoint(x, y) {
  const q = y - FLOOR_Y;
  const d = (FLOOR_VIEW.dist * q) / (FLOOR_VIEW.lift + q);
  return { d, fx: (x * (FLOOR_VIEW.dist - d)) / FLOOR_VIEW.dist };
}
/** 地面这一点被窗上哪一点的光照到：窗点离地越高，光落得离墙越远（上下颠倒）。 */
export function floorToWindow(x, y, sun) {
  const { d, fx } = floorPoint(x, y);
  const h = d * sun.tanElev;
  return [fx - sun.drift * h, FLOOR_Y - h];
}
/** 窗上一点的光落到地面后在画面上的位置（世界坐标）。 */
export function windowToFloor(xw, yw, sun) {
  const h = FLOOR_Y - yw;
  const d = Math.min(h / sun.tanElev, FLOOR_VIEW.dist * 0.92);
  const k = FLOOR_VIEW.dist / (FLOOR_VIEW.dist - d);
  return [(xw + sun.drift * h) * k, FLOOR_Y + (FLOOR_VIEW.lift * d) / (FLOOR_VIEW.dist - d)];
}
/** 光柱沿光路的强度：贴窗处为零，约四成处最强，到地面减弱。 */
export function shaftProfile(s) {
  return smoothstep(0, 0.42, s) * (1 - 0.6 * smoothstep(0.42, 1, s));
}

const LM = Object.freeze({ x0: -190, y0: -202, step: 2, w: 190, h: 158 });

function lmSample(buf, x, y, out) {
  const gx = (x - LM.x0) / LM.step - 0.5;
  const gy = (y - LM.y0) / LM.step - 0.5;
  if (gx < 0 || gy < 0 || gx >= LM.w - 1 || gy >= LM.h - 1) { out[0] = 0; out[1] = 0; out[2] = 0; return out; }
  const ix = gx | 0;
  const iy = gy | 0;
  const ax = gx - ix;
  const ay = gy - iy;
  const i = (iy * LM.w + ix) * 3;
  const j = i + LM.w * 3;
  for (let c = 0; c < 3; c++) {
    const a = buf[i + c] + (buf[i + 3 + c] - buf[i + c]) * ax;
    const b = buf[j + c] + (buf[j + 3 + c] - buf[j + c]) * ax;
    out[c] = a + (b - a) * ay;
  }
  return out;
}

function boxBlur(src, tmp, w, h, r) {
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[(y * w + clamp(k, 0, w - 1)) * 3 + c];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + c] = acc / n;
        acc += src[(y * w + Math.min(w - 1, x + r + 1)) * 3 + c] - src[(y * w + Math.max(0, x - r)) * 3 + c];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[(clamp(k, 0, h - 1) * w + x) * 3 + c];
      for (let y = 0; y < h; y++) {
        src[(y * w + x) * 3 + c] = acc / n;
        acc += tmp[(Math.min(h - 1, y + r + 1) * w + x) * 3 + c] - tmp[(Math.max(0, y - r) * w + x) * 3 + c];
      }
    }
  }
}

/** 被照窗的透射光图：只有光带照到的玻璃有值（天光太弱不投影）；再出两档模糊。 */
function bakeLightMap(st, panes, pal, lmBufs) {
  const { sharp, soft, haze, tmp } = lmBufs;
  const sun = st.sun;
  const gain = sun.gain * st.params.sunGain;
  const lw = st.params.leadWidth;
  const sums = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  sharp.fill(0);
  for (let j = 0; j < LM.h; j++) {
    const y = LM.y0 + (j + 0.5) * LM.step;
    for (let i = 0; i < LM.w; i++) {
      const x = LM.x0 + (i + 0.5) * LM.step;
      const pi = x < -PANE.pitch / 2 ? 0 : x > PANE.pitch / 2 ? 2 : 1;
      const u = x - PANE_X[pi];
      const sdo = lancetSd(u, y);
      if (sdo >= 0) continue;
      sums[pi][3]++;
      const cov = bandCover(sun, x, y);
      if (cov <= 0.002) continue;
      const le = paneHit(panes[pi], u, y, -sdo, lw, 1.0);
      const tr = transmit(pal, le, 1.0, 0);
      const open = smoothstep(-1, 1, le);
      const o = (j * LM.w + i) * 3;
      for (let c = 0; c < 3; c++) {
        const val = tr[c] * cov * gain * sun.color[c] * open;
        sharp[o + c] = val;
        sums[pi][c] += val;
      }
    }
  }
  const avg = sums.map(([r, g, b, n]) => (n > 0 ? [r / n, g / n, b / n] : [0, 0, 0]));
  boxBlur(sharp, tmp, LM.w, LM.h, 1);
  // 地上的光斑比窗本身淡两成。
  for (let o = 0; o < sharp.length; o += 3) {
    const l = 0.2126 * sharp[o] + 0.7152 * sharp[o + 1] + 0.0722 * sharp[o + 2];
    for (let c = 0; c < 3; c++) sharp[o + c] = lerp(sharp[o + c], l, 0.2);
  }
  soft.set(sharp);
  boxBlur(soft, tmp, LM.w, LM.h, 5);
  boxBlur(soft, tmp, LM.w, LM.h, 5);
  // 光柱用更糊的一份：光路上逐段取样时，窗形的拷贝互相融开，不出条带。
  haze.set(soft);
  boxBlur(haze, tmp, LM.w, LM.h, 9);
  boxBlur(haze, tmp, LM.w, LM.h, 9);
  return avg;
}

/** 每扇被照窗的光柱：把窗到地面光斑的映射在窗中心线性化，逐像素反解光路参数 s 上的窗点。 */
function shaftModels(st) {
  const sun = st.sun;
  const models = [];
  for (let i = 0; i < 3; i++) {
    if (st.cover[i] < 0.02) continue;
    const wc = [PANE_X[i], -40];
    const f0 = windowToFloor(wc[0], wc[1], sun);
    const fx = windowToFloor(wc[0] + 1, wc[1], sun);
    const fy = windowToFloor(wc[0], wc[1] + 1, sun);
    const J = [fx[0] - f0[0], fy[0] - f0[0], fx[1] - f0[1], fy[1] - f0[1]];
    const off = [f0[0] - (J[0] * wc[0] + J[1] * wc[1]), f0[1] - (J[2] * wc[0] + J[3] * wc[1])];
    const corners = [[-PANE.half, PANE.sill], [PANE.half, PANE.sill], [-PANE.half, -190], [PANE.half, -190]]
      .flatMap(([u, v]) => [[PANE_X[i] + u, v], windowToFloor(PANE_X[i] + u, v, sun)]);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    models.push({ i, J, off, x0: Math.min(...xs) - 4, x1: Math.max(...xs) + 4, y0: Math.min(...ys), y1: Math.max(...ys) + 4 });
  }
  return models;
}

const SHAFT_STEPS = 20;
const LMS = [0, 0, 0];
function shaftAt(models, soft, x, y, jitter, out) {
  out[0] = 0; out[1] = 0; out[2] = 0;
  let dens = 0;
  for (const m of models) {
    if (x < m.x0 || x > m.x1 || y < m.y0 || y > m.y1) continue;
    const [a, b, c, d] = m.J;
    for (let k = 0; k < SHAFT_STEPS; k++) {
      const s = (k + jitter) / SHAFT_STEPS;
      const m00 = 1 - s + s * a;
      const m01 = s * b;
      const m10 = s * c;
      const m11 = 1 - s + s * d;
      const rx = x - s * m.off[0];
      const ry = y - s * m.off[1];
      const det = m00 * m11 - m01 * m10;
      if (Math.abs(det) < 1e-6) continue;
      const wx = (m11 * rx - m01 * ry) / det;
      const wy = (-m10 * rx + m00 * ry) / det;
      const edge = lancetSd(wx - PANE_X[m.i], wy);
      if (edge > 14) continue;
      lmSample(soft, wx, wy, LMS);
      const p = shaftProfile(s) * smoothstep(14, -14, edge);
      out[0] += LMS[0] * p;
      out[1] += LMS[1] * p;
      out[2] += LMS[2] * p;
      dens += p;
    }
  }
  return dens / SHAFT_STEPS;
}

// ---------------------------------------------------------------- 石刻字（只在页面里、字体已加载时）

const GLYPH_W = 240;
const GLYPH_H = 104;
let glyphMask = null;

function ensureGlyph(ctx2d) {
  if (glyphMask) return glyphMask;
  const doc = ctx2d?.canvas?.ownerDocument ?? globalThis.document;
  if (!doc?.createElement || !doc.fonts?.check?.('400 40px "MaShanZheng"', TITLE.text)) return null;
  const cv = doc.createElement('canvas');
  cv.width = GLYPH_W;
  cv.height = GLYPH_H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#ffffff';
  g.font = '400 92px "MaShanZheng"';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(TITLE.text, GLYPH_W / 2, GLYPH_H / 2 + 4);
  const px = g.getImageData(0, 0, GLYPH_W, GLYPH_H).data;
  glyphMask = new Float32Array(GLYPH_W * GLYPH_H);
  for (let i = 0; i < glyphMask.length; i++) glyphMask[i] = px[i * 4 + 3] / 255;
  return glyphMask;
}

function glyphAt(x, y) {
  if (!glyphMask) return 0;
  const gu = ((x - (TITLE.cx - TITLE.w / 2)) / TITLE.w) * GLYPH_W - 0.5;
  const gv = ((y - (TITLE.cy - TITLE.h / 2)) / TITLE.h) * GLYPH_H - 0.5;
  if (gu < 0 || gv < 0 || gu >= GLYPH_W - 1 || gv >= GLYPH_H - 1) return 0;
  const iu = gu | 0;
  const iv = gv | 0;
  const au = gu - iu;
  const av = gv - iv;
  const i = iv * GLYPH_W + iu;
  return lerp(lerp(glyphMask[i], glyphMask[i + 1], au), lerp(glyphMask[i + GLYPH_W], glyphMask[i + GLYPH_W + 1], au), av);
}

// ---------------------------------------------------------------- 石头

/** 方整石墙：一层一层错缝，每层石块长短不一；返回反照率，墙缝压暗。 */
function ashlar(x, y, rowH, seed, aa) {
  const row = Math.floor(y / rowH);
  const len = 58 + 46 * hash2d(row, 3, seed);
  const xs = x + hash2d(row, 9, seed) * len;
  const col = Math.floor(xs / len);
  const fy = y - row * rowH;
  const fx = xs - col * len;
  const joint = Math.min(fy, rowH - fy, fx, len - fx);
  let alb = 0.22 + 0.07 * (hash2d(row, col, seed + 1) - 0.5);
  alb *= 0.86 + 0.28 * nz(x * 0.9, y * 0.9) * (0.7 + 0.3 * nz(x * 0.07 + 40, y * 0.07));
  alb *= 1 - 0.38 * smoothstep(1.4 + aa, 0.5 - aa, joint);
  // 石块上沿略受光、下沿略暗，像有一点厚度。
  alb *= 1 + 0.12 * smoothstep(3, 0, fy) - 0.1 * smoothstep(rowH - 3, rowH, fy);
  return alb;
}

function spillAt(x, y, avg, cover, sunGain) {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < 3; i++) {
    if (cover[i] <= 0.001) continue;
    const d = Math.max(0, lancetSd(x - PANE_X[i], y));
    const f = (1.0 * sunGain) / (1 + (d / 26) ** 2);
    r += avg[i][0] * f;
    g += avg[i][1] * f;
    b += avg[i][2] * f;
  }
  SPILL[0] = r; SPILL[1] = g; SPILL[2] = b;
  return SPILL;
}
const SPILL = [0, 0, 0];

// ---------------------------------------------------------------- 一帧

let bufCache = null;
function buffers(W, H) {
  if (bufCache && bufCache.W === W && bufCache.H === H) return bufCache;
  const bw = Math.ceil(W / 4);
  const bh = Math.ceil(H / 4);
  bufCache = {
    W, H, bw, bh,
    hdr: new Float32Array(W * H * 3),
    small: new Float32Array(bw * bh * 3),
    smallTmp: new Float32Array(bw * bh * 3),
    shaft: new Float32Array(bw * bh * 3),
    shaftDens: new Float32Array(bw * bh * 3),
    out: new Uint8ClampedArray(W * H * 4),
    lm: { sharp: new Float32Array(LM.w * LM.h * 3), soft: new Float32Array(LM.w * LM.h * 3), haze: new Float32Array(LM.w * LM.h * 3), tmp: new Float32Array(LM.w * LM.h * 3) },
  };
  return bufCache;
}

const TM = [0, 0, 0];
const COL = [0, 0, 0];
const SH3 = [0, 0, 0];

/** 渲染一帧（纯 JS），返回 W×H×4 的 sRGB 字节。 */
export function renderFrame(st, W, H) {
  const B = buffers(W, H);
  const pal = glassPalette(st.params);
  const panes = buildPanes(st);
  const rosette = buildRosette(st.params.leadWidth);
  const avg = bakeLightMap(st, panes, pal, B.lm);
  const models = shaftModels(st);
  const sun = st.sun;
  const P = st.params;
  const gain = sun.gain * P.sunGain;
  const lw = P.leadWidth;
  const sPix = (st.cam.s * H) / 720;
  const inv = 1 / sPix;
  const aa = 0.75 * inv;
  const detail = smoothstep(0.75, 1.4, sPix);
  const haze = P.weathering;
  const crack = st.crack;
  const welds = st.welds.filter((w) => w.glow > 0.01);
  const titleL = st.title;
  const rs = st.rosette;
  const hdr = B.hdr;
  const x0 = st.cam.x - (W / 2) * inv;
  const y0 = st.cam.y - (H / 2) * inv;
  // 光柱在四分之一分辨率上积分再模糊放大：逐像素抖动取样的颗粒被糊掉，也省时间。
  const shafts = models.length > 0 && P.shaftStrength > 0;
  if (shafts) {
    const { bw, bh, shaft, shaftDens, smallTmp } = B;
    const k = 0.1 * P.shaftStrength;
    for (let sy = 0; sy < bh; sy++) {
      const y = y0 + (sy + 0.5) * 4 * inv;
      for (let sx = 0; sx < bw; sx++) {
        const x = x0 + (sx + 0.5) * 4 * inv;
        const o = (sy * bw + sx) * 3;
        const dens = shaftAt(models, B.lm.haze, x, y, hash2d(sx, sy, st.frame & 7), SH3);
        shaft[o] = SH3[0] * k;
        shaft[o + 1] = SH3[1] * k;
        shaft[o + 2] = SH3[2] * k;
        shaftDens[o] = dens;
      }
    }
    boxBlur(shaft, smallTmp, bw, bh, 2);
    boxBlur(shaftDens, smallTmp, bw, bh, 2);
  }

  for (let py = 0; py < H; py++) {
    const y = y0 + (py + 0.5) * inv;
    for (let px = 0; px < W; px++) {
      const x = x0 + (px + 0.5) * inv;
      let r;
      let g;
      let b;
      if (y > FLOOR_Y) {
        // ---- 地面：大块不规则石板 × (室内弱光 + 投下来的彩色光斑与晕)
        const { d, fx } = floorPoint(x, y);
        const gx = fx / 86;
        const gy = d / 64;
        const cx = Math.floor(gx);
        const cy = Math.floor(gy);
        let f1 = 1e9;
        let f2 = 1e9;
        let id = 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            const qx = cx + ox + 0.15 + 0.7 * hash2d(cx + ox, cy + oy, 61);
            const qy = cy + oy + 0.15 + 0.7 * hash2d(cx + ox, cy + oy, 62);
            const dd = Math.hypot((gx - qx) * 86, (gy - qy) * 64);
            if (dd < f1) { f2 = f1; f1 = dd; id = hash2d(cx + ox, cy + oy, 63); } else if (dd < f2) f2 = dd;
          }
        }
        let alb = (0.17 + 0.07 * id) * (0.85 + 0.3 * nz(fx * 0.5, d * 0.5));
        alb *= 1 - 0.45 * smoothstep(1.4, 0.4, (f2 - f1) * 0.5);
        const [wx, wy] = floorToWindow(x, y, sun);
        lmSample(B.lm.sharp, wx, wy, COL);
        lmSample(B.lm.soft, wx, wy, SH3);
        const amb = 0.055 / (1 + d / 400);
        r = alb * (amb + 1.05 * COL[0] + 0.45 * SH3[0]);
        g = alb * (amb + 1.05 * COL[1] + 0.45 * SH3[1]);
        b = alb * (amb * 0.96 + 1.05 * COL[2] + 0.45 * SH3[2]);
      } else {
        const pi = x < -PANE.pitch / 2 ? 0 : x > PANE.pitch / 2 ? 2 : 1;
        const u = x - PANE_X[pi];
        const sdo = lancetSd(u, y);
        const rx = x - ROSETTE.x;
        const ry = y - ROSETTE.y;
        const rr = Math.hypot(rx, ry);
        if (sdo < 0 || rr < ROSETTE.r) {
          // ---- 玻璃
          const inPane = sdo < 0;
          const scene = inPane ? panes[pi] : rosette;
          const lu = inPane ? u : rx;
          const lv = inPane ? y : ry;
          const depth = inPane ? -sdo : ROSETTE.r - rr;
          let le = paneHit(scene, lu, lv, depth, lw, aa);
          if (HIT.motif !== -2) { PAINT_OUT.ink = 0; PAINT_OUT.scrape = 0; }
          let crackGlow = 0;
          if (inPane && pi === 1 && crack.reach > 0) {
            const cd = crackDist(lu, lv, crack.reach);
            if (crack.glow > 0.01) crackGlow = crack.glow * inkLine(cd, 0.35, aa);
            if (crack.mend > 0.02 && HIT.scar) le = Math.min(le, cd - 0.55 * lw * crack.mend);
          }
          const tr = transmit(pal, le, aa, detail);
          const cov = inPane ? bandCover(sun, x, y) : bandCover(sun, x, y) * 0.8;
          let br = 0.085 * SKY_TINT[0] + cov * gain * sun.color[0];
          let bg = 0.085 * SKY_TINT[1] + cov * gain * sun.color[1];
          let bb = 0.085 * SKY_TINT[2] + cov * gain * sun.color[2];
          if (!inPane) {
            const m = rs.moon * 0.95;
            br += m * MOON_TINT[0]; bg += m * MOON_TINT[1]; bb += m * MOON_TINT[2];
          }
          // 太阳盘在强光下烧白。
          const sunBoost = HIT.piece?.sun ? 1 + 1.6 * cov : 1;
          const hz = haze * (0.05 + 0.05 * cov);
          r = tr[0] * br * sunBoost + hz;
          g = tr[1] * bg * sunBoost + hz;
          b = tr[2] * bb * sunBoost + hz * 1.05;
          if (!inPane && HIT.emit >= 0) {
            const on = rs.stars[HIT.emit];
            r += AMBER_STAR[0] * 2.6 * on; g += AMBER_STAR[1] * 2.6 * on; b += AMBER_STAR[2] * 2.6 * on;
          }
          if (crackGlow > 0) { r += 4 * crackGlow; g += 4 * crackGlow; b += 3.6 * crackGlow; }
          const lead = smoothstep(aa, -aa, le);
          if (lead > 0) {
            // 铅条：近黑，铅面上一道淡灰的翼缘反光。
            const fl = 0.006 * smoothstep(-0.9 * lw, -0.3 * lw, le) * (1 - smoothstep(-0.3 * lw, 0, le));
            r = lerp(r, LEAD_LIN + fl, lead);
            g = lerp(g, LEAD_LIN + fl, lead);
            b = lerp(b, LEAD_LIN * 1.1 + fl, lead);
          }
        } else {
          // ---- 石头
          const sp = spillAt(x, y, avg, st.cover, P.sunGain);
          const sur = surroundSd(x, y);
          let alb;
          let lit = 1;
          if (y > PLINTH_Y) {
            alb = 0.25 * (0.9 + 0.2 * nz(x * 0.6, y * 0.6)) * (1 + 0.25 * smoothstep(PLINTH_Y + 4, PLINTH_Y, y));
          } else if (y > COURSE.top && y < COURSE.bottom) {
            const inPanel = Math.abs(x) < COURSE.panelHalf;
            alb = (inPanel ? 0.32 : 0.27) * (0.9 + 0.2 * nz(x * 0.5, y * 0.5));
            alb *= 1 + 0.35 * smoothstep(COURSE.top + 4, COURSE.top, y) - 0.4 * smoothstep(COURSE.bottom - 5, COURSE.bottom, y);
            if (inPanel) {
              alb *= 1 - 0.5 * smoothstep(COURSE.panelHalf - 3, COURSE.panelHalf, Math.abs(x));
              const gm = glyphAt(x, y);
              const lipM = glyphAt(x, y - 1.1);
              const swept = titleL.active ? Math.exp(-(((x - titleL.sweepX) / 30) ** 2)) : 0;
              const lightK = 2.6 * swept + 1.1 * titleL.hold;
              lit = 1 + lightK;
              if (gm > 0) {
                // 刻进去的字：槽底暗，贴金在光扫过时亮起来。
                alb = lerp(alb, 0.06, gm);
                const gilt = gm * (0.015 + 0.9 * swept + 0.55 * titleL.hold);
                COL[0] = GILT[0] * gilt; COL[1] = GILT[1] * gilt; COL[2] = GILT[2] * gilt;
              } else {
                COL[0] = 0; COL[1] = 0; COL[2] = 0;
              }
              alb *= 1 + 0.9 * Math.max(0, lipM - gm);
            }
          } else if (y > SILL.top && y < SILL.bottom && Math.abs(x) < SILL.half) {
            alb = 0.3 * (0.9 + 0.2 * nz(x * 0.6, y * 0.6)) * (1 + 0.4 * smoothstep(SILL.top + 3, SILL.top, y));
          } else if (sur < 0) {
            const reveal = lancetSd(u, y);
            const rRev = rr - ROSETTE.r;
            if (reveal < 9) {
              // 窗洞斜面：越靠玻璃越被窗光照亮。
              alb = 0.3 * (0.9 + 0.2 * nz(x * 0.8, y * 0.8));
              lit = 1 + 1.2 * smoothstep(9, 0, reveal);
            } else if (rRev < 9) {
              alb = 0.3 * (0.9 + 0.2 * nz(x * 0.8, y * 0.8)) * (1 - 0.3 * smoothstep(0, 9, rRev));
            } else if (sur > -15) {
              alb = 0.3 * (0.92 + 0.16 * nz(x * 0.7, y * 0.7)) * (1 - 0.45 * inkLine(Math.abs(sur + 8), 0.9, aa));
            } else {
              alb = ashlar(x, y + 7, 46, 17, aa) * 1.05;
            }
          } else {
            alb = ashlar(x, y, 38, 5, aa);
          }
          const isTitle = y > COURSE.top && y < COURSE.bottom && Math.abs(x) < COURSE.panelHalf;
          r = alb * (ROOM[0] * lit + sp[0] * lit) + (isTitle ? COL[0] : 0);
          g = alb * (ROOM[1] * lit + sp[1] * lit) + (isTitle ? COL[1] : 0);
          b = alb * (ROOM[2] * lit + sp[2] * lit) + (isTitle ? COL[2] : 0);
        }
        // ---- 铁拉条：横穿三扇窗，压在玻璃和斜面之上
        if (y < FLOOR_Y && Math.abs(u) < PANE.half + 7) {
          for (const by of SADDLE_BARS) {
            const dy = Math.abs(y - by);
            if (dy < 1.6 + aa) {
              const m = smoothstep(1.6 + aa, 1.6 - aa, dy);
              const top = y < by - 0.7 ? 0.012 : 0.004;
              r = lerp(r, top, m);
              g = lerp(g, top, m);
              b = lerp(b, top * 1.1, m);
            }
          }
        }
      }
      // ---- 光柱与浮尘（加在一切之上）
      if (shafts) {
        smallAt(B.shaft, B.bw, B.bh, px, py, SH3);
        r += SH3[0];
        g += SH3[1];
        b += SH3[2];
        const dens = smallAt(B.shaftDens, B.bw, B.bh, px, py, COL)[0];
        if (dens > 0.001) {
          const yy = y - st.t * 4.5;
          const cx = Math.floor(x / 9);
          const cy = Math.floor(yy / 9);
          const h = hash2d(cx, cy, 808);
          if (h < 0.16) {
            const sx = (cx + 0.2 + 0.6 * hash2d(cx, cy, 809)) * 9 + 1.5 * Math.sin(st.t * 0.9 + h * 30);
            const sy = (cy + 0.2 + 0.6 * hash2d(cx, cy, 810)) * 9;
            const dd = Math.hypot(x - sx, yy - sy);
            const speck = smoothstep(0.55 + aa, 0.1, dd) * (0.5 + 0.5 * Math.sin(st.t * 3 + h * 50));
            const kk = speck * dens * 5 * P.shaftStrength;
            r += kk * gain * sun.color[0] * 0.2;
            g += kk * gain * sun.color[1] * 0.2;
            b += kk * gain * sun.color[2] * 0.2;
          }
        }
      }
      // ---- 焊花
      for (const w of welds) {
        const dx = x - w.x;
        const dy = y - w.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > 400) continue;
        const core = Math.exp(-d2 / 2.2) * 9;
        const rays = (Math.exp(-Math.abs(dx) * 3) * Math.exp(-Math.abs(dy) / 6) + Math.exp(-Math.abs(dy) * 3) * Math.exp(-Math.abs(dx) / 6)) * 2.2;
        const k = w.glow * (core + rays);
        r += k; g += k * 0.85; b += k * 0.55;
      }
      const o = (py * W + px) * 3;
      hdr[o] = r;
      hdr[o + 1] = g;
      hdr[o + 2] = b;
    }
  }

  addBloom(B, W, H);
  return finish(B, W, H, st);
}

function smallAt(buf, bw, bh, px, py, out) {
  const gx = Math.min(bw - 1.001, Math.max(0, (px + 0.5) / 4 - 0.5));
  const gy = Math.min(bh - 1.001, Math.max(0, (py + 0.5) / 4 - 0.5));
  const ix = gx | 0;
  const iy = gy | 0;
  const ax = gx - ix;
  const ay = gy - iy;
  const i = (iy * bw + ix) * 3;
  const j = i + bw * 3;
  for (let c = 0; c < 3; c++) {
    const a = buf[i + c] + (buf[i + 3 + c] - buf[i + c]) * ax;
    const b = buf[j + c] + (buf[j + 3 + c] - buf[j + c]) * ax;
    out[c] = a + (b - a) * ay;
  }
  return out;
}

function addBloom(B, W, H) {
  const { bw, bh, small, smallTmp, hdr } = B;
  small.fill(0);
  for (let y = 0; y < H; y++) {
    const sy = Math.min(bh - 1, y >> 2);
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const m = Math.max(hdr[o], hdr[o + 1], hdr[o + 2]);
      if (m <= 0.6) continue;
      const k = (m - 0.6) / m;
      const so = (sy * bw + Math.min(bw - 1, x >> 2)) * 3;
      small[so] += hdr[o] * k / 16;
      small[so + 1] += hdr[o + 1] * k / 16;
      small[so + 2] += hdr[o + 2] * k / 16;
    }
  }
  boxBlur(small, smallTmp, bw, bh, 2);
  boxBlur(small, smallTmp, bw, bh, 3);
  for (let y = 0; y < H; y++) {
    const gy = Math.min(bh - 1.001, Math.max(0, (y + 0.5) / 4 - 0.5));
    const iy = gy | 0;
    const ay = gy - iy;
    for (let x = 0; x < W; x++) {
      const gx = Math.min(bw - 1.001, Math.max(0, (x + 0.5) / 4 - 0.5));
      const ix = gx | 0;
      const ax = gx - ix;
      const i = (iy * bw + ix) * 3;
      const j = i + bw * 3;
      const o = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = small[i + c] + (small[i + 3 + c] - small[i + c]) * ax;
        const b = small[j + c] + (small[j + 3 + c] - small[j + c]) * ax;
        hdr[o + c] += 0.9 * (a + (b - a) * ay);
      }
    }
  }
}

function finish(B, W, H, st) {
  const { hdr, out } = B;
  const flash = st.crack.flash;
  for (let y = 0; y < H; y++) {
    const ny = (y + 0.5) / H - 0.5;
    for (let x = 0; x < W; x++) {
      const nx = (x + 0.5) / W - 0.5;
      const vig = 1 - 0.55 * (nx * nx * 1.1 + ny * ny * 1.4) ** 1.2;
      const o = (y * W + x) * 3;
      toneMap(hdr[o] * vig + flash, hdr[o + 1] * vig + flash, hdr[o + 2] * vig + flash * 0.95, TM);
      const dither = hash2d(x, y, st.frame) - 0.5;
      const q = (y * W + x) * 4;
      out[q] = ENC_LUT[(clamp(TM[0], 0, 1) * ENC_N) | 0] + dither;
      out[q + 1] = ENC_LUT[(clamp(TM[1], 0, 1) * ENC_N) | 0] + dither;
      out[q + 2] = ENC_LUT[(clamp(TM[2], 0, 1) * ENC_N) | 0] + dither;
      out[q + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 任意画面 → 铅条窗

const PROCESS_KEYS = ['ground', 'hot', 'deep', 'gold', 'teal', 'murrey', 'white', 'sky'];

export function processFrame(src, w, h, st) {
  const P = st.params;
  const palLin = glassPalette(P);
  const disp = PROCESS_KEYS.map((k) => (k === 'ground' ? hexToRgb(P.groundColor) : k === 'hot' ? hexToRgb(P.hotColor) : hexToRgb(FIXED_HEX[k])));
  const idx = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const i = (clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)) * 4;
          r += src[i]; g += src[i + 1]; b += src[i + 2]; n++;
        }
      }
      r /= n; g /= n; b /= n;
      let best = 0;
      let bd = Infinity;
      for (let k = 0; k < disp.length; k++) {
        const [pr, pg, pb] = disp[k];
        const d = 2 * (r - pr) ** 2 + 4 * (g - pg) ** 2 + 3 * (b - pb) ** 2;
        if (d < bd) { bd = d; best = k; }
      }
      idx[y * w + x] = best;
    }
  }
  const out = new Uint8ClampedArray(src.length);
  const lh = Math.max(0.5, h * 0.011 * P.leadWidth);
  const reach = Math.ceil(lh);
  const cell = Math.max(5, h / 5.5);
  const sun = st.sun;
  const gain = sun.gain * P.sunGain;
  const bandX = w * (0.12 + 0.76 * clamp(st.t / 10, 0, 1));
  const bandH = w * 0.26;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const me = idx[i];
      // 颜色相接处走铅条。
      let edge = 1e9;
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          if (idx[yy * w + xx] !== me) edge = Math.min(edge, Math.hypot(dx, dy) * 0.5);
        }
      }
      // 大片同色再用手切菱格切开。
      const a = x / cell + (y / cell) * 0.78 + 0.15 * nz(x * 0.3, y * 0.3);
      const b = x / cell - (y / cell) * 0.78 + 0.15 * nz(x * 0.3 + 50, y * 0.3);
      const fa = a - Math.floor(a);
      const fb = b - Math.floor(b);
      const lattice = Math.min(fa, 1 - fa, fb, 1 - fb) * cell * 0.78;
      const le = Math.min(edge, lattice) - lh;
      const cell2 = Math.floor(a) * 31 + Math.floor(b) * 17 + me * 7;
      const base = palLin[GLASS[PROCESS_KEYS[me]]];
      const tex = (0.9 + 0.2 * nz(x * 0.9 + cell2, y * 0.08)) * (1 - 0.3 * Math.exp(-Math.max(0, le) / 1.2));
      const cov = sun.on * smoothstep(bandH + 6, bandH - 6, Math.abs(x - bandX));
      const o = i * 4;
      let r = base[0] * tex * (0.1 + cov * gain * sun.color[0]);
      let g = base[1] * tex * (0.1 + cov * gain * sun.color[1]);
      let bl = base[2] * tex * (0.1 + cov * gain * sun.color[2]);
      const lead = smoothstep(0.5, -0.5, le);
      r = lerp(r, LEAD_LIN, lead);
      g = lerp(g, LEAD_LIN, lead);
      bl = lerp(bl, LEAD_LIN, lead);
      toneMap(r, g, bl, TM);
      out[o] = ENC_LUT[(clamp(TM[0], 0, 1) * ENC_N) | 0];
      out[o + 1] = ENC_LUT[(clamp(TM[1], 0, 1) * ENC_N) | 0];
      out[o + 2] = ENC_LUT[(clamp(TM[2], 0, 1) * ENC_N) | 0];
      out[o + 3] = src[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let image = null;
  return {
    apply(f) {
      frame = f;
    },
    object: {
      // renderCanvas 已经做完整条后期，宿主不要再对整帧跑 process。
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, 0);
        return processFrame(rgba, w, h, styleState);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, 0).styleState;
        ensureGlyph(ctx2d);
        const px = renderFrame(st, W, H);
        if (!image || image.width !== W || image.height !== H) image = ctx2d.createImageData(W, H);
        image.data.set(px);
        ctx2d.putImageData(image, 0, 0);
      },
    },
    dispose() {
      image = null;
    },
  };
}
