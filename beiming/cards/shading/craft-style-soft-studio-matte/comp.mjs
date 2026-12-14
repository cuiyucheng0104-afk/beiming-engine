// 来源：本文件参考 肖雄 sy-style-100 固定快照里 05-3d 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/05-3d/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 柔光影棚实体 · 合成侧：纯 JS 逐像素渲染一间粉彩无缝弧形影棚里的软胶模型。
// 一帧的做法：主光线解析求交（弧形背景、椭球）或在包围球内球面步进（圆角圆饼）→ 每个受光点沿主光方向
// 步进距离场，按「最近距离 ÷ (走过的距离 × 柔光箱张角)」估半影，得到贴地实、远处虚的面光源软影 →
// 沿法线五次取样距离场做环境光遮蔽 → 哑光包裹漫射 + 天光 + 冷补光 + 暖轮廓光 + 地面反弹，
// 外加一层薄清漆（菲涅尔环境倒影与柔光箱的软边矩形高光）；镀铬珠反射一次场景，玻璃灯球两次折射、内含灯芯。
// 之后按深度分四级模糊做景深、四分之一分辨率辉光、线性段加柔肩的色调映射，Canvas2D 叠粗黑体片名。
// process() 只做柔和暗角与逐帧胶片颗粒。纯同构模块：不读时钟、不用全局随机数；DOM 只在 renderCanvas 里用到。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smoothstep } from '../../_style-lib/noise.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { COVE_R, WALL_Z, evaluate } from './evaluate.mjs';

// 屏上文字白名单：只用仓库 fonts/ 子集里有的字（自测逐字核对）。
export const SCREEN_TEXT = Object.freeze({
  sans: Object.freeze(['远航']),
  latin: Object.freeze(['1:24']),
});

// ---------- 色板（显示空间 0..1，载入时转线性） ----------
const toLinear = (rgb) => rgb.map((v) => Math.pow(v, 2.2));
const ALBEDO = Object.freeze({
  teal: toLinear([0.18, 0.6, 0.62]),
  cream: toLinear([0.96, 0.93, 0.87]),
  coral: toLinear([0.96, 0.45, 0.38]),
  butter: toLinear([0.99, 0.82, 0.4]),
  mint: toLinear([0.6, 0.87, 0.77]),
  podium: toLinear([0.98, 0.92, 0.86]),
  hide: toLinear([0.5, 0.61, 0.95]),
  belly: toLinear([0.98, 0.94, 0.9]),
  eye: toLinear([0.08, 0.09, 0.17]),
  bulb: toLinear([0.98, 0.94, 0.84]),
});
const CHROME_TINT = [0.9, 0.9, 0.93];
const GLASS_TINT = [0.94, 0.98, 0.97];
const GLASS_IOR = 1.5;

// ---------- 灯位 ----------
function unit(x, y, z) {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
}
function crossUnit(a, b) {
  return unit(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
}
function panelFrame(dir) {
  const across = crossUnit([0, 1, 0], dir);
  return { w: dir, u: across, v: crossUnit(dir, across) };
}
const KEY = unit(0.6, 0.75, 0.22);
const KEY_FRAME = panelFrame(KEY);
const KEY_RGB = [1.0, 0.95, 0.89];
const KEY_I = 0.8;
const SKY_RGB = [0.93, 0.92, 1.0];
const SKY_I = 0.33;
const FILL = unit(-0.82, 0.3, 0.5);
const FILL_RGB = [0.78, 0.86, 1.0];
const FILL_I = 0.26;
const RIM = unit(-0.32, 0.5, -0.8);
const RIM_RGB = [1.0, 0.87, 0.78];
const RIM_I = 0.5;
const BOUNCE_I = 0.38;
// 背景灯：只打在弧形背景上，竖直的墙比地面吃得多，墙才不发闷。
const WASH_I = 0.38;
const WRAP = 0.32;
const STRIP_FRAME = panelFrame(unit(-0.85, 0.25, -0.45));
const FLAG_FRAME = panelFrame(unit(0.92, 0.12, 0.38));
const LAMP_RGB = [1.0, 0.7, 0.36];
const LAMP_I = 1.3;
const LAMP_CORE = 3.0;
// 柔光箱在地面上投出的一池光：中心略偏右前。
const POOL_X = 0.3;
const POOL_Z = 0.5;

// ---------- 帧内场景状态（setupScene 写入） ----------
let CYC = [0.8, 0.6, 0.5];
let TAN_A = 0.2;
let BOX_U = 0.26;
let BOX_V = 0.19;
let SHEEN = 0.55;
let LAMP_X = 0, LAMP_Y = -9, LAMP_Z = 0, LAMP_POWER = 0, LAMP_GLOW = 0;
const PRIMS = [];
let PRIM_N = 0;

const K_PUCK = 1;
const K_ELL = 2;
const M_MATTE = 0;
const M_GLOSS = 1;
const M_CHROME = 2;
const M_GLASS = 3;

const FAR_T = 60;
const COVE_Y = COVE_R;
const COVE_Z = WALL_Z + COVE_R;

// ---------- 3×3 旋转（行主序，world = R · local） ----------
const IDENT = Object.freeze([1, 0, 0, 0, 1, 0, 0, 0, 1]);
function turnY(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}
function turnZ(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}
function turnX(a) {
  const c = Math.cos(a), s = Math.sin(a);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
function chain(a, b) {
  const m = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) m[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return m;
}
function spin(m, v) {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

// ---------- 图元 ----------
function addPuck(x, z, bottom, r, h, round, sy, sxz, albedo) {
  const hh = h / 2;
  PRIMS.push({
    kind: K_PUCK, mat: M_MATTE, albedo, belly: null,
    cx: x, cy: bottom + hh * sy, cz: z, by: bottom, hh, rr: r, rnd: round, sy, sxz,
    bound: Math.hypot(r * sxz, hh * sy) + 1e-3,
  });
}
// 椭球存 world→local = Rᵀ 的三行。
function addEllipsoid(c, R, ra, rb, rc, mat, albedo, belly = null) {
  PRIMS.push({
    kind: K_ELL, mat, albedo, belly,
    cx: c[0], cy: c[1], cz: c[2],
    a0: R[0], a1: R[3], a2: R[6], a3: R[1], a4: R[4], a5: R[7], a6: R[2], a7: R[5], a8: R[8],
    ra, rb, rc, bound: Math.max(ra, rb, rc) + 1e-3,
  });
}

function addKun(kun) {
  const body = chain(turnY(kun.yaw), turnZ(kun.pitch));
  const place = (v) => {
    const o = spin(body, v);
    return [kun.pos[0] + o[0], kun.pos[1] + o[1], kun.pos[2] + o[2]];
  };
  const swell = 1 + 0.12 * kun.puff;
  addEllipsoid(place([0, 0, 0]), body, 0.55 * (1 - 0.05 * kun.puff), 0.3 * swell, 0.32, M_MATTE, ALBEDO.hide, ALBEDO.belly);
  addEllipsoid(place([-0.46, 0.03, 0]), body, 0.34, 0.19, 0.21, M_MATTE, ALBEDO.hide, ALBEDO.belly);
  const flap = turnZ(kun.tail);
  for (const side of [1, -1]) {
    const off = spin(flap, [-0.15, 0.02, 0.15 * side]);
    addEllipsoid(place([-0.7 + off[0], 0.04 + off[1], off[2]]), chain(chain(body, flap), turnY(0.55 * side)), 0.17, 0.04, 0.12, M_MATTE, ALBEDO.hide);
    addEllipsoid(place([0.1, -0.14, 0.29 * side]), chain(body, turnX(side * (0.55 + 0.4 * kun.fin))), 0.17, 0.035, 0.09, M_MATTE, ALBEDO.hide);
    addEllipsoid(place([0.34, 0.08, 0.235 * side]), IDENT, 0.042, 0.042, 0.042, M_GLOSS, ALBEDO.eye);
  }
}

function setupScene(state) {
  const p = state.params;
  CYC = parseHexColor(p.cycColor).map((v) => Math.pow(v / 255, 2.2));
  TAN_A = p.keySoftness;
  BOX_U = p.keySoftness * 1.3;
  BOX_V = p.keySoftness * 0.95;
  SHEEN = p.sheen;
  PRIMS.length = 0;
  const pod = state.podium;
  addPuck(pod.x, pod.z, 0, pod.r, pod.h, pod.round, 1, 1, ALBEDO.podium);
  for (const piece of state.tower) {
    if (piece.visible) addPuck(piece.x, piece.z, piece.bottom, piece.r, piece.h, piece.round, piece.sy, piece.sxz, ALBEDO[piece.tone]);
  }
  LAMP_POWER = 0;
  LAMP_GLOW = 0;
  if (state.lamp.visible) {
    addEllipsoid(state.lamp.c, IDENT, state.lamp.r, state.lamp.r, state.lamp.r, M_GLASS, ALBEDO.bulb);
    [LAMP_X, LAMP_Y, LAMP_Z] = state.lamp.c;
    LAMP_GLOW = state.lamp.glow;
    LAMP_POWER = LAMP_I * state.lamp.glow;
  }
  for (const b of state.buoys) {
    if (b.visible) addEllipsoid([b.x, b.bottom + b.r * b.sy, b.z], IDENT, b.r * b.sxz, b.r * b.sy, b.r * b.sxz, M_MATTE, ALBEDO[b.tone]);
  }
  if (state.kun.visible) addKun(state.kun);
  if (state.pearl.visible) addEllipsoid(state.pearl.c, IDENT, state.pearl.r, state.pearl.r, state.pearl.r, M_CHROME, CHROME_TINT);
  PRIM_N = PRIMS.length;
}

// ---------- 距离场 ----------
function puckDist(q, x, y, z) {
  const lx = (x - q.cx) / q.sxz;
  const lz = (z - q.cz) / q.sxz;
  const ly = (y - q.by) / q.sy - q.hh;
  const radial = Math.sqrt(lx * lx + lz * lz) - (q.rr - q.rnd);
  const axial = Math.abs(ly) - (q.hh - q.rnd);
  const or = radial > 0 ? radial : 0;
  const oa = axial > 0 ? axial : 0;
  const inside = Math.min(Math.max(radial, axial), 0);
  return (inside + Math.sqrt(or * or + oa * oa) - q.rnd) * Math.min(q.sy, q.sxz);
}
function ellDist(q, x, y, z) {
  const wx = x - q.cx, wy = y - q.cy, wz = z - q.cz;
  const lx = q.a0 * wx + q.a1 * wy + q.a2 * wz;
  const ly = q.a3 * wx + q.a4 * wy + q.a5 * wz;
  const lz = q.a6 * wx + q.a7 * wy + q.a8 * wz;
  const ux = lx / q.ra, uy = ly / q.rb, uz = lz / q.rc;
  const k0 = Math.sqrt(ux * ux + uy * uy + uz * uz);
  const vx = ux / q.ra, vy = uy / q.rb, vz = uz / q.rc;
  const k1 = Math.sqrt(vx * vx + vy * vy + vz * vz);
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(q.ra, q.rb, q.rc);
}
function primDist(q, x, y, z) {
  return q.kind === K_PUCK ? puckDist(q, x, y, z) : ellDist(q, x, y, z);
}
/** 到弧形背景的距离（屋内为正）：墙角区是到四分之一圆弧的距离，其余取到地面、到背墙的较小者。 */
export function coveDist(y, z) {
  const dy = y - COVE_Y, dz = z - COVE_Z;
  if (dy < 0 && dz < 0) return COVE_R - Math.sqrt(dy * dy + dz * dz);
  return Math.min(y, z - WALL_Z);
}

// ---------- 求交 ----------
let HIT_T = 0;
let HIT_ID = -2; // -1 弧形背景，-2 什么也没打中
let NX = 0, NY = 0, NZ = 0, BELLY_W = 0;

function hitCove(ox, oy, oz, dx, dy, dz) {
  let best = Infinity;
  if (dy < -1e-9) {
    const t = -oy / dy;
    if (oz + dz * t >= COVE_Z) best = t;
  }
  if (dz < -1e-9) {
    const t = (WALL_Z - oz) / dz;
    if (t < best && oy + dy * t >= COVE_Y) best = t;
  }
  const a = dy * dy + dz * dz;
  if (a > 1e-12) {
    const py = oy - COVE_Y, pz = oz - COVE_Z;
    const b = py * dy + pz * dz;
    const disc = b * b - a * (py * py + pz * pz - COVE_R * COVE_R);
    if (disc >= 0) {
      const t = (-b + Math.sqrt(disc)) / a;
      if (t > 1e-4 && t < best && oy + dy * t <= COVE_Y && oz + dz * t <= COVE_Z) best = t;
    }
  }
  return best;
}

function hitEllipsoid(q, ox, oy, oz, dx, dy, dz) {
  const wx = ox - q.cx, wy = oy - q.cy, wz = oz - q.cz;
  const lx = (q.a0 * wx + q.a1 * wy + q.a2 * wz) / q.ra;
  const ly = (q.a3 * wx + q.a4 * wy + q.a5 * wz) / q.rb;
  const lz = (q.a6 * wx + q.a7 * wy + q.a8 * wz) / q.rc;
  const ex = (q.a0 * dx + q.a1 * dy + q.a2 * dz) / q.ra;
  const ey = (q.a3 * dx + q.a4 * dy + q.a5 * dz) / q.rb;
  const ez = (q.a6 * dx + q.a7 * dy + q.a8 * dz) / q.rc;
  const a = ex * ex + ey * ey + ez * ez;
  const b = lx * ex + ly * ey + lz * ez;
  const disc = b * b - a * (lx * lx + ly * ly + lz * lz - 1);
  if (disc < 0) return -1;
  const s = Math.sqrt(disc);
  let t = (-b - s) / a;
  if (t < 1e-4) t = (-b + s) / a;
  return t < 1e-4 ? -1 : t;
}

function hitPuck(q, ox, oy, oz, dx, dy, dz, t0, t1) {
  let t = Math.max(t0, 1e-4);
  for (let i = 0; i < 72; i++) {
    const d = puckDist(q, ox + dx * t, oy + dy * t, oz + dz * t);
    if (d < 2e-4 * (1 + t)) return t;
    t += d;
    if (t > t1) return -1;
  }
  return -1;
}

function traceScene(ox, oy, oz, dx, dy, dz) {
  let best = hitCove(ox, oy, oz, dx, dy, dz);
  let id = best < Infinity ? -1 : -2;
  for (let i = 0; i < PRIM_N; i++) {
    const q = PRIMS[i];
    const lx = q.cx - ox, ly = q.cy - oy, lz = q.cz - oz;
    const tca = lx * dx + ly * dy + lz * dz;
    const r2 = q.bound * q.bound;
    const d2 = lx * lx + ly * ly + lz * lz - tca * tca;
    if (d2 > r2) continue;
    const thc = Math.sqrt(r2 - d2);
    if (tca + thc < 1e-4 || tca - thc > best) continue;
    const t = q.kind === K_ELL
      ? hitEllipsoid(q, ox, oy, oz, dx, dy, dz)
      : hitPuck(q, ox, oy, oz, dx, dy, dz, tca - thc, Math.min(tca + thc, best));
    if (t > 0 && t < best) {
      best = t;
      id = i;
    }
  }
  HIT_T = best;
  HIT_ID = id;
}

function coveNormal(y, z) {
  if (z >= COVE_Z) { NX = 0; NY = 1; NZ = 0; return; }
  if (y >= COVE_Y) { NX = 0; NY = 0; NZ = 1; return; }
  const ny = COVE_Y - y, nz = COVE_Z - z;
  const l = Math.sqrt(ny * ny + nz * nz) || 1;
  NX = 0; NY = ny / l; NZ = nz / l;
}

function primNormal(q, x, y, z) {
  BELLY_W = 0;
  if (q.kind === K_ELL) {
    const wx = x - q.cx, wy = y - q.cy, wz = z - q.cz;
    const lx = q.a0 * wx + q.a1 * wy + q.a2 * wz;
    const ly = q.a3 * wx + q.a4 * wy + q.a5 * wz;
    const lz = q.a6 * wx + q.a7 * wy + q.a8 * wz;
    const gx = lx / (q.ra * q.ra), gy = ly / (q.rb * q.rb), gz = lz / (q.rc * q.rc);
    const nx = q.a0 * gx + q.a3 * gy + q.a6 * gz;
    const ny = q.a1 * gx + q.a4 * gy + q.a7 * gz;
    const nz = q.a2 * gx + q.a5 * gy + q.a8 * gz;
    const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    NX = nx / l; NY = ny / l; NZ = nz / l;
    if (q.belly) BELLY_W = smoothstep(-0.12, -0.45, ly / q.rb);
    return;
  }
  const e = 7e-4;
  const a = puckDist(q, x + e, y - e, z - e);
  const b = puckDist(q, x - e, y - e, z + e);
  const c = puckDist(q, x - e, y + e, z - e);
  const d = puckDist(q, x + e, y + e, z + e);
  const nx = a - b - c + d, ny = -a - b + c + d, nz = -a + b - c + d;
  const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
  NX = nx / l; NY = ny / l; NZ = nz / l;
}

// ---------- 软影与遮蔽 ----------
const NEAR_LIST = new Int32Array(64);
const SHADOW_LIST = new Int32Array(64);
const AO_STEPS = [0.03, 0.09, 0.18, 0.3, 0.46];
const AO_GAIN = 1.65;

/** 玻璃球对主光的透光：解析的最近距离 ÷ 锥宽，玻璃只挡掉一半光。 */
function glassPass(along, perp, radius) {
  if (along <= 0) return 1;
  const k = clamp(0.5 + (0.5 * (perp - radius)) / (along * TAN_A), 0, 1);
  return 1 - 0.5 * (1 - k * k * (3 - 2 * k));
}

/**
 * 面光源软影：先挑出光锥会扫到的遮挡物，再沿主光方向步进它们的距离场，
 * 记下「距离 ÷ (走过的距离 × 张角)」的最小值（-1 全遮、+1 全亮），平滑后即透光率。
 * skip 是受光面所在的凸体自身（凸体挡不住自己朝光的一面，背光一面由包裹漫射收暗）。
 */
function keyShadow(px, py, pz, skip) {
  let n = 0;
  let tEnd = 0;
  let pass = 1;
  for (let i = 0; i < PRIM_N; i++) {
    if (i === skip) continue;
    const q = PRIMS[i];
    const vx = q.cx - px, vy = q.cy - py, vz = q.cz - pz;
    const along = vx * KEY[0] + vy * KEY[1] + vz * KEY[2];
    if (along < -q.bound) continue;
    const perp2 = Math.max(vx * vx + vy * vy + vz * vz - along * along, 0);
    const reach = q.bound + Math.max(along, 0) * TAN_A + 0.02;
    if (perp2 > reach * reach) continue;
    if (q.mat === M_GLASS) {
      pass *= glassPass(along, Math.sqrt(perp2), q.ra);
      continue;
    }
    SHADOW_LIST[n++] = i;
    if (along + q.bound > tEnd) tEnd = along + q.bound;
  }
  if (n === 0) return pass;
  let t = 0.012;
  let low = 1;
  for (let s = 0; s < 56 && t < tEnd + 0.05; s++) {
    const x = px + KEY[0] * t, y = py + KEY[1] * t, z = pz + KEY[2] * t;
    let h = 1e9;
    for (let k = 0; k < n; k++) {
      const d = primDist(PRIMS[SHADOW_LIST[k]], x, y, z);
      if (d < h) h = d;
    }
    const r = h / (TAN_A * t);
    if (r < low) {
      low = r;
      if (low <= -1) break;
    }
    t += clamp(Math.abs(h), 0.012, 0.3);
  }
  const k = clamp(0.5 + 0.5 * low, 0, 1);
  return k * k * (3 - 2 * k) * pass;
}

/** 环境光遮蔽：沿法线五次取样，到弧形背景与附近图元的距离比预期短多少就暗多少。 */
function ambientOcc(px, py, pz, nx, ny, nz) {
  let n = 0;
  for (let i = 0; i < PRIM_N; i++) {
    const q = PRIMS[i];
    const vx = q.cx - px, vy = q.cy - py, vz = q.cz - pz;
    // 最远一次取样离表面 0.46，图元要在「包围半径 + 两倍取样距离」内才可能挡到它。
    const reach = q.bound + 0.95;
    if (vx * vx + vy * vy + vz * vz < reach * reach) NEAR_LIST[n++] = i;
  }
  let occ = 0;
  let w = 1;
  for (let s = 0; s < AO_STEPS.length; s++) {
    const d = AO_STEPS[s];
    const x = px + nx * d, y = py + ny * d, z = pz + nz * d;
    let near = coveDist(y, z);
    for (let k = 0; k < n; k++) {
      const v = primDist(PRIMS[NEAR_LIST[k]], x, y, z);
      if (v < near) near = v;
    }
    occ += (d - near) * w;
    w *= 0.62;
  }
  return clamp(1 - AO_GAIN * occ, 0, 1);
}

// ---------- 环境（供清漆、镀铬、玻璃取倒影） ----------
function panelMask(frame, rx, ry, rz, hu, hv, soft) {
  const w = rx * frame.w[0] + ry * frame.w[1] + rz * frame.w[2];
  if (w <= 0) return 0;
  const a = Math.abs((rx * frame.u[0] + ry * frame.u[1] + rz * frame.u[2]) / w);
  const b = Math.abs((rx * frame.v[0] + ry * frame.v[1] + rz * frame.v[2]) / w);
  if (a > hu + soft || b > hv + soft) return 0;
  return (1 - smoothstep(hu - soft, hu + soft, a)) * (1 - smoothstep(hv - soft, hv + soft, b));
}

/**
 * 屋里的颜色：下半是地面色、往上渐亮成背墙色；左后一条竖灯条，右侧一块吸光黑旗让金属有暗部。
 * rough 让灯条倒影变宽变软（总亮度大致守恒），哑光清漆上就不会出现刀刻一样的亮线。
 */
function roomInto(rx, ry, rz, out, rough = 0) {
  const up = smoothstep(-0.35, 0.9, ry);
  const level = 0.5 + 0.62 * up;
  const halfW = 0.05 + 0.5 * rough;
  const strip = ((3.2 * 0.05) / halfW) * panelMask(STRIP_FRAME, rx, ry, rz, halfW, 0.8 + rough, 0.03 + rough);
  const flag = 1 - 0.78 * panelMask(FLAG_FRAME, rx, ry, rz, 0.42, 0.6, 0.25);
  out[0] = (CYC[0] * level + 0.06 * up + strip) * flag;
  out[1] = (CYC[1] * level + 0.06 * up + strip) * flag;
  out[2] = (CYC[2] * level + 0.07 * up + strip) * flag;
}
function skyInto(rx, ry, rz, out) {
  roomInto(rx, ry, rz, out);
  const box = 9 * panelMask(KEY_FRAME, rx, ry, rz, BOX_U, BOX_V, 0.04);
  out[0] += KEY_RGB[0] * box;
  out[1] += KEY_RGB[1] * box;
  out[2] += KEY_RGB[2] * box;
}

// ---------- 着色 ----------
const SCRATCH = [0, 1, 2, 3].map(() => new Float64Array(3));
const ENV = new Float64Array(3);
let LAST_SHADOW = 1;
let LAST_AO = 1;

function lightSurface(px, py, pz, nx, ny, nz, ar, ag, ab, self, onCove, cheap, out) {
  const ndl = nx * KEY[0] + ny * KEY[1] + nz * KEY[2];
  const wrap = onCove ? Math.max(ndl, 0) : Math.max((ndl + WRAP) / (1 + WRAP), 0);
  let sh = 1;
  let ao = 1;
  if (!cheap) {
    // 凸体不自投影：明暗交界交给包裹漫射去柔化，否则交界处会出一道硬缝。
    sh = wrap > 0 ? keyShadow(px + nx * 2e-3, py + ny * 2e-3, pz + nz * 2e-3, self) : 0;
    ao = ambientOcc(px, py, pz, nx, ny, nz);
  }
  LAST_SHADOW = sh;
  LAST_AO = ao;
  const ddx = px - POOL_X, ddz = pz - POOL_Z;
  const pool = 0.58 + 0.62 * Math.exp(-(ddx * ddx + ddz * ddz) * 0.08);
  const key = KEY_I * wrap * sh * pool;
  const sky = SKY_I * ao * (0.82 + 0.18 * ny);
  const fill = FILL_I * Math.max(nx * FILL[0] + ny * FILL[1] + nz * FILL[2], 0) * (0.4 + 0.6 * ao);
  let rim = 0;
  let bounce = 0;
  let wash = 0;
  if (onCove) wash = WASH_I * (1 - 0.65 * ny) * (0.6 + 0.4 * ao);
  else {
    const rd = Math.max(nx * RIM[0] + ny * RIM[1] + nz * RIM[2], 0);
    rim = RIM_I * rd * rd * ao;
    bounce = BOUNCE_I * ao * clamp(0.5 - 0.5 * ny, 0, 1);
  }
  let lamp = 0;
  if (LAMP_POWER > 0) {
    const lx = LAMP_X - px, ly = LAMP_Y - py, lz = LAMP_Z - pz;
    const d2 = lx * lx + ly * ly + lz * lz;
    const facing = Math.max((nx * lx + ny * ly + nz * lz) / Math.sqrt(d2 + 1e-9), 0);
    lamp = (LAMP_POWER * facing) / (1 + 3 * d2);
  }
  out[0] = ar * (KEY_RGB[0] * key + SKY_RGB[0] * sky + FILL_RGB[0] * fill + wash + RIM_RGB[0] * rim + CYC[0] * bounce + LAMP_RGB[0] * lamp);
  out[1] = ag * (KEY_RGB[1] * key + SKY_RGB[1] * sky + FILL_RGB[1] * fill + wash + RIM_RGB[1] * rim + CYC[1] * bounce + LAMP_RGB[1] * lamp);
  out[2] = ab * (KEY_RGB[2] * key + SKY_RGB[2] * sky + FILL_RGB[2] * fill + wash + RIM_RGB[2] * rim + CYC[2] * bounce + LAMP_RGB[2] * lamp);
}

/** 薄清漆：菲涅尔加权的屋内倒影 + 柔光箱放宽成软边矩形的高光（受软影遮挡）。 */
function addCoat(dx, dy, dz, nx, ny, nz, amount, rough, out) {
  if (amount <= 0) return;
  const dn = dx * nx + dy * ny + dz * nz;
  const cosV = Math.max(-dn, 0);
  const m = 1 - cosV;
  const f = 0.04 + 0.96 * m * m * m * m * m;
  const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
  roomInto(rx, ry, rz, ENV, rough);
  const hl = 4 * LAST_SHADOW * panelMask(KEY_FRAME, rx, ry, rz, BOX_U + rough, BOX_V + rough, 0.05 + rough);
  const spec = (0.05 + f) * hl;
  const env = f * 0.85;
  out[0] += amount * (env * ENV[0] + spec * KEY_RGB[0]);
  out[1] += amount * (env * ENV[1] + spec * KEY_RGB[1]);
  out[2] += amount * (env * ENV[2] + spec * KEY_RGB[2]);
}

function refractDir(dx, dy, dz, nx, ny, nz, eta, out) {
  const c = -(dx * nx + dy * ny + dz * nz);
  const k = 1 - eta * eta * (1 - c * c);
  if (k < 0) {
    out[0] = dx + 2 * c * nx; out[1] = dy + 2 * c * ny; out[2] = dz + 2 * c * nz;
    return false;
  }
  const f = eta * c - Math.sqrt(k);
  out[0] = eta * dx + f * nx; out[1] = eta * dy + f * ny; out[2] = eta * dz + f * nz;
  return true;
}

const BEND_A = new Float64Array(3);
const BEND_B = new Float64Array(3);

/** 玻璃灯球：菲涅尔倒影 + 进球折射；折射光先找灯芯（亮灯后自发光），找不到再出球看身后的场景。 */
function shadeGlass(q, px, py, pz, dx, dy, dz, nx, ny, nz, depth, out) {
  const cosI = Math.max(-(dx * nx + dy * ny + dz * nz), 0);
  const m = 1 - cosI;
  const fres = 0.04 + 0.96 * m * m * m * m * m;
  const dn = -cosI;
  const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
  skyInto(rx, ry, rz, ENV);
  refractDir(dx, dy, dz, nx, ny, nz, 1 / GLASS_IOR, BEND_A);
  const R = q.ra;
  const core = R * 0.46;
  const ox = px - q.cx, oy = py - q.cy, oz = pz - q.cz;
  const b = ox * BEND_A[0] + oy * BEND_A[1] + oz * BEND_A[2];
  const cc = ox * ox + oy * oy + oz * oz - core * core;
  const disc = b * b - cc;
  const tmp = SCRATCH[Math.min(depth + 1, 3)];
  if (disc > 0 && -b - Math.sqrt(disc) > 0) {
    const tc = -b - Math.sqrt(disc);
    const hx = ox + BEND_A[0] * tc, hy = oy + BEND_A[1] * tc, hz = oz + BEND_A[2] * tc;
    const lit = 0.35 + 0.65 * Math.max((hx * KEY[0] + hy * KEY[1] + hz * KEY[2]) / core, 0);
    const e = LAMP_CORE * LAMP_GLOW;
    for (let c = 0; c < 3; c++) tmp[c] = ALBEDO.bulb[c] * lit * (1 - LAMP_GLOW) + LAMP_RGB[c] * e;
  } else {
    // 球面上的点出射：沿折射方向的另一个交点。
    const s = -2 * b;
    const ex = px + BEND_A[0] * s, ey = py + BEND_A[1] * s, ez = pz + BEND_A[2] * s;
    const enx = (q.cx - ex) / R, eny = (q.cy - ey) / R, enz = (q.cz - ez) / R;
    refractDir(BEND_A[0], BEND_A[1], BEND_A[2], enx, eny, enz, GLASS_IOR, BEND_B);
    const bx = BEND_B[0], by = BEND_B[1], bz = BEND_B[2];
    if (depth < 2) shadeRay(ex + bx * 3e-3, ey + by * 3e-3, ez + bz * 3e-3, bx, by, bz, depth + 1, tmp);
    else skyInto(bx, by, bz, tmp);
  }
  const glow = 0.3 * LAMP_GLOW;
  for (let c = 0; c < 3; c++) {
    out[c] = tmp[c] * GLASS_TINT[c] * (1 - fres) + ENV[c] * fres + LAMP_RGB[c] * glow;
  }
}

/** 追一条光线并写出 HDR 线性颜色；depth > 0 的次级光线不算软影与遮蔽。 */
let PRIMARY_T = FAR_T;
let PRIMARY_ID = -2;
function shadeRay(ox, oy, oz, dx, dy, dz, depth, out) {
  traceScene(ox, oy, oz, dx, dy, dz);
  const id = HIT_ID;
  const t = HIT_T;
  if (depth === 0) {
    PRIMARY_T = id === -2 ? FAR_T : Math.min(t, FAR_T);
    PRIMARY_ID = id;
  }
  if (id === -2) {
    skyInto(dx, dy, dz, out);
    return;
  }
  const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
  const cheap = depth > 0;
  if (id === -1) {
    coveNormal(py, pz);
    const lift = 0.93 + 0.1 * smoothstep(0.2, 3.2, py);
    lightSurface(px, py, pz, NX, NY, NZ, CYC[0] * lift, CYC[1] * lift, CYC[2] * lift, -1, true, cheap, out);
    return;
  }
  const q = PRIMS[id];
  primNormal(q, px, py, pz);
  const nx = NX, ny = NY, nz = NZ;
  if (q.mat === M_GLASS) {
    shadeGlass(q, px, py, pz, dx, dy, dz, nx, ny, nz, depth, out);
    return;
  }
  if (q.mat === M_CHROME) {
    const dn = dx * nx + dy * ny + dz * nz;
    const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
    const tmp = SCRATCH[Math.min(depth + 1, 3)];
    if (depth < 1) shadeRay(px + nx * 2e-3, py + ny * 2e-3, pz + nz * 2e-3, rx, ry, rz, depth + 1, tmp);
    else skyInto(rx, ry, rz, tmp);
    const ao = cheap ? 1 : ambientOcc(px, py, pz, nx, ny, nz);
    const k = 0.55 + 0.45 * ao;
    out[0] = tmp[0] * CHROME_TINT[0] * k;
    out[1] = tmp[1] * CHROME_TINT[1] * k;
    out[2] = tmp[2] * CHROME_TINT[2] * k;
    return;
  }
  let ar = q.albedo[0], ag = q.albedo[1], ab = q.albedo[2];
  const bw = BELLY_W;
  if (bw > 0) {
    ar += (q.belly[0] - ar) * bw;
    ag += (q.belly[1] - ag) * bw;
    ab += (q.belly[2] - ab) * bw;
  }
  lightSurface(px, py, pz, nx, ny, nz, ar, ag, ab, id, false, cheap, out);
  if (q.mat === M_GLOSS) addCoat(dx, dy, dz, nx, ny, nz, 1, 0.02, out);
  else addCoat(dx, dy, dz, nx, ny, nz, SHEEN, 0.22, out);
}

// ---------- 相机 ----------
function cameraBasis(cam, w, h) {
  const f = unit(cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]);
  const r = crossUnit(f, [0, 1, 0]);
  const u = crossUnit(r, f);
  const ty = Math.tan((cam.fov * Math.PI) / 360);
  return { eye: cam.eye, f, r, u, tx: (ty * w) / h, ty, w, h };
}
const RAY = new Float64Array(3);
function rayThrough(B, sx, sy) {
  const a = ((2 * sx) / B.w - 1) * B.tx;
  const b = (1 - (2 * sy) / B.h) * B.ty;
  const x = B.f[0] + B.r[0] * a + B.u[0] * b;
  const y = B.f[1] + B.r[1] * a + B.u[1] * b;
  const z = B.f[2] + B.r[2] * a + B.u[2] * b;
  const l = Math.sqrt(x * x + y * y + z * z);
  RAY[0] = x / l; RAY[1] = y / l; RAY[2] = z / l;
}

/** 纯函数：给定求值状态与画幅，返回 HDR 线性 RGB、每像素到相机的距离。 */
export function renderHdr(state, w, h) {
  setupScene(state);
  const B = cameraBasis(state.camera, w, h);
  const [ex, ey, ez] = B.eye;
  const hdr = new Float32Array(w * h * 3);
  const depth = new Float32Array(w * h);
  const ids = new Int16Array(w * h);
  const px = SCRATCH[0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      rayThrough(B, x + 0.5, y + 0.5);
      shadeRay(ex, ey, ez, RAY[0], RAY[1], RAY[2], 0, px);
      hdr[i * 3] = px[0]; hdr[i * 3 + 1] = px[1]; hdr[i * 3 + 2] = px[2];
      depth[i] = PRIMARY_T;
      ids[i] = PRIMARY_ID;
    }
  }
  // 轮廓 2×2 超采样：和右邻、下邻不是同一图元的像素重采四次。
  const edges = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if ((x + 1 < w && ids[i] !== ids[i + 1]) || (y + 1 < h && ids[i] !== ids[i + w])) edges.push(i);
    }
  }
  for (const i of edges) {
    const x = i % w, y = (i - x) / w;
    let r = 0, g = 0, b = 0;
    for (let s = 0; s < 4; s++) {
      rayThrough(B, x + 0.25 + 0.5 * (s & 1), y + 0.25 + 0.5 * (s >> 1));
      shadeRay(ex, ey, ez, RAY[0], RAY[1], RAY[2], 0, px);
      r += px[0]; g += px[1]; b += px[2];
    }
    hdr[i * 3] = r / 4; hdr[i * 3 + 1] = g / 4; hdr[i * 3 + 2] = b / 4;
  }
  return { hdr, depth };
}

// ---------- 镜头：景深、辉光、色调 ----------
const COC_GAIN = 24;
const MAX_COC = 14;
const BLOOM_FROM = 1.15;
const BLOOM_GAIN = 0.28;
const LINEAR_TO = 0.62;
const TONE_LUT_SIZE = 4096;
const ENCODE_LUT = (() => {
  const lut = new Uint8Array(TONE_LUT_SIZE);
  for (let i = 0; i < TONE_LUT_SIZE; i++) lut[i] = Math.round(255 * Math.pow(i / (TONE_LUT_SIZE - 1), 1 / 2.2));
  return lut;
})();
/** 线性段到 0.62，之后指数柔肩渐近 1：粉彩不被压灰，高光滚落得软。 */
function softShoulder(v) {
  if (v <= LINEAR_TO) return v > 0 ? v : 0;
  return LINEAR_TO + (1 - LINEAR_TO) * (1 - Math.exp(-(v - LINEAR_TO) / (1 - LINEAR_TO)));
}

function boxBlur(buf, tmp, w, h, ch, r) {
  if (r < 1) return;
  const inv = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let c = 0; c < ch; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += buf[(row + Math.min(Math.max(k, 0), w - 1)) * ch + c];
      for (let x = 0; x < w; x++) {
        tmp[(row + x) * ch + c] = acc * inv;
        acc += buf[(row + Math.min(x + r + 1, w - 1)) * ch + c] - buf[(row + Math.max(x - r, 0)) * ch + c];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < ch; c++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[(Math.min(Math.max(k, 0), h - 1) * w + x) * ch + c];
      for (let y = 0; y < h; y++) {
        buf[(y * w + x) * ch + c] = acc * inv;
        acc += tmp[(Math.min(y + r + 1, h - 1) * w + x) * ch + c] - tmp[(Math.max(y - r, 0) * w + x) * ch + c];
      }
    }
  }
}

let LENS = null;
function lensBuffers(w, h) {
  if (LENS && LENS.w === w && LENS.h === h) return LENS;
  const n = w * h;
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  LENS = {
    w, h, bw, bh,
    coc: new Float32Array(n), near: new Float32Array(n), tmp1: new Float32Array(n),
    l1: new Float32Array(n * 4), l2: new Float32Array(n * 4), l3: new Float32Array(n * 4),
    mix: new Float32Array(n * 3), tmp4: new Float32Array(n * 4),
    bloom: new Float32Array(bw * bh * 3), btmp: new Float32Array(bw * bh * 3),
  };
  return LENS;
}

/** HDR → 8 位：按距离焦平面的远近在四级加权模糊之间插值（前景虚边向外扩散），再叠辉光、柔肩映射。 */
export function developRgba(hdr, depth, w, h, state, out = null) {
  const L = lensBuffers(w, h);
  const n = w * h;
  const cam = state.camera;
  const scale = h / 720;
  const gain = cam.aperture * state.params.aperture * COC_GAIN * scale;
  let col = hdr;
  if (gain > 1e-3) {
    const maxCoc = MAX_COC * scale;
    const invFocus = 1 / cam.focusDist;
    for (let i = 0; i < n; i++) {
      const z = depth[i];
      const c = Math.min(gain * Math.abs(invFocus - 1 / z), maxCoc);
      L.coc[i] = c;
      // 只有明显虚掉的前景才向外扩散虚边，焦点主体自身的前半边不算。
      L.near[i] = z < cam.focusDist ? Math.max(c - 1.5 * scale, 0) : 0;
    }
    const spread = Math.max(1, Math.round(maxCoc * 0.45));
    boxBlur(L.near, L.tmp1, w, h, 1, spread);
    boxBlur(L.near, L.tmp1, w, h, 1, spread);
    for (let i = 0; i < n; i++) L.coc[i] = Math.max(L.coc[i], Math.min(L.near[i] * 1.8, maxCoc));
    // 模糊层按「源像素自己该多虚」加权：清晰的主体不往虚掉的背景里渗色。
    const s1 = 2.8 * scale, s2 = 5.9 * scale, s3 = 10.4 * scale;
    const sharp = 0.45 * scale;
    for (let i = 0; i < n; i++) {
      const wgt = 0.02 + clamp((L.coc[i] - sharp) / s1, 0, 1);
      const o = i * 3, o4 = i * 4;
      L.l1[o4] = hdr[o] * wgt; L.l1[o4 + 1] = hdr[o + 1] * wgt; L.l1[o4 + 2] = hdr[o + 2] * wgt; L.l1[o4 + 3] = wgt;
    }
    const radii = [2, 4, 7].map((r) => Math.max(1, Math.round(r * scale)));
    boxBlur(L.l1, L.tmp4, w, h, 4, radii[0]); boxBlur(L.l1, L.tmp4, w, h, 4, radii[0]);
    L.l2.set(L.l1);
    boxBlur(L.l2, L.tmp4, w, h, 4, radii[1]); boxBlur(L.l2, L.tmp4, w, h, 4, radii[1]);
    L.l3.set(L.l2);
    boxBlur(L.l3, L.tmp4, w, h, 4, radii[2]); boxBlur(L.l3, L.tmp4, w, h, 4, radii[2]);
    const pick = (lvl, i4, c) => lvl[i4 + c] / lvl[i4 + 3];
    for (let i = 0; i < n; i++) {
      const c = L.coc[i] - sharp;
      const o = i * 3, o4 = i * 4;
      for (let ch = 0; ch < 3; ch++) {
        const base = hdr[o + ch];
        let v;
        if (c <= 0) v = base;
        else if (c < s1) v = base + (pick(L.l1, o4, ch) - base) * (c / s1);
        else if (c < s2) { const a = pick(L.l1, o4, ch); v = a + (pick(L.l2, o4, ch) - a) * ((c - s1) / (s2 - s1)); }
        else if (c < s3) { const a = pick(L.l2, o4, ch); v = a + (pick(L.l3, o4, ch) - a) * ((c - s2) / (s3 - s2)); }
        else v = pick(L.l3, o4, ch);
        L.mix[o + ch] = v;
      }
    }
    col = L.mix;
  }
  // 辉光：超过阈值的部分累到四分之一分辨率，模糊后加回。
  const { bw, bh } = L;
  L.bloom.fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const m = Math.max(col[o], col[o + 1], col[o + 2]);
      if (m <= BLOOM_FROM) continue;
      const k = (m - BLOOM_FROM) / m / 16;
      const bo = ((y >> 2) * bw + (x >> 2)) * 3;
      L.bloom[bo] += col[o] * k; L.bloom[bo + 1] += col[o + 1] * k; L.bloom[bo + 2] += col[o + 2] * k;
    }
  }
  boxBlur(L.bloom, L.btmp, bw, bh, 3, 3);
  boxBlur(L.bloom, L.btmp, bw, bh, 3, 3);
  const rgba = out ?? new Uint8ClampedArray(n * 4);
  const expo = state.exposure;
  const top = TONE_LUT_SIZE - 1;
  for (let y = 0; y < h; y++) {
    const fy = clamp(y / 4 - 0.5, 0, bh - 1.001);
    const y0 = fy | 0, ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp(x / 4 - 0.5, 0, bw - 1.001);
      const x0 = fx | 0, ax = fx - x0;
      const b00 = (y0 * bw + x0) * 3, b10 = b00 + 3, b01 = b00 + bw * 3, b11 = b01 + 3;
      const o = (y * w + x) * 3;
      const q = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const glow = (L.bloom[b00 + c] * (1 - ax) + L.bloom[b10 + c] * ax) * (1 - ay)
          + (L.bloom[b01 + c] * (1 - ax) + L.bloom[b11 + c] * ax) * ay;
        const v = softShoulder((col[o + c] + glow * BLOOM_GAIN) * expo);
        rgba[q + c] = ENCODE_LUT[(Math.min(v, 1) * top) | 0];
      }
      rgba[q + 3] = 255;
    }
  }
  return rgba;
}

/** 纯函数：一帧的 8 位 RGBA（不含文字层），供自测与离屏宿主使用。 */
export function renderFrameRgba(state, w, h) {
  const { hdr, depth } = renderHdr(state, w, h);
  return developRgba(hdr, depth, w, h, state);
}

/** 自测用：沿世界坐标里一条线段取主光透光率（0 全影，1 全亮）。 */
export function keyShadowLine(state, from, to, samples) {
  setupScene(state);
  const out = [];
  for (let i = 0; i < samples; i++) {
    const k = samples > 1 ? i / (samples - 1) : 0;
    out.push(keyShadow(from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k, from[2] + (to[2] - from[2]) * k, -1));
  }
  return out;
}

// ---------- 片名层 ----------
const INK = 'rgb(74, 40, 46)';
function drawTitle(ctx2d, w, h, text) {
  const live = text.chars.filter((c) => c.alpha > 0.01);
  if (!live.length && text.subtitleAlpha <= 0.01) return;
  const px = Math.round(h * 0.13);
  ctx2d.save();
  ctx2d.font = `900 ${px}px "NotoSansSC"`;
  ctx2d.textBaseline = 'top';
  ctx2d.textAlign = 'left';
  const widths = text.chars.map((c) => ctx2d.measureText(c.ch).width);
  const gap = px * 0.3;
  const total = widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1);
  const top = Math.round(h * 0.07);
  let x = (w - total) / 2;
  ctx2d.shadowColor = 'rgba(128, 66, 58, 0.22)';
  ctx2d.shadowBlur = px * 0.16;
  ctx2d.shadowOffsetY = px * 0.06;
  ctx2d.fillStyle = INK;
  text.chars.forEach((c, i) => {
    if (c.alpha > 0.01) {
      ctx2d.globalAlpha = c.alpha;
      ctx2d.fillText(c.ch, x, top - c.drop * h * 0.08);
    }
    x += widths[i] + gap;
  });
  if (text.subtitleAlpha > 0.01) {
    const sp = Math.round(px * 0.19);
    ctx2d.shadowColor = 'rgba(0, 0, 0, 0)';
    ctx2d.font = `500 ${sp}px "Barlow"`;
    ctx2d.globalAlpha = text.subtitleAlpha * 0.62;
    const chars = [...text.subtitle];
    const track = sp * 0.7;
    const cw = chars.map((c) => ctx2d.measureText(c).width);
    let sx = (w - (cw.reduce((a, b) => a + b, 0) + track * (chars.length - 1))) / 2;
    chars.forEach((c, i) => {
      ctx2d.fillText(c, sx, top + px * 1.18);
      sx += cw[i] + track;
    });
  }
  ctx2d.restore();
}

// ---------- 后期：暗角与颗粒 ----------
function grainHash(x, y, s) {
  let n = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x5f356495) ^ Math.imul(s + 101, 0x2c1b3c6d);
  n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
  n ^= n >>> 12;
  n = Math.imul(n, 0x297a2d39);
  n ^= n >>> 15;
  return (n >>> 0) / 4294967296;
}

// ---------- 宿主接口 ----------
export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  const stateNow = () => evaluate(ctx, resolved, frame ?? 0, sub).styleState;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      /** 柔和椭圆暗角 + 每帧换种子的亮度颗粒（中间调最明显）。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const out = new Uint8ClampedArray(rgba.length);
        const seed = Math.round((frame + sub) * 8);
        const vig = resolved.vignette;
        const amp = resolved.grain * 255;
        for (let y = 0; y < h; y++) {
          const ny = (y + 0.5) / h - 0.5;
          for (let x = 0; x < w; x++) {
            const nx = (x + 0.5) / w - 0.5;
            const i = (y * w + x) * 4;
            const rr = Math.sqrt(nx * nx * 1.1 + ny * ny * 0.9);
            const shade = 1 - vig * smoothstep(0.3, 0.78, rr);
            const luma = (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) / 255;
            const g = (grainHash(x, y, seed) - 0.5) * amp * (0.55 + 1.8 * luma * (1 - luma));
            out[i] = rgba[i] * shade + g;
            out[i + 1] = rgba[i + 1] * shade + g;
            out[i + 2] = rgba[i + 2] * shade + g;
            out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? stateNow();
        const img = ctx2d.createImageData(w, h);
        const { hdr, depth } = renderHdr(state, w, h);
        developRgba(hdr, depth, w, h, state, img.data);
        ctx2d.putImageData(img, 0, 0);
        drawTitle(ctx2d, w, h, state.text);
      },
    },
    dispose() {
      LENS = null;
    },
  };
}
