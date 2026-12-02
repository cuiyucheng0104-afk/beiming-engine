export const BEIMING_TEST_SERIAL = '断言单调收尾截止时间上界、主线程预阻塞监督看门狗与真实受管进程树清理时序';

import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { tools as mediaTools } from '../comp/index.mjs';
import { loadQueue } from '../jobs/index.mjs';
import { issueAccountToken } from './auth.mjs';
import { startServer } from './server.mjs';
import { checkUsageTargetSafety, killManagedProcessTrees, writeUsageReceipt } from './shutdown.mjs';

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
    const kids = new Map();
    for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 }).split('\n')) {
      const p = line.trim().split(/\s+/).map(Number);
      if (p.length === 2 && p.every(Number.isFinite)) (kids.get(p[1]) ?? kids.set(p[1], []).get(p[1])).push(p[0]);
    }
    const found = new Set(), queue = [rootPid];
    while (queue.length) for (const c of kids.get(queue.shift()) ?? []) if (!found.has(c)) { found.add(c); queue.push(c); }
    return [...found];
  } catch { return []; }
}

const isPidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
async function waitPidsExit(pids, timeoutMs = 5000) {
  const until = performance.now() + timeoutMs;
  while (performance.now() < until) {
    if (pids.every((p) => !isPidAlive(p))) return true;
    await new Promise((r) => setTimeout(r, 40));
  }
  return pids.every((p) => !isPidAlive(p));
}

function isTcpPortOpen(wsUrl) {
  return new Promise((resolve) => {
    const u = new URL(wsUrl);
    const sock = net.connect(Number(u.port), u.hostname, () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
  });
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
        try { resolve({ status: res.statusCode, env: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function spawnServe({ dataDir, receiptFile, ipc = false, extraArgs = [], t }) {
  const env = { ...process.env };
  if (receiptFile) env.BEIMING_USAGE_RECEIPT = receiptFile;
  else delete env.BEIMING_USAGE_RECEIPT;
  const child = spawn(process.execPath, [CLI, 'serve', '--data-dir', dataDir, '--port', '0', ...extraArgs], {
    cwd: REPO,
    env,
    stdio: ['ignore', 'pipe', 'pipe', ...(ipc ? ['ipc'] : [])],
  });
  t?.after(() => { if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL'); } catch {} } });
  let stdout = '', stderr = '';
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

test('1) api cli serve 渲染中收到 SIGINT / SIGTERM / IPC stop：不被浏览器抢先退出、写完账本与独立回执、无残留浏览器进程', { skip: mediaSkip(), timeout: 180000 }, async (t) => {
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
    const srv = await spawnServe({ dataDir, receiptFile, ipc, t });
    const agent = new http.Agent({ keepAlive: true });
    t.after(() => agent.destroy());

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

    let live;
    const waitUntil = performance.now() + 60000;
    while (performance.now() < waitUntil) {
      live = (await httpJson(srv.url, 'GET', `/v1/jobs/${jobId}`, token, undefined, agent)).env.data;
      if (live.cost?.frames >= 1 || !['queued', 'running'].includes(live.status)) break;
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(live.status, 'running', `${mode}: 应在渲染途中发中断，实际状态 ${JSON.stringify(live)}`);
    assert.ok(live.cost.frames >= 1, `${mode}: 中断前至少应完成 1 帧：${JSON.stringify(live)}`);

    const descendants = listDescendantPids(srv.child.pid);
    if (POSIX) assert.ok(descendants.length > 1, `${mode}: 渲染期间应存在工作进程及浏览器后代进程`);

    const exited = new Promise((resolve) => srv.child.once('exit', (code, signal) => resolve({ code, signal })));
    if (mode === 'IPC') srv.child.send({ type: 'stop' });
    else process.kill(srv.child.pid, mode);

    const exitRes = await exited;
    assert.equal(exitRes.signal, null, `${mode}: 应自行收尾退出而非被信号终止，stderr=${srv.getStderr()}`);
    assert.equal(exitRes.code, expectedCode, `${mode}: 退出码应为 ${expectedCode}，stderr=${srv.getStderr()}`);

    const ledgerPath = join(dataDir, 'meta', `${film}.ledger.jsonl`);
    assert.equal(existsSync(ledgerPath), true, `${mode}: 账本文件必须存在`);
    const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(JSON.parse);
    const jobRow = rows.find((r) => r.step === 'job.render' && r.job === jobId);
    assert.ok(jobRow, `${mode}: 账本必须包含已取消的 job.render 行`);
    assert.equal(jobRow.status, 'canceled', JSON.stringify(jobRow));
    assert.ok(jobRow.frames >= live.cost.frames && jobRow.frames >= 1, JSON.stringify(jobRow));
    assert.ok(jobRow.gpuSeconds >= live.cost.gpuSeconds && jobRow.gpuSeconds > 0, JSON.stringify(jobRow));

    const outcome = JSON.parse(readFileSync(join(dataDir, 'films', film, 'deliver', jobId, 'outcome.json'), 'utf8'));
    assert.equal(outcome.frames, jobRow.frames);
    assert.equal(outcome.cost.gpuSeconds, jobRow.gpuSeconds);

    const q = loadQueue(join(dataDir, 'films', film));
    assert.equal(q.getJob(jobId).status, 'canceled');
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

    if (descendants.length > 0) {
      assert.equal(await waitPidsExit(descendants, 5000), true, `${mode}: 退出后不得残留后代进程 (${descendants.join(',')})`);
    }
  }
});

test('2) api cli serve 检测到浏览器子进程拉起瞬间收到 SIGINT 时干净退出且无孤儿进程', { skip: !POSIX ? '需要 POSIX 信号' : mediaSkip(), timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-launch-sig-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const receiptFile = join(dir, 'usage.receipt.json');
  const account = issueAccountToken(dataDir, { name: 'acct-launch' });
  const srv = await spawnServe({ dataDir, receiptFile, t });

  const baselinePids = new Set(listDescendantPids(srv.child.pid));
  const created = await httpJson(srv.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [640, 360], fps: '24/1', frames: 48 },
  });
  const { film, token } = created.env.data;
  const submitted = await httpJson(srv.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final' });
  assert.equal(submitted.status, 200);

  // 轮询直到观测到浏览器新子进程产生再发 SIGINT（消除固定延时竞态，确保 PID 集合非空）
  const tracked = new Set();
  const waitUntil = performance.now() + 15000;
  while (performance.now() < waitUntil) {
    for (const p of listDescendantPids(srv.child.pid)) if (!baselinePids.has(p)) tracked.add(p);
    if (tracked.size > 0) break;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(tracked.size > 0, '必须实际观测到新拉起的浏览器子进程后再发送中断信号');
  const poller = setInterval(() => {
    for (const p of listDescendantPids(srv.child.pid)) if (!baselinePids.has(p)) tracked.add(p);
  }, 15);
  t.after(() => clearInterval(poller));

  const exited = new Promise((resolve) => srv.child.once('exit', (code, signal) => resolve({ code, signal })));
  process.kill(srv.child.pid, 'SIGINT');
  const exitRes = await exited;
  clearInterval(poller);

  assert.equal(exitRes.signal, null, srv.getStderr());
  assert.equal(exitRes.code, 130, srv.getStderr());
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
  assert.equal(receipt.final, true, JSON.stringify(receipt));
  assert.ok(receipt.cost || receipt.costGap, JSON.stringify(receipt));
  assert.equal(await waitPidsExit([...tracked], 5000), true, `启动中中断后不得残留子进程 (${[...tracked].join(',')})`);
});

test('3) 真实浏览器 browser.close 卡死时 work/server 按单调时限强杀真实进程树、关 WS 端口、诚实标不完整进待补账', { skip: mediaSkip(), timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-hang-close-'));
  const realClosers = [];
  const realServers = [];
  const spawnedPids = [];
  const spawnedWs = [];
  const origLS = chromium.launchServer;
  const origConnect = chromium.connect;
  chromium.launchServer = async (...args) => {
    const s = await origLS.apply(chromium, args);
    realServers.push(s);
    if (s.process()?.pid) spawnedPids.push(s.process().pid);
    spawnedWs.push(s.wsEndpoint());
    return s;
  };
  chromium.connect = async (...args) => {
    const b = await origConnect.apply(chromium, args);
    realClosers.push(b.close.bind(b));
    b.close = () => new Promise(() => {});
    return b;
  };
  t.after(async () => {
    chromium.launchServer = origLS;
    chromium.connect = origConnect;
    await Promise.allSettled(realClosers.map((fn) => fn()));
    await Promise.allSettled(realServers.map((s) => s.kill?.()));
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

  assert.ok(spawnedPids.length > 0, '必须通过真实 launchServer 启动了浏览器进程');
  assert.equal(await waitPidsExit(spawnedPids, 3000), true, `清理超时后真实浏览器进程必须已被强杀 (${spawnedPids.join(',')})`);
  for (const ws of spawnedWs) assert.equal(await isTcpPortOpen(ws), false, `清理超时后 WS 端口必须已关闭 (${ws})`);

  const outcome = JSON.parse(readFileSync(join(dataDir, 'films', film, 'deliver', jobId, 'outcome.json'), 'utf8'));
  assert.equal(outcome.usageComplete, false, JSON.stringify(outcome));
  assert.equal(outcome.costGap, 'cleanup-timeout', JSON.stringify(outcome));
  assert.equal(outcome.frames, 2);
  assert.ok(outcome.cost.gpuSeconds > 0);

  const rows = readFileSync(join(dataDir, 'meta', `${film}.ledger.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  const jobRow = rows.find((r) => r.step === 'job.render' && r.job === jobId);
  assert.equal(jobRow.usageComplete, false);
  assert.equal(jobRow.costGap, 'cleanup-timeout');
  assert.ok(jobRow.gpuSeconds > 0);

  const q = loadQueue(join(dataDir, 'films', film));
  const summary = q.summarizeLedger();
  assert.equal(summary.complete, false, JSON.stringify(summary));
  assert.equal(summary.pendingSettlements, 1, JSON.stringify(summary));
  const endEvent = q.getJob(jobId).events.at(-1);
  assert.ok(endEvent.pendingSettlement);
  assert.equal(endEvent.pendingSettlement.received.renderedFrames, 2);
  assert.ok(endEvent.pendingSettlement.received.gpuSeconds > 0);
  q.close();

  const closeReport = await api.close();
  assert.equal(closeReport.usage.complete, false);
  assert.equal(closeReport.usage.cost, null);
  assert.equal(closeReport.usage.costGap, 'cleanup-timeout');
  assert.equal(closeReport.usage.partialCost.renderedFrames, 2);
  assert.ok(closeReport.usage.partialCost.gpuSeconds > 0);
});

test('4) 收尾单调时钟硬截止：异步挂死、主线程预先同步阻塞 450ms（80ms 截止由独立监督进程强杀）与 close 同步死锁预热看门狗', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-deadline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1) 异步收尾挂死：主线程单调截止定时器触发，写出 shutdown-timeout 不完整回执（保留 partialCost、不报 cost）并以 143 退出
  const receiptAsync = join(dir, 'async-timeout.receipt.json');
  const asyncScript = `
    import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
    const fakeApi = {
      close: () => new Promise(() => {}),
      usageSummary: ({ costGap }) => ({
        complete: false, cost: null, costGap: costGap ?? 'shutdown-timeout',
        partialCost: { gpuSeconds: 1.25, renderedFrames: 3 },
        usageRecords: [{ job: 'j-1', step: 'job.render', status: 'final', gpuSeconds: 1.25, renderedFrames: 3 }],
      }),
    };
    installServerShutdown({ api: fakeApi, stopDeadlineMs: 250, receiptFile: ${JSON.stringify(receiptAsync)} });
    setInterval(() => {}, 60_000);
    process.stdout.write('READY\\n');
    await new Promise(() => {});
  `;
  const c1 = spawn(process.execPath, ['--input-type=module', '-e', asyncScript], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => { if (c1.exitCode === null) { try { c1.kill('SIGKILL'); } catch {} } });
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
  assert.ok(elapsed1 >= 210, `不应早于截止点：${elapsed1.toFixed(1)}ms`);
  assert.ok(elapsed1 < 2000, `异步挂死应在合理上界内强制退出：${elapsed1.toFixed(1)}ms`);
  const rc1 = JSON.parse(readFileSync(receiptAsync, 'utf8'));
  assert.equal(rc1.final, true);
  assert.equal(rc1.cost, undefined);
  assert.equal(rc1.costGap, 'shutdown-timeout');
  assert.deepEqual(rc1.partialCost, { gpuSeconds: 1.25, renderedFrames: 3 });

  // 2) 主线程在收到 stop 前已同步阻塞 450ms，配置 80ms 截止：独立监督进程在主线程之外按时硬截止（远小于 450ms！）并清理整棵后代进程树
  const receiptPreBlock = join(dir, 'preblock.receipt.json');
  const preBlockChildPidFile = join(dir, 'preblock-sleeper.pid');
  const workerScriptPath = join(dir, 'preblock-worker.mjs');
  writeFileSync(workerScriptPath, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    sleeper.unref();
    writeFileSync(${JSON.stringify(preBlockChildPidFile)}, String(sleeper.pid));
    installServerShutdown({ api: { close: () => new Promise(() => {}), usageSummary: () => ({ complete: false, cost: null, costGap: 'shutdown-timeout' }) }, stopDeadlineMs: 80, receiptFile: ${JSON.stringify(receiptPreBlock)} });
    process.send?.({ type: 'usage', summary: { complete: true, cost: { gpuSeconds: 0.5, renderedFrames: 1 }, usageRecords: [{ job: 'j-pre', step: 'job.render', status: 'final', gpuSeconds: 0.5, renderedFrames: 1 }] } });
    setInterval(() => {}, 60_000);
    process.stdout.write('BLOCKING_NOW\\n');
    // 立即进入 700ms 主线程同步阻塞，模拟 FFmpeg 同步调用等场景
    const until = performance.now() + 700;
    while (performance.now() < until) {}
    await new Promise(() => {});
  `);
  const supervisorScript = `
    import { superviseServerProcess } from ${JSON.stringify(SHUTDOWN_URL)};
    await superviseServerProcess({ args: [${JSON.stringify(workerScriptPath)}], stopDeadlineMs: 80, receiptFile: ${JSON.stringify(receiptPreBlock)} });
  `;
  const sup = spawn(process.execPath, ['--input-type=module', '-e', supervisorScript], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => { if (sup.exitCode === null) { try { sup.kill('SIGKILL'); } catch {} } });
  await new Promise((resolve, reject) => {
    let out = '', err = '';
    sup.stderr.on('data', (d) => { err += d; });
    sup.on('error', reject);
    sup.once('exit', (c, s) => reject(new Error(`supervisor 提前退出 code=${c} sig=${s} err=${err}`)));
    sup.stdout.on('data', (d) => { out += d; if (out.includes('BLOCKING_NOW')) resolve(); });
  });
  const preSleeperPid = Number(readFileSync(preBlockChildPidFile, 'utf8').trim());
  t.after(() => { try { process.kill(preSleeperPid, 'SIGKILL'); } catch {} });
  assert.equal(isPidAlive(preSleeperPid), true);

  const tPre = performance.now();
  const supDone = new Promise((resolve) => sup.once('exit', (code, signal) => resolve({ code, signal })));
  sup.send({ type: 'stop' });
  const rPre = await supDone;
  const elapsedPre = performance.now() - tPre;
  assert.equal(rPre.signal, null);
  assert.equal(rPre.code, 143);
  assert.ok(elapsedPre >= 60, `不应早于 80ms 截止点：${elapsedPre.toFixed(1)}ms`);
  assert.ok(elapsedPre < 450, `主线程预阻塞 700ms 时，80ms 监督硬截止必须在阻塞结束前退出，实测 ${elapsedPre.toFixed(1)}ms`);
  assert.equal(await waitPidsExit([preSleeperPid], 3000), true, `监督强杀后子进程必须退出 (${preSleeperPid})`);
  const rcPre = JSON.parse(readFileSync(receiptPreBlock, 'utf8'));
  assert.equal(rcPre.final, false, `主线程预阻塞被监督强杀不得标定稿：${JSON.stringify(rcPre)}`);
  assert.equal(rcPre.cost, undefined);
  assert.equal(rcPre.costGap, 'shutdown-timeout');
  assert.deepEqual(rcPre.partialCost, { gpuSeconds: 0.5, renderedFrames: 1 });

  // 3) close() 内同步死锁：预热 SharedArrayBuffer Worker 看门狗强杀子进程树与宿主进程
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
        close() { for (;;) {} },
        usageSummary: () => ({ complete: false, cost: null, costGap: 'shutdown-timeout', partialCost: null, usageRecords: [] }),
      };
      installServerShutdown({ api: fakeApi, stopDeadlineMs: 200, receiptFile: ${JSON.stringify(receiptSync)} });
      setInterval(() => {}, 60_000);
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const c2 = spawn(process.execPath, ['--input-type=module', '-e', syncScript], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    t.after(() => { if (c2.exitCode === null) { try { c2.kill('SIGKILL'); } catch {} } });
    await new Promise((resolve, reject) => {
      let out = '';
      c2.on('error', reject);
      c2.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
    });
    const sleeperPid = Number(readFileSync(childPidFile, 'utf8').trim());
    t.after(() => { try { process.kill(-sleeperPid, 'SIGKILL'); } catch {} });
    assert.equal(isPidAlive(sleeperPid), true);

    const t2 = performance.now();
    const c2Done = new Promise((resolve) => c2.once('exit', (code, signal) => resolve({ code, signal })));
    c2.send({ type: 'stop' });
    const r2 = await c2Done;
    const elapsed2 = performance.now() - t2;
    assert.ok(r2.signal === 'SIGKILL' || r2.code === 143, JSON.stringify(r2));
    assert.ok(elapsed2 < 2500, `预热看门狗应在合理上界内强杀死锁进程：${elapsed2.toFixed(1)}ms`);
    assert.equal(await waitPidsExit([sleeperPid], 3000), true, `看门狗强杀时必须先清理子进程树 (${sleeperPid})`);
    const rc2 = JSON.parse(readFileSync(receiptSync, 'utf8'));
    assert.equal(rc2.final, false);
    assert.equal(rc2.cost, undefined);
  }
});

test('5) 跨平台受管进程树清理：Windows 主线程强退执行 taskkill /T /F；POSIX 绝不误杀同进程组旁观进程', async (t) => {
  // 1) Windows 分支：合并 managedPids + Get-CimInstance 直接子进程，逐根执行 taskkill /T /F，绝不误杀 parentPid
  const taskkillCalls = [];
  const winCount = killManagedProcessTrees({
    platform: 'win32',
    parentPid: 1000,
    managedPids: [2001],
    execFileSyncImpl: () => '2002\r\n2003\r\n1000\r\n',
    spawnSyncImpl: (bin, args) => { taskkillCalls.push([bin, ...args]); return { status: 0 }; },
  });
  assert.equal(winCount, 3);
  assert.deepEqual(
    taskkillCalls.sort((a, b) => a[2].localeCompare(b[2])),
    [
      ['taskkill', '/PID', '2001', '/T', '/F'],
      ['taskkill', '/PID', '2002', '/T', '/F'],
      ['taskkill', '/PID', '2003', '/T', '/F'],
    ],
  );

  // 2) POSIX 旁观进程保护（模拟表）：子进程 200 落入外部旁观进程 7777 的进程组时，只杀后代 200 与 201，绝不杀 -7777 或 7777；后代自建组 300 及其孤儿孙进程 301 则全杀
  const killedTargets = [];
  const fakePs = [
    '   1    0    1',
    '  50    1   50',
    ' 100   50  100', // parentPid
    ' 200  100 7777', // 子进程加入外部旁观组 7777
    ' 201  200 7777', // 孙进程
    '7777    1 7777', // 旁观进程（组长）
    '7778 7777 7777', // 旁观进程的子进程
    ' 300  100  300', // 后代自建独立进程组（detached）
    ' 301    1  300', // 300 的孤儿孙进程（仍属自建组 300）
  ].join('\n');
  killManagedProcessTrees({
    platform: 'darwin',
    parentPid: 100,
    managedPids: [],
    execFileSyncImpl: () => fakePs,
    killImpl: (target, sig) => { killedTargets.push([target, sig]); },
  });
  const killedIds = new Set(killedTargets.map(([id]) => id));
  assert.equal(killedIds.has(200), true);
  assert.equal(killedIds.has(201), true);
  assert.equal(killedIds.has(-300), true);
  assert.equal(killedIds.has(300), true);
  assert.equal(killedIds.has(301), true);
  assert.equal(killedIds.has(-7777), false, '绝不得按外部进程组误杀旁观组 -7777');
  assert.equal(killedIds.has(7777), false, '绝不得误杀旁观进程 7777');
  assert.equal(killedIds.has(7778), false, '绝不得误杀旁观进程的子进程 7778');

  // 3) POSIX 真实旁观进程存活验证：真实子进程清理只杀受管目标，不伤同会话旁观子进程
  if (POSIX) {
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    t.after(() => {
      try { bystander.kill('SIGKILL'); } catch {}
      try { process.kill(-victim.pid, 'SIGKILL'); } catch {}
    });
    assert.equal(isPidAlive(bystander.pid), true);
    assert.equal(isPidAlive(victim.pid), true);
    killManagedProcessTrees({ parentPid: process.pid, managedPids: [victim.pid], includeChildrenOfParent: false });
    assert.equal(await waitPidsExit([victim.pid], 3000), true, '受管子进程必须被强杀');
    assert.equal(isPidAlive(bystander.pid), true, '同进程旁观进程必须保持存活');
  }
});

test('6) 关停期间同步关闭新作业准入：已接收请求头、关停等待期才送达请求体的 POST /render 被拒且不入队', { skip: mediaSkip(), timeout: 90000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-admission-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const account = issueAccountToken(dataDir, { name: 'acct-adm' });
  const api = await startServer({ dataDir, port: 0, stopTimeoutMs: 10000 });
  t.after(() => api.close().catch(() => {}));

  const created = await httpJson(api.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [640, 360], fps: '24/1', frames: 48 },
  });
  const { film, token } = created.env.data;
  const sub1 = await httpJson(api.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final' });
  assert.equal(sub1.status, 200);
  const job1 = sub1.env.data.job;

  // 等作业 1 真正跑起来，让 api.close() 进入取消等待期
  const until = performance.now() + 30000;
  while (performance.now() < until) {
    const v = (await httpJson(api.url, 'GET', `/v1/jobs/${job1}`, token)).env.data;
    if (v.status === 'running' && v.cost?.frames >= 1) break;
    await new Promise((r) => setTimeout(r, 30));
  }

  // 在 api.close() 前先把 POST /render 请求头发出，故意留着请求体不发
  const u = new URL(`/v1/films/${film}/render`, api.url);
  const bodyBuf = Buffer.from(JSON.stringify({ tier: 'draft' }));
  const lateResp = new Promise((resolve) => {
    const req = http.request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname,
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'content-length': bodyBuf.length,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve({ status: res.statusCode, env: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch { resolve({ status: res.statusCode, env: null }); }
      });
    });
    req.on('error', (err) => resolve({ status: 0, err: err.code ?? err.message }));
    req.flushHeaders();
    // 等服务端收完请求头进入 readBody 后再发起关停，再把请求体送完
    setTimeout(() => {
      const closing = api.close();
      setTimeout(() => { req.end(bodyBuf); }, 15);
      closing.catch(() => {});
    }, 30);
  });

  const late = await lateResp;
  await api.close();
  assert.notEqual(late.status, 200, `关停期偷渡请求绝不得返回 200：${JSON.stringify(late)}`);
  if (late.status > 0) {
    assert.equal(late.status, 503, JSON.stringify(late));
    assert.equal(late.env?.ok, false);
    assert.equal(late.env?.error?.code, 'busy.rev-conflict');
  }
  const q = loadQueue(join(dataDir, 'films', film));
  assert.deepEqual(q.listJobs().map((j) => j.id), [job1], '关停期间不得有任何新作业入队');
  q.close();
});

test('7) 并发审片共享补渲第 1 帧成功第 2 帧抛错时，片级账本绝不重复计费（严格只记 1 帧）', { skip: mediaSkip(), timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-review-dup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const account = issueAccountToken(dataDir, { name: 'acct-rev' });
  const fakeReviewer = {
    review: async () => ({ model: 'fake', grade: '好', opinions: [], suggestedPredicates: [] }),
  };
  const api = await startServer({ dataDir, port: 0, reviewer: fakeReviewer });
  t.after(() => api.close().catch(() => {}));

  // 创建单镜头片再扩展成双镜头（让 reviewKeyframeNumbers 选出 2 个关键帧），先草稿渲染当前 rev
  const created = await httpJson(api.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [160, 90], fps: '24/1', frames: 12 },
  });
  const { film, token } = created.env.data;
  const cur = (await httpJson(api.url, 'GET', `/v1/films/${film}/film`, token)).env.data;
  const s0 = cur.film.shots[0];
  const putRes = await httpJson(api.url, 'PUT', `/v1/films/${film}/film`, token, {
    ...cur.film,
    format: 'film/3.0',
    rev: cur.rev,
    shots: [
      { ...s0, id: 's01', in: 0, out: 6 },
      { ...s0, id: 's02', in: 6, out: 12 },
    ],
  });
  assert.equal(putRes.status, 200, JSON.stringify(putRes.env));

  const draft = await httpJson(api.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'draft', wait: 30 });
  assert.equal(draft.status, 200);
  let draftView = draft.env.data;
  while (['queued', 'running'].includes(draftView.status)) {
    draftView = (await httpJson(api.url, 'GET', `/v1/jobs/${draftView.job}?wait=30`, token)).env.data;
  }
  assert.equal(draftView.status, 'succeeded', JSON.stringify(draftView));

  // 拦截审片补渲期的页面渲染：第 1 帧正常出帧，第 2 帧耗时后抛错
  const origConnect = chromium.connect;
  let reviewRenderCalls = 0;
  chromium.connect = async (...args) => {
    const b = await origConnect.apply(chromium, args);
    const origNewPage = b.newPage.bind(b);
    b.newPage = async (...pArgs) => {
      const p = await origNewPage(...pArgs);
      const origEval = p.evaluate.bind(p);
      p.evaluate = async (fn, arg) => {
        if (Array.isArray(arg) && arg.length === 4 && Array.isArray(arg[2])) {
          reviewRenderCalls += 1;
          if (reviewRenderCalls === 1) {
            await new Promise((r) => setTimeout(r, 120));
            return origEval(fn, arg);
          }
          await new Promise((r) => setTimeout(r, 80));
          throw new Error('simulated second keyframe GPU failure');
        }
        return origEval(fn, arg);
      };
      return p;
    };
    return b;
  };
  t.after(() => { chromium.connect = origConnect; });

  const [rA, rB] = await Promise.all([
    httpJson(api.url, 'POST', `/v1/films/${film}/review`, token, {}),
    httpJson(api.url, 'POST', `/v1/films/${film}/review`, token, {}),
  ]);
  assert.notEqual(rA.status, 200);
  assert.notEqual(rB.status, 200);

  const ledgerRows = readFileSync(join(dataDir, 'meta', `${film}.ledger.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  const reviewRows = ledgerRows.filter((r) => r.step === 'review');
  const totalReviewFrames = reviewRows.reduce((n, r) => n + (r.frames ?? 0), 0);
  assert.equal(totalReviewFrames, 1, `并发共享补渲失败只允许计费 1 帧，实际账本：${JSON.stringify(reviewRows)}`);
  assert.equal(reviewRows.filter((r) => (r.frames ?? 0) > 0).length, 1, `只有发起方允许落非零帧数账目：${JSON.stringify(reviewRows)}`);
  assert.equal(reviewRows.some((r) => r.usageComplete === false), true, `失败帧必须标 usageComplete: false：${JSON.stringify(reviewRows)}`);
});

test('8) 帧源中途抛错（非信号中止）不丢已耗显卡秒、保留已完成帧数且标不完整进待补账', { skip: mediaSkip(), timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-src-err-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const account = issueAccountToken(dataDir, { name: 'acct-srcerr' });
  const api = await startServer({ dataDir, port: 0 });
  t.after(() => api.close().catch(() => {}));

  const created = await httpJson(api.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [160, 90], fps: '24/1', frames: 2 },
  });
  const { film, token } = created.env.data;

  // 第 0 帧正常出帧，第 1 帧消耗 >= 150ms 后抛出渲染异常（无中断信号，浏览器随后正常关闭）
  const origConnect = chromium.connect;
  let calls = 0;
  chromium.connect = async (...args) => {
    const b = await origConnect.apply(chromium, args);
    const origNewPage = b.newPage.bind(b);
    b.newPage = async (...pArgs) => {
      const p = await origNewPage(...pArgs);
      const origEval = p.evaluate.bind(p);
      p.evaluate = async (fn, arg) => {
        if (Array.isArray(arg) && arg.length === 4 && Array.isArray(arg[2])) {
          calls += 1;
          if (calls === 2) {
            await new Promise((r) => setTimeout(r, 180));
            throw new Error('simulated WebGL GPU crash mid-frame');
          }
        }
        return origEval(fn, arg);
      };
      return p;
    };
    return b;
  };
  t.after(() => { chromium.connect = origConnect; });

  const sub = await httpJson(api.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final', wait: 30 });
  let view = sub.env.data;
  while (['queued', 'running'].includes(view.status)) {
    view = (await httpJson(api.url, 'GET', `/v1/jobs/${view.job}?wait=30`, token)).env.data;
  }
  assert.equal(view.status, 'failed');

  const outcome = JSON.parse(readFileSync(join(dataDir, 'films', film, 'deliver', view.job, 'outcome.json'), 'utf8'));
  assert.equal(outcome.frames, 1, '已完成帧数必须保留');
  assert.ok(outcome.cost.gpuSeconds >= 0.15, `必须包含失败帧已耗显卡秒：${JSON.stringify(outcome.cost)}`);
  assert.equal(outcome.usageComplete, false, JSON.stringify(outcome));
  assert.equal(outcome.costGap, 'source-error-inflight', JSON.stringify(outcome));

  const q = loadQueue(join(dataDir, 'films', film));
  const summary = q.summarizeLedger();
  assert.equal(summary.complete, false, `中途帧源出错绝不可结为完整账：${JSON.stringify(summary)}`);
  assert.equal(summary.pendingSettlements, 1);
  const endEv = q.getJob(view.job).events.at(-1);
  assert.equal(endEv.pendingSettlement.received.renderedFrames, 1);
  assert.ok(endEv.pendingSettlement.received.gpuSeconds >= 0.15);
  q.close();

  const closeRes = await api.close();
  assert.equal(closeRes.usage.complete, false);
  assert.equal(closeRes.usage.cost, null);
  assert.equal(closeRes.usage.costGap, 'source-error-inflight');
  assert.equal(closeRes.usage.partialCost.renderedFrames, 1);
  assert.ok(closeRes.usage.partialCost.gpuSeconds >= 0.15);
});

test('9) 片级账本落盘失败时不丢失待补账与已测用量，关停汇总严格保持不完整', { skip: mediaSkip(), timeout: 120000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-persist-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dataDir = join(dir, 'data');
  const account = issueAccountToken(dataDir, { name: 'acct-persist' });
  const api = await startServer({ dataDir, port: 0 });
  t.after(() => api.close().catch(() => {}));

  const created = await httpJson(api.url, 'POST', '/v1/films', account, {
    template: 'title',
    output: { size: [160, 90], fps: '24/1', frames: 2 },
  });
  const { film, token } = created.env.data;

  // 在第 2 帧完成前把片级账本路径替换成同名目录，使 store.ledger() 必抛 EISDIR（跨平台含 root 均生效）
  const ledgerPath = join(dataDir, 'meta', `${film}.ledger.jsonl`);
  const origConnect = chromium.connect;
  let calls = 0;
  chromium.connect = async (...args) => {
    const b = await origConnect.apply(chromium, args);
    const origNewPage = b.newPage.bind(b);
    b.newPage = async (...pArgs) => {
      const p = await origNewPage(...pArgs);
      const origEval = p.evaluate.bind(p);
      p.evaluate = async (fn, arg) => {
        const res = await origEval(fn, arg);
        if (Array.isArray(arg) && arg.length === 4 && Array.isArray(arg[2])) {
          calls += 1;
          if (calls === 2) {
            rmSync(ledgerPath, { recursive: true, force: true });
            mkdirSync(ledgerPath, { recursive: true });
          }
        }
        return res;
      };
      return p;
    };
    return b;
  };
  t.after(() => { chromium.connect = origConnect; });

  const sub = await httpJson(api.url, 'POST', `/v1/films/${film}/render`, token, { tier: 'final', wait: 30 });
  let view = sub.env.data;
  while (['queued', 'running'].includes(view.status)) {
    view = (await httpJson(api.url, 'GET', `/v1/jobs/${view.job}?wait=30`, token)).env.data;
  }

  const q = loadQueue(join(dataDir, 'films', film));
  const summary = q.summarizeLedger();
  assert.equal(summary.complete, false, `落盘失败绝不可判完整：${JSON.stringify(summary)}`);
  assert.equal(summary.pendingSettlements, 1, JSON.stringify(summary));
  const endEv = q.getJob(view.job).events.at(-1);
  assert.ok(endEv.pendingSettlement, JSON.stringify(endEv));
  assert.equal(endEv.pendingSettlement.received.renderedFrames, 2);
  assert.ok(endEv.pendingSettlement.received.gpuSeconds > 0);
  q.close();

  const closeRes = await api.close();
  assert.equal(closeRes.usage.complete, false, `落盘失败后关停汇总绝不可少算报完整：${JSON.stringify(closeRes.usage)}`);
  assert.equal(closeRes.usage.cost, null);
  assert.equal(closeRes.usage.costGap, 'ledger-write-failed');
  assert.equal(closeRes.usage.partialCost.renderedFrames, 2);
  assert.ok(closeRes.usage.partialCost.gpuSeconds > 0);
});

test('10) 回执路径守卫异常隔离（/dev/null/usage.json）、拒绝末级与悬空符号链接、父目录链接处理、二次信号强退与非法 --stop-timeout', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-api-receipt-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // 1) 非法 --stop-timeout 退出 2
  const badTimeout = spawnSync(process.execPath, [CLI, 'serve', '--data-dir', join(dir, 'bad'), '--port', '0', '--stop-timeout', 'abc'], {
    cwd: REPO, encoding: 'utf8', timeout: 15000,
  });
  assert.equal(badTimeout.status, 2, badTimeout.stderr);

  // 2) 源码与未核验 JSON 均拒绝覆盖
  const codeFile = join(dir, 'index.mjs');
  writeFileSync(codeFile, 'export const keep = 1;\n');
  assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0, renderedFrames: 0 } }, { file: codeFile }), false);
  assert.equal(readFileSync(codeFile, 'utf8'), 'export const keep = 1;\n');

  const foreignJson = join(dir, 'foreign.json');
  writeFileSync(foreignJson, '{"hello":"world"}\n');
  assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0, renderedFrames: 0 } }, { file: foreignJson }), false);
  assert.equal(readFileSync(foreignJson, 'utf8'), '{"hello":"world"}\n');

  if (POSIX) {
    // 3) /dev/null/usage.json（ENOTDIR）：绝不抛异常，且不阻断信号处理器安装与强退清理子进程
    assert.equal(checkUsageTargetSafety('/dev/null/usage.json').ok, false);
    assert.equal(writeUsageReceipt({ final: false }, { file: '/dev/null/usage.json' }), false);

    const pidFile = join(dir, 'enotdir-kid.pid');
    const enotdirScript = `
      import { spawn } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
      const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
      kid.unref();
      writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid));
      installServerShutdown({ api: { close: () => new Promise(() => {}), usageSummary: () => ({ complete: false }) }, stopDeadlineMs: 10000, receiptFile: '/dev/null/usage.json' });
      setInterval(() => {}, 60_000);
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const cDev = spawn(process.execPath, ['--input-type=module', '-e', enotdirScript], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (cDev.exitCode === null) { try { cDev.kill('SIGKILL'); } catch {} } });
    await new Promise((resolve, reject) => {
      let out = '', err = '';
      cDev.stderr.on('data', (d) => { err += d; });
      cDev.on('error', reject);
      cDev.once('exit', (c, s) => reject(new Error(`提前退出 code=${c} sig=${s} err=${err}`)));
      cDev.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
    });
    const kidPid = Number(readFileSync(pidFile, 'utf8').trim());
    t.after(() => { try { process.kill(-kidPid, 'SIGKILL'); } catch {} });
    const exitedDev = new Promise((resolve) => cDev.once('exit', (code, signal) => resolve({ code, signal })));
    process.kill(cDev.pid, 'SIGINT');
    await new Promise((r) => setTimeout(r, 60));
    process.kill(cDev.pid, 'SIGINT');
    const resDev = await exitedDev;
    assert.equal(resDev.signal, null);
    assert.equal(resDev.code, 130);
    assert.equal(await waitPidsExit([kidPid], 3000), true, '回执路径 ENOTDIR 时强退仍必须清掉子进程树');

    // 4) 普通末级符号链接与悬空末级符号链接均拒绝写入/替换
    const realTarget = join(dir, 'verified.json');
    assert.equal(writeUsageReceipt({ final: false }, { file: realTarget }), true);
    const normalLink = join(dir, 'normal-link.json');
    symlinkSync(realTarget, normalLink);
    assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 1, renderedFrames: 1 } }, { file: normalLink }), false);
    assert.equal(lstatSync(normalLink).isSymbolicLink(), true, '普通末级符号链接不得被替换');
    assert.equal(JSON.parse(readFileSync(realTarget, 'utf8')).final, false, '符号链接目标不得被改写');

    const danglingLink = join(dir, 'dangling-link.json');
    symlinkSync(join(dir, 'not-exist-target.json'), danglingLink);
    assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 1, renderedFrames: 1 } }, { file: danglingLink }), false);
    assert.equal(lstatSync(danglingLink).isSymbolicLink(), true, '悬空末级符号链接不得被覆盖或替换');

    // 5) 父目录符号链接：指向真实目录可写新回执、仍拒未核验文件；悬空父目录链接拒绝写入
    const realSubDir = join(dir, 'real-sub');
    mkdirSync(realSubDir);
    const parentLink = join(dir, 'parent-link');
    symlinkSync(realSubDir, parentLink);
    assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0.2, renderedFrames: 1 } }, { file: join(parentLink, 'ok.receipt.json') }), true);
    assert.equal(existsSync(join(realSubDir, 'ok.receipt.json')), true);
    writeFileSync(join(realSubDir, 'unverified.json'), '{"a":1}\n');
    assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0.2, renderedFrames: 1 } }, { file: join(parentLink, 'unverified.json') }), false);

    const deadParentLink = join(dir, 'dead-parent-link');
    symlinkSync(join(dir, 'missing-dir'), deadParentLink);
    assert.equal(writeUsageReceipt({ final: true, cost: { gpuSeconds: 0.2, renderedFrames: 1 } }, { file: join(deadParentLink, 'x.receipt.json') }), false);

    // 6) 二次 SIGINT 立即强退并写入 interrupted-force-exit 缺口回执（保留 partialCost）
    const receiptDouble = join(dir, 'double-sig.receipt.json');
    const doubleScript = `
      import { installServerShutdown } from ${JSON.stringify(SHUTDOWN_URL)};
      const fakeApi = {
        close: () => new Promise(() => {}),
        usageSummary: ({ costGap }) => ({
          complete: false, cost: null, costGap: costGap ?? 'interrupted-force-exit',
          partialCost: { gpuSeconds: 0.75, renderedFrames: 2 },
          usageRecords: [{ job: 'j-2', step: 'job.render', status: 'final', gpuSeconds: 0.75, renderedFrames: 2 }],
        }),
      };
      installServerShutdown({ api: fakeApi, stopDeadlineMs: 10000, receiptFile: ${JSON.stringify(receiptDouble)} });
      setInterval(() => {}, 60_000);
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const cDbl = spawn(process.execPath, ['--input-type=module', '-e', doubleScript], { stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => { if (cDbl.exitCode === null) { try { cDbl.kill('SIGKILL'); } catch {} } });
    await new Promise((resolve, reject) => {
      let out = '';
      cDbl.on('error', reject);
      cDbl.stdout.on('data', (d) => { out += d; if (out.includes('READY')) resolve(); });
    });
    const exitedDbl = new Promise((resolve) => cDbl.once('exit', (code, signal) => resolve({ code, signal })));
    process.kill(cDbl.pid, 'SIGINT');
    await new Promise((r) => setTimeout(r, 80));
    process.kill(cDbl.pid, 'SIGINT');
    const resDbl = await exitedDbl;
    assert.equal(resDbl.signal, null);
    assert.equal(resDbl.code, 130);
    const rcDbl = JSON.parse(readFileSync(receiptDouble, 'utf8'));
    assert.equal(rcDbl.final, true);
    assert.equal(rcDbl.cost, undefined);
    assert.equal(rcDbl.costGap, 'interrupted-force-exit');
    assert.deepEqual(rcDbl.partialCost, { gpuSeconds: 0.75, renderedFrames: 2 });
  }
});
