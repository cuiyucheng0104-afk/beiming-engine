// tools/check-fence.mjs（改动围栏硬门禁）的测试：在临时 git 仓库里跑真命令，覆盖通过、越界、forbidden 优先、
// --no-renames 防逃逸、未跟踪文件、子目录执行、零改动、空 fence、⏳ 占位符、行内写法、dir/ 不误伤同级、两种输入模式、反斜杠路径。
//   node --test tools/check-fence.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globToRegExp, matches, parseContract } from './check-fence.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), 'check-fence.mjs');
// 在 git 钩子里跑测试时 GIT_DIR 等会劫持子进程的 git
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(k)));
const git = (cwd, ...a) => {
  const p = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', cwd, ...a], { encoding: 'utf8', env: ENV });
  assert.equal(p.status, 0, `git ${a.join(' ')}: ${p.stderr}`);
  return p.stdout;
};
const put = (repo, rel, body = '1\n') => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), body); };
const fence = (cwd, ...args) => {
  const p = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: ENV });
  return { code: p.status, out: p.stdout + p.stderr, stdout: p.stdout };
};
/** 基线提交（tag base）里有 src/a.js、migrations/001.sql、文档.md。 */
function mkRepo(t) {
  const repo = mkdtempSync(join(tmpdir(), 'check-fence-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q');
  for (const f of ['src/a.js', 'migrations/001.sql', '文档.md']) put(repo, f);
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'tag', 'base');
  return repo;
}
const ARGS = ['--base', 'base', '--fence', 'src/', '--fence', '*.md', '--forbidden', 'migrations/', '--forbidden', 'src/*/'];

test('合法改动（已提交 + 未提交 + 中文路径 + 未跟踪）放行', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n'); git(repo, 'commit', '-q', '-am', 'in fence');
  put(repo, '文档.md', '2\n'); put(repo, 'new.md');
  const r = fence(repo, ...ARGS);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 个改动文件/);
});

test('越界文件拦截，且输出 FAILED / EXPECTED / SAW', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n'); put(repo, 'other.txt');
  const r = fence(repo, ...ARGS);
  assert.equal(r.code, 4);
  assert.match(r.out, /FAILED {3}fence\nEXPECTED .*\nSAW {6}other\.txt {2}← 不在 fence 内/);
  assert.doesNotMatch(r.out, /src\/a\.js {2}←/);
});

test('forbidden 优先于 fence（fence 的通配也匹配它）', t => {
  const repo = mkRepo(t);
  put(repo, 'migrations/说明.md');
  const r = fence(repo, ...ARGS);
  assert.equal(r.code, 4);
  assert.match(r.out, /migrations\/说明\.md {2}← forbidden: migrations\//);
});

test('把文件移出 forbidden 目录也算碰了它（--no-renames）', t => {
  const repo = mkRepo(t);
  git(repo, 'mv', 'migrations/001.sql', 'src/001.sql');
  const r = fence(repo, ...ARGS);
  assert.equal(r.code, 4);
  assert.match(r.out, /migrations\/001\.sql {2}← forbidden/);
});

test('未跟踪文件越界拦截；子目录里执行仍抓到仓库别处的未跟踪文件', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n'); put(repo, 'other.txt');
  for (const cwd of [repo, join(repo, 'src')]) {
    const r = fence(cwd, ...ARGS);
    assert.equal(r.code, 4, cwd);
    assert.match(r.out, /other\.txt/);
  }
  assert.equal(fence(repo, ...ARGS, '--repo', join(repo, 'src')).code, 4);
});

test('dir/ 只匹配目录之下，不误伤同级文件：src/*/ 禁子目录、放过 src/a.js', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n');
  assert.equal(fence(repo, ...ARGS).code, 0);
  put(repo, 'src/vendor/v.js');
  const r = fence(repo, ...ARGS);
  assert.equal(r.code, 4);
  assert.match(r.out, /src\/vendor\/v\.js {2}← forbidden: src\/\*\//);
});

test('零改动（HEAD 当 base）不能当作通过', t => {
  const repo = mkRepo(t);
  const r = fence(repo, ...ARGS.map(a => (a === 'base' ? 'HEAD' : a)));
  assert.equal(r.code, 4);
  assert.match(r.out, /0 个改动/);
});

test('空 fence、没给围栏、⏳ 占位符都拦', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n');
  for (const args of [['--base', 'base'], ['--base', 'base', '--forbidden', 'migrations/'], ['--base', 'base', '--fence', '⏳ 待填'], ['--base', 'base', '--fence', 'src/', '--fence', '⏳ 待填']]) {
    const r = fence(repo, ...args);
    assert.equal(r.code, 4, args.join(' '));
    assert.match(r.out, /FAILED {3}fence/);
  }
});

test('缺 --base 是用法错误（2），git 失败（base 不存在）退出 1', t => {
  const repo = mkRepo(t);
  assert.equal(fence(repo, '--fence', 'src/').code, 2);
  const r = fence(repo, '--base', 'no-such-ref', '--fence', 'src/');
  assert.equal(r.code, 1);
  assert.match(r.out, /FAILED {3}git merge-base/);
  assert.equal(fence(tmpdir(), '--base', 'base', '--fence', 'src/', '--repo', join(tmpdir(), 'no-such-dir-check-fence')).code, 1);
});

test('契约文件模式：块状列表通过、越界拦截；与 CLI 参数取并集', t => {
  const repo = mkRepo(t);
  const contract = join(repo, '..', `contract-${Date.now()}.yaml`);
  t.after(() => rmSync(contract, { force: true }));
  writeFileSync(contract, 'constraints:\n  fence:\n    - "src/"   # 注释\n    - \'*.md\'\n  forbidden:\n    - migrations/\n    - "src/*/"\ndone_when:\n  - "x"\n');
  put(repo, 'src/a.js', '2\n'); put(repo, '文档.md', '2\n');
  assert.equal(fence(repo, '--base', 'base', '--contract', contract).code, 0);
  put(repo, 'other.txt');
  assert.match(fence(repo, '--base', 'base', '--contract', contract).out, /other\.txt/);
  assert.equal(fence(repo, '--base', 'base', '--contract', contract, '--fence', 'other.txt').code, 0);
  assert.equal(fence(repo, '--base', 'base', '--contract', contract, '--fence', 'other.txt', '--forbidden', 'other.txt').code, 4);
});

test('契约文件：缺失、空 fence、⏳、行内列表写法都拦（行内写法不让 forbidden 静默失效）', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n');
  const dir = mkdtempSync(join(tmpdir(), 'check-fence-c-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = join(dir, 'c.yaml');
  assert.match(fence(repo, '--base', 'base', '--contract', c).out, /契约文件存在且可读/);
  const cases = {
    空: 'constraints:\n  forbidden:\n    - "x/"\n',
    占位符: 'fence:\n  - "⏳ 待填"\n',
    混合占位符: 'fence:\n  - "src/"\n  - "⏳ 待填"\n',
    行内: 'fence:\n  - "src/"\nforbidden: ["src/"]\n',
    行内fence: 'fence: [src/]\n',
  };
  for (const [name, body] of Object.entries(cases)) {
    writeFileSync(c, body);
    const r = fence(repo, '--base', 'base', '--contract', c);
    assert.equal(r.code, 4, name);
  }
  writeFileSync(c, cases.行内);
  assert.match(fence(repo, '--base', 'base', '--contract', c).out, /行内写法/);
});

test('assume-unchanged / skip-worktree 藏起来的 forbidden 改动也拦，解除后按正常规则判定', t => {
  for (const [flag, undo, label] of [['--assume-unchanged', '--no-assume-unchanged', 'assume-unchanged'], ['--skip-worktree', '--no-skip-worktree', 'skip-worktree']]) {
    const repo = mkRepo(t);
    put(repo, 'src/a.js', '2\n'); put(repo, 'migrations/001.sql', '2\n');
    git(repo, 'update-index', flag, 'migrations/001.sql');
    const r = fence(repo, ...ARGS);
    assert.equal(r.code, 4, label);
    assert.match(r.out, new RegExp(`migrations/001\\.sql {2}← ${label}`));
    assert.match(r.out, /git update-index --no-assume-unchanged/);
    git(repo, 'update-index', undo, 'migrations/001.sql');
    const r2 = fence(repo, ...ARGS);
    assert.equal(r2.code, 4, label);
    assert.match(r2.out, /migrations\/001\.sql {2}← forbidden/);
    assert.doesNotMatch(r2.out, /assume-unchanged|skip-worktree/);
    git(repo, 'checkout', '--', 'migrations/001.sql');
    assert.equal(fence(repo, ...ARGS).code, 0, label);
  }
});

test('git 输出的路径不替换反斜杠：字面文件名 docs\\evil.sh 不会被 --fence docs/ 放行', { skip: process.platform === 'win32' ? 'Windows 文件名不能含反斜杠' : false }, t => {
  const repo = mkRepo(t);
  writeFileSync(join(repo, 'docs\\evil.sh'), 'x\n');
  const r = fence(repo, '--base', 'base', '--fence', 'docs/');
  assert.equal(r.code, 4);
  assert.match(r.out, /docs\\evil\.sh {2}← 不在 fence 内/);
});

test('契约写法不对一律退出 4：键名大写或带引号、`-` 后漏空格、非法转义、非法通配', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n');
  const dir = mkdtempSync(join(tmpdir(), 'check-fence-c-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = join(dir, 'c.yaml');
  const cases = {
    大写键: ['fence:\n  - "src/"\nForbidden:\n  - "migrations/"\n', /小写无引号/],
    引号键: ['fence:\n  - "src/"\n"forbidden":\n  - "migrations/"\n', /小写无引号/],
    漏空格: ['fence:\n  - "src/"\nforbidden:\n  -"migrations/"\n', /短横后面跟空格/],
    非法转义: ['fence:\n  - "src\\a"\n', /非法转义/],
    反向区间: ['fence:\n  - "src/"\nforbidden:\n  - "x[z-a]"\n', /合法的路径模式/],
  };
  for (const [name, [body, re]] of Object.entries(cases)) {
    writeFileSync(c, body);
    const r = fence(repo, '--base', 'base', '--contract', c);
    assert.equal(r.code, 4, name);
    assert.match(r.out, re, name);
    assert.doesNotMatch(r.out, /内部错误/, name);
  }
  // CLI 参数里的非法通配同样退出 4，哪怕前面的模式已经让文件放行
  const r = fence(repo, '--base', 'base', '--fence', 'src/', '--fence', 'x[z-a]');
  assert.equal(r.code, 4);
  assert.match(r.out, /合法的路径模式/);
});

test('--json：失败时信封 ok:false、exitCode 4，成功时 data 里有改动列表', t => {
  const repo = mkRepo(t);
  put(repo, 'src/a.js', '2\n');
  const ok = JSON.parse(fence(repo, ...ARGS, '--json').stdout);
  assert.deepEqual([ok.ok, ok.data.changed], [true, ['src/a.js']]);
  put(repo, 'other.txt');
  const bad = JSON.parse(fence(repo, ...ARGS, '--json').stdout);
  assert.deepEqual([bad.ok, bad.exitCode, bad.error.code], [false, 4, 'contract.fence']);
});

test('暂存禁区改动后恢复工作区仍被拦截：含修改、新建后删工作区、已提交后暂存、去重与纯暂存合法改动', t => {
  // 场景 1：改禁区文件并暂存，随后工作区写回基线内容（HEAD 与 base 相同，另有合法改动）
  const repo1 = mkRepo(t);
  put(repo1, 'src/a.js', '2\n');
  put(repo1, 'migrations/001.sql', '2\n');
  git(repo1, 'add', 'migrations/001.sql');
  put(repo1, 'migrations/001.sql', '1\n');
  assert.equal(git(repo1, 'diff', '--name-only', 'base').trim(), 'src/a.js');
  assert.equal(git(repo1, 'diff', '--cached', '--name-only', 'base').trim(), 'migrations/001.sql');
  const r1 = fence(repo1, ...ARGS);
  assert.equal(r1.code, 4, r1.out);
  assert.match(r1.out, /migrations\/001\.sql {2}← forbidden: migrations\//);

  // 场景 2：在禁区新建文件并暂存，随后从工作区删除
  const repo2 = mkRepo(t);
  put(repo2, 'src/a.js', '2\n');
  put(repo2, 'migrations/staged-only.sql', 'select 1;\n');
  git(repo2, 'add', 'migrations/staged-only.sql');
  rmSync(join(repo2, 'migrations/staged-only.sql'));
  const r2 = fence(repo2, ...ARGS);
  assert.equal(r2.code, 4, r2.out);
  assert.match(r2.out, /migrations\/staged-only\.sql {2}← forbidden: migrations\//);

  // 场景 3：已有合法提交在 base 之上，再暂存禁区改动并恢复工作区；取消暂存后结果去重不重复计数
  const repo3 = mkRepo(t);
  put(repo3, 'src/a.js', '2\n');
  git(repo3, 'commit', '-q', '-am', 'legal commit');
  put(repo3, 'migrations/001.sql', '2\n');
  git(repo3, 'add', 'migrations/001.sql');
  put(repo3, 'migrations/001.sql', '1\n');
  const r3 = fence(repo3, ...ARGS);
  assert.equal(r3.code, 4, r3.out);
  assert.match(r3.out, /migrations\/001\.sql {2}← forbidden: migrations\//);
  git(repo3, 'reset', '-q', 'HEAD', '--', 'migrations/001.sql');
  const ok3 = JSON.parse(fence(repo3, ...ARGS, '--json').stdout);
  assert.deepEqual([ok3.ok, ok3.data.changed], [true, ['src/a.js']]);

  // 场景 4：无新提交时，只有暂存区含合法改动且工作区已恢复，也应识别出该改动并放行
  const repo4 = mkRepo(t);
  put(repo4, 'src/a.js', '2\n');
  git(repo4, 'add', 'src/a.js');
  put(repo4, 'src/a.js', '1\n');
  const ok4 = JSON.parse(fence(repo4, ...ARGS, '--json').stdout);
  assert.deepEqual([ok4.ok, ok4.data.changed], [true, ['src/a.js']]);

  // 场景 5（非 Windows）：暂存字面含反斜杠的文件名并删工作区，路径同样保持原样不被规范化绕过
  if (process.platform !== 'win32') {
    const repo5 = mkRepo(t);
    writeFileSync(join(repo5, 'docs\\evil.sh'), 'x\n');
    git(repo5, 'add', 'docs\\evil.sh');
    rmSync(join(repo5, 'docs\\evil.sh'));
    const r5 = fence(repo5, '--base', 'base', '--fence', 'docs/');
    assert.equal(r5.code, 4, r5.out);
    assert.match(r5.out, /docs\\evil\.sh {2}← 不在 fence 内/);
  }
});

// ───── 纯函数 ─────
test('matches：通配、dir/、反斜杠路径与模式规范化', () => {
  const yes = [['src/a/b.js', 'src/'], ['src/a/b.js', 'src'], ['src/a.js', 'src/*.js'], ['a/b/c.md', '*.md'], ['a/b/c.md', '**/c.md'],
    ['x1.js', 'x?.js'], ['x1.js', 'x[0-9].js'], ['x1.js', 'x[!a-z].js'], ['src/a/b.js', 'src\\'], ['src/a.js', './src/'], ['a.b', 'a.b'], ['a[1.js', 'a[1.js']];
  const no = [['src/a.js', 'src/*/'], ['pkgs/list.tsv', 'pkgs/*/'], ['srcx/a.js', 'src/'], ['src', 'src/'], ['axb', 'a.b'], ['x1.js', 'x[a-z].js'], ['x1.js', 'x[!0-9].js'], ['dir/a.js', 'src/'], ['src\\a\\b.js', 'src/']];
  for (const [f, p] of yes) assert.ok(matches(f, p), `${f} ~ ${p}`);
  for (const [f, p] of no) assert.ok(!matches(f, p), `${f} !~ ${p}`);
  assert.ok(matches('pkgs/x/list.tsv', 'pkgs/*/'));
  assert.ok(globToRegExp('a*').test('a/b'));
});

test('parseContract：双引号转义、单引号、裸项、逗号拆分、同名键并集、注释；行内写法抛错', () => {
  const c = parseContract('fence:\n  - "a\\"b/"\n  - \'c d/\'\n  - e/ # 注释\n  - "*.mp4, *.mov"\n# fence:\nforbidden:\n  - f/\nfence:\n  - g/\n');
  assert.deepEqual(c.fence, ['a"b/', 'c d/', 'e/', '*.mp4', '*.mov', 'g/']);
  assert.deepEqual(c.forbidden, ['f/']);
  assert.throws(() => parseContract('forbidden: [a/]\n'), /行内写法/);
  assert.throws(() => parseContract('fence: a/\n'), /行内写法/);
  assert.throws(() => parseContract('FENCE:\n  - a/\n'), /小写无引号/);
  assert.throws(() => parseContract("fence:\n  -'a/'\n"), /短横后面跟空格/);
  assert.deepEqual(parseContract('other:\n  -x\nfence:\n  - a/\n'), { fence: ['a/'], forbidden: [] });
  assert.deepEqual(parseContract('fence:  # 空\n'), { fence: [], forbidden: [] });
});
