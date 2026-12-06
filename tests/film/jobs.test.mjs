import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { alive } from '../../engine/render/lib/lock.mjs';
import { FilmError } from '../../tools/film/lib/exit.mjs';
import { cancelJob, jobsRoot, listJobs, readEvents, readJob, resumeJob, startJob, waitJob } from '../../tools/film/lib/jobs.mjs';
import { runWorker } from '../../tools/film/lib/worker.mjs';
import { killTree } from '../../tools/film/lib/proc.mjs';
import { runCli } from './helpers.mjs';

export const BEIMING_TEST_SERIAL = '起后台工作进程并等它的状态变化';

const module = 'tests/film/fixtures/job-tasks.mjs';
const wait = { pollMs: 25, timeoutMs: 30000 };
const isBusy = e => e instanceof FilmError && e.exitCode === 5 && e.code === 'busy.job-active';

function work(t) {
  const film = fs.mkdtempSync(path.join(os.tmpdir(), 'film-job-'));
  const pids = new Set();
  t.after(async () => {
    try {
      for (const pid of pids) if (alive(pid)) assert.ok((await killTree(pid)).exited);
    } finally { fs.rmSync(film, { recursive: true, force: true }); }
  });
  const track = j => { pids.add(j.pid); return j; };
  return { film, start: (name, args) => startJob(film, { kind: name, module, export: name, args }).then(track),
    resume: id => resumeJob(film, id).then(track), finish: (id, options) => waitJob(film, id, { ...wait, ...options }) };
}

async function until(test) {
  const deadline = AbortSignal.timeout(30000);
  while (!test()) {
    assert.equal(deadline.aborted, false, '未在等待期内观察到预期状态');
    await sleep(25);
  }
}

test('启动确认先于任务完成，事件按序分页并交给等待方', async t => {
  const w = work(t);
  const j = await w.start('count', { n: 5, pauseAt: 1 });
  assert.equal(j.status, 'running');
  assert.equal(j.dir, path.join(jobsRoot(w.film), j.jobId));
  assert.equal(readJob(w.film, j.jobId).stale, false);
  const seen = [];
  const finished = w.finish(j.jobId, { onEvent: e => seen.push(e) });
  fs.writeFileSync(path.join(j.dir, 'continue'), '');
  const state = await finished;
  assert.deepEqual(state.result, { count: 5 });
  assert.equal(state.status, 'done');
  assert.equal(state.events, 5);
  assert.equal(state.attempt, 1);
  assert.deepEqual(seen.map(e => e.seq), [1, 2, 3, 4, 5]);
  assert.deepEqual(seen.map(e => e.data.step), [1, 2, 3, 4, 5]);
  assert.deepEqual(readEvents(w.film, j.jobId, { cursor: 2, limit: 2 }), { events: seen.slice(2, 4), nextCursor: 4 });
  assert.deepEqual(cancelJob(w.film, j.jobId), { requested: false, status: 'done' });
  await assert.rejects(w.resume(j.jobId), { exitCode: 2 });
});

test('任务异常保留错误消息，CLI 等待失败退出 1', async t => {
  const w = work(t);
  const j = await w.start('fail');
  const state = await w.finish(j.jobId);
  assert.equal(state.status, 'failed');
  assert.equal(state.error.message, '任务主动报错');
  assert.equal(fs.readFileSync(path.join(j.dir, 'events.ndjson'), 'utf8'), '');
  const cli = runCli(['job-status', w.film, j.jobId, '--wait', '--json'], { timeout: 30000 });
  assert.equal(cli.code, 1, cli.stderr);
  assert.equal(cli.json.data.status, 'failed');
  assert.equal(runCli(['job-status', w.film, j.jobId, '--json'], { timeout: 30000 }).code, 0);
});

test('同作品只运行一个任务，取消和等待后释放锁', async t => {
  const w = work(t);
  const j = await w.start('waitForCancel');
  await assert.rejects(w.start('count', { n: 1 }), isBusy);
  await assert.rejects(w.resume(j.jobId), { exitCode: 2 });
  await assert.rejects(w.finish(j.jobId, { timeoutMs: 10 }), { exitCode: 124 });
  await until(() => readJob(w.film, j.jobId).events === 1);
  const cancel = runCli(['job-cancel', w.film, j.jobId, '--json'], { timeout: 30000 });
  assert.equal(cancel.code, 0, cancel.stderr);
  assert.deepEqual(cancel.json.data, { requested: true, status: 'running' });
  const cli = runCli(['job-status', w.film, j.jobId, '--wait', '--json'], { timeout: 30000 });
  assert.equal(cli.code, 130, cli.stderr);
  assert.equal(cli.json.data.status, 'cancelled');
  assert.equal(JSON.parse(cli.stderr.split('\n')[0]).type, 'ready');
  const next = await w.start('count', { n: 2 });
  const done = runCli(['job-status', w.film, next.jobId, '--events', '--cursor', '1', '--wait', '--json'], { timeout: 30000 });
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.json.data.status, 'done');
  assert.deepEqual(done.json.data.events.map(e => e.seq), [2]);
  assert.equal(done.json.data.nextCursor, 2);
  assert.deepEqual(done.stderr.trim().split('\n').map(line => JSON.parse(line).seq), [1, 2]);
  assert.deepEqual(listJobs(w.film).map(job => job.jobId), [next.jobId, j.jobId]);
});

test('失败后并发续跑只接受一次，已完成的步不重复', async t => {
  const w = work(t);
  const j = await w.start('count', { n: 4, failAt: 2 });
  assert.equal((await w.finish(j.jobId)).status, 'failed');
  const [resumed, other] = await Promise.allSettled([w.resume(j.jobId), w.resume(j.jobId)]);
  assert.equal(resumed.status, 'fulfilled');
  assert.ok(isBusy(other.reason));
  const state = await w.finish(j.jobId);
  assert.equal(state.status, 'done');
  assert.equal(state.attempt, 2);
  const { events } = readEvents(w.film, j.jobId);
  assert.deepEqual(events.map(e => [e.seq, e.data.step]), [[1, 1], [2, 2], [3, 3], [4, 4]]);
  assert.equal(state.result.count, 4);
});

test('工作进程突然消失后标记失联，从最后的检查点续跑', async t => {
  const w = work(t);
  const j = await w.start('count', { n: 4, pauseAt: 2 });
  await until(() => readJob(w.film, j.jobId).events === 2);
  // 暂停后无法处理温和退出信号，从而模拟来不及记录终态的进程退出。
  if (process.platform !== 'win32') process.kill(j.pid, 'SIGSTOP');
  assert.ok((await killTree(j.pid, { graceMs: 0 })).exited);
  const stale = await w.finish(j.jobId);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.stale, true);
  const cli = runCli(['job-status', w.film, j.jobId, '--wait', '--json'], { timeout: 30000 });
  assert.equal(cli.code, 1, cli.stderr);
  assert.equal(cli.json.data.status, 'stale');
  await w.resume(j.jobId);
  const state = await w.finish(j.jobId);
  assert.equal(state.status, 'done');
  assert.equal(state.attempt, 2);
  assert.deepEqual(readEvents(w.film, j.jobId).events.map(e => e.data.step), [1, 2, 3, 4]);
});

test('心跳逾期时，仍存在的进程也会报告失联', t => {
  const { film } = work(t);
  const jobId = randomUUID();
  const dir = path.join(jobsRoot(film), jobId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ jobId, kind: 'count' }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ status: 'running', pid: process.pid, attempt: 1 }));
  const heartbeat = path.join(dir, 'heartbeat');
  fs.writeFileSync(heartbeat, '');
  assert.equal(readJob(film, jobId).status, 'running');
  fs.utimesSync(heartbeat, 0, 0);
  assert.equal(readJob(film, jobId).status, 'stale');
});

test('取消后可续跑，取消标记不会传给下一次尝试', async t => {
  const w = work(t);
  const j = await w.start('count', { n: 2, pauseAt: 1 });
  await until(() => readJob(w.film, j.jobId).events === 1);
  cancelJob(w.film, j.jobId);
  assert.equal((await w.finish(j.jobId)).status, 'cancelled');
  await w.resume(j.jobId);
  assert.equal((await w.finish(j.jobId)).result.count, 2);
  assert.equal(fs.existsSync(path.join(j.dir, 'cancel.json')), false);
});

test('任务未响应取消也会退出并释放锁', async t => {
  const w = work(t);
  const j = await w.start('ignoreCancel');
  await until(() => readJob(w.film, j.jobId).events === 1);
  cancelJob(w.film, j.jobId);
  assert.equal((await w.finish(j.jobId)).status, 'cancelled');
  await until(() => !alive(j.pid));
  assert.equal(fs.existsSync(path.join(jobsRoot(w.film), 'active.lock')), false);
});

test('事件超过上限只追加一个截断标记', async t => {
  const { film } = work(t);
  const jobId = randomUUID();
  const dir = path.join(jobsRoot(film), jobId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ jobId, module, kind: 'flood', export: 'flood', args: { n: 10008 } }));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ status: 'queued', attempt: 1 }));
  assert.equal((await runWorker(dir)).status, 'done');
  assert.equal(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8').trimEnd().split('\n').length, 10001);
  const { events, nextCursor } = readEvents(film, jobId, { cursor: 9999 });
  assert.deepEqual(events.map(e => [e.seq, e.type]), [[10000, 'item'], [10001, 'truncated']]);
  assert.equal(nextCursor, 10001);
});

test('拒绝无效任务号、未知任务和仓库外的模块', async t => {
  const { film } = work(t);
  for (const id of [path.join('..', 'outside'), randomUUID()]) {
    for (const query of [readJob, readEvents, cancelJob]) assert.throws(() => query(film, id), { code: 'usage.no-such-job', exitCode: 2 });
    await assert.rejects(resumeJob(film, id), { exitCode: 2 });
  }
  await assert.rejects(startJob(film, { kind: 'test', module: path.join(film, 'outside.mjs'), export: 'count' }), { code: 'usage.path-escape' });
  assert.deepEqual(listJobs(film), []);
});
