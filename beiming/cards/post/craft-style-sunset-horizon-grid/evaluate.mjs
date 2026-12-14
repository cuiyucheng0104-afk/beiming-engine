// 来源：本文件参考 肖雄 sy-style-100 固定快照里 12-synthwave 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/12-synthwave/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// 落日地平线：一次夜航的全部时间曲线——航速与机位、落日下沉、鲲出水的弧线、落水涟漪、片名起落与磁带事件。
// 纯数据求值：只看帧号，乱序调用结果一致。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = card.id;
export const NATIVE_FPS = 30;
export const FILM_SEC = 10;
/** 磁带噪声按 30 Hz 换花样，与出片帧率无关。 */
export const TAPE_HZ = 30;

/** 片中各事件的时刻（秒）。 */
export const MARKS = Object.freeze({
  spinUpEnd: 0.4,
  surgeFrom: 2.4,
  surgeTo: 3.0,
  breach: 3.2,
  plunge: 4.9,
  gazeFrom: 3.3,
  gazeTo: 4.1,
  resumeFrom: 5.6,
  resumeTo: 6.8,
  slam: 6.05,
  neonOn: 6.55,
  glint: 6.8,
  sheen: 7.4,
  tears: Object.freeze([Object.freeze([4.87, 4.99]), Object.freeze([8.66, 8.76])]),
});

/** 世界尺度（一单位约一米）：网格格距、眼高、海峡半宽、可见最远处。 */
export const WORLD = Object.freeze({ cell: 2, eyeY: 2.2, strait: 10, farDepth: 150, nearDepth: 0.6 });

/** 鲲：体长、最高点（身体中线离水高度）、破水点在机位前方多远、横向漂移、离去量。 */
export const KUN = Object.freeze({ length: 16, apexY: 13, leadAtBreach: 62, driftFrom: -5, driftTo: 5, recede: 3 });

/** 落日：仰角从高到低线性下沉（弧度），日轮角半径。 */
export const SUN = Object.freeze({ elevFrom: 0.24, elevTo: 0.12, radius: 0.245 });

/** 涟漪波前在水面上的推进速度（单位/秒）。 */
export const RIPPLE_SPEED = 13;

/** 屏上文字：片名只用马善政子集里的“北冥”，副题只用思源黑体子集里的字（自测逐字核对）。 */
export const TITLE = Object.freeze({ main: '北冥', sub: '远洋导航' });

/** 录像屏显：只用卡内 5×7 点阵表里的字形（自测逐字核对）。 */
export const OSD = Object.freeze({ play: '▶PLAY', speed: 'SP', date: 'SEP.23 1987', counterBase: 6431 });

/** 副题霓虹起辉：按 30 Hz 一格的通断序列，走完后常亮。 */
const NEON_STRIKE = Object.freeze([1, 0, 0, 1, 1, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1]);
const BEAT_HZ = 2; // 120 BPM：航标灯与镜头节拍

function window01(a, b, t) {
  return clamp((t - a) / (b - a), 0, 1);
}

/** 航速倍率：巡航 1 → 冲刺 2.1 → 看呆 0.55 → 回到 0.9。 */
export function paceFactor(t) {
  let k = lerp(1, 2.1, smoothstep(MARKS.surgeFrom, MARKS.surgeTo, t));
  k = lerp(k, 0.55, smoothstep(MARKS.gazeFrom, MARKS.gazeTo, t));
  return lerp(k, 0.9, smoothstep(MARKS.resumeFrom, MARKS.resumeTo, t));
}

/** 从 0 秒到 t 秒飞过的路程（固定步长中点积分，结果只取决于 t）。 */
export function travelled(t, cruise) {
  const step = 1 / 240;
  const end = clamp(t, 0, FILM_SEC);
  let s = 0;
  let a = 0;
  while (a < end) {
    const b = Math.min(end, a + step);
    s += cruise * paceFactor((a + b) / 2) * (b - a);
    a = b;
  }
  return s;
}

/** 冲刺时镜头拉广、看呆时收回。 */
function widenAt(t) {
  return smoothstep(MARKS.surgeFrom, MARKS.surgeTo, t) * (1 - smoothstep(MARKS.gazeFrom, MARKS.gazeTo + 0.1, t));
}

function cameraAt(t, cruise) {
  const widen = widenAt(t);
  const gaze = smoothstep(MARKS.gazeFrom, MARKS.gazeTo, t) * (1 - smoothstep(MARKS.resumeFrom, MARKS.resumeTo, t));
  return {
    x: 0.7 * Math.sin(0.31 * t + 0.5),
    y: WORLD.eyeY + 0.1 * Math.sin(1.3 * t) - 0.35 * widen,
    z: -travelled(t, cruise),
    yaw: -0.012 * Math.sin(0.31 * t + 0.5),
    roll: (0.035 * Math.sin(0.55 * t) + 0.045 * widen) * (1 - 0.8 * gaze),
    focal: 1.85 - 0.32 * widen,
    // 地平线落在画面中线以下 0.12（标准化坐标），天空多占一些
    drop: 0.12,
  };
}

/** 鲲在 [破水, 落水] 之间的位置与朝向（世界坐标）；之外沉在水下。 */
export function kunPose(t, cruise) {
  const z0 = -(travelled(MARKS.breach, cruise) + KUN.leadAtBreach);
  const span = MARKS.plunge - MARKS.breach;
  const u = (t - MARKS.breach) / span;
  const lift = KUN.apexY + 0.45 * KUN.length;
  const uc = clamp(u, 0, 1);
  const x = lerp(KUN.driftFrom, KUN.driftTo, uc);
  const y = -0.45 * KUN.length + lift * 4 * uc * (1 - uc);
  const z = z0 - KUN.recede * uc;
  const dir = [KUN.driftTo - KUN.driftFrom, lift * (4 - 8 * uc), -KUN.recede];
  return { u, airborne: u > 0 && u < 1, x, y, z, dir, entry: [KUN.driftFrom, 0, z0], exit: [KUN.driftTo, 0, z0 - KUN.recede] };
}

function tearAt(t) {
  let v = 0;
  for (const [a, b] of MARKS.tears) {
    v = Math.max(v, smoothstep(a, a + 0.02, t) * (1 - smoothstep(b - 0.02, b, t)));
  }
  return v;
}

function counterText(sec) {
  const s = Math.floor(sec);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${hh}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Pure data evaluation for one frame. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, FILM_SEC);

  const kun = kunPose(t, p.cruiseSpeed);
  const ripples = [];
  if (t > MARKS.breach) ripples.push({ x: kun.entry[0], z: kun.entry[2], t0: MARKS.breach, amp: 0.45 });
  if (t > MARKS.plunge) ripples.push({ x: kun.exit[0], z: kun.exit[2], t0: MARKS.plunge, amp: 1.0 });

  const slamP = window01(MARKS.slam, MARKS.slam + 0.32, t);
  const strikeIdx = Math.floor((t - MARKS.neonOn) * 30 + 1e-6);
  const neon = t < MARKS.neonOn ? 0 : strikeIdx < NEON_STRIKE.length ? NEON_STRIKE[strikeIdx] : 1;
  const beat = t * BEAT_HZ;

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/sunset-horizon-grid', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      camera: cameraAt(t, p.cruiseSpeed),
      pace: paceFactor(t),
      sun: {
        elev: lerp(SUN.elevFrom, SUN.elevTo, t / FILM_SEC),
        radius: SUN.radius,
        bands: p.sunBands,
        drift: 0.055 * t,
      },
      kun,
      ripples,
      beatIndex: Math.floor(beat),
      beatPhase: beat - Math.floor(beat),
      title: {
        shown: t >= MARKS.slam,
        alpha: window01(MARKS.slam, MARKS.slam + 0.08, t),
        scale: t >= MARKS.slam ? lerp(2.1, 1, easeOutCubic(slamP)) : 2.1,
        flash: t >= MARKS.slam ? Math.exp(-(t - MARKS.slam) * 9) : 0,
        neon,
        glint: t >= MARKS.glint && t < MARKS.glint + 0.5 ? Math.sin(Math.PI * (t - MARKS.glint) / 0.5) : 0,
        sheen: t >= MARKS.sheen && t < MARKS.sheen + 0.9 ? (t - MARKS.sheen) / 0.9 : -1,
      },
      tape: {
        frame: Math.floor(t * TAPE_HZ + 1e-6),
        spinUp: t < MARKS.spinUpEnd ? 1 - smoothstep(0, MARKS.spinUpEnd, t) : 0,
        tear: tearAt(t),
        bandY: 1 - ((0.11 * t + 0.35) % 1),
      },
      osd: {
        playOn: t >= 0.15 && (t >= 1.2 || Math.floor(t * 4) % 2 === 0),
        play: OSD.play,
        speed: OSD.speed,
        date: OSD.date,
        counter: counterText(OSD.counterBase + t),
      },
    },
  };
}
