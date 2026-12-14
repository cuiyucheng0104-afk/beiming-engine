import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-confetti-shape-stage';
const FPS = evalMod.NATIVE_FPS;
const FRAMES = evalMod.DURATION_SEC * FPS;
const W = 1280;
const H = 720;
const ctx = makeTestCtx();
const states = Array.from({ length: FRAMES + 1 }, (_, f) => evalMod.evaluate(ctx, {}, f, 0).styleState);
const PAPER = compMod.PAPER;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { edgeGrainPx: 27, inkPx: 2.2, shadeDotPitch: 0.9, lampColor: '#FF9F4A', nightDepth: 0.55 },
  invalidParams: { inkPx: 9 },
  frames: [30, 240, 480],
  size: [256, 144],
});

const processAt = (f, w, h, params = {}, img = makeTestPatternRgba(w, h)) => {
  const hd = compMod.create(ctx, params);
  hd.apply(f, 0);
  return { img, out: hd.object.process(img, [w, h]) };
};
const isPaper = (buf, i) => buf[i] === PAPER[0] && buf[i + 1] === PAPER[1] && buf[i + 2] === PAPER[2];

test(`${ID}: 画框从中心长开、全片中心不动、最后收回；字跟着画框淡入淡出`, () => {
  assert.equal(evalMod.frameOpen(0), 0);
  assert.equal(evalMod.frameOpen(evalMod.DURATION_SEC), 0);
  let prev = -1;
  for (let t = 0; t <= evalMod.OPEN_END; t += 1 / FPS) {
    const o = evalMod.frameOpen(t);
    assert.ok(o >= prev, 'opening never shrinks');
    prev = o;
  }
  for (let t = evalMod.OPEN_END; t <= evalMod.CLOSE_AT; t += 0.1) assert.equal(evalMod.frameOpen(t), 1);
  assert.ok(evalMod.typeAlpha(0.3) === 0 && evalMod.typeAlpha(5) === 1 && evalMod.typeAlpha(9.9) < 0.01);
  // 开到一半时，画面里剩下的像素以画框中心为中心
  const w = 320;
  const h = 180;
  const { out } = processAt(18, w, h);
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < Math.floor(compMod.TYPE_TOP * h); y++) {
    for (let x = 0; x < w; x++) {
      if (!isPaper(out, (y * w + x) * 4)) {
        sx += x + 0.5;
        sy += y + 0.5;
        n++;
      }
    }
  }
  assert.ok(n > 0, 'something is visible while opening');
  assert.ok(Math.abs(sx / n - compMod.FRAME_BOX.cx * w) < 2.5, `centre x ${sx / n}`);
  assert.ok(Math.abs(sy / n - compMod.FRAME_BOX.cy * h) < 2.5, `centre y ${sy / n}`);
});

test(`${ID}: 画框外刷纸、框内原样、字区不动；第 0 帧和最后一帧框上部全是纸`, () => {
  const w = 320;
  const h = 180;
  const top = Math.floor(compMod.TYPE_TOP * h);
  for (const f of [0, FRAMES]) {
    const { out } = processAt(f, w, h);
    for (let y = 0; y < top; y++) for (let x = 0; x < w; x++) assert.ok(isPaper(out, (y * w + x) * 4));
  }
  const { img, out } = processAt(300, w, h);
  const at = (x, y) => (y * w + x) * 4;
  const c = at(Math.round(compMod.FRAME_BOX.cx * w), Math.round(compMod.FRAME_BOX.cy * h));
  assert.deepEqual([...out.subarray(c, c + 4)], [...img.subarray(c, c + 4)], 'frame centre untouched');
  assert.ok(isPaper(out, at(2, 2)) && isPaper(out, at(w - 3, 2)), 'corners above the type band are paper');
  for (let y = top; y < h; y++) {
    for (let x = 0; x < w; x++) assert.equal(out[at(x, y)], img[at(x, y)], 'type band untouched');
  }
});

test(`${ID}: 画框边缘的颗粒每秒翻 12 次，同一步里不变`, () => {
  const w = 320;
  const h = 180;
  const step = FPS / evalMod.GRAIN_FPS;
  const a = processAt(240, w, h).out;
  const b = processAt(240 + step - 1, w, h).out;
  const c = processAt(240 + step, w, h).out;
  assert.deepEqual(a, b, 'same grain within one 1/12 s step');
  assert.notDeepEqual(a, c, 'grain changes on the next step');
});

test(`${ID}: 钟楼先蹲后弹，弹起那一刻天光圈从零开始单调长大，并在 7 秒前盖住画框里的全部地面`, () => {
  const minBefore = Math.min(...states.filter((s) => s.t < evalMod.SPRING_AT).map((s) => s.squash.sy));
  assert.ok(minBefore < 0.85, `squat depth ${minBefore}`);
  assert.ok(states.some((s) => s.t > evalMod.SPRING_AT && s.t < evalMod.SPRING_AT + 0.3 && s.squash.sy > 1.08), 'springs above rest');
  assert.ok(Math.abs(evalMod.towerSquash(5).sy - 1) < 0.01, 'settles back');
  let prev = 0;
  for (const s of states) {
    if (s.t <= evalMod.SPRING_AT) assert.equal(s.wave.r, 0);
    assert.ok(s.wave.r >= prev, 'ring never shrinks');
    prev = s.wave.r;
  }
  for (const s of states.filter((q) => q.t >= 7)) {
    const v = compMod.makeView(s.cam, W, H);
    assert.ok(s.wave.r > compMod.coverRadius(v), `t=${s.t.toFixed(2)} ring ${s.wave.r} < cover ${compMod.coverRadius(v)}`);
  }
  assert.equal(evalMod.SPRING_AT, evalMod.beatAt(4), 'the spring lands on a bar downbeat');
});

test(`${ID}: 海鸥在天光圈到达时起飞，越远越晚`, () => {
  const roosts = evalMod.GULL_ROOSTS.slice().sort((a, b) => evalMod.distToTower(a.x, a.z) - evalMod.distToTower(b.x, b.z));
  for (let i = 1; i < roosts.length; i++) assert.ok(roosts[i].lift >= roosts[i - 1].lift);
  for (const g of evalMod.GULL_ROOSTS) {
    const d = evalMod.distToTower(g.x, g.z);
    assert.ok(Math.abs(evalMod.waveRadius(g.lift) - d) < 0.05, 'lift time = ring arrival');
    assert.equal(evalMod.gullPose(g, g.lift - 0.05).perched, true);
    assert.equal(evalMod.gullPose(g, g.lift + 0.05).perched, false);
  }
});

test(`${ID}: 三档色亮度有序、影子是冷紫、夜色按亮度往紫里沉而不发橄榄绿`, () => {
  const L = compMod.luma;
  assert.equal(compMod.toneFor([200, 100, 50], [0, 1, 0]).join(), compMod.toneTop([200, 100, 50]).join());
  assert.equal(compMod.toneFor([200, 100, 50], [0, 0, 1]).join(), '200,100,50');
  assert.equal(compMod.toneFor([200, 100, 50], [-1, 0, 0]).join(), compMod.toneShade([200, 100, 50]).join(), 'west walls face away from the sun');
  const [mr, mg, mb] = compMod.SHADE_MUL;
  assert.ok(mb > mr && mr > mg && mb < 1, 'shade multiplies toward cool violet');
  for (const [name, c] of Object.entries(compMod.PALETTE)) {
    assert.ok(L(compMod.toneTop(c)) > L(c) && L(c) > L(compMod.toneShade(c)), `${name}: top > base > shade`);
    const n = compMod.nightOf(c, 0.72);
    assert.ok(L(n) < L(c) - 10, `${name}: night is darker`);
    assert.ok(n[2] - n[1] > c[2] - c[1], `${name}: night leans violet`);
    assert.ok(n[2] >= 0.85 * n[1], `${name}: night is not olive (${n.map(Math.round)})`);
    assert.ok(n.every((v) => v >= 0 && v <= 255));
  }
});

test(`${ID}: 五条船一拍一条靠岸，靠岸后不漂，全程互不相撞、不撞码头和小岛`, () => {
  const docks = evalMod.BOATS.map((b) => b.dock);
  docks.forEach((d, i) => {
    assert.ok(Math.abs((d - evalMod.beatAt(0)) / evalMod.BEAT - Math.round((d - evalMod.beatAt(0)) / evalMod.BEAT)) < 1e-9, 'docks on a beat');
    if (i) assert.ok(Math.abs(d - docks[i - 1] - evalMod.BEAT) < 1e-9, 'one beat apart');
  });
  for (const b of evalMod.BOATS) {
    const a = evalMod.boatPose(b, b.dock);
    const z = evalMod.boatPose(b, evalMod.DURATION_SEC);
    assert.ok(Math.hypot(a.x - z.x, a.z - z.z) < 1e-9 && a.yaw === z.yaw, 'still after docking');
  }
  for (const s of states) {
    for (let i = 0; i < s.boats.length; i++) {
      const p = s.boats[i];
      for (let j = i + 1; j < s.boats.length; j++) {
        assert.ok(Math.hypot(p.x - s.boats[j].x, p.z - s.boats[j].z) > 2.2, `boats ${i},${j} too close at t=${s.t}`);
      }
      assert.ok(Math.hypot(p.x - evalMod.ISLET.x, p.z - evalMod.ISLET.z) > evalMod.ISLET.r + 1.8, 'clear of the islet');
      for (const pr of evalMod.PIERS) {
        const inside = p.x > pr.x0 - 0.7 && p.x < pr.x1 + 0.7 && p.z > pr.z0 - 0.7 && p.z < pr.z1;
        assert.ok(!inside, `boat ${i} inside a pier at t=${s.t}`);
      }
      assert.ok(p.z < evalMod.COAST_Z - 0.9, 'stays in the water');
      if (s.kun.rise > 0) assert.ok(Math.hypot(p.x - s.kun.x, p.z - s.kun.z) > 7, 'keeps clear of the kun');
    }
  }
});

test(`${ID}: 关键地标（钟楼、广场两侧的房子、灯塔、码头尽头、浮起的鲲）在画框开着时全程在框里`, () => {
  const fb = compMod.FRAME_BOX;
  const box = [(fb.cx - fb.hw) * W + 8, (fb.cy - fb.hh) * H + 8, (fb.cx + fb.hw) * W - 8, (fb.cy + fb.hh) * H - 8];
  const inside = ([x, y]) => x > box[0] && x < box[2] && y > box[1] && y < box[3];
  const T = evalMod.TOWER;
  for (const s of states.filter((q) => q.t >= evalMod.OPEN_END && q.t <= evalMod.CLOSE_AT)) {
    const v = compMod.makeView(s.cam, W, H);
    const marks = [
      [T.x, 0, T.z + T.half], [T.x, T.apex + 1.2, T.z],
      [evalMod.HOUSES[1].x0, 0, evalMod.HOUSES[1].z1], [evalMod.HOUSES[4].x1, evalMod.HOUSES[4].ridge, evalMod.HOUSES[4].z0],
      [evalMod.ISLET.x, 7.4, evalMod.ISLET.z], [evalMod.PIERS[0].x0, 0, evalMod.PIERS[0].z0],
    ];
    if (s.kun.rise > 0) marks.push([s.kun.x, 4, s.kun.z]);
    for (const m of marks) assert.ok(inside(v.P(...m)), `t=${s.t.toFixed(2)} landmark ${m} at ${v.P(...m).map(Math.round)}`);
  }
});

test(`${ID}: 每句字满亮至少停 1.8 秒，换句时旧句淡出、新句淡入，两句不叠在一起；屏上文字全在仓库字体子集里`, () => {
  for (const c of evalMod.CAPTIONS) {
    const full = states.filter((s) => s.captions.some((q) => q.text === c.text && q.alpha > 0.999));
    assert.ok(full.length / FPS >= 1.8, `${c.text} holds ${full.length / FPS}s at full strength`);
  }
  const bounds = evalMod.CAPTIONS.slice(1).map((c) => c.t0);
  for (const s of states) {
    assert.ok(s.captions.filter((c) => c.alpha > 0.05).length <= 1, `two lines overlap at t=${s.t}`);
    if (bounds.every((b) => Math.abs(s.t - b) > evalMod.XFADE)) assert.ok(s.captions.some((c) => c.alpha > 0.999), `blank at t=${s.t}`);
  }
  const cmap = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const sans = cmap('NotoSansSC-var.woff2');
  const brush = cmap('MaShanZheng-400.woff2');
  const latin = cmap('Barlow-400.woff2');
  const has = (set, str) => [...str].every((ch) => set.has(ch.codePointAt(0)));
  for (const c of evalMod.CAPTIONS) assert.ok(compMod.ON_SCREEN.sans.includes(c.text), `${c.text} is whitelisted`);
  for (const str of compMod.ON_SCREEN.sans) assert.ok(has(sans, str), `NotoSansSC lacks a glyph in ${str}`);
  for (const str of compMod.ON_SCREEN.brush) assert.ok(has(brush, str), `MaShanZheng lacks a glyph in ${str}`);
  for (const str of compMod.ON_SCREEN.latin) assert.ok(has(latin, str), `Barlow lacks a glyph in ${str}`);
  for (const s of states) {
    const digits = `0${s.clock.h}:${String(s.clock.m).padStart(2, '0')}${s.docked}${s.atSea}`;
    assert.ok([...digits].every((ch) => compMod.ON_SCREEN.latin.some((w) => w.includes(ch))), digits);
    assert.equal(s.docked + s.atSea, evalMod.BOATS.length);
  }
});

test(`${ID}: 跟随交付帧率换算时间`, () => {
  const a = evalMod.evaluate({ ...ctx, fps: 30 }, {}, 150, 0).styleState;
  const b = evalMod.evaluate(ctx, {}, 300, 0).styleState;
  assert.equal(a.t, b.t);
  assert.deepEqual(a.boats, b.boats);
});

test(`${ID}: renderCanvas 每帧画得完，坐标里没有 NaN`, () => {
  const bad = [];
  const calls = { n: 0 };
  const g = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return (s) => ({ width: 10 * String(s).length });
      return (...args) => {
        calls.n++;
        if (args.some((v) => typeof v === 'number' && !Number.isFinite(v))) bad.push(`${String(key)}(${args.join(',')})`);
      };
    },
    set(target, key, value) {
      target[key] = value;
      return true;
    },
  });
  const hd = compMod.create(ctx, {});
  for (const f of [0, 60, 190, 220, 300, 360, 456, 552, 600]) {
    hd.apply(f, 0);
    hd.object.renderCanvas(g, [W, H], null);
  }
  assert.ok(calls.n > 1000, 'draws a lot of shapes');
  assert.deepEqual(bad.slice(0, 5), []);
});
