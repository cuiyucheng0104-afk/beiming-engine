#!/usr/bin/env node
// 北冥仓库 · 推送前 3 秒硬包（Fail-Closed）：五条检查并行跑，任一条不过、或总耗时超预算，都非 0 退出。
//   node tools/pre-push-check.mjs
// 纯 Node、零第三方依赖；不 import beiming/（守 no-reverse-import），架构守卫按子进程跑。
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const POLICY = '.orca/track-policy.json';
const FORBIDDEN = '.orca/bot-tools.json';
const PRE_PUSH_CMD = 'npm run check:pre-push';
const BUDGET_MS = 3000;
const KINDS = ['command-exit', 'test-count', 'diff-stat', 'log-excerpt'];

// 校验统一派单器的轨道策略：任何缺失、类型不对、正则不合法、预算超限都算错误（Fail-Closed，不做「大概是」的兜底）。
export function validateTrackPolicy(root = REPO) {
  const errors = [];
  const bad = m => errors.push(m);
  const obj = (v, n) => { if (!v || typeof v !== 'object' || Array.isArray(v)) bad(`${n} 须为对象`); return v && typeof v === 'object' ? v : {}; };
  const posInt = (v, n, max = Infinity) => { if (!Number.isInteger(v) || v < 1 || v > max) bad(`${n} 须为 1–${max} 的整数`); };
  const strList = (v, n) => { if (!Array.isArray(v) || !v.length || v.some(x => typeof x !== 'string' || !x)) bad(`${n} 须为非空字符串数组`); };
  const regex = (v, n) => { if (typeof v !== 'string' || !v) bad(`${n} 须为非空字符串`); else try { new RegExp(v); } catch { bad(`${n} 不是合法正则`); } };
  if (fs.existsSync(path.join(root, FORBIDDEN))) bad(`${FORBIDDEN} 不允许存在：统一派单器只读 ${POLICY}`);
  const file = path.join(root, POLICY);
  if (!fs.existsSync(file)) { bad(`缺少 ${POLICY}`); return { ok: false, errors }; }
  let p;
  try { p = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { bad(`${POLICY} 不是合法 JSON：${e.message}`); return { ok: false, errors }; }
  const t1 = obj(p.track1, 'track1');
  for (const k of ['max_files', 'max_loc', 'max_imports']) posInt(t1[k], `track1.${k}`);
  strList(p.track3_whitelist, 'track3_whitelist');
  regex(p.redline_regex, 'redline_regex');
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
const counts = out => [...out.matchAll(/^(?:ℹ |# )(pass|fail|skipped) (\d+)$/gm)].map(m => `${m[1]} ${m[2]}`).join(' / ');

function run(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({ code, out }));
  });
}

async function main() {
  const t0 = Date.now();
  const staged = (spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], { cwd: REPO, encoding: 'utf8' }).stdout ?? '').split('\n').filter(f => f.endsWith('.mjs'));
  const eslint = path.join(REPO, 'node_modules/eslint/bin/eslint.js');
  const useEslint = staged.length > 0 && fs.existsSync(eslint);
  const jobs = [
    { label: '架构守卫', p: run(['beiming/kernel/guard.mjs']), sum: tail },
    { label: 'CI 分流单测', p: run(['--test', 'tests/ci/ci-plan.test.mjs', 'tests/ci/shards.test.mjs']), sum: counts },
    { label: '合规扫描（暂存区）', p: run(['tools/compliance/scan.mjs', '--staged']), sum: tail },
    { label: 'ESLint（暂存 .mjs）', p: useEslint ? run([eslint, ...staged]) : Promise.resolve({ code: 0, out: staged.length ? '找不到 eslint，跳过' : '无暂存 .mjs，跳过' }), sum: out => (useEslint ? `${staged.length} 个暂存 .mjs 文件` : tail(out)) },
  ];
  const policy = validateTrackPolicy();
  const results = await Promise.all(jobs.map(async j => ({ label: j.label, sum: j.sum, ...(await j.p) })));
  results.push({ label: '轨道策略', code: policy.ok ? 0 : 1, out: policy.ok ? `${POLICY} 合法，${FORBIDDEN} 不存在` : policy.errors.join('；'), sum: tail });
  let failed = 0;
  results.forEach((r, i) => {
    const ok = r.code === 0;
    if (!ok) failed++;
    process.stdout.write(`[${i + 1}/${results.length}] ${ok ? 'pass' : 'FAIL'}  ${r.label} · ${r.sum(r.out) || `退出码 ${r.code}`}\n`);
    if (!ok) process.stdout.write(`${r.out.trim().split('\n').slice(-15).join('\n')}\n`);
  });
  const ms = Date.now() - t0;
  const over = ms > BUDGET_MS;
  process.stdout.write(`推送前硬包：${results.length - failed}/${results.length} 通过，总耗时 ${ms}ms（预算 ${BUDGET_MS}ms）${over ? ' · 超预算' : ''}\n`);
  if (failed || over) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
