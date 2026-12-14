// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 iso-infographic 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/iso-infographic/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { projectIsometric } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutBack, easeOutCubic, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BOARD_BASE,
  BOARD_HALF,
  COAST_X,
  DECK_Y,
  FISHING_GROUND,
  FLEET_TOTAL,
  HARBOR,
  ISLET,
  LAMP_TOP,
  LIGHT_KM,
  SEA_KM,
  SEA_Y,
  TOWER_X,
  boatPose,
  cubePose,
  evaluate,
  harborPlan,
  pierTipX,
  towerTop,
} from './evaluate.mjs';

// 屏上文字白名单：只用仓库 fonts/ 子集里有的字（自测逐字核对）；等号和斜线用线条画。
export const ON_SCREEN = Object.freeze({
  sans: Object.freeze(['导航', '远洋', '已回', '未回', '回航', '概念样片']),
  latin: Object.freeze(['km', '.']),
  brush: Object.freeze(['北冥']),
});
export const fmtKm = (v) => Math.max(0, v).toFixed(1);
export const fmtCount = (n) => String(Math.max(0, Math.round(n)));

const F_TITLE = (px = 16) => `600 ${px}px "NotoSansSC"`;
const F_NUM = (px = 30, w = 400) => `${w} ${px}px "Barlow"`;
const F_BRUSH = (px) => `400 ${px}px "MaShanZheng"`;

// —— 颜色：纸底、墨、七种各管一件事的色相 ——
const PAPER = [237, 234, 226];
const CARD_FILL = [248, 246, 240];
const INK = [30, 36, 50];
const SEA = [56, 118, 164];
const SEA_BANDS = [[78, 140, 182], [54, 110, 152], [40, 86, 126]];
const QUAY = [214, 207, 190];
const STREET = [198, 192, 176];
const PARCEL = [216, 219, 198];
const PIER_STONE = [180, 172, 156];
const JADE = [106, 154, 114];
const PINE = [70, 122, 90];
const SOIL = [[182, 150, 112], [154, 120, 86], [122, 92, 66]];
const ROCK = [152, 152, 146];
const TOWER_WHITE = [244, 242, 236];
const SLATE = [74, 86, 106];
const LAMP = [252, 238, 196];
const CABIN = [240, 236, 226];
const HOUSES = [[236, 231, 220], [214, 205, 188], [186, 199, 209], [226, 213, 199]];
const RAFT_WOOD = [196, 170, 124];
// 每块 3×3 格、边长 6.3，放在相邻两条航道之间的斜带里（自测核对不挡船）
export const RAFTS = Object.freeze([[-56, -37], [-48, -28], [-56, -11], [-48, -2.5]]);
export const RAFT_SIZE = 6.3;
const LIFT = [255, 251, 242];
const SHADE = [24, 30, 56];

const blend = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const css = (c, a = 1) => (a >= 1
  ? `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
  : `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a.toFixed(3)})`);
export const luma = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/** 一个底色出三档：顶面提亮偏暖，右面压暗偏冷，左面原色。 */
export function threeTone(rgb) {
  return Object.freeze({ top: blend(rgb, LIFT, 0.17), side: rgb.slice(), deep: blend(rgb, SHADE, 0.27) });
}
export const PALETTE = Object.freeze({
  sea: SEA, quay: QUAY, parcel: PARCEL, pier: PIER_STONE, jade: JADE, pine: PINE, rock: ROCK,
  white: TOWER_WHITE, slate: SLATE, lamp: LAMP, cabin: CABIN, house0: HOUSES[0], house1: HOUSES[1],
  house2: HOUSES[2], house3: HOUSES[3], soil0: SOIL[0], soil1: SOIL[1], soil2: SOIL[2],
});
const T = Object.fromEntries(Object.entries(PALETTE).map(([k, v]) => [k, threeTone(v)]));
const HOUSE_T = HOUSES.map(threeTone);

/** 褪色：按亮度换成偏暖的灰，再往纸色靠一点，退到背景里。 */
function fadeTone(rgb, d) {
  if (d <= 0) return rgb;
  const l = luma(rgb);
  const grey = blend([l + 7, l + 3, l - 5], PAPER, 0.45);
  return blend(rgb, grey, d);
}

// 俯角取 atan(1/√2)，三根轴投到屏上一样长、水平轴各偏 30°。
const ISO_PITCH = (Math.atan(Math.SQRT1_2) * 180) / Math.PI;

/** 真等角投影：只由世界中心和每单位像素数决定，轴向永远不变。 */
export function makeView(cam, W, H) {
  const k = cam.k;
  const o = projectIsometric([cam.x, cam.y ?? 0, cam.z], { scale: k, pitchDeg: ISO_PITCH });
  const opt = { cx: W / 2 - o.x, cy: H / 2 - o.y, scale: k, pitchDeg: ISO_PITCH };
  const P = (x, y, z) => {
    const q = projectIsometric([x, y, z], opt);
    return [q.x, q.y];
  };
  return { k, W, H, P };
}

// —— 面片生成：每个可见面按法线取三档色之一 ——
function boxFaces(P, x0, y0, z0, sx, sy, sz, tone) {
  const x1 = x0 + sx;
  const y1 = y0 + sy;
  const z1 = z0 + sz;
  return [
    { pts: [P(x1, y0, z0), P(x1, y0, z1), P(x1, y1, z1), P(x1, y1, z0)], rgb: tone.deep },
    { pts: [P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], rgb: tone.side },
    { pts: [P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1)], rgb: tone.top },
  ];
}

function prismFaces(P, foot, y0, h, tone) {
  const n = foot.length;
  let cx = 0;
  let cz = 0;
  for (const [x, z] of foot) {
    cx += x;
    cz += z;
  }
  cx /= n;
  cz /= n;
  const y1 = y0 + h;
  const faces = [];
  for (let i = 0; i < n; i++) {
    const a = foot[i];
    const b = foot[(i + 1) % n];
    let nx = b[1] - a[1];
    let nz = a[0] - b[0];
    if (nx * ((a[0] + b[0]) / 2 - cx) + nz * ((a[1] + b[1]) / 2 - cz) < 0) {
      nx = -nx;
      nz = -nz;
    }
    if (nx + nz <= 1e-9) continue;
    faces.push({ pts: [P(a[0], y0, a[1]), P(b[0], y0, b[1]), P(b[0], y1, b[1]), P(a[0], y1, a[1])], rgb: nx > nz ? tone.deep : tone.side });
  }
  faces.push({ pts: foot.map(([x, z]) => P(x, y1, z)), rgb: tone.top });
  return faces;
}

function ring(cx, cz, r, n, rot = 0) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i * TAU) / n;
    pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]);
  }
  return pts;
}

function coneFaces(P, cx, cz, r, n, y0, h, tone, rot = 0) {
  const base = ring(cx, cz, r, n, rot);
  const apex = P(cx, y0 + h, cz);
  const faces = [];
  for (let i = 0; i < n; i++) {
    const a = base[i];
    const b = base[(i + 1) % n];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const fx = cx - a[0];
    const fz = cz - a[1];
    // 法线 = (b-a) × (apex-a)，再翻到朝外
    let nx = -ez * h;
    let ny = ez * fx - ex * fz;
    let nz = ex * h;
    if (nx * ((a[0] + b[0]) / 2 - cx) + nz * ((a[1] + b[1]) / 2 - cz) < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    if (nx + ny + nz <= 1e-9) continue;
    faces.push({ pts: [P(a[0], y0, a[1]), P(b[0], y0, b[1]), apex], rgb: nx > nz ? tone.deep : tone.side });
  }
  return faces;
}

// —— 船：船体、驾驶舱、桅杆三件，按船头朝向摆放 ——
const HULL = [[-1.2, -0.6], [0.62, -0.6], [1.25, 0], [0.62, 0.6], [-1.2, 0.6]];
const WHEELHOUSE = [[-0.95, -0.42], [-0.15, -0.42], [-0.15, 0.42], [-0.95, 0.42]];
const MAST = [[0.28, -0.07], [0.42, -0.07], [0.42, 0.07], [0.28, 0.07]];

function boatFaces(P, pose, hullTone) {
  const c = Math.cos(pose.yaw);
  const s = Math.sin(pose.yaw);
  const place = (pts) => pts.map(([u, v]) => [pose.x + u * c - v * s, pose.z + u * s + v * c]);
  const y0 = pose.y - 0.15;
  return [
    ...prismFaces(P, place(HULL), y0, 0.7, hullTone),
    ...prismFaces(P, place(WHEELHOUSE), y0 + 0.7, 0.62, T.cabin),
    ...prismFaces(P, place(MAST), y0 + 0.7, 1.35, T.slate),
  ];
}

// —— 街区、山林：与时间无关，只布一次 ——
const STREET_ROWS = [-12.5, 12.5, 37.5];
const HILL = Object.freeze({ x0: 27, z1: -25, h: 1.4 });
let layoutMemo = null;
function districtLayout() {
  if (layoutMemo) return layoutMemo;
  const blocks = [];
  const trees = [];
  for (let ix = 0; ix <= 10; ix++) {
    const cx = 7.5 + ix * 5;
    for (let iz = 0; iz <= 23; iz++) {
      const cz = -57.5 + iz * 5;
      if (cx > HILL.x0 && cz < HILL.z1) continue;
      if (STREET_ROWS.includes(cz)) continue;
      if (hash2d(ix, iz, 71) < 0.1) {
        trees.push({ x: cx, z: cz, r: 1.15, h: 2.2 + 0.9 * hash2d(ix, iz, 3), y: 0 });
        continue;
      }
      const nearTower = cx < 16 && HARBOR.some((h) => Math.abs(cz - h.z) < 9);
      const hMax = nearTower ? 2.2 : 7.4;
      const h = 1.1 + (hMax - 1.1) * hash2d(ix, iz, 13) ** 1.7;
      const s = 3.3 + 0.5 * hash2d(ix, iz, 29);
      blocks.push({
        x0: cx - s / 2,
        z0: cz - s / 2,
        s,
        h,
        tone: HOUSE_T[Math.floor(hash2d(ix, iz, 5) * HOUSE_T.length)],
        roof: h > 2.6 && hash2d(ix, iz, 41) > 0.68,
      });
    }
  }
  const hillTrees = [];
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 10; j++) {
      if (hash2d(i, j, 97) > 0.84) continue;
      hillTrees.push({
        x: HILL.x0 + 1.9 + i * 3.1 + (hash2d(i, j, 11) - 0.5) * 1.4,
        z: -58.2 + j * 3.1 + (hash2d(i, j, 19) - 0.5) * 1.4,
        r: 1.05 + 0.35 * hash2d(i, j, 23),
        h: 2.5 + 1.3 * hash2d(i, j, 31),
        y: HILL.h,
      });
    }
  }
  hillTrees.sort((a, b) => a.x + a.z - (b.x + b.z));
  layoutMemo = { blocks, trees, hillTrees };
  return layoutMemo;
}

// —— 绘制工具 ——
function fillPoly(g, pts) {
  g.beginPath();
  g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
  g.closePath();
}

function paintFaces(g, faces, desat, keep) {
  for (const f of faces) {
    const c = css(keep ? f.rgb : fadeTone(f.rgb, desat));
    g.fillStyle = c;
    g.strokeStyle = c;
    fillPoly(g, f.pts);
    g.fill();
    g.stroke();
  }
}

function flat(g, P, pts, y, rgb, desat, alpha = 1) {
  g.fillStyle = css(fadeTone(rgb, desat), alpha);
  fillPoly(g, pts.map(([x, z]) => P(x, y, z)));
  g.fill();
}

function haloText(g, str, x, y, font, halo, align = 'left', rgb = INK, alpha = 1) {
  g.font = font;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  if (halo > 0) {
    g.lineJoin = 'round';
    g.lineWidth = halo * 2;
    g.strokeStyle = css(PAPER, alpha);
    g.strokeText(str, x, y);
  }
  g.fillStyle = css(rgb, alpha);
  g.fillText(str, x, y);
}

function iconPainter(x, y, scale) {
  const opt = { cx: x, cy: y, scale, pitchDeg: ISO_PITCH };
  return (a, b, c) => {
    const q = projectIsometric([a, b, c], opt);
    return [q.x, q.y];
  };
}

function boatIcon(g, x, y, scale, tone, desat = 0) {
  g.lineWidth = 0.6;
  paintFaces(g, boatFaces(iconPainter(x, y, scale), { x: 0, z: 0, y: 0.15, yaw: 0 }, tone), desat, false);
}

function cubeIcon(g, x, y, scale, tone) {
  g.lineWidth = 0.6;
  paintFaces(g, boxFaces(iconPainter(x, y, scale), -0.5, -0.5, -0.5, 1, 1, 1, tone), 0, false);
}

function cardShape(g, x, y, w, h, reveal) {
  const r = 9;
  g.save();
  g.fillStyle = css(CARD_FILL, clamp(reveal * 1.6, 0, 1));
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.fill();
  const perim = 2 * (w + h);
  g.setLineDash([perim * clamp(reveal / 0.4, 0, 1), perim]);
  g.lineWidth = 1.6;
  g.strokeStyle = css(INK);
  g.stroke();
  g.restore();
}

/** 标签：圆点 → 竖引线 → 横线 → 字，依次长出；字自带纸色描边，压在任何色块上都清楚。 */
function drawPin(g, ax, ay, o) {
  const { dir = 1, rise = 56, run = 22, title = '', value = '', unit = '', icon = null, reveal = 1, halo = 4.5 } = o;
  if (reveal <= 0.001) return;
  const a1 = clamp(reveal / 0.35, 0, 1);
  const a2 = clamp((reveal - 0.3) / 0.3, 0, 1);
  const a3 = clamp((reveal - 0.55) / 0.45, 0, 1);
  const up = Math.sign(rise) || 1;
  const ry = ay - rise;
  g.save();
  g.lineCap = 'round';
  g.strokeStyle = css(PAPER);
  g.lineWidth = 5;
  g.beginPath();
  g.moveTo(ax, ay - up * 4.5);
  g.lineTo(ax, ay - up * 4.5 - (rise - up * 4.5) * a1);
  if (a2 > 0) g.lineTo(ax + dir * run * a2, ry);
  g.stroke();
  g.strokeStyle = css(INK);
  g.lineWidth = 1.7;
  g.stroke();
  g.beginPath();
  g.arc(ax, ay, 4.6, 0, TAU);
  g.fillStyle = css(CARD_FILL);
  g.fill();
  g.lineWidth = 1.8;
  g.stroke();
  g.beginPath();
  g.arc(ax, ay, 1.6, 0, TAU);
  g.fillStyle = css(INK);
  g.fill();
  if (a3 > 0) {
    const tx = ax + dir * (run + 8);
    const align = dir > 0 ? 'left' : 'right';
    g.font = F_TITLE(16);
    const wTitle = title ? g.measureText(title).width : 0;
    g.font = F_NUM(32);
    const wValue = value ? g.measureText(value).width : 0;
    g.font = F_NUM(16, 500);
    const wUnit = unit ? g.measureText(unit).width + 5 : icon ? 22 : 0;
    const wAll = Math.max(wTitle, wValue + wUnit) + 12;
    g.beginPath();
    if (dir > 0) g.rect(tx - halo - 2, ry - 30, wAll * a3 + halo * 2, 80);
    else g.rect(tx + halo + 2 - wAll * a3 - halo * 2, ry - 30, wAll * a3 + halo * 2, 80);
    g.clip();
    const titleY = ry + 6;
    const valueY = title ? ry + 40 : ry + 12;
    if (title) haloText(g, title, tx, titleY, F_TITLE(16), halo, align);
    if (value) {
      const vx = dir > 0 ? tx : tx - wUnit;
      haloText(g, value, vx, valueY, F_NUM(32), halo, align);
      const ux = dir > 0 ? tx + wValue + 5 : tx - wUnit + 5;
      if (unit) haloText(g, unit, ux, valueY, F_NUM(16, 500), halo, 'left');
      else if (icon) icon(ux + 8, valueY - 8);
    }
  }
  g.restore();
}

function drawTrackRing(g, cx, cy, reveal, t, km) {
  if (reveal <= 0.01) return;
  const r = 30;
  g.save();
  g.lineCap = 'round';
  g.strokeStyle = css(INK);
  g.lineWidth = 2;
  g.setLineDash([6, 5]);
  g.lineDashOffset = -t * 26;
  g.beginPath();
  g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + TAU * clamp(reveal * 1.25, 0, 1));
  g.stroke();
  g.setLineDash([]);
  const a = clamp((reveal - 0.5) / 0.5, 0, 1);
  if (a > 0) {
    const sx = cx + r * 0.72;
    const sy = cy - r * 0.72;
    g.globalAlpha = a;
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(sx, sy);
    g.lineTo(sx + 14, sy - 14);
    g.stroke();
    const label = `${fmtKm(km)}`;
    g.font = F_NUM(18, 500);
    const w = g.measureText(label).width + g.measureText(' km').width + 18;
    const bx = sx + 14;
    const by = sy - 14 - 26;
    g.fillStyle = css(CARD_FILL);
    g.beginPath();
    g.roundRect(bx, by, w, 26, 6);
    g.fill();
    g.stroke();
    haloText(g, label, bx + 9, by + 19, F_NUM(18, 500), 0);
    haloText(g, 'km', bx + 9 + g.measureText(label).width + 4, by + 19, F_NUM(14, 500), 0);
  }
  g.restore();
}

function drawCounter(g, st, plan, boatT, W, H, halo) {
  const a = st.reveal.counter;
  if (a <= 0.01) return;
  const w = 270;
  const h = 150;
  const x0 = 26;
  const y0 = H - 26 - h + (1 - a) * 12;
  g.save();
  g.globalAlpha = clamp(a * 1.5, 0, 1);
  cardShape(g, x0, y0, w, h, 1);
  boatIcon(g, x0 + 24, y0 + 30, 6.5, boatT, st.desat);
  haloText(g, '已回', x0 + 44, y0 + 37, F_TITLE(17), 0);
  haloText(g, fmtCount(st.docked), x0 + w - 18, y0 + 46, F_NUM(42), 0, 'right');
  haloText(g, '未回', x0 + 44, y0 + 64, F_TITLE(13), 0, 'left', INK, 0.75);
  haloText(g, fmtCount(st.atSea), x0 + 76, y0 + 65, F_NUM(17, 500), 0, 'left', INK, 0.75);
  const cell = 19.5;
  for (let i = 0; i < plan.boats.length; i++) {
    const b = plan.boats[i];
    const cx = x0 + 22 + (i % 12) * cell;
    const cy = y0 + 92 + Math.floor(i / 12) * 20;
    const pop = clamp((st.t - b.dock) / 0.22, 0, 1);
    if (pop <= 0) {
      g.strokeStyle = css(INK, 0.3);
      g.lineWidth = 1;
      g.beginPath();
      g.ellipse(cx, cy, 6, 3.4, 0.5, 0, TAU);
      g.stroke();
      if (b.late && st.desat > 0.05) {
        g.strokeStyle = css(INK);
        g.lineWidth = 1.5;
        g.beginPath();
        g.arc(cx, cy, 9 + 1.5 * Math.sin(st.t * 9), 0, TAU);
        g.stroke();
      }
    } else {
      boatIcon(g, cx, cy, 5.2 * easeOutBack(pop, 2.0), boatT, b.late ? 0 : st.desat);
    }
  }
  g.restore();
}

function drawLegend(g, st, boatT, dataT, W, H) {
  const a = st.reveal.legend;
  if (a <= 0.001) return;
  const w = 312;
  const h = 188;
  const x0 = W - 26 - w;
  const y0 = H - 26 - h + (1 - easeOutCubic(a)) * 10;
  g.save();
  cardShape(g, x0, y0, w, h, a);
  const c = clamp((a - 0.35) / 0.65, 0, 1);
  if (c > 0) {
    g.globalAlpha = c;
    haloText(g, '北冥', x0 + 20, y0 + 76, F_BRUSH(58), 0);
    haloText(g, '回航', x0 + 150, y0 + 36, F_TITLE(16), 0);
    haloText(g, fmtCount(FLEET_TOTAL), x0 + 150, y0 + 84, F_NUM(48), 0);
    g.font = F_NUM(48);
    boatIcon(g, x0 + 150 + g.measureText(fmtCount(FLEET_TOTAL)).width + 26, y0 + 70, 7.5, boatT);
    g.strokeStyle = css(INK, 0.35);
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(x0 + 18, y0 + 100);
    g.lineTo(x0 + w - 18, y0 + 100);
    g.stroke();
    // 同比例的方块条：每格一条船，三段就是三座码头
    let bx = x0 + 20;
    const by = y0 + 112;
    HARBOR.forEach((pier, p) => {
      haloText(g, fmtCount(pier.berths), bx, by + 34, F_NUM(15, 500), 0);
      for (let i = 0; i < pier.berths; i++) {
        g.fillStyle = css(dataT.side);
        g.fillRect(bx, by, 6, 13);
        g.fillStyle = css(dataT.top);
        g.fillRect(bx, by, 6, 3);
        bx += 7;
      }
      bx += p < HARBOR.length - 1 ? 9 : 0;
    });
    const ky = y0 + 167;
    boatIcon(g, x0 + 32, ky, 6.5, boatT);
    g.strokeStyle = css(INK);
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(x0 + 52, ky - 3);
    g.lineTo(x0 + 62, ky - 3);
    g.moveTo(x0 + 52, ky + 2);
    g.lineTo(x0 + 62, ky + 2);
    g.stroke();
    cubeIcon(g, x0 + 76, ky, 9, dataT);
    haloText(g, '概念样片', x0 + w - 18, ky + 6, `400 13px "NotoSansSC"`, 0, 'right', INK, 0.62);
  }
  g.restore();
}

function dashedPath(g, P, pts, y, upto, rgb, alpha, width, dash) {
  if (upto <= 0.001 || pts.length < 2) return;
  const scr = pts.map(([x, z]) => P(x, y, z));
  let total = 0;
  for (let i = 1; i < scr.length; i++) total += Math.hypot(scr[i][0] - scr[i - 1][0], scr[i][1] - scr[i - 1][1]);
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(scr[0][0], scr[0][1]);
  let left = total * upto;
  for (let i = 1; i < scr.length && left > 0; i++) {
    const seg = Math.hypot(scr[i][0] - scr[i - 1][0], scr[i][1] - scr[i - 1][1]);
    const u = seg > left ? left / seg : 1;
    g.lineTo(scr[i - 1][0] + (scr[i][0] - scr[i - 1][0]) * u, scr[i - 1][1] + (scr[i][1] - scr[i - 1][1]) * u);
    left -= seg;
  }
  g.strokeStyle = css(PAPER, alpha * 0.9);
  g.lineWidth = width + 3;
  g.stroke();
  g.setLineDash(dash);
  g.strokeStyle = css(rgb, alpha);
  g.lineWidth = width;
  g.stroke();
  g.restore();
}

// —— 底板：纸底点阵、软影、地层剖面、平面色块 ——
function drawGround(g, view, W, H) {
  g.fillStyle = css(PAPER);
  g.fillRect(0, 0, W, H);
  const step = 22;
  const colW = step * 1.732;
  const rowH = step / 2;
  const o = view.P(0, 0, 0);
  const ox = ((o[0] * 0.35) % colW + colW) % colW;
  const oy = ((o[1] * 0.35) % rowH + rowH) % rowH;
  g.fillStyle = css(blend(PAPER, INK, 0.14));
  for (let r = -1, yy = oy - rowH; yy < H + rowH; r++, yy += rowH) {
    const shift = (r & 1) * colW * 0.5;
    for (let xx = ox - colW + shift; xx < W + colW; xx += colW) {
      g.fillRect(xx - 1, yy - 1, 2, 2);
    }
  }
}

function drawBoardBody(g, view, desat) {
  const { P, k } = view;
  const L = BOARD_HALF;
  // 软影
  g.save();
  g.filter = `blur(${Math.min(36, k * 2.2).toFixed(1)}px)`;
  const drop = k * 2.4;
  const base = [P(-L, BOARD_BASE, -L), P(L, BOARD_BASE, -L), P(L, BOARD_BASE, L), P(-L, BOARD_BASE, L)].map(([x, y]) => [x, y + drop]);
  g.fillStyle = css(SHADE, 0.2);
  fillPoly(g, base);
  g.fill();
  g.restore();

  g.lineWidth = 0.75;
  g.lineJoin = 'round';
  const band = (pts, rgb) => {
    const c = css(fadeTone(rgb, desat));
    g.fillStyle = c;
    g.strokeStyle = c;
    fillPoly(g, pts);
    g.fill();
    g.stroke();
  };
  const soilBands = [[-0.7, -3.4, SOIL[0]], [-3.4, -6.2, SOIL[1]], [-6.2, BOARD_BASE, SOIL[2]]];
  // 左前面（z = +L）：海那一段是三层水，岸那一段是表层加三层土
  const zFace = (x0, x1, y0, y1, rgb) => band([P(x0, y0, L), P(x1, y0, L), P(x1, y1, L), P(x0, y1, L)], rgb);
  zFace(-L, COAST_X, SEA_Y, -2.2, SEA_BANDS[0]);
  zFace(-L, COAST_X, -2.2, -3.6, SEA_BANDS[1]);
  zFace(-L, COAST_X, -3.6, -4.9, SEA_BANDS[2]);
  zFace(-L, COAST_X, -4.9, -6.2, SOIL[1]);
  zFace(-L, COAST_X, -6.2, BOARD_BASE, SOIL[2]);
  zFace(COAST_X, 3.6, 0, -0.7, QUAY);
  zFace(3.6, L, 0, -0.7, PARCEL);
  for (const [y0, y1, rgb] of soilBands) zFace(COAST_X, L, y0, y1, rgb);
  // 右前面（x = +L）：同色但取暗档
  const xFace = (z0, z1, y0, y1, rgb) => band([P(L, y0, z0), P(L, y0, z1), P(L, y1, z1), P(L, y1, z0)], threeTone(rgb).deep);
  xFace(-L, HILL.z1, 0, -0.7, JADE);
  xFace(HILL.z1, L, 0, -0.7, PARCEL);
  for (const [y0, y1, rgb] of soilBands) xFace(-L, L, y0, y1, rgb);
  // 土层里的卵石
  g.fillStyle = css(fadeTone(blend(SOIL[2], SHADE, 0.35), desat), 0.55);
  for (let i = 0; i < 46; i++) {
    const u = hash1d(i, 301) * 2 - 1;
    const yy = -1.4 - hash1d(i, 307) * 7;
    const onZ = i % 2 === 0;
    if (onZ && u * L < COAST_X && yy > -6.2) continue;
    const [px, py] = onZ ? P(u * L, yy, L) : P(L, yy, u * L);
    g.beginPath();
    g.ellipse(px, py, 0.32 * k, 0.2 * k, 0, 0, TAU);
    g.fill();
  }
}

function drawSurface(g, view, st) {
  const { P, k } = view;
  const L = BOARD_HALF;
  const d = st.desat;
  flat(g, P, [[-L, -L], [COAST_X, -L], [COAST_X, L], [-L, L]], SEA_Y, T.sea.top, d);
  // 海面浪纹：浅色短划，轻轻晃
  g.save();
  g.strokeStyle = css(fadeTone(blend(T.sea.top, LIFT, 0.4), d), 0.75);
  g.lineWidth = clamp(k * 0.11, 0.8, 2.2);
  g.lineCap = 'round';
  g.beginPath();
  for (let i = 0; i < 170; i++) {
    const x = -58 + hash1d(i, 211) * 50;
    const z = -58 + hash1d(i, 223) * 116;
    if (x > -10 && HARBOR.some((h) => Math.abs(z - h.z) < 4)) continue;
    const sway = 0.35 * Math.sin(st.t * 1.6 + i);
    const a = P(x - 0.7 + sway, SEA_Y, z);
    const m = P(x + sway, SEA_Y, z + 0.25);
    const b = P(x + 0.7 + sway, SEA_Y, z);
    g.moveTo(a[0], a[1]);
    g.lineTo(m[0], m[1]);
    g.lineTo(b[0], b[1]);
  }
  g.stroke();
  g.restore();

  // 航道之间的养殖排：浅木色网格加白浮球，让空海面也有“这里是渔场”的信息
  g.save();
  g.lineCap = 'round';
  for (const [rx, rz] of RAFTS) {
    const n = 3;
    const cell = RAFT_SIZE / n;
    g.strokeStyle = css(fadeTone(RAFT_WOOD, d), 0.9);
    g.lineWidth = clamp(k * 0.12, 0.8, 2.4);
    g.beginPath();
    for (let i = 0; i <= n; i++) {
      const a0 = P(rx + i * cell, SEA_Y + 0.05, rz);
      const a1 = P(rx + i * cell, SEA_Y + 0.05, rz + n * cell);
      const b0 = P(rx, SEA_Y + 0.05, rz + i * cell);
      const b1 = P(rx + n * cell, SEA_Y + 0.05, rz + i * cell);
      g.moveTo(a0[0], a0[1]);
      g.lineTo(a1[0], a1[1]);
      g.moveTo(b0[0], b0[1]);
      g.lineTo(b1[0], b1[1]);
    }
    g.stroke();
    g.fillStyle = css(fadeTone(CABIN, d));
    for (let i = 0; i <= n; i += n) {
      for (let j = 0; j <= n; j += n) {
        const [bx, by] = P(rx + i * cell, SEA_Y + 0.15, rz + j * cell);
        g.beginPath();
        g.ellipse(bx, by, 0.32 * k, 0.2 * k, 0, 0, TAU);
        g.fill();
      }
    }
  }
  g.restore();

  flat(g, P, [[COAST_X, -L], [L, -L], [L, L], [COAST_X, L]], 0, T.parcel.top, d);
  flat(g, P, [[COAST_X, -L], [3.6, -L], [3.6, L], [COAST_X, L]], 0, T.quay.top, d);
  flat(g, P, [[3.6, -L], [5.2, -L], [5.2, L], [3.6, L]], 0, threeTone(STREET).top, d);
  for (const z of STREET_ROWS) flat(g, P, [[5.2, z - 1.1], [L, z - 1.1], [L, z + 1.1], [5.2, z + 1.1]], 0, threeTone(STREET).top, d);
  flat(g, P, [[HILL.x0 - 1, -L], [L, -L], [L, HILL.z1 + 1], [HILL.x0 - 1, HILL.z1 + 1]], 0, T.jade.side, d);
  // 数据塔的底盘：浅色地块加墨色虚线框，全景里也一眼找得到
  for (const pier of HARBOR) {
    const s = 3.1;
    const pts = [[TOWER_X - s, pier.z - s], [TOWER_X + s, pier.z - s], [TOWER_X + s, pier.z + s], [TOWER_X - s, pier.z + s]];
    flat(g, P, pts, 0.01, CARD_FILL, 0);
    g.save();
    g.setLineDash([4, 3]);
    g.strokeStyle = css(INK, 0.8);
    g.lineWidth = 1.2;
    fillPoly(g, pts.map(([x, z]) => P(x, 0.01, z)));
    g.stroke();
    g.restore();
  }
}

function drawWakes(g, view, poses, d) {
  const { P, k } = view;
  g.save();
  g.lineCap = 'round';
  g.strokeStyle = css(fadeTone(blend(T.sea.top, LIFT, 0.5), d), 0.6);
  g.lineWidth = clamp(k * 0.08, 0.8, 1.8);
  g.beginPath();
  for (const { pose } of poses) {
    if (pose.speed < 0.04) continue;
    const c = Math.cos(pose.yaw);
    const s = Math.sin(pose.yaw);
    const len = clamp(pose.speed * 6, 0.8, 2.4);
    for (const side of [-1, 1]) {
      const a = [pose.x - 1.1 * c - side * 0.45 * s, pose.z - 1.1 * s + side * 0.45 * c];
      const b = [a[0] - len * c - side * 0.6 * s, a[1] - len * s + side * 0.6 * c];
      const pa = P(a[0], SEA_Y, a[1]);
      const pb = P(b[0], SEA_Y, b[1]);
      g.moveTo(pa[0], pa[1]);
      g.lineTo(pb[0], pb[1]);
    }
  }
  g.stroke();
  g.restore();
}

// 云：两档平涂的扁云，只在拉远时出现；近景里它会变成糊满画面的大白块
const CLOUDS = Object.freeze([[-48, 16, -42, 1.0], [40, 15, 44, 0.85], [30, 17, -50, 0.9]]);
const PUFFS = Object.freeze([[-1.1, 0.12, 0.6], [-0.4, -0.3, 0.8], [0.45, -0.16, 0.72], [1.15, 0.12, 0.52], [0.05, 0.16, 0.74]]);
const CLOUD_TOP = [252, 251, 247];
const CLOUD_UNDER = [218, 224, 232];

function drawClouds(g, view, t) {
  const a = clamp((9.5 - view.k) / 2.5, 0, 1);
  if (a <= 0) return;
  g.save();
  g.globalAlpha = a;
  for (const [x, y, z, s] of CLOUDS) {
    const drift = 0.5 * t;
    const [cx, cy] = view.P(x + drift, y, z - drift * 0.6);
    const r = 3.4 * s * view.k;
    // 先画偏下的冷灰底，再画切得更高的白顶，底边露出一道阴影
    for (const [rgb, shift, cut] of [[CLOUD_UNDER, 0.1, 0.38], [CLOUD_TOP, 0, 0.2]]) {
      g.save();
      g.beginPath();
      g.rect(cx - 3 * r, cy - 3 * r, 6 * r, (3 + cut) * r);
      g.clip();
      g.fillStyle = css(rgb);
      g.beginPath();
      for (const [u, v, rr] of PUFFS) {
        g.moveTo(cx + u * r + rr * r, cy + (v + shift) * r);
        g.ellipse(cx + u * r, cy + (v + shift) * r, rr * r, rr * r * 0.62, 0, 0, TAU);
      }
      g.fill();
      g.restore();
    }
  }
  g.restore();
}

function onScreen(p, W, H, m = 160) {
  return p[0] > -m && p[0] < W + m && p[1] > -m && p[1] < H + m;
}

/** 把所有实体按 x+y+z 排进画家队列；组合件整体入队，内部顺序固定。 */
function buildQueue(view, st, plan, poses, boatT, dataT) {
  const { P, W, H } = view;
  const items = [];
  const add = (key, faces, keep = false) => items.push({ key, faces, keep });
  const lay = districtLayout();

  for (const b of lay.blocks) {
    const cx = b.x0 + b.s / 2;
    const cz = b.z0 + b.s / 2;
    if (!onScreen(P(cx, b.h / 2, cz), W, H)) continue;
    const faces = boxFaces(P, b.x0, 0, b.z0, b.s, b.h, b.s, b.tone);
    if (b.roof) faces.push(...boxFaces(P, cx - 0.7, b.h, cz - 0.9, 1.3, 0.55, 1.3, b.tone));
    add(cx + cz + b.h / 2, faces);
  }
  for (const tr of lay.trees) {
    if (!onScreen(P(tr.x, 1, tr.z), W, H)) continue;
    add(tr.x + tr.z + 1, coneFaces(P, tr.x, tr.z, tr.r, 6, tr.y, tr.h, T.pine, 0.3));
  }
  // 山林：台地和上面的树作为一个组合件
  const hillFaces = boxFaces(P, HILL.x0, 0, -BOARD_HALF, BOARD_HALF - HILL.x0, HILL.h, HILL.z1 + BOARD_HALF, T.jade);
  for (const tr of lay.hillTrees) hillFaces.push(...coneFaces(P, tr.x, tr.z, tr.r, 6, tr.y, tr.h, T.pine, 0.3));
  add((HILL.x0 + BOARD_HALF) / 2 + (HILL.z1 - BOARD_HALF) / 2 + 1, hillFaces);

  // 码头按泊位长度切段，船才能排在它前后
  HARBOR.forEach((pier, p) => {
    const tip = pierTipX(p);
    for (let x = tip; x < COAST_X - 1e-6; x += 2.6) {
      const len = Math.min(2.6, COAST_X - x);
      add(x + len / 2 + pier.z, boxFaces(P, x, SEA_Y - 0.3, pier.z - 1.1, len, DECK_Y - SEA_Y + 0.3, 2.2, T.pier));
    }
  });

  // 灯塔礁
  const lh = [...prismFaces(P, ring(ISLET.x, ISLET.z, ISLET.r, 8, 0.2), SEA_Y - 0.4, 0.9 - SEA_Y, T.rock)];
  const bandH = 1.32;
  for (let i = 0; i < 5; i++) {
    lh.push(...prismFaces(P, ring(ISLET.x, ISLET.z, 1.05, 10), 0.5 + i * bandH, bandH, i % 2 === 0 ? T.white : T.slate));
  }
  lh.push(...prismFaces(P, ring(ISLET.x, ISLET.z, 1.45, 8, 0.2), 7.1, 0.25, T.slate));
  lh.push(...prismFaces(P, ring(ISLET.x, ISLET.z, 0.72, 8, 0.2), 7.35, 0.65, T.lamp));
  lh.push(...coneFaces(P, ISLET.x, ISLET.z, 0.95, 8, 8.0, LAMP_TOP - 8.0, T.slate, 0.2));
  add(ISLET.x + ISLET.z + 1.5, lh);

  for (const c of plan.cubes) {
    const pose = cubePose(c, st.t);
    if (!pose) continue;
    add(c.x + c.z + pose.y + pose.h / 2,
      boxFaces(P, pose.x - pose.w / 2, pose.y, pose.z - pose.w / 2, pose.w, pose.h, pose.w, dataT));
  }

  for (const { boat, pose } of poses) {
    add(pose.x + pose.z + pose.y + 0.3, boatFaces(P, pose, boatT), boat.late);
  }
  items.sort((a, b) => a.key - b.key);
  return items;
}

/** 画一整帧。 */
function drawFrame(g, W, H, st, p) {
  const plan = harborPlan();
  const view = makeView(st.cam, W, H);
  const { P } = view;
  const boatT = threeTone(parseHexColor(p.subjectColor, [232, 162, 58]));
  const dataT = threeTone(parseHexColor(p.dataColor, [196, 67, 47]));
  const d = st.desat;
  const halo = p.haloPx;

  drawGround(g, view, W, H);
  drawBoardBody(g, view, d);
  drawSurface(g, view, st);

  // 航道：先画线，船跟在线后面走
  HARBOR.forEach((pier, i) => {
    const ctrl = [[-59, pier.z - 28], [-34, pier.z], [pierTipX(i) - 0.6, pier.z]];
    dashedPath(g, P, ctrl, SEA_Y, st.reveal.lanes, INK, 0.55, 1.4, [5, 5]);
  });
  dashedPath(g, P, plan.late.route.pts, SEA_Y, st.reveal.route, INK, 0.95, 2.1, [7, 5]);

  const poses = plan.boats.map((boat) => ({ boat, pose: boatPose(boat, st.t) }));
  drawWakes(g, view, poses, d);

  g.lineWidth = 0.75;
  g.lineJoin = 'round';
  for (const it of buildQueue(view, st, plan, poses, boatT, dataT)) paintFaces(g, it.faces, d, it.keep);

  drawClouds(g, view, st.t);

  // 标签与读数
  const L = st.reveal;
  const lamp = P(ISLET.x, LAMP_TOP + 0.3, ISLET.z);
  drawPin(g, lamp[0], lamp[1], { dir: -1, rise: 64, title: '导航', value: fmtCount(LIGHT_KM), unit: 'km', reveal: L.lightPin, halo });
  const ground = P(FISHING_GROUND[0] - 2.5, SEA_Y, FISHING_GROUND[1] + 7);
  drawPin(g, ground[0], ground[1], { dir: -1, rise: 54, title: '远洋', value: fmtCount(SEA_KM), unit: 'km', reveal: L.seaPin, halo });
  HARBOR.forEach((pier, i) => {
    const n = st.towers[i];
    const top = P(TOWER_X, towerTop(n) + 0.35, pier.z);
    drawPin(g, top[0], top[1], {
      dir: 1,
      rise: 52,
      value: fmtCount(n),
      icon: (x, y) => cubeIcon(g, x + 3, y, 12, dataT),
      reveal: L.towerPins[i],
      halo,
    });
  });
  const lateAt = P(st.late.x, SEA_Y + 0.4, st.late.z);
  drawTrackRing(g, lateAt[0], lateAt[1], L.ring, st.t, st.late.kmLeft);
  drawCounter(g, st, plan, boatT, W, H, halo);
  drawLegend(g, st, boatT, dataT, W, H);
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
      /** 后期：极轻的逐帧颗粒和微暗角，平涂色块不能被糊掉。 */
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return applyPaperGrainVignette(rgba, [w, h], {
          grain: resolved.grain,
          fiber: 0.006,
          vignette: 0.07,
          warmth: 0.006,
          seed: 5303,
          frame: Math.round(frame),
          lockToPaper: false,
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        drawFrame(ctx2d, W, H, st, st.params ?? resolved);
      },
    },
    dispose() {},
  };
}
