// 控制面三接口本地默认实现测试：FsJobStore（乐观并发与路径守卫）、LocalFsCas（去重/流式/LRU/硬链接与退回/符号链接守卫）、LocalPullQueue（幂等/匹配/租约/过期回队/持久化）。
// 绝不导入 beiming/api/*；HTTP 状态映射对齐检查直接核对 envelope.mjs 文本里的前缀表。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import {
  JobInterfaceError,
  checkId,
  createFsJobStore,
  createLocalFsCas,
  createLocalPullQueue,
  exitCodeOf,
  httpStatusOf,
  isRegisteredCode,
} from './index.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 尽量创建符号链接；在无符号链接权限的 Windows 环境返回 false，由调用方走非符号链接分支，保持 0 skip。
function trySymlink(target, linkPath, type = 'file') {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    if (['EPERM', 'EACCES', 'UNKNOWN'].includes(error.code)) return false;
    throw error;
  }
}

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

test('错误码登记表与 HTTP 状态前缀表对齐', () => {
  assert.equal(isRegisteredCode('auth.policy-denied'), true);
  assert.equal(isRegisteredCode('busy.lease-expired'), true);
  assert.equal(exitCodeOf('auth.policy-denied'), 4);
  assert.equal(exitCodeOf('busy.lease-expired'), 5);
  assert.equal(httpStatusOf('auth.policy-denied'), 403);
  assert.equal(httpStatusOf('busy.lease-expired'), 409);
  assert.throws(() => new JobInterfaceError('unknown.code', 'x'), TypeError);

  const envelopeSource = fs.readFileSync(new URL('../api/envelope.mjs', import.meta.url), 'utf8');
  const tableMatch = /HTTP_BY_PREFIX\s*=\s*\{([^}]+)\}/.exec(envelopeSource);
  assert.ok(tableMatch, 'envelope.mjs 应声明 HTTP_BY_PREFIX');
  const entries = [...tableMatch[1].matchAll(/'([a-z]+\.)'\s*:\s*(\d+)/g)];
  assert.ok(entries.length >= 6);
  for (const [, prefix, status] of entries) {
    assert.equal(httpStatusOf(`${prefix}sample`), Number(status), `前缀 ${prefix} 的 HTTP 状态应与 envelope.mjs 一致`);
  }
});

test('FsJobStore：片子创建、对象与函数补丁递增修订、乐观锁冲突不改盘', async (t) => {
  const store = createFsJobStore(path.join(makeTempDir(t, 'bm-store-'), 'data'));

  const created = await store.createFilm({ id: 'film_01', film: { title: '北冥', fps: 24 }, meta: { owner: 'studio' } });
  assert.deepEqual(created, { id: 'film_01', rev: 1, film: { fps: 24, title: '北冥' }, meta: { owner: 'studio' } });
  assert.deepEqual(await store.getFilm('film_01'), created);
  assert.equal(await store.getFilm('missing_film'), null);

  await assert.rejects(
    () => store.createFilm({ id: 'film_01', film: { title: 'dup' } }),
    (err) => err instanceof JobInterfaceError && err.code === 'busy.rev-conflict',
  );

  const rev2 = await store.putFilmRev('film_01', 1, { frames: 240 });
  assert.equal(rev2.rev, 2);
  assert.deepEqual(rev2.film, { fps: 24, frames: 240, title: '北冥' });

  const rev3 = await store.putFilmRev('film_01', 2, (draft, info) => {
    assert.equal(info.rev, 2);
    draft.shots = ['s01', 's02'];
  });
  assert.equal(rev3.rev, 3);
  assert.deepEqual(rev3.film.shots, ['s01', 's02']);

  const rev4 = await store.putFilmRev('film_01', 3, (draft) => ({ ...draft, title: '北冥·终版' }));
  assert.equal(rev4.rev, 4);
  assert.equal(rev4.film.title, '北冥·终版');

  const filePath = path.join(store.root, 'films', 'film_01.json');
  const beforeDisk = fs.readFileSync(filePath, 'utf8');
  await assert.rejects(
    () => store.putFilmRev('film_01', 2, { title: '过期写入' }),
    (err) => err instanceof JobInterfaceError && err.code === 'busy.rev-conflict' && err.latestRev === 4,
  );
  assert.equal(fs.readFileSync(filePath, 'utf8'), beforeDisk, '修订号冲突时不得改盘');

  await assert.rejects(
    () => store.putFilmRev('missing_film', 1, { title: 'x' }),
    (err) => err instanceof JobInterfaceError && err.code === 'usage.bad-argument',
  );

  const [r1, r2] = await Promise.allSettled([
    store.putFilmRev('film_01', 4, { tag: 'a' }),
    store.putFilmRev('film_01', 4, { tag: 'b' }),
  ]);
  const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
  const rejected = [r1, r2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, 'busy.rev-conflict');
  assert.equal((await store.getFilm('film_01')).rev, 5);
});

test('FsJobStore：作业状态机、轮次乐观锁、非法标识符与符号链接拒收', async (t) => {
  const dir = makeTempDir(t, 'bm-store-job-');
  const store = createFsJobStore(path.join(dir, 'data'));

  const job = await store.createJob({ id: 'job-01', filmId: 'film_01', kind: 'render', payload: { shot: 's01' }, meta: { lane: 'gpu' } });
  assert.deepEqual(job, { id: 'job-01', filmId: 'film_01', kind: 'render', state: 'queued', attempt: 0, payload: { shot: 's01' }, meta: { lane: 'gpu' } });

  await assert.rejects(
    () => store.createJob({ id: 'job-01', filmId: 'film_01', kind: 'render' }),
    (err) => err.code === 'busy.rev-conflict',
  );

  const running = await store.updateJobState('job-01', 0, { state: 'running', meta: { worker: 'w1' } });
  assert.equal(running.state, 'running');
  assert.equal(running.attempt, 1);
  assert.deepEqual(running.meta, { lane: 'gpu', worker: 'w1' });

  const jobFile = path.join(store.root, 'jobs', 'job-01.json');
  const snapBefore = fs.readFileSync(jobFile, 'utf8');
  await assert.rejects(
    () => store.updateJobState('job-01', 0, { state: 'failed', error: '迟到写入' }),
    (err) => err.code === 'busy.rev-conflict' && err.latestAttempt === 1,
  );
  assert.equal(fs.readFileSync(jobFile, 'utf8'), snapBefore, 'attempt 冲突时不得改盘');

  const done = await store.updateJobState('job-01', 1, { state: 'succeeded', outcome: { frames: 24 } });
  assert.equal(done.state, 'succeeded');
  assert.equal(done.attempt, 1);
  assert.deepEqual(done.outcome, { frames: 24 });

  const explicit = await store.updateJobState('job-01', 1, { state: 'failed', nextAttempt: 2, error: new JobInterfaceError('timeout.budget', '超时') });
  assert.equal(explicit.attempt, 2);
  assert.deepEqual(explicit.error, { code: 'timeout.budget', message: '超时' });

  for (const badId of ['', '../etc', 'a/b', '.hidden', '-lead', 'con', 'NUL', 'a'.repeat(65)]) {
    assert.throws(() => checkId(badId), (err) => err.code === 'usage.bad-argument', `应拒绝非法 id：${badId}`);
  }
  await assert.rejects(
    () => store.createFilm({ id: 'bad_json', film: { x: Number.NaN } }),
    (err) => err.code === 'usage.bad-argument',
  );
  await assert.rejects(
    () => store.updateJobState('job-01', 2, { state: 'bogus' }),
    (err) => err.code === 'usage.bad-argument',
  );

  const secret = path.join(dir, 'outside.json');
  fs.writeFileSync(secret, '{"id":"escape","rev":1,"film":{},"meta":{}}\n');
  const linkPath = path.join(store.root, 'films', 'escape.json');
  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  if (trySymlink(secret, linkPath, 'file')) {
    await assert.rejects(() => store.getFilm('escape'), (err) => err.code === 'contract.bad-path');
  } else {
    assert.equal(await store.getFilm('escape'), null);
  }
});

test('LocalFsCas：流式与多输入写入、幂等去重、读取刷新与非法 URI 拒收', async (t) => {
  let now = 1000;
  const dir = makeTempDir(t, 'bm-cas-');
  const cas = createLocalFsCas(path.join(dir, 'cas'), { clock: () => now });

  const raw = Buffer.from('beiming-cas-payload-01');
  const expectedHex = createHash('sha256').update(raw).digest('hex');
  const first = await cas.put(raw, { mime: 'application/octet-stream', localityGroup: 'zone-a' });
  assert.deepEqual(first, {
    uri: `cas://sha256/${expectedHex}`,
    sha256: expectedHex,
    bytes: raw.length,
    mime: 'application/octet-stream',
    localityGroup: 'zone-a',
  });
  assert.equal(await cas.has(first.uri), true);
  assert.equal((await cas.stat(first.uri)).lastAccessMs, 1000);

  now = 2000;
  const fromStream = await cas.put(Readable.from([raw.subarray(0, 8), raw.subarray(8)]), { mime: 'text/plain', localityGroup: 'zone-b' });
  assert.equal(fromStream.uri, first.uri);
  assert.equal(fromStream.mime, 'application/octet-stream', '幂等去重保留首次写入的 mime');
  assert.equal(fromStream.localityGroup, 'zone-a');
  assert.equal((await cas.stat(first.uri)).lastAccessMs, 2000);

  now = 3000;
  const fromUint8 = await cas.put(new Uint8Array(Buffer.from('uint8-body')));
  const fromString = await cas.put('string-body', { mime: 'text/plain' });
  assert.equal(Buffer.compare(await readStream(await cas.getStream(fromUint8.uri)), Buffer.from('uint8-body')), 0);
  assert.equal((await readStream(await cas.getStream(fromString.uri))).toString('utf8'), 'string-body');

  now = 4500;
  const stream = await cas.getStream(first.uri);
  assert.equal(Buffer.compare(await readStream(stream), raw), 0);
  assert.equal((await cas.stat(first.uri)).lastAccessMs, 4500);

  const missingUri = `cas://sha256/${'0'.repeat(64)}`;
  assert.equal(await cas.has(missingUri), false);
  assert.equal(await cas.stat(missingUri), null);
  await assert.rejects(() => cas.getStream(missingUri), (err) => err.code === 'usage.bad-argument');

  for (const badUri of ['cas://md5/abc', `cas://sha256/${'A'.repeat(64)}`, 'cas://sha256/short', 'file:///etc/passwd']) {
    await assert.rejects(() => cas.has(badUri), (err) => err.code === 'usage.bad-argument', `应拒绝非法 URI：${badUri}`);
  }

  const empty = await cas.put(Buffer.alloc(0));
  assert.equal(empty.bytes, 0);
  assert.equal(await cas.has(empty.uri), true);
  assert.equal((await readStream(await cas.getStream(empty.uri))).length, 0);
  await assert.rejects(() => cas.put(12345), (err) => err.code === 'usage.bad-argument');
  await assert.rejects(() => cas.put(Readable.from([{ bad: true }])), (err) => err.code === 'usage.bad-argument');
});

test('LocalFsCas：maxBytes LRU 回收不淘汰新对象、超限不落盘且不留临时文件', async (t) => {
  let now = 10;
  const dir = makeTempDir(t, 'bm-cas-lru-');
  const cas = createLocalFsCas(path.join(dir, 'cas'), { maxBytes: 100, clock: () => now });

  const a = await cas.put(Buffer.alloc(40, 1));
  now = 20;
  const b = await cas.put(Buffer.alloc(40, 2));
  now = 30;
  await readStream(await cas.getStream(a.uri));
  now = 40;
  const c = await cas.put(Buffer.alloc(40, 3));

  assert.equal(await cas.has(a.uri), true, '最近访问过的 A 应保留');
  assert.equal(await cas.has(b.uri), false, '最久未用的 B 应被淘汰');
  assert.equal(await cas.has(c.uri), true, '新写入的 C 应保留');

  now = 50;
  const full = await cas.put(Buffer.alloc(100, 4));
  assert.equal(await cas.has(full.uri), true, '恰好占满预算的新对象绝不被自己淘汰');
  assert.equal(await cas.has(a.uri), false);
  assert.equal(await cas.has(c.uri), false);

  await assert.rejects(
    () => cas.put(Buffer.alloc(101, 5)),
    (err) => err instanceof JobInterfaceError && err.code === 'contract.over-budget',
  );
  await assert.rejects(
    () => cas.put(Readable.from([Buffer.alloc(60, 6), Buffer.alloc(60, 7)])),
    (err) => err instanceof JobInterfaceError && err.code === 'contract.over-budget',
  );
  assert.deepEqual(fs.readdirSync(path.join(cas.root, 'tmp')), [], '超限失败后 tmp 目录不得遗留临时文件');
  assert.equal(await cas.has(full.uri), true, '超限写入失败不得破坏已有对象');
});

test('LocalFsCas：materializeLocal 硬链接、EXDEV 退回拷贝与符号链接拒收', async (t) => {
  const dir = makeTempDir(t, 'bm-cas-mat-');
  const cas = createLocalFsCas(path.join(dir, 'cas'));
  const entry = await cas.put(Buffer.from('frame-rgba-bytes'));

  const dest = path.join(dir, 'work', 'frame.bin');
  const linked = await cas.materializeLocal(entry.uri, dest);
  assert.equal(linked.uri, entry.uri);
  assert.equal(linked.path, path.resolve(dest));
  assert.equal(linked.bytes, entry.bytes);
  assert.equal(linked.linked, true);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'frame-rgba-bytes');

  const origLinkSync = fs.linkSync;
  fs.linkSync = () => {
    const err = new Error('cross-device link');
    err.code = 'EXDEV';
    throw err;
  };
  let copied;
  try {
    copied = await cas.materializeLocal(entry.uri, path.join(dir, 'work', 'copy.bin'));
  } finally {
    fs.linkSync = origLinkSync;
  }
  assert.equal(copied.linked, false);
  assert.equal(fs.readFileSync(copied.path, 'utf8'), 'frame-rgba-bytes');

  const dirTarget = path.join(dir, 'existing-dir');
  fs.mkdirSync(dirTarget);
  await assert.rejects(() => cas.materializeLocal(entry.uri, dirTarget), (err) => err.code === 'contract.bad-path');

  const dangling = path.join(dir, 'dangling-link');
  if (trySymlink(path.join(dir, 'nonexistent'), dangling, 'file')) {
    await assert.rejects(() => cas.materializeLocal(entry.uri, dangling), (err) => err.code === 'contract.bad-path');
  } else {
    assert.equal(await cas.has(entry.uri), true);
  }

  const fakeHex = 'f'.repeat(64);
  const shardDir = path.join(cas.root, 'blobs', 'ff');
  fs.mkdirSync(shardDir, { recursive: true });
  const target = path.join(dir, 'outside.bin');
  fs.writeFileSync(target, 'secret');
  const blobLink = path.join(shardDir, fakeHex);
  if (trySymlink(target, blobLink, 'file')) {
    const fakeUri = `cas://sha256/${fakeHex}`;
    assert.equal(await cas.has(fakeUri), false);
    assert.equal(await cas.stat(fakeUri), null);
    await assert.rejects(() => cas.getStream(fakeUri), (err) => err.code === 'contract.bad-path');
  } else {
    assert.equal(await cas.has(`cas://sha256/${fakeHex}`), false);
  }
});

test('LocalPullQueue：幂等入队与冲突、FIFO 与能力匹配、心跳续期与过期拒收', async (t) => {
  let now = 10_000;
  const q = createLocalPullQueue(null, { clock: () => now, defaultLeaseMs: 5_000, maxAttempts: 2 });

  const envA = { idempotencyKey: 'key-a', pool: 'render', lane: 'gpu', capsRequired: ['cuda', 'exr'], localityGroup: 'dc1', maxWallMs: 60_000, payload: { b: 2, a: 1 } };
  const first = await q.enqueue(envA);
  assert.equal(first.deduplicated, false);
  assert.equal(first.state, 'queued');

  const dup = await q.enqueue({ ...envA, capsRequired: ['exr', 'cuda', 'cuda'], payload: { a: 1, b: 2 } });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.jobId, first.jobId);

  await assert.rejects(
    () => q.enqueue({ ...envA, maxWallMs: 90_000 }),
    (err) => err instanceof JobInterfaceError && err.code === 'busy.rev-conflict',
  );

  const envB = { idempotencyKey: 'key-b', pool: 'render', lane: 'gpu', capsRequired: ['exr'], localityGroup: 'dc1', maxWallMs: 30_000 };
  const second = await q.enqueue(envB);

  // 缺能力或亲和域不匹配时领不到
  assert.equal(await q.claim({ workerId: 'w0', pools: ['render'], lanes: ['gpu'], caps: ['cuda'], localityGroup: 'dc1' }), null);
  assert.equal(await q.claim({ workerId: 'w0', pools: ['render'], lanes: ['gpu'], caps: ['cuda', 'exr'], localityGroup: 'dc2' }), null);

  // FIFO：同时满足 A 和 B 时先领 A
  const leaseA = await q.claim({ workerId: 'w1', pools: ['render'], lanes: ['gpu'], caps: ['cuda', 'exr'], localityGroup: 'dc1' });
  assert.equal(leaseA.jobId, first.jobId);
  assert.equal(leaseA.attempt, 1);
  assert.equal(leaseA.expiresAt, 15_000);

  // 对外快照不泄露 leaseId
  const snapA = await q.getJob(first.jobId);
  assert.equal(snapA.state, 'leased');
  assert.equal('leaseId' in snapA.lease, false);

  // 边界时刻 clock === expiresAt 仍可心跳续期，并合并去重 partialArtifacts
  now = 15_000;
  const art1 = { uri: `cas://sha256/${'1'.repeat(64)}`, shot: 's01' };
  const art2 = { uri: `cas://sha256/${'2'.repeat(64)}`, shot: 's02' };
  const hb1 = await q.heartbeat(leaseA.leaseId, { progress: { frame: 10 }, partialArtifacts: [art1], extendMs: 4_000 });
  assert.equal(hb1.expiresAt, 19_000);
  assert.deepEqual(hb1.partialArtifacts, [art1]);

  now = 17_000;
  const hb2 = await q.heartbeat(leaseA.leaseId, { partialArtifacts: [art1, art2] });
  assert.equal(hb2.expiresAt, 22_000);
  assert.deepEqual(hb2.partialArtifacts, [art1, art2]);
  assert.deepEqual((await q.getJob(first.jobId)).lease.progress, { frame: 10 }, '未传 progress 时应保留上次进度');

  // 过期后迟到的 heartbeat / complete / fail 一律报 busy.lease-expired 且不得修改状态
  now = 22_001;
  await assert.rejects(() => q.heartbeat(leaseA.leaseId, { progress: { frame: 99 } }), (err) => err.code === 'busy.lease-expired');
  await assert.rejects(() => q.complete(leaseA.leaseId, { done: true }), (err) => err.code === 'busy.lease-expired');
  await assert.rejects(() => q.fail(leaseA.leaseId, 'boom', { retryable: false }), (err) => err.code === 'busy.lease-expired');
  const stillLeased = await q.getJob(first.jobId);
  assert.equal(stillLeased.state, 'leased', '过期拒绝不得静默改变作业状态');
  assert.deepEqual(stillLeased.lease.progress, { frame: 10 });

  // claim 隐式触发 reap：A 回到队尾，先领到队头的 B，再领到重试的 A 且保留 partialArtifacts
  const leaseB = await q.claim({ workerId: 'w2', pools: ['render'], lanes: ['gpu'], caps: ['cuda', 'exr'], localityGroup: 'dc1' });
  assert.equal(leaseB.jobId, second.jobId);

  const leaseA2 = await q.claim({ workerId: 'w2', pools: ['render'], lanes: ['gpu'], caps: ['cuda', 'exr'], localityGroup: 'dc1' });
  assert.equal(leaseA2.jobId, first.jobId);
  assert.equal(leaseA2.attempt, 2);
  assert.notEqual(leaseA2.leaseId, leaseA.leaseId);
  assert.deepEqual(leaseA2.partialArtifacts, [art1, art2], '重试接管应完整保留已冲刷的中间产物');

  // 第 2 轮再次过期（到达 maxAttempts=2）：reap 直接判 failed 且 lastError.code 为 busy.lease-expired
  now = leaseA2.expiresAt + 1;
  const reaped = await q.reapExpiredLeases();
  assert.equal(reaped.reaped.length, 2);
  const failedA = await q.getJob(first.jobId);
  assert.equal(failedA.state, 'failed');
  assert.equal(failedA.lastError.code, 'busy.lease-expired');

  // B 被收回还有轮次（attempt=1 < 2），重新领走并完成
  const leaseB2 = await q.claim({ workerId: 'w3', pools: ['render'], lanes: ['gpu'], caps: ['exr'], localityGroup: 'dc1' });
  assert.equal(leaseB2.jobId, second.jobId);
  const doneB = await q.complete(leaseB2.leaseId, { output: 'cas://sha256/' + '3'.repeat(64) });
  assert.equal(doneB.state, 'succeeded');
  assert.equal((await q.listJobs({ state: 'succeeded' })).length, 1);
  assert.equal((await q.listJobs({ state: 'failed' })).length, 1);

  await assert.rejects(() => q.complete(leaseB2.leaseId, {}), (err) => err.code === 'busy.lease-expired');
});

test('LocalPullQueue：可重试失败回队、不可重试直接失败、磁盘持久化重启恢复', async (t) => {
  let now = 50_000;
  const qDir = path.join(makeTempDir(t, 'bm-queue-disk-'), 'queue');
  const q1 = createLocalPullQueue(qDir, { clock: () => now, defaultLeaseMs: 10_000, maxAttempts: 3 });

  const { jobId } = await q1.enqueue({ idempotencyKey: 'disk-1', pool: 'p', lane: 'l', capsRequired: [], localityGroup: 'local', maxWallMs: 5_000 });
  const lease1 = await q1.claim({ workerId: 'w1', pools: ['p'], lanes: ['l'], localityGroup: 'local' });
  const art = { uri: `cas://sha256/${'a'.repeat(64)}` };
  await q1.heartbeat(lease1.leaseId, { progress: 0.4, partialArtifacts: [art] });

  // 模拟进程重启：用同一 queueDir 重新打开队列，租约、进度与中间产物完整恢复
  const q2 = createLocalPullQueue(qDir, { clock: () => now, defaultLeaseMs: 10_000, maxAttempts: 3 });
  const restored = await q2.getJob(jobId);
  assert.equal(restored.state, 'leased');
  assert.deepEqual(restored.partialArtifacts, [art]);

  // 用原有 leaseId 上报可重试失败 → 回队 queued 并保留 partialArtifacts
  const retried = await q2.fail(lease1.leaseId, new JobInterfaceError('failure.source-worker', '短暂掉线'), { retryable: true });
  assert.equal(retried.state, 'queued');
  assert.equal(retried.lastError.code, 'failure.source-worker');
  assert.deepEqual(retried.partialArtifacts, [art]);

  // 重新领走后上报不可重试失败 → 立即 failed
  const lease2 = await q2.claim({ workerId: 'w2', pools: ['p'], lanes: ['l'], localityGroup: 'local' });
  assert.equal(lease2.attempt, 2);
  assert.deepEqual(lease2.partialArtifacts, [art]);
  const terminal = await q2.fail(lease2.leaseId, '脚本错误', { retryable: false });
  assert.equal(terminal.state, 'failed');
  assert.equal(terminal.lastError.message, '脚本错误');

  await assert.rejects(() => q2.enqueue({ pool: 'p' }), (err) => err.code === 'usage.bad-argument');
  await assert.rejects(() => q2.listJobs({ state: 'unknown' }), (err) => err.code === 'usage.bad-argument');

  const brokenDir = path.join(makeTempDir(t, 'bm-queue-broken-'), 'queue');
  fs.mkdirSync(brokenDir, { recursive: true });
  fs.writeFileSync(path.join(brokenDir, 'queue.json'), '{"format":"wrong","jobs":[]}\n');
  assert.throws(() => createLocalPullQueue(brokenDir), /队列文件损坏/);
});
