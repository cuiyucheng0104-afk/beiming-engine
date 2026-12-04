// .orca/track-policy.json 与 tools/pre-push-check.mjs 的离线单测（不联网、不跑渲染）：
// 1) 仓库里的轨道策略合法、bot-tools.json 不存在，轨道 1 预算、Track 3 白名单与红线是派单卡定的值；
// 2) 负向：在临时目录注入 .orca/bot-tools.json 或非法策略，validateTrackPolicy() 逐条 Fail-Closed 报错；
// 3) 待检文件：暂存区与待推送提交的去重并集，按 \0 分隔；对待推送提交的合规扫描不碰真正的暂存区；缺 eslint 不静默放行；
// 4) 硬包的闸门本身：CI 分流单测 skipped > 0 不放过，超预算的子进程连同孙进程一起被终止，总耗时超预算退出 4；
// 5) 主命令端到端：node tools/pre-push-check.mjs --json 退出 0，信封合法，各步都 pass。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_BUDGET_MS, REPO, WARN_MS, ciPassed, collectFiles, collectPushBlobs, command, materializeGitFiles, partitionBlobs, planChecks, pushRangeGitdir, runChecks, runWithDeadline, testCounts, validateTrackPolicy } from '../../tools/pre-push-check.mjs';
import { alive, makeRepo, runNode, waitFor } from './helpers.mjs';

const policy = JSON.parse(fs.readFileSync(path.join(REPO, '.orca/track-policy.json'), 'utf8'));
// 在临时目录里放一份被改坏的策略，返回校验结果
const broken = (mutate, extra = {}) => {
  const copy = structuredClone(policy);
  if (mutate) mutate(copy);
  const { root, cleanup } = makeRepo({ '.orca/track-policy.json': JSON.stringify(copy), ...extra });
  try { return validateTrackPolicy(root); } finally { cleanup(); }
};
// 临时仓库里的 git：提交身份与签名固定，不受本机 git 配置影响
const tempGit = root => (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
// 进程已经不在（或只剩僵尸）：被强杀的孙进程由 init 收尸，收尸前后都不该再占着 pid 干活
const gone = pid => {
  if (!alive(pid)) return true;
  const r = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return r.status === 0 && /^\s*Z/.test(r.stdout);
};

test('仓库里的轨道策略合法：0 条错误、bot-tools.json 不存在、轨道预算与白名单是派单卡定的值', () => {
  const r = validateTrackPolicy(REPO);
  assert.deepEqual(r.errors, []);
  assert.equal(r.ok, true);
  assert.equal(fs.existsSync(path.join(REPO, '.orca/bot-tools.json')), false);
  assert.deepEqual(policy.track1, { max_files: 5, max_loc: 250, max_imports: 3 });
  assert.deepEqual(policy.track3_whitelist, ['unknown-root-cause', 'gpu-perf-proto', 'novel-shader', '2-round-breaker', 'high-ticket-creative']);
  assert.equal(policy.pre_push_cmd, 'npm run check:pre-push');
  assert.equal(policy.blind_judge_envelope.max_evidences, 4);
  assert.deepEqual(policy.blind_judge_envelope.allowed_kinds, ['command-exit', 'test-count', 'diff-stat', 'log-excerpt']);
  assert.equal(new Set(policy.blind_judge_envelope.allowed_kinds).size, 4);
  const redline = new RegExp(policy.redline_regex);
  for (const f of ['beiming/kernel/guard.mjs', 'beiming/api/x.mjs', 'beiming/jobs/x.mjs', 'beiming/sources/core/x.mjs', '.github/workflows/ci.yml', 'tests/ci/shards.mjs', 'tests/ci/ci-plan.test.mjs', 'tests/ci/ci-filter.mjs']) assert.ok(redline.test(f), `${f} 应命中红线`);
  for (const f of ['docs/README.md', 'tools/pre-push-check.mjs']) assert.equal(redline.test(f), false, `${f} 不应命中红线`);
});

test('注入 .orca/bot-tools.json：Fail-Closed 报出这个文件名', () => {
  const r = broken(null, { '.orca/bot-tools.json': '{}' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('.orca/bot-tools.json')), r.errors.join('；'));
});

test('非法策略逐条报错：缺文件、坏 JSON、错类型、坏正则、超预算、证据信封不是互不重复的四项', () => {
  const empty = makeRepo({});
  try { assert.deepEqual(validateTrackPolicy(empty.root).errors, ['缺少 .orca/track-policy.json']); } finally { empty.cleanup(); }
  const badJson = makeRepo({ '.orca/track-policy.json': '{' });
  try { assert.ok(validateTrackPolicy(badJson.root).errors.some(e => e.includes('不是合法 JSON'))); } finally { badJson.cleanup(); }
  const cases = [
    [d => { delete d.track1; }, 'track1 须为对象'],
    [d => { d.track1.max_files = 0; }, 'track1.max_files'],
    [d => { d.track1.max_files = 6; }, 'track1.max_files'],
    [d => { d.track1.max_loc = 251; }, 'track1.max_loc'],
    [d => { d.track1.max_imports = 4; }, 'track1.max_imports'],
    [d => { d.redline_regex = 'beiming/(kernel|api)'; }, 'redline_regex 被弱化'],
    [d => { d.track3_whitelist = []; }, 'track3_whitelist'],
    [d => { d.redline_regex = 'beiming/(kernel'; }, 'redline_regex 不是合法正则'],
    [d => { d.semantic_triggers[0].pattern = '('; }, 'semantic_triggers[0].pattern 不是合法正则'],
    [d => { d.track_budgets.track1.multi_candidate_fan_out = 2; }, 'multi_candidate_fan_out'],
    [d => { d.track_budgets.track2.max_depth = 2; }, 'max_depth'],
    [d => { d.track_budgets.track3.time_cap_hours = 72; }, 'time_cap_hours'],
    [d => { d.pre_push_cmd = 'npm test'; }, 'pre_push_cmd'],
    [d => { d.blind_judge_envelope.allowed_kinds = ['command-exit']; }, 'allowed_kinds'],
    // 四项长度够、也都合法，但同一个证据交了四遍（或四遍里有重复）：不算四项硬证据
    [d => { d.blind_judge_envelope.allowed_kinds = ['command-exit', 'command-exit', 'command-exit', 'command-exit']; }, 'allowed_kinds'],
    [d => { d.blind_judge_envelope.allowed_kinds = ['command-exit', 'test-count', 'diff-stat', 'command-exit']; }, 'allowed_kinds'],
  ];
  for (const [mutate, needle] of cases) {
    const r = broken(mutate);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some(e => e.includes(needle)), `应报出「${needle}」，实际：${r.errors.join('；')}`);
  }
});

test('CI 分流单测：退出码 0 但 skipped 或 fail 大于 0、或一条都没跑，都不算通过', () => {
  const counts = testCounts('ℹ tests 3\nℹ pass 2\nℹ fail 0\nℹ skipped 1\n');
  assert.deepEqual(counts, { pass: 2, fail: 0, skipped: 1 });
  assert.equal(ciPassed(counts), false, 'skipped 1 不能过门');
  assert.equal(ciPassed({ pass: 2, fail: 1, skipped: 0 }), false);
  assert.equal(ciPassed({ pass: 0, fail: 0, skipped: 0 }), false);
  assert.deepEqual(testCounts('ℹ pass 1\nℹ fail 0\nℹ skipped 0\n'), { pass: 1, fail: 0, skipped: 0 });
  assert.equal(ciPassed({ pass: 3, fail: 0, skipped: 0 }), true);
});

test('待检文件按 \\0 分隔：中文与空格文件名不被拆开或转义；没有上游也没有 origin/main 时只看暂存区', () => {
  const { root, cleanup } = makeRepo({ 'a b.mjs': 'a\n', '中文 文件.mjs': 'b\n', '子目录/空 格 test.mjs': 'c\n', '说明.md': 'd\n' }, { git: true });
  try {
    const f = collectFiles(root);
    assert.equal(f.error, null);
    assert.equal(f.base, null);
    assert.deepEqual(f.pushed, []);
    assert.deepEqual([...f.staged].sort(), ['a b.mjs', '子目录/空 格 test.mjs', '中文 文件.mjs', '说明.md'].sort());
    assert.deepEqual(f.files, f.staged);
  } finally { cleanup(); }
});

test('待检文件 = 暂存区 ∪ 待推送提交（基点没有上游时取 origin/main，只算新增、修改、改名，不算删除）', () => {
  const { root, cleanup } = makeRepo({ 'a.mjs': 'a\n', 'gone.mjs': 'x\n' }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(root, 'a.mjs'), 'a2\n');
    git('mv', 'gone.mjs', 'renamed.mjs');
    git('add', '--', 'a.mjs');
    git('commit', '-q', '-m', 'c2');
    fs.writeFileSync(path.join(root, 'c.mjs'), 'c\n');
    git('add', '--', 'c.mjs');
    const f = collectFiles(root);
    assert.equal(f.error, null);
    assert.equal(f.base.ref, 'refs/remotes/origin/main');
    assert.deepEqual(f.pushed, ['a.mjs', 'renamed.mjs']);
    assert.deepEqual(f.staged, ['c.mjs']);
    assert.deepEqual(f.files, ['c.mjs', 'a.mjs', 'renamed.mjs']);
    // 同一个文件既在待推送提交里、又改了暂存：并集里只出现一次
    fs.writeFileSync(path.join(root, 'a.mjs'), 'a3\n');
    git('add', '--', 'a.mjs');
    assert.deepEqual(collectFiles(root).staged, ['a.mjs', 'c.mjs']);
    assert.deepEqual(collectFiles(root).files, ['a.mjs', 'c.mjs', 'renamed.mjs']);
  } finally { cleanup(); }
});

test('对待推送提交的合规扫描：临时 git 目录让 --staged 正好扫到 <基点>...HEAD 的内容，真正的暂存区与工作区不被动', () => {
  const { root, cleanup } = makeRepo({ 'a.mjs': 'a\n' }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(root, 'a.mjs'), 'a2\n');
    fs.writeFileSync(path.join(root, 'b.mjs'), 'b\n');
    git('add', '--', 'a.mjs', 'b.mjs');
    git('commit', '-q', '-m', 'c2');
    fs.writeFileSync(path.join(root, 'c.mjs'), 'c\n');
    git('add', '--', 'c.mjs');
    const f = collectFiles(root);
    const g = pushRangeGitdir(f.base, root);
    try {
      const names = execFileSync('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], { cwd: root, env: g.env }).toString('utf8').split('\0').filter(Boolean);
      assert.deepEqual(names, ['a.mjs', 'b.mjs']);
      assert.equal(execFileSync('git', ['show', ':a.mjs'], { cwd: root, env: g.env }).toString(), 'a2\n', '读到的是将要推送的那一份');
      assert.equal(execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, env: g.env }).toString().trim(), 'true', '合规扫描靠它判断是不是 git 仓库');
    } finally { fs.rmSync(g.dir, { recursive: true, force: true }); }
    assert.deepEqual(collectFiles(root).staged, ['c.mjs'], '真正的暂存区还是 c.mjs');
  } finally { cleanup(); }
});

test('origin/main 与当前分支分叉：pushRangeGitdir 对齐 3-dot merge-base，只含当前分支改动、不含 origin/main 独有或被对端修改/删除的文件', () => {
  const { root, cleanup } = makeRepo({ 'a.mjs': 'a\n', 'shared.mjs': 'v1\n', 'main-del.mjs': 'old\n' }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    const mergeBase = git('rev-parse', 'HEAD');
    // 模拟 origin/main 前进一步：新增 main-only.mjs、修改 shared.mjs、删除 main-del.mjs
    git('checkout', '-q', '-b', 'main-tip');
    fs.writeFileSync(path.join(root, 'main-only.mjs'), 'm\n');
    fs.writeFileSync(path.join(root, 'shared.mjs'), 'v2\n');
    git('rm', '-q', 'main-del.mjs');
    git('add', '--', 'main-only.mjs', 'shared.mjs');
    git('commit', '-q', '-m', 'c-main');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // 回到公共祖先拉出当前分支：只改 a.mjs、新增 feat.mjs
    git('checkout', '-q', '-b', 'feat', mergeBase);
    fs.writeFileSync(path.join(root, 'a.mjs'), 'a2\n');
    fs.writeFileSync(path.join(root, 'feat.mjs'), 'f\n');
    git('add', '--', 'a.mjs', 'feat.mjs');
    git('commit', '-q', '-m', 'c-feat');
    const f = collectFiles(root);
    assert.equal(f.error, null);
    assert.equal(f.base.ref, 'refs/remotes/origin/main');
    assert.deepEqual(f.pushed, ['a.mjs', 'feat.mjs']);
    const g = pushRangeGitdir(f.base, root);
    try {
      assert.equal(fs.readFileSync(path.join(g.dir, 'HEAD'), 'utf8').trim(), mergeBase, '临时 HEAD 应指向 merge-base 而非前进后的 origin/main');
      const names = execFileSync('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], { cwd: root, env: g.env }).toString('utf8').split('\0').filter(Boolean);
      assert.deepEqual(names, ['a.mjs', 'feat.mjs'], '不得把 origin/main 独有改动或反 diff 误算进待推送变更');
    } finally { fs.rmSync(g.dir, { recursive: true, force: true }); }
  } finally { cleanup(); }
});

test('提交之后推送之前：真合规扫描对着待推送提交跑，提交里带本机路径就退出 4（工作区里改干净了也拦）', () => {
  // 样例按 tests/comp/patterns.test.mjs 的写法拼出来，测试文件自己不含本机路径
  const { root, cleanup } = makeRepo({ 'a.mjs': 'a\n' }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(root, 'b.mjs'), `x = "${['/ho', 'me/alice/repo/x.js'].join('')}"\n`);
    git('add', '--', 'b.mjs');
    git('commit', '-q', '-m', 'c2');
    fs.writeFileSync(path.join(root, 'b.mjs'), 'x = 1\n');   // 工作区里已经改掉，但没提交：要推送的仍是带路径的那一份
    const f = collectFiles(root);
    assert.deepEqual(f.staged, []);
    assert.deepEqual(f.pushed, ['b.mjs']);
    const g = pushRangeGitdir(f.base, root);
    try {
      const scan = spawnSync(process.execPath, [path.join(REPO, 'tools/compliance/scan.mjs'), '--staged', '--root', root, '--allowlist', 'none', '--json'], { cwd: root, env: g.env, encoding: 'utf8' });
      assert.equal(scan.status, 4, `stdout：${scan.stdout}\nstderr：${scan.stderr}`);
      const findings = JSON.parse(scan.stdout).result.findings.filter(x => x.blocking);
      assert.deepEqual(findings.map(x => [x.rule, x.file]), [['comp.local-paths', 'b.mjs']]);
    } finally { fs.rmSync(g.dir, { recursive: true, force: true }); }
  } finally { cleanup(); }
});

test('检查分派：提交之后推送之前扫的是待推送提交；缺 eslint 时有待检 .mjs 就 Fail-Closed；都没有待检文件时照实说', () => {
  const base = { ref: '@{u}', sha: '0'.repeat(40) };
  const afterCommit = planChecks({ staged: [], pushed: ['tools/x.mjs'], base, mjs: ['tools/x.mjs'], eslintOk: true });
  assert.ok(afterCommit.some(j => j.label === '合规扫描（待推送提交 1 个文件）' && j.args?.[0] === 'tools/compliance/scan.mjs' && j.args[1] === '--staged' && j.args[2] === '--root' && j.args[3] === REPO && typeof j.prepare === 'function'));
  assert.ok(afterCommit.some(j => j.label === 'ESLint（待检 .mjs 1 个）' && j.args?.[0].endsWith('eslint.js') && j.args.includes('--no-config-lookup') && j.args.includes('tools/x.mjs') && typeof j.prepare === 'function'));
  const both = planChecks({ staged: ['a.mjs'], pushed: ['b.mjs'], base, mjs: ['a.mjs', 'b.mjs'], eslintOk: true });
  assert.deepEqual(both.filter(j => j.label.startsWith('合规扫描')).map(j => j.label), ['合规扫描（暂存区 1 个文件）', '合规扫描（待推送提交 1 个文件）']);
  const noEslint = planChecks({ staged: ['a.mjs'], pushed: [], base: null, mjs: ['a.mjs'], eslintOk: false });
  const lint = noEslint.find(j => j.label.startsWith('ESLint'));
  assert.equal(lint.args, undefined);
  assert.match(lint.fail, /找不到.*eslint/);
  const nothing = planChecks({ staged: [], pushed: [], base: null, mjs: [], eslintOk: false });
  assert.ok(nothing.filter(j => j.skipped).length === 2 && nothing.every(j => !j.fail && !j.args?.[0]?.includes('eslint')), '没有待检 .mjs 时不要求 eslint');
  assert.equal(nothing.length, 4, '架构守卫、CI 分流单测之外，合规扫描与 ESLint 各一行');
  assert.match(planChecks({ staged: [], pushed: [], base: null, mjs: [], eslintOk: true, error: '读不到暂存区：x' }).find(j => j.label === '待检文件').fail, /读不到暂存区/);
});

test('子进程到预算还没结束：连同孙进程一起终止，按失败（code = null）返回', { timeout: 20000 }, async () => {
  // 子进程再起一个孙进程（同属一个进程组），把孙进程的 pid 打到 stdout 后常驻；超时强杀后孙进程必须已经不在了
  const script = "const { spawn } = require('node:child_process'); const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] }); console.log('GRANDCHILD=' + g.pid); setInterval(() => {}, 1000);";
  const r = await runWithDeadline(['-e', script], Date.now() + 1500);
  assert.equal(r.code, null);
  assert.match(r.out, /已终止/);
  const pid = Number(/GRANDCHILD=(\d+)/.exec(r.out)?.[1]);
  assert.ok(pid > 0, `应拿到孙进程 pid，实际输出：${r.out}`);
  assert.equal(await waitFor(() => gone(pid), 10000), true, `超时强杀后孙进程 ${pid} 还活着`);
});

test('总耗时超预算：子进程到预算被终止记为失败，整包退出 4、overBudget = true', { timeout: 60000 }, async () => {
  // 预算 1ms：子检查一启动就过线，全部被终止；轨道策略一行照常通过
  const lines = [];
  const r = await command.run({ opts: { 'budget-ms': 1 }, out: t => lines.push(t), warn: () => {}, onCleanup: () => () => {} });
  assert.equal(r.exitCode, 4);
  assert.match(r.error.code, /^contract\.pre-push$/);
  assert.equal(r.data.budgetMs, 1);
  assert.equal(r.data.overBudget, true);
  assert.equal(r.data.passed < r.data.total, true);
  assert.equal(r.data.results.find(x => x.label === '架构守卫').code, null);
  assert.ok(r.data.results.some(x => x.code === null && /已终止/.test(x.summary)), JSON.stringify(r.data.results));
  assert.equal(r.data.results.find(x => x.label === '轨道策略').ok, true);
  assert.match(lines.join('\n'), /超预算/);
});

test('有待检 .mjs 却没有 eslint：这一项 Fail-Closed，整包退出 4，不静默放行', { timeout: 60000 }, async () => {
  const lines = [];
  const files = { base: null, staged: ['tools/pre-push-check.mjs'], pushed: [], files: ['tools/pre-push-check.mjs'], error: null };
  const r = await runChecks({ out: t => lines.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0: Date.now(), deadline: Date.now() + 60000, files, eslintOk: false });
  assert.equal(r.exitCode, 4);
  assert.equal(r.data.passed, r.data.total - 1);
  const lint = r.data.results.find(x => x.label.startsWith('ESLint'));
  assert.equal(lint.ok, false);
  assert.equal(lint.code, 4);
  assert.match(lint.summary, /1 个待检 \.mjs 但找不到 node_modules\/eslint\/bin\/eslint\.js/);
  assert.match(lines.join('\n'), /FAIL {2}ESLint（待检 \.mjs 1 个）.*找不到/);
});

test('runChecks 端到端负向回归：透传 j.prepare().env，待推送提交含本机路径且工作区/暂存区已空时直接返回退出码 4', { timeout: 120000 }, async () => {
  const { root, cleanup } = makeRepo({
    '.orca/track-policy.json': JSON.stringify(policy),
    'a.mjs': 'export const a = 1;\n',
  }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(root, 'b.mjs'), `export const x = "${['/ho', 'me/alice/repo/x.js'].join('')}";\n`);
    git('add', '--', 'b.mjs');
    git('commit', '-q', '-m', 'c2');
    // 工作区改干净且真实暂存区为空：若 runChecks 丢掉 j.prepare().env，合规扫描就会扫空暂存区而误判通过
    fs.writeFileSync(path.join(root, 'b.mjs'), 'export const x = 1;\n');
    const f = collectFiles(root);
    assert.deepEqual(f.staged, []);
    assert.deepEqual(f.pushed, ['b.mjs']);
    const lines = [];
    const t0 = Date.now();
    const r = await runChecks({ out: t => lines.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0, deadline: t0 + 60000, root });
    assert.equal(r.exitCode, 4, `应拦截待推送提交中的本机路径，实际输出：\n${lines.join('\n')}`);
    const scan = r.data.results.find(x => x.label === '合规扫描（待推送提交 1 个文件）');
    assert.ok(scan, `缺少待推送合规扫描项：${JSON.stringify(r.data.results)}`);
    assert.equal(scan.ok, false);
    assert.equal(scan.code, 4);
    assert.equal(r.data.passed, r.data.total - 1, `应只有待推送合规扫描失败：${JSON.stringify(r.data.results)}`);
    assert.match(lines.join('\n'), /comp\.local-paths/);
  } finally { cleanup(); }
});

test('中间提交引入本机路径后由后续提交删除或还原：base...HEAD 净树 diff 为空仍逐提交拦截', { timeout: 120000 }, async () => {
  // 场景 A：先提交新增含本机路径的文件，再提交删除该文件 → 净树 diff 为空，但历史对象仍待推，必须拦
  const repoDel = makeRepo({
    '.orca/track-policy.json': JSON.stringify(policy),
    'a.mjs': 'export const a = 1;\n',
  }, { git: true });
  try {
    const git = tempGit(repoDel.root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(repoDel.root, 'leak.mjs'), `export const x = "${['/ho', 'me/alice/repo/x.js'].join('')}";\n`);
    git('add', '--', 'leak.mjs');
    git('commit', '-q', '-m', 'c2-add-leak');
    git('rm', '-q', 'leak.mjs');
    git('commit', '-q', '-m', 'c3-del-leak');

    const f = collectFiles(repoDel.root);
    assert.equal(f.error, null);
    assert.deepEqual(f.staged, []);
    assert.deepEqual(f.pushed, [], '净树 base...HEAD diff 为空');
    assert.deepEqual(f.pushedBlobs.map(e => e.file), ['leak.mjs'], '逐提交枚举必须捕获已删除的中间提交文件');
    const blobs = collectPushBlobs(f.base, repoDel.root);
    assert.equal(blobs.ok, true);
    assert.equal(partitionBlobs(blobs.entries).length, 1);

    const lines = [];
    const t0 = Date.now();
    const r = await runChecks({ out: t => lines.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0, deadline: t0 + 60000, root: repoDel.root });
    assert.equal(r.exitCode, 4, `中间提交删除后仍应拦截：\n${lines.join('\n')}`);
    assert.match(lines.join('\n'), /comp\.local-paths/);
  } finally { repoDel.cleanup(); }

  // 场景 B：先提交修改已有文件引入本机路径，再提交改回原样 → 同路径双 blob 分层扫描仍必须拦
  const repoRev = makeRepo({
    '.orca/track-policy.json': JSON.stringify(policy),
    'a.mjs': 'export const a = 1;\n',
  }, { git: true });
  try {
    const git = tempGit(repoRev.root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    fs.writeFileSync(path.join(repoRev.root, 'a.mjs'), `export const a = "${['/ho', 'me/alice/repo/x.js'].join('')}";\n`);
    git('add', '--', 'a.mjs');
    git('commit', '-q', '-m', 'c2-leak-in-a');
    fs.writeFileSync(path.join(repoRev.root, 'a.mjs'), 'export const a = 1;\n');
    git('add', '--', 'a.mjs');
    git('commit', '-q', '-m', 'c3-revert-a');

    const f = collectFiles(repoRev.root);
    assert.deepEqual(f.pushed, [], '改回原样后净树 diff 为空');
    assert.equal(partitionBlobs(f.pushedBlobs).length, 2, '同一文件不同 blob 应分到两层快照');

    const lines = [];
    const t0 = Date.now();
    const r = await runChecks({ out: t => lines.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0, deadline: t0 + 60000, root: repoRev.root });
    assert.equal(r.exitCode, 4, `中间提交还原后仍应拦截：\n${lines.join('\n')}`);
    assert.match(lines.join('\n'), /comp\.local-paths/);
  } finally { repoRev.cleanup(); }
});

test('ESLint 物化暂存区与 HEAD 快照：HEAD 或暂存区含 lint 错误但工作区改好未提交仍拦截，且清理临时目录', { timeout: 120000 }, async () => {
  const beforeTmp = new Set(fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('bm-pre-push-lint-')));
  const { root, cleanup } = makeRepo({
    '.orca/track-policy.json': JSON.stringify(policy),
    'a.mjs': 'export const a = 1;\n',
  }, { git: true });
  try {
    const git = tempGit(root);
    git('commit', '-q', '-m', 'c1');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    // c2 在 HEAD 提交一个含 no-undef 的 .mjs
    fs.writeFileSync(path.join(root, 'bad.mjs'), 'export const broken = undeclaredSymbol;\n');
    git('add', '--', 'bad.mjs');
    git('commit', '-q', '-m', 'c2-bad-lint');
    // 工作区里改干净但不提交：直接读工作区会被骗过，物化 HEAD 快照必须照拦
    fs.writeFileSync(path.join(root, 'bad.mjs'), 'export const broken = 1;\n');

    const snap = materializeGitFiles(root, [{ file: 'bad.mjs', spec: 'HEAD:bad.mjs' }]);
    try {
      assert.match(fs.readFileSync(path.join(snap.dir, 'bad.mjs'), 'utf8'), /undeclaredSymbol/, '物化的必须是 HEAD 快照而非工作区');
    } finally { snap.cleanup(); }

    const lines1 = [];
    const t1 = Date.now();
    const r1 = await runChecks({ out: t => lines1.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0: t1, deadline: t1 + 60000, root });
    assert.equal(r1.exitCode, 4, `HEAD 含 lint 错误但工作区改好未提交时必须拦截：\n${lines1.join('\n')}`);
    const lint1 = r1.data.results.find(x => x.label.startsWith('ESLint'));
    assert.equal(lint1.ok, false);
    assert.match(lines1.join('\n'), /no-undef/);

    // 把修复暂存但仍不提交：git push 推的仍是 HEAD，双快照检查必须照拦
    git('add', '--', 'bad.mjs');
    const lines2 = [];
    const t2 = Date.now();
    const r2 = await runChecks({ out: t => lines2.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0: t2, deadline: t2 + 60000, root });
    assert.equal(r2.exitCode, 4, `HEAD 含 lint 错误仅暂存修复未提交时仍必须拦截：\n${lines2.join('\n')}`);
    assert.equal(r2.data.results.find(x => x.label.startsWith('ESLint')).ok, false);

    // 提交修复后，再制造「暂存区含 lint 错误但工作区改干净」：物化暂存区快照同样必须拦截
    git('commit', '-q', '-m', 'c3-fix-bad');
    fs.writeFileSync(path.join(root, 'staged-bad.mjs'), 'export const s = stagedMissing;\n');
    git('add', '--', 'staged-bad.mjs');
    fs.writeFileSync(path.join(root, 'staged-bad.mjs'), 'export const s = 1;\n');
    const lines3 = [];
    const t3 = Date.now();
    const r3 = await runChecks({ out: t => lines3.push(t), warn: () => {}, onCleanup: () => () => {} }, { budgetMs: 60000, t0: t3, deadline: t3 + 60000, root });
    assert.equal(r3.exitCode, 4, `暂存区含 lint 错误但工作区改好未重暂存时必须拦截：\n${lines3.join('\n')}`);
    assert.equal(r3.data.results.find(x => x.label.startsWith('ESLint')).ok, false);
    assert.match(lines3.join('\n'), /no-undef/);
  } finally { cleanup(); }
  const afterTmp = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('bm-pre-push-lint-') && !beforeTmp.has(n));
  assert.deepEqual(afterTmp, [], `ESLint 临时目录必须在 finally 中清理干净，残留：${afterTmp.join(', ')}`);
});

test('主命令端到端：node tools/pre-push-check.mjs --json 退出 0，信封合法，各步都 pass 且带耗时', { timeout: 240000 }, async () => {
  // 跑的是真仓库（架构守卫、轨道策略、合规扫描都要读它）；预算放宽到不因 CI 机器慢而误杀，默认预算与快轨线是常量，另行断言
  assert.equal(DEFAULT_BUDGET_MS, 15000);
  assert.equal(WARN_MS, 3000);
  const script = path.join(REPO, 'tools/pre-push-check.mjs');
  const r = await runNode(script, ['--json', '--budget-ms', '120000'], { timeoutMs: 230000 });
  assert.equal(r.code, 0, `stdout：${r.stdout.slice(-2000)}\nstderr：${r.stderr.slice(-2000)}`);
  assert.equal(r.json.schemaVersion, 1);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.exitCode, 0);
  assert.equal(r.json.command, 'pre-push-check');
  assert.equal(r.json.error, null);
  const d = r.json.data;
  assert.equal(d.budgetMs, 120000);
  assert.equal(d.warnMs, 3000);
  assert.equal(d.slowWarning, d.ms > 3000);
  assert.equal(d.overBudget, false);
  assert.equal(d.passed, d.total);
  assert.equal(d.results.length, d.total);
  const labels = d.results.map(x => x.label);
  for (const name of ['架构守卫', 'CI 分流单测', '轨道策略']) assert.ok(labels.includes(name), `缺「${name}」：${labels.join('、')}`);
  assert.ok(labels.some(l => l.startsWith('合规扫描')), labels.join('、'));
  assert.ok(labels.some(l => l.startsWith('ESLint')), labels.join('、'));
  for (const x of d.results) { assert.equal(x.ok, true, `${x.label}：${x.summary}`); assert.equal(x.code, 0); assert.ok(Number.isInteger(x.ms) && x.ms >= 0, `${x.label} 的耗时`); }
  assert.match(d.results.find(x => x.label === '架构守卫').summary, /发现 0 个问题/);
  assert.match(d.results.find(x => x.label === 'CI 分流单测').summary, /^pass [1-9]\d* \/ fail 0 \/ skipped 0$/);
  // 用法：--help 列出 --budget-ms 与默认值；--budget-ms 不是整数退出 2
  const help = await runNode(script, ['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--budget-ms <毫秒>/);
  assert.match(help.stdout, /默认 15000/);
  assert.match(help.stdout, /3000/);
  const bad = await runNode(script, ['--budget-ms', 'abc', '--json']);
  assert.equal(bad.code, 2);
  assert.equal(bad.json.error.code, 'usage.bad-value');
});
