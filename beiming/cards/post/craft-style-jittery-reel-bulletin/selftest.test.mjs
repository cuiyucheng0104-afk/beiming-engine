import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CUT_SHEET, HITS, NATIVE_FPS: FPS, DURATION_SEC, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const TOTAL = FPS * DURATION_SEC;
const stateAt = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { bpm: 208, weavePx: 2.4, flicker: 0.07, grain: 0.1, printHighlight: '#E6E6E6' },
  invalidParams: { flicker: 0.5 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: the band is the clock: every cut on a beat, on a whole frame at the default tempo, each punctuation once`, () => {
  const framesPerBeat = (FPS * 60) / evalMod.PARAMS_SPEC.bpm.default;
  for (let i = 0; i < CUT_SHEET.length; i++) {
    const s = CUT_SHEET[i];
    assert.ok(Number.isInteger(s.from) && Number.isInteger(s.to), `${s.key}: cuts must be whole beats`);
    assert.ok(Number.isInteger(s.from * framesPerBeat), `${s.key}: cut at beat ${s.from} is not a whole frame`);
    if (i > 0) assert.equal(s.from, CUT_SHEET[i - 1].to, 'shots butt end to end');
  }
  assert.equal(CUT_SHEET.at(-1).to * framesPerBeat, TOTAL, 'the last shot ends on the last frame');
  const kinds = CUT_SHEET.map((s) => s.in);
  assert.equal(new Set(kinds).size, kinds.length, 'each transition kind is used once');
  // the shot actually on screen follows the sheet
  for (const s of CUT_SHEET) assert.equal(stateAt(Math.round(s.from * framesPerBeat)).shot.key, s.key);
});

test(`${ID}: the print pass blacks out everything outside the 1.37:1 gate and leaves a warm monochrome inside`, () => {
  const W = 128;
  const H = 72;
  const h = compMod.create(makeTestCtx(), {});
  h.apply(60, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  h.dispose();
  const g = compMod.gateBox(W, H);
  assert.equal(g.w, Math.round(H * evalMod.GATE_ASPECT));
  let inside = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const [r, gg, b] = [out[i], out[i + 1], out[i + 2]];
      if (x < g.x || x >= g.x + g.w) {
        assert.deepEqual([r, gg, b], [0, 0, 0], `outside the gate must be pure black at ${x},${y}`);
      } else if (y > g.r && y < H - g.r) {
        inside++;
        assert.ok(r >= gg && gg >= b, `inside the gate must be warm silver (r>=g>=b) at ${x},${y}: ${r},${gg},${b}`);
        assert.ok(r - b <= 40, `inside the gate must stay monochrome at ${x},${y}: ${r},${gg},${b}`);
      }
    }
  }
  assert.ok(inside > W * H * 0.5);
});

test(`${ID}: flicker and gate weave stay bounded; scratches live several frames, dust lives one`, () => {
  const p = Object.fromEntries(Object.entries(evalMod.PARAMS_SPEC).map(([k, v]) => [k, v.default]));
  const seen = new Map();
  let dustRepeats = 0;
  let prevDust = '';
  for (let f = 0; f < TOTAL; f++) {
    const pr = stateAt(f).print;
    assert.ok(Math.abs(pr.flicker - 1) <= p.flicker * 1.3 + 1e-9, `flicker out of range at ${f}`);
    assert.ok(Math.abs(pr.weave.x) <= p.weavePx + 1e-9 && Math.abs(pr.weave.y) <= p.weavePx * 1.35 + 1e-9, `weave too large at ${f}`);
    for (const s of pr.scratches) {
      const span = seen.get(s.id) ?? [f, f];
      span[1] = f;
      seen.set(s.id, span);
    }
    const dust = JSON.stringify(pr.dust);
    if (pr.dust.length && dust === prevDust) dustRepeats++;
    prevDust = dust;
  }
  const full = [...seen.values()].filter(([a, b]) => a > 12 && b < TOTAL - 12);
  assert.ok(full.length >= 10, 'scratches should come and go through the film');
  for (const [a, b] of full) assert.ok(b - a + 1 >= 8, `a scratch lived only ${b - a + 1} frames`);
  assert.equal(dustRepeats, 0, 'dust specks must never survive into the next frame');
});

test(`${ID}: the freeze stops the footage on the evidence, jolts, and the ring is drawn before the poster frame`, () => {
  const framesPerBeat = (FPS * 60) / evalMod.PARAMS_SPEC.bpm.default;
  const fz = HITS.freeze * framesPerBeat;
  assert.ok(stateAt(fz - 6).harbor.time < stateAt(fz - 1).harbor.time, 'footage runs before the freeze');
  const held = stateAt(fz).harbor.time;
  for (let f = fz; f < TOTAL; f += 4) assert.equal(stateAt(f).harbor.time, held, `footage time must hold at ${f}`);
  assert.ok(Math.abs(stateAt(fz + 2).print.jolt) > 1, 'the freeze lands with a jolt');
  const poster = stateAt(Math.round(9.1 * FPS)).freeze;
  assert.ok(poster.ring === 1 && poster.arrow === 1, 'ring and arrow are complete by the 9.1 s poster frame');
  assert.ok(stateAt(TOTAL - 1).freeze.iris < 0.1, 'the item ends on an iris closing in');
});

// A recording 2D context: no pixels; logs every font and string handed to fillText/strokeText.
function recordingContext(log) {
  const state = { font: '', letterSpacing: '0px' };
  const gradient = () => ({ addColorStop() {} });
  const target = {
    getImageData: undefined,
    measureText: (s) => ({ width: [...s].length * (Number(/(\d+)px/.exec(state.font)?.[1]) || 10) }),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    fillText: (s) => log.push([state.font, s]),
    strokeText: (s) => log.push([state.font, s]),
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

test(`${ID}: every drawn glyph is in the repo font subsets, Latin comes from the stroke font, no fallback`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cover = {};
  for (const [family, file] of Object.entries(files)) {
    cover[family] = new Set(fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  }
  const log = [];
  const ctx2d = recordingContext(log);
  const handle = compMod.create(makeTestCtx(), {});
  // drawing a Latin line with a missing stroke glyph throws, so a clean run proves stroke coverage too
  for (let f = 0; f < TOTAL; f += 3) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [1280, 720], stateAt(f));
  }
  handle.dispose();
  const families = new Set();
  for (const [fontStr, s] of log) {
    const m = /^(\d+) (\d+)px "([^"]+)"$/.exec(fontStr);
    assert.ok(m, `font must name exactly one repo family with no fallback: ${fontStr}`);
    assert.ok(cover[m[3]], `unknown family ${m[3]}`);
    families.add(m[3]);
    for (const ch of s) assert.ok(ch === ' ' || cover[m[3]].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${m[3]} subset`);
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  for (const c of evalMod.SUB_CUES) assert.ok(compMod.strokeTextWidth(c.en, 14) < 986 - 120, `${c.en} must fit on one line`);
  assert.throws(() => compMod.strokeTextWidth('news', 14), /stroke font has no glyph/);
});

test(`${ID}: the odometer rolls a digit only while it is changing`, () => {
  const a = compMod.odometerDigits(6 * 60 + 9.5);
  assert.deepEqual(a.map((d) => d.d).join(''), '0609');
  assert.deepEqual(a.map((d) => d.roll > 0), [false, false, true, true]);
  const b = compMod.odometerDigits(18 * 60 + 40);
  assert.equal(b.map((d) => d.d).join(''), '1840');
  assert.ok(b.every((d) => d.roll === 0));
});
