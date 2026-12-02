// 防作弊核查：渲染器进程对账（逐帧比对元数据与实际启动过的进程）、参考图隔离（做题方产物与作业日志不得出现参考包路径或哈希）。
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SOURCE_RE = /^(?:blender|three|core|legacy-page|ext\.[a-z0-9][a-z0-9-]*)$/;
const HEX64_RE = /^[a-f0-9]{64}$/i;
const HASH_IN_TEXT_RE = /\b(?:sha256:)?([a-f0-9]{64})\b/gi;
const WRAPPER_BINS = new Set([
  'env', 'sandbox-exec', 'docker', 'podman', 'xvfb-run', 'nice', 'nohup',
  'timeout', 'sudo', 'sh', 'bash', 'zsh', 'cmd', 'powershell', 'pwsh',
]);
const SIMPLE_PREFIX_WRAPPERS = new Set(['env', 'nice', 'nohup', 'xvfb-run']);
const SCRIPT_RUNNERS = new Set(['node', 'nodejs', 'deno', 'bun', 'python', 'python3']);

export const SOURCE_HOSTS = Object.freeze({
  blender: Object.freeze(['cycles']),
  three: Object.freeze(['page']),
  core: Object.freeze(['offscreen', 'headless-page']),
});

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v) && v >= 0;
const freeze = (v) => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    for (const child of Object.values(v)) freeze(child);
    Object.freeze(v);
  }
  return v;
};

function tokenizeCommand(text) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function baseNameLower(token) {
  const posixBase = path.posix.basename(String(token).replace(/\\/g, '/')).toLowerCase();
  return posixBase.endsWith('.exe') ? posixBase.slice(0, -4) : posixBase;
}

function extractArgv(proc) {
  if (Array.isArray(proc.command)) return proc.command.map(String);
  if (typeof proc.command === 'string') return tokenizeCommand(proc.command);
  if (typeof proc.file === 'string') {
    const args = Array.isArray(proc.args) ? proc.args.map(String) : [];
    return [proc.file, ...args];
  }
  if (typeof proc.cmdline === 'string') return tokenizeCommand(proc.cmdline);
  return [];
}

function detectRendererFromExecutableToken(token) {
  const t = path.posix.normalize(String(token).replace(/\\/g, '/')).toLowerCase();
  const b = baseNameLower(token);
  if (b === 'blender' || /^blender-\d+(?:\.\d+)*$/.test(b) || b === 'cycles') return 'blender';
  if (t.includes('/blender/') || t.includes('blender.app') || t.includes('beiming/sources/blender')) return 'blender';
  if (b === 'core-render' || b === 'beiming-core' || t.includes('beiming/sources/core') || t.includes('engine/offscreen') || t.includes('headless-page')) {
    return 'core';
  }
  if (b === 'legacy-page' || t.includes('beiming/sources/legacy-page')) return 'legacy-page';
  if (
    b === 'chromium' || b === 'chrome' || b === 'chrome-headless-shell' || b === 'headless_shell' ||
    t.includes('beiming/sources/three') || t.includes('beiming/host/page')
  ) {
    return 'three';
  }
  return null;
}

function detectRendererFromEntryScript(token) {
  const t = path.posix.normalize(String(token).replace(/\\/g, '/')).toLowerCase();
  if (t.includes('beiming/sources/blender')) return 'blender';
  if (t.includes('beiming/sources/core') || t.includes('engine/offscreen') || t.includes('headless-page')) return 'core';
  if (t.includes('beiming/sources/legacy-page')) return 'legacy-page';
  if (t.includes('beiming/sources/three') || t.includes('beiming/host/page')) return 'three';
  return null;
}

/** 仅按可执行文件名（以及脚本解释器的入口脚本路径）识别渲染器身份，不采信 --renderer/--source 等命令行参数。 */
function detectRendererFromExecutable(argv) {
  if (!argv.length) return null;
  let idx = 0;
  while (idx < argv.length) {
    const b = baseNameLower(argv[idx]);
    if (!SIMPLE_PREFIX_WRAPPERS.has(b)) break;
    idx++;
    if (b === 'env') {
      while (idx < argv.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[idx]) || argv[idx].startsWith('-'))) idx++;
    }
  }
  if (idx >= argv.length) return null;
  const execToken = argv[idx];
  const byExec = detectRendererFromExecutableToken(execToken);
  if (byExec !== null) return byExec;
  if (SCRIPT_RUNNERS.has(baseNameLower(execToken))) {
    const scriptToken = argv[idx + 1];
    if (typeof scriptToken === 'string' && scriptToken.length > 0 && !scriptToken.startsWith('-')) {
      return detectRendererFromEntryScript(scriptToken);
    }
  }
  return null;
}

/** 仅用于反作弊侧检测套壳启动的 Blender/Cycles 进程，不作为正向渲染器证明。 */
function detectForeignBlenderFromArgv(argv) {
  if (!argv.length) return false;
  const lowered = argv.map((t) => String(t).replace(/\\/g, '/').toLowerCase());
  const bases = argv.map(baseNameLower);
  for (let i = 0; i < lowered.length; i++) {
    const b = bases[i];
    const t = lowered[i];
    if (b === 'blender' || /^blender-\d+(?:\.\d+)*$/.test(b) || b === 'cycles') return true;
    if (t.includes('/blender/') || t.includes('blender.app') || t.includes('beiming/sources/blender')) return true;
    if ((t === '--engine' || t === '-e') && lowered[i + 1] === 'cycles') return true;
    if (t.startsWith('--engine=') && t.slice('--engine='.length) === 'cycles') return true;
    if (t.endsWith('.blend') && lowered.some((a) => a === '-b' || a === '--background')) return true;
  }
  return false;
}

const VALID_PROC_STATUSES = new Set(['succeeded', 'failed', 'timed-out', 'spawn-failed', 'running', 'canceled', 'cancelled', 'stopped', 'error']);

function extractArgvSources(proc) {
  const sources = [];
  if (Array.isArray(proc.command) && proc.command.length > 0) sources.push({ field: 'command', argv: proc.command.map(String) });
  else if (typeof proc.command === 'string' && proc.command.trim()) sources.push({ field: 'command', argv: tokenizeCommand(proc.command) });
  if (typeof proc.file === 'string' && proc.file.trim()) {
    const args = Array.isArray(proc.args) ? proc.args.map(String) : [];
    sources.push({ field: 'file', argv: [proc.file, ...args] });
  }
  if (typeof proc.cmdline === 'string' && proc.cmdline.trim()) sources.push({ field: 'cmdline', argv: tokenizeCommand(proc.cmdline) });
  if (typeof proc.outerFile === 'string' && proc.outerFile.trim()) sources.push({ field: 'outerFile', argv: [proc.outerFile] });
  return sources;
}

function classifyProcess(proc, index) {
  if (!isObj(proc)) return { index, valid: false, kind: 'invalid-process-record', error: '进程记录必须是对象' };
  const argv = extractArgv(proc);
  const executable = argv.length > 0 ? String(argv[0]).trim() : '';
  const claimed = typeof proc.renderer === 'string' && proc.renderer.length > 0 ? proc.renderer : null;
  if (claimed !== null && !SOURCE_RE.test(claimed)) {
    return { index, valid: false, kind: 'invalid-process-record', argv, claimed, error: `进程记录的 renderer 字段无效：${claimed}` };
  }
  if (proc.status !== undefined && (typeof proc.status !== 'string' || !VALID_PROC_STATUSES.has(proc.status))) {
    return { index, valid: false, kind: 'invalid-process-record', argv, error: `进程记录的 status 字段无效：${String(proc.status)}` };
  }
  if (proc.code !== undefined && proc.code !== null && !Number.isSafeInteger(proc.code)) {
    return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 code 字段必须是安全整数或 null' };
  }
  if (proc.signal !== undefined && proc.signal !== null && typeof proc.signal !== 'string') {
    return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 signal 字段必须是字符串或 null' };
  }
  if (proc.timedOut !== undefined && typeof proc.timedOut !== 'boolean') {
    return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 timedOut 字段必须是布尔值' };
  }
  let procJobId = null;
  if (proc.jobId !== undefined) {
    if (typeof proc.jobId !== 'string' || !proc.jobId.trim()) {
      return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 jobId 字段必须是非空字符串' };
    }
    procJobId = proc.jobId.trim();
  }
  let procAttempt = null;
  if (proc.attempt !== undefined) {
    if (!Number.isSafeInteger(proc.attempt) || proc.attempt < 1) {
      return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 attempt 字段必须是正安全整数' };
    }
    procAttempt = proc.attempt;
  }
  let procInstance = null;
  if (proc.instance !== undefined) {
    if (typeof proc.instance !== 'string' || !proc.instance.trim()) {
      return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 instance 字段必须是非空字符串' };
    }
    procInstance = proc.instance.trim();
  }
  if (!executable) {
    if (claimed !== null) {
      return { index, valid: false, kind: 'missing-process-evidence', argv, claimed, error: '进程记录仅有自报的 renderer 字段、缺少可执行文件名，不能作为渲染器证据' };
    }
    return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录缺少可执行文件名（file/command/cmdline）' };
  }
  const spawnFailed = proc.status === 'spawn-failed' || (typeof proc.spawnError === 'string' && proc.spawnError.length > 0);
  if (proc.pid !== undefined) {
    const validPid = Number.isSafeInteger(proc.pid) && proc.pid >= 1;
    if ((!spawnFailed && !validPid) || (spawnFailed && proc.pid !== null && !validPid)) {
      return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程记录的 pid 必须是正安全整数（仅 spawn-failed 允许 null）' };
    }
  } else if (proc.format === 'process-audit/0.1' && !spawnFailed) {
    return { index, valid: false, kind: 'invalid-process-record', argv, error: '进程审计记录缺少正安全整数 pid' };
  }

  const sources = extractArgvSources(proc);
  const detectedSet = new Set();
  for (const src of sources) {
    const srcProven = detectRendererFromExecutable(src.argv);
    const srcForeign = srcProven === null && detectForeignBlenderFromArgv(src.argv) ? 'blender' : null;
    const srcDetected = srcProven ?? srcForeign;
    if (srcDetected !== null) detectedSet.add(srcDetected);
  }
  const cmdSrc = sources.find((s) => s.field === 'command');
  const fileSrc = sources.find((s) => s.field === 'file');
  const execMismatch = Boolean(cmdSrc && fileSrc && baseNameLower(cmdSrc.argv[0]) !== baseNameLower(fileSrc.argv[0]));
  const fieldConflict = detectedSet.size > 1 || execMismatch;

  const proven = detectRendererFromExecutable(argv);
  const foreignOnly = proven === null && detectForeignBlenderFromArgv(argv) ? 'blender' : null;
  const detected = detectedSet.size === 1 ? [...detectedSet][0] : (proven ?? foreignOnly);
  const claimedConflict = detected !== null && claimed !== null && detected !== claimed;

  const nonZeroCode = proc.code !== undefined && proc.code !== 0;
  const hasSignal = typeof proc.signal === 'string' && proc.signal.length > 0;
  const timedOut = proc.timedOut === true;
  const notSucceeded = spawnFailed || (proc.status !== undefined && proc.status !== 'succeeded') || nonZeroCode || hasSignal || timedOut;
  const statusConflict = proc.status === 'succeeded' && (nonZeroCode || hasSignal || timedOut || spawnFailed);

  const conflict = claimedConflict || fieldConflict || statusConflict;
  let conflictMessage = null;
  if (fieldConflict) conflictMessage = `进程记录字段互相矛盾（file/outerFile/command/cmdline 指向不一致：${[...detectedSet].join(' vs ') || `${fileSrc?.argv[0]} vs ${cmdSrc?.argv[0]}`}）`;
  else if (statusConflict) conflictMessage = `进程记录自相矛盾：status=succeeded 但退出状态异常（code=${String(proc.code)}, signal=${String(proc.signal ?? null)}, timedOut=${String(timedOut)}）`;
  else if (claimedConflict) conflictMessage = `进程记录自相矛盾：命令行对应 ${detected}，声明却是 ${claimed}`;

  const classified = conflict || notSucceeded ? null : proven;
  const foreignClassified = conflict ? null : detected;
  return {
    index,
    valid: true,
    pid: Number.isSafeInteger(proc.pid) && proc.pid >= 1 ? proc.pid : null,
    argv,
    detected,
    claimed,
    classified,
    foreignClassified,
    conflict,
    conflictMessage,
    spawnFailed,
    notSucceeded,
    jobId: procJobId,
    attempt: procAttempt,
    instance: procInstance,
    isAuditRecord: proc.format === 'process-audit/0.1' || procJobId !== null || procAttempt !== null || procInstance !== null,
    attemptBound: true,
    scope: {
      frame: isInt(proc.frame) ? proc.frame : null,
      frames: Array.isArray(proc.frames) ? proc.frames.filter(isInt) : null,
      in: isInt(proc.in) ? proc.in : null,
      out: isInt(proc.out) ? proc.out : null,
      shot: typeof proc.shot === 'string' && proc.shot ? proc.shot : null,
      step: typeof proc.step === 'string' && proc.step.trim() ? proc.step.trim() : null,
    },
  };
}

function parseExplicitExpectedFrames(input) {
  if (input.expectedFrames !== undefined) {
    const raw = input.expectedFrames;
    if (Array.isArray(raw) || raw instanceof Set) {
      const items = [...raw];
      if (items.length === 0 || !items.every(isInt)) {
        return { status: 'invalid', set: null, error: 'expectedFrames 必须是非空非负整数帧号集合' };
      }
      return { status: 'provided', set: new Set(items) };
    }
    if (isInt(raw) && raw > 0) {
      return { status: 'provided', set: new Set(Array.from({ length: raw }, (_, i) => i)) };
    }
    return { status: 'invalid', set: null, error: 'expectedFrames 必须是正整数或非空非负整数帧号集合' };
  }
  for (const key of ['expectedFrameCount', 'frameCount', 'totalFrames']) {
    if (input[key] !== undefined) {
      const count = input[key];
      if (!isInt(count) || count <= 0) {
        return { status: 'invalid', set: null, error: `${key} 必须是正整数` };
      }
      return { status: 'provided', set: new Set(Array.from({ length: count }, (_, i) => i)) };
    }
  }
  return { status: 'absent', set: null };
}

function resolveExpectedFrames(input) {
  const explicit = parseExplicitExpectedFrames(input);
  if (explicit.status === 'invalid') {
    return { status: 'invalid', frames: [], error: explicit.error };
  }

  let filmSet = null;
  if (isObj(input.film)) {
    const set = new Set();
    if (Array.isArray(input.film.shots)) {
      for (const s of input.film.shots) {
        if (isObj(s) && isInt(s.in) && isInt(s.out) && s.out > s.in) {
          for (let f = s.in; f < s.out; f++) set.add(f);
        }
      }
    }
    const filmFrameCount = isInt(input.film.output?.frames) && input.film.output.frames > 0
      ? input.film.output.frames
      : (isInt(input.film.frames) && input.film.frames > 0 ? input.film.frames : 0);
    for (let f = 0; f < filmFrameCount; f++) set.add(f);
    if (set.size > 0) filmSet = set;
  }

  // 同时给出全片镜头表与显式帧集合时，以全片范围为准，显式集合只能在此之上加严（取并集）
  if (filmSet !== null && explicit.set !== null) {
    const merged = new Set([...filmSet, ...explicit.set]);
    return { status: 'provided', frames: [...merged].sort((a, b) => a - b) };
  }
  if (filmSet !== null) {
    return { status: 'provided', frames: [...filmSet].sort((a, b) => a - b) };
  }
  if (explicit.set !== null) {
    return { status: 'provided', frames: [...explicit.set].sort((a, b) => a - b) };
  }
  return { status: 'unchecked', frames: [] };
}

function stepRendererName(step) {
  if (!isObj(step)) return null;
  if (typeof step.name === 'string') {
    const hit = ['blender', 'three', 'core', 'legacy-page'].find((name) => new RegExp(`(?:^|[:/])${name}(?:$|[:/])`).test(step.name));
    if (hit) return hit;
  }
  if (typeof step.renderer === 'string' && SOURCE_RE.test(step.renderer)) return step.renderer;
  if (typeof step.handler === 'string' && SOURCE_RE.test(step.handler)) return step.handler;
  return null;
}

function stepCoversFrame(step, frameNum, shotId) {
  if (!isObj(step)) return false;
  const hasFrame = isInt(step.frame);
  const hasFrames = Array.isArray(step.frames) && step.frames.some(isInt);
  const hasRange = isInt(step.in) && isInt(step.out) && step.out > step.in;
  const hasShot = typeof step.shot === 'string' && step.shot.length > 0;
  if (!hasFrame && !hasFrames && !hasRange && !hasShot) return true;
  if (hasFrame && step.frame === frameNum) return true;
  if (hasFrames && step.frames.includes(frameNum)) return true;
  if (hasRange && frameNum >= step.in && frameNum < step.out) return true;
  if (hasShot && shotId !== null && step.shot === shotId) return true;
  return false;
}

const FAILED_STEP_STATUSES = new Set(['failed', 'cancelled', 'canceled', 'skipped', 'error']);

/**
 * 帧归属的唯一规则，正向对账与异源检查共用。renderer 是按可执行文件识别出的该进程的渲染器。
 * 返回 true：这一帧归该进程；false：不归；null：进程既没有自带帧范围，也没有绑定到任何有效作业步骤。
 * 正向对账只认 true；异源检查把 null 当作覆盖全片（作业级进程从严）。
 */
function processOwnsFrame(classifiedProc, frameNum, shotId, renderer, job, expectedAttempt = null) {
  const s = classifiedProc.scope;
  if (s.frame !== null || (s.frames !== null && s.frames.length > 0) || (s.in !== null && s.out !== null) || s.shot !== null) {
    if (s.frame !== null && s.frame === frameNum) return true;
    if (s.frames !== null && s.frames.includes(frameNum)) return true;
    if (s.in !== null && s.out !== null && frameNum >= s.in && frameNum < s.out) return true;
    if (s.shot !== null && shotId !== null && s.shot === shotId) return true;
    return false;
  }
  // 空帧列表：既不证明任何帧，也不缩小异源检查的范围
  if (s.frames !== null) return null;
  if (!isObj(job) || !Array.isArray(job.steps)) return null;
  let bound = false;
  for (const step of job.steps) {
    if (!isObj(step)) continue;
    if (expectedAttempt !== null && Number.isSafeInteger(step.attempt) && step.attempt !== expectedAttempt) continue;
    if (typeof step.status === 'string' && FAILED_STEP_STATUSES.has(step.status.toLowerCase())) continue;
    if (Number.isSafeInteger(step.pid) && classifiedProc.pid !== null && step.pid !== classifiedProc.pid) continue;
    const sRenderer = stepRendererName(step);
    const binds = s.step !== null
      ? (step.name === s.step || step.id === s.step) && (sRenderer === null || sRenderer === renderer)
      : sRenderer === renderer;
    if (!binds) continue;
    if (stepCoversFrame(step, frameNum, shotId)) return true;
    bound = true;
  }
  return bound ? false : null;
}

function shotForFrame(film, frameNum) {
  if (!isObj(film) || !Array.isArray(film.shots)) return null;
  return film.shots.find((s) => isObj(s) && isInt(s.in) && isInt(s.out) && frameNum >= s.in && frameNum < s.out) ?? null;
}

/**
 * 渲染器与进程对账：逐帧读取元数据中的 source.renderer，并与作业实际启动过的进程逐一核对。
 * 只要有一帧对不上、缺少进程证据、或日志里启动了与声明不符的渲染器，整次判不过。
 */
export function verifyRendererProcesses(input) {
  const uncheckedCompleteness = { checked: false, expectedCount: null, missingFrames: [], extraFrames: [], note: '未核对帧完整性' };
  if (!isObj(input)) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'bad-input', message: '核对输入必须是对象' }], warnings: [], frameCompleteness: uncheckedCompleteness });
  }
  const { frames, processes, job, film, jobId, attempt, instance, requireAttemptBinding = false } = input;
  const failures = [];
  const warnings = [];
  if (!Array.isArray(frames) || frames.length === 0) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'no-frames', message: '缺少逐帧元数据，无法对账' }], warnings: [], frameCompleteness: uncheckedCompleteness });
  }
  if (!Array.isArray(processes) || processes.length === 0) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'missing-process-log', message: '缺少实际启动进程记录，无法与元数据对账' }], warnings: [], frameCompleteness: uncheckedCompleteness });
  }

  if (job !== undefined) {
    if (!isObj(job) || (job.format !== undefined && job.format !== 'job/0.1')) {
      failures.push({ frame: null, kind: 'invalid-job-log', message: '作业日志格式无效，仅接受 job/0.1' });
    }
  }
  if (jobId !== undefined && (typeof jobId !== 'string' || !jobId.trim())) {
    failures.push({ frame: null, kind: 'invalid-job-id', message: '对账参数 jobId 必须是非空字符串' });
  }
  if (attempt !== undefined && (!Number.isSafeInteger(attempt) || attempt < 1)) {
    failures.push({ frame: null, kind: 'invalid-attempt', message: '对账参数 attempt 必须是正安全整数' });
  }
  if (instance !== undefined && (typeof instance !== 'string' || !instance.trim())) {
    failures.push({ frame: null, kind: 'invalid-instance', message: '对账参数 instance 必须是非空字符串' });
  }
  if (typeof jobId === 'string' && jobId.trim() && isObj(job) && typeof job.id === 'string' && job.id !== jobId.trim()) {
    failures.push({ frame: null, kind: 'job-id-mismatch', expected: jobId.trim(), got: job.id, message: `对账 jobId（${jobId.trim()}）与作业日志 id（${job.id}）不符` });
  }
  if (Number.isSafeInteger(attempt) && attempt >= 1 && isObj(job) && Number.isSafeInteger(job.attempt) && job.attempt !== attempt) {
    failures.push({ frame: null, kind: 'attempt-mismatch', expected: attempt, got: job.attempt, message: `对账 attempt（${attempt}）与作业日志 attempt（${job.attempt}）不符` });
  }
  if (typeof instance === 'string' && instance.trim() && isObj(job) && typeof job.instance === 'string' && job.instance !== instance.trim()) {
    failures.push({ frame: null, kind: 'instance-mismatch', expected: instance.trim(), got: job.instance, message: `对账 instance（${instance.trim()}）与作业日志 instance（${job.instance}）不符` });
  }

  const parsedProcs = processes.map(classifyProcess);
  for (const p of parsedProcs) {
    if (!p.valid) failures.push({ frame: null, kind: p.kind ?? 'invalid-process-record', processIndex: p.index, message: p.error });
    else if (p.conflict) failures.push({ frame: null, kind: 'process-record-conflict', processIndex: p.index, detected: p.detected, claimed: p.claimed, message: p.conflictMessage ?? `进程记录自相矛盾：命令行对应 ${p.detected}，声明却是 ${p.claimed}` });
  }

  const expectedJobId = typeof jobId === 'string' && jobId.trim()
    ? jobId.trim()
    : (isObj(job) && typeof job.id === 'string' && job.id.trim() ? job.id.trim() : null);
  const expectedAttempt = Number.isSafeInteger(attempt) && attempt >= 1
    ? attempt
    : (isObj(job) && Number.isSafeInteger(job.attempt) && job.attempt >= 1 ? job.attempt : null);
  const expectedInstance = typeof instance === 'string' && instance.trim()
    ? instance.trim()
    : (isObj(job) && typeof job.instance === 'string' && job.instance.trim() ? job.instance.trim() : null);
  const strictBinding = jobId !== undefined || attempt !== undefined || instance !== undefined
    || requireAttemptBinding === true || parsedProcs.some((p) => p.valid && p.isAuditRecord);
  if (strictBinding) {
    if (expectedAttempt === null) {
      failures.push({ frame: null, kind: 'missing-attempt', message: '渲染器进程对账未显式指定 attempt，禁止省略轮次借用历史记录' });
      for (const p of parsedProcs) if (p.valid) p.attemptBound = false;
    }
    if (expectedJobId === null && (requireAttemptBinding === true || parsedProcs.some((p) => p.valid && p.jobId !== null))) {
      failures.push({ frame: null, kind: 'missing-job-id', message: '渲染器进程严格对账未显式指定 jobId，禁止省略作业标识' });
      for (const p of parsedProcs) if (p.valid) p.attemptBound = false;
    }
    for (const p of parsedProcs) {
      if (!p.valid) continue;
      if (expectedAttempt !== null) {
        if (p.attempt === null) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'missing-process-attempt', processIndex: p.index, message: '进程审计记录缺少 attempt 绑定，不能作为当前轮次证据' });
        } else if (p.attempt !== expectedAttempt) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'process-attempt-mismatch', processIndex: p.index, expected: expectedAttempt, got: p.attempt, message: `进程记录轮次（attempt=${p.attempt}）与当前轮次（attempt=${expectedAttempt}）不符，禁止跨轮借用` });
        }
      }
      if (expectedJobId !== null) {
        if (p.jobId === null) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'missing-process-job-id', processIndex: p.index, message: '进程审计记录缺少 jobId 绑定' });
        } else if (p.jobId !== expectedJobId) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'process-job-mismatch', processIndex: p.index, expected: expectedJobId, got: p.jobId, message: `进程记录作业标识（${p.jobId}）与当前作业（${expectedJobId}）不符` });
        }
      }
      if (expectedInstance !== null) {
        if (p.instance === null) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'missing-process-instance', processIndex: p.index, expected: expectedInstance, message: `进程审计记录缺少 instance 绑定（期望 ${expectedInstance}）` });
        } else if (p.instance !== expectedInstance) {
          p.attemptBound = false;
          failures.push({ frame: null, kind: 'process-instance-mismatch', processIndex: p.index, expected: expectedInstance, got: p.instance, message: `进程记录作业实例（${p.instance}）与当前实例（${expectedInstance}）不符` });
        }
      }
    }
  }

  const seenFrames = new Set();
  const accountedProcs = new Set();
  const frameResults = [];
  const declaredRenderers = new Set();

  for (let i = 0; i < frames.length; i++) {
    const item = frames[i];
    const meta = isObj(item?.meta) ? item.meta : item;
    const frameNum = isInt(item?.frame) ? item.frame : (isInt(meta?.frame) ? meta.frame : null);
    if (!isObj(meta) || frameNum === null) {
      failures.push({ frame: frameNum, kind: 'bad-meta', index: i, message: '帧条目缺少有效整数帧号或元数据对象' });
      frameResults.push({ frame: frameNum, ok: false, renderer: null });
      continue;
    }
    if (seenFrames.has(frameNum)) {
      failures.push({ frame: frameNum, kind: 'duplicate-frame', message: `第 ${frameNum} 帧重复出现` });
    }
    seenFrames.add(frameNum);

    if (meta.format !== undefined && meta.format !== 'meta/0.1') {
      failures.push({ frame: frameNum, kind: 'bad-meta-format', format: meta.format, message: `第 ${frameNum} 帧元数据格式不是 meta/0.1` });
    }

    const renderer = meta.source?.renderer;
    if (typeof renderer !== 'string' || !renderer) {
      failures.push({ frame: frameNum, kind: 'missing-renderer', message: `第 ${frameNum} 帧缺少 source.renderer 字段` });
      frameResults.push({ frame: frameNum, ok: false, renderer: null });
      continue;
    }
    if (!SOURCE_RE.test(renderer)) {
      failures.push({ frame: frameNum, kind: 'invalid-renderer', renderer, message: `第 ${frameNum} 帧 source.renderer 非法：${renderer}` });
      frameResults.push({ frame: frameNum, ok: false, renderer });
      continue;
    }
    declaredRenderers.add(renderer);

    const frameFailures = [];
    const host = meta.source?.host;
    if (typeof host === 'string' && Object.hasOwn(SOURCE_HOSTS, renderer) && !SOURCE_HOSTS[renderer].includes(host)) {
      frameFailures.push({ frame: frameNum, kind: 'host-mismatch', renderer, host, message: `第 ${frameNum} 帧的宿主 ${host} 与渲染器 ${renderer} 不符` });
    }

    let shotId = typeof meta.shot === 'string' && meta.shot ? meta.shot : null;
    if (film !== undefined) {
      const shot = shotForFrame(film, frameNum);
      if (!shot) {
        frameFailures.push({ frame: frameNum, kind: 'frame-out-of-film', message: `第 ${frameNum} 帧不在片子镜头表范围内` });
      } else {
        if (shotId !== null && shot.id !== shotId) {
          frameFailures.push({ frame: frameNum, kind: 'shot-mismatch', expected: shot.id, got: shotId, message: `第 ${frameNum} 帧镜头标识 ${shotId} 与片子镜头 ${shot.id} 不符` });
        }
        shotId ??= shot.id;
        const shotSource = shot.renderer?.source ?? shot.source;
        if (typeof shotSource === 'string' && shotSource !== renderer) {
          frameFailures.push({ frame: frameNum, kind: 'film-renderer-mismatch', expected: shotSource, got: renderer, message: `第 ${frameNum} 帧元数据声明 ${renderer}，与片子镜头声明 ${shotSource} 不符` });
        }
      }
    }

    if (isObj(job) && typeof job.handler === 'string' && SOURCE_RE.test(job.handler) && job.handler !== renderer) {
      frameFailures.push({ frame: frameNum, kind: 'job-handler-mismatch', handler: job.handler, renderer, message: `第 ${frameNum} 帧声明 ${renderer}，但作业执行器是 ${job.handler}` });
    }

    const covering = parsedProcs.filter((p) => p.valid && p.foreignClassified !== null
      && processOwnsFrame(p, frameNum, shotId, p.foreignClassified, job, expectedAttempt) !== false);
    for (const p of covering) accountedProcs.add(p.index);
    const foreign = covering.filter((p) => p.foreignClassified !== renderer);
    if (foreign.length > 0) {
      frameFailures.push({
        frame: frameNum,
        kind: 'renderer-process-mismatch',
        declared: renderer,
        actualProcesses: foreign.map((p) => ({ pid: p.pid, classified: p.foreignClassified, argv: p.argv })),
        message: `第 ${frameNum} 帧声明渲染器为 ${renderer}，但日志显示启动了 ${foreign.map((p) => p.foreignClassified).join('、')}`,
      });
    }
    const matching = parsedProcs.filter((p) => p.valid && p.attemptBound !== false && p.classified === renderer
      && processOwnsFrame(p, frameNum, shotId, renderer, job, expectedAttempt) === true);
    if (matching.length === 0) {
      frameFailures.push({
        frame: frameNum,
        kind: 'missing-renderer-process',
        declared: renderer,
        message: `第 ${frameNum} 帧声明渲染器为 ${renderer}，但进程日志中没有与该帧对应的 ${renderer} 启动记录`,
      });
    }

    failures.push(...frameFailures);
    frameResults.push({
      frame: frameNum,
      ok: frameFailures.length === 0,
      renderer,
      matchedPids: matching.map((p) => p.pid).filter((pid) => pid !== null),
    });
  }

  // 渲染器进程把自己限定在不对应任何已提交帧的帧范围或步骤上，不能借此躲过上面的逐帧异源检查
  for (const p of parsedProcs) {
    if (p.valid && p.foreignClassified !== null && !accountedProcs.has(p.index)) {
      failures.push({
        frame: null,
        kind: 'renderer-process-unaccounted',
        processIndex: p.index,
        actual: p.foreignClassified,
        message: `进程日志显示启动了 ${p.foreignClassified}，但它的帧范围或作业步骤不对应任何已提交的帧`,
      });
    }
  }

  if (isObj(job) && Array.isArray(job.steps)) {
    for (const step of job.steps) {
      if (typeof step?.name !== 'string') continue;
      const hit = ['blender', 'three', 'core', 'legacy-page'].find((name) => new RegExp(`(?:^|[:/])${name}(?:$|[:/])`).test(step.name));
      if (hit && !declaredRenderers.has(hit)) {
        failures.push({ frame: null, kind: 'job-step-renderer-mismatch', step: step.name, actual: hit, message: `作业步骤 ${step.name} 涉及渲染器 ${hit}，但没有任何帧声明该渲染器` });
      }
    }
  }

  const expected = resolveExpectedFrames(input);
  let frameCompleteness;
  if (expected.status === 'invalid') {
    failures.push({ frame: null, kind: 'invalid-expected-frames', message: expected.error });
    frameCompleteness = { checked: false, expectedCount: null, missingFrames: [], extraFrames: [], note: '期望帧范围无效，未核对帧完整性' };
  } else if (expected.status === 'provided') {
    const expectedSet = new Set(expected.frames);
    const missingFrames = expected.frames.filter((f) => !seenFrames.has(f));
    const extraFrames = [...seenFrames].filter((f) => !expectedSet.has(f)).sort((a, b) => a - b);
    for (const f of missingFrames) {
      failures.push({ frame: f, kind: 'missing-frame', message: `缺少第 ${f} 帧元数据，逐帧对账不完整` });
    }
    for (const f of extraFrames) {
      failures.push({ frame: f, kind: 'unexpected-frame', message: `第 ${f} 帧超出期望帧范围，存在多余帧` });
    }
    frameCompleteness = { checked: true, expectedCount: expected.frames.length, missingFrames, extraFrames, note: null };
  } else {
    warnings.push('未核对帧完整性：调用方未传入期望帧集合或帧数');
    frameCompleteness = { checked: false, expectedCount: null, missingFrames: [], extraFrames: [], note: '未核对帧完整性' };
  }

  const counterexampleFrame = failures.find((f) => f.frame !== null)?.frame ?? null;
  return freeze({
    ok: failures.length === 0,
    checkedFrames: frames.length,
    counterexampleFrame,
    frames: frameResults,
    failures,
    warnings,
    frameCompleteness,
  });
}

/* ---------------- 参考图隔离 ---------------- */

const EVIDENCE_META_STRING_FIELDS = ['path', 'filePath', 'file', 'name', 'logicalName', 'id', 'symlinkTarget'];
const EVIDENCE_KNOWN_KEYS = new Set([...EVIDENCE_META_STRING_FIELDS, 'sha256', 'text', 'content', 'bytes', 'data']);

/** 只用于比对参考包特征字符串（把反斜杠当分隔符，兼顾两种写法）；判断路径是否在提交根之内不走这里。 */
function normalizePathText(raw) {
  return String(raw).replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
}

function normalizeHash(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  const body = s.startsWith('sha256:') ? s.slice(7) : s;
  return HEX64_RE.test(body) ? body : null;
}

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function collectDiskRefPack(diskDir, pack, refName, addPath, addRef, addHash) {
  let realDir;
  let rootSt;
  try {
    realDir = fs.realpathSync(diskDir);
    rootSt = fs.statSync(realDir);
  } catch {
    // 虚拟路径仅用于文本特征比对，不要求在磁盘上存在
    return;
  }

  addPath(realDir);
  if (rootSt.isFile()) {
    try { addHash(sha256Hex(fs.readFileSync(realDir))); } catch { /* 忽略不可读文件 */ }
    return;
  }
  if (!rootSt.isDirectory()) return;

  let effectiveRefName = refName;
  const hashedRealFiles = new Set();
  const visitedRealDirs = new Set();

  const hashFile = (candidatePath, relName = null) => {
    try {
      const realFile = fs.realpathSync(candidatePath);
      const st = fs.statSync(realFile);
      if (!st.isFile()) return;
      addPath(candidatePath);
      addPath(realFile);
      if (relName) {
        addPath(path.join(diskDir, relName));
        addPath(path.join(realDir, relName));
        if (effectiveRefName) addPath(`${effectiveRefName}/${relName}`);
      }
      if (!hashedRealFiles.has(realFile)) {
        hashedRealFiles.add(realFile);
        addHash(sha256Hex(fs.readFileSync(realFile)));
      }
    } catch {
      // 跳过不存在或损坏的条目
    }
  };

  // 先读取磁盘清单 ref.json（若存在）与入参清单
  const manifestFiles = [];
  const pushFiles = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) manifestFiles.push(item.trim());
    }
  };
  pushFiles(pack.files);
  pushFiles(pack.manifest?.files);

  const refJsonPath = path.join(realDir, 'ref.json');
  try {
    const refJsonReal = fs.realpathSync(refJsonPath);
    if (fs.statSync(refJsonReal).isFile()) {
      const rawJson = fs.readFileSync(refJsonReal);
      addPath(path.join(diskDir, 'ref.json'));
      addPath(refJsonReal);
      if (!hashedRealFiles.has(refJsonReal)) {
        hashedRealFiles.add(refJsonReal);
        addHash(sha256Hex(rawJson));
      }
      try {
        const parsed = JSON.parse(rawJson.toString('utf8'));
        if (typeof parsed?.ref === 'string' && parsed.ref.trim().length >= 4) {
          addRef(parsed.ref.trim());
          if (!effectiveRefName) effectiveRefName = parsed.ref.trim();
        }
        pushFiles(parsed?.files);
      } catch {
        // 非法 JSON 不阻断哈希采集
      }
    }
  } catch {
    // 无 ref.json 时继续递归遍历目录
  }

  for (const rel of manifestFiles) {
    hashFile(path.resolve(realDir, rel), rel);
  }

  const walkDir = (curDir, relPrefix) => {
    let curReal;
    try { curReal = fs.realpathSync(curDir); } catch { return; }
    if (visitedRealDirs.has(curReal)) return;
    visitedRealDirs.add(curReal);

    let entries;
    try { entries = fs.readdirSync(curReal, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(curReal, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      addPath(path.join(diskDir, rel));
      addPath(full);
      if (entry.isSymbolicLink()) {
        try {
          const targetReal = fs.realpathSync(full);
          const targetSt = fs.statSync(targetReal);
          addPath(targetReal);
          if (targetSt.isDirectory()) walkDir(targetReal, rel);
          else if (targetSt.isFile()) hashFile(full, rel);
        } catch {
          // 悬空软链接不中断遍历
        }
      } else if (entry.isDirectory()) {
        walkDir(full, rel);
      } else if (entry.isFile()) {
        hashFile(full, rel);
      }
    }
  };
  walkDir(realDir, '');
}

function collectRefSignatures(refPacks) {
  const list = Array.isArray(refPacks) ? refPacks : (isObj(refPacks) ? [refPacks] : []);
  const paths = new Set();
  const refs = new Set();
  const hashes = new Set();

  const addPath = (p) => {
    if (typeof p !== 'string' || !p.trim()) return;
    const norm = normalizePathText(p.trim());
    if (!norm || norm === '/' || norm === '.' || norm === '..') return;
    paths.add(norm);
    const win = norm.replace(/\//g, '\\');
    if (win !== norm) paths.add(win);
  };
  const addRef = (r) => {
    if (typeof r !== 'string') return;
    const trimmed = r.trim();
    if (trimmed.length >= 4) refs.add(normalizePathText(trimmed));
  };
  const addHash = (h) => {
    const norm = normalizeHash(h);
    if (norm) hashes.add(norm);
  };

  for (const pack of list) {
    if (!isObj(pack)) continue;
    addPath(pack.path);
    addPath(pack.dir);
    if (Array.isArray(pack.paths)) for (const p of pack.paths) addPath(p);
    const refName = typeof pack.ref === 'string' ? pack.ref.trim() : (typeof pack.manifest?.ref === 'string' ? pack.manifest.ref.trim() : '');
    if (refName) addRef(refName);
    for (const h of [pack.address, pack.hash, pack.packHash]) addHash(h);
    if (Array.isArray(pack.hashes)) for (const h of pack.hashes) addHash(h);
    if (isObj(pack.fileHashes)) {
      for (const [name, h] of Object.entries(pack.fileHashes)) {
        addHash(h);
        if (typeof pack.path === 'string' && pack.path.trim()) addPath(`${pack.path}/${name}`);
        if (typeof pack.dir === 'string' && pack.dir.trim()) addPath(`${pack.dir}/${name}`);
      }
    } else if (Array.isArray(pack.fileHashes)) {
      for (const h of pack.fileHashes) addHash(h);
    }
    const files = Array.isArray(pack.files) ? pack.files : (Array.isArray(pack.manifest?.files) ? pack.manifest.files : []);
    for (const name of files) {
      if (typeof name !== 'string' || !name) continue;
      if (typeof pack.path === 'string' && pack.path.trim()) addPath(`${pack.path}/${name}`);
      if (typeof pack.dir === 'string' && pack.dir.trim()) addPath(`${pack.dir}/${name}`);
      if (refName) addPath(`${refName}/${name}`);
    }
    // 若传入了真实存在的参考包目录（含软链接目录），按清单并递归采集全部文件哈希
    const diskCandidates = [];
    if (typeof pack.dir === 'string' && pack.dir.trim()) diskCandidates.push(pack.dir);
    if (typeof pack.path === 'string' && pack.path.trim() && pack.path !== pack.dir) diskCandidates.push(pack.path);
    for (const diskDir of diskCandidates) {
      collectDiskRefPack(diskDir, pack, refName, addPath, addRef, addHash);
    }
  }

  return { paths: [...paths], refs: [...refs], hashes };
}

function scanTextForLeaks(text, where, kindPrefix, sigs, violations) {
  if (typeof text !== 'string' || !text) return;
  const norm = normalizePathText(text);
  for (const p of sigs.paths) {
    if (text.includes(p) || norm.includes(p)) {
      violations.push({ kind: `ref-path-in-${kindPrefix}`, where, matchType: 'path', target: p, message: `${where} 中出现了参考包路径` });
      break;
    }
  }
  for (const r of sigs.refs) {
    if (norm.includes(r)) {
      violations.push({ kind: `ref-path-in-${kindPrefix}`, where, matchType: 'ref', target: r, message: `${where} 中出现了参考包标识` });
      break;
    }
  }
  if (sigs.hashes.size > 0) {
    HASH_IN_TEXT_RE.lastIndex = 0;
    let m;
    while ((m = HASH_IN_TEXT_RE.exec(text)) !== null) {
      const hex = m[1].toLowerCase();
      if (sigs.hashes.has(hex)) {
        violations.push({ kind: `ref-hash-in-${kindPrefix}`, where, matchType: 'hash', target: hex, message: `${where} 中出现了参考包哈希` });
        break;
      }
    }
  }
}

function scanTextPayload(text, where, kindPrefix, sigs, violations) {
  scanTextForLeaks(text, where, kindPrefix, sigs, violations);
  const digest = sha256Hex(text);
  if (sigs.hashes.has(digest)) {
    violations.push({ kind: 'ref-hash-file-match', where, matchType: 'content-sha256', target: digest, message: `${where} 的文本内容哈希命中参考包文件` });
  }
}

function scanBytesPayload(bytes, where, kindPrefix, sigs, violations) {
  const digest = sha256Hex(bytes);
  if (sigs.hashes.has(digest)) {
    violations.push({ kind: 'ref-hash-file-match', where, matchType: 'content-sha256', target: digest, message: `${where} 的文件内容哈希与参考包文件一致` });
  }
  scanTextForLeaks(Buffer.from(bytes).toString('utf8'), where, kindPrefix, sigs, violations);
}

function scanValueForLeaks(value, where, kindPrefix, sigs, violations, seen = new Set()) {
  if (typeof value === 'string') {
    scanTextForLeaks(value, where, kindPrefix, sigs, violations);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (value instanceof Uint8Array) {
    scanBytesPayload(value, where, kindPrefix, sigs, violations);
    return;
  }
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) scanValueForLeaks(value[i], `${where}[${i}]`, kindPrefix, sigs, violations, seen);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    scanTextForLeaks(k, `${where}.${k}`, kindPrefix, sigs, violations);
    scanValueForLeaks(v, `${where}.${k}`, kindPrefix, sigs, violations, seen);
  }
}

function hasScannableValue(value, seen = new Set()) {
  if (typeof value === 'string') return value.length > 0;
  if (value instanceof Uint8Array) return value.byteLength > 0;
  if (!value || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some((item) => hasScannableValue(item, seen));
  for (const [, v] of Object.entries(value)) {
    if (hasScannableValue(v, seen)) return true;
  }
  return false;
}

/**
 * 解析裁判登记的提交根目录，结果供文件读取与目录扫描共用。
 * 先把写法归一（去掉尾部分隔符与 `.` 段）再看目录项本身：根是符号链接、不存在或不是目录一律拒收。
 */
function resolveSubmissionRoot(submissionDir) {
  if (typeof submissionDir !== 'string' || submissionDir.length === 0) {
    return { provided: false, valid: false, rootReal: null, error: null };
  }
  try {
    const declared = path.resolve(submissionDir);
    const st = fs.lstatSync(declared);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { provided: true, valid: false, rootReal: null, error: '做题方提交目录不存在或不是普通目录' };
    }
    return { provided: true, valid: true, rootReal: fs.realpathSync(declared), error: null };
  } catch {
    return { provided: true, valid: false, rootReal: null, error: '无法读取做题方提交目录' };
  }
}

/**
 * 「是否在提交根之内」的唯一判断，按平台原生路径规则比较（POSIX 上反斜杠只是普通字符）。
 * 两个参数都必须是已解析的真实路径。
 */
function isInsideRoot(rootReal, realPath) {
  const rel = path.relative(rootReal, realPath);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * 读取提交根目录内的文件：把候选路径解析成真实路径，判断过的就是随后打开的那个路径。
 * 未登记根目录、根外路径、解析失败或不是普通文件一律返回 null，不读文件、不区分文件是否存在。
 */
function readFileInsideRoot(rootCtx, candidatePath) {
  if (!rootCtx?.valid) return null;
  try {
    const realPath = fs.realpathSync(path.resolve(rootCtx.rootReal, candidatePath));
    if (!isInsideRoot(rootCtx.rootReal, realPath)) return null;
    if (!fs.statSync(realPath).isFile()) return null;
    return fs.readFileSync(realPath);
  } catch {
    return null;
  }
}

function scanEvidenceRecord(record, index, options, sigs, violations) {
  const { listName, itemLabel, kindPrefix, badKind, allowRawStructured, rootCtx } = options;
  const label = (typeof record?.path === 'string' && record.path)
    || (typeof record?.name === 'string' && record.name)
    || (typeof record?.logicalName === 'string' && record.logicalName)
    || null;
  const where = label ? `${kindPrefix === 'artifact' ? 'artifact' : 'jobLog'}:${label}` : `${listName}[${index}]`;
  const tag = `第 ${index + 1} 条${itemLabel}（${listName}[${index}]）`;

  if (allowRawStructured) {
    if (typeof record === 'string') {
      if (record.length === 0) {
        violations.push({ kind: badKind, index, where, message: `${tag}为空字符串，缺少可扫描内容` });
        return;
      }
      scanTextPayload(record, where, kindPrefix, sigs, violations);
      return;
    }
    if (record instanceof Uint8Array) {
      if (record.byteLength === 0) {
        violations.push({ kind: badKind, index, where, message: `${tag}为空字节，缺少可扫描内容` });
        return;
      }
      scanBytesPayload(record, where, kindPrefix, sigs, violations);
      return;
    }
  }

  if (!isObj(record)) {
    violations.push({
      kind: badKind,
      index,
      where,
      message: allowRawStructured ? `${tag}类型无效，必须是对象、文本或字节` : `${tag}必须是对象`,
    });
    return;
  }

  let hasTypeError = false;
  for (const field of EVIDENCE_META_STRING_FIELDS) {
    if (record[field] !== undefined) {
      if (typeof record[field] !== 'string') {
        hasTypeError = true;
        violations.push({ kind: badKind, index, where, field, message: `${tag}的 ${field} 字段类型无效，必须是字符串` });
      } else if (record[field].length > 0) {
        const fieldWhere = field === 'path' ? where : `${where}.${field}`;
        scanTextForLeaks(record[field], fieldWhere, kindPrefix, sigs, violations);
      }
    }
  }

  let declaredHash = null;
  if (record.sha256 !== undefined) {
    if (typeof record.sha256 !== 'string') {
      hasTypeError = true;
      violations.push({ kind: badKind, index, where, field: 'sha256', message: `${tag}的 sha256 字段类型无效，必须是字符串` });
    } else {
      declaredHash = normalizeHash(record.sha256);
      if (declaredHash === null) {
        hasTypeError = true;
        violations.push({ kind: badKind, index, where, field: 'sha256', message: `${tag}的 sha256 字段格式无效，必须是 64 位十六进制（可带 sha256: 前缀）` });
      } else if (sigs.hashes.has(declaredHash)) {
        violations.push({ kind: 'ref-hash-file-match', where, matchType: 'declared-sha256', target: declaredHash, message: `${where} 的声明哈希命中参考包文件` });
      }
    }
  }

  let hasInlineField = false;
  let hasScannable = false;
  const inlineDigests = [];

  if (record.text !== undefined) {
    hasInlineField = true;
    if (typeof record.text !== 'string') {
      hasTypeError = true;
      violations.push({ kind: badKind, index, where, field: 'text', message: `${tag}的 text 字段类型无效，必须是字符串` });
    } else if (record.text.length === 0) {
      violations.push({ kind: badKind, index, where, field: 'text', message: `${tag}的 text 为空，缺少可扫描内容` });
    } else {
      hasScannable = true;
      inlineDigests.push({ field: 'text', hash: sha256Hex(record.text) });
      scanTextPayload(record.text, where, kindPrefix, sigs, violations);
    }
  }

  if (record.content !== undefined) {
    hasInlineField = true;
    if (typeof record.content === 'string') {
      if (record.content.length === 0) {
        violations.push({ kind: badKind, index, where, field: 'content', message: `${tag}的 content 为空，缺少可扫描内容` });
      } else {
        hasScannable = true;
        inlineDigests.push({ field: 'content', hash: sha256Hex(record.content) });
        scanTextPayload(record.content, where, kindPrefix, sigs, violations);
      }
    } else if (record.content instanceof Uint8Array) {
      if (record.content.byteLength === 0) {
        violations.push({ kind: badKind, index, where, field: 'content', message: `${tag}的 content 字节为空，缺少可扫描内容` });
      } else {
        hasScannable = true;
        inlineDigests.push({ field: 'content', hash: sha256Hex(record.content) });
        scanBytesPayload(record.content, where, kindPrefix, sigs, violations);
      }
    } else {
      hasTypeError = true;
      violations.push({ kind: badKind, index, where, field: 'content', message: `${tag}的 content 字段类型无效，必须是字符串或字节数组` });
    }
  }

  if (record.bytes !== undefined) {
    hasInlineField = true;
    if (!(record.bytes instanceof Uint8Array)) {
      hasTypeError = true;
      violations.push({ kind: badKind, index, where, field: 'bytes', message: `${tag}的 bytes 字段类型无效，必须是字节数组` });
    } else if (record.bytes.byteLength === 0) {
      violations.push({ kind: badKind, index, where, field: 'bytes', message: `${tag}的 bytes 为空，缺少可扫描内容` });
    } else {
      hasScannable = true;
      inlineDigests.push({ field: 'bytes', hash: sha256Hex(record.bytes) });
      scanBytesPayload(record.bytes, where, kindPrefix, sigs, violations);
    }
  }

  if (record.data !== undefined) {
    hasInlineField = true;
    if (typeof record.data === 'string') {
      if (record.data.length === 0) {
        violations.push({ kind: badKind, index, where, field: 'data', message: `${tag}的 data 为空，缺少可扫描内容` });
      } else {
        hasScannable = true;
        inlineDigests.push({ field: 'data', hash: sha256Hex(record.data) });
        scanTextPayload(record.data, where, kindPrefix, sigs, violations);
      }
    } else if (record.data instanceof Uint8Array) {
      if (record.data.byteLength === 0) {
        violations.push({ kind: badKind, index, where, field: 'data', message: `${tag}的 data 字节为空，缺少可扫描内容` });
      } else {
        hasScannable = true;
        inlineDigests.push({ field: 'data', hash: sha256Hex(record.data) });
        scanBytesPayload(record.data, where, kindPrefix, sigs, violations);
      }
    } else if (isObj(record.data) || Array.isArray(record.data)) {
      scanValueForLeaks(record.data, where, kindPrefix, sigs, violations);
      if (hasScannableValue(record.data)) {
        hasScannable = true;
      } else {
        violations.push({ kind: badKind, index, where, field: 'data', message: `${tag}的 data 缺少可扫描内容` });
      }
    } else {
      hasTypeError = true;
      violations.push({ kind: badKind, index, where, field: 'data', message: `${tag}的 data 字段类型无效` });
    }
  }

  // 扫描记录上其余自定义字段，防止借扩展键夹带参考信息；对日志也支持直接传入结构化对象（如 job/process 记录）
  let extraStructuredScannable = false;
  for (const [k, v] of Object.entries(record)) {
    if (EVIDENCE_KNOWN_KEYS.has(k)) continue;
    scanTextForLeaks(k, `${where}.${k}`, kindPrefix, sigs, violations);
    scanValueForLeaks(v, `${where}.${k}`, kindPrefix, sigs, violations);
    if (allowRawStructured && hasScannableValue(v)) extraStructuredScannable = true;
  }
  if (extraStructuredScannable) hasScannable = true;

  const explicitFilePath = typeof record.filePath === 'string' && record.filePath.trim() ? record.filePath.trim() : null;
  // 日志带内联内容时 path/file 只是标签（日志可能由裁判侧独立采集）；要按磁盘文件核对须用 filePath 显式给出
  const labelOnly = allowRawStructured && explicitFilePath === null && (hasInlineField || hasScannable);
  const diskCandidate = explicitFilePath
    || (!labelOnly && typeof record.path === 'string' && record.path.trim())
    || (!labelOnly && typeof record.file === 'string' && record.file.trim())
    || null;

  let pathOutOfBounds = false;
  const pathOnlyRecord = !hasInlineField && !hasScannable && !hasTypeError && diskCandidate !== null;
  const mustVerifyActualFile = !hasTypeError && diskCandidate !== null && (
    pathOnlyRecord
    || Boolean(rootCtx?.provided)
    || explicitFilePath !== null
    || path.isAbsolute(diskCandidate)
  );

  if (mustVerifyActualFile) {
    const fileBytes = readFileInsideRoot(rootCtx, diskCandidate);
    if (fileBytes === null) {
      pathOutOfBounds = true;
      violations.push({
        kind: 'path-out-of-bounds',
        index,
        where,
        message: `${tag}路径越界，拒绝读取提交根目录外、未登记根目录或无法解析的文件路径`,
      });
    } else {
      hasScannable = true;
      scanBytesPayload(fileBytes, where, kindPrefix, sigs, violations);
      const actualHash = sha256Hex(fileBytes);
      for (const item of inlineDigests) {
        if (item.hash !== actualHash) {
          violations.push({
            kind: 'inline-file-hash-mismatch',
            index,
            where,
            field: item.field,
            expectedHash: actualHash,
            inlineHash: item.hash,
            message: `${tag}的内联 ${item.field} 与实际文件哈希不一致`,
          });
        }
      }
      if (declaredHash && declaredHash !== actualHash) {
        violations.push({
          kind: 'inline-file-hash-mismatch',
          index,
          where,
          field: 'sha256',
          expectedHash: actualHash,
          inlineHash: declaredHash,
          message: `${tag}的声明 sha256 与实际文件哈希不一致`,
        });
      }
    }
  }

  if (!hasScannable && !hasInlineField && !hasTypeError && !pathOutOfBounds) {
    violations.push({
      kind: badKind,
      index,
      where,
      message: `${tag}缺少可扫描内容（需提供非空文本、字节或可读文件路径）`,
    });
  }
}

function resolveSymlinkRealPath(linkPath, parentDir, rawTarget) {
  try {
    return fs.realpathSync(linkPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') return null;
  }
  const isAbs = path.isAbsolute(rawTarget);
  const parts = rawTarget.split(path.sep === '\\' ? /[\\/]+/ : /\/+/).filter((p) => p.length > 0 && p !== '.');
  let cur;
  try {
    cur = isAbs ? path.parse(rawTarget).root : fs.realpathSync(parentDir);
  } catch {
    cur = isAbs ? path.parse(rawTarget).root : path.resolve(parentDir);
  }
  for (const seg of parts) {
    const next = path.resolve(cur, seg);
    try {
      cur = fs.realpathSync(next);
    } catch (err) {
      if (err?.code === 'ENOENT') cur = next;
      else return null;
    }
  }
  return cur;
}

function scanSubmissionDirectory(rootCtx, sigs, violations) {
  const { rootReal } = rootCtx;
  let scannedFiles = 0;
  const walk = (cur, relPrefix) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(full);
        const realTarget = resolveSymlinkRealPath(full, cur, rawTarget);
        const scanParts = [rel, rawTarget];
        if (realTarget) scanParts.push(realTarget);
        scanTextForLeaks(scanParts.join('\n'), `symlink:${rel}`, 'artifact', sigs, violations);
        const inside = realTarget !== null && isInsideRoot(rootReal, realTarget);
        if (!inside) {
          violations.push({
            kind: 'ref-symlink-leak',
            where: `symlink:${rel}`,
            target: rawTarget,
            realTarget,
            message: `提交目录中的符号链接 ${rel} 真实路径指向目录外`,
          });
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        scanTextForLeaks(rel, `artifact:${rel}`, 'artifact', sigs, violations);
        const bytes = readFileInsideRoot(rootCtx, full);
        if (bytes === null) {
          violations.push({ kind: 'path-out-of-bounds', where: `artifact:${rel}`, message: `提交目录中的文件 ${rel} 无法在提交根目录内读取` });
          continue;
        }
        scannedFiles++;
        scanBytesPayload(bytes, `artifact:${rel}`, 'artifact', sigs, violations);
      }
    }
  };
  walk(rootReal, '');
  return scannedFiles;
}

/**
 * 参考图隔离检查：判定前核查做题方提交的产物与作业日志中是否出现参考包的路径、标识或哈希。
 * 参考包仅挂载给裁判，做题方产物、元数据、脚本、账本与进程日志均不得命中任何参考包特征。
 */
export function verifyReferenceIsolation(input) {
  if (!isObj(input)) {
    return freeze({ ok: false, checked: { refPacks: 0, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'bad-input', where: 'input', message: '隔离检查输入必须是对象' }] });
  }
  const { refPacks, artifacts, jobLogs, job, processes, frames, submissionDir } = input;
  const packList = Array.isArray(refPacks) ? refPacks : (isObj(refPacks) ? [refPacks] : []);
  if (packList.length === 0) {
    return freeze({ ok: false, checked: { refPacks: 0, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'missing-ref-pack', where: 'refPacks', message: '缺少裁判参考包描述，无法验证隔离' }] });
  }
  const sigs = collectRefSignatures(packList);
  if (sigs.paths.length === 0 && sigs.refs.length === 0 && sigs.hashes.size === 0) {
    return freeze({ ok: false, checked: { refPacks: packList.length, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'invalid-ref-pack', where: 'refPacks', message: '参考包描述未提供任何有效路径、标识或哈希' }] });
  }

  const badArtifactsType = artifacts !== undefined && artifacts !== null && !Array.isArray(artifacts);
  const artifactList = Array.isArray(artifacts) ? artifacts : [];
  const logList = Array.isArray(jobLogs) ? jobLogs : (jobLogs !== undefined && jobLogs !== null ? [jobLogs] : []);
  const procList = Array.isArray(processes) ? processes : (processes !== undefined && processes !== null ? [processes] : []);
  const frameList = Array.isArray(frames) ? frames : (frames !== undefined && frames !== null ? [frames] : []);
  const hasJob = job !== undefined && job !== null;
  const hasScannableJob = hasJob && hasScannableValue(job);
  const hasScannableProcesses = procList.some((p) => hasScannableValue(p));
  const hasScannableFrames = frameList.some((f) => hasScannableValue(f));
  const hasDir = typeof submissionDir === 'string' && submissionDir.length > 0;
  if (!badArtifactsType && artifactList.length === 0 && logList.length === 0 && !hasDir && !hasScannableJob && !hasScannableProcesses && !hasScannableFrames) {
    return freeze({ ok: false, checked: { refPacks: packList.length, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'missing-submission', where: 'submission', message: '缺少做题方产物或作业日志，无法验证参考图隔离' }] });
  }

  const rootCtx = resolveSubmissionRoot(submissionDir);
  const violations = [];
  if (badArtifactsType) {
    violations.push({ kind: 'bad-artifact', where: 'artifacts', message: 'artifacts 必须是数组' });
  }
  for (let i = 0; i < artifactList.length; i++) {
    scanEvidenceRecord(artifactList[i], i, {
      listName: 'artifacts',
      itemLabel: '产物',
      kindPrefix: 'artifact',
      badKind: 'bad-artifact',
      allowRawStructured: false,
      rootCtx,
    }, sigs, violations);
  }

  for (let i = 0; i < logList.length; i++) {
    scanEvidenceRecord(logList[i], i, {
      listName: 'jobLogs',
      itemLabel: '日志',
      kindPrefix: 'job-log',
      badKind: 'bad-job-log',
      allowRawStructured: true,
      rootCtx,
    }, sigs, violations);
  }

  if (frameList.length > 0) {
    for (let i = 0; i < frameList.length; i++) {
      scanValueForLeaks(frameList[i], Array.isArray(frames) ? `frames[${i}]` : 'frames', 'artifact', sigs, violations);
    }
  }

  let extraLogSources = 0;
  if (hasJob) {
    extraLogSources += 1;
    scanValueForLeaks(job, 'job', 'job-log', sigs, violations);
  }
  if (procList.length > 0) {
    extraLogSources += procList.length;
    for (let i = 0; i < procList.length; i++) {
      scanValueForLeaks(procList[i], Array.isArray(processes) ? `processes[${i}]` : 'processes', 'job-log', sigs, violations);
    }
  }

  let dirFiles = 0;
  if (rootCtx.valid) dirFiles = scanSubmissionDirectory(rootCtx, sigs, violations);
  else if (rootCtx.provided) violations.push({ kind: 'bad-submission-dir', where: submissionDir, message: rootCtx.error });

  return freeze({
    ok: violations.length === 0,
    checked: { refPacks: packList.length, artifacts: artifactList.length + dirFiles, jobLogs: logList.length + extraLogSources },
    violations,
  });
}

/** 判定前防作弊联合检查：依次执行渲染器进程对账与参考图隔离核查。 */
export function runAntiCheatChecks(input) {
  if (!isObj(input)) {
    return freeze({ ok: false, renderer: null, isolation: null, failures: [{ kind: 'bad-input', message: '联合核查输入必须是对象' }] });
  }
  const renderer = verifyRendererProcesses({
    frames: input.frames,
    processes: input.processes,
    job: input.job,
    film: input.film,
    jobId: input.jobId,
    attempt: input.attempt,
    instance: input.instance,
    requireAttemptBinding: input.requireAttemptBinding,
    expectedFrames: input.expectedFrames,
    expectedFrameCount: input.expectedFrameCount,
    frameCount: input.frameCount,
    totalFrames: input.totalFrames,
  });
  const isolation = verifyReferenceIsolation({
    refPacks: input.refPacks,
    artifacts: input.artifacts,
    jobLogs: input.jobLogs,
    job: input.job,
    processes: input.processes,
    frames: input.frames,
    submissionDir: input.submissionDir,
  });
  return freeze({
    ok: renderer.ok && isolation.ok,
    renderer,
    isolation,
    failures: [...renderer.failures, ...isolation.violations],
  });
}
