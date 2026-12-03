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

test('不破坏 F10 与 F28：ext.<名字> 声明 frame 时的合规档与元数据约束照旧生效', () => {
  const badFull = clone(extRangeBase);
  badFull.granularity = 'frame';
  badFull.conformance = 'full';
  assert.deepEqual(Object.keys(loaded.validate(badFull).violations), ['F10']);

  const badMeta = clone(extRangeBase);
  badMeta.granularity = 'frame';
  badMeta.outputs.meta = true;
  assert.deepEqual(Object.keys(loaded.validate(badMeta).violations), ['F28']);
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
