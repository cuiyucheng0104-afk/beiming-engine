import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { orbitDeg: 30, shadowSoft: 0.9, grain: 0.06, vignette: 0.4, paperColor: '#DDD3BE' },
  frames: [0, 120, 240],
});

const ID = 'primary-form-sheet';
const ctx = makeTestCtx(4407, ID);
const FPS = evalMod.NATIVE_FPS;
const W = 1280;
const H = 720;
const at = (t) => evalMod.evaluate(ctx, {}, Math.round(t * FPS), 0).styleState;

// 某一时刻每块板轮廓点投到画面上，与设计稿位置（乘推近倍数）差多少，单位是画面半高
function misfit(t, { settled = false, standing = false } = {}) {
  const st = at(t);
  const view = evalMod.makeView(st.cam, W, H);
  let worst = 0;
  let sum = 0;
  let n = 0;
  for (const p of evalMod.PLATES) {
    const m = st.plates[p.i];
    if (!m.shown) continue;
    const t0 = evalMod.cueTime(p);
    if (settled && t0 !== null && t - t0 < 1.2) continue;
    if (standing && t0 !== null) continue;
    const fr = evalMod.plateFrame(p, m);
    for (const loop of evalMod.OUTLINES[p.i]) {
      for (const q of loop) {
        const uv = view.toUv(view.toCam(evalMod.platePoint(fr, q, 0)));
        const d = Math.hypot(uv[0] - (p.at[0] + q[0]) * st.zoom, uv[1] - (p.at[1] + q[1]) * st.zoom);
        worst = Math.max(worst, d);
        sum += d;
        n++;
      }
    }
  }
  return { worst, mean: sum / Math.max(1, n), n };
}

// 劈开的一对板在接缝上的同一个设计稿点，各自投到画面上相距多远（画面半高）
function seamGap(t, a, b, q) {
  const st = at(t);
  const view = evalMod.makeView(st.cam, W, H);
  const pa = evalMod.PLATES.find((p) => p.name === a);
  const pb = evalMod.PLATES.find((p) => p.name === b);
  const uvOf = (p) => {
    const fr = evalMod.plateFrame(p, st.plates[p.i]);
    return view.toUv(view.toCam(evalMod.platePoint(fr, [q[0] - p.at[0], q[1] - p.at[1]], 0)));
  };
  const [ua, ub] = [uvOf(pa), uvOf(pb)];
  return Math.hypot(ua[0] - ub[0], ua[1] - ub[1]);
}
const SEAMS = [
  ['sun-west', 'sun-east', [0.98, 0.6]],
  ['back-west', 'back-east', [-0.4, 0.1]],
  ['sea-west', 'sea-mid', [-0.5, -0.3]],
  ['sea-mid', 'sea-east', [0.6, -0.3]],
];

test(`${ID}: 对齐机位上每块落定的板都拼回设计稿，推近后按同一比例放大`, () => {
  for (const t of [evalMod.LOCK_AT, 7.0, 8.2, 9.1, 9.95]) {
    const { worst, n } = misfit(t, { settled: true });
    assert.ok(n > 400, `t=${t} checks ${n} outline points`);
    assert.ok(worst < 2e-3, `t=${t} worst misfit ${worst.toFixed(5)} (≈${(worst * H / 2).toFixed(2)} px)`);
  }
  // 片尾所有板（包括最后翻进来的字母板）都落定
  assert.ok(misfit(9.95).worst < 2e-3);
  assert.ok(at(9.95).zoom > 1.03 && at(9.95).zoom < 1.05, 'after the lock only the lens pushes in a little');
});

test(`${ID}: 对齐之前是一座零散的雕塑，劈开的圆和断开的海平线明显错开，错位随镜头靠近单调变小`, () => {
  for (const [a, b, q] of SEAMS) {
    const g0 = seamGap(0.8, a, b, q);
    assert.ok(g0 > 0.08, `${a}/${b} gap at 0.8 s is only ${(g0 * H / 2).toFixed(1)} px`);
    assert.ok(seamGap(evalMod.LOCK_AT, a, b, q) < 1e-3, `${a}/${b} closes at the lock`);
  }
  // 只看开场就挂着的板，免得翻板动作干扰单调性
  let prev = Infinity;
  for (let t = 0; t <= evalMod.LOCK_AT + 1e-9; t += 0.25) {
    const { mean } = misfit(t, { standing: true });
    assert.ok(mean < prev, `misfit stops shrinking at t=${t.toFixed(2)} (${mean} >= ${prev})`);
    prev = mean;
  }
  assert.ok(misfit(2.2).worst > 0.3, 'the broken poster is far from aligned at 2.2 s');
});

test(`${ID}: 板按拍子一拍一块翻进来，远近拉开、互不重叠，漆色只有红黄蓝黑`, () => {
  const cues = evalMod.PLATES.filter((p) => p.cue !== null).map((p) => p.cue);
  assert.equal(new Set(cues).size, cues.length, 'one plate per beat');
  for (const c of cues) assert.ok(Number.isInteger(c) && c >= 1, `cue ${c} is a whole beat`);
  for (const p of evalMod.PLATES) {
    if (p.cue === null) continue;
    const landed = evalMod.plateMotion(p, p.cue * evalMod.BEAT + 0.05);
    assert.ok(Math.abs(landed.turn) < 0.5, `${p.name} is mostly turned in just after its beat (${landed.turn.toFixed(2)})`);
    assert.equal(evalMod.plateMotion(p, evalMod.cueTime(p) - 0.01).shown, false);
  }
  const shapes = evalMod.PLATES.filter((p) => p.form.kind !== 'glyph');
  assert.ok(shapes.filter((p) => p.cue !== null).every((p) => p.cue < 13), 'every shape plate is in before the lock');
  assert.ok(evalMod.PLATES.filter((p) => p.form.kind === 'glyph').every((p) => p.cue > 13), 'letter plates come after the lock');
  const depths = evalMod.PLATES.map((p) => p.depth).sort((a, b) => a - b);
  assert.ok(depths.at(-1) - depths[0] >= 3, 'the sculpture is at least three units deep');
  for (let i = 1; i < depths.length; i++) assert.ok(depths[i] - depths[i - 1] >= 0.149, `plates at ${depths[i - 1]} and ${depths[i]} nearly touch`);
  for (const [a, b] of SEAMS) {
    const da = evalMod.PLATES.find((p) => p.name === a).depth;
    const db = evalMod.PLATES.find((p) => p.name === b).depth;
    assert.ok(Math.abs(da - db) >= 0.5, `${a} and ${b} hang one in front of the other`);
  }
  for (const p of evalMod.PLATES) {
    assert.ok(Object.hasOwn(compMod.INKS, p.role), `${p.name} uses a primary ink`);
    assert.ok(p.depth < evalMod.EYE_Z - evalMod.WALL_Z - 1, `${p.name} hangs clear of the wall`);
  }
  // 四种漆色：红黄蓝饱和、黑最暗，红黄蓝的主通道各不相同
  const sat = (c) => Math.max(...c) - Math.min(...c);
  for (const k of ['red', 'yellow', 'blue']) assert.ok(sat(compMod.INKS[k]) > 100, `${k} is a saturated primary`);
  assert.ok(Math.max(...compMod.INKS.ink) < 40, 'black is near black');
  assert.equal(compMod.INKS.red.indexOf(Math.max(...compMod.INKS.red)), 0);
  assert.equal(compMod.INKS.blue.indexOf(Math.max(...compMod.INKS.blue)), 2);
  assert.ok(compMod.INKS.yellow[0] > 200 && compMod.INKS.yellow[1] > 150 && compMod.INKS.yellow[2] < 60, 'yellow is yellow');
});

test(`${ID}: 绕行时光圈开大，落位时收到零；落位那一下的震动在三分之一秒内衰减干净`, () => {
  assert.ok(at(2).aperture > 0.99);
  for (let t = evalMod.LOCK_AT; t <= 10; t += 0.5) assert.equal(at(t).aperture, 0);
  assert.ok(Math.abs(at(evalMod.LOCK_AT + 0.03).cam.jolt) > 1e-3, 'there is a click');
  assert.ok(Math.abs(at(evalMod.LOCK_AT + 0.34).cam.jolt) < 5e-5, 'the click is gone');
  const a = at(1).cam;
  const b = evalMod.evaluate(ctx, { orbitDeg: 70 }, FPS, 0).styleState.cam;
  assert.ok(b.eye[0] > a.eye[0], 'orbitDeg swings the opening view further to the side');
});

test(`${ID}: 跟随交付帧率换算时间`, () => {
  const a = evalMod.evaluate({ ...ctx, fps: 60 }, {}, 300, 0).styleState;
  const b = evalMod.evaluate(ctx, {}, 150, 0).styleState;
  assert.equal(a.t, b.t);
  assert.deepEqual(a.cam, b.cam);
  assert.deepEqual(a.plates, b.plates);
});

test(`${ID}: 题字、印章、裁切线在对齐之后依次上版，屏上文字全在仓库字体子集里`, () => {
  assert.equal(at(evalMod.LOCK_AT).tagline, 0);
  assert.ok(at(8.0).tagline === 0 && at(8.6).tagline === 1);
  assert.ok(at(8.4).stamp === 0 && at(8.7).stamp === 1 && at(9.1).crop === 1);
  const cmap = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const has = (set, str) => [...str].every((ch) => set.has(ch.codePointAt(0)));
  const sans = cmap('NotoSansSC-var.woff2');
  const brush = cmap('MaShanZheng-400.woff2');
  const latin = cmap('Barlow-500.woff2');
  for (const s of compMod.ON_SCREEN.sans) assert.ok(has(sans, s), `NotoSansSC lacks a glyph in ${s}`);
  for (const s of compMod.ON_SCREEN.brush) assert.ok(has(brush, s), `MaShanZheng lacks a glyph in ${s}`);
  for (const s of compMod.ON_SCREEN.latin) assert.ok(has(latin, s), `Barlow lacks a glyph in ${s}`);
  // comp 源码里出现的每一句屏上文字都在白名单里
  const src = fs.readFileSync(new URL('./comp.mjs', import.meta.url), 'utf8');
  const literals = [...src.matchAll(/const (?:TAGLINE|SEAL|IMPRINT) = '([^']+)'/g)].map((m) => m[1]);
  assert.equal(literals.length, 3);
  const all = [...compMod.ON_SCREEN.sans, ...compMod.ON_SCREEN.brush, ...compMod.ON_SCREEN.latin];
  for (const s of literals) assert.ok(all.includes(s), `${s} is whitelisted`);
});

test(`${ID}: renderCanvas 每帧画得完，坐标里没有 NaN`, () => {
  const bad = [];
  const calls = { n: 0 };
  const grad = { addColorStop() {} };
  const g = new Proxy({}, {
    get(target, key) {
      if (key in target) return target[key];
      if (key === 'measureText') return (s) => ({ width: 10 * String(s).length });
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => grad;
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
  for (const f of [0, 24, 66, 120, 174, 195, 200, 240, 255, 273, 299]) {
    hd.apply(f, 0);
    hd.object.renderCanvas(g, [W, H], null);
  }
  assert.ok(calls.n > 5000, `draws a lot of shapes (${calls.n})`);
  assert.deepEqual(bad.slice(0, 5), []);
});
