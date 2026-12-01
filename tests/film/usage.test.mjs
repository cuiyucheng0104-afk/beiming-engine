// 出片编排的显卡秒：信封 data.cost 怎么来（renderUsage）、被中断时别处的退出挡不挡得住。
// 不渲染，也不起浏览器；真渲染的端到端核对在 e2e.test.mjs（FILM_E2E=1）。
export const BEIMING_TEST_SERIAL = '断言中断收尾在截止时间附近退出（墙钟上下界）';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { renderUsage, METERED_COMMANDS, STOP_DEADLINE_MS } from '../../tools/film/lib/session.mjs';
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

test('中断收尾的截止：收尾卡在同步操作上超过截止时间，看门狗到点结束进程，不发带旧用量的信封', { skip: process.platform === 'win32' && 'Windows 上无法向自己发 SIGINT', timeout: 90000 }, () => {
  const session = pathToFileURL(path.join(ROOT, 'tools/film/lib/session.mjs')).href;
  const code = `import { installSignals, onInterrupt } from ${JSON.stringify(session)};
    installSignals();
    onInterrupt(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${STOP_DEADLINE_MS + 8000}));   // 同步卡住，超过截止
    setInterval(() => {}, 1000);
    process.kill(process.pid, 'SIGINT');`;
  const t0 = performance.now();
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, 'build', '--json'], { encoding: 'utf8', timeout: 80000 });
  const ms = performance.now() - t0;
  assert.equal(r.stdout.trim(), '', '过了截止还发了信封');
  assert.notEqual(r.status, 0);
  assert.ok(ms >= STOP_DEADLINE_MS && ms < STOP_DEADLINE_MS + 5000, `应在截止后不久结束：${Math.round(ms)} 毫秒`);
});
