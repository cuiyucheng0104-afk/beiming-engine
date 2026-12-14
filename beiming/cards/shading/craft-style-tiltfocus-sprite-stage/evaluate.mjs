// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 hd-2d 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/hd-2d/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 景深点阵舞台：数据侧。夜港微缩场景里渔人提灯走过栈桥、桥灯一盏盏亮起、鲲浮出水面。
// 相机、灯、焦点逐帧平滑；精灵画面只在 spriteRate 的整张之间换。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 60;
export const DURATION_SEC = 10;
export const FRAME_ASPECT = 16 / 9;
/** 精灵一个像素对应的米数（人身约 40 px，合 1.6 m；画布上方留出举灯的空间）。 */
export const SPRITE_PX_M = 1 / 25;
export const FISHER_W = 30;
export const FISHER_H = 46;
/** 提灯的光源从灯笼朝镜头挪开的距离（m），免得把拿灯的精灵烧白。 */
export const LAMP_TOWARD_LENS = 0.45;
/** 焦带中心在屏幕高度上的钳位。 */
export const BAND_CLAMP = [0.2, 0.8];

export const HARBOR = Object.freeze({
  seaY: -0.5,
  deckY: 0.25,
  quayY: 0.32,
  walk: Object.freeze({ x0: -1.4, x1: 6.2, z: 0.12, t0: 0.15, t1: 4.7 }),
  // 栈桥北沿的三盏桥灯，渔人走过灯位 0.35 m 后点亮。
  posts: Object.freeze([
    Object.freeze({ x: -0.3, z: -0.98, h: 1.9, seed: 11 }),
    Object.freeze({ x: 2.5, z: -0.98, h: 1.9, seed: 23 }),
    Object.freeze({ x: 5.3, z: -0.98, h: 1.9, seed: 37 }),
  ]),
  liftAt: 5.05,
  turnAt: 6.85,
  // 鲲：身长方向斜着横在镜头前（yaw 为身轴与 +x 的夹角），尾鳍在身后竖起。
  kun: Object.freeze({ x: 11.4, z: -4.8, yaw: 0.42, len: 5.2, ry: 1.45, half: 2.1, yLow: -3.4, yHigh: -0.92, t0: 6.45, t1: 8.75 }),
  spotStart: 7.3,
  spotGap: 0.15,
  chapter: Object.freeze({ t0: 0.25, t1: 2.95 }),
  dialog: Object.freeze({ t0: 4.95, typeFrom: 5.15, voice: 1.95, t1: 7.05 }),
  titleAt: 7.75,
});

/** 码头上的三间屋（墙体范围、墙高、坡顶高、窗与门在正面上的横向位置，单位 m）。 */
export const HOUSES = Object.freeze([
  Object.freeze({ x0: -9.4, x1: -5.6, z0: -6.0, z1: -3.3, h: 2.15, rise: 1.05, windows: [[0.45, 1.25], [2.55, 3.35]], door: [1.55, 2.25] }),
  Object.freeze({ x0: -14.6, x1: -10.6, z0: -7.4, z1: -4.5, h: 2.35, rise: 1.15, windows: [[0.5, 1.3], [2.7, 3.5]], door: [1.7, 2.4] }),
  Object.freeze({ x0: -7.2, x1: -4.2, z0: -11.6, z1: -9.0, h: 1.95, rise: 0.95, windows: [[0.4, 1.1], [1.9, 2.6]], door: null }),
]);

/** 门口红灯笼的位置：门右侧 0.25 m、墙外 0.25 m。 */
export const DOOR_LANTERNS = Object.freeze(HOUSES.filter((h) => h.door).map((h) => Object.freeze([h.x0 + h.door[1] + 0.25, HARBOR.quayY + 1.6, h.z1 + 0.25])));

/** 鲲身局部坐标（沿身轴 along、横向 side）转世界水平坐标。 */
export function kunToWorld(along, side) {
  const k = HARBOR.kun;
  const c = Math.cos(k.yaw);
  const s = Math.sin(k.yaw);
  return [k.x + along * c - side * s, k.z + along * s + side * c];
}

/** 鲲背上沿脊线两侧排开的光点（身局部坐标 [along, side]，单位 m），从头到尾按顺序点亮。 */
export const KUN_SPOTS = Object.freeze((() => {
  const out = [];
  for (let i = 0; i < 11; i++) {
    const along = lerp(3.8, -3.9, i / 10);
    const side = (i % 2 === 0 ? 1 : -1) * (0.42 + 0.12 * Math.sin(i * 1.7)) * Math.sqrt(Math.max(0, 1 - (along / 5.2) ** 2));
    out.push(Object.freeze([along, side]));
  }
  return out;
})());

/** 每张画的提灯手位（精灵像素，原点在脚底中点，x 朝精灵面向，y 朝上）。 */
export const LANTERN_GRIP = Object.freeze({
  stride0: [7, 12.5], stride1: [7, 13.5], stride2: [7, 12.5], stride3: [7, 13.5],
  rest0: [7, 12.5], rest1: [7, 13.5],
  lift0: [9, 37.5], lift1: [9, 38.5],
  gaze0: [9, 37.5], gaze1: [9, 38.5],
});

// 相机关键帧：[时间, 机位, 看点, 视场角]。每段都是单调三次插值，不过冲。
const CAMERA_KEYS = [
  [0.0, [-11.5, 15.8, 22.5], [-1.2, 0.3, -0.8], 30],
  [3.3, [-4.0, 9.8, 15.6], [2.6, 0.5, -0.2], 30],
  [5.3, [1.2, 5.3, 10.3], [5.4, 0.85, 0.05], 30],
  [7.0, [2.0, 5.5, 10.0], [6.0, 0.8, -0.3], 31],
  // 收尾机位横在渔人与鲲连线的垂线上：两者离镜头一样远、在画面上一样高，同时落在焦带里。
  [10.0, [19.0, 10.2, 8.4], [9.3, 0.15, -2.7], 34],
];

/** 单调三次 Hermite（加权调和平均斜率），首尾速度为零；每个分量独立插值。 */
export function glidePath(keys) {
  const ts = keys.map((k) => k[0]);
  const n = ts.length;
  const dims = keys[0][1].length;
  const slopes = [];
  for (let d = 0; d < dims; d++) {
    const ys = keys.map((k) => k[1][d]);
    const sec = [];
    for (let k = 0; k < n - 1; k++) sec.push((ys[k + 1] - ys[k]) / (ts[k + 1] - ts[k]));
    const m = new Array(n).fill(0);
    for (let k = 1; k < n - 1; k++) {
      const a = sec[k - 1];
      const b = sec[k];
      if (a * b <= 0) continue;
      const h0 = ts[k] - ts[k - 1];
      const h1 = ts[k + 1] - ts[k];
      m[k] = (3 * (h0 + h1)) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b);
    }
    slopes.push({ ys, m });
  }
  return (t) => {
    const tc = clamp(t, ts[0], ts[n - 1]);
    let k = 0;
    while (k < n - 2 && tc > ts[k + 1]) k++;
    const h = ts[k + 1] - ts[k];
    const s = (tc - ts[k]) / h;
    const s2 = s * s;
    const s3 = s2 * s;
    const out = new Array(dims);
    for (let d = 0; d < dims; d++) {
      const { ys, m } = slopes[d];
      out[d] = (2 * s3 - 3 * s2 + 1) * ys[k] + (s3 - 2 * s2 + s) * h * m[k]
        + (-2 * s3 + 3 * s2) * ys[k + 1] + (s3 - s2) * h * m[k + 1];
    }
    return out;
  };
}

const camEyePath = glidePath(CAMERA_KEYS.map((k) => [k[0], k[1]]));
const camLookPath = glidePath(CAMERA_KEYS.map((k) => [k[0], k[2]]));
const camFovPath = glidePath(CAMERA_KEYS.map((k) => [k[0], [k[3]]]));

export function cameraAt(t) {
  return { eye: camEyePath(t), target: camLookPath(t), fov: camFovPath(t)[0] };
}

/** 火苗呼吸：三条不同频率正弦相加，约 ±20 %。 */
export function flameFlicker(t, seed = 0) {
  return 1 + 0.09 * Math.sin(t * 11.3 + seed * 1.91) + 0.07 * Math.sin(t * 17.9 + seed * 3.17)
    + 0.04 * Math.sin(t * 29.7 + seed * 0.73);
}

/** 一个灯的亮度同时决定光强（亮度的 1.3 次方）、灯晕透明度和灯晕大小。 */
export function lightDrive(level) {
  const v = Math.max(0, level);
  return { power: v ** 1.3, glowAlpha: clamp(v * 0.85, 0, 1.2), glowScale: 0.55 + 0.45 * Math.min(v, 1.4) };
}

/** 梯形速度剖面：起步与收步各占 acc 的时间比例，中段匀速。 */
function strideProgress(u, acc = 0.12) {
  const x = clamp(u, 0, 1);
  const vmax = 1 / (1 - acc);
  if (x < acc) return 0.5 * vmax * (x * x) / acc;
  if (x > 1 - acc) return 1 - 0.5 * vmax * ((1 - x) * (1 - x)) / acc;
  return vmax * (x - acc / 2);
}

export function fisherXAt(t) {
  const w = HARBOR.walk;
  return lerp(w.x0, w.x1, strideProgress((t - w.t0) / (w.t1 - w.t0)));
}

// 每盏桥灯的点亮时刻：渔人走过灯位 0.35 m 的那一刻（离线二分求出，结果固定）。
export const POST_IGNITE = Object.freeze(HARBOR.posts.map((p) => {
  const goal = p.x + 0.35;
  let lo = HARBOR.walk.t0;
  let hi = HARBOR.walk.t1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (fisherXAt(mid) < goal) lo = mid;
    else hi = mid;
  }
  return Number(((lo + hi) / 2).toFixed(4));
}));

/** 桥灯：点亮瞬间冲一下再落回呼吸。 */
export function postLevel(i, t) {
  const t0 = POST_IGNITE[i];
  if (t < t0) return 0;
  const k = t - t0;
  const rise = clamp(k / 0.07, 0, 1);
  const kick = 0.55 * Math.exp(-k / 0.13);
  return rise * (0.92 + kick) * flameFlicker(t, HARBOR.posts[i].seed);
}

export function lanternLevel(t) {
  const base = lerp(0.7, 1.05, smoothstep(HARBOR.liftAt, HARBOR.liftAt + 0.3, t));
  return base * flameFlicker(t, 5);
}

export function kunRiseAt(t) {
  const k = HARBOR.kun;
  return easeOutCubic(smoothstep(k.t0, k.t1, t));
}

/** 鲲背光点：第 i 个在 spotStart + i·spotGap 点亮，0.1 s 内亮满。 */
export function spotLevels(t) {
  return KUN_SPOTS.map((_, i) => clamp((t - (HARBOR.spotStart + i * HARBOR.spotGap)) / 0.1, 0, 1));
}

/** 站立时的画面名：只用整张时刻 heldT 决定，两张呼吸交替约 1.5 Hz。 */
export function restPoseAt(heldT) {
  const breath = Math.floor(heldT * 1.5) % 2;
  if (heldT >= HARBOR.turnAt) return `gaze${breath}`;
  if (heldT >= HARBOR.liftAt) return `lift${breath}`;
  return `rest${breath}`;
}

function horizontalToward(from, to) {
  const dx = to[0] - from[0];
  const dz = to[2] - from[2];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, 0, dz / l];
}

export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  // 精灵时钟：整张号与整张时刻。
  const spriteStep = Math.floor(t * p.spriteRate + 1e-9);
  const heldT = spriteStep / p.spriteRate;
  // 步行张序跟着画速走：每张换一个步态，四张一循环。
  const w = HARBOR.walk;
  const walking = heldT >= w.t0 && heldT < w.t1;
  const pose = walking ? `stride${spriteStep % 4}` : restPoseAt(heldT);
  const blink = !walking && spriteStep % 19 === 7;

  const cam = cameraAt(t);
  const fisher = [fisherXAt(t), HARBOR.deckY, w.z];
  const toLens = horizontalToward(fisher, cam.eye);
  const right = [toLens[2], 0, -toLens[0]];
  const kun = HARBOR.kun;
  const gazeDir = heldT >= HARBOR.turnAt ? horizontalToward(fisher, [kun.x, 0, kun.z]) : [1, 0, 0];
  const facing = gazeDir[0] * right[0] + gazeDir[2] * right[2] >= 0 ? 1 : -1;

  const grip = LANTERN_GRIP[pose];
  const lantern = [
    fisher[0] + right[0] * grip[0] * facing * SPRITE_PX_M,
    fisher[1] + grip[1] * SPRITE_PX_M,
    fisher[2] + right[2] * grip[0] * facing * SPRITE_PX_M,
  ];
  const lanternLight = [
    lantern[0] + toLens[0] * LAMP_TOWARD_LENS,
    lantern[1] + 0.05,
    lantern[2] + toLens[2] * LAMP_TOWARD_LENS,
  ];
  const lanternLvl = lanternLevel(t);
  const posts = HARBOR.posts.map((_, i) => postLevel(i, t));
  const rise = kunRiseAt(t);
  const kunY = lerp(kun.yLow, kun.yHigh, rise);
  const spots = spotLevels(t);

  // 焦点：渔人胸口；第三幕交给鲲背。
  const handover = smoothstep(7.35, 8.9, t);
  const chest = [fisher[0], fisher[1] + 0.95, fisher[2]];
  const kunTop = [kun.x, kunY + kun.ry, kun.z];
  const subject = [lerp(chest[0], kunTop[0], handover), lerp(chest[1], kunTop[1], handover), lerp(chest[2], kunTop[2], handover)];
  const view = mat4.lookAt(cam.eye, cam.target, [0, 1, 0]);
  const proj = mat4.perspective(cam.fov, FRAME_ASPECT, 0.3, 400);
  const sp = projectPerspective(subject, mat4.mul(proj, view), 1, 1);
  const bandCenter = clamp(sp.y, BAND_CLAMP[0], BAND_CLAMP[1]);
  const focusDist = Math.hypot(subject[0] - cam.eye[0], subject[1] - cam.eye[1], subject[2] - cam.eye[2]);

  const d = HARBOR.dialog;
  const dialogAlpha = smoothstep(d.t0, d.t0 + 0.2, t) * (1 - smoothstep(d.t1 - 0.25, d.t1, t));
  const typed = clamp((t - d.typeFrom) / (d.voice * 0.92), 0, 1);
  const chapterAlpha = smoothstep(HARBOR.chapter.t0, HARBOR.chapter.t0 + 0.5, t)
    * (1 - smoothstep(HARBOR.chapter.t1 - 0.55, HARBOR.chapter.t1, t));
  const titleAlpha = smoothstep(HARBOR.titleAt, HARBOR.titleAt + 0.8, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/tiltfocus-sprite-stage', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      spriteStep,
      heldT,
      cam,
      fisher: { pos: fisher, pose, facing, blink, walking },
      toLens,
      lantern: { pos: lantern, light: lanternLight, level: lanternLvl },
      posts,
      kun: { rise, y: kunY, spots, ringAge: t - kun.t0 },
      focus: { subject, dist: focusDist, bandCenter, handover },
      ui: {
        chapterAlpha,
        dialogAlpha,
        dialogSlide: 1 - easeOutCubic(smoothstep(d.t0, d.t0 + 0.28, t)),
        typed,
        caretOn: typed >= 1 && Math.floor(t * 3.2) % 2 === 0,
        titleAlpha,
      },
    },
  };
}
