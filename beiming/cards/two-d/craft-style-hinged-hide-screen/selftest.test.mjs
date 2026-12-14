import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'two-d.craft-style-hinged-hide-screen';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { lampColor: '#FFB070', lampCount: 2, tremorAmp: 5, clothWeave: 1, bloomGain: 0.9 },
  invalidParams: { lampCount: 9 },
  frames: [0, 96, 192],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const luma = (px, i) => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];

test(`${ID}: lamps light one by one with a flare, never go out, flicker within 5 %, and more lamps brighten the cloth less than linearly`, () => {
  for (const lampCount of [1, 3, 4, 5]) {
    let prev = at(0, { lampCount });
    assert.equal(prev.light.total, 0, 'the screen starts dark');
    for (let f = 1; f <= LAST; f++) {
      const cur = at(f, { lampCount });
      cur.light.lamps.forEach((l, k) => {
        if (k >= lampCount) assert.equal(l.level, 0, `lamp ${k} stays off with lampCount ${lampCount}`);
        if (prev.light.lamps[k].level >= 1) assert.ok(l.level >= 1 - 1e-9, `lamp ${k} never dims below full once lit (frame ${f})`);
        assert.ok(l.level <= evalMod.FLARE.peak + 1e-9);
        assert.ok(Math.abs(l.flicker - 1) <= 0.055, `flicker ${l.flicker}`);
      });
      prev = cur;
    }
  }
  // 每盏灯点着时先冲高再落回 1。
  for (const l of evalMod.LAMPS) {
    assert.ok(evalMod.lampLevel(l.at + evalMod.FLARE.rise, l.at) > 1.4);
    assert.ok(Math.abs(evalMod.lampLevel(l.at + 0.6, l.at) - 1) < 1e-9);
  }
  // 灯依次点亮：亮灯数随时间单调增。
  const lit = (t) => evalMod.LAMPS.filter((l) => t > l.at).length;
  for (let t = 0; t < 10; t += 0.05) assert.ok(lit(t + 0.05) >= lit(t));
  // 幕心实际亮度 = 曝光 × 灯场：灯多更亮，但四盏不到一盏的两倍半。
  const centre = (n) => {
    const s = at(9 * FPS, { lampCount: n });
    const L = compMod.lightAt(s, 0, 0);
    return s.light.exposure * (L.broad + L.hot);
  };
  const one = centre(1);
  const four = centre(4);
  assert.ok(four > one * 1.2 && four < one * 2.5, `1 lamp ${one.toFixed(3)} vs 4 lamps ${four.toFixed(3)}`);
});

test(`${ID}: the fisherman is a rigid jointed puppet: bones keep length, both hands stay on the rod`, () => {
  for (let f = 0; f <= LAST; f += 3) {
    const { fisher } = at(f);
    for (const arm of [fisher.far, fisher.near]) {
      assert.ok(Math.abs(dist(arm.shoulder, arm.elbow) - evalMod.FISHER.upperArm) < 1e-6, `frame ${f}: upper arm length`);
      assert.ok(Math.abs(dist(arm.elbow, arm.hand) - evalMod.FISHER.foreArm) < 1e-6, `frame ${f}: forearm length`);
    }
    assert.ok(dist(fisher.far.hand, fisher.grip) < 1.5, `frame ${f}: back hand holds the grip (${dist(fisher.far.hand, fisher.grip).toFixed(2)})`);
    assert.ok(dist(fisher.near.hand, fisher.front) < 1.5, `frame ${f}: front hand holds the rod (${dist(fisher.near.hand, fisher.front).toFixed(2)})`);
    assert.ok(Math.abs(dist(fisher.grip, fisher.tip) - evalMod.FISHER.rodLen) < 1e-6);
    assert.ok(Math.abs(dist(fisher.hook, fisher.tip) - evalMod.FISHER.lineLen) < 1e-6, 'the line keeps its length');
    assert.ok(Math.abs(dist(fisher.neck, fisher.hip) - evalMod.FISHER.torsoLen) < 1e-6);
  }
});

test(`${ID}: the freeze holds the pose for a full second while the line and lantern keep swinging`, () => {
  const f0 = Math.ceil(evalMod.FREEZE.from * FPS);
  const f1 = Math.floor(evalMod.FREEZE.to * FPS) - 1;
  const ref = at(f0).fisher;
  let lineMoved = 0;
  let lanternMoved = 0;
  for (let f = f0 + 1; f <= f1; f++) {
    const s = at(f);
    assert.ok(s.frozen);
    assert.deepEqual(s.fisher.torso, ref.torso, `frame ${f}: torso holds`);
    assert.deepEqual(s.fisher.rod, ref.rod, `frame ${f}: rod holds`);
    lineMoved = Math.max(lineMoved, Math.abs(s.fisher.lineAng - ref.lineAng));
    lanternMoved = Math.max(lanternMoved, Math.abs(s.fisher.lanternAng - ref.lanternAng));
  }
  assert.ok(f1 - f0 >= FPS - 2, 'the hold lasts about a second');
  assert.ok(lineMoved > 0.05 && lanternMoved > 0.02, `loose parts swing on: line ${lineMoved.toFixed(3)}, lantern ${lanternMoved.toFixed(3)}`);
  // 甩起来也不绕圈。
  for (let f = 0; f <= LAST; f++) {
    const s = at(f);
    assert.ok(Math.abs(s.fisher.lineAng) <= 1.15 + 1e-9 && Math.abs(s.fisher.lanternAng) <= 1.15 + 1e-9);
  }
});

test(`${ID}: hinged parts stay riveted, plume links keep their length`, () => {
  const M = (pose) => evalMod.affine(pose[0], pose[1], pose[2]);
  for (let f = Math.ceil(evalMod.KUN.pressFrom * FPS); f < evalMod.KUN.liftTo * FPS; f += 2) {
    const { kun } = at(f);
    assert.ok(dist(evalMod.applyM(M(kun.body), ...evalMod.KUN.tailRivet), kun.tail) < 1e-9);
    assert.ok(dist(evalMod.applyM(M(kun.body), ...evalMod.KUN.finRivet), kun.fin) < 1e-9);
  }
  for (let f = Math.ceil(evalMod.PENG.pressFrom * FPS); f <= LAST; f += 2) {
    const { peng } = at(f);
    assert.ok(dist(evalMod.applyM(M(peng.body), ...evalMod.PENG.wingRivet), peng.wingNear) < 1e-9);
    assert.ok(dist(evalMod.applyM(M(peng.body), ...evalMod.PENG.farWingRivet), peng.wingFar) < 1e-9);
    assert.equal(peng.plumes.length, evalMod.PENG.plumeCount);
    for (const chain of peng.plumes) {
      assert.ok(dist(chain[0], evalMod.PENG.tailBase) < 1e-6, 'the plume hangs from the tail rivet');
      for (let j = 1; j < chain.length; j++) assert.ok(Math.abs(dist(chain[j], chain[j - 1]) - evalMod.PENG.plumeSeg) < 1e-6);
    }
  }
  // 尾羽真的在甩，不是贴死的。
  const a = at(Math.round(6.4 * FPS)).peng.plumes[0][3];
  const b = at(Math.round(7.4 * FPS)).peng.plumes[0][3];
  assert.ok(dist(a, b) > 3);
});

test(`${ID}: figures press on large and soft, snap flat, and the peng is pressed where the kun was lifted`, () => {
  const k0 = Math.ceil(evalMod.KUN.pressFrom * FPS);
  const k1 = Math.floor(evalMod.KUN.pressTo * FPS);
  let prev = at(k0).kun;
  assert.ok(prev.scale > 2 && prev.blur > 20 && prev.alpha < 0.4);
  for (let f = k0 + 1; f <= k1; f++) {
    const { kun } = at(f);
    assert.ok(kun.scale <= prev.scale && kun.blur <= prev.blur && kun.alpha >= prev.alpha);
    prev = kun;
  }
  const flat = at(Math.ceil(evalMod.KUN.pressTo * FPS) + 1).kun;
  assert.ok(flat.scale === 1 && flat.blur === 0 && flat.alpha === 1, 'flat against the cloth after the snap');
  assert.ok(evalMod.KUN.pressTo - evalMod.KUN.pressFrom <= 0.6, 'the press is quick');
  const l0 = Math.ceil(evalMod.KUN.liftFrom * FPS);
  prev = at(l0).kun;
  for (let f = l0 + 1; f < evalMod.KUN.liftTo * FPS; f++) {
    const { kun } = at(f);
    assert.ok(kun.scale >= prev.scale && kun.blur >= prev.blur && kun.alpha <= prev.alpha);
    prev = kun;
  }
  assert.ok(prev.alpha < 0.2 && !at(Math.ceil(evalMod.KUN.liftTo * FPS)).kun.visible, 'gone after the lift');
  const kunAt = at(l0).kun.anchor;
  const pengAt = at(Math.ceil(evalMod.PENG.pressTo * FPS)).peng.anchor;
  assert.ok(dist(kunAt, pengAt) < 60, `swap in place: ${dist(kunAt, pengAt).toFixed(1)}`);
  assert.ok(evalMod.PENG.pressFrom > evalMod.KUN.liftFrom && evalMod.PENG.pressFrom < evalMod.KUN.liftTo, 'the swap overlaps');
});

test(`${ID}: hand tremor stays small, grows 1.8x under tension, and scales with tremorAmp`, () => {
  for (let t = 0; t <= 10; t += 0.013) {
    const amp = 3;
    const j = evalMod.tremor(t, 2, amp);
    assert.ok(Math.abs(j.dx) <= amp + 1e-9 && Math.abs(j.dy) <= amp + 1e-9 && Math.abs(j.rot) <= amp * evalMod.TREMOR_ROT_PER_UNIT + 1e-12);
    assert.ok(evalMod.tension(t) >= 1 && evalMod.tension(t) <= 1.8 + 1e-9);
  }
  assert.ok(Math.abs(evalMod.tension(4.8) - 1.8) < 1e-9 && Math.abs(evalMod.tension(1.5) - 1) < 1e-9);
  const still = at(100, { tremorAmp: 0 }).fisher.group;
  assert.ok(still.dx === 0 && still.dy === 0 && still.rot === 0);
});

test(`${ID}: the camera starts and ends in the audience, punches in on the kun, and medium shots never leave the cloth`, () => {
  const { halfW, halfH } = evalMod.CLOTH;
  const wide = (cam) => {
    const r = evalMod.viewRect(cam);
    return r.x0 < -halfW && r.x1 > halfW && r.y0 < -halfH && r.y1 > halfH;
  };
  assert.ok(wide(at(0).cam) && wide(at(LAST).cam), 'the whole stage frame shows at both ends');
  for (let f = Math.ceil(2.5 * FPS); f <= Math.floor(7.5 * FPS); f++) {
    const r = evalMod.viewRect(at(f).cam);
    assert.ok(r.x0 >= -halfW && r.x1 <= halfW && r.y0 >= -halfH && r.y1 <= halfH, `frame ${f}: inside the cloth`);
  }
  const before = at(Math.round(3.9 * FPS)).cam.span;
  const hit = at(Math.round(evalMod.CRASH.at * FPS)).cam.span;
  const after = at(Math.round((evalMod.CRASH.at + 0.4) * FPS)).cam.span;
  assert.ok(hit < before * 0.9 && after > hit * 1.1, `crash zoom: ${before.toFixed(0)} -> ${hit.toFixed(0)} -> ${after.toFixed(0)}`);
});

test(`${ID}: every piece is carved: holes sit inside the outline with a strip of hide between them`, () => {
  const figures = ['hull', 'torso', 'skirt', 'head', 'kunBody', 'kunTail', 'pengBody', 'pengWing', 'plaque', 'island', 'wavesNear', 'border'];
  for (const name of Object.keys(compMod.PIECES)) {
    const pc = compMod.PIECES[name];
    for (const h of pc.holes) {
      for (const p of h) {
        assert.ok(compMod.pointIn(pc.outline, p[0], p[1]), `${name}: hole point inside the outline`);
        assert.ok(compMod.edgeDist(pc.outline, p[0], p[1]) >= 1.4, `${name}: hole keeps off the edge`);
      }
    }
    for (let i = 0; i < pc.holes.length; i++) {
      for (let j = i + 1; j < pc.holes.length; j++) {
        if (dist([pc.circles[i].x, pc.circles[i].y], [pc.circles[j].x, pc.circles[j].y]) > pc.circles[i].r + pc.circles[j].r + 3) continue;
        assert.ok(compMod.polyGap(pc.holes[i], pc.holes[j]) >= 1.4, `${name}: holes ${i} and ${j} keep a strip between them`);
      }
    }
  }
  for (const name of figures) {
    const r = compMod.carveRatio(compMod.PIECES[name]);
    assert.ok(compMod.PIECES[name].holes.length >= 5 && r > 0.03 && r < 0.4, `${name}: carved ratio ${r.toFixed(3)}`);
  }
  // 开脸：头片的脸部是镂空，眼和眉是回填的岛。
  assert.ok(compMod.PIECES.head.islands.length >= 2);
});

test(`${ID}: process() lights the hide like a screen: holes glow warm, dyed hide is darker, overlaps darker still`, () => {
  const W = 120;
  const H = 68;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let c = [255, 255, 255];
      if (x >= 30 && x < 70 && y >= 20 && y < 50) c = [190, 60, 40];
      if (x >= 55 && x < 90 && y >= 20 && y < 50) c = x < 70 ? [74, 18, 10] : [60, 110, 160];
      img.set([...c, 255], (y * W + x) * 4);
    }
  }
  const h = compMod.create(makeTestCtx(), {});
  h.apply(9 * FPS, 0);
  const out = h.object.process(img, [W, H]);
  const i = (x, y) => (y * W + x) * 4;
  // 看幕布的一块空处（不在灯的热点里，热点本来就接近白）。
  const hole = i(104, 58);
  assert.ok(out[hole] > out[hole + 2] + 30, `open cloth glows warm: ${[...out.slice(hole, hole + 3)]}`);
  assert.ok(luma(out, i(40, 35)) < luma(out, hole) - 30, 'dyed hide reads darker than the open cloth');
  assert.ok(luma(out, i(62, 35)) < luma(out, i(40, 35)) - 15, 'two layers of hide read darker than one');
  assert.ok(out[i(40, 35)] > out[i(40, 35) + 2] + 20, 'red dye stays red');
  assert.ok(luma(out, i(2, 2)) < luma(out, i(60, 10)) - 30 && out[i(2, 2)] > out[i(2, 2) + 2] + 30, 'the corners fall off into a warm vignette');
  // 灯色参数真的进了画面。
  const cool = compMod.create(makeTestCtx(), { lampColor: '#C8D8FF' });
  cool.apply(9 * FPS, 0);
  const o2 = cool.object.process(img, [W, H]);
  assert.ok(o2[hole + 2] - o2[hole] > out[hole + 2] - out[hole] + 20);
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const mashan = fontInfo(fs.readFileSync(new URL('../../../../fonts/MaShanZheng-400.woff2', import.meta.url))).cmap;
  for (const ch of compMod.SCREEN_TEXT.plaque) assert.ok(mashan.has(ch.codePointAt(0)), `plaque glyph ${ch} missing in MaShanZheng subset`);
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const fonts = [...src.matchAll(/(\d{3}) \d+px "([A-Za-z]+)"/g)].map((m) => m[2]);
  assert.deepEqual([...new Set(fonts)], ['MaShanZheng'], 'canvas text uses only the MaShanZheng subset, no system fallback');
  assert.equal(compMod.SCREEN_TEXT.plaque, evalMod.PLAQUE.text);
});
