// orca.yaml、.worktreeinclude、tools/env/worktree-archive.mjs 与 tools/env/setup.mjs 共享软链只读保护的跨平台单测。
//   node --test tests/cli/orca-worktree.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml';
import { ARCHIVE_TARGETS, archiveWorktree } from '../../tools/env/worktree-archive.mjs';
import { checkNpm } from '../../tools/env/lib/checks.mjs';

const REPO = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const ARCHIVE_CLI = path.join(REPO, 'tools', 'env', 'worktree-archive.mjs');
const HAS_GIT = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }).status === 0;
const DIR_LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

const tempLinks = new Map();

function makeTempDir(t, prefix) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const links = [];
  tempLinks.set(dir, links);
  t.after(() => {
    for (const lp of links) {
      if (fs.lstatSync(lp, { throwIfNoEntry: false })?.isSymbolicLink()) removeLinkOnly(lp);
    }
    tempLinks.delete(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function linkDir(target, linkPath) {
  fs.symlinkSync(target, linkPath, DIR_LINK_TYPE);
  const parent = path.dirname(linkPath);
  if (tempLinks.has(parent)) tempLinks.get(parent).push(linkPath);
}

function removeLinkOnly(linkPath) {
  const st = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  if (!st) return;
  assert.ok(st.isSymbolicLink(), `预期为符号链接/目录联接：${linkPath}`);
  if (process.platform === 'win32') {
    try { fs.rmdirSync(linkPath); } catch { fs.unlinkSync(linkPath); }
  } else {
    fs.unlinkSync(linkPath);
  }
}

function makeDanglingDirLink(t, parentDir, name) {
  const ephemeralTarget = makeTempDir(t, 'beiming-dangling-target-');
  const linkPath = path.join(parentDir, name);
  linkDir(ephemeralTarget, linkPath);
  fs.rmSync(ephemeralTarget, { recursive: true, force: true });
  const st = fs.lstatSync(linkPath, { throwIfNoEntry: false });
  assert.ok(st && st.isSymbolicLink(), `应成功构造悬空链接：${linkPath}`);
  assert.equal(fs.existsSync(linkPath), false, `悬空链接目标不应存在：${linkPath}`);
  return { linkPath, targetPath: ephemeralTarget };
}

function git(args, cwd = REPO) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
}

function runNode(script, args, opts = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    ...opts,
  });
}

function assertNoDuplicateYamlKeys(node, trail = '$') {
  if (!node) return;
  if (isMap(node)) {
    const seen = new Set();
    for (const item of node.items) {
      if (!isPair(item)) continue;
      const key = isScalar(item.key) ? String(item.key.value) : String(item.key);
      assert.equal(seen.has(key), false, `YAML 存在重复键：${trail}.${key}`);
      seen.add(key);
      assertNoDuplicateYamlKeys(item.value, `${trail}.${key}`);
    }
  } else if (isSeq(node)) {
    node.items.forEach((child, idx) => assertNoDuplicateYamlKeys(child, `${trail}[${idx}]`));
  }
}

function makeSetupWorkspace(t) {
  const ws = makeTempDir(t, 'beiming-setup-ws-');
  for (const dir of ['tools/env', 'tools/lib', 'engine/render/lib']) {
    fs.cpSync(path.join(REPO, dir), path.join(ws, dir), { recursive: true });
  }
  for (const file of ['package.json', 'package-lock.json', 'requirements.lock']) {
    fs.copyFileSync(path.join(REPO, file), path.join(ws, file));
  }
  return { ws, setupScript: path.join(ws, 'tools', 'env', 'setup.mjs') };
}

test('orca.yaml：UTF-8 无 BOM、LF、合法 YAML 无重复键、纯跨平台 node 入口、sharedDirectories 已忽略且未入库', () => {
  const yamlPath = path.join(REPO, 'orca.yaml');
  assert.ok(fs.existsSync(yamlPath), '缺少根目录 orca.yaml');
  const buf = fs.readFileSync(yamlPath);
  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, 'orca.yaml 不得含 UTF-8 BOM');
  const text = buf.toString('utf8');
  assert.equal(text.includes('\r'), false, 'orca.yaml 必须使用 LF 换行');

  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  assert.deepEqual(doc.errors, [], `orca.yaml 解析报错：${doc.errors.map(e => e.message).join('；')}`);
  assert.deepEqual(doc.warnings, [], `orca.yaml 存在告警：${doc.warnings.map(w => w.message).join('；')}`);
  assertNoDuplicateYamlKeys(doc.contents);

  const data = doc.toJS();
  assert.deepEqual(Object.keys(data).sort(), ['scripts', 'worktree']);
  assert.deepEqual(Object.keys(data.scripts).sort(), ['archive', 'setup']);
  assert.deepEqual(Object.keys(data.worktree), ['sharedDirectories']);

  for (const [name, cmd] of Object.entries(data.scripts)) {
    assert.equal(typeof cmd, 'string', `scripts.${name} 必须是字符串`);
    assert.match(cmd, /^node\s+[A-Za-z0-9._/-]+\.mjs$/, `scripts.${name} 必须为纯跨平台 node <脚本> 调用，当前：${cmd}`);
    assert.doesNotMatch(cmd, /[;&|<>`'"$%^!()]/, `scripts.${name} 不得含 shell 或 Windows .cmd 敏感元字符`);
    const scriptRel = cmd.slice('node '.length).trim();
    assert.ok(fs.existsSync(path.join(REPO, scriptRel)), `scripts.${name} 指向的脚本不存在：${scriptRel}`);
  }
  assert.equal(data.scripts.setup, 'node tools/env/setup.mjs');
  assert.equal(data.scripts.archive, 'node tools/env/worktree-archive.mjs');

  const shared = data.worktree.sharedDirectories;
  assert.deepEqual(shared, ['node_modules', '.venv', '.cache']);
  assert.equal(new Set(shared).size, shared.length, 'sharedDirectories 不得重复');

  if (HAS_GIT) {
    for (const dir of shared) {
      // 不带尾部斜杠与带尾部斜杠均须命中：Git 对符号链接按非目录条目匹配，带尾部斜杠的 .gitignore 规则无法忽略软链
      const igLink = git(['check-ignore', '-q', dir]);
      assert.equal(igLink.status, 0, `${dir}（含符号链接形态）必须被 .gitignore 忽略`);
      const igDir = git(['check-ignore', '-q', `${dir}/`]);
      assert.equal(igDir.status, 0, `${dir}/ 必须被 .gitignore 忽略`);
      const tracked = git(['ls-files', '--', dir]);
      assert.equal(tracked.status, 0, tracked.stderr);
      assert.equal(tracked.stdout.trim(), '', `${dir} 不得有已入库文件`);
    }
  }
});

test('.worktreeinclude：UTF-8 无 BOM、LF、仅含已忽略且未入库的字面量路径，无通配符与取反', () => {
  const incPath = path.join(REPO, '.worktreeinclude');
  assert.ok(fs.existsSync(incPath), '缺少根目录 .worktreeinclude');
  const buf = fs.readFileSync(incPath);
  assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, '.worktreeinclude 不得含 UTF-8 BOM');
  const text = buf.toString('utf8');
  assert.equal(text.includes('\r'), false, '.worktreeinclude 必须使用 LF 换行');

  const entries = text
    .split('\n')
    .map(l => l.trim())
    .filter(l => l && !l.startsWith('#'));

  assert.deepEqual(entries, ['.env', '.env.local']);
  for (const entry of entries) {
    assert.doesNotMatch(entry, /[*?[\]!]/, `.worktreeinclude 条目不得含通配符或取反：${entry}`);
    assert.equal(entry.startsWith('/'), false, `不得使用绝对路径：${entry}`);
    assert.equal(entry.includes('\\'), false, `不得含反斜杠：${entry}`);
    assert.equal(entry.split('/').includes('..'), false, `不得含上级目录跳转：${entry}`);
    if (HAS_GIT) {
      const ig = git(['check-ignore', '-q', entry]);
      assert.equal(ig.status, 0, `${entry} 必须被 .gitignore 忽略`);
      const tracked = git(['ls-files', '--', entry]);
      assert.equal(tracked.status, 0, tracked.stderr);
      assert.equal(tracked.stdout.trim(), '', `${entry} 不得已被 git 跟踪`);
    }
  }
});

test('worktree-archive.mjs：CLI 契约（--help、未知参数 exit 2 + C2 信封、非法 --root）', () => {
  const help = runNode(ARCHIVE_CLI, ['--help']);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /用法/);
  assert.match(help.stdout, /退出码/);

  const badFlag = runNode(ARCHIVE_CLI, ['--no-such-flag', '--json']);
  assert.equal(badFlag.status, 2);
  const env = JSON.parse(badFlag.stdout);
  assert.equal(env.schemaVersion, 1);
  assert.equal(env.ok, false);
  assert.equal(env.exitCode, 2);
  assert.equal(env.error.code, 'usage.unknown-option');

  const missingRoot = runNode(ARCHIVE_CLI, ['--root', path.join(os.tmpdir(), `beiming-nonexistent-${process.pid}`), '--json']);
  assert.equal(missingRoot.status, 2);
  assert.equal(JSON.parse(missingRoot.stdout).error.code, 'usage.bad-value');

  const emptyRoot = runNode(ARCHIVE_CLI, ['--root', '', '--json']);
  assert.equal(emptyRoot.status, 2);
  assert.equal(JSON.parse(emptyRoot.stdout).error.code, 'usage.bad-value');
});

test('worktree-archive.mjs：清理真实 out/_previews/_site，严格保留 films/ 与共享依赖目录，--dry-run 零副作用', t => {
  const ws = makeTempDir(t, 'beiming-archive-real-');
  const write = (rel, content = 'ok\n') => {
    const full = path.join(ws, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  };

  write('out/build/frame.txt', 'temp');
  write('_previews/shot-01.txt', 'temp');
  write('_site/index.html', '<html/>');
  write('films/demo/film.json', '{"id":"demo"}');
  write('films/demo/out/final.txt', 'keep');
  write('node_modules/pkg/index.js', 'keep');
  write('.venv/bin/python', 'keep');
  write('.cache/item.bin', 'keep');

  const dry = runNode(ARCHIVE_CLI, ['--root', ws, '--dry-run', '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  const dryEnv = JSON.parse(dry.stdout);
  assert.equal(dryEnv.ok, true);
  assert.equal(dryEnv.dryRun, true);
  assert.deepEqual(dryEnv.planned, [...ARCHIVE_TARGETS]);
  assert.deepEqual(dryEnv.removed, []);
  assert.equal(fs.existsSync(path.join(ws, 'out/build/frame.txt')), true);
  assert.equal(fs.existsSync(path.join(ws, '_previews/shot-01.txt')), true);
  assert.equal(fs.existsSync(path.join(ws, '_site/index.html')), true);

  const live = runNode(ARCHIVE_CLI, ['--root', ws, '--json']);
  assert.equal(live.status, 0, live.stderr);
  const liveEnv = JSON.parse(live.stdout);
  assert.equal(liveEnv.ok, true);
  assert.equal(liveEnv.dryRun, false);
  assert.deepEqual(liveEnv.removed, [...ARCHIVE_TARGETS]);

  for (const name of ARCHIVE_TARGETS) {
    assert.equal(fs.lstatSync(path.join(ws, name), { throwIfNoEntry: false }), undefined, `${name} 应已清理`);
  }
  for (const keep of ['films/demo/film.json', 'films/demo/out/final.txt', 'node_modules/pkg/index.js', '.venv/bin/python', '.cache/item.bin']) {
    assert.equal(fs.existsSync(path.join(ws, keep)), true, `受保护路径不得被改动：${keep}`);
  }
});

test('worktree-archive.mjs：严格跳过指向外部目录的符号链接/目录联接、悬空链接与普通文件，外部目标完好无损', t => {
  const ws = makeTempDir(t, 'beiming-archive-link-ws-');
  const ext = makeTempDir(t, 'beiming-archive-link-ext-');
  const extOut = path.join(ext, 'real-out');
  fs.mkdirSync(extOut, { recursive: true });
  fs.writeFileSync(path.join(extOut, 'sentinel.txt'), 'do-not-delete\n');

  const outLink = path.join(ws, 'out');
  linkDir(extOut, outLink);
  const dangling = makeDanglingDirLink(t, ws, '_previews');
  fs.writeFileSync(path.join(ws, '_site'), 'regular-file\n');

  const res = archiveWorktree({ root: ws, dryRun: false });
  assert.deepEqual(res.removed, []);
  const byName = Object.fromEntries(res.results.map(r => [r.name, r.status]));
  assert.equal(byName.out, 'skipped-symlink');
  assert.equal(byName._previews, 'skipped-symlink');
  assert.equal(byName._site, 'skipped-non-dir');

  assert.equal(fs.lstatSync(outLink).isSymbolicLink(), true, 'out 软链本身不应被删');
  assert.equal(fs.readFileSync(path.join(extOut, 'sentinel.txt'), 'utf8'), 'do-not-delete\n', '外部目标目录内容必须完好无损');
  assert.equal(fs.lstatSync(dangling.linkPath).isSymbolicLink(), true, '悬空 _previews 软链不应被删');
  assert.equal(fs.readFileSync(path.join(ws, '_site'), 'utf8'), 'regular-file\n', '普通文件 _site 不应被删');
});

test('setup.mjs：.venv 为不一致软链/目录联接、悬空软链或带 --recreate-venv 时一律 exit 3（linked-venv）且目标完好（含 --dry-run）', t => {
  const { ws, setupScript } = makeSetupWorkspace(t);
  const ext = makeTempDir(t, 'beiming-shared-venv-');
  fs.writeFileSync(path.join(ext, 'sentinel.txt'), 'shared-venv-sentinel\n');

  const venvLink = path.join(ws, '.venv');
  linkDir(ext, venvLink);

  for (const extra of [[], ['--dry-run'], ['--recreate-venv'], ['--recreate-venv', '--dry-run']]) {
    const r = runNode(setupScript, ['--skip-npm', '--skip-browser', '--no-hooks', '--json', ...extra], { cwd: ws });
    assert.equal(r.status, 3, `参数 ${extra.join(' ')} 应 exit 3，实际 ${r.status}：\n${r.stdout}\n${r.stderr}`);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.exitCode, 3);
    assert.equal(j.error.code, 'linked-venv');
    assert.match(j.error.hint, /npm run setup/);
    assert.equal(fs.lstatSync(venvLink).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(ext, 'sentinel.txt'), 'utf8'), 'shared-venv-sentinel\n');
  }

  removeLinkOnly(venvLink);
  const dangling = makeDanglingDirLink(t, ws, '.venv');
  for (const extra of [[], ['--dry-run']]) {
    const r = runNode(setupScript, ['--skip-npm', '--skip-browser', '--no-hooks', '--json', ...extra], { cwd: ws });
    assert.equal(r.status, 3, `悬空 .venv（${extra.join(' ')}）应 exit 3，实际 ${r.status}：\n${r.stdout}\n${r.stderr}`);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.exitCode, 3);
    assert.equal(j.error.code, 'linked-venv');
    assert.match(j.error.message, /断开的符号链接/);
    assert.equal(fs.lstatSync(dangling.linkPath).isSymbolicLink(), true);
  }

  const repoVenv = path.join(REPO, '.venv');
  if (fs.existsSync(path.join(repoVenv, '.beiming-setup.json'))) {
    const probe = runNode(path.join(REPO, 'tools', 'env', 'setup.mjs'), ['--skip-npm', '--skip-browser', '--no-hooks', '--dry-run', '--json'], { cwd: REPO });
    const repoVenvReady = probe.status === 0 && JSON.parse(probe.stdout).steps?.find(s => s.id === 'python')?.status === 'skipped';
    if (repoVenvReady) {
      removeLinkOnly(dangling.linkPath);
      linkDir(repoVenv, venvLink);
      for (const extra of [[], ['--dry-run']]) {
        const r = runNode(setupScript, ['--skip-npm', '--skip-browser', '--no-hooks', '--json', ...extra], { cwd: ws });
        assert.equal(r.status, 0, `一致共享 .venv（${extra.join(' ')}）应幂等跳过：\n${r.stdout}\n${r.stderr}`);
        const j = JSON.parse(r.stdout);
        assert.equal(j.ok, true);
        assert.equal(j.steps.find(s => s.id === 'python')?.status, 'skipped');
      }
      const rec = runNode(setupScript, ['--skip-npm', '--skip-browser', '--no-hooks', '--recreate-venv', '--json'], { cwd: ws });
      assert.equal(rec.status, 3, `一致共享 .venv 带 --recreate-venv 必须拒绝改动：\n${rec.stdout}\n${rec.stderr}`);
      assert.equal(JSON.parse(rec.stdout).error.code, 'linked-venv');
      assert.equal(fs.existsSync(path.join(repoVenv, '.beiming-setup.json')), true, '共享 .venv 目标必须完好无损');
    }
  }
});

test('setup.mjs：node_modules 为不一致软链/目录联接或悬空软链时 exit 3（linked-node-modules），一致共享软链幂等跳过', t => {
  const { ws, setupScript } = makeSetupWorkspace(t);
  const ext = makeTempDir(t, 'beiming-shared-nm-');
  fs.writeFileSync(path.join(ext, 'sentinel.txt'), 'shared-nm-sentinel\n');

  const nmLink = path.join(ws, 'node_modules');
  linkDir(ext, nmLink);

  for (const extra of [[], ['--dry-run']]) {
    const r = runNode(setupScript, ['--skip-browser', '--skip-python', '--no-hooks', '--json', ...extra], { cwd: ws });
    assert.equal(r.status, 3, `不一致 node_modules（${extra.join(' ')}）应 exit 3，实际 ${r.status}：\n${r.stdout}\n${r.stderr}`);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.exitCode, 3);
    assert.equal(j.error.code, 'linked-node-modules');
    assert.equal(fs.lstatSync(nmLink).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(ext, 'sentinel.txt'), 'utf8'), 'shared-nm-sentinel\n');
  }

  removeLinkOnly(nmLink);
  const dangling = makeDanglingDirLink(t, ws, 'node_modules');
  for (const extra of [[], ['--dry-run']]) {
    const r = runNode(setupScript, ['--skip-browser', '--skip-python', '--no-hooks', '--json', ...extra], { cwd: ws });
    assert.equal(r.status, 3, `悬空 node_modules（${extra.join(' ')}）应 exit 3，实际 ${r.status}：\n${r.stdout}\n${r.stderr}`);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.equal(j.exitCode, 3);
    assert.equal(j.error.code, 'linked-node-modules');
    assert.match(j.error.message, /断开的符号链接/);
    assert.equal(fs.lstatSync(dangling.linkPath).isSymbolicLink(), true);
  }

  if (checkNpm(REPO).ok) {
    removeLinkOnly(dangling.linkPath);
    linkDir(path.join(REPO, 'node_modules'), nmLink);
    for (const extra of [[], ['--dry-run']]) {
      const r = runNode(setupScript, ['--skip-browser', '--skip-python', '--no-hooks', '--json', ...extra], { cwd: ws });
      assert.equal(r.status, 0, `一致共享 node_modules（${extra.join(' ')}）应幂等跳过：\n${r.stdout}\n${r.stderr}`);
      const j = JSON.parse(r.stdout);
      assert.equal(j.ok, true);
      assert.equal(j.steps.find(s => s.id === 'npm')?.status, 'skipped');
    }
  }
});
