// 北冥仓库 · 显卡秒的唯一口径（定义与说明见 engine/render/README.md「显卡秒的口径」）。
//
// 显卡秒 = 每一帧「出帧调用」的耗时之和：从开始渲这一帧（定位到这一时刻、画、多重采样）到这一帧的像素读回主机内存为止，
// 单调时钟计；多路并行渲染时各路分别计、直接相加（4 路同时各渲 1 秒记 4 显卡秒）。
// 不算：浏览器启动与页面加载、复用的块与缓存命中的帧（这一轮没渲）、像素读回之后的哈希、页面 QA 采样、送编码器与编码、拼接、混音、封装。
// 出片管线（beiming/api 的帧源 render 调用）按同一口径计。
//
// 接口：
//   createGpuMeter()          → { add(ms), frames, ms, report() }；add 记一帧的出帧耗时（毫秒）
//   gpuUsage(meter)           → { gpuSeconds, renderedFrames }：写进运行记录 usage 与信封 cost 的形状（秒保留三位小数）
//   frameClock()              → 单调时钟读数（毫秒），出帧计时都用它

export const frameClock = () => performance.now();

export function createGpuMeter() {
  let ms = 0, frames = 0;
  return {
    add(elapsedMs) {
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return;
      ms += elapsedMs;
      frames += 1;
    },
    get ms() { return ms; },
    get frames() { return frames; },
  };
}

export const gpuUsage = meter => ({ gpuSeconds: +(meter.ms / 1000).toFixed(3), renderedFrames: meter.frames });
