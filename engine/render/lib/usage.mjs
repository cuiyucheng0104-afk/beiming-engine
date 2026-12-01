// 北冥仓库 · 显卡秒的唯一口径（定义与说明见 engine/render/README.md「显卡秒的口径」）。
//
// 显卡秒 = 每一路每一帧「出帧」的耗时之和：从页面质检的本帧初始化做完、开始渲这一帧起，到这一帧的像素读回主机内存那一刻止，
// 单调时钟计；中途的页面质检采样扣掉。多路并行渲染时各路分别计、直接相加（4 路同时各渲 1 秒记 4 显卡秒）。
// 被中断或失败时，每一路正在渲的那一帧也算到停止那一刻；renderedFrames 只数读回完成的帧。
// 不算：浏览器启动与页面加载、复用的块与缓存命中的帧、读回之后的检查与哈希、送编码器与编码、拼接、混音、封装。
// 出片管线（beiming/api 的帧源 render 调用）按同一口径计。
//
// 接口：
//   createGpuMeter()            → 计量器：
//     begin(路)                   这一路开始渲一帧
//     pause(路) / resume(路)      这一路暂停 / 继续计时（中途的页面质检采样、补丁守卫读记录）；可以嵌套，最外层 resume 才继续
//     end(路)                     这一路这一帧的像素读回完成：计入耗时，renderedFrames 加一
//     stop()                      停止：每一路正在渲的帧算到此刻，之后的事件一律不记（渲染器收到停止、任一路单帧超时或渲染失败时同步调）
//     usage({ final })            → { gpuSeconds, renderedFrames, final }：运行记录 usage 与信封 cost 的形状（秒保留三位小数）；
//                                   没停时正在渲的帧算到此刻。final 只在渲染器收尾写定稿记录时为 true
//   frameClock()                → 单调时钟读数（毫秒）

export const frameClock = () => performance.now();

export function createGpuMeter() {
  let ms = 0, frames = 0, stopped = false;
  const open = new Map();   // 路 → { acc, since, depth }：已累计的毫秒、正在计时的起点（暂停时为 null）、暂停的层数（质检采样里套着补丁检查）
  const elapsed = (o, at) => o.acc + (o.since === null ? 0 : at - o.since);
  return {
    begin(lane) { if (!stopped) open.set(lane, { acc: 0, since: frameClock(), depth: 0 }); },
    pause(lane) {
      const o = open.get(lane);
      if (stopped || !o) return;
      if (o.depth++ === 0) { o.acc += frameClock() - o.since; o.since = null; }
    },
    resume(lane) {
      const o = open.get(lane);
      if (stopped || !o || o.depth === 0) return;
      if (--o.depth === 0) o.since = frameClock();
    },
    end(lane) {
      const o = open.get(lane);
      if (stopped || !o) return;
      ms += elapsed(o, frameClock());
      frames += 1;
      open.delete(lane);
    },
    stop() {
      if (stopped) return;
      const at = frameClock();
      for (const o of open.values()) ms += elapsed(o, at);
      open.clear();
      stopped = true;
    },
    usage({ final = false } = {}) {
      const at = frameClock();
      let total = ms;
      for (const o of open.values()) total += elapsed(o, at);
      return { gpuSeconds: +(total / 1000).toFixed(3), renderedFrames: frames, final };
    },
  };
}
