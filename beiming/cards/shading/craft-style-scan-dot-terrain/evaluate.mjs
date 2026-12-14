// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 lidar-survey 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/lidar-survey/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 扫描点地形 · 求值侧：北冥浅海一片海藻林的测量短片。
// 这里只放纯函数：拍点表、海床高度场与犁沟几何、量区范围、样条相机，以及每帧的出场量。
// 点云生成、凝面光栅化和仪表字都在 comp.mjs。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, fbm2d, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BPM = 120;
export const BEAT = 60 / BPM; // 0.5 秒 = 12 帧

const onBeat = (n) => n * BEAT;

/** 全片拍点（秒）。每一项都落在半拍格上，自测会逐项核对。 */
export const CUE = Object.freeze({
  sweepIn: onBeat(0), // 首道扫描前锋进场（黑场被逐线扫出）
  sweepOut: onBeat(5), // 前锋扫完，点云齐了
  planeIn: onBeat(5), // 切割面从冠顶上方落下
  peel: onBeat(6), // 第一层
  peelEnd: onBeat(10), // 最后一层，之后半拍近静默
  fuse: onBeat(11), // 第二道前锋：海床点凝成实面（重音）
  fuseEnd: onBeat(13),
  trace: onBeat(12.5), // 犁沟按长度方向点亮
  traceEnd: onBeat(15),
  readIn: onBeat(14), // 读数进场并滚动
  readLand: onBeat(15), // 读数落定
  cut: onBeat(16), // 横切一刀：剖面
  regrow: onBeat(17), // 海藻幽影长回、鲲影远去
  title: onBeat(17.5),
});

/** 切割面在每拍下降到的高度（米，离海床）。第 k 拍从 LEVELS[k] 落到 LEVELS[k+1]。 */
export const PEEL_LEVELS = Object.freeze([26, 20, 14, 8, 2, -1.5]);
const STEP_EASE_BEATS = 0.55;

// ---------- 场地 ----------
/** 场地范围（米）：x 向东，z 向南，y 向上。 */
export const SITE = Object.freeze({ x0: -240, x1: 240, z0: -160, z1: 160 });
/** 量区：只有这里剥层、凝面；之外保持暗点。 */
export const SURVEY = Object.freeze({ x0: -205, x1: 175, z0: -128, z1: 122, soft: 22 });
export const KELP_MAX_M = 24;

/** 海藻林的大尺度斑块值：低于 0.4 是林间空地。海藻生成与海床回波的遮挡稀疏都用它。 */
export function kelpPatch(x, z) {
  return fbm2d(x / 70 + 3.1, z / 70 - 1.9, { octaves: 3, seed: 77 });
}

/** 量区权重 0..1（边缘 soft 米内平滑过渡）。 */
export function surveyWeight(x, z) {
  const s = SURVEY.soft;
  return smoothstep(SURVEY.x0, SURVEY.x0 + s, x) * smoothstep(SURVEY.x1, SURVEY.x1 - s, x)
    * smoothstep(SURVEY.z0, SURVEY.z0 + s, z) * smoothstep(SURVEY.z1, SURVEY.z1 - s, z);
}

// ---------- 犁沟（鲲游过的航迹）----------
const TRACK_KNOTS = [
  [-180, 78], [-128, 50], [-74, 72], [-18, 44], [34, -6], [86, -26], [150, -70],
];
const TRACK_SUBDIV = 40;

function buildTrack() {
  const k = TRACK_KNOTS;
  const pts = [];
  for (let i = 0; i < k.length - 1; i++) {
    const p0 = k[Math.max(0, i - 1)], p1 = k[i], p2 = k[i + 1], p3 = k[Math.min(k.length - 1, i + 2)];
    for (let j = 0; j < TRACK_SUBDIV; j++) {
      const u = j / TRACK_SUBDIV, u2 = u * u, u3 = u2 * u;
      const xy = [0, 1].map((c) => 0.5 * ((2 * p1[c]) + (-p0[c] + p2[c]) * u
        + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * u3));
      pts.push(xy);
    }
  }
  pts.push([...k[k.length - 1]]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, length: cum[cum.length - 1] };
}

export const TRACK = Object.freeze(buildTrack());
/** 犁沟中线总长（米），读数直接取它。 */
export const TRACK_LEN_M = TRACK.length;

/** 犁沟上按弧长比例 u 的点与单位切向。 */
export function trackAt(u) {
  const target = clamp(u, 0, 1) * TRACK.length;
  let i = 1;
  while (i < TRACK.cum.length - 1 && TRACK.cum[i] < target) i++;
  const a = TRACK.pts[i - 1], b = TRACK.pts[i];
  const seg = TRACK.cum[i] - TRACK.cum[i - 1];
  const w = seg > 1e-9 ? (target - TRACK.cum[i - 1]) / seg : 0;
  const tx = (b[0] - a[0]) / (seg || 1), tz = (b[1] - a[1]) / (seg || 1);
  return { x: lerp(a[0], b[0], w), z: lerp(a[1], b[1], w), tx, tz };
}

/** 犁沟横断面（真实米）：中间下凹、两侧翻起的土埂，两端在头尾 7% 长度内收平。 */
export const GROOVE = Object.freeze({ depth: 2.2, berm: 0.55, half: 10 });

export function grooveProfile(d, u) {
  const taper = smoothstep(0, 0.07, u) * smoothstep(1, 0.93, u);
  const g = GROOVE;
  const trough = -g.depth * Math.exp(-((d / g.half) ** 2));
  const ridge = g.berm * Math.exp(-(((Math.abs(d) - 1.75 * g.half) / (0.75 * g.half)) ** 2));
  return taper * (trough + ridge);
}

/** 没有犁沟时的海床起伏（真实米）：大尺度缓坡加斜向沙纹。 */
export function baseFloor(x, z) {
  const broad = (fbm2d(x / 150 + 11.3, z / 150 - 4.7, { octaves: 4, seed: 31 }) - 0.5) * 8;
  const warp = 2.2 * fbm2d(x / 40, z / 40, { octaves: 2, seed: 5 });
  const ripple = 0.025 * Math.sin(((x * 0.83 + z * 0.56) / 8.5) * TAU + 2.4 * warp);
  // 细碎起伏取旋转过的坐标，避开噪声格子方向，读起来不成排。
  const gx = x * 0.8 - z * 0.6, gz = x * 0.6 + z * 0.8;
  const grain = (fbm2d(gx / 4.5 - 7.7, gz / 4.5 + 2.3, { octaves: 3, gain: 0.5, seed: 47 }) - 0.5) * 0.7;
  return broad + ripple + grain;
}

/** 横切位置：犁沟 58% 处，沿法向两侧各 32 米。 */
export const SECTION = Object.freeze((() => {
  const p = trackAt(0.58);
  return { cx: p.x, cz: p.z, dx: -p.tz, dz: p.tx, half: 32 };
})());

// ---------- 相机 ----------
// 每行：时刻, 目标 x, y, z, 距离, 方位（度，0 = 朝北看）, 俯角（度）, 视场（度）
export const CAM_KEYS = Object.freeze([
  [0.0, -24, 0, 12, 560, -6, 60, 36],
  [2.5, -12, 0, 6, 340, -9, 38, 36],
  [3.0, -4, 2, 0, 238, -4, 27, 36],
  [4.0, 8, 3, -4, 196, 6, 21, 36],
  [5.0, 14, 3, -8, 178, 14, 19, 36],
  [5.5, 16, 2, -9, 196, 17, 22, 36],
  [6.5, 8, 0, -4, 288, 11, 32, 36],
  [7.5, 0, 0, 4, 352, 3, 37, 36],
  [10.0, -10, 0, 8, 378, -9, 35, 36],
]);

/** 三次 Hermite 样条穿过关键帧，切向取相邻关键帧的差商，全片 C1 连续。 */
export function cameraAt(t) {
  const K = CAM_KEYS;
  let i = 0;
  while (i < K.length - 2 && t >= K[i + 1][0]) i++;
  const a = K[i], b = K[i + 1];
  const prev = K[Math.max(0, i - 1)], next = K[Math.min(K.length - 1, i + 2)];
  const span = b[0] - a[0];
  const u = clamp((t - a[0]) / span, 0, 1);
  const u2 = u * u, u3 = u2 * u;
  const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
  const ch = [];
  for (let c = 1; c < 8; c++) {
    const ma = ((b[c] - prev[c]) / Math.max(1e-6, b[0] - prev[0])) * span;
    const mb = ((next[c] - a[c]) / Math.max(1e-6, next[0] - a[0])) * span;
    ch.push(h00 * a[c] + h10 * ma + h01 * b[c] + h11 * mb);
  }
  const [tx, ty, tz, dist, yawDeg, pitchDeg, fov] = ch;
  const yaw = (yawDeg * Math.PI) / 180, pitch = (pitchDeg * Math.PI) / 180;
  const fwd = [Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const target = [tx, ty, tz];
  const eye = [tx - fwd[0] * dist, ty - fwd[1] * dist, tz - fwd[2] * dist];
  return { eye, target, fov, dist, yawDeg, pitchDeg };
}

// ---------- 每帧出场量 ----------
const span01 = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const FAR = 1e6;

/** 切割面高度（米，离海床）；还没进场时返回 FAR。 */
export function cutHeightAt(t) {
  if (t < CUE.planeIn) return FAR;
  if (t < CUE.peel) return lerp(32, PEEL_LEVELS[0], easeOutCubic(span01(t, CUE.planeIn, CUE.peel)));
  const steps = PEEL_LEVELS.length - 1;
  const k = Math.min(steps - 1, Math.floor((t - CUE.peel) / BEAT + 1e-9));
  const local = span01(t - CUE.peel - k * BEAT, 0, BEAT * STEP_EASE_BEATS);
  return lerp(PEEL_LEVELS[k], PEEL_LEVELS[k + 1], easeOutCubic(local));
}

/** 首道前锋 x（米）：之前为负无穷（什么都没有），扫完为正无穷。 */
export function sweepFrontAt(t) {
  if (t < CUE.sweepIn) return -FAR;
  if (t > CUE.sweepOut) return FAR;
  return lerp(SITE.x0 - 35, SITE.x1 + 35, smoothstep(0, 1, span01(t, CUE.sweepIn, CUE.sweepOut)));
}

/** 凝面前锋 x（米）：之前为负无穷（还没有实面）；从画面左缘外一点起步，免得头几帧跳出一大块；扫完后置正无穷。 */
export function fuseFrontAt(t) {
  if (t < CUE.fuse) return -FAR;
  if (t > CUE.fuseEnd + BEAT * 1.2) return FAR;
  return lerp(-165, SITE.x1 + 80, smoothstep(0, 1, span01(t, CUE.fuse, CUE.fuseEnd + 0.1)));
}

/** 海藻幽影长回的高度（米）。 */
export function regrowHeightAt(t) {
  if (t < CUE.regrow) return -FAR;
  return lerp(-1.5, 27, smoothstep(0, 1, span01(t, CUE.regrow, CUE.regrow + 2.2)));
}

export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const cam = cameraAt(t);

  const roll = easeOutCubic(span01(t, CUE.readIn, CUE.readLand));
  const landPop = Math.sin(Math.PI * span01(t, CUE.readLand, CUE.readLand + 0.3));
  const scanned = t >= CUE.sweepOut ? 1 : smoothstep(0, 1, span01(t, CUE.sweepIn, CUE.sweepOut));

  // 近静默时略压曝光；凝面重音那一下抬亮再回落。
  const hush = span01(t, CUE.peelEnd, CUE.peelEnd + 0.2) * (1 - span01(t, CUE.fuse - 0.05, CUE.fuse));
  const flash = t >= CUE.fuse ? Math.exp(-(t - CUE.fuse) / 0.22) : 0;
  const closeness = clamp((420 - cam.dist) / 260, 0, 1);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/scan-dot-terrain', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: cam,
      sweepX: sweepFrontAt(t),
      fuseX: fuseFrontAt(t),
      cutY: cutHeightAt(t),
      regrowY: regrowHeightAt(t),
      ghostA: smoothstep(CUE.regrow, CUE.regrow + 0.6, t),
      kunU: span01(t, CUE.regrow, DURATION_SEC + 0.4),
      kunA: smoothstep(CUE.regrow, CUE.regrow + 0.5, t) * (1 - 0.6 * smoothstep(9.4, 10, t)),
      traceU: easeInOutCubic(span01(t, CUE.trace, CUE.traceEnd)),
      instruments: {
        alpha: smoothstep(0.1, 0.55, t),
        scanned,
        exagAlpha: smoothstep(CUE.fuse + 0.35, CUE.fuse + 0.7, t),
      },
      ruler: {
        alpha: smoothstep(CUE.planeIn - 0.1, CUE.planeIn + 0.25, t) * (1 - smoothstep(CUE.peelEnd + 0.35, CUE.peelEnd + 0.75, t)),
      },
      reading: {
        alpha: smoothstep(CUE.readIn, CUE.readIn + 0.3, t),
        valueM: Math.round(TRACK_LEN_M * roll),
        landedM: Math.round(TRACK_LEN_M),
        landed: t >= CUE.readLand,
        pop: 1 + 0.06 * landPop,
      },
      section: {
        alpha: smoothstep(CUE.cut, CUE.cut + 0.3, t),
        draw: easeOutCubic(span01(t, CUE.cut, CUE.cut + 0.5)),
        dims: smoothstep(CUE.cut + 0.45, CUE.cut + 0.75, t),
      },
      titleA: smoothstep(CUE.title, CUE.title + 0.5, t),
      ruleGrow: easeOutCubic(span01(t, CUE.title + 0.2, CUE.title + 0.9)),
      post: {
        exposure: 1 - 0.1 * hush + 0.14 * flash,
        vignette: p.vignette * (0.8 + 0.4 * closeness),
        bloom: p.bloomGain * (1 + 0.6 * flash),
      },
    },
  };
}
