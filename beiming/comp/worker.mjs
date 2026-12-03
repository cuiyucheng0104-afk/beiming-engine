#!/usr/bin/env node
// 独立合成编码工作进程：校验 comp-job/0.1、母版编码围栏与亲和预算，零拷贝解析 ArtifactRef，隔离进程执行交付。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { checkContract } from './audio.mjs';
import { deliver } from './deliver.mjs';
import { checkLocalityGuard, errorExitCode, resolveEncoderProfile } from './profiles.mjs';
import { framePath } from './stitch.mjs';
import { CompError, bad } from './tool.mjs';

export const WORKER_PATH = fileURLToPath(import.meta.url);
const CAS_RE = /^cas:\/\/sha256\/([0-9a-f]{64})$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const serializeError = (err) => ({ code: typeof err?.code === 'string' ? err.code : 'failure.comp-worker', message: String(err?.message ?? err), hint: typeof err?.hint === 'string' ? err.hint : '' });
const deserializeError = (obj) => new CompError(obj?.code || 'failure.comp-worker', obj?.message || 'comp-worker 执行失败', obj?.hint || '');

function linkZeroCopy(src, dst) {
  try { linkSync(src, dst); return; } catch {}
  try { symlinkSync(src, dst, process.platform === 'win32' ? 'file' : undefined); return; } catch {}
  copyFileSync(src, dst);
}

/** 零拷贝解析单个 ArtifactRef 并校验存在性、字节数与可选 sha256。 */
export function resolveArtifactRef(ref, { casRoot, verifySha256 = true } = {}) {
  if (!ref || typeof ref !== 'object' || typeof ref.uri !== 'string') throw bad('ArtifactRef 缺少有效的 uri');
  if (!Number.isInteger(ref.bytes) || ref.bytes < 0) throw bad(`ArtifactRef bytes 必须是非负整数：${ref.uri}`);
  const casMatch = CAS_RE.exec(ref.uri);
  if (!casMatch && !ref.uri.startsWith('file://')) throw bad(`ArtifactRef uri 仅支持 cas://sha256/<64hex> 或 file://：${ref.uri}`);
  if (ref.sha256 !== undefined && !SHA_RE.test(ref.sha256)) throw bad(`ArtifactRef sha256 格式非法：${ref.sha256}`);
  if (casMatch && ref.sha256 !== undefined && ref.sha256 !== casMatch[1]) throw bad(`ArtifactRef uri 摘要 ${casMatch[1]} 与 sha256 字段 ${ref.sha256} 不一致`);
  let filePath = null;
  if (typeof ref.localPath === 'string' && ref.localPath.trim()) {
    filePath = resolve(ref.localPath);
  } else if (ref.uri.startsWith('file://')) {
    try { filePath = fileURLToPath(ref.uri); } catch (e) { throw bad(`无法解析 file:// URI：${ref.uri}（${e.message}）`); }
  } else if (casMatch) {
    if (!casRoot) throw new CompError('contract.delivery-mismatch', `无法解析 CAS 引用 ${ref.uri}：未提供 localPath 或 casRoot`);
    const hex = casMatch[1];
    filePath = [join(casRoot, 'sha256', hex.slice(0, 2), hex), join(casRoot, 'sha256', hex), join(casRoot, hex.slice(0, 2), hex), join(casRoot, hex)]
      .find((p) => statSync(p, { throwIfNoEntry: false })?.isFile()) ?? null;
    if (!filePath) throw new CompError('contract.delivery-mismatch', `本地 CAS 找不到产物：${ref.uri}`);
  }
  const st = statSync(filePath, { throwIfNoEntry: false });
  if (!st?.isFile()) throw new CompError('contract.delivery-mismatch', `输入产物不存在或不是普通文件：${filePath}`);
  if (st.size !== ref.bytes) throw new CompError('contract.delivery-mismatch', `输入产物字节数不符（${ref.uri}）：声明 ${ref.bytes}，实际 ${st.size}`);
  const expectedHash = casMatch?.[1] ?? ref.sha256 ?? null;
  if (expectedHash && verifySha256 !== false) {
    const actualHash = sha256File(filePath);
    if (actualHash !== expectedHash) throw new CompError('contract.delivery-mismatch', `输入产物 sha256 不符（${ref.uri}）：期望 ${expectedHash}，实际 ${actualHash}`);
  }
  return { path: filePath, bytes: st.size, sha256: expectedHash };
}

function resolveSequence(seq, { casRoot, verifySha256, ensureStageDir, label, defaultKind }) {
  const { artifacts, overlay, ...rest } = seq;
  const start = seq.start ?? 0;
  let pattern = seq.pattern;
  if (Array.isArray(artifacts) && artifacts.length > 0) {
    const resolved = artifacts.map((r) => resolveArtifactRef(r, { casRoot, verifySha256 }));
    if (!(Boolean(pattern) && resolved.every((r, i) => resolve(framePath(pattern, start + i)) === r.path))) {
      const ext = seq.kind ?? defaultKind ?? 'exr';
      const dir = join(ensureStageDir(), label);
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < resolved.length; i++) linkZeroCopy(resolved[i].path, join(dir, `f${String(i).padStart(4, '0')}.${ext}`));
      pattern = join(dir, `f%04d.${ext}`);
      rest.start = 0;
    }
  }
  const out = { ...rest, pattern };
  if (overlay) out.overlay = resolveSequence(overlay, { casRoot, verifySha256, ensureStageDir, label: `${label}-overlay`, defaultKind: 'png' });
  return out;
}

/** 在当前进程内校验并执行一条 comp-job/0.1 合成作业。 */
export function executeCompJob(job, { localityGroup, verifySha256 = true } = {}) {
  if (!job || typeof job !== 'object' || Array.isArray(job) || job.format !== 'comp-job/0.1') throw bad('输入须为 comp-job/0.1 对象');
  const profile = resolveEncoderProfile({ deliveryTier: job.deliveryTier, encoder: job.encoder });
  const locality = checkLocalityGuard(job, { workerLocalityGroup: localityGroup });
  checkContract(job, 'comp-job/0.1');

  const { inputs, output } = job;
  const casRoot = output.casRoot;
  let stageDir = null;
  const ensureStageDir = () => (stageDir ??= mkdtempSync(join(tmpdir(), 'beiming-comp-stage-')));
  try {
    const lock = typeof inputs.lock?.uri === 'string' ? resolveArtifactRef(inputs.lock, { casRoot, verifySha256 }).path : inputs.lock;
    const frames = {};
    for (const [shotId, seq] of Object.entries(inputs.frames)) {
      frames[shotId] = resolveSequence(seq, { casRoot, verifySha256, ensureStageDir, label: `shot-${shotId}` });
    }
    const view = {};
    if (inputs.view?.shaper) view.shaper = inputs.view.shaper;
    if (inputs.view?.lut) {
      const r = resolveArtifactRef(inputs.view.lut, { casRoot, verifySha256 });
      if (r.path.toLowerCase().endsWith('.cube')) view.lutPath = r.path;
      else { const dst = join(ensureStageDir(), inputs.view.lut.name ?? 'view.cube'); linkZeroCopy(r.path, dst); view.lutPath = dst; }
    }
    if (inputs.view?.chainDir) {
      for (const ref of inputs.view.chainArtifacts ?? []) resolveArtifactRef(ref, { casRoot, verifySha256 });
      view.chainDir = resolve(inputs.view.chainDir);
    } else if (Array.isArray(inputs.view?.chainArtifacts) && inputs.view.chainArtifacts.length > 0) {
      const chainDir = join(ensureStageDir(), 'view-chain');
      mkdirSync(chainDir, { recursive: true });
      for (const ref of inputs.view.chainArtifacts) {
        const r = resolveArtifactRef(ref, { casRoot, verifySha256 });
        linkZeroCopy(r.path, join(chainDir, ref.name ?? basename(r.path)));
      }
      view.chainDir = chainDir;
    }
    const tracks = (inputs.tracks ?? []).map((t) => ({
      path: resolveArtifactRef(t.artifact, { casRoot, verifySha256 }).path, at: t.at ?? 0, ...(t.gainDb !== undefined ? { gainDb: t.gainDb } : {}),
    }));
    const events = inputs.events ?? { format: 'events/0.1', film: inputs.film.id, fps: inputs.film.output.fps, frames: inputs.film.output.frames, events: [] };
    const bundle = deliver({
      film: inputs.film, events, lock, frames, view, outDir: output.outDir, tier: profile.compTier, tracks,
      ...(inputs.bed !== undefined ? { bed: inputs.bed } : {}),
      ...(inputs.audioScript !== undefined ? { audioScript: inputs.audioScript } : {}),
      ...(job.timeoutMs !== undefined ? { timeoutMs: job.timeoutMs } : {}),
    });
    return { ...bundle, workerPid: process.pid, profile, locality };
  } finally {
    if (stageDir) rmSync(stageDir, { recursive: true, force: true });
  }
}

function killWorkerTree(pid, force = false) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }); } catch {}
    return;
  }
  const sig = force ? 'SIGKILL' : 'SIGTERM';
  try { process.kill(-pid, sig); } catch { try { process.kill(pid, sig); } catch {} }
}

function mapProcessFailure(status, stderrText, outPath) {
  if (existsSync(outPath)) {
    try {
      const payload = JSON.parse(readFileSync(outPath, 'utf8'));
      if (payload?.ok === true) return { ok: true, result: payload.result };
      if (payload?.error) return { ok: false, error: deserializeError(payload.error) };
    } catch {}
  }
  const code = status === 2 ? 'usage.bad-argument' : status === 3 ? 'env.ffmpeg-missing'
    : status === 4 ? 'contract.bad-value' : status === 124 ? 'timeout.ffmpeg' : 'failure.comp-worker';
  const tail = String(stderrText ?? '').trim().slice(-400);
  return { ok: false, error: new CompError(code, `comp-worker 异常退出（code=${status}）${tail ? `：${tail}` : ''}`) };
}

/** 宿主可编程异步入口：以独立 Node 子进程执行 comp-worker，支持 signal 取消与受控进程树清理。 */
export function runCompWorkerJob(job, { localityGroup, signal, timeoutMs, onSpawn, onExit } = {}) {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new CompError('failure.comp-worker', '合成作业已取消'));
  const effectiveTimeout = timeoutMs ?? job?.timeoutMs;
  const work = mkdtempSync(join(tmpdir(), 'beiming-comp-worker-'));
  const jobPath = join(work, 'job.json'), outPath = join(work, 'result.json');
  writeFileSync(jobPath, JSON.stringify(job));
  const args = [WORKER_PATH, '--job', jobPath, '--out', outPath, ...(localityGroup ? ['--locality', localityGroup] : [])];

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false, aborted = false, timedOut = false, killTimer = null, timeoutHandle = null, stderr = '';
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    const pid = child.pid;
    child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk.toString('utf8')).slice(-8192); });
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (killTimer) clearTimeout(killTimer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (pid) try { onExit?.(pid); } catch {}
      rmSync(work, { recursive: true, force: true });
      if (err) rejectPromise(err); else resolvePromise(value);
    };
    const terminate = () => {
      killWorkerTree(pid, false);
      killTimer = setTimeout(() => killWorkerTree(pid, true), 250);
      killTimer.unref?.();
    };
    const onAbort = () => { aborted = true; terminate(); };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (Number.isFinite(effectiveTimeout) && effectiveTimeout > 0) {
      timeoutHandle = setTimeout(() => { timedOut = true; terminate(); }, effectiveTimeout);
      timeoutHandle.unref?.();
    }
    child.on('error', (err) => finish(new CompError('failure.comp-worker', `无法启动 comp-worker：${err.message}`)));
    child.on('close', (code) => {
      if (aborted) return finish(signal?.reason ?? new CompError('failure.comp-worker', '合成作业已取消'));
      if (timedOut) return finish(CompError.toolTimeout('comp-worker', effectiveTimeout));
      const mapped = mapProcessFailure(code, stderr, outPath);
      return mapped.ok ? finish(null, mapped.result) : finish(mapped.error);
    });
    if (pid) try { onSpawn?.(pid); } catch {}
    if (signal?.aborted && !aborted) onAbort();
  });
}

/** 宿主同步调用入口：同样在独立 Node 子进程执行 comp-worker，兼容既有同步调用方。 */
export function runCompWorkerJobSync(job, { localityGroup, timeoutMs } = {}) {
  const effectiveTimeout = timeoutMs ?? job?.timeoutMs;
  const work = mkdtempSync(join(tmpdir(), 'beiming-comp-worker-'));
  const jobPath = join(work, 'job.json'), outPath = join(work, 'result.json');
  try {
    writeFileSync(jobPath, JSON.stringify(job));
    const args = [WORKER_PATH, '--job', jobPath, '--out', outPath, ...(localityGroup ? ['--locality', localityGroup] : [])];
    const run = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: effectiveTimeout, windowsHide: true });
    if (run.error?.code === 'ETIMEDOUT') throw CompError.toolTimeout('comp-worker', effectiveTimeout);
    if (run.error) throw new CompError('failure.comp-worker', `无法启动 comp-worker：${run.error.message}`);
    const mapped = mapProcessFailure(run.status, run.stderr, outPath);
    if (mapped.ok) return mapped.result;
    throw mapped.error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const opts = { serve: false, job: null, out: null, locality: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--serve') opts.serve = true;
    else if (a === '--job' && argv[i + 1]) opts.job = argv[++i];
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--locality' && argv[i + 1]) opts.locality = argv[++i];
    else throw bad(`未知参数或缺少取值：${a}`);
  }
  return opts;
}

async function runServe(localityGroup) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const stop = () => { rl.close(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  for await (const raw of rl) {
    const line = raw.trim();
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
      if (!req || typeof req !== 'object' || Array.isArray(req)) throw bad('请求必须是 JSON 对象');
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ id: null, ok: false, error: serializeError(bad(`无效 JSON 请求：${err.message}`)) })}\n`);
      continue;
    }
    const id = req.id ?? null;
    try {
      const result = executeCompJob(req.job, { localityGroup: req.localityGroup ?? localityGroup });
      process.stdout.write(`${JSON.stringify({ id, ok: true, result })}\n`);
    } catch (err) {
      process.stdout.write(`${JSON.stringify({ id, ok: false, error: serializeError(err) })}\n`);
    }
  }
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.serve) { await runServe(opts.locality); return; }
  if (!opts.job) throw bad('用法：node beiming/comp/worker.mjs --job <manifest.json> --out <result.json> [--locality <group>] | --serve [--locality <group>]');
  try {
    let job;
    try { job = JSON.parse(readFileSync(opts.job, 'utf8')); }
    catch (err) { throw bad(`无法读取或解析作业清单 ${opts.job}：${err.message}`); }
    const result = executeCompJob(job, { localityGroup: opts.locality });
    const text = `${JSON.stringify({ ok: true, result }, null, 2)}\n`;
    if (opts.out) { mkdirSync(dirname(resolve(opts.out)), { recursive: true }); writeFileSync(opts.out, text); }
    else process.stdout.write(text);
  } catch (err) {
    const payload = { ok: false, error: serializeError(err) };
    if (opts.out) { try { mkdirSync(dirname(resolve(opts.out)), { recursive: true }); writeFileSync(opts.out, `${JSON.stringify(payload, null, 2)}\n`); } catch {} }
    process.stderr.write(`${payload.error.code}: ${payload.error.message}\n`);
    process.exit(errorExitCode(payload.error.code));
  }
}

function isMainEntry() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(WORKER_PATH); }
  catch { return resolve(process.argv[1]) === resolve(WORKER_PATH); }
}

if (isMainEntry()) {
  runCli().catch((err) => {
    const e = serializeError(err);
    process.stderr.write(`${e.code}: ${e.message}\n`);
    process.exit(errorExitCode(e.code));
  });
}
