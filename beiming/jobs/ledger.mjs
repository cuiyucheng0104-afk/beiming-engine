// 作业成本账本：每个作业的每一轮终态往 ledger.jsonl 追加一行（墙钟、显卡秒、按模型档位分的 token、渲帧数、交付帧数、磁盘字节），
// 外加渲染前按草稿实测耗时的报价。数值原样落盘、不做四舍五入，汇总时逐行相加就不会累积舍入漂移。
// 写入与读回过同一套校验：坏入参不落盘，坏行带物理行号报错，账本不静默丢行、也不静默改数。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { checkJobId, locateOwned, processIsAlive, retrySharing } from './workspace.mjs';

const FORMAT = 'job-ledger/0.1';
const TIERS = ['fable', 'opus', 'sonnet', 'haiku', 'other'];
const STATUSES = ['succeeded', 'failed', 'stopped', 'canceled'];
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const zeroTiers = () => Object.fromEntries(TIERS.map(tier => [tier, 0]));

function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} 必须是非负安全整数。`);
  return value;
}

function positiveCount(value, name) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`${name} 必须是正安全整数。`);
  return value;
}

function amount(value, name) {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} 必须是非负有限数。`);
  return value;
}

function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} 必须是正数。`);
  return value;
}

function finite(value, name) {
  if (!Number.isFinite(value)) throw new RangeError(`${name} 超出可表示的范围。`);
  return value;
}

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function plain(value, name) {
  if (!isPlainObject(value)) throw new TypeError(`${name} 必须是普通对象。`);
  return value;
}

function text(value, name) {
  if (typeof value !== 'string' || !value) throw new TypeError(`${name} 必须是非空字符串。`);
  return value;
}

function area(size, name) {
  if (!Array.isArray(size) || size.length !== 2) throw new TypeError(`${name} 必须是 [宽, 高]。`);
  return positiveCount(size[0], `${name}[0]`) * positiveCount(size[1], `${name}[1]`);
}

// 汇总要用到的六维成本：新行、旧 API 行映射出来的行、直接传给汇总的行，都过这一关。
function checkCosts(row) {
  plain(row, '账本记录');
  if (!STATUSES.includes(row.status)) throw new RangeError(`账本只记终态作业（${STATUSES.join('、')}）。`);
  amount(row.wallMs, 'wallMs');
  amount(row.gpuSeconds, 'gpuSeconds');
  const tokens = plain(row.tokensByTier, 'tokensByTier');
  for (const tier of Object.keys(tokens)) {
    if (!TIERS.includes(tier)) throw new RangeError(`未知的模型档位 ${tier}（可用：${TIERS.join('、')}）。`);
  }
  const total = TIERS.reduce((sum, tier) => sum + count(tokens[tier], `tokensByTier.${tier}`), 0);
  if (!Number.isSafeInteger(total)) throw new RangeError('各档 token 合计超出安全整数范围。');
  if (row.totalTokens !== total) throw new RangeError('totalTokens 必须等于各档 token 之和。');
  count(row.renderedFrames, 'renderedFrames');
  count(row.deliveredFrames, 'deliveredFrames');
  count(row.diskBytes, 'diskBytes');
  return row;
}

function checkSettlement(row) {
  checkCosts(row);
  checkJobId(row.jobId);
  positiveCount(row.attempt, 'attempt');
  text(row.kind, 'kind');
  if (row.handler !== undefined) text(row.handler, 'handler');
  if (row.rev !== undefined) count(row.rev, 'rev');
  if (typeof row.gpuKnown !== 'boolean') throw new TypeError('gpuKnown 必须是布尔值。');
  return row;
}

/** 工作区常规文件的字节数；顶层 cache/ 是跨作业缓存，不入账。符号链接不跟，目录不存在算 0。 */
export function measureDiskBytes(dir) {
  return directoryBytes(dir, true);
}

function isCacheDirectory(dir, name) {
  if (name === 'cache') return true;
  if (name.toLowerCase() !== 'cache') return false;
  // 大小写敏感卷的 Cache/ 可以是另一份输入；不跟符号链接，只看目录身份。
  const options = { bigint: true, throwIfNoEntry: false };
  const cache = fs.lstatSync(path.join(dir, 'cache'), options);
  if (!cache?.isDirectory()) return false;
  const candidate = fs.lstatSync(path.join(dir, name), options);
  return candidate?.dev === cache.dev && candidate.ino === cache.ino;
}

function directoryBytes(dir, topLevel) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return 0;
    throw error;
  }
  let bytes = 0;
  for (const entry of entries) {
    if (topLevel && entry.isDirectory() && isCacheDirectory(dir, entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) bytes += directoryBytes(file, false);
    // 别的作业正在原子写入时，暂存文件会在统计途中消失，消失的算 0。
    else if (entry.isFile()) bytes += fs.lstatSync(file, { throwIfNoEntry: false })?.size ?? 0;
  }
  return bytes;
}

/**
 * 把一行解析后的 JSON 认成账本记录：job-ledger/0.1 行逐字段校验后原样交回。
 * allowLegacyApiRows 时兼容 beiming/api 的旧账本（<数据目录>/meta/<片子>.ledger.jsonl）：作业终态行映射成同样的六维并标 legacyApiRow，
 * 请求流水行与钩子行交回 null（不是作业成本）。旧行只有不分档的 tokens 与 modelTokens，两者都归进 other 档。
 */
export function normalizeLedgerEntry(raw, { allowLegacyApiRows = false } = {}) {
  plain(raw, '账本记录');
  if (raw.format === FORMAT) {
    positiveCount(raw.seq, 'seq');
    return checkSettlement(raw);
  }
  if (!allowLegacyApiRows) throw new TypeError(`不是 ${FORMAT} 行（旧 API 账本用 allowLegacyApiRows 读）。`);
  const step = typeof raw.step === 'string' && raw.step.startsWith('job.') ? raw.step.slice('job.'.length) : undefined;
  if (step === undefined && raw.kind !== 'job') {
    if (typeof raw.step === 'string' || raw.kind === 'request') return null;
    throw new TypeError('认不出的账本行。');
  }
  const tokens = count(raw.tokens ?? 0, 'tokens') + count(raw.modelTokens ?? 0, 'modelTokens');
  return checkCosts({
    legacyApiRow: true,
    ...(raw.seq !== undefined && { seq: positiveCount(raw.seq, 'seq') }),
    jobId: text(raw.jobId ?? raw.job, 'jobId'),
    attempt: 1,
    kind: step || 'job',
    ...(raw.rev !== undefined && { rev: count(raw.rev, 'rev') }),
    status: raw.status,
    wallMs: raw.wallMs,
    gpuSeconds: raw.gpuSeconds ?? 0,
    gpuKnown: typeof raw.gpuSeconds === 'number',
    tokensByTier: { ...zeroTiers(), other: tokens },
    totalTokens: tokens,
    renderedFrames: raw.frames ?? 0,
    deliveredFrames: 0,
    diskBytes: raw.diskBytes ?? 0,
  });
}

// 行号按物理行算：空行跳过但占号，报错的行号能直接在编辑器里找到。
function load(ledgerPath, options) {
  let content = '';
  try {
    content = fs.readFileSync(ledgerPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const rows = [];
  content.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    try {
      const row = normalizeLedgerEntry(JSON.parse(line), options);
      if (row) rows.push(row);
    } catch (error) {
      throw new Error(`作业账本第 ${index + 1} 行损坏：${error.message}`, { cause: error });
    }
  });
  return { content, rows };
}

/** 读回账本的全部行；文件不存在是空账本，坏行直接报错。默认只认 job-ledger/0.1，旧 API 账本传 { allowLegacyApiRows: true }。 */
export function readJobLedger(ledgerPath, options) {
  return load(ledgerPath, options).rows;
}

const lockRaceCodes = new Set(['ENOENT', 'EEXIST', 'EPERM', 'EACCES', 'EBUSY']);
const lockGraceMs = 15;
const lockMaxBackoffMs = 16;
const staleRecheckMs = 250;
const emptyBreakStaleMs = 1000;
const rapidReacquireWindowMs = 20;
const rapidReacquireStreakLimit = 1;
const rapidReacquireYieldMs = 10;
// 本进程已经退出临界区、却没能删掉的锁或次级锁（.break）的 UUID 凭据。进程还活着，按进程号的陈旧锁清理不会碰它，靠这份登记认出来回收。
const abandonedLocks = new Set();
// 记录本进程最近一次释放各把锁的时间与连续获取次数，防止单进程紧循环反复抢锁饿死其他等待进程。
const recentReleases = new Map();

function isLockRace(error, lock, removingStaging = false) {
  if (!lockRaceCodes.has(error.code) && !(removingStaging && error.code === 'ENOTEMPTY')) return false;
  return fs.statSync(path.dirname(lock), { throwIfNoEntry: false })?.isDirectory();
}

function lockIdentity(lock) {
  try {
    const stat = fs.lstatSync(lock, { bigint: true, throwIfNoEntry: false });
    if (!stat) return null;
    return stat.ino > 0n
      ? `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.size}`
      : `stat:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
  } catch (error) {
    if (isLockRace(error, lock)) return null;
    throw error;
  }
}

// Windows 上另一个进程刚读过锁时，删除也可能暂时失败。不要递归删除锁路径。
// locate 每次尝试前都重新认一遍要删的是哪个：退避期间目录可能被轮换，认不到自己的就什么都不删。
function removeWithRetry(locate, options) {
  for (let retry = 0; ; retry++) {
    const file = locate();
    if (!file) return;
    try {
      fs.rmSync(file, options);
      return;
    } catch (error) {
      if (!isLockRace(error, file, options?.recursive)) throw error;
      if (error.code === 'ENOENT') {
        // 认到之后、删除之前被轮换走了：换了位置就接着删新位置上的，还在原地或找不到才算已经没了
        const moved = locate();
        if (!moved || moved === file) return;
      }
      if (retry === 5) throw error;
      Atomics.wait(sleeper, 0, 0, lockGraceMs * (retry + 1));
    }
  }
}

function clearStaleBreaker(breaker, lock) {
  let content;
  try {
    content = fs.readFileSync(breaker, 'utf8');
  } catch (error) {
    if (isLockRace(error, lock)) return;
    throw error;
  }
  const trimmed = content.trim();
  let stale = false;
  let breakToken;
  if (trimmed) {
    const [pidText, token] = trimmed.split(/\s+/);
    const pid = Number(pidText);
    breakToken = token;
    if ((token && abandonedLocks.has(token)) || (Number.isSafeInteger(pid) && pid >= 1 && !processIsAlive(pid))) {
      stale = true;
    }
  }
  if (!stale) {
    // 刚建好还没写完的 .break 会短暂为空，崩溃留下的空或损坏 .break 超过阈值后按陈旧清掉。
    let stat;
    try {
      stat = fs.lstatSync(breaker, { throwIfNoEntry: false });
    } catch (error) {
      if (isLockRace(error, lock)) return;
      throw error;
    }
    if (stat && (!trimmed || !Number.isSafeInteger(Number(trimmed.split(/\s+/)[0]))) && Date.now() - stat.mtimeMs >= emptyBreakStaleMs) {
      stale = true;
    }
  }
  if (!stale) return;
  try {
    fs.rmSync(breaker);
    if (breakToken) abandonedLocks.delete(breakToken);
  } catch (error) {
    if (!isLockRace(error, lock)) throw error;
  }
}

// 锁文件第一段是持锁进程号（后面跟本次持锁的 UUID 凭据，旧格式只有进程号）。只有拿到 .break 的进程才能删陈旧锁，而且删之前重读一遍进程号，所以活着的锁不会被误删。
// .break 本身也写进程号与 UUID 凭据：持有者崩溃或删不掉时，后续等待者可自动回收陈旧 .break，不至于卡死。
function clearStaleLock(lock) {
  const breaker = `${lock}.break`;
  const breakToken = randomUUID();
  try {
    fs.writeFileSync(breaker, `${process.pid} ${breakToken}\n`, { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') {
      clearStaleBreaker(breaker, lock);
      return 'contended';
    }
    if (isLockRace(error, lock)) return 'contended';
    throw error;
  }
  let status = 'contended';
  let cleanupError;
  try {
    const [pid, token] = fs.readFileSync(lock, 'utf8').trim().split(/\s+/);
    if (abandonedLocks.has(token) || !processIsAlive(Number(pid))) {
      fs.rmSync(lock);
      abandonedLocks.delete(token);
      status = 'cleared';
    } else {
      status = 'alive';
    }
  } catch (error) {
    if (!isLockRace(error, lock)) throw error;
  } finally {
    try {
      removeWithRetry(() => breaker);
    } catch (error) {
      if (isLockRace(error, lock)) abandonedLocks.add(breakToken);
      else cleanupError = error;
    }
  }
  if (cleanupError) throw cleanupError;
  return status;
}

// 硬链接一旦成功就已持锁，暂存目录交回给持锁者清理，不能把清理失败当作未取得锁。
function publishLock(lock, payload) {
  const staging = path.join(path.dirname(lock), `.write-${randomUUID()}`);
  fs.mkdirSync(staging, { mode: 0o700 });
  try {
    const pending = path.join(staging, 'pending');
    // 锁文件只在存活进程间互斥，内核页缓存对本机全部进程立即可见，不需要每次建锁都刷盘。
    fs.writeFileSync(pending, payload, { flag: 'wx' });
    const snap = fs.lstatSync(pending, { bigint: true }); // 硬链接出来的锁与它是同一个节点：链接之前就拿到节点号
    fs.linkSync(pending, lock);
    return { staging, snap };
  } catch (error) {
    try {
      removeWithRetry(() => locateOwned(staging), { recursive: true });
    } catch (cleanupError) {
      if (!isLockRace(cleanupError, staging, true)) throw cleanupError;
    }
    throw error;
  }
}

export function withFileLock(file, run, timeoutMs = 10_000, label = '账本') {
  const lock = `${file}.lock`;
  const deadline = performance.now() + amount(timeoutMs, 'lockTimeoutMs');
  // 凭据在建锁之前就定好：进程号给陈旧锁清理看，UUID 认这一次持锁。
  const token = randomUUID();
  const payload = `${process.pid} ${token}\n`;
  let held;
  // 节点号对得上就是自己的，不用开文件，句柄耗尽时照样能放锁；拿不到节点号（为 0）或对不上再读内容按凭据认。
  const mine = candidate => {
    const now = fs.lstatSync(candidate, { bigint: true, throwIfNoEntry: false });
    if (!now) return false;
    return (held.snap.ino > 0n && now.ino === held.snap.ino && now.dev === held.snap.dev) || fs.readFileSync(candidate, 'utf8') === payload;
  };
  // 锁所在目录从建锁那一刻起随时可能被轮换、原路径重建，原路径上的 .lock 就是新目录的锁：只认自己建的那个，兄弟目录列不出来就报错。
  const locate = () => locateOwned(lock, mine, true);
  // 删不掉不能报成功：登记凭据再把错误抛出去，故障过后本进程下一次取这把锁时回收它。
  const release = () => {
    try {
      removeWithRetry(locate);
    } catch (error) {
      abandonedLocks.add(token);
      throw error;
    }
  };

  let consecutive = 0;
  const previous = recentReleases.get(lock);
  const enterNow = performance.now();
  if (previous && enterNow >= previous.at && enterNow - previous.at < rapidReacquireWindowMs) {
    consecutive = previous.streak + 1;
    // 本进程紧循环连抢同一把锁且锁当前空闲时短暂让出一次窗口，避免把其他退避中的进程饿死。
    if (consecutive >= rapidReacquireStreakLimit && !fs.existsSync(lock) && deadline - enterNow > rapidReacquireYieldMs * 4) {
      Atomics.wait(sleeper, 0, 0, rapidReacquireYieldMs);
      consecutive = 0;
    }
  }

  let observedKey = null;
  let nextStaleCheckAt = performance.now() + lockGraceMs;
  let firstWait = true;
  for (let waitMs = lockGraceMs; ; ) {
    if (!fs.existsSync(lock)) {
      try {
        held = publishLock(lock, payload);
      } catch (error) {
        if (!isLockRace(error, lock)) throw error;
      }
      if (held) {
        // 硬链接刚成功目录就可能被轮换：自己的锁落进旧目录，原路径上是空的新目录或别人的锁。
        // 原路径上确实是自己的锁才进临界区；不是就回收掉，按剩余时间在原路径上重新取。
        let entered = false;
        try {
          removeWithRetry(() => locateOwned(held.staging), { recursive: true });
          entered = retrySharing(lock, () => mine(lock), 12, fs.constants.R_OK);
        } finally {
          if (!entered) release();
        }
        if (entered) break;
        held = undefined;
      }
    }
    const now = performance.now();
    const remaining = deadline - now;
    if (remaining <= 0) throw Object.assign(new Error(`等待${label}锁 ${lock} 超时：另一个进程正持有它，或锁所在目录不可写。`), { code: 'ETIMEDOUT' });
    const key = lockIdentity(lock);
    if (key !== observedKey) {
      observedKey = key;
      nextStaleCheckAt = now + lockGraceMs;
      if (!firstWait) waitMs = Math.min(waitMs, lockGraceMs);
    }
    const stepMs = firstWait
      ? Math.min(lockGraceMs, remaining)
      : Math.min(Math.max(2, Math.round(waitMs * (0.5 + Math.random() * 0.5))), remaining);
    Atomics.wait(sleeper, 0, 0, stepMs);
    firstWait = false;
    waitMs = Math.min(waitMs + 4, lockMaxBackoffMs);
    const afterWait = performance.now();
    // 短临界区先留给持锁者释放，不急着读 PID 或抢 .break；同一把已确认存活的锁按 staleRecheckMs 节流复核，减少 Windows 句柄争用。
    if (afterWait >= nextStaleCheckAt && deadline - afterWait >= 0 && fs.existsSync(lock)) {
      const afterKey = lockIdentity(lock);
      if (afterKey && afterKey === observedKey) {
        const probe = clearStaleLock(lock);
        if (probe === 'alive') nextStaleCheckAt = performance.now() + staleRecheckMs;
        else if (probe === 'cleared') {
          observedKey = null;
          nextStaleCheckAt = performance.now() + lockGraceMs;
        }
      } else {
        observedKey = afterKey;
        nextStaleCheckAt = afterWait + lockGraceMs;
      }
    }
  }
  // 临界区里目录还可能再被轮换：回调用它取「锁所在那一代」的目标路径，读写才落在自己锁住的目录里。
  const locked = () => {
    const at = locate();
    if (!at) throw Object.assign(new Error(`${label}锁在临界区内丢失。`), { code: 'ENOENT' });
    return at.slice(0, -'.lock'.length);
  };
  const ownsLock = candidate => retrySharing(candidate, () => mine(candidate), 12, fs.constants.R_OK);
  let result;
  try {
    result = run(locked, ownsLock);
  } catch (error) {
    try {
      release();
    } catch {
      // 回调的错误优先；删不掉的锁已登记凭据
    }
    throw error;
  }
  release();
  if (recentReleases.size > 64) recentReleases.clear();
  recentReleases.set(lock, { at: performance.now(), streak: consecutive });
  return result;
}

/**
 * 清理前采样并校验结算载荷。只有实际追加账本时才分配 seq。
 * 显卡秒：给了 gpuSeconds 就用它（调用方的实测优先，不与帧元数据相加，免得重复计）；没给就把 frameMetas 每帧的 timing.renderMs 加起来；
 * 两样都没给记 0 并标 gpuKnown: false。磁盘字节：给了 diskBytes 就用它；没给就实测 workspaceDir。
 */
export function prepareSettlement(entry) {
  const { frameMetas, tokensByTier = {}, workspaceDir } = plain(entry, '账本记录');
  if (frameMetas !== undefined && !Array.isArray(frameMetas)) throw new TypeError('frameMetas 必须是数组。');
  const tokens = { ...zeroTiers(), ...plain(tokensByTier, 'tokensByTier') };
  return checkSettlement({
    format: FORMAT,
    jobId: entry.jobId,
    attempt: entry.attempt === undefined ? 1 : entry.attempt,
    kind: entry.kind,
    ...(entry.handler !== undefined && { handler: entry.handler }),
    ...(entry.rev !== undefined && { rev: entry.rev }),
    status: entry.status,
    wallMs: entry.wallMs,
    // 先把毫秒加完再除一次，整数毫秒的帧就得到精确的秒数。
    gpuSeconds: entry.gpuSeconds !== undefined ? entry.gpuSeconds :
      (frameMetas ?? []).reduce((ms, meta) => ms + amount(meta?.timing?.renderMs, 'meta.timing.renderMs'), 0) / 1000,
    gpuKnown: entry.gpuSeconds !== undefined || frameMetas !== undefined,
    tokensByTier: tokens,
    totalTokens: TIERS.reduce((sum, tier) => sum + tokens[tier], 0),
    renderedFrames: entry.renderedFrames,
    deliveredFrames: entry.deliveredFrames,
    diskBytes: entry.diskBytes !== undefined || workspaceDir === undefined ? entry.diskBytes : measureDiskBytes(workspaceDir),
  });
}

export function appendSettlement(ledgerPath, settlement, { lockTimeoutMs } = {}) {
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  // shortcut: 每次追加都在锁里重读整本账来查重、取序号，单次 O(行数)；账本到十万行级再换成尾部索引。
  return withFileLock(ledgerPath, locked => {
    let target;
    let loaded;
    do {
      target = locked();
      loaded = load(target);
    } while (locked() !== target); // 读账途中目录被轮换，读到的可能是原路径上新目录的账：认回持锁的那一代重读
    const { content, rows } = loaded;
    const settled = rows.find(existing => existing.jobId === settlement.jobId && existing.attempt === settlement.attempt);
    if (settled) return settled;
    const seq = rows.reduce((max, existing) => Math.max(max, existing.seq), 0) + 1;
    if (!Number.isSafeInteger(seq) || seq < 1) throw new RangeError('作业账本序号已达安全整数上限。');
    const row = normalizeLedgerEntry({ ...settlement, seq });
    // 上一次写入断在半行或被人手改掉了结尾换行时，先补换行，新行不会接在旧行后面。
    fs.appendFileSync(target, `${content && !content.endsWith('\n') ? '\n' : ''}${JSON.stringify(row)}\n`, { flush: true });
    return row;
  }, lockTimeoutMs);
}

/** 同一 (jobId, attempt) 的重复结算交回首次写入的账本行。 */
export function appendJobLedger(ledgerPath, entry, options) {
  return appendSettlement(ledgerPath, prepareSettlement(entry), options);
}

/**
 * 汇总账本：传行数组，或账本路径（options 同 readJobLedger）。磁盘是存量不是流量，所以取峰值 maxDiskBytes，其余各维相加。
 * gpuUnknownRows 是没有显卡秒实测的行数：它不为 0 时，gpuSeconds 合计只是下限。
 */
export function summarizeJobLedger(rowsOrPath, options) {
  const rows = typeof rowsOrPath === 'string' ? readJobLedger(rowsOrPath, options) : rowsOrPath;
  if (!Array.isArray(rows)) throw new TypeError('汇总需要账本路径或行数组。');
  const sum = {
    count: rows.length,
    ...Object.fromEntries(STATUSES.map(status => [status, 0])),
    wallMs: 0,
    gpuSeconds: 0,
    gpuUnknownRows: 0,
    legacyRows: 0,
    tokensByTier: zeroTiers(),
    totalTokens: 0,
    renderedFrames: 0,
    deliveredFrames: 0,
    maxDiskBytes: 0,
  };
  rows.forEach((row, index) => {
    try {
      checkCosts(row);
    } catch (error) {
      error.message = `第 ${index + 1} 条账本记录无效：${error.message}`;
      throw error;
    }
    sum[row.status] += 1;
    sum.wallMs += row.wallMs;
    sum.gpuSeconds += row.gpuSeconds;
    if (row.gpuKnown === false) sum.gpuUnknownRows += 1;
    if (row.legacyApiRow === true) sum.legacyRows += 1;
    for (const tier of TIERS) sum.tokensByTier[tier] += row.tokensByTier[tier];
    sum.totalTokens += row.totalTokens;
    sum.renderedFrames += row.renderedFrames;
    sum.deliveredFrames += row.deliveredFrames;
    sum.maxDiskBytes = Math.max(sum.maxDiskBytes, row.diskBytes);
  });
  // 各档都不超过合计，所以查这三项就够了。
  for (const name of ['totalTokens', 'renderedFrames', 'deliveredFrames']) {
    if (!Number.isSafeInteger(sum[name])) throw new RangeError(`${name} 累计超出安全整数范围。`);
  }
  finite(sum.wallMs, 'wallMs 累计');
  finite(sum.gpuSeconds, 'gpuSeconds 累计');
  return sum;
}

/**
 * 渲染前报价：用草稿的实测耗时推终渲。
 * 一阶模型：单帧耗时与像素数、采样数成正比；墙钟按同一比例放大，保留草稿实测的墙钟与显卡秒之比。
 * 帧数、画幅与采样数只收正安全整数；报价不取整，溢出时报错而不是交回 Infinity。
 */
export function quoteFromDraft({ draftFrames, draftGpuSeconds, draftWallMs, draftSize, draftSamples, targetFrames, targetSize, targetSamples }) {
  const areaScale = area(targetSize, 'targetSize') / area(draftSize, 'draftSize');
  const sampleScale = positiveCount(targetSamples, 'targetSamples') / positiveCount(draftSamples, 'draftSamples');
  const scale = areaScale * sampleScale * positiveCount(targetFrames, 'targetFrames') / positiveCount(draftFrames, 'draftFrames');
  return {
    areaScale,
    sampleScale,
    perFrameGpuSeconds: positive(draftGpuSeconds, 'draftGpuSeconds') / draftFrames,
    estimatedGpuSeconds: finite(draftGpuSeconds * scale, 'estimatedGpuSeconds'),
    estimatedWallMs: finite(positive(draftWallMs, 'draftWallMs') * scale, 'estimatedWallMs'),
  };
}
