import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { BOARD, CHART, CUES, PLATE_BUG, REEL, RUNDOWN, STRAPS, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const FPS = evalMod.NATIVE_FPS;
const BEAT_SEC = 60 / 120;
const TOTAL = FPS * evalMod.DURATION_SEC;
const at = (frame, params = {}) => evaluate(makeTestCtx(), params, frame, 0).styleState;
const frameOfBeat = (b) => Math.round(b * BEAT_SEC * FPS);
const allFrames = Array.from({ length: TOTAL }, (_, f) => f);

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { bpm: 132, accentColor: '#2BC4E0', brassColor: '#9FB3C8', wipeBeats: 0.9, plateGrain: 0.12, vignette: 0.2 },
  invalidParams: { plateGrain: 0.5 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: the sting plate docks as the corner bug and stays there for the whole programme`, () => {
  const dockEnd = CUES.sting.dock[0] + CUES.sting.dock[1];
  assert.equal(at(0).plate, null, 'nothing before the punch');
  for (let f = frameOfBeat(dockEnd) + 1; f < TOTAL; f += 7) {
    const p = at(f).plate;
    assert.ok(p && p.docked, `plate must be docked at frame ${f}`);
    assert.ok(Math.abs(p.x - PLATE_BUG.x) < 1e-9 && Math.abs(p.y - PLATE_BUG.y) < 1e-9, 'bug position');
    assert.ok(Math.abs(p.scale - PLATE_BUG.scale) < 1e-9, 'bug scale equals the docked plate scale');
  }
  // one continuous object: it closes in on the corner every frame and shrinks, never teleports
  let prev = null;
  const toBug = (p) => Math.hypot(p.x - PLATE_BUG.x, p.y - PLATE_BUG.y);
  for (let f = frameOfBeat(CUES.sting.dock[0]); f <= frameOfBeat(dockEnd) + 1; f++) {
    const p = at(f).plate;
    if (prev) {
      assert.ok(toBug(p) <= toBug(prev) + 1e-9 && p.scale <= prev.scale + 1e-9, `plate backtracked at frame ${f}`);
      assert.ok(Math.hypot(p.x - prev.x, p.y - prev.y) < 0.2, `plate jumped at frame ${f}`);
    }
    prev = p;
  }
});

test(`${ID}: cuts sit on the half-beat grid and the package acts at least once a second`, () => {
  for (const pic of REEL) {
    assert.equal((pic.start * 2) % 1, 0, `${pic.key} must start on a half beat`);
    assert.equal((pic.end * 2) % 1, 0, `${pic.key} must end on a half beat`);
  }
  assert.equal(REEL.at(-1).end * BEAT_SEC, evalMod.DURATION_SEC);
  const beats = evalMod.actionBeats();
  const after = beats.filter((b) => b >= 0);
  for (let i = 1; i < after.length; i++) {
    assert.ok(after[i] - after[i - 1] <= 2 + 1e-9, `no package action between beats ${after[i - 1]} and ${after[i]}`);
  }
  for (const pic of REEL.slice(1)) {
    assert.ok(beats.some((b) => b >= pic.start && b <= pic.start + 1), `${pic.key}: a strong action within 0.5 s of the cut`);
  }
});

test(`${ID}: a band wipe carries each side's own package and freezes the outgoing one`, () => {
  const wb = evalMod.PARAMS_SPEC.wipeBeats.default;
  for (const pic of REEL.slice(1)) {
    const f0 = frameOfBeat(pic.start - wb) + 1;
    const f1 = frameOfBeat(pic.start) - 1;
    let oldPkg = null;
    for (let f = f0; f <= f1; f++) {
      const st = at(f);
      assert.ok(st.band, `band expected at frame ${f}`);
      assert.equal(st.layers.length, 2);
      const [neu, old] = st.layers;
      assert.equal(neu.key, pic.key);
      assert.ok(neu.clip[1] === old.clip[0], 'the two sides meet exactly at the band');
      if (oldPkg) assert.deepEqual(old.pkg, oldPkg, `outgoing package must not change under the band (frame ${f})`);
      oldPkg = old.pkg;
      if (neu.pkg.strap) assert.ok(STRAPS[neu.key].includes(neu.pkg.strap.copy), 'new side shows its own headline');
      if (old.pkg.strap) assert.ok(STRAPS[old.key].includes(old.pkg.strap.copy), 'old side shows its own headline');
    }
    assert.equal(at(frameOfBeat(pic.start) + 1).band, null, 'band gone after the cut');
  }
});

test(`${ID}: one strap from the first story to the end; words flip once, the tab flashes only on a new category`, () => {
  const first = REEL.find((p) => STRAPS[p.key]);
  let flips = 0;
  let wasFlipping = false;
  for (const f of allFrames) {
    const st = at(f);
    const straps = st.layers.map((l) => l.pkg.strap).filter(Boolean);
    if (st.beat >= first.start) assert.ok(straps.length >= 1, `strap missing at frame ${f}`);
    for (const s of straps) {
      assert.ok(s.prev === null || (s.flip > 0 && s.flip < 1), 'two headlines only while flipping');
      if (s.prev) assert.deepEqual(s.prev.tab, s.copy.tab, 'a same-story flip keeps its category tab');
    }
    const flipping = straps.some((s) => s.prev);
    if (flipping && !wasFlipping) flips++;
    wasFlipping = flipping;
    for (const l of st.layers) {
      if (!l.pkg.strap || l.pkg.strap.tabFlash <= 0) continue;
      const list = STRAPS[l.key];
      const idx = list.indexOf(l.pkg.strap.copy);
      assert.ok(idx === 0 || list[idx].tab[0] !== list[idx - 1].tab[0], 'tab flashed without a category change');
    }
  }
  assert.equal(flips, 1, 'the chart story flips its headline exactly once');
  const flipSec = (evalMod.FLIP_BEATS * BEAT_SEC);
  assert.ok(Math.abs(flipSec - 0.32) < 1e-9);
});

test(`${ID}: the split-flap board holds old and new on one board and flips only the changed tiles`, () => {
  const pic = REEL.find((p) => p.key === 'board');
  const end = at(frameOfBeat(pic.end) - frameOfBeat(evalMod.PARAMS_SPEC.wipeBeats.default) - 2);
  const board = end.layers[0].state;
  assert.deepEqual(board.rows[0].tiles.map((t) => t.to).join(''), BOARD.was);
  assert.deepEqual(board.rows[1].tiles.map((t) => t.to).join(''), BOARD.now);
  assert.ok(board.rows.every((r) => r.tiles.every((t) => t.k === 1)), 'every tile has landed');
  const flipped = board.rows[1].tiles.map((t) => t.from !== null);
  const changed = [...BOARD.now].map((c, j) => c !== BOARD.was[j]);
  assert.deepEqual(flipped, changed);
  assert.equal(compMod.boardDelta(), '−40 MIN');
  for (const s of [STRAPS.board[0].zh, RUNDOWN.rows[0].zh]) assert.ok(s.includes(BOARD.now), `${s} must match the board`);
});

test(`${ID}: the line steps up to the dashed safe line and crosses it only on the last step`, () => {
  const S = CHART.series;
  for (let i = 1; i < S.length; i++) assert.ok(S[i] >= S[i - 1], 'readings never go back');
  assert.ok(S.slice(0, -1).every((v) => v < CHART.threshold), 'no early crossing');
  assert.ok(S.at(-1) > CHART.threshold);
  const pic = REEL.find((p) => p.key === 'chart');
  const crossFrame = frameOfBeat(pic.start + CUES.chart.cross[0]);
  for (let f = frameOfBeat(pic.start); f < crossFrame; f++) {
    const c = at(f).layers.find((l) => l.key === 'chart').state;
    assert.equal(c.broken, false, `broken too early at frame ${f}`);
    assert.ok(c.reveal.at(-1) === 0, 'last segment held back');
  }
  const hit = at(crossFrame + 1).layers[0].state;
  assert.ok(hit.broken && hit.shake.dx !== 0, 'the crossing frame shakes');
  const silence = CUES.chart.silence;
  const quiet = at(frameOfBeat(pic.start + silence[0] + 0.4)).layers[0].state;
  assert.ok(quiet.head === S.length - 2, 'the head waits on the last reading below the line during the silent beat');
  // readout, strap and rundown agree
  assert.equal(evalMod.fleetHome(), Math.round((S.at(-1) / 100) * CHART.fleet));
  assert.equal(evalMod.minutesToClose(), 4);
  const last = STRAPS.chart.at(-1);
  assert.ok(last.zh.includes(`${S.at(-1)}%`) && last.zh.includes(`${evalMod.minutesToClose()} 分钟`));
  assert.ok(last.en.includes(`${S.at(-1)}%`));
  assert.equal(RUNDOWN.rows[1].when, evalMod.clockAtStep(S.length - 1));
});

test(`${ID}: the verdict stamp lands from about 1.9x in 0.16 s, once`, () => {
  assert.ok(Math.abs(CUES.chart.stamp[1] * BEAT_SEC - 0.16) < 1e-9);
  const pic = REEL.find((p) => p.key === 'chart');
  const f0 = frameOfBeat(pic.start + CUES.chart.stamp[0]);
  assert.equal(at(f0 - 1).layers[0].state.stamp, 0);
  assert.equal(at(f0 + 6).layers[0].state.stamp, 1);
  let stamps = 0;
  for (const f of allFrames) if (at(f).layers.some((l) => l.state.stamp > 0 && l.state.stamp < 1)) stamps++;
  assert.ok(stamps > 0 && stamps <= 6, `one quick landing (${stamps} frames)`);
});

// A recording 2D context: logs font + text of every fillText/strokeText and the colour of every fillRect.
function recorder(log) {
  const state = { font: '10px sans-serif', fillStyle: '#000000', strokeStyle: '#000000' };
  const fakeCanvas = {
    getContext: () => ({
      createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
    }),
  };
  const api = {
    canvas: { ownerDocument: { createElement: () => fakeCanvas } },
    measureText: (s) => ({ width: [...s].length * (Number(/([\d.]+)px/.exec(state.font)?.[1]) || 10) * 0.6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    fillText: (s, x, y) => log.text.push({ font: state.font, s, x, y }),
    strokeText: (s, x, y) => log.text.push({ font: state.font, s, x, y }),
    fillRect: () => log.rects.push(String(state.fillStyle)),
  };
  return new Proxy(api, {
    get: (t, k) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (_t, k, v) => {
      state[k] = v;
      return true;
    },
  });
}

function record(frames, params = {}) {
  const log = { text: [], rects: [] };
  const ctx2d = recorder(log);
  const h = compMod.create(makeTestCtx(), params);
  for (const f of frames) {
    h.apply(f, 0);
    h.object.renderCanvas(ctx2d, [1280, 720], at(f, params));
  }
  h.dispose();
  return log;
}

test(`${ID}: every glyph on screen is in the repo font subsets and Latin comes from the block caps`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cover = {};
  for (const [fam, file] of Object.entries(files)) {
    cover[fam] = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  }
  // a missing block-caps glyph throws, so a clean pass over every 4th frame also proves Latin coverage
  const log = record(allFrames.filter((f) => f % 4 === 0));
  const seen = new Set();
  for (const { font, s } of log.text) {
    const m = /^(\d+) ([\d.]+)px "([^"]+)"$/.exec(font);
    assert.ok(m, `font must name exactly one repo family with no fallback: ${font}`);
    const fam = m[3];
    assert.ok(cover[fam], `unknown family ${fam}`);
    if (fam === 'Barlow') assert.equal(m[1], '500', 'Barlow is only shipped up to 500');
    seen.add(fam);
    for (const ch of s) {
      if (ch === ' ') continue;
      assert.ok(cover[fam].has(ch.codePointAt(0)), `"${ch}" in "${s}" is missing from the ${fam} subset`);
    }
    assert.ok(!/[A-Za-z]/.test(s) || fam === 'Barlow', `Latin letters must be drawn as block caps, not set in ${fam}: ${s}`);
  }
  assert.deepEqual([...seen].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  for (const s of [...Object.values(STRAPS).flat().map((c) => c.en), BOARD.eyebrow, CHART.stamp.en]) {
    assert.ok(compMod.capsWidth(s, 11) > 0);
  }
  assert.throws(() => compMod.capsWidth('Harbour', 11), /no glyph/);
});

test(`${ID}: accent drives the tab, plate and band; the alert red is held back for the LIVE chip`, () => {
  const tabFrame = frameOfBeat(REEL[2].start + 1);
  const log = record([tabFrame], { accentColor: '#2BC4E0' });
  assert.ok(log.rects.includes('#2BC4E0'), 'category tab must be filled with accentColor');
  const early = record([frameOfBeat(1)]);
  assert.ok(!early.rects.includes(compMod.ALERT), 'no alert red before the bulletin is live');
  const live = record([frameOfBeat(4)]);
  assert.ok(live.rects.filter((c) => c === compMod.ALERT).length === 1, 'exactly one alert-red element: the LIVE chip');
});

test(`${ID}: the plate grade is a duotone, shaded on the type side, grained per frame pair only`, () => {
  const W = 64;
  const H = 36;
  const img = makeTestPatternRgba(W, H);
  const h = compMod.create(makeTestCtx(), {});
  h.apply(30, 0);
  const out = h.object.process(img, [W, H]);
  const lo = [12, 16, 21];
  const hi = [234, 228, 211];
  for (let i = 0; i < out.length; i += 4) {
    const tr = (out[i] - lo[0]) / (hi[0] - lo[0]);
    const tb = (out[i + 2] - lo[2]) / (hi[2] - lo[2]);
    assert.ok(Math.abs(tr - tb) < 0.03, `pixel ${i / 4} is off the ink-to-paper line`);
  }
  const flat = new Uint8ClampedArray(W * H * 4).fill(140);
  for (let i = 0; i < W * H; i++) flat[i * 4] = 140 + ((i * 37) % 60);
  const g0 = compMod.create(makeTestCtx(), { plateGrain: 0, vignette: 0 });
  g0.apply(10, 0);
  const a = g0.object.process(flat, [W, H]);
  g0.apply(40, 0);
  const b = g0.object.process(flat, [W, H]);
  assert.deepEqual(a, b, 'with no grain the grade is static');
  const mean = (buf, x0, x1) => {
    let s = 0;
    let n = 0;
    for (let y = 0; y < H; y++) for (let x = x0; x < x1; x++, n++) s += buf[(y * W + x) * 4];
    return s / n;
  };
  assert.ok(mean(a, 0, 12) < mean(a, 52, 64) - 20, 'the left (type) side is shaded');
  h.apply(31, 0);
  const sameSeed = h.object.process(img, [W, H]);
  assert.deepEqual(sameSeed, out, 'grain holds for two frames');
  h.apply(32, 0);
  assert.notDeepEqual(h.object.process(img, [W, H]), out, 'grain changes on the next pair');
  h.dispose();
});
