// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 risograph 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/risograph/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 专色滚筒印（bm/spot-color-drum）合成侧：10 秒纯代码短片《北冥 · 回航》，外加把任意画面分色、再用三只专色滚筒印到纸上的像素滤镜。
// 画法分两步：
// 1. 分色画布：每个通道是一只滚筒的墨量（R 海蓝、G 荧光桃红、B 向日黄；0 没墨，255 实地）。正常绘制就是“掏空”（三版一起盖掉），
//    'lighter' 只往指定通道加墨，就是“叠印”；人物先在一圈纸白里掏空再落墨，套印错位时那圈纸白会露出彩边。
// 2. 上机印刷（逐像素纯 JS）：每只滚筒按自己的套准偏移与微转角取墨量，按自己的网角出网点（≥0.88 印成实地），
//    网点阈值上加墨粒（一部分逐张翻新），实地里有针孔，墨量沿走纸方向有条纹、大块有深浅；滚筒推进处只在推过的地方上墨、边上略重；
//    最后在带纤维的暖纸上按“纸 × 每只滚筒的透明墨”相乘。网点钉在纸上，不跟着画面里的东西走。
// 纯同构 ES 模块：不引宿主模块，不用随机数和时钟。

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, DRUMS, PARAMS_SPEC, SCRIPT, STAGE, evaluate } from './evaluate.mjs';

const W0 = STAGE.w;
const H0 = STAGE.h;
const DEG = Math.PI / 180;

// 每只滚筒的网角（度）：海蓝 15、桃红 75、向日黄 0，两两相差不小于 15 度。
export const SCREEN_ANGLES_DEG = Object.freeze([15, 75, 0]);
// 墨量到这里就印成实地。
export const SOLID_FROM = 0.88;

// 字体只认仓库 fonts/ 的子集，不写回退字体栈。
export const FACES = Object.freeze({
  brush: Object.freeze({ family: 'MaShanZheng', weight: 400 }),
  sans: Object.freeze({ family: 'NotoSansSC', weight: 700 }),
  digits: Object.freeze({ family: 'Barlow', weight: 500 }),
});
const fontFor = (face, px) => `${FACES[face].weight} ${Math.round(px)}px "${FACES[face].family}"`;

// ---------- 上机印刷 ----------

const inkUnit = (hex) => parseHexColor(hex).map((v) => v / 255);

/** 一张纸：暖纸色乘上纤维（细长的竖向纤维 + 很淡的大块深浅）。按尺寸算一次。 */
function bakeFibre(w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const thread = valueNoise2d(x * 0.85, y * 0.22, 7);
      const cloud = valueNoise2d(x * 0.045, y * 0.045, 9);
      out[y * w + x] = 0.968 + 0.032 * (0.55 * thread + 0.45 * cloud);
    }
  }
  return out;
}

/** 逐张翻新墨粒用的均匀随机表；每印一张换一个读取起点。 */
function bakeBoilTable(w, h) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = hash2d(x, y, 5501);
  return out;
}

/**
 * 一张印张的滚筒痕迹（切镜头才换）：每只滚筒一份墨量增益（走纸方向的条纹 + 大块深浅）、
 * 一份墨粒（逐像素细粒 + 粗一点的边缘毛糙）、一份针孔。
 */
export function bakeDrumTraces(w, h, sheetSeed) {
  const gain = [];
  const grit = [];
  const pin = [];
  for (let i = 0; i < DRUMS.length; i++) {
    const g = new Float32Array(w * h);
    const r = new Float32Array(w * h);
    const p = new Uint8Array(w * h);
    const sStreak = 1301 + i * 17 + sheetSeed * 131;
    const sBlot = 2203 + i * 29 + sheetSeed * 71;
    const sFine = 3301 + i * 13 + sheetSeed * 97;
    const sRough = 4409 + i * 7 + sheetSeed * 5;
    const sPin = 6007 + i * 31 + sheetSeed * 3;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const k = y * w + x;
        const streak = valueNoise2d(x * 0.028, y * 0.0021, sStreak);
        const blot = valueNoise2d(x * 0.0045, y * 0.0045, sBlot);
        g[k] = clamp(0.81 + 0.12 * streak + 0.07 * blot);
        r[k] = (hash2d(x, y, sFine) - 0.5) + 0.55 * (valueNoise2d(x * 0.31, y * 0.31, sRough) - 0.5);
        p[k] = hash2d(x >> 1, y >> 1, sPin) > 0.958 ? 1 : 0;
      }
    }
    gain.push(g);
    grit.push(r);
    pin.push(p);
  }
  return { w, h, sheetSeed, gain, grit, pin };
}

/**
 * 网点阈值：格内到格心的距离换成“面积秩”，墨量 d 盖住的面积约等于 d。
 * 圆点在 0.785 以下面积精确；再往上从四角补满，到 1 盖满整格。
 */
export function dotRank(fu, fv) {
  const rr = fu * fu + fv * fv;
  return rr < 0.25 ? Math.PI * rr : 0.7854 + (Math.sqrt(rr) - 0.5) * 1.0367;
}

/**
 * 上机：分色缓冲 sep（RGBA，R/G/B = 三只滚筒的墨量）印成 RGBA 成品。
 * job: { inks[3][rgb 0..1], paper[rgb 0..1], drums[3] 开关, roller[3] 推进 x（像素，null=满墨）, offset[3][dx,dy] 像素,
 *        turn[3] 弧度, pitch 像素, grain, boilShare, printIndex, traces, fibre, boil }
 */
export function pressSheet(sep, w, h, job) {
  const out = new Uint8ClampedArray(w * h * 4);
  const { inks, paper, traces, fibre, boil } = job;
  const N = w * h;
  const cx = w / 2;
  const cy = h / 2;
  const invPitch = 1 / Math.max(1, job.pitch);
  const grain = job.grain;
  const share = job.boilShare;
  const pickShift = Math.floor(hash1d(job.printIndex, 61) * N);
  const live = [];
  for (let i = 0; i < DRUMS.length; i++) {
    if (!job.drums[i]) continue;
    const a = SCREEN_ANGLES_DEG[i] * DEG;
    live.push({
      i,
      ca: Math.cos(a),
      sa: Math.sin(a),
      ox: job.offset[i][0],
      oy: job.offset[i][1],
      turn: job.turn[i],
      roller: job.roller[i] === null || job.roller[i] === undefined ? Infinity : job.roller[i],
      tr: 1 - inks[i][0],
      tg: 1 - inks[i][1],
      tb: 1 - inks[i][2],
      gain: traces.gain[i],
      grit: traces.grit[i],
      pin: traces.pin[i],
      valueShift: Math.floor(hash1d(job.printIndex * 3 + i, 67) * N),
    });
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const fib = fibre[p];
      let r = paper[0] * fib;
      let g = paper[1] * fib;
      let b = paper[2] * fib;
      for (let n = 0; n < live.length; n++) {
        const L = live[n];
        let reveal = 1;
        let band = 0;
        if (L.roller !== Infinity) {
          const e = x - L.roller;
          if (e > 9) continue;
          reveal = clamp(0.5 - e / 10);
          if (e > -60) band = Math.exp(-(e * e) / 324);
        }
        const sx = x - L.ox - (y - cy) * L.turn;
        const sy = y - L.oy + (x - cx) * L.turn;
        const ix = Math.round(sx);
        const iy = Math.round(sy);
        if (ix < 0 || iy < 0 || ix >= w || iy >= h) continue;
        const q = iy * w + ix;
        let d = sep[q * 4 + L.i] * (1 / 255);
        if (d < 0.004) continue;
        if (band > 0) d = Math.min(1, d * (1 + 0.6 * band));
        const u = (sx * L.ca + sy * L.sa) * invPitch;
        const v = (sy * L.ca - sx * L.sa) * invPitch;
        const spot = dotRank(u - Math.floor(u) - 0.5, v - Math.floor(v) - 0.5);
        let grit = L.grit[q];
        if (share > 0) {
          let a = q + pickShift;
          if (a >= N) a -= N;
          if (boil[a] < share) {
            let c = q + L.valueShift;
            if (c >= N) c -= N;
            grit = (boil[c] - 0.5) * 1.3;
          }
        }
        const thr = spot + grit * 0.14 * grain;
        let cov = (d * 1.04 - thr) * 8 + 0.5;
        cov = cov < 0 ? 0 : cov > 1 ? 1 : cov;
        if (d > SOLID_FROM) cov = Math.max(cov, Math.min(1, (d - SOLID_FROM) * 12));
        if (grain > 0 && L.pin[q]) cov *= 1 - 0.72 * clamp((d - 0.45) * 2);
        let c = cov * L.gain[q] * (1 + 0.22 * band) * reveal;
        if (c > 1) c = 1;
        if (c <= 0) continue;
        r *= 1 - c * L.tr;
        g *= 1 - c * L.tg;
        b *= 1 - c * L.tb;
      }
      const o = p * 4;
      out[o] = r * 255;
      out[o + 1] = g * 255;
      out[o + 2] = b * 255;
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * 分色矩阵：把“纸上的光学密度”拆回三只滚筒的墨量。墨的密度 A[c][i] = -ln(墨色)，
 * 用带一点岭回归的最小二乘求逆，墨色挑得再接近也解得出来。
 */
export function unmixMatrix(inks) {
  const A = [0, 1, 2].map((c) => [0, 1, 2].map((i) => -Math.log(Math.max(inks[i][c], 0.02))));
  const M = [0, 1, 2].map((r) => [0, 1, 2].map((s) => A[0][r] * A[0][s] + A[1][r] * A[1][s] + A[2][r] * A[2][s] + (r === s ? 1e-4 : 0)));
  const [[a, b, c], [d, e, f], [g, h, k]] = M;
  const det = a * (e * k - f * h) - b * (d * k - f * g) + c * (d * h - e * g);
  const inv = [
    [(e * k - f * h) / det, (c * h - b * k) / det, (b * f - c * e) / det],
    [(f * g - d * k) / det, (a * k - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
  // (AᵀA)⁻¹ Aᵀ：3×3，行 = 滚筒，列 = 颜色通道
  return [0, 1, 2].map((i) => [0, 1, 2].map((c) => inv[i][0] * A[c][0] + inv[i][1] * A[c][1] + inv[i][2] * A[c][2]));
}

/** 任意画面 → 分色缓冲：按纸色归一后取光学密度，乘分色矩阵，夹到 0..1。 */
export function separateToDrums(rgba, w, h, unmix, paper) {
  const sep = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < w * h; p++) {
    const o = p * 4;
    const od0 = -Math.log(clamp(rgba[o] / 255 / paper[0], 0.02, 1));
    const od1 = -Math.log(clamp(rgba[o + 1] / 255 / paper[1], 0.02, 1));
    const od2 = -Math.log(clamp(rgba[o + 2] / 255 / paper[2], 0.02, 1));
    for (let i = 0; i < 3; i++) sep[o + i] = clamp(unmix[i][0] * od0 + unmix[i][1] * od1 + unmix[i][2] * od2) * 255;
    sep[o + 3] = 255;
  }
  return sep;
}

// ---------- 分色画布上的画法 ----------

const level = (v) => Math.round(clamp(v) * 255);
/** 三只滚筒的墨量写成填色：海蓝、桃红、向日黄，0..1。 */
export const drumMix = (sea = 0, peach = 0, sun = 0) => `rgb(${level(sea)},${level(peach)},${level(sun)})`;
/** 零墨 = 纸。 */
export const BARE = 'rgb(0,0,0)';

function addInk(g, draw) {
  const was = g.globalCompositeOperation;
  g.globalCompositeOperation = 'lighter';
  draw();
  g.globalCompositeOperation = was;
}

function polyPath(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}

function fillPts(g, pts, style) {
  polyPath(g, pts);
  g.fillStyle = style;
  g.fill();
}

function disc(g, x, y, r, style) {
  g.beginPath();
  g.arc(x, y, Math.max(0.01, r), 0, TAU);
  g.fillStyle = style;
  g.fill();
}

function stroke(g, pts, width, style) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.lineWidth = width;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.strokeStyle = style;
  g.stroke();
}

/** 分段的网点阶：明暗只走几档，不做渐变。 */
function tintSteps(g, y0, y1, levels, styleOf) {
  const span = (y1 - y0) / levels.length;
  for (let k = 0; k < levels.length; k++) {
    g.fillStyle = styleOf(levels[k]);
    g.fillRect(-60, y0 + k * span, W0 + 120, span + 1);
  }
}

// ---------- 角色与道具（单位：舞台像素） ----------

const rotPt = ([x, y], a) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];

/** 鲲的侧影：从尾（s=0）到吻（s=1）的脊线加厚度，尾鳍分叉，胸鳍一片。 */
export function kunShape({ x, y, len, rot = 0, dir = 1, phase = 0, swim = 0.04, arch = 0 }) {
  const N = 44;
  const spine = [];
  const thick = [];
  for (let k = 0; k <= N; k++) {
    const s = k / N;
    const wave = swim * len * Math.pow(1 - s, 1.7) * Math.sin(TAU * 1.15 * s - phase);
    spine.push([(s - 0.55) * len, wave - arch * len * Math.sin(Math.PI * s)]);
    const body = s <= 0.62
      ? lerp(0.022, 0.145, Math.pow(smoothstep(0.0, 0.62, s), 0.8))
      : 0.145 * Math.sqrt(Math.max(0, 1 - ((s - 0.62) / 0.385) ** 2));
    thick.push(Math.max(0.004, body) * len);
  }
  const top = [];
  const bot = [];
  const normals = [];
  for (let k = 0; k <= N; k++) {
    const a = spine[Math.max(0, k - 1)];
    const b = spine[Math.min(N, k + 1)];
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const tl = Math.hypot(tx, ty) || 1;
    const nx = ty / tl;
    const ny = -tx / tl;
    normals.push([nx, ny]);
    top.push([spine[k][0] + nx * thick[k] * 0.92, spine[k][1] + ny * thick[k] * 0.92]);
    bot.push([spine[k][0] - nx * thick[k] * 1.06, spine[k][1] - ny * thick[k] * 1.06]);
  }
  const t0 = spine[0];
  const back = [spine[0][0] - spine[2][0], spine[0][1] - spine[2][1]];
  const bl = Math.hypot(back[0], back[1]) || 1;
  const bx = back[0] / bl;
  const by = back[1] / bl;
  const [nx0, ny0] = normals[0];
  const fluke = (along, side) => [t0[0] + bx * along * len + nx0 * side * len, t0[1] + by * along * len + ny0 * side * len];
  const finAt = Math.round(N * 0.64);
  const outline = [
    ...top,
    ...bot.slice().reverse(),
    fluke(0.105, -0.1),
    fluke(0.04, 0),
    fluke(0.11, 0.115),
  ];
  // 肚皮：两头收尖的一片，从下轮廓往上最多到脊线下方 0.45 个厚度
  const b0 = Math.round(N * 0.2);
  const b1 = Math.round(N * 0.97);
  const belly = [...bot.slice(b0, b1 + 1)];
  for (let k = b1; k >= b0; k--) {
    const f = lerp(1.06, 0.45, Math.sin((Math.PI * (k - b0)) / (b1 - b0)));
    belly.push([spine[k][0] - normals[k][0] * thick[k] * f, spine[k][1] - normals[k][1] * thick[k] * f]);
  }
  const fb = bot[finAt];
  const [fnx, fny] = normals[finAt];
  // 鳍尖：往肚皮外 0.05、往尾巴 0.11（切线 = (-ny, nx)）
  const fin = [fb, [fb[0] - fnx * 0.05 * len + fny * 0.11 * len, fb[1] - fny * 0.05 * len - fnx * 0.11 * len], bot[finAt - 4]];
  const ek = Math.round(N * 0.88);
  const eye = [spine[ek][0] + normals[ek][0] * thick[ek] * 0.32, spine[ek][1] + normals[ek][1] * thick[ek] * 0.32];
  const gills = [0.76, 0.8, 0.84].map((s) => {
    const k = Math.round(N * s);
    return [-0.5, -0.1, 0.3].map((f) => [spine[k][0] + normals[k][0] * thick[k] * f - 0.012 * len * f, spine[k][1] + normals[k][1] * thick[k] * f]);
  });
  const place = (pts) => pts.map((pt) => {
    const [px, py] = rotPt([pt[0] * dir, pt[1]], rot);
    return [x + px, y + py];
  });
  return {
    outline: place(outline),
    belly: place(belly),
    fin: place(fin),
    top: place(top),
    eye: place([eye])[0],
    eyeR: 0.017 * len,
    gills: gills.map(place),
  };
}

function drawKun(g, kun, body, bellyTint) {
  fillPts(g, kun.outline, body);
  fillPts(g, kun.belly, bellyTint);
  fillPts(g, kun.fin, body);
  for (const gl of kun.gills) stroke(g, gl, Math.max(2, kun.eyeR * 0.28), BARE);
}

function drawKunEye(g, kun, pupil, look = [0, 0]) {
  disc(g, kun.eye[0], kun.eye[1], kun.eyeR, BARE);
  disc(g, kun.eye[0] + look[0] * kun.eyeR * 0.35, kun.eye[1] + look[1] * kun.eyeR * 0.35, kun.eyeR * 0.55, pupil);
}

/** 小渔船与戴斗笠的渔人：(x, y) 是吃水线中点，s 是比例（1 时船长约 140）。 */
function skiffFrame(x, y, s, roll) {
  return (pt) => {
    const [px, py] = rotPt([pt[0] * s, pt[1] * s], roll);
    return [x + px, y + py];
  };
}

function drawSkiff(g, at, look) {
  const { hull, coat, hat, skin, rod, lean = 0, rodSway = 0 } = look;
  fillPts(g, [[-70, -16], [-60, -9], [-52, 8], [56, 8], [66, -6], [74, -22], [40, -12], [-40, -12]].map(at), hull);
  stroke(g, [[52, -12], [60, -64]].map(at), 3.2 * look.s, hull);
  const body = (pt) => at(rotPt([pt[0] + 14, pt[1] + 12], lean).map((v, j) => v + (j === 0 ? -14 : -12)));
  stroke(g, [[-10, -38], [38 + rodSway * 30, -92]].map(body), 1.8 * look.s, rod);
  fillPts(g, [[-22, -12], [-6, -12], [-8, -44], [-20, -44]].map(body), coat);
  disc(g, ...body([-14, -50]), 6.5 * look.s, skin);
  fillPts(g, [[-31, -51], [3, -51], [-14, -64]].map(body), hat);
}

const LANTERN_LOCAL = [61, -60];

function drawLantern(g, [lx, ly], s, glowTint) {
  addInk(g, () => disc(g, lx, ly, 30 * s, glowTint));
  disc(g, lx, ly, 9 * s, BARE);
  g.beginPath();
  g.arc(lx, ly, 9 * s, 0, TAU);
  g.lineWidth = 3 * s;
  g.strokeStyle = drumMix(0, 0, 1);
  addInk(g, () => g.stroke());
}

// ---------- 四张印张 ----------

function duskSheet(g, st, kit) {
  const P = st.pose;
  const horizon = 438;
  tintSteps(g, -60, horizon, [0.16, 0.3, 0.46, 0.64], (v) => drumMix(0, 0, v));
  disc(g, 820, 360, 150, drumMix(0, 1, 0));
  for (const [gx, gy, ph] of [[300, 150, 0], [362, 186, 1.7], [1060, 118, 3.1]]) {
    const flap = 0.45 + 0.4 * Math.sin(TAU * P.wings * 2.2 + ph);
    const wing = 16;
    stroke(g, [[gx - wing, gy - wing * flap], [gx - 4, gy], [gx, gy + 3], [gx + 4, gy], [gx + wing, gy - wing * flap]], 4, drumMix(0, 1, 0));
  }
  tintSteps(g, horizon, H0 + 60, [0.26, 0.4, 0.56], (v) => drumMix(0, v, 0));
  reflectionRows(g, { top: horizon + 6, bottom: H0 - 10, cx: 820, half: 150, step: 11, tc: P.wings, inks: [[0, 0, 1], [0, 1, 0]], shrink: 0.6 });
  const s = 1.05;
  const at = skiffFrame(790, horizon + 8 + P.bob, s, P.roll);
  kit.halo(g, (fg) => drawSkiff(fg, at, {
    s, hull: drumMix(0, 1, 1), coat: drumMix(0, 0.45, 1), hat: drumMix(0, 0, 1), skin: drumMix(0, 0, 0.25), rod: drumMix(0, 1, 1), rodSway: P.rod,
  }), 4);
  drawLantern(g, at(LANTERN_LOCAL), s, drumMix(0, 0.3, 0));
}

/** 倒影：一行行横向短条，每只滚筒各按自己的相位摆动，倒影里颜色就分开了。 */
function reflectionRows(g, { top, bottom, cx, half, step, tc, inks, shrink }) {
  const rows = Math.floor((bottom - top) / step);
  addInk(g, () => {
    for (let j = 0; j < rows; j++) {
      const y = top + j * step;
      const fall = 1 - (j / rows) * shrink;
      for (let n = 0; n < inks.length; n++) {
        const wide = half * fall * (0.55 + 0.45 * hash1d(j * 7 + n, 41)) * (n === 0 ? 1 : 0.62);
        const sway = 10 * Math.sin(j * 0.78 + tc * 2.9 + n * 2.3);
        g.fillStyle = drumMix(...inks[n]);
        g.beginPath();
        g.roundRect(cx - wide + sway, y, wide * 2, 4.5, 2.2);
        g.fill();
      }
    }
  });
}

function bubbleRings(g, items, style) {
  for (const [bx, by, br] of items) {
    g.beginPath();
    g.arc(bx, by, br, 0, TAU);
    g.lineWidth = 2.6;
    g.strokeStyle = style;
    g.stroke();
  }
}

function deepSheet(g, st, kit) {
  const P = st.pose;
  const surface = 64;
  tintSteps(g, surface, H0 + 60, [0.14, 0.24, 0.36, 0.5, 0.66], (v) => drumMix(v, 0, 0));
  for (const [x0, lean] of [[120, 120], [420, 160], [780, 140], [1080, 180]]) {
    fillPts(g, [[x0, surface], [x0 + 38, surface], [x0 + 38 + lean * 2.6, 560], [x0 + lean * 2.6 - 30, 560]], drumMix(0.07, 0, 0));
  }
  g.fillStyle = drumMix(1, 0, 0);
  g.fillRect(-60, surface - 2, W0 + 120, 5);
  // 水面上的小船只露船底，船灯在纸白里一圈墨
  fillPts(g, [[262, surface - 1], [272, surface + 14], [360, surface + 14], [372, surface - 1]], drumMix(1, 0, 0));
  g.beginPath();
  g.arc(352, surface - 26, 8, 0, TAU);
  g.lineWidth = 3;
  g.strokeStyle = drumMix(1, 0, 0);
  g.stroke();
  // 海底与海草（一拍二摆动）
  for (let k = 0; k < 7; k++) {
    const kx = 90 + k * 175 + 40 * hash1d(k, 13);
    const pts = [];
    for (let j = 0; j <= 6; j++) pts.push([kx + 14 * Math.sin(j * 0.9 + P.tail * 0.4 + k), H0 + 4 - j * (24 + 10 * hash1d(k, 17))]);
    stroke(g, pts, 8, drumMix(1, 0, 0));
  }
  g.fillStyle = drumMix(1, 0, 0);
  g.fillRect(-60, H0 - 26, W0 + 120, 90);
  const kun = kunShape({ x: P.kunX, y: 392, len: 1000, dir: -1, phase: P.tail, swim: 0.045 });
  kit.halo(g, (fg) => {
    drawKun(fg, kun, drumMix(1, 0, 0), drumMix(0.38, 0, 0));
    drawKunEye(fg, kun, drumMix(1, 0, 0), P.glance ? [0.3, -0.9] : [-0.6, 0]);
  }, 4);
  const bub = [];
  for (let k = 0; k < 10; k++) {
    const age = (P.bubbles * 0.9 + hash1d(k, 23)) % 1;
    bub.push([kun.eye[0] - 40 + 70 * hash1d(k, 29) + 8 * Math.sin(age * 9 + k), kun.eye[1] - 30 - age * 300, 4 + 5 * hash1d(k, 31)]);
  }
  bubbleRings(g, bub, BARE);
}

function meetSheet(g, st, kit) {
  const P = st.pose;
  const water = 250;
  tintSteps(g, -80, water, [0.18, 0.32, 0.5], (v) => drumMix(0, 0, v));
  disc(g, 1060, 112, 46, drumMix(0, 1, 0));
  tintSteps(g, water, H0 + 120, [0.2, 0.34, 0.5, 0.68], (v) => drumMix(v, 0, 0));
  const s = 1.1;
  const at = skiffFrame(700, water + 6 + P.bob, s, 0.02);
  const lamp = at(LANTERN_LOCAL);
  const cone = [[lamp[0] - 6, water], [lamp[0] + 6, water], [lamp[0] + 270, H0 + 120], [lamp[0] - 250, H0 + 120]];
  fillPts(g, cone, drumMix(0, 0.42, 0));
  const len = 720;
  const rot = -0.62;
  const ax = Math.cos(rot);
  const ay = Math.sin(rot);
  const kun = kunShape({ x: P.head[0] - ax * 0.45 * len, y: P.head[1] - ay * 0.45 * len, len, rot, dir: 1, phase: P.tail, swim: 0.035 });
  kit.halo(g, (fg) => {
    // 光柱要压在实地上：这一张鲲肚皮不加网点，否则光柱里两层网点叠成泥
    drawKun(fg, kun, drumMix(1, 0, 0), drumMix(1, 0, 0));
    drawKunEye(fg, kun, drumMix(1, 0, 0), [0.4, -0.8]);
  }, 4);
  // 光柱照到鲲身上的那一块：海蓝实地上叠一层桃红网点 → 紫
  g.save();
  polyPath(g, kun.outline);
  g.clip();
  addInk(g, () => fillPts(g, cone, drumMix(0, 0.42, 0)));
  g.restore();
  if (P.rise > 0.8) addInk(g, () => disc(g, kun.eye[0] + 3, kun.eye[1] - 4, kun.eyeR * 0.3, drumMix(0, 0, 1)));
  if (st.tc >= 5) {
    const bub = [];
    for (let k = 0; k < 7; k++) {
      const age = ((st.tc - 5) * 0.8 + hash1d(k, 43)) % 1;
      bub.push([kun.eye[0] + 30 + 40 * hash1d(k, 47), kun.eye[1] - 20 - age * 230, 3 + 4 * hash1d(k, 53)]);
    }
    bubbleRings(g, bub, BARE);
  }
  g.fillStyle = drumMix(1, 0, 0);
  g.fillRect(-60, water - 1, W0 + 120, 4);
  kit.halo(g, (fg) => drawSkiff(fg, at, {
    s, hull: drumMix(0, 1, 1), coat: drumMix(1, 0, 0), hat: drumMix(0, 0, 1), skin: drumMix(0, 0, 0.25), rod: drumMix(1, 0, 0), lean: 0.5 * P.lean,
  }), 4);
  drawLantern(g, lamp, s, drumMix(0, 0.3, 0));
}

function breachSheet(g, st, kit) {
  const P = st.pose;
  const horizon = 470;
  const moon = [690, 300, 188];
  tintSteps(g, -80, horizon, [0.56, 0.42, 0.3, 0.2], (v) => drumMix(v, 0, 0));
  for (let k = 0; k < 18; k++) {
    if (hash1d(k * 13 + Math.floor(P.ripple * 6), 83) < 0.18) continue;
    const sx = 40 + 1200 * hash1d(k, 71);
    const sy = 30 + 300 * hash1d(k, 73);
    if (Math.hypot(sx - moon[0], sy - moon[1]) < moon[2] + 12) continue;
    disc(g, sx, sy, 1.6 + 1.4 * hash1d(k, 79), BARE);
  }
  disc(g, moon[0], moon[1], moon[2], drumMix(0, 0.22, 1));
  const len = 980;
  const kun = kunShape({ x: 660, y: 664 + (1 - P.rise) * 260, len, dir: 1, phase: P.ripple * 2, swim: 0.012, arch: 0.16 });
  kit.halo(g, (fg) => {
    drawKun(fg, kun, drumMix(1, 1, 0), drumMix(1, 1, 0));
    if (P.fluke > 0) fillPts(fg, flukeShape(205, horizon + 30, P.fluke, P.ripple), drumMix(1, 1, 0));
  }, 4);
  // 鲲背压过月亮的那一块三版全叠：全片唯一的近黑
  addInk(g, () => disc(g, moon[0], moon[1], moon[2], drumMix(0, 0, 1)));
  g.fillStyle = drumMix(1, 0, 0);
  g.fillRect(-60, horizon, W0 + 120, H0 + 60 - horizon);
  reflectionRows(g, { top: horizon + 10, bottom: H0 - 6, cx: moon[0], half: 205, step: 10, tc: P.ripple, inks: [[0, 0, 1], [0, 1, 0]], shrink: 0.55 });
  // 鲲背出水处的浪花：纸白短条
  const wet = kun.outline.filter(([, py]) => Math.abs(py - horizon) < 30);
  if (wet.length && P.rise > 0.05) {
    const xs = wet.map(([px]) => px);
    for (const ex of [Math.min(...xs), Math.max(...xs)]) {
      for (let k = 0; k < 4; k++) {
        const fx = ex + (k - 1.5) * 18 + 4 * Math.sin(P.ripple * 7 + k);
        stroke(g, [[fx - 10, horizon + 3 + k * 5], [fx + 10, horizon + 3 + k * 5]], 3, BARE);
      }
    }
  }
  // 背上的船：落在背脊最高处
  const ridge = kun.top.reduce((best, pt) => (Math.abs(pt[0] - 700) < Math.abs(best[0] - 700) ? pt : best), kun.top[0]);
  const s = 1.08;
  const at = skiffFrame(700, ridge[1] + 4, s, 0);
  if (P.spout > 0 && P.spout < 1) {
    const [hx, hy] = kun.top[Math.round(kun.top.length * 0.8)];
    for (let k = 0; k < 16; k++) {
      const a = -Math.PI / 2 + (hash1d(k, 89) - 0.5) * 0.9;
      const v = 260 + 160 * hash1d(k, 97);
      const tt = P.spout * 0.9;
      disc(g, hx + Math.cos(a) * v * tt, hy + Math.sin(a) * v * tt + 330 * tt * tt, 3 + 3 * hash1d(k, 101), BARE);
    }
  }
  if (P.rise > 0.3) {
    kit.halo(g, (fg) => drawSkiff(fg, at, {
      s, hull: drumMix(0, 1, 1), coat: drumMix(1, 0, 0), hat: drumMix(0, 0, 1), skin: drumMix(0, 0, 0.25), rod: drumMix(1, 0, 0),
    }), 4);
    drawLantern(g, at(LANTERN_LOCAL), s, drumMix(0, 0.3, 0));
  }
}

/** 露出海面的尾鳍：一根弯起的尾柄加两片尾叶，rise 0→1 从水下升起，一拍二轻摆。 */
function flukeShape(x, base, rise, tc) {
  const h = 210 * rise;
  const sway = 6 * Math.sin(TAU * tc * 0.7);
  const tipX = x - 26 + sway;
  const tipY = base - h;
  return [
    [x - 34, base], [x - 30, base - h * 0.45], [tipX - 8, tipY + 26],
    [tipX - 92, tipY - 8], [tipX - 40, tipY + 4], [tipX, tipY - 2], [tipX + 38, tipY + 2], [tipX + 96, tipY - 14],
    [tipX + 14, tipY + 30], [x + 4, base - h * 0.42], [x + 18, base],
  ];
}

const SHEET_DRAW = { dusk: duskSheet, deep: deepSheet, meet: meetSheet, breach: breachSheet };

// ---------- 屏幕空间的印刷标记与字 ----------

function captionStrip(g, text, style) {
  g.font = fontFor('sans', 34);
  const tw = g.measureText(text).width;
  const pad = 22;
  const bw = tw + pad * 2;
  const bx = (W0 - bw) / 2;
  const by = 628;
  g.fillStyle = BARE;
  g.beginPath();
  g.roundRect(bx, by, bw, 54, 6);
  g.fill();
  g.fillStyle = style;
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillText(text, bx + pad, by + 40);
}

/** 片名印两遍：海蓝一遍掏空天空，桃红一遍叠在上面、错开几个像素；推进的滚筒从左往右把它显出来。 */
function titleDoubleHit(g, wipe) {
  if (wipe <= 0) return;
  g.font = fontFor('brush', 150);
  const tw = g.measureText(SCRIPT.title).width;
  const x = 92;
  const y = 196;
  g.save();
  g.beginPath();
  g.rect(x - 20, y - 160, (tw + 60) * wipe, 220);
  g.clip();
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = drumMix(1, 0, 0);
  g.fillText(SCRIPT.title, x, y);
  g.fillStyle = drumMix(0, 1, 0);
  addInk(g, () => g.fillText(SCRIPT.title, x + 9, y - 6));
  g.restore();
}

/** 纸边的色条：机上有哪只滚筒就印哪一格，格下印号码（各印在自己那一版上）。 */
function drumBar(g, drums) {
  const x0 = W0 - 176;
  const y0 = H0 - 44;
  for (let i = 0; i < drums.length; i++) {
    if (!drums[i]) continue;
    const ink = drumMix(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0);
    g.fillStyle = BARE;
    g.fillRect(x0 + i * 40 - 4, y0 - 4, 38, 26);
    g.fillStyle = ink;
    g.fillRect(x0 + i * 40, y0, 16, 16);
    g.font = fontFor('digits', 16);
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillText(SCRIPT.drumDigits[i], x0 + i * 40 + 21, y0 + 15);
  }
}

/** 四角的套准十字：所有在机上的滚筒都印一遍，错位时一眼看得出来。 */
function registerMarks(g, drums) {
  const ink = drumMix(drums[0], drums[1], drums[2]);
  for (const [mx, my] of [[30, 30], [W0 - 30, 30], [30, H0 - 30]]) {
    g.fillStyle = BARE;
    g.beginPath();
    g.arc(mx, my, 17, 0, TAU);
    g.fill();
    g.strokeStyle = ink;
    g.lineWidth = 2.2;
    g.beginPath();
    g.arc(mx, my, 9, 0, TAU);
    g.moveTo(mx - 15, my);
    g.lineTo(mx + 15, my);
    g.moveTo(mx, my - 15);
    g.lineTo(mx, my + 15);
    g.stroke();
  }
}

// ---------- 画布工具 ----------

function scratchCanvas(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  throw new Error(`${CARD_ID}: renderCanvas needs a canvas document or OffscreenCanvas for its separation layers`);
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const inks = [inkUnit(params.seaInk), inkUnit(params.peachInk), inkUnit(params.sunInk)];
  const paper = inkUnit(params.paperTone);
  const unmix = unmixMatrix(inks);
  let lastState = null;
  let sizeCache = null;
  let traceCache = null;
  let layers = null;

  function paperFor(w, h) {
    if (!sizeCache || sizeCache.w !== w || sizeCache.h !== h) sizeCache = { w, h, fibre: bakeFibre(w, h), boil: bakeBoilTable(w, h) };
    return sizeCache;
  }

  function tracesFor(w, h, sheetSeed) {
    if (!traceCache || traceCache.w !== w || traceCache.h !== h || traceCache.sheetSeed !== sheetSeed) traceCache = bakeDrumTraces(w, h, sheetSeed);
    return traceCache;
  }

  function jobFor(st, w, h, { drums, roller }) {
    const k = w / W0;
    const pr = st.press;
    const base = paperFor(w, h);
    return {
      inks,
      paper,
      drums,
      roller: roller.map((x) => (x === null ? null : x * k)),
      offset: pr.offset.map(([dx, dy]) => [dx * k, dy * (h / H0)]),
      turn: pr.turn,
      pitch: Math.max(3, st.params.screenPitchPx * k),
      grain: st.params.grainAmount,
      boilShare: st.params.boilShare,
      printIndex: pr.printIndex,
      traces: tracesFor(w, h, pr.sheetSeed),
      fibre: base.fibre,
      boil: base.boil,
    };
  }

  function layersFor(g, w, h) {
    if (layers && layers.w === w && layers.h === h) return layers;
    const sep = scratchCanvas(g, w, h);
    const fig = scratchCanvas(g, w, h);
    const mask = scratchCanvas(g, w, h);
    layers = {
      w,
      h,
      sep,
      sg: sep.getContext('2d', { willReadFrequently: true }),
      fg: fig.getContext('2d'),
      mg: mask.getContext('2d'),
      fig,
      mask,
    };
    return layers;
  }

  function renderCanvas(ctx2d, size, state) {
    const st = state?.cardId === CARD_ID ? state : lastState;
    if (!st) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before renderCanvas()`);
    const [W, H] = size;
    const kx = W / W0;
    const ky = H / H0;
    const L = layersFor(ctx2d, W, H);
    const g = L.sg;
    const cam = st.pose.camera;
    const view = [kx * cam.zoom, 0, 0, ky * cam.zoom, kx * (W0 / 2 - cam.fx * cam.zoom), ky * (H0 / 2 - cam.fy * cam.zoom)];
    const kit = {
      // 人物先在一圈纸白里掏空，再落到分色画布上。
      halo(target, draw, px) {
        L.fg.setTransform(1, 0, 0, 1, 0, 0);
        L.fg.globalCompositeOperation = 'source-over';
        L.fg.clearRect(0, 0, W, H);
        L.fg.setTransform(...view);
        draw(L.fg);
        L.mg.setTransform(1, 0, 0, 1, 0, 0);
        L.mg.globalCompositeOperation = 'source-over';
        L.mg.clearRect(0, 0, W, H);
        L.mg.drawImage(L.fig, 0, 0);
        L.mg.globalCompositeOperation = 'source-in';
        L.mg.fillStyle = BARE;
        L.mg.fillRect(0, 0, W, H);
        L.mg.globalCompositeOperation = 'source-over';
        target.save();
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.globalCompositeOperation = 'source-over';
        const r = px * kx;
        for (let k = 0; k < 10; k++) target.drawImage(L.mask, Math.cos((k / 10) * TAU) * r, Math.sin((k / 10) * TAU) * r);
        target.drawImage(L.fig, 0, 0);
        target.restore();
      },
    };
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = BARE;
    g.fillRect(0, 0, W, H);
    g.setTransform(...view);
    SHEET_DRAW[st.sheet.key](g, st, kit);
    g.setTransform(kx, 0, 0, ky, 0, 0);
    const drums = st.press.drums;
    registerMarks(g, drums);
    drumBar(g, drums);
    if (st.sheet.key === 'dusk' && st.pose.caption) captionStrip(g, SCRIPT.outbound, drumMix(0, 1, 0));
    if (st.sheet.key === 'breach') {
      titleDoubleHit(g, st.pose.title);
      if (st.pose.caption) captionStrip(g, SCRIPT.homebound, drumMix(1, 0, 0));
    }
    g.restore();
    const sep = g.getImageData(0, 0, W, H).data;
    const printed = pressSheet(sep, W, H, jobFor(st, W, H, { drums, roller: st.press.roller }));
    const img = ctx2d.createImageData(W, H);
    img.data.set(printed);
    ctx2d.putImageData(img, 0, 0);
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
    },
    object: {
      // 整片在 renderCanvas 里已经印好；process 是给任意画面用的分色加上机滤镜。
      applyPostToCanvas: false,
      renderCanvas,
      process(rgba, size) {
        if (!lastState) throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
        const [w, h] = checkRgba(rgba, size, CARD_ID);
        const sep = separateToDrums(rgba, w, h, unmix, paper);
        return pressSheet(sep, w, h, jobFor(lastState, w, h, { drums: [1, 1, 1], roller: [null, null, null] }));
      },
    },
    dispose() {
      lastState = null;
      sizeCache = null;
      traceCache = null;
      layers = null;
    },
  };
}
