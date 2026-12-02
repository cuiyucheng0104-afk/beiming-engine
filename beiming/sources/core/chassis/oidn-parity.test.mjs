// 对拍脚本 oidn-parity.mjs 的纯逻辑：判据、行序翻转、读 Blender 多部件 EXR 时拒绝别的写法，与 OIDN 库的锁文件核对（两档）、OIDN 2.3 档的
// 清单与 Cargo 锁。不要 Blender、不要显卡、不要真库。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import process from 'node:process';
import { CORE, OIDN_BUILDS, OIDN_LOCK, blenderLibDir, findBlender, oidnFileFilter, verifyOidnLibs } from './build.mjs';
import { DEVICES, compare, flipRows, main as parityMain, readBlenderExr, runParity } from './oidn-parity.mjs';

test('判据：暗处看绝对差 1e-3，亮处看相对差 1e-3；最大绝对差与相对差照实记', () => {
  assert.equal(compare(new Float32Array([0.5009, 0, 0]), new Float32Array([0.5, 0, 0]), 1).pass, true);
  assert.equal(compare(new Float32Array([0.5011, 0, 0]), new Float32Array([0.5, 0, 0]), 1).pass, false);
  const bright = compare(new Float32Array([10.009, 0, 0]), new Float32Array([10, 0, 0]), 1);
  assert.equal(bright.pass, true);
  assert.ok(Math.abs(bright.maxAbs - 0.009) < 1e-5 && Math.abs(bright.maxRel - 0.0009) < 1e-6);
  assert.equal(compare(new Float32Array([NaN, 0, 0]), new Float32Array([1, 0, 0]), 1).pass, false);
  // 两张图不一样大不是「多出来的不看」：拒收
  assert.throws(() => compare(new Float32Array(6), new Float32Array(3), 1), /大小不同/);
  assert.throws(() => compare(new Float32Array(3), new Float32Array(6), 1), /大小不同/);
});

test('行序翻转：翻两次回到原样，一次把第一行换到最后', () => {
  const px = Float32Array.from({ length: 2 * 3 * 3 }, (_, i) => i);
  const f = flipRows(px, 2, 3);
  assert.deepEqual([...f.slice(0, 6)], [...px.slice(12, 18)]);
  assert.deepEqual(flipRows(f, 2, 3), px);
});

test('读 Blender 的 EXR：不是 EXR、带压缩的都拒绝', () => {
  assert.throws(() => readBlenderExr(Buffer.alloc(16)), /不是 EXR/);
  const attr = (name, type, value) => Buffer.concat([Buffer.from(`${name}\0${type}\0`), Buffer.from(Int32Array.of(value.length).buffer), value]);
  const box = Buffer.from(Int32Array.of(0, 0, 0, 0).buffer);
  const head = Buffer.concat([Buffer.from(Int32Array.of(20000630, 2).buffer), attr('channels', 'chlist', Buffer.concat([Buffer.from('R\0'), Buffer.from(Int32Array.of(2, 0, 1, 1).buffer), Buffer.from([0])])), attr('compression', 'compression', Buffer.from([3])), attr('dataWindow', 'box2i', box), Buffer.from([0])]);
  assert.throws(() => readBlenderExr(head), /压缩方式 3/);
});

const i32 = (...v) => Buffer.from(Int32Array.from(v).buffer);
const attr = (name, type, value) => Buffer.concat([Buffer.from(`${name}\0${type}\0`), i32(value.length), value]);
/** 照 Blender 的写法造一个不压缩的扫描线 EXR：chans 是 { 通道名: Float32Array }（各 w × h 个数）；multi 时写成多部件（一个部件） */
function exrBytes(w, h, chans, { multi = false } = {}) {
  const names = Object.keys(chans);
  const list = Buffer.concat([...names.map(n => Buffer.concat([Buffer.from(`${n}\0`), i32(2, 0, 1, 1)])), Buffer.from([0])]);
  const head = [i32(20000630, multi ? 0x1002 : 2), attr('channels', 'chlist', list), attr('compression', 'compression', Buffer.from([0])), attr('dataWindow', 'box2i', i32(0, 0, w - 1, h - 1)), Buffer.from(multi ? [0, 0] : [0])];
  const lines = Array.from({ length: h }, (_, y) => Buffer.concat([...(multi ? [i32(0)] : []), i32(y, 4 * w * names.length), ...names.map(n => Buffer.from(Float32Array.from(chans[n].subarray(y * w, (y + 1) * w)).buffer))]));
  return Buffer.concat([...head, Buffer.alloc(8 * h), ...lines]);
}

test('读 Blender 的 EXR：单部件与多部件都读得回原值；属性的大小是负数、部件号越界、文件被截断都报得出来，不挂死', () => {
  const R = Float32Array.from([1, 2, 3, 4, 5, 6]), G = Float32Array.from([7, 8, 9, 10, 11, 12]);
  for (const multi of [false, true]) {
    const e = readBlenderExr(exrBytes(3, 2, { 'V.Combined.G': G, 'V.Combined.R': R }, { multi }));
    assert.deepEqual([e.width, e.height, [...e.channels['V.Combined.R']], [...e.channels['V.Combined.G']]], [3, 2, [...R], [...G]]);
  }
  const good = exrBytes(3, 2, { R }, { multi: true });
  // 第一个属性 channels 的大小改成负数，正好让读的位置退回这个属性的开头
  const back = Buffer.from(good);
  back.writeInt32LE(-('channels\0chlist\0'.length + 4), 8 + 'channels\0chlist\0'.length);
  assert.throws(() => readBlenderExr(back), /Blender 的 EXR：属性 channels 的大小/);
  // 第一条扫描线的部件号改成 5
  const part = Buffer.from(good), first = good.length - 2 * (12 + 12);
  part.writeInt32LE(5, first);
  assert.throws(() => readBlenderExr(part), /Blender 的 EXR：扫描线块头不对/);
  assert.throws(() => readBlenderExr(good.subarray(0, good.length - 5)), /Blender 的 EXR：文件被截断/);
});

test('给现成的 EXR 对拍时记录里不写 Blender 版本：这份 EXR 是哪个 Blender 渲的没有核对过', { skip: process.platform === 'win32' && '假程序是带 #! 的脚本' }, t => {
  try { verifyOidnLibs(); } catch (e) { if (e.missing) return t.skip(`缺 OIDN 库：${e.message}`); throw e; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-oidn-exr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const [w, h] = [2, 2], plane = v => new Float32Array(w * h).fill(v), chans = {};
  for (const [layer, comps] of [['Combined', 'RGB'], ['Noisy Image', 'RGB'], ['Denoising Albedo', 'RGB'], ['Denoising Normal', 'XYZ']]) for (const c of comps) chans[`V.${layer}.${c}`] = plane(0.5);
  const exr = path.join(dir, 'ref.exr'), bin = path.join(dir, 'core-render');
  fs.writeFileSync(exr, exrBytes(w, h, chans));
  // 假的 core-render denoise：把颜色原样写出去
  fs.writeFileSync(bin, `#!${process.execPath}\nconst fs = require('node:fs'), a = process.argv.slice(2), get = k => a[a.indexOf(k) + 1];\nfs.copyFileSync(get('--color'), get('-o'));\nconsole.log(JSON.stringify({ denoise_ms: 0 }));\n`, { mode: 0o755 });
  const { record } = runParity({ exr, bin });
  assert.equal(record.pass, true);
  assert.equal(record.blender, null);
  assert.equal(record.sceneSha256, null);
});

/** 锁文件某一档在这个平台的一项：库目录里放同名的假文件，内容对不上、多一个报 env.lib-mismatch，少一个报 env.missing-tool */
function lockCase(t, build) {
  const lock = JSON.parse(fs.readFileSync(OIDN_LOCK, 'utf8'));
  const platform = `${process.platform}-${process.arch}`;
  const entry = (build === 'oidn' ? lock : lock[build]).platforms[platform];
  if (!entry) {
    // 没有这一项时照样核对：报 env.missing-tool，不去找库
    assert.throws(() => verifyOidnLibs({ BEIMING_OIDN_LIB: os.tmpdir() }, build), e => e.missing && e.code === 'env.missing-tool' && e.message.includes(platform));
    return t.skip(`锁文件的 ${build} 档没有 ${platform} 这一项（${build === 'oidn23' ? 'Blender 4.5 只在 linux-x64 上' : '这个平台没有登记'}），只核了报码`);
  }
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-oidn-lock-')), 'lib');
  fs.mkdirSync(dir);
  try {
    for (const f of Object.keys(entry.files)) fs.writeFileSync(path.join(dir, f), 'x');
    const err = (() => { try { verifyOidnLibs({ BEIMING_OIDN_LIB: dir }, build); } catch (e) { return e; } })();
    assert.ok(err?.missing && err.code === 'env.lib-mismatch');
    assert.match(err.message, /sha256 对不上/);
    const extra = process.platform === 'win32' ? 'OpenImageDenoise_device_extra.dll' : 'libOpenImageDenoise_device_extra.so';
    fs.writeFileSync(path.join(dir, extra), 'x');
    assert.throws(() => verifyOidnLibs({ BEIMING_OIDN_LIB: dir }, build), e => e.code === 'env.lib-mismatch' && new RegExp(`锁文件里没有 ${extra.replace(/\./g, '\\.')}`).test(e.message));
    fs.rmSync(path.join(dir, Object.keys(entry.files)[0]));
    assert.throws(() => verifyOidnLibs({ BEIMING_OIDN_LIB: dir }, build), e => e.missing && e.code === 'env.missing-tool' && new RegExp(`缺 ${Object.keys(entry.files)[0].replace(/\./g, '\\.')}`).test(e.message));
  } finally {
    fs.rmSync(path.dirname(dir), { recursive: true, force: true });
  }
}

test('OIDN 库的锁文件（OIDN 2.5 档）：内容对不上、多一个报 env.lib-mismatch，少一个报 env.missing-tool', t => lockCase(t, 'oidn'));

test('OIDN 库的锁文件（OIDN 2.3 档 oidn23）：同样的报码；没有的构建档直接拒绝', t => {
  assert.throws(() => verifyOidnLibs({}, 'oidn24'), /没有 oidn24 这个 OIDN 构建档/);
  lockCase(t, 'oidn23');
});

test('win32-x64 平台锁定与 blender.shared 校验：缺 DLL 报 env.missing-tool，哈希不符或多出报 env.lib-mismatch，9 文件匹配时通过', t => {
  const lock = JSON.parse(fs.readFileSync(OIDN_LOCK, 'utf8'));
  const entry = lock.platforms['win32-x64'];
  assert.ok(entry, 'oidn-lock.json 应含 win32-x64 项');
  assert.equal(entry.blender, '5.2.3');
  assert.equal(entry.oidn, '2.5.0');
  const names = Object.keys(entry.files);
  assert.equal(names.length, 9);
  assert.ok(names.includes('OpenImageDenoise_device_hip.dll'));
  for (const [f, h] of Object.entries(entry.files)) {
    assert.match(h, /^[0-9a-f]{64}$/, `${f} 的 sha256 格式不对`);
  }

  const winFilter = oidnFileFilter('win32');
  const posixFilter = oidnFileFilter('linux');
  assert.ok(names.every(winFilter));
  assert.equal(winFilter('TBB12.DLL'), true);
  assert.equal(winFilter('python311.dll'), false);
  assert.equal(winFilter('libOpenImageDenoise.so'), false);
  assert.equal(posixFilter('libOpenImageDenoise.so'), true);
  assert.equal(posixFilter('OpenImageDenoise.dll'), false);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-oidn-win32-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const blenderExe = path.join(root, 'blender.exe');
  const sharedDir = path.join(root, 'blender.shared');
  fs.writeFileSync(blenderExe, 'fake-blender');
  fs.mkdirSync(sharedDir);

  assert.equal(findBlender({ PATH: root }, 'win32'), blenderExe);
  assert.equal(findBlender({ Path: root }, 'win32'), blenderExe);
  assert.equal(findBlender({ BEIMING_BLENDER: blenderExe }, 'win32'), blenderExe);
  assert.equal(blenderLibDir({ BEIMING_BLENDER: blenderExe }, 'win32'), fs.realpathSync(sharedDir));

  // 无关 DLL 不参与校验，先写入 9 个模拟文件
  fs.writeFileSync(path.join(sharedDir, 'python311.dll'), 'unrelated');
  const mockHashes = {};
  for (const f of names) {
    const payload = Buffer.from(`mock:${f}`);
    fs.writeFileSync(path.join(sharedDir, f), payload);
    mockHashes[f] = createHash('sha256').update(payload).digest('hex');
  }

  // 对照真实 oidn-lock.json：9 文件内容不符 → env.lib-mismatch
  assert.throws(
    () => verifyOidnLibs({ BEIMING_BLENDER: blenderExe }, 'oidn', { platform: 'win32-x64' }),
    e => e.missing && e.code === 'env.lib-mismatch' && /sha256 对不上/.test(e.message) && !e.message.includes('python311.dll'),
  );

  // 对照模拟锁文件：9 个 blender.shared 文件完全匹配 → 通过
  const mockLockFile = path.join(root, 'oidn-lock-mock.json');
  const mockLock = structuredClone(lock);
  mockLock.platforms['win32-x64'].files = mockHashes;
  fs.writeFileSync(mockLockFile, JSON.stringify(mockLock));

  const ok = verifyOidnLibs({ BEIMING_BLENDER: blenderExe }, 'oidn', { platform: 'win32-x64', lockFile: mockLockFile });
  assert.equal(ok.dir, fs.realpathSync(sharedDir));
  assert.equal(ok.platform, 'win32-x64');
  assert.equal(ok.build, 'oidn');
  assert.equal(ok.entry.blender, '5.2.3');

  // 多出未锁 DLL → env.lib-mismatch
  const extraDll = path.join(sharedDir, 'OpenImageDenoise_device_extra.dll');
  fs.writeFileSync(extraDll, 'extra');
  assert.throws(
    () => verifyOidnLibs({ BEIMING_BLENDER: blenderExe }, 'oidn', { platform: 'win32-x64', lockFile: mockLockFile }),
    e => e.missing && e.code === 'env.lib-mismatch' && /锁文件里没有 OpenImageDenoise_device_extra\.dll/.test(e.message),
  );
  fs.rmSync(extraDll);

  // 单文件哈希不符 → env.lib-mismatch
  const hipDll = path.join(sharedDir, 'OpenImageDenoise_device_hip.dll');
  fs.writeFileSync(hipDll, 'tampered');
  assert.throws(
    () => verifyOidnLibs({ BEIMING_BLENDER: blenderExe }, 'oidn', { platform: 'win32-x64', lockFile: mockLockFile }),
    e => e.missing && e.code === 'env.lib-mismatch' && /OpenImageDenoise_device_hip\.dll 的 sha256 对不上/.test(e.message),
  );

  // 缺失 DLL → env.missing-tool
  fs.rmSync(hipDll);
  assert.throws(
    () => verifyOidnLibs({ BEIMING_BLENDER: blenderExe }, 'oidn', { platform: 'win32-x64', lockFile: mockLockFile }),
    e => e.missing && e.code === 'env.missing-tool' && /缺 OpenImageDenoise_device_hip\.dll/.test(e.message),
  );
});

test('oidn-parity 参数解析接受 --device hip 并拒绝非法设备', () => {
  assert.ok(DEVICES.includes('hip'));
  assert.throws(() => runParity({ device: 'rocm' }), e => e.exit === 2 && /--device cpu\|cuda\|hip\|metal/.test(e.message));
  assert.throws(() => parityMain(['--device', 'rocm']), e => e.exit === 2 && /--device cpu\|cuda\|hip\|metal/.test(e.message));
  assert.throws(() => parityMain(['--device', 'hip', '--spp', '0']), e => e.exit === 2 && /--spp 要正整数/.test(e.message));

  const prev = process.env.BEIMING_OIDN_LIB;
  process.env.BEIMING_OIDN_LIB = path.join(os.tmpdir(), `beiming-oidn-absent-${process.pid}`);
  try {
    assert.throws(() => parityMain(['--device', 'hip']), e => e.exit === 3 && e.code === 'env.missing-tool');
  } finally {
    if (prev === undefined) delete process.env.BEIMING_OIDN_LIB;
    else process.env.BEIMING_OIDN_LIB = prev;
  }
});

test('OIDN 2.3 档的清单与 Cargo 锁：照 path/Cargo.toml 改出来的清单只换 oidn 的版本与特性名，Cargo-oidn23.lock 只差 oidn 一个包', () => {
  const spec = OIDN_BUILDS.oidn23;
  let toml = fs.readFileSync(path.join(CORE, 'path', 'Cargo.toml'), 'utf8');
  for (const { file, from, to } of spec.manifest) {
    assert.equal(file, 'path/Cargo.toml');
    assert.equal(toml.split(from).length, 2, `Cargo.toml 里「${from}」要恰好一次`);
    toml = toml.replace(from, to);
  }
  assert.match(toml, /^oidn = \{ version = "=2\.3\.3", optional = true \}$/m);
  assert.match(toml, /^oidn23 = \["dep:oidn"\]$/m);
  assert.doesNotMatch(toml, /^oidn = \[/m);
  const blocks = file => fs.readFileSync(path.join(CORE, file), 'utf8').split('\n[[package]]\n');
  const oidnOf = bs => bs.find(b => b.startsWith('name = "oidn"\n'));
  const [main, alt] = [blocks('path/Cargo.lock'), blocks(spec.lock)];
  assert.match(oidnOf(alt), /^version = "2\.3\.3"$/m);
  assert.match(oidnOf(main), /^version = "2\.5\.1"$/m);
  assert.deepEqual(alt.filter(b => b !== oidnOf(alt)), main.filter(b => b !== oidnOf(main)), 'path/Cargo.lock 改过之后，Cargo-oidn23.lock 要照它重新生成（见 path/README.md）');
});
