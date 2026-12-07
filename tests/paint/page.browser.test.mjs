// 绘制页面（无头浏览器）：读模型和处理器替身一致、显卡画面几何和光线求交一致、整条命令端到端。
// 没装 playwright-core 或无头浏览器起不来时整组跳过。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { meshBounds } from '../../engine/form/bvh.js';
import { buildAtlasGuide } from '../../engine/paint/atlas-project.js';
import { launchBrowser, resolveAngle } from '../../engine/render/lib/gpu.mjs';
import { createServer } from '../../engine/render/lib/server.mjs';
import { planObjectViews } from '../../engine/stage/view-plan.js';
import { runCli } from '../../tools/lib/cli.mjs';
import { decodePng } from '../../tools/lib/png.mjs';
import { command } from '../../tools/paint/cli.mjs';
import { proceduralPaint } from '../../tools/paint/lib/provider.mjs';
import { cubeGlb, cubeMesh } from './fixtures/cube.mjs';
import { cpuScreens } from './fixtures/screens.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TYPES = { Float64Array, Float32Array, Uint32Array, Uint16Array, Uint8Array };
const unpack = obj => Object.fromEntries(Object.entries(obj).map(([key, value]) => [key,
  value?.base64 === undefined ? value : new TYPES[value.type](new Uint8Array(Buffer.from(value.base64, 'base64')).buffer)]));

test('绘制页面', async t => {
  let browser;
  try { browser = await launchBrowser({ angle: resolveAngle().angle }); } catch (error) {
    t.skip('没有可用的无头浏览器：' + error.message);
    return;
  }
  const server = createServer({ root: ROOT });
  const { url } = await server.listen(0);
  t.after(async () => { await browser.close().catch(() => {}); await server.close(); });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(String(error.message ?? error)));
  await page.goto(url + 'tools/paint/page.html');
  await page.waitForFunction(() => globalThis.READY === true);
  const mesh = cubeMesh();

  await t.test('读模型：三角形、部件号、贴图坐标与夹具一致', async () => {
    const loaded = unpack(await page.evaluate(b64 => globalThis.paintLoad(b64), cubeGlb().toString('base64')));
    assert.deepEqual(errors, []);
    assert.equal(loaded.tris.length / 3, 12);
    assert.deepEqual(Array.from(loaded.triPart), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    assert.equal(loaded.partNames.length, 6);
    assert.deepEqual(Array.from(loaded.tris), Array.from(mesh.tris));
    assert.ok(loaded.uvs instanceof Float32Array);
    assert.deepEqual(Array.from(loaded.uvs), Array.from(mesh.uvs));
    assert.equal(loaded.verts.length, mesh.verts.length);
    for (let i = 0; i < mesh.verts.length; i++) assert.ok(Math.abs(loaded.verts[i] - mesh.verts[i]) <= 1e-6, `顶点分量 ${i}`);
  });

  await t.test('画面几何：显卡和光线求交逐像素一致', async () => {
    const view = planObjectViews(mesh, { imageSize: 64, atlasSide: 64, viewCap: 8 }).views[0];
    const w = 64, h = Math.max(1, Math.round(w / view.aspect));
    const plain = { position: Array.from(view.position), dir: Array.from(view.dir), tanHalf: view.tanHalf, aspect: view.aspect, near: view.near, far: view.far };
    const gpu = unpack(await page.evaluate(a => globalThis.paintScreen(a.view, a.w, a.h), { view: plain, w, h }));
    const cpu = await cpuScreens(mesh)(plain, w, h);
    assert.deepEqual(errors, []);
    let differ = 0, worst = 0, surface = 0;
    for (let i = 0; i < w * h; i++) {
      if (gpu.label[i] !== cpu.label[i]) { differ++; continue; }
      if (!cpu.label[i]) continue;
      surface++;
      worst = Math.max(worst, Math.abs(gpu.dist[i] - cpu.dist[i]));
    }
    assert.ok(surface > 0.1 * w * h, `表面像素 ${surface}`);
    assert.ok(differ <= 0.02 * w * h, `部件号不同的像素 ${differ}`);
    assert.ok(worst <= 0.01, `距离差 ${worst}`);
  });

  await t.test('整条命令端到端：程序化后端出贴图', async t2 => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paint-e2e-'));
    t2.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const model = path.join(dir, 'cube.glb'), out = path.join(dir, 'run');
    fs.writeFileSync(model, cubeGlb());
    let stdout = '', stderr = '';
    const io = {
      stdout: new Writable({ write(chunk, enc, done) { stdout += chunk; done(); } }),
      stderr: new Writable({ write(chunk, enc, done) { stderr += chunk; done(); } }),
      env: process.env, signals: false, setExitCode: false,
    };
    const code = await runCli(command, [model, '--backend', 'procedural', '--views', '8', '--view-size', '64', '--atlas-size', '64',
      '--seed', '1', '--gpu', 'any', '--out', out, '--json'], io);
    assert.equal(code, 0, stderr);
    const { data } = JSON.parse(stdout);
    assert.ok(data.coverage >= 0.95, `覆盖率 ${data.coverage}`);
    const guide = buildAtlasGuide(mesh, { size: 64 }).pages[0];
    const truth = proceduralPaint(guide, { seed: 1, cell: meshBounds(mesh).diag / 128 });
    const atlas = decodePng(fs.readFileSync(path.join(out, 'atlas.png')));
    let sum = 0, count = 0;
    for (let p = 0; p < guide.label.length; p++) {
      if (!guide.label[p]) continue;
      count++;
      for (let c = 0; c < 3; c++) sum += Math.abs(atlas.data[4 * p + c] - truth[4 * p + c]);
    }
    assert.ok(sum / (3 * count) < 8, `平均误差 ${sum / (3 * count)}`);
  });
});
