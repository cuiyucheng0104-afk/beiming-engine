// 作业控制面的三个可替换接口与本地零运维默认实现。只用 Node 内置模块和本组件的磁盘工具，不导入协议层（beiming/api）：
//   JobStore       createFsJobStore(dataDir)              片子修订与作业记录：films/<id>.json、jobs/<jobId>.json；乐观并发控制，修订号或轮次对不上就拒且不动盘
//   ArtifactStore  createLocalFsCas(casDir, options)      内容寻址产物库：cas://sha256/<64 位小写 hex>；流式摘要、原子落盘、硬链接零拷贝、按最近访问回收
//   QueueDriver    createLocalPullQueue(queueDir, options) 无状态拉取租约队列：幂等入队、租约心跳、超时自动回队、迟到提交拒收
// 错误一律是 JobInterfaceError，code 只取 errors.json 登记过的码；方法全是 async，便于换成远端实现而调用方不改。
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from './cache.mjs';
import { isPlainObject, withFileLock } from './ledger.mjs';
import { atomicWrite } from './workspace.mjs';

const REGISTRY = JSON.parse(fs.readFileSync(new URL('../kernel/contracts/errors/errors.json', import.meta.url), 'utf8'));
const REGISTERED = new Set(REGISTRY.codes.map((entry) => entry.code));
const HTTP_BY_PREFIX = { 'usage.': 400, 'auth.': 403, 'contract.': 422, 'busy.': 409, 'env.': 503, 'timeout.': 504, 'failure.': 500 };

export const isRegisteredCode = (code) => typeof code === 'string' && REGISTERED.has(code);
/** 错误码对到的退出码：照 errors.json 的前缀表 */
export const exitCodeOf = (code) => REGISTRY.prefixes.find((entry) => code.startsWith(entry.prefix)).exitCode;
/** 错误码对到的 HTTP 状态：照信封层（beiming/api/envelope.mjs）的前缀表 */
export const httpStatusOf = (code) => HTTP_BY_PREFIX[Object.keys(HTTP_BY_PREFIX).find((prefix) => code.startsWith(prefix))] ?? 500;

/** 控制面接口的错误：code 是登记过的码，其余字段（latestRev、status 这类）原样挂在错误上 */
export class JobInterfaceError extends Error {
  constructor(code, message, details = {}) {
    if (!isRegisteredCode(code)) throw new TypeError(`错误码 ${code} 没有登记。`);
    super(message, { cause: details.cause });
    this.name = 'JobInterfaceError';
    this.code = code;
    const { cause, ...rest } = details;
    Object.assign(this, rest);
  }
}
const bad = (message, details) => new JobInterfaceError('usage.bad-argument', message, details);
const badPath = (message) => new JobInterfaceError('contract.bad-path', message);
const need = (ok, message) => { if (!ok) throw bad(message); };
const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
const stringList = (value) => Array.isArray(value) && value.every(nonEmpty);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const pathArgument = (value, name) => need(typeof value === 'string' && value.trim() !== '' && !value.includes('\0'), `${name} 必须是非空字符串路径。`);
const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

// 数据必须是纯 JSON 值：函数、undefined、非有限数和循环引用在这里拒；回来的是排好键序的副本，之后的逐字段比较不受键序影响。
function canonical(value, what) {
  try {
    return JSON.parse(canonicalJson(value));
  } catch (error) {
    throw bad(`${what}必须是纯 JSON 值：${error.message}`, { cause: error });
  }
}

const parseJson = (text, file) => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} 不是合法 JSON：${error.message}`, { cause: error });
  }
};

// 读一个普通文件：open 带 O_NOFOLLOW，打开后再核一次类型（lstat 与 open 之间可能被换成链接）。
function readRegular(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (!fs.fstatSync(fd).isFile()) throw badPath(`${file} 不是普通文件。`);
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// 从 root 到 file 已存在的每一级合不合要求：中间必须是真实目录，末级按 mustBe（file、dir、any）；碰到符号链接或类型不对交回 false。
function chainOk(root, file, mustBe) {
  const relative = path.relative(root, path.resolve(file));
  if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  const segments = relative.split(path.sep);
  let current = root;
  return segments.every((segment, index) => {
    current = path.join(current, segment);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return true;
    if (stat.isSymbolicLink()) return false;
    if (index < segments.length - 1) return stat.isDirectory();
    return mustBe === 'any' || (mustBe === 'dir' ? stat.isDirectory() : stat.isFile());
  });
}
const regular = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
const clockNow = (clock) => {
  const now = Number(clock());
  need(Number.isSafeInteger(now), 'clock() 必须返回安全整数毫秒。');
  return now;
};

// 标识符只收 1 到 64 位字母、数字、下划线与连字符，首位是字母或数字：没有路径分隔符和点，杜绝路径穿越；
// 再挡掉 Windows 的保留设备名（带扩展名也保留），三个平台口径一致。
const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i;
export function checkId(id, what = '标识符') {
  need(typeof id === 'string' && ID_PATTERN.test(id) && !RESERVED.test(id), `${what}不合规则：只能是 1 到 64 位字母、数字、下划线或连字符，首位是字母或数字（收到 ${JSON.stringify(id)}）。`);
  return id;
}

// 执行失败的原因统一成 { code, message }：Error 取它的 code 与 message，字符串当 message；认不出形状的拒收。
export function describeError(error) {
  if (error instanceof Error) return { code: typeof error.code === 'string' ? error.code : null, message: error.message || error.name };
  if (typeof error === 'string') return { code: null, message: error };
  need(isPlainObject(error) && typeof error.message === 'string' && (error.code === undefined || error.code === null || typeof error.code === 'string'), '失败原因必须是 Error、字符串或 { code, message } 对象。');
  return { code: error.code ?? null, message: error.message };
}

const JOB_STATES = new Set(['queued', 'running', 'succeeded', 'failed', 'canceled', 'stopped']);
const checkRev = (rev, name) => need(Number.isSafeInteger(rev) && rev >= (name === 'expectedRev' ? 1 : 0), `${name} 必须是${name === 'expectedRev' ? '正' : '非负'}安全整数。`);

/**
 * JobStore 的本地默认实现：每条记录一个 JSON 文件，同目录暂存后 rename 发布。
 *   createFilm({ id, film, meta }) → { id, rev: 1, film, meta }        已存在报 busy.rev-conflict
 *   getFilm(id) → 记录 | null
 *   putFilmRev(id, expectedRev, patchOrFn) → 新记录                      不存在报 usage.bad-argument；修订号对不上报 busy.rev-conflict 且不动盘
 *   createJob({ id, filmId, kind, payload, meta }) → { …, state: 'queued', attempt: 0 }
 *   getJob(jobId) → 记录 | null
 *   updateJobState(jobId, expectedAttempt, { state, nextAttempt?, outcome?, error?, meta? }) → 新记录
 * patchOrFn 是对象时按顶层键合并，是同步函数时拿到一份 film 副本、交回新 film（原地改了不交回也认）。
 * updateJobState 转入 running 时轮次默认加一，其余状态保持 expectedAttempt；nextAttempt 显式给了以它为准。
 * 临界区在跨进程文件锁里做，读、比、写不会被别的进程或本进程的另一次调用插进来。
 */
export function createFsJobStore(dataDir) {
  pathArgument(dataDir, 'dataDir');
  fs.mkdirSync(dataDir, { recursive: true });
  const root = fs.realpathSync(dataDir);
  const dir = (name) => {
    const target = path.join(root, name);
    fs.mkdirSync(target, { recursive: true });
    if (!chainOk(root, target, 'dir')) throw badPath(`${target} 必须是 ${root} 下的真实目录，不能是符号链接。`);
    return target;
  };
  const filmFile = (id) => path.join(dir('films'), `${checkId(id, '片子 id')}.json`);
  const jobFile = (id) => path.join(dir('jobs'), `${checkId(id, '作业 jobId')}.json`);
  function load(file) {
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    if (!chainOk(root, file, 'file')) throw badPath(`${file} 必须是普通文件，不能是符号链接。`);
    const record = parseJson(readRegular(file), file);
    if (!isPlainObject(record)) throw new Error(`${file} 的内容不是对象。`);
    return record;
  }
  // 独占创建：临时文件硬链接到正式名，正式名已在（或是别人放的链接）就报冲突，不会盖掉别人刚写的记录。
  function create(file, record, what) {
    try {
      atomicWrite(file, jsonText(record), { create: true });
    } catch (error) {
      if (error.code === 'EEXIST') throw new JobInterfaceError('busy.rev-conflict', `${what}已存在。`, { cause: error, id: record.id });
      throw error;
    }
    return load(file);
  }
  const conflict = (what, current, expected, name) => new JobInterfaceError('busy.rev-conflict', `${what}是 ${current}，不是 ${expected}。`, { [name]: current });

  return Object.freeze({
    root,
    async createFilm({ id, film, meta = {} } = {}) {
      checkId(id, '片子 id');
      need(isPlainObject(film) && isPlainObject(meta), 'film 与 meta 必须是普通对象。');
      return create(filmFile(id), { id, rev: 1, film: canonical(film, 'film'), meta: canonical(meta, 'meta') }, `片子 ${id} `);
    },
    async getFilm(id) {
      return load(filmFile(id));
    },
    async putFilmRev(id, expectedRev, patchOrFn) {
      checkRev(expectedRev, 'expectedRev');
      need(typeof patchOrFn === 'function' || isPlainObject(patchOrFn), 'patchOrFn 必须是补丁对象或同步函数。');
      return withFileLock(filmFile(id), (locked) => {
        const current = load(locked());
        if (!current) throw bad(`片子 ${id} 不存在。`);
        if (current.rev !== expectedRev) throw conflict(`片子 ${id} 的修订号`, current.rev, expectedRev, 'latestRev');
        const draft = structuredClone(current.film);
        const returned = typeof patchOrFn === 'function' ? patchOrFn(draft, { id: current.id, rev: current.rev, meta: structuredClone(current.meta) }) : undefined;
        const film = returned === undefined ? (typeof patchOrFn === 'function' ? draft : { ...draft, ...patchOrFn }) : returned;
        need(isPlainObject(film), '补丁作用后的 film 必须是普通对象。');
        atomicWrite(locked(), jsonText({ ...current, rev: expectedRev + 1, film: canonical(film, 'film') }));
        return load(locked());
      }, 10_000, '片子记录');
    },
    async createJob({ id, filmId, kind, payload = {}, meta = {} } = {}) {
      checkId(id, '作业 jobId');
      checkId(filmId, '作业所属片子 id');
      need(nonEmpty(kind), '作业 kind 必须是非空字符串。');
      return create(jobFile(id), { id, filmId, kind, state: 'queued', attempt: 0, payload: canonical(payload, '作业 payload'), meta: canonical(meta, '作业 meta') }, `作业 ${id} `);
    },
    async getJob(jobId) {
      return load(jobFile(jobId));
    },
    async updateJobState(jobId, expectedAttempt, transition) {
      checkRev(expectedAttempt, 'expectedAttempt');
      need(isPlainObject(transition) && JOB_STATES.has(transition.state), `transition.state 必须是 ${[...JOB_STATES].join('、')} 之一。`);
      const { state, nextAttempt, outcome, error, meta } = transition;
      if (nextAttempt !== undefined) checkRev(nextAttempt, 'nextAttempt');
      if (error !== undefined) describeError(error);
      return withFileLock(jobFile(jobId), (locked) => {
        const current = load(locked());
        if (!current) throw bad(`作业 ${jobId} 不存在。`);
        if (current.attempt !== expectedAttempt) throw conflict(`作业 ${jobId} 的轮次`, current.attempt, expectedAttempt, 'latestAttempt');
        const next = { ...current, state, attempt: nextAttempt ?? (state === 'running' ? expectedAttempt + 1 : expectedAttempt) };
        if (outcome !== undefined) next.outcome = canonical(outcome, 'outcome');
        if (error !== undefined) next.error = describeError(error);
        if (meta !== undefined) next.meta = { ...current.meta, ...canonical(meta, 'meta') };
        atomicWrite(locked(), jsonText(next));
        return load(locked());
      }, 10_000, '作业记录');
    },
  });
}

const CAS_URI = /^cas:\/\/sha256\/([0-9a-f]{64})$/;
const HEX64 = /^[0-9a-f]{64}$/;
// 硬链接跨不了文件系统（EXDEV）、链接数到顶（EMLINK）或文件系统不支持（EPERM、ENOTSUP）时退回拷贝。
const LINK_FALLBACK = new Set(['EXDEV', 'EPERM', 'EMLINK', 'ENOTSUP', 'EOPNOTSUPP']);

// put 的输入统一成 Buffer 的异步序列：Buffer、Uint8Array 整块，字符串按 UTF-8，其余只收异步可迭代（Node 的 Readable 流）。
function chunkSource(source) {
  const bytes = (chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
  if (Buffer.isBuffer(source) || source instanceof Uint8Array) return (async function* () { yield bytes(source); })();
  if (typeof source === 'string') return (async function* () { yield Buffer.from(source, 'utf8'); })();
  need(source !== null && typeof source === 'object' && typeof source[Symbol.asyncIterator] === 'function', 'put 的输入必须是 Buffer、Uint8Array、字符串或异步可迭代（Readable 流）。');
  return (async function* () {
    for await (const chunk of source) {
      need(typeof chunk === 'string' || Buffer.isBuffer(chunk) || chunk instanceof Uint8Array, '流的每一段必须是 Buffer、Uint8Array 或字符串。');
      yield typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : bytes(chunk);
    }
  })();
}

/**
 * ArtifactStore 的本地默认实现：<casDir>/blobs/<hex[0..2]>/<hex> 存字节，<casDir>/meta/<hex>.json 存 { mime, localityGroup, bytes, lastAccessMs }。
 *   put(source, { mime, localityGroup }) → { uri, sha256, bytes, mime, localityGroup }
 *   has(uri) → boolean（链上有符号链接或不是普通文件一律 false）
 *   getStream(uri) → Readable（刷新 lastAccessMs；不存在报 usage.bad-argument）
 *   materializeLocal(uri, destPath) → { uri, path, bytes, linked }（目标是符号链接或目录就拒；硬链接零拷贝，退回拷贝时 linked 为 false）
 *   stat(uri) → { uri, sha256, bytes, mime, localityGroup, lastAccessMs } | null
 * 同摘要重复 put 幂等：字节不覆盖，元数据留第一次写入的，只刷新 lastAccessMs。给了有限的 maxBytes 时写完按 lastAccessMs 升序回收，刚写入的绝不回收；
 * 单个对象自己就超过 maxBytes 报 contract.over-budget，不落盘。
 */
export function createLocalFsCas(casDir, { maxBytes = Infinity, clock = () => Date.now() } = {}) {
  pathArgument(casDir, 'casDir');
  need(maxBytes === Infinity || positive(maxBytes), 'maxBytes 必须是正安全整数或不限。');
  fs.mkdirSync(casDir, { recursive: true });
  const root = fs.realpathSync(casDir);
  for (const name of ['blobs', 'meta', 'tmp']) fs.mkdirSync(path.join(root, name), { recursive: true });
  const must = (file, mustBe) => {
    if (!chainOk(root, file, mustBe)) throw badPath(`${file} 必须落在 ${root} 之内、不经过符号链接，且类型是${mustBe === 'dir' ? '目录' : mustBe === 'file' ? '普通文件' : '目录或普通文件'}。`);
    return file;
  };
  const blobPath = (hex) => path.join(root, 'blobs', hex.slice(0, 2), hex);
  const metaPath = (hex) => path.join(root, 'meta', `${hex}.json`);
  const hexOf = (uri) => {
    const hex = typeof uri === 'string' ? CAS_URI.exec(uri)?.[1] : null;
    need(hex, `不是 cas://sha256/<64 位小写 hex> 引用：${String(uri)}`);
    return hex;
  };
  const touch = (hex, meta) => atomicWrite(must(metaPath(hex), 'any'), jsonText(meta));
  function readMeta(hex) {
    const file = metaPath(hex);
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return null;
    must(file, 'file');
    const meta = parseJson(readRegular(file), file);
    if (!isPlainObject(meta) || !Number.isSafeInteger(meta.bytes) || meta.bytes < 0 || typeof meta.mime !== 'string' || typeof meta.localityGroup !== 'string') throw new Error(`产物元数据损坏：${file}`);
    return meta;
  }
  // 按 lastAccessMs 升序回收直到总量不超过 maxBytes，keep（刚写入的）除外。只认 blobs/<两位 hex>/<64 位 hex>，分片目录是链接的不进。
  function evict(keep) {
    if (maxBytes === Infinity) return;
    const blobs = path.join(root, 'blobs');
    const items = [];
    for (const shard of fs.readdirSync(blobs)) {
      const dir = path.join(blobs, shard);
      if (!/^[0-9a-f]{2}$/.test(shard) || !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const hex of fs.readdirSync(dir)) {
        const stat = fs.lstatSync(path.join(dir, hex), { throwIfNoEntry: false });
        if (!HEX64.test(hex) || !stat?.isFile()) continue;
        let lastAccessMs;
        try { lastAccessMs = readMeta(hex)?.lastAccessMs; } catch { lastAccessMs = undefined; }
        items.push({ hex, bytes: stat.size, at: Number.isSafeInteger(lastAccessMs) ? lastAccessMs : Number.MIN_SAFE_INTEGER });
      }
    }
    let total = items.reduce((sum, item) => sum + item.bytes, 0);
    for (const item of items.sort((a, b) => a.at - b.at || a.hex.localeCompare(b.hex))) {
      if (total <= maxBytes) break;
      if (item.hex === keep) continue;
      fs.rmSync(blobPath(item.hex), { force: true });
      fs.rmSync(metaPath(item.hex), { force: true });
      total -= item.bytes;
    }
  }

  return Object.freeze({
    root,
    async put(source, { mime = 'application/octet-stream', localityGroup = 'local' } = {}) {
      need(nonEmpty(mime) && nonEmpty(localityGroup), 'mime 与 localityGroup 必须是非空字符串。');
      const chunks = chunkSource(source);
      const staging = path.join(must(path.join(root, 'tmp'), 'dir'), `.put-${randomUUID()}`);
      const hash = createHash('sha256');
      let bytes = 0;
      let handle;
      try {
        handle = await fs.promises.open(staging, 'wx', 0o600);
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > maxBytes) throw new JobInterfaceError('contract.over-budget', `产物已有 ${bytes} 字节，超过上限 ${maxBytes} 字节。`, { bytes, maxBytes });
          hash.update(chunk);
          await handle.write(chunk);
        }
        await handle.datasync();
        await handle.close();
        handle = null;
        const hex = hash.digest('hex');
        const blob = must(blobPath(hex), 'file');
        fs.mkdirSync(path.dirname(blob), { recursive: true });
        if (regular(blob)) fs.unlinkSync(staging);
        else {
          try { fs.renameSync(staging, blob); } catch (error) {
            if (!regular(blob)) throw error;
            fs.rmSync(staging, { force: true });
          }
        }
        const previous = readMeta(hex);
        const size = fs.lstatSync(blob).size;
        const record = { mime: previous?.mime ?? mime, localityGroup: previous?.localityGroup ?? localityGroup, bytes: size, lastAccessMs: clockNow(clock) };
        touch(hex, record);
        evict(hex);
        return { uri: `cas://sha256/${hex}`, sha256: hex, bytes: size, mime: record.mime, localityGroup: record.localityGroup };
      } finally {
        if (handle) await handle.close().catch(() => {});
        fs.rmSync(staging, { force: true });
      }
    },
    async has(uri) {
      const blob = blobPath(hexOf(uri));
      return chainOk(root, blob, 'file') && regular(blob);
    },
    async getStream(uri) {
      const hex = hexOf(uri);
      const blob = must(blobPath(hex), 'file');
      need(regular(blob), `产物不存在：${uri}`);
      const meta = readMeta(hex);
      if (meta) touch(hex, { ...meta, lastAccessMs: clockNow(clock) });
      const fd = fs.openSync(blob, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      if (!fs.fstatSync(fd).isFile()) {
        fs.closeSync(fd);
        throw badPath(`${blob} 不是普通文件。`);
      }
      return fs.createReadStream(blob, { fd });
    },
    async materializeLocal(uri, destPath) {
      const hex = hexOf(uri);
      pathArgument(destPath, 'destPath');
      const blob = must(blobPath(hex), 'file');
      need(regular(blob), `产物不存在：${uri}`);
      const target = path.resolve(destPath);
      const targetStat = fs.lstatSync(target, { throwIfNoEntry: false });
      if (targetStat?.isSymbolicLink() || targetStat?.isDirectory()) throw badPath(`目标 ${target} 是符号链接或目录，不往那里落文件。`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const pending = path.join(path.dirname(target), `.materialize-${randomUUID()}.tmp`);
      let linked = true;
      try {
        fs.linkSync(blob, pending);
      } catch (error) {
        if (!LINK_FALLBACK.has(error.code)) throw error;
        linked = false;
        fs.copyFileSync(blob, pending, fs.constants.COPYFILE_EXCL);
      }
      try {
        fs.renameSync(pending, target);
      } catch (error) {
        fs.rmSync(pending, { force: true });
        throw error;
      }
      const meta = readMeta(hex);
      if (meta) touch(hex, { ...meta, lastAccessMs: clockNow(clock) });
      return { uri, path: target, bytes: fs.statSync(target).size, linked };
    },
    async stat(uri) {
      const hex = hexOf(uri);
      const blob = blobPath(hex);
      const meta = chainOk(root, blob, 'file') && regular(blob) ? readMeta(hex) : null;
      return meta ? { uri, sha256: hex, bytes: meta.bytes, mime: meta.mime, localityGroup: meta.localityGroup, lastAccessMs: meta.lastAccessMs } : null;
    },
  });
}

const QUEUE_FORMAT = 'pull-queue/0.1';
const QUEUE_STATES = new Set(['queued', 'leased', 'succeeded', 'failed']);
const MAX_TEXT = 1024;

// 入队规格归一化：能力表去重排序、payload 取纯 JSON 副本；幂等键相同时比较的就是这份规格。
function normalizeEnvelope(envelope, defaultMaxAttempts) {
  need(isPlainObject(envelope), '作业信封必须是普通对象。');
  const { idempotencyKey, pool, lane, capsRequired, localityGroup, maxWallMs, payload = null, maxAttempts = defaultMaxAttempts } = envelope;
  need(nonEmpty(idempotencyKey) && idempotencyKey.length <= MAX_TEXT, `idempotencyKey 必须是不超过 ${MAX_TEXT} 字符的非空字符串。`);
  need(nonEmpty(pool) && nonEmpty(lane) && nonEmpty(localityGroup), 'pool、lane、localityGroup 必须是非空字符串。');
  need(stringList(capsRequired), 'capsRequired 必须是字符串数组。');
  need(positive(maxWallMs) && positive(maxAttempts), 'maxWallMs 与 maxAttempts 必须是正安全整数。');
  return { idempotencyKey, pool, lane, capsRequired: [...new Set(capsRequired)].sort(), localityGroup, maxWallMs, payload: canonical(payload, '作业 payload'), maxAttempts };
}
// 中间产物按 uri 去重合并：已有的保留，新的追加；每一项是已冲刷进 ArtifactStore 的 ArtifactRef（带非空 uri 的普通对象）。
function mergeArtifacts(existing, incoming) {
  need(Array.isArray(incoming), 'partialArtifacts 必须是数组。');
  const merged = existing.map((item) => ({ ...item }));
  const seen = new Set(merged.map((item) => item.uri));
  for (const item of incoming) {
    need(isPlainObject(item) && nonEmpty(item.uri), 'partialArtifacts 的每一项必须是带非空 uri 的 ArtifactRef。');
    if (!seen.has(item.uri)) {
      seen.add(item.uri);
      merged.push(canonical(item, 'ArtifactRef'));
    }
  }
  return merged;
}

/**
 * QueueDriver 的本地默认实现：工作节点主动拉取，拿到的是有时限的租约。
 *   enqueue(envelope) → { jobId, deduplicated, state, attempt }   必填 idempotencyKey、pool、lane、capsRequired、localityGroup、maxWallMs；可选 payload、maxAttempts
 *   claim({ workerId, pools, lanes, caps, localityGroup, leaseMs }) → Lease | null   先收回过期租约，再按入队顺序取第一个匹配的作业
 *   heartbeat(leaseId, { progress, partialArtifacts, extendMs }) → Lease             合并中间产物、顺延到期时刻
 *   complete(leaseId, outcome) → 作业快照        fail(leaseId, error, { retryable }) → 作业快照
 *   reapExpiredLeases() → { reaped: [{ jobId, leaseId, attempt, nextState }] }        getJob(jobId) → 快照 | null；listJobs({ state }) → 快照数组
 * Lease 是 { leaseId, jobId, attempt, workerId, expiresAt, envelope, partialArtifacts }。租约号对不上、已被收回或 clock() 已过 expiresAt 的心跳与提交一律报
 * busy.lease-expired，状态不动。重试回队（还有轮次）的作业排到队尾并保留 partialArtifacts 供断点续渲。
 * queueDir 给了就持久化到 <queueDir>/queue.json：一次状态迁移先落盘再换内存表，写不进去时内存原样不动；不给就是纯内存。
 */
export function createLocalPullQueue(queueDir = null, { clock = () => Date.now(), defaultLeaseMs = 30_000, maxAttempts = 3 } = {}) {
  need(positive(defaultLeaseMs) && positive(maxAttempts), 'defaultLeaseMs 与 maxAttempts 必须是正安全整数。');
  let file = null;
  if (queueDir !== null && queueDir !== undefined) {
    pathArgument(queueDir, 'queueDir');
    fs.mkdirSync(queueDir, { recursive: true });
    file = path.join(fs.realpathSync(queueDir), 'queue.json');
  }
  const now = () => clockNow(clock);
  let jobs = new Map();
  if (file && fs.lstatSync(file, { throwIfNoEntry: false })) {
    if (!chainOk(path.dirname(file), file, 'file')) throw badPath(`${file} 必须是普通文件，不能是符号链接。`);
    const saved = parseJson(readRegular(file), file);
    if (saved?.format !== QUEUE_FORMAT || !Array.isArray(saved.jobs) || saved.jobs.some((job) => !isPlainObject(job) || typeof job.jobId !== 'string' || !QUEUE_STATES.has(job.state) || !isPlainObject(job.spec) || !Number.isSafeInteger(job.attempt))) throw new Error(`队列文件损坏：${file}`);
    for (const job of saved.jobs) jobs.set(job.jobId, job);
  }
  const leasesOf = (table) => new Map([...table.values()].filter((job) => job.lease).map((job) => [job.lease.leaseId, job.jobId]));
  let leases = leasesOf(jobs);
  function commit(table) {
    if (file) atomicWrite(file, jsonText({ format: QUEUE_FORMAT, jobs: [...table.values()] }));
    jobs = table;
    leases = leasesOf(table);
  }
  const envelopeOf = (job) => ({ pool: job.spec.pool, lane: job.spec.lane, capsRequired: [...job.spec.capsRequired], localityGroup: job.spec.localityGroup, maxWallMs: job.spec.maxWallMs, payload: structuredClone(job.spec.payload), maxAttempts: job.maxAttempts });
  const leaseView = (job) => ({ leaseId: job.lease.leaseId, jobId: job.jobId, attempt: job.lease.attempt, workerId: job.lease.workerId, expiresAt: job.lease.expiresAt, envelope: envelopeOf(job), partialArtifacts: structuredClone(job.partialArtifacts) });
  // 对外的作业快照不带租约号：拿着租约号的人才能交心跳和结果。
  const snapshot = (job) => ({ jobId: job.jobId, state: job.state, attempt: job.attempt, maxAttempts: job.maxAttempts, envelope: envelopeOf(job), partialArtifacts: structuredClone(job.partialArtifacts), lease: job.lease ? { workerId: job.lease.workerId, attempt: job.lease.attempt, expiresAt: job.lease.expiresAt, progress: structuredClone(job.lease.progress) } : null, outcome: structuredClone(job.outcome), lastError: structuredClone(job.lastError), enqueuedAt: job.enqueuedAt, updatedAt: job.updatedAt });
  const expired = (leaseId) => new JobInterfaceError('busy.lease-expired', '租约已过期或已被收回，拒绝迟到的心跳或提交。', { leaseId });
  // 活跃且未过期的租约才认；认不出就抛，调用方不得再动状态。
  function activeLease(leaseId) {
    need(nonEmpty(leaseId), 'leaseId 必须是非空字符串。');
    const job = leases.get(leaseId) === undefined ? undefined : jobs.get(leases.get(leaseId));
    if (!job || job.lease?.leaseId !== leaseId || now() > job.lease.expiresAt) throw expired(leaseId);
    return job;
  }
  // 回到队尾：删掉再插，后面的作业先被领。
  const requeue = (table, job) => {
    table.delete(job.jobId);
    table.set(job.jobId, job);
  };
  // 收回 clock() 已过 expiresAt 的租约：还有轮次的回队尾，没轮次的判 failed（lastError.code 记 busy.lease-expired）。
  async function reap() {
    const at = now();
    const table = new Map(jobs);
    const reaped = [];
    for (const job of jobs.values()) {
      if (!job.lease || at <= job.lease.expiresAt) continue;
      const again = job.attempt < job.maxAttempts;
      const next = { ...job, state: again ? 'queued' : 'failed', lease: null, lastError: { code: 'busy.lease-expired', message: `第 ${job.attempt} 轮的租约过期，已被收回。`, retryable: again, attempt: job.attempt, at }, updatedAt: at };
      if (again) requeue(table, next);
      else table.set(next.jobId, next);
      reaped.push({ jobId: job.jobId, leaseId: job.lease.leaseId, attempt: job.attempt, nextState: next.state });
    }
    if (reaped.length) commit(table);
    return { reaped };
  }

  return Object.freeze({
    async enqueue(envelope) {
      const spec = normalizeEnvelope(envelope, maxAttempts);
      const existing = [...jobs.values()].find((job) => job.spec.idempotencyKey === spec.idempotencyKey);
      if (existing) {
        if (canonicalJson(existing.spec) !== canonicalJson(spec)) throw new JobInterfaceError('busy.rev-conflict', `幂等键 ${spec.idempotencyKey} 已被规格不同的作业占用。`, { jobId: existing.jobId });
        return { jobId: existing.jobId, deduplicated: true, state: existing.state, attempt: existing.attempt };
      }
      const at = now();
      const job = { jobId: `j-${randomUUID()}`, spec, state: 'queued', attempt: 0, maxAttempts: spec.maxAttempts, partialArtifacts: [], lease: null, outcome: null, lastError: null, enqueuedAt: at, updatedAt: at };
      commit(new Map(jobs).set(job.jobId, job));
      return { jobId: job.jobId, deduplicated: false, state: 'queued', attempt: 0 };
    },
    async claim({ workerId, pools, lanes, caps = [], localityGroup, leaseMs = defaultLeaseMs } = {}) {
      need(nonEmpty(workerId) && nonEmpty(localityGroup), 'workerId 与 localityGroup 必须是非空字符串。');
      need(stringList(pools) && stringList(lanes) && stringList(caps), 'pools、lanes、caps 必须是字符串数组。');
      need(positive(leaseMs), 'leaseMs 必须是正安全整数。');
      await reap();
      const match = [...jobs.values()].find((job) => job.state === 'queued' && job.attempt < job.maxAttempts && pools.includes(job.spec.pool) && lanes.includes(job.spec.lane) && job.spec.capsRequired.every((cap) => caps.includes(cap)) && job.spec.localityGroup === localityGroup);
      if (!match) return null;
      const lease = { leaseId: randomUUID(), workerId, attempt: match.attempt + 1, expiresAt: now() + leaseMs, leaseMs, progress: null };
      commit(new Map(jobs).set(match.jobId, { ...match, state: 'leased', attempt: lease.attempt, lease, updatedAt: now() }));
      return leaseView(jobs.get(match.jobId));
    },
    async heartbeat(leaseId, { progress, partialArtifacts = [], extendMs } = {}) {
      if (extendMs !== undefined) need(positive(extendMs), 'extendMs 必须是正安全整数。');
      const job = activeLease(leaseId);
      const at = now();
      const nextProgress = progress === undefined ? job.lease.progress : canonical(progress, 'progress');
      const lease = { ...job.lease, expiresAt: at + (extendMs ?? job.lease.leaseMs), progress: nextProgress };
      commit(new Map(jobs).set(job.jobId, { ...job, partialArtifacts: mergeArtifacts(job.partialArtifacts, partialArtifacts), lease, updatedAt: at }));
      return leaseView(jobs.get(job.jobId));
    },
    async complete(leaseId, outcome = {}) {
      const job = activeLease(leaseId);
      const next = { ...job, state: 'succeeded', lease: null, outcome: canonical(outcome, 'outcome'), updatedAt: now() };
      commit(new Map(jobs).set(job.jobId, next));
      return snapshot(next);
    },
    async fail(leaseId, error, { retryable = false } = {}) {
      const job = activeLease(leaseId);
      const again = retryable === true && job.attempt < job.maxAttempts;
      const next = { ...job, state: again ? 'queued' : 'failed', lease: null, lastError: { ...describeError(error), retryable: again, attempt: job.attempt, at: now() }, updatedAt: now() };
      const table = new Map(jobs);
      if (again) requeue(table, next);
      else table.set(next.jobId, next);
      commit(table);
      return snapshot(next);
    },
    reapExpiredLeases: reap,
    async getJob(jobId) {
      const job = jobs.get(checkId(jobId, '作业 jobId'));
      return job ? snapshot(job) : null;
    },
    async listJobs({ state } = {}) {
      need(state === undefined || QUEUE_STATES.has(state), `state 必须是 ${[...QUEUE_STATES].join('、')} 之一或不给。`);
      return [...jobs.values()].filter((job) => state === undefined || job.state === state).map(snapshot);
    },
  });
}
