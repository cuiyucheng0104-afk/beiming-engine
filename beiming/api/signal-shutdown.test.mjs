import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { tools as mediaTools } from '../comp/index.mjs';
import { loadQueue } from '../jobs/index.mjs';
import { issueAccountToken } from './auth.mjs';
import { startServer } from './server.mjs';
import { writeUsageReceipt } from './shutdown.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../..');
const CLI = join(HERE, 'cli.mjs');
const SHUTDOWN_URL = pathToFileURL(join(HERE, 'shutdown.mjs')).href;
const POSIX = process.platform !== 'win32';

function mediaSkip() {
  const { ffmpeg, ffprobe } = mediaTools();
  for (const [name, bin] of [['ffmpeg', ffmpeg], ['ffprobe', ffprobe]]) {
    if (!bin || spawnSync(bin, ['-version'], { stdio: 'ignore', timeout: 20000 }).status !== 0) return `缺少可执行的 ${name}`;
  }
  const probe = "import { launchBrowser } from './beiming/host/page/gpu.mjs'; const b = await launchBrowser(); await b.close();";
  return spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: REPO, stdio: 'ignore', timeout: 30000 }).status !== 0 && '无头浏览器不可执行';
}

function listDescendantPids(rootPid) {
  if (!POSIX || !Number.isSafeInteger(rootPid) || rootPid <= 1) return [];
  try {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 });
    const kids = new Map();
    for (const line of out.split('\n')) {
      const parts = line.trim().split(/\s+/).map(Number);
      if (parts.length !== 2 || !parts.every(Number.isFinite)) continue;
      const [pid, ppid] = parts;
      if (!kids.has(ppid)) kids.set(ppid, []);
      kids.get(ppid).push(pid);
    }
    const found = new Set();
    const queue = [rootPid];
    while (queue.length) {
      for (const child of kids.get(queue.shift()) ?? []) {
        if (!found.has(child)) {
          found.add(child);
          queue.push(child);
        }
      }
    }
    return [...found];
  } catch {
    return [];
  }
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

async function waitPidsExit(pids, timeoutMs = 5000) {
  const until = performance.now() + timeoutMs;
  while (performance.now() < until) {
    if (pids.every((p) => !isPidAlive(p))) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pids.every((p) => !isPidAlive(p));
}

function httpJson(baseUrl, method, path, token, body, agent) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, baseUrl);
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: `${u.pathname}${u.search}`,
      method,
      agent,
      headers: {
        authorization: `Bearer ${token}`,
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, env: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function spawnServe({ dataDir, receiptFile, ipc = false, extraArgs = [] }) {
  const env = { ...process.env };
  if (receiptFile) env.BEIMING_USAGE_RECEIPT = receiptFile;
  else delete env.BEIMING_USAGE_RECEIPT;
  const child = spawn(process.execPath, [CLI, 'serve', '--data-dir', dataDir, '--port', '0', ...extraArgs], {
    cwd: REPO,
    env,
    stdio: ['ignore', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])],
  });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  const url = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('exit', (code, sig) => reject(new Error(`serve 提前退出: code=${code} sig=${sig} stderr=${stderr}`)));
    child.stdout.on('data', (c) => {
      stdout += c;
      const line = stdout.split('\n').map((s) => s.trim()).find((s) => /^http:\/\/127\.0\.0\.1:\d+$/.test(s));
      if (line) resolve(line);
    });
  });
  return { child, url, getStderr: () => stderr };
}

test('api cli serve 渲染中收到 SIGINT / SIGTERM / IPC stop：不被浏览器启动器抢先退出、写完账本与独立回执、无残留浏览器进程', { skip: mediaSkip(), timeout: 180000 }, async (t) => {
  const cases = [
    ...(POSIX ? [['SIGINT', 130, false], ['SIGTERM', 143, false]] : []),
    ['IPC', 143, true],
  ];
  for (const [mode, expectedCode, ipc] of cases) {
    const dir = mkdtempSync(join(tmpdir(), `beiming-api-sig-${mode}-`));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const dataDir = join(dir, 'data');
    const receiptFile = join(dir, 'usage.receipt.json');
    const account = issueAccountToken(dataDir, { name: `acct-${mode}` });
    const srv = await spawnServe({ dataDir, receiptFile, ipc });
    const agent = new http.Agent({ keepAlive: true });
    t.after(() => {
      agent.destroy();
      if (srv.child.exitCode === null && srv.child.signalCode === null) {
        try { srv.child.kill('SIGKILL'); } catch {}
      }
    });

    // 启动时应先写入未定稿占位回执
    assert.equal(existsSync(receiptFile), true, `${mode}: serve 启动后应写入未定稿占位回执`);
    assert.equal(JSON.parse(readFileSync(receiptFile, 'utf8')).final, false, `${mode}: 运行中占位回执 final 必须为 false`);

    const created = await httpJson(srv.url, 'POST', '/v1/films', account, {
      template: 'title',
      output: { size: [640, 360], fps: '24/1', frames: 60 },
    }, agent);
    assert.equal(created.status, 200, JSON.stringify(created.env));
    const { film, token } = created.env.data;

    const submitted = await httpJson(srv.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final' }, agent);
    assert.equal(submitted.status, 200, JSON.stringify(submitted.env));
    const jobId = submitted.env.data.job;

    // 等至少 1 帧已出且作业仍在运行（此时 keep-alive 连接也保持打开）
    let live;
    const waitUntil = performance.now() + 60000;
    while (performance.now() < waitUntil) {
      live = (await httpJson(srv.url, 'GET', `/v1/jobs/${jobId}`, token, undefined, agent)).env.data;
      if (live.cost?.frames >= 1 || !['queued', 'running'].includes(live.status)) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(live.status, 'running', `${mode}: 应在渲染途中发中断，实际状态 ${JSON.stringify(live)}`);
    assert.ok(live.cost.frames >= 1, `${mode}: 中断前至少应完成 1 帧：${JSON.stringify(live)}`);

    const browserPids = listDescendantPids(srv.child.pid);
    if (POSIX) assert.ok(browserPids.length > 0, `${mode}: 渲染期间应存在浏览器子进程`);

    const exited = new Promise((resolve) => srv.child.once('exit', (code, signal) => resolve({ code, signal })));
    if (mode === 'IPC') srv.child.send({ type: 'stop' });
    else process.kill(srv.child.pid, mode);

    const exitRes = await exited;
    assert.equal(exitRes.signal, null, `${mode}: 应自行收尾退出而非被信号终止，stderr=${srv.getStderr()}`);
    assert.equal(exitRes.code, expectedCode, `${mode}: 退出码应为 ${expectedCode}，stderr=${srv.getStderr()}`);

    // 验证 meta 账本、outcome.json、queue job.json、独立用量回执全部真实落盘且一致
    const ledgerPath = join(dataDir, 'meta', `${film}.ledger.jsonl`);
    assert.equal(existsSync(ledgerPath), true, `${mode}: 账本文件必须存在`);
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(JSON.parse);
    const jobRow = rows.find((r) => r.step === 'job.render' && r.job === jobId);
    assert.ok(jobRow, `${mode}: 账本必须包含已取消的 job.render 行`);
    assert.equal(jobRow.status, 'canceled', JSON.stringify(jobRow));
    assert.ok(jobRow.frames >= live.cost.frames && jobRow.frames >= 1, JSON.stringify(jobRow));
    assert.ok(jobRow.gpuSeconds >= live.cost.gpuSeconds && jobRow.gpuSeconds > 0, JSON.stringify(jobRow));

    const outcomePath = join(dataDir, 'films', film, 'deliver', jobId, 'outcome.json');
    assert.equal(existsSync(outcomePath), true, `${mode}: outcome.json 必须写完`);
    const outcome = JSON.parse(readFileSync(outcomePath, 'utf8'));
    assert.equal(outcome.frames, jobRow.frames);
    assert.equal(outcome.cost.gpuSeconds, jobRow.gpuSeconds);

    const q = loadQueue(join(dataDir, 'films', film));
    const qJob = q.getJob(jobId);
    assert.equal(qJob.status, 'canceled');
    const summary = q.summarizeLedger();
    assert.equal(summary.complete, true, JSON.stringify(summary));
    assert.ok(summary.gpuSeconds > 0, JSON.stringify(summary));
    q.close();

    const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(receipt.metered, true);
    assert.equal(receipt.final, true, JSON.stringify(receipt));
    assert.equal(receipt.costGap, undefined, JSON.stringify(receipt));
    assert.equal(receipt.cost.renderedFrames, jobRow.frames, JSON.stringify(receipt));
    assert.equal(receipt.cost.gpuSeconds, jobRow.gpuSeconds, JSON.stringify(receipt));

    if (browserPids.length > 0) {
      assert.equal(await waitPidsExit(browserPids, 5000), true, `${mode}: 退出后不得残留浏览器进程 (${browserPids.join(',')})`);
    }
  }
});

test('api cli serve 在浏览器启动途中收到 SIGINT 时干净退出并无孤儿进程', { skip: !POSIX ? '需要 POSIX 信号' : mediaSkip(), timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-launch-sig-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const receiptFile = join(dir, 'usage.receipt.json');
  const account = issueAccountToken(dataDir, { name: 'acct-launch' });
  const srv = await spawnServe({ dataDir, receiptFile });
  t.after(() => {
    if (srv.child.exitCode === null && srv.child.signalCode === null) {
      try { srv.child.kill('SIGKILL'); } catch {}
    }
  });

  const created = await httpJson(srv.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [320, 180], fps: '24/1', frames: 24 },
  });
  const { film, token } = created.env.data;
  const submitted = await httpJson(srv.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final' });
  assert.equal(submitted.status, 200);

  // 立刻发 SIGINT（冷启动浏览器途中），持续记录期间产生的所有子进程 PID
  const tracked = new Set(listDescendantPids(srv.child.pid));
  const poller = setInterval(() => {
    for (const p of listDescendantPids(srv.child.pid)) tracked.add(p);
  }, 15);
  await new Promise((r) => setTimeout(r, 30));
  const exited = new Promise((resolve) => srv.child.once('exit', (code, signal) => resolve({ code, signal })));
  process.kill(srv.child.pid, 'SIGINT');
  const exitRes = await exited;
  clearInterval(poller);

  assert.equal(exitRes.signal, null, srv.getStderr());
  assert.equal(exitRes.code, 130, srv.getStderr());
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
  assert.equal(receipt.final, true, JSON.stringify(receipt));
  assert.ok(receipt.cost || receipt.costGap, JSON.stringify(receipt));
  if (tracked.size > 0) {
    assert.equal(await waitPidsExit([...tracked], 5000), true, `启动中中断后不得残留子进程 (${[...tracked].join(',')})`);
  }
});

test('browser.close 卡死时 work/server 按单调时限收尾、诚实标不完整进待补账且保留已渲帧证据', { skip: mediaSkip(), timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-hang-close-'));
  const realClosers = [];
  const origLaunch = chromium.launch;
  chromium.launch = async (...args) => {
    const b = await origLaunch.apply(chromium, args);
    const realClose = b.close.bind(b);
    realClosers.push(realClose);
    b.close = () => new Promise(() => {});
    return b;
  };
  t.after(async () => {
    chromium.launch = origLaunch;
    await Promise.allSettled(realClosers.map((fn) => fn()));
    rmSync(dir, { recursive: true, force: true });
  });

  const dataDir = join(dir, 'data');
  const account = issueAccountToken(dataDir, { name: 'acct-hang' });
  const api = await startServer({ dataDir, port: 0, stopTimeoutMs: 250 });

  const created = await httpJson(api.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [160, 90], fps: '24/1', frames: 2 },
  });
  const { film, token } = created.env.data;
  const submitted = await httpJson(api.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final', wait: 30 });
  assert.equal(submitted.status, 200);
  const jobId = submitted.env.data.job;
  let finalView = submitted.env.data;
  while (['queued', 'running'].includes(finalView.status)) {
    finalView = (await httpJson(api.url, 'GET', `/v1/jobs/${jobId}?wait=30`, token)).env.data;
  }

  const outcome = JSON.parse(readFileSync(join(dataDir, 'films', film, 'deliver', jobId, 'outcome.json'), 'utf8'));
  assert.equal(outcome.usageComplete, false, `清理超时必须标 usageComplete: false：${JSON.stringify(outcome)}`);
  assert.equal(outcome.costGap, 'cleanup-timeout', JSON.stringify(outcome));
  assert.equal(outcome.frames, 2);
  assert.ok(outcome.cost.gpuSeconds > 0, JSON.stringify(outcome));

  const rows = readFileSync(join(dataDir, 'meta', `${film}.ledger.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  const jobRow = rows.find((r) => r.step === 'job.render' && r.job === jobId);
  assert.equal(jobRow.usageComplete, false, JSON.stringify(jobRow));
  assert.equal(jobRow.costGap, 'cleanup-timeout', JSON.stringify(jobRow));
  assert.ok(jobRow.gpuSeconds > 0);

  // 队列层也必须进待补账而不是假完整结算
  const q = loadQueue(join(dataDir, 'films', film));
  const summary = q.summarizeLedger();
  assert.equal(summary.complete, false, `清理超时绝不能判账本完整：${JSON.stringify(summary)}`);
  assert.equal(summary.pendingSettlements, 1, JSON.stringify(summary));
  const qJob = q.getJob(jobId);
  const endEvent = qJob.events.at(-1);
  assert.ok(endEvent.pendingSettlement, JSON.stringify(endEvent));
  assert.equal(endEvent.pendingSettlement.received.renderedFrames, 2);
  assert.ok(endEvent.pendingSettlement.received.gpuSeconds > 0);
  q.close();

  const closeReport = await api.close();
  assert.equal(closeReport.usage.complete, false, JSON.stringify(closeReport));
  assert.equal(closeReport.usage.cost, null, '存在清理超时缺口时不得报完整 cost');
  assert.equal(closeReport.usage.costGap, 'cleanup-timeout');
  assert.equal(closeReport.usage.partialCost.renderedFrames, 2);
  assert.ok(closeReport.usage.partialCost.gpuSeconds > 0);
});

test('收尾卡住时按单调时钟上限强制退出且如实标不完整（含异步挂死与主线程同步死锁看门狗）', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-deadline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1) 异步收尾挂死：主线程单调截止定时器触发，写出 shutdown-timeout 不完整回执（保留 partialCost、不报 cost）并以 143 退出
  const receiptAsync = join(dir, 'async-timeout.receipt.json');
  const asyncScript = `
    import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
    const fakeApi = {
      close: () => new Promise(() => {}),
      usageSummary: ({ complete, costGap }) => ({
        complete: false,
        cost: null,
        costGap: costGap ?? 'shutdown-timeout',
        partialCost: { gpuSeconds: 1.25, renderedFrames: 3 },
        usageRecords: [{ job: 'j-1', step: 'job.render', status: 'final', gpuSeconds: 1.25, renderedFrames: 3 }],
      }),
    };
    installServerShutdown({ api: fakeApi, stopDeadlineMs: 300, receiptFile: ${JSON.stringify(receiptAsync)} });
    setInterval(() => {}, 60_000);
    process.stdout.write('READY\\n');
    await new Promise(() => {});
  `;
  const c1 = spawn(process.execPath, ['--input-type=module', '-e', asyncScript], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    c1.on('error', reject);
    c1.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
  });
  const t0 = performance.now();
  const c1Done = new Promise((resolve) => c1.once('exit', (code, signal) => resolve({ code, signal })));
  c1.send({ type: 'stop' });
  const r1 = await c1Done;
  const elapsed1 = performance.now() - t0;
  assert.equal(r1.signal, null);
  assert.equal(r1.code, 143);
  assert.ok(elapsed1 >= 250, `应在单调截止点后强制退出：${elapsed1.toFixed(1)}ms`);
  const rc1 = JSON.parse(readFileSync(receiptAsync, 'utf8'));
  assert.equal(rc1.final, true);
  assert.equal(rc1.cost, undefined, `收尾超时不得报假完整 cost：${JSON.stringify(rc1)}`);
  assert.equal(rc1.costGap, 'shutdown-timeout');
  assert.deepEqual(rc1.partialCost, { gpuSeconds: 1.25, renderedFrames: 3 });

  // 2) 主线程同步死锁：独立 Worker 看门狗按单调时钟强制结束进程树且不留孤儿子进程，占位回执保持 final: false
  if (POSIX) {
    const receiptSync = join(dir, 'sync-deadlock.receipt.json');
    const childPidFile = join(dir, 'sleeper.pid');
    const syncScript = `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
      const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      sleeper.unref();
      writeFileSync(${JSON.stringify(childPidFile)}, String(sleeper.pid));
      const fakeApi = {
        close() {
          for (;;) { /* 模拟主线程同步卡死 */ }
        },
        usageSummary: () => ({ complete: false, cost: null, costGap: 'shutdown-timeout', partialCost: null, usageRecords: [] }),
      };
      installServerShutdown({ api: fakeApi, stopDeadlineMs: 300, receiptFile: ${JSON.stringify(receiptSync)} });
      setInterval(() => {}, 60_000);
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const c2 = spawn(process.execPath, ['--input-type=module', '-e', syncScript], {
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    await new Promise((resolve, reject) => {
      let out = '';
      c2.on('error', reject);
      c2.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
    });
    const sleeperPid = Number(readFileSync(childPidFile, 'utf8').trim());
    t.after(() => { try { process.kill(-sleeperPid, 'SIGKILL'); } catch {} });
    assert.equal(isPidAlive(sleeperPid), true);

    const c2Done = new Promise((resolve) => c2.once('exit', (code, signal) => resolve({ code, signal })));
    c2.send({ type: 'stop' });
    const r2 = await c2Done;
    assert.ok(r2.signal === 'SIGKILL' || r2.code === 143, JSON.stringify(r2));
    assert.equal(await waitPidsExit([sleeperPid], 5000), true, `看门狗强杀时必须先清理子进程树 (${sleeperPid})`);
    const rc2 = JSON.parse(readFileSync(receiptSync, 'utf8'));
    assert.equal(rc2.final, false, `主线程死锁被看门狗强杀时不得报定稿完整：${JSON.stringify(rc2)}`);
    assert.equal(rc2.cost, undefined);
  }
});

test('api cli serve 拒绝非法 --stop-timeout 并以退出码 2 退出', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-bad-timeout-'));
  try {
    const r = spawnSync(process.execPath, [CLI, 'serve', '--data-dir', dir, '--port', '0', '--stop-timeout', 'abc'], {
      cwd: REPO,
      encoding: 'utf8',
      timeout: 15000,
    });
    assert.equal(r.status, 2, r.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('writeUsageReceipt 拒绝覆盖源码、媒体与未核验 JSON 文件，并支持二次信号立即强退写缺口回执', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-receipt-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const codeFile = join(dir, 'index.mjs');
  writeFileSync(codeFile, 'export const keep = 1;\n');
  assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0, renderedFrames: 0 } }, { file: codeFile }), false);
  assert.equal(readFileSync(codeFile, 'utf8'), 'export const keep = 1;\n');

  const foreignJson = join(dir, 'foreign.json');
  writeFileSync(foreignJson, '{"hello":"world"}\n');
  assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0, renderedFrames: 0 } }, { file: foreignJson }), false);
  assert.equal(readFileSync(foreignJson, 'utf8'), '{"hello":"world"}\n');

  if (POSIX) {
    const receiptDouble = join(dir, 'double-sig.receipt.json');
    const script = `
      import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
      const fakeApi = {
        close: () => new Promise(() => {}),
        usageSummary: ({ costGap }) => ({
          complete: false,
          cost: null,
          costGap: costGap ?? 'interrupted-force-exit',
          partialCost: { gpuSeconds: 0.75, renderedFrames: 2 },
          usageRecords: [{ job: 'j-2', step: 'job.render', status: 'final', gpuSeconds: 0.75, renderedFrames: 2 }],
        }),
      };
      installServerShutdown({ api: fakeApi, stopDeadlineMs: 10000, receiptFile: ${JSON.stringify(receiptDouble)} });
      setInterval(() => {}, 60_000);
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      let out = '';
      child.on('error', reject);
      child.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
    });
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    process.kill(child.pid, 'SIGINT');
    await new Promise((r) => setTimeout(r, 80));
    process.kill(child.pid, 'SIGINT');
    const res = await exited;
    assert.equal(res.signal, null);
    assert.equal(res.code, 130);
    const rc = JSON.parse(readFileSync(receiptDouble, 'utf8'));
    assert.equal(rc.final, true);
    assert.equal(rc.cost, undefined);
    assert.equal(rc.costGap, 'interrupted-force-exit');
    assert.deepEqual(rc.partialCost, { gpuSeconds: 0.75, renderedFrames: 2 });
  }
});
