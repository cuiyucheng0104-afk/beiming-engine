// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 white-model 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/white-model/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 素体体块投影的合成侧：纯 JS 逐像素深度缓冲渲染白色体块模型，再把数据作为投影光逐像素加到受光面上。
// 渲染顺序：相机光栅化（两倍分辨率）→ 每个子像素算展厅灯与投影光 → 缩小、浅景深、泛光、色调映射 → Canvas2D 读数与标签。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, TAU } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, parseHexColor } from '../../_style-lib/raster.mjs';
import { PLATE, REAL_M_PER_UNIT, evaluate, isWater, partCorners, portTown } from './evaluate.mjs';

// 屏上文字白名单：只用仓库 fonts/ 子集里有的字（自测逐字核对）；斜杠与图标用线条画。
export const SCREEN_TEXT = Object.freeze({
  sans: Object.freeze(['距钟', '分钟', '钟', '概念样片']),
  latin: Object.freeze(['1:1000', 'm', '%', '·', '01', '02']),
  brush: Object.freeze(['北冥']),
});
export const formatInt = (v) => String(Math.max(0, Math.round(v)));

const F_SANS = (px, w = 400) => `${w} ${px}px "NotoSansSC"`;
const F_LATIN = (px, w = 400) => `${w} ${px}px "Barlow"`;
const F_BRUSH = (px) => `400 ${px}px "MaShanZheng"`;

const SS = 2;
const NEAR = 0.004;
const KIND_BLD = 0;
const KIND_PLATE = 1;
const KIND_PLINTH = 2;
const KIND_PIER = 3;
const KIND_EDGE = 4;

// —— 光与色（线性空间） ——
const toLin = (c) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const linOf = (hex, fb) => parseHexColor(hex, fb).map(toLin);
const norm3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};
const KEY_DIR = norm3([-0.52, 0.7, -0.44]);
const KEY_RGB = [1.0, 0.975, 0.94];
const PROJ_POS = [0.0, 2.7, 0.5];
const PROJ_GAIN = 1.3;
const EXPOSURE = 1.18;
const PROJ_BLACK = [0.0045, 0.006, 0.011];
const WATER_ALB = [0.07, 0.088, 0.115];
const PLINTH_ALB = [0.045, 0.047, 0.051];
const ROOM_DEEP = [0.0016, 0.0019, 0.0026];
const ROOM_POOL = [0.013, 0.0145, 0.018];
// 高度色带：深海蓝 → 海青 → 淡玉 → 暖白（停在 0、8、18、38 米）
const RAMP_M = [0, 8, 18, 38];
const RAMP_RGB = [[0.03, 0.04, 0.2], [0.0, 0.27, 0.46], [0.15, 0.76, 0.64], [1.0, 0.92, 0.72]];
const LEVEL_EDGE = [0.8, 1.0, 0.94];
const BELL_RGB = [1.4, 1.26, 1.0];
const FAR_RGB = [0.62, 0.8, 1.0];
const TRACE_RGB = [0.9, 0.94, 1.0];

function rampAt(m, out, o) {
  const x = clamp(m, RAMP_M[0], RAMP_M[RAMP_M.length - 1]);
  let i = 0;
  while (i < RAMP_M.length - 2 && x > RAMP_M[i + 1]) i++;
  const u = (x - RAMP_M[i]) / (RAMP_M[i + 1] - RAMP_M[i]);
  for (let c = 0; c < 3; c++) out[o + c] = RAMP_RGB[i][c] + (RAMP_RGB[i + 1][c] - RAMP_RGB[i][c]) * u;
}

const sstep = (a, b, x) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};
/** 周期细线：距离最近一条线小于半宽为 1，按像素覆盖宽度 fw 做抗锯齿，fw 接近周期时整体淡出。 */
function lineMask(v, period, half, fw) {
  const f = v / period;
  const d = Math.abs(f - Math.round(f)) * period;
  const fade = 1 - sstep(period * 0.18, period * 0.45, fw);
  return (1 - sstep(half, half + fw, d)) * fade;
}

// —— 场景网格：每个面是一个四边形，带法线、类别与所属房屋 ——
const sceneCache = new Map();

function buildScene(town) {
  const quads = [];
  const add = (pts, n, kind, bld) => quads.push({ pts, n, kind, bld });
  const box = (p, kind, bld) => {
    const cs = partCorners(p);
    for (let i = 0; i < 4; i++) {
      const a = cs[i];
      const b = cs[(i + 1) % 4];
      let nx = b[1] - a[1];
      let nz = -(b[0] - a[0]);
      const l = Math.hypot(nx, nz);
      nx /= l;
      nz /= l;
      if (nx * ((a[0] + b[0]) / 2 - p.cx) + nz * ((a[1] + b[1]) / 2 - p.cz) < 0) {
        nx = -nx;
        nz = -nz;
      }
      add([[a[0], p.y0, a[1]], [b[0], p.y0, b[1]], [b[0], p.y1, b[1]], [a[0], p.y1, a[1]]], [nx, 0, nz], kind, bld);
    }
    add(cs.map(([x, z]) => [x, p.y1, z]), [0, 1, 0], kind, bld);
  };
  for (const b of town.buildings) for (const p of b.parts) box(p, KIND_BLD, b.id);
  for (const p of town.piers) box(p, KIND_PIER, -1);
  const ex = PLATE.hx + PLATE.rim;
  const ez = PLATE.hz + PLATE.rim;
  const y1 = -PLATE.thick;
  add([[-ex, 0, -ez], [ex, 0, -ez], [ex, 0, ez], [-ex, 0, ez]], [0, 1, 0], KIND_PLATE, -1);
  const sides = (hx, hz, ya, yb, kind) => {
    add([[-hx, ya, hz], [hx, ya, hz], [hx, yb, hz], [-hx, yb, hz]], [0, 0, 1], kind, -1);
    add([[hx, ya, -hz], [-hx, ya, -hz], [-hx, yb, -hz], [hx, yb, -hz]], [0, 0, -1], kind, -1);
    add([[hx, ya, hz], [hx, ya, -hz], [hx, yb, -hz], [hx, yb, hz]], [1, 0, 0], kind, -1);
    add([[-hx, ya, -hz], [-hx, ya, hz], [-hx, yb, hz], [-hx, yb, -hz]], [-1, 0, 0], kind, -1);
  };
  sides(ex, ez, y1, 0, KIND_EDGE);
  const px = ex + 0.15;
  const pz = ez + 0.15;
  add([[-px, y1, -pz], [px, y1, -pz], [px, y1, pz], [-px, y1, pz]], [0, 1, 0], KIND_PLINTH, -1);
  sides(px, pz, y1 - 1.2, y1, KIND_PLINTH);

  const n = quads.length;
  const fv = new Float64Array(n * 12);
  const fn = new Float32Array(n * 3);
  const fk = new Uint8Array(n);
  const fb = new Int32Array(n);
  quads.forEach((q, i) => {
    for (let k = 0; k < 4; k++) for (let c = 0; c < 3; c++) fv[i * 12 + k * 3 + c] = q.pts[k][c];
    fn.set(q.n, i * 3);
    fk[i] = q.kind;
    fb[i] = q.bld;
  });
  return { n, fv, fn, fk, fb };
}

/** 把三角形按“值越大越近”写进缓冲：相机用 1/深度，阴影图用朝光距离。 */
function rasterTri(val, ids, W, H, x0, y0, v0, x1, y1, v1, x2, y2, v2, id) {
  let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  if (area === 0 || !Number.isFinite(area)) return;
  if (area < 0) {
    let s = x1; x1 = x2; x2 = s;
    s = y1; y1 = y2; y2 = s;
    s = v1; v1 = v2; v2 = s;
    area = -area;
  }
  const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
  if (minX > maxX || minY > maxY) return;
  const inv = 1 / area;
  const a0 = -(y2 - y1);
  const a1 = -(y0 - y2);
  const a2 = -(y1 - y0);
  const px = minX + 0.5;
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    let e0 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
    let e1 = (x0 - x2) * (py - y2) - (y0 - y2) * (px - x2);
    let e2 = (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
    let i = y * W + minX;
    for (let x = minX; x <= maxX; x++, i++) {
      if (e0 >= 0 && e1 >= 0 && e2 >= 0) {
        const v = (e0 * v0 + e1 * v1 + e2 * v2) * inv;
        if (v > val[i]) {
          val[i] = v;
          if (ids) ids[i] = id;
        }
      }
      e0 += a0;
      e1 += a1;
      e2 += a2;
    }
  }
}

// —— 展厅灯的阴影图与地面接地暗角：几何不变，只算一次 ——
const SHADOW_N = 2048;
const AO_CELL = 0.0025;

function buildShadowMap(scene) {
  const lz = KEY_DIR;
  const lx = norm3([lz[2], 0, -lz[0]]);
  const ly = [lz[1] * lx[2] - lz[2] * lx[1], lz[2] * lx[0] - lz[0] * lx[2], lz[0] * lx[1] - lz[1] * lx[0]];
  const ex = PLATE.hx + PLATE.rim;
  const ez = PLATE.hz + PLATE.rim;
  let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
  for (const x of [-ex, ex]) for (const z of [-ez, ez]) for (const y of [0, 0.05]) {
    const u = x * lx[0] + y * lx[1] + z * lx[2];
    const v = x * ly[0] + y * ly[1] + z * ly[2];
    u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
  }
  const su = (SHADOW_N - 1) / (u1 - u0);
  const sv = (SHADOW_N - 1) / (v1 - v0);
  const map = new Float32Array(SHADOW_N * SHADOW_N).fill(-1e9);
  const sx = new Float64Array(4); const sy = new Float64Array(4); const sd = new Float64Array(4);
  for (let f = 0; f < scene.n; f++) {
    const k = scene.fk[f];
    if (k !== KIND_BLD && k !== KIND_PIER) continue;
    const o = f * 12;
    for (let j = 0; j < 4; j++) {
      const x = scene.fv[o + j * 3]; const y = scene.fv[o + j * 3 + 1]; const z = scene.fv[o + j * 3 + 2];
      sx[j] = (x * lx[0] + y * lx[1] + z * lx[2] - u0) * su;
      sy[j] = (x * ly[0] + y * ly[1] + z * ly[2] - v0) * sv;
      sd[j] = x * lz[0] + y * lz[1] + z * lz[2];
    }
    rasterTri(map, null, SHADOW_N, SHADOW_N, sx[0], sy[0], sd[0], sx[1], sy[1], sd[1], sx[2], sy[2], sd[2], 0);
    rasterTri(map, null, SHADOW_N, SHADOW_N, sx[0], sy[0], sd[0], sx[2], sy[2], sd[2], sx[3], sy[3], sd[3], 0);
  }
  return { map, lx, ly, lz, u0, v0, su, sv };
}

function buildGroundAo(town) {
  const ex = PLATE.hx + PLATE.rim;
  const ez = PLATE.hz + PLATE.rim;
  const gw = Math.ceil((2 * ex) / AO_CELL);
  const gh = Math.ceil((2 * ez) / AO_CELL);
  const d = new Float32Array(gw * gh).fill(1e6);
  const stamp = (p) => {
    const cs = partCorners(p);
    const xs = cs.map((c) => c[0]);
    const zs = cs.map((c) => c[1]);
    const i0 = Math.max(0, Math.floor((Math.min(...xs) + ex) / AO_CELL));
    const i1 = Math.min(gw - 1, Math.ceil((Math.max(...xs) + ex) / AO_CELL));
    const j0 = Math.max(0, Math.floor((Math.min(...zs) + ez) / AO_CELL));
    const j1 = Math.min(gh - 1, Math.ceil((Math.max(...zs) + ez) / AO_CELL));
    const c = Math.cos(p.yaw);
    const s = Math.sin(p.yaw);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = (i + 0.5) * AO_CELL - ex - p.cx;
        const z = (j + 0.5) * AO_CELL - ez - p.cz;
        if (Math.abs(x * c + z * s) <= p.hw && Math.abs(-x * s + z * c) <= p.hd) d[j * gw + i] = 0;
      }
    }
  };
  for (const b of town.buildings) for (const p of b.parts) stamp(p);
  for (const p of town.piers) stamp(p);
  // 两遍倒角距离变换（单位：格）
  const D = Math.SQRT2;
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const k = j * gw + i;
    let v = d[k];
    if (i > 0) v = Math.min(v, d[k - 1] + 1);
    if (j > 0) {
      v = Math.min(v, d[k - gw] + 1);
      if (i > 0) v = Math.min(v, d[k - gw - 1] + D);
      if (i < gw - 1) v = Math.min(v, d[k - gw + 1] + D);
    }
    d[k] = v;
  }
  for (let j = gh - 1; j >= 0; j--) for (let i = gw - 1; i >= 0; i--) {
    const k = j * gw + i;
    let v = d[k];
    if (i < gw - 1) v = Math.min(v, d[k + 1] + 1);
    if (j < gh - 1) {
      v = Math.min(v, d[k + gw] + 1);
      if (i < gw - 1) v = Math.min(v, d[k + gw + 1] + D);
      if (i > 0) v = Math.min(v, d[k + gw - 1] + D);
    }
    d[k] = v;
  }
  const ao = new Float32Array(gw * gh);
  for (let k = 0; k < ao.length; k++) ao[k] = 0.52 + 0.48 * sstep(0, 0.013, d[k] * AO_CELL);
  return { ao, gw, gh, ex, ez };
}

function sceneFor(reachMinutes) {
  const key = String(reachMinutes);
  let s = sceneCache.get(key);
  if (!s) {
    const town = portTown(reachMinutes);
    const scene = buildScene(town);
    const rgbRamp = new Float32Array(town.buildings.length * 3);
    town.buildings.forEach((b, i) => rampAt(b.topM, rgbRamp, i * 3));
    s = { town, scene, rgbRamp, shadow: null, groundAo: null };
    sceneCache.set(key, s);
  }
  return s;
}

/** 相机：视图基与世界到屏幕投影（overlay 与光栅化共用）。 */
export function makeCamera(cam, W, H) {
  const eye = cam.eye;
  const f = norm3([cam.target[0] - eye[0], cam.target[1] - eye[1], cam.target[2] - eye[2]]);
  const r = norm3([-f[2], 0, f[0]]);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const ty = Math.tan((cam.fovDeg * Math.PI) / 360);
  const tx = (ty * W) / H;
  const project = (p) => {
    const dx = p[0] - eye[0]; const dy = p[1] - eye[1]; const dz = p[2] - eye[2];
    const z = dx * f[0] + dy * f[1] + dz * f[2];
    if (z <= NEAR) return { x: 0, y: 0, z, visible: false };
    const x = dx * r[0] + dy * r[1] + dz * r[2];
    const y = dx * u[0] + dy * u[1] + dz * u[2];
    return { x: ((x / z / tx) * 0.5 + 0.5) * W, y: (0.5 - (y / z / ty) * 0.5) * H, z, visible: true };
  };
  return { eye, f, r, u, tx, ty, W, H, project, focus: cam.dist };
}

const clipX = new Float64Array(8); const clipY = new Float64Array(8); const clipZ = new Float64Array(8);
const tmpX = new Float64Array(8); const tmpY = new Float64Array(8); const tmpZ = new Float64Array(8);

function rasterScene(scene, camv, zb, ib) {
  const { eye, f, r, u, tx, ty, W, H } = camv;
  const { fv, fn } = scene;
  for (let q = 0; q < scene.n; q++) {
    const o = q * 12;
    if (fn[q * 3] * (eye[0] - fv[o]) + fn[q * 3 + 1] * (eye[1] - fv[o + 1]) + fn[q * 3 + 2] * (eye[2] - fv[o + 2]) <= 0) continue;
    let n = 0;
    let allNear = true;
    for (let k = 0; k < 4; k++) {
      const dx = fv[o + k * 3] - eye[0]; const dy = fv[o + k * 3 + 1] - eye[1]; const dz = fv[o + k * 3 + 2] - eye[2];
      tmpX[k] = dx * r[0] + dy * r[1] + dz * r[2];
      tmpY[k] = dx * u[0] + dy * u[1] + dz * u[2];
      tmpZ[k] = dx * f[0] + dy * f[1] + dz * f[2];
      if (tmpZ[k] > NEAR) allNear = false;
    }
    if (allNear) continue;
    // 近裁面裁剪（Sutherland–Hodgman，只裁一面）
    for (let k = 0; k < 4; k++) {
      const j = (k + 1) & 3;
      const za = tmpZ[k]; const zj = tmpZ[j];
      if (za > NEAR) { clipX[n] = tmpX[k]; clipY[n] = tmpY[k]; clipZ[n] = za; n++; }
      if ((za > NEAR) !== (zj > NEAR)) {
        const s = (NEAR - za) / (zj - za);
        clipX[n] = tmpX[k] + (tmpX[j] - tmpX[k]) * s;
        clipY[n] = tmpY[k] + (tmpY[j] - tmpY[k]) * s;
        clipZ[n] = NEAR;
        n++;
      }
    }
    for (let k = 0; k < n; k++) {
      const iz = 1 / clipZ[k];
      clipX[k] = (clipX[k] * iz / tx * 0.5 + 0.5) * W;
      clipY[k] = (0.5 - clipY[k] * iz / ty * 0.5) * H;
      clipZ[k] = iz;
    }
    for (let k = 1; k < n - 1; k++) {
      rasterTri(zb, ib, W, H, clipX[0], clipY[0], clipZ[0], clipX[k], clipY[k], clipZ[k], clipX[k + 1], clipY[k + 1], clipZ[k + 1], q);
    }
  }
}

/** 投影机给一个面的方向系数：正对投影机为 1，背对时不低于 floor。 */
export function facingGain(n, p, floor) {
  const t = [PROJ_POS[0] - p[0], PROJ_POS[1] - p[1], PROJ_POS[2] - p[2]];
  const l = Math.hypot(t[0], t[1], t[2]);
  const d = (n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) / l;
  return floor + (1 - floor) * Math.max(0, d);
}

/** 投射范围：底板内为 1，越过底板边一点点后柔和归零。 */
export function throwMask(x, z) {
  const q = Math.max(Math.abs(x) - (PLATE.hx + 0.035), Math.abs(z) - (PLATE.hz + 0.035));
  return 1 - sstep(0, 0.03, q);
}

const OUT = new Float64Array(3);

/**
 * 逐像素渲染模型（不含文字），返回 { rgba, depth }：rgba 为 W×H 的 8 位图。
 * 只依赖 styleState 与参数，可在 Node 里直接调用做自测与预览。
 */
export function renderModelRgba(st, W, H, opts = {}) {
  const p = st.params;
  const pack = sceneFor(p.reachMinutes);
  const { town, scene, rgbRamp } = pack;
  const ss = opts.ss ?? SS;
  const RW = W * ss;
  const RH = H * ss;
  const cam = makeCamera(st.cam, RW, RH);
  const zb = new Float32Array(RW * RH);
  const ib = new Int32Array(RW * RH).fill(-1);
  rasterScene(scene, cam, zb, ib);

  const house = st.house;
  const proj = st.proj;
  if (house > 0.001 && !pack.shadow) pack.shadow = buildShadowMap(scene);
  if (!pack.groundAo) pack.groundAo = buildGroundAo(town);
  const sh = pack.shadow;
  const gao = pack.groundAo;
  const model = linOf(p.modelTint, [238, 238, 234]);
  const accent = linOf(p.accentColor, [255, 176, 78]);
  const floor = p.facingFloor;
  const t = st.t;
  const levelOn = st.level.on;
  const levelY = st.level.y;
  const bellOn = st.bell.on;
  const bellFlash = st.bell.flash;
  const reachOn = st.reach.on;
  const frontM = st.reach.frontM;
  const rim = st.reach.rim;
  const traceOn = st.trace.on;
  const traceProg = st.trace.prog;
  const farOn = st.far.on;
  const farFlash = st.far.flash;
  const onT = town.onT;
  const bell = town.bell;
  const far = town.far;
  const [bx, bz] = town.bellXZ;
  const farB = town.buildings[far];
  const segX = farB.cx - bx;
  const segZ = farB.cz - bz;
  const segL = Math.hypot(segX, segZ);
  const { fn, fk, fb } = scene;
  const { eye, f, r, u, tx, ty } = cam;
  const pixAng = (2 * ty) / RH;
  const ex = PLATE.hx;
  const ez = PLATE.hz;

  const ax = new Float64Array(RW);
  const ay = new Float64Array(RH);
  for (let x = 0; x < RW; x++) ax[x] = (((x + 0.5) / RW) * 2 - 1) * tx;
  for (let y = 0; y < RH; y++) ay[y] = (1 - ((y + 0.5) / RH) * 2) * ty;

  const shade = (q, px, py, pz, z, rx, ry, rz) => {
    const kind = fk[q];
    const nx = fn[q * 3]; const ny = fn[q * 3 + 1]; const nz = fn[q * 3 + 2];
    const b = fb[q];
    let ar = model[0]; let ag = model[1]; let ab = model[2];
    let water = false;
    if (kind === KIND_PLATE && isWater(px, pz)) {
      water = true;
      ar = WATER_ALB[0]; ag = WATER_ALB[1]; ab = WATER_ALB[2];
    } else if (kind === KIND_PLINTH) {
      ar = PLINTH_ALB[0]; ag = PLINTH_ALB[1]; ab = PLINTH_ALB[2];
    } else if (kind === KIND_EDGE) {
      ar *= 0.84; ag *= 0.84; ab *= 0.84;
    }
    const rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    const cosV = Math.max(0.18, Math.abs(nx * rx + ny * ry + nz * rz) / rl);
    const fw = (z * pixAng * 1.4) / cosV;

    // 接地暗角：墙脚与楼旁地面压暗，展厅灯和投影光都受它影响
    let ao = 1;
    if (kind === KIND_BLD || kind === KIND_PIER) {
      if (ny < 0.5) ao = 0.6 + 0.4 * sstep(0, 0.0075, py);
    } else if (kind === KIND_PLATE) {
      const gx = (px + gao.ex) / AO_CELL - 0.5;
      const gz = (pz + gao.ez) / AO_CELL - 0.5;
      const i0 = clamp(Math.floor(gx), 0, gao.gw - 2);
      const j0 = clamp(Math.floor(gz), 0, gao.gh - 2);
      const fx = clamp(gx - i0, 0, 1);
      const fz = clamp(gz - j0, 0, 1);
      const k = j0 * gao.gw + i0;
      const a0 = gao.ao[k] + (gao.ao[k + 1] - gao.ao[k]) * fx;
      const a1 = gao.ao[k + gao.gw] + (gao.ao[k + gao.gw + 1] - gao.ao[k + gao.gw]) * fx;
      ao = a0 + (a1 - a0) * fz;
    }
    // 展厅灯：一盏柔和主光 + 半球环境；水面多一点掠射光泽
    let lr = 0.0025; let lg = 0.0025; let lb = 0.003;
    if (house > 0.001) {
      const ndl = nx * KEY_DIR[0] + ny * KEY_DIR[1] + nz * KEY_DIR[2];
      let key = 0;
      if (ndl > 0) {
        key = ndl;
        if (kind === KIND_BLD || kind === KIND_PIER || kind === KIND_PLATE) {
          // 沿法线外推一点再查阴影图，避免墙面自阴影的网纹
          const ox = px + nx * 0.0018; const oy = py + ny * 0.0018; const oz = pz + nz * 0.0018;
          const d = ox * sh.lz[0] + oy * sh.lz[1] + oz * sh.lz[2];
          const tu = (ox * sh.lx[0] + oy * sh.lx[1] + oz * sh.lx[2] - sh.u0) * sh.su;
          const tv = (ox * sh.ly[0] + oy * sh.ly[1] + oz * sh.ly[2] - sh.v0) * sh.sv;
          let hit = 0;
          for (let j = -1; j <= 1; j++) {
            const yy = Math.round(tv + j * 1.6);
            if (yy < 0 || yy >= SHADOW_N) continue;
            for (let i = -1; i <= 1; i++) {
              const xx = Math.round(tu + i * 1.6);
              if (xx >= 0 && xx < SHADOW_N && sh.map[yy * SHADOW_N + xx] > d + 0.0012) hit++;
            }
          }
          key *= 1 - hit / 9;
        }
      }
      const amb = (0.2 + 0.13 * ny) * ao;
      const kk = key * 1.3;
      lr += (kk * KEY_RGB[0] + amb) * house;
      lg += (kk * KEY_RGB[1] + amb) * house;
      lb += (kk * KEY_RGB[2] + amb * 1.03) * house;
    }
    let cr = ar * lr; let cg = ag * lg; let cb = ab * lb;
    if (water && house > 0.001) {
      const sheen = (1 - cosV) ** 3 * 0.07 * house;
      cr += sheen; cg += sheen; cb += sheen * 1.06;
    }

    // 投影光：数据色加在受光面上，按面朝投影机的程度衰减，只落在投射范围里
    if (proj > 0.001) {
      const thr = throwMask(px, pz);
      if (thr > 0) {
        const qx = PROJ_POS[0] - px; const qy = PROJ_POS[1] - py; const qz = PROJ_POS[2] - pz;
        const ql = Math.sqrt(qx * qx + qy * qy + qz * qz);
        const dirK = floor + (1 - floor) * Math.max(0, (nx * qx + ny * qy + nz * qz) / ql);
        let sr = PROJ_BLACK[0]; let sg = PROJ_BLACK[1]; let sb = PROJ_BLACK[2];
        const isB = kind === KIND_BLD;
        const ground = kind === KIND_PLATE || kind === KIND_PIER;
        // 第一层：一道柔光水平线沿立面往上爬，线下的房子换成自己的高度色
        if (levelOn > 0.001) {
          if (isB) {
            const s = py - levelY;
            const below = sstep(0.0004 + fw, -0.0004 - fw, s) * levelOn;
            let hr = rgbRamp[b * 3]; let hg = rgbRamp[b * 3 + 1]; let hb = rgbRamp[b * 3 + 2];
            if (ny < 0.5) {
              const fl = lineMask(py, 0.01, 0.00022, fw) * 0.3;
              hr += fl; hg += fl; hb += fl;
            }
            sr += (hr - sr) * below; sg += (hg - sg) * below; sb += (hb - sb) * below;
            const band = Math.exp(-((s / 0.0014) ** 2)) * 0.95 * levelOn;
            sr += LEVEL_EDGE[0] * band; sg += LEVEL_EDGE[1] * band; sb += LEVEL_EDGE[2] * band;
          } else if (ground && !water) {
            const g = Math.max(lineMask(px, 0.1, 0.0004, fw), lineMask(pz, 0.1, 0.0004, fw));
            const k = levelOn * sstep(0, 0.002, levelY);
            const gr = RAMP_RGB[0][0] * 0.16 + RAMP_RGB[1][0] * 0.3 * g;
            const gg = RAMP_RGB[0][1] * 0.16 + RAMP_RGB[1][1] * 0.3 * g;
            const gb = RAMP_RGB[0][2] * 0.16 + RAMP_RGB[1][2] * 0.3 * g;
            sr += (gr - sr) * k; sg += (gg - sg) * k; sb += (gb - sb) * k;
          }
        }
        // 第二层：从钟楼脚下铺开的步行圈；圈内的房子按前沿到达先后逐栋闪亮
        if (reachOn > 0.001) {
          if (isB && b !== bell) {
            const tOn = onT[b];
            const e = t - tOn;
            if (e >= 0) {
              const a = sstep(0, 0.12, e) * reachOn;
              const fl = Math.exp(-e / 0.15) * reachOn;
              sr += (accent[0] * 0.78 - sr) * a + (accent[0] * 1.3 + 0.5) * fl;
              sg += (accent[1] * 0.78 - sg) * a + (accent[1] * 1.3 + 0.5) * fl;
              sb += (accent[2] * 0.78 - sb) * a + (accent[2] * 1.3 + 0.5) * fl;
            } else {
              const lift = 1 + 0.4 * reachOn;
              sr *= lift; sg *= lift; sb *= lift;
            }
          } else if (ground) {
            const rM = Math.hypot(px - bx, pz - bz) * REAL_M_PER_UNIT;
            const fwM = fw * REAL_M_PER_UNIT;
            const inside = sstep(frontM + 12, frontM - 12, rM) * reachOn * (frontM > 1 ? 1 : 0);
            const ring = lineMask(rM, 78, 1.0, fwM) * 0.3;
            const wr = accent[0] * (0.04 + ring); const wg = accent[1] * (0.04 + ring); const wb = accent[2] * (0.04 + ring);
            sr += (wr - sr) * inside; sg += (wg - sg) * inside; sb += (wb - sb) * inside;
            if (frontM > 1) {
              const edge = Math.exp(-(((rM - frontM) / 22) ** 2)) * 0.42 * rim * reachOn;
              sr += accent[0] * edge; sg += accent[1] * edge; sb += accent[2] * edge;
            }
          }
        }
        // 钟楼单独挑亮；最远一栋用冷白挑亮
        if (b === bell && bellOn > 0.001) {
          const k = 1 + 2.2 * bellFlash;
          sr += (BELL_RGB[0] * k - sr) * bellOn; sg += (BELL_RGB[1] * k - sg) * bellOn; sb += (BELL_RGB[2] * k - sb) * bellOn;
        }
        if (b === far && farOn > 0.001) {
          const k = 1 + 2 * farFlash;
          sr += (FAR_RGB[0] * k - sr) * farOn; sg += (FAR_RGB[1] * k - sg) * farOn; sb += (FAR_RGB[2] * k - sb) * farOn;
        }
        // 量线：投影机从钟楼描到最远一栋，落在屋顶和地面上，每百米一格刻度
        if (traceOn > 0.001) {
          const wx = px - bx;
          const wz = pz - bz;
          const s = (wx * segX + wz * segZ) / (segL * segL);
          if (s > -0.02 && s < traceProg + 0.02) {
            const dp = Math.abs(wx * segZ - wz * segX) / segL;
            const head = sstep(traceProg + 0.004, traceProg, s);
            const core = (1 - sstep(0.0009, 0.0009 + fw, dp)) * head * (s >= 0 ? 1 : 0);
            const alongM = s * segL * REAL_M_PER_UNIT;
            const tick = lineMask(alongM, 100, 1.4, fw * REAL_M_PER_UNIT) * (1 - sstep(0.0065, 0.0065 + fw, dp)) * head * (s >= 0 ? 1 : 0);
            const hx = px - (bx + segX * traceProg);
            const hz = pz - (bz + segZ * traceProg);
            const dot = (1 - sstep(0.003, 0.003 + fw, Math.hypot(hx, hz))) * (traceProg < 0.999 ? 1 : 0.5);
            const k = (core * 1.5 + tick * 1.1 + dot * 2.2) * traceOn;
            sr += TRACE_RGB[0] * k; sg += TRACE_RGB[1] * k; sb += TRACE_RGB[2] * k;
          }
        }
        // 镜头边缘略暗：离投影轴越远光越弱
        const lens = 1 - 0.22 * ((px / ex) ** 2 + (pz / ez) ** 2) * 0.5;
        const gain = dirK * thr * proj * PROJ_GAIN * (water ? 0.45 : 1) * (0.35 + 0.65 * ao) * lens;
        cr += sr * gain * (0.12 + 0.88 * ar);
        cg += sg * gain * (0.12 + 0.88 * ag);
        cb += sb * gain * (0.12 + 0.88 * ab);
      }
    }
    OUT[0] = cr; OUT[1] = cg; OUT[2] = cb;
  };

  // 逐个输出像素合并 ss×ss 个子像素
  const col = new Float32Array(W * H * 3);
  const dep = new Float32Array(W * H);
  const inv = 1 / (ss * ss);
  const roomBoost = 1 + 1.2 * house;
  for (let y = 0; y < H; y++) {
    const yn = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      let ar = 0; let ag = 0; let ab = 0; let zsum = 0;
      let room = -1;
      for (let sy = 0; sy < ss; sy++) {
        const ry0 = y * ss + sy;
        const ayv = ay[ry0];
        for (let sx = 0; sx < ss; sx++) {
          const rx0 = x * ss + sx;
          const k = ry0 * RW + rx0;
          const q = ib[k];
          if (q < 0) {
            if (room < 0) {
              const xn = (x + 0.5) / W;
              room = Math.exp(-(((xn - 0.5) ** 2) * 3.2 + ((yn - 0.36) ** 2) * 5.5));
            }
            ar += (ROOM_DEEP[0] + ROOM_POOL[0] * room) * roomBoost;
            ag += (ROOM_DEEP[1] + ROOM_POOL[1] * room) * roomBoost;
            ab += (ROOM_DEEP[2] + ROOM_POOL[2] * room) * roomBoost;
            zsum += 60;
            continue;
          }
          const z = 1 / zb[k];
          const axv = ax[rx0];
          const rx = f[0] + r[0] * axv + u[0] * ayv;
          const ry = f[1] + r[1] * axv + u[1] * ayv;
          const rz = f[2] + r[2] * axv + u[2] * ayv;
          shade(q, eye[0] + rx * z, eye[1] + ry * z, eye[2] + rz * z, z, rx, ry, rz);
          ar += OUT[0]; ag += OUT[1]; ab += OUT[2];
          zsum += z;
        }
      }
      const o = y * W + x;
      col[o * 3] = ar * inv; col[o * 3 + 1] = ag * inv; col[o * 3 + 2] = ab * inv;
      dep[o] = zsum * inv;
    }
  }
  return { rgba: finishFrame(col, dep, W, H, st.defocus, cam.focus), depth: dep };
}

// —— 后期：低分辨率模糊用于浅景深与泛光，然后色调映射 ——
function boxBlur(src, w, h, rad) {
  const tmp = new Float32Array(src.length);
  const n = 2 * rad + 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let k = -rad; k <= rad; k++) s += src[(y * w + clamp(x + k, 0, w - 1)) * 3 + c];
    tmp[(y * w + x) * 3 + c] = s / n;
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let s = 0;
    for (let k = -rad; k <= rad; k++) s += tmp[(clamp(y + k, 0, h - 1) * w + x) * 3 + c];
    out[(y * w + x) * 3 + c] = s / n;
  }
  return out;
}

const SRGB_LUT = (() => {
  const lut = new Uint8ClampedArray(4096);
  for (let i = 0; i < 4096; i++) {
    const v = i / 4095;
    lut[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
  }
  return lut;
})();

function finishFrame(col, dep, W, H, defocus, focus) {
  const DS = 4;
  const lw = Math.ceil(W / DS);
  const lh = Math.ceil(H / DS);
  const low = new Float32Array(lw * lh * 3);
  const bright = new Float32Array(lw * lh * 3);
  const cnt = new Float32Array(lw * lh);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = y * W + x;
    const l = ((y / DS) | 0) * lw + ((x / DS) | 0);
    const r = col[o * 3]; const g = col[o * 3 + 1]; const b = col[o * 3 + 2];
    low[l * 3] += r; low[l * 3 + 1] += g; low[l * 3 + 2] += b;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const k = lum > 1.5 ? (lum - 1.5) / lum : 0;
    bright[l * 3] += r * k; bright[l * 3 + 1] += g * k; bright[l * 3 + 2] += b * k;
    cnt[l]++;
  }
  for (let l = 0; l < lw * lh; l++) {
    const c = cnt[l] || 1;
    for (let k = 0; k < 3; k++) { low[l * 3 + k] /= c; bright[l * 3 + k] /= c; }
  }
  const blurLow = defocus > 0.001 ? boxBlur(boxBlur(low, lw, lh, 2), lw, lh, 2) : null;
  const glow = boxBlur(boxBlur(bright, lw, lh, 3), lw, lh, 3);
  const sample = (buf, x, y, out) => {
    const gx = clamp((x + 0.5) / DS - 0.5, 0, lw - 1);
    const gy = clamp((y + 0.5) / DS - 0.5, 0, lh - 1);
    const x0 = Math.min(lw - 2, Math.floor(gx)); const y0 = Math.min(lh - 2, Math.floor(gy));
    const fx = gx - x0; const fy = gy - y0;
    for (let c = 0; c < 3; c++) {
      const a = buf[(y0 * lw + x0) * 3 + c] * (1 - fx) + buf[(y0 * lw + x0 + 1) * 3 + c] * fx;
      const b = buf[((y0 + 1) * lw + x0) * 3 + c] * (1 - fx) + buf[((y0 + 1) * lw + x0 + 1) * 3 + c] * fx;
      out[c] = a + (b - a) * fy;
    }
  };
  const rgba = new Uint8ClampedArray(W * H * 4);
  const tb = [0, 0, 0];
  const tg = [0, 0, 0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const o = y * W + x;
    let r = col[o * 3]; let g = col[o * 3 + 1]; let b = col[o * 3 + 2];
    if (blurLow) {
      const z = dep[o];
      const coc = clamp((defocus * 0.9 * Math.abs(z - focus)) / z, 0, 1);
      if (coc > 0.01) {
        sample(blurLow, x, y, tb);
        r += (tb[0] - r) * coc; g += (tb[1] - g) * coc; b += (tb[2] - b) * coc;
      }
    }
    sample(glow, x, y, tg);
    r += tg[0] * 0.45; g += tg[1] * 0.45; b += tg[2] * 0.45;
    rgba[o * 4] = SRGB_LUT[Math.min(4095, ((1 - Math.exp(-r * EXPOSURE)) * 4095) | 0)];
    rgba[o * 4 + 1] = SRGB_LUT[Math.min(4095, ((1 - Math.exp(-g * EXPOSURE)) * 4095) | 0)];
    rgba[o * 4 + 2] = SRGB_LUT[Math.min(4095, ((1 - Math.exp(-b * EXPOSURE)) * 4095) | 0)];
    rgba[o * 4 + 3] = 255;
  }
  return rgba;
}

// —— 文字与标签（Canvas2D，输出分辨率） ——
const ivory = (a) => `rgba(234,236,236,${a.toFixed(3)})`;

function textRun(g, x, y, parts) {
  let cx = x;
  for (const part of parts) {
    if (part.draw) {
      part.draw(g, cx, y);
      cx += part.width + (part.gap ?? 0);
      continue;
    }
    g.font = part.font;
    g.fillStyle = part.color;
    g.textAlign = 'left';
    g.textBaseline = 'alphabetic';
    g.fillText(part.text, cx, y);
    cx += g.measureText(part.text).width + (part.gap ?? 0);
  }
  return cx;
}

function runWidth(g, parts) {
  let w = 0;
  for (const part of parts) {
    if (part.draw) { w += part.width + (part.gap ?? 0); continue; }
    g.font = part.font;
    w += g.measureText(part.text).width + (part.gap ?? 0);
  }
  return w;
}

/** 图标：三根由矮到高的柱（高度层）。 */
const barsIcon = (color) => ({
  width: 18,
  gap: 12,
  draw(g, x, y) {
    g.fillStyle = color;
    [6, 10, 15].forEach((h, i) => g.fillRect(x + i * 6.5, y - h, 4, h));
  },
});
/** 图标：一点外加两圈（步行圈层）。 */
const ringsIcon = (color) => ({
  width: 20,
  gap: 12,
  draw(g, x, y) {
    g.strokeStyle = color;
    g.fillStyle = color;
    g.lineWidth = 1.3;
    g.beginPath(); g.arc(x + 9, y - 7, 2.2, 0, TAU); g.fill();
    for (const rr of [5.5, 9]) { g.beginPath(); g.arc(x + 9, y - 7, rr, 0, TAU); g.stroke(); }
  },
});
const swatch = (css, gap = 8) => ({
  width: 18,
  gap,
  draw(g, x, y) {
    g.fillStyle = css;
    g.fillRect(x, y - 9, 18, 7);
  },
});

/** 读数区左侧一层柔暗渐变，没有框，保证数字压在亮楼上时也读得清。 */
function drawScrim(g, W, H, alpha) {
  if (alpha <= 0.01) return;
  const grad = g.createLinearGradient(0, 0, W * 0.42, 0);
  grad.addColorStop(0, `rgba(4,5,8,${(0.62 * alpha).toFixed(3)})`);
  grad.addColorStop(0.55, `rgba(4,5,8,${(0.38 * alpha).toFixed(3)})`);
  grad.addColorStop(1, 'rgba(4,5,8,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, W * 0.42, H);
}

function drawIdentity(g, count, alpha) {
  if (alpha <= 0.01) return;
  g.save();
  g.globalAlpha = alpha;
  textRun(g, 56, 64, [
    { text: '北冥', font: F_BRUSH(30), color: ivory(0.9), gap: 12 },
    { text: '1:1000', font: F_LATIN(19, 400), color: ivory(0.78) },
  ]);
  textRun(g, 57, 90, [
    { text: '概念样片', font: F_SANS(14, 400), color: ivory(0.6), gap: 7 },
    { text: '·', font: F_LATIN(14, 400), color: ivory(0.6), gap: 7 },
    { text: formatInt(count), font: F_LATIN(15, 400), color: ivory(0.6) },
  ]);
  g.restore();
}

const RAMP_CSS = RAMP_RGB.map((c) => `rgb(${c.map((v) => SRGB_LUT[Math.min(4095, ((1 - Math.exp(-v * 1.6)) * 4095) | 0)]).join(',')})`);

function drawLevelReadout(g, st, town, alpha) {
  if (alpha <= 0.01) return;
  const x = 64;
  const y = 250;
  g.save();
  g.globalAlpha = alpha;
  textRun(g, x, y, [
    { text: '01', font: F_LATIN(17, 500), color: ivory(0.7), gap: 14 },
    barsIcon(ivory(0.7)),
  ]);
  textRun(g, x - 5, y + 112, [
    { text: formatInt(st.level.readingM), font: F_LATIN(108, 300), color: ivory(0.96), gap: 10 },
    { text: 'm', font: F_LATIN(32, 300), color: ivory(0.8) },
  ]);
  const bw = 240;
  const top = town.stats.tallestM;
  const grad = g.createLinearGradient(x, 0, x + bw, 0);
  RAMP_M.forEach((m, i) => grad.addColorStop(m / top, RAMP_CSS[i]));
  g.fillStyle = grad;
  g.fillRect(x, y + 138, bw, 7);
  // 读数位置：随水平线移动的小三角
  const k = clamp(st.level.readingM / top, 0, 1);
  g.fillStyle = ivory(0.95);
  g.beginPath();
  g.moveTo(x + bw * k, y + 134);
  g.lineTo(x + bw * k - 5, y + 127);
  g.lineTo(x + bw * k + 5, y + 127);
  g.closePath();
  g.fill();
  g.font = F_LATIN(13, 400);
  g.fillStyle = ivory(0.6);
  g.textAlign = 'center';
  for (const m of [0, 10, 20, 30]) g.fillText(String(m), x + (bw * m) / top, y + 164);
  g.restore();
}

function drawReachReadout(g, st, town, accentCss, alpha) {
  if (alpha <= 0.01) return;
  const x = 64;
  const y = 250;
  g.save();
  g.globalAlpha = alpha;
  textRun(g, x, y, [
    { text: '02', font: F_LATIN(17, 500), color: ivory(0.7), gap: 14 },
    ringsIcon(ivory(0.7)),
    { text: '距钟', font: F_SANS(21, 400), color: ivory(0.86), gap: 8 },
    { text: formatInt(st.reach.minutes), font: F_LATIN(23, 500), color: accentCss, gap: 6 },
    { text: '分钟', font: F_SANS(21, 400), color: ivory(0.86) },
  ]);
  textRun(g, x - 5, y + 112, [
    { text: formatInt(st.reach.pct), font: F_LATIN(108, 300), color: accentCss, gap: 6 },
    { text: '%', font: F_LATIN(44, 300), color: accentCss },
  ]);
  const lit = st.reach.popped;
  textRun(g, x, y + 150, [
    swatch(accentCss),
    { text: formatInt(lit), font: F_LATIN(17, 400), color: ivory(0.8), gap: 20 },
    swatch('rgba(70,78,96,1)'),
    { text: formatInt(town.stats.count - lit), font: F_LATIN(17, 400), color: ivory(0.6) },
  ]);
  g.restore();
}

/** 引线标签：锚点 → 发丝线 → 深色底板上的两行字；标签只放在读数区右侧。 */
function drawPin(g, anchor, lines, alpha, W, H, offset = [46, -118]) {
  if (alpha <= 0.01 || !anchor.visible) return;
  g.save();
  g.globalAlpha = alpha;
  const padX = 12;
  const padY = 10;
  const w1 = runWidth(g, lines[0].parts);
  const w2 = lines[1] ? runWidth(g, lines[1].parts) : 0;
  const bw = Math.max(w1, w2) + padX * 2;
  const bh = padY * 2 + lines[0].size + (lines[1] ? lines[1].size + 8 : 0);
  const tx = clamp(anchor.x + offset[0], 470, W - bw - 30);
  const ty = clamp(anchor.y + offset[1] - bh, 40, H - bh - 40);
  g.strokeStyle = ivory(0.82);
  g.lineWidth = 1.1;
  g.beginPath();
  g.moveTo(anchor.x, anchor.y);
  g.lineTo(tx, ty + bh);
  g.stroke();
  g.fillStyle = ivory(0.95);
  g.beginPath();
  g.arc(anchor.x, anchor.y, 2.6, 0, TAU);
  g.fill();
  g.fillStyle = 'rgba(8,10,14,0.72)';
  g.fillRect(tx, ty, bw, bh);
  g.fillStyle = ivory(0.85);
  g.fillRect(tx, ty, 2, bh);
  textRun(g, tx + padX, ty + padY + lines[0].size * 0.86, lines[0].parts);
  if (lines[1]) textRun(g, tx + padX, ty + padY + lines[0].size + 8 + lines[1].size * 0.86, lines[1].parts);
  g.restore();
}

function drawHeadTag(g, camv, st, town, alpha) {
  if (alpha <= 0.01) return;
  const farB = town.buildings[town.far];
  const [bx, bz] = town.bellXZ;
  const k = st.trace.prog;
  const a = camv.project([bx + (farB.cx - bx) * k, 0, bz + (farB.cz - bz) * k]);
  if (!a.visible) return;
  g.save();
  g.globalAlpha = alpha;
  const parts = [
    { text: formatInt(st.trace.lengthM), font: F_LATIN(19, 400), color: ivory(0.95), gap: 5 },
    { text: 'm', font: F_LATIN(15, 400), color: ivory(0.7) },
  ];
  const w = runWidth(g, parts) + 16;
  const x = a.x + 12;
  const y = a.y - 34;
  g.fillStyle = 'rgba(8,10,14,0.66)';
  g.fillRect(x, y, w, 26);
  textRun(g, x + 8, y + 19, parts);
  g.restore();
}

function drawTitle(g, H, accentCss, alpha) {
  if (alpha <= 0.01) return;
  const x = 62;
  const y = H - 112;
  g.save();
  g.globalAlpha = alpha;
  g.font = F_BRUSH(86);
  g.fillStyle = ivory(0.95);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillText('北冥', x - 4, y + (1 - alpha) * 10);
  g.fillStyle = accentCss;
  g.fillRect(x, y + 18, 150 * alpha, 2);
  textRun(g, x, y + 48, [
    { text: '1:1000', font: F_LATIN(16, 400), color: ivory(0.66), gap: 8 },
    { text: '·', font: F_LATIN(16, 400), color: ivory(0.66), gap: 8 },
    { text: '概念样片', font: F_SANS(15, 400), color: ivory(0.66) },
  ]);
  g.restore();
}

function drawOverlay(g, st, W, H) {
  const p = st.params;
  const { town } = sceneFor(p.reachMinutes);
  const camv = makeCamera(st.cam, W, H);
  const acc = parseHexColor(p.accentColor, [255, 176, 78]);
  const accentCss = `rgb(${acc.join(',')})`;
  drawScrim(g, W, H, Math.max(st.ui.r1, st.ui.r2, st.ui.title));
  drawIdentity(g, town.stats.count, st.ui.id * (1 - st.ui.title));
  drawLevelReadout(g, st, town, st.ui.r1);
  drawReachReadout(g, st, town, accentCss, st.ui.r2);
  const bellB = town.buildings[town.bell];
  drawPin(g, camv.project(bellB.roof), [
    { size: 26, parts: [{ text: '钟', font: F_SANS(26, 500), color: ivory(0.96) }] },
    { size: 19, parts: [
      { text: formatInt(town.stats.bellM), font: F_LATIN(20, 400), color: ivory(0.8), gap: 5 },
      { text: 'm', font: F_LATIN(16, 400), color: ivory(0.66) },
    ] },
  ], st.ui.pinBell, W, H);
  drawHeadTag(g, camv, st, town, st.ui.headTag);
  const farB = town.buildings[town.far];
  drawPin(g, camv.project(farB.roof), [
    { size: 26, parts: [
      { text: formatInt(town.stats.farMin), font: F_LATIN(27, 500), color: ivory(0.96), gap: 6 },
      { text: '分钟', font: F_SANS(22, 400), color: ivory(0.9) },
    ] },
    { size: 19, parts: [
      { text: formatInt(town.stats.farM), font: F_LATIN(20, 400), color: ivory(0.8), gap: 5 },
      { text: 'm', font: F_LATIN(16, 400), color: ivory(0.66) },
    ] },
  ], st.ui.pinFar, W, H, [-30, -96]);
  drawTitle(g, H, accentCss, st.ui.title);
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      applyPostToCanvas: true,
      /** 后期：很轻的随帧颗粒与暗角，略偏冷。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return applyPaperGrainVignette(rgba, [w, h], {
          grain: resolved.grain,
          fiber: 0,
          vignette: 0.3,
          warmth: -0.012,
          seed: 4127,
          frame: Math.round(frame),
          lockToPaper: false,
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const { rgba } = renderModelRgba(st, W, H);
        const img = ctx2d.createImageData(W, H);
        img.data.set(rgba);
        ctx2d.putImageData(img, 0, 0);
        drawOverlay(ctx2d, st, W, H);
      },
    },
    dispose() {},
  };
}

