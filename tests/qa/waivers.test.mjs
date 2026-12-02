// QA 豁免与台账放行审批人校验：中文禁词与英文前缀变体均须拦下（与 vocab.js 的 isAgentName 同口径），
// 合法人工审批人正常通过，且仓库现有豁免文件判定结果不变。
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, tmp, cleanup, writeJson } from './helpers.mjs';
import { validateWaiver, collectWaivers } from '../../tools/qa/lib/waivers.mjs';
import { runAll } from '../../tools/repo-check/rules/qa/index.mjs';
import { isAgentName } from '../../engine/production/vocab.js';

after(cleanup);

const CJK_AGENT_NAMES = [
  '代理',
  '代理审片',
  '助手',
  ' 助手 ',
  '助手 1',
  '智能体',
  '智能体自动批准',
  '机器人',
  '机器人审核',
];

const ASCII_AGENT_NAMES = [
  'agent',
  'agent1',
  'agent_1',
  'AI',
  'AI 助手',
  'AI助手',
  'Claude',
  'Claude Code',
  'assistant',
  'bot',
  'bot-1',
  'GPT-5',
  'gpt4o',
  'codex',
];

const HUMAN_NAMES = [
  '用户',
  '集成负责人',
  '导演',
  '审片人',
  'Botanist',
  'Aisle',
  'Gait',
  'Agentic',
];

const makeWaiver = approvedBy => ({
  check: 'texts.duration',
  target: 'subtitle',
  reason: '测试用豁免理由',
  approvedBy,
  quote: '测试用原话',
  source: '测试用出处',
});

const makeKnownIssue = (id, approvedBy) => ({
  id,
  title: '测试问题',
  severity: 'P2',
  status: 'waived',
  film: 'demo',
  symptom: '测试现象',
  rootCause: '测试根因',
  evidence: '测试证据',
  owner: 'QA',
  regression: { command: 'node tools/qa/cli.mjs --help' },
  release: { approvedBy, quote: '测试原话', source: '测试出处', date: '2026-11-10' },
});

test('validateWaiver 与 collectWaivers：中文禁词审批人（代理/助手/智能体/机器人）须被拦截', () => {
  for (const name of CJK_AGENT_NAMES) {
    assert.equal(isAgentName(name), true, `vocab.isAgentName 应拦截：${name}`);
    const probs = validateWaiver(makeWaiver(name));
    assert.ok(probs.some(p => /agent 自己/.test(p)), `validateWaiver 应拦截中文禁词审批人「${name}」，实际：${JSON.stringify(probs)}`);
    const collected = collectWaivers({ film: { id: 'none', qa: { waivers: [makeWaiver(name)] } }, files: [], root: ROOT });
    assert.equal(collected.waivers.length, 0, `collectWaivers 不应采纳审批人「${name}」`);
    assert.ok(collected.warnings.some(w => /agent 自己/.test(w)), `collectWaivers 应给出告警：${name}`);
  }
});

test('validateWaiver 与 collectWaivers：英文禁词及前缀变体拦截、合法人工审批人放行，与 vocab.isAgentName 一致', () => {
  for (const name of ASCII_AGENT_NAMES) {
    assert.equal(isAgentName(name), true, `vocab.isAgentName 应拦截：${name}`);
    const probs = validateWaiver(makeWaiver(name));
    assert.ok(probs.some(p => /agent 自己/.test(p)), `validateWaiver 应拦截审批人「${name}」，实际：${JSON.stringify(probs)}`);
    const collected = collectWaivers({ film: { id: 'none', qa: { waivers: [makeWaiver(name)] } }, files: [], root: ROOT });
    assert.equal(collected.waivers.length, 0, `collectWaivers 不应采纳审批人「${name}」`);
    assert.ok(collected.warnings.some(w => /agent 自己/.test(w)), `collectWaivers 应给出告警：${name}`);
  }
  for (const name of HUMAN_NAMES) {
    assert.equal(isAgentName(name), false, `vocab.isAgentName 应放行：${name}`);
    assert.deepEqual(validateWaiver(makeWaiver(name)), [], `validateWaiver 应放行审批人「${name}」`);
    const collected = collectWaivers({ film: { id: 'none', qa: { waivers: [makeWaiver(name)] } }, files: [], root: ROOT });
    assert.equal(collected.waivers.length, 1, `collectWaivers 应采纳审批人「${name}」`);
    assert.deepEqual(collected.warnings, []);
  }
});

test('repo-check QA 规则：qa.known-issues 与 qa.waivers 均拦下中文禁词与英文前缀变体，放行合法人工审批人', async () => {
  const blockedSamples = ['助手', '代理', '代理审片', '智能体', '机器人', 'gpt4o', 'AI助手'];
  for (const name of blockedSamples) {
    const root = tmp();
    fs.cpSync(path.join(ROOT, 'tools/qa'), path.join(root, 'tools/qa'), { recursive: true });
    fs.mkdirSync(path.join(root, 'docs/quality/waivers'), { recursive: true });
    fs.mkdirSync(path.join(root, 'films/demo'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'docs/quality/QA-GATE.md'), path.join(root, 'docs/quality/QA-GATE.md'));
    writeJson(path.join(root, 'docs/quality/known-issues.json'), {
      issues: [makeKnownIssue('QA-A-001', name)],
    });
    writeJson(path.join(root, 'docs/quality/waivers/demo.json'), {
      waivers: [makeWaiver(name)],
    });
    writeJson(path.join(root, 'films/demo/film.json'), {
      qa: { waivers: [makeWaiver(name)] },
    });

    const res = Object.fromEntries((await runAll({ root })).map(r => [r.id, r]));
    assert.equal(res['qa.known-issues'].ok, false, `qa.known-issues 应拦截审批人「${name}」`);
    assert.ok(
      res['qa.known-issues'].findings.some(f => f.level === 'error' && /agent 自己放行/.test(f.message)),
      `qa.known-issues 错误文案应指出自批：${name}`,
    );
    assert.equal(res['qa.waivers'].ok, false, `qa.waivers 应拦截审批人「${name}」`);
    const waiverErrors = res['qa.waivers'].findings.filter(f => f.level === 'error' && /agent 自己/.test(f.message));
    assert.equal(waiverErrors.length, 2, `qa.waivers 应同时拦下豁免文件与 film.json 中的「${name}」`);
  }

  // 合法人工审批人在两项规则下都应通过
  const okRoot = tmp();
  fs.cpSync(path.join(ROOT, 'tools/qa'), path.join(okRoot, 'tools/qa'), { recursive: true });
  fs.mkdirSync(path.join(okRoot, 'docs/quality/waivers'), { recursive: true });
  fs.mkdirSync(path.join(okRoot, 'films/demo'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'docs/quality/QA-GATE.md'), path.join(okRoot, 'docs/quality/QA-GATE.md'));
  writeJson(path.join(okRoot, 'docs/quality/known-issues.json'), {
    issues: HUMAN_NAMES.map((name, i) => makeKnownIssue(`QA-A-${String(i + 1).padStart(3, '0')}`, name)),
  });
  writeJson(path.join(okRoot, 'docs/quality/waivers/demo.json'), {
    waivers: HUMAN_NAMES.map(name => makeWaiver(name)),
  });
  writeJson(path.join(okRoot, 'films/demo/film.json'), {
    qa: { waivers: [makeWaiver('用户')] },
  });
  const okRes = Object.fromEntries((await runAll({ root: okRoot })).map(r => [r.id, r]));
  assert.equal(okRes['qa.known-issues'].ok, true);
  assert.equal(okRes['qa.waivers'].ok, true);
});

test('仓库现有豁免文件判定结果保持一致', async () => {
  // 1. docs/quality/waivers/beiming-10s.json：4 条已获负责人批准生效，全部采纳、0 条待批准草稿告警
  const beimingFile = 'docs/quality/waivers/beiming-10s.json';
  const beimingDoc = JSON.parse(fs.readFileSync(path.join(ROOT, beimingFile), 'utf8'));
  assert.equal(beimingDoc.waivers.length, 4);
  for (const w of beimingDoc.waivers) {
    assert.equal(w.status, undefined);
    assert.equal(w.approvedBy, 'project-owner');
    assert.equal(w.approvedAt, '2026-12-03');
    assert.deepEqual(validateWaiver(w), []);
  }
  const beimingCollected = collectWaivers({ files: [beimingFile], root: ROOT });
  assert.equal(beimingCollected.waivers.length, 4);
  assert.deepEqual(beimingCollected.warnings, []);

  // 2. tests/qa/fixtures/waivers.sample.json：1 条用户批准生效，1 条 agent 自批被拒
  const sampleFile = 'tests/qa/fixtures/waivers.sample.json';
  const sampleDoc = JSON.parse(fs.readFileSync(path.join(ROOT, sampleFile), 'utf8'));
  assert.equal(sampleDoc.waivers.length, 2);
  assert.deepEqual(validateWaiver(sampleDoc.waivers[0]), []);
  assert.deepEqual(validateWaiver(sampleDoc.waivers[1]), [
    'approvedBy 不能是 agent 自己：豁免只能由用户或集成负责人批准（D08）',
  ]);
  const sampleCollected = collectWaivers({ files: [sampleFile], root: ROOT });
  assert.equal(sampleCollected.waivers.length, 1);
  assert.equal(sampleCollected.waivers[0].approvedBy, '用户');
  assert.equal(sampleCollected.warnings.length, 1);
  assert.match(sampleCollected.warnings[0], /agent 自己/);

  // 3. 仓库 repo-check QA 规则：零开放草稿告警，4 条生效豁免与已知问题台账全部通过
  const res = Object.fromEntries((await runAll({ root: ROOT })).map(r => [r.id, r]));
  assert.equal(res['qa.waivers'].ok, true);
  assert.deepEqual(res['qa.waivers'].findings, [
    { level: 'ok', message: '4 条生效的豁免都合格' },
  ]);
  assert.equal(res['qa.known-issues'].ok, true);
  assert.deepEqual(res['qa.known-issues'].findings, [
    { level: 'ok', message: '10 条台账结构合格' },
  ]);
  const knownIssues = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/quality/known-issues.json'), 'utf8'));
  const qaA003 = knownIssues.issues.find(x => x.id === 'QA-A-003');
  assert.ok(qaA003, '应存在 QA-A-003');
  assert.equal(qaA003.status, 'waived', 'QA-A-003 应为 waived');
  assert.equal(qaA003.release?.approvedBy, 'project-owner', 'QA-A-003 应有负责人批准记录');
  assert.equal(qaA003.release?.date, '2026-12-03', 'QA-A-003 应有审批日期');
  const qaA001 = knownIssues.issues.find(x => x.id === 'QA-A-001');
  assert.ok(qaA001, '应存在 QA-A-001');
  assert.equal(qaA001.status, 'open', 'QA-A-001 未获单独放行原话，应保持 open');
  assert.equal(qaA001.release, undefined, 'QA-A-001 不应含未授权 release');
});
