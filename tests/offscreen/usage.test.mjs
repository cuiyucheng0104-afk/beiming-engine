// 离屏渲染器（engine/offscreen）的显卡秒计量与停止收尾测试：
//   1. 流水线计量器（createGpuMeter 的 enqueue / readback）：在途重叠不重复计、空档不算、stop 后同步冻结
//   2. renderFrameList / renderFrames：stateKey 复用不计、慢编码 onFrame 不计、报错与 signal 中止同步冻结且不调 onFrame
//   3. engine/offscreen/cli.mjs render / stills：正常完成写定稿并带 data.cost；SIGTERM / IPC stop 中断冻结并收尾写定稿；失败路径也写定稿带 cost
//   4. 守护进程模式（--daemon on）：本进程量不准真实显卡秒，定稿标 unmetered、省略 data.cost 并标 data.costGap
//   node --test tests/offscreen/usage.test.mjs
export const BEIMING_TEST_SERIAL = '含慢帧中断与定时上下界断言，串行避免 CPU 抖动';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGpuMeter } from '../../engine/render/lib/usage.mjs';
import { renderFrameList, renderFrames } from '../../engine/offscreen/frames.mjs';
import { createDaemonServer } from '../../engine/offscreen/daemon.mjs';
import { FFMPEG } from '../../engine/render/lib/ffmpeg.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CLI = join(ROOT, 'engine/offscreen/cli.mjs');
const SLOW_WORK = 'tests/offscreen/fixtures/slow-work.mjs';
const STATE_WORK = 'tests/offscreen/fixtures/state-key-work.mjs';
const IS_WIN = process.platform === 'win32';
const tmp = () => mkdtempSync(join(tmpdir(), 'beiming-offscreen-usage-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ipcPath = (dir, name) => (IS_WIN ? `\\\\.\\pipe\\beiming-off-u-${process.pid}-${name}-${Date.now()}` : join(dir, `${name}.sock`));

const probeGpu = spawnSync(process.execPath, ['--input-type=module', '-e',
  "try { const { loadGpu } = await import('./engine/offscreen/load.mjs'); const { createHost } = await import('./engine/offscreen/host.mjs'); await (await createHost({ gpu: await loadGpu(), width: 64, height: 64 })).dispose(); } catch(e) { console.error(e.message); process.exitCode=e.code?.startsWith('env.')?3:1; }"],
{ cwd: ROOT, encoding: 'utf8', timeout: 60000 });
const noGpu = probeGpu.status !== 0 && `离屏出片不可用：${probeGpu.stderr.trim()}`;
const ffmpegOk = spawnSync(FFMPEG(), ['-version'], { stdio: 'ignore' }).status === 0;
const noEncode = noGpu || (!ffmpegOk && '没有 FFmpeg');

test('createGpuMeter 流水线模式（enqueue/readback）：单队列多帧在途不重复计、空档不算、stop 同步冻结', async () => {
  const m = createGpuMeter();
  m.enqueue(0);
  await sleep(40);
  m.enqueue(0);   // 第 2 帧在途：与第 1 帧共享同一队列，不翻倍计
  await sleep(40);
  m.readback(0);
  assert.equal(m.usage().renderedFrames, 1);
  await sleep(40);
  m.readback(0);  // 在途归零：停止计时
  const mid = m.usage();
  assert.equal(mid.renderedFrames, 2);
  assert.ok(mid.gpuSeconds >= 0.10 && mid.gpuSeconds < 0.22, `三段共约 0.12s，不应按在途数翻倍：${JSON.stringify(mid)}`);
  await sleep(80);  // 空档（等编码器/写盘）：不计入
  assert.equal(m.usage().gpuSeconds, mid.gpuSeconds, '在途归零后的空档不得计入显卡秒');
  // 在途时 stop：冻结到此刻，之后晚到的 readback 一律忽略
  m.enqueue(0);
  await sleep(45);
  m.stop();
  const frozen = m.usage({ final: true });
  assert.equal(frozen.renderedFrames, 2, '未读回的帧不计入 renderedFrames');
  assert.ok(frozen.gpuSeconds >= mid.gpuSeconds + 0.035, `在途帧应计到 stop 那一刻：${JSON.stringify(frozen)}`);
  await sleep(40);
  m.readback(0);
  m.enqueue(0);
  assert.deepEqual(m.usage({ final: true }), frozen, 'stop 后事件不得改动用量');
});

test('renderFrameList：stateKey 复用帧不计显卡秒、慢 onFrame 编码不计、报错与 signal 中止同步冻结且立即退出', { timeout: 15000 }, async () => {
  // 1) stateKey 复用 + 慢 onFrame
  const m1 = createGpuMeter();
  let renderCalls = 0;
  const host1 = {
    renderFrameYuv(_work, f) {
      renderCalls++;
      return sleep(25).then(() => new Uint8Array([f]));
    },
  };
  const work1 = { stateKey: f => String(Math.floor(f / 2)) };
  const seen = [];
  await renderFrames({
    host: host1, work: work1, from: 0, to: 6, inflight: 2, format: 'yuv420p', gpuMeter: m1,
    onFrame: async (f, px) => { seen.push([f, px[0]]); await sleep(35); },
  });
  assert.equal(renderCalls, 3, '6 帧每 2 帧复用应只渲 3 帧');
  assert.equal(seen.length, 6);
  const u1 = m1.usage({ final: true });
  assert.equal(u1.renderedFrames, 3, '复用的帧不得计入 renderedFrames');
  assert.ok(u1.gpuSeconds >= 0.06 && u1.gpuSeconds < 0.25, `不应计入 6×35ms 的慢 onFrame：${JSON.stringify(u1)}`);

  // 2) onFrame 出错：同步冻结，后续晚到的读回不增加 renderedFrames 与 gpuSeconds
  const m2 = createGpuMeter();
  let resolveLate;
  let n2 = 0;
  const host2 = {
    renderFrame() {
      n2++;
      if (n2 === 1) return sleep(20).then(() => new Uint8Array([1]));
      return new Promise(r => { resolveLate = () => r(new Uint8Array([2])); });
    },
  };
  await assert.rejects(() => renderFrameList({
    host: host2, work: {}, frames: [0, 1], inflight: 2, gpuMeter: m2,
    onFrame: async () => { throw new Error('encoder boom'); },
  }), /encoder boom/);
  const frozen2 = m2.usage({ final: true });
  assert.equal(frozen2.renderedFrames, 1);
  await sleep(50);
  resolveLate();
  await sleep(20);
  assert.deepEqual(m2.usage({ final: true }), frozen2, '失败后晚到的读回不得增加用量');

  // 3) signal 中止：在途读回挂住时立即退出 drain、不调用 onFrame
  const m3 = createGpuMeter();
  const ac = new AbortController();
  let onFrameCalls = 0;
  const host3 = {
    renderFrame() { return new Promise(() => {}); },   // 永不解决的读回
  };
  const t0 = performance.now();
  setTimeout(() => { m3.stop(); ac.abort(new Error('stopped')); }, 60);
  await assert.rejects(() => renderFrameList({
    host: host3, work: {}, frames: [0, 1], inflight: 1, gpuMeter: m3, signal: ac.signal,
    onFrame: async () => { onFrameCalls++; },
  }), /stopped/);
  const wall = performance.now() - t0;
  assert.equal(onFrameCalls, 0, '中止后不得调用 onFrame');
  assert.ok(wall < 400, `中止后应立即跳出挂住的读回，实际等了 ${Math.round(wall)}ms`);
  assert.equal(m3.usage({ final: true }).renderedFrames, 0);
  assert.ok(m3.usage({ final: true }).gpuSeconds >= 0.045);
});

test('offscreen cli（--daemon on）：走常驻守护进程量不准显卡秒，定稿标 unmetered、省略 data.cost 并带 data.costGap', { timeout: 30000 }, async () => {
  const dir = tmp();
  const sock = ipcPath(dir, 'usage');
  const usageFile = join(dir, 'daemon.usage.json');
  try {
    const srv = await createDaemonServer({
      socketPath: sock,
      idleTimeoutSec: 0,
      maxCachedWorks: 2,
      loadGpuFn: async () => ({ THREE: {}, TSL: {} }),
      requestDeviceFn: async () => ({ lost: new Promise(() => {}), adapterInfo: { vendor: 'mock', architecture: null, description: 'mock' }, addEventListener() {}, removeEventListener() {}, destroy() {} }),
      createHostFn: async ({ device, width, height, fps }) => ({ device, width, height, fps, isFaulted: () => false, async load() { return { render() {}, dispose() {} }; }, dispose() {} }),
      execJobFn: async ({ params }) => ({ data: { frames: params.frameList?.length ?? 2, width: params.width, height: params.height }, outputs: [], warnings: [], humanLines: [] }),
    });
    try {
      const r = await new Promise(resolve => {
        const c = spawn(process.execPath, [CLI, 'stills', STATE_WORK, '--out', join(dir, 'st'), '--frames', '0,1', '--size', '64x64', '--daemon', 'on', '--socket', sock, '--usage', usageFile, '--json'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        c.stdout.on('data', d => { stdout += d; });
        c.stderr.on('data', d => { stderr += d; });
        c.on('close', status => resolve({ status, stdout, stderr }));
      });
      assert.equal(r.status, 0, r.stderr);
      const env = JSON.parse(r.stdout);
      assert.equal(env.data.cost, undefined, '守护进程模式不得报 data.cost');
      assert.equal(env.data.costGap, 'offscreen-daemon', '守护进程模式必须报 data.costGap');
      const rec = JSON.parse(readFileSync(usageFile, 'utf8'));
      assert.equal(rec.usage.final, true);
      assert.equal(rec.usage.unmetered, 'offscreen-daemon');
      assert.equal(rec.usage.gpuSeconds, null);
      assert.equal(rec.usage.renderedFrames, null);
    } finally { await srv.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('offscreen cli（真 Dawn）：render / stills 正常完成写定稿并带 data.cost，stateKey 复用不重复计', { skip: noEncode, timeout: 120000 }, () => {
  const dir = tmp();
  try {
    // 1) render（--query slow=80，4 帧 → 至少 0.3s）
    const outMp4 = join(dir, 'v.mp4'), uMp4 = join(dir, 'v.usage.json');
    const r1 = spawnSync(process.execPath, [CLI, 'render', SLOW_WORK, '--out', outMp4, '--frames', '0:4', '--size', '64x64', '--query', 'slow=80', '--usage', uMp4, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(r1.status, 0, r1.stderr);
    const e1 = JSON.parse(r1.stdout);
    const rec1 = JSON.parse(readFileSync(uMp4, 'utf8')).usage;
    assert.equal(rec1.final, true);
    assert.equal(rec1.renderedFrames, 4);
    assert.ok(rec1.gpuSeconds >= 0.28, JSON.stringify(rec1));
    assert.deepEqual(e1.data.cost, { gpuSeconds: rec1.gpuSeconds, renderedFrames: 4 });
    assert.equal(e1.data.costGap, undefined);

    // 2) stills
    const stDir = join(dir, 'st'), uSt = join(dir, 'st.usage.json');
    const r2 = spawnSync(process.execPath, [CLI, 'stills', SLOW_WORK, '--out', stDir, '--frames', '0,2,5', '--size', '64x64', '--query', 'slow=60', '--usage', uSt, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(r2.status, 0, r2.stderr);
    const e2 = JSON.parse(r2.stdout);
    const rec2 = JSON.parse(readFileSync(uSt, 'utf8')).usage;
    assert.equal(rec2.final, true);
    assert.equal(rec2.renderedFrames, 3);
    assert.ok(rec2.gpuSeconds >= 0.16, JSON.stringify(rec2));
    assert.deepEqual(e2.data.cost, { gpuSeconds: rec2.gpuSeconds, renderedFrames: 3 });

    // 3) stateKey 复用（yuv420p，6 帧只实际渲 3 帧）
    const outSk = join(dir, 'sk.mp4'), uSk = join(dir, 'sk.usage.json');
    const r3 = spawnSync(process.execPath, [CLI, 'render', STATE_WORK, '--out', outSk, '--frames', '0:6', '--size', '64x64', '--pix-fmt', 'yuv420p', '--usage', uSk, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(r3.status, 0, r3.stderr);
    const rec3 = JSON.parse(readFileSync(uSk, 'utf8')).usage;
    assert.equal(rec3.final, true);
    assert.equal(rec3.renderedFrames, 3, `stateKey 复用后只应计 3 帧：${JSON.stringify(rec3)}`);
    assert.deepEqual(JSON.parse(r3.stdout).data.cost, { gpuSeconds: rec3.gpuSeconds, renderedFrames: 3 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('offscreen cli（真 Dawn）：渲染报错与 IPC stop 中断均同步冻结、清理半成品并写 final:true 定稿', { skip: noEncode, timeout: 120000 }, async () => {
  const dir = tmp();
  try {
    // 1) 第 2 帧抛错：已完成帧与报错前已用时间写定稿且带 data.cost，不留半成品
    const outErr = join(dir, 'err.mp4'), uErr = join(dir, 'err.usage.json');
    const rErr = spawnSync(process.execPath, [CLI, 'render', SLOW_WORK, '--out', outErr, '--frames', '0:6', '--size', '64x64', '--inflight', '1', '--query', 'slow=80&failAt=2', '--usage', uErr, '--json'], { cwd: ROOT, encoding: 'utf8', timeout: 60000 });
    assert.equal(rErr.status, 1, rErr.stderr);
    const recErr = JSON.parse(readFileSync(uErr, 'utf8')).usage;
    assert.equal(recErr.final, true);
    assert.equal(recErr.renderedFrames, 2);
    assert.ok(recErr.gpuSeconds >= 0.14, JSON.stringify(recErr));
    assert.deepEqual(JSON.parse(rErr.stdout).data.cost, { gpuSeconds: recErr.gpuSeconds, renderedFrames: 2 });
    assert.equal(existsSync(outErr), false);
    assert.deepEqual(readdirSync(dir).filter(f => f.includes('.partial')), []);

    // 2) IPC { type: 'stop' } 中断慢渲染：冻结计量、清理半成品、写 final:true 定稿并以 143 退出
    const outStop = join(dir, 'stop.mp4'), uStop = join(dir, 'stop.usage.json');
    const child = spawn(process.execPath, [CLI, 'render', SLOW_WORK, '--out', outStop, '--frames', '0:40', '--size', '64x64', '--inflight', '1', '--query', 'slow=300', '--usage', uStop, '--json'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    const closed = new Promise(r => child.on('close', c => r(c)));
    // 等占位文件写好后约 1.1s（已进入逐帧渲染）发 IPC stop
    for (let i = 0; i < 100 && !existsSync(uStop); i++) await sleep(50);
    assert.ok(existsSync(uStop), '占位计量文件未写出');
    await sleep(1200);
    child.send({ type: 'stop' });
    const code = await closed;
    assert.equal(code, 143, stderr);
    const recStop = JSON.parse(readFileSync(uStop, 'utf8')).usage;
    assert.equal(recStop.final, true, '中断收尾后应写出定稿');
    assert.ok(recStop.renderedFrames >= 1 && recStop.renderedFrames < 40, JSON.stringify(recStop));
    assert.ok(recStop.gpuSeconds > 0, JSON.stringify(recStop));
    assert.equal(existsSync(outStop), false);
    assert.deepEqual(readdirSync(dir).filter(f => f.includes('.partial')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
