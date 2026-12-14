// bm/petri-dish-closeup (培养皿视野) selftest: the shared card contract, then the properties that make this style what
// it is: one log-spiral dive, objective changes found from the field of view, a 1-2-5 scale bar that tells the truth,
// readings counted from the specimen itself, an accent kept for readings, every glyph inside the repo font subsets,
// and the bright-field look with its round field iris.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';

const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
const {
  BEATS, COUNT_TABLE, COUNT_TOTALS, DURATION_SEC, FRAME, MARKS, NATIVE_FPS, PARAMS_SPEC, SCALE_BAR_MAX_PX, SCALE_LADDER,
  SPECIMEN, SUBTITLES, TARGET, CREDIT_TEXT, TITLE_TEXT, TAPE_TEXT,
  cameraAt, evaluate, magnificationOf, objectiveEvents, toScreen, worldToLanding,
} = evalMod;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { stain: 0.4, vignette: 0.6 },
  invalidParams: [{ landingFov: 0.2 }, { focusBreath: -1 }, { accent: 'mint' }],
});

const ctx = makeTestCtx();
const FRAMES = Array.from({ length: NATIVE_FPS * DURATION_SEC + 1 }, (_, i) => i);
const stateAt = (f, params = {}) => evaluate(ctx, params, f, 1 / NATIVE_FPS).styleState;
const frameOf = (t) => Math.round(t * NATIVE_FPS);

test('card.json params mirror PARAMS_SPEC exactly', () => {
  assert.deepEqual(card.params, JSON.parse(JSON.stringify(PARAMS_SPEC)));
});

test('the dive is one continuous shrink of the field, more than a hundredfold, that never freezes after landing', () => {
  let prev = Infinity;
  for (const f of FRAMES) {
    const fov = stateAt(f).cam.fov;
    assert.ok(fov <= prev + 1e-9, `field of view grew at frame ${f}`);
    prev = fov;
  }
  const open = cameraAt(0).fov;
  const land = cameraAt(BEATS.dive[1]).fov;
  const end = cameraAt(DURATION_SEC).fov;
  assert.ok(open / end >= 100, `dive ratio only ${(open / end).toFixed(1)}`);
  const creep = land / end - 1;
  assert.ok(creep > 0.02 && creep < 0.08, `post-landing creep ${creep.toFixed(3)} should be slow but nonzero`);
  // the camera is a similarity: px per mm is the same in x and y and matches the field of view
  const cam = cameraAt(DURATION_SEC);
  assert.ok(Math.abs(Math.hypot(cam.ar, cam.ai) - FRAME[0] / cam.fov) < 1e-6);
  const [x, y] = toScreen(cam, TARGET);
  assert.ok(Math.abs(x - FRAME[0] / 2) < 0.5 && Math.abs(y - FRAME[1] / 2) < 0.5, 'the dive lands on its target');
});

test('objective changes sit exactly where the field crosses each step, and each one breathes focus', () => {
  const events = objectiveEvents();
  assert.deepEqual(events.map((e) => [e.from, e.to]), [[1, 4], [4, 10], [10, 20]]);
  for (const e of events) {
    assert.equal(magnificationOf(cameraAt(e.t - 0.01).fov), e.from);
    assert.equal(magnificationOf(cameraAt(e.t + 0.01).fov), e.to);
    assert.ok(e.t > BEATS.dive[0] && e.t < BEATS.dive[1]);
    const peak = evaluate(ctx, {}, (e.t + 0.03) * NATIVE_FPS, 0).styleState.focus.blur;
    const before = evaluate(ctx, {}, (e.t - 0.25) * NATIVE_FPS, 0).styleState.focus.blur;
    assert.ok(peak - before > 0.8 * PARAMS_SPEC.focusBreath.default, `no focus breath at ${e.t.toFixed(2)} s`);
    const still = evaluate(ctx, { focusBreath: 0 }, (e.t + 0.03) * NATIVE_FPS, 0).styleState.focus.blur;
    assert.ok(still < 0.05, 'with focusBreath 0 the change is a plain cut in focus');
  }
});

test('the scale bar only takes 1-2-5 lengths, and its pixel length is the true millimetres at the current field', () => {
  const seen = new Set();
  for (const f of FRAMES) {
    const st = stateAt(f);
    const { mm, px, label } = st.scaleBar;
    assert.ok(SCALE_LADDER.includes(mm), `bar ${mm} mm is off the ladder`);
    assert.ok(Math.abs(px - (mm * FRAME[0]) / st.cam.fov) < 1e-6);
    assert.ok(px <= SCALE_BAR_MAX_PX + 1e-9 && px >= SCALE_BAR_MAX_PX / 2.5 - 1e-9, `bar ${px.toFixed(1)} px out of range`);
    assert.equal(label, `${mm} mm`);
    seen.add(mm);
  }
  assert.ok(seen.size >= 5, `bar only showed ${[...seen].join(', ')}`);
});

test('the count is read off the specimen: monotone while the front crosses, landing on what lies in the circle', () => {
  assert.ok(COUNT_TOTALS.named >= 20 && COUNT_TOTALS.unnamed >= 1, JSON.stringify(COUNT_TOTALS));
  for (const row of COUNT_TABLE) {
    const cell = SPECIMEN.cells[row.id];
    assert.equal(cell.depth, 0, 'only in-focus cells are counted');
    const [lx, ly] = worldToLanding([cell.x, cell.y]);
    assert.ok(Math.hypot(lx - MARKS.circle.local[0], ly - MARKS.circle.local[1]) <= MARKS.circle.r + 1e-9);
  }
  let prev = 0;
  for (const f of FRAMES) {
    const { count } = stateAt(f);
    assert.ok(count.shown >= prev, `count went backwards at frame ${f}`);
    prev = count.shown;
    if (f / NATIVE_FPS < BEATS.scan[0]) assert.equal(count.shown, 0);
  }
  const end = stateAt(frameOf(BEATS.countLand + 0.1)).count;
  assert.equal(end.shown, COUNT_TOTALS.named);
  assert.equal(end.unnamedShown, COUNT_TOTALS.unnamed);
  assert.equal(end.diameterLabel, `${(MARKS.circle.r * 2).toFixed(2)} mm`);
  assert.equal(
    SUBTITLES.at(-1).text,
    `已识别 ${COUNT_TOTALS.named} · 未能识别 ${COUNT_TOTALS.unnamed}`,
    'the spoken line says the same numbers as the panel',
  );
});

test('the ring reading lands on the true diameter of the circled cell', () => {
  const hero = SPECIMEN.cells.find((c) => c.hero);
  assert.ok(hero && hero.r === MARKS.hero.r && hero.depth === 0);
  let prev = -1;
  for (const f of FRAMES) {
    const v = Number(stateAt(f).ring.valueLabel);
    assert.ok(v >= prev - 1e-9);
    prev = v;
  }
  assert.equal(stateAt(frameOf(BEATS.ringLand + 0.05)).ring.valueLabel, (hero.r * 2).toFixed(2));
});

// --- a recording 2D context: logs every drawn string with its font, and every colour set -------------------------

function recordingContext() {
  const texts = [];
  const colours = [];
  const state = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000' };
  const grad = () => ({ addColorStop: (_o, col) => colours.push(String(col)) });
  const target = {
    texts,
    colours,
    measureText(s) {
      const px = Number(/([\d.]+)px/.exec(state.font)?.[1] ?? 10);
      return { width: String(s).length * px * 0.6 };
    },
    fillText(s) { texts.push({ s: String(s), font: state.font }); },
    strokeText(s) { texts.push({ s: String(s), font: state.font }); },
    createLinearGradient: grad,
    createRadialGradient: grad,
  };
  return new Proxy(target, {
    get(t, key) {
      if (key in t) return t[key];
      if (key in state) return state[key];
      return () => {};
    },
    set(t, key, value) {
      state[key] = value;
      if (key === 'fillStyle' || key === 'strokeStyle') colours.push(String(value));
      return true;
    },
  });
}

function renderLog(t) {
  const handle = compMod.create(ctx, {});
  const c = recordingContext();
  handle.object.renderCanvas(c, FRAME, stateAt(frameOf(t)));
  handle.dispose();
  return c;
}

const FONT_FILES = {
  NotoSansSC: { any: 'NotoSansSC-var.woff2' },
  MaShanZheng: { 400: 'MaShanZheng-400.woff2' },
  Barlow: { 300: 'Barlow-300.woff2', 400: 'Barlow-400.woff2', 500: 'Barlow-500.woff2' },
};
const coverCache = new Map();
function coverageOf(file) {
  if (!coverCache.has(file)) coverCache.set(file, fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  return coverCache.get(file);
}

test('every glyph the film draws exists in the repo font subsets (no silent fallback)', () => {
  const logged = [];
  for (const t of [0.5, 1.5, 3.0, 3.6, 4.6, 5.3, 6.2, 7.0, 7.95, 9.2]) logged.push(...renderLog(t).texts);
  const drawn = logged.map(({ s }) => s).join('');
  for (const line of [...SUBTITLES.map((s) => s.text), CREDIT_TEXT, TITLE_TEXT]) {
    for (const ch of line.replaceAll(' ', '')) assert.ok(drawn.includes(ch), `"${ch}" of "${line}" was never drawn`);
  }
  assert.ok(logged.length > 20);
  // the tape label is drawn inside the specimen plate, which a canvas-less context skips: check it on its own runs
  const tape = compMod.splitRuns(`${TAPE_TEXT.brush}${TAPE_TEXT.figures}`).map((r) => r.family);
  assert.deepEqual(tape, ['brush', 'figures']);
  logged.push({ s: TAPE_TEXT.brush, font: '400 12px "MaShanZheng"' }, { s: TAPE_TEXT.figures, font: '500 12px "Barlow"' });
  for (const { s, font } of logged) {
    const m = /^(\d{3}) [\d.]+px "(NotoSansSC|Barlow|MaShanZheng)"$/.exec(font);
    assert.ok(m, `font "${font}" must name exactly one repo family with an explicit weight`);
    const files = FONT_FILES[m[2]];
    const file = files.any ?? files[m[1]];
    assert.ok(file, `${m[2]} has no subset at weight ${m[1]}`);
    for (const ch of s) assert.ok(coverageOf(file).has(ch.codePointAt(0)), `"${ch}" (in "${s}") is missing from ${file}`);
  }
});

test('the accent is kept for readings: absent until the count starts, present once it runs', () => {
  const [r, g, b] = [0x62, 0xe3, 0xc0];
  const accentIn = (log) => log.colours.some((c) => c.replaceAll(' ', '').startsWith(`rgba(${r},${g},${b},`));
  for (const t of [0.5, 2.5, 4.6, 5.3]) assert.equal(accentIn(renderLog(t)), false, `accent leaked at ${t} s`);
  for (const t of [6.2, 7.0, 9.2]) assert.equal(accentIn(renderLog(t)), true, `no accent at ${t} s`);
});

test('the look: glass white point, iodine warmth in the darks, and the round field iris', () => {
  const w = 64;
  const h = 36;
  const flat = (v) => new Uint8ClampedArray(w * h * 4).fill(v);
  const px = (buf, x, y) => Array.from(buf.slice((y * w + x) * 4, (y * w + x) * 4 + 3));
  const run = (params, f, src) => {
    const handle = compMod.create(ctx, params);
    handle.apply(f, 0);
    return handle.object.process(src, [w, h]);
  };
  // frame 0: the iris is nearly closed, the corners are the dark of the stage
  assert.deepEqual(px(run({}, 0, flat(255)), 0, 0), [11, 13, 15]);
  // later: the field is open, the centre of a white frame is the glass colour (stain off: it only warms the darks)
  const open = run({ vignette: 0, stain: 0 }, 96, flat(255));
  assert.notDeepEqual(px(open, 0, 0), [11, 13, 15]);
  const centre = px(open, w / 2, h / 2);
  [0xf2, 0xee, 0xe5].forEach((v, i) => assert.ok(Math.abs(centre[i] - v) <= 1, `centre ${centre}`));
  // iodine: a neutral dark grey turns warm, and does not with the stain off
  const warm = px(run({ vignette: 0 }, 96, flat(70)), w / 2, h / 2);
  const plain = px(run({ vignette: 0, stain: 0 }, 96, flat(70)), w / 2, h / 2);
  assert.ok(warm[0] - warm[2] > 8, `stained dark ${warm}`);
  assert.ok(Math.abs(plain[0] - plain[2]) < Math.abs(warm[0] - warm[2]));
  // the lamp falls off toward the edges when vignette is on
  const lit = run({ vignette: 0.6 }, 96, flat(200));
  assert.ok(px(lit, 1, 1)[1] < px(lit, w / 2, h / 2)[1] - 10);
});

test('no card file names the upstream style', () => {
  const banned = ['micro', 'scope'].join('');
  for (const name of ['card.json', 'evaluate.mjs', 'comp.mjs', 'selftest.test.mjs']) {
    // 文件头的派生来源注释按仓库规则必须写上游名，不算泄露
    const src = fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8').split('\n').filter((l) => !/^\/\/ (来源：|按其 MIT|@provenance |SPDX-)/.test(l)).join('\n').toLowerCase();
    assert.equal(src.includes(banned), false, `${name} names the upstream style`);
  }
});
