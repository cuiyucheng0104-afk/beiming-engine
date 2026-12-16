// 北冥仓库 · 出片编排 · 子进程：超时、无输出看门狗、整棵进程树清理、信号转发、临时目录隔离。
// 现有渲染器（engine/render/{still,video}.mjs、mux.sh、native.mjs）在页面报错、缺 ffmpeg、收到 SIGTERM 时会挂住或留下
// 无头 Chrome / ffmpeg（加固计划 TOOLS-01、CODE-02）；这里在编排层兜住：任何失败路径都先收集整棵子进程树再逐个结束。
//
//   exec(cmd, args, { cwd, env, label, timeoutSec, stallSec, logFile, quiet, input, okCodes, sweep, ipcStop }) → Promise<{ code, stdout, stderr, seconds }>
//     ipcStop：子进程带 IPC 通道（Node 程序）。要停它时先发 { type: 'stop' }、最多等 STOP_GRACE_MS 让它自己收尾退出
//     （跨平台；Windows 上没有能让对方收尾的信号），等不到再结束整棵进程树
//     退出码非 0 → FilmError(1)；命令不存在 → FilmError(3)；超时 / 看门狗 → 结束进程树后 FilmError(124)
//     子进程的 stdout / stderr 都转给本进程的 stderr（stdout 只留给 --json 信封），同时写进 logFile；quiet 时只收集不转发
//     sweep（默认 true）：子进程正常退出后再扫一次它的进程组，结束遗留的孙进程（ffprobe 这类一次性查询传 false）
//   killAll(opts?)    结束所有在跑的子进程树并返回 { count, allExited, results }（信号处理与异常退出时调用）
//   which(cmd)        在 PATH 里找可执行文件（Windows 认 PATHEXT），找不到返回 null
//   isolatedEnv(base, tmpDir)  把 TMPDIR / TMP / TEMP 指到运行目录内，结束后整体删掉，$TMPDIR 不留文件
//
// 进程树：POSIX 上子进程以 detached 启动（自成进程组）；Playwright 也把浏览器放进独立进程组，所以只杀进程组不够——
// 先用 ps 列出整棵子孙树（在父进程死掉、子孙被系统收养之前），再对每个进程和它的进程组发 SIGTERM，宽限后 SIGKILL。
// Windows 上用 taskkill /T /F 结束整棵树。不会碰到本进程自己的进程组。
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EXIT, FilmError } from './exit.mjs';

const WIN = process.platform === 'win32';
const active = new Set();   // { child, label }

export function which(cmd) {
  if (!cmd) return null;
  if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) return fs.existsSync(cmd) ? cmd : null;
  const exts = WIN ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').map(e => e.toLowerCase()) : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, WIN && !path.extname(cmd) ? cmd + ext : cmd);
      try { if (fs.statSync(p).isFile()) return p; } catch { /* 下一个 */ }
    }
  }
  return null;
}

function psTable() {
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 5000 });
    return out.split('\n').map(l => l.trim().split(/\s+/).map(Number)).filter(r => r.length === 3 && r.every(Number.isFinite))
      .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));
  } catch { return []; }
}

// 以 root 为根的整棵树（按父子关系），再并上这些进程所在进程组的全部成员（父进程已死、成员被收养的情况）
function treeOf(rootPid, ownGroup) {
  const rows = psTable();
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
  const tree = new Map([[rootPid, { pid: rootPid, pgid: rootPid }]]);
  const queue = [rootPid];
  while (queue.length) for (const k of kids.get(queue.shift()) || []) if (!tree.has(k.pid)) { tree.set(k.pid, k); queue.push(k.pid); }
  const groups = new Set([...tree.values()].map(p => p.pgid).filter(g => g > 1 && g !== ownGroup));
  for (const r of rows) if (groups.has(r.pgid) && !tree.has(r.pid)) tree.set(r.pid, r);
  tree.delete(process.pid);
  return { procs: [...tree.values()], groups: [...groups] };
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
let ownGroup = null;
function myGroup() {
  if (ownGroup !== null || WIN) return ownGroup;
  try { ownGroup = Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8', timeout: 5000 }).trim()); } catch { ownGroup = -1; }
  return ownGroup;
}

const WIN_SNAPSHOT_TIMEOUT_MS = 5000;
const WIN_TASKKILL_TIMEOUT_MS = 15000;
const WIN_MIN_STEP_MS = 100;
export const DEFAULT_KILL_ALL_DEADLINE_MS = 25000;

const WIN_PS_SNAPSHOT_CMD = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; start = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' } } } | ConvertTo-Json -Compress";

function resolveDeadlineAt({ deadlineAt = null, deadlineMs = null } = {}, fallbackMs = null, now = () => performance.now()) {
  if (typeof deadlineAt === 'number' && Number.isFinite(deadlineAt)) return deadlineAt;
  if (typeof deadlineMs === 'number' && Number.isFinite(deadlineMs) && deadlineMs >= 0) return now() + deadlineMs;
  if (typeof fallbackMs === 'number' && Number.isFinite(fallbackMs) && fallbackMs >= 0) return now() + fallbackMs;
  return null;
}

function stepSyncTimeout(capMs, deadlineAt, now = () => performance.now(), minMs = WIN_MIN_STEP_MS) {
  if (deadlineAt === null) return capMs;
  const left = deadlineAt - now();
  if (left <= 0) return 0;
  return Math.min(capMs, Math.max(minMs, Math.ceil(left)));
}

function stepWaitTimeout(capMs, deadlineAt, now = () => performance.now()) {
  if (deadlineAt === null) return capMs;
  return Math.max(0, Math.min(capMs, deadlineAt - now()));
}

/** 解析 Windows 进程快照 JSON：空输出、非法 JSON 或无任何合法进程行时一律返回 null（防误判全员已退）。 */
export function parseWinProcessSnapshot(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const table = new Map();
  for (const row of list) {
    if (!row || typeof row !== 'object') continue;
    const pid = Number(row.pid ?? row.ProcessId);
    const ppid = Number(row.ppid ?? row.ParentProcessId ?? 0);
    if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid) || ppid < 0) continue;
    const rawStart = row.start ?? row.CreationDate ?? null;
    const start = rawStart !== null && rawStart !== undefined && String(rawStart).trim() !== '' ? String(rawStart).trim() : null;
    table.set(pid, { pid, ppid, start });
  }
  return table.size > 0 ? table : null;
}

/** 采集 Windows 进程表快照（PID / PPID / CreationDate）；超时、命令失败或空表时返回 null。 */
export function winProcessSnapshot(timeoutMs = WIN_SNAPSHOT_TIMEOUT_MS, { execFileSyncFn = execFileSync } = {}) {
  if (!(timeoutMs > 0)) return null;
  try {
    const out = execFileSyncFn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', WIN_PS_SNAPSHOT_CMD],
      { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 16 << 20 },
    );
    return parseWinProcessSnapshot(out);
  } catch {
    return null;
  }
}

/**
 * 从 Windows 进程快照中按父子关系遍历 rootPid 的全部后代。
 * 若传入原 rootStart 且快照中同 PID 的创建时间与之不符，判定为 PID 复用换主：保留原 rootStart 不覆写，且不遍历新主后代。
 */
export function winDescendants(table, rootPid, rootStart = null) {
  const empty = { sameRoot: false, rootAlive: false, rootStart: rootStart ?? null, descendants: new Map() };
  if (!(table instanceof Map) || !table.size || !Number.isSafeInteger(rootPid) || rootPid <= 0) return empty;
  const root = table.get(rootPid);
  const keptStart = rootStart ?? root?.start ?? null;
  if (!root) return { sameRoot: false, rootAlive: false, rootStart: keptStart, descendants: new Map() };
  if (rootStart !== null && rootStart !== undefined && root.start !== null && root.start !== rootStart) {
    return { sameRoot: false, rootAlive: false, rootStart, descendants: new Map() };
  }
  const kids = new Map();
  for (const row of table.values()) {
    if (!kids.has(row.ppid)) kids.set(row.ppid, []);
    kids.get(row.ppid).push(row);
  }
  const descendants = new Map();
  const seen = new Set([rootPid, process.pid]);
  const queue = [rootPid];
  while (queue.length) {
    const cur = queue.shift();
    for (const child of kids.get(cur) || []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      descendants.set(child.pid, child);
      queue.push(child.pid);
    }
  }
  return { sameRoot: true, rootAlive: true, rootStart: keptStart, descendants };
}

function winSameInstanceAlive(snap, targetPid, expectedStart, aliveFn) {
  if (snap) {
    const cur = snap.get(targetPid);
    if (!cur) return false;
    if (expectedStart !== null && expectedStart !== undefined && cur.start !== null && cur.start !== expectedStart) return false;
    return true;
  }
  return aliveFn(targetPid);
}

// 结束 pid 为根的整棵进程树（含被 Playwright 放进独立进程组的浏览器）；返回 { count, exited }（exited 为 true 表示整棵树确已退出）
export async function killTree(pid, { graceMs = 2500, forceWaitMs = 2000, deadlineMs = null, deadlineAt = null, _win = null } = {}) {
  if (!pid) return { count: 0, exited: true };
  const isWin = _win?.isWin ?? WIN;
  const now = _win?.now ?? (() => performance.now());
  const sleepFn = _win?.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const aliveFn = _win?.alive ?? alive;
  const cutoff = resolveDeadlineAt({ deadlineAt, deadlineMs }, null, now);
  if (isWin) {
    const snapshotFn = _win?.snapshot ?? (t => winProcessSnapshot(t));
    const taskkillFn = _win?.taskkill ?? ((targetPid, t) => spawnSync('taskkill', ['/PID', String(targetPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: t }));
    const snapT1 = stepSyncTimeout(WIN_SNAPSHOT_TIMEOUT_MS, cutoff, now);
    const snap1 = snapT1 > 0 ? snapshotFn(snapT1) : null;
    let rootStart = null;
    const descendants = new Map();
    if (snap1) {
      const d1 = winDescendants(snap1, pid, null);
      rootStart = d1.rootStart;
      for (const [dpid, info] of d1.descendants) descendants.set(dpid, info);
    }
    const rootAliveInitially = winSameInstanceAlive(snap1, pid, rootStart, aliveFn);
    if (!rootAliveInitially && descendants.size === 0) return { count: 0, exited: true };

    let allOk = true;
    const runTaskkill = targetPid => {
      const t = stepSyncTimeout(WIN_TASKKILL_TIMEOUT_MS, cutoff, now);
      if (t <= 0) { allOk = false; return false; }
      const r = taskkillFn(targetPid, t);
      const ok = Boolean(r) && !r.error && (r.status === 0 || r.status === 128);
      if (!ok) allOk = false;
      return ok;
    };

    if (rootAliveInitially) runTaskkill(pid);

    // 二次快照：确认同一根实例时合并双次 taskkill 间隙新生后代（R->C->G），同时追踪存活旧后代的新增孙进程
    const snapT2 = stepSyncTimeout(WIN_SNAPSHOT_TIMEOUT_MS, cutoff, now);
    const retrySnap = snapT2 > 0 ? snapshotFn(snapT2) : null;
    if (retrySnap) {
      const d2 = winDescendants(retrySnap, pid, rootStart);
      if (rootStart === null && d2.rootStart !== null) rootStart = d2.rootStart;
      if (d2.sameRoot) {
        for (const [dpid, info] of d2.descendants) {
          if (!descendants.has(dpid)) descendants.set(dpid, info);
        }
      }
      // 即使根已退出，已登记且身份未换主的后代仍可能在间隙衍生孙进程，一并合并清理
      const scanQueue = [...descendants.values()];
      for (let i = 0; i < scanQueue.length; i++) {
        const cur = scanQueue[i];
        const sub = winDescendants(retrySnap, cur.pid, cur.start);
        if (!sub.sameRoot) continue;
        for (const [dpid, info] of sub.descendants) {
          if (!descendants.has(dpid)) {
            descendants.set(dpid, info);
            scanQueue.push(info);
          }
        }
      }
    }

    if (winSameInstanceAlive(retrySnap, pid, rootStart, aliveFn)) runTaskkill(pid);
    for (const [dpid, info] of descendants) {
      if (winSameInstanceAlive(retrySnap, dpid, info.start, aliveFn)) runTaskkill(dpid);
    }

    const tracked = [{ pid, start: rootStart }, ...descendants.values()];
    const waitMs = stepWaitTimeout(forceWaitMs, cutoff, now);
    const until = now() + waitMs;
    while (tracked.some(t => aliveFn(t.pid)) && now() < until) {
      const step = Math.min(50, Math.max(1, until - now()));
      await sleepFn(step);
    }
    let stillAlive = tracked.some(t => aliveFn(t.pid));
    if (stillAlive) {
      const snapT3 = stepSyncTimeout(WIN_SNAPSHOT_TIMEOUT_MS, cutoff, now);
      const finalSnap = snapT3 > 0 ? snapshotFn(snapT3) : null;
      if (finalSnap) stillAlive = tracked.some(t => winSameInstanceAlive(finalSnap, t.pid, t.start, aliveFn));
    }
    const count = (rootAliveInitially ? 1 : 0) + descendants.size;
    return { count: Math.max(1, count), exited: allOk && !stillAlive };
  }
  const mine = myGroup();
  const { procs, groups } = treeOf(pid, mine);
  const send = sig => {
    for (const g of groups) { try { process.kill(-g, sig); } catch { /* 组已不在 */ } }
    for (const p of procs) { try { process.kill(p.pid, sig); } catch { /* 已退出 */ } }
  };
  const stillAlive = () => procs.some(p => aliveFn(p.pid));
  if (!stillAlive()) return { count: 0, exited: true };
  send('SIGTERM');
  const until = now() + stepWaitTimeout(graceMs, cutoff, now);
  while (now() < until && stillAlive()) await sleepFn(Math.min(100, Math.max(1, until - now())));
  if (stillAlive()) {
    send('SIGKILL');
    const killUntil = now() + stepWaitTimeout(forceWaitMs, cutoff, now);
    while (now() < killUntil && stillAlive()) await sleepFn(Math.min(50, Math.max(1, killUntil - now())));
  }
  return { count: procs.length, exited: !stillAlive() };
}

export const STOP_GRACE_MS = 10000;
const childDone = child => child.exitCode !== null || child.signalCode !== null;

function waitExit(child, ms) {
  if (childDone(child)) return Promise.resolve(true);
  return new Promise(resolve => {
    let settled = false;
    const done = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('close', onExit);
      resolve(ok);
    };
    const onExit = () => done(true);
    const timer = setTimeout(() => done(childDone(child)), ms);
    timer.unref?.();
    child.once('exit', onExit);
    child.once('close', onExit);
  });
}

// 先请子进程自己停（IPC 停止通知），等它退出；等不到（或没有 IPC 通道）再强杀进程树并等 exit 确认退出。
// 超时与取消复用同一个进行中的停止请求（entry.stopping），同一子进程只发一次 IPC stop，避免收尾中收到第二次而提前退出。
// 返回 { label, pid, graceful, exited }：exited 为 true 表示子进程与整棵树都已确认退出。
function stopEntry(entry, opts = {}) {
  if (entry.stopping) return entry.stopping;
  // 停止瞬间同步通知调用方（冻结显卡秒计量等），同一子进程只触发一次
  if (!entry.stopNotified) {
    entry.stopNotified = true;
    try { entry.onStop?.(); } catch { /* 钩子异常不得阻断杀进程 */ }
  }
  const notifyStopped = res => {
    try { entry.onStopped?.(res); } catch { /* 尽力而为 */ }
    return res;
  };
  const run = (async () => {
    const { child } = entry;
    const deadlineAt = resolveDeadlineAt(opts, null);
    const graceMs = opts.stopGraceMs ?? entry.stopGraceMs ?? STOP_GRACE_MS;
    const killGraceMs = opts.killGraceMs ?? entry.killGraceMs ?? 2500;
    const forceWaitMs = opts.forceWaitMs ?? entry.forceWaitMs ?? 2000;
    const killer = opts.killTree ?? entry.killTree ?? killTree;
    const killOpts = (g, f) => {
      const rem = deadlineAt === null ? null : Math.max(0, deadlineAt - performance.now());
      return {
        graceMs: stepWaitTimeout(g, deadlineAt),
        forceWaitMs: stepWaitTimeout(f, deadlineAt),
        ...(deadlineAt !== null && { deadlineAt, deadlineMs: rem }),
      };
    };
    if (childDone(child)) {
      const swept = child.pid ? await killer(child.pid, killOpts(Math.min(killGraceMs, 1500), forceWaitMs)) : { count: 0, exited: true };
      return notifyStopped({ label: entry.label, pid: child.pid ?? null, graceful: true, exited: Boolean(swept?.exited) });
    }
    if (entry.ipcStop && !entry.ipcSent && child.connected) {
      entry.ipcSent = true;
      try { child.send({ type: 'stop' }); } catch { /* 通道已断 */ }
      if (await waitExit(child, stepWaitTimeout(graceMs, deadlineAt))) {
        const swept = child.pid ? await killer(child.pid, killOpts(Math.min(killGraceMs, 1500), forceWaitMs)) : { count: 0, exited: true };
        return notifyStopped({ label: entry.label, pid: child.pid ?? null, graceful: true, exited: childDone(child) && Boolean(swept?.exited) });
      }
    }
    const tree = child.pid ? await killer(child.pid, killOpts(killGraceMs, forceWaitMs)) : { count: 0, exited: true };
    const exited = tree?.exited ? await waitExit(child, stepWaitTimeout(forceWaitMs, deadlineAt)) : childDone(child);
    return notifyStopped({ label: entry.label, pid: child.pid ?? null, graceful: false, exited: Boolean(tree?.exited) && exited });
  })();
  entry.stopping = run;
  run.then(res => {
    if (!res.exited && entry.stopping === run) entry.stopping = null;
  }, () => {
    if (entry.stopping === run) entry.stopping = null;
  });
  return run;
}

export async function killAll(opts = {}) {
  const list = [...active];
  // 多路共享单调截止点（默认 25s，严格低于 session.mjs 30s 看门狗），防止多路同步 taskkill 叠加击穿总时限
  const deadlineAt = resolveDeadlineAt(opts, DEFAULT_KILL_ALL_DEADLINE_MS);
  const sharedOpts = { ...opts, deadlineAt };
  const results = await Promise.all(list.map(async entry => {
    const res = await stopEntry(entry, sharedOpts).catch(() => ({ label: entry.label, pid: entry.child.pid ?? null, graceful: false, exited: false }));
    if (res.exited || childDone(entry.child)) active.delete(entry);
    return res;
  }));
  return { count: results.length, allExited: results.every(r => r.exited), results };
}
export const activeCount = () => active.size;

export function isolatedEnv(base, tmpDir) {
  fs.mkdirSync(tmpDir, { recursive: true });
  return { ...base, TMPDIR: tmpDir, TMP: tmpDir, TEMP: tmpDir, PYTHONDONTWRITEBYTECODE: '1' };
}

function abortError(signal, label) {
  const r = signal?.reason;
  if (r instanceof Error) return r;
  const err = new FilmError(EXIT.RUN, 'aborted', typeof r === 'string' && r ? r : `${label} 已中止（AbortSignal）`);
  err.name = 'AbortError';
  return err;
}

export function exec(cmd, args, o = {}) {
  const {
    cwd, env = process.env, label = path.basename(cmd), timeoutSec = 0, stallSec = 0, logFile = null, quiet = false, input = null,
    okCodes = [0], sweep = true, ipcStop = false, stopGraceMs = STOP_GRACE_MS, killGraceMs = 2500, forceWaitMs = 2000, killTree: killTreeFn = killTree,
    onStdoutLine = null, onStop = null, onStopped = null, signal = null,
  } = o;
  if (signal?.aborted) return Promise.reject(abortError(signal, label));
  const resolved = which(cmd);
  if (!resolved) {
    return Promise.reject(new FilmError(EXIT.ENV, 'missing-tool', `找不到可执行文件「${cmd}」（${label}）`,
      cmd === 'sh' ? '这一步要 POSIX sh：macOS / Linux 自带；Windows 请装 Git Bash 并把 sh 放进 PATH（P04·R3 的 mux.mjs 合入后去掉此依赖）'
        : cmd === 'ffmpeg' || cmd === 'ffprobe' ? '安装 FFmpeg ≥ 7（带 libx264、aac、loudnorm、ebur128）并放进 PATH'
          : /python/i.test(cmd) ? '设 PYTHON=<装了 requirements.txt 依赖的 python>，或把 python3 放进 PATH'
            : `安装 ${cmd} 或检查 PATH`));
  }
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    let log = null;
    if (logFile) { fs.mkdirSync(path.dirname(logFile), { recursive: true }); log = fs.createWriteStream(logFile, { flags: 'a' }); log.write(`$ ${[cmd, ...args].join(' ')}\n`); }
    // Windows 上 .cmd/.bat 需要 shell；其余一律不经 shell（参数里的空格与中文原样传）
    const useShell = WIN && /\.(cmd|bat)$/i.test(resolved);
    const child = spawn(resolved, args, { cwd, env, detached: !WIN, shell: useShell, windowsHide: true, stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe', ...(ipcStop ? ['ipc'] : [])] });
    const entry = { child, label, ipcStop, stopGraceMs, killGraceMs, forceWaitMs, killTree: killTreeFn, ipcSent: false, stopNotified: false, onStop, onStopped, stopping: null };
    active.add(entry);
    let stdout = '', stderr = '', stdoutCarry = '', last = performance.now(), done = false, why = null;
    const tail = s => s.length > 400000 ? s.slice(-400000) : s;
    const stop = reason => {
      if (done || why) return;
      why = reason;
      stopEntry(entry).then(res => {
        finish(null, child.exitCode, child.signalCode, res);
      }, () => {
        finish(null, child.exitCode, child.signalCode, { label: entry.label, pid: child.pid ?? null, graceful: false, exited: false });
      });
    };
    const onAbort = () => stop('abort');
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    const onData = (buf, isErr) => {
      last = performance.now();
      const s = buf.toString();
      if (isErr) stderr = tail(stderr + s);
      else {
        stdout = tail(stdout + s);
        if (onStdoutLine) {
          const lines = (stdoutCarry + s).split(/\r?\n/);
          stdoutCarry = lines.pop();
          for (const line of lines) onStdoutLine(line, () => stop('abort'));
        }
      }
      if (log) log.write(s);
      if (!quiet) process.stderr.write(s);
    };
    child.stdout.on('data', b => onData(b, false));
    child.stderr.on('data', b => onData(b, true));
    if (input !== null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    const timers = [];
    if (timeoutSec > 0) timers.push(setTimeout(() => stop('timeout'), timeoutSec * 1000));
    if (stallSec > 0) timers.push(setInterval(() => { if (performance.now() - last > stallSec * 1000) stop('stall'); }, 1000));
    const finish = (err, code, sig, stopRes = null) => {
      if (done) return;
      done = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (onStdoutLine && stdoutCarry) { const rem = stdoutCarry; stdoutCarry = ''; onStdoutLine(rem, () => stop('abort')); }
      timers.forEach(t => { clearTimeout(t); clearInterval(t); });
      const seconds = Math.max(0, (performance.now() - t0) / 1000);
      const settle = async () => {
        let res = stopRes;
        if (!res && entry.stopping) res = await entry.stopping.catch(() => ({ exited: false }));
        else if (!res && sweep && !WIN && child.pid) res = await killTreeFn(child.pid, { graceMs: 1500, forceWaitMs }).catch(() => ({ exited: false }));
        if (why) { child.stdout?.destroy(); child.stderr?.destroy(); }
        const exited = err ? true : res ? Boolean(res.exited) && childDone(child) : childDone(child);
        if (exited || childDone(child)) active.delete(entry);
        else child.once('close', () => active.delete(entry));
        const end = () => {
          if (err) return reject(new FilmError(EXIT.ENV, 'spawn-failed', `无法启动 ${label}：${err.message}`, '检查命令是否已安装、PATH 与权限'));
          if (why === 'timeout') return reject(new FilmError(EXIT.TIMEOUT, 'timeout', `${label} 超过 ${timeoutSec} 秒未完成，已结束它的整棵进程树`, '加大 --timeout，或先用 --size 小画幅 / --frames 少量帧确认页面能正常出帧', { stdout, stderr, seconds, exited }));
          if (why === 'stall') return reject(new FilmError(EXIT.TIMEOUT, 'stalled', `${label} 连续 ${stallSec} 秒没有任何输出，判为挂住，已结束它的整棵进程树`, '多半是页面 render(t) 抛错或 READY 一直不置；先 node tools/film/cli.mjs check <作品目录> 看页面契约', { stdout, stderr, seconds, exited }));
          if (why === 'abort' && signal?.aborted) {
            const ae = abortError(signal, label);
            if (ae && typeof ae === 'object' && !ae.details) ae.details = { stdout, stderr, seconds, exited };
            return reject(ae);
          }
          if (!okCodes.includes(code)) {
            const lastLine = (stderr.trim() || stdout.trim()).split('\n').filter(Boolean).slice(-1)[0] || '';
            return reject(new FilmError(EXIT.RUN, 'step-failed', `${label} 失败（退出码 ${code ?? sig}）${lastLine ? `：${lastLine.slice(0, 300)}` : ''}`, logFile ? `完整输出见 ${logFile}` : null, { code, signal: sig, stdout, stderr, seconds, exited }));
          }
          resolve({ code, stdout, stderr, seconds, exited });
        };
        if (log) log.end(end); else end();
      };
      void settle();
    };
    child.on('error', e => finish(e));
    child.on('close', (code, signal) => finish(null, code, signal));
  });
}
