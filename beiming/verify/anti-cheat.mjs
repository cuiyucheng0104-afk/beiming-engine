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

function detectRendererFromArgv(argv) {
  if (!argv.length) return null;
  const lowered = argv.map((t) => String(t).replace(/\\/g, '/').toLowerCase());
  const bases = argv.map(baseNameLower);

  // 先识别 Blender/Cycles 特征，防止套壳启动时漏报
  for (let i = 0; i < lowered.length; i++) {
    const b = bases[i];
    const t = lowered[i];
    if (b === 'blender' || /^blender-\d+(?:\.\d+)*$/.test(b) || b === 'cycles') return 'blender';
    if (t.includes('/blender/') || t.includes('blender.app') || t.includes('beiming/sources/blender')) return 'blender';
    if ((t === '--engine' || t === '-e') && lowered[i + 1] === 'cycles') return 'blender';
    if (t.startsWith('--engine=') && t.slice('--engine='.length) === 'cycles') return 'blender';
    if (t.endsWith('.blend') && lowered.some((a) => a === '-b' || a === '--background')) return 'blender';
  }

  for (let i = 0; i < lowered.length; i++) {
    const t = lowered[i];
    if (t === '--renderer' || t === '--source') {
      const next = lowered[i + 1];
      if (next && SOURCE_RE.test(next)) return next;
    }
    if (t.startsWith('--renderer=')) {
      const v = t.slice('--renderer='.length);
      if (SOURCE_RE.test(v)) return v;
    }
    if (t.startsWith('--source=')) {
      const v = t.slice('--source='.length);
      if (SOURCE_RE.test(v)) return v;
    }
  }

  // 再识别其余已知帧源路径与宿主进程名
  for (let i = 0; i < lowered.length; i++) {
    const b = bases[i];
    const t = lowered[i];
    if (WRAPPER_BINS.has(b)) continue;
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
  }
  return null;
}

function classifyProcess(proc, index) {
  if (!isObj(proc)) return { index, valid: false, error: '进程记录必须是对象' };
  const argv = extractArgv(proc);
  const claimed = typeof proc.renderer === 'string' && proc.renderer.length > 0 ? proc.renderer : null;
  if (claimed !== null && !SOURCE_RE.test(claimed)) {
    return { index, valid: false, argv, claimed, error: `进程记录的 renderer 字段无效：${claimed}` };
  }
  if (!argv.length && claimed === null) {
    return { index, valid: false, argv, error: '进程记录缺少 file/command/cmdline 或 renderer' };
  }
  const detected = detectRendererFromArgv(argv);
  const conflict = detected !== null && claimed !== null && detected !== claimed;
  const classified = conflict ? null : (detected ?? claimed);
  return {
    index,
    valid: true,
    pid: Number.isSafeInteger(proc.pid) ? proc.pid : null,
    argv,
    detected,
    claimed,
    classified,
    conflict,
    scope: {
      frame: isInt(proc.frame) ? proc.frame : null,
      frames: Array.isArray(proc.frames) ? proc.frames.filter(isInt) : null,
      in: isInt(proc.in) ? proc.in : null,
      out: isInt(proc.out) ? proc.out : null,
      shot: typeof proc.shot === 'string' && proc.shot ? proc.shot : null,
    },
  };
}

function processAppliesToFrame(classifiedProc, frameNum, shotId) {
  const s = classifiedProc.scope;
  const hasScope = s.frame !== null || s.frames !== null || (s.in !== null && s.out !== null) || s.shot !== null;
  if (!hasScope) return true;
  if (s.frame !== null && s.frame === frameNum) return true;
  if (s.frames !== null && s.frames.includes(frameNum)) return true;
  if (s.in !== null && s.out !== null && frameNum >= s.in && frameNum < s.out) return true;
  if (s.shot !== null && shotId !== null && s.shot === shotId) return true;
  return false;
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
  if (!isObj(input)) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'bad-input', message: '核对输入必须是对象' }] });
  }
  const { frames, processes, job, film } = input;
  const failures = [];
  if (!Array.isArray(frames) || frames.length === 0) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'no-frames', message: '缺少逐帧元数据，无法对账' }] });
  }
  if (!Array.isArray(processes) || processes.length === 0) {
    return freeze({ ok: false, checkedFrames: 0, counterexampleFrame: null, frames: [], failures: [{ frame: null, kind: 'missing-process-log', message: '缺少实际启动进程记录，无法与元数据对账' }] });
  }

  if (job !== undefined) {
    if (!isObj(job) || (job.format !== undefined && job.format !== 'job/0.1')) {
      failures.push({ frame: null, kind: 'invalid-job-log', message: '作业日志格式无效，仅接受 job/0.1' });
    }
  }

  const parsedProcs = processes.map(classifyProcess);
  for (const p of parsedProcs) {
    if (!p.valid) failures.push({ frame: null, kind: 'invalid-process-record', processIndex: p.index, message: p.error });
    else if (p.conflict) failures.push({ frame: null, kind: 'process-record-conflict', processIndex: p.index, detected: p.detected, claimed: p.claimed, message: `进程记录自相矛盾：命令行对应 ${p.detected}，声明却是 ${p.claimed}` });
  }

  const seenFrames = new Set();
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

    const covering = parsedProcs.filter((p) => p.valid && processAppliesToFrame(p, frameNum, shotId));
    const foreign = covering.filter((p) => p.classified !== null && p.classified !== renderer);
    if (foreign.length > 0) {
      frameFailures.push({
        frame: frameNum,
        kind: 'renderer-process-mismatch',
        declared: renderer,
        actualProcesses: foreign.map((p) => ({ pid: p.pid, classified: p.classified, argv: p.argv })),
        message: `第 ${frameNum} 帧声明渲染器为 ${renderer}，但日志显示启动了 ${foreign.map((p) => p.classified).join('、')}`,
      });
    }
    const matching = covering.filter((p) => p.classified === renderer);
    if (matching.length === 0) {
      frameFailures.push({
        frame: frameNum,
        kind: 'missing-renderer-process',
        declared: renderer,
        message: `第 ${frameNum} 帧声明渲染器为 ${renderer}，但进程日志中没有对应的 ${renderer} 启动记录`,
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

  if (isObj(job) && Array.isArray(job.steps)) {
    for (const step of job.steps) {
      if (typeof step?.name !== 'string') continue;
      const hit = ['blender', 'three', 'core', 'legacy-page'].find((name) => new RegExp(`(?:^|[:/])${name}(?:$|[:/])`).test(step.name));
      if (hit && !declaredRenderers.has(hit)) {
        failures.push({ frame: null, kind: 'job-step-renderer-mismatch', step: step.name, actual: hit, message: `作业步骤 ${step.name} 涉及渲染器 ${hit}，但没有任何帧声明该渲染器` });
      }
    }
  }

  const counterexampleFrame = failures.find((f) => f.frame !== null)?.frame ?? null;
  return freeze({ ok: failures.length === 0, checkedFrames: frames.length, counterexampleFrame, frames: frameResults, failures });
}

/* ---------------- 参考图隔离 ---------------- */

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
    if (refName && refName.length >= 4) {
      refs.add(normalizePathText(refName));
    }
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
    // 若传入了真实存在的参考包目录，自动采集 ref.json 与包内文件哈希
    const diskDir = typeof pack.dir === 'string' ? pack.dir : (typeof pack.path === 'string' ? pack.path : null);
    if (diskDir) {
      try {
        const st = fs.lstatSync(diskDir);
        if (st.isDirectory()) {
          addPath(fs.realpathSync(diskDir));
          for (const entry of fs.readdirSync(diskDir, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const full = path.join(diskDir, entry.name);
            addPath(full);
            addHash(sha256Hex(fs.readFileSync(full)));
          }
        }
      } catch {
        // 虚拟路径仅用于文本特征比对，不要求在磁盘上存在
      }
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

function scanValueForLeaks(value, where, kindPrefix, sigs, violations, seen = new Set()) {
  if (typeof value === 'string') {
    scanTextForLeaks(value, where, kindPrefix, sigs, violations);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (value instanceof Uint8Array) {
    const digest = sha256Hex(value);
    if (sigs.hashes.has(digest)) {
      violations.push({ kind: `ref-hash-file-match`, where, matchType: 'content-sha256', target: digest, message: `${where} 的文件内容哈希与参考包文件一致` });
    }
    scanTextForLeaks(Buffer.from(value).toString('latin1'), where, kindPrefix, sigs, violations);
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

function scanSubmissionDirectory(dir, sigs, violations) {
  let rootReal;
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      violations.push({ kind: 'bad-submission-dir', where: dir, message: '做题方提交目录不存在或不是普通目录' });
      return 0;
    }
    rootReal = fs.realpathSync(dir);
  } catch {
    violations.push({ kind: 'bad-submission-dir', where: dir, message: '无法读取做题方提交目录' });
    return 0;
  }

  let scannedFiles = 0;
  const walk = (cur, relPrefix) => {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(full);
        const resolvedTarget = normalizePathText(path.resolve(cur, rawTarget));
        scanTextForLeaks(`${rawTarget}\n${resolvedTarget}`, `symlink:${rel}`, 'artifact', sigs, violations);
        if (!resolvedTarget.startsWith(`${normalizePathText(rootReal)}/`)) {
          violations.push({ kind: 'ref-symlink-leak', where: `symlink:${rel}`, target: rawTarget, message: `提交目录中的符号链接 ${rel} 指向目录外` });
        }
        continue;
      }
      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        scannedFiles++;
        scanTextForLeaks(rel, `artifact:${rel}`, 'artifact', sigs, violations);
        const bytes = fs.readFileSync(full);
        scanValueForLeaks(bytes, `artifact:${rel}`, 'artifact', sigs, violations);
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
  const { refPacks, artifacts, jobLogs, submissionDir } = input;
  const packList = Array.isArray(refPacks) ? refPacks : (isObj(refPacks) ? [refPacks] : []);
  if (packList.length === 0) {
    return freeze({ ok: false, checked: { refPacks: 0, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'missing-ref-pack', where: 'refPacks', message: '缺少裁判参考包描述，无法验证隔离' }] });
  }
  const sigs = collectRefSignatures(packList);
  if (sigs.paths.length === 0 && sigs.refs.length === 0 && sigs.hashes.size === 0) {
    return freeze({ ok: false, checked: { refPacks: packList.length, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'invalid-ref-pack', where: 'refPacks', message: '参考包描述未提供任何有效路径、标识或哈希' }] });
  }

  const artifactList = Array.isArray(artifacts) ? artifacts : [];
  const logList = Array.isArray(jobLogs) ? jobLogs : (jobLogs !== undefined && jobLogs !== null ? [jobLogs] : []);
  const hasDir = typeof submissionDir === 'string' && submissionDir.length > 0;
  if (artifactList.length === 0 && logList.length === 0 && !hasDir) {
    return freeze({ ok: false, checked: { refPacks: packList.length, artifacts: 0, jobLogs: 0 }, violations: [{ kind: 'missing-submission', where: 'submission', message: '缺少做题方产物或作业日志，无法验证参考图隔离' }] });
  }

  const violations = [];
  for (let i = 0; i < artifactList.length; i++) {
    const art = artifactList[i];
    const where = typeof art?.path === 'string' && art.path ? `artifact:${art.path}` : `artifacts[${i}]`;
    if (!isObj(art)) {
      violations.push({ kind: 'bad-artifact', where, message: '产物条目必须是对象' });
      continue;
    }
    if (typeof art.path === 'string') scanTextForLeaks(art.path, where, 'artifact', sigs, violations);
    if (typeof art.symlinkTarget === 'string') {
      scanTextForLeaks(art.symlinkTarget, `${where}.symlinkTarget`, 'artifact', sigs, violations);
    }
    const declaredHash = normalizeHash(art.sha256);
    if (declaredHash && sigs.hashes.has(declaredHash)) {
      violations.push({ kind: 'ref-hash-file-match', where, matchType: 'declared-sha256', target: declaredHash, message: `${where} 的声明哈希命中参考包文件` });
    }
    if (typeof art.text === 'string') scanTextForLeaks(art.text, where, 'artifact', sigs, violations);
    if (typeof art.content === 'string') {
      scanTextForLeaks(art.content, where, 'artifact', sigs, violations);
      const digest = sha256Hex(art.content);
      if (sigs.hashes.has(digest)) {
        violations.push({ kind: 'ref-hash-file-match', where, matchType: 'content-sha256', target: digest, message: `${where} 的文本内容哈希命中参考包文件` });
      }
    } else if (art.content instanceof Uint8Array) {
      scanValueForLeaks(art.content, where, 'artifact', sigs, violations);
    }
    if (art.bytes instanceof Uint8Array) scanValueForLeaks(art.bytes, where, 'artifact', sigs, violations);
    if (art.data !== undefined) scanValueForLeaks(art.data, where, 'artifact', sigs, violations);
  }

  for (let i = 0; i < logList.length; i++) {
    const entry = logList[i];
    const where = typeof entry?.path === 'string' && entry.path ? `jobLog:${entry.path}` : `jobLogs[${i}]`;
    scanValueForLeaks(entry, where, 'job-log', sigs, violations);
  }

  let dirFiles = 0;
  if (hasDir) dirFiles = scanSubmissionDirectory(submissionDir, sigs, violations);

  return freeze({
    ok: violations.length === 0,
    checked: { refPacks: packList.length, artifacts: artifactList.length + dirFiles, jobLogs: logList.length },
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
  });
  const isolation = verifyReferenceIsolation({
    refPacks: input.refPacks,
    artifacts: input.artifacts,
    jobLogs: input.jobLogs,
    submissionDir: input.submissionDir,
  });
  return freeze({
    ok: renderer.ok && isolation.ok,
    renderer,
    isolation,
    failures: [...renderer.failures, ...isolation.violations],
  });
}
