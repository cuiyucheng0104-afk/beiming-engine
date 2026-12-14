// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 kino-montage 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/kino-montage/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/diagonal-slab-collision 求值：24 fps、120 BPM 十六分格上的剪辑表。
// 斜块撞入、逐拍盖数、九格计数、甲乙加速对切、半拍静默与重击收尾，全部按“格”（十六分音符）记时。
// 纯同构 ES 模块：不引宿主模块，不用不确定的全局量。

import { frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, smoothstep, easeInOutCubic } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-diagonal-slab-collision';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const BPM = 120;
/** 一格 = 十六分音符 = 0.125 s = 24 fps 下的 3 帧；全片所有动作只落在整格上。 */
export const TICK = 60 / BPM / 4;
export const TICK_FRAMES = TICK * NATIVE_FPS;
export const TOTAL_TICKS = Math.round(DURATION_SEC / TICK);

export const PARAMS_SPEC = Object.freeze({
  axisDeg: { type: 'number', unit: 'deg', range: [-30, -15], default: -20, coupling: 'none' },
  printCurve: { type: 'number', unit: 'none', range: [0, 0.5], default: 0.3, coupling: 'none' },
  flicker: { type: 'number', unit: 'none', range: [0, 0.06], default: 0.025, coupling: 'fps' },
  fibre: { type: 'number', unit: 'none', range: [0, 1], default: 0.45, coupling: 'resolution' },
  signalRed: { type: 'color', unit: 'none', space: 'display', default: '#cf2a1f', coupling: 'view-transform' },
  inkTone: { type: 'color', unit: 'none', space: 'display', default: '#17130f', coupling: 'view-transform' },
  paperTone: { type: 'color', unit: 'none', space: 'display', default: '#ebe2cc', coupling: 'view-transform' },
});

/** 五个镜头（单位：格）。地色纸、墨、红交替，几何斜、正、歪交替，相邻两镜至少一样相冲。 */
export const SHOTS = Object.freeze([
  Object.freeze({ id: 'title', from: 0, to: 20, ground: 'paper', shape: 'diagonal' }),
  Object.freeze({ id: 'grid', from: 20, to: 36, ground: 'ink', shape: 'upright' }),
  Object.freeze({ id: 'surge', from: 36, to: 48, ground: 'cut', shape: 'tilted' }),
  Object.freeze({ id: 'hush', from: 48, to: 52, ground: 'ink', shape: 'none' }),
  Object.freeze({ id: 'result', from: 52, to: TOTAL_TICKS, ground: 'paper', shape: 'diagonal' }),
]);

/** 甲（桨手）乙（鲲背）对切，镜长逐段减半 4→2→2→1→1→1→1 格；航距计数每刀跳一次，地色红墨交替。 */
export const SURGE_CUTS = Object.freeze([
  Object.freeze({ at: 36, side: 'oars', ground: 'red', tilt: -5, km: 240 }),
  Object.freeze({ at: 40, side: 'kun', ground: 'ink', tilt: 4, km: 660 }),
  Object.freeze({ at: 42, side: 'oars', ground: 'red', tilt: -6, km: 1080 }),
  Object.freeze({ at: 44, side: 'kun', ground: 'ink', tilt: 5, km: 1500 }),
  Object.freeze({ at: 45, side: 'oars', ground: 'red', tilt: -4, km: 1920 }),
  Object.freeze({ at: 46, side: 'kun', ground: 'ink', tilt: 6, km: 2340 }),
  Object.freeze({ at: 47, side: 'oars', ground: 'red', tilt: -5, km: 2760 }),
]);
export const FINAL_KM = 3000;

/** 红擦：垂直于轴线的红条在 2 格（0.25 s）里扫过，正好落在第 20 格的拍头上。 */
export const WIPE = Object.freeze({ from: 18, to: 20 });

/** 九格点亮顺序：从左上顺时针螺旋，中格最后亮。 */
export const GRID_ORDER = Object.freeze([[0, 0], [0, 1], [0, 2], [1, 2], [2, 2], [2, 1], [2, 0], [1, 0], [1, 1]]);

/** 画面事件表 [名字, 格, 撞击震幅 px]。震幅为 0 的只出现不震。 */
export const EVENTS = Object.freeze([
  ['t.red', 0, 14], ['t.ink', 1, 6], ['t.win', 2, 5], ['t.word', 3, 6],
  ['t.d0', 4, 7], ['t.en', 5, 0], ['t.d1', 6, 7], ['t.tag', 7, 0], ['t.d2', 8, 7], ['t.d3', 10, 7], ['t.unit', 12, 9],
  ['wipe', 18, 0],
  ['g.c0', 20, 3], ['g.c1', 21, 3], ['g.beam', 21, 4], ['g.c2', 22, 3], ['g.v0', 22, 5], ['g.c3', 23, 3], ['g.v1', 23, 5],
  ['g.c4', 24, 3], ['g.c5', 25, 3], ['g.en', 25, 0], ['g.c6', 26, 3], ['g.c7', 27, 3], ['g.c8', 28, 9], ['g.tag', 29, 0],
  ['s.c0', 36, 10], ['s.c1', 40, 10], ['s.c2', 42, 9], ['s.c3', 44, 9], ['s.c4', 45, 8], ['s.c5', 46, 8], ['s.c6', 47, 8],
  ['hush', 48, 0],
  ['r.num', 52, 18], ['r.wedge', 52, 0], ['r.win', 53, 8], ['r.unit', 54, 7], ['r.word', 56, 10], ['r.photo', 57, 6],
  ['r.cap', 58, 6], ['r.en', 60, 0], ['r.tag', 61, 0], ['r.seal', 62, 5], ['r.restamp', 68, 10],
].map((e) => Object.freeze(e)));

const SHAKE_DECAY = 14;

function shotAt(tick) {
  for (const s of SHOTS) if (tick >= s.from && tick < s.to) return s;
  return SHOTS[SHOTS.length - 1];
}

function surgeCutAt(tick) {
  let idx = 0;
  for (let i = 0; i < SURGE_CUTS.length; i++) if (tick >= SURGE_CUTS[i].at) idx = i;
  return idx;
}

const round4 = (v) => Math.round(v * 1e4) / 1e4;

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  void ctx;
  void dt;
  const f = Number.isFinite(frame) ? Math.max(0, frame) : 0;
  const timing = frameToTime(f, NATIVE_FPS, DURATION_SEC);
  const t = f / NATIVE_FPS;
  const tick = t / TICK;
  const shot = shotAt(tick);

  // 每个事件距今多少秒（未到为负）；撞击震动 = Σ 震幅·exp(−14·Δt)，方向逐帧取确定的哈希角。
  const ages = {};
  let sx = 0;
  let sy = 0;
  EVENTS.forEach(([id, at, amp], i) => {
    const age = t - at * TICK;
    ages[id] = round4(age);
    if (amp > 0 && age >= 0 && age < 0.6) {
      const k = amp * Math.exp(-SHAKE_DECAY * age);
      const th = 2 * Math.PI * hash1d(f * 31 + i, 4409);
      sx += k * Math.cos(th);
      sy += k * Math.sin(th);
    }
  });

  let ground = shot.ground;
  let surge = null;
  if (shot.id === 'surge') {
    const idx = surgeCutAt(tick);
    const c = SURGE_CUTS[idx];
    ground = c.ground;
    surge = {
      idx,
      age: round4(t - c.at * TICK),
      side: c.side,
      ground: c.ground,
      tilt: c.tilt,
      km: c.km,
      // 红上不压红：红地上的计数块翻成墨，墨地上用红
      block: c.ground === 'red' ? 'ink' : 'red',
    };
  }

  const lit = GRID_ORDER.map((_, i) => ages[`g.c${i}`]);
  const count = lit.filter((a) => a >= 0).length;

  const wipe = tick >= WIPE.from && tick < WIPE.to ? round4((tick - WIPE.from) / (WIPE.to - WIPE.from)) : null;

  // 正在走片的画窗：静默半拍之外每一帧都至少有一窗在动
  let reels = [];
  if (shot.id === 'title') reels = ['bow'];
  else if (shot.id === 'grid') reels = lit.slice(0, 8).filter((a) => a >= 0).map((_, i) => `cell${i}`);
  else if (shot.id === 'surge') reels = [surge.side];
  else if (shot.id === 'result') reels = ['mast'];
  if (shot.id === 'grid' && reels.length === 0) reels = ['cell0'];

  const resultLocal = Math.max(0, t - SHOTS[4].from * TICK);
  const resultSpan = (SHOTS[4].to - SHOTS[4].from) * TICK;
  const counter = shot.id === 'surge' ? surge.km : (shot.id === 'hush' ? SURGE_CUTS[SURGE_CUTS.length - 1].km : FINAL_KM);

  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: round4(t),
      tick: round4(tick),
      act: timing.stage.act,
      stage: timing.stage,
      shot: shot.id,
      shotAge: round4(t - shot.from * TICK),
      cutKey: shot.id === 'surge' ? `surge${surge.idx}` : shot.id,
      ground,
      ages,
      shake: [round4(sx), round4(sy)],
      wipe,
      grid: { lit, count },
      surge,
      counter,
      unit: 'KM',
      reels,
      // 收尾：整幅缓推、斜窗里的镜头向上摇
      push: round4(1 + 0.03 * smoothstep(0, resultSpan, resultLocal)),
      tiltUp: round4(easeInOutCubic(clamp(resultLocal / resultSpan, 0, 1))),
      titlePush: round4(1 + 0.012 * clamp(t / (SHOTS[0].to * TICK), 0, 1)),
      params,
    },
  };
}
