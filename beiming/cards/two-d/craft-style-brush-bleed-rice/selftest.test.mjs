import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { BOAT_AT, BRUSH_GLYPHS, INK_TONES, LANTERN_AT, SEAL_AT, bleedWet, drawStroke, inkColorAt, makeDesk, makeStudio, makeView, scrollScene, scrollSheet } = compMod;
const { CARD_ID: ID, NATIVE_FPS, SCROLL_W, evaluate } = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { paperColor: '#ece3cf', sealColor: '#b8402c', inkLoad: 1.2, dryness: 0.8, bleed: 1.6, drawStep: 3 },
  invalidParams: { drawStep: 9 },
  frames: [12, 120, 216],
});

const stateAt = (sec, params = {}) => evaluate({}, params, Math.round(sec * NATIVE_FPS), 0).styleState;
const W = 640;
const H = 360;
const studio = makeStudio(stateAt(0).params);
const frames = new Map();
const frameAt = (sec) => {
  if (!frames.has(sec)) frames.set(sec, { st: stateAt(sec), rgba: studio.paint(stateAt(sec), W, H).slice() });
  return frames.get(sec);
};
const luma = (a, i) => 0.2126 * a[i] + 0.7152 * a[i + 1] + 0.0722 * a[i + 2];
const PAPER_LUMA = 0.2126 * 0xf1 + 0.7152 * 0xea + 0.0722 * 0xdb;
/** 画面坐标 → 这一帧的屏幕像素。 */
const toScreen = (st, x, y) => {
  const S = (st.camera.s * W) / SCROLL_W;
  return [(x - st.camera.cx) * S + W / 2, (y - st.camera.cy) * S + H / 2];
};
function regionLuma(rgba, st, [x0, y0, x1, y1]) {
  const [a, b] = toScreen(st, x0, y0), [c, d] = toScreen(st, x1, y1);
  let sum = 0, n = 0;
  for (let y = Math.round(b); y <= Math.round(d); y++) for (let x = Math.round(a); x <= Math.round(c); x++) { sum += luma(rgba, (y * W + x) * 4); n++; }
  return sum / n;
}
const isRed = (a, i) => a[i] - a[i + 1] > 60 && a[i] - a[i + 2] > 60;

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: the peng's wingbeat and the width boil hold on twos; camera, brush travel and flight run every frame`, () => {
  const a = evaluate({}, {}, 180, 0).styleState;
  const b = evaluate({}, {}, 181, 0).styleState;
  assert.equal(a.poseFrame, b.poseFrame);
  assert.equal(a.boilStep, b.boilStep);
  assert.equal(a.peng.flap, b.peng.flap, 'wings change pose at 12 fps');
  assert.notDeepEqual(a.camera, b.camera, 'the scroll tilt is smooth at 24 fps');
  assert.notEqual(a.peng.y, b.peng.y, 'the flight path is smooth at 24 fps');
  assert.notEqual(a.paint.cloud, b.paint.cloud, 'the brush travels every frame');
  const ones = evaluate({}, { drawStep: 1 }, 181, 0).styleState;
  assert.notEqual(ones.poseFrame, a.poseFrame, 'drawStep 1 animates on ones');
});

test(`${ID}: five ink tones from scorched to clear; pale ink is cool grey, full ink warm black, never pure black`, () => {
  const t = Object.values(INK_TONES);
  assert.equal(t.length, 5);
  for (let i = 1; i < t.length; i++) assert.ok(t[i] < t[i - 1], 'tones strictly decrease');
  const pale = inkColorAt(0.1), full = inkColorAt(1);
  assert.ok(pale[2] > pale[0], 'pale ink leans cool');
  assert.ok(full[0] > full[2], 'thick ink leans warm');
  let minL = 255;
  const { rgba } = frameAt(5.9);
  for (let i = 0; i < rgba.length; i += 4) minL = Math.min(minL, luma(rgba, i));
  assert.ok(minL > 10 && minL < 90, `darkest ink is deep but not pure black (${minL.toFixed(1)})`);
});

test(`${ID}: most of every frame is bare rice paper`, () => {
  for (const sec of [1.0, 2.2, 5.9, 9.5]) {
    const { rgba } = frameAt(sec);
    let bare = 0;
    for (let i = 0; i < rgba.length; i += 4) if (luma(rgba, i) > 0.8 * PAPER_LUMA) bare++;
    const share = bare / (W * H);
    assert.ok(share > 0.6, `${sec}s: ${share.toFixed(3)} of the frame is bare paper`);
  }
});

test(`${ID}: vermilion only on the boat lantern and the seal; everything else sits between paper and ink`, () => {
  const check = (sec, [cx, cy], radius) => {
    const { st, rgba } = frameAt(sec);
    const [sx, sy] = toScreen(st, cx, cy);
    let red = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        const near = Math.hypot(x - sx, y - sy) < radius;
        if (isRed(rgba, i)) {
          red++;
          assert.ok(near, `${sec}s: stray vermilion at ${x},${y}`);
        } else if (!near) { // 印和灯笼边上是朱砂与纸的过渡色，不算跑色
          assert.ok(Math.abs(rgba[i] - rgba[i + 1]) <= 24 && rgba[i] - rgba[i + 2] <= 38 && rgba[i + 2] - rgba[i] <= 12,
            `${sec}s: off-palette pixel ${rgba[i]},${rgba[i + 1]},${rgba[i + 2]} at ${x},${y}`);
        }
      }
    }
    return red;
  };
  const lantern = check(4.0, [BOAT_AT.x + LANTERN_AT.x, BOAT_AT.y + LANTERN_AT.y], 12);
  assert.ok(lantern > 2 && lantern < 80, `the lantern is one tiny vermilion accent (${lantern} px)`);
  const seal = check(9.5, [SEAL_AT.x, SEAL_AT.y], SEAL_AT.size * 0.5 * Math.SQRT2 + 3);
  assert.ok(seal > 150 && seal < 0.01 * W * H, `the seal is the only other red (${seal} px)`);
});

test(`${ID}: the seal is a vermilion block with white lines cut out, stamped only at the end`, () => {
  const box = (sec) => {
    const { st, rgba } = frameAt(sec);
    const [x0, y0] = toScreen(st, SEAL_AT.x - SEAL_AT.size * 0.36, SEAL_AT.y - SEAL_AT.size * 0.36);
    const [x1, y1] = toScreen(st, SEAL_AT.x + SEAL_AT.size * 0.36, SEAL_AT.y + SEAL_AT.size * 0.36);
    let red = 0, bare = 0, n = 0;
    for (let y = Math.round(y0); y <= Math.round(y1); y++) {
      for (let x = Math.round(x0); x <= Math.round(x1); x++) {
        const i = (y * W + x) * 4;
        n++;
        if (isRed(rgba, i)) red++;
        else if (luma(rgba, i) > 0.75 * PAPER_LUMA) bare++;
      }
    }
    return { red: red / n, bare: bare / n };
  };
  assert.equal(box(8.6).red, 0, 'no seal before it is stamped');
  const after = box(9.5);
  assert.ok(after.red > 0.4, `seal is mostly vermilion (${after.red.toFixed(2)})`);
  assert.ok(after.bare > 0.08, `white lines are knocked out of it (${after.bare.toFixed(2)})`);
});

// 单独把化鹏那一笔画在一张空纸上，量鬃毛之间露白的比例。
const CAM0 = { cx: 640, cy: 1040, s: 1 };
function wingAlone({ dryK = 1, done = 1, w = 640, h = 360 } = {}) {
  const desk = makeDesk(w, h);
  const view = makeView(desk, CAM0);
  drawStroke(desk, view, scrollScene().wing, { done, dryK, boilStep: 0 });
  return desk.dryL.slice();
}
function whiteShare(dens, envelope) {
  let inside = 0, white = 0;
  for (let i = 0; i < dens.length; i++) {
    if (envelope[i] > 0.3 * 0.86) {
      inside++;
      if (dens[i] < 0.15 * 0.86) white++;
    }
  }
  return white / inside;
}

test(`${ID}: dry brush shows flying white between bristles; a wet brush stays solid; dryness opens more gaps`, () => {
  const envelope = wingAlone({ dryK: 0.1 / 0.86 });
  const wet = whiteShare(envelope, envelope);
  const dry = whiteShare(wingAlone(), envelope);
  const drier = whiteShare(wingAlone({ dryK: 1.12 }), envelope);
  const damper = whiteShare(wingAlone({ dryK: 0.6 }), envelope);
  assert.ok(wet < 0.03, `a wet stroke is nearly solid (${wet.toFixed(3)})`);
  assert.ok(dry > 0.15 && dry < 0.85, `the transformation stroke is flying white (${dry.toFixed(3)})`);
  assert.ok(drier > dry && dry > damper, `more dryness, more paper showing (${damper.toFixed(2)} < ${dry.toFixed(2)} < ${drier.toFixed(2)})`);
});

test(`${ID}: a stroke painted halfway matches the finished stroke pixel for pixel (flying white never crawls)`, () => {
  const P = scrollScene().wing;
  const full = wingAlone();
  const half = wingAlone({ done: 0.6 });
  const k = Math.floor(0.4 * (P.n - 1));
  const yCut = (P.ys[k] - CAM0.cy) * 0.5 + H / 2 + 40; // 已画部分里离笔头足够远的一段
  let painted = 0, maxDiff = 0;
  for (let y = Math.ceil(yCut); y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (full[i] > 0.01) painted++;
      maxDiff = Math.max(maxDiff, Math.abs(full[i] - half[i]));
    }
  }
  assert.ok(painted > 1500, `the compared part is really painted (${painted} px)`);
  assert.ok(maxDiff < 1e-6, `already-painted bristles do not change (max diff ${maxDiff})`);
});

test(`${ID}: wet ink bleeds past its edge with a fibrous halo and pools darker at its rim`, () => {
  const w = 160, h = 120, R = 30;
  const run = (bleed) => {
    const desk = makeDesk(w, h);
    const view = makeView(desk, { cx: 640, cy: 700, s: SCROLL_W / w }); // 屏幕 1 像素 = 画面 1 像素
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) desk.wetL[y * w + x] = Math.hypot(x + 0.5 - 80, y + 0.5 - 60) < R ? 0.4 : 0;
    bleedWet(desk, view, scrollSheet(), bleed);
    return desk.wetL;
  };
  const out = run(1);
  const ring = (r) => {
    let s = 0, n = 0;
    for (let a = 0; a < 64; a++) {
      const x = Math.round(80 + Math.cos((a / 64) * Math.PI * 2) * r - 0.5), y = Math.round(60 + Math.sin((a / 64) * Math.PI * 2) * r - 0.5);
      s += out[y * w + x]; n++;
    }
    return s / n;
  };
  const centre = ring(0.1), rim = ring(R - 2), halo = ring(R + 2), far = ring(R + 16);
  assert.ok(Math.abs(centre - 0.4) < 0.02, `the middle keeps its tone (${centre.toFixed(3)})`);
  assert.ok(rim > centre * 1.15, `pigment pools at the drying edge (${rim.toFixed(3)} vs ${centre.toFixed(3)})`);
  assert.ok(halo > 0.02 && halo < rim, `ink feathers past the edge (${halo.toFixed(3)})`);
  assert.ok(far < 0.005, `the bleed stays local (${far.toFixed(4)})`);
  const none = run(0);
  assert.ok(Math.abs(none[80 + 60 * w] - 0.4) < 1e-6, "bleed 0 leaves the wash untouched");
  assert.equal(none[(60) * w + 80 + R + 2], 0, 'bleed 0 keeps a hard edge');
});

test(`${ID}: the rice paper is anchored to the scroll and moves with the camera`, () => {
  const st = stateAt(0.05);
  const a = makeStudio(st.params).paint(st, W, H).slice();
  const shifted = { ...st, camera: { ...st.camera, cx: st.camera.cx + 16 } }; // 16 画面像素 = 屏幕 8 像素
  const b = makeStudio(st.params).paint(shifted, W, H);
  let sum = 0, n = 0, max = 0;
  for (let y = 150; y < 330; y++) {
    for (let x = 200; x < 440; x++) {
      const ia = (y * W + x) * 4, ib = (y * W + x - 8) * 4;
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(a[ia + c] - b[ib + c]);
        sum += d; n++; if (d > max) max = d;
      }
    }
  }
  assert.ok(sum / n < 0.8 && max <= 4, `the grain moves with the paper (mean ${(sum / n).toFixed(2)}, max ${max})`);
});

test(`${ID}: the kun's ink lifts into mist after the transformation stroke, which stays on the paper`, () => {
  const before = frameAt(5.6);
  const lateSt = { ...stateAt(9.0), camera: before.st.camera };
  const late = { st: lateSt, rgba: makeStudio(lateSt.params).paint(lateSt, W, H) };
  const BACK = [460, 1120, 620, 1160];
  const WING_MID = [770, 915, 800, 935];
  assert.ok(regionLuma(before.rgba, before.st, BACK) < 0.86 * PAPER_LUMA, 'the kun is dark ink before');
  assert.ok(regionLuma(late.rgba, late.st, BACK) > 0.93 * PAPER_LUMA, 'its ink has lifted afterwards');
  assert.ok(regionLuma(before.rgba, before.st, WING_MID) > 0.93 * PAPER_LUMA, 'no wing before the stroke');
  assert.ok(regionLuma(late.rgba, late.st, WING_MID) < 0.88 * PAPER_LUMA, 'the dry stroke remains');
});

test(`${ID}: on-screen lettering is brushed from stroke skeletons in stroke order, with no font`, () => {
  assert.equal(BRUSH_GLYPHS['北'].length, 5);
  assert.equal(BRUSH_GLYPHS['冥'].length, 10);
  assert.equal(scrollScene().title.length, 15);
  assert.equal(stateAt(7.5).paint.title, 0);
  const mid = stateAt(8.15).paint.title;
  assert.ok(mid > 0.3 && mid < 0.7, 'halfway through the title at 8.15 s');
  assert.equal(stateAt(8.8).paint.title, 1);
  for (const f of ['evaluate.mjs', 'comp.mjs']) {
    const src = fs.readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    assert.equal(/fillText|strokeText|measureText|\.font\s*=|FontFace/.test(src), false, `${f} must not draw text with a font`);
  }
  const calls = [];
  const ctx2d = new Proxy({}, {
    get: (_, k) => (k === 'createImageData'
      ? (w, h) => { calls.push(k); return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
      : (...args) => { calls.push(k); return args; }),
  });
  const h = compMod.create(makeTestCtx(), {});
  h.apply(220, 0);
  h.object.renderCanvas(ctx2d, [160, 90]);
  assert.deepEqual(calls, ['createImageData', 'putImageData'], 'the scroll is written as pixels only');
  h.dispose();
});

test(`${ID}: process() turns any frame into ink on rice paper and keeps only strong reds as vermilion`, () => {
  const w = 96, h = 54;
  const src = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = x < 32 ? [255, 255, 255] : x < 64 ? [20, 30, 60] : [220, 40, 30];
      src.set([...c, 255], (y * w + x) * 4);
    }
  }
  const handle = compMod.create(makeTestCtx(), {});
  handle.apply(30, 0);
  const out = handle.object.process(src, [w, h]);
  const at = (x, y) => Array.from(out.subarray((y * w + x) * 4, (y * w + x) * 4 + 3));
  const white = at(16, 27), dark = at(48, 27), red = at(84, 27);
  assert.ok(Math.abs(white[0] - 0xf1) < 16 && Math.abs(white[2] - 0xdb) < 16, `white becomes warm paper (${white})`);
  assert.ok(dark[0] < 70 && dark[0] >= dark[2], `dark becomes warm black ink (${dark})`);
  assert.ok(red[0] - red[1] > 60 && red[0] - red[2] > 60, `strong red becomes seal vermilion (${red})`);
  handle.dispose();
});
