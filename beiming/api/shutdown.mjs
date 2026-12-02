// 北冥 API 服务进程收尾守卫：
// 1. 监督进程（superviseServerProcess）：在主线程之外独立接收 SIGINT / SIGTERM / SIGHUP / IPC { type: 'stop' }，
//    即使服务工作进程主线程正处于同步阻塞，也能严格按单调时钟上限强杀整棵受管进程树并保全最新核实证据。
// 2. 服务进程内守卫（installServerShutdown）：收尾期间屏蔽外部抢先 process.exit，预热共享内存单调看门狗，
//    跨平台（POSIX 受管后代树 + Windows taskkill /T /F）清理子进程树，绝不误伤共享进程组的旁观进程，
//    并将已核实或标明缺口的独立计量回执原子写入 BEIMING_USAGE_RECEIPT（拒绝覆盖源码/媒体/未核验文件/末级符号链接）。
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { killProcessTreePid, listManagedPids } from '../host/page/gpu.mjs';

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
      let lst;
      try { lst = fs.lstatSync(cur, { throwIfNoEntry: false }); } catch { return abs; }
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

/**
 * 守卫独立回执目标路径：
 * - 全部文件系统探测均在 try/catch 内隔离（如 /dev/null/usage.json 抛 ENOTDIR 时安全返回 ok: false）；
 * - 显式拒绝末级符号链接（含普通链接与悬空链接）及悬空父目录链接；
 * - 拒绝源码/媒体扩展名，仅允许新建或覆盖已核验的计量 JSON 文件。
 */
export function checkUsageTargetSafety(file) {
  try {
    if (typeof file !== 'string' || !file.trim()) return { ok: false, reason: '回执路径为空' };
    const abs = path.resolve(file.trim());
    const rawExt = path.extname(abs).toLowerCase();
    if (DISALLOWED_USAGE_EXTS.has(rawExt)) {
      return { ok: false, reason: `禁止向源码或媒体文件扩展名写入计量记录（${rawExt}）` };
    }
    const rawLstat = fs.lstatSync(abs, { throwIfNoEntry: false });
    if (rawLstat?.isSymbolicLink()) {
      return { ok: false, reason: '目标路径是符号链接，拒绝写入或替换' };
    }
    const rawParent = path.dirname(abs);
    const parentLstat = fs.lstatSync(rawParent, { throwIfNoEntry: false });
    if (parentLstat?.isSymbolicLink() && !fs.existsSync(rawParent)) {
      return { ok: false, reason: '目标父目录是悬空符号链接，拒绝写入' };
    }
    const canonParent = resolveCanonicalPath(rawParent);
    const parentStat = fs.statSync(canonParent, { throwIfNoEntry: false });
    if (parentStat && !parentStat.isDirectory()) {
      return { ok: false, reason: '目标父路径已存在且不是目录' };
    }
    const resolvedTarget = path.join(canonParent, path.basename(abs));
    const targetExt = path.extname(resolvedTarget).toLowerCase();
    if (DISALLOWED_USAGE_EXTS.has(targetExt)) {
      return { ok: false, reason: `禁止向源码或媒体文件扩展名写入计量记录（${targetExt}）` };
    }
    const targetLstat = fs.lstatSync(resolvedTarget, { throwIfNoEntry: false });
    if (targetLstat?.isSymbolicLink()) {
      return { ok: false, reason: '解析后的目标路径是符号链接，拒绝写入或替换' };
    }
    const st = fs.statSync(resolvedTarget, { throwIfNoEntry: false });
    if (st) {
      if (!st.isFile()) return { ok: false, reason: '目标路径已存在且不是常规文件' };
      if (st.size > EXISTING_USAGE_MAX_BYTES) return { ok: false, reason: '目标文件过大，拒绝覆盖' };
      let parsed = null;
      try { parsed = JSON.parse(fs.readFileSync(resolvedTarget, 'utf8')); } catch {}
      if (!isVerifiedUsageRecord(parsed)) return { ok: false, reason: '目标路径已存在且不是已核验的计量记录' };
    }
    return { ok: true, target: resolvedTarget, dir: canonParent, reason: null };
  } catch (e) {
    return { ok: false, reason: `回执路径校验失败（${e?.code ?? e?.message ?? 'unknown'}）` };
  }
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

/** 原子写出独立定长计量回执（BEIMING_USAGE_RECEIPT）；全程异常隔离，绝不抛错阻断信号注册或进程树清理 */
export function writeUsageReceipt(body, { file = process.env[USAGE_RECEIPT_ENV] } = {}) {
  let tmp = null, fd = null;
  try {
    if (typeof file !== 'string' || !file.trim()) return false;
    const safety = checkUsageTargetSafety(file);
    if (!safety.ok) return false;
    const target = safety.target;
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
    fs.mkdirSync(safety.dir, { recursive: true });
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

function listWindowsDirectChildren(parentPid, execFileSyncImpl = execFileSync) {
  if (!Number.isSafeInteger(parentPid) || parentPid <= 1) return [];
  try {
    const out = execFileSyncImpl(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${parentPid}').ProcessId`],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    );
    return out.split(/\s+/).map(Number).filter((p) => Number.isSafeInteger(p) && p > 4 && p !== parentPid);
  } catch {
    return [];
  }
}

/**
 * 跨平台同步清理受管子进程树（主线程强退、看门狗与监督进程共用同一套所有权规则）：
 * - Windows：合并已登记受管 PID 与当前父进程的直接子进程，逐根执行 taskkill /PID <pid> /T /F（不提前杀父进程自身）；
 * - POSIX：仅沿父子关系收集受管/后代进程，仅对后代自建进程组（pgid === pid 且非受保护组）按组强杀，绝不误杀共享进程组的旁观进程。
 */
export function killManagedProcessTrees({
  parentPid = process.pid,
  managedPids = listManagedPids(),
  includeChildrenOfParent = true,
  platform = process.platform,
  execFileSyncImpl = execFileSync,
  spawnSyncImpl = spawnSync,
  killImpl = process.kill.bind(process),
} = {}) {
  const roots = new Set();
  for (const p of managedPids ?? []) {
    if (Number.isSafeInteger(p) && p > 1 && p !== process.pid && p !== parentPid) roots.add(p);
  }
  if (platform === 'win32') {
    if (includeChildrenOfParent) {
      for (const ch of listWindowsDirectChildren(parentPid, execFileSyncImpl)) roots.add(ch);
    }
    let count = 0;
    for (const pid of roots) {
      try {
        spawnSyncImpl('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
        count += 1;
      } catch {}
    }
    return count;
  }
  let out;
  try {
    out = execFileSyncImpl('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
  } catch {
    for (const pid of roots) { try { killImpl(pid, 'SIGKILL'); } catch {} }
    return roots.size;
  }
  const rows = [], byPid = new Map(), kids = new Map();
  for (const line of out.split('\n')) {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length !== 3 || !parts.every(Number.isFinite)) continue;
    const row = { pid: parts[0], ppid: parts[1], pgid: parts[2] };
    rows.push(row);
    byPid.set(row.pid, row);
    (kids.get(row.ppid) ?? kids.set(row.ppid, []).get(row.ppid)).push(row);
  }
  const own = byPid.get(parentPid) ?? byPid.get(process.pid);
  const protectedPids = new Set([1, parentPid, process.pid]);
  const protectedGroups = new Set([0, 1]);
  if (own?.pgid > 1) protectedGroups.add(own.pgid);
  const selfRow = byPid.get(process.pid);
  if (selfRow?.pgid > 1) protectedGroups.add(selfRow.pgid);
  for (let cur = own?.ppid, depth = 0; cur > 1 && depth < 64; depth += 1) {
    protectedPids.add(cur);
    const anc = byPid.get(cur);
    if (anc?.pgid > 1) protectedGroups.add(anc.pgid);
    cur = anc?.ppid ?? 0;
  }
  const descendants = new Map();
  const queue = [];
  if (includeChildrenOfParent) queue.push(parentPid);
  for (const pid of roots) {
    if (!protectedPids.has(pid)) {
      descendants.set(pid, byPid.get(pid) ?? { pid, ppid: 0, pgid: 0 });
      queue.push(pid);
    }
  }
  while (queue.length) {
    for (const child of kids.get(queue.shift()) ?? []) {
      if (protectedPids.has(child.pid) || descendants.has(child.pid)) continue;
      descendants.set(child.pid, child);
      queue.push(child.pid);
    }
  }
  // 仅认由本进程后代自建的进程组（pgid === pid），绝不把共享外部进程组的旁观进程纳入强杀
  const ownedGroups = new Set();
  for (const d of descendants.values()) {
    if (d.pgid === d.pid && d.pgid > 1 && !protectedGroups.has(d.pgid)) ownedGroups.add(d.pgid);
  }
  for (const row of rows) {
    if (ownedGroups.has(row.pgid) && !protectedPids.has(row.pid) && !descendants.has(row.pid)) {
      descendants.set(row.pid, row);
    }
  }
  for (const g of ownedGroups) { try { killImpl(-g, 'SIGKILL'); } catch {} }
  for (const pid of descendants.keys()) { try { killImpl(pid, 'SIGKILL'); } catch {} }
  return descendants.size;
}

export const killDescendantTrees = (parentPid = process.pid) => killManagedProcessTrees({ parentPid });

function createPrewarmedWatchdog(parentPid = process.pid) {
  try {
    const sab = new SharedArrayBuffer(16);
    const ctrl = new Int32Array(sab, 0, 2); // [0]: 0=idle, 1=armed, 2=stop
    const deadlineView = new BigInt64Array(sab, 8, 1);
    const script = `
import { execFileSync, spawnSync } from 'node:child_process';
import { workerData } from 'node:worker_threads';
const { sab, parentPid } = workerData;
const ctrl = new Int32Array(sab, 0, 2);
const deadlineView = new BigInt64Array(sab, 8, 1);
function killTrees() {
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', "(Get-CimInstance Win32_Process -Filter 'ParentProcessId=" + parentPid + "').ProcessId"], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
      for (const pid of out.split(/\\s+/).map(Number)) {
        if (Number.isSafeInteger(pid) && pid > 4 && pid !== parentPid) {
          try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 4000 }); } catch {}
        }
      }
    } catch {}
    try { spawnSync('taskkill', ['/PID', String(parentPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch {}
    return;
  }
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
    const rows = [], byPid = new Map(), kids = new Map();
    for (const line of out.split('\\n')) {
      const p = line.trim().split(/\\s+/).map(Number);
      if (p.length !== 3 || !p.every(Number.isFinite)) continue;
      const r = { pid: p[0], ppid: p[1], pgid: p[2] };
      rows.push(r); byPid.set(r.pid, r);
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
    const desc = new Map(), q = [parentPid];
    while (q.length) {
      for (const ch of kids.get(q.shift()) || []) {
        if (protPids.has(ch.pid) || desc.has(ch.pid)) continue;
        desc.set(ch.pid, ch);
        q.push(ch.pid);
      }
    }
    const ownedGroups = new Set();
    for (const d of desc.values()) if (d.pgid === d.pid && d.pgid > 1 && !protGroups.has(d.pgid)) ownedGroups.add(d.pgid);
    for (const r of rows) if (ownedGroups.has(r.pgid) && !protPids.has(r.pid) && !desc.has(r.pid)) desc.set(r.pid, r);
    for (const g of ownedGroups) { try { process.kill(-g, 'SIGKILL'); } catch {} }
    for (const pid of desc.keys()) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  } catch {}
  try { process.kill(parentPid, 'SIGKILL'); } catch {}
}
for (;;) {
  const st = Atomics.load(ctrl, 0);
  if (st === 2) break;
  if (st === 0) {
    Atomics.wait(ctrl, 0, 0);
    continue;
  }
  const deadline = Atomics.load(deadlineView, 0);
  const leftMs = Number(deadline - process.hrtime.bigint()) / 1e6;
  if (leftMs <= 0) {
    killTrees();
    break;
  }
  Atomics.wait(ctrl, 0, 1, Math.max(1, Math.min(250, Math.ceil(leftMs))));
}
`;
    const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(script)}`), { workerData: { sab, parentPid } });
    worker.on('error', () => {});
    worker.unref();
    return {
      arm(deadlineNs) {
        Atomics.store(deadlineView, 0, deadlineNs);
        Atomics.store(ctrl, 0, 1);
        Atomics.notify(ctrl, 0, 1);
      },
      stop() {
        Atomics.store(ctrl, 0, 2);
        Atomics.notify(ctrl, 0, 1);
        worker.terminate().catch(() => {});
      },
    };
  } catch {
    return { arm() {}, stop() {} };
  }
}

function receiptBodyFromSummary(command, summary, fallbackGap, { final = true } = {}) {
  if (final && summary?.complete === true && summary.cost && !summary.costGap) {
    return {
      command,
      final: true,
      cost: summary.cost,
      ...(Array.isArray(summary.usageRecords) && summary.usageRecords.length > 0 && { usageRecords: summary.usageRecords }),
    };
  }
  const partial = summary?.partialCost ?? summary?.cost ?? null;
  return {
    command,
    final,
    costGap: summary?.costGap || fallbackGap || 'cleanup-failed',
    ...(partial && { partialCost: partial }),
    ...(Array.isArray(summary?.usageRecords) && summary.usageRecords.length > 0 && { usageRecords: summary.usageRecords }),
  };
}

function isReceiptFinalized(file) {
  try {
    if (!file) return false;
    const safety = checkUsageTargetSafety(file);
    if (!safety.ok) return false;
    const raw = fs.readFileSync(safety.target, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed?.metered === true && parsed?.final === true;
  } catch {
    return false;
  }
}

/**
 * 在独立监督进程中托管服务工作进程：
 * 监督进程不执行任何阻塞操作，可即时响应 SIGINT / SIGTERM / SIGHUP / IPC { type: 'stop' } 并严格按单调时钟上限
 * 强杀已阻塞的工作进程及其整棵子进程树，绝不因工作进程主线程预阻塞而推迟硬截止。
 */
export function superviseServerProcess({
  execPath = process.execPath,
  args,
  env = process.env,
  stopDeadlineMs = STOP_DEADLINE_MS,
  receiptFile = env[USAGE_RECEIPT_ENV] || null,
  command = 'beiming/api/cli.mjs serve',
} = {}) {
  const limitMs = Number.isFinite(stopDeadlineMs) && stopDeadlineMs > 0 ? Math.round(stopDeadlineMs) : STOP_DEADLINE_MS;
  const realExit = process.exit.bind(process);
  if (receiptFile) {
    writeUsageReceipt({ command, final: false }, { file: receiptFile });
  }
  const child = spawn(execPath, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  child.stdout?.on('data', (chunk) => { try { process.stdout.write(chunk); } catch {} });
  child.stderr?.on('data', (chunk) => { try { process.stderr.write(chunk); } catch {} });

  let signalled = false;
  let shuttingCode = null;
  let finished = false;
  let deadlineTimer = null;
  let lastSummary = null;

  child.on('message', (msg) => {
    if (msg?.type === 'usage' && msg.summary && typeof msg.summary === 'object') {
      lastSummary = msg.summary;
    }
  });

  const killWorkerTree = () => {
    if (child.pid) {
      killManagedProcessTrees({ parentPid: child.pid, managedPids: [child.pid], includeChildrenOfParent: true });
      killProcessTreePid(child.pid);
    }
    try { child.kill('SIGKILL'); } catch {}
  };

  const finishWithExit = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(deadlineTimer);
    cleanupListeners();
    let exited = false;
    const bye = () => {
      if (exited) return;
      exited = true;
      realExit(code);
    };
    const flushTimer = setTimeout(bye, 300);
    flushTimer.unref?.();
    try {
      process.stdout.write('', () => {
        try { process.stderr.write('', bye); } catch { bye(); }
      });
    } catch {
      bye();
    }
  };

  const forceTerminate = (code, gap) => {
    if (finished) return;
    killWorkerTree();
    try {
      if (receiptFile && !isReceiptFinalized(receiptFile)) {
        writeUsageReceipt(receiptBodyFromSummary(command, lastSummary, gap, { final: false }), { file: receiptFile });
      }
    } catch {}
    finishWithExit(code);
  };

  const onStop = (sig, explicitCode) => {
    const code = explicitCode ?? (sig === 'SIGINT' ? EXIT_SIGINT : EXIT_SIGTERM);
    if (finished) return;
    if (signalled) {
      forceTerminate(code, 'interrupted-force-exit');
      return;
    }
    signalled = true;
    shuttingCode = code;
    const deadlineNs = process.hrtime.bigint() + BigInt(limitMs) * 1_000_000n;
    const arm = () => {
      const leftMs = Number(deadlineNs - process.hrtime.bigint()) / 1e6;
      if (leftMs <= 0) {
        forceTerminate(code, 'shutdown-timeout');
        return;
      }
      deadlineTimer = setTimeout(arm, Math.max(1, Math.ceil(leftMs)));
    };
    arm();
    try {
      if (child.connected) child.send({ type: 'stop', code, signal: sig, force: false });
      else if (process.platform !== 'win32' && child.pid) process.kill(child.pid, sig === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
    } catch {
      try { if (process.platform !== 'win32' && child.pid) process.kill(child.pid, 'SIGTERM'); } catch {}
    }
  };

  const sigHandlers = [
    ['SIGINT', () => onStop('SIGINT', EXIT_SIGINT)],
    ['SIGTERM', () => onStop('SIGTERM', EXIT_SIGTERM)],
    ['SIGHUP', () => onStop('SIGHUP', EXIT_SIGTERM)],
  ];
  for (const [sig, fn] of sigHandlers) process.on(sig, fn);
  let onParentIpc = null;
  if (process.send) {
    onParentIpc = (m) => { if (m?.type === 'stop') onStop('SIGTERM', EXIT_SIGTERM); };
    process.on('message', onParentIpc);
    process.channel?.unref?.();
  }
  const cleanupListeners = () => {
    for (const [sig, fn] of sigHandlers) process.removeListener(sig, fn);
    if (onParentIpc) process.removeListener('message', onParentIpc);
  };

  return new Promise((resolve) => {
    child.once('error', () => {
      forceTerminate(signalled ? shuttingCode : 1, 'worker-spawn-failed');
      resolve();
    });
    child.once('exit', (code, signal) => {
      if (finished) return resolve();
      const exitCode = signalled
        ? (code === EXIT_SIGINT || code === EXIT_SIGTERM ? code : shuttingCode)
        : (code ?? (signal ? 1 : 0));
      finishWithExit(exitCode);
      resolve();
    });
  });
}

/**
 * 为 API 服务进程安装信号与 IPC 停止收尾处理。
 * 支持在 startServer 完成前先安装（经 setApi 绑定实例），预热共享内存看门狗并在收尾期屏蔽外部抢先 process.exit。
 */
export function installServerShutdown({
  api = null,
  stopDeadlineMs = STOP_DEADLINE_MS,
  receiptFile = process.env[USAGE_RECEIPT_ENV] || null,
  command = 'beiming/api/cli.mjs serve',
  isSupervisedWorker = false,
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
  const watchdog = createPrewarmedWatchdog(process.pid);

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
    watchdog.stop();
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
    try {
      if (receiptFile) {
        const summary = readSummary({ complete: false, costGap: gap });
        writeUsageReceipt(receiptBodyFromSummary(command, summary, gap), { file: receiptFile });
      }
    } catch {}
    try { killManagedProcessTrees({ parentPid: process.pid }); } catch {}
    clearTimeout(mainTimer);
    watchdog.stop();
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
      try { killManagedProcessTrees({ parentPid: process.pid }); } catch {}
    }
    try {
      if (receiptFile) {
        if (trulyComplete) {
          const finalSummary = summary ?? { complete: true, cost: { gpuSeconds: 0, renderedFrames: 0 }, costGap: null, usageRecords: [] };
          writeUsageReceipt(receiptBodyFromSummary(command, finalSummary, null), { file: receiptFile });
        } else {
          writeUsageReceipt(receiptBodyFromSummary(command, summary, costGap || 'cleanup-failed'), { file: receiptFile });
        }
      }
    } catch {}
    if (activeDeadlineNs !== null && process.hrtime.bigint() >= activeDeadlineNs) {
      try { killManagedProcessTrees({ parentPid: process.pid }); } catch {}
      clearTimeout(mainTimer);
      watchdog.stop();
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
    // 预热看门狗滞后 200ms：优先让主线程写完 shutdown-timeout 回执；主线程同步死锁时立刻兜底强杀整棵受管进程树
    watchdog.arm(activeDeadlineNs + 200_000_000n);

    closeBoundApi(code);
  };

  const onSignal = (sig, explicitCode, { fromSupervisor = false, force = false } = {}) => {
    if (disposed) return;
    const code = explicitCode ?? (sig === 'SIGINT' ? EXIT_SIGINT : EXIT_SIGTERM);
    if (signalled) {
      // 终端进程组同时向监督进程与工作进程投递首个 SIGINT 时，忽略监督进程随后转发的 force: false 重复停机通知，防止单次 Ctrl-C 触发强退
      if (isSupervisedWorker && !force) return;
      forceExitWithGap(code, 'interrupted-force-exit');
      return;
    }
    signalled = true;
    pendingCode = code;
    void fromSupervisor;
    runShutdown(code);
  };

  const handlers = [
    ['SIGINT', () => onSignal('SIGINT', EXIT_SIGINT)],
    ['SIGTERM', () => onSignal('SIGTERM', EXIT_SIGTERM)],
    ['SIGHUP', () => onSignal('SIGHUP', EXIT_SIGTERM)],
  ];
  for (const [sig, fn] of handlers) process.on(sig, fn);

  let onIpc = null;
  if (process.send) {
    onIpc = (m) => {
      if (m?.type === 'stop') {
        const code = m.code === EXIT_SIGINT ? EXIT_SIGINT : EXIT_SIGTERM;
        onSignal(code === EXIT_SIGINT ? 'SIGINT' : 'SIGTERM', code, { fromSupervisor: true, force: m.force === true });
      }
    };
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
      watchdog.stop();
      if (!finalized) process.exit = realExit;
    },
  };
}
