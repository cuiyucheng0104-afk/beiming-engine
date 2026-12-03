// 异步媒体推理适配器：Submit → Poll → Materialize 三段式，对接异步作业端点（图、视频、音效、降噪、放大）。
// POST /v1/infer/jobs 提交；GET /v1/infer/jobs/:id 轮询，提交即 succeeded 的走内联快路；中止或出错时 POST /v1/infer/jobs/:id/cancel 给后端收尾。
// 产出先内联（base64）或按 url 拉成内存字节，物化进 CAS 由 beiming/infer/index.mjs 做。端点协议见 beiming/infer/README.md。
import { badValue, InferError, unreachable } from '../errors.mjs';
import { INFER_USAGE_UNITS } from '../protocol.mjs';
import { checkBaseUrl, jsonHeaders, parseJson, request, wait, withBudget } from '../transport.mjs';

const TASKS = Object.freeze(['image-gen', 'video-gen', 'audio-sfx', 'denoise', 'upscale']);
const STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'canceled']);
const PENDING = new Set(['queued', 'running']);
export const ASYNC_MEDIA_MAX_RESPONSE_BYTES = 64 * 1024 * 1024;
export const ASYNC_MEDIA_CANCEL_TIMEOUT_MS = 2000;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// 读一份作业记录：jobId 与 status 必须齐，status 只认登记过的五种；不合协议就当后端不可达。
function readRecord(bytes, what, expectId = null) {
  const record = parseJson(bytes, what);
  if (!isPlainObject(record) || typeof record.jobId !== 'string' || record.jobId === '' || !STATUSES.includes(record.status)) {
    throw unreachable(`${what} 回的记录缺 jobId，或 status 不在 ${STATUSES.join('、')} 里。`);
  }
  if (expectId !== null && record.jobId !== expectId) throw unreachable(`${what} 回的 jobId 与请求的不一致。`);
  return record;
}

// 把 succeeded 记录的 outputs 落成字节：data 是 base64，否则按 url（相对 baseUrl 或绝对 http(s)）拉取；声明的 bytes 与实际不符当协议不符。
async function materialize(adapter, record, signal) {
  if (!Array.isArray(record.outputs) || record.outputs.length === 0) throw unreachable('succeeded 的作业记录没有 outputs。');
  const usage = record.usage;
  if (!isPlainObject(usage) || !INFER_USAGE_UNITS.includes(usage.unit) || !isAmount(usage.quantity)) {
    throw unreachable(`succeeded 的作业记录缺 usage（unit 须是 ${INFER_USAGE_UNITS.join('、')} 之一，quantity 须是非负数）。`);
  }
  const outputs = [];
  for (const [index, output] of record.outputs.entries()) {
    const at = `outputs[${index}]`;
    if (!isPlainObject(output) || typeof output.role !== 'string' || output.role === '') throw unreachable(`succeeded 的作业记录 ${at} 缺 role。`);
    let bytes;
    let mime = typeof output.mime === 'string' && output.mime !== '' ? output.mime : null;
    if (typeof output.data === 'string') {
      bytes = Buffer.from(output.data, 'base64');
    } else if (typeof output.url === 'string' && output.url !== '') {
      let targetUrl;
      try {
        targetUrl = new URL(output.url, `${adapter.baseUrl}/`);
      } catch {
        throw unreachable(`${at}.url 不是合法 URL。`);
      }
      if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') throw unreachable(`${at}.url 不是 http(s) 地址。`);
      const sameOrigin = targetUrl.origin === new URL(adapter.baseUrl).origin;
      const headers = sameOrigin && adapter.headers.authorization ? { authorization: adapter.headers.authorization } : undefined;
      const fetched = await request(adapter.fetchImpl, targetUrl.href, { headers, signal, maxBytes: adapter.maxResponseBytes, what: at });
      bytes = fetched.bytes;
      mime ??= fetched.headers.get('content-type')?.split(';')[0]?.trim() || null;
    } else {
      throw unreachable(`${at} 既没有 data 也没有 url。`);
    }
    if (output.bytes !== undefined && output.bytes !== bytes.length) throw unreachable(`${at} 声明 ${output.bytes} 字节，实际 ${bytes.length} 字节。`);
    outputs.push({ role: output.role, bytes, ...(mime ? { mime } : {}) });
  }
  return { outputs, usage: { unit: usage.unit, quantity: usage.quantity, cacheHit: false }, detail: { jobId: record.jobId } };
}

async function submit(adapter, job, { signal, readInput }) {
  const inputs = [];
  for (const input of job.inputs ?? []) {
    const bytes = Buffer.from(await readInput(input.ref));
    inputs.push({ role: input.role, mime: input.ref.mime ?? null, bytes: bytes.length, data: bytes.toString('base64') });
  }
  const body = JSON.stringify({ task: job.task, model: job.model, params: job.params, ...(job.seed !== undefined && { seed: job.seed }), inputs });
  const { bytes } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/infer/jobs`, { method: 'POST', headers: adapter.headers, body, signal, maxBytes: adapter.maxResponseBytes, what: '提交作业' });
  return readRecord(bytes, '提交作业');
}

// 按 pollIntervalMs 轮询到终态为止；等待与请求都受 signal 约束。
async function poll(adapter, jobId, signal) {
  for (;;) {
    await wait(adapter.pollIntervalMs, signal);
    const { bytes } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/infer/jobs/${encodeURIComponent(jobId)}`, { headers: adapter.headers, signal, maxBytes: adapter.maxResponseBytes, what: '轮询作业' });
    const record = readRecord(bytes, '轮询作业', jobId);
    if (!PENDING.has(record.status)) return record;
  }
}

// 通知后端收尾：用独立的短时限信号，不跟着已经中止的信号走；结果记在 { ok, status | message } 上，不盖住原始的失败原因。
async function cancel(adapter, jobId) {
  try {
    const { status } = await request(adapter.fetchImpl, `${adapter.baseUrl}/v1/infer/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: 'POST', headers: adapter.headers, signal: AbortSignal.timeout(adapter.cancelTimeoutMs), maxBytes: adapter.maxResponseBytes, what: '取消作业',
    });
    return { ok: true, status };
  } catch (error) {
    return { ok: false, message: error.message };
  }
}

// 提交、（必要时）轮询、物化。state 记 jobId 与是否已见终态：作业还挂着的失败由 run 去取消。
async function execute(adapter, job, state, context) {
  const submitted = await submit(adapter, job, context);
  state.jobId = submitted.jobId;
  const record = PENDING.has(submitted.status) ? await poll(adapter, submitted.jobId, context.signal) : submitted;
  state.terminal = true;
  if (record.status === 'failed' || record.status === 'canceled') {
    const why = typeof record.error === 'string' && record.error !== '' ? `：${record.error.slice(0, 200)}` : '';
    throw new InferError('failure.infer-backend', `后端把作业判为 ${record.status}${why}。`, { hint: '看后端日志；参数不被模型接受时改 params。' });
  }
  return materialize(adapter, record, context.signal);
}

/**
 * 异步媒体适配器：baseUrl 形如 https://<主机>[:<端口>]（不带 /v1）。返回 { id, tasks, accelClass, driverFingerprint, run }，
 * run 解析为 { outputs: [{ role, bytes, mime? }], usage: { unit, quantity, cacheHit: false }, detail }；
 * 作业还挂着时失败（中止、超时、轮询出错）会先向端点发 cancel，结果挂在错误的 cancel 属性上。
 */
export function createAsyncMediaAdapter({
  baseUrl, apiKey, accelClass = 'remote-async', driverFingerprint = 'async-media/0.1', pollIntervalMs = 200,
  maxResponseBytes = ASYNC_MEDIA_MAX_RESPONSE_BYTES, cancelTimeoutMs = ASYNC_MEDIA_CANCEL_TIMEOUT_MS, fetchImpl = globalThis.fetch,
} = {}) {
  const adapter = { baseUrl: checkBaseUrl(baseUrl), headers: jsonHeaders(apiKey), fetchImpl, maxResponseBytes, pollIntervalMs, cancelTimeoutMs };
  if (apiKey !== undefined && (typeof apiKey !== 'string' || apiKey === '')) throw badValue('apiKey 必须是非空字符串。');
  for (const [name, value] of [['accelClass', accelClass], ['driverFingerprint', driverFingerprint]]) {
    if (typeof value !== 'string' || value === '') throw badValue(`${name} 必须是非空字符串。`);
  }
  for (const [name, value] of [['maxResponseBytes', maxResponseBytes], ['pollIntervalMs', pollIntervalMs], ['cancelTimeoutMs', cancelTimeoutMs]]) {
    if (!Number.isSafeInteger(value) || value < 1) throw badValue(`${name} 必须是正安全整数。`);
  }
  if (typeof fetchImpl !== 'function') throw badValue('fetchImpl 必须是函数。');
  return Object.freeze({
    id: 'async-media',
    tasks: TASKS,
    accelClass,
    driverFingerprint,
    async run(job, { signal, readInput } = {}) {
      if (!TASKS.includes(job.task)) throw badValue(`适配器 async-media 不执行 ${job.task}。`);
      const state = { jobId: null, terminal: false };
      try {
        return await withBudget(job.budget.maxWallMs, signal, (combined) => execute(adapter, job, state, { signal: combined, readInput }));
      } catch (error) {
        if (state.jobId !== null && !state.terminal) error.cancel = await cancel(adapter, state.jobId);
        throw error;
      }
    },
  });
}
