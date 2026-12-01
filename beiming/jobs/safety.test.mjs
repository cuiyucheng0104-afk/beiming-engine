// 误杀误删的硬性防护：发信号只经 signalOwnedProcess，删除只经 removeInside；被测路径跑完之后旁观进程与旁观目录都还在。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRemoteJobHandler, loadQueue, openWorkspace, Scheduler } from './index.mjs';
import { processRecordAlive, registerOwnedProcess, removeInside, signalOwnedProcess } from './workspace.mjs';

const SHA_A = 'a'.repeat(40);
const RUN_ID = '20261201-090000-aaaaaaa-0c0c';
const posix = process.platform !== 'win32';

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function bystander(t, { ownGroup }) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { detached: ownGroup && posix, stdio: 'ignore' });
  child.unref();
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  return child;
}

const sourceOf = name => fs.readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');

function bodyRange(source, name) {
  const start = source.search(new RegExp(`function ${name}\\(`));
  assert.ok(start >= 0, `缺少 ${name}`);
  const next = source.slice(start + 1).search(/\n(export )?(async )?function |\n  (async )?function /);
  return [start, next < 0 ? source.length : start + 1 + next];
}

test('结构五：发信号只经 signalOwnedProcess；队列、远程派发、工作区里没有绕过它直接发信号的调用（探活的 0 号信号除外）', () => {
  for (const file of ['queue.mjs', 'remote.mjs', 'workspace.mjs']) {
    const source = sourceOf(file);
    assert.doesNotMatch(source, /\b(child|proc|subprocess)\.kill\(/, `${file}：不得直接调子进程的 kill`);
    const [start, end] = file === 'workspace.mjs' ? bodyRange(source, 'signalOwnedProcess') : [-1, -1];
    for (const match of source.matchAll(/process\.kill\(([^)]*)\)/g)) {
      const probe = /,\s*0\s*$/.test(match[1]);
      const inside = match.index > start && match.index < end;
      assert.ok(probe || inside, `${file} 第 ${source.slice(0, match.index).split('\n').length} 行直接发信号，要改走 signalOwnedProcess`);
    }
  }
});

test('结构六：删除只经 removeInside；队列、远程派发、工作区里没有绕过它的递归删除、删目录或删文件', () => {
  for (const file of ['queue.mjs', 'remote.mjs', 'workspace.mjs']) {
    const source = sourceOf(file);
    const [start, end] = file === 'workspace.mjs' ? bodyRange(source, 'removeInside') : [-1, -1];
    for (const match of source.matchAll(/fs\.(rmSync|rmdirSync|unlinkSync|rm|rmdir|unlink)\(/g)) {
      assert.ok(match.index > start && match.index < end, `${file} 第 ${source.slice(0, match.index).split('\n').length} 行直接删除，要改走 removeInside`);
    }
  }
});

test('signalOwnedProcess 拒绝 0、1、负数、本进程、没登记过的进程与本进程所在的组', () => {
  for (const target of [0, 1, -1, -5, 1.5, NaN, process.pid]) {
    assert.throws(() => signalOwnedProcess(target, 'SIGTERM', { group: true }), { code: 'jobs.signal-refused' });
  }
  const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
  try {
    assert.throws(() => signalOwnedProcess(stranger.pid, 'SIGKILL'), { code: 'jobs.signal-refused' }, '没登记过的进程不得发信号');
    assert.ok(alive(stranger.pid));
  } finally {
    stranger.kill('SIGKILL');
  }
  if (!posix) return; // Windows 没有进程组
  const probe = spawnSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' });
  const ownGroup = Number(probe.stdout.trim());
  if (!(ownGroup > 1) || ownGroup === process.pid) return; // 测试进程自己就是组长时，上面的「本进程」已覆盖
  registerOwnedProcess(ownGroup); // 就算有人把本进程所在的组登记进来，也不许按组发信号
  assert.throws(() => signalOwnedProcess(ownGroup, 'SIGTERM', { group: true }), { code: 'jobs.signal-refused' });
});

test('removeInside 只删边界之内的路径：边界本身、边界外、经符号链接逃出边界的一律拒绝', t => {
  const root = tempDir(t, 'beiming-remove-');
  const boundary = path.join(root, 'inside');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(boundary, 'keep'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'bystander.txt'), 'keep');
  assert.throws(() => removeInside(boundary, boundary, 'tree'), { code: 'contract.bad-path' });
  assert.throws(() => removeInside(boundary, outside, 'tree'), { code: 'contract.bad-path' });
  assert.throws(() => removeInside(boundary, path.join(boundary, '..', 'outside'), 'tree'), { code: 'contract.bad-path' });
  if (posix) {
    fs.symlinkSync(outside, path.join(boundary, 'escape'), 'dir');
    assert.throws(() => removeInside(boundary, path.join(boundary, 'escape', 'bystander.txt'), 'file'), { code: 'contract.bad-path' });
  }
  assert.ok(fs.existsSync(path.join(outside, 'bystander.txt')));
  removeInside(boundary, path.join(boundary, 'keep'), 'tree');
  assert.equal(fs.existsSync(path.join(boundary, 'keep')), false);
});

test('回归：作业的取消、超时收尾、进程树清理、归档后同名作业清理跑完，旁观进程与旁观目录都还在', { timeout: 60_000 }, async t => {
  const root = tempDir(t, 'beiming-bystander-');
  const sideDir = path.join(root, 'bystander');
  fs.mkdirSync(sideDir);
  fs.writeFileSync(path.join(sideDir, 'keep.txt'), 'keep');
  const sameGroup = bystander(t, { ownGroup: false });
  const ownGroup = bystander(t, { ownGroup: true });

  const workspace = openWorkspace(path.join(root, 'ws'));
  fs.writeFileSync(workspace.resolve('film.json'), JSON.stringify({
    format: 'film/3.0', id: 'demo', output: { size: [16, 16], fps: '24', frames: 2 },
    shots: [{ id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'build-script', entry: 'shots/s01.mjs', colorRef: 'scene' }],
    style: { view: { scene: 'linear', display: 'srgb' } }, predicates: { base: [] }, delivery: { master: 'test' },
  }));
  fs.writeFileSync(workspace.resolve('shots/s01.mjs'), 'export const ok = true;\n');
  workspace.commitRevision(0);
  const otherJobDir = workspace.resolve('intermediate/other-job');
  fs.mkdirSync(otherJobDir, { recursive: true });
  fs.writeFileSync(path.join(otherJobDir, 'keep.bin'), 'keep');

  // 远程命令行：收到中断后它和它起的孙进程都不理，最后整组强杀
  const cli = path.join(root, 'cli.mjs');
  fs.writeFileSync(cli, `
    import { spawn } from 'node:child_process';
    spawn(process.execPath, ['-e', "process.on('SIGINT', () => {}); setInterval(() => {}, 10000)"], { stdio: ['ignore', 'inherit', 'inherit'] });
    process.on('SIGINT', () => {});
    process.stdout.write(JSON.stringify({ ok: false, exitCode: 130, runJson: null, remote: { runId: ${JSON.stringify(RUN_ID)} } }) + '\\n');
    setInterval(() => {}, 10000);
  `);
  const queue = loadQueue(workspace.root, { settleGraceMs: 2000, handlers: {
    remote: createRemoteJobHandler({ cliPath: cli, timeoutMs: 300, reportGraceMs: 200 }),
    plain: ({ intermediateDir }) => {
      fs.writeFileSync(path.join(intermediateDir, 'partial.bin'), 'x');
      return { cost: { gpuSeconds: 1 } };
    },
  } });
  const remote = queue.enqueue({ kind: 'draft', handler: 'remote', rev: 0, payload: { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] } });
  assert.equal((await queue.runJob(remote.id)).status, 'failed');

  const first = queue.enqueue({ kind: 'draft', handler: 'plain', rev: 0 });
  await queue.runJob(first.id);
  const jobDir = path.dirname(queue.jobFile(first.id));
  fs.renameSync(jobDir, `${jobDir}.old`);
  const second = queue.enqueue({ id: first.id, kind: 'draft', handler: 'plain', rev: 0 });
  await queue.runJob(second.id);
  await queue.cancelJob(queue.enqueue({ kind: 'draft', handler: 'plain', rev: 0 }).id);
  await queue.replay(second.id);
  queue.summarizeLedger();

  assert.ok(alive(sameGroup.pid), '与测试同组的旁观进程不得被波及');
  assert.ok(alive(ownGroup.pid), '独立进程组里的旁观进程不得被波及');
  assert.equal(fs.readFileSync(path.join(sideDir, 'keep.txt'), 'utf8'), 'keep', '旁观目录不得被删');
  assert.equal(fs.readFileSync(path.join(otherJobDir, 'keep.bin'), 'utf8'), 'keep', '别的作业的中间产物不得被删');
});

// 造僵尸：外层 sh 换成不收尸的 sleep；它起的 L 用 perl 自立一个进程组，L 再起一个子进程后换成同样不收尸的 sleep。
// 杀掉 L 的子进程，它成了 L 名下的僵尸；整组杀掉，L 成了外层名下的僵尸，组里只剩僵尸。
function zombieFamily(t) {
  const outer = spawn('sh', ['-c', 'perl -e \'setpgrp(0,0); exec q(sh), q(-c), q(sleep 60 & echo $! >&2; exec sleep 600)\' & echo $!; exec sleep 900'], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => {
    for (const target of [-family.leader, family.child]) { try { process.kill(target, 'SIGKILL'); } catch {} }
    outer.kill('SIGKILL'); // 外层一走，僵尸改认收尸的进程
  });
  const family = { outer };
  const firstLine = stream => new Promise(resolve => {
    let text = '';
    stream.on('data', chunk => {
      text += chunk;
      if (text.includes('\n')) resolve(Number(text.split('\n')[0]));
    });
  });
  return Promise.all([firstLine(outer.stdout), firstLine(outer.stderr)]).then(([leader, child]) => Object.assign(family, { leader, child }));
}

const rawProbe = target => {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

test('僵尸不算活着：被杀没人收尸的进程与只剩僵尸成员的进程组都按已停判，租约能释放、重放不被拒', { skip: posix ? false : 'Windows 没有僵尸进程的概念', timeout: 30_000 }, async t => {
  const family = await zombieFamily(t);
  // 单个进程：杀掉之后成了僵尸（系统里还查得到这个号），判活按已停
  process.kill(family.child, 'SIGKILL');
  for (const end = performance.now() + 3000; performance.now() < end && processRecordAlive({ pid: family.child });) await new Promise(resolve => setTimeout(resolve, 20));
  // 前提：它真是僵尸（0 号信号还探得到）。Linux 上必然如此；别的系统可能直接查不到，那时只断言判活结果
  if (process.platform === 'linux') assert.equal(rawProbe(family.child), true, '前提：它是僵尸，0 号信号还探得到');
  assert.equal(processRecordAlive({ pid: family.child }), false, '僵尸按已停判');

  // 进程组：作业登记了这个组，抢占后组还活着，下一轮被拒、租约不放；整组杀掉只剩僵尸之后，租约释放、重放照常
  const root = tempDir(t, 'beiming-zombie-');
  const workspace = openWorkspace(path.join(root, 'ws'));
  fs.writeFileSync(workspace.resolve('film.json'), JSON.stringify({
    format: 'film/3.0', id: 'demo', output: { size: [16, 16], fps: '24', frames: 2 },
    shots: [{ id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'build-script', entry: 'shots/s01.mjs', colorRef: 'scene' }],
    style: { view: { scene: 'linear', display: 'srgb' } }, predicates: { base: [] }, delivery: { master: 'test' },
  }));
  fs.writeFileSync(workspace.resolve('shots/s01.mjs'), 'export const ok = true;\n');
  workspace.commitRevision(0);
  let calls = 0;
  let begun;
  const started = new Promise(resolve => { begun = resolve; });
  const scheduler = new Scheduler({ totalMB: 1000, previewReserveMB: 200, budgetsMB: { final: 800, draft: 600, preview: 200, verify: 100 } });
  const queue = loadQueue(workspace.root, { scheduler, handlers: {
    draft: ({ signal, registerProcess }) => {
      calls += 1;
      if (calls > 1) return { cost: { gpuSeconds: 1 } };
      registerProcess({ pid: family.leader, group: true });
      begun();
      return new Promise(resolve => signal.addEventListener('abort', () => resolve({ cost: { gpuSeconds: 12 } }), { once: true }));
    },
    final: () => ({ cost: { gpuSeconds: 1 } }),
  } });
  const job = queue.enqueue({ kind: 'draft', handler: 'draft', rev: 0 });
  const running = queue.runJob(job.id);
  await started;
  const final = queue.runJob(queue.enqueue({ kind: 'final', handler: 'final', rev: 0 }).id);
  assert.equal((await running).status, 'stopped');
  assert.throws(() => queue.replay(job.id), new RegExp(`${family.leader}`), '组还活着时不许重放');
  process.kill(-family.leader, 'SIGKILL');
  assert.equal((await final).status, 'succeeded', '组里只剩僵尸，旧轮次让出租约');
  if (process.platform === 'linux') assert.equal(rawProbe(-family.leader), true, '前提：组里还有僵尸成员，0 号信号还探得到这个组');
  assert.equal(processRecordAlive({ pid: family.leader, group: true }), false);
  assert.equal((await queue.replay(job.id)).attempt, 2, '只剩僵尸时重放不被拒');
});
