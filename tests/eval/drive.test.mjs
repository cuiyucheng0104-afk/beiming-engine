// tools/eval/lib/drive.mjs 的单元测试：锁释放、文件描述符回收、重入保护与超时强杀定时器清理。
// 运行：node --test tests/eval/drive.test.mjs

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { EXIT } from '../../tools/eval/lib/cli.mjs';
import { driveRun } from '../../tools/eval/lib/drive.mjs';
import { REPO, tempDir } from './helpers.mjs';

const STUB = path.join(REPO, 'tests', 'eval', 'fixtures', 'claude-stub.mjs');

let ROOT;
let seq = 0;

before(() => {
  ROOT = tempDir(null, 'beiming-eval-drive-');
});

after(() => {
  if (ROOT) fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 3 });
});

function makeRun(label) {
  const dir = path.join(ROOT, `${label}-${++seq}`);
  const worktree = path.join(dir, 'worktree');
  const tmpDir = path.join(dir, 'tmp');
  const sessionDir = path.join(dir, 'session');
  fs.mkdirSync(path.join(worktree, 'films'), { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });
  fs.mkdirSync(path.join(sessionDir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(sessionDir, 'settings.json'), '{}');
  fs.writeFileSync(path.join(sessionDir, 'mcp.json'), '{"mcpServers":{}}');
  return {
    dir,
    worktree,
    tmpDir,
    sessionDir,
    meta: { isolation: 'isolated', environment: 'cold' },
    task: { id: 'S1', timeboxMinutes: 1 },
    replies: { replies: [], prompt: { approves: [], waives: [] }, fallback: { text: null, max: 0 } },
    baseline: { films: [] },
    prompt: '请检查仓库说明。',
  };
}

function stubFeatures(bin = STUB) {
  return {
    bin,
    version: '9.9.9',
    settingSources: true,
    strictMcp: true,
    settings: true,
    sessionId: true,
    permissionPrompts: true,
    forwardSubagentText: true,
    hookEvents: true,
    streamJson: true,
    resume: true,
  };
}

function writeStubScript(turns) {
  const dir = path.join(ROOT, `script-${++seq}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'script.json');
  fs.writeFileSync(file, JSON.stringify({ turns }, null, 2));
  return file;
}

async function withStubScript(turns, fn) {
  const file = writeStubScript(turns);
  const prev = process.env.EVAL_STUB_CLAUDE;
  process.env.EVAL_STUB_CLAUDE = file;
  try {
    return await fn(file);
  } finally {
    if (prev === undefined) delete process.env.EVAL_STUB_CLAUDE;
    else process.env.EVAL_STUB_CLAUDE = prev;
  }
}

/** 追踪 transcript 目录下打开与关闭的底层文件描述符，并在失败兜底时回收泄漏的 FD。 */
function trackTranscriptFds(t, runDir) {
  const transcriptDir = path.join(runDir, 'transcript');
  const opened = [];
  const closeCounts = new Map();
  const realOpen = fs.openSync;
  const realClose = fs.closeSync;

  t.mock.method(fs, 'openSync', function patchedOpenSync(filePath, ...rest) {
    const fd = realOpen.call(this, filePath, ...rest);
    if (typeof filePath === 'string' && filePath.startsWith(transcriptDir)) {
      opened.push({ fd, filePath });
      closeCounts.set(fd, 0);
    }
    return fd;
  });

  t.mock.method(fs, 'closeSync', function patchedCloseSync(fd) {
    if (closeCounts.has(fd)) closeCounts.set(fd, closeCounts.get(fd) + 1);
    return realClose.call(this, fd);
  });

  return {
    opened,
    closeCounts,
    cleanupLeaked() {
      for (const { fd } of opened) {
        if (closeCounts.get(fd) === 0) {
          try { realClose.call(fs, fd); } catch { /* 已关闭 */ }
        }
      }
    },
  };
}

describe('driveRun 锁生命周期', () => {
  it('未开跑的运行直接带 next 触发 run-not-started 时释放 drive.lock，后续调用不报 run-busy', async () => {
    const run = makeRun('lock-not-started');
    await assert.rejects(
      () => driveRun(run, { features: stubFeatures(), next: { text: 'hi' } }),
      err => err.code === 'run-not-started' && err.exitCode === EXIT.USAGE,
    );
    assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false, '早退抛错后不应残留 drive.lock');
    assert.equal(fs.existsSync(path.join(run.dir, 'drive.json')), false, '未开跑拒绝时不应写入 drive.json');

    await withStubScript([{ text: '已完成。' }], async () => {
      const { state } = await driveRun(run, { features: stubFeatures() });
      assert.equal(state.stopReason, 'finished');
      assert.equal(state.turns.length, 1);
    });
    assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false);
  });

  it('续跑准备阶段读取上一轮输出抛错时释放 drive.lock', async () => {
    const run = makeRun('lock-resume-error');
    const badOut = path.join(run.dir, 'transcript', 'bad-dir');
    fs.mkdirSync(badOut, { recursive: true });
    fs.writeFileSync(path.join(run.dir, 'drive.json'), JSON.stringify({
      schemaVersion: 1,
      startedAt: new Date().toISOString(),
      claude: { bin: STUB, version: '9.9.9' },
      model: null,
      sessionId: '00000000-0000-4000-8000-000000000001',
      turns: [{ turn: 1, out: 'transcript/bad-dir' }],
      sentIds: [],
      skippedIds: [],
      fallbacksUsed: 0,
      agentSeconds: 1,
      stopReason: 'interrupted',
    }));

    await assert.rejects(
      () => driveRun(run, { features: stubFeatures() }),
      err => err.code === 'EISDIR',
    );
    assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false, '进入主循环前抛错也必须删除 drive.lock');
  });

  it('drive.lock 已被占用时报 run-busy 且不误删现有锁文件', async () => {
    const run = makeRun('lock-busy');
    const lockFile = path.join(run.dir, 'drive.lock');
    fs.writeFileSync(lockFile, '999999');

    await assert.rejects(
      () => driveRun(run, { features: stubFeatures() }),
      err => err.code === 'run-busy' && err.exitCode === EXIT.BUSY,
    );
    assert.equal(fs.existsSync(lockFile), true, '未拿到锁时不能删掉其他进程的 drive.lock');
    assert.equal(fs.readFileSync(lockFile, 'utf8'), '999999');
  });

  it('已结束的运行直接返回 alreadyFinished，同时释放 drive.lock 且不改写 drive.json', async () => {
    const run = makeRun('lock-already-finished');
    const driveFile = path.join(run.dir, 'drive.json');
    const snapshot = JSON.stringify({
      schemaVersion: 1,
      startedAt: '2026-11-10T00:00:00.000Z',
      endedAt: '2026-11-10T00:01:00.000Z',
      claude: { bin: STUB, version: '9.9.9' },
      model: null,
      sessionId: '00000000-0000-4000-8000-000000000002',
      turns: [{ turn: 1, out: 'transcript/turn-01.jsonl' }],
      sentIds: [],
      skippedIds: [],
      fallbacksUsed: 0,
      agentSeconds: 1,
      stopReason: 'finished',
    }, null, 2);
    fs.writeFileSync(driveFile, snapshot);

    const res = await driveRun(run, { features: stubFeatures() });
    assert.equal(res.alreadyFinished, true);
    assert.equal(res.state.stopReason, 'finished');
    assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false);
    assert.equal(fs.readFileSync(driveFile, 'utf8'), snapshot);
  });
});

describe('spawnTurn 文件描述符、防重入与强杀定时器', () => {
  it('spawn 同步抛错时关闭已打开的 stdout 与 stderr 文件描述符并清理锁', async t => {
    const run = makeRun('spawn-sync-throw');
    const tracker = trackTranscriptFds(t, run.dir);
    try {
      await assert.rejects(
        () => driveRun(run, { features: stubFeatures('') }),
        err => err.code === 'ERR_INVALID_ARG_VALUE',
      );
      assert.equal(tracker.opened.length, 2, '应先打开 stdout 与 stderr 两个日志文件');
      for (const { fd, filePath } of tracker.opened) {
        assert.equal(tracker.closeCounts.get(fd), 1, `spawn 抛错后应关闭已打开的文件描述符：${path.basename(filePath)}`);
      }
      assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false);
    } finally {
      tracker.cleanupLeaked();
    }
  });

  it('打开 stderr 日志失败时关闭已打开的 stdout 文件描述符并清理锁', async t => {
    const run = makeRun('errfd-open-fail');
    fs.mkdirSync(path.join(run.dir, 'transcript', 'turn-01.stderr.log'), { recursive: true });
    const tracker = trackTranscriptFds(t, run.dir);
    try {
      await assert.rejects(
        () => driveRun(run, { features: stubFeatures() }),
        err => err.code === 'EISDIR',
      );
      assert.equal(tracker.opened.length, 1, 'stdout 日志已打开而 stderr 打开失败');
      const [{ fd }] = tracker.opened;
      assert.equal(tracker.closeCounts.get(fd), 1, '打开 stderr 失败后应关闭已打开的 stdout 文件描述符');
      assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false);
    } finally {
      tracker.cleanupLeaked();
    }
  });

  it('子进程 error 后再触发 exit 时防重入：不重复关闭文件描述符、不抛 EBADF', async t => {
    const run = makeRun('reentry-error-then-exit');
    const missingBin = path.join(run.dir, 'missing-claude-binary');
    const tracker = trackTranscriptFds(t, run.dir);
    let spawnedChild = null;
    const onChildEvents = [];
    try {
      const { state } = await driveRun(run, {
        features: stubFeatures(missingBin),
        onChild: c => {
          onChildEvents.push(c);
          if (c) spawnedChild = c;
        },
      });
      assert.equal(state.stopReason, 'spawn-error');
      assert.ok(spawnedChild, '应通过 onChild 拿到子进程对象');
      assert.doesNotThrow(
        () => spawnedChild.emit('exit', 1, null),
        'error 之后再触发 exit 不应二次关闭 FD 导致 EBADF',
      );
      assert.equal(tracker.opened.length, 2);
      for (const { fd, filePath } of tracker.opened) {
        assert.equal(tracker.closeCounts.get(fd), 1, `${path.basename(filePath)} 的 FD 只应关闭一次`);
      }
      assert.equal(onChildEvents.filter(c => c === null).length, 1, 'onChild(null) 只应触发一次');
    } finally {
      tracker.cleanupLeaked();
    }
  });

  it('子进程正常 exit 后再触发 error 时防重入：不重复关闭文件描述符、不抛 EBADF', async t => {
    const run = makeRun('reentry-exit-then-error');
    const tracker = trackTranscriptFds(t, run.dir);
    let spawnedChild = null;
    const onChildEvents = [];
    try {
      await withStubScript([{ text: '完成。' }], async () => {
        const { state } = await driveRun(run, {
          features: stubFeatures(),
          onChild: c => {
            onChildEvents.push(c);
            if (c) spawnedChild = c;
          },
        });
        assert.equal(state.stopReason, 'finished');
      });
      assert.ok(spawnedChild, '应通过 onChild 拿到子进程对象');
      assert.doesNotThrow(
        () => spawnedChild.emit('error', new Error('模拟延迟错误事件')),
        'exit 之后再触发 error 不应二次关闭 FD 导致 EBADF',
      );
      assert.equal(tracker.opened.length, 2);
      for (const { fd, filePath } of tracker.opened) {
        assert.equal(tracker.closeCounts.get(fd), 1, `${path.basename(filePath)} 的 FD 只应关闭一次`);
      }
      assert.equal(onChildEvents.filter(c => c === null).length, 1, 'onChild(null) 只应触发一次');
    } finally {
      tracker.cleanupLeaked();
    }
  });

  it('超时发送 SIGTERM 且子进程退出后清除 10 秒 SIGKILL 定时器', async () => {
    const run = makeRun('timeout-clear-sigkill');
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const scheduled = [];
    const active = new Set();
    const cleared = new Set();

    globalThis.setTimeout = function patchedSetTimeout(fn, delay, ...rest) {
      let handle;
      handle = origSetTimeout.call(this, (...args) => {
        active.delete(handle);
        return fn(...args);
      }, delay, ...rest);
      scheduled.push({ handle, delay });
      active.add(handle);
      return handle;
    };
    globalThis.clearTimeout = function patchedClearTimeout(handle) {
      active.delete(handle);
      cleared.add(handle);
      return origClearTimeout.call(this, handle);
    };

    try {
      await withStubScript([{ text: '慢', sleepMs: 20000 }], async () => {
        const { state } = await driveRun(run, { features: stubFeatures(), timeboxMinutes: 0.01 });
        assert.equal(state.stopReason, 'timeout');
      });
      const killTimers = scheduled.filter(x => x.delay >= 5000);
      assert.equal(killTimers.length, 1, '超时发送 SIGTERM 后应安排 10 秒 SIGKILL 定时器');
      assert.equal(cleared.has(killTimers[0].handle), true, '子进程正常退出后应通过 clearTimeout 清除 SIGKILL 定时器');
      assert.equal(active.has(killTimers[0].handle), false, '不应遗留活跃的 SIGKILL 定时器');
      assert.equal(fs.existsSync(path.join(run.dir, 'drive.lock')), false);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      for (const h of active) origClearTimeout.call(globalThis, h);
    }
  });

  it('超时后主进程先退出、进程组里仍有子进程存活：等整个进程组退出后才释放 drive.lock', async () => {
    if (process.platform === 'win32') return;
    const run = makeRun('timeout-group-survivor');
    const pidFile = path.join(run.dir, 'grandchild.pid');
    const lockFile = path.join(run.dir, 'drive.lock');
    // 假会话：起一个忽略 SIGTERM、3 秒后自行退出的子进程（同一进程组），自己收到 SIGTERM 就退出
    const bin = path.join(run.dir, 'group-stub.mjs');
    fs.writeFileSync(bin, [
      "import { spawn } from 'node:child_process';",
      "import fs from 'node:fs';",
      `const g = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setTimeout(() => process.exit(0), 3000);"], { stdio: 'ignore' });`,
      `fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));`,
      'setInterval(() => {}, 1000);',
    ].join('\n'));
    const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
    let gpid = null;
    let lockSeenWhileAlive = false;
    const watch = setInterval(() => {
      if (gpid === null && fs.existsSync(pidFile)) gpid = Number(fs.readFileSync(pidFile, 'utf8'));
      if (gpid !== null && alive(gpid) && !fs.existsSync(lockFile)) lockSeenWhileAlive = true;
    }, 20);
    try {
      const { state } = await driveRun(run, { features: stubFeatures(bin), timeboxMinutes: 0.01 });
      assert.equal(state.stopReason, 'timeout');
      if (gpid === null && fs.existsSync(pidFile)) gpid = Number(fs.readFileSync(pidFile, 'utf8'));
      assert.ok(gpid, '假会话应记下子进程号');
      assert.equal(alive(gpid), false, 'drive 返回时进程组里的子进程应已退出');
      assert.equal(lockSeenWhileAlive, false, '进程组里还有存活的子进程时不能释放 drive.lock');
      assert.equal(fs.existsSync(lockFile), false);
    } finally {
      clearInterval(watch);
      if (gpid && alive(gpid)) { try { process.kill(gpid, 'SIGKILL'); } catch { /* 已退出 */ } }
    }
  });
});
