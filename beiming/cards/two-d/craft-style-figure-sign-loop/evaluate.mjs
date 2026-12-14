// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 pictogram-motion 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/pictogram-motion/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/figure-sign-loop 数据侧：节拍网格上的镜头表、章节色阶、整行错位，以及标识小人的循环姿态与关节解算。
// 纯同构 ES 模块：不引宿主模块、不读时钟、不用全局随机；同一帧号永远得到同一份状态。

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutExpo, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-figure-sign-loop';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
/** 状态里所有坐标都按这块画布给出；合成侧按实际尺寸等比缩放。 */
export const CANVAS = Object.freeze([1280, 720]);
/** 文字栏右界：人物、道具与环境只许落在它右侧。 */
export const TEXT_COLUMN_RIGHT = 590;
/** 每个小人动作一圈占两拍；关键姿态落在整拍上。 */
export const LOOP_BEATS = 2;
/** 底部刻度条：渔人一天的十二个钟点。 */
export const TICK_COUNT = 12;
/** 网格转场在切点前后各占的秒数。 */
export const CUT_HALF_SEC = 0.17;

export const PARAMS_SPEC = Object.freeze({
  tempoBpm: { type: 'number', unit: 'bpm', range: [108, 132], default: 120, coupling: 'none' },
  gridRows: { type: 'integer', unit: 'cells', range: [5, 8], default: 6, coupling: 'resolution' },
  motifDensity: { type: 'number', unit: 'none', range: [0.2, 0.8], default: 0.52, coupling: 'none' },
  farLimbMix: { type: 'number', unit: 'none', range: [0.2, 0.6], default: 0.4, coupling: 'none' },
  creamColor: { type: 'color', unit: 'none', space: 'display', default: '#f7f1e3', coupling: 'view-transform' },
});

export const INK = '#121722';
export const GOLD = '#efb230';

/** 五个色相加一个深中性色，每个五阶（最暗 → 最亮，中间一阶是底色）。浅色相配深字深人。 */
export const HUES = Object.freeze({
  deep: Object.freeze({ tones: ['#10263f', '#173352', '#1f4468', '#335a80', '#52789c'], light: false, type: null, accent: GOLD }),
  kelp: Object.freeze({ tones: ['#0b4643', '#0f5853', '#176d66', '#33877d', '#5da398'], light: false, type: null, accent: GOLD }),
  ember: Object.freeze({ tones: ['#87281a', '#9e3523', '#b4462e', '#c9634a', '#da8669'], light: false, type: null, accent: GOLD }),
  sand: Object.freeze({ tones: ['#c79d55', '#d4ae69', '#e0bf80', '#eacf9c', '#f2dfba'], light: true, type: '#2a1d07', accent: '#b4462e' }),
  sky: Object.freeze({ tones: ['#5a99bf', '#72a9cb', '#8bb9d6', '#a7cbe1', '#c5ddeb'], light: true, type: '#0f2336', accent: '#b4462e' }),
  night: Object.freeze({ tones: ['#0c1018', '#131923', '#1b2230', '#273042', '#374157'], light: false, type: null, accent: GOLD }),
});

/** 一张卡 = 一个小人做一个循环动作 + 一个大字 + 一行副题；章节换色。beat0 以拍计。 */
export const SHOTS = Object.freeze([
  Object.freeze({ key: 'set-out', act: 'scull', glyph: '出', line: '远洋', hue: 'deep', beat0: 0, clock: '04:30', dist: '0 km', tick: 0, motifs: 'sea', weather: 'moon' }),
  Object.freeze({ key: 'hoist', act: 'hoist', glyph: '升', line: '导航', hue: 'sky', beat0: 4, clock: '06:10', dist: '12 km', tick: 2, motifs: 'sky', weather: 'sun' }),
  Object.freeze({ key: 'haul', act: 'haul', glyph: '收', line: '识别中…', hue: 'ember', beat0: 8, clock: '10:40', dist: '23 km', tick: 6, motifs: 'sea', weather: 'sun' }),
  Object.freeze({ key: 'home', act: 'walk', glyph: '回', line: '距口 0 km', hue: 'sand', beat0: 12, clock: '15:20', dist: '0 km', tick: 11, motifs: 'sky', weather: 'wave' }),
  Object.freeze({ key: 'wall', act: 'wall', glyph: '', line: '', hue: 'kelp', beat0: 16, clock: '15:20', dist: '0 km', tick: 12, motifs: 'mix', weather: 'wave' }),
]);
/** 第 k 个切点（进入 SHOTS[k]）用的网格转场，轮换不重复。 */
export const CUT_KINDS = Object.freeze(['rows', 'columns', 'quarters', 'tiles']);

/** 单人舞台：大圆盘 + 落脚线。 */
export const STAGE = Object.freeze({ cx: 905, cy: 350, r: 266, ground: 488, unit: 280 });
/** 收尾墙：四块对齐网格的方砖，四个动作同拍循环。 */
export const WALL_TILES = Object.freeze([
  Object.freeze({ x: 600, y: 120, s: 240 }),
  Object.freeze({ x: 840, y: 120, s: 240 }),
  Object.freeze({ x: 600, y: 360, s: 240 }),
  Object.freeze({ x: 840, y: 360, s: 240 }),
]);

/** 身体比例（以身高为 1）：髋为原点，头与躯干之间留一道缝。 */
export const BODY = Object.freeze({ torso: 0.29, gap: 0.11, headR: 0.092, upper: 0.165, fore: 0.155, thigh: 0.235, shin: 0.235 });

const PI = Math.PI;
// 角度从正上方起、朝面向一侧为正：0 向上，π/2 向前，π 向下。
const KEYPOSES = Object.freeze({
  scull: { facing: -1, glide: false, keys: [
    { lean: 0.24, neck: 0.06, aN: [2.02, 1.66], aF: [1.9, 1.54], lN: [PI - 0.34, PI - 0.06], lF: [PI + 0.36, PI + 0.16] },
    { lean: -0.08, neck: -0.04, aN: [2.8, 1.3], aF: [2.92, 1.42], lN: [PI - 0.22, PI - 0.02], lF: [PI + 0.3, PI + 0.12] },
  ] },
  hoist: { facing: 1, glide: false, keys: [
    { lean: -0.05, neck: -0.14, aN: [0.2, 0.06], aF: [2.62, 2.2], lN: [PI - 0.14, PI + 0.02], lF: [PI + 0.16, PI + 0.02] },
    { lean: -0.02, neck: -0.1, aN: [2.62, 2.2], aF: [0.2, 0.06], lN: [PI - 0.34, PI + 0.22], lF: [PI + 0.08, PI + 0.2] },
  ] },
  haul: { facing: 1, glide: false, keys: [
    { lean: -0.42, neck: 0.12, aN: [1.74, 1.62], aF: [2.66, 1.22], lN: [PI - 0.62, PI - 0.44], lF: [PI + 0.06, PI - 0.2] },
    { lean: -0.32, neck: 0.08, aN: [2.66, 1.22], aF: [1.74, 1.62], lN: [PI - 0.58, PI - 0.42], lF: [PI + 0.1, PI - 0.14] },
  ] },
  walk: { facing: 1, glide: true, keys: [
    { lean: 0.07, neck: 0, aN: [1.6, 0.95], aF: [PI - 0.46, PI - 0.66], lN: [PI - 0.42, PI - 0.34], lF: [PI + 0.36, PI + 0.64] },
    { lean: 0.09, neck: 0, aN: [1.6, 0.95], aF: [PI, PI - 0.12], lN: [PI - 0.02, PI], lF: [PI - 0.32, PI + 0.46] },
    { lean: 0.07, neck: 0, aN: [1.6, 0.95], aF: [PI + 0.42, PI + 0.2], lN: [PI + 0.36, PI + 0.64], lF: [PI - 0.42, PI - 0.34] },
    { lean: 0.09, neck: 0, aN: [1.6, 0.95], aF: [PI, PI - 0.12], lN: [PI - 0.32, PI + 0.46], lF: [PI - 0.02, PI] },
  ] },
});

const fract = (x) => x - Math.floor(x);
const r2 = (v) => Math.round(v * 100) / 100;

function blendPose(a, b, w) {
  const mixPair = (p, q) => [lerp(p[0], q[0], w), lerp(p[1], q[1], w)];
  return {
    lean: lerp(a.lean, b.lean, w),
    neck: lerp(a.neck, b.neck, w),
    aN: mixPair(a.aN, b.aN),
    aF: mixPair(a.aF, b.aF),
    lN: mixPair(a.lN, b.lN),
    lF: mixPair(a.lF, b.lF),
  };
}

/** 一圈里的姿态。拉、推、交手：先停后冲，正好在拍点撞进下一个关键姿态；走路用匀顺的正弦。 */
export function poseAt(act, phase) {
  const lib = KEYPOSES[act];
  const n = lib.keys.length;
  const seg = fract(phase) * n;
  const i = Math.floor(seg) % n;
  const u = seg - Math.floor(seg);
  const w = lib.glide
    ? 0.5 - 0.5 * Math.cos(PI * u)
    : Math.pow(clamp((u - 0.32) / 0.68, 0, 1), 2.4);
  return blendPose(lib.keys[i], lib.keys[(i + 1) % n], w);
}

/** 正向运动学：落脚线上找髋高，再依次求肩、头、肘、手、膝、脚。 */
export function solveFigure(pose, { x, ground, unit, facing = 1 }) {
  const f = facing < 0 ? -1 : 1;
  const step = (p, a, len) => [p[0] + f * Math.sin(a) * len * unit, p[1] - Math.cos(a) * len * unit];
  const legDrop = (leg) => -BODY.thigh * Math.cos(leg[0]) - BODY.shin * Math.cos(leg[1]);
  const hip = [x, ground - unit * Math.max(legDrop(pose.lN), legDrop(pose.lF))];
  const shoulder = step(hip, pose.lean, BODY.torso);
  const head = step(shoulder, pose.lean + pose.neck, BODY.gap + BODY.headR);
  const elbowN = step(shoulder, pose.aN[0], BODY.upper);
  const elbowF = step(shoulder, pose.aF[0], BODY.upper);
  const kneeN = step(hip, pose.lN[0], BODY.thigh);
  const kneeF = step(hip, pose.lF[0], BODY.thigh);
  return {
    hip, shoulder, head, headR: BODY.headR * unit,
    elbowN, handN: step(elbowN, pose.aN[1], BODY.fore),
    elbowF, handF: step(elbowF, pose.aF[1], BODY.fore),
    kneeN, footN: step(kneeN, pose.lN[1], BODY.shin),
    kneeF, footF: step(kneeF, pose.lF[1], BODY.shin),
  };
}

function roundPoints(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = Array.isArray(v) ? v.map((p) => (Array.isArray(p) ? p.map(r2) : r2(p))) : (typeof v === 'number' ? r2(v) : v);
  }
  return out;
}

/** 四拍走完的分步进度：每拍一跳，跳在拍点上。 */
function stepProgress(beatsIn, steps = 4) {
  if (beatsIn >= steps) return 1;
  const b = Math.max(0, beatsIn);
  return (Math.floor(b) + easeOutExpo(clamp(fract(b) / 0.3, 0, 1))) / steps;
}

/** 一个动作在给定锚点上的全部几何：人 + 道具。progressBeats 管帆和网这类一次性进度。 */
export function rigAct(act, beatsIn, progressBeats, { x, ground, unit }) {
  const lib = KEYPOSES[act];
  const phase = beatsIn / LOOP_BEATS;
  const pose = poseAt(act, phase);
  const u = unit;
  const pulse = Math.pow(1 - fract(Math.max(0, beatsIn)), 3);
  let joints;
  let props;
  if (act === 'scull') {
    const deck = ground - 0.016 * u * pulse;
    joints = solveFigure(pose, { x: x + 0.3 * u, ground: deck, unit: u, facing: lib.facing });
    const pivot = [x - 0.52 * u, deck - 0.05 * u];
    const grip = [(joints.handN[0] + joints.handF[0]) / 2, (joints.handN[1] + joints.handF[1]) / 2];
    const blade = [pivot[0] + (pivot[0] - grip[0]) * 0.7, pivot[1] + (pivot[1] - grip[1]) * 0.7];
    props = { hull: [x - 0.62 * u, deck, x + 0.84 * u, 0.2 * u], grip, pivot, blade, water: ground + 0.13 * u };
  } else if (act === 'hoist') {
    joints = solveFigure(pose, { x: x - 0.2 * u, ground, unit: u, facing: lib.facing });
    const mastX = x + 0.18 * u;
    const top = ground - 1.3 * u;
    const boom = ground - 0.22 * u;
    const sail = lerp(0.24, 0.98, stepProgress(progressBeats)) * u;
    const hi = joints.handN[1] < joints.handF[1] ? joints.handN : joints.handF;
    const lo = hi === joints.handN ? joints.handF : joints.handN;
    props = {
      hull: [x - 0.66 * u, ground, x + 0.74 * u, 0.2 * u],
      mast: [mastX, top, ground], boom, sail,
      rope: [[mastX, top], hi, lo, [lo[0], lo[1] + 0.2 * u]],
      water: ground + 0.13 * u,
    };
  } else if (act === 'haul') {
    joints = solveFigure(pose, { x: x - 0.4 * u, ground, unit: u, facing: lib.facing });
    const rail = [x + 0.24 * u, ground - 0.13 * u];
    const lift = stepProgress(progressBeats);
    const net = [x + 0.56 * u, lerp(ground + 0.46 * u, ground - 0.02 * u, lift)];
    const grip = [(joints.handN[0] + joints.handF[0]) / 2, (joints.handN[1] + joints.handF[1]) / 2];
    props = { hull: [x - 0.8 * u, ground, x + 0.28 * u, 0.2 * u], rail, grip, net, netR: 0.15 * u, water: ground + 0.13 * u };
  } else {
    joints = solveFigure(pose, { x: x - 0.04 * u, ground, unit: u, facing: lib.facing });
    const bounce = 0.022 * u * Math.cos(2 * Math.PI * 2 * phase);
    const poleY = joints.shoulder[1] - 0.05 * u;
    const sx = joints.shoulder[0];
    props = {
      pole: [sx - 0.56 * u, poleY + 0.012 * u, sx + 0.56 * u, poleY - 0.012 * u],
      baskets: [[sx - 0.52 * u, poleY + 0.3 * u + bounce], [sx + 0.52 * u, poleY + 0.3 * u - bounce]],
      basketR: 0.13 * u,
      plankShift: -(Math.max(0, beatsIn) * 0.5 * u),
      pier: ground,
    };
  }
  return { act, facing: lib.facing, unit: r2(u), joints: roundPoints(joints), props: roundPoints(props) };
}

function rowOffsets(shot, index, t, local, beat, cell, rowCount) {
  const out = [];
  for (let j = 0; j <= rowCount; j++) {
    const dir = j % 2 === 0 ? 1 : -1;
    let x;
    if (shot.act === 'walk') {
      // 回：整片朝后退，奇偶行两档视差，人在原地走。
      x = -cell * (0.6 + 0.4 * (j % 2)) * local;
    } else if (shot.act === 'wall') {
      // 收尾：各行先后减速停住。
      const stopAt = 0.3 + j * 0.12;
      const run = local < stopAt ? local - (local * local) / (2 * stopAt) : stopAt / 2;
      x = dir * cell * 0.2 * (shot.beat0 * beat + run);
    } else {
      x = dir * cell * 0.2 * t;
      let jumps = 0;
      for (let k = 1; k <= 3; k++) jumps += easeOutExpo(clamp((local - k * beat) / 0.14, 0, 1));
      x += dir * cell * 0.25 * jumps;
    }
    if (index === 0) x += (1 - easeOutExpo(clamp((t - 0.04 * j) / 0.55, 0, 1))) * CANVAS[0] * dir;
    out.push(r2(x));
  }
  return out;
}

function sceneAt(index, t, params) {
  const shot = SHOTS[index];
  const beat = 60 / params.tempoBpm;
  const t0 = shot.beat0 * beat;
  const local = t - t0;
  const beatsIn = local / beat;
  const cell = CANVAS[1] / params.gridRows;
  const opening = index === 0;
  const textDelay = opening ? beat : 0;
  const bandDelay = opening ? beat * 0.5 : 0;
  const tl = local - textDelay;
  const bands = [];
  for (let k = 0; k < 8; k++) bands.push(r2(easeOutExpo(clamp((local - bandDelay - k * 0.035) / 0.42, 0, 1))));
  const glyphs = shot.act === 'wall'
    ? SHOTS.slice(0, 4).map((s, k) => r2(easeOutExpo(clamp((local - k * beat * 0.125) / 0.5, 0, 1))))
    : [];
  let figures;
  if (shot.act === 'wall') {
    figures = WALL_TILES.map((tile, k) => rigAct(SHOTS[k].act, beatsIn, 4, {
      x: tile.x + tile.s * 0.5,
      ground: tile.y + tile.s * 0.8,
      unit: tile.s * 0.42,
    }));
  } else {
    figures = [rigAct(shot.act, beatsIn, beatsIn, { x: STAGE.cx, ground: STAGE.ground, unit: STAGE.unit })];
  }
  // 开场：先拉网格细线，再让整行花纹从两侧交替滑入；第一拍满对比度，之后逐行沉到低对比度垫在字下。
  const fullRows = [];
  const enter = [];
  for (let j = 0; j <= params.gridRows; j++) {
    fullRows.push(opening ? (local < beat * 1.5 + j * 0.05 ? 1 : 0) : 0);
    enter.push(opening ? r2(1 - easeOutExpo(clamp((t - 0.04 * j) / 0.55, 0, 1))) : 0);
  }
  return {
    index,
    key: shot.key,
    act: shot.act,
    hue: shot.hue,
    motifs: shot.motifs,
    glyph: shot.glyph,
    line: shot.line,
    clock: shot.clock,
    dist: shot.dist,
    local: r2(local),
    beatsIn: r2(beatsIn),
    contrast: shot.act === 'wall' ? 0.7 : 0.5,
    rows: rowOffsets(shot, index, t, local, beat, cell, params.gridRows),
    fullRows,
    enter,
    hairlines: opening ? r2(smoothstep(0, 0.3, t)) : 1,
    bands,
    sweep: r2(clamp(local / (4 * beat), 0, 1)),
    anim: {
      meta: r2(smoothstep(0.02, 0.34, tl)),
      title: r2(easeOutExpo(clamp(tl / 0.55, 0, 1))),
      line: r2(easeOutExpo(clamp((tl - 0.08) / 0.55, 0, 1))),
      chip: r2(easeOutExpo(clamp((tl - 0.2) / 0.5, 0, 1))),
      glyphs,
    },
    figures,
  };
}

/** 镜头切点（秒与帧）。切点都在整拍上。 */
export function beatGrid(params) {
  const beatSec = 60 / params.tempoBpm;
  const cutsSec = SHOTS.map((s) => s.beat0 * beatSec);
  return { beatSec, cutsSec, cutFrames: cutsSec.map((s) => s * NATIVE_FPS) };
}

/** 画面上会出现的全部字（按字体分组），供字库覆盖检查用；大字由合成侧用代码画，不在此列。 */
export function screenText() {
  const lines = SHOTS.map((s) => s.line).filter(Boolean);
  const latin = new Set(['01', '02', '03', '04', '·']);
  for (const s of SHOTS) { latin.add(s.clock); latin.add(s.dist); }
  return { noto: lines, barlow: [...latin], mashan: ['北冥'], drawn: SHOTS.map((s) => s.glyph).filter(Boolean) };
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = Number.isFinite(frame) ? frame : 0;
  const t = clamp(f / NATIVE_FPS, 0, DURATION_SEC);
  const { beatSec, cutsSec } = beatGrid(params);
  let shotIndex = 0;
  for (let k = 0; k < cutsSec.length; k++) if (t >= cutsSec[k]) shotIndex = k;
  let cut = null;
  for (let k = 1; k < cutsSec.length; k++) {
    if (Math.abs(t - cutsSec[k]) < CUT_HALF_SEC) {
      cut = { kind: CUT_KINDS[k - 1], into: k, p: r2((t - cutsSec[k] + CUT_HALF_SEC) / (2 * CUT_HALF_SEC)) };
    }
  }
  const scenes = cut ? [sceneAt(cut.into - 1, t, params), sceneAt(cut.into, t, params)] : [sceneAt(shotIndex, t, params)];
  const shot = SHOTS[shotIndex];
  const local = t - cutsSec[shotIndex];
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: r2(t),
      beat: r2(t / beatSec),
      shotIndex,
      cell: r2(CANVAS[1] / params.gridRows),
      cut,
      scenes,
      hud: {
        hue: shot.hue,
        clock: shot.clock,
        dist: shot.dist,
        index: Math.min(shotIndex + 1, 4),
        total: 4,
        tick: shot.tick,
        tickGrow: r2(easeOutExpo(clamp(local / 0.3, 0, 1))),
        weather: shot.weather,
        on: r2(shotIndex === 0 ? smoothstep(0.15, 0.6, t) : 1),
      },
      params,
    },
  };
}
