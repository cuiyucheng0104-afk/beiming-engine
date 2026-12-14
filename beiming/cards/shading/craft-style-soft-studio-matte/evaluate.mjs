// 来源：本文件参考 肖雄 sy-style-100 固定快照里 05-3d 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/05-3d/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 柔光影棚实体 · 求值侧：100 拍每分的拍点表、圆饼灯塔逐拍落成、软胶小鲲游入喷珠、灯球点亮与片名落字。
// 题材：北冥港口的玩具灯塔——三节圆角圆饼踩着拍子叠成塔身，玻璃灯球落顶；一尾软胶小鲲游来，
// 从喷水孔顶出一颗银珠落在台上；下一小节灯塔亮起，片名「远航」逐字落下。
// 长度单位约 10 厘米；地面 y = 0，背墙在 z = WALL_Z。纯同构模块，不读时钟、不用全局随机数。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp, easeInOutSine, easeOutBack, easeOutCubic, lerp, smoothstep, TAU,
} from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const TEMPO_BPM = 100;
export const BEAT_SEC = 60 / TEMPO_BPM;
export const BAR_SEC = BEAT_SEC * 4;
const onBeat = (n) => n * BEAT_SEC;

// 影棚：地面与背墙之间是半径 COVE_R 的四分之一圆弧，法线连续，看不出墙角。
export const WALL_Z = -3.4;
export const COVE_R = 1.7;
export const GRAVITY = 24;
const DROP_HEIGHT = 3.6;
const CONTACT_SEC = 0.09;

export const PODIUM = Object.freeze({ x: 0, z: 0, r: 1.15, h: 0.32, round: 0.07 });
export const TOWER = Object.freeze([
  Object.freeze({ id: 'base', r: 0.44, h: 0.3, round: 0.085, tone: 'teal', landBeat: 1 }),
  Object.freeze({ id: 'band', r: 0.37, h: 0.34, round: 0.08, tone: 'cream', landBeat: 2 }),
  Object.freeze({ id: 'crown', r: 0.31, h: 0.24, round: 0.075, tone: 'coral', landBeat: 3 }),
]);
export const LAMP = Object.freeze({ r: 0.2, landBeat: 4, onBeat: 12 });
export const BUOYS = Object.freeze([
  Object.freeze({ id: 'buoy-east', x: 1.62, z: 0.8, r: 0.17, tone: 'butter', landBeat: 5 }),
  Object.freeze({ id: 'buoy-west', x: -1.28, z: 1.42, r: 0.13, tone: 'mint', landBeat: 6 }),
]);
export const KUN_TIMES = Object.freeze({ enter: onBeat(5), arrive: onBeat(8), spout: onBeat(9) });
// 喷水孔在小鲲本体坐标里的位置（头朝 +x、背朝 +y）。
export const KUN_BLOWHOLE = Object.freeze([0.14, 0.3, 0]);
export const PEARL = Object.freeze({ r: 0.12, landBeat: 10, x: 0.56, z: 0.62 });
const PEARL_GRAVITY = 9;
export const TITLE_CHARS = Object.freeze([
  Object.freeze({ ch: '远', beat: 12 }),
  Object.freeze({ ch: '航', beat: 12.5 }),
]);
export const SUBTITLE = '1:24';
const SUBTITLE_BEAT = 13.5;

/** 全片所有着地时刻（秒），供自测核对拍点。 */
export const LANDINGS = Object.freeze([
  ...TOWER.map((p) => Object.freeze({ id: p.id, t: onBeat(p.landBeat) })),
  Object.freeze({ id: 'lamp', t: onBeat(LAMP.landBeat) }),
  ...BUOYS.map((b) => Object.freeze({ id: b.id, t: onBeat(b.landBeat) })),
  Object.freeze({ id: 'pearl', t: onBeat(PEARL.landBeat) }),
]);

// 镜头关键帧：宽景看落成 → 左摇迎小鲲 → 微距浅景深 → 追银珠 → 拉回英雄镜头。
const CAMERA_KEYS = Object.freeze([
  Object.freeze({ t: 0.0, eye: [1.1, 1.62, 6.4], look: [0, 0.98, 0], fov: 33, ap: 0.45 }),
  Object.freeze({ t: 2.4, eye: [0.55, 1.5, 6.0], look: [0, 1.04, 0.1], fov: 33, ap: 0.45 }),
  Object.freeze({ t: 3.6, eye: [-0.5, 1.34, 4.9], look: [-0.95, 1.02, 0.45], fov: 32, ap: 0.8 }),
  Object.freeze({ t: 4.8, eye: [-0.82, 1.3, 2.6], look: [-1.32, 1.1, 0.45], fov: 30, ap: 1.4 }),
  Object.freeze({ t: 6.0, eye: [0.55, 1.2, 4.4], look: [-0.3, 0.85, 0.35], fov: 31, ap: 0.9 }),
  Object.freeze({ t: 7.2, eye: [0.35, 1.62, 5.4], look: [-0.25, 1.0, 0.1], fov: 33, ap: 0.55 }),
  Object.freeze({ t: 10.0, eye: [0.15, 1.66, 4.85], look: [-0.25, 1.03, 0.1], fov: 33, ap: 0.55 }),
]);
const TOWER_FOCUS = Object.freeze([0, 0.95, 0]);

function badArg(message) {
  return Object.assign(new Error(`${card.id}: ${message}`), { code: 'usage.bad-argument' });
}

/**
 * 自由落体 → 贴地压扁一段接触时间 → 逐次衰减的回弹；着地时刻恰好是 landAt。
 * 返回离地高度、竖向缩放（下落略拉长、接触时压扁）与本次接触的压扁量。
 */
export function bouncePose(t, landAt, height, restitution, squash, gravity = GRAVITY) {
  const fallSec = Math.sqrt((2 * height) / gravity);
  const s = t - (landAt - fallSec);
  if (s < 0) return { visible: false, lift: height, sy: 1, contact: 0 };
  if (s < fallSec) {
    const k = s / fallSec;
    return { visible: true, lift: height - 0.5 * gravity * s * s, sy: 1 + 0.12 * squash * k * k, contact: 0 };
  }
  let u = s - fallSec;
  let speed = gravity * fallSec;
  let amount = squash;
  for (let hop = 0; hop < 6; hop++) {
    if (u < CONTACT_SEC) {
      const press = Math.sin((Math.PI * u) / CONTACT_SEC);
      return { visible: true, lift: 0, sy: 1 - amount * press, contact: amount * press };
    }
    u -= CONTACT_SEC;
    speed *= restitution;
    amount *= restitution;
    const air = (2 * speed) / gravity;
    if (u < air) return { visible: true, lift: speed * u - 0.5 * gravity * u * u, sy: 1, contact: 0 };
    u -= air;
  }
  return { visible: true, lift: 0, sy: 1, contact: 0 };
}

/** 灯塔：三节圆饼逐拍落下；上面一节着地时，下面各节跟着被压一下（体积守恒：水平放大 1/√sy）。 */
function towerPose(t) {
  const hits = TOWER.map((p) => bouncePose(t, onBeat(p.landBeat), DROP_HEIGHT, 0.34, 0.22));
  const lampHit = bouncePose(t, onBeat(LAMP.landBeat), DROP_HEIGHT, 0.3, 0);
  const pieces = [];
  let top = PODIUM.h;
  let restTop = PODIUM.h;
  for (let i = 0; i < TOWER.length; i++) {
    const p = TOWER[i];
    const b = hits[i];
    let load = 0;
    for (let j = i + 1; j < TOWER.length; j++) load += 0.4 * hits[j].contact;
    const sy = b.sy * (1 - load);
    const landed = t >= onBeat(p.landBeat);
    const bottom = (landed ? top : restTop) + b.lift;
    pieces.push({
      id: p.id, tone: p.tone, visible: b.visible, x: PODIUM.x, z: PODIUM.z,
      bottom, r: p.r, h: p.h, round: p.round, sy, sxz: 1 / Math.sqrt(sy),
    });
    if (b.visible) top = bottom + p.h * sy;
    restTop += p.h;
  }
  const lampBottom = (t >= onBeat(LAMP.landBeat) ? top : restTop) + lampHit.lift;
  return { pieces, lampCenter: [PODIUM.x, lampBottom + LAMP.r, PODIUM.z], lampVisible: lampHit.visible };
}

function buoyPose(t) {
  return BUOYS.map((b) => {
    const hit = bouncePose(t, onBeat(b.landBeat), 2.8, 0.5, 0.3);
    return { id: b.id, tone: b.tone, visible: hit.visible, x: b.x, z: b.z, bottom: hit.lift, r: b.r, sy: hit.sy, sxz: 1 / Math.sqrt(hit.sy) };
  });
}

const bump = (t, a, b) => (t > a && t < b ? Math.sin((Math.PI * (t - a)) / (b - a)) : 0);

/** 小鲲：缓出游入、两拍一次起伏、一拍一次摆尾；到位后转向灯塔与镜头，喷珠时点头鼓一下。 */
export function kunPose(t) {
  const { enter, arrive, spout } = KUN_TIMES;
  const u = clamp((t - enter) / (arrive - enter));
  const e = easeOutCubic(u);
  const settle = smoothstep(arrive - 0.6, arrive + 0.4, t);
  const after = Math.max(0, t - arrive);
  const x = lerp(-5.0, -1.35, e) + 0.05 * Math.sin((TAU * after) / BAR_SEC) * settle;
  const z = lerp(1.35, 0.52, e) + 0.22 * Math.sin(Math.PI * e) + 0.04 * Math.sin((TAU * after) / (2 * BAR_SEC)) * settle;
  const bobPhase = (TAU * t) / (2 * BEAT_SEC);
  const y = 1.12 + 0.06 * Math.sin(bobPhase);
  const yaw = lerp(0.18, -0.3, smoothstep(arrive - 0.8, arrive + 0.6, t));
  const nod = bump(t, spout - 0.15, spout + 0.35);
  const pitch = 0.1 * Math.cos(bobPhase) + 0.26 * nod;
  const tail = lerp(0.38, 0.14, settle) * Math.sin((TAU * t) / BEAT_SEC);
  const fin = 0.25 * Math.sin((TAU * t) / BEAT_SEC + 1.2);
  const puff = bump(t, spout - 0.08, spout + 0.22);
  return { visible: t >= enter - 1e-9, pos: [x, y, z], yaw, pitch, tail, fin, puff };
}

/** 小鲲本体坐标 → 世界坐标（先绕 x 横滚 0、再绕 z 俯仰、再绕 y 偏航）。 */
export function kunLocalToWorld(pose, local) {
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const cy = Math.cos(pose.yaw), sy = Math.sin(pose.yaw);
  const px = cp * local[0] - sp * local[1];
  const py = sp * local[0] + cp * local[1];
  const pz = local[2];
  return [pose.pos[0] + cy * px + sy * pz, pose.pos[1] + py, pose.pos[2] - sy * px + cy * pz];
}

const PEARL_START = Object.freeze(kunLocalToWorld(kunPose(KUN_TIMES.spout), KUN_BLOWHOLE));
const PEARL_REST = Object.freeze([PEARL.x, PODIUM.h + PEARL.r, PEARL.z]);

/** 银珠：喷水孔里顶出，抛物线落到台面，再轻跳两下。 */
export function pearlPose(t) {
  const t0 = KUN_TIMES.spout;
  const t1 = onBeat(PEARL.landBeat);
  if (t < t0) return { visible: false, c: [...PEARL_START], r: PEARL.r };
  const T = t1 - t0;
  if (t < t1) {
    const s = t - t0;
    const c = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const g = k === 1 ? -PEARL_GRAVITY : 0;
      const v0 = (PEARL_REST[k] - PEARL_START[k] - 0.5 * g * T * T) / T;
      c[k] = PEARL_START[k] + v0 * s + 0.5 * g * s * s;
    }
    return { visible: true, c, r: PEARL.r };
  }
  const vy0 = (PEARL_REST[1] - PEARL_START[1] + 0.5 * PEARL_GRAVITY * T * T) / T;
  let speed = Math.abs(vy0 - PEARL_GRAVITY * T) * 0.38;
  let u = t - t1;
  let lift = 0;
  for (let hop = 0; hop < 5; hop++) {
    const air = (2 * speed) / PEARL_GRAVITY;
    if (u < air) { lift = speed * u - 0.5 * PEARL_GRAVITY * u * u; break; }
    u -= air;
    speed *= 0.38;
  }
  return { visible: true, c: [PEARL_REST[0], PEARL_REST[1] + lift, PEARL_REST[2]], r: PEARL.r };
}

/** 灯球：点灯拍后亮起，之后每拍一次轻闪。 */
export function lampGlow(t) {
  const on = smoothstep(onBeat(LAMP.onBeat), onBeat(LAMP.onBeat) + 0.22, t);
  if (on <= 0) return 0;
  const sinceBeat = ((t % BEAT_SEC) + BEAT_SEC) % BEAT_SEC;
  return on * (0.82 + 0.18 * Math.exp(-((sinceBeat / 0.09) ** 2)));
}

function splinePoint(a, b, c, d, u) {
  const u2 = u * u, u3 = u2 * u;
  return b + 0.5 * u * (c - a) + u2 * (a - 2.5 * b + 2 * c - 0.5 * d) + u3 * (1.5 * (b - c) + 0.5 * (d - a));
}

function cameraAt(t, kun) {
  let i = 0;
  while (i < CAMERA_KEYS.length - 2 && t >= CAMERA_KEYS[i + 1].t) i++;
  const k0 = CAMERA_KEYS[Math.max(0, i - 1)];
  const k1 = CAMERA_KEYS[i];
  const k2 = CAMERA_KEYS[i + 1];
  const k3 = CAMERA_KEYS[Math.min(CAMERA_KEYS.length - 1, i + 2)];
  const u = clamp((t - k1.t) / (k2.t - k1.t));
  const pick = (key) => [0, 1, 2].map((j) => splinePoint(k0[key][j], k1[key][j], k2[key][j], k3[key][j], u));
  const eye = pick('eye');
  const look = pick('look');
  const fov = lerp(k1.fov, k2.fov, easeInOutSine(u));
  const aperture = lerp(k1.ap, k2.ap, easeInOutSine(u));
  const wKun = smoothstep(3.0, 3.8, t) * (1 - smoothstep(5.3, 5.8, t));
  const wPearl = smoothstep(5.3, 5.8, t) * (1 - smoothstep(6.9, 7.4, t));
  const wTower = 1 - wKun - wPearl;
  const focusPoint = [0, 1, 2].map((j) => TOWER_FOCUS[j] * wTower + kun.pos[j] * wKun + PEARL_REST[j] * wPearl);
  // 对焦在主体朝镜头的表面上，而不是它的中心。
  const focusDist = Math.hypot(focusPoint[0] - eye[0], focusPoint[1] - eye[1], focusPoint[2] - eye[2]) - 0.12 * wKun - 0.25 * wTower;
  return { eye, target: look, fov, aperture, focusPoint, focusDist };
}

/** 纯数据求值：镜头、各物体姿态、灯球、片名时序。 */
export function evaluate(ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const fps = Number.isFinite(ctx?.fps) && ctx.fps > 0 ? ctx.fps : NATIVE_FPS;
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  if (frame < 0) throw badArg('frame must be non-negative');
  const t = clamp((frame + sub) / fps, 0, DURATION_SEC);
  const tower = towerPose(t);
  const kun = kunPose(t);
  const pearl = pearlPose(t);
  const camera = cameraAt(t, kun);
  const titleChars = TITLE_CHARS.map(({ ch, beat }) => {
    const t0 = onBeat(beat);
    const k = clamp((t - t0) / 0.42);
    return { ch, alpha: smoothstep(t0, t0 + 0.18, t), drop: 1 - easeOutBack(k, 2.2) };
  });
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/soft-studio-matte', fps }),
      frame,
      t,
      beat: t / BEAT_SEC,
      params: p,
      camera,
      exposure: lerp(0.22, 1, smoothstep(0, 0.5, t)),
      podium: { ...PODIUM },
      tower: tower.pieces,
      lamp: { visible: tower.lampVisible, c: tower.lampCenter, r: LAMP.r, glow: lampGlow(t) },
      buoys: buoyPose(t),
      kun,
      pearl,
      text: {
        chars: titleChars,
        subtitle: SUBTITLE,
        subtitleAlpha: smoothstep(onBeat(SUBTITLE_BEAT), onBeat(SUBTITLE_BEAT) + 0.4, t),
      },
    },
  };
}
