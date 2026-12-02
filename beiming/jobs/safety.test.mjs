// 误杀误删的硬性防护：发信号只经 signalOwnedProcess，删除只经 removeInside；被测路径跑完之后旁观进程与旁观目录都还在。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRemoteJobHandler, loadQueue, openWorkspace, Scheduler } from './index.mjs';
import { forgetOwnedProcess, processRecordAlive, registerOwnedProcess, removeInside, signalOwnedProcess } from './workspace.mjs';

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

// 造僵尸：直接由 perl 派生三层进程（外层 → 自立进程组的组长 L → 子进程），全程不经 sh、不 exec 切换、不调用 waitpid，
// 消除原 sh 在打印 $! 与 exec sleep 之间收到 SIGCHLD 顺手收尸的时序竞态；
// 外层阻塞监控 stdin 控制管道，测试端断开或超时退出时立即整组强杀 L 及后代，不留孤儿进程。
// 杀掉 L 的子进程，它成了 L 名下的僵尸；整组杀掉，L 成了外层名下的僵尸，组里只剩僵尸。
function zombieFamily(t) {
  const script = [
    'use Errno qw(EINTR);',
    "$SIG{CHLD} = 'DEFAULT';",
    '$| = 1;',
    'my $leader = fork(); die $! unless defined $leader;',
    'if ($leader == 0) {',
    '  open STDIN, "<", "/dev/null";',
    '  setpgrp(0, 0) or die $!;',
    '  my $child = fork(); die $! unless defined $child;',
    '  if ($child == 0) { open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null"; sleep 60 while 1; }',
    '  print "$$ $child\\n";',
    '  open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null";',
    '  sleep 60 while 1;',
    '}',
    'open STDOUT, ">", "/dev/null"; open STDERR, ">", "/dev/null";',
    'while (1) {',
    '  my $n = sysread(STDIN, my $buf, 1);',
    '  next if !defined($n) && $!{EINTR};',
    '  last if !defined($n) || $n == 0;',
    '}',
    "kill 'KILL', -$leader;",
    "kill 'KILL', $leader;",
    'exit 0;',
  ].join('\n');
  const outer = spawn('perl', ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] });
  const family = { outer };
  t.after(() => {
    try { outer.stdin.end(); } catch {}
    for (const target of [family.leader ? -family.leader : null, family.child]) {
      if (target) { try { process.kill(target, 'SIGKILL'); } catch {} }
    }
    try { outer.kill('SIGKILL'); } catch {} // 外层一走，僵尸改认收尸的进程
  });
  return new Promise((resolve, reject) => {
    let text = '', err = '', settled = false;
    outer.stderr.on('data', chunk => { err += chunk; });
    outer.stdout.on('data', chunk => {
      text += chunk;
      if (!settled && text.includes('\n')) {
        const [leader, child] = text.split('\n')[0].trim().split(/\s+/).map(Number);
        if (Number.isSafeInteger(leader) && leader > 1 && Number.isSafeInteger(child) && child > 1) {
          settled = true;
          resolve(Object.assign(family, { leader, child }));
        }
      }
    });
    outer.stdout.once('end', () => {
      if (!settled) {
        settled = true;
        reject(new Error(`造僵尸进程树未输出有效进程号：stdout=${JSON.stringify(text)} stderr=${JSON.stringify(err)}`));
      }
    });
    outer.once('error', error => {
      if (!settled) { settled = true; reject(error); }
    });
  });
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

// ---- 最后一轮：线程、二次确认、/bin/ps 与失败不缓存、登记令牌、队列关闭 ----
const workspaceApi = new URL('./workspace.mjs', import.meta.url).href;
const indexApi = new URL('./index.mjs', import.meta.url).href;
const hasCc = posix && spawnSync('cc', ['--version'], { stdio: 'ignore' }).status === 0;

test('L1 Linux 上主线程退出、工作线程还在跑的进程，stat 显示僵尸也算还活着', { skip: process.platform !== 'linux' ? '线程组领头线程的僵尸状态只在 Linux 的 /proc 上有' : !hasCc ? '容器里没有 C 编译器，造不出主线程先退出的进程' : false, timeout: 30_000 }, async t => {
  const dir = tempDir(t, 'beiming-thread-');
  fs.writeFileSync(path.join(dir, 't.c'), '#include <pthread.h>\n#include <stdio.h>\n#include <unistd.h>\nstatic void *work(void *a) { for (;;) sleep(1); return a; }\nint main(void) { pthread_t t; pthread_create(&t, 0, work, 0); printf("ready\\n"); fflush(stdout); pthread_exit(0); }\n');
  assert.equal(spawnSync('cc', ['-pthread', '-o', path.join(dir, 't'), path.join(dir, 't.c')]).status, 0);
  const child = spawn(path.join(dir, 't'), [], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
  await new Promise(resolve => child.stdout.once('data', resolve));
  const leaderState = () => fs.readFileSync(`/proc/${child.pid}/stat`, 'utf8').split(') ')[1][0];
  for (const end = performance.now() + 5000; performance.now() < end && leaderState() !== 'Z';) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(leaderState(), 'Z', '前提：主线程已退出，stat 显示 Z');
  assert.equal(processRecordAlive({ pid: child.pid }), true, '工作线程还在跑，不能按僵尸算已停');
  assert.equal(processRecordAlive({ pid: child.pid, group: true }, { wait: () => {} }), true);
});

test('L2 进程组判已停要间隔一段时间连续两次都没有活成员；第一次之后有后继进程加入组，就还算活着', { skip: posix ? false : 'Windows 没有进程组', timeout: 30_000 }, async t => {
  const family = await zombieFamily(t);
  process.kill(-family.leader, 'SIGKILL'); // 整组只剩僵尸
  for (const end = performance.now() + 3000; performance.now() < end && processRecordAlive({ pid: family.leader, group: true }, { wait: () => {} });) await new Promise(resolve => setTimeout(resolve, 20));
  const waits = [];
  let joined;
  const alive = processRecordAlive({ pid: family.leader, group: true }, { wait: ms => {
    waits.push(ms);
    // 两次确认之间，有后继进程加入了这个组
    // 后继进程不能留着测试的输出管道：标准错误不接，标准输出在子进程里改到 /dev/null，否则这次同步调用要等它退出
    const out = spawnSync('perl', ['-e', `my $p = fork(); if (!$p) { open STDOUT, '>', '/dev/null'; setpgrp(0, ${family.leader}); exec 'sleep', '600'; } print "$p\\n"; select(undef, undef, undef, 0.3);`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    joined = Number(out.stdout.trim());
  } });
  t.after(() => { try { process.kill(joined, 'SIGKILL'); } catch {} });
  assert.equal(waits.length, 1, '第一次确认没有活成员之后要隔一段再确认一次');
  assert.ok(waits[0] > 0);
  assert.equal(alive, true, '第二次看到了活成员，不算已停');
});

test('L3 macOS 上用 /bin/ps；取本进程组号第一次失败不缓存，之后照常能对自己起的组发信号', { skip: posix ? false : 'Windows 没有进程组', timeout: 30_000 }, () => {
  assert.doesNotMatch(sourceOf('workspace.mjs'), /spawnSync\('ps'/, '要用绝对路径 /bin/ps');
  const script = `
    import childProcess from 'node:child_process';
    import fs from 'node:fs';
    const ws = await import(${JSON.stringify(workspaceApi)});
    const victim = childProcess.spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { detached: true, stdio: 'ignore' });
    victim.unref();
    ws.registerOwnedProcess(victim.pid);
    // 第一次查询本进程组号失败
    const read = fs.readFileSync;
    const run = childProcess.spawnSync;
    let failOnce = true;
    fs.readFileSync = (file, ...rest) => (failOnce && file === '/proc/self/stat' ? (failOnce = false, (() => { throw Object.assign(new Error('读不到'), { code: 'EIO' }); })()) : read(file, ...rest));
    childProcess.spawnSync = (cmd, args, ...rest) => (failOnce && String(cmd).endsWith('ps') && args.includes('pgid=') ? (failOnce = false, { status: 1, stdout: '', stderr: '' }) : run(cmd, args, ...rest));
    const result = {};
    try { ws.signalOwnedProcess(victim.pid, 'SIGKILL', { group: true }); result.first = 'sent'; } catch (error) { result.first = error.code; }
    try { ws.signalOwnedProcess(victim.pid, 'SIGKILL', { group: true }); result.second = 'sent'; } catch (error) { result.second = error.code; }
    await new Promise(resolve => setTimeout(resolve, 300));
    try { process.kill(victim.pid, 0); result.victimAlive = true; process.kill(-victim.pid, 'SIGKILL'); } catch { result.victimAlive = false; }
    console.log(JSON.stringify(result));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 25_000 });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout.trim().split('\n').at(-1));
  assert.equal(result.first, 'jobs.signal-refused', '拿不到本进程组号时拒绝');
  assert.equal(result.second, 'sent', '失败不缓存，下一次查得到就照常发');
  assert.equal(result.victimAlive, false);
});

test('L4 登记按每次启动的令牌撤销：旧令牌撤不掉同号的新登记', { skip: posix ? false : '用 POSIX 信号核对', timeout: 30_000 }, async () => {
  const victim = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
  try {
    const first = registerOwnedProcess(victim.pid);
    const second = registerOwnedProcess(victim.pid); // 同号的新一次启动
    assert.notEqual(first, second);
    forgetOwnedProcess(victim.pid, first); // 旧回调来撤销
    assert.equal(signalOwnedProcess(victim.pid, 'SIGKILL'), true, '新登记还在，能发信号');
    await new Promise(resolve => victim.once('exit', resolve));
    forgetOwnedProcess(victim.pid, second);
    assert.throws(() => signalOwnedProcess(victim.pid, 'SIGKILL'), { code: 'jobs.signal-refused' });
  } finally {
    try { victim.kill('SIGKILL'); } catch {}
  }
});

test('L5 队列关闭：停掉等旧执行停下的轮询，事件循环能结束；盘上的未停记录还在，重启后的队列照样拒绝重放', { skip: posix ? false : '旁观进程组只在 POSIX 上造', timeout: 30_000 }, async t => {
  const root = tempDir(t, 'beiming-close-');
  const workspace = openWorkspace(path.join(root, 'ws'));
  fs.writeFileSync(workspace.resolve('film.json'), JSON.stringify({
    format: 'film/3.0', id: 'demo', output: { size: [16, 16], fps: '24', frames: 2 },
    shots: [{ id: 's01', in: 0, out: 2, source: 'three', host: 'page', mode: 'build-script', entry: 'shots/s01.mjs', colorRef: 'scene' }],
    style: { view: { scene: 'linear', display: 'srgb' } }, predicates: { base: [] }, delivery: { master: 'test' },
  }));
  fs.writeFileSync(workspace.resolve('shots/s01.mjs'), 'export const ok = true;\n');
  workspace.commitRevision(0);
  const pidFile = path.join(root, 'group.pid');
  const script = `
    import { spawn } from 'node:child_process';
    import fs from 'node:fs';
    import { loadQueue } from ${JSON.stringify(indexApi)};
    const [rootDir, pidFile] = process.argv.slice(1);
    const queue = loadQueue(rootDir, { handlers: { draft: ({ registerProcess }) => {
      const group = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { detached: true, stdio: 'ignore' });
      group.unref();
      fs.writeFileSync(pidFile, String(group.pid));
      registerProcess({ pid: group.pid, group: true });
      return { cost: { gpuSeconds: 1 } };
    } } });
    const job = queue.enqueue({ id: 'held', kind: 'draft', rev: 0 });
    await queue.runJob(job.id);
    queue.close(); // 旧执行登记的进程组还在跑：不关的话，等它停下的轮询会让这个进程一直退不出去
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, workspace.root, pidFile], { encoding: 'utf8', timeout: 15_000 });
  const group = Number(fs.readFileSync(pidFile, 'utf8'));
  t.after(() => { try { process.kill(-group, 'SIGKILL'); } catch {} });
  assert.equal(child.error?.code, undefined, '关闭之后进程应能自然退出');
  assert.equal(child.status, 0, child.stderr);
  const restarted = loadQueue(workspace.root, { handlers: { draft: () => ({}) } });
  const saved = restarted.getJob('held');
  assert.ok(saved.events.find(event => event.type === 'running').processes.some(record => record.pid === group), '未停记录留在盘上');
  assert.throws(() => restarted.replay('held'), new RegExp(`${group}`), '重启后的队列照样拒绝重放');
  process.kill(-group, 'SIGKILL');
});
