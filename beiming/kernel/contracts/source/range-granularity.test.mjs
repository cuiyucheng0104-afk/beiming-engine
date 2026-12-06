// 帧源接口契约 granularity: "range" 非破坏扩展与 F30 不变量专项单测。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadContracts } from '../validate.mjs';
import { checks } from './check.mjs';

const loaded = await loadContracts();
const extRangeBase = JSON.parse(readFileSync(new URL('./examples/caps-ext-range.json', import.meta.url), 'utf8'));
const blenderBase = JSON.parse(readFileSync(new URL('./examples/caps-blender.json', import.meta.url), 'utf8'));
const coreBase = JSON.parse(readFileSync(new URL('./examples/caps-core.json', import.meta.url), 'utf8'));
const clone = (x) => structuredClone(x);

const makeThreeCaps = () => ({
  format: 'caps/0.1',
  id: 'three',
  version: '0.187.0',
  language: 'js',
  hosts: ['page'],
  conformance: 'full',
  outputs: {
    color: { type: 'f32', transfer: 'linear', primaries: 'rec709' },
    meta: true,
    depth: { type: 'f32' },
    objectId: { type: 'u32' },
    normal: { type: 'f32' },
    motion: false,
  },
  sceneQuery: ['bbox3d', 'anchor', 'belowGround'],
  motionBlur: { mode: 'accumulate', auxAt: 'sub0', samples: 8 },
  determinism: 'hash-same-machine',
  draft: { kind: 'scale', samples: 1, scale: 0.5 },
  final: { samples: 1, scale: 1 },
  granularity: 'frame',
  randomAccess: true,
  modes: ['cards-data', 'build-script', 'native-code'],
  cost: { unit: 'gpu-second' },
});

const makeLegacyCaps = () => ({
  ...clone(extRangeBase),
  id: 'legacy-page',
  hosts: ['page'],
  conformance: 'limited',
  outputs: { ...clone(extRangeBase.outputs), meta: true },
  granularity: 'frame',
  randomAccess: true,
});

const wrapRecord = (caps) => ({
  format: 'source-check/0.1',
  shot: 's01',
  caps,
});

test('正例：外部受限插件 ext.sample 声明 granularity: range 及其核对记录全部通过', () => {
  const res = loaded.validate(clone(extRangeBase));
  assert.deepEqual(res, { contract: 'source', schemaErrors: [], violations: {} });

  const recRes = loaded.validate(wrapRecord(clone(extRangeBase)));
  assert.deepEqual(recRes, { contract: 'source', schemaErrors: [], violations: {} });

  // 外部插件仍可继续声明 granularity: frame（无论 randomAccess 为 false 还是 true）
  for (const randomAccess of [false, true]) {
    const extFrame = clone(extRangeBase);
    extFrame.granularity = 'frame';
    extFrame.randomAccess = randomAccess;
    assert.deepEqual(loaded.validate(extFrame), { contract: 'source', schemaErrors: [], violations: {} });
  }
});

test('非外部插件（blender/three/core/legacy-page）保持 frame 通过，声明 range 被 F30 精确拦截', () => {
  const fixtures = [
    ['blender', clone(blenderBase)],
    ['three', makeThreeCaps()],
    ['core', clone(coreBase)],
    ['legacy-page', makeLegacyCaps()],
  ];

  for (const [label, caps] of fixtures) {
    assert.deepEqual(loaded.validate(caps), { contract: 'source', schemaErrors: [], violations: {} }, `${label} frame 应通过`);

    const bad = clone(caps);
    bad.granularity = 'range';
    const res = loaded.validate(bad);
    assert.deepEqual(res.schemaErrors, [], `${label} range 应过 schema 并由 F30 拦截`);
    assert.deepEqual(Object.keys(res.violations), ['F30'], `${label} range 应仅触发 F30`);
    assert.match(res.violations.F30[0], /F30/, `${label} 报错应含不变量编号`);

    const recRes = loaded.validate(wrapRecord(bad));
    assert.deepEqual(recRes.schemaErrors, []);
    assert.deepEqual(Object.keys(recRes.violations), ['F30'], `${label} 核对记录内也应触发 F30`);
  }
});

test('ext.<名字> 声明 range 时必须同时满足 limited + randomAccess:false + outputs.meta:false', () => {
  const cases = [
    ['conformance: full', (c) => { c.conformance = 'full'; }, /conformance.*limited/],
    ['randomAccess: true', (c) => { c.randomAccess = true; }, /randomAccess.*false/],
    ['outputs.meta: true', (c) => { c.outputs.meta = true; }, /outputs\.meta.*false/],
  ];

  for (const [label, mutate, pattern] of cases) {
    const bad = clone(extRangeBase);
    mutate(bad);
    const res = loaded.validate(bad);
    assert.deepEqual(res.schemaErrors, [], `${label} 结构合法`);
    assert.deepEqual(Object.keys(res.violations), ['F30'], `${label} 应仅由 F30 拦截`);
    assert.match(res.violations.F30[0], /F30/);
    assert.match(res.violations.F30[0], pattern);

    const recRes = loaded.validate(wrapRecord(bad));
    assert.deepEqual(Object.keys(recRes.violations), ['F30'], `${label} 核对记录内也应仅由 F30 拦截`);
  }

  // 同时违反三项时，F30 应逐条报出全部原因
  const allBad = clone(extRangeBase);
  allBad.conformance = 'full';
  allBad.randomAccess = true;
  allBad.outputs.meta = true;
  const multiRes = loaded.validate(allBad);
  assert.deepEqual(multiRes.schemaErrors, []);
  assert.deepEqual(Object.keys(multiRes.violations), ['F30']);
  assert.equal(multiRes.violations.F30.length, 3);
});

test('ext.<名字> 按帧交时两档都可以：F10 不再管 ext，full 档的义务改由 F4、F29、F31 判', () => {
  // 从 range 正例改成按帧 + full：randomAccess false、outputs.meta false、没带 executorDigest，三样各由一条判，F10 不报
  const badFull = clone(extRangeBase);
  badFull.granularity = 'frame';
  badFull.conformance = 'full';
  assert.deepEqual(Object.keys(loaded.validate(badFull).violations), ['F4', 'F29', 'F31']);
  assert.deepEqual(loaded.validate(badFull).schemaErrors, [], 'schema 放行：executorDigest 是可选字段');

  const badMeta = clone(extRangeBase);
  badMeta.granularity = 'frame';
  badMeta.outputs.meta = true;
  assert.deepEqual(Object.keys(loaded.validate(badMeta).violations), ['F28'], 'limited 档照旧：交了元数据只由 F28 判');
});

const extFullBase = JSON.parse(readFileSync(new URL('./examples/caps-ext-full.json', import.meta.url), 'utf8'));
const extFullCheck = JSON.parse(readFileSync(new URL('./examples/check-ext-full.json', import.meta.url), 'utf8'));
const CLEAN = { contract: 'source', schemaErrors: [], violations: {} };

test('正例：合规档 full 的外部帧源插件 ext.full-demo 的能力声明与核对记录全部通过', () => {
  assert.deepEqual(loaded.validate(clone(extFullBase)), CLEAN);
  assert.deepEqual(loaded.validate(clone(extFullCheck)), CLEAN);
  assert.deepEqual(loaded.validate(wrapRecord(clone(extFullBase))), CLEAN, '核对记录里包着的 caps 照样过');
  assert.match(extFullBase.executorDigest, /^sha256:[a-f0-9]{64}$/);
});

test('full 档的 ext.<名字>：randomAccess、outputs.meta、executorDigest 三样各由 F4、F29、F31 单独判，不互相串', () => {
  const only = (mutate, id) => {
    const caps = clone(extFullBase);
    mutate(caps);
    const res = loaded.validate(caps);
    assert.deepEqual(Object.keys(res.violations), [id], `${id} 单独触发`);
    assert.equal(res.violations[id].length, 1);
    return res;
  };
  only((c) => { c.randomAccess = false; }, 'F4');
  only((c) => { c.outputs.meta = false; }, 'F29');
  only((c) => { delete c.executorDigest; }, 'F31');
  // 摘要不合法：结构定义先拒（结构不过时不再跑判定函数）；单独调判定函数时 F31 也拒
  for (const bad of ['sha256:abc', 'sha256:B645F8AB2F1C36640B64BFB402A7ED869842940289AAFD9D2564B0B4C73A3587', 'md5:3f7a1c9e5b2d4086a1e7c3d9b0f5246817d2a9c4e6b8f03a1d5c7e9b2f46081', 42, null]) {
    const caps = clone(extFullBase);
    caps.executorDigest = bad;
    const res = loaded.validate(caps);
    assert.ok(res.schemaErrors.length > 0, `schema 应拒绝 executorDigest=${JSON.stringify(bad)}`);
    assert.equal(checks.F31(caps).length, 1, `checks.F31 应拒绝 executorDigest=${JSON.stringify(bad)}`);
  }
  // 哈希档的 full ext 乱序结果不同：F4 的 digest 一半照样判
  const rec = clone(extFullCheck);
  rec.orderRuns.push({ shotFrame: 3, mode: 'single', digest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' });
  const res = loaded.validate(rec);
  assert.deepEqual(Object.keys(res.violations), ['F4']);
  assert.equal(res.violations.F4.length, 1);
  assert.match(res.violations.F4[0], /digest/);
});

test('内建帧源带 executorDigest 不触发 F31；limited 档的 ext 带了也不触发', () => {
  for (const [label, base] of [['core', clone(coreBase)], ['blender', clone(blenderBase)]]) {
    const caps = { ...base, executorDigest: extFullBase.executorDigest };
    assert.deepEqual(loaded.validate(caps), CLEAN, `${label} 可以带摘要`);
  }
  const limitedWithDigest = { ...clone(extRangeBase), executorDigest: extFullBase.executorDigest };
  assert.deepEqual(loaded.validate(limitedWithDigest), CLEAN, 'limited 档的 ext 带了摘要也合法');
});

test('0.2.0-draft 的 limited 档零回归：既有 ext 正例照旧通过、既有反例只触发原来那一条', () => {
  for (const file of ['examples/caps-ext-range.json', 'examples/check-ext.json', 'counterexamples/F28-ext-declares-meta.json',
    'counterexamples/F30-ext-range-declares-full.json', 'counterexamples/F29-three-declares-no-meta.json', 'counterexamples/F4-caps-not-random-access.json',
    'counterexamples/F15-ext-output-not-registered.json']) {
    const obj = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
    const res = loaded.validate(obj);
    const expected = file.startsWith('examples/') ? [] : [file.split('/').pop().split('-')[0]];
    assert.deepEqual(res.schemaErrors, [], file);
    assert.deepEqual(Object.keys(res.violations), expected, file);
  }
});

test('防御边界：F31 对非能力声明对象、range 档、limited 档一律返回空数组且不抛异常', () => {
  for (const nonCaps of [null, undefined, {}, { format: 'source/0.1', sources: {} }]) {
    assert.deepEqual(checks.F31(nonCaps), []);
  }
  assert.deepEqual(checks.F31(clone(extRangeBase)), [], 'range 档归 F30');
  const limitedFrame = { ...clone(extRangeBase), granularity: 'frame' };
  assert.deepEqual(checks.F31(limitedFrame), [], 'limited 档不判');
  assert.deepEqual(checks.F28({ ...clone(extRangeBase), granularity: 'frame', conformance: 'full', outputs: { ...clone(extRangeBase.outputs), meta: false } }), [],
    'full 档的 outputs.meta 不归 F28');
});

test('防御边界：非字符串或畸形 granularity、空 ext. 名称与缺失 outputs 均被拒绝且不抛异常', () => {
  // 1. 非字符串 / 畸形 granularity：schema 层与 F30 直接调用层双拦截
  for (const badGran of [null, undefined, 0, 123, true, false, '', 'shot', 'RANGE', ' frame', ['range'], { value: 'range' }]) {
    const caps = clone(extRangeBase);
    if (badGran === undefined) delete caps.granularity;
    else caps.granularity = badGran;

    const schemaRes = loaded.validate(caps);
    assert.ok(schemaRes.schemaErrors.length > 0, `schema 应拒绝 granularity=${JSON.stringify(badGran)}`);

    const direct = checks.F30(caps);
    assert.ok(direct.length > 0, `checks.F30 应直接拒绝 granularity=${JSON.stringify(badGran)}`);
    assert.match(direct[0], /F30/);
  }

  // 2. 空 ext. 名称或畸形 id 搭配 range：schema 层与 F30 直接调用层双拦截
  for (const badId of ['ext.', 'ext.-bad', 'ext.Bad', 'ext.a_b', 'ext.a.b', 'ext', '', null, undefined, 42]) {
    const caps = clone(extRangeBase);
    if (badId === undefined) delete caps.id;
    else caps.id = badId;

    const schemaRes = loaded.validate(caps);
    assert.ok(schemaRes.schemaErrors.length > 0, `schema 应拒绝 id=${JSON.stringify(badId)}`);

    const direct = checks.F30(caps);
    assert.ok(direct.length > 0, `checks.F30 应直接拒绝非法 id=${JSON.stringify(badId)} 声明 range`);
    assert.match(direct[0], /F30/);
  }

  // 3. outputs 缺失或为非对象时直接调用 checks.F30 不抛 TypeError 并精确拦截
  for (const badOutputs of [undefined, null, {}]) {
    const caps = clone(extRangeBase);
    if (badOutputs === undefined) delete caps.outputs;
    else caps.outputs = badOutputs;

    const direct = checks.F30(caps);
    assert.ok(direct.length > 0, `checks.F30 应拦截畸形 outputs=${JSON.stringify(badOutputs)}`);
    assert.match(direct[0], /outputs\.meta/);
  }

  // 4. 非能力声明对象调用 checks.F30 返回空数组
  for (const nonCaps of [null, undefined, {}, { format: 'source/0.1', sources: {} }]) {
    assert.deepEqual(checks.F30(nonCaps), []);
  }
});

test('ext.<名字> 的能力声明只能声明输出通道契约 3.1 登记表里的输出通道：没登记的通道和类型不符的由 F15 离线拒收', () => {
  const source = JSON.parse(readFileSync(new URL('./source.json', import.meta.url), 'utf8'));
  const direct = (caps) => checks.F15(caps, { registries: { source } });
  // 登记表里的通道（含具体的灯组名以外的全部键）都声明得：八条光路、运动、降噪的反照率与法线、灯组通配
  const lightPaths = ['diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect', 'transmissionDirect', 'transmissionIndirect', 'emission', 'environment'];
  const more = clone(extFullBase);
  more.outputs = { ...more.outputs, motion: { type: 'f32' }, denoiseAlbedo: { type: 'f32' }, denoiseNormal: { type: 'f32' }, 'lightgroup:*': { type: 'f32' },
    ...Object.fromEntries(lightPaths.map((n) => [n, { type: 'f32' }])) };
  assert.deepEqual(loaded.validate(more), CLEAN, '登记表里的输出通道都能声明');
  assert.deepEqual(direct(more), []);
  // 取值 false 的键是声明「交不出」，不在登记表里也不查
  const off = clone(extFullBase);
  off.outputs.unregisteredChannel = false;
  assert.deepEqual(loaded.validate(off), CLEAN);
  // 声明了一个登记表里没有的通道：结构定义放行（outputs 的键不枚举），由 F15 拦下；核对记录里包着的同样拦
  const unregistered = clone(extFullBase);
  unregistered.outputs.unregisteredChannel = { type: 'f32' };
  for (const obj of [unregistered, wrapRecord(unregistered)]) {
    const res = loaded.validate(obj);
    assert.deepEqual(res.schemaErrors, [], '结构合法');
    assert.deepEqual(Object.keys(res.violations), ['F15'], '只由 F15 判');
    assert.match(res.violations.F15[0], /unregisteredChannel.*登记表里没有它/);
  }
  assert.equal(direct(unregistered).length, 1, '单独调判定函数也拒');
  // 登记表里的通道类型不符：照旧拒
  const wrongType = clone(extFullBase);
  wrongType.outputs.depth = { type: 'u32' };
  const res = loaded.validate(wrongType);
  assert.deepEqual(res.schemaErrors, [], 'u32 是合法的数值类型，结构放行');
  assert.deepEqual(Object.keys(res.violations), ['F15']);
  assert.match(res.violations.F15[0], /输出 depth 的 type 是 u32，登记表是 f32/);
  assert.equal(direct(wrongType).length, 1);
  // limited 档的 ext 也一样：声明了没登记的通道照样拒（它和握手、登记时用的是同一个判法）
  const limited = { ...clone(extRangeBase), granularity: 'frame', outputs: { color: { type: 'f32', transfer: 'linear', primaries: 'rec709' }, meta: false, depth: false, objectId: false, normal: false, motion: false, unregisteredChannel: { type: 'f32' } } };
  const limitedRes = loaded.validate(limited);
  assert.deepEqual(limitedRes.schemaErrors, []);
  assert.deepEqual(Object.keys(limitedRes.violations), ['F15']);
  assert.equal(direct(limited).length, 1);
});
