// 推理客户端：把作业校验、请求键、内容锁命中、适配器执行、物化进 CAS 与签发锁串起来，返回统一的 poolUsage。
// 用法：const client = createInferClient({ cas: openInferCas(dir), adapters: [createOpenAiAdapter({ baseUrl }), createAsyncMediaAdapter({ baseUrl })] });
//       const { lock, outputs, cacheHit, poolUsage } = await client.run(job, { lock, strictLock: true, adapter: 'openai', signal });
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../jobs/cache.mjs';
import { abortError, badValue, InferError } from './errors.mjs';
import { computeInferKey, INFER_LOCK_FORMAT, INFER_USAGE_UNITS, parseCasUri, sha256Hex, validateInferJob, validateInferLock, verifyInferLock } from './protocol.mjs';

const NEVER = new globalThis.AbortController().signal;
const ROLE = /^[a-z][a-z0-9-]*$/;
const MIME = /^[^\s/]+\/[^\s]+$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;
const isPlainObject = (value) => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};
const isBuffer = (bytes) => Buffer.isBuffer(bytes) || bytes instanceof Uint8Array;
const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

// 读一份输入引用：cas:// 从 CAS 读并核验 sha256 摘要，file:// 从本地读（协议已拒 UNC 与穿越，这里再拒非法路径与符号链接）；读回的字节数必须等于声明的 bytes。
function readInput(cas, ref) {
  let bytes;
  const casHex = parseCasUri(ref.uri);
  if (casHex) {
    if (!cas.has(ref.uri)) throw badValue(`输入 ${ref.uri} 不在 CAS 里。`);
    bytes = cas.read(ref.uri);
    if (sha256Hex(bytes) !== casHex) {
      throw new InferError('contract.infer-digest-mismatch', `CAS 输入 ${ref.uri} 的实际内容摘要与 URI 不一致。`, {
        hint: '缓存对象可能已被篡改或损坏，重新写入该输入后再运行。',
      });
    }
  } else {
    let file;
    try {
      file = fileURLToPath(ref.uri);
    } catch {
      throw badValue(`输入 ${ref.uri} 不是有效的本地文件 URI。`);
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) throw badValue(`输入 ${ref.uri} 不存在。`);
    if (!stat.isFile()) throw badValue(`输入 ${ref.uri} 不是普通文件（符号链接不算）。`);
    bytes = fs.readFileSync(file);
  }
  if (bytes.byteLength !== ref.bytes) throw badValue(`输入 ${ref.uri} 声明 ${ref.bytes} 字节，实际 ${bytes.byteLength} 字节。`);
  return bytes;
}

// 把锁登记的输出从 CAS 读回来并逐项核摘要与字节数；任何一项不在或不对就不是命中。
function loadOutputs(cas, lock) {
  const outputs = [];
  for (const { role, ref } of lock.outputs) {
    if (!cas.has(ref.uri)) return null;
    const bytes = cas.read(ref.uri);
    if (bytes.byteLength !== ref.bytes || sha256Hex(bytes) !== parseCasUri(ref.uri)) return null;
    outputs.push({ role, ref, bytes });
  }
  return outputs;
}

// 适配器的产出先过形状：outputs 非空、role 合法且不重复、bytes 是字节串；usage 的单位登记过、quantity 非负有限数、cacheHit 为 false。
function normalizeResult(result, adapter) {
  const shape = `{ outputs: [{ role, bytes, mime? }], usage: { unit, quantity, cacheHit: false } }`;
  if (!isPlainObject(result) || !Array.isArray(result.outputs) || result.outputs.length === 0) throw badValue(`适配器 ${adapter.id} 的 run 必须解析为 ${shape}。`);
  const roles = new Set();
  const outputs = result.outputs.map((output) => {
    const mimeOk = output?.mime === undefined || (typeof output.mime === 'string' && MIME.test(output.mime));
    if (!isPlainObject(output) || typeof output.role !== 'string' || !ROLE.test(output.role) || roles.has(output.role) || !isBuffer(output.bytes) || !mimeOk) {
      throw badValue(`适配器 ${adapter.id} 的 outputs 每项必须是 { role: 合法且不重复, bytes: Buffer, mime?: type/subtype }。`);
    }
    roles.add(output.role);
    return { role: output.role, bytes: Buffer.from(output.bytes), ...(output.mime !== undefined ? { mime: output.mime } : {}) };
  });
  const usage = result.usage;
  if (!isPlainObject(usage) || !INFER_USAGE_UNITS.includes(usage.unit) || !isAmount(usage.quantity) || usage.cacheHit !== false) {
    throw badValue(`适配器 ${adapter.id} 的 usage 必须是 { unit: ${INFER_USAGE_UNITS.join('、')} 之一, quantity: 非负数, cacheHit: false }。`);
  }
  if (result.weightsSha256 !== undefined && !DIGEST.test(result.weightsSha256)) throw badValue(`适配器 ${adapter.id} 的 weightsSha256 必须是 sha256: 加 64 位小写十六进制。`);
  return { outputs, unit: usage.unit, quantity: usage.quantity, weightsSha256: result.weightsSha256, detail: result.detail };
}

/**
 * 建一个推理客户端。cas 是 openInferCas 的返回值；adapters 是适配器数组（或以 id 为键的对象）；
 * defaultAdapter（id 或适配器）是没有适配器认领这个任务时的兜底。
 */
export function createInferClient({ cas, adapters, defaultAdapter } = {}) {
  for (const method of ['put', 'has', 'read', 'getLock', 'putLock']) {
    if (typeof cas?.[method] !== 'function') throw badValue(`cas 必须是 openInferCas 返回的对象（缺 ${method}）。`);
  }
  const list = Array.isArray(adapters) ? adapters : Object.values(adapters ?? {});
  if (list.length === 0) throw badValue('adapters 至少要有一个适配器。');
  const byId = new Map();
  for (const adapter of list) {
    const ok = typeof adapter?.id === 'string' && adapter.id !== '' && Array.isArray(adapter.tasks) && adapter.tasks.length > 0 && typeof adapter.run === 'function' &&
      typeof adapter.accelClass === 'string' && adapter.accelClass !== '' && typeof adapter.driverFingerprint === 'string' && adapter.driverFingerprint !== '';
    if (!ok) throw badValue('适配器要有 id、tasks、accelClass、driverFingerprint 与 run。');
    if (byId.has(adapter.id)) throw badValue(`适配器 id 重复：${adapter.id}。`);
    byId.set(adapter.id, adapter);
  }
  const defaultId = defaultAdapter === undefined ? null : typeof defaultAdapter === 'string' ? defaultAdapter : defaultAdapter?.id;
  if (defaultId !== null && !byId.has(defaultId)) throw badValue(`defaultAdapter ${String(defaultId)} 不在 adapters 里。`);
  // 显式指定的适配器先于查缓存校验：传错了立刻报错，不会因为命中而悄悄放过；没指定时按任务找认领的适配器，找不到交给 defaultAdapter。
  const explicitPick = (task, requested) => {
    const chosen = byId.get(typeof requested === 'string' ? requested : requested?.id);
    if (!chosen) throw badValue(`没有 id 为 ${String(requested)} 的适配器。`);
    if (!chosen.tasks.includes(task)) throw badValue(`适配器 ${chosen.id} 不执行 ${task}。`);
    return chosen;
  };
  const autoPick = (task) => list.find((adapter) => adapter.tasks.includes(task)) ?? (defaultId !== null ? byId.get(defaultId) : null);

  return Object.freeze({
    /**
     * 跑一个作业。有锁（传入的，或 CAS 里存的）且登记的输出都在、摘要都对：直接命中，不发请求，用量记 0。
     * 否则执行适配器、把产出物化进 CAS、与参考锁核对（strictLock 时不符即抛 contract.infer-digest-mismatch）、签发并落新锁。
     * 返回 { requestKey, lock, outputs: [{ role, ref, bytes }], cacheHit, poolUsage, drift?, detail? }。
     */
    async run(job, { lock: provided, strictLock = true, adapter: requested, signal } = {}) {
      validateInferJob(job);
      if (typeof strictLock !== 'boolean') throw badValue('strictLock 必须是布尔值。');
      if (requested !== undefined) explicitPick(job.task, requested);
      if (signal?.aborted) throw abortError(signal, NEVER); // 已中止的调用不碰缓存也不发请求
      const requestKey = computeInferKey(job);
      const started = process.hrtime.bigint();
      const wallMs = () => Number(process.hrtime.bigint() - started) / 1e6;
      if (provided !== undefined) {
        validateInferLock(provided);
        if (provided.requestKey !== requestKey) throw badValue('传入的内容锁与这个作业的请求键不一致。');
        if (provided.modelId !== job.model.id || provided.modelDigest !== job.model.digest || (provided.seed ?? null) !== (job.seed ?? null)) {
          throw new InferError('contract.infer-digest-mismatch', '传入的内容锁与作业的模型标识、摘要或种子不一致。', {
            hint: '确认内容锁是由同一模型与种子签发的，或重新运行推理生成新锁。',
          });
        }
      }
      // file:// 输入的实际内容指纹参与缓存查找键，避免本地文件原地等长改写后静默命中旧缓存。
      const fileBytes = new Map();
      const fileBindings = [];
      for (const input of job.inputs ?? []) {
        if (parseCasUri(input.ref.uri)) continue;
        const bytes = readInput(cas, input.ref);
        fileBytes.set(input.ref.uri, bytes);
        fileBindings.push({ role: input.role, uri: input.ref.uri, sha256: sha256Hex(bytes) });
      }
      const storageKey = fileBindings.length > 0
        ? `sha256:${sha256Hex(Buffer.from(canonicalJson({ requestKey, fileInputs: fileBindings }), 'utf8'))}`
        : requestKey;
      const reference = provided ?? cas.getLock(requestKey, { storageKey });

      const cached = reference ? loadOutputs(cas, reference) : null;
      if (cached) {
        return {
          requestKey, lock: reference, outputs: cached, cacheHit: true,
          poolUsage: [{ pool: 'infer', accelClass: reference.executor.accelClass, unit: reference.usage.unit, quantity: 0, wallMs: wallMs(), cacheHit: true }],
        };
      }

      const chosen = requested !== undefined ? explicitPick(job.task, requested) : autoPick(job.task);
      if (!chosen) throw new InferError('env.missing-tool', `没有配置能执行 ${job.task} 的适配器。`, { hint: '给 createInferClient 加一个 tasks 含这项任务的适配器，或设 defaultAdapter。' });
      const result = normalizeResult(await chosen.run(job, { signal, readInput: (ref) => fileBytes.get(ref.uri) ?? readInput(cas, ref) }), chosen);
      const outputs = result.outputs.map((output) => ({ role: output.role, ref: cas.put(output.bytes, output.mime ? { mime: output.mime } : {}), bytes: output.bytes }));
      let drift = reference ? verifyInferLock(reference, outputs, { strictLock }) : null;
      const lock = validateInferLock({
        format: INFER_LOCK_FORMAT,
        requestKey,
        modelId: job.model.id,
        modelDigest: job.model.digest,
        ...(result.weightsSha256 !== undefined && { weightsSha256: result.weightsSha256 }),
        ...(job.seed !== undefined && { seed: job.seed }),
        executor: { adapter: chosen.id, accelClass: chosen.accelClass, driverFingerprint: chosen.driverFingerprint },
        outputs: outputs.map(({ role, ref }) => ({ role, ref })),
        usage: { wallMs: wallMs(), unit: result.unit, quantity: result.quantity, cacheHit: false },
        createdAt: new Date().toISOString(),
      });
      let finalLock = lock;
      if (!reference) {
        const created = cas.putLock(lock, { createOnly: true, storageKey });
        if (!created) {
          const existing = cas.getLock(requestKey, { storageKey });
          if (existing) {
            drift = verifyInferLock(existing, outputs, { strictLock });
            if (drift.matched) finalLock = existing;
            else cas.putLock(lock, { storageKey });
          } else {
            cas.putLock(lock, { storageKey });
          }
        }
      } else {
        cas.putLock(lock, { storageKey });
      }
      return {
        requestKey, lock: finalLock, outputs, cacheHit: false,
        poolUsage: [{ pool: 'infer', accelClass: chosen.accelClass, unit: result.unit, quantity: result.quantity, wallMs: lock.usage.wallMs, cacheHit: false }],
        ...(drift && !drift.matched ? { drift: drift.mismatches } : {}),
        ...(result.detail !== undefined ? { detail: result.detail } : {}),
      };
    },
  });
}

export { createAsyncMediaAdapter } from './adapters/async-media.mjs';
export { createCode2VideoAsyncAdapter, probeEndpoint, reattachJob, toLedgerUsage, validateCode2VideoManifest } from './adapters/code2video-async.mjs';
export { createOpenAiAdapter } from './adapters/openai.mjs';
export { openInferCas } from './cache.mjs';
export { InferError } from './errors.mjs';
export { computeInferKey, validateInferJob, validateInferLock, verifyInferLock } from './protocol.mjs';
