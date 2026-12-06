// A16 单测（frame-cache/0.3）：执行器摘要进第 5 项、推理锁与负摘要进第 1 项，旧格式（0.2）的镜头版本只清不命中
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as jobs from './index.mjs';
import { FORMAT, LEGACY_FORMATS, canonicalJson, computeFrameCacheKey, openShotCache, renderShotsWithCache } from './cache.mjs';

const ENV = { source: 'core', runtimeVersion: '0.1.0', browserBuild: 'none', gpuBackend: 'wgpu', driver: 'none' };
const sha256 = value => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const cas = n => `cas://sha256/${n.repeat(64)}`;

function makeBaseSpec(overrides = {}) {
  return {
    shot: { id: 's01', in: 0, out: 4, source: 'core', mode: 'native-code', seed: 101, params: { gain: 1.0 } },
    loadedFiles: [{ path: 'shots/s01.js', sha256: 'a'.repeat(64) }],
    tracksHash: 'sha256:' + 'b'.repeat(64),
    cards: [{ id: 'camera.spline', version: '1.0.0', sha256: 'c'.repeat(64) }],
    runtimeEnv: { ...ENV },
    renderSpec: { tier: 'final', samples: 1, size: [8, 8], frame: 0, subs: [0] },
    ...overrides,
  };
}

const keyOf = (overrides) => computeFrameCacheKey(makeBaseSpec(overrides));
const rejected = (fn, pattern) => assert.throws(fn, error => error instanceof TypeError && pattern.test(error.message));

test('v3-1 格式号 frame-cache/0.3，旧格式只列 0.2；不带新项的调用方和以前一样算', () => {
  assert.equal(FORMAT, 'frame-cache/0.3');
  assert.deepEqual([...LEGACY_FORMATS], ['frame-cache/0.2']);
  const base = keyOf();
  assert.equal(base.key, keyOf().key, '键稳定');
  assert.deepEqual(Object.keys(base.components), ['shot', 'loadedFiles', 'tracks', 'cards', 'runtimeEnv', 'renderSpec']);
  assert.equal(base.components.runtimeEnv, sha256(canonicalJson(ENV)), '第 5 项还是五个必填键的摘要');
  assert.equal(base.components.shot, sha256(canonicalJson({ entry: { id: 's01', source: 'core', mode: 'native-code', seed: 101, params: { gain: 1.0 } }, frames: 4, events: null, film: null })), '第 1 项不带推理锁、负摘要时和以前一样算');
  // 空的推理锁列表、undefined 的执行器摘要都当没带
  assert.equal(keyOf({ inferLocks: [] }).key, base.key);
  assert.equal(keyOf({ runtimeEnv: { ...ENV, executorDigest: undefined } }).key, base.key);
});

test('v3-2 执行器摘要：带不带、换一个都改第 5 项、键与镜头版本键；同一个值键不变', () => {
  const base = keyOf();
  const digestA = sha256('a'.repeat(64));
  const withA = keyOf({ runtimeEnv: { ...ENV, executorDigest: digestA } });
  assert.notEqual(withA.key, base.key, '有 / 无切换失效');
  assert.notEqual(withA.shotKey, base.shotKey, '镜头版本键也变：prune 按版取舍时不会把两个执行器的帧当一版');
  assert.notEqual(withA.components.runtimeEnv, base.components.runtimeEnv);
  assert.equal(withA.components.shot, base.components.shot, '只动第 5 项');
  assert.equal(withA.key, keyOf({ runtimeEnv: { ...ENV, executorDigest: digestA } }).key, '同一个摘要键不变');
  const withB = keyOf({ runtimeEnv: { ...ENV, executorDigest: sha256('b'.repeat(64)) } });
  assert.notEqual(withB.key, withA.key, '换执行器失效');
  assert.notEqual(withB.shotKey, withA.shotKey);
  // 第 5 项的必填键一个不能少，不认识的键照样拒收，摘要不成形拒收
  for (const bad of [
    { ...ENV, executorDigest: 'a'.repeat(64) }, { ...ENV, executorDigest: `sha256:${'A'.repeat(64)}` },
    { ...ENV, executorDigest: `sha1:${'a'.repeat(64)}` }, { ...ENV, executorDigest: 7 }, { ...ENV, executorDigest: '' },
    { ...ENV, executorDigest: digestA, extra: 'x' }, { ...ENV, executorDigest: digestA, driver: '' },
  ]) {
    rejected(() => keyOf({ runtimeEnv: bad }), /第 5 项 runtimeEnv/);
  }
  const { driver: _dropped, ...noDigest } = ENV;
  rejected(() => keyOf({ runtimeEnv: noDigest }), /第 5 项 runtimeEnv/);
});

test('v3-3 推理锁：同一组换次序照样命中；多一把、少一把、换一把都失效；不成形、重复拒收', () => {
  const base = keyOf();
  const a = cas('1'), b = cas('2'), c = cas('3');
  const ab = keyOf({ inferLocks: [a, b] });
  assert.equal(ab.key, keyOf({ inferLocks: [b, a] }).key, '次序无关');
  assert.equal(ab.key, keyOf({ inferLocks: [a, b] }).key, '键稳定');
  assert.notEqual(ab.key, base.key, '从没有到有失效');
  assert.notEqual(keyOf({ inferLocks: [a, b, c] }).key, ab.key, '多一把失效');
  assert.notEqual(keyOf({ inferLocks: [a] }).key, ab.key, '少一把失效');
  assert.notEqual(keyOf({ inferLocks: [a, c] }).key, ab.key, '换一把失效');
  assert.equal(keyOf({ inferLocks: [] }).key, base.key, '清空等于没带');
  // 只动第 1 项
  assert.notEqual(ab.components.shot, base.components.shot);
  assert.equal(ab.components.runtimeEnv, base.components.runtimeEnv);
  assert.equal(ab.shotKey !== base.shotKey, true, '镜头版本键跟着变');
  for (const bad of [[a, a], [a, 'b'.repeat(64)], [`sha256:${'a'.repeat(64)}`], [`cas://sha256/${'A'.repeat(64)}`], [`cas://sha1/${'a'.repeat(64)}`], [a, 3], 'cas://sha256/x', {}, null]) {
    rejected(() => keyOf({ inferLocks: bad }), /inferLocks/);
  }
});

test('v3-4 负摘要 payloadDigest：改动失效、非法拒收，只动第 1 项', () => {
  const base = keyOf();
  const one = keyOf({ payloadDigest: sha256('one') });
  const two = keyOf({ payloadDigest: sha256('two') });
  assert.notEqual(one.key, base.key);
  assert.notEqual(one.key, two.key, '换负摘要失效');
  assert.equal(one.key, keyOf({ payloadDigest: sha256('one') }).key);
  assert.equal(one.components.runtimeEnv, base.components.runtimeEnv);
  assert.notEqual(one.components.shot, base.components.shot);
  for (const bad of ['a'.repeat(64), `sha1:${'a'.repeat(64)}`, `sha256:${'a'.repeat(63)}`, 42, '']) rejected(() => keyOf({ payloadDigest: bad }), /payloadDigest/);
  rejected(() => keyOf({ inferlocks: [] }), /缓存键输入/, '不认识的输入键拒收');
});

test('v3-5 经 renderShotsWithCache：执行器摘要、推理锁（换次序）、负摘要都决定命中', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cache-v3-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cache = openShotCache(path.join(tmp, 'cache'));
  let renders = 0;
  const renderFrame = async ({ frame, size }) => {
    renders += 1;
    const color = new Float32Array(size[0] * size[1] * 4).fill(0.25 + frame * 0.01);
    return { colorBytes: Buffer.from(color.buffer), colorFloats: color, meta: { base: 'v3' } };
  };
  const shot = { id: 's01', in: 0, out: 3, source: 'core', mode: 'native-code', seed: 1 };
  const withSpec = (spec) => ({ shot, determinism: 'hash-same-machine', loadedFiles: [], tracksHash: 'none', cards: [], tier: 'final', samples: 1, size: [2, 2], subs: [0], ...spec });
  const executor = sha256('executor-1');
  const locks = [cas('a'), cas('b')];

  const first = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV, executorDigest: executor }, inferLocks: locks, payloadDigest: sha256('payload') })], cache, renderFrame });
  assert.equal(first.totalRenderedFrames, 3);
  // 同一组锁换次序、同样的执行器与负摘要：全部命中
  const again = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV, executorDigest: executor }, inferLocks: [...locks].reverse(), payloadDigest: sha256('payload') })], cache, renderFrame });
  assert.equal(again.totalCachedFrames, 3, '推理锁换次序命中');
  assert.equal(renders, 3);
  // 换执行器：全部重渲，和旧执行器的帧不混
  const otherExecutor = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV, executorDigest: sha256('executor-2') }, inferLocks: locks, payloadDigest: sha256('payload') })], cache, renderFrame });
  assert.equal(otherExecutor.totalRenderedFrames, 3, '换执行器失效');
  // 去掉执行器摘要（等价于换了执行器）：失效
  const noExecutor = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV }, inferLocks: locks, payloadDigest: sha256('payload') })], cache, renderFrame });
  assert.equal(noExecutor.totalRenderedFrames, 3, '有 / 无执行器摘要失效');
  // 多一把锁：失效；换负摘要：失效
  const moreLocks = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV, executorDigest: executor }, inferLocks: [...locks, cas('c')], payloadDigest: sha256('payload') })], cache, renderFrame });
  assert.equal(moreLocks.totalRenderedFrames, 3, '多一把推理锁失效');
  const otherPayload = await renderShotsWithCache({ shots: [withSpec({ runtimeEnv: { ...ENV, executorDigest: executor }, inferLocks: locks, payloadDigest: sha256('payload-2') })], cache, renderFrame });
  assert.equal(otherPayload.totalRenderedFrames, 3, '换负摘要失效');
  assert.equal(renders, 15);
  // 第一轮的帧还在缓存里，按原来的键取得回
  const hit = cache.get(first.shots[0].frames[1].entry);
  assert.ok(hit, '旧执行器那一版的帧按它自己的键仍取得回');
  assert.equal(hit.colorSha256, first.shots[0].frames[1].colorSha256);
});

/** 手写一个旧格式（frame-cache/0.2）的帧文件：文件头照 0.2 的写法，文件名是条目键的十六进制（和文件头里的 key 对得上），键是 0.2 算法才会算出来的值 */
function writeLegacyFrame(cache, entry, format = 'frame-cache/0.2') {
  const colorBytes = Buffer.alloc(16);
  const fields = { format, key: entry.key, colorSha256: createHash('sha256').update(colorBytes).digest('hex'), meta: {}, runId: 'legacy-run' };
  const header = canonicalJson({ ...fields, headerSha256: createHash('sha256').update(canonicalJson(fields)).digest('hex') });
  const dir = path.join(cache.root, entry.tier, `shot-${entry.shotId}`, sha256(`legacy ${entry.shotKey} ${format}`).slice(7));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${entry.key.slice(7)}.frame`);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`${header}\n`), colorBytes]));
  return file;
}

/** 文件名合帧缓存的规范（<64 位十六进制>.frame）、文件头里的 key 也和文件名对得上的一个键：这个文件里的 sha256() 交回带 sha256: 前缀的摘要 */
const frameKeyOf = tag => sha256(tag);
/** 照旧格式的写法拼一个帧文件的字节（头一行 JSON 加颜色层）；format 换掉、头一行不带换行就成了认不出的文件 */
const frameBytesOf = (key, { format = 'frame-cache/0.2', newline = true } = {}) => {
  const colorBytes = Buffer.alloc(16);
  const fields = { format, key, colorSha256: createHash('sha256').update(colorBytes).digest('hex'), meta: {}, runId: 'legacy-run' };
  const header = canonicalJson({ ...fields, headerSha256: createHash('sha256').update(canonicalJson(fields)).digest('hex') });
  return Buffer.from(`${header}${newline ? '\n' : ''}`);
};

test('v3-6 旧格式（frame-cache/0.2）的镜头版本：不当 0.3 命中、读不崩，prune 只清认得出是旧格式的帧文件', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cache-v3-legacy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cache = openShotCache(path.join(tmp, 'cache'));
  const entry = computeFrameCacheKey(makeBaseSpec());
  const other = computeFrameCacheKey(makeBaseSpec({ shot: { id: 's01', in: 0, out: 4, source: 'core', mode: 'native-code', seed: 102, params: { gain: 1.0 } } }));

  // 旧文件放在自己的版本目录里，比 0.3 的帧「更新」
  cache.put(entry, { colorBytes: Buffer.alloc(16) });
  const past = Date.now() - 3 * 24 * 60 * 60 * 1000;
  for (const name of fs.readdirSync(path.join(cache.root, 'final', 'shot-s01'))) {
    const dir = path.join(cache.root, 'final', 'shot-s01', name);
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), new Date(past), new Date(past)); // utimes 收的是 Date 或秒，给毫秒数会写到几千年后
  }
  const legacy = writeLegacyFrame(cache, entry);
  // 0.3 的键取不到旧文件：未命中，不崩
  assert.equal(cache.get(entry).colorBytes.length, 16, '0.3 自己的帧照常命中');
  assert.equal(cache.get(other), undefined, '别的版本取不到');

  // 什么都不该清的 prune（期限很长）也把旧格式整版清掉；0.3 的版本哪怕更旧也留着
  const { removed } = cache.prune({ maxAgeMs: 365 * 24 * 60 * 60 * 1000 });
  assert.equal(removed, 1, '只清旧格式那一个文件');
  assert.equal(fs.existsSync(legacy), false, '旧格式的文件被清');
  assert.equal(fs.existsSync(path.dirname(legacy)), false, '旧格式的版本目录被清');
  assert.equal(cache.get(entry).colorBytes.length, 16, '0.3 的帧不受影响');

  // 认不出格式的文件（写坏了的）不当旧格式误删：一个都不动，期限再长、期限已到都不动
  const garbageDir = path.join(cache.root, 'final', 'shot-s01', sha256('garbage').slice(7));
  fs.mkdirSync(garbageDir, { recursive: true });
  const garbage = path.join(garbageDir, `${sha256('garbage file').slice(7)}.frame`);
  fs.writeFileSync(garbage, Buffer.from('this is not a frame\n'));
  fs.utimesSync(garbage, new Date(past), new Date(past));
  assert.equal(cache.prune({ maxAgeMs: 365 * 24 * 60 * 60 * 1000 }).removed, 0, '认不出的文件不清');
  assert.equal(cache.prune({ maxAgeMs: 0, now: Date.now() + 1000 }).removed, 1, '期限到了只清过了期限的 0.3 帧');
  assert.equal(fs.existsSync(garbage), true, '写坏的帧文件留着');
  assert.equal(fs.existsSync(garbageDir), true, '它的版本目录也留着');
  assert.equal(jobs.computeFrameCacheKey(makeBaseSpec()).key, entry.key, '出口模块给的是同一个算键函数');
});

test('v3-8 prune 在混合目录里只删认得出是旧格式的帧文件：0.3 的帧、无关文件、认不出的文件一个不动', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cache-v3-mixed-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cache = openShotCache(path.join(tmp, 'cache'));
  const entry = computeFrameCacheKey(makeBaseSpec());
  // 文件头一行超过第一次读的 4096 字节的 0.3 帧：分几次读完头一行，照样认得出是当前格式
  const bulky = computeFrameCacheKey(makeBaseSpec({ renderSpec: { tier: 'final', samples: 1, size: [8, 8], frame: 1, subs: [0] } }));
  cache.put(entry, { colorBytes: Buffer.alloc(16) });
  cache.put(bulky, { colorBytes: Buffer.alloc(16), meta: { note: 'x'.repeat(10_000) } });
  const current = [entry, bulky].map(e => path.join(cache.root, 'final', 'shot-s01', e.shotKey.slice(7), `${e.key.slice(7)}.frame`));
  const write = (dir, name, bytes) => { const file = path.join(dir, name); fs.writeFileSync(file, bytes); return file; };
  const dir = path.dirname(current[0]);
  const kept = [
    // 无关文件：不是帧缓存的命名，内容里带着旧格式号也不动
    write(dir, 'notes.txt', '{"format":"frame-cache/0.2"}\n'),
    // 名字不合规范（不是 64 位小写十六进制）：文件头是好好的旧格式也不动
    write(dir, 'README.frame', frameBytesOf(frameKeyOf('readme'))),
    write(dir, `${sha256('upper').slice(7).toUpperCase()}.frame`, frameBytesOf(`sha256:${sha256('upper').slice(7).toUpperCase()}`)),
    // 格式不认识、文件头里的 key 和文件名对不上、不是 JSON、头一行没写完：都认不出，不动
    write(dir, `${sha256('other format').slice(7)}.frame`, frameBytesOf(frameKeyOf('other format'), { format: 'frame-cache/0.1' })),
    write(dir, `${sha256('other key').slice(7)}.frame`, frameBytesOf(frameKeyOf('some other key'))),
    write(dir, `${sha256('not json').slice(7)}.frame`, 'this is not a frame\n'),
    write(dir, `${sha256('no newline').slice(7)}.frame`, frameBytesOf(frameKeyOf('no newline'), { newline: false })),
  ];
  // 认得出是旧格式的帧：format 是 0.2，文件头里的 key 和文件名对得上。一个混在 0.3 的版本目录里，一个在自己的版本目录里
  const mixedKey = frameKeyOf('legacy mixed');
  const mixedLegacy = write(dir, `${mixedKey.slice(7)}.frame`, frameBytesOf(mixedKey));
  const legacy = writeLegacyFrame(cache, entry);

  const { removed } = cache.prune({ maxAgeMs: 365 * 24 * 60 * 60 * 1000 });
  assert.equal(removed, 2, '只删认得出是旧格式的那两个帧文件');
  assert.equal(fs.existsSync(mixedLegacy), false, '混在 0.3 版本目录里的旧格式帧照样删');
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(fs.existsSync(path.dirname(legacy)), false, '只剩旧格式帧的版本目录跟着清');
  for (const file of [...current, ...kept]) assert.equal(fs.existsSync(file), true, `${path.basename(file)} 留着`);
  assert.equal(cache.get(entry).colorBytes.length, 16, '0.3 的帧照常命中');
  assert.equal(cache.get(bulky).colorBytes.length, 16, '文件头很长的 0.3 帧照常命中');
  // 认得出的当前格式帧过了期限照旧按保留策略清（文件头很长的那个也认得出）；认不出的文件还是不动
  assert.equal(cache.prune({ maxAgeMs: 0, now: Date.now() + 1000 }).removed, 2, '0.3 的两帧过了期限');
  for (const file of kept) assert.equal(fs.existsSync(file), true, `${path.basename(file)} 还留着`);
});

test('v3-7 写进去的文件头带 0.3 的格式号，验证记录和帧条目同一格式', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cache-v3-head-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cache = openShotCache(path.join(tmp, 'cache'));
  const entry = computeFrameCacheKey(makeBaseSpec({ runtimeEnv: { ...ENV, executorDigest: sha256('executor-1') } }));
  cache.put(entry, { colorBytes: Buffer.alloc(16) });
  const file = path.join(cache.root, 'final', 'shot-s01', entry.shotKey.slice(7), `${entry.key.slice(7)}.frame`);
  const header = fs.readFileSync(file).subarray(0, 256).toString('latin1');
  assert.match(header, /"format":"frame-cache\/0\.3"/);
  assert.equal(cache.get(entry).colorBytes.length, 16);
});
