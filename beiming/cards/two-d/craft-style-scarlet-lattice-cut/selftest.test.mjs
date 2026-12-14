import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor, rgbLuma } from '../../_style-lib/raster.mjs';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { foldDepth: 4, holdFrames: 3, edgeWobble: 1.8, heroRed: '#2a6fe0' },
  frames: [0, 96, 192],
});

const ID = 'scarlet-lattice-cut';
const ctx = makeTestCtx(6113, ID);
const at = (f, p = {}) => evalMod.evaluate(ctx, p, f, 0).styleState;

test(`${ID}: PARAMS_SPEC matches card.json`, () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test(`${ID}: figures pose on twos while camera, beam and lamp move on ones`, () => {
  const { f0 } = evalMod.TL.kun;
  const a = at(f0 + 24), b = at(f0 + 25), c = at(f0 + 26);
  assert.deepEqual(a.kun, b.kun, 'the kun holds one pose for two frames');
  assert.notDeepEqual(b.kun, c.kun, 'and steps on the next');
  assert.deepEqual(a.boat.y, b.boat.y);
  assert.notDeepEqual(a.harbourCam, b.harbourCam, 'the push-in runs every frame');
  assert.notDeepEqual(a.beam, b.beam, 'the beam follows on ones');
  const h0 = Math.ceil((f0 + 20) / 3) * 3;
  const three = [h0, h0 + 1, h0 + 2, h0 + 3].map((f) => at(f, { holdFrames: 3 }).kun);
  assert.deepEqual(three[0], three[1], 'holdFrames 3 holds a pose for three frames');
  assert.deepEqual(three[1], three[2]);
  assert.notDeepEqual(three[3], three[2]);
});

test(`${ID}: one fold per foldDepth, each laid from flat to closed; each opening snaps out fast and lands flat`, () => {
  for (const depth of [2, 3, 4]) {
    const wins = evalMod.splitSpan(evalMod.TL.foldSpan, depth);
    assert.equal(wins.length, depth);
    for (const [a, b] of wins) {
      let prev = -1;
      for (let f = Math.ceil(a); f < b; f++) {
        const fa = at(f, { foldDepth: depth }).fold.active;
        assert.ok(fa, `fold must be active at ${f}`);
        assert.ok(fa.theta >= prev && fa.theta <= Math.PI, 'a fold only closes');
        prev = fa.theta;
      }
    }
    assert.equal(at(evalMod.TL.foldSpan[1], { foldDepth: depth }).fold.done, depth);
    const [ua, ub] = evalMod.splitSpan(evalMod.TL.unfoldSpan, depth)[0];
    const early = at(Math.ceil(ua + (ub - ua) * 0.34), { foldDepth: depth }).unfold.active;
    assert.ok(early.theta < Math.PI * 0.45, `opening ${depth}: a third of the way in, the flap must be past upright (θ=${early.theta.toFixed(2)})`);
    assert.equal(at(evalMod.TL.unfoldSpan[1] + 1, { foldDepth: depth }).unfold.opened, depth);
  }
});

test(`${ID}: the opened copies are exactly the fold group (alternating mirrors, closed under composition)`, () => {
  for (const depth of [2, 3, 4]) {
    const copies = compMod.foldCopies(depth);
    assert.equal(copies.length, 2 ** depth);
    const det = (m) => m[0] * m[3] - m[1] * m[2];
    copies.forEach((c, i) => assert.ok(Math.abs(det(c.m) - (i % 2 ? -1 : 1)) < 1e-9, `copy ${i} determinant`));
    // canvas order (a, b, c, d): x' = a x + c y, y' = b x + d y
    const mul = (p, q) => [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3]];
    const has = (m) => copies.some((c) => c.m.every((v, j) => Math.abs(v - m[j]) < 1e-9));
    for (const a of copies) for (const b of copies) assert.ok(has(mul(a.m, b.m)), `closure fails for ${a.i}·${b.i}`);
    // copy i sends the base wedge bisector into sector i
    const alpha = evalMod.wedgeAngle(depth);
    const [bx, by] = evalMod.wedgePoint(1, 0.5, alpha);
    copies.forEach((c, i) => {
      const x = c.m[0] * bx + c.m[2] * by, y = c.m[1] * bx + c.m[3] * by;
      let phi = Math.atan2(x, -y);
      if (phi < 0) phi += Math.PI * 2;
      assert.ok(Math.abs(phi - (i + 0.5) * alpha) < 1e-9, `copy ${i} bisector at ${phi}`);
    });
  }
});

test(`${ID}: the scissors stop where each cut is made, and the cut order ends with the scalloped edge`, () => {
  for (const depth of [2, 3, 4]) {
    const alpha = evalMod.wedgeAngle(depth);
    const groups = compMod.buildWedgeGroups(alpha, 1);
    assert.equal(groups.length, evalMod.CUT_PLAN.length);
    groups.forEach((g, i) => {
      if (g.offcut) return;
      // the scissors stop at one of the cuts the group makes (the first piece laid back, for a band cut positive)
      const polys = g.refill.length ? g.refill.slice(0, 1) : g.cut.length ? g.cut : g.refillCut;
      const [px, py] = evalMod.wedgePoint(evalMod.CUT_PLAN[i].r, evalMod.CUT_PLAN[i].q, alpha);
      const d = Math.min(...polys.map((poly) => {
        const [cx, cy] = compMod.groupCentroid({ refill: [], cut: [poly], refillCut: [] });
        return Math.hypot(cx - px, cy - py);
      }));
      assert.ok(d < 0.2, `cut ${evalMod.CUT_PLAN[i].id} is ${d.toFixed(3)} from its stop (depth ${depth})`);
    });
    assert.ok(groups.at(-1).offcut, 'the last cut frees the offcut');
  }
  const snips = evalMod.SNIP_FRAMES;
  for (let i = 0; i < snips.length; i++) {
    assert.equal(at(snips[i]).cut.done, i + 1);
    assert.equal(at(snips[i] - 1).cut.done, i);
    assert.ok(at(snips[i]).cut.open < 0.1, 'blades are shut on each snip frame');
  }
  for (let i = 0; i < snips.length - 1; i++) assert.ok(at(snips[i] + 1).cut.open > 0.3, 'and open between snips');
});

test(`${ID}: the scalloped edge is even about both fold lines, so the opened rim has no seam`, () => {
  for (let i = 1; i < 40; i++) {
    const x = i / 400;
    assert.ok(Math.abs(compMod.edgeRadius(x) - compMod.edgeRadius(-x)) < 1e-12);
    assert.ok(Math.abs(compMod.edgeRadius(1 - x) - compMod.edgeRadius(1 + x)) < 1e-9);
  }
});

test(`${ID}: every pattern cut lies inside the sheet and inside its own wedge band`, () => {
  const groups = compMod.buildWedgeGroups(evalMod.wedgeAngle(3), 1);
  for (const g of groups) {
    if (g.offcut) continue;
    for (const poly of [...g.cut, ...g.refill, ...g.refillCut]) {
      for (const [x, y] of poly) assert.ok(Math.hypot(x, y) < 0.99, 'a hole crosses the scalloped edge');
    }
  }
});

test(`${ID}: hand-cut wobble is small, deterministic and never smooths corners away`, () => {
  const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const a = compMod.wobblePoly(sq, 1.2, 5, 10), b = compMod.wobblePoly(sq, 1.2, 5, 10);
  assert.deepEqual(a, b);
  assert.ok(a.length >= 40, 'long edges are subdivided');
  const dist = (p) => Math.min(Math.abs(p[0]), Math.abs(p[0] - 100), Math.abs(p[1]), Math.abs(p[1] - 100));
  for (const p of a) assert.ok(dist(p) <= 1.2 + 1e-9, 'wobble stays within its amplitude');
  assert.ok(a.some((p) => dist(p) > 0.2), 'and actually wobbles');
  assert.deepEqual(compMod.wobblePoly(sq, 0, 5, 10), sq, 'zero wobble keeps the drawn polygon');
});

test(`${ID}: gold foil is held back for the title, and the title only uses glyphs the repo fonts carry`, () => {
  for (let f = 0; f < evalMod.TL.title; f += 7) assert.equal(at(f).gold, 0, `no gold before the title (frame ${f})`);
  for (const f of [evalMod.TL.title, 218, 221, 239]) assert.equal(at(f).gold, 1);
  assert.equal(at(evalMod.TL.title).titleStep, 1, 'the title strip pops in one step early');
  assert.equal(at(evalMod.TL.title + 2).titleStep, 2, 'and is pasted down on the next');
  const brush = fontInfo(fs.readFileSync(new URL('../../../../fonts/MaShanZheng-400.woff2', import.meta.url))).cmap;
  for (const s of compMod.SCREEN_TEXT.brush) for (const ch of s) assert.ok(brush.has(ch.codePointAt(0)), `brush glyph ${ch}`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8')
    .split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  const quoted = [...src.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]).join('');
  const allowed = new Set(compMod.SCREEN_TEXT.brush.join(''));
  for (const ch of quoted) if (/\p{Script=Han}/u.test(ch)) assert.ok(allowed.has(ch), `unregistered on-screen glyph ${ch}`);
  assert.ok(!/fillText\([^)]*['"`]/.test(src), 'text is only cut from SCREEN_TEXT, never typed inline');
});

test(`${ID}: hero red and the night ground are different paper families; the title strip is a darker red`, () => {
  const tones = compMod.paperTones(evalMod.evaluate(ctx, {}, 0, 0).styleState.params);
  const hueGap = (a, b) => Math.abs((a[0] - a[2]) - (b[0] - b[2]));
  for (const ground of ['sky', 'far', 'mid', 'tower', 'near']) {
    assert.ok(hueGap(tones.red, tones[ground]) > 150, `${ground} must not be a red paper`);
  }
  assert.ok(hueGap(tones.red, tones.rice) > 60, 'the table paper is not red either');
  const L = (c) => rgbLuma(c[0], c[1], c[2]);
  assert.ok(L(tones.banner) < L(tones.red) && L(tones.redFar) < L(tones.red) && L(tones.redNear) > L(tones.red));
  assert.ok(L(tones.far) > L(tones.sky) && L(tones.near) > L(tones.mid), 'each night sheet is one tone step from its neighbour');
});

function discImage(W, H, cx, cy, R) {
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      const v = Math.hypot(x - cx, y - cy) < R ? 20 : 235;
      img[o] = v; img[o + 1] = v; img[o + 2] = v; img[o + 3] = 255;
    }
  }
  return img;
}

test(`${ID}: the filter cuts one red sheet with an inset slit, cut faces and a lower-right shadow on a paper ground`, () => {
  const W = 320, H = 240, cx = 150, cy = 110, R = 60;
  const h = compMod.create(ctx, { edgeWobble: 0 });
  h.apply(200, 0);
  const out = h.object.process(discImage(W, H, cx, cy, R), [W, H]);
  const red = parseHexColor(evalMod.PARAMS_SPEC.heroRed.default);
  const night = parseHexColor(evalMod.PARAMS_SPEC.nightPaper.default);
  const px = (x, y) => { const o = (y * W + x) * 4; return [out[o], out[o + 1], out[o + 2]]; };
  const isRed = (c) => c[0] - c[2] > 60;
  const isGround = (c) => c[2] > c[0];
  let other = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = px(x, y); if (!isRed(c) && !isGround(c)) other++; }
  assert.ok(other / (W * H) < 0.01, `only two paper families (stray share ${(other / (W * H)).toFixed(4)})`);
  const { off, width } = compMod.slitGeometry(H);
  // walking out from the centre: red, then the slit (ground), then the red outline band, then ground
  const row = [];
  for (let x = cx; x < cx + R + 10; x++) row.push(isRed(px(x, cy)) ? 'r' : 'g');
  const s = row.join('');
  assert.match(s, /^r+g+r+g+$/, `inset slit missing along the radius: ${s}`);
  const firstSlit = s.indexOf('g');
  assert.ok(Math.abs(R - firstSlit - (off + width)) <= 2, `slit sits ${R - firstSlit}px inside the edge`);
  // the sheet throws its shadow lower right, not upper left
  const lum = (c) => rgbLuma(c[0], c[1], c[2]);
  const d = Math.round((R + 2) / Math.SQRT2);
  assert.ok(lum(px(cx + d, cy + d)) < lum(px(cx - d - 3, cy - d - 3)) - 0.02, 'shadow must fall lower right');
  assert.ok(Math.abs(red[0] - px(cx, cy)[0]) < 40 && Math.abs(night[2] - px(5, 5)[2]) < 40, 'colours come from the params');
  h.dispose();
});

test(`${ID}: the table scene is filtered onto rice paper, the harbour onto night paper`, () => {
  const W = 96, H = 64;
  const h = compMod.create(ctx, {});
  const img = discImage(W, H, 48, 32, 18);
  h.apply(10, 0);
  const day = h.object.process(img, [W, H]);
  h.apply(180, 0);
  const night = h.object.process(img, [W, H]);
  assert.ok(day[0] > 200 && day[2] > 150, 'day ground is a light paper');
  assert.ok(night[2] > night[0] && night[0] < 80, 'night ground is the dark dyed paper');
  h.dispose();
});
