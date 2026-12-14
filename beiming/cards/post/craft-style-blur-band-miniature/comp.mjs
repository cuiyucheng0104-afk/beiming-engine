// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 tilt-shift 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/tilt-shift/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 模糊带微缩：合成侧。自写深度缓冲光栅器画港口，延迟着色里算太阳阴影图、云影、窗格、地面分区与水面，
// 再按「深度景深与屏幕清晰带」混合出的模糊半径做可变半径模糊，最后高饱和、暖高光与暗角。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, valueNoise2d } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import {
  ASPECT, CROWD_SIZE, HARBOR, KUN, MOORED, VAN_COUNT,
  crowdAt, evaluate, vansAt, viewProjOf,
} from './evaluate.mjs';

/** 屏上文字：片名写在防波堤上，钟表与倍率只用数字和冒号（「×」在卡内画）。 */
export const SCREEN_TEXT = Object.freeze({ title: '北冥', digits: '0123456789:' });

// ---------------------------------------------------------------- 颜色

const DECODE = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  DECODE[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const ENC_STEPS = 4096;
const ENCODE = new Uint8ClampedArray(ENC_STEPS + 1);
for (let i = 0; i <= ENC_STEPS; i++) {
  const c = i / ENC_STEPS;
  ENCODE[i] = Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
}
const enc = (v) => ENCODE[(v <= 0 ? 0 : v >= 1 ? 1 : v) * ENC_STEPS | 0];

export function hexToLinear(hex) {
  const h = String(hex).replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0');
  return [0, 2, 4].map((k) => DECODE[parseInt(full.slice(k, k + 2), 16) || 0]);
}
const L = hexToLinear;

/** 模型漆色：白墙为主、几种糖果色点缀，草地很绿，路面偏深好让白线和车跳出来。 */
const PAINT = Object.freeze({
  walls: ['#F3EFE6', '#F2E2BD', '#F5D57E', '#A9CFE8', '#EFBCA8', '#BFE3CB', '#F6F3EC', '#F1EEE4'].map(L),
  roofs: ['#CC5A3A', '#CC5A3A', '#C24A33', '#2F62B0', '#2B8F86', '#D88A3A'].map(L),
  flat: L('#C9C3B7'),
  clutter: [L('#9A968F'), L('#E9E4DA'), L('#6D7C8C')],
  shutters: [null, L('#2D5EAE'), L('#2F8F55'), L('#C8452F')],
  apron: L('#BDB3A1'),
  seam: L('#8E8678'),
  asphalt: L('#44474F'),
  paintLine: L('#F6F3E8'),
  edgePaint: L('#F2D25A'),
  walk: L('#D2CCBF'),
  town: L('#D8CFBF'),
  grass: L('#56B030'),
  concrete: L('#B4AFA4'),
  armour: L('#A8A398'),
  pier: L('#B08B62'),
  quayWall: L('#948E83'),
  seaShallow: L('#4BB5AA'),
  seaBasin: L('#2C98A0'),
  seaMid: L('#24819E'),
  seaDeep: L('#1F5A86'),
  foam: L('#F4F8FA'),
  leaf: [L('#4FA82C'), L('#6CBE34'), L('#3E9628')],
  trunk: L('#6E4C30'),
  hull: Object.freeze({
    vermilion: L('#E5402A'), cobalt: L('#2C5DB2'), saffron: L('#F4AA2C'),
    teal: L('#1F948B'), cream: L('#F1E8D4'), mint: L('#7FCFAA'),
  }),
  antifoul: L('#7C2B24'),
  rail: L('#F8F5EE'),
  deck: L('#C9A77A'),
  cabin: L('#F5F2EB'),
  glass: L('#27364A'),
  clothes: ['#DA452F', '#2F63B4', '#F3C431', '#3B9C56', '#F4F0E7', '#E781A6', '#2A344C', '#F18C2C'].map(L),
  skin: L('#E9B68E'),
  vans: ['#F3F1EB', '#DA452F', '#2F63B4', '#F3C431', '#3B9C56'].map(L),
  crates: ['#2F63B4', '#DA452F', '#F3C431', '#2B8F86'].map(L),
  bollard: L('#3A3D44'),
  kunBack: L('#333C4E'),
  kunSpot: L('#A9C1DA'),
  kunDeep: L('#12253D'),
  beacon: L('#F6F4EF'),
  beaconBand: L('#D53C2C'),
  sky: L('#9CC6EE'),
});

/** 太阳从东南偏南来（朝镜头这一侧），看得见的南立面和东立面都迎光；高度角约 30 度。 */
const SUN_DIR = (() => {
  const v = [0.52, 0.5, 0.69];
  const l = Math.hypot(...v);
  return v.map((c) => c / l);
})();
const SUN_RGB = [2.45, 2.22, 1.86];
const BOUNCE_RGB = [0.2, 0.17, 0.12];
const EXPOSURE = 0.92;

// ---------------------------------------------------------------- 几何：三角形批

const MAT = Object.freeze({
  WATER: 1, GROUND: 2, WALL: 3, TILE: 4, FLAT: 5, CONCRETE: 6, PIER: 7, HULL: 8, CABIN: 9,
  LEAF: 10, PLAIN: 11, PERSON: 12, KUN: 13, BEACON: 14, QUAY: 15, FIN: 16,
});

function newBatch() {
  return { v: [], n: [], mat: [], rgb: [], aux: [], acc: [], blobs: [] };
}

/** 加一个三角形；法线按「离开 center」定向，省得管绕序。 */
function tri(b, a, c, d, mat, rgb, center, aux = 0, acc = 0) {
  const e1x = c[0] - a[0];
  const e1y = c[1] - a[1];
  const e1z = c[2] - a[2];
  const e2x = d[0] - a[0];
  const e2y = d[1] - a[1];
  const e2z = d[2] - a[2];
  let nx = e1y * e2z - e1z * e2y;
  let ny = e1z * e2x - e1x * e2z;
  let nz = e1x * e2y - e1y * e2x;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-12) return;
  nx /= len;
  ny /= len;
  nz /= len;
  const mx = (a[0] + c[0] + d[0]) / 3 - center[0];
  const my = (a[1] + c[1] + d[1]) / 3 - center[1];
  const mz = (a[2] + c[2] + d[2]) / 3 - center[2];
  if (nx * mx + ny * my + nz * mz < 0) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  b.v.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  b.n.push(nx, ny, nz);
  b.mat.push(mat);
  b.rgb.push(rgb[0], rgb[1], rgb[2]);
  b.aux.push(aux);
  b.acc.push(acc);
}

function quad(b, p0, p1, p2, p3, mat, rgb, center, aux = 0, acc = 0) {
  tri(b, p0, p1, p2, mat, rgb, center, aux, acc);
  tri(b, p0, p2, p3, mat, rgb, center, aux, acc);
}

function flatXZ(b, x0, x1, z0, z1, y, mat, rgb, aux = 0) {
  const c = [(x0 + x1) / 2, y - 1, (z0 + z1) / 2];
  quad(b, [x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1], mat, rgb, c, aux);
}

/** 无底箱体：四个侧面加顶面。side/top 为 [材质, 颜色, aux, acc]。 */
function block(b, x0, y0, z0, x1, y1, z1, side, top = side) {
  const c = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
  const [sm, sc, sa = 0, sx = 0] = side;
  quad(b, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], sm, sc, c, sa, sx);
  quad(b, [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], sm, sc, c, sa, sx);
  quad(b, [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], sm, sc, c, sa, sx);
  quad(b, [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], sm, sc, c, sa, sx);
  if (top) {
    const [tm, tc, ta = 0, tx = 0] = top;
    quad(b, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], tm, tc, c, ta, tx);
  }
}

/** 绕竖轴转的箱体（船舱、货车、人），局部坐标 along 沿 (hx,hz)，side 沿其左垂线。 */
function orientedBlock(b, x, z, hx, hz, a0, a1, s0, s1, y0, y1, mat, rgb, aux = 0, topRgb = rgb, topMat = mat) {
  const P = (a, s, y) => [x + a * hx - s * hz, y, z + a * hz + s * hx];
  const c = P((a0 + a1) / 2, (s0 + s1) / 2, (y0 + y1) / 2);
  const ring = [[a0, s0], [a1, s0], [a1, s1], [a0, s1]];
  for (let k = 0; k < 4; k++) {
    const [pa, ps] = ring[k];
    const [qa, qs] = ring[(k + 1) % 4];
    quad(b, P(pa, ps, y0), P(qa, qs, y0), P(qa, qs, y1), P(pa, ps, y1), mat, rgb, c, aux);
  }
  quad(b, P(a0, s0, y1), P(a1, s0, y1), P(a1, s1, y1), P(a0, s1, y1), topMat, topRgb, c, aux);
}

/**
 * 鱼身轮廓：沿身轴 u ∈ [-1, 1]（+1 为头）的截面缩放。头端圆钝，尾端收得更尖。
 * 椭球就是 kind 0（处处 sqrt(1-u²)）。
 */
export function fishProfile(u, kind = 1) {
  const q = Math.max(0, 1 - u * u);
  if (kind === 0) return Math.sqrt(q);
  return q ** (0.5 + 0.6 * Math.max(0, -u));
}

/** 平滑体（树冠、鲲）：网格只管轮廓，法线在着色时按解析式算。 */
function blobMesh(b, cx, cy, cz, ra, rb, rc, ch, sh, mat, rgb, lon, lat, minY = -Infinity, kind = 0) {
  const idx = b.blobs.length;
  b.blobs.push([cx, cy, cz, ra, rb, rc, ch, sh, kind]);
  const P = (i, j) => {
    const th = (i / lon) * Math.PI * 2;
    const u = Math.cos((j / lat) * Math.PI);
    const pr = fishProfile(u, kind);
    const la = u * ra;
    const ls = Math.sin(th) * rc * pr;
    const ly = -Math.cos(th) * rb * pr;
    return [cx + la * ch - ls * sh, cy + ly, cz + la * sh + ls * ch];
  };
  const c = [cx, cy, cz];
  for (let j = 0; j < lat; j++) {
    for (let i = 0; i < lon; i++) {
      const p00 = P(i, j);
      const p10 = P(i + 1, j);
      const p01 = P(i, j + 1);
      const p11 = P(i + 1, j + 1);
      if (Math.max(p00[1], p10[1], p01[1], p11[1]) < minY) continue;
      tri(b, p00, p10, p11, mat, rgb, c, idx);
      tri(b, p00, p11, p01, mat, rgb, c, idx);
    }
  }
}

/** 正多边形柱（灯塔）。apexY 给出时顶上收成尖顶。 */
function prism(b, cx, cz, r, y0, y1, sides, mat, rgb, capRgb = rgb, capMat = mat, apexY = null) {
  const c = [cx, (y0 + y1) / 2, cz];
  const pt = (k, y) => [cx + r * Math.cos((k / sides) * Math.PI * 2), y, cz + r * Math.sin((k / sides) * Math.PI * 2)];
  for (let k = 0; k < sides; k++) {
    quad(b, pt(k, y0), pt(k + 1, y0), pt(k + 1, y1), pt(k, y1), mat, rgb, c, y1);
    if (apexY !== null) tri(b, pt(k, y1), pt(k + 1, y1), [cx, apexY, cz], capMat, capRgb, [cx, y1 - 1, cz]);
    else tri(b, pt(k, y1), pt(k + 1, y1), [cx, y1, cz], capMat, capRgb, [cx, y1 - 1, cz]);
  }
}

/** 渔船：尖头船身（水线下埋一截）、甲板、后部白舱、细桅杆。 */
function boatMesh(b, x, z, hx, hz, hullKey, lift = 0) {
  const len = 11;
  const beam = 3.6;
  const yLow = -0.6 + lift;
  const yDeck = 1.15 + lift;
  const P = (a, s, y) => [x + a * hx - s * hz, y, z + a * hz + s * hx];
  const outline = [[-len / 2, -beam / 2], [len * 0.18, -beam / 2], [len / 2, 0], [len * 0.18, beam / 2], [-len / 2, beam / 2]];
  const c = P(0, 0, (yLow + yDeck) / 2);
  const hullRgb = PAINT.hull[hullKey] ?? PAINT.hull.cream;
  for (let k = 0; k < outline.length; k++) {
    const [pa, ps] = outline[k];
    const [qa, qs] = outline[(k + 1) % outline.length];
    quad(b, P(pa, ps, yLow), P(qa, qs, yLow), P(qa, qs, yDeck), P(pa, ps, yDeck), MAT.HULL, hullRgb, c, lift);
  }
  const deckC = P(0, 0, yDeck - 1);
  tri(b, P(...outline[0], yDeck), P(...outline[1], yDeck), P(...outline[3], yDeck), MAT.HULL, hullRgb, deckC, lift);
  tri(b, P(...outline[0], yDeck), P(...outline[3], yDeck), P(...outline[4], yDeck), MAT.HULL, hullRgb, deckC, lift);
  tri(b, P(...outline[1], yDeck), P(...outline[2], yDeck), P(...outline[3], yDeck), MAT.HULL, hullRgb, deckC, lift);
  orientedBlock(b, x, z, hx, hz, -len * 0.42, -len * 0.08, -beam * 0.34, beam * 0.34, yDeck, yDeck + 2.1, MAT.CABIN, PAINT.cabin, yDeck, hullRgb, MAT.PLAIN);
  orientedBlock(b, x, z, hx, hz, len * 0.12, len * 0.12 + 0.3, -0.15, 0.15, yDeck, yDeck + 5.2, MAT.PLAIN, PAINT.rail);
}

// ---------------------------------------------------------------- 静态场景：港口与小镇

function building(b, x0, x1, z0, z1, seed) {
  const ground = HARBOR.landTop;
  const floors = 2 + Math.floor(hash1d(seed, 11) * 3.2);
  const top = ground + floors * 3.0 + 0.7;
  const wall = PAINT.walls[Math.floor(hash1d(seed, 12) * PAINT.walls.length)];
  const shutter = hash1d(seed, 13) < 0.45 ? 1 + Math.floor(hash1d(seed, 14) * 3) : 0;
  const gable = hash1d(seed, 15) < 0.66;
  block(b, x0, ground, z0, x1, top, z1, [MAT.WALL, wall, top, shutter], gable ? null : [MAT.FLAT, PAINT.flat]);
  if (gable) {
    const roof = PAINT.roofs[Math.floor(hash1d(seed, 16) * PAINT.roofs.length)];
    const alongX = x1 - x0 >= (z1 - z0) * 0.8;
    const o = 0.45;
    const c = [(x0 + x1) / 2, top - 1, (z0 + z1) / 2];
    if (alongX) {
      const rise = (z1 - z0) * 0.34;
      const zm = (z0 + z1) / 2;
      quad(b, [x0 - o, top, z0 - o], [x1 + o, top, z0 - o], [x1 + o, top + rise, zm], [x0 - o, top + rise, zm], MAT.TILE, roof, c);
      quad(b, [x0 - o, top, z1 + o], [x1 + o, top, z1 + o], [x1 + o, top + rise, zm], [x0 - o, top + rise, zm], MAT.TILE, roof, c);
      tri(b, [x0, top, z0], [x0, top, z1], [x0, top + rise, zm], MAT.WALL, wall, c, top + rise);
      tri(b, [x1, top, z0], [x1, top, z1], [x1, top + rise, zm], MAT.WALL, wall, c, top + rise);
    } else {
      const rise = (x1 - x0) * 0.34;
      const xm = (x0 + x1) / 2;
      quad(b, [x0 - o, top, z0 - o], [x0 - o, top, z1 + o], [xm, top + rise, z1 + o], [xm, top + rise, z0 - o], MAT.TILE, roof, c);
      quad(b, [x1 + o, top, z0 - o], [x1 + o, top, z1 + o], [xm, top + rise, z1 + o], [xm, top + rise, z0 - o], MAT.TILE, roof, c);
      tri(b, [x0, top, z0], [x1, top, z0], [xm, top + rise, z0], MAT.WALL, wall, c, top + rise);
      tri(b, [x0, top, z1], [x1, top, z1], [xm, top + rise, z1], MAT.WALL, wall, c, top + rise);
    }
  } else {
    // 平顶上的杂物：水箱、通风口、小棚，模型味的来源之一。
    const n = 1 + Math.floor(hash1d(seed, 17) * 3);
    for (let k = 0; k < n; k++) {
      const w = 1.2 + hash1d(seed * 5 + k, 18) * 2.2;
      const cx = lerp(x0 + 1.5, x1 - 1.5 - w, hash1d(seed * 5 + k, 19));
      const cz = lerp(z0 + 1.5, z1 - 1.5 - w, hash1d(seed * 5 + k, 20));
      const h = 0.8 + hash1d(seed * 5 + k, 21) * 1.6;
      const col = PAINT.clutter[k % PAINT.clutter.length];
      block(b, cx, top, cz, cx + w, top + h, cz + w, [MAT.PLAIN, col]);
    }
  }
}

function tree(b, x, z, r, seed) {
  const ground = HARBOR.landTop;
  block(b, x - 0.25, ground, z - 0.25, x + 0.25, ground + 2.2, z + 0.25, [MAT.PLAIN, PAINT.trunk]);
  const leaf = PAINT.leaf[Math.floor(hash1d(seed, 31) * PAINT.leaf.length)];
  blobMesh(b, x, ground + 2.0 + r * 0.9, z, r, r * 0.92, r, 1, 0, MAT.LEAF, leaf, 9, 6);
}

const STREETS = Object.freeze([-262, -205, ...HARBOR.crossStreets, 186, 246]);
const TOWN_ROWS = Object.freeze([[62, 91], [100, 129], [138, 167], [176, 205]]);
/** 小镇里留作草地公园的街区格（[街区列, 行]），地面着色和建树都查这张表。 */
const PARKS = Object.freeze([[3, 0], [6, 1], [1, 2], [5, 3]]);
const isPark = (i, r) => PARKS.some(([pi, pr]) => pi === i && pr === r);

function buildHarbor() {
  const b = newBatch();
  const H = HARBOR;
  // 海面：分块铺，便于裁剪。
  for (let x = -440; x < 440; x += 40) {
    for (let z = -600; z < H.shoreZ; z += 40) flatXZ(b, x, x + 40, z, Math.min(z + 40, H.shoreZ), 0, MAT.WATER, PAINT.seaMid);
  }
  // 陆地顶面与岸墙。
  for (let x = -440; x < 440; x += 40) {
    for (let z = H.shoreZ; z < 300; z += 40) flatXZ(b, x, x + 40, z, Math.min(z + 40, 300), H.landTop, MAT.GROUND, PAINT.apron);
    const c = [x + 20, -2, H.shoreZ + 5];
    quad(b, [x, -2, H.shoreZ], [x + 40, -2, H.shoreZ], [x + 40, H.landTop, H.shoreZ], [x, H.landTop, H.shoreZ], MAT.QUAY, PAINT.quayWall, c);
  }
  // 防波堤与护岸块石。
  let k = 0;
  const armour = (x, z) => {
    const s = 1.8 + hash1d(k, 41) * 1.4;
    const h = 0.5 + hash1d(k, 42) * 1.2;
    const shade = 0.78 + hash1d(k, 43) * 0.34;
    block(b, x - s / 2, -1.5, z - s / 2, x + s / 2, h, z + s / 2, [MAT.PLAIN, PAINT.armour.map((v) => v * shade)]);
    k++;
  };
  for (const [x0, x1, z0, z1, side] of H.moles) {
    block(b, x0, -3, z0, x1, H.moleTop, z1, [MAT.QUAY, PAINT.quayWall], [MAT.CONCRETE, PAINT.concrete]);
    if (side === 'n') for (let x = x0 - 2; x < x1 + 2; x += 2.3) armour(x + hash1d(k, 44), z0 - 1.6 - hash1d(k, 45) * 1.4);
    else for (let z = z0; z < z1; z += 2.3) armour(side === 'w' ? x0 - 1.6 - hash1d(k, 46) * 1.4 : x1 + 1.6 + hash1d(k, 46) * 1.4, z);
  }
  // 栈桥。
  for (const [x0, x1, z0, z1] of H.piers) block(b, x0, -2, z0, x1, H.pierTop, z1, [MAT.QUAY, PAINT.quayWall], [MAT.PIER, PAINT.pier]);
  // 灯塔：白身红箍，顶上暗玻璃灯室与红尖顶。
  const [lx, lz] = H.lighthouse;
  prism(b, lx, lz, 2.6, H.moleTop, H.moleTop + 14, 10, MAT.BEACON, PAINT.beacon);
  prism(b, lx, lz, 1.7, H.moleTop + 14, H.moleTop + 16, 10, MAT.PLAIN, PAINT.glass, PAINT.beaconBand, MAT.PLAIN, H.moleTop + 17.6);
  // 码头前沿：系缆桩、鱼市棚、冷库、货箱堆。
  for (let x = -78; x < 82; x += 8) block(b, x, H.landTop, H.shoreZ + 0.6, x + 0.5, H.landTop + 0.7, H.shoreZ + 1.1, [MAT.PLAIN, PAINT.bollard]);
  building(b, H.shed[0], H.shed[1], H.shed[2], H.shed[3], 9001);
  building(b, H.warehouse[0], H.warehouse[1], H.warehouse[2], H.warehouse[3], 9002);
  for (let i = 0; i < 34; i++) {
    const cx = lerp(-50, 52, hash1d(i, 51));
    const cz = lerp(34, 43, hash1d(i, 52));
    const n = 1 + Math.floor(hash1d(i, 53) * 3);
    const col = PAINT.crates[Math.floor(hash1d(i, 54) * PAINT.crates.length)];
    if (cx > -12 && cx < 6) continue;
    block(b, cx, H.landTop, cz, cx + 1.3, H.landTop + n * 0.9, cz + 1.3, [MAT.PLAIN, col]);
  }
  // 小镇。
  for (let i = 0; i < STREETS.length - 1; i++) {
    const bx0 = STREETS[i] + 4;
    const bx1 = STREETS[i + 1] - 4;
    for (let r = 0; r < TOWN_ROWS.length; r++) {
      const [rz0, rz1] = TOWN_ROWS[r];
      const cell = i * 17 + r * 101;
      if (isPark(i, r)) {
        for (let t = 0; t < 9; t++) {
          tree(b, lerp(bx0 + 4, bx1 - 4, hash1d(cell * 9 + t, 61)), lerp(rz0 + 4, rz1 - 4, hash1d(cell * 9 + t, 62)), 2.4 + hash1d(cell * 9 + t, 63) * 1.6, cell * 9 + t);
        }
        continue;
      }
      for (const [sz0, sz1] of [[rz0, rz0 + 14], [rz0 + 15, rz1]]) {
        let x = bx0;
        let n = 0;
        while (x < bx1 - 5) {
          const w = Math.min(bx1 - x, 8 + hash1d(cell * 31 + n + sz0, 71) * 7);
          building(b, x + 0.25, x + w - 0.25, sz0 + 0.25, sz1 - 0.25, cell * 31 + n + sz0 * 7);
          x += w;
          n++;
        }
      }
    }
  }
  // 沿街行道树。
  for (let x = -250; x < 250; x += 13) {
    if (STREETS.some((s) => Math.abs(x - s) < 7)) continue;
    tree(b, x + hash1d(x, 81) * 2, HARBOR.walk[1] - 0.8, 2.1 + hash1d(x, 82) * 0.8, x + 5000);
  }
  // 系着不走的船。
  for (const [x, z, hull] of MOORED) boatMesh(b, x, z, 0, -1, hull);
  return pack(b);
}

function pack(b) {
  return {
    count: b.mat.length,
    pos: Float64Array.from(b.v),
    nrm: Float32Array.from(b.n),
    mat: Uint8Array.from(b.mat),
    rgb: Float32Array.from(b.rgb),
    aux: Float32Array.from(b.aux),
    acc: Uint8Array.from(b.acc),
    blobs: b.blobs.map((v) => Float64Array.from(v)),
  };
}

let harborCache = null;
const harbor = () => (harborCache ??= buildHarbor());

// ---------------------------------------------------------------- 动态：船、人、车、鲲

function groundUnder(x, z) {
  if (z >= HARBOR.shoreZ) return HARBOR.landTop;
  for (const [x0, x1, z0, z1] of HARBOR.moles) if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return HARBOR.moleTop;
  for (const [x0, x1, z0, z1] of HARBOR.piers) if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return HARBOR.pierTop;
  return HARBOR.landTop;
}

function buildActors(st) {
  const b = newBatch();
  for (const boat of st.fleet) {
    if (boat.z < -330) continue;
    boatMesh(b, boat.x, boat.z, boat.hx, boat.hz, boat.hull);
  }
  const crowd = crowdAt(st.worldSec);
  for (let i = 0; i < CROWD_SIZE; i++) {
    const x = crowd[i * 4];
    const z = crowd[i * 4 + 1];
    const col = PAINT.clothes[crowd[i * 4 + 2] | 0];
    const h = crowd[i * 4 + 3];
    const y0 = groundUnder(x, z);
    block(b, x - 0.32, y0, z - 0.32, x + 0.32, y0 + h, z + 0.32, [MAT.PERSON, col, y0 + h]);
  }
  const vans = vansAt(st.worldSec);
  for (let i = 0; i < VAN_COUNT; i++) {
    const x = vans[i * 4];
    const z = vans[i * 4 + 1];
    const dir = vans[i * 4 + 2];
    const col = PAINT.vans[vans[i * 4 + 3] | 0];
    const y0 = HARBOR.landTop;
    orientedBlock(b, x, z, dir, 0, -2.3, 0.8, -0.95, 0.95, y0 + 0.3, y0 + 2.3, MAT.PLAIN, col);
    orientedBlock(b, x, z, dir, 0, 0.8, 2.2, -0.9, 0.9, y0 + 0.3, y0 + 1.8, MAT.PLAIN, PAINT.glass);
  }
  const k = st.kun;
  if (k.top > -0.8) {
    blobMesh(b, k.x, k.cy, k.z, KUN.a, KUN.b, KUN.c, k.hx, k.hz, MAT.KUN, PAINT.kunBack, 16, 30, -0.4, 1);
    // 胸鳍：贴着水面平摊，浮起后才露出来，让人一眼读成「鱼」。
    const lift = clamp((k.top - 0.6) / 2, 0, 1);
    if (lift > 0) {
      const y = 0.15 + 0.25 * lift;
      const P = (a, s) => [k.x + a * k.hx - s * k.hz, y, k.z + a * k.hz + s * k.hx];
      const c = [k.x, y - 2, k.z];
      const A = KUN.a;
      const wFin = KUN.c * fishProfile(0.42) * 0.78;
      for (const sd of [-1, 1]) {
        tri(b, P(A * 0.5, sd * wFin), P(A * 0.34, sd * wFin), P(A * 0.2, sd * (wFin + 5.5 * lift)), MAT.FIN, PAINT.kunBack, c);
      }
    }
  }
  return pack(b);
}

// ---------------------------------------------------------------- 光栅化

/** 透视光栅：深度缓冲存视线方向距离（越小越近），id 缓冲存三角形号。 */
function rasterView(batch, idBase, vp, W, H, depth, ids) {
  const { pos, count } = batch;
  const sx = [0, 0, 0];
  const sy = [0, 0, 0];
  const iw = [0, 0, 0];
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    let ok = true;
    for (let k = 0; k < 3; k++) {
      const x = pos[o + k * 3];
      const y = pos[o + k * 3 + 1];
      const z = pos[o + k * 3 + 2];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      if (cw < 0.5) { ok = false; break; }
      const inv = 1 / cw;
      sx[k] = ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * inv * 0.5 + 0.5) * W;
      sy[k] = (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * inv * 0.5) * H;
      iw[k] = inv;
    }
    if (!ok) continue;
    fillTriangle(sx, sy, iw, true, W, H, depth, ids, idBase + t);
  }
}

/** 填一个屏幕三角形。persp 为真时 val 是 1/w（透视正确地插值后取倒数），否则 val 是线性深度（取大者）。 */
function fillTriangle(sx, sy, val, persp, W, H, depth, ids, id) {
  const minX = Math.max(0, Math.floor(Math.min(sx[0], sx[1], sx[2])));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(sx[0], sx[1], sx[2])));
  const minY = Math.max(0, Math.floor(Math.min(sy[0], sy[1], sy[2])));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(sy[0], sy[1], sy[2])));
  if (minX > maxX || minY > maxY) return;
  const area = (sx[1] - sx[0]) * (sy[2] - sy[0]) - (sx[2] - sx[0]) * (sy[1] - sy[0]);
  if (Math.abs(area) < 1e-10) return;
  const ia = 1 / area;
  // 重心坐标 w0 对应顶点 0（对边 1→2），依此类推；按面积归一，正反绕序都适用。
  const a0x = -(sy[2] - sy[1]) * ia;
  const a1x = -(sy[0] - sy[2]) * ia;
  const a2x = -(sy[1] - sy[0]) * ia;
  const v0 = val[0];
  const v1 = val[1];
  const v2 = val[2];
  for (let y = minY; y <= maxY; y++) {
    const py = y + 0.5;
    const px0 = minX + 0.5;
    let w0 = ((sx[2] - sx[1]) * (py - sy[1]) - (sy[2] - sy[1]) * (px0 - sx[1])) * ia;
    let w1 = ((sx[0] - sx[2]) * (py - sy[2]) - (sy[0] - sy[2]) * (px0 - sx[2])) * ia;
    let w2 = ((sx[1] - sx[0]) * (py - sy[0]) - (sy[1] - sy[0]) * (px0 - sx[0])) * ia;
    let idx = y * W + minX;
    for (let x = minX; x <= maxX; x++, idx++, w0 += a0x, w1 += a1x, w2 += a2x) {
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const v = w0 * v0 + w1 * v1 + w2 * v2;
      if (persp) {
        const d = 1 / v;
        if (d < depth[idx]) { depth[idx] = d; ids[idx] = id; }
      } else if (v > depth[idx]) {
        depth[idx] = v;
      }
    }
  }
}

// ---------------------------------------------------------------- 太阳阴影图

const SHADOW_RES = 1536;
const SHADOW_HALF = 235;
const SHADOW_ORIGIN = [0, 0, -30];
const LIGHT_X = (() => {
  const up = [0, 1, 0];
  const x = [up[1] * SUN_DIR[2] - up[2] * SUN_DIR[1], up[2] * SUN_DIR[0] - up[0] * SUN_DIR[2], up[0] * SUN_DIR[1] - up[1] * SUN_DIR[0]];
  const l = Math.hypot(...x);
  return x.map((v) => v / l);
})();
const LIGHT_Y = [
  SUN_DIR[1] * LIGHT_X[2] - SUN_DIR[2] * LIGHT_X[1],
  SUN_DIR[2] * LIGHT_X[0] - SUN_DIR[0] * LIGHT_X[2],
  SUN_DIR[0] * LIGHT_X[1] - SUN_DIR[1] * LIGHT_X[0],
];

function rasterShadow(batch, map, skipWater) {
  const { pos, count, mat } = batch;
  const sx = [0, 0, 0];
  const sy = [0, 0, 0];
  const dd = [0, 0, 0];
  const scale = SHADOW_RES / (2 * SHADOW_HALF);
  for (let t = 0; t < count; t++) {
    if (skipWater && (mat[t] === MAT.WATER || mat[t] === MAT.GROUND)) continue;
    const o = t * 9;
    for (let k = 0; k < 3; k++) {
      const x = pos[o + k * 3] - SHADOW_ORIGIN[0];
      const y = pos[o + k * 3 + 1] - SHADOW_ORIGIN[1];
      const z = pos[o + k * 3 + 2] - SHADOW_ORIGIN[2];
      sx[k] = (x * LIGHT_X[0] + y * LIGHT_X[1] + z * LIGHT_X[2] + SHADOW_HALF) * scale;
      sy[k] = (SHADOW_HALF - (x * LIGHT_Y[0] + y * LIGHT_Y[1] + z * LIGHT_Y[2])) * scale;
      dd[k] = x * SUN_DIR[0] + y * SUN_DIR[1] + z * SUN_DIR[2];
    }
    fillTriangle(sx, sy, dd, false, SHADOW_RES, SHADOW_RES, map, null, 0);
  }
}

let staticShadow = null;
function shadowMapFor(actors) {
  if (!staticShadow) {
    staticShadow = new Float32Array(SHADOW_RES * SHADOW_RES).fill(-1e9);
    rasterShadow(harbor(), staticShadow, true);
  }
  const map = Float32Array.from(staticShadow);
  rasterShadow(actors, map, false);
  return map;
}

/** 太阳可见度 0..1：阴影图双线性比较。 */
function sunVisibility(map, px, py, pz, bias) {
  const x = px - SHADOW_ORIGIN[0];
  const y = py - SHADOW_ORIGIN[1];
  const z = pz - SHADOW_ORIGIN[2];
  const scale = SHADOW_RES / (2 * SHADOW_HALF);
  const u = (x * LIGHT_X[0] + y * LIGHT_X[1] + z * LIGHT_X[2] + SHADOW_HALF) * scale - 0.5;
  const v = (SHADOW_HALF - (x * LIGHT_Y[0] + y * LIGHT_Y[1] + z * LIGHT_Y[2])) * scale - 0.5;
  const d = x * SUN_DIR[0] + y * SUN_DIR[1] + z * SUN_DIR[2] + bias;
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  if (iu < 0 || iv < 0 || iu >= SHADOW_RES - 1 || iv >= SHADOW_RES - 1) return 1;
  const fu = u - iu;
  const fv = v - iv;
  const i = iv * SHADOW_RES + iu;
  const s00 = d >= map[i] ? 1 : 0;
  const s10 = d >= map[i + 1] ? 1 : 0;
  const s01 = d >= map[i + SHADOW_RES] ? 1 : 0;
  const s11 = d >= map[i + SHADOW_RES + 1] ? 1 : 0;
  return (s00 * (1 - fu) + s10 * fu) * (1 - fv) + (s01 * (1 - fu) + s11 * fu) * fv;
}

// ---------------------------------------------------------------- 云影

const CLOUD_CELL = 6;
const CLOUD_X0 = -480;
const CLOUD_Z0 = -660;
const CLOUD_N = 170;
/** 云影网格：按世界秒随风平移，快进时一步跳几十米，扫过港口。 */
function cloudGrid(ws) {
  const g = new Float32Array(CLOUD_N * CLOUD_N);
  const ox = ws * 5.2;
  const oz = ws * -2.1;
  for (let j = 0; j < CLOUD_N; j++) {
    for (let i = 0; i < CLOUD_N; i++) {
      const x = (CLOUD_X0 + i * CLOUD_CELL - ox) / 150;
      const z = (CLOUD_Z0 + j * CLOUD_CELL - oz) / 150;
      const n = 0.65 * valueNoise2d(x, z, 501) + 0.35 * valueNoise2d(x * 2.3, z * 2.3, 502);
      g[j * CLOUD_N + i] = 1 - 0.58 * smoothstep(0.56, 0.68, n);
    }
  }
  return g;
}

function cloudAt(g, x, z) {
  const u = (x - CLOUD_X0) / CLOUD_CELL;
  const v = (z - CLOUD_Z0) / CLOUD_CELL;
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  if (iu < 0 || iv < 0 || iu >= CLOUD_N - 1 || iv >= CLOUD_N - 1) return 1;
  const fu = u - iu;
  const fv = v - iv;
  const i = iv * CLOUD_N + iu;
  return (g[i] * (1 - fu) + g[i + 1] * fu) * (1 - fv) + (g[i + CLOUD_N] * (1 - fu) + g[i + CLOUD_N + 1] * fu) * fv;
}

// ---------------------------------------------------------------- 延迟着色

function fract(v) {
  return v - Math.floor(v);
}

/** 浪花用的噪声：两层值噪声各转一个角度再相加，阈值化后不会顺着网格出方块。 */
function foamNoise(x, z, seed) {
  const a = valueNoise2d(x * 0.8 + z * 0.6, -x * 0.6 + z * 0.8, seed);
  const b = valueNoise2d(x * 0.55 * 2.1 - z * 0.83 * 2.1, x * 0.83 * 2.1 + z * 0.55 * 2.1, seed + 7);
  return a * 0.62 + b * 0.38;
}

function distToRect(x, z, r) {
  const dx = Math.max(r[0] - x, 0, x - r[1]);
  const dz = Math.max(r[2] - z, 0, z - r[3]);
  return Math.hypot(dx, dz);
}

/** 离最近的堤、栈桥或岸墙多远（米），水面的浪花线与浅水色都用它。 */
function shoreDistance(x, z) {
  let d = z < HARBOR.shoreZ ? HARBOR.shoreZ - z : 0;
  for (const r of HARBOR.moles) d = Math.min(d, distToRect(x, z, r));
  for (const r of HARBOR.piers) d = Math.min(d, distToRect(x, z, r));
  return d;
}

function inRect(x, z, r) {
  return x >= r[0] && x <= r[1] && z >= r[2] && z <= r[3];
}

function streetIndexLeft(x) {
  let i = -1;
  for (let k = 0; k < STREETS.length; k++) if (STREETS[k] + 4 <= x) i = k;
  return i;
}

/** 地面分区：码头铺地、海路、人行道、小镇街巷与公园草地。 */
function groundAlbedo(x, z, out) {
  const H = HARBOR;
  let c = PAINT.town;
  let grass = false;
  if (z < H.apron[1]) {
    c = PAINT.apron;
    const seam = Math.min(fract(x / 6) * 6, fract((z - H.shoreZ) / 4.25) * 4.25);
    if (seam < 0.14) c = PAINT.seam;
    if (z < H.shoreZ + 0.8) c = PAINT.edgePaint;
  } else if (z < H.road[1]) {
    c = PAINT.asphalt;
    const zl = z - (H.road[0] + H.road[1]) / 2;
    if (Math.abs(zl) < 0.15 && fract(x / 7) < 0.5) c = PAINT.paintLine;
    if (Math.abs(z - H.road[0] - 0.5) < 0.12 || Math.abs(z - H.road[1] + 0.5) < 0.12) c = PAINT.paintLine;
    for (const s of STREETS) if (Math.abs(x - s) < 3.6 && fract(x / 1.1) < 0.5 && z > H.road[0] + 1 && z < H.road[1] - 1) c = PAINT.paintLine;
  } else if (z < H.walk[1]) {
    c = PAINT.walk;
  } else {
    const onStreet = STREETS.some((s) => Math.abs(x - s) < 4) || TOWN_ROWS.some(([a], r) => r > 0 && z < a && z > TOWN_ROWS[r - 1][1]);
    if (onStreet) c = PAINT.asphalt;
    else {
      const i = streetIndexLeft(x);
      const r = TOWN_ROWS.findIndex(([a, bb]) => z >= a && z <= bb);
      if (i >= 0 && r >= 0 && isPark(i, r)) { c = PAINT.grass; grass = true; }
    }
  }
  const n = valueNoise2d(x * 0.35, z * 0.35, 911) * 0.16 + valueNoise2d(x * 1.7, z * 1.7, 912) * 0.08;
  const k = grass ? 0.86 + n * 1.2 : 0.9 + n;
  out[0] = c[0] * k;
  out[1] = c[1] * k;
  out[2] = c[2] * k;
}

/**
 * 水面起伏：一张可平铺的周期高度图（整数波矢的正弦叠加，相位随机），预先求好斜率；
 * 着色时两层按不同方向随世界秒平移后相加，看着是不规则的碎波而不是条纹。
 */
const RIPPLE_N = 128;
const RIPPLE_M = 26;
const RIPPLE = (() => {
  const h = new Float32Array(RIPPLE_N * RIPPLE_N);
  for (let k = 0; k < 40; k++) {
    const ang = hash1d(k, 1201) * Math.PI * 2;
    const len = 3 + hash1d(k, 1202) * 9;
    const kx = Math.round(Math.cos(ang) * len);
    const kz = Math.round(Math.sin(ang) * len);
    if (kx === 0 && kz === 0) continue;
    const amp = 1 / Math.hypot(kx, kz);
    const ph = hash1d(k, 1203) * Math.PI * 2;
    for (let j = 0; j < RIPPLE_N; j++) {
      for (let i = 0; i < RIPPLE_N; i++) {
        h[j * RIPPLE_N + i] += amp * Math.sin(((kx * i + kz * j) / RIPPLE_N) * Math.PI * 2 + ph);
      }
    }
  }
  const sx = new Float32Array(RIPPLE_N * RIPPLE_N);
  const sz = new Float32Array(RIPPLE_N * RIPPLE_N);
  const cell = RIPPLE_M / RIPPLE_N;
  for (let j = 0; j < RIPPLE_N; j++) {
    for (let i = 0; i < RIPPLE_N; i++) {
      const at = (a, c) => h[((c + RIPPLE_N) % RIPPLE_N) * RIPPLE_N + ((a + RIPPLE_N) % RIPPLE_N)];
      sx[j * RIPPLE_N + i] = (at(i + 1, j) - at(i - 1, j)) / (2 * cell);
      sz[j * RIPPLE_N + i] = (at(i, j + 1) - at(i, j - 1)) / (2 * cell);
    }
  }
  return { sx, sz };
})();

function rippleSlope(x, z, out, o) {
  const u = (x / RIPPLE_M) * RIPPLE_N;
  const v = (z / RIPPLE_M) * RIPPLE_N;
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const fu = u - iu;
  const fv = v - iv;
  const i0 = ((iu % RIPPLE_N) + RIPPLE_N) % RIPPLE_N;
  const j0 = ((iv % RIPPLE_N) + RIPPLE_N) % RIPPLE_N;
  const i1 = (i0 + 1) % RIPPLE_N;
  const j1 = (j0 + 1) % RIPPLE_N;
  const a = j0 * RIPPLE_N;
  const c = j1 * RIPPLE_N;
  const w00 = (1 - fu) * (1 - fv);
  const w10 = fu * (1 - fv);
  const w01 = (1 - fu) * fv;
  const w11 = fu * fv;
  out[o] += RIPPLE.sx[a + i0] * w00 + RIPPLE.sx[a + i1] * w10 + RIPPLE.sx[c + i0] * w01 + RIPPLE.sx[c + i1] * w11;
  out[o + 1] += RIPPLE.sz[a + i0] * w00 + RIPPLE.sz[a + i1] * w10 + RIPPLE.sz[c + i0] * w01 + RIPPLE.sz[c + i1] * w11;
}
const slope = [0, 0];

/**
 * 着色：返回线性 HDR 缓冲。缓冲里每个像素由 id 找三角形、由深度和像素射线重建世界坐标。
 */
function shadeFrame(st, W, H, depth, ids, stat, dyn, shadow, clouds) {
  const out = new Float32Array(W * H * 3);
  const cam = st.cam;
  const f = norm3([cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]]);
  const right = norm3([-f[2], 0, f[0]]);
  const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
  const ty = Math.tan((cam.fov * Math.PI) / 360);
  const tx = ty * ASPECT;
  const p = st.params;
  const tint = hexToLinear(p.shadowTint);
  const tintL = 0.2126 * tint[0] + 0.7152 * tint[1] + 0.0722 * tint[2] || 1;
  const sky = tint.map((v) => (v / tintL) * 0.5);
  const ws = st.worldSec;
  const kun = st.kun;
  const albedo = [0, 0, 0];
  const nStat = stat.count;
  const [ex, ey, ez] = cam.eye;
  for (let y = 0; y < H; y++) {
    const ndy = 1 - ((y + 0.5) / H) * 2;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const o = i * 3;
      const id = ids[i];
      const ndx = ((x + 0.5) / W) * 2 - 1;
      const dx = f[0] + right[0] * ndx * tx + up[0] * ndy * ty;
      const dy = f[1] + right[1] * ndx * tx + up[1] * ndy * ty;
      const dz = f[2] + right[2] * ndx * tx + up[2] * ndy * ty;
      if (id < 0) {
        out[o] = PAINT.seaDeep[0] * 0.7;
        out[o + 1] = PAINT.seaDeep[1] * 0.7;
        out[o + 2] = PAINT.seaDeep[2] * 0.7;
        continue;
      }
      const d = depth[i];
      const px = ex + dx * d;
      const py = ey + dy * d;
      const pz = ez + dz * d;
      const src = id < nStat ? stat : dyn;
      const t = id < nStat ? id : id - nStat;
      const mat = src.mat[t];
      let nx = src.nrm[t * 3];
      let ny = src.nrm[t * 3 + 1];
      let nz = src.nrm[t * 3 + 2];
      albedo[0] = src.rgb[t * 3];
      albedo[1] = src.rgb[t * 3 + 1];
      albedo[2] = src.rgb[t * 3 + 2];
      const aux = src.aux[t];
      let ao = 1;
      let spec = 0;
      let glass = 0;
      if (mat === MAT.LEAF || mat === MAT.KUN) {
        const bl = src.blobs[aux | 0];
        const lx = px - bl[0];
        const ly = py - bl[1];
        const lz = pz - bl[2];
        const la = lx * bl[6] + lz * bl[7];
        const ls = -lx * bl[7] + lz * bl[6];
        // 截面缩放 pr(u) 的旋转体：梯度 = (-pr'/(a·pr), ly/(rb·pr)², ls/(rc·pr)²)。
        const u = clamp(la / bl[3], -0.995, 0.995);
        const pr = Math.max(0.05, fishProfile(u, bl[8]));
        const dpr = (fishProfile(Math.min(0.999, u + 0.01), bl[8]) - fishProfile(Math.max(-0.999, u - 0.01), bl[8])) / 0.02;
        const ga = -dpr / (bl[3] * pr);
        const gs = ls / (bl[5] * bl[5] * pr * pr);
        const gy = ly / (bl[4] * bl[4] * pr * pr);
        nx = ga * bl[6] - gs * bl[7];
        nz = ga * bl[7] + gs * bl[6];
        ny = gy;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        if (mat === MAT.LEAF) {
          const n = valueNoise2d(px * 0.9 + py * 0.5, pz * 0.9, 921);
          const k = 0.8 + n * 0.4;
          albedo[0] *= k; albedo[1] *= k; albedo[2] *= k;
          ao = 0.75 + 0.25 * clamp((ly / bl[4]) * 0.5 + 0.6, 0, 1);
        } else {
          // 鲲背：深石板蓝，只在脊背上稀疏地散着浅色小斑，湿亮。
          const ua = la / bl[3];
          const us = ls / (bl[5] * pr);
          const ridge = ly / (bl[4] * pr);
          const cellA = Math.floor(ua * 22);
          const cellS = Math.floor(us * 4);
          const h = hash2d(cellA, cellS, 931);
          const ca = fract(ua * 22) - 0.25 - 0.5 * hash2d(cellA, cellS, 932);
          const cs = (fract(us * 4) - 0.25 - 0.5 * hash2d(cellA, cellS, 933)) * 0.6;
          if (ridge > 0.3 && h > 0.5 && ca * ca + cs * cs < 0.012 + h * 0.02) {
            albedo[0] = lerp(albedo[0], PAINT.kunSpot[0], 0.6);
            albedo[1] = lerp(albedo[1], PAINT.kunSpot[1], 0.6);
            albedo[2] = lerp(albedo[2], PAINT.kunSpot[2], 0.6);
          }
          const belly = smoothstep(0.2, -0.6, ly / bl[4]);
          albedo[0] = lerp(albedo[0], PAINT.kunDeep[0], belly);
          albedo[1] = lerp(albedo[1], PAINT.kunDeep[1], belly);
          albedo[2] = lerp(albedo[2], PAINT.kunDeep[2], belly);
          spec = 0.22;
        }
      } else if (mat === MAT.FIN) {
        spec = 0.4;
      } else if (mat === MAT.GROUND) {
        groundAlbedo(px, pz, albedo);
      } else if (mat === MAT.WALL) {
        const v = py - HARBOR.landTop;
        const u = Math.abs(nz) > 0.5 ? px : pz;
        ao = 0.68 + 0.32 * smoothstep(0, 6, v);
        const bay = fract(u / 2.7);
        const fl = (v - 0.9) / 3.0;
        const row = fract(fl);
        const acc = src.acc[t];
        if (fl >= 0.35 && py < aux - 0.9 && bay > 0.3 && bay < 0.7 && row > 0.3 && row < 0.8) {
          glass = 1;
        } else if (fl >= 0.35 && py < aux - 0.9 && acc > 0 && row > 0.3 && row < 0.8 && ((bay > 0.2 && bay <= 0.3) || (bay >= 0.7 && bay < 0.8))) {
          const sc = PAINT.shutters[acc];
          albedo[0] = sc[0]; albedo[1] = sc[1]; albedo[2] = sc[2];
        } else if (v > 0.15 && v < 2.5 && bay > 0.22 && bay < 0.78 && hash1d(Math.floor(u / 2.7), 941) < 0.55) {
          glass = 0.8;
        }
      } else if (mat === MAT.TILE) {
        const rowv = fract(py / 0.42);
        const k = (rowv < 0.16 ? 0.78 : 1) * (0.9 + 0.18 * hash2d(Math.floor((px + pz) / 0.7), Math.floor(py / 0.42), 951));
        albedo[0] *= k; albedo[1] *= k; albedo[2] *= k;
      } else if (mat === MAT.FLAT || mat === MAT.CONCRETE) {
        const k = 0.9 + 0.14 * valueNoise2d(px * 0.6, pz * 0.6, 961) + (mat === MAT.CONCRETE && fract(px / 5) < 0.03 ? -0.12 : 0);
        albedo[0] *= k; albedo[1] *= k; albedo[2] *= k;
      } else if (mat === MAT.PIER) {
        const k = fract(pz / 0.7) < 0.12 ? 0.72 : 0.92 + 0.12 * hash1d(Math.floor(pz / 0.7), 971);
        albedo[0] *= k; albedo[1] *= k; albedo[2] *= k;
      } else if (mat === MAT.QUAY) {
        const k = (fract(py / 0.9) < 0.1 || fract((px + pz) / 1.8) < 0.05) ? 0.8 : 0.95;
        albedo[0] *= k; albedo[1] *= k; albedo[2] *= k;
        ao = 0.8;
      } else if (mat === MAT.HULL) {
        const yl = py - aux;
        if (ny > 0.9) {
          albedo[0] = PAINT.deck[0]; albedo[1] = PAINT.deck[1]; albedo[2] = PAINT.deck[2];
        } else if (yl < 0.32) {
          albedo[0] = PAINT.antifoul[0]; albedo[1] = PAINT.antifoul[1]; albedo[2] = PAINT.antifoul[2];
        } else if (yl > 0.92) {
          albedo[0] = PAINT.rail[0]; albedo[1] = PAINT.rail[1]; albedo[2] = PAINT.rail[2];
        }
      } else if (mat === MAT.CABIN) {
        const yl = py - aux;
        if (ny < 0.5 && yl > 1.05 && yl < 1.6) glass = 1;
      } else if (mat === MAT.PERSON) {
        if (py > aux - 0.3) {
          albedo[0] = PAINT.skin[0]; albedo[1] = PAINT.skin[1]; albedo[2] = PAINT.skin[2];
        }
      } else if (mat === MAT.BEACON) {
        const yl = py - HARBOR.moleTop;
        if (fract(yl / 3.5) < 0.42 && yl > 1) {
          albedo[0] = PAINT.beaconBand[0]; albedo[1] = PAINT.beaconBand[1]; albedo[2] = PAINT.beaconBand[2];
        }
      }

      let vis = 1;
      const cl = cloudAt(clouds, px, pz);
      if (mat === MAT.WATER) {
        // 水：浅处绿松石、港内湖蓝、外海钴蓝；几道涌浪的斜率只调亮暗，太阳在镜头背后看不到镜面高光。
        const sd = shoreDistance(px, pz);
        const inside = inRect(px, pz, HARBOR.basin);
        const far = smoothstep(0, 170, -84 - pz);
        let br = inside ? PAINT.seaBasin : PAINT.seaMid;
        const sh = 1 - smoothstep(1, 14, sd);
        const c0 = lerp(br[0], PAINT.seaShallow[0], sh);
        const c1 = lerp(br[1], PAINT.seaShallow[1], sh);
        const c2 = lerp(br[2], PAINT.seaShallow[2], sh);
        let wr = lerp(c0, PAINT.seaDeep[0], far);
        let wg = lerp(c1, PAINT.seaDeep[1], far);
        let wb = lerp(c2, PAINT.seaDeep[2], far);
        slope[0] = 0;
        slope[1] = 0;
        rippleSlope(px + ws * 0.55, pz - ws * 0.3, slope, 0);
        rippleSlope(px * 0.61 - ws * 0.35, pz * 0.61 + ws * 0.5, slope, 0);
        const sxs = slope[0] * 0.05;
        const szs = slope[1] * 0.05;
        const wn = Math.hypot(sxs, 1, szs);
        const wnx = -sxs / wn;
        const wny = 1 / wn;
        const wnz = -szs / wn;
        const facing = wnx * SUN_DIR[0] + wny * SUN_DIR[1] + wnz * SUN_DIR[2];
        const ripple = 0.86 + 0.9 * (facing - SUN_DIR[1]);
        const mottle = 0.9 + 0.2 * cloudAt(clouds, px * 0.37 + 900, pz * 0.37 + 700);
        vis = sunVisibility(shadow, px, py, pz, 0.3) * cl;
        const lit = (0.52 + 0.48 * vis) * ripple * mottle;
        // 鲲在水下的暗影：沿身轴的椭圆，边缘柔。
        if (kun.shade > 0) {
          const rx = px - kun.x;
          const rz = pz - kun.z;
          const la = (rx * kun.hx + rz * kun.hz) / (KUN.a * 1.06);
          const ls = (-rx * kun.hz + rz * kun.hx) / (KUN.c * 1.15);
          const e = la * la + ls * ls;
          const m = (1 - smoothstep(0.45, 1.0, e)) * kun.shade * (0.78 - 0.3 * kun.rise);
          wr = lerp(wr, PAINT.kunDeep[0], m);
          wg = lerp(wg, PAINT.kunDeep[1], m);
          wb = lerp(wb, PAINT.kunDeep[2], m);
        }
        // 贴着堤岸的一道碎浪白线。
        const foam = (1 - smoothstep(0.2, 1.4, sd)) * smoothstep(0.35, 0.65, foamNoise(px * 0.8 + ws * 0.4, pz * 0.8, 981));
        const fres = 0.03 + 0.25 * (1 - Math.max(0, -(dx * wnx + dy * wny + dz * wnz) / Math.hypot(dx, dy, dz))) ** 4;
        const gain = 1.55 * EXPOSURE;
        out[o] = (lerp(wr * lit, PAINT.sky[0], fres) + foam * 0.7) * gain;
        out[o + 1] = (lerp(wg * lit, PAINT.sky[1], fres) + foam * 0.7) * gain;
        out[o + 2] = (lerp(wb * lit, PAINT.sky[2], fres) + foam * 0.72) * gain;
        continue;
      }
      const ndl = nx * SUN_DIR[0] + ny * SUN_DIR[1] + nz * SUN_DIR[2];
      if (ndl > 0) vis = sunVisibility(shadow, px, py, pz, 0.18 + 0.35 * (1 - ndl)) * cl;
      const sun = ndl > 0 ? ndl * vis : 0;
      const skyK = (0.62 + 0.38 * ny) * ao;
      const bounceK = (0.5 - 0.5 * ny) * ao;
      let rr = albedo[0] * (SUN_RGB[0] * sun + sky[0] * skyK + BOUNCE_RGB[0] * bounceK);
      let gg = albedo[1] * (SUN_RGB[1] * sun + sky[1] * skyK + BOUNCE_RGB[1] * bounceK);
      let bb = albedo[2] * (SUN_RGB[2] * sun + sky[2] * skyK + BOUNCE_RGB[2] * bounceK);
      if (glass > 0) {
        // 玻璃：深色底子映一点天空。
        const g = glass;
        rr = lerp(rr, PAINT.glass[0] * 0.6 + PAINT.sky[0] * 0.16, g);
        gg = lerp(gg, PAINT.glass[1] * 0.6 + PAINT.sky[1] * 0.16, g);
        bb = lerp(bb, PAINT.glass[2] * 0.6 + PAINT.sky[2] * 0.16, g);
      }
      if (spec > 0 && sun > 0) {
        const vl = Math.hypot(dx, dy, dz);
        const hx = SUN_DIR[0] - dx / vl;
        const hy = SUN_DIR[1] - dy / vl;
        const hz = SUN_DIR[2] - dz / vl;
        const hl = Math.hypot(hx, hy, hz);
        const s = Math.max(0, (nx * hx + ny * hy + nz * hz) / hl) ** 18 * spec * vis;
        rr += s * SUN_RGB[0];
        gg += s * SUN_RGB[1];
        bb += s * SUN_RGB[2];
      }
      out[o] = rr * EXPOSURE;
      out[o + 1] = gg * EXPOSURE;
      out[o + 2] = bb * EXPOSURE;
    }
  }
  return out;
}

function norm3(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

// ---------------------------------------------------------------- 水面贴花：船尾浪、鲲的浪圈、喷气

/** 在已着色的缓冲上叠船尾浪与浪圈：按像素重建水面点，再用解析式算浪花透明度。 */
function overlayFoam(st, W, H, depth, hdr) {
  const cam = st.cam;
  const f = norm3([cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]]);
  const right = norm3([-f[2], 0, f[0]]);
  const up = [right[1] * f[2] - right[2] * f[1], right[2] * f[0] - right[0] * f[2], right[0] * f[1] - right[1] * f[0]];
  const ty = Math.tan((cam.fov * Math.PI) / 360);
  const tx = ty * ASPECT;
  const vp = viewProjOf(cam);
  const wakes = st.fleet.filter((b) => b.pace > 0.04 && b.z > -330).map((b) => ({
    sx: b.x - b.hx * 5.2,
    sz: b.z - b.hz * 5.2,
    hx: b.hx,
    hz: b.hz,
    len: 10 + 16 * b.pace,
    pace: b.pace,
  }));
  const k = st.kun;
  const ring = k.rise > 0.01;
  const wlA = KUN.a * Math.sqrt(Math.max(0, 1 - ((k.cy) / KUN.b) ** 2));
  const wlC = KUN.c * Math.sqrt(Math.max(0, 1 - ((k.cy) / KUN.b) ** 2));
  const ringR = 14 + Math.max(0, k.ringAge) * 9;
  const ringAlpha = ring ? clamp(1 - Math.max(0, k.ringAge) / 3.4, 0, 1) : 0;
  // 每个贴花的屏幕包围盒，免得整屏都算。
  const boxes = [];
  const addBox = (pts, kind, data) => {
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
    for (const [x, z] of pts) {
      const cw = vp[3] * x + vp[11] * z + vp[15];
      if (cw < 0.5) return;
      const sx = ((vp[0] * x + vp[8] * z + vp[12]) / cw * 0.5 + 0.5) * W;
      const sy = (0.5 - (vp[1] * x + vp[9] * z + vp[13]) / cw * 0.5) * H;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    boxes.push({ x0: Math.max(0, Math.floor(x0) - 2), x1: Math.min(W - 1, Math.ceil(x1) + 2), y0: Math.max(0, Math.floor(y0) - 2), y1: Math.min(H - 1, Math.ceil(y1) + 2), kind, data });
  };
  for (const w of wakes) {
    const half = w.len * 0.36 + 2;
    const sideX = -w.hz;
    const sideZ = w.hx;
    const back = [w.sx - w.hx * w.len, w.sz - w.hz * w.len];
    addBox([[w.sx + sideX * 3, w.sz + sideZ * 3], [w.sx - sideX * 3, w.sz - sideZ * 3], [back[0] + sideX * half, back[1] + sideZ * half], [back[0] - sideX * half, back[1] - sideZ * half]], 'wake', w);
  }
  if (ring && ringAlpha > 0) {
    const R = Math.max(ringR + 4, wlA + 6);
    addBox([[k.x - R, k.z - R], [k.x + R, k.z - R], [k.x + R, k.z + R], [k.x - R, k.z + R]], 'ring', null);
  }
  const tan = Math.tan((19.5 * Math.PI) / 180);
  for (const bx of boxes) {
    for (let y = bx.y0; y <= bx.y1; y++) {
      const ndy = 1 - ((y + 0.5) / H) * 2;
      for (let x = bx.x0; x <= bx.x1; x++) {
        const ndx = ((x + 0.5) / W) * 2 - 1;
        const dx = f[0] + right[0] * ndx * tx + up[0] * ndy * ty;
        const dy = f[1] + right[1] * ndx * tx + up[1] * ndy * ty;
        const dz = f[2] + right[2] * ndx * tx + up[2] * ndy * ty;
        if (dy >= 0) continue;
        const tw = -cam.eye[1] / dy;
        const i = y * W + x;
        if (tw > depth[i] + 0.4) continue;
        const px = cam.eye[0] + dx * tw;
        const pz = cam.eye[2] + dz * tw;
        let a = 0;
        if (bx.kind === 'wake') {
          const w = bx.data;
          const rx = px - w.sx;
          const rz = pz - w.sz;
          const along = -(rx * w.hx + rz * w.hz);
          if (along < -1 || along > w.len) continue;
          const side = Math.abs(-rx * w.hz + rz * w.hx);
          const fade = 1 - along / w.len;
          const arm = Math.exp(-(((side - along * tan) / (0.9 + along * 0.06)) ** 2)) * fade * fade;
          const churn = Math.exp(-((side / (1.2 + along * 0.08)) ** 2)) * clamp(1 - along / (w.len * 0.7), 0, 1);
          a = clamp(arm * 0.55 + churn * 0.85, 0, 1) * w.pace;
          a *= smoothstep(0.3, 0.68, foamNoise(px * 0.9, pz * 0.9, 991));
        } else {
          const rx = px - k.x;
          const rz = pz - k.z;
          const la = rx * k.hx + rz * k.hz;
          const ls = -rx * k.hz + rz * k.hx;
          const e = Math.sqrt((la / Math.max(1, wlA)) ** 2 + (ls / Math.max(1, wlC)) ** 2);
          const hug = wlA > 1 ? Math.exp(-(((e - 1.05) / 0.12) ** 2)) * 0.95 : 0;
          const dist = Math.hypot(rx, rz) * (1 + 0.16 * (foamNoise(Math.atan2(rz, rx) * 2.5, 3.5, 995) - 0.5));
          const wave = Math.exp(-(((dist - ringR) / 2.8) ** 2)) * ringAlpha * 0.75;
          a = clamp(hug + wave, 0, 1) * smoothstep(0.25, 0.66, foamNoise(px * 0.7, pz * 0.7, 993));
        }
        if (a <= 0.01) continue;
        const o = i * 3;
        hdr[o] = lerp(hdr[o], PAINT.foam[0] * 1.45, a);
        hdr[o + 1] = lerp(hdr[o + 1], PAINT.foam[1] * 1.45, a);
        hdr[o + 2] = lerp(hdr[o + 2], PAINT.foam[2] * 1.5, a);
      }
    }
  }
}

/** 喷气：一团团白雾从鲲头顶升起散开，画成软边圆盘，按圆心深度做遮挡。 */
function overlaySpout(st, W, H, depth, hdr) {
  const k = st.kun;
  if (k.spoutAge <= 0) return;
  const vp = viewProjOf(st.cam);
  const headX = k.x + k.hx * KUN.a * 0.62;
  const headZ = k.z + k.hz * KUN.a * 0.62;
  // 两股斜向上的水雾柱（V 字），每团按出发时刻错开，越老越高越散越淡。
  for (let n = 0; n < 32; n++) {
    const age = k.spoutAge - n * 0.02;
    if (age <= 0) continue;
    const side = n % 2 === 0 ? 1 : -1;
    const rise = Math.min(1, age / 0.7);
    const lift = (11 + hash1d(n, 1002) * 5) * (1 - (1 - rise) ** 2);
    const spread = lift * (0.22 + 0.16 * hash1d(n, 1004)) * side;
    const drift = age * age * 1.6;
    const wx = headX - k.hz * spread + (hash1d(n, 1001) - 0.5) * drift * 3 + age * 1.4;
    const wy = k.top + 0.6 + lift + (hash1d(n, 1005) - 0.5) * drift * 2;
    const wz = headZ + k.hx * spread + (hash1d(n, 1003) - 0.5) * drift * 3 - age * 0.5;
    const rad = 1.6 + age * 3.4;
    const alpha = 0.5 * (1 - smoothstep(0.55, 1.3, age)) * smoothstep(0, 0.06, age);
    if (alpha <= 0.01) continue;
    const cw = vp[3] * wx + vp[7] * wy + vp[11] * wz + vp[15];
    if (cw < 0.5) continue;
    const sx = ((vp[0] * wx + vp[4] * wy + vp[8] * wz + vp[12]) / cw * 0.5 + 0.5) * W;
    const sy = (0.5 - (vp[1] * wx + vp[5] * wy + vp[9] * wz + vp[13]) / cw * 0.5) * H;
    const rp = (rad * vp[5] * H * 0.5) / cw;
    const ci = Math.round(clamp(sy, 0, H - 1)) * W + Math.round(clamp(sx, 0, W - 1));
    if (cw > depth[ci] + 2) continue;
    for (let y = Math.max(0, Math.floor(sy - rp)); y <= Math.min(H - 1, Math.ceil(sy + rp)); y++) {
      for (let x = Math.max(0, Math.floor(sx - rp)); x <= Math.min(W - 1, Math.ceil(sx + rp)); x++) {
        const q = Math.hypot(x + 0.5 - sx, y + 0.5 - sy) / rp;
        if (q >= 1) continue;
        const a = alpha * (1 - q * q);
        const o = (y * W + x) * 3;
        hdr[o] = lerp(hdr[o], 2.1, a);
        hdr[o + 1] = lerp(hdr[o + 1], 2.15, a);
        hdr[o + 2] = lerp(hdr[o + 2], 2.25, a);
      }
    }
  }
}

// ---------------------------------------------------------------- 色调映射

/** 肩部压缩只看最亮通道再等比缩放，保住漆色的色相和饱和度。 */
function toDisplay(hdr, W, H, ss) {
  const OW = W / ss;
  const OH = H / ss;
  const out = new Uint8ClampedArray(OW * OH * 4);
  const inv = 1 / (ss * ss);
  for (let y = 0; y < OH; y++) {
    for (let x = 0; x < OW; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let j = 0; j < ss; j++) {
        for (let i = 0; i < ss; i++) {
          const o = ((y * ss + j) * W + x * ss + i) * 3;
          let cr = hdr[o];
          let cg = hdr[o + 1];
          let cb = hdr[o + 2];
          const m = Math.max(cr, cg, cb);
          if (m > 0.78) {
            const k = (0.78 + 0.22 * (1 - Math.exp(-(m - 0.78) / 0.22))) / m;
            cr *= k; cg *= k; cb *= k;
          }
          r += cr; g += cg; b += cb;
        }
      }
      const q = (y * OW + x) * 4;
      out[q] = enc(r * inv);
      out[q + 1] = enc(g * inv);
      out[q + 2] = enc(b * inv);
      out[q + 3] = 255;
    }
  }
  return out;
}

function downDepth(depth, W, H, ss) {
  if (ss === 1) return depth;
  const OW = W / ss;
  const OH = H / ss;
  const out = new Float32Array(OW * OH);
  for (let y = 0; y < OH; y++) {
    for (let x = 0; x < OW; x++) {
      let m = Infinity;
      for (let j = 0; j < ss; j++) for (let i = 0; i < ss; i++) m = Math.min(m, depth[(y * ss + j) * W + x * ss + i]);
      out[y * OW + x] = m;
    }
  }
  return out;
}

/** 渲一帧原始画面（还没过清晰带与调色）：返回 sRGB RGBA 与输出分辨率的深度。 */
export function renderScene(st, W, H, ss = 1) {
  const RW = W * ss;
  const RH = H * ss;
  const stat = harbor();
  const dyn = buildActors(st);
  const vp = viewProjOf(st.cam);
  const depth = new Float32Array(RW * RH).fill(Infinity);
  const ids = new Int32Array(RW * RH).fill(-1);
  rasterView(stat, 0, vp, RW, RH, depth, ids);
  rasterView(dyn, stat.count, vp, RW, RH, depth, ids);
  const shadow = shadowMapFor(dyn);
  const clouds = cloudGrid(st.worldSec);
  const hdr = shadeFrame(st, RW, RH, depth, ids, stat, dyn, shadow, clouds);
  overlayFoam(st, RW, RH, depth, hdr);
  overlaySpout(st, RW, RH, depth, hdr);
  return { rgba: toDisplay(hdr, RW, RH, ss), depth: downDepth(depth, RW, RH, ss) };
}

// ---------------------------------------------------------------- 清晰带模糊与微缩调色

/** 屏幕清晰带的模糊半径（像素，带符号）：带内为 0，带外随距离加深；上方为正（背景）、下方为负（前景）。 */
export function bandCoc(yNorm, center, half, maxPx, H) {
  const dy = yNorm - center;
  const out = Math.max(0, Math.abs(dy) - half) / 0.5;
  if (out === 0) return 0;
  return (dy < 0 ? 1 : -1) * maxPx * (H / 720) * out ** 1.25;
}

/** 物理景深一项：离对焦距离越远越糊（米 → 像素）。 */
const APERTURE = 5200;
function depthCoc(d, focus, H) {
  if (!Number.isFinite(d)) return 0;
  return APERTURE * (H / 720) * (1 / focus - 1 / d);
}
const BAND_WEIGHT = 0.72;

/** 可变半径盒式模糊（横向），用前缀和做到每像素常数代价；半径小于 0.3 像素原样保留。 */
function boxPassRows(src, dst, rad, W, H) {
  const pre = new Float64Array((W + 1) * 3);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const s = (row + x) * 3;
      pre[(x + 1) * 3] = pre[x * 3] + src[s];
      pre[(x + 1) * 3 + 1] = pre[x * 3 + 1] + src[s + 1];
      pre[(x + 1) * 3 + 2] = pre[x * 3 + 2] + src[s + 2];
    }
    for (let x = 0; x < W; x++) {
      const r = rad[row + x];
      const s = (row + x) * 3;
      if (r < 0.3) {
        dst[s] = src[s]; dst[s + 1] = src[s + 1]; dst[s + 2] = src[s + 2];
        continue;
      }
      const a = Math.max(0, x - r);
      const b = Math.min(W, x + 1 + r);
      const ia = Math.floor(a);
      const ib = Math.min(W - 1, Math.floor(b));
      const fa = a - ia;
      const fb = b - ib;
      const n = 1 / (b - a);
      for (let c = 0; c < 3; c++) {
        const sa = pre[ia * 3 + c] + fa * src[(row + ia) * 3 + c];
        const sb = b >= W ? pre[W * 3 + c] : pre[ib * 3 + c] + fb * src[(row + ib) * 3 + c];
        dst[s + c] = (sb - sa) * n;
      }
    }
  }
}

function boxPassCols(src, dst, rad, W, H) {
  const pre = new Float64Array((H + 1) * 3);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      const s = (y * W + x) * 3;
      pre[(y + 1) * 3] = pre[y * 3] + src[s];
      pre[(y + 1) * 3 + 1] = pre[y * 3 + 1] + src[s + 1];
      pre[(y + 1) * 3 + 2] = pre[y * 3 + 2] + src[s + 2];
    }
    for (let y = 0; y < H; y++) {
      const r = rad[y * W + x];
      const s = (y * W + x) * 3;
      if (r < 0.3) {
        dst[s] = src[s]; dst[s + 1] = src[s + 1]; dst[s + 2] = src[s + 2];
        continue;
      }
      const a = Math.max(0, y - r);
      const b = Math.min(H, y + 1 + r);
      const ia = Math.floor(a);
      const ib = Math.min(H - 1, Math.floor(b));
      const fa = a - ia;
      const fb = b - ib;
      const n = 1 / (b - a);
      for (let c = 0; c < 3; c++) {
        const sa = pre[ia * 3 + c] + fa * src[(ia * W + x) * 3 + c];
        const sb = b >= H ? pre[H * 3 + c] : pre[ib * 3 + c] + fb * src[(ib * W + x) * 3 + c];
        dst[s + c] = (sb - sa) * n;
      }
    }
  }
}

/**
 * 对一帧 sRGB 画面做清晰带模糊与微缩调色。depth 给出时把物理景深按 28 % 混进去。
 * 三遍可变盒式模糊近似高斯，标准差取模糊半径的一半。
 */
export function miniatureFinish(rgba, W, H, st, depth = null) {
  const p = st.params;
  const N = W * H;
  const lin = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    lin[i * 3] = DECODE[rgba[i * 4]];
    lin[i * 3 + 1] = DECODE[rgba[i * 4 + 1]];
    lin[i * 3 + 2] = DECODE[rgba[i * 4 + 2]];
  }
  const rad = new Float32Array(N);
  const cap = p.blurMax * (H / 720) * 1.15;
  for (let y = 0; y < H; y++) {
    const band = bandCoc((y + 0.5) / H, st.band.center, st.band.half, p.blurMax, H);
    for (let x = 0; x < W; x++) {
      let c = band;
      if (depth) c = lerp(depthCoc(depth[y * W + x], st.band.focusDist, H), band, BAND_WEIGHT);
      rad[y * W + x] = Math.min(cap, Math.abs(c)) * 0.5;
    }
  }
  const tmp = new Float32Array(N * 3);
  for (let pass = 0; pass < 3; pass++) {
    boxPassRows(lin, tmp, rad, W, H);
    boxPassCols(tmp, lin, rad, W, H);
  }
  // 调色：饱和度、柔和的 S 形对比、暖高光、阴影推向 shadowTint、暗角。
  const tint = hexToLinear(p.shadowTint).map(enc);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0; y < H; y++) {
    const vy = ((y + 0.5) / H - 0.5);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const vx = ((x + 0.5) / W - 0.5) * 1.2;
      const vig = 1 - 0.3 * smoothstep(0.32, 0.78, Math.hypot(vx, vy));
      let r = enc(lin[i * 3]) / 255;
      let g = enc(lin[i * 3 + 1]) / 255;
      let b = enc(lin[i * 3 + 2]) / 255;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * p.saturation;
      g = l + (g - l) * p.saturation;
      b = l + (b - l) * p.saturation;
      r = lerp(r, smoothstep(0, 1, r), 0.3);
      g = lerp(g, smoothstep(0, 1, g), 0.3);
      b = lerp(b, smoothstep(0, 1, b), 0.3);
      const hi = smoothstep(0.55, 1, l);
      r *= 1 + 0.05 * hi;
      b *= 1 - 0.06 * hi;
      const lo = (1 - smoothstep(0.05, 0.45, l)) * 0.1;
      r = lerp(r, (tint[0] / 255) * l * 1.6, lo);
      g = lerp(g, (tint[1] / 255) * l * 1.6, lo);
      b = lerp(b, (tint[2] / 255) * l * 1.6, lo);
      out[i * 4] = clamp(r * vig, 0, 1) * 255;
      out[i * 4 + 1] = clamp(g * vig, 0, 1) * 255;
      out[i * 4 + 2] = clamp(b * vig, 0, 1) * 255;
      out[i * 4 + 3] = rgba[i * 4 + 3];
    }
  }
  return out;
}

/** 测试与离线用：渲一帧完整画面（场景 + 清晰带 + 调色，不含片名与读数）。 */
export function renderFrame(st, W, H, ss = 1) {
  const { rgba, depth } = renderScene(st, W, H, ss);
  return miniatureFinish(rgba, W, H, st, depth);
}

// ---------------------------------------------------------------- 片名与读数

/** 片名用画布仿射变换写在东防波堤顶面上：字头朝北（画面上方），两个字按拍显影。 */
function paintTitle(ctx, W, H, st) {
  const g = st.title.glyphs;
  if (g[0] <= 0.001 && g[1] <= 0.001) return;
  const vp = viewProjOf(st.cam);
  const proj = (x, y, z) => {
    const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
    return [((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw * 0.5 + 0.5) * W, (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw * 0.5) * H];
  };
  const [x0, x1, z0, z1] = HARBOR.title;
  const y = HARBOR.moleTop + 0.02;
  const tl = proj(x0, y, z0);
  const tr = proj(x1, y, z0);
  const bl = proj(x0, y, z1);
  const BW = 400;
  const BH = 110;
  ctx.save();
  ctx.setTransform((tr[0] - tl[0]) / BW, (tr[1] - tl[1]) / BW, (bl[0] - tl[0]) / BH, (bl[1] - tl[1]) / BH, tl[0], tl[1]);
  ctx.font = '400 104px "MaShanZheng"';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const chars = [...SCREEN_TEXT.title];
  chars.forEach((ch, i) => {
    if (g[i] <= 0.001) return;
    ctx.globalAlpha = 0.88 * g[i];
    ctx.fillStyle = '#1D3766';
    ctx.fillText(ch, BW * (0.3 + 0.4 * i), BH * 0.54 + (1 - g[i]) * 10);
  });
  ctx.restore();
}

/** 左上角钟表与倍率读数，取港口告示牌的样子：深蓝底、内白线。 */
function drawReadout(ctx, W, H, st) {
  const k = H / 720;
  const x = Math.round(30 * k);
  const y = Math.round(28 * k);
  const w = Math.round(212 * k);
  const h = Math.round(96 * k);
  ctx.save();
  ctx.fillStyle = 'rgba(14, 42, 74, 0.82)';
  roundRect(ctx, x, y, w, h, 10 * k);
  ctx.fill();
  ctx.strokeStyle = 'rgba(246, 243, 232, 0.9)';
  ctx.lineWidth = 2 * k;
  roundRect(ctx, x + 5 * k, y + 5 * k, w - 10 * k, h - 10 * k, 7 * k);
  ctx.stroke();
  ctx.fillStyle = '#F6F3E8';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.font = `500 ${Math.round(40 * k)}px "Barlow"`;
  ctx.fillText(st.hud.hm, x + 20 * k, y + 50 * k);
  const hmW = ctx.measureText(st.hud.hm).width;
  ctx.font = `400 ${Math.round(22 * k)}px "Barlow"`;
  ctx.fillStyle = 'rgba(246, 243, 232, 0.75)';
  ctx.fillText(st.hud.sec, x + 26 * k + hmW, y + 50 * k);
  // 倍率：琥珀色是快进，绿色是实速；「×」用两笔画出。
  const col = st.hud.realTime ? '#62D68E' : '#F4B63F';
  const cx = x + 28 * k;
  const cy = y + 72 * k;
  ctx.strokeStyle = col;
  ctx.lineWidth = 2.6 * k;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx - 6 * k, cy - 6 * k);
  ctx.lineTo(cx + 6 * k, cy + 6 * k);
  ctx.moveTo(cx + 6 * k, cy - 6 * k);
  ctx.lineTo(cx - 6 * k, cy + 6 * k);
  ctx.stroke();
  ctx.fillStyle = col;
  ctx.font = `500 ${Math.round(26 * k)}px "Barlow"`;
  ctx.fillText(String(st.hud.rate), cx + 14 * k, cy + 9 * k);
  // 速度条：对数刻度，满格是开片的倍率。
  const bx = x + 96 * k;
  const bw = w - 120 * k;
  const fill = Math.log(Math.max(1, st.rate)) / Math.log(Math.max(2, st.params.lapseRate));
  ctx.fillStyle = 'rgba(246, 243, 232, 0.22)';
  ctx.fillRect(bx, cy - 3 * k, bw, 6 * k);
  ctx.fillStyle = col;
  ctx.fillRect(bx, cy - 3 * k, Math.max(3 * k, bw * clamp(fill, 0, 1)), 6 * k);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------- 卡接口

/** 宿主出片时的超采样倍数：清晰带里的边缘要干净，带外反正会糊。 */
export const SUPERSAMPLE = 2;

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
      // renderCanvas 已在出读数之前做完清晰带与调色，宿主不要再对整帧跑 process。
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        const { styleState } = evaluate(ctx, resolved, frame, sub);
        return miniatureFinish(rgba, w, h, styleState, null);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        const { rgba, depth } = renderScene(st, W, H, SUPERSAMPLE);
        if (!image || image.width !== W || image.height !== H) image = ctx2d.createImageData(W, H);
        image.data.set(rgba);
        ctx2d.putImageData(image, 0, 0);
        paintTitle(ctx2d, W, H, st);
        const raw = ctx2d.getImageData(0, 0, W, H).data;
        image.data.set(miniatureFinish(raw, W, H, st, depth));
        ctx2d.putImageData(image, 0, 0);
        drawReadout(ctx2d, W, H, st);
      },
    },
    dispose() {
      image = null;
    },
  };
}
