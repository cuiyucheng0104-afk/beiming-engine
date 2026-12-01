import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createRemoteJobHandler,
  dispatchRemoteJob,
  loadQueue,
  openWorkspace,
  planRemoteDispatch,
  verifyRemoteArtifacts,
} from './index.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const sha256 = data => createHash('sha256').update(data).digest('hex');

function makeTempDir(t, prefix = 'beiming-remote-job-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeWorkspace(t) {
  const root = makeTempDir(t, 'beiming-remote-ws-');
  const workspace = openWorkspace(root);
  const film = {
    format: 'film/3.0',
    id: 'demo',
    output: { size: [16, 16], fps: '24', frames: 2 },
    shots: [{
      id: 's01', in: 0, out: 2, source: 'three', host: 'page',
      mode: 'build-script', entry: 'shots/s01.mjs', colorRef: 'scene',
    }],
    style: { view: { scene: 'linear', display: 'srgb' } },
    predicates: { base: [] },
    delivery: { master: 'test' },
  };
  fs.writeFileSync(workspace.resolve('film.json'), JSON.stringify(film));
  fs.writeFileSync(workspace.resolve('shots/s01.mjs'), 'export const ok = true;\n');
  workspace.commitRevision(0);
  return workspace;
}

function writeArtifactSet(root, entries) {
  const files = [];
  for (const [rel, content] of entries) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
    fs.writeFileSync(abs, buf);
    files.push({ path: rel, size: buf.length, sha256: sha256(buf) });
  }
  return files;
}

test('planRemoteDispatch：生成精确 argv 且不做 shell 拼接，完整保留参数原貌', () => {
  const plan = planRemoteDispatch({
    machine: 'rtx-5090.lab',
    commit: SHA_A,
    command: ['node', 'tools/film/cli.mjs', 'build', 'films/demo', '--note', 'hello world; rm -rf /'],
    fetch: ['out/master.mp4', 'out/sub/report.json'],
    dest: 'out/remote/custom',
    setup: false,
    wait: 30,
    keep: true,
    cliPath: 'fake-cli.mjs',
  });
  assert.equal(plan.protocol, 'remote-dispatch/0.1');
  assert.equal(plan.machine, 'rtx-5090.lab');
  assert.equal(plan.commit, SHA_A);
  assert.equal(plan.cliPath, 'fake-cli.mjs');
  assert.deepEqual(plan.args, [
    'run', 'rtx-5090.lab',
    '--commit', SHA_A,
    '--json',
    '--no-setup',
    '--wait', '30',
    '--keep',
    '--dest', 'out/remote/custom',
    '--fetch', 'out/master.mp4',
    '--fetch', 'out/sub/report.json',
    '--',
    'node', 'tools/film/cli.mjs', 'build', 'films/demo', '--note', 'hello world; rm -rf /',
  ]);
});

test('planRemoteDispatch：拒绝非法机器名、非 40 位 hex commit、非法 command 与不安全 fetch 路径', () => {
  const base = { machine: 'rtx', commit: SHA_A, command: ['node', '-v'] };

  for (const badMachine of ['', '-rtx', 'rtx host', 'rtx\n1', 'a'.repeat(65), 123, 'CON', 'nul', 'COM1', 'lpt1', 'box.']) {
    assert.throws(() => planRemoteDispatch({ ...base, machine: badMachine }), { code: 'usage.bad-argument' });
  }
  for (const badSsh of ['-oProxyCommand=id', '-Jjump', 'user host', 'user\thost', '']) {
    assert.throws(() => planRemoteDispatch({ ...base, ssh: badSsh }), { code: 'usage.bad-argument' });
  }
  for (const badCommit of ['', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'g'.repeat(40), 'HEAD']) {
    assert.throws(() => planRemoteDispatch({ ...base, commit: badCommit }), { code: 'usage.bad-argument' });
  }
  for (const badCommand of [[], [''], ['node', 'a\0b'], 'node -v', [123]]) {
    assert.throws(() => planRemoteDispatch({ ...base, command: badCommand }), { code: 'usage.bad-argument' });
  }
  const sparse = new Array(2);
  sparse[0] = 'node';
  assert.throws(() => planRemoteDispatch({ ...base, command: sparse }), { code: 'usage.bad-argument' });

  for (const badFetch of [
    ['/etc/passwd'],
    [['X', ':/secret.txt'].join('')],
    ['../outside.txt'],
    ['out/../outside.txt'],
    ['.'],
    ['out/./a.txt'],
    ['out\\a.txt'],
    ['out/a\x00.txt'],
    ['out/a\n.txt'],
    ['CON'],
    ['out/nul.txt'],
    ['out/COM1.json'],
    ['out/lpt1'],
    ['out/trailing.'],
    ['out/trailing '],
    ['out/a.txt', 'out/A.txt'],
  ]) {
    assert.throws(() => planRemoteDispatch({ ...base, fetch: badFetch }), { code: 'contract.bad-path' });
  }

  for (const badOpt of [{ wait: -1 }, { wait: NaN }, { setup: 'no' }, { keep: 1 }, { transport: 'ftp' }, { shell: 'cmd' }]) {
    assert.throws(() => planRemoteDispatch({ ...base, ...badOpt }), { code: 'usage.bad-argument' });
  }
});

test('verifyRemoteArtifacts：磁盘逐文件重算 SHA-256，拦截篡改、缺件、越界与符号链接', t => {
  const root = makeTempDir(t, 'beiming-verify-');
  const files = writeArtifactSet(root, [
    ['delivery/master.mp4', Buffer.from('video-bytes-0123456789')],
    ['delivery/report.json', '{"ok":true}\n'],
  ]);
  const manifest = {
    schemaVersion: 1,
    runId: '20261130-120000-aaaaaaa-1111',
    sha: SHA_A,
    files,
    fetchProblems: [],
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [{ path: 'delivery/master.mp4', kind: 'master', sha256: files[0].sha256 }],
    },
  };

  const ok = verifyRemoteArtifacts(manifest, root);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.verified.length, 2);
  assert.equal(ok.verified[0].kind, 'master');
  assert.equal(ok.verified[0].sha256, files[0].sha256);

  // 内容篡改（同长度）
  const mp4 = path.join(root, 'delivery', 'master.mp4');
  fs.writeFileSync(mp4, Buffer.from('VIDEO-bytes-0123456789'));
  const tampered = verifyRemoteArtifacts(manifest, root);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.problems.some(p => p.path === 'delivery/master.mp4' && p.code === 'sha256-mismatch'));
  assert.throws(() => verifyRemoteArtifacts(manifest, root, { throwOnError: true }), { code: 'remote.artifact-integrity' });

  // 尺寸变更
  fs.writeFileSync(mp4, Buffer.from('short'));
  const wrongSize = verifyRemoteArtifacts(manifest, root);
  assert.equal(wrongSize.ok, false);
  assert.ok(wrongSize.problems.some(p => p.path === 'delivery/master.mp4' && p.code === 'size-mismatch'));

  // 缺件
  fs.rmSync(mp4);
  const missing = verifyRemoteArtifacts(manifest, root);
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.some(p => p.path === 'delivery/master.mp4' && p.code === 'missing'));

  // 越界清单路径
  const escaped = verifyRemoteArtifacts({ ...manifest, files: [{ path: '../outside.txt', size: 1, sha256: sha256('x') }] }, root);
  assert.equal(escaped.ok, false);
  assert.ok(escaped.problems.some(p => p.code === 'bad-path'));

  // manifest 自带 fetchProblems
  fs.writeFileSync(mp4, Buffer.from('video-bytes-0123456789'));
  const withFetchProblems = verifyRemoteArtifacts({ ...manifest, fetchProblems: ['partial'] }, root);
  assert.equal(withFetchProblems.ok, false);
  assert.ok(withFetchProblems.problems.some(p => p.code === 'fetch-problems'));

  // 符号链接文件与中间目录符号链接（POSIX）
  if (process.platform !== 'win32') {
    const outside = path.join(makeTempDir(t, 'beiming-outside-'), 'real.mp4');
    fs.writeFileSync(outside, Buffer.from('video-bytes-0123456789'));
    fs.rmSync(mp4);
    fs.symlinkSync(outside, mp4);
    const symFile = verifyRemoteArtifacts(manifest, root);
    assert.equal(symFile.ok, false);
    assert.ok(symFile.problems.some(p => p.path === 'delivery/master.mp4' && p.code === 'symlink'));

    // 中间目录符号链接
    const linkDirRoot = makeTempDir(t, 'beiming-symdir-');
    const targetDir = makeTempDir(t, 'beiming-symdir-target-');
    fs.writeFileSync(path.join(targetDir, 'master.mp4'), Buffer.from('video-bytes-0123456789'));
    fs.symlinkSync(targetDir, path.join(linkDirRoot, 'delivery'));
    const symDir = verifyRemoteArtifacts({ ...manifest, files: [files[0]] }, linkDirRoot);
    assert.equal(symDir.ok, false);
    assert.ok(symDir.problems.some(p => p.path === 'delivery/master.mp4' && p.code === 'symlink'));
  }
});

test('dispatchRemoteJob：注入 runner 正常完成、验证磁盘哈希并汇总远端成本；CLI 子进程模式同样工作', async t => {
  const dir = makeTempDir(t, 'beiming-dispatch-');
  const artifactRoot = path.join(dir, 'artifacts');
  const files = writeArtifactSet(artifactRoot, [['out/render.mp4', 'fake-mp4-payload']]);
  const manifestPath = path.join(dir, 'run.json');
  const runId = '20261130-120001-aaaaaaa-1234';
  const manifest = {
    schemaVersion: 1,
    runId,
    sha: SHA_A,
    command: ['node', 'render.mjs'],
    exitCode: 0,
    error: null,
    machine: { hostname: 'secret-host.internal', platform: 'linux', arch: 'x64' },
    transport: 'ssh',
    files,
    fetchProblems: [],
    timing: { checkout: 0.2, command: 4.5, total: 5.0 },
    wallSeconds: 5.2,
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [{ path: 'out/render.mp4', kind: 'master', sha256: files[0].sha256 }],
      cost: { gpuSeconds: 3.75, renderedFrames: 48, deliveredFrames: 48, tokensByTier: { sonnet: 900 } },
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  let seenPlan = null;
  const res = await dispatchRemoteJob(
    { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], fetch: ['out/render.mp4'], dest: artifactRoot },
    {
      runner: async plan => {
        seenPlan = plan;
        return { ok: true, exitCode: 0, runJson: manifestPath, remote: { runId, machine: manifest.machine, timing: manifest.timing } };
      },
    },
  );
  assert.equal(seenPlan.machine, 'rtx');
  assert.equal(res.ok, true);
  assert.equal(res.runId, runId);
  assert.equal(res.sha, SHA_A);
  assert.equal(res.machine, 'rtx');
  assert.equal(res.outputs.length, 1);
  assert.equal(res.outputs[0].sha256, files[0].sha256);
  assert.equal(res.cost.wallMs, 5200);
  assert.equal(res.cost.gpuSeconds, 3.75);
  assert.equal(res.cost.renderedFrames, 48);
  assert.equal(res.cost.deliveredFrames, 48);
  assert.deepEqual(res.cost.tokensByTier, { sonnet: 900 });
  assert.doesNotMatch(JSON.stringify(res), /secret-host\.internal/);

  // 真实 spawn cliPath（临时伪 CLI 脚本，不跨出 beiming/ 导入旧目录）
  const fakeCli = path.join(dir, 'fake-remote-cli.mjs');
  fs.writeFileSync(fakeCli, `
    import fs from 'node:fs';
    const args = process.argv.slice(2);
    const destIdx = args.indexOf('--dest');
    const dest = args[destIdx + 1];
    fs.writeFileSync(${JSON.stringify(path.join(dir, 'captured-argv.json'))}, JSON.stringify(args));
    process.stdout.write(JSON.stringify({
      schemaVersion: 1, ok: true, exitCode: 0, command: 'remote run', error: null,
      outputs: [], runJson: ${JSON.stringify(manifestPath)}, warnings: [],
      remote: { runId: ${JSON.stringify(runId)}, timing: { total: 5.0 } }
    }) + '\\n');
  `);
  const viaCli = await dispatchRemoteJob({
    machine: 'rtx',
    commit: SHA_A,
    command: ['node', 'render.mjs'],
    fetch: ['out/render.mp4'],
    dest: artifactRoot,
    cliPath: fakeCli,
  });
  assert.equal(viaCli.ok, true);
  assert.equal(viaCli.runId, runId);
  const captured = JSON.parse(fs.readFileSync(path.join(dir, 'captured-argv.json'), 'utf8'));
  assert.equal(captured[0], 'run');
  assert.equal(captured[1], 'rtx');
  assert.ok(captured.includes('--json'));

  // 缺少 runner 且缺少 cliPath 抛 usage.bad-argument
  await assert.rejects(
    () => dispatchRemoteJob({ machine: 'rtx', commit: SHA_A, command: ['node', '-v'] }),
    { code: 'usage.bad-argument' },
  );

  // 提交号不符抛 remote.commit-mismatch
  const wrongCommitManifest = path.join(dir, 'wrong-sha.json');
  fs.writeFileSync(wrongCommitManifest, JSON.stringify({ ...manifest, sha: SHA_B }));
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], dest: artifactRoot },
      { runner: async () => ({ ok: true, exitCode: 0, runJson: wrongCommitManifest }) },
    ),
    { code: 'remote.commit-mismatch' },
  );

  // 声明取回但远端未返回该产物时抛 remote.missing-fetch
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], fetch: ['out/missing.mp4'], dest: artifactRoot },
      { runner: async () => ({ ok: true, exitCode: 0, runJson: manifestPath }) },
    ),
    { code: 'remote.missing-fetch' },
  );
});

test('createRemoteJobHandler 接入 A7 queue.mjs：成功写账本、失败透传成本、哈希篡改判失败并记账、payload 无法关闭核验', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-queue-remote-');
  const artifactRoot = path.join(dir, 'out');
  const files = writeArtifactSet(artifactRoot, [['deliver/clip.mp4', 'deterministic-video-bytes']]);
  const runId = '20261130-120002-aaaaaaa-5678';
  const manifestPath = path.join(dir, `${runId}.json`);
  const baseManifest = {
    schemaVersion: 1,
    runId,
    sha: SHA_A,
    command: ['node', 'render.mjs'],
    exitCode: 0,
    error: null,
    machine: { hostname: 'private-gpu-node', platform: 'linux', arch: 'x64' },
    transport: 'ssh',
    files,
    fetchProblems: [],
    wallSeconds: 12.5,
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [{ path: 'deliver/clip.mp4', kind: 'master', sha256: files[0].sha256 }],
      cost: { gpuSeconds: 9.25, renderedFrames: 120, deliveredFrames: 120, tokensByTier: { haiku: 400 } },
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(baseManifest));

  let mode = 'ok';
  const queue = loadQueue(workspace.root, {
    handlers: {
      remote: createRemoteJobHandler({
        dest: artifactRoot,
        runner: async () => {
          if (mode === 'ok') {
            return { ok: true, exitCode: 0, runJson: manifestPath };
          }
          if (mode === 'no-gpu') {
            const noGpuPath = path.join(dir, 'no-gpu.json');
            fs.writeFileSync(noGpuPath, JSON.stringify({
              ...baseManifest,
              envelope: { ok: true, exitCode: 0, outputs: baseManifest.envelope.outputs },
            }));
            return { ok: true, exitCode: 0, runJson: noGpuPath };
          }
          if (mode === 'remote-fail') {
            const failPath = path.join(dir, 'fail.json');
            fs.writeFileSync(failPath, JSON.stringify({
              ...baseManifest,
              exitCode: 6,
              wallSeconds: 3.5,
              envelope: { ok: false, exitCode: 6, error: { code: 'render.oom', message: '显存不足' }, cost: { gpuSeconds: 2.0, renderedFrames: 10, deliveredFrames: 0 } },
            }));
            return { ok: false, exitCode: 6, runJson: failPath, error: { code: 'render.oom', message: '显存不足' } };
          }
          // tamper：写坏磁盘产物，且故意测试 payload 传 verify: false 也关不掉校验
          fs.writeFileSync(path.join(artifactRoot, 'deliver', 'clip.mp4'), 'corrupted-video-bytes-xxx');
          return { ok: true, exitCode: 0, runJson: manifestPath };
        },
      }),
    },
  });

  // 1) 成功：进终态并把远端成本写进 ledger.jsonl
  const j1 = queue.enqueue({
    kind: 'draft',
    handler: 'remote',
    rev: 0,
    payload: { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], fetch: ['deliver/clip.mp4'] },
  });
  const done1 = await queue.runJob(j1.id);
  assert.equal(done1.status, 'succeeded');
  assert.equal(done1.result.ok, true);
  assert.equal(done1.result.runId, runId);
  assert.equal(done1.result.outputs[0].sha256, files[0].sha256);

  // 2) 未回报 gpuSeconds：诚实记 gpuKnown: false
  mode = 'no-gpu';
  const j2 = queue.enqueue({
    kind: 'draft',
    handler: 'remote',
    rev: 0,
    payload: { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], fetch: ['deliver/clip.mp4'] },
  });
  const done2 = await queue.runJob(j2.id);
  assert.equal(done2.status, 'succeeded');

  // 3) 远端非 0 退出：作业失败且远端成本照常记入账本
  mode = 'remote-fail';
  const j3 = queue.enqueue({
    kind: 'draft',
    handler: 'remote',
    rev: 0,
    payload: { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'] },
  });
  const done3 = await queue.runJob(j3.id);
  assert.equal(done3.status, 'failed');
  assert.match(done3.error, /显存不足|6/);

  // 4) 磁盘产物哈希不符，且 payload 试图传 verify: false 仍必须拦截判失败
  mode = 'tamper';
  const j4 = queue.enqueue({
    kind: 'draft',
    handler: 'remote',
    rev: 0,
    payload: { machine: 'rtx', commit: SHA_A, command: ['node', 'render.mjs'], fetch: ['deliver/clip.mp4'], verify: false },
  });
  const done4 = await queue.runJob(j4.id);
  assert.equal(done4.status, 'failed');
  assert.match(done4.error, /SHA-256|sha256|校验|不一致/i);

  const ledger = queue.readLedger();
  assert.equal(ledger.length, 4);
  assert.equal(ledger[0].status, 'succeeded');
  assert.equal(ledger[0].wallMs, 12500);
  assert.equal(ledger[0].gpuSeconds, 9.25);
  assert.equal(ledger[0].gpuKnown, true);
  assert.equal(ledger[0].renderedFrames, 120);
  assert.equal(ledger[0].deliveredFrames, 120);
  assert.equal(ledger[0].tokensByTier.haiku, 400);

  assert.equal(ledger[1].status, 'succeeded');
  assert.equal(ledger[1].gpuKnown, false);
  assert.equal(ledger[1].gpuSeconds, 0);

  assert.equal(ledger[2].status, 'failed');
  assert.equal(ledger[2].wallMs, 3500);
  assert.equal(ledger[2].gpuSeconds, 2);
  assert.equal(ledger[2].gpuKnown, true);
  assert.equal(ledger[2].renderedFrames, 10);

  assert.equal(ledger[3].status, 'failed');
  assert.equal(ledger[3].gpuSeconds, 9.25);
  assert.equal(ledger[3].gpuKnown, true);
});

test('Phase 4 安全与完整性回归：verifyRemoteArtifacts 严格选项、大小写折叠、fetched、envelope 与 fetchProblems 校验', t => {
  const root = makeTempDir(t, 'beiming-verify-p4-');
  const files = writeArtifactSet(root, [['out/master.mp4', Buffer.from('master-bytes')]]);
  const validManifest = {
    schemaVersion: 1,
    runId: '20261130-120000-aaaaaaa-1111',
    sha: SHA_A,
    files,
    fetched: [{ ...files[0], kind: 'remote-output', path: 'out/master.mp4' }],
    fetchProblems: [],
    envelope: { ok: true, exitCode: 0, outputs: [{ path: 'out/master.mp4', kind: 'master', sha256: files[0].sha256 }] },
  };
  assert.equal(verifyRemoteArtifacts(validManifest, root).ok, true);

  // 1) 非普通对象 options 报 usage.bad-argument
  for (const badOpts of [null, [], 'strict', 123]) {
    assert.throws(() => verifyRemoteArtifacts(validManifest, root, badOpts), { code: 'usage.bad-argument' });
  }

  // 2) 大小写折叠绕过（out/Master.mp4 对 out/master.mp4 且不同 sha256）必拦
  const caseBypass = verifyRemoteArtifacts({
    ...validManifest,
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [{ path: 'out/Master.mp4', kind: 'master', sha256: sha256('tampered') }],
    },
  }, root);
  assert.equal(caseBypass.ok, false);
  assert.ok(caseBypass.problems.some(p => p.code === 'envelope-path-mismatch' || p.code === 'envelope-mismatch'));

  // 3) envelope.outputs 大小写重复必拦
  const dupOut = verifyRemoteArtifacts({
    ...validManifest,
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [
        { path: 'out/master.mp4', kind: 'master', sha256: files[0].sha256 },
        { path: 'out/MASTER.MP4', kind: 'master', sha256: files[0].sha256 },
      ],
    },
  }, root);
  assert.equal(dupOut.ok, false);
  assert.ok(dupOut.problems.some(p => p.code === 'duplicate-output'));

  // 4) 非对象 envelope、畸形 outputs 项、非数组 fetchProblems 必拦
  assert.equal(verifyRemoteArtifacts({ ...validManifest, envelope: 'bad' }, root).ok, false);
  assert.equal(verifyRemoteArtifacts({ ...validManifest, envelope: { ok: true, exitCode: 0, outputs: [null, { path: '../x' }] } }, root).ok, false);
  assert.equal(verifyRemoteArtifacts({ ...validManifest, fetchProblems: 'failed' }, root).ok, false);

  // 5) manifest.fetched 长度或摘要不符必拦
  assert.equal(verifyRemoteArtifacts({ ...validManifest, fetched: [] }, root).ok, false);
  assert.equal(verifyRemoteArtifacts({ ...validManifest, fetched: 'bad' }, root).ok, false);
  assert.equal(verifyRemoteArtifacts({
    ...validManifest,
    fetched: [{ path: 'out/master.mp4', size: files[0].size, sha256: sha256('other'), kind: 'remote-output' }],
  }, root).ok, false);
});

test('Phase 4 安全与完整性回归：dispatchRemoteJob 拦截空 files 绕过、runId 穿越、内层失败、缺 sha、坏 manifest 与超时强杀', async t => {
  const dir = makeTempDir(t, 'beiming-dispatch-p4-');
  const artifactRoot = path.join(dir, 'artifacts');
  const files = writeArtifactSet(artifactRoot, [['out/a.txt', 'hello']]);
  const runId = '20261130-120003-aaaaaaa-2222';

  // 1) files: [] + 非空 fetch 且无 dest / 无 runId 根目录时不得静默通过
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'], fetch: ['out/a.txt'] },
      { runner: async () => ({ ok: true, exitCode: 0, manifest: { schemaVersion: 1, runId, sha: SHA_A, exitCode: 0, files: [], fetchProblems: [] } }) },
    ),
    { code: 'remote.missing-fetch' },
  );

  // 2) runId 路径穿越被拦截
  const traversalManifest = path.join(dir, 'trav.json');
  fs.writeFileSync(traversalManifest, JSON.stringify({
    schemaVersion: 1, runId: '../../../../tmp/evil', sha: SHA_A, exitCode: 0, files, fetchProblems: [],
  }));
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] },
      { runner: async () => ({ ok: true, exitCode: 0, runJson: traversalManifest }) },
    ),
    { code: 'remote.bad-manifest' },
  );

  // 3) 内层失败字段（manifest.error / manifest.envelope.ok=false / exitCode!=0 / error!=null）必判失败
  for (const badManifest of [
    { schemaVersion: 1, runId, sha: SHA_A, exitCode: 0, error: 'crash', files, fetchProblems: [] },
    { schemaVersion: 1, runId, sha: SHA_A, exitCode: 0, files, fetchProblems: [], envelope: { ok: false, exitCode: 0 } },
    { schemaVersion: 1, runId, sha: SHA_A, exitCode: 0, files, fetchProblems: [], envelope: { ok: true, exitCode: 4 } },
    { schemaVersion: 1, runId, sha: SHA_A, exitCode: 0, files, fetchProblems: [], envelope: { ok: true, exitCode: 0, error: { code: 'bad' } } },
  ]) {
    await assert.rejects(
      () => dispatchRemoteJob(
        { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'], dest: artifactRoot },
        { runner: async () => ({ ok: true, exitCode: 0, manifest: badManifest }) },
      ),
      err => Boolean(err && err.code),
    );
  }

  // 4) manifest 缺 sha 或无 manifest 时 raw.sha 不符必报 remote.commit-mismatch
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'], dest: artifactRoot },
      { runner: async () => ({ ok: true, exitCode: 0, manifest: { schemaVersion: 1, runId, exitCode: 0, files, fetchProblems: [] } }) },
    ),
    { code: 'remote.commit-mismatch' },
  );
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] },
      { runner: async () => ({ ok: true, exitCode: 0, sha: SHA_B }) },
    ),
    { code: 'remote.commit-mismatch' },
  );

  // 5) manifest JSON 不是普通对象（[] / null）必报 remote.bad-manifest
  for (const rawJson of ['[]', 'null', '"hello"']) {
    const p = path.join(dir, `nonobj-${rawJson.length}.json`);
    fs.writeFileSync(p, rawJson);
    await assert.rejects(
      () => dispatchRemoteJob(
        { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] },
        { runner: async () => ({ ok: true, exitCode: 0, runJson: p }) },
      ),
      { code: 'remote.bad-manifest' },
    );
  }

  // 6) 无 manifest 但 envelope.outputs 非空时必报 remote.missing-manifest
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] },
      { runner: async () => ({ ok: true, exitCode: 0, outputs: [{ path: 'out/a.txt', kind: 'remote-output' }] }) },
    ),
    { code: 'remote.missing-manifest' },
  );

  // 7) 子进程捕获 SIGINT 挂起并在超时前先打印 {"ok":true}：必须升级 SIGKILL 结束且判失败
  const stubbornCli = path.join(dir, 'stubborn-cli.mjs');
  fs.writeFileSync(stubbornCli, `
    process.on('SIGINT', () => {});
    process.stdout.write(JSON.stringify({ ok: true, exitCode: 0, outputs: [], runJson: null }) + '\\n');
    setInterval(() => {}, 10_000);
  `);
  await assert.rejects(
    () => dispatchRemoteJob(
      { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'], cliPath: stubbornCli },
      { timeoutMs: 120, reportGraceMs: 200 },
    ),
    err => err.code === 'remote.timeout' || err.code === 'remote.signaled',
  );
});

test('Phase 4 安全回归：createRemoteJobHandler 宿主钉死传输与目录字段，恶意 tokensByTier/frameMetas 不丢账本行', async t => {
  const workspace = makeWorkspace(t);
  const dir = makeTempDir(t, 'beiming-hostpin-');
  const hostDest = path.join(dir, 'host-dest');
  const files = writeArtifactSet(hostDest, [['out/ok.txt', 'clean']]);
  const runId = '20261130-120004-aaaaaaa-9999';
  const manifestPath = path.join(dir, `${runId}.json`);
  fs.writeFileSync(manifestPath, JSON.stringify({
    schemaVersion: 1,
    runId,
    sha: SHA_A,
    command: ['node', 'render.mjs'],
    exitCode: 0,
    error: null,
    files,
    fetchProblems: [],
    wallSeconds: 2.5,
    envelope: {
      ok: true,
      exitCode: 0,
      outputs: [{ path: 'out/ok.txt', kind: 'text', sha256: files[0].sha256 }],
      cost: {
        tokensByTier: { sonnet: 300, evilTier: 999, haiku: -5, opus: 'bad', other: 1.5 },
        frameMetas: [{ timing: { renderMs: 500 } }, { timing: { renderMs: 'NaN' } }, null],
        renderedFrames: 1,
        deliveredFrames: 1,
      },
    },
  }));

  let seenPlan = null;
  const queue = loadQueue(workspace.root, {
    handlers: {
      remote: createRemoteJobHandler({
        transport: 'ssh',
        ssh: 'trusted@workstation',
        shell: 'posix',
        root: '/srv/beiming-remote',
        dest: hostDest,
        machinesFile: '/etc/beiming/machines.json',
        verify: true,
        runner: async plan => {
          seenPlan = plan;
          return { ok: true, exitCode: 0, runJson: manifestPath };
        },
      }),
    },
  });

  const job = queue.enqueue({
    kind: 'draft',
    handler: 'remote',
    rev: 0,
    payload: {
      machine: 'rtx',
      commit: SHA_A,
      command: ['node', 'render.mjs'],
      fetch: ['out/ok.txt'],
      // 不可信 payload 试图篡改全部宿主配置与成本
      transport: 'local',
      ssh: '-oProxyCommand=id',
      shell: 'powershell',
      root: '/tmp/attacker',
      dest: '/tmp/attacker-dest',
      machinesFile: '/tmp/attacker-machines.json',
      verify: false,
      cost: { gpuSeconds: 999999, tokensByTier: { evil: 1 } },
    },
  });
  const done = await queue.runJob(job.id);
  assert.equal(done.status, 'succeeded', done.error);
  // 宿主钉死的参数原样生效，payload 篡改值全部被忽略
  assert.equal(seenPlan.dest, hostDest);
  assert.ok(seenPlan.args.includes('trusted@workstation'));
  assert.ok(seenPlan.args.includes('/srv/beiming-remote'));
  assert.ok(seenPlan.args.includes('/etc/beiming/machines.json'));
  assert.ok(!seenPlan.args.some(a => a.includes('attacker') || a.includes('ProxyCommand')));

  // 畸形 tokensByTier/frameMetas 被清洗，账本行正常落盘且无 ledgerError
  const ledger = queue.readLedger();
  assert.equal(ledger.length, 1);
  assert.equal(done.events.at(-1).ledgerError, undefined);
  assert.equal(ledger[0].tokensByTier.sonnet, 300);
  assert.equal(ledger[0].tokensByTier.haiku, 0);
  assert.equal(ledger[0].gpuKnown, true);
  assert.equal(ledger[0].gpuSeconds, 0.5);
});

const posixOnly = process.platform === 'win32'
  ? '进程组与信号只在 POSIX 上有；Windows 走 taskkill，要在真 Windows 上验'
  : false;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitFor(check, ms = 3000) {
  for (const end = performance.now() + ms; performance.now() < end;) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return check();
}

// 命令行收到中断就退出，但它起的孙进程不理中断、还拿着标准输出：只杀直接子进程的话 close 永远等不到。
function writeTreeCli(dir, { leaderOnInt }) {
  const pidFile = path.join(dir, `grandchild-${leaderOnInt}.pid`);
  const cli = path.join(dir, `tree-cli-${leaderOnInt}.mjs`);
  fs.writeFileSync(cli, `
    import { spawn } from 'node:child_process';
    import fs from 'node:fs';
    const child = spawn(process.execPath, ['-e', "process.on('SIGINT', () => {}); setInterval(() => {}, 10000)"], { stdio: ['ignore', 'inherit', 'inherit'] });
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    process.on('SIGINT', () => { ${leaderOnInt === 'exit' ? 'process.exit(130)' : ''} });
    setInterval(() => {}, 10000);
  `);
  return { cli, pidFile };
}

test('R1 命令行超时：整棵进程树都清掉，孙进程拿着管道也不会让派发卡住', { skip: posixOnly, timeout: 20_000 }, async t => {
  const dir = makeTempDir(t, 'beiming-remote-tree-');
  for (const leaderOnInt of ['exit', 'ignore']) {
    const { cli, pidFile } = writeTreeCli(dir, { leaderOnInt });
    t.after(() => {
      try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch {}
    });
    const started = performance.now();
    await assert.rejects(
      dispatchRemoteJob({ machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'], cliPath: cli },
        { timeoutMs: 300, reportGraceMs: 200 }),
      { code: 'remote.timeout' },
    );
    assert.ok(performance.now() - started < 8000, `派发应在宽限期后很快收尾（首领${leaderOnInt === 'exit' ? '收到中断就退出' : '不理中断'}）`);
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(await waitFor(() => !pidAlive(grandchild)), `孙进程 ${grandchild} 应已被清理`);
  }
});

test('R2 注入的执行函数：挂起时 timeoutMs 生效；中止之后正常返回、命令行中止后退出码 0 都不算成功', { timeout: 20_000 }, async t => {
  const dir = makeTempDir(t, 'beiming-remote-abort-');
  const spec = { machine: 'rtx', commit: SHA_A, command: ['node', 'job.mjs'] };

  // 1) 执行函数不理中止信号、永不返回：timeoutMs 到点后再等 reportGraceMs 就交回超时
  const started = performance.now();
  await assert.rejects(
    dispatchRemoteJob(spec, { runner: () => new Promise(() => {}), timeoutMs: 50, reportGraceMs: 50 }),
    { code: 'remote.timeout' },
  );
  assert.ok(performance.now() - started < 5000);

  // 2) 收到中止之后照常交回「成功」：判已取消，不当成功
  const controller = new AbortController();
  const late = dispatchRemoteJob(spec, {
    signal: controller.signal,
    reportGraceMs: 2000,
    runner: (plan, { signal }) => new Promise(resolve => {
      const done = () => resolve({ ok: true, exitCode: 0, sha: SHA_A });
      if (signal.aborted) done();
      else signal.addEventListener('abort', done, { once: true });
    }),
  });
  controller.abort('canceled');
  await assert.rejects(late, { code: 'remote.aborted' });

  // 3) 命令行收到中断后打印成功信封并以 0 退出：同样判已取消
  const cli = path.join(dir, 'ok-on-int.mjs');
  fs.writeFileSync(cli, `
    process.on('SIGINT', () => {
      process.stdout.write(JSON.stringify({ ok: true, exitCode: 0, outputs: [], runJson: null }) + '\\n', () => process.exit(0));
    });
    process.stdout.write('ready\\n');
    setInterval(() => {}, 10000);
  `);
  const cliController = new AbortController();
  const viaCli = dispatchRemoteJob({ ...spec, cliPath: cli }, { signal: cliController.signal, reportGraceMs: 2000 });
  setTimeout(() => cliController.abort('canceled'), 300);
  await assert.rejects(viaCli, { code: 'remote.aborted' });
});
