// 来源：本文件参考 肖雄 sy-style-100 固定快照里 12-synthwave 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/12-synthwave/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 落日地平线：天空与落日（纯 JS 逐像素）+ 网格海面、线框山脊、航标与鲲（Canvas2D，按深度由远及近）
// + 镀铬片名与霓虹副题 + 霓虹辉光与录像带机芯（纯 JS 逐像素）+ 点阵屏显。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective, vec3 } from '../../_style-lib/math3d.mjs';
import { TAU, clamp, fbm2d, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d, hash3d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import { MARKS, RIPPLE_SPEED, TITLE, WORLD, evaluate } from './evaluate.mjs';

// ---------------------------------------------------------------- 色彩职责（0..1）
/** 天空按仰角（弧度）取色：地平线珊瑚粉 → 品红 → 紫 → 深靛。 */
export const SKY_RAMP = Object.freeze([
  [0.0, [1.0, 0.46, 0.42]],
  [0.03, [1.0, 0.27, 0.5]],
  [0.1, [0.64, 0.1, 0.5]],
  [0.22, [0.29, 0.05, 0.39]],
  [0.42, [0.09, 0.02, 0.19]],
  [0.75, [0.03, 0.01, 0.09]],
]);
const SUN_CROWN = [1.0, 0.94, 0.4];
const SUN_WAIST = [1.0, 0.55, 0.22];
const SUN_FOOT = [0.98, 0.15, 0.5];
const HALO = [1.0, 0.26, 0.56];
const HAZE = [1.0, 0.4, 0.6];
const SEA_SHEEN = [0.36, 0.08, 0.32];
const SEA_DEEP = [0.03, 0.006, 0.07];
const GROUND_NEAR = [0.028, 0.006, 0.058];
const GROUND_FAR = [0.24, 0.06, 0.27];
const KUN_BODY = [0.06, 0.012, 0.1];

const RIDGE_REACH = 124;
const RIDGE_SEED = 517;

function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function css(c, a = 1) {
  const r = Math.round(clamp(c[0], 0, 1) * 255);
  const g = Math.round(clamp(c[1], 0, 1) * 255);
  const b = Math.round(clamp(c[2], 0, 1) * 255);
  return a >= 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${clamp(a, 0, 1).toFixed(3)})`;
}
function unitColor(hex, fallback) {
  return parseHexColor(hex, fallback).map((v) => v / 255);
}
/** 距离雾：0 近处原色，越远越向地平线的粉色雾气靠拢。 */
export function fogMix(depth) {
  return 1 - Math.exp(-depth / 60);
}

// ---------------------------------------------------------------- 机位
/** 由求值出的机位得到相机基、视投影矩阵与投影函数；逐像素层与矢量层共用这一套。 */
export function cameraRig(st, w, h) {
  const c = st.camera;
  const pitch = Math.atan(c.drop / c.focal);
  const cp = Math.cos(pitch);
  const fwd = [Math.sin(c.yaw) * cp, Math.sin(pitch), -Math.cos(c.yaw) * cp];
  const side = vec3.norm(vec3.cross(fwd, [0, 1, 0]));
  const up0 = vec3.cross(side, fwd);
  const tilted = vec3.add(vec3.scale(up0, Math.cos(c.roll)), vec3.scale(side, Math.sin(c.roll)));
  const eye = [c.x, c.y, c.z];
  const view = mat4.lookAt(eye, vec3.add(eye, fwd), tilted);
  const fovDeg = (2 * Math.atan(1 / c.focal) * 180) / Math.PI;
  const aspect = w / h;
  const vp = mat4.mul(mat4.perspective(fovDeg, aspect, 0.2, 800), view);
  const back = vec3.negate(fwd);
  const right = vec3.norm(vec3.cross(tilted, back));
  const up = vec3.cross(back, right);
  const project = (x, y, z) => projectPerspective([x, y, z], vp, w, h);
  return { eye, fwd, right, up, focal: c.focal, aspect, vp, w, h, project };
}

// ---------------------------------------------------------------- 地形与水面
/** 两侧山脊高度：海峡里恒为 0，出了海峡逐渐隆起成连绵的峰。 */
export function ridgeHeight(x, z) {
  const ax = Math.abs(x);
  const rise = smoothstep(WORLD.strait, WORLD.strait + 9, ax);
  if (rise <= 0) return 0;
  const n = fbm2d(x * 0.045 + 31.7, z * 0.05, { octaves: 3, seed: RIDGE_SEED });
  return rise * (19 * n ** 1.6 + 0.07 * (ax - WORLD.strait));
}

/** 海面起伏：只有鲲破水与落水激起的环形涟漪，波前按 RIPPLE_SPEED 外扩并衰减。 */
export function swellHeight(x, z, st) {
  if (Math.abs(x) > WORLD.strait) return 0;
  let hgt = 0;
  for (const r of st.ripples) {
    const tau = st.t - r.t0;
    if (tau <= 0) continue;
    const front = RIPPLE_SPEED * tau;
    const d = Math.hypot(x - r.x, z - r.z) - front;
    if (d > 14 || d < -24) continue;
    hgt += r.amp * Math.exp(-tau / 2.2) * Math.exp(-((d / 4.5) ** 2)) * Math.cos(d * 1.1);
  }
  return hgt;
}

// ---------------------------------------------------------------- 天空、落日、海面底色（逐像素）
function rampAt(ramp, v, out) {
  if (v <= ramp[0][0]) {
    out[0] = ramp[0][1][0]; out[1] = ramp[0][1][1]; out[2] = ramp[0][1][2];
    return;
  }
  for (let i = 1; i < ramp.length; i++) {
    if (v <= ramp[i][0]) {
      const [a, ca] = ramp[i - 1];
      const [b, cb] = ramp[i];
      const k = (v - a) / (b - a);
      out[0] = ca[0] + (cb[0] - ca[0]) * k;
      out[1] = ca[1] + (cb[1] - ca[1]) * k;
      out[2] = ca[2] + (cb[2] - ca[2]) * k;
      return;
    }
  }
  const last = ramp[ramp.length - 1][1];
  out[0] = last[0]; out[1] = last[1]; out[2] = last[2];
}

/**
 * 日轮覆盖率（0..1）：s 是日心往下的归一化位置（-1 顶，+1 底）。
 * 横切只在下半轮：切口从中线一丝细缝起，越往下越宽，并随 drift 缓慢下滑。
 * pixS 是一个像素在 s 上的跨度，用来抗锯齿。
 */
export function sunCover(dist, s, sun, pixS) {
  const edge = clamp((1 - dist) / pixS + 0.5, 0, 1);
  if (edge <= 0 || s < -0.04) return edge;
  const gap = 0.05 + 0.52 * smoothstep(-0.04, 1, s);
  const q = s * sun.bands - sun.drift;
  const fq = q - Math.floor(q);
  const inGap = fq < gap ? Math.min(fq, gap - fq) : -Math.min(fq - gap, 1 - fq);
  const cut = clamp(inGap / (pixS * sun.bands) + 0.5, 0, 1);
  return edge * (1 - cut);
}

const SCRATCH = [0, 0, 0];

/** 整幅背景：天空、星、落日与光晕、海面底色与日轮倒影。纯函数，返回 w×h 的 8 位 RGBA。 */
export function paintBackdrop(st, w, h, out = new Uint8ClampedArray(w * h * 4)) {
  const rig = cameraRig(st, w, h);
  const { fwd, right, up, eye } = rig;
  const ax = rig.aspect / rig.focal;
  const ay = 1 / rig.focal;
  const sun = st.sun;
  const R = sun.radius;
  const pa = 2 / (h * rig.focal); // 一个像素对应的角度（弧度，近似）
  const t = st.t;
  const sky = SCRATCH;
  for (let y = 0; y < h; y++) {
    const ny = 1 - (2 * (y + 0.5)) / h;
    for (let x = 0; x < w; x++) {
      const nx = (2 * (x + 0.5)) / w - 1;
      const dx = fwd[0] + right[0] * nx * ax + up[0] * ny * ay;
      const dy = fwd[1] + right[1] * nx * ax + up[1] * ny * ay;
      const dz = fwd[2] + right[2] * nx * ax + up[2] * ny * ay;
      const flat = Math.hypot(dx, dz);
      const elev = Math.atan2(dy, flat);
      const azim = Math.atan2(dx, -dz);
      let r;
      let g;
      let b;
      if (elev >= 0) {
        rampAt(SKY_RAMP, elev, sky);
        r = sky[0]; g = sky[1]; b = sky[2];
        const du = azim;
        const dv = elev - sun.elev;
        const dist = Math.hypot(du, dv) / R;
        // 光晕：宽的一层加贴边的一层
        const out1 = Math.max(0, dist - 1) * R;
        const halo = 0.42 * Math.exp(-out1 / 0.11) + 0.3 * Math.exp(-out1 / 0.025);
        r += HALO[0] * halo; g += HALO[1] * halo; b += HALO[2] * halo;
        // 星：只在高处，离日轮远
        if (elev > 0.07) {
          const cs = 0.0055;
          const ci = Math.floor(azim / cs);
          const cj = Math.floor(elev / cs);
          const hv = hash2d(ci, cj, 4049);
          if (hv > 0.986) {
            const sx = (ci + 0.2 + 0.6 * hash2d(ci, cj, 77)) * cs;
            const sy = (cj + 0.2 + 0.6 * hash2d(ci, cj, 78)) * cs;
            const dd = Math.hypot(azim - sx, elev - sy) / (pa * 1.15);
            if (dd < 1) {
              const tw = 0.5 + 0.5 * Math.sin(t * 2.7 + hv * 977);
              const k = (1 - dd) * tw * smoothstep(0.07, 0.2, elev) * smoothstep(1.4, 2.4, dist);
              r += 0.95 * k; g += 0.9 * k; b += 1.0 * k;
            }
          }
        }
        if (dist < 1.02) {
          const s = -dv / R;
          const cover = sunCover(dist, s, sun, pa / R);
          if (cover > 0) {
            const c = s < 0 ? mix3(SUN_CROWN, SUN_WAIST, s + 1) : mix3(SUN_WAIST, SUN_FOOT, s);
            r += (c[0] * 1.12 - r) * cover;
            g += (c[1] * 1.12 - g) * cover;
            b += (c[2] * 1.12 - b) * cover;
          }
        }
      } else {
        const dep = -elev;
        const k = smoothstep(0, 0.09, dep);
        r = lerp(SEA_SHEEN[0], SEA_DEEP[0], k);
        g = lerp(SEA_SHEEN[1], SEA_DEEP[1], k);
        b = lerp(SEA_SHEEN[2], SEA_DEEP[2], k);
        const rim = 0.55 * Math.exp(-dep / 0.006);
        r += HAZE[0] * rim; g += HAZE[1] * rim; b += HAZE[2] * rim;
        // 日轮倒影：正下方一列随水面流动的碎横条
        const col = 1 - smoothstep(0.45 * R, 0.95 * R, Math.abs(azim));
        if (col > 0) {
          const run = eye[1] / Math.tan(dep);
          const wx = eye[0] + (dx / flat) * run;
          const wz = eye[2] + (dz / flat) * run;
          const bar = 1 - smoothstep(0.28, 0.42, Math.abs(((wz * 0.42) % 1 + 1) % 1 - 0.5));
          const broken = smoothstep(0.35, 0.6, hash2d(Math.floor(wx * 0.8), Math.floor(wz * 0.42), 811));
          const amt = col * bar * broken * 0.75 * Math.exp(-dep / 0.11);
          const c = mix3(SUN_WAIST, SUN_FOOT, clamp(dep / 0.12, 0, 1));
          r += c[0] * amt; g += c[1] * amt; b += c[2] * amt;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = clamp(r, 0, 1) * 255;
      out[o + 1] = clamp(g, 0, 1) * 255;
      out[o + 2] = clamp(b, 0, 1) * 255;
      out[o + 3] = 255;
    }
  }
  return out;
}

// ---------------------------------------------------------------- 矢量层：按深度排好的物件清单（纯函数）
/** 航标：海峡两侧交替立着，每 15 单位一根。 */
function beaconAt(i) {
  return { x: (i % 2 ? 1 : -1) * (WORLD.strait - 1.5), z: -8 - i * 15, hue: i % 2 };
}

function sprayDrops(rig, base, tau, count, seed, lift) {
  const segs = [];
  for (let i = 0; i < count; i++) {
    const a = hash1d(i, seed) * TAU;
    const sp = 1.2 + 4.5 * hash1d(i, seed + 1);
    const vy = lift * (0.45 + 0.55 * hash1d(i, seed + 2));
    const at = (tt) => [base[0] + Math.cos(a) * sp * tt, vy * tt - 4.9 * tt * tt, base[2] + Math.sin(a) * sp * tt];
    const p1 = at(tau);
    if (p1[1] <= 0) continue;
    const p0 = at(Math.max(0, tau - 0.05));
    const s1 = rig.project(p1[0], p1[1], p1[2]);
    const s0 = rig.project(p0[0], p0[1], p0[2]);
    if (s1.w <= 0.5 || s0.w <= 0.5) continue;
    segs.push([s0.x, s0.y, s1.x, s1.y]);
  }
  return segs;
}

/**
 * 由远及近排好的物件：山脊条带（每两行网格一条、左右各一）、航标、鲲、水花。
 * 画家算法：先画远的，近的条带填充自然盖住身后的线。
 */
export function stageList(st, rig) {
  const { cell, strait, farDepth, nearDepth } = WORLD;
  const eyeZ = rig.eye[2];
  const items = [];
  const rows = [];
  for (let z = cell * Math.floor((eyeZ - nearDepth) / cell); eyeZ - z <= farDepth + cell; z -= cell) rows.push(z);
  const heights = new Map();
  const rowHeights = (z, side) => {
    const key = z * 2 + side;
    let hs = heights.get(key);
    if (!hs) {
      hs = [];
      for (let a = strait; a <= RIDGE_REACH; a += cell) hs.push(ridgeHeight(side * a, z));
      heights.set(key, hs);
    }
    return hs;
  };
  for (let k = 0; k + 1 < rows.length; k++) {
    const zn = rows[k];
    const zf = rows[k + 1];
    const farD = eyeZ - zf;
    const reach = Math.min(RIDGE_REACH, cell * Math.ceil(((farD * rig.aspect) / rig.focal * 1.3 + 12) / cell));
    for (const side of [-1, 1]) {
      const hf = rowHeights(zf, side);
      const hn = rowHeights(zn, side);
      const far = [];
      const near = [];
      let ok = true;
      for (let i = 0, a = strait; a <= reach; a += cell, i++) {
        const pf = rig.project(side * a, hf[i], zf);
        const pn = rig.project(side * a, hn[i], zn);
        if (pf.w <= 0.2 || pn.w <= 0.2) { ok = false; break; }
        far.push(pf.x, pf.y);
        near.push(pn.x, pn.y);
      }
      if (!ok) continue;
      const foot = rig.project(side * (strait + 14), 0, zf);
      const crest = rig.project(side * (strait + 14), 11, zf);
      items.push({ kind: 'ridge', depth: eyeZ - zn, farDepth: farD, side, far, near, foot, crest });
    }
  }

  const first = Math.max(0, Math.floor((-eyeZ - 8) / 15) - 2);
  for (let i = first; i < first + 12; i++) {
    const bc = beaconAt(i);
    const depth = eyeZ - bc.z;
    if (depth < 0.9 || depth > 135) continue;
    items.push({
      kind: 'beacon',
      depth,
      hue: bc.hue,
      lit: i,
      foot: rig.project(bc.x, 0, bc.z),
      head: rig.project(bc.x, 3.6, bc.z),
      echo: rig.project(bc.x, -4.2, bc.z),
      px: (rig.focal * rig.h * 0.5) / depth,
    });
  }

  const kun = st.kun;
  if (kun.airborne) {
    const c = rig.project(kun.x, kun.y, kun.z);
    const dn = vec3.norm(kun.dir);
    const a = rig.project(kun.x - dn[0], kun.y - dn[1], kun.z - dn[2]);
    const b = rig.project(kun.x + dn[0], kun.y + dn[1], kun.z + dn[2]);
    const depth = eyeZ - kun.z;
    items.push({
      kind: 'kun',
      depth,
      center: c,
      angle: Math.atan2(b.y - a.y, b.x - a.x),
      span: (16 * rig.focal * rig.h * 0.5) / depth,
      shoreA: rig.project(kun.x - 400, 0, kun.z),
      shoreB: rig.project(kun.x + 400, 0, kun.z),
      flap: Math.sin(st.t * 5.2),
    });
  }
  const bursts = [
    { at: MARKS.breach, base: kun.entry, n: 50, lift: 11, life: 1.5, seed: 211, column: 6, girth: 3 },
    { at: MARKS.plunge, base: kun.exit, n: 110, lift: 16, life: 2.0, seed: 977, column: 11, girth: 5 },
  ];
  for (const bu of bursts) {
    const tau = st.t - bu.at;
    if (tau <= 0 || tau > bu.life) continue;
    items.push({
      kind: 'spray',
      depth: eyeZ - bu.base[2] - 0.5,
      fade: 1 - tau / bu.life,
      segs: sprayDrops(rig, bu.base, tau, bu.n, bu.seed, bu.lift),
      // 水柱：先冲高再塌回水面
      foot: rig.project(bu.base[0], 0, bu.base[2]),
      top: rig.project(bu.base[0], bu.column * Math.sin(Math.PI * Math.min(1, tau / 1.3)), bu.base[2]),
      halfWidth: (bu.girth * (0.6 + 0.6 * Math.min(1, tau)) * rig.focal * rig.h * 0.5) / (eyeZ - bu.base[2]),
    });
  }
  items.sort((p, q) => q.depth - p.depth);
  return items;
}

/** 海面网格线：横线（每格一行）与纵线（每格一列），按深度分四档线宽。纯函数。 */
const WIDTH_TIERS = Object.freeze([[10, 2.4], [26, 1.7], [60, 1.2], [Infinity, 0.85]]);
function tierOf(depth) {
  for (let i = 0; i < WIDTH_TIERS.length; i++) if (depth < WIDTH_TIERS[i][0]) return i;
  return WIDTH_TIERS.length - 1;
}
export function seaGrid(st, rig) {
  const { cell, strait, farDepth, nearDepth } = WORLD;
  const eyeZ = rig.eye[2];
  const tiers = WIDTH_TIERS.map(() => []);
  for (let z = cell * Math.floor((eyeZ - nearDepth) / cell); eyeZ - z <= farDepth; z -= cell) {
    const line = [];
    for (let x = -strait; x <= strait; x += 1) {
      const p = rig.project(x, swellHeight(x, z, st), z);
      line.push(p.x, p.y);
    }
    tiers[tierOf(eyeZ - z)].push(line);
  }
  for (let x = -strait; x <= strait; x += cell) {
    let cur = null;
    let curTier = -1;
    for (let z = eyeZ - nearDepth; eyeZ - z <= farDepth; z -= 1) {
      const p = rig.project(x, swellHeight(x, z, st), z);
      const tr = tierOf(eyeZ - z);
      if (tr !== curTier) {
        const keep = cur && cur.length >= 2 ? [cur[cur.length - 2], cur[cur.length - 1]] : [];
        cur = keep;
        tiers[tr].push(cur);
        curTier = tr;
      }
      cur.push(p.x, p.y);
    }
  }
  return tiers.map((lines, i) => ({ width: WIDTH_TIERS[i][1], lines }));
}

// ---------------------------------------------------------------- Canvas2D 绘制
function polyline(g, pts) {
  if (pts.length < 4) return;
  g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
}

/** 沿“深度 → 屏幕”方向铺一条带雾的渐变：近处原色，远处融进粉雾并淡出。 */
function fogGradient(g, rig, rgb) {
  const ex = rig.eye[0];
  const ez = rig.eye[2];
  const pNear = rig.project(ex, 0, ez - 3);
  const pFar = rig.project(ex, 0, ez - 600);
  const gr = g.createLinearGradient(pNear.x, pNear.y, pFar.x, pFar.y);
  const span = Math.hypot(pFar.x - pNear.x, pFar.y - pNear.y) || 1;
  for (const d of [3, 6, 12, 24, 45, 80, 115, 150]) {
    const p = rig.project(ex, 0, ez - d);
    const pos = clamp(Math.hypot(p.x - pNear.x, p.y - pNear.y) / span, 0, 1);
    gr.addColorStop(pos, css(mix3(rgb, HAZE, fogMix(d) * 0.85), 1 - smoothstep(105, 150, d)));
  }
  gr.addColorStop(1, css(HAZE, 0));
  return gr;
}

function drawSea(g, st, rig, k, grid) {
  const tiers = seaGrid(st, rig);
  const coreTint = mix3(grid, [1, 1, 1], 0.28);
  const halo = fogGradient(g, rig, grid);
  const core = fogGradient(g, rig, coreTint);
  g.lineCap = 'round';
  g.lineJoin = 'round';
  for (const tier of tiers) {
    g.beginPath();
    for (const ln of tier.lines) polyline(g, ln);
    g.globalAlpha = 0.2;
    g.strokeStyle = halo;
    g.lineWidth = tier.width * 3.4 * k;
    g.stroke();
    g.globalAlpha = 1;
    g.strokeStyle = core;
    g.lineWidth = tier.width * k;
    g.stroke();
  }
}

function drawRidge(g, it, k, grid, peak) {
  const fog = fogMix(it.farDepth);
  const fade = 1 - smoothstep(110, 150, it.farDepth);
  g.beginPath();
  polyline(g, it.far);
  for (let i = it.near.length - 2; i >= 0; i -= 2) g.lineTo(it.near[i], it.near[i + 1]);
  g.closePath();
  g.globalAlpha = 1;
  g.fillStyle = css(mix3(GROUND_NEAR, GROUND_FAR, fog * 0.7));
  g.fill();
  const gr = g.createLinearGradient(it.foot.x, it.foot.y, it.crest.x, it.crest.y);
  gr.addColorStop(0, css(mix3(grid, HAZE, fog * 0.85)));
  gr.addColorStop(0.5, css(mix3(mix3(grid, peak, 0.5), HAZE, fog * 0.8)));
  gr.addColorStop(1, css(mix3(peak, HAZE, fog * 0.55)));
  g.beginPath();
  polyline(g, it.far);
  for (let i = 0; i < it.far.length; i += 2) {
    g.moveTo(it.far[i], it.far[i + 1]);
    g.lineTo(it.near[i], it.near[i + 1]);
  }
  g.strokeStyle = gr;
  g.globalAlpha = fade;
  g.lineWidth = clamp(0.8 + 14 / it.farDepth, 0.8, 2.4) * k;
  g.stroke();
  g.globalAlpha = 1;
}

function drawBeacon(g, it, st, grid, peak) {
  const lampRgb = it.hue ? peak : grid;
  const pulse = (it.lit + st.beatIndex) % 2 === 0 ? 0.35 + 0.65 * Math.exp(-st.beatPhase * 4.5) : 0.4;
  const fog = fogMix(it.depth);
  const wPole = Math.max(1, 0.22 * it.px);
  // 倒影：灯色竖条落在水里
  const refl = g.createLinearGradient(it.foot.x, it.foot.y, it.echo.x, it.echo.y);
  refl.addColorStop(0, css(lampRgb, 0.45 * pulse * (1 - fog)));
  refl.addColorStop(1, css(lampRgb, 0));
  g.strokeStyle = refl;
  g.lineWidth = Math.max(1, 0.35 * it.px);
  g.beginPath();
  g.moveTo(it.foot.x, it.foot.y);
  g.lineTo(it.echo.x, it.echo.y);
  g.stroke();
  // 杆身剪影
  g.strokeStyle = css(mix3(KUN_BODY, GROUND_FAR, fog * 0.6));
  g.lineWidth = wPole;
  g.lineCap = 'butt';
  g.beginPath();
  g.moveTo(it.foot.x, it.foot.y);
  g.lineTo(it.head.x, it.head.y);
  g.stroke();
  // 横档
  const bar = 0.45 * it.px;
  g.beginPath();
  g.moveTo(it.head.x - bar, it.head.y + 0.1 * it.px);
  g.lineTo(it.head.x + bar, it.head.y + 0.1 * it.px);
  g.lineWidth = Math.max(1, 0.12 * it.px);
  g.stroke();
  // 灯：小而亮的芯，外面一圈不大的光
  const rad = Math.max(1.5, 0.14 * it.px) * (0.8 + 0.4 * pulse);
  const lamp = g.createRadialGradient(it.head.x, it.head.y, 0, it.head.x, it.head.y, rad * 3.2);
  lamp.addColorStop(0, css(mix3(lampRgb, [1, 1, 1], 0.7), pulse));
  lamp.addColorStop(0.3, css(lampRgb, 0.75 * pulse));
  lamp.addColorStop(1, css(lampRgb, 0));
  g.fillStyle = lamp;
  g.beginPath();
  g.arc(it.head.x, it.head.y, rad * 3.2, 0, TAU);
  g.fill();
}

/** 鲲的侧身剪影（体长 1，头朝 +x，背朝 +y），胸鳍长如翼。 */
function traceKunBody(g) {
  g.beginPath();
  g.moveTo(0.5, 0.02);
  g.bezierCurveTo(0.49, 0.09, 0.42, 0.125, 0.33, 0.13);
  g.bezierCurveTo(0.18, 0.14, 0.02, 0.12, -0.14, 0.08);
  g.bezierCurveTo(-0.26, 0.05, -0.34, 0.03, -0.4, 0.02);
  g.bezierCurveTo(-0.45, 0.06, -0.49, 0.11, -0.56, 0.16);
  g.bezierCurveTo(-0.52, 0.08, -0.5, 0.03, -0.47, 0.0);
  g.bezierCurveTo(-0.5, -0.03, -0.52, -0.08, -0.56, -0.15);
  g.bezierCurveTo(-0.49, -0.1, -0.45, -0.05, -0.4, -0.02);
  g.bezierCurveTo(-0.28, -0.05, -0.1, -0.1, 0.1, -0.115);
  g.bezierCurveTo(0.28, -0.125, 0.42, -0.1, 0.48, -0.05);
  g.bezierCurveTo(0.505, -0.02, 0.505, 0.0, 0.5, 0.02);
  g.closePath();
}
function traceKunFin(g, flap) {
  g.beginPath();
  g.moveTo(0.2, -0.07);
  g.bezierCurveTo(0.1, -0.16 - 0.05 * flap, -0.04, -0.26 - 0.08 * flap, -0.17, -0.31 - 0.1 * flap);
  g.bezierCurveTo(-0.08, -0.22, 0.02, -0.13, 0.06, -0.09);
  g.closePath();
}

function drawKun(g, it, k, peak) {
  const { center, span } = it;
  g.save();
  // 只画水面以上：剪到这一深度水线的上方
  const ux = it.shoreB.x - it.shoreA.x;
  const uy = it.shoreB.y - it.shoreA.y;
  const ul = Math.hypot(ux, uy) || 1;
  const nx = uy / ul;
  const ny = -ux / ul; // 指向画面上方的法线
  const big = 1e4;
  g.beginPath();
  g.moveTo(it.shoreA.x, it.shoreA.y);
  g.lineTo(it.shoreB.x, it.shoreB.y);
  g.lineTo(it.shoreB.x + nx * big, it.shoreB.y + ny * big);
  g.lineTo(it.shoreA.x + nx * big, it.shoreA.y + ny * big);
  g.closePath();
  g.clip();
  g.translate(center.x, center.y);
  g.rotate(it.angle);
  const flip = Math.cos(it.angle) < 0 ? 1 : -1;
  g.scale(span, span * flip);
  const rim = (3.2 * k) / span;
  traceKunFin(g, it.flap);
  g.fillStyle = css(KUN_BODY);
  g.fill();
  g.lineWidth = rim;
  g.strokeStyle = css(SUN_WAIST, 0.9);
  g.stroke();
  traceKunBody(g);
  g.fill();
  g.lineWidth = rim * 1.2;
  g.strokeStyle = css(mix3(SUN_FOOT, [1, 0.9, 0.6], 0.45));
  g.stroke();
  // 眼：唯一一点冷色
  g.fillStyle = css(peak);
  g.beginPath();
  g.arc(0.37, 0.025, 0.011, 0, TAU);
  g.fill();
  g.restore();
}

function drawSpray(g, it, k, grid) {
  const foam = mix3(grid, [1, 1, 1], 0.72);
  const hw = it.halfWidth;
  if (it.foot.y - it.top.y > 1) {
    const col = g.createLinearGradient(it.foot.x, it.foot.y, it.top.x, it.top.y);
    col.addColorStop(0, css(foam, Math.min(1, 1.2 * it.fade)));
    col.addColorStop(0.7, css(foam, 0.55 * it.fade));
    col.addColorStop(1, css(foam, 0));
    g.fillStyle = col;
    g.beginPath();
    g.moveTo(it.foot.x - hw, it.foot.y);
    g.quadraticCurveTo(it.foot.x - hw * 0.25, (it.foot.y + it.top.y) / 2, it.top.x, it.top.y);
    g.quadraticCurveTo(it.foot.x + hw * 0.25, (it.foot.y + it.top.y) / 2, it.foot.x + hw, it.foot.y);
    g.closePath();
    g.fill();
  }
  if (!it.segs.length) return;
  g.beginPath();
  for (const [x0, y0, x1, y1] of it.segs) {
    g.moveTo(x0, y0);
    g.lineTo(x1 + 0.01, y1);
  }
  g.lineCap = 'round';
  g.strokeStyle = css(foam, 0.95 * it.fade);
  g.lineWidth = 2.6 * k;
  g.stroke();
}

// ---------------------------------------------------------------- 片名与副题
const CHROME_STOPS = Object.freeze([
  [0, [0.03, 0.06, 0.36]],
  [0.3, [0.2, 0.55, 1.0]],
  [0.46, [0.78, 0.92, 1.0]],
  [0.495, [0.97, 0.99, 1.0]],
  [0.505, [0.22, 0.07, 0.22]],
  [0.6, [0.62, 0.18, 0.4]],
  [0.8, [1.0, 0.66, 0.34]],
  [1, [1.0, 0.95, 0.78]],
]);
const EXTRUDE_NEAR = [0.36, 0.06, 0.42];
const EXTRUDE_FAR = [0.1, 0.01, 0.16];

function paintMarquee(layer, st, w, h, grid, peak) {
  const g = layer.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  const ti = st.title;
  const k = h / 720;
  const size = Math.round(206 * k);
  g.save();
  g.translate(w * 0.5, h * 0.31);
  g.scale(ti.scale, ti.scale);
  g.transform(1, 0, -0.16, 1, 0, 0);
  g.font = `400 ${size}px "MaShanZheng"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (let i = 11; i >= 1; i--) {
    g.fillStyle = css(mix3(EXTRUDE_NEAR, EXTRUDE_FAR, i / 11));
    g.fillText(TITLE.main, i * 0.85 * k, i * 1.2 * k);
  }
  g.lineJoin = 'round';
  g.lineWidth = size * 0.07;
  g.strokeStyle = css(grid);
  g.strokeText(TITLE.main, 0, 0);
  const cg = g.createLinearGradient(0, -size * 0.42, 0, size * 0.42);
  for (const [p, c] of CHROME_STOPS) cg.addColorStop(p, css(c));
  g.fillStyle = cg;
  g.fillText(TITLE.main, 0, 0);
  g.lineWidth = size * 0.014;
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.strokeText(TITLE.main, 0, 0);
  if (ti.sheen >= 0) {
    g.globalCompositeOperation = 'source-atop';
    const x = lerp(-size * 1.6, size * 1.6, ti.sheen);
    const sg = g.createLinearGradient(x - size * 0.25, -size, x + size * 0.25, size);
    sg.addColorStop(0, 'rgba(255,255,255,0)');
    sg.addColorStop(0.5, 'rgba(255,255,255,0.85)');
    sg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = sg;
    g.fillRect(-size * 2, -size, size * 4, size * 2);
    g.globalCompositeOperation = 'source-over';
  }
  g.restore();
  if (ti.neon > 0) {
    g.save();
    g.translate(w * 0.5 + 172 * k, h * 0.31 + 112 * k);
    g.rotate(-0.07);
    g.font = `500 ${Math.round(44 * k)}px "NotoSansSC"`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    if ('letterSpacing' in g) g.letterSpacing = `${Math.round(10 * k)}px`;
    g.shadowColor = css(peak);
    g.shadowBlur = 22 * k;
    g.lineWidth = 5 * k;
    g.strokeStyle = css(peak);
    g.strokeText(TITLE.sub, 0, 0);
    g.shadowBlur = 6 * k;
    g.lineWidth = 1.8 * k;
    g.strokeStyle = css(mix3(peak, [1, 1, 1], 0.75));
    g.strokeText(TITLE.sub, 0, 0);
    g.restore();
  }
  if (ti.glint > 0) {
    const gx = w * 0.5 + 205 * k;
    const gy = h * 0.31 - 78 * k;
    const r = 46 * k * ti.glint;
    g.save();
    g.translate(gx, gy);
    g.fillStyle = '#ffffff';
    g.shadowColor = '#ffffff';
    g.shadowBlur = 16 * k;
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      const rr = i % 2 ? r * 0.11 : r;
      g.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    g.closePath();
    g.fill();
    g.restore();
  }
}

// ---------------------------------------------------------------- 霓虹辉光 + 录像带机芯（纯 JS）
/** 取亮部、四分之一分辨率模糊、加回：线、日轮、片名都带出柔边光晕。 */
function addGlow(lin, w, h, thr, gain) {
  const ds = Math.max(1, Math.round(w / 320));
  const gw = Math.ceil(w / ds);
  const gh = Math.ceil(h / ds);
  const small = new Float32Array(gw * gh * 3);
  const cnt = new Float32Array(gw * gh);
  for (let y = 0; y < h; y++) {
    const sy = (y / ds) | 0;
    for (let x = 0; x < w; x++) {
      const si = sy * gw + ((x / ds) | 0);
      const i = (y * w + x) * 3;
      small[si * 3] += Math.max(0, lin[i] - thr);
      small[si * 3 + 1] += Math.max(0, lin[i + 1] - thr);
      small[si * 3 + 2] += Math.max(0, lin[i + 2] - thr);
      cnt[si]++;
    }
  }
  for (let i = 0; i < cnt.length; i++) {
    const inv = cnt[i] > 0 ? 1 / cnt[i] : 0;
    small[i * 3] *= inv; small[i * 3 + 1] *= inv; small[i * 3 + 2] *= inv;
  }
  const rad = Math.max(1, Math.round(gw / 110));
  const tmp = new Float32Array(small.length);
  for (let pass = 0; pass < 3; pass++) {
    boxRun(small, tmp, gw, gh, rad, true);
    boxRun(tmp, small, gw, gh, rad, false);
  }
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + 0.5) / ds - 0.5, 0, gh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + 0.5) / ds - 0.5, 0, gw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;
      const i = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const a = small[(y0 * gw + x0) * 3 + c] * (1 - tx) + small[(y0 * gw + x1) * 3 + c] * tx;
        const b = small[(y1 * gw + x0) * 3 + c] * (1 - tx) + small[(y1 * gw + x1) * 3 + c] * tx;
        lin[i + c] += gain * (a + (b - a) * ty);
      }
    }
  }
}
function boxRun(src, dst, w, h, r, horizontal) {
  const inv = 1 / (2 * r + 1);
  const lenA = horizontal ? h : w;
  const lenB = horizontal ? w : h;
  for (let a = 0; a < lenA; a++) {
    for (let c = 0; c < 3; c++) {
      const at = (b) => (horizontal ? (a * w + clamp(b, 0, w - 1)) : (clamp(b, 0, h - 1) * w + a)) * 3 + c;
      let s = 0;
      for (let b = -r; b <= r; b++) s += src[at(b)];
      for (let b = 0; b < lenB; b++) {
        dst[at(b)] = s * inv;
        s += src[at(b + r + 1)] - src[at(b - r)];
      }
    }
  }
}

/**
 * 录像带机芯：行抖动、滚动的跟踪带、底部磁头切换、撕裂、开机竖滚；
 * 亮度保持锐利、色度向右拖；奇偶扫描线、颗粒、暗角。纯函数，不改输入。
 */
export function tapePass(src, w, h, st, prm) {
  const n = w * h;
  const wear = prm.tapeWear;
  const tf = st.tape.frame;
  const lin = new Float32Array(n * 3);
  for (let i = 0, j = 0; i < n * 4; i += 4, j += 3) {
    lin[j] = src[i] / 255;
    lin[j + 1] = src[i + 1] / 255;
    lin[j + 2] = src[i + 2] / 255;
  }
  addGlow(lin, w, h, 0.6, 0.9);

  const shift = new Float32Array(h);
  const band = new Float32Array(h);
  const tear = st.tape.tear;
  for (let y = 0; y < h; y++) {
    const yn = y / h;
    let s = (hash2d(y, tf, 311) - 0.5) * (0.2 + 0.9 * wear) * (w / 1280);
    const bd = Math.exp(-(((yn - st.tape.bandY) / 0.022) ** 2));
    band[y] = bd;
    s += bd * (hash2d(y >> 1, tf, 733) - 0.5) * w * 0.012 * (0.3 + wear);
    if (yn > 0.972) s += (hash2d(y, tf, 919) - 0.25) * w * 0.022 * (0.4 + wear);
    if (tear > 0) s += tear * (hash2d(Math.floor(yn * 14), tf, 57) - 0.5) * w * 0.16;
    shift[y] = s;
  }
  const roll = Math.round(st.tape.spinUp * h * 0.6);

  const Y = new Float32Array(n);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    let sy = y + roll;
    const seam = roll > 0 && sy >= h && sy < h + Math.max(2, h * 0.04);
    sy %= h;
    for (let x = 0; x < w; x++) {
      const o = y * w + x;
      const fx = x - shift[y];
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      if (seam || x0 < 0 || x0 >= w) continue;
      const x1 = Math.min(w - 1, x0 + 1);
      const i0 = (sy * w + x0) * 3;
      const i1 = (sy * w + x1) * 3;
      const r = lin[i0] + (lin[i1] - lin[i0]) * tx;
      const g = lin[i0 + 1] + (lin[i1 + 1] - lin[i0 + 1]) * tx;
      const b = lin[i0 + 2] + (lin[i1 + 2] - lin[i0 + 2]) * tx;
      Y[o] = 0.299 * r + 0.587 * g + 0.114 * b;
      I[o] = 0.596 * r - 0.274 * g - 0.322 * b;
      Q[o] = 0.211 * r - 0.523 * g + 0.312 * b;
    }
  }

  const trail = Math.max(2, Math.round(w / 200));
  const out = new Uint8ClampedArray(n * 4);
  const vigX = 2 / w;
  const vigY = 2 / h;
  for (let y = 0; y < h; y++) {
    let si = 0;
    let sq = 0;
    const scan = y % 2 === 1 ? 0.84 : 1;
    for (let x = 0; x < w; x++) {
      const o = y * w + x;
      si += I[o];
      sq += Q[o];
      if (x > trail) {
        si -= I[o - trail - 1];
        sq -= Q[o - trail - 1];
      }
      const cntc = Math.min(x, trail) + 1;
      const ci = (si / cntc) * 1.05;
      const cq = (sq / cntc) * 1.05;
      const yy = Y[o];
      let r = yy + 0.956 * ci + 0.621 * cq;
      let g = yy - 0.272 * ci - 0.647 * cq;
      let b = yy - 1.106 * ci + 1.703 * cq;
      const grain = (hash3d(x, y, tf, 4441) - 0.5) * (0.04 + 0.1 * wear)
        + band[y] * hash3d(x >> 1, y, tf, 97) * 0.22 * (0.3 + wear)
        + st.tape.spinUp * (hash3d(x, y, tf, 5) - 0.3) * 0.5;
      const dxv = (x + 0.5) * vigX - 1;
      const dyv = (y + 0.5) * vigY - 1;
      const vig = 1 - 0.5 * smoothstep(0.55, 1.35, Math.hypot(dxv * 0.95, dyv * 0.8));
      const m = scan * vig;
      r = (r + grain) * m;
      g = (g + grain) * m;
      b = (b + grain) * m;
      const p = o * 4;
      out[p] = clamp(r, 0, 1) * 255;
      out[p + 1] = clamp(g, 0, 1) * 255;
      out[p + 2] = clamp(b, 0, 1) * 255;
      out[p + 3] = 255;
    }
  }
  stampOsd(out, w, h, st);
  return out;
}

// ---------------------------------------------------------------- 屏显点阵（5×7，卡内手绘）
const DOT_ROWS = {
  '▶': ['#....', '##...', '###..', '####.', '###..', '##...', '#....'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  A: ['..#..', '.#.#.', '#...#', '#...#', '#####', '#...#', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'],
  S: ['.###.', '#...#', '#....', '.###.', '....#', '#...#', '.###.'],
  E: ['#####', '#....', '#....', '###..', '#....', '#....', '#####'],
  0: ['.###.', '#...#', '#...#', '#.#.#', '#...#', '#...#', '.###.'],
  1: ['..#..', '.##..', '#.#..', '..#..', '..#..', '..#..', '#####'],
  2: ['.###.', '#...#', '....#', '...#.', '..#..', '.#...', '#####'],
  3: ['#####', '...#.', '..#..', '...#.', '....#', '#...#', '.###.'],
  4: ['#..#.', '#..#.', '#..#.', '#####', '...#.', '...#.', '...#.'],
  5: ['#####', '#....', '####.', '....#', '....#', '#...#', '.###.'],
  6: ['.###.', '#....', '#....', '####.', '#...#', '#...#', '.###.'],
  7: ['#####', '....#', '...#.', '..#..', '..#..', '..#..', '..#..'],
  8: ['.###.', '#...#', '#...#', '.###.', '#...#', '#...#', '.###.'],
  9: ['.###.', '#...#', '#...#', '.####', '....#', '....#', '.###.'],
  '.': ['.....', '.....', '.....', '.....', '.....', '..##.', '..##.'],
  ':': ['.....', '..##.', '..##.', '.....', '..##.', '..##.', '.....'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};
/** 屏显字形表：字符 → 7 行 5 列的点。 */
export const DOT_GLYPHS = new Map(Object.entries(DOT_ROWS).map(([ch, rows]) => [ch, rows.map((row) => [...row].map((c) => c === '#'))]));

function stampOsd(out, w, h, st) {
  const osd = st.osd;
  const dot = Math.max(1, Math.round((3 * h) / 720));
  const adv = 6 * dot;
  const mx = Math.round(w * 0.055);
  const my = Math.round(h * 0.075);
  const put = (text, x0, y0) => {
    // 先压一层偏移一点的暗影，再压白字
    for (const [dx, dy, ink] of [[dot, dot, -1], [0, 0, 1]]) {
      let cx = x0 + dx;
      for (const ch of text) {
        const rows = DOT_GLYPHS.get(ch);
        if (rows) {
          for (let ry = 0; ry < 7; ry++) {
            for (let rx = 0; rx < 5; rx++) {
              if (!rows[ry][rx]) continue;
              for (let py = 0; py < dot; py++) {
                const yy = y0 + dy + ry * dot + py;
                if (yy < 0 || yy >= h) continue;
                for (let px = 0; px < dot; px++) {
                  const xx = cx + rx * dot + px;
                  if (xx < 0 || xx >= w) continue;
                  const p = (yy * w + xx) * 4;
                  if (ink < 0) {
                    out[p] *= 0.3; out[p + 1] *= 0.3; out[p + 2] *= 0.3;
                  } else {
                    out[p] = 238; out[p + 1] = 240; out[p + 2] = 244;
                  }
                }
              }
            }
          }
        }
        cx += adv;
      }
    }
  };
  const widthOf = (s) => [...s].length * adv - dot;
  if (osd.playOn) put(osd.play, mx, my);
  put(osd.speed, w - mx - widthOf(osd.speed), my);
  const by = h - my - 7 * dot;
  put(osd.date, mx, by);
  put(osd.counter, w - mx - widthOf(osd.counter), by);
}

// ---------------------------------------------------------------- 宿主接口
export function create(ctx = {}, params = {}) {
  const prm = resolveStyleParams(card, params);
  let frame = null;
  let sub = 0;
  let marquee = null;
  let pixels = null;
  return {
    apply(f, dt = 0) {
      frame = f;
      sub = dt;
    },
    object: {
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const st = evaluate(ctx, prm, frame, sub).styleState;
        return tapePass(rgba, w, h, st, prm);
      },
      renderCanvas(g, size, externalState = null) {
        const [w, h] = size;
        const st = externalState ?? evaluate(ctx, prm, frame ?? 0, sub).styleState;
        const grid = unitColor(prm.gridColor, [255, 61, 200]);
        const peak = unitColor(prm.peakColor, [60, 230, 255]);
        const k = h / 720;
        if (!pixels || pixels.width !== w || pixels.height !== h) pixels = g.createImageData(w, h);
        paintBackdrop(st, w, h, pixels.data);
        g.putImageData(pixels, 0, 0);
        const rig = cameraRig(st, w, h);
        g.save();
        drawSea(g, st, rig, k, grid);
        for (const it of stageList(st, rig)) {
          if (it.kind === 'ridge') drawRidge(g, it, k, grid, peak);
          else if (it.kind === 'beacon') drawBeacon(g, it, st, grid, peak);
          else if (it.kind === 'kun') drawKun(g, it, k, peak);
          else drawSpray(g, it, k, grid);
        }
        g.restore();
        if (st.title.shown && globalThis.document) {
          if (!marquee) marquee = globalThis.document.createElement('canvas');
          if (marquee.width !== w || marquee.height !== h) {
            marquee.width = w;
            marquee.height = h;
          }
          paintMarquee(marquee, st, w, h, grid, peak);
          g.save();
          g.globalAlpha = st.title.alpha;
          g.drawImage(marquee, 0, 0);
          if (st.title.flash > 0.01) {
            g.globalCompositeOperation = 'lighter';
            g.globalAlpha = 1;
            g.fillStyle = css([1, 0.85, 0.94], 0.4 * st.title.flash);
            g.fillRect(0, 0, w, h);
          }
          g.restore();
        }
      },
    },
    dispose() {
      marquee = null;
      pixels = null;
    },
  };
}
