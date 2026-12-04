import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildBoardControllabilityPayload, redactObjectLocalPaths, renderNightlyMarkdownReport } from './report.mjs';
import {
  analyzeAlignmentCommits, analyzeCapabilityProgress, analyzeContractBreakingChanges, buildGovernanceSnapshot,
  computeBoardRejectionCorrelation, DAY_TYPE_PLANS, readGitCommitsSince, summarizeDailyUsage, summarizeLedgerTokens,
  toBoardGovernanceInput,
} from './governance.mjs';

const date = '2026-12-01';
const entry = { id: 'schema', date, contract: 'render', kind: 'breaking' };
const change = (id, kind = 'breaking') => ({ ...entry, id, kind });

test('冻结后的变更逐项计数、校验并脱敏', () => {
  const rows = [change('first', 'optional'), change('second'), change('third')];
  const summary = analyzeContractBreakingChanges(rows);
  assert.deepEqual(summary, { count: 2, threshold: 2, limitExceeded: false, entries: rows });
  assert.equal(analyzeContractBreakingChanges([...rows, entry]).limitExceeded, true);
  for (const invalid of [
    [entry, entry], [{ ...entry, kind: 'unknown' }], [{ ...entry, date: '2026-02-29' }],
    [{ ...entry, fromVersion: {} }], [{ ...entry, unknown: true }], [{ ...entry, contract: null }],
  ]) assert.throws(() => analyzeContractBreakingChanges(invalid));
  assert.throws(() => analyzeContractBreakingChanges([], { threshold: -1 }));
  const privateFile = join(tmpdir(), 'canary', 'artifact.json');
  const snapshot = buildGovernanceSnapshot({ entries: [{ ...entry, summary: `参见 ${privateFile}` }],
    dailyUsage: { dayType: 'regular-b', cutoverSteps: [privateFile] } });
  assert.ok(!JSON.stringify(snapshot).includes(privateFile));
  assert.match(snapshot.breakingChanges.entries[0].summary, /路径已隐去/);
});

test('对齐提交支持默认主题、自定义匹配和严格的阈值边界', () => {
  const commits = ['align docs', 'parity-sync tests', 'contract-sync', '契约对齐', 'malign', 'paint'].map((subject, i) => ({ sha: String(i), subject }));
  assert.deepEqual(analyzeAlignmentCommits(commits), { alignmentCount: 4, totalCount: 6, ratio: 4 / 6, threshold: 0.15, fanoutPaused: true });
  assert.equal(analyzeAlignmentCommits(commits, { matcher: s => s === 'paint', threshold: 1 / 6 }).fanoutPaused, false);
  assert.equal(analyzeAlignmentCommits(commits, { matcher: /sync/g }).alignmentCount, 2);
  assert.equal(analyzeAlignmentCommits([]).ratio, 0);
  assert.throws(() => analyzeAlignmentCommits([], { threshold: 2 }));
  assert.throws(() => analyzeAlignmentCommits([commits[0], commits[0]]));
  const [head] = readGitCommitsSince({ cwd: '.', maxCount: 1 });
  assert.match(head.sha, /^[a-f0-9]{40,64}$/);
  assert.equal(typeof head.subject, 'string');
  assert.deepEqual(readGitCommitsSince({ maxCount: 0 }), []);
  assert.throws(() => readGitCommitsSince({ maxCount: '--all' }));
  assert.throws(() => readGitCommitsSince({ since: '--all' }));
  assert.throws(() => readGitCommitsSince({ until: ' --all' }));
  assert.throws(() => readGitCommitsSince({ noMerges: 'true' }));
  assert.throws(() => readGitCommitsSince({ cwd: '   ' }));
});

test('readGitCommitsSince 按 UTC 时间窗与 noMerges 精确筛选提交', t => {
  const dir = fs.mkdtempSync(join(tmpdir(), 'beiming-gov-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (args, dateIso) => execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      ...(dateIso ? { GIT_AUTHOR_DATE: dateIso, GIT_COMMITTER_DATE: dateIso } : {}),
    },
  });
  git(['init', '-b', 'main']);
  const commit = (file, body, msg, dateIso) => {
    fs.writeFileSync(join(dir, file), body, 'utf8');
    git(['add', file]);
    git(['commit', '-m', msg], dateIso);
  };
  commit('a.txt', '1\n', 'prev-day', '2026-12-02T23:59:59Z');
  commit('b.txt', '1\n', 'day-start align docs', '2026-12-03T00:00:00Z');
  git(['checkout', '-b', 'side']);
  commit('c.txt', '1\n', 'side-branch feat', '2026-12-03T11:00:00Z');
  git(['checkout', 'main']);
  git(['merge', '--no-ff', 'side', '-m', 'merge side'], '2026-12-03T12:00:00Z');
  commit('d.txt', '1\n', 'day-end feat', '2026-12-03T23:59:59Z');
  commit('e.txt', '1\n', 'next-day', '2026-12-04T00:00:00Z');

  const withMerges = readGitCommitsSince({ cwd: dir, since: '2026-12-03T00:00:00Z', until: '2026-12-03T23:59:59Z' });
  assert.deepEqual(withMerges.map(c => c.subject), ['day-end feat', 'merge side', 'side-branch feat', 'day-start align docs']);
  const noMerges = readGitCommitsSince({ cwd: dir, since: '2026-12-03T00:00:00Z', until: '2026-12-03T23:59:59Z', noMerges: true });
  assert.deepEqual(noMerges.map(c => c.subject), ['day-end feat', 'side-branch feat', 'day-start align docs']);

  // 提交时间倒序（子提交早于 since、祖先提交在日窗内）时，--since-as-filter 仍能命中祖先提交
  commit('f.txt', '1\n', 'out-of-order child', '2026-12-01T12:00:00Z');
  const afterOutOfOrder = readGitCommitsSince({ cwd: dir, since: '2026-12-03T00:00:00Z', until: '2026-12-03T23:59:59Z', noMerges: true });
  assert.deepEqual(afterOutOfOrder.map(c => c.subject), ['day-end feat', 'side-branch feat', 'day-start align docs']);

  // Git 失败时对外仅输出固定说明与退出状态，绝不透传包含邮箱或路径的原始 stderr
  const fakeEmail = ['private-leak', 'corp-mail.org'].join('@');
  const prevEnv = {
    GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
    GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
    GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
  };
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = 'core.bare';
  process.env.GIT_CONFIG_VALUE_0 = `bad-${fakeEmail}`;
  try {
    assert.throws(
      () => readGitCommitsSince({ cwd: dir, since: '2026-12-03T00:00:00Z', noMerges: true }),
      (err) => {
        assert.equal(err.code, 'nightly.governance-git-failed');
        assert.match(err.message, /^git 提交记录读取失败（退出码 \d+）$/);
        assert.equal(err.message.includes(fakeEmail), false);
        assert.equal(err.message.includes('core.bare'), false);
        return true;
      },
    );
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('CLI JSON 整段遮蔽紧贴中文的绝对路径及带空格、中文逗号的后缀', () => {
  const paths = [
    ['', 'Users', 'Sample Person', 'My Notes', 'private.md'].join('/'),
    ['', 'home', "sample O'Brien，后缀", 'two words (draft)', 'private file'].join('/'),
    ['C:', 'Users', 'Sample Person', 'My Docs', 'private file.txt'].join('\\'),
    ['', '', 'fixture', 'share name，后缀', 'two words', 'private file'].join('\\'),
    ['', '', 'fixture-host', 'share', 'nested dir'].join('/'),
    ['file:', '', '', 'data', 'private，后缀', 'file'].join('/'),
    ['~', 'private，后缀', 'file'].join('/'),
    ...['tmp', 'var', 'private', 'etc', 'opt', 'Volumes', 'Library', 'System', 'Applications', 'srv', 'mnt', 'root', 'usr', 'data']
      .map(root => ['', root, '私有，后缀', 'file'].join('/')),
  ];
  const entries = paths.map((file, i) => ({ ...change(String(i)), contract: file, summary: `读取${file} 失败` }));
  entries.push({ ...change('relative'), contract: 'docs/public file.md', summary: '匹配 2 /3 帧' });
  const cutoverSteps = paths.map(file => `复制 "${file}"，随后复核`);
  const options = { entries, dailyUsage: { dayType: 'regular-a', cutoverSteps } };
  const cli = spawnSync(process.execPath, ['tools/nightly/governance.mjs', '--json', '--input', '-'], { input: JSON.stringify(options), encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const snapshot = JSON.parse(cli.stdout);
  const mask = '<路径已隐去>';
  for (const i of paths.keys()) {
    assert.equal(snapshot.breakingChanges.entries[i].contract, mask);
    assert.equal(snapshot.breakingChanges.entries[i].summary, mask);
    assert.equal(snapshot.usageBudget.cutoverSteps[i], mask);
  }
  assert.equal(snapshot.breakingChanges.entries.at(-1).contract, 'docs/public file.md');
  assert.equal(snapshot.breakingChanges.entries.at(-1).summary, '匹配 2 /3 帧');
  const raw = structuredClone(snapshot);
  raw.breakingChanges.entries = entries;
  raw.usageBudget.cutoverSteps = cutoverSteps;
  assert.deepEqual(redactObjectLocalPaths({ governance: raw }).governance, snapshot);
});

test('未传治理的旧报告保留斜杠分数，JSON 与 Markdown 字节和基线一致', () => {
  const summary = '匹配 2 /3 帧';
  const report = { ok: false, exitCode: 1, date, alerts: [{ source: 'probe', code: 'frames', message: summary }],
    pipeline: { stages: [{ order: 1, id: 'probe', label: '探针', blocking: true, status: 'fail', wallMs: 50, summary }] } };
  // 两个摘要取自同一输入在治理面板引入前的原始输出。
  const digest = bytes => createHash('sha256').update(bytes).digest('base64');
  assert.equal(digest(JSON.stringify(redactObjectLocalPaths(report))), 'vAJ3aGzo0i/lwvjJnehLmwDf6qMACF7jYT2pP8GsI1k=');
  const markdown = renderNightlyMarkdownReport(report);
  assert.ok(markdown.includes(summary));
  assert.equal(digest(markdown), 'aNvTv1iFSKW8XGIfIwQsJ93jSKzPHbq5lobnNzeq5LM=');
});

test('所有日预算、四栏差额、人工实耗、未知值与收尾红线', () => {
  assert.deepEqual(Object.values(DAY_TYPE_PLANS).map(Object.values), [
    [360, 480, 300, 60], [720, 300, 120, 60], [600, 420, 120, 60], [300, 720, 120, 60],
    [564, 480, 96, 60], [540, 504, 96, 60], [240, 720, 180, 60], [1500],
  ]);
  const usage = (impl, autoMetered = true) => summarizeDailyUsage({ dayType: 'regular-a', actual: { impl, verify: 420, integrate: 120, buffer: 60 }, autoMetered });
  const boundary = usage(420);
  assert.deepEqual(boundary.columns.impl, { planned: 600, actual: 420, delta: -180 });
  assert.deepEqual([boundary.totalPlanned, boundary.totalActual, boundary.remainingRatio, boundary.reserveWarning], [1200, 1020, 0.15, false]);
  assert.equal(usage(421).reserveWarning, true);
  assert.deepEqual([usage(601).overBudget, usage(601).remainingRatio], [true, -1 / 1200]);
  assert.equal(usage(0, false).autoMetered, false);
  const partial = usage(null);
  assert.deepEqual([partial.columns.impl, partial.columns.buffer.delta, partial.totalActual, partial.remainingRatio, partial.autoMetered,
    partial.reserveWarning, partial.overBudget], [{ planned: 600, actual: null, delta: null }, 0, null, null, false, false, false]);
  assert.equal(summarizeDailyUsage({ dayType: 'regular-a' }).totalActual, null);
  assert.equal(summarizeDailyUsage({ dayType: 'core-sprint' }).totalActual, null);
  assert.deepEqual(summarizeDailyUsage({ dayType: 'core-sprint', coreActual: 0 }).columns, { coreTrack: { planned: 1500, actual: 0, delta: -1500 } });
  assert.throws(() => usage(-1));
  assert.throws(() => summarizeDailyUsage({ dayType: 'constructor' }));
  assert.throws(() => summarizeDailyUsage({ dayType: 'core-sprint', actual: {} }));
});

test('作业和池的 token 各自汇总，账本坏行带行号报错', () => {
  const legacy = { format: 'job-ledger/0.1', tokens: 8 };
  const current = { format: 'job-ledger/0.2', totalTokens: 5, tokensByTier: { other: 5 }, poolUsage: [
    { unit: 'token', quantity: 3 }, { unit: 'gpu-sec', quantity: 20 },
  ] };
  assert.deepEqual(summarizeLedgerTokens([legacy, current].map(r => JSON.stringify(r)).join('\n') + '\n'), { rowCount: 2, tokens: 13, poolTokens: 3 });
  for (const invalid of ['{', null, { ...legacy, poolUsage: [] }, { ...current, tokens: 4 },
    { ...current, poolUsage: [null] }, { ...current, poolUsage: [{ unit: 'time', quantity: 3 }] },
    { ...legacy, tokens: -1 }, '{"format":"job-ledger/0.1","tokens":3,"tokens":0}']) {
    assert.throws(() => summarizeLedgerTokens([legacy, invalid]), /第 2 行/);
  }
});

test('整数 token 严格区分恰好留足、恰好用完和部分缺测下的实耗下限', () => {
  for (const [impl, verify, integrate, buffer, knownSpent, reserveWarning, overBudget] of [
    [544.6, 306.8, 135.1, 33.5, 1020, false, false],
    [544.6, 306.8, 135.1, 33.5001, 1020.0001, true, false],
    [830.2, 201.2, 168.2, 0.4, 1200, true, false],
    [830.2, 201.2, 168.2, 0.4001, 1200.0001, true, true],
    [null, 1019.9999, 0.0001, 0, 1020, false, false],
    [null, 1020, 0.0001, null, 1020.0001, true, false],
    [null, 1199.9999, 0.0001, null, 1200, true, false],
    [null, 1199.9999, 0.0002, null, 1200.0001, true, true],
  ]) {
    const dailyUsage = { dayType: 'regular-a', actual: { impl, verify, integrate, buffer }, autoMetered: true };
    const snapshot = buildGovernanceSnapshot({ dailyUsage });
    const u = snapshot.usageBudget;
    const complete = impl !== null;
    const remaining = (12_000_000 - Math.round(knownSpent * 10_000)) / 12_000_000;
    assert.deepEqual([u.knownSpent, u.totalActual, u.remainingRatio, u.autoMetered, u.reserveWarning, u.overBudget],
      [knownSpent, complete ? knownSpent : null, complete ? remaining : null, complete, reserveWarning, overBudget]);
    const panel = toBoardGovernanceInput(snapshot);
    assert.equal(panel.usageBudget.knownSpent, knownSpent);
    assert.deepEqual(buildBoardControllabilityPayload({ boardControllability: { governance: panel } }).governance, panel);
  }
  assert.equal(summarizeDailyUsage({ dayType: 'core-sprint', coreActual: 1500.0001 }).columns.coreTrack.delta, 0.0001);
  assert.equal(summarizeDailyUsage({ dayType: 'core-sprint', coreActual: 450000000000.0004 }).totalActual, 450000000000.0004);
  for (const coreActual of [0.00001, Number.MAX_VALUE]) assert.throws(() => summarizeDailyUsage({ dayType: 'core-sprint', coreActual }));
});

const days = counts => counts.map((passedCount, i) => ({ asOf: `2026-12-${String(i + 1).padStart(2, '0')}`, passedCount }));
test('停滞要求连续独立日期，中途增长、漏日、历史缺测都不能触发', () => {
  const week = days([4, 4, 3, 3, 3, 3, 3]);
  week[2] = { asOf: week[2].asOf, passingQuestions: ['a', 'b', 'c'] };
  week[3] = { asOf: week[3].asOf, passed: 3 };
  assert.deepEqual(analyzeCapabilityProgress(week), { windowDays: 7, observedDays: 7, deltaPassed: 0, status: 'inconclusive', stalledWeek: false, stopNonCapabilityItems: false });
  assert.equal(analyzeCapabilityProgress(days([4, 4, 5, 4, 4, 4, 4])).deltaPassed, 1);
  assert.equal(analyzeCapabilityProgress([...week.slice(0, 6), week[5]]).observedDays, 6);
  assert.equal(analyzeCapabilityProgress(week.filter((_, i) => i !== 2)).observedDays, 4);
  assert.equal(analyzeCapabilityProgress([...week, { asOf: '2026-12-08', passRateByLevel: {} }]).observedDays, 0);
  assert.equal(analyzeCapabilityProgress(week.slice(0, 2), { windowDays: 2 }).stalledWeek, true);
  assert.equal(analyzeCapabilityProgress(week.slice(0, 6)).stalledWeek, false);
  assert.throws(() => analyzeCapabilityProgress(week.toReversed()));
  assert.throws(() => analyzeCapabilityProgress([{ asOf: date, passed: null }]));
});

test('窗首只有计数时用后续题号并集证明最少新增量，否则保留未判定态', () => {
  const dates = days(Array(7).fill(1));
  for (const [p0, recent, delta, status] of [
    [1, [['a'], ['b'], ['c'], ['c'], ['c'], ['c']], 2, undefined],
    [1, [['a'], ['b'], ['b'], ['b'], ['b'], ['b']], 1, undefined],
    [1, [['a'], ['a'], ['a'], ['a'], ['a'], ['a']], 0, 'inconclusive'],
    [2, [[], [], [], [], [], []], 0, 'inconclusive'],
    [1, [['a', 'b'], ['c'], ['c'], ['c'], ['c'], ['c']], 2, undefined],
  ]) {
    const historyRows = dates.map(({ asOf }, i) => i ? { asOf, passingQuestions: recent[i - 1] } : { asOf, passed: p0 });
    const snapshot = buildGovernanceSnapshot({ historyRows });
    const c = snapshot.capability;
    assert.deepEqual([c.deltaPassed, c.status, c.stalledWeek, c.stopNonCapabilityItems], [delta, status, false, false]);
    const panel = toBoardGovernanceInput(snapshot);
    assert.deepEqual(panel.capability, c);
    const md = renderNightlyMarkdownReport({ governance: snapshot, boardControllability: { governance: panel } });
    assert.equal(md.includes('停滞未判定'), status === 'inconclusive');
    assert.doesNotMatch(md, /停止非能力事项/);
  }
  assert.equal(analyzeCapabilityProgress(dates).stalledWeek, true);
});

test('相关性有符号，常量和不足三点返回未测量', () => {
  const samples = (x, y) => x.map((boardScore, i) => ({ date: days(x)[i].asOf, boardScore, rejectionRate: y[i] }));
  const corr = (x, y) => computeBoardRejectionCorrelation(samples(x, y));
  assert.deepEqual(corr([0, 1], [1, 0]), { sampleCount: 2, pearsonR: null, status: 'insufficient-data' });
  assert.equal(corr([1, 1, 1], [0, 0.5, 1]).pearsonR, null);
  assert.equal(corr([1, 2, 3], [0.1, 0.1, 0.1]).pearsonR, null);
  assert.deepEqual(corr([1, 2, 3], [1, 0.5, 0]), { sampleCount: 3, pearsonR: -1, status: 'computed' });
  assert.equal(corr([1, 2, 4], [0, 1, 1]).pearsonR, 0.755929);
  assert.equal(corr([-1e308, 0, 1e308], [0, 1e-300, 2e-300]).pearsonR, 1);
  const close = [0, 1, 2].map(i => 1.5 + i * Number.EPSILON);
  assert.equal(corr(close, [0, 0.5, 1]).pearsonR, 1);
  assert.equal(corr(close.toReversed(), [0, Number.MIN_VALUE, 2 * Number.MIN_VALUE]).pearsonR, -1);
  assert.throws(() => corr([1], [1.5]));
});

test('窗首未过的新题即使中途通过又回落，也只计一次并阻止停滞告警', () => {
  const historyRows = days(Array(7).fill(1)).map(({ asOf }, i) => ({ asOf, passingQuestions: [i === 1 || i === 4 ? 'new' : 'first'] }));
  const snapshot = buildGovernanceSnapshot({ historyRows });
  assert.deepEqual(snapshot.capability, { windowDays: 7, observedDays: 7, deltaPassed: 0, newPassingCount: 1,
    stalledWeek: false, stopNonCapabilityItems: false });
  const panel = toBoardGovernanceInput(snapshot);
  assert.deepEqual(panel.capability, snapshot.capability);
  assert.match(renderNightlyMarkdownReport({ governance: snapshot }), /窗首未通过的题中有 1 题通过/);
  assert.equal(analyzeCapabilityProgress(historyRows, { windowDays: 2 }).stalledWeek, true);
});

test('治理数据边界拒绝代理、继承属性、空洞和访问器，绝不调用陷阱', () => {
  let calls = 0;
  const trap = () => { calls++; };
  for (const bad of [new Proxy(entry, { get: trap, ownKeys: trap }), Object.create(entry),
    { ...entry, get date() { return trap(); } }, JSON.parse('{"__proto__":{}}')]) {
    assert.throws(() => analyzeContractBreakingChanges([bad]));
  }
  assert.throws(() => analyzeContractBreakingChanges(Array(1)));
  assert.throws(() => buildGovernanceSnapshot(new Proxy({}, { get: trap })));
  const raw = buildGovernanceSnapshot();
  assert.throws(() => toBoardGovernanceInput({ ...raw, breakingChanges: new Proxy({}, { get: trap }) }));
  for (const entries of [new Proxy([], { get: trap, ownKeys: trap }), Array(1), [{ get kind() { return trap(); } }]]) {
    assert.throws(() => toBoardGovernanceInput({ ...raw, breakingChanges: { ...raw.breakingChanges, entries } }));
  }
  assert.equal(calls, 0);
});

test('报告投影前从契约明细、各日计划与实耗重新核对计数、差额及合计', () => {
  for (const dayType of Object.keys(DAY_TYPE_PLANS)) {
    const snapshot = buildGovernanceSnapshot({ dailyUsage: { dayType } });
    assert.doesNotThrow(() => toBoardGovernanceInput(snapshot));
  }
  const base = buildGovernanceSnapshot({ entries: [change('a'), change('b'), change('c'), change('d', 'optional')],
    dailyUsage: { dayType: 'regular-a', actual: { impl: 620, verify: 420, integrate: 120, buffer: 40 } } });
  for (const tamper of [
    s => { Object.assign(s.breakingChanges, { count: 0, limitExceeded: false }); },
    s => { s.breakingChanges.entries[0].kind = 'optional'; },
    s => { s.breakingChanges.entries[2].id = s.breakingChanges.entries[1].id; },
    s => { delete s.breakingChanges.entries[0].id; },
    s => { delete s.breakingChanges.entries; },
    s => { delete s.usageBudget.columns; },
    s => { s.usageBudget.columns.impl.delta = -20; },
    s => { Object.assign(s.usageBudget.columns.impl, { planned: 610, delta: 10 }); Object.assign(s.usageBudget.columns.verify, { planned: 410, delta: 10 }); },
    s => { s.usageBudget.columns.extra = { actual: 10, planned: 10, delta: 0 }; },
    s => { delete s.usageBudget.columns.buffer; },
    s => { s.usageBudget.dayType = 'sprint-day'; },
    s => { s.usageBudget.totalPlanned++; }, s => { s.usageBudget.totalActual++; }, s => { s.usageBudget.knownSpent++; },
    s => { s.usageBudget.remainingRatio = 1; }, s => { s.usageBudget.reserveWarning = false; }, s => { s.usageBudget.overBudget = true; },
    s => { s.usageBudget.columns.buffer.actual = null; s.usageBudget.columns.buffer.delta = null; },
  ]) {
    const governance = structuredClone(base);
    tamper(governance);
    for (const output of [buildBoardControllabilityPayload, renderNightlyMarkdownReport, redactObjectLocalPaths]) {
      assert.throws(() => output({ governance }), TypeError);
    }
  }
  const governance = structuredClone(base), attached = toBoardGovernanceInput(base);
  for (const g of [governance, attached]) Object.assign(g.breakingChanges, { count: 0, limitExceeded: false });
  assert.throws(() => renderNightlyMarkdownReport({ governance, boardControllability: { governance: attached } }), /明细不一致/);
});

test('快照投影与报告兼容，离线命令支持 JSON 输入', () => {
  const options = { entries: [entry], dailyUsage: { dayType: 'contract-day' } };
  const snapshot = buildGovernanceSnapshot(options);
  const panel = toBoardGovernanceInput(snapshot);
  assert.equal(Object.hasOwn(panel.breakingChanges, 'entries'), false);
  assert.equal(Object.hasOwn(panel.usageBudget, 'cutoverSteps'), false);
  const base = { ok: false, date, recordedAt: date + 'T00:00:00Z' };
  const legacy = buildBoardControllabilityPayload(base);
  const boardControllability = buildBoardControllabilityPayload({ ...base, governance: snapshot });
  assert.deepEqual(boardControllability, { ...legacy, governance: panel });
  const old = renderNightlyMarkdownReport({ ...base, boardControllability: legacy });
  const updated = renderNightlyMarkdownReport({ ...base, boardControllability });
  assert.ok(updated.startsWith(old));
  assert.match(updated, /治理与风控摘要[\s\S]*实耗 未测量/);
  assert.doesNotMatch(old, /治理与风控摘要/);
  assert.equal(renderNightlyMarkdownReport({ ...base, boardControllability: legacy, governance: snapshot }), updated);
  const cli = spawnSync(process.execPath, ['tools/nightly/governance.mjs', '--json', '--input', '-'], { input: JSON.stringify(options), encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.deepEqual(JSON.parse(cli.stdout), snapshot);
});

test('JSON 和 Markdown 的两个入口都重算派生态，同时传入时核对公开摘要全文', () => {
  const snapshot = buildGovernanceSnapshot({ dailyUsage: { dayType: 'regular-a', actual: { impl: 1201 } } });
  const panel = toBoardGovernanceInput(snapshot);
  for (const output of [buildBoardControllabilityPayload, renderNightlyMarkdownReport, redactObjectLocalPaths]) {
    assert.throws(() => output({ get governance() { return assert.fail('读取了治理访问器'); } }), TypeError);
    for (const [section, key] of [
      ['breakingChanges', 'limitExceeded'], ['alignmentCommits', 'fanoutPaused'],
      ['usageBudget', 'reserveWarning'], ['usageBudget', 'overBudget'], ['usageBudget', 'autoMetered'],
      ['capability', 'stalledWeek'], ['capability', 'stopNonCapabilityItems'],
    ]) {
      const raw = structuredClone(snapshot), attached = structuredClone(panel);
      raw[section][key] = attached[section][key] = !panel[section][key];
      assert.throws(() => output({ governance: raw }), TypeError, key);
      assert.throws(() => output({ boardControllability: { governance: attached } }), TypeError, key);
      assert.throws(() => output({ governance: snapshot, boardControllability: { governance: attached } }), TypeError, key);
    }
    const other = structuredClone(panel);
    other.breakingChanges.threshold++;
    assert.doesNotThrow(() => output({ boardControllability: { governance: other } }));
    assert.throws(() => output({ governance: snapshot, boardControllability: { governance: other } }), /治理摘要不一致/);
    assert.doesNotThrow(() => output({ governance: snapshot, boardControllability: { governance: panel } }));
    const stale = structuredClone(snapshot);
    stale.usageBudget.columns.impl.actual = 0;
    assert.throws(() => output({ governance: stale }), TypeError);
  }
});
