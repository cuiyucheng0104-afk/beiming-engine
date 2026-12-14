// 卡参数的取值：片子描述里写的参数对上卡文件的参数表，时刻换成镜头局部帧号。
// 纯函数，不碰渲染库、不读文件。条文出处：卡文件格式契约（CF）3.3；片子描述契约（D）5.3。

// 时刻算式的文法照片子描述契约 5.3：cut(N) 或 event(x)，后面可以加减一个整帧偏移
const MOMENT = /^(?:cut\((0|[1-9][0-9]*)\)|event\(([a-z][a-z0-9-]*)\))(?: ([+-]) ([1-9][0-9]*))?$/;
const TEXTUAL = ['string', 'text', 'color', 'asset'];

const bad = (message) => Object.assign(new Error(message), { code: 'usage.bad-argument' });

/**
 * 时刻换成镜头局部帧号（T9）：整数是全片帧号；算式查镜头输入的事件表（已经展开成全片帧号）再加减偏移。都减去镜头的起始帧，不截断。
 * events 是事件表的 events 数组，shotIn 是镜头的起始帧。
 */
export function localFrame(value, events, shotIn) {
  if (Number.isInteger(value)) return value - shotIn;
  const m = typeof value === 'string' ? MOMENT.exec(value) : null;
  if (!m) throw bad(`时刻必须是全片帧号或时刻算式，给的是 ${JSON.stringify(value)}`);
  const hit = events.find((e) => (m[1] === undefined ? e.kind === 'named' && e.id === m[2] : e.kind === 'cut' && e.frame === Number(m[1])));
  if (!hit) throw bad(`时刻算式 ${value} 引用的事件或切点不在镜头输入的事件表里`);
  return hit.frame + (m[3] === '-' ? -1 : 1) * Number(m[4] ?? 0) - shotIn;
}

/**
 * 一个卡实例的参数：片子描述里写了的用写的，没写的用卡文件的默认值；类型是 time 的换成镜头局部帧号。
 * 写了卡文件里没有的参数、类型不对、数出了 range 都报错，不改成别的值照常装。
 * shortcut: time 类型的默认值当镜头局部帧号用（卡文件格式契约第 6 节这一项没定）；定成全片帧号时在这里减起始帧
 */
export function resolveParams(card, given = {}, { events = [], shotIn = 0 } = {}) {
  const unknown = Object.keys(given).filter((k) => !Object.hasOwn(card.params, k));
  if (unknown.length) throw bad(`卡 ${card.id} 没有参数 ${unknown.join('、')}`);
  const out = {};
  for (const [name, p] of Object.entries(card.params)) {
    const written = Object.hasOwn(given, name), v = written ? given[name] : p.default;
    if (p.type === 'time') { out[name] = written ? localFrame(v, events, shotIn) : v; continue; }
    const typed = p.type === 'number' ? Number.isFinite(v) : p.type === 'integer' ? Number.isInteger(v) : p.type === 'boolean' ? typeof v === 'boolean' : !TEXTUAL.includes(p.type) || typeof v === 'string';
    if (!typed) throw bad(`卡 ${card.id} 的参数 ${name} 类型是 ${p.type}，给的是 ${JSON.stringify(v)}`);
    if (p.range && !(p.range[0] <= v && v <= p.range[1])) throw bad(`卡 ${card.id} 的参数 ${name} 必须在 [${p.range[0]}, ${p.range[1]}]（${p.unit}），给的是 ${v}`);
    out[name] = structuredClone(v);
  }
  return out;
}
