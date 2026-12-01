// 受控慢帧离屏测试夹具：支持 query 参数 slow=<毫秒>（每帧同步等待，用于中断/超时/计量核对）与 failAt=<帧号>（指定帧抛错）。
const sleepBuf = new Int32Array(new SharedArrayBuffer(4));

export function build({ TSL, pipeline, query }) {
  const { uniform, vec4 } = TSL;
  const slowMs = Number(query?.get('slow') || 0);
  const failAt = query?.has('failAt') ? Number(query.get('failAt')) : -1;
  const level = uniform(0);
  const post = pipeline(vec4(level, level, level, 1));
  return {
    render(f) {
      if (f === failAt) throw new Error(`controlled failure at frame ${f}`);
      if (slowMs > 0) Atomics.wait(sleepBuf, 0, 0, slowMs);
      level.value = ((f % 16) + 1) / 16;
      post.render();
    },
  };
}
