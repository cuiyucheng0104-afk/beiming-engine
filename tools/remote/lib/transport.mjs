// 北冥仓库 · 控制机到工作站的传输层：ssh + scp（远端），或本机目录（local，用于测试与单机）。
// 远端只执行 node 与 git；所有文件操作都交给远端 agent（Node），不依赖远端 shell 的语法。
//
// 接口：makeTransport(machine) → {
//   exec(argv, {input, keepStdin, onStderr, timeout}) → Promise<{code, stdout, stderr, error, timedOut}>
//       argv[0] 是远端程序（通常是 machine.node）；stderr 实时交给 onStderr（默认转到本进程 stderr）
//       keepStdin=true：保持 stdin 打开直到命令结束——远端 agent 以 stdin 关闭作为「控制机已断开，停止并清理」的信号
//   put(localPath, remotePath) / get(remotePath, localPath) → Promise<void>（失败时抛错）
//   remotePath(...segments) → 远端路径（按远端 shell 用 / 或 \ 拼接）
//   describe() → 给人看的一行描述
// }
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remoteCommand } from './shell.mjs';

const SHARING_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
export function retrySharing(fn, retries = 20) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return fn();
    } catch (e) {
      if (!SHARING_CODES.has(e?.code) || attempt >= retries) throw e;
      Atomics.wait(sleepBuf, 0, 0, Math.min(40, 5 + attempt * 3));
    }
  }
}

function sameFileContent(a, b) {
  try {
    const sa = fs.statSync(a), sb = fs.statSync(b);
    if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false;
    const ha = createHash('sha256').update(retrySharing(() => fs.readFileSync(a))).digest('hex');
    const hb = createHash('sha256').update(retrySharing(() => fs.readFileSync(b))).digest('hex');
    return ha === hb;
  } catch {
    return false;
  }
}

function copyAtomic(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (sameFileContent(src, dest)) return;
  let tmp = null;
  for (let i = 0; i < 16; i += 1) {
    const cand = `${dest}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      retrySharing(() => fs.copyFileSync(src, cand, fs.constants.COPYFILE_EXCL));
      tmp = cand;
      break;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  if (!tmp) throw new Error(`无法在目录内独占创建临时文件：${path.dirname(dest)}`);
  try {
    retrySharing(() => fs.renameSync(tmp, dest));
  } catch (e) {
    try { retrySharing(() => fs.rmSync(tmp, { force: true })); } catch { /* 尽力 */ }
    throw e;
  }
}

const live = new Map();
// 中断时：带 keepStdin 的（远端 agent run）先关 stdin，让它中断远端命令、写运行记录、删工作树、释放锁再退出，graceMs 内没退出再强杀该子进程；
// 不带 keepStdin 的（scp 等传输子进程，stdin 启动时已关）直接向其进程组发终止信号并等退出，避免挂满 graceMs 或清理临时文件时仍在写盘。
export const STOP_REPORT_MS = 15_000;
function signalChild(c, sig, group = false) {
  if (group && process.platform !== 'win32' && c.pid) {
    try { process.kill(-c.pid, sig); return; } catch { /* 已退出或无进程组 */ }
  }
  try { c.kill(sig); } catch { /* 已退出 */ }
}
export async function killTransports(graceMs = STOP_REPORT_MS) {
  const waits = [...live.entries()].map(([c, { keepStdin }]) => new Promise(resolve => {
    if (c.exitCode !== null || c.signalCode !== null) return resolve();
    let done = false;
    let killWait = null;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); clearTimeout(killWait); resolve(); };
    const timer = setTimeout(() => {
      if (keepStdin) { signalChild(c, 'SIGKILL', false); finish(); }
      else { signalChild(c, 'SIGKILL', true); killWait = setTimeout(finish, 200); killWait.unref(); }
    }, keepStdin ? graceMs : Math.min(graceMs, 1000));
    c.once('close', finish);
    if (keepStdin) { try { c.stdin.end(); } catch { /* 已关闭 */ } }
    else signalChild(c, 'SIGTERM', true);
  }));
  await Promise.all(waits);
  live.clear();
}

function spawnCollect(cmd, args, { input, keepStdin = false, onStderr = s => process.stderr.write(s), timeout = 0, cwd } = {}) {
  return new Promise(resolve => {
    let stdout = '', stderr = '', timedOut = false, done = false;
    let child;
    // POSIX 上另开进程组：派发方对命令行整组发的 SIGINT 不会打断 ssh（否则代理的回报传不回来），停止只经关 stdin
    try { child = spawn(cmd, args, { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: null, stdout, stderr, error: e }); }
    live.set(child, { keepStdin });
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* 已退出 */ } }, timeout) : null;
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { const s = d.toString('utf8'); stderr += s; if (stderr.length > 1 << 20) stderr = stderr.slice(-(1 << 19)); onStderr?.(s); });
    child.stdin.on('error', () => {});
    if (input !== undefined) child.stdin.write(input);
    if (!keepStdin) child.stdin.end();
    const fin = (code, error = null) => { if (done) return; done = true; clearTimeout(timer); live.delete(child); try { child.stdin.end(); } catch { /* 已关闭 */ } resolve({ code, stdout, stderr, error, timedOut }); };
    child.on('error', e => fin(null, e));
    child.on('close', code => fin(code));
  });
}

export function makeTransport(m) {
  const winRemote = m.shell === 'powershell';
  const join = (...seg) => (winRemote ? seg.join('\\').replace(/\//g, '\\').replace(/\\+/g, '\\') : seg.join('/').replace(/\/+/g, '/'));
  if (m.transport === 'local') {
    return {
      kind: 'local',
      remotePath: (...seg) => path.join(...seg),
      describe: () => `本机目录 ${m.root}`,
      exec: (argv, opts = {}) => spawnCollect(argv[0] === 'node' ? process.execPath : argv[0], argv.slice(1), opts),
      put: async (l, r) => { copyAtomic(l, r); },
      get: async (r, l) => { fs.mkdirSync(path.dirname(l), { recursive: true }); retrySharing(() => fs.copyFileSync(r, l)); },
    };
  }
  const base = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', ...m.sshOptions];
  const scpTarget = r => `${m.ssh}:${r.replace(/\\/g, '/')}`;
  const scp = async (from, to) => {
    const r = await spawnCollect('scp', ['-q', ...base, from, to], { onStderr: null });
    if (r.error) throw Object.assign(new Error(`无法运行 scp（${r.error.code || r.error.message}）`), { hint: '安装 OpenSSH 客户端（macOS 与 Windows 10+ 自带）' });
    if (r.code !== 0) throw Object.assign(new Error(`scp 失败（退出码 ${r.code}）：${r.stderr.trim().split('\n').pop() || ''}`), { hint: '检查远端路径与磁盘空间；Windows 远端的 root 用 <盘符>:/<目录> 这种正斜杠写法' });
  };
  return {
    kind: 'ssh',
    remotePath: join,
    describe: () => `${m.ssh}（${m.shell}，${m.root}）`,
    exec: (argv, opts = {}) => spawnCollect('ssh', [...base, m.ssh, remoteCommand(m.shell, argv)], opts),
    put: (l, r) => scp(l, scpTarget(r)),
    get: (r, l) => { fs.mkdirSync(path.dirname(l), { recursive: true }); return scp(scpTarget(r), l); },
  };
}
