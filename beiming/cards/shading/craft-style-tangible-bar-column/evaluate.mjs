// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 data-physical 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/data-physical/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;

// 概念数据（片中标「概念样片」）：鲲回北冥的十二个月，每月游程（km）。最后一个月是冲刺。
export const LEG_KM = Object.freeze([420, 560, 610, 730, 880, 940, 1080, 1210, 1350, 1490, 1620, 2380]);
export const TOTAL_KM = LEG_KM.reduce((a, b) => a + b, 0);
export const MARKER_EVERY = 10;

// 世界尺寸（Y 向上）。砖厚按每片里程等比缩放，柱高只由里程决定。
export const SLAB_TOP = 0.1;
export const TILE_W = 0.28;
export const TILE_D = 0.24;
const METERS_PER_KM = 0.0089 / 25;
export const tileHeightFor = (unitKm) => unitKm * METERS_PER_KM;
export const COLUMN_X0 = -2.75;
export const COLUMN_STEP = 0.427;
export const KUN_EYE = Object.freeze([2.95, -0.2]);
export const PUCK_R = 0.47;
export const PUCK_H = 0.06;

const spineZ = (x) => 0.04 + 0.09 * Math.sin(x * 0.72 + 0.5);
const spineYaw = (x) => -Math.atan(0.09 * 0.72 * Math.cos(x * 0.72 + 0.5));

// 时间（秒）
const CASCADE_FALL = 0.14;
const CASCADE_LIFT = 0.07;
const FEED_START = 5.35;
const FEED_RATE = 16;
const FEED_FALL = 0.34;
const FEED_LIFT = 0.85;
export const PUCK_DROP = 7.8;
export const PUCK_LAND = 8.25;
const PUCK_LIFT = 2.4;

function legStart(m) {
  if (m === 0) return [0.1, 0.75];
  if (m === 1) return [0.9, 0.75];
  if (m < 11) return [1.9 + (m - 2) * 0.31, 0.6];
  return [4.85, 0.4];
}

const planCache = new Map();

/** 十二根柱、每片砖的位置偏差与落地时刻；只依赖 unitKm，按值缓存。 */
export function planColumns(unitKm) {
  const key = unitKm.toFixed(6);
  const hit = planCache.get(key);
  if (hit) return hit;
  const tileH = tileHeightFor(unitKm);
  const legs = [];
  const tiles = [];
  for (let m = 0; m < LEG_KM.length; m++) {
    const x = COLUMN_X0 + m * COLUMN_STEP;
    const n = Math.round(LEG_KM[m] / unitKm);
    const [start, span] = legStart(m);
    // 最后一个月先叠到上个月的高度，其余一片片喂上去
    const nCascade = m === LEG_KM.length - 1 ? Math.min(n, legs[m - 1].n) : n;
    const leg = { m, km: LEG_KM[m], n, nCascade, x, z: spineZ(x), yaw: spineYaw(x), start, span, first: tiles.length, done: 0 };
    for (let k = 0; k < n; k++) {
      const seed = m * 131 + k;
      let t0;
      let land;
      let fed = false;
      if (k < nCascade) {
        land = start + span * ((k + 1) / nCascade);
        t0 = land - CASCADE_FALL;
      } else {
        const j = k - nCascade;
        t0 = FEED_START + j / FEED_RATE;
        land = t0 + FEED_FALL;
        fed = true;
      }
      tiles.push({
        m,
        k,
        marker: (k + 1) % MARKER_EVERY === 0,
        fed,
        t0,
        land,
        dx: (hash1d(seed, 11) - 0.5) * 0.009,
        dz: (hash1d(seed, 23) - 0.5) * 0.009,
        dyaw: (hash1d(seed, 37) - 0.5) * 0.03,
        tone: 0.93 + hash1d(seed, 41) * 0.14,
        spin: (hash1d(seed, 53) > 0.5 ? 1 : -1) * (0.3 + hash1d(seed, 59) * 0.28),
        tilt: (hash1d(seed, 61) - 0.5) * 0.16,
      });
    }
    leg.done = tiles[tiles.length - 1].land;
    legs.push(leg);
  }
  const plan = Object.freeze({ unitKm, tileH, legs, tiles, feedRate: FEED_RATE, lastLand: Math.max(...tiles.map((s) => s.land)) });
  planCache.set(key, plan);
  return plan;
}

/** 一片砖在时刻 t 的姿态；落地后恒定。 */
export function tilePose(plan, tile, t) {
  if (t < tile.t0) return null;
  const leg = plan.legs[tile.m];
  const rest = SLAB_TOP + plan.tileH * (tile.k + 0.5);
  const u = clamp((t - tile.t0) / Math.max(1e-6, tile.land - tile.t0), 0, 1);
  let y = rest;
  let yaw = leg.yaw + tile.dyaw;
  let tiltX = 0;
  let tiltZ = 0;
  let sway = 0;
  if (!tile.fed) {
    y += CASCADE_LIFT * (1 - easeOutCubic(u));
  } else {
    const left = (1 - u) ** 5;
    y += FEED_LIFT * left;
    yaw += tile.spin * left;
    tiltX = tile.tilt * left;
    tiltZ = tile.tilt * 0.6 * left;
    sway = tile.spin * 0.08 * left;
  }
  return { x: leg.x + tile.dx + sway, y, z: leg.z + tile.dz, yaw, tiltX, tiltZ };
}

export function landedOn(plan, m, t) {
  const leg = plan.legs[m];
  let c = 0;
  for (let i = leg.first; i < leg.first + leg.n; i++) if (plan.tiles[i].land <= t) c++;
  return c;
}

/** 这一根柱子此刻读数：叠完是精确值，没叠完按已落地砖数。 */
export function legReadingKm(plan, m, t) {
  const leg = plan.legs[m];
  if (t >= leg.done) return leg.km;
  return Math.min(leg.km, landedOn(plan, m, t) * plan.unitKm);
}

export function remainingKm(plan, t) {
  let swum = 0;
  for (let m = 0; m < plan.legs.length; m++) swum += legReadingKm(plan, m, t);
  return Math.max(0, TOTAL_KM - swum);
}

// 相机关键帧：目标点、距离、仰角、方位（从 +Z 往 +X 量）
const CAM_T = [0.0, 1.9, 3.4, 4.8, 6.3, 7.4, 8.7, 10.0];
const CAM_CH = {
  tx: [-2.75, -2.4, -1.0, 0.7, 1.95, 1.55, -1.72, -1.82],
  ty: [0.17, 0.2, 0.3, 0.42, 0.62, 0.55, 0.1, 0.1],
  tz: [0.02, 0.0, 0.0, 0.0, 0.02, 0.0, 0.05, 0.08],
  lnDist: [0.78, 1.35, 2.3, 2.6, 2.55, 3.6, 12.6, 13.0].map(Math.log),
  elev: [8, 12, 17, 20, 22, 30, 57, 59],
  az: [-30, -24, -16, -10, -6, -4, -9, -14],
};

/** 单调三次插值（保号斜率），保证机位不过冲。 */
function monotoneAt(ts, vs, t) {
  const n = ts.length;
  if (t <= ts[0]) return vs[0];
  if (t >= ts[n - 1]) return vs[n - 1];
  const sec = [];
  for (let i = 0; i < n - 1; i++) sec.push((vs[i + 1] - vs[i]) / (ts[i + 1] - ts[i]));
  const slope = (i) => {
    if (i === 0) return sec[0];
    if (i === n - 1) return sec[n - 2];
    const a = sec[i - 1];
    const b = sec[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  };
  let i = 0;
  while (t > ts[i + 1]) i++;
  const h = ts[i + 1] - ts[i];
  const s = (t - ts[i]) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * vs[i] + (s3 - 2 * s2 + s) * h * slope(i)
    + (-2 * s3 + 3 * s2) * vs[i + 1] + (s3 - s2) * h * slope(i + 1);
}

export function cameraAt(t) {
  const ch = (name) => monotoneAt(CAM_T, CAM_CH[name], t);
  const target = [ch('tx'), ch('ty'), ch('tz')];
  const dist = Math.exp(ch('lnDist'));
  const el = (ch('elev') * Math.PI) / 180;
  const az = (ch('az') * Math.PI) / 180;
  const eye = [
    target[0] + dist * Math.cos(el) * Math.sin(az),
    target[1] + dist * Math.sin(el),
    target[2] + dist * Math.cos(el) * Math.cos(az),
  ];
  return { eye, target, dist, fovDeg: 28 };
}

export function lightDirs(keyElevationDeg) {
  const ke = (keyElevationDeg * Math.PI) / 180;
  // 主光从左后方低角度来，长影朝右前方落向镜头；冷色轮廓光从右前方补
  const ka = (255 * Math.PI) / 180;
  const re = (20 * Math.PI) / 180;
  const ra = (70 * Math.PI) / 180;
  return {
    key: [Math.cos(ke) * Math.sin(ka), Math.sin(ke), Math.cos(ke) * Math.cos(ka)],
    rim: [Math.cos(re) * Math.sin(ra), Math.sin(re), Math.cos(re) * Math.cos(ra)],
  };
}

/** 圆饼：重力下落，落地后一次很小的阻尼回弹。 */
export function puckAt(t) {
  if (t < PUCK_DROP) return { visible: false, y: SLAB_TOP + PUCK_H / 2 + PUCK_LIFT, spin: 0.9, landed: false };
  const u = clamp((t - PUCK_DROP) / (PUCK_LAND - PUCK_DROP), 0, 1);
  let y = SLAB_TOP + PUCK_H / 2 + PUCK_LIFT * (1 - u * u);
  if (t > PUCK_LAND) {
    const b = t - PUCK_LAND;
    y += 0.018 * Math.exp(-b * 8) * Math.abs(Math.sin(b * 22));
  }
  return { visible: true, y, spin: 0.9 * (1 - easeOutCubic(u)), landed: t >= PUCK_LAND };
}

const fade = (t, a, b) => smoothstep(a, b, t);

/** 纯函数：24 fps 下每帧的机位、读数与结论状态。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const plan = planColumns(p.unitKm);
  const cam = cameraAt(t);
  const last = plan.legs.length - 1;
  const prev = plan.legs[last - 1];

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/tangible-bar-column', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam,
      light: lightDirs(p.keyElevationDeg),
      landed: plan.legs.map((_, m) => landedOn(plan, m, t)),
      remainingKm: remainingKm(plan, t),
      lastReadingKm: legReadingKm(plan, last, t),
      lastDeltaKm: Math.max(0, legReadingKm(plan, last, t) - prev.km),
      puck: puckAt(t),
      // 景深：只在开场微距时打开
      defocusPx: lerp(5.5, 0, smoothstep(1.4, 2.8, t)),
      unitTagIn: fade(t, 0.6, 0.9) * (1 - fade(t, 2.3, 2.6)),
      markerTagIn: fade(t, 1.3, 1.6) * (1 - fade(t, 2.4, 2.7)),
      counterIn: fade(t, 2.6, 3.0) * (1 - fade(t, 7.75, 8.1)),
      sourceIn: fade(t, 2.6, 3.0),
      readingIn: fade(t, 5.0, 5.35) * (1 - fade(t, 7.85, 8.15)),
      deltaIn: fade(t, 5.4, 5.7) * (1 - fade(t, 7.85, 8.15)),
      verdictIn: fade(t, 8.3, 8.65),
      verdictRule: easeOutCubic(clamp((t - 8.4) / 0.5, 0, 1)),
      titleIn: fade(t, 8.5, 9.0),
    },
  };
}
