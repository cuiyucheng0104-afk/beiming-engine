// 看板、套卷与审片账本共用的原始 JSON 门禁与多文件原子发布原语。
// 不读墙钟，不引入外部依赖；写盘统一先校验全部目标为普通文件，经暂存目录与旧文件备份整组换入，失败逆序回滚并清理暂存目录。
import fs from 'node:fs';
import path from 'node:path';
import { scanQuestionLeaks } from './validate-question.mjs';

export function hasLocalPath(value) {
  const plain = value.normalize('NFKC').replace(/\p{Cf}/gu, '');
  return /file:\/|~[\\/]|(?<![a-z0-9])[a-z]:[\\/]|\\\\[^\\/\s]+[\\/][^\\/\s]+/i.test(plain)
    || /(?<![\p{L}\p{N}_.])(?<!https?:\/)\/(?:Users|home|tmp|var|private|etc|opt|Volumes|mnt|root|usr|proc|dev|bin|sbin|lib|Library|System|Applications)(?:[\\/]|$)/iu.test(plain);
}

export function hasPrivateMarker(value) {
  return scanQuestionLeaks(String(value)).some((leak) => leak.code !== 'local-path');
}

/** 严格仓库相对路径校验：禁止任意 `/` 开头（含 `/srv/` 等）、`..`、反斜杠、盘符、协议头、家目录与私有标记。 */
export function isSafeRepoRelativePath(value) {
  if (typeof value !== 'string' || !value || value.trim() !== value) return false;
  const plain = value.normalize('NFKC').replace(/\p{Cf}/gu, '');
  if (!plain || plain.startsWith('/') || plain.startsWith('\\') || plain.startsWith('~')) return false;
  if (plain.includes('\\') || /^[a-z0-9+.-]+:/i.test(plain) || /^\/\//.test(plain)) return false;
  if (/[\x00-\x1f\x7f]/.test(plain)) return false;
  if (plain.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return false;
  if (hasLocalPath(plain) || hasPrivateMarker(plain)) return false;
  return true;
}

export const ALLOWED_RENDERERS = Object.freeze(['blender', 'three', 'core', 'legacy-page']);
const HTML_ESCAPE_MAP = Object.assign(Object.create(null), { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' });
/** HTML 实体转义：& < > " ' 五个字符；只收原始标量值（零陷阱调用）。 */
export function escapeHtml(value) {
  if (value !== null && value !== undefined && typeof value !== 'string' && typeof value !== 'boolean' && !(typeof value === 'number' && Number.isFinite(value))) {
    throw Object.assign(new TypeError('escapeHtml 只收字符串、有限数、布尔值或空值'), { code: 'usage.bad-argument', exitCode: 2 });
  }
  return String(value).replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}
export const NIGHTLY_HASH_ENUM = new Set(['pass', 'fail', 'not-run']);
export const NIGHTLY_TOL_ENUM = new Set(['pass', 'fail', 'not-applicable', 'not-run']);
export const NIGHTLY_POLICY_ENUM = new Set(['alternate-half-nightly', 'full-nightly']);
export const NIGHTLY_COVERAGE_MODE_ENUM = new Set(['full', 'split-half', 'subset', 'probe-only']);
const WORK_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const NIGHTLY_ALLOWED_KEYS = new Set([
  'ok', 'date', 'recordedAt', 'reportPath', 'coverage', 'hashStatus', 'toleranceStatus',
  'wallMs', 'budgetMaxWallSec', 'budgetUtilizationRatio', 'withinBudget', 'deadlineTriggered',
]);
const NIGHTLY_COVERAGE_KEYS = new Set([
  'mode', 'totalWorks', 'coveredWorks', 'nextDayWorks', 'passedWorks', 'splitHalfActive', 'policyMode',
]);

/** 严格白名单清洗 nightlyRebuild 摘要（供看板与成片墙两种输入形态共用，不原样透传未校验字段或本机路径）。 */
export function sanitizeNightlyRebuildDetail(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Object.keys(raw).every((k) => NIGHTLY_ALLOWED_KEYS.has(k))) return null;
  if (typeof raw.ok !== 'boolean') return null;
  if (typeof raw.recordedAt !== 'string' || !raw.recordedAt || hasLocalPath(raw.recordedAt) || hasPrivateMarker(raw.recordedAt)) return null;
  if (!isSafeRepoRelativePath(raw.reportPath)) return null;
  if (!NIGHTLY_HASH_ENUM.has(raw.hashStatus) || !NIGHTLY_TOL_ENUM.has(raw.toleranceStatus)) return null;
  if (typeof raw.wallMs !== 'number' || !Number.isFinite(raw.wallMs) || raw.wallMs < 0) return null;
  if (typeof raw.budgetMaxWallSec !== 'number' || !Number.isFinite(raw.budgetMaxWallSec) || raw.budgetMaxWallSec <= 0) return null;
  const expectedRatio = raw.wallMs / (raw.budgetMaxWallSec * 1000);
  const budgetUtilizationRatio = raw.budgetUtilizationRatio === undefined ? Math.round(expectedRatio * 1e6) / 1e6 : raw.budgetUtilizationRatio;
  if (typeof budgetUtilizationRatio !== 'number' || !Number.isFinite(budgetUtilizationRatio) || budgetUtilizationRatio < 0 || Math.abs(budgetUtilizationRatio - expectedRatio) > 1e-3) return null;
  const deadlineTriggered = raw.deadlineTriggered === undefined ? false : raw.deadlineTriggered;
  if (typeof deadlineTriggered !== 'boolean') return null;
  const expectedWithin = !deadlineTriggered && raw.wallMs <= raw.budgetMaxWallSec * 1000;
  const withinBudget = raw.withinBudget === undefined ? expectedWithin : raw.withinBudget;
  if (typeof withinBudget !== 'boolean' || withinBudget !== expectedWithin) return null;
  const cov = raw.coverage;
  if (!cov || typeof cov !== 'object' || Array.isArray(cov)) return null;
  if (!Object.keys(cov).every((k) => NIGHTLY_COVERAGE_KEYS.has(k))) return null;
  if (!Number.isSafeInteger(cov.totalWorks) || cov.totalWorks < 0) return null;
  if (!Number.isSafeInteger(cov.passedWorks) || cov.passedWorks < 0) return null;
  if (!Array.isArray(cov.coveredWorks) || !cov.coveredWorks.every((w) => typeof w === 'string' && WORK_ID_RE.test(w))) return null;
  const nextDayWorks = cov.nextDayWorks === undefined ? [] : cov.nextDayWorks;
  if (!Array.isArray(nextDayWorks) || !nextDayWorks.every((w) => typeof w === 'string' && WORK_ID_RE.test(w))) return null;
  if (new Set(cov.coveredWorks).size !== cov.coveredWorks.length || new Set(nextDayWorks).size !== nextDayWorks.length) return null;
  if (cov.passedWorks > cov.coveredWorks.length || cov.coveredWorks.length + nextDayWorks.length > cov.totalWorks) return null;
  if (cov.coveredWorks.some((w) => nextDayWorks.includes(w))) return null;
  const splitHalfActive = cov.splitHalfActive === undefined ? false : cov.splitHalfActive;
  if (typeof splitHalfActive !== 'boolean') return null;
  const policyMode = cov.policyMode === undefined ? 'alternate-half-nightly' : cov.policyMode;
  if (typeof policyMode !== 'string' || !NIGHTLY_POLICY_ENUM.has(policyMode)) return null;
  const mode = cov.mode === undefined ? (splitHalfActive ? 'split-half' : 'full') : cov.mode;
  if (typeof mode !== 'string' || !NIGHTLY_COVERAGE_MODE_ENUM.has(mode)) return null;
  if (mode === 'split-half' && !splitHalfActive) return null;
  if (mode === 'full' && splitHalfActive) return null;
  if (mode === 'probe-only' && (splitHalfActive || cov.totalWorks !== 0 || cov.coveredWorks.length !== 0 || nextDayWorks.length !== 0 || cov.passedWorks !== 0 || raw.toleranceStatus !== 'not-run')) return null;
  if (raw.ok === true) {
    if (deadlineTriggered || !withinBudget) return null;
    if (mode === 'probe-only') {
      if (raw.hashStatus !== 'pass' || raw.toleranceStatus !== 'not-run') return null;
    } else {
      if (cov.totalWorks < 1 || cov.coveredWorks.length < 1 || cov.passedWorks < cov.coveredWorks.length) return null;
      if (raw.hashStatus !== 'pass' || (raw.toleranceStatus !== 'pass' && raw.toleranceStatus !== 'not-applicable')) return null;
      if (mode === 'full' && (cov.coveredWorks.length !== cov.totalWorks || nextDayWorks.length !== 0)) return null;
      if (mode === 'split-half' && cov.totalWorks > 1 && (nextDayWorks.length === 0 || cov.coveredWorks.length + nextDayWorks.length !== cov.totalWorks)) return null;
    }
  }
  return {
    ok: raw.ok,
    ...(typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? { date: raw.date } : {}),
    recordedAt: raw.recordedAt,
    reportPath: raw.reportPath,
    coverage: {
      mode,
      totalWorks: cov.totalWorks,
      coveredWorks: [...cov.coveredWorks],
      nextDayWorks: [...nextDayWorks],
      passedWorks: cov.passedWorks,
      splitHalfActive,
      policyMode,
    },
    hashStatus: raw.hashStatus,
    toleranceStatus: raw.toleranceStatus,
    wallMs: raw.wallMs,
    budgetMaxWallSec: raw.budgetMaxWallSec,
    budgetUtilizationRatio,
    withinBudget,
    deadlineTriggered,
  };
}

export function hasDuplicateJsonKeys(raw) {
  const open = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw.charCodeAt(i);
    if (ch === 123 || ch === 91) open.push(ch === 123 ? new Set() : null);
    else if (ch === 125 || ch === 93) open.pop();
    else if (ch === 34) {
      const start = i;
      for (i += 1; i < raw.length && raw.charCodeAt(i) !== 34; i += 1) {
        if (raw.charCodeAt(i) === 92) i += 1;
      }
      let next = i + 1;
      while (next < raw.length && raw.charCodeAt(next) <= 32) next += 1;
      if (raw.charCodeAt(next) === 58 && open.at(-1)) {
        const key = JSON.parse(raw.slice(start, i + 1));
        if (open.at(-1).has(key)) return true;
        open.at(-1).add(key);
        i = next;
      }
    }
  }
  return false;
}

export function inspectRawJsonLeaks(raw) {
  try {
    return { overflow: false, leaks: scanQuestionLeaks(raw) };
  } catch {
    return { overflow: true, leaks: [] };
  }
}

export function listRegularTargets(dir, names, onInvalidTarget) {
  return names.filter((name) => {
    const st = fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false });
    if (st && (st.isSymbolicLink() || !st.isFile())) {
      onInvalidTarget(name);
    }
    return Boolean(st);
  });
}

export function publishFilesAtomic(dir, names, contentsByName, { prefix = '.publish-', existing = null, onInvalidTarget } = {}) {
  const prevExisting = existing ?? listRegularTargets(dir, names, onInvalidTarget ?? ((name) => {
    throw new TypeError(`输出目标 ${name} 必须是普通文件`);
  }));
  const staging = fs.mkdtempSync(path.join(dir, prefix));
  const replaced = [];
  try {
    for (const name of prevExisting) {
      fs.copyFileSync(path.join(dir, name), path.join(staging, `${name}.old`));
    }
    for (const name of names) {
      fs.writeFileSync(path.join(staging, name), contentsByName[name], 'utf8');
    }
    for (const name of names) {
      fs.renameSync(path.join(staging, name), path.join(dir, name));
      replaced.push(name);
    }
  } catch (error) {
    for (const name of replaced.reverse()) {
      try {
        if (prevExisting.includes(name)) fs.renameSync(path.join(staging, `${name}.old`), path.join(dir, name));
        else fs.unlinkSync(path.join(dir, name));
      } catch { /* 回滚尽力而为，不覆盖原始异常 */ }
    }
    throw error;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
