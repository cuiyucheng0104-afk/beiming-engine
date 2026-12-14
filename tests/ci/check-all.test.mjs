// tools/check-all.mjs：步骤的选择与别名、阻塞与只报告、退出码按最重的取（附录 C1）、--json 信封（C2）、
// 必需工具缺失时报环境问题、内置语法检查（JS / JSON / Python / sh）只查仓库自己的文件。
// 夹具是临时目录里的小仓库，里面的 repo-check、c-styles 等都是几行的替身脚本，用退出码模拟各种结果。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { makeRepo, runNode, CHECK_ALL, python, WIN } from './helpers.mjs';

const CHANGELOG = '# 更新日志\n\n## [Unreleased]\n\n### Added\n\n- 一条\n\n[Unreleased]: https://example.com\n';
const exitWith = (code, line) => `console.log(${JSON.stringify(line)});\nprocess.exit(${code});\n`;
const base = (over = {}) => ({
  'tools/repo-check.mjs': exitWith(0, '✓ 0 个错误'),
  'tools/c-styles.mjs': exitWith(0, 'STYLES.md 已是最新'),
  'tools/content.mjs': exitWith(0, '内容总目录已是最新'),
  'tools/casebook.py': 'print("OK: 0 records")\n',
  'CHANGELOG.md': CHANGELOG,
  'tests/a/a.test.mjs': `import test from 'node:test';\ntest('ok', () => {});\n`,
  'engine/x.js': 'export const x = 1;\n',
  'data/ok.json': '{"a": 1}\n',
  ...over,
});
const FAST = ['--skip', 'lint'];   // lint 只报告，测试里不依赖本机有没有装 eslint / ruff
const NO_PY = python() ? [] : ['--skip', 'cases,directing'];

test('--help 只打印用法、exit 0；未知步骤 exit 2 并列出可用步骤', async () => {
  const h = await runNode(CHECK_ALL, ['--help', '--root', '/不存在的目录']);
  assert.equal(h.code, 0);
  assert.match(h.stdout, /用法：node tools\/check-all\.mjs/);
  const r = await runNode(CHECK_ALL, ['--only', 'nosuch', '--json']);
  assert.equal(r.code, 2);
  assert.equal(r.json.error.code, 'usage.bad-value');
  assert.match(r.json.error.hint, /repo、tests/);
});

test('--list：只列步骤与命令，不执行；lint 是 eslint + ruff 的别名', async () => {
  const r = await runNode(CHECK_ALL, ['--list', '--only', 'lint,repo', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.steps.map(s => [s.id, s.blocking, s.status]), [['repo', true, 'listed'], ['eslint', false, 'listed'], ['ruff', false, 'listed']]);
  assert.match(r.stderr, /node tools\/repo-check\.mjs/);
});

test('GitHub Actions 中的 --json 保持标准输出合法，普通调用仍有分组和注解', async t => {
  const { root, cleanup } = makeRepo(base({ 'tools/repo-check.mjs': exitWith(1, '仓库检查失败') }));
  t.after(cleanup);
  const env = { GITHUB_ACTIONS: 'true' };
  const args = ['--root', root, '--only', 'repo,styles'];
  const structured = await runNode(CHECK_ALL, [...args, '--json'], { env });
  assert.equal(structured.code, 1);
  assert.deepEqual(JSON.parse(structured.stdout).steps.map(step => [step.id, step.status]), [['repo', 'fail'], ['styles', 'pass']]);
  const human = await runNode(CHECK_ALL, args, { env });
  assert.equal(human.code, 1);
  assert.match(human.stdout, /::group::repo/);
  assert.match(human.stdout, /::error/);
});

test('没有归档计划及其工具时全部通过：exit 0；测试步骤带上 run-tests 的汇总', { skip: !python() && '没有 Python' }, async t => {
  const { root, cleanup } = makeRepo(base());
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, ...FAST, '--json'], { timeoutMs: 300000 });
  assert.equal(r.code, 0, r.stderr);
  const by = Object.fromEntries(r.json.steps.map(s => [s.id, s]));
  assert.deepEqual(Object.keys(by), ['repo', 'tests', 'styles', 'cases', 'content', 'directing', 'syntax', 'changelog', 'floorgate']);
  assert.equal(by.floorgate.status, 'skip', '没有 GATES.md 与 beiming/verify/floorguard.mjs 时跳过');
  for (const id of ['repo', 'tests', 'styles', 'cases', 'content', 'syntax', 'changelog']) assert.equal(by[id].status, 'pass', `${id}：${by[id].reason}`);
  assert.equal(by.directing.status, 'skip', '没有 tools/check_directing_docs.py 时跳过');
  assert.equal(by.tests.details.summary.tests, 1);
  assert.equal(by.changelog.details.unreleasedEntries, 1);
});

test('有阻塞步骤失败：exit 1，信封列出失败的步骤，--fail-fast 后面的不再运行', async t => {
  const { root, cleanup } = makeRepo(base({ 'tools/repo-check.mjs': exitWith(1, '仓库检查失败') }));
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'repo,styles', '--json']);
  assert.equal(r.code, 1);
  assert.equal(r.json.error.code, 'CHECKS_FAILED');
  assert.match(r.json.error.message, /repo（仓库规范）/);
  assert.equal(r.json.steps.find(s => s.id === 'repo').reason, '仓库检查失败');
  const ff = await runNode(CHECK_ALL, ['--root', root, '--only', 'repo,styles', '--fail-fast', '--json']);
  assert.deepEqual(ff.json.steps.map(s => s.status), ['fail', 'not-run']);
});

test('退出码取最重的：环境缺失（3）优先于契约（4）与失败（1）；子命令用法错误记成 check-all 自己的失败', async t => {
  const { root, cleanup } = makeRepo(base({
    'tools/repo-check.mjs': exitWith(4, '契约不通过'), 'tools/c-styles.mjs': exitWith(2, '用法错误'),
  }));
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'repo,styles', '--json']);
  assert.equal(r.code, 4);
  assert.deepEqual(r.json.steps.map(s => s.exitCode), [4, 1]);
  assert.match(r.json.steps[1].reason, /用法错误/);
  const missing = makeRepo(base({ 'tools/repo-check.mjs': null }));
  t.after(missing.cleanup);
  const m = await runNode(CHECK_ALL, ['--root', missing.root, '--only', 'repo,styles', '--json']);
  assert.equal(m.code, 3);
  assert.match(m.json.steps[0].reason, /缺少 tools\/repo-check\.mjs/);
});

test('语法检查：找出坏的 JS、JSON、Python、sh；不查 cases/、fixtures/、out/', { skip: !python() && '没有 Python' }, async t => {
  const { root, cleanup } = makeRepo(base({
    'engine/bad.js': 'export const = 1;\n',
    'data/bad.json': '{ 坏 }\n',
    'tools/bad.py': 'def f(:\n    pass\n',
    'tools/bad.sh': 'if then fi\n',
    'cases/old/x.js': 'export const = 1;\n',
    'tests/a/fixtures/broken.js': 'export const = 1;\n',
    'out/tmp.json': '{',
    'data/bom.json': '﻿{"ok": true}\n',
  }));
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'syntax', '--json']);
  assert.equal(r.code, 1, r.stderr);
  const files = r.json.steps[0].details.failures.map(f => f.file).sort();
  const want = ['data/bad.json', 'engine/bad.js', 'tools/bad.py', ...(WIN ? [] : ['tools/bad.sh'])].sort();
  assert.deepEqual(files.filter(f => !(WIN && f === 'tools/bad.sh')), want);
  assert.equal(r.json.steps[0].details.failures.find(f => f.file === 'tools/bad.py').line, 1);
});

test('lint 只报告：没装 eslint / ruff 时跳过并写明怎么装，不影响退出码', async t => {
  const { root, cleanup } = makeRepo(base());
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'eslint,changelog', '--json'], { env: { NODE_PATH: '' } });
  assert.equal(r.code, 0, r.stderr);
  const eslint = r.json.steps.find(s => s.id === 'eslint');
  assert.equal(eslint.blocking, false);
  assert.equal(eslint.status, 'skip');
  assert.match(eslint.reason, /devDependencies/);
});

test('更新日志不合规时 changelog 步骤失败（契约 4）', async t => {
  const { root, cleanup } = makeRepo(base({ 'CHANGELOG.md': '# 更新日志\n\n## [1.0.0]\n' }));
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'changelog', ...NO_PY, '--json']);
  assert.equal(r.code, 4);
  assert.match(r.json.steps[0].reason, /结构问题/);
});

test('--root 指向不存在的目录：exit 2', async () => {
  const r = await runNode(CHECK_ALL, ['--root', path.join('不存在', '的目录'), '--json']);
  assert.equal(r.code, 2);
});

test('语法检查：文件列表超过 64 KB 时经 stdin 传递且单环境变量不超 32767 字符上限', async t => {
  const hasPy = Boolean(python());
  const files = { 'data/ok.json': '{"ok": true}\n' };
  const dirA = 'src/module_alpha_segment_with_long_directory_name_for_syntax_stdin_check_01/sub_layer_01';
  const dirB = 'src/中文路径目录_用于验证跨分块解码不会截断多字节字符_02/sub_layer_02';
  const jsFiles = [];
  const pyFiles = [];
  for (let i = 0; i < 400; i++) {
    const id = String(i).padStart(4, '0');
    const jf1 = `${dirA}/unit_${id}.mjs`;
    const jf2 = `${dirB}/模块_${id}.mjs`;
    files[jf1] = `export const v${i} = ${i};\n`;
    files[jf2] = `export const c${i} = ${i};\n`;
    jsFiles.push(jf1, jf2);
    if (hasPy) {
      const pf1 = `${dirA}/unit_${id}.py`;
      const pf2 = `${dirB}/模块_${id}.py`;
      files[pf1] = `V_${i} = ${i}\n`;
      files[pf2] = `C_${i} = ${i}\n`;
      pyFiles.push(pf1, pf2);
    }
  }
  const badJs = `${dirB}/zzz_broken_tail.mjs`;
  files[badJs] = 'export const = 1;\n';
  jsFiles.push(badJs);
  const badPy = `${dirB}/zzz_broken_tail.py`;
  if (hasPy) {
    files[badPy] = 'def broken(:\n    pass\n';
    pyFiles.push(badPy);
  }
  assert.ok(Buffer.byteLength(JSON.stringify(jsFiles), 'utf8') > 65536, 'JS 列表需超过 64 KB');
  if (hasPy) assert.ok(Buffer.byteLength(JSON.stringify(pyFiles), 'utf8') > 65536, 'Python 列表需超过 64 KB');

  const { root, cleanup } = makeRepo(files);
  t.after(cleanup);
  const hookDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-env-guard-'));
  t.after(() => fs.rmSync(hookDir, { recursive: true, force: true }));
  const guardFile = path.join(hookDir, 'env-guard.mjs');
  const seenFile = path.join(hookDir, 'seen-env.log');
  fs.writeFileSync(guardFile, `
import { createRequire, syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
const req = createRequire(import.meta.url);
const cp = req('node:child_process');
const origSpawn = cp.spawn;
cp.spawn = function guardedSpawn(cmd, args, opts) {
  const env = opts?.env || {};
  for (const [k, v] of Object.entries(env)) {
    if (k === 'BEIMING_SYNTAX_FILES') fs.appendFileSync(process.env.BM_SEEN_ENV, k + '\\n');
    const len = String(v ?? '').length;
    if (len > 32767) {
      const err = new Error(\`spawn EINVAL: env \${k} length \${len} exceeds 32767\`);
      err.code = 'EINVAL';
      throw err;
    }
  }
  return origSpawn.call(this, cmd, args, opts);
};
syncBuiltinESMExports();
`);
  const runGuarded = args => new Promise(resolve => {
    fs.writeFileSync(seenFile, '');
    const child = spawn(process.execPath, ['--import', pathToFileURL(guardFile).href, CHECK_ALL, ...args], {
      cwd: root,
      env: { ...process.env, GITHUB_ACTIONS: '', BM_SEEN_ENV: seenFile },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    child.on('close', code => {
      let json = null;
      try { json = JSON.parse(stdout); } catch { /* ignore */ }
      resolve({ code, stdout, stderr, json, seen: fs.readFileSync(seenFile, 'utf8').trim() });
    });
  });

  const failRes = await runGuarded(['--root', root, '--only', 'syntax', '--json']);
  assert.equal(failRes.code, 1, failRes.stderr);
  const step = failRes.json.steps[0];
  assert.equal(step.details.js, jsFiles.length);
  if (hasPy) assert.equal(step.details.py, pyFiles.length);
  const wantBad = hasPy ? [badJs, badPy].sort() : [badJs];
  assert.deepEqual(step.details.failures.map(f => f.file).sort(), wantBad, JSON.stringify(step.details.failures));
  if (hasPy) assert.equal(step.details.failures.find(f => f.file === badPy).line, 1);
  assert.equal(failRes.seen, '', '不应再通过 BEIMING_SYNTAX_FILES 环境变量传递文件列表');

  // 修复尾部的坏文件后，整批大列表应全部通过
  fs.writeFileSync(path.join(root, ...badJs.split('/')), 'export const ok = 1;\n');
  if (hasPy) fs.writeFileSync(path.join(root, ...badPy.split('/')), 'OK = 1\n');
  const passRes = await runGuarded(['--root', root, '--only', 'syntax', '--json']);
  assert.equal(passRes.seen, '');
  assert.equal(passRes.code, 0, passRes.stderr);
  assert.equal(passRes.json.steps[0].status, 'pass');
  assert.equal(passRes.json.steps[0].details.js, jsFiles.length);
  if (hasPy) assert.equal(passRes.json.steps[0].details.py, pyFiles.length);
});

test('语法检查：仓库没有 JS 与 Python 文件（空列表）时正常通过', async t => {
  const { root, cleanup } = makeRepo({ 'data/only.json': '{"ok": true}\n' });
  t.after(cleanup);
  const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'syntax', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.steps[0].details, { js: 0, json: 1, py: 0, sh: 0, failures: [] });
});

test('--help 列出 BEIMING_PYTHON；显式 BEIMING_PYTHON 不可用时不静默回退', async t => {
  await t.test('--help 按 BEIMING_PYTHON → BEIMING_PY → PYTHON 顺序列出', async () => {
    const help = await runNode(CHECK_ALL, ['--help']);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /BEIMING_PYTHON.*BEIMING_PY.*PYTHON/, '--help 应按 BEIMING_PYTHON → BEIMING_PY → PYTHON 顺序列出');
  });
  await t.test('显式 BEIMING_PYTHON 不可用时不静默回退到系统 Python', async t2 => {
    const { root, cleanup } = makeRepo(base());
    t2.after(cleanup);
    const missingPy = path.join(root, 'no-such-python');
    const r = await runNode(CHECK_ALL, ['--root', root, '--only', 'cases', '--json'], {
      env: { BEIMING_PYTHON: missingPy, BEIMING_PY: '', PYTHON: '' },
    });
    assert.equal(r.code, 3, `坏 BEIMING_PYTHON 不应静默回退到系统 Python：${r.stdout}`);
    assert.match(r.json.steps[0].reason, /BEIMING_PYTHON/);
  });
});
