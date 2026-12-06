// 北冥仓库 · 脱离调用方运行单个任务，每次尝试独占作品锁并接续同一份事件流和检查点。
// 心跳和任务函数在同一个进程里：任务函数连续同步占用超过 15 秒，会被查询方当成失联。长计算要分段让出，或放到子进程里做。
// 任务结束（成功、失败、取消都算）时，它起的子进程会被一并结束，确认都退出了才放锁：下一次尝试不会和上一次留下的进程同写一个文件。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { acquireLock } from '../../../engine/render/lib/lock.mjs';
import { defineCommand, isMain, runCli } from '../../lib/cli.mjs';
import { entry, readInside, readJob, resolveTaskModule } from './jobs.mjs';
import { killAll, killTree } from './proc.mjs';
import { writeAtomic } from './rundir.mjs';

// POSIX 上 killTree 不碰调用它的进程自己，传自己的进程号就是清掉全部子孙。
// shortcut: Windows 上 taskkill 会连自己一起结束，只清 proc.exec 起的子进程；有任务绕开 proc.exec 自己起进程时，改成按父进程号列出子进程
const sweepChildren = async () => process.platform === 'win32' ? (await killAll()).allExited : (await killTree(process.pid)).exited;

// 收尾时会结束当前进程的全部子进程：只在专门的工作进程里调用。
export async function runWorker(jobDir) {
  jobDir = path.resolve(jobDir);
  const jobs = path.dirname(jobDir);
  const filmDir = path.dirname(path.dirname(jobs));
  const read = name => JSON.parse(readInside(jobDir, name));
  const write = (name, obj) => writeAtomic(path.join(jobDir, name), JSON.stringify(obj));
  const job = read('job.json');
  const state = read('state.json');
  const heartbeat = path.join(jobDir, 'heartbeat');
  const events = path.join(jobDir, 'events.ndjson');
  const cancel = path.join(jobDir, 'cancel.json');
  const controller = new AbortController();
  let release, beat, grace, interrupt, closed = false;
  const interrupted = new Promise(resolve => { interrupt = resolve; });
  const stop = () => { interrupt(); controller.abort(); };
  function cancelled() {
    if (!controller.signal.aborted && fs.existsSync(cancel)) {
      grace = setTimeout(stop, 10000);
      controller.abort();
    }
    return controller.signal.aborted;
  }

  try {
    release = acquireLock(path.join(jobs, 'active'), { argv: [jobDir] });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    // 下面这些文件要直接写：先确认都不是通往作品之外的链接。
    for (const name of ['events.ndjson', 'heartbeat', 'cancel.json', 'checkpoint.json']) entry(jobDir, name);
    // 上一次尝试被强杀时可能留下半行事件：截到最后一个完整换行，新事件才不会接在残行后面。
    const tail = fs.readFileSync(events, { flag: 'a+' });
    const whole = tail.lastIndexOf(10) + 1;
    if (whole < tail.length) fs.truncateSync(events, whole);
    fs.writeFileSync(heartbeat, '');
    Object.assign(state, { status: 'running', pid: process.pid, startedAt: new Date().toISOString() });
    write('state.json', state);
    beat = setInterval(() => {
      fs.writeFileSync(heartbeat, '');
      cancelled();
    }, 500);

    let seq = readJob(filmDir, job.jobId).events;
    const ctx = {
      args: job.args, jobDir, filmDir, attempt: state.attempt, signal: controller.signal, cancelled,
      emit(type, data = null) {
        if (closed || seq > 10000) return;
        const event = { seq: seq + 1, at: new Date().toISOString(), type, data };
        if (seq === 10000) Object.assign(event, { type: 'truncated', data: null });
        fs.appendFileSync(events, JSON.stringify(event) + '\n');
        seq++;
      },
      checkpoint: {
        get: () => fs.existsSync(entry(jobDir, 'checkpoint.json')) ? read('checkpoint.json') : null,
        set(obj) { if (!closed) write('checkpoint.json', obj); },
      },
    };
    const run = async () => {
      const mod = await import(pathToFileURL(resolveTaskModule(job.module)).href);
      if (!cancelled()) return mod[job.export](ctx);
    };
    const result = await Promise.race([run(), interrupted]);
    if (!cancelled()) {
      if (JSON.stringify(result) === undefined) throw new Error('任务结果必须可序列化为 JSON');
      state.result = result;
    }
    state.status = controller.signal.aborted ? 'cancelled' : 'done';
  } catch (e) {
    state.status = release && cancelled() ? 'cancelled' : 'failed';
    if (state.status === 'failed') state.error = {
      code: e?.code === 'busy.output-locked' ? 'busy.job-active' : e?.code || 'failure.job',
      message: String(e?.message ?? e),
    };
  } finally {
    closed = true;
    clearInterval(beat);
    clearTimeout(grace);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    if (release && !(await sweepChildren()) && state.status !== 'failed') {
      Object.assign(state, { status: 'failed', error: { code: 'failure.job-orphans', message: '任务起的子进程没能全部结束，续跑前先确认它们已经退出' } });
    }
    state.endedAt = new Date().toISOString();
    // 对外看到终态时，下一次启动就能拿锁。
    release?.();
    write('state.json', state);
  }
  return state;
}

if (isMain(import.meta.url)) {
  const command = defineCommand({
    name: 'film-worker', summary: '执行一个后台任务', usage: ['node tools/film/lib/worker.mjs <任务目录>'],
    positionals: [{ name: 'dir', label: '<任务目录>' }],
    async run({ args }) {
      const state = await runWorker(args.dir);
      return { exitCode: { done: 0, cancelled: 130, failed: 1 }[state.status] };
    },
  });
  // 被取消的任务可能仍有自己的句柄，状态落盘后结束整个工作进程。
  process.exit(await runCli(command, process.argv.slice(2), { signals: false }));
}
