#!/usr/bin/env node
// 北冥仓库 · 推送前 3 秒硬包（Fail-Closed）：五条检查并行跑，任一条不过、或总耗时超预算，都退出 4。
//   node tools/pre-push-check.mjs
//   npm run check:pre-push
// 纯 Node、零第三方依赖；不 import beiming/（守 no-reverse-import），架构守卫按子进程跑。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { CliError, defineCommand, isMain, runCli } from './lib/cli.mjs';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POLICY = '.orca/track-policy.json';
const FORBIDDEN = '.orca/bot-tools.json';
const PRE_PUSH_CMD = 'npm run check:pre-push';
const BUDGET_MS = 3000;
const KINDS = ['command-exit', 'test-count', 'diff-stat', 'log-excerpt'];
/** Track 1 的上限（docs/dev-pre-push-and-gpu-smoke.md）：策略里的值只能等于或低于它，调高即视为放宽轨道。 */
const TRACK1_MAX = { max_files: 5, max_loc: 250, max_imports: 3 };
/** 红线正则必须命中的代表路径：正则被改窄、漏掉核心目录时拒绝。 */
const REDLINE_MUST_HIT = ['beiming/kernel/guard.mjs', 'beiming/api/x.mjs', 'beiming/jobs/x.mjs', 'beiming/sources/core/x.wgsl', '.github/workflows/ci.yml', 'tests/ci/shards.mjs', 'tests/ci/ci-plan.test.mjs', 'tests/ci/ci-filter.mjs'];

// 校验统一派单器的轨道策略：任何缺失、类型不对、正则不合法或被弱化、预算超限都算错误（Fail-Closed，不做「大概是」的兜底）。
export function validateTrackPolicy(root = REPO) {
  const errors = [];
  const bad = m => errors.push(m);
  const obj = (v, n) => { if (!v || typeof v !== 'object' || Array.isArray(v)) bad(`${n} 须为对象`); return v && typeof v === 'object' ? v : {}; };
  const posInt = (v, n, max = Infinity) => { if (!Number.isInteger(v) || v < 1 || v > max) bad(`${n} 须为 1–${max} 的整数`); };
  const strList = (v, n) => { if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x)) bad(`${n} 须为非空字符串数组`); };
  const regex = (v, n) => { if (typeof v !== 'string' || !v) { bad(`${n} 须为非空字符串`); return null; } try { return new RegExp(v); } catch { bad(`${n} 不是合法正则`); return null; } };
  if (fs.existsSync(path.join(root, FORBIDDEN))) bad(`${FORBIDDEN} 不允许存在：统一派单器只读 ${POLICY}`);
  const file = path.join(root, POLICY);
  if (!fs.existsSync(file)) { bad(`缺少 ${POLICY}`); return { ok: false, errors }; }
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { bad(`${POLICY} 不是合法 JSON：${e.message}`); return { ok: false, errors }; }
  const t1 = obj(p.track1, 'track1');
  for (const [k, max] of Object.entries(TRACK1_MAX)) posInt(t1[k], `track1.${k}`, max);
  strList(p.track3_whitelist, 'track3_whitelist');
  const redline = regex(p.redline_regex, 'redline_regex');
  if (redline) { const miss = REDLINE_MUST_HIT.filter(f => !redline.test(f)); if (miss.length) bad(`redline_regex 被弱化：没命中红线路径 ${miss.join('、')}`); }
  if (!Array.isArray(p.semantic_triggers) || !p.semantic_triggers.length) bad('semantic_triggers 须为非空数组');
  else p.semantic_triggers.forEach((t, i) => { const o = obj(t, `semantic_triggers[${i}]`); if (typeof o.id !== 'string' || !o.id) bad(`semantic_triggers[${i}].id 须为非空字符串`); regex(o.pattern, `semantic_triggers[${i}].pattern`); });
  const tb = obj(p.track_budgets, 'track_budgets');
  const b1 = obj(tb.track1, 'track_budgets.track1'), b2 = obj(tb.track2, 'track_budgets.track2'), b3 = obj(tb.track3, 'track_budgets.track3');
  if (b1.multi_candidate_fan_out !== 0) bad('track_budgets.track1.multi_candidate_fan_out 须为 0（Track 1 不做多候选扇出）');
  posInt(b2.max_candidates, 'track_budgets.track2.max_candidates', 3);
  if (b2.max_depth !== 1) bad('track_budgets.track2.max_depth 须为 1（只读 / 测试扇出只展开一层）');
  posInt(b3.max_candidates, 'track_budgets.track3.max_candidates', 3);
  posInt(b3.time_cap_hours, 'track_budgets.track3.time_cap_hours', 48);
  if (p.pre_push_cmd !== PRE_PUSH_CMD) bad(`pre_push_cmd 须为 ${PRE_PUSH_CMD}`);
  const env = obj(p.blind_judge_envelope, 'blind_judge_envelope');
  if (env.max_evidences !== 4) bad('blind_judge_envelope.max_evidences 须为 4');
  if (!Array.isArray(env.allowed_kinds) || env.allowed_kinds.length !== 4 || env.allowed_kinds.some(k => !KINDS.includes(k))) bad(`blind_judge_envelope.allowed_kinds 须恰为四项硬证据：${KINDS.join(' / ')}`);
  return { ok: errors.length === 0, errors };
}

const tail = out => out.trim().split('\n').filter(Boolean).pop() ?? '';
/** node --test 的结论行（ℹ pass 10 / # pass 10）→ { pass, fail, skipped }；没有结论行的输出三项都是 undefined。 */
export const testCounts = out => Object.fromEntries([...out.matchAll(/^(?:ℹ |# )(pass|fail|skipped) (\d+)$/gm)].map(m => [m[1], Number(m[2])]));
/** CI 分流单测的通过条件：退出码 0 还不够，pass 要大于 0，fail 与 skipped 都必须是 0（被改成 test.skip 的用例不能静默过门）。 */
export const ciPassed = c => c.pass > 0 && !c.fail && !c.skipped;

// 跑一个子进程；到 deadline（绝对时间戳）还没结束就连同它的整棵进程树一起终止，按失败（code = null）返回，不让单个检查挂死整个硬包。
export function runWithDeadline(args, deadline) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
    let out = '', timedOut = false;
    const collect = d => { out += d; };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(() => { timedOut = true; out += '\n超过剩余预算，已终止\n'; try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }, Math.max(0, deadline - Date.now()));
    child.on('close', code => { clearTimeout(timer); resolve({ code: timedOut ? null : code, out }); });
  });
}

async function run(ctx) {
  const t0 = Date.now(), deadline = t0 + BUDGET_MS;
  const staged = (spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: REPO, encoding: 'utf8', timeout: BUDGET_MS }).stdout ?? '').split('\n').filter(f => f.endsWith('.mjs'));
  const eslint = path.join(REPO, 'node_modules/eslint/bin/eslint.js');
  const lintArgs = staged.length && fs.existsSync(eslint) ? [eslint, ...staged] : null;
  const jobs = [
    { label: '架构守卫', args: ['beiming/kernel/guard.mjs'] },
    { label: 'CI 分流单测', args: ['--test', 'tests/ci/ci-plan.test.mjs', 'tests/ci/shards.test.mjs'], gate: ciPassed },
    { label: '合规扫描（暂存区）', args: ['tools/compliance/scan.mjs', '--staged'] },
    { label: 'ESLint（暂存 .mjs）', args: lintArgs, skipped: staged.length ? '找不到 eslint，跳过' : '无暂存 .mjs，跳过' },
  ];
  const results = await Promise.all(jobs.map(async j => {
    if (!j.args) return { label: j.label, ok: true, code: 0, summary: j.skipped };
    const { code, out } = await runWithDeadline(j.args, deadline);
    const c = testCounts(out);
    return { label: j.label, ok: code === 0 && (!j.gate || j.gate(c)), code, summary: (j.gate ? `pass ${c.pass ?? 0} / fail ${c.fail ?? 0} / skipped ${c.skipped ?? 0}` : tail(out)) || `退出码 ${code}`, detail: out.trim().split('\n').slice(-15).join('\n') };
  }));
  const policy = validateTrackPolicy();
  results.push({ label: '轨道策略', ok: policy.ok, code: policy.ok ? 0 : 4, summary: policy.ok ? `${POLICY} 合法，${FORBIDDEN} 不存在` : policy.errors.join('；'), detail: '' });
  const failed = results.filter(r => !r.ok);
  const ms = Date.now() - t0, over = ms > BUDGET_MS;
  results.forEach((r, i) => {
    ctx.out(`[${i + 1}/${results.length}] ${r.ok ? 'pass' : 'FAIL'}  ${r.label} · ${r.summary}`);
    if (!r.ok && r.detail) ctx.out(`${r.detail}\n`);
  });
  ctx.out(`推送前硬包：${results.length - failed.length}/${results.length} 通过，总耗时 ${ms}ms（预算 ${BUDGET_MS}ms）${over ? ' · 超预算' : ''}\n`);
  const data = { passed: results.length - failed.length, total: results.length, ms, budgetMs: BUDGET_MS, overBudget: over, results: results.map(({ detail, ...r }) => r) };
  if (!failed.length && !over) return { data };
  return { exitCode: 4, data, error: new CliError('contract.pre-push', `${failed.length} 项检查未通过${over ? '，总耗时超预算' : ''}`, { hint: '按上面 FAIL 项的输出修完再推送；规范见 docs/dev-pre-push-and-gpu-smoke.md' }) };
}

export const command = defineCommand({
  name: 'pre-push-check',
  summary: '推送前 3 秒硬包：架构守卫、CI 分流单测、暂存区合规扫描、暂存 .mjs 的 eslint 与轨道策略并行跑，任一条不过或超预算即失败（Fail-Closed）',
  usage: ['node tools/pre-push-check.mjs', 'npm run check:pre-push'],
  description: ['子进程到 3000ms 预算还没结束就被终止并判为失败；总耗时超过预算同样失败。',
    'CI 分流单测要求退出码 0 且 pass 大于 0、fail 与 skipped 都是 0；轨道策略校验 .orca/track-policy.json（Track 1 上限、红线正则没有被弱化）且 .orca/bot-tools.json 不存在。',
    '规范见 docs/dev-pre-push-and-gpu-smoke.md。'],
  exitCodes: { 0: '全部通过', 2: '用法错误', 4: '有检查未通过、子进程超预算被终止，或总耗时超预算' },
  run,
});

if (isMain(import.meta.url)) await runCli(command);
