// 北冥仓库 · 作品后台任务的启动、续跑、查询、事件与取消。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLock, alive, lockPath } from '../../../engine/render/lib/lock.mjs';
import { validateArgs } from '../../lib/schema.mjs';
import { ROOT, rel } from './repo.mjs';
import { EXIT, FilmError, usage } from './exit.mjs';
import { writeAtomic } from './rundir.mjs';
import { killTree } from './proc.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const queued = attempt => ({ status: 'queued', pid: null, attempt, startedAt: null, endedAt: null, error: null, result: null });
const busy = () => new FilmError(EXIT.BUSY, 'job-active', '作品已有活动任务', '用 film job-status 查看，用 film job-cancel 请求停止');
const noJob = () => new FilmError(EXIT.USAGE, 'no-such-job', '任务号无效或任务不存在');
const active = status => status === 'running' || status === 'queued';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// 作品内的任务文件也必须留在作品内，尤其是可以由外部工具查询的事件和取消标记。
function entry(parent, name) {
  const file = path.join(parent, name);
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new FilmError(EXIT.USAGE, 'path-escape', '任务存储路径不能经过符号链接');
  }
  return file;
}

export const jobsRoot = filmDir => entry(entry(path.resolve(filmDir), 'out'), 'jobs');

function jobDir(filmDir, id) {
  if (typeof id !== 'string' || !UUID.test(id)) throw noJob();
  const dir = entry(jobsRoot(filmDir), id);
  if (!fs.existsSync(entry(dir, 'state.json'))) throw noJob();
  return dir;
}

export function resolveTaskModule(module) {
  validateArgs({ positionals: [{ name: 'module', path: true, required: true }] }, { module }, { root: ROOT });
  const file = path.resolve(ROOT, module);
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw usage('任务模块必须是仓库内的文件');
  return fs.realpathSync(file);
}

function activeOwner(root) {
  const file = lockPath(path.join(root, 'active'));
  try { return readJson(file); } catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
    throw e;
  }
}

// 短锁只保护“检查、准备、确认启动”，工作期间的 active.lock 始终由工作进程持有。
async function withLaunchLock(root, launch) {
  fs.mkdirSync(root, { recursive: true });
  let release;
  try { release = acquireLock(path.join(root, 'launch')); } catch (e) {
    if (e.code === 'busy.output-locked') throw busy();
    throw e;
  }
  try { return await launch(); } finally { release(); }
}

async function launchWorker(dir, attempt) {
  const file = path.join(dir, 'state.json');
  const state = queued(attempt);
  writeAtomic(file, JSON.stringify(state));
  let child;
  try {
    child = spawn(process.execPath, [path.join(ROOT, 'tools', 'film', 'lib', 'worker.mjs'), dir], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    let spawnError;
    child.once('error', e => { spawnError = e; });
    child.unref();
    const deadline = AbortSignal.timeout(10000);
    for (;;) {
      const current = readJson(file);
      if (current.status !== 'queued') {
        if (current.error?.code === 'busy.job-active') throw busy();
        return { jobId: path.basename(dir), dir, pid: child.pid, status: current.status };
      }
      if (spawnError || child.exitCode !== null || child.signalCode !== null || deadline.aborted) {
        throw new FilmError(EXIT.RUN, 'job-start', spawnError?.message || '工作进程未能在启动期限内就绪');
      }
      await sleep(25); // 短轮询只等启动确认，不等待任务完成。
    }
  } catch (e) {
    if (e.exitCode === EXIT.BUSY) throw e;
    if (child?.pid && alive(child.pid)) await killTree(child.pid);
    if (readJson(file).status === 'queued') {
      writeAtomic(file, JSON.stringify({ ...state, status: 'failed', endedAt: new Date().toISOString(), error: { code: e.code || 'failure.job-start', message: e.message } }));
    }
    throw e;
  }
}

export async function startJob(filmDir, { kind, module, export: exportName, args = {} }) {
  const file = resolveTaskModule(module);
  if (!kind || typeof kind !== 'string' || !exportName || typeof exportName !== 'string') throw usage('任务需要类型与导出函数名');
  const root = jobsRoot(filmDir);
  return withLaunchLock(root, () => {
    if (alive(activeOwner(root)?.pid)) throw busy();
    const jobId = randomUUID();
    const dir = path.join(root, jobId);
    const body = { jobId, kind, module: rel(file), export: exportName, args };
    fs.mkdirSync(dir);
    try {
      const job = { ...body, createdAt: new Date().toISOString() };
      fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job), { flag: 'wx' });
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return launchWorker(dir, 1);
  });
}

export async function resumeJob(filmDir, jobId) {
  const dir = jobDir(filmDir, jobId);
  const root = path.dirname(dir);
  return withLaunchLock(root, async () => {
    const current = readJob(filmDir, jobId);
    if (!['failed', 'cancelled', 'stale'].includes(current.status)) throw usage('只能续跑失败、已取消或失联的任务');
    const owner = activeOwner(root);
    if (alive(owner?.pid)) {
      // 心跳失联的进程可能仍活着。确认它持有本任务的锁，退出后才能交接检查点。
      if (!current.stale || owner.pid === process.pid || owner.pid !== current.pid || owner.argv?.[0] !== dir) throw busy();
      if (!(await killTree(owner.pid)).exited) throw busy();
      if (readJob(filmDir, jobId).status === 'done') throw usage('任务已经完成');
    }
    fs.rmSync(entry(dir, 'cancel.json'), { force: true });
    return launchWorker(dir, current.attempt + 1);
  });
}

function eventLines(dir) {
  const file = entry(dir, 'events.ndjson');
  let body;
  try { body = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const lines = body.split('\n');
  lines.pop(); // 写入方可能正在追加，游标只计有完整换行的记录。
  return lines;
}

export function readJob(filmDir, jobId) {
  const dir = jobDir(filmDir, jobId);
  const { kind, createdAt } = readJson(entry(dir, 'job.json'));
  const state = readJson(entry(dir, 'state.json'));
  const heartbeat = fs.statSync(entry(dir, 'heartbeat'), { throwIfNoEntry: false });
  const lastBeat = heartbeat?.mtimeMs ?? Date.parse(state.startedAt);
  const stale = state.status === 'running' && (!alive(state.pid) || Date.now() - lastBeat > 15000);
  return { jobId, kind, ...state, status: stale ? 'stale' : state.status, stale, createdAt,
    heartbeatAt: heartbeat?.mtime.toISOString() ?? null, events: eventLines(dir).length };
}

export function readEvents(filmDir, jobId, { cursor = 0, limit = 200 } = {}) {
  if (![cursor, limit].every(n => Number.isSafeInteger(n) && n >= 0)) throw usage('事件游标和条数必须是非负整数');
  const events = eventLines(jobDir(filmDir, jobId)).slice(cursor, cursor + limit).map(line => JSON.parse(line));
  return { events, nextCursor: cursor + events.length };
}

export function cancelJob(filmDir, jobId) {
  const dir = jobDir(filmDir, jobId);
  const { status } = readJob(filmDir, jobId);
  const requested = active(status);
  if (requested) {
    try { fs.writeFileSync(entry(dir, 'cancel.json'), '{}', { flag: 'wx' }); } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  return { requested, status };
}

export async function waitJob(filmDir, jobId, { onEvent, pollMs = 250, timeoutMs = 0 } = {}) {
  const start = process.hrtime.bigint();
  let cursor = 0;
  for (;;) {
    const job = readJob(filmDir, jobId);
    if (onEvent && cursor < job.events) {
      const page = readEvents(filmDir, jobId, { cursor, limit: job.events - cursor });
      for (const event of page.events) await onEvent(event);
      cursor = page.nextCursor;
    }
    if (!active(job.status)) return job;
    const remaining = timeoutMs - Number(process.hrtime.bigint() - start) / 1e6;
    if (timeoutMs > 0 && remaining <= 0) throw new FilmError(EXIT.TIMEOUT, 'job-wait', '等待任务结束超时');
    await sleep(timeoutMs > 0 ? Math.min(remaining, pollMs) : pollMs);
  }
}

export function listJobs(filmDir) {
  const root = jobsRoot(filmDir);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && UUID.test(e.name) && fs.existsSync(entry(path.join(root, e.name), 'state.json')))
    .map(e => readJob(filmDir, e.name))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}
