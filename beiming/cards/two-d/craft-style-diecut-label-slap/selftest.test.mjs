import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  ARROWS, DROP_FRAMES, FILM_FRAMES, FPS, GLINT, HEAD_FRAMES, INK_FRAMES, MAT, PIECES, SETTLE_SECONDS,
  SHEEN_FRAMES, TICK, VIEW, evaluate,
} = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const defaults = Object.fromEntries(Object.entries(evalMod.PARAMS_SPEC).map(([k, p]) => [k, p.default]));

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { borderPx: 28, liftPx: 70, slapScale: 1.6, glossStrength: 1, matColor: '#3A3F46' },
  invalidParams: { slapScale: 0.5 },
  frames: [12, 150, 260],
});

/** A Canvas2D stand-in that logs every call with the font in force; gradients are inert stubs. */
function recorder() {
  const log = [];
  const state = { font: '10px sans-serif', lineWidth: 1, fillStyle: '#000000', strokeStyle: '#000000' };
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy({}, {
    get(_, key) {
      if (key in state) return state[key];
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return gradient;
      if (key === 'measureText') return (txt) => ({ width: String(txt).length * 10 });
      return (...args) => { log.push({ op: key, args, font: state.font }); };
    },
    set(_, key, v) { state[key] = v; return true; },
  });
  return { ctx, log };
}

test(`${ID}: PARAMS_SPEC equals card.json; 30 fps, 300 frames, 1280x720 renders`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(FPS, 30);
  assert.equal(FILM_FRAMES, 300);
  assert.equal(VIEW.w / VIEW.h, 1280 / 720);
});

test(`${ID}: every on-screen glyph comes from a repo font subset, one family per font string, no fallback`, () => {
  const seen = new Set();
  for (let f = 0; f < FILM_FRAMES; f += 6) {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(f, 0);
    h.object.renderCanvas(ctx, [1280, 720]);
    for (const call of log.filter((c) => c.op === 'fillText' || c.op === 'strokeText')) {
      const m = /^\d+ \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one quoted family and nothing else`);
      const subset = compMod.FONT_SUBSETS[m[1]];
      assert.ok(subset, `family ${m[1]} is not one of the repo font subsets`);
      for (const ch of String(call.args[0])) {
        assert.ok(subset.includes(ch), `"${ch}" is not in the ${m[1]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '远洋导航吴淞口北冥识别中未能距4500km') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
});

test(`${ID}: labels land one by one on the cue grid, and drawing order is placement order`, () => {
  for (let i = 0; i < PIECES.length; i++) {
    const p = PIECES[i];
    assert.ok(Number.isInteger(p.at) && p.at % TICK === 0, `${p.id} lands off the ${TICK}-frame grid`);
    assert.ok(p.at >= 0 && p.at + DROP_FRAMES < FILM_FRAMES, `${p.id} must land inside the film`);
    if (i) assert.ok(p.at >= PIECES[i - 1].at, `${p.id} is drawn before an earlier label`);
    assert.ok(p.x - p.w / 2 > 0 && p.x + p.w / 2 < MAT.w && p.y - p.h / 2 > 0 && p.y + p.h / 2 < MAT.h, `${p.id} hangs off the mat`);
  }
  assert.equal(new Set(PIECES.map((p) => p.id)).size, PIECES.length);
});

test(`${ID}: a slap falls under gravity, touches down on frame 6, then presses in and settles within 0.35 s`, () => {
  for (const [i, p] of PIECES.entries()) {
    assert.equal(S(p.at - 1).pieces[i]?.on ?? false, p.at === 0, `${p.id} visible before its cue`);
    const first = S(p.at).pieces[i];
    assert.equal(first.lift, 1, 'released from full height');
    const heft = p.hero ? 1.15 : 1;
    assert.ok(Math.abs(first.scale - (1 + (defaults.slapScale - 1) * heft)) < 1e-9, 'starts enlarged by slapScale');
    let prevDrop = 0;
    for (let a = 1; a <= DROP_FRAMES; a++) {
      const drop = S(p.at + a - 1).pieces[i].lift - S(p.at + a).pieces[i].lift;
      assert.ok(drop > prevDrop, `${p.id}: fall must accelerate (age ${a})`);
      prevDrop = drop;
    }
    const down = S(p.at + DROP_FRAMES).pieces[i];
    assert.equal(down.lift, 0);
    assert.equal(down.spin, 0, 'the twist is fully unwound on touchdown');
    assert.ok(down.scale < 0.96, 'pressed into the mat on touchdown');
    const settled = S(p.at + DROP_FRAMES + Math.ceil(SETTLE_SECONDS * FPS)).pieces[i];
    assert.equal(settled.scale, 1, `${p.id} still wobbling after ${SETTLE_SECONDS} s`);
  }
  const series = Array.from({ length: 11 }, (_, d) => evalMod.settleAt(d / FPS));
  assert.ok(series.some((v) => v < 0), 'the press-in swings past rest');
});

test(`${ID}: the shadow tightens as a label comes down, and lies further out for a higher lift setting`, () => {
  let prev = Infinity;
  for (let lift = 1; lift >= 0; lift -= 0.125) {
    const [x, y] = compMod.shadowOffset(lift, defaults.liftPx);
    assert.ok(Math.hypot(x, y) < prev, 'offset must shrink as the label drops');
    assert.ok(x > 0 && y > x, 'light from the upper left throws the shadow down-right');
    prev = Math.hypot(x, y);
  }
  assert.ok(compMod.shadowOffset(1, 70)[1] > compMod.shadowOffset(1, 20)[1]);
});

test(`${ID}: each fresh label gets one gloss sweep, then none until the closing glint runs left to right`, () => {
  for (const [i, p] of PIECES.entries()) {
    const sweep = Array.from({ length: SHEEN_FRAMES }, (_, a) => S(p.at + a).pieces[i].sheen);
    for (let a = 1; a < sweep.length; a++) assert.ok(sweep[a] > sweep[a - 1], `${p.id} gloss must travel one way`);
    assert.ok(sweep[0] < 0 && sweep[SHEEN_FRAMES - 1] > 1, 'the sweep crosses the whole label');
    for (let f = p.at + SHEEN_FRAMES; f < GLINT.start; f++) assert.equal(S(f).pieces[i].sheen, null, `${p.id} gloss at rest frame ${f}`);
  }
  const firstLit = (i) => {
    const from = Math.max(GLINT.start, PIECES[i].at + SHEEN_FRAMES);
    for (let f = from; f < FILM_FRAMES; f++) if (S(f).pieces[i].sheen !== null) return f;
    return Infinity;
  };
  const order = PIECES.map((p, i) => [p.x, firstLit(i)]).sort((a, b) => a[0] - b[0]);
  for (let k = 1; k < order.length; k++) assert.ok(order[k][1] >= order[k - 1][1], 'closing glint goes left to right');
  assert.ok(order.every(([, f]) => f < FILM_FRAMES), 'every label catches the closing glint');
});

test(`${ID}: each marker arrow is drawn and flicked before the next stop is slapped down`, () => {
  ARROWS.forEach((a, i) => {
    assert.equal(S(a.start).arrows[i].draw, 0);
    for (let f = a.start + 1; f <= a.start + INK_FRAMES; f++) assert.ok(S(f).arrows[i].draw > S(f - 1).arrows[i].draw);
    assert.equal(S(a.start + INK_FRAMES - 1).arrows[i].head, 0, 'no head before the shaft is done');
    assert.equal(S(a.start + INK_FRAMES + HEAD_FRAMES).arrows[i].head, 1);
    const next = i < 3 ? PIECES.find((p) => p.id === `step-${i + 2}`) : evalMod.KUN;
    assert.ok(a.start + INK_FRAMES + HEAD_FRAMES <= next.at, `${a.id} must finish before ${next.id} lands`);
  });
  for (let i = 0; i < 3; i++) {
    const tag = PIECES.find((p) => p.id === `km-${i + 1}`);
    assert.equal(tag.at, ARROWS[i].start + INK_FRAMES, 'the distance tag lands as the shaft completes');
  }
});

test(`${ID}: the camera never shows past the mat edge and the last frame shows every label whole`, () => {
  for (let f = 0; f < FILM_FRAMES; f++) {
    const { camera: c, thump } = S(f);
    const hw = VIEW.w / 2 / c.z;
    const hh = VIEW.h / 2 / c.z;
    const x = c.x - thump.x / c.z;
    const y = c.y - thump.y / c.z;
    assert.ok(x - hw >= -1e-6 && x + hw <= MAT.w + 1e-6 && y - hh >= -1e-6 && y + hh <= MAT.h + 1e-6, `frame ${f} sees past the mat`);
  }
  const end = S(FILM_FRAMES - 1).camera;
  const hw = VIEW.w / 2 / end.z;
  const hh = VIEW.h / 2 / end.z;
  for (const p of PIECES) {
    const [c, s] = [Math.abs(Math.cos(p.tilt)), Math.abs(Math.sin(p.tilt))];
    const ex = c * p.w / 2 + s * p.h / 2 + defaults.borderPx + 4;
    const ey = s * p.w / 2 + c * p.h / 2 + defaults.borderPx + 4;
    assert.ok(p.x - ex > end.x - hw && p.x + ex < end.x + hw && p.y - ey > end.y - hh && p.y + ey < end.y + hh, `${p.id} cut off at the end`);
  }
  const k = evalMod.CAMERA_KEYS;
  const mid = evalMod.cameraAt((k[6][0] + k[7][0]) / 2).z;
  assert.ok(Math.abs(mid - Math.sqrt(k[6][3] * k[7][3])) < 1e-9, 'zoom moves on a log scale');
  const touch = evalMod.KUN.at + DROP_FRAMES;
  assert.equal(S(touch - 1).thump.x, 0, 'no jolt before the kun touches down');
  assert.ok(Math.max(...[0, 1, 2, 3].map((d) => Math.abs(S(touch + d).thump.x))) > 5, 'the kun lands with a jolt');
  assert.equal(S(evalMod.KUN.at + DROP_FRAMES + 16).thump.x, 0, 'the jolt is gone within half a second');
});

test(`${ID}: renderCanvas is a pure function of the state it is given`, () => {
  const draw = (applyFirst, f) => {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(applyFirst, 0);
    h.object.renderCanvas(ctx, [1280, 720], S(f));
    return JSON.stringify(log);
  };
  for (const f of [40, 170, 290]) assert.equal(draw(0, f), draw(299, f), `frame ${f} depends on what was applied before`);
});

test(`${ID}: process() lays the frame on the mat as a white-bordered label with a down-right shadow`, () => {
  const [w, h] = [640, 360];
  const img = makeTestPatternRgba(w, h);
  const run = (params) => {
    const hd = compMod.create(makeTestCtx(), params);
    hd.apply(150, 0);
    return hd.object.process(img, [w, h]);
  };
  const out = run({});
  const px = (buf, x, y) => [...buf.slice((y * w + x) * 4, (y * w + x) * 4 + 3)];
  assert.deepEqual(px(out, 1, 1), parseHexColor(defaults.matColor), 'outside the label is bare mat');
  // label geometry used by process(): centre (w/2, 0.49h), outer half height 0.39h; samples avoid grid lines
  const [cy, hy] = [h * 0.49, h * 0.39];
  for (const c of px(out, w / 2, Math.round(cy - hy) + 3)) assert.ok(c >= 230, 'just inside the top edge is the white die-cut margin');
  assert.deepEqual(px(out, w / 2, Math.round(cy)), px(img, w / 2, h / 2), 'the middle of the label is the middle of the input');
  const lum = (c) => c[0] + c[1] + c[2];
  const below = lum(px(out, w / 2 + 3, Math.ceil(cy + hy) + 2));
  const above = lum(px(out, w / 2 + 3, Math.floor(cy - hy) - 3));
  assert.ok(below < above * 0.8, 'the shadow falls below-right, not above-left');
  const countWhite = (buf) => {
    let n = 0;
    for (let i = 0; i < buf.length; i += 4) if (buf[i] > 245 && buf[i + 1] > 245 && buf[i + 2] > 240) n++;
    return n;
  };
  assert.ok(countWhite(run({ borderPx: 36 })) > countWhite(run({ borderPx: 6 })) * 2, 'borderPx widens the white margin');
});
