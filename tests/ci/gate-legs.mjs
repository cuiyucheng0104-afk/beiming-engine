#!/usr/bin/env node
// 汇总门（unit (Node 22)、smoke-render、env-smoke、windows-paths）共用的「逐路核对」：
// 查本次运行的全部 job，按名字取每一路最新一次尝试，拒绝缺一路、失败、超时、被取消、跳过或未完成；同前缀多出来的一路只要没通过也拒（成功的多余一路不拦）。
// 环境变量：GATE_PREFIX（矩阵各路名字的前缀）、EXPECTED_LEGS（每行一路的完整检查名）、
//   JOBS_JSON_FILE（离线：读这份 jobs JSON，零轮询，测试用）；否则用 gh api 实时查 GITHUB_REPOSITORY / GITHUB_RUN_ID，
//   GITHUB_RUN_ATTEMPT 之后的尝试不采信。
// 实时模式的两种重试，彼此独立：
//   1) 状态同步：只有「没有硬失败、只剩 queued / in_progress 等未完成」才轮询复查（GATE_POLL_MAX_RETRIES 次，默认 5，间隔 GATE_POLL_INTERVAL_SEC，默认 5 秒），
//      消除 REST 接口最终一致的两三秒到十几秒延迟。
//   2) 接口故障：gh api 返回 5xx、限流 429 或网络错误才重试（GATE_API_MAX_RETRIES 次，默认 3，间隔 GATE_API_BACKOFF_SEC 起逐次翻倍，默认 5、10、20 秒），
//      依据 GitHub REST 文档对 5xx 与限流的建议（稍后重试、逐次加长间隔）与 2026-12 里 502 让汇总门整项变红的真实事故；
//      重试用完仍是接口故障：打 ::warning:: 并按调用方已核对过的 needs.<矩阵任务>.result（全是 success 才会走到这里）通过，不因接口故障变红；
//      4xx（权限、找不到）与认不出的错误不重试，直接失败。接口正常返回时查出的缺失、失败、未完成一律照旧拒绝。整个脚本有总时限 GATE_DEADLINE_SEC（默认 240 秒），低于汇总门 5 分钟的 timeout-minutes。
// 退出码：0 通过（含接口不可用而退回 needs 结果）；1 不通过（报错以 ::error:: 开头）。
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const PENDING = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);

/** 判定：返回 { hard: [...], pending: [...] }，两者都空才算通过 */
export function evaluate(raw, { prefix, expected, maxAttempt = Infinity }) {
  const allJobs = Array.isArray(raw) ? raw.flatMap(p => p.jobs || []) : (raw.jobs || []);
  const latest = new Map();
  allJobs.forEach((j, idx) => {
    const name = j?.name || '';
    if (!name) return;
    const attempt = Number(j.run_attempt) || 1;
    if (attempt > maxAttempt) return;
    const id = Number.isFinite(Number(j.id)) ? Number(j.id) : idx;
    const prev = latest.get(name);
    if (!prev || attempt > prev.attempt || (attempt === prev.attempt && id >= prev.id)) latest.set(name, { attempt, id, job: j });
  });
  const jobs = [...latest.values()].map(x => x.job);
  const hard = [], pending = [];
  const matchLeg = (name, leg) => name === leg || name.endsWith(` / ${leg}`);
  const classify = j => {
    if (j.status === 'completed' && j.conclusion === 'success') return;
    const msg = `${j.name} 未通过（status=${j.status}, conclusion=${j.conclusion}）`;
    const target = PENDING.has(j.status) && (j.conclusion === null || j.conclusion === undefined) ? pending : hard;
    if (!target.includes(msg)) target.push(msg);
  };
  for (const leg of expected) {
    const hits = jobs.filter(j => matchLeg(j.name || '', leg));
    if (!hits.length) hard.push(`缺少矩阵一路：${leg}`);
    else for (const j of hits) classify(j);
  }
  const prefRe = new RegExp(`(?:^| / )${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(`);
  for (const j of jobs) if (prefRe.test(j.name || '')) classify(j);
  return { hard, pending };
}

const NET_TRANSIENT = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|connection reset|connection refused|i\/o timeout|timed out|no such host|TLS handshake|network is unreachable|temporary failure|unexpected EOF|\bEOF\b/i;
/** 接口故障是否值得重试：5xx、429、网络错误 */
export function isTransient(stderr, spawnError) {
  if (spawnError) return spawnError.code === 'ETIMEDOUT';
  const http = /\bHTTP (\d{3})\b/i.exec(stderr);
  if (http) return /^(5\d\d|429)$/.test(http[1]); // 有明确的 HTTP 状态就只按状态判定（408 等 4xx 不重试）
  return NET_TRANSIENT.test(stderr);
}

const sleep = sec => (sec > 0 ? Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sec * 1000) : undefined);
const fail = msg => { console.error(`::error::${msg}`); process.exit(1); };

export function main(env = process.env) {
  const prefix = env.GATE_PREFIX;
  const expected = (env.EXPECTED_LEGS || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!prefix) fail('GATE_PREFIX 不能为空');
  if (!expected.length) fail('EXPECTED_LEGS 不能为空');
  const opts = { prefix, expected, maxAttempt: Number(env.GITHUB_RUN_ATTEMPT) || Infinity };
  const report = ({ hard, pending }, allowPending) => {
    if (hard.length) { for (const p of [...hard, ...pending]) console.error(`::error::${p}`); return 1; }
    if (pending.length) {
      if (allowPending) { for (const p of pending) console.error(`等待 API 状态同步：${p}`); return 75; }
      for (const p of pending) console.error(`::error::${p}`);
      return 1;
    }
    return 0;
  };
  if (env.JOBS_JSON_FILE) {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(env.JOBS_JSON_FILE, 'utf8')); } catch (e) { fail(`读取作业状态失败：${e.message}`); }
    process.exit(report(evaluate(raw, opts), false) === 0 ? 0 : 1);
  }
  const started = Date.now();
  const deadline = num(env.GATE_DEADLINE_SEC, 240) * 1000;
  const pollMax = num(env.GATE_POLL_MAX_RETRIES, 5), pollSec = num(env.GATE_POLL_INTERVAL_SEC, 5);
  const apiMax = num(env.GATE_API_MAX_RETRIES, 3), backoff = num(env.GATE_API_BACKOFF_SEC, 5);
  const url = `/repos/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}/jobs?filter=all&per_page=100`;
  const query = () => {
    for (let k = 0; ; k++) {
      const left = deadline - (Date.now() - started);
      const r = spawnSync('gh', ['api', '--paginate', '--slurp', url], { encoding: 'utf8', maxBuffer: 1 << 28, timeout: Math.max(1000, Math.min(45000, left)) });
      if (!r.error && r.status === 0) {
        try { return JSON.parse(r.stdout); } catch (e) { fail(`查询 GitHub Actions 运行作业状态失败：返回内容不是 JSON（${e.message}）`); }
      }
      const detail = (r.error ? r.error.message : (r.stderr || '').trim().split('\n').slice(-2).join(' ')) || `退出码 ${r.status}`;
      if (!isTransient(r.stderr || '', r.error)) fail(`查询 GitHub Actions 运行作业状态失败（不是接口故障，不重试）：${detail}`);
      const wait = backoff * 2 ** k;
      if (k >= apiMax || deadline - (Date.now() - started) < wait * 1000 + 5000) {
        // 走到这里时，调用方已确认 needs.<矩阵任务>.result 全是 success（运行时直接给的结果，不经 REST 接口）：接口持续不可用就退回它，不让汇总门因此变红
        console.error(`::warning::GitHub 接口不可用：查询运行作业状态连续 ${k + 1} 次遇到 5xx、限流或网络错误（最后一次：${detail}），无法列出各路明细，已按 needs 结果判定（矩阵各路均为 success）`);
        process.exit(0);
      }
      console.error(`GitHub 接口暂时出错（${detail}），${wait} 秒后进行第 ${k + 1}/${apiMax} 次重试...`);
      sleep(wait);
    }
  };
  for (let attempt = 0; ; attempt++) {
    const rc = report(evaluate(query(), opts), attempt < pollMax);
    if (rc === 0) process.exit(0);
    if (rc === 75) {
      console.error(`GitHub REST API 状态尚未完全同步，${pollSec} 秒后进行第 ${attempt + 1}/${pollMax} 次只读复查...`);
      sleep(pollSec);
      continue;
    }
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
