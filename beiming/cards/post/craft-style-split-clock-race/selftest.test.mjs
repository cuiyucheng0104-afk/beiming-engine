import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CUES, EVENTS, FRAME, GRID, LAYOUTS, LIST_ROWS, PARAMS_SPEC, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const FPS = evalMod.NATIVE_FPS;
const TOTAL = FPS * evalMod.DURATION_SEC;
const ZERO = PARAMS_SPEC.zeroAt.default;
const stateAt = (frame, params = {}) => evaluate(makeTestCtx(), params, frame, 0).styleState;
const frameAtM = (m, zeroAt = ZERO) => Math.round((m + zeroAt) * FPS);
const settled = (s) => s.cells.filter((c) => !c.closing && c.kind !== 'ghost');

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { zeroAt: 6.5, accent: '#3FC8FF', grade: 0.4, grain: 0.07 },
  invalidParams: { grain: 0.5 },
  frames: [0, 96, 192],
  size: [64, 36],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(PARAMS_SPEC, card.params);
});

test(`${ID}: screen time is event time; one clock for both places, every frame`, () => {
  for (const zeroAt of [6, 7, 7.5]) {
    for (let f = 0; f < TOTAL; f++) {
      const s = stateAt(f, { zeroAt });
      const m = f / FPS - zeroAt;
      assert.ok(Math.abs(s.m - m) < 1e-9, `frame ${f}: mission time drifted`);
      const want = Math.floor(Math.abs(m) + 1e-9);
      assert.equal(s.clock.secs, want, `frame ${f}: clock shows ${s.clock.secs}, real time ${want}`);
      assert.equal(s.clock.neg, m < 0);
    }
  }
  // the shown value is |M| cut to tenths: it falls to T-00:00.0 at zero and climbs from T+00:00.0, so the seconds
  // field ticks once per whole second on each side of zero (7 on the way down, 2 on the way up)
  let changes = 0;
  for (let f = 1; f < TOTAL; f++) {
    const s = stateAt(f);
    if (s.clock.secs !== stateAt(f - 1).clock.secs) changes++;
    const shown = s.clock.secs + s.clock.tenth / 10;
    assert.ok(Math.abs(s.m) - shown >= -1e-9 && Math.abs(s.m) - shown < 0.1 + 1e-9, `frame ${f}: shows ${shown} at |M| ${Math.abs(s.m)}`);
  }
  assert.equal(changes, 9);
});

test(`${ID}: the ten segments drain one per tenth before zero and fill after`, () => {
  assert.equal(stateAt(frameAtM(-3)).clock.segs, 0, 'on the whole second the bar is empty');
  assert.equal(stateAt(frameAtM(-2.5)).clock.segs, 5);
  assert.equal(stateAt(frameAtM(-2.1)).clock.segs, 1);
  assert.equal(stateAt(frameAtM(0.05)).clock.segs, 1);
  assert.equal(stateAt(frameAtM(0.95)).clock.segs, 10);
});

test(`${ID}: every layout change lands on a heard call or a seen event`, () => {
  const byKey = new Map(EVENTS.map((e) => [e.key, e]));
  for (let i = 1; i < LAYOUTS.length; i++) {
    const l = LAYOUTS[i];
    const ev = byKey.get(l.on);
    assert.ok(ev, `layout ${i} must name its event`);
    assert.equal(l.m, ev.m, `layout ${i} sits at ${l.m}, its event ${l.on} at ${ev.m}`);
    assert.ok(l.m > LAYOUTS[i - 1].m, 'layouts in time order');
  }
  for (const c of CUES) for (const [, at] of c.words) assert.ok(at >= c.m0 && at < c.m1, 'a cue word is spoken inside its cue');
});

test(`${ID}: cells grow toward zero, fold into one picture at zero, a few come back after`, () => {
  const counts = LAYOUTS.map((l) => Object.keys(l.cells).length);
  const zeroIdx = LAYOUTS.findIndex((l) => l.merge);
  assert.equal(LAYOUTS[zeroIdx].m, 0, 'the fold happens at zero');
  for (let i = 1; i < zeroIdx; i++) assert.ok(counts[i] >= counts[i - 1], `cell count fell before zero at layout ${i}`);
  const pictures = (l) => Object.keys(l.cells).filter((id) => evalMod.CELL_KIND[id] !== 'hud');
  assert.ok(pictures(LAYOUTS[zeroIdx - 1]).length >= 3 * pictures(LAYOUTS[0]).length, 'the pictures at least triple before zero');
  assert.equal(pictures(LAYOUTS[zeroIdx]).length, 1, 'one picture at zero');
  assert.ok(pictures(LAYOUTS.at(-1)).length >= 2 && pictures(LAYOUTS.at(-1)).length <= 4, 'only a few cells come back');
  // the standby frames open one per spoken count
  const standbyCounts = LAYOUTS.slice(0, zeroIdx).map((l) => Object.keys(l.standby).length);
  const grid = LAYOUTS.findIndex((l) => l.grid);
  for (let i = grid + 1; i < zeroIdx; i++) assert.equal(standbyCounts[i], standbyCounts[i - 1] - 1, 'one standby slot opens per count');
  assert.equal(standbyCounts[zeroIdx - 1], 0, 'every slot is live by T-1');
});

test(`${ID}: during the fold every cell travels to its own tile and both clocks land on one plate`, () => {
  const mid = stateAt(frameAtM(0.21));
  assert.ok(mid.merge && mid.merge.k > 0.3 && mid.merge.k < 0.7, 'mid fold');
  const tw = FRAME[0] / GRID.x.length;
  const th = FRAME[1] / GRID.y.length;
  for (const c of mid.cells) {
    if (c.kind === 'hud') continue;
    const from = LAYOUTS[LAYOUTS.findIndex((l) => l.merge) - 1].cells[c.id.replace('ghost:', '')];
    const tile = evalMod.tileOf(from);
    assert.equal(tile[0] % tw, 0);
    assert.equal(tile[1] % th, 0);
    for (let k = 0; k < 4; k++) {
      const lo = Math.min(from[k], tile[k]) - 1e-6;
      const hi = Math.max(from[k], tile[k]) + 1e-6;
      assert.ok(c.rect[k] >= lo && c.rect[k] <= hi, `${c.id} leaves the path between its cell and its tile`);
    }
  }
  const after = stateAt(frameAtM(0.6));
  const clocks = after.cells.filter((c) => c.id === 'clockL' || c.id === 'clockR');
  assert.deepEqual(clocks.map((c) => c.id), ['clockL'], 'after the fold the two clocks are one');
  assert.deepEqual(clocks[0].rect, [...evalMod.PLATES.clock]);
});

test(`${ID}: settled cells stay inside the margins with gutters and never overlap`, () => {
  for (const l of LAYOUTS) {
    const rects = Object.entries(l.cells).filter(([, r]) => r[2] < FRAME[0]);
    for (const [id, [x, y, w, h]] of rects) {
      assert.ok(x >= 16 && y >= 16 && x + w <= FRAME[0] - 16 && y + h <= FRAME[1] - 16, `${id} breaks the margin`);
    }
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const [a, ra] = rects[i];
        const [b, rb] = rects[j];
        const apart = ra[0] + ra[2] + 4 <= rb[0] || rb[0] + rb[2] + 4 <= ra[0] || ra[1] + ra[3] + 4 <= rb[1] || rb[1] + rb[3] + 4 <= ra[1];
        assert.ok(apart, `${a} and ${b} overlap or touch at layout m=${l.m}`);
      }
    }
  }
});

test(`${ID}: the clock flips to the accent ground at zero and stays flipped`, () => {
  for (let f = 0; f < TOTAL; f++) {
    const s = stateAt(f);
    assert.equal(s.clock.inverted, s.m >= 0, `frame ${f}`);
  }
  assert.ok(stateAt(frameAtM(0)).zeroFlash > 0.5, 'a warm flash on the zero frame');
  assert.equal(stateAt(frameAtM(-0.04)).zeroFlash, 0);
  const post = renderLog([frameAtM(0.8)], { accent: '#3FC8FF' });
  assert.ok(post.rects.includes('#3FC8FF'), 'the flipped clock plate is filled with the accent param');
});

test(`${ID}: clock digits sit in fixed slots (no jitter when a second ticks)`, () => {
  const ctx2d = recordingContext({ text: [], rects: [] });
  const a = compMod.slotLayout(ctx2d, '00:11', 120);
  const b = compMod.slotLayout(ctx2d, '00:08', 120);
  assert.deepEqual(a, b);
});

test(`${ID}: the live call is one line, each cue stays up long enough, Chinese arrives with the spoken count`, () => {
  for (const c of CUES) {
    assert.ok(c.m1 - c.m0 >= 1.4, `cue at ${c.m0} is up for ${c.m1 - c.m0}s`);
    const en = c.words.map(([w]) => w).join(' ');
    assert.ok(en.length <= 34, `${en}: too long for one line in the call box`);
    const zh = c.zh.map(([s]) => s).join('');
    assert.ok(!/\n/.test(zh) && zh.length <= 9, `${zh}: one short line`);
  }
  const count = CUES.find((c) => c.words.length === 3 && c.m1 === 0);
  const zhAt = (m) => stateAt(frameAtM(m)).call.zh.filter((z) => z.a > 0).map((z) => z.s).join('');
  assert.equal(zhAt(-2.5), '3', 'the count is never spoiled ahead of the call');
  assert.equal(zhAt(-1.5), '3 · 2');
  assert.equal(zhAt(-0.5), '3 · 2 · 1');
  assert.ok(count);
});

test(`${ID}: the list ticks only when planned time passes and shows when it was really heard`, () => {
  for (const r of LIST_ROWS) {
    assert.equal(stateAt(frameAtM(r.m) - 1).list.rows.find((x) => x.zh === r.zh).passed, false);
    assert.equal(stateAt(frameAtM(r.m) + 1).list.rows.find((x) => x.zh === r.zh).passed, true);
  }
  const fin = stateAt(TOTAL - 1).list;
  assert.equal(fin.done, LIST_ROWS.length);
  assert.equal(fin.left, 0);
});

// A recording 2D context: no pixels, but it logs every font + string handed to fillText and every fillRect colour.
function recordingContext(log) {
  const state = { font: '', fillStyle: '#000' };
  const gradient = () => ({ addColorStop() {} });
  const target = {
    canvas: {
      ownerDocument: {
        createElement: () => ({
          width: 0,
          height: 0,
          getContext: () => ({ createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }),
        }),
      },
    },
    measureText: (s) => ({ width: [...s].length * (Number(/(\d+(?:\.\d+)?)px/.exec(state.font)?.[1]) || 10) * 0.6 }),
    createLinearGradient: gradient,
    createRadialGradient: gradient,
    fillText: (s) => log.text.push([state.font, s]),
    strokeText: (s) => log.text.push([state.font, s]),
    fillRect: () => log.rects.push(String(state.fillStyle)),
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

function renderLog(frames, params = {}) {
  const log = { text: [], rects: [] };
  const ctx2d = recordingContext(log);
  const handle = compMod.create(makeTestCtx(), params);
  for (const f of frames) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [1280, 720], stateAt(f, params));
  }
  handle.dispose();
  return log;
}

test(`${ID}: every drawn glyph exists in the repo font subsets; Latin labels come from the stroke font`, () => {
  const files = {
    NotoSansSC: ['NotoSansSC-var.woff2'],
    MaShanZheng: ['MaShanZheng-400.woff2'],
    Barlow: ['Barlow-400.woff2', 'Barlow-500.woff2'],
  };
  const cover = {};
  for (const [family, names] of Object.entries(files)) {
    cover[family] = new Set();
    for (const n of names) for (const cp of fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap) cover[family].add(cp);
  }
  const frames = [];
  for (let f = 0; f < TOTAL; f += 3) frames.push(f);
  // drawing a Latin label with a missing stroke glyph throws, so a clean run proves stroke coverage too
  const log = renderLog(frames);
  const families = new Set();
  for (const [font, s] of log.text) {
    const m = /^(\d+) [\d.]+px "([^"]+)"$/.exec(font);
    assert.ok(m, `font string must name exactly one repo family with no fallback: ${font}`);
    const family = m[2];
    assert.ok(cover[family], `unknown family ${family}`);
    families.add(family);
    for (const ch of s) assert.ok(cover[family].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${family} subset under fonts/`);
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  for (const c of CUES) for (const [w] of c.words) assert.ok(compMod.latinWidth(w, 12) > 0);
  assert.throws(() => compMod.latinWidth('naïve', 12), /stroke font has no glyph/);
});

test(`${ID}: the grade cools shadows, warms highlights and darkens the corners`, () => {
  const W = 64;
  const H = 36;
  const h = compMod.create(makeTestCtx(), { grain: 0 });
  h.apply(10, 0);
  const flat = (v) => new Uint8ClampedArray(W * H * 4).fill(v);
  const px = (x, y) => (y * W + x) * 4;
  const dark = h.object.process(flat(40), [W, H]);
  const c = px(32, 18);
  assert.ok(dark[c + 2] > dark[c] + 4, `dark grey must go cool (r=${dark[c]}, b=${dark[c + 2]})`);
  const light = h.object.process(flat(215), [W, H]);
  assert.ok(light[c] > light[c + 2] + 4, `light grey must go warm (r=${light[c]}, b=${light[c + 2]})`);
  const mid = h.object.process(flat(160), [W, H]);
  assert.ok(mid[px(0, 0)] < mid[c] - 15, 'the vignette darkens the corners');
  const off = compMod.create(makeTestCtx(), { grain: 0, grade: 0 });
  off.apply(10, 0);
  const pat = makeTestPatternRgba(W, H);
  assert.deepEqual([...off.object.process(pat, [W, H])], [...pat], 'grade 0 and grain 0 leave the frame alone');
});

test(`${ID}: the code-drawn footage tells the story beats on time`, () => {
  assert.ok(Math.abs(compMod.bellSwing(-6.7)) < 1e-9 && Math.abs(compMod.bellSwing(-6.3)) > 0.05, 'the bell swings on the first call');
  assert.ok(compMod.eyeOpen(-2) < 0.1 && compMod.eyeOpen(0.6) > 0.8, 'the eye opens at zero');
  assert.equal(compMod.backHeight(-0.01), 0, 'nothing breaks the surface before zero');
  assert.ok(compMod.backHeight(1.2) > 0.1, 'the back is up a second after zero');
  assert.ok(evalMod.depthAt(-7) > 400 && evalMod.depthAt(0.6) === 0, 'the sounding rises from depth to the surface');
});

test(`${ID}: no upstream style name in any file of this card`, () => {
  const dir = new URL('./', import.meta.url);
  const banned = ['count', 'down'].join('');
  for (const name of fs.readdirSync(dir)) {
    // 文件头的派生来源注释按仓库规则必须写上游名，不算泄露
    const text = fs.readFileSync(new URL(name, dir), 'utf8').split('\n').filter((l) => !/^\/\/ (来源：|按其 MIT|@provenance |SPDX-)/.test(l)).join('\n').toLowerCase();
    assert.ok(!text.includes(banned), `${name} names the upstream style`);
  }
});
