// 推理适配器共用的出口：墙钟预算包住一次调用、带字节上限的 HTTP 读取，以及把网络层的失败翻成登记过的错误码。
import { setTimeout as sleep } from 'node:timers/promises';
import { abortError, badValue, InferError, unreachable } from './errors.mjs';

const MAX_TIMER_MS = 2 ** 31 - 1; // setTimeout 的上限（约 24.8 天），再大的预算也只能按这个设
const NEVER = new AbortController().signal;

/**
 * 用 budget.maxWallMs 与调用方的 signal 一起约束 fn：任一先触发就中止传给 fn 的合成信号。
 * fn 因中止而失败时翻成 timeout.budget（预算先到）或 AbortError（调用方先中止）；其他错误原样抛。计时器不 unref，做完即清。
 */
export async function withBudget(maxWallMs, signal, fn) {
  if (!Number.isSafeInteger(maxWallMs) || maxWallMs < 1) throw badValue('budget.maxWallMs 必须是正安全整数。');
  if (signal?.aborted) throw abortError(signal, NEVER);
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(new Error('推理预算用尽。')), Math.min(maxWallMs, MAX_TIMER_MS));
  const combined = signal ? AbortSignal.any([signal, budget.signal]) : budget.signal;
  try {
    return await fn(combined);
  } catch (error) {
    if (combined.aborted) throw abortError(combined, budget.signal);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** 可中止的等待：signal 中止时立即以 AbortError 结束，计时器随之清掉。 */
export const wait = (ms, signal) => sleep(ms, undefined, { signal });

const describe = (error) => error?.cause?.code ?? error?.code ?? error?.message ?? String(error);
// 错误响应的正文只摘一小段：JSON 取 error.message，否则取前 200 个字符
function detail(bytes) {
  const text = Buffer.from(bytes).toString('utf8').trim();
  if (!text) return '空正文';
  try {
    const body = JSON.parse(text);
    const message = body?.error?.message ?? body?.message ?? (typeof body?.error === 'string' ? body.error : null);
    return message ? String(message).slice(0, 200) : `JSON：${text.slice(0, 200)}`;
  } catch {
    return text.slice(0, 200);
  }
}

// 响应体最多读 maxBytes 字节：先看 Content-Length，再边读边数；超了就停，不把整段读进内存。中止的失败原样抛，由 withBudget 分类。
async function readBytes(response, maxBytes, what) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw unreachable(`${what} 声明 ${declared} 字节，超过上限 ${maxBytes} 字节。`);
  }
  if (!response.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) throw unreachable(`${what} 超过上限 ${maxBytes} 字节。`);
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * 一次 HTTP 请求，返回 { status, headers, bytes }。连不上、非 2xx、超过字节上限都翻成 env.infer-backend-unreachable；
 * signal 中止导致的失败不包装，留给 withBudget 翻成 timeout.budget 或 AbortError。
 */
export async function request(fetchImpl, url, { method = 'GET', headers, body, signal, maxBytes, what }) {
  let response;
  try {
    response = await fetchImpl(url, { method, headers, body, signal, redirect: 'error' });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw unreachable(`${what} 连不上：${describe(error)}`, '确认 baseUrl 与网络；异步作业重提前先查后端是否已收下上一次提交。');
  }
  let bytes;
  try {
    bytes = await readBytes(response, maxBytes, what);
  } catch (error) {
    if (signal?.aborted || error instanceof InferError) throw error;
    throw unreachable(`${what} 读取响应体中断：${describe(error)}`, '确认后端连接稳定后重试。');
  }
  if (!response.ok) throw unreachable(`${what} 回了 HTTP ${response.status}：${detail(bytes)}`);
  return { status: response.status, headers: response.headers, bytes };
}

export const jsonHeaders = (apiKey) => ({ 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) });

export function parseJson(bytes, what) {
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw unreachable(`${what} 回的不是 JSON。`);
  }
}

export function checkBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw badValue(`baseUrl 不是合法的 URL：${baseUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badValue('baseUrl 必须是 http 或 https 地址。');
  if (url.search || url.hash) throw badValue('baseUrl 不得带查询串或片段。');
  return url.href.replace(/\/+$/, '');
}
