import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  CUES, FONT_SUBSETS, GAMES, NATIVE_FPS, ROUNDS, SCREEN_ZOOM, SHRINK_FRAMES, STAGES, TOTAL_FRAMES,
  commandAt, evaluate, gameFrame, gameLength, roundAt, roundById, shotAt, timerAt,
} = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { outlinePx: 10, shadowPx: 4, waxGain: 1.6, pixelScale: 16, groundColor: '#3A1F5C', floatColor: '#FF9900' },
  invalidParams: { waxGain: 5 },
  frames: [19, 96, 182],
});

/** A Canvas2D stand-in that records text calls together with the font in force. */
function recorder() {
  const log = [];
  const state = { font: '10px x', lineWidth: 1, fillStyle: '#000', strokeStyle: '#000' };
  const ctx = new Proxy({}, {
    get(_, key) {
      if (key in state) return state[key];
      if (key === 'measureText') return (txt) => ({ width: String(txt).length * 10 });
      return (...args) => { log.push({ op: key, args, font: state.font }); };
    },
    set(_, key, v) { state[key] = v; return true; },
  });
  return { ctx, log };
}

test(`${ID}: PARAMS_SPEC equals card.json; 24 fps, 10 s`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 24);
  assert.equal(TOTAL_FRAMES, 240);
});

test(`${ID}: the speed ladder — tempo, game length, dwell, command hold and character step all step up together`, () => {
  for (const r of ROUNDS) assert.equal(r.beat, (NATIVE_FPS * 60) / r.bpm, `${r.id}: beat must be a whole number of frames`);
  for (let i = 1; i < ROUNDS.length; i++) {
    assert.ok(ROUNDS[i].bpm > ROUNDS[i - 1].bpm, 'tempo rises');
    assert.ok(ROUNDS[i].step < ROUNDS[i - 1].step, 'characters step on fewer frames (8 -> 12 -> 24 fps)');
  }
  const [calm, rush] = [roundById('calm'), roundById('rush')];
  assert.ok(rush.hold < calm.hold, 'command word holds shorter');
  const secs = (g) => gameLength(g) / NATIVE_FPS;
  const calmGames = GAMES.filter((g) => g.round === 'calm');
  const rushGames = GAMES.filter((g) => g.round === 'rush');
  assert.ok(Math.min(...calmGames.map(secs)) > Math.max(...rushGames.map(secs)), 'games get shorter');
  const dwell = (s) => s.to - s.from;
  // stage time between games, measured from shrink start to push start
  assert.ok((STAGES[1].to - CUES.speedUp) / NATIVE_FPS < dwell(STAGES[0]) / NATIVE_FPS, 'stage dwell gets shorter');
});

test(`${ID}: everything sits on its round's grid; shots tile the whole film with no gap`, () => {
  for (const g of GAMES) {
    const r = roundById(g.round);
    assert.equal((g.from - r.from) % r.beat, 0, `${g.id} starts on a beat`);
    assert.equal(g.action % r.beat, 0, `${g.id}'s first action lands on a beat`);
  }
  for (const s of STAGES) {
    const r = roundAt(s.bell);
    assert.equal((s.bell - r.from) % (r.beat / 2), 0, `${s.id}: the bell rings on an eighth`);
  }
  const r = roundAt(CUES.lifeLost);
  assert.equal((CUES.lifeLost - r.from) % r.beat, 0, 'the life cracks on a beat');
  const spans = [...GAMES.map((g) => [g.from, g.from + gameLength(g)]), ...STAGES.map((s) => [s.from, s.to])].sort((a, b) => a[0] - b[0]);
  assert.equal(spans[0][0], 0);
  for (let i = 1; i < spans.length; i++) assert.equal(spans[i][0], spans[i - 1][1], 'no gap and no overlap between shots');
  assert.equal(spans[spans.length - 1][1], TOTAL_FRAMES);
});

test(`${ID}: the float timer is on the beat — the spark reaches float k exactly on beat k`, () => {
  for (const g of GAMES) {
    const beat = roundById(g.round).beat;
    for (let k = 1; k < g.beats; k++) {
      const t = timerAt(g, k * beat);
      assert.equal(t.p * t.floats, k, `${g.id} beat ${k}`);
    }
    assert.ok(timerAt(g, k0(g)).p < 1);
  }
  function k0(g) { return gameLength(g) - 1; }
});

test(`${ID}: the command word slams in over 3 frames and is a corner tag before the first action`, () => {
  for (const g of GAMES) {
    const [a, b, c] = [0, 1, 2].map((f) => commandAt(g, f).scale);
    assert.ok(a > 1.5 && b < 1 && c === 1, `${g.id}: overshoot, undershoot, settle (${a}, ${b}, ${c})`);
    assert.equal(commandAt(g, 3).tag, 0, 'holds before tagging');
    assert.equal(commandAt(g, g.action).tag, 1, `${g.id}: tagged before the action at local frame ${g.action}`);
    assert.equal(S(g.from).mode, 'game', 'a game opens straight on its command (no blank lead-in)');
  }
  assert.equal(new Set(GAMES.map((g) => g.word)).size, GAMES.length, 'one command per game');
});

test(`${ID}: every game is a different medium; the hero keeps the hat and the red float in the pixel game`, () => {
  const media = GAMES.map((g) => g.medium);
  assert.deepEqual([...media].sort(), ['ink', 'pixel', 'wax']);
  for (let i = 1; i < media.length; i++) assert.notEqual(media[i], media[i - 1]);
  assert.ok(GAMES.some((g) => g.result === 'lose') && GAMES.some((g) => g.result === 'win'));
  const P = Object.fromEntries(Object.entries(evalMod.PARAMS_SPEC).map(([k, p]) => [k, p.default]));
  const steer = GAMES.find((g) => g.medium === 'pixel');
  for (let lf = 0; lf < gameLength(steer); lf += 4) {
    const { idx } = compMod.paintPixelGame(gameFrame(steer.id, lf), 160, 90, P);
    assert.ok(idx.includes(compMod.PX.hat) && idx.includes(compMod.PX.float), `pixel frame ${lf} keeps hat and float`);
  }
  const lifted = compMod.paintPixelGame(gameFrame(steer.id, 24), 160, 90, P).idx;
  assert.ok(lifted.includes(compMod.PX.kun), 'the 鲲 from the failed haul surfaces in the pixel game');
});

test(`${ID}: one life is lost, only after the failed game, and the stamps match each result`, () => {
  const lose = GAMES.find((g) => g.result === 'lose');
  assert.ok(CUES.lifeLost >= lose.from + gameLength(lose));
  assert.equal(S(CUES.lifeLost - 1).lives.lost, 0);
  assert.equal(S(CUES.lifeLost).lives.lost, 1);
  assert.equal(S(TOTAL_FRAMES - 1).lives.lost, 1);
  for (const s of STAGES) {
    const st = S(s.from + SHRINK_FRAMES + 2).stage;
    assert.equal(st.stamp.result, GAMES.find((g) => g.id === s.back).result);
  }
});

test(`${ID}: push and shrink go through the screen — no blank frame, last push frame fills the frame exactly`, () => {
  assert.equal(compMod.SCREEN_RECT[2] * SCREEN_ZOOM, compMod.DESIGN_W);
  assert.equal(compMod.SCREEN_RECT[3] * SCREEN_ZOOM, compMod.DESIGN_H);
  for (const s of STAGES) {
    let prev = Infinity;
    for (let f = s.from; f < s.from + SHRINK_FRAMES; f++) {
      const z = S(f).stage.zoom;
      assert.ok(z < prev && z >= 1, `${s.id}: shrink is monotonic (frame ${f})`);
      prev = z;
    }
    if (s.next) assert.equal(S(s.to - 1).stage.zoom, SCREEN_ZOOM, `${s.id}: push ends at full screen`);
    for (let f = s.from; f < s.to; f++) assert.ok(S(f).screen?.id, `frame ${f} shows a game in the screen`);
  }
  for (let f = 0; f < TOTAL_FRAMES; f++) assert.ok(shotAt(f).kind === 'game' || S(f).stage.zoom >= 1);
});

test(`${ID}: every typeset glyph is in a repo font subset, one family per font string; banner letters are code strokes`, () => {
  const seen = new Set();
  const families = new Set();
  for (let f = 0; f < TOTAL_FRAMES; f += 2) {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(f, 0);
    h.object.renderCanvas(ctx, [1280, 720], S(f));
    for (const call of log.filter((c) => c.op === 'fillText' || c.op === 'strokeText')) {
      const m = /^\d+ \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one quoted family and nothing else`);
      const subset = FONT_SUBSETS[m[1]];
      assert.ok(subset, `family ${m[1]} is not a repo font subset`);
      families.add(m[1]);
      for (const ch of String(call.args[0])) {
        assert.ok(subset.includes(ch), `"${ch}" is not in the ${m[1]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  for (const g of GAMES) for (const ch of g.word) assert.ok(seen.has(ch), `command glyph ${ch} reaches the screen`);
  for (const ch of compMod.BANNER_WORD) assert.ok(compMod.STROKE_LETTERS[ch], `banner letter ${ch} is drawn in code`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  assert.ok(!/sans-serif|\bserif\b|monospace|system-ui|cursive/.test(src), 'no generic font fallbacks');
});

test(`${ID}: wax deposit rises with pressure and a full-pressure stroke covers every paper tooth`, () => {
  for (const tooth of [0, 0.2, 0.5, 0.8, 1]) {
    let prev = -1;
    for (let p = 0; p <= 1.0001; p += 0.1) {
      const c = compMod.waxCoverage(p, tooth, 1.2);
      assert.ok(c >= prev, 'coverage never drops as pressure rises');
      prev = c;
    }
    assert.equal(compMod.waxCoverage(1, tooth, 1.2), 1, `full pressure covers tooth ${tooth}`);
    assert.ok(compMod.waxCoverage(0.3, tooth, 1.2) < 1 || tooth > 0.6, 'light pressure skips low tooth');
  }
});

test(`${ID}: the pixel filter is constant inside each block`, () => {
  const [W, H] = [320, 180];
  const h = compMod.create(makeTestCtx(), {});
  const pixelFrame = GAMES.find((g) => g.medium === 'pixel').from + 6;
  h.apply(pixelFrame, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  const blk = Math.round((12 * W) / compMod.DESIGN_W);
  assert.equal(blk, 2);
  for (let y = 0; y < H; y += blk) {
    for (let x = 0; x < W; x += blk) {
      const i0 = (y * W + x) * 4;
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) {
        const i = ((y + dy) * W + x + dx) * 4;
        assert.deepEqual([...out.slice(i, i + 3)], [...out.slice(i0, i0 + 3)], `block at ${x},${y}`);
      }
    }
  }
});
