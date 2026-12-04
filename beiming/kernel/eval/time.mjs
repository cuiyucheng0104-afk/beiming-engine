// 时间换算：镜头局部帧号到全片帧号、hold、快门窗口里的子帧相位。
// 纯函数，不依赖渲染库；页面和 node 两边都引用。时间一律是整数帧，子帧相位在 [0, 1)。

const int = (v, min, what) => {
  if (!Number.isInteger(v) || v < min) throw new RangeError(`${what} 必须是不小于 ${min} 的整数，给的是 ${v}`);
  return v;
};

/** 镜头局部帧号换成全片帧号。 */
export const globalFrame = (f, shotIn) => int(f, 0, '镜头局部帧号') + int(shotIn, 0, '镜头起始帧');

/** 把 f 压到不超过它的最近一个 n 的倍数。一拍二是 hold(f, 2)。 */
export const hold = (f, n) => int(f, 0, 'f') - (f % int(n, 1, 'n'));

// 快门窗口的起点相对帧起点是窗口长度的几倍（时间键契约 5.5）
const OPEN = { start: 0, center: -0.5, end: -1 };

/**
 * 一帧的子帧采样相位（相对这一帧的起点，单位帧）。窗口长度 w 是快门角 ÷ 360，照快门位置放（时间键契约 5.5）：start（缺省）在帧起点
 * 打开，[0, w)；center 以帧起点为中心，[−w ÷ 2, w ÷ 2)；end 在帧起点关上，[−w, 0)。负的相位落在上一帧，用的一方写成上一帧和
 * 1 加相位。采样在窗口里居中分层：第 i 个取窗口起点加 (i + 0.5) ÷ 个数 × w（T14 的运算次序），所以拖影中点正好在窗口中点。
 * 快门角是 0 时只有 0 一个相位。
 */
export function shutterSubs(angleDeg, samples, position = 'start') {
  if (!(angleDeg >= 0 && angleDeg <= 360)) throw new RangeError(`快门角必须在 [0, 360] 度，给的是 ${angleDeg}`);
  int(samples, 1, '子帧采样数');
  if (!Object.hasOwn(OPEN, position)) throw new RangeError(`快门位置必须是 start、center、end 之一，给的是 ${position}`);
  if (angleDeg === 0 && samples > 1) {
    throw Object.assign(new RangeError(`快门角是 0，子帧采样数却是 ${samples}`), { code: 'contract.shutter-conflict' });
  }
  const w = angleDeg / 360, open = OPEN[position] * w;
  return Array.from({ length: samples }, (_, i) => open + ((i + 0.5) / samples) * w);
}

/**
 * 出片链渲镜头第 f 帧（局部帧号）时交给帧源的快门覆盖（RenderOpts.shutter，时间键契约 5.5）。镜头的快门位置是 center、end 时，第 0 帧的
 * 窗口伸到镜头之前，帧源照契约拒收；出片链把窗口截到镜头之内再请求：center 的 [−w ÷ 2, w ÷ 2) 截成 [0, w ÷ 2)，即从帧起点打开、
 * 快门角减半，子帧采样数照旧；end 的 [−w, 0) 整个在镜头之前，截完是空的，这一帧不开快门。别的情形返回 null，帧源照镜头的快门。
 */
export function shotShutterAt(angleDeg, position, f) {
  if (f !== 0 || !(angleDeg > 0) || position === 'start') return null;
  return position === 'center' ? { angleDeg: angleDeg / 2, position: 'start' } : { angleDeg: 0, samples: 1, position: 'start' };
}
