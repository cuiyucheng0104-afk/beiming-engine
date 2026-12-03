// 成规模盲选套件工具：组套件、前置判定线文件登记与哈希防篡改校验、纯 JS 精确二项检验与三档统计判定。
// 口径约定：不读墙钟、不调 Math.random、零第三方依赖（默认随机种子经 node:crypto 生成并只写入答案键）；
// 公开套件清单与渲染页严格不含参考/候选来源标识；判定参数与登记时间只以哈希校验过的判定线文件为准，
// 判定线文件缺失、被改动或选票缺少绑定承诺哈希时，一律明确报错拒绝执行。
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { isPlainObject, withFileLock } from '../jobs/ledger.mjs';
import { escapeHtml } from './publish.mjs';
import { scanQuestionLeaks } from './validate-question.mjs';
import {
  checkControlledDir,
  checkSafeMediaUrl,
  checkZeroBlindLeak,
  ensureRegularTarget,
  freezeDeep,
  hasDuplicateJsonKeys,
  normalizeLeakText,
  normalizeVotes,
  parseIsoTimestamp,
  seededBool,
  sha256Hex,
} from './wall.mjs';

export const BLIND_SUITE_PUBLIC_FORMAT = 'bench-blind-suite-public/0.1';
export const BLIND_SUITE_KEY_FORMAT = 'bench-blind-suite-key/0.1';
export const BLIND_DECISION_LINE_FORMAT = 'bench-blind-decision-line/0.1';
export const BLIND_SUITE_BALLOT_FORMAT = 'bench-blind-suite-ballot/0.1';
export const BLIND_SUITE_REPORT_FORMAT = 'bench-blind-suite-report/0.1';
export const BLIND_TIE_POLICIES = Object.freeze(['exclude', 'split-conservative']);

export const MIN_BLIND_STILL_PAIRS = 30;
export const MIN_BLIND_CLIP_PAIRS = 3;
export const REQUIRED_CLIP_DURATION_SEC = 10;
export const DEFAULT_ALTERNATIVE_RATE = 0.75;
export const MIN_BLIND_SEED_BITS = 128;

const MIN_BLIND_SEED_BYTES = MIN_BLIND_SEED_BITS / 8;
const MIN_BLIND_SEED_HEX_CHARS = MIN_BLIND_SEED_BITS / 4;
const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
const HEX_ONLY_RE = /^[0-9a-fA-F]+$/;
const CONTROLLED_ROUTE_PREFIX = /^\/(?:api|artifacts|media|blind|wall|films|refs)\//;

const DECISION_LINE_PARAM_KEYS = new Set([
  'decisionLine',
  'alpha',
  'testMethod',
  'method',
  'sampleSize',
  'type1Error',
  'type2Error',
  'alternativeRate',
  'nullRate',
  'tiePolicy',
  'committedAt',
  'note',
]);

const FORBIDDEN_SUITE_WORDS = [
  'beiming',
  '北冥',
  'cycles',
  'blender',
  'reference',
  'candidate',
  'candidatea',
  'candidateb',
  'answerkey',
  'leftsource',
  'rightsource',
  'leftrole',
  'rightrole',
  'referencerole',
  'targetsource',
  'reviewerchoice',
  'originalid',
  'raea',
  'threert',
  'gpt',
];

const TIE_POLICY_LABEL = {
  exclude: '从样本中剔除',
  'split-conservative': '各计半票按保守方向取整',
};

const SUITE_STYLE = `
:root{color-scheme:light dark;--line:#8885;--soft:#8882;--accent:#2563eb;--bad:#dc2626;--ok:#16a34a}
*{box-sizing:border-box}
body{font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0 auto;padding:24px;max-width:1360px}
header{border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:20px}
h1{margin:0 0 4px;font-size:24px}h2{margin:28px 0 12px;font-size:18px;border-bottom:1px solid var(--line);padding-bottom:4px}h3{margin:0 0 8px;font-size:16px}
.note{opacity:.78;font-size:13px;margin:4px 0}
.pair-card{border:1px solid var(--line);border-radius:10px;padding:16px;margin-bottom:18px}
.side-by-side{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:16px;margin:12px 0}
.pane{border:1px solid var(--line);border-radius:8px;padding:10px}
video,img{width:100%;max-height:360px;object-fit:contain;background:#000;border-radius:6px;display:block}
.badge{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:1px 9px;font-size:12px;margin-right:6px}
.actions{margin-top:12px;padding-top:10px;border-top:1px dashed var(--line);display:flex;flex-wrap:wrap;gap:12px;align-items:center}
input[type=text]{padding:5px 8px;border:1px solid var(--line);border-radius:6px;background:transparent;color:inherit}
pre.export-box{padding:10px;border:1px solid var(--line);border-radius:6px;overflow-x:auto;font-size:12px;min-height:40px;white-space:pre-wrap}
`;

/* ---------------- 基础校验与文件工具 ---------------- */

function bad(message, Type = TypeError, extra = {}) {
  const err = new Type(message);
  for (const [k, v] of Object.entries({ code: 'usage.bad-argument', exitCode: 2, ...extra })) {
    Object.defineProperty(err, k, { __proto__: null, value: v, enumerable: true, writable: true, configurable: true });
  }
  throw err;
}

const plainObj = (v, at) => (isPlainObject(v) ? v : bad(`${at} 必须是普通对象`));

const nonEmptyText = (v, at) => {
  if (typeof v !== 'string' || !v.isWellFormed() || v.trim().length === 0 || v.includes('\0')) {
    bad(`${at} 必须是非空字符串`);
  }
  return v;
};

const optText = (v, at) => (v === undefined || v === null ? null : nonEmptyText(v, at));

const safeInt = (v, at, min = 0) => {
  if (!Number.isSafeInteger(v) || v < min) bad(`${at} 必须是不小于 ${min} 的安全整数`, RangeError);
  return v;
};

const oneOf = (v, choices, at) => (choices.includes(v) ? v : bad(`${at} 只能是 ${choices.join(' / ')}`, RangeError));

const unitProb = (v, at, { openZero = true, openOne = true } = {}) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${at} 必须是有限数`, RangeError);
  if (openZero ? v <= 0 : v < 0) bad(`${at} 必须${openZero ? '大于' : '不小于'} 0`, RangeError);
  if (openOne ? v >= 1 : v > 1) bad(`${at} 必须${openOne ? '小于' : '不大于'} 1`, RangeError);
  return v;
};

function normalizeSuiteSeed(seed, at = 'seed') {
  if (typeof seed !== 'string' || !seed.isWellFormed() || seed.includes('\0')) {
    bad(`${at} 必须是至少 ${MIN_BLIND_SEED_BITS} 位的非空字符串（不接受数字或空值）`);
  }
  const trimmed = seed.trim();
  if (trimmed.length === 0) {
    bad(`${at} 必须是非空字符串`);
  }
  if (HEX_ONLY_RE.test(trimmed)) {
    if (trimmed.length < MIN_BLIND_SEED_HEX_CHARS) {
      bad(`${at} 长度不足 ${MIN_BLIND_SEED_BITS} 位（十六进制种子至少需要 ${MIN_BLIND_SEED_HEX_CHARS} 个字符）`, RangeError);
    }
  } else if (Buffer.byteLength(trimmed, 'utf8') < MIN_BLIND_SEED_BYTES) {
    bad(`${at} 长度不足 ${MIN_BLIND_SEED_BITS} 位（至少需要 ${MIN_BLIND_SEED_BYTES} 字节）`, RangeError);
  }
  return seed;
}

function atomicWriteJson(filePath, data) {
  ensureRegularTarget(filePath, '判定线');
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpFile = path.join(dir, `.tmp-${path.basename(filePath)}-${process.pid}`);
  fs.writeFileSync(tmpFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, filePath);
}

/* ---------------- 纯 JS 精确二项检验与效能计算（防组合数溢出） ---------------- */

const LOG_FACT_CACHE_LIMIT = 4096;
const LOG_FACT_CACHE = new Float64Array(LOG_FACT_CACHE_LIMIT + 1);
for (let i = 2; i <= LOG_FACT_CACHE_LIMIT; i += 1) {
  LOG_FACT_CACHE[i] = LOG_FACT_CACHE[i - 1] + Math.log(i);
}

const LANCZOS_COEFFS = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

function logGamma(z) {
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const shifted = z - 1;
  let x = LANCZOS_COEFFS[0];
  for (let i = 1; i < LANCZOS_COEFFS.length; i += 1) {
    x += LANCZOS_COEFFS[i] / (shifted + i);
  }
  const t = shifted + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

function logFactorial(n) {
  if (n <= 1) return 0;
  if (n <= LOG_FACT_CACHE_LIMIT) return LOG_FACT_CACHE[n];
  return logGamma(n + 1);
}

function logBinomPmf(k, n, p) {
  if (k < 0 || k > n) return -Infinity;
  if (p === 0) return k === 0 ? 0 : -Infinity;
  if (p === 1) return k === n ? 0 : -Infinity;
  return logFactorial(n) - logFactorial(k) - logFactorial(n - k) + k * Math.log(p) + (n - k) * Math.log(1 - p);
}

function logSumExp(logValues) {
  let maxLog = -Infinity;
  for (let i = 0; i < logValues.length; i += 1) {
    if (logValues[i] > maxLog) maxLog = logValues[i];
  }
  if (!Number.isFinite(maxLog)) return -Infinity;
  let sum = 0;
  for (let i = 0; i < logValues.length; i += 1) {
    const v = logValues[i];
    if (Number.isFinite(v)) sum += Math.exp(v - maxLog);
  }
  return maxLog + Math.log(sum);
}

function binomTailUpper(kMin, n, p) {
  if (kMin <= 0) return 1;
  if (kMin > n) return 0;
  const logs = [];
  for (let k = kMin; k <= n; k += 1) {
    logs.push(logBinomPmf(k, n, p));
  }
  const sum = Math.exp(logSumExp(logs));
  return Math.max(0, Math.min(1, sum));
}

function binomTailLower(kMax, n, p) {
  if (kMax < 0) return 0;
  if (kMax >= n) return 1;
  const logs = [];
  for (let k = 0; k <= kMax; k += 1) {
    logs.push(logBinomPmf(k, n, p));
  }
  const sum = Math.exp(logSumExp(logs));
  return Math.max(0, Math.min(1, sum));
}

/**
 * 纯 JS 精确二项检验（基于对数阶乘与 log-sum-exp，大样本不溢出）。
 */
export function exactBinomialTest({ successes, trials, p0 = 0.5, alternative = 'two-sided' }) {
  safeInt(trials, 'trials', 0);
  safeInt(successes, 'successes', 0);
  if (successes > trials) bad(`successes (${successes}) 不得大于 trials (${trials})`, RangeError);
  unitProb(p0, 'p0');
  oneOf(alternative, ['two-sided', 'greater', 'less'], 'alternative');

  if (trials === 0) {
    return freezeDeep({
      method: 'exact-binomial',
      alternative,
      successes: 0,
      trials: 0,
      p0,
      observedRate: null,
      pValue: 1,
    });
  }

  let pValue;
  if (alternative === 'greater') {
    pValue = binomTailUpper(successes, trials, p0);
  } else if (alternative === 'less') {
    pValue = binomTailLower(successes, trials, p0);
  } else if (p0 === 0.5) {
    if (Math.abs(successes * 2 - trials) <= 1) {
      pValue = 1;
    } else {
      const hi = Math.max(successes, trials - successes);
      pValue = Math.min(1, 2 * binomTailUpper(hi, trials, 0.5));
    }
  } else {
    const logObs = logBinomPmf(successes, trials, p0);
    const tailLogs = [];
    for (let k = 0; k <= trials; k += 1) {
      const lp = logBinomPmf(k, trials, p0);
      if (lp <= logObs + 1e-12) tailLogs.push(lp);
    }
    pValue = Math.min(1, Math.exp(logSumExp(tailLogs)));
  }

  return freezeDeep({
    method: 'exact-binomial',
    alternative,
    successes,
    trials,
    p0,
    observedRate: successes / trials,
    pValue,
  });
}

// 按精确双侧二项检验的实际拒绝域（PMF 从两侧向众数递增归并）求下侧和上侧临界边界。
function exactTwoSidedRejectionBounds(sampleSize, alpha, p0) {
  const logPmf = new Float64Array(sampleSize + 1);
  for (let k = 0; k <= sampleSize; k += 1) {
    logPmf[k] = logBinomPmf(k, sampleSize, p0);
  }
  let lo = 0;
  let hi = sampleSize;
  let lowerCritical = -1;
  let upperCritical = sampleSize + 1;
  let accMax = -Infinity;
  let accSum = 0;

  while (lo <= hi) {
    const minLog = Math.min(logPmf[lo], logPmf[hi]);
    const threshold = minLog + 1e-12;
    let nextLo = lo;
    let nextHi = hi;
    const batchLogs = [];
    while (nextLo <= nextHi && logPmf[nextLo] <= threshold) {
      batchLogs.push(logPmf[nextLo]);
      nextLo += 1;
    }
    while (nextHi >= nextLo && logPmf[nextHi] <= threshold) {
      batchLogs.push(logPmf[nextHi]);
      nextHi -= 1;
    }
    let newMax = accMax;
    for (let i = 0; i < batchLogs.length; i += 1) {
      if (batchLogs[i] > newMax) newMax = batchLogs[i];
    }
    let newSum = Number.isFinite(accMax) ? accSum * Math.exp(accMax - newMax) : 0;
    for (let i = 0; i < batchLogs.length; i += 1) {
      newSum += Math.exp(batchLogs[i] - newMax);
    }
    const newProb = nextLo > nextHi ? 1 : Math.min(1, Math.exp(newMax + Math.log(newSum)));
    if (newProb <= alpha) {
      accMax = newMax;
      accSum = newSum;
      if (nextLo > lo) lowerCritical = nextLo - 1;
      if (nextHi < hi) upperCritical = nextHi + 1;
      lo = nextLo;
      hi = nextHi;
    } else {
      break;
    }
  }
  return { lowerCritical, upperCritical };
}

/**
 * 计算给定样本量下的双侧精确二项检验实际拒绝域临界值、实际第一类错误概率、实际第二类错误概率与检验效能。
 */
export function computeBinomialPower({ sampleSize, alpha, p0 = 0.5, alternativeRate = DEFAULT_ALTERNATIVE_RATE }) {
  safeInt(sampleSize, 'sampleSize', 1);
  unitProb(alpha, 'alpha');
  unitProb(p0, 'p0');
  unitProb(alternativeRate, 'alternativeRate');
  if (alternativeRate <= p0) bad(`alternativeRate (${alternativeRate}) 必须大于 p0 (${p0})`, RangeError);

  const { lowerCritical, upperCritical } = exactTwoSidedRejectionBounds(sampleSize, alpha, p0);
  if (lowerCritical < 0 && upperCritical > sampleSize) {
    return freezeDeep({
      sampleSize,
      alpha,
      p0,
      alternativeRate,
      criticalSuccesses: null,
      actualType1Error: 0,
      actualType2Error: 1,
      power: 0,
    });
  }
  const actualType1Error = Math.max(
    0,
    Math.min(1, binomTailLower(lowerCritical, sampleSize, p0) + binomTailUpper(upperCritical, sampleSize, p0)),
  );
  const power = Math.max(
    0,
    Math.min(
      1,
      binomTailLower(lowerCritical, sampleSize, alternativeRate) + binomTailUpper(upperCritical, sampleSize, alternativeRate),
    ),
  );
  const actualType2Error = Math.max(0, Math.min(1, 1 - power));
  const criticalSuccesses = upperCritical <= sampleSize ? upperCritical : null;
  return freezeDeep({
    sampleSize,
    alpha,
    p0,
    alternativeRate,
    criticalSuccesses,
    actualType1Error,
    actualType2Error,
    power,
  });
}

// 标准正态分位数近似（Beasley-Springer-Moro），仅用于估算下界以加速大样本搜索，最终严格以精确二项检验为准。
function normInv(p) {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  const phigh = 1 - plow;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > phigh) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5])
      / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q)
    / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/**
 * 在精确二项检验下计算满足 alpha 与 type2Error 约束的最小样本量。
 */
export function computeRequiredSampleSize({ alpha, type2Error, p0 = 0.5, alternativeRate = DEFAULT_ALTERNATIVE_RATE }) {
  unitProb(alpha, 'alpha');
  unitProb(type2Error, 'type2Error');
  unitProb(p0, 'p0');
  unitProb(alternativeRate, 'alternativeRate');
  if (alternativeRate <= p0) bad(`alternativeRate (${alternativeRate}) 必须大于 p0 (${p0})`, RangeError);

  const zAlpha = normInv(1 - alpha / 2);
  const zBeta = normInv(1 - type2Error);
  const approx = Math.ceil(((zAlpha * Math.sqrt(p0 * (1 - p0)) + zBeta * Math.sqrt(alternativeRate * (1 - alternativeRate))) / (alternativeRate - p0)) ** 2);
  let start = approx > 120 ? Math.max(1, Math.floor(approx * 0.75) - 10) : 1;
  if (start > 1) {
    // 若预估起点已经满足，则回退到确认起点之前的失败点，防止跳过精确最小值。
    while (start > 1 && computeBinomialPower({ sampleSize: start, alpha, p0, alternativeRate }).actualType2Error <= type2Error) {
      start = Math.max(1, start - 10);
    }
  }
  for (let n = start; n <= 20000; n += 1) {
    const res = computeBinomialPower({ sampleSize: n, alpha, p0, alternativeRate });
    if (res.actualType2Error <= type2Error) {
      return n;
    }
  }
  bad('所需样本量超过上限（20000），请放宽显著性或第二类错误概率要求', RangeError);
}

/* ---------------- 判定线登记与完整性校验 ---------------- */

function normalizeDecisionLineSpec(rawInput, at = 'decisionLine') {
  const dl = plainObj(rawInput, at);
  if (dl.format !== undefined && dl.format !== BLIND_DECISION_LINE_FORMAT) {
    bad(`${at}.format 必须是 ${BLIND_DECISION_LINE_FORMAT}`);
  }
  const alpha = unitProb(dl.alpha, `${at}.alpha`);
  const testMethod = nonEmptyText(dl.testMethod ?? dl.method, `${at}.testMethod`);
  if (testMethod !== 'exact-binomial') {
    bad(`${at}.testMethod 必须是 'exact-binomial'（精确二项检验）`, RangeError);
  }
  const minSample = MIN_BLIND_STILL_PAIRS + MIN_BLIND_CLIP_PAIRS;
  const sampleSize = safeInt(dl.sampleSize, `${at}.sampleSize`, minSample);
  const type1Error = unitProb(dl.type1Error, `${at}.type1Error`);
  if (type1Error > alpha + 1e-12) {
    bad(`${at}.type1Error (${type1Error}) 不得超过显著性水平 alpha (${alpha})`, RangeError);
  }
  const type2Error = unitProb(dl.type2Error, `${at}.type2Error`);
  const alternativeRate = dl.alternativeRate === undefined
    ? DEFAULT_ALTERNATIVE_RATE
    : unitProb(dl.alternativeRate, `${at}.alternativeRate`);
  if (alternativeRate <= 0.5) {
    bad(`${at}.alternativeRate (${alternativeRate}) 必须大于 0.5`, RangeError);
  }
  if (dl.nullRate !== undefined && dl.nullRate !== 0.5) {
    bad(`${at}.nullRate 必须为 0.5`, RangeError);
  }
  if (dl.tiePolicy === undefined || dl.tiePolicy === null) {
    bad(`${at}.tiePolicy 必填，只能是 ${BLIND_TIE_POLICIES.join(' / ')}`, RangeError);
  }
  const tiePolicy = oneOf(dl.tiePolicy, BLIND_TIE_POLICIES, `${at}.tiePolicy`);
  const committedTs = parseIsoTimestamp(dl.committedAt, `${at}.committedAt`);
  const note = optText(dl.note, `${at}.note`);
  if (note !== null) {
    checkZeroBlindLeak(note, new Set(FORBIDDEN_SUITE_WORDS), `${at}.note`);
  }

  return {
    format: BLIND_DECISION_LINE_FORMAT,
    alpha,
    testMethod: 'exact-binomial',
    sampleSize,
    type1Error,
    type2Error,
    alternativeRate,
    nullRate: 0.5,
    tiePolicy,
    committedAt: committedTs.raw,
    ...(note !== null ? { note } : {}),
  };
}

function assertAllowedOptions(opts, allowedKeys, fnName) {
  for (const key of Object.keys(opts)) {
    if (DECISION_LINE_PARAM_KEYS.has(key)) {
      bad(`判定参数只从哈希校验过的判定线文件读取，不接受另外传入的 ${key}`);
    }
    if (!allowedKeys.has(key)) {
      bad(`${fnName} 包含未授权参数: ${key}`);
    }
  }
}

function pickDecisionLineFields(dl) {
  return {
    format: dl.format,
    alpha: dl.alpha,
    testMethod: dl.testMethod,
    sampleSize: dl.sampleSize,
    type1Error: dl.type1Error,
    type2Error: dl.type2Error,
    alternativeRate: dl.alternativeRate,
    nullRate: dl.nullRate,
    tiePolicy: dl.tiePolicy,
    committedAt: dl.committedAt,
    note: dl.note,
  };
}

function summarizeDecisionLinePower(spec) {
  const power = computeBinomialPower({
    sampleSize: spec.sampleSize,
    alpha: spec.alpha,
    p0: spec.nullRate,
    alternativeRate: spec.alternativeRate,
  });
  const requiredSampleSize = computeRequiredSampleSize({
    alpha: spec.alpha,
    type2Error: spec.type2Error,
    p0: spec.nullRate,
    alternativeRate: spec.alternativeRate,
  });
  return { power, requiredSampleSize };
}

function assertDecisionLineMatchesVerified(candidateSpec, verifiedSpec, where) {
  const fields = ['alpha', 'testMethod', 'sampleSize', 'type1Error', 'type2Error', 'alternativeRate', 'nullRate', 'tiePolicy', 'committedAt'];
  for (const field of fields) {
    if (candidateSpec[field] !== verifiedSpec[field]) {
      bad(`${where}.${field} 与哈希校验过的判定线文件不一致，拒绝继续`, Error, {
        code: 'blind.decision-line-tampered',
        exitCode: 4,
      });
    }
  }
  if ((candidateSpec.note ?? null) !== (verifiedSpec.note ?? null)) {
    bad(`${where}.note 与哈希校验过的判定线文件不一致，拒绝继续`, Error, {
      code: 'blind.decision-line-tampered',
      exitCode: 4,
    });
  }
}

function readAndHashDecisionLineFile(filePath, what = '判定线文件', expectedSha256 = null) {
  if (typeof filePath !== 'string' || !filePath.isWellFormed() || filePath.trim().length === 0 || filePath.includes('\0')) {
    bad(`${what}路径缺失，拒绝执行揭盲与判定`, TypeError, { code: 'blind.decision-line-missing', exitCode: 4 });
  }
  const resolved = path.resolve(filePath);
  const st = fs.lstatSync(resolved, { throwIfNoEntry: false });
  if (!st) {
    bad(`判定线文件缺失（${path.basename(resolved)}），拒绝执行揭盲与判定`, Error, {
      code: 'blind.decision-line-missing',
      exitCode: 4,
    });
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    bad('判定线文件必须是普通文件（不接受软链接或目录）', TypeError, {
      code: 'blind.decision-line-invalid',
      exitCode: 4,
    });
  }
  const rawBytes = fs.readFileSync(resolved);
  const sha256 = `sha256:${sha256Hex(rawBytes)}`;
  if (expectedSha256 !== null && sha256 !== expectedSha256) {
    bad('判定线文件在登记后已被修改（SHA-256 哈希不匹配），拒绝执行揭盲与判定', Error, {
      code: 'blind.decision-line-tampered',
      exitCode: 4,
    });
  }
  const rawText = rawBytes.toString('utf8');
  if (rawText.startsWith('\uFEFF')) {
    bad('判定线文件不得包含 UTF-8 BOM', TypeError, { code: 'blind.decision-line-invalid', exitCode: 4 });
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    bad('判定线文件不是合法的 JSON', TypeError, { code: 'blind.decision-line-invalid', exitCode: 4 });
  }
  if (hasDuplicateJsonKeys(rawText)) {
    bad('判定线文件含有重复键', TypeError, { code: 'blind.decision-line-invalid', exitCode: 4 });
  }
  const spec = normalizeDecisionLineSpec(parsed, 'decisionLineFile');
  return { sha256, spec, resolved };
}

/**
 * 看片前登记判定线文件：
 * - 若传入 `decisionLineSpec`，先校验（含必填的 `tiePolicy` 与写入文件的 `committedAt`）并原子写入 `filePath`；
 * - 若省略 `decisionLineSpec`，读取并校验磁盘上已写好的 `filePath`；
 * - 计算并记录文件原字节的 SHA-256，以及精确二项检验的理论误差与所需最小样本量。
 */
export function registerDecisionLine(filePath, decisionLineSpec) {
  nonEmptyText(filePath, 'filePath');
  if (decisionLineSpec !== undefined) {
    const normalized = normalizeDecisionLineSpec(decisionLineSpec, 'decisionLine');
    atomicWriteJson(path.resolve(filePath), normalized);
  }
  const { sha256, spec } = readAndHashDecisionLineFile(filePath, '判定线文件');
  const { power, requiredSampleSize } = summarizeDecisionLinePower(spec);

  return freezeDeep({
    format: BLIND_DECISION_LINE_FORMAT,
    sha256,
    decisionLine: {
      ...spec,
      sha256,
      requiredSampleSize,
      criticalSuccesses: power.criticalSuccesses,
      actualType1Error: power.actualType1Error,
      actualType2Error: power.actualType2Error,
    },
  });
}

/**
 * 核对判定线文件存在且 SHA-256 未被改动，返回经校验的文件内判定参数。
 */
export function verifyDecisionLineFile(filePath, expectedSha256) {
  if (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256)) {
    bad('expectedSha256 必须是规范 sha256:<64位十六进制> 摘要');
  }
  const { sha256, spec } = readAndHashDecisionLineFile(filePath, '判定线文件', expectedSha256);
  return freezeDeep({ sha256, decisionLine: spec });
}

/* ---------------- 1. 组套件（createBlindSuite） ---------------- */

function parseMediaParty(rawParty, defaultRole, at) {
  if (typeof rawParty === 'string') {
    const mediaUrl = checkSafeMediaUrl(rawParty, at);
    return { mediaUrl, source: defaultRole, label: null, durationSec: undefined };
  }
  const o = plainObj(rawParty, at);
  const mediaUrl = checkSafeMediaUrl(o.mediaUrl ?? o.url, `${at}.mediaUrl`);
  const source = optText(o.source, `${at}.source`) ?? defaultRole;
  const label = optText(o.label, `${at}.label`);
  const durationSec = o.durationSec;
  return { mediaUrl, source, label, durationSec };
}

function computeSuiteLayoutDigest(suite) {
  const dl = suite.decisionLine;
  const canonical = {
    suiteId: suite.suiteId,
    counts: suite.counts,
    decisionLine: {
      sha256: dl.sha256,
      alpha: dl.alpha,
      testMethod: dl.testMethod,
      sampleSize: dl.sampleSize,
      type1Error: dl.type1Error,
      type2Error: dl.type2Error,
      alternativeRate: dl.alternativeRate,
      tiePolicy: dl.tiePolicy,
      committedAt: dl.committedAt,
      ...(dl.note !== undefined ? { note: dl.note } : {}),
    },
    pairs: suite.pairs.map((p) => ({
      pairId: p.pairId,
      kind: p.kind,
      ...(p.durationSec !== undefined ? { durationSec: p.durationSec } : {}),
      left: p.left.mediaUrl,
      right: p.right.mediaUrl,
    })),
  };
  return `sha256:${sha256Hex(JSON.stringify(canonical))}`;
}

function computeSuiteDecisionCommitment({ seed, suiteId, createdAt, layoutDigest, decisionLine, pairs }) {
  const canonical = {
    seed,
    suiteId,
    createdAt,
    layoutDigest,
    decisionLineSha256: decisionLine.sha256,
    alpha: decisionLine.alpha,
    testMethod: decisionLine.testMethod,
    sampleSize: decisionLine.sampleSize,
    type1Error: decisionLine.type1Error,
    type2Error: decisionLine.type2Error,
    alternativeRate: decisionLine.alternativeRate,
    tiePolicy: decisionLine.tiePolicy,
    committedAt: decisionLine.committedAt,
    pairs: pairs.map((p) => ({
      pairId: p.pairId,
      kind: p.kind,
      leftRole: p.leftRole,
      rightRole: p.rightRole,
      leftSource: p.leftSource,
      rightSource: p.rightSource,
    })),
  };
  return `sha256:${sha256Hex(JSON.stringify(canonical))}`;
}

/**
 * 组装成规模盲选套件：
 * - 强制要求至少 30 组静帧（still）与至少 3 段 10 秒片段（clip）；
 * - 默认由 node:crypto 生成至少 128 位随机种子，仅存进 answerKey；显式传入 seed 时长度不足 128 位即报错；
 * - 判定参数与登记时间只从哈希校验过的 decisionLinePath 文件读取，拒绝另传 decisionLine 或任何判定参数；
 * - 公开套件清单 publicSuite 严格剔除所有来源、参考/候选角色、种子与原始编号。
 */
export function createBlindSuite(options) {
  const opts = plainObj(options, 'createBlindSuite 入参');
  assertAllowedOptions(
    opts,
    new Set(['suiteId', 'purpose', 'pairs', 'seed', 'decisionLinePath', 'decisionLineSha256', 'createdAt']),
    'createBlindSuite',
  );

  const suiteId = nonEmptyText(opts.suiteId, 'suiteId');
  const purpose = opts.purpose === undefined ? 'blind-suite-equivalence' : nonEmptyText(opts.purpose, 'purpose');
  const createdTs = parseIsoTimestamp(opts.createdAt, 'createdAt');
  const seed = opts.seed === undefined
    ? randomBytes(MIN_BLIND_SEED_BYTES).toString('hex')
    : normalizeSuiteSeed(opts.seed, 'seed');

  if (opts.decisionLinePath === undefined || opts.decisionLinePath === null) {
    bad('必须提供已登记的判定线文件路径 decisionLinePath，缺失时拒绝组套件', TypeError, {
      code: 'blind.decision-line-missing',
      exitCode: 4,
    });
  }

  let registration;
  if (opts.decisionLineSha256 !== undefined) {
    const verified = verifyDecisionLineFile(opts.decisionLinePath, opts.decisionLineSha256);
    registration = { sha256: verified.sha256, spec: verified.decisionLine };
  } else {
    const read = readAndHashDecisionLineFile(opts.decisionLinePath, '判定线文件');
    registration = { sha256: read.sha256, spec: read.spec };
  }

  const dlSpec = registration.spec;
  const committedTs = parseIsoTimestamp(dlSpec.committedAt, 'decisionLineFile.committedAt');
  if (committedTs.epochNs > createdTs.epochNs) {
    bad('判定线登记时间 committedAt 不得晚于套件创建时间 createdAt', RangeError);
  }

  if (!Array.isArray(opts.pairs) || opts.pairs.length === 0) {
    bad('pairs 必须是非空数组');
  }

  const sensitiveTokens = new Set(FORBIDDEN_SUITE_WORDS);
  const seenOriginalIds = new Set();
  let stillCount = 0;
  let clipCount = 0;

  const parsedPairs = opts.pairs.map((rawPair, i) => {
    const p = plainObj(rawPair, `pairs[${i}]`);
    const originalId = p.id === undefined ? `input-${i + 1}` : nonEmptyText(p.id, `pairs[${i}].id`);
    if (seenOriginalIds.has(originalId)) bad(`pairs 存在重复的 id: ${originalId}`);
    seenOriginalIds.add(originalId);

    const kind = p.kind === undefined ? 'still' : oneOf(p.kind, ['still', 'clip'], `pairs[${i}].kind`);
    const refParty = parseMediaParty(p.reference, 'reference', `pairs[${i}].reference`);
    const candParty = parseMediaParty(p.candidate, 'candidate', `pairs[${i}].candidate`);

    if (refParty.mediaUrl === candParty.mediaUrl) {
      bad(`pairs[${i}] 参考与候选媒体路径不得相同`);
    }
    if (refParty.source === candParty.source) {
      bad(`pairs[${i}] 参考与候选来源标识不得相同`);
    }

    let durationSec;
    if (kind === 'clip') {
      clipCount += 1;
      for (const [label, dVal] of [['durationSec', p.durationSec], ['reference.durationSec', refParty.durationSec], ['candidate.durationSec', candParty.durationSec]]) {
        if (dVal !== undefined && dVal !== null) {
          if (typeof dVal !== 'number' || !Number.isFinite(dVal) || dVal !== REQUIRED_CLIP_DURATION_SEC) {
            bad(`pairs[${i}].${label} 片段时长必须为 ${REQUIRED_CLIP_DURATION_SEC} 秒`, RangeError);
          }
        }
      }
      durationSec = REQUIRED_CLIP_DURATION_SEC;
    } else {
      stillCount += 1;
      for (const [label, dVal] of [['durationSec', p.durationSec], ['reference.durationSec', refParty.durationSec], ['candidate.durationSec', candParty.durationSec]]) {
        if (dVal !== undefined && dVal !== null && dVal !== 0) {
          bad(`pairs[${i}].${label} 静帧不得设置非零时长`, RangeError);
        }
      }
    }

    sensitiveTokens.add(normalizeLeakText(refParty.source));
    sensitiveTokens.add(normalizeLeakText(candParty.source));
    if (refParty.label) sensitiveTokens.add(normalizeLeakText(refParty.label));
    if (candParty.label) sensitiveTokens.add(normalizeLeakText(candParty.label));

    return {
      originalId,
      kind,
      durationSec,
      reference: refParty,
      candidate: candParty,
    };
  });

  if (stillCount < MIN_BLIND_STILL_PAIRS) {
    bad(`静帧数量不足：至少需要 ${MIN_BLIND_STILL_PAIRS} 组，当前只有 ${stillCount} 组`, RangeError);
  }
  if (clipCount < MIN_BLIND_CLIP_PAIRS) {
    bad(`10 秒片段数量不足：至少需要 ${MIN_BLIND_CLIP_PAIRS} 段，当前只有 ${clipCount} 段`, RangeError);
  }
  if (dlSpec.sampleSize !== parsedPairs.length) {
    bad(`判定线样本量 (${dlSpec.sampleSize}) 与套件总组数 (${parsedPairs.length}) 不一致`, RangeError);
  }

  checkZeroBlindLeak(suiteId, sensitiveTokens, 'suiteId');
  checkZeroBlindLeak(purpose, sensitiveTokens, 'purpose');
  if (dlSpec.note) checkZeroBlindLeak(dlSpec.note, sensitiveTokens, 'decisionLine.note');
  parsedPairs.forEach((p, i) => {
    checkZeroBlindLeak(p.reference.mediaUrl, sensitiveTokens, `pairs[${i}].reference.mediaUrl`);
    checkZeroBlindLeak(p.candidate.mediaUrl, sensitiveTokens, `pairs[${i}].candidate.mediaUrl`);
  });

  const padWidth = Math.max(2, String(parsedPairs.length).length);
  const publicPairs = [];
  const keyPairs = [];

  parsedPairs.forEach((p, i) => {
    const pairId = `pair-${String(i + 1).padStart(padWidth, '0')}`;
    const swap = seededBool(seed, i, `blind-suite:${suiteId}`);
    const left = swap ? p.candidate : p.reference;
    const right = swap ? p.reference : p.candidate;
    const leftRole = swap ? 'candidate' : 'reference';
    const rightRole = swap ? 'reference' : 'candidate';

    publicPairs.push({
      index: i + 1,
      pairId,
      kind: p.kind,
      ...(p.durationSec !== undefined ? { durationSec: p.durationSec } : {}),
      left: { slot: 'left', slotId: `${pairId}-L`, mediaUrl: left.mediaUrl },
      right: { slot: 'right', slotId: `${pairId}-R`, mediaUrl: right.mediaUrl },
    });

    keyPairs.push({
      index: i + 1,
      pairId,
      originalId: p.originalId,
      kind: p.kind,
      ...(p.durationSec !== undefined ? { durationSec: p.durationSec } : {}),
      leftRole,
      rightRole,
      leftSource: left.source,
      rightSource: right.source,
      leftLabel: left.label,
      rightLabel: right.label,
    });
  });

  const { power, requiredSampleSize } = summarizeDecisionLinePower(dlSpec);

  const publicDecisionLine = {
    format: BLIND_DECISION_LINE_FORMAT,
    sha256: registration.sha256,
    alpha: dlSpec.alpha,
    testMethod: dlSpec.testMethod,
    sampleSize: dlSpec.sampleSize,
    type1Error: dlSpec.type1Error,
    type2Error: dlSpec.type2Error,
    alternativeRate: dlSpec.alternativeRate,
    nullRate: dlSpec.nullRate,
    tiePolicy: dlSpec.tiePolicy,
    committedAt: dlSpec.committedAt,
    requiredSampleSize,
    actualType1Error: power.actualType1Error,
    actualType2Error: power.actualType2Error,
    ...(dlSpec.note !== undefined ? { note: dlSpec.note } : {}),
  };

  const counts = { total: parsedPairs.length, stills: stillCount, clips: clipCount };

  const layoutDigest = computeSuiteLayoutDigest({
    suiteId,
    counts,
    decisionLine: publicDecisionLine,
    pairs: publicPairs,
  });

  const decisionCommitment = computeSuiteDecisionCommitment({
    seed,
    suiteId,
    createdAt: createdTs.raw,
    layoutDigest,
    decisionLine: publicDecisionLine,
    pairs: keyPairs,
  });

  const publicSuite = freezeDeep({
    format: BLIND_SUITE_PUBLIC_FORMAT,
    suiteId,
    purpose,
    createdAt: createdTs.raw,
    counts,
    decisionLine: publicDecisionLine,
    layoutDigest,
    decisionCommitment,
    pairs: publicPairs,
  });

  const leaks = scanQuestionLeaks(publicSuite);
  if (leaks.length > 0) {
    bad(`publicSuite 触发泄露扫描（${leaks.map((l) => l.code).join(', ')}）`);
  }

  const answerKey = freezeDeep({
    format: BLIND_SUITE_KEY_FORMAT,
    suiteId,
    seed,
    createdAt: createdTs.raw,
    counts,
    decisionLineSha256: registration.sha256,
    layoutDigest,
    decisionCommitment,
    decisionLine: publicDecisionLine,
    pairs: keyPairs,
  });

  return Object.freeze({ publicSuite, answerKey });
}

/* ---------------- 公开套件校验与中性 HTML 渲染 ---------------- */

function validatePublicBlindSuite(suiteInput) {
  const s = plainObj(suiteInput, 'publicSuite');
  if (s.format !== BLIND_SUITE_PUBLIC_FORMAT) bad(`publicSuite.format 必须是 ${BLIND_SUITE_PUBLIC_FORMAT}`);
  const allowedTop = [
    'format',
    'suiteId',
    'purpose',
    'createdAt',
    'counts',
    'decisionLine',
    'layoutDigest',
    'decisionCommitment',
    'pairs',
  ];
  if (!Object.keys(s).every((k) => allowedTop.includes(k))) {
    bad('publicSuite 含有未授权字段（严禁混入对照表、种子或来源键）');
  }
  nonEmptyText(s.suiteId, 'publicSuite.suiteId');
  nonEmptyText(s.purpose, 'publicSuite.purpose');
  const createdTs = parseIsoTimestamp(s.createdAt, 'publicSuite.createdAt');

  const counts = plainObj(s.counts, 'publicSuite.counts');
  const stills = safeInt(counts.stills, 'publicSuite.counts.stills', MIN_BLIND_STILL_PAIRS);
  const clips = safeInt(counts.clips, 'publicSuite.counts.clips', MIN_BLIND_CLIP_PAIRS);
  const total = safeInt(counts.total, 'publicSuite.counts.total', MIN_BLIND_STILL_PAIRS + MIN_BLIND_CLIP_PAIRS);
  if (stills + clips !== total) bad('publicSuite.counts 合计与分类数量不一致', RangeError);

  const dl = plainObj(s.decisionLine, 'publicSuite.decisionLine');
  const dlSpec = normalizeDecisionLineSpec(pickDecisionLineFields(dl), 'publicSuite.decisionLine');
  if (typeof dl.sha256 !== 'string' || !SHA256_RE.test(dl.sha256)) {
    bad('publicSuite.decisionLine.sha256 必须是规范 sha256 摘要');
  }
  const committedTs = parseIsoTimestamp(dlSpec.committedAt, 'publicSuite.decisionLine.committedAt');
  if (committedTs.epochNs > createdTs.epochNs) {
    bad('publicSuite.decisionLine.committedAt 晚于 createdAt', RangeError);
  }
  if (!Array.isArray(s.pairs) || s.pairs.length !== total || dlSpec.sampleSize !== total) {
    bad('publicSuite.pairs 数量与 counts / decisionLine.sampleSize 不一致', RangeError);
  }

  const leakSet = new Set(FORBIDDEN_SUITE_WORDS);
  checkZeroBlindLeak(s.suiteId, leakSet, 'publicSuite.suiteId');
  checkZeroBlindLeak(s.purpose, leakSet, 'publicSuite.purpose');
  checkZeroBlindLeak(dlSpec.note, leakSet, 'publicSuite.decisionLine.note');

  let actualStills = 0;
  let actualClips = 0;
  s.pairs.forEach((rawPair, i) => {
    const p = plainObj(rawPair, `publicSuite.pairs[${i}]`);
    if (!Object.keys(p).every((k) => ['index', 'pairId', 'kind', 'durationSec', 'left', 'right'].includes(k))) {
      bad(`publicSuite.pairs[${i}] 含有未授权字段`);
    }
    nonEmptyText(p.pairId, `publicSuite.pairs[${i}].pairId`);
    oneOf(p.kind, ['still', 'clip'], `publicSuite.pairs[${i}].kind`);
    if (p.kind === 'still') actualStills += 1;
    else {
      actualClips += 1;
      if (p.durationSec !== REQUIRED_CLIP_DURATION_SEC) {
        bad(`publicSuite.pairs[${i}].durationSec 片段时长必须为 ${REQUIRED_CLIP_DURATION_SEC} 秒`, RangeError);
      }
    }
    checkZeroBlindLeak(p.pairId, leakSet, `publicSuite.pairs[${i}].pairId`);
    for (const side of ['left', 'right']) {
      const slot = plainObj(p[side], `publicSuite.pairs[${i}].${side}`);
      if (!Object.keys(slot).every((k) => ['slot', 'slotId', 'mediaUrl'].includes(k))) {
        bad(`publicSuite.pairs[${i}].${side} 含有未授权字段`);
      }
      if (slot.slot !== side) bad(`publicSuite.pairs[${i}].${side}.slot 必须是 ${side}`);
      nonEmptyText(slot.slotId, `publicSuite.pairs[${i}].${side}.slotId`);
      checkSafeMediaUrl(slot.mediaUrl, `publicSuite.pairs[${i}].${side}.mediaUrl`);
      checkZeroBlindLeak(slot.mediaUrl, leakSet, `publicSuite.pairs[${i}].${side}.mediaUrl`);
      if (slot.mediaUrl.startsWith('/') && !CONTROLLED_ROUTE_PREFIX.test(slot.mediaUrl)) {
        bad(`publicSuite.pairs[${i}].${side}.mediaUrl 路径未受控`);
      }
    }
  });
  if (actualStills !== stills || actualClips !== clips) {
    bad('publicSuite.pairs 中静帧/片段计数与 counts 不符', RangeError);
  }

  const layoutDigest = computeSuiteLayoutDigest({
    suiteId: s.suiteId,
    counts: s.counts,
    decisionLine: { ...dlSpec, sha256: dl.sha256 },
    pairs: s.pairs,
  });
  const givenDigest = nonEmptyText(s.layoutDigest, 'publicSuite.layoutDigest');
  if (givenDigest !== layoutDigest) {
    bad('publicSuite.layoutDigest 与公开槽位排布不一致');
  }

  const decisionCommitment = nonEmptyText(s.decisionCommitment, 'publicSuite.decisionCommitment');
  if (!SHA256_RE.test(decisionCommitment)) {
    bad('publicSuite.decisionCommitment 格式非法');
  }

  return { suite: s, layoutDigest, decisionCommitment, decisionLineSha256: dl.sha256, decisionLineSpec: dlSpec };
}

class SafeHtml {
  constructor(str) {
    this.html = str;
  }
}

const rawHtml = (str) => new SafeHtml(str);

function renderPiece(value) {
  if (Array.isArray(value)) return value.map(renderPiece).join('');
  if (value instanceof SafeHtml) return value.html;
  if (value === null || value === undefined) return '';
  return escapeHtml(value);
}

function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i += 1) {
    out += renderPiece(values[i]) + strings[i + 1];
  }
  return new SafeHtml(out);
}

function mediaElement(mediaUrl, kind, altText) {
  if (kind === 'clip') {
    return html`<video controls preload="metadata" src="${mediaUrl}"></video>`;
  }
  return html`<img loading="lazy" src="${mediaUrl}" alt="${altText}">`;
}

// 静态客户端脚本：零壁钟 API、零动态插值，仅收集 left/right/tie 选择供离线导出。
const SUITE_UI_SCRIPT = `
function updateSuiteBallot() {
  var root = document.querySelector('[data-suite-id]');
  if (!root) return;
  var voterEl = document.getElementById('suite-voter');
  var tsEl = document.getElementById('suite-submitted-at');
  var votes = {};
  var radios = document.querySelectorAll('input[type="radio"][data-pair-id]:checked');
  for (var i = 0; i < radios.length; i++) {
    votes[radios[i].getAttribute('data-pair-id')] = radios[i].value;
  }
  var out = document.getElementById('suite-ballot-json');
  if (out) {
    var payload = {
      suiteId: root.getAttribute('data-suite-id'),
      voter: voterEl ? voterEl.value : '',
      submittedAt: tsEl ? tsEl.value : '',
      layoutDigest: root.getAttribute('data-suite-layout-digest'),
      decisionCommitment: root.getAttribute('data-suite-decision-commitment'),
      decisionLineSha256: root.getAttribute('data-suite-dl-sha256'),
      votes: votes
    };
    out.textContent = JSON.stringify(payload, null, 2);
  }
}
document.addEventListener('change', updateSuiteBallot);
document.addEventListener('input', updateSuiteBallot);
`;

/**
 * 渲染盲选套件离线单页 HTML（绝对零来源标识、零外链、全量转义）。
 */
export function renderBlindSuiteHtml(publicSuiteInput) {
  const { suite, layoutDigest, decisionCommitment, decisionLineSha256 } = validatePublicBlindSuite(publicSuiteInput);
  const dl = suite.decisionLine;

  const pairCards = suite.pairs.map((p) => html`<article class="pair-card">
    <h3>第 ${p.index} 组（<code>${p.pairId}</code>）<span class="badge">${p.kind === 'clip' ? `${p.durationSec} 秒片段` : '静帧'}</span></h3>
    <div class="side-by-side">
      <div class="pane">
        <h4>左侧候选（<code>${p.left.slotId}</code>）</h4>
        ${mediaElement(p.left.mediaUrl, p.kind, p.left.slotId)}
      </div>
      <div class="pane">
        <h4>右侧候选（<code>${p.right.slotId}</code>）</h4>
        ${mediaElement(p.right.mediaUrl, p.kind, p.right.slotId)}
      </div>
    </div>
    <div class="actions">
      <label><input type="radio" name="vote-${p.pairId}" data-pair-id="${p.pairId}" value="left"> 左侧更好</label>
      <label><input type="radio" name="vote-${p.pairId}" data-pair-id="${p.pairId}" value="tie"> 分不出</label>
      <label><input type="radio" name="vote-${p.pairId}" data-pair-id="${p.pairId}" value="right"> 右侧更好</label>
    </div>
  </article>`);

  return html`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>盲选套件 ${suite.suiteId}</title>
<style>${rawHtml(SUITE_STYLE)}</style>
</head>
<body data-suite-id="${suite.suiteId}" data-suite-layout-digest="${layoutDigest}" data-suite-decision-commitment="${decisionCommitment}" data-suite-dl-sha256="${decisionLineSha256}">
<header>
  <h1>双盲对比套件</h1>
  <p class="note">套件 <code>${suite.suiteId}</code> · 共 ${suite.counts.total} 组（静帧 ${suite.counts.stills} 组 + 10 秒片段 ${suite.counts.clips} 段）· 左右位置随机分配且不标来源</p>
  <p class="note">判定线已于 <time>${dl.committedAt}</time> 锁定（精确二项检验 · 显著性水平 ${dl.alpha} · 第一类错误上限 ${dl.type1Error} · 第二类错误上限 ${dl.type2Error} · 平局处理：${TIE_POLICY_LABEL[dl.tiePolicy]} · 摘要 <code>${decisionLineSha256}</code>）</p>
  ${dl.note ? html`<p class="note">${dl.note}</p>` : rawHtml('')}
</header>
<main>
  <section class="actions">
    <label>评审人标识 <input id="suite-voter" type="text" placeholder="输入评审人代号"></label>
    <label>提交时间（ISO-8601）<input id="suite-submitted-at" type="text" placeholder="例如 2026-11-30T10:00:00Z"></label>
  </section>
  <section><h2>逐组盲选</h2>${pairCards}</section>
  <section><h2>盲选选票 JSON（离线导出交揭盲判定器）</h2><pre id="suite-ballot-json" class="export-box">{}</pre></section>
</main>
<script>${rawHtml(SUITE_UI_SCRIPT)}</script>
</body>
</html>
`.html;
}

/* ---------------- 选票记录与揭盲统计判定 ---------------- */

function readExistingStoreBallots(ballotStore) {
  if (Array.isArray(ballotStore)) return ballotStore;
  if (typeof ballotStore === 'string') {
    const dir = checkControlledDir(ballotStore, '盲选选票');
    const ballotsFile = path.join(dir, 'ballots.jsonl');
    if (!fs.existsSync(ballotsFile)) return [];
    ensureRegularTarget(ballotsFile, '盲选选票日志');
    const raw = fs.readFileSync(ballotsFile, 'utf8').trim();
    if (!raw) return [];
    return raw.split('\n').map((line, idx) => {
      try {
        return JSON.parse(line);
      } catch {
        bad(`ballots.jsonl 第 ${idx + 1} 行不是合法 JSON`, TypeError, { code: 'blind.ballot-corrupt', exitCode: 4 });
      }
    });
  }
  bad('ballotStore 必须是受控目录路径字符串或数组');
}

function validateBallotCommitmentBinding(b, { suiteId, layoutDigest, decisionCommitment, decisionLineSha256, committedTs, expectedIds, at }) {
  if (b.format !== undefined && b.format !== BLIND_SUITE_BALLOT_FORMAT) {
    bad(`${at}.format 必须是 ${BLIND_SUITE_BALLOT_FORMAT}`);
  }
  if (b.suiteId !== undefined && b.suiteId !== suiteId) {
    bad(`${at}.suiteId 与当前盲选套件不匹配`);
  }
  for (const [field, expected, label] of [
    ['decisionLineSha256', decisionLineSha256, '判定线摘要'],
    ['decisionCommitment', decisionCommitment, '判定承诺哈希'],
    ['layoutDigest', layoutDigest, '槽位排布摘要'],
  ]) {
    if (typeof b[field] !== 'string' || !SHA256_RE.test(b[field])) {
      bad(`${at} 缺少绑定的${label} ${field}，拒绝导入`, TypeError, { code: 'blind.ballot-unbound', exitCode: 4 });
    }
    if (b[field] !== expected) {
      bad(`${at}.${field} 与当前套件${label}不一致`, Error, { code: 'blind.decision-line-tampered', exitCode: 4 });
    }
  }
  const voter = nonEmptyText(b.voter, `${at}.voter`);
  const submittedTs = parseIsoTimestamp(b.submittedAt, `${at}.submittedAt`);
  if (submittedTs.epochNs <= committedTs.epochNs) {
    bad(`判定线登记时间 committedAt 必须早于 ${at}.submittedAt，判定违规无效`, RangeError);
  }
  const votes = normalizeVotes(b.votes, expectedIds);
  return { voter, submittedTs, votes };
}

/**
 * 记录盲选套件选票：
 * - 强制要求 `decisionLinePath` 存在、SHA-256 与登记摘要一致且文件内参数与套件一致；
 * - 选票必须自带绑定的 `decisionLineSha256`、`decisionCommitment`、`layoutDigest`，缺任一项即拒绝导入；
 * - 强制校验判定线文件中的登记时间 `committedAt` 严格早于选票 `submittedAt`，并核对已有选票的绑定一致性。
 */
export function recordBlindSuiteBallot(ballotStore, publicSuiteInput, ballotInput, { decisionLinePath } = {}) {
  const { suite, layoutDigest, decisionCommitment, decisionLineSha256, decisionLineSpec } = validatePublicBlindSuite(publicSuiteInput);
  const { decisionLine: verifiedDl } = verifyDecisionLineFile(decisionLinePath, decisionLineSha256);
  assertDecisionLineMatchesVerified(decisionLineSpec, verifiedDl, 'publicSuite.decisionLine');
  const committedTs = parseIsoTimestamp(verifiedDl.committedAt, 'decisionLineFile.committedAt');

  const b = plainObj(ballotInput, 'ballot');
  const expectedIds = suite.pairs.map((p) => p.pairId);
  const { voter, submittedTs, votes } = validateBallotCommitmentBinding(b, {
    suiteId: suite.suiteId,
    layoutDigest,
    decisionCommitment,
    decisionLineSha256,
    committedTs,
    expectedIds,
    at: 'ballot',
  });

  const ballot = freezeDeep({
    format: BLIND_SUITE_BALLOT_FORMAT,
    suiteId: suite.suiteId,
    layoutDigest,
    decisionCommitment,
    decisionLineSha256,
    voter,
    submittedAt: submittedTs.raw,
    votes,
  });

  const checkExistingConsistency = (existing) => {
    for (let i = 0; i < existing.length; i += 1) {
      const prev = existing[i];
      if (!prev || prev.decisionLineSha256 !== decisionLineSha256) {
        bad('已有选票记录的判定线 SHA-256 与当前判定线不一致，拒绝写入新选票', Error, {
          code: 'blind.decision-line-tampered',
          exitCode: 4,
        });
      }
      if (prev.decisionCommitment !== decisionCommitment || prev.layoutDigest !== layoutDigest) {
        bad('已有选票记录的承诺摘要与当前套件不一致，拒绝写入新选票', Error, {
          code: 'blind.decision-line-tampered',
          exitCode: 4,
        });
      }
      const prevTs = parseIsoTimestamp(prev.submittedAt, `existingBallots[${i}].submittedAt`);
      if (prevTs.epochNs <= committedTs.epochNs) {
        bad('判定线登记时间 committedAt 必须早于第一张选票提交时间', RangeError);
      }
    }
  };

  if (typeof ballotStore === 'string') {
    const dir = checkControlledDir(ballotStore, '盲选选票');
    const ballotsFile = path.join(dir, 'ballots.jsonl');
    withFileLock(ballotsFile, (locked) => {
      const target = locked();
      ensureRegularTarget(target, '盲选选票日志');
      checkExistingConsistency(readExistingStoreBallots(dir));
      fs.appendFileSync(target, `${JSON.stringify(ballot)}\n`, 'utf8');
    });
  } else if (Array.isArray(ballotStore)) {
    checkExistingConsistency(ballotStore);
    ballotStore.push(ballot);
  } else {
    bad('ballotStore 必须是受控目录路径字符串或数组');
  }

  return ballot;
}

function validateAnswerKeyForSuite(answerKeyInput, suite, verifiedDl, layoutDigest, decisionCommitment, decisionLineSha256) {
  const key = plainObj(answerKeyInput, 'answerKey');
  if (key.format !== BLIND_SUITE_KEY_FORMAT) bad(`answerKey.format 必须是 ${BLIND_SUITE_KEY_FORMAT}`);
  if (key.suiteId !== suite.suiteId) bad('answerKey.suiteId 与 publicSuite.suiteId 不匹配');
  if (nonEmptyText(key.layoutDigest, 'answerKey.layoutDigest') !== layoutDigest) {
    bad('answerKey.layoutDigest 与 publicSuite 槽位排布不一致');
  }
  if (nonEmptyText(key.decisionLineSha256, 'answerKey.decisionLineSha256') !== decisionLineSha256) {
    bad('answerKey.decisionLineSha256 与 publicSuite 不一致');
  }
  const keySeed = normalizeSuiteSeed(key.seed, 'answerKey.seed');
  const keyCreatedAt = nonEmptyText(key.createdAt, 'answerKey.createdAt');
  const keyDl = plainObj(key.decisionLine, 'answerKey.decisionLine');
  if (keyDl.sha256 !== decisionLineSha256) {
    bad('answerKey.decisionLine.sha256 与判定线摘要不一致');
  }
  const keyDlSpec = normalizeDecisionLineSpec(pickDecisionLineFields(keyDl), 'answerKey.decisionLine');
  assertDecisionLineMatchesVerified(keyDlSpec, verifiedDl, 'answerKey.decisionLine');

  if (!Array.isArray(key.pairs) || key.pairs.length !== suite.pairs.length) {
    bad('answerKey.pairs 数量与 publicSuite.pairs 不一致');
  }

  const parsedKeyPairs = key.pairs.map((rawPair, i) => {
    const kp = plainObj(rawPair, `answerKey.pairs[${i}]`);
    const pubPair = suite.pairs[i];
    const pairId = nonEmptyText(kp.pairId, `answerKey.pairs[${i}].pairId`);
    if (pairId !== pubPair.pairId) bad(`answerKey.pairs[${i}].pairId 与 publicSuite 不匹配`);
    const kind = oneOf(kp.kind, ['still', 'clip'], `answerKey.pairs[${i}].kind`);
    if (kind !== pubPair.kind) bad(`answerKey.pairs[${i}].kind 与 publicSuite 不匹配`);
    const leftRole = oneOf(kp.leftRole, ['reference', 'candidate'], `answerKey.pairs[${i}].leftRole`);
    const rightRole = oneOf(kp.rightRole, ['reference', 'candidate'], `answerKey.pairs[${i}].rightRole`);
    if (leftRole === rightRole) bad(`answerKey.pairs[${i}] 左右角色不得相同`);
    const leftSource = nonEmptyText(kp.leftSource, `answerKey.pairs[${i}].leftSource`);
    const rightSource = nonEmptyText(kp.rightSource, `answerKey.pairs[${i}].rightSource`);
    return {
      pairId,
      originalId: nonEmptyText(kp.originalId, `answerKey.pairs[${i}].originalId`),
      kind,
      leftRole,
      rightRole,
      leftSource,
      rightSource,
    };
  });

  const expectedCommitment = computeSuiteDecisionCommitment({
    seed: keySeed,
    suiteId: key.suiteId,
    createdAt: keyCreatedAt,
    layoutDigest,
    decisionLine: { ...verifiedDl, sha256: decisionLineSha256 },
    pairs: parsedKeyPairs,
  });
  if (key.decisionCommitment !== expectedCommitment || decisionCommitment !== expectedCommitment) {
    bad('answerKey 与 publicSuite 的判定承诺不一致，拒绝揭盲');
  }
  return parsedKeyPairs;
}

function resolveEffectiveCounts(referenceWins, candidateWins, ties, tiePolicy) {
  if (tiePolicy === 'exclude') {
    return {
      effectiveReferenceWins: referenceWins,
      effectiveCandidateWins: candidateWins,
      effectiveSampleSize: referenceWins + candidateWins,
    };
  }
  const lowHalf = Math.floor(ties / 2);
  const highHalf = Math.ceil(ties / 2);
  let effectiveReferenceWins;
  let effectiveCandidateWins;
  if (referenceWins > candidateWins) {
    effectiveReferenceWins = referenceWins + lowHalf;
    effectiveCandidateWins = candidateWins + highHalf;
  } else if (candidateWins > referenceWins) {
    effectiveReferenceWins = referenceWins + highHalf;
    effectiveCandidateWins = candidateWins + lowHalf;
  } else {
    effectiveReferenceWins = referenceWins + lowHalf;
    effectiveCandidateWins = candidateWins + highHalf;
  }
  return {
    effectiveReferenceWins,
    effectiveCandidateWins,
    effectiveSampleSize: effectiveReferenceWins + effectiveCandidateWins,
  };
}

function summarizeGroupStats(obsList, alpha, tiePolicy) {
  let referenceWins = 0;
  let candidateWins = 0;
  let ties = 0;
  for (const item of obsList) {
    if (item.pickedRole === 'reference') referenceWins += 1;
    else if (item.pickedRole === 'candidate') candidateWins += 1;
    else ties += 1;
  }
  const totalObservations = obsList.length;
  const decidedCount = referenceWins + candidateWins;
  const { effectiveReferenceWins, effectiveCandidateWins, effectiveSampleSize } = resolveEffectiveCounts(
    referenceWins,
    candidateWins,
    ties,
    tiePolicy,
  );
  const binom = exactBinomialTest({
    successes: effectiveReferenceWins,
    trials: effectiveSampleSize,
    p0: 0.5,
    alternative: 'two-sided',
  });
  return {
    totalObservations,
    referenceWins,
    candidateWins,
    ties,
    decidedCount,
    tiePolicy,
    effectiveSampleSize,
    effectiveReferenceWins,
    effectiveCandidateWins,
    referenceWinRateAmongDecided: decidedCount > 0 ? referenceWins / decidedCount : null,
    tieRate: totalObservations > 0 ? ties / totalObservations : null,
    pValue: binom.pValue,
    significant: effectiveSampleSize > 0 && binom.pValue <= alpha,
  };
}

/**
 * 揭盲并按哈希校验过的判定线文件与精确二项检验给出三档统计结论：
 * - 判定参数与登记时间只从校验过的 `decisionLinePath` 文件读取，不接受额外覆写参数；
 * - 每张选票都必须自带绑定的承诺哈希且提交时间严格晚于判定线登记时间；
 * - 二项检验与效能计算严格使用同一有效样本口径（按登记的 `tiePolicy` 剔除或折算后得到）；
 * - 结论分三档：`distinguishable`（能分出）、`indistinguishable`（分不出）、`insufficient-sample`（样本不够，判不了）。
 */
export function unblindBlindSuite(options) {
  const opts = plainObj(options, 'unblindBlindSuite 入参');
  assertAllowedOptions(
    opts,
    new Set(['publicSuite', 'answerKey', 'ballots', 'ballot', 'decisionLinePath']),
    'unblindBlindSuite',
  );

  const { publicSuite, answerKey, ballots, ballot, decisionLinePath } = opts;
  const { suite, layoutDigest, decisionCommitment, decisionLineSha256, decisionLineSpec } = validatePublicBlindSuite(publicSuite);

  // 1. 强校验判定线文件存在且哈希未被改动，后续所有判定参数与登记时间均以此文件为准
  const { decisionLine: verifiedDl } = verifyDecisionLineFile(decisionLinePath, decisionLineSha256);
  assertDecisionLineMatchesVerified(decisionLineSpec, verifiedDl, 'publicSuite.decisionLine');
  const committedTs = parseIsoTimestamp(verifiedDl.committedAt, 'decisionLineFile.committedAt');

  // 2. 校验答案对照表与公开套件、校验后判定线的承诺绑定
  const keyPairs = validateAnswerKeyForSuite(answerKey, suite, verifiedDl, layoutDigest, decisionCommitment, decisionLineSha256);

  // 3. 读取选票（支持目录路径、单张选票或选票数组）
  let rawBallots;
  if (typeof ballots === 'string') {
    rawBallots = readExistingStoreBallots(ballots);
  } else if (Array.isArray(ballots)) {
    rawBallots = ballots;
  } else if (ballot !== undefined) {
    rawBallots = [ballot];
  } else {
    bad('必须提供 ballots 或 ballot 才能执行揭盲与判定');
  }
  if (rawBallots.length === 0) {
    bad('选票为空，至少需要 1 张有效选票才能执行揭盲与判定', RangeError);
  }

  // 4. 校验每张选票自带完整绑定承诺哈希且登记时间严格早于第一张及全部选票
  const expectedIds = suite.pairs.map((p) => p.pairId);
  const normalizedBallots = rawBallots.map((raw, bIdx) => {
    const b = plainObj(raw, `ballots[${bIdx}]`);
    const { voter, submittedTs, votes } = validateBallotCommitmentBinding(b, {
      suiteId: suite.suiteId,
      layoutDigest,
      decisionCommitment,
      decisionLineSha256,
      committedTs,
      expectedIds,
      at: `ballots[${bIdx}]`,
    });
    return { voter, submittedAt: submittedTs.raw, votes };
  });

  // 5. 逐票逐组揭盲
  const observations = [];
  const perBallot = normalizedBallots.map((b) => {
    const ballotObs = keyPairs.map((kp) => {
      const vote = b.votes[kp.pairId];
      const pickedRole = vote === 'left' ? kp.leftRole : vote === 'right' ? kp.rightRole : 'tie';
      const pickedSource = vote === 'left' ? kp.leftSource : vote === 'right' ? kp.rightSource : 'tie';
      const entry = {
        voter: b.voter,
        pairId: kp.pairId,
        originalId: kp.originalId,
        kind: kp.kind,
        vote,
        pickedRole,
        pickedSource,
      };
      observations.push(entry);
      return entry;
    });
    const ballotSummary = summarizeGroupStats(ballotObs, verifiedDl.alpha, verifiedDl.tiePolicy);
    return {
      voter: b.voter,
      submittedAt: b.submittedAt,
      ...ballotSummary,
      pairs: ballotObs,
    };
  });

  // 6. 精确二项检验与效能计算使用同一有效样本口径 n
  const overall = summarizeGroupStats(observations, verifiedDl.alpha, verifiedDl.tiePolicy);
  const stillStats = summarizeGroupStats(observations.filter((o) => o.kind === 'still'), verifiedDl.alpha, verifiedDl.tiePolicy);
  const clipStats = summarizeGroupStats(observations.filter((o) => o.kind === 'clip'), verifiedDl.alpha, verifiedDl.tiePolicy);

  const effectiveSampleSize = overall.effectiveSampleSize;
  const powerInfo = effectiveSampleSize > 0
    ? computeBinomialPower({
        sampleSize: effectiveSampleSize,
        alpha: verifiedDl.alpha,
        p0: verifiedDl.nullRate,
        alternativeRate: verifiedDl.alternativeRate,
      })
    : {
        sampleSize: 0,
        alpha: verifiedDl.alpha,
        p0: verifiedDl.nullRate,
        alternativeRate: verifiedDl.alternativeRate,
        criticalSuccesses: null,
        actualType1Error: 0,
        actualType2Error: 1,
        power: 0,
      };
  const requiredSampleSize = computeRequiredSampleSize({
    alpha: verifiedDl.alpha,
    type2Error: verifiedDl.type2Error,
    p0: verifiedDl.nullRate,
    alternativeRate: verifiedDl.alternativeRate,
  });

  const sampleSufficient = effectiveSampleSize > 0 && powerInfo.actualType2Error <= verifiedDl.type2Error;
  let conclusion;
  let conclusionLabel;
  if (overall.significant) {
    conclusion = 'distinguishable';
    conclusionLabel = '能分出';
  } else if (sampleSufficient) {
    conclusion = 'indistinguishable';
    conclusionLabel = '分不出';
  } else {
    conclusion = 'insufficient-sample';
    conclusionLabel = '样本不够，判不了';
  }

  return freezeDeep({
    format: BLIND_SUITE_REPORT_FORMAT,
    suiteId: suite.suiteId,
    decisionLineSha256,
    decisionLine: suite.decisionLine,
    counts: suite.counts,
    ballotCount: normalizedBallots.length,
    conclusion,
    conclusionLabel,
    statistics: {
      testMethod: verifiedDl.testMethod,
      tiePolicy: verifiedDl.tiePolicy,
      totalPairs: suite.counts.total,
      stillPairs: suite.counts.stills,
      clipPairs: suite.counts.clips,
      ballotCount: normalizedBallots.length,
      totalObservations: overall.totalObservations,
      referenceWins: overall.referenceWins,
      candidateWins: overall.candidateWins,
      ties: overall.ties,
      decidedCount: overall.decidedCount,
      effectiveSampleSize,
      effectiveReferenceWins: overall.effectiveReferenceWins,
      effectiveCandidateWins: overall.effectiveCandidateWins,
      referenceWinRateAmongDecided: overall.referenceWinRateAmongDecided,
      tieRate: overall.tieRate,
      pValue: overall.pValue,
      alpha: verifiedDl.alpha,
      registeredType1Error: verifiedDl.type1Error,
      registeredType2Error: verifiedDl.type2Error,
      alternativeRate: verifiedDl.alternativeRate,
      actualType1Error: powerInfo.actualType1Error,
      actualType2Error: powerInfo.actualType2Error,
      power: powerInfo.power,
      requiredSampleSize,
      criticalSuccesses: powerInfo.criticalSuccesses,
      sampleSufficient,
      byKind: {
        still: stillStats,
        clip: clipStats,
      },
    },
    perBallot,
  });
}
