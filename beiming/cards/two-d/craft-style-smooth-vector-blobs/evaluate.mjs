// 来源：本文件参考 肖雄 sy-style-100 固定快照里 03-flat 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/03-flat/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/smooth-vector-blobs data side: 《镜中远航》, a 10 s single take through four nested flat-vector worlds.
// A fisherman in a dusk boat raises a brass spyglass; the camera falls into its lens (a harbour at sunset), through
// the lighthouse lamp-room window (the keeper's desk), into the illustration on the open logbook page (a kun
// surfacing under the moon) and into the kun's eye, where the fisherman is reflected again. The take ends on the
// exact frame it began with, so the film loops; then the title lands on a rounded plate.
// 30 fps, on ones. The camera lives in log space: a sine-ramped cruise from rest to rest, one world at a time,
// each world's far layers lagging the zoom. Every value below is recomputed from the frame number alone.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, smoothstep } from '../../_style-lib/noise.mjs';

export const CARD_ID = 'two-d.craft-style-smooth-vector-blobs';
export const STYLE_ID = 'bm/smooth-vector-blobs';
export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
/** Every portal holds a whole 16:9 world, so the hand-over between worlds is exact. */
export const ASPECT = DESIGN_H / DESIGN_W;

export const PARAMS_SPEC = Object.freeze({
  parallax: { type: 'number', unit: 'none', range: [0, 1.5], default: 1, coupling: 'none' },
  roundness: { type: 'number', unit: 'none', range: [0.4, 1.6], default: 1, coupling: 'none' },
  shadowAlpha: { type: 'number', unit: 'none', range: [0, 0.4], default: 0.16, coupling: 'none' },
  flatten: { type: 'number', unit: 'none', range: [0, 1], default: 0.85, coupling: 'none' },
  accentColor: { type: 'color', unit: 'none', space: 'display', default: '#F2614C', coupling: 'view-transform' },
});

/**
 * One flat ink set per world, by colour role. Each world keeps to about a dozen inks; depth comes from stepped
 * tints of the same hue (halo discs, bands, a darker plane), never from gradients or outlines.
 */
export const INKS = Object.freeze({
  spyglass: Object.freeze({
    sky: '#FFA877', sun: '#FFE7B5', cloud: '#FFD2AE', gull: '#FFF6EA',
    sea: '#2B8C8E', seaMid: '#24797F', seaDeep: '#1C6670', crest: '#86D8C4',
    coat: '#26356B', skin: '#F4B48C', skinShade: '#DE936B', blush: '#F79A86', hat: '#F4C761', hatBand: '#D79F3D',
    scarf: '#FF93A6', brass: '#EBAA3C', brassDark: '#BC7B25', rim: '#1C2548', glass: '#9BD9E8', cream: '#FFF4E2',
  }),
  harbour: Object.freeze({
    band0: '#56479A', band1: '#7559B3', band2: '#A469B8', band3: '#DF83A0', band4: '#FFA48A', band5: '#FFC98E',
    sun: '#FFE5A6', hillFar: '#6E54A3', hillNear: '#5A4590', sea: '#35346F', seaDeep: '#2A2A5E', crest: '#6C64AE',
    house0: '#FFF0D9', house1: '#F7B9A2', house2: '#F6D07B', roof: '#2F3270', lit: '#FFD979', unlit: '#463E86',
    tower: '#FFF4E6', lamp: '#22305C', rock: '#1E2350', beam: '#FFF1C8',
  }),
  study: Object.freeze({
    wall: '#2FA092', wallLow: '#278A7E', floor: '#1F5F5C', chart: '#FFF1D6', island: '#F0C27E', route: '#E5574A',
    desk: '#E9A167', deskShade: '#C47F4B', page: '#FFF7E8', pageShade: '#EADCC3', pageLine: '#B9C6D9',
    gold: '#F7C04A', goldLight: '#FFDE84', halo: '#FFF0B8', brass: '#E9A93B', brassDark: '#B47A26',
    portSky: '#203C6E', portSea: '#17305A', moon: '#FFF1C9', mug: '#FFF1D6', coffee: '#7A4A2E', steam: '#E8FBF6',
  }),
  kun: Object.freeze({
    sky0: '#131B3C', sky1: '#1A2550', sky2: '#243467', sky3: '#30447F', moon: '#FFF0C8', star: '#FFE9A8',
    sea: '#1C5878', seaMid: '#174B67', seaDeep: '#113C56', crest: '#5AAABB',
    body: '#2E60A2', back: '#244E86', belly: '#8EC4E6', spot: '#6597D6', sclera: '#FFF4E0', iris: '#18213F',
    spout: '#BDEBE0', peng: '#0D1330',
  }),
});

const WORLD_KEYS = ['spyglass', 'harbour', 'study', 'kun'];

function circlePortal(cx, cy, r) {
  // the largest 16:9 frame inside the lens: its corners sit on the rim, so a full-screen lens shows no parent edge
  const w = (2 * r * DESIGN_W) / Math.hypot(DESIGN_W, DESIGN_H);
  return { shape: 'circle', cx, cy, r, x: cx - w / 2, y: cy - (w * ASPECT) / 2, w, h: w * ASPECT };
}

function framePortal(x, y, w, radius) {
  return { shape: 'frame', x, y, w, h: w * ASPECT, radius, cx: x + w / 2, cy: y + (w * ASPECT) / 2 };
}

function world(key, portal) {
  const s = portal.w / DESIGN_W;
  return Object.freeze({
    key,
    portal: Object.freeze({ ...portal, s }),
    /** natural-log zoom needed to go from this world at rest to its portal filling the screen */
    lnDepth: Math.log(1 / s),
    /** the one point that stays put while this world grows: the portal frame lands exactly on the screen */
    focus: Object.freeze([portal.x / (1 - s), portal.y / (1 - s)]),
  });
}

/** The loop: lens → lamp-room window → logbook illustration → the kun's eye → the fisherman again. */
export const WORLDS = Object.freeze([
  world('spyglass', circlePortal(600, 380, 150)),
  world('harbour', framePortal(772, 214, 128, 12)),
  world('study', framePortal(660, 408, 224, 16)),
  world('kun', circlePortal(470, 400, 60)),
]);
export const LOOP_DEPTH = WORLDS.reduce((a, w) => a + w.lnDepth, 0);

/** Far layers lag the zoom: a layer at depth d grows by zoom^(1 - d·parallax). Values per world, far to near. */
export const LAYER_DEPTH = Object.freeze({
  spyglass: Object.freeze({ sky: 0.5, cloud: 0.36, gull: 0.3, sea: 0.18 }),
  harbour: Object.freeze({ sky: 0.46, cloud: 0.4, hills: 0.32, sea: 0.22, town: 0.12 }),
  study: Object.freeze({ wall: 0.3, lamp: 0.15 }),
  kun: Object.freeze({ sky: 0.5, stars: 0.44, peng: 0.36, sea: 0.2 }),
});

/** The dive starts from rest, cruises at one log-speed and settles back to rest exactly one loop later. */
export const DIVE = Object.freeze({ start: 0.4, end: 7.6, rampIn: 0.75, rampOut: 0.85 });
const SPAN = DIVE.end - DIVE.start;
export const CRUISE_RATE = LOOP_DEPTH / (SPAN - DIVE.rampIn / 2 - DIVE.rampOut / 2);

/** Title plate and seal pop after the loop has closed. */
export const TITLE = Object.freeze({ plate: 7.75, seal: 8.05, pop: 0.45, fade: 0.12 });

/** Everything printed on screen, by repo font subset. */
export const ON_SCREEN = Object.freeze({ title: '远航', seal: '北冥' });

/** Distance (in units of cruise speed × seconds) covered after u seconds of a sine ramp lasting len seconds. */
function rampDistance(u, len) {
  return u / 2 - (len / (2 * Math.PI)) * Math.sin((Math.PI * u) / len);
}

/** Global log-zoom travelled at time t, from 0 to LOOP_DEPTH. */
export function diveDepth(t) {
  const u = clamp(t - DIVE.start, 0, SPAN);
  const { rampIn: a, rampOut: b } = DIVE;
  if (u <= a) return CRUISE_RATE * rampDistance(u, a);
  const left = SPAN - u;
  if (left <= b) return LOOP_DEPTH - CRUISE_RATE * rampDistance(left, b);
  return CRUISE_RATE * (a / 2 + (u - a));
}

/** Which world fills the screen at a given global depth, and how far into it the camera is. */
export function locate(depth) {
  if (depth >= LOOP_DEPTH - 1e-9) return { level: 0, local: 0 };
  let level = 0;
  let rest = Math.max(0, depth);
  while (level < WORLDS.length - 1 && rest >= WORLDS[level].lnDepth) {
    rest -= WORLDS[level].lnDepth;
    level++;
  }
  return { level, local: Math.min(rest, WORLDS[level].lnDepth) };
}

/** Screen position (design px) of a point of world `level` when the camera is `local` nats into that world. */
export function toScreen(level, local, x, y) {
  const z = Math.exp(local);
  const [fx, fy] = WORLDS[level].focus;
  return [fx + (x - fx) * z, fy + (y - fy) * z];
}

/** Scale applied to a layer at depth d (on top of the camera zoom z) so that it lags behind. */
export function layerScale(z, depth, parallax) {
  return Math.pow(Math.max(1, z), -depth * parallax);
}

/** Flat inks of a world, as a palette for the pixel pass. */
export function worldPalette(level) {
  return [...new Set(Object.values(INKS[WORLD_KEYS[level]]))];
}

/** Frames where the next world takes over the screen (the last one is the loop closing on the first world). */
export const HANDOVER_FRAMES = Object.freeze((() => {
  const out = [];
  let prev = 0;
  for (let f = 1; f < TOTAL_FRAMES; f++) {
    const lv = locate(diveDepth(f / NATIVE_FPS)).level;
    if (lv !== prev) out.push(f);
    prev = lv;
  }
  return out;
})());

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = Number.isFinite(frame) ? Math.trunc(frame) : 0;
  void ctx;
  void dt;
  const t = clamp(f / NATIVE_FPS, 0, DURATION_SEC);
  const depth = diveDepth(t);
  const { level, local } = locate(depth);
  const w = WORLDS[level];
  const prog = local / w.lnDepth;
  const plateU = clamp((t - TITLE.plate) / TITLE.pop);
  const sealU = clamp((t - TITLE.seal) / TITLE.pop);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: f,
      fps: NATIVE_FPS,
      t,
      u: t / DURATION_SEC,
      depth,
      level,
      world: w.key,
      local,
      zoom: Math.exp(local),
      focus: [w.focus[0], w.focus[1]],
      prog,
      // furniture on the portal (glare, mullions, ribbon, catchlight) melts away just before we pass through it
      veil: 1 - smoothstep(0.5, 0.9, prog),
      diving: t > DIVE.start && t < DIVE.end,
      title: {
        plate: t < TITLE.plate ? 0 : easeOutBack(plateU, 1.9),
        plateAlpha: clamp((t - TITLE.plate) / TITLE.fade),
        seal: t < TITLE.seal ? 0 : easeOutBack(sealU, 2.2),
        sealAlpha: clamp((t - TITLE.seal) / TITLE.fade),
      },
      accent: params.accentColor,
      palette: [...worldPalette(level), params.accentColor],
      params,
    },
  };
}
