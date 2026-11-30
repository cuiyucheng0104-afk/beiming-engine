// tests/ci/ci-filter.mjs 的单元测试（I3）：纯文档 / 作品站 PR 跳过重型 render / env-smoke / windows-paths，
// 其余任何代码、契约、规则、工作流、测试或空差异一律保守跑全套（fail-closed）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { classifyCiPaths, isPureDocOrSitePath } from './ci-filter.mjs';
import { makeRepo, REPO } from './helpers.mjs';

const CLI = path.join(REPO, 'tests/ci/ci-filter.mjs');

test('纯文档与作品站白名单路径判 docs_or_site_only=true（run_render=false）', () => {
  const safe = [
    'README.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'CODE_OF_CONDUCT.md',
    'SECURITY.md',
    'docs/CLI.md',
    'docs/ENVIRONMENT.md',
    'docs/decisions/2026-11-30-blender-version-lock.md',
    'docs/offscreen/README.md',
    'changelog.d/feat-example.added.md',
    'changelog.d/README.md',
    '.github/pull_request_template.md',
    '.github/ISSUE_TEMPLATE/bug.yml',
    'site/index.html',
    'site/assets/app.js',
    'site/styles/main.css',
  ];
  for (const p of safe) {
    assert.equal(isPureDocOrSitePath(p, { gitNull: true }), true, `应判纯文档/作品站：${p}`);
  }
  const r = classifyCiPaths(safe, { gitNull: true });
  assert.equal(r.docs_or_site_only, true);
  assert.equal(r.run_render, false);
  assert.deepEqual(r.blocking, []);
});

test('任何代码、测试、契约、工作流、基线或敏感文档变更一律 fail-closed（run_render=true）', () => {
  const mustRun = [
    'engine/render/video.mjs',
    'beiming/jobs/remote.mjs',
    'beiming/observe/README.md',                   // M7 组件文档单测会校验 token 上限
    'beiming/kernel/contracts/source/0.2.0-draft.md',
    'docs/style-baselines/POLICY.md',              // 基线政策与参照目录保守跑全套
    'docs/style-baselines/beiming-original@v1/darwin-metal.json',
    'docs/Style-Baselines/POLICY.md',              // macOS/Windows 大小写不敏感，必须拦截
    'docs/rights/register.json',
    'docs/rights/register.md',
    'docs/Rights/register.md',                     // 大小写绕过拦截
    'docs/notes.json',                             // docs/ 下非 .md 文件不放行
    'routes/c-style/STYLES.md',                    // 风格索引单测读取
    'AGENTS.md',
    'CLAUDE.md',
    'REUSE.toml',
    'package.json',
    'requirements.txt',
    '.gitattributes',
    '.github/workflows/ci.yml',
    '.github/dependabot.yml',
    '.github/ISSUE_TEMPLATE/sub/evil.mjs',         // ISSUE_TEMPLATE 限单层 md/yml/yaml
    '.github/ISSUE_TEMPLATE/run.sh',
    'site/js/a.test.js',                           // site/ 下若出现测试文件被 run-tests 发现，必须跑全套
    'site/.test.mjs',                              // 点开头 .test.mjs 同样被 run-tests 发现
    'site/js/.test.js',
    'site/py/test_site.py',
    'site/test_.py',                               // test_.py 同样被 run-tests 发现
    'changelog.d/sub/nested.md',                   // 非单层片段不放行
    'changelog.d/script.mjs',
    ' docs/CLI.md',                                // 前导空格目录不是 docs/
    'docs/../engine/a.md',                         // 含 .. 路径段拒放行
    'docs\\CLI.md',                                // git --null 下反斜杠是字面字符，不是目录分隔符
  ];
  for (const p of mustRun) {
    assert.equal(isPureDocOrSitePath(p, { gitNull: true }), false, `不得跳过重型 CI：${p}`);
    const r = classifyCiPaths(['README.md', p], { gitNull: true });
    assert.equal(r.docs_or_site_only, false, `混入 ${p} 时必须跑全套`);
    assert.equal(r.run_render, true);
    assert.deepEqual(r.blocking, [p]);
  }
});

test('空变更列表 fail-closed：输出 run_render=true，绝不因空输入跳过 CI', () => {
  const r = classifyCiPaths([], { gitNull: true });
  assert.equal(r.docs_or_site_only, false);
  assert.equal(r.run_render, true);
  const r2 = classifyCiPaths(['', ''], { gitNull: true });
  assert.equal(r2.docs_or_site_only, false);
  assert.equal(r2.run_render, true);
});

test('CLI：--null 与真实 git diff -z 管道兼容中文路径并只输出两行 GITHUB_OUTPUT 键值', t => {
  const { root, cleanup } = makeRepo({
    'README.md': '初版\n',
    'docs/中文说明.md': '初版\n',
    'site/index.html': '<h1>ok</h1>\n',
  }, { git: true });
  t.after(cleanup);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'doc-pr');
  fs.writeFileSync(path.join(root, 'docs/中文说明.md'), '二版\n');
  fs.writeFileSync(path.join(root, 'site/index.html'), '<h1>v2</h1>\n');
  git('add', '.');
  git('commit', '-q', '-m', 'docs update');
  const head = git('rev-parse', 'HEAD');

  const diffBuf = execFileSync('git', ['-C', root, 'diff', '-z', '--name-only', '--no-renames', `${base}...${head}`]);
  const r1 = spawnSync(process.execPath, [CLI, '--null'], { input: diffBuf, encoding: 'utf8' });
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, 'docs_or_site_only=true\nrun_render=false\n');

  // 再混入一个代码文件 → 必须切回 run_render=true
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools/x.mjs'), 'export const x = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'add code');
  const head2 = git('rev-parse', 'HEAD');
  const diffBuf2 = execFileSync('git', ['-C', root, 'diff', '-z', '--name-only', '--no-renames', `${base}...${head2}`]);
  const r2 = spawnSync(process.execPath, [CLI, '--null'], { input: diffBuf2, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, 'docs_or_site_only=false\nrun_render=true\n');
});
