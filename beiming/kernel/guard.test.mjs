import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkArchitecture } from './guard.mjs';

const tableFile = 'beiming/kernel/contracts/ownership/ownership.json';
const budgetFile = 'beiming/kernel/size-budget.json';
const guardFile = fileURLToPath(new URL('./guard.mjs', import.meta.url));
const registered = ['.', 'api', 'kernel', 'kernel/contracts', 'kernel/eval', 'sources', 'sources/core', 'api/nested'];

const cleanGitEnv = () => {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
    delete env[key];
  }
  return env;
};

function runGit(root, args) {
  const run = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env: cleanGitEnv(), windowsHide: true });
  assert.equal(run.status, 0, `git ${args.join(' ')} failed: ${run.stderr}`);
}

const componentEntries = (entries) => entries.filter((entry) => (
  entry !== '.' && (!entry.includes('/') || /^(?:kernel|sources)\/[^/]+$/.test(entry))
));

const defaultBudgetFor = (entries, evalFieldDebt = []) => ({
  format: 'beiming-size-budget/0.1',
  components: Object.fromEntries(componentEntries(entries).map((entry) => [`beiming/${entry}`, { baselineLines: 10, maxLines: 100 }])),
  evalFieldDebt,
});

function withFixture(check) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'beiming-guard-'));
  let initializing = true;
  const initialTracked = [];
  const put = (file, source, { track = true } = {}) => {
    const destination = path.join(root, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, source);
    if (!track) return;
    if (initializing) initialTracked.push(file);
    else runGit(root, ['add', '--', file]);
  };
  let customBudget = false;
  const setSizeBudget = (budget) => {
    customBudget = true;
    put(budgetFile, JSON.stringify(budget));
  };
  const setOwnership = (entries) => {
    put(tableFile, JSON.stringify({ entries: entries.map((entry) => ({ path: entry })) }));
    if (!customBudget) put(budgetFile, JSON.stringify(defaultBudgetFor(entries)));
  };
  try {
    runGit(root, ['init', '-q']);
    setOwnership(registered);
    mkdirSync(path.join(root, 'beiming/sources/core'), { recursive: true });
    put('engine/example.cjs', "// require('../beiming/api/public.mjs');\nrequire('./core/clock.cjs');\n");
    put('engine/sub/activity.py', '"""import beiming\nfrom beiming import api"""\n# import beiming\nimport os\n');
    put('cases/vendor/example.mjs', "import '../../beiming/api/public.mjs';\n");
    put('cases/source/example.py', 'from beiming import api\n');
    put('beiming/api/public.mjs', [
      "import '../kernel/eval/frame.mjs';",
      "import 'node:fs';",
      "import 'external-package';",
    ].join('\n'));
    put('beiming/kernel/eval/frame.mjs', [
      "// import 'three'; const material = 0;",
      "const label = true ? 'material' : '';",
      'const pattern = () => /shader/;',
      'const record = { value: label };',
      'const description = `material ${record.value}`;',
    ].join('\n'));
    put('beiming/kernel/eval/frame.test.mjs', "import 'three'; const material = 0;\n");
    put('beiming/kernel/eval/tests/test_frame.py', 'import bpy\nroughness = 0\n');
    initializing = false;
    runGit(root, ['add', '--', ...initialTracked]);
    const track = (...files) => runGit(root, ['add', '--', ...files]);
    check({ root, put, setOwnership, setSizeBudget, track });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function problemsFor(root, rule) {
  const result = checkArchitecture(root);
  assert.equal(result.ok, false);
  assert.ok(result.scannedFiles > 0);
  assert.ok(result.problems.length > 0);
  for (const problem of result.problems) {
    assert.equal(problem.rule, rule);
    assert.ok(problem.message.length > 0);
  }
  return result.problems;
}

test('正向夹具通过，归档区不计入扫描', () => {
  withFixture(({ root }) => {
    assert.deepEqual(checkArchitecture(root), { ok: true, problems: [], scannedFiles: 6 });
  });
});

test('目录归属守卫双向检查指定层级', () => {
  withFixture(({ root, put, setOwnership }) => {
    setOwnership([...registered, 'jobs', 'sources/blender', 'kernel/extra']);
    put('beiming/unregistered/README.md', '');
    put('beiming/kernel/unregistered/README.md', '');
    put('beiming/sources/unregistered/README.md', '');
    put('beiming/api/local/deeper/README.md', '');
    const problems = problemsFor(root, 'ownership-dirs');
    assert.deepEqual(problems.map(({ file }) => file).sort(), [
      'beiming/jobs',
      'beiming/kernel/extra',
      'beiming/kernel/unregistered',
      'beiming/sources/blender',
      'beiming/sources/unregistered',
      'beiming/unregistered',
    ]);
    assert.match(problems.find(({ file }) => file === 'beiming/jobs').message, /已登记的目录不存在/);
    assert.match(problems.find(({ file }) => file === 'beiming/unregistered').message, /目录未登记归属/);
  });
});

test('旧目录反向引用涵盖各类导入和重导出', () => {
  withFixture(({ root, put }) => {
    put('engine/static.js', "import local, { name as other } /* 注释 */ from '../beiming/api/public.mjs';\n");
    put('tools/dynamic.mjs', "const api = import /* 注释 */ (`../beiming/api/public.mjs`);\n");
    put('tools/dynamic-joined.mjs', "const api = import('../beiming/' + 'api/public.mjs');\n");
    put('routes/require.cjs', "const api = require('../beiming/api/public.mjs');\n");
    put('films/side-effect.mjs', "import '../beiming/api/public.mjs';\n");
    put('site/reexport.mjs', "export * as api from '/beiming/api/public.mjs';\n");
    put('cases/vendor-copy.py', 'import os, beiming.api as api\n');
    put('engine/from.py', 'from ..beiming.api import public\n');
    put('engine/from-parent.py', 'from .. import (os, beiming as api)\n');
    put('engine/from-absolute.py', 'from beiming import api\n');
    assert.deepEqual(problemsFor(root, 'no-reverse-import').map(({ file }) => file).sort(), [
      'cases/vendor-copy.py',
      'engine/from-absolute.py',
      'engine/from-parent.py',
      'engine/from.py',
      'engine/static.js',
      'films/side-effect.mjs',
      'routes/require.cjs',
      'site/reexport.mjs',
      'tools/dynamic-joined.mjs',
      'tools/dynamic.mjs',
    ]);
  });
});

test('新目录禁止引用仓库内的任何外部模块', () => {
  withFixture(({ root, put }) => {
    put('beiming/api/outside.mjs', [
      "import '../../engine/core-extra/clock.mjs';",
      "import '../../engine/render/lib/errors.mjs.backup';",
      "import '../../tools/qa/../other/check.mjs';",
      "import '../../package.json';",
    ].join('\n'));
    put('beiming/api/outside.py', 'from tools.private import helpers\n');
    const problems = problemsFor(root, 'no-legacy-import');
    assert.equal(problems.length, 5);
    for (const target of ['engine/core-extra/clock.mjs', 'engine/render/lib/errors.mjs.backup', 'tools/other/check.mjs', 'package.json', 'tools/private']) {
      assert.ok(problems.some(({ message }) => message.endsWith(`（${target}）`)), target);
    }
  });
});

test('求值核禁止图形库、帧源、宿主以及材质和灯光字段', () => {
  withFixture(({ root, put }) => {
    put('beiming/kernel/eval/unsafe.mjs', [
      "import 'three/addons/node.js';",
      "import('playwright');",
      "export * from '../../sources/core/index.mjs';",
      "import '../../host/index.mjs';",
      "const surface = { 'shader': '', ['roughness']: 0, metalness: 0 };",
      'const { surfaceMaterial } = surface;',
      'const output = `result ${surface.lightIntensity}`;',
    ].join('\n'));
    put('beiming/kernel/eval/unsafe.py', 'from bpy import data\noutput = {"material": None}\n');
    const problems = problemsFor(root, 'eval-pure');
    assert.equal(problems.length, 11);
    for (const value of ['three/addons/node.js', 'playwright', '../../sources/core/index.mjs', '../../host/index.mjs', 'surfaceMaterial', 'shader', 'roughness', 'metalness', 'lightIntensity', 'bpy', 'material']) {
      assert.ok(problems.some(({ message }) => message.endsWith(`（${value}）`)), value);
    }
  });
});

test('CLI 的 --root 和 --json 反映通过与违例的退出状态', () => {
  withFixture(({ root, put }) => {
    const run = () => spawnSync(process.execPath, [guardFile, '--root', root, '--json'], { encoding: 'utf8' });
    const clean = run();
    assert.equal(clean.status, 0, clean.stderr);
    assert.deepEqual(JSON.parse(clean.stdout), { ok: true, problems: [], scannedFiles: 6 });
    put('tools/reverse.mjs', "import '../beiming/api/public.mjs';\n");
    const violation = run();
    assert.equal(violation.status, 1, violation.stderr);
    const result = JSON.parse(violation.stdout);
    assert.equal(result.ok, false);
    assert.equal(result.scannedFiles, 7);
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].rule, 'no-reverse-import');
  });
});

test('核心目录不再存在旧目录放行白名单，默认与拆仓模式均拦截旧导入', () => {
  withFixture(({ root, put }) => {
    const coreCli = 'beiming/sources/core/chassis/freeze.mjs';
    const coreGpu = 'beiming/sources/core/fncheck/gpu.mjs';
    put(coreCli, "import '../../../../tools/lib/cli.mjs';");
    put(coreGpu, "import '../../../../engine/render/lib/gpu.mjs';");
    const expected = [
      [coreCli, 'no-legacy-import'],
      [coreGpu, 'no-legacy-import'],
    ];
    assert.deepEqual(
      problemsFor(root, 'no-legacy-import').map((p) => [p.file, p.rule]).sort(),
      expected,
    );
    const strict = spawnSync(process.execPath, [guardFile, '--root', root, '--json', '--standalone'], { encoding: 'utf8' });
    assert.equal(strict.status, 1);
    const strictResult = JSON.parse(strict.stdout);
    assert.equal(strictResult.ok, false);
    assert.deepEqual(
      strictResult.problems.map((p) => [p.file, p.rule]).sort(),
      expected,
    );
  });
});

test('原已锁卡自测路径不再存在白名单，默认与拆仓模式均拦截旧目录回退导入', () => {
  withFixture(({ root, put, setOwnership }) => {
    setOwnership([...registered, 'cards']);
    const retiredLockedCardTests = [
      ['beiming/cards/assembly/explode/selftest.test.mjs', "const PYTHON = fileURLToPath(new URL('../../../../tools/env/py.mjs', import.meta.url));"],
      ['beiming/cards/assembly/schedule/selftest.test.mjs', "const PYTHON = fileURLToPath(new URL('../../../../tools/env/py.mjs', import.meta.url));"],
      ['beiming/cards/camera/fit/blender_selftest.test.mjs', "const PYTHON = fileURLToPath(new URL('../../../../tools/env/py.mjs', import.meta.url));"],
      ['beiming/cards/camera/shake/selftest.test.mjs', "const PYTHON = fileURLToPath(new URL('../../../../tools/env/py.mjs', import.meta.url));"],
      ['beiming/cards/mechanism/page-det2d/selftest.test.mjs', "import { chromeArgs } from '../../../../engine/render/lib/gpu.mjs';"],
      ['beiming/cards/motion/snap/selftest.test.mjs', "const PYTHON = fileURLToPath(new URL('../../../../tools/env/py.mjs', import.meta.url));"],
      ['beiming/cards/post/bloom/selftest.test.mjs', "import { launchBrowser } from '../../../../engine/render/lib/gpu.mjs';"],
      ['beiming/cards/post/volumetric/selftest.test.mjs', "import { launchBrowser } from '../../../../engine/render/lib/gpu.mjs';"],
    ];
    for (const [file, source] of retiredLockedCardTests) put(file, `${source}\n`);
    const expected = retiredLockedCardTests
      .map(([file]) => [file, 'no-legacy-import'])
      .sort((a, b) => a[0].localeCompare(b[0]));
    assert.deepEqual(
      problemsFor(root, 'no-legacy-import').map((p) => [p.file, p.rule]).sort((a, b) => a[0].localeCompare(b[0])),
      expected,
    );
    const strict = checkArchitecture(root, { standalone: true });
    assert.equal(strict.ok, false);
    assert.deepEqual(
      strict.problems.map((p) => [p.file, p.rule]).sort((a, b) => a[0].localeCompare(b[0])),
      expected,
    );
  });
});

test('真实仓库架构守卫通过', () => {
  const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
  const result = checkArchitecture(repoRoot);
  assert.ok(result.scannedFiles > 0);
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  const strict = checkArchitecture(repoRoot, { standalone: true });
  assert.equal(strict.ok, true);
  assert.deepEqual(strict.problems, []);
});

// 复核独立夹具：每组单独建最小归属表和源码，经命令行比对规则名与归责文件。
const reviewDirs = ['api', 'verify', 'host', 'kernel', 'kernel/contracts', 'kernel/eval', 'sources', 'sources/legacy-page'];
const legacyFile = 'engine/run.mjs';
const apiFile = 'beiming/api/run.mjs';
const apiPython = 'beiming/api/run.py';
const evalFile = 'beiming/kernel/eval/frame.mjs';
const evalPython = 'beiming/kernel/eval/frame.py';
const pageFile = 'beiming/sources/legacy-page/use.mjs';
const valueModule = { 'beiming/api/value.mjs': 'export {}' };
const qaPackage = { 'tools/qa/checks.py': 'ok = True' };
const [W, R, E] = ['no-legacy-import', 'no-reverse-import', 'eval-pure'];
const reviewCases = [
  ['M1', pageFile, "import '../../../engine/render/still.mjs'", W, { 'engine/render/still.mjs': 'export {}' }],
  ['M1', pageFile, "import '../../../engine/render/video.mjs'", W, { 'engine/render/video.mjs': 'export {}' }],
  ['M2', legacyFile, "await import(('../beiming/api/value.mjs'))", R, valueModule],
  ['M2', legacyFile, "await import(`../beiming/${'api'}/value.mjs`)", R, valueModule],
  ['M3', 'engine/run.cjs', "const spec={require(x){return x}}; spec.require('../beiming/api/value.mjs')", '', {}],
  ['M4', 'beiming/verify/run.cjs', "require('../../tools/qa')", W, { 'tools/qa/index.js': 'exports.ok=true' }],
  ['M4', apiPython, 'from tools.qa import checks', W, qaPackage],
  ['M5', apiPython, 'from tools import qa', W, qaPackage],
  ['M5', evalPython, 'from beiming import host', E, { 'beiming/host/adapter.py': 'ok=True' }],
  ['M6', apiPython, 'import site', '', { 'site/local.py': '' }],
  ['M6', apiFile, "import 'tools/helpers.mjs'", '', { 'node_modules/tools/package.json': '{"name":"tools"}', 'node_modules/tools/helpers.mjs': 'export {}' }],
  ['M7', evalFile, "const frame={}; frame['roughness']=1", E, {}],
  ['M7', evalPython, "frame={}\nframe['roughness']=1", E, {}],
  ['M8', evalFile, "if (true) /shader/.test('text')", '', {}],
  ['M9', evalFile, "import * as THREE from 'https://esm.sh/three@0.170.0'", E, {}],
];

// 判断标准库模块需要 Python 3.10 及以上；没有时只跳过依赖它的一组。
const pythonReady = [...['BEIMING_PYTHON', 'BEIMING_PY', 'PYTHON'].map((name) => process.env[name]).filter(Boolean), 'python3', 'python']
  .some((command) => spawnSync(command, ['-I', '-c', 'import sys; sys.exit(sys.version_info < (3, 10))'], { timeout: 30_000, windowsHide: true }).status === 0);

function withReviewFixture(files, check) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'beiming-guard-review-'));
  try {
    runGit(root, ['init', '-q']);
    for (const directory of reviewDirs) mkdirSync(path.join(root, 'beiming', directory), { recursive: true });
    const all = {
      [tableFile]: JSON.stringify({ entries: reviewDirs.map((entry) => ({ path: entry })) }),
      [budgetFile]: JSON.stringify(defaultBudgetFor(reviewDirs)),
      ...files,
    };
    for (const [file, source] of Object.entries(all)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
    runGit(root, ['add', '--', ...Object.keys(all)]);
    check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('复核独立夹具 15 组经命令行逐一符合期望', async (t) => {
  for (const [issue, file, source, rule, support] of reviewCases) {
    const skip = source === 'import site' && !pythonReady && '缺少 Python 3.10 及以上，无法判定标准库模块';
    await t.test(`${issue} ${source.replaceAll("\n", "; ")}`, { skip }, () => {
      withReviewFixture({ ...support, [file]: source }, (root) => {
        const run = spawnSync(process.execPath, [guardFile, '--root', root, '--json'], { encoding: 'utf8' });
        const actual = JSON.parse(run.stdout).problems.map((problem) => [problem.rule, problem.file]);
        assert.deepEqual(actual, rule ? [[rule, file]] : []);
        assert.equal(run.status, actual.length ? 1 : 0, run.stderr);
      });
    });
  }
});

test('不调用 Python 时按词法解析，复核夹具结论不变', () => {
  for (const [issue, file, source, rule, support] of reviewCases) {
    if (source === 'import site') continue;
    withReviewFixture({ ...support, [file]: source }, (root) => {
      const actual = checkArchitecture(root, { python: false }).problems.map((problem) => [problem.rule, problem.file]);
      assert.deepEqual(actual, rule ? [[rule, file]] : [], `${issue} ${source}`);
    });
  }
});

test('补充边界：成员调用、正则与除号、目录入口、网址包名和下标读写', () => {
  const cases = [
    [legacyFile, "module.require('../beiming/api/value.mjs')", [R]],
    [legacyFile, "import(prefix + '../beiming/api/value.mjs'); require(`../beiming/${name}`)", []],
    [legacyFile, "import(`${'../beiming/'}${`api/${'value'}`}.mjs`)", [R]],
    [apiFile, "require('../../engine/render/still'); import '../../engine/render/video/encode.mjs'", [W, W]],
    [apiFile, "import '../../engine/look/layers.js'", [W]],
    [apiFile, "const script = new URL('../../tools/env/py.mjs', import.meta.url);", [W]],
    ['beiming/api/run.ts', "import type Input from '../../tools/types';", [W]],
    ['beiming/api/run.tsx', "export type { Input } from '../../tools/types';", [W]],
    [apiFile, "await import(new URL('../../tools/lib/cli.mjs', import.meta.url))", [W]],
    [apiFile, "await import(new URL('../../tools/' + 'lib/cli.mjs', import.meta.url).href)", [W]],
    [apiFile, "const document = new URL('../../tools/guide.md', import.meta.url)", []],
    [apiFile, "import '../../engine/render/stills.mjs'", [W]],
    [apiFile, "import '../../engine/render'", [W]],
    [apiPython, 'from tools import private', [W]],
    [apiPython, "import importlib\nimportlib.import_module('engine.secret')", [W]],
    [evalFile, 'const ratio = width / height / 2; const fixed = /x/g;', []],
    [evalFile, 'for (const item of list) /material/.test(item)', []],
    [evalFile, 'const label = `${/shader/.source}`;', []],
    [evalFile, "if (frame['roughness'] === 1) frame.ok = true;", [E]],
    [evalFile, "frame['rough' + 'ness'] += 1", [E]],
    [evalFile, "const tags = ['roughness', 'material'];", []],
    [evalFile, "import 'https://cdn.jsdelivr.net/npm/three@0.170/build/three.module.js'", [E]],
    [evalFile, "import 'https://unpkg.com/@react-three/fiber@8'", [E]],
    [evalFile, "import 'https://esm.sh/lodash@4'", []],
    [evalPython, "value = frame['roughness']", [E]],
    [evalPython, 'def apply(material):\n    return 1', []],
  ];
  const support = { ...valueModule, 'engine/render/still.mjs': '', 'engine/look/layers.js': '', 'tools/private/__init__.py': '' };
  for (const options of [{}, { python: false }]) {
    for (const [file, source, rules] of cases) {
      withReviewFixture({ ...support, [file]: source }, (root) => {
        const actual = checkArchitecture(root, options).problems.map((problem) => [problem.rule, problem.file]);
        assert.deepEqual(actual, rules.map((rule) => [rule, file]), `${JSON.stringify(options)} ${source}`);
      });
    }
  }
});

test('二审八组边界：数字插值、可选链、同名文件与包优先级、标准库覆盖、拼接写键、of 除号与协议相对 URL', () => {
  const cases = [
    // M2: 数字字面量模板插值与算术拼接
    [legacyFile, 'await import(`../beiming/api/v${1}.mjs`)', [R], { 'beiming/api/v1.mjs': 'export const id = "v1";' }],
    [legacyFile, 'await import(`../beiming/api/v${0 + 1}.mjs`)', [R], { 'beiming/api/v1.mjs': 'export const id = "v1";' }],
    // M3: 可选链 module?.require 加载模块 vs 自定义对象可选链放行
    ['engine/run.cjs', "module?.require('../beiming/api/value.cjs')", [R], { 'beiming/api/value.cjs': 'module.exports = 1;' }],
    ['engine/run.cjs', "const spec = { require(x) { return x; } }; spec?.require('../beiming/api/value.cjs')", [], {}],
    // M4: CommonJS 同名文件 tools/qa.js 优先于目录 tools/qa/index.js
    ['beiming/api/run.cjs', "require('../../tools/qa')", [W], { 'tools/qa.js': 'module.exports = 1;', 'tools/qa/index.js': 'module.exports = 2;' }],
    ['beiming/api/run.cjs', "require('../../tools/qa/')", [W], { 'tools/qa.js': 'module.exports = 1;', 'tools/qa/index.js': 'module.exports = 2;' }],
    // M5: Python 常规包 tools/qa/__init__.py 优先于同名 tools/qa.py；仅有 tools/qa.py 时拒绝
    [apiPython, 'from tools import qa', [W], { 'tools/__init__.py': '', 'tools/qa.py': '', 'tools/qa/__init__.py': '' }],
    [apiPython, 'from tools import qa', [W], { 'tools/__init__.py': '', 'tools/qa.py': '' }],
    // Python 常量拼接下标读写在 AST 与词法模式下均拦下
    [evalPython, "frame = {}\nframe['rough' + 'ness'] = 1", [E], {}],
    [evalPython, "frame = {}\nvalue = frame['rough' + 'ness']", [E], {}],
    // M8: 合法标识符 of 后的除法保留后续禁用字段识别
    [evalFile, 'const of = 12; const frame = JSON.parse(\'{"shader":2}\'); const out = of / frame.shader / 2;', [E], {}],
    // M9: 浏览器协议相对 // URL 导入按网络包名判定，不误归为仓库路径
    [evalFile, "import '//esm.sh/three@0.170.0'", [E], {}],
    [evalFile, "import '//esm.sh/lodash@4'", [], {}],
  ];
  for (const options of [{}, { python: false }]) {
    for (const [file, source, rules, extra] of cases) {
      withReviewFixture({ ...valueModule, ...extra, [file]: source }, (root) => {
        const actual = checkArchitecture(root, options).problems.map((problem) => [problem.rule, problem.file]);
        assert.deepEqual(actual, rules.map((rule) => [rule, file]), `${JSON.stringify(options)} ${source}`);
      });
    }
  }
  if (pythonReady) {
    // M6: 仓库根存在常规包 statistics/__init__.py 时覆盖标准库应报白名单违例；仅存在命名空间目录 statistics/local.py 时走标准库放行
    withReviewFixture({ [apiPython]: 'import statistics', 'statistics/__init__.py': '' }, (root) => {
      const actual = checkArchitecture(root).problems.map((problem) => [problem.rule, problem.file]);
      assert.deepEqual(actual, [[W, apiPython]]);
    });
    withReviewFixture({ [apiPython]: 'import statistics', 'statistics/local.py': '' }, (root) => {
      const actual = checkArchitecture(root).problems.map((problem) => [problem.rule, problem.file]);
      assert.deepEqual(actual, []);
    });
  }
});

test('反例一：组件源码超出体量预算时报错并给出修复指引，测试和文档不计入行数', () => {
  withFixture(({ root, put, setSizeBudget }) => {
    const budget = defaultBudgetFor(registered);
    budget.components['beiming/kernel/eval'] = { baselineLines: 40, maxLines: 100 };
    setSizeBudget(budget);

    // 测试文件与 Markdown 文档不计入源码行数。
    const largeTest = Array.from({ length: 200 }, (_, i) => `const testLine${i} = ${i};`).join('\n');
    const largeDoc = Array.from({ length: 200 }, (_, i) => `文档第 ${i} 行`).join('\n');
    put('beiming/kernel/eval/extra.test.mjs', largeTest);
    put('beiming/kernel/eval/NOTES.md', largeDoc);
    assert.deepEqual(checkArchitecture(root).problems, []);

    // 源码超出上限即判红，报错含组件名、现有行数、上限与处理建议。
    const manyLines = Array.from({ length: 120 }, (_, i) => `export const step${i} = ${i};`).join('\n');
    put('beiming/kernel/eval/extra.mjs', manyLines);
    const problems = problemsFor(root, 'size-budget');
    assert.equal(problems.length, 1);
    assert.equal(problems[0].file, 'beiming/kernel/eval');
    assert.match(problems[0].message, /beiming\/kernel\/eval/);
    assert.match(problems[0].message, /125 行/);
    assert.match(problems[0].message, /100 行/);
    assert.match(problems[0].message, /拆分模块/);
    assert.match(problems[0].message, /写明理由/);

    // 调高上限但未写理由仍报错；写明理由后放行。
    budget.components['beiming/kernel/eval'] = { baselineLines: 40, maxLines: 200 };
    setSizeBudget(budget);
    const noReason = problemsFor(root, 'size-budget');
    assert.match(noReason[0].message, /reason/);

    budget.components['beiming/kernel/eval'] = {
      baselineLines: 40,
      maxLines: 200,
      reason: '新增分段插值实现',
    };
    setSizeBudget(budget);
    assert.deepEqual(checkArchitecture(root).problems, []);
  });
});

test('体量预算只统计 Git 跟踪文件：未跟踪生成文件与软链接不计入，LF/CRLF 与末尾换行计数一致，Git 不可用时报错退出', () => {
  withFixture(({ root, put, setSizeBudget, track }) => {
    const budget = defaultBudgetFor(registered);
    // frame.mjs 为 5 行，预算设 10 行，留出 5 行余量便于精确检验。
    budget.components['beiming/kernel/eval'] = { baselineLines: 8, maxLines: 10 };
    setSizeBudget(budget);

    // .gitignore 忽略的生成文件与普通未跟踪源码都不计入体量预算。
    put('.gitignore', 'beiming/**/out/\n');
    const hugeGenerated = Array.from({ length: 200 }, (_, i) => `export const gen${i} = ${i};`).join('\n');
    put('beiming/kernel/eval/out/generated.mjs', hugeGenerated, { track: false });
    put('beiming/kernel/eval/untracked.mjs', hugeGenerated, { track: false });
    assert.deepEqual(checkArchitecture(root).problems, []);

    // 软链接（无论是否被 Git 跟踪，指向文件或目录）一律不计入体量预算。
    put('engine/big-target.mjs', hugeGenerated);
    const trackedLink = 'beiming/kernel/eval/linked.mjs';
    symlinkSync(path.join(root, 'engine/big-target.mjs'), path.join(root, trackedLink));
    track(trackedLink);
    const untrackedLink = 'beiming/kernel/eval/untracked-link.mjs';
    symlinkSync(path.join(root, 'engine/big-target.mjs'), path.join(root, untrackedLink));
    assert.deepEqual(checkArchitecture(root).problems, []);

    // LF / CRLF、有无末尾换行：5 行内容在四种格式下均计为 5 行（5 + 5 = 10 通过；再加 1 行均计为 6 行即 11 > 10 触发超限）。
    const fiveLines = ['export const a = 1;', 'export const b = 2;', 'export const c = 3;', 'export const d = 4;', 'export const e = 5;'];
    for (const [label, content] of [
      ['LF 无末尾换行', fiveLines.join('\n')],
      ['LF 有末尾换行', `${fiveLines.join('\n')}\n`],
      ['CRLF 无末尾换行', fiveLines.join('\r\n')],
      ['CRLF 有末尾换行', `${fiveLines.join('\r\n')}\r\n`],
    ]) {
      put('beiming/kernel/eval/eol.mjs', content);
      assert.deepEqual(checkArchitecture(root).problems, [], `${label} 应计为 5 行且不超限`);

      const sixContent = content.includes('\r\n')
        ? (content.endsWith('\r\n') ? `${content}export const f = 6;\r\n` : `${content}\r\nexport const f = 6;`)
        : (content.endsWith('\n') ? `${content}export const f = 6;\n` : `${content}\nexport const f = 6;`);
      put('beiming/kernel/eval/eol.mjs', sixContent);
      const over = problemsFor(root, 'size-budget');
      assert.equal(over.length, 1, label);
      assert.match(over[0].message, /11 行/, label);
    }

    // Git 不可用时报错，不静默回退成遍历目录。
    put('beiming/kernel/eval/eol.mjs', fiveLines.join('\n'));
    const noGit = checkArchitecture(root, { git: 'beiming-nonexistent-git-command' });
    assert.equal(noGit.ok, false);
    assert.ok(noGit.problems.some((p) => p.rule === 'size-budget' && /git ls-files/.test(p.message)));
  });

  // 非 Git 目录经 CLI 执行时报错退出（非零退出码），不回退目录遍历。
  const nonGitRoot = mkdtempSync(path.join(os.tmpdir(), 'beiming-guard-nogit-'));
  try {
    mkdirSync(path.join(nonGitRoot, 'beiming/kernel/contracts/ownership'), { recursive: true });
    mkdirSync(path.join(nonGitRoot, 'beiming/kernel/eval'), { recursive: true });
    mkdirSync(path.join(nonGitRoot, 'beiming/api'), { recursive: true });
    mkdirSync(path.join(nonGitRoot, 'beiming/sources/core'), { recursive: true });
    writeFileSync(path.join(nonGitRoot, tableFile), JSON.stringify({ entries: registered.map((entry) => ({ path: entry })) }));
    writeFileSync(path.join(nonGitRoot, budgetFile), JSON.stringify(defaultBudgetFor(registered)));
    const cliRun = spawnSync(process.execPath, [guardFile, '--root', nonGitRoot, '--json'], { encoding: 'utf8', env: cleanGitEnv() });
    assert.equal(cliRun.status, 1);
    const parsed = JSON.parse(cliRun.stdout);
    assert.equal(parsed.ok, false);
    assert.ok(parsed.problems.some((p) => p.rule === 'size-budget' && /git ls-files/.test(p.message)));
  } finally {
    rmSync(nonGitRoot, { recursive: true, force: true });
  }
});

test('反例二：求值核只拦实际字段读写与契约键，普通变量名、函数名与非整词不误报', () => {
  withFixture(({ root, put }) => {
    put('beiming/kernel/eval/clean.mjs', [
      '// albedo metallic emission light intensity',
      '/* pointLight surfaceMaterial roughness */',
      "const status = 'invalid flight or settling interval';",
      "const text = 'albedo';",
      'const re = /light/;',
      'const lightweight = 1;',
      'const pulseIntensity = 2;',
      'export function flightPriority(radial) { return radial + lightweight + pulseIntensity; }',
      'export function pulseIntensityScale(material) { const { ok: pulseIntensityAlias, ...lightRest } = material; return { lightweight: true, value: pulseIntensityAlias ? pulseIntensity : lightweight, ...lightRest }; }',
      'const propCheck = (obj) => obj.lightweight;',
    ].join('\n'));
    put('beiming/kernel/eval/clean.py', [
      '# albedo emission light',
      'lightweight = 1',
      'pulse_intensity = 2',
      'def light_helper(material, roughness=0):',
      '    items = {lightweight, pulse_intensity}',
      '    return len(items) + material + roughness',
    ].join('\n'));
    for (const options of [{}, { python: false }]) {
      assert.deepEqual(checkArchitecture(root, options).problems, [], JSON.stringify(options));
    }

    put('beiming/kernel/eval/bad.mjs', [
      'export function readContract(obj, x) {',
      '  const { albedo } = x;',
      '  const a = obj.emission;',
      "  const b = obj['material'];",
      '  const cfg = { roughness: 1, metallic: 0.5, pointLight: { intensity: 1.5 } };',
      '  return [albedo, a, b, cfg];',
      '}',
    ].join('\n'));
    put('beiming/kernel/eval/bad.py', [
      '# albedo emission light',
      'def sample(obj):',
      '    a = obj.emission',
      "    b = obj['roughness']",
      "    return {'metallic': 0.5, 'intensity': 2.0, 'light': a, 'light_dir': b}",
    ].join('\n'));

    for (const options of [{}, { python: false }]) {
      const problems = checkArchitecture(root, options).problems;
      assert.ok(problems.length > 0);
      assert.ok(problems.every((p) => p.rule === 'eval-pure'));
      for (const expected of ['albedo', 'emission', 'material', 'roughness', 'metallic', 'pointLight', 'intensity', 'light_dir', 'light']) {
        assert.ok(problems.some((p) => p.message.endsWith(`（${expected}）`)), `${JSON.stringify(options)} missing ${expected}`);
      }
    }
  });
});

test('反例三：求值核欠账清单只许缩短，不得变长或新增项', () => {
  withFixture(({ root, put, setSizeBudget }) => {
    // 默认空基线下，向欠账清单写入任何项即判红（同时验证 CLI）。
    const grown = defaultBudgetFor(registered, [
      { file: 'beiming/kernel/eval/frame.mjs', field: 'albedo' },
    ]);
    setSizeBudget(grown);
    const cliRun = spawnSync(process.execPath, [guardFile, '--root', root, '--json'], { encoding: 'utf8' });
    assert.equal(cliRun.status, 1);
    const cliResult = JSON.parse(cliRun.stdout);
    assert.equal(cliResult.ok, false);
    assert.ok(cliResult.problems.some((p) => p.rule === 'eval-debt-growth'));

    // 在非空历史基线下：维持或缩短通过，变长或换入新项判红。
    const legacyFile = 'beiming/kernel/eval/legacy.mjs';
    const baseline = [{ file: legacyFile, field: 'material' }];
    put(legacyFile, 'export const spec = { material: 1 };\n');

    setSizeBudget(defaultBudgetFor(registered, baseline));
    assert.deepEqual(checkArchitecture(root, { evalFieldDebtBaseline: baseline }).problems, []);

    put(legacyFile, 'export const spec = { factor: 1 };\n');
    setSizeBudget(defaultBudgetFor(registered, []));
    assert.deepEqual(checkArchitecture(root, { evalFieldDebtBaseline: baseline }).problems, []);

    put(legacyFile, 'export const spec = { material: 1, albedo: 2 };\n');
    setSizeBudget(defaultBudgetFor(registered, [
      { file: legacyFile, field: 'material' },
      { file: legacyFile, field: 'albedo' },
    ]));
    const expanded = checkArchitecture(root, { evalFieldDebtBaseline: baseline });
    assert.equal(expanded.ok, false);
    assert.ok(expanded.problems.some((p) => p.rule === 'eval-debt-growth'));

    setSizeBudget(defaultBudgetFor(registered, [
      { file: legacyFile, field: 'albedo' },
    ]));
    const replaced = checkArchitecture(root, { evalFieldDebtBaseline: baseline });
    assert.equal(replaced.ok, false);
    assert.ok(replaced.problems.some((p) => p.rule === 'eval-debt-growth'));
  });
});
