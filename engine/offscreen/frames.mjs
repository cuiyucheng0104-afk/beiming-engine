// 北冥引擎 · 离屏出片 · 流水线读回：渲第 n 帧、发起读回，不等它完成就渲下一帧，GPU 不必停下来等 CPU 取像素。
//   renderFrames({ host, work, from, to, inflight = 3, format = 'rgba', onFrame, gpuMeter, lane, signal }) → Promise<void>
//     渲 [from, to) 的每一帧，按顺序调用 onFrame(f, pixels)；format 为 'rgba'（默认）或 'yuv420p'（GPU 侧转 BT.709 tv）。
//   renderFrameList({ host, work, frames, inflight = 3, format = 'rgba', onFrame, gpuMeter, lane, signal }) → Promise<void>
//     按离散帧号数组 frames 流水线渲染读回（给 offscreen stills 抽关键帧用）。
//   作品可选 stateKey(f) → string | null：仅 yuv420p 下，相邻帧返回相同 string（含空字符串 ""）时跳过 renderFrameYuv（同时跳过 work.render 与 clock.tick），
//   直接复用上一帧已发起的 YUV 读回；缺省、null / 非 string 与 RGBA 路径不变。onFrame(f, pixels) 收到的 pixels 为只读视图，调用方不得原地修改。
//   gpuMeter（可选，engine/render/lib/usage.mjs 的计量器）：真的渲一帧时 enqueue(lane)，这一帧像素读回主机内存那一刻 readback(lane)；
//     复用上一帧读回的帧（stateKey 相同）没有新的显卡工作，不计时、不数帧。任何一帧渲染或读回失败、onFrame 出错或 signal 中止时同步 stop（先冻结计量再清理）。
//   signal（可选 AbortSignal）：中止后立刻跳出等待并抛 signal.reason，不再发起新的一帧也不调用 onFrame。
export async function renderFrameList({ host, work, frames, inflight = 3, format = 'rgba', onFrame, gpuMeter = null, lane = 0, signal = null }) {
  if (!(inflight >= 1)) throw new RangeError(`inflight 要 ≥ 1，收到 ${inflight}`);
  if (format !== 'rgba' && format !== 'yuv420p') throw new RangeError(`format 只能是 rgba 或 yuv420p，收到 ${format}`);
  const queue = [];
  let prevKey = null, prevYuv = null, undoAbort = null;
  const waitAbort = signal ? new Promise((_, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    undoAbort = () => signal.removeEventListener('abort', onAbort);
  }) : null;
  waitAbort?.catch(() => {});
  const drain = async () => {
    const { f, p } = queue.shift();
    const px = waitAbort ? await Promise.race([p, waitAbort]) : await p;
    if (signal?.aborted) throw signal.reason;
    await onFrame(f, px);
  };
  try {
    for (const f of frames) {
      if (signal?.aborted) throw signal.reason;
      const key = format === 'yuv420p' && typeof work.stateKey === 'function' ? work.stateKey(f) : null;
      let p;
      if (typeof key === 'string' && key === prevKey && prevYuv) {
        p = prevYuv;
      } else {
        gpuMeter?.enqueue(lane);   // 这一帧开始渲（推进时钟、画、发起读回）……
        p = format === 'yuv420p' ? host.renderFrameYuv(work, f) : host.renderFrame(work, f);
        // ……到像素读回主机内存那一刻止；读回失败即冻结计量
        if (gpuMeter) p.then(() => gpuMeter.readback(lane), () => gpuMeter.stop());
        prevKey = key; prevYuv = p;
      }
      p.catch(() => {});   // 后帧可能比当前 onFrame 更早失败，必须立刻接住，仍由 drain 按顺序抛出
      queue.push({ f, p });
      if (queue.length >= inflight) await drain();
    }
    while (queue.length) await drain();
  } catch (e) {
    gpuMeter?.stop();   // 渲染、读回、编码或中止：先冻结计量（在途的帧算到此刻），再交给调用方清理
    throw e;
  } finally {
    undoAbort?.();
    for (const { p } of queue) p.catch(() => {});
  }
}

export async function renderFrames({ host, work, from, to, inflight = 3, format = 'rgba', onFrame, gpuMeter = null, lane = 0, signal = null }) {
  if (!(inflight >= 1)) throw new RangeError(`inflight 要 ≥ 1，收到 ${inflight}`);
  const list = [];
  for (let f = from; f < to; f++) list.push(f);
  return renderFrameList({ host, work, frames: list, inflight, format, onFrame, gpuMeter, lane, signal });
}
