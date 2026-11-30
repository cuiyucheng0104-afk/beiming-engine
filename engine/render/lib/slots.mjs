// 北冥引擎 · 机器级渲染槽位与共享 GPU 守卫（video / shots 调用；B 路线 native.mjs 复用 probeSharedGpu）。
//
// 渲染槽位（可选）：设了 RENDER_SLOTS=N（或 --slots N）时，这台机器同时最多 N 个整片渲染，多出来的排队，前一个结束后自动开始。
//   方法借鉴 cases/vendor/lemo-opuscar/core/render/slot.mjs@bebbbe1（目录即槽位、心跳、过期接管、mkdir 互斥），这里是独立实现：
//   - 槽位目录：BEIMING_SLOT_DIR，默认 <系统临时目录>/beiming-render-slots-<用户>；所有检出共用（只读仓库也能用）
//   - 一个槽位 = 一个子目录 slot<i>，里面 owner.json 记持有者，持有者每 15 秒刷新它的修改时间
//   - 持有者进程已不在（同一台机器）或心跳超过 90 秒没动 → 槽位过期，可接管；所有“查看 → 接管 / 占用”都在 .mutex 目录锁里做
//   - 外层调度已经替这次渲染占了槽位（BEIMING_SLOT_HELD=1）时直接放行
//   acquireSlot({ slots, wait, timeoutMs, signal, log, label }) → release()；满了且 wait=false → 退出码 5；等超时 → 退出码 124
//
// 共享 GPU 守卫：开渲前采样一次——有 nvidia-smi 时查任一块卡占用率高于 BEIMING_GPU_BUSY_UTIL（默认 10%）
//   或空闲显存低于 BEIMING_GPU_MIN_FREE_MB（默认 2048）；无论有无 nvidia-smi 都会查 ComfyUI 队列（COMFY_URL，
//   默认 http://127.0.0.1:8188，保留 URL 子路径）。任一项正忙默认每 15 秒再看一次直到空闲（--wait-timeout 秒后放弃，
//   退出码 124），--no-wait 时直接退出码 5。从不终止别人的进程。nvidia-smi 与 ComfyUI 都不可用时记 available=false。
//   probeSharedGpu() → { available, busy, reasons[], thresholds, nvidia, comfy }
//   checkSharedGpu() → { available, busy, reasons[], gpus[], comfy }
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { RenderError } from './errors.mjs';
import { alive } from './lock.mjs';

const BEAT_MS = 15000, STALE_MS = 90000, MUTEX_STALE_MS = 10000;
const abortReason = signal => signal.reason ?? new Error('aborted');
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(abortReason(signal)); return; }
  let t = null;
  const onAbort = () => { clearTimeout(t); reject(abortReason(signal)); };
  t = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});
const user = () => { try { return os.userInfo().username.replace(/[^A-Za-z0-9_-]/g, '_'); } catch { return 'user'; } };
export const slotDir = () => process.env.BEIMING_SLOT_DIR || path.join(os.tmpdir(), `beiming-render-slots-${user()}`);
const mtime = p => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const readOwner = d => { try { return JSON.parse(fs.readFileSync(path.join(d, 'owner.json'), 'utf8')); } catch { return null; } };

function stale(d) {
  const o = readOwner(d);
  if (!o) return Date.now() - mtime(d) > MUTEX_STALE_MS;
  if (o.host === os.hostname() && !alive(o.pid)) return true;
  return Date.now() - mtime(path.join(d, 'owner.json')) > STALE_MS;
}

function withMutex(dir, fn) {
  const m = path.join(dir, '.mutex');
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(m); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      if (Date.now() - mtime(m) > MUTEX_STALE_MS) { try { fs.rmdirSync(m); } catch {} continue; }
      const t = Date.now() + 5 + (i % 7); while (Date.now() < t) { /* 极短的自旋：持锁者只做几次文件操作 */ }
    }
  }
  try { return fn(); } finally { try { fs.rmdirSync(m); } catch {} }
}

/** 试着占一个槽位；占到返回目录，满了返回 null（导出给测试） */
export function tryTake(dir, slots, label) {
  return withMutex(dir, () => {
    for (let i = 0; i < slots; i++) {
      const d = path.join(dir, `slot${i}`);
      if (fs.existsSync(d)) {
        if (!stale(d)) continue;
        const tomb = `${d}.stale-${process.pid}-${Date.now()}`;
        try { fs.renameSync(d, tomb); fs.rmSync(tomb, { recursive: true, force: true }); } catch { continue; }
      }
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'owner.json'), JSON.stringify({ pid: process.pid, host: os.hostname(), started: new Date().toISOString(), label }));
      return d;
    }
    return null;
  });
}

export function slotCount(value = process.env.RENDER_SLOTS) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 256) throw new RenderError('usage.bad-value', `RENDER_SLOTS / --slots 必须是 1–256 的整数（收到 ${value}）`, { hint: '不限槽位就不设 RENDER_SLOTS' });
  return n;
}

export async function acquireSlot({ slots = slotCount(), wait = true, timeoutMs = Infinity, signal, log, label = path.basename(process.argv[1] || 'render') } = {}) {
  if (!slots || process.env.BEIMING_SLOT_HELD === '1') return Object.assign(() => {}, { info: { slots: slots ?? null, held: process.env.BEIMING_SLOT_HELD === '1' } });
  const dir = slotDir();
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  for (let n = 0; ; n++) {
    if (signal?.aborted) throw abortReason(signal);
    const d = tryTake(dir, slots, label);
    if (d) {
      const beat = setInterval(() => { try { const t = new Date(); fs.utimesSync(path.join(d, 'owner.json'), t, t); } catch {} }, BEAT_MS);
      beat.unref();
      let done = false;
      const release = () => {
        if (done) return; done = true; clearInterval(beat); process.removeListener('exit', release);
        if (readOwner(d)?.pid === process.pid) { const tomb = `${d}.rel-${process.pid}-${Date.now()}`; try { fs.renameSync(d, tomb); fs.rmSync(tomb, { recursive: true, force: true }); } catch {} }
      };
      process.on('exit', release);
      return Object.assign(release, { info: { slots, slot: path.basename(d), waitedSeconds: +((Date.now() - t0) / 1000).toFixed(1) } });
    }
    if (!wait) throw new RenderError('busy.slots-full', `这台机器的 ${slots} 个渲染槽位都占着（RENDER_SLOTS=${slots}）`, { hint: '等别的渲染结束后重试，或去掉 --no-wait 让它排队' });
    if (signal?.aborted) throw abortReason(signal);
    if (Date.now() - t0 > timeoutMs) throw new RenderError('timeout.slot', `等渲染槽位超过 ${timeoutMs / 1000} 秒`, { hint: '槽位一直满：看看是不是有渲染卡住了（槽位目录在系统临时目录的 beiming-render-slots-<用户> 下，可用 BEIMING_SLOT_DIR 改）' });
    if (n % 15 === 0) log?.info(`排队等渲染槽位（最多 ${slots} 个同时渲染）…`);
    await sleep(2000, signal);
  }
}

// ── 共享 GPU ──

const DEFAULT_MAX_UTIL = 10, DEFAULT_MIN_FREE_MB = 2048, DEFAULT_COMFY_URL = 'http://127.0.0.1:8188';

function parseThreshold(raw, fallback, { name, min = 0, max = Infinity }) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  if (typeof raw === 'boolean') throw new RenderError('usage.bad-value', `${name} 必须是数字（收到 ${raw}）`, { hint: `不设或留空时使用默认值 ${fallback}` });
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) {
    const range = Number.isFinite(max) ? `${min}–${max}` : `≥ ${min}`;
    throw new RenderError('usage.bad-value', `${name} 必须是 ${range} 的数字（收到 ${raw}）`, { hint: `不设或留空时使用默认值 ${fallback}` });
  }
  return n;
}

function comfyQueueUrl(base) {
  const u = new URL(base);
  u.pathname = u.pathname.endsWith('/') ? `${u.pathname}queue` : `${u.pathname}/queue`;
  return u;
}

function nvidiaSmi(env = process.env) {
  const r = spawnSync('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 5000, env, windowsHide: true });
  if (r.error || r.status !== 0) return null;
  const gpus = r.stdout.trim().split(/\r?\n/).filter(Boolean).map(l => {
    const parts = l.split(',').map(s => s.trim());
    if (parts.length < 4) return null;
    const [util, used, total] = parts.slice(-3);
    const name = parts.slice(0, -3).join(', ');
    return { name, util: Number(util), memUsedMB: Number(used), memTotalMB: Number(total) };
  }).filter(Boolean);
  return gpus.length ? gpus : null;
}

async function probeComfyQueue(rawUrl) {
  const base = typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl.trim() : DEFAULT_COMFY_URL;
  const comfy = { url: base, checked: false };
  try {
    const r = await fetch(comfyQueueUrl(base), { signal: AbortSignal.timeout(2500) });
    comfy.status = r.status;
    if (!r.ok) { comfy.reason = `HTTP ${r.status}`; return comfy; }
    const j = await r.json();
    if (!j || typeof j !== 'object') { comfy.reason = '响应格式无效'; return comfy; }
    comfy.checked = true;
    comfy.running = (j.queue_running ?? []).length;
    comfy.pending = (j.queue_pending ?? []).length;
  } catch (e) {
    comfy.reason = e?.name === 'TimeoutError' ? '超时' : e?.cause?.code || e?.message || String(e);
  }
  return comfy;
}

export async function probeSharedGpu({ env = process.env, maxUtil, minFreeMB } = {}) {
  const utilLimit = parseThreshold(maxUtil ?? env.BEIMING_GPU_BUSY_UTIL, DEFAULT_MAX_UTIL, { name: 'BEIMING_GPU_BUSY_UTIL / --max-gpu-util', min: 0, max: 100 });
  const freeLimit = parseThreshold(minFreeMB ?? env.BEIMING_GPU_MIN_FREE_MB, DEFAULT_MIN_FREE_MB, { name: 'BEIMING_GPU_MIN_FREE_MB', min: 0 });
  const gpus = nvidiaSmi(env);
  const gpuReasons = [];
  if (gpus) {
    for (const g of gpus) {
      if (Number.isFinite(g.util) && g.util > utilLimit) gpuReasons.push(`${g.name} 占用率 ${g.util}%（上限 ${utilLimit}%）`);
      if (Number.isFinite(g.memTotalMB) && Number.isFinite(g.memUsedMB)) {
        const free = g.memTotalMB - g.memUsedMB;
        if (free < freeLimit) gpuReasons.push(`${g.name} 空闲显存 ${free} MB（至少 ${freeLimit} MB）`);
      }
    }
  }
  const comfy = await probeComfyQueue(env.COMFY_URL);
  const reasons = [...gpuReasons];
  if (comfy.checked && comfy.running + comfy.pending > 0) {
    reasons.push(`ComfyUI 队列里有 ${comfy.running} 个在跑、${comfy.pending} 个在等`);
  }
  const hasNvidia = gpus !== null;
  return {
    available: hasNvidia || comfy.checked,
    busy: reasons.length > 0,
    reasons,
    thresholds: { maxUtil: utilLimit, minFreeMB: freeLimit },
    nvidia: { available: hasNvidia, busy: gpuReasons.length > 0, reasons: gpuReasons, gpus: gpus ?? [] },
    comfy,
  };
}

export async function checkSharedGpu({ env = process.env, maxUtil, minFreeMB } = {}) {
  const p = await probeSharedGpu({ env, maxUtil, minFreeMB });
  const comfy = p.comfy.checked ? { running: p.comfy.running, pending: p.comfy.pending } : null;
  return { available: p.available, busy: p.busy, reasons: p.reasons, gpus: p.nvidia.gpus, comfy };
}

/** 开渲前的守卫：忙就等（或 wait=false 时退出码 5）；返回写进 run.json 的采样 */
export async function guardGpu({ enabled = true, wait = true, timeoutMs = 30 * 60 * 1000, signal, log, env = process.env } = {}) {
  if (!enabled) return { checked: false };
  const t0 = Date.now();
  for (let n = 0; ; n++) {
    if (signal?.aborted) throw abortReason(signal);
    const s = await checkSharedGpu({ env });
    if (!s.available || !s.busy) return { checked: true, ...s, waitedSeconds: +((Date.now() - t0) / 1000).toFixed(1) };
    const why = s.reasons.join('；');
    if (!wait) throw new RenderError('busy.gpu', `共享 GPU 正忙：${why}`, { hint: '等它空下来再渲（去掉 --no-wait 会自动排队），或在独占的时段渲；不要终止别人的任务' });
    if (signal?.aborted) throw abortReason(signal);
    if (Date.now() - t0 > timeoutMs) throw new RenderError('timeout.gpu-busy', `等共享 GPU 空闲超过 ${Math.round(timeoutMs / 1000)} 秒：${why}`, { hint: '共享 GPU 一直被占：和占用者协调时段，或加 --no-guard 明知故犯（会拖慢别人的任务）' });
    if (n % 4 === 0) log?.info(`共享 GPU 正忙（${why}），15 秒后再看…`);
    await sleep(15000, signal);
  }
}
