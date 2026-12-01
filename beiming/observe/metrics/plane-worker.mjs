// 单遍流式 Y4M 平面扫描执行器与轻量工作线程池：
// 把 blackFreezeDup / readYdifSeries 的大吞吐管道读取与融合 SIMD128 运算下沉到工作线程，
// 避免并发调用争抢主线程事件循环；空闲工作线程自动 unref 并在超时后回收，零残留句柄。
import { availableParallelism } from 'node:os';
import { env as processEnv } from 'node:process';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { streamY4mRaw } from './media-io.mjs';
import { createStreamingPlaneProcessor } from './plane-ops.mjs';

export async function scanBlackFreezeDup(filePath, {
  blackLevel,
  blackPercent,
  freezeDiff,
  freezeFrames,
  duplicateDiff,
  cutThreshold,
  env = processEnv,
}) {
  const black = [];
  const duplicates = [];
  const freezes = [];
  const cuts = [];
  let start = 0;
  let last = -1;
  let planeLen = 0;
  let uvSplit = 0;
  let blackMinPixels = 0;
  let proc = null;
  let blackCount = 0;
  let ySad = 0;
  let uSad = 0;
  let vSad = 0;
  function close(end) {
    if (end - start + 1 >= freezeFrames) freezes.push([start, end]);
  }
  await streamY4mRaw(filePath, {
    vf: 'format=yuv444p',
    pixFmt: 'yuv444p',
    planes: 3,
    env,
    onHeader({ width, height, frameBytes }) {
      planeLen = width * height;
      uvSplit = planeLen * 2;
      blackMinPixels = blackPercent * planeLen;
      proc = createStreamingPlaneProcessor(frameBytes);
    },
    onData(n, offset, chunk, pos, take) {
      let curOff = offset;
      let curPos = pos;
      let rem = take;
      while (rem > 0) {
        if (curOff < planeLen) {
          const seg = Math.min(rem, planeLen - curOff);
          if (n === 0) {
            blackCount += proc.countLtAndCopy(chunk, curPos, curOff, seg, blackLevel);
          } else {
            const pair = proc.countLtSadAndCopy(chunk, curPos, curOff, seg, blackLevel);
            blackCount += pair.count;
            ySad += pair.sad;
          }
          curOff += seg;
          curPos += seg;
          rem -= seg;
        } else if (curOff < uvSplit) {
          const seg = Math.min(rem, uvSplit - curOff);
          if (n === 0) proc.copyOnly(chunk, curPos, curOff, seg);
          else uSad += proc.sadAndCopy(chunk, curPos, curOff, seg);
          curOff += seg;
          curPos += seg;
          rem -= seg;
        } else {
          const seg = rem;
          if (n === 0) proc.copyOnly(chunk, curPos, curOff, seg);
          else vSad += proc.sadAndCopy(chunk, curPos, curOff, seg);
          curOff += seg;
          curPos += seg;
          rem -= seg;
        }
      }
    },
    onFrame({ frame: n }) {
      if (blackCount * 100 >= blackMinPixels) black.push(n);
      if (n > 0) {
        const ydif = ySad / planeLen;
        const udif = uSad / planeLen;
        const vdif = vSad / planeLen;
        const diff = Math.max(ydif, udif, vdif);
        if (diff <= duplicateDiff) duplicates.push(n);
        if (diff > freezeDiff) {
          close(n - 1);
          start = n;
        }
        if (cutThreshold !== undefined && ydif > cutThreshold) cuts.push(n);
      }
      blackCount = 0;
      ySad = 0;
      uSad = 0;
      vSad = 0;
      last = n;
    },
  });
  close(last);
  return {
    value: { blackFrames: black.length, freezeSegments: freezes.length, duplicateFrames: duplicates.length },
    details: { black, freezes, duplicates, ...(cutThreshold === undefined ? {} : { cuts }) },
  };
}

export async function scanYdifSeries(filePath, { filter, env = processEnv }) {
  const values = [];
  let planeLen = 0;
  let proc = null;
  let ySad = 0;
  await streamY4mRaw(filePath, {
    vf: `${filter},extractplanes=y`,
    pixFmt: 'gray',
    planes: 1,
    env,
    onHeader({ width, height, frameBytes }) {
      planeLen = width * height;
      proc = createStreamingPlaneProcessor(frameBytes);
    },
    onData(n, offset, chunk, pos, take) {
      if (n === 0) proc.copyOnly(chunk, pos, offset, take);
      else ySad += proc.sadAndCopy(chunk, pos, offset, take);
    },
    onFrame({ frame: n }) {
      values.push(n === 0 ? 0 : ySad / planeLen);
      ySad = 0;
    },
  });
  return values;
}

if (!isMainThread && parentPort) {
  parentPort.on('message', async ({ id, kind, filePath, opts }) => {
    try {
      const result = kind === 'blackFreezeDup'
        ? await scanBlackFreezeDup(filePath, opts)
        : await scanYdifSeries(filePath, opts);
      parentPort.postMessage({ id, ok: true, result });
    } catch (error) {
      parentPort.postMessage({
        id,
        ok: false,
        error: {
          message: error?.message ?? String(error),
          code: error?.code,
          tool: error?.tool,
        },
      });
    }
  });
}

const SELF_PATH = fileURLToPath(import.meta.url);
const MAX_WORKERS = Math.min(4, Math.max(1, (typeof availableParallelism === 'function' ? availableParallelism() : 2) - 1));
const IDLE_REAP_MS = 5000;

const pool = [];
const queue = [];
let nextTaskId = 1;
let workerDisabled = false;

function runInProcess(kind, filePath, opts) {
  return kind === 'blackFreezeDup'
    ? scanBlackFreezeDup(filePath, opts)
    : scanYdifSeries(filePath, opts);
}

function reviveError(serialized) {
  const err = new Error(serialized?.message ?? '媒体扫描工作线程失败');
  if (serialized?.code !== undefined) err.code = serialized.code;
  if (serialized?.tool !== undefined) err.tool = serialized.tool;
  return err;
}

function removeSlot(slot) {
  if (slot.idleTimer) {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  }
  const idx = pool.indexOf(slot);
  if (idx >= 0) pool.splice(idx, 1);
}

function scheduleIdleReap(slot) {
  if (slot.idleTimer) clearTimeout(slot.idleTimer);
  slot.worker.unref();
  slot.idleTimer = setTimeout(() => {
    if (!slot.busy) {
      removeSlot(slot);
      slot.worker.terminate().catch(() => {});
    }
  }, IDLE_REAP_MS);
  slot.idleTimer.unref();
}

function dispatchToSlot(slot, task) {
  if (slot.idleTimer) {
    clearTimeout(slot.idleTimer);
    slot.idleTimer = null;
  }
  slot.busy = true;
  slot.current = task;
  slot.worker.ref();
  slot.worker.postMessage({
    id: task.id,
    kind: task.kind,
    filePath: task.filePath,
    opts: { ...task.opts, env: { ...processEnv } },
  });
}

function drainQueue() {
  while (queue.length > 0) {
    let slot = pool.find((s) => !s.busy);
    if (!slot) {
      if (pool.length >= MAX_WORKERS) return;
      try {
        slot = createSlot();
      } catch {
        workerDisabled = true;
        while (queue.length > 0) {
          const task = queue.shift();
          runInProcess(task.kind, task.filePath, task.opts).then(task.resolve, task.reject);
        }
        return;
      }
    }
    dispatchToSlot(slot, queue.shift());
  }
}

function createSlot() {
  const worker = new Worker(SELF_PATH);
  const slot = { worker, busy: false, current: null, idleTimer: null };
  pool.push(slot);

  const finishCurrent = (fn, arg) => {
    const task = slot.current;
    slot.current = null;
    slot.busy = false;
    if (task) fn(arg);
  };

  worker.on('message', (msg) => {
    const task = slot.current;
    if (!task || msg.id !== task.id) return;
    finishCurrent(msg.ok ? task.resolve : task.reject, msg.ok ? msg.result : reviveError(msg.error));
    if (queue.length > 0) drainQueue();
    else scheduleIdleReap(slot);
  });

  worker.on('error', (err) => {
    const pending = slot.current;
    slot.current = null;
    slot.busy = false;
    removeSlot(slot);
    if (pending) pending.reject(err);
    drainQueue();
  });

  worker.on('exit', (code) => {
    const pending = slot.current;
    slot.current = null;
    slot.busy = false;
    removeSlot(slot);
    if (pending) {
      pending.reject(new Error(`媒体扫描工作线程异常退出 (code=${code})`));
    }
    drainQueue();
  });

  return slot;
}

/** 调度单遍流式 Y4M 平面扫描：主线程自动下沉工作线程池（受限环境回退主线程内执行）。 */
export function runPlaneScan(kind, filePath, opts) {
  if (!isMainThread || workerDisabled) return runInProcess(kind, filePath, opts);
  return new Promise((resolve, reject) => {
    queue.push({ id: nextTaskId++, kind, filePath, opts, resolve, reject });
    drainQueue();
  });
}
