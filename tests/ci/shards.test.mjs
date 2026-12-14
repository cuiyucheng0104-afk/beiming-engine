// tests/ci/shards.mjs 的分片表与 tests/ci/shard-tests.mjs（audio:python 域 a / b 两片的执行器）。全部离线，不在本机跑真实的渲染测试：
// 1) audio:python 二分：并集 = 全集（0 遗漏）、交集为空（0 重复）、两片均衡、与输入顺序无关；
// 2) planCi：全量 = 三张分片表；分流是全量的子集，未认领的域由兜底片接住，只改测试不跑冒烟，空矩阵退回全量；
// 3) shard-tests.mjs 在夹具仓库上真跑：只跑本片的文件，另一片的失败不影响本片，参数错误退出码 2。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { discover, resolvePython } from '../../tools/run-tests.mjs';
import { makeRepo, runNode, REPO } from './helpers.mjs';
import { UNIT_LEGS, RENDER_LEGS, WINDOWS_LEGS, GOLDEN_PIXEL_PATHS, isGoldenPixelPath, splitAudioPy, planCi } from './shards.mjs';

const AUDIO_PY = discover(REPO).find(s => s.id === 'audio:python')?.files ?? [];
const parts = (plan, m) => plan[m].map(l => l.part);

test('audio:python 域按稳定文件名排序二分：a ∪ b == 全部 audio python 测试、a ∩ b == ∅、两片均衡且与输入顺序无关', () => {
  assert.ok(AUDIO_PY.length >= 30, `audio:python 应有三十多个测试文件，现在是 ${AUDIO_PY.length}`);
  const { a, b } = splitAudioPy(AUDIO_PY);
  assert.deepEqual([...a, ...b].sort(), [...AUDIO_PY].sort(), 'a ∪ b 必须严格等于全部 audio:python 测试文件（0 遗漏）');
  assert.deepEqual(a.filter(f => b.includes(f)), [], 'a ∩ b 必须为空（0 重复）');
  assert.equal(a.length + b.length, AUDIO_PY.length);
  assert.ok(a.length > 0 && b.length > 0 && Math.abs(a.length - b.length) <= 1, `两片数量差不得超过 1：a=${a.length}, b=${b.length}`);
  assert.deepEqual(splitAudioPy([...AUDIO_PY].reverse()), { a, b }, '稳定排序二分与输入顺序无关');
});

test('planCi：全量 = 三张分片表（render 按 LPT 耗时降序置顶 golden 与 smoke）；分流是全量的子集、未认领的域由兜底片接住、只改测试同时跳过 smoke 与 golden、空矩阵退回全量', () => {
  const full = planCi({ full: true });
  for (const [m, legs] of [['unit', UNIT_LEGS], ['render', RENDER_LEGS], ['windows', WINDOWS_LEGS]]) assert.deepEqual(parts(full, m), legs.map(l => l.part), `${m} 全量就是分片表`);
  assert.deepEqual(parts(full, 'render'), [
    'golden', 'smoke', 'tests-engine', 'tests-render-env', 'tests-rest', 'tests-audio',
  ], 'RENDER_LEGS 须按实测耗时 LPT 降序置顶');
  assert.ok(RENDER_LEGS.every(l => !l.shard), 'render 不再有域内分片：beiming 域只剩 beiming/cards/，归 unit-node24');
  assert.deepEqual(parts(full, 'windows'), [
    'core', 'tests-beiming', 'tests-rest', 'tests-core-media', 'tests-audio-py-a',
    'tests-audio-py-b', 'tests-offscreen', 'tests-api-prod', 'tests-audio-node', 'tests-agent-layer',
  ], 'WINDOWS_LEGS 须按 LPT 耗时降序置顶并完成 audio:python 二分与纯 Node 域拆分');
  assert.equal(full.windows.find(l => l.part === 'tests-audio-py-a').shard, 'a');
  assert.equal(full.windows.find(l => l.part === 'tests-audio-py-b').shard, 'b');
  assert.equal(full.windows.find(l => l.part === 'tests-audio-node').tests_args, '--only audio --kind node');
  assert.equal(full.windows.find(l => l.part === 'tests-api-prod').needs_python, false);
  assert.equal(full.windows.find(l => l.part === 'tests-offscreen').needs_python, false);
  assert.equal(full.windows.find(l => l.part === 'tests-rest').needs_python, true);
  assert.equal(full.unit.find(l => l.part === 'tests-audio').tests_args, '--only audio --kind node', 'unit tests-audio 仅跑 Node 音频测试');
  assert.equal(full.full, true);
  const shape = p => [parts(p, 'unit'), parts(p, 'render'), parts(p, 'windows')];
  assert.deepEqual([planCi({ domains: ['beiming', 'audio', 'tools'], testOnly: true }), planCi({ domains: ['audio'] }), planCi({ domains: ['offscreen'], testOnly: true }), planCi({ domains: ['engine', 'film'], testOnly: true }), planCi({ domains: ['production'], testOnly: true }), planCi({ domains: ['governance', 'production'], testOnly: true }), planCi({ domains: ['c-style', 'style', 'cli'], testOnly: true })].map(shape), [
    [['tests-beiming', 'tests-audio', 'tests-rest'], ['tests-rest', 'tests-audio'], ['core', 'tests-beiming', 'tests-rest', 'tests-audio-py-a', 'tests-audio-py-b', 'tests-audio-node']],
    [['tests-audio'], ['golden', 'smoke', 'tests-audio'], ['core', 'tests-audio-py-a', 'tests-audio-py-b', 'tests-audio-node']],
    [['tests-rest'], ['tests-rest'], ['core', 'tests-offscreen']],
    [['tests-media', 'tests-rest'], ['tests-engine', 'tests-rest'], ['core', 'tests-core-media']],
    [['tests-rest'], ['tests-rest'], ['core', 'tests-api-prod']],
    [['tests-rest'], ['tests-rest'], ['core', 'tests-api-prod']],
    [['tests-rest'], ['tests-rest'], ['core', 'tests-core-media']],
  ]);
  // 不属于任何分片的域：unit 与 windows 由兜底片接住，render 没有可跑的路就退回全量
  assert.deepEqual(shape(planCi({ domains: ['tools'] })), [['tests-rest'], ['golden', 'smoke', 'tests-rest'], ['core', 'tests-rest']], '改了代码默认（needGolden=true）照跑金标准与冒烟');
  assert.deepEqual(shape(planCi({ domains: ['beiming'], needGolden: false })), [['tests-beiming'], ['smoke'], ['core', 'tests-beiming']], 'needGolden=false 仅跳过 golden、保留 smoke');
  assert.deepEqual(shape(planCi({ domains: ['agent-layer'], needGolden: false })), [['tests-rest'], ['smoke'], ['core', 'tests-agent-layer']], '纯单测域非 testOnly + needGolden=false 保留 smoke 不退回全量');
  assert.deepEqual(planCi({ full: true, needGolden: false }), full, 'full=true 时忽略 needGolden=false，强制保留 golden');
  assert.equal(planCi({ domains: ['ci'], testOnly: true }).full, true, 'render 矩阵为空（只改了纯单测域的测试）时退回全量');
  assert.deepEqual(planCi({ domains: ['ci'], testOnly: true }), full);
  assert.ok(GOLDEN_PIXEL_PATHS.includes('routes/a-webgl/template') && GOLDEN_PIXEL_PATHS.includes('tools/baseline/sets.json'));
  assert.equal(isGoldenPixelPath('routes/a-webgl/template/x.js'), true);
  assert.equal(isGoldenPixelPath('beiming/cards/x.mjs'), false);
  for (const p of [planCi({ domains: ['beiming', 'audio', 'tools'], testOnly: true }), planCi({ domains: ['render', 'env'] })]) {
    assert.deepEqual(p.windows.map(l => l.part), ['core', ...p.windows.map(l => l.part).slice(1)], 'core 始终排在 windows 计划里');
    for (const m of ['unit', 'render', 'windows']) assert.ok(parts(p, m).every(part => parts(full, m).includes(part)), `${m} 的分流计划必须是全量的子集`);
    assert.ok(!p.render.some(l => l.part === 'smoke' || l.part === 'golden') || !p.test_only);
  }
});

test('shard-tests.mjs：只支持 audio:python 的 a / b 片，其余参数（含 beiming 等不再分片的域）一律退出码 2，--help 退出 0', async t => {
  const { root, cleanup } = makeRepo({ 'tests/audio/test_a1.py': 'import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): self.assertTrue(True)\n' });
  t.after(cleanup);
  const bad = await Promise.all([
    ['--domain', 'audio', '--kind', 'python', '--part', 'c'], ['--part', 'a'], ['--domain', 'beiming', '--part', 'a'],
    ['--domain', 'audio', '--part', 'a'], ['--bogus'], ['--domain', 'audio', '--kind', 'python', '--part', 'a', '--require', 'no-such-cap'],
  ].map(args => runNode(path.join(REPO, 'tests/ci/shard-tests.mjs'), ['--root', root, ...args])));
  assert.deepEqual(bad.map(r => r.code), [2, 2, 2, 2, 2, 2], bad.map(r => r.stderr).join('\n'));
  assert.equal((await runNode(path.join(REPO, 'tests/ci/shard-tests.mjs'), ['--help'])).code, 0);
});

// 当外层测试（如 pre-push-policy.test.mjs）在 process.env 注入仅对其私有临时仓库有效的相对路径 BEIMING_PYTHON 时，
// 在当前 REPO 工作目录下无法解析该相对路径；此时仅清除失效的相对变量并回落到 REPO 正常 Python 解析结果（有效变量或绝对路径原样透传）。
function fixturePyEnv() {
  const overrides = {};
  for (const key of ['BEIMING_PYTHON', 'BEIMING_PY', 'PYTHON']) {
    const val = (process.env[key] || '').trim();
    if (!val) continue;
    if ((val.includes('/') || val.includes('\\')) && !path.isAbsolute(val) && !fs.existsSync(val)) {
      overrides[key] = '';
    }
  }
  if (!Object.keys(overrides).length) return {};
  const fallback = resolvePython(REPO, null, { env: { ...process.env, ...overrides } });
  if (fallback && fallback.pre.length === 0) {
    overrides.BEIMING_PYTHON = (fallback.cmd.includes('/') || fallback.cmd.includes('\\')) ? path.resolve(fallback.cmd) : fallback.cmd;
  }
  return overrides;
}

test('shard-tests.mjs（audio:python）：在夹具仓库上真跑——按稳定路径二分且串行标记单独跑，另一片失败不影响本片', async t => {
  const pyOk = name => `import unittest\nclass T(unittest.TestCase):\n    def test_${name}(self): self.assertTrue(True)\n`;
  const pyFail = name => `import unittest\nclass T(unittest.TestCase):\n    def test_${name}(self): self.fail('${name} 故意失败')\n`;
  const { root, cleanup } = makeRepo({
    'tests/audio/test_a1.py': pyOk('a1'),
    'tests/audio/test_b1.py': pyFail('b1'),
    'tests/audio/test_c1.py': `BEIMING_TEST_SERIAL = '独占'\n${pyOk('c1')}`,
    'tests/audio/test_d1.py': pyOk('d1'),
  });
  t.after(cleanup);
  const pyEnv = fixturePyEnv();
  const report = name => path.join(root, 'out', `${name}.json`);
  const runAudio = (part, name, extra = []) => runNode(path.join(REPO, 'tests/ci/shard-tests.mjs'), ['--root', root, '--domain', 'audio', '--kind', 'python', '--part', part, '--parallel', '--report', report(name), ...extra], { env: pyEnv });
  const a = await runAudio('a', 'audio-a');
  assert.equal(a.code, 0, a.stderr);
  const repA = JSON.parse(fs.readFileSync(report('audio-a'), 'utf8'));
  assert.equal(repA.suites[0].id, 'audio:python[a]');
  assert.deepEqual(repA.suites[0].files, ['tests/audio/test_a1.py', 'tests/audio/test_c1.py']);
  assert.match(a.stderr, /audio a 片 串行阶段（Python，1 个文件，不与其他测试同时跑）/);
  const b = await runAudio('b', 'audio-b');
  assert.equal(b.code, 1, 'b 片的 Python 测试失败，退出码应为 1');
  assert.deepEqual(JSON.parse(fs.readFileSync(report('audio-b'), 'utf8')).suites[0].files, ['tests/audio/test_b1.py', 'tests/audio/test_d1.py']);
  const badKind = await runNode(path.join(REPO, 'tests/ci/shard-tests.mjs'), ['--root', root, '--domain', 'audio', '--kind', 'node', '--part', 'a'], { env: pyEnv });
  assert.equal(badKind.code, 2, 'audio 域不支持 --kind node 分片');
});

test('shard-tests.mjs（audio:python）：--parallel --skip-grep 仅全过滤部分文件时通过，全部文件均 0 测试时拒收（exit 5 parity）', async t => {
  const pyTest = name => `import unittest\nclass T(unittest.TestCase):\n    def test_${name}(self): self.assertTrue(True)\n`;
  const { root, cleanup } = makeRepo({
    'tests/audio/test_a1.py': pyTest('drop_me'),
    'tests/audio/test_b1.py': pyTest('other_b'),
    'tests/audio/test_c1.py': pyTest('keep_me'),
    'tests/audio/test_d1.py': pyTest('other_d'),
  });
  t.after(cleanup);
  const pyEnv = fixturePyEnv();
  const report = name => path.join(root, 'out', `${name}.json`);
  const runShard = (name, skipGrep) => runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', root, '--domain', 'audio', '--kind', 'python', '--part', 'a', '--parallel', '--py-workers', '2', '--skip-grep', skipGrep, '--report', report(name)],
    { env: pyEnv },
  );

  const partial = await runShard('partial', 'drop_me');
  assert.equal(partial.code, 0, `部分文件被 --skip-grep 全过滤时应退出 0：${partial.stderr}`);
  const repPartial = JSON.parse(fs.readFileSync(report('partial'), 'utf8'));
  assert.equal(repPartial.suites[0].status, 'pass');
  assert.deepEqual(repPartial.suites[0].files, ['tests/audio/test_a1.py', 'tests/audio/test_c1.py']);
  assert.equal(repPartial.suites[0].counts.tests, 1);
  assert.equal(repPartial.suites[0].counts.pass, 1);
  assert.equal(repPartial.suites[0].counts.fail, 0);

  const empty = await runShard('empty', 'test_');
  assert.notEqual(empty.code, 0, '整片全部文件均被过滤为 0 测试时仍须失败拒收');
  const repEmpty = JSON.parse(fs.readFileSync(report('empty'), 'utf8'));
  assert.equal(repEmpty.suites[0].status, 'fail');
  assert.equal(repEmpty.suites[0].counts.tests, 0);
  assert.match(repEmpty.suites[0].skipReason, /一个测试也没加载到/);
});

test('shard-tests.mjs（audio:python）：缺声明依赖返回 EXIT.ENV(3) 与 DEPS_MISSING，未声明模块失败不误标空测试', async t => {
  const { root, cleanup } = makeRepo({
    'requirements.txt': 'nonexistent_bm_pkg_496>=1.0\n',
    'tests/audio/test_a1.py': 'import unittest\nimport nonexistent_bm_pkg_496\nclass T(unittest.TestCase):\n    def test_a1(self): self.assertTrue(True)\n',
    'tests/audio/test_b1.py': 'import unittest\nimport undeclared_bm_pkg_496\nclass T(unittest.TestCase):\n    def test_b1(self): self.assertTrue(True)\n',
  });
  t.after(cleanup);
  const pyEnv = fixturePyEnv();
  const report = name => path.join(root, 'out', `${name}.json`);

  const a = await runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', root, '--domain', 'audio', '--kind', 'python', '--part', 'a', '--report', report('env')],
    { env: pyEnv },
  );
  assert.equal(a.code, 3, a.stderr);
  const repA = JSON.parse(fs.readFileSync(report('env'), 'utf8'));
  assert.equal(repA.exitCode, 3);
  assert.equal(repA.error?.code, 'DEPS_MISSING');
  assert.equal(repA.suites[0].status, 'env');
  assert.equal(repA.suites[0].counts.tests, 0);
  assert.ok(repA.suites[0].missingDeps.includes('nonexistent_bm_pkg_496'));
  assert.doesNotMatch(repA.suites[0].skipReason || '', /一个测试也没加载到/);

  const b = await runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', root, '--domain', 'audio', '--kind', 'python', '--part', 'b', '--report', report('fail')],
    { env: pyEnv },
  );
  assert.equal(b.code, 1, b.stderr);
  const repB = JSON.parse(fs.readFileSync(report('fail'), 'utf8'));
  assert.equal(repB.error?.code, 'TESTS_FAILED');
  assert.equal(repB.suites[0].status, 'fail');
  assert.equal(repB.suites[0].skipReason, null);
});

test('shard-tests.mjs：suite.configError、suite.config.requires 与 resolvePython.lastError 语义对齐 run-tests', async t => {
  const pyOk = name => `import unittest\nclass T(unittest.TestCase):\n    def test_${name}(self): self.assertTrue(True)\n`;
  const pyEnv = fixturePyEnv();
  const report = (root, name) => path.join(root, 'out', `${name}.json`);

  const badCfg = makeRepo({
    'tests/audio/suite.json': '{"timeoutSec": -1}',
    'tests/audio/test_a1.py': pyOk('a1'),
    'tests/audio/test_b1.py': pyOk('b1'),
  });
  t.after(badCfg.cleanup);
  const errRes = await runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', badCfg.root, '--domain', 'audio', '--kind', 'python', '--part', 'a', '--report', report(badCfg.root, 'cfg-err')],
    { env: pyEnv },
  );
  assert.equal(errRes.code, 1, errRes.stderr);
  const repErr = JSON.parse(fs.readFileSync(report(badCfg.root, 'cfg-err'), 'utf8'));
  assert.equal(repErr.suites[0].status, 'fail');
  assert.match(repErr.suites[0].skipReason || '', /suite\.json 不合法/);

  const reqCfg = makeRepo({
    'tests/audio/suite.json': '{"requires": ["gpu"]}',
    'tests/audio/test_a1.py': pyOk('a1'),
    'tests/audio/test_b1.py': pyOk('b1'),
  });
  t.after(reqCfg.cleanup);
  const skipRes = await runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', reqCfg.root, '--domain', 'audio', '--kind', 'python', '--part', 'a', '--report', report(reqCfg.root, 'req-skip')],
    { env: { ...pyEnv, BEIMING_TEST_GPU: '' } },
  );
  assert.equal(skipRes.code, 0, skipRes.stderr);
  const repSkip = JSON.parse(fs.readFileSync(report(reqCfg.root, 'req-skip'), 'utf8'));
  assert.equal(repSkip.suites[0].status, 'skip');
  assert.deepEqual(repSkip.suites[0].requires, ['gpu']);
  assert.ok(repSkip.warnings.length > 0);

  const missingPyRepo = makeRepo({
    'tests/audio/test_a1.py': pyOk('a1'),
    'tests/audio/test_b1.py': pyOk('b1'),
  });
  t.after(missingPyRepo.cleanup);
  const missingPyBin = path.join(missingPyRepo.root, 'no-such-python-496');
  const pyRes = await runNode(
    path.join(REPO, 'tests/ci/shard-tests.mjs'),
    ['--root', missingPyRepo.root, '--domain', 'audio', '--kind', 'python', '--part', 'a', '--report', report(missingPyRepo.root, 'py-missing')],
    { env: { ...pyEnv, BEIMING_PYTHON: missingPyBin } },
  );
  assert.equal(pyRes.code, 3, pyRes.stderr);
  const repPy = JSON.parse(fs.readFileSync(report(missingPyRepo.root, 'py-missing'), 'utf8'));
  assert.equal(repPy.error?.code, 'PYTHON_MISSING');
  assert.match(pyRes.stderr, /no-such-python-496/);
  assert.match(repPy.error?.message || '', /no-such-python-496/);
});
