import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CUE, SHOTS, TOTAL_FRAMES, NATIVE_FPS, PARAMS_SPEC, evaluate, rigToWorld, RIG } = evalMod;
const ID = evalMod.CARD_ID;
const B = PARAMS_SPEC.beatFrames.default;
const stateAt = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const acting = (s) => ({ lighthouse: s.lighthouse, kun: s.kun, star: s.star, props: s.props, boil: s.boil, breath: s.breath });

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { beatFrames: 10, breathAmp: 0.09, contrast: 1.25, wear: 0.95, printTone: 0.5 },
  invalidParams: { beatFrames: 9 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(PARAMS_SPEC, card.params);
});

test(`${ID}: every beat is an even whole number of frames and every cut lands on a beat`, () => {
  for (const bf of [8, 10, 12]) {
    assert.equal(bf % 2, 0);
    for (const shot of SHOTS) assert.ok(Number.isInteger(shot.beat * bf), `${shot.id} must start on a whole frame at ${bf} frames per beat`);
  }
  assert.throws(() => evaluate(makeTestCtx(), { beatFrames: 11 }, 0, 0), /even/);
  assert.throws(() => compMod.create(makeTestCtx(), { beatFrames: 11 }), /even/);
  let cuts = 0;
  for (let f = 1; f < TOTAL_FRAMES; f++) {
    if (stateAt(f).shot.id !== stateAt(f - 1).shot.id) {
      cuts++;
      assert.equal(f % B, 0, `cut at frame ${f} is off the beat`);
      assert.ok(stateAt(f).print.weaveY > stateAt(f - 1).print.weaveY - 0.5, 'the print jumps on a cut');
    }
  }
  assert.equal(cuts, SHOTS.length - 1);
});

test(`${ID}: characters on twos, camera on ones`, () => {
  let cameraMovedWithinPair = false;
  for (let f = 0; f + 1 < TOTAL_FRAMES; f += 2) {
    const a = stateAt(f);
    const b = stateAt(f + 1);
    assert.deepEqual(acting(b), acting(a), `drawing must hold across frames ${f}/${f + 1}`);
    if (a.camera.y !== b.camera.y || a.camera.zoom !== b.camera.zoom) cameraMovedWithinPair = true;
  }
  assert.ok(cameraMovedWithinPair, 'camera moves must be sampled on ones');
});

test(`${ID}: the world breathes in phase: stretch on the beat, squash on the off-beat`, () => {
  for (const beat of [2, 3, 4, 5]) {
    const on = stateAt(beat * B);
    const off = stateAt(beat * B + B / 2);
    assert.ok(Math.abs(on.breath - 1) < 1e-9 && Math.abs(off.breath + 1) < 1e-9);
    assert.ok(on.lighthouse.sy > off.lighthouse.sy, 'hero stretches on the beat');
    for (let i = 0; i < on.props.deck.length; i++) assert.ok(on.props.deck[i].sy > off.props.deck[i].sy, 'props stretch with the hero');
    assert.ok(on.props.buoy.sy > off.props.buoy.sy);
  }
  const calm = stateAt(4 * B);
  const peak = stateAt(17 * B);
  assert.ok(peak.lighthouse.sy - 1 > 2.5 * (calm.lighthouse.sy - 1), 'the peak of joy roughly triples the breath');
  assert.notEqual(peak.bgSquash, 0, 'at the peak the painted world squashes too');
  assert.equal(calm.bgSquash, 0);
});

test(`${ID}: a band stop freezes everything, the ta-da holds into the iris`, () => {
  const s0 = Math.round(CUE.stopIn * B);
  const s1 = Math.round(CUE.stopOut * B);
  const frozen = acting(stateAt(s0));
  for (let f = s0; f < s1; f++) {
    assert.deepEqual(acting(stateAt(f)), frozen, `band stop must hold at frame ${f}`);
    assert.equal(stateAt(f).stopped, true);
  }
  assert.notDeepEqual(acting(stateAt(s1)), frozen, 'acting resumes with the band');
  const { tada } = evalMod.endCues(B);
  const pose = acting(stateAt(tada * B));
  for (let f = tada * B; f < TOTAL_FRAMES; f++) assert.deepEqual(acting(stateAt(f)), pose, `ta-da must hold at ${f}`);
  const poster = stateAt(Math.round(9.1 * NATIVE_FPS));
  assert.ok(poster.title && poster.iris === null, 'poster frame shows the title card with the iris still open');
  assert.equal(poster.lighthouse.gloveL, 'wave');
  assert.ok(stateAt(TOTAL_FRAMES - 1).iris.r < 0.05, 'the film ends on an iris closing');
  assert.ok(stateAt(0).iris.r < 0.05 && stateAt(Math.round(CUE.irisOpen * B)).iris === null, 'it opens on an iris');
});

test(`${ID}: the noodle arm reaches the sky in one unbroken shot and keeps its width`, () => {
  const rest = stateAt(4 * B).lighthouse;
  const restLen = Math.hypot(rest.handR[0] - RIG.shoulderX, rest.handR[1] - RIG.shoulderY);
  const top = stateAt(Math.round(CUE.grab * B)).lighthouse;
  const shoulder = rigToWorld(top, RIG.shoulderX, RIG.shoulderY);
  const reachLen = Math.hypot(top.rightWorld[0] - shoulder[0], top.rightWorld[1] - shoulder[1]);
  assert.ok(reachLen > 8 * restLen, `stretch ${reachLen.toFixed(0)} vs rest ${restLen.toFixed(0)}`);
  for (let f = Math.round(CUE.snap * B); f < Math.round(CUE.home * B); f++) assert.equal(stateAt(f).shot.id, 'harbour');
  const widths = (f) => {
    const log = [];
    renderFrames([f], log);
    return log.filter(([kind]) => kind === 'stroke').map(([, w]) => w);
  };
  // the arm tube is stroked at limb width × camera zoom; the zoom is 1 during the reach
  assert.ok(widths(Math.round(9 * B)).some((w) => Math.abs(w - RIG.limb) < 1.2), 'reach arm keeps the limb width');
});

test(`${ID}: ink stays the same width on screen whatever the shot size`, () => {
  const ink = PARAMS_SPEC.inkPx.default;
  for (const f of [Math.round(0.8 * NATIVE_FPS), Math.round(2.2 * NATIVE_FPS), Math.round(7.6 * NATIVE_FPS)]) {
    const log = [];
    renderFrames([f], log);
    const count = log.filter(([kind, w]) => kind === 'stroke' && Math.abs(w - ink) < 1e-9).length;
    assert.ok(count > 10, `frame ${f} (zoom ${stateAt(f).camera.zoom.toFixed(2)}) should ink at ${ink}px`);
  }
});

test(`${ID}: one grey ramp — characters own white and ink, the painting stays in the middle`, () => {
  const { GREYS, BACKDROP_KEYS } = compMod;
  for (const k of BACKDROP_KEYS) assert.ok(GREYS[k] >= GREYS.ink + 50 && GREYS[k] <= GREYS.white - 60, `${k}=${GREYS[k]}`);
  const W = 128;
  const H = 72;
  const img = makeTestPatternRgba(W, H);
  const handle = compMod.create(makeTestCtx(), {});
  handle.apply(30, 0);
  const out = handle.object.process(img, [W, H]);
  const gate = compMod.gateBox(W, H);
  let maxCast = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const j = (y * W + x) * 4;
      if (x < gate.x - 1 || x > gate.x + gate.w) assert.deepEqual([...out.slice(j, j + 4)], [0, 0, 0, 255], `outside the gate must be black at ${x},${y}`);
      maxCast = Math.max(maxCast, Math.abs(out[j] - out[j + 2]));
    }
  }
  assert.ok(maxCast <= 8, `print must be near-neutral grey (max r-b ${maxCast})`);
});

// A recording 2D context: no pixels; logs fonts/strings for text and line widths for strokes.
function recordingContext(log) {
  const state = { font: '', lineWidth: 1 };
  const gradient = () => ({ addColorStop() {} });
  const target = {
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    fillText: (s) => log.push(['text', state.font, s]),
    strokeText: (s) => log.push(['text', state.font, s]),
    stroke: () => log.push(['stroke', state.lineWidth]),
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (k in state) return state[k];
      return () => {};
    },
    set(_t, k, v) {
      state[k] = v;
      return true;
    },
  });
}

function renderFrames(frames, log) {
  const ctx2d = recordingContext(log);
  const handle = compMod.create(makeTestCtx(), {});
  for (const f of frames) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [1280, 720], stateAt(f));
  }
  handle.dispose();
}

test(`${ID}: every drawn glyph is in the repo font subsets, with no fallback family`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2' };
  const cover = {};
  for (const [family, file] of Object.entries(files)) {
    cover[family] = new Set(fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  }
  const log = [];
  const frames = [];
  for (let f = 0; f < TOTAL_FRAMES; f += 3) frames.push(f);
  renderFrames(frames, log);
  const families = new Set();
  for (const [kind, fontStr, s] of log) {
    if (kind !== 'text') continue;
    const m = /^(\d+) (\d+)px "([^"]+)"$/.exec(fontStr);
    assert.ok(m, `font must name exactly one repo family with no fallback: ${fontStr}`);
    assert.ok(cover[m[3]], `unknown family ${m[3]}`);
    families.add(m[3]);
    for (const ch of s) assert.ok(cover[m[3]].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${m[3]} subset`);
  }
  assert.deepEqual([...families].sort(), ['MaShanZheng', 'NotoSansSC']);
});
