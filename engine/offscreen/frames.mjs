// 北冥引擎 · 离屏出片 · 流水线读回：渲第 n 帧、发起读回，不等它完成就渲下一帧，GPU 不必停下来等 CPU 取像素。
//   renderFrames({ host, work, from, to, inflight = 3, format = 'rgba', onFrame, gpuMeter, lane, signal, noCache, stats }) → Promise<void>
//     渲 [from, to) 的每一帧，按顺序调用 onFrame(f, pixels)；format 为 'rgba'（默认）或 'yuv420p'（GPU 侧转 BT.709 tv）。
//   renderFrameList({ host, work, frames, inflight = 3, format = 'rgba', onFrame, gpuMeter, lane, signal, noCache, stats }) → Promise<void>
//     按离散帧号数组 frames 流水线渲染读回（给 offscreen stills 抽关键帧用）。
//   作品可选 stateKey(f) → string | null：仅 yuv420p 且 !noCache 下，相邻帧返回相同 string（含空字符串 ""）时跳过 renderFrameYuv（同时跳过 work.render 与 clock.tick），
//   直接复用上一帧已发起的 YUV 读回；缺省、noCache、null / 非 string 与 RGBA 路径不变。onFrame(f, pixels) 收到的 pixels 为只读视图，调用方不得原地修改。
//   stats（可选 { rendered, reused }）：记录实际提交渲染的帧数与 stateKey 命中复用的帧数。
//   gpuMeter（可选，engine/render/lib/usage.mjs 的计量器）：真的渲一帧时 enqueue(lane)，这一帧像素读回主机内存那一刻 readback(lane)；
//     复用上一帧读回的帧（stateKey 相同）没有新的显卡工作，不计时、不数帧。任何一帧渲染或读回失败、onFrame 出错或 signal 中止时同步 stop（先冻结计量、禁止提交新帧并立即唤醒当前等待）。
//   signal（可选 AbortSignal）：中止后立刻跳出等待并抛 signal.reason，不再发起新的一帧也不调用 onFrame；每帧只用有界临时唤醒器，不向同一个未结算 Promise 累积回调。
export async function renderFrameList({ host, work, frames, inflight = 3, format = 'rgba', onFrame, gpuMeter = null, lane = 0, signal = null, noCache = false, stats = null }) {
  if (!(inflight >= 1)) throw new RangeError(`inflight 要 ≥ 1，收到 ${inflight}`);
  if (format !== 'rgba' && format !== 'yuv420p') throw new RangeError(`format 只能是 rgba 或 yuv420p，收到 ${format}`);
  const queue = [];
  let prevKey = null, prevYuv = null;
  let failed = false, firstErr = null;
  let wakeWaiter = null;

  const failNow = err => {
    if (failed) return;
    failed = true;
    firstErr = err;
    gpuMeter?.stop();
    if (wakeWaiter) { const w = wakeWaiter; wakeWaiter = null; w(err); }
  };
  const onAbort = () => failNow(signal.reason);
  if (signal) {
    if (signal.aborted) { failNow(signal.reason); throw firstErr; }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  // 有界等待单步（读回或 onFrame 编码写入）：每步只挂临时唤醒器，结束后清零，
  // 不随长任务帧数线性累积闭包，且后帧读回失败或中止时能立即打断挂起的编码回压退出
  const awaitStep = p => new Promise((resolve, reject) => {
    if (failed) { reject(firstErr); return; }
    let settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      if (wakeWaiter === onFail) wakeWaiter = null;
      fn(v);
    };
    const onFail = err => done(reject, err);
    wakeWaiter = onFail;
    Promise.resolve(p).then(
      val => { if (failed) done(reject, firstErr); else done(resolve, val); },
      err => { failNow(err); done(reject, firstErr); },
    );
  });

  const drain = async () => {
    if (failed) throw firstErr;
    const { f, p } = queue.shift();
    const px = await awaitStep(p);
    if (failed) throw firstErr;
    await awaitStep(onFrame(f, px));
  };
  try {
    for (const f of frames) {
      if (failed) throw firstErr;
      const key = !noCache && format === 'yuv420p' && typeof work.stateKey === 'function' ? work.stateKey(f) : null;
      let p;
      if (typeof key === 'string' && key === prevKey && prevYuv) {
        p = prevYuv;
        if (stats) stats.reused = (stats.reused ?? 0) + 1;
      } else {
        gpuMeter?.enqueue(lane);   // 这一帧开始渲（推进时钟、画、发起读回）……
        try {
          p = format === 'yuv420p' ? host.renderFrameYuv(work, f) : host.renderFrame(work, f);
        } catch (syncErr) {
          failNow(syncErr);
          throw firstErr;
        }
        if (stats) stats.rendered = (stats.rendered ?? 0) + 1;
        // ……到像素读回主机内存那一刻止；任一读回异步失败立即冻结计量、禁止提交新帧并唤醒当前等待
        p.then(
          () => { if (!failed) gpuMeter?.readback(lane); },
          err => { failNow(err); },
        );
        prevKey = key; prevYuv = p;
      }
      p.catch(() => {});   // 后帧可能比当前 onFrame 更早失败，必须立刻接住，仍由 failNow 保留首个错误
      queue.push({ f, p });
      if (queue.length >= inflight) await drain();
    }
    while (queue.length) await drain();
  } catch (e) {
    failNow(e);   // 渲染、读回、编码或中止：先冻结计量（在途的帧算到此刻），再交给调用方清理
    throw firstErr;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    wakeWaiter = null;
    for (const { p } of queue) p.catch(() => {});
  }
}

export async function renderFrames({ host, work, from, to, inflight = 3, format = 'rgba', onFrame, gpuMeter = null, lane = 0, signal = null, noCache = false, stats = null }) {
  if (!(inflight >= 1)) throw new RangeError(`inflight 要 ≥ 1，收到 ${inflight}`);
  const list = [];
  for (let f = from; f < to; f++) list.push(f);
  return renderFrameList({ host, work, frames: list, inflight, format, onFrame, gpuMeter, lane, signal, noCache, stats });
}
