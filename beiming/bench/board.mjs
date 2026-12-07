#!/usr/bin/env node
// 看板（B9）：把跑题器的结果、作业账本、技术卡和先验表汇成一份快照（bench-board/0.1），再出一张离线静态页和每日历史。
//   node beiming/bench/board.mjs build --out-dir <目录> [--as-of <YYYY-MM-DD>] [--questions-dir …] [--results-dir …] [--ledger …] [--cards-dir …] [--priors …] [--core-vs-cycles …] [--extra …]
// buildBoard、renderBoardHtml、appendBoardHistory 是纯函数：不读墙钟、不读文件，日期由调用方给；只有命令行外壳在没写 --as-of 时取 UTC 当天。
// 入参先抄成纯数据（不调取值器、不触发 Proxy 陷阱）再扫泄露，后面只读这份副本。口径见 DETAILS.md「看板」。
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, types } from 'node:util';
import { contractError, runCli, usageError } from './session/cli.mjs';
import { isCalendarDate } from '../cards/status.mjs';
import { normalizeLedgerEntry, summarizeJobLedger, withFileLock } from '../jobs/ledger.mjs';
import {
  ALLOWED_RENDERERS,
  NIGHTLY_COVERAGE_MODE_ENUM,
  NIGHTLY_HASH_ENUM,
  NIGHTLY_POLICY_ENUM,
  NIGHTLY_TOL_ENUM,
  escapeHtml,
  hasDuplicateJsonKeys,
  hasLocalPath,
  hasPrivateMarker,
  inspectRawJsonLeaks,
  isSafeRepoRelativePath,
  listRegularTargets,
  publishFilesAtomic,
} from './publish.mjs';
import { exactBinomialTest } from './blind-suite.mjs';
import { TAKEOVER_SUMMARY_FORMAT, TAKEOVER_THRESHOLDS, isVerifiedTakeoverSummary, toPublicTakeoverSummary } from './takeover.mjs';
import { scanQuestionLeaks, validateQuestion } from './validate-question.mjs';
import { parseIsoTimestamp } from './wall.mjs';

export { ALLOWED_RENDERERS, escapeHtml };
const VERIFIED_BOARD_TAKEOVERS = new WeakSet();
export const BOARD_FORMAT = 'bench-board/0.1';
export const UNSUPPORTED_REASON = '这个帧源没有这项能力';
/** 05 §11：参数汇编的总条数，「参数的验证比例」的分母。 */
export const TOTAL_PRIORS_BASELINE = 4452;
/** 04 §11 / O12：核心出帧占比的固定四类片型。 */
export const FILM_TYPES = Object.freeze([
  Object.freeze({ id: 'motion-explainer', label: '动态图形与讲解' }),
  Object.freeze({ id: 'hard-surface', label: '硬表面与写实' }),
  Object.freeze({ id: 'toon', label: '三渲二' }),
  Object.freeze({ id: 'realtime-3d', label: '游戏感实时三维' }),
]);
const FILM_TYPE_IDS = Object.freeze(FILM_TYPES.map((t) => t.id));
const FILM_TYPE_LABEL = Object.freeze(Object.assign(Object.create(null), Object.fromEntries(FILM_TYPES.map((t) => [t.id, t.label]))));
const DAY_NS = 86_400_000_000_000n;
const TAKEOVER_ROLE_LABEL = Object.freeze(Object.assign(Object.create(null), {
  primary: '主帧源（未接管）',
  'parallel-comparison': '四周并行对照中',
  'oracle-only': '仅作标准答案机',
}));
const CORE_VS_CYCLES_MAX_LEVEL = 8;
const CORE_VS_CYCLES_GATE_STATUSES = Object.freeze(['pass', 'fail', 'unset']);
const BLOCKED_REASON_LABEL = Object.freeze(Object.assign(Object.create(null), { fail: '判红退级', unset: '未定线退级', missing: '缺级阻塞' }));
const STALE_DAYS = 14, TOTAL_PACKS = 5, TOTAL_SWITCHES = 56, MAX_DEPTH = 64;
const RESULT_FORMAT = 'bench-result/0.1', QUESTION_FORMAT = 'question/0.1';
const UNSUPPORTED = 'unsupported-capability', NO_NAME = 'unspecified';
// 判过分或做题出了错的状态，都进均分的分母
const SCORED = ['pass', 'fail', 'error', 'timeout', 'failed', 'expected-fail'];
// 卡文件的等级（card-file 契约）和看板的叫法；右边按从低到高排在 STATUS_ORDER 里
const CARD_STATUS = { read: 'read-only', 'read-only': 'read-only', candidate: 'candidate', reproduced: 'reproduced', measured: 'verified', verified: 'verified', 'film-verified': 'production-proven', 'production-proven': 'production-proven' };
const STATUS_ORDER = ['read-only', 'candidate', 'reproduced', 'verified', 'production-proven'];
const RULERS = ['noise.residual', 'clip.highlight-ratio', 'alias.edge'];
const MASKED_HIDDEN_ID_RE = /^hidden-L[1-9]\d*-[1-9]\d*$/;
const INPUT_KEYS = ['asOf', 'questions', 'results', 'cards', 'sourceCapabilities', 'ledger', 'jobs', 'parity', 'energy', 'blindPicks', 'pureFunctionGate', 'locality', 'rebuild', 'nightlyRebuild', 'governance', 'priors', 'packParity', 'harvest', 'history', 'historyIdentities', 'scoreboardMetric', 'frameMeta', 'coreVsCycles', 'hardSurfaceTakeover', 'maskHiddenIds'];

/* ---------------- 入参门禁 ---------------- */

const emptyObj = () => Object.create(null);

function bad(message, Type = TypeError, extra) {
  // 位置里的键名会进报错：整句命中泄露规则就不回显
  const err = new Type(safeMsg(message));
  for (const [k, v] of Object.entries({ code: 'usage.bad-argument', exitCode: 2, ...extra })) {
    Object.defineProperty(err, k, { __proto__: null, value: v, enumerable: true, writable: true, configurable: true });
  }
  throw err;
}

const hasPrivateText = (s) => hasLocalPath(s) || scanQuestionLeaks(s).length > 0;
const safeMsg = (message) => hasPrivateText(message) ? '输入或路径含有私有内容，不回显' : message;

function checkLocalPath(value) {
  if (hasLocalPath(value)) bad('输入含有本机路径', TypeError, { leaks: [{ code: 'local-path' }] });
}

/** 抄成一份纯 JSON 数据（对象用 null 原型，隔断 Object.prototype 上的继承取值器/设值器）。只看自有属性描述符，零陷阱调用。 */
function toPlain(value, at = '', active = new Set()) {
  const where = at || '/';
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    checkLocalPath(value);
    return value.isWellFormed() ? value : bad(`${where} 含有不成对的代理码元`);
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : bad(`${where} 不是有限数`, RangeError);
  if (typeof value !== 'object') return bad(`${where} 不是 JSON 数据（${typeof value}）`);
  if (types.isProxy(value)) return bad(`${where} 是 Proxy，只收普通数据`);
  if (active.has(value)) return bad(`${where} 有环`);
  if (active.size >= MAX_DEPTH) return bad(`${where} 嵌套超过 ${MAX_DEPTH} 层`, RangeError);
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) return bad(`${where} 不是普通${array ? '数组' : '对象'}`);
  if (Object.getOwnPropertySymbols(value).length) return bad(`${where} 带了 Symbol 键`);
  const slots = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(slots);
  const read = (key) => {
    const slot = Object.hasOwn(slots, key) ? slots[key] : null;
    if (!slot || !Object.hasOwn(slot, 'value') || !slot.enumerable) return bad(`${at}/${key} 不是可枚举的数据属性`);
    return toPlain(slot.value, `${at}/${key}`, active);
  };
  active.add(value);
  let copy;
  if (array) {
    // 自有键只能是 length 加 0 到 length-1：少了是空洞，多了是挂在数组上的附加属性
    if (keys.length !== value.length + 1) return bad(`${where} 是有空洞或带附加属性的数组`);
    copy = Array.from({ length: value.length }, (_, i) => read(String(i)));
  } else {
    if (keys.includes('__proto__')) return bad(`${where} 带了 __proto__ 键`);
    if (!keys.every((key) => key.isWellFormed())) return bad(`${where} 的键含有不成对的代理码元`);
    copy = emptyObj();
    for (const key of keys) {
      checkLocalPath(key);
      copy[key] = read(key);
    }
  }
  active.delete(value);
  return copy;
}

/** 纯数据副本，外加泄露门禁：看板不读的字段也扫，命中就不往下做。报错只带类型和位置。 */
function intake(value, what) {
  const data = toPlain(value);
  const leaks = scanQuestionLeaks(data);
  if (leaks.length) bad(`${what}里有私有内容，不生成看板：${leaks.slice(0, 8).map((leak) => `${leak.code}@${leak.path}`).join('，')}`, TypeError, { leaks });
  return data;
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = (v, at) => (isObj(v) ? v : bad(`${at} 必须是对象`));
const list = (v, at) => (v === undefined ? [] : Array.isArray(v) ? v : bad(`${at} 必须是数组`));
const text = (v, at) => (typeof v === 'string' && v !== '' ? v : bad(`${at} 必须是非空字符串`));
const flag = (v, at) => (v === undefined ? false : typeof v === 'boolean' ? v : bad(`${at} 必须是布尔值`));
const count = (v, at) => (Number.isSafeInteger(v) && v >= 0 ? v : bad(`${at} 必须是非负整数`, RangeError));
const level = (v, at) => (Number.isSafeInteger(v) && v >= 1 ? v : bad(`${at} 必须是不小于 1 的整数`, RangeError));
const number = (v, at) => (typeof v === 'number' ? v : bad(`${at} 必须是数`));
const amount = (v, at) => (typeof v === 'number' && v >= 0 ? v : bad(`${at} 必须是非负数`, RangeError));
const day = (v, at) => (isCalendarDate(v) ? v : bad(`${at} 必须是 YYYY-MM-DD 写法的日历日期`, RangeError));
const oneOf = (v, choices, at) => (choices.includes(v) ? v : bad(`${at} 只能是 ${choices.join(' / ')}`, RangeError));
const texts = (v, at) => [...new Set(list(v, at).map((item, i) => text(item, `${at}/${i}`)))];
function only(o, keys, at) {
  if (!Object.keys(o).every((key) => keys.includes(key))) bad(`${at} 只认这些键：${keys.join('、')}`);
  return o;
}
function unique(items, key, at) {
  if (new Set(items.map((item) => item[key])).size !== items.length) bad(`${at} 里有重复的 ${key}`);
  return items;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** 按等级升序、题号码点升序为隐藏题分配稳定匿名编号（供看板与套卷共用）。 */
export function buildHiddenIdMap(items) {
  const seen = new Map();
  for (const item of items) {
    const isHidden = item?.hidden === true || item?.visibility === 'hidden' || item?.flags?.hidden === true;
    const id = item?.questionId ?? item?.id;
    const level = item?.level;
    if (isHidden && typeof id === 'string' && Number.isInteger(level) && !seen.has(id)) {
      seen.set(id, { id, level });
    }
  }
  const sorted = [...seen.values()].sort((a, b) => a.level - b.level || cmp(a.id, b.id));
  const perLevel = new Map();
  const map = new Map();
  for (const { id, level } of sorted) {
    const seq = (perLevel.get(level) ?? 0) + 1;
    perLevel.set(level, seq);
    map.set(id, `hidden-L${level}-${seq}`);
  }
  return map;
}
const tupleKey = (...parts) => parts.map((p) => `${String(p).length}:${String(p)}`).join('|');
const div = (a, b) => (b ? a / b : null);
function mean(values) {
  if (!values.length) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Number.isFinite(sum) ? sum / values.length : values.reduce((acc, v) => acc + v / values.length, 0);
}
const tallyOf = (passed, total) => ({ passed, total, rate: div(passed, total) });
// 日历日期换成连续的天数（公历的整除算法，不经 Date，也就碰不到墙钟和时区）
function dayNumber(date) {
  const [year, month, d] = date.split('-').map(Number);
  const y = month <= 2 ? year - 1 : year;
  const yearOfEra = y - Math.floor(y / 400) * 400;
  const dayOfYear = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return Math.floor(y / 400) * 146097 + yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
}
function freezeOut(v) {
  if (typeof v === 'number' && !Number.isFinite(v)) bad('计算结果超出有限数范围', RangeError);
  if (v === null || typeof v !== 'object') return v;
  const out = Array.isArray(v)
    ? v.map(freezeOut)
    : Object.fromEntries(Object.entries(v).map(([k, item]) => [k, freezeOut(item)]));
  return Object.freeze(out);
}

/* ---------------- 读入 ---------------- */

function readQuestions(input) {
  return unique(list(input, '/questions').map((raw, i) => {
    const at = `/questions/${i}`;
    const q = obj(raw, at);
    const flags = q.flags === undefined ? emptyObj() : obj(q.flags, `${at}/flags`);
    const hidden = [flag(flags.hidden, `${at}/flags/hidden`), flag(q.hidden, `${at}/hidden`), q.visibility === 'hidden'].includes(true);
    const cal = q.calibration === undefined || q.calibration === null ? null : obj(q.calibration, `${at}/calibration`);
    return {
      id: text(q.id, `${at}/id`), level: level(q.level, `${at}/level`), hidden, given: true,
      expectedFail: [flag(flags.expectedFail, `${at}/flags/expectedFail`), flag(q.expectedFail, `${at}/expectedFail`)].includes(true),
      title: q.title === undefined ? null : text(q.title, `${at}/title`),
      needs: texts(q.needs, `${at}/needs`),
      calibration: cal && { version: count(cal.version, `${at}/calibration/version`), status: text(cal.status, `${at}/calibration/status`), updatedAt: cal.updatedAt === undefined ? null : day(cal.updatedAt, `${at}/calibration/updatedAt`) },
    };
  }), 'id', '/questions');
}

// 用显式时区折到同一秒，小数部分保留原精度。没有日期的旧结果排在有日期的结果前面。
function resultTime(value, at) {
  if (value === undefined) return { second: -Infinity, fraction: '' };
  const match = /^(\d{4}-\d\d-\d\d)T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d+))?(?:Z|([+-])([01]\d|2[0-3]):([0-5]\d))$/i.exec(text(value, at));
  if (!match || !isCalendarDate(match[1])) bad(`${at} 必须是带时区的 ISO 时间戳`, RangeError);
  const [, date, hour, minute, second, fraction = '', sign, offsetHour = 0, offsetMinute = 0] = match;
  const offset = (sign === '-' ? -1 : 1) * (offsetHour * 60 + Number(offsetMinute));
  return { second: dayNumber(date) * 86400 + hour * 3600 + (minute - offset) * 60 + Number(second), fraction: fraction.replace(/0+$/, '') };
}

function readResults(input) {
  return list(input, '/results').map((raw, i) => {
    const at = `/results/${i}`;
    const r = obj(raw, at);
    if (r.format !== undefined && r.format !== RESULT_FORMAT) bad(`${at}/format 不是 ${RESULT_FORMAT}`);
    const unsupported = flag(r.unsupported, `${at}/unsupported`) || r.status === UNSUPPORTED;
    const status = unsupported ? UNSUPPORTED : oneOf(r.status, SCORED, `${at}/status`);
    const judged = status === 'pass' || status === 'fail';
    const score = judged ? number(r.score, `${at}/score`) : 0;
    if (score < 0 || score > 1) bad(`${at}/score 要在 0 到 1 之间`, RangeError);
    if (!unsupported && r.pass !== undefined && r.pass !== (status === 'pass')) bad(`${at}/pass 和 status 对不上`);
    if (r.visibility !== undefined) oneOf(r.visibility, ['public', 'hidden'], `${at}/visibility`);
    const name = (v, key) => (v === undefined || v === null ? NO_NAME : text(v, `${at}/${key}`));
    return {
      questionId: text(r.questionId ?? r.id, `${at}/questionId`),
      level: r.level === undefined || r.level === null ? null : level(r.level, `${at}/level`),
      source: name(r.source, 'source'), model: name(r.model, 'model'), status, score,
      hidden: [r.visibility === 'hidden', flag(r.hidden, `${at}/hidden`)].includes(true),
      unsupported, expectedFail: flag(r.expectedFail, `${at}/expectedFail`),
      unmeasured: r.unmeasured === undefined ? 0 : count(r.unmeasured, `${at}/unmeasured`),
      createdAt: resultTime(r.createdAt, `${at}/createdAt`),
    };
  });
}

const cardStatus = (v, at) => (typeof v === 'string' && Object.hasOwn(CARD_STATUS, v) ? CARD_STATUS[v] : bad(`${at} 只能是 ${Object.keys(CARD_STATUS).join(' / ')}`, RangeError));

function readCards(input) {
  return unique(list(input, '/cards').map((raw, i) => {
    const at = `/cards/${i}`;
    const c = obj(raw, at);
    const livesIn = texts(c.livesIn, `${at}/livesIn`);
    if (!livesIn.length) bad(`${at}/livesIn 至少写一个落点`);
    let status, since;
    if (Array.isArray(c.status)) {
      // 卡文件的写法：逐环境一条。卡的状态取最高的那一级，起算日取到这一级最早的那天
      const entries = c.status.map((entry, n) => ({ status: cardStatus(obj(entry, `${at}/status/${n}`).level, `${at}/status/${n}/level`), date: day(entry.date, `${at}/status/${n}/date`) }));
      if (!entries.length) bad(`${at}/status 至少写一条`);
      status = STATUS_ORDER[Math.max(...entries.map((entry) => STATUS_ORDER.indexOf(entry.status)))];
      since = entries.filter((entry) => entry.status === status).map((entry) => entry.date).sort()[0];
    } else {
      status = cardStatus(c.status, `${at}/status`);
      const stamp = c.reproducedAt ?? c.statusUpdatedAt;
      since = stamp === undefined || stamp === null ? null : day(stamp, `${at}/reproducedAt`);
    }
    const ext = c.ext === undefined || c.ext === null ? emptyObj() : obj(c.ext, `${at}/ext`);
    // 候选卡（收获起草的）和注册表一个认法：ext 的 registry.candidate，或顶层 candidate
    if (flag(c.candidate, `${at}/candidate`) || (Object.hasOwn(ext, 'registry.candidate') && ext['registry.candidate'] === true)) status = 'candidate';
    return { id: text(c.id, `${at}/id`), category: text(c.category ?? c.kind, `${at}/kind`), livesIn, status, since, exams: texts(c.exams, `${at}/exams`) };
  }), 'id', '/cards');
}

function readCapabilities(input) {
  const caps = new Map();
  if (input === undefined) return caps;
  for (const [source, raw] of Object.entries(obj(input, '/sourceCapabilities'))) {
    const at = '/sourceCapabilities 的一项';
    const cap = only(obj(raw, at), ['unsupportedQuestions', 'unsupportedCards'], at);
    caps.set(source, { questions: new Set(texts(cap.unsupportedQuestions, `${at}/unsupportedQuestions`)), cards: new Set(texts(cap.unsupportedCards, `${at}/unsupportedCards`)) });
  }
  return caps;
}

function readJobs(input) {
  return unique(list(input, '/jobs').map((raw, i) => {
    const at = `/jobs/${i}`;
    const j = obj(raw, at);
    if (typeof j.basePass !== 'boolean') bad(`${at}/basePass 必须是布尔值`);
    return {
      jobId: text(j.jobId, `${at}/jobId`), basePass: j.basePass, interventions: count(j.interventions, `${at}/interventions`),
      // V8：亲手模式自选模板的片单列
      selfSelected: j.templateOrigin === 'self-selected' || (j.mode === 'hand' && j.selfSelectedTemplate === true),
      filmDurationSec: j.filmDurationSec === undefined ? null : amount(j.filmDurationSec, `${at}/filmDurationSec`),
    };
  }), 'jobId', '/jobs');
}

function readHistory(input, at) {
  return unique(list(input, at).map((raw, i) => {
    const where = `${at}/${i}`;
    const row = obj(raw, where);
    day(row.asOf, `${where}/asOf`);
    const counts = ['passed', 'scoredCells', 'unsupportedCells', 'cardsReproducedOrAbove', 'cardsVerifiedOrAbove', 'readOnlyPlaceholders', 'verifiedPacks', 'ablatedSwitches', 'expectedFailQuestions', 'staleReproducedCards'];
    const rates = ['overallMean', 'unattendedRate', 'wallSecPerFilmSec', 'priorsVerifiedRatio'];
    only(row, ['asOf', ...counts, ...rates, 'passRateByLevel', 'calibration', 'calibrationChanged'], where);
    for (const key of counts) if (Object.hasOwn(row, key)) count(row[key], `${where}/${key}`);
    for (const key of rates) if (Object.hasOwn(row, key) && row[key] !== null) amount(row[key], `${where}/${key}`);
    if (row.passRateByLevel !== undefined) {
      for (const [key, rate] of Object.entries(obj(row.passRateByLevel, where))) {
        if (!/^[1-9]\d*$/.test(key)) bad('历史通过率含有无效等级');
        if (rate !== null) amount(rate, where);
      }
    }
    if (row.calibrationChanged !== undefined) texts(row.calibrationChanged, where);
    for (const cal of list(row.calibration, where)) {
      only(obj(cal, where), ['questionId', 'status', 'version', 'updatedAt'], where);
      text(cal.questionId, where);
      text(cal.status, where);
      count(cal.version, where);
      if (cal.updatedAt !== undefined) day(cal.updatedAt, where);
    }
    return row;
  }), 'asOf', at);
}

function readHistoryIdentities(input) {
  const retiredHidden = [];
  const publicIds = new Set();
  const seenHidden = new Set();
  for (const [i, raw] of list(input, '/historyIdentities').entries()) {
    const at = `/historyIdentities/${i}`;
    const item = obj(raw, at);
    const id = text(item.questionId ?? item.id, `${at}/questionId`);
    const hidden = [flag(item.hidden, `${at}/hidden`), item.visibility === 'hidden'].includes(true);
    if (item.visibility !== undefined) oneOf(item.visibility, ['public', 'hidden'], `${at}/visibility`);
    if (hidden) {
      if (MASKED_HIDDEN_ID_RE.test(id)) continue;
      const lv = level(item.level, `${at}/level`);
      if (!seenHidden.has(id)) {
        seenHidden.add(id);
        retiredHidden.push({ id, level: lv, hidden: true });
      }
    } else {
      publicIds.add(id);
    }
  }
  return { retiredHidden, publicIds };
}

function extractIdentitiesFromBoardSnapshot(snapshot) {
  if (!isObj(snapshot) || !isObj(snapshot.matrix) || !Array.isArray(snapshot.matrix.rows)) return [];
  const out = [];
  for (const row of snapshot.matrix.rows) {
    if (!isObj(row) || typeof row.questionId !== 'string' || !row.questionId) continue;
    if (typeof row.hidden !== 'boolean') continue;
    if (row.hidden) {
      if (MASKED_HIDDEN_ID_RE.test(row.questionId)) continue;
      if (!Number.isSafeInteger(row.level) || row.level < 1) continue;
      out.push({ questionId: row.questionId, level: row.level, hidden: true });
    } else {
      out.push({ questionId: row.questionId, hidden: false });
    }
  }
  return out;
}

/* ---------------- 矩阵 ---------------- */

function buildMatrix({ asOf, questions, results, cards, caps, previous, maskHiddenIds = false, retiredHidden = [] }) {
  const byId = new Map(questions.map((q) => [q.id, { ...q, hasUnmeasured: false }]));
  for (const r of results) {
    const row = byId.get(r.questionId);
    if (row) {
      row.hidden ||= r.hidden;
      if (!row.given) row.expectedFail ||= r.expectedFail;
    } else if (r.level === null) bad('/results 里有一道题既没有题面、结果里也没有 level');
    else byId.set(r.questionId, { id: r.questionId, level: r.level, hidden: r.hidden, given: false, hasUnmeasured: false, expectedFail: r.expectedFail, title: null, needs: [], calibration: null });
  }
  const columns = [...new Map(results.map((r) => [tupleKey(r.source, r.model), { source: r.source, model: r.model }])).values()]
    .sort((a, b) => cmp(a.source, b.source) || cmp(a.model, b.model));
  // 同一格跑了几次：取 createdAt 最新的那次，时间一样取排在后面的
  const latest = new Map();
  for (const r of results) {
    const at = tupleKey(r.questionId, r.source, r.model);
    const seen = latest.get(at);
    const prior = seen?.pick.createdAt;
    const order = prior ? cmp(prior.second, r.createdAt.second) || cmp(prior.fraction, r.createdAt.fraction) : 0;
    latest.set(at, { runs: (seen?.runs ?? 0) + 1, pick: order > 0 ? seen.pick : r });
  }
  const cardById = new Map(cards.map((c) => [c.id, c]));
  // 帧源缺这道题要的能力：能力表点了名；或 needs 里有一张卡只落在别的帧源上（data、comp、bake 是跨帧源的落点）
  const lacks = (row, source) => {
    const cap = caps.get(source);
    return Boolean(cap?.questions.has(row.id)) || row.needs.some((need) => Boolean(cap?.cards.has(need))
      || (source !== NO_NAME && cardById.has(need) && cardById.get(need).livesIn.every((landing) => landing.startsWith('source:') && landing !== `source:${source}`)));
  };
  const stat = (cells) => {
    const scores = cells.filter((cell) => cell.kind === 'scored').map((cell) => cell.score);
    return { mean: mean(scores), scoredCells: scores.length };
  };
  const before = new Map((Array.isArray(previous?.calibration) ? previous.calibration : []).filter(isObj).map((c) => [c.questionId, c]));
  const calibrationChanges = [];

  const sorted = [...byId.values()].sort((a, b) => a.level - b.level || cmp(a.id, b.id));
  const hiddenIdMap = maskHiddenIds ? buildHiddenIdMap([...sorted, ...retiredHidden]) : null;
  const idMap = new Map();
  let hiddenSeq = 0;
  const rows = sorted.map((row) => {
    let publicId = row.id;
    let publicTitle = row.hidden ? `隐藏题 ${row.id}` : row.title;
    if (row.hidden && maskHiddenIds) {
      hiddenSeq += 1;
      publicId = hiddenIdMap.get(row.id);
      publicTitle = `隐藏题 #${hiddenSeq}`;
    }
    idMap.set(row.id, publicId);
    const cells = columns.map(({ source, model }) => {
      const hit = latest.get(tupleKey(row.id, source, model));
      const runCount = row.hidden ? {} : { runs: hit?.runs ?? 0 };
      if (hit?.pick.unsupported || lacks(row, source)) return { kind: UNSUPPORTED, status: UNSUPPORTED, pass: null, score: null, display: UNSUPPORTED_REASON, unsupportedReason: UNSUPPORTED_REASON, ...runCount };
      if (!hit) return { kind: 'unrun', status: 'unrun', pass: null, score: null, display: '未跑', ...runCount };
      const { status, score, unmeasured } = hit.pick;
      // 在公开投影前登记覆盖缺口，只认参与计分的最新结果。row 是内部的题目副本。
      if (unmeasured > 0) row.hasUnmeasured = true;
      return { kind: 'scored', status, pass: status === 'pass', score, display: String(Math.round(score * 1000) / 1000), ...(row.hidden ? {} : { unmeasured }), ...runCount };
    });
    const calibration = row.calibration && { version: row.calibration.version, status: row.calibration.status };
    const old = before.get(publicId) ?? before.get(row.id);
    const calibrationChanged = Boolean(calibration) && (row.calibration.updatedAt === asOf || (Boolean(old) && (old.version !== calibration.version || old.status !== calibration.status)));
    if (calibrationChanged) calibrationChanges.push({ questionId: publicId, ...calibration, previous: old ? { version: old.version ?? null, status: old.status ?? null } : null });
    const { mean: rowMean, scoredCells } = stat(cells);
    return {
      // 隐藏题只落总分和状态：题面、标题、needs、阻塞原因、逐项都不出；maskHiddenIds 开启时连原始题号一并掩码
      questionId: publicId, level: row.level, hidden: row.hidden, title: publicTitle,
      expectedFail: row.expectedFail || (!row.given && cells.some((cell) => cell.status === 'expected-fail')),
      calibration, calibrationChanged, cells, rowMean, scoredCells,
    };
  });

  const all = rows.flatMap((row) => row.cells);
  const group = (name) => [...new Set(columns.map((column) => column[name]))].sort(cmp)
    .map((value) => ({ [name]: value, ...stat(rows.flatMap((row) => row.cells.filter((_, i) => columns[i][name] === value))) }));
  const { mean: overallMean, scoredCells } = stat(all);
  return {
    sorted, idMap, hiddenIdMap, calibrationChanges,
    matrix: {
      unsupportedReason: UNSUPPORTED_REASON,
      columns: columns.map((column, i) => ({ ...column, ...stat(rows.map((row) => row.cells[i])) })),
      rows, sourceMeans: group('source'), modelMeans: group('model'), overallMean, scoredCells,
      unsupportedCells: all.filter((cell) => cell.kind === UNSUPPORTED).length,
      unrunCells: all.filter((cell) => cell.kind === 'unrun').length,
    },
  };
}

/* ---------------- 四个指标 ---------------- */

function passRateByLevel(rows) {
  const counts = new Map([1, 2, 3, 4, 5].map((n) => [n, [0, 0]]));
  for (const row of rows) {
    for (const cell of row.cells) {
      if (cell.kind !== 'scored') continue;   // 空格和没跑的不进分母；预期失败进分母、不进分子
      const pair = counts.get(row.level) ?? [0, 0];
      counts.set(row.level, [pair[0] + (cell.pass ? 1 : 0), pair[1] + 1]);
    }
  }
  return Object.fromEntries([...counts].sort(([a], [b]) => a - b).map(([n, [passed, total]]) => [n, tallyOf(passed, total)]));
}

function parityHeadroom(input) {
  if (input === undefined) return null;
  const items = list(input, '/parity').map((raw, i) => {
    const at = `/parity/${i}`;
    const p = obj(raw, at);
    // 余量是实测值离门限多远，正的在门限以内
    const margin = p.margin !== undefined ? number(p.margin, `${at}/margin`)
      : (oneOf(p.direction, ['at-least', 'at-most'], `${at}/direction`) === 'at-least' ? 1 : -1) * (number(p.value, `${at}/value`) - number(p.threshold, `${at}/threshold`));
    return { id: text(p.id, `${at}/id`), margin };
  }).sort((a, b) => a.margin - b.margin || cmp(a.id, b.id));
  return { count: items.length, minMargin: items.length ? items[0].margin : null, belowThreshold: items.filter((item) => item.margin < 0).length, items };
}

function energyRulers(input) {
  if (input === undefined) return null;
  const samples = new Map(RULERS.map((ruler) => [ruler, []]));
  list(input, '/energy').forEach((raw, i) => {
    const e = obj(raw, `/energy/${i}`);
    const ruler = oneOf(typeof e.metric === 'string' ? e.metric.replace(/^metric:/, '') : e.metric, RULERS, `/energy/${i}/metric`);
    samples.get(ruler).push(amount(e.value, `/energy/${i}/value`));
  });
  // 三把尺子都是越小越好，最差的是最大的那个读数
  return Object.fromEntries([...samples].map(([ruler, values]) => [ruler, values.length ? { samples: values.length, mean: mean(values), worst: values.reduce((a, b) => Math.max(a, b)) } : null]));
}

function blindPick(input) {
  if (input === undefined) return null;
  const n = { win: 0, tie: 0, loss: 0 };
  list(input, '/blindPicks').forEach((raw, i) => { n[oneOf(obj(raw, `/blindPicks/${i}`).outcome, ['win', 'tie', 'loss'], `/blindPicks/${i}/outcome`)] += 1; });
  const total = n.win + n.tie + n.loss;
  return { wins: n.win, ties: n.tie, losses: n.loss, winsOrTies: n.win + n.tie, total, rate: div(n.win + n.tie, total) };
}

function unattended(jobs) {
  const of = (some) => {
    const succeeded = some.filter((job) => job.basePass && job.interventions === 0).length;
    return { succeeded, total: some.length, rate: div(succeeded, some.length) };
  };
  return { ...of(jobs.filter((job) => !job.selfSelected)), selfSelected: of(jobs.filter((job) => job.selfSelected)) };
}

function speedAndCost(input, jobs) {
  const rows = list(input, '/ledger');
  let totals;
  // 六维成本的校验和合计用 A15 自己的口径
  try { totals = summarizeJobLedger(rows); } catch (error) { bad(`/ledger ${typeof error?.message === 'string' ? error.message : '有无效的账本记录'}`, RangeError); }
  // 账本行没有成片时长：从作业记录的 filmDurationSec 取，行里自己带了也认（作业记录优先）
  const film = new Map(jobs.filter((job) => job.filmDurationSec !== null).map((job) => [job.jobId, job.filmDurationSec]));
  const fromJobs = new Set(film.keys());
  const byJob = new Map();
  rows.forEach((row, i) => {
    const jobId = text(row.jobId, `/ledger/${i}/jobId`);
    const seconds = row.filmDurationSec === undefined ? null : amount(row.filmDurationSec, `/ledger/${i}/filmDurationSec`);
    if (seconds !== null && !fromJobs.has(jobId)) film.set(jobId, seconds);
    const job = byJob.get(jobId) ?? { rows: [], succeeded: false };
    job.rows.push(row);
    job.succeeded ||= row.status === 'succeeded';
    byJob.set(jobId, job);
  });
  // 出了成片的作业：有成功的一轮、成片时长大于 0。它的每一轮（失败的也算）都摊在这部片头上
  const filmJobs = [...byJob].filter(([jobId, job]) => job.succeeded && film.get(jobId) > 0);
  const filmRows = filmJobs.flatMap(([, job]) => job.rows);
  const filmSeconds = filmJobs.reduce((sum, [jobId]) => sum + film.get(jobId), 0);
  const per = (pick) => div(filmRows.reduce((sum, row) => sum + pick(row), 0), filmSeconds);
  return {
    filmJobs: filmJobs.length, filmSeconds,
    wallSecPerFilmSec: per((row) => row.wallMs / 1000),
    gpuSecPerFilmSec: per((row) => row.gpuSeconds),
    tokensPerFilmSec: per((row) => row.totalTokens),
    tokensByTierPerFilmSec: filmSeconds ? Object.fromEntries(Object.keys(totals.tokensByTier).map((tier) => [tier, per((row) => row.tokensByTier[tier])])) : null,
    renderedPerDelivered: div(totals.renderedFrames, totals.deliveredFrames),
    meanRounds: div(rows.length, byJob.size),   // 账本一轮一行
    gpuIsLowerBound: totals.gpuUnknownRows > 0,
    totals,
  };
}

/** 一栏通过数：给逐条的 [{ pass }]，或已经数好的 { passed, total }；没给是 not-run。 */
function tally(input, at) {
  if (input === undefined) return { ...tallyOf(0, 0), status: 'not-run' };
  if (Array.isArray(input)) return tallyOf(input.filter((raw, i) => { const { pass } = obj(raw, `${at}/${i}`); return typeof pass === 'boolean' ? pass : bad(`${at}/${i}/pass 必须是布尔值`); }).length, input.length);
  const t = only(obj(input, at), ['passed', 'total'], at);
  if (count(t.passed, `${at}/passed`) > count(t.total, `${at}/total`)) bad(`${at} 的 passed 不能超过 total`, RangeError);
  return tallyOf(t.passed, t.total);
}

const NIGHTLY_HASH_STATUSES = [...NIGHTLY_HASH_ENUM];
const NIGHTLY_TOLERANCE_STATUSES = [...NIGHTLY_TOL_ENUM];
const NIGHTLY_POLICY_MODES = [...NIGHTLY_POLICY_ENUM];
const NIGHTLY_COVERAGE_MODES = [...NIGHTLY_COVERAGE_MODE_ENUM];
const NIGHTLY_WORK_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const NIGHTLY_STATUS_LABEL = Object.freeze(Object.assign(emptyObj(), { pass: '通过', fail: '红灯', 'not-applicable': '不适用', 'not-run': '未跑' }));

/** 校验并归一每日夜间重建结果（接入看板「可控与可复现」栏，100% 向后兼容）。 */
function readNightlyRebuild(input, at = '/nightlyRebuild') {
  if (input === undefined) return null;
  const n = only(
    obj(input, at),
    ['ok', 'date', 'recordedAt', 'reportPath', 'coverage', 'hashStatus', 'toleranceStatus', 'wallMs', 'budgetMaxWallSec', 'budgetUtilizationRatio', 'withinBudget', 'deadlineTriggered'],
    at,
  );
  if (typeof n.ok !== 'boolean') bad(`${at}/ok 必须是布尔值`);
  const date = n.date === undefined ? null : day(n.date, `${at}/date`);
  const recordedAt = text(n.recordedAt, `${at}/recordedAt`);
  resultTime(recordedAt, `${at}/recordedAt`);
  const reportPath = text(n.reportPath, `${at}/reportPath`);
  if (!isSafeRepoRelativePath(reportPath)) {
    bad(`${at}/reportPath 必须是公开安全的仓库相对路径`);
  }
  const cov = only(
    obj(n.coverage, `${at}/coverage`),
    ['mode', 'totalWorks', 'coveredWorks', 'nextDayWorks', 'passedWorks', 'splitHalfActive', 'policyMode'],
    `${at}/coverage`,
  );
  const totalWorks = count(cov.totalWorks, `${at}/coverage/totalWorks`);
  const coveredWorks = texts(cov.coveredWorks, `${at}/coverage/coveredWorks`);
  const nextDayWorks = cov.nextDayWorks === undefined ? [] : texts(cov.nextDayWorks, `${at}/coverage/nextDayWorks`);
  if (!coveredWorks.every((w) => NIGHTLY_WORK_ID_RE.test(w))) bad(`${at}/coverage/coveredWorks 只能包含小写作品标识`);
  if (!nextDayWorks.every((w) => NIGHTLY_WORK_ID_RE.test(w))) bad(`${at}/coverage/nextDayWorks 只能包含小写作品标识`);
  const passedWorks = count(cov.passedWorks, `${at}/coverage/passedWorks`);
  const splitHalfActive = flag(cov.splitHalfActive, `${at}/coverage/splitHalfActive`);
  const policyMode = cov.policyMode === undefined
    ? 'alternate-half-nightly'
    : oneOf(cov.policyMode, NIGHTLY_POLICY_MODES, `${at}/coverage/policyMode`);
  const mode = cov.mode === undefined
    ? (splitHalfActive ? 'split-half' : 'full')
    : oneOf(cov.mode, NIGHTLY_COVERAGE_MODES, `${at}/coverage/mode`);
  if (mode === 'split-half' && !splitHalfActive) bad(`${at}/coverage/mode 为 split-half 时 splitHalfActive 必须为 true`, RangeError);
  if (mode === 'full' && splitHalfActive) bad(`${at}/coverage/mode 为 full 时 splitHalfActive 必须为 false`, RangeError);
  if (passedWorks > coveredWorks.length) bad(`${at}/coverage/passedWorks 不能超过 coveredWorks 数量`, RangeError);
  if (coveredWorks.length + nextDayWorks.length > totalWorks) bad(`${at}/coverage 覆盖集与次日待跑集之和不能超过 totalWorks`, RangeError);
  if (coveredWorks.some((w) => nextDayWorks.includes(w))) bad(`${at}/coverage 覆盖集与次日待跑集不得重叠`, RangeError);
  const hashStatus = oneOf(n.hashStatus, NIGHTLY_HASH_STATUSES, `${at}/hashStatus`);
  const toleranceStatus = oneOf(n.toleranceStatus, NIGHTLY_TOLERANCE_STATUSES, `${at}/toleranceStatus`);
  if (mode === 'probe-only' && (splitHalfActive || totalWorks !== 0 || coveredWorks.length !== 0 || nextDayWorks.length !== 0 || passedWorks !== 0 || toleranceStatus !== 'not-run')) {
    bad(`${at}/coverage/mode 为 probe-only 时不得带有已发布作品或容差门状态`, RangeError);
  }
  const wallMs = amount(n.wallMs, `${at}/wallMs`);
  const budgetMaxWallSec = amount(n.budgetMaxWallSec, `${at}/budgetMaxWallSec`);
  if (!(budgetMaxWallSec > 0)) bad(`${at}/budgetMaxWallSec 必须大于 0`, RangeError);
  const expectedRatio = wallMs / (budgetMaxWallSec * 1000);
  const budgetUtilizationRatio = n.budgetUtilizationRatio === undefined ? Math.round(expectedRatio * 1e6) / 1e6 : amount(n.budgetUtilizationRatio, `${at}/budgetUtilizationRatio`);
  if (Math.abs(budgetUtilizationRatio - expectedRatio) > 1e-3) {
    bad(`${at}/budgetUtilizationRatio 与 wallMs / (budgetMaxWallSec * 1000) 不一致`, RangeError);
  }
  const deadlineTriggered = n.deadlineTriggered === undefined ? false : (typeof n.deadlineTriggered === 'boolean' ? n.deadlineTriggered : bad(`${at}/deadlineTriggered 必须是布尔值`));
  const expectedWithin = !deadlineTriggered && wallMs <= budgetMaxWallSec * 1000;
  const withinBudget = n.withinBudget === undefined ? expectedWithin : (typeof n.withinBudget === 'boolean' ? n.withinBudget : bad(`${at}/withinBudget 必须是布尔值`));
  if (withinBudget !== expectedWithin) bad(`${at}/withinBudget 与耗时/截止状态及预算上限不一致`, RangeError);
  if (
    n.ok === true
    && (
      deadlineTriggered
      || !withinBudget
      || hashStatus !== 'pass'
      || (mode === 'probe-only'
        ? toleranceStatus !== 'not-run'
        : (
          totalWorks < 1
          || coveredWorks.length < 1
          || passedWorks < coveredWorks.length
          || (toleranceStatus !== 'pass' && toleranceStatus !== 'not-applicable')
          || (mode === 'full' && (coveredWorks.length !== totalWorks || nextDayWorks.length !== 0))
          || (mode === 'split-half' && totalWorks > 1 && (nextDayWorks.length === 0 || coveredWorks.length + nextDayWorks.length !== totalWorks))
        ))
    )
  ) {
    bad(`${at}/ok 为 true 但覆盖模式/作品数或哈希/容差/截止/预算状态未通过`, RangeError);
  }
  return {
    ok: n.ok,
    ...(date ? { date } : {}),
    recordedAt,
    reportPath,
    coverage: { mode, totalWorks, coveredWorks, nextDayWorks, passedWorks, splitHalfActive, policyMode },
    hashStatus,
    toleranceStatus,
    wallMs,
    budgetMaxWallSec,
    budgetUtilizationRatio,
    withinBudget,
    deadlineTriggered,
  };
}

const dailyPlan = (impl, verify, integrate, buffer) => ({ impl, verify, integrate, buffer });
const DAY_TYPE_PLANS = {
  'contract-day': dailyPlan(360, 480, 300, 60),
  'sprint-day': dailyPlan(720, 300, 120, 60),
  'regular-a': dailyPlan(600, 420, 120, 60),
  'exam-day': dailyPlan(300, 720, 120, 60),
  'regular-b': dailyPlan(564, 480, 96, 60),
  'regular-c': dailyPlan(540, 504, 96, 60),
  'closeout-day': dailyPlan(240, 720, 180, 60),
  'core-sprint': { coreTrack: 1500 },
};
const budgetPlan = (dayType, at) => DAY_TYPE_PLANS[oneOf(dayType, Object.keys(DAY_TYPE_PLANS), `${at}/dayType`)];

function budgetTokens(value, at) {
  const tokens = Number(amount(value, at).toFixed(4).replace('.', ''));
  if (!Number.isSafeInteger(tokens) || tokens / 10_000 !== value) bad(`${at} 必须能精确表示为整数 token`);
  return tokens;
}

// buildBoard 和 checkBoard 均先经 intake，只在普通数据副本上验证派生量。
function readGovernance(raw, at) {
  const keys = ['breakingChanges', 'alignmentCommits', 'usageBudget', 'capability', 'boardRejectionCorrelation'];
  const g = only(obj(raw, at), keys, at);
  const section = (key, names) => only(obj(g[key], `${at}/${key}`), names, `${at}/${key}`);
  const b = section('breakingChanges', ['count', 'threshold', 'limitExceeded']);
  count(b.count, `${at}/breakingChanges/count`);
  count(b.threshold, `${at}/breakingChanges/threshold`);
  if (b.limitExceeded !== (b.count > b.threshold)) bad(`${at} 的变更次数与超限状态不一致`);

  const a = section('alignmentCommits', ['alignmentCount', 'totalCount', 'ratio', 'threshold', 'fanoutPaused']);
  count(a.alignmentCount, `${at}/alignmentCount`);
  count(a.totalCount, `${at}/totalCount`);
  if (a.alignmentCount > a.totalCount || amount(a.threshold, `${at}/threshold`) > 1
    || a.ratio !== (a.totalCount ? a.alignmentCount / a.totalCount : 0)
    || a.fanoutPaused !== (a.ratio > a.threshold)) bad(`${at} 的对齐提交计数、占比或暂停状态不一致`);

  if (g.usageBudget !== null) {
    const u = section('usageBudget', ['dayType', 'totalPlanned', 'totalActual', 'knownSpent', 'remainingRatio', 'autoMetered', 'reserveWarning', 'overBudget']);
    const plan = budgetPlan(u.dayType, at);
    if (u.totalPlanned !== Object.values(plan).reduce((sum, n) => sum + n, 0)) bad(`${at} 的日类型与计划预算不符`);
    const actual = u.totalActual === null ? null : amount(u.totalActual, `${at}/totalActual`);
    // 旧摘要缺少已知实耗下限，只有总实耗可作依据。
    const known = Object.hasOwn(u, 'knownSpent') ? u.knownSpent : actual ?? 0;
    const spentTokens = budgetTokens(known, at), plannedTokens = u.totalPlanned * 10_000;
    const remaining = plannedTokens - spentTokens;
    if (typeof u.autoMetered !== 'boolean' || (actual === null && u.autoMetered)
      || (actual !== null && actual !== known)
      || u.remainingRatio !== (actual === null ? null : remaining / plannedTokens)
      || u.reserveWarning !== (remaining < 0 || remaining * 100 < plannedTokens * 15)
      || u.overBudget !== (spentTokens > plannedTokens)) bad(`${at} 的日预算余量或收尾状态不一致`);
  }

  const c = section('capability', ['windowDays', 'observedDays', 'deltaPassed', 'newPassingCount', 'status', 'stalledWeek', 'stopNonCapabilityItems']);
  level(c.windowDays, `${at}/windowDays`);
  count(c.observedDays, `${at}/observedDays`);
  count(c.deltaPassed, `${at}/deltaPassed`);
  const newPassingCount = Object.hasOwn(c, 'newPassingCount') ? count(c.newPassingCount, `${at}/newPassingCount`) : 0;
  const inconclusive = c.status === 'inconclusive';
  const stalled = !inconclusive && c.observedDays === c.windowDays && c.deltaPassed === 0 && newPassingCount === 0;
  if (c.observedDays > c.windowDays || (c.observedDays < 2 && (c.deltaPassed !== 0 || newPassingCount !== 0))
    || (Object.hasOwn(c, 'status') && (!inconclusive || c.observedDays < 2 || c.deltaPassed !== 0 || newPassingCount !== 0))
    || c.stalledWeek !== stalled || c.stopNonCapabilityItems !== stalled) bad(`${at} 的能力窗口或停滞状态不一致`);

  const r = section('boardRejectionCorrelation', ['sampleCount', 'pearsonR', 'status']);
  count(r.sampleCount, `${at}/sampleCount`);
  if (r.pearsonR === null ? r.status !== 'insufficient-data'
    : r.status !== 'computed' || r.sampleCount < 3 || typeof r.pearsonR !== 'number'
      || Math.abs(r.pearsonR) > 1 || Number(r.pearsonR.toFixed(6)) !== r.pearsonR) bad(`${at} 的相关系数或样本状态不一致`);
  return g;
}

/* ---------------- 整合进度与反向指标 ---------------- */

const atLeast = (status, floor) => STATUS_ORDER.indexOf(status) >= STATUS_ORDER.indexOf(floor);

function cardProgress(cards) {
  const byStatus = Object.fromEntries(STATUS_ORDER.map((status) => [status, cards.filter((card) => card.status === status).length]));
  const cells = new Map();
  // 一张卡有几个落点就在几格里各数一次
  for (const card of cards) {
    for (const landing of card.livesIn) {
      const k = tupleKey(card.category, landing, card.status);
      cells.set(k, { category: card.category, livesIn: landing, status: card.status, count: (cells.get(k)?.count ?? 0) + 1 });
    }
  }
  const from = (floor) => cards.filter((card) => atLeast(card.status, floor)).length;
  return {
    total: cards.length,
    // 「只读过」的占位卡和候选卡单独数，不进下面三个数
    readOnlyPlaceholders: byStatus['read-only'], candidates: byStatus.candidate,
    reproducedOrAbove: from('reproduced'), verifiedOrAbove: from('verified'), productionProven: byStatus['production-proven'],
    byStatus,
    distribution: [...cells.values()]
      .sort((a, b) => cmp(a.category, b.category) || cmp(a.livesIn, b.livesIn) || cmp(a.status, b.status)),
  };
}

function examCoverage(sorted, rows, cards) {
  const verified = new Set(cards.filter((card) => atLeast(card.status, 'verified')).map((card) => card.id));
  const formal = cards.filter((card) => atLeast(card.status, 'reproduced'));
  const without = formal.filter((card) => !card.exams.length).map((card) => card.id).sort(cmp);
  const byLevel = new Map();
  const notScorable = [];
  sorted.forEach((q, i) => {
    if (!q.given) return;
    // 可判分：没登记成预期失败，判过分的格里也没有缺量测器的项
    const reason = rows[i].expectedFail ? 'expected-fail' : q.hasUnmeasured ? 'unmeasured' : null;
    const at = byLevel.get(q.level) ?? { total: 0, scorable: 0 };
    byLevel.set(q.level, { total: at.total + 1, scorable: at.scorable + (reason ? 0 : 1) });
    if (reason && !q.hidden) notScorable.push({ questionId: q.id, reason });
  });
  const levels = [...byLevel.values()];
  return {
    perQuestion: sorted.filter((q) => q.given && !q.hidden).map((q) => {
      const notVerified = q.needs.filter((need) => !verified.has(need)).sort(cmp);
      const ok = q.needs.length - notVerified.length;
      return { questionId: q.id, level: q.level, needs: q.needs.length, verified: ok, ratio: div(ok, q.needs.length), ...(q.needs.length ? {} : { noCardNeeds: true }), notVerified };
    }),
    cardsWithExam: { withExam: formal.length - without.length, total: formal.length, ratio: div(formal.length - without.length, formal.length), without },
    scorableQuestions: {
      total: levels.reduce((sum, at) => sum + at.total, 0), scorable: levels.reduce((sum, at) => sum + at.scorable, 0),
      byLevel: Object.fromEntries([...byLevel].sort(([a], [b]) => a - b)), notScorable,
    },
  };
}

function priorsVerified(input) {
  const details = new Map();
  list(input, '/priors').forEach((raw, i) => {
    const item = obj(raw, `/priors/${i}`);
    // 每项是一张先验表（priors/0.1，带 entries）或一条先验
    (Object.hasOwn(item, 'entries') ? list(item.entries, `/priors/${i}/entries`) : [item]).forEach((entry, n) => {
      const at = `/priors/${i} 的第 ${n + 1} 条`;
      if (typeof obj(entry, at).verifiedInOurStack !== 'boolean') bad(`${at} 的 verifiedInOurStack 必须是布尔值`);
      // 和 C9 的 stats() 一个口径：汇总行（带 summaryOf）不数；同一个 id 只数一次
      if (!Object.hasOwn(entry, 'summaryOf')) details.set(text(entry.id, `${at} 的 id`), entry.verifiedInOurStack);
    });
  });
  const verifiedCount = [...details.values()].filter(Boolean).length;
  return { verifiedCount, detailCount: details.size, baselineTotal: TOTAL_PRIORS_BASELINE, ratio: verifiedCount / TOTAL_PRIORS_BASELINE };
}

function packParity(input) {
  const p = input === undefined ? emptyObj() : only(obj(input, '/packParity'), ['verifiedPacks', 'totalPacks', 'ablatedSwitches', 'totalSwitches'], '/packParity');
  const pair = (doneKey, totalKey, fixed) => {
    if (p[totalKey] !== undefined && count(p[totalKey], `/packParity/${totalKey}`) !== fixed) bad(`/packParity/${totalKey} 固定为 ${fixed}`, RangeError);
    const done = p[doneKey] === undefined ? 0 : count(p[doneKey], `/packParity/${doneKey}`);
    return done > fixed ? bad(`/packParity/${doneKey} 不能超过 ${fixed}`, RangeError) : done;
  };
  const verifiedPacks = pair('verifiedPacks', 'totalPacks', TOTAL_PACKS);
  const ablatedSwitches = pair('ablatedSwitches', 'totalSwitches', TOTAL_SWITCHES);
  return { verifiedPacks, totalPacks: TOTAL_PACKS, packRatio: verifiedPacks / TOTAL_PACKS, ablatedSwitches, totalSwitches: TOTAL_SWITCHES, switchRatio: ablatedSwitches / TOTAL_SWITCHES };
}

function harvest(input) {
  const keys = ['drafted', 'promoted', 'archived', 'reproducedPromotions'];
  const h = input === undefined ? emptyObj() : only(obj(input, '/harvest'), keys, '/harvest');
  return Object.fromEntries(keys.map((key) => [key, h[key] === undefined ? 0 : count(h[key], `/harvest/${key}`)]));
}

function staleReproducedCards(cards, asOf) {
  // 只数停在「复现过」的：只读过的占位卡和候选卡不是欠账；没写日期的算不了，单独列出来
  const stuck = cards.filter((card) => card.status === 'reproduced');
  const ids = stuck.filter((card) => card.since !== null && dayNumber(asOf) - dayNumber(card.since) > STALE_DAYS).map((card) => card.id).sort(cmp);
  return { count: ids.length, thresholdDays: STALE_DAYS, ids, undated: stuck.filter((card) => card.since === null).map((card) => card.id).sort(cmp) };
}

/** B11 第 5 步原话账本自然周重复打回率指标（computeWeeklyRejectionStats 产出的 scoreboardMetric）。 */
function readScoreboardMetric(input, at = '/scoreboardMetric') {
  if (input === undefined) return null;
  const m = only(obj(input, at), ['firstTimeCount', 'repeatCount', 'total', 'repeatRate', 'weekStart', 'weekEnd'], at);
  const total = count(m.total, `${at}/total`);
  const repeatCount = count(m.repeatCount, `${at}/repeatCount`);
  const firstTimeCount = count(m.firstTimeCount, `${at}/firstTimeCount`);
  if (repeatCount > total) bad(`${at} 的 repeatCount 不能超过 total`, RangeError);
  if (firstTimeCount + repeatCount !== total) bad(`${at} 的 firstTimeCount + repeatCount 必须等于 total`, RangeError);
  let repeatRate;
  if (total === 0) {
    if (m.repeatRate !== undefined && m.repeatRate !== null) bad(`${at}/repeatRate 在 total 为 0 时必须是 null`, RangeError);
    repeatRate = null;
  } else {
    const expected = repeatCount / total;
    if (m.repeatRate !== undefined) {
      if (m.repeatRate === null) bad(`${at}/repeatRate 在 total 大于 0 时不能为 null`, RangeError);
      const given = amount(m.repeatRate, `${at}/repeatRate`);
      if (given > 1) bad(`${at}/repeatRate 不能超过 1`, RangeError);
      if (Math.abs(given - expected) > 1e-9) bad(`${at}/repeatRate 与 repeatCount / total 不一致`, RangeError);
    }
    repeatRate = expected;
  }
  const weekStart = m.weekStart === undefined ? undefined : day(m.weekStart, `${at}/weekStart`);
  const weekEnd = m.weekEnd === undefined ? undefined : day(m.weekEnd, `${at}/weekEnd`);
  if (weekStart !== undefined && weekEnd !== undefined && weekStart > weekEnd) {
    bad(`${at}/weekStart 不能晚于 weekEnd`, RangeError);
  }
  return {
    firstTimeCount,
    repeatCount,
    total,
    repeatRate,
    ...(weekStart !== undefined ? { weekStart } : {}),
    ...(weekEnd !== undefined ? { weekEnd } : {}),
  };
}

/** O12：按四类片型统计核心出帧占比；唯一真相源是逐帧宿主元数据 frame.source.renderer === 'core'，不采信作业自报。 */
function readFrameMeta(input) {
  const counts = new Map(FILM_TYPES.map(({ id }) => [id, { coreFrames: 0, totalFrames: 0 }]));
  const countFrame = (frameRaw, fAt, bucket) => {
    const frame = obj(frameRaw, fAt);
    const source = obj(frame.source, `${fAt}/source`);
    const renderer = oneOf(source.renderer, ALLOWED_RENDERERS, `${fAt}/source/renderer`);
    bucket.totalFrames += 1;
    if (renderer === 'core') bucket.coreFrames += 1;
  };
  list(input, '/frameMeta').forEach((raw, i) => {
    const at = `/frameMeta/${i}`;
    const item = obj(raw, at);
    const filmType = oneOf(item.filmType, FILM_TYPE_IDS, `${at}/filmType`);
    if (item.filmId !== undefined) text(item.filmId, `${at}/filmId`);
    const bucket = counts.get(filmType);
    if (Object.hasOwn(item, 'frames')) {
      if (!Array.isArray(item.frames)) bad(`${at}/frames 必须是数组`);
      item.frames.forEach((frameRaw, j) => countFrame(frameRaw, `${at}/frames/${j}`, bucket));
    } else if (Object.hasOwn(item, 'source')) {
      countFrame(item, at, bucket);
    } else {
      bad(`${at}/frames 必须是数组`);
    }
  });
  let totalCore = 0;
  let totalAll = 0;
  const byFilmType = Object.fromEntries(FILM_TYPES.map(({ id, label: typeLabel }) => {
    const { coreFrames, totalFrames } = counts.get(id);
    totalCore += coreFrames;
    totalAll += totalFrames;
    return [id, { label: typeLabel, coreFrames, totalFrames, rate: totalFrames ? coreFrames / totalFrames : 0 }];
  }));
  return {
    overall: { coreFrames: totalCore, totalFrames: totalAll, rate: totalAll ? totalCore / totalAll : 0 },
    byFilmType,
  };
}

/** 校验看板快照上的 coreFrameShare 结构与计数一致性（供 checkBoard / renderBoardHtml 复核）。 */
function readCoreFrameShare(input, at = '看板的 coreFrameShare') {
  const c = only(obj(input, at), ['overall', 'byFilmType'], at);
  const checkEntry = (raw, where, expectedLabel) => {
    const allowed = expectedLabel === undefined ? ['coreFrames', 'totalFrames', 'rate'] : ['label', 'coreFrames', 'totalFrames', 'rate'];
    const e = only(obj(raw, where), allowed, where);
    if (expectedLabel !== undefined && text(e.label, `${where}/label`) !== expectedLabel) {
      bad(`${where}/label 必须是 ${expectedLabel}`);
    }
    const coreFrames = count(e.coreFrames, `${where}/coreFrames`);
    const totalFrames = count(e.totalFrames, `${where}/totalFrames`);
    if (coreFrames > totalFrames) bad(`${where} 的 coreFrames 不能超过 totalFrames`, RangeError);
    const expectedRate = totalFrames ? coreFrames / totalFrames : 0;
    const givenRate = amount(e.rate, `${where}/rate`);
    if (givenRate > 1) bad(`${where}/rate 不能超过 1`, RangeError);
    if (Math.abs(givenRate - expectedRate) > 1e-9) bad(`${where}/rate 与 coreFrames / totalFrames 不一致`, RangeError);
    return expectedLabel === undefined
      ? { coreFrames, totalFrames, rate: expectedRate }
      : { label: expectedLabel, coreFrames, totalFrames, rate: expectedRate };
  };
  const byRaw = only(obj(c.byFilmType, `${at}/byFilmType`), FILM_TYPE_IDS, `${at}/byFilmType`);
  let sumCore = 0;
  let sumTotal = 0;
  const byFilmType = Object.fromEntries(FILM_TYPES.map(({ id, label: typeLabel }) => {
    const entry = checkEntry(byRaw[id], `${at}/byFilmType/${id}`, typeLabel);
    sumCore += entry.coreFrames;
    sumTotal += entry.totalFrames;
    return [id, entry];
  }));
  const overall = checkEntry(c.overall, `${at}/overall`);
  if (overall.coreFrames !== sumCore || overall.totalFrames !== sumTotal) {
    bad(`${at}/overall 与 byFilmType 合计不一致`, RangeError);
  }
  return { overall, byFilmType };
}

const nonBlank = (v, at) => (typeof v === 'string' && v.trim() !== '' ? v : bad(`${at} 必须是非空字符串`));
const posNumber = (v, at) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : bad(`${at} 必须是正数`, RangeError));
const posInt = (v, at) => (Number.isSafeInteger(v) && v >= 1 ? v : bad(`${at} 必须是正整数`, RangeError));
const ladderLevel = (v, at) => (Number.isSafeInteger(v) && v >= 1 && v <= CORE_VS_CYCLES_MAX_LEVEL
  ? v
  : bad(`${at} 必须是 1 到 ${CORE_VS_CYCLES_MAX_LEVEL} 的整数`, RangeError));

function parseCoreVsCyclesSpeed(raw, at, allowComputed = false) {
  const keys = allowComputed
    ? ['coreMs', 'cyclesMs', 'speedRatio', 'coreOverCyclesRatio', 'gpu', 'samples', 'resolution']
    : ['coreMs', 'cyclesMs', 'gpu', 'samples', 'resolution'];
  const s = only(obj(raw, at), keys, at);
  const coreMs = posNumber(s.coreMs, `${at}/coreMs`);
  const cyclesMs = posNumber(s.cyclesMs, `${at}/cyclesMs`);
  const gpu = nonBlank(s.gpu, `${at}/gpu`);
  const samples = posInt(s.samples, `${at}/samples`);
  if (!Array.isArray(s.resolution) || s.resolution.length !== 2) {
    bad(`${at}/resolution 必须是 [正整数宽, 正整数高]`, RangeError);
  }
  const width = posInt(s.resolution[0], `${at}/resolution/0`);
  const height = posInt(s.resolution[1], `${at}/resolution/1`);
  const speedRatio = cyclesMs / coreMs;
  const coreOverCyclesRatio = coreMs / cyclesMs;
  if (!Number.isFinite(speedRatio) || speedRatio <= 0 || !Number.isFinite(coreOverCyclesRatio) || coreOverCyclesRatio <= 0) {
    bad(`${at} 的速度比超出有效正数范围`, RangeError);
  }
  if (allowComputed) {
    const givenSpeed = posNumber(s.speedRatio, `${at}/speedRatio`);
    const givenCoreOver = posNumber(s.coreOverCyclesRatio, `${at}/coreOverCyclesRatio`);
    if (Math.abs(givenSpeed - speedRatio) > 1e-9 * Math.max(1, speedRatio)) {
      bad(`${at}/speedRatio 与 cyclesMs / coreMs 不一致`, RangeError);
    }
    if (Math.abs(givenCoreOver - coreOverCyclesRatio) > 1e-9 * Math.max(1, coreOverCyclesRatio)) {
      bad(`${at}/coreOverCyclesRatio 与 coreMs / cyclesMs 不一致`, RangeError);
    }
  }
  return { coreMs, cyclesMs, speedRatio, coreOverCyclesRatio, gpu, samples, resolution: [width, height] };
}

/** 每帧打包（建场景、整理三角形、传上显卡含加速结构）的毫秒数，按显卡一行：[{ gpu, msPerFrame, frames, resolution }]（原样次序）。 */
function parseCoreVsCyclesPack(raw, at) {
  if (!Array.isArray(raw) || raw.length === 0) bad(`${at} 必须是非空数组`);
  const rows = raw.map((r, i) => {
    const pAt = `${at}/${i}`;
    const p = only(obj(r, pAt), ['gpu', 'msPerFrame', 'frames', 'resolution'], pAt);
    if (!Array.isArray(p.resolution) || p.resolution.length !== 2) bad(`${pAt}/resolution 必须是 [正整数宽, 正整数高]`, RangeError);
    return { gpu: nonBlank(p.gpu, `${pAt}/gpu`), msPerFrame: posNumber(p.msPerFrame, `${pAt}/msPerFrame`), frames: posInt(p.frames, `${pAt}/frames`), resolution: [posInt(p.resolution[0], `${pAt}/resolution/0`), posInt(p.resolution[1], `${pAt}/resolution/1`)] };
  });
  return rows;
}

const samePack = (a, b) => a.msPerFrame === b.msPerFrame && a.frames === b.frames && a.resolution[0] === b.resolution[0] && a.resolution[1] === b.resolution[1];

function sameSpeed(a, b) {
  return a.coreMs === b.coreMs
    && a.cyclesMs === b.cyclesMs
    && a.gpu === b.gpu
    && a.samples === b.samples
    && a.resolution[0] === b.resolution[0]
    && a.resolution[1] === b.resolution[1];
}

function parseCoreVsCyclesGate(raw, at, strictKeys = false) {
  const g = strictKeys ? only(obj(raw, at), ['level', 'status', 'gateId', 'metric', 'value', 'threshold'], at) : obj(raw, at);
  const lv = ladderLevel(g.level, `${at}/level`);
  const status = oneOf(g.status, CORE_VS_CYCLES_GATE_STATUSES, `${at}/status`);
  const out = { level: lv, status };
  if (g.gateId !== undefined) out.gateId = nonBlank(g.gateId, `${at}/gateId`);
  if (g.metric !== undefined) out.metric = nonBlank(g.metric, `${at}/metric`);
  if (g.value !== undefined) out.value = number(g.value, `${at}/value`);
  if (g.threshold !== undefined) out.threshold = number(g.threshold, `${at}/threshold`);
  return out;
}

function sortCoreVsCyclesGates(gates) {
  return [...gates].sort((a, b) => a.level - b.level
    || cmp(Object.hasOwn(a, 'gateId') ? a.gateId : '', Object.hasOwn(b, 'gateId') ? b.gateId : '')
    || cmp(Object.hasOwn(a, 'metric') ? a.metric : '', Object.hasOwn(b, 'metric') ? b.metric : '')
    || cmp(a.status, b.status));
}

function evaluateCoreVsCyclesLadder(gates) {
  const byLevel = new Map();
  let maxRegistered = 0;
  for (const gate of gates) {
    if (gate.level > maxRegistered) maxRegistered = gate.level;
    const bucket = byLevel.get(gate.level);
    if (bucket) bucket.push(gate);
    else byLevel.set(gate.level, [gate]);
  }
  if (maxRegistered === 0) return { passedLevel: 0, blockedAtLevel: 1, blockedReason: 'missing' };
  for (let k = 1; k <= CORE_VS_CYCLES_MAX_LEVEL; k += 1) {
    const levelGates = byLevel.get(k);
    if (!levelGates || levelGates.length === 0) {
      if (k < maxRegistered) return { passedLevel: k - 1, blockedAtLevel: k, blockedReason: 'missing' };
      return { passedLevel: k - 1, blockedAtLevel: null, blockedReason: null };
    }
    if (levelGates.some((gate) => gate.status === 'fail')) {
      return { passedLevel: k - 1, blockedAtLevel: k, blockedReason: 'fail' };
    }
    if (levelGates.some((gate) => gate.status === 'unset')) {
      return { passedLevel: k - 1, blockedAtLevel: k, blockedReason: 'unset' };
    }
  }
  return { passedLevel: CORE_VS_CYCLES_MAX_LEVEL, blockedAtLevel: null, blockedReason: null };
}

function aggregateCoreVsCyclesScenes(scenes) {
  const stats = new Map(FILM_TYPES.map(({ id }) => [id, { maxPassedLevel: 0, sceneCount: 0, blockedCount: 0 }]));
  let overallMax = 0;
  let overallBlocked = 0;
  let speedCount = 0;
  for (const scene of scenes) {
    const bucket = stats.get(scene.filmType);
    bucket.sceneCount += 1;
    if (scene.passedLevel > bucket.maxPassedLevel) bucket.maxPassedLevel = scene.passedLevel;
    if (scene.passedLevel > overallMax) overallMax = scene.passedLevel;
    if (scene.blockedAtLevel !== null) {
      bucket.blockedCount += 1;
      overallBlocked += 1;
    }
    if (scene.speed !== null) speedCount += 1;
  }
  const byFilmType = Object.fromEntries(FILM_TYPES.map(({ id, label: typeLabel }) => {
    const bucket = stats.get(id);
    return [id, { label: typeLabel, maxPassedLevel: bucket.maxPassedLevel, sceneCount: bucket.sceneCount, blockedCount: bucket.blockedCount }];
  }));
  return {
    maxLevel: CORE_VS_CYCLES_MAX_LEVEL,
    overall: { maxPassedLevel: overallMax, sceneCount: scenes.length, blockedCount: overallBlocked, speedCount },
    byFilmType,
    scenes,
  };
}

/** O13：聚合 G 组与 V19 的核心对 Cycles 阶梯过级与同场景速度比；严禁采信自报 passedLevel，任一级 fail/unset/缺级即截断并退回上一级。 */
function readCoreVsCycles(input) {
  if (input === undefined) return aggregateCoreVsCyclesScenes([]);
  let rawEntries;
  if (Array.isArray(input)) {
    rawEntries = input;
  } else if (isObj(input)) {
    only(input, ['entries'], '/coreVsCycles');
    if (!Array.isArray(input.entries)) bad('/coreVsCycles/entries 必须是数组');
    rawEntries = input.entries;
  } else {
    bad('/coreVsCycles 必须是数组或含 entries 的对象');
  }
  const grouped = new Map();
  rawEntries.forEach((raw, i) => {
    const at = `/coreVsCycles/${i}`;
    const item = obj(raw, at);
    const filmType = oneOf(item.filmType, FILM_TYPE_IDS, `${at}/filmType`);
    const scene = nonBlank(item.scene, `${at}/scene`);
    if (!Array.isArray(item.gates)) bad(`${at}/gates 必须是数组`);
    const parsedGates = item.gates.map((rawGate, j) => parseCoreVsCyclesGate(rawGate, `${at}/gates/${j}`, false));
    const speed = item.speed === undefined ? null : parseCoreVsCyclesSpeed(item.speed, `${at}/speed`, false);
    const pack = item.pack === undefined ? [] : parseCoreVsCyclesPack(item.pack, `${at}/pack`);
    if (new Set(pack.map(p => p.gpu)).size !== pack.length) bad(`${at}/pack 里同一显卡出现了两次`);
    const key = tupleKey(filmType, scene);
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = { filmType, scene, gates: [], gateIds: new Set(), speed: null, pack: new Map() };
      grouped.set(key, bucket);
    }
    for (const row of pack) {
      const had = bucket.pack.get(row.gpu);
      if (had && !samePack(had, row)) bad(`${at}/pack 里 ${row.gpu} 与同场景已有的每帧打包读数不一致`, RangeError);
      bucket.pack.set(row.gpu, row);
    }
    for (const gate of parsedGates) {
      if (Object.hasOwn(gate, 'gateId')) {
        const gk = tupleKey(gate.level, gate.gateId);
        if (bucket.gateIds.has(gk)) bad(`${at}/gates 里同一级别有重复的 gateId`);
        bucket.gateIds.add(gk);
      }
      bucket.gates.push(gate);
    }
    if (speed !== null) {
      if (bucket.speed !== null && !sameSpeed(bucket.speed, speed)) {
        bad(`${at}/speed 与同场景已有 speed 不一致`, RangeError);
      }
      bucket.speed = speed;
    }
  });
  const sorted = [...grouped.values()].sort((a, b) => cmp(a.filmType, b.filmType) || cmp(a.scene, b.scene));
  const scenes = sorted.map((bucket) => {
    const gates = sortCoreVsCyclesGates(bucket.gates);
    const ladder = evaluateCoreVsCyclesLadder(gates);
    return {
      filmType: bucket.filmType,
      filmTypeLabel: FILM_TYPE_LABEL[bucket.filmType],
      scene: bucket.scene,
      passedLevel: ladder.passedLevel,
      blockedAtLevel: ladder.blockedAtLevel,
      blockedReason: ladder.blockedReason,
      gates,
      speed: bucket.speed,
      ...(bucket.pack.size ? { pack: [...bucket.pack.values()].sort((a, b) => cmp(a.gpu, b.gpu)) } : {}),
    };
  });
  return aggregateCoreVsCyclesScenes(scenes);
}

/** 校验看板快照上的 coreVsCycles 结构、阶梯计算与速度比一致性（供 checkBoard / renderBoardHtml 复核）。 */
function readCoreVsCyclesSnapshot(input, at = '看板的 coreVsCycles') {
  const c = only(obj(input, at), ['maxLevel', 'overall', 'byFilmType', 'scenes'], at);
  if (c.maxLevel !== CORE_VS_CYCLES_MAX_LEVEL) bad(`${at}/maxLevel 必须是 ${CORE_VS_CYCLES_MAX_LEVEL}`, RangeError);
  if (!Array.isArray(c.scenes)) bad(`${at}/scenes 必须是数组`);
  const seen = new Set();
  let prev = null;
  const scenes = c.scenes.map((raw, i) => {
    const sAt = `${at}/scenes/${i}`;
    const s = only(obj(raw, sAt), ['filmType', 'filmTypeLabel', 'scene', 'passedLevel', 'blockedAtLevel', 'blockedReason', 'gates', 'speed', 'pack'], sAt);
    const filmType = oneOf(s.filmType, FILM_TYPE_IDS, `${sAt}/filmType`);
    const expectedLabel = FILM_TYPE_LABEL[filmType];
    if (nonBlank(s.filmTypeLabel, `${sAt}/filmTypeLabel`) !== expectedLabel) {
      bad(`${sAt}/filmTypeLabel 必须是 ${expectedLabel}`);
    }
    const scene = nonBlank(s.scene, `${sAt}/scene`);
    const key = tupleKey(filmType, scene);
    if (seen.has(key)) bad(`${at}/scenes 里有重复的片型与场景`);
    seen.add(key);
    if (prev && (cmp(prev.filmType, filmType) || cmp(prev.scene, scene)) > 0) {
      bad(`${at}/scenes 未按 filmType/scene 排序`, RangeError);
    }
    prev = { filmType, scene };
    if (!Array.isArray(s.gates)) bad(`${sAt}/gates 必须是数组`);
    const gateIds = new Set();
    const gates = s.gates.map((rawGate, j) => {
      const gate = parseCoreVsCyclesGate(rawGate, `${sAt}/gates/${j}`, true);
      if (Object.hasOwn(gate, 'gateId')) {
        const gk = tupleKey(gate.level, gate.gateId);
        if (gateIds.has(gk)) bad(`${sAt}/gates 里同一级别有重复的 gateId`);
        gateIds.add(gk);
      }
      return gate;
    });
    const expected = evaluateCoreVsCyclesLadder(gates);
    const passedLevel = count(s.passedLevel, `${sAt}/passedLevel`);
    if (passedLevel !== expected.passedLevel) {
      bad(`${sAt}/passedLevel 与 gates 阶梯计算结果不一致`, RangeError);
    }
    if (s.blockedAtLevel !== expected.blockedAtLevel) {
      bad(`${sAt}/blockedAtLevel 与 gates 阶梯计算结果不一致`, RangeError);
    }
    if (s.blockedReason !== expected.blockedReason) {
      bad(`${sAt}/blockedReason 与 gates 阶梯计算结果不一致`, RangeError);
    }
    const speed = s.speed === null ? null : parseCoreVsCyclesSpeed(s.speed, `${sAt}/speed`, true);
    const pack = s.pack === undefined ? null : parseCoreVsCyclesPack(s.pack, `${sAt}/pack`);
    if (pack && pack.some((p, j) => j > 0 && cmp(pack[j - 1].gpu, p.gpu) >= 0)) bad(`${sAt}/pack 未按 gpu 排序或有重复`, RangeError);
    return {
      filmType,
      filmTypeLabel: expectedLabel,
      scene,
      passedLevel: expected.passedLevel,
      blockedAtLevel: expected.blockedAtLevel,
      blockedReason: expected.blockedReason,
      gates,
      speed,
      ...(pack ? { pack } : {}),
    };
  });
  const rebuilt = aggregateCoreVsCyclesScenes(scenes);
  const byRaw = only(obj(c.byFilmType, `${at}/byFilmType`), FILM_TYPE_IDS, `${at}/byFilmType`);
  for (const { id, label: typeLabel } of FILM_TYPES) {
    const fAt = `${at}/byFilmType/${id}`;
    const given = only(obj(byRaw[id], fAt), ['label', 'maxPassedLevel', 'sceneCount', 'blockedCount'], fAt);
    const exp = rebuilt.byFilmType[id];
    if (nonBlank(given.label, `${fAt}/label`) !== typeLabel) bad(`${fAt}/label 必须是 ${typeLabel}`);
    if (count(given.maxPassedLevel, `${fAt}/maxPassedLevel`) !== exp.maxPassedLevel
      || count(given.sceneCount, `${fAt}/sceneCount`) !== exp.sceneCount
      || count(given.blockedCount, `${fAt}/blockedCount`) !== exp.blockedCount) {
      bad(`${fAt} 与 scenes 汇总不一致`, RangeError);
    }
  }
  const ov = only(obj(c.overall, `${at}/overall`), ['maxPassedLevel', 'sceneCount', 'blockedCount', 'speedCount'], `${at}/overall`);
  if (count(ov.maxPassedLevel, `${at}/overall/maxPassedLevel`) !== rebuilt.overall.maxPassedLevel
    || count(ov.sceneCount, `${at}/overall/sceneCount`) !== rebuilt.overall.sceneCount
    || count(ov.blockedCount, `${at}/overall/blockedCount`) !== rebuilt.overall.blockedCount
    || count(ov.speedCount, `${at}/overall/speedCount`) !== rebuilt.overall.speedCount) {
    bad(`${at}/overall 与 scenes 汇总不一致`, RangeError);
  }
  return rebuilt;
}

function safeOwnPropValue(value, key) {
  if (value === null || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) return undefined;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return undefined;
  const slot = Object.getOwnPropertyDescriptor(value, key);
  if (!slot || !slot.enumerable || !Object.hasOwn(slot, 'value')) return undefined;
  return slot.value;
}

function readTakeoverVerifyOptions(options, allowedKeys) {
  if (options === undefined) return null;
  if (options === null || typeof options !== 'object' || types.isProxy(options) || Array.isArray(options)) bad('options 必须是对象');
  const proto = Object.getPrototypeOf(options);
  if (proto !== Object.prototype && proto !== null) bad('options 必须是普通对象');
  if (Object.getOwnPropertySymbols(options).length) bad('options 不能含 Symbol 键');
  const slots = Object.getOwnPropertyDescriptors(options);
  const keys = Object.keys(slots);
  for (const key of keys) {
    if (!allowedKeys.includes(key)) bad(`options 含未登记字段 ${key}`);
    const slot = slots[key];
    if (!slot || !slot.enumerable || !Object.hasOwn(slot, 'value')) bad(`options/${key} 不是可枚举的数据属性`);
  }
  const hasRecord = Object.hasOwn(slots, 'takeoverRecord') && slots.takeoverRecord.value !== undefined;
  const hasDigest = Object.hasOwn(slots, 'takeoverExpectedDigest') && slots.takeoverExpectedDigest.value !== undefined;
  const hasCommit = Object.hasOwn(slots, 'takeoverExpectedCommit') && slots.takeoverExpectedCommit.value !== undefined;
  const hasOffline = Object.hasOwn(slots, 'takeoverAllowUntrustedOffline') && slots.takeoverAllowUntrustedOffline.value !== undefined;
  if (!hasRecord && (hasDigest || hasCommit || hasOffline)) {
    bad('takeoverExpectedDigest / takeoverExpectedCommit / takeoverAllowUntrustedOffline 必须配合 takeoverRecord 使用');
  }
  if (!hasRecord) return null;
  if (hasDigest && typeof slots.takeoverExpectedDigest.value !== 'string') bad('takeoverExpectedDigest 必须是字符串');
  if (hasCommit && typeof slots.takeoverExpectedCommit.value !== 'string') bad('takeoverExpectedCommit 必须是字符串');
  if (hasOffline && typeof slots.takeoverAllowUntrustedOffline.value !== 'boolean') bad('takeoverAllowUntrustedOffline 必须是布尔值');
  return {
    takeoverRecord: slots.takeoverRecord.value,
    ...(hasDigest ? { expectedDigest: slots.takeoverExpectedDigest.value } : {}),
    ...(hasCommit ? { expectedCommit: slots.takeoverExpectedCommit.value } : {}),
    ...(hasOffline ? { allowUntrustedOffline: slots.takeoverAllowUntrustedOffline.value } : {}),
  };
}

function readHardSurfaceTakeover(raw, asOf, at) {
  const t = only(obj(raw, at), ['format', 'filmType', 'decidedAt', 'approved', 'routing', 'gates'], at);
  if (t.format !== TAKEOVER_SUMMARY_FORMAT) bad(`${at}/format 必须是 ${TAKEOVER_SUMMARY_FORMAT}`);
  if (t.filmType !== TAKEOVER_THRESHOLDS.filmType) bad(`${at}/filmType 必须是 ${TAKEOVER_THRESHOLDS.filmType}`);
  if (typeof t.approved !== 'boolean') bad(`${at}/approved 必须是布尔值`);
  let decidedNs;
  let asOfNs;
  try {
    decidedNs = parseIsoTimestamp(t.decidedAt, `${at}/decidedAt`).epochNs;
    asOfNs = parseIsoTimestamp(`${asOf}T23:59:59.999999999Z`, `${at}/asOf`).epochNs;
  } catch {
    bad(`${at}/decidedAt 不是合法的 ISO 时间戳`);
  }
  const elapsed = asOfNs - decidedNs;
  if (elapsed < 0n) bad(`${at}/decidedAt 晚于看板日期 ${asOf}`, RangeError);

  const g = only(obj(t.gates, `${at}/gates`), ['blind', 'speed', 'packParity', 'hiddenLevel5'], `${at}/gates`);
  const blind = only(
    obj(g.blind, `${at}/gates/blind`),
    ['passed', 'waived', 'effectiveSampleSize', 'correctCount', 'kCritFailAtOrAbove', 'negativeCalibrationCaught', 'negativeCalibrationTotal', 'dynamicClipsCount', 'dynamicClipsPassed', 'preregBeforeViewing'],
    `${at}/gates/blind`,
  );
  if (typeof blind.passed !== 'boolean') bad(`${at}/gates/blind/passed 必须是布尔值`);
  // 只认公开摘要的唯一写法：免除写 true，没免除不写这个键。
  if (blind.waived !== undefined && blind.waived !== true) bad(`${at}/gates/blind/waived 只能写 true，没免除就不写`);
  const waived = blind.waived === true;
  if (typeof blind.preregBeforeViewing !== 'boolean') bad(`${at}/gates/blind/preregBeforeViewing 必须是布尔值`);
  const effectiveSampleSize = count(blind.effectiveSampleSize, `${at}/gates/blind/effectiveSampleSize`);
  if (effectiveSampleSize < 1 || effectiveSampleSize > TAKEOVER_THRESHOLDS.blindMaxEffectivePairs) bad(`${at}/gates/blind/effectiveSampleSize 超出范围`, RangeError);
  const kCritFailAtOrAbove = count(blind.kCritFailAtOrAbove, `${at}/gates/blind/kCritFailAtOrAbove`);
  if (kCritFailAtOrAbove < 1 || kCritFailAtOrAbove > effectiveSampleSize) bad(`${at}/gates/blind/kCritFailAtOrAbove 超出范围`, RangeError);
  const correctCount = count(blind.correctCount, `${at}/gates/blind/correctCount`);
  if (correctCount > effectiveSampleSize) bad(`${at}/gates/blind/correctCount 不能超过样本数`, RangeError);
  const negativeCalibrationTotal = count(blind.negativeCalibrationTotal, `${at}/gates/blind/negativeCalibrationTotal`);
  if (negativeCalibrationTotal < 1) bad(`${at}/gates/blind/negativeCalibrationTotal 必须至少为 1`, RangeError);
  const negativeCalibrationCaught = count(blind.negativeCalibrationCaught, `${at}/gates/blind/negativeCalibrationCaught`);
  if (negativeCalibrationCaught > negativeCalibrationTotal) bad(`${at}/gates/blind/negativeCalibrationCaught 不能超过总数`, RangeError);
  const dynamicClipsCount = count(blind.dynamicClipsCount, `${at}/gates/blind/dynamicClipsCount`);
  if (dynamicClipsCount < 1) bad(`${at}/gates/blind/dynamicClipsCount 必须至少为 1`, RangeError);
  if (typeof blind.dynamicClipsPassed !== 'boolean') bad(`${at}/gates/blind/dynamicClipsPassed 必须是布尔值`);
  const tail = (s) => exactBinomialTest({ successes: s, trials: effectiveSampleSize, p0: 0.5, alternative: 'greater' }).pValue;
  if (!(tail(kCritFailAtOrAbove) <= TAKEOVER_THRESHOLDS.blindAlpha && tail(kCritFailAtOrAbove - 1) > TAKEOVER_THRESHOLDS.blindAlpha)) {
    bad(`${at}/gates/blind/kCritFailAtOrAbove 与精确二项拒绝线不符`, RangeError);
  }
  const otherBlindChecks = blind.preregBeforeViewing
    && effectiveSampleSize >= TAKEOVER_THRESHOLDS.blindMinEffectivePairs
    && correctCount < kCritFailAtOrAbove
    && negativeCalibrationTotal >= TAKEOVER_THRESHOLDS.blindMinNegCalPairs
    && dynamicClipsCount >= 3
    && blind.dynamicClipsPassed;
  const expectedBlindPassed = otherBlindChecks && negativeCalibrationCaught === negativeCalibrationTotal;
  if (blind.passed !== expectedBlindPassed) {
    bad(`${at}/gates/blind/passed 与盲选读数矛盾`, RangeError);
  }
  // 与 takeover.mjs 的盲选门同一判法：免除只顶替仅因负校准漏抓而作废的那一次。
  if (waived && !(otherBlindChecks && negativeCalibrationCaught < negativeCalibrationTotal)) {
    bad(`${at}/gates/blind/waived 只适用于仅因负校准漏抓而作废的盲选`, RangeError);
  }

  const speed = only(
    obj(g.speed, `${at}/gates/speed`),
    ['passed', 'steadySecPerFrame', 'packSecPerFrame', 'limitSteadySec', 'limitPackSec', 'twoRunBitExact'],
    `${at}/gates/speed`,
  );
  if (typeof speed.passed !== 'boolean') bad(`${at}/gates/speed/passed 必须是布尔值`);
  if (typeof speed.twoRunBitExact !== 'boolean') bad(`${at}/gates/speed/twoRunBitExact 必须是布尔值`);
  const steadySecPerFrame = amount(speed.steadySecPerFrame, `${at}/gates/speed/steadySecPerFrame`);
  if (!(steadySecPerFrame > 0)) bad(`${at}/gates/speed/steadySecPerFrame 必须大于 0`, RangeError);
  const packSecPerFrame = amount(speed.packSecPerFrame, `${at}/gates/speed/packSecPerFrame`);
  if (amount(speed.limitSteadySec, `${at}/gates/speed/limitSteadySec`) !== TAKEOVER_THRESHOLDS.speedMaxSteadySecPerFrame
    || amount(speed.limitPackSec, `${at}/gates/speed/limitPackSec`) !== TAKEOVER_THRESHOLDS.speedMaxPackSecPerFrame) {
    bad(`${at}/gates/speed 门限值与冻结口径不符`, RangeError);
  }
  const expectedSpeedPassed = steadySecPerFrame <= TAKEOVER_THRESHOLDS.speedMaxSteadySecPerFrame
    && packSecPerFrame <= TAKEOVER_THRESHOLDS.speedMaxPackSecPerFrame
    && speed.twoRunBitExact;
  if (speed.passed !== expectedSpeedPassed) {
    bad(`${at}/gates/speed/passed 与耗时或双遍一致性读数矛盾`, RangeError);
  }

  const packParity = only(
    obj(g.packParity, `${at}/gates/packParity`),
    ['passed', 'sceneCount', 'mismatchCount', 'maxChannelDiff', 'limitDiff'],
    `${at}/gates/packParity`,
  );
  if (typeof packParity.passed !== 'boolean') bad(`${at}/gates/packParity/passed 必须是布尔值`);
  const parityScenes = count(packParity.sceneCount, `${at}/gates/packParity/sceneCount`);
  if (parityScenes < TAKEOVER_THRESHOLDS.packParityMinScenes) bad(`${at}/gates/packParity/sceneCount 不足`, RangeError);
  const mismatchCount = count(packParity.mismatchCount, `${at}/gates/packParity/mismatchCount`);
  const maxChannelDiff = amount(packParity.maxChannelDiff, `${at}/gates/packParity/maxChannelDiff`);
  if (amount(packParity.limitDiff, `${at}/gates/packParity/limitDiff`) !== TAKEOVER_THRESHOLDS.packParityMaxChannelDiff) {
    bad(`${at}/gates/packParity/limitDiff 与冻结口径不符`, RangeError);
  }
  const expectedParityPassed = mismatchCount === 0 && maxChannelDiff <= TAKEOVER_THRESHOLDS.packParityMaxChannelDiff;
  if (packParity.passed !== expectedParityPassed) {
    bad(`${at}/gates/packParity/passed 与失配数或最大通道差矛盾`, RangeError);
  }

  const hiddenLevel5 = only(
    obj(g.hiddenLevel5, `${at}/gates/hiddenLevel5`),
    ['passed', 'sceneCount', 'passedSceneCount', 'negativeControlsCaughtCount'],
    `${at}/gates/hiddenLevel5`,
  );
  if (typeof hiddenLevel5.passed !== 'boolean') bad(`${at}/gates/hiddenLevel5/passed 必须是布尔值`);
  const hiddenScenes = count(hiddenLevel5.sceneCount, `${at}/gates/hiddenLevel5/sceneCount`);
  if (hiddenScenes < TAKEOVER_THRESHOLDS.hiddenMinScenes) bad(`${at}/gates/hiddenLevel5/sceneCount 不足`, RangeError);
  const passedSceneCount = count(hiddenLevel5.passedSceneCount, `${at}/gates/hiddenLevel5/passedSceneCount`);
  const negativeControlsCaughtCount = count(hiddenLevel5.negativeControlsCaughtCount, `${at}/gates/hiddenLevel5/negativeControlsCaughtCount`);
  if (negativeControlsCaughtCount > hiddenScenes || passedSceneCount > negativeControlsCaughtCount) {
    bad(`${at}/gates/hiddenLevel5 通过场次或负对照计数越界`, RangeError);
  }
  const expectedHiddenPassed = passedSceneCount === hiddenScenes && negativeControlsCaughtCount === hiddenScenes;
  if (hiddenLevel5.passed !== expectedHiddenPassed) {
    bad(`${at}/gates/hiddenLevel5/passed 与通过场次或负对照计数矛盾`, RangeError);
  }

  const expectedApproved = (blind.passed || waived) && speed.passed && packParity.passed && hiddenLevel5.passed;
  if (t.approved !== expectedApproved) bad(`${at}/approved 与四道门结果矛盾`, RangeError);

  const remaining = expectedApproved ? Math.max(0, TAKEOVER_THRESHOLDS.parallelComparisonDays - Number(elapsed / DAY_NS)) : 0;
  const expectedRouting = expectedApproved
    ? {
        defaultSource: 'core',
        takeoverActive: true,
        parallelComparisonActive: remaining > 0,
        comparisonDaysRemaining: remaining,
        legacyRole: remaining > 0 ? 'parallel-comparison' : 'oracle-only',
      }
    : {
        defaultSource: 'blender',
        takeoverActive: false,
        parallelComparisonActive: false,
        comparisonDaysRemaining: 0,
        legacyRole: 'primary',
      };
  const r = only(obj(t.routing, `${at}/routing`), ['defaultSource', 'takeoverActive', 'parallelComparisonActive', 'comparisonDaysRemaining', 'legacyRole'], `${at}/routing`);
  if (!isDeepStrictEqual({ ...r }, expectedRouting)) bad(`${at}/routing 与接管状态或并行对照期天数矛盾`, RangeError);

  return {
    format: TAKEOVER_SUMMARY_FORMAT,
    filmType: TAKEOVER_THRESHOLDS.filmType,
    decidedAt: t.decidedAt,
    approved: expectedApproved,
    routing: expectedRouting,
    gates: {
      blind: {
        passed: blind.passed,
        ...(waived ? { waived: true } : {}),
        effectiveSampleSize,
        correctCount,
        kCritFailAtOrAbove,
        negativeCalibrationCaught,
        negativeCalibrationTotal,
        dynamicClipsCount,
        dynamicClipsPassed: blind.dynamicClipsPassed,
        preregBeforeViewing: blind.preregBeforeViewing,
      },
      speed: {
        passed: speed.passed,
        steadySecPerFrame,
        packSecPerFrame,
        limitSteadySec: TAKEOVER_THRESHOLDS.speedMaxSteadySecPerFrame,
        limitPackSec: TAKEOVER_THRESHOLDS.speedMaxPackSecPerFrame,
        twoRunBitExact: speed.twoRunBitExact,
      },
      packParity: {
        passed: packParity.passed,
        sceneCount: parityScenes,
        mismatchCount,
        maxChannelDiff,
        limitDiff: TAKEOVER_THRESHOLDS.packParityMaxChannelDiff,
      },
      hiddenLevel5: {
        passed: hiddenLevel5.passed,
        sceneCount: hiddenScenes,
        passedSceneCount,
        negativeControlsCaughtCount,
      },
    },
  };
}

/* ---------------- 历史 ---------------- */

function historyRow(board, datedIds, previousPassed) {
  const { matrix, fourIndicators: four, integrationProgress: progress, reverseIndicators: reverse } = board;
  const passed = (Object.hasOwn(four.controllability ?? {}, 'governance') || previousPassed !== undefined) && matrix.scoredCells > 0
    ? matrix.rows.filter(row => row.cells.some(cell => cell.kind === 'scored' && cell.pass)).length : previousPassed;
  return {
    asOf: board.asOf,
    ...(passed === undefined ? {} : { passed }),
    scoredCells: matrix.scoredCells, unsupportedCells: matrix.unsupportedCells, overallMean: matrix.overallMean,
    passRateByLevel: Object.fromEntries(Object.entries(four.ceiling.passRateByLevel).map(([n, { rate }]) => [n, rate])),
    unattendedRate: four.unattended.rate,
    wallSecPerFilmSec: four.speedAndCost.wallSecPerFilmSec,
    cardsReproducedOrAbove: progress.cards.reproducedOrAbove, cardsVerifiedOrAbove: progress.cards.verifiedOrAbove, readOnlyPlaceholders: progress.cards.readOnlyPlaceholders,
    priorsVerifiedRatio: progress.priorsVerified.ratio,
    verifiedPacks: progress.packParity.verifiedPacks, ablatedSwitches: progress.packParity.ablatedSwitches,
    expectedFailQuestions: reverse.expectedFailQuestions.count, staleReproducedCards: reverse.staleReproducedCards.count,
    // 第二天拿这份和题目的校准比，版本或状态变了、或当天显式记了 updatedAt 就打标
    calibration: matrix.rows.filter((row) => row.calibration)
      .map((row) => ({ questionId: text(row.questionId, '校准题号'), version: count(row.calibration.version, '校准版本'), status: text(row.calibration.status, '校准状态'), ...(datedIds.has(row.questionId) ? { updatedAt: board.asOf } : {}) })),
    calibrationChanged: board.calibrationChanges.map((change) => change.questionId),
  };
}

function diffCalibration(prevCal, curCal, curAsOf) {
  const before = new Map(prevCal.filter(isObj).map((c) => [c.questionId, c]));
  return curCal.filter(isObj).filter((c) => {
    if (c.updatedAt === curAsOf) return true;
    const old = before.get(c.questionId);
    return Boolean(old) && (old.version !== c.version || old.status !== c.status);
  }).map((c) => c.questionId);
}

function normalizeHiddenIdMap(raw) {
  if (raw === undefined || raw === null) return null;
  if (raw instanceof Map) {
    if (types.isProxy(raw)) bad('hiddenIdMap 不能是 Proxy');
    const out = new Map();
    for (const [k, v] of Map.prototype.entries.call(raw)) out.set(text(k, 'hiddenIdMap 键'), text(v, 'hiddenIdMap 值'));
    return out;
  }
  const plain = obj(intake(raw, 'hiddenIdMap'), 'hiddenIdMap');
  const out = new Map();
  for (const [k, v] of Object.entries(plain)) out.set(text(k, 'hiddenIdMap 键'), text(v, 'hiddenIdMap 值'));
  return out;
}

function normalizeKnownPublicIds(raw) {
  if (raw === undefined || raw === null) return new Set();
  if (raw instanceof Set) {
    if (types.isProxy(raw)) bad('knownPublicIds 不能是 Proxy');
    const out = new Set();
    for (const item of Set.prototype.values.call(raw)) out.add(text(item, 'knownPublicIds 项'));
    return out;
  }
  return new Set(texts(intake(raw, 'knownPublicIds'), 'knownPublicIds'));
}

function unidentifiedHistoryError() {
  return contractError(
    'contract.unidentified-history-id',
    '开启隐藏题掩码时，历史记录存在无法确认公开或隐藏身份的题号，已拦截发布以避免泄露原题号',
    '保留旧看板或运行记录、提供 historyIdentities 身份映射后再发布，或清理无法确认身份的历史条目',
  );
}

function maskHistoryRows(rows, hiddenIdMap, { knownPublicIds = null, strict = false } = {}) {
  if (!strict && (!hiddenIdMap || hiddenIdMap.size === 0)) return rows;
  const resolveId = (id) => {
    if (hiddenIdMap?.has(id)) return hiddenIdMap.get(id);
    if (!strict) return id;
    if (knownPublicIds?.has(id) || MASKED_HIDDEN_ID_RE.test(id)) return id;
    throw unidentifiedHistoryError();
  };
  return rows.map((row) => {
    let next = row;
    if (Array.isArray(row.calibration)) {
      const byId = new Map();
      for (const cal of row.calibration) {
        if (!isObj(cal)) continue;
        const mappedId = resolveId(cal.questionId);
        byId.set(mappedId, { ...cal, questionId: mappedId });
      }
      next = { ...next, calibration: [...byId.values()] };
    }
    if (Array.isArray(row.calibrationChanged)) {
      const seen = new Set();
      const maskedChanged = [];
      for (const id of row.calibrationChanged) {
        const mappedId = resolveId(id);
        if (!seen.has(mappedId)) {
          seen.add(mappedId);
          maskedChanged.push(mappedId);
        }
      }
      next = { ...next, calibrationChanged: maskedChanged };
    }
    return next;
  });
}

function upsert(rows, board, datedIds) {
  const old = rows.find(row => row.asOf === board.asOf);
  const embedded = Object.hasOwn(board, 'history') && Array.isArray(board.history) ? board.history.find(row => row?.asOf === board.asOf) : null;
  const row = shaped(() => historyRow(board, datedIds, old?.passed ?? embedded?.passed));
  readHistory(toPlain([row]), '当日摘要');
  const sorted = [...rows.filter((old) => old.asOf !== row.asOf), row].sort((a, b) => cmp(a.asOf, b.asOf));
  return sorted.map((cur, i) => {
    if (!Array.isArray(cur.calibration)) return cur;
    if (i === 0) return { ...cur, calibrationChanged: diffCalibration([], cur.calibration, cur.asOf) };
    const prev = sorted[i - 1];
    if (!Array.isArray(prev.calibration)) return cur;
    return { ...cur, calibrationChanged: diffCalibration(prev.calibration, cur.calibration, cur.asOf) };
  });
}

function datedCalibrationIds(board) {
  const ids = new Set();
  if (Array.isArray(board.history)) {
    const self = board.history.find((r) => isObj(r) && r.asOf === board.asOf);
    if (Array.isArray(self?.calibration)) {
      for (const c of self.calibration) if (isObj(c) && c.updatedAt === board.asOf && typeof c.questionId === 'string') ids.add(c.questionId);
    }
  }
  if (Array.isArray(board.calibrationChanges)) {
    for (const c of board.calibrationChanges) {
      if (!isObj(c) || typeof c.questionId !== 'string') continue;
      if (c.previous === null || (isObj(c.previous) && c.previous.version === c.version && c.previous.status === c.status)) ids.add(c.questionId);
    }
  }
  return ids;
}

// 传进来的看板已经是纯数据副本，读它时再出错只可能是结构不对
function shaped(read) {
  try { return read(); } catch (error) {
    if (error !== null && typeof error === 'object' && Object.hasOwn(error, 'code') && error.code === 'usage.bad-argument') throw error;
    return bad(`看板的结构不是 ${BOARD_FORMAT}`);
  }
}

function checkBoard(board, takeoverVerify = null) {
  const rawTakeover = safeOwnPropValue(board, 'hardSurfaceTakeover');
  const b = obj(intake(board, '看板'), '看板');
  if (b.format !== BOARD_FORMAT) bad(`看板的 format 不是 ${BOARD_FORMAT}`);
  day(b.asOf, '看板的 asOf');
  if (b.standaloneNightlyBoard !== undefined && typeof b.standaloneNightlyBoard !== 'boolean') {
    bad('看板的 standaloneNightlyBoard 必须是布尔值');
  }
  if (b.coreFrameShare !== undefined) readCoreFrameShare(b.coreFrameShare, '看板的 coreFrameShare');
  if (b.coreVsCycles !== undefined) readCoreVsCyclesSnapshot(b.coreVsCycles, '看板的 coreVsCycles');
  if (b.hardSurfaceTakeover !== undefined) {
    const parsed = readHardSurfaceTakeover(b.hardSurfaceTakeover, b.asOf, '看板的 hardSurfaceTakeover');
    if (takeoverVerify !== null) {
      let projected;
      try {
        projected = toPublicTakeoverSummary(takeoverVerify.takeoverRecord, {
          asOf: b.asOf,
          ...(takeoverVerify.expectedDigest !== undefined ? { expectedDigest: takeoverVerify.expectedDigest } : {}),
          ...(takeoverVerify.expectedCommit !== undefined ? { expectedCommit: takeoverVerify.expectedCommit } : {}),
          ...(takeoverVerify.allowUntrustedOffline !== undefined ? { allowUntrustedOffline: takeoverVerify.allowUntrustedOffline } : {}),
        });
      } catch (e) {
        bad(`接管记录重验未通过：${safeMsg(e?.message ?? '格式无效')}`, RangeError);
      }
      if (!isDeepStrictEqual(parsed, { ...projected })) {
        bad('看板的 hardSurfaceTakeover 与可信接管记录重算结果不一致', RangeError);
      }
    } else if (!VERIFIED_BOARD_TAKEOVERS.has(rawTakeover) && !isVerifiedTakeoverSummary(rawTakeover)) {
      bad('重渲染或合并含 hardSurfaceTakeover 的落盘看板必须提供可信 takeoverRecord 重新核验');
    }
  } else if (takeoverVerify !== null) {
    bad('看板不含 hardSurfaceTakeover，不能传入 takeoverRecord');
  }
  if (b.fourIndicators?.controllability?.nightlyRebuild !== undefined) {
    readNightlyRebuild(b.fourIndicators.controllability.nightlyRebuild, '看板的 fourIndicators/controllability/nightlyRebuild');
  }
  if (b.fourIndicators?.controllability?.governance !== undefined) {
    readGovernance(b.fourIndicators.controllability.governance, '看板的 fourIndicators/controllability/governance');
  }
  return b;
}

/* ---------------- 公开接口 ---------------- */

/**
 * 纯函数：由落盘数据算出看板快照（深冻结）。inputs 只有 asOf（YYYY-MM-DD）必填，其余没给就是没有数据：
 * questions（题目文件）、results（bench-result/0.1）、cards（卡文件）、sourceCapabilities、ledger（job-ledger/0.1 行）、jobs（作业记录）、
 * parity、energy、blindPicks、pureFunctionGate、locality、rebuild、priors、packParity、harvest、history（之前的每日行）、scoreboardMetric、frameMeta（按片型分组的每帧元数据）、coreVsCycles（G 组与 V19 核心对 Cycles 阶梯门控与速度比）。
 * 入参不是纯数据、字段不对、带私有内容，都抛 code 为 usage.bad-argument 的 TypeError / RangeError。
 */
export function buildBoard(inputs) {
  const rawTakeover = safeOwnPropValue(inputs, 'hardSurfaceTakeover');
  const input = only(obj(intake(inputs, '入参'), '入参'), INPUT_KEYS, '入参');
  const asOf = day(input.asOf, 'asOf');
  const maskHiddenIds = input.maskHiddenIds === undefined ? false : (typeof input.maskHiddenIds === 'boolean' ? input.maskHiddenIds : bad('maskHiddenIds 必须是布尔值'));
  const cards = readCards(input.cards);
  const jobs = readJobs(input.jobs);
  const earlier = readHistory(input.history, '/history');
  const { retiredHidden, publicIds: priorPublicIds } = readHistoryIdentities(input.historyIdentities);
  // 和前一天（不是当天上一次）比校准：同一天重跑结果不变
  const previous = earlier.filter((row) => row.asOf < asOf).sort((a, b) => cmp(a.asOf, b.asOf)).at(-1);
  const { matrix, sorted, idMap, hiddenIdMap, calibrationChanges } = buildMatrix({
    asOf,
    questions: readQuestions(input.questions),
    results: readResults(input.results),
    cards,
    caps: readCapabilities(input.sourceCapabilities),
    previous,
    maskHiddenIds,
    retiredHidden,
  });
  const rebuild = input.rebuild === undefined ? emptyObj() : only(obj(input.rebuild, '/rebuild'), ['exact', 'tolerance', 'nightlyLegacy'], '/rebuild');
  const nightlyRebuild = readNightlyRebuild(input.nightlyRebuild, '/nightlyRebuild');
  const nightlyLegacyInput = rebuild.nightlyLegacy !== undefined
    ? rebuild.nightlyLegacy
    : (nightlyRebuild && nightlyRebuild.coverage.coveredWorks.length > 0
        ? { passed: nightlyRebuild.coverage.passedWorks, total: nightlyRebuild.coverage.coveredWorks.length }
        : undefined);
  const scoreboardMetric = readScoreboardMetric(input.scoreboardMetric);
  const coreFrameShare = readFrameMeta(input.frameMeta);
  const coreVsCycles = input.coreVsCycles === undefined ? null : readCoreVsCycles(input.coreVsCycles);
  let hardSurfaceTakeover = null;
  if (input.hardSurfaceTakeover !== undefined) {
    if (!isVerifiedTakeoverSummary(rawTakeover)) {
      bad('hardSurfaceTakeover 必须由 toPublicTakeoverSummary 核验签发记录后生成，不接受手拼或修改后的摘要');
    }
    hardSurfaceTakeover = readHardSurfaceTakeover(input.hardSurfaceTakeover, asOf, '/hardSurfaceTakeover');
  }
  const board = {
    format: BOARD_FORMAT,
    asOf,
    fourIndicators: {
      ceiling: { passRateByLevel: passRateByLevel(matrix.rows), parityHeadroom: parityHeadroom(input.parity), energyRulers: energyRulers(input.energy), blindPick: blindPick(input.blindPicks) },
      unattended: unattended(jobs),
      speedAndCost: speedAndCost(input.ledger, jobs),
      controllability: {
        pureFunctionGate: tally(input.pureFunctionGate, '/pureFunctionGate'),
        locality: tally(input.locality, '/locality'),
        rebuild: { exact: tally(rebuild.exact, '/rebuild/exact'), tolerance: tally(rebuild.tolerance, '/rebuild/tolerance'), nightlyLegacy: tally(nightlyLegacyInput, '/rebuild/nightlyLegacy') },
        ...(nightlyRebuild ? { nightlyRebuild } : {}),
        ...(input.governance === undefined ? {} : { governance: readGovernance(input.governance, '/governance') }),
      },
    },
    coreFrameShare,
    matrix,
    integrationProgress: { cards: cardProgress(cards), examCoverage: examCoverage(sorted, matrix.rows, cards), priorsVerified: priorsVerified(input.priors), packParity: packParity(input.packParity), harvest: harvest(input.harvest) },
    reverseIndicators: {
      expectedFailQuestions: { count: matrix.rows.filter((row) => row.expectedFail).length, ids: matrix.rows.filter((row) => row.expectedFail).map((row) => row.questionId) },
      staleReproducedCards: staleReproducedCards(cards, asOf),
    },
    calibrationChanges,
    ...(scoreboardMetric ? { scoreboardMetric } : {}),
    ...(coreVsCycles ? { coreVsCycles } : {}),
    ...(hardSurfaceTakeover ? { hardSurfaceTakeover } : {}),
  };
  const datedIds = new Set(sorted.filter((q) => q.calibration?.updatedAt === asOf).map((q) => idMap.get(q.id) ?? q.id));
  const knownPublicIds = maskHiddenIds ? new Set([...priorPublicIds, ...sorted.filter((q) => !q.hidden).map((q) => q.id)]) : null;
  const normalizedEarlier = maskHiddenIds ? maskHistoryRows(earlier, hiddenIdMap, { knownPublicIds, strict: true }) : earlier;
  const out = freezeOut({ ...board, history: upsert(normalizedEarlier, board, datedIds) });
  if (out.hardSurfaceTakeover !== undefined) VERIFIED_BOARD_TAKEOVERS.add(out.hardSurfaceTakeover);
  return out;
}

/** 把看板当天的摘要行并进历史：同一天覆盖，不同天追加，按日期升序。回新数组（深冻结），不改传入的。 */
export function appendBoardHistory(history, board, options) {
  const rows = readHistory(intake(history, '历史'), '历史');
  const takeoverVerify = readTakeoverVerifyOptions(options, [
    'hiddenIdMap', 'knownPublicIds', 'maskHiddenIds',
    'takeoverRecord', 'takeoverExpectedDigest', 'takeoverExpectedCommit', 'takeoverAllowUntrustedOffline',
  ]);
  const checked = checkBoard(board, takeoverVerify);
  let hiddenIdMap = null;
  let maskMode = false;
  let extraPublicIds = new Set();
  if (options !== undefined) {
    hiddenIdMap = normalizeHiddenIdMap(options.hiddenIdMap);
    extraPublicIds = normalizeKnownPublicIds(options.knownPublicIds);
    if (options.maskHiddenIds !== undefined) {
      if (typeof options.maskHiddenIds !== 'boolean') bad('maskHiddenIds 必须是布尔值');
      maskMode = options.maskHiddenIds;
    } else if (hiddenIdMap !== null) {
      maskMode = true;
    }
  }
  const datedIds = datedCalibrationIds(checked);
  const boardPublicIds = Array.isArray(checked.matrix?.rows)
    ? checked.matrix.rows.filter((r) => isObj(r) && r.hidden === false && typeof r.questionId === 'string').map((r) => r.questionId)
    : [];
  const knownPublicIds = maskMode ? new Set([...extraPublicIds, ...boardPublicIds]) : null;
  const normalizedRows = maskMode ? maskHistoryRows(rows, hiddenIdMap, { knownPublicIds, strict: true }) : rows;
  return freezeOut(upsert(normalizedRows, checked, datedIds));
}

/* ---------------- 静态页 ---------------- */

// 模板里插进去的值一律转义，只有 h 自己拼出来的片段原样放；null、undefined 写成破折号
class Markup { constructor(html) { this.html = html; } }
const embed = (value) => (Array.isArray(value) ? value.map(embed).join('') : value instanceof Markup ? value.html : escapeHtml(value ?? '—'));
const h = (strings, ...values) => new Markup(strings.reduce((out, part, i) => out + part + (i < values.length ? embed(values[i]) : ''), ''));

const fmt = (value, digits = 3) => {
  if (typeof value !== 'number') return '—';
  const scaled = Math.round(value * 10 ** digits) / 10 ** digits;
  return String(Number.isFinite(scaled) ? scaled : value);
};
const pct = (value) => (typeof value === 'number' ? `${Number.isFinite(value * 100) ? fmt(value * 100, 1) : String(value)}%` : '—');
// 用整数精确半进位保留一位小数，消除 3/2000 (0.15%) 等十进制半点的 IEEE-754 浮点误差
const sharePct = (coreFrames, totalFrames) => {
  if (!Number.isSafeInteger(coreFrames) || !Number.isSafeInteger(totalFrames) || coreFrames < 0 || totalFrames < 0) return '—';
  if (totalFrames === 0) return '0.0%';
  const c = BigInt(coreFrames);
  const t = BigInt(totalFrames);
  const tenths = (c * 2000n + t) / (2n * t);
  return `${tenths / 10n}.${tenths % 10n}%`;
};
const frac = (t) => (t?.status === 'not-run' ? '未跑' : `${fmt(t?.passed, 0)} / ${fmt(t?.total, 0)}（${pct(t?.rate)}）`);
const label = (table, value) => (typeof value === 'string' && Object.hasOwn(table, value) ? table[value] : value);
const STATUS_LABEL = { pass: '通过', fail: '没过', error: '出错', timeout: '超时', failed: '判分失败', 'expected-fail': '预期失败' };
const CARD_LABEL = { 'read-only': '只读过', candidate: '候选', reproduced: '复现过', verified: '量测通过', 'production-proven': '成片验证过' };
const NAME_LABEL = { [NO_NAME]: '未注明' };
const facts = (pairs) => h`<dl>${pairs.map(([term, value]) => h`<dt>${term}</dt><dd>${value}</dd>`)}</dl>`;

const STYLE = `
:root{color-scheme:light dark;--line:#8886;--soft:#8882}
body{font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0 auto;padding:24px;max-width:1280px}
h1{margin:0}h2{margin:32px 0 12px;border-bottom:1px solid var(--line);padding-bottom:4px}h3{margin:0 0 8px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}
article{border:1px solid var(--line);border-radius:8px;padding:12px 16px}
dl{display:grid;grid-template-columns:auto 1fr;gap:2px 12px;margin:0}dt{opacity:.75}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
caption{text-align:left;opacity:.75;padding:4px 0}th,td{border:1px solid var(--line);padding:4px 8px;text-align:center;vertical-align:top}
th[scope=row]{text-align:left}thead th,tfoot th,tfoot td{background:var(--soft)}
.pass{font-weight:600}.fail,.error,.timeout,.failed{text-decoration:underline dotted}.na,.unrun{opacity:.7;font-size:13px}
.badge{display:inline-block;border:1px solid var(--line);border-radius:10px;padding:0 8px;font-size:12px;margin-left:4px;white-space:nowrap}
.note{opacity:.75;font-size:13px}`;

function cellHtml(cell) {
  if (cell.kind === UNSUPPORTED) return h`<td class="na">${UNSUPPORTED_REASON}</td>`;
  if (cell.kind !== 'scored') return h`<td class="unrun">未跑</td>`;
  return h`<td class="${cell.status}">${fmt(cell.score)}<br><small>${label(STATUS_LABEL, cell.status)}</small></td>`;
}

function governanceFacts({ breakingChanges: b, alignmentCommits: a, usageBudget: u, capability: c, boardRejectionCorrelation: r }) {
  return [
    ['契约破坏性变更', `${b.count} 次（上限 ${b.threshold} 次${b.limitExceeded ? '，已超限' : '，限内'}）`],
    ['对齐提交占比', `${a.alignmentCount}/${a.totalCount}（${pct(a.ratio)}，${a.fanoutPaused ? '暂停扇出' : '未暂停扇出'}）`],
    ['日预算（万 token）', u ? `实耗 ${u.totalActual ?? '未测量'}${u.totalActual === null && u.knownSpent > 0 ? `（已知至少 ${u.knownSpent}）` : ''} / 计划 ${u.totalPlanned}，余量 ${pct(u.remainingRatio)}${u.overBudget ? '，已超预算' : ''}${u.reserveWarning ? '，停止派发新任务' : ''}` : '未测量'],
    ['周度能力产出', `连续观测 ${c.observedDays}/${c.windowDays} 天，通过题进展 ${Math.max(c.deltaPassed, c.newPassingCount ?? 0)} 题${c.newPassingCount ? `，窗首未通过的题中有 ${c.newPassingCount} 题通过` : ''}${c.status === 'inconclusive' ? '，题号记录不全，停滞未判定' : c.stalledWeek ? '，产出停滞，停止非能力事项' : c.observedDays < c.windowDays ? '，观测不足' : ''}`],
    ['看板与打回率相关系数', `${r.pearsonR ?? '未测量'}（${r.sampleCount} 个样本）`],
  ];
}

function page(board) {
  const { fourIndicators: four, matrix, integrationProgress: progress, reverseIndicators: reverse } = board;
  const { ceiling, unattended: un, speedAndCost: cost, controllability: control } = four;
  const who = (column) => h`${label(NAME_LABEL, column.source)}<br><small>${label(NAME_LABEL, column.model)}</small>`;
  const rulers = ceiling.energyRulers && Object.entries(ceiling.energyRulers).map(([name, r]) => [`能量尺子 ${name}`, r ? `均值 ${fmt(r.mean, 4)}，最差 ${fmt(r.worst, 4)}（${fmt(r.samples, 0)} 个读数）` : '没有读数']);
  const indicators = h`<div class="cards">
<article><h3>画面上限</h3>${facts([
    ...Object.entries(ceiling.passRateByLevel).map(([n, t]) => [`${n} 级通过率`, frac(t)]),
    ['对拍余量', ceiling.parityHeadroom ? `最小 ${fmt(ceiling.parityHeadroom.minMargin, 4)}（${fmt(ceiling.parityHeadroom.count, 0)} 项，${fmt(ceiling.parityHeadroom.belowThreshold, 0)} 项在门限外）` : '没有数据'],
    ...(rulers ?? [['三把能量尺子', '没有数据']]),
    ['盲选', ceiling.blindPick ? `赢或平 ${fmt(ceiling.blindPick.winsOrTies, 0)} / ${fmt(ceiling.blindPick.total, 0)}（${pct(ceiling.blindPick.rate)}）` : '没有数据'],
  ])}</article>
<article><h3>无人值守成功率</h3>${facts([
    ['委托与考题作业', `${fmt(un.succeeded, 0)} / ${fmt(un.total, 0)}（${pct(un.rate)}）`],
    ['亲手模式自选模板（单列，不计入上面）', `${fmt(un.selfSelected.succeeded, 0)} / ${fmt(un.selfSelected.total, 0)}（${pct(un.selfSelected.rate)}）`],
  ])}<p class="note">基础谓词全过且人工介入 0 次才算成功。</p></article>
<article><h3>速度与成本</h3>${facts([
    ['每秒成片的墙钟秒', fmt(cost.wallSecPerFilmSec, 2)],
    ['每秒成片的显卡秒', `${fmt(cost.gpuSecPerFilmSec, 2)}${cost.gpuIsLowerBound ? '（有的行没有实测，只是下限）' : ''}`],
    ['每秒成片的 token', fmt(cost.tokensPerFilmSec, 0)],
    ...Object.entries(cost.tokensByTierPerFilmSec ?? {}).map(([tier, value]) => [`其中 ${tier} 档`, fmt(value, 0)]),
    ['渲帧数 ÷ 交付帧数', fmt(cost.renderedPerDelivered, 2)],
    ['平均迭代轮数', fmt(cost.meanRounds, 2)],
    ['出了成片的作业', `${fmt(cost.filmJobs, 0)} 个，共 ${fmt(cost.filmSeconds, 1)} 秒；账本 ${fmt(cost.totals.count, 0)} 行`],
  ])}</article>
<article><h3>可控与可复现</h3>${facts([
    ['纯函数门通过率', frac(control.pureFunctionGate)],
    ['局部性', frac(control.locality)],
    ['重建：同机比哈希', frac(control.rebuild.exact)],
    ['重建：跨机容差', frac(control.rebuild.tolerance)],
    ['旧作品夜间重建', frac(control.rebuild.nightlyLegacy)],
    ...(control.governance ? governanceFacts(control.governance) : []),
    ...(control.nightlyRebuild
      ? [
        ['夜间重建总态', control.nightlyRebuild.ok ? '通过' : control.nightlyRebuild.deadlineTriggered ? '红灯（触发截止时间）' : control.nightlyRebuild.withinBudget === false ? '红灯（超预算）' : '红灯'],
        [
          '夜间作品覆盖',
          control.nightlyRebuild.coverage.mode === 'probe-only'
            ? '仅探针（未跑已发布作品）'
            : `${fmt(control.nightlyRebuild.coverage.passedWorks, 0)} / ${fmt(control.nightlyRebuild.coverage.coveredWorks.length, 0)} 通过（登记 ${fmt(control.nightlyRebuild.coverage.totalWorks, 0)} 部${control.nightlyRebuild.coverage.mode === 'split-half' ? `，轮跑一半，次日待跑 ${control.nightlyRebuild.coverage.nextDayWorks.join('、') || '无'}` : control.nightlyRebuild.coverage.mode === 'subset' ? `，指定子集 ${control.nightlyRebuild.coverage.coveredWorks.join('、') || '无'}` : control.nightlyRebuild.coverage.coveredWorks.length === control.nightlyRebuild.coverage.totalWorks ? '，全量覆盖' : '，未全量覆盖'}）`,
        ],
        [
          '夜间哈希 / 容差',
          `哈希 ${label(NIGHTLY_STATUS_LABEL, control.nightlyRebuild.hashStatus)} / 容差 ${label(NIGHTLY_STATUS_LABEL, control.nightlyRebuild.toleranceStatus)}`,
        ],
        [
          '夜间耗时与预算占比',
          `${fmt(control.nightlyRebuild.wallMs / 1000, 2)} 秒 / ${fmt(control.nightlyRebuild.budgetMaxWallSec, 0)} 秒（${pct(control.nightlyRebuild.budgetUtilizationRatio)}）`,
        ],
        ['夜间报告与时间戳', `${control.nightlyRebuild.reportPath}（${control.nightlyRebuild.recordedAt}）`],
      ]
      : []),
  ])}</article>
</div>`;

  const coreShare = board.coreFrameShare === undefined ? readFrameMeta(undefined) : readCoreFrameShare(board.coreFrameShare, '看板的 coreFrameShare');
  const coreShareHtml = h`<div class="cards">
${FILM_TYPES.map(({ id, label: typeLabel }) => {
    const item = coreShare.byFilmType[id];
    return h`<article data-film-type="${id}"><h3>${typeLabel}</h3>${facts([
      ['核心出帧占比', sharePct(item.coreFrames, item.totalFrames)],
      ['帧数', `${fmt(item.coreFrames, 0)} / ${fmt(item.totalFrames, 0)} 帧`],
    ])}</article>`;
  })}
</div>
${facts([
    ['总计', `${sharePct(coreShare.overall.coreFrames, coreShare.overall.totalFrames)}（${fmt(coreShare.overall.coreFrames, 0)} / ${fmt(coreShare.overall.totalFrames, 0)} 帧）`],
  ])}
<p class="note">口径仅认宿主每帧元数据 source.renderer === "core"，不采信作业自报；接管过门前每格为 0 亦照样显示。</p>`;

  const coreVsCycles = board.coreVsCycles === undefined ? readCoreVsCycles(undefined) : readCoreVsCyclesSnapshot(board.coreVsCycles, '看板的 coreVsCycles');
  const cvcSummaryRows = FILM_TYPES.map(({ id, label: typeLabel }) => {
    const item = coreVsCycles.byFilmType[id];
    return h`<tr><th scope="row">${typeLabel}</th><td>L${fmt(item.maxPassedLevel, 0)} / L${fmt(coreVsCycles.maxLevel, 0)}</td><td>${fmt(item.sceneCount, 0)}</td><td>${fmt(item.blockedCount, 0)}</td></tr>`;
  });
  const cvcSceneRows = coreVsCycles.scenes.length
    ? coreVsCycles.scenes.map((scene) => {
      const levelClass = scene.blockedAtLevel !== null ? 'fail' : scene.passedLevel > 0 ? 'pass' : 'unrun';
      const badge = scene.blockedAtLevel !== null
        ? h`<span class="badge fail">L${fmt(scene.blockedAtLevel, 0)} ${label(BLOCKED_REASON_LABEL, scene.blockedReason)}（退回 L${fmt(scene.passedLevel, 0)}）</span>`
        : h`<span class="badge pass">连续通过至 L${fmt(scene.passedLevel, 0)}</span>`;
      const ratioText = (v) => `${fmt(v, v < 0.01 ? 4 : 2)}x`;
      const speedRatioCell = scene.speed ? `${ratioText(scene.speed.speedRatio)}（核心/Cycles ${ratioText(scene.speed.coreOverCyclesRatio)}）` : '—';
      const timingCell = scene.speed ? `${fmt(scene.speed.coreMs, 2)} ms / ${fmt(scene.speed.cyclesMs, 2)} ms` : '—';
      const gpuCell = scene.speed ? scene.speed.gpu : '—';
      const samplesCell = scene.speed ? `${fmt(scene.speed.samples, 0)} spp` : '—';
      const resolutionCell = scene.speed ? `${fmt(scene.speed.resolution[0], 0)}×${fmt(scene.speed.resolution[1], 0)}` : '—';
      const packCell = scene.pack ? scene.pack.map(p => `${p.gpu}：${fmt(p.msPerFrame / 1000, 3)} 秒（${fmt(p.frames, 0)} 帧，${fmt(p.resolution[0], 0)}×${fmt(p.resolution[1], 0)}）`).join('；') : '—';
      return h`<tr><td>${scene.filmTypeLabel}</td><th scope="row">${scene.scene}</th><td class="${levelClass}">L${fmt(scene.passedLevel, 0)} / L${fmt(coreVsCycles.maxLevel, 0)}</td><td>${badge}</td><td>${speedRatioCell}</td><td>${timingCell}</td><td>${gpuCell}</td><td>${samplesCell}</td><td>${resolutionCell}</td><td>${packCell}</td></tr>`;
    })
    : [h`<tr><td colspan="10" class="unrun">暂无核心对 Cycles 门控读数（接管过门前显示零态）</td></tr>`];
  const coreVsCyclesHtml = h`<div class="scroll"><table data-core-vs-cycles-summary>
<caption>按四类片型汇总：最高连续过级（0–8 级）、已测场景数与阻塞/退级场景数。</caption>
<thead><tr><th scope="col">片型</th><th scope="col">最高连续过级</th><th scope="col">已测场景数</th><th scope="col">阻塞/退级场景数</th></tr></thead>
<tbody>${cvcSummaryRows}</tbody>
<tfoot><tr><th scope="row">总计</th><td>L${fmt(coreVsCycles.overall.maxPassedLevel, 0)} / L${fmt(coreVsCycles.maxLevel, 0)}</td><td>${fmt(coreVsCycles.overall.sceneCount, 0)}</td><td>${fmt(coreVsCycles.overall.blockedCount, 0)}</td></tr></tfoot>
</table></div>
<div class="scroll"><table data-core-vs-cycles-scenes>
<caption>逐场景阶梯过级与同场景同采样速度比（速度比旁并排展示显卡、采样数与分辨率）。</caption>
<thead><tr><th scope="col">片型</th><th scope="col">场景</th><th scope="col">当前阶梯级数</th><th scope="col">门控/退级标记</th><th scope="col">速度比（Cycles / 核心）</th><th scope="col">核心耗时 / Cycles 耗时</th><th scope="col">显卡</th><th scope="col">采样数</th><th scope="col">分辨率</th><th scope="col">每帧打包（按显卡）</th></tr></thead>
<tbody>${cvcSceneRows}</tbody>
</table></div>
<p class="note">阶梯过级仅按 1–8 级逐级门控计算，不采信自报级别；任一级判红（fail）、未定线（unset）或缺级时即在该级截断并退回上一级；速度比必须并排注明显卡、采样数与分辨率。</p>`;

  const grid = h`<div class="scroll"><table>
<caption>每格是这道题在这个帧源、这个做题模型上最新一次的得分（0 到 1）。写着「${UNSUPPORTED_REASON}」的格和没跑的格不进任何均分；做题出错、超时、预期失败记 0 分，照算。</caption>
<thead><tr><th scope="col">考题</th>${matrix.columns.map((column) => h`<th scope="col">${who(column)}</th>`)}<th scope="col">行均分</th></tr></thead>
<tbody>${matrix.rows.map((row) => {
    const hiddenLabel = row.hidden
      ? (typeof row.title === 'string' && /^隐藏题 #[1-9]\d*$/.test(row.title)
        ? row.title
        : `隐藏题 ${row.questionId}`)
      : row.questionId;
    return h`<tr><th scope="row">${hiddenLabel} <small>${fmt(row.level, 0)} 级</small>${row.hidden ? '' : h` ${row.title ?? ''}`}${row.expectedFail ? h`<span class="badge">预期失败</span>` : ''}${row.calibrationChanged ? h`<span class="badge">今日校准变更</span>` : ''}</th>${row.cells.map(cellHtml)}<td>${fmt(row.rowMean)}</td></tr>`;
  })}</tbody>
<tfoot><tr><th scope="row">列均分</th>${matrix.columns.map((column) => h`<td>${fmt(column.mean)}</td>`)}<td>${fmt(matrix.overallMean)}</td></tr></tfoot>
</table></div>
${facts([
    ['总均分', `${fmt(matrix.overallMean)}（${fmt(matrix.scoredCells, 0)} 格计分，${fmt(matrix.unsupportedCells, 0)} 格帧源没有这项能力，${fmt(matrix.unrunCells, 0)} 格没跑）`],
    ...matrix.sourceMeans.map((s) => [h`帧源 ${label(NAME_LABEL, s.source)} 均分`, `${fmt(s.mean)}（${fmt(s.scoredCells, 0)} 格）`]),
    ...matrix.modelMeans.map((m) => [h`模型 ${label(NAME_LABEL, m.model)} 均分`, `${fmt(m.mean)}（${fmt(m.scoredCells, 0)} 格）`]),
  ])}`;

  const { cards, examCoverage: exam, priorsVerified: priors, packParity: pack, harvest: got } = progress;
  const integration = h`<div class="cards">
<article><h3>卡的数量与状态分布</h3>${facts([
    ['复现过及以上', fmt(cards.reproducedOrAbove, 0)], ['其中量测通过及以上', fmt(cards.verifiedOrAbove, 0)], ['其中成片验证过', fmt(cards.productionProven, 0)],
    ['只读过的占位卡（单独数）', fmt(cards.readOnlyPlaceholders, 0)], ['候选卡（单独数）', fmt(cards.candidates, 0)],
  ])}</article>
<article><h3>考题覆盖</h3>${facts([
    ['可判分的题', `${fmt(exam.scorableQuestions.scorable, 0)} / ${fmt(exam.scorableQuestions.total, 0)}`],
    ['挂了题的卡', `${fmt(exam.cardsWithExam.withExam, 0)} / ${fmt(exam.cardsWithExam.total, 0)}（${pct(exam.cardsWithExam.ratio)}）`],
    ...exam.perQuestion.map((q) => [h`${q.questionId} 要的卡到量测通过`, q.noCardNeeds ? '不要卡' : `${fmt(q.verified, 0)} / ${fmt(q.needs, 0)}（${pct(q.ratio)}）`]),
  ])}</article>
<article><h3>参数的验证比例</h3>${facts([['在我方栈里读回过', `${fmt(priors.verifiedCount, 0)} / ${fmt(priors.baselineTotal, 0)}（${pct(priors.ratio)}）`], ['已迁入的明细条数', fmt(priors.detailCount, 0)]])}</article>
<article><h3>原包立靶覆盖</h3>${facts([['过了确定性验收的包', `${fmt(pack.verifiedPacks, 0)} / ${fmt(pack.totalPacks, 0)}`], ['跑过消融的开关', `${fmt(pack.ablatedSwitches, 0)} / ${fmt(pack.totalSwitches, 0)}`]])}</article>
<article><h3>收获率</h3>${facts([['起草的候选', fmt(got.drafted, 0)], ['晋升', fmt(got.promoted, 0)], ['归档', fmt(got.archived, 0)], ['走到复现过的候选', fmt(got.reproducedPromotions, 0)]])}</article>
</div>
<div class="scroll"><table><caption>卡按类别 × 落点 × 状态（一张卡有几个落点就数几次）</caption>
<thead><tr><th scope="col">类别</th><th scope="col">落点</th><th scope="col">状态</th><th scope="col">张数</th></tr></thead>
<tbody>${cards.distribution.map((d) => h`<tr><td>${d.category}</td><td>${d.livesIn}</td><td>${label(CARD_LABEL, d.status)}</td><td>${fmt(d.count, 0)}</td></tr>`)}</tbody></table></div>`;

  const { expectedFailQuestions: expected, staleReproducedCards: stale } = reverse;
  const repeatMetric = board.scoreboardMetric === undefined ? null : readScoreboardMetric(board.scoreboardMetric, '看板的 scoreboardMetric');
  const repeatRows = repeatMetric
    ? [
      ...(repeatMetric.weekStart && repeatMetric.weekEnd ? [['统计自然周', `${repeatMetric.weekStart} 至 ${repeatMetric.weekEnd}`]] : []),
      ['重复打回率（应当下降）', pct(repeatMetric.repeatRate)],
      ['重复打回 / 总打回', `${fmt(repeatMetric.repeatCount, 0)} / ${fmt(repeatMetric.total, 0)}`],
      ['首次打回', fmt(repeatMetric.firstTimeCount, 0)],
    ]
    : [];
  const repeatHtml = repeatMetric ? h`<article><h3>周重复打回率</h3>${facts(repeatRows)}</article>` : h``;
  const reverseHtml = h`<div class="cards">
<article><h3>预期失败的题</h3>${facts([['数量（应当先涨后跌）', fmt(expected.count, 0)], ['题号', expected.ids.join('、') || '没有']])}</article>
<article><h3>停在复现过超过 ${fmt(stale.thresholdDays, 0)} 天的卡</h3>${facts([['数量（应当接近 0）', fmt(stale.count, 0)], ['卡', stale.ids.join('、') || '没有'], ['没写日期、算不了的', stale.undated.join('、') || '没有']])}<p class="note">只读过的占位卡和候选卡不算欠账。</p></article>
${repeatHtml}
</div>`;

  const trend = h`<div class="scroll"><table><caption>每天一行；同一天重跑覆盖当天那行。</caption>
<thead><tr><th scope="col">日期</th><th scope="col">计分格</th><th scope="col">总均分</th>${[1, 2, 3, 4, 5].map((n) => h`<th scope="col">${n} 级</th>`)}<th scope="col">无人值守</th><th scope="col">每秒成片墙钟秒</th><th scope="col">复现过及以上</th><th scope="col">量测通过及以上</th><th scope="col">参数验证</th><th scope="col">预期失败题</th><th scope="col">滞留卡</th><th scope="col">校准变更</th></tr></thead>
<tbody>${board.history.map((row) => h`<tr><th scope="row">${row.asOf}</th><td>${fmt(row.scoredCells, 0)}</td><td>${fmt(row.overallMean)}</td>${[1, 2, 3, 4, 5].map((n) => h`<td>${pct(row.passRateByLevel?.[n])}</td>`)}<td>${pct(row.unattendedRate)}</td><td>${fmt(row.wallSecPerFilmSec, 2)}</td><td>${fmt(row.cardsReproducedOrAbove, 0)}</td><td>${fmt(row.cardsVerifiedOrAbove, 0)}</td><td>${pct(row.priorsVerifiedRatio)}</td><td>${fmt(row.expectedFailQuestions, 0)}</td><td>${fmt(row.staleReproducedCards, 0)}</td><td>${Array.isArray(row.calibrationChanged) && row.calibrationChanged.length ? row.calibrationChanged.join('、') : ''}</td></tr>`)}</tbody></table></div>`;

  const takeover = board.hardSurfaceTakeover === undefined ? null : readHardSurfaceTakeover(board.hardSurfaceTakeover, board.asOf, '看板的 hardSurfaceTakeover');
  const takeoverSection = takeover
    ? h`<section data-section="hard-surface-takeover"><h2>硬表面接管门控</h2>
<div class="cards">
<article><h3>接管判定与路由</h3>${facts([
      ['接管结论', takeover.approved ? '已过门（默认走 core）' : '未过门（维持 blender）'],
      ['签发时刻', takeover.decidedAt],
      ['默认帧源', takeover.routing.defaultSource],
      ['旧帧源角色', label(TAKEOVER_ROLE_LABEL, takeover.routing.legacyRole)],
      ['四周并行对照剩余天数', takeover.routing.takeoverActive ? `${fmt(takeover.routing.comparisonDaysRemaining, 0)} 天` : '—'],
    ])}</article>
<article><h3>四道硬门汇总</h3>${facts([
      ['第 8 级盲选', `${takeover.gates.blind.waived ? '免除（负责人决定），作废那次' : takeover.gates.blind.passed ? '通过' : '未通过'}（辨认 ${fmt(takeover.gates.blind.correctCount, 0)} / ${fmt(takeover.gates.blind.effectiveSampleSize, 0)}，拒绝线 ≥ ${fmt(takeover.gates.blind.kCritFailAtOrAbove, 0)}）`],
      ['速度门', `${takeover.gates.speed.passed ? '通过' : '未通过'}（稳态 ${fmt(takeover.gates.speed.steadySecPerFrame, 2)}s ≤ ${fmt(takeover.gates.speed.limitSteadySec, 2)}s，打包 ${fmt(takeover.gates.speed.packSecPerFrame, 2)}s ≤ ${fmt(takeover.gates.speed.limitPackSec, 2)}s）`],
      ['场景包对拍', `${takeover.gates.packParity.passed ? '通过' : '未通过'}（${fmt(takeover.gates.packParity.sceneCount, 0)} 场景，最大通道差 ${fmt(takeover.gates.packParity.maxChannelDiff, 6)} ≤ ${fmt(takeover.gates.packParity.limitDiff, 4)}）`],
      ['隐藏场景第 5 级', `${takeover.gates.hiddenLevel5.passed ? '通过' : '未通过'}（${fmt(takeover.gates.hiddenLevel5.passedSceneCount, 0)} / ${fmt(takeover.gates.hiddenLevel5.sceneCount, 0)} 场通过，负对照 ${fmt(takeover.gates.hiddenLevel5.negativeControlsCaughtCount, 0)} / ${fmt(takeover.gates.hiddenLevel5.sceneCount, 0)}，场景名已隐去）`],
    ])}</article>
</div></section>`
    : h``;

  return h`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>北冥看板 ${board.asOf}</title>
<style>${new Markup(STYLE)}</style>
</head>
<body>
<header><h1>北冥看板</h1><p class="note">截至 <time>${board.asOf}</time>，由结果文件生成（${board.format}）。</p></header>
<main>
<section><h2>四个指标</h2>${indicators}</section>
<section><h2>核心出帧占比</h2>${coreShareHtml}</section>
${takeoverSection}<section data-section="core-vs-cycles"><h2>核心对 Cycles</h2>${coreVsCyclesHtml}</section>
<section><h2>考题 × 帧源 × 做题模型</h2>${grid}</section>
<section><h2>整合进度</h2>${integration}</section>
<section><h2>反向指标</h2>${reverseHtml}</section>
<section><h2>每日趋势</h2>${trend}</section>
</main>
</body>
</html>
`.html;
}

/** 离线静态页：一份自包含的 HTML（内联样式，没有脚本、外链和网络资源），动态文字全部转义。入参同样过纯数据与泄露门禁。 */
export function renderBoardHtml(board, options) {
  const takeoverVerify = readTakeoverVerifyOptions(options, [
    'takeoverRecord', 'takeoverExpectedDigest', 'takeoverExpectedCommit', 'takeoverAllowUntrustedOffline',
  ]);
  const checked = checkBoard(board, takeoverVerify);
  return shaped(() => page(checked));
}

/* ---------------- 命令行 ---------------- */

// 做题目录等是做题方能写的地方，里面的 JSON 不当成绩读
const RUN_PRIVATE_DIRS = new Set(['worktree', 'session', 'tmp', 'transcript', '.git', 'node_modules']);
const CARD_SKIP_DIRS = new Set(['.git', 'node_modules', 'priors-data']);
const EXTRA_KEYS = ['sourceCapabilities', 'jobs', 'parity', 'energy', 'blindPicks', 'pureFunctionGate', 'locality', 'rebuild', 'nightlyRebuild', 'governance', 'packParity', 'harvest', 'scoreboardMetric', 'frameMeta', 'coreVsCycles'];
function shownPath(s) {
  return /^(?:[\\/]|file:|~[\\/]|[a-z]:[\\/])/i.test(s) || hasPrivateText(s) ? '<路径已隐去>' : s;
}
const wrong = (message) => usageError(safeMsg(message), '加 --help 查看用法', 'usage.bad-argument');
function cliPath(p, what) {
  if (hasPrivateMarker(p)) throw wrong(`${what}路径含有私有目录或标记，不读写`);
  return p;
}
const DEFAULT_SKIP_DIRS = new Set(['.git', 'node_modules']);
const errCode = (e, fallback) => (e !== null && typeof e === 'object' && Object.hasOwn(e, 'code') && typeof e.code === 'string' ? e.code : fallback);
function statSafe(target, what) {
  try { return fs.statSync(target, { throwIfNoEntry: false }) ?? null; } catch (e) {
    throw wrong(`读不到${what} ${shownPath(target)}（${errCode(e, '读取失败')}）`);
  }
}

function rejectRawLeaks(raw, what) {
  const { overflow, leaks } = inspectRawJsonLeaks(raw);
  if (overflow) throw wrong(`${what}含有超长词元，无法完成泄露扫描`);
  if (leaks.length) throw wrong(`${what}里有私有内容，不生成看板：${leaks.slice(0, 8).map((l) => `${l.code}@L${l.line}`).join('，')}`);
}

function readJsonFile(file, what, { scanRaw = true, rejectDuplicates = true } = {}) {
  let raw, data;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { throw wrong(`读不到${what} ${shownPath(file)}（${errCode(e, '读取失败')}）`); }
  // 不回显解析器的报错：它会带出错处的原文
  try { data = JSON.parse(raw); } catch { throw wrong(`${what} ${shownPath(file)} 不是合法的 JSON`); }
  if (scanRaw) rejectRawLeaks(raw, what);
  if (rejectDuplicates && hasDuplicateJsonKeys(raw)) throw wrong(`${what} ${shownPath(file)} 含有重复的 JSON 键`);
  return { raw, data };
}

function jsonFilesIn(dir, what, skipDirs = DEFAULT_SKIP_DIRS, readOpts = { scanRaw: false, rejectDuplicates: false }) {
  if (!statSafe(dir, what)?.isDirectory()) throw wrong(`${what} ${shownPath(dir)} 不是目录`);
  const found = [];
  (function visit(cur) {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch (e) {
      throw wrong(`读不到${what} ${shownPath(cur)}（${errCode(e, '读取失败')}）`);
    }
    for (const entry of entries) {
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) visit(cliPath(abs, what));
      } else if (entry.isFile() && entry.name.endsWith('.json') && !entry.name.endsWith('.schema.json')) {
        found.push({ abs: cliPath(abs, what), rel: path.relative(dir, abs).split(path.sep).join('/') });
      }
    }
  })(dir);
  return found.sort((a, b) => cmp(a.rel, b.rel)).map((entry) => ({ ...entry, ...readJsonFile(entry.abs, what, readOpts) }));
}

function assertNoOutputCollision(dir, names, protectedInputs) {
  const resolvedDir = (() => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } })();
  const norm = (p) => (process.platform === 'win32' || process.platform === 'darwin' ? path.resolve(p).toLowerCase() : path.resolve(p));
  for (const name of [...names, 'history.json.lock']) {
    const candidate = path.join(resolvedDir, name);
    const candNorm = norm(candidate);
    let candStat = null;
    try { candStat = fs.lstatSync(candidate); } catch { /* 目标尚未落盘 */ }
    if (candStat?.isSymbolicLink()) {
      throw wrong('看板输出目标或锁文件不能为符号链接');
    }
    if (!Array.isArray(protectedInputs) || !protectedInputs.length) continue;
    for (const item of protectedInputs) {
      const samePath = candNorm === norm(item.realPath);
      const sameInode = candStat !== null && candStat.dev === item.dev && candStat.ino === item.ino && item.ino !== 0;
      if (samePath || sameInode) {
        throw wrong('输入接管记录与看板输出目标指向同一文件，拒绝覆盖原始证据');
      }
    }
  }
}

export function readTakeoverRecordFile(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) throw wrong('--takeover-record 不能为空路径');
  const target = cliPath(rawPath, '接管记录');
  let realParent;
  try { realParent = fs.realpathSync(path.dirname(target)); } catch (e) {
    throw wrong(`读不到接管记录 ${shownPath(target)}（${errCode(e, '读取失败')}）`);
  }
  cliPath(realParent, '接管记录');
  const leaf = path.basename(target);
  if (!leaf || leaf === '.' || leaf === '..') throw wrong(`接管记录 ${shownPath(target)} 必须是普通文件`);
  const candidate = path.join(realParent, leaf);
  let lst;
  try { lst = fs.lstatSync(candidate); } catch (e) {
    throw wrong(`读不到接管记录 ${shownPath(target)}（${errCode(e, '读取失败')}）`);
  }
  if (lst.isSymbolicLink() || !lst.isFile()) throw wrong(`接管记录 ${shownPath(target)} 必须是普通文件`);
  let fd;
  try {
    fd = fs.openSync(candidate, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (e) {
    throw wrong(`读不到接管记录 ${shownPath(target)}（${errCode(e, '读取失败')}）`);
  }
  let st;
  let raw;
  try {
    st = fs.fstatSync(fd);
    if (!st.isFile() || st.dev !== lst.dev || st.ino !== lst.ino) {
      throw wrong(`接管记录 ${shownPath(target)} 在打开前后发生变化或不是普通文件`);
    }
    raw = fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  const realPath = fs.realpathSync(candidate);
  cliPath(realPath, '接管记录');
  let postStat;
  try { postStat = fs.lstatSync(realPath); } catch (e) {
    throw wrong(`读不到接管记录 ${shownPath(target)}（${errCode(e, '读取失败')}）`);
  }
  if (postStat.isSymbolicLink() || !postStat.isFile() || postStat.dev !== st.dev || postStat.ino !== st.ino) {
    throw wrong(`接管记录 ${shownPath(target)} 真实路径与已打开文件不一致`);
  }
  let data;
  try { data = JSON.parse(raw); } catch { throw wrong(`接管记录 ${shownPath(target)} 不是合法的 JSON`); }
  if (hasDuplicateJsonKeys(raw)) throw wrong(`接管记录 ${shownPath(target)} 含有重复的 JSON 键`);
  return { raw, data, realPath, dev: st.dev, ino: st.ino };
}

// 在同一把锁下读历史、合并当天并发布三份文件。历史最后替换，重试仍能从上次完整的历史恢复。
function publishBoard(outDir, inputs, { protectedInputs = [] } = {}) {
  const names = ['board.json', 'index.html', 'history.json'];
  assertNoOutputCollision(outDir, names, protectedInputs);
  const fresh = buildBoard(inputs);
  fs.mkdirSync(outDir, { recursive: true });
  return withFileLock(path.join(outDir, 'history.json'), (locked) => {
    const history = locked();
    const dir = path.dirname(history);
    assertNoOutputCollision(dir, names, protectedInputs);
    const existing = listRegularTargets(dir, names, () => {
      throw wrong('看板输出目标必须是普通文件');
    });
    let priorIdentities = [];
    if (inputs.maskHiddenIds && existing.includes('board.json')) {
      try {
        priorIdentities = extractIdentitiesFromBoardSnapshot(JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')));
      } catch { /* 旧看板损坏时不采信，由严格身份校验决定是否拦截 */ }
    }
    const mergedIdentities = [...(Array.isArray(inputs.historyIdentities) ? inputs.historyIdentities : []), ...priorIdentities];
    const board = existing.includes('history.json')
      ? buildBoard({
          ...inputs,
          history: readJsonFile(history, '已有的历史').data,
          ...(mergedIdentities.length ? { historyIdentities: mergedIdentities } : {}),
        })
      : fresh;
    publishFilesAtomic(dir, names, {
      'board.json': `${JSON.stringify(board, null, 2)}\n`,
      'index.html': renderBoardHtml(board),
      'history.json': `${JSON.stringify(board.history, null, 2)}\n`,
    }, { prefix: '.board-', existing });
    return board;
  });
}

function extractCoreVsCyclesFileEntries(data) {
  if (Array.isArray(data)) return data;
  if (isObj(data) && Object.hasOwn(data, 'entries') && !Object.hasOwn(data, 'filmType')) {
    if (!Array.isArray(data.entries)) throw wrong('核心对 Cycles 结果文件的 entries 必须是数组');
    return data.entries;
  }
  if (isObj(data) && Object.hasOwn(data, 'filmType') && Object.hasOwn(data, 'scene')) return [data];
  throw wrong('核心对 Cycles 结果文件必须是条目数组、单条场景对象或含 entries 数组的对象');
}

function nightlyReportGovernance(data) {
  const attached = data.boardControllability.governance;
  if (data.governance === undefined) return attached;
  const at = '夜间报告的治理快照';
  const panel = obj(intake(data.governance, at), at);
  if (panel.format !== 'nightly-governance/0.1') throw wrong('夜间报告的治理快照版本无效');
  delete panel.format;
  const changes = obj(panel.breakingChanges, at);
  if (!Array.isArray(changes.entries)) throw wrong('夜间报告缺少契约变更明细');
  const entries = list(changes.entries, at);
  const ids = new Set();
  const breaking = entries.filter(entry => {
    const row = obj(entry, at);
    const id = text(row.id, at);
    if (!id.trim() || ids.has(id)) throw wrong('夜间报告的契约变更 id 缺失或重复');
    ids.add(id);
    return oneOf(row.kind, ['breaking', 'optional'], at) === 'breaking';
  }).length;
  if (changes.count !== breaking) throw wrong('夜间报告的变更次数与明细不符');
  delete changes.entries;
  const u = panel.usageBudget;
  if (u !== null) {
    obj(u, at);
    const plan = budgetPlan(u.dayType, at);
    const columns = only(obj(u.columns, at), Object.keys(plan), at);
    let spent = 0, complete = true;
    for (const [key, planned] of Object.entries(plan)) {
      const column = only(obj(columns[key], at), ['planned', 'actual', 'delta'], at);
      const tokens = column.actual === null ? null : budgetTokens(column.actual, at);
      if (column.planned !== planned || column.delta !== (tokens === null ? null : (tokens - planned * 10_000) / 10_000)) {
        throw wrong('夜间报告的分栏计划或差额与实耗不符');
      }
      if (tokens === null) complete = false;
      else spent += tokens;
    }
    if (!Object.hasOwn(u, 'knownSpent')) u.knownSpent = spent / 10_000;
    if (budgetTokens(u.knownSpent, at) !== spent || u.totalActual !== (complete ? u.knownSpent : null)) {
      throw wrong('夜间报告的日预算合计与分栏实耗不符');
    }
    delete u.columns;
    delete u.cutoverSteps;
  }
  readGovernance(panel, at);
  if (attached !== undefined) {
    const other = readGovernance(intake(attached, at), at);
    for (const summary of [panel, other]) {
      if (summary.usageBudget) summary.usageBudget.knownSpent ??= summary.usageBudget.totalActual ?? 0;
    }
    if (!isDeepStrictEqual(panel, other)) throw wrong('夜间报告与看板的治理摘要不一致');
  }
  return panel;
}

function extractNightlyReportInput(data) {
  if (!isObj(data)) throw wrong('夜间重建报告文件必须是 JSON 对象');
  if (data.format === 'nightly-rebuild-report/0.1') {
    if (!isObj(data.boardControllability) || !isObj(data.boardControllability.nightlyRebuild)) {
      throw wrong('夜间重建报告缺少 boardControllability.nightlyRebuild 字段');
    }
    if (typeof data.ok !== 'boolean') {
      throw wrong('夜间重建报告缺少布尔字段 ok');
    }
    if (data.pass !== undefined && data.pass !== data.ok) {
      throw wrong('夜间重建报告顶层 pass 与 ok 不一致');
    }
    if (data.exitCode !== undefined && (data.exitCode === 0) !== data.ok) {
      throw wrong('夜间重建报告顶层 exitCode 与 ok 不一致');
    }
    if (data.boardControllability.nightlyRebuild.ok !== data.ok) {
      throw wrong('夜间重建报告顶层 ok 与 boardControllability.nightlyRebuild.ok 不一致');
    }
    return {
      nightlyRebuild: data.boardControllability.nightlyRebuild,
      governance: nightlyReportGovernance(data),
      rebuild: isObj(data.boardControllability.rebuild) ? data.boardControllability.rebuild : null,
    };
  }
  if (isObj(data.nightlyRebuild)) {
    return {
      nightlyRebuild: data.nightlyRebuild,
      governance: data.governance,
      rebuild: isObj(data.rebuild) ? data.rebuild : null,
    };
  }
  if (Object.hasOwn(data, 'ok') && Object.hasOwn(data, 'recordedAt') && Object.hasOwn(data, 'coverage')) {
    return { nightlyRebuild: data, rebuild: null };
  }
  throw wrong('夜间重建报告文件必须是 nightly-rebuild-report/0.1、board-controllability.json 或 nightlyRebuild 对象');
}

const BUILD = {
  spec: {
    summary: '生成看板：board.json（bench-board/0.1）、history.json（每天一行）、index.html（离线静态页）',
    usage: 'node beiming/bench/board.mjs build --out-dir <目录> [--as-of <YYYY-MM-DD>] [参数]',
    options: {
      'as-of': { type: 'string', placeholder: '日期', desc: '看板是哪一天的（YYYY-MM-DD）；不写取 UTC 当天' },
      'out-dir': { type: 'string', placeholder: '目录', desc: '写到哪里；里面已有的 history.json 会接着往下记' },
      'questions-dir': { type: 'string', placeholder: '目录', desc: '题目文件（question/0.1），递归找 .json' },
      'results-dir': { type: 'string', placeholder: '目录', desc: '跑题器的运行根，递归找 bench-result/0.1（做题目录里的不读）' },
      ledger: { type: 'string', placeholder: '文件', desc: '作业账本 ledger.jsonl（job-ledger/0.1）' },
      'cards-dir': { type: 'string', placeholder: '目录', desc: '技术卡目录，递归找 card.json' },
      priors: { type: 'list', placeholder: '文件,…', desc: '先验表（priors/0.1），可以写几份' },
      'core-vs-cycles': { type: 'string', placeholder: '文件或目录', desc: '核心对 Cycles（G 组与 V19）结果 JSON 文件或目录' },
      'nightly-report': { type: 'string', placeholder: '文件', desc: '每日夜间重建报告 JSON（report.json 或 board-controllability.json）' },
      'takeover-record': { type: 'string', placeholder: '文件', desc: '硬表面接管记录 JSON（takeover-record/0.1），验签后投影公开摘要' },
      'takeover-expected-digest': { type: 'string', placeholder: 'sha256:...', desc: '接管记录的发布方可信摘要（生产必填）' },
      'takeover-expected-commit': { type: 'string', placeholder: 'commit', desc: '接管记录对应的发布提交号（生产必填）' },
      'takeover-allow-untrusted-offline': { type: 'boolean', desc: '显式允许无外部摘要的离线接管演练记录' },
      extra: { type: 'string', placeholder: '文件', desc: `别处来的数，一个 JSON 对象，键只能是 ${EXTRA_KEYS.join('、')}` },
      'mask-hidden-ids': { type: 'boolean', desc: '将隐藏题原始题号掩码为匿名编号（hidden-L<级>-<序号> / 隐藏题 #<序号>）' },
    },
    notes: ['输入里有 lab://、原包或案例库路径、exams-hidden、本机路径、裸哈希，或题目没过校验时不写任何文件（exit 2 / 4）。', '标准输出是一行 JSON 摘要。'],
  },
  handler: ({ opts }) => {
    if (!opts['out-dir']) throw usageError('缺少 --out-dir', '写 --out-dir <目录>', 'usage.missing-argument');
    const outDir = path.resolve(cliPath(opts['out-dir'], '输出目录'));
    // 纯函数不读墙钟：没写日期时在这里取一次 UTC 当天
    const inputs = { asOf: opts['as-of'] ?? new Date().toISOString().slice(0, 10), ...(opts['mask-hidden-ids'] ? { maskHiddenIds: true } : {}) };
    if (opts['questions-dir']) {
      inputs.questions = jsonFilesIn(cliPath(opts['questions-dir'], '题目目录'), '题目目录').filter(({ data }) => data?.format === QUESTION_FORMAT).map(({ raw, data, rel }) => {
        // 用原文校验：重复的键里夹带的泄露只有原文查得出。不回显逐条问题（隐藏题的内容可能在里面）
        if (!validateQuestion(raw).ok) throw contractError('contract.question-invalid', `题目文件 ${shownPath(rel)} 没过 ${QUESTION_FORMAT} 校验`, '用 beiming/bench 的 validateQuestion 看逐条问题，改完重跑');
        return data;
      });
    }
    if (opts['results-dir']) {
      inputs.results = jsonFilesIn(cliPath(opts['results-dir'], '结果目录'), '结果目录', RUN_PRIVATE_DIRS).filter(({ data }) => data?.format === RESULT_FORMAT)
        .map(({ raw, data, rel }) => {
          rejectRawLeaks(raw, '结果文件');
          if (hasDuplicateJsonKeys(raw)) throw wrong(`结果文件 ${shownPath(rel)} 含有重复的 JSON 键`);
          return data;
        });
    }
    if (opts.ledger) {
      const ledgerFile = cliPath(opts.ledger, '账本');
      if (!statSafe(ledgerFile, '账本')?.isFile()) throw wrong(`读不到账本 ${shownPath(ledgerFile)}`);
      let rawLedger;
      try { rawLedger = fs.readFileSync(ledgerFile, 'utf8'); } catch (e) { throw wrong(`读不到账本 ${shownPath(ledgerFile)}（${errCode(e, '读取失败')}）`); }
      inputs.ledger = [];
      for (const [index, line] of rawLedger.split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line);
          if (hasDuplicateJsonKeys(line)) throw wrong('重复的 JSON 键');
          inputs.ledger.push(normalizeLedgerEntry(entry));
        } catch {
          throw wrong(`账本第 ${index + 1} 行无效`);
        }
      }
    }
    if (opts['cards-dir']) {
      inputs.cards = jsonFilesIn(cliPath(opts['cards-dir'], '卡目录'), '卡目录', CARD_SKIP_DIRS).filter(({ rel, data }) => path.posix.basename(rel) === 'card.json' || data?.format === 'card/0.1')
        .map(({ raw, data, rel }) => {
          rejectRawLeaks(raw, '卡文件');
          if (hasDuplicateJsonKeys(raw)) throw wrong(`卡文件 ${shownPath(rel)} 含有重复的 JSON 键`);
          return data;
        });
    }
    if (opts.priors.length) inputs.priors = opts.priors.map((file) => readJsonFile(cliPath(file, '先验表'), '先验表').data);
    if (opts.extra) {
      const { data } = readJsonFile(cliPath(opts.extra, '补充数据'), '补充数据');
      if (!isObj(data) || !Object.keys(data).every((key) => EXTRA_KEYS.includes(key))) throw wrong(`--extra 要是一个对象，键只能是 ${EXTRA_KEYS.join('、')}`);
      Object.assign(inputs, data);
    }
    if (opts['core-vs-cycles']) {
      if (inputs.coreVsCycles !== undefined) throw wrong('--core-vs-cycles 与 --extra.coreVsCycles 不能同时提供');
      const target = cliPath(opts['core-vs-cycles'], '核心对 Cycles 结果');
      const st = statSafe(target, '核心对 Cycles 结果');
      if (!st || (!st.isFile() && !st.isDirectory())) throw wrong(`读不到核心对 Cycles 结果 ${shownPath(target)}`);
      inputs.coreVsCycles = st.isFile()
        ? extractCoreVsCyclesFileEntries(readJsonFile(target, '核心对 Cycles 结果').data)
        : jsonFilesIn(target, '核心对 Cycles 结果', DEFAULT_SKIP_DIRS, { scanRaw: true, rejectDuplicates: true })
          .flatMap(({ data }) => extractCoreVsCyclesFileEntries(data));
    }
    if (opts['nightly-report']) {
      if (inputs.nightlyRebuild !== undefined) throw wrong('--nightly-report 与 --extra.nightlyRebuild 不能同时提供');
      const target = cliPath(opts['nightly-report'], '夜间重建报告');
      if (!statSafe(target, '夜间重建报告')?.isFile()) throw wrong(`读不到夜间重建报告 ${shownPath(target)}`);
      const extracted = extractNightlyReportInput(readJsonFile(target, '夜间重建报告').data);
      inputs.nightlyRebuild = extracted.nightlyRebuild;
      if (extracted.governance !== undefined) {
        if (inputs.governance !== undefined) throw wrong('--nightly-report 与 --extra.governance 不能同时提供');
        inputs.governance = extracted.governance;
      }
      if (extracted.rebuild) {
        const cur = isObj(inputs.rebuild) ? inputs.rebuild : {};
        inputs.rebuild = {
          ...(extracted.rebuild.exact !== undefined && cur.exact === undefined ? { exact: extracted.rebuild.exact } : {}),
          ...(extracted.rebuild.tolerance !== undefined && cur.tolerance === undefined ? { tolerance: extracted.rebuild.tolerance } : {}),
          ...(extracted.rebuild.nightlyLegacy !== undefined && cur.nightlyLegacy === undefined ? { nightlyLegacy: extracted.rebuild.nightlyLegacy } : {}),
          ...cur,
        };
      }
    }
    const protectedInputs = [];
    if (opts['takeover-record'] !== undefined) {
      if (typeof opts['takeover-record'] !== 'string' || !opts['takeover-record'].trim()) {
        throw wrong('--takeover-record 不能为空路径');
      }
      if (opts['takeover-expected-digest'] !== undefined && !String(opts['takeover-expected-digest']).trim()) {
        throw wrong('--takeover-expected-digest 不能为空');
      }
      if (opts['takeover-expected-commit'] !== undefined && !String(opts['takeover-expected-commit']).trim()) {
        throw wrong('--takeover-expected-commit 不能为空');
      }
      const { raw, data, realPath, dev, ino } = readTakeoverRecordFile(opts['takeover-record']);
      protectedInputs.push({ realPath, dev, ino });
      const { overflow, leaks } = inspectRawJsonLeaks(raw);
      if (overflow) throw wrong('接管记录含有超长词元，无法完成泄露扫描');
      const nonHashLeaks = leaks.filter((l) => l.code !== 'bare-sha256');
      if (nonHashLeaks.length) throw wrong(`接管记录里有私有内容，不生成看板：${nonHashLeaks.slice(0, 8).map((l) => `${l.code}@L${l.line}`).join('，')}`);
      try {
        inputs.hardSurfaceTakeover = toPublicTakeoverSummary(data, {
          asOf: inputs.asOf,
          ...(opts['takeover-expected-digest'] !== undefined ? { expectedDigest: opts['takeover-expected-digest'] } : {}),
          ...(opts['takeover-expected-commit'] !== undefined ? { expectedCommit: opts['takeover-expected-commit'] } : {}),
          ...(opts['takeover-allow-untrusted-offline'] ? { allowUntrustedOffline: true } : {}),
        });
      } catch (e) {
        throw wrong(`接管记录校验未通过：${safeMsg(e?.message ?? '格式无效')}`);
      }
    } else if (opts['takeover-expected-digest'] !== undefined || opts['takeover-expected-commit'] !== undefined || opts['takeover-allow-untrusted-offline']) {
      throw wrong('--takeover-expected-digest / --takeover-expected-commit / --takeover-allow-untrusted-offline 必须配合 --takeover-record 使用');
    }
    let board;
    try {
      board = publishBoard(outDir, inputs, { protectedInputs });
    } catch (e) {
      if (errCode(e) === 'usage.bad-argument') throw wrong(e.message);
      if (typeof errCode(e) === 'string' && errCode(e).startsWith('contract.')) {
        throw contractError(errCode(e), e.message, typeof e.hint === 'string' ? e.hint : null);
      }
      throw wrong(`无法发布看板（${errCode(e, '读写失败')}）`);
    }
    const summary = {
      format: board.format, asOf: board.asOf,
      questions: inputs.questions?.length ?? 0, results: inputs.results?.length ?? 0, cards: inputs.cards?.length ?? 0, ledgerRows: inputs.ledger?.length ?? 0,
      priors: board.integrationProgress.priorsVerified.detailCount, historyRows: board.history.length,
      overallMean: board.matrix.overallMean, scoredCells: board.matrix.scoredCells, unsupportedCells: board.matrix.unsupportedCells,
      coreVsCyclesScenes: board.coreVsCycles?.overall.sceneCount ?? 0,
    };
    return { data: summary, outputs: ['board.json', 'history.json', 'index.html'], text: JSON.stringify(summary) };
  },
};

function sanitizeArgv(rawArgv) {
  const valueOpts = new Set(
    Object.entries(BUILD.spec.options)
      .filter(([, def]) => def.type !== 'boolean')
      .map(([name]) => name),
  );
  const boolOpts = new Set([
    'help',
    'json',
    ...Object.entries(BUILD.spec.options)
      .filter(([, def]) => def.type === 'boolean')
      .map(([name]) => name),
  ]);
  const redactArg = (arg) => {
    const value = arg.startsWith('--') ? arg.slice(2) : arg;
    const eq = value.indexOf('=');
    const rhs = eq >= 0 ? value.slice(eq + 1) : value;
    const sensitive = /sha256:/i.test(value) || /^[0-9a-f]{7,}$/i.test(rhs) || value.startsWith('takeover-expected-');
    if (sensitive || shownPath(value) !== value || (eq >= 0 && shownPath(rhs) !== rhs)) {
      return arg.startsWith('--') ? '--<已隐去>' : '<已隐去>';
    }
    return arg;
  };
  const out = [];
  let rest = false;
  let extraPos = 0;
  for (let i = 0; i < rawArgv.length; i += 1) {
    const arg = rawArgv[i];
    if (rest) { out.push(`第${++extraPos}项`); continue; }
    if (arg === '--') { out.push(arg); rest = true; continue; }
    if (i === 0 && arg === 'build') { out.push(arg); continue; }
    if (arg === '-h') { out.push(arg); continue; }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const name = eq > 0 ? arg.slice(2, eq) : arg.slice(2);
      if (boolOpts.has(name)) {
        out.push(eq > 0 ? `--${name}=x` : arg);
        continue;
      }
      if (valueOpts.has(name)) {
        out.push(arg);
        if (eq < 0 && rawArgv[i + 1] !== undefined && !(rawArgv[i + 1].startsWith('--') && rawArgv[i + 1].length > 2)) {
          out.push(rawArgv[++i]);
        }
        continue;
      }
      out.push(redactArg(arg));
      continue;
    }
    out.push(`第${++extraPos}项`);
  }
  return out;
}

// 是不是被直接执行：两边都解析掉软链再比
const isMain = () => { try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) await runCli({ command: 'beiming/bench/board.mjs', subcommands: { build: BUILD }, summary: '北冥看板', argv: sanitizeArgv(process.argv.slice(2)) });
