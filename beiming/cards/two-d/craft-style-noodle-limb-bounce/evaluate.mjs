// 来源：本文件参考 LemoLab lemo-opuscar 固定快照里 rubber-hose 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/LemoLab-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance lemo-opuscar@bebbbe1:styles/rubber-hose/demo
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// bm/noodle-limb-bounce · data side.
// 10 s harbour cartoon in the noodle-limb manner: a band tempo grid (whole frames per beat), a beat-based
// shot table, acting tracks sampled on twos (with band-stop holds), a camera sampled on ones, and the
// per-frame print wear (weave, flicker, scratches, specks, hair) that comp.process() stamps.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import {
  clamp,
  easeInCubic,
  easeInOutCubic,
  easeInOutSine,
  easeOutBack,
  easeOutCubic,
  lerp,
  TAU,
  valueNoise2d,
} from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const CARD_ID = 'two-d.craft-style-noodle-limb-bounce';
export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const TOTAL_FRAMES = NATIVE_FPS * DURATION_SEC;

export const PARAMS_SPEC = Object.freeze({
  beatFrames: { type: 'integer', unit: 'frames', range: [8, 12], default: 12, coupling: 'fps' },
  breathAmp: { type: 'number', unit: 'none', range: [0, 0.1], default: 0.06, coupling: 'none' },
  inkPx: { type: 'number', unit: 'px', range: [2, 7], default: 4, coupling: 'resolution' },
  boilPx: { type: 'number', unit: 'px', range: [0, 2], default: 0.8, coupling: 'resolution' },
  contrast: { type: 'number', unit: 'none', range: [1, 1.3], default: 1.13, coupling: 'none' },
  wear: { type: 'number', unit: 'none', range: [0, 1], default: 0.6, coupling: 'none' },
  printTone: { type: 'number', unit: 'none', range: [-1, 1], default: -0.35, coupling: 'view-transform' },
});

// Stage layout in gate pixels at 720p; camera zoom 1 centred on (480, 360) shows the whole harbour.
export const STAGE = Object.freeze({ w: 960, h: 720, skyTop: -1150, horizon: 420, waterline: 578, deck: 612, quay: 632, floor: 780 });
export const LIGHTHOUSE_AT = Object.freeze([600, 612]);
export const SKY_STAR = Object.freeze([705, -610]);
export const BUOY_AT = Object.freeze([440, 506]);
export const KUN_HOME = Object.freeze([250, 560]);
// Living props on the deck, left to right.
export const DECK_PROPS = Object.freeze([
  Object.freeze({ kind: 'bollard', x: 150 }),
  Object.freeze({ kind: 'barrel', x: 335 }),
  Object.freeze({ kind: 'lantern', x: 775 }),
  Object.freeze({ kind: 'bollard', x: 885 }),
]);
// Lighthouse anchors in its own frame: feet at the origin, up is negative y.
export const RIG = Object.freeze({ shoulderX: 56, shoulderY: -150, eyeX: 21, eyeY: -222, lampY: -343, faceY: -205, limb: 15 });

// Story cues in band beats. The ending is counted back from the last whole beat so every legal tempo still
// lands a ta-da before the iris shuts.
export const CUE = Object.freeze({
  wake: 1, irisOpen: 1.5, yawn: 2, yawnEnd: 3.25, kunUp: 3.5, kunPoint: 4, lookUp: 4.5,
  crouch: 6, coil: 6.5, snap: 7, reachEnd: 9.75, grab: 10, reel: 10.25, home: 11.25,
  stopIn: 11.5, stopOut: 12.5, lookLamp: 13, screw: 14, lightOn: 14.75, pullBack: 15.5, dance: 16, wide: 17, landed: 17.5,
});
export const SHOTS = Object.freeze([
  Object.freeze({ id: 'eye', beat: 0 }),
  Object.freeze({ id: 'harbour', beat: 2 }),
  Object.freeze({ id: 'lamp', beat: 14 }),
]);
export const IRIS_CLOSE_FRAMES = 14;

export function endCues(beatFrames) {
  const beats = Math.floor(TOTAL_FRAMES / beatFrames);
  return { beats, tada: beats - 2, title: beats - 3 };
}

/** Same map comp uses for the rig: feet translate, lean, then squash (local → world). */
export function rigToWorld(rig, lx, ly) {
  const c = Math.cos(rig.lean);
  const s = Math.sin(rig.lean);
  const x = lx * rig.sx;
  const y = ly * rig.sy;
  return [rig.x + x * c - y * s, rig.y + x * s + y * c];
}

function badArg(message) {
  return Object.assign(new Error(message), { code: 'usage.bad-argument' });
}

export function resolveParams(given) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, given);
  // a beat must land on a drawing of the twos, so it has to be an even number of frames
  if (params.beatFrames % 2 !== 0) throw badArg(`${CARD_ID}: beatFrames=${params.beatFrames} must be even`);
  return params;
}

const span = (b, b0, b1, ease = easeInOutCubic) => ease(clamp((b - b0) / (b1 - b0), 0, 1));
const mix2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const inside = (b, b0, b1) => b >= b0 && b < b1;

/** Band clock: camera beat on ones, acting beat on twos with band-stop holds. */
export function beatClock(frame, beatFrames) {
  const f = Math.max(0, Math.floor(Number.isFinite(frame) ? frame : 0));
  const ends = endCues(beatFrames);
  const twos = f - (f % 2);
  const stop0 = Math.round(CUE.stopIn * beatFrames);
  const stop1 = Math.round(CUE.stopOut * beatFrames);
  const tadaF = ends.tada * beatFrames;
  let held = twos;
  let stopped = false;
  if (twos >= stop0 && twos < stop1) { held = stop0; stopped = true; }
  else if (twos >= tadaF) { held = tadaF; stopped = true; }
  return { f, twos, held, stopped, ab: held / beatFrames, cb: f / beatFrames, boil: Math.floor(held / 2) % 3, ...ends };
}

function shotAt(f, B) {
  let index = 0;
  for (let i = 0; i < SHOTS.length; i++) if (f >= SHOTS[i].beat * B) index = i;
  const start = SHOTS[index].beat * B;
  return { id: SHOTS[index].id, index, start, local: f - start };
}

// ---------- the lighthouse (hero) ----------
function lighthouseAt(b, clock, amp) {
  const breath = Math.cos(TAU * b);
  let sy = 1 + amp * breath;
  let sx = 1 - amp * breath * 0.5;
  sy += 0.07 * Math.sin(Math.PI * span(b, CUE.yawn, CUE.yawnEnd, (x) => x));
  const crouch = span(b, CUE.crouch, CUE.crouch + 0.4, easeOutCubic) * (1 - span(b, CUE.snap, CUE.snap + 0.17, (x) => x));
  sy *= 1 - 0.2 * crouch;
  sx *= 1 + 0.12 * crouch;
  const snap = inside(b, CUE.snap, CUE.snap + 0.75) ? Math.sin(Math.PI * (b - CUE.snap) / 0.75) : 0;
  sy *= 1 + 0.12 * snap;
  sx *= 1 - 0.06 * snap;
  const dancing = b >= CUE.dance && b < clock.tada;
  const lean = dancing ? 0.08 * Math.sin(Math.PI * (b - CUE.dance)) : 0;
  const rig = { x: LIGHTHOUSE_AT[0], y: LIGHTHOUSE_AT[1], sx, sy, lean, crouch, snap };

  // face
  let eyes = 'open';
  let look = [0, 0];
  let brows = 'none';
  let mouth = 'smile';
  let lid = 0;
  let cheeks = 0;
  if (b < CUE.wake) { eyes = 'sleep'; mouth = 'sleep'; }
  else if (b < CUE.yawn) {
    lid = 1 - span(b, CUE.wake, CUE.wake + 0.17, (x) => x);
    look = b < 1.5 ? [-0.7, 0.1] : [0.7, 0.1];
    mouth = 'o';
    brows = 'up';
  } else if (b < CUE.yawnEnd) { eyes = 'squeeze'; mouth = 'yawn'; }
  else if (b < CUE.lookUp) { look = b < CUE.kunUp ? [0, 0] : [-0.8, 0.5]; mouth = b < CUE.kunUp ? 'smile' : 'o'; brows = b < CUE.kunUp ? 'none' : 'up'; }
  else if (b < CUE.crouch) { look = [0.15, -0.95]; brows = 'sad'; mouth = 'frown'; }
  else if (b < CUE.reel) { look = [0.35, -0.95]; brows = 'firm'; mouth = b < CUE.snap ? 'firm' : 'o'; }
  else if (b < CUE.stopOut) { look = [0.85, -0.55]; brows = 'up'; mouth = 'o'; }
  else if (b < CUE.lookLamp) { look = [0.85, -0.5]; mouth = 'grin'; cheeks = 1; }
  else if (b < CUE.lightOn) { look = [0.2, -0.95]; mouth = 'smile'; brows = 'up'; }
  else if (b < CUE.dance) { eyes = 'happy'; mouth = 'grin'; cheeks = 1; }
  else if (b < clock.tada) { eyes = Math.floor(b - CUE.dance) % 2 === 0 ? 'happy' : 'open'; mouth = 'grin'; cheeks = 1; look = [Math.sin(Math.PI * (b - CUE.dance)) * 0.5, 0]; }
  else { eyes = 'happy'; mouth = 'grin'; cheeks = 1; }
  for (const blinkAt of [3.25, 8.5, 13.5]) {
    if (eyes === 'open' && inside(b, blinkAt, blinkAt + 0.34)) lid = Math.max(lid, Math.sin(Math.PI * (b - blinkAt) / 0.34));
  }

  // hands: local unless the right arm is out on the stretch (then world)
  const restL = [-84, -92];
  const restR = [84, -92];
  let handL = restL;
  let handR = restR;
  let gloveL = 'open';
  let gloveR = 'open';
  let bendL = 14;
  let bendR = 14;
  let rightWorld = null;
  const yawnUp = span(b, CUE.yawn, CUE.yawn + 0.4) * (1 - span(b, CUE.yawnEnd - 0.35, CUE.yawnEnd));
  if (yawnUp > 0) {
    handL = mix2(restL, [-98, -305], yawnUp);
    handR = mix2(restR, [98, -305], yawnUp);
  }
  if (inside(b, CUE.lookUp, CUE.snap)) {
    handL = mix2(restL, [-60, -128], span(b, CUE.lookUp, CUE.lookUp + 0.3));
    gloveL = 'fist';
  }
  if (inside(b, CUE.crouch, CUE.snap)) {
    handR = mix2(restR, [74, -66], span(b, CUE.crouch, CUE.crouch + 0.4));
    gloveR = 'fist';
  }
  const holdLocal = [96, -262];
  const starGrip = [SKY_STAR[0] - 8, SKY_STAR[1] + 38];
  let reach = 0;
  if (inside(b, CUE.snap, CUE.home)) {
    const from = rigToWorld(rig, 74, -66);
    reach = easeInOutSine(clamp((b - CUE.snap) / (CUE.reachEnd - CUE.snap), 0, 1));
    rightWorld = mix2(from, starGrip, reach);
    if (b >= CUE.reel) {
      const back = easeInCubic(clamp((b - CUE.reel) / (CUE.home - CUE.reel), 0, 1));
      rightWorld = mix2(starGrip, rigToWorld(rig, ...holdLocal), back);
      reach = 1 - back;
    }
    bendR = 26 + 110 * Math.sin(Math.PI * reach);
    gloveR = b >= CUE.grab ? 'grab' : 'open';
  } else if (inside(b, CUE.home, CUE.lightOn)) {
    handR = holdLocal;
    gloveR = 'grab';
    if (b >= CUE.lookLamp) handR = mix2(holdLocal, [48, -352], span(b, CUE.lookLamp, CUE.lookLamp + 0.6));
    if (b >= CUE.screw) handR = mix2([48, -352], [22, -340], span(b, CUE.screw, CUE.screw + 0.5));
  } else if (inside(b, CUE.lightOn, CUE.dance)) {
    handR = mix2([22, -340], [112, -250], span(b, CUE.lightOn, CUE.lightOn + 0.5));
    handL = mix2(restL, [-112, -250], span(b, CUE.lightOn, CUE.lightOn + 0.5));
    gloveR = 'wave';
    gloveL = 'wave';
  } else if (b >= CUE.dance && b < clock.tada) {
    const pump = Math.cos(Math.PI * (b - CUE.dance));
    handL = [-94, -150 - 130 * Math.max(0, pump)];
    handR = [94, -150 - 130 * Math.max(0, -pump)];
    gloveL = 'wave';
    gloveR = 'wave';
  } else if (b >= clock.tada) {
    handL = [-132, -322];
    handR = [132, -322];
    gloveL = 'wave';
    gloveR = 'wave';
  }

  // legs
  let footL = [-34, 0];
  let footR = [34, 0];
  if (rig.crouch > 0) { footL = [-34 - 12 * rig.crouch, 0]; footR = [34 + 12 * rig.crouch, 0]; }
  if (b >= CUE.dance && b < clock.tada) {
    const kick = Math.sin(Math.PI * (b - CUE.dance));
    footL = [-38 - 10 * Math.max(0, kick), -20 * Math.max(0, kick)];
    footR = [38 + 10 * Math.max(0, -kick), -20 * Math.max(0, -kick)];
  }
  if (b >= clock.tada) { footL = [-54, 0]; footR = [54, 0]; }

  const lamp = b >= CUE.lightOn ? 1 : 0;
  const rays = b >= CUE.lightOn ? clamp((b - CUE.lightOn) / 0.75, 0, 1) : 0;
  const beamOn = b >= CUE.pullBack;
  const beamAngle = beamOn ? -Math.PI / 2 - 1.05 * Math.sin(Math.PI * (b - CUE.pullBack) / 2) : 0;

  return {
    ...rig,
    face: { eyes, look, brows, mouth, lid, cheeks },
    handL, handR, rightWorld, gloveL, gloveR, bendL, bendR, reach,
    footL, footR,
    lamp, rays, beamOn, beamAngle,
  };
}

// ---------- the little kun, the star, the living props ----------
function kunAt(b, clock, amp) {
  if (b < CUE.kunUp) return { visible: false };
  const breath = Math.cos(TAU * b);
  const rise = easeOutBack(clamp((b - CUE.kunUp) / 0.4, 0, 1), 1.9);
  let pos = [KUN_HOME[0], lerp(650, KUN_HOME[1], rise) + 3 * breath];
  let rot = 0;
  let pose = 'idle';
  let look = [0.6, -0.4];
  let mouth = 'smile';
  let eyes = 'open';
  let spout = 'puff';
  let s = 1 + amp * breath;
  if (b < CUE.lookUp) { mouth = 'o'; }
  else if (b < CUE.snap) { pose = 'point'; look = [0.55, -0.85]; mouth = 'frown'; spout = 'droop'; }
  else if (b < CUE.lightOn) { look = [0.4, -0.95]; mouth = 'o'; spout = 'jet'; }
  else if (b < CUE.dance) { pose = 'cheer'; eyes = 'happy'; mouth = 'grin'; spout = 'fountain'; }
  const buoyTop = BUOY_AT[1] - 78;
  if (b >= CUE.dance && b < CUE.landed) {
    const u = clamp((b - CUE.dance) / (CUE.landed - CUE.dance), 0, 1);
    pos = [lerp(KUN_HOME[0], BUOY_AT[0], u), lerp(KUN_HOME[1], buoyTop, u) - 1290 * u * (1 - u)];
    rot = TAU * easeInOutCubic(u);
    pose = 'leap';
    eyes = 'open';
    look = [0.6, -0.2];
    mouth = 'grin';
    spout = 'jet';
  } else if (b >= CUE.landed) {
    const hop = b < clock.tada ? 12 * Math.max(0, Math.cos(TAU * b)) : 0;
    pos = [BUOY_AT[0], buoyTop - hop - 4 * breath];
    pose = b < clock.tada ? 'dance' : 'tada';
    eyes = 'happy';
    mouth = 'grin';
    spout = 'fountain';
  }
  const splash = clamp((b - CUE.kunUp) / 0.6, 0, 1);
  return { visible: true, x: pos[0], y: pos[1], rot, sx: 1 - 0.5 * (s - 1), sy: s, pose, look, mouth, eyes, spout, splash: splash < 1 ? splash : 0, beat: b };
}

function starAt(b, lh) {
  const breath = Math.cos(TAU * b);
  if (b < CUE.grab) {
    return { x: SKY_STAR[0], y: SKY_STAR[1], scale: 1 + 0.07 * breath, rot: 0.12 * Math.sin(Math.PI * b), mood: b >= CUE.snap + 2.2 ? 'o' : 'sleep' };
  }
  const grip = lh.rightWorld ?? rigToWorld(lh, lh.handR[0], lh.handR[1]);
  const held = [grip[0] + 4, grip[1] - 40 * lh.sy];
  const lampWorld = rigToWorld(lh, 0, RIG.lampY);
  const into = span(b, CUE.screw, CUE.screw + 0.5);
  const pos = mix2(held, lampWorld, into);
  return {
    x: pos[0],
    y: pos[1],
    scale: lerp(1, 0.48, into) * (1 + 0.04 * breath),
    rot: TAU * 0.4 * span(b, CUE.screw + 0.2, CUE.lightOn),
    mood: b < CUE.stopOut ? 'o' : 'grin',
  };
}

function propsAt(b, clock, amp) {
  const breath = Math.cos(TAU * b);
  const dancing = b >= CUE.dance && b < clock.tada;
  const awake = b >= CUE.kunUp;
  const deck = DECK_PROPS.map(({ kind, x }, i) => ({
    kind,
    x,
    y: STAGE.deck - (dancing ? 14 * Math.max(0, breath) : 0),
    sx: 1 - amp * breath * 0.6,
    sy: 1 + amp * breath,
    eyes: !awake ? 'sleep' : b >= CUE.lightOn ? 'happy' : 'open',
    look: [x < LIGHTHOUSE_AT[0] ? 0.8 : -0.8, b >= CUE.lookUp && b < CUE.lightOn ? -0.7 : 0],
    lean: dancing ? 0.06 * Math.sin(Math.PI * (b - CUE.dance) + i) : 0,
    mouth: !awake ? 'sleep' : b >= CUE.lightOn ? 'grin' : b >= CUE.lookUp ? 'o' : 'smile',
  }));
  const buoy = {
    x: BUOY_AT[0],
    y: BUOY_AT[1] - (5 * breath * amp) / PARAMS_SPEC.breathAmp.default,
    tilt: 0.1 * Math.sin(Math.PI * b),
    sx: 1 - amp * breath * 0.5,
    sy: 1 + amp * breath,
    eyes: b >= CUE.lightOn ? 'happy' : 'open',
    look: b >= CUE.lookUp && b < CUE.lightOn ? [0.5, -0.8] : [-0.5, 0],
    mouth: b >= CUE.lightOn ? 'grin' : 'smile',
  };
  const clouds = [
    { x: 160, y: 120, r: 46 }, { x: 830, y: 70, r: 38 }, { x: 520, y: -120, r: 52 },
    { x: 860, y: -330, r: 44 }, { x: 300, y: -470, r: 40 }, { x: 640, y: -840, r: 48 },
  ].map((c) => ({ ...c, s: 1 + amp * 0.8 * breath }));
  const gulls = [[330, 230], [392, 196], [880, 250]].map(([x, y], i) => ({ x: x + 6 * Math.sin(Math.PI * b * 0.5 + i), y, flap: breath }));
  return { deck, buoy, clouds, gulls };
}

// ---------- camera on ones ----------
function cameraAt(cb, lhOnOnes) {
  if (cb < CUE.yawn) {
    return { x: 606, y: 392, zoom: lerp(3.25, 3.55, clamp(cb / 2, 0, 1)) };
  }
  if (cb < CUE.screw) {
    const settle = { x: 640, y: 402, zoom: 1.36 };
    if (cb < CUE.snap) return { x: 480, y: 360, zoom: 1 };
    const hand = lhOnOnes.rightWorld;
    if (cb < CUE.reel) {
      const k = easeInOutSine(clamp((cb - CUE.snap) / (CUE.reachEnd - CUE.snap), 0, 1));
      return { x: lerp(480, 650, k), y: Math.min(360, hand[1] + 150), zoom: 1 };
    }
    if (cb < CUE.home && hand) {
      const z = lerp(1, settle.zoom, easeInOutSine(clamp((cb - 10.6) / 0.65, 0, 1)));
      return { x: lerp(650, settle.x, easeInOutSine(clamp((cb - CUE.reel) / 1, 0, 1))), y: Math.min(settle.y, hand[1] + 150 / z), zoom: z };
    }
    return settle;
  }
  const close = { x: 600, y: 300, zoom: lerp(2.15, 2.3, clamp((cb - CUE.screw) / 1.5, 0, 1)) };
  const wide = { x: 520, y: 420, zoom: 1.05 };
  const k = easeInOutCubic(clamp((cb - CUE.pullBack) / (CUE.wide - CUE.pullBack), 0, 1));
  return { x: lerp(close.x, wide.x, k), y: lerp(close.y, wide.y, k), zoom: lerp(close.zoom, wide.zoom, k) };
}

// ---------- print wear on ones ----------
function printWearAt(f, shot, wear) {
  const t = f / NATIVE_FPS;
  const w = 0.4 + wear;
  const jumpy = hash1d(f, 406) > 0.986;
  const cutJump = shot.index > 0 && shot.local < 2 ? (shot.local === 0 ? 2.6 : 1.3) : 0;
  const weaveX = (valueNoise2d(t * 1.25, 1.5, 404) - 0.5) * 1.6 * w + (jumpy ? (hash1d(f, 407) - 0.5) * 4 : 0);
  const weaveY = (valueNoise2d(t * 1.05, 7.5, 405) - 0.5) * 1.8 * w + (jumpy ? (hash1d(f, 408) - 0.5) * 6 : 0) + cutJump;
  const flicker = 1 + wear * ((hash1d(f, 409) - 0.5) * 0.09 + (valueNoise2d(t * 3, 2.5, 410) - 0.5) * 0.05);
  const scratches = [];
  const seg = Math.floor(f / 10);
  for (let i = 0; i < 3; i++) {
    const k = seg * 3 + i;
    if (hash1d(k, 421) > 0.18 + 0.42 * wear) continue;
    scratches.push({
      x: hash1d(k, 422) + 0.006 * Math.sin(f * 0.7 + i * 2.1),
      y0: hash1d(k, 423) * 0.45,
      y1: 0.55 + hash1d(k, 424) * 0.45,
      light: hash1d(k, 425) > 0.45,
      px: 0.7 + hash1d(k, 426) * 1.1,
    });
  }
  const specks = [];
  const count = Math.round((3 + hash1d(f, 431) * 5) * wear / 0.6);
  for (let i = 0; i < count; i++) {
    specks.push({
      x: hash1d(f * 16 + i, 432),
      y: hash1d(f * 16 + i, 433),
      px: 0.7 + hash1d(f * 16 + i, 434) * 2,
      stretch: 1 + hash1d(f * 16 + i, 435) * 1.4,
      dark: hash1d(f * 16 + i, 436) > 0.35,
    });
  }
  const hairSeg = Math.floor(f / 18);
  const hair = hash1d(hairSeg, 441) > 1 - 0.28 * wear
    ? { x: 0.1 + hash1d(hairSeg, 442) * 0.8, y: 0.1 + hash1d(hairSeg, 443) * 0.8, seed: hairSeg }
    : null;
  return { weaveX, weaveY, flicker, scratches, specks, hair };
}

function irisAt(f, cb) {
  if (cb < CUE.irisOpen) return { r: 1.3 * easeOutCubic(cb / CUE.irisOpen), x: 621, y: 390 };
  const startClose = TOTAL_FRAMES - IRIS_CLOSE_FRAMES;
  if (f >= startClose) {
    const k = clamp((f - startClose) / (IRIS_CLOSE_FRAMES - 1), 0, 1);
    return { r: 1.3 * (1 - easeInCubic(k)), x: 600, y: 400 };
  }
  return null;
}

export function evaluate(ctx = {}, givenParams = {}, frame = 0, dt = 0) {
  void ctx;
  void dt;
  const params = resolveParams(givenParams);
  const B = params.beatFrames;
  const clock = beatClock(frame, B);
  const b = clock.ab;
  const joy = 1 + 2 * span(b, CUE.pullBack, CUE.dance, (x) => x);
  const amp = params.breathAmp * joy;
  const breath = Math.cos(TAU * b);
  const lighthouse = lighthouseAt(b, clock, amp);
  const cam = cameraAt(clock.cb, clock.cb >= CUE.snap && clock.cb < CUE.home ? lighthouseAt(clock.cb, clock, amp) : lighthouse);
  const shot = shotAt(clock.f, B);
  return {
    styleState: {
      cardId: CARD_ID,
      frame: clock.f,
      fps: NATIVE_FPS,
      t: clock.f / NATIVE_FPS,
      beatFrames: B,
      beat: clock.cb,
      actBeat: b,
      stopped: clock.stopped,
      boil: clock.boil,
      breath,
      joy,
      bgSquash: b >= CUE.dance ? 0.025 * breath * (params.breathAmp / PARAMS_SPEC.breathAmp.default) : 0,
      shot,
      camera: cam,
      iris: irisAt(clock.f, clock.cb),
      title: clock.f >= clock.title * B ? { beat: b - clock.title } : null,
      lighthouse,
      kun: kunAt(b, clock, amp),
      star: starAt(b, lighthouse),
      props: propsAt(b, clock, amp),
      print: printWearAt(clock.f, shot, params.wear),
      cues: { tada: clock.tada, title: clock.title },
      params,
    },
  };
}
