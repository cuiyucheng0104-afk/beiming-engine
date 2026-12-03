import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { canonicalJson } from '../jobs/cache.mjs';
import { openInferCas } from './cache.mjs';
import { digest } from './test-support.mjs';

const hexOf = (bytes) => createHash('sha256').update(bytes).digest('hex');
const bad = (pattern) => (error) => error.code === 'contract.bad-value' && pattern.test(error.message);

function tempDir(t, name) {
  const dir = mkdtempSync(join(tmpdir(), `bm-infer-cas-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// 建符号链接；没有权限的平台（如未开开发者模式的 Windows）跳过这组
function symlinkOrSkip(t, target, link, type) {
  try {
    symlinkSync(target, link, type);
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) return t.skip(`这台机器建不了符号链接：${error.code}`);
    throw error;
  }
  return true;
}
const tree = (dir) => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() || entry.isSymbolicLink()).map((entry) => relative(dir, join(entry.parentPath ?? entry.path, entry.name)));

test('infer CAS：put 按 sha256 寻址落盘，has 与 read 读回一致，同内容幂等，ref 平台无关', (t) => {
  const cas = openInferCas(join(tempDir(t, 'put'), 'cas'));
  const bytes = Buffer.from('推理产出 bytes \u0000\xff');
  const ref = cas.put(bytes, { mime: 'image/png' });
  const hex = hexOf(bytes);
  assert.deepEqual(ref, { uri: `cas://sha256/${hex}`, bytes: bytes.length, mime: 'image/png' });
  assert.equal(existsSync(join(cas.root, 'sha256', hex.slice(0, 2), hex)), true);
  assert.equal(cas.has(ref.uri), true);
  assert.deepEqual(cas.read(ref.uri), bytes);
  assert.equal(existsSync(join(cas.root, 'sha256', hex.slice(0, 2), hex)), true);
  assert.deepEqual(cas.put(bytes), { uri: ref.uri, bytes: bytes.length });
  assert.equal(cas.has(`cas://sha256/${'0'.repeat(64)}`), false);
  assert.throws(() => cas.has('file:///etc/passwd'), bad(/不是 cas:\/\/sha256/));
  assert.throws(() => cas.read(`cas://sha256/${'0'.repeat(64)}`), (error) => error.code === 'ENOENT');
  assert.throws(() => cas.put('not bytes'), bad(/Buffer/));
  assert.throws(() => cas.put(bytes, { mime: '' }), bad(/mime/));
  assert.deepEqual(tree(cas.root).sort(), [join('sha256', hex.slice(0, 2), hex)], '写入后不留临时文件');
});

test('infer CAS：目标必须落在根目录内，目录链上不许有符号链接，也不许指到外面', (t) => {
  const base = tempDir(t, 'symlink');
  const outside = join(base, 'outside');
  mkdirSync(outside);
  const secret = Buffer.from('outside secret');
  const hex = hexOf(secret);
  writeFileSync(join(outside, hex), secret);
  const cas = openInferCas(join(base, 'cas with 空格 与中文', 'nested'));
  const uri = `cas://sha256/${hex}`;
  assert.equal(cas.has(uri), false);
  // sha256/<ab> 换成指向外面目录的符号链接：读不到外面的内容，直接拒
  mkdirSync(join(cas.root, 'sha256'));
  if (symlinkOrSkip(t, outside, join(cas.root, 'sha256', hex.slice(0, 2)), 'dir') === undefined) return;
  assert.throws(() => cas.has(uri), bad(/符号链接/));
  assert.throws(() => cas.read(uri), bad(/符号链接/));
  assert.throws(() => cas.put(secret), bad(/符号链接/));
  // 末级是符号链接同样拒
  rmSync(join(cas.root, 'sha256', hex.slice(0, 2)), { force: true });
  mkdirSync(join(cas.root, 'sha256', hex.slice(0, 2)));
  if (symlinkOrSkip(t, join(outside, hex), join(cas.root, 'sha256', hex.slice(0, 2), hex), 'file') === undefined) return;
  assert.throws(() => cas.has(uri), bad(/符号链接/));
  assert.throws(() => cas.read(uri), bad(/符号链接/));
  // locks 换成符号链接：锁既不读也不往外面写
  const lock = { format: 'infer-lock/0.1', requestKey: digest('b'), modelId: 'm', modelDigest: digest('a'), executor: { adapter: 'x', accelClass: 'gpu', driverFingerprint: 'x/0' },
    outputs: [{ role: 'image', ref: { uri, bytes: secret.length } }], usage: { wallMs: 1, unit: 'image', quantity: 1, cacheHit: false }, createdAt: '2026-12-03T00:00:00Z' };
  if (symlinkOrSkip(t, outside, join(cas.root, 'locks'), 'dir') === undefined) return;
  assert.throws(() => cas.getLock(digest('b')), bad(/符号链接/));
  assert.throws(() => cas.putLock(lock), bad(/符号链接/));
  assert.equal(existsSync(join(outside, `${'b'.repeat(64)}.json`)), false, '锁没有写到外面');
});

test('infer CAS：内容锁按请求键落盘与读回，坏锁按未命中，坏入参不落盘', (t) => {
  const cas = openInferCas(join(tempDir(t, 'lock'), 'cas'));
  const lock = { format: 'infer-lock/0.1', requestKey: digest('b'), modelId: 'm', modelDigest: digest('a'), weightsSha256: digest('c'), seed: 0,
    executor: { adapter: 'async-media', accelClass: 'remote-async', driverFingerprint: 'async-media/0.1' },
    outputs: [{ role: 'image', ref: { uri: `cas://sha256/${'d'.repeat(64)}`, bytes: 3, mime: 'image/png' } }],
    usage: { wallMs: 12.5, unit: 'image', quantity: 1, cacheHit: false }, createdAt: '2026-12-03T08:00:00.123Z' };
  assert.equal(cas.getLock(digest('b')), null);
  assert.equal(cas.putLock(lock), lock);
  const file = join(cas.root, 'locks', 'bb', `${'b'.repeat(64)}.json`);
  assert.deepEqual(cas.getLock(digest('b')), lock);
  assert.equal(readFileSync(file, 'utf8'), `${canonicalJson(lock)}\n`, '锁文件是规范化 JSON（键排序）加换行');
  // 坏锁：解不开的 JSON、不合契约、键与文件名不符，都按未命中
  for (const text of ['{not json', JSON.stringify({ ...lock, usage: { ...lock.usage, cacheHit: true } }), JSON.stringify({ ...lock, requestKey: digest('e') })]) {
    writeFileSync(file, text);
    assert.equal(cas.getLock(digest('b')), null);
  }
  // 坏入参不落盘
  const badLock = { ...lock, outputs: [] };
  assert.throws(() => cas.putLock(badLock), (error) => error.code === 'contract.bad-value');
  rmSync(file);
  assert.throws(() => cas.putLock(badLock), (error) => error.code === 'contract.bad-value');
  assert.equal(existsSync(file), false);
  assert.throws(() => cas.getLock('sha256:short'), bad(/64 位小写十六进制/));
  assert.throws(() => cas.getLock(`SHA256:${'b'.repeat(64)}`), bad(/64 位小写十六进制/));
});

test('infer CAS：目录不存在就建，已存在的目录直接复用，非法目录报 contract.bad-value', (t) => {
  const base = tempDir(t, 'open');
  const nested = join(base, 'a', 'b', 'c');
  const cas = openInferCas(nested);
  assert.equal(cas.root, realpathSync.native(nested));
  assert.equal(openInferCas(nested).root, cas.root);
  assert.throws(() => openInferCas(''), bad(/非空字符串/));
  assert.throws(() => openInferCas('  '), bad(/非空字符串/));
  assert.throws(() => openInferCas(`bad\0dir`), bad(/非空字符串/));
  writeFileSync(join(base, 'file'), 'x');
  assert.throws(() => openInferCas(join(base, 'file')));
});
