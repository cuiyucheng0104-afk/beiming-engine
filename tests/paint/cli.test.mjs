// 绘制命令（进程内用 runCli 跑，读 --json 信封）：选项与环境变量的校验、只检查、探活、已完成与同目录占用。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { runCli, sha256 } from '../../tools/lib/cli.mjs';
import { command, runPaint } from '../../tools/paint/cli.mjs';
import { createProvider } from '../../tools/paint/lib/provider.mjs';
import { openSession, sessionKey } from '../../tools/paint/lib/session.mjs';
import { cubeGlb, cubeMesh } from './fixtures/cube.mjs';
import { cpuScreens } from './fixtures/screens.mjs';

const glb = cubeGlb();
const WORKFLOW = { 1: { class_type: 'LoadImage', inputs: { image: '{{image}}' } }, 2: { class_type: 'Text', inputs: { text: '{{prompt}}' } } };

function sink() {
  let text = '';
  return { stream: new Writable({ write(chunk, enc, done) { text += chunk; done(); } }), get text() { return text; } };
}

function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith('BEIMING_PAINT_') && key !== 'COMFY_URL' && key !== 'SOURCE_DATE_EPOCH') env[key] = value;
  }
  return { ...env, ...extra };
}

async function paint(argv, extra) {
  const out = sink(), err = sink();
  const code = await runCli(command, [...argv, '--json'], { stdout: out.stream, stderr: err.stream, env: cleanEnv(extra), signals: false, setExitCode: false });
  return { code, envelope: JSON.parse(out.text), stderr: err.text };
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function files(t) {
  const dir = tempDir(t);
  const model = path.join(dir, 'cube.glb'), flow = path.join(dir, 'flow.json'), bad = path.join(dir, 'bad.json');
  fs.writeFileSync(model, glb);
  fs.writeFileSync(flow, JSON.stringify(WORKFLOW));
  fs.writeFileSync(bad, '{ 不是 JSON');
  return { dir, model, flow, bad };
}

const defaults = { mesh: sha256(glb), backend: 'procedural', workflow: null, prompt: '', negative: '', seed: 0, views: 12, viewSize: 1024, atlasSize: 1024 };

test('没给模型或模型不存在：退出码 2', async t => {
  const { dir } = files(t);
  assert.equal((await paint([])).code, 2);
  const r = await paint([path.join(dir, 'missing.glb'), '--backend', 'procedural']);
  assert.equal(r.code, 2);
  assert.equal(r.envelope.error.code, 'usage.paint-mesh');
});

test('不认识的后端：选项和环境变量都退出 2，消息写明环境变量名', async t => {
  const { model } = files(t);
  assert.equal((await paint([model, '--backend', 'cloud'])).code, 2);
  const r = await paint([model], { BEIMING_PAINT_BACKEND: 'cloud' });
  assert.equal(r.code, 2);
  assert.match(r.envelope.error.message, /BEIMING_PAINT_BACKEND/);
});

test('本机出图服务地址只收回环地址字面量：选项和 COMFY_URL 都查', async t => {
  const { model, flow } = files(t);
  assert.equal((await paint([model, '--local-url', 'http://localhost:8188', '--workflow', flow])).code, 2);
  const r = await paint([model, '--workflow', flow], { COMFY_URL: 'http://203.0.113.5:8188' });
  assert.equal(r.code, 2);
  assert.match(r.envelope.error.message, /COMFY_URL/);
});

test('工作流：没给退出 3，不是 JSON 退出 4', async t => {
  const { model, bad } = files(t);
  const missing = await paint([model, '--backend', 'comfyui']);
  assert.equal(missing.code, 3);
  assert.equal(missing.envelope.error.code, 'env.paint-workflow');
  const broken = await paint([model, '--backend', 'comfyui', '--workflow', bad]);
  assert.equal(broken.code, 4);
  assert.equal(broken.envelope.error.code, 'contract.paint-workflow');
});

test('数值超出范围：退出码 2', async t => {
  const { model } = files(t);
  for (const extra of [['--timeout-ms', '999'], ['--atlas-size', '5000'], ['--seed', '-1']]) {
    assert.equal((await paint([model, '--backend', 'procedural', ...extra])).code, 2, extra.join(' '));
  }
  const r = await paint([model, '--backend', 'procedural'], { BEIMING_PAINT_TIMEOUT_MS: '12x' });
  assert.equal(r.code, 2);
  assert.match(r.envelope.error.message, /BEIMING_PAINT_TIMEOUT_MS/);
});

test('只检查：算出会话标识和输出目录，不建目录', async t => {
  const { model } = files(t);
  const r = await paint([model, '--dry-run', '--backend', 'procedural']);
  assert.equal(r.code, 0);
  const { data } = r.envelope;
  assert.match(data.session, /^[0-9a-f]{16}$/);
  assert.equal(data.session, sessionKey(defaults));
  assert.ok(data.out.endsWith(path.join('out', 'paint', data.session)), data.out);
  assert.equal(data.aigc, false);
  assert.equal(data.recorded, 0);
  assert.equal(data.done, false);
  assert.equal(fs.existsSync(data.out), false);
});

test('会话标识不含服务地址，换种子就换会话', async t => {
  const { model, flow } = files(t);
  const base = [model, '--dry-run', '--backend', 'comfyui', '--workflow', flow];
  const a = await paint([...base, '--local-url', 'http://127.0.0.1:8188']);
  const b = await paint([...base, '--local-url', 'http://127.0.0.1:9199']);
  const c = await paint([...base, '--local-url', 'http://127.0.0.1:8188', '--seed', '2']);
  assert.equal(a.code, 0);
  assert.equal(a.envelope.data.aigc, true);
  assert.equal(a.envelope.data.session, b.envelope.data.session);
  assert.notEqual(c.envelope.data.session, a.envelope.data.session);
});

test('本机出图服务没开：退出码 3，探活在开会话之前', async t => {
  const { dir, model, flow } = files(t);
  const server = http.createServer((req, res) => res.end('{}'));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  const out = path.join(dir, 'run');
  const r = await paint([model, '--backend', 'comfyui', '--local-url', `http://127.0.0.1:${port}`, '--workflow', flow, '--out', out]);
  assert.equal(r.code, 3);
  assert.equal(r.envelope.error.code, 'env.paint-local-down');
  assert.equal(fs.existsSync(path.join(out, 'paint-run.json')), false);
});

test('已完成的不起浏览器：直接交回已有产物', async t => {
  const { dir, model } = files(t);
  const out = path.join(dir, 'done');
  const inputs = { ...defaults, seed: 1, views: 8, viewSize: 64, atlasSize: 64 };
  const session = openSession(out, { inputs, mesh: { file: 'cube.glb', bytes: glb.length }, createdAt: '2026-12-07T00:00:00.000Z' });
  try {
    const mesh = cubeMesh();
    await runPaint({ mesh, renderScreen: cpuScreens(mesh), provider: createProvider({ backend: 'procedural' }), session });
  } finally {
    session.release();
  }
  const saved = process.env.BEIMING_CHROME;
  process.env.BEIMING_CHROME = path.join(dir, 'no-such-browser');
  t.after(() => { if (saved === undefined) delete process.env.BEIMING_CHROME; else process.env.BEIMING_CHROME = saved; });
  const r = await paint([model, '--backend', 'procedural', '--out', out, '--views', '8', '--view-size', '64', '--atlas-size', '64', '--seed', '1']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.envelope.data.painted, 0);
  assert.equal(r.envelope.outputs.length, 2);
  assert.deepEqual(r.envelope.outputs.map(o => o.kind), ['texture', 'provenance']);
});

test('同目录有人在跑：退出码 5', async t => {
  const { dir, model } = files(t);
  const out = path.join(dir, 'busy');
  const session = openSession(out, { inputs: defaults, mesh: { file: 'cube.glb', bytes: glb.length }, createdAt: '2026-12-07T00:00:00.000Z' });
  t.after(() => session.release());
  const r = await paint([model, '--backend', 'procedural', '--out', out]);
  assert.equal(r.code, 5);
});
