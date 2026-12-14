// 来源：本文件参考 肖雄 sy-style-100 固定快照里 02-isometric 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/02-isometric/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 斜角积木场景（合成侧）：自带正交投影 + 画家算法，在 Canvas2D 上把港城地台一面一色地画出来。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { projectIsometric } from '../../_style-lib/math3d.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash3d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BASIN,
  BOATS,
  BOX,
  CARTS,
  CONTAINERS,
  CRANE,
  EDGE,
  FLOOR_H,
  GRID,
  HARBOR_ROW,
  LAMPS,
  LIGHTHOUSE,
  LOTS,
  MOLE,
  NATIVE_FPS,
  PARK,
  RIM,
  ROAD_COL,
  ROAD_ROWS,
  SLAB_BOTTOM,
  STACKS,
  TREES,
  boatPose,
  cartPose,
  dropLift,
  duskAt,
  evaluate,
  lampLit,
  lotHeight,
  nightAt,
  popIn,
  riseStart,
  springRise,
  windowLit,
} from './evaluate.mjs';

// 屏上文字白名单（自测逐字核对仓库字体子集）：片名只用黑体子集，副行只用拉丁数字子集。
export const SCREEN_TEXT = Object.freeze({
  sans: Object.freeze(['远航']),
  latin: Object.freeze(['06:00 · 20:30']),
});

const DEG = Math.PI / 180;
/** 白天顶面的亮度，用来把反照率归一成“白天顶面就是这个颜色”。 */
const TOP_NORM = 0.93;

// 反照率（0–255）：亮、粉、饱和度中等偏上
const PAL = {
  turf: [132, 204, 112], lawn: [150, 214, 120], loam: [206, 142, 98], clay: [170, 110, 86], bedrock: [130, 114, 136],
  mud: [120, 150, 150], stone: [212, 210, 220], pave: [238, 232, 218], curb: [226, 218, 202],
  asphalt: [94, 102, 128], paint: [248, 248, 242], deck: [230, 226, 216],
  glass: [170, 210, 238], glassNight: [52, 62, 108], plinth: [96, 98, 128],
  trunk: [150, 100, 66], leaves: [[98, 196, 106], [130, 212, 96], [76, 176, 128]],
  hulls: [[236, 86, 74], [64, 120, 212]], boatDeck: [248, 240, 222], cabin: [252, 252, 250],
  crane: [255, 198, 60], steel: [92, 98, 116], towerWhite: [250, 248, 244], towerRed: [230, 72, 66], gallery: [84, 90, 110],
  lantern: [255, 236, 176], pole: [74, 82, 104], lampHead: [236, 236, 244], tank: [126, 184, 230], vent: [236, 236, 242],
  walls: [[255, 243, 222], [255, 150, 128], [112, 178, 236], [255, 206, 86], [142, 222, 196],
    [182, 166, 242], [250, 250, 252], [255, 190, 152], [84, 198, 172], [246, 136, 162]],
  roofs: [[214, 90, 72], [72, 112, 192], [58, 152, 132]],
  boxes: [[240, 128, 62], [66, 122, 204], [44, 172, 160], [222, 74, 74], [250, 198, 62], [112, 182, 92]],
  carts: [[255, 96, 96], [255, 255, 255], [64, 124, 255], [255, 206, 64], [48, 196, 182], [36, 44, 62]],
};
/** 所有会被打光的反照率（自测逐个检查任何时段都不出纯黑）。 */
export const ALL_ALBEDOS = Object.freeze(Object.values(PAL).flatMap((v) => (Array.isArray(v[0]) ? v : [v])));

const css = (c, a = 1) => (a >= 1
  ? `rgb(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])})`
  : `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1).toFixed(3)})`);
const blend = (a, b, u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit3 = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const WHITE = [255, 255, 255];

/** 一面一色：环境光 + 太阳漫反射，再乘时段色。 */
export function shadeAlbedo(alb, n, light, gain = 1) {
  const b = ((light.amb + light.dif * Math.max(0, dot3(n, light.sun))) * gain) / TOP_NORM;
  return [
    clamp(alb[0] * b * light.tint[0], 0, 255),
    clamp(alb[1] * b * light.tint[1], 0, 255),
    clamp(alb[2] * b * light.tint[2], 0, 255),
  ];
}

// —— 正交斜角投影 ——
/** 相机：方位 yaw 绕竖轴，仰角 tilt；屏幕 x 沿地面“右”轴，屏幕 y = 深度·sin(tilt) − 高度·cos(tilt)。 */
export function makeView(cam, W, H, { withDrop = true } = {}) {
  const k = W / 1280;
  const yaw = cam.yawDeg * DEG;
  const tilt = cam.tiltDeg * DEG;
  const cyw = Math.cos(yaw);
  const syw = Math.sin(yaw);
  const ct = Math.cos(tilt);
  const st = Math.sin(tilt);
  const sc = cam.scale * k;
  const ox = cam.cx * W;
  const oy = (cam.cy + (withDrop ? cam.drop : 0)) * H;
  const half = GRID / 2;
  const iso = { cx: ox, cy: oy, scale: sc, pitchDeg: cam.tiltDeg, yawDeg: cam.yawDeg };
  return {
    k,
    sc,
    W,
    H,
    /** 指向相机的单位向量：面法线与它点积为正才可见。 */
    eye: [syw * ct, cyw * ct, st],
    toward: [syw, cyw],
    pt(x, y, z) {
      // 共享库的正交投影是 y 朝上：地面 (x, y) 对应它的 (x, z)，高度对应它的 y
      const p = projectIsometric([x - half, z, y - half], iso);
      return [p.x, p.y];
    },
    /** 沿视线方向的地面深度：越大越近，画家算法按它从小到大画。 */
    depth(x, y) {
      return (x - half) * syw + (y - half) * cyw;
    },
  };
}

// —— 凸体的面 ——
const face = (pts, n, alb = null) => ({ pts, n, alb });
/** 盒子五个面（不含底面）；侧面的点序都是 下起、下止、上止、上起，方便排窗。 */
function boxFaces(x0, y0, z0, x1, y1, z1) {
  return [
    face([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]),
    face([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]),
    face([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]),
    face([[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]], [0, 1, 0]),
    face([[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]], [-1, 0, 0]),
  ];
}
/** 逆时针多边形的柱体或台体（r1/r0 缩放顶面），顶面在前。 */
function frustumFaces(poly, z0, z1, topScale = 1) {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x / poly.length;
    cy += y / poly.length;
  }
  const top = poly.map(([x, y]) => [cx + (x - cx) * topScale, cy + (y - cy) * topScale]);
  const out = [face(top.map(([x, y]) => [x, y, z1]), [0, 0, 1])];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const ex = poly[j][0] - poly[i][0];
    const ey = poly[j][1] - poly[i][1];
    const l = Math.hypot(ex, ey) || 1;
    const inset = Math.hypot(top[i][0] - poly[i][0], top[i][1] - poly[i][1]);
    const n = unit3([(ey / l) * (z1 - z0), (-ex / l) * (z1 - z0), inset]);
    out.push(face([[poly[i][0], poly[i][1], z0], [poly[j][0], poly[j][1], z0], [top[j][0], top[j][1], z1], [top[i][0], top[i][1], z1]], n));
  }
  return out;
}
function coneFaces(poly, z0, apexZ) {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x / poly.length;
    cy += y / poly.length;
  }
  const apex = [cx, cy, apexZ];
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const e = [b[0] - a[0], b[1] - a[1], 0];
    const m = [apex[0] - a[0], apex[1] - a[1], apexZ - z0];
    const n = unit3([e[1] * m[2] - e[2] * m[1], e[2] * m[0] - e[0] * m[2], e[0] * m[1] - e[1] * m[0]]);
    return face([[a[0], a[1], z0], [b[0], b[1], z0], apex], n);
  });
}
const ngon = (cx, cy, r, n, rot = 0) => Array.from({ length: n }, (_, i) => {
  const a = rot + (i / n) * TAU;
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
});
const turned = (x, y, a, pts) => pts.map(([u, v]) => [x + u * Math.cos(a) - v * Math.sin(a), y + u * Math.sin(a) + v * Math.cos(a)]);

function tracePath(g, view, pts) {
  for (let i = 0; i < pts.length; i++) {
    const [sx, sy] = view.pt(pts[i][0], pts[i][1], pts[i][2]);
    if (i) g.lineTo(sx, sy);
    else g.moveTo(sx, sy);
  }
  g.closePath();
}
function fillPoly(g, view, pts, rgb, a = 1) {
  g.beginPath();
  tracePath(g, view, pts);
  g.fillStyle = css(rgb, a);
  g.fill();
  if (a >= 1) {
    // 同色描半像素，盖住相邻面之间的抗锯齿缝
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 0.6 * view.k;
    g.stroke();
  }
}
/** 只画朝向相机的面；凸体的可见面互不遮挡，所以无需排序。 */
function drawSolid(g, view, faces, alb, light, gain = 1) {
  const shown = [];
  for (const f of faces) {
    if (dot3(f.n, view.eye) <= 1e-4) continue;
    fillPoly(g, view, f.pts, shadeAlbedo(f.alb ?? alb, f.n, light, gain));
    shown.push(f);
  }
  return shown;
}
const sideFaces = (shown) => shown.filter((f) => f.n[2] === 0);
const topFace = (shown) => shown.find((f) => f.n[2] === 1);

// —— 天与云 ——
const SKY = {
  day: [[140, 202, 238], [238, 246, 234]],
  dusk: [[132, 122, 214], [255, 182, 142]],
  night: [[14, 18, 54], [46, 36, 104]],
};
function skyColors(light) {
  const top = blend(blend(SKY.day[0], SKY.dusk[0], light.dusk), SKY.night[0], light.night);
  const bottom = blend(blend(SKY.day[1], SKY.dusk[1], light.dusk), SKY.night[1], light.night);
  return [top, bottom];
}
function drawSky(g, light, W, H, t, k) {
  const [top, bottom] = skyColors(light);
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, css(top));
  grad.addColorStop(1, css(bottom));
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
  const stars = smoothstep(0.25, 0.9, light.night);
  if (stars <= 0) return;
  for (let i = 0; i < 90; i++) {
    const x = hash1d(i, 'star-x') * W;
    const y = hash1d(i, 'star-y') * H * 0.62;
    const tw = 0.55 + 0.45 * Math.sin(t * (1.5 + hash1d(i, 'star-w') * 2) + i);
    const s = (hash1d(i, 'star-s') > 0.85 ? 2.4 : 1.5) * k;
    g.fillStyle = css(WHITE, stars * tw * 0.85);
    g.fillRect(x - s / 2, y - s / 2, s, s);
  }
}
// 云：后层压在地台下面（被地台挡住一半），前层只放在近处两条边的外侧下方，不飘进城里
const CLOUDS = Object.freeze([
  [-2.4, 2.5, 1.3, 4, false], [3.5, -2.6, 1.1, 3, false], [10.5, -3.2, 1.4, 4, false], [14.6, 3.6, 1.2, 3, false],
  [-3.2, 9.6, 1.1, 3, false], [8.5, 9.0, 1.6, 5, false], [3.0, 6.0, 1.5, 4, false], [14.8, 11.6, 1.0, 3, false],
  [2.6, 14.6, 1.0, 4, true], [9.2, 14.9, 1.1, 4, true], [14.9, 8.4, 0.9, 3, true],
].map(([x, y, r, lobes, front]) => ({ x, y, r, lobes, front })));
function drawClouds(g, view, light, t, front) {
  const lit = blend(blend(WHITE, [255, 216, 214], light.dusk), [64, 70, 128], light.night);
  const shade = blend(blend([214, 228, 244], [222, 170, 190], light.dusk), [38, 42, 92], light.night);
  const alpha = (front ? 0.9 : 0.96) * (1 - 0.25 * light.night);
  for (let i = 0; i < CLOUDS.length; i++) {
    const c = CLOUDS[i];
    if (c.front !== front) continue;
    const drift = c.x + 0.6 * Math.sin(0.12 * t + i);
    const z = front ? -1.75 : -2.6;
    const lobes = [];
    for (let j = 0; j < c.lobes; j++) {
      const [sx, sy] = view.pt(drift + (j - (c.lobes - 1) / 2) * c.r * 0.55, c.y + Math.sin(j * 2.3) * 0.3, z + Math.sin(j * 1.7 + i) * 0.15);
      lobes.push([sx, sy, c.r * view.sc * (0.45 + 0.25 * Math.sin(j * 2.1 + i))]);
    }
    for (const [col, dy] of [[shade, 0.18], [lit, 0]]) {
      g.fillStyle = css(col, alpha);
      g.beginPath();
      for (const [sx, sy, r] of lobes) {
        g.moveTo(sx + r, sy + dy * r);
        g.ellipse(sx, sy + dy * r, r, r * 0.6, 0, 0, TAU);
      }
      g.fill();
    }
  }
}

// —— 地台：分层土方 + 防波堤 + 港池底 + 码头区 ——
const STRATA = [[SLAB_BOTTOM, -0.55, PAL.bedrock], [-0.55, -0.1, PAL.loam], [-0.1, 0, PAL.turf]];
function drawColumn(g, view, light, x0, y0, x1, y1, layers, topAlb) {
  for (const [z0, z1, alb] of layers) {
    const faces = boxFaces(x0, y0, z0, x1, y1, z1);
    if (z1 === layers[layers.length - 1][1]) faces[0].alb = topAlb;
    drawSolid(g, view, faces, alb, light);
  }
}
function drawWater(g, view, light, st) {
  const level = st.water.level;
  const day = blend([96, 194, 234], [64, 140, 204], light.dusk * 0.4);
  const water = blend(day, [26, 40, 96], light.night);
  const quad = [[BASIN.x0, BASIN.y0, level], [BASIN.x1, BASIN.y0, level], [BASIN.x1, BASIN.y1, level], [BASIN.x0, BASIN.y1, level]];
  fillPoly(g, view, quad, water, 0.94);
  // 水面细波纹：几道横向亮线慢慢漂
  g.lineCap = 'round';
  g.lineWidth = 2 * view.k;
  for (let i = 0; i < 14; i++) {
    const y = BASIN.y0 + 0.35 + hash1d(i, 'ripple-y') * (BASIN.y1 - BASIN.y0 - 0.6);
    const x = BASIN.x0 + 0.3 + ((hash1d(i, 'ripple-x') * 5 + st.t * 0.25) % (BASIN.x1 - BASIN.x0 - 0.9));
    const len = 0.35 + hash1d(i, 'ripple-l') * 0.5;
    const a = view.pt(x, y, level + 0.002);
    const b = view.pt(x + len, y, level + 0.002);
    g.strokeStyle = css(blend([236, 250, 255], [120, 140, 210], light.night), 0.55);
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
}
/** 瀑布：从港池开口沿地台前沿泻下，竖向亮纹往下流，底部散成水雾落进云里。 */
function drawFalls(g, view, light, st) {
  const flow = st.water.flow;
  if (flow <= 0) return;
  const level = st.water.level;
  const y = EDGE;
  const water = blend(blend([150, 214, 244], [110, 170, 230], light.dusk * 0.3), [44, 62, 130], light.night);
  const bottom = SLAB_BOTTOM - 1.6 * flow;
  const top = [view.pt(BASIN.x0, y, level), view.pt(BASIN.x1, y, level)];
  const low = [view.pt(BASIN.x1, y, bottom), view.pt(BASIN.x0, y, bottom)];
  const grad = g.createLinearGradient(0, top[0][1], 0, low[1][1]);
  grad.addColorStop(0, css(water, 0.95 * flow));
  grad.addColorStop(0.62, css(water, 0.85 * flow));
  grad.addColorStop(1, css(water, 0));
  g.fillStyle = grad;
  g.beginPath();
  g.moveTo(top[0][0], top[0][1]);
  g.lineTo(top[1][0], top[1][1]);
  g.lineTo(low[0][0], low[0][1]);
  g.lineTo(low[1][0], low[1][1]);
  g.closePath();
  g.fill();
  const streak = blend(WHITE, [150, 170, 230], light.night);
  g.lineWidth = 2.2 * view.k;
  g.lineCap = 'round';
  for (let i = 0; i < 22; i++) {
    const x = BASIN.x0 + 0.15 + hash1d(i, 'fall-x') * (BASIN.x1 - BASIN.x0 - 0.3);
    const speed = 1.5 + hash1d(i, 'fall-v') * 0.8;
    for (let j = 0; j < 3; j++) {
      const z0 = level - ((st.t * speed + hash1d(i * 3 + j, 'fall-o') * 2.2 + j * 0.8) % 2.4);
      const z1 = z0 - 0.28;
      if (z1 < bottom) continue;
      const fade = clamp((z1 - bottom) / 0.8, 0, 1) * flow;
      const a = view.pt(x, y + 0.01, z0);
      const b = view.pt(x, y + 0.01, z1);
      g.strokeStyle = css(streak, 0.6 * fade);
      g.beginPath();
      g.moveTo(a[0], a[1]);
      g.lineTo(b[0], b[1]);
      g.stroke();
    }
  }
  // 唇口白沫
  g.lineWidth = 3.2 * view.k;
  g.strokeStyle = css(blend(WHITE, [170, 186, 236], light.night), 0.9 * flow);
  g.beginPath();
  g.moveTo(top[0][0], top[0][1]);
  g.lineTo(top[1][0], top[1][1]);
  g.stroke();
  // 底部水雾
  for (let i = 0; i < 7; i++) {
    const x = BASIN.x0 + (i + 0.5) * ((BASIN.x1 - BASIN.x0) / 7);
    const [sx, sy] = view.pt(x, y + 0.2, SLAB_BOTTOM - 0.25 + 0.08 * Math.sin(st.t * 2 + i));
    const r = (0.42 + 0.12 * Math.sin(st.t * 1.6 + i * 1.7)) * view.sc;
    g.fillStyle = css(blend(WHITE, [120, 130, 200], light.night), 0.5 * flow);
    g.beginPath();
    g.ellipse(sx, sy, r, r * 0.55, 0, 0, TAU);
    g.fill();
  }
}
function drawSlab(g, view, light, st) {
  // 后半块（含两条横路）→ 防波堤 → 港池底 → 水与瀑布 → 码头区（右前块）：从远到近
  drawColumn(g, view, light, -RIM, -RIM, EDGE, HARBOR_ROW, STRATA, PAL.lawn);
  drawColumn(g, view, light, MOLE.x0, MOLE.y0, MOLE.x1, MOLE.y1, [[SLAB_BOTTOM, MOLE.top, PAL.stone]], PAL.stone);
  drawColumn(g, view, light, BASIN.x0, BASIN.y0, BASIN.x1, BASIN.y1, [[SLAB_BOTTOM, -0.55, PAL.bedrock], [-0.55, BASIN.floor, PAL.clay]], PAL.mud);
  drawWater(g, view, light, st);
  drawFalls(g, view, light, st);
  drawColumn(g, view, light, ROAD_COL, HARBOR_ROW, EDGE, EDGE, STRATA, PAL.lawn);
  // 防波堤顶面的石缝
  g.strokeStyle = css(shadeAlbedo([150, 148, 166], [0, 0, 1], light), 0.8);
  g.lineWidth = 1.2 * view.k;
  for (let yy = HARBOR_ROW + 0.5; yy < EDGE - 0.6; yy += 0.5) {
    const a = view.pt(MOLE.x0, yy, MOLE.top + 0.001);
    const b = view.pt(MOLE.x1, yy, MOLE.top + 0.001);
    g.beginPath();
    g.moveTo(a[0], a[1]);
    g.lineTo(b[0], b[1]);
    g.stroke();
  }
}

// —— 地面铺装：地块垫板、公园草皮、道路从路口向两头铺开 ——
function flatQuad(x0, y0, x1, y1, z) {
  return [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]];
}
function drawGround(g, view, light, st, stagger) {
  const up = [0, 0, 1];
  fillPoly(g, view, flatQuad(PARK.x0 + 0.06, PARK.y0 + 0.06, PARK.x1 - 0.06, PARK.y1 - 0.06, 0.004), shadeAlbedo(PAL.turf, up, light));
  for (const lot of LOTS) {
    const show = smoothstep(-0.35, -0.05, st.t - riseStart(lot, stagger));
    if (show <= 0) continue;
    const alb = lot.garden ? PAL.turf : PAL.pave;
    fillPoly(g, view, flatQuad(lot.x + 0.05, lot.y + 0.05, lot.x + lot.w - 0.05, lot.y + lot.d - 0.05, 0.004), shadeAlbedo(alb, up, light), show);
  }
  const yardShow = smoothstep(1.7, 2.0, st.t);
  if (yardShow > 0) fillPoly(g, view, flatQuad(7.05, 8.05, 9.95, 9.95, 0.004), shadeAlbedo([214, 210, 204], up, light), yardShow);

  const reach = st.roads;
  if (reach <= 0) return;
  const cx = ROAD_COL + 0.5;
  const cy = ROAD_ROWS[1] + 0.5;
  const curb = shadeAlbedo(PAL.curb, up, light);
  const tar = shadeAlbedo(PAL.asphalt, up, light);
  const paint = shadeAlbedo(PAL.paint, up, light);
  // 横路：从路口向左右铺
  const xa = cx - reach * (cx + RIM);
  const xb = cx + reach * (EDGE - cx);
  for (const row of ROAD_ROWS) {
    fillPoly(g, view, flatQuad(xa, row, xb, row + 1, 0.008), curb);
    fillPoly(g, view, flatQuad(xa, row + 0.14, xb, row + 0.86, 0.01), tar);
    for (let x = Math.ceil(xa / 0.7) * 0.7; x + 0.34 < xb; x += 0.7) {
      if (x > ROAD_COL - 0.2 && x < ROAD_COL + 1.1) continue;
      fillPoly(g, view, flatQuad(x, row + 0.48, x + 0.34, row + 0.52, 0.012), paint);
    }
  }
  // 竖路：从路口向前后铺
  const ya = cy - reach * (cy + RIM);
  const yb = cy + reach * (EDGE - cy);
  fillPoly(g, view, flatQuad(ROAD_COL, ya, ROAD_COL + 1, yb, 0.009), curb);
  fillPoly(g, view, flatQuad(ROAD_COL + 0.14, ya, ROAD_COL + 0.86, yb, 0.011), tar);
  for (let y = Math.ceil(ya / 0.7) * 0.7; y + 0.34 < yb; y += 0.7) {
    if (ROAD_ROWS.some((r) => y > r - 0.2 && y < r + 1.1)) continue;
    fillPoly(g, view, flatQuad(ROAD_COL + 0.48, y, ROAD_COL + 0.52, y + 0.34, 0.013), paint);
  }
  // 路口斑马线
  const zebra = smoothstep(0.75, 1, reach);
  if (zebra <= 0) return;
  for (const row of ROAD_ROWS) {
    for (const side of [-1, 1]) {
      const x0 = side < 0 ? ROAD_COL - 0.42 : ROAD_COL + 1.08;
      for (let k = 0; k < 5; k++) {
        const y0 = row + 0.18 + k * 0.135;
        fillPoly(g, view, flatQuad(x0, y0, x0 + 0.34, y0 + 0.07, 0.014), paint, zebra);
      }
    }
  }
}

// —— 影子：所有投影合成一条路径一次填满（重叠处不叠暗），只落在陆地顶面 ——
function wrapHull(pts) {
  const n = pts.length;
  let start = 0;
  for (let i = 1; i < n; i++) if (pts[i][0] < pts[start][0] || (pts[i][0] === pts[start][0] && pts[i][1] < pts[start][1])) start = i;
  const hull = [];
  let p = start;
  do {
    hull.push(pts[p]);
    let q = (p + 1) % n;
    for (let r = 0; r < n; r++) {
      const c = (pts[q][0] - pts[p][0]) * (pts[r][1] - pts[p][1]) - (pts[q][1] - pts[p][1]) * (pts[r][0] - pts[p][0]);
      const farther = Math.hypot(pts[r][0] - pts[p][0], pts[r][1] - pts[p][1]) > Math.hypot(pts[q][0] - pts[p][0], pts[q][1] - pts[p][1]);
      if (c < 0 || (c === 0 && farther)) q = r;
    }
    p = q;
  } while (p !== start && hull.length <= n);
  return hull;
}
function drawShadows(g, view, light, casters) {
  const strength = 0.2 * (1 - smoothstep(0.2, 0.7, light.night));
  if (strength <= 0.003 || !casters.length) return;
  const sun = light.sun;
  const zs = Math.max(0.18, sun[2]);
  const ox = -sun[0] / zs;
  const oy = -sun[1] / zs;
  g.save();
  g.beginPath();
  tracePath(g, view, flatQuad(-RIM, -RIM, EDGE, HARBOR_ROW, 0));
  tracePath(g, view, flatQuad(ROAD_COL, HARBOR_ROW, EDGE, EDGE, 0));
  g.clip();
  g.beginPath();
  for (const { foot, h } of casters) {
    if (h <= 0.01) continue;
    const pts = foot.concat(foot.map(([x, y]) => [x + ox * h, y + oy * h]));
    const hull = wrapHull(pts).map(([x, y]) => [x, y, 0.016]);
    tracePath(g, view, hull);
  }
  g.fillStyle = css(blend([44, 42, 104], [96, 52, 96], light.dusk), strength * (1 + 0.4 * light.dusk));
  g.fill('nonzero');
  g.restore();
}

// —— 方块楼 ——
function drawWindows(g, view, f, floors, lot, fi, light, glows, lampRgb) {
  const [a, b] = f.pts;
  const zb = a[2];
  const zt = f.pts[3][2];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const cols = Math.max(1, Math.round(len * (lot.roof === 'gable' ? 1.2 : 1.7)));
  const fh = (zt - zb) / floors;
  const at = (u, z) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u), z];
  const glassDay = blend(shadeAlbedo(PAL.glass, f.n, light), shadeAlbedo(PAL.glassNight, f.n, light), light.night * 0.7);
  for (let fl = 0; fl < floors; fl++) {
    for (let q = 0; q < cols; q++) {
      const u0 = (q + 0.27) / cols;
      const u1 = (q + 0.73) / cols;
      const z0 = zb + fl * fh + fh * 0.3;
      const z1 = zb + fl * fh + fh * 0.76;
      const quad = [at(u0, z0), at(u1, z0), at(u1, z1), at(u0, z1)];
      const hs = hash3d(lot.seed, fl * 7 + fi, q, 'window');
      if (windowLit(hs, light.night)) {
        const warm = hs < 0.12 ? [196, 232, 255] : blend(lampRgb, [255, 240, 214], hs > 0.5 ? 0.45 : 0);
        fillPoly(g, view, quad, warm);
        if (hs < 0.1) {
          const [sx, sy] = view.pt(...at((u0 + u1) / 2, (z0 + z1) / 2));
          glows.push([sx, sy, 10 * view.k, warm, 0.5]);
        }
      } else {
        fillPoly(g, view, quad, glassDay);
        const glint = 0.4 * (1 - light.night);
        if (glint > 0.02) fillPoly(g, view, [at(u0, z1), at(lerp(u0, u1, 0.55), z1), at(u0, lerp(z0, z1, 0.35))], WHITE, glint);
      }
    }
  }
}
function drawTopEdges(g, view, shown, light) {
  const a = 0.6 * (1 - 0.85 * light.night);
  if (a <= 0.02) return;
  g.strokeStyle = css(WHITE, a);
  g.lineWidth = 1.3 * view.k;
  g.lineCap = 'round';
  g.beginPath();
  for (const f of sideFaces(shown)) {
    const p = view.pt(...f.pts[3]);
    const q = view.pt(...f.pts[2]);
    g.moveTo(p[0], p[1]);
    g.lineTo(q[0], q[1]);
  }
  g.stroke();
}
function drawBuilding(g, view, lot, h, s, light, glows, lampRgb) {
  const x0 = lot.x + 0.09;
  const y0 = lot.y + 0.09;
  const x1 = lot.x + lot.w - 0.09;
  const y1 = lot.y + lot.d - 0.09;
  const wall = PAL.walls[lot.wall];
  const shown = drawSolid(g, view, boxFaces(x0, y0, 0, x1, y1, h), wall, light);
  // 墙脚暗线
  const foot = Math.min(0.06, h * 0.5);
  for (const f of sideFaces(shown)) {
    const [a, b] = f.pts;
    fillPoly(g, view, [a, b, [b[0], b[1], foot], [a[0], a[1], foot]], shadeAlbedo(PAL.plinth, f.n, light), 0.45);
    if (h > 0.08) drawWindows(g, view, f, lot.floors, lot, f.n[0] + 2 * f.n[1] + 3, light, glows, lampRgb);
  }
  if (lot.roof === 'gable') {
    drawGable(g, view, lot, x0, y0, x1, y1, h, s, light);
    return;
  }
  // 平顶：外圈是墙色女儿墙，里面一块中性屋面
  const deck = flatQuad(x0 + 0.06, y0 + 0.06, x1 - 0.06, y1 - 0.06, h + 0.001);
  fillPoly(g, view, deck, shadeAlbedo(PAL.deck, [0, 0, 1], light));
  drawTopEdges(g, view, shown, light);
  if (lot.prop && s > 0.92) {
    const px = x0 + 0.24;
    const py = y0 + 0.24;
    if (lot.prop === 'tank') {
      const ring = ngon(px, py, 0.11, 8, 0.2);
      drawSolid(g, view, frustumFaces(ring, h, h + 0.17), PAL.tank, light);
      drawSolid(g, view, coneFaces(ring, h + 0.17, h + 0.25), PAL.tank, light, 0.92);
    } else {
      drawSolid(g, view, boxFaces(px - 0.1, py - 0.08, h, px + 0.12, py + 0.1, h + 0.12), PAL.vent, light);
    }
  }
}
/** 渔家坡顶：先画两端山墙三角，再画两片坡面（坡面出檐压在山墙前面）。 */
function drawGable(g, view, lot, x0, y0, x1, y1, h, s, light) {
  const rise = 0.3 * clamp(s, 0, 1.2);
  const zr = h + rise;
  const roofAlb = PAL.roofs[lot.roofTone];
  const wall = PAL.walls[lot.wall];
  const o = 0.07;
  let ends;
  let slopes;
  if (lot.ridgeAlongX) {
    const ym = (y0 + y1) / 2;
    ends = [
      face([[x0, y1, h], [x0, y0, h], [x0, ym, zr]], [-1, 0, 0]),
      face([[x1, y0, h], [x1, y1, h], [x1, ym, zr]], [1, 0, 0]),
    ];
    slopes = [
      face([[x0 - o, y0 - o, h], [x1 + o, y0 - o, h], [x1 + o, ym, zr], [x0 - o, ym, zr]], unit3([0, -rise, ym - y0 + o])),
      face([[x1 + o, y1 + o, h], [x0 - o, y1 + o, h], [x0 - o, ym, zr], [x1 + o, ym, zr]], unit3([0, rise, y1 + o - ym])),
    ];
  } else {
    const xm = (x0 + x1) / 2;
    ends = [
      face([[x0, y0, h], [x1, y0, h], [xm, y0, zr]], [0, -1, 0]),
      face([[x1, y1, h], [x0, y1, h], [xm, y1, zr]], [0, 1, 0]),
    ];
    slopes = [
      face([[x0 - o, y1 + o, h], [x0 - o, y0 - o, h], [xm, y0 - o, zr], [xm, y1 + o, zr]], unit3([-rise, 0, xm - x0 + o])),
      face([[x1 + o, y0 - o, h], [x1 + o, y1 + o, h], [xm, y1 + o, zr], [xm, y0 - o, zr]], unit3([rise, 0, x1 + o - xm])),
    ];
  }
  drawSolid(g, view, ends, wall, light);
  drawSolid(g, view, slopes, roofAlb, light);
}

// —— 小件：树、路灯、小车、渔船 ——
function sunOnScreen(view, light, x, y, z) {
  const a = view.pt(x, y, z);
  const b = view.pt(x + light.sun[0] * 0.2, y + light.sun[1] * 0.2, z + light.sun[2] * 0.2);
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}
function drawTree(g, view, tr, s, light, t) {
  if (s <= 0.01) return;
  const leaf = PAL.leaves[Math.floor(hash1d(Math.round(tr.x * 97 + tr.y * 13), 'leaf') * 3)];
  const trunkH = 0.2 * s;
  drawSolid(g, view, boxFaces(tr.x - 0.035, tr.y - 0.035, 0, tr.x + 0.035, tr.y + 0.035, trunkH), PAL.trunk, light);
  const sway = 0.012 * Math.sin(t * 1.9 + tr.x * 3);
  const r = tr.r * s;
  const dark = shadeAlbedo(leaf, [-light.sun[0], -light.sun[1], 0.35], light, 0.95);
  const bright = shadeAlbedo(leaf, unit3([light.sun[0], light.sun[1], light.sun[2] + 0.6]), light, 1.06);
  const [ux, uy] = sunOnScreen(view, light, tr.x, tr.y, trunkH + r);
  if (tr.cone) {
    // 塔松：屏幕上的两层三角，迎光半边亮、背光半边暗
    for (let layer = 0; layer < 2; layer++) {
      const zb = trunkH + layer * r * 0.9;
      const [bx, by] = view.pt(tr.x + sway, tr.y, zb);
      const [ax, ay] = view.pt(tr.x + sway, tr.y, zb + r * 1.8);
      const half = r * view.sc * (1 - layer * 0.22);
      for (const side of [-1, 1]) {
        g.fillStyle = css(side * ux > 0 ? bright : dark);
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(bx + side * half, by);
        g.lineTo(bx, by + half * 0.28);
        g.closePath();
        g.fill();
      }
    }
    return;
  }
  // 圆树：暗色底圆 + 朝太阳一侧偏移的亮圆，裁在底圆里，两色平涂
  const [cx, cy] = view.pt(tr.x + sway, tr.y, trunkH + r);
  const rr = r * view.sc;
  g.fillStyle = css(dark);
  g.beginPath();
  g.arc(cx, cy, rr, 0, TAU);
  g.fill();
  g.save();
  g.clip();
  g.fillStyle = css(bright);
  g.beginPath();
  g.arc(cx + ux * rr * 0.32, cy + uy * rr * 0.32 - rr * 0.12, rr * 0.82, 0, TAU);
  g.fill();
  g.restore();
}
function drawLamp(g, view, lamp, s, light, glows, lampRgb) {
  if (s <= 0.01) return;
  const h = 0.5 * s;
  const a = view.pt(lamp.x, lamp.y, 0);
  const b = view.pt(lamp.x, lamp.y, h);
  g.strokeStyle = css(shadeAlbedo(PAL.pole, [0.7, 0.7, 0], light));
  g.lineWidth = 2.2 * view.k;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
  const on = lampLit(lamp.h, light.night);
  g.fillStyle = css(on ? blend(lampRgb, WHITE, 0.55) : shadeAlbedo(PAL.lampHead, [0, 0, 1], light));
  g.beginPath();
  g.arc(b[0], b[1], 3.6 * view.k, 0, TAU);
  g.fill();
  if (on) {
    glows.push([b[0], b[1], 11 * view.k, lampRgb, 0.9]);
    glows.push([a[0], a[1], 26 * view.k, lampRgb, 0.3]);
  }
}
function drawCart(g, view, c, pose, light, glows) {
  if (!pose.onSlab || pose.pop <= 0.01) return;
  const { x, y, hx, hy } = pose;
  const along = (lo, hi) => (hx !== 0
    ? [x + hx * lo, x + hx * hi].sort((p, q) => p - q)
    : [y + hy * lo, y + hy * hi].sort((p, q) => p - q));
  const span = (lo, hi, wide) => {
    const [a0, a1] = along(lo, hi);
    return hx !== 0 ? [a0, y - wide, a1, y + wide] : [x - wide, a0, x + wide, a1];
  };
  const zs = clamp(pose.pop, 0, 1.25);
  const body = PAL.carts[c.tone];
  const [bx0, by0, bx1, by1] = span(-0.22, 0.22, 0.11);
  drawSolid(g, view, boxFaces(bx0, by0, 0.03, bx1, by1, 0.03 + 0.09 * zs), body, light);
  const [cx0, cy0, cx1, cy1] = span(0.02, 0.2, 0.1);
  drawSolid(g, view, boxFaces(cx0, cy0, 0.12, cx1, cy1, 0.12 + 0.08 * zs), [196, 226, 255], light);
  const [kx0, ky0, kx1, ky1] = span(-0.21, -0.01, 0.105);
  drawSolid(g, view, boxFaces(kx0, ky0, 0.12, kx1, ky1, 0.12 + 0.12 * zs), blend(body, WHITE, 0.25), light);
  if (light.night > 0.2) {
    const f = view.pt(x + hx * 0.23, y + hy * 0.23, 0.08);
    const beam = view.pt(x + hx * 0.85, y + hy * 0.85, 0.02);
    const tail = view.pt(x - hx * 0.23, y - hy * 0.23, 0.08);
    glows.push([f[0], f[1], 6 * view.k, [255, 246, 214], light.night]);
    glows.push([beam[0], beam[1], 20 * view.k, [255, 232, 170], 0.4 * light.night]);
    glows.push([tail[0], tail[1], 5 * view.k, [255, 70, 70], light.night]);
  }
}
const HULL = [[-0.41, -0.15], [0.17, -0.15], [0.42, 0], [0.17, 0.15], [-0.41, 0.15]];
const CABIN = [[-0.32, -0.1], [-0.04, -0.1], [-0.04, 0.1], [-0.32, 0.1]];
function drawBoat(g, view, boat, pose, light, glows, lampRgb) {
  if (pose.pop <= 0.02) return;
  const sink = (1 - Math.min(1, pose.pop)) * 0.3;
  const z = pose.z - sink;
  const hull = turned(pose.x, pose.y, pose.heading, HULL);
  if (pose.onWater && pose.pop > 0.5) {
    // 吃水线一圈白沫，跑起来再拖两道尾迹
    const foam = blend(WHITE, [140, 160, 220], light.night);
    g.strokeStyle = css(foam, 0.6);
    g.lineWidth = 2 * view.k;
    g.beginPath();
    tracePath(g, view, turned(pose.x, pose.y, pose.heading, HULL.map(([u, v]) => [u * 1.08, v * 1.3])).map(([x, y]) => [x, y, pose.z]));
    g.stroke();
    if (pose.speed > 0.2) {
      const wake = Math.min(1, pose.speed / 1.2);
      for (const side of [-1, 1]) {
        const [p, q] = turned(pose.x, pose.y, pose.heading, [[-0.42, side * 0.12], [-0.42 - 0.9 * wake, side * (0.12 + 0.35 * wake)]]);
        const a = view.pt(p[0], p[1], pose.z);
        const b = view.pt(q[0], q[1], pose.z);
        const grad = g.createLinearGradient(a[0], a[1], b[0], b[1]);
        grad.addColorStop(0, css(foam, 0.7));
        grad.addColorStop(1, css(foam, 0));
        g.strokeStyle = grad;
        g.beginPath();
        g.moveTo(a[0], a[1]);
        g.lineTo(b[0], b[1]);
        g.stroke();
      }
    }
  }
  const hf = frustumFaces(hull, z, z + 0.15);
  hf[0].alb = PAL.boatDeck;
  drawSolid(g, view, hf, PAL.hulls[boat.hull], light);
  drawSolid(g, view, frustumFaces(turned(pose.x, pose.y, pose.heading, CABIN), z + 0.15, z + 0.31), PAL.cabin, light);
  const [mx, my] = turned(pose.x, pose.y, pose.heading, [[0.1, 0]])[0];
  const base = view.pt(mx, my, z + 0.15);
  const tip = view.pt(mx, my, z + 0.62);
  g.strokeStyle = css(shadeAlbedo(PAL.pole, [0.7, 0.7, 0], light));
  g.lineWidth = 1.8 * view.k;
  g.beginPath();
  g.moveTo(base[0], base[1]);
  g.lineTo(tip[0], tip[1]);
  g.stroke();
  if (light.night > 0.25) {
    // 出港的船挂大灯、舱窗也亮：夜里全片最后的视线落点
    const sailing = !pose.onWater || pose.speed > 0.7;
    g.fillStyle = css(blend(lampRgb, WHITE, 0.5));
    g.beginPath();
    g.arc(tip[0], tip[1], (sailing ? 4.2 : 3) * view.k, 0, TAU);
    g.fill();
    glows.push([tip[0], tip[1], (sailing ? 26 : 14) * view.k, lampRgb, light.night]);
    if (sailing) {
      const [cx, cy] = turned(pose.x, pose.y, pose.heading, [[-0.18, 0]])[0];
      const [wx, wy] = view.pt(cx, cy, z + 0.23);
      glows.push([wx, wy, 16 * view.k, lampRgb, 0.8 * light.night]);
    }
  }
}

// —— 集装箱、吊车、灯塔 ——
function drawStack(g, view, stack, t, light) {
  for (const box of CONTAINERS) {
    if (box.stack !== stack.id) continue;
    const lift = dropLift(t - box.land);
    if (lift === null) continue;
    const z0 = box.level * BOX.tall + lift;
    const x1 = box.x0 + BOX.len;
    const y1 = box.y0 + BOX.wide;
    const alb = PAL.boxes[box.tone];
    const shown = drawSolid(g, view, boxFaces(box.x0, box.y0, z0, x1, y1, z0 + BOX.tall - 0.02), alb, light);
    // 箱壁的竖向压筋
    g.lineWidth = 1 * view.k;
    for (const f of sideFaces(shown)) {
      const [a, b] = f.pts;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ribs = Math.max(2, Math.round(len * 9));
      g.strokeStyle = css(shadeAlbedo(alb, f.n, light, 0.8), 0.8);
      g.beginPath();
      for (let r = 1; r < ribs; r++) {
        const u = r / ribs;
        const p = view.pt(lerp(a[0], b[0], u), lerp(a[1], b[1], u), z0 + 0.04);
        const q = view.pt(lerp(a[0], b[0], u), lerp(a[1], b[1], u), z0 + BOX.tall - 0.06);
        g.moveTo(p[0], p[1]);
        g.lineTo(q[0], q[1]);
      }
      g.stroke();
    }
  }
}
function drawCrane(g, view, t, light) {
  const s = clamp(springRise(t - CRANE.t0), 0, 1.15);
  if (s <= 0.01) return;
  const Z = (z) => z * s;
  const { x, y } = CRANE;
  const top = CRANE.top;
  drawSolid(g, view, boxFaces(x - 0.3, y - 0.3, 0, x + 0.3, y + 0.3, Z(0.16)), PAL.steel, light);
  drawSolid(g, view, boxFaces(x - 0.1, y - 0.1, Z(0.16), x + 0.1, y + 0.1, Z(top)), PAL.crane, light);
  drawSolid(g, view, boxFaces(x - 0.18, y - 0.15, Z(top - 0.24), x + 0.16, y + 0.15, Z(top)), PAL.cabin, light);
  drawSolid(g, view, boxFaces(CRANE.tailX - 0.5, y - 0.15, Z(top - 0.3), CRANE.tailX, y + 0.15, Z(top)), PAL.steel, light);
  // 小车在吊臂下来回走，钢索吊着一只箱
  const trolley = 4.7 + 1.25 * Math.sin(0.7 * (t - CRANE.t0));
  const hookZ = 1.05 + 0.3 * Math.sin(0.9 * (t - CRANE.t0) + 0.6);
  drawSolid(g, view, boxFaces(trolley - 0.12, y - 0.11, Z(top - 0.08), trolley + 0.12, y + 0.11, Z(top)), PAL.steel, light);
  drawSolid(g, view, boxFaces(CRANE.reachX, y - 0.07, Z(top), CRANE.tailX, y + 0.07, Z(top + 0.12)), PAL.crane, light);
  if (s < 0.9) return;
  const a = view.pt(trolley, y, Z(top - 0.08));
  const b = view.pt(trolley, y, hookZ + 0.3);
  g.strokeStyle = css(shadeAlbedo(PAL.steel, [0.7, 0.7, 0], light));
  g.lineWidth = 1.4 * view.k;
  g.beginPath();
  g.moveTo(a[0], a[1]);
  g.lineTo(b[0], b[1]);
  g.stroke();
  drawSolid(g, view, boxFaces(trolley - 0.32, y - 0.14, hookZ, trolley + 0.32, y + 0.14, hookZ + 0.28), PAL.boxes[0], light);
}
const TOWER_BANDS = 4;
function drawLighthouse(g, view, t, light, st, glows, lampRgb) {
  const s = clamp(springRise(t - LIGHTHOUSE.t0), 0, 1.15);
  if (s <= 0.01) return null;
  const { x, y } = LIGHTHOUSE;
  const base = MOLE.top;
  const bandH = 0.62 * s;
  for (let i = 0; i < TOWER_BANDS; i++) {
    const r0 = 0.27 - i * 0.025;
    const ring = ngon(x, y, r0, 10, 0.1);
    drawSolid(g, view, frustumFaces(ring, base + i * bandH, base + (i + 1) * bandH, (r0 - 0.025) / r0), i % 2 ? PAL.towerRed : PAL.towerWhite, light);
  }
  const zg = base + TOWER_BANDS * bandH;
  drawSolid(g, view, frustumFaces(ngon(x, y, 0.3, 10, 0.1), zg, zg + 0.06 * s), PAL.gallery, light);
  const on = st.beam.on;
  const lantern = blend(PAL.lantern, blend(lampRgb, WHITE, 0.4), on);
  const glass = frustumFaces(ngon(x, y, 0.16, 10, 0.1), zg + 0.06 * s, zg + 0.3 * s);
  for (const f of glass) {
    if (dot3(f.n, view.eye) <= 1e-4) continue;
    fillPoly(g, view, f.pts, blend(shadeAlbedo(PAL.lantern, f.n, light), lantern, on));
  }
  drawSolid(g, view, coneFaces(ngon(x, y, 0.21, 10, 0.1), zg + 0.3 * s, zg + 0.52 * s), PAL.towerRed, light);
  const lampZ = zg + 0.18 * s;
  if (on > 0) {
    const [lx, ly] = view.pt(x, y, lampZ);
    glows.push([lx, ly, 18 * view.k, lampRgb, on]);
  }
  return { x, y, z: lampZ };
}
/** 光束：两道反向的水平光扇绕灯塔转；扫到正对镜头时灯室闪一下。 */
function drawBeams(g, view, st, lamp, lampRgb) {
  const on = st.beam.on;
  if (!lamp || on <= 0) return;
  const [lx, ly] = view.pt(lamp.x, lamp.y, lamp.z);
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (const off of [0, Math.PI]) {
    const a = st.beam.angle + off;
    const reach = 7;
    const p = view.pt(lamp.x + Math.cos(a - 0.1) * reach, lamp.y + Math.sin(a - 0.1) * reach, lamp.z);
    const q = view.pt(lamp.x + Math.cos(a + 0.1) * reach, lamp.y + Math.sin(a + 0.1) * reach, lamp.z);
    const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const grad = g.createLinearGradient(lx, ly, mid[0], mid[1]);
    grad.addColorStop(0, css(lampRgb, 0.42 * on));
    grad.addColorStop(1, css(lampRgb, 0));
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(lx, ly);
    g.lineTo(p[0], p[1]);
    g.lineTo(q[0], q[1]);
    g.closePath();
    g.fill();
    const facing = Math.cos(a) * view.toward[0] + Math.sin(a) * view.toward[1];
    const flare = smoothstep(0.86, 1, facing) * on;
    if (flare > 0) {
      const r = 60 * view.k * flare;
      const fg = g.createRadialGradient(lx, ly, 0, lx, ly, r);
      fg.addColorStop(0, css(blend(lampRgb, WHITE, 0.6), 0.7 * flare));
      fg.addColorStop(1, css(lampRgb, 0));
      g.fillStyle = fg;
      g.fillRect(lx - r, ly - r, 2 * r, 2 * r);
    }
  }
  g.restore();
}
function drawGlows(g, glows) {
  if (!glows.length) return;
  g.save();
  g.globalCompositeOperation = 'lighter';
  for (const [x, y, r, c, a] of glows) {
    const rr = r * 2.2;
    const grad = g.createRadialGradient(x, y, 0, x, y, rr);
    grad.addColorStop(0, css(c, 0.5 * a));
    grad.addColorStop(0.4, css(c, 0.18 * a));
    grad.addColorStop(1, css(c, 0));
    g.fillStyle = grad;
    g.fillRect(x - rr, y - rr, 2 * rr, 2 * rr);
  }
  g.restore();
}

// —— 片名：左上角，粗黑体两字 + 疏排的拉丁数字副行，轻轻上浮 ——
function drawCaption(g, st, W, H) {
  const a = st.caption;
  if (a <= 0.01) return;
  const k = W / 1280;
  const x = 0.062 * W;
  const y = 0.1 * H + (1 - a) * 14 * k;
  g.save();
  g.globalAlpha = a;
  g.textBaseline = 'top';
  g.textAlign = 'left';
  g.shadowColor = 'rgba(18, 12, 60, 0.4)';
  g.shadowBlur = 16 * k;
  g.shadowOffsetY = 3 * k;
  g.fillStyle = '#ffffff';
  const titlePx = Math.round(0.082 * H);
  g.font = `900 ${titlePx}px "NotoSansSC"`;
  let cx = x;
  for (const ch of SCREEN_TEXT.sans[0]) {
    g.fillText(ch, cx, y);
    cx += g.measureText(ch).width + titlePx * 0.08;
  }
  const subPx = Math.round(0.026 * H);
  g.font = `500 ${subPx}px "Barlow"`;
  g.globalAlpha = a * 0.8;
  cx = x + 2 * k;
  const sy = y + titlePx * 1.22;
  for (const ch of SCREEN_TEXT.latin[0]) {
    g.fillText(ch, cx, sy);
    cx += g.measureText(ch).width + subPx * 0.3;
  }
  g.restore();
}

// —— 整帧 ——
function drawFrame(g, st, p, W, H) {
  const view = makeView(st.cam, W, H);
  const cloudView = makeView(st.cam, W, H, { withDrop: false });
  const light = st.light;
  const t = st.t;
  const lampRgb = parseHexColor(p.lampColor, [255, 212, 126]);
  const glows = [];

  drawSky(g, light, W, H, t, view.k);
  drawClouds(g, cloudView, light, t, false);
  drawSlab(g, view, light, st);
  drawGround(g, view, light, st, p.riseStagger);

  const items = [];
  const casters = [];
  const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (const lot of LOTS) {
    if (lot.floors === 0) continue;
    const h = lotHeight(lot, t, p.riseStagger);
    if (h <= 0.004) continue;
    const s = h / (lot.floors * FLOOR_H);
    const roofH = lot.roof === 'gable' ? 0.3 * clamp(s, 0, 1.2) : 0;
    casters.push({ foot: rect(lot.x + 0.09, lot.y + 0.09, lot.x + lot.w - 0.09, lot.y + lot.d - 0.09), h: h + roofH * 0.6 });
    items.push({ key: view.depth(lot.cx, lot.cy), draw: () => drawBuilding(g, view, lot, h, s, light, glows, lampRgb) });
  }
  for (const tr of TREES) {
    const s = clamp(popIn(t - tr.t0), 0, 1.25);
    if (s <= 0.01) continue;
    casters.push({ foot: ngon(tr.x, tr.y, tr.r * s * 0.8, 6), h: (0.2 + tr.r * 1.4) * s });
    items.push({ key: view.depth(tr.x, tr.y), draw: () => drawTree(g, view, tr, s, light, t) });
  }
  for (const lamp of LAMPS) {
    const s = clamp(popIn(t - lamp.t0), 0, 1.25);
    items.push({ key: view.depth(lamp.x, lamp.y), draw: () => drawLamp(g, view, lamp, s, light, glows, lampRgb) });
  }
  for (const c of CARTS) {
    const pose = cartPose(c, t);
    items.push({ key: view.depth(pose.x, pose.y), draw: () => drawCart(g, view, c, pose, light, glows) });
  }
  for (const boat of BOATS) {
    const pose = boatPose(boat, t, st.water.level);
    items.push({ key: view.depth(pose.x, pose.y) + (pose.onWater ? 0 : 0.5), draw: () => drawBoat(g, view, boat, pose, light, glows, lampRgb) });
  }
  for (const stack of STACKS) {
    const landed = CONTAINERS.filter((b) => b.stack === stack.id && t >= b.land).length;
    if (landed) casters.push({ foot: rect(stack.x0, stack.y0, stack.x0 + BOX.len, stack.y0 + BOX.wide), h: landed * BOX.tall });
    items.push({ key: view.depth(stack.x0 + BOX.len / 2, stack.y0 + BOX.wide / 2), draw: () => drawStack(g, view, stack, t, light) });
  }
  const craneS = clamp(springRise(t - CRANE.t0), 0, 1.15);
  if (craneS > 0.01) casters.push({ foot: rect(CRANE.x - 0.1, CRANE.y - 0.1, CRANE.x + 0.1, CRANE.y + 0.1), h: CRANE.top * craneS });
  items.push({ key: view.depth(CRANE.x, CRANE.y), draw: () => drawCrane(g, view, t, light) });
  let lamp = null;
  items.push({ key: view.depth(LIGHTHOUSE.x, LIGHTHOUSE.y), draw: () => { lamp = drawLighthouse(g, view, t, light, st, glows, lampRgb); } });

  drawShadows(g, view, light, casters);
  items.sort((a, b) => a.key - b.key);
  for (const it of items) it.draw();

  drawGlows(g, glows);
  drawBeams(g, view, st, lamp, lampRgb);
  drawClouds(g, cloudView, light, t, true);
  drawCaption(g, st, W, H);
}

// —— 后期：随时段调色 + 暗角（不加颗粒，平涂大面上颗粒会闪） ——
export function gradeAt(t, p) {
  const dusk = duskAt(t);
  const night = nightAt(t);
  const gain = blend(blend([1.01, 1.0, 0.98], [1.05, 0.97, 0.9], dusk), [0.96, 0.98, 1.05], night);
  return {
    gain,
    lift: [4 * night, 6 * night, 16 * night],
    sat: 1.07 - 0.13 * night,
    vignette: p.vignette * (1 + 0.5 * night),
  };
}
function gradeRgba(src, w, h, grade) {
  const out = new Uint8ClampedArray(src.length);
  const lut = [0, 1, 2].map((c) => {
    const table = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      const x = v / 255;
      const curve = x + 0.08 * (x - 0.5) * (1 - Math.abs(2 * x - 1)); // 轻 S 曲线
      table[v] = clamp(curve * 255 * grade.gain[c] + grade.lift[c], 0, 255);
    }
    return table;
  });
  const sat = grade.sat;
  const vig = grade.vignette;
  const hx = (w - 1) / 2 || 1;
  const hy = (h - 1) / 2 || 1;
  for (let y = 0, i = 0; y < h; y++) {
    const ny = (y - hy) / hy;
    for (let x = 0; x < w; x++, i += 4) {
      const nx = (x - hx) / hx;
      const r2 = (nx * nx * 0.8 + ny * ny) / 1.8;
      const v = 1 - vig * r2 * r2;
      const r = lut[0][src[i]];
      const gch = lut[1][src[i + 1]];
      const b = lut[2][src[i + 2]];
      const l = 0.2126 * r + 0.7152 * gch + 0.0722 * b;
      out[i] = (l + (r - l) * sat) * v;
      out[i + 1] = (l + (gch - l) * sat) * v;
      out[i + 2] = (l + (b - l) * sat) * v;
      out[i + 3] = 255;
    }
  }
  return out;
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
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return gradeRgba(rgba, w, h, gradeAt((frame + sub) / NATIVE_FPS, resolved));
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, sub).styleState;
        drawFrame(ctx2d, st, st.params ?? resolved, W, H);
      },
    },
    dispose() {
      frame = null;
    },
  };
}
