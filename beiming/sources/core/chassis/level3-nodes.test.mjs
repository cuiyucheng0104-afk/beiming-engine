import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { parseArgs } from '../../../kernel/cli.mjs';
import { writeExr } from '../../../verify/exr/exr.mjs';
import caps from '../node-caps.json' with { type: 'json' };
import { command, indexNodeSweeps, judgePack, measuredNodeFloor, nodeNegative, nodePacks, nodeRefDirectory, nodeSweepSpecs, referenceImage, runLevel3, SEEDS } from './level3.mjs';

const script = fileURLToPath(new URL('./level3.mjs', import.meta.url));
const generator = fileURLToPath(new URL('../../blender/gen_l3_nodes.py', import.meta.url));
const pythonCmd = () => {
  const env = process.env.BEIMING_PYTHON || process.env.BEIMING_PY || process.env.PYTHON;
  if (env) return [env, []];
  const tries = process.platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  return tries.find(([cmd, pre]) => spawnSync(cmd, [...pre, '--version'], { encoding: 'utf8' }).status === 0) ?? tries[0];
};
const specs = nodeSweepSpecs();
const hash = data => createHash('sha256').update(data).digest('hex');
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sceneFiles = ['frames/camera.f32', 'frames/instances.f32', 'frames/lights.f32', 'geometry.glb', 'instances.u32', 'pack.json'];
const files = [...SEEDS.map(i => `seed${String(i).padStart(2, '0')}.exr`), 'converged.exr'];
const addressOf = (dir, list) => 'sha256:' + hash([...list].sort().map(f => hash(fs.readFileSync(path.join(dir, f))) + '  ' + f + '\n').join(''));

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-sweep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function testScene(root, spec, duplicateMaterials = false) {
  const dir = path.join(root, 'scene-packs', spec.id);
  fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  const names = spec.balls.map(b => b.entity);
  const originals = { math: 'add', map_range: 1.4, vector_math: [2, 3, 4], rgb_ramp: [[0, 0], [.5, 1], [1, 0]], mapping: [1, 1, 1],
    noise_texture: true, wave_texture: 'tri', voronoi_texture: 'manhattan', bump: false, tangent: 'x', mix_closure: .35 };
  const materials = [];
  const inst = Buffer.alloc(16 * names.length);
  for (let i = 0; i < names.length; i++) {
    const graph = { nodes: spec.nodes.map(type => ({ id: type, type, inputs: duplicateMaterials ? {} : { sweepIndex: i } })) };
    const { node, field } = spec.mutation, target = graph.nodes.find(n => n.type === node);
    if (node === 'vector_math') target.operation = 'multiply';
    const parent = field.startsWith('inputs.') ? target.inputs : target;
    parent[field.split('.').at(-1)] = originals[node];
    materials.push({ name: `material_${i}`, graph });
    inst.writeUInt32LE(duplicateMaterials ? 0 : i, 16 * i + 4);
  }
  const scene = { id: spec.id, instances: { names }, materials };
  write(path.join(dir, 'pack.json'), scene);
  fs.writeFileSync(path.join(dir, 'instances.u32'), inst);
  for (const f of sceneFiles.slice(0, 4)) fs.writeFileSync(path.join(dir, f), spec.id);
  return dir;
}

function fixture(t, duplicateFirst = false) {
  const root = scratch(t);
  fs.mkdirSync(path.join(root, 'blends'));
  fs.mkdirSync(path.join(root, 'refs'));
  for (const [idx, spec] of specs.entries()) {
    const dir = testScene(root, spec, duplicateFirst && idx === 0), tmp = fs.mkdtempSync(path.join(root, 'ref-'));
    for (const file of files) fs.writeFileSync(path.join(tmp, file), file);
    write(path.join(tmp, 'ref.json'), { format: 'ref-pack/0.1', profile: 'physical', blender: '5.2.3', producer: 'oracle', pattern: 'blue-noise',
      scenePack: addressOf(dir, sceneFiles), converged: { samples: 4096 }, bounces: { max: 8, diffuse: 4, glossy: 4, transmission: 8 },
      samples: 256, seeds: SEEDS, files, clamp: { direct: 0, indirect: 0 }, denoised: false, adaptive: false, pixelFilter: 'box', filterGlossy: 0,
      floor: { rerunBitExact: true, seedVsSeedPsnr: 40, seedVsSeedFlipMean: .02 }, ext: { 'oracle.filterWidth': 1, 'oracle.emissionSampling': 'none' } });
    const address = addressOf(tmp, [...files, 'ref.json']);
    fs.renameSync(tmp, nodeRefDirectory(root, address));
    write(path.join(root, 'blends', spec.id + '.ref.json'), { address });
  }
  assert.deepEqual(indexNodeSweeps(root), { packs: 11, points: 99 });
  return root;
}

test('suite selection preserves the materials default, accepts balls alias, and rejects unknown suites', async t => {
  assert.equal(parseArgs(command, []).opts.suite, 'materials');
  for (const suite of ['materials', 'balls', 'nodes', 'all']) assert.equal(parseArgs(command, ['--suite', suite]).opts.suite, suite);
  assert.throws(() => parseArgs(command, ['--suite=unknown']), { code: 'usage.bad-value' });
  const empty = scratch(t);
  await assert.rejects(() => runLevel3({ root: empty, suite: 'balls' }), /coverage\.json/);
  await assert.rejects(() => runLevel3({ root: empty, suite: 'unknown' }), /未知/);
});

test('generator compiles, lists all packs, and detects drift in the supported catalog without Blender', t => {
  const root = scratch(t);
  const [py, pre] = pythonCmd();
  const python = (...args) => spawnSync(py, [...pre, ...args], { encoding: 'utf8', env: { ...process.env, PYTHONPYCACHEPREFIX: root, PYTHONUTF8: '1' } });
  assert.equal(python('-m', 'py_compile', generator).status, 0);
  assert.deepEqual(python(generator, '--list-packs').stdout.trim().split(/\r?\n/), specs.map(s => s.id));
  const declared = JSON.parse(python(generator, '--check-coverage').stdout);
  assert.deepEqual(declared.supportedNodes, Object.keys(caps.nodes).filter(k => caps.nodes[k].status === 'supported').sort());
  assert.equal(declared.packs, 11);
  assert.equal(declared.coverageRatio, 1);
  const changed = path.join(root, 'caps.json');
  write(changed, { nodes: { ...caps.nodes, new_node: { status: 'supported' } } });
  const drift = python(generator, '--check-coverage', '--node-caps', changed);
  assert.notEqual(drift.status, 0);
  assert.match(drift.stderr, /new_node/);
  for (const spec of specs) {
    assert.equal(spec.balls.length, 9);
    for (const [k, v] of Object.entries({ pixel_filter_type: 'BOX', filter_width: 1, sample_clamp_direct: 0, sample_clamp_indirect: 0, blur_glossy: 0 })) assert.equal(spec.cycles[k], v);
  }
  const ramp = specs.find(s => s.id === 'l3n-ramp').balls;
  assert.deepEqual(ramp.map(b => b.nodes.find(n => n.type === 'ValToRGB').options.stops.length), [2, 2, 4, 4, 8, 8, 4, 6, 16]);
  const bump = specs.find(s => s.id === 'l3n-bump-diff').balls.at(-1);
  assert.equal(bump.nodes[bump.nodes.find(n => n.type === 'Bump').inputs.Normal.node].type, 'Bevel');
});

test('node sweeps exercise an interior ramp discontinuity and all three bump widths', () => {
  const ramps = specs.find(s => s.id === 'l3n-ramp').balls;
  assert.deepEqual(ramps.filter(ball => {
    const { stops } = ball.nodes.find(n => n.type === 'ValToRGB').options;
    return stops.some(([p, color], i) =>
      i > 0 && p === .5 && stops[i - 1][0] === p && color.some((v, j) => v !== stops[i - 1][1][j]));
  }).map(ball => ball.entity), ['ball_06', 'ball_07']);

  for (const [i, ball] of specs.find(s => s.id === 'l3n-bump-diff').balls.entries()) {
    const bump = ball.nodes.find(n => n.type === 'Bump');
    assert.equal(bump.inputs['Filter Width'], [.05, .1, .5][i % 3], ball.entity);
    assert.equal(bump.options.invert, i % 2 === 1, ball.entity);
    assert.equal(ball.nodes[bump.inputs.Height.node].type, 'TexNoise', ball.entity);
  }
});

test('full index requires a real material, deterministic edits and a bound reference for every claimed node, even with --only', t => {
  const root = fixture(t), index = path.join(root, 'l3-nodes-coverage.json'), original = read(index);
  assert.equal(nodePacks(root).length, specs.length);
  assert.equal(nodePacks(root).flatMap(g => g.balls).length, 99);
  const cli = suite => spawnSync(process.execPath, [script, '--suite', suite, '--root', root, '--only', specs[0].id], { encoding: 'utf8' });
  assert.equal(cli('materials').status, 3);
  assert.equal(cli('all').status, 3);
  for (const damage of [
    d => { d.packs = d.packs.filter(p => !p.nodes.includes('rgb_ramp')); },
    d => { d.packs[0].nodes.pop(); },
    d => { d.points[0].nodes = ['voronoi_texture']; },
    d => { d.points[1].entity = d.points[0].entity; },
    d => { d.points[1].params = d.points[0].params; },
    d => { d.packs[0].negativeControl[0].after = 'add'; },
    d => { d.packs[0].address = d.packs[1].address; },
    d => { d.packs = {}; },
  ]) {
    const doc = structuredClone(original);
    damage(doc);
    write(index, doc);
    assert.equal(cli('nodes').status, 4);
  }
  fs.writeFileSync(index, '{');
  assert.equal(cli('nodes').status, 4);
  write(index, original);
  assert.throws(() => fixture(t, true), /导出材质图取值重复/);
  const ref = nodeRefDirectory(root, original.packs.at(-1).address);
  fs.unlinkSync(path.join(ref, 'seed15.exr'));
  assert.equal(cli('nodes').status, 4);
  fs.rmSync(ref, { recursive: true });
  assert.equal(cli('all').status, 4);
});

test('a mutated pack must fail a measured gate, with identical seed settings and immutable source files', t => {
  const root = fixture(t), [g] = nodePacks(root);
  const w = 24, h = 24, size = w * h;
  g.size = [w, h];
  const scalar = seed => 0.52 + seed * .001;
  const rgb = (seed, shift = 0) => new Float32Array(size * 3).fill(scalar(seed) + shift);
  const ref = nodeRefDirectory(root, g.ref);
  for (const [i, f] of files.entries()) {
    const c = new Float32Array(size).fill(scalar(i % 16));
    fs.writeFileSync(path.join(ref, f), writeExr({ width: w, height: h, channels: { 'color.R': c, 'color.G': c, 'color.B': c,
      'objectId.id': Uint32Array.from({ length: size }, (_, k) => k % 9 + 1), 'objectId.coverage': new Float32Array(size).fill(1) } }));
  }
  const dir = path.join(root, 'scene-packs', g.pack), initial = addressOf(dir, sceneFiles);
  const measured = shift => {
    const seeds = [];
    const render = (_bin, pack, { seed, spp }) => {
      seeds.push(seed);
      assert.equal(spp, 256);
      const target = read(path.join(pack, 'pack.json')).materials[0].graph.nodes.find(n => n.type === 'math');
      return { rgb: rgb(seed, target.operation === 'subtract' ? shift : 0) };
    };
    const row = judgePack(root, '', g, { render });
    assert.equal(row.ok, true);
    assert.equal(row.floor.threshold, 1.25 * row.floor.floor);
    let copy;
    const control = nodeNegative(root, '', g, (r, b, pack, opts) => {
      copy = opts.packDir;
      return judgePack(r, b, pack, { ...opts, render });
    });
    assert.deepEqual(seeds, [...SEEDS, ...SEEDS]);
    assert.equal(fs.existsSync(copy), false);
    assert.equal(addressOf(dir, sceneFiles), initial);
    return control;
  };
  const caught = measured(.6);
  assert.deepEqual([caught.caught, caught.floor.status, caught.welch.pass], [true, 'fail', false]);
  assert.equal(measured(0).caught, false);
  const a = { width: w, height: h, data: rgb(0) }, b = { ...a, data: rgb(1) };
  assert.ok(measuredNodeFloor(a, b, true).seedVsSeedPsnr > 0);
  assert.throws(() => measuredNodeFloor(a, b, false), /floor/);
  assert.throws(() => measuredNodeFloor(a, a, true), /floor/);
});

test('reference channels use raw Cycles layers and unweighted object coverage, including the background', t => {
  const raw = scratch(t);
  const plane = (key, data) => fs.writeFileSync(path.join(raw, 'test.' + key + '.f32'), Buffer.from(data.buffer));
  const ones = Float32Array.of(1, 1);
  for (const [pass, components] of Object.entries({ Combined: 'RGBA', 'Denoising Albedo': 'RGB', 'Denoising Normal': 'XYZ',
    Combined_key: 'RGB', Combined_fill: 'RGB', 'Diffuse Direct': 'RGB', 'Diffuse Indirect': 'RGB', 'Glossy Direct': 'RGB',
    'Glossy Indirect': 'RGB', 'Transmission Direct': 'RGB', 'Transmission Indirect': 'RGB', Emission: 'RGB', Environment: 'RGB' })) {
    for (const k of components) plane('Sweep.' + pass + '.' + k, ones);
  }
  for (let i = 0; i < 8; i++) for (const k of 'rgba') {
    const data = i === 0 && k === 'r' ? Uint32Array.of(0x3f800000, 0x3f800000) : i === 0 && k === 'g' ? Float32Array.of(.75, .25) : new Float32Array(2);
    plane('Coverage.CryptoObject' + String(i).padStart(2, '0') + '.' + k, data);
  }
  write(path.join(raw, 'objects.json'), { ball: '3f800000' });
  const { channels } = referenceImage(raw, 'test', ['ball'], [1, 2, 0, 1, 0, 0, 1e10, 0, 0, 0], 2, 1);
  assert.deepEqual([...channels['objectId.coverage']], [.75, .75]);
  assert.deepEqual([...channels['objectId.id']], [1, 0]);
  assert.deepEqual([...channels['normal.Y']], [1, 0]);
  assert.deepEqual(channels['diffuseDirect.R'], ones);
  assert.deepEqual(channels['lightgroup:key.B'], ones);
});

test('Bevel disk tangents follow the Cycles frame on the rotated sharp cube and on the diagonal fallback', () => {
  const shader = fs.readFileSync(new URL('../path/shaders/shader.wgsl', import.meta.url), 'utf8');
  assert.match(shader, /fn svm_bevel\([^}]*?\{[\s\S]*?let onb = bevel_disk_basis\(\(\*sd\)\.Ng\)/);
  // The adapter is a pure vector swizzle. Evaluate its production body with the Cycles cross-product primitive.
  const body = shader.match(/fn bevel_disk_basis\([^{}]+\{([^{}]+)\}/)[1];
  const adapt = compileFunction(body, ['N', 'vec3f', 'Orthonormals', 'make_orthonormals']);
  const vec = (x, y, z) => ({ x, y, z });
  const cross = (a, b) => vec(a.y*b.z-a.z*b.y, a.z*b.x-a.x*b.z, a.x*b.y-a.y*b.x);
  const normal = v => { const n = Math.hypot(v.x, v.y, v.z); return vec(v.x/n, v.y/n, v.z/n); };
  const basis = n => {
    const a = normal(cross(vec(n.x === n.y && n.y === n.z ? -1 : 1, 1, 1), n));
    return { a, b: cross(n, a) };
  };
  const [rx, ry, rz] = specs.at(-1).balls[0].rotation;
  const n = normal(vec(Math.cos(rx)*Math.sin(ry)*Math.cos(rz)+Math.sin(rx)*Math.sin(rz), Math.cos(rx)*Math.cos(ry),
    Math.sin(rx)*Math.cos(rz)-Math.cos(rx)*Math.sin(ry)*Math.sin(rz)));
  for (const [point, guide] of [[n, vec(1, 1, -1)], [normal(vec(1, 1, -1)), vec(-1, 1, -1)]]) {
    const got = adapt(point, vec, (a, b) => ({ a, b }), basis);
    const a = normal(cross(guide, point)), b = cross(point, a);
    for (const k of ['x', 'y', 'z']) {
      assert.ok(Math.abs(got.a[k] - a[k]) < 1e-12);
      assert.ok(Math.abs(got.b[k] - b[k]) < 1e-12);
    }
  }
  // Cycles 5.2.3 make_orthonormals on the +Z face, sampled at phi=.7 towards the +X edge.
  const edge = vec(Math.cos(ry)*Math.cos(rz), -Math.sin(ry), -Math.cos(ry)*Math.sin(rz));
  const project = ({ a, b }) => ['x', 'y', 'z'].reduce((v, k) => v + edge[k]*(Math.cos(.7)*a[k] + Math.sin(.7)*b[k]), 0);
  const disk = adapt(n, vec, (a, b) => ({ a, b }), basis);
  assert.ok(Math.abs(project(disk) - .92552930) < 1e-6);
  assert.ok(Math.abs(project(basis(n)) + .92478126) < 1e-6);
  for (const b of specs.at(-1).balls.slice(0, 2)) {
    const radius = b.nodes.find(n => n.type === 'Bevel').inputs.Radius;
    // The center ray starts .015 metres inside that edge. The two bases land on opposite sides.
    assert.ok(.4 * radius * project(disk) > .015);
    assert.ok(.4 * radius * project(basis(n)) < .015);
  }
});

test('renderer and complete Cycles node suite', { skip: !process.env.BEIMING_CORE_LADDER_ROOT || process.env.BEIMING_CHASSIS_E2E !== '1' }, async () => {
  const report = await runLevel3({ root: process.env.BEIMING_CORE_LADDER_ROOT, suite: 'nodes' });
  assert.equal(report.rows.length, 11);
  assert.equal(report.nodeNegatives.length, 11);
  assert.ok(report.ok);
});
