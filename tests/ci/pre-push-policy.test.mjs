// .orca/track-policy.json 与 tools/pre-push-check.mjs 的离线单测（不联网、不跑渲染）：
// 1) 仓库里的轨道策略合法、bot-tools.json 不存在，轨道 1 预算、Track 3 白名单与红线是派单卡定的值；
// 2) 负向：在临时目录注入 .orca/bot-tools.json 或非法策略，validateTrackPolicy() 逐条 Fail-Closed 报错；
// 3) 硬包的闸门本身：CI 分流单测 skipped > 0 不放过，超预算的子进程被终止。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, ciPassed, runWithDeadline, testCounts, validateTrackPolicy } from '../../tools/pre-push-check.mjs';
import { makeRepo } from './helpers.mjs';

const policy = JSON.parse(fs.readFileSync(path.join(REPO, '.orca/track-policy.json'), 'utf8'));
// 在临时目录里放一份被改坏的策略，返回校验结果
const broken = (mutate, extra = {}) => {
  const copy = structuredClone(policy);
  if (mutate) mutate(copy);
  const { root, cleanup } = makeRepo({ '.orca/track-policy.json': JSON.stringify(copy), ...extra });
  try { return validateTrackPolicy(root); } finally { cleanup(); }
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
  assert.equal(policy.blind_judge_envelope.allowed_kinds.length, 4);
  const redline = new RegExp(policy.redline_regex);
  for (const f of ['beiming/kernel/guard.mjs', 'beiming/api/x.mjs', 'beiming/jobs/x.mjs', 'beiming/sources/core/x.wgsl', '.github/workflows/ci.yml', 'tests/ci/shards.mjs', 'tests/ci/ci-plan.test.mjs', 'tests/ci/ci-filter.mjs']) assert.ok(redline.test(f), `${f} 应命中红线`);
  for (const f of ['docs/README.md', 'tools/pre-push-check.mjs']) assert.equal(redline.test(f), false, `${f} 不应命中红线`);
});

test('注入 .orca/bot-tools.json：Fail-Closed 报出这个文件名', () => {
  const r = broken(null, { '.orca/bot-tools.json': '{}' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => e.includes('.orca/bot-tools.json')), r.errors.join('；'));
});

test('非法策略逐条报错：缺文件、坏 JSON、错类型、坏正则、超预算、证据信封不是四项', () => {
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

test('子进程到预算还没结束：连同进程树一起终止，按失败（code = null）返回', { timeout: 5000 }, async () => {
  const r = await runWithDeadline(['-e', 'setInterval(() => {}, 1000)'], Date.now() + 300);
  assert.equal(r.code, null);
  assert.match(r.out, /已终止/);
});
