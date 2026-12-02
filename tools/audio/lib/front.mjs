// 北冥仓库 · 声音命令的 Node 入口（npm run audio:* 都经这里）：参数按命令约定库 tools/lib/cli.mjs 严格解析，--help 不起 Python、
// 不读任何文件；真正的活交给 Python（engine/audio 的模块或 audio/ 下的脚本），解释器由 tools/env/py.mjs 选（三个平台同一个）。
//
//   pythonCommand({ name, summary, usage, description, examples, exitCodes, positionals, options, module | script, cwd, stdin })
//     → defineCommand 的声明。run 时把解析好的参数还原成 Python 的命令行（位置参数在前，选项按声明顺序），
//       普通模式下子进程的 stdout / stderr 直接接到终端；--json 时收下子进程 stdout 里的那一个信封，转成本命令的信封
//       （stdout 仍然只有一个 JSON 对象）。Ctrl+C / SIGTERM 时先结束子进程再退出（130 / 143）：POSIX 上给 Python 发 SIGTERM，
//       由它结束自己起的进程（engine/audio/_env.py 的 run）；Windows 没有可捕获的 SIGTERM，用 taskkill /T 连子进程一起结束。
//   toPythonArgv(decl, opts, args) → 字符串数组（导出给测试：Node 声明与 Python 的 argparse 要一一对应）
//
// 选项名两边一样（kebab-case）。list 类型按 split 拼回一个值（Python 一侧收逗号分隔的字符串）。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, EXIT, defineCommand } from '../../lib/cli.mjs';
import { pythonEnv, resolvePython } from '../../env/py.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const GLOBAL = new Set(['json', 'quiet', 'help', 'version']);
// tools/lib/cli.mjs 给每个 onCleanup 的总上限是 5000ms：
// 先给子进程 3200ms 宽限优雅收尾（释放 mix.py / check.py 与临时目录），超时后先强杀子孙给 build.py 600ms 收尸，仍不退再 SIGKILL 全树并等待收尸。
const CLEANUP_TERM_GRACE_MS = 3200;
const CLEANUP_DESC_GRACE_MS = 600;
const CLEANUP_KILL_WAIT_MS = 700;
const CLEANUP_REAP_WAIT_MS = 300;

function descendantsOf(rootPid) {
  if (!Number.isSafeInteger(rootPid) || rootPid <= 1) return [];
  const rows = [];
  if (process.platform === 'linux' && fs.existsSync('/proc/self/task')) {
    try {
      for (const name of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        try {
          const st = fs.readFileSync(`/proc/${name}/stat`, 'utf8');
          const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
          if (Number.isSafeInteger(ppid)) rows.push([Number(name), ppid]);
        } catch { /* 进程刚退出 */ }
      }
    } catch { /* 退回空列表 */ }
  } else {
    const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000 });
    if (!r.error && r.status === 0) {
      for (const line of (r.stdout || '').split('\n')) {
        const parts = line.trim().split(/\s+/);
        if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
          rows.push([Number(parts[0]), Number(parts[1])]);
        }
      }
    }
  }
  const kids = new Map();
  for (const [pid, ppid] of rows) {
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  const found = [];
  const seen = new Set([process.pid, rootPid]);
  const queue = [rootPid];
  while (queue.length) {
    for (const c of kids.get(queue.shift()) ?? []) {
      if (!seen.has(c)) { seen.add(c); found.push(c); queue.push(c); }
    }
  }
  return found;
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

function waitWithin(promise, ms) {
  let timer;
  return Promise.race([
    promise.then(() => true, () => true),
    new Promise(resolve => { timer = setTimeout(() => resolve(false), ms); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

async function stopChildTree(child, closed) {
  if (child.exitCode !== null || child.signalCode !== null) {
    await waitWithin(closed, 500);
    return;
  }
  if (process.platform === 'win32') {
    if (child.pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    await waitWithin(closed, 4500);
    return;
  }
  try { child.kill('SIGTERM'); } catch { /* 已经退出 */ }
  if (await waitWithin(closed, CLEANUP_TERM_GRACE_MS)) return;
  const desc = new Set(descendantsOf(child.pid));
  let exited = false;
  if (desc.size > 0) {
    for (const pid of desc) { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
    exited = await waitWithin(closed, CLEANUP_DESC_GRACE_MS);
  }
  if (!exited) {
    for (const pid of descendantsOf(child.pid)) desc.add(pid);
    for (const pid of desc) { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } }
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    await waitWithin(closed, CLEANUP_KILL_WAIT_MS);
  }
  const reapUntil = Date.now() + CLEANUP_REAP_WAIT_MS;
  while (Date.now() < reapUntil && [...desc].some(isPidAlive)) {
    for (const pid of desc) { if (isPidAlive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ } } }
    await new Promise(r => setTimeout(r, 25));
  }
}

export const PY_EXIT_CODES = Object.freeze({
  0: '通过', 1: '运行失败', 2: '用法错误', 3: '环境或依赖缺失（Python 包、ffmpeg、输入文件）', 4: '验收不通过（硬项不达标）',
  130: '收到 SIGINT，已清理', 143: '收到 SIGTERM，已清理',
});

export function toPythonArgv(decl, opts, args) {
  const out = [];
  for (const p of decl.positionals) {
    const v = args[p.name];
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) out.push(...v.map(String)); else out.push(String(v));
  }
  for (const o of Object.values(decl.options)) {
    if (GLOBAL.has(o.name)) continue;
    const v = opts[o.name];
    if (o.type === 'boolean') { if (v) out.push(`--${o.name}`); continue; }
    if (o.type === 'list') { if (v?.length) out.push(`--${o.name}`, v.join(o.split ?? ',')); continue; }
    if (v === null || v === undefined) continue;
    out.push(`--${o.name}`, String(v));
  }
  return out;
}

function parseEnvelope(text) {
  const s = (text || '').trim();
  if (!s) return null;
  try {
    const e = JSON.parse(s);
    return e && typeof e === 'object' && !Array.isArray(e) && Number.isInteger(e.exitCode) ? e : null;
  } catch { return null; }
}

export function pythonCommand({ module, script, cwd = ROOT, stdin = 'ignore', ...spec }) {
  if (!module === !script) throw new Error('pythonCommand 要且只要 module 或 script 之一');
  let decl = null;
  decl = defineCommand({
    exitCodes: PY_EXIT_CODES,
    ...spec,
    async run(ctx) {
      const py = await resolvePython({ env: ctx.env });
      if (!py.ok) throw new CliError('env.python', py.error, { hint: py.hint });
      const target = module ? ['-m', module] : [path.join(ROOT, ...script.split('/'))];
      const argv = [...py.args, ...target, ...toPythonArgv(decl, ctx.opts, ctx.args)];
      if (ctx.json) argv.push('--json');
      if (ctx.quiet) argv.push('--quiet');
      const child = spawn(py.cmd, argv, { cwd, env: pythonEnv(ctx.env), stdio: [stdin, ctx.json ? 'pipe' : 'inherit', 'inherit'], windowsHide: true });
      const closed = new Promise((resolve, reject) => {
        child.on('error', e => reject(new CliError('env.python', `起不来 Python（${py.cmd}）：${e.message}`, { hint: 'node tools/env/py.mjs --which 看选中的解释器' })));
        child.on('close', (c, sig) => resolve(c ?? (sig === 'SIGINT' ? EXIT.SIGINT : sig === 'SIGTERM' ? EXIT.SIGTERM : EXIT.FAILURE)));
      });
      const undo = ctx.onCleanup(() => stopChildTree(child, closed));
      let stdout = '';
      if (ctx.json) { child.stdout.setEncoding('utf8'); child.stdout.on('data', d => { stdout += d; }); }
      let code;
      try { code = await closed; } finally { undo(); }
      if (!ctx.json) return { exitCode: code };
      const env = parseEnvelope(stdout);
      if (!env) {
        return { exitCode: code || EXIT.FAILURE, error: { code: 'failure.python-output', message: `Python 一侧没有输出可解析的 --json 信封（退出码 ${code}）`, hint: '去掉 --json 重跑，看原始输出' } };
      }
      return { exitCode: env.exitCode, error: env.error, data: env.data ?? null, outputs: env.outputs ?? [], warnings: env.warnings ?? [], runJson: env.runJson ?? null };
    },
  });
  return decl;
}
