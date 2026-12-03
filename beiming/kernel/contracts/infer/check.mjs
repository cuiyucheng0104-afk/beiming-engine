// 异步推理契约（infer-job/0.1、infer-lock/0.1）的判定函数：每条不变量一个，照 CONTRACT.md 第 4 节写。
// 只对结构合法的对象负责（validate.mjs 先过 schema 再跑这里）；不归它管的格式返回空数组。
import { createHash } from 'node:crypto';

const on = (format, fn) => (obj) => (obj?.format === format ? fn(obj) : []);

// 5.2 规范化 JSON：无空白，对象键按 UTF-16 码元序升序，数组保持原顺序，-0 写 -0；写不成确定 JSON 的值直接出错。
function canonical(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('params 含非有限数。');
    return Object.is(value, -0) ? '-0' : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, canonical).join(',')}]`;
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw new TypeError('params 含不是 JSON 的值。');
}

// 5.1 请求键：seed 缺省按 null，inputs 缺省按 []，inputs 保持原顺序，model 原样。
function requestKey(job) {
  const text = canonical({ task: job.task, model: job.model, determinism: job.determinism, seed: job.seed ?? null, params: job.params, inputs: job.inputs ?? [] });
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
}

// 5.3 file:// 引用：主机段只认空串或 localhost；路径逐段解码后不得是 . 或 ..，也不得含反斜杠或空字节。
function fileUriProblems(uri, at) {
  const rest = uri.slice('file://'.length);
  const slash = rest.indexOf('/');
  const host = slash < 0 ? rest : rest.slice(0, slash);
  const problems = [];
  if (host !== '' && host.toLowerCase() !== 'localhost') problems.push(`${at} 带主机段 ${host}（UNC）。`);
  const query = rest.search(/[?#]/);
  const tail = query < 0 ? rest : rest.slice(0, query);
  for (const raw of (slash < 0 ? '' : tail.slice(slash)).split('/')) {
    let segment;
    try {
      segment = decodeURIComponent(raw);
    } catch {
      problems.push(`${at} 路径段 ${raw} 解不开。`);
      continue;
    }
    if (segment === '.' || segment === '..') problems.push(`${at} 路径含 ${segment} 段。`);
    if (/[\/\\\0]/.test(segment)) problems.push(`${at} 路径段解码后含斜杠、反斜杠或空字节。`);
  }
  return problems;
}

const duplicates = (values) => values.filter((value, index) => values.indexOf(value) !== index);

const checks = {
  IJ1: on('infer-job/0.1', (job) => (job.inputs ?? []).flatMap((input, index) =>
    input.ref.uri.startsWith('file://') ? fileUriProblems(input.ref.uri, `inputs[${index}].ref.uri`) : [])),
  IJ2: on('infer-job/0.1', (job) => {
    if (job.idempotencyKey === undefined) return [];
    const want = requestKey(job);
    return job.idempotencyKey === want ? [] : [`idempotencyKey ${job.idempotencyKey} 与按 5.1 派生的请求键 ${want} 不一致。`];
  }),
  IJ3: on('infer-job/0.1', (job) => duplicates((job.inputs ?? []).map((input) => input.role)).map((role) => `inputs 里 role 重复：${role}。`)),
  IL1: on('infer-lock/0.1', (lock) => duplicates(lock.outputs.map((output) => output.role)).map((role) => `outputs 里 role 重复：${role}。`)),
  IL2: on('infer-lock/0.1', (lock) => (lock.usage.cacheHit && (lock.usage.wallMs !== 0 || lock.usage.quantity !== 0)
    ? ['usage.cacheHit 为 true 时 wallMs 与 quantity 必须都是 0。'] : [])),
  IL3: on('infer-lock/0.1', (lock) => {
    const ms = Date.parse(lock.createdAt);
    const withoutMillis = (text) => text.replace(/\.\d{1,3}Z$/, 'Z');
    return Number.isNaN(ms) || withoutMillis(new Date(ms).toISOString()) !== withoutMillis(lock.createdAt)
      ? [`createdAt 不是真实存在的 UTC 时刻：${lock.createdAt}。`] : [];
  }),
};

export { checks };
