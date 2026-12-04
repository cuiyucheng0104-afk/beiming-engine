// 冻结后的契约记录、当日用量及逐日观测由调用方提供。预算单位为万 token。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { types } from 'node:util';
import { budgetTokens, budgetTotals, DAY_TYPE_PLANS, governanceFields as fields, hasDuplicateJsonKeys, redactGovernanceText, requireValue } from './report.mjs';
export { DAY_TYPE_PLANS, toBoardGovernanceInput } from './report.mjs';

const list = raw => fields(raw, null, true);
const count = value => Number.isSafeInteger(value) && value >= 0;
const amount = value => Number.isFinite(value) && value >= 0;
const fraction = value => amount(value) && value <= 1;
const nonblank = value => typeof value === 'string' && value.trim().length > 0;
function calendarDay(value) {
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), '日期格式无效');
  const instant = Date.parse(value);
  requireValue(Number.isFinite(instant) && new Date(instant).toISOString().startsWith(value), '日历日期无效');
  return instant / 86400000;
}

function publicText(value) {
  requireValue(nonblank(value), '文本必须为非空字符串');
  return redactGovernanceText(value);
}

export function analyzeContractBreakingChanges(entries, options = {}) {
  const { threshold = 2 } = fields(options, ['threshold']);
  requireValue(count(threshold), '变更上限必须为非负整数');
  const ids = new Set();
  const records = list(entries).map(raw => {
    const row = fields(raw, ['id', 'date', 'contract', 'kind', 'fromVersion', 'toVersion', 'summary']);
    const id = publicText(row.id);
    requireValue(!ids.has(id), '契约变更 id 重复');
    ids.add(id);
    calendarDay(row.date);
    requireValue(['optional', 'breaking'].includes(row.kind), '契约变更 kind 无效');
    const entry = { id, date: row.date, contract: publicText(row.contract), kind: row.kind };
    for (const key of ['fromVersion', 'toVersion', 'summary']) {
      if (Object.hasOwn(row, key)) entry[key] = publicText(row[key]);
    }
    return entry;
  });
  const breaking = records.filter(row => row.kind === 'breaking').length;
  return { count: breaking, threshold, limitExceeded: breaking > threshold, entries: records };
}

const alignmentTheme = /\b(?:align(?:s|ed|ing|ment)?|(?:parity|contract)[ -]sync|(?:fix|repair)[ -]drift)\b|对齐|修复漂移/i;
export function analyzeAlignmentCommits(commits, options = {}) {
  const { threshold = 0.15, matcher = alignmentTheme } = fields(options, ['threshold', 'matcher']);
  requireValue(fraction(threshold), '提交占比阈值必须在 0 到 1 之间');
  requireValue(!types.isProxy(matcher) && (typeof matcher === 'function' || types.isRegExp(matcher)), 'matcher 必须是主题匹配函数或正则');
  const matches = typeof matcher === 'function' ? matcher : RegExp.prototype.test.bind(new RegExp(matcher.source, matcher.flags.replace(/[gy]/g, '')));
  const rows = list(commits);
  let alignmentCount = 0;
  const seen = new Set();
  for (const raw of rows) {
    const { sha, subject } = fields(raw, ['sha', 'subject']);
    requireValue(nonblank(sha) && !seen.has(sha) && typeof subject === 'string', '提交标识重复或字段无效');
    seen.add(sha);
    if (matches(subject)) alignmentCount++;
  }
  const totalCount = rows.length;
  const ratio = totalCount ? alignmentCount / totalCount : 0;
  return { alignmentCount, totalCount, ratio, threshold, fanoutPaused: ratio > threshold };
}

export function readGitCommitsSince(options = {}) {
  const { cwd, since, until, maxCount, noMerges = false } = fields(options, ['cwd', 'since', 'until', 'maxCount', 'noMerges']);
  requireValue(cwd === undefined || nonblank(cwd), 'cwd 必须是目录路径');
  requireValue(typeof noMerges === 'boolean', 'noMerges 必须为布尔值');
  const args = ['log', '--no-notes', '--no-show-signature', '-z', '--format=%H%x00%s'];
  if (noMerges) args.push('--no-merges');
  if (since !== undefined) {
    requireValue(nonblank(since) && !since.trimStart().startsWith('-'), 'since 必须是日期');
    args.push(`--since-as-filter=${since}`);
  }
  if (until !== undefined) {
    requireValue(nonblank(until) && !until.trimStart().startsWith('-'), 'until 必须是日期');
    args.push(`--until=${until}`);
  }
  if (maxCount !== undefined) {
    requireValue(count(maxCount), 'maxCount 必须为非负整数');
    args.push(`--max-count=${maxCount}`);
  }
  let output;
  try {
    output = execFileSync('git', [...args, '--'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = typeof error?.status === 'number'
      ? `退出码 ${error.status}`
      : typeof error?.signal === 'string'
        ? `信号 ${error.signal}`
        : typeof error?.code === 'string'
          ? `错误码 ${error.code}`
          : '执行失败';
    throw Object.assign(new Error(`git 提交记录读取失败（${detail}）`), {
      code: 'nightly.governance-git-failed',
    });
  }
  const parts = output.split('\0');
  parts.pop();
  const rows = [];
  for (let i = 0; i < parts.length; i += 2) rows.push({ sha: parts[i], subject: parts[i + 1] });
  return rows;
}

export function summarizeDailyUsage(options) {
  const { dayType, actual, coreActual, autoMetered = false, cutoverSteps = [] } = fields(options, ['dayType', 'actual', 'coreActual', 'autoMetered', 'cutoverSteps']);
  requireValue(typeof dayType === 'string' && Object.hasOwn(DAY_TYPE_PLANS, dayType), '未知的日预算类型');
  requireValue(typeof autoMetered === 'boolean', 'autoMetered 必须为布尔值');
  const planned = DAY_TYPE_PLANS[dayType];
  const core = dayType === 'core-sprint';
  requireValue(core ? actual === undefined : coreActual === undefined, '实耗必须与日预算类型对应');
  const usage = core ? { coreTrack: coreActual } : actual === undefined ? {} : fields(actual, Object.keys(planned));
  const columns = {};
  let totalPlanned = 0, spentTokens = 0, complete = true;
  for (const [key, budget] of Object.entries(planned)) {
    const used = Object.hasOwn(usage, key) ? usage[key] : null;
    requireValue(used === null || (core && used === undefined) || amount(used), '实耗必须是非负数或 null');
    const tokens = used == null ? null : budgetTokens(used);
    columns[key] = { planned: budget, actual: used ?? null, delta: tokens === null ? null : (tokens - budget * 10_000) / 10_000 };
    totalPlanned += budget;
    if (tokens === null) complete = false;
    else spentTokens += tokens;
  }
  return { dayType, columns, totalPlanned, ...budgetTotals(totalPlanned, spentTokens, complete), autoMetered: autoMetered && complete,
    cutoverSteps: list(cutoverSteps).map(publicText) };
}

function parseJson(raw) {
  requireValue(!hasDuplicateJsonKeys(raw), 'JSON 中存在重复键');
  return JSON.parse(raw);
}

// 作业总量与池用量可能重叠，分别累计，不把两者相加作为实耗。
export function summarizeLedgerTokens(rows) {
  const lines = typeof rows === 'string' ? rows.split(/\r?\n/) : list(rows);
  if (typeof rows === 'string' && lines.at(-1) === '') lines.pop();
  let rowCount = 0, tokens = 0, poolTokens = 0;
  for (const [i, line] of lines.entries()) {
    try {
      const row = fields(typeof line === 'string' ? parseJson(line) : line);
      requireValue(['job-ledger/0.1', 'job-ledger/0.2'].includes(row.format), '账本版本无效');
      const used = Object.hasOwn(row, 'tokens') ? row.tokens : row.totalTokens;
      requireValue(count(used) && (row.totalTokens === undefined || row.totalTokens === used), '作业 token 无效');
      if (row.tokensByTier !== undefined) {
        const tiers = Object.values(fields(row.tokensByTier));
        requireValue(tiers.every(count) && tiers.reduce((sum, n) => sum + n, 0) === used, '作业 token 分档不符');
      }
      requireValue((row.format === 'job-ledger/0.2') === Object.hasOwn(row, 'poolUsage'), '账本版本与池用量不符');
      for (const raw of list(Object.hasOwn(row, 'poolUsage') ? row.poolUsage : [])) {
        const { unit, quantity, pool, accelClass, wallMs, cacheHit } = fields(raw, ['pool', 'accelClass', 'unit', 'quantity', 'wallMs', 'cacheHit']);
        requireValue((pool === undefined || ['graphics', 'infer', 'media'].includes(pool))
          && (accelClass === undefined || nonblank(accelClass)) && (wallMs === undefined || amount(wallMs))
          && (cacheHit === undefined || typeof cacheHit === 'boolean'), '池用量字段无效');
        requireValue(['token', 'gpu-sec', 'npu-sec', 'vpu-sec', 'encode-sec', 'image', 'audio-sec', 'video-sec'].includes(unit) && amount(quantity), '池用量无效');
        if (unit === 'token') poolTokens += quantity;
      }
      tokens += used;
      requireValue(count(tokens) && amount(poolTokens), '账本累计超出范围');
      rowCount++;
    } catch {
      throw new TypeError(`第 ${i + 1} 行作业账本无效`);
    }
  }
  return { rowCount, tokens, poolTokens };
}

export function analyzeCapabilityProgress(historyRows, options = {}) {
  const { windowDays = 7 } = fields(options, ['windowDays']);
  requireValue(count(windowDays) && windowDays > 0, '窗口必须为正整数天');
  const days = new Map();
  let previous = -Infinity;
  for (const raw of list(historyRows)) {
    const row = fields(raw);
    const day = calendarDay(row.asOf);
    requireValue(day >= previous, '历史日期必须升序');
    previous = day;
    let ids;
    const counts = ['passedCount', 'passed', 'passingQuestions'].filter(key => Object.hasOwn(row, key)).map(key => {
      if (key === 'passingQuestions' && Array.isArray(row[key])) {
        const questions = list(row[key]);
        ids = new Set(questions);
        requireValue(questions.every(nonblank) && ids.size === questions.length, '通过题号无效或重复');
        return ids.size;
      }
      requireValue(count(row[key]), '通过题数必须为非负整数');
      return row[key];
    });
    requireValue(counts.length ? counts.every(n => n === counts[0]) : Object.hasOwn(row, 'passRateByLevel'), '历史缺少通过题数');
    days.set(day, counts.length ? { passed: counts[0], ids } : null);
  }
  const window = [];
  for (let day = previous; window.length < windowDays && days.get(day) != null; day--) window.push(days.get(day));
  window.reverse();
  const observedDays = window.length;
  let deltaPassed = 0;
  const first = window[0];
  const newIds = new Set();
  let laterIdsObserved = false;
  for (let i = 1; i < observedDays; i++) {
    // 窗内的新增题数只累计上升量，后续回落不能抹掉曾经取得的进展。
    deltaPassed += Math.max(0, window[i].passed - window[i - 1].passed);
    if (window[i].ids) {
      laterIdsObserved = true;
      for (const id of window[i].ids) if (!first.ids?.has(id)) newIds.add(id);
    }
  }
  const unknownFirstIds = laterIdsObserved && !first.ids;
  // 窗首最多能解释当时通过数那么多种题号，其余题一定在窗内新增。
  if (unknownFirstIds) deltaPassed = Math.max(deltaPassed, newIds.size - first.passed);
  requireValue(count(deltaPassed), '新增通过题数超出范围');
  const inconclusive = unknownFirstIds && deltaPassed === 0;
  const newPassingCount = first?.ids ? newIds.size : 0;
  const stalledWeek = !inconclusive && observedDays === windowDays && deltaPassed === 0 && newPassingCount === 0;
  return { windowDays, observedDays, deltaPassed, ...(newPassingCount ? { newPassingCount } : {}), ...(inconclusive ? { status: 'inconclusive' } : {}),
    stalledWeek, stopNonCapabilityItems: stalledWeek };
}

export function computeBoardRejectionCorrelation(samples) {
  const rows = list(samples).map(raw => {
    const row = fields(raw, ['date', 'boardScore', 'rejectionRate']);
    calendarDay(row.date);
    requireValue(Number.isFinite(row.boardScore) && fraction(row.rejectionRate), '看板分数或打回率无效');
    return row;
  });
  const sampleCount = rows.length;
  const insufficient = { sampleCount, pearsonR: null, status: 'insufficient-data' };
  if (sampleCount < 3) return insufficient;
  const centered = key => {
    const max = rows.reduce((m, row) => Math.max(m, Math.abs(row[key])), 0);
    // 仅在极端量级用二的幂换单位，保护求和与次正规数；平移保留相邻浮点数的间距。
    const unit = max > Number.MAX_VALUE / (4 * sampleCount) ? 2 ** 512 : max < 2 ** -512 ? 2 ** -512 : 1;
    const origin = rows[0][key] / unit;
    const differences = rows.map(row => row[key] / unit - origin);
    const mean = differences.reduce((sum, n) => sum + n, 0) / sampleCount;
    const deviations = differences.map(n => n - mean);
    const scale = deviations.reduce((m, n) => Math.max(m, Math.abs(n)), 0) || 1;
    return deviations.map(n => n / scale);
  };
  const xs = centered('boardScore'), ys = centered('rejectionRate');
  const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0);
  const denominator = Math.sqrt(dot(xs, xs)) * Math.sqrt(dot(ys, ys));
  if (!denominator) return insufficient;
  const r = Math.max(-1, Math.min(1, dot(xs, ys) / denominator));
  return { sampleCount, pearsonR: Number(r.toFixed(6)) || 0, status: 'computed' };
}

export function buildGovernanceSnapshot(options = {}) {
  const { entries = [], commits = [], dailyUsage, historyRows = [], samples = [], breakingThreshold = 2,
    alignmentThreshold = 0.15, matcher, windowDays = 7 } = fields(options, [
    'entries', 'commits', 'dailyUsage', 'historyRows', 'samples', 'breakingThreshold', 'alignmentThreshold', 'matcher', 'windowDays',
  ]);
  return {
    format: 'nightly-governance/0.1',
    breakingChanges: analyzeContractBreakingChanges(entries, { threshold: breakingThreshold }),
    alignmentCommits: analyzeAlignmentCommits(commits, { threshold: alignmentThreshold, matcher }),
    usageBudget: dailyUsage === undefined ? null : summarizeDailyUsage(dailyUsage),
    capability: analyzeCapabilityProgress(historyRows, { windowDays }),
    boardRejectionCorrelation: computeBoardRejectionCorrelation(samples),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    requireValue(args[0] === '--json' && (args.length === 1 || (args.length === 3 && args[1] === '--input')), '用法：--json [--input 文件或 -]');
    const options = args.length === 3 ? parseJson(readFileSync(args[2] === '-' ? 0 : args[2], 'utf8'))
      : { commits: readGitCommitsSince({ since: new Date().toISOString().slice(0, 10) + 'T00:00:00Z' }) };
    console.log(JSON.stringify(buildGovernanceSnapshot(options), null, 2));
  } catch (error) {
    console.error(error instanceof TypeError ? redactGovernanceText(error.message) : '无法读取治理输入');
    process.exitCode = 2;
  }
}
