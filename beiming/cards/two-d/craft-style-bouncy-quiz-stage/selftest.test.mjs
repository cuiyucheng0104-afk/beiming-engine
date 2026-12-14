import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  BAR_FRAMES, BEAT_FRAMES, CAST, COUNTER_STEPS, CUES, FONT_SUBSETS, NATIVE_FPS, PALETTE, PUNCH_CEILING,
  SCENES, TOTAL_FRAMES, WINNER, evaluate, setColorOf,
} = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const defaults = Object.fromEntries(Object.entries(evalMod.PARAMS_SPEC).map(([k, p]) => [k, p.default]));

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { outlinePx: 12, hopPx: 30, punchGain: 0.5, inkColor: '#2A1E14', stageColor: '#3D7BE0' },
  invalidParams: { punchGain: 3 },
  frames: [12, 120, 228],
});

/** A Canvas2D stand-in that records every call together with the font in force at that moment. */
function recorder() {
  const log = [];
  const state = { font: '10px sans-serif', lineWidth: 1, fillStyle: '#000000', strokeStyle: '#000000' };
  const ctx = new Proxy({}, {
    get(_, key) {
      if (key in state) return state[key];
      if (key === 'measureText') return (txt) => ({ width: String(txt).length * 10 });
      return (...args) => { log.push({ op: key, args, font: state.font, fill: state.fillStyle }); };
    },
    set(_, key, v) { state[key] = v; return true; },
  });
  return { ctx, log };
}

const dist = (a, b) => {
  const [p, q] = [parseHexColor(a), parseHexColor(b)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};

test(`${ID}: PARAMS_SPEC equals card.json; 30 fps on a 150 BPM grid (12 frames a beat, 48 a bar)`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 30);
  assert.equal(BEAT_FRAMES, 12);
  assert.equal(BAR_FRAMES, 48);
  assert.equal(TOTAL_FRAMES, 300);
});

test(`${ID}: every on-screen glyph comes from a repo font subset, one family per font string, no fallback`, () => {
  const seen = new Set();
  for (let f = 0; f < TOTAL_FRAMES; f += 5) {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(f, 0);
    h.object.renderCanvas(ctx, [1280, 720]);
    for (const call of log.filter((c) => c.op === 'fillText' || c.op === 'strokeText')) {
      const m = /^\d+ \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one quoted family and nothing else`);
      const subset = FONT_SUBSETS[m[1]];
      assert.ok(subset, `family ${m[1]} is not one of the repo font subsets`);
      for (const ch of String(call.args[0])) {
        assert.ok(subset.includes(ch), `"${ch}" is not in the ${m[1]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '北冥123450km') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
  for (const ch of compMod.JUDGE_WORD) assert.ok(compMod.STROKE_GLYPHS[ch], `judgement letter "${ch}" is drawn as code strokes`);
});

test(`${ID}: everything sits on the grid — hits on eighths, cuts on bar lines, flash only right after a cut`, () => {
  const hits = [...CUES.titleGlyphs, ...CUES.landings, CUES.card, CUES.cardIcon, CUES.cardArrow, CUES.cardAsk,
    CUES.podiums, ...CUES.buzz, ...CUES.roulette, ...CUES.counter, CUES.judge, ...CUES.stamps, CUES.finale];
  for (const f of hits) {
    assert.ok(Number.isInteger(f) && f % (BEAT_FRAMES / 2) === 0, `cue frame ${f} is not on the eighth-note grid`);
    assert.ok(f < TOTAL_FRAMES);
  }
  for (const f of CUES.cuts) assert.equal(f % BAR_FRAMES, 0, `cut ${f} is not on a bar line`);
  for (const s of SCENES) assert.equal(s.from % BAR_FRAMES, 0, `scene ${s.id} does not start on a bar line`);
  for (let f = 1; f < TOTAL_FRAMES; f++) {
    const changed = S(f).scene !== S(f - 1).scene;
    assert.equal(changed, CUES.cuts.includes(f), `scene change at ${f} must coincide with a listed cut`);
    const sinceCut = Math.min(...CUES.cuts.map((c) => (f >= c ? f - c : Infinity)));
    assert.equal(S(f).flash > 0, sinceCut < evalMod.FLASH_FRAMES, `flash at frame ${f}`);
  }
});

test(`${ID}: one set = one hue, neighbours never share it, and no contestant wears the ground colour`, () => {
  for (let i = 1; i < SCENES.length; i++) {
    const a = setColorOf(SCENES[i - 1].id, defaults);
    const b = setColorOf(SCENES[i].id, defaults);
    assert.ok(dist(a, b) > 90, `${SCENES[i - 1].id} and ${SCENES[i].id} share a ground hue`);
  }
  for (const c of CAST) {
    assert.ok(dist(c.body, defaults.stageColor) > 120, `${c.key} blends into the stage`);
    for (const o of CAST) if (o !== c) assert.ok(dist(c.body, o.body) > 100, `${c.key} and ${o.key} look alike`);
  }
  assert.ok(dist(evalMod.PENG.body, PALETTE.purple) > 120, 'the 鹏 stands out on its own set');
});

test(`${ID}: entrances fall with ease-in and land exactly on their beat, then squash`, () => {
  CUES.landings.forEach((land, i) => {
    assert.equal(S(land - evalMod.DROP_FRAMES - 1).cast[i].visible, false, 'not on stage before the fall');
    let prevY = S(land - evalMod.DROP_FRAMES).cast[i].dropY;
    let prevStep = 0;
    for (let f = land - evalMod.DROP_FRAMES + 1; f <= land; f++) {
      const y = S(f).cast[i].dropY;
      const step = y - prevY;
      assert.ok(step > prevStep, `fall must accelerate (frame ${f})`);
      prevStep = step;
      prevY = y;
    }
    assert.equal(S(land).cast[i].dropY, 0, 'touches the floor on the cue');
    assert.ok(S(land).cast[i].squash > 0.15, 'squashes on landing');
    assert.equal(S(land + 11).cast[i].squash < 0.08, true, 'squash dies away within the beat');
  });
});

test(`${ID}: a hit squashes with a damped wobble that is gone within 0.35 s`, () => {
  const f0 = CUES.buzz[0];
  const series = Array.from({ length: 12 }, (_, d) => evalMod.hitWobble(f0 + d, f0));
  assert.ok(series[0] > 0.17);
  assert.ok(series.some((v) => v < 0), 'the wobble swings past rest');
  for (let d = 2; d < 10; d += 2) assert.ok(Math.abs(series[d + 1]) <= Math.abs(series[0]) * Math.exp(-0.25 * d));
  assert.equal(series[11], 0, 'settled after 0.35 s');
  assert.equal(S(f0).cast[0].arm, 'press', 'the buzz lands on its cue');
  assert.equal(S(f0 - 2).cast[0].arm, 'raise', 'the arm winds up just before');
});

test(`${ID}: idle is a hop on the beat, and neighbours hop on the off-beat so the row ripples`, () => {
  const mid = S(30).cast;
  assert.ok(Math.abs(mid[0].hopY + defaults.hopPx) < 1e-9, 'contestant 1 is at the top of its hop mid-beat');
  assert.equal(mid[1].hopY, 0, 'contestant 2 is on the ground mid-beat');
  const onBeat = S(36).cast;
  assert.equal(onBeat[0].hopY, 0);
  assert.ok(Math.abs(onBeat[1].hopY + defaults.hopPx) < 1e-9);
  const eighths = [CUES.roulette[0], CUES.roulette[0] + 3].map((f) => S(f).cast[0].hopY);
  assert.equal(eighths[0], 0);
  assert.ok(eighths[1] < 0, 'the roulette bar doubles the hop rate to eighths');
  assert.equal(S(CUES.roulette[0] + 6).cast[0].hopY, 0);
});

test(`${ID}: camera punches stay under the edge ceiling and the slams hit hardest`, () => {
  let peak = 0;
  for (const gain of [1, 1.5]) {
    for (let f = 0; f < TOTAL_FRAMES; f++) {
      const p = S(f, { punchGain: gain }).punch;
      assert.ok(p >= 0 && p <= PUNCH_CEILING + 1e-12, `punch ${p} at frame ${f}`);
      if (gain === 1) peak = Math.max(peak, p);
    }
  }
  assert.ok(S(CUES.judge).punch >= 0.045, 'the verdict slam is felt');
  assert.ok(S(CUES.roulette[1]).punch < 0.02, 'roulette ticks are small');
  assert.equal(S(CUES.landings[2] + 10).punch, 0, 'a punch decays inside a third of a second');
  assert.ok(peak <= PUNCH_CEILING);
});

test(`${ID}: the round is fair — roulette stops on the winner and the counter lands on the winner's answer`, () => {
  const last = CUES.roulette[CUES.roulette.length - 1];
  assert.equal(S(last).lit, WINNER);
  assert.equal(S(last + 5).lit, WINNER);
  assert.notEqual(S(CUES.roulette[0]).lit, -1);
  assert.equal(String(S(CUES.counter[CUES.counter.length - 1]).reveal.counter), CAST[WINNER].answer);
  for (let i = 1; i < COUNTER_STEPS.length; i++) assert.ok(COUNTER_STEPS[i] > COUNTER_STEPS[i - 1], 'the counter only climbs');
  const v = S(CUES.stamps[0] + 6).cast;
  assert.equal(v[WINNER].eyes, 'happy');
  assert.equal(v[0].eyes, 'dizzy');
});

test(`${ID}: renderCanvas is a pure function of the state it is given`, () => {
  const draw = (applyFirst, f) => {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(applyFirst, 0);
    h.object.renderCanvas(ctx, [1280, 720], S(f));
    return JSON.stringify(log);
  };
  for (const f of [40, 130, 210, 273]) assert.equal(draw(0, f), draw(299, f), `frame ${f} depends on what was applied before`);
});

test(`${ID}: process() flattens to candy fills, inks region edges, and stripes the main fill`, () => {
  const [w, h] = [64, 36];
  const hd = compMod.create(makeTestCtx(), {});
  hd.apply(120, 0);
  const out = hd.object.process(makeTestPatternRgba(w, h), [w, h]);
  const ink = parseHexColor(defaults.inkColor).join(',');
  const colours = new Map();
  for (let i = 0; i < out.length; i += 4) {
    const key = `${out[i]},${out[i + 1]},${out[i + 2]}`;
    colours.set(key, (colours.get(key) ?? 0) + 1);
  }
  assert.ok(colours.has(ink), 'ink outlines are present');
  assert.ok(colours.size <= 16, `flat fills only (got ${colours.size} colours)`);
  const inkShare = colours.get(ink) / (w * h);
  assert.ok(inkShare > 0.03 && inkShare < 0.6, `ink is an outline, not a flood (${inkShare.toFixed(3)})`);
  const thick = compMod.create(makeTestCtx(), { outlinePx: 16 });
  thick.apply(120, 0);
  const big = thick.object.process(makeTestPatternRgba(640, 360), [640, 360]);
  const thin = compMod.create(makeTestCtx(), { outlinePx: 3 });
  thin.apply(120, 0);
  const small = thin.object.process(makeTestPatternRgba(640, 360), [640, 360]);
  const countInk = (buf) => {
    let c = 0;
    for (let i = 0; i < buf.length; i += 4) if (`${buf[i]},${buf[i + 1]},${buf[i + 2]}` === ink) c++;
    return c;
  };
  assert.ok(countInk(big) > countInk(small) * 1.5, 'outlinePx widens the ink line');
});
