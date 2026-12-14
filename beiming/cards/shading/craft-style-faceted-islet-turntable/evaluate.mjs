// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 lowpoly-island 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/lowpoly-island/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, smootherstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BPM = 96;
export const BEAT_SEC = 60 / BPM;
/** 最小节拍格：十六分音符。每件东西落成都卡在格上，一格至多一件。 */
export const SLOT_SEC = BEAT_SEC / 4;
const DEG = Math.PI / 180;

// —— 到达曲线 ——
/** 破水：从水下 depth 处出发、初速为零的欠阻尼弹簧；返回相对静止位的偏移（负数在下）。 */
export const SURFACE_SPRING = Object.freeze({ k: 3.6, w: 6 });
export const TAIL_SPRING = Object.freeze({ k: 2.6, w: 4.2 });
export const GLYPH_SPRING = Object.freeze({ k: 4.4, w: 8 });
export function springOffset(s, depth, spring = SURFACE_SPRING) {
  if (s <= 0) return -depth;
  const e = Math.exp(-spring.k * s);
  return -depth * e * (Math.cos(spring.w * s) + (spring.k / spring.w) * Math.sin(spring.w * s));
}
/** 从出发到第一次回到静止位的用时：事件时刻就记在这一刻。 */
export const springLead = (spring = SURFACE_SPRING) => (Math.PI - Math.atan(spring.w / spring.k)) / spring.w;

/** 叠落：重力加速落下，落地后一次衰减弹跳，同时做保体积的压扁回弹。s = t − 落地时刻。 */
export const STACK_DROP = Object.freeze({ height: 2.1, fall: 0.24, hop: 0.14, hopW: 17, hopK: 9, squash: 0.2, squashW: 23, squashK: 10 });
export function stackPose(s) {
  const d = STACK_DROP;
  if (s < -d.fall) return null;
  if (s < 0) {
    const u = (s + d.fall) / d.fall;
    const sy = 1 + 0.08 * u;
    return { lift: d.height * (1 - u * u), sy, sxz: 1 / Math.sqrt(sy) };
  }
  const sy = 1 - d.squash * Math.exp(-d.squashK * s) * Math.cos(d.squashW * s);
  return { lift: d.hop * Math.abs(Math.sin(d.hopW * s)) * Math.exp(-d.hopK * s), sy, sxz: 1 / Math.sqrt(sy) };
}

/** 弹出：整体缩放 1 − e^(−k s)·cos(w s)，约两成过冲。 */
export const POP = Object.freeze({ k: 7, w: 14 });
export const popLead = Math.PI / (2 * POP.w);
export function popScale(s) {
  if (s <= 0) return 0;
  return 1 - Math.exp(-POP.k * s) * Math.cos(POP.w * s);
}

// —— 小岛：尖顶六边形柱，轴坐标 (q, r) → 世界 (x, z)，外接圆半径 1 ——
const SQRT3 = Math.sqrt(3);
export const CELL_INSET = 0.025;
export const CAP_THICK = 0.13;
export const cellCentre = (q, r) => [SQRT3 * (q + r / 2), 1.5 * r];
const ringOf = (q, r) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));

// 出水顺序：圭表台 → 内圈山包（八分音符）→ 外圈与三个岬角（十六分音符，绕一圈）
const CELL_ROWS = [
  [0, 0, 'rock', 1.3],
  [0, 1, 'hill', 1.0], [-1, 1, 'hill', 0.92], [-1, 0, 'hill', 1.04], [0, -1, 'hill', 1.12], [1, -1, 'hill', 1.08], [1, 0, 'hill', 0.96],
  [1, 1, 'sand', 0.38], [0, 2, 'grass', 0.8], [-1, 2, 'sand', 0.36], [-2, 1, 'grass', 0.84], [-3, 1, 'sand', 0.3],
  [-2, 0, 'sand', 0.42], [-1, -1, 'grass', 0.76], [0, -2, 'grass', 0.86], [1, -3, 'sand', 0.32], [1, -2, 'sand', 0.4],
  [2, -1, 'grass', 0.8], [3, -1, 'sand', 0.34], [2, 0, 'grass', 0.74],
];
const CELL_SLOTS = [4, 6, 8, 10, 12, 14, 16, ...Array.from({ length: 13 }, (_, i) => 17 + i)];

const PENTA = [0, 2, 4, 7, 9];
/** 五声音阶（宫调）上的第 d 级，MIDI 音高。 */
export const pentatonicNote = (d) => 48 + 12 * Math.floor(d / 5) + PENTA[((d % 5) + 5) % 5];

const RISE_LEAD = springLead(SURFACE_SPRING);
export const CELLS = Object.freeze(CELL_ROWS.map(([q, r, ground, h], i) => {
  const [x, z] = cellCentre(q, r);
  const te = CELL_SLOTS[i] * SLOT_SEC;
  return Object.freeze({
    key: `${q},${r}`,
    q,
    r,
    ring: ringOf(q, r),
    ground,
    h,
    x,
    z,
    slot: CELL_SLOTS[i],
    te,
    start: te - RISE_LEAD,
    depth: h + 0.35,
    tone: hash1d(i * 7 + 3, 'facet') * 2 - 1,
    note: pentatonicNote(i < 7 ? i : 7 + ((i - 7) % 6)),
  });
}));
const CELL_BY_KEY = new Map(CELLS.map((c) => [c.key, c]));
export const cellByKey = (key) => CELL_BY_KEY.get(key);

export const HOUSE_FLOOR_H = 0.54;
export const HOUSE_W = 0.84;
export const HOUSES = Object.freeze({
  a: Object.freeze({ cell: '1,-1', off: [0.04, 0.08], yaw: 0.35, floors: 2, wall: 0, roof: 0 }),
  c: Object.freeze({ cell: '0,2', off: [-0.08, 0.02], yaw: -0.3, floors: 2, wall: 2, roof: 2 }),
  b: Object.freeze({ cell: '-2,1', off: [0.02, -0.04], yaw: 0.95, floors: 1, wall: 1, roof: 1 }),
  d: Object.freeze({ cell: '2,-1', off: [0.06, 0.04], yaw: -0.7, floors: 1, wall: 3, roof: 3 }),
});

/** 圭表：表立在南端，圭沿正北（−z）平放，影子正午落在圭上。 */
export const GNOMON = Object.freeze({ baseW: 1.3, baseH: 0.1, rulerW: 0.2, rulerH: 0.05, rulerSouth: 0.44, rulerNorth: -0.62, postW: 0.1, postH: 0.95 });

// 码头从东岬角往外伸
const PIER_CELL = '3,-1';
export const PIER = (() => {
  const c = cellByKey(PIER_CELL);
  const len = Math.hypot(c.x, c.z);
  const dir = [c.x / len, c.z / len];
  return Object.freeze({ cell: PIER_CELL, origin: [c.x, c.z], dir, deckY: 0.36, plank: 0.42, firstAt: 1.05 });
})();

// 道具：[编号, 种类, 节拍格, 到达方式, 细节]
const PROP_ROWS = [
  ['gnomon-base', 'gnomonBase', 7, 'drop', { cell: '0,0' }],
  ['gnomon-ruler', 'gnomonRuler', 9, 'drop', { cell: '0,0' }],
  ['gnomon-post', 'gnomonPost', 11, 'pop', { cell: '0,0' }],
  ['pine-1', 'pine', 13, 'pop', { cell: '0,1', off: [0.22, -0.12], size: 1.0, twin: [-0.3, 0.28] }],
  ['pine-2', 'pine', 15, 'pop', { cell: '-1,0', off: [-0.18, 0.2], size: 0.9 }],
  ['house-a-0', 'floor', 30, 'drop', { house: 'a', level: 0 }],
  ['house-a-1', 'floor', 31, 'drop', { house: 'a', level: 1 }],
  ['house-a-roof', 'roof', 32, 'drop', { house: 'a' }],
  ['round-1', 'roundTree', 33, 'pop', { cell: '2,0', off: [-0.1, 0.15], size: 1.0 }],
  ['house-c-0', 'floor', 34, 'drop', { house: 'c', level: 0 }],
  ['house-c-1', 'floor', 35, 'drop', { house: 'c', level: 1 }],
  ['house-c-roof', 'roof', 36, 'drop', { house: 'c' }],
  ['pine-3', 'pine', 37, 'pop', { cell: '-1,-1', off: [0.1, 0.1], size: 1.05, twin: [-0.32, -0.22] }],
  ['house-b-0', 'floor', 38, 'drop', { house: 'b', level: 0 }],
  ['house-b-roof', 'roof', 39, 'drop', { house: 'b' }],
  ['pine-4', 'pine', 40, 'pop', { cell: '0,-2', off: [-0.12, -0.05], size: 0.95, twin: [0.3, 0.26] }],
  ['house-d-0', 'floor', 41, 'drop', { house: 'd', level: 0 }],
  ['house-d-roof', 'roof', 42, 'drop', { house: 'd' }],
  ['plank-0', 'plank', 43, 'drop', { index: 0 }],
  ['plank-1', 'plank', 44, 'drop', { index: 1 }],
  ['plank-2', 'plank', 45, 'drop', { index: 2 }],
  ['pier-lamp', 'lamp', 46, 'pop', {}],
  ['boat', 'boat', 47, 'drop', {}],
];
export const PROPS = Object.freeze(PROP_ROWS.map(([id, kind, slot, arrive, extra], j) => {
  const te = slot * SLOT_SEC;
  const house = extra.house ? HOUSES[extra.house] : null;
  return Object.freeze({
    id,
    kind,
    slot,
    arrive,
    te,
    start: arrive === 'pop' ? te - popLead : te - STACK_DROP.fall,
    ...extra,
    cell: house ? house.cell : extra.cell ?? null,
    note: pentatonicNote(5 + (j % 8)),
  });
}));

// 灯：暮色里按十六分音符一盏盏亮
const LIGHT_ROWS = [['light-a', 'a', 48], ['light-c', 'c', 49], ['light-b', 'b', 50], ['light-d', 'd', 51], ['light-lamp', 'lamp', 52]];
export const LIGHTS = Object.freeze(LIGHT_ROWS.map(([id, target, slot], i) => Object.freeze({
  id, target, slot, te: slot * SLOT_SEC, note: pentatonicNote(13 + i),
})));
export const TAIL_EVENT = Object.freeze({ id: 'kun-tail', slot: 54, te: 54 * SLOT_SEC, depth: 3.2, note: pentatonicNote(-3) });
export const TITLE_GLYPHS = Object.freeze([
  Object.freeze({ id: 'title-0', ch: '北', slot: 56, te: 56 * SLOT_SEC, note: pentatonicNote(10) }),
  Object.freeze({ id: 'title-1', ch: '冥', slot: 58, te: 58 * SLOT_SEC, note: pentatonicNote(12) }),
]);

/** 全片落成事件表（按时间排序），每条带音高：画面就是乐谱。 */
export const EVENTS = Object.freeze([
  ...CELLS.map((c) => ({ id: `cell-${c.key}`, kind: 'cell', slot: c.slot, t: c.te, note: c.note })),
  ...PROPS.map((p) => ({ id: p.id, kind: p.kind, slot: p.slot, t: p.te, note: p.note })),
  ...LIGHTS.map((l) => ({ id: l.id, kind: 'light', slot: l.slot, t: l.te, note: l.note })),
  { id: TAIL_EVENT.id, kind: 'tail', slot: TAIL_EVENT.slot, t: TAIL_EVENT.te, note: TAIL_EVENT.note },
  ...TITLE_GLYPHS.map((g) => ({ id: g.id, kind: 'glyph', slot: g.slot, t: g.te, note: g.note })),
].sort((a, b) => a.slot - b.slot).map(Object.freeze));

/** 地块此刻相对静止位的竖直偏移；出发前返回 null。 */
export function cellOffset(cell, t) {
  if (t < cell.start) return null;
  return springOffset(t - cell.start, cell.depth, SURFACE_SPRING);
}

export function propPose(prop, t) {
  if (t < prop.start) return null;
  if (prop.arrive === 'pop') {
    const s = popScale(t - prop.start);
    return { lift: 0, sy: s, sxz: s };
  }
  return stackPose(t - prop.te);
}

// —— 钟：画面里的光按钟点算 ——
const CLOCK_T = [0, 2.6, 4.4, 6.0, 7.6, 10];
const CLOCK_MIN = [340, 600, 760, 1040, 1150, 1330];
export function clockMinutes(t) {
  if (t <= CLOCK_T[0]) return CLOCK_MIN[0];
  for (let i = 0; i < CLOCK_T.length - 1; i++) {
    if (t <= CLOCK_T[i + 1]) return lerp(CLOCK_MIN[i], CLOCK_MIN[i + 1], (t - CLOCK_T[i]) / (CLOCK_T[i + 1] - CLOCK_T[i]));
  }
  return CLOCK_MIN[CLOCK_MIN.length - 1];
}
export function clockText(minutes) {
  const m = Math.floor(minutes / 10) * 10;
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export const LATITUDE_DEG = 40;
export const DECLINATION_DEG = 15;
/** 指向太阳的单位向量（世界：+x 东、+y 上、−z 北），由时角、纬度、赤纬算出。 */
export function sunDirection(minutes) {
  const hAngle = (minutes / 60 - 12) * 15 * DEG;
  const phi = LATITUDE_DEG * DEG;
  const dec = DECLINATION_DEG * DEG;
  const east = -Math.cos(dec) * Math.sin(hAngle);
  const north = Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.cos(hAngle) * Math.sin(phi);
  const up = Math.sin(dec) * Math.sin(phi) + Math.cos(dec) * Math.cos(hAngle) * Math.cos(phi);
  return [east, up, -north];
}
const MOON_DIR = (() => {
  const v = [-0.34, 0.6, 0.72];
  const l = Math.hypot(...v);
  return v.map((x) => x / l);
})();

// 天光关键帧（按钟点分钟）：天顶、天底（雾）、环境光、环境强度、深海染色、浅滩
const SKY_KEYS = [
  { m: 340, zen: [150, 160, 206], hor: [250, 212, 198], amb: [214, 196, 214], ambI: 0.6, tint: [1.05, 0.92, 1.02], shoal: [176, 208, 204] },
  { m: 600, zen: [124, 186, 228], hor: [230, 242, 240], amb: [212, 226, 236], ambI: 0.6, tint: [1, 1, 1], shoal: [138, 222, 206] },
  { m: 780, zen: [112, 180, 232], hor: [226, 244, 246], amb: [214, 228, 240], ambI: 0.62, tint: [0.98, 1.03, 1.02], shoal: [128, 226, 210] },
  { m: 1040, zen: [136, 164, 216], hor: [252, 226, 192], amb: [232, 212, 196], ambI: 0.58, tint: [1.05, 0.95, 0.92], shoal: [164, 212, 194] },
  { m: 1130, zen: [112, 100, 166], hor: [252, 168, 142], amb: [200, 162, 184], ambI: 0.52, tint: [1.0, 0.72, 0.95], shoal: [188, 152, 178] },
  { m: 1200, zen: [44, 48, 104], hor: [110, 92, 156], amb: [130, 124, 184], ambI: 0.5, tint: [0.5, 0.46, 0.8], shoal: [86, 86, 140] },
  { m: 1350, zen: [16, 20, 56], hor: [70, 62, 122], amb: [112, 116, 176], ambI: 0.48, tint: [0.34, 0.32, 0.64], shoal: [56, 60, 112] },
];
const mixArr = (a, b, u) => a.map((v, i) => lerp(v, b[i], u));
export function skyKeysAt(minutes) {
  const k = SKY_KEYS;
  if (minutes <= k[0].m) return k[0];
  for (let i = 0; i < k.length - 1; i++) {
    if (minutes <= k[i + 1].m) {
      const u = smoothstep(k[i].m, k[i + 1].m, minutes);
      const a = k[i];
      const b = k[i + 1];
      return {
        m: minutes,
        zen: mixArr(a.zen, b.zen, u),
        hor: mixArr(a.hor, b.hor, u),
        amb: mixArr(a.amb, b.amb, u),
        ambI: lerp(a.ambI, b.ambI, u),
        tint: mixArr(a.tint, b.tint, u),
        shoal: mixArr(a.shoal, b.shoal, u),
      };
    }
  }
  return k[k.length - 1];
}

function hexRgb(hex) {
  const s = String(hex).trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s.slice(0, 6);
  const n = Number.parseInt(full, 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [46, 143, 168];
}

/** 由钟点算出的一整套光：日向、日色、日强、月、环境光、天色、海色、夜的程度。 */
export function lightAt(t, params) {
  const minutes = clockMinutes(t);
  const sun = sunDirection(minutes);
  const up = sun[1];
  const warm = smoothstep(0.04, 0.55, up);
  const night = 1 - smoothstep(-0.14, 0.03, up);
  const keys = skyKeysAt(minutes);
  const sea = hexRgb(params.seaColor);
  return {
    minutes,
    sun,
    sunI: 0.5 * smoothstep(-0.03, 0.2, up),
    sunCol: [1, lerp(0.64, 0.95, warm), lerp(0.44, 0.88, warm)],
    moon: MOON_DIR,
    moonI: 0.3 * night,
    moonCol: [0.7, 0.75, 1],
    amb: keys.amb.map((v) => (v / 255) * keys.ambI),
    zenith: keys.zen,
    horizon: keys.hor,
    deep: sea.map((v, i) => clamp(v * keys.tint[i], 0, 255)),
    shoal: keys.shoal,
    night,
  };
}

/** 圭表顶端影子相对表脚的平面位移 [dx, dz] 与长度；太阳在地平线下返回 null。 */
export function gnomonShadow(minutes) {
  const s = sunDirection(minutes);
  if (s[1] <= 0.02) return null;
  const dx = (-s[0] / s[1]) * GNOMON.postH;
  const dz = (-s[2] / s[1]) * GNOMON.postH;
  return { dx, dz, len: Math.hypot(dx, dz) };
}

// —— 正交转台相机 ——
export const AZIMUTH_START_DEG = 35;
const CAM_T = [0, 0.9, 3.6, 6.4, 10];
const CAM_FRUSTUM = [5.0, 5.6, 9.8, 9.2, 10.8];
const CAM_ELEV = [34, 34, 31, 30, 25];
const CAM_ANCHOR = [0.5, 0.5, 0.53, 0.55, 0.6];
function keyed(vs, t) {
  if (t <= CAM_T[0]) return vs[0];
  for (let i = 0; i < CAM_T.length - 1; i++) {
    if (t <= CAM_T[i + 1]) return lerp(vs[i], vs[i + 1], smootherstep(CAM_T[i], CAM_T[i + 1], t));
  }
  return vs[vs.length - 1];
}
/** 投影永远正交：推拉只改取景高度（frustumH，世界单位），转台只改方位。 */
export function cameraAt(t, turnRate) {
  return {
    kind: 'ortho',
    azDeg: AZIMUTH_START_DEG - turnRate * t,
    elDeg: keyed(CAM_ELEV, t),
    frustumH: keyed(CAM_FRUSTUM, t),
    anchorY: keyed(CAM_ANCHOR, t),
    target: [0, 0.85, 0],
  };
}

/** 鲲尾：破水那一拍落在画面右下，之后固定在世界里随转台转走。 */
export function tailState(t, turnRate) {
  const start = TAIL_EVENT.te - springLead(TAIL_SPRING);
  if (t < start) return { visible: false, rise: -TAIL_EVENT.depth, sway: 0, pos: [0, 0, 0], yaw: 0, since: 0 };
  const az = cameraAt(TAIL_EVENT.te, turnRate).azDeg * DEG;
  const right = [Math.cos(az), -Math.sin(az)];
  const toward = [Math.sin(az), Math.cos(az)];
  const pos = [right[0] * 6.1 + toward[0] * 1.3, 0, right[1] * 6.1 + toward[1] * 1.3];
  const since = t - start;
  return {
    visible: true,
    rise: springOffset(since, TAIL_EVENT.depth, TAIL_SPRING),
    sway: 0.07 * Math.sin(1.6 * Math.max(0, t - TAIL_EVENT.te)) * smoothstep(TAIL_EVENT.te, TAIL_EVENT.te + 0.6, t),
    pos,
    yaw: az,
    since,
  };
}

/** 灯在它那一拍点亮（0.14 秒内到满）。 */
export function lightLevel(light, t) {
  return clamp((t - light.te + 0.04) / 0.14, 0, 1);
}

/** 纯函数：24 fps 下每帧的相机、钟点与光、各件东西到哪一步。 */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);
  const light = lightAt(t, p);
  const lit = {};
  for (const l of LIGHTS) lit[l.target] = lightLevel(l, t);
  const built = EVENTS.filter((e) => e.t <= t);
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/faceted-islet-turntable', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t, p.turnRate),
      light,
      clock: clockText(light.minutes),
      slot: Math.floor(t / SLOT_SEC + 1e-9),
      builtCount: built.length,
      lastNote: built.length ? built[built.length - 1].note : null,
      risen: CELLS.filter((c) => c.te <= t).length,
      lit,
      tail: tailState(t, p.turnRate),
      title: TITLE_GLYPHS.map((g) => {
        const start = g.te - springLead(GLYPH_SPRING);
        return { ch: g.ch, shown: t >= start, rise: t >= start ? springOffset(t - start, 1, GLYPH_SPRING) : -1 };
      }),
      titleRule: smoothstep(TITLE_GLYPHS[0].te - 0.2, TITLE_GLYPHS[1].te + 0.3, t),
      gulls: smoothstep(2.4, 3.0, t) * (1 - smoothstep(6.0, 6.7, t)),
    },
  };
}
