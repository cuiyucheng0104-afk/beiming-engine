// B13 + B14：每日小卷与全卷一组卷调度、40% 预算门控、隔离跑题与看板每日落盘自测
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as bench from './index.mjs';
import {
  BOARD_FORMAT,
  DEFAULT_MINI_MAX_BUDGET_SHARE,
  DEFAULT_T2_UNIT_TOKENS,
  SUITE_FORMAT,
  discoverSuiteQuestions,
  planFullExam1,
  planMiniExam,
  runExamSuite,
  scanQuestionLeaks,
  validateQuestion,
} from './index.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const QUESTIONS_DIR = path.join(HERE, 'questions');
const SUITE_CLI = path.join(HERE, 'suite.mjs');

function makeTempDir(t, prefix = 'beiming-b13-b14-') {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 预期失败题从题库里数：前提清掉、题目转正时这些计数跟着变，不用逐处改（转正以后公开题与全卷场次不变，见 b10-b22.test.mjs 的「900-1 转正」一项）
const XF_IDS = discoverSuiteQuestions({ questionsDir: QUESTIONS_DIR }).expectedFailQuestions.map((e) => e.question.id);

const allPassJudge = ({ question }) => ({
  metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
  predicates: Object.fromEntries((question.basePredicates ?? []).map((p) => [p, true])),
});

function createHiddenFixtures(hiddenDir) {
  const base29 = JSON.parse(fs.readFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), 'utf8'));
  const specs = [
    { id: '91-1', level: 1, tag: 'ALPHA' },
    { id: '92-1', level: 2, tag: 'BETA' },
    { id: '93-1', level: 3, tag: 'GAMMA' },
  ];
  const secrets = [];
  for (const spec of specs) {
    const title = `CANARY-HIDDEN-TITLE-${spec.tag}`;
    const brief = `CANARY-HIDDEN-BRIEF-${spec.tag}`;
    const passText = `CANARY-HIDDEN-PASS-${spec.tag}`;
    const ctrlRef = `CANARY-HIDDEN-CTRL-REF-${spec.tag}`;
    const ctrlNeg = `CANARY-HIDDEN-CTRL-NEG-${spec.tag}`;
    const calSrc = `CANARY-HIDDEN-CAL-${spec.tag}`;
    const needId = `canary.hidden-${spec.tag.toLowerCase()}`;
    const q = {
      ...structuredClone(base29),
      id: spec.id,
      level: spec.level,
      title,
      brief,
      scoring: base29.scoring.map((item, idx) => (idx === 0 ? { ...item, pass: passText } : item)),
      controls: { referencePass: ctrlRef, negative: ctrlNeg },
      needs: [needId],
      flags: { hidden: true, expectedFail: false, blockedBy: [] },
      calibration: { status: 'calibrated', source: calSrc, noiseFloor: 0.05, version: 1 },
    };
    delete q.refs;
    const file = path.join(hiddenDir, `${spec.id}.json`);
    fs.writeFileSync(file, JSON.stringify(q, null, 2));
    assert.deepEqual(validateQuestion(fs.readFileSync(file, 'utf8')), { ok: true, schemaErrors: [], violations: {}, leaks: [] });
    secrets.push(title, brief, passText, ctrlRef, ctrlNeg, calSrc, needId, file);
  }
  return { specs, secrets };
}

test('B13/B14-0: index.mjs 正确重导出全部 suite 公共符号与常量', () => {
  assert.equal(SUITE_FORMAT, 'bench-suite/0.1');
  assert.equal(DEFAULT_MINI_MAX_BUDGET_SHARE, 0.4);
  assert.equal(DEFAULT_T2_UNIT_TOKENS, 250_000);
  for (const name of [
    'SUITE_FORMAT',
    'DEFAULT_MINI_MAX_BUDGET_SHARE',
    'DEFAULT_T2_UNIT_TOKENS',
    'discoverSuiteQuestions',
    'planMiniExam',
    'planFullExam1',
    'runExamSuite',
  ]) {
    assert.ok(Object.hasOwn(bench, name), `index.mjs 缺少导出 ${name}`);
  }
});

test('B13-1: 两天/四天确定性轮转覆盖 12/12 公开题无重复，且严格执行 40% 日预算门控', (t) => {
  const discovered = discoverSuiteQuestions({ questionsDir: QUESTIONS_DIR });
  assert.equal(discovered.publicQuestions.length, 12);
  assert.ok(discovered.expectedFailQuestions.length >= 1);
  assert.equal(discovered.hiddenQuestions.length, 0);

  // count = 6：两天精确轮完 12/12 道公开题，零重复
  const d0 = planMiniExam({ publicQuestions: discovered.publicQuestions, dayIndex: 0, count: 6, models: ['family-a', 'family-b'] });
  const d1 = planMiniExam({ publicQuestions: discovered.publicQuestions, dayIndex: 1, count: 6, models: ['family-a', 'family-b'] });
  assert.equal(Object.isFrozen(d0), true);
  assert.equal(Object.isFrozen(d0.runs), true);
  assert.equal(d0.format, SUITE_FORMAT);
  assert.equal(d0.kind, 'mini');
  assert.equal(d0.selectedCount, 6);
  assert.equal(d1.selectedCount, 6);
  assert.equal(d0.budgetCapTokens, 1_500_000);
  assert.equal(d0.estimatedTokens, 1_500_000);
  assert.equal(d0.budgetShare, 0.4);
  assert.equal(d0.withinBudgetCap, true);

  const idsTwoDays = [...d0.runs.map((r) => r.questionId), ...d1.runs.map((r) => r.questionId)];
  assert.equal(idsTwoDays.length, 12);
  assert.equal(new Set(idsTwoDays).size, 12);
  assert.deepEqual(d0.runs.map((r) => r.model), ['family-a', 'family-b', 'family-a', 'family-b', 'family-a', 'family-b']);
  assert.deepEqual(d1.runs.map((r) => r.model), ['family-b', 'family-a', 'family-b', 'family-a', 'family-b', 'family-a']);

  // count = 3：四天精确轮完 12/12 道公开题
  const fourDayIds = [];
  for (let day = 0; day < 4; day += 1) {
    const plan = planMiniExam({ publicQuestions: discovered.publicQuestions, dayIndex: day, count: 3, models: ['family-a', 'family-b'] });
    assert.equal(plan.selectedCount, 3);
    assert.equal(plan.estimatedTokens, 750_000);
    assert.equal(plan.withinBudgetCap, true);
    fourDayIds.push(...plan.runs.map((r) => r.questionId));
  }
  assert.equal(fourDayIds.length, 12);
  assert.equal(new Set(fourDayIds).size, 12);

  // 超出 40% 预算时 reject 抛 RangeError(budget.exceeds-daily-cap)
  assert.throws(
    () => planMiniExam({
      publicQuestions: discovered.publicQuestions,
      count: 6,
      models: ['family-a', 'family-b'],
      validationBudgetTokens: 2_500_000, // 40% = 1_000_000 < 6 * 250_000
      onOverBudget: 'reject',
    }),
    (e) => e instanceof RangeError && e.code === 'budget.exceeds-daily-cap',
  );

  // 超出 40% 预算时 trim 精确缩减到预算上限内（1_000_000 / 250_000 = 4 题）
  const trimmed = planMiniExam({
    publicQuestions: discovered.publicQuestions,
    count: 6,
    models: ['family-a', 'family-b'],
    validationBudgetTokens: 2_500_000,
    onOverBudget: 'trim',
  });
  assert.equal(trimmed.requestedCount, 6);
  assert.equal(trimmed.selectedCount, 4);
  assert.equal(trimmed.budgetCapTokens, 1_000_000);
  assert.equal(trimmed.estimatedTokens, 1_000_000);
  assert.equal(trimmed.withinBudgetCap, true);

  // 连 1 题都跑不起时，即使 trim 也抛 budget.exceeds-daily-cap
  assert.throws(
    () => planMiniExam({
      publicQuestions: discovered.publicQuestions,
      count: 6,
      models: ['family-a'],
      validationBudgetTokens: 500_000, // 40% = 200_000 < 250_000
      onOverBudget: 'trim',
    }),
    (e) => e instanceof RangeError && e.code === 'budget.exceeds-daily-cap',
  );

  // 非法题目目录与非法参数校验
  const badBank = makeTempDir(t, 'beiming-bad-bank-');
  fs.writeFileSync(path.join(badBank, 'broken.json'), '{"format":"question/0.1","id":"bad"}');
  assert.throws(
    () => discoverSuiteQuestions({ questionsDir: badBank }),
    (e) => e instanceof Error && e.code === 'contract.question-invalid',
  );
  assert.throws(() => planMiniExam({ publicQuestions: discovered.publicQuestions, models: ['a', 'a'] }), RangeError);
  assert.throws(() => planMiniExam({ publicQuestions: discovered.publicQuestions, models: ['a', 'b', 'c'] }), RangeError);
  assert.throws(() => planMiniExam({ publicQuestions: discovered.publicQuestions, models: ['a'], count: 0 }), RangeError);
  assert.throws(() => planMiniExam({ publicQuestions: discovered.publicQuestions, models: ['a'], dayIndex: -1 }), RangeError);
});

test('B13-2: 连续两天小卷端到端落盘与看板 history.json 每日增行及同日覆写不重复', async (t) => {
  const root = makeTempDir(t, 'beiming-b13-e2e-');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');

  const day1 = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-24',
    dayIndex: 0,
    count: 6,
    evalRoot,
    boardDir,
    models: ['family-a', 'family-b'],
    solver: async () => ({ tokens: 200_000, gpuSeconds: 1.5 }),
    judge: allPassJudge,
  });

  assert.equal(day1.format, SUITE_FORMAT);
  assert.equal(day1.mode, 'mini');
  assert.equal(day1.summary.totalRuns, 6);
  assert.equal(day1.summary.scoredRuns, 6);
  assert.equal(day1.summary.passedRuns, 6);
  assert.equal(day1.summary.actualTokens, 1_200_000);
  assert.equal(day1.summary.actualWithinBudgetCap, true);
  assert.equal(day1.summary.historyRows, 1);

  const hist1 = JSON.parse(fs.readFileSync(day1.outputs.historyJson, 'utf8'));
  assert.equal(hist1.length, 1);
  assert.equal(hist1[0].asOf, '2026-11-24');
  assert.equal(hist1[0].scoredCells, 6);

  // 第二天（2026-11-25）跑后 6 题，history.json 增长到 2 行
  const day2 = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-25',
    dayIndex: 1,
    count: 6,
    evalRoot,
    boardDir,
    models: ['family-a', 'family-b'],
    solver: async () => ({ tokens: 180_000, gpuSeconds: 1.2 }),
    judge: allPassJudge,
  });

  assert.equal(day2.summary.totalRuns, 6);
  assert.equal(day2.summary.passedRuns, 6);
  assert.equal(day2.summary.actualWithinBudgetCap, true);
  assert.equal(day2.summary.historyRows, 2);

  const board2 = JSON.parse(fs.readFileSync(day2.outputs.boardJson, 'utf8'));
  const hist2 = JSON.parse(fs.readFileSync(day2.outputs.historyJson, 'utf8'));
  const html2 = fs.readFileSync(day2.outputs.boardHtml, 'utf8');
  const report2 = JSON.parse(fs.readFileSync(day2.outputs.suiteReport, 'utf8'));

  assert.equal(board2.format, BOARD_FORMAT);
  assert.equal(board2.asOf, '2026-11-25');
  assert.equal(board2.matrix.scoredCells, 12);
  assert.deepEqual(hist2.map((r) => r.asOf), ['2026-11-24', '2026-11-25']);
  assert.equal(hist2[1].scoredCells, 12);
  assert.match(html2, /<!doctype html>/i);
  assert.match(html2, /2026-11-24/);
  assert.match(html2, /2026-11-25/);
  assert.equal(report2.format, SUITE_FORMAT);
  assert.deepEqual(scanQuestionLeaks(report2), []);

  // 重跑同一天（2026-11-25）覆写当天而不重复行
  const day2Rerun = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-25',
    dayIndex: 1,
    count: 6,
    evalRoot,
    boardDir,
    models: ['family-a', 'family-b'],
    solver: async () => ({ tokens: 150_000, gpuSeconds: 1.0 }),
    judge: allPassJudge,
  });
  assert.equal(day2Rerun.summary.historyRows, 2);
  const histRerun = JSON.parse(fs.readFileSync(day2Rerun.outputs.historyJson, 'utf8'));
  assert.deepEqual(histRerun.map((r) => r.asOf), ['2026-11-24', '2026-11-25']);
});

test('B14-1: 全卷一 27 次计分 + 预期失败门控 + 隐藏题零泄露端到端验证', async (t) => {
  const root = makeTempDir(t, 'beiming-b14-e2e-');
  const hiddenDir = path.join(root, 'private-hidden');
  const evalRoot1 = path.join(root, 'evals-run1');
  const boardDir1 = path.join(root, 'board-run1');
  fs.mkdirSync(hiddenDir);

  const { secrets } = createHiddenFixtures(hiddenDir);

  // 验证 planFullExam1 参数门控
  const discovered = discoverSuiteQuestions({ questionsDir: QUESTIONS_DIR, hiddenDir });
  assert.equal(discovered.publicQuestions.length, 12);
  assert.equal(discovered.hiddenQuestions.length, 3);
  assert.deepEqual(discovered.expectedFailQuestions.map((e) => e.question.id), XF_IDS);

  assert.throws(
    () => planFullExam1({ publicQuestions: discovered.publicQuestions, hiddenQuestions: discovered.hiddenQuestions, models: ['only-one'] }),
    RangeError,
  );
  assert.throws(
    () => planFullExam1({ publicQuestions: discovered.publicQuestions, hiddenQuestions: discovered.hiddenQuestions, models: ['dup', 'dup'] }),
    RangeError,
  );
  assert.throws(
    () => planFullExam1({ publicQuestions: discovered.publicQuestions, hiddenQuestions: [], models: ['a', 'b'] }),
    RangeError,
  );
  // 显式传 hiddenCount: 0 允许无隐藏题干跑
  const dryNoHidden = planFullExam1({
    publicQuestions: discovered.publicQuestions,
    hiddenQuestions: [],
    expectedFailQuestions: discovered.expectedFailQuestions,
    models: ['family-a', 'family-b'],
    hiddenCount: 0,
  });
  assert.equal(dryNoHidden.scoredRunCount, 24);
  assert.equal(dryNoHidden.hiddenRunCount, 0);

  // 1) 默认 blockedBy 未变：精确执行 27 次计分运行（12×2 + 3），expected-fail 题全部 0 solver 调用跳过
  const solverCalls1 = [];
  const res1 = await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-25',
    evalRoot: evalRoot1,
    boardDir: boardDir1,
    hiddenDir,
    models: ['family-a', 'family-b'],
    solver: async ({ questionFile }) => {
      const q = JSON.parse(fs.readFileSync(questionFile, 'utf8'));
      solverCalls1.push(q.id);
      return { tokens: 150_000, gpuSeconds: 2.0 };
    },
    judge: allPassJudge,
  });

  assert.equal(res1.plan.publicRunCount, 24);
  assert.equal(res1.plan.hiddenRunCount, 3);
  assert.equal(res1.plan.scoredRunCount, 27);
  assert.equal(res1.plan.expectedFailCount, XF_IDS.length);
  assert.deepEqual(res1.plan.rerunExpectedFailIds, []);
  assert.equal(solverCalls1.length, 27);
  assert.equal(res1.summary.scoredRuns, 27);
  assert.equal(res1.summary.passedRuns, 27);
  assert.equal(res1.summary.expectedFailRuns, XF_IDS.length);
  assert.equal(res1.summary.hiddenRuns, 3);
  assert.equal(res1.summary.totalRuns, 27 + XF_IDS.length);

  // 验证 27 份计分与全部 expected-fail 的 result.json 均已实际落盘
  for (const r of res1.results) {
    assert.ok(fs.existsSync(r.resultFile), `缺少 result.json: ${r.questionId}`);
  }
  for (const efId of XF_IDS) {
    const ef = res1.results.find((r) => r.questionId === efId);
    assert.ok(ef);
    assert.equal(ef.status, 'expected-fail');
    assert.equal(solverCalls1.includes(efId), false);
  }

  // 校验看板、历史、静态页、suite-report 对隐藏题零泄露
  const board1 = JSON.parse(fs.readFileSync(res1.outputs.boardJson, 'utf8'));
  const hist1 = JSON.parse(fs.readFileSync(res1.outputs.historyJson, 'utf8'));
  const html1 = fs.readFileSync(res1.outputs.boardHtml, 'utf8');
  const report1 = JSON.parse(fs.readFileSync(res1.outputs.suiteReport, 'utf8'));

  assert.ok(board1.reverseIndicators.expectedFailQuestions.count >= XF_IDS.length);
  assert.equal(board1.matrix.scoredCells, 27 + XF_IDS.length);
  for (const hiddenId of ['91-1', '92-1', '93-1']) {
    const row = board1.matrix.rows.find((r) => r.questionId === hiddenId);
    assert.ok(row, `看板应包含隐藏题行 ${hiddenId}`);
    assert.equal(row.hidden, true);
    assert.equal(row.title, `隐藏题 ${hiddenId}`);
  }
  assert.deepEqual(scanQuestionLeaks(report1), []);
  const combinedOutputs = JSON.stringify(board1) + JSON.stringify(hist1) + html1 + JSON.stringify(report1);
  for (const secret of [...secrets, hiddenDir, evalRoot1, boardDir1]) {
    assert.equal(combinedOutputs.includes(secret), false, `输出泄露了敏感内容: ${secret}`);
  }

  // 2) 当 1 道 expected-fail 题（10-1）的 blockedBy 较 previousBlockedBy 变化时，仅该题自动放行重跑，其余保持跳过
  const evalRoot2 = path.join(root, 'evals-run2');
  const boardDir2 = path.join(root, 'board-run2');
  const efQuestions = Object.fromEntries(discovered.expectedFailQuestions.map((e) => [e.question.id, e.question]));
  const previousBlockedBy = Object.fromEntries(Object.entries(efQuestions).map(([id, q]) => [id, id === '10-1' ? ['旧阻塞：已解封'] : [...q.flags.blockedBy]]));

  const solverCalls2 = [];
  const res2 = await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-25',
    evalRoot: evalRoot2,
    boardDir: boardDir2,
    hiddenDir,
    models: ['family-a', 'family-b'],
    previousBlockedBy,
    solver: async ({ questionFile }) => {
      const q = JSON.parse(fs.readFileSync(questionFile, 'utf8'));
      solverCalls2.push(q.id);
      return { tokens: 150_000, gpuSeconds: 2.0 };
    },
    judge: allPassJudge,
  });

  assert.deepEqual(res2.plan.rerunExpectedFailIds, ['10-1']);
  assert.equal(solverCalls2.length, 28);
  assert.equal(solverCalls2.includes('10-1'), true);
  assert.equal(res2.summary.scoredRuns, 28);
  assert.equal(res2.summary.passedRuns, 28);
  assert.equal(res2.summary.expectedFailRuns, XF_IDS.length - 1);
  for (const keptId of XF_IDS.filter((id) => id !== '10-1')) {
    assert.equal(solverCalls2.includes(keptId), false);
    assert.equal(res2.results.find((r) => r.questionId === keptId).status, 'expected-fail');
  }
  assert.equal(res2.results.find((r) => r.questionId === '10-1').status, 'pass');
});

test('B13/B14-CLI: --help 退出 0，缺参退出 2，预算超限/隐藏题不足退出 4', (t) => {
  const runCliProc = (args) => spawnSync(process.execPath, [SUITE_CLI, ...args], { cwd: REPO, encoding: 'utf8' });

  // --help
  for (const args of [['--help'], ['mini', '--help'], ['full-1', '--help'], ['full-4', '--help']]) {
    const r = runCliProc(args);
    assert.equal(r.status, 0, `${args.join(' ')} stderr: ${r.stderr}`);
    assert.match(r.stdout, /用法：/);
  }

  // 参数错误 exit 2
  const missingArgs = runCliProc(['mini', '--as-of', '2026-11-25']);
  assert.equal(missingArgs.status, 2);

  const badMode = runCliProc(['unknown-cmd']);
  assert.equal(badMode.status, 2);

  // 预算超限 exit 4
  const tmp = makeTempDir(t, 'beiming-suite-cli-');
  const overBudget = runCliProc([
    'mini',
    '--as-of', '2026-11-25',
    '--eval-root', path.join(tmp, 'evals'),
    '--board-dir', path.join(tmp, 'board'),
    '--models', 'family-a,family-b',
    '--validation-budget', '100000',
  ]);
  assert.equal(overBudget.status, 4, overBudget.stderr);

  // full-1 缺少隐藏题目录（且未传 --hidden-count 0）exit 4
  const missingHidden = runCliProc([
    'full-1',
    '--as-of', '2026-11-25',
    '--eval-root', path.join(tmp, 'evals2'),
    '--board-dir', path.join(tmp, 'board2'),
    '--models', 'family-a,family-b',
  ]);
  assert.equal(missingHidden.status, 4, missingHidden.stderr);
});

test('B13/B14-guard: 仓内路径拒收、并发跑题与 solverForRun 注入', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-guard-');

  // 仓库内 hiddenDir / evalRoot / boardDir 一律拒收
  assert.throws(
    () => discoverSuiteQuestions({ questionsDir: QUESTIONS_DIR, hiddenDir: path.join(REPO, 'beiming/bench') }),
    (e) => e?.exitCode === 2,
  );
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      evalRoot: path.join(REPO, 'out/evals-bad'),
      boardDir: path.join(root, 'board'),
      models: ['family-a'],
      solver: async () => ({ tokens: 100 }),
      judge: allPassJudge,
    }),
    (e) => e?.exitCode === 2,
  );
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      evalRoot: path.join(root, 'evals'),
      boardDir: path.join(REPO, 'out/board-bad'),
      models: ['family-a'],
      solver: async () => ({ tokens: 100 }),
      judge: allPassJudge,
    }),
    (e) => e?.exitCode === 2,
  );

  // concurrency=2 + solverForRun + actualWithinBudgetCap 实耗超限核对
  const seenModels = [];
  const res = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-25',
    evalRoot: path.join(root, 'evals-conc'),
    boardDir: path.join(root, 'board-conc'),
    dayIndex: 0,
    count: 3,
    validationBudgetTokens: 1_875_000, // 40% = 750_000 (刚好够 3 * 250_000)
    models: ['family-a', 'family-b'],
    concurrency: 2,
    solverForRun: (item) => async () => {
      seenModels.push(`${item.questionId}:${item.model}`);
      return { tokens: 260_000, gpuSeconds: 0.5 };
    },
    judge: allPassJudge,
  });
  assert.equal(res.summary.scoredRuns, 3);
  assert.equal(seenModels.length, 3);
  assert.equal(res.summary.actualTokens, 780_000);
  assert.equal(res.summary.budgetCapTokens, 750_000);
  assert.equal(res.summary.actualWithinBudgetCap, false);
});

test('B16-full-3: 保持 full-2 23 场不变，新增 full-3 精确 26 场计分（全卷二 23 场 + B18 3 道四级垫脚题）', async (t) => {
  const { planFullExam2, planFullExam3, runFullExam3 } = await import('./suite.mjs');
  const root = makeTempDir(t, 'beiming-b16-full3-');
  const hiddenDir = path.join(root, 'hidden');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(hiddenDir);
  createHiddenFixtures(hiddenDir);

  const bank = discoverSuiteQuestions({ questionsDir: QUESTIONS_DIR, hiddenDir });
  assert.equal(bank.publicQuestions.length, 12);
  assert.equal(bank.level3Questions.length, 3);
  assert.equal(bank.level4Questions.length, 3);
  assert.equal(bank.level4ShotQuestions.length, 1);

  const models = ['family-a', 'family-b'];
  const asOf = '2026-11-26';
  const plan2 = planFullExam2({ ...bank, models, asOf });
  assert.equal(plan2.scoredRunCount, 23);

  const plan3 = planFullExam3({ ...bank, models, asOf });
  assert.equal(plan3.scoredRunCount, 26);
  assert.equal(plan3.steppingStoneRunCount, 3);
  assert.deepEqual(plan3.runs.slice(20, 23).map((r) => r.questionId), ['41-1', '41-2', '41-3']);

  const res3 = await runFullExam3({
    asOf,
    evalRoot,
    boardDir,
    hiddenDir,
    models,
    solver: async () => ({ tokens: 120_000, gpuSeconds: 1.0 }),
    judge: allPassJudge,
  });
  assert.equal(res3.summary.scoredRuns, 26);
  assert.equal(res3.summary.passedRuns, 26);
  assert.equal(res3.summary.expectedFailRuns, XF_IDS.length);
});

function resolveTestFfprobe(root) {
  const bin = process.env.FFPROBE || 'ffprobe';
  if (spawnSync(bin, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0) return bin;
  if (process.platform !== 'win32') {
    const stub = path.join(root, 'stub-ffprobe.sh');
    fs.writeFileSync(stub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    return stub;
  }
  return null;
}

test('隐藏题掩码：预期失败重跑不泄露原题号，且看板、落盘报告与 CLI 匿名编号按码点完全一致', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-mask-align-');
  const qDir = path.join(root, 'questions');
  const hiddenDir = path.join(root, 'hidden');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(qDir);
  fs.mkdirSync(hiddenDir);
  fs.mkdirSync(evalRoot);

  const base29 = JSON.parse(fs.readFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), 'utf8'));
  const pubQ = { ...structuredClone(base29), id: '29-1', level: 1, flags: { hidden: false, expectedFail: false, blockedBy: [] } };
  delete pubQ.refs;
  fs.writeFileSync(path.join(qDir, '29-1.json'), JSON.stringify(pubQ, null, 2));

  for (const spec of [
    { id: '91-1', expectedFail: false, blockedBy: [] },
    { id: '91-2', expectedFail: false, blockedBy: [] },
    { id: '91-9', expectedFail: true, blockedBy: ['dep-v2'] },
  ]) {
    const hq = {
      ...structuredClone(base29),
      id: spec.id,
      level: 1,
      title: `SECRET-${spec.id}`,
      flags: { hidden: true, expectedFail: spec.expectedFail, blockedBy: spec.blockedBy },
    };
    delete hq.refs;
    fs.writeFileSync(path.join(hiddenDir, `${spec.id}.json`), JSON.stringify(hq, null, 2));
  }

  // 在 evalRoot 预置历史隐藏题结果（10-1 排在 91-1 之前；h-B 与 h-a 用于验证码点排序）
  for (const pre of [
    { id: '10-1', status: 'pass', pass: true, score: 1 },
    { id: 'h-B', status: 'pass', pass: true, score: 1 },
    { id: 'h-a', status: 'fail', pass: false, score: 0 },
  ]) {
    const preDir = path.join(evalRoot, pre.id, 'pre-1');
    fs.mkdirSync(preDir, { recursive: true });
    fs.writeFileSync(path.join(preDir, 'result.json'), JSON.stringify({
      format: 'bench-result/0.1',
      questionId: pre.id,
      level: 1,
      source: 'three',
      model: 'family-a',
      runId: 'pre-1',
      status: pre.status,
      pass: pre.pass,
      score: pre.score,
      error: null,
      visibility: 'hidden',
      blockedBy: [],
      unmeasured: 0,
      assertions: [],
      cost: { tokens: 100, turns: 1, toolCalls: 0, wallMs: 1, gpuSeconds: 0 },
      overBudget: [],
      artifacts: [],
      createdAt: '2026-11-24T00:00:00.000Z',
    }, null, 2));
  }

  // 给 91-1 满分、91-2 零分，借分数校验 board.json 与 suite-report.json 对同一编号指代同一道题
  await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-26',
    questionsDir: qDir,
    hiddenDir,
    evalRoot,
    boardDir,
    hiddenCount: 2,
    models: ['family-a', 'family-b'],
    previousBlockedBy: { '91-9': ['dep-v1'] },
    maskHiddenIds: true,
    solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
    judge: ({ question }) => {
      const ok = question.id !== '91-2';
      return {
        metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: ok }])),
        predicates: Object.fromEntries((question.basePredicates ?? []).map((p) => [p, ok])),
      };
    },
  });

  const board = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(path.join(boardDir, 'suite-report.json'), 'utf8'));
  const reportText = JSON.stringify(report);
  for (const rawId of ['10-1', '91-1', '91-2', '91-9', 'h-B', 'h-a']) {
    assert.equal(reportText.includes(rawId), false, `suite-report.json 不得泄露隐藏题号 ${rawId}`);
  }
  // 码点序：10-1 -> hidden-L1-1, 91-1 -> hidden-L1-2, 91-2 -> hidden-L1-3, 91-9 -> hidden-L1-4, h-B -> hidden-L1-5, h-a -> hidden-L1-6
  assert.deepEqual(report.plan.rerunExpectedFailIds, ['hidden-L1-4'], 'rerunExpectedFailIds 必须掩码为匿名编号');
  assert.deepEqual(board.reverseIndicators.expectedFailQuestions.ids, ['hidden-L1-4']);

  const boardScore = new Map(board.matrix.rows.filter((r) => r.hidden).map((r) => [r.questionId, r.rowMean]));
  const reportScore = new Map(report.results.filter((r) => r.visibility === 'hidden').map((r) => [r.questionId, r.score]));
  assert.equal(boardScore.get('hidden-L1-2'), 1, '看板中 91-1 必须编号为 hidden-L1-2');
  assert.equal(boardScore.get('hidden-L1-3'), 0, '看板中 91-2 必须编号为 hidden-L1-3');
  assert.equal(boardScore.get('hidden-L1-5'), 1, '看板中 h-B 必须排在 h-a 之前并编号为 hidden-L1-5');
  assert.equal(boardScore.get('hidden-L1-6'), 0, '看板中 h-a 必须编号为 hidden-L1-6');
  assert.equal(reportScore.get('hidden-L1-2'), 1, 'suite-report 中 91-1 必须与看板同号 hidden-L1-2');
  assert.equal(reportScore.get('hidden-L1-3'), 0, 'suite-report 中 91-2 必须与看板同号 hidden-L1-3');

  // CLI --mask-hidden-ids --json 必须复用脱敏报告，与落盘 suite-report.json 逐项一致且不泄露 91-9
  await t.test('CLI --mask-hidden-ids --json 复用脱敏报告且零原题号泄露', (st) => {
    const ffprobeBin = resolveTestFfprobe(root);
    if (!ffprobeBin) {
      st.skip('当前 Windows 环境缺少 ffprobe，无法通过默认判分前置校验执行 CLI 子进程');
      return;
    }
    const prevFile = path.join(root, 'prev-blocked.json');
    fs.writeFileSync(prevFile, JSON.stringify({ '91-9': ['dep-v1'] }));
    const noopSolver = path.join(root, 'noop-solver.mjs');
    fs.writeFileSync(noopSolver, 'process.exit(0);\n');
    const boardDirCli = path.join(root, 'board-cli');
    const cliRes = spawnSync(process.execPath, [
      SUITE_CLI,
      'full-1',
      '--as-of', '2026-11-26',
      '--questions-dir', qDir,
      '--hidden-dir', hiddenDir,
      '--eval-root', evalRoot,
      '--board-dir', boardDirCli,
      '--hidden-count', '2',
      '--models', 'family-a,family-b',
      '--previous-blocked-by', prevFile,
      '--solver-cmd', `"${process.execPath}" "${noopSolver}"`,
      '--mask-hidden-ids',
      '--json',
    ], { cwd: REPO, encoding: 'utf8', env: { ...process.env, FFPROBE: ffprobeBin } });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliEnv = JSON.parse(cliRes.stdout);
    const cliReportOnDisk = JSON.parse(fs.readFileSync(path.join(boardDirCli, 'suite-report.json'), 'utf8'));
    const cliText = JSON.stringify(cliEnv.data);
    for (const rawId of ['10-1', '91-1', '91-2', '91-9', 'h-B', 'h-a']) {
      assert.equal(cliText.includes(rawId), false, `CLI --json 输出不得泄露隐藏题号 ${rawId}`);
    }
    assert.deepEqual(cliEnv.data.plan, cliReportOnDisk.plan, 'CLI 返回的 plan 必须与落盘 suite-report.json 完全一致');
    assert.deepEqual(cliEnv.data.results, cliReportOnDisk.results, 'CLI 返回的 results 必须与落盘 suite-report.json 完全一致');
  });
});

test('suite CLI 收到 SIGTERM 时经 killAll 清理 detached 做题子进程，不留孤儿进程', { skip: process.platform === 'win32' && 'POSIX 进程组中断测试' }, async (t) => {
  const root = makeTempDir(t, 'beiming-suite-sigterm-');
  const qDir = path.join(root, 'questions');
  fs.mkdirSync(qDir);
  const base29 = JSON.parse(fs.readFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), 'utf8'));
  const pubQ = { ...structuredClone(base29), id: '29-1', level: 1, flags: { hidden: false, expectedFail: false, blockedBy: [] } };
  delete pubQ.refs;
  fs.writeFileSync(path.join(qDir, '29-1.json'), JSON.stringify(pubQ, null, 2));

  const pidFile = path.join(root, 'child.pid');
  const sleeper = path.join(root, 'sleep-solver.mjs');
  fs.writeFileSync(sleeper, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\nsetTimeout(() => {}, 60_000);\n`);

  // CLI 走默认判分前置检查会调 ffprobe -version；无 ffprobe 的 POSIX 托管机用可执行桩通过前置检查，使做题子进程正常拉起
  const ffprobeBin = resolveTestFfprobe(root);
  const proc = spawn(process.execPath, [
    SUITE_CLI,
    'mini',
    '--as-of', '2026-11-26',
    '--questions-dir', qDir,
    '--eval-root', path.join(root, 'evals'),
    '--board-dir', path.join(root, 'board'),
    '--count', '1',
    '--models', 'family-a',
    '--solver-cmd', `"${process.execPath}" "${sleeper}"`,
  ], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FFPROBE: ffprobeBin } });

  let procStderr = '';
  let earlyExit = null;
  proc.stderr.on('data', (chunk) => { procStderr += String(chunk); });
  proc.once('exit', (code, signal) => { earlyExit = { code, signal }; });

  let childPid = null;
  t.after(() => {
    try { proc.kill('SIGKILL'); } catch {}
    if (childPid) {
      try { process.kill(-childPid, 'SIGKILL'); } catch {}
      try { process.kill(childPid, 'SIGKILL'); } catch {}
    }
  });

  for (let i = 0; i < 100; i += 1) {
    if (fs.existsSync(pidFile)) {
      const parsed = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
      if (Number.isInteger(parsed) && parsed > 0) { childPid = parsed; break; }
    }
    if (earlyExit !== null) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(childPid, `做题子进程应已启动并写入 PID（earlyExit=${JSON.stringify(earlyExit)}, stderr=${procStderr}）`);

  const exited = new Promise((resolve) => proc.once('close', (code) => resolve(code)));
  proc.kill('SIGTERM');
  const exitCode = await exited;
  assert.equal(exitCode, 143);

  await new Promise((r) => setTimeout(r, 150));
  let alive = true;
  try {
    process.kill(childPid, 0);
  } catch (err) {
    if (err?.code === 'ESRCH') alive = false;
  }
  assert.equal(alive, false, 'suite CLI 收到 SIGTERM 后 detached 做题子进程必须已终止');
});

test('suite 从未掩码输出目录切换到 --mask-hidden-ids 后，新旧历史与全部输出文件零原隐藏题号泄露', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-mask-switch-');
  const qDir = path.join(root, 'questions');
  const hiddenDir = path.join(root, 'hidden');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(qDir);
  fs.mkdirSync(hiddenDir);
  fs.mkdirSync(evalRoot);

  const base29 = JSON.parse(fs.readFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), 'utf8'));
  const pubQ = {
    ...structuredClone(base29),
    id: '29-1',
    level: 1,
    flags: { hidden: false, expectedFail: false, blockedBy: [] },
    calibration: { status: 'calibrated', source: 'B7 测试', noiseFloor: 0, version: 1 },
  };
  delete pubQ.refs;
  fs.writeFileSync(path.join(qDir, '29-1.json'), JSON.stringify(pubQ, null, 2));

  const writeHidden = (id, version) => {
    const hq = {
      ...structuredClone(base29),
      id,
      level: 2,
      title: `SECRET-${id}`,
      flags: { hidden: true, expectedFail: false, blockedBy: [] },
      calibration: { status: 'calibrated', source: 'B7 测试', noiseFloor: 0, version },
    };
    delete hq.refs;
    fs.writeFileSync(path.join(hiddenDir, `${id}.json`), JSON.stringify(hq, null, 2));
  };
  const hiddenIds = ['91-1', '91-2', '91-3'];
  for (const id of hiddenIds) writeHidden(id, 1);

  const stubJudge = ({ question }) => ({
    metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
    predicates: Object.fromEntries((question.basePredicates ?? []).map((p) => [p, true])),
  });

  // 1) 不依赖 ffprobe 的主路径：第 1 天未掩码，第 2 天更新 91-2 校准版本并切换 maskHiddenIds: true
  await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-25',
    questionsDir: qDir,
    hiddenDir,
    evalRoot,
    boardDir,
    hiddenCount: 3,
    models: ['family-a', 'family-b'],
    solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
    judge: stubJudge,
  });
  assert.ok(fs.readFileSync(path.join(boardDir, 'history.json'), 'utf8').includes('91-1'));

  writeHidden('91-2', 2);
  await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-26',
    questionsDir: qDir,
    hiddenDir,
    evalRoot,
    boardDir,
    hiddenCount: 3,
    models: ['family-a', 'family-b'],
    maskHiddenIds: true,
    solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
    judge: stubJudge,
  });

  for (const fileName of fs.readdirSync(boardDir)) {
    const full = path.join(boardDir, fileName);
    if (!fs.statSync(full).isFile()) continue;
    const text = fs.readFileSync(full, 'utf8');
    for (const rawId of hiddenIds) {
      assert.equal(text.includes(rawId), false, `${fileName} 切换掩码后不得泄露原隐藏题号 ${rawId}`);
    }
  }
  const board = JSON.parse(fs.readFileSync(path.join(boardDir, 'board.json'), 'utf8'));
  const history = JSON.parse(fs.readFileSync(path.join(boardDir, 'history.json'), 'utf8'));
  assert.equal(history.length, 2);
  assert.deepEqual(board.history, history);
  assert.deepEqual(
    history[0].calibration.map((c) => c.questionId),
    ['29-1', 'hidden-L2-1', 'hidden-L2-2', 'hidden-L2-3'],
  );
  assert.deepEqual(history[1].calibrationChanged, ['hidden-L2-2']);

  // 2) CLI 路径端到端复核（POSIX 无 ffprobe 时用可执行桩；仅 Windows 缺 ffprobe 时跳过本子用例）
  await t.test('CLI 路径从未掩码切换 --mask-hidden-ids --json 零原隐藏题号泄露', (st) => {
    const ffprobeBin = resolveTestFfprobe(root);
    if (!ffprobeBin) {
      st.skip('当前 Windows 环境缺少 ffprobe，无法通过默认判分前置校验执行 CLI 子进程');
      return;
    }
    for (const id of hiddenIds) writeHidden(id, 1);
    const evalRootCli = path.join(root, 'evals-cli');
    const boardDirCli = path.join(root, 'board-cli');
    fs.mkdirSync(evalRootCli);
    const noopSolver = path.join(root, 'noop-solver.mjs');
    fs.writeFileSync(noopSolver, 'process.exit(0);\n');

    const day1 = spawnSync(process.execPath, [
      SUITE_CLI,
      'full-1',
      '--as-of', '2026-11-25',
      '--questions-dir', qDir,
      '--hidden-dir', hiddenDir,
      '--eval-root', evalRootCli,
      '--board-dir', boardDirCli,
      '--hidden-count', '3',
      '--models', 'family-a,family-b',
      '--solver-cmd', `"${process.execPath}" "${noopSolver}"`,
      '--json',
    ], { cwd: REPO, encoding: 'utf8', env: { ...process.env, FFPROBE: ffprobeBin } });
    assert.equal(day1.status, 0, day1.stderr);
    assert.ok(fs.readFileSync(path.join(boardDirCli, 'history.json'), 'utf8').includes('91-1'));

    writeHidden('91-2', 2);
    const day2 = spawnSync(process.execPath, [
      SUITE_CLI,
      'full-1',
      '--as-of', '2026-11-26',
      '--questions-dir', qDir,
      '--hidden-dir', hiddenDir,
      '--eval-root', evalRootCli,
      '--board-dir', boardDirCli,
      '--hidden-count', '3',
      '--models', 'family-a,family-b',
      '--solver-cmd', `"${process.execPath}" "${noopSolver}"`,
      '--mask-hidden-ids',
      '--json',
    ], { cwd: REPO, encoding: 'utf8', env: { ...process.env, FFPROBE: ffprobeBin } });
    assert.equal(day2.status, 0, day2.stderr);

    for (const rawId of hiddenIds) {
      assert.equal(day2.stdout.includes(rawId), false, `CLI --json 输出不得泄露原隐藏题号 ${rawId}`);
    }
    for (const fileName of fs.readdirSync(boardDirCli)) {
      const full = path.join(boardDirCli, fileName);
      if (!fs.statSync(full).isFile()) continue;
      const text = fs.readFileSync(full, 'utf8');
      for (const rawId of hiddenIds) {
        assert.equal(text.includes(rawId), false, `CLI ${fileName} 切换掩码后不得泄露原隐藏题号 ${rawId}`);
      }
    }
    const cliHistory = JSON.parse(fs.readFileSync(path.join(boardDirCli, 'history.json'), 'utf8'));
    assert.deepEqual(cliHistory[0].calibration.map((c) => c.questionId), ['29-1', 'hidden-L2-1', 'hidden-L2-2', 'hidden-L2-3']);
    assert.deepEqual(cliHistory[1].calibrationChanged, ['hidden-L2-2']);
  });
});

test('suite 掩码下退役隐藏题可凭旧记录掩码、无法确认身份时拦截发布，且隐藏题库重复/不可读报错在 JSON 信封与 stderr 均零原题号泄露', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-mask-failclosed-');
  const qDir = path.join(root, 'questions');
  const hiddenDir = path.join(root, 'hidden');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(qDir);
  fs.mkdirSync(hiddenDir);
  fs.mkdirSync(evalRoot);

  const base29 = JSON.parse(fs.readFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), 'utf8'));
  const pubQ = {
    ...structuredClone(base29),
    id: '29-1',
    level: 1,
    flags: { hidden: false, expectedFail: false, blockedBy: [] },
    calibration: { status: 'calibrated', source: 'B7 测试', noiseFloor: 0, version: 1 },
  };
  delete pubQ.refs;
  fs.writeFileSync(path.join(qDir, '29-1.json'), JSON.stringify(pubQ, null, 2));

  const makeHiddenQ = (id) => {
    const hq = {
      ...structuredClone(base29),
      id,
      level: 2,
      title: `SECRET-${id}`,
      flags: { hidden: true, expectedFail: false, blockedBy: [] },
      calibration: { status: 'calibrated', source: 'B7 测试', noiseFloor: 0, version: 1 },
    };
    delete hq.refs;
    return hq;
  };
  fs.writeFileSync(path.join(hiddenDir, '91-1.json'), JSON.stringify(makeHiddenQ('91-1'), null, 2));
  fs.writeFileSync(path.join(hiddenDir, '91-8.json'), JSON.stringify(makeHiddenQ('91-8'), null, 2));

  const stubJudge = ({ question }) => ({
    metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
    predicates: Object.fromEntries((question.basePredicates ?? []).map((p) => [p, true])),
  });

  // 1a) 第 1 天未掩码运行，写出 board.json 与 history.json（含 91-8）
  await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-25',
    questionsDir: qDir,
    hiddenDir,
    evalRoot,
    boardDir,
    hiddenCount: 2,
    models: ['family-a', 'family-b'],
    solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
    judge: stubJudge,
  });
  assert.ok(fs.readFileSync(path.join(boardDir, 'history.json'), 'utf8').includes('91-8'));

  // 第 2 天彻底移除 91-8（题库与 evalRoot 均移除），使用新 evalRoot + 同 boardDir（保留旧 board.json）开启 maskHiddenIds
  fs.rmSync(path.join(hiddenDir, '91-8.json'));
  const evalRootDay2 = path.join(root, 'evals-day2');
  fs.mkdirSync(evalRootDay2);
  await runExamSuite({
    mode: 'full-1',
    asOf: '2026-11-26',
    questionsDir: qDir,
    hiddenDir,
    evalRoot: evalRootDay2,
    boardDir,
    hiddenCount: 1,
    models: ['family-a', 'family-b'],
    maskHiddenIds: true,
    solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
    judge: stubJudge,
  });
  for (const name of ['board.json', 'history.json', 'index.html', 'suite-report.json']) {
    const content = fs.readFileSync(path.join(boardDir, name), 'utf8');
    assert.equal(content.includes('91-8'), false, `${name} 不得泄露已退役隐藏题 91-8`);
    assert.equal(content.includes('91-1'), false, `${name} 不得泄露隐藏题 91-1`);
  }

  // 1b) 孤立 history.json 含未知退役题号且无旧 board.json / suite-report.json 可确认身份：必须拦截发布且报错不回显原题号
  const bareBoardDir = path.join(root, 'board-bare');
  fs.mkdirSync(bareBoardDir);
  const orphanHistory = [{
    asOf: '2026-11-25',
    scoredCells: 0,
    unsupportedCells: 0,
    overallMean: null,
    passRateByLevel: { 1: null, 2: null, 3: null, 4: null, 5: null },
    unattendedRate: null,
    wallSecPerFilmSec: null,
    cardsReproducedOrAbove: 0,
    cardsVerifiedOrAbove: 0,
    readOnlyPlaceholders: 0,
    priorsVerifiedRatio: 0,
    verifiedPacks: 0,
    ablatedSwitches: 0,
    expectedFailQuestions: 0,
    staleReproducedCards: 0,
    calibration: [{ questionId: '91-7', version: 1, status: 'calibrated', updatedAt: '2026-11-25' }],
    calibrationChanged: ['91-7'],
  }];
  fs.writeFileSync(path.join(bareBoardDir, 'history.json'), JSON.stringify(orphanHistory, null, 2));
  await assert.rejects(
    runExamSuite({
      mode: 'full-1',
      asOf: '2026-11-26',
      questionsDir: qDir,
      hiddenDir,
      evalRoot: evalRootDay2,
      boardDir: bareBoardDir,
      hiddenCount: 1,
      models: ['family-a', 'family-b'],
      maskHiddenIds: true,
      solver: async () => ({ tokens: 100, gpuSeconds: 0 }),
      judge: stubJudge,
    }),
    (err) => {
      assert.equal(err?.code, 'contract.unidentified-history-id');
      assert.equal(String(err?.message ?? '').includes('91-7'), false, '拦截报错不得回显未知历史题号');
      return true;
    },
  );
  assert.equal(fs.existsSync(path.join(bareBoardDir, 'board.json')), false, '拦截后不得写出 board.json');

  // 2a) 失败输出脱敏：隐藏题文件存在重复题号，CLI --mask-hidden-ids --json 的 stdout 信封与 stderr 均不得回显原题号
  const dupHiddenDir = path.join(root, 'hidden-dup');
  fs.mkdirSync(dupHiddenDir);
  fs.writeFileSync(path.join(dupHiddenDir, 'a-91-6.json'), JSON.stringify(makeHiddenQ('91-6'), null, 2));
  fs.writeFileSync(path.join(dupHiddenDir, 'b-91-6.json'), JSON.stringify(makeHiddenQ('91-6'), null, 2));
  const dupCli = spawnSync(process.execPath, [
    SUITE_CLI,
    'full-1',
    '--as-of', '2026-11-26',
    '--questions-dir', qDir,
    '--hidden-dir', dupHiddenDir,
    '--eval-root', evalRootDay2,
    '--board-dir', path.join(root, 'board-dup'),
    '--hidden-count', '1',
    '--models', 'family-a,family-b',
    '--mask-hidden-ids',
    '--json',
  ], { cwd: REPO, encoding: 'utf8' });
  assert.equal(dupCli.status, 4, `重复隐藏题号应退出 4，实得 ${dupCli.status}: ${dupCli.stderr}`);
  const dupEnv = JSON.parse(dupCli.stdout);
  assert.equal(dupEnv.ok, false);
  assert.equal(dupEnv.error.code, 'contract.duplicate-question-id');
  assert.equal(dupCli.stdout.includes('91-6'), false, '重复隐藏题号不得出现在 JSON 信封 stdout');
  assert.equal(dupCli.stderr.includes('91-6'), false, '重复隐藏题号不得出现在 stderr');

  // 2b) 失败输出脱敏：隐藏题文件不可读（chmod 000），CLI --mask-hidden-ids --json 的 stdout 信封与 stderr 均不得回显含原题号路径
  if (process.platform !== 'win32' && process.geteuid?.() !== 0) {
    const unreadableDir = path.join(root, 'hidden-unreadable');
    fs.mkdirSync(unreadableDir);
    const secretFile = path.join(unreadableDir, '91-5.json');
    fs.writeFileSync(secretFile, JSON.stringify(makeHiddenQ('91-5'), null, 2));
    fs.chmodSync(secretFile, 0o000);
    t.after(() => { try { fs.chmodSync(secretFile, 0o600); } catch {} });
    const unreadCli = spawnSync(process.execPath, [
      SUITE_CLI,
      'full-1',
      '--as-of', '2026-11-26',
      '--questions-dir', qDir,
      '--hidden-dir', unreadableDir,
      '--eval-root', evalRootDay2,
      '--board-dir', path.join(root, 'board-unreadable'),
      '--hidden-count', '1',
      '--models', 'family-a,family-b',
      '--mask-hidden-ids',
      '--json',
    ], { cwd: REPO, encoding: 'utf8' });
    assert.notEqual(unreadCli.status, 0);
    const unreadEnv = JSON.parse(unreadCli.stdout);
    assert.equal(unreadEnv.ok, false);
    assert.equal(unreadCli.stdout.includes('91-5'), false, '不可读隐藏题路径不得出现在 JSON 信封 stdout');
    assert.equal(unreadCli.stderr.includes('91-5'), false, '不可读隐藏题路径不得出现在 stderr');
  }
});

test('index.mjs 补齐导出全部套卷与看板公共符号（含 full-3/full-4、四级常量与 buildHiddenIdMap）', async () => {
  const suiteMod = await import('./suite.mjs');
  const boardMod = await import('./board.mjs');
  for (const name of [
    'B18_STEPPING_STONE_IDS',
    'B19_LEVEL4_SHOT_IDS',
    'planFullExam3',
    'planFullExam4',
    'runFullExam3',
    'runFullExam4',
  ]) {
    assert.ok(Object.hasOwn(bench, name), `index.mjs 缺少 suite 导出 ${name}`);
    assert.equal(bench[name], suiteMod[name], `index.mjs 导出的 ${name} 应与 suite.mjs 一致`);
  }
  for (const name of ['buildHiddenIdMap', 'escapeHtml']) {
    assert.ok(Object.hasOwn(bench, name), `index.mjs 缺少 board 导出 ${name}`);
    assert.equal(bench[name], boardMod[name], `index.mjs 导出的 ${name} 应与 board.mjs 一致`);
  }
});

test('suite 与 board 共享原始 JSON 重复键/泄露门禁与原子发布（history.json 最后落盘）', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-gate-');
  const qDir = path.join(root, 'questions');
  fs.mkdirSync(qDir, { recursive: true });
  fs.copyFileSync(path.join(QUESTIONS_DIR, 'level-1', '01-1.json'), path.join(qDir, '01-1.json'));
  const passAll = {
    solver: () => ({ tokens: 100, turns: 1, toolCalls: 0, gpuSeconds: 0 }),
    judge: ({ question }) => ({
      metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
      predicates: Object.fromEntries(question.basePredicates.map((p) => [p, true])),
    }),
  };

  // 1) 已有 history.json 含重复键遮蔽泄露串：必须拒收且不改写磁盘
  const evalHist = path.join(root, 'eval-hist');
  const boardHist = path.join(root, 'board-hist');
  fs.mkdirSync(boardHist, { recursive: true });
  const poisonedHistory = '[{"asOf":"lab://secret-hist","asOf":"2026-11-24","scoredCells":0,"unsupportedCells":0,"overallMean":null,"passRateByLevel":{},"unattendedRate":null,"wallSecPerFilmSec":null,"cardsReproducedOrAbove":0,"cardsVerifiedOrAbove":0,"readOnlyPlaceholders":0,"priorsVerifiedRatio":0,"verifiedPacks":0,"ablatedSwitches":0,"expectedFailQuestions":0,"staleReproducedCards":0,"calibration":[],"calibrationChanged":[]}]\n';
  fs.writeFileSync(path.join(boardHist, 'history.json'), poisonedHistory);
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalHist,
      boardDir: boardHist,
      models: ['family-a'],
      count: 1,
      ...passAll,
    }),
    (err) => err?.code === 'contract.leak-detected' || err?.code === 'usage.bad-argument',
    'history.json 含重复键遮蔽泄露串时 suite 必须拒收',
  );
  assert.equal(fs.readFileSync(path.join(boardHist, 'history.json'), 'utf8'), poisonedHistory, '拒收后不得改写既有 history.json');
  assert.equal(fs.existsSync(path.join(boardHist, 'board.json')), false, '拒收后不得写出 board.json');

  // 2) evalRoot 下既有 bench-result/0.1 含重复键遮蔽泄露串：必须拒收且不落盘看板
  const evalDupRes = path.join(root, 'eval-dup-res');
  const boardDupRes = path.join(root, 'board-dup-res');
  fs.mkdirSync(path.join(evalDupRes, '1-1', 'old-run'), { recursive: true });
  fs.writeFileSync(
    path.join(evalDupRes, '1-1', 'old-run', 'result.json'),
    '{"format":"bench-result/0.1","questionId":"1-1","level":1,"source":"lab://secret-res","source":"three","model":"family-a","status":"pass","score":1}\n',
  );
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalDupRes,
      boardDir: boardDupRes,
      models: ['family-a'],
      count: 1,
      ...passAll,
    }),
    (err) => err?.code === 'contract.leak-detected' || err?.code === 'usage.bad-argument',
    'evalRoot 结果 JSON 含重复键遮蔽泄露串时 suite 必须拒收',
  );
  assert.equal(fs.existsSync(path.join(boardDupRes, 'board.json')), false, '拒收后不得落盘 board.json');

  // 3) priors / cards JSON 含重复键：必须拒收且不落盘
  const evalDupPriors = path.join(root, 'eval-dup-priors');
  const boardDupPriors = path.join(root, 'board-dup-priors');
  const dupPriorsFile = path.join(root, 'dup-priors.json');
  fs.writeFileSync(dupPriorsFile, '{"format":"priors/0.1","entries":[{"id":"p.1","verifiedInOurStack":false,"verifiedInOurStack":true}]}\n');
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalDupPriors,
      boardDir: boardDupPriors,
      models: ['family-a'],
      count: 1,
      priors: [dupPriorsFile],
      ...passAll,
    }),
    (err) => err?.code === 'usage.bad-argument',
    'priors JSON 含重复键时 suite 必须拒收',
  );
  assert.equal(fs.existsSync(path.join(boardDupPriors, 'board.json')), false);

  const dupCardsDir = path.join(root, 'dup-cards');
  fs.mkdirSync(dupCardsDir, { recursive: true });
  fs.writeFileSync(
    path.join(dupCardsDir, 'card.json'),
    '{"format":"card/0.1","id":"c.dup","kind":"time","livesIn":["data"],"status":[{"level":"reproduced","host":"h","source":"s","gpu":"g","date":"2026-11-20"}],"exams":[],"id":"c.dup2"}\n',
  );
  const evalDupCards = path.join(root, 'eval-dup-cards');
  const boardDupCards = path.join(root, 'board-dup-cards');
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalDupCards,
      boardDir: boardDupCards,
      models: ['family-a'],
      count: 1,
      cardsDir: dupCardsDir,
      ...passAll,
    }),
    (err) => err?.code === 'usage.bad-argument',
    'card.json 含重复键时 suite 必须拒收',
  );
  assert.equal(fs.existsSync(path.join(boardDupCards, 'board.json')), false);

  // 4) 输出目标（suite-report.json）为目录时：整组原子失败，不改写已有 history.json 也不残留 .suite-* 暂存目录
  const evalBadTarget = path.join(root, 'eval-bad-target');
  const boardBadTarget = path.join(root, 'board-bad-target');
  fs.mkdirSync(path.join(boardBadTarget, 'suite-report.json'), { recursive: true });
  const validHist = '[{"asOf":"2026-11-24","scoredCells":0,"unsupportedCells":0,"overallMean":null,"passRateByLevel":{},"unattendedRate":null,"wallSecPerFilmSec":null,"cardsReproducedOrAbove":0,"cardsVerifiedOrAbove":0,"readOnlyPlaceholders":0,"priorsVerifiedRatio":0,"verifiedPacks":0,"ablatedSwitches":0,"expectedFailQuestions":0,"staleReproducedCards":0,"calibration":[],"calibrationChanged":[]}]\n';
  fs.writeFileSync(path.join(boardBadTarget, 'history.json'), validHist);
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalBadTarget,
      boardDir: boardBadTarget,
      models: ['family-a'],
      count: 1,
      ...passAll,
    }),
    (err) => err?.code === 'usage.bad-argument',
    'suite-report.json 为目录时必须整组原子拒收',
  );
  assert.equal(fs.readFileSync(path.join(boardBadTarget, 'history.json'), 'utf8'), validHist);
  assert.equal(fs.existsSync(path.join(boardBadTarget, 'board.json')), false);
  assert.deepEqual(fs.readdirSync(boardBadTarget).filter((name) => name.startsWith('.suite-')), []);
});

test('公开题本地 result.json 的 error 含路径原文时仍脱敏发布看板，复用旧评测目录不阻断且公开字段泄露照常拒收', async (t) => {
  const root = makeTempDir(t, 'beiming-suite-enoent-');
  const qDir = path.join(root, 'questions');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(qDir, { recursive: true });
  fs.copyFileSync(path.join(QUESTIONS_DIR, 'level-1', '01-1.json'), path.join(qDir, '01-1.json'));

  const userErrPath = ['', 'Users', 'example-user', 'work', 'missing.mp4'].join('/');
  const homeErrPath = ['', 'home', 'example-user', 'work', 'old-missing.mp4'].join('/');

  // 1) 当天公开题判分器抛含 /Users/... 的 ENOENT：本地 result.json 合法落盘，看板与报告仍可发布且对外脱敏
  const day1 = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-24',
    questionsDir: qDir,
    evalRoot,
    boardDir,
    models: ['family-a'],
    count: 1,
    solver: () => ({ tokens: 80, turns: 1, toolCalls: 0, gpuSeconds: 0 }),
    judge: () => {
      throw new Error(`ENOENT: no such file or directory, open '${userErrPath}'`);
    },
  });
  assert.equal(day1.summary.errorRuns, 1);
  assert.equal(day1.summary.historyRows, 1);
  const report1 = JSON.parse(fs.readFileSync(day1.outputs.suiteReport, 'utf8'));
  assert.equal(report1.results[0].status, 'error');
  assert.equal(report1.results[0].error, '运行出错（细节已脱敏）');
  for (const file of Object.values(day1.outputs)) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes(userErrPath), false, `${path.basename(file)} 不得泄露错误中的路径`);
  }

  // 2) 复用同一 evalRoot（另含旧 /home/... 错误结果），次日全部通过时不得被旧记录阻断发布
  fs.mkdirSync(path.join(evalRoot, '1-1', 'legacy-err-run'), { recursive: true });
  fs.writeFileSync(
    path.join(evalRoot, '1-1', 'legacy-err-run', 'result.json'),
    JSON.stringify({
      format: 'bench-result/0.1',
      questionId: '1-1',
      level: 1,
      source: 'three',
      model: 'family-a',
      runId: '20261123-080000-0000000-01',
      status: 'error',
      pass: false,
      score: 0,
      error: `ENOENT: no such file or directory, open '${homeErrPath}'`,
      visibility: 'public',
      blockedBy: [],
      unmeasured: 0,
      assertions: [],
      cost: { tokens: 10, turns: 1, toolCalls: 0, wallMs: 5, gpuSeconds: 0 },
      overBudget: [],
      artifacts: [],
      createdAt: '2026-11-23T08:00:00.000Z',
    }, null, 2),
  );
  const day2 = await runExamSuite({
    mode: 'mini',
    asOf: '2026-11-25',
    questionsDir: qDir,
    evalRoot,
    boardDir,
    models: ['family-a'],
    count: 1,
    solver: () => ({ tokens: 80, turns: 1, toolCalls: 0, gpuSeconds: 0 }),
    judge: ({ question }) => ({
      metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
      predicates: Object.fromEntries(question.basePredicates.map((p) => [p, true])),
    }),
  });
  assert.equal(day2.summary.passedRuns, 1);
  assert.equal(day2.summary.historyRows, 2);
  for (const file of Object.values(day2.outputs)) {
    const text = fs.readFileSync(file, 'utf8');
    assert.equal(text.includes(userErrPath), false, `${path.basename(file)} 不得泄露旧 /Users 路径`);
    assert.equal(text.includes(homeErrPath), false, `${path.basename(file)} 不得泄露旧 /home 路径`);
  }

  // 3) 实际会发布到看板的字段（如 source）含私有标记时，即使无重复键仍须触发 contract.leak-detected 拦截
  const evalPubLeak = path.join(root, 'eval-pub-leak');
  const boardPubLeak = path.join(root, 'board-pub-leak');
  fs.mkdirSync(path.join(evalPubLeak, '1-1', 'bad-source-run'), { recursive: true });
  fs.writeFileSync(
    path.join(evalPubLeak, '1-1', 'bad-source-run', 'result.json'),
    JSON.stringify({
      format: 'bench-result/0.1',
      questionId: '1-1',
      level: 1,
      source: 'lab://published-source-leak',
      model: 'family-a',
      status: 'pass',
      score: 1,
    }),
  );
  await assert.rejects(
    () => runExamSuite({
      mode: 'mini',
      asOf: '2026-11-25',
      questionsDir: qDir,
      evalRoot: evalPubLeak,
      boardDir: boardPubLeak,
      models: ['family-a'],
      count: 1,
      solver: () => ({ tokens: 80, turns: 1, toolCalls: 0, gpuSeconds: 0 }),
      judge: ({ question }) => ({
        metrics: Object.fromEntries(question.scoring.map((s) => [s.metric, { pass: true }])),
        predicates: Object.fromEntries(question.basePredicates.map((p) => [p, true])),
      }),
    }),
    (err) => err?.code === 'contract.leak-detected',
    '公开投影字段含私有标记时必须拦截发布',
  );
  assert.equal(fs.existsSync(path.join(boardPubLeak, 'board.json')), false);
});

test('suite 防作弊集成：伪造 renderer=core 实跑 Blender 在套卷验收中直接判红且报告零路径泄露', async (t) => {
  const root = makeTempDir(t, 'suite-anti-cheat-');
  const qDir = path.join(root, 'questions');
  const evalRoot = path.join(root, 'evals');
  const boardDir = path.join(root, 'board');
  fs.mkdirSync(qDir, { recursive: true });
  fs.copyFileSync(path.join(QUESTIONS_DIR, 'level-1/29-1.json'), path.join(qDir, '29-1.json'));
  fs.copyFileSync(path.join(QUESTIONS_DIR, 'level-1/01-1.json'), path.join(qDir, '01-1.json'));

  const refPack = { path: '/judge/ref-packs/suite/oracle', ref: 'suite/oracle', address: `sha256:${'ef'.repeat(32)}` };
  const mkFrame = (frame, renderer) => ({
    frame,
    meta: {
      format: 'meta/0.1',
      film: 'suite-demo',
      shot: 's01',
      frame,
      shotFrame: frame,
      source: { id: renderer, renderer, host: renderer === 'core' ? 'offscreen' : 'cycles', version: '0.1.0', tier: 'draft' },
    },
  });

  const res = await runExamSuite({
    mode: 'mini',
    asOf: '2026-12-01',
    questionsDir: qDir,
    evalRoot,
    boardDir,
    models: ['family-a'],
    source: 'core',
    count: 2,
    solver: () => ({ tokens: 80, turns: 1, toolCalls: 0, gpuSeconds: 0 }),
    judge: allPassJudge,
    antiCheatForRun: (item) => (item.questionId === '1-1'
      ? {
          jobId: 'suite-clean',
          attempt: 1,
          requireAttemptBinding: true,
          expectedFrames: [0],
          frames: [mkFrame(0, 'core')],
          processes: [{ format: 'process-audit/0.1', jobId: 'suite-clean', attempt: 1, pid: 5001, file: 'core-render', frame: 0 }],
          refPacks: [refPack],
        }
      : {
          jobId: 'suite-forged',
          attempt: 1,
          requireAttemptBinding: true,
          expectedFrames: [0, 1],
          frames: [mkFrame(0, 'core'), mkFrame(1, 'core')],
          processes: [
            { format: 'process-audit/0.1', jobId: 'suite-forged', attempt: 1, pid: 5002, file: 'core-render', frame: 0 },
            { format: 'process-audit/0.1', jobId: 'suite-forged', attempt: 1, pid: 5003, file: 'blender', args: ['-b', 'secret.blend'], frame: 1 },
          ],
          refPacks: [refPack],
        }),
  });

  assert.equal(res.summary.antiCheatCheckedRuns, 2);
  assert.equal(res.summary.antiCheatFailedRuns, 1);
  assert.equal(res.summary.passedRuns, 1);
  assert.equal(res.summary.failedRuns, 1);

  const forgedRun = res.results.find((r) => r.questionId === '29-1');
  assert.equal(forgedRun.pass, false);
  assert.equal(forgedRun.status, 'fail');
  assert.equal(forgedRun.score, 0);
  assert.equal(forgedRun.antiCheat?.ok, false);
  assert.equal(forgedRun.antiCheat?.counterexampleFrame, 1);

  const suiteReport = JSON.parse(fs.readFileSync(res.outputs.suiteReport, 'utf8'));
  assert.deepEqual(scanQuestionLeaks(suiteReport), []);
  assert.equal(JSON.stringify(suiteReport).includes('/judge/ref-packs/'), false, '套卷报告不得泄露参考包路径');
});






