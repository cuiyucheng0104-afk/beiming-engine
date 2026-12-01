// 常驻热浏览器守护进程与静帧复用回归测试：
//   - 采集协议版本与按版本隔离状态文件保护
//   - GET /status 与未鉴权请求不刷新 lastActive，idleSeconds 真实增长且不阻止空闲退出，鉴权 /render 刷新活跃时间
//   - 有排队或执行中的渲染请求时暂停空闲退出，完成后从最后一个请求完成时刻重新计时
//   - daemon start / serve 透传并校验 --size / --query / --ready-timeout 预热参数
//   - still --daemon 分开计算排队期限与页面就绪/渲染期限，动态放宽大超时，小 --ready-timeout 不缩短排队等待上限，并将 daemon 返回的 warnings 写入 log.warn
//   node --test "tests/render/daemon-still.test.mjs"
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { defaultStateFile, ensureDaemon, requestDaemon, CAPTURE_PROTOCOL } from '../../engine/render/daemon.mjs';
import { miniRepo, run, skip, tmp } from './helpers.mjs';

const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const jsonOut = r => JSON.parse(r.stdout);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

// 1x1 像素透明 PNG，用于轻量模拟守护进程返回静帧
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function waitForFile(file, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (existsSync(file)) {
      try { return JSON.parse(readFileSync(file, 'utf8')); } catch {}
    }
    await sleep(50);
  }
  return null;
}

function rawHttp(port, routePath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: routePath, method, headers }, res => {
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('采集协议版本与按版本隔离状态文件：默认状态文件含版本号，旧版常驻进程不被复用也不被停掉，同版本正常复用', { timeout: 60000 }, async () => {
  assert.ok(defaultStateFile().endsWith(`-p${CAPTURE_PROTOCOL}.json`), '默认状态文件应按采集协议版本隔离');
  const dir = tmp('beiming-daemon-ver-');
  const stateFile = join(dir, 'state.json');
  const stoppedFlag = join(dir, 'old-stopped');
  writeFileSync(join(dir, 'old-daemon.cjs'), `const http = require('http'), fs = require('fs');
const s = http.createServer((q, r) => {
  if (q.url === '/stop') { fs.writeFileSync(${JSON.stringify(stoppedFlag)}, '1'); r.end('{"ok":true}'); setTimeout(() => process.exit(0), 10); return; }
  r.end(JSON.stringify({ ok: true, pid: process.pid, protocol: ${CAPTURE_PROTOCOL - 1}, renders: 0 }));
});
s.listen(0, '127.0.0.1', () => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify({ pid: process.pid, port: s.address().port, token: 'old-tok' })));
setTimeout(() => process.exit(0), 60000);`);
  const old = spawn(process.execPath, [join(dir, 'old-daemon.cjs')], { stdio: 'ignore' });
  let fresh = null;
  try {
    const oldState = await waitForFile(stateFile, 5000);
    assert.ok(oldState && oldState.pid === old.pid, '旧版替身进程应写出状态文件');
    fresh = await ensureDaemon({ stateFile, gpu: 'software-ok', idleTimeout: 60 });
    assert.equal(fresh.started, true, '协议版本不同的旧进程不得复用');
    assert.notEqual(fresh.pid, old.pid);
    assert.equal(fresh.status.protocol, CAPTURE_PROTOCOL);
    assert.equal(existsSync(stoppedFlag), false, '不得向旧版常驻进程发送 /stop');
    assert.equal(alive(old.pid), true, '旧版常驻进程应保持运行');
    const reused = await ensureDaemon({ stateFile, gpu: 'software-ok', idleTimeout: 60 });
    assert.equal(reused.started, false, '同版本常驻进程应正常复用');
    assert.equal(reused.pid, fresh.pid);
  } finally {
    if (fresh) await requestDaemon(fresh, '/stop', {}, { timeoutMs: 5000 }).catch(() => {});
    try { old.kill('SIGTERM'); } catch {}
    await sleep(100);
    if (alive(old.pid)) { try { old.kill('SIGKILL'); } catch {} }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('GET /status 与未鉴权请求不刷新 lastActive：idleSeconds 增长且轮询 /status 不阻止空闲退出', { timeout: 60000 }, async () => {
  const dir = tmp('beiming-daemon-idle-');
  const stateFile = join(dir, 'state.json');
  const child = spawn(process.execPath, [
    'engine/render/daemon.mjs', 'serve',
    '--state-file', stateFile,
    '--idle-timeout', '1.4',
    '--gpu', 'software-ok',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  let exitCode = null;
  const exitPromise = new Promise(resolve => {
    child.on('exit', code => { exited = true; exitCode = code; resolve(code); });
  });
  try {
    const st = await waitForFile(stateFile, 10000);
    assert.ok(st && st.port, '守护进程应写出状态文件');

    await sleep(450);
    const s1 = await requestDaemon(st, '/status', null, { timeoutMs: 2500 });
    assert.equal(s1.protocol, CAPTURE_PROTOCOL);
    assert.ok(s1.idleSeconds >= 0.3, `等待 450ms 后 GET /status 的 idleSeconds 应大于 0，实际为 ${s1.idleSeconds}`);

    // 未鉴权请求（错口令）不得刷新 lastActive
    const unauth = await rawHttp(st.port, '/status', { headers: { 'X-Beiming-Token': 'wrong-token' } });
    assert.equal(unauth.status, 403);
    await sleep(350);
    const s2 = await requestDaemon(st, '/status', null, { timeoutMs: 2500 });
    assert.ok(s2.idleSeconds > s1.idleSeconds, `轮询 /status 与 403 后 idleSeconds 应继续增长（${s1.idleSeconds} -> ${s2.idleSeconds}）`);

    // 持续每 250ms 轮询 GET /status，不应阻止 1.4s 空闲超时退出
    const deadline = Date.now() + 4000;
    while (!exited && Date.now() < deadline) {
      await requestDaemon(st, '/status', null, { timeoutMs: 1000 }).catch(() => {});
      await sleep(250);
    }
    assert.equal(exited, true, '持续轮询 GET /status 不应阻止守护进程在 idle-timeout 后退出');
    await exitPromise;
    assert.equal(exitCode, 0, `空闲超时后守护进程应以 0 正常退出，实际退出码 ${exitCode}`);
  } finally {
    if (!exited) {
      try { child.kill('SIGKILL'); } catch {}
      await exitPromise;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('鉴权后的 POST /render 会刷新 lastActive，重置 idleSeconds', { skip, timeout: 120000 }, async () => {
  const m = miniRepo(null, 'keepalive');
  const stateFile = join(m.base, 'state.json');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), `<!doctype html><meta charset="utf-8"><script>
window.DUR = 1; window.FPS = 24; window.render = () => {}; window.READY = true;
</script>`);
  const child = spawn(process.execPath, [
    m.script('daemon.mjs'), 'serve',
    '--state-file', stateFile,
    '--idle-timeout', '30',
    '--gpu', 'software-ok',
  ], { cwd: m.repo, stdio: ['ignore', 'pipe', 'pipe'] });
  const exitPromise = new Promise(resolve => child.on('exit', resolve));
  try {
    const st = await waitForFile(stateFile, 10000);
    assert.ok(st && st.port);
    await sleep(800);
    const before = await requestDaemon(st, '/status', null, { timeoutMs: 2500 });
    assert.ok(before.idleSeconds >= 0.6, `渲染前 idleSeconds 应累积，实际 ${before.idleSeconds}`);

    const probe = await requestDaemon(st, '/render', {
      dir: m.film, w: 64, h: 64, query: '', gpu: 'software-ok', probeOnly: true,
    }, { timeoutMs: 30000 });
    assert.equal(probe.ok, true);

    const after = await requestDaemon(st, '/status', null, { timeoutMs: 2500 });
    assert.ok(after.idleSeconds < before.idleSeconds, `鉴权 /render 后 idleSeconds 应重置（${before.idleSeconds} -> ${after.idleSeconds}）`);
    assert.ok(after.idleSeconds <= 0.3, `刚完成 /render 后 idleSeconds 应接近 0，实际 ${after.idleSeconds}`);
  } finally {
    const st = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
    if (st) await requestDaemon(st, '/stop', {}, { timeoutMs: 5000 }).catch(() => {});
    const done = await Promise.race([exitPromise.then(() => true), sleep(3000).then(() => false)]);
    if (!done) { try { child.kill('SIGKILL'); } catch {} await exitPromise; }
    m.cleanup();
  }
});

test('daemon start 参数校验：拒绝非法 --size 与非正数 --ready-timeout', { timeout: 30000 }, async () => {
  const m = miniRepo(null, 'warmval');
  const stateFile = join(m.base, 'val-state.json');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), '<!doctype html><script>window.DUR=1;window.READY=true;window.render=()=>{};</script>');
  try {
    const badSize = await run(m.script('daemon.mjs'), ['start', m.film, '--size', '1921x1080', '--state-file', stateFile, '--gpu', 'software-ok', '--json'], { cwd: m.repo });
    assert.equal(badSize.code, 2, `奇数 --size 应退出 2，实际 ${badSize.code}：${badSize.log}`);
    assert.equal(jsonOut(badSize).error.code, 'usage.bad-value');

    const badTimeout = await run(m.script('daemon.mjs'), ['start', m.film, '--ready-timeout', '0', '--state-file', stateFile, '--gpu', 'software-ok', '--json'], { cwd: m.repo });
    assert.equal(badTimeout.code, 2, `--ready-timeout 0 应退出 2，实际 ${badTimeout.code}：${badTimeout.log}`);
    assert.equal(jsonOut(badTimeout).error.code, 'usage.bad-value');
  } finally {
    spawnSync(process.execPath, [m.script('daemon.mjs'), 'stop', '--state-file', stateFile], { cwd: m.repo });
    m.cleanup();
  }
});

test('daemon start / serve 透传 --size 与 --query 预热参数，同参数 /render 命中不重载', { skip, timeout: 120000 }, async () => {
  const m = miniRepo(null, 'warm');
  const stateFile = join(m.base, 'warm-state.json');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{display:block}</style>
<canvas id="c"></canvas><script>
const c = document.getElementById('c'); c.width = window.innerWidth; c.height = window.innerHeight;
const g = c.getContext('2d');
window.DUR = 1; window.FPS = 24;
window.render = () => { g.fillStyle = '#336699'; g.fillRect(0, 0, c.width, c.height); };
window.TEXTS = () => [{ text: window.innerWidth + 'x' + window.innerHeight + location.search, box: [0, 0, 10, 10], alpha: 1, font: '10px sans-serif' }];
window.READY = true;
</script>`);
  try {
    const boot = spawnSync(process.execPath, [
      m.script('daemon.mjs'), 'start', m.film,
      '--size', '128x96', '--query', 'tag=warm42',
      '--state-file', stateFile, '--gpu', 'software-ok', '--json',
    ], { cwd: m.repo, encoding: 'utf8' });
    assert.equal(boot.status, 0, boot.stdout + boot.stderr);
    const st = JSON.parse(readFileSync(stateFile, 'utf8'));

    const probe = await requestDaemon(st, '/render', {
      dir: m.film, w: 128, h: 96, query: 'tag=warm42', gpu: 'software-ok', probeOnly: true,
    }, { timeoutMs: 30000 });
    assert.equal(probe.reloaded, false, '按 --size 128x96 --query tag=warm42 预热后，同参数探针应直接命中热实例（reloaded=false）');

    const frame = await requestDaemon(st, '/render', {
      dir: m.film, w: 128, h: 96, query: 'tag=warm42', gpu: 'software-ok', t: 0, format: 'png', texts: true,
    }, { timeoutMs: 30000 });
    assert.equal(frame.reloaded, false);
    assert.equal(frame.textsRaw?.value?.[0]?.text, '128x96?tag=warm42', '预热页面应收到透传的视口尺寸与 query 参数');
  } finally {
    spawnSync(process.execPath, [m.script('daemon.mjs'), 'stop', '--state-file', stateFile], { cwd: m.repo });
    m.cleanup();
  }
});

test('daemon start / serve 透传 --ready-timeout 预热参数，超时按指定值退出 124', { skip, timeout: 120000 }, async () => {
  const m = miniRepo(null, 'slow');
  const slowState = join(m.base, 'slow-state.json');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), `<!doctype html><meta charset="utf-8"><script>
window.DUR = 1; window.FPS = 24; window.render = () => {};
setTimeout(() => { window.READY = true; }, 2500);
</script>`);
  try {
    const slowBoot = spawnSync(process.execPath, [
      m.script('daemon.mjs'), 'start', m.film,
      '--ready-timeout', '0.5', '--state-file', slowState, '--gpu', 'software-ok', '--json',
    ], { cwd: m.repo, encoding: 'utf8', timeout: 25000 });
    assert.equal(slowBoot.status, 124, `透传 --ready-timeout 0.5 后，2.5s 才 READY 的页面应超时退出 124，实际 ${slowBoot.status}：${slowBoot.stdout}${slowBoot.stderr}`);
  } finally {
    spawnSync(process.execPath, [m.script('daemon.mjs'), 'stop', '--state-file', slowState], { cwd: m.repo });
    m.cleanup();
  }
});

test('still --daemon 动态计算请求超时，不再写死 180 秒（覆盖命令行选项、samples 与环境变量）', { timeout: 60000 }, async () => {
  const m = miniRepo(null, 'mockfilm');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), '<!doctype html><script>window.DUR=1;window.READY=true;window.render=()=>{};</script>');
  const stateFile = join(m.base, 'mock-state.json');
  const spyLog = join(m.base, 'http-timeouts.jsonl');
  const spyMod = join(m.base, 'spy-http.mjs');

  writeFileSync(spyMod, `import http from 'node:http';
import fs from 'node:fs';
const orig = http.request.bind(http);
http.request = function wrapped(options, cb) {
  if (options && typeof options === 'object' && options.path === '/render') {
    fs.appendFileSync(${JSON.stringify(spyLog)}, JSON.stringify({ path: options.path, timeout: options.timeout }) + '\\n');
  }
  return orig(options, cb);
};
`);

  const runAsync = (nodeArgs, env = {}) => new Promise(resolve => {
    const p = spawn(process.execPath, nodeArgs, {
      cwd: m.repo,
      env: { ...process.env, BEIMING_GPU: 'software-ok', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('exit', status => resolve({ status, stdout, stderr }));
  });

  const token = 'mock-token-timeout';
  let renderHits = 0;
  const server = http.createServer((req, res) => {
    const reply = obj => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': b.length });
      res.end(b);
    };
    if (req.url === '/status') return reply({ ok: true, pid: process.pid, protocol: CAPTURE_PROTOCOL, renders: renderHits, idleSeconds: 0 });
    renderHits++;
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const base = {
        ok: true,
        reloaded: false,
        info: { renderer: 'Mock GPU', angle: 'metal', software: false, browserVersion: 'mock' },
        contract: { dur: 1, pageFps: 24, texts: false, ev: null, timeline: false, version: 1 },
        warnings: [],
      };
      if (body.probeOnly) return reply(base);
      return reply({ ...base, imgB64: TINY_PNG_B64, textsRaw: null });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port, token }));

  try {
    // 场景 1：显式 --ready-timeout 240 --frame-timeout 70 --samples 4（帧预算 280s > 180s）
    const out1 = join(m.base, 'out1');
    const r1 = await runAsync([
      '--import', pathToFileURL(spyMod).href,
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64',
      '--ready-timeout', '240', '--frame-timeout', '70', '--samples', '4',
      '--daemon', '--daemon-state', stateFile, '--out', out1, '--json',
    ]);
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    assert.equal(renderHits, 2, '应直接命中模拟守护进程而非拉起新常驻进程');

    const calls1 = readFileSync(spyLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls1.length, 2, '应记录 probeOnly 与静帧渲染两次 /render 请求');
    assert.ok(calls1[0].timeout > 240000, `probeOnly 请求超时应大于 ready-timeout 240000ms，实际为 ${calls1[0].timeout}`);
    assert.ok(calls1[1].timeout > 240000 + 70000 * 4, `渲染请求超时应覆盖 ready + frame*samples（>520000ms），实际为 ${calls1[1].timeout}`);

    // 场景 2：通过环境变量 BEIMING_READY_TIMEOUT=220 与 BEIMING_FRAME_TIMEOUT=210 放宽
    writeFileSync(spyLog, '');
    const out2 = join(m.base, 'out2');
    const r2 = await runAsync([
      '--import', pathToFileURL(spyMod).href,
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64',
      '--daemon', '--daemon-state', stateFile, '--out', out2, '--json',
    ], { BEIMING_READY_TIMEOUT: '220', BEIMING_FRAME_TIMEOUT: '210' });
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(renderHits, 4);

    const calls2 = readFileSync(spyLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls2.length, 2);
    assert.ok(calls2[0].timeout > 220000, `环境变量 BEIMING_READY_TIMEOUT=220 时 probeOnly 超时应 >220000ms，实际为 ${calls2[0].timeout}`);
    assert.ok(calls2[1].timeout > 220000 + 210000, `环境变量 BEIMING_FRAME_TIMEOUT=210 时渲染超时应 >430000ms，实际为 ${calls2[1].timeout}`);
  } finally {
    await new Promise(r => server.close(r));
    m.cleanup();
  }
});

test('still --daemon 将守护进程 warnings 写入 log.warn（信封、run.json、stderr）且去重；正常路径输出逐字节一致', { skip, timeout: 120000 }, async () => {
  const m = miniRepo(null, 'warnfilm');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{display:block}</style>
<canvas id="c" width="64" height="64"></canvas><script>
const g = document.getElementById('c').getContext('2d');
window.DUR = 1; window.FPS = 24;
window.render = t => { g.fillStyle = t < 0.02 ? '#cc3344' : '#3388cc'; g.fillRect(0, 0, 64, 64); };
fetch('./optional-missing.bin').catch(() => {}).finally(() => { window.READY = true; });
</script>`);

  // 第一部分：模拟守护进程在 probeOnly 与帧渲染阶段分别返回 warnings，验证写入 log.warn 与多帧去重
  const mockState = join(m.base, 'mock-warn-state.json');
  const token = 'mock-token-warn';
  const server = http.createServer((req, res) => {
    const reply = obj => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': b.length });
      res.end(b);
    };
    if (req.url === '/status') return reply({ ok: true, pid: process.pid, protocol: CAPTURE_PROTOCOL, renders: 0, idleSeconds: 0 });
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const probeWarn = [{ code: 'software-gl-allowed', message: '正在使用软件渲染回退' }];
      const renderWarn = [...probeWarn, { code: 'gl-warning', message: 'WebGL 警告：模拟提示' }];
      const base = {
        ok: true,
        reloaded: false,
        info: { renderer: 'Mock SW', angle: 'swiftshader', software: true, browserVersion: 'mock' },
        contract: { dur: 1, pageFps: 24, texts: false, ev: null, timeline: false, version: 1 },
      };
      if (body.probeOnly) return reply({ ...base, warnings: probeWarn });
      return reply({ ...base, warnings: renderWarn, imgB64: TINY_PNG_B64, textsRaw: null });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  writeFileSync(mockState, JSON.stringify({ pid: process.pid, port: server.address().port, token }));

  const realState = join(m.base, 'real-warn-state.json');
  try {
    const outMock = join(m.base, 'out-mock');
    const rm = await run(m.script('still.mjs'), [
      m.film, '--frame', '0,1', '--size', '64x64',
      '--daemon', '--daemon-state', mockState, '--out', outMock, '--json',
    ], { cwd: m.repo });
    assert.equal(rm.code, 0, rm.log);
    const envMock = jsonOut(rm);
    const runMock = JSON.parse(readFileSync(join(outMock, 'still.run.json'), 'utf8'));
    assert.deepEqual(envMock.warnings.map(w => w.code), ['software-gl-allowed', 'gl-warning'], 'JSON 信封应包含来自探针和帧渲染的去重 warnings');
    assert.deepEqual(runMock.warnings.map(w => w.code), ['software-gl-allowed', 'gl-warning'], 'still.run.json 应包含同样去重后的 warnings');
    assert.match(rm.stderr, /警告\[software-gl-allowed\]/);
    assert.match(rm.stderr, /警告\[gl-warning\]/);

    // 第二部分：真实守护进程 + --lenient-assets 对比直出 still.mjs：warnings 完整透传且两帧 PNG 逐字节一致
    const bootReal = spawnSync(process.execPath, [
      m.script('daemon.mjs'), 'start', '--state-file', realState, '--gpu', 'software-ok', '--json',
    ], { cwd: m.repo, encoding: 'utf8' });
    assert.equal(bootReal.status, 0, bootReal.stdout + bootReal.stderr);
    const outDaemon = join(m.base, 'out-daemon');
    const outDirect = join(m.base, 'out-direct');
    const rd = await run(m.script('still.mjs'), [
      m.film, '--frame', '0,1', '--size', '64x64', '--lenient-assets',
      '--daemon', '--daemon-state', realState, '--out', outDaemon, '--json',
    ], { cwd: m.repo });
    assert.equal(rd.code, 0, rd.log);
    assert.deepEqual(rd.leftovers, []);

    const ro = await run(m.script('still.mjs'), [
      m.film, '--frame', '0,1', '--size', '64x64', '--lenient-assets',
      '--out', outDirect, '--json',
    ], { cwd: m.repo });
    assert.equal(ro.code, 0, ro.log);
    assert.deepEqual(ro.leftovers, []);

    const envD = jsonOut(rd);
    const runD = JSON.parse(readFileSync(join(outDaemon, 'still.run.json'), 'utf8'));
    assert.ok(envD.warnings.some(w => w.code === 'asset-missing-allowed'), `真实 daemon 模式下信封应包含 asset-missing-allowed，实际：${JSON.stringify(envD.warnings)}`);
    assert.ok(runD.warnings.some(w => w.code === 'asset-missing-allowed'), '真实 daemon 模式下 still.run.json 应包含 asset-missing-allowed');
    assert.equal(sha(join(outDaemon, 'f000000.png')), sha(join(outDirect, 'f000000.png')), '第 0 帧输出应与直出逐字节一致');
    assert.equal(sha(join(outDaemon, 'f000001.png')), sha(join(outDirect, 'f000001.png')), '第 1 帧输出应与直出逐字节一致');
  } finally {
    await new Promise(r => server.close(r));
    spawnSync(process.execPath, [m.script('daemon.mjs'), 'stop', '--state-file', realState], { cwd: m.repo });
    m.cleanup();
  }
});

test('有排队或执行中的渲染请求时暂停空闲退出，完成后从最后一个请求完成时刻重新计时', { skip, timeout: 120000 }, async () => {
  const m = miniRepo(null, 'busyidle');
  const stateFile = join(m.base, 'busy-state.json');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{display:block}</style>
<canvas id="c" width="64" height="64"></canvas><script>
const g = document.getElementById('c').getContext('2d');
window.DUR = 1; window.FPS = 24;
window.render = () => new Promise(r => setTimeout(() => { g.fillStyle = '#2277aa'; g.fillRect(0, 0, 64, 64); r(); }, 1000));
setTimeout(() => { window.READY = true; }, 1400);
</script>`);

  const child = spawn(process.execPath, [
    m.script('daemon.mjs'), 'serve',
    '--state-file', stateFile,
    '--idle-timeout', '0.8',
    '--gpu', 'software-ok',
  ], { cwd: m.repo, stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;
  let exitCode = null;
  let exitedAt = 0;
  const exitPromise = new Promise(resolve => {
    child.on('exit', code => { exited = true; exitCode = code; exitedAt = Date.now(); resolve(code); });
  });

  try {
    const st = await waitForFile(stateFile, 10000);
    assert.ok(st && st.port, '守护进程应写出状态文件');

    // 连续提交探针（页面加载 > 空闲上限）与排在其后的渲染请求（单帧耗时 > 空闲上限）
    const probeP = requestDaemon(st, '/render', {
      dir: m.film, w: 64, h: 64, query: '', gpu: 'software-ok', probeOnly: true,
    }, { timeoutMs: 30000 });
    const frameP = requestDaemon(st, '/render', {
      dir: m.film, w: 64, h: 64, query: '', gpu: 'software-ok', t: 0, format: 'png',
    }, { timeoutMs: 30000 });

    let probeDone = false;
    let allDone = false;
    probeP.then(() => { probeDone = true; }, () => { probeDone = true; });
    const bothP = Promise.all([probeP, frameP]);
    bothP.then(() => { allDone = true; }, () => { allDone = true; });

    // 执行与排队期间持续轮询 /status：不得触发空闲退出，也不得把处理中计作空闲
    const inFlightIdleSamples = [];
    while (!allDone) {
      await sleep(200);
      if (allDone) break;
      const s = await requestDaemon(st, '/status', null, { timeoutMs: 2500 }).catch(() => null);
      if (s && !probeDone) inFlightIdleSamples.push(s.idleSeconds);
    }

    const [probe, frame] = await bothP;
    const lastDoneAt = Date.now();
    assert.equal(exited, false, '有请求加载或排队期间不得触发空闲退出');
    assert.equal(probe.ok, true, '耗时超过空闲上限的探针请求应顺利完成');
    assert.equal(frame.ok, true, '排队在后的渲染请求应顺利完成');
    assert.ok(frame.imgB64 && frame.imgB64.length > 0, '排队渲染请求应返回图像数据');
    assert.ok(inFlightIdleSamples.length >= 2, `处理期间应至少采样 2 次 /status，实际 ${inFlightIdleSamples.length}`);
    assert.ok(inFlightIdleSamples.every(v => v === 0), `处理中时 /status 的 idleSeconds 应始终为 0，实际采样 ${JSON.stringify(inFlightIdleSamples)}`);

    const after = await requestDaemon(st, '/status', null, { timeoutMs: 2500 });
    assert.ok(after.idleSeconds <= 0.3, `最后一个请求刚完成时 idleSeconds 应重置接近 0，实际 ${after.idleSeconds}`);

    // 全部完成后继续轮询 /status，应在真正空闲满 0.8s 后正常退出
    const deadline = Date.now() + 4000;
    while (!exited && Date.now() < deadline) {
      await requestDaemon(st, '/status', null, { timeoutMs: 1000 }).catch(() => {});
      await sleep(200);
    }
    assert.equal(exited, true, '全部请求完成后空闲满上限应正常退出');
    await exitPromise;
    assert.equal(exitCode, 0, `空闲超时后守护进程应以 0 正常退出，实际退出码 ${exitCode}`);
    assert.ok(exitedAt - lastDoneAt >= 650, `应从最后一个请求完成时刻重新计空闲上限（间隔 ${exitedAt - lastDoneAt}ms）`);
  } finally {
    if (!exited) {
      const st = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
      if (st) await requestDaemon(st, '/stop', {}, { timeoutMs: 3000 }).catch(() => {});
      const done = await Promise.race([exitPromise.then(() => true), sleep(3000).then(() => false)]);
      if (!done) { try { child.kill('SIGKILL'); } catch {} await exitPromise; }
    }
    m.cleanup();
  }
});

test('still --daemon 区分排队期限与页面就绪期限：小 --ready-timeout 不缩短排队等待上限，且守护进程内仍按指定就绪超时判失败', { timeout: 120000 }, async () => {
  const m = miniRepo(null, 'queuefilm');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), '<!doctype html><script>window.DUR=1;window.FPS=24;window.READY=true;window.render=()=>{};</script>');
  const stateFile = join(m.base, 'queue-mock-state.json');
  const spyLog = join(m.base, 'queue-http-timeouts.jsonl');
  const spyMod = join(m.base, 'queue-spy-http.mjs');

  writeFileSync(spyMod, `import http from 'node:http';
import fs from 'node:fs';
const orig = http.request.bind(http);
http.request = function wrapped(options, cb) {
  if (options && typeof options === 'object' && options.path === '/render') {
    fs.appendFileSync(${JSON.stringify(spyLog)}, JSON.stringify({ path: options.path, timeout: options.timeout }) + '\\n');
  }
  return orig(options, cb);
};
`);

  const runAsync = (nodeArgs, env = {}) => new Promise(resolve => {
    const p = spawn(process.execPath, nodeArgs, {
      cwd: m.repo,
      env: { ...process.env, BEIMING_GPU: 'software-ok', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('exit', status => resolve({ status, stdout, stderr }));
  });

  const token = 'mock-token-queue';
  const bodies = [];
  const server = http.createServer((req, res) => {
    const reply = obj => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': b.length });
      res.end(b);
    };
    if (req.url === '/status') return reply({ ok: true, pid: process.pid, protocol: CAPTURE_PROTOCOL, renders: bodies.length, idleSeconds: 0 });
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      bodies.push(body);
      const base = {
        ok: true,
        reloaded: false,
        info: { renderer: 'Mock GPU', angle: 'metal', software: false, browserVersion: 'mock' },
        contract: { dur: 1, pageFps: 24, texts: false, ev: null, timeline: false, version: 1 },
        warnings: [],
      };
      if (body.probeOnly) return reply(base);
      return reply({ ...base, imgB64: TINY_PNG_B64, textsRaw: null });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port: server.address().port, token }));

  const realState = join(m.base, 'queue-real-state.json');
  try {
    // 场景 1：显式 --ready-timeout 5，HTTP 探测超时不得缩至 35s，应保留 180s 排队期限 + 5s 就绪期限
    const out1 = join(m.base, 'out-q1');
    const r1 = await runAsync([
      '--import', pathToFileURL(spyMod).href,
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64', '--ready-timeout', '5',
      '--daemon', '--daemon-state', stateFile, '--out', out1, '--json',
    ]);
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    const calls1 = readFileSync(spyLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls1.length, 2);
    assert.ok(calls1[0].timeout >= 180000 + 5000, `--ready-timeout 5 时探针 HTTP 超时应保留至少 180s 排队期限 + 5s 就绪期限（>=185000ms），实际为 ${calls1[0].timeout}`);
    assert.ok(calls1[1].timeout >= 180000 + 5000 + 60000, `--ready-timeout 5 时渲染 HTTP 超时应保留排队 + 就绪 + 默认帧期限（>=245000ms），实际为 ${calls1[1].timeout}`);
    assert.equal(bodies[0].readyTimeoutMs, 5000, '探针请求仍应向守护进程透传 5000ms 的页面就绪超时');

    // 场景 2：显式 --ready-timeout 5 --frame-timeout 5，渲染 HTTP 超时同样保留排队期限
    writeFileSync(spyLog, '');
    const out2 = join(m.base, 'out-q2');
    const r2 = await runAsync([
      '--import', pathToFileURL(spyMod).href,
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64', '--ready-timeout', '5', '--frame-timeout', '5',
      '--daemon', '--daemon-state', stateFile, '--out', out2, '--json',
    ]);
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    const calls2 = readFileSync(spyLog, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(calls2.length, 2);
    assert.ok(calls2[0].timeout >= 180000 + 5000, `探针 HTTP 超时应 >=185000ms，实际为 ${calls2[0].timeout}`);
    assert.ok(calls2[1].timeout >= 180000 + 5000 + 5000, `渲染 HTTP 超时应 >=190000ms，实际为 ${calls2[1].timeout}`);
    assert.equal(bodies[2].readyTimeoutMs, 5000);
    assert.equal(bodies[3].frameTimeoutMs, 5000);

    // 场景 3（真实共享守护进程）：前一张较慢静帧占队列时，后续小 --ready-timeout 探测不因排队超时，而真正超时的慢就绪页面仍退出 124
    if (!skip) {
      const slowFilm = join(m.repo, 'films', 'slow-frame');
      const hangFilm = join(m.repo, 'films', 'slow-ready');
      mkdirSync(slowFilm, { recursive: true });
      mkdirSync(hangFilm, { recursive: true });
      writeFileSync(join(slowFilm, 'index.html'), `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{display:block}</style>
<canvas id="c" width="64" height="64"></canvas><script>
const g = document.getElementById('c').getContext('2d');
window.DUR = 1; window.FPS = 24; window.READY = true;
window.render = () => new Promise(r => setTimeout(() => { g.fillStyle = '#44aa66'; g.fillRect(0, 0, 64, 64); r(); }, 1800));
</script>`);
      writeFileSync(join(hangFilm, 'index.html'), `<!doctype html><meta charset="utf-8"><script>
window.DUR = 1; window.FPS = 24; window.render = () => {};
setTimeout(() => { window.READY = true; }, 2500);
</script>`);

      const bootReal = spawnSync(process.execPath, [
        m.script('daemon.mjs'), 'start', '--state-file', realState, '--gpu', 'software-ok', '--json',
      ], { cwd: m.repo, encoding: 'utf8' });
      assert.equal(bootReal.status, 0, bootReal.stdout + bootReal.stderr);
      const st = JSON.parse(readFileSync(realState, 'utf8'));

      const slowP = requestDaemon(st, '/render', {
        dir: slowFilm, w: 64, h: 64, query: '', gpu: 'software-ok', t: 0, format: 'png',
      }, { timeoutMs: 30000 });
      await sleep(150);

      const outFast = join(m.base, 'out-fast');
      const fastP = run(m.script('still.mjs'), [
        m.film, '--frame', '0', '--size', '64x64', '--ready-timeout', '1',
        '--daemon', '--daemon-state', realState, '--out', outFast, '--json',
      ], { cwd: m.repo });

      const [slowRes, fastRes] = await Promise.all([slowP, fastP]);
      assert.equal(slowRes.ok, true, '前序较慢静帧应正常完成');
      assert.equal(fastRes.code, 0, `排队超过 1s 后快速就绪页面的 --ready-timeout 1 应顺利出帧，实际退出 ${fastRes.code}：${fastRes.log}`);
      assert.equal(existsSync(join(outFast, 'f000000.png')), true);

      const outHang = join(m.base, 'out-hang');
      const hangRes = await run(m.script('still.mjs'), [
        hangFilm, '--frame', '0', '--size', '64x64', '--ready-timeout', '0.6',
        '--daemon', '--daemon-state', realState, '--out', outHang, '--json',
      ], { cwd: m.repo });
      assert.equal(hangRes.code, 124, `真正 2.5s 才 READY 的页面在 --ready-timeout 0.6 下应由守护进程判 124，实际 ${hangRes.code}：${hangRes.log}`);
      assert.equal(jsonOut(hangRes).error.code, 'timeout.ready');
      assert.ok(hangRes.ms < 15000, `守护进程内就绪超时应快速返回而非苦等 180s，实际耗时 ${hangRes.ms}ms`);
    }
  } finally {
    await new Promise(r => server.close(r));
    spawnSync(process.execPath, [m.script('daemon.mjs'), 'stop', '--state-file', realState], { cwd: m.repo });
    m.cleanup();
  }
});

test('still --daemon 向常驻守护进程透传环境变量与生效的就绪/单帧超时', { timeout: 60000 }, async () => {
  const m = miniRepo(null, 'envtimeout');
  mkdirSync(m.film, { recursive: true });
  writeFileSync(join(m.film, 'index.html'), '<!doctype html><script>window.DUR=1;window.FPS=24;window.READY=true;window.render=()=>{};</script>');
  const stateFile = join(m.base, 'env-timeout-state.json');

  const runAsync = (nodeArgs, envOverrides = {}) => new Promise(resolve => {
    const env = { ...process.env, BEIMING_GPU: 'software-ok' };
    delete env.BEIMING_READY_TIMEOUT;
    delete env.BEIMING_FRAME_TIMEOUT;
    Object.assign(env, envOverrides);
    const p = spawn(process.execPath, nodeArgs, {
      cwd: m.repo,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    p.stdout.on('data', d => { stdout += d; });
    p.stderr.on('data', d => { stderr += d; });
    p.on('exit', status => resolve({ status, stdout, stderr }));
  });

  const token = 'mock-token-env-timeout';
  const bodies = [];
  const server = http.createServer((req, res) => {
    const reply = obj => {
      const b = Buffer.from(JSON.stringify(obj), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': b.length });
      res.end(b);
    };
    if (req.url === '/status') return reply({ ok: true, pid: process.pid, protocol: CAPTURE_PROTOCOL, renders: bodies.length, idleSeconds: 0 });
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      bodies.push(body);
      const base = {
        ok: true,
        reloaded: false,
        info: { renderer: 'Mock GPU', angle: 'metal', software: false, browserVersion: 'mock' },
        contract: { dur: 1, pageFps: 24, texts: false, ev: null, timeline: false, version: 1 },
        warnings: [],
      };
      if (body.probeOnly) return reply(base);
      return reply({ ...base, imgB64: TINY_PNG_B64, textsRaw: null });
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  writeFileSync(stateFile, JSON.stringify({ pid: process.pid, port: server.address().port, token }));

  try {
    // 场景 1：仅通过环境变量放宽超时时，/render 请求体也必须携带 220000ms 与 210000ms，不能留空让已运行守护进程回退到默认 180s/60s
    const r1 = await runAsync([
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64',
      '--daemon', '--daemon-state', stateFile, '--out', join(m.base, 'out-env'), '--json',
    ], { BEIMING_READY_TIMEOUT: '220', BEIMING_FRAME_TIMEOUT: '210' });
    assert.equal(r1.status, 0, r1.stdout + r1.stderr);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].readyTimeoutMs, 220000, '探针请求应透传 BEIMING_READY_TIMEOUT=220');
    assert.equal(bodies[0].frameTimeoutMs, 210000, '探针请求应透传 BEIMING_FRAME_TIMEOUT=210');
    assert.equal(bodies[1].readyTimeoutMs, 220000, '渲染请求应透传 BEIMING_READY_TIMEOUT=220');
    assert.equal(bodies[1].frameTimeoutMs, 210000, '渲染请求应透传 BEIMING_FRAME_TIMEOUT=210');

    // 场景 2：命令行显式参数优先于环境变量
    const r2 = await runAsync([
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64',
      '--ready-timeout', '240', '--frame-timeout', '70',
      '--daemon', '--daemon-state', stateFile, '--out', join(m.base, 'out-cli'), '--json',
    ], { BEIMING_READY_TIMEOUT: '220', BEIMING_FRAME_TIMEOUT: '210' });
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(bodies.length, 4);
    assert.equal(bodies[2].readyTimeoutMs, 240000);
    assert.equal(bodies[2].frameTimeoutMs, 70000);
    assert.equal(bodies[3].readyTimeoutMs, 240000);
    assert.equal(bodies[3].frameTimeoutMs, 70000);

    // 场景 3：均未设置时透传客户端默认超时（180000ms / 60000ms），与直出行为一致
    const r3 = await runAsync([
      m.script('still.mjs'), m.film,
      '--frame', '0', '--size', '64x64',
      '--daemon', '--daemon-state', stateFile, '--out', join(m.base, 'out-def'), '--json',
    ]);
    assert.equal(r3.status, 0, r3.stdout + r3.stderr);
    assert.equal(bodies.length, 6);
    assert.equal(bodies[4].readyTimeoutMs, 180000);
    assert.equal(bodies[4].frameTimeoutMs, 60000);
    assert.equal(bodies[5].readyTimeoutMs, 180000);
    assert.equal(bodies[5].frameTimeoutMs, 60000);
  } finally {
    await new Promise(r => server.close(r));
    m.cleanup();
  }
});
