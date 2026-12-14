// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 hd-2d 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/hd-2d/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 景深点阵舞台：合成侧。逐像素光线求交画夜港微缩场景（点阵贴图箱体、坡顶、鲲背、平面精灵），
// 点光源逐像素打光、精灵投剪影影子，再做灯晕、移轴景深、泛光、色调映射与暗角，最后画金边界面字。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { BAYER_4X4, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  DOOR_LANTERNS, evaluate, FISHER_H, FISHER_W, HARBOR, HOUSES, KUN_SPOTS, kunToWorld, lightDrive, SPRITE_PX_M,
} from './evaluate.mjs';

export const SCREEN_TEXT = Object.freeze({
  chapterNum: 'I',
  chapterName: '远洋',
  line: '远洋回航 · 还有 2 km…',
  title: '北冥',
});

// ---------------------------------------------------------------- 颜色

const SRGB_TO_LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const LIN_TO_SRGB = new Uint8ClampedArray(4096);
for (let i = 0; i < 4096; i++) {
  const v = i / 4095;
  LIN_TO_SRGB[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
}

function linOf(hex) {
  const [r, g, b] = parseHexColor(hex, [128, 128, 128]);
  return [SRGB_TO_LIN[r], SRGB_TO_LIN[g], SRGB_TO_LIN[b]];
}

/** 按亮度在色阶里取色；只在台阶边界 ±band/2 内用 4×4 Bayer 抖动，带宽决定棋盘格多不多。 */
function toneStep(swatches, v, x, y, band) {
  const pos = clamp(v, 0, 1) * (swatches.length - 1);
  const b = BAYER_4X4[((y & 3) << 2) | (x & 3)] - 0.5;
  return swatches[clamp(Math.round(pos + b * band), 0, swatches.length - 1)];
}

const SURFACE_BAND = 0.45;

// ---------------------------------------------------------------- 点阵贴图

const SWATCH = {
  deck: ['#25140d', '#3f2415', '#5b341c', '#7a4826', '#9c6131', '#bd7d42'].map(linOf),
  cobble: ['#14151e', '#252834', '#383c4a', '#4f5463', '#6a6f7d', '#878b96'].map(linOf),
  block: ['#16141a', '#28242c', '#3d373f', '#544d53', '#6f676a'].map(linOf),
  plaster: ['#4a4750', '#706c75', '#98938f', '#bfb7ac', '#ddd3c3'].map(linOf),
  tile: ['#121419', '#1f232b', '#30343e', '#444a55', '#5d636e'].map(linOf),
  crate: ['#29170e', '#482a17', '#6a4021', '#8d5b2d', '#ad773b'].map(linOf),
  hull: ['#110c0e', '#221719', '#36221d', '#4c3224', '#66452e'].map(linOf),
  timber: ['#0e0a0c', '#1b1315', '#2b1f1d', '#3f2d26'].map(linOf),
  kun: ['#04070d', '#0a1320', '#112134', '#19364a', '#285262', '#447f84'].map(linOf),
};

function bake(size, swatches, valueAt) {
  const data = new Float32Array(size * size * 3);
  for (let v = 0; v < size; v++) {
    for (let u = 0; u < size; u++) {
      const c = toneStep(swatches, valueAt(u, v), u, v, SURFACE_BAND);
      const o = (v * size + u) * 3;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
    }
  }
  return { size, data };
}

const wrap = (a, n) => ((a % n) + n) % n;

function bakeSurfaces() {
  // 栈桥木板：板沿 x 方向铺，6 格一块，板缝、错位接头与钉眼。
  const deck = bake(120, SWATCH.deck, (u, v) => {
    const plank = Math.floor(v / 6);
    const row = v % 6;
    const seam = wrap(u - ((plank * 17) % 40), 40);
    if (row === 0 || seam === 0) return 0.03;
    let val = 0.5 + (hash1d(plank, 41) - 0.5) * 0.36 + (valueNoise2d(u * 0.13, plank * 3.1 + row * 0.3, 5) - 0.5) * 0.4;
    if (row === 1) val += 0.1;
    if (row === 5) val -= 0.14;
    if ((seam === 2 || seam === 38) && (row === 2 || row === 4)) val = 0.12;
    return val;
  });
  // 码头卵石：抖动格点的最近/次近距离差小于阈值处是灰缝。
  const cobble = bake(96, SWATCH.cobble, (u, v) => {
    const cx = Math.floor(u / 8);
    const cy = Math.floor(v / 8);
    let d1 = 1e9;
    let d2 = 1e9;
    let owner = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const gx = cx + ox;
        const gy = cy + oy;
        const key = wrap(gx, 12) * 31 + wrap(gy, 12);
        const fx = gx * 8 + 1.5 + hash1d(key, 7) * 5;
        const fy = gy * 8 + 1.5 + hash1d(key, 13) * 5;
        const d = Math.hypot(u + 0.5 - fx, v + 0.5 - fy);
        if (d < d1) { d2 = d1; d1 = d; owner = key; } else if (d < d2) d2 = d;
      }
    }
    if (d2 - d1 < 1.25) return 0.04;
    return 0.42 + (hash1d(owner, 3) - 0.5) * 0.4 + (d2 - d1 > 3.2 ? 0.08 : -0.05) + (hash2d(u, v, 9) - 0.5) * 0.12;
  });
  // 码头立面条石：7 格一层，14 格一块，层间错半块。
  const block = bake(112, SWATCH.block, (u, v) => {
    const course = Math.floor(v / 7);
    const r = v % 7;
    const off = course % 2 === 0 ? 0 : 7;
    const k = wrap(u + off, 14);
    if (r === 0 || k === 0) return 0.03;
    const id = course * 17 + Math.floor((u + off) / 14);
    let val = 0.45 + (hash1d(id, 21) - 0.5) * 0.4;
    if (r === 1 || k === 1) val += 0.12;
    if (r === 6) val -= 0.12;
    return val + (hash2d(u, v, 4) - 0.5) * 0.1;
  });
  // 白粉墙：大块斑驳与零星污点。
  const plaster = bake(96, SWATCH.plaster, (u, v) => {
    const blot = valueNoise2d(u * 0.07, v * 0.07, 31);
    const speck = hash2d(u, v, 17) < 0.035 ? -0.25 : 0;
    return 0.66 + (blot - 0.5) * 0.4 + speck + (v % 32 === 0 ? -0.1 : 0);
  });
  // 青瓦：沿坡 5 格一排，横向 4 格一垄（凹槽、亮脊、中间、暗侧）。
  const tile = bake(96, SWATCH.tile, (u, v) => {
    const r = v % 5;
    const c = u % 4;
    let val = [0.18, 0.72, 0.52, 0.36][c];
    if (r === 0) val *= 0.35;
    else if (r === 1) val += 0.1;
    return val + (hash1d(Math.floor(u / 4) * 7 + Math.floor(v / 5), 8) - 0.5) * 0.14;
  });
  // 木箱：外框、竖板与一条斜撑。
  const crate = bake(24, SWATCH.crate, (u, v) => {
    if (u < 2 || u > 21 || v < 2 || v > 21) return (u === 0 || u === 23 || v === 0 || v === 23) ? 0.08 : 0.62;
    if (Math.abs(u - v) <= 1) return Math.abs(u - v) === 0 ? 0.78 : 0.55;
    if (u % 5 === 2) return 0.1;
    return 0.4 + (hash2d(u, v, 6) - 0.5) * 0.14;
  });
  const hull = bake(60, SWATCH.hull, (u, v) => {
    const r = v % 5;
    if (r === 0) return 0.05;
    return 0.48 + (hash1d(Math.floor(v / 5), 51) - 0.5) * 0.3 + (r === 1 ? 0.12 : 0) + (valueNoise2d(u * 0.2, v, 2) - 0.5) * 0.2;
  });
  const timber = bake(32, SWATCH.timber, (u, v) => 0.5 + (valueNoise2d(u * 0.6, v * 0.08, 77) - 0.5) * 0.7 + (u % 8 === 0 ? -0.3 : 0));
  // 鲲背鳞：错行的弧形鳞片，鳞缘亮一线。
  const kun = bake(96, SWATCH.kun, (u, v) => {
    const row = Math.floor(v / 6);
    const uu = u + (row % 2) * 4;
    const cu = wrap(uu, 8) - 3.5;
    const cv = (v % 6) - 1;
    const rim = Math.abs(Math.hypot(cu, cv * 1.25) - 3.6);
    let val = 0.4 + (valueNoise2d(u * 0.05, v * 0.05, 61) - 0.5) * 0.5;
    if (rim < 0.7) val += 0.3;
    else if (cv > 2) val -= 0.12;
    return val;
  });
  return { deck, cobble, block, plaster, tile, crate, hull, timber, kun };
}

// ---------------------------------------------------------------- 渔人精灵（姿势是数据）

const FISHER_INK = linOf('#1b1220');
const FISHER_COLORS = [
  '#1b1220', // 0 墨
  '#e6c87e', '#bc9852', '#836334', '#4e3a21', // 1-4 斗笠与蓑衣的草色
  '#f1c49a', '#c48a68', // 5-6 肤色
  '#46dcae', '#1ea582', '#0f6455', // 7-9 翠绿短褂（全片只有他穿这个颜色）
  '#4d5ba2', '#272d5d', // 10-11 靛蓝裤
  '#ffd68a', '#ec4a2e', '#2a1a14', // 12-14 灯笼纸亮、灯笼纸红、灯笼箍
  '#9c7a4a', '#6b5333', // 15-16 草绳、草鞋
].map(linOf);

const POSE_TABLE = Object.freeze({
  stride0: { legs: [-3, 3], bob: 0, arm: 'low', fringe: 0 },
  stride1: { legs: [0, 0], bob: 1, arm: 'low', fringe: 1 },
  stride2: { legs: [3, -3], bob: 0, arm: 'low', fringe: 0 },
  stride3: { legs: [0, 0], bob: 1, arm: 'low', fringe: -1 },
  rest0: { legs: [-1, 1], bob: 0, arm: 'low', fringe: 0 },
  rest1: { legs: [-1, 1], bob: 1, arm: 'low', fringe: 1 },
  lift0: { legs: [-2, 2], bob: 0, arm: 'up', fringe: 1 },
  lift1: { legs: [-2, 2], bob: 1, arm: 'up', fringe: 0 },
  gaze0: { legs: [-2, 2], bob: 0, arm: 'up', fringe: 1, lookUp: true },
  gaze1: { legs: [-2, 2], bob: 1, arm: 'up', fringe: -1, lookUp: true },
});

function paintFisher(poseName, blink) {
  const pose = POSE_TABLE[poseName];
  const W = FISHER_W;
  const H = FISHER_H;
  const idx = new Int8Array(W * H).fill(-1);
  const put = (x, y, c) => {
    if (x >= 0 && x < W && y >= 0 && y < H) idx[y * W + x] = c;
  };
  const rect = (x0, y0, x1, y1, c) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, c);
  };
  const lift = pose.bob; // 上半身整体上提 1 px
  const top = 8 - lift;

  // 腿：从胯到脚斜着画，前后腿用两个靛蓝深浅区分。
  const hipY = 35;
  const footY = 43;
  const legOf = (baseX, offset, shade) => {
    for (let y = hipY; y <= footY; y++) {
      const k = (y - hipY) / (footY - hipY);
      const x = Math.round(baseX + offset * k);
      const cuff = y >= footY - 2;
      rect(x, y, x + 2, y, cuff ? (y === footY ? 5 : 10) : shade);
    }
    const fx = Math.round(baseX + offset);
    rect(fx, footY + 1, fx + 3, footY + 2, 16);
  };
  legOf(11, pose.legs[0], 11);
  legOf(14, pose.legs[1], 10);

  // 身子：翠绿短褂，左亮右暗。
  for (let y = top + 13; y <= hipY; y++) {
    rect(10, y, 18, y, 8);
    put(10, y, 7);
    put(18, y, 9);
  }
  rect(12, top + 24, 18, top + 24, 15); // 草绳腰带

  // 蓑衣：披在背后与肩上，竖向草纹，下摆参差。
  for (let y = top + 11; y <= top + 25; y++) {
    const k = (y - top - 11) / 14;
    const x0 = Math.round(10 - k * 3.5);
    const x1 = Math.round(15 + k * 0.6);
    for (let x = x0; x <= x1; x++) {
      const streak = (x * 7 + Math.floor((y + pose.fringe) / 2) * 3) % 5 === 0;
      put(x, y, x === x0 ? 1 : streak ? 3 : 2);
    }
  }
  for (let x = 5; x <= 15; x++) {
    if ((x + pose.fringe) % 2 === 0) put(x, top + 26, 3);
    if ((x + pose.fringe) % 3 === 0) put(x, top + 27, 4);
  }

  // 斗笠：锥形，左亮右暗，编织纹每两行错开。
  for (let r = 0; r <= 8; r++) {
    const y = top - 2 + r;
    const half = r === 0 ? 0.6 : 1 + r * 1.32;
    const x0 = Math.round(15 - half);
    const x1 = Math.round(15 + half);
    for (let x = x0; x <= x1; x++) {
      let c = x <= 15 ? 1 : 2;
      if ((x + r) % 3 === 0 && r > 1) c = c === 1 ? 2 : 3;
      if (r === 8) c = x <= 14 ? 3 : 4;
      put(x, y, c);
    }
  }
  // 脸：笠檐下一行阴影，眼睛一个像素（眨眼时是一道肤色暗线）。
  const faceY = top + 7;
  rect(14, faceY, 19, faceY + 4, 5);
  rect(14, faceY, 19, faceY, 6);
  put(20, faceY + 2, 5);
  rect(14, faceY + 4, 15, faceY + 4, 6);
  const eyeY = faceY + (pose.lookUp ? 1 : 2);
  if (blink) rect(17, eyeY, 18, eyeY, 6);
  else put(18, eyeY, 0);

  // 拿灯的手臂与灯笼。
  const lantern = (cx, cy) => {
    rect(cx - 2, cy - 3, cx + 2, cy - 3, 14);
    for (let y = cy - 2; y <= cy + 2; y++) {
      rect(cx - 2, y, cx + 2, y, 13);
      put(cx, y, 12);
      if (Math.abs(y - cy) <= 1) put(cx - 1, y, 12);
    }
    rect(cx - 1, cy + 3, cx + 1, cy + 3, 14);
  };
  if (pose.arm === 'low') {
    for (let k = 0; k <= 5; k++) put(17 + Math.round(k * 0.6), top + 15 + k, k < 5 ? 8 : 5);
    put(21, top + 21, 14);
    lantern(22, top + 25);
  } else {
    for (let k = 0; k <= 8; k++) put(19 + Math.round(k * 0.4), top + 13 - k, k < 7 ? 8 : 5);
    put(23, top + 4, 14);
    lantern(24, top + 8 - 8);
  }

  // 1 px 外描边：紧挨精灵的透明像素取邻居色并压向墨色。
  const rgb = new Float32Array(W * H * 3);
  const alpha = new Uint8Array(W * H);
  const glow = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const c = idx[i];
    if (c < 0) continue;
    const col = FISHER_COLORS[c];
    rgb[i * 3] = col[0];
    rgb[i * 3 + 1] = col[1];
    rgb[i * 3 + 2] = col[2];
    alpha[i] = 255;
    glow[i] = c === 12 ? 1 : c === 13 ? 0.55 : 0;
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (alpha[i]) continue;
      let n = -1;
      if (x > 0 && idx[i - 1] >= 0) n = i - 1;
      else if (x < W - 1 && idx[i + 1] >= 0) n = i + 1;
      else if (y > 0 && idx[i - W] >= 0) n = i - W;
      else if (y < H - 1 && idx[i + W] >= 0) n = i + W;
      if (n < 0) continue;
      for (let k = 0; k < 3; k++) rgb[i * 3 + k] = lerp(rgb[n * 3 + k], FISHER_INK[k], 0.7);
      alpha[i] = 200;
    }
  }
  return { w: W, h: H, rgb, alpha, glow };
}

/** 对话框肖像：16×16 色号图（-1 透明），用斗笠、脸与蓑衣领口。 */
export const PORTRAIT = Object.freeze((() => {
  const P = Array.from({ length: 16 }, () => new Array(16).fill(-1));
  for (let r = 0; r < 6; r++) {
    const half = 1 + r * 1.4;
    for (let x = Math.round(7.5 - half); x <= Math.round(7.5 + half); x++) {
      if (x >= 0 && x < 16) P[r + 1][x] = r === 5 ? 3 : (x <= 7 ? 1 : 2);
    }
  }
  for (let y = 7; y <= 11; y++) for (let x = 4; x <= 11; x++) P[y][x] = 5;
  for (let x = 4; x <= 11; x++) P[7][x] = 6;
  P[9][6] = 0; P[9][10] = 0; P[11][7] = 6; P[11][8] = 6;
  for (let y = 12; y <= 15; y++) for (let x = 1; x <= 14; x++) P[y][x] = (x + y) % 3 === 0 ? 3 : 2;
  for (let y = 12; y <= 15; y++) { P[y][7] = 8; P[y][8] = 7; }
  return P.map((row) => Object.freeze(row));
})());

// ---------------------------------------------------------------- 场景

const MOON_DIR = (() => {
  const v = [-0.48, 0.74, -0.47];
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
})();
const MOON_COL = linOf('#8ea4dc');
const KUN_GLOW = linOf('#8ff0ff');
const SEA_DEEP = linOf('#0b1526');

const BOX = 0;
const ROOF = 1;
const KUN = 2;
const SPRITE = 3;

function box(x0, y0, z0, x1, y1, z1, top, side, extra = {}) {
  return { kind: BOX, x0, y0, z0, x1, y1, z1, top, side, ...extra };
}

/** 两坡顶：沿 x 方向的屋脊，凸多面体（五个半空间）。 */
function gableRoof(x0, x1, z0, z1, yBase, rise) {
  const zc = (z0 + z1) / 2;
  const hw = (z1 - z0) / 2;
  const front = [0, hw, rise];
  const back = [0, hw, -rise];
  const nf = Math.hypot(front[1], front[2]);
  const planes = [
    [0, -1, 0, -yBase],
    [-1, 0, 0, -x0],
    [1, 0, 0, x1],
    [0, front[1] / nf, front[2] / nf, (front[1] * (yBase + rise) + front[2] * zc) / nf],
    [0, back[1] / nf, back[2] / nf, (back[1] * (yBase + rise) + back[2] * zc) / nf],
  ];
  return {
    kind: ROOF, x0, x1, y0: yBase, y1: yBase + rise, z0, z1, zc, hw, rise, planes,
    slopeScale: Math.hypot(hw, rise) / hw,
  };
}

function buildHarbor() {
  const { seaY, deckY, quayY } = HARBOR;
  const prims = [];
  // 码头石岸、栈桥、端头平台。
  prims.push(box(-17, -1.4, -14, -3.0, quayY, 4.4, 'cobble', 'block'));
  prims.push(box(-3.0, 0.07, -0.95, 6.0, deckY, 0.95, 'deck', 'timber'));
  prims.push(box(4.7, 0.07, -1.95, 7.5, deckY, 1.95, 'deck', 'timber'));
  for (const x of [-1.9, 0.6, 3.0, 5.0, 7.3]) {
    for (const z of x > 4.6 ? [-1.85, 1.85] : [-0.86, 0.86]) {
      prims.push(box(x - 0.09, seaY - 0.8, z - 0.09, x + 0.09, 0.07, z + 0.09, 'timber', 'timber'));
    }
  }
  prims.push(box(7.05, deckY, 1.55, 7.3, deckY + 0.32, 1.8, 'timber', 'timber'));
  prims.push(box(7.05, deckY, -1.8, 7.3, deckY + 0.32, -1.55, 'timber', 'timber'));
  prims.push(box(1.55, deckY, 0.68, 1.75, deckY + 0.28, 0.88, 'timber', 'timber'));
  // 桥灯：灯杆、灯箱（自发光）、灯帽。
  HARBOR.posts.forEach((p, i) => {
    const y0 = deckY;
    const head = y0 + p.h;
    prims.push(box(p.x - 0.06, y0, p.z - 0.06, p.x + 0.06, head - 0.28, p.z + 0.06, 'timber', 'timber'));
    prims.push(box(p.x - 0.14, head - 0.3, p.z - 0.14, p.x + 0.14, head, p.z + 0.14, 'timber', 'timber', { glowPost: i }));
    prims.push(box(p.x - 0.19, head, p.z - 0.19, p.x + 0.19, head + 0.06, p.z + 0.19, 'timber', 'timber'));
  });
  // 码头上的三间屋：白粉墙、青瓦两坡顶、亮着的格子窗与门口红灯笼。
  for (const hs of HOUSES) {
    prims.push(box(hs.x0, quayY, hs.z0, hs.x1, quayY + hs.h, hs.z1, 'plaster', 'plaster', { house: hs }));
    prims.push(gableRoof(hs.x0 - 0.3, hs.x1 + 0.3, hs.z0 - 0.38, hs.z1 + 0.38, quayY + hs.h, hs.rise));
  }
  for (const [x, y, z] of DOOR_LANTERNS) prims.push(box(x - 0.13, y - 0.15, z - 0.13, x + 0.13, y + 0.18, z + 0.13, 'timber', 'timber', { glowRed: true }));
  // 木箱。
  for (const [x, z, s, y] of [[-4.3, -1.9, 0.72, 0], [-4.25, -1.85, 0.56, 0.72], [-5.25, -1.2, 0.6, 0], [-4.0, 2.2, 0.66, 0], [7.0, -1.45, 0.48, 0]]) {
    const base = x > 0 ? deckY : quayY;
    prims.push(box(x - s / 2, base + y, z - s / 2, x + s / 2, base + y + s, z + s / 2, 'crate', 'crate'));
  }
  // 系在栈桥前沿的小渔船：船身、船舱（舱窗亮）、桅杆。
  prims.push(box(0.3, seaY - 0.28, 1.35, 3.7, seaY + 0.34, 2.6, 'hull', 'hull'));
  prims.push(box(1.25, seaY + 0.34, 1.55, 2.45, seaY + 1.0, 2.4, 'timber', 'timber', { cabin: true }));
  return prims;
}

const STATIC = { prims: null, maps: null, moon: null };

function anyHitStatic(prims, ox, oy, oz, dx, dy, dz, maxT) {
  for (let i = 0; i < prims.length; i++) {
    const p = prims[i];
    if (p.kind === BOX) {
      if (hitBox(p, ox, oy, oz, 1 / dx, 1 / dy, 1 / dz) < maxT) return true;
    } else if (p.kind === ROOF) {
      if (hitConvex(p.planes, ox, oy, oz, dx, dy, dz) < maxT) return true;
    }
  }
  return false;
}

// 月光对静态场景的阴影：场景不动，所以按每米 24 格在水平面上烘一次，影子边缘自然是点阵台阶。
const MOON_GRID = { x0: -18, z0: -15, size: 24, nx: 40 * 24, nz: 25 * 24 };

function bakeMoonShadow(prims) {
  const { x0, z0, size, nx, nz } = MOON_GRID;
  const lit = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    const z = z0 + (j + 0.5) / size;
    for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) / size;
      let h = HARBOR.seaY;
      for (const p of prims) {
        if (x < p.x0 || x > p.x1 || z < p.z0 || z > p.z1) continue;
        if (p.kind === BOX && p.y1 > h) h = p.y1;
        else if (p.kind === ROOF) {
          const r = p.y0 + p.rise * (1 - Math.abs(z - p.zc) / p.hw);
          if (r > h) h = r;
        }
      }
      lit[j * nx + i] = anyHitStatic(prims, x, h + 0.02, z, MOON_DIR[0], MOON_DIR[1], MOON_DIR[2], 60) ? 0 : 1;
    }
  }
  return lit;
}

function staticScene() {
  if (!STATIC.prims) {
    STATIC.prims = buildHarbor();
    STATIC.maps = bakeSurfaces();
    STATIC.moon = bakeMoonShadow(STATIC.prims);
  }
  return STATIC;
}

const SPRITE_CACHE = new Map();
function fisherSprite(pose, blink) {
  const key = `${pose}|${blink ? 1 : 0}`;
  let s = SPRITE_CACHE.get(key);
  if (!s) {
    s = paintFisher(pose, blink);
    SPRITE_CACHE.set(key, s);
  }
  return s;
}

// ---------------------------------------------------------------- 求交

function hitBox(b, ox, oy, oz, ix, iy, iz) {
  let ta = (b.x0 - ox) * ix;
  let tb = (b.x1 - ox) * ix;
  let t0 = ta < tb ? ta : tb;
  let t1 = ta < tb ? tb : ta;
  ta = (b.y0 - oy) * iy;
  tb = (b.y1 - oy) * iy;
  let lo = ta < tb ? ta : tb;
  let hi = ta < tb ? tb : ta;
  if (lo > t0) t0 = lo;
  if (hi < t1) t1 = hi;
  ta = (b.z0 - oz) * iz;
  tb = (b.z1 - oz) * iz;
  lo = ta < tb ? ta : tb;
  hi = ta < tb ? tb : ta;
  if (lo > t0) t0 = lo;
  if (hi < t1) t1 = hi;
  if (t1 < t0 || t1 <= 1e-4) return Infinity;
  return t0 > 1e-4 ? t0 : Infinity;
}

let lastConvexFace = 0;
function hitConvex(planes, ox, oy, oz, dx, dy, dz) {
  let tin = -Infinity;
  let tout = Infinity;
  let face = -1;
  for (let k = 0; k < planes.length; k++) {
    const pl = planes[k];
    const den = pl[0] * dx + pl[1] * dy + pl[2] * dz;
    const dist = pl[3] - (pl[0] * ox + pl[1] * oy + pl[2] * oz);
    if (Math.abs(den) < 1e-9) {
      if (dist < 0) return Infinity;
      continue;
    }
    const t = dist / den;
    if (den < 0) {
      if (t > tin) { tin = t; face = k; }
    } else if (t < tout) tout = t;
    if (tin > tout) return Infinity;
  }
  if (tin <= 1e-4) return Infinity;
  lastConvexFace = face;
  return tin;
}

/** 绕 y 轴转过 yaw 的椭球：先把射线换到身局部（沿身 a、朝上 b、横向 c）再解二次方程。 */
function hitEllipsoid(e, ox, oy, oz, dx, dy, dz) {
  const px = ox - e.cx;
  const pz = oz - e.cz;
  const qx = (px * e.cos + pz * e.sin) / e.a;
  const qy = (oy - e.cy) / e.b;
  const qz = (-px * e.sin + pz * e.cos) / e.c;
  const ux = (dx * e.cos + dz * e.sin) / e.a;
  const uy = dy / e.b;
  const uz = (-dx * e.sin + dz * e.cos) / e.c;
  const a = ux * ux + uy * uy + uz * uz;
  const b = 2 * (qx * ux + qy * uy + qz * uz);
  const c = qx * qx + qy * qy + qz * qz - 1;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return Infinity;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t > 1e-4 ? t : Infinity;
}

/** 精灵面片求交：竖直面片过脚底点 (bx,by,bz)，法线 (nx,0,nz)。命中返回 t 并写出像素号。 */
let lastSpriteTexel = -1;
function hitCard(s, ox, oy, oz, dx, dy, dz, nx, nz, maxT) {
  const den = dx * nx + dz * nz;
  if (Math.abs(den) < 1e-7) return Infinity;
  const t = ((s.bx - ox) * nx + (s.bz - oz) * nz) / den;
  if (t <= 1e-4 || t >= maxT) return Infinity;
  const hx = ox + dx * t - s.bx;
  const hy = oy + dy * t - s.by;
  const hz = oz + dz * t - s.bz;
  const across = (hx * nz - hz * nx) / SPRITE_PX_M; // 右向量 = (nz, 0, -nx)
  let px = Math.floor(across * s.facing + s.img.w / 2);
  const py = s.img.h - 1 - Math.floor(hy / SPRITE_PX_M);
  if (px < 0 || px >= s.img.w || py < 0 || py >= s.img.h) return Infinity;
  const i = py * s.img.w + px;
  if (s.img.alpha[i] === 0) return Infinity;
  lastSpriteTexel = i;
  return t;
}

// ---------------------------------------------------------------- 每帧的光

function frameLights(st, tintPractical) {
  const lights = [];
  const t = st.t;
  HARBOR.posts.forEach((p, i) => {
    const d = lightDrive(st.posts[i]);
    if (d.power <= 0) return;
    lights.push({ x: p.x, y: HARBOR.deckY + p.h - 0.15, z: p.z + 0.18, r: tintPractical[0] * 3.8 * d.power, g: tintPractical[1] * 3.8 * d.power, b: tintPractical[2] * 3.8 * d.power, r0: 1.25, range: 8.5, casts: true });
  });
  const ld = lightDrive(st.lantern.level);
  const L = st.lantern.light;
  lights.push({ x: L[0], y: L[1], z: L[2], r: tintPractical[0] * 2.3 * ld.power, g: tintPractical[1] * 2.3 * ld.power, b: tintPractical[2] * 2.3 * ld.power, r0: 0.9, range: 6.5, casts: true });
  const red = linOf('#ff5a2c');
  for (const [x, y, z] of DOOR_LANTERNS) {
    const k = 0.9 + 0.1 * Math.sin(t * 7.1 + x);
    lights.push({ x, y: y - 0.1, z: z + 0.3, r: red[0] * k, g: red[1] * k, b: red[2] * k, r0: 0.8, range: 5, casts: false });
  }
  lights.push({ x: 1.85, y: HARBOR.seaY + 0.8, z: 2.6, r: tintPractical[0] * 0.5, g: tintPractical[1] * 0.5, b: tintPractical[2] * 0.5, r0: 0.6, range: 3.5, casts: false });
  const lit = st.kun.spots.reduce((a, b) => a + b, 0) / KUN_SPOTS.length;
  if (lit > 0) {
    const k = HARBOR.kun;
    const g = 2.4 * lit;
    lights.push({ x: k.x - 1.2, y: st.kun.y + k.ry + 0.7, z: k.z + 1.8, r: KUN_GLOW[0] * g, g: KUN_GLOW[1] * g, b: KUN_GLOW[2] * g, r0: 2.2, range: 12, casts: true });
  }
  for (const l of lights) l.range2 = l.range * l.range;
  return lights;
}

// ---------------------------------------------------------------- 场景渲染

function cameraBasis(cam) {
  const e = cam.eye;
  let fx = cam.target[0] - e[0];
  let fy = cam.target[1] - e[1];
  let fz = cam.target[2] - e[2];
  const fl = Math.hypot(fx, fy, fz);
  fx /= fl; fy /= fl; fz /= fl;
  let rx = -fz;
  let rz = fx;
  const rl = Math.hypot(rx, rz);
  rx /= rl; rz /= rl;
  const ux = -rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy;
  return { e, f: [fx, fy, fz], r: [rx, 0, rz], u: [ux, uy, uz] };
}

function screenBounds(p, vp, W, H) {
  const xs = [p.x0, p.x1];
  const ys = [p.y0, p.y1];
  const zs = [p.z0, p.z1];
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const x of xs) for (const y of ys) for (const z of zs) {
    const q = projectPerspective([x, y, z], vp, W, H);
    if (q.w <= 1e-3) return [0, 0, W - 1, H - 1];
    if (q.x < x0) x0 = q.x;
    if (q.x > x1) x1 = q.x;
    if (q.y < y0) y0 = q.y;
    if (q.y > y1) y1 = q.y;
  }
  return [Math.floor(x0) - 2, Math.floor(y0) - 2, Math.ceil(x1) + 2, Math.ceil(y1) + 2];
}

const TILE = 16;

/**
 * 画出不带界面字的场景，返回线性 HDR 颜色、视深与投影矩阵。
 * 纯函数（同样的 state 与尺寸得到同样的结果），可在 Node 里小尺寸跑。
 */
export function renderHarbor(st, W, H) {
  const p = st.params;
  const S = staticScene();
  const dens = p.texelDensity;
  const ambient = linOf(p.ambientTint);
  const practical = linOf(p.practicalTint);
  const lights = frameLights(st, practical);
  const cam = st.cam;
  const B = cameraBasis(cam);
  const tanY = Math.tan((cam.fov * Math.PI) / 360);
  const tanX = tanY * (W / H);
  const view = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const proj = mat4.perspective(cam.fov, W / H, 0.3, 400);
  const vp = mat4.mul(proj, view);
  const t = st.t;

  // 动态图元：鲲身、鲲尾与渔人。
  const kc = HARBOR.kun;
  const kunPart = (along, up, a, b, c) => {
    const [cx, cz] = kunToWorld(along, 0);
    const cos = Math.cos(kc.yaw);
    const sin = Math.sin(kc.yaw);
    const ex = Math.hypot(a * cos, c * sin);
    const ez = Math.hypot(a * sin, c * cos);
    const cy = st.kun.y + up;
    return { kind: KUN, cx, cy, cz, a, b, c, cos, sin, x0: cx - ex, x1: cx + ex, y0: cy - b, y1: cy + b, z0: cz - ez, z1: cz + ez };
  };
  const kun = kunPart(0, 0, kc.len, kc.ry, kc.half);
  // 尾鳍：鱼尾竖着出水，是一片薄而高的椭球。
  const fluke = kunPart(-kc.len - 0.1, 0.85, 0.6, 1.05, 0.13);
  const img = fisherSprite(st.fisher.pose, st.fisher.blink);
  const fp = st.fisher.pos;
  const fisher = { kind: SPRITE, bx: fp[0], by: fp[1], bz: fp[2], img, facing: st.fisher.facing,
    nx: st.toLens[0], nz: st.toLens[2] };
  const halfW = (img.w / 2) * SPRITE_PX_M;
  fisher.x0 = fp[0] - halfW; fisher.x1 = fp[0] + halfW;
  fisher.z0 = fp[2] - halfW; fisher.z1 = fp[2] + halfW;
  fisher.y0 = fp[1]; fisher.y1 = fp[1] + img.h * SPRITE_PX_M;
  const prims = S.prims.concat(st.kun.rise > 0.001 ? [kun, fluke, fisher] : [fisher]);

  // 投影包围盒分块：每 16×16 像素一格只测落在格里的图元。
  const tilesX = Math.ceil(W / TILE);
  const tilesY = Math.ceil(H / TILE);
  const bins = Array.from({ length: tilesX * tilesY }, () => []);
  prims.forEach((pr, idx) => {
    const [a, b, c, d] = screenBounds(pr, vp, W, H);
    const tx0 = clamp(Math.floor(a / TILE), 0, tilesX - 1);
    const tx1 = clamp(Math.floor(c / TILE), 0, tilesX - 1);
    const ty0 = clamp(Math.floor(b / TILE), 0, tilesY - 1);
    const ty1 = clamp(Math.floor(d / TILE), 0, tilesY - 1);
    if (c < 0 || a >= W || d < 0 || b >= H) return;
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) bins[ty * tilesX + tx].push(idx);
  });

  // 精灵影卡：对每盏会投影的灯，把精灵转成正对这盏灯的面片来测遮挡。
  const shadowCards = lights.filter((l) => l.casts).map((l) => {
    let nx = l.x - fp[0];
    let nz = l.z - fp[2];
    const nl = Math.hypot(nx, nz) || 1;
    nx /= nl; nz /= nl;
    return { light: l, nx, nz };
  });
  let mnx = MOON_DIR[0];
  let mnz = MOON_DIR[2];
  const mnl = Math.hypot(mnx, mnz);
  mnx /= mnl; mnz /= mnl;
  const shadowProbe = { bx: fp[0], by: fp[1], bz: fp[2], img, facing: 1 };

  const spriteBlocks = (px, py, pz, lx, ly, lz, nx, nz, directional) => {
    // 从受光点朝灯的线段与影卡相交且落在不透明像素上 → 挡住。
    const dx = directional ? lx : lx - px;
    const dy = directional ? ly : ly - py;
    const dz = directional ? lz : lz - pz;
    const reach = directional ? 40 : 1;
    const t2 = hitCard(shadowProbe, px, py, pz, dx, dy, dz, nx, nz, reach);
    return t2 < reach;
  };

  const sky = [ambient[0] * 2.3, ambient[1] * 2.3, ambient[2] * 2.3];
  const ground = [ambient[0] * 0.5 + 0.004, ambient[1] * 0.4 + 0.003, ambient[2] * 0.3 + 0.003];
  const fog = [ambient[0] * 0.85, ambient[1] * 0.9, ambient[2] * 1.05];
  const fogNear = st.focus.dist * 0.62;
  const fogDensity = 0.034;
  const moonK = 0.5;
  const moonR = MOON_COL[0] * moonK;
  const moonG = MOON_COL[1] * moonK;
  const moonB = MOON_COL[2] * moonK;
  const spotsWorld = KUN_SPOTS.map(([along, side], i) => [...kunToWorld(along, side), st.kun.spots[i], along, side]);
  const spotsLit = st.kun.spots.reduce((sum, v) => sum + v, 0) / KUN_SPOTS.length;
  const postEmit = st.posts.map((lv) => lightDrive(lv).power);
  const lanternEmit = lightDrive(st.lantern.level).power;

  const hdr = new Float32Array(W * H * 3);
  const depth = new Float32Array(W * H);
  const irr = [0, 0, 0];

  // 漫反射受光：半球环境 + 月光（静态影图 + 精灵影） + 点光源（精灵影）。
  const gather = (px, py, pz, nx, ny, nz, moonLit, onSprite = false) => {
    const hemi = 0.5 + 0.5 * ny;
    irr[0] = ground[0] + (sky[0] - ground[0]) * hemi;
    irr[1] = ground[1] + (sky[1] - ground[1]) * hemi;
    irr[2] = ground[2] + (sky[2] - ground[2]) * hemi;
    const ndm = nx * MOON_DIR[0] + ny * MOON_DIR[1] + nz * MOON_DIR[2];
    if (ndm > 0 && moonLit && (onSprite || !spriteBlocks(px, py, pz, MOON_DIR[0], MOON_DIR[1], MOON_DIR[2], mnx, mnz, true))) {
      irr[0] += moonR * ndm;
      irr[1] += moonG * ndm;
      irr[2] += moonB * ndm;
    }
    for (let k = 0; k < lights.length; k++) {
      const L = lights[k];
      const lx = L.x - px;
      const ly = L.y - py;
      const lz = L.z - pz;
      const d2 = lx * lx + ly * ly + lz * lz;
      if (d2 > L.range2) continue;
      const d = Math.sqrt(d2);
      let ndl = (nx * lx + ny * ly + nz * lz) / d;
      if (onSprite) ndl = (ndl + 0.5) / 1.5; // 精灵用包裹光照，背后的灯也能勾出一点
      if (ndl <= 0) continue;
      const q = d2 / L.range2;
      const win = (1 - q * q) * (1 - q * q);
      let att = (ndl * win) / (1 + d2 / (L.r0 * L.r0));
      if (att < 1e-4) continue;
      if (L.casts && !onSprite) {
        for (let c = 0; c < shadowCards.length; c++) {
          const sc = shadowCards[c];
          if (sc.light === L && spriteBlocks(px, py, pz, L.x, L.y, L.z, sc.nx, sc.nz, false)) { att = 0; break; }
        }
      }
      irr[0] += L.r * att;
      irr[1] += L.g * att;
      irr[2] += L.b * att;
    }
  };

  const moonLitAt = (x, z) => {
    const i = Math.floor((x - MOON_GRID.x0) * MOON_GRID.size);
    const j = Math.floor((z - MOON_GRID.z0) * MOON_GRID.size);
    if (i < 0 || j < 0 || i >= MOON_GRID.nx || j >= MOON_GRID.nz) return true;
    return S.moon[j * MOON_GRID.nx + i] === 1;
  };

  const texel = (map, u, v) => {
    const s = map.size;
    const o = (wrap(v, s) * s + wrap(u, s)) * 3;
    return o;
  };

  const ex = B.e[0];
  const ey = B.e[1];
  const ez = B.e[2];
  const seaY = HARBOR.seaY;

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const cand = bins[ty * tilesX + tx].map((i) => prims[i]);
      const yEnd = Math.min(H, (ty + 1) * TILE);
      const xEnd = Math.min(W, (tx + 1) * TILE);
      for (let py = ty * TILE; py < yEnd; py++) {
        const sy = (1 - ((py + 0.5) / H) * 2) * tanY;
        for (let px = tx * TILE; px < xEnd; px++) {
          const sx = (((px + 0.5) / W) * 2 - 1) * tanX;
          let dx = B.f[0] + B.r[0] * sx + B.u[0] * sy;
          let dy = B.f[1] + B.r[1] * sx + B.u[1] * sy;
          let dz = B.f[2] + B.r[2] * sx + B.u[2] * sy;
          const dl = Math.hypot(dx, dy, dz);
          dx /= dl; dy /= dl; dz /= dl;
          const ix = 1 / dx;
          const iy = 1 / dy;
          const iz = 1 / dz;

          let best = dy < 0 ? (seaY - ey) / dy : Infinity;
          let hit = null;
          let face = -1;
          let spriteTexel = -1;
          for (let c = 0; c < cand.length; c++) {
            const pr = cand[c];
            let tt;
            if (pr.kind === BOX) tt = hitBox(pr, ex, ey, ez, ix, iy, iz);
            else if (pr.kind === ROOF) tt = hitConvex(pr.planes, ex, ey, ez, dx, dy, dz);
            else if (pr.kind === KUN) tt = hitEllipsoid(pr, ex, ey, ez, dx, dy, dz);
            else tt = hitCard(pr, ex, ey, ez, dx, dy, dz, pr.nx, pr.nz, best);
            if (tt < best) {
              best = tt;
              hit = pr;
              if (pr.kind === ROOF) face = lastConvexFace;
              if (pr.kind === SPRITE) spriteTexel = lastSpriteTexel;
            }
          }

          const o = (py * W + px) * 3;
          if (best === Infinity) {
            // 天空：只在极高仰角时才看得到，给雾色往上渐暗。
            const k = clamp(dy * 3, 0, 1);
            hdr[o] = fog[0] * (1 - k * 0.6);
            hdr[o + 1] = fog[1] * (1 - k * 0.6);
            hdr[o + 2] = fog[2] * (1 - k * 0.5);
            depth[py * W + px] = 400;
            continue;
          }
          const hx = ex + dx * best;
          const hy = ey + dy * best;
          const hz = ez + dz * best;
          let cr = 0; let cg = 0; let cb = 0;

          if (hit === null) {
            // 海面：按 12 格/米台阶取样的起伏法线，灯与月的高光自然拉成朝镜头的光柱。
            const wq = dens * 0.5;
            const qx = (Math.floor(hx * wq) + 0.5) / wq;
            const qz = (Math.floor(hz * wq) + 0.5) / wq;
            const a1 = qx * 1.7 + qz * 0.6 + t * 1.3;
            const a2 = -qx * 0.8 + qz * 2.3 + t * 1.7;
            const a3 = qx * 3.1 + qz * 1.9 - t * 2.1;
            let h = 0.5 * Math.sin(a1) + 0.35 * Math.sin(a2) + 0.25 * Math.sin(a3);
            let gx = 0.85 * Math.cos(a1) - 0.28 * Math.cos(a2) + 0.775 * Math.cos(a3);
            let gz = 0.3 * Math.cos(a1) + 0.805 * Math.cos(a2) + 0.475 * Math.cos(a3);
            const jit = hash2d(Math.floor(hx * wq), Math.floor(hz * wq), 91) - 0.5;
            gx += jit * 1.6;
            gz -= jit * 1.1;
            // 鲲浮出时的一圈圈涟漪与贴水白沫。
            let foam = 0;
            if (st.kun.rise > 0.001) {
              const lx0 = qx - kc.x;
              const lz0 = qz - kc.z;
              const re = Math.hypot((lx0 * kun.cos + lz0 * kun.sin) / kc.len, (-lx0 * kun.sin + lz0 * kun.cos) / kc.half);
              const s = (seaY - st.kun.y) / kc.ry;
              const waterline = Math.abs(s) < 1 ? Math.sqrt(1 - s * s) : 0;
              const age = st.kun.ringAge;
              const ring = Math.sin((re - waterline - age * 0.55) * 16) * Math.exp(-Math.max(0, re - waterline) * 1.8) * (1 - st.kun.rise * 0.5);
              h += ring * 0.9;
              const rl = Math.hypot(lx0, lz0) || 1;
              gx += ring * 2.2 * (lx0 / rl);
              gz += ring * 2.2 * (lz0 / rl);
              const band = re - waterline;
              if (waterline > 0 && band > -0.02 && band < 0.07 + 0.05 * Math.sin(t * 3 + qx)) {
                foam = BAYER_4X4[((Math.floor(hz * wq) & 3) << 2) | (Math.floor(hx * wq) & 3)] < 0.75 ? 1 : 0;
              }
            }
            const slope = 0.05;
            let nx = -gx * slope;
            let nz = -gz * slope;
            const nl = Math.hypot(nx, 1, nz);
            nx /= nl;
            const ny = 1 / nl;
            nz /= nl;
            const crest = h > 0.82 ? 1 : 0;
            const vx = -dx; const vy = -dy; const vz = -dz;
            const moonLit = moonLitAt(hx, hz);
            gather(hx, hy, hz, 0, 1, 0, moonLit);
            const alb = crest ? 0.06 : 0.025;
            cr = SEA_DEEP[0] * 0.25 + irr[0] * (alb + foam * 0.35);
            cg = SEA_DEEP[1] * 0.25 + irr[1] * (alb + foam * 0.35);
            cb = SEA_DEEP[2] * 0.25 + irr[2] * (alb + foam * 0.35);
            // 天光反射（掠射时更强）。
            const fres = 0.02 + 0.98 * (1 - Math.max(0, nx * vx + ny * vy + nz * vz)) ** 5;
            cr += sky[0] * fres * 0.9;
            cg += sky[1] * fres * 0.9;
            cb += sky[2] * fres * 0.9;
            // 月亮的碎光路。
            if (moonLit) {
              let hxv = vx + MOON_DIR[0]; let hyv = vy + MOON_DIR[1]; let hzv = vz + MOON_DIR[2];
              const hl = Math.hypot(hxv, hyv, hzv);
              hxv /= hl; hyv /= hl; hzv /= hl;
              // 月光只留稀疏碎光：逆光机位下宽高光会把整片海洗成白雾。
              const sp = Math.max(0, nx * hxv + ny * hyv + nz * hzv) ** 280 * 1.1;
              cr += moonR * sp; cg += moonG * sp; cb += moonB * sp;
            }
            for (let k = 0; k < lights.length; k++) {
              const L = lights[k];
              let lx = L.x - hx; let ly = L.y - hy; let lz = L.z - hz;
              const d2 = lx * lx + ly * ly + lz * lz;
              const d = Math.sqrt(d2);
              lx /= d; ly /= d; lz /= d;
              let hxv = vx + lx; let hyv = vy + ly; let hzv = vz + lz;
              const hl = Math.hypot(hxv, hyv, hzv);
              hxv /= hl; hyv /= hl; hzv /= hl;
              const sp = Math.max(0, nx * hxv + ny * hyv + nz * hzv) ** 160 * 0.28 / (1 + d2 / 30);
              cr += L.r * sp; cg += L.g * sp; cb += L.b * sp;
            }
            // 还没完全浮出的鲲在水下透出暗影与背上光点。
            if (st.kun.rise > 0.001) {
              const tk = hitEllipsoid(kun, ex, ey, ez, dx, dy, dz);
              if (tk < Infinity) {
                const under = (ey + dy * tk - seaY);
                const kx2 = ex + dx * tk;
                const kz2 = ez + dz * tk;
                const fade = clamp(1 + under / 1.1, 0, 1);
                cr *= 1 - 0.55 * fade; cg *= 1 - 0.45 * fade; cb *= 1 - 0.35 * fade;
                for (const [sx2, sz2, lv] of spotsWorld) {
                  if (lv <= 0) continue;
                  const dd = Math.hypot(kx2 - sx2, kz2 - sz2);
                  if (dd < 0.55) {
                    const g = lv * fade * (1 - dd / 0.55) ** 2 * 1.6;
                    cr += KUN_GLOW[0] * g; cg += KUN_GLOW[1] * g; cb += KUN_GLOW[2] * g;
                  }
                }
              }
            }
          } else if (hit.kind === SPRITE) {
            // 精灵：包裹光照 + 前方冷色补光，受光封顶为固有色的 1.35 倍加自发光。
            const im = hit.img;
            const ar = im.rgb[spriteTexel * 3];
            const ag = im.rgb[spriteTexel * 3 + 1];
            const ab = im.rgb[spriteTexel * 3 + 2];
            gather(hx, hy, hz, hit.nx * 0.94, 0.33, hit.nz * 0.94, true, true);
            const fill = 0.16;
            let lr = ar * (irr[0] + ambient[0] * fill * 6);
            let lg = ag * (irr[1] + ambient[1] * fill * 6);
            let lb = ab * (irr[2] + ambient[2] * fill * 6);
            const em = im.glow[spriteTexel] * lanternEmit * 2.6;
            lr = Math.min(lr, ar * 1.35) + em * practical[0];
            lg = Math.min(lg, ag * 1.35) + em * practical[1] * 0.85;
            lb = Math.min(lb, ab * 1.35) + em * practical[2] * 0.7;
            cr = lr; cg = lg; cb = lb;
          } else {
            let nx = 0; let ny = 0; let nz = 0;
            let map = null;
            let u = 0; let v = 0;
            let er = 0; let eg = 0; let eb = 0;
            let tint = 1;
            if (hit.kind === KUN) {
              const px0 = hx - hit.cx;
              const pz0 = hz - hit.cz;
              const la = px0 * hit.cos + pz0 * hit.sin;
              const lc = -px0 * hit.sin + pz0 * hit.cos;
              const na = la / (hit.a * hit.a);
              const nc = lc / (hit.c * hit.c);
              nx = na * hit.cos - nc * hit.sin;
              ny = (hy - hit.cy) / (hit.b * hit.b);
              nz = na * hit.sin + nc * hit.cos;
              const nl = Math.hypot(nx, ny, nz);
              nx /= nl; ny /= nl; nz /= nl;
              map = S.maps.kun;
              u = Math.floor(la * dens);
              v = Math.floor(lc * dens);
              for (const [sx2, sz2, lv] of spotsWorld) {
                if (lv <= 0) continue;
                const dd = Math.hypot(hx - sx2, hz - sz2);
                if (dd < 0.62) {
                  const core = dd < 0.17 ? 2.6 : 0;
                  const halo = (1 - dd / 0.62) ** 2 * 0.9;
                  er += KUN_GLOW[0] * lv * (core + halo);
                  eg += KUN_GLOW[1] * lv * (core + halo);
                  eb += KUN_GLOW[2] * lv * (core + halo);
                }
              }
              // 湿背：贴水处更暗；轮廓上一道冷光边让身形和尾鳍在夜里读得出。
              tint = 0.8 + 0.4 * clamp((hy - seaY) / 0.6, 0, 1);
              const rim = (1 - Math.abs(nx * dx + ny * dy + nz * dz)) ** 3 * (0.12 + 0.5 * spotsLit);
              er += KUN_GLOW[0] * rim; eg += KUN_GLOW[1] * rim; eb += KUN_GLOW[2] * rim;
            } else if (hit.kind === ROOF) {
              const pl = hit.planes[face];
              nx = pl[0]; ny = pl[1]; nz = pl[2];
              if (face >= 3) {
                map = S.maps.tile;
                u = Math.floor(hx * dens);
                v = Math.floor(Math.abs(hz - hit.zc) * hit.slopeScale * dens);
              } else if (face >= 1) {
                map = S.maps.plaster;
                u = Math.floor(hz * dens);
                v = Math.floor(-hy * dens);
              } else {
                map = S.maps.timber;
                u = Math.floor(hx * dens);
                v = Math.floor(hz * dens);
                tint = 0.4;
              }
            } else {
              // 箱体：由进入面得法线，贴图按世界坐标平面投影，保证每米格数处处一致。
              const ax = Math.min(Math.abs(hx - hit.x0), Math.abs(hx - hit.x1));
              const ay = Math.min(Math.abs(hy - hit.y0), Math.abs(hy - hit.y1));
              const az = Math.min(Math.abs(hz - hit.z0), Math.abs(hz - hit.z1));
              if (ay <= ax && ay <= az) {
                ny = Math.abs(hy - hit.y1) < Math.abs(hy - hit.y0) ? 1 : -1;
                u = Math.floor(hx * dens); v = Math.floor(hz * dens);
              } else if (ax <= az) {
                nx = Math.abs(hx - hit.x1) < Math.abs(hx - hit.x0) ? 1 : -1;
                u = Math.floor(hz * dens); v = Math.floor(-hy * dens);
              } else {
                nz = Math.abs(hz - hit.z1) < Math.abs(hz - hit.z0) ? 1 : -1;
                u = Math.floor(hx * dens); v = Math.floor(-hy * dens);
              }
              map = S.maps[ny > 0 ? hit.top : hit.side];
              if (ny < 0) tint = 0.5;
              if (hit.glowPost !== undefined && ny === 0) {
                // 灯箱：没点亮是暗玻璃，点亮后是暖光窗格。
                const k = postEmit[hit.glowPost];
                const pane = (wrap(u, 3) !== 0 && wrap(v, 4) !== 0) ? 1 : 0.25;
                er = practical[0] * k * 3.2 * pane;
                eg = practical[1] * k * 3.0 * pane;
                eb = practical[2] * k * 2.6 * pane;
                tint = 0.35;
              } else if (hit.glowRed !== undefined) {
                const red = (wrap(v, 3) === 0) ? 0.35 : 1;
                er = 2.2 * red; eg = 0.42 * red; eb = 0.16 * red;
              } else if (hit.cabin && nx > 0.5 && hy > HARBOR.seaY + 0.55 && hy < HARBOR.seaY + 0.85 && hz > 1.7 && hz < 2.25) {
                er = practical[0] * 1.6; eg = practical[1] * 1.5; eb = practical[2] * 1.2;
              } else if (hit.house && nz > 0.5) {
                const hs = hit.house;
                const lu = hx - hs.x0;
                const lv = hy - HARBOR.quayY;
                const inWin = hs.windows.some(([a, b]) => lu > a && lu < b) && lv > 0.95 && lv < 1.65;
                const inDoor = hs.door && lu > hs.door[0] && lu < hs.door[1] && lv < 1.75;
                if (inWin) {
                  // 格子窗：木棂暗、窗纸亮。
                  const mull = wrap(u, 4) === 0 || wrap(v, 4) === 0;
                  const k = mull ? 0.05 : 1.15 + 0.15 * hash2d(u, v, 3);
                  er = practical[0] * k * 1.5; eg = practical[1] * k * 1.25; eb = practical[2] * k * 0.9;
                  tint = 0.2;
                } else if (inDoor) {
                  map = S.maps.timber;
                  tint = 0.6;
                }
              }
              if (hit.house && hy < HARBOR.quayY + 0.3 && ny === 0) {
                map = S.maps.block;
                tint *= 0.7;
              }
              if (map === S.maps.block && hy < seaY + 0.45) tint *= 0.55 + 0.45 * clamp((hy - seaY) / 0.45, 0, 1);
            }
            const ti = texel(map, u, v);
            const ar = map.data[ti] * tint;
            const ag = map.data[ti + 1] * tint;
            const ab = map.data[ti + 2] * tint;
            gather(hx + nx * 0.01, hy + ny * 0.01, hz + nz * 0.01, nx, ny, nz, ny > 0.5 ? moonLitAt(hx, hz) : true);
            cr = ar * irr[0] + er;
            cg = ag * irr[1] + eg;
            cb = ab * irr[2] + eb;
          }

          // 距离雾：主体附近清楚，越远越沉进冷雾。
          const zView = best * (dx * B.f[0] + dy * B.f[1] + dz * B.f[2]);
          const fd = Math.max(0, best - fogNear) * fogDensity;
          const fogK = 1 - Math.exp(-fd * fd);
          hdr[o] = cr + (fog[0] - cr) * fogK;
          hdr[o + 1] = cg + (fog[1] - cg) * fogK;
          hdr[o + 2] = cb + (fog[2] - cb) * fogK;
          depth[py * W + px] = zView;
        }
      }
    }
  }

  // 灯晕：每个光源一个加色光斑，被前景挡住的不画。
  const glows = [];
  HARBOR.posts.forEach((pp, i) => {
    const d = lightDrive(st.posts[i]);
    if (d.power > 0) glows.push({ x: pp.x, y: HARBOR.deckY + pp.h - 0.15, z: pp.z, col: practical, a: d.glowAlpha, r: 0.62 * d.glowScale });
  });
  {
    const d = lightDrive(st.lantern.level);
    const L = st.lantern.pos;
    // 提灯的灯晕收小收淡：灯贴着脸，晕太大会把精灵的五官洗掉。
    glows.push({ x: L[0], y: L[1], z: L[2], col: practical, a: d.glowAlpha * 0.55, r: 0.42 * d.glowScale });
  }
  for (const [x, y, z] of DOOR_LANTERNS) glows.push({ x, y, z, col: [1, 0.25, 0.1], a: 0.5, r: 0.55 });
  spotsWorld.forEach(([x, z, lv, along, side]) => {
    if (lv <= 0) return;
    const yTop = st.kun.y + kc.ry * Math.sqrt(Math.max(0, 1 - (along / kc.len) ** 2 - (side / kc.half) ** 2));
    glows.push({ x, y: Math.max(yTop, seaY), z, col: KUN_GLOW, a: lv * 0.55, r: 0.45 });
  });
  for (const g of glows) {
    const q = projectPerspective([g.x, g.y, g.z], vp, W, H);
    if (!q.visible || q.w <= 0.3) continue;
    const cx = Math.round(q.x);
    const cy = Math.round(q.y);
    if (cx >= 0 && cy >= 0 && cx < W && cy < H && depth[cy * W + cx] < q.w - 0.5) continue;
    const rad = (g.r * H) / (2 * tanY * q.w);
    const R = Math.ceil(rad * 2.2);
    for (let y = Math.max(0, cy - R); y < Math.min(H, cy + R); y++) {
      for (let x = Math.max(0, cx - R); x < Math.min(W, cx + R); x++) {
        const rr = Math.hypot(x - q.x, y - q.y) / rad;
        if (rr > 2.2) continue;
        const k = g.a * (Math.exp(-rr * rr * 2.2) * 1.4 + Math.max(0, 1 - rr / 2.2) ** 3 * 0.35);
        const o = (y * W + x) * 3;
        hdr[o] += g.col[0] * k;
        hdr[o + 1] += g.col[1] * k;
        hdr[o + 2] += g.col[2] * k;
      }
    }
  }

  // 鲲浮出后从水里升起的发光小点：逐帧滑动，不按张步进。
  if (st.kun.rise > 0.05) {
    for (let i = 0; i < 46; i++) {
      const a = hash1d(i, 5) * Math.PI * 2;
      const rr = 1.05 + hash1d(i, 9) * 0.8;
      const life = (t * (0.25 + hash1d(i, 3) * 0.2) + hash1d(i, 4)) % 1;
      const [bx, bz] = kunToWorld(Math.cos(a) * kc.len * rr, Math.sin(a) * kc.half * rr);
      const wx = bx + Math.sin(t * 0.7 + i) * 0.15;
      const wz = bz;
      const wy = seaY + life * 2.4;
      const q = projectPerspective([wx, wy, wz], vp, W, H);
      if (!q.visible) continue;
      const cx = Math.floor(q.x);
      const cy = Math.floor(q.y);
      if (cx < 1 || cy < 1 || cx >= W - 2 || cy >= H - 2 || depth[cy * W + cx] < q.w - 0.4) continue;
      const k = Math.sin(life * Math.PI) * st.kun.rise * 1.4;
      const s = q.w < 14 ? 2 : 1;
      for (let y = cy; y < cy + s; y++) for (let x = cx; x < cx + s; x++) {
        const o = (y * W + x) * 3;
        hdr[o] += KUN_GLOW[0] * k; hdr[o + 1] += KUN_GLOW[1] * k; hdr[o + 2] += KUN_GLOW[2] * k;
      }
    }
  }

  return { hdr, depth, vp };
}

// ---------------------------------------------------------------- 后期：移轴景深、泛光、调色

function halve(src, w, h) {
  const w2 = Math.max(1, w >> 1);
  const h2 = Math.max(1, h >> 1);
  const out = new Float32Array(w2 * h2 * 3);
  for (let y = 0; y < h2; y++) {
    const y0 = Math.min(h - 1, y * 2);
    const y1 = Math.min(h - 1, y * 2 + 1);
    for (let x = 0; x < w2; x++) {
      const x0 = Math.min(w - 1, x * 2);
      const x1 = Math.min(w - 1, x * 2 + 1);
      const o = (y * w2 + x) * 3;
      for (let c = 0; c < 3; c++) {
        out[o + c] = (src[(y0 * w + x0) * 3 + c] + src[(y0 * w + x1) * 3 + c] + src[(y1 * w + x0) * 3 + c] + src[(y1 * w + x1) * 3 + c]) * 0.25;
      }
    }
  }
  return { w: w2, h: h2, d: out };
}

function tent(level) {
  const { w, h, d } = level;
  const tmp = new Float32Array(d.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const xl = Math.max(0, x - 1);
      const xr = Math.min(w - 1, x + 1);
      for (let c = 0; c < 3; c++) {
        tmp[(y * w + x) * 3 + c] = (d[(y * w + xl) * 3 + c] + 2 * d[(y * w + x) * 3 + c] + d[(y * w + xr) * 3 + c]) * 0.25;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    const yu = Math.max(0, y - 1);
    const yd = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        d[(y * w + x) * 3 + c] = (tmp[(yu * w + x) * 3 + c] + 2 * tmp[(y * w + x) * 3 + c] + tmp[(yd * w + x) * 3 + c]) * 0.25;
      }
    }
  }
  return level;
}

/** 逐级减半再做 1-2-1 模糊，得到半径约 2、4、8、16 像素的四层。 */
function blurLadder(src, w, h, depthLevels = 4) {
  const levels = [{ w, h, d: src }];
  for (let k = 1; k <= depthLevels; k++) levels.push(tent(halve(levels[k - 1].d, levels[k - 1].w, levels[k - 1].h)));
  return levels;
}

function sampleLevel(L, fx, fy, out) {
  const x = clamp(fx - 0.5, 0, L.w - 1);
  const y = clamp(fy - 0.5, 0, L.h - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(L.w - 1, x0 + 1);
  const y1 = Math.min(L.h - 1, y0 + 1);
  const ax = x - x0;
  const ay = y - y0;
  const d = L.d;
  for (let c = 0; c < 3; c++) {
    const a = d[(y0 * L.w + x0) * 3 + c] * (1 - ax) + d[(y0 * L.w + x1) * 3 + c] * ax;
    const b = d[(y1 * L.w + x0) * 3 + c] * (1 - ax) + d[(y1 * L.w + x1) * 3 + c] * ax;
    out[c] = a * (1 - ay) + b * ay;
  }
}

/** 移轴量：焦带内为零，带外按羽化区平滑升到满值（以 720 高为准，按画面高度缩放）。 */
export function tiltCoc(yNorm, center, half, maxPx, H) {
  const off = Math.abs(yNorm - center);
  const k = smoothstep(half, half + 0.3, off);
  return maxPx * (H / 720) * k * k;
}

/** 深度景深与移轴共用一个模糊半径：取两者较大者，再按半径在模糊梯子上插值。 */
export function focusBlend(hdr, depth, W, H, opts) {
  const { center, half, maxPx, focus, aperture } = opts;
  const ladder = blurLadder(hdr, W, H, 4);
  const out = new Float32Array(hdr.length);
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  const capPx = Math.max(maxPx, 1) * (H / 720) * 1.25;
  for (let y = 0; y < H; y++) {
    const tc = tiltCoc((y + 0.5) / H, center, half, maxPx, H);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      let coc = tc;
      if (depth) {
        const z = Math.max(0.3, depth[i]);
        const dc = Math.abs(1 / focus - 1 / z) * aperture * (H / 720);
        if (dc > coc) coc = dc;
      }
      if (coc > capPx) coc = capPx;
      const lv = coc < 0.35 ? 0 : clamp(Math.log2(1 + coc), 0, 4);
      const o = i * 3;
      if (lv <= 0) {
        out[o] = hdr[o]; out[o + 1] = hdr[o + 1]; out[o + 2] = hdr[o + 2];
        continue;
      }
      const k0 = Math.floor(lv);
      const fr = lv - k0;
      if (k0 === 0) {
        a[0] = hdr[o]; a[1] = hdr[o + 1]; a[2] = hdr[o + 2];
      } else {
        const L = ladder[k0];
        sampleLevel(L, ((x + 0.5) * L.w) / W, ((y + 0.5) * L.h) / H, a);
      }
      if (fr > 0 && k0 < 4) {
        const L = ladder[k0 + 1];
        sampleLevel(L, ((x + 0.5) * L.w) / W, ((y + 0.5) * L.h) / H, b);
        out[o] = a[0] + (b[0] - a[0]) * fr;
        out[o + 1] = a[1] + (b[1] - a[1]) * fr;
        out[o + 2] = a[2] + (b[2] - a[2]) * fr;
      } else {
        out[o] = a[0]; out[o + 1] = a[1]; out[o + 2] = a[2];
      }
    }
  }
  return out;
}

/** 泛光：高于阈值的部分逐级模糊后加回。 */
function addBloom(img, W, H, gain, threshold) {
  if (gain <= 0) return img;
  const bright = new Float32Array(img.length);
  for (let i = 0; i < img.length; i += 3) {
    const l = 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2];
    const k = l > threshold ? (l - threshold) / l : 0;
    bright[i] = img[i] * k; bright[i + 1] = img[i + 1] * k; bright[i + 2] = img[i + 2] * k;
  }
  const ladder = blurLadder(bright, W, H, 5);
  const weights = [0, 0.5, 0.7, 0.8, 0.7, 0.55];
  const tmp = [0, 0, 0];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      for (let k = 1; k < ladder.length; k++) {
        const L = ladder[k];
        sampleLevel(L, ((x + 0.5) * L.w) / W, ((y + 0.5) * L.h) / H, tmp);
        const wgt = weights[k] * gain;
        img[o] += tmp[0] * wgt; img[o + 1] += tmp[1] * wgt; img[o + 2] += tmp[2] * wgt;
      }
    }
  }
  return img;
}

const INK_FLOOR = linOf('#140c14');

/** 色调映射（胶片肩部）+ 暗角 + 饱和对比 + 暗部抬到暖墨色而不是纯黑。 */
function toDisplay(img, W, H, out, { exposure = 1.15, vignette = 0.6, sat = 1.12, contrast = 0.12 } = {}) {
  for (let y = 0; y < H; y++) {
    const vy = (y + 0.5) / H - 0.5;
    for (let x = 0; x < W; x++) {
      const vx = ((x + 0.5) / W - 0.5) * (W / H) * 0.62;
      const r2 = vx * vx + vy * vy;
      const vig = 1 - vignette * Math.min(1, (r2 * 2.6) ** 1.3);
      const i = y * W + x;
      const o = i * 3;
      const q = i * 4;
      let r = img[o] * exposure * vig;
      let g = img[o + 1] * exposure * vig;
      let b = img[o + 2] * exposure * vig;
      r = (r * (2.51 * r + 0.03)) / (r * (2.43 * r + 0.59) + 0.14);
      g = (g * (2.51 * g + 0.03)) / (g * (2.43 * g + 0.59) + 0.14);
      b = (b * (2.51 * b + 0.03)) / (b * (2.43 * b + 0.59) + 0.14);
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
      r = r + (r - 0.18) * contrast * r; g = g + (g - 0.18) * contrast * g; b = b + (b - 0.18) * contrast * b;
      r = INK_FLOOR[0] + r * (1 - INK_FLOOR[0]);
      g = INK_FLOOR[1] + g * (1 - INK_FLOOR[1]);
      b = INK_FLOOR[2] + b * (1 - INK_FLOOR[2]);
      out[q] = LIN_TO_SRGB[Math.round(clamp(r, 0, 1) * 4095)];
      out[q + 1] = LIN_TO_SRGB[Math.round(clamp(g, 0, 1) * 4095)];
      out[q + 2] = LIN_TO_SRGB[Math.round(clamp(b, 0, 1) * 4095)];
      out[q + 3] = 255;
    }
  }
  return out;
}

/** 整条画面：场景 → 移轴景深 → 泛光 → 显示。返回 RGBA 字节（不含界面字）。 */
export function renderFrame(st, W, H) {
  const p = st.params;
  const { hdr, depth } = renderHarbor(st, W, H);
  const focused = focusBlend(hdr, depth, W, H, {
    center: st.focus.bandCenter,
    half: p.bandHalf,
    maxPx: p.tiltBlur,
    focus: st.focus.dist,
    aperture: 95,
  });
  addBloom(focused, W, H, p.bloomGain, 0.85);
  return toDisplay(focused, W, H, new Uint8ClampedArray(W * H * 4));
}

// ---------------------------------------------------------------- 界面字（Canvas 2D）

const GOLD = ['#fff2cc', '#e4c27c', '#a9803f'];
const PAPER = '#f4ecdc';

function diamond(ctx, x, y, r, fill) {
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.lineTo(x + r, y);
  ctx.lineTo(x, y + r);
  ctx.lineTo(x - r, y);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function ornament(ctx, cx, y, half, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  const g = ctx.createLinearGradient(cx - half, 0, cx + half, 0);
  g.addColorStop(0, 'rgba(228,194,124,0)');
  g.addColorStop(0.42, 'rgba(228,194,124,0.95)');
  g.addColorStop(0.58, 'rgba(228,194,124,0.95)');
  g.addColorStop(1, 'rgba(228,194,124,0)');
  ctx.fillStyle = g;
  ctx.fillRect(cx - half, y - 0.75, half * 2, 1.5);
  diamond(ctx, cx, y, 5, GOLD[1]);
  diamond(ctx, cx - half * 0.46, y, 2.5, GOLD[2]);
  diamond(ctx, cx + half * 0.46, y, 2.5, GOLD[2]);
  ctx.restore();
}

function drawChapter(ctx, W, H, alpha) {
  if (alpha <= 0.01) return;
  ctx.save();
  const band = ctx.createLinearGradient(0, 0, 0, H * 0.34);
  band.addColorStop(0, `rgba(4,6,16,${0.55 * alpha})`);
  band.addColorStop(1, 'rgba(4,6,16,0)');
  ctx.fillStyle = band;
  ctx.fillRect(0, 0, W, H * 0.34);
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cy = H * 0.11;
  ctx.font = '500 26px "Barlow"';
  ctx.fillStyle = GOLD[1];
  ctx.fillText(SCREEN_TEXT.chapterNum, W / 2, cy);
  ornament(ctx, W / 2 - 70, cy, 46, alpha);
  ornament(ctx, W / 2 + 70, cy, 46, alpha);
  ctx.font = '500 50px "NotoSansSC"';
  ctx.shadowColor = 'rgba(255,170,80,0.55)';
  ctx.shadowBlur = 18;
  ctx.fillStyle = PAPER;
  const name = SCREEN_TEXT.chapterName;
  const gap = 22;
  const widths = [...name].map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((s, w) => s + w, 0) + gap * (name.length - 1);
  let x = W / 2 - total / 2;
  [...name].forEach((ch, i) => {
    ctx.fillText(ch, x + widths[i] / 2, cy + 52);
    x += widths[i] + gap;
  });
  ctx.restore();
}

function drawPortrait(ctx, x, y, cell) {
  for (let r = 0; r < 16; r++) {
    for (let c = 0; c < 16; c++) {
      const k = PORTRAIT[r][c];
      if (k < 0) continue;
      const col = FISHER_COLORS[k];
      ctx.fillStyle = `rgb(${LIN_TO_SRGB[Math.round(col[0] * 4095)]},${LIN_TO_SRGB[Math.round(col[1] * 4095)]},${LIN_TO_SRGB[Math.round(col[2] * 4095)]})`;
      ctx.fillRect(x + c * cell, y + r * cell, cell, cell);
    }
  }
}

function drawDialog(ctx, W, H, ui) {
  if (ui.dialogAlpha <= 0.01) return;
  const bw = Math.round(W * 0.72);
  const bh = 150;
  const bx = Math.round((W - bw) / 2);
  const by = Math.round(H - bh - 34 + ui.dialogSlide * 14);
  ctx.save();
  ctx.globalAlpha = ui.dialogAlpha;
  const g = ctx.createLinearGradient(0, by, 0, by + bh);
  g.addColorStop(0, 'rgba(16,20,38,0.88)');
  g.addColorStop(1, 'rgba(6,8,18,0.92)');
  ctx.fillStyle = g;
  ctx.fillRect(bx, by, bw, bh);
  ctx.strokeStyle = 'rgba(222,192,128,0.92)';
  ctx.lineWidth = 2;
  ctx.strokeRect(bx + 1, by + 1, bw - 2, bh - 2);
  ctx.strokeStyle = 'rgba(222,192,128,0.38)';
  ctx.lineWidth = 1;
  ctx.strokeRect(bx + 7.5, by + 7.5, bw - 15, bh - 15);
  for (const [cx, cy] of [[bx, by], [bx + bw, by], [bx, by + bh], [bx + bw, by + bh]]) diamond(ctx, cx, cy, 7, GOLD[1]);
  // 肖像框：点阵渔人脸代替名牌。
  const cell = 6;
  const pw = 16 * cell;
  const px = bx + 26;
  const py = by + (bh - pw) / 2;
  ctx.fillStyle = 'rgba(30,36,62,0.95)';
  ctx.fillRect(px - 4, py - 4, pw + 8, pw + 8);
  ctx.strokeStyle = 'rgba(222,192,128,0.9)';
  ctx.lineWidth = 2;
  ctx.strokeRect(px - 4, py - 4, pw + 8, pw + 8);
  drawPortrait(ctx, px, py, cell);
  // 正文：按配音时长的 92 % 逐字打出，打完后金色小三角闪烁。
  const chars = [...SCREEN_TEXT.line];
  const shown = chars.slice(0, Math.floor(chars.length * ui.typed + 1e-6)).join('');
  ctx.font = '500 40px "NotoSansSC"';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = PAPER;
  const tx = px + pw + 40;
  const ty = by + bh / 2;
  ctx.fillText(shown, tx, ty);
  if (ui.caretOn) {
    const ex = tx + ctx.measureText(shown).width + 18;
    ctx.beginPath();
    ctx.moveTo(ex - 8, ty + 12);
    ctx.lineTo(ex + 8, ty + 12);
    ctx.lineTo(ex, ty + 22);
    ctx.closePath();
    ctx.fillStyle = GOLD[1];
    ctx.fill();
  }
  ctx.restore();
}

function drawTitle(ctx, W, H, alpha) {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.fillStyle = `rgba(3,5,14,${0.36 * alpha})`;
  ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cy = H * 0.2;
  ctx.font = '400 150px "MaShanZheng"';
  const g = ctx.createLinearGradient(0, cy - 70, 0, cy + 70);
  g.addColorStop(0, GOLD[0]);
  g.addColorStop(0.5, GOLD[1]);
  g.addColorStop(1, GOLD[2]);
  ctx.shadowColor = 'rgba(255,190,100,0.6)';
  ctx.shadowBlur = 28;
  ctx.fillStyle = g;
  ctx.fillText(SCREEN_TEXT.title, W / 2, cy);
  ctx.shadowBlur = 0;
  ornament(ctx, W / 2, cy + 98, 200, alpha);
  ctx.restore();
}

export function drawInterface(ctx2d, W, H, st) {
  drawChapter(ctx2d, W, H, st.ui.chapterAlpha);
  drawDialog(ctx2d, W, H, st.ui);
  drawTitle(ctx2d, W, H, st.ui.titleAlpha);
}

// ---------------------------------------------------------------- 对任意画面施加本风格后期

function processFrame(rgba, W, H, st) {
  const p = st.params;
  const hdr = new Float32Array(W * H * 3);
  for (let i = 0, o = 0; i < rgba.length; i += 4, o += 3) {
    hdr[o] = SRGB_TO_LIN[rgba[i]];
    hdr[o + 1] = SRGB_TO_LIN[rgba[i + 1]];
    hdr[o + 2] = SRGB_TO_LIN[rgba[i + 2]];
  }
  const blurred = focusBlend(hdr, null, W, H, { center: st.focus.bandCenter, half: p.bandHalf, maxPx: p.tiltBlur, focus: 1, aperture: 0 });
  addBloom(blurred, W, H, p.bloomGain, 0.6);
  // 冷暖两温分染：暗部压向环境冷色，亮部推向实灯暖色。
  const lum = (c) => Math.max(1e-4, 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]);
  const coolRaw = linOf(p.ambientTint);
  const warmRaw = linOf(p.practicalTint);
  const cool = coolRaw.map((v) => v / lum(coolRaw));
  const warm = warmRaw.map((v) => v / lum(warmRaw));
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < H; y++) {
    const vy = (y + 0.5) / H - 0.5;
    for (let x = 0; x < W; x++) {
      const vx = (x + 0.5) / W - 0.5;
      const vig = 1 - 0.55 * Math.min(1, ((vx * vx + vy * vy) * 2.4) ** 1.3);
      const i = y * W + x;
      const o = i * 3;
      const l = 0.2126 * blurred[o] + 0.7152 * blurred[o + 1] + 0.0722 * blurred[o + 2];
      const w = smoothstep(0.05, 0.6, l);
      for (let c = 0; c < 3; c++) {
        const v = blurred[o + c] * lerp(0.8, 1.0, w) * lerp(1, lerp(cool[c], warm[c], w), 0.3) * vig;
        out[i * 4 + c] = LIN_TO_SRGB[Math.round(clamp(v, 0, 1) * 4095)];
      }
      out[i * 4 + 3] = rgba[i * 4 + 3];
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
      // renderCanvas 已经在出字之前做完整条后期，宿主不要再对整帧跑 process。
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
        const px = renderFrame(st, W, H);
        if (!image || image.width !== W || image.height !== H) image = ctx2d.createImageData(W, H);
        image.data.set(px);
        ctx2d.putImageData(image, 0, 0);
        drawInterface(ctx2d, W, H, st);
      },
    },
    dispose() {
      image = null;
    },
  };
}

