import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { RenderError } from './errors.mjs';
import { launchBrowser } from './gpu.mjs';
import { startSource } from './host.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_URL = pathToFileURL(join(HERE, 'host.mjs')).href;
const POSIX = process.platform !== 'win32';

function browserSkip() {
  const probe = "import { launchBrowser } from './beiming/host/page/gpu.mjs'; const b = await launchBrowser(); await b.close();";
  return spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: join(HERE, '../../..'), stdio: 'ignore', timeout: 30000 }).status !== 0 && '无头浏览器不可执行';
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
    await new Promise((r) => setTimeout(r, 50));
  }
  return pids.every((p) => !isPidAlive(p));
}

function spawnUntil(script, token) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stderr.on('data', (c) => { stderr += c; });
  const ready = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.once('exit', (code, signal) => reject(new Error(`子进程在 ${token} 前退出: code=${code} signal=${signal} stderr=${stderr}`)));
    child.stdout.on('data', (c) => { stdout += c; if (stdout.includes(token)) resolve(); });
  });
  return { child, ready, getStderr: () => stderr };
}

test('startSource 启动浏览器时显式关闭 Playwright 信号接管并保留静音与无头选项', async (t) => {
  const origLaunch = chromium.launch;
  const captured = [];
  chromium.launch = async (opts) => { captured.push(opts); return { async close() {} }; };
  t.after(() => { chromium.launch = origLaunch; });

  const source = await startSource();
  await source.stop();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].headless, true);
  assert.equal(captured[0].handleSIGINT, false, '必须关闭 Playwright SIGINT 接管');
  assert.equal(captured[0].handleSIGTERM, false, '必须关闭 Playwright SIGTERM 接管');
  assert.equal(captured[0].handleSIGHUP, false, '必须关闭 Playwright SIGHUP 接管');
  assert.ok(Array.isArray(captured[0].args) && captured[0].args.includes('--mute-audio'), '必须保留 --mute-audio');

  captured.length = 0;
  const b = await launchBrowser({ extraArgs: ['--mute-audio'] });
  await b.close();
  assert.equal(captured.length, 1);
  assert.equal(captured[0].handleSIGINT, false);
  assert.equal(captured[0].handleSIGTERM, false);
  assert.equal(captured[0].handleSIGHUP, false);
  assert.ok(captured[0].args.includes('--mute-audio'));
});

test('真实子进程运行 startSource 收到 SIGINT 与 SIGTERM 时不被 Playwright 抢先退出，完整执行收尾回调且无孤儿浏览器进程', { skip: !POSIX ? '需要 POSIX 信号' : browserSkip(), timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'beiming-host-sig-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  for (const [sig, expectedCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    const markerFile = join(dir, `marker-${sig}.json`);
    const script = `
      import { writeFileSync } from 'node:fs';
      import { startSource } from ${JSON.stringify(HOST_URL)};
      const source = await startSource();
      let stopping = false;
      const handle = async (signal) => {
        if (stopping) return;
        stopping = true;
        await source.stop();
        await new Promise((r) => setTimeout(r, 350));
        writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ signal, cleaned: true }) + '\\n');
        process.exit(signal === 'SIGINT' ? 130 : 143);
      };
      process.on('SIGINT', () => { void handle('SIGINT'); });
      process.on('SIGTERM', () => { void handle('SIGTERM'); });
      process.stdout.write('READY\\n');
      await new Promise(() => {});
    `;
    const { child, ready, getStderr } = spawnUntil(script, 'READY');
    await ready;
    const browserPids = listDescendantPids(child.pid);
    assert.ok(browserPids.length > 0, `${sig}: 应观察到已启动的浏览器子进程`);
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    process.kill(child.pid, sig);
    const res = await exited;
    assert.equal(res.signal, null, `${sig}: 应自行收尾退出而非被信号直接杀掉: stderr=${getStderr()}`);
    assert.equal(res.code, expectedCode, `${sig}: 退出码应为 ${expectedCode}: stderr=${getStderr()}`);
    assert.deepEqual(JSON.parse(await readFile(markerFile, 'utf8')), { signal: sig, cleaned: true });
    assert.equal(await waitPidsExit(browserPids, 5000), true, `${sig}: 退出后不得残留浏览器子进程 (${browserPids.join(',')})`);
  }
});

test('真实子进程在 startSource 启动浏览器途中收到 SIGINT 时可靠中止清理且无孤儿进程', { skip: !POSIX ? '需要 POSIX 信号' : browserSkip(), timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'beiming-host-launch-sig-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const markerFile = join(dir, 'launch-abort.json');
  const script = `
    import { writeFileSync } from 'node:fs';
    import { startSource } from ${JSON.stringify(HOST_URL)};
    const ac = new AbortController();
    let handled = false;
    process.on('SIGINT', () => { if (!handled) { handled = true; ac.abort(Object.assign(new Error('received SIGINT'), { code: 'signal.sigint' })); } });
    process.stdout.write('LAUNCHING\\n');
    try {
      const src = await startSource({ signal: ac.signal });
      await src.stop();
      writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ phase: 'started-then-stopped', aborted: ac.signal.aborted }) + '\\n');
    } catch (e) {
      await new Promise((r) => setTimeout(r, 150));
      writeFileSync(${JSON.stringify(markerFile)}, JSON.stringify({ phase: 'aborted-in-launch', code: e?.code ?? null, aborted: ac.signal.aborted }) + '\\n');
    }
    process.exit(130);
  `;
  const { child, ready, getStderr } = spawnUntil(script, 'LAUNCHING');
  await ready;
  await new Promise((r) => setTimeout(r, 40));
  const trackedPids = new Set(listDescendantPids(child.pid));
  process.kill(child.pid, 'SIGINT');
  const poller = setInterval(() => { for (const p of listDescendantPids(child.pid)) trackedPids.add(p); }, 20);
  const res = await new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  clearInterval(poller);
  assert.equal(res.signal, null, `stderr=${getStderr()}`);
  assert.equal(res.code, 130, `stderr=${getStderr()}`);
  const marker = JSON.parse(await readFile(markerFile, 'utf8'));
  assert.equal(marker.aborted, true, JSON.stringify(marker));
  assert.ok(['aborted-in-launch', 'started-then-stopped'].includes(marker.phase), JSON.stringify(marker));
  if (trackedPids.size > 0) {
    assert.equal(await waitPidsExit([...trackedPids], 5000), true, `启动中中断后不得残留浏览器子进程 (${[...trackedPids].join(',')})`);
  }
});

test('browser.close 卡住时 startSource.stop 按单调时钟上限超时退出、仍关闭带长连接的静态服务并标 cleanupIncomplete', { timeout: 15000 }, async (t) => {
  const origLaunch = chromium.launch, origListen = http.Server.prototype.listen;
  let capturedServer = null, killed = false;
  http.Server.prototype.listen = function spiedListen(...args) { capturedServer = this; return origListen.apply(this, args); };
  chromium.launch = async () => ({ close: () => new Promise(() => {}), process: () => ({ kill(sig) { if (sig === 'SIGKILL') killed = true; } }) });
  t.after(() => {
    chromium.launch = origLaunch;
    http.Server.prototype.listen = origListen;
    if (capturedServer?.listening) { capturedServer.close(); capturedServer.closeAllConnections?.(); }
  });

  const source = await startSource({ stopTimeoutMs: 180 });
  assert.ok(capturedServer?.listening);
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: capturedServer.address().port, path: '/', agent }, (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
  });

  const t0 = performance.now();
  await assert.rejects(
    () => source.stop(),
    (e) => e instanceof RenderError && e.code === 'timeout.browser-close' && e.cleanupIncomplete === true && e.timedOut === true,
  );
  const elapsed = performance.now() - t0;
  assert.ok(elapsed >= 140, `不应在单调时限前提前超时：${elapsed.toFixed(1)}ms`);
  assert.equal(killed, true, '浏览器关闭超时时应尝试强杀底层进程');
  assert.equal(capturedServer.listening, false, '浏览器关闭超时时仍必须强制关闭本地静态服务');
});

test('session.render 进行中收到 signal 中止时立即退出不等待卡住的页面帧', { skip: browserSkip(), timeout: 60000 }, async (t) => {
  const source = await startSource();
  const workspace = await mkdtemp(join(tmpdir(), 'beiming-host-render-abort-'));
  t.after(async () => { await source.stop().catch(() => {}); await rm(workspace, { recursive: true, force: true }); });

  const entry = `data:text/javascript,${encodeURIComponent(`
    export function build({ THREE }) {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
      scene.add(camera);
      return {
        scene, camera, entities: {},
        state(f) { if (f === 1) { const until = performance.now() + 4000; while (performance.now() < until) {} } },
        meta() { return {}; }, dispose() {},
      };
    }
  `)}`;
  const session = await source.open(
    { film: 'render-abort-probe', output: { size: [64, 64], fps: '24/1' }, shot: { id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'native-code', entry, colorRef: 'display', seed: 1 } },
    { lock: null, tier: 'final', workspace, filmDir: HERE },
  );
  assert.ok((await session.render(0, {}, ['color'])).layers.color);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(Object.assign(new Error('canceled'), { code: 'signal.sigterm' })), 120);
  try {
    await assert.rejects(() => session.render(1, {}, ['color'], { signal: ac.signal }), (e) => e?.code === 'signal.sigterm');
  } finally {
    clearTimeout(timer);
    await session.close().catch(() => {});
  }
  await source.stop();
});
