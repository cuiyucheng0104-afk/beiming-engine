// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 glass-product 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/glass-product/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 折射瓶体渲染 · 合成侧：纯 JS 逐像素光线追踪厚壁玻璃瓶（分通道折射出色散）、灯条环境、
// 黑亮地面上的焦散与波纹、HDR 辉光与中性肩部映射，再在 Canvas2D 上叠超细片名与磨砂字幕条。
// 纯同构模块：不读时钟、不用全局随机数；DOM 只在 renderCanvas 里按需取用。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { evaluate } from './evaluate.mjs';

// ---------- 场景图元 ----------
const SHAPE_ELLIPSOID = 0;
const SHAPE_CYLINDER = 1;
const SHAPE_HELIX = 2;
const SURF_GLASS = 0;
const SURF_CHROME = 1;
const SURF_FROST = 2;
const SURF_GUIDE = 3;
const EPS = 1e-4;
const MAX_EVENTS = 8;
const GLASS_ABSORB = [0.055, 0.042, 0.036];

function makePrim(shape, surf, sense = 1) {
  return {
    shape, surf, sense,
    cx: 0, cy: 0, cz: 0,
    m0: 1, m1: 0, m2: 0, m3: 0, m4: 1, m5: 0, m6: 0, m7: 0, m8: 1,
    ra: 1, rb: 1, rc: 1, bound: 1, capTop: 1, capBot: 1, turns: 0, nearGuide: 0,
  };
}

// 行主序 3×3：world = R · local。
function axisRotation(ax, ay, az, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), k = 1 - c;
  return [
    c + ax * ax * k, ax * ay * k - az * s, ax * az * k + ay * s,
    ay * ax * k + az * s, c + ay * ay * k, ay * az * k - ax * s,
    az * ax * k - ay * s, az * ay * k + ax * s, c + az * az * k,
  ];
}
function mul33(a, b) {
  const o = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  }
  return o;
}
function applyRot(R, v) {
  return [R[0] * v[0] + R[1] * v[1] + R[2] * v[2], R[3] * v[0] + R[4] * v[1] + R[5] * v[2], R[6] * v[0] + R[7] * v[1] + R[8] * v[2]];
}
function pose(prim, c, R) {
  prim.cx = c[0]; prim.cy = c[1]; prim.cz = c[2];
  // 存 world→local = Rᵀ 的三行。
  prim.m0 = R[0]; prim.m1 = R[3]; prim.m2 = R[6];
  prim.m3 = R[1]; prim.m4 = R[4]; prim.m5 = R[7];
  prim.m6 = R[2]; prim.m7 = R[5]; prim.m8 = R[8];
  return prim;
}

/** 由求值状态搭出一帧的图元表（瓶壳内外两层、瓶颈、金属箍、磨砂塞、导光螺旋、镀铬鲲身与尾）。 */
function buildScene(state) {
  const cam = state.camera;
  const asm = state.assembly;
  const fwd = vec3.norm([cam.target[0] - cam.eye[0], 0, cam.target[2] - cam.eye[2]]);
  const side = vec3.norm(vec3.cross(fwd, [0, 1, 0]));
  const lean = mul33(axisRotation(fwd[0], fwd[1], fwd[2], asm.leanScreen), axisRotation(side[0], side[1], side[2], asm.leanDepth));
  const pivotY = asm.pivotY;
  const place = (localY) => {
    const w = applyRot(lean, [0, localY - pivotY, 0]);
    return [w[0], pivotY + asm.lift + w[1], w[2]];
  };
  const partRot = (id) => {
    const q = asm.parts[id];
    return mul33(lean, mul33(axisRotation(1, 0, 0, q.tiltX), mul33(axisRotation(0, 0, 1, q.tiltZ), axisRotation(0, 1, 0, q.spin))));
  };
  const offset = (id) => asm.parts[id].offset;
  const prims = [];

  const shellR = partRot('shell');
  const shellC = place(1.15 + offset('shell'));
  const outer = pose(makePrim(SHAPE_ELLIPSOID, SURF_GLASS, 1), shellC, shellR);
  outer.ra = 0.9; outer.rb = 1.12; outer.rc = 0.9; outer.bound = 1.12;
  const innerOff = applyRot(shellR, [0, 0.14, 0]);
  const inner = pose(makePrim(SHAPE_ELLIPSOID, SURF_GLASS, -1), [shellC[0] + innerOff[0], shellC[1] + innerOff[1], shellC[2] + innerOff[2]], shellR);
  inner.ra = 0.76; inner.rb = 0.9; inner.rc = 0.76; inner.bound = 0.9;
  prims.push(outer, inner);

  const neck = pose(makePrim(SHAPE_CYLINDER, SURF_GLASS, 1), place(2.41 + offset('neck')), partRot('neck'));
  neck.ra = 0.26; neck.rb = 0.21; neck.bound = Math.hypot(0.26, 0.21);
  const collar = pose(makePrim(SHAPE_CYLINDER, SURF_CHROME, 1), place(2.68 + offset('collar')), partRot('collar'));
  collar.ra = 0.3; collar.rb = 0.06; collar.bound = Math.hypot(0.3, 0.06);
  const stopper = pose(makePrim(SHAPE_ELLIPSOID, SURF_FROST, 1), place(2.97 + offset('stopper')), partRot('stopper'));
  stopper.ra = 0.33; stopper.rb = 0.25; stopper.rc = 0.33; stopper.bound = 0.33;
  prims.push(neck, collar, stopper);

  const helix = pose(makePrim(SHAPE_HELIX, SURF_GUIDE, 1), place(1.3 + offset('coil')), partRot('coil'));
  helix.ra = 0.55; helix.rb = 0.55; helix.rc = 0.032; helix.turns = 5; helix.bound = Math.hypot(0.55, 0.55);
  prims.push(helix);

  // 镀铬小鲲：头身、收窄的后身、两片斜开的尾鳍；尾部随时间轻摆。
  const kunR = mul33(partRot('kun'), axisRotation(0, 1, 0, state.kun.yaw));
  const kunC = place(1.3 + state.kun.bob + offset('kun'));
  const wag = mul33(kunR, axisRotation(0, 1, 0, 0.28 * Math.sin(state.t * 3.1)));
  const at = (R, v) => { const o = applyRot(R, v); return [kunC[0] + o[0], kunC[1] + o[1], kunC[2] + o[2]]; };
  const fish = [
    [kunR, [0.06, 0, 0], [0.26, 0.13, 0.11]],
    [kunR, [-0.17, 0, 0], [0.19, 0.085, 0.07]],
    [mul33(wag, axisRotation(0, 0, 1, 0.62)), [-0.42, 0.05, 0], [0.12, 0.035, 0.016]],
    [mul33(wag, axisRotation(0, 0, 1, -0.62)), [-0.42, -0.05, 0], [0.12, 0.035, 0.016]],
  ];
  for (const [R, off, rad] of fish) {
    const base = off[0] < -0.3 ? wag : kunR;
    const piece = pose(makePrim(SHAPE_ELLIPSOID, SURF_CHROME, 1), at(base, off), R);
    piece.ra = rad[0]; piece.rb = rad[1]; piece.rc = rad[2]; piece.bound = Math.max(rad[0], rad[1], rad[2]);
    piece.nearGuide = 1;
    prims.push(piece);
  }
  return prims;
}

// ---------- 求交（结果写进模块级暂存，避免逐像素分配） ----------
let PRIMS = [];
let HIT_NX = 0, HIT_NY = 0, HIT_NZ = 0, HIT_U = 0;
let BEST_NX = 0, BEST_NY = 0, BEST_NZ = 0, BEST_U = 0, BEST_I = -1;

function boundMiss(p, ox, oy, oz, dx, dy, dz) {
  const lx = p.cx - ox, ly = p.cy - oy, lz = p.cz - oz;
  const tca = lx * dx + ly * dy + lz * dz;
  const d2 = lx * lx + ly * ly + lz * lz - tca * tca;
  return d2 > p.bound * p.bound || tca + p.bound < EPS;
}

function hitEllipsoid(p, ox, oy, oz, dx, dy, dz) {
  const wx = ox - p.cx, wy = oy - p.cy, wz = oz - p.cz;
  const lx = (p.m0 * wx + p.m1 * wy + p.m2 * wz) / p.ra;
  const ly = (p.m3 * wx + p.m4 * wy + p.m5 * wz) / p.rb;
  const lz = (p.m6 * wx + p.m7 * wy + p.m8 * wz) / p.rc;
  const ex = (p.m0 * dx + p.m1 * dy + p.m2 * dz) / p.ra;
  const ey = (p.m3 * dx + p.m4 * dy + p.m5 * dz) / p.rb;
  const ez = (p.m6 * dx + p.m7 * dy + p.m8 * dz) / p.rc;
  const A = ex * ex + ey * ey + ez * ez;
  const B = lx * ex + ly * ey + lz * ez;
  const C = lx * lx + ly * ly + lz * lz - 1;
  const disc = B * B - A * C;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  let t = (-B - sq) / A;
  if (t < EPS) t = (-B + sq) / A;
  if (t < EPS) return -1;
  const gx = (lx + ex * t) / p.ra, gy = (ly + ey * t) / p.rb, gz = (lz + ez * t) / p.rc;
  const nx = p.m0 * gx + p.m3 * gy + p.m6 * gz;
  const ny = p.m1 * gx + p.m4 * gy + p.m7 * gz;
  const nz = p.m2 * gx + p.m5 * gy + p.m8 * gz;
  const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
  HIT_NX = nx * inv; HIT_NY = ny * inv; HIT_NZ = nz * inv;
  return t;
}

function hitCylinder(p, ox, oy, oz, dx, dy, dz) {
  const wx = ox - p.cx, wy = oy - p.cy, wz = oz - p.cz;
  const lx = p.m0 * wx + p.m1 * wy + p.m2 * wz;
  const ly = p.m3 * wx + p.m4 * wy + p.m5 * wz;
  const lz = p.m6 * wx + p.m7 * wy + p.m8 * wz;
  const ex = p.m0 * dx + p.m1 * dy + p.m2 * dz;
  const ey = p.m3 * dx + p.m4 * dy + p.m5 * dz;
  const ez = p.m6 * dx + p.m7 * dy + p.m8 * dz;
  const r = p.ra, h = p.rb;
  let best = 1e30, bx = 0, by = 0, bz = 0;
  const A = ex * ex + ez * ez;
  if (A > 1e-12) {
    const B = lx * ex + lz * ez;
    const C = lx * lx + lz * lz - r * r;
    const disc = B * B - A * C;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t0 = (-B - sq) / A, t1 = (-B + sq) / A;
      for (let k = 0; k < 2; k++) {
        const t = k === 0 ? t0 : t1;
        if (t > EPS && t < best) {
          const y = ly + ey * t;
          if (y >= -h && y <= h) { best = t; bx = (lx + ex * t) / r; by = 0; bz = (lz + ez * t) / r; break; }
        }
      }
    }
  }
  if (Math.abs(ey) > 1e-12) {
    if (p.capTop) {
      const t = (h - ly) / ey;
      if (t > EPS && t < best) {
        const x = lx + ex * t, z = lz + ez * t;
        if (x * x + z * z <= r * r) { best = t; bx = 0; by = 1; bz = 0; }
      }
    }
    if (p.capBot) {
      const t = (-h - ly) / ey;
      if (t > EPS && t < best) {
        const x = lx + ex * t, z = lz + ez * t;
        if (x * x + z * z <= r * r) { best = t; bx = 0; by = -1; bz = 0; }
      }
    }
  }
  if (best >= 1e30) return -1;
  HIT_NX = p.m0 * bx + p.m3 * by + p.m6 * bz;
  HIT_NY = p.m1 * bx + p.m4 * by + p.m7 * bz;
  HIT_NZ = p.m2 * bx + p.m5 * by + p.m8 * bz;
  return best;
}

// 导光螺旋：画在半径 ra 的圆柱面上的螺旋带，只有落在带上的交点算命中；法线按管截面弯曲。
function hitHelix(p, ox, oy, oz, dx, dy, dz) {
  const wx = ox - p.cx, wy = oy - p.cy, wz = oz - p.cz;
  const lx = p.m0 * wx + p.m1 * wy + p.m2 * wz;
  const ly = p.m3 * wx + p.m4 * wy + p.m5 * wz;
  const lz = p.m6 * wx + p.m7 * wy + p.m8 * wz;
  const ex = p.m0 * dx + p.m1 * dy + p.m2 * dz;
  const ey = p.m3 * dx + p.m4 * dy + p.m5 * dz;
  const ez = p.m6 * dx + p.m7 * dy + p.m8 * dz;
  const r = p.ra, h = p.rb;
  const A = ex * ex + ez * ez;
  if (A < 1e-12) return -1;
  const B = lx * ex + lz * ez;
  const C = lx * lx + lz * lz - r * r;
  const disc = B * B - A * C;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  const pitch = (2 * h) / p.turns;
  for (let k = 0; k < 2; k++) {
    const t = k === 0 ? (-B - sq) / A : (-B + sq) / A;
    if (t < EPS) continue;
    const y = ly + ey * t;
    if (y < -h || y > h) continue;
    const x = lx + ex * t, z = lz + ez * t;
    let ang = Math.atan2(z, x) / TAU;
    if (ang < 0) ang += 1;
    const v = (y + h) / pitch - ang;
    const turn = Math.round(v);
    const off = (v - turn) * pitch / p.rc;
    if (off < -1 || off > 1) continue;
    const u = (turn + ang) / p.turns;
    if (u < 0 || u > 1) continue;
    const across = Math.sqrt(1 - off * off);
    // 前交点看到管外侧，后交点看到管内侧（朝轴）。
    const sgn = k === 0 ? 1 : -1;
    const nlx = sgn * (x / r) * across, nly = off, nlz = sgn * (z / r) * across;
    HIT_NX = p.m0 * nlx + p.m3 * nly + p.m6 * nlz;
    HIT_NY = p.m1 * nlx + p.m4 * nly + p.m7 * nlz;
    HIT_NZ = p.m2 * nlx + p.m5 * nly + p.m8 * nlz;
    HIT_U = u;
    return t;
  }
  return -1;
}

function nearestHit(ox, oy, oz, dx, dy, dz) {
  let best = 1e30;
  BEST_I = -1;
  for (let i = 0; i < PRIMS.length; i++) {
    const p = PRIMS[i];
    if (boundMiss(p, ox, oy, oz, dx, dy, dz)) continue;
    const t = p.shape === SHAPE_ELLIPSOID ? hitEllipsoid(p, ox, oy, oz, dx, dy, dz)
      : p.shape === SHAPE_CYLINDER ? hitCylinder(p, ox, oy, oz, dx, dy, dz)
        : hitHelix(p, ox, oy, oz, dx, dy, dz);
    if (t > 0 && t < best) {
      best = t; BEST_I = i; BEST_NX = HIT_NX; BEST_NY = HIT_NY; BEST_NZ = HIT_NZ; BEST_U = HIT_U;
    }
  }
  return BEST_I < 0 ? -1 : best;
}

// ---------- 灯条环境、地面、背景（每帧刷新的模块级参数） ----------
const ENV = {
  camAz: 0, side: 0, horizon: 0, top: 0, front: 0, key: 0, sweep: 0, sweepPh: 0, backdrop: 0, accent: 0,
  toCamX: 0, toCamY: 0, toCamZ: 1,
};
const FLOOR = { cx: 0, cz: 0, pool: 0, caustic: 0, awake: 0, time: 0, ripples: [] };
const LOOK = {
  accA: [0, 0, 0], accB: [0, 0, 0], pulses: [], awake: 0, energy: 0,
  bgX: 0, bgY: 0, bgScale: 1, backdrop: 0, w: 1, h: 1, reflW: 0, reflH: 0, refl: null,
};

function wrapPi(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU; else if (a < -Math.PI) a += TAU;
  return a;
}
function band(x, half, soft) {
  return 1 - smoothstep(half - soft, half + soft, x);
}
function span(x, lo, hi, soft) {
  return smoothstep(lo - soft, lo + soft, x) * (1 - smoothstep(hi - soft, hi + soft, x));
}

/** 单通道环境亮度：背后两条竖灯条、远处地平线条、顶箱、弱前补、顶前主光、扫光条、强调色补光卡。 */
function envChannel(dx, dy, dz, ch, rough) {
  const el = Math.asin(dy < -1 ? -1 : dy > 1 ? 1 : dy);
  const ph = wrapPi(Math.atan2(dx, dz) - ENV.camAz);
  const back = wrapPi(ph - Math.PI);
  const soft = 0.02 + rough * 0.45;
  let v = 0;
  if (ENV.side > 0) {
    const vert = span(el, -0.3, 0.8, soft);
    v += ENV.side * vert * (band(Math.abs(wrapPi(back - 0.74)), 0.1, soft) + band(Math.abs(wrapPi(back + 0.74)), 0.1, soft));
  }
  if (ENV.horizon > 0) v += ENV.horizon * band(Math.abs(back), 1.25, soft * 2) * span(el, -0.03, 0.06, soft * 0.5 + 0.008);
  if (ENV.top > 0) v += ENV.top * smoothstep(0.92 - soft, 1.12 + soft, el);
  if (ENV.front > 0) v += ENV.front * band(Math.abs(ph), 0.5, soft) * span(el, 0.0, 0.35, soft);
  if (ENV.key > 0) v += ENV.key * band(Math.abs(ph), 0.7, soft) * span(el, 0.45, 1.0, soft);
  if (ENV.sweep > 0) v += ENV.sweep * band(Math.abs(wrapPi(ph - ENV.sweepPh)), 0.055, soft) * span(el, -0.35, 1.0, soft);
  if (ENV.backdrop > 0) {
    const away = -(dx * ENV.toCamX + dy * ENV.toCamY + dz * ENV.toCamZ);
    v += ENV.backdrop * 0.026 * smoothstep(0.25, 1, away);
  }
  if (ENV.accent > 0) {
    v += ENV.accent * band(Math.abs(ph), 0.8, soft * 2) * span(el, -0.75, -0.15, soft) * LOOK.accA[ch];
  }
  return v;
}

// 焦散网：被扭曲的三组正弦之和的零值线，取指数变成细亮丝。
function causticNet(x, z, tt) {
  const qx = x + 0.45 * Math.sin(z * 1.6 + tt * 0.9);
  const qz = z + 0.45 * Math.cos(x * 1.4 - tt * 0.7);
  const v = Math.sin(qx * 3.1 + tt * 0.5) + Math.sin(qz * 2.7 - tt * 0.6) + Math.sin((qx - qz) * 2.2 + tt * 0.4);
  return Math.exp(-Math.abs(v) * 5);
}

function floorChannel(x, z, ch) {
  const ddx = x - FLOOR.cx, ddz = z - FLOOR.cz;
  const r2 = ddx * ddx + ddz * ddz;
  const r = Math.sqrt(r2);
  let v = FLOOR.pool * Math.exp(-r2 / 1.6);
  if (FLOOR.caustic > 0.001 && r < 1.9) {
    const sc = 1 + (ch - 1) * 0.018;
    const net = causticNet(ddx * sc, ddz * sc, FLOOR.time);
    const q = (r - (0.6 + (ch - 1) * 0.028)) / 0.065;
    const tint = 1 + FLOOR.awake * 0.4 * (LOOK.accA[ch] * 1.8 - 1);
    v += FLOOR.caustic * (net * Math.exp(-r2 * 1.1) * 0.9 + Math.exp(-q * q) * 0.9) * tint;
  }
  const rip = FLOOR.ripples;
  for (let i = 0; i < rip.length; i++) {
    const R = rip[i];
    const q = (r - R.radius) / (0.07 + R.radius * 0.02) + (ch - 1) * 0.16;
    if (q > -4 && q < 4) {
      const col = LOOK.accA[ch] + (LOOK.accB[ch] - LOOK.accA[ch]) * R.hue;
      v += Math.exp(-q * q * 2.5) * col * R.strength * 0.9 * Math.exp(-r2 / 30);
    }
  }
  return v;
}

function backgroundLevel(px, py) {
  const ddx = (px - LOOK.bgX) * LOOK.bgScale, ddy = (py - LOOK.bgY) * LOOK.bgScale;
  const d2 = ddx * ddx + ddy * ddy;
  return LOOK.backdrop * (0.026 * Math.exp(-d2 / 0.06) + 0.006 * Math.exp(-d2 / 0.35));
}
const BG_TINT = [0.9, 1.0, 1.14];

function reflectionAt(px, py, ch) {
  const R = LOOK.refl;
  if (!R) return 0;
  const fx = clamp(px / 4 - 0.5, 0, LOOK.reflW - 1.001), fy = clamp(py / 4 - 0.5, 0, LOOK.reflH - 1.001);
  const x0 = fx | 0, y0 = fy | 0, ax = fx - x0, ay = fy - y0;
  const w = LOOK.reflW;
  const i00 = (y0 * w + x0) * 3 + ch, i10 = i00 + 3, i01 = i00 + w * 3, i11 = i01 + 3;
  return (R[i00] * (1 - ax) + R[i10] * ax) * (1 - ay) + (R[i01] * (1 - ax) + R[i11] * ax) * ay;
}

/** 主光线落地：黑亮地面 + 模糊镜面倒影 + 焦散，再按半径融进背景，不留地平线。 */
function floorComposite(fx, fz, px, py, ch, withRefl) {
  const ddx = fx - FLOOR.cx, ddz = fz - FLOOR.cz;
  const fade = Math.exp(-(ddx * ddx + ddz * ddz) / 10);
  let v = floorChannel(fx, fz, ch);
  if (withRefl) v += reflectionAt(px, py, ch) * 0.24 * fade;
  return backgroundLevel(px, py) * BG_TINT[ch] * (1 - fade) + v * fade;
}

// ---------- 材质 ----------
function chromeChannel(dx, dy, dz, nx, ny, nz, ch, nearGuide) {
  const dn = dx * nx + dy * ny + dz * nz;
  const rx = dx - 2 * dn * nx, ry = dy - 2 * dn * ny, rz = dz - 2 * dn * nz;
  // 只有被螺旋包着的鲲吃到脉冲的强调色反光；瓶外金属件保持中性。
  const glow = nearGuide * LOOK.awake * (0.1 + LOOK.energy * 0.5) * (0.55 + 0.45 * Math.max(0, -ny)) * LOOK.accA[ch];
  return 0.82 * envChannel(rx, ry, rz, ch, 0.12) + 0.006 + glow;
}

function frostChannel(dx, dy, dz, nx, ny, nz, ch) {
  const c = Math.max(0, -(dx * nx + dy * ny + dz * nz));
  const milky = envChannel(nx, ny, nz, ch, 0.7) * 0.32 + 0.012;
  const dn = dx * nx + dy * ny + dz * nz;
  const rim = (1 - c) ** 3 * envChannel(dx - 2 * dn * nx, dy - 2 * dn * ny, dz - 2 * dn * nz, ch, 0.35) * 0.45;
  // 磨砂里只放冷白暗光，不放强调色，避免整只塞子染色。
  const inside = LOOK.awake * (0.1 + 0.14 * LOOK.energy) * (0.35 + 0.65 * c) * [0.9, 0.96, 1.0][ch];
  return milky + rim + inside;
}

function guideChannel(dx, dy, dz, nx, ny, nz, u, ch) {
  const c = Math.max(0, -(dx * nx + dy * ny + dz * nz));
  const fres = 0.04 + 0.96 * (1 - c) ** 5;
  const dn = dx * nx + dy * ny + dz * nz;
  let v = 0.008 + fres * envChannel(dx - 2 * dn * nx, dy - 2 * dn * ny, dz - 2 * dn * nz, ch, 0.03);
  if (LOOK.awake > 0) {
    v += 0.06 * LOOK.accA[ch];
    const P = LOOK.pulses;
    for (let i = 0; i < P.length; i++) {
      const q = P[i];
      const lead = (u - q.head) / 0.022;
      let g = Math.exp(-lead * lead);
      if (u < q.head) g += 0.55 * Math.exp(-(q.head - u) / 0.1);
      if (g < 1e-4) continue;
      const col = LOOK.accA[ch] + (LOOK.accB[ch] - LOOK.accA[ch]) * q.hue;
      v += 4 * q.gain * (g * col + g * g * g * 0.5);
    }
  }
  return v;
}

// ---------- 光线追踪 ----------
let PRIMARY_ID = 0;

/** 单通道路径：玻璃按法线朝向判断进出（实心 sense=+1、空腔 sense=-1），全反射就地反射继续。 */
function traceChannel(ox, oy, oz, dx, dy, dz, ior, ch, primary, px, py) {
  let thr = 1, acc = 0, inGlass = false;
  const f0 = ((ior - 1) / (ior + 1)) ** 2;
  for (let depth = 0; depth < MAX_EVENTS; depth++) {
    const t = nearestHit(ox, oy, oz, dx, dy, dz);
    const tf = dy < -1e-6 && oy > 0 ? -oy / dy : 1e30;
    if (t < 0 && tf >= 1e30) {
      if (depth === 0) {
        if (primary) { PRIMARY_ID = 0; return backgroundLevel(px, py) * BG_TINT[ch]; }
        return 0;
      }
      return acc + thr * envChannel(dx, dy, dz, ch, 0);
    }
    if (t < 0 || tf < t) {
      if (inGlass) thr *= Math.exp(-GLASS_ABSORB[ch] * tf);
      const fx = ox + dx * tf, fz = oz + dz * tf;
      if (depth === 0) {
        if (primary) { PRIMARY_ID = 0; return floorComposite(fx, fz, px, py, ch, true); }
        return 0;
      }
      return acc + thr * floorChannel(fx, fz, ch) * 0.8;
    }
    if (depth === 0) PRIMARY_ID = BEST_I + 1;
    if (inGlass) thr *= Math.exp(-GLASS_ABSORB[ch] * t);
    const hx = ox + dx * t, hy = oy + dy * t, hz = oz + dz * t;
    const prim = PRIMS[BEST_I];
    const nx = BEST_NX, ny = BEST_NY, nz = BEST_NZ;
    if (prim.surf === SURF_CHROME) return acc + thr * chromeChannel(dx, dy, dz, nx, ny, nz, ch, prim.nearGuide);
    if (prim.surf === SURF_FROST) return acc + thr * frostChannel(dx, dy, dz, nx, ny, nz, ch);
    if (prim.surf === SURF_GUIDE) return acc + thr * guideChannel(dx, dy, dz, nx, ny, nz, BEST_U, ch);
    // 玻璃界面
    let cosi = -(dx * nx + dy * ny + dz * nz);
    const fromOutside = cosi > 0;
    const fnx = fromOutside ? nx : -nx, fny = fromOutside ? ny : -ny, fnz = fromOutside ? nz : -nz;
    if (!fromOutside) cosi = -cosi;
    const intoGlass = fromOutside === (prim.sense > 0);
    const eta = intoGlass ? 1 / ior : ior;
    const fres = f0 + (1 - f0) * (1 - cosi) ** 5;
    const k = 1 - eta * eta * (1 - cosi * cosi);
    const rdx = dx + 2 * cosi * fnx, rdy = dy + 2 * cosi * fny, rdz = dz + 2 * cosi * fnz;
    if (intoGlass) acc += thr * fres * envChannel(rdx, rdy, rdz, ch, 0);
    if (k < 0) {
      dx = rdx; dy = rdy; dz = rdz;
      ox = hx + fnx * EPS * 4; oy = hy + fny * EPS * 4; oz = hz + fnz * EPS * 4;
      continue;
    }
    const sk = Math.sqrt(k);
    dx = eta * dx + (eta * cosi - sk) * fnx;
    dy = eta * dy + (eta * cosi - sk) * fny;
    dz = eta * dz + (eta * cosi - sk) * fnz;
    thr *= 1 - fres;
    inGlass = intoGlass;
    ox = hx - fnx * EPS * 4; oy = hy - fny * EPS * 4; oz = hz - fnz * EPS * 4;
  }
  return acc + thr * envChannel(dx, dy, dz, ch, 0);
}

// ---------- 帧 ----------
const TONE_LUT_SIZE = 4096;
const TONE_LUT = (() => {
  const lut = new Uint8ClampedArray(TONE_LUT_SIZE);
  for (let i = 0; i < TONE_LUT_SIZE; i++) lut[i] = Math.round(255 * ((i / (TONE_LUT_SIZE - 1)) ** (1 / 2.2)));
  return lut;
})();
// 中性肩部：0.72 以下线性，以上指数收进 1，强调色不被冲白。
function shoulder(x) {
  const k = 0.72;
  return x <= k ? (x > 0 ? x : 0) : k + (1 - k) * (1 - Math.exp(-(x - k) / (1 - k)));
}

function srgbToLinear(c) {
  return (c / 255) ** 2.2;
}

function setupFrame(state, w, h) {
  const p = state.params;
  const L = state.lights;
  const cam = state.camera;
  const gain = p.stripGain;
  ENV.camAz = cam.az;
  ENV.side = 4.2 * L.side * gain;
  ENV.horizon = 1.5 * L.horizon * gain;
  ENV.top = 1.1 * L.top * gain;
  ENV.front = 0.25 * L.front * gain;
  ENV.key = 3.2 * L.key * gain;
  ENV.sweep = 7 * L.sweepI * gain;
  ENV.sweepPh = L.sweepX * 1.3;
  ENV.backdrop = L.backdrop;
  ENV.accent = 0.35 * L.accent;
  const tc = vec3.norm(vec3.sub(cam.eye, cam.target));
  ENV.toCamX = tc[0]; ENV.toCamY = tc[1]; ENV.toCamZ = tc[2];

  LOOK.accA = parseHexColor(p.accentColor, [56, 230, 194]).map(srgbToLinear);
  LOOK.accB = parseHexColor(p.accentDriftColor, [77, 141, 255]).map(srgbToLinear);
  LOOK.pulses = state.pulses;
  LOOK.awake = state.awake;
  LOOK.energy = state.coilEnergy;
  LOOK.backdrop = L.backdrop;
  LOOK.w = w; LOOK.h = h;
  LOOK.bgX = w * 0.5; LOOK.bgY = h * 0.44; LOOK.bgScale = 1 / w;

  PRIMS = buildScene(state);
  // 焦散中心：瓶轴与地面的交点附近（取瓶壳中心在地面的投影）。
  FLOOR.cx = PRIMS[0].cx; FLOOR.cz = PRIMS[0].cz;
  FLOOR.pool = 0.012 * (1 + L.key) * (0.5 + L.top);
  FLOOR.caustic = 0.55 * L.caustic * gain;
  FLOOR.awake = state.awake;
  FLOOR.time = state.t;
  FLOOR.ripples = state.ripples;
}

function cameraBasis(cam, w, h) {
  const f = vec3.norm(vec3.sub(cam.target, cam.eye));
  const r = vec3.norm(vec3.cross(f, [0, 1, 0]));
  const u = vec3.cross(r, f);
  const th = Math.tan((cam.fov * Math.PI) / 360);
  return { f, r, u, th, aspect: w / h };
}

function screenBounds(cam, w, h) {
  const view = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const proj = mat4.perspective(cam.fov, w / h, 0.05, 100);
  const vp = mat4.mul(proj, view);
  const th = Math.tan((cam.fov * Math.PI) / 360);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (const p of PRIMS) {
    const s = projectPerspective([p.cx, p.cy, p.cz], vp, w, h);
    if (s.w <= 0.05) return [0, 0, w - 1, h - 1];
    const rad = (p.bound * 1.08 * (h * 0.5)) / (th * s.w) + 3;
    x0 = Math.min(x0, s.x - rad); x1 = Math.max(x1, s.x + rad);
    y0 = Math.min(y0, s.y - rad); y1 = Math.max(y1, s.y + rad);
  }
  return [Math.max(0, Math.floor(x0)), Math.max(0, Math.floor(y0)), Math.min(w - 1, Math.ceil(x1)), Math.min(h - 1, Math.ceil(y1))];
}

function rayAt(B, eye, w, h, sx, sy, out) {
  const ndx = ((2 * sx) / w - 1) * B.th * B.aspect;
  const ndy = (1 - (2 * sy) / h) * B.th;
  const dx = B.f[0] + ndx * B.r[0] + ndy * B.u[0];
  const dy = B.f[1] + ndx * B.r[1] + ndy * B.u[1];
  const dz = B.f[2] + ndx * B.r[2] + ndy * B.u[2];
  const inv = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
  out[0] = dx * inv; out[1] = dy * inv; out[2] = dz * inv;
}

function boxBlur3(buf, w, h, radius) {
  const tmp = new Float32Array(buf.length);
  const span2 = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let x = -radius; x <= radius; x++) s += buf[(y * w + clamp(x, 0, w - 1)) * 3 + c];
      for (let x = 0; x < w; x++) {
        tmp[(y * w + x) * 3 + c] = s / span2;
        s += buf[(y * w + Math.min(w - 1, x + radius + 1)) * 3 + c] - buf[(y * w + Math.max(0, x - radius)) * 3 + c];
      }
    }
  }
  for (let x = 0; x < w; x++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let y = -radius; y <= radius; y++) s += tmp[(clamp(y, 0, h - 1) * w + x) * 3 + c];
      for (let y = 0; y < h; y++) {
        buf[(y * w + x) * 3 + c] = s / span2;
        s += tmp[(Math.min(h - 1, y + radius + 1) * w + x) * 3 + c] - tmp[(Math.max(0, y - radius) * w + x) * 3 + c];
      }
    }
  }
}

/** 地面倒影：四分之一分辨率追踪向上的镜像光线，再模糊，落地时按半径淡出。 */
function buildReflection(cam, B, w, h, ior) {
  const rw = Math.ceil(w / 4), rh = Math.ceil(h / 4);
  const buf = new Float32Array(rw * rh * 3);
  const d = [0, 0, 0];
  let cx = 0, cy = 0, cz = 0;
  for (const p of PRIMS) { cx += p.cx; cy += p.cy; cz += p.cz; }
  cx /= PRIMS.length; cy /= PRIMS.length; cz /= PRIMS.length;
  let rad = 0;
  for (const p of PRIMS) rad = Math.max(rad, Math.hypot(p.cx - cx, p.cy - cy, p.cz - cz) + p.bound);
  const all = { cx, cy, cz, bound: rad };
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      rayAt(B, cam.eye, w, h, x * 4 + 2, y * 4 + 2, d);
      if (d[1] >= -1e-4) continue;
      const tf = -cam.eye[1] / d[1];
      const ox = cam.eye[0] + d[0] * tf, oz = cam.eye[2] + d[2] * tf;
      if (boundMiss(all, ox, 0, oz, d[0], -d[1], d[2])) continue;
      for (let ch = 0; ch < 3; ch++) buf[(y * rw + x) * 3 + ch] = traceChannel(ox, 1e-3, oz, d[0], -d[1], d[2], ior, ch, false, 0, 0);
    }
  }
  boxBlur3(buf, rw, rh, 2);
  boxBlur3(buf, rw, rh, 1);
  LOOK.refl = buf; LOOK.reflW = rw; LOOK.reflH = rh;
}

function shadePixel(B, eye, w, h, sx, sy, iors, d, out, o) {
  rayAt(B, eye, w, h, sx, sy, d);
  let id = 0;
  for (let ch = 0; ch < 3; ch++) {
    out[o + ch] = traceChannel(eye[0], eye[1], eye[2], d[0], d[1], d[2], iors[ch], ch, true, sx, sy);
    if (ch === 1) id = PRIMARY_ID;
  }
  return id;
}

/** 纯函数：给定求值状态与画幅，返回 HDR 线性 RGB（Float32，3 通道）。 */
export function renderHdr(state, w, h) {
  setupFrame(state, w, h);
  const cam = state.camera;
  const p = state.params;
  const iors = [p.ior - p.dispersion * 0.5, p.ior, p.ior + p.dispersion * 0.5];
  const B = cameraBasis(cam, w, h);
  buildReflection(cam, B, w, h, p.ior);
  const hdr = new Float32Array(w * h * 3);
  const ids = new Uint8Array(w * h);
  const [bx0, by0, bx1, by1] = screenBounds(cam, w, h);
  const d = [0, 0, 0];
  const eye = cam.eye;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1) {
        ids[y * w + x] = shadePixel(B, eye, w, h, x + 0.5, y + 0.5, iors, d, hdr, o);
        continue;
      }
      rayAt(B, eye, w, h, x + 0.5, y + 0.5, d);
      if (d[1] < -1e-6 && eye[1] > 0) {
        const tf = -eye[1] / d[1];
        const fx = eye[0] + d[0] * tf, fz = eye[2] + d[2] * tf;
        for (let ch = 0; ch < 3; ch++) hdr[o + ch] = floorComposite(fx, fz, x + 0.5, y + 0.5, ch, true);
      } else {
        const bg = backgroundLevel(x + 0.5, y + 0.5);
        hdr[o] = bg * BG_TINT[0]; hdr[o + 1] = bg * BG_TINT[1]; hdr[o + 2] = bg * BG_TINT[2];
      }
    }
  }
  // 轮廓自适应超采样：主光线命中的图元与右、下邻居不同，就按 2×2 重采。
  const tmp = [0, 0, 0];
  const edge = [];
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      if ((x < bx1 && ids[i] !== ids[i + 1]) || (y < by1 && ids[i] !== ids[i + w])) edge.push(i);
    }
  }
  for (const i of edge) {
    const x = i % w, y = (i / w) | 0;
    let r = 0, g = 0, b = 0;
    for (let s = 0; s < 4; s++) {
      shadePixel(B, eye, w, h, x + 0.25 + (s & 1) * 0.5, y + 0.25 + (s >> 1) * 0.5, iors, d, tmp, 0);
      r += tmp[0]; g += tmp[1]; b += tmp[2];
    }
    hdr[i * 3] = r * 0.25; hdr[i * 3 + 1] = g * 0.25; hdr[i * 3 + 2] = b * 0.25;
  }
  return hdr;
}

/** HDR → 8 位：超过 1 的部分做四分之一分辨率辉光，再中性肩部映射、整体淡出。 */
export function hdrToRgba(hdr, w, h, fade = 1, out = null) {
  const bw = Math.ceil(w / 4), bh = Math.ceil(h / 4);
  const bloom = new Float32Array(bw * bh * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const m = Math.max(hdr[o], hdr[o + 1], hdr[o + 2]);
      if (m <= 1) continue;
      const k = (m - 1) / m / 16;
      const bo = (((y >> 2) * bw) + (x >> 2)) * 3;
      bloom[bo] += hdr[o] * k; bloom[bo + 1] += hdr[o + 1] * k; bloom[bo + 2] += hdr[o + 2] * k;
    }
  }
  boxBlur3(bloom, bw, bh, 3);
  boxBlur3(bloom, bw, bh, 3);
  const rgba = out ?? new Uint8ClampedArray(w * h * 4);
  const top = TONE_LUT_SIZE - 1;
  for (let y = 0; y < h; y++) {
    const fy = clamp(y / 4 - 0.5, 0, bh - 1.001), y0 = fy | 0, ay = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp(x / 4 - 0.5, 0, bw - 1.001), x0 = fx | 0, ax = fx - x0;
      const b00 = (y0 * bw + x0) * 3, b10 = b00 + 3, b01 = b00 + bw * 3, b11 = b01 + 3;
      const o = (y * w + x) * 3, q = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const bl = (bloom[b00 + c] * (1 - ax) + bloom[b10 + c] * ax) * (1 - ay) + (bloom[b01 + c] * (1 - ax) + bloom[b11 + c] * ax) * ay;
        const v = shoulder((hdr[o + c] + bl * 0.3) * fade);
        rgba[q + c] = TONE_LUT[(v * top) | 0];
      }
      rgba[q + 3] = 255;
    }
  }
  return rgba;
}

/** 纯函数：一帧的 8 位 RGBA（不含文字层），供自测与离屏宿主使用。 */
export function renderFrameRgba(state, w, h) {
  return hdrToRgba(renderHdr(state, w, h), w, h, state.fade);
}

// ---------- 文字层 ----------
// 超细等线大写：笔画用直线与椭圆弧，按字高 1 的单位盒定义，宽度各异。
const STROKE_GLYPHS = Object.freeze({
  B: { w: 0.56, d: [['M', 0, 0], ['L', 0, 1], ['M', 0, 0], ['L', 0.3, 0], ['E', 0.3, 0.235, 0.235, 0.235, -Math.PI / 2, Math.PI / 2], ['L', 0, 0.47], ['M', 0, 0.47], ['L', 0.31, 0.47], ['E', 0.31, 0.735, 0.265, 0.265, -Math.PI / 2, Math.PI / 2], ['L', 0, 1]] },
  E: { w: 0.5, d: [['M', 0.5, 0], ['L', 0, 0], ['L', 0, 1], ['L', 0.5, 1], ['M', 0, 0.5], ['L', 0.44, 0.5]] },
  I: { w: 0, d: [['M', 0, 0], ['L', 0, 1]] },
  M: { w: 0.74, d: [['M', 0, 1], ['L', 0, 0], ['L', 0.37, 0.8], ['L', 0.74, 0], ['L', 0.74, 1]] },
  N: { w: 0.62, d: [['M', 0, 1], ['L', 0, 0], ['L', 0.62, 1], ['L', 0.62, 0]] },
  G: { w: 0.92, d: [['A', 0.46, 0.5, 0.46, 0.5, -Math.PI / 4, 0.12], ['L', 0.54, 0.56]] },
});

function strokeWord(ctx2d, word, cx, top, size, tracking) {
  let total = 0;
  for (let i = 0; i < word.length; i++) total += (STROKE_GLYPHS[word[i]]?.w ?? 0.5) * size + (i < word.length - 1 ? tracking : 0);
  let x = cx - total / 2;
  for (const chr of word) {
    const g = STROKE_GLYPHS[chr];
    if (!g) { x += 0.5 * size + tracking; continue; }
    ctx2d.beginPath();
    for (const cmd of g.d) {
      if (cmd[0] === 'M') ctx2d.moveTo(x + cmd[1] * size, top + cmd[2] * size);
      else if (cmd[0] === 'L') ctx2d.lineTo(x + cmd[1] * size, top + cmd[2] * size);
      else if (cmd[0] === 'E') ctx2d.ellipse(x + cmd[1] * size, top + cmd[2] * size, cmd[3] * size, cmd[4] * size, 0, cmd[5], cmd[6], false);
      else ctx2d.ellipse(x + cmd[1] * size, top + cmd[2] * size, cmd[3] * size, cmd[4] * size, 0, cmd[5], cmd[6], true);
    }
    ctx2d.stroke();
    x += g.w * size + tracking;
  }
}

function spacedText(ctx2d, text, cx, cy, spacing) {
  const widths = [...text].map((c) => ctx2d.measureText(c).width);
  const total = widths.reduce((a, b) => a + b, 0) + spacing * (widths.length - 1);
  let x = cx - total / 2;
  ctx2d.textAlign = 'left';
  [...text].forEach((c, i) => { ctx2d.fillText(c, x, cy); x += widths[i] + spacing; });
  return total;
}

let FROST_COPY = null;
function frostCopy(src) {
  const doc = globalThis.document;
  if (!doc || !src) return null;
  if (!FROST_COPY) FROST_COPY = doc.createElement('canvas');
  if (FROST_COPY.width !== src.width || FROST_COPY.height !== src.height) {
    FROST_COPY.width = src.width; FROST_COPY.height = src.height;
  }
  const c = FROST_COPY.getContext('2d');
  c.drawImage(src, 0, 0);
  return FROST_COPY;
}

/** 磨砂玻璃字幕条：底是实时画面的模糊提亮，一层冷白、一圈细高光边、顶上一道强调色细线。 */
function drawFrostedSubtitle(ctx2d, w, h, text, alpha, accA, accB) {
  if (alpha <= 0.01) return;
  const fontPx = Math.round(h * 0.05);
  ctx2d.save();
  ctx2d.font = `300 ${fontPx}px "NotoSansSC"`;
  ctx2d.textBaseline = 'middle';
  const spacing = fontPx * 0.18;
  const textW = [...text].reduce((s, c) => s + ctx2d.measureText(c).width, 0) + spacing * (text.length - 1);
  const bh = Math.round(h * 0.096), bw = Math.round(textW + bh * 2.2);
  const bx = Math.round((w - bw) / 2), by = Math.round(h * 0.84 - bh / 2);
  ctx2d.globalAlpha = alpha;
  const copy = frostCopy(ctx2d.canvas);
  ctx2d.beginPath();
  ctx2d.roundRect(bx, by, bw, bh, bh / 2);
  ctx2d.save();
  ctx2d.clip();
  if (copy) {
    ctx2d.filter = `blur(${Math.round(bh * 0.24)}px) brightness(1.3)`;
    ctx2d.drawImage(copy, 0, 0);
    ctx2d.filter = 'none';
  }
  ctx2d.fillStyle = 'rgba(222, 234, 244, 0.10)';
  ctx2d.fillRect(bx, by, bw, bh);
  ctx2d.restore();
  const edge = ctx2d.createLinearGradient(0, by, 0, by + bh);
  edge.addColorStop(0, 'rgba(255, 255, 255, 0.42)');
  edge.addColorStop(1, 'rgba(255, 255, 255, 0.08)');
  ctx2d.strokeStyle = edge;
  ctx2d.lineWidth = 1.2;
  ctx2d.stroke();
  const line = ctx2d.createLinearGradient(bx + bh / 2, 0, bx + bw - bh / 2, 0);
  line.addColorStop(0, accA);
  line.addColorStop(1, accB);
  ctx2d.strokeStyle = line;
  ctx2d.lineWidth = 1.6;
  ctx2d.beginPath();
  ctx2d.moveTo(bx + bh * 0.62, by + 1.5);
  ctx2d.lineTo(bx + bw - bh * 0.62, by + 1.5);
  ctx2d.stroke();
  ctx2d.fillStyle = 'rgba(240, 244, 248, 0.96)';
  spacedText(ctx2d, text, w / 2, by + bh / 2 + 1, spacing);
  ctx2d.restore();
}

function drawTitleCard(ctx2d, w, h, txt) {
  if (txt.titleAlpha > 0.01) {
    ctx2d.save();
    ctx2d.globalAlpha = txt.titleAlpha;
    // 片名本色压在八成亮，留出扫光把它提到纯白的余地。
    ctx2d.strokeStyle = 'rgba(196, 203, 211, 1)';
    ctx2d.lineCap = 'round';
    ctx2d.lineJoin = 'round';
    const size = h * 0.105;
    ctx2d.lineWidth = Math.max(1.2, size * 0.021);
    strokeWord(ctx2d, txt.title, w / 2, h * 0.075, size, size * 0.6);
    ctx2d.restore();
  }
  if (txt.taglineAlpha > 0.01) {
    ctx2d.save();
    ctx2d.globalAlpha = txt.taglineAlpha;
    const px = Math.round(h * 0.036);
    ctx2d.font = `300 ${px}px "NotoSansSC"`;
    ctx2d.textBaseline = 'middle';
    ctx2d.fillStyle = 'rgba(214, 222, 230, 0.92)';
    spacedText(ctx2d, txt.tagline, w / 2, h * 0.232, px * 0.55);
    ctx2d.restore();
  }
}

// ---------- 宿主接口 ----------
export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  if (!(resolved.ior - resolved.dispersion * 0.5 > 1.05)) {
    throw Object.assign(new Error(`${card.id}: ior minus half dispersion must stay above 1.05`), { code: 'usage.bad-argument' });
  }
  let frame = null;
  let sub = 0;
  const stateNow = () => evaluate(ctx, resolved, frame ?? 0, sub).styleState;

  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      /** 后期：按镜头变化的影棚暗角，片名区内跟随扫光条的斜向扫光（带红蓝错位）。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const s = stateNow();
        const out = new Uint8ClampedArray(rgba.length);
        const depth = resolved.backdropFalloff * s.lights.vignette;
        const [gx0, gy0, gx1, gy1] = s.glint.box;
        const glint = s.glint.gain * resolved.glintStrength;
        const center = -0.25 + 1.6 * s.glint.pos;
        for (let y = 0; y < h; y++) {
          const ny = (y + 0.5) / h;
          for (let x = 0; x < w; x++) {
            const nx = (x + 0.5) / w;
            const i = (y * w + x) * 4;
            const rx = (nx - 0.5) * 1.0, ry = (ny - 0.5) * 0.72;
            const vig = 1 - depth * smoothstep(0.22, 0.62, Math.sqrt(rx * rx + ry * ry));
            let r = rgba[i] * vig, g = rgba[i + 1] * vig, b = rgba[i + 2] * vig;
            if (glint > 0.001 && nx >= gx0 && nx <= gx1 && ny >= gy0 && ny <= gy1) {
              const luma = rgbLuma(rgba[i], rgba[i + 1], rgba[i + 2]);
              const lit = smoothstep(0.3, 0.75, luma);
              if (lit > 0) {
                const gpos = (nx - gx0) / (gx1 - gx0) + 0.35 * (ny - gy0) / (gy1 - gy0);
                const qr = (gpos - center - 0.014) / 0.07, qg = (gpos - center) / 0.07, qb = (gpos - center + 0.014) / 0.07;
                const k = 170 * glint * lit;
                r += k * Math.exp(-qr * qr);
                g += k * Math.exp(-qg * qg);
                b += k * Math.exp(-qb * qb);
              }
            }
            out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = rgba[i + 3];
          }
        }
        return out;
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [w, h] = size;
        const state = externalState ?? stateNow();
        const img = ctx2d.createImageData(w, h);
        hdrToRgba(renderHdr(state, w, h), w, h, state.fade, img.data);
        ctx2d.putImageData(img, 0, 0);
        const accA = resolved.accentColor;
        const accB = resolved.accentDriftColor;
        drawFrostedSubtitle(ctx2d, w, h, state.text.subtitle, state.text.subtitleAlpha, accA, accB);
        drawTitleCard(ctx2d, w, h, state.text);
      },
    },
    dispose() {
      FROST_COPY = null;
    },
  };
}
