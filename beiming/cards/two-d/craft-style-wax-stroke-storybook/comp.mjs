// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 crayon-book 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/crayon-book/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 蜡笔涂抹绘本：整页逐像素渲染，外加把任意画面转成蜡笔涂抹纸面的像素滤镜。
// 每层蜡笔只记「颜色 + 压力」；上纸时由锚定在纸面上的纸齿高度决定蜡粘不粘（压力越大，吃进越深的纸齿坑）。
// 合成顺序：纸 → 水彩前的蜡（海面线、白蜡鲲、太阳、云、海鸥）→ 船身留白 → 水彩（被蜡推开、边缘积色、坑里沉淀）
//           → 水彩后的蜡（船、渔人、钓线、鲲眼、标题）→ 纸齿压纹与暖暗角。全程纯 JS，不用字体、不用 WebGL。
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, PAGE_H, PAGE_W, PARAMS_SPEC, WASH_BANDS, evaluate } from './evaluate.mjs';

/** 一盒蜡笔：参数里的深色轮廓笔之外十支（共十一支），白蜡专做防染。 */
export const CRAYON_BOX = Object.freeze({
  coral: Object.freeze([214, 84, 62]),
  sun: Object.freeze([238, 184, 46]),
  orange: Object.freeze([226, 118, 46]),
  teal: Object.freeze([40, 132, 140]),
  sky: Object.freeze([118, 168, 214]),
  sand: Object.freeze([226, 196, 136]),
  peach: Object.freeze([236, 186, 150]),
  pink: Object.freeze([226, 120, 140]),
  brown: Object.freeze([110, 72, 44]),
  white: Object.freeze([240, 236, 226]),
});
/** 全片唯一一管水彩：海蓝，按透射色乘在纸和蜡上。 */
export const WASH_TINT = Object.freeze([0.25, 0.48, 0.6]);

const C = Object.fromEntries(Object.entries(CRAYON_BOX).map(([k, v]) => [k, v.map((x) => x / 255)]));
const unit = (hex, fb) => parseHexColor(hex, fb).map((x) => x / 255);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const seq = (p, n, k) => clamp01(p * n - k);

// ───────────────────────── 纸面：格点噪声 + 颗粒凸点场 ─────────────────────────
const LAT = 256;
let lattice = null;
function vn(x, y) {
  if (!lattice) {
    lattice = new Float32Array(LAT * LAT);
    for (let i = 0; i < lattice.length; i++) lattice[i] = hash1d(i, 90917);
  }
  const L = lattice;
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const x0 = xi & 255, y0 = yi & 255, x1 = (x0 + 1) & 255, y1 = (y0 + 1) & 255;
  const a = L[(y0 << 8) | x0], b = L[(y0 << 8) | x1], c = L[(y1 << 8) | x0], d = L[(y1 << 8) | x1];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** 沿一条线的一维起伏，[-1, 1]。 */
const sway = (key, s) => vn(s, key * 7.31 + 0.5) * 2 - 1;

/**
 * 凸点场：每个 cw × ch 的格子里随机放一个高低不一的圆顶，取周围九格里最高的那个。
 * 格子横向更宽，凸点就像压扁的纤维团；reach 是圆顶半径（以格子为单位）。
 */
function bumpField(cw, ch, salt, reach) {
  const nx = Math.ceil(PAGE_W / cw) + 2, ny = Math.ceil(PAGE_H / ch) + 2;
  const fx = new Float32Array(nx * ny), fy = new Float32Array(nx * ny), amp = new Float32Array(nx * ny);
  for (let j = 0, k = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++, k++) {
      fx[k] = (i - 1 + hash1d(k * 3 + 1, salt)) * cw;
      fy[k] = (j - 1 + hash1d(k * 3 + 2, salt)) * ch;
      amp[k] = 0.4 + 0.6 * hash1d(k * 3 + 3, salt);
    }
  }
  const out = new Float32Array(PAGE_W * PAGE_H);
  const r2 = reach * reach;
  for (let y = 0, o = 0; y < PAGE_H; y++) {
    const cj = Math.floor((y + 0.5) / ch) + 1;
    for (let x = 0; x < PAGE_W; x++, o++) {
      const ci = Math.floor((x + 0.5) / cw) + 1;
      let best = 0;
      for (let jj = cj - 1; jj <= cj + 1; jj++) {
        if (jj < 0 || jj >= ny) continue;
        for (let ii = ci - 1; ii <= ci + 1; ii++) {
          if (ii < 0 || ii >= nx) continue;
          const k = jj * nx + ii;
          const ex = (x + 0.5 - fx[k]) / cw, ey = (y + 0.5 - fy[k]) / ch;
          const q = 1 - (ex * ex + ey * ey) / r2;
          if (q > 0) {
            const v = amp[k] * q * q;
            if (v > best) best = v;
          }
        }
      }
      out[o] = best;
    }
  }
  return out;
}

/** 按名次拉平成 [0, 1] 均匀分布：纸齿高度 h 以上的纸面恰好占 1 - h。 */
function rankEqualize(raw) {
  let lo = Infinity, hi = -Infinity;
  for (const v of raw) { if (v < lo) lo = v; if (v > hi) hi = v; }
  const NB = 2048, sc = NB / (hi - lo || 1);
  const cum = new Float64Array(NB + 1);
  for (const v of raw) cum[Math.min(NB - 1, Math.floor((v - lo) * sc)) + 1]++;
  for (let k = 1; k <= NB; k++) cum[k] += cum[k - 1];
  const out = new Float32Array(raw.length), n = raw.length;
  for (let i = 0; i < n; i++) {
    const f = (raw[i] - lo) * sc, b = Math.min(NB - 1, Math.floor(f));
    out[i] = (cum[b] + (cum[b + 1] - cum[b]) * (f - b)) / n;
  }
  return out;
}

let PAGE = null;
/**
 * 整页纸的四张图，按纸面坐标算一次后缓存：
 * tooth 纸齿高度（1 = 凸起，均匀分布），mottle 纸面大块斑驳，bloom 水彩花状回渗，clump 颜料颗粒团。
 */
export function pageMaps() {
  if (PAGE) return PAGE;
  const fine = bumpField(2.3, 1.6, 11, 1.05), coarse = bumpField(5.8, 3.9, 23, 0.95);
  const raw = new Float32Array(PAGE_W * PAGE_H);
  for (let y = 0, i = 0; y < PAGE_H; y++) {
    for (let x = 0; x < PAGE_W; x++, i++) raw[i] = 0.58 * fine[i] + 0.42 * coarse[i] + 0.12 * vn(x / 9.5 + 17.3, y / 7 + 5.1);
  }
  PAGE = {
    tooth: rankEqualize(raw),
    mottle: bumpField(150, 104, 37, 1.25),
    bloom: bumpField(70, 56, 41, 1.15),
    clump: bumpField(3.4, 3.4, 53, 0.8),
  };
  return PAGE;
}

/**
 * 蜡粘纸：纸齿高度均匀分布，压力 a 乘上咬纸度 bite 就是够得着的那份纸面（最高的那一截凸点），
 * 交界留一道 0.1 宽的软肩。返回覆盖度 [0, 1]。
 */
export function waxCoverage(a, tooth, bite) {
  const reach = bite * a;
  if (reach <= 0) return 0;
  const c = (tooth - 1 + reach) * 10 + 0.5;
  return c <= 0 ? 0 : c >= 1 ? 1 : c;
}

// ───────────────────────── 页面上的画（纸面坐标，1280 × 720） ─────────────────────────
function rounder(pts, iters, closed) {
  let p = pts;
  for (let k = 0; k < iters; k++) {
    const out = closed ? [] : [p[0]];
    const n = closed ? p.length : p.length - 1;
    for (let i = 0; i < n; i++) {
      const a = p[i], b = p[(i + 1) % p.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25], [a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    if (!closed) out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}
const loop = (pts) => [...pts, pts[0]];
/** 手画圈：转一圈多一点，半径边画边略微放大，收笔不回到起点；边上有几处鼓包。 */
function wobblyRing(cx, cy, rx, ry, key, turns = 1.07, n = 44) {
  const a0 = hash1d(3, key) * Math.PI * 2, lump = hash1d(4, key) * 50;
  const out = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n, a = a0 + u * Math.PI * 2 * turns;
    const k = (0.97 + 0.055 * u) * (1 + 0.07 * (vn(u * 3.4 + lump, 7.7) - 0.5));
    out.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return out;
}
function oval(cx, cy, rx, ry, n = 28) {
  return Array.from({ length: n }, (_, i) => [cx + Math.cos((i / n) * Math.PI * 2) * rx, cy + Math.sin((i / n) * Math.PI * 2) * ry]);
}
const scallop = (x0, y0, w, humps) => Array.from({ length: humps * 6 + 1 }, (_, i) => {
  const u = i / (humps * 6);
  return [x0 + u * w, y0 - Math.abs(Math.sin(u * humps * Math.PI)) * 7];
});

/** 北、冥两个字的笔画骨架（100 × 100 格内），按标准笔顺。 */
export const TITLE_GLYPHS = Object.freeze({
  北: [
    [[36, 10], [35, 48], [34, 84]],
    [[14, 41], [34, 40]],
    [[10, 85], [36, 68]],
    [[84, 27], [62, 42]],
    [[62, 8], [62, 70], [64, 84], [74, 88], [92, 88], [94, 76]],
  ],
  冥: [
    [[14, 14], [20, 25]],
    [[12, 28], [88, 26], [84, 36]],
    [[28, 36], [28, 60]],
    [[28, 36], [72, 36], [72, 60]],
    [[28, 48], [72, 48]],
    [[28, 60], [72, 60]],
    [[48, 64], [54, 70]],
    [[10, 75], [90, 73]],
    [[38, 79], [22, 96]],
    [[62, 80], [78, 94]],
  ],
});
const TITLE_PLACE = Object.freeze([['北', 64, 40, 112], ['冥', 190, 40, 112]]);

let SCENE = null;
/** 整页画的几何，建一次。 */
export function scene() {
  if (SCENE) return SCENE;
  // 船和渔人画得比真实比例大（孩子的透视：人比船舱门大），整组放大后坐在水平线上。
  const boatK = 1.2, figK = 1.3;
  const onBoat = ([x, y]) => [568 + (x - 568) * boatK, 336 + (y - 336) * boatK];
  const onFisher = ([x, y]) => onBoat([642 + (x - 642) * figK, 314 + (y - 314) * figK]);
  const B = (pts) => pts.map(onBoat);
  const F = (pts) => pts.map(onFisher);
  const hull = B(rounder([[420, 312], [560, 316], [716, 308], [700, 334], [668, 368], [560, 376], [476, 372], [446, 344]], 2, true));
  const kunBody = rounder([[276, 556], [350, 506], [470, 470], [610, 452], [760, 452], [880, 470], [968, 500], [1012, 536],
    [1004, 574], [950, 606], [840, 630], [690, 642], [540, 636], [400, 612], [300, 584]], 2, true);
  const kunTail = rounder([[296, 560], [214, 486], [234, 552], [196, 640], [296, 588]], 1, true);
  const kunFin = rounder([[590, 458], [640, 404], [700, 410], [722, 456]], 1, true);
  const kunFlipper = rounder([[790, 604], [760, 668], [848, 626]], 1, true);
  const coat = F(rounder([[622, 282], [662, 282], [670, 314], [614, 314]], 1, true));
  const sail = B(rounder([[508, 184], [588, 298], [508, 300]], 1, true));
  const fk = boatK * figK;
  const [hx, hy] = onFisher([642, 262]);
  const at = (x, y) => onFisher([x, y]);
  const horizon = Array.from({ length: 33 }, (_, i) => [i * 40, 334 + 3 * Math.sin(i * 1.1)]);
  const swell = Array.from({ length: 62 }, (_, i) => [30 + i * 20, 390 + 5 * Math.sin(i * 1.15)]);
  const marks = [[86, 474], [1130, 466], [1196, 566], [84, 650], [420, 704], [1150, 696]].map(([x, y]) => scallop(x, y, 66, 3));
  const sun = { cx: 1120, cy: 118, r: 56 };
  const rays = Array.from({ length: 11 }, (_, i) => {
    const a = (i / 11) * Math.PI * 2 + 0.2;
    return [[sun.cx + Math.cos(a) * 72, sun.cy + Math.sin(a) * 72], [sun.cx + Math.cos(a) * 98, sun.cy + Math.sin(a) * 98]];
  });
  const cloud = Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * Math.PI * 2;
    const k = 1 + 0.16 * Math.abs(Math.sin(a * 3.5));
    return [772 + Math.cos(a) * 74 * k, 104 + Math.sin(a) * 24 * k];
  });
  const gull = (x, y) => rounder([[x - 17, y + 1], [x - 8, y - 8], [x, y], [x + 8, y - 8], [x + 17, y + 1]], 1, false);
  const title = [];
  for (const [ch, ox, oy, size] of TITLE_PLACE) {
    for (const stroke of TITLE_GLYPHS[ch]) title.push({ ch, pts: stroke.map(([x, y]) => [ox + (x * size) / 100, oy + (y * size) / 100]) });
  }
  SCENE = Object.freeze({
    hull,
    mast: B([[500, 312], [499, 250], [501, 178]]),
    sail,
    flag: B([[500, 178], [530, 186], [500, 196]]),
    portholes: B([[540, 343], [598, 341]]),
    head: { cx: hx, cy: hy, r: 20 * fk },
    face: {
      k: fk,
      eyes: [at(635, 262), at(650, 262)],
      smile: F([[636, 270], [642, 274], [648, 270]]),
      mouth: at(642, 273),
      cheeks: [at(630, 270), at(655, 270)],
    },
    coat,
    hatDome: F([[624, 250], [630, 238], [642, 233], [654, 238], [660, 250]]),
    brim: F([[616, 251], [668, 249]]),
    arm: F([[660, 292], [684, 282]]),
    rod: [at(682, 284), [790, 222], [858, 188]],
    fishLine: [[858, 188], [856, 340], [848, 478], [853, 487], [846, 491]],
    kunBody,
    kunTail,
    kunFin,
    kunFlipper,
    kunEye: { cx: 900, cy: 516, r: 17 },
    kunMouth: [[944, 566], [972, 575], [1000, 566]],
    kunGill: [[842, 486], [826, 540], [842, 598]],
    kunStripes: [[[480, 478], [466, 540], [480, 612]], [[590, 462], [576, 540], [590, 628]], [[700, 458], [686, 540], [700, 632]]],
    bubbles: [[1040, 466, 10], [1060, 430, 7], [1052, 400, 9], [1072, 368, 6]],
    horizon,
    swell,
    marks,
    sun,
    rays,
    cloud,
    gulls: [gull(884, 142), gull(936, 112), gull(992, 150)],
    title,
  });
  return SCENE;
}

// ───────────────────────── 画笔：把纸面上的线和面画进「颜色 + 压力」层 ─────────────────────────
function makeLayer(n) {
  return { r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a: new Float32Array(n) };
}
function clearLayer(L) {
  L.r.fill(0); L.g.fill(0); L.b.fill(0); L.a.fill(0);
}
/** 预乘的「新压在上」叠加：多一层蜡，压力与颜色按 d 混进去。 */
function lay(L, i, c, d) {
  const k = 1 - d;
  L.r[i] = L.r[i] * k + c[0] * d;
  L.g[i] = L.g[i] * k + c[1] * d;
  L.b[i] = L.b[i] * k + c[2] * d;
  L.a[i] = L.a[i] * k + d;
}

function makeBuffers(W, H) {
  const n = W * H;
  const lw = Math.ceil(W / 4), lh = Math.ceil(H / 4);
  return {
    W, H, n, lw, lh,
    under: makeLayer(n),
    over: makeLayer(n),
    wash: new Float32Array(n),
    knock: new Uint8Array(n),
    depth: new Float32Array(n).fill(-1e9), // 一笔之内取最深（离中线最近），整笔画完再上纸
    rel: new Float32Array(n).fill(-1e9),
    side: new Float32Array(n),
    low: new Float32Array(lw * lh),
    lowTmp: new Float32Array(lw * lh),
    out: new Uint8ClampedArray(n * 4),
    colX: new Float64Array(W),
    rowY: new Float64Array(H),
  };
}

function makePen(B, st) {
  const cam = st.camera;
  const S = (cam.s * B.W) / PAGE_W;
  const res = B.W / PAGE_W;
  return {
    B, W: B.W, H: B.H, S, cam,
    wk: res * Math.sqrt(cam.s), // 线宽：每帧是重新画的一张，推近时只按平方根变粗
    step: st.boilStep,
    bu: st.boil, // 无量纲沸腾幅度
    bpx: st.boil * res, // 屏幕像素沸腾幅度
    toX: (x) => (x - cam.cx) * S + B.W / 2,
    toY: (y) => (y - cam.cy) * S + B.H / 2,
  };
}

/** 胶囊（粗线段）的逐行横向范围：只扫离中线 hw 以内的像素。 */
function capsuleRows(W, H, ax, ay, bx, by, hw, visit) {
  const pad = hw + 1;
  let y0 = Math.floor(Math.min(ay, by) - pad), y1 = Math.ceil(Math.max(ay, by) + pad);
  if (y0 < 0) y0 = 0;
  if (y1 > H - 1) y1 = H - 1;
  const bx0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad)), bx1 = Math.min(W - 1, Math.ceil(Math.max(ax, bx) + pad));
  if (y0 > y1 || bx0 > bx1) return;
  const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
  const inv = len > 1e-9 ? 1 / (len * len) : 0, lenInv = len > 1e-9 ? 1 / len : 0;
  const ext = Math.abs(dy) > 1e-6 ? (hw * len) / Math.abs(dy) + 1.5 : Infinity;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5 - ay;
    let x0 = bx0, x1 = bx1;
    if (ext !== Infinity) {
      const xc = ax + (py * dx) / dy;
      x0 = Math.max(bx0, Math.floor(xc - ext));
      x1 = Math.min(bx1, Math.ceil(xc + ext));
    }
    for (let x = x0, i = y * W + x0; x <= x1; x++, i++) {
      const px = x + 0.5 - ax;
      let u = (px * dx + py * dy) * inv;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ex = px - u * dx, ey = py - u * dy;
      const m = hw - Math.sqrt(ex * ex + ey * ey);
      if (m > -0.5) visit(i, m, x, y, (px * dy - py * dx) * lenInv);
    }
  }
}

/** 单段涂色：来回排线里的一趟，直接上层（交叠处自然更重）；芯比边实。 */
function strokeSegment(pen, L, ax, ay, bx, by, hw, col, p) {
  capsuleRows(pen.W, pen.H, ax, ay, bx, by, hw, (i, m) => {
    const aa = m >= 0.5 ? 1 : m + 0.5;
    const r = 1 - (m > 0 ? m : 0) / hw;
    const d = p * aa * (0.6 + 0.3 * (1 - r * r));
    if (d > 0) lay(L, i, col, d > 1 ? 1 : d);
  });
}

/** 把折线每段细分成不超过 step 的小段，记下累计长度。 */
function walkEven(sp, step) {
  const xs = [sp[0][0]], ys = [sp[0][1]], ss = [0];
  for (let i = 1; i < sp.length; i++) {
    const [ax, ay] = sp[i - 1], [bx, by] = sp[i];
    const d = Math.hypot(bx - ax, by - ay);
    if (d < 1e-6) continue;
    const parts = Math.ceil(d / step), base = ss[ss.length - 1];
    for (let j = 1; j <= parts; j++) {
      const u = j / parts;
      xs.push(ax + (bx - ax) * u); ys.push(ay + (by - ay) * u); ss.push(base + d * u);
    }
  }
  return { xs, ys, ss, n: xs.length, total: ss[ss.length - 1] };
}

/**
 * 蜡笔线：沿长度画入；整条线被一张锚在纸上的慢变位移场推着走（手不稳），每个沸腾步换一张细位移场再整体挪一点（重描）；
 * 两头起笔收笔变细，芯更实，横截面上有一道蜡面磨出的浅沟、一道压出的深棱。
 * 选项：tint 颜色, wid 整页线宽, press 压力, key 随机种, done 画到几成, shake 沸腾倍数, fade 收尖比例, threads 0 去掉沟棱, ring 闭合, drift 手抖倍数
 */
function crayonLine(pen, L, pts, o) {
  const done = o.done ?? 1;
  if (done <= 0 || pts.length < 2) return;
  const { B, W, H } = pen;
  const key = o.key ?? 1;
  const shake = pen.bpx * (o.shake ?? 1);
  const wid = (o.wid ?? 6) * pen.wk;
  const press = o.press ?? 0.85;
  const handAmp = 1.5 * (o.drift ?? 1) * pen.wk;
  const kx = key * 1.731, ky = key * 2.377, st = pen.step;
  // 页面坐标上加位移，再换到屏幕
  const moved = pts.map(([X, Y]) => {
    let dx = handAmp * (vn(X / 64 + kx, Y / 64 + 3.3) - 0.5) * 2;
    let dy = handAmp * (vn(X / 64 + 41.2, Y / 64 + ky) - 0.5) * 2;
    if (shake > 0) {
      dx += shake * (0.9 * (vn(X / 36 + st * 13.7, Y / 36 + kx) - 0.5) * 2 + 0.55 * (hash1d(st * 2 + 1, key) - 0.5) * 2);
      dy += shake * (0.9 * (vn(X / 36 + ky, Y / 36 + st * 9.1) - 0.5) * 2 + 0.55 * (hash1d(st * 2 + 2, key) - 0.5) * 2);
    }
    return [pen.toX(X) + dx, pen.toY(Y) + dy];
  });
  const R = walkEven(moved, Math.max(0.7, wid * 0.28));
  if (R.n < 2) return;
  const reachS = R.total * done;
  const fadeLen = Math.max(1e-3, Math.min(R.total * (o.fade ?? 0.2), 24 * pen.wk));
  const pressWave = 31 * pen.wk;
  const P = [];
  for (let i = 0; i < R.n && R.ss[i] <= reachS; i++) {
    const s = R.ss[i];
    const e = o.ring ? 1 : Math.min(Math.sin(Math.PI * 0.5 * clamp01(s / fadeLen)), Math.sin(Math.PI * 0.5 * clamp01((Math.min(reachS, R.total) - s) / fadeLen)));
    P.push([R.xs[i], R.ys[i], 0.5 * wid * (0.5 + 0.5 * e) * (1 + 0.12 * (vn(s / pressWave, key * 5.1) - 0.5) * 2)]);
  }
  if (P.length < 2) return;
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let i = 1; i < P.length; i++) {
    const [ax, ay, ha] = P[i - 1], [bx, by, hb] = P[i];
    const hw = (ha + hb) * 0.5;
    capsuleRows(W, H, ax, ay, bx, by, hw, (j, m, x, y, lat) => {
      if (m > B.depth[j]) { B.depth[j] = m; B.rel[j] = m / hw; B.side[j] = lat / hw; }
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    });
  }
  const grooves = (o.threads ?? 2) > 0;
  const g1 = (hash1d(11, key) - 0.5) * 1.1, g2 = (hash1d(12, key) - 0.5) * 1.1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0, j = y * W + x0; x <= x1; x++, j++) {
      const m = B.depth[j];
      if (m > -0.5) {
        const aa = m >= 0.5 ? 1 : m + 0.5;
        const r = 1 - clamp01(B.rel[j]);
        let body = 0.6 + 0.34 * (1 - r * r);
        if (grooves) {
          const v = B.side[j];
          body *= 1 - 0.32 * Math.exp(-(((v - g1) / 0.13) ** 2)) + 0.16 * Math.exp(-(((v - g2) / 0.1) ** 2));
        }
        const d = press * aa * body;
        if (d > 0) lay(L, j, o.tint, d > 1 ? 1 : d);
      }
      B.depth[j] = -1e9;
    }
  }
}

/** 一条扫描线 y 与多边形的交点，两两成段（偶奇规则），按 x 排好。 */
function polySpans(poly, y) {
  const xs = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
  }
  xs.sort((m, n) => m - n);
  const spans = [];
  for (let i = 0; i + 1 < xs.length; i += 2) spans.push([xs[i], xs[i + 1]]);
  return spans;
}

/**
 * 一层排线：转到排线方向，一行一行求出在形状里的段；上下两行的段有重叠就接成同一笔来回走，
 * 一行里分成几段时各段各跟各的笔。每头随机出界或差一点没涂到，远端略往下斜。
 */
function hatchLayer(pen, poly, layer, o, jit, out) {
  const key = layer.key;
  const slope = layer.slope + (jit > 0 ? (hash1d(pen.step * 23 + 5, key) - 0.5) * 0.05 * jit : 0);
  const spacing = (o.spacing ?? 9.5) * pen.wk, overrun = (o.overrun ?? 6) * pen.wk;
  const cs = Math.cos(slope), sn = Math.sin(slope);
  const rp = poly.map(([X, Y]) => {
    const x = pen.toX(X), y = pen.toY(Y);
    return [x * cs + y * sn, -x * sn + y * cs];
  });
  let v0 = Infinity, v1 = -Infinity;
  for (const q of rp) { if (q[1] < v0) v0 = q[1]; if (q[1] > v1) v1 = q[1]; }
  if (!(v1 - v0 > 0.5)) return;
  const toScreen = (u, v) => [u * cs - v * sn, u * sn + v * cs];
  let pens = [];
  let row = 0;
  for (let v = v0 + spacing * (0.2 + 0.5 * hash1d(1, key)); v < v1; row++, v += spacing * (0.75 + 0.5 * hash1d(row * 7 + 3, key))) {
    const spans = polySpans(rp, v);
    const next = [];
    for (const [a, b] of spans) {
      let pn = pens.find((q) => !q.used && q.a < b && q.b > a);
      if (!pn) { pn = { pts: [], flip: hash1d(row * 13 + 9, key) < 0.5 }; out.push({ pts: pn.pts, press: layer.press, key }); }
      pn.used = true;
      const vj = jit > 0 ? (hash1d(row * 31 + pen.step * 5, key) - 0.5) * spacing * 0.25 * jit : 0;
      const ea = overrun * (1.3 * hash1d(row * 5 + 1, key) - 0.3), eb = overrun * (1.3 * hash1d(row * 5 + 2, key) - 0.3);
      const lean = (hash1d(row * 3 + 2, key) - 0.5) * spacing * 0.5;
      const L0 = toScreen(a - ea, v + vj), R0 = toScreen(b + eb, v + vj + lean);
      if (pn.flip) pn.pts.push(R0, L0); else pn.pts.push(L0, R0);
      pn.flip = !pn.flip;
      next.push({ pts: pn.pts, flip: pn.flip, a, b, used: false });
    }
    pens = next;
  }
}

/**
 * 蜡笔涂色：先一层主排线，要的话再一层交叉排线；两层共用一份长度，按 done 一行一行涂上去（先涂完主层再交叉）。
 * 选项：tint, press, slope 排线角, spacing 行距, wid 笔宽, overrun 出界, key, done, shake 行抖动倍数（背景为 0）, second 加一层交叉排线, secondSlope, secondPress
 */
function crayonFill(pen, L, poly, o) {
  const done = o.done ?? 1;
  if (done <= 0 || poly.length < 3) return;
  const key = o.key ?? 1, press = o.press ?? 0.8, slope = o.slope ?? 0.6;
  const jit = pen.bu * (o.shake ?? 0);
  const hw = (o.wid ?? 10.5) * pen.wk * 0.5;
  const layers = [{ slope, press, key }];
  if (o.second) layers.push({ slope: slope + (o.secondSlope ?? 1.2), press: press * (o.secondPress ?? 0.65), key: key + 97 });
  const strokes = [];
  for (const layer of layers) hatchLayer(pen, poly, layer, o, jit, strokes);
  let total = 0;
  for (const s of strokes) for (let i = 1; i < s.pts.length; i++) total += Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]);
  let budget = total * done, seg = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.pts.length && budget > 0; i++, seg++) {
      const [ax, ay] = s.pts[i - 1];
      let [bx, by] = s.pts[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len > budget) { const u = budget / len; bx = ax + (bx - ax) * u; by = ay + (by - ay) * u; }
      budget -= len;
      strokeSegment(pen, L, ax, ay, bx, by, hw, o.tint, s.press * (0.66 + 0.5 * hash1d(seg * 7 + 3, s.key)));
    }
    if (budget <= 0) break;
  }
}

/** 小块圆涂（腮红、眼珠）：从外往里转圈涂成一个实心点。 */
function blot(pen, L, cx, cy, r, col, o = {}) {
  const key = o.key ?? 5, sq = o.squash ?? 1;
  const wid = o.wid ?? Math.max(2.2, r * 0.8);
  const turns = Math.max(1.2, r / (wid * 0.55));
  const n = Math.ceil(turns * 18), a0 = hash1d(9, key) * Math.PI * 2, r0 = Math.max(0, r - wid * 0.45);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n, a = a0 + u * turns * Math.PI * 2;
    pts.push([cx + Math.cos(a) * r0 * (1 - u), cy + Math.sin(a) * r0 * (1 - u) * sq]);
  }
  crayonLine(pen, L, pts, { tint: col, wid, press: o.press ?? 0.8, key, done: o.done ?? 1, shake: o.shake ?? 1, drift: 0.25, fade: 0.06, threads: 0 });
}

/** 留白：人物先画、背景绕着涂，轮廓内回到白纸并不吃水彩。 */
function knockOut(pen, poly) {
  const { W, H, B } = pen;
  const sp = poly.map(([x, y]) => [pen.toX(x), pen.toY(y)]);
  let y0 = Infinity, y1 = -Infinity;
  for (const q of sp) { if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
    for (const [a, b] of polySpans(sp, y + 0.5)) {
      for (let x = Math.max(0, Math.ceil(a - 0.5)); x <= Math.min(W - 1, Math.floor(b - 0.5)); x++) B.knock[y * W + x] = 1;
    }
  }
}

function drawUnder(pen, L, st, ink) {
  const S = scene(), d = st.draw;
  // 白蜡鲲：第一帧起就在纸上，几乎看不见，等水彩来揭开。身子排线留出行缝让水彩渗进去显出涂抹方向，
  // 轮廓、条纹、鳃和嘴用满压力，水彩一过就是干净的白线。
  const white = C.white;
  for (const [poly, seed, ang] of [[S.kunBody, 201, 0.16], [S.kunTail, 211, 0.9], [S.kunFin, 221, 1.1], [S.kunFlipper, 231, -0.6]]) {
    crayonFill(pen, L, poly, { tint: white, press: 0.74, slope: ang, spacing: 11, wid: 9, overrun: 5, key: seed, second: true, secondSlope: 1.25, secondPress: 0.6 });
  }
  for (const [pts, seed, w] of [[loop(S.kunBody), 241, 9], [loop(S.kunTail), 243, 8], [loop(S.kunFin), 245, 7], [loop(S.kunFlipper), 247, 7],
    [S.kunMouth, 249, 6], [S.kunGill, 251, 6], ...S.kunStripes.map((s, k) => [s, 253 + k, 6])]) {
    crayonLine(pen, L, pts, { tint: white, wid: w, press: 1, key: seed, shake: 0.35, ring: pts.length > 6 && pts[0] === pts[pts.length - 1] });
  }
  const e = S.kunEye;
  crayonLine(pen, L, wobblyRing(e.cx, e.cy, e.r, e.r, 261), { tint: white, wid: 6, press: 1, key: 261, shake: 0.35, ring: true });
  S.bubbles.forEach(([x, y, r], k) => crayonLine(pen, L, wobblyRing(x, y, r, r, 271 + k), { tint: white, wid: 4.5, press: 1, key: 271 + k, shake: 0.35, ring: true }));

  // 海面：先画好的船身在留白里，海线绕着船画过去。
  crayonLine(pen, L, S.horizon, { tint: C.teal, wid: 5.5, press: 0.9, key: 301, shake: 0.6, done: seq(d.seaLine, 3, 0) });
  crayonLine(pen, L, S.swell, { tint: C.teal, wid: 4.5, press: 0.8, key: 303, shake: 0.6, done: seq(d.seaLine, 3, 1) });
  S.marks.forEach((m, k) => crayonLine(pen, L, m, { tint: C.teal, wid: 4.5, press: 0.85, key: 311 + k, shake: 0.6, done: seq(seq(d.seaLine, 3, 2), S.marks.length, k) }));

  // 太阳：先圈、再涂、再画光芒、最后画脸。
  const sun = S.sun;
  crayonLine(pen, L, wobblyRing(sun.cx, sun.cy, sun.r, sun.r, 401), { tint: C.orange, wid: 6.5, press: 0.95, key: 401, shake: 0.6, done: seq(d.sun, 4, 0), ring: true });
  crayonFill(pen, L, oval(sun.cx, sun.cy, sun.r, sun.r, 32), { tint: C.sun, press: 0.95, slope: 0.7, key: 403, done: seq(d.sun, 4, 1) });
  S.rays.forEach((ray, k) => crayonLine(pen, L, ray, { tint: C.orange, wid: 5, press: 0.9, key: 411 + k, shake: 0.6, done: seq(seq(d.sun, 4, 2), S.rays.length, k) }));
  const face = seq(d.sun, 4, 3);
  crayonLine(pen, L, rounder([[1096, 112], [1103, 104], [1110, 112]], 1, false), { tint: ink, wid: 3.6, press: 0.95, key: 431, shake: 0.6, done: seq(face, 3, 0) });
  crayonLine(pen, L, rounder([[1130, 112], [1137, 104], [1144, 112]], 1, false), { tint: ink, wid: 3.6, press: 0.95, key: 433, shake: 0.6, done: seq(face, 3, 1) });
  crayonLine(pen, L, rounder([[1102, 132], [1120, 144], [1138, 132]], 1, false), { tint: ink, wid: 3.8, press: 0.95, key: 435, shake: 0.6, done: seq(face, 3, 2) });

  // 云与海鸥：天空大片留白。
  crayonLine(pen, L, S.cloud, { tint: C.sky, wid: 5, press: 0.85, key: 451, shake: 0.6, done: seq(d.gulls, 2, 0), ring: true });
  S.gulls.forEach((g, k) => crayonLine(pen, L, g, { tint: ink, wid: 4.2, press: 0.9, key: 461 + k, shake: 0.6, done: seq(seq(d.gulls, 2, 1), 3, k) }));
}

function drawOver(pen, L, st, ink) {
  const S = scene(), d = st.draw;
  // 船：重轮廓先画，船身珊瑚红来回涂，帆用沙色轻涂。
  const boat = d.boatLine;
  crayonLine(pen, L, loop(S.hull), { tint: ink, wid: 7.5, press: 0.95, key: 501, done: seq(boat, 5, 0), ring: true });
  crayonLine(pen, L, S.mast, { tint: C.brown, wid: 6, press: 0.95, key: 503, done: seq(boat, 5, 1) });
  crayonLine(pen, L, loop(S.sail), { tint: ink, wid: 6, press: 0.9, key: 505, done: seq(boat, 5, 2), ring: true });
  crayonLine(pen, L, S.flag, { tint: C.coral, wid: 5, press: 0.95, key: 507, done: seq(boat, 5, 3) });
  S.portholes.forEach(([x, y], k) => crayonLine(pen, L, wobblyRing(x, y, 9, 9, 511 + k), { tint: ink, wid: 4, press: 0.9, key: 511 + k, done: seq(seq(boat, 5, 4), 2, k), ring: true }));
  crayonFill(pen, L, S.hull, { tint: C.coral, press: 0.95, slope: -0.32, key: 521, shake: 0.6, done: d.hullColour });
  crayonFill(pen, L, S.sail, { tint: C.sand, press: 0.75, slope: 1.05, spacing: 10.5, key: 523, done: d.sailColour });

  // 渔人：圆头、管状身子，雨衣涂上就是穿上。
  const f = d.fisherLine, h = S.head, fc = S.face;
  crayonLine(pen, L, wobblyRing(h.cx, h.cy, h.r, h.r, 531), { tint: ink, wid: 5.5, press: 0.95, key: 531, done: seq(f, 4, 0), ring: true });
  crayonLine(pen, L, loop(S.coat), { tint: ink, wid: 5.5, press: 0.95, key: 533, done: seq(f, 4, 1), ring: true });
  crayonLine(pen, L, S.hatDome, { tint: C.brown, wid: 6, press: 0.95, key: 535, done: seq(f, 4, 2) });
  crayonLine(pen, L, S.brim, { tint: C.brown, wid: 6, press: 0.95, key: 537, done: seq(f, 4, 2) });
  crayonLine(pen, L, S.arm, { tint: ink, wid: 5, press: 0.95, key: 539, done: seq(f, 4, 3) });
  crayonFill(pen, L, oval(h.cx, h.cy, h.r - 2, h.r - 2, 20), { tint: C.peach, press: 0.55, slope: 0.4, spacing: 7, wid: 8, key: 541, shake: 0.6, done: seq(f, 4, 3) });
  crayonFill(pen, L, S.coat, { tint: C.sun, press: 0.95, slope: 1.15, spacing: 8, wid: 9.5, key: 543, shake: 0.6, done: d.coatColour });
  if (f >= 1) {
    if (st.surprised) {
      fc.eyes.forEach(([x, y], k) => crayonLine(pen, L, wobblyRing(x, y - 1, 3.6 * fc.k, 3.6 * fc.k, 551 + k * 2), { tint: ink, wid: 3.2, press: 1, key: 551 + k * 2, ring: true }));
      crayonLine(pen, L, wobblyRing(fc.mouth[0], fc.mouth[1], 4 * fc.k, 4.6 * fc.k, 555), { tint: ink, wid: 3.2, press: 1, key: 555, ring: true });
    } else {
      fc.eyes.forEach(([x, y], k) => blot(pen, L, x, y, 2.4 * fc.k, ink, { key: 551 + k * 2, press: 1 }));
      crayonLine(pen, L, fc.smile, { tint: ink, wid: 3.2, press: 0.95, key: 555 });
    }
  }
  if (d.blush > 0) {
    fc.cheeks.forEach(([x, y], k) => blot(pen, L, x, y, 5 * fc.k, C.pink, { key: 557 + k * 2, press: 0.85, spacing: 4.5, wid: 6, done: d.blush }));
  }

  // 钓竿与钓线：线垂进海里，正落在鲲眼上方。
  crayonLine(pen, L, S.rod, { tint: C.brown, wid: 4.5, press: 0.95, key: 561, done: seq(d.rod, 2, 0) });
  crayonLine(pen, L, S.fishLine, { tint: ink, wid: 2.6, press: 0.9, key: 563, fade: 0.05, threads: 0, done: seq(d.rod, 2, 1) });

  // 鲲眼：先画闭着的眼皮，一拍二换一张就睁开（替换，不中间插值）。
  const e = S.kunEye;
  if (st.eyeOpen) {
    blot(pen, L, e.cx + 2, e.cy + 2, 8.5, ink, { key: 571, press: 1, spacing: 3, wid: 5 });
    blot(pen, L, e.cx - 2, e.cy - 3, 3, C.white, { key: 573, press: 1, spacing: 2, wid: 3.5 });
  } else if (d.eyeLid > 0) {
    crayonLine(pen, L, rounder([[e.cx - 15, e.cy - 3], [e.cx, e.cy + 7], [e.cx + 15, e.cy - 3]], 2, false), { tint: ink, wid: 4.2, press: 0.95, key: 575, done: d.eyeLid });
  }

  // 标题：北冥两个字按笔顺一笔一笔写，蜡笔骨架，不用字体。
  const n = S.title.length;
  S.title.forEach((stroke, k) => {
    crayonLine(pen, L, stroke.pts, { tint: ink, wid: 13, press: 1, key: 601 + k, shake: 0.8, drift: 1.5, fade: 0.18, done: seq(d.title, n, k) });
  });
}

/** 三道水彩画进密度缓冲（屏幕像素），每道从左往右扫，湿的笔头更深。 */
function paintWash(pen, st, D) {
  const { W, H, S } = pen;
  const cam = pen.cam;
  WASH_BANDS.forEach((band, k) => {
    const w = st.wash[k];
    if (w.u <= 0) return;
    const head = w.head, rad = band.hh * 0.42, seed = band.seed;
    const xs1 = Math.min(W - 1, Math.ceil(pen.toX(head)));
    for (let x = Math.max(0, Math.floor(pen.toX(-60))); x <= xs1; x++) {
      const wx = (x + 0.5 - W / 2) / S + cam.cx;
      if (wx > head) break;
      let top = band.yc - band.hh / 2 + 2.6 * sway(seed, wx / 24) + 4.5 * sway(seed + 5, wx / 150);
      let bot = band.yc + band.hh / 2 + 2.6 * sway(seed + 9, wx / 22) + 4.5 * sway(seed + 13, wx / 140);
      if (k === 0) top = 337 + 1.6 * sway(seed, wx / 20); // 第一道贴着水平线
      const dx = head - wx;
      if (dx < rad) {
        const sh = Math.sqrt(1 - (1 - dx / rad) ** 2);
        const mid = (top + bot) / 2;
        top = mid - (mid - top) * sh;
        bot = mid + (bot - mid) * sh;
      }
      const wet = w.wet ? 0.3 * Math.exp(-dx / 34) : 0;
      const ys0 = pen.toY(top), ys1 = pen.toY(bot);
      for (let y = Math.max(0, Math.floor(ys0)); y <= Math.min(H - 1, Math.ceil(ys1)); y++) {
        const cov = clamp01(y + 1 - ys0) * clamp01(ys1 - y);
        if (cov <= 0) continue;
        const wy = (y + 0.5 - H / 2) / S + cam.cy;
        const streak = 0.09 * smoothstep(0.6, 0.82, vn(wy / 2.4, seed * 3.1)) + 0.03 * vn(wy / 8.5 + 40, seed);
        const dd = 0.72 * (1 - streak) * (1 + wet) * cov;
        const i = y * W + x;
        D[i] = 1 - (1 - D[i]) * (1 - (dd > 1 ? 1 : dd));
      }
    }
  });
}

/** 水彩密度的低分辨率模糊（边缘积色用）。 */
function blurWash(B) {
  const { W, H, lw, lh, low, lowTmp, wash } = B;
  low.fill(0);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) low[(y >> 2) * lw + (x >> 2)] += wash[y * W + x] / 16;
  const pass = (src, dst, horiz) => {
    const R = 2;
    for (let y = 0; y < lh; y++) {
      for (let x = 0; x < lw; x++) {
        let s = 0, c = 0;
        for (let k = -R; k <= R; k++) {
          const xx = horiz ? x + k : x, yy = horiz ? y : y + k;
          if (xx < 0 || yy < 0 || xx >= lw || yy >= lh) continue;
          s += src[yy * lw + xx]; c++;
        }
        dst[y * lw + x] = s / c;
      }
    }
  };
  pass(low, lowTmp, true); pass(lowTmp, low, false);
  pass(low, lowTmp, true); pass(lowTmp, low, false);
}

/** 整页渲染器：同一组参数下复用缓冲。render(state, W, H) → RGBA 字节。 */
export function makeRenderer(P) {
  const maps = pageMaps();
  const paper = unit(P.paperColor, [239, 232, 216]);
  const ink = unit(P.outlineColor, [35, 44, 85]);
  const bite = P.waxBite;
  let B = null;
  return {
    render(st, W, H) {
      if (!B || B.W !== W || B.H !== H) B = makeBuffers(W, H);
      clearLayer(B.under); clearLayer(B.over);
      B.wash.fill(0); B.knock.fill(0);
      const pen = makePen(B, st);
      drawUnder(pen, B.under, st, ink);
      knockOut(pen, scene().hull);
      paintWash(pen, st, B.wash);
      blurWash(B);
      drawOver(pen, B.over, st, ink);
      composite(B, pen, maps, paper, bite, P);
      return B.out;
    },
  };
}

/** 蜡上纸：覆盖度 c 处换成蜡色；压得越重蜡越厚，颜色按幂次加深（白蜡几乎不变）。 */
function waxOnto(rgb, cr, cg, cb, a, c) {
  const g = 1 + 0.3 * a * a;
  rgb[0] += (Math.pow(cr, g) - rgb[0]) * c;
  rgb[1] += (Math.pow(cg, g) - rgb[1]) * c;
  rgb[2] += (Math.pow(cb, g) - rgb[2]) * c;
}

function composite(B, pen, maps, paper, bite, P) {
  const { W, H, under: U, over: O, wash: D, knock, low, lw, lh, out, colX, rowY } = B;
  const { tooth: T, mottle: M, bloom: BL, clump: CL } = maps;
  const { S, cam } = pen;
  const strength = P.washStrength, resist = P.waxResist;
  const lx = -0.55, ly = -0.62; // 光从左上来
  for (let x = 0; x < W; x++) colX[x] = Math.min(PAGE_W - 2.001, Math.max(1, (x + 0.5 - W / 2) / S + cam.cx));
  for (let y = 0; y < H; y++) rowY[y] = Math.min(PAGE_H - 2.001, Math.max(1, (y + 0.5 - H / 2) / S + cam.cy));
  const tAt = (ix, iy, fx, fy) => {
    const i = iy * PAGE_W + ix;
    const a = T[i], b = T[i + 1], c = T[i + PAGE_W], d = T[i + PAGE_W + 1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  const rgb = [0, 0, 0];
  for (let y = 0; y < H; y++) {
    const wy = rowY[y], iy = Math.floor(wy), fy = wy - iy;
    const ny = ((y + 0.5) / H - 0.5) * 2;
    const gy = Math.min(lh - 1.001, Math.max(0, (y + 0.5) / 4 - 0.5));
    const gy0 = Math.floor(gy), gfy = gy - gy0;
    for (let x = 0, i = y * W; x < W; x++, i++) {
      const wx = colX[x], ix = Math.floor(wx), fx = wx - ix;
      const t = tAt(ix, iy, fx, fy);
      const pi = iy * PAGE_W + ix;
      rgb[0] = paper[0]; rgb[1] = paper[1]; rgb[2] = paper[2];
      let cov = 0;
      if (!knock[i]) {
        const a = U.a[i];
        if (a > 0.004) {
          const c = waxCoverage(a > 1 ? 1 : a, t, bite);
          if (c > 0) { waxOnto(rgb, U.r[i] / a, U.g[i] / a, U.b[i] / a, a, c); cov = c; }
        }
        const d = D[i];
        if (d > 0.002) {
          const gx = Math.min(lw - 1.001, Math.max(0, (x + 0.5) / 4 - 0.5)), gx0 = Math.floor(gx), gfx = gx - gx0;
          const li = gy0 * lw + gx0;
          const near = low[li] + (low[li + 1] - low[li]) * gfx + (low[li + lw] - low[li]) * gfy + (low[li] - low[li + 1] - low[li + lw] + low[li + lw + 1]) * gfx * gfy;
          // 积色：周围越干（附近平均密度比这里低得越多），颜料越往这条边上跑
          const pool = 0.55 * d * clamp01(((d - near) / (d > 0.05 ? d : 0.05)) * 2.4);
          // 颜料颗粒团只沉在纸齿坑里
          const settle = CL[pi] * clamp01((0.42 - t) / 0.3);
          let dd = (d * (0.84 + 0.32 * (BL[pi] - 0.3)) * (0.8 + 1.4 * settle) + pool) * strength;
          dd *= 1 - resist * Math.pow(cov, 0.7); // 蜡把水彩推开
          // 按透射色吸收：越厚越深（指数衰减）
          rgb[0] *= Math.pow(WASH_TINT[0], dd);
          rgb[1] *= Math.pow(WASH_TINT[1], dd);
          rgb[2] *= Math.pow(WASH_TINT[2], dd);
        }
      }
      const a2 = O.a[i];
      if (a2 > 0.004) {
        const c = waxCoverage(a2 > 1 ? 1 : a2, t, bite);
        if (c > 0) { waxOnto(rgb, O.r[i] / a2, O.g[i] / a2, O.b[i] / a2, a2, c); if (c > cov) cov = c; }
      }
      // 纸齿压纹：用纸齿高度的坡度当法线，左上来光；蜡把坑填平一些，坑底再暗一点。
      const sx = tAt(ix + 1, iy, fx, fy) - tAt(ix - 1, iy, fx, fy);
      const sy = tAt(ix, iy + 1, fx, fy) - tAt(ix, iy - 1, fx, fy);
      const flat = 1 - 0.45 * cov;
      const lit = (1 + 0.16 * (sx * -lx + sy * -ly) * flat) * (1 - 0.05 * (1 - t) * (1 - t) * flat);
      // 暖暗角：圆角矩形的书页边缘往里收
      const nx = ((x + 0.5) / W - 0.5) * 2;
      const rr = Math.sqrt(Math.sqrt(nx ** 4 + ny ** 4));
      const fall = smoothstep(0.45, 1.3, rr);
      const v = (1 - 0.2 * fall) * (0.99 - 0.035 * M[pi]); // 再乘纸面大块的轻微发暗
      const o = i * 4;
      out[o] = Math.round(clamp01(rgb[0] * lit * v) * 255);
      out[o + 1] = Math.round(clamp01(rgb[1] * lit * v * (1 - 0.025 * fall)) * 255);
      out[o + 2] = Math.round(clamp01(rgb[2] * lit * v * (1 - 0.08 * fall)) * 255);
      out[o + 3] = 255;
    }
  }
}

// ───────────────────────── 像素滤镜：任意画面 → 蜡笔涂抹纸面 ─────────────────────────
/** 颜色往最近的一支蜡笔靠一半，压力随暗度上升，排线每个沸腾步换一次相位；纸齿不动。 */
export function waxFilter(rgba, w, h, st) {
  const P = st.params;
  const { tooth: T, mottle: M } = pageMaps();
  const paper = unit(P.paperColor, [239, 232, 216]);
  const box = [...Object.values(C), unit(P.outlineColor, [35, 44, 85])];
  const phase = hash1d(st.boilStep * 29 + 3, 77) * 6.283;
  const out = new Uint8ClampedArray(rgba.length);
  const rgb = [0, 0, 0];
  for (let y = 0, o = 0; y < h; y++) {
    const py = y % PAGE_H;
    for (let x = 0; x < w; x++, o += 4) {
      const r = rgba[o] / 255, g = rgba[o + 1] / 255, b = rgba[o + 2] / 255;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      let best = box[0], bd = Infinity;
      for (const c of box) {
        const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (d < bd) { bd = d; best = c; }
      }
      const hatch = 0.5 + 0.5 * Math.cos(((x * 0.8 + y * 0.6) / 7) * 6.283 + phase);
      const a = clamp01((1 - lum) * 0.95) * (0.6 + 0.4 * hatch);
      const pi = py * PAGE_W + (x % PAGE_W);
      const pk = 0.99 - 0.035 * M[pi];
      rgb[0] = paper[0] * pk; rgb[1] = paper[1] * pk; rgb[2] = paper[2] * pk;
      const c = waxCoverage(a, T[pi], P.waxBite);
      if (c > 0) waxOnto(rgb, (r + best[0]) * 0.5, (g + best[1]) * 0.5, (b + best[2]) * 0.5, a, c);
      out[o] = Math.round(clamp01(rgb[0]) * 255);
      out[o + 1] = Math.round(clamp01(rgb[1]) * 255);
      out[o + 2] = Math.round(clamp01(rgb[2]) * 255);
      out[o + 3] = rgba[o + 3];
    }
  }
  return out;
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let lastState = null;
  const renderers = new Map();
  const rendererFor = (P) => {
    const k = JSON.stringify(P);
    if (!renderers.has(k)) renderers.set(k, makeRenderer(P));
    return renderers.get(k);
  };
  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
        const bytes = rendererFor(st.params ?? params).render(st, W, H);
        const img = ctx2d.createImageData(W, H);
        img.data.set(bytes);
        ctx2d.putImageData(img, 0, 0);
      },
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: call apply(frame, dt) before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        return waxFilter(rgba, w, h, lastState);
      },
    },
    dispose() {
      lastState = null;
      renderers.clear();
    },
  };
}
