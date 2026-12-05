// Code2Video 异步长任务适配器：Submit → Poll → Materialize 三段式，面向超长时异步视频生成端点。
// POST /v1/code2video/jobs 幂等提交（Header + body 双传 idempotencyKey）；GET /v1/code2video/jobs/:id 轮询；
// 超时、中止或中途出错时以独立 cancelTimeoutMs 发 POST /v1/code2video/jobs/:id/cancel 收尾；终态先严格校验 film/3.0 manifest。
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { badValue, InferError, unreachable } from '../errors.mjs';
import { computeInferKey, INFER_USAGE_UNITS, sha256Hex } from '../protocol.mjs';
import { checkBaseUrl, jsonHeaders, parseJson, request, wait, withBudget } from '../transport.mjs';

const TASKS = Object.freeze(['video-gen']);
const STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'canceled']);
const PENDING = new Set(['queued', 'running']);
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const ROLE_RE = /^[a-z][a-z0-9-]*$/;
const MIME_RE = /^[^\s/]+\/[^\s]+$/;
const CAS_URI_RE = /^cas:\/\/sha256\/[a-f0-9]{64}$/;
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i;
const IDEM_KEY_RE = /^[!-~](?:[ -~]{0,254}[!-~])?$/;
const BASE64_CHARS_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const isValidBase64 = (s) => typeof s === 'string' && s.length > 0 && s.length % 4 === 0 && BASE64_CHARS_RE.test(s)
  && (s.endsWith('==') ? 'AQgw'.includes(s[s.length - 3]) : s.endsWith('=') ? 'AEIMQUYcgkosw048'.includes(s[s.length - 2]) : true);
export const CODE2VIDEO_MANIFEST_SCHEMA = 'film/3.0';
export const CODE2VIDEO_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
export const CODE2VIDEO_CANCEL_TIMEOUT_MS = 2000;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const isInt = (v, min, max) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const hasCtrl = (s, ws = false) => [...s].some((ch) => ch.codePointAt(0) < (ws ? 0x21 : 0x20) || ch.codePointAt(0) === 0x7f);
const need = (ok, msg) => { if (!ok) throw badValue(msg); };
const proto = (ok, msg) => { if (!ok) throw unreachable(msg); };

function validateAssetUri(uri, at) {
  need(typeof uri === 'string' && uri.length > 0 && !hasCtrl(uri, true) && !uri.includes('\\'), `${at} 必须是不含空白、控制符或反斜杠的非空字符串。`);
  need(!uri.startsWith('//'), `${at} 不允许协议相对 URI。`);
  const scheme = SCHEME_RE.exec(uri)?.[1]?.toLowerCase();
  if (scheme) {
    need(scheme !== 'file', `${at} 严禁使用 file:// URI。`);
    if (scheme === 'cas') { need(CAS_URI_RE.test(uri), `${at} 不是合法的 cas://sha256/<64位小写hex> URI。`); return uri; }
    need(scheme === 'http' || scheme === 'https', `${at} 使用了不受支持的协议 ${scheme}:。`);
    let parsed;
    try { parsed = new URL(uri); } catch { throw badValue(`${at} 不是合法的 http(s) URL。`); }
    need((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== '', `${at} 不是合法的 http(s) URL。`);
    return uri;
  }
  const pathPart = uri.split(/[?#]/, 1)[0];
  need(!pathPart.startsWith('/') && !pathPart.split('/').includes('..'), `${at} 相对路径禁止绝对路径或 .. 目录穿越。`);
  for (let i = 0, decoded = pathPart, next; ; i += 1, decoded = next) {
    try { next = decodeURIComponent(decoded); } catch { throw badValue(`${at} 含非法百分号编码。`); }
    need(!hasCtrl(next) && !/^\s/.test(next) && !next.includes('\\') && !next.startsWith('/') && !SCHEME_RE.test(next) && !next.split('/').includes('..'), `${at} 相对路径禁止绝对路径、协议、.. 目录穿越或非法路径形态。`);
    if (next === decoded) return uri;
    need(i < 2, `${at} 含过多层百分号编码。`);
  }
}

/** 最小 Code2Video manifest → film/3.0 严格结构校验（Fail-Closed 抛 contract.bad-value），返回深度冻结的规范化对象。 */
export function validateCode2VideoManifest(raw) {
  need(isPlain(raw), 'manifest 必须是普通对象。');
  const { schema, id, fps, resolution, shots: rawShots } = raw;
  need(schema === CODE2VIDEO_MANIFEST_SCHEMA, `manifest.schema 必须严格等于 "${CODE2VIDEO_MANIFEST_SCHEMA}"。`);
  need(typeof id === 'string' && ID_RE.test(id), 'manifest.id 必须匹配 /^[a-z0-9][a-z0-9._-]{0,63}$/i。');
  need(isInt(fps, 1, 120), 'manifest.fps 必须是 1..120 的正整数。');
  need(isPlain(resolution), 'manifest.resolution 必须是普通对象。');
  const { width, height } = resolution;
  need(isInt(width, 64, 7680) && isInt(height, 64, 7680), 'manifest.resolution 的 width/height 须为 64..7680 正整数。');
  need(Array.isArray(rawShots) && rawShots.length >= 1 && rawShots.length <= 256, 'manifest.shots 必须是 1..256 项的非空数组。');
  const seenIds = new Set();
  const shots = Array.from({ length: rawShots.length }, (_, i) => {
    const shot = rawShots[i];
    const at = `manifest.shots[${i}]`;
    need(isPlain(shot), `${at} 必须是普通对象。`);
    const { id: shotId, startSec, durationSec, asset: rawAsset } = shot;
    need(typeof shotId === 'string' && ID_RE.test(shotId), `${at}.id 必须是合法非空标识。`);
    need(!seenIds.has(shotId), `${at}.id 重复：${shotId}。`);
    seenIds.add(shotId);
    need(isAmount(startSec), `${at}.startSec 必须是有限非负数。`);
    need(typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0 && Number.isFinite(startSec + durationSec), `${at}.durationSec 必须是大于 0 且不溢出的有限数。`);
    need(isPlain(rawAsset), `${at}.asset 必须是普通对象。`);
    const { role, uri, data, mime } = rawAsset;
    need(typeof role === 'string' && ROLE_RE.test(role), `${at}.asset.role 必须是合法角色标识。`);
    need(typeof mime === 'string' && MIME_RE.test(mime), `${at}.asset.mime 必须是合法 MIME 类型。`);
    const hasUri = uri !== undefined;
    need(hasUri !== (data !== undefined), `${at}.asset 必须且只能提供 uri 或 data 之一。`);
    if (!hasUri) need(isValidBase64(data), `${at}.asset.data 必须是合法非空 base64 字符串。`);
    const asset = Object.freeze(hasUri ? { role, uri: validateAssetUri(uri, `${at}.asset.uri`), mime } : { role, data, mime });
    return Object.freeze({ id: shotId, startSec: startSec === 0 ? 0 : startSec, durationSec, asset });
  });
  return Object.freeze({ schema, id, fps, resolution: Object.freeze({ width, height }), shots: Object.freeze(shots) });
}
export const assertCode2VideoManifest = validateCode2VideoManifest;

function readRecord(bytes, what, expectId = null) {
  const record = parseJson(bytes, what);
  const jobId = record?.jobId;
  proto(isPlain(record) && typeof jobId === 'string' && jobId !== '' && jobId !== '.' && jobId !== '..' && !/[\\/]/.test(jobId) && !hasCtrl(jobId, true) && STATUSES.includes(record.status), `${what} 回的记录缺合法 jobId，或 status 不在 ${STATUSES.join('、')} 里。`);
  proto(expectId === null || jobId === expectId, `${what} 回的 jobId 与请求的不一致。`);
  return record;
}

function safeErrorSummary(raw) {
  const text = typeof raw === 'string' ? raw : (isPlain(raw) && typeof raw.message === 'string' ? raw.message : '');
  const clean = [...text].map((ch) => (ch.codePointAt(0) < 0x20 || ch.codePointAt(0) === 0x7f ? ' ' : ch)).join('').replace(/\s+/g, ' ').trim();
  return clean ? `：${clean.slice(0, 200)}` : '';
}

function explicitIdempotencyKey(job) {
  if (!isPlain(job.params) || !Object.hasOwn(job.params, 'idempotencyKey') || job.params.idempotencyKey === undefined) return null;
  const key = job.params.idempotencyKey;
  need(typeof key === 'string' && IDEM_KEY_RE.test(key), 'job.params.idempotencyKey 必须是非空单行 ASCII 字符串（≤ 256 字符）。');
  return key;
}

async function materialize(adapter, record, idempotencyKey, signal) {
  const manifest = assertCode2VideoManifest(record.manifest);
  const usage = record.usage;
  proto(isPlain(usage) && INFER_USAGE_UNITS.includes(usage.unit) && isAmount(usage.quantity), `succeeded 的作业记录缺 usage（unit 须是 ${INFER_USAGE_UNITS.join('、')} 之一，quantity 须是非负数）。`);
  proto(record.outputs === undefined || Array.isArray(record.outputs), 'succeeded 的作业记录 outputs 必须是数组。');
  const outputs = [{ role: 'film-manifest', bytes: Buffer.from(JSON.stringify(manifest), 'utf8'), mime: 'application/json' }];
  const roles = new Set(['film-manifest']);
  for (const [index, output] of (record.outputs ?? []).entries()) {
    const at = `outputs[${index}]`;
    proto(isPlain(output) && typeof output.role === 'string' && ROLE_RE.test(output.role) && !roles.has(output.role), `succeeded 的作业记录 ${at} role 非法或重复。`);
    proto(output.mime === undefined || (typeof output.mime === 'string' && MIME_RE.test(output.mime)), `${at}.mime 不是合法 MIME 类型。`);
    let mime = output.mime ?? null;
    const hasData = output.data !== undefined;
    proto(hasData !== (output.url !== undefined), `${at} 必须且只能提供 data 或 url 之一。`);
    let bytes;
    if (hasData) {
      proto(isValidBase64(output.data), `${at}.data 必须是合法非空 base64。`);
      bytes = Buffer.from(output.data, 'base64');
      proto(bytes.length <= adapter.maxResponseBytes, `${at}.data 解码后超过上限 ${adapter.maxResponseBytes} 字节。`);
    } else {
      proto(typeof output.url === 'string' && output.url !== '', `${at}.url 必须是非空字符串。`);
      let targetUrl;
      try { targetUrl = new URL(output.url, `${adapter.baseUrl}/`); } catch { throw unreachable(`${at}.url 不是合法 URL。`); }
      proto(targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:', `${at}.url 不是 http(s) 地址。`);
      const sameOrigin = targetUrl.origin === adapter.baseOrigin;
      proto(sameOrigin || adapter.allowedOrigins.has(targetUrl.origin), `${at}.url 的源 ${targetUrl.origin} 未被允许。`);
      const headers = sameOrigin && adapter.headers.authorization ? { authorization: adapter.headers.authorization } : undefined;
      const fetched = await request(adapter.fetchImpl, targetUrl.href, { headers, signal, maxBytes: adapter.maxResponseBytes, what: at });
      bytes = fetched.bytes;
      const ct = fetched.headers.get('content-type')?.split(';')[0]?.trim() || null;
      mime ??= ct && MIME_RE.test(ct) ? ct : null;
    }
    proto(output.bytes === undefined || (Number.isSafeInteger(output.bytes) && output.bytes === bytes.length), `${at} 声明 ${output.bytes} 字节，实际 ${bytes.length} 字节。`);
    roles.add(output.role);
    outputs.push({ role: output.role, bytes, ...(mime ? { mime } : {}) });
  }
  return { outputs, usage: { unit: usage.unit, quantity: usage.quantity, cacheHit: false }, detail: { jobId: record.jobId, idempotencyKey, filmSchema: manifest.schema, shotCount: manifest.shots.length } };
}

async function submit(adapter, job, explicitKey, baseKey, { signal, readInput }) {
  const inputs = [], digests = [];
  for (const input of job.inputs ?? []) {
    need(typeof readInput === 'function', '含 inputs 的作业需要 readInput 回调。');
    const bytes = Buffer.from(await readInput(input.ref));
    const mime = input.ref?.mime ?? null;
    inputs.push({ role: input.role, mime, bytes: bytes.length, data: bytes.toString('base64') });
    if (explicitKey === null) digests.push({ role: input.role, mime, sha256: sha256Hex(bytes) });
  }
  const idempotencyKey = explicitKey ?? (digests.length === 0 ? baseKey : `sha256:${sha256Hex(Buffer.from(JSON.stringify({ requestKey: baseKey, inputs: digests }), 'utf8'))}`);
  const body = JSON.stringify({ idempotencyKey, task: job.task, model: job.model, params: job.params, ...(job.seed !== undefined && { seed: job.seed }), inputs });
  const { bytes } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/code2video/jobs`, { method: 'POST', headers: { ...adapter.headers, 'Idempotency-Key': idempotencyKey }, body, signal, maxBytes: adapter.maxResponseBytes, what: '提交 Code2Video 作业' });
  return { idempotencyKey, record: readRecord(bytes, '提交 Code2Video 作业') };
}

async function poll(adapter, jobId, signal) {
  for (;;) {
    await wait(adapter.pollIntervalMs, signal);
    const { bytes } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/code2video/jobs/${encodeURIComponent(jobId)}`, { headers: adapter.headers, signal, maxBytes: adapter.maxResponseBytes, what: '轮询 Code2Video 作业' });
    const record = readRecord(bytes, '轮询 Code2Video 作业', jobId);
    if (!PENDING.has(record.status)) return record;
  }
}

async function cancel(adapter, jobId) {
  try {
    const { status } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/code2video/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', headers: adapter.headers, signal: globalThis.AbortSignal.timeout(adapter.cancelTimeoutMs), maxBytes: adapter.maxResponseBytes, what: '取消 Code2Video 作业' });
    return { ok: true, status };
  } catch (error) { return { ok: false, message: error.message }; }
}

async function execute(adapter, job, explicitKey, baseKey, state, context) {
  const { idempotencyKey, record: submitted } = await submit(adapter, job, explicitKey, baseKey, context);
  state.jobId = submitted.jobId;
  const record = PENDING.has(submitted.status) ? await poll(adapter, submitted.jobId, context.signal) : submitted;
  state.terminal = true;
  if (record.status === 'failed' || record.status === 'canceled') throw new InferError('failure.infer-backend', `后端把作业判为 ${record.status}${safeErrorSummary(record.error)}。`, { hint: '检查后端日志与请求参数后重试。' });
  return materialize(adapter, record, idempotencyKey, context.signal);
}

/** Code2Video 异步长任务适配器：兼容 createInferClient，严格校验 film/3.0 manifest。 */
export function createCode2VideoAsyncAdapter({
  baseUrl, apiKey, id = 'code2video-async', accelClass = 'remote-async', driverFingerprint = 'code2video-async/0.1',
  pollIntervalMs = 1000, maxPollMs = 4 * 3600 * 1000, maxResponseBytes = CODE2VIDEO_MAX_RESPONSE_BYTES,
  cancelTimeoutMs = CODE2VIDEO_CANCEL_TIMEOUT_MS, allowedOrigins = [], fetchImpl = globalThis.fetch,
} = {}) {
  const normalizedBaseUrl = checkBaseUrl(baseUrl);
  need(apiKey === undefined || (typeof apiKey === 'string' && apiKey !== ''), 'apiKey 必须是非空字符串。');
  for (const [k, v] of [['id', id], ['accelClass', accelClass], ['driverFingerprint', driverFingerprint]]) need(typeof v === 'string' && v !== '', `${k} 必须是非空字符串。`);
  for (const [k, v] of [['pollIntervalMs', pollIntervalMs], ['maxPollMs', maxPollMs], ['maxResponseBytes', maxResponseBytes], ['cancelTimeoutMs', cancelTimeoutMs]]) need(Number.isSafeInteger(v) && v >= 1, `${k} 必须是正安全整数。`);
  need(Array.isArray(allowedOrigins), 'allowedOrigins 必须是 http(s) origin 字符串数组。');
  const originSet = new Set(Array.from({ length: allowedOrigins.length }, (_, i) => {
    const o = allowedOrigins[i];
    let p;
    try { p = typeof o === 'string' ? new URL(o) : null; } catch { p = null; }
    need(p && (p.protocol === 'http:' || p.protocol === 'https:') && o === p.origin, `allowedOrigins 含非法 origin：${String(o)}。`);
    return p.origin;
  }));
  need(typeof fetchImpl === 'function', 'fetchImpl 必须是函数。');
  const adapter = { baseUrl: normalizedBaseUrl, baseOrigin: new URL(normalizedBaseUrl).origin, headers: jsonHeaders(apiKey), allowedOrigins: originSet, fetchImpl, maxResponseBytes, pollIntervalMs, maxPollMs, cancelTimeoutMs };
  return Object.freeze({
    id, tasks: TASKS, accelClass, driverFingerprint,
    async run(job, { signal, readInput } = {}) {
      need(isPlain(job) && TASKS.includes(job.task), `适配器 ${id} 不执行 ${job?.task ?? '未知任务'}。`);
      need(job.budget === undefined || isPlain(job.budget), 'job.budget 必须是普通对象。');
      const rawWallMs = job.budget?.maxWallMs;
      need(rawWallMs === undefined || (Number.isSafeInteger(rawWallMs) && rawWallMs >= 1), 'budget.maxWallMs 必须是正安全整数。');
      const explicitKey = explicitIdempotencyKey(job);
      const baseKey = explicitKey === null ? computeInferKey(job) : null;
      const wallBudgetMs = rawWallMs === undefined ? adapter.maxPollMs : Math.min(rawWallMs, adapter.maxPollMs);
      const state = { jobId: null, terminal: false };
      try { return await withBudget(wallBudgetMs, signal, (combined) => execute(adapter, job, explicitKey, baseKey, state, { signal: combined, readInput })); }
      catch (error) { if (state.jobId !== null && !state.terminal) error.cancel = await cancel(adapter, state.jobId); throw error; }
    },
  });
}
