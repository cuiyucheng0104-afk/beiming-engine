import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const {
  BEATS, EDIT, FACTS, HARBOUR, PARAMS_SPEC, SOURCE_FPS, SPLIT, SPLIT_RATE, SRC, S1, S_CROSS, TRAIL_SEC,
  evaluate, hullGap, hullLine, sourceFrameOf,
} = evalMod;
const ID = evalMod.CARD_ID;
const FPS = evalMod.NATIVE_FPS;
const TOTAL = FPS * evalMod.DURATION_SEC;
const stateAt = (frame, params = {}) => evaluate(makeTestCtx(), params, frame, 0).styleState;
const ALL = Array.from({ length: TOTAL }, (_, f) => stateAt(f));
const FREEZES = ['freeze1', 'freeze2', 'freeze3'];

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { oursColor: '#FFB000', rivalColor: '#30C0FF', spaceColor: '#E03020', freezeDesat: 0.7, punch: 1.07, grain: 0.06 },
  invalidParams: { grain: 0.5 },
  frames: [0, 96, 192],
  size: [64, 36],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(PARAMS_SPEC, card.params);
});

// A recording stand-in for a 2D context: every call is a no-op, text draws are logged with the active font.
function recordingContext(log) {
  const gradient = { addColorStop() {} };
  const state = { font: '10px sans-serif' };
  return new Proxy(state, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => gradient;
      if (key === 'measureText') {
        return (text) => {
          const px = Number(/(\d+(?:\.\d+)?)px/.exec(target.font)?.[1] ?? 10);
          return { width: String(text).length * px * 0.6 };
        };
      }
      if (key === 'fillText' || key === 'strokeText') return (text) => log.push([target.font, String(text)]);
      return () => {};
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
}

function renderLog(frames) {
  const log = [];
  const handle = compMod.create(makeTestCtx(), {});
  for (const f of frames) {
    handle.apply(f, 0);
    handle.object.renderCanvas(recordingContext(log), [1280, 720], ALL[f]);
  }
  handle.dispose();
  return log;
}

test(`${ID}: every drawn glyph is in the repo font subsets; Latin comes from the stroke font, which refuses unknown letters`, () => {
  const files = { NotoSansSC: ['NotoSansSC-var.woff2'], MaShanZheng: ['MaShanZheng-400.woff2'], Barlow: ['Barlow-500.woff2'] };
  const cover = {};
  for (const [family, names] of Object.entries(files)) {
    cover[family] = new Set();
    for (const n of names) for (const cp of fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap) cover[family].add(cp);
  }
  const frames = [];
  for (let f = 0; f < TOTAL; f += 2) frames.push(f);
  const log = renderLog(frames); // a missing stroke glyph throws, so a clean run proves the stroke text too
  const families = new Set();
  for (const [font, s] of log) {
    const m = /^(\d+) [\d.]+px "([^"]+)"$/.exec(font);
    assert.ok(m, `font must name exactly one repo family with no fallback: ${font}`);
    assert.ok(cover[m[2]], `unknown family ${m[2]}`);
    families.add(m[2]);
    for (const ch of s) assert.ok(cover[m[2]].has(ch.codePointAt(0)), `"${ch}" in "${s}" is not in the ${m[2]} subset under fonts/`);
  }
  assert.deepEqual([...families].sort(), ['Barlow', 'MaShanZheng', 'NotoSansSC']);
  assert.ok(log.some(([, s]) => s === '北冥'), 'the show bug is on screen');
  assert.throws(() => compMod.strokeWidth('JUMP', 10), /stroke font has no glyph/);
});

test(`${ID}: the bug and the score bar are on screen from frame 0, through rewind, freezes and the split`, () => {
  for (const f of [0, 1, Math.round(EDIT.rewind[0] * FPS) + 2, Math.round(EDIT.freeze3[0] * FPS) + 5, TOTAL - 1]) {
    const log = renderLog([f]);
    assert.ok(log.some(([, s]) => s === '北冥'), `bug missing at frame ${f}`);
    assert.ok(log.some(([, s]) => s === '远航') && log.some(([, s]) => s === '导航'), `score bar missing at frame ${f}`);
  }
});

test(`${ID}: watch it, then take it apart — every freeze follows play and holds one source frame`, () => {
  const segs = [];
  for (const st of ALL) {
    if (segs.at(-1)?.key !== st.seg) segs.push({ key: st.seg, frames: [] });
    segs.at(-1).frames.push(st);
  }
  assert.deepEqual(segs.map((s) => s.key), ['live', 'rewind', 'freeze1', 'slow', 'freeze2', 'splitPlay', 'freeze3']);
  for (const key of FREEZES) {
    const i = segs.findIndex((s) => s.key === key);
    assert.ok(['rewind', 'slow', 'splitPlay'].includes(segs[i - 1].key), `${key} must come straight after play`);
    const seg = segs[i];
    const len = seg.frames.length / FPS;
    assert.ok(len >= 1.75 && len <= 2.4, `${key} holds ${len.toFixed(2)} s; a freeze is about two seconds`);
    for (const st of seg.frames) {
      for (const [w, win] of st.windows.entries()) {
        assert.equal(sourceFrameOf(win.s), sourceFrameOf(seg.frames[0].windows[w].s), `${key}: the picture must not move during a freeze`);
      }
    }
  }
  // the rewind really runs backwards, from where live play stopped to the first freeze
  const rw = segs[1].frames.map((st) => st.windows[0].s);
  for (let k = 1; k < rw.length; k++) assert.ok(rw[k] <= rw[k - 1] + 1e-9);
  assert.ok(Math.abs(rw.at(-1) - S1) < 0.06 && rw[0] > S1 + 0.5);
});

test(`${ID}: one freeze, one finding; drawn who -> what -> finding`, () => {
  for (const key of FREEZES) {
    const b = BEATS[key];
    const who = Math.min(...Object.entries(b).filter(([k]) => /^ring/.test(k)).map(([, v]) => v[0]));
    const what = Math.min(...Object.entries(b).filter(([k]) => /link|patch|plan|path|drift|chalk/.test(k)).map(([, v]) => v[0]));
    assert.ok(who <= what, `${key}: ring the subject before drawing what happened`);
    assert.ok(b.label[0] > what + 0.25, `${key}: the finding lands after the marks`);
    const last = ALL.filter((st) => st.seg === key).at(-1);
    const findings = last.labels.filter((l) => l.size === 'finding');
    assert.equal(findings.length, 1, `${key} says exactly one thing`);
    const tFull = EDIT[key][0] + b.label[1];
    assert.ok(EDIT[key][1] - tFull >= 0.35, `${key}: the finding stays readable for a beat`);
  }
});

test(`${ID}: punch-in 1.035 -> 1 in 0.35 s then a slow creep; marks share the picture's transform`, () => {
  const f0 = Math.round(EDIT.freeze1[0] * FPS);
  const z = (f) => ALL[f].windows[0].zoom;
  assert.ok(Math.abs(z(f0) - PARAMS_SPEC.punch.default) < 1e-9, 'the punch starts big');
  const settle = f0 + Math.round(0.35 * FPS);
  assert.ok(Math.abs(z(settle) - 1) < 0.003);
  const end = Math.round(EDIT.freeze1[1] * FPS) - 1;
  assert.ok(z(end) > 1.008 && z(end) <= 1.012 + 1e-9, 'slow creep of about one per cent');
  // the punch is a scale about the focus: the focus stays put and every other mark moves away from it by `zoom`
  const st = ALL[f0 + 3];
  const win = st.windows[0];
  const flat = { ...win, zoom: 1 };
  const fo = compMod.windowToScreen(win, win.focus);
  assert.deepEqual(fo.map(Math.round), compMod.windowToScreen(flat, win.focus).map(Math.round));
  const [bow] = hullLine('yuan', win.s);
  const a = compMod.windowToScreen(win, [bow[0], 0, bow[1]]);
  const b = compMod.windowToScreen(flat, [bow[0], 0, bow[1]]);
  assert.ok(Math.abs((a[0] - fo[0]) - (b[0] - fo[0]) * win.zoom) < 1e-6);
});

test(`${ID}: three identity colours, each with one job, and every label bar names its subject's colour`, () => {
  const want = { yuan: 'ours', dao: 'rival', wu: 'rival' };
  for (const st of ALL) {
    for (const win of st.windows) {
      for (const o of win.overlays) {
        if (o.kind === 'ring' || o.kind === 'trail') assert.equal(o.role, want[o.boat]);
        if (o.kind === 'link') assert.equal(o.role, 'rival');
        if (o.kind === 'patch') assert.equal(o.role, 'space');
      }
    }
    for (const l of st.labels) {
      const role = { 'name-ours': 'ours', gap: 'space', drift: 'rival', clear: 'ours' }[l.id];
      assert.equal(l.role, role, `label ${l.id}`);
    }
  }
  const hue = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const mx = Math.max(r, g, b);
    const d = mx - Math.min(r, g, b);
    const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const hs = ['oursColor', 'rivalColor', 'spaceColor'].map((k) => hue(PARAMS_SPEC[k].default));
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const d = Math.abs(hs[i] - hs[j]);
    assert.ok(Math.min(d, 360 - d) > 40, 'role colours must not be confused');
  }
});

test(`${ID}: numbers are measured from the picture, not typed in`, () => {
  const gap = ALL.find((st) => st.labels.some((l) => l.id === 'gap')).labels.find((l) => l.id === 'gap');
  assert.equal(gap.zh, `距 ${Math.round(hullGap('dao', 'wu', S1))} m`);
  const clear = ALL.at(-1).labels.find((l) => l.id === 'clear');
  const nearest = Math.min(hullGap('yuan', 'dao', S_CROSS), hullGap('yuan', 'wu', S_CROSS));
  assert.equal(clear.zh, `还有 ${Math.round(nearest)} m`);
  assert.ok(FACTS.gapM > 4 && FACTS.clearanceM >= 1, 'the story needs an open middle and a tight squeeze');
  // stopwatch: counted source frames over the source rate; runs in slow play, stops yellow on the second freeze
  const slow = ALL.filter((st) => st.seg === 'slow');
  for (const st of slow) {
    assert.ok(!st.stopwatch.held);
    const n = st.stopwatch.value * SOURCE_FPS;
    assert.ok(Math.abs(n - Math.round(n)) < 1e-9, 'stopwatch shows whole source frames');
  }
  for (let k = 1; k < slow.length; k++) assert.ok(slow[k].stopwatch.value >= slow[k - 1].stopwatch.value);
  const held = ALL.filter((st) => st.seg === 'freeze2');
  for (const st of held) assert.deepEqual(st.stopwatch, { value: (SRC.f2 - SRC.f1) / SOURCE_FPS, held: true });
});

test(`${ID}: the score flips on the crossing frame and nowhere else`, () => {
  const [bow] = hullLine('yuan', SRC.cross / SOURCE_FPS);
  const [bowBefore] = hullLine('yuan', (SRC.cross - 1) / SOURCE_FPS);
  assert.ok(bow[1] <= HARBOUR.mouthZ && bowBefore[1] > HARBOUR.mouthZ, 'SRC.cross is the first frame past the mouth line');
  const flips = [];
  for (let f = 1; f < TOTAL; f++) if (ALL[f].score.ours !== ALL[f - 1].score.ours) flips.push(f);
  assert.equal(flips.length, 1);
  const st = ALL[flips[0]];
  assert.equal(sourceFrameOf(st.windows[0].s), SRC.cross);
  assert.ok(sourceFrameOf(ALL[flips[0] - 1].windows[0].s) < SRC.cross);
  assert.deepEqual([ALL[0].score.ours, st.score.ours], [FACTS.scoreBefore[0], FACTS.scoreBefore[0] + 1]);
  assert.ok(ALL[flips[0] + 3].score.roll > 0 && ALL[flips[0] + 3].score.roll < 1, 'the flip rolls with a flash');
});

test(`${ID}: dual-angle freeze — two 1:1 slices at their own speeds land on the crossing frame together`, () => {
  assert.notEqual(SPLIT_RATE.A, SPLIT_RATE.B);
  for (const key of ['A', 'B']) {
    const [x, , w, h] = SPLIT[key].rect;
    assert.ok(SPLIT[key].sliceX >= 0 && SPLIT[key].sliceX + w <= 1280, 'window is a slice of its own full frame');
    assert.equal(h, 720);
    assert.ok(x === 0 || x === 1280 - w);
  }
  assert.equal(SPLIT.B.rect[0] - (SPLIT.A.rect[0] + SPLIT.A.rect[2]), SPLIT.divider);
  const f3 = Math.round(EDIT.freeze3[0] * FPS);
  for (const w of ALL[f3].windows) assert.equal(sourceFrameOf(w.s), SRC.cross);
  for (const w of ALL[f3 - 1].windows) assert.ok(sourceFrameOf(w.s) < SRC.cross || Math.abs(w.s - S_CROSS) < 1 / SOURCE_FPS);
});

test(`${ID}: trails keep only the last 0.6 s; cuts are hard and the only transition is the slanted wipe`, () => {
  for (const st of ALL) {
    for (const win of st.windows) {
      for (const o of win.overlays) {
        if (o.kind !== 'trail') continue;
        const rate = st.seg === 'slow' ? evalMod.SLOW_RATE : SPLIT_RATE[win.cam];
        assert.ok((o.s1 - o.s0) / rate <= TRAIL_SEC + 1e-9);
      }
    }
  }
  const changes = [];
  for (let f = 1; f < TOTAL; f++) if (ALL[f].view !== ALL[f - 1].view) changes.push(f);
  assert.equal(changes.length, 1, 'full -> split happens once');
  assert.ok(ALL[changes[0]].wipe && ALL[changes[0] - 1].wipe, 'the cut hides under the wipe');
  assert.ok(ALL.every((st) => st.windows.every((w) => w.cam === 'A' || w.cam === 'B')));
});

test(`${ID}: the source clock is hidden in live play and reads the counted frame everywhere else in full view`, () => {
  for (const st of ALL) {
    if (st.seg === 'live') assert.equal(st.clock, null);
    else if (st.view === 'full') {
      assert.ok(st.clock);
      assert.equal(st.clock.frameNo, sourceFrameOf(st.windows[0].s) + 1);
      const icon = { rewind: 'rewind', freeze1: 'pause', freeze2: 'pause', slow: 'slow' }[st.seg];
      assert.equal(st.clock.icon, icon);
    }
  }
  assert.equal(ALL[0].mode, 'live');
  assert.ok(ALL.filter((st) => st.view === 'split').every((st) => st.mode === 'rep'));
});

test(`${ID}: process() is a light master pass — colour kept, grain only where asked`, () => {
  const h = compMod.create(makeTestCtx(), { grain: 0 });
  h.apply(10, 0);
  const W = 32;
  const H = 18;
  const src = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < src.length; i += 4) src.set([220, 190, 40, 255], i);
  const out = h.object.process(src, [W, H]);
  assert.ok(out[0] > out[2] + 120 && Math.abs(out[0] - 220) < 12, 'yellow stays yellow through the master pass');
  const out2 = h.object.process(src, [W, H]);
  assert.deepEqual(out, out2);
  h.dispose();
});
