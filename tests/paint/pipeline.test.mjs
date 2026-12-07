// 绘制流程（不碰浏览器的那部分）：处理器画面几何替身 + 程序化后端，在纯 Node 里跑完整条流程。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { meshBounds } from '../../engine/form/bvh.js';
import { buildAtlasGuide } from '../../engine/paint/atlas-project.js';
import { CliError, sha256 } from '../../tools/lib/cli.mjs';
import { decodePng } from '../../tools/lib/png.mjs';
import { runPaint } from '../../tools/paint/cli.mjs';
import { checkProvenance } from '../../tools/paint/lib/provenance.mjs';
import { createProvider, proceduralPaint } from '../../tools/paint/lib/provider.mjs';
import { openSession, sessionDone } from '../../tools/paint/lib/session.mjs';
import { cubeMesh } from './fixtures/cube.mjs';
import { cpuScreens } from './fixtures/screens.mjs';

const inputs = { mesh: 'cube', backend: 'procedural', workflow: null, prompt: '', negative: '', seed: 1, views: 8, viewSize: 64, atlasSize: 64 };
const createdAt = '2026-12-07T00:00:00.000Z';
const mesh = cubeMesh();

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-pipeline-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function open(t, dir) {
  const session = openSession(dir, { inputs, mesh: { file: 'cube.glb', bytes: 0 }, createdAt });
  t.after(() => session.release());
  return session;
}

async function paintOnce(t, dir, { provider = createProvider({ backend: 'procedural' }), model = mesh, signal } = {}) {
  const session = open(t, dir);
  const r = await runPaint({ mesh: model, renderScreen: cpuScreens(model), provider, session, signal });
  return { session, r };
}

const read = (dir, name) => fs.readFileSync(path.join(dir, name));

test('完整跑一遍：8 个视角都画、覆盖率够、产物和溯源齐全', async t => {
  const dir = tempDir(t);
  const { session, r } = await paintOnce(t, dir);
  assert.equal(r.views, 8);
  assert.equal(r.painted, 8);
  assert.equal(r.reused, 0);
  assert.equal(r.aigc, false);
  assert.ok(r.coverage >= 0.95, `覆盖率 ${r.coverage}`);
  assert.deepEqual(session.data.plan.waves, [[0], [1], [2], [3], [4], [5], [6], [7]]);
  assert.deepEqual(session.data.plan.parent, [-1, 0, 1, 2, 0, 1, 4, 6]);
  assert.deepEqual(r.outputs.map(o => o.path), ['atlas.png', 'provenance.json']);
  assert.deepEqual(checkProvenance(JSON.parse(read(dir, 'provenance.json'))), []);
  assert.equal(session.data.partial, false);
  assert.ok(!fs.existsSync(path.join(dir, 'views', 'atlas.png')));
});

test('同机两次逐字节相同', async t => {
  const a = tempDir(t), b = tempDir(t);
  await paintOnce(t, a);
  await paintOnce(t, b);
  for (const name of ['atlas.png', 'provenance.json']) assert.equal(sha256(read(a, name)), sha256(read(b, name)), name);
});

test('断了再续：只补没画的视角，结果和一次跑完相同', async t => {
  const whole = tempDir(t), dir = tempDir(t);
  await paintOnce(t, whole);
  const base = createProvider({ backend: 'procedural' });
  let calls = 0;
  const broken = { ...base, paint(input, signal) {
    if (++calls === 4) throw new Error('出图服务断了');
    return base.paint(input, signal);
  } };
  const first = open(t, dir);
  await assert.rejects(runPaint({ mesh, renderScreen: cpuScreens(mesh), provider: broken, session: first }), /出图服务断了/);
  first.release();
  let again = 0;
  const counted = { ...base, paint(input, signal) { again++; return base.paint(input, signal); } };
  const { r } = await paintOnce(t, dir, { provider: counted });
  assert.equal(again, 5);
  assert.equal(r.painted, 5);
  assert.equal(r.reused, 3);
  assert.equal(sha256(read(dir, 'atlas.png')), sha256(read(whole, 'atlas.png')));
});

test('投得准、行序对：贴图和按引导直接算的真值一致，上下翻转后明显对不上', async t => {
  const dir = tempDir(t);
  await paintOnce(t, dir);
  const guide = buildAtlasGuide(mesh, { size: 64 }).pages[0];
  const truth = proceduralPaint(guide, { seed: 1, cell: meshBounds(mesh).diag / 128 });
  const atlas = decodePng(read(dir, 'atlas.png'));
  const { width, height } = guide;
  let sum = 0, flipped = 0, count = 0, holes = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!guide.label[p]) continue;
      const q = (height - 1 - y) * width + x;
      count++;
      if (atlas.data[4 * p + 3] !== 255) holes++;
      for (let c = 0; c < 3; c++) {
        sum += Math.abs(atlas.data[4 * p + c] - truth[4 * p + c]);
        flipped += Math.abs(atlas.data[4 * q + c] - truth[4 * p + c]);
      }
    }
  }
  const mean = sum / (3 * count), meanFlipped = flipped / (3 * count);
  assert.ok(mean < 8, `平均误差 ${mean}`);
  assert.equal(holes, 0);
  assert.ok(meanFlipped > 15, `翻转后平均误差 ${meanFlipped}`);
});

test('已完成的会话重开后判为做完', async t => {
  const dir = tempDir(t);
  const { session } = await paintOnce(t, dir);
  session.release();
  assert.equal(sessionDone(open(t, dir)), true);
});

test('没有贴图坐标：contract.paint-uv，退出码 4', async t => {
  const dir = tempDir(t);
  const { uvs, ...bare } = cubeMesh();
  const error = await paintOnce(t, dir, { model: bare }).then(() => null, e => e);
  assert.ok(error instanceof CliError);
  assert.equal(error.code, 'contract.paint-uv');
  assert.equal(error.exitCode, 4);
});

test('中止：抛出 signal.reason，一个视角都不记', async t => {
  const dir = tempDir(t);
  const controller = new AbortController();
  const reason = new Error('停下');
  controller.abort(reason);
  const session = open(t, dir);
  await assert.rejects(runPaint({ mesh, renderScreen: cpuScreens(mesh), provider: createProvider({ backend: 'procedural' }), session, signal: controller.signal }),
    error => error === reason);
  assert.deepEqual(Object.keys(session.data.views), []);
});
