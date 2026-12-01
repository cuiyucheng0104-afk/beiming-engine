// 对拍阶梯第 4 级（level4.mjs）的测试。纯逻辑部分任何机器都跑；端到端部分要参考包（标准答案机的产物，不在仓库里）与编好的渲染程序：
// BEIMING_CORE_LADDER_ROOT 指参考包根目录，没设、或没有编好的程序又没设 BEIMING_CHASSIS_E2E=1，就跳过（不在这里现编）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { THRESHOLDS } from '../../../verify/floorgate.mjs';
import { OIDN_LOCK, OUT, sourceKey } from './build.mjs';
import { CONTROL, ENERGY, NEGATIVES, SHAPES, denoiseComparison, denoiseImage, energyRatio, gates, groupSumError, level4Points, linkScenePack, runLevel4 } from './level4.mjs';
import { writePack } from './scenepack.mjs';

const ROOT = process.env.BEIMING_CORE_LADDER_ROOT;
const E2E = process.env.BEIMING_CHASSIS_E2E === '1';

// 参考包的目录名就是地址（sha256:…），Windows 的文件名不许有冒号，参考包根目录在那里建不出来
test('取值点：按（场景包, 帧）归组，判 l4/a、l4/b、l4/d、l4/e；对照包按参考包清单认出来；同一组指向不同参考包时拒收', { skip: process.platform === 'win32' && '参考包目录名带冒号，Windows 上建不出来' }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'level4-cov-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pt = (id, pack, frame, ref) => ({ id, params: {}, scenePackDir: `scene-packs/${pack}`, frame, size: [8, 4], ref });
  const write = (points) => fs.writeFileSync(path.join(root, 'coverage.json'), JSON.stringify({ points }));
  write([pt('l4/a/r/k/i0', 'h', 0, 'sha256:a'), pt('l4/a/r/k/i45', 'h', 1, 'sha256:b'), pt('l4/b/point', 'p', 0, 'sha256:c'), pt('l4/c/link', 'l4-link', 0, 'sha256:d'), pt('l3/x', 'q', 0, 'sha256:e'), pt('l4/d/bevel', 'l4-bevel', 0, 'sha256:g'), pt('l4/f/part', 'part', 0, 'sha256:h')]);
  fs.mkdirSync(path.join(root, 'refs', 'sha256:f'), { recursive: true });
  fs.writeFileSync(path.join(root, 'refs', 'sha256:f', 'ref.json'), JSON.stringify({ ref: `oracle/${CONTROL}/f0000/physical/x` }));
  fs.mkdirSync(path.join(root, 'scene-packs', CONTROL), { recursive: true });
  const g = level4Points(root);
  assert.deepEqual(g.map((x) => [x.pack, x.frame, x.ref, x.judged]), [['h', 0, 'sha256:a', true], ['h', 1, 'sha256:b', true], ['p', 0, 'sha256:c', true], ['l4-link', 0, 'sha256:d', false], ['l4-bevel', 0, 'sha256:g', true], ['part', 0, 'sha256:h', false], [CONTROL, 0, 'sha256:f', false]]);
  write([pt('l4/a/1', 'h', 0, 'sha256:a'), pt('l4/a/2', 'h', 0, 'sha256:z')]);
  assert.throws(() => level4Points(root), /指向不同的参考包/);
});

test('能量比与灯组自检：整帧和之比；灯组之和对 color 的最大相对差（两边都是 0 记 0）', () => {
  const conv = Float32Array.from([1, 2, 3, 4]);
  assert.ok(Math.abs(energyRatio([Float32Array.from([1, 2, 3, 4]), Float32Array.from([1.1, 2, 3, 4])], conv) - (10 + 10.1) / 2 / 10) < 1e-6);
  assert.equal(energyRatio([conv], new Float32Array(4)), null);
  assert.deepEqual(ENERGY, [0.97, 1.03]);
  const layers = { color: Float32Array.from([1, 0, 2]), 'lightgroup:a': Float32Array.from([0.5, 0, 2]), 'lightgroup:b': Float32Array.from([0.5, 0, 0]) };
  assert.equal(groupSumError(layers), 0);
  layers['lightgroup:b'][2] = 2e-5;
  assert.ok(Math.abs(groupSumError(layers) - 1e-5) < 1e-9);
});

test('内核侧的链接场景：写出的包过读入器能读的写法，灯只链接到另一个物体；负对照的注入各改一处', () => {
  const spec = linkScenePack();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'level4-link-'));
  try {
    const files = writePack(dir, spec);
    assert.deepEqual(files.map((f) => f.path), ['frames/camera.f32', 'frames/instances.f32', 'frames/lights.f32', 'geometry.glb', 'instances.u32', 'pack.json']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  assert.deepEqual(spec.manifest.lights[0].link, ['other']);
  assert.deepEqual(spec.manifest.world.color, [0, 0, 0]);
  assert.equal(NEGATIVES.length, 5);
  assert.deepEqual(NEGATIVES.filter((n) => n.check.startsWith('l4-')).map((n) => n.check).sort(), Object.keys(SHAPES).filter((k) => k !== 'l4-mirror').sort(), '每个图案节点的包各有一项负对照');
  for (const n of NEGATIVES) for (const i of n.inject) assert.ok(fs.readFileSync(path.join(OUT, '..', '..', 'beiming', 'sources', 'core', i.file), 'utf8').split(i.from).length === 2, `${n.name}：${i.file} 里要恰好有一处「${i.from}」`);
});

test('两道门：分灯组参考包这一层全黑、核心也全黑算过（记 black）；参考全黑而核心有亮度不过；两个种子出了同一张不黑的图照旧不判；color 主层全黑或地板缺项不过', () => {
  const [w, h] = [16, 16], n = THRESHOLDS.welch.seeds;
  const flat = (v) => Array.from({ length: n }, () => new Float32Array(3 * w * h).fill(v));
  const ref = { floor: { rerunBitExact: true, seedVsSeedPsnr: 0, seedVsSeedFlipMean: 0.01 } };
  const black = gates(w, h, flat(0), flat(0), ref, 'key');
  assert.equal(black.floor.status, 'black');
  assert.equal(black.ok, true);
  const lit = gates(w, h, flat(0.5), flat(0), ref, 'key');
  assert.equal(lit.ok, false);
  const same = gates(w, h, flat(0.5), flat(0.5), ref, 'key');
  assert.equal(same.floor.status, 'unset');
  assert.equal(same.ok, false);
  // color 主层：整幅全黑不走全黑的例外，地板照参考包清单判
  const colorBlack = gates(w, h, flat(0), flat(0), { floor: { ...ref.floor, seedVsSeedFlipMean: 0 } }, 'color');
  assert.equal(colorBlack.floor.status, 'fail');
  assert.equal(colorBlack.ok, false);
  // color 主层参考与核心都全黑、清单地板是正数：黑屏不能记成通过
  const colorBlackFloor = gates(w, h, flat(0), flat(0), ref, 'color');
  assert.equal(colorBlackFloor.ok, false);
  assert.equal(colorBlackFloor.floor.status, 'fail');
  // 只有一边全黑也不过
  assert.equal(gates(w, h, flat(0), flat(0.5), ref, 'color').ok, false);
  assert.equal(gates(w, h, flat(0.5), flat(0), ref, 'color').ok, false);
  // 参考包清单缺地板（缺项或写成 null）：不判，不过，也不改拿种子现算
  for (const floor of [{ rerunBitExact: true }, { rerunBitExact: true, seedVsSeedFlipMean: null }, undefined]) {
    for (const v of [0, 0.5]) {
      const g = gates(w, h, flat(v), flat(v), { floor }, 'color');
      assert.equal(g.floor.status, v === 0 ? 'fail' : 'unset', JSON.stringify(floor));
      assert.equal(g.ok, false, JSON.stringify(floor));
    }
  }
});

/** 假的 core-render denoise：出来的图是 颜色 + 10 × 反照率 + 100 × 法线 + 1000 × 它看到的行号，行序一变结果就变 */
function fakeDenoiser(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'level4-denoise-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'core-render');
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('node:fs'), a = process.argv.slice(2), get = (k) => a[a.indexOf(k) + 1];
const read = (k) => { const b = fs.readFileSync(get(k)); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4); };
const [c, al, nm] = [read('--color'), read('--albedo'), read('--normal')], row = 3 * Number(get('--width'));
const out = Float32Array.from(c, (v, i) => v + 10 * al[i] + 100 * nm[i] + 1000 * Math.floor(i / row));
fs.writeFileSync(get('-o'), Buffer.from(out.buffer).subarray(0, process.env.FAKE_DENOISE_SHORT ? 12 : out.byteLength));
`, { mode: 0o755 });
  return bin;
}

test('降噪前后比较：图照 Cycles 渲染缓冲的行序（第一行是画面最下面一行）喂给降噪器，出来再翻回；读回的大小不对拒收', { skip: process.platform === 'win32' && '假程序是带 #! 的脚本' }, (t) => {
  const bin = fakeDenoiser(t), [w, h] = [2, 3], n = 3 * w * h;
  const color = Float32Array.from({ length: n }, (_, i) => i / 64), albedo = Float32Array.from({ length: n }, (_, i) => (i % 5) / 8), normal = Float32Array.from({ length: n }, (_, i) => (i % 3) / 4);
  const got = denoiseImage(bin, w, h, color, albedo, normal);
  // 画面第 y 行在降噪器眼里是第 h − 1 − y 行
  const want = Float32Array.from({ length: n }, (_, i) => color[i] + 10 * albedo[i] + 100 * normal[i] + 1000 * (h - 1 - Math.floor(i / (3 * w))));
  assert.deepEqual([...got], [...want]);
  process.env.FAKE_DENOISE_SHORT = '1';
  t.after(() => { delete process.env.FAKE_DENOISE_SHORT; });
  assert.throws(() => denoiseImage(bin, w, h, color, albedo, normal), /降噪出来的图大小不对/);
});

test('降噪前后比较：这台机器没有 OIDN 库时降噪后一半记没比；库在而内容与锁文件对不上是 env.lib-mismatch，不当成没有库放过去', (t) => {
  const entry = JSON.parse(fs.readFileSync(OIDN_LOCK, 'utf8')).platforms[`${process.platform}-${process.arch}`];
  if (!entry) { t.skip('锁文件里没有这个平台的库'); return; }
  const [w, h] = [16, 16], img = (k) => ({ color: Float32Array.from({ length: 3 * w * h }, (_, i) => ((i * k) % 17) / 16), albedo: new Float32Array(3 * w * h), normal: new Float32Array(3 * w * h) });
  const lib = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'level4-oidn-')), 'lib'), saved = { ...process.env };
  t.after(() => { fs.rmSync(path.dirname(lib), { recursive: true, force: true }); for (const k of ['BEIMING_OIDN_LIB', 'BEIMING_BLENDER']) if (k in saved) process.env[k] = saved[k]; else delete process.env[k]; });
  process.env.BEIMING_OIDN_LIB = lib;
  const absent = denoiseComparison(w, h, img(1), [img(2), img(3)]);
  assert.match(absent.denoised.skipped, /找不到 OIDN 的库目录/);
  assert.ok(absent.noisy.gap > 0);
  fs.mkdirSync(lib);
  for (const f of Object.keys(entry.files)) fs.writeFileSync(path.join(lib, f), 'x');
  assert.throws(() => denoiseComparison(w, h, img(1), [img(2), img(3)]), (e) => e.code === 'env.lib-mismatch' && /sha256 对不上/.test(e.message));
});

const built = () => fs.existsSync(path.join(OUT, 'bin', `core-render-${sourceKey([])}${process.platform === 'win32' ? '.exe' : ''}`));

test('端到端：l4/a、l4/b、l4/d、l4/e 逐通道过两道门与形状量具，能量比在范围里，自检与链接过，负对照判得出', { timeout: 14_400_000 }, async (t) => {
  if (!ROOT) { t.skip('没设 BEIMING_CORE_LADDER_ROOT（参考包由标准答案机出，不在仓库里）'); return; }
  if (!E2E && !built()) { t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）'); return; }
  let rep;
  try {
    rep = await runLevel4({ root: ROOT, log: (s) => t.diagnostic(s) });
  } catch (e) {
    if (e.missing && !E2E) { t.skip(`缺：${e.missing}`); return; }
    throw e;
  }
  for (const r of rep.rows) {
    t.diagnostic(`${r.pack}#${r.frame}: ${r.channels.map((c) => `${c.name} ${c.floor.status}/${c.welch.pass} ${c.energy ?? ''}`).join('；')}`);
    if (r.judged) assert.ok(r.gatesOk, `${r.pack} 第 ${r.frame} 帧两道门不过`);
    if (r.judged) assert.ok(r.shapesOk, `${r.pack} 第 ${r.frame} 帧形状量具不过：${JSON.stringify(r.shapes)}`);
    assert.ok(r.energyOk, `${r.pack} 第 ${r.frame} 帧有灯组的能量比出了 [${ENERGY}]`);
    assert.ok(r.selfOk, `${r.pack} 第 ${r.frame} 帧灯组之和对 color 差 ${r.selfCheck}`);
  }
  assert.ok(rep.link.constructed.ok, `链接场景里被排除的灯的灯组最大 ${rep.link.constructed.keyMax}`);
  for (const n of rep.negatives) assert.ok(n.caught, `负对照 ${n.name} 判不出`);
  assert.ok(rep.ok);
});
