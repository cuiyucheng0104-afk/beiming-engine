// 北冥 API 服务进程收尾守卫：统一处理 SIGINT / SIGTERM / SIGHUP / IPC { type: 'stop' }，
// 收尾期间挡住外部抢先 process.exit，按单调时钟上限（主线程截止 + 独立 Worker 看门狗）可靠清理子进程树，
// 并将已核实或标明缺口的独立用量回执原子写入 BEIMING_USAGE_RECEIPT（拿不准绝不报假完整）。
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const STOP_DEADLINE_MS = 30_000;
export const USAGE_RECEIPT_ENV = 'BEIMING_USAGE_RECEIPT';

const EXIT_SIGINT = 130;
const EXIT_SIGTERM = 143;
const EXISTING_USAGE_MAX_BYTES = 2 << 20;
const DISALLOWED_USAGE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rs', '.wgsl', '.wesl', '.glsl',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.html', '.htm', '.css', '.md', '.txt',
  '.mp4', '.mov', '.mkv', '.webm', '.avi', '.wav', '.flac', '.mp3', '.aac', '.ogg',
  '.png', '.jpg', '.jpeg', '.webp', '.exr', '.gif', '.svg',
  '.ttf', '.otf', '.woff', '.woff2', '.stl', '.glb', '.gltf', '.blend',
  '.zip', '.tar', '.gz', '.7z', '.lock', '.toml', '.yaml', '.yml',
]);

function resolveCanonicalPath(p, depth = 0) {
  const abs = path.resolve(p);
  if (depth > 32) return abs;
  const parts = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync(cur);
      return parts.length ? path.join(real, ...parts.reverse()) : real;
    } catch (e) {
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') return abs;
      const lst = fs.lstatSync(cur, { throwIfNoEntry: false });
      if (lst?.isSymbolicLink()) {
        const target = path.resolve(path.dirname(cur), fs.readlinkSync(cur));
        return resolveCanonicalPath(parts.length ? path.join(target, ...parts.reverse()) : target, depth + 1);
      }
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      parts.push(path.basename(cur));
      cur = parent;
    }
  }
}

function isVerifiedUsageRecord(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return false;
  if (j.schemaVersion !== 1 || typeof j.command !== 'string' || !j.command.trim()) return false;
  if (j.usage && typeof j.usage === 'object' && !Array.isArray(j.usage) && typeof j.usage.final === 'boolean') return true;
  if (j.metered === true && typeof j.final === 'boolean') return true;
  return false;
}

function checkUsageTargetSafety(file) {
  const canon = resolveCanonicalPath(file);
  const rawExt = path.extname(file).toLowerCase();
  const canonExt = path.extname(canon).toLowerCase();
  if (DISALLOWED_USAGE_EXTS.has(rawExt) || DISALLOWED_USAGE_EXTS.has(canonExt)) {
    return { ok: false, reason: `禁止向源码或媒体文件扩展名写入计量记录（${canonExt || rawExt}）` };
  }
  const st = fs.statSync(canon, { throwIfNoEntry: false });
  if (st) {
    if (!st.isFile()) return { ok: false, reason: '目标路径已存在且不是常规文件' };
    if (st.size > EXISTING_USAGE_MAX_BYTES) return { ok: false, reason: '目标文件过大，拒绝覆盖' };
    let parsed = null;
    try { parsed = JSON.parse(fs.readFileSync(canon, 'utf8')); } catch {}
    if (!isVerifiedUsageRecord(parsed)) return { ok: false, reason: '目标路径已存在且不是已核验的计量记录' };
  }
  return { ok: true, reason: null };
}

function compactUsageRecords(records, limit = 128) {
  if (!Array.isArray(records) || records.length === 0) return [];
  if (records.length <= limit) return records;
  const head = Math.floor((limit - 1) / 2);
  const tail = limit - 1 - head;
  const mid = records.slice(head, records.length - tail);
  let omittedFinal = 0, omittedGap = 0, omittedMs = 0, omittedFrames = 0;
  for (const r of mid) {
    if (r?.status === 'final') {
      omittedFinal += 1;
      if (Number.isFinite(r.gpuSeconds)) omittedMs += Math.round(r.gpuSeconds * 1000);
      if (Number.isSafeInteger(r.renderedFrames)) omittedFrames += r.renderedFrames;
    } else {
      omittedGap += 1;
    }
  }
  return [
    ...records.slice(0, head),
    { summarized: true, omittedCount: mid.length, omittedFinal, omittedGap, gpuSeconds: +(omittedMs / 1000).toFixed(3), renderedFrames: omittedFrames },
    ...records.slice(records.length - tail),
  ];
}

/** 原子写出独立定长计量回执（BEIMING_USAGE_RECEIPT）；只认新建或已核验计量文件，绝不覆盖源码/媒体文件 */
export function writeUsageReceipt(body, { file = process.env[USAGE_RECEIPT_ENV] } = {}) {
  if (typeof file !== 'string' || !file.trim()) return false;
  const target = file.trim();
  const safety = checkUsageTargetSafety(target);
  if (!safety.ok) return false;
  const payload = {
    schemaVersion: 1,
    command: String(body?.command || 'beiming/api/cli.mjs serve'),
    metered: true,
    final: Boolean(body?.final),
    ...(body?.cost && { cost: body.cost }),
    ...(body?.costGap && { costGap: body.costGap }),
    ...(body?.partialCost && { partialCost: body.partialCost }),
    ...(Array.isArray(body?.usageRecords) && body.usageRecords.length > 0 && { usageRecords: compactUsageRecords(body.usageRecords) }),
  };
  const dir = path.dirname(target);
  let tmp = null, fd = null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (let i = 0; i < 16; i++) {
      const cand = `${target}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
      try { fd = fs.openSync(cand, 'wx'); tmp = cand; break; } catch (e) { if (e?.code !== 'EEXIST') throw e; }
    }
    if (!tmp) return false;
    fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
    return true;
  } catch {
    if (fd !== null) { try { fs.closeSync(fd); } catch {} }
    if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch {} }
    return false;
  }
}

/** POSIX 上同步清理本进程的所有后代进程与独立子进程组（绝不误伤本进程组与祖先进程） */
export function killDescendantTrees(parentPid = process.pid) {
  if (process.platform === 'win32') return 0;
  let out;
  try {
    out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
  } catch {
    return 0;
  }
  const rows = [];
  const byPid = new Map();
  const kids = new Map();
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length !== 3 || !parts.every(Number.isFinite)) continue;
    const row = { pid: parts[0], ppid: parts[1], pgid: parts[2] };
    rows.push(row);
    byPid.set(row.pid, row);
    if (!kids.has(row.ppid)) kids.set(row.ppid, []);
    kids.get(row.ppid).push(row);
  }
  const own = byPid.get(parentPid);
  const protectedPids = new Set([1, parentPid, process.pid]);
  const protectedGroups = new Set([0, 1]);
  if (own?.pgid > 1) protectedGroups.add(own.pgid);
  for (let cur = own?.ppid, depth = 0; cur > 1 && depth < 64; depth += 1) {
    protectedPids.add(cur);
    const anc = byPid.get(cur);
    if (anc?.pgid > 1) protectedGroups.add(anc.pgid);
    cur = anc?.ppid ?? 0;
  }
  const descendants = new Map();
  const queue = [parentPid];
  while (queue.length) {
    for (const child of kids.get(queue.shift()) ?? []) {
      if (protectedPids.has(child.pid) || descendants.has(child.pid)) continue;
      descendants.set(child.pid, child);
      queue.push(child.pid);
    }
  }
  const groups = new Set();
  for (const d of descendants.values()) {
    if (d.pgid > 1 && !protectedGroups.has(d.pgid)) groups.add(d.pgid);
  }
  for (const row of rows) {
    if (groups.has(row.pgid) && !protectedPids.has(row.pid) && !descendants.has(row.pid)) {
      descendants.set(row.pid, row);
    }
  }
  for (const g of groups) { try { process.kill(-g, 'SIGKILL'); } catch {} }
  for (const pid of descendants.keys()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  return descendants.size;
}

function startShutdownWatchdog(deadlineNs, parentPid = process.pid) {
  try {
    // 独立线程按共享单调时钟守候：主线程同步死锁时先清子进程树再强杀宿主进程，杜绝孤儿浏览器；
    // 用 data:text/javascript ESM URL，不受当前工作目录 package.json type 字段影响。
    const script = `
import { execFileSync, spawnSync } from 'node:child_process';
const deadline = ${deadlineNs}n;
const parentPid = ${parentPid};
function killTrees() {
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/PID', String(parentPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch {}
    return;
  }
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
    const rows = [];
    const byPid = new Map();
    const kids = new Map();
    for (const line of out.split('\\n')) {
      const p = line.trim().split(/\\s+/).map(Number);
      if (p.length !== 3 || !p.every(Number.isFinite)) continue;
      const r = { pid: p[0], ppid: p[1], pgid: p[2] };
      rows.push(r);
      byPid.set(r.pid, r);
      if (!kids.has(r.ppid)) kids.set(r.ppid, []);
      kids.get(r.ppid).push(r);
    }
    const own = byPid.get(parentPid);
    const protPids = new Set([1, parentPid]);
    const protGroups = new Set([0, 1]);
    if (own && own.pgid > 1) protGroups.add(own.pgid);
    for (let cur = own ? own.ppid : 0, d = 0; cur > 1 && d < 64; d += 1) {
      protPids.add(cur);
      const a = byPid.get(cur);
      if (a && a.pgid > 1) protGroups.add(a.pgid);
      cur = a ? a.ppid : 0;
    }
    const desc = new Map();
    const q = [parentPid];
    while (q.length) {
      for (const ch of kids.get(q.shift()) || []) {
        if (protPids.has(ch.pid) || desc.has(ch.pid)) continue;
        desc.set(ch.pid, ch);
        q.push(ch.pid);
      }
    }
    const groups = new Set();
    for (const d of desc.values()) if (d.pgid > 1 && !protGroups.has(d.pgid)) groups.add(d.pgid);
    for (const r of rows) if (groups.has(r.pgid) && !protPids.has(r.pid) && !desc.has(r.pid)) desc.set(r.pid, r);
    for (const g of groups) { try { process.kill(-g, 'SIGKILL'); } catch {} }
    for (const pid of desc.keys()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  } catch {}
}
function check() {
  const left = Number(deadline - process.hrtime.bigint()) / 1e6;
  if (left <= 0) {
    killTrees();
    try { process.kill(parentPid, 'SIGKILL'); } catch {}
    return;
  }
  setTimeout(check, Math.max(1, Math.ceil(left)));
}
check();
`;
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(script)}`));
    worker.on('error', () => {});
    worker.unref();
    return {
      stop() {
        worker.terminate().catch(() => {});
      },
    };
  } catch {
    return { stop() {} };
  }
}

function receiptBodyFromSummary(command, summary, fallbackGap) {
  if (summary?.complete === true && summary.cost && !summary.costGap) {
    return {
      command,
      final: true,
      cost: summary.cost,
      ...(Array.isArray(summary.usageRecords) && summary.usageRecords.length > 0 && { usageRecords: summary.usageRecords }),
    };
  }
  return {
    command,
    final: true,
    costGap: summary?.costGap || fallbackGap || 'cleanup-failed',
    ...(summary?.partialCost && { partialCost: summary.partialCost }),
    ...(Array.isArray(summary?.usageRecords) && summary.usageRecords.length > 0 && { usageRecords: summary.usageRecords }),
  };
}

/**
 * 为 API 服务进程安装信号与 IPC 停止收尾处理。
 * 支持在 startServer 完成前先安装（经 setApi 绑定实例），确保启动途中收到信号也能可靠收尾。
 */
export function installServerShutdown({
  api = null,
  stopDeadlineMs = STOP_DEADLINE_MS,
  receiptFile = process.env[USAGE_RECEIPT_ENV] || null,
  command = 'beiming/api/cli.mjs serve',
} = {}) {
  const limitMs = Number.isFinite(stopDeadlineMs) && stopDeadlineMs > 0 ? Math.round(stopDeadlineMs) : STOP_DEADLINE_MS;
  const realExit = process.exit.bind(process);
  let boundApi = api;
  let signalled = false;
  let closeStarted = false;
  let finalized = false;
  let pendingCode = null;
  let activeDeadlineNs = null;
  let disposed = false;
  let mainTimer = null;
  let watchdog = null;

  if (receiptFile) {
    writeUsageReceipt({ command, final: false }, { file: receiptFile });
  }

  const readSummary = (opts) => {
    try {
      return typeof boundApi?.usageSummary === 'function' ? boundApi.usageSummary(opts) : null;
    } catch {
      return null;
    }
  };

  const exitFlushed = (code) => {
    clearTimeout(mainTimer);
    watchdog?.stop();
    let exited = false;
    const bye = () => {
      if (exited) return;
      exited = true;
      realExit(code);
    };
    const flushTimer = setTimeout(bye, 500);
    flushTimer.unref?.();
    try {
      process.stdout.write('', () => {
        try { process.stderr.write('', bye); } catch { bye(); }
      });
    } catch {
      bye();
    }
  };

  const forceExitWithGap = (code, gap) => {
    if (finalized) return;
    finalized = true;
    if (receiptFile) {
      const summary = readSummary({ complete: false, costGap: gap });
      writeUsageReceipt(receiptBodyFromSummary(command, summary, gap), { file: receiptFile });
    }
    killDescendantTrees(process.pid);
    clearTimeout(mainTimer);
    watchdog?.stop();
    realExit(code);
  };

  const finalizeClose = (code, closeRes) => {
    if (finalized) return;
    if (activeDeadlineNs !== null && process.hrtime.bigint() >= activeDeadlineNs) {
      forceExitWithGap(code, 'shutdown-timeout');
      return;
    }
    finalized = true;
    const complete = Boolean(closeRes?.complete);
    const costGap = closeRes?.costGap ?? (complete ? null : 'cleanup-failed');
    const summary = closeRes?.usage ?? readSummary({ complete, costGap });
    const trulyComplete = Boolean(complete && summary?.complete !== false && !summary?.costGap);
    if (!trulyComplete) {
      killDescendantTrees(process.pid);
    }
    if (receiptFile) {
      if (trulyComplete) {
        const finalSummary = summary ?? { complete: true, cost: { gpuSeconds: 0, renderedFrames: 0 }, costGap: null, usageRecords: [] };
        writeUsageReceipt(receiptBodyFromSummary(command, finalSummary, null), { file: receiptFile });
      } else {
        writeUsageReceipt(receiptBodyFromSummary(command, summary, costGap || 'cleanup-failed'), { file: receiptFile });
      }
    }
    if (activeDeadlineNs !== null && process.hrtime.bigint() >= activeDeadlineNs) {
      killDescendantTrees(process.pid);
      clearTimeout(mainTimer);
      watchdog?.stop();
      realExit(code);
      return;
    }
    exitFlushed(code);
  };

  const closeBoundApi = (code) => {
    if (!boundApi || finalized || closeStarted) return;
    closeStarted = true;
    const leftMs = activeDeadlineNs !== null
      ? Math.max(1, Math.floor(Number(activeDeadlineNs - process.hrtime.bigint()) / 1e6))
      : limitMs;
    Promise.resolve()
      .then(() => boundApi.close({ timeoutMs: leftMs }))
      .then(
        (res) => finalizeClose(code, res ?? { complete: true }),
        () => finalizeClose(code, { complete: false, costGap: 'cleanup-failed' }),
      );
  };

  const runShutdown = (code) => {
    activeDeadlineNs = process.hrtime.bigint() + BigInt(limitMs) * 1_000_000n;
    // 停止期间挡住任何外部代码（含浏览器启动器）抢先 process.exit
    process.exit = () => {};

    const armMainDeadline = () => {
      const leftMs = Number(activeDeadlineNs - process.hrtime.bigint()) / 1e6;
      if (leftMs <= 0) {
        forceExitWithGap(code, 'shutdown-timeout');
        return;
      }
      mainTimer = setTimeout(armMainDeadline, Math.max(1, Math.ceil(leftMs)));
    };
    armMainDeadline();
    // 独立线程看门狗滞后 250ms：优先让主线程定时器写完 shutdown-timeout 回执；主线程若同步死锁则由看门狗兜底强杀整棵进程树
    watchdog = startShutdownWatchdog(activeDeadlineNs + 250_000_000n, process.pid);

    closeBoundApi(code);
  };

  const onSignal = (sig) => {
    if (disposed) return;
    const code = sig === 'SIGINT' ? EXIT_SIGINT : EXIT_SIGTERM;
    if (signalled) {
      forceExitWithGap(code, 'interrupted-force-exit');
      return;
    }
    signalled = true;
    pendingCode = code;
    runShutdown(code);
  };

  const handlers = [
    ['SIGINT', () => onSignal('SIGINT')],
    ['SIGTERM', () => onSignal('SIGTERM')],
    ['SIGHUP', () => onSignal('SIGHUP')],
  ];
  for (const [sig, fn] of handlers) process.on(sig, fn);

  let onIpc = null;
  if (process.send) {
    onIpc = (m) => { if (m?.type === 'stop') onSignal('SIGTERM'); };
    process.on('message', onIpc);
    process.channel?.unref?.();
  }

  return {
    isSignalled: () => signalled,
    setApi(nextApi) {
      boundApi = nextApi;
      if (signalled && pendingCode !== null) closeBoundApi(pendingCode);
    },
    abortStartup(gap = 'startup-failed') {
      if (signalled && pendingCode !== null) {
        forceExitWithGap(pendingCode, gap);
        return true;
      }
      this.dispose();
      return false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const [sig, fn] of handlers) process.removeListener(sig, fn);
      if (onIpc) process.removeListener('message', onIpc);
      clearTimeout(mainTimer);
      watchdog?.stop();
      if (!finalized) process.exit = realExit;
    },
  };
}
