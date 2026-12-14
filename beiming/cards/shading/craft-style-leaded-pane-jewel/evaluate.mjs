// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 stained-glass 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/stained-glass/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// 铅条镶嵌窗：数据侧。昏暗石厅里一扇三联尖拱窗，上方一只圆窗。窗外的日光是一条从左往右移动的光带，
// 它就是时钟、镜头和故事：黎明照亮左窗，北冥深海里鲲在游；正午移到中窗，鲲跃出水面、玻璃应声裂开，
// 碎片一拍一组沿铅条滑到新位置、焊成展翅的鹏；黄昏移到右窗，鹏飞向落日；镜头拉回整窗，
// 窗下石刻「北冥」被一道扫光照亮，圆窗里北斗七星自己亮起来。
// 全部时刻由 24 fps 帧号算出：光与镜头一拍一，窗中角色按 figureStepFps 定格跳步，并且只在本窗被照亮时才动。
import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 96 BPM：一拍 0.625 秒，所有动作落在拍点上。 */
export const BEAT = 0.625;

// ---------------------------------------------------------------- 窗与石厅（单位：窗宽的百分之一，y 朝下）

/** 三扇等边尖拱窗：半宽、起拱线、窗台、间距。拱高 = 半宽 × √3。 */
export const PANE = Object.freeze({ half: 50, spring: -110, sill: 110, pitch: 130 });
export const PANE_X = Object.freeze([-130, 0, 130]);
export const PANE_APEX = PANE.spring - PANE.half * Math.sqrt(3);
/** 边框各道铅条到窗洞边的深度：外沿铅条 → 宝石红边带 → 白边带 → 画心。 */
export const RIM_DEPTH = Object.freeze({ came: 1.7, band: 10.2, fillet: 15.4 });
/** 圆窗：圆心、玻璃半径、内圈分界。 */
export const ROSETTE = Object.freeze({ x: 0, y: -300, r: 52, inner: 39 });
/** 横穿三扇窗的铁拉条（窗内坐标的 y）。 */
export const SADDLE_BARS = Object.freeze([-62, 22]);
/** 外圈大尖拱：半宽、起拱线、圆弧半径。 */
export const SURROUND = Object.freeze({ half: 214, spring: -64, radius: 356 });
export const SILL = Object.freeze({ top: 110, bottom: 126, half: 200 });
export const COURSE = Object.freeze({ top: 148, bottom: 192, panelHalf: 112 });
export const PLINTH_Y = 238;
export const FLOOR_Y = 262;
/** 地面透视：视高与视距（单位同上），地面点离墙越远画面越靠下、越舒展。 */
export const FLOOR_VIEW = Object.freeze({ lift: 250, dist: 720 });

/** 窗内坐标 → 世界坐标。 */
export const paneToWorld = (i, u, v) => [PANE_X[i] + u, v];

// ---------------------------------------------------------------- 日光：一条横向移动的光带

export const SUN_ON = 0.625;
/** [时刻, 光带中心 x, 光带半宽, 斜切]：刀锋般的一线光照到左窗并张开，之后一拍一拍地移向中窗、右窗。 */
export const SUN_TRACK = Object.freeze([
  [0.625, -130, 1.0, 0.34],
  [1.4, -130, 56, 0.05],
  [2.5, -130, 56, 0.05],
  [3.75, 0, 56, 0.06],
  [6.875, 0, 56, 0.06],
  [7.5, 130, 56, 0.08],
  [10, 130, 56, 0.09],
].map((k) => Object.freeze(k)));
/** 日色就是时钟：[时刻, r, g, b, 强度, 太阳高度角正切, 横向偏移]。黎明冷白、正午近白、黄昏深橙。 */
export const SUN_TINT = Object.freeze([
  [0.625, 0.64, 0.79, 1.0, 2.2, 3.2, -0.2],
  [2.5, 0.73, 0.85, 1.0, 2.35, 3.35, -0.15],
  [3.75, 1.0, 0.95, 0.86, 2.75, 4.4, 0.0],
  [6.875, 1.0, 0.9, 0.74, 2.6, 4.0, 0.04],
  [7.5, 1.0, 0.66, 0.44, 3.0, 2.2, 0.14],
  [10, 1.0, 0.6, 0.38, 3.2, 1.7, 0.18],
].map((k) => Object.freeze(k)));

function keyIndex(keys, t) {
  let k = 0;
  while (k < keys.length - 2 && t > keys[k + 1][0]) k++;
  return k;
}

export function sunAt(t) {
  const tc = clamp(t, SUN_TRACK[0][0], SUN_TRACK[SUN_TRACK.length - 1][0]);
  const k = keyIndex(SUN_TRACK, tc);
  const a = SUN_TRACK[k];
  const b = SUN_TRACK[k + 1];
  const e = easeInOutCubic(clamp((tc - a[0]) / (b[0] - a[0]), 0, 1));
  const kc = keyIndex(SUN_TINT, clamp(t, SUN_TINT[0][0], 10));
  const c0 = SUN_TINT[kc];
  const c1 = SUN_TINT[kc + 1];
  const ec = smoothstep(c0[0], c1[0], clamp(t, c0[0], c1[0]));
  const tint = [1, 2, 3, 4, 5, 6].map((j) => lerp(c0[j], c1[j], ec));
  return {
    on: smoothstep(SUN_ON - 0.04, SUN_ON + 0.04, t),
    // 第一线光从窗顶一路照到窗底。
    reach: lerp(PANE_APEX - 14, PANE.sill + 20, smoothstep(SUN_ON, SUN_ON + 0.32, t)),
    x: lerp(a[1], b[1], e),
    half: lerp(a[2], b[2], e),
    skew: lerp(a[3], b[3], e),
    color: tint.slice(0, 3),
    gain: tint[3],
    tanElev: tint[4],
    drift: tint[5],
  };
}

/** 光带盖住第 i 扇窗宽度的比例（0..1）。 */
export function paneCoverage(sun, i) {
  const lo = Math.max(sun.x - sun.half, PANE_X[i] - PANE.half);
  const hi = Math.min(sun.x + sun.half, PANE_X[i] + PANE.half);
  return clamp((hi - lo) / (2 * PANE.half), 0, 1) * sun.on;
}

/** 每扇窗的故事只在这段时间里动：光来之前停在开头，光走之后冻在原处。 */
export const PANE_LIVE = Object.freeze([[0.625, 2.5], [3.75, 6.875], [7.5, 10]].map((k) => Object.freeze(k)));

export function stepTime(t, stepFps) {
  return Math.floor(t * stepFps + 1e-6) / stepFps;
}
export function paneClock(i, t, stepFps) {
  const [a, b] = PANE_LIVE[i];
  return stepTime(clamp(t, a, b), stepFps);
}
const beatIndex = (t) => Math.floor(t / BEAT + 1e-6);

// ---------------------------------------------------------------- 鲲 / 鹏：同一套刚性玻璃片

/**
 * 鲲的玻璃片（从后往前）。坐标朝鱼头为 +x、朝下为 +y。
 * shape：blade 是一端粗一端细的长片，egg 是两头不等粗的卵形，disc 是圆片；clip 表示被裁在另一片之内。
 * pivot / turn / shift：重焊成鹏时，这片绕 pivot 转 turn 弧度，再平移 shift。group 是重焊的先后组。
 */
export const CREATURE = Object.freeze([
  { id: 'finFar', glass: 'murrey', shape: 'blade', a: [2, -3], b: [-19, -10], ra: 5.4, rb: 1.3, pivot: [2, -3], turn: 1.12, shift: [1, -3], group: 3 },
  { id: 'tailUp', glass: 'hot', shape: 'blade', a: [-14, -1], b: [-28, -11], ra: 3.8, rb: 1.5, pivot: [-14, -1], turn: -0.1, shift: [-1, 0], group: 2 },
  { id: 'tailLow', glass: 'hot', shape: 'blade', a: [-14, 1], b: [-28, 11], ra: 3.8, rb: 1.5, pivot: [-14, 1], turn: 0.35, shift: [-1, 0], group: 2 },
  { id: 'body', glass: 'teal', shape: 'egg', a: [-14, 0], b: [5, 0], ra: 4.4, rb: 9.6, pivot: [0, 0], turn: 0, shift: [0, 0], group: 1 },
  { id: 'belly', glass: 'gold', shape: 'egg', a: [-10, 5.3], b: [6, 5.6], ra: 2.3, rb: 3.9, clip: 'body', pivot: [0, 0], turn: 0, shift: [0, 0], group: 1 },
  { id: 'head', glass: 'tealDeep', shape: 'egg', a: [8, -0.5], b: [17.5, 1.2], ra: 8.8, rb: 4.8, pivot: [8, 0], turn: -0.12, shift: [0, 0], group: 1 },
  { id: 'eye', glass: 'white', shape: 'disc', a: [12.6, -2.6], b: null, ra: 2.1, rb: 2.1, pivot: [8, 0], turn: -0.12, shift: [0, 0], group: 1 },
  { id: 'finNear', glass: 'hot', shape: 'blade', a: [1, 3.5], b: [-22, 10], ra: 5.6, rb: 1.3, pivot: [1, 3.5], turn: 2.0, shift: [1, -6], group: 3 },
].map((p) => Object.freeze({ ...p, a: Object.freeze(p.a), b: p.b && Object.freeze(p.b), pivot: Object.freeze(p.pivot), shift: Object.freeze(p.shift) })));
export const creatureIndex = (id) => CREATURE.findIndex((p) => p.id === id);

const rot2 = (a, [x, y]) => [Math.cos(a) * x - Math.sin(a) * y, Math.sin(a) * x + Math.cos(a) * y];

/**
 * 一片玻璃在窗内的刚体变换：窗内点 = c + scale · R(rot) · 片内点。
 * place 是整只鱼（或鸟）的摆位 {x, y, rot, scale}；turn / shift 是这片绕自己支点的额外转动与平移。
 */
export function pieceTransform(piece, place, turn = 0, shift = [0, 0]) {
  const [px, py] = piece.pivot;
  const [qx, qy] = rot2(turn, [-px, -py]);
  const local = [px + shift[0] + qx, py + shift[1] + qy];
  const [ox, oy] = rot2(place.rot, local);
  return { cx: place.x + place.scale * ox, cy: place.y + place.scale * oy, rot: place.rot + turn, scale: place.scale };
}

/** 鲲形：各片不额外转动；tailFlick / finPaddle 让尾巴和胸鳍绕根部小幅摆动。 */
export function kunPieces(place, tailFlick = 0, finPaddle = 0) {
  return CREATURE.map((p) => {
    const turn = p.group === 2 ? tailFlick : p.id === 'finNear' ? finPaddle : 0;
    return pieceTransform(p, place, turn);
  });
}
/** 鹏形：每片按自己的 turn / shift 重排；wingBeat 0 是翅膀上举，1 是下压。 */
export function pengPieces(place, wingBeat = 0) {
  return CREATURE.map((p) => {
    const down = p.group === 3 ? wingBeat * (p.id === 'finNear' ? 0.62 : 0.5) : 0;
    return pieceTransform(p, place, p.turn - down, p.shift);
  });
}

/** 左窗：鲲在深海里斜着往右上游，每拍甩一次尾。 */
export const SWIM = Object.freeze({ from: Object.freeze([-10, 34]), to: Object.freeze([6, -2]), rot: -0.62, scale: 1.62 });
/** 中窗：鲲从浪里跃出；裂窗后重焊成鹏，最后停在 PENG_REST。 */
export const BREACH = Object.freeze({ from: Object.freeze([-7, 64]), to: Object.freeze([-1, 22]), rotFrom: -1.12, rotTo: -0.98, scale: 1.62 });
export const PENG_REST = Object.freeze({ x: 4, y: -26, rot: -0.38, scale: 1.66 });
/** 右窗：鹏迎着落日往右上飞，每拍扇一次翅。 */
export const FLIGHT = Object.freeze({ from: Object.freeze([-14, 30]), to: Object.freeze([2, -22]), rot: -0.38, scale: 1.66 });

export const CRACK = Object.freeze({ at: 4.375, race: 0.26, flash: 0.45, glowFor: 0.7, mendBy: 5.625 });
/** 重焊三组，每组一拍：先是身子和头，再是尾，最后两片鳍翻成翅膀；每组到位时一点焊花。 */
export const RELEAD = Object.freeze([
  Object.freeze({ group: 1, from: 5.0, to: 5.625 }),
  Object.freeze({ group: 2, from: 5.625, to: 6.25 }),
  Object.freeze({ group: 3, from: 6.25, to: 6.875 }),
]);
export const WELD_LIFE = 0.32;

function swimPlace(tq) {
  const [a, b] = PANE_LIVE[0];
  const u = (tq - a) / (b - a);
  return { x: lerp(SWIM.from[0], SWIM.to[0], u), y: lerp(SWIM.from[1], SWIM.to[1], u), rot: SWIM.rot, scale: SWIM.scale };
}
function breachPlace(tq) {
  const u = clamp((tq - PANE_LIVE[1][0]) / (CRACK.at - PANE_LIVE[1][0]), 0, 1);
  return { x: lerp(BREACH.from[0], BREACH.to[0], u), y: lerp(BREACH.from[1], BREACH.to[1], u), rot: lerp(BREACH.rotFrom, BREACH.rotTo, u), scale: BREACH.scale };
}

/** 左窗的鲲与吐出的气泡。 */
export function paneOneFigures(t, stepFps) {
  const tq = paneClock(0, t, stepFps);
  const place = swimPlace(tq);
  const flick = (beatIndex(tq) % 2 === 0 ? 1 : -1) * 0.17;
  const pieces = kunPieces(place, flick, -flick * 0.4);
  const mouth = rot2(place.rot, [19 * place.scale, 1.5 * place.scale]);
  const bubbles = [0, 1, 2].map((k) => {
    const rise = ((tq * 0.9 + k / 3) % 1 + 1) % 1;
    return { x: place.x + mouth[0] + 2.5 + 2.2 * k + 1.2 * Math.sin(3 * rise + k), y: place.y + mouth[1] - 5 - 9 * k - 8 * rise, r: 1.5 + 0.5 * k };
  });
  return { place, pieces, bubbles };
}

/** 重焊进度：第 g 组在自己那一拍里从 0 走到 1（按角色帧率跳步）。 */
export function releadProgress(group, tq) {
  const r = RELEAD.find((x) => x.group === group);
  return clamp((tq - r.from) / (r.to - r.from), 0, 1);
}

function mixTransform(a, b, p) {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const len = Math.hypot(dx, dy) || 1;
  // 沿铅条滑行时往外鼓一点再落回原位。
  const bump = 2.2 * Math.sin(Math.PI * p);
  return {
    cx: lerp(a.cx, b.cx, p) - (dy / len) * bump,
    cy: lerp(a.cy, b.cy, p) + (dx / len) * bump,
    rot: lerp(a.rot, b.rot, p),
    scale: lerp(a.scale, b.scale, p),
  };
}

/** 中窗：跃起的鲲 → 裂窗 → 三组依次滑回、焊成鹏。 */
export function paneTwoFigures(t, stepFps) {
  const tq = paneClock(1, t, stepFps);
  const kun = kunPieces(breachPlace(tq));
  const kunFinal = kunPieces(breachPlace(CRACK.at));
  const peng = pengPieces(PENG_REST, 0);
  const progress = RELEAD.map((r) => releadProgress(r.group, tq));
  const pieces = CREATURE.map((p, i) => {
    if (tq < RELEAD[0].from) return kun[i];
    return mixTransform(kunFinal[i], peng[i], progress[p.group - 1]);
  });
  return { pieces, progress };
}

/** 右窗：鹏迎着落日飞。 */
export function paneThreeFigures(t, stepFps) {
  const tq = paneClock(2, t, stepFps);
  const [a, b] = PANE_LIVE[2];
  const u = (tq - a) / (b - a);
  const bob = 1.6 * Math.sin(beatIndex(tq) * 1.7);
  const place = { x: lerp(FLIGHT.from[0], FLIGHT.to[0], u), y: lerp(FLIGHT.from[1], FLIGHT.to[1], u) + bob, rot: FLIGHT.rot, scale: FLIGHT.scale };
  const wingBeat = beatIndex(tq) % 2 === 0 ? 0 : 1;
  return { place, pieces: pengPieces(place, wingBeat), wingBeat };
}

/** 鲲跃出时头尖的位置，裂纹从这里炸开（中窗坐标）。 */
export const CRACK_ORIGIN = Object.freeze((() => {
  const place = breachPlace(CRACK.at);
  const [hx, hy] = rot2(place.rot, [20, 1]);
  return [place.x + place.scale * hx, place.y + place.scale * hy];
})());

/** 每组焊到位的那一刻、在那组主片支点处出一点焊花（世界坐标）。 */
export const WELDS = Object.freeze(RELEAD.map((r) => {
  const lead = CREATURE.find((p) => p.group === r.group);
  const tr = pengPieces(PENG_REST, 0)[CREATURE.indexOf(lead)];
  const [ox, oy] = rot2(tr.rot, lead.pivot);
  return Object.freeze({ t: r.to, x: PANE_X[1] + tr.cx + tr.scale * ox, y: tr.cy + tr.scale * oy });
}));

// ---------------------------------------------------------------- 镜头

/** [时刻, 中心 x, 中心 y, 每单位像素（以 720 高为准）]。 */
export const CAMERA_KEYS = Object.freeze([
  [0.0, -20, -22, 0.92],
  [0.625, -20, -22, 0.92],
  [2.5, -92, -42, 1.32],
  [3.75, -4, -46, 1.66],
  [4.375, 0, -46, 1.78],
  [6.875, 0, -44, 2.02],
  [7.9, 0, 8, 0.86],
  [10.0, 6, 14, 0.9],
].map((k) => Object.freeze(k)));

export function cameraAt(t, frame = null) {
  const keys = CAMERA_KEYS;
  const tc = clamp(t, keys[0][0], keys[keys.length - 1][0]);
  const k = keyIndex(keys, tc);
  const a = keys[k];
  const b = keys[k + 1];
  const e = easeInOutCubic(clamp((tc - a[0]) / (b[0] - a[0]), 0, 1));
  // 推拉按对数插值，放大速度才均匀。
  const s = Math.exp(lerp(Math.log(a[3]), Math.log(b[3]), e));
  let x = lerp(a[1], b[1], e);
  let y = lerp(a[2], b[2], e);
  // 裂窗那一刻震两帧。
  const f0 = Math.round(CRACK.at * NATIVE_FPS);
  const f = frame ?? Math.round(t * NATIVE_FPS);
  if (f === f0) { x += 3.2 / s; y -= 2.4 / s; }
  if (f === f0 + 1) { x -= 2.4 / s; y += 1.8 / s; }
  return { x, y, s };
}

// ---------------------------------------------------------------- 收尾：石刻与圆窗

export const TITLE = Object.freeze({ text: '北冥', sweepFrom: 8.125, sweepTo: 9.0, cx: 0, cy: 170, w: 84, h: 36 });
/** 北斗七星在圆窗内的位置（圆窗坐标）与依次亮起的时刻。 */
export const DIPPER = Object.freeze([
  [20, -5], [22, 9], [8, 13], [6, 1], [-6, -3], [-16, -9], [-28, -3],
].map((p) => Object.freeze(p)));
export const DIPPER_LINKS = Object.freeze([[0, 1], [1, 2], [2, 3], [3, 0], [3, 4], [4, 5], [5, 6]].map((p) => Object.freeze(p)));
export const STARS_FROM = 8.75;
export const STAR_GAP = 0.09;

export function titleLight(t) {
  const u = clamp((t - TITLE.sweepFrom) / (TITLE.sweepTo - TITLE.sweepFrom), 0, 1);
  return { sweepX: lerp(-190, 190, u), active: t >= TITLE.sweepFrom && t <= TITLE.sweepTo + 0.35, hold: smoothstep(TITLE.sweepFrom + 0.3, TITLE.sweepTo, t) };
}

// ---------------------------------------------------------------- 求值

export function evaluate(_ctx, params = {}, f = 0, _dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const { t, u, stage } = frameToTime(frame, NATIVE_FPS, DURATION_SEC);
  const stepFps = p.figureStepFps;
  const sun = sunAt(t);
  const cover = [0, 1, 2].map((i) => paneCoverage(sun, i));
  const crackAge = t - CRACK.at;
  const welds = WELDS.map((w) => ({ ...w, glow: t >= w.t && t < w.t + WELD_LIFE ? Math.exp(-(t - w.t) / 0.1) : 0 }));
  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/leaded-pane-jewel', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      cam: cameraAt(t, frame),
      sun,
      cover,
      figures: {
        one: paneOneFigures(t, stepFps),
        two: paneTwoFigures(t, stepFps),
        three: paneThreeFigures(t, stepFps),
      },
      crack: {
        reach: crackAge < 0 ? 0 : clamp(crackAge / CRACK.race, 0, 1),
        glow: crackAge < 0 ? 0 : Math.exp(-crackAge / 0.22) * (crackAge < CRACK.glowFor ? 1 : 0),
        flash: crackAge < 0 || crackAge > CRACK.flash ? 0 : 1.1 * Math.exp(-crackAge / 0.06) * (1 - crackAge / CRACK.flash),
        mend: smoothstep(CRACK.at + 0.4, CRACK.mendBy, t),
      },
      welds,
      title: titleLight(t),
      rosette: {
        moon: smoothstep(8.6, 9.5, t),
        stars: DIPPER.map((_, k) => smoothstep(STARS_FROM + k * STAR_GAP, STARS_FROM + k * STAR_GAP + 0.08, t)),
      },
    },
  };
}
