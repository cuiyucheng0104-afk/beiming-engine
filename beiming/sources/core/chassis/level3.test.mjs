// 对拍阶梯第 3 级（level3.mjs）的测试。纯逻辑部分任何机器都跑；端到端部分要参考包（标准答案机的产物，不在仓库里）
// 与编好的渲染程序：BEIMING_CORE_LADDER_ROOT 指参考包根目录，没设、或没有编好的程序又没设 BEIMING_CHASSIS_E2E=1，就跳过。
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { THRESHOLDS } from '../../../verify/floorgate.mjs';
import { OUT, PRESETS, buildRenderer, sourceKey } from './build.mjs';
import { ENV_NEGATIVE, MATCH, NEGATIVE, SEEDS, ballReadings, level3Packs, runLevel3 } from './level3.mjs';
import { IDENTITY, translate, writePack } from './scenepack.mjs';

const ROOT = process.env.BEIMING_CORE_LADDER_ROOT;
const E2E = process.env.BEIMING_CHASSIS_E2E === '1';

test('设置：每边种子数照阈值文件；对上 Cycles 开能量补偿、弹射上限照参考包；负对照关能量补偿', () => {
  assert.equal(SEEDS.length, THRESHOLDS.welch.seeds);
  assert.deepEqual(MATCH({ bounces: { max: 8, diffuse: 4, glossy: 4, transmission: 8 } }), { energyCompensation: 1, maxBounces: 9, maxDiffuseBounces: 5, maxGlossyBounces: 5, maxTransmissionBounces: 9 });
  assert.deepEqual(MATCH({ bounces: { max: 8, diffuse: 4, glossy: 4, transmission: 8, transparent: 12 } }), { energyCompensation: 1, maxBounces: 9, maxDiffuseBounces: 5, maxGlossyBounces: 5, maxTransmissionBounces: 9, maxTransparentBounces: 12 });
  assert.deepEqual(NEGATIVE.override, { energyCompensation: 0 });
  // 环境那条负对照的注入在内核源码里恰好有一处
  for (const i of ENV_NEGATIVE.inject) assert.equal(fs.readFileSync(path.join(OUT, '..', '..', 'beiming', 'sources', 'core', i.file), 'utf8').split(i.from).length, 2, i.from);
});

test('覆盖表：只取第 3 级，按场景包归组；同一包指向不同参考包时拒收', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'level3-cov-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pt = (id, pack, entity, ref = 'sha256:a') => ({ id, entity, params: { x: id }, scenePackDir: `scene-packs/${pack}`, frame: 0, size: [8, 4], ref });
  const write = (points) => fs.writeFileSync(path.join(root, 'coverage.json'), JSON.stringify({ points }));
  write([pt('l3/a/1', 'p1', 'b1'), pt('l3/a/2', 'p1', 'b2'), pt('l3/b/1', 'p2', 'c1', 'sha256:b'), pt('l4/x', 'p3', 'd1')]);
  const g = level3Packs(root);
  assert.deepEqual(g.map((x) => [x.pack, x.ref, x.balls.map((b) => b.entity)]), [['p1', 'sha256:a', ['b1', 'b2']], ['p2', 'sha256:b', ['c1']]]);
  write([pt('l3/a/1', 'p1', 'b1'), pt('l3/a/2', 'p1', 'b2', 'sha256:z')]);
  assert.throws(() => level3Packs(root), /指向不同的参考包/);
  fs.rmSync(path.join(root, 'coverage.json'));
  assert.throws(() => level3Packs(root), (e) => e.missing && /coverage\.json/.test(e.message));
});

test('逐球读数：按物体编号、只取覆盖率为 1 的像素；相对差与标准误照核心种子间的散布算', () => {
  // 2×2 的图：编号 1 占左两格（右下那格覆盖率 0.5 不算），编号 2 占右上
  const w = 2, h = 2;
  const id = Uint32Array.from([1, 2, 1, 1]), coverage = Float32Array.from([1, 1, 1, 0.5]);
  const gray = (vals) => Float32Array.from(vals.flatMap((v) => [v, v, v]));
  const converged = { w, h, id, coverage, rgb: gray([1, 4, 1, 100]) };
  const cores = [gray([1.1, 4, 1.1, 0]), gray([0.9, 4, 0.9, 0])];
  const [a, b] = ballReadings(['ball_a', 'ball_b'], [{ entity: 'ball_a' }, { entity: 'ball_b' }], { converged }, cores);
  assert.equal(a.pixels, 2);
  assert.ok(Math.abs(a.core - 1) < 1e-6 && Math.abs(a.rel) < 1e-6);
  assert.ok(Math.abs(Math.abs(a.z) - 0) < 1e-3);
  assert.equal(b.pixels, 1);
  assert.equal(b.rel, 0);
  assert.throws(() => ballReadings(['ball_a'], [{ entity: 'nope' }], { converged }, cores), /一个整像素都没有/);
});

const built = () => fs.existsSync(path.join(OUT, 'bin', `core-render-${sourceKey([])}${process.platform === 'win32' ? '.exe' : ''}`));

test('端到端：第 3 级六包过两道门，负对照判得出', { timeout: 7_200_000 }, async (t) => {
  if (!ROOT) { t.skip('没设 BEIMING_CORE_LADDER_ROOT（参考包由标准答案机出，不在仓库里）'); return; }
  // 不设 E2E、又没有编好的程序时不在这里现编（CI 上从头编要好几分钟，编完才发现没有显卡）
  if (!E2E && !built()) { t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）'); return; }
  let rep;
  try {
    rep = await runLevel3({ root: ROOT, log: (s) => t.diagnostic(s) });
  } catch (e) {
    if (e.missing && !E2E) { t.skip(`缺：${e.missing}`); return; }
    throw e;
  }
  t.diagnostic(`显卡：${rep.adapter}`);
  assert.equal(rep.rows.length, 6);
  for (const r of rep.rows) {
    t.diagnostic(`${r.pack}: HDR-FLIP ${r.floor.value}（门 ${r.floor.threshold}），Welch ${r.welch.significantRatio}`);
    assert.equal(r.floor.status, 'pass', `${r.pack} 的 HDR-FLIP ${r.floor.value} 超过门 ${r.floor.threshold}`);
    assert.ok(r.welch.pass, `${r.pack} 的 Welch 显著比例 ${r.welch.significantRatio}、p 值直方图${r.welch.flat ? '平' : '不平'}`);
  }
  assert.ok(rep.negative?.caught, '负对照（关能量补偿）两道门都过了，门判不出来');
  assert.ok(rep.envNegative?.caught, '负对照（常量世界开回环境的光源采样）两道门都过了，门判不出来');
  assert.ok(rep.ok);
});

test('端到端：Add(Emission, Transparent) 透明底 RGB/Alpha 与透明弹射触顶进入散射均质体积', { timeout: 600_000 }, (t) => {
  if (!E2E && !built()) { t.skip('没有编好的渲染程序（设 BEIMING_CHASSIS_E2E=1 现编）'); return; }
  const bin = E2E ? buildRenderer().bin : path.join(OUT, 'bin', `core-render-${sourceKey([])}${process.platform === 'win32' ? '.exe' : ''}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'level3-trans-vol-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const quad = (name, hw, hh, z) => ({
    name,
    positions: [-hw, -hh, z, hw, -hh, z, hw, hh, z, -hw, hh, z],
    normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
    indices: [0, 1, 2, 0, 2, 3],
  });
  const box = (name, hx, hy, hz) => {
    const faces = [
      [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
      [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
      [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
      [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
      [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
      [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
    ];
    const positions = [], normals = [], indices = [];
    for (const [n, vs] of faces) {
      const b = positions.length / 3;
      for (const v of vs) { positions.push(...v); normals.push(...n); }
      indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    return { name, positions, normals, indices };
  };
  const renderRgba = (packDir, outDir, override, extra = [], spp = 32) => {
    const r = spawnSync(bin, [
      'render-pack', packDir, '--frame', '0', '--width', '32', '--height', '32', '--spp', String(spp), '--seed', '1',
      '--presets', PRESETS, '--override', JSON.stringify({ native: override }), '--passes', outDir,
      '-o', path.join(outDir, 'out.png'), ...extra,
    ], { encoding: 'utf8', maxBuffer: 1 << 28 });
    if (r.status !== 0 && !E2E && /没有可用的|no suitable|adapter/i.test(r.stderr)) {
      t.skip('当前环境没有可用的 GPU 适配器');
      return null;
    }
    assert.equal(r.status, 0, r.stderr);
    const buf = fs.readFileSync(path.join(outDir, 'color.f32'));
    return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  };
  const statsRgba = (f) => {
    const n = f.length / 4;
    let r = 0, g = 0, b = 0, a = 0, aMin = Infinity, aMax = -Infinity;
    for (let i = 0; i < n; i++) {
      r += f[4 * i]; g += f[4 * i + 1]; b += f[4 * i + 2];
      const ai = f[4 * i + 3];
      a += ai;
      if (ai < aMin) aMin = ai;
      if (ai > aMax) aMax = ai;
    }
    return { avg: [r / n, g / n, b / n, a / n], aMin, aMax };
  };

  // 1. Add(Emission, Transparent) 在透明底上：同时保留前景自发光 RGB 与按透射率计算的 Alpha，且开 --light-paths 逐位一致
  const addDir = path.join(root, 'add-em-trans');
  const addMesh = quad('card', 4, 4, 0);
  writePack(addDir, {
    manifest: {
      format: 'scene-pack/0.1', id: 'pack:level3-add-em-trans@1', units: { meter: 1, up: 'Y', hand: 'right' },
      geometry: { file: 'geometry.glb', meshes: [{ name: addMesh.name, tris: 2, attrs: ['position', 'cornerNormal'] }] },
      instances: { file: 'instances.u32', shape: [1, 4], names: ['card'], class: ['part'] },
      materials: [{
        name: 'add_et', closure: 'graph', params: {},
        graph: {
          nodes: [
            { id: 'e', type: 'emission', inputs: { color: [0.8, 0.4, 0.2], strength: 2.0 } },
            { id: 't', type: 'transparent_bsdf', inputs: { color: [0.6, 0.3, 0.9] } },
            { id: 'a', type: 'add_closure', inputs: { shader1: { node: 'e', output: 'emission' }, shader2: { node: 't', output: 'bsdf' } } },
          ],
          outputs: { surface: { node: 'a', output: 'shader' } },
        },
      }],
      lights: [],
      world: { color: [0.2, 0.3, 0.4], visibleToCamera: false },
      camera: { type: 'persp', near: 0.05, far: 50 },
      frames: {
        count: 1,
        instances: { file: 'frames/instances.f32', shape: [1, 1, 16], fields: ['mat16'] },
        camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
        lights: { file: 'frames/lights.f32', shape: [1, 0, 16], fields: ['mat16'] },
      },
      source: { exporter: 'chassis/level3@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
    },
    meshes: [addMesh],
    rows: [[0, 0, 1, 0]],
    tables: { instances: IDENTITY, camera: [...translate(0, 0, 3), 0.25], lights: [] },
  });
  const baseOv = MATCH({ bounces: { max: 4, diffuse: 4, glossy: 4, transmission: 4, transparent: 4 } });
  const addStd = renderRgba(addDir, path.join(root, 'out-add-std'), baseOv);
  if (!addStd) return;
  const addLp = renderRgba(addDir, path.join(root, 'out-add-lp'), baseOv, ['--light-paths']);
  const [ar, ag, ab, aa] = statsRgba(addStd).avg;
  assert.ok(Math.abs(ar - 1.6) < 1e-4 && Math.abs(ag - 0.8) < 1e-4 && Math.abs(ab - 0.4) < 1e-4, `Add(Emission, Transparent) 前景自发光失配：${[ar, ag, ab]}`);
  assert.ok(Math.abs(aa - 0.4) < 1e-4, `Add(Emission, Transparent) 透明底 Alpha 失配：实测=${aa} 期望=0.4`);
  assert.ok(Buffer.from(addStd.buffer, addStd.byteOffset, addStd.byteLength).equals(Buffer.from(addLp.buffer, addLp.byteOffset, addLp.byteLength)), '--light-paths 与默认路径 RGBA 应 0 bit 逐位一致');

  // 2. 透明弹射预算触顶（maxTransparentBounces=1）进入散射均质体积（对齐 Cycles shade_volume.h:1738 与 shade_surface.h:873）：
  //    2a. 同体透明+散射自发光体积盒：=1 仅保留解析自发光并跳过散射；=2 开启散射且穿透背面到达透明底
  const boxDir = path.join(root, 'trans-vol-box');
  const cloudMesh = box('cloud', 3, 3, 0.5);
  writePack(boxDir, {
    manifest: {
      format: 'scene-pack/0.1', id: 'pack:level3-trans-vol-box@1', units: { meter: 1, up: 'Y', hand: 'right' },
      geometry: { file: 'geometry.glb', meshes: [{ name: cloudMesh.name, tris: 12, attrs: ['position', 'cornerNormal'] }] },
      instances: { file: 'instances.u32', shape: [1, 4], names: ['cloud'], class: ['part'] },
      materials: [{
        name: 'tr_vol', closure: 'transparent', params: { color: [0.6, 0.6, 0.6] },
        volume: { homogeneous: true, kind: 'principled', color: [0.8, 0.8, 0.8], density: 0.5, anisotropy: 0.0, absorptionColor: [0.0, 0.0, 0.0], emissionStrength: 0.3, emissionColor: [0.4, 0.8, 0.2] },
      }],
      lights: [{ name: 'lamp', type: 'point', watts: 1500, color: [1, 1, 1], visibleToCamera: false }],
      world: { color: [0, 0, 0], visibleToCamera: false },
      camera: { type: 'persp', near: 0.05, far: 50 },
      frames: {
        count: 1,
        instances: { file: 'frames/instances.f32', shape: [1, 1, 16], fields: ['mat16'] },
        camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
        lights: { file: 'frames/lights.f32', shape: [1, 1, 16], fields: ['mat16'] },
      },
      source: { exporter: 'chassis/level3@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
    },
    meshes: [cloudMesh],
    rows: [[0, 0, 1, 0]],
    tables: { instances: translate(0, 0, -0.5), camera: [...translate(0, 0, 3), 0.03], lights: translate(0, 0.5, -0.5) },
  });
  const ov1 = MATCH({ bounces: { max: 4, diffuse: 4, glossy: 4, transmission: 4, transparent: 1 } });
  const ov2 = MATCH({ bounces: { max: 4, diffuse: 4, glossy: 4, transmission: 4, transparent: 2 } });
  const box1 = statsRgba(renderRgba(boxDir, path.join(root, 'out-box-cap1'), ov1, [], 4));
  const box2 = statsRgba(renderRgba(boxDir, path.join(root, 'out-box-cap2'), ov2, [], 32));
  const trVol = Math.exp(-0.5);
  const emFac = 0.6 * (1 - trVol) / 0.5;
  const expRgb = [0.12 * emFac, 0.24 * emFac, 0.06 * emFac];
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(box1.avg[c] - expRgb[c]) < 0.002, `透明+体积盒触顶段应仅留自发光[${c}]：实测=${box1.avg[c]} 理论=${expRgb[c]}`);
  }
  assert.ok(Math.abs(box1.avg[3] - 1) < 1e-4, `背面触顶终止 Alpha 应为 1：实测=${box1.avg[3]}`);
  assert.ok(box2.avg[0] > box1.avg[0] * 10, `对照组 maxTransparentBounces=2 应出现体积散射直接光：${box2.avg} vs ${box1.avg}`);
  assert.ok(Math.abs(box2.avg[3] - (1 - 0.36 * trVol)) < 0.04, `对照组 maxTransparentBounces=2 透明底 Alpha 失配：${box2.avg[3]}`);

  //    2b. 独立透明面后接 volume_only 盒：maxTransparentBounces=0 与 1 均在进栈前退出（全黑 + Alpha=1），=2 正常进出散射
  const voDir = path.join(root, 'trans-plane-vol-only');
  const planeMesh = quad('plane', 4, 4, 0);
  writePack(voDir, {
    manifest: {
      format: 'scene-pack/0.1', id: 'pack:level3-trans-vol-only@1', units: { meter: 1, up: 'Y', hand: 'right' },
      geometry: {
        file: 'geometry.glb',
        meshes: [
          { name: planeMesh.name, tris: 2, attrs: ['position', 'cornerNormal'] },
          { name: cloudMesh.name, tris: 12, attrs: ['position', 'cornerNormal'] },
        ],
      },
      instances: { file: 'instances.u32', shape: [2, 4], names: ['plane', 'cloud'], class: ['part', 'part'] },
      materials: [
        { name: 'trans', closure: 'transparent', params: { color: [0.6, 0.6, 0.6] } },
        {
          name: 'cloud_vol', closure: 'volume_only', params: {},
          volume: { homogeneous: true, kind: 'principled', color: [0.8, 0.8, 0.8], density: 0.5, anisotropy: 0.0, absorptionColor: [0.0, 0.0, 0.0], emissionStrength: 0.3, emissionColor: [0.4, 0.8, 0.2] },
        },
      ],
      lights: [{ name: 'lamp', type: 'point', watts: 1500, color: [1, 1, 1], visibleToCamera: false }],
      world: { color: [0, 0, 0], visibleToCamera: false },
      camera: { type: 'persp', near: 0.05, far: 50 },
      frames: {
        count: 1,
        instances: { file: 'frames/instances.f32', shape: [1, 2, 16], fields: ['mat16'] },
        camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
        lights: { file: 'frames/lights.f32', shape: [1, 1, 16], fields: ['mat16'] },
      },
      source: { exporter: 'chassis/level3@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
    },
    meshes: [planeMesh, cloudMesh],
    rows: [[0, 0, 1, 0], [1, 1, 2, 0]],
    tables: { instances: [...translate(0, 0, 1), ...translate(0, 0, -0.5)], camera: [...translate(0, 0, 3), 0.03], lights: translate(0, 0.5, -0.5) },
  });
  const ov0 = MATCH({ bounces: { max: 4, diffuse: 4, glossy: 4, transmission: 4, transparent: 0 } });
  for (const [tb, ov] of [[0, ov0], [1, ov1]]) {
    const vo = statsRgba(renderRgba(voDir, path.join(root, `out-vo-cap${tb}`), ov, [], 4));
    assert.ok(vo.avg[0] < 1e-6 && vo.avg[1] < 1e-6 && vo.avg[2] < 1e-6, `独立透明面+volume_only 在 maxTransparentBounces=${tb} 应进栈前终止全黑：${vo.avg}`);
    assert.ok(Math.abs(vo.avg[3] - 1) < 1e-4, `独立透明面+volume_only 在 maxTransparentBounces=${tb} 终止 Alpha 应为 1：${vo.avg[3]}`);
  }
  const vo2 = statsRgba(renderRgba(voDir, path.join(root, 'out-vo-cap2'), ov2, [], 32));
  assert.ok(vo2.avg[0] > 3, `独立透明面+volume_only 在 maxTransparentBounces=2 应正常进入散射：${vo2.avg}`);
  assert.ok(Math.abs(vo2.avg[3] - (1 - 0.6 * trVol)) < 0.04, `独立透明面+volume_only 在 maxTransparentBounces=2 透明底 Alpha 失配：${vo2.avg[3]}`);

  //    2c. 透明面入彩色世界散射体积（sigma_t=[0,0.5,0.5]、透明底）：=1 跳过面后散射并保留无衰减通道透射率（Alpha ≈ 0.8）
  const wvDir = path.join(root, 'trans-world-vol');
  writePack(wvDir, {
    manifest: {
      format: 'scene-pack/0.1', id: 'pack:level3-trans-world-vol@1', units: { meter: 1, up: 'Y', hand: 'right' },
      geometry: { file: 'geometry.glb', meshes: [{ name: planeMesh.name, tris: 2, attrs: ['position', 'cornerNormal'] }] },
      instances: { file: 'instances.u32', shape: [1, 4], names: ['plane'], class: ['part'] },
      materials: [{ name: 'trans', closure: 'transparent', params: { color: [0.6, 0.6, 0.6] } }],
      lights: [{ name: 'lamp', type: 'point', watts: 1500, color: [1, 1, 1], visibleToCamera: false }],
      world: {
        color: [0, 0, 0], visibleToCamera: false,
        volume: { homogeneous: true, kind: 'scatter', color: [0, 1, 1], density: 0.5, anisotropy: 0.0 },
      },
      camera: { type: 'persp', near: 0.05, far: 50 },
      frames: {
        count: 1,
        instances: { file: 'frames/instances.f32', shape: [1, 1, 16], fields: ['mat16'] },
        camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
        lights: { file: 'frames/lights.f32', shape: [1, 1, 16], fields: ['mat16'] },
      },
      source: { exporter: 'chassis/level3@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
    },
    meshes: [planeMesh],
    rows: [[0, 0, 1, 0]],
    tables: { instances: translate(0, 0, 2.9), camera: [...translate(0, 0, 3), 0.03], lights: translate(0, 0.5, 0) },
  });
  const ov4 = MATCH({ bounces: { max: 4, diffuse: 4, glossy: 4, transmission: 4, transparent: 4 } });
  const wv1 = statsRgba(renderRgba(wvDir, path.join(root, 'out-wv-cap1'), ov1, [], 32));
  const wv4 = statsRgba(renderRgba(wvDir, path.join(root, 'out-wv-cap4'), ov4, [], 32));
  assert.ok(wv4.avg[1] > wv1.avg[1] * 20, `透明面后世界散射体积在 maxTransparentBounces=1 须跳过散射：${wv1.avg} vs ${wv4.avg}`);
  assert.ok(Math.abs(wv1.avg[3] - 0.8) < 0.02, `透明面后彩色世界体积触顶时透明底 Alpha 失配（理论 0.8）：${wv1.avg[3]}`);

  // 3. 合法 6 槽薄壁场景包（ior=1.5、roughness=0.01、transmissionWeight=1、metallic=0 + 4 折射）经 pack-info 与 render-pack 全链放行
  const thin6Dir = path.join(root, 'thin-six-slots');
  writePack(thin6Dir, {
    manifest: {
      format: 'scene-pack/0.1', id: 'pack:level3-thin-six-slots@1', units: { meter: 1, up: 'Y', hand: 'right' },
      geometry: { file: 'geometry.glb', meshes: [{ name: addMesh.name, tris: 2, attrs: ['position', 'cornerNormal'] }] },
      instances: { file: 'instances.u32', shape: [1, 4], names: ['card'], class: ['part'] },
      materials: [{
        name: 'thin_six', closure: 'graph', params: {},
        graph: {
          nodes: [
            {
              id: 'p', type: 'principled_bsdf', distribution: 'multi_ggx', thinWall: true,
              inputs: {
                baseColor: [1, 1, 1], metallic: 0, roughness: 0.01, ior: 1.5,
                specularIorLevel: 0.5, specularTint: [1, 1, 1],
                anisotropic: 0, anisotropicRotation: 0, transmissionWeight: 1,
                emissionColor: [0, 0, 0], emissionStrength: 0,
              },
            },
            { id: 'r0', type: 'refraction_bsdf', distribution: 'ggx', inputs: { color: [1, 1, 1], roughness: 0.1, ior: 1.45 } },
            { id: 'r1', type: 'refraction_bsdf', distribution: 'ggx', inputs: { color: [1, 1, 1], roughness: 0.1, ior: 1.45 } },
            { id: 'r2', type: 'refraction_bsdf', distribution: 'ggx', inputs: { color: [1, 1, 1], roughness: 0.1, ior: 1.45 } },
            { id: 'r3', type: 'refraction_bsdf', distribution: 'ggx', inputs: { color: [1, 1, 1], roughness: 0.1, ior: 1.45 } },
            { id: 'a0', type: 'add_closure', inputs: { shader1: { node: 'p', output: 'bsdf' }, shader2: { node: 'r0', output: 'bsdf' } } },
            { id: 'a1', type: 'add_closure', inputs: { shader1: { node: 'a0', output: 'shader' }, shader2: { node: 'r1', output: 'bsdf' } } },
            { id: 'a2', type: 'add_closure', inputs: { shader1: { node: 'a1', output: 'shader' }, shader2: { node: 'r2', output: 'bsdf' } } },
            { id: 'a3', type: 'add_closure', inputs: { shader1: { node: 'a2', output: 'shader' }, shader2: { node: 'r3', output: 'bsdf' } } },
          ],
          outputs: { surface: { node: 'a3', output: 'shader' } },
        },
      }],
      lights: [],
      world: { color: [0.5, 0.5, 0.5], visibleToCamera: true },
      camera: { type: 'persp', near: 0.05, far: 50 },
      frames: {
        count: 1,
        instances: { file: 'frames/instances.f32', shape: [1, 1, 16], fields: ['mat16'] },
        camera: { file: 'frames/camera.f32', shape: [1, 17], fields: ['mat16', 'fovY'] },
        lights: { file: 'frames/lights.f32', shape: [1, 0, 16], fields: ['mat16'] },
      },
      source: { exporter: 'chassis/level3@0.1', blender: '5.2.3', sha256: '0'.repeat(64) },
    },
    meshes: [addMesh],
    rows: [[0, 0, 1, 0]],
    tables: { instances: IDENTITY, camera: [...translate(0, 0, 3), 0.25], lights: [] },
  });
  const pi = spawnSync(bin, ['pack-info', thin6Dir, '--presets', PRESETS], { encoding: 'utf8', maxBuffer: 1 << 24 });
  assert.equal(pi.status, 0, pi.stderr);
  const thin6 = statsRgba(renderRgba(thin6Dir, path.join(root, 'out-thin6'), baseOv, [], 4));
  assert.ok(thin6.avg.every((v) => Number.isFinite(v)) && thin6.avg[0] > 0.1, `合法 6 槽薄壁场景包应正常出片：${thin6.avg}`);
});
