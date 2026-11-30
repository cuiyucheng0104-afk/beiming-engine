// agx-mhc 算子链（view-chain.mjs）的自检。前半不要外部工具：清单的写法、目录核对的报错码、geq 表达式的拼法。
// 有 ffmpeg 时把一条现做的小链（各种算子都有）过 chainFilter 给的滤镜，对 applyAgxChain 逐分量比；
// 本机还有 Blender 时现派生一遍，核它和仓库里的清单逐字节相同，再拿真链对 applyAgxChain 比。临时文件都在系统临时目录里，跑完删掉。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { tools } from '../stitch.mjs';
import { agxChain, applyAgxChain, parseCube } from './bake-agx.mjs';
import { chainFilter, ensureViewChain, ffmpegPixels, opsFilter, opsJson, readChainLock, verifyViewChain } from './view-chain.mjs';

const hex = (b) => createHash('sha256').update(b).digest('hex');
const code = (c) => (e) => e.code === c;
const onPath = (name) => (process.env.PATH ?? '').split(delimiter).filter(Boolean).map((dir) => join(dir, name));
const BLENDER = (process.env.BEIMING_BLENDER ? [process.env.BEIMING_BLENDER] : ['/Applications/Blender.app/Contents/MacOS/Blender', ...onPath('blender')]).find((p) => existsSync(p));
let HAS_FFMPEG = false;
try { HAS_FFMPEG = spawnSync(tools().ffmpeg, ['-version'], { stdio: 'ignore', timeout: 15000 }).status === 0; } catch { /* 没有 ffmpeg */ }
const temp = (t) => { const d = mkdtempSync(join(tmpdir(), 'beiming-view-chain-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('清单：次序编号、来源在 Blender 的色彩配置目录下、sha256 是 64 位十六进制、两张三维表夹着三段参数', () => {
  const lock = readChainLock();
  assert.equal(lock.name, 'agx-mhc');
  assert.deepEqual([lock.display, lock.view, lock.look], ['sRGB', 'AgX', 'AgX - Medium High Contrast']);
  assert.deepEqual(lock.chain.map((x) => x.file.slice(-5)), ['.json', '.cube', '.json', '.cube', '.json']);
  lock.chain.forEach((x, i) => {
    assert.ok(x.file.startsWith(`${String(i).padStart(2, '0')}-`), x.file);
    assert.match(x.sha256, /^[0-9a-f]{64}$/);
    assert.ok(x.from.startsWith('datafiles/colormanagement/'), x.from);
  });
  assert.ok(Object.keys(lock.blender).length >= 1);
});

test('目录核对：缺文件报 env.missing-tool，内容不对或多出文件报 env.lib-mismatch', (t) => {
  const dir = temp(t);
  const lock = { name: 'x', blender: { '0.0': {} }, chain: [{ file: '00-ops.json', sha256: hex('[]\n') }] };
  assert.throws(() => verifyViewChain(dir, lock), code('env.missing-tool'));
  writeFileSync(join(dir, '00-ops.json'), '[ ]\n');
  assert.throws(() => verifyViewChain(dir, lock), code('env.lib-mismatch'));
  writeFileSync(join(dir, '00-ops.json'), '[]\n');
  assert.deepEqual(verifyViewChain(dir, lock), [{ file: '00-ops.json', sha256: hex('[]\n') }]);
  writeFileSync(join(dir, 'extra.cube'), '');
  assert.throws(() => verifyViewChain(dir, lock), code('env.lib-mismatch'));
});

test('算子参数取 10 位有效数字：两种架构上 OCIO 合并矩阵末位不同的同一个数写出同样的字节，整数与字符串不动', () => {
  // 两个数取自苹果机与 x86-64 Linux 上的 Blender 派生出的同一个矩阵元素
  const op = (x) => [{ op: 'matrix', m: [x, 0, 1], base: 2, style: 'GRADING_LOG' }];
  assert.equal(opsJson(op(0.5593711333100773)), opsJson(op(0.5593711333100774)));
  assert.equal(opsJson(op(0.5593711333100773)), '[{"op":"matrix","m":[0.5593711333,0,1],"base":2,"style":"GRADING_LOG"}]');
  assert.equal(opsJson([Number.MAX_VALUE]), `[${Number.MAX_VALUE}]`, '取整会溢出的原样写');
});

test('geq 的拼法：零系数不写，不认识的算子和不支持的方向报错；chainFilter 读文件前核 sha256', (t) => {
  const m = [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
  assert.equal(opsFilter([{ op: 'matrix', m, offset: [0, 0, 0.5, 0], forward: true }]), "geq=r='2*(r(X,Y))':g='1*(g(X,Y))':b='0.5'");
  const cross = { op: 'matrix', m: [1, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], offset: [0, 0, 0, 0], forward: true };
  assert.equal(opsFilter([cross, { op: 'log', base: 2, forward: false }]).split('geq=').length - 1, 1, '跨通道矩阵在最前，不切');
  assert.equal(opsFilter([{ op: 'log', base: 2, forward: false }, cross]),
    "geq=r='pow(2,r(X,Y))':g='pow(2,g(X,Y))':b='pow(2,b(X,Y))',geq=r='1*(r(X,Y))+1*(g(X,Y))':g='1*(g(X,Y))':b='1*(b(X,Y))'", '跨通道矩阵前已有式子，先落一个 geq');
  assert.equal(opsFilter([]), 'null');
  assert.throws(() => opsFilter([{ op: 'range' }]), /不认识的算子/);
  assert.throws(() => opsFilter([{ op: 'matrix', m, offset: [0, 0, 0, 0], forward: false }]), /正向/);
  assert.throws(() => opsFilter([{ op: 'exponent', value: [2, 2, 2, 1], negative: 'NEGATIVE_PASS_THRU', forward: true }]), /负数/);
  const dir = temp(t);
  writeFileSync(join(dir, '00-ops.json'), '[]\n');
  assert.throws(() => chainFilter({ dir, chain: [{ file: '00-ops.json', sha256: '0'.repeat(64) }] }), code('contract.delivery-mismatch'));
  assert.throws(() => chainFilter({ dir, chain: [] }), /至少 1 项/);
});

/** 一条什么算子都有的小链：色域矩阵 → log2 → 缩放 → 5³ 表 → log 式对比度 → 指数 → sRGB 编码 */
function smallChain(dir) {
  const lines = ['LUT_3D_SIZE 5'];
  for (let b = 0; b < 5; b++) for (let g = 0; g < 5; g++) for (let r = 0; r < 5; r++) lines.push([r * r, g, (r + b) / 2].map((v) => (v / 16 + 0.3).toFixed(6)).join(' '));
  writeFileSync(join(dir, '01-t.cube'), `${lines.join('\n')}\n`);
  const pre = [
    { op: 'matrix', m: [0.6, 0.3, 0.1, 0, 0.1, 0.8, 0.1, 0, 0.05, 0.15, 0.8, 0, 0, 0, 0, 1], offset: [0, 0, 0, 0], forward: true },
    { op: 'log', base: 2, forward: true },
    { op: 'matrix', m: [0.04, 0, 0, 0, 0, 0.04, 0, 0, 0, 0, 0.04, 0, 0, 0, 0, 1], offset: [0.5, 0.5, 0.5, 0], forward: true },
  ];
  const post = [
    { op: 'grading-primary', style: 'GRADING_LOG', forward: true, brightness: [0, 0, 0, 0], contrast: [1.2, 1.2, 1.2, 1], gamma: [1, 1, 1, 1], offset: [0, 0, 0, 0],
      exposure: [0, 0, 0, 0], lift: [0, 0, 0, 0], gain: [1, 1, 1, 1], saturation: 1, pivot: -0.2, pivotBlack: 0, pivotWhite: 1, clampBlack: -1.7976931348623157e308, clampWhite: 1.7976931348623157e308 },
    { op: 'exponent', value: [2.4, 2.4, 2.4, 1], negative: 'NEGATIVE_CLAMP', forward: true },
    { op: 'moncurve', gamma: [2.4, 2.4, 2.4, 1], offset: [0.055, 0.055, 0.055, 0], negative: 'NEGATIVE_LINEAR', forward: false },
  ];
  writeFileSync(join(dir, '00-ops.json'), JSON.stringify(pre));
  writeFileSync(join(dir, '02-ops.json'), JSON.stringify(post));
  const chain = ['00-ops.json', '01-t.cube', '02-ops.json'].map((file) => ({ file, sha256: hex(readFileSync(join(dir, file))) }));
  return { chain, ops: [...pre, { op: 'lut3d', lut: parseCube(readFileSync(join(dir, '01-t.cube'), 'utf8')) }, ...post] };
}

const PIXELS = [[0, 0, 0], [0.18, 0.18, 0.18], [1, 1, 1], [16, 16, 16], [3.2, 0.8, 0.4], [0.02, 0.5, 9], [1e-6, 2000, 0.5], [0.4, 0.4, 0]];
const worst = (got, want) => Math.max(...got.flatMap((p, i) => p.map((v, c) => Math.abs(v - want[i][c]))));

test('ffmpeg 执行 chainFilter 的滤镜和 applyAgxChain 是同一条算式', { skip: HAS_FFMPEG ? false : '本机没有 ffmpeg' }, (t) => {
  const dir = temp(t), { chain, ops } = smallChain(dir);
  const got = ffmpegPixels(PIXELS, chainFilter({ dir, chain }), dir);
  const d = worst(got, PIXELS.map((p) => applyAgxChain(p, { ops })));
  t.diagnostic(`小链：ffmpeg 对 applyAgxChain 最大差 ${d.toExponential(2)}`);
  assert.ok(d <= 1e-5, `差 ${d}`);
});

test('实跑：从本机 Blender 派生的算子链和清单逐字节相同，ffmpeg 执行它对 applyAgxChain', { skip: BLENDER && HAS_FFMPEG ? false : '要本机 Blender 与 ffmpeg', timeout: 300000 }, async (t) => {
  const work = temp(t), dir = join(work, 'agx-mhc');
  const chain = await ensureViewChain({ blenderBin: BLENDER, dir });
  assert.deepEqual(chain, readChainLock().chain.map(({ file, sha256 }) => ({ file, sha256 })));
  assert.deepEqual(await ensureViewChain({ blenderBin: null, dir }), chain, '核得过的目录不再要 Blender');
  const ref = await agxChain({ blenderBin: BLENDER, workDir: work });
  const d = worst(ffmpegPixels(PIXELS, chainFilter({ dir, chain }), work), PIXELS.map((p) => applyAgxChain(p, ref)));
  t.diagnostic(`agx-mhc：ffmpeg 对 applyAgxChain 最大差 ${d.toExponential(2)}`);
  assert.ok(d <= 1e-5, `差 ${d}`);
});
