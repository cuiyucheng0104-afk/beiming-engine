import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { CUES, TOTAL_FRAMES, BEAT_FRAMES, NATIVE_FPS, PALETTE, SCENE_GROUND, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const S = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;
const ALL = Array.from({ length: TOTAL_FRAMES }, (_, f) => S(f));
const defaults = ALL[0].params;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: {
    registerPx: 7, registerJitterPx: 2.5, inkPx: 5, lineBreaks: 0.3, holdFrames: 3,
    grainAmount: 0.14, vignette: 0.35, productColor: '#C04A7A', accentColor: '#2F6FB0',
  },
  invalidParams: { holdFrames: 5 },
  frames: [19, 96, 182],
});

/** A Canvas2D stand-in that records every call with the font and fill in force. */
function recorder() {
  const log = [];
  const state = { font: '10px sans-serif', fillStyle: '#000000' };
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
const hand = (st, scene, side) => st[scene].fisher[side].to;
const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test(`${ID}: PARAMS_SPEC equals card.json; 24 fps on a 120 BPM grid; every cue on the half-beat`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 24);
  assert.equal(BEAT_FRAMES, 12);
  // recoil and settle are follow-through, timed off the hit; every cue that starts something sits on the grid
  const flat = JSON.stringify(CUES, (k, v) => (k === 'recoil' || k === 'settle' ? undefined : v)).match(/\d+/g).map(Number);
  for (const f of flat) assert.equal(f % (BEAT_FRAMES / 2), 0, `cue ${f} is off the half-beat grid`);
  assert.equal(CUES.present.hit % BEAT_FRAMES, 0, 'the present gesture lands on a beat');
  assert.equal(CUES.tap.hit % BEAT_FRAMES, 0, 'the compass tap lands on a beat');
});

test(`${ID}: on twos — a drawing holds two frames; the camera, iris and wipe move every frame`, () => {
  const drawn = (st) => ({ d: st.drawing, reg: st.register, hook: { ...st.hook, camera: 0, rays: 0 }, step: { ...st.step, camera: 0, leader: 0, caption: 0 }, lockup: { ...st.lockup, arrows: 0 } });
  for (let f = 0; f + 1 < TOTAL_FRAMES; f += 2) assert.deepEqual(drawn(ALL[f + 1]), drawn(ALL[f]), `frames ${f} and ${f + 1} must be one drawing`);
  assert.notEqual(ALL[21].hook.camera.z, ALL[20].hook.camera.z, 'the push moves on ones');
  assert.notEqual(ALL[51].layers.over.r, ALL[50].layers.over.r, 'the iris opens on ones');
  assert.notEqual(ALL[125].layers.over.edge, ALL[124].layers.over.edge, 'the page wipe moves on ones');
  const three = S(31, { holdFrames: 3 });
  assert.equal(three.heldFrame, 30);
});

test(`${ID}: colour cels sit down-right of the ink line, re-rolled every drawing and never inside one`, () => {
  const base = defaults.registerPx;
  const jit = defaults.registerJitterPx;
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    for (const seed of [0, 17, 905]) {
      const [dx, dy] = evalMod.celShift(ALL[f].drawing, seed, defaults);
      assert.ok(dx > 0 && dy > 0, `cel ${seed} at frame ${f} is not down-right (${dx}, ${dy})`);
      assert.ok(Math.hypot(dx, dy) <= base + jit * Math.SQRT2 + 1e-9);
      assert.ok(Math.hypot(dx, dy) >= base - jit * Math.SQRT2 - 1e-9);
    }
  }
  let changes = 0;
  for (let f = 2; f < TOTAL_FRAMES; f += 2) if (ALL[f].register.dx !== ALL[f - 2].register.dx) changes++;
  assert.ok(changes > 100, `register re-rolls on most drawings (${changes})`);
  const off = S(40, { registerPx: 0, registerJitterPx: 0 }).register;
  assert.deepEqual([off.dx, off.dy], [0, 0], 'registerPx 0 prints in register');
});

test(`${ID}: the ink ribbon breathes within ±40 % and leaves 12–25 % of its length open`, () => {
  const line = Array.from({ length: 401 }, (_, i) => [i * 10, 0]);
  const w = defaults.inkPx;
  const runs = compMod.ribbonRuns(line, w, { seed: 7, breaks: defaults.lineBreaks, taper: false });
  let inked = 0;
  for (const run of runs) {
    inked += run[run.length - 1][5] - run[0][5];
    for (const s of run) assert.ok(s[4] >= w * 0.3 - 1e-9 && s[4] <= w * 0.7 + 1e-9, `half width ${s[4]}`);
  }
  const open = 1 - inked / 4000;
  assert.ok(open >= 0.12 && open <= 0.25, `open share ${open.toFixed(3)}`);
  assert.ok(runs.length > 20, 'many short breaks, not one long gap');
  assert.equal(compMod.ribbonRuns(line, w, { seed: 7, breaks: 0 }).length, 1, 'breaks 0 draws one unbroken run');
  const tapered = compMod.ribbonRuns(line, w, { seed: 7, breaks: 0 })[0];
  assert.ok(tapered[0][4] < tapered[200][4], 'open strokes taper at their ends');
});

test(`${ID}: the body is a held drawing — only hands, eyes and mouth change inside a scene`, () => {
  for (const scene of ['hook', 'step', 'lockup']) {
    const first = ALL[0][scene].fisher;
    const seen = { near: new Set(), far: new Set(), eye: new Set(), mouth: new Set() };
    for (const st of ALL) {
      const p = st[scene].fisher;
      assert.deepEqual([p.x, p.y, p.s, p.dir], [first.x, first.y, first.s, first.dir], `${scene} body moved`);
      seen.near.add(p.near.to.join()); seen.far.add(p.far.to.join()); seen.eye.add(p.eye); seen.mouth.add(p.mouth);
    }
    assert.ok(seen.near.size + seen.far.size > 4, `${scene}: a hand acts`);
    assert.ok(seen.eye.size >= 2 && seen.mouth.size >= 2, `${scene}: the face acts`);
  }
});

test(`${ID}: each hand action winds up the other way, strikes in ≤ 0.25 s on the beat, then recoils 6–10 px and settles`, () => {
  const cases = [
    { scene: 'hook', side: 'near', c: CUES.present },
    { scene: 'step', side: 'far', c: CUES.tap },
  ];
  for (const { scene, side, c } of cases) {
    const restP = hand(ALL[c.antic ?? c.lift], scene, side);
    const cockP = hand(ALL[c.cock], scene, side);
    const hitP = hand(ALL[c.hit], scene, side);
    const toHit = [hitP[0] - restP[0], hitP[1] - restP[1]];
    const wind = [cockP[0] - restP[0], cockP[1] - restP[1]];
    assert.ok(toHit[0] * wind[0] + toHit[1] * wind[1] < 0, `${scene}: anticipation goes against the action`);
    assert.ok((c.hit - c.cock) / NATIVE_FPS <= 0.25 + 1e-9, `${scene}: the strike is fast`);
    assert.notDeepEqual(hand(ALL[c.hit - 2], scene, side), hitP, `${scene}: still travelling one drawing before the hit`);
    const recoil = gap(hand(ALL[c.recoil], scene, side), hitP) * ALL[0][scene].fisher.s;
    assert.ok(recoil >= 6 && recoil <= 10, `${scene}: recoil ${recoil.toFixed(1)} px`);
    assert.deepEqual(hand(ALL[c.settle + 2], scene, side), hand(ALL[c.settle], scene, side), `${scene}: settles`);
  }
});

test(`${ID}: the compass needle wanders, swings past the heading after the tap, and stops exactly on 45°`, () => {
  const before = new Set(ALL.slice(60, CUES.tap.hit).map((s) => s.step.needle));
  assert.ok(before.size > 4, 'the needle wanders before the tap');
  const after = ALL.slice(CUES.tap.hit, CUES.tap.hit + 12).map((s) => s.step.needle - evalMod.HEADING);
  assert.ok(after.some((v) => v > 0) && after.some((v) => v < 0), 'it swings past the heading');
  assert.equal(ALL[CUES.tap.rest].step.needle, evalMod.HEADING);
  assert.equal(evalMod.HEADING, Math.PI / 4);
});

test(`${ID}: pop-ins overshoot and are back to full size within 0.25 s`, () => {
  for (const [path, start] of [['step.tag', CUES.tag], ['step.callout', CUES.callout], ['hook.stamp', CUES.stamp]]) {
    const [a, b] = path.split('.');
    const series = ALL.slice(start - 2, start + 8).map((s) => s[a][b]);
    assert.equal(series[0], 0, `${path} hidden before its cue`);
    assert.ok(Math.max(...series) > 1.1, `${path} overshoots`);
    assert.equal(ALL[start + 6][a][b], 1, `${path} settles at full size`);
  }
  CUES.medals.forEach((m, i) => assert.ok(ALL[m + 4].lockup.medals[i] > 1.1, `medallion ${i + 1} overshoots`));
});

test(`${ID}: transitions are circles and page turns, never dissolves; the end holds dead still for ≥ 3 s`, () => {
  for (let f = CUES.iris[0] + 1; f < CUES.iris[1]; f++) assert.ok(ALL[f].layers.over.r > ALL[f - 1].layers.over.r);
  assert.equal(ALL[CUES.iris[0]].layers.over.kind, 'iris');
  for (let f = CUES.wipe[0] + 1; f < CUES.wipe[1]; f++) assert.ok(ALL[f].layers.over.edge < ALL[f - 1].layers.over.edge);
  for (const st of ALL) if (st.layers.over) assert.ok(['iris', 'wipe'].includes(st.layers.over.kind));
  assert.ok((TOTAL_FRAMES - CUES.still) / NATIVE_FPS >= 3);
  const frozen = ALL[CUES.still].lockup;
  for (let f = CUES.still; f < TOTAL_FRAMES; f++) {
    assert.deepEqual(ALL[f].lockup, frozen, `lockup moves at frame ${f}`);
    assert.equal(ALL[f].layers.base, 'lockup');
    assert.equal(ALL[f].layers.over, null);
  }
});

test(`${ID}: one ground per scene; the product and the presenter's accent never stand on their own colour`, () => {
  const grounds = Object.values(SCENE_GROUND);
  for (let i = 1; i < grounds.length; i++) assert.ok(dist(grounds[i], grounds[i - 1]) > 60, 'neighbouring scenes change ground');
  for (const g of grounds) {
    assert.ok(dist(g, defaults.productColor) > 80, `product on ${g}`);
    assert.ok(dist(g, defaults.accentColor) > 60, `accent on ${g}`);
  }
  for (const st of ALL) assert.equal(st.productColor, defaults.productColor, 'the product keeps one colour all film');
  assert.ok(dist(defaults.productColor, defaults.accentColor) > 120, 'product and accent are different hues');
  assert.ok(dist(PALETTE.ink, '#000000') > 30 && dist(PALETTE.paper, '#FFFFFF') > 30, 'warm ink and paper, not pure black and white');
});

test(`${ID}: every glyph comes from a repo font subset, one family per font, flat fills only, no bitmaps`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2', Barlow: 'Barlow-500.woff2' };
  const cover = {};
  for (const [family, n] of Object.entries(files)) cover[family] = fontInfo(fs.readFileSync(new URL(`../../../../fonts/${n}`, import.meta.url))).cmap;
  const seen = new Set();
  for (let f = 0; f < TOTAL_FRAMES; f += 3) {
    const { ctx, log } = recorder();
    compMod.paintFrame(ctx, [1280, 720], ALL[f]);
    for (const call of log) {
      assert.ok(!['createLinearGradient', 'createRadialGradient', 'createConicGradient', 'drawImage', 'putImageData'].includes(call.op), `${call.op} at frame ${f}`);
      if (call.op !== 'fillText' && call.op !== 'strokeText') continue;
      const m = /^(\d{3}) \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one family and no fallback`);
      assert.ok(cover[m[2]], `family ${m[2]} is not a repo subset`);
      for (const ch of String(call.args[0])) {
        assert.ok(cover[m[2]].has(ch.codePointAt(0)), `"${ch}" is not in the ${m[2]} subset (frame ${f})`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '北冥远航提醒导发送回洋1234500:km') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
  assert.ok(!seen.has('°'), 'the degree sign is drawn as a ring, not typed');
});

test(`${ID}: paintFrame is a pure function of the state it is given`, () => {
  const draw = (f) => {
    const { ctx, log } = recorder();
    compMod.paintFrame(ctx, [640, 360], ALL[f]);
    return JSON.stringify(log);
  };
  for (const f of [30, 54, 96, 126, 200]) assert.equal(draw(f), draw(f));
  const h = compMod.create(makeTestCtx(), {});
  const viaHandle = (applied) => {
    const { ctx, log } = recorder();
    h.apply(applied, 0);
    h.object.renderCanvas(ctx, [640, 360], ALL[96]);
    return JSON.stringify(log);
  };
  assert.equal(viaHandle(0), viaHandle(239), 'renderCanvas ignores whatever frame was applied before');
});

test(`${ID}: the print finish keeps ink solid, grains the paint, darkens the corners warm, and its tooth rides the register`, () => {
  const [w, h] = [160, 90];
  const flat = (rgb) => {
    const buf = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < buf.length; i += 4) buf.set([...rgb, 255], i);
    return buf;
  };
  const hd = compMod.create(makeTestCtx(), { vignette: 0 });
  hd.apply(40, 0);
  const ink = parseHexColor(PALETTE.ink);
  const outInk = hd.object.process(flat(ink), [w, h]);
  const outPaint = hd.object.process(flat(parseHexColor(PALETTE.paper)), [w, h]);
  const spread = (buf) => {
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < buf.length; i += 4) {
      lo = Math.min(lo, buf[i + 1]);
      hi = Math.max(hi, buf[i + 1]);
    }
    return hi - lo;
  };
  assert.ok(spread(outInk) < 24, `ink stays nearly solid (spread ${spread(outInk)})`);
  assert.ok(spread(outPaint) > 2 * spread(outInk), 'paint carries the dry-brush tooth');

  const vg = compMod.create(makeTestCtx(), { grainAmount: 0, vignette: 0.3 });
  vg.apply(40, 0);
  const out = vg.object.process(flat([230, 220, 200]), [w, h]);
  const at = (x, y) => (y * w + x) * 4;
  const corner = out.subarray(at(0, 0), at(0, 0) + 3);
  const centre = out.subarray(at(w / 2, h / 2), at(w / 2, h / 2) + 3);
  assert.ok(corner[0] < centre[0] && corner[2] < centre[2], 'corners darker than the centre');
  assert.ok(centre[2] - corner[2] > centre[0] - corner[0], 'the vignette is warm: blue drops faster than red');

  const run = (f) => {
    hd.apply(f, 0);
    return hd.object.process(flat(parseHexColor(PALETTE.paper)), [w, h]);
  };
  assert.deepEqual(run(40), run(41), 'same drawing, same tooth');
  assert.notDeepEqual(run(40), run(46), 'the tooth moves with the colour cel on a new drawing');
});
