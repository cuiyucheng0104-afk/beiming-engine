import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import card from './card.json' with { type: 'json' };
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-diagonal-slab-collision';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;
const ctx = makeTestCtx();
const at = (f, params = {}) => evalMod.evaluate(ctx, params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { axisDeg: -27, printCurve: 0.12, flicker: 0.05, fibre: 0.9, signalRed: '#b8231a' },
  invalidParams: { axisDeg: 10 },
  frames: [12, 96, 216],
});

test(`${ID}: PARAMS_SPEC matches card.json`, () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: every cut, slam, stamp and wipe sits on the 16th-note grid (3 frames at 24 fps)`, () => {
  assert.equal(evalMod.TICK, 0.125);
  assert.equal(evalMod.TICK_FRAMES, 3);
  const ticks = [
    ...evalMod.EVENTS.map((e) => e[1]),
    ...evalMod.SHOTS.flatMap((s) => [s.from, s.to]),
    ...evalMod.SURGE_CUTS.map((c) => c.at),
    evalMod.WIPE.from,
    evalMod.WIPE.to,
  ];
  for (const k of ticks) assert.ok(Number.isInteger(k) && k >= 0 && k <= evalMod.TOTAL_TICKS, `event at tick ${k}`);
  // 红擦落在拍头上（一拍 = 4 格）
  assert.equal(evalMod.WIPE.to % 4, 0);
  assert.equal(evalMod.WIPE.to - evalMod.WIPE.from, 2, 'wipe takes a quarter second');
  // 每一处镜头变化都发生在 3 的整数倍帧上
  for (let f = 1; f <= LAST; f++) {
    if (at(f).cutKey !== at(f - 1).cutKey) assert.equal(f % 3, 0, `cut at frame ${f} is off the grid`);
  }
});

test(`${ID}: the A/B surge halves its shot length and never cuts shorter than 3 frames`, () => {
  const cuts = evalMod.SURGE_CUTS;
  const surge = evalMod.SHOTS.find((s) => s.id === 'surge');
  const lens = cuts.map((c, i) => ((i + 1 < cuts.length ? cuts[i + 1].at : surge.to) - c.at) * evalMod.TICK_FRAMES);
  assert.deepEqual(lens, [12, 6, 6, 3, 3, 3, 3]);
  for (let i = 1; i < lens.length; i++) assert.ok(lens[i] === lens[i - 1] || lens[i] * 2 === lens[i - 1]);
  for (let i = 0; i < cuts.length; i++) {
    assert.equal(cuts[i].side, i % 2 === 0 ? 'oars' : 'kun', 'A and B alternate');
    if (i) assert.ok(Math.sign(cuts[i].tilt) !== Math.sign(cuts[i - 1].tilt), 'tilt flips each cut');
    assert.ok(Math.abs(cuts[i].tilt) >= 4 && Math.abs(cuts[i].tilt) <= 6);
  }
});

test(`${ID}: adjacent shots always change ground value, and red never lands on red`, () => {
  let changes = 0;
  for (let f = 1; f <= LAST; f++) {
    const a = at(f - 1);
    const b = at(f);
    if (a.cutKey !== b.cutKey) {
      changes++;
      assert.notEqual(a.ground, b.ground, `frame ${f}: ${a.cutKey}(${a.ground}) -> ${b.cutKey}(${b.ground})`);
    }
    if (b.surge) assert.notEqual(b.surge.block, b.surge.ground, `frame ${f}: counter block on its own colour`);
  }
  assert.equal(changes, evalMod.SHOTS.length - 1 + evalMod.SURGE_CUTS.length - 1);
});

test(`${ID}: slabs run along the axis and the wipe band is perpendicular to it`, () => {
  for (const deg of [-15, -20, -30]) {
    const { a, d, n } = compMod.axisOf({ axisDeg: deg });
    assert.ok(Math.abs((Math.atan2(d[1], d[0]) * 180) / Math.PI - deg) < 1e-9, 'slab direction equals the axis');
    assert.ok(Math.abs(d[0] * n[0] + d[1] * n[1]) < 1e-12, 'wipe band (along n) is perpendicular to the axis');
    assert.ok(d[1] < 0 && a < 0, 'axis rises to the right');
  }
  assert.equal(at(0).params.axisDeg, -20);
});

test(`${ID}: only a half-beat hush is ever still; every other frame has a reel running`, () => {
  let hush = 0;
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    if (st.shot === 'hush') {
      hush++;
      assert.equal(st.reels.length, 0);
    } else {
      assert.ok(st.reels.length >= 1, `frame ${f} (${st.shot}) has nothing moving`);
    }
  }
  assert.equal(hush, 12, 'the hush lasts exactly one beat (half a bar would be too long for 10 s)');
  // 最重的一击紧跟静默
  const hit = evalMod.EVENTS.find((e) => e[0] === 'r.num');
  const quiet = evalMod.SHOTS.find((s) => s.id === 'hush');
  assert.equal(hit[1], quiet.to);
  assert.equal(Math.max(...evalMod.EVENTS.map((e) => e[2])), hit[2]);
});

test(`${ID}: the grid lights one cell per 16th in a spiral and the centre counts to nine last`, () => {
  const f0 = 20 * 3;
  for (let i = 0; i < 9; i++) assert.equal(at(f0 + i * 3).grid.count, i + 1);
  assert.deepEqual(evalMod.GRID_ORDER[8], [1, 1], 'centre lights last');
  assert.equal(new Set(evalMod.GRID_ORDER.map((p) => p.join())).size, 9);
});

test(`${ID}: the distance counter only climbs, carries its unit, and rests on its end value`, () => {
  let prev = -1;
  for (let f = 0; f <= LAST; f++) {
    const st = at(f);
    if (st.shot === 'surge' || st.shot === 'hush' || st.shot === 'result') {
      assert.ok(st.counter >= prev, `frame ${f}: counter fell ${prev} -> ${st.counter}`);
      prev = st.counter;
    }
    assert.equal(st.unit, 'KM');
  }
  assert.equal(at(LAST).counter, evalMod.FINAL_KM);
  for (let f = 52 * 3; f <= LAST; f++) assert.equal(at(f).counter, evalMod.FINAL_KM);
});

test(`${ID}: the print curve is monotone with fixed ends`, () => {
  for (const k of [0, 0.3, 0.5]) {
    assert.equal(compMod.toneCurve(0, k), 0);
    assert.equal(compMod.toneCurve(1, k), 1);
    let last = -1;
    for (let i = 0; i <= 200; i++) {
      const y = compMod.toneCurve(i / 200, k);
      assert.ok(y >= last - 1e-12, `k=${k} not monotone at ${i / 200}`);
      last = y;
    }
  }
  assert.ok(compMod.toneCurve(0.25, 0.3) < 0.25 && compMod.toneCurve(0.75, 0.3) > 0.75, 'S shape adds contrast');
});

test(`${ID}: the filter leaves only the ink-to-paper ramp and the one signal red`, () => {
  const p = evalMod.evaluate(ctx, {}, 0, 0).styleState.params;
  const ink = parseHexColor(p.inkTone);
  const paper = parseHexColor(p.paperTone);
  const red = parseHexColor(p.signalRed);
  const h = compMod.create(ctx, {});
  h.apply(96, 0);
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  h.dispose();
  const dir = paper.map((v, i) => v - ink[i]);
  const len2 = dir.reduce((s, v) => s + v * v, 0);
  let reds = 0;
  let span = [1, 0];
  for (let i = 0; i < out.length; i += 4) {
    const px = [out[i], out[i + 1], out[i + 2]];
    const rr = px[0] / red[0];
    if (Math.abs(px[1] - red[1] * rr) < 3 && Math.abs(px[2] - red[2] * rr) < 3 && rr > 0.8) {
      reds++;
      continue;
    }
    const tt = px.reduce((s, v, k) => s + (v - ink[k]) * dir[k], 0) / len2;
    const off = Math.hypot(...px.map((v, k) => v - (ink[k] + dir[k] * tt)));
    assert.ok(off < 6, `pixel ${i / 4} drifts ${off.toFixed(1)} off the ink-paper ramp`);
    span = [Math.min(span[0], tt), Math.max(span[1], tt)];
  }
  assert.ok(reds > 30, `the red disc survives as signal red (${reds} px)`);
  assert.ok(span[0] < 0.1 && span[1] > 0.85, `grade stretches to both ends (${span.map((v) => v.toFixed(2))})`);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets or the card's stroke glyphs`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sans = cps('NotoSansSC-var.woff2');
  const brush = cps('MaShanZheng-400.woff2');
  const latin = cps('Barlow-500.woff2');
  for (const s of compMod.SCREEN_TEXT.cjk) for (const ch of s) assert.ok(sans.has(ch.codePointAt(0)), `sans glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.brush) for (const ch of s) assert.ok(brush.has(ch.codePointAt(0)), `brush glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.barlow) for (const ch of s) assert.ok(latin.has(ch.codePointAt(0)), `latin glyph ${ch}`);
  for (const s of compMod.SCREEN_TEXT.stroke) assert.ok(compMod.strokeTextUnits(s) > 0, s);
  assert.throws(() => compMod.strokeTextUnits('Q?'), RangeError, 'a missing stroke glyph fails loudly');
  for (const c of evalMod.SURGE_CUTS) for (const ch of String(c.km).padStart(4, '0')) assert.ok(latin.has(ch.codePointAt(0)));
  // 源码里出现的每个汉字都必须登记在 SCREEN_TEXT 里（注释除外）
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8')
    .split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  const quoted = [...src.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]).join('');
  const allowed = new Set([...compMod.SCREEN_TEXT.cjk, ...compMod.SCREEN_TEXT.brush].join(''));
  for (const ch of quoted) if (/\p{Script=Han}/u.test(ch)) assert.ok(allowed.has(ch), `unregistered on-screen glyph ${ch}`);
});
