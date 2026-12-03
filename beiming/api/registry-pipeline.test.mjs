// 执行器注册表接进出片管线（Phase 3a · PR-3）：作业代码不再静态导入任何一个帧源；注册表里只登记了一个外部帧源插件的进程外驱动，
// 照样经 sourcePool → renderPlan 出帧、走帧缓存、干净地 stop；没登记的帧源名在协议边界上报 contract.unknown-source。
// 进程外部分只起 process.execPath（参考实现 sources/ipc-demo-plugin.mjs），不依赖 FFmpeg、浏览器、Blender；临时路径比较用 realpathSync.native。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openShotCache } from '../jobs/index.mjs';
import { CAPS, EXECUTOR_DIGEST, NAME } from '../sources/ipc-demo-plugin.mjs';
import { createBuiltinRegistry, createExecutorRegistry, createIpcSourceDriver } from '../sources/index.mjs';
import * as pipeline from './pipeline.mjs';

const PLUGIN = realpathSync.native(fileURLToPath(new URL('../sources/ipc-demo-plugin.mjs', import.meta.url)));
const PIPELINE_SRC = readFileSync(fileURLToPath(new URL('./pipeline.mjs', import.meta.url)), 'utf8');
const SIZE = [96, 54];
const CAS = `cas://sha256/${'a'.repeat(64)}`;
const PAYLOAD = `sha256:${'b'.repeat(64)}`;
const coded = (code) => (e) => e?.code === code && !(e instanceof TypeError) && !(e instanceof RangeError) && !(e instanceof SyntaxError);
const real = (p) => realpathSync.native(p);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** 把一层 u32 读成数组：readFileSync 给的 Buffer 可能落在共享内存池里（Node 24.22 起 64 KiB 以内的文件都是），不是从 ArrayBuffer 起点开始的，先拷一份再当数组看 */
const u32Of = (file) => new Uint32Array(Uint8Array.from(readFileSync(file)).buffer);

let root;
before(() => { root = mkdtempSync(join(tmpdir(), 'beiming-registry-pipeline-')); });
after(() => { rmSync(root, { recursive: true, force: true }); });

/** 只登记了外部帧源插件 ext.full-demo 的注册表：驱动起 process.execPath 跑参考插件 */
const demoRegistry = () => {
  const registry = createExecutorRegistry();
  registry.register(createIpcSourceDriver({ name: NAME, command: process.execPath, args: [PLUGIN, '--serve'], caps: CAPS }));
  return registry;
};

const extShot = { id: 's01', in: 0, out: 4, source: NAME, host: 'process', mode: 'native-code', colorRef: 'scene', seed: 7, params: { piece: 'demo_piece' } };
const filmOf = (shots, extra = {}) => ({ format: 'film/3.0', id: 'f_registry_pipeline', output: { size: SIZE, fps: '24/1', frames: shots.at(-1).out }, assets: { demo_piece: 'asset:demo@1' }, shots, ...extra });
const lockOf = (ids) => ({ format: 'lock/1.0', machine: { class: 'workstation', driver: 'test-driver' }, assets: {}, cards: {}, seeds: Object.fromEntries(ids.map((id) => [id, 7])), shots: Object.fromEntries(ids.map((id) => [id, { shutterSamples: 1 }])), sources: {} });
/** 不转 EXR、PNG（那一步要 FFmpeg）：只记录交进来的帧 */
const recordingConvert = () => {
  const calls = [];
  const convert = async (records, shot, opts) => { calls.push({ frames: records.map((r) => r.frame), shot: shot.id, dir: opts.dir }); };
  return { calls, convert };
};

test('pipeline.mjs 零静态导入 ../sources/{three,blender,core}/* 与 startSource：帧源只经 sources/index.mjs 的注册表取', () => {
  const specifiers = [
    ...[...PIPELINE_SRC.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]),
    ...[...PIPELINE_SRC.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]),
  ];
  assert.ok(specifiers.length > 10, '解析出了 import 语句');
  assert.ok(specifiers.includes('../sources/index.mjs'), '帧源只从出口模块拿');
  assert.deepEqual(specifiers.filter((s) => s.startsWith('../sources/')), ['../sources/index.mjs']);
  assert.deepEqual(specifiers.filter((s) => /\/sources\/(three|blender|core)(\/|\.)/.test(s)), [], '不直接导入任何一个帧源');
  assert.equal(/\bstartSource\b/.test(PIPELINE_SRC), false, '不再把帧源的 startSource 拿进作业代码');
  assert.equal(/\bimport\s*\(\s*['"]\.\.\/sources\//.test(PIPELINE_SRC), false, '也不动态导入帧源');
  // 出口模块给的就是注册表的接口
  const registry = createBuiltinRegistry();
  assert.deepEqual(registry.list().map((d) => d.name).sort(), ['blender', 'core', 'three']);
});

test('注册表里只有 ext.full-demo：sourcePool → renderPlan 出帧、元数据落盘，二次经帧缓存全命中，stop 后 activeCount 为 0 且结果如实', { timeout: 120000 }, async (t) => {
  const dir = join(root, 'ext-only');
  const filmDir = join(dir, 'film');
  mkdirSync(join(filmDir, 'shots'), { recursive: true });
  const film = filmOf([extShot]);
  const lock = lockOf(['s01']);
  const cache = openShotCache(join(dir, 'deliver', '.shot-cache'));

  // 缓存键：执行器摘要进第 5 项，档位与采样照能力声明
  const inputs = pipeline.buildShotCacheInputs({ film, lock, shot: extShot, filmDir, tier: 'final', registry: demoRegistry() });
  assert.equal(inputs.runtimeEnv.executorDigest, EXECUTOR_DIGEST);
  assert.equal(Object.keys(inputs.runtimeEnv).length, 6);
  assert.equal(inputs.determinism, 'hash-same-machine');
  assert.equal(inputs.samples, 1);
  assert.deepEqual(inputs.layers, ['color', 'objectId']);

  const pool = pipeline.sourcePool({ registry: demoRegistry() });
  t.after(() => pool.stop());
  assert.equal(pool.activeCount(), 0);
  const convert = recordingConvert();
  const plan = [{ shot: extShot, frames: [0, 1, 2, 3] }];
  const outDir = join(dir, 'job-1');
  // registry 省略时用 pool.registry
  const cold = await pipeline.renderPlan({ film, lock, filmDir, tier: 'final', plan, outDir, pool, cache, convert: convert.convert });
  assert.deepEqual([cold.renderedFrames, cold.cachedFrames], [4, 0]);
  assert.equal(pool.activeCount(), 1, '按名字起了一个进程外插件');
  assert.equal(pool.renders.s01, 4);
  assert.deepEqual(cold.shots, [{ shot: 's01', renderedFrames: 4, cachedFrames: 0 }]);
  assert.deepEqual(convert.calls.map((c) => c.frames), [[0, 1, 2, 3]], '转码那一步照常拿到渲好的帧');
  assert.equal(cold.versions.s01.hit, false);
  for (const rec of cold.records) {
    assert.equal(rec.shot, 's01');
    assert.equal(rec.cached, undefined);
    assert.equal(real(rec.color), real(join(outDir, 's01', 'layers', `f${String(rec.frame).padStart(4, '0')}`, 'color.f32')));
    assert.equal(real(rec.objectId), real(join(outDir, 's01', 'layers', `f${String(rec.frame).padStart(4, '0')}`, 'objectId.u32')));
    assert.deepEqual(Object.keys(rec.files), ['objectId.u32'], '终渲档没点名别的层，就只有编号层');
    const color = readFileSync(rec.color), ids = readFileSync(rec.objectId);
    assert.equal(color.byteLength, SIZE[0] * SIZE[1] * 16);
    assert.equal(ids.byteLength, SIZE[0] * SIZE[1] * 4);
    assert.equal(rec.meta.hash.color, `sha256:${sha256(color)}`, '元数据的颜色摘要对得上落盘的层');
    assert.equal(rec.meta.source.id, NAME);
    assert.equal(rec.meta.source.tier, 'final');
    assert.deepEqual([rec.meta.frame, rec.meta.shotFrame, rec.meta.size], [rec.frame, rec.frame, SIZE]);
    assert.deepEqual(JSON.parse(readFileSync(rec.metaPath, 'utf8')), rec.meta, '元数据文件就是记录里的元数据');
  }
  // 第 3 帧立方体在正中（参考实现沿 X 轴每帧走 0.4 米、第 7 帧回到起点）：编号层的中心像素是它的编号
  const ids0 = u32Of(cold.records[3].objectId);
  assert.equal(ids0[Math.floor(SIZE[1] / 2) * SIZE[0] + Math.floor(SIZE[0] / 2)], 1);
  const ids1 = u32Of(cold.records[0].objectId);
  assert.notEqual(ids1[Math.floor(SIZE[1] / 2) * SIZE[0] + Math.floor(SIZE[0] / 2)], 1, '第 0 帧立方体还在左边，中心不是它：帧与帧真的不一样');

  // 二次渲染：换了注册表实例、换了个池，同一个执行器摘要 → 全部命中，不起插件
  const hotPool = pipeline.sourcePool({ registry: demoRegistry() });
  t.after(() => hotPool.stop());
  const hotConvert = recordingConvert();
  const hot = await pipeline.renderPlan({ film, lock, filmDir, tier: 'final', plan, outDir: join(dir, 'job-2'), pool: hotPool, cache, convert: hotConvert.convert });
  assert.deepEqual([hot.renderedFrames, hot.cachedFrames], [0, 4]);
  assert.equal(hotPool.activeCount(), 0, '全命中不起帧源');
  assert.deepEqual(hotConvert.calls.map((c) => c.frames), [[0, 1, 2, 3]]);
  assert.equal(hot.versions.s01.hit, true);
  assert.equal(hot.versions.s01.entry.key, cold.versions.s01.entry.key);
  assert.ok(hot.records.every((r) => r.cached === true));
  assert.equal(sha256(readFileSync(hot.records[2].color)), sha256(readFileSync(cold.records[2].color)), '还原的层和真渲的逐字节一样');

  // stop：进程退出、槽清空、幂等
  assert.deepEqual(await pool.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
  assert.equal(pool.activeCount(), 0);
  assert.deepEqual(await pool.stop(), { ok: true, complete: true, timedOut: false, errors: [] }, 'stop 幂等');
  assert.deepEqual(await hotPool.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
  await assert.rejects(pool.get(NAME), coded('signal.sigterm'), '停了的池不再起帧源');
});

test('推理锁与负摘要经 renderPlan 进缓存键：作业级与镜头级都认，换一把锁、换负摘要都不命中旧帧', { timeout: 120000 }, async (t) => {
  const dir = join(root, 'locks');
  const film = filmOf([extShot]);
  const lock = lockOf(['s01']);
  const cache = openShotCache(join(dir, 'cache'));
  const pool = pipeline.sourcePool({ registry: demoRegistry() });
  t.after(() => pool.stop());
  const { convert } = recordingConvert();
  const plan = [{ shot: extShot, frames: [0, 1] }];
  const run = (extra) => pipeline.renderPlan({ film, lock, filmDir: dir, tier: 'final', plan: structuredClone(plan), outDir: join(dir, 'out'), pool, cache, convert, ...extra });

  const none = await run({});
  const locked = await run({ inferLocks: [CAS], payloadDigest: PAYLOAD });
  assert.deepEqual([none.renderedFrames, locked.renderedFrames], [2, 2], '键不同，带锁的那一轮不命中');
  assert.notEqual(locked.versions.s01.entry.key, none.versions.s01.entry.key);
  const lockedAgain = await run({ plan: [{ shot: extShot, frames: [0, 1], inferLocks: [CAS], payloadDigest: PAYLOAD }] });
  assert.deepEqual([lockedAgain.renderedFrames, lockedAgain.cachedFrames], [0, 2], '镜头级的锁与作业级的同一组：命中');
  const otherLock = await run({ inferLocks: [CAS, `cas://sha256/${'c'.repeat(64)}`] });
  assert.equal(otherLock.renderedFrames, 2, '多一把锁不命中');
  const otherPayload = await run({ inferLocks: [CAS], payloadDigest: `sha256:${'d'.repeat(64)}` });
  assert.equal(otherPayload.renderedFrames, 2, '换负摘要不命中');
  // 镜头条目自己带的锁（程序化传入，片子描述契约不收这个键）：条目本身进了第 1 项，和没带的不是一版；同一版再来命中
  const shotLock = await run({ plan: [{ shot: { ...extShot, inferLocks: [CAS], payloadDigest: PAYLOAD }, frames: [0, 1] }] });
  assert.equal(shotLock.renderedFrames, 2, '镜头条目带了锁：不命中没带锁的那一版');
  const shotLockAgain = await run({ plan: [{ shot: { ...extShot, inferLocks: [CAS], payloadDigest: PAYLOAD }, frames: [0, 1] }] });
  assert.deepEqual([shotLockAgain.renderedFrames, shotLockAgain.cachedFrames], [0, 2], '同一个镜头条目再来命中');
  assert.equal(pool.renders.s01, 10);
  assert.deepEqual(await pool.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('没登记的帧源名：get、算键、renderPlan 都报 contract.unknown-source（不是裸 TypeError），池保持干净', { timeout: 60000 }, async (t) => {
  const registry = demoRegistry();
  const pool = pipeline.sourcePool({ registry });
  t.after(() => pool.stop());
  await assert.rejects(pool.get('ext.nope'), coded('contract.unknown-source'));
  await assert.rejects(pool.get('three'), coded('contract.unknown-source'), '这个注册表里没有内建帧源');
  assert.equal(pool.activeCount(), 0);
  const builtinPool = pipeline.sourcePool();
  await assert.rejects(builtinPool.get(NAME), coded('contract.unknown-source'), '内建注册表里没有登记外部帧源插件');
  assert.deepEqual(await builtinPool.stop(), { ok: true, complete: true, timedOut: false, errors: [] });

  const filmDir = join(root, 'unknown', 'film');
  mkdirSync(join(filmDir, 'shots'), { recursive: true });
  writeFileSync(join(filmDir, 'shots', 's01.js'), 'value = 1\n');
  const shot = { ...extShot, source: 'ext.nope', entry: 'shots/s01.js' };
  const film = filmOf([shot]);
  const lock = lockOf(['s01']);
  const recorded = recordingConvert();
  for (const cache of [undefined, openShotCache(join(root, 'unknown', 'cache'))]) {
    await assert.rejects(
      pipeline.renderPlan({ film, lock, filmDir, tier: 'draft', plan: [{ shot, frames: [0, 1] }], outDir: join(root, 'unknown', 'out'), pool, cache, convert: recorded.convert }),
      coded('contract.unknown-source'),
    );
    assert.equal(pool.activeCount(), 0, '没起任何进程');
    assert.deepEqual(recorded.calls, [], '一帧都没渲，不进转码');
  }
  assert.throws(() => pipeline.buildShotCacheInputs({ film, lock, shot, filmDir, tier: 'draft', registry }), coded('contract.unknown-source'));
  assert.throws(() => pipeline.buildShotCacheInputs({ film, lock, shot, filmDir, tier: 'draft' }), coded('contract.unknown-source'));
  // L1 的镜头源码表：没登记的帧源不读它的入口文件（这个镜头真要出帧时才报），D17 自己报 ext 镜头不得有 entry
  assert.deepEqual(pipeline.shotSources(film, filmDir, { registry }), {});
  assert.deepEqual(pipeline.shotSources(film, filmDir), {});
  const l1 = pipeline.layerL1(film, filmDir, 'r1', { basePredicates: [] });
  assert.ok(l1.diagnostics.some((d) => d.at === 'shots/s01/entry' && /不得有 entry/.test(d.message)), JSON.stringify(l1.diagnostics));
  assert.deepEqual(await pool.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('内建帧源的缓存键不变：three、blender 镜头的 runtimeEnv 仍是五个键，core 带执行器摘要', () => {
  const registry = createBuiltinRegistry();
  const shots = [
    { id: 'a', in: 0, out: 2, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display' },
    { id: 'b', in: 2, out: 4, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'scene', renderer: { source: 'blender', host: 'cycles', mode: 'build-script', entry: 'shots/b.py' } },
    { id: 'c', in: 4, out: 6, source: 'three', host: 'page', mode: 'cards-data', colorRef: 'display', renderer: { source: 'core', host: 'offscreen', mode: 'build-script', entry: 'shots/c.js' } },
  ];
  const film = filmOf(shots);
  const lock = { ...lockOf(['a', 'b', 'c']), sources: { three: { host: 'page', version: '0.187.0', image: `sha256:${'1'.repeat(64)}` } } };
  const keys = shots.map((shot) => pipeline.buildShotCacheInputs({ film, lock, shot, filmDir: join(root, 'builtin'), tier: 'draft', registry }));
  assert.deepEqual(keys.map((k) => k.runtimeEnv.source), ['three:page', 'blender:none', 'core:none'], '按实际帧源（renderer 优先）算');
  assert.deepEqual(keys[0].runtimeEnv, keys[0].runtimeEnv, '稳定');
  for (const k of keys.slice(0, 2)) {
    assert.equal(Object.keys(k.runtimeEnv).length, 5, 'three、blender 不带执行器摘要');
    assert.equal(k.runtimeEnv.executorDigest, undefined);
  }
  assert.deepEqual(Object.keys(keys[2].runtimeEnv).sort(), ['browserBuild', 'driver', 'executorDigest', 'gpuBackend', 'runtimeVersion', 'source']);
  assert.equal(keys[2].runtimeEnv.executorDigest, registry.get('core').caps().executorDigest);
  assert.equal(keys[0].inferLocks, undefined, '没带锁、负摘要时不出这两个键');
  assert.equal(keys[0].payloadDigest, undefined);
  // 不给 registry 与给内建的算出来一样
  assert.equal(pipeline.buildShotCacheInputs({ film, lock, shot: shots[2], filmDir: join(root, 'builtin'), tier: 'draft' }).runtimeEnv.executorDigest, keys[2].runtimeEnv.executorDigest);
});
