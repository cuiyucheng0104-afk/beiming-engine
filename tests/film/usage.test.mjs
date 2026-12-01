// 出片编排的显卡秒：信封 data.cost 怎么来（renderUsage）、被中断时别处的退出挡不挡得住。
// 不渲染，也不起浏览器；真渲染的端到端核对在 e2e.test.mjs（FILM_E2E=1）。
export const BEIMING_TEST_SERIAL = '断言中断收尾在截止时间附近退出（墙钟上下界）';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { renderUsage, closeSession, METERED_COMMANDS, STOP_DEADLINE_MS } from '../../tools/film/lib/session.mjs';
import { exec, killAll } from '../../tools/film/lib/proc.mjs';
import { ROOT } from './helpers.mjs';

test('renderUsage：只有登记了计量的命令报用量，只认渲染器的定稿；没走到逐帧渲染、整步复用是 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const rec = path.join(dir, 'video.mp4.run.json');
    const ctx = (command, route, renderUsage, renderer) => ({ command, film: { route }, opts: { renderer }, renderUsage });
    assert.deepEqual(Object.keys(METERED_COMMANDS).sort(), ['animatic', 'build']);
    assert.equal(renderUsage(ctx('build', 'b')), null, '原生路线没接计量');
    assert.equal(renderUsage(ctx('build', 'd')), null);
    assert.equal(renderUsage(ctx('build', 'a', undefined, 'offscreen')), null, '离屏渲染器没接计量');
    assert.deepEqual(renderUsage(ctx('build', 'a')), { gpuSeconds: 0, renderedFrames: 0 }, '没走到逐帧渲染');
    assert.deepEqual(renderUsage(ctx('animatic', 'c', { reused: true })), { gpuSeconds: 0, renderedFrames: 0 }, '整步复用');
    assert.equal(renderUsage(ctx('build', 'a', { record: rec })), null, '渲染器的运行记录还没写出来');
    fs.writeFileSync(rec, JSON.stringify({ status: 'failed', usage: { gpuSeconds: 3.25, renderedFrames: 7, final: false } }));
    assert.equal(renderUsage(ctx('build', 'a', { record: rec })), null, '停止时的快照不是定稿');
    fs.writeFileSync(rec, JSON.stringify({ status: 'failed', usage: { gpuSeconds: 3.25, renderedFrames: 7, final: true } }));
    assert.deepEqual(renderUsage(ctx('build', 'c', { record: rec })), { gpuSeconds: 3.25, renderedFrames: 7 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('没登记计量的命令（stills、render 帧段、mix、assemble……）不论渲没渲，中断路径的信封都不带 cost', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const rec = path.join(dir, 'r.json');
    fs.writeFileSync(rec, JSON.stringify({ usage: { gpuSeconds: 1, renderedFrames: 1, final: true } }));
    for (const command of ['stills', 'render', 'mix', 'assemble', 'qa']) {
      for (const u of [undefined, { reused: true }, { record: rec }]) {
        assert.equal(renderUsage({ command, film: { route: 'a' }, opts: {}, renderUsage: u }), null, `${command} 没接计量却报了用量`);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('停止渲染器：先发 IPC 停止通知、等它自己收尾退出（跨平台），killAll 返回时它的定稿已经写好', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const started = path.join(dir, 'started'), final = path.join(dir, 'final');
    // 子进程：收到停止通知后花 500 毫秒收尾、写定稿再退出；SIGTERM（Windows 上是直接结束）则来不及写
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(started)},'1');process.on('message',m=>{if(m&&m.type==='stop')setTimeout(()=>{fs.writeFileSync(${JSON.stringify(final)},'1');process.exit(143)},500)});setInterval(()=>{},1000);`;
    const running = exec(process.execPath, ['-e', script], { quiet: true, ipcStop: true, label: '测试子进程' }).catch(e => e);
    for (let i = 0; i < 100 && !fs.existsSync(started); i++) await new Promise(r => setTimeout(r, 50));
    assert.ok(fs.existsSync(started));
    await killAll();
    assert.ok(fs.existsSync(final), 'killAll 返回时子进程的定稿还没写');
    await running;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('中断：别处的信号处理抢先 process.exit（例如浏览器启动器默认的）也被挡下，收尾跑完、信封写出后才以 130 退出', { skip: process.platform === 'win32' && 'Windows 上无法向自己发 SIGINT' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const marker = path.join(dir, 'cleaned');
    const session = pathToFileURL(path.join(ROOT, 'tools/film/lib/session.mjs')).href;
    const code = `import fs from 'node:fs';
      import { installSignals, onInterrupt } from ${JSON.stringify(session)};
      installSignals();
      onInterrupt(() => fs.writeFileSync(${JSON.stringify(marker)}, '1'));
      process.on('SIGINT', () => process.exit(130));   // 模拟浏览器启动器：收到中断立即退出
      setInterval(() => {}, 1000);
      process.kill(process.pid, 'SIGINT');`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, 'build', '--json'], { encoding: 'utf8', timeout: 60000 });
    assert.equal(r.status, 130, r.stderr);
    assert.ok(fs.existsSync(marker), '收尾没跑完就被别处的退出抢走了');
    const env = JSON.parse(r.stdout);
    assert.equal(env.exitCode, 130);
    assert.equal(env.error.code, 'signal.sigint');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('中断收尾的截止：看门狗与主线程共用同一个 30 秒单调截止点，同步卡死到点即结束且不发信封', { skip: process.platform === 'win32' && 'Windows 上无法向自己发 SIGINT', timeout: 90000 }, async () => {
  const session = pathToFileURL(path.join(ROOT, 'tools/film/lib/session.mjs')).href;
  const code = `import { installSignals, onInterrupt } from ${JSON.stringify(session)};
    installSignals();
    onInterrupt(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${STOP_DEADLINE_MS + 8000}));   // 同步卡住，超过截止
    setInterval(() => {}, 1000);
    process.kill(process.pid, 'SIGINT');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, 'build', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', tSig = null;
  child.stdout.on('data', d => { stdout += d; });
  child.stderr.on('data', d => {
    stderr += d;
    if (tSig === null && stderr.includes('收到 SIGINT')) tSig = performance.now();
  });
  const { code: status, signal } = await new Promise(r => child.on('close', (c, s) => r({ code: c, signal: s })));
  assert.notEqual(tSig, null, `未看到中断提示：${stderr}`);
  const ms = performance.now() - tSig;
  assert.equal(stdout.trim(), '', '过了截止还发了信封');
  assert.notEqual(status, 0);
  assert.equal(signal, 'SIGKILL', `看门狗应以 SIGKILL 结束同步阻塞进程：code=${status} signal=${signal}`);
  assert.ok(ms >= STOP_DEADLINE_MS - 100 && ms <= STOP_DEADLINE_MS + 750, `看门狗应与主线程共用 ${STOP_DEADLINE_MS} 毫秒截止点，实测 ${Math.round(ms)} 毫秒`);
});

function makeMiniCtx(dir, rec) {
  const runDir = path.join(dir, 'run'), work = path.join(runDir, 'work'), tmp = path.join(runDir, 'tmp');
  fs.mkdirSync(work, { recursive: true }); fs.mkdirSync(tmp, { recursive: true });
  return {
    command: 'build', kind: 'build', final: false, opts: {},
    film: { id: 'test', route: 'a', backend: 'web', title: 't', dir, relDir: 'test', raw: null },
    profile: { id: 'web-1080p24', source: 'default', lufs: -16, lufsTol: 2, truePeak: -1 },
    width: 64, height: 64, fps: 24, frames: 24, shots: [], cuts: [],
    outRoot: dir, run: { id: 'r1', dir: runDir, work, tmp },
    lock: { release() {} }, legacy: { restore: () => [] },
    tools: {}, git: { commit: '0000000', dirty: false },
    warnings: [], notes: [], startedAt: new Date().toISOString(), repoBefore: null,
    art: {}, meta: {}, steps: [], timing: {}, qa: null, technical: null, gpu: null,
    nativeDevice: null, raea: null, ptRuntime: null, outputs: [], sizeWork: false, filmEffective: null,
    renderUsage: { record: rec },
    warn(code, message) { this.warnings.push({ code, message }); },
  };
}

test('强杀分支：IPC 宽限超时后未确认子进程退出时，即使运行记录已写定稿也必须省略 cost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  let stuckPid = null;
  try {
    const started = path.join(dir, 'started'), rec = path.join(dir, 'video.mp4.run.json');
    // 模拟渲染器收到 IPC stop 后先写 final:true，但后续清理卡住超过宽限
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(started)},String(process.pid));process.on('message',m=>{if(m&&m.type==='stop')fs.writeFileSync(${JSON.stringify(rec)},JSON.stringify({status:'failed',usage:{gpuSeconds:2.5,renderedFrames:4,final:true}}));});setInterval(()=>{},1000);`;
    const running = exec(process.execPath, ['-e', script], {
      quiet: true, ipcStop: true, label: '卡在清理的渲染器',
      stopGraceMs: 250, forceWaitMs: 200,
      // 模拟强杀未确认退出（如 Windows taskkill 失败或进程未退）
      killTree: async () => ({ count: 1, exited: false }),
    }).catch(e => e);
    for (let i = 0; i < 100 && !fs.existsSync(started); i++) await new Promise(r => setTimeout(r, 30));
    assert.ok(fs.existsSync(started));
    stuckPid = Number(fs.readFileSync(started, 'utf8'));

    const ctx = makeMiniCtx(dir, rec);
    await closeSession(ctx, { error: new Error('interrupted'), complete: false });
    assert.equal(JSON.parse(fs.readFileSync(rec, 'utf8')).usage.final, true, '前置条件：磁盘上已写定稿');
    assert.equal(ctx.usage, null, '子进程未确认退出时，不得附带 cost');

    // 确认真正结束子进程后，killAll 与 renderUsage 恢复正常
    try { process.kill(stuckPid, 'SIGKILL'); } catch {}
    await running;
    const after = await killAll();
    assert.equal(after.allExited, true);
  } finally {
    if (stuckPid) { try { process.kill(stuckPid, 'SIGKILL'); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('强杀分支：IPC 宽限超时后强杀成功，killAll 须等子进程实际退出后才返回 allExited: true', { skip: process.platform === 'win32' && '测试 POSIX 忽略 SIGTERM 后走 SIGKILL 分支' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const started = path.join(dir, 'started');
    // 忽略 IPC stop 与 SIGTERM，强制走 SIGKILL 强杀分支
    const script = `const fs=require('fs');process.on('SIGTERM',()=>{});process.on('message',()=>{});fs.writeFileSync(${JSON.stringify(started)},String(process.pid));setInterval(()=>{},1000);`;
    const running = exec(process.execPath, ['-e', script], { quiet: true, ipcStop: true, stopGraceMs: 200, killGraceMs: 200, forceWaitMs: 2000, label: '硬杀测试子进程' }).catch(e => e);
    for (let i = 0; i < 100 && !fs.existsSync(started); i++) await new Promise(r => setTimeout(r, 30));
    const pid = Number(fs.readFileSync(started, 'utf8'));
    const stopped = await killAll();
    assert.equal(stopped.allExited, true, JSON.stringify(stopped));
    assert.equal(stopped.results[0].graceful, false);
    assert.equal(stopped.results[0].exited, true);
    let stillAlive = false;
    try { process.kill(pid, 0); stillAlive = true; } catch (e) { stillAlive = e.code === 'EPERM'; }
    assert.equal(stillAlive, false, 'killAll 返回时子进程必须已经退出');
    await running;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('单步超时后紧接取消：复用同一个停止请求，只发一次 IPC stop，渲染器来得及写定稿', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-usage-'));
  try {
    const started = path.join(dir, 'started'), stops = path.join(dir, 'stops'), final = path.join(dir, 'final');
    // 模拟 video.mjs：第一次收到 stop 后花 500ms 写定稿再退；收尾中再收到第二次 stop 立即退出不写定稿
    const script = `const fs=require('fs');
      let n=0;
      fs.writeFileSync(${JSON.stringify(started)},'1');
      process.on('message',m=>{
        if(!m||m.type!=='stop')return;
        n++;
        fs.appendFileSync(${JSON.stringify(stops)},n+'\\n');
        if(n>1)process.exit(143);
        setTimeout(()=>{fs.writeFileSync(${JSON.stringify(final)},'1');process.exit(143);},500);
      });
      setInterval(()=>{},1000);`;
    const running = exec(process.execPath, ['-e', script], { quiet: true, ipcStop: true, timeoutSec: 0.3, stopGraceMs: 3000, label: '超时加取消测试' }).catch(e => e);
    for (let i = 0; i < 100 && !fs.existsSync(started); i++) await new Promise(r => setTimeout(r, 30));
    // 等到超时发出第一次 IPC stop
    for (let i = 0; i < 100 && !fs.existsSync(stops); i++) await new Promise(r => setTimeout(r, 20));
    assert.ok(fs.existsSync(stops), '单步超时应先发出一次 IPC stop');
    // 紧接着触发取消（killAll）：必须复用同一个停止请求，不再发第二次 IPC stop
    const stopped = await killAll();
    assert.equal(stopped.allExited, true, JSON.stringify(stopped));
    assert.equal(fs.readFileSync(stops, 'utf8').trim().split('\n').length, 1, '不应发送第二次 IPC stop');
    assert.ok(fs.existsSync(final), '第二次 IPC stop 提前杀掉了子进程，没来得及写定稿');
    await running;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
