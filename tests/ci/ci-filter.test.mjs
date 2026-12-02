// tests/ci/ci-filter.mjs 的单元测试：
// 1) 纯文档 / 作品站 PR 跳过重型 unit-node24 / render / env-smoke-matrix（run_render=false）；
// 2) 非跨平台文档 / 许可 / 作品站静态资源 / 样式元数据 / 案例说明 PR 跳过 windows-paths-matrix（run_windows=false）；
// 3) 其余任何代码、脚本、构建、依赖、契约、规则、工作流、测试或空差异一律 fail-closed（run_render=true / run_windows=true）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { classifyCiPaths, isPureDocOrSitePath, isWindowsSkippablePath } from './ci-filter.mjs';
import { makeRepo, REPO } from './helpers.mjs';

const CLI = path.join(REPO, 'tests/ci/ci-filter.mjs');

test('纯文档与作品站白名单路径判 docs_or_site_only=true（run_render=false, run_windows=false）', () => {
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
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), true, `应允许跳过 Windows CI：${p}`);
  }
  const r = classifyCiPaths(safe, { gitNull: true });
  assert.equal(r.docs_or_site_only, true);
  assert.equal(r.run_render, false);
  assert.equal(r.run_windows, false);
  assert.deepEqual(r.blocking, []);
  assert.deepEqual(r.windows_blocking, []);
});

test('任何代码、测试、契约、工作流、基线或敏感文档变更一律 fail-closed（run_render=true）', () => {
  const mustRun = [
    'engine/render/video.mjs',
    'beiming/jobs/remote.mjs',
    'beiming/observe/README.md',                   // M7 组件文档单测会校验 token 上限
    'beiming/kernel/contracts/source/0.2.0-draft.md',
    'docs/style-baselines/POLICY.md',              // 基线政策与参照目录保守跑全套渲染 CI
    'docs/style-baselines/beiming-original@v1/darwin-metal.json',
    'docs/Style-Baselines/POLICY.md',              // macOS/Windows 大小写不敏感，必须拦截
    'docs/rights/register.json',
    'docs/rights/register.md',
    'docs/Rights/register.md',                     // 大小写绕过拦截
    'docs/notes.json',                             // docs/ 下非 .md 文件不放行渲染 CI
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
    assert.equal(r.docs_or_site_only, false, `混入 ${p} 时必须跑全套渲染 CI`);
    assert.equal(r.run_render, true);
    assert.deepEqual(r.blocking, [p]);
  }
});

test('Windows CI 安全跳过白名单：纯文档、许可文本、REUSE、作品站静态资源、导演规范与案例说明判 run_windows=false', () => {
  const winSafe = [
    'README.md',
    'README.en.md',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'CODE_OF_CONDUCT.md',
    'SECURITY.md',
    'THIRD-PARTY.md',
    'LICENSE',
    'REUSE.toml',
    'LICENSES/MIT.txt',
    'LICENSES/Apache-2.0.txt',
    'cases/licenses/OFL-1.1.txt',
    'cases/NOTICES.md',
    'cases/README.md',
    'cases/INDEX.md',
    'changelog.d/ci-opt.changed.md',
    'changelog.d/README.md',
    '.github/pull_request_template.md',
    '.github/ISSUE_TEMPLATE/bug.yml',
    'docs/CLI.md',
    'docs/decisions/2026-12-03-architecture-and-boundaries.md',
    'docs/style-baselines/POLICY.md',
    'docs/style-baselines/beiming-original@v1/darwin-metal.json',
    'docs/rights/register.json',
    'docs/quality/known-issues.json',
    'docs/raea/media/experiment-contact.jpg',
    'routes/directing/DIRECTING.md',
    'routes/directing/craft/animation.md',
    'routes/directing/craft/styles/catalog.json',
    'routes/directing/templates/style-lock.json',
    'site/index.html',
    'site/css/base.css',
    'site/js/main.js',
    'site/data/works-meta.json',
    'site/assets/og.jpg',
    'site/DESIGN.md',
  ];
  for (const p of winSafe) {
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), true, `应允许跳过 Windows CI：${p}`);
  }
  const r = classifyCiPaths(winSafe, { gitNull: true });
  assert.equal(r.run_windows, false);
  assert.deepEqual(r.windows_blocking, []);
  // 其中包含 REUSE.toml / LICENSES / routes/directing / cases/NOTICES.md，因此 Linux 渲染与全量检查仍保守运行
  assert.equal(r.docs_or_site_only, false);
  assert.equal(r.run_render, true);
});

test('Windows CI 必跑场景（fail-closed）：跨平台代码、脚本、构建、测试、工作流与 routes/films 入口一律判 run_windows=true', () => {
  const mustRunWin = [
    'beiming/jobs/remote.mjs',
    'beiming/kernel/guard.mjs',
    'beiming/observe/README.md',
    'beiming/sources/core/path/Cargo.toml',
    'beiming/sources/core/path/src/lib.rs',
    'engine/render/video.mjs',
    'tools/env/doctor.mjs',
    'tools/casebook.py',
    'tests/ci/ci-filter.mjs',
    'scripts/setup.ps1',
    'scripts/build.cmd',
    'scripts/run.bat',
    'package.json',
    'package-lock.json',
    'Cargo.toml',
    'Cargo.lock',
    'requirements.txt',
    'requirements.lock',
    '.gitattributes',
    '.github/workflows/ci.yml',
    '.github/dependabot.yml',
    'eslint.config.js',
    'ruff.toml',
    'build.sh',
    // routes/（非 directing）与 films/ 的跨平台敏感入口一律保守跑 Windows
    'routes/routes.json',
    'routes/a-webgl/template/film.json',
    'routes/a-webgl/template/main.js',
    'routes/a-webgl/template/sound.py',
    'routes/c-style/styles.json',
    'routes/c-style/template/mix.py',
    'routes/d-pathtrace/template/scene.ts',
    'films/wonderx/film.json',
    'films/wonderx/main.js',
    'films/wonderx/sound.py',
    'cases/catalog.json',
    'cases/entries/c1.json',
    'cases/source/c1/index.js',
    // 即便落在 docs/、routes/directing/、site/ 下的代码/脚本/测试扩展名也必须拦截
    'docs/helper.py',
    'docs/script.mjs',
    'docs/tool.js',
    'docs/mod.cjs',
    'docs/mod.ts',
    'docs/lib.rs',
    'docs/run.ps1',
    'docs/build.cmd',
    'docs/run.bat',
    'docs/Cargo.toml',
    'routes/directing/helper.js',
    'routes/directing/tool.mjs',
    'routes/directing/check.py',
    'routes/directing/run.ps1',
    'site/dev/stage/probe.mjs',
    'site/dev/stage/encode_assets.py',
    'site/dev/stage/index.html',
    'site/js/a.test.js',
    'site/.test.mjs',
    'site/tool.mjs',
    'site/tool.py',
    'site/run.ps1',
    'site/mod.cjs',
    'site/mod.ts',
    'site/lib.rs',
    // 非法路径、越界路径与反斜杠字面量
    'LICENSES/sub/MIT.txt',
    'changelog.d/sub/nested.md',
    'changelog.d/script.mjs',
    ' docs/CLI.md',
    'docs/../engine/a.md',
    'docs\\CLI.md',
  ];
  for (const p of mustRunWin) {
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), false, `不得跳过 Windows CI：${p}`);
    const r = classifyCiPaths(['README.md', 'REUSE.toml', p], { gitNull: true });
    assert.equal(r.run_windows, true, `混入 ${p} 时必须触发 Windows CI`);
    assert.deepEqual(r.windows_blocking, [p]);
  }
});

test('Windows 保留设备名、非法路径字符、段末空格/点前置拦截：同时强制 run_windows=true 且 run_render=true', () => {
  const winIncompatible = [
    'docs/CON.md',
    'docs/con.tar.gz',
    'docs/CON/readme.md',
    'docs/aux.txt',
    'docs/PRN.md',
    'site/nul.css',
    'site/lpt1.png',
    'docs/com9.json',
    'routes/directing/COM1.md',
    'docs/CON .md',
    'docs/a:b.md',
    'docs/what?.md',
    'site/a*b.css',
    'docs/a<b.md',
    'docs/a>b.md',
    'docs/a"b.md',
    'docs/a|b.md',
    'docs/a\tb.md',
    'docs/readme.md ',
    'docs/readme.',
    'docs/sub /readme.md',
    'docs/sub./readme.md',
    'site/index.html ',
  ];
  for (const p of winIncompatible) {
    assert.equal(isPureDocOrSitePath(p, { gitNull: true }), false, `Windows 不兼容路径不得跳过渲染 CI：${p}`);
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), false, `Windows 不兼容路径不得跳过 Windows CI：${p}`);
    const r = classifyCiPaths(['README.md', p], { gitNull: true });
    assert.equal(r.docs_or_site_only, false, `混入 ${p} 时 docs_or_site_only 必为 false`);
    assert.equal(r.run_render, true, `混入 ${p} 时必触发 run_render=true`);
    assert.equal(r.run_windows, true, `混入 ${p} 时必触发 run_windows=true`);
  }
  // 正对照：普通前缀相近名称与合法隐藏目录不得误拦
  const compatible = [
    'docs/CONSOLE.md',
    'docs/context.md',
    'docs/commit.md',
    'site/assets/nullish.png',
    '.github/ISSUE_TEMPLATE/bug.yml',
  ];
  for (const p of compatible) {
    assert.equal(isPureDocOrSitePath(p, { gitNull: true }), true, `合法路径应允许跳过渲染 CI：${p}`);
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), true, `合法路径应允许跳过 Windows CI：${p}`);
  }
});

test('任意目录下的构建与依赖配置文件按文件名优先拦截：强制 run_windows=true', () => {
  const buildOrDepInAnyDir = [
    'docs/package.json',
    'docs/package-lock.json',
    'site/package.json',
    'site/package-lock.json',
    'routes/directing/package.json',
    'docs/Cargo.toml',
    'site/Cargo.lock',
    'docs/pyproject.toml',
    'docs/requirements.txt',
    'docs/requirements-lint.txt',
    'site/requirements-dev.txt',
    'docs/Dockerfile',
    'site/Dockerfile.prod',
    'docs/.gitattributes',
    'site/.gitattributes',
  ];
  for (const p of buildOrDepInAnyDir) {
    assert.equal(isWindowsSkippablePath(p, { gitNull: true }), false, `构建/依赖文件不得跳过 Windows CI：${p}`);
    assert.equal(isPureDocOrSitePath(p, { gitNull: true }), false, `构建/依赖文件不得跳过渲染 CI：${p}`);
    const r = classifyCiPaths(['README.md', p], { gitNull: true });
    assert.equal(r.run_windows, true, `混入 ${p} 时必触发 run_windows=true`);
    assert.equal(r.run_render, true, `混入 ${p} 时必触发 run_render=true`);
  }
});

test('空变更列表 fail-closed：输出 run_render=true 与 run_windows=true，绝不因空输入跳过 CI', () => {
  const r = classifyCiPaths([], { gitNull: true });
  assert.equal(r.docs_or_site_only, false);
  assert.equal(r.run_render, true);
  assert.equal(r.run_windows, true);
  const r2 = classifyCiPaths(['', ''], { gitNull: true });
  assert.equal(r2.docs_or_site_only, false);
  assert.equal(r2.run_render, true);
  assert.equal(r2.run_windows, true);
});

test('CLI：--null 与真实 git diff -z 管道兼容中文路径并只输出三行 GITHUB_OUTPUT 键值', t => {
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
  assert.equal(r1.stdout, 'docs_or_site_only=true\nrun_render=false\nrun_windows=false\n');

  // 混入许可/导演文档/案例说明 → 触发渲染与全量检查，但仍安全跳过 Windows CI
  fs.mkdirSync(path.join(root, 'routes/directing'), { recursive: true });
  fs.mkdirSync(path.join(root, 'cases'), { recursive: true });
  fs.writeFileSync(path.join(root, 'REUSE.toml'), 'version = 1\n');
  fs.writeFileSync(path.join(root, 'routes/directing/DIRECTING.md'), '# directing\n');
  fs.writeFileSync(path.join(root, 'cases/NOTICES.md'), '# notices\n');
  git('add', '.');
  git('commit', '-q', '-m', 'add license and directing docs');
  const head2 = git('rev-parse', 'HEAD');
  const diffBuf2 = execFileSync('git', ['-C', root, 'diff', '-z', '--name-only', '--no-renames', `${base}...${head2}`]);
  const r2 = spawnSync(process.execPath, [CLI, '--null'], { input: diffBuf2, encoding: 'utf8' });
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, 'docs_or_site_only=false\nrun_render=true\nrun_windows=false\n');

  // 再混入一个代码文件 → 必须切回 run_render=true 且 run_windows=true
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools/x.mjs'), 'export const x = 1;\n');
  git('add', '.');
  git('commit', '-q', '-m', 'add code');
  const head3 = git('rev-parse', 'HEAD');
  const diffBuf3 = execFileSync('git', ['-C', root, 'diff', '-z', '--name-only', '--no-renames', `${base}...${head3}`]);
  const r3 = spawnSync(process.execPath, [CLI, '--null'], { input: diffBuf3, encoding: 'utf8' });
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(r3.stdout, 'docs_or_site_only=false\nrun_render=true\nrun_windows=true\n');
});
