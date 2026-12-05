import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openInferCas } from '../cache.mjs';
import { createCode2VideoAsyncAdapter, createInferClient, validateCode2VideoManifest } from '../index.mjs';
import { computeInferKey, validateInferLock } from '../protocol.mjs';
import { closedPort, digest, listen, makeJob, sendJson, sendRaw } from '../test-support.mjs';
import { assertCode2VideoManifest } from './code2video-async.mjs';

const badValue = (re) => (e) => e.code === 'contract.bad-value' && re.test(e.message);
const unreachable = (re) => (e) => e.code === 'env.infer-backend-unreachable' && re.test(e.message);
const videoJob = (params = { prompt: 'ink mountain', durationSec: 6 }, extra = {}) => makeJob({ task: 'video-gen', params, ...extra });
const validManifest = (overrides = {}) => ({
  schema: 'film/3.0', id: 'demo-film.01', fps: 24, resolution: { width: 1920, height: 1080 },
  shots: [
    { id: 'shot-1', startSec: 0, durationSec: 3, asset: { role: 'video', uri: 'shots/shot-1.mp4', mime: 'video/mp4' } },
    { id: 'shot-2', startSec: 3, durationSec: 3, asset: { role: 'still', data: Buffer.from('png!').toString('base64'), mime: 'image/png' } },
  ],
  ...overrides,
});
const succeededRecord = (overrides = {}) => ({ jobId: 'c2v-1', status: 'succeeded', manifest: validManifest(), outputs: [], usage: { unit: 'video-sec', quantity: 6 }, ...overrides });
const casFixture = (t) => { const d = mkdtempSync(join(tmpdir(), 'bm-c2v-async-')); t.after(() => rmSync(d, { recursive: true, force: true })); return openInferCas(join(d, 'cas')); };

test('validateCode2VideoManifest：合法 film/3.0 规范化并深度冻结，兼容相对/cas/https/base64 资产', () => {
  const input = validManifest({
    shots: [
      { id: 's1', startSec: -0, durationSec: 2.5, asset: { role: 'video', uri: 'shots/s1.mp4', mime: 'video/mp4' } },
      { id: 's2', startSec: 2.5, durationSec: 1.5, asset: { role: 'clip', uri: `cas://sha256/${'a'.repeat(64)}`, mime: 'video/mp4' } },
      { id: 's3', startSec: 4, durationSec: 2, asset: { role: 'ref', uri: 'https://cdn.example.com/s3.mp4', mime: 'video/mp4' } },
      { id: 's4', startSec: 6, durationSec: 1, asset: { role: 'thumb', data: Buffer.from('img').toString('base64'), mime: 'image/png' } },
    ],
  });
  const frozen = validateCode2VideoManifest(input);
  assert.deepEqual(assertCode2VideoManifest(input), frozen);
  assert.equal(Object.is(frozen.shots[0].startSec, 0), true);
  for (const obj of [frozen, frozen.resolution, frozen.shots, frozen.shots[0], frozen.shots[0].asset]) assert.equal(Object.isFrozen(obj), true);
});

test('validateCode2VideoManifest：非法 schema/类型强转/重复 shot.id/负时长/路径穿越/file:// 一律 Fail-Closed', () => {
  const badShot = (p) => validManifest({ shots: [{ ...validManifest().shots[0], ...p }] });
  const badAsset = (a) => validManifest({ shots: [{ ...validManifest().shots[0], asset: a }] });
  const cases = [
    [null, /普通对象/], [[], /普通对象/], [validManifest({ schema: 'film/2.0' }), /schema/],
    [validManifest({ id: '' }), /manifest\.id/], [validManifest({ id: 123 }), /manifest\.id/], [validManifest({ id: '-bad' }), /manifest\.id/],
    [validManifest({ fps: '24' }), /fps/], [validManifest({ fps: 0 }), /fps/], [validManifest({ fps: 121 }), /fps/], [validManifest({ fps: 23.976 }), /fps/],
    [validManifest({ resolution: { width: 63, height: 1080 } }), /resolution/], [validManifest({ resolution: { width: 1920, height: 7681 } }), /resolution/],
    [validManifest({ resolution: { width: '1920', height: 1080 } }), /resolution/], [validManifest({ shots: [] }), /shots/],
    [validManifest({ shots: [validManifest().shots[0], { ...validManifest().shots[1], id: 'shot-1' }] }), /重复/],
    [badShot({ startSec: -1 }), /startSec/], [badShot({ startSec: '0' }), /startSec/], [badShot({ startSec: Number.NaN }), /startSec/],
    [badShot({ durationSec: 0 }), /durationSec/], [badShot({ durationSec: -2 }), /durationSec/], [badShot({ durationSec: Number.POSITIVE_INFINITY }), /durationSec/], [badShot({ durationSec: '3' }), /durationSec/],
    [badAsset({ role: 'video', mime: 'video/mp4' }), /uri 或 data/], [badAsset({ role: 'video', uri: 'a.mp4', data: 'AAAA', mime: 'video/mp4' }), /uri 或 data/],
    [badAsset({ role: 'video', uri: '../secret.mp4', mime: 'video/mp4' }), /穿越/], [badAsset({ role: 'video', uri: 'shots/../../etc/passwd', mime: 'video/mp4' }), /穿越/],
    [badAsset({ role: 'video', uri: 'shots/%2e%2e/secret.mp4', mime: 'video/mp4' }), /穿越/], [badAsset({ role: 'video', uri: 'shots\\..\\secret.mp4', mime: 'video/mp4' }), /反斜杠/],
    [badAsset({ role: 'video', uri: 'file:///etc/passwd', mime: 'video/mp4' }), /file:\/\//], [badAsset({ role: 'video', uri: 'FILE:///etc/passwd', mime: 'video/mp4' }), /file:\/\//],
    [badAsset({ role: 'video', uri: '//evil.example/a.mp4', mime: 'video/mp4' }), /协议相对/], [badAsset({ role: 'video', uri: 'ftp://host/a.mp4', mime: 'video/mp4' }), /不受支持的协议/],
    [badAsset({ role: 'video', data: 'not!base64', mime: 'video/mp4' }), /base64/], [badAsset({ role: 'video', uri: 42, mime: 'video/mp4' }), /非空字符串/],
  ];
  for (const [sample, re] of cases) assert.throws(() => validateCode2VideoManifest(sample), badValue(re));
  for (const uri of ['/etc/passwd', '%2fetc/passwd', '%252fetc/passwd', '%20/etc/passwd', '%20javascript:alert(1)', 'c%3a/Windows/win.ini', 'c%253a/Windows/win.ini', 'ftp%3a//evil.example/a.mp4', 'javascript%3aalert(1)', 'shots/%252e%252e/secret.mp4', '%2525252fetc/passwd']) assert.throws(() => validateCode2VideoManifest(badAsset({ role: 'video', uri, mime: 'video/mp4' })), badValue(/绝对路径|协议|穿越|编码/));
});

test('createCode2VideoAsyncAdapter：构造参数、任务类型、预算与 idempotencyKey 校验', async () => {
  const closed = await closedPort();
  for (const opts of [{}, { baseUrl: 'ftp://host' }, { baseUrl: closed, apiKey: '' }, { baseUrl: closed, id: '' }, { baseUrl: closed, pollIntervalMs: 0 },
    { baseUrl: closed, maxPollMs: 0 }, { baseUrl: closed, maxResponseBytes: 0 }, { baseUrl: closed, cancelTimeoutMs: 0 }, { baseUrl: closed, allowedOrigins: ['ftp://x'] }, { baseUrl: closed, fetchImpl: null }]) assert.throws(() => createCode2VideoAsyncAdapter(opts), badValue(/.+/));
  const adapter = createCode2VideoAsyncAdapter({ baseUrl: closed });
  await assert.rejects(adapter.run(makeJob({ task: 'llm-plan' }), {}), badValue(/不执行 llm-plan/));
  await assert.rejects(adapter.run(videoJob({ idempotencyKey: '' }), {}), badValue(/idempotencyKey/));
  await assert.rejects(adapter.run(videoJob({ idempotencyKey: 'line1\nline2' }), {}), badValue(/idempotencyKey/));
  await assert.rejects(adapter.run(videoJob({}, { budget: { maxWallMs: 0 } }), {}), badValue(/maxWallMs/));
});

test('端到端闭环：Submit → Poll(queued→running→succeeded) → Materialize 落盘 CAS 并签发 infer-lock/0.1', async (t) => {
  const cas = casFixture(t), videoBytes = Buffer.from('ftypmp42-demo-video'), thumbBytes = Buffer.from('thumb-png'), manifest = validManifest();
  let polls = 0;
  const server = await listen((req, res) => {
    if (req.method === 'POST' && req.url === '/v1/code2video/jobs') return sendJson(res, 200, { jobId: 'c2v-100', status: 'queued' });
    if (req.method === 'GET' && req.url === '/v1/code2video/jobs/c2v-100') {
      polls += 1;
      return polls === 1 ? sendJson(res, 200, { jobId: 'c2v-100', status: 'running' }) : sendJson(res, 200, succeededRecord({
        jobId: 'c2v-100', manifest,
        outputs: [{ role: 'video', url: '/v1/code2video/jobs/c2v-100/files/0', bytes: videoBytes.length }, { role: 'thumb', data: thumbBytes.toString('base64'), mime: 'image/png', bytes: thumbBytes.length }],
      }));
    }
    if (req.url === '/v1/code2video/jobs/c2v-100/files/0') { assert.equal(req.headers.authorization, 'Bearer tok-1'); return sendRaw(res, 200, videoBytes, { 'content-type': 'video/mp4; charset=binary' }); }
    return sendJson(res, 404, {});
  });
  t.after(server.close);

  const client = createInferClient({ cas, adapters: [createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, apiKey: 'tok-1', pollIntervalMs: 5 })] });
  const job = videoJob({ prompt: 'mountain mist' });
  const expectedKey = computeInferKey(job);
  const first = await client.run(job);
  assert.deepEqual([first.cacheHit, polls, first.lock.format], [false, 2, 'infer-lock/0.1']);
  assert.doesNotThrow(() => validateInferLock(first.lock));
  assert.deepEqual(first.detail, { jobId: 'c2v-100', idempotencyKey: expectedKey, filmSchema: 'film/3.0', shotCount: 2 });
  assert.deepEqual([first.poolUsage[0].unit, first.poolUsage[0].quantity], ['video-sec', 6]);
  assert.deepEqual([server.requests[0].headers['idempotency-key'], JSON.parse(server.requests[0].body.toString('utf8')).idempotencyKey], [expectedKey, expectedKey]);

  const byRole = new Map(first.outputs.map((o) => [o.role, o]));
  assert.deepEqual(JSON.parse(byRole.get('film-manifest').bytes.toString('utf8')), validateCode2VideoManifest(manifest));
  assert.deepEqual([byRole.get('video').bytes, byRole.get('video').ref.mime, byRole.get('thumb').bytes], [videoBytes, 'video/mp4', thumbBytes]);
  for (const out of first.outputs) assert.equal(cas.has(out.ref.uri), true);
  assert.equal((await client.run(job)).cacheHit, true);
  assert.equal(server.requests.length, 4);

  const second = await client.run(videoJob({ prompt: 'mountain mist', idempotencyKey: 'custom-key-01' }));
  assert.deepEqual([second.detail.idempotencyKey, server.requests[4].headers['idempotency-key'], JSON.parse(server.requests[4].body.toString('utf8')).idempotencyKey], ['custom-key-01', 'custom-key-01', 'custom-key-01']);
});

test('异常 Fail-Closed：预算超时与 maxPollMs 封顶触发 timeout.budget + 自动 /cancel；cancel 失败不覆盖原错', async (t) => {
  const server = await listen((req, res) => (req.url.endsWith('/cancel') ? sendJson(res, 202, { jobId: 'c2v-slow', status: 'canceled' }) : sendJson(res, 200, { jobId: 'c2v-slow', status: 'running' })));
  const brokenCancel = await listen((req, res) => (req.url.endsWith('/cancel') ? sendJson(res, 500, {}) : sendJson(res, 200, { jobId: 'c2v-bc', status: 'running' })));
  t.after(() => Promise.all([server.close(), brokenCancel.close()]));
  await assert.rejects(createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, pollIntervalMs: 8 }).run(videoJob({}, { budget: { maxWallMs: 30 } }), {}), (e) => e.code === 'timeout.budget' && e.cancel?.ok === true && e.cancel.status === 202);
  await assert.rejects(createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, pollIntervalMs: 8, maxPollMs: 30 }).run(videoJob({}, { budget: { maxWallMs: 60000 } }), {}), (e) => e.code === 'timeout.budget' && e.cancel?.ok === true);
  assert.equal(server.requests.filter((r) => r.method === 'POST' && r.url === '/v1/code2video/jobs/c2v-slow/cancel').length, 2);
  await assert.rejects(createCode2VideoAsyncAdapter({ baseUrl: brokenCancel.baseUrl, pollIntervalMs: 8 }).run(videoJob({}, { budget: { maxWallMs: 30 } }), {}), (e) => e.code === 'timeout.budget' && e.cancel?.ok === false);
});

test('异常 Fail-Closed：外部 AbortSignal 取消触发 AbortError(infer.canceled) + 自动 /cancel；预中止零请求', async (t) => {
  const controller = new AbortController();
  const server = await listen((req, res) => {
    if (req.url.endsWith('/cancel')) return sendJson(res, 202, { jobId: 'c2v-ab', status: 'canceled' });
    if (req.method === 'POST') return sendJson(res, 200, { jobId: 'c2v-ab', status: 'queued' });
    queueMicrotask(() => controller.abort(new Error('caller-stop')));
    return sendJson(res, 200, { jobId: 'c2v-ab', status: 'running' });
  });
  t.after(server.close);
  const adapter = createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, pollIntervalMs: 5 });
  const preAborted = new AbortController(); preAborted.abort(new Error('already-aborted'));
  await assert.rejects(adapter.run(videoJob(), { signal: preAborted.signal }), (e) => e.name === 'AbortError' && e.code === 'infer.canceled');
  assert.equal(server.requests.length, 0);
  await assert.rejects(adapter.run(videoJob(), { signal: controller.signal }), (e) => e.name === 'AbortError' && e.code === 'infer.canceled' && e.cause?.message === 'caller-stop' && e.cancel?.ok === true);
  assert.equal(server.requests.at(-1).url, '/v1/code2video/jobs/c2v-ab/cancel');
});

test('异常 Fail-Closed：上游 failed/HTTP 500/跨源限制/超字节上限 映射登记错误码，allowedOrigins 跨源不泄鉴权', async (t) => {
  const cdn = await listen((req, res) => sendRaw(res, 200, Buffer.from('cdn-mp4'), { 'content-type': 'video/mp4' }));
  const server = await listen((req, res) => {
    if (req.url.endsWith('/cancel')) return sendJson(res, 202, {});
    if (req.method === 'GET' && req.url === '/files/big') return sendRaw(res, 200, Buffer.alloc(1024, 0x41), { 'content-type': 'video/mp4' });
    if (req.method === 'GET' && req.url.endsWith('/c2v-p500')) return sendJson(res, 500, { error: { message: 'poll-boom' } });
    const { mode, badId } = JSON.parse(req.body.toString('utf8')).params;
    if (mode === 'failed') return sendJson(res, 200, { jobId: 'c2v-f', status: 'failed', error: `${'E'.repeat(240)}\nsecret-tail` });
    if (mode === 'canceled') return sendJson(res, 200, { jobId: 'c2v-c', status: 'canceled' });
    if (mode === 'http500') return sendJson(res, 500, { error: { message: 'backend-500' } });
    if (mode === 'poll500') return sendJson(res, 200, { jobId: 'c2v-p500', status: 'running' });
    if (mode === 'big') return sendJson(res, 200, succeededRecord({ outputs: [{ role: 'video', url: '/files/big' }] }));
    if (mode === 'cdn') return sendJson(res, 200, succeededRecord({ outputs: [{ role: 'video', url: `${cdn.baseUrl}/v.mp4` }] }));
    return sendJson(res, 200, { jobId: badId ?? '..', status: 'queued' });
  });
  t.after(() => Promise.all([cdn.close(), server.close()]));
  const adapter = createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, apiKey: 'secret-k', pollIntervalMs: 5, maxResponseBytes: 512 });
  await assert.rejects(adapter.run(videoJob({ mode: 'failed' }), {}), (e) => e.code === 'failure.infer-backend' && !e.message.includes('secret-tail') && !e.message.includes('\n'));
  await assert.rejects(adapter.run(videoJob({ mode: 'canceled' }), {}), (e) => e.code === 'failure.infer-backend');
  await assert.rejects(adapter.run(videoJob({ mode: 'http500' }), {}), unreachable(/HTTP 500：backend-500/));
  await assert.rejects(adapter.run(videoJob({ mode: 'poll500' }), {}), (e) => e.code === 'env.infer-backend-unreachable' && e.cancel?.ok === true);
  for (const badId of ['..', '../admin', '..\\admin']) await assert.rejects(adapter.run(videoJob({ mode: 'bad-id', badId }), {}), unreachable(/缺合法 jobId/));
  await assert.rejects(adapter.run(videoJob({ mode: 'big' }), {}), unreachable(/超过上限 512/));
  await assert.rejects(adapter.run(videoJob({ mode: 'cdn' }), {}), unreachable(/未被允许/));
  const ok = await createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl, apiKey: 'secret-k', allowedOrigins: [new URL(cdn.baseUrl).origin] }).run(videoJob({ mode: 'cdn' }), {});
  assert.deepEqual([ok.outputs[1].bytes.toString(), cdn.requests[0].headers.authorization, server.requests.some((r) => /%2f|%5c|admin/i.test(r.url))], ['cdn-mp4', undefined, false]);
});

test('异常 Fail-Closed：succeeded 返回非法 film/3.0 manifest 时立抛 contract.bad-value，不拉取产出且不写 CAS', async (t) => {
  const cas = casFixture(t);
  let assetFetches = 0;
  const badManifests = [
    validManifest({ schema: 'film/1.0' }), validManifest({ id: 999 }),
    validManifest({ shots: [validManifest().shots[0], { ...validManifest().shots[1], id: 'shot-1' }] }),
    validManifest({ shots: [{ ...validManifest().shots[0], durationSec: -1 }] }),
    validManifest({ shots: [{ ...validManifest().shots[0], asset: { role: 'video', uri: '../escape.mp4', mime: 'video/mp4' } }] }),
  ];
  const server = await listen((req, res) => {
    if (req.url.startsWith('/files/')) { assetFetches += 1; return sendRaw(res, 200, Buffer.from('dirty')); }
    return sendJson(res, 200, succeededRecord({ manifest: badManifests[JSON.parse(req.body.toString('utf8')).params.idx], outputs: [{ role: 'video', url: '/files/0' }] }));
  });
  t.after(server.close);

  const client = createInferClient({ cas, adapters: [createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl })] });
  for (let idx = 0; idx < badManifests.length; idx += 1) {
    const job = videoJob({ idx }, { model: { id: `m-${idx}`, digest: digest('b') } });
    await assert.rejects(client.run(job), badValue(/.+/));
    assert.equal(cas.getLock(computeInferKey(job)), null);
  }
  assert.deepEqual([assetFetches, server.requests.some((r) => r.url.endsWith('/cancel'))], [0, false]);
});

test('回归：file:// 同长度覆写改变默认 Idempotency-Key，同字节重提一致且显式键优先', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-c2v-idem-')), file = join(dir, 'in.bin'), server = await listen((_, res) => sendJson(res, 200, succeededRecord()));
  t.after(async () => { await server.close(); rmSync(dir, { recursive: true, force: true }); });
  writeFileSync(file, 'AAAA');
  const adapter = createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl }), client = createInferClient({ cas: openInferCas(join(dir, 'cas')), adapters: [adapter] });
  const job = videoJob({ prompt: 'ink' }, { inputs: [{ role: 'ref', ref: { uri: pathToFileURL(file).href, bytes: 4, mime: 'text/plain' } }] });
  const r1 = await client.run(job);
  writeFileSync(file, 'BBBB');
  const [r2, r3, r4] = [await client.run(job), await adapter.run(job, { readInput: () => Buffer.from('AAAA') }), await adapter.run(videoJob({ idempotencyKey: 'fixed-k' }, { inputs: job.inputs }), { readInput: () => Buffer.from('BBBB') })];
  assert.notEqual(r1.detail.idempotencyKey, r2.detail.idempotencyKey);
  assert.deepEqual([r1.detail.idempotencyKey, r4.detail.idempotencyKey, r2.cacheHit, server.requests.map((r) => [r.headers['idempotency-key'], JSON.parse(r.body.toString('utf8')).idempotencyKey])], [r3.detail.idempotencyKey, 'fixed-k', false, [r1, r2, r3, r4].map((r) => [r.detail.idempotencyKey, r.detail.idempotencyKey])]);
});

test('回归：8 MiB 内联 base64 校验与物化不爆栈，非法 base64 仍抛 contract.bad-value', async (t) => {
  const bigBuf = Buffer.alloc(8 * 1024 * 1024), bigB64 = bigBuf.toString('base64');
  const bigManifest = validManifest({ shots: [{ id: 's-big', startSec: 0, durationSec: 1, asset: { role: 'still', data: bigB64, mime: 'image/png' } }] });
  assert.equal(validateCode2VideoManifest(bigManifest).shots[0].asset.data.length, bigB64.length);
  for (const bad of ['', 'AAA', 'AAAA==', 'AA=A', '====', 'AB==', 'AAB=', 'not!base64']) assert.throws(() => validateCode2VideoManifest(validManifest({ shots: [{ id: 's1', startSec: 0, durationSec: 1, asset: { role: 'still', data: bad, mime: 'image/png' } }] })), badValue(/base64/));
  const server = await listen((req, res) => sendJson(res, 200, succeededRecord(JSON.parse(req.body.toString('utf8')).params.bad ? { outputs: [{ role: 'video', data: 'AB==' }] } : { manifest: bigManifest, outputs: [{ role: 'video', data: bigB64, mime: 'video/mp4', bytes: bigBuf.length }] })));
  t.after(server.close);
  const adapter = createCode2VideoAsyncAdapter({ baseUrl: server.baseUrl });
  assert.equal((await adapter.run(videoJob({}), {})).outputs[1].bytes.length, bigBuf.length);
  await assert.rejects(adapter.run(videoJob({ bad: true }), {}), unreachable(/base64/));
});
