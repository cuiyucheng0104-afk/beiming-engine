// 光路通道对拍（lightpaths.mjs）的测试。纯逻辑部分任何机器都跑。端到端部分用一个自己构造的小参考目录把工具跑通：场景包是一块哑光的
// 背板、一块带高光的板、一块自发光的板加一盏矩形面光，「参考包」由核心自己换一组种子出（不是标准答案机的，只验工具的读法、门与负对照）。
// 没有编好的渲染程序又没设 BEIMING_CHASSIS_E2E=1 就跳过；负对照要另编两份渲染程序，只在 BEIMING_CHASSIS_E2E=1 时跑。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { writeExr } from '../../../verify/exr/exr.mjs';
import { hdrFlip } from '../../../verify/hdrflip.mjs';
import { LIGHT_PATHS } from '../caps.mjs';
import { OUT, PRESETS, buildRenderer, sourceKey } from './build.mjs';
import { SEEDS } from './level3.mjs';
import { renderPasses } from './level4.mjs';
import { COLORS, NEGATIVES, composition, lightPathGates, lightPathPoints, readLightPathRef, runLightPaths } from './lightpaths.mjs';
import { IDENTITY, movingPack, translate, writePack } from './scenepack.mjs';

const E2E = process.env.BEIMING_CHASSIS_E2E === '1';
const tmp = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('取值点：只收参考包清单带光路通道的，按（场景包, 帧）归组，八层都要验；缺层、参考包清单不在的记漏判；同一组指向不同参考包时拒收', async (t) => {
  const root = tmp(t, 'lightpaths-cov-');
  const ref = (address, channels) => { fs.mkdirSync(path.join(root, 'refs', address), { recursive: true }); fs.writeFileSync(path.join(root, 'refs', address, 'ref.json'), JSON.stringify({ channels })); };
  ref('a', ['color', ...LIGHT_PATHS, 'lightgroup:key']);
  ref('b', ['color', 'lightgroup:key']);
  ref('part', ['color', 'diffuseDirect', 'emission']);
  const pt = (id, pack, frame, r) => ({ id, params: {}, scenePackDir: `scene-packs/${pack}`, frame, size: [8, 4], ref: r });
  const write = (points) => fs.writeFileSync(path.join(root, 'coverage.json'), JSON.stringify({ points }));
  write([pt('lp/1', 'h', 0, 'a'), pt('lp/2', 'h', 0, 'a'), pt('l4/x', 'p', 0, 'b'), pt('lp/3', 'q', 2, 'gone'), pt('lp/4', 'r', 0, 'part')]);
  const got = lightPathPoints(root);
  assert.deepEqual(got.points.map((g) => [g.pack, g.frame, g.ref, g.ids, g.channels]), [['h', 0, 'a', ['lp/1', 'lp/2'], LIGHT_PATHS]]);
  assert.deepEqual(got.missing, [
    { pack: 'q', frame: 2, reason: '参考包清单 refs/gone/ref.json 不在' },
    { pack: 'r', frame: 0, reason: '参考包 refs/part 缺光路通道：diffuseIndirect、glossyDirect、glossyIndirect、transmissionDirect、transmissionIndirect、environment' },
  ]);
  write([pt('lp/1', 'h', 0, 'a'), pt('lp/5', 'h', 1, 'b')]);
  assert.deepEqual(lightPathPoints(root).missing, [{ pack: 'h', frame: 1, reason: `参考包 refs/b 缺光路通道：${LIGHT_PATHS.join('、')}` }], '同一包另一帧退化成只剩 color 也记漏判');
  write([pt('l4/x', 'p', 0, 'b')]);
  assert.deepEqual(lightPathPoints(root).missing, [{ pack: null, frame: null, reason: '根目录里没有一个带光路通道的取值点' }]);
  const empty = await runLightPaths({ root, negative: false });
  assert.deepEqual([empty.ok, empty.rows.length, empty.missing.length], [false, 0, 1], '没有可验点时照样出报告、不算过');
  ref('c', ['color', ...LIGHT_PATHS]);
  write([pt('lp/1', 'h', 0, 'a'), pt('lp/2', 'h', 0, 'c')]);
  assert.throws(() => lightPathPoints(root), /指向不同的参考包/);
});

test('取值点：没有 coverage.json 时从 jobs.json 与 refs-results.jsonl 读，结果表同一包同一帧取最后一行；没有结果的记漏判', (t) => {
  const root = tmp(t, 'lightpaths-jobs-');
  const ref = (address, channels) => { fs.mkdirSync(path.join(root, 'refs', address), { recursive: true }); fs.writeFileSync(path.join(root, 'refs', address, 'ref.json'), JSON.stringify({ channels })); };
  ref('a', ['color', 'diffuseDirect']);
  ref('b', ['color', ...LIGHT_PATHS]);
  assert.throws(() => lightPathPoints(root), /没有 coverage.json/);
  fs.writeFileSync(path.join(root, 'jobs.json'), JSON.stringify([
    { pack: 'h', frame: 0, size: [8, 4], points: [{ id: 'lp/1', params: {} }] },
    { pack: 'q', frame: 0, size: [8, 4], points: [{ id: 'lp/2', params: {} }] },
    { pack: 'old', frame: 0, size: [8, 4], points: [{ id: 'lp/3', params: {} }] },
  ]));
  ref('colorOnly', ['color']);
  fs.writeFileSync(path.join(root, 'refs-results.jsonl'), ['{"pack":"h","frame":0,"address":"a"}', '{"pack":"h","frame":0,"address":"b"}', '{"pack":"old","frame":0,"address":"colorOnly"}', ''].join('\n'));
  const got = lightPathPoints(root);
  assert.deepEqual(got.points.map((g) => [g.pack, g.frame, g.size, g.ref, g.ids, g.channels]), [['h', 0, [8, 4], 'b', ['lp/1'], LIGHT_PATHS]]);
  assert.deepEqual(got.missing, [
    { pack: 'q', frame: 0, reason: 'refs-results.jsonl 里没有这一包这一帧的结果' },
    { pack: 'old', frame: 0, reason: `参考包 refs/colorOnly 缺光路通道：${LIGHT_PATHS.join('、')}` },
  ]);
});

test('口径差：三类（直接 + 间接）× 表面颜色 + 自发光 + 背景对 color；缺一层是 null', () => {
  const v = (...x) => Float32Array.from(x);
  const layers = {
    diffuseDirect: v(1, 2, 0), diffuseIndirect: v(1, 0, 0), diffuseColor: v(0.5, 0.5, 0),
    glossyDirect: v(4, 0, 0), glossyIndirect: v(0, 0, 0), glossyColor: v(0.25, 0, 0),
    transmissionDirect: v(0, 0, 0), transmissionIndirect: v(0, 0, 0), transmissionColor: v(0, 0, 0),
    emission: v(0, 0, 3), environment: v(0, 1, 0), color: v(2, 2, 3),
  };
  assert.deepEqual(composition(layers), { rel: 0, meanAbsOverMean: 0 });
  layers.color = v(2, 2, 2);
  const c = composition(layers);
  assert.ok(Math.abs(c.rel - 1 / 6) < 1e-12 && Math.abs(c.meanAbsOverMean - 1 / 6) < 1e-12, JSON.stringify(c));
  delete layers.glossyColor;
  assert.equal(composition(layers), null);
});

test('全黑的一层：参考包全黑时不过门，核心也全黑才算过；负对照的注入在源码里各恰好一处', () => {
  const zeros = () => new Float32Array(3 * 8 * 8);
  const seeds = SEEDS.map(zeros), cores = SEEDS.map(zeros);
  assert.equal(lightPathGates(8, 8, cores, seeds, {}).ok, true);
  assert.equal(lightPathGates(8, 8, cores, seeds, {}).floor.status, 'black');
  cores[3][5] = 1e-3;
  assert.equal(lightPathGates(8, 8, cores, seeds, {}).ok, false);
  assert.equal(NEGATIVES.length, 2);
  for (const n of NEGATIVES) for (const i of n.inject) assert.equal(fs.readFileSync(path.join(OUT, '..', '..', 'beiming', 'sources', 'core', i.file), 'utf8').split(i.from).length, 2, `${n.name}：${i.file} 里要恰好有一处「${i.from}」`);
});

test('参考包读法：收敛图与种子里缺清单列的光路通道就报错，三层表面颜色没有不算错', (t) => {
  const root = tmp(t, 'lightpaths-ref-');
  const dir = path.join(root, 'refs', 'r');
  fs.mkdirSync(dir, { recursive: true });
  const plane = () => new Float32Array(4);
  const exr = (names) => writeExr({ width: 2, height: 2, compression: 0, channels: Object.fromEntries(names.flatMap((n) => ['R', 'G', 'B'].map((k) => [`${n}.${k}`, plane()]))) });
  fs.writeFileSync(path.join(dir, 'ref.json'), JSON.stringify({ channels: ['color', 'diffuseDirect'], files: ['seed00.exr', 'converged.exr'] }));
  fs.writeFileSync(path.join(dir, 'seed00.exr'), exr(['color', 'diffuseDirect']));
  fs.writeFileSync(path.join(dir, 'converged.exr'), exr(['color', 'diffuseDirect', ...COLORS]));
  const r = readLightPathRef(root, 'r');
  assert.deepEqual(Object.keys(r.seeds[0].layers), ['color', 'diffuseDirect']);
  assert.deepEqual(Object.keys(r.converged.layers), ['color', 'diffuseDirect', ...COLORS]);
  fs.writeFileSync(path.join(dir, 'seed00.exr'), exr(['color']));
  assert.throws(() => readLightPathRef(root, 'r'), /没有 diffuseDirect 这一层/);
});

// ------------------------------------------------------------------------------------------------ 端到端

/** 自己构造的场景包：z = -1 的哑光背板（四周露出背景）、z = 0 的高光板与自发光板，板前 2 m 一盏矩形面光 */
function lightPathsScenePack() {
  const quad = (name, x0, y0, x1, y1, z) => ({ name, positions: [x0, y0, z, x1, y0, z, x1, y1, z, x0, y1, z], normals: Array(4).fill([0, 0, 1]).flat(), indices: [0, 1, 2, 0, 2, 3] });
  const meshes = [quad('back', -1, -0.8, 1, 0.8, -1), quad('glossy', -0.7, -0.5, 0.2, 0.4, 0), quad('glow', 0.4, -0.2, 0.7, 0.2, 0)];
  const manifest = {
    format: 'scene-pack/0.1', id: 'pack:chassis-lightpaths@1', units: { meter: 1, up: 'Y', hand: 'right' },
    geometry: { file: 'geometry.glb', meshes: meshes.map((m) => ({ name: m.name, tris: 2, attrs: ['position', 'cornerNormal'] })) },
    instances: { file: 'instances.u32', shape: [3, 4], names: ['back', 'glossy', 'glow'], class: ['part', 'part', 'part'] },
    materials: [
      { name: 'matte', closure: 'surface', params: { baseColor: [0.6, 0.5, 0.4], metallic: 0, roughness: 1 } },
      { name: 'glossy', closure: 'surface', params: { baseColor: [0.2, 0.3, 0.8], metallic: 0, roughness: 0.25 } },
      { name: 'glow', closure: 'surface', params: { baseColor: [0.1, 0.1, 0.1], metallic: 0, roughness: 1, emissionColor: [1, 0.6, 0.3], emissionStrength: 4 } },
    ],
    lights: [{ name: 'key', type: 'area-rect', size: [1, 1], watts: 30, color: [1, 1, 1], visibleToCamera: false }],
    world: { color: [0.2, 0.25, 0.3], visibleToCamera: true },
    camera: { type: 'persp', near: 0.05, far: 50 },
    frames: {
      count: 1,
      instances: { file: 'frames/instances.f32', shape: [1, 3, 16], fields: ['mat16'] },
      camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
      lights: { file: 'frames/lights.f32', shape: [1, 1, 16], fields: ['mat16'] },
    },
    source: { exporter: 'chassis/lightpaths@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
  };
  return { manifest, meshes, rows: [[0, 0, 1, 0], [1, 1, 2, 0], [2, 2, 3, 0]], tables: { instances: [...IDENTITY, ...IDENTITY, ...IDENTITY], camera: [...translate(0, 0, 3), 0.6], lights: translate(0, 0, 2) } };
}

/** 参考目录：核心换一组种子（1000 起）出 16 个种子与一张 16 倍采样的「收敛图」，照参考包的写法写成 EXR */
function selfReference(bin, root, { size, spp }) {
  const pack = 'lp-self', address = 'self';
  writePack(path.join(root, 'scene-packs', pack), lightPathsScenePack());
  const [w, h] = size, n = w * h, override = { energyCompensation: 1, maxBounces: 8, maxDiffuseBounces: 8, maxGlossyBounces: 8, maxTransmissionBounces: 8 };
  const exr = (layers) => writeExr({
    width: w, height: h, compression: 0,
    channels: Object.fromEntries(Object.entries(layers).filter(([k]) => k === 'color' || LIGHT_PATHS.includes(k) || COLORS.includes(k)).flatMap(([k, v]) => ['R', 'G', 'B'].map((c, j) => [`${k}.${c}`, Float32Array.from({ length: n }, (_, i) => v[3 * i + j])]))),
  });
  const render = (seed, s) => renderPasses(bin, path.join(root, 'scene-packs', pack), { frame: 0, size, spp: s, seed, override, args: ['--light-paths'] }).layers;
  const dir = path.join(root, 'refs', address);
  fs.mkdirSync(dir, { recursive: true });
  const seeds = SEEDS.map((k) => render(1000 + k, spp));
  const files = seeds.map((l, k) => { const f = `seed${String(k).padStart(2, '0')}.exr`; fs.writeFileSync(path.join(dir, f), exr(l)); return f; });
  fs.writeFileSync(path.join(dir, 'converged.exr'), exr(render(999, spp * 16)));
  const floor = hdrFlip({ width: w, height: h, data: seeds[0].color, channels: 3 }, { width: w, height: h, data: seeds[1].color, channels: 3 }).value;
  fs.writeFileSync(path.join(dir, 'ref.json'), JSON.stringify({
    format: 'ref-pack/0.1', ref: `oracle/${pack}/f0000/physical/self`, samples: spp, channels: ['color', ...LIGHT_PATHS], files: [...files, 'converged.exr'],
    floor: { rerunBitExact: true, seedVsSeedPsnr: 40, seedVsSeedFlipMean: floor }, bounces: { max: 7, diffuse: 7, glossy: 7, transmission: 7 },
  }));
  fs.writeFileSync(path.join(root, 'coverage.json'), JSON.stringify({ points: [{ id: 'lp/self', params: {}, scenePackDir: `scene-packs/${pack}`, frame: 0, size, ref: address }] }));
}

const built = () => fs.existsSync(path.join(OUT, 'bin', `core-render-${sourceKey([])}${process.platform === 'win32' ? '.exe' : ''}`));

test('端到端：自己构造的参考目录，八个光路通道两道门都过、两侧口径差在 1e-5 以内；负对照（BEIMING_CHASSIS_E2E=1 时）都判不过', { timeout: 3_600_000 }, async (t) => {
  if (!E2E && !built()) { t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）'); return; }
  const root = tmp(t, 'lightpaths-self-');
  let rep;
  try {
    selfReference(buildRenderer().bin, root, { size: [64, 48], spp: 64 });
    rep = await runLightPaths({ root, negative: E2E, log: (s) => t.diagnostic(s) });
  } catch (e) {
    if (e.missing && !E2E) { t.skip(`缺：${e.missing}`); return; }
    throw e;
  }
  const [row] = rep.rows;
  assert.deepEqual(rep.missing, []);
  for (const c of row.channels) t.diagnostic(`${c.name}: ${c.floor.status} ${c.floor.value.toExponential(2)}/${c.floor.threshold?.toExponential(2)} Welch ${c.welch?.pass}`);
  assert.deepEqual(row.channels.map((c) => c.name), LIGHT_PATHS);
  assert.ok(row.ok, '核心对自己换种子出的参考目录，光路通道两道门有不过的');
  assert.deepEqual(row.channels.filter((c) => c.floor.status === 'black').map((c) => c.name), ['transmissionDirect', 'transmissionIndirect'], '移植的闭包不透射：只有透射两层全黑');
  assert.ok(row.composition.core.rel < 1e-5 && row.composition.oracle.rel < 1e-5, JSON.stringify(row.composition));
  for (const n of rep.negatives) assert.ok(n.caught, `负对照 ${n.name} 判不出`);
  if (E2E) assert.equal(rep.negatives.length, NEGATIVES.length);
});

test('端到端：一趟合流派发，带不带光路通道的颜色、辅助层与灯组逐位相同（含夹取滤波与快门，硬件与软件求交）', { timeout: 600_000 }, async (t) => {
  if (!E2E && !built()) { t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）'); return; }
  const bin = buildRenderer().bin;
  const root = tmp(t, 'lightpaths-single-pass-');
  const staticDir = path.join(root, 'pack-static');
  const movingDir = path.join(root, 'pack-moving');
  writePack(staticDir, lightPathsScenePack());
  writePack(movingDir, movingPack({ count: 3, board: (k) => translate(k * 0.4, 0, 0), camera: () => translate(0, 0, 3) }));

  const rgbaToRgb = (buf) => {
    const f = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    const n = f.length / 4;
    const out = Buffer.allocUnsafe(n * 3 * 4);
    const o = new Float32Array(out.buffer, out.byteOffset, n * 3);
    for (let i = 0; i < n; i++) { o[3 * i] = f[4 * i]; o[3 * i + 1] = f[4 * i + 1]; o[3 * i + 2] = f[4 * i + 2]; }
    return out;
  };
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

  const cases = [
    { name: 'static', pack: staticDir, width: 64, height: 48, spp: 16, opts: {} },
    { name: 'clamp-filter', pack: staticDir, width: 64, height: 48, spp: 16, opts: { clampDirect: 4.0, clampIndirect: 2.0, pixelFilter: 'blackman-harris', filterWidth: 1.5 } },
    { name: 'shutter', pack: movingDir, width: 64, height: 36, spp: 12, opts: { shutterAngle: 180, shutterSamples: 4 } },
  ];

  for (const mode of ['default', 'swrt']) {
    const env = { ...process.env };
    if (mode === 'swrt') env.THREERT_HWRT = '0';
    else delete env.THREERT_HWRT;
    const child = spawn(bin, ['serve', '--presets', PRESETS], { stdio: ['pipe', 'pipe', 'inherit'], env });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    let id = 1;
    try {
      const ready = JSON.parse((await lines.next()).value);
      assert.equal(ready.ready, true);
      const runJob = async (body) => {
        child.stdin.write(`${JSON.stringify({ id: id++, op: 'render-pack', frame: 0, seed: 7, denoise: false, ...body })}\n`);
        const res = JSON.parse((await lines.next()).value);
        if (!res.ok) throw new Error(JSON.stringify(res));
        return res.stats.timings_ms;
      };
      for (const c of cases) {
        const dPlain = path.join(root, `${mode}-${c.name}-plain`);
        const dAux = path.join(root, `${mode}-${c.name}-aux`);
        const dLp = path.join(root, `${mode}-${c.name}-lp`);
        for (const d of [dPlain, dAux, dLp]) fs.mkdirSync(d, { recursive: true });
        const hdrPlain = path.join(dPlain, 'color.f32');
        await runJob({ pack: c.pack, width: c.width, height: c.height, spp: c.spp, out: path.join(dPlain, 'o.png'), hdr: hdrPlain, ...c.opts });
        const tAux = await runJob({ pack: c.pack, width: c.width, height: c.height, spp: c.spp, out: path.join(dAux, 'o.png'), passes: dAux, ...c.opts });
        const tLp = await runJob({ pack: c.pack, width: c.width, height: c.height, spp: c.spp, out: path.join(dLp, 'o.png'), passes: dLp, lightPaths: true, ...c.opts });

        assert.equal(tLp.submits, tAux.submits, `${mode}/${c.name}：开光路通道多跑了 GPU 提交（${tLp.submits} vs ${tAux.submits}）`);
        assert.equal(tLp.syncs, tAux.syncs, `${mode}/${c.name}：开光路通道多跑了 GPU 同步（${tLp.syncs} vs ${tAux.syncs}）`);

        const cPlain = fs.readFileSync(hdrPlain);
        const cAuxRaw = fs.readFileSync(path.join(dAux, 'color.f32'));
        const cLpRaw = fs.readFileSync(path.join(dLp, 'color.f32'));
        assert.equal(sha(rgbaToRgb(cAuxRaw)), sha(cPlain), `${mode}/${c.name}：aux 与 plain 颜色不一致`);
        assert.equal(sha(rgbaToRgb(cLpRaw)), sha(cPlain), `${mode}/${c.name}：lightPaths 与 plain 颜色不一致`);
        assert.equal(Buffer.compare(cLpRaw, cAuxRaw), 0, `${mode}/${c.name}：lightPaths 与 aux 的 color.f32 有字节差异`);

        for (const f of fs.readdirSync(dAux).filter((x) => x.endsWith('.f32') || x.endsWith('.u32'))) {
          assert.equal(Buffer.compare(fs.readFileSync(path.join(dLp, f)), fs.readFileSync(path.join(dAux, f))), 0, `${mode}/${c.name}：公共层 ${f} 有字节差异`);
        }

        const layers = {};
        for (const k of ['color', ...LIGHT_PATHS, ...COLORS]) {
          const raw = fs.readFileSync(path.join(dLp, `${k}.f32`));
          const buf = k === 'color' ? rgbaToRgb(raw) : raw;
          layers[k] = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
        }
        const comp = composition(layers);
        assert.ok(comp && comp.rel < 1e-5, `${mode}/${c.name}：光路能量守恒超限 ${JSON.stringify(comp)}`);
      }
    } finally {
      child.stdin.end();
      await new Promise((ok) => child.on('close', ok));
    }
  }
});
