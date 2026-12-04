// pull-lease/0.1 无状态拉取租约协议测试：端到端调度、节点失联与断点续传故障恢复、服务重启恢复、Bearer 鉴权、413/404/405/500、超时与无挂起句柄。
// 绝不导入 beiming/api/*；所有 server / socket / 临时目录均在 t.after 中干净关闭。
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  PULL_LEASE_FORMAT,
  PullLeaseError,
  createLocalPullQueue,
  createPullLeaseClient,
  createPullLeaseHandler,
  createPullLeaseServer,
} from './index.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SAMPLE_ENVELOPE = {
  idempotencyKey: 'shot-01-rev1',
  pool: 'render-gpu',
  lane: 'pathtrace',
  capsRequired: ['bvh', 'exr'],
  localityGroup: 'local',
  maxWallMs: 120_000,
  payload: { filmId: 'film_01', shot: 's01' },
};

test('pull-lease/0.1 端到端全链路：enqueue → claim → heartbeat → complete → getJob', async (t) => {
  let now = 100_000;
  const queue = createLocalPullQueue(null, { clock: () => now, defaultLeaseMs: 10_000 });
  const srv = await createPullLeaseServer({ queue });
  t.after(() => srv.close());

  const dispatcher = createPullLeaseClient({ baseUrl: srv.url });
  const worker = createPullLeaseClient({ baseUrl: srv.url, workerId: 'worker-01' });

  const enqueued = await dispatcher.enqueue(SAMPLE_ENVELOPE);
  assert.equal(enqueued.deduplicated, false);
  assert.equal(enqueued.state, 'queued');

  const dedup = await dispatcher.enqueue(SAMPLE_ENVELOPE);
  assert.equal(dedup.deduplicated, true);
  assert.equal(dedup.jobId, enqueued.jobId);

  const lease = await worker.claim({ pools: ['render-gpu'], lanes: ['pathtrace'], caps: ['bvh', 'exr'], localityGroup: 'local' });
  assert.equal(lease.jobId, enqueued.jobId);
  assert.equal(lease.workerId, 'worker-01');
  assert.equal(lease.attempt, 1);
  assert.equal(lease.expiresAt, 110_000);

  now = 105_000;
  const part = { uri: `cas://sha256/${'1'.repeat(64)}`, kind: 'frame', frame: 1 };
  const hb = await worker.heartbeat(lease.leaseId, { progress: { done: 1, total: 2 }, partialArtifacts: [part], extendMs: 15_000 });
  assert.equal(hb.expiresAt, 120_000);
  assert.deepEqual(hb.partialArtifacts, [part]);

  const outcome = { outputUri: `cas://sha256/${'2'.repeat(64)}`, frames: 2 };
  const completed = await worker.complete(lease.leaseId, outcome);
  assert.equal(completed.state, 'succeeded');
  assert.deepEqual(completed.outcome, outcome);

  const fetched = await dispatcher.getJob(enqueued.jobId);
  assert.equal(fetched.state, 'succeeded');
  assert.deepEqual(fetched.partialArtifacts, [part]);
  assert.deepEqual(fetched.outcome, outcome);

  // close 幂等
  await srv.close();
  await srv.close();
});

test('pull-lease/0.1 故障恢复集成：节点 A 失联租约过期，迟到提交被 409 拒收，节点 B 继承 partialArtifacts 续渲完成', async (t) => {
  let now = 200_000;
  const queue = createLocalPullQueue(null, { clock: () => now, defaultLeaseMs: 5_000, maxAttempts: 3 });
  const srv = await createPullLeaseServer({ queue });
  t.after(() => srv.close());

  const clientA = createPullLeaseClient({ baseUrl: srv.url, workerId: 'worker-a' });
  const clientB = createPullLeaseClient({ baseUrl: srv.url, workerId: 'worker-b' });

  const { jobId } = await clientA.enqueue({ ...SAMPLE_ENVELOPE, idempotencyKey: 'failover-01' });
  const leaseA = await clientA.claim({ pools: ['render-gpu'], lanes: ['pathtrace'], caps: ['bvh', 'exr'], localityGroup: 'local' });
  assert.equal(leaseA.attempt, 1);

  const flushed = [
    { uri: `cas://sha256/${'a'.repeat(64)}`, shot: 's01', frames: [0, 1] },
    { uri: `cas://sha256/${'b'.repeat(64)}`, shot: 's01', frames: [2, 3] },
  ];
  now = 202_000;
  const hbA = await clientA.heartbeat(leaseA.leaseId, { progress: { framesDone: 4 }, partialArtifacts: flushed });
  assert.equal(hbA.expiresAt, 207_000);

  // 模拟节点 A 失联，时钟推进越过 expiresAt
  now = 207_001;

  // 节点 A 迟到的 heartbeat / complete / fail 全被服务端以 HTTP 409 + busy.lease-expired 拒收
  for (const call of [
    () => clientA.heartbeat(leaseA.leaseId, { progress: { framesDone: 5 } }),
    () => clientA.complete(leaseA.leaseId, { stolen: true }),
    () => clientA.fail(leaseA.leaseId, 'late error', { retryable: false }),
  ]) {
    await assert.rejects(
      call,
      (err) => err instanceof PullLeaseError && err.status === 409 && err.code === 'busy.lease-expired' && err.exitCode === 5,
    );
  }

  // 节点 B 拉取：隐式收回过期租约，签发第 2 轮新租约并携带节点 A 已冲刷的中间产物
  const leaseB = await clientB.claim({ pools: ['render-gpu'], lanes: ['pathtrace'], caps: ['bvh', 'exr'], localityGroup: 'local' });
  assert.equal(leaseB.jobId, jobId);
  assert.equal(leaseB.attempt, 2);
  assert.notEqual(leaseB.leaseId, leaseA.leaseId);
  assert.deepEqual(leaseB.partialArtifacts, flushed);

  // 节点 B 追加剩余片段并完成提交
  const tail = { uri: `cas://sha256/${'c'.repeat(64)}`, shot: 's01', frames: [4, 5] };
  await clientB.heartbeat(leaseB.leaseId, { progress: { framesDone: 6 }, partialArtifacts: [tail] });
  const done = await clientB.complete(leaseB.leaseId, { finalUri: `cas://sha256/${'d'.repeat(64)}` });
  assert.equal(done.state, 'succeeded');
  assert.equal(done.attempt, 2);
  assert.deepEqual(done.partialArtifacts, [...flushed, tail]);
});

test('pull-lease/0.1 服务端重启恢复与 fail 重试耗尽', async (t) => {
  let now = 300_000;
  const qDir = path.join(makeTempDir(t, 'bm-pl-persist-'), 'queue');
  const srv1 = await createPullLeaseServer({
    queue: createLocalPullQueue(qDir, { clock: () => now, defaultLeaseMs: 8_000, maxAttempts: 2 }),
  });
  const c1 = createPullLeaseClient({ baseUrl: srv1.url, workerId: 'w-1' });
  const { jobId } = await c1.enqueue({ ...SAMPLE_ENVELOPE, idempotencyKey: 'restart-01' });
  const lease1 = await c1.claim({ pools: ['render-gpu'], lanes: ['pathtrace'], caps: ['bvh', 'exr'], localityGroup: 'local' });
  const art = { uri: `cas://sha256/${'e'.repeat(64)}` };
  await c1.heartbeat(lease1.leaseId, { partialArtifacts: [art] });
  await srv1.close();

  // 使用同一持久化目录重启服务
  const srv2 = await createPullLeaseServer({
    queue: createLocalPullQueue(qDir, { clock: () => now, defaultLeaseMs: 8_000, maxAttempts: 2 }),
  });
  t.after(() => srv2.close());
  const c2 = createPullLeaseClient({ baseUrl: srv2.url, workerId: 'w-2' });

  const jobBefore = await c2.getJob(jobId);
  assert.equal(jobBefore.state, 'leased');
  assert.deepEqual(jobBefore.partialArtifacts, [art]);

  // 可重试失败 → 回队，w-2 接管第 2 轮，再以不可重试失败结束
  const retried = await c2.fail(lease1.leaseId, { code: 'failure.source-worker', message: '瞬时故障' }, { retryable: true });
  assert.equal(retried.state, 'queued');

  const lease2 = await c2.claim({ pools: ['render-gpu'], lanes: ['pathtrace'], caps: ['bvh', 'exr'], localityGroup: 'local' });
  assert.equal(lease2.attempt, 2);
  assert.deepEqual(lease2.partialArtifacts, [art]);

  const terminal = await c2.fail(lease2.leaseId, '不可恢复错误', { retryable: false });
  assert.equal(terminal.state, 'failed');
  assert.equal(terminal.lastError.message, '不可恢复错误');
});

test('pull-lease/0.1 Bearer 鉴权：缺失或错误令牌全拒 403 + auth.policy-denied', async (t) => {
  const queue = createLocalPullQueue();
  const token = `tok-${randomUUID()}`;
  const wrongToken = `tok-${randomUUID()}`;
  const srv = await createPullLeaseServer({ queue, authToken: token });
  t.after(() => srv.close());

  const noAuth = createPullLeaseClient({ baseUrl: srv.url, workerId: 'w1' });
  const wrongAuth = createPullLeaseClient({ baseUrl: srv.url, authToken: wrongToken, workerId: 'w1' });
  const validAuth = createPullLeaseClient({ baseUrl: srv.url, authToken: token, workerId: 'w1' });

  for (const client of [noAuth, wrongAuth]) {
    await assert.rejects(
      () => client.enqueue(SAMPLE_ENVELOPE),
      (err) => err instanceof PullLeaseError && err.status === 403 && err.code === 'auth.policy-denied' && err.exitCode === 4,
    );
    await assert.rejects(
      () => client.getJob('j-missing'),
      (err) => err instanceof PullLeaseError && err.status === 403 && err.code === 'auth.policy-denied',
    );
  }

  // 非 Bearer 格式请求头也拒 403
  const res = await fetch(`${srv.url}/pull-lease/v0.1/jobs/j-any`, { headers: { authorization: `Basic ${token}` } });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.format, PULL_LEASE_FORMAT);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'auth.policy-denied');

  // 正确令牌放行
  const { jobId } = await validAuth.enqueue(SAMPLE_ENVELOPE);
  const got = await validAuth.getJob(jobId);
  assert.equal(got.jobId, jobId);
});

test('pull-lease/0.1 边界与错误码映射：413 超限、404/405、400 畸形 JSON、500 隐去内部细节', async (t) => {
  const queue = createLocalPullQueue();
  const srv = await createPullLeaseServer({ queue, maxBodyBytes: 256 });
  t.after(() => srv.close());

  const client = createPullLeaseClient({ baseUrl: srv.url, workerId: 'w1' });

  // 请求体超过 maxBodyBytes → 413 + usage.bad-argument（含带 content-length 与分块流式两种）
  await assert.rejects(
    () => client.enqueue({ ...SAMPLE_ENVELOPE, payload: { pad: 'x'.repeat(512) } }),
    (err) => err instanceof PullLeaseError && err.status === 413 && err.code === 'usage.bad-argument',
  );

  const chunked413 = await new Promise((resolve, reject) => {
    const req = http.request(`${srv.url}/pull-lease/v0.1/enqueue`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', (err) => {
      if (err.code === 'ECONNRESET' || err.code === 'EPIPE') return;
      reject(err);
    });
    req.write('{"pad":"');
    req.end(`${'y'.repeat(400)}"}`);
  });
  assert.equal(chunked413.status, 413);
  assert.equal(chunked413.body.error.code, 'usage.bad-argument');

  // 超限拒收后服务端仍保持健康，可继续处理正常请求
  const { jobId } = await client.enqueue(SAMPLE_ENVELOPE);
  assert.equal((await client.getJob(jobId)).state, 'queued');

  // 404 不存在的作业与未知路径
  await assert.rejects(
    () => client.getJob('j-nonexistent'),
    (err) => err instanceof PullLeaseError && err.status === 404 && err.code === 'usage.bad-argument',
  );
  const unknown = await fetch(`${srv.url}/pull-lease/v0.1/no-such-route`);
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json()).error.code, 'usage.bad-argument');

  // 405 方法不对带 Allow 头
  const wrongMethod = await fetch(`${srv.url}/pull-lease/v0.1/enqueue`, { method: 'GET' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  assert.equal((await wrongMethod.json()).error.code, 'usage.bad-argument');

  // 400 非法 JSON 与非对象 JSON
  const badJson = await fetch(`${srv.url}/pull-lease/v0.1/enqueue`, { method: 'POST', body: '{broken' });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, 'usage.bad-argument');

  const arrayJson = await fetch(`${srv.url}/pull-lease/v0.1/enqueue`, { method: 'POST', body: '[1,2,3]' });
  assert.equal(arrayJson.status, 400);
  assert.equal((await arrayJson.json()).error.code, 'usage.bad-argument');

  // 409 幂等键冲突正确映射状态码
  await assert.rejects(
    () => client.enqueue({ ...SAMPLE_ENVELOPE, maxWallMs: 999_999 }),
    (err) => err instanceof PullLeaseError && err.status === 409 && err.code === 'busy.rev-conflict',
  );

  // 纯 handler 挂载到外部 http.Server + 未知内部异常回 500 且不泄露内部报错文本
  const faultyQueue = {
    async enqueue() { throw new Error('internal-secret-stack-detail'); },
    async claim() { return null; },
    async heartbeat() { return null; },
    async complete() { return null; },
    async fail() { return null; },
    async getJob() { return null; },
  };
  const handler = createPullLeaseHandler({ queue: faultyQueue });
  const rawServer = http.createServer((req, res) => { handler(req, res); });
  await new Promise((resolve) => rawServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { rawServer.closeAllConnections?.(); rawServer.close(resolve); }));
  const rawClient = createPullLeaseClient({ baseUrl: `http://127.0.0.1:${rawServer.address().port}` });
  await assert.rejects(
    () => rawClient.enqueue(SAMPLE_ENVELOPE),
    (err) => err instanceof PullLeaseError && err.status === 500 && err.code === 'usage.bad-argument' && !err.message.includes('internal-secret'),
  );
});

test('pull-lease/0.1 客户端：响应协议不符拒收与请求超时中止', async (t) => {
  const timers = new Set();
  const fakeServer = http.createServer((req, res) => {
    if (req.url === '/pull-lease/v0.1/jobs/j-badformat') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"format":"other/0.1","ok":true,"data":{}}');
      return;
    }
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(`{"format":"${PULL_LEASE_FORMAT}","ok":true,"data":null}`);
      }
    }, 5_000);
    timer.unref();
    timers.add(timer);
    req.once('close', () => {
      clearTimeout(timer);
      timers.delete(timer);
    });
  });
  await new Promise((resolve) => fakeServer.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    for (const timer of timers) clearTimeout(timer);
    return new Promise((resolve) => { fakeServer.closeAllConnections?.(); fakeServer.close(resolve); });
  });

  const client = createPullLeaseClient({ baseUrl: `http://127.0.0.1:${fakeServer.address().port}`, timeoutMs: 80 });

  await assert.rejects(
    () => client.getJob('j-badformat'),
    (err) => err instanceof PullLeaseError && err.code === 'usage.bad-argument',
  );

  await assert.rejects(
    () => client.getJob('j-slow'),
    (err) => err.name === 'TimeoutError' || err.name === 'AbortError',
  );
});
