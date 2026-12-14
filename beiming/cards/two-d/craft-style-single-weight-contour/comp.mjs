// 来源：本文件参考 肖雄 sy-style-100 固定快照里 04-lineart 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/04-lineart/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 等粗轮廓线 · 合成侧：整帧用 Canvas2D 描线，所有描线共用同一个线宽。
// 层次：夜空底色与远星点 → 北斗连线 → 海面（从最远一行画起：先填底色消隐，再描这一行；
// 并线前的海流线按行归属一起画，水柱在它所在深度插进去）→ 鲲脊强调线与笔尖光点 → 片名外轮廓
// → 淡入 → 逐像素暗角与逐帧颗粒。process() 是独立的像素滤镜：把输入帧描成等亮度轮廓线。
import card from './card.json' with { type: 'json' };
import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { TAU, clamp, curl2d, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import {
  BLOWHOLE, FLUKE, FLUKE_OUTLINE, FLUKE_ROOT, KUN, SEA, evaluate, kunWorld, rowDepths, rowHalfWidth, seaHeight,
  segmentSpan, settleOf,
} from './evaluate.mjs';

/** 屏上全部文字（自测逐字核对仓库字体子集）。 */
export const SCREEN_TEXT = Object.freeze({
  brush: Object.freeze(['北冥']),
  sans: Object.freeze(['远洋']),
});

const BRUSH = '"MaShanZheng"';
const SANS = '"NotoSansSC"';

/** 远行偏去的冷色（空气透视只改颜色与亮度，不改线宽）。 */
export const FAR_TINT = Object.freeze([118, 140, 190]);

const REF_W = 1280;

// ---------- 海流线 ----------
export const STREAM = Object.freeze({ steps: 46, stepLen: 9.5, scale: 0.0019, drift: 30, swirl: 0.74, push: -0.6, sink: 0.07 });

/** 第 i 条海流线在当前时刻的折线（参考 1280 宽坐标，向西流）。 */
export function traceCurrent(i, t, out = new Float64Array(STREAM.steps * 2)) {
  let x = 30 + 1720 * hash1d(i, 811) - STREAM.drift * t;
  let y = -40 + 800 * hash1d(i, 812) + 7 * Math.sin(0.45 * t + i * 0.7);
  const opts = { scale: STREAM.scale, seed: 5, octaves: 2 };
  for (let j = 0; j < STREAM.steps; j++) {
    out[2 * j] = x;
    out[2 * j + 1] = y;
    const [vx, vy] = curl2d(x, y + 55 * t, opts);
    const m = Math.hypot(vx, vy) + 1e-9;
    x += ((vx / m) * STREAM.swirl + STREAM.push) * STREAM.stepLen;
    y += ((vy / m) * STREAM.swirl + STREAM.sink) * STREAM.stepLen;
  }
  return out;
}

// ---------- 投影 ----------
export function makeView(cam, W, H) {
  const vp = mat4.mul(mat4.perspective(cam.fov, W / H, 0.1, 400), mat4.lookAt(cam.eye, cam.target));
  return (x, y, z) => {
    const q = projectPerspective([x, y, z], vp, W, H);
    return q.w > 0.6 ? q : null;
  };
}

/** 一行海面的屏幕折线；有点落到镜头后面就返回 null（整行不画）。 */
export function sampleRow(r, st, view, xs, ys) {
  const R = st.params.rowCount;
  const z = rowDepths(R)[r];
  const half = rowHalfWidth(z);
  const n = SEA.points;
  for (let q = 0; q < n; q++) {
    const x = -half + (2 * half * q) / (n - 1);
    const pt = view(x, seaHeight(x, z, st.t, st.params.kunRise), z);
    if (!pt) return null;
    xs[q] = pt.x;
    ys[q] = pt.y;
  }
  return z;
}

// ---------- 颜色 ----------
const css = (rgb, a) => `rgba(${rgb[0] | 0},${rgb[1] | 0},${rgb[2] | 0},${clamp(a, 0, 1).toFixed(3)})`;

function lookOf(p) {
  return {
    line: parseHexColor(p.lineColor),
    ground: parseHexColor(p.groundColor),
    accent: parseHexColor(p.accentColor),
  };
}

/** 第 d（0 近 .. 1 远）行的颜色与不透明度。 */
export function rowInk(look, d) {
  const k = 0.68 * d ** 1.15;
  return {
    rgb: [lerp(look.line[0], FAR_TINT[0], k), lerp(look.line[1], FAR_TINT[1], k), lerp(look.line[2], FAR_TINT[2], k)],
    a: lerp(0.96, 0.3, d ** 0.85),
  };
}

const CURRENT_ALPHA = 0.2;

// ---------- 描线工具（线宽只在 drawFrame 开头设一次）----------
function polyline(ctx, xs, ys, i0, i1) {
  ctx.beginPath();
  ctx.moveTo(xs[i0], ys[i0]);
  for (let q = i0 + 1; q <= i1; q++) ctx.lineTo(xs[q], ys[q]);
  ctx.stroke();
}

function rowAt(xs, ys, qf) {
  const q0 = Math.min(xs.length - 2, Math.floor(qf));
  const w = qf - q0;
  return [lerp(xs[q0], xs[q0 + 1], w), lerp(ys[q0], ys[q0 + 1], w)];
}

// ---------- 天空 ----------
const SKY_DOTS = Object.freeze(Array.from({ length: 70 }, (_, i) => [
  20 + 1240 * hash1d(i, 301), 8 + 230 * hash1d(i, 302) ** 1.4, 0.18 + 0.35 * hash1d(i, 303),
]));

/** 北斗七星（参考坐标）：斗口在左，斗柄向右上弯。 */
export const DIPPER_STARS = Object.freeze([
  [952, 74], [966, 134], [1046, 150], [1064, 98], [1130, 84], [1184, 80], [1240, 104],
]);
const DIPPER_LINKS = Object.freeze([[0, 1], [1, 2], [2, 3], [3, 0], [3, 4], [4, 5], [5, 6]]);

function drawSky(ctx, st, look, W, H, s) {
  const top = look.ground.map((c) => c * 0.62);
  const haze = look.ground.map((c, i) => lerp(c, look.line[i], 0.05));
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, css(top, 1));
  g.addColorStop(0.42, css(haze, 1));
  g.addColorStop(1, css(look.ground, 1));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  for (const [x, y, a] of SKY_DOTS) {
    ctx.fillStyle = css(look.line, a * 0.6);
    ctx.fillRect(x * s, y * s, Math.max(1, s), Math.max(1, s));
  }
  const dp = st.dipper;
  if (dp.alpha <= 0.002) return;
  ctx.strokeStyle = css(look.line, 0.85 * dp.alpha);
  const lens = DIPPER_LINKS.map(([a, b]) => Math.hypot(DIPPER_STARS[b][0] - DIPPER_STARS[a][0], DIPPER_STARS[b][1] - DIPPER_STARS[a][1]));
  let budget = dp.u * lens.reduce((acc, v) => acc + v, 0);
  const lit = new Set([0]);
  DIPPER_LINKS.forEach(([a, b], k) => {
    if (budget <= 0) return;
    const w = Math.min(1, budget / lens[k]);
    budget -= lens[k];
    const [ax, ay] = DIPPER_STARS[a];
    const [bx, by] = DIPPER_STARS[b];
    ctx.beginPath();
    ctx.moveTo(ax * s, ay * s);
    ctx.lineTo(lerp(ax, bx, w) * s, lerp(ay, by, w) * s);
    ctx.stroke();
    if (w >= 1) lit.add(b);
  });
  for (const k of lit) {
    ctx.beginPath();
    ctx.arc(DIPPER_STARS[k][0] * s, DIPPER_STARS[k][1] * s, 3.2 * s, 0, TAU);
    ctx.stroke();
  }
}

// ---------- 水柱 ----------
const JETS = 22;

function drawSpout(ctx, st, view, look) {
  const { age, alpha } = st.spout;
  if (alpha <= 0.002) return;
  const base = seaHeight(BLOWHOLE.x, BLOWHOLE.z, st.t, st.params.kunRise) + 0.15;
  ctx.strokeStyle = css(look.line, 0.85 * alpha);
  for (let j = 0; j < JETS; j++) {
    const az = (TAU * j) / JETS + 0.4 * hash1d(j, 71);
    const tilt = 0.1 + 0.3 * hash1d(j, 72);
    const v = 9.5 + 2.2 * hash1d(j, 73);
    const tau1 = age;
    const tau0 = Math.max(0, age - 0.55);
    ctx.beginPath();
    let started = false;
    for (let k = 0; k <= 14; k++) {
      const tau = lerp(tau0, tau1, k / 14);
      const y = base + Math.cos(tilt) * v * tau - 4.9 * tau * tau;
      if (y < base - 0.4) break;
      const reach = Math.sin(tilt) * v * tau;
      const q = view(BLOWHOLE.x + Math.cos(az) * reach, y, BLOWHOLE.z + Math.sin(az) * reach);
      if (!q) continue;
      if (started) ctx.lineTo(q.x, q.y);
      else { ctx.moveTo(q.x, q.y); started = true; }
    }
    if (started) ctx.stroke();
  }
}

// ---------- 尾鳍 ----------
/** 板面局部 (u, v) 转世界坐标。 */
function flukePoint(st, u, v) {
  const a = FLUKE.facing + st.fluke.sway;
  return [FLUKE_ROOT.x + u * Math.cos(a), st.fluke.lift + v, FLUKE_ROOT.z + u * Math.sin(a)];
}

function drawFluke(ctx, st, view, look, d) {
  if (!st.fluke.live) return;
  const pts = [];
  for (const [u, v] of FLUKE_OUTLINE) {
    const q = view(...flukePoint(st, u, v));
    if (!q) return;
    pts.push([q.x, q.y]);
  }
  const ink = rowInk(look, d);
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = css(look.ground, 1);
  ctx.fill();
  ctx.clip();
  // 板面上的等高线：等距水平线，裁在轮廓里，和海面行一个线宽。
  ctx.strokeStyle = css(ink.rgb, ink.a * 0.8);
  for (let v = -2.6; v < FLUKE.tip + 0.6; v += 0.45) {
    const a = view(...flukePoint(st, -FLUKE.span - 1, v));
    const b = view(...flukePoint(st, FLUKE.span + 1, v));
    if (!a || !b) continue;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = css(ink.rgb, ink.a);
  ctx.beginPath();
  pts.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
}

// ---------- 海面 ----------
function drawSea(ctx, st, view, look, W, H, s) {
  const R = st.params.rowCount;
  const NP = SEA.points;
  const PER = SEA.perRow;
  const xs = new Float64Array(NP);
  const ys = new Float64Array(NP);
  const flow = new Float64Array(STREAM.steps * 2);
  const grow = Math.max(2, Math.floor(STREAM.steps * st.penGrow));
  const blend = st.solid >= 0.999 ? 'source-over' : 'lighter';
  // 立在海面上的东西按自己的深度插进行序：比它远的行先画，比它近的行再盖上来。
  const props = [
    { z: BLOWHOLE.z, draw: () => drawSpout(ctx, st, view, look) },
    { z: FLUKE_ROOT.z, draw: () => drawFluke(ctx, st, view, look, depthShare(FLUKE_ROOT.z, R)) },
  ].sort((a, b) => b.z - a.z);
  const flushProps = (zRow) => {
    while (props.length && props[0].z > zRow) props.shift().draw();
  };

  for (let r = R - 1; r >= 0; r--) {
    const z = rowDepths(R)[r];
    flushProps(z);
    if (sampleRow(r, st, view, xs, ys) === null) continue;
    const d = r / (R - 1);
    if (st.solid > 0) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = css(look.ground, st.solid);
      ctx.beginPath();
      ctx.moveTo(xs[0], H + 20 * s);
      for (let q = 0; q < NP; q++) ctx.lineTo(xs[q], ys[q]);
      ctx.lineTo(xs[NP - 1], H + 20 * s);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalCompositeOperation = blend;
    const ink = rowInk(look, d);
    if (!st.currentsLive) {
      ctx.strokeStyle = css(ink.rgb, ink.a);
      polyline(ctx, xs, ys, 0, NP - 1);
      continue;
    }
    for (let k = 0; k < PER; k++) {
      const i = r * PER + k;
      const m = settleOf(i, st.t, R, PER);
      const [u0, u1] = segmentSpan(k, PER);
      ctx.strokeStyle = css(ink.rgb, lerp(CURRENT_ALPHA, ink.a, m));
      if (m >= 1) {
        // 并完的段就是这一行本身的一截：首尾和相邻段共点。
        polyline(ctx, xs, ys, Math.round(u0 * (NP - 1)), Math.round(u1 * (NP - 1)));
        continue;
      }
      traceCurrent(i, st.t, flow);
      ctx.beginPath();
      for (let j = 0; j < grow; j++) {
        const [rx, ry] = rowAt(xs, ys, lerp(u0, u1, j / (STREAM.steps - 1)) * (NP - 1));
        const x = lerp(flow[2 * j] * s, rx, m);
        const y = lerp(flow[2 * j + 1] * s, ry, m);
        if (j) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      }
      ctx.stroke();
    }
  }
  ctx.globalCompositeOperation = 'source-over';
  flushProps(-Infinity);
}

/** 世界深度 z 在行序里的位置 0（最近）..1（最远）。 */
function depthShare(z, R) {
  const depths = rowDepths(R);
  let r = 0;
  while (r < R - 1 && depths[r] < z) r++;
  return r / (R - 1);
}

// ---------- 鲲脊强调线 ----------
export const SPINE_SAMPLES = 96;

export function spinePoints(st, view) {
  const pts = [];
  for (let k = 0; k <= SPINE_SAMPLES; k++) {
    const { x, z } = kunWorld(lerp(-1.0, 0.86, k / SPINE_SAMPLES) * KUN.half, 0);
    const q = view(x, seaHeight(x, z, st.t, st.params.kunRise) + 0.06, z);
    if (q) pts.push([q.x, q.y]);
  }
  return pts;
}

function drawSpine(ctx, st, view, look, s) {
  if (!st.trace.live) return;
  const pts = spinePoints(st, view);
  const n = Math.max(2, Math.round(pts.length * st.trace.u));
  if (pts.length < 2) return;
  ctx.strokeStyle = css(look.accent, 1);
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let k = 1; k < n; k++) ctx.lineTo(pts[k][0], pts[k][1]);
  ctx.stroke();
  // 笔尖光点只用径向渐变填充，不叠宽线。
  const [hx, hy] = pts[n - 1];
  const flare = st.trace.u < 1 ? 1 : Math.exp(-(st.t - st.trace.endT) * 1.8);
  const rad = (st.trace.u < 1 ? 34 : 60) * s;
  const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, rad);
  g.addColorStop(0, css(look.accent, 0.85 * flare));
  g.addColorStop(0.22, css(look.accent, 0.3 * flare));
  g.addColorStop(1, css(look.accent, 0));
  ctx.fillStyle = g;
  ctx.fillRect(hx - rad, hy - rad, 2 * rad, 2 * rad);
}

// ---------- 片名 ----------
export const TITLE = Object.freeze({ x: 84, y: 198, size: 108, ruleY: 26, ruleLen: 136, subY: 62, subSize: 21, subGap: 11 });

function drawTitle(ctx, st, look, s) {
  const tt = st.title;
  if (tt.write <= 0.001) return;
  const x = TITLE.x * s;
  const y = TITLE.y * s;
  ctx.save();
  ctx.font = `400 ${Math.round(TITLE.size * s)}px ${BRUSH}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const w = ctx.measureText(SCREEN_TEXT.brush[0]).width;
  ctx.beginPath();
  ctx.rect(x - 10 * s, y - TITLE.size * 1.2 * s, (w + 20 * s) * tt.write, TITLE.size * 1.6 * s);
  ctx.clip();
  ctx.strokeStyle = css(look.line, 0.95);
  ctx.strokeText(SCREEN_TEXT.brush[0], x, y);
  ctx.restore();
  if (tt.rule > 0.001) {
    ctx.strokeStyle = css(look.line, 0.8);
    ctx.beginPath();
    ctx.moveTo(x + 3 * s, y + TITLE.ruleY * s);
    ctx.lineTo(x + (3 + TITLE.ruleLen * tt.rule) * s, y + TITLE.ruleY * s);
    ctx.stroke();
  }
  if (tt.sub > 0.001) {
    ctx.save();
    ctx.font = `300 ${Math.round(TITLE.subSize * s)}px ${SANS}`;
    ctx.letterSpacing = `${Math.round(TITLE.subGap * s)}px`;
    ctx.fillStyle = css(look.line, 0.82 * tt.sub);
    ctx.fillText(SCREEN_TEXT.sans[0], x + 4 * s, y + TITLE.subY * s);
    ctx.restore();
  }
}

// ---------- 后期：暗角与逐帧颗粒（renderCanvas 与 process 共用）----------
export function finishFrame(data, W, H, frame, p) {
  const cx = W / 2;
  const cy = H / 2;
  const inv = 1 / Math.hypot(cx, cy);
  const amp = p.grain * 255;
  const seed = 7919 + (frame | 0) * 104729;
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i += 4) {
      const v = 1 - p.vignette * smoothstep(0.4, 1.05, Math.hypot(x - cx, y - cy) * inv);
      const g = (hash2d(x, y, seed) - 0.5) * amp;
      data[i] = data[i] * v + g;
      data[i + 1] = data[i + 1] * v + g;
      data[i + 2] = data[i + 2] * v + g;
    }
  }
  return data;
}

/** 一整帧（不含后期）的描线；测试用录制上下文也走这一条。 */
export function drawFrame(ctx, st, W, H) {
  const p = st.params;
  const s = W / REF_W;
  const look = lookOf(p);
  const view = makeView(st.camera, W, H);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.lineWidth = p.lineWeight * s;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  drawSky(ctx, st, look, W, H, s);
  drawSea(ctx, st, view, look, W, H, s);
  drawSpine(ctx, st, view, look, s);
  drawTitle(ctx, st, look, s);
  if (st.fadeIn < 1) {
    ctx.fillStyle = `rgba(0,0,0,${(1 - st.fadeIn).toFixed(3)})`;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
}

// ---------- 像素滤镜：等亮度轮廓线 ----------
/** 把输入帧按亮度分成等距档位，档位交界处画一像素宽的线；档位随时间缓慢漂移。 */
export function contourFrame(rgba, w, h, st, p) {
  const look = lookOf(p);
  const L = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const o = (yy * w + xx) * 4;
          acc += 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2];
          n++;
        }
      }
      L[y * w + x] = acc / (n * 255);
    }
  }
  const levels = Math.max(4, Math.round(p.rowCount / 4));
  const phase = st.t * 0.4;
  const band = (k) => Math.floor(L[k] * levels + phase);
  const out = new Uint8ClampedArray(rgba.length);
  for (let y = 0, k = 0; y < h; y++) {
    for (let x = 0; x < w; x++, k++) {
      const b = band(k);
      const edge = (x + 1 < w && band(k + 1) !== b) || (y + 1 < h && band(k + w) !== b);
      const o = k * 4;
      const rgb = edge ? look.line.map((c) => c * (0.5 + 0.5 * L[k])) : look.ground;
      out[o] = rgb[0];
      out[o + 1] = rgb[1];
      out[o + 2] = rgb[2];
      out[o + 3] = rgba[o + 3];
    }
  }
  return finishFrame(out, w, h, st.frame, p);
}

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
      applyPostToCanvas: false,
      process(rgba, size) {
        const [w, h] = checkRgba(rgba, size, card.id);
        if (frame === null) throw new Error(`${card.id}: call apply(f, dt) before process()`);
        return contourFrame(rgba, w, h, current(), resolved);
      },
      renderCanvas(ctx2d, size, externalState = null) {
        const [W, H] = size;
        const st = externalState?.camera ? externalState : current();
        drawFrame(ctx2d, st, W, H);
        const img = ctx2d.getImageData(0, 0, W, H);
        finishFrame(img.data, W, H, st.frame, st.params);
        ctx2d.putImageData(img, 0, 0);
      },
    },
    dispose() {},
  };
}
