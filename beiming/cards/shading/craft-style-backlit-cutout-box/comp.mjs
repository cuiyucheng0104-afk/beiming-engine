// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 paper-lantern 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/paper-lantern/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 背光镂空盒：合成侧。纯 JS 逐像素把一叠平行纸层从后往前合成：
// 每层先把自己的软影子压在身后已画好的画面上，再用剪影的有向距离画出抗锯齿边（模糊宽度兼作景深），
// 纸色 = 固有色 ×（正面弱光 + 背光 × 透光率 × 离灯高斯衰减 × 纸浆云斑），叠纤维纹、上沿暖边、下沿暗带、刻线与透光孔；
// 之后补雪粒、木框、桌面和房间，最后泛光、暗角、肩部压缩并编码成 sRGB。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash2d, makeRng } from '../../_style-lib/prng.mjs';
import {
  CAVITY, FRAME_RIM, HOUSES, KUN, KUN_EYE, KUN_SPOTS, LIGHTHOUSE, MOON, PENG, SHEETS, TITLE,
  WINDOWS, WINDOW_HALF, evaluate, hexRgb, paperLadder, sheetById, sheetScale,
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
const TO_SRGB = new Uint8ClampedArray(ENC_N + 1);
for (let i = 0; i <= ENC_N; i++) {
  const v = i / ENC_N;
  TO_SRGB[i] = Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
}
const linRgb = (rgb) => rgb.map((c) => TO_LIN[clamp(Math.round(c), 0, 255)]);
const linHex = (hex) => linRgb(hexRgb(hex));

/** 背光是偏冷的纸白，窗格、星孔、字孔的光才是暖的。 */
const BACKLIGHT = linHex('#D3DCF2');
const RIM = linHex('#FFE2B8');
const MOON_LIN = linHex('#FFF1D2');
const STAR_LIN = linHex('#FFF4E0');
const SNOW_LIN = linHex('#DCE6F6');
const WOOD_LIN = linHex('#4A2E1A');
const WALL_LIN = linHex('#16110E');
const LINING_LIN = linHex('#0B0B10');

const BACK_GAIN = 1.3;
const FALL_FLOOR = 0.2;
const PANE_GAIN = 2.7;
const SHADOW_K = 0.58;
const UNDER_K = 0.5;
const DOF_APER = 0.045;
const BLOOM_THRESHOLD = 0.85;
const BLOOM_GAIN = 0.55;
const VIGNETTE = 0.34;

// ---------------------------------------------------------------- 纸纹理（模块加载时生成一次，256 周期平铺）

const TEX = 256;
const TMASK = TEX - 1;
const MOT_K = 1 / 0.0007;
const FIB_K = 1 / 0.00028;

function sampleWrap(tex, u, v) {
  const fu = Math.floor(u);
  const fv = Math.floor(v);
  const au = u - fu;
  const av = v - fv;
  const x0 = fu & TMASK;
  const y0 = fv & TMASK;
  const x1 = (x0 + 1) & TMASK;
  const y1 = (y0 + 1) & TMASK;
  const a = tex[y0 * TEX + x0];
  const b = tex[y0 * TEX + x1];
  const c = tex[y1 * TEX + x0];
  const d = tex[y1 * TEX + x1];
  return a + (b - a) * au + (c - a) * av + (a - b - c + d) * au * av;
}

/** 纸纤维：一千来根短弯线，亮的多暗的少，外加细噪；值域约 −1..1。 */
const FIBRE = (() => {
  const t = new Float32Array(TEX * TEX);
  const rng = makeRng('backlit-cutout-box/fibre');
  const splat = (x, y, v) => {
    const fx = Math.floor(x);
    const fy = Math.floor(y);
    const ax = x - fx;
    const ay = y - fy;
    t[(fy & TMASK) * TEX + (fx & TMASK)] += v * (1 - ax) * (1 - ay);
    t[(fy & TMASK) * TEX + ((fx + 1) & TMASK)] += v * ax * (1 - ay);
    t[((fy + 1) & TMASK) * TEX + (fx & TMASK)] += v * (1 - ax) * ay;
    t[((fy + 1) & TMASK) * TEX + ((fx + 1) & TMASK)] += v * ax * ay;
  };
  for (let s = 0; s < 1150; s++) {
    let x = rng.next() * TEX;
    let y = rng.next() * TEX;
    let ang = rng.next() * Math.PI * 2;
    const bend = (rng.next() - 0.5) * 0.09;
    const len = 5 + rng.next() * 20;
    const amp = (rng.next() < 0.64 ? 1 : -0.8) * (0.35 + 0.5 * rng.next());
    for (let k = 0; k < len; k += 0.5) {
      splat(x, y, amp * 0.5);
      x += Math.cos(ang) * 0.5;
      y += Math.sin(ang) * 0.5;
      ang += bend;
    }
  }
  for (let i = 0; i < t.length; i++) t[i] += (rng.next() - 0.5) * 0.36;
  let peak = 1e-6;
  for (let i = 0; i < t.length; i++) peak = Math.max(peak, Math.abs(t[i]));
  for (let i = 0; i < t.length; i++) t[i] = clamp(t[i] / (peak * 0.55), -1, 1);
  return t;
})();

/** 纸浆云斑：周期值噪声叠四个八度，再掺一点亮纤维；值域 0..1。 */
const MOTTLE = (() => {
  const t = new Float32Array(TEX * TEX);
  const rng = makeRng('backlit-cutout-box/pulp');
  const octaves = [[4, 0.5], [8, 0.27], [16, 0.15], [32, 0.08]];
  for (const [cells, amp] of octaves) {
    const lat = Float32Array.from({ length: cells * cells }, () => rng.next());
    const span = TEX / cells;
    for (let y = 0; y < TEX; y++) {
      const gy = y / span;
      const iy = Math.floor(gy);
      let fy = gy - iy;
      fy = fy * fy * (3 - 2 * fy);
      for (let x = 0; x < TEX; x++) {
        const gx = x / span;
        const ix = Math.floor(gx);
        let fx = gx - ix;
        fx = fx * fx * (3 - 2 * fx);
        const a = lat[(iy % cells) * cells + (ix % cells)];
        const b = lat[(iy % cells) * cells + ((ix + 1) % cells)];
        const c = lat[((iy + 1) % cells) * cells + (ix % cells)];
        const d = lat[((iy + 1) % cells) * cells + ((ix + 1) % cells)];
        t[y * TEX + x] += amp * lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
      }
    }
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of t) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  for (let i = 0; i < t.length; i++) {
    const v = (t[i] - lo) / (hi - lo);
    t[i] = clamp(smoothstep(0.12, 0.88, v) + 0.22 * Math.max(0, FIBRE[i]), 0, 1);
  }
  return t;
})();

// ---------------------------------------------------------------- 剪影：横向轮廓表（每层一条上沿高度曲线）

const PROFILE_N = 6144;
/** 陡墙处高度场的法线几乎水平，按竖直差算出的距离会塌成 0、拖出整列竖线；给法线竖直分量设下限。 */
const MIN_NY = 0.2;
const PROFILE_X0 = -CAVITY.halfW - 0.03;
const PROFILE_X1 = CAVITY.halfW + 0.03;

function buildProfile(fn) {
  const step = (PROFILE_X1 - PROFILE_X0) / (PROFILE_N - 1);
  const h = new Float32Array(PROFILE_N);
  for (let i = 0; i < PROFILE_N; i++) h[i] = fn(PROFILE_X0 + i * step);
  const dh = new Float32Array(PROFILE_N);
  for (let i = 0; i < PROFILE_N; i++) {
    const a = h[Math.max(0, i - 1)];
    const b = h[Math.min(PROFILE_N - 1, i + 1)];
    dh[i] = (b - a) / (step * (i > 0 && i < PROFILE_N - 1 ? 2 : 1));
  }
  let top = -Infinity;
  for (const v of h) top = Math.max(top, v);
  return Object.freeze({ h, dh, inv: 1 / step, top });
}

const smax = (a, b, k) => {
  const m = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return a + (b - a) * m + k * m * (1 - m);
};

// 北边冰峰：圆尖、直坡，两两之间平滑相接。[中心 x, 峰顶 y, 坡度, 峰脊刻线朝向]
const PEAK_SET = Object.freeze([
  [-0.262, 0.05, 1.15, 1], [-0.176, 0.084, 1.02, -1], [-0.094, 0.058, 1.2, 1], [-0.006, 0.104, 0.98, -1],
  [0.084, 0.064, 1.15, 1], [0.172, 0.09, 1.04, -1], [0.254, 0.06, 1.2, 1],
]);
const PEAK_TIP = 0.009;
const peakValue = (x, p) => p[1] - p[2] * (Math.hypot(x - p[0], PEAK_TIP) - PEAK_TIP);
function peaksHeight(x) {
  let h = -0.04 + 0.004 * Math.sin(x * 37 + 0.6);
  for (const p of PEAK_SET) h = smax(h, peakValue(x, p), 0.007);
  return h;
}
/** 冰山：歪斜的尖顶，两侧坡度不同。 */
const berg = (x, c, top, left, right) => top - (x < c ? (c - x) * left : (x - c) * right) - 1.4 * (x - c) ** 2;
function shelfHeight(x) {
  let h = -0.002 + 0.008 * Math.sin(x * 10.5 + 1.2) + 0.0045 * Math.sin(x * 26 + 0.3) + 0.0015 * Math.sin(x * 71 + 2);
  h = smax(h, berg(x, -0.128, 0.03, 0.9, 1.4), 0.004);
  h = smax(h, berg(x, -0.104, 0.019, 1.2, 1.0), 0.003);
  h = smax(h, berg(x, 0.214, 0.034, 1.3, 0.85), 0.004);
  h = smax(h, berg(x, 0.243, 0.02, 1.1, 1.2), 0.003);
  return h;
}
/**
 * 浪：摆线波——浪尖窄而尖、浪谷宽而圆，略向前倾。sharp = 半径 × 波数（小于 1 才不打结），
 * 振幅由周期和尖度定：amp = sharp × period / π。按 x 反解相位用几步牛顿迭代。
 */
function trochoid(x, period, sharp, lean) {
  const k = (2 * Math.PI) / period;
  const r = sharp / k;
  let th = k * x;
  for (let it = 0; it < 10; it++) {
    const f = th / k - r * Math.sin(th) + lean * r * Math.cos(th) - x;
    const df = 1 / k - r * Math.cos(th) - lean * r * Math.sin(th);
    th -= f / df;
  }
  return r * Math.cos(th);
}
const SWELL_FAR = Object.freeze({ base: -0.019, period: 0.031, sharp: 0.78, lean: 0.25 });
const SWELL_NEAR = Object.freeze({ base: -0.042, period: 0.047, sharp: 0.82, lean: 0.3 });
const swellAmp = (sw) => (sw.sharp * sw.period) / Math.PI;
const swellFarHeight = (x) => SWELL_FAR.base + 0.0028 * Math.sin(x * 9 + 0.5) + trochoid(x, SWELL_FAR.period, SWELL_FAR.sharp, SWELL_FAR.lean);
const swellNearHeight = (x) => SWELL_NEAR.base + 0.0032 * Math.sin(x * 7 + 2.1) + trochoid(x + 0.013, SWELL_NEAR.period, SWELL_NEAR.sharp, SWELL_NEAR.lean);

function harborHeight(x) {
  let h = -0.05 + 0.018 * smoothstep(-0.02, -0.29, x) + 0.0018 * Math.sin(x * 41 + 1);
  if (x > -0.03 && x < 0.05) h = Math.max(h, -0.046);
  h = lerp(h, -0.2, smoothstep(0.047, 0.05, x));
  HOUSES.forEach((b, i) => {
    const mid = (b.x0 + b.x1) / 2;
    const half = (b.x1 - b.x0) / 2;
    const dx = Math.abs(x - mid);
    if (dx <= half) h = Math.max(h, b.apex - ((b.apex - b.wall) * dx) / half);
    if (i % 2 === 0 && x > b.x0 + 0.006 && x < b.x0 + 0.0095) h = Math.max(h, b.apex - 0.0008);
  });
  const L = LIGHTHOUSE;
  const lx = Math.abs(x - L.x);
  if (lx <= L.halfBase) {
    const k = lx <= L.halfTop ? 1 : (L.halfBase - lx) / (L.halfBase - L.halfTop);
    h = Math.max(h, L.base + (L.top - L.base) * k);
  }
  if (lx <= L.lampHalf) h = Math.max(h, L.lampTop);
  if (lx <= L.capHalf) h = Math.max(h, L.capTop - ((L.capTop - L.lampTop) * lx) / L.capHalf);
  return h;
}

function shoreHeight(x) {
  // 中段压低成一道海湾，让近浪和港口的纸层从前景缺口里透出来，前景不成一整块死黑。
  const cove = smoothstep(-0.17, -0.09, x) * smoothstep(0.17, 0.09, x);
  let h = -0.063 - 0.017 * cove + 0.0022 * Math.sin(x * 23 + 0.4) + 0.0013 * Math.sin(x * 61 + 1.3);
  const rock = (c, half, top) => top - (top + 0.09) * ((x - c) / half) ** 2 + 0.0018 * Math.sin(x * 90 + c * 7);
  h = smax(h, rock(-0.222, 0.085, -0.026), 0.006);
  h = smax(h, rock(-0.158, 0.03, -0.047), 0.004);
  h = smax(h, rock(0.238, 0.075, -0.036), 0.006);
  h = smax(h, rock(0.182, 0.026, -0.052), 0.004);
  return h;
}

const PROFILES = Object.freeze({
  peaks: buildProfile(peaksHeight),
  shelf: buildProfile(shelfHeight),
  swellFar: buildProfile(swellFarHeight),
  swellNear: buildProfile(swellNearHeight),
  harbor: buildProfile(harborHeight),
  shore: buildProfile(shoreHeight),
});
export { PROFILES, peaksHeight, shoreHeight };

// ---------------------------------------------------------------- 有向距离（负数在纸内）

function sdEllipse(px, py, rx, ry) {
  const k0 = Math.hypot(px / rx, py / ry);
  const k1 = Math.hypot(px / (rx * rx), py / (ry * ry));
  return k1 > 1e-12 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry);
}
function sdTilted(px, py, cx, cy, rx, ry, ang) {
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  const dx = px - cx;
  const dy = py - cy;
  return sdEllipse(dx * c + dy * s, -dx * s + dy * c, rx, ry);
}
function sdSegment(px, py, ax, ay, bx, by, r) {
  const vx = bx - ax;
  const vy = by - ay;
  const k = clamp(((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy), 0, 1);
  return Math.hypot(px - ax - vx * k, py - ay - vy * k) - r;
}
function sdBox(px, py, hx, hy) {
  const qx = Math.abs(px) - hx;
  const qy = Math.abs(py) - hy;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0);
}
const smin = (a, b, k) => {
  const m = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return b + (a - b) * m - k * m * (1 - m);
};

/** 鲲（身体局部系，朝 +x）：钝圆的头、长身、尾柄、两片尾叶、背鳍和胸鳍。 */
export function kunSd(x, y) {
  let d = sdEllipse(x, y, KUN.halfLen, KUN.halfH);
  d = smin(d, sdEllipse(x - 0.046, y - 0.002, 0.03, 0.0195), 0.006);
  d = smin(d, sdSegment(x, y, -0.058, 0, -0.088, 0.006, 0.0055), 0.008);
  d = smin(d, sdTilted(x, y, -0.097, 0.017, 0.017, 0.0048, 1.05), 0.004);
  d = smin(d, sdTilted(x, y, -0.099, -0.004, 0.0155, 0.0045, -0.7), 0.004);
  d = smin(d, sdTilted(x, y, -0.012, 0.0215, 0.012, 0.0055, -0.35), 0.004);
  return smin(d, sdTilted(x, y, 0.02, -0.022, 0.014, 0.004, -0.5), 0.004);
}
export const KUN_BOUNDS = Object.freeze([-0.12, 0.106, -0.036, 0.034]);

/** 鹏（身体局部系，朝 +x）：身、头、喙、尾羽，两只翅膀绕同一个肩点转；翅上的羽缝是真孔。 */
export function pengSd(x, y, wings) {
  let d = sdEllipse(x, y, 0.017, 0.0058);
  d = smin(d, sdEllipse(x - 0.018, y - 0.0028, 0.0052, 0.0046), 0.003);
  d = smin(d, sdTilted(x, y, 0.0255, 0.0015, 0.0062, 0.0014, -0.18), 0.0015);
  d = smin(d, sdTilted(x, y, -0.021, -0.0005, 0.012, 0.0042, 0.1), 0.003);
  const [sx, sy] = PENG.shoulder;
  const L = PENG.wingLen;
  for (const a of wings) {
    const c = Math.cos(a);
    const s = Math.sin(a);
    const wx = (x - sx) * c + (y - sy) * s;
    const wy = -(x - sx) * s + (y - sy) * c;
    let w = sdEllipse(wx - 0.5 * L, wy, 0.52 * L, 0.0068);
    w = smin(w, sdTilted(wx, wy, 0.93 * L, 0.0038, 0.0095, 0.0022, 0.22), 0.002);
    w = smin(w, sdTilted(wx, wy, 0.96 * L, -0.0002, 0.01, 0.002, 0.02), 0.002);
    w = smin(w, sdTilted(wx, wy, 0.9 * L, -0.0042, 0.0085, 0.002, -0.2), 0.002);
    for (let j = 0; j < 3; j++) w = Math.max(w, -sdEllipse(wx - L * (0.44 + 0.14 * j), wy + 0.0014, 0.0046, 0.0007));
    d = smin(d, w, 0.003);
  }
  return d;
}
export const PENG_REACH = PENG.wingLen * 1.25 + 0.006;

// ---------------------------------------------------------------- 透光孔与刻线（写入 PANE）

const PANE = { cov: 0, level: 0 };

function windowPane(x, y, pm, levels, beacon) {
  PANE.cov = 0;
  const [hx, hy] = WINDOW_HALF;
  for (let i = 0; i < WINDOWS.length; i++) {
    const w = WINDOWS[i];
    const dx = Math.abs(x - w.x);
    const dy = Math.abs(y - w.y);
    if (dx > hx + pm || dy > hy + pm) continue;
    const inside = clamp((hx - dx) / pm + 0.5, 0, 1) * clamp((hy - dy) / pm + 0.5, 0, 1);
    // 十字窗棂留纸。
    const bar = Math.max(clamp((0.0006 - Math.abs(x - w.x)) / pm + 0.5, 0, 1), clamp((0.0006 - Math.abs(y - w.y)) / pm + 0.5, 0, 1));
    PANE.cov = inside * (1 - bar);
    PANE.level = levels[i];
    return;
  }
  const G = LIGHTHOUSE.glass;
  const dx = Math.abs(x - LIGHTHOUSE.x);
  if (dx < G.half + pm && y > G.y0 - pm && y < G.y1 + pm) {
    PANE.cov = clamp((G.half - dx) / pm + 0.5, 0, 1) * clamp((y - G.y0) / pm + 0.5, 0, 1) * clamp((G.y1 - y) / pm + 0.5, 0, 1);
    PANE.level = beacon;
  }
}

function lineCov(dist, half, pm) {
  return clamp((half - dist) / pm + 0.5, 0, 1);
}

/**
 * 远山的压痕：每座峰只在它自己露在最前的那段纸上刻线（别的峰更高处让位），
 * 两道顺着山肩走的等高线加一道从峰尖往下的折痕，相邻峰的线不交叉。
 */
function peaksGroove(x, y, depth, pm) {
  let g = 0;
  for (const p of PEAK_SET) {
    const rel = x - p[0];
    if (Math.abs(rel) > 0.1) continue;
    const mine = peakValue(x, p);
    let front = true;
    for (const q of PEAK_SET) if (q !== p && peakValue(x, q) > mine + 0.002) front = false;
    if (!front) continue;
    const own = mine - y;
    if (own <= 0) continue;
    const slope = (p[2] * Math.abs(rel)) / Math.hypot(rel, PEAK_TIP);
    const nrm = 1 / Math.sqrt(1 + slope * slope);
    for (const [gap, wob] of [[0.011, 53], [0.025, 31]]) {
      const off = gap + 0.0018 * Math.sin(x * wob + p[0] * 40);
      g = Math.max(g, lineCov(Math.abs(own - off) * nrm, 0.00048, pm));
    }
    const fromTop = p[1] - y;
    if (fromTop > 0.003 && fromTop < 0.045) {
      const cx = p[0] + p[3] * 0.11 * fromTop ** 1.15 * 3;
      g = Math.max(g, lineCov(Math.abs(x - cx), 0.00045, pm) * smoothstep(0.003, 0.008, fromTop) * smoothstep(0.045, 0.03, fromTop));
    }
  }
  return depth < 0.0025 ? 0 : g;
}
function shelfGroove(x, y, depth, ny, pm) {
  const off = 0.0085 + 0.0015 * Math.sin(x * 47);
  return lineCov(Math.abs(depth - off) * ny, 0.0004, pm);
}
function swellGroove(x, depth, ny, pm, sw) {
  const a = swellAmp(sw);
  const g1 = lineCov(Math.abs(depth - (a * 0.5 + 0.0007 * Math.sin(x * 210))) * ny, 0.00036, pm);
  const g2 = lineCov(Math.abs(depth - (a * 1.15 + 0.001 * Math.sin(x * 130 + 1))) * ny, 0.00034, pm);
  return Math.max(g1, g2 * 0.8);
}

// ---------------------------------------------------------------- 逐层着色

const SHADE = new Float32Array(3);

/** 纸面一点的颜色：e 是到剪影边的纸内距离（m），ny 是外法线朝上的分量。 */
function shadePaper(S, x, y, e, ny) {
  const u = (x + S.offU) * MOT_K;
  const v = (y + S.offV) * MOT_K;
  const mot = sampleWrap(MOTTLE, u, v);
  const fib = FIBRE[(((y + S.offV) * FIB_K) & TMASK) * TEX + (((x + S.offU) * FIB_K) & TMASK)];
  const g = 1 + S.grain * fib;
  const dx = x - S.lx;
  const dy = y - S.ly;
  const fall = FALL_FLOOR + (1 - FALL_FLOOR) * Math.exp(-(dx * dx + dy * dy) * S.invR2);
  const back = S.backK * fall * (0.62 + 0.72 * mot);
  let r = S.alb[0] * g * (S.amb + back * BACKLIGHT[0]);
  let gg = S.alb[1] * g * (S.amb + back * BACKLIGHT[1]);
  let b = S.alb[2] * g * (S.amb + back * BACKLIGHT[2]);
  if (e < S.edgeReach) {
    if (ny > 0) {
      const k = ny * Math.exp(-e / S.rimW) * S.rimK;
      r += RIM[0] * k;
      gg += RIM[1] * k;
      b += RIM[2] * k;
    } else if (ny < 0 && S.under) {
      const k = 1 - UNDER_K * -ny * Math.exp(-e / S.underW);
      r *= k;
      gg *= k;
      b *= k;
    }
  }
  SHADE[0] = r;
  SHADE[1] = gg;
  SHADE[2] = b;
}

/**
 * 顶光从左上前方打来：一层纸在身后那层上的影子往右下偏、层距越大偏得越远也越软。
 * gap 是到身后那层的距离（m），返回影子在纸面坐标里的偏移与软边宽度（m）。
 */
export function shadowOffset(gap, softness = 1) {
  return { dx: gap * 0.42, dy: -gap * 0.42, soft: (0.0015 + gap * 0.45) * softness };
}

function cocPx(cam, z, fz, H) {
  const dist = cam.d - z;
  return (DOF_APER * H * Math.abs(dist - (cam.d - fz))) / dist;
}

/** 一层纸的常量：尺度、景深、影子偏移与软度、灯光与纹理偏移。 */
function sheetContext(st, look, idx, W, H) {
  const sh = SHEETS[idx];
  const { cam } = st;
  const s = sheetScale(cam, sh.z, H);
  const pm = 1 / s;
  const coc = cocPx(cam, sh.z, st.focusZ, H);
  const behind = idx > 0 ? SHEETS[idx - 1].z : sh.z - 0.02;
  const gap = Math.max(0.006, sh.z - behind);
  const on = sh.tone < 0 ? st.light.source : st.light.tones[sh.tone];
  const amb = 0.045 + 0.085 * st.light.source;
  const shadow = shadowOffset(gap, st.params.shadowSoftness);
  return {
    sh, s, pm,
    aa: Math.max(1, coc) * pm,
    x0: cam.x - (W / 2) * pm,
    y0: cam.y + (H / 2) * pm,
    drop: -shadow.dy,
    shiftX: shadow.dx,
    shW: shadow.soft + pm,
    alb: sh.id === 'seal' ? look.accent : look.tones[Math.max(0, sh.tone)],
    amb,
    backK: sh.trans * on * st.light.flicker * BACK_GAIN,
    lx: st.light.center[0],
    ly: st.light.center[1],
    invR2: 1 / (st.light.radius * st.light.radius),
    grain: st.params.paperGrain * Math.min(1, 0.00034 / pm) / (1 + 0.4 * Math.max(0, coc - 1)),
    rimW: Math.max(pm * 1.1, 0.00055),
    rimK: 0.05 + 0.32 * st.light.source * (0.3 + 0.7 * on),
    underW: Math.max(pm * 1.3, 0.0007),
    edgeReach: Math.max(pm * 1.1, 0.00055) * 6,
    under: false,
    offU: idx * 0.0371,
    offV: idx * 0.0213,
    on,
  };
}

const rectCov = (x, y, pm) => clamp((CAVITY.halfW - Math.abs(x)) / pm + 0.5, 0, 1) * clamp((CAVITY.halfH - Math.abs(y)) / pm + 0.5, 0, 1);

function rowRange(S, H, yTop, yBottom) {
  const r0 = Math.max(0, Math.floor((S.y0 - yTop) / S.pm));
  const r1 = Math.min(H - 1, Math.ceil((S.y0 - yBottom) / S.pm));
  return [r0, r1];
}

/** 轮廓层：影子 → 覆盖 → 着色 → 孔与刻线。 */
function paintProfileSheet(buf, W, H, S, prof, slide, extra) {
  const { pm, aa, shW, drop, shiftX } = S;
  const { h, dh, inv } = prof;
  const last = PROFILE_N - 1.001;
  const [r0, r1] = rowRange(S, H, prof.top + drop + shW + aa, -CAVITY.halfH - pm);
  for (let py = r0; py <= r1; py++) {
    const y = S.y0 - (py + 0.5) * pm;
    if (Math.abs(y) > CAVITY.halfH + pm) continue;
    const doShadow = y + drop < prof.top + shW;
    const doPaper = y < prof.top + aa;
    let o = py * W * 3;
    for (let px = 0; px < W; px++, o += 3) {
      const x = S.x0 + (px + 0.5) * pm;
      const rc = rectCov(x, y, pm);
      if (rc <= 0) continue;
      if (doShadow) {
        let fi = (x - shiftX - slide - PROFILE_X0) * inv;
        fi = fi < 0 ? 0 : fi > last ? last : fi;
        const i = fi | 0;
        const a = fi - i;
        const hs = h[i] + (h[i + 1] - h[i]) * a;
        const sl = dh[i] + (dh[i + 1] - dh[i]) * a;
        let c = clamp(0.5 - ((y + drop - hs) * Math.max(MIN_NY, 1 / Math.sqrt(1 + sl * sl))) / shW, 0, 1);
        if (c > 0) {
          c = c * c * (3 - 2 * c) * SHADOW_K * rc;
          buf[o] *= 1 - c;
          buf[o + 1] *= 1 - c;
          buf[o + 2] *= 1 - c;
        }
      }
      if (!doPaper) continue;
      let fi = (x - slide - PROFILE_X0) * inv;
      fi = fi < 0 ? 0 : fi > last ? last : fi;
      const i = fi | 0;
      const a = fi - i;
      const hh = h[i] + (h[i + 1] - h[i]) * a;
      const sl = dh[i] + (dh[i + 1] - dh[i]) * a;
      const ny = 1 / Math.sqrt(1 + sl * sl);
      const sd = (y - hh) * Math.max(MIN_NY, ny);
      const cov = clamp(0.5 - sd / aa, 0, 1) * rc;
      if (cov <= 0) continue;
      shadePaper(S, x, y, Math.max(0, -sd), ny);
      let r = SHADE[0];
      let g = SHADE[1];
      let b = SHADE[2];
      if (extra) {
        const depth = hh - y;
        const groove = extra.groove ? extra.groove(x, y, depth, ny, pm) : 0;
        if (groove > 0) {
          const k = 1 - 0.55 * groove;
          r *= k;
          g *= k;
          b *= k;
        }
        if (extra.panes) {
          extra.panes(x, y, pm);
          if (PANE.cov > 0) {
            const lv = PANE.level * S.flickPane;
            const k = PANE.cov;
            r = lerp(r, r * 0.5 + S.lamp[0] * lv, k);
            g = lerp(g, g * 0.5 + S.lamp[1] * lv, k);
            b = lerp(b, b * 0.5 + S.lamp[2] * lv, k);
          }
        }
      }
      buf[o] += (r - buf[o]) * cov;
      buf[o + 1] += (g - buf[o + 1]) * cov;
      buf[o + 2] += (b - buf[o + 2]) * cov;
    }
  }
}

/**
 * 形状层（鲲、鹏、字条、印章）：pose = { x, y, rot }，shape.sd(lx, ly) 在身体局部系里求值。
 * bounds 是局部系包围盒 [x0, x1, y0, y1]，先转成世界包围盒再定像素范围。
 */
function paintShapeSheet(buf, W, H, S, pose, shape) {
  const { pm, aa, shW, drop, shiftX } = S;
  const c = Math.cos(pose.rot);
  const s = Math.sin(pose.rot);
  const [bx0, bx1, by0, by1] = shape.bounds;
  let wx0 = Infinity;
  let wx1 = -Infinity;
  let wy0 = Infinity;
  let wy1 = -Infinity;
  for (const [lx, ly] of [[bx0, by0], [bx1, by0], [bx0, by1], [bx1, by1]]) {
    const X = pose.x + lx * c - ly * s;
    const Y = pose.y + lx * s + ly * c;
    wx0 = Math.min(wx0, X);
    wx1 = Math.max(wx1, X);
    wy0 = Math.min(wy0, Y);
    wy1 = Math.max(wy1, Y);
  }
  const m = shW + aa;
  const [r0, r1] = rowRange(S, H, wy1 + m, wy0 - drop - m);
  const c0 = Math.max(0, Math.floor((wx0 - m - S.x0) / pm));
  const c1 = Math.min(W - 1, Math.ceil((wx1 + shiftX + m - S.x0) / pm));
  const eps = pm * 0.75;
  // 世界的「上」在局部系里的方向，用来判断一段边朝上（受光）还是朝下（暗带）。
  const upx = s;
  const upy = c;
  for (let py = r0; py <= r1; py++) {
    const y = S.y0 - (py + 0.5) * pm;
    if (Math.abs(y) > CAVITY.halfH + pm) continue;
    let o = (py * W + c0) * 3;
    for (let px = c0; px <= c1; px++, o += 3) {
      const x = S.x0 + (px + 0.5) * pm;
      const rc = rectCov(x, y, pm);
      if (rc <= 0) continue;
      {
        const dx = x - shiftX - pose.x;
        const dy = y + drop - pose.y;
        const sdS = shape.sd(dx * c + dy * s, -dx * s + dy * c);
        let k = clamp(0.5 - sdS / shW, 0, 1);
        if (k > 0) {
          k = k * k * (3 - 2 * k) * SHADOW_K * rc;
          buf[o] *= 1 - k;
          buf[o + 1] *= 1 - k;
          buf[o + 2] *= 1 - k;
        }
      }
      const dx = x - pose.x;
      const dy = y - pose.y;
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      const sd = shape.sd(lx, ly);
      const cov = clamp(0.5 - sd / aa, 0, 1) * rc;
      if (cov <= 0) continue;
      let ny = 0;
      if (-sd < S.edgeReach) ny = (shape.sd(lx + upx * eps, ly + upy * eps) - shape.sd(lx - upx * eps, ly - upy * eps)) / (2 * eps);
      shadePaper(S, x, y, Math.max(0, -sd), ny);
      let r = SHADE[0];
      let g = SHADE[1];
      let b = SHADE[2];
      if (shape.groove) {
        const gv = shape.groove(lx, ly, pm);
        if (gv > 0) {
          const k = 1 - 0.5 * gv;
          r *= k;
          g *= k;
          b *= k;
        }
      }
      if (shape.panes) {
        shape.panes(lx, ly, pm);
        if (PANE.cov > 0) {
          const lv = PANE.level * S.flickPane;
          const k = PANE.cov;
          r = lerp(r, r * 0.5 + S.lamp[0] * lv, k);
          g = lerp(g, g * 0.5 + S.lamp[1] * lv, k);
          b = lerp(b, b * 0.5 + S.lamp[2] * lv, k);
        }
      }
      buf[o] += (r - buf[o]) * cov;
      buf[o + 1] += (g - buf[o + 1]) * cov;
      buf[o + 2] += (b - buf[o + 2]) * cov;
    }
  }
}

/** 天幕：背板本身也是被背光照透的纸，扎着星孔，开一个月亮圆孔。 */
function paintSky(buf, W, H, S, st, look) {
  const { pm, aa } = S;
  const src = st.light.source;
  const [r0, r1] = rowRange(S, H, CAVITY.halfH + pm, -CAVITY.halfH - pm);
  const cell = 0.0055;
  for (let py = r0; py <= r1; py++) {
    const y = S.y0 - (py + 0.5) * pm;
    const k = smoothstep(CAVITY.halfH, -0.03, y);
    const ar = lerp(look.skyTop[0], look.skyLow[0], k);
    const ag = lerp(look.skyTop[1], look.skyLow[1], k);
    const ab = lerp(look.skyTop[2], look.skyLow[2], k);
    let o = py * W * 3;
    for (let px = 0; px < W; px++, o += 3) {
      const x = S.x0 + (px + 0.5) * pm;
      const rc = rectCov(x, y, pm);
      if (rc <= 0) continue;
      const mot = sampleWrap(MOTTLE, x * MOT_K * 0.7, y * MOT_K * 0.7);
      const dx = x - S.lx;
      const dy = y - S.ly;
      const fall = FALL_FLOOR + (1 - FALL_FLOOR) * Math.exp(-(dx * dx + dy * dy) * S.invR2);
      const back = 0.05 + S.backK * fall * (0.3 + 1.2 * mot) * 0.5;
      let r = ar * (S.amb * 2 + back * BACKLIGHT[0] * 6);
      let g = ag * (S.amb * 2 + back * BACKLIGHT[1] * 6);
      let b = ab * (S.amb * 2 + back * BACKLIGHT[2] * 6);
      // 星孔：每格至多一颗，圆心留在格内，免得查邻格。
      if (y > -0.004) {
        const ix = Math.floor(x / cell);
        const iy = Math.floor(y / cell);
        const hs = hash2d(ix, iy, 41);
        if (hs < 0.11) {
          const sx = (ix + 0.25 + 0.5 * hash2d(ix, iy, 42)) * cell;
          const sy = (iy + 0.25 + 0.5 * hash2d(ix, iy, 43)) * cell;
          const rad = 0.00026 + 0.0005 * hash2d(ix, iy, 44) ** 2;
          const cv = clamp((rad - Math.hypot(x - sx, y - sy)) / Math.max(pm, aa * 0.6) + 0.5, 0, 1);
          if (cv > 0) {
            const tw = 0.75 + 0.25 * Math.sin(st.t * (1.3 + 3 * hs) + hs * 60);
            const e = src * cv * (0.35 + 1.4 * hash2d(ix, iy, 45) ** 2) * tw * st.light.flicker;
            r += STAR_LIN[0] * e;
            g += STAR_LIN[1] * e;
            b += STAR_LIN[2] * e;
          }
        }
      }
      // 月亮：透光圆孔 + 纸背后漫出的光晕。
      const dm = Math.hypot(x - MOON.x, y - MOON.y);
      if (dm < MOON.r * 6) {
        const halo = src * 0.2 * Math.exp(-Math.max(0, dm - MOON.r) / 0.014);
        r += MOON_LIN[0] * halo;
        g += MOON_LIN[1] * halo;
        b += MOON_LIN[2] * halo;
        const disc = clamp((MOON.r - dm) / aa + 0.5, 0, 1);
        if (disc > 0) {
          const face = src * (1.55 + 0.5 * (sampleWrap(MOTTLE, x * MOT_K * 1.6 + 80, y * MOT_K * 1.6) - 0.5)) * st.light.flicker;
          // 没开灯时圆孔只是比天幕略暗的一块纸。
          r = lerp(r, Math.max(r * 0.7, MOON_LIN[0] * face), disc);
          g = lerp(g, Math.max(g * 0.7, MOON_LIN[1] * face * 0.98), disc);
          b = lerp(b, Math.max(b * 0.7, MOON_LIN[2] * face * 0.93), disc);
        }
      }
      buf[o] += (r - buf[o]) * rc;
      buf[o + 1] += (g - buf[o + 1]) * rc;
      buf[o + 2] += (b - buf[o + 2]) * rc;
    }
  }
}

// ---------------------------------------------------------------- 雪粒、盒框、房间

const FLAKES = Object.freeze((() => {
  const rng = makeRng('backlit-cutout-box/snow');
  return Array.from({ length: 84 }, () => Object.freeze({
    x: (rng.next() * 2 - 1) * (CAVITY.halfW - 0.01),
    y0: rng.next() * 2 * CAVITY.halfH,
    z: lerp(-0.138, -0.064, rng.next()),
    r: 0.0005 + 0.0007 * rng.next(),
    v: 0.006 + 0.007 * rng.next(),
    sway: 0.0012 + 0.0016 * rng.next(),
    ph: rng.next() * Math.PI * 2,
  }));
})());

function paintSnow(buf, W, H, st) {
  const { cam } = st;
  const glow = 0.03 + 0.5 * st.light.source;
  for (const f of FLAKES) {
    const span = 2 * CAVITY.halfH;
    const fallen = (f.y0 + f.v * st.t) % span;
    const y = CAVITY.halfH - fallen;
    const x = f.x + f.sway * Math.sin(st.t * 0.9 + f.ph);
    const s = sheetScale(cam, f.z, H);
    const pxc = W / 2 + (x - cam.x) * s;
    const pyc = H / 2 - (y - cam.y) * s;
    const rad = f.r * s;
    const blur = Math.max(1, cocPx(cam, f.z, st.focusZ, H));
    const reach = rad + blur;
    const xa = Math.max(0, Math.floor(pxc - reach));
    const xb = Math.min(W - 1, Math.ceil(pxc + reach));
    const ya = Math.max(0, Math.floor(pyc - reach));
    const yb = Math.min(H - 1, Math.ceil(pyc + reach));
    for (let py = ya; py <= yb; py++) {
      for (let px = xa; px <= xb; px++) {
        const d = Math.hypot(px + 0.5 - pxc, py + 0.5 - pyc);
        const cv = clamp((rad - d) / blur + 0.5, 0, 1) * 0.8;
        if (cv <= 0) continue;
        const o = (py * W + px) * 3;
        buf[o] += (SNOW_LIN[0] * glow - buf[o]) * cv;
        buf[o + 1] += (SNOW_LIN[1] * glow - buf[o + 1]) * cv;
        buf[o + 2] += (SNOW_LIN[2] * glow - buf[o + 2]) * cv;
      }
    }
  }
}

/** 盒口平面（z = 0）上的像素坐标换算。 */
function frontPlane(st, W, H) {
  const s = sheetScale(st.cam, 0, H);
  const pm = 1 / s;
  return { s, pm, x0: st.cam.x - (W / 2) * pm, y0: st.cam.y + (H / 2) * pm };
}

/** 盒子在屏幕上的外框是否碰到画面（盒内满画幅时整段跳过）。 */
export function frameOnScreen(st, W, H) {
  const F = frontPlane(st, W, H);
  const ox = CAVITY.halfW + FRAME_RIM;
  const oy = CAVITY.halfH + FRAME_RIM;
  const vx0 = F.x0;
  const vx1 = F.x0 + W * F.pm;
  const vy1 = F.y0;
  const vy0 = F.y0 - H * F.pm;
  // 屏幕完全落在盒口里面时看不到框。
  const inside = vx0 > -CAVITY.halfW && vx1 < CAVITY.halfW && vy0 > -CAVITY.halfH && vy1 < CAVITY.halfH;
  const overlaps = vx1 > -ox && vx0 < ox && vy1 > -oy && vy0 < oy;
  return overlaps && !inside;
}

/** 房间与盒内衬：盒外是暗墙和桌面，开灯后箱口向外漫出暖光；盒口以内先铺黑衬。 */
function paintRoom(buf, W, H, st) {
  const F = frontPlane(st, W, H);
  const src = st.light.source;
  const ox = CAVITY.halfW + FRAME_RIM;
  const oy = CAVITY.halfH + FRAME_RIM;
  for (let py = 0; py < H; py++) {
    const Y = F.y0 - (py + 0.5) * F.pm;
    let o = py * W * 3;
    for (let px = 0; px < W; px++, o += 3) {
      const X = F.x0 + (px + 0.5) * F.pm;
      if (Math.abs(X) <= CAVITY.halfW && Math.abs(Y) <= CAVITY.halfH) {
        const k = 1 + 0.6 * src * smoothstep(CAVITY.halfH, 0, Math.abs(Y));
        buf[o] = LINING_LIN[0] * k;
        buf[o + 1] = LINING_LIN[1] * k;
        buf[o + 2] = LINING_LIN[2] * k;
        continue;
      }
      const qx = Math.max(0, Math.abs(X) - ox);
      const qy = Math.max(0, Math.abs(Y) - oy);
      const out = Math.hypot(qx, qy);
      if (Y < -oy) {
        // 桌面：木纹顺着横向，箱底前方一片暖色漫射，紧贴箱底一道接触阴影。
        const grain = 0.82 + 0.18 * sampleWrap(MOTTLE, X * 220, Y * 2600);
        const spill = src * Math.exp(-(X * X) / 0.06 - ((Y + oy) ** 2) / 0.0025) * 0.5;
        const contact = 1 - 0.7 * Math.exp(-(-oy - Y) / 0.006);
        buf[o] = (WOOD_LIN[0] * 0.3 * grain + 0.16 * spill) * contact;
        buf[o + 1] = (WOOD_LIN[1] * 0.3 * grain + 0.1 * spill) * contact;
        buf[o + 2] = (WOOD_LIN[2] * 0.3 * grain + 0.045 * spill) * contact;
      } else {
        const halo = src * 0.035 * Math.exp(-out / 0.045);
        buf[o] = WALL_LIN[0] * 0.35 + halo;
        buf[o + 1] = WALL_LIN[1] * 0.35 + halo * 0.7;
        buf[o + 2] = WALL_LIN[2] * 0.35 + halo * 0.4;
      }
    }
  }
}

/** 木框：四条木边，木纹顺着每条边走，内沿一条斜面亮边接住盒里漫出的光。 */
function paintFrame(buf, W, H, st) {
  const F = frontPlane(st, W, H);
  const src = st.light.source;
  const ox = CAVITY.halfW + FRAME_RIM;
  const oy = CAVITY.halfH + FRAME_RIM;
  const [r0, r1] = [Math.max(0, Math.floor((F.y0 - oy) / F.pm) - 1), Math.min(H - 1, Math.ceil((F.y0 + oy) / F.pm) + 1)];
  for (let py = r0; py <= r1; py++) {
    const Y = F.y0 - (py + 0.5) * F.pm;
    let o = py * W * 3;
    for (let px = 0; px < W; px++, o += 3) {
      const X = F.x0 + (px + 0.5) * F.pm;
      const outer = clamp((ox - Math.abs(X)) / F.pm + 0.5, 0, 1) * clamp((oy - Math.abs(Y)) / F.pm + 0.5, 0, 1);
      if (outer <= 0) continue;
      const inX = Math.abs(X) - CAVITY.halfW;
      const inY = Math.abs(Y) - CAVITY.halfH;
      const ring = clamp(Math.max(inX, inY) / F.pm + 0.5, 0, 1);
      const cov = outer * ring;
      if (cov <= 0) continue;
      const along = inY > inX ? X : Y;
      const across = inY > inX ? Y : X;
      const grain = 0.78 + 0.22 * sampleWrap(MOTTLE, along * 160, across * 2400) + 0.06 * Math.sin(across * 3100 + along * 40);
      const edgeIn = Math.max(inX, inY);
      const bevel = Math.exp(-edgeIn / 0.004);
      const outerEdge = Math.exp(-(FRAME_RIM - edgeIn) / 0.003);
      const lit = 0.16 + 0.08 * (Y > 0 ? 1 : 0.6) + src * (0.22 + 1.5 * bevel);
      const k = grain * lit * (1 - 0.45 * outerEdge);
      const r = WOOD_LIN[0] * k + src * bevel * 0.05;
      const g = WOOD_LIN[1] * k + src * bevel * 0.032;
      const b = WOOD_LIN[2] * k + src * bevel * 0.015;
      buf[o] += (r - buf[o]) * cov;
      buf[o + 1] += (g - buf[o + 1]) * cov;
      buf[o + 2] += (b - buf[o + 2]) * cov;
    }
  }
}

// ---------------------------------------------------------------- 字孔遮罩（只在浏览器、且马善政子集已加载时生成）

let glyphMask = null;
const GLYPH_W = 480;
const GLYPH_H = 240;

function fontLoaded(doc, family) {
  try {
    for (const f of doc.fonts) {
      if (f.family.replace(/["']/g, '') === family && f.status === 'loaded') return true;
    }
  } catch {
    return false;
  }
  return false;
}

function ensureGlyphMask() {
  if (glyphMask) return glyphMask;
  const doc = globalThis.document;
  if (!doc?.createElement || !doc.fonts || !fontLoaded(doc, 'MaShanZheng')) return null;
  const cv = doc.createElement('canvas');
  cv.width = GLYPH_W;
  cv.height = GLYPH_H;
  const g = cv.getContext('2d', { willReadFrequently: true });
  g.clearRect(0, 0, GLYPH_W, GLYPH_H);
  g.fillStyle = '#ffffff';
  g.font = '400 196px "MaShanZheng"';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(TITLE.text, GLYPH_W / 2, GLYPH_H / 2 + 6);
  const px = g.getImageData(0, 0, GLYPH_W, GLYPH_H).data;
  const a = new Float32Array(GLYPH_W * GLYPH_H);
  for (let i = 0; i < a.length; i++) a[i] = px[i * 4 + 3] / 255;
  glyphMask = a;
  return glyphMask;
}

function glyphAt(x, y) {
  if (!glyphMask) return 0;
  const gb = TITLE.glyphBox;
  const u = ((x - (gb.cx - gb.w / 2)) / gb.w) * GLYPH_W - 0.5;
  const v = ((gb.cy + gb.h / 2 - y) / gb.h) * GLYPH_H - 0.5;
  if (u < 0 || v < 0 || u >= GLYPH_W - 1 || v >= GLYPH_H - 1) return 0;
  const iu = u | 0;
  const iv = v | 0;
  const au = u - iu;
  const av = v - iv;
  const i = iv * GLYPH_W + iu;
  return lerp(lerp(glyphMask[i], glyphMask[i + 1], au), lerp(glyphMask[i + GLYPH_W], glyphMask[i + GLYPH_W + 1], au), av);
}

// ---------------------------------------------------------------- 后期

function bloomAdd(buf, W, H) {
  const bw = Math.ceil(W / 4);
  const bh = Math.ceil(H / 4);
  let small = new Float32Array(bw * bh * 3);
  for (let y = 0; y < H; y++) {
    const sy = (y >> 2) * bw;
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const so = (sy + (x >> 2)) * 3;
      small[so] += Math.max(0, buf[o] - BLOOM_THRESHOLD);
      small[so + 1] += Math.max(0, buf[o + 1] - BLOOM_THRESHOLD);
      small[so + 2] += Math.max(0, buf[o + 2] - BLOOM_THRESHOLD);
    }
  }
  for (let i = 0; i < small.length; i++) small[i] /= 16;
  let tmp = new Float32Array(small.length);
  const pass = (src, dst, horiz, r) => {
    const n = horiz ? bw : bh;
    const lines = horiz ? bh : bw;
    const norm = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) {
      for (let ch = 0; ch < 3; ch++) {
        const at = (k) => (horiz ? (l * bw + clamp(k, 0, n - 1)) : (clamp(k, 0, n - 1) * bw + l)) * 3 + ch;
        let acc = 0;
        for (let k = -r; k <= r; k++) acc += src[at(k)];
        for (let k = 0; k < n; k++) {
          dst[at(k)] = acc * norm;
          acc += src[at(k + r + 1)] - src[at(k - r)];
        }
      }
    }
  };
  for (let it = 0; it < 2; it++) {
    pass(small, tmp, true, 4);
    pass(tmp, small, false, 4);
  }
  tmp = null;
  for (let y = 0; y < H; y++) {
    const fy = clamp((y + 0.5) / 4 - 0.5, 0, bh - 1);
    const y0 = fy | 0;
    const y1 = Math.min(bh - 1, y0 + 1);
    const ay = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = clamp((x + 0.5) / 4 - 0.5, 0, bw - 1);
      const x0 = fx | 0;
      const x1 = Math.min(bw - 1, x0 + 1);
      const ax = fx - x0;
      const o = (y * W + x) * 3;
      for (let ch = 0; ch < 3; ch++) {
        const a = small[(y0 * bw + x0) * 3 + ch];
        const b = small[(y0 * bw + x1) * 3 + ch];
        const c = small[(y1 * bw + x0) * 3 + ch];
        const d = small[(y1 * bw + x1) * 3 + ch];
        buf[o + ch] += BLOOM_GAIN * lerp(lerp(a, b, ax), lerp(c, d, ax), ay);
      }
    }
  }
  small = null;
}

const shoulder = (v) => (v < 0.78 ? v : 0.78 + 0.22 * (1 - Math.exp(-(v - 0.78) / 0.22)));

function encodeFrame(buf, W, H, frameNo) {
  const out = new Uint8ClampedArray(W * H * 4);
  const cx = W / 2;
  const cy = H / 2;
  const inv = 1 / Math.hypot(cx, cy);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const rr = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) * inv;
      const vig = 1 - VIGNETTE * rr ** 2.2;
      const dither = (hash2d(x, y, frameNo & 1023) - 0.5) / 255;
      for (let ch = 0; ch < 3; ch++) {
        const v = clamp(shoulder(Math.max(0, buf[i * 3 + ch] * vig)), 0, 1);
        out[i * 4 + ch] = TO_SRGB[(v * ENC_N) | 0] + Math.round(dither * 255 * 0.6);
      }
      out[i * 4 + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 整帧

function lookOf(params) {
  const lad = paperLadder(params.stackTint);
  return {
    tones: lad.tones.map(linRgb),
    skyTop: linRgb(lad.skyTop),
    skyLow: linRgb(lad.skyLow),
    lamp: linHex(params.lampColor).map((c) => c * PANE_GAIN),
    accent: linHex(params.accentColor),
  };
}

/** 逐像素渲染整帧，返回 RGBA（不含屏幕文字以外的任何 Canvas 绘制，Node 里也能跑）。 */
export function renderFrame(st, W, H) {
  const look = lookOf(st.params);
  const buf = new Float32Array(W * H * 3);
  const showFrame = frameOnScreen(st, W, H);
  if (showFrame) paintRoom(buf, W, H, st);
  const ctxOf = (id) => {
    const S = sheetContext(st, look, SHEETS.indexOf(sheetById(id)), W, H);
    S.lamp = look.lamp;
    S.flickPane = st.light.flicker;
    return S;
  };
  paintSky(buf, W, H, ctxOf('sky'), st, look);
  paintProfileSheet(buf, W, H, ctxOf('peaks'), PROFILES.peaks, 0, { groove: (x, y, depth, _ny, pm) => peaksGroove(x, y, depth, pm) });
  paintProfileSheet(buf, W, H, ctxOf('shelf'), PROFILES.shelf, 0, { groove: (x, y, depth, ny, pm) => shelfGroove(x, y, depth, ny, pm) });
  const slideFar = st.swell.far;
  const slideNear = st.swell.near;
  paintProfileSheet(buf, W, H, ctxOf('swellFar'), PROFILES.swellFar, slideFar, {
    groove: (x, _y, depth, ny, pm) => swellGroove(x - slideFar, depth, ny, pm, SWELL_FAR),
  });
  paintSnow(buf, W, H, st);

  if (st.peng.active) {
    const S = ctxOf('peng');
    S.under = true;
    const wings = st.peng.wings;
    const R = PENG_REACH;
    paintShapeSheet(buf, W, H, S, st.peng, {
      bounds: [-R, R, -R, R],
      sd: (x, y) => pengSd(x, y, wings),
      panes: (x, y, pm) => {
        const d = Math.hypot(x - 0.0195, y - 0.0038);
        PANE.cov = clamp((0.0011 - d) / pm + 0.5, 0, 1);
        PANE.level = st.peng.open * 0.8;
      },
    });
  }
  {
    const S = ctxOf('kun');
    S.under = true;
    const spots = st.kun.spots;
    paintShapeSheet(buf, W, H, S, st.kun, {
      bounds: KUN_BOUNDS,
      sd: kunSd,
      panes: (x, y, pm) => {
        PANE.cov = 0;
        const de = Math.hypot(x - KUN_EYE.x, y - KUN_EYE.y);
        if (de < KUN_EYE.r + pm) {
          PANE.cov = clamp((KUN_EYE.r - de) / pm + 0.5, 0, 1);
          PANE.level = st.kun.eye;
          return;
        }
        if (y < 0.004) return;
        for (let i = 0; i < KUN_SPOTS.length; i++) {
          const sp = KUN_SPOTS[i];
          const d = Math.hypot(x - sp.x, y - sp.y);
          if (d < sp.r + pm) {
            PANE.cov = clamp((sp.r - d) / pm + 0.5, 0, 1);
            PANE.level = spots[i];
            return;
          }
        }
      },
      groove: (x, y, pm) => {
        if (x < -0.056 || x > 0.052) return 0;
        const top = KUN.halfH * Math.sqrt(Math.max(0, 1 - (x / KUN.halfLen) ** 2));
        const back = lineCov(Math.abs(y - (top - 0.0118)), 0.0004, pm) * smoothstep(-0.056, -0.04, x) * smoothstep(0.052, 0.038, x);
        // 鳃线：头后一道弧。
        const arc = Math.abs(Math.hypot(x - 0.058, y + 0.001) - 0.017);
        return Math.max(back, x < 0.05 ? lineCov(arc, 0.00038, pm) * smoothstep(0.013, 0.004, Math.abs(y + 0.001)) : 0);
      },
    });
  }
  paintProfileSheet(buf, W, H, ctxOf('swellNear'), PROFILES.swellNear, slideNear, {
    groove: (x, _y, depth, ny, pm) => swellGroove(x - slideNear, depth, ny, pm, SWELL_NEAR),
  });
  const levels = st.light.windows;
  paintProfileSheet(buf, W, H, ctxOf('harbor'), PROFILES.harbor, 0, {
    panes: (x, y, pm) => windowPane(x, y, pm, levels, st.light.beacon),
  });
  paintProfileSheet(buf, W, H, ctxOf('shore'), PROFILES.shore, 0, null);

  if (st.title.reveal > 0.001) {
    const S = ctxOf('title');
    S.under = true;
    const w = TITLE.width * st.title.reveal;
    const glyph = st.title.glyph;
    paintShapeSheet(buf, W, H, S, { x: TITLE.x0, y: TITLE.y, rot: 0 }, {
      bounds: [0, w, -TITLE.half, TITLE.half],
      sd: (x, y) => sdBox(x - w / 2, y, w / 2, TITLE.half),
      panes: (x, y) => {
        PANE.cov = x < w ? glyphAt(x + TITLE.x0, y + TITLE.y) : 0;
        PANE.level = glyph;
      },
      groove: (x, y, pm) => (x < w - 0.003 ? lineCov(Math.abs(sdBox(x - w / 2, y, w / 2 - 0.0019, TITLE.half - 0.0019)), 0.00032, pm) : 0),
    });
  }
  if (st.title.seal > 0.001) {
    const S = ctxOf('seal');
    S.under = true;
    const sl = TITLE.seal;
    const k = st.title.seal;
    // 印章从上沿往下翻开：沿竖直一个方向展开，不做形变。
    const sd = (x, y) => sdBox(x, (y - sl.half) / k + sl.half, sl.half, sl.half) * Math.min(1, k);
    paintShapeSheet(buf, W, H, S, { x: sl.cx, y: sl.cy, rot: sl.rot }, {
      bounds: [-sl.half, sl.half, -sl.half, sl.half],
      sd,
      panes: (x, y, pm) => {
        const yy = (y - sl.half) / k + sl.half;
        const ring = Math.abs(Math.hypot(x, yy) - sl.half * 0.55);
        PANE.cov = Math.max(lineCov(ring, 0.00055, pm), lineCov(Math.hypot(x, yy), 0.0011, pm));
        PANE.level = 0.55 * k;
      },
    });
  }
  if (showFrame) paintFrame(buf, W, H, st);
  bloomAdd(buf, W, H);
  return encodeFrame(buf, W, H, st.frame | 0);
}

// ---------------------------------------------------------------- 任意画面 → 一叠镂空纸

const PROCESS_BANDS = 6;

/** 把输入按亮度切成 6 层：亮的在后、暗的在前，套明度阶梯、背光云斑、层间投影、上沿受光边，最亮处变成透光窗。 */
export function processFrame(src, w, h, st) {
  const look = lookOf(st.params);
  const n = w * h;
  const band = new Uint8Array(n);
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    luma[i] = 0.2126 * TO_LIN[src[i * 4]] + 0.7152 * TO_LIN[src[i * 4 + 1]] + 0.0722 * TO_LIN[src[i * 4 + 2]];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = clamp(x + dx, 0, w - 1);
          const yy = clamp(y + dy, 0, h - 1);
          acc += luma[yy * w + xx];
          cnt++;
        }
      }
      const l = Math.sqrt(acc / cnt);
      band[y * w + x] = Math.min(PROCESS_BANDS - 1, Math.floor((1 - l) * PROCESS_BANDS));
    }
  }
  const out = new Uint8ClampedArray(src.length);
  const drop = Math.max(1, Math.round(h * 0.018));
  const shift = Math.max(1, Math.round(h * 0.018));
  const lightX = w * (0.62 + 0.04 * Math.sin(st.t * 0.4));
  const lightY = h * 0.3;
  const R = (st.light.radius / 0.34) * h * 1.6;
  const src01 = st.light.source;
  const fl = st.light.flicker;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const b = band[i];
      const tone = look.tones[Math.round((b * (look.tones.length - 1)) / (PROCESS_BANDS - 1))];
      const trans = 0.9 - (0.85 * b) / (PROCESS_BANDS - 1);
      const mot = sampleWrap(MOTTLE, x * 1.7 + st.t * 3, y * 1.7);
      const fib = FIBRE[((y * 2) & TMASK) * TEX + ((x * 2) & TMASK)];
      const d2 = ((x - lightX) ** 2 + (y - lightY) ** 2) / (R * R);
      const back = trans * src01 * fl * BACK_GAIN * (FALL_FLOOR + (1 - FALL_FLOOR) * Math.exp(-d2)) * (0.62 + 0.72 * mot);
      const g = 1 + st.params.paperGrain * fib;
      const amb = 0.045 + 0.085 * src01;
      let r = tone[0] * g * (amb + back * BACKLIGHT[0]);
      let gg = tone[1] * g * (amb + back * BACKLIGHT[1]);
      let bb = tone[2] * g * (amb + back * BACKLIGHT[2]);
      // 上方有更靠前（更暗）的层 → 落影；正上方是更靠后的层 → 这里是本层上沿，补一道暖边。
      const sy = y - drop;
      const sx = x - shift;
      if (sy >= 0 && sx >= 0 && band[sy * w + sx] > b) {
        const k = 1 - SHADOW_K * Math.min(1, (band[sy * w + sx] - b) * 0.6);
        r *= k;
        gg *= k;
        bb *= k;
      }
      if (y >= 2 && band[(y - 2) * w + x] < b) {
        const k = 0.06 + 0.3 * src01;
        r += RIM[0] * k;
        gg += RIM[1] * k;
        bb += RIM[2] * k;
      }
      if (luma[i] > 0.72) {
        const e = src01 * fl * smoothstep(0.72, 0.9, luma[i]);
        r = lerp(r, look.lamp[0], e);
        gg = lerp(gg, look.lamp[1], e);
        bb = lerp(bb, look.lamp[2], e);
      }
      out[i * 4] = TO_SRGB[(clamp(shoulder(r), 0, 1) * ENC_N) | 0];
      out[i * 4 + 1] = TO_SRGB[(clamp(shoulder(gg), 0, 1) * ENC_N) | 0];
      out[i * 4 + 2] = TO_SRGB[(clamp(shoulder(bb), 0, 1) * ENC_N) | 0];
      out[i * 4 + 3] = src[i * 4 + 3];
    }
  }
  return out;
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let image = null;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      // renderCanvas 已经做完整条后期，宿主不要再对整帧跑 process。
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return processFrame(rgba, w, h, styleState);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        ensureGlyphMask();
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
