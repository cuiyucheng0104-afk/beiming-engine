// 结算的三条根因：作业实例、唯一结算入口、停止确认。每条测试都用「执行器回报 12 显卡秒、345 个 token」这组数。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRemoteJobHandler, loadQueue, openWorkspace, Scheduler } from './index.mjs';
import { processRecordAlive } from './workspace.mjs';

const api = new URL('./index.mjs', import.meta.url).href;
const SHA_A = 'a'.repeat(40);
const SPENT = { gpuSeconds: 12, renderedFrames: 3, deliveredFrames: 0, tokensByTier: { sonnet: 345 } };
const SPENT_RUN_ID = '20261201-090000-aaaaaaa-0c0c';
const OLD_RUN_ID = '20261201-080000-aaaaaaa-0d0d';
const TERMINAL = ['succeeded', 'failed', 'canceled', 'stopped'];
const posixOnly = process.platform === 'win32' ? '要用 POSIX 信号与进程组；Windows 一路要在真机上验' : false;

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeWorkspace(t) {
  const workspace = openWorkspace(makeTempDir(t, 'beiming-settle-ws-'));
  fs.writeFileSync(workspace.resolve('film.json'), JSON.stringify({
    format: 'film/3.0', id: 'demo', output: { size: [16, 16], fps: '24', frames: 2 },
    shots: [{ id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'build-script', entry: 'shots/s01.mjs', colorRef: 'scene' }],
    style: { view: { scene: 'linear', display: 'srgb' } }, predicates: { base: [] }, delivery: { master: 'test' },
  }));
  fs.writeFileSync(workspace.resolve('shots/s01.mjs'), 'export const ok = true;\n');
  workspace.commitRevision(0);
  return workspace;
}

const device = () => new Scheduler({ totalMB: 1000, previewReserveMB: 200, budgetsMB: { final: 800, draft: 600, preview: 200, verify: 100 } });

function record({ runId = SPENT_RUN_ID, ok = false, cost = SPENT, wallSeconds = 7 } = {}) {
  return {
    schemaVersion: 1, runId, sha: SHA_A, command: ['node', 'render.mjs'], exitCode: ok ? 0 : 130,
    error: ok ? null : 'interrupted', files: [], fetchProblems: [], wallSeconds,
    envelope: ok ? { ok: true, exitCode: 0, outputs: [], ...(cost && { cost }) } : { ok: false, exitCode: 130, error: { code: 'interrupted', message: '中断' }, ...(cost && { cost }) },
  };
}

function writeRecord(file, options) {
  fs.writeFileSync(file, JSON.stringify(record(options)));
  return file;
}

const rowsOf = (queue, jobId) => queue.readLedger().filter(row => row.jobId === jobId);

function assertSpentOnce(queue, jobId, attempt, status, instance) {
  const rows = rowsOf(queue, jobId).filter(row => row.attempt === attempt && (instance === undefined || row.instance === instance));
  assert.equal(rows.length, 1, `${jobId} 第 ${attempt} 轮应恰好一行`);
  assert.equal(rows[0].status, status);
  assert.equal(rows[0].gpuSeconds, 12);
  assert.equal(rows[0].gpuKnown, true);
  assert.equal(rows[0].totalTokens, 345);
  assert.equal(rows[0].tokensByTier.sonnet, 345);
  return rows[0];
}

const remotePayload = { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'] };
const remoteJob = (queue, extra = {}) => queue.enqueue({ kind: 'draft', handler: 'remote', rev: 0, payload: remotePayload, ...extra });

function started() {
  let mark;
  const promise = new Promise(resolve => { mark = resolve; });
  return { promise, mark };
}

function gate() {
  let open;
  const promise = new Promise(resolve => { open = resolve; });
  return { promise, open };
}

async function until(check, ms = 5000) {
  for (const end = performance.now() + ms; performance.now() < end;) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(check(), '等待超时');
}

const terminalEvent = (queue, jobId, attempt) =>
  queue.getJob(jobId).events.find(event => event.attempt === attempt && TERMINAL.includes(event.type));
const pendingOf = (queue, jobId, attempt) => terminalEvent(queue, jobId, attempt)?.pendingSettlement;

// 与队列判活同一口径：被杀了、还没人收尸的僵尸算已停（不带 init 的容器里孤儿僵尸没人回收）。
const pidAlive = pid => processRecordAlive({ pid });

// 起一个独立进程组里的长命进程，当作「远程命令行还在跑」；测试收尾整组清掉。
function liveGroup(t) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { detached: process.platform !== 'win32', stdio: 'ignore' });
  child.unref();
  const kill = () => {
    try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGKILL'); } catch {}
  };
  t.after(kill);
  return { pid: child.pid, kill };
}

test('V1 命令行自己收到 SIGTERM、打印中断信封退出：远程已开跑而用量不完整，进待补账不记零', { skip: posixOnly, timeout: 20_000 }, async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v1-');
  const pidFile = path.join(dir, 'cli.pid');
  const cli = path.join(dir, 'cli.mjs');
  fs.writeFileSync(cli, `
    import fs from 'node:fs';
    process.on('SIGTERM', () => {
      process.stdout.write(JSON.stringify({ schemaVersion: 1, ok: false, exitCode: 143, command: 'remote run', error: { code: 'interrupted', message: '收到 SIGTERM，已停止并清理' }, outputs: [], warnings: [] }) + '\\n', () => process.exit(143));
    });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setInterval(() => {}, 10000);
  `);
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({ cliPath: cli, reportGraceMs: 2000 }) } });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'));
  process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGTERM'); // 队列没发过停止信号
  const done = await running;
  assert.equal(done.status, 'failed');
  assert.ok(pendingOf(queue, job.id, 1), '中断信封不带用量，应进待补账');
  assert.equal(rowsOf(queue, job.id).length, 0, '不得按零结算');
  const sum = queue.summarizeLedger();
  assert.equal(sum.pendingSettlements, 1);
  assert.equal(sum.complete, false);
});

test('V2 已收到显卡秒与 token、运行记录后到却只有墙钟：按字段合并，已收到的不被清掉', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v2-');
  const recordPath = path.join(dir, 'later.json');
  const begun = started();
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID, cost: SPENT }), { once: true });
    }),
  }) } });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  assert.equal(pendingOf(queue, job.id, 1).received.gpuSeconds, 12);
  writeRecord(recordPath, { cost: null, wallSeconds: 7 }); // 运行记录只有墙钟
  const row = assertSpentOnce(queue, job.id, 1, 'canceled');
  assert.equal(row.wallMs, 7000);
  assert.equal(row.renderedFrames, 3);
});

test('V3 派发先耗尽宽限期、执行器还没返回时才告知运行记录：登记并进待补账，重启后照样找回', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v3-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  const announce = gate();
  const begun = started();
  const queue = loadQueue(workspace.root, { scheduler: device(), settleGraceMs: 5000, handlers: { remote: createRemoteJobHandler({
    reportGraceMs: 50,
    runner: async (plan, { onRunRecord }) => {
      begun.mark();
      await announce.promise;
      onRunRecord({ runId: SPENT_RUN_ID, manifestPath: recordPath });
      await new Promise(() => {}); // 一直不返回
    },
  }) } });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  assert.ok(pendingOf(queue, job.id, 1));
  announce.open();
  await until(() => pendingOf(queue, job.id, 1)?.recover?.runId === SPENT_RUN_ID);
  writeRecord(recordPath);
  const restarted = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({ runner: async () => ({}) }) } });
  assertSpentOnce(restarted, job.id, 1, 'canceled');
});

test('V4 成功分支：同一提交重跑复用运行记录路径，本轮回报的运行编号对不上旧文件就不采信', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v4-');
  const recordPath = writeRecord(path.join(dir, 'reused.json'), { runId: OLD_RUN_ID, ok: true, cost: { gpuSeconds: 99, tokensByTier: { sonnet: 9999 } } });
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: async () => ({ ok: true, exitCode: 0, runJson: recordPath, runId: SPENT_RUN_ID }),
  }) } });
  const job = remoteJob(queue);
  const done = await queue.runJob(job.id);
  assert.equal(done.status, 'failed', '运行记录对不上，产物也核验不了');
  assert.ok(pendingOf(queue, job.id, 1));
  assert.equal(rowsOf(queue, job.id).length, 0, '上一轮的用量不得记到这一轮');
  writeRecord(recordPath, { ok: true });
  assertSpentOnce(queue, job.id, 1, 'failed');
});

test('V5 归档目录后再建同名作业：两代各记一行；重启扫描覆盖归档目录里的待补账', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v5-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  const begun = started();
  const handlers = {
    remote: createRemoteJobHandler({
      runner: (plan, { signal }) => new Promise(resolve => {
        begun.mark();
        signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID }), { once: true });
      }),
    }),
    plain: () => ({ cost: SPENT }),
  };
  const queue = loadQueue(workspace.root, { handlers });
  const first = remoteJob(queue);
  const running = queue.runJob(first.id);
  await begun.promise;
  await queue.cancelJob(first.id);
  await running;
  const jobDir = path.dirname(queue.jobFile(first.id));
  fs.renameSync(jobDir, `${jobDir}.old`);

  const second = queue.enqueue({ id: first.id, kind: 'draft', handler: 'plain', rev: 0 });
  assert.equal((await queue.runJob(second.id)).status, 'succeeded');
  writeRecord(recordPath); // 第一代的运行记录晚到
  const restarted = loadQueue(workspace.root, { handlers });
  const rows = rowsOf(restarted, first.id).filter(row => row.attempt === 1);
  assert.equal(rows.length, 2, '两代的第 1 轮各记一行');
  assert.notEqual(rows[0].instance, rows[1].instance);
  for (const row of rows) {
    assert.equal(row.gpuSeconds, 12);
    assert.equal(row.totalTokens, 345);
  }
  assert.deepEqual(rows.map(row => row.status).sort(), ['canceled', 'succeeded']);
});

test('V6 升级前开跑、盘上没有找回标识的远程轮次崩溃后重放：待补账不记零；登记写盘失败不派发', { timeout: 30_000 }, async t => {
  const workspace = makeWorkspace(t);
  const handlers = { remote: createRemoteJobHandler({ runner: async () => ({ ok: true, exitCode: 0, sha: SHA_A, cost: { gpuSeconds: 1 } }) }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { loadQueue } from ${JSON.stringify(api)};
    const [root, id] = process.argv.slice(1);
    const queue = loadQueue(root, { handlers: { remote: ({ step }) => step('remote-dispatch', () => process.exit(0)) } });
    await queue.runJob(id);
  `, workspace.root, job.id], { encoding: 'utf8', timeout: 25_000 });
  assert.equal(child.status, 0, child.stderr);
  const file = queue.jobFile(job.id);
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete legacy.instance; // 升级前的作业记录没有实例
  fs.writeFileSync(file, JSON.stringify(legacy));
  const replayed = await queue.replay(job.id);
  assert.equal(replayed.status, 'succeeded');
  assert.equal(terminalEvent(queue, job.id, 1).reason, 'interrupted');
  assert.ok(pendingOf(queue, job.id, 1), '远程轮次用量未知，应待补账');
  assert.equal(rowsOf(queue, job.id).filter(row => row.attempt === 1).length, 0);

  let called = false;
  const handler = createRemoteJobHandler({ runner: async () => { called = true; return {}; } });
  await assert.rejects(handler({ job: { payload: remotePayload }, registerRecovery: () => { throw new Error('登记写盘失败'); } }), /登记写盘失败/);
  assert.equal(called, false, '登记失败不得继续派发');
});

test('V7 汇总途中另一进程补完账：账本与待补账出自同一次快照，不在少算时报完整', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-v7-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  const begun = started();
  const handlers = { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID }), { once: true });
    }),
  }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  const other = loadQueue(workspace.root, { handlers });
  const jobsDir = path.dirname(path.dirname(queue.jobFile(job.id)));
  const readdir = fs.readdirSync;
  let calls = 0;
  let busy = false;
  fs.readdirSync = (target, ...rest) => {
    if (!busy && path.resolve(String(target)) === jobsDir && (calls += 1) === 3) {
      busy = true;
      writeRecord(recordPath);
      other.readLedger(); // 另一进程在这一刻补完账
      busy = false;
    }
    return readdir(target, ...rest);
  };
  let sum;
  try {
    sum = queue.summarizeLedger();
  } finally {
    fs.readdirSync = readdir;
  }
  assert.ok(calls >= 3, '汇总应扫描作业目录');
  if (sum.complete) {
    assert.equal(sum.gpuSeconds, 12, '报完整时必须已包含补上的这一行');
    assert.equal(sum.totalTokens, 345);
  } else {
    assert.equal(sum.pendingSettlements, 1);
  }
});

test('V8 抢占时旧执行没确认停下（进程树没清理干净）：不开下一轮，也不许手动重放', async t => {
  const workspace = makeWorkspace(t);
  const begun = started();
  let calls = 0;
  const queue = loadQueue(workspace.root, { scheduler: device(), handlers: {
    plain: ({ signal }) => {
      calls += 1;
      begun.mark();
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('被抢占'), { cost: SPENT, cleanup: 'incomplete' })), { once: true });
      });
    },
    final: () => ({ cost: { gpuSeconds: 1 } }),
  } });
  const job = queue.enqueue({ kind: 'draft', handler: 'plain', rev: 0 });
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.runJob(queue.enqueue({ kind: 'final', handler: 'final', rev: 0 }).id);
  const done = await running;
  assert.equal(calls, 1, '旧执行没确认停下，不得开下一轮');
  assert.equal(done.status, 'stopped');
  assert.ok(terminalEvent(queue, job.id, 1).restartBlocked);
  assertSpentOnce(queue, job.id, 1, 'stopped');
  assert.throws(() => queue.replay(job.id), /仍在运行|确认不了/);
});

test('V9 运行中归档目录、同名作业接着开跑：旧作业收尾不删新作业的中间产物', async t => {
  const workspace = makeWorkspace(t);
  const firstGate = gate();
  const secondGate = gate();
  const firstBegun = started();
  const secondBegun = started();
  let secondPartial;
  const queue = loadQueue(workspace.root, { scheduler: device(), handlers: {
    first: async ({ intermediateDir }) => {
      fs.writeFileSync(path.join(intermediateDir, 'partial.bin'), 'first');
      firstBegun.mark();
      await firstGate.promise;
      return { cost: SPENT };
    },
    second: async ({ intermediateDir }) => {
      secondPartial = path.join(intermediateDir, 'partial.bin');
      fs.writeFileSync(secondPartial, 'second');
      secondBegun.mark();
      await secondGate.promise;
      return { cost: SPENT };
    },
  } });
  const first = queue.enqueue({ kind: 'preview', handler: 'first', rev: 0 });
  const firstRun = queue.runJob(first.id);
  await firstBegun.promise;
  const jobDir = path.dirname(queue.jobFile(first.id));
  fs.renameSync(jobDir, `${jobDir}.old`);
  const second = queue.enqueue({ id: first.id, kind: 'preview', handler: 'second', rev: 0 });
  const secondRun = queue.runJob(second.id);
  await secondBegun.promise;
  firstGate.open();
  assert.equal((await firstRun).status, 'succeeded');
  assert.equal(fs.readFileSync(secondPartial, 'utf8'), 'second', '旧作业收尾不得删掉替换作业的中间产物');
  secondGate.open();
  assert.equal((await secondRun).status, 'succeeded');
});

// ---- 结构性测试：守住这一类错写不出来 ----

test('结构一：一轮的用量只经唯一结算入口写账本（队列 applyReport / appendRow，远程 usageOf）', () => {
  const queueSource = fs.readFileSync(new URL('./queue.mjs', import.meta.url), 'utf8');
  const remoteSource = fs.readFileSync(new URL('./remote.mjs', import.meta.url), 'utf8');
  const bodyOf = (source, name) => {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `缺少 ${name}`);
    const next = source.indexOf('\n  function ', start + 1);
    return [start, next < 0 ? source.length : next];
  };
  const within = (source, pattern, name) => {
    const [start, end] = bodyOf(source, name);
    const hits = [...source.matchAll(pattern)].map(match => match.index);
    assert.ok(hits.length > 0, `${pattern} 应出现`);
    for (const index of hits) assert.ok(index > start && index < end, `${pattern} 只许出现在 ${name} 里（第 ${source.slice(0, index).split('\n').length} 行越界）`);
  };
  within(queueSource, /prepareSettlement\(/g, 'applyReport');
  within(queueSource, /pendingSettlement\s*=|pendingSettlement:\s*\{|\.settlement\s*=/g, 'applyReport');
  within(queueSource, /appendSettlement\(/g, 'appendRow');
  assert.doesNotMatch(remoteSource, /appendSettlement|prepareSettlement|appendJobLedger/);
  // 派发的每个出口都经 usageOf 归类：成功交回与抛错都套 withUsage
  assert.match(remoteSource, /return withUsage\(/);
  assert.match(remoteSource, /throw withUsage\(/);
  within(remoteSource, /costPending:\s*\{/g, 'usageOf');
});

test('结构二：同名作业归档重建后两代各自记账、互不吞并、互不删对方产物', async t => {
  const workspace = makeWorkspace(t);
  const queue = loadQueue(workspace.root, { keep: undefined, handlers: {
    first: ({ intermediateDir }) => {
      fs.writeFileSync(path.join(intermediateDir, 'partial.bin'), 'first');
      throw Object.assign(new Error('第一代失败'), { cost: SPENT });
    },
    second: ({ intermediateDir }) => {
      fs.writeFileSync(path.join(intermediateDir, 'partial.bin'), 'second');
      return { cost: SPENT };
    },
  } });
  const first = queue.enqueue({ kind: 'draft', handler: 'first', rev: 0, keep: 'failed-only' });
  assert.equal((await queue.runJob(first.id)).status, 'failed');
  const firstInstance = queue.getJob(first.id).instance;
  const kept = path.join(workspace.intermediateDir(first.id, 1, firstInstance), 'partial.bin');
  assert.ok(fs.existsSync(kept));
  const jobDir = path.dirname(queue.jobFile(first.id));
  fs.renameSync(jobDir, `${jobDir}.old`);
  const second = queue.enqueue({ id: first.id, kind: 'draft', handler: 'second', rev: 0 });
  assert.equal((await queue.runJob(second.id)).status, 'succeeded');
  const secondInstance = queue.getJob(second.id).instance;
  assert.notEqual(firstInstance, secondInstance);
  assert.ok(fs.existsSync(kept), '第二代收尾不得删第一代保留的产物');
  assertSpentOnce(queue, first.id, 1, 'failed', firstInstance);
  assertSpentOnce(queue, first.id, 1, 'succeeded', secondInstance);
});

test('结构三：旧执行没确认停止时，抢占后的下一轮、手动重放、崩溃后重放三条路径全部被拒', { skip: posixOnly, timeout: 30_000 }, async t => {
  const workspace = makeWorkspace(t);
  // 1) 抢占后的下一轮：执行函数登记的远程进程组还活着
  const remote = liveGroup(t);
  const begun = started();
  let calls = 0;
  const queue = loadQueue(workspace.root, { scheduler: device(), handlers: {
    plain: ({ signal, registerProcess }) => {
      calls += 1;
      if (calls > 1) return { cost: { gpuSeconds: 1 } };
      registerProcess({ pid: remote.pid, group: true });
      begun.mark();
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ cost: SPENT }), { once: true }));
    },
    final: () => ({ cost: { gpuSeconds: 1 } }),
  } });
  const job = queue.enqueue({ kind: 'draft', handler: 'plain', rev: 0 });
  const running = queue.runJob(job.id);
  await begun.promise;
  const final = queue.runJob(queue.enqueue({ kind: 'final', handler: 'final', rev: 0 }).id);
  const done = await running;
  assert.equal(calls, 1, '远程进程组还活着，不得开下一轮');
  assert.equal(done.status, 'stopped');
  assert.match(terminalEvent(queue, job.id, 1).restartBlocked, new RegExp(`${remote.pid}`));
  assertSpentOnce(queue, job.id, 1, 'stopped');
  // 2) 手动重放
  assert.throws(() => queue.replay(job.id), new RegExp(`${remote.pid}`));
  remote.kill(); // 远程进程组停了，旧轮次才让出这块卡
  await until(() => !pidAlive(remote.pid));
  assert.equal((await final).status, 'succeeded');
  assert.equal((await queue.replay(job.id)).attempt, 2, '确认停下之后可以重放');

  // 3) 崩溃后重放：队列进程没了，它起的远程进程组还活着
  const crashed = queue.enqueue({ kind: 'preview', handler: 'plain', rev: 0 });
  const pidFile = path.join(makeTempDir(t, 'beiming-structure3-'), 'group.pid');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { spawn } from 'node:child_process';
    import fs from 'node:fs';
    import { loadQueue } from ${JSON.stringify(api)};
    const [root, id, pidFile] = process.argv.slice(1);
    const queue = loadQueue(root, { handlers: { plain: ({ registerProcess }) => {
      const group = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { detached: true, stdio: 'ignore' });
      group.unref();
      fs.writeFileSync(pidFile, String(group.pid));
      registerProcess({ pid: group.pid, group: true });
      process.exit(0);
    } } });
    await queue.runJob(id);
  `, workspace.root, crashed.id, pidFile], { encoding: 'utf8', timeout: 25_000 });
  assert.equal(child.status, 0, child.stderr);
  const orphan = Number(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => { try { process.kill(-orphan, 'SIGKILL'); } catch {} });
  assert.throws(() => queue.replay(crashed.id), new RegExp(`${orphan}`));
  process.kill(-orphan, 'SIGKILL');
  await until(() => !pidAlive(orphan));
  assert.equal((await queue.replay(crashed.id)).status, 'succeeded');
});

// 运行记录里只有耗时、没有 cost：用量不完整，不论是开跑后断线还是被中断，都进待补账，拿到有效用量再结算。
async function timingOnlyCase(t, { stop }) {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-timing-only-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  fs.writeFileSync(recordPath, JSON.stringify({ ...record({ cost: null }), exitCode: stop ? 130 : 255, error: stop ? 'interrupted' : 'ssh: connection lost' }));
  const begun = started();
  const raw = stop
    ? { ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID }
    : { ok: false, exitCode: 255, runJson: recordPath, runId: SPENT_RUN_ID, error: { code: 'ssh-disconnected', message: 'SSH 连接中断' } };
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => (stop
      ? new Promise(resolve => {
        begun.mark();
        signal.addEventListener('abort', () => resolve(raw), { once: true });
      })
      : (begun.mark(), Promise.resolve(raw))),
  }) } });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  if (stop) await queue.cancelJob(job.id);
  const done = await running;
  assert.equal(done.status, stop ? 'canceled' : 'failed');
  assert.ok(pendingOf(queue, job.id, 1), '运行记录只有耗时，应进待补账');
  assert.equal(rowsOf(queue, job.id).length, 0, '不得记成零');
  writeRecord(recordPath); // 有效用量到了
  assertSpentOnce(queue, job.id, 1, stop ? 'canceled' : 'failed');
}

test('W1 作业开跑后 SSH 断线、运行记录只有耗时：按用量不完整进待补账，不记零', t => timingOnlyCase(t, { stop: false }));
test('W2 工作站代理来不及输出 cost、中断运行记录只有耗时：进待补账，拿到有效用量再结算', t => timingOnlyCase(t, { stop: true }));

test('X1 升级前留下的待补账（随机键、没有实例、没有执行进程记录）：升级后读账照样补上一次，账本行不带实例', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-x1-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  const begun = started();
  let calls = 0;
  const handlers = { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => (calls += 1) > 1 ? { ok: true, exitCode: 0, sha: SHA_A, cost: { gpuSeconds: 1 } } : new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID }), { once: true });
    }),
  }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  // 改成升级前的盘面
  const file = queue.jobFile(job.id);
  const old = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete old.instance;
  for (const event of old.events) {
    delete event.executor;
    delete event.lateVersion;
    if (event.recover) { delete event.recover.instance; delete event.recover.attempt; }
    if (event.pendingSettlement) {
      event.pendingSettlement.key = '6f1c0d2e-legacy-key';
      delete event.pendingSettlement.recover.instance;
      delete event.pendingSettlement.recover.attempt;
    }
  }
  fs.writeFileSync(file, JSON.stringify(old));
  writeRecord(recordPath);
  const upgraded = loadQueue(workspace.root, { handlers });
  const row = assertSpentOnce(upgraded, job.id, 1, 'canceled');
  assert.equal(row.instance, undefined);
  assertSpentOnce(upgraded, job.id, 1, 'canceled');
  assert.equal(upgraded.summarizeLedger().complete, true);
  assert.equal((await upgraded.replay(job.id)).attempt, 2, '旧盘面上已停的轮次可以重放');
});

test('Y1 运行记录标明用量不完整（强杀后进程组仍有成员）：即使正常成功收尾、带着 cost，也进待补账', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-y1-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  fs.writeFileSync(recordPath, JSON.stringify({ ...record({ ok: true }), usage: 'incomplete', usageGaps: ['cleanup-incomplete'] }));
  fs.mkdirSync(path.join(dir, SPENT_RUN_ID)); // 取回目录在，产物核验能过，这一轮正常成功收尾
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: async () => ({ ok: true, exitCode: 0, runJson: recordPath, runId: SPENT_RUN_ID }),
  }) } });
  const job = remoteJob(queue);
  assert.equal((await queue.runJob(job.id)).status, 'succeeded');
  assert.ok(pendingOf(queue, job.id, 1), '标明不完整的用量不得结算');
  assert.equal(pendingOf(queue, job.id, 1).received.gpuSeconds, 12, '已有的部分作为已收到的值留下');
  assert.equal(rowsOf(queue, job.id).length, 0);
  fs.writeFileSync(recordPath, JSON.stringify({ ...record({ ok: true }), usage: 'complete', usageGaps: [] }));
  assertSpentOnce(queue, job.id, 1, 'succeeded');
});

test('Y2 命令行信封标明没拿到运行记录：即使信封里带了 cost，也进待补账，不按它结算', async t => {
  const workspace = makeWorkspace(t);
  const begun = started();
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, cost: SPENT,
        remote: { runId: SPENT_RUN_ID, usage: 'incomplete', usageGaps: ['no-run-record'] } }), { once: true });
    }),
  }) } });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  assert.ok(pendingOf(queue, job.id, 1));
  assert.equal(pendingOf(queue, job.id, 1).received.totalTokens ?? pendingOf(queue, job.id, 1).received.tokensByTier.sonnet, 345);
  assert.equal(rowsOf(queue, job.id).length, 0);
  assert.equal(queue.summarizeLedger().pendingSettlements, 1);
});

// ---- 第三轮：结构里的缺口 ----

test('Z1 执行器已登记本轮运行编号，回报的却是上一轮的运行记录（内联或编号冲突）：拒绝验收，用量进待补账', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-z1-');
  const oldRecord = { ...record({ runId: OLD_RUN_ID, ok: true, cost: { gpuSeconds: 99, tokensByTier: { sonnet: 9999 } } }) };
  const oldPath = path.join(dir, 'old.json');
  fs.writeFileSync(oldPath, JSON.stringify(oldRecord));
  let mode = 'inline';
  const queue = loadQueue(workspace.root, { handlers: { remote: createRemoteJobHandler({
    runner: async (plan, { onRunRecord }) => {
      onRunRecord({ runId: SPENT_RUN_ID });
      return mode === 'inline'
        ? { ok: true, exitCode: 0, manifest: oldRecord }
        : { ok: true, exitCode: 0, runJson: oldPath, runId: OLD_RUN_ID };
    },
  }) } });
  for (const which of ['inline', 'conflict']) {
    mode = which;
    const job = remoteJob(queue);
    const done = await queue.runJob(job.id);
    assert.equal(done.status, 'failed', `${which}：上一轮的运行记录不得当成本轮成功`);
    assert.ok(pendingOf(queue, job.id, 1), `${which}：用量进待补账`);
    assert.equal(rowsOf(queue, job.id).length, 0, `${which}：上一轮的用量不得记到这一轮`);
  }
});

test('Z2 信封标明用量不完整：缺项落盘，之后读账只凭原封未动的运行记录不结算，新记录证明补齐了才结算', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-z2-');
  const recordPath = writeRecord(path.join(dir, `${SPENT_RUN_ID}.json`));
  const begun = started();
  const handlers = { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID,
        remote: { runId: SPENT_RUN_ID, usage: 'incomplete', usageGaps: ['cleanup-incomplete'] } }), { once: true });
    }),
  }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  assert.ok(pendingOf(queue, job.id, 1));
  assert.deepEqual(pendingOf(queue, job.id, 1).recover.usageGaps, ['cleanup-incomplete']);
  assert.equal(rowsOf(loadQueue(workspace.root, { handlers }), job.id).length, 0, '原封未动的运行记录不能证明缺项已补齐');
  fs.writeFileSync(recordPath, JSON.stringify({ ...record(), usage: 'complete', usageGaps: [] }));
  assertSpentOnce(loadQueue(workspace.root, { handlers }), job.id, 1, 'canceled');
});

test('Z3 已收到的分档 token 与找回记录里的分档逐档合并：记录只覆盖它实际回报的档位', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-z3-');
  const recordPath = path.join(dir, `${SPENT_RUN_ID}.json`);
  const begun = started();
  const handlers = { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: recordPath, runId: SPENT_RUN_ID,
        cost: { tokensByTier: { sonnet: 145 } } }), { once: true });
    }),
  }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  writeRecord(recordPath, { cost: { gpuSeconds: 12, tokensByTier: { opus: 200 } } });
  const [row] = rowsOf(queue, job.id);
  assert.equal(row.gpuSeconds, 12);
  assert.deepEqual([row.tokensByTier.sonnet, row.tokensByTier.opus, row.totalTokens], [145, 200, 345]);
});

test('Z4 汇总途中待补账作业被改名归档：发现目录变了就重扫，不报完整；归档成 job-1-old 读账照常', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-z4-');
  const begun = started();
  const handlers = { remote: createRemoteJobHandler({
    runner: (plan, { signal }) => new Promise(resolve => {
      begun.mark();
      signal.addEventListener('abort', () => resolve({ ok: false, exitCode: 130, runJson: path.join(dir, 'never.json'), runId: SPENT_RUN_ID }), { once: true });
    }),
  }) };
  const queue = loadQueue(workspace.root, { handlers });
  const job = remoteJob(queue);
  const running = queue.runJob(job.id);
  await begun.promise;
  await queue.cancelJob(job.id);
  await running;
  const jobDir = path.dirname(queue.jobFile(job.id));
  const target = path.join(jobDir, 'job.json');
  const open = fs.openSync;
  let armed = false;
  let moved = false;
  fs.openSync = (file, ...rest) => {
    if (armed && !moved && path.resolve(String(file)) === target) {
      moved = true;
      fs.renameSync(jobDir, `${jobDir}.old`); // 列完目录、读记录之前被改名归档
    }
    return open(file, ...rest);
  };
  let sum;
  try {
    queue.readLedger();
    armed = true;
    sum = queue.summarizeLedger();
  } finally {
    fs.openSync = open;
  }
  assert.ok(moved, '应在汇总途中触发改名');
  assert.equal(sum.pendingSettlements, 1);
  assert.equal(sum.complete, false);
  fs.renameSync(`${jobDir}.old`, `${jobDir}-old`);
  assert.deepEqual(queue.readLedger(), []);
  assert.equal(queue.summarizeLedger().pendingSettlements, 1);
});

test('Z7 队列崩溃后原进程号被无关进程复用：按进程号加起始标记认身份，重放照常恢复', { skip: posixOnly, timeout: 30_000 }, async t => {
  const workspace = makeWorkspace(t);
  const queue = loadQueue(workspace.root, { handlers: { draft: () => ({ cost: SPENT }) } });
  const job = queue.enqueue({ kind: 'draft', handler: 'draft', rev: 0 });
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { loadQueue } from ${JSON.stringify(api)};
    const [root, id] = process.argv.slice(1);
    const queue = loadQueue(root, { handlers: { draft: ({ step }) => step('render', () => process.exit(0)) } });
    await queue.runJob(id);
  `, workspace.root, job.id], { encoding: 'utf8', timeout: 25_000 });
  assert.equal(child.status, 0, child.stderr);
  // 原进程号被一个长期运行的无关进程拿去：进程号在，起始标记对不上
  const reused = liveGroup(t);
  const jobDir = path.dirname(queue.jobFile(job.id));
  for (const name of fs.readdirSync(jobDir).filter(name => /^attempt-1\.owner-/.test(name))) {
    const [first, mark] = fs.readFileSync(path.join(jobDir, name), 'utf8').split('\n');
    const uuid = first.split(/\s+/)[1];
    fs.writeFileSync(path.join(jobDir, name), `${reused.pid} ${uuid}\n${mark ? 'darwin:Mon Jan  1 00:00:00 2001' : ''}\n`);
  }
  const file = queue.jobFile(job.id);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const event of saved.events) {
    if (event.executor) event.executor = { pid: reused.pid, startMark: 'darwin:Mon Jan  1 00:00:00 2001' };
  }
  fs.writeFileSync(file, JSON.stringify(saved));
  const replayed = await queue.replay(job.id);
  assert.equal(replayed.status, 'succeeded');
  assert.equal(replayed.attempt, 2);
});

test('结构四：判活只有一个入口（进程号加起始标记都对上才算还活着），队列里没有只看进程号的判活', () => {
  const queueSource = fs.readFileSync(new URL('./queue.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(queueSource, /processIsAlive/, 'queue.mjs 不得只凭进程号判活');
  const start = queueSource.indexOf('function isAlive(');
  assert.ok(start >= 0, '缺少唯一的判活入口 isAlive');
  const end = queueSource.indexOf('\n  function ', start + 1);
  const hits = [...queueSource.matchAll(/processRecordAlive\(/g)].map(match => match.index);
  assert.equal(hits.length, 1);
  assert.ok(hits[0] > start && (end < 0 || hits[0] < end), 'processRecordAlive 只许在 isAlive 里调用');
});
