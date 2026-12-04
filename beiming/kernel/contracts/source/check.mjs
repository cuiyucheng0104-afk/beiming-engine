// 帧源接口契约的判定函数：每条不变量一个，照 CONTRACT.md 第 4 节「怎么查」一栏写。
// F4、F10、F15、F28、F29、F30、F31 收单独的能力声明（caps/0.1）和核对记录（source-check/0.1）里的 caps，F21 收单独的层引用，F22 收帧源登记表（source/0.1），其余各条只收核对记录。
// 记录里没出现的段不判；实体清单、场景查询、镜头输入这些不带 format 的内嵌值不归这些条文管，一律返回空数组。

const FULL_IDS = ['blender', 'three', 'core'];
// 3.4 登记表里判「之内」用到的那几格，F22 拿它比 source.json；改登记表时和 3.4 的表、source.json 一起改。
// outputs 只列交得出的；determinism 还是待探针的帧源不写
const ALL_QUERIES = ['bbox3d', 'anchor', 'intersect', 'contact', 'belowGround'];
const ALL_MODES = ['cards-data', 'build-script', 'native-code'];
const BASE_OUTPUTS = { color: 'f32', depth: 'f32', objectId: 'u32', normal: 'f32' };
/** 输出通道契约 3.1 的八个光路通道 */
const LIGHT_PATHS = Object.fromEntries(['diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect', 'transmissionDirect', 'transmissionIndirect', 'emission', 'environment'].map((n) => [n, 'f32']));
const REGISTERED = {
  blender: { hosts: ['cycles'], modes: ALL_MODES, sceneQuery: ALL_QUERIES, outputs: BASE_OUTPUTS, blur: 'native', determinism: 'tolerance' },
  three: { hosts: ['page'], modes: ALL_MODES, sceneQuery: ['bbox3d', 'anchor', 'belowGround'], outputs: BASE_OUTPUTS, blur: 'accumulate', determinism: 'hash-same-machine' },
  core: {
    hosts: ['offscreen', 'headless-page'], modes: ['cards-data', 'build-script'], sceneQuery: ALL_QUERIES,
    outputs: { ...BASE_OUTPUTS, motion: 'f32', denoiseAlbedo: 'f32', denoiseNormal: 'f32', 'lightgroup:*': 'f32', ...LIGHT_PATHS }, blur: 'native',
  },
};
const QUERY_LIMIT = 50;

/** 输出通道契约 3.1 登记表里的像素输出通道和类型：ext.<名字> 的能力声明只能从这里挑（F15 的 ext 一支） */
const PS31_OUTPUTS = { ...BASE_OUTPUTS, motion: 'f32', denoiseAlbedo: 'f32', denoiseNormal: 'f32', 'lightgroup:*': 'f32', ...LIGHT_PATHS };
/** 冻结的分量数组：layerComponentsOf 把登记表里的数组原样交给调用方（驱动拿它当核层引用的标准），交出去的不能被原地改 */
const frozen = (...names) => Object.freeze(names);
/**
 * PS 3.1 登记表里每个像素输出通道的分量，次序照登记表：层引用的 components 必须逐项等于它（3.3「名字和次序照输出通道契约（PS）3.1」）。
 * 编号层只列 id：带覆盖率的装法契约待定，层引用只收 id 一个分量。登记表和每个通道的分量数组都是冻结的
 */
const PS31_COMPONENTS = Object.freeze({
  color: frozen('R', 'G', 'B', 'A'), depth: frozen('Z'), objectId: frozen('id'), normal: frozen('X', 'Y', 'Z'), motion: frozen('X', 'Y'), denoiseAlbedo: frozen('R', 'G', 'B'), denoiseNormal: frozen('X', 'Y', 'Z'),
  'lightgroup:*': frozen('R', 'G', 'B'), ...Object.fromEntries(Object.keys(LIGHT_PATHS).map((n) => [n, frozen('R', 'G', 'B')])),
});
const LIGHTGROUP_NAME_RE = /^lightgroup:[a-z0-9][a-z0-9-]*$/;
const OUTPUT_NAME_RE = /^(?:meta|[a-z][A-Za-z0-9]*|lightgroup:[a-z0-9][a-z0-9-]*)$/;
/** 输出名对应能力声明 outputs 里的键：具体的 lightgroup:<名>（名字合 3.1 的写法）看 lightgroup:*，别的输出名就是它自己 */
export const outputKeyOf = (name) => (typeof name === 'string' && LIGHTGROUP_NAME_RE.test(name) ? 'lightgroup:*' : name);
/** 3.1 的输出名 OutputName 的写法：meta，或 PS 3.1 的通道名（具体的 lightgroup:<名>）。lightgroup:* 只是能力声明 outputs 里的键，不是输出名 */
export const isOutputName = (name) => typeof name === 'string' && OUTPUT_NAME_RE.test(name);
/** 声明过的输出：outputs 里出现并且取值不是 false；meta 要恰好是 true。登记能力声明时按它查 outputs 的键 */
export const isDeclaredOutput = (caps, name) => {
  const outputs = caps?.outputs;
  if (!outputs || typeof outputs !== 'object' || Array.isArray(outputs)) return false;
  if (name === 'meta') return outputs.meta === true;
  const key = outputKeyOf(name);
  return Object.hasOwn(outputs, key) && outputs[key] !== false;
};
/** 一次 render 能不能要这个输出：写法是输出名，并且声明过。规划出帧（宿主和插件两边）和 F1、F3 这些条文判 want 都用它 */
export const isRequestableOutput = (caps, name) => isOutputName(name) && isDeclaredOutput(caps, name);
/** PS 3.1 登记表里这个输出通道的分量（次序照登记表，冻结的数组，改不了）；分灯组按 lightgroup:* 那一行。不在登记表里的名字是 undefined */
export const layerComponentsOf = (name) => {
  const key = outputKeyOf(name);
  return Object.hasOwn(PS31_COMPONENTS, key) ? PS31_COMPONENTS[key] : undefined;
};
const declared = isRequestableOutput;
const allDeclared = (caps, want) => want.every((n) => declared(caps, n));
const EXT_ID_RE = /^ext\.[a-z0-9][a-z0-9-]*$/;
const EXECUTOR_DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const isExt = (caps) => typeof caps?.id === 'string' && caps.id.startsWith('ext.');
const isValidExtId = (caps) => typeof caps?.id === 'string' && EXT_ID_RE.test(caps.id);
const isExtRange = (caps) => isValidExtId(caps) && caps?.granularity === 'range';
/** 合规档是 limited 的 ext.<名字>：3.5 整条免掉的那一档 */
const isExtLimited = (caps) => isExt(caps) && caps.conformance === 'limited';
/** 合规档是 full 的 ext.<名字>：按帧交，和内建帧源一样查 */
const isExtFull = (caps) => isExt(caps) && caps.conformance === 'full';
const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
const at = (r) => `第 ${r.shotFrame} 帧的 render`;
const failedWith = (x, code) => x.status === 'error' && x.code === code;
const outcome = (x) => `${x.status}${x.code ? `（${x.code}）` : ''}`;
/** 镜头条目的 host 和 mode 都在能力声明里 */
const modeDeclared = (caps, o) => caps.hosts.includes(o.host) && caps.modes.includes(o.mode);
/** F14 的条件：没有锁，镜头条目又没写种子、或者镜头用了卡或资产 */
const needsLock = (o) => !o.hasLock && (!o.hasSeed || o.usesCards || o.usesAssets);
/** 镜头输入里带着帧源装不了的东西；unfitInput 不出现按空数组算 */
const unfit = (o) => (o.unfitInput ?? []).length > 0;

const raw = {
  F1: (rec) => (rec.renders ?? []).filter((r) => r.status === 'ok').flatMap((r) => {
    const out = [];
    if (rec.caps.outputs.meta === true && r.meta !== true) out.push(`${at(r)} 成功了却没交回元数据`);
    const expect = r.want.includes('color') ? r.want.filter((n) => n !== 'meta' && declared(rec.caps, n)) : [];
    if (!sameSet(r.layers, expect)) out.push(`${at(r)} 交回的 layers 是 [${r.layers.join(', ')}]，应该是 [${expect.join(', ')}]`);
    return out;
  }),

  F2: (rec) => (rec.renders ?? []).flatMap((r) => [
    ...(r.colorTransfer !== undefined && r.colorTransfer !== 'linear' ? [`${at(r)} 颜色层的 colorTransfer 是 ${r.colorTransfer}`] : []),
    ...(r.colorRef !== undefined && r.colorRef !== r.shotColorRef ? [`${at(r)} 元数据的 colorRef 是 ${r.colorRef}，镜头声明的是 ${r.shotColorRef}`] : []),
  ]),

  F3: (rec) => (rec.renders ?? [])
    .filter((r) => !allDeclared(rec.caps, r.want) && (r.status !== 'error' || r.code !== 'contract.unsupported-output'))
    .map((r) => `${at(r)} 要了没声明过的输出，结果是 ${r.status}${r.code ? `（${r.code}）` : ''}`),

  F5: (rec) => {
    const mb = rec.caps.motionBlur;
    if (mb.mode !== 'native') return [];
    return (rec.renders ?? [])
      .filter((r) => r.shutterAngleDeg > 0 && allDeclared(rec.caps, r.want) && r.want.some((n) => (mb.conflicts ?? []).includes(n)))
      .filter((r) => r.status !== 'error' || r.code !== 'contract.output-conflict')
      .map((r) => `${at(r)} 开着原生运动模糊要了冲突的输出，结果是 ${r.status}${r.code ? `（${r.code}）` : ''}`);
  },

  F6: (rec) => (rec.failures ?? []).flatMap((x, i) => [
    ...(x.exitCode === undefined || x.exitCode === 0 ? [`failures[${i}]（${x.cause}）的退出码是 ${x.exitCode ?? '没退出'}`] : []),
    ...(x.elapsedMs > x.limitMs ? [`failures[${i}] 过了 ${x.elapsedMs} 毫秒才结束，时限是 ${x.limitMs} 毫秒`] : []),
  ]),

  F8: (rec) => (rec.queries ?? [])
    .filter((q) => !rec.caps.sceneQuery.includes(q.kind) && (q.status !== 'error' || q.code !== 'contract.unsupported-query'))
    .map((q) => `问了没声明的 ${q.kind} 查询，结果是 ${q.status}${q.code ? `（${q.code}）` : ''}`),

  F9: (rec) => (rec.queries ?? []).filter((q) => q.status === 'ok').flatMap((q) => {
    const out = [];
    const expect = Math.min(q.total, QUERY_LIMIT);
    if (q.returned !== expect) out.push(`${q.kind} 查询一共 ${q.total} 项，交回了 ${q.returned} 项，应该是 ${expect}`);
    if (q.total > QUERY_LIMIT ? q.truncated !== q.total - QUERY_LIMIT : q.truncated !== undefined) {
      out.push(`${q.kind} 查询一共 ${q.total} 项，truncated 是 ${q.truncated ?? '不出现'}`);
    }
    return out;
  }),

  F11: (rec) => {
    if (!rec.manifest) return [];
    const ents = rec.manifest.entities;
    const dup = (key) => ents.map((e) => e[key]).filter((v, i, a) => a.indexOf(v) !== i);
    return [
      ...dup('id').map((v) => `实体清单里编号 ${v} 重复`),
      ...dup('name').map((v) => `实体清单里名字 ${v} 重复`),
      ...(rec.metaEntities ?? []).flatMap((m) => m.entities
        .filter((e) => !ents.some((x) => x.id === e.id && x.name === e.name && x.class === e.class))
        .map((e) => `第 ${m.shotFrame} 帧元数据里的实体 ${e.name}（${e.id}，${e.class}）和实体清单对不上`)),
    ];
  },

  F12: (rec) => (rec.renders ?? [])
    .filter((r) => r.metaShutterAngleDeg !== undefined && r.metaShutterAngleDeg !== r.shutterAngleDeg)
    .map((r) => `${at(r)} 元数据的快门角是 ${r.metaShutterAngleDeg}，生效的是 ${r.shutterAngleDeg}`),

  F13: (rec) => (rec.renders ?? [])
    .filter((r) => r.shutterAngleDeg === 0 && r.shutterSamples > 1 && allDeclared(rec.caps, r.want))
    .filter((r) => r.status !== 'error' || r.code !== 'contract.shutter-conflict')
    .map((r) => `${at(r)} 快门角 0、子帧采样 ${r.shutterSamples}，结果是 ${r.status}${r.code ? `（${r.code}）` : ''}`),

  // host 或 mode 不在能力声明里的 open 归 F16
  F14: (rec) => (rec.opens ?? [])
    .filter((o) => modeDeclared(rec.caps, o) && needsLock(o))
    .filter((o) => !failedWith(o, 'env.lock-required'))
    .map((o) => `没有锁的 open（${o.hasSeed ? '' : '镜头没写种子'}${o.usesCards ? ' 用了卡' : ''}${o.usesAssets ? ' 用了资产' : ''}），结果是 ${outcome(o)}`),

  F16: (rec) => (rec.opens ?? [])
    .filter((o) => !modeDeclared(rec.caps, o) && !failedWith(o, 'contract.unsupported-mode'))
    .map((o) => `open 的宿主 ${o.host}、作者模式 ${o.mode} 不全在能力声明里，结果是 ${outcome(o)}`),

  F27: (rec) => (rec.renders ?? []).flatMap((r) => (r.layerRefs ?? [])
    .filter((l) => l.fileBytes !== l.shape.reduce((a, b) => a * b, 4))
    .map((l) => `${at(r)} 的 ${l.output} 层文件是 ${l.fileBytes} 字节，shape [${l.shape.join(', ')}] 算出来应该是 ${l.shape.reduce((a, b) => a * b, 4)}`)),

  F17: (rec) => (rec.renders ?? []).flatMap((r) => (r.layerRefs ?? []).flatMap((l) => [
    ...(l.hash !== l.fileHash ? [`${at(r)} 的 ${l.output} 层引用写的哈希不是层文件内容的哈希`] : []),
    ...(r.size && (l.shape[0] !== r.size[1] || l.shape[1] !== r.size[0])
      ? [`${at(r)} 的 ${l.output} 层引用的 shape 是 [${l.shape.join(', ')}]，这次输出是宽 ${r.size[0]}、高 ${r.size[1]}`] : []),
  ])),

  F18: (rec) => (rec.renders ?? [])
    .filter((r) => (r.unsupportedOpts ?? []).length > 0 && allDeclared(rec.caps, r.want) && !failedWith(r, 'contract.unsupported-option'))
    .map((r) => `${at(r)} 要了帧源交不出的 ${r.unsupportedOpts.join('、')}，结果是 ${outcome(r)}`),

  // 没有场景包的镜头：编号是名字按字节序排的名次。实体名只有 ASCII，字符串比较就是字节序
  F20: (rec) => (rec.scenePack !== false || !rec.manifest ? [] : [...rec.manifest.entities]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((e, i) => (e.id === i + 1 ? [] : [`实体 ${e.name} 按名字排第 ${i + 1}，编号却是 ${e.id}`]))),

  F19: (rec) => (rec.renders ?? [])
    .filter((r) => (r.unfitOutputs ?? []).some((n) => r.want.includes(n)) && allDeclared(rec.caps, r.want) && !failedWith(r, 'contract.unsupported-object'))
    .map((r) => `${at(r)} 的场景里有对象放不进要的输出，结果是 ${outcome(r)}`),

  // 值域见 5.13；badArgs 的每一项只有一个参数出值域
  F23: (rec) => (rec.badArgs ?? [])
    .filter((b) => !failedWith(b, 'usage.bad-argument'))
    .map((b) => `${b.call} 的 ${b.arg} 出了值域，结果是 ${outcome(b)}`),

  F24: (rec) => (rec.queries ?? [])
    .filter((q) => rec.caps.sceneQuery.includes(q.kind) && q.status !== 'ok')
    .map((q) => `问了声明过的 ${q.kind} 查询，结果是 ${outcome(q)}`),

  // 声明过的宿主和作者模式必须装得起来；F14 管的（没有锁）和 F26 管的（带着装不了的东西）除外
  F25: (rec) => (rec.opens ?? [])
    .filter((o) => modeDeclared(rec.caps, o) && !needsLock(o) && !unfit(o) && o.status !== 'ok')
    .map((o) => `宿主 ${o.host}、作者模式 ${o.mode} 都声明过，open 的结果却是 ${outcome(o)}`),

  // host 或 mode 不在能力声明里的归 F16，满足 F14 条件的归 F14
  F26: (rec) => (rec.opens ?? [])
    .filter((o) => unfit(o) && modeDeclared(rec.caps, o) && !needsLock(o) && !failedWith(o, 'contract.unsupported-input'))
    .map((o) => `镜头输入里有帧源装不了的 ${o.unfitInput.join('、')}，open 的结果是 ${outcome(o)}`),
};

const onRecord = (fn) => (obj) => (obj?.format === 'source-check/0.1' ? fn(obj) : []);
/** 单独的能力声明，或核对记录里的 caps；别的对象是 null */
const capsOf = (obj) => (obj?.format === 'caps/0.1' ? obj : obj?.format === 'source-check/0.1' ? obj.caps : null);

// 合规档 limited 的 ext.<名字> 按 3.5 整条免掉；声明 range 的归 F30（它强制 limited），不重复报。
// 合规档 full 的 ext.<名字> 和内建帧源一样查：randomAccess 一半两种对象都判，digest 一半只有核对记录有。
// 容差档的几句现在是对帧源的要求，记录里没有判它们要用的量，这里只查 randomAccess（见 5.4）
const F4 = (obj) => {
  const caps = capsOf(obj);
  if (!caps || isExtRange(caps) || isExtLimited(caps)) return [];
  const out = caps.randomAccess === true ? [] : [`能力声明的 randomAccess 是 ${caps.randomAccess}`];
  if (caps.determinism !== 'hash-same-machine') return out;
  const byFrame = new Map();
  for (const o of obj.orderRuns ?? []) byFrame.set(o.shotFrame, (byFrame.get(o.shotFrame) ?? new Set()).add(o.digest));
  for (const [f, digests] of byFrame) if (digests.size > 1) out.push(`哈希档的帧源，第 ${f} 帧各种渲法的 digest 不相同`);
  return out;
};

// 内建帧源的档是定的；ext.<名字> 按帧交时两档都可以，整段范围出帧的必须是 limited（F30）
const F10 = (obj) => {
  const caps = capsOf(obj);
  if (!caps || isExt(caps)) return [];
  const want = FULL_IDS.includes(caps.id) ? 'full' : 'limited';
  return caps.conformance === want ? [] : [`帧源 ${caps.id} 的合规档是 ${caps.conformance}，应该是 ${want}`];
};

// 合规档 limited 的 ext.<名字> 不交每帧元数据；声明 range 的归 F30（它也要求 false）
const F28 = (obj) => {
  const caps = capsOf(obj);
  if (!caps || isExtRange(caps) || !isExtLimited(caps)) return [];
  return caps.outputs?.meta !== false ? [`帧源 ${caps.id} 的合规档是 limited，outputs.meta 是 ${caps.outputs?.meta}，limited 档的 ext.<名字> 必须是 false`] : [];
};

// 不是 ext.<名字> 的，和合规档 full 的 ext.<名字>，必须交每帧元数据；声明 range 的归 F30
const F29 = (obj) => {
  const caps = capsOf(obj);
  if (!caps || isExtRange(caps) || isExtLimited(caps)) return [];
  return caps.outputs?.meta !== true ? [`帧源 ${caps.id} 的 outputs.meta 是 ${caps.outputs?.meta}，合规档 full 的帧源必须是 true`] : [];
};

const F30 = (obj) => {
  const caps = capsOf(obj);
  if (!caps) return [];
  if (typeof caps.granularity !== 'string' || (caps.granularity !== 'frame' && caps.granularity !== 'range')) {
    return [`F30：帧源 ${caps.id ?? '（缺 id）'} 的 granularity 是 ${JSON.stringify(caps.granularity)}，必须是 frame 或 range`];
  }
  if (!isValidExtId(caps)) {
    return caps.granularity === 'frame'
      ? []
      : [`F30：帧源 ${caps.id ?? '（缺 id）'} 的 granularity 是 ${caps.granularity}，不是合法的 ext.<名字> 外部插件，必须是 frame`];
  }
  if (caps.granularity !== 'range') return [];
  const out = [];
  if (caps.conformance !== 'limited') {
    out.push(`F30：帧源 ${caps.id} 声明 granularity 为 range，conformance 是 ${caps.conformance}，必须是 limited`);
  }
  if (caps.randomAccess !== false) {
    out.push(`F30：帧源 ${caps.id} 声明 granularity 为 range，randomAccess 是 ${caps.randomAccess}，必须是 false`);
  }
  if (caps.outputs?.meta !== false) {
    out.push(`F30：帧源 ${caps.id} 声明 granularity 为 range，outputs.meta 是 ${caps.outputs?.meta}，必须是 false`);
  }
  return out;
};

// 合规档 full 的 ext.<名字> 必须带执行器摘要（3.4 executorDigest）：帧缓存拿它区分不同执行器出的帧；声明 range 的归 F30
const F31 = (obj) => {
  const caps = capsOf(obj);
  if (!caps || isExtRange(caps) || !isExtFull(caps)) return [];
  return typeof caps.executorDigest === 'string' && EXECUTOR_DIGEST_RE.test(caps.executorDigest)
    ? []
    : [`帧源 ${caps.id} 的合规档是 full，executorDigest 是 ${caps.executorDigest === undefined ? '没写' : JSON.stringify(caps.executorDigest)}，必须是 sha256: 加 64 位小写十六进制`];
};

// 登记表（registries.source，本目录的 source.json）是上限；逐字段的「之内」见 3.4。
// id 不在登记表里的 ext.<名字> 没有自己那一项，只查输出：除 meta 之外取值不是 false 的每个键必须是 PS 3.1 登记表里的通道名、type 相同。
// 登记表里没有的别的帧源（legacy-page）不查
const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const extOutputProblems = (caps) => Object.entries(caps.outputs).flatMap(([name, v]) => {
  if (name === 'meta' || v === false) return [];
  const type = Object.hasOwn(PS31_OUTPUTS, name) ? PS31_OUTPUTS[name] : false;
  if (type === false) return [`能力声明声明了输出 ${name}，输出通道契约 3.1 的登记表里没有它`];
  return v?.type === type ? [] : [`输出 ${name} 的 type 是 ${v?.type}，登记表是 ${type}`];
});
const F15 = (obj, { registries }) => {
  const caps = capsOf(obj);
  if (!caps) return [];
  const all = registries.source.sources;
  if (!Object.hasOwn(all, caps.id)) return isExt(caps) && isObject(caps.outputs) ? extOutputProblems(caps) : [];
  const reg = all[caps.id];
  const out = [];
  for (const key of ['hosts', 'modes', 'sceneQuery']) {
    for (const v of caps[key]) if (!reg[key].includes(v)) out.push(`能力声明的 ${key} 里有 ${v}，登记表里 ${caps.id} 没有`);
  }
  for (const [name, v] of Object.entries(caps.outputs)) {
    if (name === 'meta' || v === false) continue;
    const type = Object.hasOwn(reg.outputs, name) ? reg.outputs[name] : false;
    if (type === false) out.push(`能力声明声明了输出 ${name}，登记表里 ${caps.id} 交不出它`);
    else if (v?.type !== type) out.push(`输出 ${name} 的 type 是 ${v?.type}，登记表是 ${type}`);
  }
  if (caps.motionBlur.mode !== reg.motionBlur.mode) out.push(`motionBlur.mode 是 ${caps.motionBlur.mode}，登记表是 ${reg.motionBlur.mode}`);
  if (reg.determinism !== undefined && caps.determinism !== reg.determinism) out.push(`determinism 是 ${caps.determinism}，登记表是 ${reg.determinism}`);
  return out;
};

const F21 = (obj, { schema }) => (schema === 'layer-ref.schema.json' && obj.shape[2] !== obj.components.length
  ? [`shape 的第三个数是 ${obj.shape[2]}，components 有 ${obj.components.length} 项`] : []);

const F22 = (obj) => {
  if (obj?.format !== 'source/0.1') return [];
  const out = [];
  const got = obj.sources;
  for (const id of Object.keys(got)) if (!Object.hasOwn(REGISTERED, id)) out.push(`登记表里多了 ${id}`);
  for (const [id, want] of Object.entries(REGISTERED)) {
    const reg = got[id];
    if (!reg) { out.push(`登记表里缺 ${id}`); continue; }
    for (const key of ['hosts', 'modes', 'sceneQuery']) if (!sameSet(reg[key], want[key])) out.push(`${id} 的 ${key} 和 3.4 的表不同`);
    const types = Object.fromEntries(Object.entries(reg.outputs).filter(([, v]) => v !== false));
    if (!sameSet(Object.keys(types), Object.keys(want.outputs)) || Object.keys(types).some((n) => types[n] !== want.outputs[n])) out.push(`${id} 的 outputs 和 3.4 的表不同`);
    if (reg.motionBlur.mode !== want.blur) out.push(`${id} 的 motionBlur.mode 是 ${reg.motionBlur.mode}，3.4 的表是 ${want.blur}`);
    if (reg.determinism !== want.determinism) out.push(`${id} 的 determinism 是 ${reg.determinism ?? '不出现'}，3.4 的表是 ${want.determinism ?? '待探针，不得出现'}`);
  }
  return out;
};

export const checks = {
  ...Object.fromEntries(Object.entries(raw).map(([id, fn]) => [id, onRecord(fn)])),
  F4,
  F10,
  F15,
  F21,
  F22,
  F28,
  F29,
  F30,
  F31,
};
