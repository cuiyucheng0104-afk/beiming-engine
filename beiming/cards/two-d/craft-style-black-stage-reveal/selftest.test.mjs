import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { BEAT, GROUP_ROWS, MODULE, NUMBER, T, TICK, TILE, echoes, evaluate, flightPoint, launchOf } = evalMod;
const ID = evalMod.CARD_ID;
const FPS = evalMod.NATIVE_FPS;
const sec = (t) => Math.round(t * FPS);
const S = (t, params = {}) => evaluate(makeTestCtx(), params, sec(t), 0).styleState;
const onTick = (t) => Math.abs(t / TICK - Math.round(t / TICK)) < 1e-9;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { accentColor: '#9B8CFF', problemColor: '#FF6A3D', sweepSec: 1.1, unlit: 0.12, glint: 0.1, gridAlpha: 0.05 },
  invalidParams: { glint: 0.5 },
  frames: [20, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

// A Canvas 2D stand-in that records every text draw (with its font) and every colour handed to the context.
function recordingContext(log) {
  const state = { font: '', fillStyle: '#000', strokeStyle: '#000' };
  const gradient = () => ({ addColorStop: (_o, c) => log.colors.push(c) });
  const target = {
    measureText: (s) => ({ width: [...s].length * (Number(/(\d+(?:\.\d+)?)px/.exec(state.font)?.[1]) || 10) * 0.8 }),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    createConicGradient: gradient,
    fillText: (s) => log.text.push([state.font, s]),
    strokeText: (s) => log.text.push([state.font, s]),
    drawImage: () => log.bitmaps.push(1),
    putImageData: () => log.bitmaps.push(1),
  };
  return new Proxy(target, {
    get(t, k) {
      if (k in t) return t[k];
      if (k in state) return state[k];
      return () => {};
    },
    set(_t, k, v) {
      state[k] = v;
      if ((k === 'fillStyle' || k === 'strokeStyle') && typeof v === 'string') log.colors.push(v);
      return true;
    },
  });
}

function renderLog(frames, params = {}) {
  const out = [];
  const handle = compMod.create(makeTestCtx(), params);
  for (const f of frames) {
    const log = { text: [], colors: [], bitmaps: [] };
    handle.apply(f, 0);
    handle.object.renderCanvas(recordingContext(log), [1280, 720], evaluate(makeTestCtx(), params, f, 0).styleState);
    out.push({ f, ...log });
  }
  handle.dispose();
  return out;
}

const ALL_FRAMES = Array.from({ length: FPS * evalMod.DURATION_SEC }, (_, f) => f);

test(`${ID}: every drawn glyph exists in the repo font subsets; fonts name one repo family, no fallback; vectors only`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cover = {};
  for (const [family, n] of Object.entries(files)) {
    cover[family] = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap;
  }
  const families = new Set();
  for (const { text, bitmaps } of renderLog(ALL_FRAMES.filter((f) => f % 2 === 0))) {
    assert.equal(bitmaps.length, 0, 'the film is drawn as vectors, no bitmaps');
    for (const [font, s] of text) {
      const m = /^(\d{3}) [\d.]+px "([^"]+)"$/.exec(font);
      assert.ok(m, `font string must name exactly one repo family with no fallback: ${font}`);
      assert.ok(cover[m[2]], `unknown family ${m[2]}`);
      families.add(m[2]);
      for (const ch of s) {
        if (ch === ' ') continue;
        assert.ok(cover[m[2]].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${m[2]} subset under fonts/`);
      }
    }
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
});

test(`${ID}: everything lands on the 120 bpm sixteenth grid; spawns accelerate`, () => {
  assert.equal(BEAT, 0.5);
  assert.equal(TICK * FPS, 3, 'a sixteenth is exactly three frames');
  const keys = [T.lock0, T.label0, ...T.collapse, ...T.pull, T.freeze, T.press, ...T.toast, ...T.dive, T.rhymeSweep, T.rhymeLabel, ...T.outro, T.caretFly, T.title, T.overline];
  for (const k of keys) assert.ok(onTick(k), `key time ${k} is off the grid`);
  const spawns = echoes().map((e) => e.spawn).filter((s) => s >= 0);
  for (const s of spawns) assert.ok(onTick(s), `spawn ${s} is off the grid`);
  const perBeat = (a) => spawns.filter((s) => s >= a && s < a + BEAT).length;
  assert.ok(perBeat(3.0) > 2 * perBeat(2.0), `density must grow: ${perBeat(2.0)} then ${perBeat(3.0)} per beat`);
});

test(`${ID}: the snap grid is filled exactly — 30 per kind, two rows of 15, on the 48 px module`, () => {
  const E = echoes();
  assert.equal(E.length, 90);
  const seen = new Set();
  for (let k = 0; k < 3; k++) assert.equal(E.filter((e) => e.kind === k).length, 30);
  for (const e of E) {
    const key = `${e.slot.col},${e.slot.row}`;
    assert.ok(!seen.has(key), `slot ${key} used twice`);
    seen.add(key);
    assert.ok(GROUP_ROWS[e.kind].includes(e.slot.row), 'each kind fills its own rows');
    assert.ok(e.slot.col >= TILE.col0 && e.slot.col < TILE.col0 + TILE.cols);
  }
  const st = S(6.0);
  assert.equal(st.echoes.length, 90);
  for (const s of st.echoes) {
    assert.equal(s.phase, 'tile');
    const e = E[s.id];
    assert.equal(s.x - TILE.size / 2 - TILE.inset, e.slot.col * MODULE, 'tile sits inside its grid cell');
    assert.equal(s.y - TILE.size / 2 - TILE.inset, e.slot.row * MODULE);
  }
  for (const e of E) {
    const row = E.filter((o) => o.kind === e.kind && o.slot.row === e.slot.row && o.slot.col < e.slot.col);
    for (const o of row) assert.ok(o.p0[0] <= e.p0[0], 'within a row, left-to-right order is kept so paths do not cross');
  }
});

test(`${ID}: flights curve one way per kind, overshoot along the end tangent and settle; the light sets the launch order`, () => {
  const E = echoes();
  for (const k of [0, 1, 2]) {
    const signs = new Set(E.filter((e) => e.kind === k).map((e) => {
      const cross = (e.p1[0] - e.p0[0]) * (e.ctrl[1] - e.p0[1]) - (e.p1[1] - e.p0[1]) * (e.ctrl[0] - e.p0[0]);
      return Math.sign(cross);
    }));
    assert.equal(signs.size, 1, `kind ${k} must bend one way`);
  }
  const e = E[40];
  let maxPast = 0;
  for (let u = 0; u <= 1.0001; u += 0.01) {
    const [x, y] = flightPoint(e, u);
    const along = ((x - e.p1[0]) * (e.p1[0] - e.ctrl[0]) + (y - e.p1[1]) * (e.p1[1] - e.ctrl[1])) / Math.hypot(e.p1[0] - e.ctrl[0], e.p1[1] - e.ctrl[1]);
    maxPast = Math.max(maxPast, along);
  }
  assert.ok(maxPast > 2, `must overshoot past the slot along the end tangent (${maxPast.toFixed(2)} px)`);
  assert.deepEqual(flightPoint(e, 1).map(Math.round), e.p1);
  const byAngle = [...E].sort((a, b) => a.ang - b.ang);
  for (let i = 1; i < byAngle.length; i++) assert.ok(launchOf(byAngle[i], 0.75) >= launchOf(byAngle[i - 1], 0.75));
  assert.ok(Math.min(...E.map((o) => launchOf(o, 0.75))) >= T.press);
  assert.ok(Math.max(...E.map((o) => launchOf(o, 0.75))) <= T.press + 0.75);
  for (const o of E) assert.ok(o.dur >= 0.26 && o.dur <= 0.4, 'flights last 0.26-0.40 s');
  const frozen = S(T.press - 0.05).echoes;
  const frozenLater = S(T.press + 0.01).echoes.filter((s) => s.phase === 'card');
  for (const s of frozenLater) {
    const before = frozen.find((o) => o.id === s.id);
    assert.deepEqual([s.x, s.y], [before.x, before.y], 'unreached cards stay frozen mid-air until the light gets to them');
  }
});

test(`${ID}: the beacon acts — blink on the beat, >= 8 frames of wind-up, a 2-frame contact, spring follow-through`, () => {
  const lv = (t) => S(t).beacon.level;
  assert.equal(lv(2.05), 1);
  assert.ok(lv(2.3) < 0.5, 'dims in the second half of the beat');
  assert.equal(lv(2.55), 1);
  const wind = ALL_FRAMES.filter((f) => {
    const b = evaluate({}, {}, f, 0).styleState.beacon;
    return b.sy > 1.02 && b.sx < 1;
  });
  assert.ok(wind.length >= 8, `anticipation ${wind.length} frames`);
  const contact = ALL_FRAMES.filter((f) => evaluate({}, {}, f, 0).styleState.beacon.sy <= 0.4 + 1e-9);
  assert.deepEqual(contact, [sec(T.press), sec(T.press) + 1], 'contact holds exactly two frames at the press');
  const after = S(T.press + 0.2).beacon;
  assert.ok(after.sx !== 1 && after.sy !== 1, 'spring follow-through after the contact');
  assert.equal(S(T.press + 0.9).beacon.sx, 1);
});

test(`${ID}: the number comes first, locks right to left one digit per tick, and returns as the same number in the accent`, () => {
  const lockFrame = (i) => ALL_FRAMES.find((f) => evaluate({}, {}, f, 0).styleState.numberCard?.digits[i].locked);
  const locks = [0, 1, 2, 3].map(lockFrame);
  for (let i = 0; i < 3; i++) assert.equal(locks[i] - locks[i + 1], 3, 'one digit per sixteenth, right to left');
  const open = S(1.2).numberCard;
  assert.equal(open.digits.map((d) => d.ch).join(''), NUMBER);
  assert.equal(open.label.role, 'problem');
  const rhyme = S(8.1).numberCard;
  assert.equal(rhyme.mode, 'rhyme');
  assert.equal(rhyme.digits.map((d) => d.ch).join(''), NUMBER, 'the rhyme shows the same number');
  assert.equal(rhyme.lit, 1, 'lit in the accent by the end of the rhyme');
  assert.equal(rhyme.label.role, 'solved');
  assert.ok(S(0.1).numberCard.digits.some((d) => !d.locked), 'starts as glyph noise');
  assert.equal(S(3).numberCard, null);
});

test(`${ID}: shot changes are UI collapses — the number card shrinks into the element it stands for, never a cross-fade`, () => {
  for (const [a, b] of [T.collapse, T.outro]) {
    let prev = Infinity;
    for (let f = sec(a); f < sec(b); f++) {
      const c = evaluate({}, {}, f, 0).styleState.numberCard;
      const area = c.rect.w * c.rect.h;
      assert.ok(area <= prev + 1e-6, 'card area only shrinks');
      prev = area;
    }
    assert.ok(prev < 0.05 * 1280 * 720, 'ends as a small UI element');
  }
  const last = evaluate({}, {}, sec(T.collapse[1]) - 1, 0).styleState;
  const badge = S(T.collapse[1]).beacon.badge;
  assert.ok(last.numberCard.tint > 0.9 && badge, 'the card lands as the problem badge on the beacon');
});

test(`${ID}: one problem colour lives only until the turn; after the light has passed it never returns`, () => {
  const red = 'rgba(242, 90, 80,';
  const sweepEnd = T.press + 0.75;
  const logs = renderLog(ALL_FRAMES.filter((f) => f % 3 === 0));
  const hasRed = (l) => l.colors.some((c) => String(c).startsWith(red));
  assert.ok(logs.filter((l) => l.f / FPS < T.press && l.f / FPS > 1).every(hasRed), 'the mess is marked with the problem colour');
  const late = logs.filter((l) => l.f / FPS >= sweepEnd + 0.05);
  assert.ok(late.length > 30);
  for (const l of late) assert.ok(!hasRed(l), `problem colour returned at frame ${l.f}`);
  const accent = 'rgba(79, 227, 193,';
  for (const l of late.filter((o) => evaluate({}, {}, o.f, 0).styleState.showWorld)) {
    assert.ok(l.colors.some((c) => String(c).startsWith(accent)), `the product keeps its accent (frame ${l.f})`);
  }
});

test(`${ID}: process() puts any frame on the black stage — unlit before the press, one surviving hue, soft reveal`, () => {
  const W = 96;
  const H = 54;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      // left third: the accent hue; middle: a saturated red; right: neutral grey
      const c = x < W / 3 ? [79, 227, 193] : x < (2 * W) / 3 ? [230, 60, 50] : [160, 160, 160];
      src.set([...c, 255], i);
    }
  }
  const run = (t, params = {}) => {
    const h = compMod.create(makeTestCtx(), params);
    h.apply(sec(t), 0);
    const out = h.object.process(src, [W, H]);
    h.dispose();
    return out;
  };
  const px = (o, x, y) => [...o.slice((y * W + x) * 4, (y * W + x) * 4 + 3)];
  const chroma = (c) => Math.max(...c) - Math.min(...c);
  const lit = run(8);
  assert.ok(chroma(px(lit, 16, 27)) > 60, 'the accent hue keeps its colour');
  assert.ok(chroma(px(lit, 48, 27)) < 25, 'every other hue goes neutral');
  const dark = run(2);
  const lum = (c) => (c[0] + c[1] + c[2]) / 3;
  assert.ok(lum(px(dark, 80, 27)) < 0.12 * lum(px(lit, 80, 27)) + 12, 'unlit before the press');
  const mid = run(T.press + 0.375);
  assert.ok(lum(px(mid, 5, 27)) > 3 * lum(px(mid, 90, 27)), 'mid-sweep: left lit, right still dark');
  const dimmer = run(2, { unlit: 0.03 });
  assert.ok(lum(px(dimmer, 80, 27)) < lum(px(dark, 80, 27)), 'unlit level follows the parameter');
});
