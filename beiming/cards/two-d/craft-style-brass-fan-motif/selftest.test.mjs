import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { brassStops, doorLeafCorners, engrave, makeView } = compMod;
const { BULB_FLASH, CUES, FONT_SUBSETS, NATIVE_FPS, bulbLayout, evaluate, fanCrownLayout } = evalMod;
const ID = evalMod.CARD_ID;
const sec = (t) => Math.round(t * NATIVE_FPS);
const S = (t, params = {}) => evaluate(makeTestCtx(), params, sec(t), 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { accentColor: '#B03A5B', jewelColor: '#1E4A6E', rayCount: 40, fanRibs: 12, glow: 1.2 },
  invalidParams: { fanRibs: 40 },
  frames: [12, 132, 216],
});

/** A Canvas2D stand-in that records every call with the font / line width in force at that moment. */
function recorder() {
  const log = [];
  const state = { globalAlpha: 1, font: '10px sans-serif', lineWidth: 1, strokeStyle: '#000000', fillStyle: '#000000' };
  const gradient = () => ({ stops: [], addColorStop(at, c) { this.stops.push([at, c]); } });
  const ctx = new Proxy({}, {
    get(_, k) {
      if (k in state) return state[k];
      if (k === 'createLinearGradient' || k === 'createRadialGradient') return () => gradient();
      if (k === 'measureText') return (txt) => ({ width: String(txt).length * 10 });
      return (...args) => { log.push({ op: k, args, font: state.font, lineWidth: state.lineWidth, strokeStyle: state.strokeStyle }); };
    },
    set(_, k, v) { state[k] = v; return true; },
  });
  return { ctx, log };
}

const rgbOf = (cssColor) => cssColor.match(/\d+/g).slice(0, 3).map(Number);
const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test(`${ID}: PARAMS_SPEC equals card.json params; film runs at 24 fps`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
  assert.equal(NATIVE_FPS, 24);
});

test(`${ID}: every on-screen glyph comes from a repo font subset, one family per font string, no fallback`, () => {
  const seen = new Set();
  for (const t of [0.5, 1.75, 2.6, 7.75, 8.3, 9.1, 9.9]) {
    const { ctx, log } = recorder();
    const h = compMod.create(makeTestCtx(), {});
    h.apply(sec(t), 0);
    h.object.renderCanvas(ctx, [1280, 720]);
    for (const call of log.filter((c) => c.op === 'fillText' || c.op === 'strokeText')) {
      const m = /^\d+ \d+px "([^"]+)"$/.exec(call.font);
      assert.ok(m, `font "${call.font}" must name exactly one quoted family and nothing else`);
      const subset = FONT_SUBSETS[m[1]];
      assert.ok(subset, `family ${m[1]} is not one of the repo font subsets`);
      for (const ch of String(call.args[0])) {
        assert.ok(subset.includes(ch), `"${ch}" is not in the ${m[1]} subset`);
        seen.add(ch);
      }
    }
  }
  for (const ch of '北冥远洋0369') assert.ok(seen.has(ch), `expected "${ch}" on screen`);
});

test(`${ID}: story hits land on the 120 BPM grid and on whole frames`, () => {
  const hits = [...CUES.gaugeTicks, CUES.doorsOpen[0], ...CUES.fanOpen, CUES.plaque[0], ...CUES.bulbOn];
  for (const at of hits) {
    assert.ok(Number.isInteger(at * 4), `${at}s is not on an eighth of the beat`);
    assert.ok(Number.isInteger(at * NATIVE_FPS), `${at}s is not a whole frame`);
  }
});

test(`${ID}: the centre axis is sacred — doors, fans and bulbs are mirror images about it`, () => {
  for (const eyeZ of [989, 600, 300]) {
    const view = makeView(eyeZ);
    for (const ang of [0, 0.4, 1.2, evalMod.DOOR_MAX_RAD]) {
      const L = doorLeafCorners(view, -1, ang);
      const R = doorLeafCorners(view, 1, ang);
      L.forEach(([x, y], i) => {
        assert.ok(Math.abs(x + R[i][0] - 1280) < 1e-6 && Math.abs(y - R[i][1]) < 1e-6, `door corner ${i} not mirrored at ${ang} rad`);
      });
    }
  }
  const fans = fanCrownLayout();
  for (const f of fans) {
    const twin = fans.find((o) => o.j === -f.j);
    assert.ok(Math.abs(f.dir + twin.dir + Math.PI) < 1e-9 && f.cue === twin.cue, `fan ${f.j} has no mirrored twin`);
  }
  const bulbs = bulbLayout();
  bulbs.forEach((b, i) => {
    const twin = bulbs[bulbs.length - 1 - i];
    assert.equal(b.dx + twin.dx, 0, `bulb ${i} has no mirrored twin`);
    assert.equal(b.cue, twin.cue);
  });
});

test(`${ID}: everything unfolds from the centre — point, axis, rays, arch, then the doors split at the seam`, () => {
  const first = (key, lim = 0.99) => {
    for (let f = 0; f < 240; f++) if (evaluate({}, {}, f, 0).styleState[key] >= lim) return f;
    return Infinity;
  };
  const s0 = S(0);
  assert.ok(s0.spark === 1 && s0.axis === 0 && s0.wallRays === 0 && s0.arch === 0, 'frame 0 is a single gold point');
  assert.ok(first('axis') < first('wallRays') && first('wallRays') < first('arch'), 'axis lands, then rays, then the arch');
  for (let f = 0; f <= sec(CUES.doorsOpen[0]); f++) assert.equal(evaluate({}, {}, f, 0).styleState.doorAngle, 0, `doors must stay shut at frame ${f}`);
  let peak = 0;
  for (let f = 0; f < 240; f++) peak = Math.max(peak, evaluate({}, {}, f, 0).styleState.doorAngle);
  assert.ok(Math.abs(S(CUES.doorsOpen[1]).doorAngle - evalMod.DOOR_MAX_RAD) < 1e-9, 'doors at rest at 105° once the move ends');
  assert.ok(peak > evalMod.DOOR_MAX_RAD && peak < evalMod.DOOR_MAX_RAD * 1.06, 'a small mechanical settle, not a bounce');
});

test(`${ID}: counted light — one mirrored group per eighth, 1.6x ignition flash settling within 0.18 s`, () => {
  for (const t of [0, 5, 7.9]) for (const b of S(t).bulbs) assert.equal(b.level, evalMod.BULB_IDLE);
  CUES.bulbOn.forEach((cue, ring) => {
    const at = S(cue);
    const lit = at.bulbs.filter((b) => b.level >= 1);
    assert.equal(lit.length, 2 * ring + 1, `at ${cue}s exactly ${2 * ring + 1} bulbs are lit`);
    for (const b of at.bulbs.filter((x) => x.ring === ring)) assert.equal(b.level, BULB_FLASH, 'ignition flash');
    const settled = evaluate({}, {}, sec(cue) + Math.ceil(evalMod.BULB_SETTLE_SEC * NATIVE_FPS), 0).styleState;
    for (const b of settled.bulbs.filter((x) => x.ring === ring)) assert.equal(b.level, 1, 'settled to steady light');
  });
  const chase = S(9.55).bulbs.map((b) => b.level);
  assert.ok(Math.max(...chase) > 1.2, 'a chase runs across the lit row');
  assert.deepEqual(chase, [...chase].reverse(), 'the chase runs out from the centre, symmetric');
});

test(`${ID}: fans open one mirrored pair per beat from the top outward`, () => {
  [1, 3, 5, 7].forEach((n, i) => {
    const open = S(CUES.fanOpen[i] + CUES.fanOpenDur).fans.filter((f) => f.open > 0.95);
    assert.equal(open.length, n, `${n} fans open after beat ${i}`);
    assert.ok(open.some((f) => f.j === 0), 'the top fan opens first');
  });
  assert.ok(S(4.9).fans.every((f) => f.open === 0));
});

test(`${ID}: the creature is drawn on twos while the camera moves on ones`, () => {
  const st = (f) => evaluate({}, {}, f, 0).styleState;
  let steps = 0;
  for (let f = sec(CUES.kunRise[0]); f < sec(CUES.kunRise[1]); f += 2) {
    assert.equal(st(f).kun.y, st(f + 1).kun.y, `frames ${f} and ${f + 1} share one drawing`);
    if (st(f + 2).kun.y !== st(f).kun.y) steps++;
  }
  assert.ok(steps > 15, 'the rise actually advances every other frame');
  for (let f = sec(CUES.dolly[0]) + 1; f < sec(CUES.dolly[1]); f++) {
    assert.notEqual(st(f).eyeZ, st(f + 1).eyeZ, `camera must move on every frame (${f})`);
  }
});

test(`${ID}: brass is banded metal — dark, light, a hot band at the sheen, light, dark`, () => {
  for (const s of [0.3, 0.45, 0.7]) {
    const stops = brassStops(s);
    const L = stops.map((x) => luma(x.rgb));
    const hot = L.indexOf(Math.max(...L));
    assert.equal(stops[hot].at, s, 'the hottest stop sits at the sheen position');
    for (let i = 1; i <= hot; i++) assert.ok(L[i] >= L[i - 1], 'brightens into the band');
    const back = stops.findIndex((x, i) => i > hot && x.rgb === stops[0].rgb);
    for (let i = hot + 1; i <= back; i++) assert.ok(L[i] <= L[i - 1], 'darkens out of the band');
    for (let i = 1; i < stops.length; i++) assert.ok(stops[i].at >= stops[i - 1].at && stops[i].at <= 1);
  }
});

test(`${ID}: the engraved line is three passes — a wider dark cut, the metal line, a fine glint`, () => {
  const { ctx, log } = recorder();
  engrave(ctx, [[0, 0], [100, 40]], { w: 2 });
  const strokes = log.filter((c) => c.op === 'stroke');
  assert.deepEqual(strokes.map((c) => c.lineWidth), [3.8, 2, 0.6]);
  assert.ok(luma(rgbOf(strokes[0].strokeStyle)) < 50, 'the cut under the line is dark');
  assert.equal(typeof strokes[1].strokeStyle, 'object', 'the line itself is a metal gradient, not a flat yellow');
  const thin = recorder();
  engrave(thin.ctx, [[0, 0], [100, 0]], { w: 1.2 });
  assert.equal(thin.log.filter((c) => c.op === 'stroke').length, 2, 'hairlines skip the glint pass');
  const part = recorder();
  engrave(part.ctx, [[0, 0], [100, 0]], { w: 2, part: 0.25 });
  assert.equal(Math.max(...part.log.filter((c) => c.op === 'lineTo').map((c) => c.args[0])), 25, 'part draws the line on');
});

test(`${ID}: process() keeps only the accent hue as colour; the rest goes to brass over lacquer or the jewel tone`, () => {
  const [w, h] = [64, 36];
  const src = makeTestPatternRgba(w, h);
  const run = (params) => {
    const hd = compMod.create(makeTestCtx(), params);
    hd.apply(sec(5), 0);
    return hd.object.process(src, [w, h]);
  };
  const classify = (out) => {
    let accent = 0, jewel = 0, brass = 0;
    for (let i = 0; i < out.length; i += 4) {
      const [r, g, b] = [out[i], out[i + 1], out[i + 2]];
      if (r > g + 40 && r > b + 40) accent++;
      else if (b > r || g > r) jewel++;
      else {
        assert.ok(r + 1 >= g && g + 1 >= b, `off-palette pixel ${r},${g},${b}`);
        brass++;
      }
    }
    return { accent, jewel, brass };
  };
  const def = classify(run({}));
  assert.ok(def.accent >= 20, `the red subject survives as the one colour (${def.accent})`);
  assert.ok(def.jewel > 0 && def.brass > def.accent, 'cool areas take the jewel tone, the rest is brass');
  const blueAccent = classify(run({ accentColor: '#2050C0' }));
  assert.ok(blueAccent.accent < def.accent / 4, 'a red area is no longer kept once the accent is blue');
});
