// B 路线仓内源码运行时构建与锁定（engine/native/runtime.mjs）：
//   · 锁文件 schemaVersion 2 绑定 packages/raea 的 40 位 git tree 哈希（无上游下载字段、无 fetch、无 BNE_ALLOW_VERSION）；
//   · computeSourceTree 计算精确 git tree 哈希（遵守 .gitignore、检出未提交改动）；
//   · resolveRuntime 严格校验：缺失 RAEA_BIN、文件不存在/不可执行、相对路径解析、源码树漂移（source-drift）、
//     构建清单缺失/过期（runtime-stale）、版本不符（runtime-version，不受 BNE_ALLOW_VERSION 绕过）、
//     可执行文件或动态库被篡改 1 字节（runtime-hash）全部 exit 3；
//   · buildRuntime 端到端（模拟 cargo / bun）：复制 sdk 时安全跳过 node_modules 与 bench/（含失效符号链接）、
//     只在仓外暂存目录执行 bun install、不碰仓库内 packages/raea/、支持 --update-lock、
//     非空非本工具构建的 --dest 拒绝覆盖（exit 2）、构建失败不留半成品临时目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  INSTALL_MARK,
  REPO_ROOT,
  assertReplaceable,
  binaryFileName,
  buildRuntime,
  bundleLibName,
  computeSourceTree,
  loadLock,
  platformKey,
  resolveRuntime,
} from '../../engine/native/runtime.mjs';
import { EXIT } from '../../engine/native/cli.mjs';

const ENTRY = fileURLToPath(new URL('../../engine/native/runtime.mjs', import.meta.url));
const sha = buf => createHash('sha256').update(buf).digest('hex');

function makeFakeBuiltRuntime({
  version = '0.1.0-checkout',
  sourceTree = 'a'.repeat(40),
  body = '#!/bin/sh\necho usage\n',
  withBundle = true,
  bundleBody = 'fake-bundle-lib',
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bne-rt-'));
  const prefix = join(dir, 'rt');
  const binDir = join(prefix, 'bin');
  const shareDir = join(prefix, 'share', 'beiming_raea');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(shareDir, { recursive: true });
  const exe = join(binDir, binaryFileName());
  writeFileSync(exe, body);
  chmodSync(exe, 0o755);
  const binSha = sha(readFileSync(exe));
  let libFile = null;
  let bundleSha = null;
  if (withBundle) {
    libFile = join(binDir, bundleLibName());
    writeFileSync(libFile, bundleBody);
    chmodSync(libFile, 0o755);
    bundleSha = sha(readFileSync(libFile));
  }
  writeFileSync(join(shareDir, 'VERSION'), `${version}\n`);
  const manifest = {
    schemaVersion: 2,
    sourceDir: 'packages/raea',
    sourceTree,
    version,
    platform: platformKey(),
    binaryName: 'beiming-raea',
    bundleLibName: withBundle ? bundleLibName() : null,
    binarySha256: binSha,
    bundleSha256: bundleSha,
    builtAt: '2026-12-07T00:00:00.000Z',
  };
  writeFileSync(join(prefix, INSTALL_MARK), JSON.stringify(manifest, null, 2) + '\n');
  return { dir, prefix, exe, libFile, binSha, bundleSha, manifest };
}

const lockFor = ({ sourceTree = 'a'.repeat(40), version = '0.1.0-checkout' } = {}) => ({
  schemaVersion: 2,
  sourceDir: 'packages/raea',
  binaryName: 'beiming-raea',
  version,
  sourceTree,
});

test('锁文件：schemaVersion 2 绑定仓内 packages/raea 源码树哈希，无上游下载与许可字段', async () => {
  const lock = await loadLock();
  assert.equal(lock.schemaVersion, 2);
  assert.equal(lock.sourceDir, 'packages/raea');
  assert.equal(lock.binaryName, 'beiming-raea');
  assert.equal(lock.version, '0.1.0-checkout');
  assert.match(lock.sourceTree, /^[0-9a-f]{40}$/);
  for (const forbidden of ['downloadBase', 'releaseUrl', 'license', 'licenseUrl', 'platforms']) {
    assert.equal(Object.prototype.hasOwnProperty.call(lock, forbidden), false, `锁文件不应再含 ${forbidden}`);
  }
  const liveTree = await computeSourceTree(REPO_ROOT, lock.sourceDir);
  assert.equal(liveTree, lock.sourceTree, 'packages/raea 实时 git tree 哈希应与 runtime.lock.json 一致');
});

test('platformKey', () => {
  assert.equal(platformKey('darwin', 'arm64'), 'macos-arm64');
  assert.equal(platformKey('win32', 'x64'), 'windows-x64');
  assert.equal(platformKey('linux', 'x64'), 'linux-x64');
});

test('computeSourceTree：计算 git tree 哈希、忽略 target/ 与 node_modules/、立刻检出未提交改动', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'bne-tree-'));
  try {
    spawnSync('git', ['init', '-q'], { cwd: repo, timeout: 30000 });
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repo, timeout: 10000 });
    spawnSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repo, timeout: 10000 });
    mkdirSync(join(repo, 'packages/raea/src'), { recursive: true });
    writeFileSync(join(repo, 'packages/raea/.gitignore'), 'target/\nnode_modules/\n');
    writeFileSync(join(repo, 'packages/raea/Cargo.toml'), '[workspace]\n');
    writeFileSync(join(repo, 'packages/raea/src/lib.rs'), 'pub fn v() -> u32 { 1 }\n');
    writeFileSync(join(repo, 'packages/raea/tool.sh'), '#!/bin/sh\necho ok\n');
    chmodSync(join(repo, 'packages/raea/tool.sh'), 0o755);
    // 被忽略目录里的文件不得影响树哈希
    mkdirSync(join(repo, 'packages/raea/target/release'), { recursive: true });
    writeFileSync(join(repo, 'packages/raea/target/release/tmp'), 'ignored');
    mkdirSync(join(repo, 'packages/raea/node_modules/x'), { recursive: true });
    writeFileSync(join(repo, 'packages/raea/node_modules/x/index.js'), 'ignored');

    const beforeCommit = await computeSourceTree(repo, 'packages/raea');
    assert.match(beforeCommit, /^[0-9a-f]{40}$/);

    spawnSync('git', ['add', '--', 'packages/raea'], { cwd: repo, timeout: 30000 });
    spawnSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo, timeout: 30000 });
    const headTree = spawnSync('git', ['rev-parse', 'HEAD:packages/raea'], { cwd: repo, encoding: 'utf8', timeout: 10000 }).stdout.trim();
    assert.equal(beforeCommit, headTree, '提交前临时索引计算的树哈希必须与提交后的 HEAD:packages/raea 完全一致');
    assert.equal(await computeSourceTree(repo, 'packages/raea'), headTree);

    // 模拟 Windows（core.filemode=false 且本地失去 +x）：即使强制走临时索引路径，也必须保留 HEAD 中的 100755 模式位
    spawnSync('git', ['config', 'core.filemode', 'false'], { cwd: repo, timeout: 10000 });
    chmodSync(join(repo, 'packages/raea/tool.sh'), 0o644);
    assert.equal(await computeSourceTree(repo, 'packages/raea'), headTree, 'core.filemode=false 下不得因缺少 +x 产生树哈希漂移');

    // 改 1 字节源码必须立即得到不同树哈希
    writeFileSync(join(repo, 'packages/raea/src/lib.rs'), 'pub fn v() -> u32 { 2 }\n');
    const afterEdit = await computeSourceTree(repo, 'packages/raea');
    assert.match(afterEdit, /^[0-9a-f]{40}$/);
    assert.notEqual(afterEdit, headTree, '未提交的源码改动必须改变 sourceTree');
    // 改回原内容后必须恢复与 HEAD 一致（即使 core.filemode=false 且工作区文件无 +x）
    writeFileSync(join(repo, 'packages/raea/src/lib.rs'), 'pub fn v() -> u32 { 1 }\n');
    assert.equal(await computeSourceTree(repo, 'packages/raea'), headTree);
    // 删除文件也必须被检出（git add --all）
    rmSync(join(repo, 'packages/raea/src/lib.rs'));
    const afterDelete = await computeSourceTree(repo, 'packages/raea');
    assert.notEqual(afterDelete, headTree, '未提交的文件删除必须改变 sourceTree');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('resolveRuntime：缺失 RAEA_BIN / 文件不存在 → exit 3，提示新构建命令且不提 fetch', async () => {
  await assert.rejects(
    resolveRuntime({ env: {}, lock: lockFor(), sourceTree: 'a'.repeat(40) }),
    e => e.exitCode === EXIT.ENV && e.code === 'env.no-runtime' && /runtime\.mjs build/.test(e.hint) && !/fetch|--accept-license/.test(e.hint),
  );
  await assert.rejects(
    resolveRuntime({ env: { RAEA_BIN: '/no/such/beiming-raea' }, lock: lockFor(), sourceTree: 'a'.repeat(40) }),
    e => e.exitCode === EXIT.ENV && e.code === 'env.bad-runtime',
  );
});

test('resolveRuntime：相对路径 RAEA_BIN 按调用者 cwd 解析成绝对路径并全量校验通过', async () => {
  const tree = 'b'.repeat(40);
  const f = makeFakeBuiltRuntime({ sourceTree: tree });
  try {
    const relBin = join('rt', 'bin', binaryFileName());
    const r = await resolveRuntime({ env: { RAEA_BIN: relBin }, cwd: f.dir, lock: lockFor({ sourceTree: tree }), sourceTree: tree });
    assert.equal(r.exe, f.exe);
    assert.equal(r.verified, true);
    assert.equal(r.sourceTree, tree);
    assert.equal(r.binarySha256, f.binSha);
    assert.equal(r.bundleSha256, f.bundleSha);
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('resolveRuntime：源码树漂移、构建过期、缺清单、版本不符（不可用 BNE_ALLOW_VERSION 绕过）、二进制或动态库被篡改 → 全部 exit 3', async () => {
  const tree = 'c'.repeat(40);
  const otherTree = 'd'.repeat(40);
  const f = makeFakeBuiltRuntime({ sourceTree: tree });
  try {
    // 1. 源码树漂移（live !== lock.sourceTree）
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockFor({ sourceTree: tree }), sourceTree: otherTree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.source-drift' && /--update-lock/.test(e.hint),
    );
    // 2. 运行时过期（lock 已更新到 otherTree，但构建清单仍是旧 tree）
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockFor({ sourceTree: otherTree }), sourceTree: otherTree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-stale' && /runtime\.mjs build/.test(e.hint),
    );
    // 3. 版本不符且 BNE_ALLOW_VERSION 不再放行
    writeFileSync(join(f.prefix, 'share', 'beiming_raea', 'VERSION'), '9.9.9\n');
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe, BNE_ALLOW_VERSION: '9.9.9' }, lock: lockFor({ sourceTree: tree }), sourceTree: tree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-version',
    );
    writeFileSync(join(f.prefix, 'share', 'beiming_raea', 'VERSION'), '0.1.0-checkout\n');
    // 4. 动态库篡改 1 字节
    writeFileSync(f.libFile, 'tampered-bundle-lib');
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockFor({ sourceTree: tree }), sourceTree: tree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-hash',
    );
    writeFileSync(f.libFile, 'fake-bundle-lib');
    // 5. 可执行文件篡改 1 字节
    writeFileSync(f.exe, '#!/bin/sh\necho tampered\n');
    chmodSync(f.exe, 0o755);
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockFor({ sourceTree: tree }), sourceTree: tree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.runtime-hash',
    );
    // 6. 缺 .beiming-runtime.json
    rmSync(join(f.prefix, INSTALL_MARK));
    await assert.rejects(
      resolveRuntime({ env: { RAEA_BIN: f.exe }, lock: lockFor({ sourceTree: tree }), sourceTree: tree }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.bad-runtime',
    );
  } finally {
    rmSync(f.dir, { recursive: true, force: true });
  }
});

test('命令行：已移除 fetch（exit 2）；status 未设 RAEA_BIN（exit 3，两行 stderr）；hash 报告实时源码树', () => {
  const env = { ...process.env };
  delete env.RAEA_BIN;
  const oldFetch = spawnSync(process.execPath, [ENTRY, 'fetch', '--json'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(oldFetch.status, EXIT.USAGE);
  assert.equal(JSON.parse(oldFetch.stdout).error.code, 'usage.bad-subcommand');

  const st = spawnSync(process.execPath, [ENTRY, 'status'], { encoding: 'utf8', env, timeout: 30000 });
  assert.equal(st.status, EXIT.ENV);
  const lines = st.stderr.trim().split('\n');
  assert.equal(lines.length, 2, st.stderr);
  assert.match(lines[0], /^错误\[env\.no-runtime\]/);
  assert.match(lines[1], /^提示：.*runtime\.mjs build/);

  const hs = spawnSync(process.execPath, [ENTRY, 'hash', '--json'], { encoding: 'utf8', env, timeout: 60000 });
  assert.equal(hs.status, 0, hs.stderr);
  const payload = JSON.parse(hs.stdout);
  assert.equal(payload.data.matchesLock, true);
  assert.match(payload.data.sourceTree, /^[0-9a-f]{40}$/);
});

test('assertReplaceable 与 buildRuntime：非空非标记目录拒绝覆盖（exit 2）；端到端模拟构建跳过失效链接并在仓外跑 bun install', async () => {
  const work = mkdtempSync(join(tmpdir(), 'bne-build-'));
  try {
    // 构造小型临时 git 仓库，含 packages/raea/Cargo.toml、sdk/{raea,react/js,react/tw} 及一条指向不存在路径的失效符号链接
    const repo = join(work, 'repo');
    mkdirSync(join(repo, 'engine/native'), { recursive: true });
    mkdirSync(join(repo, 'packages/raea/sdk/raea/bench/bevy/passes'), { recursive: true });
    mkdirSync(join(repo, 'packages/raea/sdk/react/js'), { recursive: true });
    mkdirSync(join(repo, 'packages/raea/sdk/react/tw'), { recursive: true });
    writeFileSync(join(repo, 'packages/raea/Cargo.toml'), '[workspace]\n');
    writeFileSync(join(repo, 'packages/raea/sdk/tsconfig.base.json'), '{"compilerOptions":{}}\n');
    writeFileSync(join(repo, 'packages/raea/sdk/raea/package.json'), '{"name":"beiming-raea"}\n');
    writeFileSync(join(repo, 'packages/raea/sdk/react/js/package.json'), '{"name":"react-js"}\n');
    writeFileSync(join(repo, 'packages/raea/sdk/react/tw/package.json'), '{"name":"react-tw"}\n');
    if (process.platform !== 'win32') {
      symlinkSync('../../../../../no/such/media', join(repo, 'packages/raea/sdk/raea/bench/bevy/passes/media'));
    }
    spawnSync('git', ['init', '-q'], { cwd: repo, timeout: 30000 });
    writeFileSync(join(repo, 'engine/native/runtime.lock.json'), JSON.stringify({
      schemaVersion: 2,
      sourceDir: 'packages/raea',
      binaryName: 'beiming-raea',
      version: '0.1.0-checkout',
      sourceTree: '0'.repeat(40),
    }, null, 2) + '\n');

    // --dest 保护：非空且无标记拒绝覆盖
    const userDir = join(work, 'user-files');
    mkdirSync(userDir);
    writeFileSync(join(userDir, 'KEEP.txt'), '别删');
    await assert.rejects(assertReplaceable(userDir), e => e.exitCode === EXIT.USAGE && e.code === 'usage.dest-not-empty');
    assert.equal(readFileSync(join(userDir, 'KEEP.txt'), 'utf8'), '别删');
    await assertReplaceable(join(work, 'not-yet'));

    const targetDir = join(work, 'cargo-target');
    const destDir = join(work, 'out-rt');
    const bunCalls = [];
    const mockRun = (cmd, args, opts) => {
      if (cmd === 'cargo') return { status: 0, stdout: 'cargo 1.0.0\n', stderr: '' };
      if (cmd === 'bun') return { status: 0, stdout: '1.4.5\n', stderr: '' };
      if (cmd.endsWith(binaryFileName())) return { status: 0, stdout: '0.1.0-checkout\n', stderr: '' };
      return spawnSync(cmd, args, { ...opts, encoding: 'utf8' });
    };
    const mockSpawn = async (cmd, args, opts) => {
      if (cmd === 'cargo') {
        assert.equal(opts.cwd, join(repo, 'packages/raea'));
        assert.ok(args.includes('--no-default-features'));
        const relOut = join(targetDir, 'release');
        mkdirSync(relOut, { recursive: true });
        writeFileSync(join(relOut, binaryFileName()), '#!/bin/sh\necho 0.1.0-checkout\n');
        writeFileSync(join(relOut, bundleLibName()), 'mock-bundle-dylib');
        return { code: 0, signal: null, stdout: '', stderr: '' };
      }
      if (cmd === 'bun') {
        assert.deepEqual(args, ['install', '--frozen-lockfile'], 'bun install 要按 bun.lock 原样安装，不得改写锁');
        assert.equal(opts.cwd.startsWith(repo), false, '绝不能在仓内 packages/raea/ 运行 bun install');
        bunCalls.push(opts.cwd);
        mkdirSync(join(opts.cwd, 'node_modules'), { recursive: true });
        return { code: 0, signal: null, stdout: '', stderr: '' };
      }
      throw new Error(`unexpected spawn ${cmd}`);
    };

    // bun 低于 1.4 读不了 lockfileVersion 2：构建前就拒绝（exit 3），不启动 cargo、不建目录
    const oldBun = (cmd, args, opts) => (cmd === 'bun' ? { status: 0, stdout: '1.3.11\n', stderr: '' } : mockRun(cmd, args, opts));
    await assert.rejects(
      buildRuntime({ root: repo, dest: destDir, targetDir, run: oldBun, spawnFn: mockSpawn }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.missing-program' && /1\.4/.test(e.message),
    );
    assert.equal(existsSync(destDir), false, 'bun 太旧时不得创建安装目录');

    const res = await buildRuntime({
      root: repo,
      dest: destDir,
      targetDir,
      updateLock: true,
      run: mockRun,
      spawnFn: mockSpawn,
    });

    assert.equal(res.lockUpdated, true);
    assert.equal(res.version, '0.1.0-checkout');
    assert.equal(bunCalls.length, 3, '应在暂存目录的 raea、react/js、react/tw 各执行一次 bun install');
    assert.equal(existsSync(join(repo, 'packages/raea/sdk/raea/node_modules')), false, '仓库内 packages/raea 不得被写入 node_modules');
    assert.equal(existsSync(join(destDir, 'share/beiming_raea/sdk/raea/bench')), false, '复制 SDK 时跳过 bench/（避免失效链接）');
    assert.equal(existsSync(join(destDir, INSTALL_MARK)), true);
    assert.equal(readdirSync(work).some(f => f.includes('.part-')), false, '成功后不得残留 .part 临时目录');

    // 刷新后的锁文件与构建产物可以直接通过 resolveRuntime 校验
    const updatedLock = JSON.parse(readFileSync(join(repo, 'engine/native/runtime.lock.json'), 'utf8'));
    assert.equal(updatedLock.sourceTree, res.sourceTree);
    const verified = await resolveRuntime({ env: { RAEA_BIN: res.exe }, root: repo });
    assert.equal(verified.verified, true);
    assert.equal(verified.binarySha256, res.binarySha256);
    assert.equal(verified.bundleSha256, res.bundleSha256);

    // 已有构建目录在后续 bun install 失败时必须保持原样且不残留 .part 目录
    const failSpawn = async (cmd, args, opts) => {
      if (cmd === 'cargo') return { code: 0, signal: null, stdout: '', stderr: '' };
      if (cmd === 'bun') return { code: 1, signal: null, stdout: '', stderr: 'simulated bun failure' };
      throw new Error(`unexpected ${cmd}`);
    };
    await assert.rejects(
      buildRuntime({ root: repo, dest: destDir, targetDir, run: mockRun, spawnFn: failSpawn }),
      e => e.exitCode === EXIT.ENV && e.code === 'env.bun-install',
    );
    assert.equal(existsSync(join(destDir, INSTALL_MARK)), true, '失败后旧构建目录必须原样保留');
    assert.equal(readdirSync(work).some(f => f.includes('.part-')), false, '失败后不得残留 .part 临时目录');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
