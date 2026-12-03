// 执行器注册表、内建帧源驱动、进程外外部帧源插件驱动的单元测试。进程外部分只起 process.execPath（参考实现 ipc-demo-plugin.mjs 和几个临时脚本），
// 不依赖 FFmpeg、浏览器、Blender；临时路径比较用 realpathSync.native，脚本里的 URL 用 pathToFileURL 生成。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, after, before } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluateSourceConformance } from '../kernel/conformance/suite.mjs';
import { loadContracts } from '../kernel/contracts/validate.mjs';
import { checkL1, runPureFunctionGate, verifySampledBboxes } from '../verify/index.mjs';
import { caps as coreCaps, computeCoreExecutorDigest } from './core/caps.mjs';
import { CAPS, EXECUTOR_DIGEST, NAME, SCENE, VERSION } from './ipc-demo-plugin.mjs';
import * as sources from './index.mjs';
import { createBuiltinRegistry, createExecutorRegistry, createIpcSourceDriver, executorDigestOf, isValidExecutorDigest, isValidSourceName, planExtRender, WINDOWS_INHERITED_ENV } from './registry.mjs';

// 超时在时限附近就报、宽限期满才升级到强杀，都是对墙钟耗时的上界断言：和别的测试并发时互相挤占处理器，判法就不准，所以这个文件单独跑
export const BEIMING_TEST_SERIAL = '进程外驱动的超时与强杀按墙钟计时，和别的测试同时跑会互相挤占处理器';

const PLUGIN = realpathSync.native(fileURLToPath(new URL('./ipc-demo-plugin.mjs', import.meta.url)));
const minimalFilm = JSON.parse(readFileSync(new URL('../kernel/contracts/film/examples/minimal.json', import.meta.url), 'utf8'));
const DIGEST_RE = /^sha256:[a-f0-9]{64}$/;
const SIZE = [640, 360];
const codeOf = (fn) => { try { fn(); return null; } catch (e) { return e.code ?? e; } };
const rejectCode = (promise) => promise.then(() => null, (e) => e.code ?? String(e));

let root;
before(() => { root = mkdtempSync(join(tmpdir(), 'beiming-ipc-')); });
after(() => { rmSync(root, { recursive: true, force: true }); });
const real = (p) => realpathSync.native(p);

/** 写一个临时的进程外脚本（ESM），返回它的真实路径。脚本里能用 send、CAPS、PIDFILE */
function helper(name, body) {
  const file = join(root, `${name}.mjs`);
  writeFileSync(file, `import { createInterface } from 'node:readline';
import { CAPS } from ${JSON.stringify(pathToFileURL(PLUGIN).href)};
const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
const PIDFILE = ${JSON.stringify(join(root, `${name}.pid`))};
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
${body}
`);
  return real(file);
}

// 回环境变量名表、工作目录的探针：open 的回包里带
const ENV_PROBE = helper('env-probe', `
for await (const line of lines) {
  const { id, op, ...params } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
  else if (op === 'open') send({ id, ok: true, result: { sessionId: 1, manifest: { frames: 1, env: Object.keys(process.env).sort(), cwd: process.cwd(), args: params.input.shot.id } } });
  else if (op === 'close') send({ id, ok: true, result: null });
}`);
// 收到 open 就写一行超长回包（没有换行）并且不等了
const FLOOD = helper('flood', `
import { writeFileSync } from 'node:fs';
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
  else if (op === 'open') { writeFileSync(PIDFILE, String(process.pid)); process.stdout.write('x'.repeat(65536) + '\\n'); }
}`);
// 收到 open 起一个孙进程、把两个 pid 写下来，然后不回包
const STALL = helper('stall', `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, ['--input-type=module', '-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
  else if (op === 'open') writeFileSync(PIDFILE, JSON.stringify([process.pid, grandchild.pid]));
}`);
// 坏协议的各种写法，按命令行第一个参数选
const BAD = helper('bad', `
const MODE = process.argv[2];
const { executorDigest: _digest, ...noDigest } = CAPS;
const variants = {
  'no-digest': noDigest,
  'no-meta': { ...CAPS, outputs: { ...CAPS.outputs, meta: false } },
  'no-random': { ...CAPS, randomAccess: false },
  'wrong-id': { ...CAPS, id: 'ext.other' },
  'other-final': { ...CAPS, final: { samples: 2, scale: 1 } },
  'range': { ...CAPS, granularity: 'range' },
};
if (MODE === 'exit-before-caps') process.exit(3);
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') {
    if (MODE === 'garbage') process.stdout.write('this is not json\\n');
    else if (MODE === 'no-ok') send({ id });
    else if (MODE === 'bad-id') send({ id: 99, ok: true, result: CAPS });
    else if (variants[MODE]) send({ id, ok: true, result: variants[MODE] });
    else send({ id, ok: true, result: CAPS });
  } else if (op === 'open') {
    if (MODE === 'exit-on-open') process.exit(7);
    if (MODE === 'bad-code') send({ id, ok: false, error: { code: 'not.a-registered-code', message: 'x' } });
    if (MODE === 'bad-error-shape') send({ id, ok: false, error: { code: 42 } });
    if (MODE === 'no-result') send({ id, ok: true });
    if (MODE === 'no-manifest') send({ id, ok: true, result: { sessionId: 1 } });
    if (MODE === 'garbage-on-open') process.stdout.write('{oops\\n');
    if (MODE === 'bad-render' || MODE === 'no-layers') send({ id, ok: true, result: { sessionId: 1, manifest: { frames: 2 } } });
  } else if (op === 'render' && MODE === 'bad-render') send({ id, ok: true, result: { meta: {} } });
  else if (op === 'render' && MODE === 'no-layers') send({ id, ok: true, result: { meta: { a: 1 } } });
}
`);
// 不理 EOF、不理 SIGTERM，只有 SIGKILL 能结束：给 stop 的升级路径用
const STUBBORN = helper('stubborn', `
process.on('SIGTERM', () => {});
setInterval(() => {}, 1000);
lines.on('line', (line) => {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
});
`);
// 收到 open 起一个孙进程、把两个 pid 写下来，然后自己立刻退出（stdin 还没关）：父进程走了，后代还在
const ORPHAN = helper('orphan', `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const grandchild = spawn(process.execPath, ['--input-type=module', '-e', 'setInterval(() => {}, 1000);'], { stdio: 'ignore' });
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
  else if (op === 'open') { writeFileSync(PIDFILE, JSON.stringify([process.pid, grandchild.pid])); process.exit(0); }
}
`);
// 收到 open 写一行带换行的超长回包：内容是合法 JSON，只是比上限长（换行符和内容在同一次 write 里）
const PADDED = helper('padded', `
import { writeFileSync } from 'node:fs';
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') send({ id, ok: true, result: CAPS });
  else if (op === 'open') {
    writeFileSync(PIDFILE, String(process.pid));
    process.stdout.write(JSON.stringify({ id, ok: true, result: { sessionId: 1, manifest: { frames: 1, pad: 'p'.repeat(10000) } } }) + '\\n');
  }
}
`);
// 每收到一次 caps 就把自己的 pid 追加一行：起了几个进程、握手了几次，数这个文件
const COUNT = helper('count', `
import { appendFileSync } from 'node:fs';
for await (const line of lines) {
  const { id, op } = JSON.parse(line);
  if (op === 'caps') { appendFileSync(PIDFILE, String(process.pid) + '\\n'); send({ id, ok: true, result: CAPS }); }
  else if (op === 'open') send({ id, ok: true, result: { sessionId: 1, manifest: { frames: 1 } } });
  else if (op === 'close') send({ id, ok: true, result: null });
}
`);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const coded = (code) => (e) => e?.code === code && !(e instanceof TypeError) && !(e instanceof RangeError) && !(e instanceof SyntaxError);
const readPids = (name) => { const text = readFileSync(join(root, `${name}.pid`), 'utf8').trim(); return (text.startsWith('[') ? JSON.parse(text) : [Number(text)]).flat(); };
/** 等这些 pid 都不在了；返回还活着的 */
async function waitDead(pids, ms = 8000) {
  const deadline = performance.now() + ms;
  while (pids.some(alive) && performance.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  return pids.filter(alive);
}
const demoDriver = (overrides = {}) => createIpcSourceDriver({ name: NAME, command: process.execPath, args: [PLUGIN, '--serve'], caps: CAPS, ...overrides });
const f32 = (buf) => new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
const u32 = (buf) => new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return (s[s.length >> 1] + s[(s.length - 1) >> 1]) / 2; };
const max = (xs) => Math.max(...xs);

/** 世界点经元数据里的相机矩阵（world 是 camera-to-world、proj 是投影，都按列主序）落到画面上的像素外沿坐标 */
function screenOf(camera, [w, h], [x, y, z]) {
  const m = camera.world, p = camera.proj;
  const dx = x - m[12], dy = y - m[13], dz = z - m[14];
  const c = [m[0] * dx + m[1] * dy + m[2] * dz, m[4] * dx + m[5] * dy + m[6] * dz, m[8] * dx + m[9] * dy + m[10] * dz];
  const clip = [
    p[0] * c[0] + p[4] * c[1] + p[8] * c[2] + p[12],
    p[1] * c[0] + p[5] * c[1] + p[9] * c[2] + p[13],
    p[3] * c[0] + p[7] * c[1] + p[11] * c[2] + p[15],
  ];
  return [((clip[0] / clip[2]) * 0.5 + 0.5) * w, (0.5 - (clip[1] / clip[2]) * 0.5) * h];
}

test('帧源名与执行器摘要的值域', () => {
  for (const name of ['three', 'blender', 'core', 'legacy-page', 'ext.a', 'ext.full-demo', 'ext.0-9']) assert.ok(isValidSourceName(name), name);
  for (const name of ['Ext.a', 'ext.', 'ext.-a', 'ext.A', 'ext.a.b', 'three.js', '', null, undefined, 3, 'extth']) assert.ok(!isValidSourceName(name), String(name));
  assert.ok(isValidExecutorDigest(EXECUTOR_DIGEST));
  for (const v of ['sha256:ABC', 'sha256:abc', `sha256:${'g'.repeat(64)}`, 'md5:abc', '', null, 7, {}]) assert.ok(!isValidExecutorDigest(v), String(v));
});

test('执行器注册表：增删查、重复拦截、list、resolveForShot、未登记抛 contract.unknown-source', () => {
  assert.equal(codeOf(() => createExecutorRegistry('x')), 'usage.bad-argument');
  const driver = (name, extra = {}) => ({ name, pool: 'graphics', lanes: ['batch-spot'], caps: () => ({ id: name }), planRender: () => ({}), start: async () => ({}), ...extra });
  const registry = createExecutorRegistry([driver('ext.b'), driver('ext.a', { pool: 'infer', lanes: ['interactive-warm', 'batch-spot'], executorDigest: EXECUTOR_DIGEST })]);
  assert.ok(Object.isFrozen(registry));
  assert.deepEqual(registry.list().map((d) => d.name), ['ext.a', 'ext.b'], 'list 按帧源名排序');
  assert.deepEqual(registry.list({ pool: 'infer' }).map((d) => d.name), ['ext.a']);
  assert.deepEqual(registry.list({ lane: 'interactive-warm' }).map((d) => d.name), ['ext.a']);
  assert.equal(registry.has('ext.a'), true);
  assert.equal(registry.has('ext.c'), false);
  assert.equal(registry.get('ext.a').executorDigest, EXECUTOR_DIGEST);
  assert.equal(codeOf(() => registry.get('ext.c')), 'contract.unknown-source');
  assert.equal(codeOf(() => registry.get('three')), 'contract.unknown-source', '没登记内建帧源名也一样');
  const copy = registry.list()[0];
  assert.ok(Object.isFrozen(copy), 'list 给的是不可变的浅拷贝');
  assert.notEqual(copy, registry.get('ext.a'));
  assert.equal(registry.register(driver('ext.d')), registry, 'register 返回自身，可以链式写');
  assert.equal(registry.unregister('ext.d'), true);
  assert.equal(codeOf(() => registry.register(driver('ext.a'))), 'contract.bad-value', '重复登记');
  assert.equal(codeOf(() => registry.register(driver('Bad-Name'))), 'contract.bad-value');
  assert.equal(codeOf(() => registry.register(driver('ext.x', { executorDigest: 'sha256:short' }))), 'contract.bad-value');
  assert.equal(codeOf(() => registry.register(null)), 'usage.bad-argument');
  assert.equal(codeOf(() => registry.register(driver('ext.x', { pool: 'cpu' }))), 'usage.bad-argument');
  for (const lanes of [[], ['batch-spot', 'batch-spot'], ['nope'], 'batch-spot']) assert.equal(codeOf(() => registry.register(driver('ext.x', { lanes }))), 'usage.bad-argument');
  const { start: _s, ...noStart } = driver('ext.x');
  assert.equal(codeOf(() => registry.register(noStart)), 'usage.bad-argument');
  assert.equal(registry.unregister('ext.b'), true);
  assert.equal(registry.unregister('ext.b'), false);
  assert.equal(registry.has('ext.b'), false);
  const resolved = registry.resolveForShot({ source: 'ext.a' });
  assert.deepEqual({ name: resolved.name, pool: resolved.pool, lanes: resolved.lanes }, { name: 'ext.a', pool: 'infer', lanes: ['interactive-warm', 'batch-spot'] });
  assert.equal(registry.resolveForShot({ source: 'ext.a' }).driver, registry.get('ext.a'));
  assert.equal(codeOf(() => registry.resolveForShot({ source: 'ext.a' }, { lane: 'nope' })), 'usage.bad-argument');
  assert.equal(codeOf(() => registry.resolveForShot({ source: 'ext.b' })), 'contract.unknown-source');
  assert.equal(codeOf(() => registry.resolveForShot({ source: null })), 'usage.bad-argument');
  assert.equal(codeOf(() => registry.resolveForShot({ source: 3 })), 'usage.bad-argument');
  registry.register(driver('ext.c'));
  assert.equal(codeOf(() => registry.resolveForShot({ source: 'ext.c' }, { lane: 'interactive-warm' })), 'contract.unsupported-mode');
});

test('内建帧源的驱动：三个都在、带合法的执行器摘要，出口模块把注册表的接口都给了', () => {
  const registry = createBuiltinRegistry();
  assert.deepEqual(registry.list().map((d) => d.name), ['blender', 'core', 'three']);
  for (const name of ['three', 'blender', 'core']) {
    const driver = registry.get(name);
    assert.equal(driver.caps().id, name);
    assert.equal(driver.pool, 'graphics');
    assert.deepEqual(driver.lanes, ['interactive-warm', 'batch-spot']);
    assert.equal(typeof driver.planRender, 'function');
    assert.equal(typeof driver.start, 'function');
    assert.ok(isValidExecutorDigest(executorDigestOf(driver)), `${name} 的执行器摘要`);
    assert.deepEqual(registry.resolveForShot({ source: name }, { lane: 'interactive-warm' }).driver, driver);
  }
  assert.deepEqual(createBuiltinRegistry().list().map(executorDigestOf), registry.list().map(executorDigestOf), '同样的帧源名和版本算出同样的摘要');
  const { three, blender, core } = Object.fromEntries(registry.list().map((d) => [d.name, d]));
  assert.equal(executorDigestOf(three), `sha256:${createHash('sha256').update(JSON.stringify({ id: 'three', version: three.caps().version })).digest('hex')}`);
  assert.ok(!('executorDigest' in three.caps()) && !('executorDigest' in blender.caps()), 'three、blender 的能力声明保持原样，摘要在驱动的元数据里');
  assert.equal(core.caps().executorDigest, computeCoreExecutorDigest(core.sourceKey()));
  assert.equal(core.caps().executorDigest, coreCaps(core.sourceKey()).executorDigest);
  for (const key of ['findRenderer', 'packDir', 'sourceKey']) assert.ok(core[key], `core 驱动带 ${key}`);
  for (const key of ['createBuiltinRegistry', 'createExecutorRegistry', 'createIpcSourceDriver', 'isValidSourceName', 'isValidExecutorDigest', 'computeCoreExecutorDigest', 'executorDigestOf', 'planExtRender']) {
    assert.equal(typeof sources[key], 'function', `index.mjs 导出 ${key}`);
  }
});

test('核心帧源的执行器摘要：按规范化 JSON 算，键的次序不影响，合法摘要原样交回', () => {
  const d = computeCoreExecutorDigest('core-v1');
  assert.ok(DIGEST_RE.test(d));
  assert.equal(computeCoreExecutorDigest(d), d);
  assert.equal(computeCoreExecutorDigest({ version: 'v', binarySha256: 'b' }), computeCoreExecutorDigest({ binarySha256: 'b', version: 'v' }));
  assert.notEqual(computeCoreExecutorDigest({ version: 'v', binarySha256: 'b' }), computeCoreExecutorDigest({ version: 'v', binarySha256: 'c' }));
  assert.equal(computeCoreExecutorDigest({ version: 'v', shadersDigest: null }), computeCoreExecutorDigest('v'), 'null 的键不算');
  assert.equal(codeOf(() => computeCoreExecutorDigest({ version: 'v', nope: 1 })), 'usage.bad-argument');
  assert.equal(codeOf(() => computeCoreExecutorDigest({ version: 7 })), 'usage.bad-argument');
  assert.equal(codeOf(() => computeCoreExecutorDigest(null)), 'usage.bad-argument');
  assert.equal(codeOf(() => computeCoreExecutorDigest([])), 'usage.bad-argument');
  assert.equal(coreCaps('core-v1').executorDigest, d, 'caps(version) 单参调用也带摘要');
  assert.equal(coreCaps('core-v1', { executorDigest: EXECUTOR_DIGEST }).executorDigest, EXECUTOR_DIGEST);
  assert.equal(coreCaps('core-v1', { binarySha256: 'b' }).executorDigest, computeCoreExecutorDigest({ version: 'core-v1', binarySha256: 'b' }));
  assert.equal(codeOf(() => coreCaps('v', { nope: 1 })), 'usage.bad-argument');
});

test('进程外出帧计划 planExtRender：要的输出必须声明过，快门、档位、缩放、采样出值域报已登记的码', () => {
  const shot = { in: 0, out: 4, shutter: { angleDeg: 180, samples: 2 } };
  assert.deepEqual(planExtRender(CAPS, shot, [100, 50], 'final', {}, ['color', 'meta', 'objectId']), { angleDeg: 180, shutterSamples: 2, samples: 1, size: [100, 50], layers: ['color', 'objectId'] });
  assert.deepEqual(planExtRender(CAPS, {}, [100, 50], 'draft', { scale: 0.25 }, ['meta']), { angleDeg: 0, shutterSamples: 1, samples: 1, size: [25, 13], layers: [] }, '只要元数据就不出像素');
  assert.deepEqual(planExtRender(CAPS, { tiers: { final: { scale: 0.5, samples: 1 } } }, [100, 50], 'final', {}, ['color']).size, [50, 25], '镜头条目的档位预设在能力声明之前');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', {}, ['color', 'motion'])), 'contract.unsupported-output');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', {}, ['color', 'color'])), 'usage.bad-argument');
  assert.equal(codeOf(() => planExtRender(CAPS, { shutter: { angleDeg: 0, samples: 4 } }, [10, 10], 'final', {}, ['color'])), 'contract.shutter-conflict');
  assert.equal(codeOf(() => planExtRender(CAPS, shot, [10, 10], 'final', { shutter: { angleDeg: 0, samples: 2 } }, ['color'])), 'contract.shutter-conflict', '快门角取这次的，子帧采样数也是这次的');
  assert.deepEqual(planExtRender(CAPS, shot, [10, 10], 'final', { shutter: { samples: 4 } }, ['color']), { angleDeg: 180, shutterSamples: 4, samples: 1, size: [10, 10], layers: ['color'] }, '快门角取镜头的，子帧采样数取这次的');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', { scale: 2 }, ['color'])), 'usage.bad-argument');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', { samples: 0 }, ['color'])), 'usage.bad-argument');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', { nope: 1 }, ['color'])), 'usage.bad-argument');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'poster', {}, ['color'])), 'usage.bad-argument');
  assert.equal(codeOf(() => planExtRender(CAPS, {}, [10, 10], 'final', { shutter: 5 }, ['color'])), 'usage.bad-argument');
});

test('进程外驱动的选项校验：不起进程就报 usage.bad-argument', () => {
  const base = { name: NAME, command: process.execPath, args: [PLUGIN, '--serve'] };
  for (const bad of [
    null, 'x', {}, { ...base, name: 'three' }, { ...base, name: 'ext.Bad' }, { ...base, name: 'ext.' }, { ...base, command: '' }, { ...base, command: 7 },
    { ...base, args: 'x' }, { ...base, args: [7] }, { ...base, envAllowlist: 'PATH' }, { ...base, envAllowlist: ['BAD-NAME'] }, { ...base, cwd: '' }, { ...base, cwd: 5 },
    { ...base, maxWallMs: 0 }, { ...base, maxWallMs: 1.5 }, { ...base, maxLineBytes: -1 }, { ...base, stopTimeoutMs: Infinity }, { ...base, pool: 'cpu' },
    { ...base, lanes: [] }, { ...base, lanes: ['nope'] }, { ...base, planRender: 'x' }, { ...base, caps: { id: 'ext.other' } }, { ...base, caps: 'x' }, { ...base, shell: true },
  ]) {
    assert.equal(codeOf(() => createIpcSourceDriver(bad)), 'usage.bad-argument', JSON.stringify(bad));
  }
  const driver = createIpcSourceDriver({ ...base, caps: CAPS });
  assert.ok(Object.isFrozen(driver));
  assert.equal(driver.name, NAME);
  assert.equal(driver.pool, 'graphics');
  assert.deepEqual(driver.lanes, ['batch-spot']);
  assert.equal(driver.executorDigest, EXECUTOR_DIGEST);
  assert.deepEqual(driver.caps(), CAPS);
  assert.equal(driver.caps().outputs.meta, true);
  driver.caps().outputs.meta = false;
  assert.equal(driver.caps().outputs.meta, true, 'caps() 每次给拷贝');
  assert.equal(createIpcSourceDriver({ ...base, caps: { ...CAPS, executorDigest: 'nope' } }).executorDigest, undefined, '登记的摘要不成形时不进驱动的元数据');
  assert.equal(codeOf(() => createIpcSourceDriver(base).caps()), 'usage.bad-argument', '没登记能力声明：起进程之前拿不到 caps');
  assert.equal(typeof createIpcSourceDriver({ ...base, caps: { id: NAME, outputs: {} } }).caps().outputs, 'object');
});

test('ext.full-demo 参考插件经进程外驱动：握手 → open → manifest → render → query → close，产出过元数据契约、L1、L2 与七项一致性套件', { timeout: 120000 }, async (t) => {
  const workspace = mkdtempSync(join(root, 'ws-'));
  const driver = demoDriver();
  assert.deepEqual(driver.planRender(CAPS, { in: 0, out: 6 }, SIZE, 'final', {}, ['color', 'meta', 'objectId', 'depth', 'normal']).size, SIZE);
  const source = await driver.start();
  t.after(() => source.stop());
  assert.equal(await driver.start(), source, '起着期间重复 start 给同一个');
  assert.deepEqual(source.caps(), CAPS, '握手拿到的是插件报的能力声明');
  assert.equal(source.caps().executorDigest, EXECUTOR_DIGEST);
  assert.equal(EXECUTOR_DIGEST, `sha256:${createHash('sha256').update(`${NAME} executor ${VERSION}`).digest('hex')}`);

  const input = { film: 'f_ipc_demo', output: { size: SIZE, fps: '24/1' }, shot: { id: 's01', source: NAME, host: 'process', mode: 'native-code', in: 0, out: 6, seed: 7, colorRef: 'scene', params: { piece: 'demo_piece' } }, assets: { demo_piece: 'asset:demo@1' }, events: { events: [{ id: 'e1', frame: 1 }, { id: 'e2', frame: 9 }] } };
  const env = { tier: 'final', workspace };
  const want = ['color', 'meta', 'objectId', 'depth', 'normal'];
  const session = await source.open(input, env);
  const manifest = session.manifest();
  assert.equal(manifest.frames, 6);
  assert.deepEqual(manifest.entities.map((e) => `${e.id}:${e.name}`), [SCENE.cube, ...SCENE.steps].map((e) => `${e.id}:${e.name}`));
  manifest.entities.length = 0;
  assert.equal(session.manifest().entities.length, 5, 'manifest() 每次给拷贝');

  const read = (layers) => Object.fromEntries(Object.entries(layers).map(([key, layer]) => [key, readFileSync(join(workspace, layer.file))]));
  const { validate } = await loadContracts();
  const frames = [0, 1, 2, 3, 4, 5];
  const rendered = new Map();
  for (const f of [3, 0, 5, 1, 4, 2]) {
    const { meta, layers } = await session.render(f, {}, want);
    assert.deepEqual(Object.keys(layers).sort(), ['color', 'depth', 'normal', 'objectId'], 'meta 不是层文件');
    for (const layer of Object.values(layers)) {
      assert.ok(layer.hash.startsWith('sha256:') && layer.file.startsWith(`f${String(f).padStart(4, '0')}/`), layer.file);
      const bytes = readFileSync(join(workspace, layer.file));
      assert.equal(layer.hash, `sha256:${createHash('sha256').update(bytes).digest('hex')}`, '层引用的 hash 是文件字节的 sha256');
      assert.equal(bytes.byteLength, layer.shape.reduce((a, b) => a * b, 1) * 4, layer.file);
    }
    assert.deepEqual([meta.frame, meta.shotFrame, meta.shot, meta.film, meta.seed, meta.fps, meta.size, meta.colorRef], [f, f, 's01', 'f_ipc_demo', 7, '24/1', SIZE, 'scene']);
    assert.deepEqual(meta.events, f === 1 ? [{ id: 'e1', frame: 1 }] : [], '只有落在这一帧的事件进来（第 9 帧出了镜头）');
    assert.equal(meta.source.id, NAME);
    assert.equal(meta.source.tier, 'final');
    assert.equal(meta.hash.color, layers.color.hash);
    const report = validate(meta);
    assert.deepEqual(report.schemaErrors, []);
    assert.deepEqual(Object.entries(report.violations).filter(([, v]) => v.length), [], `第 ${f} 帧的元数据不变量`);
    rendered.set(f, { meta, files: read(layers) });
  }

  // L2 包围盒核对门：编号层反算的包围盒对元数据 bbox2d 的交并比
  const bboxReport = verifySampledBboxes([...rendered.values()].map(({ meta, files }) => ({ frame: meta.frame, meta, objectId: { width: SIZE[0], height: SIZE[1], data: u32(files.objectId) } })));
  assert.equal(bboxReport.ok, true, JSON.stringify(bboxReport.problems ?? bboxReport));
  const minIou = Math.min(...bboxReport.frames.flatMap((f) => f.entities.map((e) => e.iou)));
  assert.ok(minIou >= 0.95, `最小的交并比 ${minIou}`);

  // 七项读数都从产出里量：期望值来自场景定义（反射率、距离、朝向、世界坐标），不来自插件自己的算法
  const cubeOf = (f) => ({ x: SCENE.cube.x0 + 0.4 * (f % 7), y: SCENE.cube.y, z: SCENE.cube.z });
  const relative = [], zero = [], depthErrs = [], angles = [];
  let anchorErr = 0;
  for (const [f, { meta, files }] of rendered) {
    const color = f32(files.color), ids = u32(files.objectId), depth = f32(files.depth), normal = f32(files.normal);
    for (const step of SCENE.steps) {
      const entity = meta.entities.find((e) => e.id === step.id);
      const cx = Math.floor((entity.bbox2d[0] + entity.bbox2d[2]) / 2), cy = Math.floor((entity.bbox2d[1] + entity.bbox2d[3]) / 2);
      const i = cy * SIZE[0] + cx;
      assert.equal(ids[i], step.id, `${step.name} 中心像素的编号`);
      for (let c = 0; c < 3; c++) {
        const got = color[i * 4 + c];
        if (step.reflectance === 0) zero.push(Math.abs(got)); else relative.push(Math.abs((got - step.reflectance) / step.reflectance));
      }
    }
    for (let i = 0; i < ids.length; i++) {
      if (ids[i] === 0) {
        assert.equal(depth[i], 1e10, '没打到的像素深度写 1e10');
        assert.deepEqual([normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]], [0, 0, 0], '没打到的像素法线写 (0, 0, 0)');
        assert.deepEqual([color[i * 4], color[i * 4 + 1], color[i * 4 + 2], color[i * 4 + 3]], [0, 0, 0, 0], '背景预乘后是 0');
        continue;
      }
      const known = ids[i] === SCENE.cube.id ? cubeOf(f) : SCENE.steps[ids[i] - 2];
      depthErrs.push(Math.abs(depth[i] - (SCENE.camera.cameraZ - known.z)) / (SCENE.camera.cameraZ - known.z));
      angles.push(Math.acos(Math.max(-1, Math.min(1, normal[i * 3 + 2]))) * 180 / Math.PI);
    }
    for (const entity of meta.entities) {
      const known = entity.id === SCENE.cube.id ? cubeOf(f) : SCENE.steps[entity.id - 2];
      const [sx, sy] = screenOf(meta.camera, SIZE, [known.x, known.y, known.z]);
      anchorErr = Math.max(anchorErr, Math.hypot(sx - (entity.bbox2d[0] + entity.bbox2d[2]) / 2, sy - (entity.bbox2d[1] + entity.bbox2d[3]) / 2));
    }
  }
  const readings = { colorLinearityMaxRelErr: max(relative), colorZeroMaxAbsErr: max(zero), depthMedianRelErr: median(depthErrs), objectIdMetaMinIou: minIou, normalMedianDeg: median(angles), cameraAnchorMaxPx: anchorErr };
  assert.ok(readings.colorLinearityMaxRelErr < 1e-6 && readings.colorZeroMaxAbsErr === 0, JSON.stringify(readings));
  assert.equal(readings.depthMedianRelErr, 0);
  assert.equal(readings.normalMedianDeg, 0);
  assert.ok(readings.cameraAnchorMaxPx < 1e-9, `相机约定 ${readings.cameraAnchorMaxPx}`);

  // L2 纯函数门：时间键契约 5.4 的 sequential、shuffled、single 三种次序逐字节相同
  const gate = await runPureFunctionGate({ open: async () => {
    const s = await source.open(input, env);
    return { render: async (f) => f32(read((await s.render(f, {}, want)).layers).color), close: () => s.close() };
  } }, frames, { compare: 'hash', seed: 3 });
  assert.equal(gate.ok, true, JSON.stringify(gate.mismatches));
  assert.equal(gate.bitExact, true);

  // 乱序、重复两遍：同一会话里按升序、打乱、再升序各渲一遍，按帧号配对比像素摘要
  const run = async (order) => { const out = []; for (const f of order) out.push({ frame: f, digest: createHash('sha256').update(read((await session.render(f, {}, want)).layers).color).digest('hex') }); return out; };
  const sequential = await run(frames), shuffledOrder = [4, 1, 5, 0, 2, 3], shuffled = await run(shuffledOrder), repeat = await run(frames);
  const report = evaluateSourceConformance({ source: NAME, machine: 'test-host', conformance: 'full', determinism: 'hash-same-machine', readings, observations: { sequential, shuffled, repeat } });
  assert.equal(report.ok, true, JSON.stringify(report.rows));
  assert.deepEqual(report.rows.map((r) => [r.id, r.status]), [
    ['color-linearity', 'pass'], ['depth', 'pass'], ['object-id-meta', 'pass'], ['normal-space', 'pass'], ['camera-convention', 'pass'], ['shuffled-order', 'pass'], ['repeat-twice', 'pass'],
  ], 'full 档一项不免');
  assert.deepEqual(report.rows.at(-1).measured, { repeatMaxDiff: 0 });
  // 读数坏了照样红，没有「ext 免测」这一说
  assert.deepEqual(evaluateSourceConformance({ source: NAME, conformance: 'full', determinism: 'hash-same-machine', readings: { ...readings, depthMedianRelErr: 0.5 }, observations: { sequential, shuffled, repeat } }).rows.filter((r) => r.status === 'fail').map((r) => r.id), ['depth']);

  // query：能力声明里 sceneQuery 是空的，问了就报 contract.unsupported-query，不给结果
  await assert.rejects(session.query(1, { kind: 'bbox3d', of: ['demo.cube'] }), (e) => e.code === 'contract.unsupported-query' && !(e instanceof TypeError));
  // 帧号值域在驱动这一侧就判，不发请求；要没声明的输出、要不了的采样数由插件报已登记的码
  await assert.rejects(session.render(6, {}, want), (e) => e.code === 'usage.bad-argument');
  await assert.rejects(session.render(-1, {}, want), (e) => e.code === 'usage.bad-argument');
  await assert.rejects(session.render(1.5, {}, want), (e) => e.code === 'usage.bad-argument');
  await assert.rejects(session.render(0, {}, ['color', 'motion']), (e) => e.code === 'contract.unsupported-output');
  await assert.rejects(session.render(0, { samples: 4 }, want), (e) => e.code === 'contract.unsupported-option');
  await assert.rejects(session.render(0, { shutter: { angleDeg: 0, samples: 4 } }, want), (e) => e.code === 'contract.shutter-conflict');
  await assert.rejects(session.render(0, { nope: 1 }, want), (e) => e.code === 'usage.bad-argument');
  // 草稿档按能力声明的 0.5 缩放出帧
  const draft = await source.open(input, { tier: 'draft', workspace });
  const draftFrame = await draft.render(0, {}, want);
  assert.deepEqual(draftFrame.meta.size, [320, 180]);
  assert.equal(draftFrame.meta.source.tier, 'draft');
  assert.deepEqual(Object.keys(draftFrame.layers).sort(), ['color', 'depth', 'normal', 'objectId']);
  await draft.close();
  await draft.close();
  // 契约 5.11：一致性套件里至少有一次 open 带着锁文件（锁里的种子和镜头条目的一样，画面逐字节相同）
  const lockOf = (seed, shutterSamples = 1) => ({ format: 'lock/1.0', machine: { class: 'workstation', driver: 'test-driver' }, assets: {}, cards: {}, seeds: { s01: seed }, shots: { s01: { shutterSamples } }, sources: {} });
  const locked = await source.open(input, { ...env, lock: lockOf(7) });
  const lockedFrame = await locked.render(3, {}, want);
  assert.equal(lockedFrame.meta.seed, 7);
  assert.equal(lockedFrame.meta.hash.color, rendered.get(3).meta.hash.color, '锁里的种子与镜头条目的种子相同：同一帧逐字节相同');
  await locked.close();
  // 装不了的输入：宿主、作者模式、颜色参考、卡
  for (const [patch, code] of [
    [{ host: 'page' }, 'contract.unsupported-mode'], [{ mode: 'cards-data' }, 'contract.unsupported-mode'], [{ colorRef: 'display' }, 'contract.unsupported-output'],
  ]) {
    await assert.rejects(source.open({ ...input, shot: { ...input.shot, ...patch } }, env), (e) => e.code === code && !/TypeError|RangeError/.test(e.constructor.name));
  }
  await assert.rejects(source.open({ ...input, overlays: [{ id: 'ov1', kind: 'card' }] }, env), (e) => e.code === 'contract.unsupported-input');
  await assert.rejects(source.open({ ...input, shot: { ...input.shot, in: 6, out: 6 } }, env), (e) => e.code === 'usage.bad-argument');
  await assert.rejects(source.open(input, { tier: 'poster', workspace }), (e) => e.code === 'usage.bad-argument');

  await session.close();
  await session.close();
  await assert.rejects(session.render(0, {}, want), (e) => e.code === 'usage.bad-argument');
  const stopped = await source.stop();
  assert.deepEqual(stopped, { ok: true, complete: true, timedOut: false, errors: [] });
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] }, 'stop 幂等');
  await assert.rejects(session.render(0, {}, want), (e) => e.code === 'failure.source-worker', '停了之后旧会话的请求报故障，不发请求');
  await assert.rejects(source.open(input, env), (e) => e.code === 'failure.source-worker');
  // 停了之后能重新 start，产出一样
  const again = await driver.start();
  assert.notEqual(again, source);
  const reopened = await again.open(input, env);
  assert.equal(reopened.manifest().frames, 6);
  assert.deepEqual(reopened.manifest().entities.map((e) => e.id), [SCENE.cube, ...SCENE.steps].map((e) => e.id));
  assert.equal(createHash('sha256').update(read((await reopened.render(3, {}, want)).layers).color).digest('hex'), createHash('sha256').update(rendered.get(3).files.color).digest('hex'));
  await reopened.close();
  assert.deepEqual(await again.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('L1 对 ext.full-demo 镜头：片子描述过检，第三方作品源码不静态扫', () => {
  const film = { ...structuredClone(minimalFilm), output: { size: SIZE, fps: '24/1', frames: 6 }, assets: { demo_piece: 'asset:demo@1' }, shots: [{ id: 's01', in: 0, out: 6, source: NAME, host: 'process', mode: 'native-code', colorRef: 'scene', seed: 7, params: { piece: 'demo_piece' } }] };
  const report = checkL1(film, { shotSources: { s01: { 'shots/s01.js': 'const t = Date.now();\n' } } });
  assert.deepEqual(report.diagnostics.filter((d) => d.severity === 'error'), []);
  assert.ok(report.diagnostics.some((d) => d.code === 'contract.bad-value' && d.evidence === 'l1.scan-skipped' && d.severity === 'warning'), `读墙钟的源码没扫，只给一条警告：${JSON.stringify(report.diagnostics)}`);
  const entry = checkL1({ ...film, shots: [{ ...film.shots[0], mode: 'cards-data' }] });
  assert.equal(entry.ok, false, 'D17：ext 镜头的 mode 必须是 native-code');
});

test('环境白名单：子进程只拿到 envAllowlist 里的变量（Windows 另加 SystemRoot、ComSpec 与 libuv 必补的那几个），cwd 照给的', { timeout: 60000 }, async (t) => {
  const cwd = mkdtempSync(join(root, 'cwd with spaces-'));
  const prev = process.env.BEIMING_IPC_TEST_PASSTHROUGH;
  process.env.BEIMING_IPC_TEST_PASSTHROUGH = 'yes';
  process.env.BEIMING_IPC_TEST_BLOCKED = 'no';
  t.after(() => {
    for (const key of ['BEIMING_IPC_TEST_PASSTHROUGH', 'BEIMING_IPC_TEST_BLOCKED']) delete process.env[key];
    if (prev !== undefined) process.env.BEIMING_IPC_TEST_PASSTHROUGH = prev;
  });
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [ENV_PROBE], envAllowlist: ['BEIMING_IPC_TEST_PASSTHROUGH', 'BEIMING_IPC_TEST_ABSENT'], cwd, caps: CAPS });
  const source = await driver.start();
  t.after(() => source.stop());
  const session = await source.open({ shot: { id: 'probe' } }, { tier: 'final', workspace: cwd });
  const seen = session.manifest();
  // Windows 上另加 SystemRoot、ComSpec 和 libuv 必补的那几个（父进程有就带，驱动显式传下去）；变量名不分大小写
  const win = process.platform === 'win32';
  const allowed = new Set(['BEIMING_IPC_TEST_PASSTHROUGH', ...(win ? ['SystemRoot', 'ComSpec', ...WINDOWS_INHERITED_ENV] : [])].map((key) => key.toUpperCase()));
  assert.deepEqual(seen.env.filter((key) => !allowed.has(key.toUpperCase())), [], `子进程多拿到了：${seen.env.join('、')}`);
  assert.ok(seen.env.includes('BEIMING_IPC_TEST_PASSTHROUGH'));
  assert.ok(!seen.env.includes('BEIMING_IPC_TEST_BLOCKED'), '没进白名单的一律不透传');
  assert.equal(seen.env.some((key) => key.toUpperCase() === 'PATH'), win, win ? 'Windows 上 PATH 是驱动显式传下去的' : 'POSIX 上 PATH 不透传');
  if (win) {
    const got = new Set(seen.env.map((key) => key.toUpperCase()));
    for (const key of ['SystemRoot', 'ComSpec', ...WINDOWS_INHERITED_ENV]) {
      if (process.env[key] !== undefined) assert.ok(got.has(key.toUpperCase()), `Windows 上 ${key} 传下去了`);
    }
  }
  assert.equal(seen.cwd && real(seen.cwd), real(cwd), 'cwd 照给的（临时目录按真实路径比）');
  assert.equal(seen.args, 'probe');
  await session.close();
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('一行回包超过 maxLineBytes：立即判坏、进程被杀', { timeout: 60000 }, async () => {
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [FLOOD], maxLineBytes: 4096, caps: CAPS });
  const source = await driver.start();
  const opened = await source.open({ shot: { id: 'f' } }, { tier: 'final', workspace: root }).then(() => null, (e) => e);
  assert.equal(opened?.code, 'failure.source-worker', opened?.message);
  assert.match(opened.message, /4096/);
  const [pid] = readPids('flood');
  assert.deepEqual(await waitDead([pid]), [], '写超长行的进程被结束');
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
  await assert.rejects(source.open({ shot: { id: 'f' } }, { tier: 'final', workspace: root }), (e) => e.code === 'failure.source-worker');
});

test('单个请求超过 maxWallMs：报 timeout.budget，整棵进程树被杀、不留孤儿', { timeout: 60000 }, async (t) => {
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [STALL], maxWallMs: 400, caps: CAPS });
  const source = await driver.start();
  const started = performance.now();
  const opened = await source.open({ shot: { id: 's' } }, { tier: 'final', workspace: root }).then(() => null, (e) => e);
  const elapsed = performance.now() - started;
  assert.equal(opened?.code, 'timeout.budget', opened?.message);
  assert.match(opened.message, /open/);
  assert.ok(elapsed < 5000, `超时在时限附近就报，不等默认的 30 秒（${elapsed} 毫秒）`);
  const pids = readPids('stall');
  assert.equal(pids.length, 2);
  assert.deepEqual(await waitDead(pids), [], '插件和它起的孙进程都结束了');
  await assert.rejects(source.open({ shot: { id: 's' } }, { tier: 'final', workspace: root }), (e) => e.code === 'failure.source-worker');
  const stopped = await source.stop();
  assert.equal(stopped.ok, true);
  t.after(() => waitDead(pids));
});

test('握手义务：full 档缺 executorDigest、outputs.meta 不是 true、randomAccess 不是 true、id 对不上、和登记的声明不一致都拒收，并结束进程', { timeout: 120000 }, async () => {
  const cases = [
    ['no-digest', /executorDigest.*F31/], ['no-meta', /outputs\.meta.*F29/], ['no-random', /randomAccess.*F4/], ['wrong-id', /id 是 "ext\.other"/], ['range', /granularity/],
  ];
  for (const [mode, pattern] of cases) {
    const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, mode], caps: CAPS });
    const error = await driver.start().then(() => null, (e) => e);
    assert.equal(error?.code, 'contract.bad-value', `${mode}: ${error?.message}`);
    assert.match(error.message, pattern);
    assert.match(error.message, /握手不过/);
    await assert.rejects(driver.start(), (e) => e.code === 'contract.bad-value', '拒收之后可以再 start，结果一样');
  }
  // 没登记能力声明时只查义务本身；id 对不上照样拒
  const undeclared = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, 'other-final'] });
  const source = await undeclared.start();
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
  const declared = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, 'other-final'], caps: CAPS });
  const mismatch = await declared.start().then(() => null, (e) => e);
  assert.equal(mismatch?.code, 'contract.bad-value');
  assert.match(mismatch.message, /final 和登记的能力声明不一样/);
});

test('协议出错一律封装成带已登记错误码的 Error：回的不是 JSON、不成形、对不上编号、没登记的错误码、意外退出、起不来', { timeout: 120000 }, async () => {
  const startError = async (args, options = {}) => createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, ...args], caps: CAPS, ...options }).start().then(() => null, (e) => e);
  const notJson = await startError(['garbage']);
  assert.equal(notJson?.code, 'failure.source-worker');
  assert.match(notJson.message, /不是 JSON/);
  assert.equal((await startError(['no-ok']))?.code, 'failure.source-worker', '响应缺 ok');
  assert.equal((await startError(['bad-id']))?.code, 'failure.source-worker', '对不上的请求编号');
  const exited = await startError(['exit-before-caps']);
  assert.equal(exited?.code, 'failure.source-worker');
  assert.match(exited.message, /退出码 3/);
  const missing = await createIpcSourceDriver({ name: NAME, command: join(root, 'no-such-binary'), args: [], caps: CAPS }).start().then(() => null, (e) => e);
  assert.equal(missing?.code, 'env.missing-tool');
  for (const error of [notJson, exited, missing]) assert.ok(error instanceof Error && !/TypeError|RangeError|SyntaxError/.test(error.constructor.name), error.constructor.name);

  for (const [mode, pattern] of [['exit-on-open', /退出码 7/], ['bad-code', /没登记的错误码 not\.a-registered-code/], ['bad-error-shape', /error 不成形/], ['no-result', /缺 result/], ['no-manifest', /不成形|manifest/], ['garbage-on-open', /不是 JSON/]]) {
    const source = await createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, mode], caps: CAPS }).start();
    const error = await source.open({ shot: { id: 'x' } }, { tier: 'final', workspace: root }).then(() => null, (e) => e);
    assert.equal(error?.code, 'failure.source-worker', `${mode}: ${error?.message}`);
    assert.match(error.message, pattern);
    assert.ok(error instanceof Error && !/TypeError|RangeError|SyntaxError/.test(error.constructor.name));
    await assert.rejects(source.open({ shot: { id: 'x' } }, { tier: 'final', workspace: root }), (e) => e.code === 'failure.source-worker');
    assert.equal((await source.stop()).ok, true);
  }
  // render 回包不成形
  const source = await createIpcSourceDriver({ name: NAME, command: process.execPath, args: [BAD, 'no-layers'], caps: CAPS }).start();
  const session = await source.open({ shot: { id: 'x' } }, { tier: 'final', workspace: root });
  const error = await session.render(0, {}, ['color']).then(() => null, (e) => e);
  assert.equal(error?.code, 'failure.source-worker');
  assert.match(error.message, /render 回包不成形/);
  assert.equal((await source.stop()).ok, true);
});

test('stop：timeoutMs 出值域报 usage.bad-argument 且进程不动；不理 EOF 的进程先等到宽限期满、再升级到强杀结束', { timeout: 60000 }, async (t) => {
  const plain = demoDriver();
  const source = await plain.start();
  assert.equal(await rejectCode(source.stop({ timeoutMs: 0 })), 'usage.bad-argument', 'timeoutMs 出值域，进程不动');
  assert.equal(await rejectCode(source.stop({ timeoutMs: NaN })), 'usage.bad-argument');
  assert.equal(source.caps().id, NAME, 'stop 报错之后进程还在');
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });

  // 宽限期是时限的 60%（900 毫秒）：过了才升级；之后 POSIX 上是 SIGTERM 再 SIGKILL，Windows 上直接 taskkill 整棵树
  const stubborn = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [STUBBORN], stopTimeoutMs: 1500, caps: CAPS });
  const stubbornSource = await stubborn.start();
  const started = performance.now();
  const stopped = await stubbornSource.stop();
  const elapsed = performance.now() - started;
  assert.deepEqual(stopped, { ok: true, complete: true, timedOut: false, errors: [] });
  assert.ok(elapsed >= 800 && elapsed < 4000, `宽限期内不杀（900 毫秒），升级后及时结束（${elapsed} 毫秒）`);
  const again = await stubborn.start();
  assert.equal(again.caps().id, NAME, '停了之后能再起');
  assert.deepEqual(await again.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('stop：插件先起后台子进程再自己退出——父进程退出后照样把整组后代清干净，核实过才报 complete', { timeout: 60000 }, async (t) => {
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [ORPHAN], caps: CAPS });
  const source = await driver.start();
  const opened = await source.open({ shot: { id: 'o' } }, { tier: 'final', workspace: root }).then(() => null, (e) => e);
  assert.equal(opened?.code, 'failure.source-worker', opened?.message);
  assert.match(opened.message, /退出码 0/);
  const pids = readPids('orphan');
  assert.equal(pids.length, 2);
  t.after(() => { for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* 已经不在了 */ } } });
  // 父进程已经退出、ctl.done 早就落定：stop 仍然要扫一遍进程组/进程树，不能因为父进程走了就报 complete
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
  assert.deepEqual(await waitDead(pids), [], '插件和它起的孙进程都结束了，没有残留');
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] }, 'stop 幂等');
});

test('一行回包带换行符超过 maxLineBytes：解析之前就判坏、进程被杀', { timeout: 60000 }, async () => {
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [PADDED], maxLineBytes: 4096, caps: CAPS });
  const source = await driver.start();
  const opened = await source.open({ shot: { id: 'p' } }, { tier: 'final', workspace: root }).then(() => null, (e) => e);
  assert.equal(opened?.code, 'failure.source-worker', opened?.message);
  assert.match(opened.message, /4096/);
  assert.doesNotMatch(opened.message, /不是 JSON/, '内容是合法 JSON：按上限拒收，不是因为解析失败');
  const [pid] = readPids('padded');
  assert.deepEqual(await waitDead([pid]), [], '写超长行的进程被结束');
  assert.deepEqual(await source.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('并发 start()：共享在途的那一次启动，只起一个进程、握手一次，两个句柄都能用', { timeout: 60000 }, async () => {
  const driver = createIpcSourceDriver({ name: NAME, command: process.execPath, args: [COUNT], caps: CAPS });
  const [a, b] = await Promise.all([driver.start(), driver.start()]);
  assert.equal(a, b, '两个并发调用拿到同一个帧源句柄');
  assert.equal(await driver.start(), a);
  const handshakes = readFileSync(join(root, 'count.pid'), 'utf8').trim().split('\n');
  assert.equal(handshakes.length, 1, `只起了一个进程、握手了一次：${handshakes.join('、')}`);
  for (const src of [a, b]) {
    const session = await src.open({ shot: { id: 'c' } }, { tier: 'final', workspace: root });
    assert.equal(session.manifest().frames, 1);
    await session.close();
  }
  assert.deepEqual(await a.stop(), { ok: true, complete: true, timedOut: false, errors: [] });
});

test('参考插件照契约出帧：按生效渲染器校验 host/mode、有锁读锁里的种子与子帧采样数、带快门的请求拒收', { timeout: 120000 }, async (t) => {
  const driver = demoDriver();
  const source = await driver.start();
  t.after(() => source.stop());
  const base = { id: 's01', source: NAME, host: 'process', mode: 'native-code', in: 0, out: 3, seed: 7, colorRef: 'scene', params: { piece: 'demo_piece' } };
  const noSeed = { ...base };
  delete noSeed.seed;
  const inputOf = (shot) => ({ film: 'f_ipc_demo', output: { size: SIZE, fps: '24/1' }, shot, assets: { demo_piece: 'asset:demo@1' }, events: { events: [] } });
  const lockOf = (seed, shutterSamples = 1) => ({ format: 'lock/1.0', machine: { class: 'workstation', driver: 'test-driver' }, assets: {}, cards: {}, seeds: { s01: seed }, shots: { s01: { shutterSamples } }, sources: {} });
  const want = ['color', 'meta'];

  // 运动模糊：这个参考实现不做子帧累积，生效快门角大于 0 的 render 一律拒收，一帧都不出
  const wsBlur = mkdtempSync(join(root, 'ws-blur-'));
  const blurEnv = { tier: 'final', workspace: wsBlur, lock: null };
  const blur = await source.open(inputOf(base), blurEnv);
  for (const opts of [{ shutter: { angleDeg: 180, samples: 8 } }, { shutter: { angleDeg: 180 } }, { shutter: { angleDeg: 0.5 } }]) {
    await assert.rejects(blur.render(0, opts, want), coded('contract.unsupported-option'));
  }
  const shotBlur = await source.open(inputOf({ ...base, shutter: { angleDeg: 90, samples: 2 } }), blurEnv);
  await assert.rejects(shotBlur.render(0, {}, want), coded('contract.unsupported-option'), '镜头条目自己写了快门也一样');
  assert.deepEqual(readdirSync(wsBlur), [], '拒收的请求一帧都不出');
  // 快门角是 0 时子帧采样数大于 1 仍然是自相矛盾（F13），不因为不做累积就放过
  await assert.rejects(blur.render(0, { shutter: { angleDeg: 0, samples: 4 } }, want), coded('contract.shutter-conflict'));
  const sharp = await blur.render(0, {}, want);
  assert.equal(sharp.meta.camera.shutterAngleDeg, 0, '只接 0 度的请求，元数据的快门角就是生效的 0（F12）');
  await blur.close();

  // 生效的渲染器：写了 renderer 就按它校验 host/mode，顶层写错不算数
  const overridden = await source.open(inputOf({ ...base, host: 'page', mode: 'cards-data', renderer: { source: NAME, host: 'process', mode: 'native-code' } }), { tier: 'final', workspace: root, lock: null });
  assert.equal(overridden.manifest().frames, 3);
  await overridden.close();
  for (const [renderer, code] of [
    [{ source: NAME, host: 'page', mode: 'native-code' }, 'contract.unsupported-mode'],
    [{ source: NAME, host: 'process', mode: 'cards-data' }, 'contract.unsupported-mode'],
    [{ source: 'ext.other', host: 'process', mode: 'native-code' }, 'usage.bad-argument'],
  ]) {
    await assert.rejects(source.open(inputOf({ ...base, renderer }), { tier: 'final', workspace: root, lock: null }), coded(code));
  }

  // 种子：有锁读锁里记的值，镜头条目自带的 seed 不作数；两把锁的种子不同，颜色层就不同
  const locked = [];
  for (const seed of [1, 2]) {
    const session = await source.open(inputOf(noSeed), { tier: 'final', workspace: root, lock: lockOf(seed) });
    const frame = await session.render(0, {}, want);
    locked.push({ metaSeed: frame.meta.seed, hash: frame.meta.hash.color });
    await session.close();
  }
  assert.deepEqual(locked.map((r) => r.metaSeed), [1, 2], '元数据里的种子是锁里记的那个');
  assert.notEqual(locked[0].hash, locked[1].hash, '两把锁的种子不同，颜色层不同');
  const overriddenSeed = await source.open(inputOf(base), { tier: 'final', workspace: root, lock: lockOf(2) });
  assert.equal((await overriddenSeed.render(0, {}, want)).meta.hash.color, locked[1].hash, '有锁时镜头条目自带的 seed 不作数');
  await overriddenSeed.close();
  // 锁里缺这个镜头的种子或子帧采样数：装不了
  for (const lock of [{ ...lockOf(1), seeds: {} }, { ...lockOf(1), shots: {} }]) {
    await assert.rejects(source.open(inputOf(noSeed), { tier: 'final', workspace: root, lock }), coded('usage.bad-argument'));
  }
  // 没有锁：种子必须写在镜头条目里（F14）
  await assert.rejects(source.open(inputOf(noSeed), { tier: 'final', workspace: root, lock: null }), coded('env.lock-required'));
  await assert.rejects(source.open(inputOf(noSeed), { tier: 'final', workspace: root }), coded('env.lock-required'), 'env 里没有 lock 键等同没有锁');
  await assert.rejects(source.open(inputOf(base), { tier: 'final', workspace: root, lock: 'lock.json' }), coded('usage.bad-argument'), 'lock 不是对象也不是 null');
  // 锁里的子帧采样数顶替镜头条目和能力声明：快门角是 0 而锁里写 4 就是自相矛盾；这次调用给了 shutter.samples 就用它的
  const four = await source.open(inputOf(base), { tier: 'final', workspace: root, lock: lockOf(7, 4) });
  await assert.rejects(four.render(0, {}, want), coded('contract.shutter-conflict'));
  assert.equal((await four.render(0, { shutter: { angleDeg: 0, samples: 1 } }, want)).meta.seed, 7);
  await four.close();
});
