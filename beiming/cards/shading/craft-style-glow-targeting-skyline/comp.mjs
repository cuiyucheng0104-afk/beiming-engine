// 来源：本文件参考 肖雄 sy-style-100 固定快照里 08-hud 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/08-hud/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 霓虹瞄准都市 · 合成侧：港城点云的生成与逐像素叠加、大鹏点影与翼尖光带、Canvas2D 飞行仪表与笔画字、屏幕后期。
// 画面分三层：先在浮点能量缓冲里把点云、大鹏叠加发光（纯 JS，不用 WebGL），写回画布；
// 再用 Canvas2D 画仪表；最后 process() 压扫描线、滚动亮带、暗角，事件处加故障切片与红蓝错位。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { CUE, PULSE_ORIGIN, birdPose, evaluate, revealOf } from './evaluate.mjs';

// ---------- 色板 ----------
export const HEX = Object.freeze({
  void: '#03060D',
  haze: '#3A1656',
  near: '#45E6FF',
  far: '#A070FF',
  window: '#FFB062',
  signPink: '#FF3D8A',
  signAmber: '#FFC040',
  signTeal: '#4DFFD2',
  water: '#3C6BFF',
  street: '#5262F0',
  beacon: '#FF3346',
  lamp: '#FFE7B0',
  front: '#E8FFFF',
  bird: '#F2E8FF',
  warn: '#FFB43C',
  white: '#F4FBFF',
});
const unit = (hex) => parseHexColor(hex).map((c) => c / 255);
const C = Object.freeze(Object.fromEntries(Object.entries(HEX).map(([k, v]) => [k, unit(v)])));
const SIGN_TINTS = [C.signPink, C.signAmber, C.signTeal];

// ---------- 点云 ----------
export const KIND = Object.freeze({ FRAME: 0, WINDOW: 1, SIGN: 2, WATER: 3, STREET: 4, BEACON: 5, LAMP: 6 });
const FLOOR_M = 3.4;
const RING_STEP = 2.3;
const EDGE_STEP = 0.8;
const BLOCK_PITCH = 34;
const BLOCKS = 18;
const CANAL_HALF = 13;
const CITY_END_Z = BLOCK_PITCH * BLOCKS;
const BASIN = Object.freeze({ z0: 648, z1: 830, half: 112 });

/** 沿矩形周长等距取点；visit(x, z, 面序号)。 */
function walkRect(x0, z0, x1, z1, step, visit) {
  const wx = x1 - x0, wz = z1 - z0, per = 2 * (wx + wz);
  const n = Math.max(4, Math.round(per / step));
  for (let i = 0; i < n; i++) {
    let s = (i / n) * per;
    if (s < wx) { visit(x0 + s, z0, 0); continue; }
    s -= wx;
    if (s < wz) { visit(x1, z0 + s, 1); continue; }
    s -= wz;
    if (s < wx) { visit(x1 - s, z1, 2); continue; }
    visit(x0, z1 - (s - wx), 3);
  }
}

function addTower(put, tw) {
  const { cx, cz, w, d, h, side, col, seed } = tw;
  const setback = h > 58;
  const podium = setback ? Math.round((h * 0.32) / FLOOR_M) * FLOOR_M : h;
  const rectAt = (y) => {
    const k = y > podium + 1e-6 ? 0.76 : 1;
    return [cx - (w / 2) * k, cz - (d / 2) * k, cx + (w / 2) * k, cz + (d / 2) * k];
  };
  const litShare = 0.04 + 0.18 * hash1d(seed, 11);
  let n = 0;
  for (let y = 0; y <= h + 1e-6; y += FLOOR_M) {
    const r = rectAt(y);
    walkRect(r[0], r[1], r[2], r[3], RING_STEP, (x, z) => put(x, y, z, KIND.FRAME, 0.7, 0));
    if (y > 0 && y < h - 2) {
      walkRect(r[0], r[1], r[2], r[3], RING_STEP, (x, z) => {
        if (hash1d(n++, seed) < litShare) put(x, y + 1.7, z, KIND.WINDOW, 1, 0);
      });
    }
  }
  for (let y = 0; y <= h + 1e-6; y += EDGE_STEP) {
    const [x0, z0, x1, z1] = rectAt(y);
    put(x0, y, z0, KIND.FRAME, 1, 0); put(x1, y, z0, KIND.FRAME, 1, 0);
    put(x0, y, z1, KIND.FRAME, 1, 0); put(x1, y, z1, KIND.FRAME, 1, 0);
  }
  const roof = rectAt(h);
  walkRect(roof[0], roof[1], roof[2], roof[3], EDGE_STEP, (x, z) => put(x, h, z, KIND.FRAME, 0.9, 0));
  if (setback) {
    const base = rectAt(0);
    walkRect(base[0], base[1], base[2], base[3], EDGE_STEP, (x, z) => put(x, podium, z, KIND.FRAME, 0.85, 0));
  }
  if (h > 85) {
    for (let y = h; y < h + 14; y += 0.6) put(cx, y, cz, KIND.FRAME, 0.75, 0);
    put(cx, h + 14.6, cz, KIND.BEACON, 1, hash1d(seed, 5));
  }
  // 刀片招牌：垂直于立面伸向运河，正对镜头。
  if (col === 0 && h > 22 && hash1d(seed, 23) > 0.42) {
    const face = side > 0 ? cx - w / 2 : cx + w / 2;
    const outward = -side;
    const zc = cz - d / 2 + 2 + hash1d(seed, 29) * (d - 4);
    const y0 = 7 + hash1d(seed, 31) * Math.min(28, h - 18);
    const sh = 7 + hash1d(seed, 37) * 9;
    const sw = 3.6;
    const tag = Math.floor(hash1d(seed, 41) * 3) + 0.999 * hash1d(seed, 43);
    for (let yy = 0; yy <= sh + 1e-6; yy += 0.45) {
      for (let xx = 0.4; xx <= sw + 1e-6; xx += 0.45) {
        const rim = yy < 0.3 || yy > sh - 0.3 || xx < 0.7 || xx > sw - 0.3;
        const bar = Math.floor(yy / 1.35) % 2 === 0 && hash1d(Math.round(yy * 10 + xx * 100), seed) > 0.25;
        put(face + outward * xx, y0 + yy, zc, KIND.SIGN, rim ? 1 : bar ? 0.7 : 0.12, tag);
      }
    }
  }
  // 屋顶灯箱：朝镜头的一面。
  if (col > 0 && h > 30 && hash1d(seed, 47) > 0.7) {
    const tag = Math.floor(hash1d(seed, 53) * 3) + 0.999 * hash1d(seed, 59);
    const bw = w * 0.8;
    for (let yy = 1; yy <= 6 + 1e-6; yy += 0.5) {
      for (let xx = -bw / 2; xx <= bw / 2 + 1e-6; xx += 0.5) {
        const rim = yy < 1.3 || yy > 5.7 || Math.abs(xx) > bw / 2 - 0.4;
        put(cx + xx, h + yy, cz - d / 2, KIND.SIGN, rim ? 0.9 : 0.25, tag);
      }
    }
  }
}

function addCrane(put, qx, qz) {
  const s = Math.sign(qx);
  const legs = [[qx - 6, qz - 5], [qx + 6, qz - 5], [qx - 6, qz + 5], [qx + 6, qz + 5]];
  for (const [lx, lz] of legs) for (let y = 0; y <= 34; y += EDGE_STEP) put(lx, y, lz, KIND.FRAME, 0.9, 0);
  for (let x = qx - 6; x <= qx + 6 + 1e-6; x += EDGE_STEP) { put(x, 34, qz - 5, KIND.FRAME, 0.8, 0); put(x, 34, qz + 5, KIND.FRAME, 0.8, 0); }
  // 吊臂：上下两根弦杆加之字腹杆，从陆侧伸到水面上方。
  const xBack = qx + s * 14, xTip = qx - s * 52;
  const len = Math.abs(xTip - xBack);
  for (let a = 0; a <= len + 1e-6; a += EDGE_STEP) {
    const x = xBack - s * a;
    put(x, 42, qz - 1.5, KIND.FRAME, 0.85, 0); put(x, 42, qz + 1.5, KIND.FRAME, 0.85, 0);
    put(x, 38, qz, KIND.FRAME, 0.7, 0);
  }
  for (let a = 0; a < len; a += 4) {
    for (let k = 0; k <= 1; k += 0.1) {
      const x = xBack - s * (a + 2 * k);
      put(x, 38 + 4 * k, qz, KIND.FRAME, 0.55, 0);
      put(xBack - s * (a + 2 + 2 * k), 42 - 4 * k, qz, KIND.FRAME, 0.55, 0);
    }
  }
  const apex = [qx, 58, qz];
  const stays = [[qx - 6, 34, qz], [qx + 6, 34, qz], [xTip, 42, qz], [xBack, 42, qz]];
  for (const e of stays) {
    const steps = Math.ceil(Math.hypot(e[0] - apex[0], e[1] - apex[1]) / 0.9);
    for (let i = 0; i <= steps; i++) {
      const k = i / steps;
      put(lerp(apex[0], e[0], k), lerp(apex[1], e[1], k), qz, KIND.FRAME, 0.6, 0);
    }
  }
  put(apex[0], apex[1] + 0.6, qz, KIND.BEACON, 1, hash1d(Math.round(qx * 7 + qz), 3));
  put(xTip, 42.6, qz, KIND.BEACON, 1, hash1d(Math.round(qx * 11 + qz), 9));
}

function addLighthouse(put, lx, lz) {
  for (let y = 0; y <= 36; y += 2.4) {
    const r = lerp(4.2, 2.4, y / 36);
    for (let a = 0; a < TAU; a += 0.42) put(lx + r * Math.cos(a), y, lz + r * Math.sin(a), KIND.FRAME, 0.7, 0);
  }
  for (let y = 36; y <= 40; y += 0.5) put(lx, y, lz, KIND.LAMP, 1, 0);
  for (let x = lx - 160; x <= lx + 8; x += 2.2) put(x, 0.6, lz, KIND.STREET, 1, 0);
}

let cloudMemo = null;

/** 北冥港城点云（确定性，只建一次）：楼群、招牌、桥、运河与港池水面、街道、吊机、灯塔。 */
export function harborCloud() {
  if (cloudMemo) return cloudMemo;
  const X = [], Y = [], Z = [], K = [], Wt = [], Tag = [];
  const put = (x, y, z, k, w, tag) => { X.push(x); Y.push(y); Z.push(z); K.push(k); Wt.push(w); Tag.push(tag); };
  const tops = [];

  for (let zi = 0; zi < BLOCKS; zi++) {
    for (const side of [-1, 1]) {
      for (let col = 0; col < 4; col++) {
        const seed = 1000 + zi * 16 + col * 4 + (side > 0 ? 1 : 0);
        const w = 10 + hash1d(seed, 1) * 11;
        const d = 12 + hash1d(seed, 2) * 12;
        const cx = side * (CANAL_HALF + 7 + col * 25 + hash1d(seed, 3) * 5 + w / 2 - 5);
        const cz = zi * BLOCK_PITCH + 3 + d / 2 + hash1d(seed, 4) * (BLOCK_PITCH - 6 - d);
        const downtown = 0.55 + 0.45 * Math.exp(-(((cz - 300) / 190) ** 2));
        const harborEnd = 1 - 0.5 * smoothstep(520, 620, cz);
        const h = (16 + hash1d(seed, 6) ** 1.7 * 118) * downtown * harborEnd * (1 - 0.08 * col);
        addTower(put, { cx, cz, w, d, h, side, col, seed });
        tops.push([cx, cz]);
      }
    }
  }
  // 运河水面与两岸街道。
  for (let z = -90; z <= BASIN.z0; z += 2.1) {
    for (let x = -CANAL_HALF + 0.6; x <= CANAL_HALF; x += 1.7) put(x, 0, z, KIND.WATER, 1, hash1d(Math.round(z * 10 + x * 3), 61));
    for (const x of [-16.5, -14, 14, 16.5]) put(x, 0.3, z, KIND.STREET, 1, 0);
    if (z < CITY_END_Z) for (const x of [-87.5, -62.5, -37.5, 37.5, 62.5, 87.5]) put(x, 0.3, z, KIND.STREET, 0.7, 0);
  }
  for (let zi = 1; zi < BLOCKS; zi++) {
    const zg = zi * BLOCK_PITCH - 1.5;
    for (let x = 15; x <= 128; x += 2.2) for (const s of [-1, 1]) { put(s * x, 0.3, zg - 1.4, KIND.STREET, 0.8, 0); put(s * x, 0.3, zg + 1.4, KIND.STREET, 0.8, 0); }
  }
  // 两座拱桥。
  for (const zb of [4 * BLOCK_PITCH - 1.5, 11 * BLOCK_PITCH - 1.5]) {
    for (let x = -16; x <= 16 + 1e-6; x += 0.45) {
      const arch = 1.5 + 5 * (1 - (x / 16) ** 2);
      for (const dz of [-2.4, 2.4]) {
        put(x, arch, zb + dz, KIND.FRAME, 0.9, 0);
        put(x, 6.8, zb + dz, KIND.FRAME, 0.75, 0);
        put(x, 7.9, zb + dz, KIND.FRAME, 0.5, 0);
      }
    }
  }
  // 港池、码头岸线、吊机。
  for (let z = BASIN.z0; z <= BASIN.z1; z += 2.6) {
    for (let x = -BASIN.half; x <= BASIN.half; x += 2.6) put(x, 0, z, KIND.WATER, 1, hash1d(Math.round(z * 10 + x * 3), 61));
    for (const s of [-1, 1]) put(s * (BASIN.half + 2), 0.4, z, KIND.STREET, 1, 0);
  }
  for (let x = CANAL_HALF + 3; x <= BASIN.half + 2; x += 2) for (const s of [-1, 1]) put(s * x, 0.4, BASIN.z0 - 4, KIND.STREET, 1, 0);
  for (const [qx, qz] of [[-70, 690], [70, 702], [-70, 765], [70, 778]]) {
    addCrane(put, qx, qz);
    tops.push([qx, qz]);
  }
  // 外海：越远越稀。
  for (let z = BASIN.z1; z <= 1500; z += 3.2 + (z - BASIN.z1) * 0.012) {
    const step = 3.2 + (z - BASIN.z1) * 0.012;
    for (let x = -300; x <= 300; x += step) put(x + hash1d(Math.round(z), 71) * step * 0.5, 0, z, KIND.WATER, 0.8, hash1d(Math.round(z * 7 + x), 67));
  }
  addLighthouse(put, -150, 1180);
  tops.push([-150, 1180]);

  const n = X.length;
  const dPulse = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    dPulse[i] = Math.hypot(X[i] - PULSE_ORIGIN[0], Y[i] - PULSE_ORIGIN[1], Z[i] - PULSE_ORIGIN[2]);
  }
  const sorted = Float32Array.from(dPulse).sort();
  cloudMemo = Object.freeze({
    n,
    x: Float32Array.from(X), y: Float32Array.from(Y), z: Float32Array.from(Z),
    kind: Uint8Array.from(K), weight: Float32Array.from(Wt), tag: Float32Array.from(Tag),
    dPulse, sortedPulse: sorted, tops: Object.freeze(tops),
  });
  return cloudMemo;
}

/** 已被脉冲扫到的点数（按距离排好序后二分）。 */
export function revealedCount(radius) {
  const s = harborCloud().sortedPulse;
  let lo = 0, hi = s.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (s[mid] < radius) lo = mid + 1; else hi = mid; }
  return lo;
}

// ---------- 大鹏点影 ----------
const WING_ROOT = 1;
const WING_SPAN = 12;
let birdMemo = null;

/** 大鹏的局部点（米）：x 向右、y 向上、z 向前；每点带部位（0 身、1 翼、2 尾）、权重和翼展比例。 */
export function birdCloud() {
  if (birdMemo) return birdMemo;
  const pts = [];
  // 身子：纺锤体里按哈希撒实心点，不画环，免得读成一圈圈线。
  for (let i = 0; i < 220; i++) {
    const z = -5 + 9 * hash1d(i, 401);
    const r = 1.5 * Math.sin((Math.PI * (z + 5)) / 9) ** 0.8 * Math.sqrt(hash1d(i, 409));
    const a = TAU * hash1d(i, 419);
    pts.push([r * Math.cos(a), r * Math.sin(a) * 0.7, z, 0, 0.7, 0]);
  }
  for (let z = 4; z <= 5.6; z += 0.3) pts.push([0, 0.1, z, 0, 1.2, 0]);
  for (const s of [-1, 1]) {
    for (let x = 0; x <= WING_SPAN + 1e-6; x += 0.5) {
      const f = x / WING_SPAN;
      const lead = 1.2 - 1.8 * f * f;
      const trail = -2.8 + 2 * f;
      for (let z = trail; z <= lead + 1e-6; z += 0.45) pts.push([s * (WING_ROOT + x), 0, z, 1, 0.55, f]);
      pts.push([s * (WING_ROOT + x), 0, lead, 1, 1.4, f]);
      if (f > 0.6) for (let k = 1; k <= 3; k++) pts.push([s * (WING_ROOT + x), 0, trail - 0.35 * k, 1, 0.5, f]);
    }
  }
  for (let z = -5; z >= -8.01; z -= 0.4) {
    const half = 0.4 + 0.7 * (-5 - z);
    for (let x = -half; x <= half + 1e-6; x += 0.45) pts.push([x, 0, z, 2, 0.6, 0]);
  }
  birdMemo = Object.freeze(pts);
  return birdMemo;
}

/** 一个局部点在这一刻的世界坐标（扑翼、横滚、航向）。 */
export function birdPointWorld(lp, pose, out = [0, 0, 0]) {
  let [x, y, z] = lp;
  if (lp[3] === 1) {
    const sign = x < 0 ? -1 : 1;
    const rel = Math.abs(x) - WING_ROOT;
    // 海鸥翼：内段随扑翼抬落，外段多折一点，从背后看成 M 形。
    const knee = WING_SPAN * 0.45;
    const inner = pose.flap + 0.1;
    const outer = pose.flap * 1.6 - 0.25;
    const r1 = Math.min(rel, knee), r2 = Math.max(0, rel - knee);
    x = sign * (WING_ROOT + r1 * Math.cos(inner) + r2 * Math.cos(outer));
    y = y + r1 * Math.sin(inner) + r2 * Math.sin(outer);
  }
  const cb = Math.cos(pose.bank), sb = Math.sin(pose.bank);
  const x1 = x * cb - y * sb, y1 = x * sb + y * cb;
  const ch = Math.cos(pose.heading), sh = Math.sin(pose.heading);
  out[0] = pose.pos[0] + x1 * ch + z * sh;
  out[1] = pose.pos[1] + y1;
  out[2] = pose.pos[2] - x1 * sh + z * ch;
  return out;
}

// ---------- 投影 ----------
/** 视图：相机基、焦距（像素）与投影函数。 */
export function makeView(cam, W, H) {
  const focal = (H / 2) / Math.tan((cam.fovDeg * Math.PI) / 360);
  const { eye, right, up, fwd } = cam;
  return {
    eye, right, up, fwd, focal, cx: W / 2, cy: H / 2, W, H,
    project(p) {
      const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2];
      const depth = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
      if (depth < 1) return null;
      const ex = dx * right[0] + dy * right[1] + dz * right[2];
      const ey = dx * up[0] + dy * up[1] + dz * up[2];
      return { x: W / 2 + (focal * ex) / depth, y: H / 2 - (focal * ey) / depth, depth };
    },
  };
}

// ---------- 能量缓冲 ----------
/** 底：近黑夜空，地平线上方一条紫色薄雾；横滚时跟着倾斜。 */
export function paintBackdrop(buf, view) {
  const { W, H } = view;
  const k = H / 720;
  const horizonAt = (a) => {
    const yaw = Math.atan2(view.fwd[0], view.fwd[2]) + a;
    const d = [Math.sin(yaw), 0, Math.cos(yaw)];
    const ez = d[0] * view.fwd[0] + d[2] * view.fwd[2];
    const ex = d[0] * view.right[0] + d[2] * view.right[2];
    const ey = d[0] * view.up[0] + d[2] * view.up[2];
    return [view.cx + (view.focal * ex) / ez, view.cy - (view.focal * ey) / ez];
  };
  const p1 = horizonAt(-0.3), p2 = horizonAt(0.3);
  let nx = -(p2[1] - p1[1]), ny = p2[0] - p1[0];
  const nl = Math.hypot(nx, ny) || 1;
  nx /= nl; ny /= nl;
  if (ny > 0) { nx = -nx; ny = -ny; } // 法线朝天
  const v = C.void, hz = C.haze;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const s = (x + 0.5 - p1[0]) * nx + (y + 0.5 - p1[1]) * ny;
      const g = 0.42 * Math.exp(-(((s - 22 * k) / (100 * k)) ** 2));
      const o = (y * W + x) * 3;
      buf[o] = v[0] + hz[0] * g; buf[o + 1] = v[1] + hz[1] * g; buf[o + 2] = v[2] + hz[2] * g;
    }
  }
}

/** 双线性落点：一个点的能量按亚像素位置分到四个像素，镜头移动时点不会一格格跳。 */
function deposit(buf, W, H, sx, sy, r, g, b) {
  const fx = sx - 0.5, fy = sy - 0.5;
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const ax = fx - x0, ay = fy - y0;
  for (let j = 0; j < 2; j++) {
    const py = y0 + j;
    if (py < 0 || py >= H) continue;
    const wy = j ? ay : 1 - ay;
    for (let i = 0; i < 2; i++) {
      const px = x0 + i;
      if (px < 0 || px >= W) continue;
      const wgt = wy * (i ? ax : 1 - ax);
      const o = (py * W + px) * 3;
      buf[o] += r * wgt; buf[o + 1] += g * wgt; buf[o + 2] += b * wgt;
    }
  }
}

const FAR_CLIP = 620;

function depositCloud(buf, view, st) {
  const cloud = harborCloud();
  const { W, H, eye, right, up, fwd, focal, cx, cy } = view;
  const R = st.scan.radius;
  if (R <= 0) return;
  const t = st.t;
  const gain = st.params.pointGain;
  const hud = unit(st.params.hudColor);
  const ping = st.ping;
  const near = C.near, far = C.far, front = C.front;
  const kScale = H / 720;
  for (let i = 0; i < cloud.n; i++) {
    const dp = cloud.dPulse[i];
    if (dp >= R) continue;
    const px = cloud.x[i], py = cloud.y[i], pz = cloud.z[i];
    const dx = px - eye[0], dy = py - eye[1], dz = pz - eye[2];
    const depth = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
    if (depth < 1.5 || depth > FAR_CLIP) continue;
    const sx = cx + (focal * (dx * right[0] + dy * right[1] + dz * right[2])) / depth;
    if (sx < -2 || sx > W + 2) continue;
    const sy = cy - (focal * (dx * up[0] + dy * up[1] + dz * up[2])) / depth;
    if (sy < -2 || sy > H + 2) continue;

    const fog = Math.exp(-depth / 200);
    const kind = cloud.kind[i];
    const wgt = cloud.weight[i];
    let r, g, b, a;
    if (kind === KIND.FRAME) {
      const m = smoothstep(70, 320, depth);
      r = lerp(near[0], far[0], m); g = lerp(near[1], far[1], m); b = lerp(near[2], far[2], m);
      a = (0.16 + 1.2 * fog) * wgt;
    } else if (kind === KIND.WINDOW) {
      [r, g, b] = C.window;
      a = 0.75 * (0.35 + 0.65 * fog);
    } else if (kind === KIND.SIGN) {
      const tag = cloud.tag[i];
      const idx = Math.floor(tag);
      [r, g, b] = SIGN_TINTS[idx];
      // 招牌偶尔掉电一两帧：硬切，不是正弦呼吸。
      const tick = Math.floor(t * 15 + (tag - idx) * 37);
      const on = hash1d(tick, 101 + idx * 13 + Math.round((tag - idx) * 1000)) > 0.07 ? 1 : 0.2;
      a = 1.05 * wgt * on * (0.55 + 0.45 * fog);
    } else if (kind === KIND.WATER) {
      [r, g, b] = C.water;
      const shimmer = 0.55 + 0.45 * Math.sin(cloud.tag[i] * TAU + t * 2.6 + pz * 0.11);
      a = 0.6 * fog * shimmer * wgt;
    } else if (kind === KIND.STREET) {
      [r, g, b] = C.street;
      a = 0.6 * fog * wgt;
    } else if (kind === KIND.BEACON) {
      [r, g, b] = C.beacon;
      a = ((t * 0.8 + cloud.tag[i]) % 1) < 0.3 ? 1.6 : 0.12;
    } else {
      [r, g, b] = C.lamp;
      a = 1.2 + 0.8 * Math.max(0, Math.sin(t * 3.1));
    }
    a *= revealOf(dp, R) * gain;
    const edge = R - dp;
    const lit = Math.exp(-((edge / 14) ** 2)) * 1.1;
    let pr = r * a + front[0] * lit, pg = g * a + front[1] * lit, pb = b * a + front[2] * lit;
    if (ping.on) {
      const qd = Math.hypot(px - ping.origin[0], py - ping.origin[1], pz - ping.origin[2]);
      const ring = Math.exp(-(((qd - ping.radius) / 6) ** 2)) * ping.fade * 0.7;
      pr += hud[0] * ring; pg += hud[1] * ring; pb += hud[2] * ring;
    }
    if (depth < 50 * Math.max(1, kScale)) {
      // 近处的点大一圈：四个半像素偏移各落一份。
      const q = 0.62;
      deposit(buf, W, H, sx - 0.5, sy - 0.5, pr * q, pg * q, pb * q);
      deposit(buf, W, H, sx + 0.5, sy - 0.5, pr * q, pg * q, pb * q);
      deposit(buf, W, H, sx - 0.5, sy + 0.5, pr * q, pg * q, pb * q);
      deposit(buf, W, H, sx + 0.5, sy + 0.5, pr * q, pg * q, pb * q);
    } else {
      deposit(buf, W, H, sx, sy, pr, pg, pb);
    }
  }
}

const TRAIL_STEPS = 14;
const TRAIL_DT = 0.03;

function depositBird(buf, view, st, poseAt) {
  const R = st.scan.radius;
  const pose = st.bird;
  const reveal = revealOf(Math.hypot(pose.pos[0] - PULSE_ORIGIN[0], pose.pos[1] - PULSE_ORIGIN[1], pose.pos[2] - PULSE_ORIGIN[2]), R);
  if (reveal <= 0) return;
  const { W, H } = view;
  const lockRgb = unit(st.params.lockColor);
  const hud = unit(st.params.hudColor);
  const lockMix = smoothstep(CUE.lock, CUE.lock + 0.3, st.t);
  const body = [lerp(C.bird[0], lockRgb[0], lockMix), lerp(C.bird[1], lockRgb[1], lockMix), lerp(C.bird[2], lockRgb[2], lockMix)];
  const wp = [0, 0, 0];
  for (const lp of birdCloud()) {
    birdPointWorld(lp, pose, wp);
    const s = view.project(wp);
    if (!s) continue;
    const a = 1.25 * lp[4] * reveal * st.params.pointGain;
    const hot = lp[4] > 1 ? 0.5 : 0;
    deposit(buf, W, H, s.x, s.y, lerp(body[0], 1, hot) * a, lerp(body[1], 1, hot) * a, lerp(body[2], 1, hot) * a);
  }
  // 翼尖光带：往回取几十个时刻的翼尖位置连成两条渐隐的带。
  const trail = [lerp(hud[0], lockRgb[0], lockMix), lerp(hud[1], lockRgb[1], lockMix), lerp(hud[2], lockRgb[2], lockMix)];
  for (const sgn of [-1, 1]) {
    const tip = [sgn * (WING_ROOT + WING_SPAN), 0, -0.6, 1, 1, 1];
    let prev = null;
    for (let k = 0; k <= TRAIL_STEPS; k++) {
      const pk = poseAt(st.t - k * TRAIL_DT);
      const s = view.project(birdPointWorld(tip, pk, [0, 0, 0]));
      if (!s) { prev = null; continue; }
      if (prev) {
        const fade = (1 - k / TRAIL_STEPS) * 0.8 * reveal;
        const len = Math.hypot(s.x - prev.x, s.y - prev.y);
        const n = Math.max(1, Math.ceil(len / 0.8));
        for (let j = 0; j < n; j++) {
          const q = j / n;
          deposit(buf, W, H, lerp(prev.x, s.x, q), lerp(prev.y, s.y, q), trail[0] * fade, trail[1] * fade, trail[2] * fade);
        }
      }
      prev = s;
    }
  }
}

/** 渲一帧的能量缓冲（不含仪表与后期）。自测与 renderCanvas 共用。 */
export function renderCityBuffer(st, W, H, poseAt = null) {
  const view = makeView(st.camera, W, H);
  const buf = new Float32Array(W * H * 3);
  paintBackdrop(buf, view);
  depositCloud(buf, view, st);
  if (poseAt) depositBird(buf, view, st, poseAt);
  return { buf, view };
}

/** 能量 → 字节：0.8 以下线性，往上软肩；单通道溢出时往另外两路分一点，亮点芯发白。 */
export function toneMap(buf, W, H, out) {
  const knee = 0.8;
  const shoulder = (v) => (v <= knee ? v : knee + (1 - knee) * (1 - Math.exp(-(v - knee) / (1 - knee))));
  for (let i = 0, o = 0; i < W * H; i++, o += 3) {
    let r = buf[o], g = buf[o + 1], b = buf[o + 2];
    const m = Math.max(r, g, b);
    if (m > 1) { const spill = (m - 1) * 0.4; r += spill; g += spill; b += spill; }
    const p = i * 4;
    out[p] = Math.round(shoulder(r) * 255);
    out[p + 1] = Math.round(shoulder(g) * 255);
    out[p + 2] = Math.round(shoulder(b) * 255);
    out[p + 3] = 255;
  }
  return out;
}

// ---------- 笔画字 ----------
// 仓库字体子集只有数字和少数字母，仪表上的拉丁字母与符号都用这套 4×6 格笔画字画。
const GLYPH_PATHS = {
  A: '0,6 0,2 2,0 4,2 4,6|0,3.6 4,3.6',
  B: '0,0 0,6 3,6 4,5 4,4 3,3 0,3|0,0 3,0 4,1 4,2 3,3',
  C: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5',
  D: '0,0 0,6 3,6 4,5 4,1 3,0 0,0',
  E: '4,0 0,0 0,6 4,6|0,3 3,3',
  F: '4,0 0,0 0,6|0,3 3,3',
  G: '4,1 3,0 1,0 0,1 0,5 1,6 3,6 4,5 4,3.4 2.2,3.4',
  H: '0,0 0,6|4,0 4,6|0,3 4,3',
  I: '1,0 3,0|2,0 2,6|1,6 3,6',
  J: '4,0 4,5 3,6 1,6 0,5',
  K: '0,0 0,6|4,0 0,3.6|1.4,2.6 4,6',
  L: '0,0 0,6 4,6',
  M: '0,6 0,0 2,3 4,0 4,6',
  N: '0,6 0,0 4,6 4,0',
  O: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0',
  P: '0,6 0,0 3,0 4,1 4,2 3,3 0,3',
  Q: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0|2.6,4.6 4,6',
  R: '0,6 0,0 3,0 4,1 4,2 3,3 0,3|2,3 4,6',
  S: '4,1 3,0 1,0 0,1 0,2 1,3 3,3 4,4 4,5 3,6 1,6 0,5',
  T: '0,0 4,0|2,0 2,6',
  U: '0,0 0,5 1,6 3,6 4,5 4,0',
  V: '0,0 2,6 4,0',
  W: '0,0 1,6 2,3.2 3,6 4,0',
  X: '0,0 4,6|4,0 0,6',
  Y: '0,0 2,3 4,0|2,3 2,6',
  Z: '0,0 4,0 0,6 4,6',
  0: '1,0 3,0 4,1 4,5 3,6 1,6 0,5 0,1 1,0|0.8,4.8 3.2,1.2',
  1: '1,1 2,0 2,6|1,6 3,6',
  2: '0,1 1,0 3,0 4,1 4,2 0,6 4,6',
  3: '0,0 4,0 2,2.5 3,2.5 4,3.5 4,5 3,6 1,6 0,5',
  4: '3,6 3,0 0,4 4,4',
  5: '4,0 0,0 0,2.5 3,2.5 4,3.5 4,5 3,6 0,6',
  6: '4,0 1,0 0,1 0,5 1,6 3,6 4,5 4,3.5 3,2.5 0,2.5',
  7: '0,0 4,0 1.5,6',
  8: '1,3 0,2 0,1 1,0 3,0 4,1 4,2 3,3 1,3 0,4 0,5 1,6 3,6 4,5 4,4 3,3',
  9: '4,3.5 1,3.5 0,2.5 0,1 1,0 3,0 4,1 4,5 3,6 0,6',
  '.': '1.6,5.4 2.4,5.4 2.4,6 1.6,6 1.6,5.4',
  ':': '2,1.4 2,2|2,4.4 2,5',
  '-': '0.8,3 3.2,3',
  '+': '0.8,3 3.2,3|2,1.8 2,4.2',
  '/': '0.6,6 3.4,0',
  '°': '1.2,0 2.8,0 2.8,1.6 1.2,1.6 1.2,0',
  '·': '1.8,3 2.2,3',
  '%': '0,6 4,0|0.2,0.2 1.4,0.2 1.4,1.4 0.2,1.4 0.2,0.2|2.6,4.6 3.8,4.6 3.8,5.8 2.6,5.8 2.6,4.6',
};
export const STROKE_GLYPHS = Object.freeze(Object.fromEntries(Object.entries(GLYPH_PATHS).map(([ch, src]) => [
  ch,
  src.split('|').map((pl) => pl.trim().split(/\s+/).map((pt) => pt.split(',').map(Number))),
])));

/** 这串字能否完全由笔画字画出（空格只占位）。 */
export function strokeCovers(str) {
  for (const ch of str) if (ch !== ' ' && !STROKE_GLYPHS[ch]) return false;
  return true;
}

function strokeWidthOf(str, size, track) {
  const u = size / 6;
  return str.length * (6 * u + track) - track - 2 * u;
}

/** 把一串笔画字加进当前路径；y 是字的竖直中线。 */
function traceStroke(ctx, str, x, y, size, align = 'left', track = 0) {
  const u = size / 6;
  const width = strokeWidthOf(str, size, track);
  let left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  const top = y - size / 2;
  for (const ch of str) {
    const g = STROKE_GLYPHS[ch];
    if (g) {
      for (const pl of g) {
        ctx.moveTo(left + pl[0][0] * u, top + pl[0][1] * u);
        for (let i = 1; i < pl.length; i++) ctx.lineTo(left + pl[i][0] * u, top + pl[i][1] * u);
      }
    }
    left += 6 * u + track;
  }
  return width;
}

/** 屏上出现的全部固定字样（动态数字只由 0-9 . : + - ° 组成）；自测逐字核对。 */
export const SCREEN_TEXT = Object.freeze({
  sans: ['识别中', '已识别', '距', '远洋导航'],
  brush: ['北冥'],
  stroke: [
    '0123456789.:+-/°%·', 'N', 'E', 'S', 'W', 'ALT', 'SPD', 'M', 'KM/H', 'LIDAR 1.5KM', 'LIDAR ONLINE',
    'PENG·01', 'TRACK', 'SWEEP', 'PTS', 'TIDE +1.8M', 'WIND NE 07', 'MODE', 'SCAN', 'SEEK', 'LOCK',
    'REC T+', 'NORTH DEEP HARBOR · NIGHT SCAN',
  ],
});

// ---------- 仪表 ----------
const css = (rgb, a) => `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp(a, 0, 1).toFixed(3)})`;

function glowOn(ctx, rgb, blur) {
  ctx.shadowColor = css(rgb, 0.8);
  ctx.shadowBlur = blur;
}

function strokeText(ctx, str, x, y, size, rgb, a, align = 'left', track = 0) {
  if (a <= 0.005 || !str) return;
  ctx.beginPath();
  traceStroke(ctx, str, x, y, size, align, track);
  ctx.strokeStyle = css(rgb, a);
  ctx.lineWidth = Math.max(1, size * 0.12);
  ctx.stroke();
}

function sansText(ctx, str, x, y, px, rgb, a, align = 'left', weight = 700) {
  if (a <= 0.005) return;
  ctx.font = `${weight} ${px}px "NotoSansSC"`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = css(rgb, a);
  ctx.fillText(str, x, y);
}

/** 四角折线框（可绕中心转）。 */
function cornerBox(ctx, cx, cy, size, arm, angle = 0) {
  const h = size / 2;
  const c = Math.cos(angle), s = Math.sin(angle);
  const pt = (x, y) => [cx + x * c - y * s, cy + x * s + y * c];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const corner = pt(sx * h, sy * h);
    const b = pt(sx * h - sx * arm, sy * h);
    const v = pt(sx * h, sy * h - sy * arm);
    ctx.moveTo(v[0], v[1]); ctx.lineTo(corner[0], corner[1]); ctx.lineTo(b[0], b[1]);
  }
}

function drawFrame(ctx, W, H, s, st, hud, dim) {
  const a = st.boot.frame * dim;
  if (a <= 0) return;
  const arm = 44 * s * st.boot.frame;
  ctx.beginPath();
  const x0 = 34 * s, y0 = 30 * s, x1 = W - 34 * s, y1 = H - 30 * s;
  ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
  ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
  ctx.moveTo(x1, y1 - arm); ctx.lineTo(x1, y1); ctx.lineTo(x1 - arm, y1);
  ctx.moveTo(x0 + arm, y1); ctx.lineTo(x0, y1); ctx.lineTo(x0, y1 - arm);
  ctx.strokeStyle = css(hud, 0.85 * a);
  ctx.lineWidth = 2 * s;
  ctx.stroke();
}

function drawHeading(ctx, W, s, st, hud, dim) {
  const a = st.boot.compass * dim;
  if (a <= 0) return;
  const cx = W / 2, y = 54 * s, half = 210 * s * st.boot.compass, ppd = 7 * s;
  const hd = st.readout.headingDeg;
  ctx.beginPath();
  ctx.moveTo(cx - half, y); ctx.lineTo(cx + half, y);
  for (let d = Math.ceil((hd - 32) / 5) * 5; d <= hd + 32; d += 5) {
    const x = cx + (d - hd) * ppd;
    if (Math.abs(x - cx) > half) continue;
    const major = ((d % 10) + 10) % 10 === 0;
    ctx.moveTo(x, y); ctx.lineTo(x, y - (major ? 11 : 6) * s);
  }
  ctx.strokeStyle = css(hud, 0.8 * a);
  ctx.lineWidth = 1.3 * s;
  ctx.stroke();
  for (let d = Math.ceil((hd - 30) / 10) * 10; d <= hd + 30; d += 10) {
    const x = cx + (d - hd) * ppd;
    if (Math.abs(x - cx) > half - 8 * s) continue;
    const deg = ((d % 360) + 360) % 360;
    const label = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[deg] ?? String(deg).padStart(3, '0');
    const edge = 1 - smoothstep(half * 0.7, half, Math.abs(x - cx));
    strokeText(ctx, label, x, y - 22 * s, 10 * s, hud, 0.9 * a * edge, 'center');
  }
  ctx.beginPath();
  ctx.moveTo(cx, y + 3 * s); ctx.lineTo(cx - 6 * s, y + 12 * s); ctx.lineTo(cx + 6 * s, y + 12 * s); ctx.closePath();
  ctx.fillStyle = css(hud, a);
  ctx.fill();
  strokeText(ctx, `${hd.toFixed(1).padStart(5, '0')}°`, cx, y + 27 * s, 12 * s, hud, a, 'center', 1.5 * s);
}

function drawTape(ctx, H, s, st, hud, dim, x, dir, value, step, ppu, labelEvery, label, unitText) {
  const a = st.boot.tapes * dim;
  if (a <= 0) return;
  const cy = H / 2, half = 160 * s;
  ctx.beginPath();
  ctx.moveTo(x, cy - half); ctx.lineTo(x, cy + half);
  const first = Math.ceil((value - half / ppu) / step) * step;
  const labels = [];
  for (let v = first; v <= value + half / ppu; v += step) {
    const y = cy - (v - value) * ppu;
    const major = Math.abs(v / labelEvery - Math.round(v / labelEvery)) < 1e-6;
    ctx.moveTo(x, y); ctx.lineTo(x + dir * (major ? 15 : 8) * s, y);
    if (major) labels.push([v, y]);
  }
  ctx.strokeStyle = css(hud, 0.75 * a);
  ctx.lineWidth = 1.2 * s;
  ctx.stroke();
  for (const [v, y] of labels) {
    if (Math.abs(y - cy) < 18 * s) continue;
    strokeText(ctx, String(Math.round(v)), x + dir * 22 * s, y, 9 * s, hud, 0.7 * a, dir > 0 ? 'left' : 'right');
  }
  const bw = 76 * s, bh = 24 * s;
  const bx = dir > 0 ? x + 18 * s : x - 18 * s - bw;
  ctx.fillStyle = css([2, 8, 16], 0.7 * a);
  ctx.fillRect(bx, cy - bh / 2, bw, bh);
  ctx.strokeStyle = css(hud, a);
  ctx.lineWidth = 1.5 * s;
  ctx.strokeRect(bx, cy - bh / 2, bw, bh);
  strokeText(ctx, value.toFixed(1), bx + bw / 2, cy, 12 * s, [240, 252, 255], a, 'center', 1 * s);
  strokeText(ctx, label, x, cy - half - 16 * s, 10 * s, hud, a, dir > 0 ? 'left' : 'right', 1.5 * s);
  strokeText(ctx, unitText, x, cy + half + 16 * s, 9 * s, hud, 0.8 * a, dir > 0 ? 'left' : 'right', 1 * s);
}

function drawLadder(ctx, W, H, s, st, view, hud, dim) {
  const a = st.boot.ladder * dim;
  if (a <= 0) return;
  const ppd = (view.focal * Math.PI) / 180; // 与真实视场一致：零度线正好压在地平线上
  const pitch = st.camera.pitchDeg;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate((-st.camera.rollDeg * Math.PI) / 180);
  for (let e = Math.ceil((pitch - 25) / 10) * 10; e <= pitch + 25; e += 10) {
    const y = -(e - pitch) * ppd;
    if (Math.abs(y) > 230 * s) continue;
    ctx.beginPath();
    if (e === 0) {
      ctx.moveTo(-300 * s, y); ctx.lineTo(-60 * s, y); ctx.moveTo(60 * s, y); ctx.lineTo(300 * s, y);
      ctx.setLineDash([]);
    } else {
      const tick = (e > 0 ? 7 : -7) * s;
      ctx.moveTo(-180 * s, y + tick); ctx.lineTo(-180 * s, y); ctx.lineTo(-80 * s, y);
      ctx.moveTo(80 * s, y); ctx.lineTo(180 * s, y); ctx.lineTo(180 * s, y + tick);
      ctx.setLineDash(e < 0 ? [8 * s, 6 * s] : []);
    }
    ctx.strokeStyle = css(hud, (e === 0 ? 0.55 : 0.4) * a);
    ctx.lineWidth = 1.2 * s;
    ctx.stroke();
    ctx.setLineDash([]);
    if (e !== 0) {
      strokeText(ctx, String(Math.abs(e)), -192 * s, y, 8 * s, hud, 0.6 * a, 'right');
      strokeText(ctx, String(Math.abs(e)), 192 * s, y, 8 * s, hud, 0.6 * a, 'left');
    }
  }
  ctx.restore();
  // 飞行路径符号：小圆、两翼、竖鳍。
  const cx = W / 2, cy = H / 2;
  ctx.beginPath();
  ctx.moveTo(cx + 7 * s, cy); ctx.arc(cx, cy, 7 * s, 0, TAU);
  ctx.moveTo(cx - 7 * s, cy); ctx.lineTo(cx - 21 * s, cy);
  ctx.moveTo(cx + 7 * s, cy); ctx.lineTo(cx + 21 * s, cy);
  ctx.moveTo(cx, cy - 7 * s); ctx.lineTo(cx, cy - 14 * s);
  ctx.strokeStyle = css(hud, a);
  ctx.lineWidth = 1.8 * s;
  ctx.stroke();
}

function drawTarget(ctx, W, H, s, st, view, colors, dim) {
  const ret = st.reticle;
  if (!ret.on) return;
  const sp = view.project(st.bird.pos);
  if (!sp) return;
  const role = colors[ret.role];
  const rgb = [0, 1, 2].map((c) => Math.round(lerp(role[c], 255, ret.flash * 0.7)));
  const a = ret.alpha * dim;
  const cx = sp.x + ret.jitter[0] * H, cy = sp.y + ret.jitter[1] * H;
  const size = ret.sizeFrac * H;
  // 从准星到框的虚引线。
  ctx.beginPath();
  ctx.moveTo(W / 2, H / 2); ctx.lineTo(cx, cy);
  ctx.setLineDash([5 * s, 6 * s]);
  ctx.strokeStyle = css(rgb, 0.35 * a);
  ctx.lineWidth = 1 * s;
  ctx.stroke();
  ctx.setLineDash([]);

  glowOn(ctx, rgb, 8 * s);
  ctx.beginPath();
  cornerBox(ctx, cx, cy, size, size * 0.28, ret.spin);
  // 四边中点向内的短刺，锁定后收成菱形四角的三角。
  const c = Math.cos(ret.spin), sn = Math.sin(ret.spin);
  for (let k = 0; k < 4; k++) {
    const ang = (k * Math.PI) / 2;
    const ux = Math.cos(ang) * c - Math.sin(ang) * sn, uy = Math.cos(ang) * sn + Math.sin(ang) * c;
    const r0 = size / 2 + 4 * s, r1 = size / 2 - (ret.locked ? 4 : 9) * s;
    ctx.moveTo(cx + ux * r0, cy + uy * r0); ctx.lineTo(cx + ux * r1, cy + uy * r1);
  }
  ctx.strokeStyle = css(rgb, a);
  ctx.lineWidth = 2.2 * s;
  ctx.stroke();
  if (ret.locked) {
    if (ret.ringAlpha > 0) {
      ctx.beginPath();
      ctx.arc(cx, cy, ret.ringFrac * H, 0, TAU);
      ctx.strokeStyle = css(rgb, 0.9 * ret.ringAlpha * a);
      ctx.lineWidth = 1.6 * s;
      ctx.stroke();
    }
    ctx.beginPath();
    const ty = cy - size * 0.75 - 6 * s;
    ctx.moveTo(cx, ty + 8 * s); ctx.lineTo(cx - 6 * s, ty); ctx.lineTo(cx + 6 * s, ty); ctx.closePath();
    ctx.fillStyle = css(rgb, a);
    ctx.fill();
  }
  ctx.shadowBlur = 0;

  const lx = cx + size / 2 + 14 * s, ly = cy - size / 2 + 6 * s;
  if (ret.locked) {
    sansText(ctx, '已识别', lx, ly, 16 * s, rgb, a);
    if (ret.blinkOn) strokeText(ctx, 'TRACK', cx, cy - size / 2 - 30 * s, 12 * s, rgb, a, 'center', 2 * s);
  } else {
    sansText(ctx, '识别中', lx, ly, 15 * s, rgb, a);
    strokeText(ctx, '.'.repeat(ret.dots), lx + 48 * s, ly + 3 * s, 10 * s, rgb, a);
  }
  strokeText(ctx, 'PENG·01', lx, ly + 22 * s, 10 * s, rgb, 0.9 * a, 'left', 1 * s);
  sansText(ctx, '距', lx, ly + 42 * s, 12 * s, rgb, 0.9 * a, 'left', 500);
  strokeText(ctx, `${Math.round(st.readout.rangeM)}M`, lx + 17 * s, ly + 42 * s, 10 * s, rgb, 0.9 * a, 'left', 1 * s);
}

function drawRadar(ctx, H, s, st, colors, dim) {
  const boot = st.boot.radar;
  const a = boot * dim;
  if (a <= 0) return;
  const hud = colors.hud;
  const cx = 150 * s, cy = H - 132 * s, R = 82 * s * boot;
  const range = 1500;
  ctx.beginPath();
  for (const f of [1, 2 / 3, 1 / 3]) { ctx.moveTo(cx + R * f, cy); ctx.arc(cx, cy, R * f, 0, TAU); }
  ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
  ctx.strokeStyle = css(hud, 0.55 * a);
  ctx.lineWidth = 1.1 * s;
  ctx.stroke();
  // 扫描扇：十片递增透明度的窄扇。
  const sweep = st.radarSweep % TAU;
  for (let k = 0; k < 10; k++) {
    const a0 = sweep - 0.9 + (k * 0.9) / 10, a1 = a0 + 0.9 / 10 + 0.01;
    ctx.beginPath();
    ctx.moveTo(cx, cy); ctx.arc(cx, cy, R, a0 - Math.PI / 2, a1 - Math.PI / 2); ctx.closePath();
    ctx.fillStyle = css(hud, 0.03 * (k + 1) * a);
    ctx.fill();
  }
  // 回波点：港城真实的楼位，机头朝上，只显示已被激光扫到的。
  const { eye } = st.camera;
  const yaw = (st.camera.yawDeg * Math.PI) / 180;
  const cyw = Math.cos(yaw), syw = Math.sin(yaw);
  const tops = harborCloud().tops;
  for (const [x, z] of tops) {
    const dx = x - eye[0], dz = z - eye[2];
    if (Math.hypot(dx, dz + (eye[2] - PULSE_ORIGIN[2])) > st.scan.radius) continue;
    const rx = dx * cyw - dz * syw, rz = dx * syw + dz * cyw;
    const dist = Math.hypot(rx, rz);
    if (dist > range) continue;
    const bearing = Math.atan2(rx, rz);
    const behind = ((sweep - bearing) % TAU + TAU) % TAU;
    if (behind > 2.6) continue;
    const fade = 1 - behind / 2.6;
    const px = cx + (rx / range) * R, py = cy - (rz / range) * R;
    ctx.fillStyle = css(hud, (0.35 + 0.65 * fade) * a);
    ctx.fillRect(px - 1.5 * s, py - 1.5 * s, 3 * s, 3 * s);
  }
  if (st.reticle.on) {
    const b = st.bird.pos;
    const dx = b[0] - eye[0], dz = b[2] - eye[2];
    const rx = dx * cyw - dz * syw, rz = dx * syw + dz * cyw;
    const rgb = colors[st.reticle.role];
    ctx.fillStyle = css(rgb, a);
    ctx.fillRect(cx + (rx / range) * R - 3 * s, cy - (rz / range) * R - 3 * s, 6 * s, 6 * s);
  }
  ctx.beginPath();
  ctx.moveTo(cx, cy - 5 * s); ctx.lineTo(cx - 4 * s, cy + 4 * s); ctx.lineTo(cx + 4 * s, cy + 4 * s); ctx.closePath();
  ctx.fillStyle = css(hud, a);
  ctx.fill();
  strokeText(ctx, 'LIDAR 1.5KM', cx - R, cy - R - 14 * s, 9 * s, hud, a, 'left', 1 * s);
}

function drawPanel(ctx, W, H, s, st, colors, dim, revealed) {
  const boot = st.boot.panel;
  const a = boot * dim;
  if (a <= 0) return;
  const hud = colors.hud;
  const pw = 290 * s * boot, ph = 168 * s;
  const x0 = W - 320 * s, y0 = H - 210 * s;
  ctx.fillStyle = css(hud, 0.07 * a);
  ctx.fillRect(x0, y0, pw, ph);
  ctx.beginPath();
  const arm = 14 * s;
  ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
  ctx.moveTo(x0 + pw - arm, y0); ctx.lineTo(x0 + pw, y0); ctx.lineTo(x0 + pw, y0 + arm);
  ctx.moveTo(x0 + pw, y0 + ph - arm); ctx.lineTo(x0 + pw, y0 + ph); ctx.lineTo(x0 + pw - arm, y0 + ph);
  ctx.moveTo(x0 + arm, y0 + ph); ctx.lineTo(x0, y0 + ph); ctx.lineTo(x0, y0 + ph - arm);
  ctx.strokeStyle = css(hud, a);
  ctx.lineWidth = 1.6 * s;
  ctx.stroke();
  const r = st.readout;
  const lines = [
    [`SWEEP ${r.sweep.toFixed(2)}`, hud],
    [`PTS ${revealed}`, hud],
    ['TIDE +1.8M', hud],
    ['WIND NE 07', hud],
    [`MODE ${r.mode}`, r.mode === 'LOCK' ? colors.lock : r.mode === 'SEEK' ? colors.warn : hud],
  ];
  lines.forEach(([str, rgb], i) => {
    const typed = clamp((st.t - 1.3 - i * 0.12) / 0.25, 0, 1);
    strokeText(ctx, str.slice(0, Math.floor(str.length * typed)), x0 + 18 * s, y0 + 22 * s + i * 22 * s, 10 * s, rgb, a, 'left', 2 * s);
  });
  sansText(ctx, '远洋导航', x0 + 18 * s, y0 + ph - 20 * s, 13 * s, [235, 248, 255], 0.85 * a * smoothstep(1.9, 2.2, st.t), 'left', 500);
}

function drawClock(ctx, s, st, colors, dim) {
  const a = st.boot.clock * dim;
  if (a <= 0) return;
  const x = 60 * s, y = 62 * s;
  if (Math.floor(st.t * 2) % 2 === 0) {
    ctx.beginPath();
    ctx.arc(x, y, 4 * s, 0, TAU);
    ctx.fillStyle = css(colors.lock, a);
    ctx.fill();
  }
  strokeText(ctx, `REC T+${st.readout.clockSec.toFixed(2).padStart(5, '0')}`, x + 12 * s, y, 10 * s, colors.hud, a, 'left', 1.5 * s);
}

function drawBootLine(ctx, W, H, s, st, hud) {
  const a = st.bootLine.alpha;
  if (a <= 0.01) return;
  const y = H * 0.7;
  const width = strokeWidthOf('LIDAR ONLINE', 16 * s, 3 * s);
  strokeText(ctx, 'LIDAR ONLINE', W / 2, y, 16 * s, hud, a, 'center', 3 * s);
  if (st.bootLine.cursor) {
    ctx.fillStyle = css(hud, a);
    ctx.fillRect(W / 2 + width / 2 + 6 * s, y - 8 * s, 9 * s, 16 * s);
  }
}

function drawTitle(ctx, W, H, s, st, colors) {
  const ti = st.title;
  if (ti.alpha <= 0.01) return;
  const y = H * 0.665;
  const px = Math.round(150 * s);
  ctx.font = `400 ${px}px "MaShanZheng"`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const off = ti.split * W;
  ctx.globalCompositeOperation = 'lighter';
  ctx.fillStyle = css(colors.lock, 0.75 * ti.alpha);
  ctx.fillText('北冥', W / 2 - off, y);
  ctx.fillStyle = css(colors.hud, 0.75 * ti.alpha);
  ctx.fillText('北冥', W / 2 + off, y);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = css([246, 252, 255], ti.alpha);
  ctx.fillText('北冥', W / 2, y);
  const sub = 'NORTH DEEP HARBOR · NIGHT SCAN';
  const subY = H * 0.775;
  const w = strokeWidthOf(sub, 11 * s, 5 * s);
  strokeText(ctx, sub, W / 2, subY, 11 * s, colors.hud, ti.subAlpha, 'center', 5 * s);
  ctx.beginPath();
  const grow = 60 * s * ti.subAlpha;
  ctx.moveTo(W / 2 - w / 2 - 14 * s, subY); ctx.lineTo(W / 2 - w / 2 - 14 * s - grow, subY);
  ctx.moveTo(W / 2 + w / 2 + 14 * s, subY); ctx.lineTo(W / 2 + w / 2 + 14 * s + grow, subY);
  ctx.strokeStyle = css(colors.hud, 0.8 * ti.subAlpha);
  ctx.lineWidth = 1.2 * s;
  ctx.stroke();
}

/** 全部仪表（Canvas2D）。 */
export function drawHud(ctx, W, H, st, view, revealed) {
  const s = H / 720;
  const hud = parseHexColor(st.params.hudColor);
  const colors = { hud, warn: parseHexColor(HEX.warn), lock: parseHexColor(st.params.lockColor) };
  const dim = st.hudDim;
  ctx.save();
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  glowOn(ctx, hud, 5 * s);
  drawFrame(ctx, W, H, s, st, hud, dim);
  drawHeading(ctx, W, s, st, hud, dim);
  drawTape(ctx, H, s, st, hud, dim, 112 * s, 1, st.readout.altM, 5, 5 * s, 10, 'ALT', 'M');
  drawTape(ctx, H, s, st, hud, dim, W - 112 * s, -1, st.readout.speedKmh, 10, 2 * s, 50, 'SPD', 'KM/H');
  drawLadder(ctx, W, H, s, st, view, hud, dim);
  ctx.shadowBlur = 0;
  drawRadar(ctx, H, s, st, colors, dim);
  drawPanel(ctx, W, H, s, st, colors, dim, revealed);
  drawClock(ctx, s, st, colors, dim);
  drawTarget(ctx, W, H, s, st, view, colors, 1);
  glowOn(ctx, hud, 6 * s);
  drawBootLine(ctx, W, H, s, st, hud);
  ctx.shadowBlur = 0;
  drawTitle(ctx, W, H, s, st, colors);
  ctx.restore();
}

// ---------- 屏幕后期 ----------
/** 故障切片（只在故障窗内）、红蓝错位、扫描线、滚动亮带、暗角。输入不改，返回新缓冲。 */
export function screenPost(src, W, H, st) {
  const out = new Uint8ClampedArray(src.length);
  const sx = W / 1280;
  const g = st.glitch.amount;
  const shiftRow = new Int32Array(H);
  let split = 0;
  if (g > 0) {
    split = Math.max(1, Math.round(7 * sx * g));
    for (let i = 0; i < 9; i++) {
      const key = st.glitch.seed * 9 + i;
      const y0 = Math.floor(hash1d(key, 211) * H);
      const bh = Math.max(1, Math.round(((3 + hash1d(key, 223) * 24) * H) / 720));
      const shift = Math.round((hash1d(key, 227) - 0.5) * 120 * sx * g);
      for (let y = y0; y < Math.min(H, y0 + bh); y++) shiftRow[y] = shift;
    }
  }
  const period = Math.max(2, Math.round((3 * H) / 720));
  const { scanline, vignette, rollPos } = st.post;
  const last = W - 1;
  for (let y = 0; y < H; y++) {
    const ny = (y + 0.5) / H;
    let dr = ny - rollPos;
    dr = ((dr % 1) + 1.5) % 1 - 0.5;
    const rowK = (y % period === period - 1 ? 1 - scanline : 1) * (1 + 0.045 * Math.exp(-((dr / 0.03) ** 2)));
    const shift = shiftRow[y];
    const nyc = (ny - 0.5) * 0.82;
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const xs = Math.min(last, Math.max(0, x - shift));
      const nx = (x + 0.5) / W - 0.5;
      const fall = 1 - vignette * smoothstep(0.45, 1.2, 2 * Math.hypot(nx, nyc));
      const k = rowK * fall;
      const o = (row + x) * 4;
      out[o] = src[(row + Math.min(last, xs + split)) * 4] * k;
      out[o + 1] = src[(row + xs) * 4 + 1] * k;
      out[o + 2] = src[(row + Math.max(0, xs - split)) * 4 + 2] * k;
      out[o + 3] = src[o + 3];
    }
  }
  return out;
}

// ---------- 入口 ----------

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  const current = () => evaluate(ctx, resolved, frame ?? 0, sub).styleState;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return screenPost(rgba, w, h, current());
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState?.camera ? externalState : current();
        const { buf, view } = renderCityBuffer(st, W, H, birdPose);
        const img = ctx2d.createImageData(W, H);
        toneMap(buf, W, H, img.data);
        ctx2d.putImageData(img, 0, 0);
        drawHud(ctx2d, W, H, st, view, revealedCount(Math.max(0, st.scan.radius)));
      },
    },
    dispose() {},
  };
}
