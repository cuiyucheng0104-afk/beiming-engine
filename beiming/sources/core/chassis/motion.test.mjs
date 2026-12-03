// 内核出的 motion 层（core-render render-pack --passes，输出通道契约 5.6）和解析值对拍：scenepack.mjs 的
// movingPack 写出已知运动的包（板平移、板旋转、相机移动、板的网格逐帧变形），测试照场景规格自己求交、照两帧的矩阵自己投影，算出每个像素的
// motion（快门角为 0：第 F + 1 帧的屏幕位置减第 F 帧的，最后一帧向后差分；开着快门：快门关上那一刻的减打开那一刻的，除以快门角 ÷ 360，
// 两个时刻照时间键契约 5.5 的快门位置），和层里读出来的比。物体内部（离板边至少 MARGIN 米）的像素两个分量都要在 TOL 像素以内。
// 只有一帧的包 motion 全 0 在 passes.test.mjs 里查。
// 软件求交（THREERT_HWRT=0）与默认的求交（显卡开得起来硬件求交时就是硬件）各跑一遍。
// 要渲染程序与显卡：BEIMING_CHASSIS_E2E=1 时现编、渲不出来算失败；否则只用编好的那份，没有或渲不出来就跳过。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { OUT, PRESETS, buildRenderer, sourceKey } from './build.mjs';
import { camera, f32s, hit, mul, objects, point, rotateX, rotateY, screen } from './moving.mjs';
import { IDENTITY, movingPack, translate, writePack } from './scenepack.mjs';

const E2E = process.env.BEIMING_CHASSIS_E2E === '1';
const EXE = process.platform === 'win32' ? '.exe' : '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-motion-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const [W, H] = [320, 180];
const TOL = 1e-4;
const MARGIN = 0.02;

function renderer(t) {
  if (E2E) return buildRenderer().bin;
  const bin = path.join(OUT, 'bin', `core-render-${sourceKey([])}${EXE}`);
  if (fs.existsSync(bin)) return bin;
  t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）');
  return null;
}

let n = 0;
/** 渲第 frame 帧、出层，读回 motion 与编号；渲不出来：E2E 时失败，否则返回 null。args 是追加给 render-pack 的参数 */
function render(t, bin, pack, frame, mode, args = []) {
  const out = path.join(TMP, `r${n++}`);
  const env = { ...process.env };
  delete env.THREERT_MERGED;
  if (mode === 'sw') env.THREERT_HWRT = '0';
  else delete env.THREERT_HWRT;
  const r = spawnSync(bin, ['render-pack', pack, '--frame', String(frame), '-o', path.join(out, 'out.png'), '--spp', '1', '--width', String(W), '--height', String(H), '--no-denoise', '--passes', out, '--presets', PRESETS, ...args], { encoding: 'utf8', env, maxBuffer: 1 << 26 });
  if (r.status !== 0) {
    if (!E2E) { t.skip(`渲不出来（多半是没有显卡）：${r.stderr.trim().split('\n').at(-1)}`); return null; }
    assert.fail(r.stderr);
  }
  const read = (f, T) => { const b = fs.readFileSync(path.join(out, f)); return new T(b.buffer, b.byteOffset, b.byteLength / 4); };
  return { motion: read('motion.f32', Float32Array), id: read('objectId.u32', Uint32Array) };
}

/** 开着快门的解析 motion：第 F 帧的命中点在快门打开、关上两个时刻（帧号可以带小数，spec 照样给出那一刻的矩阵）的屏幕位置之差，
 *  除以窗口长 w（快门角 ÷ 360）；打开的时刻照快门位置（时间键契约 5.5） */
function analyticShutter(spec, f, w, position) {
  const open = f + { start: 0, center: -w / 2, end: -w }[position], close = open + w;
  const cf = camera(f32s(spec.camera(f)), W, H);
  const [co, cc] = [camera(spec.camera(open), W, H), camera(spec.camera(close), W, H)];
  const out = [];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const h = hit(cf, objects(spec, f), i, j, MARGIN);
      if (!h) continue;
      const at = (k) => (h.id === 1 ? spec.board(k) : IDENTITY);
      const [a, b] = [screen(co, point(at(open), h.local)), screen(cc, point(at(close), h.local))];
      out.push({ p: j * W + i, id: h.id, motion: [(b[0] - a[0]) / w, (b[1] - a[1]) / w] });
    }
  }
  return out;
}

/** 解析的 motion：第 F 帧的命中点在另一帧 G 的屏幕位置，减像素中心；forward 为假时取反（后一帧减前一帧） */
function analytic(spec, f, g, forward) {
  const [cf, cg] = [camera(f32s(spec.camera(f)), W, H), camera(f32s(spec.camera(g)), W, H)];
  const out = [];
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const h = hit(cf, objects(spec, f), i, j, MARGIN);
      if (!h) continue;
      const other = objects(spec, g).find(o => o.id === h.id).m;
      const s = screen(cg, point(other, h.local));
      const v = [s[0] - (i + 0.5), s[1] - (j + 0.5)];
      out.push({ p: j * W + i, id: h.id, motion: forward ? v : v.map(x => -x) });
    }
  }
  return out;
}

// 板的网格逐帧变形（变形表，场景包契约 5.13）：第 k 帧顶点照 SHEAR(k) 斜切、拉伸、翘起，各项随 k 线性变，相邻两帧之间顶点线性插值
// 正好是 SHEAR(t)。解析值把它当成实例矩阵 board(k) × SHEAR(k) 的不变形的板（`seen`）；内核那边矩阵与顶点分开走
const SHEAR = k => [1, 0, 0.05 * k, 0, 0.15 * k, 1 + 0.1 * k, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const seen = spec => (spec.deform ? { ...spec, board: k => mul(spec.board(k), spec.deform(k)) } : spec);

const CASES = {
  '板平移（含沿视线方向）': { board: k => translate(0.04 * k, -0.03 * k, -0.15 * k), camera: () => translate(0, 0, 3) },
  '板的网格逐帧变形，板也平移': { board: k => translate(0.03 * k, 0, -0.1 * k), deform: SHEAR, camera: () => translate(0, 0, 3) },
  '板旋转': { board: k => mul(rotateY(0.2 * k), rotateX(0.1 * k)), camera: () => translate(0, 0, 3) },
  '相机移动并转动': { board: () => IDENTITY, camera: k => mul(translate(0.08 * k, 0.05 * k, 3 - 0.2 * k), rotateY(0.03 * k)) },
};
const COUNT = 3;

/** 一种情形、一帧、一种求交：比出最大差。wrong 是负对照用的约定（方向取反） */
function compare(got, want, wrong = false) {
  let [max, same, moved] = [0, 0, 0];
  for (const w of want) {
    assert.equal(got.id[w.p], w.id, `像素 ${w.p} 的编号`);
    const m = wrong ? w.motion.map(x => -x) : w.motion;
    const d = Math.max(Math.abs(got.motion[w.p * 2] - m[0]), Math.abs(got.motion[w.p * 2 + 1] - m[1]));
    max = Math.max(max, d);
    if (d === 0) same++;
    if (Math.hypot(...m) > 0.01) moved++;
  }
  return { max, same, moved, n: want.length };
}

// 开着快门的几种情形：Cycles 的插值在匀速平移、绕定轴匀速转（每帧转过 0.0632 弧度以上，它走球面插值；转得更慢时它改成四元数线性
// 插值再归一，和匀速转差 1e-7 弧度的量级）、相机平移加绕定轴转下就是解析的运动。「板旋转」绕两根轴转，插值不是解析的那一个，不在这里比
const SHUTTER_CASES = {
  '板平移（含沿视线方向）': CASES['板平移（含沿视线方向）'],
  '板绕定轴转': { board: k => rotateY(0.3 * k), camera: () => translate(0, 0, 3) },
  '相机移动并转动': { board: () => IDENTITY, camera: k => mul(translate(0.08 * k, 0.05 * k, 3 - 0.2 * k), rotateY(0.1 * k)) },
  '板的网格逐帧变形，板也平移': CASES['板的网格逐帧变形，板也平移'],
};

for (const mode of ['sw', 'default']) {
  for (const [name, spec] of Object.entries(SHUTTER_CASES)) {
    test(`开着快门的 motion 和解析值对拍（${name}，${mode === 'sw' ? '软件求交' : '默认求交'}）：快门 180 度从帧起点打开、以帧起点为中心，360 度在帧起点关上；物体内部在 ${TOL} 像素以内，窗口放错位置的负对照不过`, (t) => {
      const bin = renderer(t);
      if (!bin) return;
      const dir = path.join(TMP, `pack${n++}`);
      writePack(dir, movingPack({ count: COUNT, ...spec }));
      for (const [deg, position] of [[180, 'start'], [180, 'center'], [360, 'end']]) {
        const got = render(t, bin, dir, 1, mode, ['--shutter-angle', String(deg), '--shutter-position', position]);
        if (!got) return;
        const want = analyticShutter(seen(spec), 1, deg / 360, position);
        const r = compare(got, want);
        t.diagnostic(`快门 ${deg} 度 ${position}：比了 ${r.n} 个像素，动了的 ${r.moved} 个，最大差 ${r.max.toExponential(3)} 像素`);
        assert.ok(r.n > W * H * 0.5 && r.moved > 1000, `比的像素太少：${r.n}，动了的 ${r.moved}`);
        assert.ok(r.max <= TOL, `快门 ${deg} 度 ${position} 最大差 ${r.max} 像素，超过 ${TOL}`);
        // 负对照：窗口放到另一个位置（以帧为中心的拿从帧起点打开的算，别的拿以帧为中心的算）必须对不上
        const wrong = compare(got, analyticShutter(seen(spec), 1, deg / 360, position === 'center' ? 'start' : 'center'));
        t.diagnostic(`  窗口放错位置时最大差 ${wrong.max.toExponential(3)} 像素`);
        assert.ok(wrong.max > 10 * TOL, `窗口放错位置的负对照居然也对得上：${wrong.max}`);
      }
    });
  }
  for (const [name, spec] of Object.entries(CASES)) {
    test(`motion 和解析值对拍（${name}，${mode === 'sw' ? '软件求交' : '默认求交'}）：第 0、1 帧往后差分，最后一帧往前差分；物体内部在 ${TOL} 像素以内，方向取反的负对照不过`, (t) => {
      const bin = renderer(t);
      if (!bin) return;
      const dir = path.join(TMP, `pack${n++}`);
      writePack(dir, movingPack({ count: COUNT, ...spec }));
      for (const f of [0, 1, COUNT - 1]) {
        const forward = f + 1 < COUNT;
        const got = render(t, bin, dir, f, mode);
        if (!got) return;
        const want = analytic(seen(spec), f, forward ? f + 1 : f - 1, forward);
        const r = compare(got, want);
        t.diagnostic(`第 ${f} 帧（${forward ? '往后' : '最后一帧，往前'}）：比了 ${r.n} 个像素，动了的 ${r.moved} 个，最大差 ${r.max.toExponential(3)} 像素，逐位相同 ${r.same} 个`);
        assert.ok(r.n > W * H * 0.5 && r.moved > 1000, `比的像素太少：${r.n}，动了的 ${r.moved}`);
        assert.ok(r.max <= TOL, `第 ${f} 帧最大差 ${r.max} 像素，超过 ${TOL}`);
        // 负对照：方向反过来（例如照搬 Cycles Vector 的后两个分量不取负）必须对不上
        assert.ok(compare(got, want, true).max > 0.01, '方向取反的负对照居然也对得上');
        // 负对照：变形的板只跟着实例矩阵走（另一帧还是这一帧的形状）必须对不上
        if (spec.deform) assert.ok(compare(got, analytic({ ...spec, deform: undefined, board: k => mul(spec.board(k), spec.deform(f)) }, f, forward ? f + 1 : f - 1, forward)).max > 10 * TOL, '只跟着矩阵走的负对照居然也对得上');
      }
    });
  }
}
