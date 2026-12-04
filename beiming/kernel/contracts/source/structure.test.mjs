// 帧源接口契约的运行时结构校验（structure.mjs）与离线校验（validate.mjs）口径要一致；顺带核输出通道契约 3.1 的分量表和「能要的输出名」的判法。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadContracts } from '../validate.mjs';
import { isDeclaredOutput, isOutputName, isRequestableOutput, layerComponentsOf } from './check.mjs';
import { structureProblems } from './structure.mjs';

const full = JSON.parse(readFileSync(new URL('./examples/caps-ext-full.json', import.meta.url), 'utf8'));
const core = JSON.parse(readFileSync(new URL('./examples/caps-core.json', import.meta.url), 'utf8'));
const LIGHT_PATHS = ['diffuseDirect', 'diffuseIndirect', 'glossyDirect', 'glossyIndirect', 'transmissionDirect', 'transmissionIndirect', 'emission', 'environment'];
const schema = JSON.parse(readFileSync(new URL('./schema/caps.schema.json', import.meta.url), 'utf8'));

test('structureProblems 判 caps.schema.json：逐个必填键缺掉、多字段、值不对都拒，离线校验（validate.mjs）同一份结构定义的判定和它一致', async () => {
  const { validate } = await loadContracts();
  // 正例
  assert.deepEqual(structureProblems('caps.schema.json', full), []);
  assert.deepEqual(structureProblems('caps.schema.json', core), []);
  // 各种结构坏了的写法：运行时和离线都拒，并且运行时的消息落在能力声明上、是中文
  const broken = [];
  // 结构定义里的必填键缺哪个都拒，消息点名缺的是哪个（executorDigest 这类可选键不算）
  for (const key of schema.required) {
    const { [key]: _dropped, ...rest } = full;
    const problems = structureProblems('caps.schema.json', rest);
    assert.equal(problems.includes(`能力声明 缺必填的 ${key}`), true, `缺 ${key}：${problems.join('；')}`);
    broken.push([`缺 ${key}`, rest]);
  }
  broken.push(
    ['多了字段', { ...full, extra: 1 }],
    ['hosts 空', { ...full, hosts: [] }],
    ['hosts 不是字符串', { ...full, hosts: [7] }],
    ['language 不在值域', { ...full, language: 'rust' }],
    ['conformance 不在值域', { ...full, conformance: 'strict' }],
    ['format 不对', { ...full, format: 'caps/0.2' }],
    ['granularity 不在值域', { ...full, granularity: 'clip' }],
    ['randomAccess 不是布尔', { ...full, randomAccess: 'yes' }],
    ['draft 缺 kind', { ...full, draft: { samples: 1, scale: 1 } }],
    ['draft 的 scale 越界', { ...full, draft: { kind: 'scale', samples: 1, scale: 1.5 } }],
    ['final 的 samples 不是整数', { ...full, final: { samples: 1.5, scale: 1 } }],
    ['motionBlur 的 auxAt 不是 sub0', { ...full, motionBlur: { mode: 'accumulate', auxAt: 'sub1', samples: 2 } }],
    ['accumulate 缺 samples', { ...full, motionBlur: { mode: 'accumulate', auxAt: 'sub0' } }],
    ['outputs 缺 depth', { ...full, outputs: Object.fromEntries(Object.entries(full.outputs).filter(([k]) => k !== 'depth')) }],
    ['outputs.meta 不是布尔', { ...full, outputs: { ...full.outputs, meta: 'yes' } }],
    ['outputs.color 缺 primaries', { ...full, outputs: { ...full.outputs, color: { type: 'f32', transfer: 'linear' } } }],
    ['outputs 里放具体的灯组名', { ...full, outputs: { ...full.outputs, 'lightgroup:key': { type: 'f32' } } }],
    ['声明的通道类型不在值域', { ...full, outputs: { ...full.outputs, depth: { type: 'u8' } } }],
    ['cost 的单位不对', { ...full, cost: { unit: 'second' } }],
    ['executorDigest 不是字符串', { ...full, executorDigest: [full.executorDigest] }],
    ['executorDigest 写法不对', { ...full, executorDigest: `sha256:${'A'.repeat(64)}` }],
    ['modes 有重复', { ...full, modes: ['native-code', 'native-code'] }],
    ['sceneQuery 里有没登记的查询', { ...full, sceneQuery: ['bbox3d', 'raycast'] }],
    ['ext 的键不带命名空间', { ...full, ext: { plain: 1 } }],
  );
  for (const [why, caps] of broken) {
    const online = structureProblems('caps.schema.json', caps);
    const offline = validate(caps).schemaErrors;
    assert.equal(online.length > 0, true, `${why}：运行时结构校验要拒`);
    assert.equal(offline.length > 0, true, `${why}：离线校验也拒（两边同一份结构定义）`);
    for (const problem of online) assert.match(problem, /^能力声明(\.[^.\s]+)* /, `${why}：${problem}`);
  }
  // 结构合法、只是不合条文的写法结构校验放行（归 F 条文管）
  for (const [why, caps] of [['full 档缺 executorDigest', Object.fromEntries(Object.entries(full).filter(([k]) => k !== 'executorDigest'))], ['outputs.meta 是 false', { ...full, outputs: { ...full.outputs, meta: false } }]]) {
    assert.deepEqual(structureProblems('caps.schema.json', caps), [], why);
    assert.deepEqual(validate(caps).schemaErrors, [], why);
  }
  // 消息点名嵌套里缺的是哪个键、在哪
  const { transfer: _transfer, ...halfColor } = full.outputs.color;
  assert.deepEqual(structureProblems('caps.schema.json', { ...full, outputs: { ...full.outputs, color: halfColor } }), ['能力声明.outputs.color 缺必填的 transfer']);
  assert.deepEqual(structureProblems('caps.schema.json', { ...full, hosts: [] }), ['能力声明.hosts 至少要有 1 项']);
});

test('PS 3.1 的分量表：层引用的 components 照它逐项比；输出名的写法和能不能要是两个判法', () => {
  const RGB = ['R', 'G', 'B'];
  const expected = { color: ['R', 'G', 'B', 'A'], depth: ['Z'], objectId: ['id'], normal: ['X', 'Y', 'Z'], motion: ['X', 'Y'], denoiseAlbedo: RGB, denoiseNormal: ['X', 'Y', 'Z'], 'lightgroup:*': RGB, ...Object.fromEntries(LIGHT_PATHS.map((n) => [n, RGB])) };
  for (const [name, components] of Object.entries(expected)) assert.deepEqual(layerComponentsOf(name), components, name);
  assert.deepEqual(layerComponentsOf('lightgroup:key'), RGB, '具体的灯组名按 lightgroup:* 那一行');
  // 交出去的数组改不动：登记表和每个通道的分量数组都是冻结的，调用方原地改、往后加都抛 TypeError（驱动核层引用时拿它当标准，不能被改坏）
  for (const name of [...Object.keys(expected), 'lightgroup:key']) assert.equal(Object.isFrozen(layerComponentsOf(name)), true, name);
  assert.throws(() => { layerComponentsOf('color')[0] = 'X'; }, TypeError);
  assert.throws(() => { layerComponentsOf('lightgroup:key').push('A'); }, TypeError);
  assert.deepEqual(layerComponentsOf('color'), ['R', 'G', 'B', 'A']);
  for (const name of ['meta', 'constructor', 'toString', '__proto__', 'Color', 'lightgroup:', 'lightgroup:*key', 7, undefined, null]) assert.equal(layerComponentsOf(name), undefined, `不在登记表里：${String(name)}`);
  // 输出名的写法：meta，或 PS 3.1 的通道名（具体的 lightgroup:<名>）；lightgroup:* 只是能力声明 outputs 里的键
  for (const name of ['meta', ...Object.keys(expected).filter((n) => n !== 'lightgroup:*'), 'lightgroup:key', 'lightgroup:rim-2', 'lightgroup:7']) assert.equal(isOutputName(name), true, name);
  for (const name of ['lightgroup:*', 'lightgroup:', 'lightgroup:Key', 'lightgroup:a_b', 'lightgroup:-a', 'Color', 'color.f32', '', 7, undefined, null, ['color']]) assert.equal(isOutputName(name), false, String(name));
  // 能力声明里的键查找和能不能要是两个判法：core 声明了 lightgroup:*，查键查得到，但 lightgroup:* 本身不能要
  assert.equal(isDeclaredOutput(core, 'lightgroup:*'), true);
  assert.equal(isRequestableOutput(core, 'lightgroup:*'), false);
  assert.equal(isRequestableOutput(core, 'lightgroup:key'), true);
  assert.equal(isRequestableOutput(core, 'color'), true);
  assert.equal(isRequestableOutput(core, 'meta'), true);
  assert.equal(isDeclaredOutput(full, 'lightgroup:key'), false, 'full 档的例子没声明 lightgroup:*');
  assert.equal(isRequestableOutput(full, 'motion'), false, '声明成 false 的通道不能要');
  for (const name of ['lightgroup:*', 'lightgroup:', 'nope']) assert.equal(isRequestableOutput(core, name), false, name);
});
