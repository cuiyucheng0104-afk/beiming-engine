// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 scifi-toon 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/scifi-toon/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/chunky-outline-sitcom data side: 《送书》, a 10 s harbour sitcom gag in thick boiling outline and flat colour.
// A deadpan old skipper opens a sea-eye vortex to deliver one letter; his nervous apprentice carries it through to
// an ultraviolet sea where a baby kun licks it out of his hand; back home a reply drops out of the vortex anyway,
// the tag reads 0.01km, and the skipper says it was delivered.
// 24 fps. Acting (poses, mouths, blinks, jitter) and the outline boil step on twos; the camera, the vortex swirl,
// the swirl wipes and flying props run on ones. Every value is recomputed from the frame number alone.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInCubic, easeInOutSine, easeInQuad, easeOutBack, easeOutCubic, lerp } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-chunky-outline-sitcom';
export const STYLE_ID = 'bm/chunky-outline-sitcom';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;
export const DESIGN_W = 1280;
export const DESIGN_H = 720;
/** Subtitles live in this bottom band; faces stay above it. */
export const SUB_BAND_TOP = 600;

export const PARAMS_SPEC = Object.freeze({
  inkPx: { type: 'number', unit: 'px', range: [2.5, 9], default: 4.8, coupling: 'resolution' },
  wobblePx: { type: 'number', unit: 'px', range: [0, 4], default: 1.2, coupling: 'resolution' },
  boilDrawings: { type: 'integer', unit: 'none', range: [2, 5], default: 3, coupling: 'none' },
  holdFrames: { type: 'integer', unit: 'frames', range: [1, 3], default: 2, coupling: 'fps' },
  vortexColor: { type: 'color', unit: 'none', space: 'display', default: '#36E3F2', coupling: 'view-transform' },
  washAlpha: { type: 'number', unit: 'none', range: [0, 0.4], default: 0.08, coupling: 'none' },
  celSteps: { type: 'integer', unit: 'none', range: [2, 6], default: 3, coupling: 'none' },
});

/** Ink and eye white are the two colours that never change between worlds. */
export const INK = '#211833';
export const EYE_WHITE = '#FDFBF4';

/** One palette per world; the vortex glow colour appears in neither. */
export const WORLDS = Object.freeze({
  home: Object.freeze({
    wall: '#F0D69C', wallSeam: '#DDB877', floor: '#AD5A40', floorDeep: '#8F4632', trim: '#7B4A2C',
    winSky: Object.freeze(['#FBC98A', '#F5A86A']), winSea: Object.freeze(['#33457C', '#26375F']),
    red: '#D8473B', paper: '#FBF0D6', bottles: Object.freeze(['#E88E2E', '#D8473B', '#8D9B40']),
    tag: '#FFB03B',
  }),
  alien: Object.freeze({
    sky: Object.freeze(['#2A1553', '#371B68', '#47237F', '#5C2C95']),
    star: '#FFCD3F', moonDark: '#DDA22B',
    sea: Object.freeze(['#FF5F8E', '#EC4B7D', '#D23C6D']),
    rock: '#F39B3B', rockDeep: '#C9711F',
    tag: '#FF8FE0',
  }),
});

/** Costumes; each lead has one silhouette idea (sou'wester brim / beanie and diving mask). */
export const CAST_COLORS = Object.freeze({
  skipper: Object.freeze({ coat: '#E7B13C', coatDeep: '#C08A22', skin: '#F1C6A0', skinDeep: '#D39F78', brow: '#3B2F3F', boot: '#3F3550', remote: '#9EA6B8', button: '#E2483D' }),
  kid: Object.freeze({ sweater: '#DF573F', sweaterDeep: '#B53F2A', stripe: '#F3E3C3', skin: '#B77B52', skinDeep: '#935D3A', hat: '#8D9B40', hatDeep: '#6F7B2D', pants: '#36427C', shoe: '#6E7B37', mask: '#545A6B', lens: '#E9EEF6', snorkel: '#F08B2E', sweat: '#EDE6FF' }),
  kun: Object.freeze({ body: '#C3E85A', bodyDeep: '#93B934', belly: '#E6F5A3', fin: '#FFB37A', tongue: '#FF7FA3', mouth: '#5A1F35' }),
});

/** Every cue in frames. */
export const CUES = Object.freeze({
  click1: Object.freeze({ antic: 28, press: 34 }),
  open1: 36,
  rush1: Object.freeze([70, 80]),
  swirlIn1: Object.freeze([72, 80]),
  swirlOut1: Object.freeze([80, 92]),
  fall1: Object.freeze([80, 90]),
  kunRise: Object.freeze([84, 98]),
  tongue: Object.freeze({ antic: 98, out: 102, grab: 105, back: 110 }),
  react: Object.freeze([112, 146]),
  shake: Object.freeze([116, 128]),
  click2: Object.freeze({ antic: 146, press: 150 }),
  open2: 150,
  rush2: Object.freeze([156, 166]),
  swirlIn2: Object.freeze([158, 166]),
  swirlOut2: Object.freeze([166, 178]),
  fall2: Object.freeze([166, 176]),
  reply: Object.freeze([184, 198]),
  title: 204,
});
export const OPEN_FRAMES = 8;

/** Shots: one world each; a reaction close-up follows the absurd image. */
export const SHOTS = Object.freeze([
  Object.freeze({ name: 'home-two', world: 'home', from: 0, to: 80 }),
  Object.freeze({ name: 'alien-wide', world: 'alien', from: 80, to: 112 }),
  Object.freeze({ name: 'kid-close', world: 'alien', from: 112, to: 146 }),
  Object.freeze({ name: 'alien-exit', world: 'alien', from: 146, to: 166 }),
  Object.freeze({ name: 'home-wide', world: 'home', from: 166, to: TOTAL_FRAMES }),
]);

/** Dialogue: every glyph is in the NotoSansSC subset. Overlapping lines stack, the older one dims. */
export const LINES = Object.freeze([
  Object.freeze({ who: 'kid', text: '远洋…', from: 6, to: 36, loud: 1 }),
  Object.freeze({ who: 'skipper', text: '发送', from: 32, to: 64, loud: 0.6 }),
  Object.freeze({ who: 'kid', text: '书…', from: 114, to: 146, loud: 1.7 }),
  Object.freeze({ who: 'skipper', text: '已送', from: 200, to: 238, loud: 0.6 }),
]);

/** The readout tag, typed in a glyph every 3 frames; Barlow subset only. */
export const TAGS = Object.freeze([
  Object.freeze({ world: 'home', text: 'A·01', from: 8 }),
  Object.freeze({ world: 'alien', text: 'A·72', from: 84 }),
  Object.freeze({ world: 'home', text: 'A·01', from: 166, instant: true }),
  Object.freeze({ world: 'home', text: '0.01km', from: 188 }),
]);
export const TYPE_FRAMES = 3;

/** World anchors (feet / waterline / vortex centre), design px at camera zoom 1. */
export const SPOTS = Object.freeze({
  home: Object.freeze({ kid: [380, 650, 1], skipper: [905, 655, -1], vortex: [652, 432, 150] }),
  alien: Object.freeze({ skipper: [225, 650, 1], kid: [470, 650, 1], kun: [990, 660, -1], vortex: [730, 420, 120] }),
  homeEnd: Object.freeze({ kid: [370, 650, 1], skipper: [905, 655, -1], vortex: [640, 432, 150] }),
});
/** Figure scale: the leads fill about two thirds of the frame height in the two-shot. */
export const CAST_SCALE = 1.35;
export const KUN_SCALE = 1.2;
/** Where the kid's held letter sits, in his own units (facing right). */
export const LETTER_AT = Object.freeze([46, -104]);
export const KID_HEAD = Object.freeze([6, -172]);
export const SKIPPER_HAT_TOP = Object.freeze([14, -352]);

/** Gentle back-ease: about 12 % overshoot, settled inside 0.35 s. */
export function openCurve(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return easeOutBack(u, 1.95);
}

/** Landing squash: a decaying cosine starting at 22 %. */
export function landSquash(secSinceLanding) {
  if (secSinceLanding < 0) return 0;
  const q = 0.22 * Math.exp(-6.5 * secSinceLanding) * Math.cos(secSinceLanding * Math.PI * 2 * 3.1);
  return Math.abs(q) < 0.004 ? 0 : q;
}

function vortexOpen(f, start) {
  return openCurve((f - start) / OPEN_FRAMES);
}

/** Mouth flap from the line's syllables, sampled on the held frame. */
export function mouthFor(h, who) {
  for (const line of LINES) {
    if (line.who !== who || h < line.from || h >= line.to) continue;
    const syll = [...line.text].filter((c) => c !== '…').length;
    const sec = (h - line.from) / NATIVE_FPS;
    const talkSec = syll * 0.22;
    if (sec < talkSec) return clamp((0.2 + 0.7 * Math.abs(Math.sin((sec / 0.22) * Math.PI))) * line.loud, 0, 1.8);
    return line.text.endsWith('…') ? 0.18 * line.loud : 0;
  }
  return 0;
}

function shotAt(f) {
  return SHOTS.find((s) => f >= s.from && f < s.to) ?? SHOTS[SHOTS.length - 1];
}

function fallOffset(h, [a, b]) {
  if (h < a) return { dy: -480, stretch: 0.2 };
  if (h >= b) return { dy: 0, stretch: 0 };
  const u = (h - a) / (b - a);
  return { dy: -480 * (1 - easeInQuad(u)), stretch: 0.2 * (1 - u * 0.3) };
}

function jitterFor(drawing, amp, salt) {
  if (amp <= 0) return [0, 0];
  return [(2 * hash1d(drawing, salt) - 1) * amp, (2 * hash1d(drawing, salt + 7) - 1) * amp * 0.6];
}

function blinkAt(h, starts) {
  return starts.some((b) => h >= b && h < b + 4);
}

function typed(f) {
  let tag = null;
  for (const t of TAGS) if (f >= t.from) tag = t;
  if (!tag) return null;
  const n = [...tag.text].length;
  const shown = tag.instant ? n : clamp(Math.floor((f - tag.from) / TYPE_FRAMES) + 1, 0, n);
  return { text: tag.text, shown, world: tag.world, cursor: shown < n || Math.floor(f / 12) % 2 === 0 };
}

function subsAt(f) {
  const live = LINES.filter((l) => f >= l.from && f < l.to);
  return live.map((l, i) => ({ who: l.who, text: l.text, dim: i < live.length - 1 }));
}

function titlePop(h) {
  // Popped on 12 fps steps: hidden, big, small, a touch big, home.
  const steps = [0, 1.28, 0.9, 1.05, 1];
  if (h < CUES.title) return 0;
  return steps[Math.min(steps.length - 1, Math.floor((h - CUES.title) / 2) + 1)];
}

/** Camera for a shot: {cx, cy, z} centre of interest in world px and zoom; shake added in screen px. */
function cameraFor(shot, f, h, P) {
  if (shot.name === 'home-two') {
    const z = 1 + 0.035 * easeInOutSine(clamp(f / 70, 0, 1));
    const cam = { cx: 640, cy: 372, z, sx: 0, sy: 0 };
    if (f >= CUES.rush1[0]) {
      const u = easeInCubic((f - CUES.rush1[0]) / (CUES.rush1[1] - CUES.rush1[0]));
      const [vx, vy] = SPOTS.home.vortex;
      cam.cx = lerp(cam.cx, vx, u);
      cam.cy = lerp(cam.cy, vy, u);
      cam.z = lerp(z, 3.4, u);
    }
    return cam;
  }
  if (shot.name === 'kid-close') {
    const [kx, ky] = SPOTS.alien.kid;
    const z = 2.55 + 0.1 * easeOutCubic(clamp((f - CUES.react[0]) / 30, 0, 1));
    const cam = { cx: kx + (KID_HEAD[0] + 22) * CAST_SCALE, cy: ky + (KID_HEAD[1] + 18) * CAST_SCALE, z, sx: 0, sy: 0 };
    if (h >= CUES.shake[0] && h < CUES.shake[1]) {
      const fall = 1 - (h - CUES.shake[0]) / (CUES.shake[1] - CUES.shake[0]);
      cam.sx = (2 * hash1d(h, 301) - 1) * 9 * fall;
      cam.sy = (2 * hash1d(h, 307) - 1) * 6 * fall;
    }
    return cam;
  }
  if (shot.name === 'alien-wide' || shot.name === 'alien-exit') {
    const cam = { cx: 640, cy: 372, z: 1, sx: 0, sy: 0 };
    if (shot.name === 'alien-exit' && f >= CUES.rush2[0]) {
      const u = easeInCubic((f - CUES.rush2[0]) / (CUES.rush2[1] - CUES.rush2[0]));
      const [vx, vy] = SPOTS.alien.vortex;
      cam.cx = lerp(640, vx, u);
      cam.cy = lerp(372, vy, u);
      cam.z = lerp(1, 3.4, u);
    }
    return cam;
  }
  // home-wide: the whole situation at once, then a very slow push on the cold beat
  const z = 0.94 + 0.03 * easeInOutSine(clamp((f - 200) / 40, 0, 1));
  return { cx: 640, cy: 378, z, sx: 0, sy: 0 };
}

function wipeAt(f, cam) {
  const camToPx = ([x, y]) => [(x - cam.cx) * cam.z + 640 + cam.sx, (y - cam.cy) * cam.z + 360 + cam.sy];
  const cover = (range, spot, r0) => {
    const u = easeInQuad((f - range[0]) / (range[1] - range[0]));
    const [x, y] = camToPx(spot);
    return { cx: x, cy: y, outer: lerp(r0 * cam.z, 1600, u), inner: 0, spin: f * 0.21 };
  };
  const reveal = (range) => {
    const u = easeOutCubic((f - range[0]) / (range[1] - range[0]));
    return { cx: 640, cy: 380, outer: 1700, inner: lerp(0, 1600, u), spin: f * 0.21 };
  };
  if (f >= CUES.swirlIn1[0] && f < CUES.swirlIn1[1]) return cover(CUES.swirlIn1, SPOTS.home.vortex, SPOTS.home.vortex[2]);
  if (f >= CUES.swirlOut1[0] && f < CUES.swirlOut1[1]) return reveal(CUES.swirlOut1);
  if (f >= CUES.swirlIn2[0] && f < CUES.swirlIn2[1]) return cover(CUES.swirlIn2, SPOTS.alien.vortex, SPOTS.alien.vortex[2]);
  if (f >= CUES.swirlOut2[0] && f < CUES.swirlOut2[1]) return reveal(CUES.swirlOut2);
  return null;
}

// ---------------------------------------------------------------- acting (on twos)

function skipperPose(shot, h, drawing) {
  const spot = shot.world === 'alien' ? SPOTS.alien.skipper : shot.name === 'home-wide' ? SPOTS.homeEnd.skipper : SPOTS.home.skipper;
  const click = shot.world === 'alien' ? CUES.click2 : CUES.click1;
  // Remote hand: rest low, dips (anticipation), then thrusts forward-up for the press.
  let hand = [44, -150];
  let press = 0;
  if (shot.name !== 'home-wide' && shot.name !== 'alien-wide' && shot.name !== 'kid-close') {
    if (h >= click.antic && h < click.press) hand = [36, -136];
    else if (h >= click.press) {
      hand = [78, -190];
      press = h < click.press + 4 ? 1 : 0;
    }
  }
  if (shot.name === 'home-two' && h >= CUES.rush1[0]) hand = [78, -190];
  let fall = { dy: 0, stretch: 0 };
  let squash = 0;
  if (shot.name === 'alien-wide') {
    fall = fallOffset(h, CUES.fall1);
    squash = landSquash((h - CUES.fall1[1]) / NATIVE_FPS);
  }
  if (shot.name === 'home-wide') {
    fall = fallOffset(h, CUES.fall2);
    squash = landSquash((h - CUES.fall2[1]) / NATIVE_FPS);
    // the reply lands on the hat: a small squash of its own
    squash += 0.5 * landSquash((h - CUES.reply[1]) / NATIVE_FPS);
  }
  const breathe = 0.01 * Math.sin(drawing * 0.55);
  const blink = blinkAt(h, [44, 132, 226]);
  return {
    x: spot[0], y: spot[1] + fall.dy, dir: spot[2], s: CAST_SCALE,
    squash: squash + breathe, stretch: fall.stretch,
    lid: blink ? 1 : 0.46, look: shot.name === 'home-wide' && h >= CUES.reply[1] ? [0.3, -0.6] : [0.4, 0.1],
    mouth: mouthFor(h, 'skipper'), mouthCurve: -0.35,
    hand, press, nod: mouthFor(h, 'skipper') * 2.5,
  };
}

function kidPose(shot, h, drawing) {
  const spot = shot.world === 'alien' ? SPOTS.alien.kid : shot.name === 'home-wide' ? SPOTS.homeEnd.kid : SPOTS.home.kid;
  const T = CUES.tongue;
  const hasLetter = shot.name === 'home-two' || (shot.name === 'alien-wide' && h < T.grab);
  let panic = 0.35;
  if (shot.name === 'alien-wide') panic = h < T.antic ? 0.2 : 0.7;
  if (shot.name === 'kid-close') panic = 1;
  if (shot.name === 'alien-exit') panic = 0.8;
  if (shot.name === 'home-wide') panic = h >= CUES.reply[1] ? 0.15 : 0.5;
  let fall = { dy: 0, stretch: 0 };
  let squash = 0;
  if (shot.name === 'alien-wide') {
    fall = fallOffset(h, CUES.fall1);
    squash = landSquash((h - CUES.fall1[1]) / NATIVE_FPS);
  }
  if (shot.name === 'home-wide') {
    fall = fallOffset(h, CUES.fall2);
    squash = landSquash((h - CUES.fall2[1]) / NATIVE_FPS);
  }
  // Hands: holds the letter out in front; after the grab both hands fly up to his face.
  let front = hasLetter ? [46, -104] : [40, -150];
  let back = hasLetter ? [-30, -86] : [-28, -150];
  if (shot.name === 'home-wide') {
    front = [40, -84];
    back = [-36, -80];
  }
  const blink = blinkAt(h, [22, 64, 180]);
  const tremble = panic > 0.6 ? [(2 * hash1d(drawing, 51) - 1) * 0.35, (2 * hash1d(drawing, 53) - 1) * 0.3] : [0, 0];
  const lookAt = shot.world === 'alien' ? [0.7, -0.1] : shot.name === 'home-two' ? [0.6, -0.4] : [0.6, -0.5];
  return {
    x: spot[0], y: spot[1] + fall.dy, dir: spot[2], s: CAST_SCALE,
    squash: squash + 0.012 * Math.sin(drawing * 0.9 + 1), stretch: fall.stretch,
    jitter: jitterFor(drawing, panic > 0.5 ? 1 + 3.2 * panic : 1.2, 900),
    letter: hasLetter, front, back,
    lid: blink ? 1 : 0, lower: panic > 0.6 ? 0.1 : 0,
    look: [lookAt[0] + tremble[0], lookAt[1] + tremble[1]],
    mouth: Math.max(mouthFor(h, 'kid'), shot.name === 'kid-close' ? 0.35 : 0, shot.name === 'home-wide' && h >= CUES.reply[1] + 2 ? 0.3 : 0),
    mouthCurve: panic > 0.5 ? -0.6 : -0.15,
    sweat: panic > 0.3 ? Math.min(3, 1 + Math.floor(panic * 2)) : 0,
  };
}

function kunPose(f, h, drawing) {
  const [x, y, dir] = SPOTS.alien.kun;
  const rise = clamp((h - CUES.kunRise[0]) / (CUES.kunRise[1] - CUES.kunRise[0]), 0, 1);
  const T = CUES.tongue;
  let lean = 0;
  let mouth = 0.25;
  if (h >= T.antic && h < T.out) {
    lean = -0.12;
    mouth = 0.9;
  } else if (h >= T.out && h < T.back) {
    lean = 0.06;
    mouth = 1;
  } else if (h >= T.back) {
    mouth = 0;
  }
  // The tongue is a flying prop: it runs on ones.
  const kidSpot = SPOTS.alien.kid;
  const tip = [kidSpot[0] + LETTER_AT[0] * CAST_SCALE, kidSpot[1] + LETTER_AT[1] * CAST_SCALE];
  const mouthAt = [x + dir * 84 * KUN_SCALE, y - 66 * KUN_SCALE];
  let reach = 0;
  if (f >= T.out && f < T.grab) reach = easeOutCubic((f - T.out + 1) / (T.grab - T.out));
  else if (f >= T.grab && f < T.back) reach = 1 - easeInQuad((f - T.grab) / (T.back - T.grab));
  return {
    x, y: y + 190 * (1 - easeOutBack(rise, 1.6)) + (rise >= 1 ? 5 * Math.sin(drawing * 0.8) : 0), dir, s: KUN_SCALE, waterline: y - 10,
    visible: rise > 0, lean, mouth, chew: h >= T.back ? Math.floor(drawing) % 2 : 0,
    eyeClosed: h >= T.back + 8, fin: drawing % 2,
    tongue: reach > 0 ? { reach, tip, from: mouthAt, carrying: f >= T.grab } : null,
    lid: 0.18,
  };
}

function replyFlight(f) {
  const [a, b] = CUES.reply;
  if (f < a) return null;
  const [vx, vy] = SPOTS.homeEnd.vortex;
  const [sx, sy] = SPOTS.homeEnd.skipper;
  const land = [sx - SKIPPER_HAT_TOP[0] * CAST_SCALE, sy + SKIPPER_HAT_TOP[1] * CAST_SCALE - 12];
  if (f >= b) return { x: land[0], y: land[1], rot: -0.18, landed: true };
  const u = (f - a) / (b - a);
  const x = lerp(vx, land[0], u);
  const y = lerp(vy, land[1], u) - Math.sin(u * Math.PI) * 190;
  return { x, y, rot: u * Math.PI * 3.2 - 0.18, landed: false };
}

/** Pure deterministic state for one frame. */
export function evaluate(_ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  const f = clamp(Number.isFinite(frame) ? Math.floor(frame) : 0, 0, TOTAL_FRAMES - 1);
  const sub = Number.isFinite(dt) ? dt : 0;
  const hold = params.holdFrames;
  const drawing = Math.floor(f / hold);
  const h = drawing * hold; // everything hand-drawn changes on this clock
  const shot = shotAt(f);
  const cam = cameraFor(shot, f, h, params);

  let vortex = null;
  if (shot.world === 'home') {
    const spot = shot.name === 'home-wide' ? SPOTS.homeEnd.vortex : SPOTS.home.vortex;
    const open = shot.name === 'home-wide' ? 1 : vortexOpen(f, CUES.open1);
    if (open > 0) vortex = { x: spot[0], y: spot[1], r: spot[2], open, spin: f * 0.19 };
  } else if (shot.name === 'alien-exit') {
    const [x, y, r] = SPOTS.alien.vortex;
    const open = vortexOpen(f, CUES.open2);
    if (open > 0) vortex = { x, y, r, open, spin: f * 0.19 };
  }

  const tag = typed(f);
  return {
    styleState: {
      cardId: CARD_ID,
      styleId: STYLE_ID,
      frame: f,
      fps: NATIVE_FPS,
      t: (f + sub) / NATIVE_FPS,
      drawing,
      heldFrame: h,
      params,
      boil: { phase: drawing % params.boilDrawings, drawings: params.boilDrawings },
      shot: { name: shot.name, world: shot.world },
      camera: cam,
      cast: {
        skipper: skipperPose(shot, h, drawing),
        kid: kidPose(shot, h, drawing),
        kun: shot.world === 'alien' ? kunPose(f, h, drawing) : null,
      },
      vortex,
      wipe: wipeAt(f, cam),
      reply: shot.name === 'home-wide' ? replyFlight(f) : null,
      tag: tag ? { ...tag, color: WORLDS[tag.world].tag } : null,
      subs: subsAt(h),
      title: titlePop(h),
    },
  };
}
