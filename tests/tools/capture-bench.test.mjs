// tools/rtx/capture-bench.mjs 的异常清理测试：在临时沙盒里用桩页面与桩 FFmpeg 复现
// 打开多路浏览器中途失败与取帧编码中途失败，核对已开的浏览器、WebSocket 服务与 FFmpeg 子进程均已清理。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IS_WIN = process.platform === 'win32';
const FAKE_FFMPEG_TTL_MS = 20_000;
const WAIT_PID_DEADLINE_MS = 5_000;

/** 生成带显式内部 deadline 的 PID 等待片段（BE-PR251-P2-2 回归 Guard：禁止无界轮询依赖外层 15s 强杀）。 */
function waitPidSnippet(pidFile, timeoutMs = WAIT_PID_DEADLINE_MS) {
  return `
          const _hasValidPid = () => {
            if (!fs.existsSync(${JSON.stringify(pidFile)})) return false;
            return fs.readFileSync(${JSON.stringify(pidFile)}, 'utf8').trim().split(/\\r?\\n/).some(l => /^\\d+$/.test(l.trim()) && Number(l.trim()) > 0);
          };
          const _pidDeadline = Date.now() + ${timeoutMs};
          while (!_hasValidPid()) {
            if (Date.now() >= _pidDeadline) throw new Error(\`等待桩 FFmpeg 写入有效 PID 超时（>${timeoutMs}ms）：\${${JSON.stringify(pidFile)}}\`);
            await new Promise(r => setTimeout(r, 10));
          }
`;
}

/** 桩 FFmpeg 二级自毁兜底（BE-PR251-P2-3 回归 Guard：禁止无限 setInterval 产生永活孤儿进程）。 */
function fakeFfmpegKeepAliveSnippet(ttlMs = FAKE_FFMPEG_TTL_MS) {
  return `setTimeout(() => process.exit(0), ${ttlMs});`;
}

function makeSandbox(t, { scenario }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-capbench-test-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));

  fs.mkdirSync(path.join(base, 'tools', 'rtx'), { recursive: true });
  fs.mkdirSync(path.join(base, 'tools', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(base, 'engine', 'render', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools/rtx/capture-bench.mjs'), path.join(base, 'tools/rtx/capture-bench.mjs'));
  fs.copyFileSync(path.join(ROOT, 'tools/lib/cli.mjs'), path.join(base, 'tools/lib/cli.mjs'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(base, 'package.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(base, 'node_modules'), IS_WIN ? 'junction' : 'dir');

  const logFile = path.join(base, 'events.jsonl');
  const pidFile = path.join(base, 'ffmpeg.pid');
  const fakeFf = path.join(base, 'fake-ffmpeg.cjs');

  if (!IS_WIN) {
    // 桩 FFmpeg：若是探测/解码命令立即退出 0；若是 lane 编码命令则记录 PID 并保持存活直到被终止
    fs.writeFileSync(fakeFf, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-encoders')) { process.stdout.write(''); process.exit(0); }
if (args.includes('-f') && args[args.indexOf('-f') + 1] === 'rawvideo' && args.includes('image2pipe')) {
  process.stdout.write(Buffer.alloc(64));
  process.exit(0);
}
fs.appendFileSync(${JSON.stringify(pidFile)}, String(process.pid) + '\\n');
${fakeFfmpegKeepAliveSnippet()}
`, { mode: 0o755 });
  }

  fs.writeFileSync(path.join(base, 'engine/render/lib/ffmpeg.mjs'), `
export const COLOR = { png: 'format=yuv420p', jpeg: 'format=yuv420p' };
export const TAGS = [];
export const x264Args = () => ['-c:v', 'libx264'];
export const FFMPEG = () => ${JSON.stringify(IS_WIN ? process.execPath : fakeFf)};
`);

  fs.writeFileSync(path.join(base, 'engine/render/page.mjs'), `
import fs from 'node:fs';
const log = ev => fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(ev) + '\\n');
let opened = 0;
export async function openFilm() {
  const id = ++opened;
  if (${JSON.stringify(scenario)} === 'open-fail-3rd' && id === 3) {
    throw new Error('模拟第 3 路浏览器打开失败');
  }
  log({ type: 'open', id });
  let closed = false;
  let wsOpened = false;
  return {
    gpu: 'MockGPU',
    info: { angle: 'metal' },
    page: {
      async unroute() {},
      async evaluate(fn, arg) {
        const src = String(fn);
        if (src.includes('__cap.open')) {
          wsOpened = true;
          log({ type: 'ws-open', id, url: arg });
          return;
        }
        if (src.includes('__cap.send')) {
          throw new Error('模拟 WebSocket 推帧失败');
        }
        if (src.includes('__cap.shut')) {
          wsOpened = false;
          log({ type: 'ws-shut', id });
          return;
        }
        if (src.includes('__cap.grab')) return Buffer.alloc(64).toString('base64');
        if (src.includes('__cap.time')) return 0.5;
        return { W: 4, H: 4 };
      },
    },
    async capture() {
      if (${JSON.stringify(scenario)} === 'lane-png-fail' && globalThis.__inLane) {
${waitPidSnippet(pidFile)}
        throw new Error('模拟截图取帧失败');
      }
      return Buffer.from('png');
    },
    async close() {
      if (!closed) { closed = true; log({ type: 'close', id }); }
    },
  };
}
let renderCalls = 0;
export async function renderFrame() {
  renderCalls++;
  // 预热与一致性检查之后进入 lane 阶段
  if (renderCalls >= 2) globalThis.__inLane = true;
}
export async function closeServer() {
  log({ type: 'close-server' });
}
`);

  return { base, logFile, pidFile };
}

function readEvents(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
}

function readPids(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number);
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('并发打开多路浏览器中途失败时，已打开的浏览器全部关闭不泄漏', t => {
  const sb = makeSandbox(t, { scenario: 'open-fail-3rd' });
  const r = spawnSync(process.execPath, [
    path.join(sb.base, 'tools/rtx/capture-bench.mjs'), '.',
    '--out', path.join(sb.base, 'out'), '--frames', '4', '--reps', '1', '--lanes', '1,3',
  ], { cwd: sb.base, encoding: 'utf8', timeout: 15_000 });
  assert.notEqual(r.status, 0, '第 3 路失败应非零退出');
  const events = readEvents(sb.logFile);
  const opens = events.filter(e => e.type === 'open').map(e => e.id).sort();
  const closes = events.filter(e => e.type === 'close').map(e => e.id).sort();
  assert.deepEqual(opens, [1, 2], '前两路浏览器已打开');
  assert.deepEqual(closes, [1, 2], `异常退出时前两路浏览器必须全部关闭，实际：${JSON.stringify(events)}`);
});

test('lane 截图取帧异常时，FFmpeg 子进程被终止且浏览器全部关闭', { skip: IS_WIN ? 'Windows 不支持直接 spawn 脚本作为 FFmpeg' : false }, t => {
  const sb = makeSandbox(t, { scenario: 'lane-png-fail' });
  t.after(() => {
    for (const pid of readPids(sb.pidFile)) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
    }
  });
  const r = spawnSync(process.execPath, [
    path.join(sb.base, 'tools/rtx/capture-bench.mjs'), '.',
    '--out', path.join(sb.base, 'out'), '--frames', '4', '--reps', '1', '--lanes', '1', '--single', 'png',
  ], { cwd: sb.base, encoding: 'utf8', timeout: 15_000 });
  assert.notEqual(r.status, 0);
  const pids = readPids(sb.pidFile);
  assert.ok(pids.length >= 1, '应已启动 FFmpeg 子进程');
  for (const pid of pids) {
    assert.equal(isAlive(pid), false, `FFmpeg 进程 ${pid} 在异常后仍存活（泄漏）`);
  }
  const events = readEvents(sb.logFile);
  const opens = events.filter(e => e.type === 'open').map(e => e.id);
  const closes = events.filter(e => e.type === 'close').map(e => e.id);
  assert.deepEqual(closes, opens, `浏览器未关闭：${JSON.stringify(events)}`);
});

test('lane WebSocket 推帧异常时，关闭页面连接与 WSS、终止 FFmpeg 并关闭浏览器', { skip: IS_WIN ? 'Windows 不支持直接 spawn 脚本作为 FFmpeg' : false }, t => {
  const base2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-capbench-ws-')));
  t.after(() => fs.rmSync(base2, { recursive: true, force: true }));
  const pidFile2 = path.join(base2, 'ws-ffmpeg.pid');
  const logFile2 = path.join(base2, 'ws-events.jsonl');
  t.after(() => {
    for (const pid of readPids(pidFile2)) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* 已退出 */ }
    }
  });
  fs.mkdirSync(path.join(base2, 'tools', 'rtx'), { recursive: true });
  fs.mkdirSync(path.join(base2, 'tools', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(base2, 'engine', 'render', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools/rtx/capture-bench.mjs'), path.join(base2, 'tools/rtx/capture-bench.mjs'));
  fs.copyFileSync(path.join(ROOT, 'tools/lib/cli.mjs'), path.join(base2, 'tools/lib/cli.mjs'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(base2, 'package.json'));
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(base2, 'node_modules'), 'dir');

  const fakeFf2 = path.join(base2, 'fake-ffmpeg.cjs');
  fs.writeFileSync(fakeFf2, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('-encoders')) { process.stdout.write(''); process.exit(0); }
const out = args.at(-1) || '';
if (args.includes('image2pipe') && args.includes('rawvideo')) { process.stdout.write(Buffer.alloc(64)); process.exit(0); }
if (out.includes('rgba-ws')) {
  fs.appendFileSync(${JSON.stringify(pidFile2)}, String(process.pid) + '\\n');
  ${fakeFfmpegKeepAliveSnippet()}
} else {
  process.stdin.resume();
  process.stdin.on('end', () => {
    if (out.endsWith('.mp4')) fs.writeFileSync(out, 'ok');
    process.exit(0);
  });
}
`, { mode: 0o755 });

  fs.writeFileSync(path.join(base2, 'engine/render/lib/ffmpeg.mjs'), `
export const COLOR = { png: 'format=yuv420p', jpeg: 'format=yuv420p' };
export const TAGS = [];
export const x264Args = () => ['-c:v', 'libx264'];
export const FFMPEG = () => ${JSON.stringify(fakeFf2)};
`);

  fs.writeFileSync(path.join(base2, 'engine/render/page.mjs'), `
import fs from 'node:fs';
const log = ev => fs.appendFileSync(${JSON.stringify(logFile2)}, JSON.stringify(ev) + '\\n');
let opened = 0;
export async function openFilm() {
  const id = ++opened;
  log({ type: 'open', id });
  let closed = false;
  return {
    gpu: 'MockGPU',
    info: { angle: 'metal' },
    page: {
      async unroute() {},
      async evaluate(fn, arg) {
        const src = String(fn);
        if (src.includes('__cap.open')) { log({ type: 'ws-open', id, url: arg }); return; }
        if (src.includes('__cap.send')) {
${waitPidSnippet(pidFile2)}
          throw new Error('模拟 WebSocket 推帧失败');
        }
        if (src.includes('__cap.shut')) { log({ type: 'ws-shut', id }); return; }
        if (src.includes('__cap.grab')) return Buffer.alloc(64).toString('base64');
        if (src.includes('__cap.time')) return 0.5;
        return { W: 4, H: 4 };
      },
    },
    async capture() { return Buffer.from('png'); },
    async close() { if (!closed) { closed = true; log({ type: 'close', id }); } },
  };
}
export async function renderFrame() {}
export async function closeServer() { log({ type: 'close-server' }); }
`);

  const r = spawnSync(process.execPath, [
    path.join(base2, 'tools/rtx/capture-bench.mjs'), '.',
    '--out', path.join(base2, 'out'), '--frames', '4', '--reps', '1', '--lanes', '1', '--single', 'png,rgba-ws',
  ], { cwd: base2, encoding: 'utf8', timeout: 15_000 });
  assert.notEqual(r.status, 0);
  const pids = readPids(pidFile2);
  assert.ok(pids.length >= 1, '应已启动 rgba-ws 的 FFmpeg 进程');
  for (const pid of pids) {
    assert.equal(isAlive(pid), false, `rgba-ws 的 FFmpeg 进程 ${pid} 在异常后仍存活（泄漏）`);
  }
  const events = readEvents(logFile2);
  assert.ok(events.some(e => e.type === 'ws-open'), '应已打开 WebSocket');
  assert.ok(events.some(e => e.type === 'ws-shut'), `异常后应调用 window.__cap.shut() 清理页面连接：${JSON.stringify(events)}`);
  assert.deepEqual(
    events.filter(e => e.type === 'close').map(e => e.id),
    events.filter(e => e.type === 'open').map(e => e.id),
    `异常后所有浏览器均应关闭：${JSON.stringify(events)}`,
  );
});

test('BE-PR251-P2-2 / BE-PR251-P2-3 回归与静态 Guard：waitPidSnippet 带内部 deadline 明确报错，fake-ffmpeg 保活带安全自毁 TTL', async () => {
  // 1. 行为校验：PID 文件缺失时 waitPidSnippet 在短 deadline 内抛出明确诊断错误，绝不无限空等
  const missingPid = path.join(os.tmpdir(), `beiming-missing-pid-${process.pid}-${Date.now()}.pid`);
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const runWait = new AsyncFunction('fs', waitPidSnippet(missingPid, 80));
  const t0 = performance.now();
  await assert.rejects(
    () => runWait(fs),
    err => /等待桩 FFmpeg 写入有效 PID 超时/.test(err.message) && err.message.includes('80ms'),
  );
  assert.ok(performance.now() - t0 < 2000, 'waitPidSnippet 应在内部 deadline 到期后立即报错退出');

  // 2. 行为校验：fakeFfmpegKeepAliveSnippet 在短 TTL 到期后自行退出 0（孤儿进程二级兜底）
  const ttlRun = spawnSync(process.execPath, ['-e', fakeFfmpegKeepAliveSnippet(120)], { encoding: 'utf8', timeout: 5000 });
  assert.equal(ttlRun.status, 0, 'fake-ffmpeg 桩进程到 TTL 须自动退出 0');

  // 3. 静态 Guard：本测试文件内禁止裸无限保活与无内部 deadline 的 PID 忙等循环
  const selfSrc = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('// 3. 静态 Guard')[0];
  assert.doesNotMatch(selfSrc, /setInterval\s*\(\s*\(\)\s*=>\s*\{\s*\}/, '禁止在 fake-ffmpeg 中使用无自毁时限的 setInterval 无限保活');
  assert.doesNotMatch(selfSrc, /while\s*\(\s*!fs\.existsSync\(/, '禁止无内部 deadline 的 PID 等待循环');
});
