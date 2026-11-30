// 光追外部后端适配器（engine/native/rt.mjs）：用替身可执行文件核对版本 / 哈希 / 缺失的退出码；锁文件字段；
// 场景与命令行参数的纯函数输出；分层产物校验（临时目录里造小文件）。不要显卡、不要真渲染器。
// 替身就是当前的 node：它认 --version、三个平台都是能直接启动的真可执行文件。不用脚本冒充，
// 因为 Windows 上 Node 不允许不经 shell 直接启动 .cmd / .bat（spawnSync 报 EINVAL，CI 的 windows-paths 上实测）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildScene, cacheDir, ensurePrivateDir, loadLock, readLayers, renderArgs, resolveRt } from '../../engine/native/rt.mjs';
import { platformKey } from '../../engine/native/runtime.mjs';
import { EXIT } from '../../engine/native/cli.mjs';

const ENTRY = fileURLToPath(new URL('../../engine/native/rt.mjs', import.meta.url));

// 替身渲染器：exe = 当前的 node，--version 报的版本是 NODE_VERSION（如 24.11.0）
const STAND_IN = process.execPath, NODE_VERSION = process.versions.node;
let standInSha = null;
const shaOfStandIn = () => (standInSha ??= createHash('sha256').update(readFileSync(realpathSync(STAND_IN))).digest('hex'));
const envWith = extra => ({ ...process.env, BNE_ALLOW_VERSION: undefined, ...extra });
const lockWith = (binarySha256, version = '0.5.1') => ({ version, platforms: { [platformKey()]: { binarySha256 } } });
const cleanup = d => rmSync(d, { recursive: true, force: true });

test('锁文件：字段齐全，三个平台归档哈希都在，许可与边界已写', async () => {
  const lock = await loadLock();
  for (const k of ['$note', 'upstream', 'version', 'tag', 'sourceCommit', 'license', 'licenseUrl', 'releaseUrl', 'downloadBase', 'usageBoundary', 'platforms']) assert.ok(lock[k], k);
  assert.equal(lock.version, '0.5.1');
  assert.equal(lock.license, 'LicenseRef-vork-Preview');
  assert.match(lock.usageBoundary, /内部制作层/);
  for (const k of ['macos-arm64', 'windows-x64', 'linux-x64']) {
    const e = lock.platforms[k];
    assert.match(e.sha256, /^[0-9a-f]{64}$/, k);
    assert.ok(e.archive && e.binary && 'binarySha256' in e && e.verified, k);
    if (k === 'windows-x64') assert.match(e.binarySha256, /^[0-9a-f]{64}$/, 'windows-x64 的可执行文件哈希已在工作站上核对并锁定');
    else assert.equal(e.binarySha256, null, `${k} 的可执行文件哈希尚未计算，锁里应为 null`);
  }
  assert.equal(lock.platforms['windows-x64'].binary, 'vork.exe');
});

test('没设 BNE_RT_BIN / 文件缺失 → exit 3', async () => {
  await assert.rejects(resolveRt({ env: {}, lock: lockWith(null) }), e => e.exitCode === EXIT.ENV && e.code === 'env.no-rt');
  await assert.rejects(resolveRt({ env: { BNE_RT_BIN: join(tmpdir(), 'no-such-rt') }, lock: lockWith(null) }), e => e.exitCode === EXIT.ENV && e.code === 'env.bad-rt');
});

test('版本对得上：哈希 null 记 unlocked，哈希一致记 true，哈希不符 → exit 3', async () => {
  const env = envWith({ BNE_RT_BIN: STAND_IN });
  const r = await resolveRt({ env, lock: lockWith(null, NODE_VERSION) });
  assert.equal(r.version, NODE_VERSION);
  assert.equal(r.verified, 'unlocked');
  assert.equal((await resolveRt({ env, lock: lockWith(shaOfStandIn(), NODE_VERSION) })).verified, true);
  await assert.rejects(resolveRt({ env, lock: lockWith('0'.repeat(64), NODE_VERSION) }), e => e.exitCode === EXIT.ENV && e.code === 'env.rt-hash');
});

test('版本对不上 → exit 3；BNE_ALLOW_VERSION 显式放行记 allowed', async () => {
  // 锁要 0.5.1，替身报的是 node 的版本
  await assert.rejects(resolveRt({ env: envWith({ BNE_RT_BIN: STAND_IN }), lock: lockWith(null) }), e => e.exitCode === EXIT.ENV && e.code === 'env.rt-version' && /0\.5\.1/.test(e.message));
  assert.equal((await resolveRt({ env: envWith({ BNE_RT_BIN: STAND_IN, BNE_ALLOW_VERSION: NODE_VERSION }), lock: lockWith(null) })).verified, 'allowed');
});

test('命令行：status 没设 BNE_RT_BIN → exit 3，一行原因加一行下一步', () => {
  const env = { ...process.env };
  delete env.BNE_RT_BIN;
  const r = spawnSync(process.execPath, [ENTRY, 'status'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(r.status, EXIT.ENV);
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 2, r.stderr);
  assert.match(lines[0], /^错误\[env\.no-rt\]/);
  assert.match(lines[1], /^提示：/);
});

test('buildScene：节点类型、相机、分辨率、曝光', () => {
  const s = buildScene({ model: 'kun.glb' });
  assert.equal(s.version, 2);
  assert.deepEqual(s.nodes.map(n => n.type), ['asset', 'light', 'light', 'camera']);
  assert.equal(s.nodes[0].file, 'kun.glb');
  assert.deepEqual(s.nodes.filter(n => n.type === 'light').map(n => n.shape), ['environment', 'sun']);
  assert.deepEqual(s.nodes[3].translation, [17, 5, 40]);
  assert.deepEqual(s.nodes[3].target, [0, 1.5, 0]);
  assert.deepEqual(s.render.resolution, [1920, 1040]);
  assert.equal(s.render.display.inputs.exposure, -1.7);
  const c = buildScene({ model: 'a.glb', camera: { translation: [1, 2, 3] }, resolution: [640, 360], exposure: 0 });
  assert.deepEqual(c.nodes[3].translation, [1, 2, 3]);
  assert.deepEqual(c.nodes[3].target, [0, 1.5, 0]);
  assert.deepEqual(c.render.resolution, [640, 360]);
  assert.throws(() => buildScene({}), e => e.exitCode === EXIT.USAGE);
});

test('renderArgs：--at 与 --frames 两种 argv 逐项相等', () => {
  assert.deepEqual(renderArgs({ scene: 's.json', out: 'o/', at: 0 }), ['render', 's.json', '--profile', 'std/final', '--at', '0', '--out', 'o/', '--channels', 'color,depth,object_index,view_normal', '--set', 'seed=42', '--diagnostics']);
  // 命令行没给 --seed / --size 时传进来的是 null：不能拼出 seed=null（2026-11-12 在工作站上真机跑出来的问题）
  assert.deepEqual(renderArgs({ scene: 's.json', out: 'o/', at: null, frames: null, seed: null, resolution: null, profile: null, channels: null }), renderArgs({ scene: 's.json', out: 'o/', at: 0 }));
  assert.deepEqual(renderArgs({ scene: 's.json', out: 'o/', frames: [0, 23], seed: 7, resolution: '1280x720' }),
    ['render', 's.json', '--profile', 'std/final', '--frame-start', '0', '--frame-end', '23', '--out', 'o/', '--channels', 'color,depth,object_index,view_normal', '--set', 'seed=7', '--set', 'resolution=1280x720', '--diagnostics']);
});

function layersDir({ skipDepth = false, frames = [{ index: 0, depth_unit_m: 0.015 }] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-layers-'));
  for (const f of ['000000.png', '000000.depth.png', '000000.object_index.png', '000000.view_normal.png']) if (!(skipDepth && f.includes('depth'))) writeFileSync(join(dir, f), 'x');
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ frames, object_ids: [{ pass_index: 1, gltf_node_name: 'body' }] }));
  return dir;
}

test('readLayers：齐全 → 路径与元数据；缺 depth → 报清缺哪个；meta 缺帧 → 报错', async () => {
  const ok = layersDir(), noDepth = layersDir({ skipDepth: true }), noFrame = layersDir({ frames: [{ index: 3, depth_unit_m: 0.015 }] });
  try {
    const r = await readLayers(ok, 0);
    assert.equal(r.depthUnit, 0.015);
    assert.equal(r.objectIds.length, 1);
    assert.equal(r.files.depth, join(ok, '000000.depth.png'));
    await assert.rejects(readLayers(noDepth, 0), e => e.exitCode === EXIT.CONTRACT && e.code === 'contract.layers-missing' && /000000\.depth\.png/.test(e.message) && !/object_index/.test(e.message));
    await assert.rejects(readLayers(noFrame, 0), e => e.exitCode === EXIT.CONTRACT && e.code === 'contract.meta-frame');
  } finally { [ok, noDepth, noFrame].forEach(cleanup); }
});

function makeFakeRt(dir) {
  const exe = join(dir, 'fake-rt.mjs');
  const script = `#!${process.execPath}
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('vork 9.9.9-test'); process.exit(0); }
const get = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const out = get('--out');
const s = get('--frame-start'), e = get('--frame-end');
const first = s !== null ? Number(s) : 0, last = e !== null ? Number(e) : 0;
if (process.env.FAKE_RT_LOG) writeFileSync(process.env.FAKE_RT_LOG, JSON.stringify({ args, cache: process.env.VORK_CACHE_DIR }));
const frames = [];
for (let f = first; f <= last; f++) {
  const stem = String(f).padStart(6, '0');
  for (const suf of ['.png', '.depth.png', '.object_index.png', '.view_normal.png']) writeFileSync(join(out, stem + suf), 'x');
  frames.push({ index: f, depth_unit_m: 0.01 });
}
writeFileSync(join(out, 'meta.json'), JSON.stringify({ frames, object_ids: [{ pass_index: 1, gltf_node_name: 'body' }] }));
`;
  writeFileSync(exe, script);
  chmodSync(exe, 0o755);
  const scene = join(dir, 'scene.json');
  writeFileSync(scene, JSON.stringify(buildScene({ model: 'a.glb' })));
  return { exe, scene };
}

test('命令行：render 单独传 --frames 时正常整段渲染，同时传 --at 与 --frames 仍退 2', { skip: process.platform === 'win32' && '假渲染器为可执行脚本' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-frames-'));
  try {
    const { exe, scene } = makeFakeRt(dir);
    const out = join(dir, 'out'), rec = join(dir, 'rec.json'), cache = join(dir, 'cache');
    const env = envWith({ BNE_RT_BIN: exe, BNE_ALLOW_VERSION: '9.9.9-test', VORK_CACHE_DIR: cache, FAKE_RT_LOG: rec });
    const r = spawnSync(process.execPath, [ENTRY, 'render', scene, '--out', out, '--frames', '0:1', '--json'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    const payload = JSON.parse(r.stdout);
    assert.deepEqual(payload.data.frames, [0, 1]);
    const logged = JSON.parse(readFileSync(rec, 'utf8'));
    assert.ok(logged.args.includes('--frame-start') && logged.args.includes('--frame-end'));

    const both = spawnSync(process.execPath, [ENTRY, 'render', scene, '--out', out, '--at', '0', '--frames', '0:1', '--json'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(both.status, EXIT.USAGE, both.stderr);
    assert.equal(JSON.parse(both.stdout).error.code, 'usage.at-frames');
  } finally { cleanup(dir); }
});

test('命令行：render --timeout 0 与负数按用法错误退 2，不静默取消超时', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-timeout-'));
  try {
    const scene = join(dir, 'scene.json');
    writeFileSync(scene, JSON.stringify(buildScene({ model: 'a.glb' })));
    const env = { ...process.env };
    delete env.BNE_RT_BIN;
    for (const val of ['0', '-5']) {
      const r = spawnSync(process.execPath, [ENTRY, 'render', scene, '--out', join(dir, 'out'), '--at', '0', '--timeout', val, '--json'], { encoding: 'utf8', env, timeout: 30000 });
      assert.equal(r.status, EXIT.USAGE, `--timeout ${val} 应退 2，实际 ${r.status}：${r.stderr}`);
      assert.equal(JSON.parse(r.stdout).error.code, 'usage.bad-value');
    }
  } finally { cleanup(dir); }
});

test('命令行：非 Windows 下默认缓存路径含非 ASCII 字符时回退到按用户隔离的临时目录且不越出夹具', { skip: process.platform === 'win32' && '仅测非 Windows 路径回退' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-cache-'));
  try {
    const { exe, scene } = makeFakeRt(dir);
    const out = join(dir, 'out'), rec = join(dir, 'rec.json');
    const tmpRoot = join(dir, 'tmp');
    mkdirSync(tmpRoot);
    const env = envWith({
      BNE_RT_BIN: exe,
      BNE_ALLOW_VERSION: '9.9.9-test',
      XDG_CACHE_HOME: join(dir, '中文缓存'),
      TMPDIR: tmpRoot,
      TMP: tmpRoot,
      TEMP: tmpRoot,
      FAKE_RT_LOG: rec,
    });
    delete env.VORK_CACHE_DIR;
    const r = spawnSync(process.execPath, [ENTRY, 'render', scene, '--out', out, '--at', '0', '--json'], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    const logged = JSON.parse(readFileSync(rec, 'utf8'));
    assert.notEqual(logged.cache, '/bne-rt-cache');
    assert.ok(logged.cache.startsWith(tmpdir()), `缓存应回退到系统临时目录，实际 ${logged.cache}`);
    assert.ok(logged.cache.startsWith(tmpRoot + sep), `测试回退缓存应留在夹具临时根内，实际 ${logged.cache}`);
    assert.notEqual(basename(logged.cache), 'bne-rt-cache', `回退缓存目录应按用户隔离，不应共用固定名：${logged.cache}`);
    assert.ok(basename(logged.cache).includes(String(process.getuid())), `非 Windows 回退缓存目录名应包含当前用户标识，实际 ${logged.cache}`);
    assert.ok(!/[^ -~]/.test(logged.cache), `回退缓存路径应为 ASCII，实际 ${logged.cache}`);
  } finally { cleanup(dir); }
});

test('cacheDir：非 ASCII 缓存路径回退目录在 POSIX 与 Windows 上均按用户隔离且保持纯 ASCII', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-cache-iso-'));
  try {
    const tmpRoot = join(dir, 'tmp');
    mkdirSync(tmpRoot);
    const posixA = cacheDir({ XDG_CACHE_HOME: join(dir, '中文缓存'), TMPDIR: tmpRoot }, { platform: 'linux', uid: 1000 });
    const posixB = cacheDir({ XDG_CACHE_HOME: join(dir, '中文缓存'), TMPDIR: tmpRoot }, { platform: 'linux', uid: 1001 });
    assert.notEqual(posixA, posixB);
    assert.ok(posixA.startsWith(tmpRoot + sep) && posixB.startsWith(tmpRoot + sep));
    assert.ok(!/[^ -~]/.test(posixA) && !/[^ -~]/.test(posixB));

    // TMPDIR 本身含非 ASCII 时回退到 /tmp，仍按用户隔离
    const nonAsciiTmp = cacheDir({ XDG_CACHE_HOME: join(dir, '中文缓存'), TMPDIR: join(dir, '中文临时') }, { platform: 'linux', uid: 2002 });
    assert.equal(nonAsciiTmp, join('/tmp', 'bne-rt-cache-u2002'));

    // Windows 上不同中文用户名回退目录互相隔离且不含非 ASCII
    const winA = cacheDir({ LOCALAPPDATA: join(dir, '用户甲', 'Local') }, { platform: 'win32', uid: null, username: '用户甲', cwd: dir });
    const winB = cacheDir({ LOCALAPPDATA: join(dir, '用户乙', 'Local') }, { platform: 'win32', uid: null, username: '用户乙', cwd: dir });
    assert.notEqual(winA, winB);
    assert.notEqual(basename(winA), 'bne-rt-cache');
    assert.ok(!/[^ -~]/.test(winA) && !/[^ -~]/.test(winB));
  } finally { cleanup(dir); }
});

test('默认缓存目录：新建的只有自己能进；别人可写的、符号链接的一律拒用（exit 3）', { skip: process.platform === 'win32' }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rt-cache-own-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fresh = join(root, 'fresh');
  assert.equal(await ensurePrivateDir(fresh), fresh);
  assert.equal(statSync(fresh).mode & 0o777, 0o700);
  const open = join(root, 'open');
  mkdirSync(open);
  chmodSync(open, 0o777);
  await assert.rejects(ensurePrivateDir(open), (e) => e.exitCode === EXIT.ENV && /别的用户可写/.test(e.message));
  const link = join(root, 'link');
  symlinkSync(fresh, link);
  await assert.rejects(ensurePrivateDir(link), (e) => e.exitCode === EXIT.ENV && /不是目录/.test(e.message));
});
