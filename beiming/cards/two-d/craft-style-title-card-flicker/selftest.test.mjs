import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const { REEL, TITLE_CARDS, MOODS, FISHER_TRACKS, SLIPS, NATIVE_FPS: FPS, TOTAL_FRAMES: TOTAL, evaluate } = evalMod;
const ID = evalMod.CARD_ID;
const at = (f, params = {}) => evaluate(makeTestCtx(), params, f, 0).styleState;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { crankFps: 12, sepia: 0.36, wear: 0.95, hatchPitch: 9.5, curtainVelvet: '#203A5C' },
  invalidParams: { wear: 2 },
  frames: [0, 96, 192],
});

test(`${ID}: PARAMS_SPEC equals card.json params`, () => {
  const card = JSON.parse(fs.readFileSync(new URL('./card.json', import.meta.url), 'utf8'));
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: cards and scenes alternate end to end over 10 s, and every card stays up long enough to read twice`, () => {
  assert.equal(REEL[0].from, 0);
  assert.equal(REEL.at(-1).to, TOTAL);
  for (let i = 0; i < REEL.length; i++) {
    if (i > 0) {
      assert.equal(REEL[i].from, REEL[i - 1].to, 'shots butt end to end');
      assert.notEqual(REEL[i].kind, REEL[i - 1].kind, 'a card is always followed by picture and back');
    }
    assert.equal(at(REEL[i].from).shot.key, REEL[i].key);
    if (REEL[i].kind === 'card') {
      const hold = (REEL[i].to - REEL[i].from) / FPS;
      const need = evalMod.cardHoldNeed(TITLE_CARDS[REEL[i].key]);
      assert.ok(hold >= need, `${REEL[i].key} holds ${hold.toFixed(2)} s, needs ${need.toFixed(2)} s`);
    }
  }
});

test(`${ID}: picture motion advances on hand-crank ticks while the print changes on every printed frame`, () => {
  const distinctTm = (from, to, params) => new Set(Array.from({ length: to - from }, (_, i) => at(from + i, params).scene.tm)).size;
  // one second of the calm pier (16 per second) and one of the surge (crank + 2)
  assert.ok(Math.abs(distinctTm(58, 82, {}) - 16) <= 1, `calm passage sampled at ${distinctTm(58, 82, {})}/s`);
  assert.ok(Math.abs(distinctTm(174, 198, {}) - 18) <= 1, `surge passage sampled at ${distinctTm(174, 198, {})}/s`);
  assert.ok(Math.abs(distinctTm(58, 82, { crankFps: 12 }) - 12) <= 1, 'the crank rate follows the param');
  let held = 0;
  for (let f = 58; f < 82; f++) {
    const a = at(f);
    const b = at(f + 1);
    if (a.scene.tm === b.scene.tm) held++;
    assert.notEqual(a.print.grainSeed, b.print.grainSeed, 'grain is new on every printed frame');
    assert.notEqual(a.print.flicker, b.print.flicker, 'flicker is new on every printed frame');
  }
  assert.ok(held >= 6, `some printed frames must repeat the picture (held ${held})`);
});

test(`${ID}: the ink is redrawn on twos and the hatch lines move between redraws`, () => {
  for (let f = 0; f < TOTAL - 2; f += 2) {
    assert.equal(at(f).boil, at(f + 1).boil);
    assert.notEqual(at(f + 1).boil, at(f + 2).boil);
  }
  let moved = 0;
  for (let y = 0; y < 30; y++) for (let x = 0; x < 30; x++) if (compMod.hatchCover(0.3, x, y, 7, 10) !== compMod.hatchCover(0.3, x, y, 7, 11)) moved++;
  assert.ok(moved > 300, `hatch lines must move between boil steps (${moved}/900 changed)`);
});

test(`${ID}: lights stay clean, darks are hatched at 45 degrees, the deepest are cross-hatched`, () => {
  const { hatchCover, HATCH_LIGHT, HATCH_CROSS, washStep } = compMod;
  const mean = (v) => {
    let s = 0;
    for (let y = 0; y < 48; y++) for (let x = 0; x < 48; x++) s += hatchCover(v, x, y, 7, 3);
    return s / (48 * 48);
  };
  assert.equal(mean(HATCH_LIGHT), 0);
  assert.equal(mean(0.9), 0);
  const tones = [0.55, 0.45, 0.32, 0.15, 0];
  const cover = tones.map(mean);
  for (let i = 1; i < cover.length; i++) assert.ok(cover[i] > cover[i - 1], `darker must be more hatched: ${cover.map((c) => c.toFixed(2)).join(' ')}`);
  // single set above the cross threshold: constant along x+y=const (the 45-degree line), varying across it
  let along = 0;
  let across = 0;
  const v = (HATCH_LIGHT + HATCH_CROSS) / 2;
  for (let y = 1; y < 40; y++) {
    for (let x = 1; x < 40; x++) {
      along += Math.abs(hatchCover(v, x + 1, y - 1, 7, 3) - hatchCover(v, x, y, 7, 3));
      across += Math.abs(hatchCover(v, x + 1, y + 1, 7, 3) - hatchCover(v, x, y, 7, 3));
    }
  }
  assert.ok(across > 4 * along, `lines must run at 45 degrees (along ${along.toFixed(1)}, across ${across.toFixed(1)})`);
  assert.deepEqual([0.05, 0.3, 0.5, 0.95].map(washStep), [0, 0.25, 0.5, 1], 'wash sits in five flat steps');
});

test(`${ID}: the border follows the feeling: a grand double rule for the title, a heavy shaking rule for the shout`, () => {
  const title = at(30).card;
  const shout = at(140).card;
  assert.equal(title.border, 'grand');
  assert.equal(shout.border, 'shout');
  assert.deepEqual([at(20).card.shake, at(21).card.shake], [{ dx: 0, dy: 0, rot: 0 }, { dx: 0, dy: 0, rot: 0 }]);
  const shakes = new Set();
  for (let f = 128; f < 172; f++) shakes.add(JSON.stringify(at(f).card.shake));
  assert.ok(shakes.size > 40, 'the shouted words shake on every printed frame');
  for (let f = 128; f < 172; f++) assert.ok(Math.abs(at(f).card.shake.dx) <= 4 && Math.abs(at(f).card.shake.rot) <= 0.012);
});

test(`${ID}: the print is warmer and cleaner in calm passages, colder, more worn and faster-cranked in alarm`, () => {
  const calm = at(70).mood;
  const alarm = at(150).mood;
  const surge = at(190).mood;
  const courtesy = at(230).mood;
  assert.ok(calm.sepia > alarm.sepia + 0.1 && calm.sepia > surge.sepia + 0.1, 'calm is warmer');
  assert.ok(calm.wear < alarm.wear && calm.wear < surge.wear, 'calm is cleaner');
  assert.ok(courtesy.sepia > surge.sepia && courtesy.wear < surge.wear, 'the ending turns warm and clean again');
  assert.ok(surge.crank > calm.crank, 'panic is cranked faster');
  assert.ok(MOODS.every((m) => Number.isInteger(m.at)), 'mood changes sit on printed frames');
});

test(`${ID}: poses come from eased keyframes; only the turn and the double take snap`, () => {
  const scenes = [];
  for (let f = 0; f < TOTAL; f++) {
    const s = at(f).scene;
    if (s) scenes.push([f, s.fisher]);
  }
  // an eased segment moves at most 3x its average speed; one printed frame is at most one crank tick (1/16 s)
  const limits = {};
  for (const ch of ['crouch', 'lean', 'rod', 'nod', 'hatHand', 'hatRaise']) {
    const tr = FISHER_TRACKS[ch];
    let slope = 0;
    for (let i = 1; i < tr.length; i++) slope = Math.max(slope, Math.abs(tr[i][1] - tr[i - 1][1]) / (tr[i][0] - tr[i - 1][0]));
    limits[ch] = (3 * slope) / 16 + 1e-9;
  }
  const snapKeys = Object.entries(FISHER_TRACKS).filter(([, tr]) => tr.some((k) => k[2] === 'snap')).map(([ch]) => ch);
  assert.deepEqual(snapKeys, ['hatJump'], 'the only snapped channel is the hat jumping off in the double take');
  for (let i = 1; i < scenes.length; i++) {
    const [f0, a] = scenes[i - 1];
    const [f1, b] = scenes[i];
    if (f1 !== f0 + 1) continue;
    for (const [ch, lim] of Object.entries(limits)) {
      assert.ok(Math.abs(b[ch] - a[ch]) <= lim, `${ch} jumps ${Math.abs(b[ch] - a[ch]).toFixed(3)} between frames ${f0} and ${f1}`);
    }
  }
  const flips = (key) => scenes.filter(([, s], i) => i > 0 && scenes[i - 1][1][key] !== s[key]).map(([f]) => f);
  assert.equal(flips('facing').length, 2, 'the body turns twice: to admire the catch, then to face the Kun');
  const head = flips('headFacing');
  assert.equal(head.length, 4, 'turn, glance, look away, snap back');
  assert.ok(head[2] - head[1] <= 3, `the first glance is a snap of at most three printed frames (${head[2] - head[1]})`);
  assert.ok(Object.values(FISHER_TRACKS).every((tr) => tr.every((k, i) => i === 0 || k[0] > tr[i - 1][0])), 'keys are in time order');
});

test(`${ID}: the post filter puts any picture in a 4:3 gate between velvet drapes, warm monochrome inside`, () => {
  const W = 128;
  const H = 72;
  const h = compMod.create(makeTestCtx(), {});
  h.apply(70, 0);
  const out = h.object.process(makeTestPatternRgba(W, H), [W, H]);
  const g = compMod.gateBox(W, H);
  assert.equal(g.w, 96);
  let inside = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const [r, gg, b] = [out[i], out[i + 1], out[i + 2]];
      if (x < g.x || x >= g.x + g.w) {
        assert.ok(r > gg && r > b, `outside the gate must be red velvet at ${x},${y}: ${r},${gg},${b}`);
      } else if (x > g.x + g.w * 0.15 && x < g.x + g.w * 0.85 && y > H * 0.15 && y < H * 0.85) {
        inside++;
        assert.ok(r >= gg && gg >= b, `inside the gate must be warm silver at ${x},${y}: ${r},${gg},${b}`);
        assert.ok(r - b <= 40, `inside the gate must stay monochrome at ${x},${y}: ${r},${gg},${b}`);
      }
    }
  }
  assert.ok(inside > 1500);
  // a flat dark picture comes back hatched, a flat light one comes back clean
  const spread = (level) => {
    const [w, hh] = [640, 360];
    const src = new Uint8ClampedArray(w * hh * 4).fill(level);
    const o = h.object.process(src, [w, hh]);
    const gb = compMod.gateBox(w, hh);
    const vals = [];
    for (let y = 100; y < 260; y++) for (let x = gb.x + 100; x < gb.x + gb.w - 100; x++) vals.push(o[(y * w + x) * 4 + 1]);
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    return Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / vals.length);
  };
  const dark = spread(60);
  const light = spread(235);
  h.dispose();
  assert.ok(dark > 3 * light, `dark input must come back hatched (std ${dark.toFixed(1)} vs light ${light.toFixed(1)})`);
});

test(`${ID}: drapes part within the first second; the iris opens on the pier and closes on the Kun and the fisherman`, () => {
  assert.equal(at(0).curtain, 0);
  assert.equal(at(FPS).curtain, 1);
  for (let f = 1; f <= FPS; f++) assert.ok(at(f).curtain >= at(f - 1).curtain);
  assert.ok(at(57).scene.iris.r < 20, 'the pier opens on a small iris');
  assert.ok(at(Math.round(3.1 * FPS)).scene.iris.r >= evalMod.STAGE.irisFullR - 1, 'and is wide open by 3.1 s');
  const poster = at(Math.round(9.1 * FPS)).scene;
  const ir = poster.iris;
  assert.ok(ir.r > 200 && ir.r < 330, `poster iris is half closed (r=${ir.r.toFixed(0)})`);
  const anchors = compMod.sceneAnchors(poster);
  for (const [name, [x, y]] of Object.entries(anchors)) {
    assert.ok(Math.hypot(x - ir.cx, y - ir.cy) < ir.r - 10, `${name} must be inside the poster iris`);
  }
  assert.ok(poster.kun.eye > 0.9, 'the Kun is looking');
  assert.ok(at(TOTAL - 1).scene.iris.r < 1, 'the film ends on a closed iris');
  for (const s of SLIPS) assert.ok(at(s.f).print.slip > 0);
  assert.equal(at(60).print.slip, 0);
});

test(`${ID}: scratches live several printed frames, dust lives one`, () => {
  const life = new Map();
  let prev = '';
  for (let f = 0; f < TOTAL; f++) {
    const p = at(f).print;
    for (const s of p.scratches) {
      const span = life.get(s.id) ?? [f, f];
      span[1] = f;
      life.set(s.id, span);
    }
    const dust = JSON.stringify(p.dust);
    if (p.dust.length) assert.notEqual(dust, prev, `dust repeated at ${f}`);
    prev = dust;
  }
  const whole = [...life.values()].filter(([a, b]) => a > 20 && b < TOTAL - 20);
  assert.ok(whole.length >= 10, 'scratches come and go through the reel');
  for (const [a, b] of whole) assert.ok(b - a + 1 >= 7, `a scratch lived only ${b - a + 1} frames`);
});

// A 2D context that keeps no pixels and logs every font and string handed to fillText/strokeText.
function loggingContext(log) {
  const state = { font: '10px sans-serif' };
  const stub = { addColorStop() {} };
  const own = {
    getImageData: undefined,
    measureText: (s) => ({ width: [...s].length * (Number(/(\d+)px/.exec(state.font)?.[1]) || 10) }),
    createLinearGradient: () => stub,
    createRadialGradient: () => stub,
    fillText: (s) => log.push([state.font, s]),
    strokeText: (s) => log.push([state.font, s]),
  };
  return new Proxy(own, {
    get: (t, k) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (_t, k, v) => {
      state[k] = v;
      return true;
    },
  });
}

test(`${ID}: every glyph on screen is in the repo font subsets, one family per font, no fallback`, () => {
  const files = { NotoSansSC: 'NotoSansSC-var.woff2', MaShanZheng: 'MaShanZheng-400.woff2' };
  const cover = {};
  for (const [fam, file] of Object.entries(files)) {
    cover[fam] = new Set(fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap);
  }
  const log = [];
  const ctx2d = loggingContext(log);
  const handle = compMod.create(makeTestCtx(), {});
  for (let f = 0; f < TOTAL; f += 2) {
    handle.apply(f, 0);
    handle.object.renderCanvas(ctx2d, [1280, 720], at(f));
  }
  handle.dispose();
  assert.ok(log.length > 0, 'the cards draw text');
  const used = new Set();
  for (const [font, s] of log) {
    const m = /^(\d+) (\d+)px "([^"]+)"$/.exec(font);
    assert.ok(m, `font must name exactly one repo family: ${font}`);
    assert.ok(cover[m[3]], `family ${m[3]} is not a repo subset`);
    used.add(m[3]);
    for (const ch of s) assert.ok(cover[m[3]].has(ch.codePointAt(0)), `"${ch}" is not in the ${m[3]} subset`);
  }
  assert.deepEqual([...used].sort(), ['MaShanZheng', 'NotoSansSC']);
  const brush = log.filter(([font]) => font.includes('MaShanZheng')).map(([, s]) => s).join('');
  assert.match(brush, /^[北冥]+$/, 'the brush face only ever writes 北冥');
});
