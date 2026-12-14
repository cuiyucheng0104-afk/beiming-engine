// 来源：本文件参考 肖雄 sy-style-100 固定快照里 11-bauhaus 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/11-bauhaus/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { vec3 } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutCubic } from '../../_style-lib/noise.mjs';
import { applyPaperGrainVignette, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  FLOOR_Y,
  KEY_LIGHT,
  OUTLINES,
  PLATES,
  PLY_HALF,
  SHEET,
  WALL_Z,
  evaluate,
  makeView,
  plateFrame,
  platePoint,
  rateOf,
} from './evaluate.mjs';

// 原色构成海报 · 合成侧：Canvas2D 上的透视画室。
// 先画暖白纸墙和地面，再把每块板沿着六个略偏的光线方向投到墙上和地上，叠出带半影的软影；
// 然后由远到近画板：五层胶合板的木边、朝镜头那一面的漆色（朝光亮、背光暗、转到某个角度闪一下），
// 离焦的板按光圈虚化。对齐之后在屏幕空间压题字、印章和裁切线；颗粒与暗角在 process() 里逐像素做。

// 屏上文字白名单：只用仓库 fonts/ 子集里已有的字（自测逐字核对）；K、U、N 是代码画的字母板，不走字体。
export const ON_SCREEN = Object.freeze({
  sans: Object.freeze(['远航未止']),
  brush: Object.freeze(['北冥']),
  latin: Object.freeze(['2026·12']),
});
const TAGLINE = '远航未止';
const SEAL = '北冥';
const IMPRINT = '2026·12';

// —— 漆色：红、黄、蓝、黑四种，加木边两色与影子色 ——
export const INKS = Object.freeze({
  red: Object.freeze([202, 46, 34]),
  yellow: Object.freeze([236, 174, 30]),
  blue: Object.freeze([28, 58, 136]),
  ink: Object.freeze([28, 26, 24]),
});
const PLY_LIGHT = [228, 194, 148];
const PLY_DARK = [186, 144, 98];
const SHADE_TONE = [78, 58, 42];
const SHEEN = [255, 249, 238];
const PLIES = 5;
const NEAR = 0.05;
// 漆面受光：对齐机位上正对镜头的面系数正好为 1，翻转时才变亮变暗
const LIT_BASE = 1 - 0.58 * KEY_LIGHT[2];

const css = (c, a = 1) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;
const scaleRgb = (c, k) => [clamp(c[0] * k, 0, 255), clamp(c[1] * k, 0, 255), clamp(c[2] * k, 0, 255)];

function signedArea(loop) {
  let a = 0;
  for (let i = 0; i < loop.length; i++) {
    const p = loop[i];
    const q = loop[(i + 1) % loop.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

/** 相机空间多边形按近裁面裁一刀（地面和墙会伸到镜头后面）。 */
function clipNear(loop) {
  const out = [];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    const ina = a[2] >= NEAR;
    const inb = b[2] >= NEAR;
    if (ina) out.push(a);
    if (ina !== inb) {
      const k = (NEAR - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, NEAR]);
    }
  }
  return out;
}

function tracePx(g, loop) {
  g.moveTo(loop[0][0], loop[0][1]);
  for (let i = 1; i < loop.length; i++) g.lineTo(loop[i][0], loop[i][1]);
  g.closePath();
}

function worldPolyPx(view, pts) {
  const c = clipNear(pts.map((p) => view.toCam(p)));
  return c.length >= 3 ? c.map((q) => view.toPx(q)) : null;
}

// —— 画室：纸墙 + 地面，墙上一片柔光，墙角压一道暗 ——
function drawStudio(g, W, H, view, paper) {
  g.fillStyle = css(paper);
  g.fillRect(0, 0, W, H);
  const span = 600;
  const wall = worldPolyPx(view, [[-span, FLOOR_Y, WALL_Z], [span, FLOOR_Y, WALL_Z], [span, span, WALL_Z], [-span, span, WALL_Z]]);
  const floor = worldPolyPx(view, [[-span, FLOOR_Y, WALL_Z], [-span, FLOOR_Y, WALL_Z + span], [span, FLOOR_Y, WALL_Z + span], [span, FLOOR_Y, WALL_Z]]);
  // 墙上一片柔光：铺满整幅，墙两端以外也是同一张纸，不露出边界
  const pool = view.toCam([-4.8, 3.4, WALL_Z]);
  if (pool[2] > NEAR) {
    const [px, py] = view.toPx(pool);
    const gr = g.createRadialGradient(px, py, 0, px, py, H * 1.05);
    gr.addColorStop(0, css([255, 253, 246], 0.5));
    gr.addColorStop(1, css([255, 253, 246], 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, W, H);
  }
  const corner = view.toCam([0, FLOOR_Y, WALL_Z]);
  if (floor) {
    // 地面边缘虚一点，墙角像一道圆弧的影棚弯
    g.fillStyle = css(scaleRgb(paper, 0.91));
    g.filter = `blur(${(H / 90).toFixed(2)}px)`;
    g.beginPath();
    tracePx(g, floor);
    g.fill();
    g.filter = 'none';
    const near = view.toCam([0, FLOOR_Y, WALL_Z + 2.6]);
    if (corner[2] > NEAR && near[2] > NEAR) {
      const a = view.toPx(corner);
      const b = view.toPx(near);
      const gr = g.createLinearGradient(a[0], a[1], b[0], b[1]);
      gr.addColorStop(0, css(SHADE_TONE, 0.2));
      gr.addColorStop(1, css(SHADE_TONE, 0));
      g.fillStyle = gr;
      g.beginPath();
      tracePx(g, floor);
      g.fill();
    }
  }
  if (wall && corner[2] > NEAR) {
    const up = view.toCam([0, FLOOR_Y + 1.6, WALL_Z]);
    if (up[2] > NEAR) {
      const a = view.toPx(corner);
      const b = view.toPx(up);
      const gr = g.createLinearGradient(a[0], a[1], b[0], b[1]);
      gr.addColorStop(0, css(SHADE_TONE, 0.14));
      gr.addColorStop(1, css(SHADE_TONE, 0));
      g.fillStyle = gr;
      g.beginPath();
      tracePx(g, wall);
      g.fill();
    }
  }
  return { wall, floor };
}

// —— 软影：沿主光把每块板投到墙上和地上，半影宽度按板到墙（或地）的距离乘光源张角，用模糊画出来 ——
function shadowLoops(view, s, onWall) {
  const dir = KEY_LIGHT;
  const loops = [];
  let gap = 0;
  let depth = 0;
  for (const loop of s.mid) {
    const pts = loop.map((p) => {
      const k = onWall ? (p[2] - WALL_Z) / dir[2] : (p[1] - FLOOR_Y) / dir[1];
      gap = Math.max(gap, k);
      const c = view.toCam([p[0] - dir[0] * k, p[1] - dir[1] * k, p[2] - dir[2] * k]);
      depth = Math.max(depth, c[2]);
      return c;
    });
    const c = clipNear(pts);
    if (c.length >= 3) loops.push(c.map((q) => view.toPx(q)));
  }
  return { loops, gap, depth };
}

function drawShadows(g, view, solids, regions, soft, lens, H) {
  const spread = 0.01 + 0.07 * soft; // 光源张角（弧度）
  for (const [region, onWall] of [[regions.wall, true], [regions.floor, false]]) {
    if (!region) continue;
    g.save();
    g.beginPath();
    tracePx(g, region);
    g.clip();
    g.fillStyle = css(SHADE_TONE, 0.24);
    for (const s of solids) {
      const { loops, gap, depth } = shadowLoops(view, s, onWall);
      if (!loops.length || depth < NEAR) continue;
      const blur = (gap * spread / depth) * lens * (H / 2) * 0.5;
      g.filter = `blur(${Math.max(0.5, blur).toFixed(2)}px)`;
      g.beginPath();
      for (const l of loops) tracePx(g, l);
      g.fill(s.p.form.kind === 'ring' ? 'evenodd' : 'nonzero');
    }
    g.filter = 'none';
    g.restore();
  }
}

// —— 板 ——
function buildSolids(st) {
  const solids = [];
  for (const p of PLATES) {
    const m = st.plates[p.i];
    if (!m.shown) continue;
    const fr = plateFrame(p, m);
    const mid = OUTLINES[p.i].map((loop) => loop.map((q) => platePoint(fr, q, 0)));
    solids.push({ p, m, fr, mid });
  }
  return solids;
}

function drawSolid(g, view, s, focusDist, aperture, H) {
  const { p, fr } = s;
  const camC = view.toCam(fr.c);
  if (camC[2] < NEAR * 4) return;
  const toEye = vec3.sub(view.eye, fr.c);
  const facing = vec3.dot(fr.normal, toEye) >= 0 ? 1 : -1;
  const n = vec3.scale(fr.normal, facing);

  // 景深：离焦距越远越虚，光圈收到零后全清
  const coc = aperture * 6.5 * (H / 720) * Math.abs(camC[2] - focusDist) / camC[2];
  g.filter = coc > 0.35 ? `blur(${coc.toFixed(2)}px)` : 'none';

  // 五层胶合板的木边：每层一圈侧面小四边形，深浅两色交替，统一成同一绕向后一次填完
  const layers = [];
  for (let j = 0; j <= PLIES; j++) {
    const w = -PLY_HALF + (2 * PLY_HALF * j) / PLIES;
    layers.push(OUTLINES[p.i].map((loop) => loop.map((q) => view.toPx(view.toCam(platePoint(fr, q, w))))));
  }
  for (const [tone, parity] of [[PLY_LIGHT, 0], [PLY_DARK, 1]]) {
    g.beginPath();
    for (let j = parity; j < PLIES; j += 2) {
      const A = layers[j];
      const B = layers[j + 1];
      for (let li = 0; li < A.length; li++) {
        const a = A[li];
        const b = B[li];
        for (let i = 0; i < a.length; i++) {
          const i2 = (i + 1) % a.length;
          const quad = [a[i], a[i2], b[i2], b[i]];
          if (signedArea(quad) < 0) quad.reverse();
          tracePx(g, quad);
        }
      }
    }
    g.fillStyle = css(tone);
    g.fill('nonzero');
  }

  // 朝镜头那一面上漆
  const face = layers[facing > 0 ? PLIES : 0];
  const lit = LIT_BASE + 0.58 * Math.max(0, vec3.dot(n, KEY_LIGHT));
  const rule = p.form.kind === 'ring' ? 'evenodd' : 'nonzero';
  g.beginPath();
  for (const l of face) tracePx(g, l);
  g.fillStyle = css(scaleRgb(INKS[p.role], lit));
  g.fill(rule);
  // 转到镜面角时，柔光箱在漆面上闪一下
  const v = vec3.norm(toEye);
  const r = vec3.sub(vec3.scale(n, 2 * vec3.dot(v, n)), v);
  const glint = clamp((vec3.dot(r, KEY_LIGHT) - 0.9) / 0.09, 0, 1);
  if (glint > 0.01) {
    g.fillStyle = css(SHEEN, 0.42 * glint * glint);
    g.fill(rule);
  }
  g.filter = 'none';
}

// —— 对齐之后压上去的版面字：题字从左往右划开，印章盖下，四角裁切线 ——
function drawImprint(g, W, H, st, paper) {
  const half = (H / 2) * st.zoom;
  const at = (u, v) => [W / 2 + u * half, H / 2 - v * half];
  g.save();
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  if (st.tagline > 0) {
    const [x, y] = at(0.0, -0.64);
    const px = Math.round(0.13 * half);
    g.font = `900 ${px}px "NotoSansSC"`;
    const tw = g.measureText(TAGLINE).width;
    g.save();
    g.beginPath();
    g.rect(x - 2, y - px, (tw + 4) * easeOutCubic(st.tagline), px * 2);
    g.clip();
    g.fillStyle = css(INKS.ink);
    g.fillText(TAGLINE, x, y);
    g.restore();
  }
  if (st.crop > 0) {
    g.globalAlpha = st.crop;
    const [x, y] = at(0.0, -0.8);
    g.font = `500 ${Math.round(0.042 * half)}px "Barlow"`;
    g.fillStyle = css(INKS.ink, 0.85);
    g.fillText(IMPRINT, x, y);
    // 裁切角标：四个朝里的直角，版心之外不画东西
    g.strokeStyle = css(INKS.ink, 0.8);
    g.lineWidth = Math.max(1, H / 480);
    const arm = 0.07 * half;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const [cx, cy] = at(sx * SHEET.hw, sy * SHEET.hh);
        g.beginPath();
        g.moveTo(cx - sx * arm, cy);
        g.lineTo(cx, cy);
        g.lineTo(cx, cy + sy * arm);
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  }
  if (st.stamp > 0) {
    const k = easeOutCubic(st.stamp);
    const side = 0.17 * half * (1 + 0.35 * (1 - k));
    const [cx, cy] = at(1.46, 0.8);
    g.globalAlpha = k;
    g.fillStyle = css(INKS.red);
    g.fillRect(cx - side / 2, cy - side / 2, side, side);
    g.fillStyle = css(paper);
    g.textAlign = 'center';
    g.font = `400 ${Math.round(side * 0.4)}px "MaShanZheng"`;
    g.fillText(SEAL[0], cx, cy - side * 0.22);
    g.fillText(SEAL[1], cx, cy + side * 0.22);
    g.globalAlpha = 1;
  }
  g.restore();
}

function drawFrame(g, W, H, st, params) {
  const paper = parseHexColor(params.paperColor, [233, 225, 208]);
  const view = makeView(st.cam, W, H);
  const regions = drawStudio(g, W, H, view, paper);
  const solids = buildSolids(st);
  drawShadows(g, view, solids, regions, params.shadowSoft, st.cam.lens, H);
  const focusDist = vec3.dist(st.cam.eye, st.cam.target);
  const order = solids
    .map((s) => ({ s, z: view.toCam(s.fr.c)[2] }))
    .sort((a, b) => b.z - a.z || a.s.p.i - b.s.p.i);
  for (const { s } of order) drawSolid(g, view, s, focusDist, st.aperture, H);
  drawImprint(g, W, H, st, paper);
}

export function create(ctx = {}, params = {}) {
  const resolved = resolveStyleParams(card, params);
  const fps = rateOf(ctx);
  let frame = null;
  return {
    apply(f, _dt = 0) {
      frame = Number.isFinite(f) ? f : 0;
    },
    object: {
      applyPostToCanvas: true,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        // 颗粒按帧换（不锁纸），纸纤维更淡；暗角收住四角
        return applyPaperGrainVignette(rgba, [w, h], {
          grain: resolved.grain,
          fiber: resolved.grain * 0.5,
          vignette: resolved.vignette,
          warmth: 0.02,
          seed: 7919,
          frame: Math.round(frame * (30 / fps)),
          lockToPaper: false,
        });
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState ?? evaluate(ctx, resolved, frame ?? 0, 0).styleState;
        drawFrame(ctx2d, W, H, st, st.params ?? resolved);
      },
    },
    dispose() {},
  };
}
