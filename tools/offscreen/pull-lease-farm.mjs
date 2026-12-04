// 北冥仓库 · 离屏出片 · pull-lease/0.1 分布式切片调度与工作节点客户端（WP3）：
// 复用 beiming/jobs/pull-lease.mjs、createLocalPullQueue 与 createLocalFsCas，实现无状态抢单、心跳续租、超时回收重派、坏节点 Fail-Closed 隔离与 CAS 摘要核验。
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath, URL } from 'node:url';
import {
  PULL_LEASE_FORMAT, PullLeaseError, JobInterfaceError,
  createLocalFsCas, createLocalPullQueue, createPullLeaseClient, createPullLeaseHandler,
  describeError, exitCodeOf, httpStatusOf, isRegisteredCode,
} from '../../beiming/jobs/index.mjs';
import { CliError } from '../lib/cli.mjs';

const ROOT = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const OFFSCREEN_CLI = path.join(ROOT, 'engine', 'offscreen', 'cli.mjs');
const FARM_CLI = path.join(ROOT, 'tools', 'offscreen', 'farm.mjs');
const STITCHABLE_SHARD = '--render-stitchable-shard';
const SEGMENT = /^[A-Za-z0-9_-]{1,128}$/;
const WORKER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const BEARER = /^Bearer\s+(\S+)$/i;
const DEFAULT_MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_POLL_MS = 300;
const DEFAULT_MAX_WORKER_FAILURES = 3;

const pad = (n) => String(n).padStart(6, '0');
const sha256Text = (s) => createHash('sha256').update(String(s), 'utf8').digest();
const okEnv = (data) => ({ format: PULL_LEASE_FORMAT, ok: true, data });
const errEnv = (code, message) => ({ format: PULL_LEASE_FORMAT, ok: false, exitCode: exitCodeOf(code), error: { code, message } });

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const onAbort = () => { clearTimeout(t); resolve(); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  t.unref?.();
  signal?.addEventListener('abort', onAbort, { once: true });
});

const sha256File = (filePath) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  const s = fs.createReadStream(filePath);
  s.on('data', (c) => h.update(c));
  s.once('error', reject);
  s.once('end', () => resolve(h.digest('hex')));
});

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed || res.headersSent) return;
  const payload = `${JSON.stringify(body)}\n`;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', ...extraHeaders });
  res.end(payload);
}

function verifyBearer(req, expectedDigest) {
  if (!expectedDigest) return true;
  const match = BEARER.exec(typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '');
  return Boolean(match && timingSafeEqual(sha256Text(match[1]), expectedDigest));
}

/** 校验作品相对路径落在仓库 root 之内（拒绝对路径、..、NUL 与越界符号链接）。 */
export function resolveSafeWorkPath(root, workRel) {
  if (typeof workRel !== 'string' || !workRel.trim() || workRel.includes('\0') || path.isAbsolute(workRel)) {
    throw new CliError('contract.bad-path', `非法作品路径：${String(workRel)}`, null);
  }
  const realRoot = fs.realpathSync(root);
  const inside = (p) => { const r = path.relative(realRoot, p); return Boolean(r && r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)); };
  const candidate = path.resolve(realRoot, workRel);
  if (!inside(candidate)) throw new CliError('contract.bad-path', `作品路径越出仓库根：${workRel}`, null);
  let realTarget;
  try { realTarget = fs.realpathSync(candidate); } catch { throw new CliError('contract.bad-path', `作品文件不存在：${workRel}`, null); }
  if (!inside(realTarget) || !fs.statSync(realTarget).isFile()) throw new CliError('contract.bad-path', `作品符号链接越界或非普通文件：${workRel}`, null);
  return realTarget;
}

export function assertShardId(shardId) {
  if (typeof shardId !== 'string' || !SEGMENT.test(shardId)) throw new JobInterfaceError('contract.bad-path', `非法切片标识：${String(shardId)}`, { status: 422 });
  return shardId;
}

export function assertWorkerId(workerId) {
  if (typeof workerId !== 'string' || !WORKER_ID_RE.test(workerId)) throw new JobInterfaceError('usage.bad-argument', `非法 workerId：${String(workerId)}`, { status: 400 });
  return workerId;
}

/** 队列守卫层（Fail-Closed）：连续失败/过期达阈值隔离节点；complete 前核验帧段与 CAS 摘要，不符则拒收重派。 */
export function createFarmQueueGuard(queue, { cas, maxWorkerFailures = DEFAULT_MAX_WORKER_FAILURES, onQuarantine = null, onReap = null } = {}) {
  const activeLeases = new Map();
  const consecutiveFailures = new Map();
  const quarantined = new Set();
  const strike = (workerId, reason) => {
    if (!workerId) return;
    const count = (consecutiveFailures.get(workerId) ?? 0) + 1;
    consecutiveFailures.set(workerId, count);
    if (count >= maxWorkerFailures && !quarantined.has(workerId)) {
      quarantined.add(workerId);
      onQuarantine?.({ workerId, failures: count, reason });
    }
  };
  async function reapAndPenalize() {
    const res = await queue.reapExpiredLeases();
    for (const entry of res.reaped) {
      const meta = activeLeases.get(entry.leaseId);
      activeLeases.delete(entry.leaseId);
      if (meta) { strike(meta.workerId, 'lease-expired'); onReap?.({ ...entry, workerId: meta.workerId, shardId: meta.shardId }); }
    }
    return res;
  }
  return Object.freeze({
    isQuarantined: (w) => quarantined.has(w),
    quarantinedWorkers: () => [...quarantined],
    getActiveLease: (id) => activeLeases.get(id) ?? null,
    reapExpiredLeases: reapAndPenalize,
    enqueue: (env) => queue.enqueue(env),
    getJob: (id) => queue.getJob(id),
    listJobs: (o) => queue.listJobs(o),
    async claim(params) {
      assertWorkerId(params?.workerId);
      await reapAndPenalize();
      if (quarantined.has(params.workerId)) throw new JobInterfaceError('auth.policy-denied', `工作节点 ${params.workerId} 连续异常，已被隔离。`, { status: 403 });
      const lease = await queue.claim(params);
      if (lease) {
        const p = lease.envelope?.payload ?? {};
        activeLeases.set(lease.leaseId, { jobId: lease.jobId, workerId: lease.workerId, shardId: p.shardId, from: p.from, to: p.to });
      }
      return lease;
    },
    async heartbeat(leaseId, opts) {
      await reapAndPenalize();
      const meta = activeLeases.get(leaseId);
      if (meta && quarantined.has(meta.workerId)) throw new JobInterfaceError('auth.policy-denied', `工作节点 ${meta.workerId} 已被隔离，拒绝续租。`, { status: 403 });
      return queue.heartbeat(leaseId, opts);
    },
    async complete(leaseId, outcome) {
      await reapAndPenalize();
      const meta = activeLeases.get(leaseId);
      if (meta && quarantined.has(meta.workerId)) throw new JobInterfaceError('auth.policy-denied', `工作节点 ${meta.workerId} 已被隔离，拒绝提交。`, { status: 403 });
      if (meta) {
        const enc = outcome?.encode;
        const badShape = !outcome || typeof outcome !== 'object' || outcome.from !== meta.from || outcome.to !== meta.to
          || outcome.frames !== meta.to - meta.from || !HEX64.test(String(outcome.sha256 || ''))
          || typeof outcome.artifactUri !== 'string' || !enc || typeof enc !== 'object' || typeof enc.encoder !== 'string';
        let casStat = null;
        if (!badShape) { try { casStat = await cas.stat(outcome.artifactUri); } catch { casStat = null; } }
        if (badShape || !casStat || casStat.sha256 !== outcome.sha256 || casStat.bytes <= 0) {
          const reason = badShape ? '切片结果字段与租约规格不符' : '切片产物在 CAS 中缺失或摘要不符';
          activeLeases.delete(leaseId);
          strike(meta.workerId, reason);
          try { await queue.fail(leaseId, { code: 'contract.delivery-mismatch', message: reason }, { retryable: true }); } catch { /* ignore */ }
          throw new JobInterfaceError('contract.delivery-mismatch', `${reason}，已拒收并回收重派。`, { status: 422 });
        }
      }
      const snap = await queue.complete(leaseId, outcome);
      if (meta) { activeLeases.delete(leaseId); consecutiveFailures.set(meta.workerId, 0); }
      return snap;
    },
    async fail(leaseId, error, opts) {
      const meta = activeLeases.get(leaseId);
      const snap = await queue.fail(leaseId, error, opts);
      if (meta) { activeLeases.delete(leaseId); strike(meta.workerId, error?.code || error?.message || 'failed'); }
      return snap;
    },
  });
}

/** 协调器 HTTP 服务：/pull-lease/v0.1/* 委托 pull-lease.mjs，/farm/v0.1/artifacts/:shardId 流式入 CAS，/farm/v0.1/status 查状态。 */
export async function createPullLeaseFarmServer({
  queueDir = null, casDir, host = '127.0.0.1', port = 0, authToken = randomBytes(24).toString('hex'),
  defaultLeaseMs = DEFAULT_LEASE_MS, maxAttempts = 2, maxWorkerFailures = DEFAULT_MAX_WORKER_FAILURES,
  maxArtifactBytes = DEFAULT_MAX_ARTIFACT_BYTES, localityGroup = 'local', clock = () => Date.now(),
  onQuarantine = null, onReap = null,
} = {}) {
  if (!casDir) throw new JobInterfaceError('usage.bad-argument', 'casDir 不能为空。');
  const cas = createLocalFsCas(casDir, { clock });
  const guardedQueue = createFarmQueueGuard(createLocalPullQueue(queueDir, { clock, defaultLeaseMs, maxAttempts }), { cas, maxWorkerFailures, onQuarantine, onReap });
  const pullLeaseHandler = createPullLeaseHandler({ queue: guardedQueue, authToken });
  const expectedTokenDigest = authToken ? sha256Text(authToken) : null;
  let totalShards = 0;

  async function handleArtifactUpload(req, res, shardId) {
    assertShardId(shardId);
    await guardedQueue.reapExpiredLeases();
    const leaseId = typeof req.headers['x-lease-id'] === 'string' ? req.headers['x-lease-id'].trim() : '';
    const active = guardedQueue.getActiveLease(leaseId);
    if (!active || active.shardId !== shardId) throw new JobInterfaceError('busy.lease-expired', `上传切片 ${shardId} 的租约无效或已过期。`, { status: 409 });
    if (guardedQueue.isQuarantined(active.workerId)) throw new JobInterfaceError('auth.policy-denied', `工作节点 ${active.workerId} 已被隔离，拒绝上传。`, { status: 403 });
    const expectedSha = typeof req.headers['x-shard-sha256'] === 'string' ? req.headers['x-shard-sha256'].trim().toLowerCase() : null;
    if (expectedSha !== null && !HEX64.test(expectedSha)) throw new JobInterfaceError('usage.bad-argument', 'x-shard-sha256 必须是 64 位小写 hex。', { status: 400 });
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxArtifactBytes) throw new JobInterfaceError('contract.over-budget', `切片体积超上限 ${maxArtifactBytes}。`, { status: 413 });
    let received = 0;
    const bounded = Readable.from((async function* () {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if ((received += buf.length) > maxArtifactBytes) throw new JobInterfaceError('contract.over-budget', `切片体积超上限 ${maxArtifactBytes}。`, { status: 413 });
        yield buf;
      }
    })());
    const stored = await cas.put(bounded, { mime: 'video/mp4', localityGroup });
    if (stored.bytes <= 0) throw new JobInterfaceError('contract.delivery-mismatch', `切片 ${shardId} 上传为空文件。`, { status: 422 });
    if (expectedSha && stored.sha256 !== expectedSha) throw new JobInterfaceError('contract.delivery-mismatch', `切片 ${shardId} 传输摘要不符。`, { status: 422 });
    sendJson(res, 200, okEnv(stored));
  }

  const server = http.createServer(async (req, res) => {
    try {
      let pathname;
      try { pathname = new URL(req.url ?? '/', 'http://localhost').pathname; } catch { return sendJson(res, 400, errEnv('usage.bad-argument', '请求路径非法。')); }
      if (pathname.startsWith('/pull-lease/v0.1/')) return await pullLeaseHandler(req, res);
      if (!verifyBearer(req, expectedTokenDigest)) return sendJson(res, 403, errEnv('auth.policy-denied', '缺少或错误的 Bearer 令牌。'), { connection: 'close' });
      if (pathname === '/farm/v0.1/status') {
        if (req.method !== 'GET') return sendJson(res, 405, errEnv('usage.bad-argument', '只接受 GET。'), { allow: 'GET' });
        await guardedQueue.reapExpiredLeases();
        const jobs = await guardedQueue.listJobs();
        const c = { total: totalShards || jobs.length, queued: 0, leased: 0, succeeded: 0, failed: 0 };
        for (const j of jobs) c[j.state] = (c[j.state] ?? 0) + 1;
        return sendJson(res, 200, okEnv({ ...c, done: c.total > 0 && c.succeeded + c.failed >= c.total, quarantinedWorkers: guardedQueue.quarantinedWorkers() }));
      }
      if (pathname.startsWith('/farm/v0.1/artifacts/')) {
        if (req.method !== 'PUT') return sendJson(res, 405, errEnv('usage.bad-argument', '只接受 PUT。'), { allow: 'PUT' });
        let shardId;
        try { shardId = decodeURIComponent(pathname.slice('/farm/v0.1/artifacts/'.length)); } catch { return sendJson(res, 400, errEnv('usage.bad-argument', '切片标识编码非法。')); }
        return await handleArtifactUpload(req, res, shardId);
      }
      sendJson(res, 404, errEnv('usage.bad-argument', `未知路径：${pathname}`));
    } catch (error) {
      const known = error instanceof JobInterfaceError && isRegisteredCode(error.code);
      const code = known ? error.code : 'usage.bad-argument';
      const status = known && Number.isInteger(error.status) ? error.status : (known ? httpStatusOf(code) : 500);
      if (status === 413) res.once('finish', () => req.destroy());
      const closeHdr = (!req.readableEnded || status === 403 || status === 413) ? { connection: 'close' } : {};
      sendJson(res, status, errEnv(code, known ? error.message : '服务端处理失败。'), closeHdr);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); resolve(); }); });
  const addr = server.address();
  const url = `http://${addr.family === 'IPv6' ? `[${addr.address}]` : addr.address}:${addr.port}`;
  let closing = null;
  const close = () => (closing ??= new Promise((resolve, reject) => { server.closeIdleConnections?.(); server.close((e) => (e ? reject(e) : resolve())); server.closeAllConnections?.(); }));
  return Object.freeze({ server, url, port: addr.port, authToken, cas, queue: guardedQueue, setTotalShards: (n) => { totalShards = n; }, close });
}

/** 协调器入队、轮询回收过期租约、按原切片序物化 CAS 产物并核验摘要。 */
export async function schedulePullLeaseShards({
  server, shards, basePayload, runId = randomBytes(6).toString('hex'), pool = 'offscreen', lane = 'render',
  capsRequired = ['webgpu'], localityGroup = 'local', leaseMs = DEFAULT_LEASE_MS, retries = 1,
  pollMs = DEFAULT_POLL_MS, farmTimeoutMs = null, workDir, signal = null, hasLiveWorkers = null, onShardDone = null,
}) {
  server.setTotalShards(shards.length);
  const jobIds = [];
  for (let i = 0; i < shards.length; i++) {
    const [from, to] = shards[i];
    const shardId = `shard-${pad(from)}-${pad(to)}`;
    const enq = await server.queue.enqueue({
      idempotencyKey: `${runId}:${shardId}`, pool, lane, capsRequired, localityGroup,
      maxWallMs: Math.max(leaseMs * 4, 600_000), maxAttempts: retries + 1,
      payload: { ...basePayload, shardIndex: i, shardId, from, to },
    });
    jobIds.push({ index: i, jobId: enq.jobId, from, to, shardId });
  }
  const deadline = farmTimeoutMs ? Date.now() + farmTimeoutMs : Infinity;
  const results = new Array(shards.length);
  for (;;) {
    if (signal?.aborted) throw new CliError('signal.sigint', '协调器已中止。', null);
    await server.queue.reapExpiredLeases();
    let pending = 0, leased = 0;
    const unfinished = [];
    for (const item of jobIds) {
      if (results[item.index]) continue;
      const snap = await server.queue.getJob(item.jobId);
      if (snap.state === 'succeeded') {
        const out = snap.outcome;
        const target = path.join(workDir, `${item.shardId}.mp4`);
        await server.cas.materializeLocal(out.artifactUri, target);
        const actualSha = await sha256File(target);
        if (actualSha !== out.sha256) throw new CliError('contract.delivery-mismatch', `切片 ${item.from}:${item.to} 物化摘要不符`, null);
        results[item.index] = {
          ok: true, from: item.from, to: item.to, file: target, frames: out.frames, seconds: out.seconds, renderFps: out.renderFps,
          encode: out.encode, adapter: out.adapter ?? null, workerId: out.workerId ?? null, sha256: actualSha, frameHashes: out.frameHashes ?? null, attempts: snap.attempt,
        };
        onShardDone?.(results[item.index], item.index);
      } else if (snap.state === 'failed') {
        results[item.index] = {
          ok: false, from: item.from, to: item.to, file: path.join(workDir, `${item.shardId}.mp4`), attempts: snap.attempt,
          error: { code: snap.lastError?.code || 'failure.shard', message: snap.lastError?.message || `切片 ${item.from}:${item.to} 渲染失败` },
        };
        onShardDone?.(results[item.index], item.index);
      } else { pending++; if (snap.state === 'leased') leased++; unfinished.push({ item, snap }); }
    }
    if (pending === 0) break;
    if (hasLiveWorkers && !hasLiveWorkers() && leased === 0) {
      for (const { item, snap } of unfinished) {
        results[item.index] = {
          ok: false, from: item.from, to: item.to, file: path.join(workDir, `${item.shardId}.mp4`), attempts: snap.attempt,
          error: { code: snap.lastError?.code || 'failure.shard', message: snap.lastError?.message || `所有本地工作节点已退出，切片 ${item.from}:${item.to} 未完成` },
        };
        onShardDone?.(results[item.index], item.index);
      }
      break;
    }
    if (Date.now() > deadline) throw new CliError('timeout.budget', `pull-lease 切片调度超时（剩余 ${pending}/${shards.length} 片）`, '确认工作节点在线或调大 --farm-timeout-ms');
    await sleep(pollMs, signal);
  }
  return results;
}

function uploadFileHttp({ url, authToken, leaseId, sha256, filePath, timeoutMs = 60_000, signal }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const mod = parsed.protocol === 'https:' ? https : http;
    const headers = { 'content-type': 'video/mp4', 'content-length': String(fs.statSync(filePath).size), 'x-lease-id': leaseId, 'x-shard-sha256': sha256, ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) };
    const read = fs.createReadStream(filePath);
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      read.destroy();
      if (err) { req.destroy(); reject(err); } else resolve(val);
    };
    const req = mod.request(parsed, { method: 'PUT', headers, timeout: timeoutMs, signal }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.once('error', (err) => finish(err));
      res.once('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch { /* ignore */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && json?.ok) return finish(null, json.data);
        const code = isRegisteredCode(json?.error?.code) ? json.error.code : 'failure.source-worker';
        finish(new PullLeaseError(code, json?.error?.message || `上传切片失败（HTTP ${res.statusCode}）`, { status: res.statusCode ?? 500 }));
      });
    });
    req.once('timeout', () => finish(new Error(`上传超时（>${timeoutMs}ms）`)));
    read.once('error', (err) => finish(err));
    req.once('error', (err) => finish(err));
    read.pipe(req);
  });
}

async function fetchStatus({ baseUrl, authToken, timeoutMs = 10_000 }) {
  const res = await fetch(`${baseUrl}/farm/v0.1/status`, { headers: { accept: 'application/json', ...(authToken ? { authorization: `Bearer ${authToken}` } : {}) }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) { await res.body?.cancel?.().catch(() => {}); return null; }
  const json = await res.json();
  return json?.ok ? json.data : null;
}

const parseEnvelope = (text) => {
  const s = String(text || '').trim();
  for (const cand of [s, s.slice(s.indexOf('{')), s.split('\n').reverse().find((l) => l.trim().startsWith('{')) ?? '']) {
    try { const j = JSON.parse(cand); if (j && 'exitCode' in j && 'ok' in j) return j; } catch { /* next */ }
  }
  return null;
};

/** 默认离屏渲染子进程执行器：跨节点无状态调用本机 engine/offscreen/cli.mjs。 */
export function createOffscreenSubprocessExecutor({ root = ROOT, daemonOverride = null, socketOverride = null } = {}) {
  const realRoot = fs.realpathSync(root);
  return async function executeOffscreenShard(payload, { outFile, signal }) {
    if (signal?.aborted) throw new JobInterfaceError('busy.lease-expired', '租约已失效，已中止渲染子进程。');
    const safeWork = resolveSafeWorkPath(realRoot, payload.work);
    const entry = payload.stitchable ? [FARM_CLI, STITCHABLE_SHARD] : [OFFSCREEN_CLI];
    const daemon = payload.stitchable ? 'off' : (daemonOverride ?? payload.daemon ?? 'off');
    const socket = payload.stitchable ? null : (socketOverride ?? payload.socket ?? null);
    const daemonArgs = daemon && daemon !== 'off' ? ['--daemon', daemon, ...(socket ? ['--socket', socket] : [])] : (payload.stitchable ? ['--daemon', 'off'] : []);
    const argv = [
      ...entry, 'render', path.relative(realRoot, safeWork).split(path.sep).join('/'),
      '--out', outFile, '--frames', `${payload.from}:${payload.to}`, '--size', payload.size, '--fps', String(payload.fps),
      '--inflight', String(payload.inflight), '--mode', payload.mode, '--encoder', payload.encoder, ...daemonArgs,
      ...(payload.pixFmt ? ['--pix-fmt', payload.pixFmt] : []), '--crf', String(payload.crf), '--cq', String(payload.cq),
      '--qp', String(payload.qp), '--preset', payload.preset, ...(payload.query ? ['--query', payload.query] : []),
      '--gop', String(payload.gop), '--timescale', String(payload.timescale), '--frame-hashes', 'on', '--json',
    ];
    const r = await new Promise((resolve) => {
      let stdout = '', stderr = '';
      const child = spawn(process.execPath, argv, { cwd: realRoot, windowsHide: true });
      const onAbort = () => { try { child.kill('SIGKILL'); } catch { /* exited */ } };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8192); });
      const done = (res) => { signal?.removeEventListener('abort', onAbort); resolve(res); };
      child.once('error', (err) => done({ code: null, stdout, stderr: `${stderr}${err.message}` }));
      child.once('close', (code) => done({ code: code ?? 1, stdout, stderr }));
    });
    if (signal?.aborted) throw new JobInterfaceError('busy.lease-expired', '租约已失效，已中止渲染子进程。');
    if (r.code !== 0 || !fs.existsSync(outFile)) {
      const tail = String(r.stderr || '').trim().split('\n').slice(-3).join(' / ');
      throw new JobInterfaceError(r.code === 3 ? 'env.missing-tool' : 'failure.source-worker', `切片 ${payload.from}:${payload.to} 渲染失败（退出码 ${r.code}）：${tail}`);
    }
    const env = parseEnvelope(r.stdout);
    if (!env?.ok) throw new JobInterfaceError('failure.source-worker', `切片 ${payload.from}:${payload.to} 缺少成功信封。`);
    const d = env.data;
    if (d.frames !== payload.to - payload.from) throw new JobInterfaceError('contract.delivery-mismatch', `切片 ${payload.from}:${payload.to} 帧数 ${d.frames} ≠ ${payload.to - payload.from}。`);
    return {
      frames: d.frames, seconds: d.seconds, renderFps: d.renderFps,
      encode: { encoder: d.encoder, mode: d.mode, pixFmt: d.pixFmt, cq: d.cq ?? null, qp: d.qp ?? null },
      adapter: d.adapter ?? null, frameHashes: d.frameHashes ?? null,
    };
  };
}

/** pull-lease 工作节点主循环：抢单 → 定时心跳续租 → 流式上传 CAS → complete/fail，异常达阈值 Fail-Closed 退出。 */
export async function runPullLeaseWorker({
  baseUrl, authToken = null,
  workerId = `w-${os.hostname().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16) || 'node'}-${process.pid}-${randomBytes(3).toString('hex')}`,
  pools = ['offscreen'], lanes = ['render'], caps = ['webgpu'], localityGroup = 'local',
  leaseMs = DEFAULT_LEASE_MS, heartbeatMs = Math.max(500, Math.floor(leaseMs / 3)),
  pollMs = DEFAULT_POLL_MS, idleExitMs = 15_000, maxConsecutiveFailures = DEFAULT_MAX_WORKER_FAILURES,
  uploadTimeoutMs = 120_000, requestTimeoutMs = 15_000, workDir = null,
  executor = createOffscreenSubprocessExecutor(), signal = null, onEvent = null,
}) {
  assertWorkerId(workerId);
  const client = createPullLeaseClient({ baseUrl, authToken, workerId, timeoutMs: requestTimeoutMs });
  const tempBase = workDir ? path.resolve(workDir) : os.tmpdir();
  fs.mkdirSync(tempBase, { recursive: true });
  const scratchDir = fs.mkdtempSync(path.join(tempBase, '.offscreen-worker-'));
  let completed = 0, failed = 0, consecutive = 0, quarantined = false, idleSince = null, lastError = null;
  try {
    for (;;) {
      if (signal?.aborted) break;
      let lease;
      try { lease = await client.claim({ pools, lanes, caps, localityGroup, leaseMs }); }
      catch (err) {
        if (err instanceof PullLeaseError && err.code === 'auth.policy-denied') {
          if (!/隔离/.test(err.message)) throw err;
          quarantined = true; lastError = { code: err.code, message: err.message }; onEvent?.({ type: 'quarantined', workerId, message: err.message }); break;
        }
        const st = await fetchStatus({ baseUrl: client.baseUrl, authToken, timeoutMs: requestTimeoutMs }).catch(() => null);
        if (st?.done || (!st && completed > 0)) break;
        throw err;
      }
      if (!lease) {
        const st = await fetchStatus({ baseUrl: client.baseUrl, authToken, timeoutMs: requestTimeoutMs }).catch(() => null);
        if (st?.done || (!st && completed > 0)) break;
        if (idleSince === null) idleSince = Date.now();
        if (idleExitMs > 0 && Date.now() - idleSince >= idleExitMs) break;
        await sleep(pollMs, signal); continue;
      }
      idleSince = null;
      const payload = lease.envelope?.payload ?? {};
      const shardId = assertShardId(payload.shardId || `shard-${pad(payload.from)}-${pad(payload.to)}`);
      const outFile = path.join(scratchDir, `${shardId}-${lease.attempt}.mp4`);
      const leaseAbort = new AbortController();
      const onOuterAbort = () => leaseAbort.abort();
      signal?.addEventListener('abort', onOuterAbort, { once: true });
      let leaseLost = false, hbInFlight = false;
      const startedAt = Date.now();
      const hbTimer = setInterval(async () => {
        if (hbInFlight || leaseAbort.signal.aborted) return;
        hbInFlight = true;
        try {
          await client.heartbeat(lease.leaseId, { progress: { shardId, elapsedMs: Date.now() - startedAt, state: 'rendering' }, extendMs: leaseMs });
          onEvent?.({ type: 'heartbeat', workerId, shardId, leaseId: lease.leaseId });
        } catch (err) {
          if (err instanceof PullLeaseError && (err.code === 'busy.lease-expired' || err.code === 'auth.policy-denied')) {
            leaseLost = true; if (err.code === 'auth.policy-denied') quarantined = true; leaseAbort.abort();
          }
        } finally { hbInFlight = false; }
      }, heartbeatMs);
      hbTimer.unref?.();
      onEvent?.({ type: 'claimed', workerId, shardId, attempt: lease.attempt, leaseId: lease.leaseId });
      try {
        const result = await executor(payload, { outFile, lease, signal: leaseAbort.signal });
        if (leaseLost || leaseAbort.signal.aborted) throw new PullLeaseError('busy.lease-expired', '渲染期间租约已失效。');
        const sha256 = await sha256File(outFile);
        const uploaded = await uploadFileHttp({ url: `${client.baseUrl}/farm/v0.1/artifacts/${encodeURIComponent(shardId)}`, authToken, leaseId: lease.leaseId, sha256, filePath: outFile, timeoutMs: uploadTimeoutMs, signal: leaseAbort.signal });
        await client.complete(lease.leaseId, {
          shardIndex: payload.shardIndex, shardId, from: payload.from, to: payload.to,
          frames: result.frames, seconds: result.seconds, renderFps: result.renderFps, encode: result.encode,
          adapter: result.adapter ?? null, frameHashes: result.frameHashes ?? null, sha256, artifactUri: uploaded.uri, workerId,
        });
        completed++; consecutive = 0;
        onEvent?.({ type: 'completed', workerId, shardId, frames: result.frames, seconds: result.seconds });
      } catch (err) {
        failed++; consecutive++;
        lastError = { code: err?.code ?? 'failure.source-worker', message: String(err?.message ?? err) };
        const isLost = leaseLost || (err instanceof PullLeaseError && err.code === 'busy.lease-expired');
        if (!isLost) {
          try { await client.fail(lease.leaseId, describeError(err), { retryable: true }); }
          catch (failErr) { if (failErr instanceof PullLeaseError && failErr.code === 'auth.policy-denied') quarantined = true; }
        }
        onEvent?.({ type: 'failed', workerId, shardId, code: lastError.code, message: lastError.message });
        if (String(err?.code || '').startsWith('env.') || quarantined || consecutive >= maxConsecutiveFailures) break;
      } finally {
        clearInterval(hbTimer);
        signal?.removeEventListener('abort', onOuterAbort);
        try { fs.rmSync(outFile, { force: true }); } catch { /* ignore */ }
      }
    }
  } finally {
    try { fs.rmSync(scratchDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  return { workerId, completed, failed, quarantined, lastError };
}
