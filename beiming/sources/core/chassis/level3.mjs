#!/usr/bin/env node
// 北冥 · 对拍阶梯第 3 级：材质球逐输入扫参，核心对标准答案机（Blender 5.2.3 Cycles，处理器，不降噪）出的参考包。
//   每个场景包核心照参考包的设置出 16 个种子，两道门照 beiming/verify 的「噪声地板乘 k」：
//     floor  核心一个种子对参考包 seed00 的整帧 HDR-FLIP 平均值 ≤ k × 参考包 floor.seedVsSeedFlipMean（量法与标准答案机量地板时相同）
//     welch  核心 16 个种子对参考包 16 个种子，Welch 检验（α、块大小、种子数照阈值文件），门看 pass
//   逐球记平均亮度对收敛图的相对差，只记不判。负对照：关掉多重散射 GGX 的能量补偿，粗糙金属那一包两道门里至少一道必须不过；
//   常量世界强行开回环境的光源采样（在 out/ 下的源码副本里改了另编），白炉底色那一包两道门里至少一道必须不过。
//   node beiming/sources/core/chassis/level3.mjs --root <参考包根目录> [--only <场景包名>] [--out 报告.json]
//   参考包根目录下要有 coverage.json、scene-packs/、refs/（标准答案机的产物，不进仓库）；不给 --root 时读环境变量 BEIMING_CORE_LADDER_ROOT。
// 退出码：0 全部过；4 有一项不过；3 缺工具链或参考包；2 用法错误。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual as same } from 'node:util';
import caps from '../node-caps.json' with { type: 'json' };
import { CliError, defineCommand, isMain, runCli } from '../../../kernel/cli.mjs';
import { readExr, writeExr } from '../../../verify/exr/exr.mjs';
import { floorGate, welchGate, THRESHOLDS } from '../../../verify/floorgate.mjs';
import { hdrFlip } from '../../../verify/hdrflip.mjs';
import { OUT, PRESETS, buildRenderer, missing, verifyOidnLibs } from './build.mjs';

const WORK = path.join(OUT, 'level3');
export const SEEDS = Array.from({ length: THRESHOLDS.welch.seeds }, (_, k) => k);
// 对上 Cycles：原理化 BSDF 默认的分布是多重散射 GGX（能量补偿开）；总弹射与漫反射、光泽、透射、体积的上限照参考包清单的 bounces，
// 一律加一：清单里是 Cycles 界面上的值，核心的预设与 Cycles 内核同口径（界面值 G：这一类第 G + 1 次散射之后的顶点只收灯）；
// 透明上限（b.transparent）直接对应 Cycles 的 transparent_max_bounce，不加一。
export const MATCH = ({ bounces: b }) => ({ energyCompensation: 1, maxBounces: b.max + 1, maxDiffuseBounces: b.diffuse + 1, maxGlossyBounces: b.glossy + 1, maxTransmissionBounces: b.transmission + 1, ...(b.volume != null ? { maxVolumeBounces: b.volume + 1 } : {}), ...(b.transparent != null ? { maxTransparentBounces: b.transparent } : {}) });
export const NEGATIVE = { name: '关掉多重散射 GGX 的能量补偿', pack: 'l3-furnace-rough-m1', override: { energyCompensation: 0 } };
// 第二条负对照：场景包的常量世界照 Cycles 不做环境的光源采样（render-pack 的 background_light）；在源码副本里强行开回，
// 白炉的底色那一包两道门里至少一道必须不过
export const ENV_NEGATIVE = { name: '常量世界强行开回环境的光源采样', pack: 'l3-furnace-base', inject: [{ file: 'path/src/main.rs', from: '    if !job.background_light {\n        params.counts2[1] = 0;\n    }', to: '    if false && !job.background_light {\n        params.counts2[1] = 0;\n    }' }] };

const lum = (a, i) => 0.2126 * a[3 * i] + 0.7152 * a[3 * i + 1] + 0.0722 * a[3 * i + 2];
const frame = (w, h, data) => ({ width: w, height: h, data, channels: 3 });

/** 参考包根目录里第 3 级的场景包：[{ pack, frame, size, ref, balls: [{ entity, params }] }] */
export function level3Packs(root) {
  const file = path.join(root, 'coverage.json');
  if (!fs.existsSync(file)) throw missing(`参考包根目录 ${root} 里没有 coverage.json`);
  const by = new Map();
  for (const p of JSON.parse(fs.readFileSync(file, 'utf8')).points.filter((x) => x.id.startsWith('l3/'))) {
    const pack = path.basename(p.scenePackDir);
    if (!by.has(pack)) by.set(pack, { pack, frame: p.frame, size: p.size, ref: p.ref, balls: [] });
    const g = by.get(pack);
    if (g.ref !== p.ref || g.frame !== p.frame) throw new Error(`覆盖表里 ${pack} 的取值点指向不同的参考包或帧`);
    g.balls.push({ entity: p.entity, params: p.params });
  }
  return [...by.values()];
}

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sceneFiles = ['frames/camera.f32', 'frames/instances.f32', 'frames/lights.f32', 'geometry.glb', 'instances.u32', 'pack.json'];
const refFiles = [...SEEDS.map(s => `seed${String(s).padStart(2, '0')}.exr`), 'converged.exr'];
const requireNode = (ok, message) => { if (!ok) throw new CliError('contract.level3-nodes', message); };

// Shared by the Blender writer and the gate. Mutation targets use the exported graph's field names.
const sweeps = {
  math: ['math texture_coordinate separate_xyz combine_xyz', 'math', 'operation', 'subtract'],
  'map-mix': ['map_range mix mix_float mix_vector mix_color', 'map_range', 'inputs.toMax', 0],
  'vec-xyz': ['vector_math separate_xyz combine_xyz camera', 'vector_math', 'inputs.b', [0, 0, 0]],
  ramp: ['rgb_ramp', 'rgb_ramp', 'elements', 'endpoints'],
  'texco-map': ['texture_coordinate mapping', 'mapping', 'inputs.scale', [0, 0, 0]],
  noise: ['noise_texture', 'noise_texture', 'normalize', false],
  wave: ['wave_texture', 'wave_texture', 'waveProfile', 'sin'],
  voronoi: ['voronoi_texture', 'voronoi_texture', 'distance', 'euclidean'],
  'bump-diff': ['bump bevel', 'bump', 'invert', true],
  'lw-geom-tan': ['layer_weight geometry tangent', 'tangent', 'axis', 'z'],
  'bevel-ao-n3': ['bevel ambient_occlusion emission transparent_bsdf add_closure mix_closure glass_bsdf refraction_bsdf principled_bsdf', 'mix_closure', 'inputs.fac', 1],
};

function sweepBall(kind, i) {
  const nodes = [], base = { 'Base Color': [.7, .7, .7, 1], Roughness: .35 };
  const add = (type, inputs = {}, options = {}, output = 0) => {
    nodes.push({ type, inputs, options });
    return { node: nodes.length - 1, output };
  };
  const coord = () => add('TexCoord', {}, {}, 'Object');
  const component = (v, output = 'X') => add('SeparateXYZ', { Vector: v }, {}, output);
  const combine = (x, y, z) => add('CombineXYZ', { X: x, Y: y, Z: z });
  const math = (operation, a, b = .55, c = .18) => add('Math', { 0: a, 1: b, 2: c }, { operation, use_clamp: i % 3 === 1 });
  const blue = [.1, .22, .72, 1], gold = [.95, .78, .22, 1];
  const shade = fac => add('MixRGB', { 0: fac, 1: blue, 2: gold });
  const row = Math.floor(i / 3), col = i % 3;
  const location = [(col - 1) * 1.8, 0, (1 - row) * 1.8];
  let shape = 'sphere', scale = [1, 1, 1], rotation = [0, 0, 0], surface;
  switch (kind) {
    case 'math': {
      const modes = [['ADD', 'SUBTRACT'], ['MULTIPLY', 'DIVIDE'], ['POWER', 'SQRT'], ['MINIMUM', 'MAXIMUM'],
        ['LESS_THAN', 'GREATER_THAN'], ['ABSOLUTE', 'SIGN'], ['FLOOR', 'CEIL'], ['COMPARE', 'MULTIPLY_ADD'], ['FRACT', 'DIVIDE']];
      const x = component(coord()), z = component(coord(), 'Z'), [a, b] = modes[i];
      base['Base Color'] = combine(math(a, math('MULTIPLY', x, 3), z), math(b, z, i === 8 ? 0 : .6), math('ADD', x));
      break;
    }
    case 'map-mix': {
      const fac = add('MapRange', { Value: component(coord()), 'From Min': i < 5 ? -.5 : .5, 'From Max': i < 5 ? .5 : -.5,
        'To Min': -.3, 'To Max': 1.4 }, { interpolation_type: ['LINEAR', 'SMOOTHSTEP', 'SMOOTHERSTEP'][col], clamp: i % 2 === 0 });
      const type = ['MixRGB', 'FLOAT', 'VECTOR', 'RGBA'][i % 4];
      const [suffix, a, b] = { FLOAT: ['Float', .1, .9], VECTOR: ['Vector', blue.slice(0, 3), gold.slice(0, 3)], RGBA: ['Color', blue, gold] }[type] ?? [];
      base['Base Color'] = type === 'MixRGB' ? shade(fac) : add('Mix', { Factor_Float: fac, ['A_' + suffix]: a, ['B_' + suffix]: b },
        { data_type: type, clamp_factor: i % 2 === 0, clamp_result: i === 7 }, 'Result_' + suffix);
      break;
    }
    case 'vec-xyz': {
      location[1] = [-2, 0, 2.5][row];
      const factor = (9 + location[1]) / 9;
      location[0] *= factor; location[2] *= factor; scale = scale.map(() => factor);
      const v = add('VectorMath', { 0: coord(), 1: [1.5, .65, .8 + row] }, { operation: 'MULTIPLY' }, 'Vector');
      const d = add('CameraData', {}, {}, 'View Distance');
      base['Base Color'] = combine(component(v, 'XYZ'[col]), add('VectorMath', { 0: v }, { operation: 'LENGTH' }, 'Value'),
        add('MapRange', { Value: d, 'From Min': 5.8, 'From Max': 12.2 }));
      break;
    }
    case 'ramp': {
      const count = [2, 2, 4, 4, 8, 8, 4, 6, 16][i];
      const stops = Array.from({ length: count }, (_, j) => [
        (i === 6 || i === 7) && j > 0 && j <= 2 ? .5 : j / (count - 1),
        j === 0 ? blue : j === count - 1 ? gold : j % 2 ? [.9, .12, .35, 1] : [.12, .85, .73, 1],
      ]).sort((a, b) => a[0] - b[0]);
      const fac = add('MapRange', { Value: component(coord()), 'From Min': -.6, 'From Max': .6, 'To Min': i % 2 ? -.3 : 0, 'To Max': i % 2 ? 1.3 : 1 }, { clamp: false });
      base['Base Color'] = add('ValToRGB', { Fac: fac }, { stops }, 'Color');
      break;
    }
    case 'texco-map': {
      rotation = [.13*i, -.09*i, .25*i];
      scale = [i === 3 || i === 8 ? -1 : 1, i === 2 ? .70 : 1, 1];
      let v = coord();
      for (let m = 0; m < (i === 7 ? 2 : 1); m++) v = add('Mapping', { Vector: v, Location: [.05*i, -.1, .2],
        Rotation: [.12*i, .2, -.25], Scale: [i === 6 ? -2 : 2, 1, 2.5] }, { vector_type: 'POINT' });
      base['Base Color'] = combine(...Array.from('XYZ', axis => math('FRACT', component(v, axis))));
      break;
    }
    case 'noise':
      base['Base Color'] = shade(add('TexNoise', { Vector: coord(), Scale: [1, 4, 16][col], Detail: [0, 2, 8][row],
        Roughness: .2 + .08*i, Lacunarity: 1.8 + .1*i, Distortion: i % 2 ? 1.5 : 0 }, { normalize: i < 6 }, 'Fac'));
      break;
    case 'wave': {
      const bands = i < 4, axis = ['X', 'Y', 'Z', bands ? 'DIAGONAL' : 'SPHERICAL'][i % 4];
      base['Base Color'] = shade(add('TexWave', { Vector: coord(), Scale: 3 + i/4, Detail: i, Distortion: i/3, 'Detail Scale': 1 + i/8, 'Phase Offset': i/5 },
        { wave_type: bands ? 'BANDS' : 'RINGS', [bands ? 'bands_direction' : 'rings_direction']: axis, wave_profile: ['SIN', 'SAW', 'TRI'][col] }, i % 2 ? 'Fac' : 'Color'));
      break;
    }
    case 'voronoi': {
      const v = add('TexVoronoi', { Vector: coord(), Scale: 4, Detail: row === 2 ? 3 : 0, Randomness: [1, .5, .8][col] },
        { distance: ['EUCLIDEAN', 'MANHATTAN', 'CHEBYCHEV'][col], normalize: i !== 7 }, ['Distance', 'Color', 'Position'][row]);
      base['Base Color'] = row === 2 ? combine(...Array.from('XYZ', axis => math('FRACT', component(v, axis)))) : row === 0 ? shade(v) : v;
      break;
    }
    case 'bump-diff': {
      const inputs = { Height: add('TexNoise', { Vector: coord(), Scale: 3 + i, Detail: 2 + i%4 }, {}, 'Fac'),
        Strength: .85, Distance: .08 + i/60, 'Filter Width': [.05, .1, .5][col] };
      if (i === 5) scale = [1.17, .65, .92];
      if (i === 8) { shape = 'cube'; inputs.Normal = add('Bevel', { Radius: .06 }, { samples: 4 }); }
      base.Normal = add('Bump', inputs, { invert: i % 2 === 1 });
      base.Metallic = i === 8 ? .75 : .15; base.Roughness = .2;
      break;
    }
    case 'lw-geom-tan':
      if (i < 6) base['Base Color'] = shade(add('LayerWeight', { Blend: [.1, .5, .9][col], Normal: add('NewGeometry', {}, {}, 'Normal') }, {}, row ? 'Facing' : 'Fresnel'));
      else Object.assign(base, { Metallic: 1, Roughness: .24, Anisotropic: .85, 'Anisotropic Rotation': .15*col, Tangent: add('Tangent', {}, { direction_type: 'RADIAL', axis: 'XYZ'[col] }) });
      break;
    case 'bevel-ao-n3':
      if (i < 2) {
        shape = 'cube';
        Object.assign(base, { 'Base Color': i ? [.25, .55, .85, 1] : [.82, .72, .58, 1], Metallic: i ? .2 : .85,
          Roughness: i ? .35 : .25, Normal: add('Bevel', { Radius: i ? .14 : .08 }, { samples: i ? 8 : 4 }) });
      } else if (i < 4) {
        shape = 'step';
        const ao = add('AmbientOcclusion', { Distance: .9 }, { samples: 8, only_local: i === 3 }, 'AO');
        Object.assign(base, { 'Base Color': add('MixRGB', { 0: ao, 1: [.08, .10, .14, 1], 2: [.88, .84, .78, 1] }), Roughness: .45 });
      } else if (i === 4) {
        const co = coord(), sum = add('Math', { 0: component(co), 1: component(co, 'Z') }, { operation: 'ADD' });
        const fac = add('MapRange', { Value: sum, 'From Min': -.72, 'From Max': .72, 'To Min': .05, 'To Max': .95 });
        surface = add('Emission', { Color: add('MixRGB', { 0: fac, 1: [.95, .35, .10, 1], 2: [.98, .85, .35, 1] }), Strength: 2.2 });
      } else if (i === 6) {
        const metal = add('BsdfPrincipled', { 'Base Color': [.28, .32, .42, 1], Metallic: .4, Roughness: .30 });
        surface = add('AddShader', { 0: metal, 1: add('Emission', { Color: [.15, .52, .95, 1], Strength: .8 }) });
      } else {
        const left = i === 5 ? add('BsdfPrincipled', { 'Base Color': [.82, .22, .20, 1], Roughness: .25 })
          : add(i === 7 ? 'BsdfGlass' : 'BsdfRefraction', { Color: i === 7 ? [.82, .95, .92, 1] : [.85, .72, .95, 1],
            Roughness: i === 7 ? .06 : .12, IOR: i === 7 ? 1.45 : 1.52 }, { distribution: i === 7 ? 'MULTI_GGX' : 'GGX' });
        const right = i === 8 ? add('BsdfPrincipled', { 'Base Color': [.88, .78, .55, 1], Metallic: .90, Roughness: .15 })
          : add('BsdfTransparent', { Color: i === 5 ? [.90, .78, .58, 1] : [.92, .96, 1, 1] });
        surface = add('MixShader', { 0: i === 5 ? .45 : i === 7 ? .25 : .35, 1: left, 2: right });
      }
      break;
  }
  if (shape === 'cube') rotation = [30, 38, 22].map(d => d * Math.PI / 180);
  const output = surface ?? add('BsdfPrincipled', base);
  add('OutputMaterial', { Surface: output });
  return { entity: 'ball_' + String(i).padStart(2, '0'), shape, location, scale, rotation, nodes };
}

const stepProfile = [[-.55, -.55], [.55, -.55], [.55, .55], [.05, .55], [.05, -.05], [-.55, -.05]];
const stepMesh = { vertices: [-.55, .55].flatMap(x => stepProfile.map(([y, z]) => [x, y, z])),
  faces: [[5, 4, 3, 2, 1, 0], [6, 7, 8, 9, 10, 11], ...stepProfile.map((_, j) => [j, (j+1)%6, (j+1)%6+6, j+6])] };

function studioProps(balls) {
  const material = color => [{ type: 'BsdfPrincipled', inputs: { 'Base Color': color, Roughness: .6 }, options: {} },
    { type: 'OutputMaterial', inputs: { Surface: { node: 0, output: 0 } }, options: {} }];
  return [
    ...balls.slice(2, 4).map(b => ({ entity: 'block_' + b.entity, shape: 'cube', scale: Array(3).fill(.34 / 1.08), rotation: [0, 0, 0],
      location: [b.location[0]+.72, -.15, b.location[2]+.22], nodes: material([.18, .2, .24, 1]) })),
    { entity: 'backdrop', shape: 'plane', scale: [1, 1, 1], rotation: [Math.PI / 2, 0, 0], location: [0, 2.2, 0],
      mesh: { vertices: [[-5, -5, 0], [5, -5, 0], [5, 5, 0], [-5, 5, 0]], faces: [[0, 1, 2, 3]] },
      nodes: [{ type: 'TexCoord', options: {}, inputs: {} },
        { type: 'TexWave', options: { bands_direction: 'DIAGONAL' }, inputs: { Vector: { node: 0, output: 'Object' }, Scale: 2 } },
        { type: 'MixRGB', options: {}, inputs: { 0: { node: 1, output: 'Fac' }, 1: [.14, .18, .26, 1], 2: [.68, .62, .5, 1] } },
        { type: 'BsdfPrincipled', options: {}, inputs: { 'Base Color': { node: 2, output: 'Color' }, Roughness: .75 } },
        { type: 'OutputMaterial', options: {}, inputs: { Surface: { node: 3, output: 0 } } }] },
  ];
}

const lights = [['key', [4, -5.5, 4.5], 3, 900, [1, .98, .95]], ['fill', [-4.5, -5, -1.5], 4, 260, [.82, .90, 1]]];
const paths = { diffuse_direct: 'Diffuse Direct', diffuse_indirect: 'Diffuse Indirect', glossy_direct: 'Glossy Direct',
  glossy_indirect: 'Glossy Indirect', transmission_direct: 'Transmission Direct', transmission_indirect: 'Transmission Indirect',
  emit: 'Emission', environment: 'Environment' };

export function nodeSweepSpecs() {
  return Object.entries(sweeps).map(([kind, [types, node, field, replacement]]) => {
    const balls = Array.from({ length: 9 }, (_, i) => sweepBall(kind, i));
    for (const b of balls) if (b.shape === 'step') { b.mesh = stepMesh; b.rotation = [.28, 0, -.35]; }
    const closures = types.includes('add_closure');
    const cycles = { device: 'CPU', sampling_pattern: 'BLUE_NOISE', pixel_filter_type: 'BOX', filter_width: 1,
      sample_clamp_direct: 0, sample_clamp_indirect: 0, blur_glossy: 0, use_adaptive_sampling: false, use_denoising: false,
      samples: 256, max_bounces: closures ? 12 : 8, diffuse_bounces: 4, glossy_bounces: 4, transmission_bounces: 8, transparent_max_bounces: 8 };
    return { id: 'l3n-' + kind, nodes: types.split(' '), mutation: { node, field, replacement }, balls,
      props: closures ? studioProps(balls) : [], lights, paths: Object.keys(paths), cycles,
      renders: [...SEEDS.map(i => [`seed${String(i).padStart(2, '0')}`, i, cycles.samples]), ['rerun', 0, cycles.samples], ['converged', 0, 4096]],
      world: closures ? [.12, .14, .18, 1] : [.05, .055, .065, 1] };
  });
}

const supportedNodes = catalog => Object.keys(catalog.nodes).filter(k => catalog.nodes[k].status === 'supported').sort();
export function checkNodeCatalog(catalog = caps) {
  const supported = supportedNodes(catalog);
  const declared = [...new Set(Object.values(sweeps).flatMap(([types]) => types.split(' ')))].sort();
  requireNode(same(declared, supported), `Node catalog mismatch: ${supported.filter(k => !declared.includes(k)).concat(declared.filter(k => !supported.includes(k))).join(', ')}`);
  const typeOf = new Map(supported.map(type => {
    const { blender, blenderDataType = '' } = catalog.nodes[type];
    return [blender + blenderDataType, type];
  }));
  const specs = nodeSweepSpecs();
  for (const spec of specs) {
    const measured = new Set();
    for (const { nodes } of spec.balls) {
      const seen = new Set();
      function visit(i) {
        if (seen.has(i)) return;
        seen.add(i);
        const n = nodes[i];
        measured.add(typeOf.get('ShaderNode' + n.type + (n.type === 'Mix' ? n.options.data_type : '')));
        for (const v of Object.values(n.inputs)) if (Number.isInteger(v?.node)) visit(v.node);
      }
      visit(nodes.length - 1);
    }
    requireNode(spec.nodes.every(k => measured.has(k)), `Missing connected sweep node: ${spec.id}`);
  }
  return { supportedNodes: supported, coverageRatio: 1, packs: specs.length };
}

function colorFrame({ width, height, channels }) {
  const data = new Float32Array(3 * width * height);
  for (let i = 0; i < width * height; i++) {
    data[3 * i] = channels['color.R'][i];
    data[3 * i + 1] = channels['color.G'][i];
    data[3 * i + 2] = channels['color.B'][i];
  }
  return frame(width, height, data);
}

export function measuredNodeFloor(a, b, rerunBitExact) {
  let squared = 0;
  for (let i = 0; i < a.data.length; i++) squared += (a.data[i] - b.data[i]) ** 2;
  const floor = { rerunBitExact, seedVsSeedPsnr: -10 * Math.log10(squared / a.data.length), seedVsSeedFlipMean: hdrFlip(a, b).value };
  requireNode(rerunBitExact && Number.isFinite(floor.seedVsSeedPsnr) && floor.seedVsSeedFlipMean > 0, 'Invalid measured reference floor');
  return floor;
}

function directoryHash(dir, files) {
  const lines = [...files].sort().map(f => {
    const bytes = fs.readFileSync(path.join(dir, f));
    requireNode(bytes.length, `Empty file: ${f}`);
    return `${digest(bytes)}  ${f}\n`;
  });
  return 'sha256:' + digest(lines.join(''));
}

function materialTypes(mat) {
  const actual = new Set((mat.graph?.nodes ?? []).map(n => n.type));
  for (const n of mat.pattern ?? []) actual.add(n.node === 'ao' ? 'ambient_occlusion' : n.node);
  actual.add(({ surface: 'principled_bsdf', transparent: 'transparent_bsdf' })[mat.closure] ?? mat.closure);
  return actual;
}

function mutationFor(materials, { node, field, replacement }) {
  const edits = [];
  for (const mat of materials) for (const n of mat.graph?.nodes ?? []) {
    if (n.type !== node || (node === 'vector_math' && n.operation !== 'multiply')) continue;
    const before = field.split('.').reduce((value, key) => value?.[key], n);
    if (before === undefined) continue;
    const after = replacement === 'endpoints' ? [before[0], before.at(-1)] : replacement;
    if (!same(before, after)) edits.push({ material: mat.name, node: n.id, type: node, field, before, after });
  }
  return edits;
}

const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const receiptFile = (root, id) => path.join(root, 'blends', id + '.ref.json');

// The logical digest keeps its colon on every platform. Windows requires a portable directory name.
export function nodeRefDirectory(root, address) {
  const refs = path.join(root, 'refs'), native = path.join(refs, address);
  const portable = path.join(refs, address.replace('sha256:', 'sha256-'));
  if (process.platform === 'win32' || (!fs.existsSync(native) && fs.existsSync(portable))) return portable;
  return native;
}

export function indexNodeSweeps(root) {
  const { supportedNodes, coverageRatio } = checkNodeCatalog();
  const packs = [], points = [];
  for (const spec of nodeSweepSpecs()) {
    const { id } = spec, address = json(receiptFile(root, id)).address;
    const scenePackDir = 'scene-packs/' + id, dir = path.join(root, scenePackDir);
    const scenePack = directoryHash(dir, sceneFiles), scene = json(path.join(dir, 'pack.json'));
    const instances = fs.readFileSync(path.join(dir, 'instances.u32'));
    const materials = spec.balls.map(({ entity, ...params }) => {
      const index = scene.instances.names.indexOf(entity);
      requireNode(index >= 0, `${id}: missing ${entity}`);
      const mat = scene.materials[instances.readUInt32LE(16 * index + 4)];
      const actual = materialTypes(mat), nodes = spec.nodes.filter(k => actual.has(k));
      points.push({ id: `l3/nodes/${id}/${entity}`, entity, nodes, params, scenePack, scenePackDir, frame: 0, size: [384, 384], ref: address });
      return mat;
    });
    packs.push({ id, address, nodes: spec.nodes, negativeControl: mutationFor(new Set(materials), spec.mutation) });
  }
  const doc = { format: 'l3-nodes-coverage/0.1', nodeCapsFormat: caps.format, supportedNodes, coverageRatio, packs, points };
  validateNodePacks(root, doc);
  const tmp = fs.mkdtempSync(path.join(root, '.coverage-'));
  try {
    writeJson(path.join(tmp, 'index'), doc);
    fs.renameSync(path.join(tmp, 'index'), path.join(root, 'l3-nodes-coverage.json'));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  return { packs: packs.length, points: points.length };
}

// Assemble the reference channels from Blender's unmodified, linear multilayer render.
export function referenceImage(raw, name, names, aux, width = 384, height = 384) {
  const n = width * height, channels = {};
  const load = key => {
    const bytes = fs.readFileSync(path.join(raw, name + '.' + key + '.f32'));
    requireNode(bytes.length === n * 4, `Bad plane size: ${key}`);
    return new Float32Array(bytes.buffer, bytes.byteOffset, n);
  };
  const pass = (from, to, components) => {
    for (const k of components) channels[to + '.' + k] = load('Sweep.' + from + '.' + k);
  };
  pass('Combined', 'color', 'RGBA');
  pass('Denoising Albedo', 'denoiseAlbedo', 'RGB');
  pass('Denoising Normal', 'denoiseNormal', 'XYZ');
  for (const [g] of lights) pass('Combined_' + g, 'lightgroup:' + g, 'RGB');
  for (const src of Object.values(paths)) {
    const dst = src[0].toLowerCase() + src.slice(1).replace(' ', '');
    pass(src, dst, 'RGB');
  }
  for (const [col, key] of ['objectId.id', 'depth.Z', 'normal.X', 'normal.Y', 'normal.Z'].entries()) {
    const Type = col === 0 ? Uint32Array : Float32Array;
    channels[key] = Type.from({ length: n }, (_, i) => aux[i * 5 + col]);
  }
  channels['motion.X'] = channels['motion.Y'] = new Float32Array(n);
  const ids = channels['objectId.id'], coverage = Float32Array.from(ids, id => id === 0 ? 1 : 0);
  const codes = new Map();
  for (const [obj, hash] of Object.entries(json(path.join(raw, 'objects.json')))) {
    let code = parseInt(hash, 16) >>> 0;
    if ([0, 255].includes((code >>> 23) & 255)) code = (code ^ (1 << 23)) >>> 0;
    codes.set(code, names.indexOf(obj) + 1);
  }
  for (let layer = 0; layer < 8; layer++) {
    const prefix = 'Coverage.CryptoObject' + String(layer).padStart(2, '0') + '.';
    for (const [id, weight] of [['r', 'g'], ['b', 'a']]) {
      const floats = load(prefix + id), bits = new Uint32Array(floats.buffer, floats.byteOffset, n), weights = load(prefix + weight);
      for (let i = 0; i < n; i++) {
        if (!ids[i]) coverage[i] -= weights[i];
        else if (codes.get(bits[i]) === ids[i]) coverage[i] += weights[i];
      }
    }
  }
  channels['objectId.coverage'] = coverage.map(w => Math.min(1, Math.max(0, w)));
  for (const [key, plane] of Object.entries(channels)) requireNode(plane.every(Number.isFinite), `Nonfinite plane: ${name}/${key}`);
  return { width, height, channels };
}

export function publishNodeSweep(root, id, raw, runtime, blender) {
  const spec = nodeSweepSpecs().find(s => s.id === id);
  requireNode(spec, `Unknown sweep: ${id}`);
  const dir = path.join(root, 'scene-packs', id), names = json(path.join(dir, 'pack.json')).instances.names;
  const bytes = fs.readFileSync(path.join(raw, 'aux.f32'));
  requireNode(bytes.length === 384 * 384 * 5 * 4, 'Invalid center-ray data');
  const aux = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
  const refs = path.join(root, 'refs');
  fs.mkdirSync(refs, { recursive: true });
  const stage = fs.mkdtempSync(path.join(refs, '.stage-'));
  try {
    const colors = [], hashes = {};
    let channels;
    for (const file of [...refFiles, 'rerun.exr']) {
      const image = referenceImage(raw, path.parse(file).name, names, aux);
      const encoded = writeExr({ ...image, compression: 2 });
      hashes[file] = digest(encoded);
      if (file !== 'rerun.exr') fs.writeFileSync(path.join(stage, file), encoded);
      if (colors.length < 2) colors.push(colorFrame(image));
      channels ??= [...new Set(Object.keys(image.channels).map(k => k.split('.')[0]))].sort();
    }
    const floor = measuredNodeFloor(...colors, hashes['seed00.exr'] === hashes['rerun.exr']);
    const { cycles } = spec;
    let oidn;
    try { oidn = verifyOidnLibs({ BEIMING_BLENDER: blender }).entry.oidn; }
    catch { oidn = 'unknown (denoising disabled)'; }
    const manifest = { format: 'ref-pack/0.1', scenePack: directoryHash(dir, sceneFiles),
      producer: 'oracle', blender: '5.2.3', device: 'CPU', gpu: os.cpus()[0]?.model ?? 'CPU', driver: 'CPU', oidn, ...runtime,
      profile: 'physical', samples: cycles.samples, seeds: SEEDS, converged: { samples: 4096, subsets: 1 }, shutterAngleDeg: 0,
      adaptive: false, denoised: false, clamp: { direct: 0, indirect: 0 }, filterGlossy: 0, pattern: 'blue-noise', pixelFilter: 'box',
      bounces: { max: cycles.max_bounces, diffuse: cycles.diffuse_bounces, glossy: cycles.glossy_bounces, transmission: cycles.transmission_bounces },
      channels, auxSample: ['depth', 'objectId', 'normal', 'motion'], files: refFiles, floor,
      ext: { 'oracle.emissionSampling': 'none', 'oracle.filterWidth': 1, 'oracle.transparentBounces': cycles.transparent_max_bounces } };
    manifest.ref = `oracle/${id}/f0000/physical/${digest(JSON.stringify([manifest, hashes['seed00.exr']]))}`;
    writeJson(path.join(stage, 'ref.json'), manifest);
    const files = [...refFiles, 'ref.json'], address = directoryHash(stage, files), dest = nodeRefDirectory(root, address);
    if (fs.existsSync(dest)) requireNode(directoryHash(dest, files) === address, `Damaged reference: ${address}`);
    else fs.renameSync(stage, dest);
    writeJson(path.join(raw, 'receipt.json'), { address });
    fs.renameSync(path.join(raw, 'receipt.json'), receiptFile(root, id));
    return address;
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}

function editedScene(scene, edits) {
  requireNode(Array.isArray(edits) && edits.length, '缺少节点负对照');
  const copy = globalThis.structuredClone(scene);
  for (const { material, node, type, field, before, after } of edits) {
    const target = copy.materials.find(m => m.name === material)?.graph?.nodes.find(n => n.id === node && n.type === type);
    requireNode(target && /^(?:inputs\.)?[a-zA-Z][a-zA-Z0-9]*$/.test(field), `无效的负对照目标 ${material}/${node}/${field}`);
    const keys = field.split('.'), key = keys.at(-1), parent = keys.length === 2 ? target.inputs : target;
    requireNode(parent && Object.hasOwn(parent, key) && !['type', 'id'].includes(key)
      && same(parent[key], before) && after != null && !same(before, after), `负对照与节点参数不符 ${node}/${field}`);
    parent[key] = after;
  }
  return copy;
}

/** Check the full catalog and its reference files before filtering packs or starting a renderer. */
export function nodePacks(root) {
  try {
    return validateNodePacks(root, json(path.join(root, 'l3-nodes-coverage.json')));
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('contract.level3-nodes', `节点覆盖表或参考包无效：${error.message}`);
  }
}

function validateNodePacks(root, doc) {
  requireNode(doc.format === 'l3-nodes-coverage/0.1' && Array.isArray(doc.packs) && Array.isArray(doc.points), '无效的节点覆盖表');
  const supported = supportedNodes(caps);
  const specs = new Map(nodeSweepSpecs().map(s => [s.id, s]));
  requireNode(same(doc.supportedNodes, supported) && doc.coverageRatio === 1, '覆盖表与节点能力表不符');
  const covered = new Set(), packs = new Map();
  for (const { id, nodes, address, negativeControl } of doc.packs) {
    requireNode(/^l3n-[a-z0-9-]+$/.test(id) && !packs.has(id) && /^sha256:[a-f0-9]{64}$/.test(address)
      && Array.isArray(nodes) && nodes.length && nodes.every(k => supported.includes(k)), `无效的场景包登记 ${id}`);
    const dir = path.join(root, 'scene-packs', id), refDir = nodeRefDirectory(root, address);
    const ref = json(path.join(refDir, 'ref.json'));
    const scene = json(path.join(dir, 'pack.json'));
    const sceneHash = directoryHash(dir, sceneFiles);
    requireNode(ref.scenePack === sceneHash && ref.format === 'ref-pack/0.1' && ref.profile === 'physical'
      && ref.producer === 'oracle' && ref.converged?.samples >= 4096 && ref.pattern === 'blue-noise'
      && ref.bounces && ['max', 'diffuse', 'glossy', 'transmission'].every(k => Number.isInteger(ref.bounces[k]) && ref.bounces[k] >= 0)
      && ref.samples === 256 && same(ref.seeds, SEEDS) && same(ref.files, refFiles)
      && ref.clamp?.direct === 0 && ref.clamp?.indirect === 0 && ref.filterGlossy === 0
      && ref.pixelFilter === 'box' && ref.denoised === false && ref.adaptive === false
      && ref.ext?.['oracle.filterWidth'] === 1 && ref.ext?.['oracle.emissionSampling'] === 'none' && ref.blender === '5.2.3'
      && ref.floor?.rerunBitExact === true && floorGate({ pack: ref, value: 0 }).status === 'pass'
      && directoryHash(refDir, [...refFiles, 'ref.json']) === address, `${id} 的物理参考包或种子不完整`);
    const spec = specs.get(id);
    requireNode(spec && same(nodes, spec.nodes), `缺少 supported 节点或分组不符 ${id}`);
    const points = doc.points.filter(p => p.scenePackDir === 'scene-packs/' + id).sort((a, b) => a.entity.localeCompare(b.entity));
    requireNode(same(points.map(p => p.entity), spec.balls.map(b => b.entity)), `${id} 必须包含九个不同的取值点`);
    const instances = fs.readFileSync(path.join(dir, 'instances.u32')), measured = new Set(), materials = new Set(), configs = new Set();
    requireNode(new Set(points.map(p => JSON.stringify(p.params))).size === points.length, `${id} 的扫参取值重复`);
    for (const p of points) {
      const idx = scene.instances.names.indexOf(p.entity);
      requireNode(idx >= 0 && p.id === `l3/nodes/${id}/${p.entity}` && p.scenePack === sceneHash && p.ref === address
        && p.frame === 0 && same(p.size, [384, 384]) && p.params && typeof p.params === 'object' && !Array.isArray(p.params) && Object.keys(p.params).length
        && Array.isArray(p.nodes) && p.nodes.length, `${id} 的取值点无效 ${p.entity}`);
      const mat = scene.materials[instances.readUInt32LE(16 * idx + 4)];
      materials.add(mat);
      configs.add(JSON.stringify(mat?.graph ?? mat?.params ?? null));
      const actual = materialTypes(mat);
      for (const k of p.nodes) {
        requireNode(actual.has(k), `${id}/${p.entity} 的材质没有节点 ${k}`);
        measured.add(k);
      }
    }
    requireNode(configs.size === points.length, `${id} 的导出材质图取值重复`);
    for (const k of nodes) {
      requireNode(measured.has(k), `${id} 缺少节点 ${k} 的取值点`);
      covered.add(k);
    }
    requireNode(negativeControl?.length && same(negativeControl, mutationFor(materials, spec.mutation)), `无效的节点负对照 ${id}`);
    packs.set(id, { pack: id, frame: 0, size: points[0].size, ref: address, negativeControl,
      balls: points.map(({ entity, params }) => ({ entity, params })) });
  }
  const absent = supported.filter(k => !covered.has(k));
  requireNode(!absent.length, `缺少 supported 节点 ${absent.join(', ')}`);
  requireNode(packs.size === 11 && doc.points.length === 9 * packs.size, '节点覆盖表的场景包或取值点数量不符');
  return [...packs.values()];
}

/** 参考包：清单与每个种子、收敛图的颜色（RGB，行主序）、物体编号与覆盖率 */
export function readRef(root, address, dir = path.join(root, 'refs', address)) {
  const ref = JSON.parse(fs.readFileSync(path.join(dir, 'ref.json'), 'utf8'));
  const load = (name) => {
    const e = readExr(fs.readFileSync(path.join(dir, name)));
    return { w: e.width, h: e.height, rgb: colorFrame(e).data, id: e.channels['objectId.id'], coverage: e.channels['objectId.coverage'] };
  };
  const seeds = ref.files.filter((f) => /^seed\d+\.exr$/.test(f)).map(load);
  return { ref, seeds, converged: load('converged.exr') };
}

/** 核心按参考包的设置渲一个种子，返回 RGB 浮点（行主序）与显卡名 */
export function renderCore(bin, packDir, { frame: k, size: [w, h], spp, seed, override }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-level3-'));
  try {
    const raw = path.join(tmp, 'o.raw'), stats = path.join(tmp, 's.json');
    const r = spawnSync(bin, ['render-pack', packDir, '-o', path.join(tmp, 'o.png'), '--hdr', raw, '--stats', stats, '--frame', String(k), '--spp', String(spp),
      '--width', String(w), '--height', String(h), '--no-denoise', '--presets', PRESETS, '--override', JSON.stringify({ native: override })],
    { encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, THREERT_SEED: String(seed) } });
    if (r.status !== 0) throw Object.assign(new Error(`render-pack ${path.basename(packDir)} 种子 ${seed} 失败：${r.stderr.trim().split('\n').at(-1)}`), /adapter|GPU|显卡/i.test(r.stderr) ? { missing: 'GPU' } : {});
    const b = fs.readFileSync(raw);
    const rgb = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    if (rgb.length !== 3 * w * h) throw new Error(`render-pack 出的图大小不对：${rgb.length} 个数，要 ${3 * w * h}`);
    const s = JSON.parse(fs.readFileSync(stats, 'utf8'));
    return { rgb, adapter: s.adapter ?? s.gpu ?? null };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** 逐球（物体编号 = 实例名在场景包里的序号加 1，只取覆盖率为 1 的像素）的平均亮度：核心 16 个种子的均值对收敛图 */
export function ballReadings(names, balls, cycles, cores) {
  const { w, h, id, coverage, rgb: conv } = cycles.converged;
  return balls.map((b) => {
    const oid = names.indexOf(b.entity) + 1;
    let n = 0, ref = 0;
    const per = cores.map(() => 0);
    for (let i = 0; i < w * h; i++) {
      if (id[i] !== oid || coverage[i] !== 1) continue;
      n++; ref += lum(conv, i);
      cores.forEach((c, s) => { per[s] += lum(c, i); });
    }
    if (!n) throw new Error(`${b.entity} 在画面上一个整像素都没有`);
    const means = per.map((x) => x / n), mean = means.reduce((a, x) => a + x, 0) / means.length;
    const sd = Math.sqrt(means.reduce((a, x) => a + (x - mean) ** 2, 0) / (means.length - 1));
    return { entity: b.entity, params: b.params, pixels: n, cycles: ref / n, core: mean, rel: (mean - ref / n) / (ref / n), z: (mean - ref / n) / (sd / Math.sqrt(means.length)) };
  });
}

/** 判一个场景包：两道门加逐球读数。override 是给内核的设置（负对照在这里改） */
export function judgePack(root, bin, g, { override, packDir = path.join(root, 'scene-packs', g.pack), render = renderCore } = {}) {
  const cycles = readRef(root, g.ref, g.negativeControl ? nodeRefDirectory(root, g.ref) : undefined);
  const { ref } = cycles;
  if (cycles.seeds.length !== SEEDS.length) throw new Error(`${g.pack} 的参考包有 ${cycles.seeds.length} 个种子，要 ${SEEDS.length} 个`);
  const [w, h] = g.size;
  if (g.negativeControl) requireNode([cycles.converged, ...cycles.seeds].every(c => c.w === w && c.h === h),
    `${g.pack} 的参考图尺寸与覆盖表不符`);
  const native = override ?? MATCH(ref);
  if (!override && g.negativeControl && ref.ext?.['oracle.transparentBounces'] != null) native.maxTransparentBounces = ref.ext['oracle.transparentBounces'];
  let adapter = null;
  const cores = SEEDS.map((seed) => {
    const r = render(bin, packDir, { frame: g.frame, size: g.size, spp: ref.samples, seed, override: native });
    adapter = r.adapter;
    return r.rgb;
  });
  const flipValue = hdrFlip(frame(w, h, cycles.seeds[0].rgb), frame(w, h, cores[0])).value;
  const floor = floorGate({ pack: ref, value: flipValue });
  const welch = welchGate(cores.map((c) => frame(w, h, c)), cycles.seeds.map((c) => frame(w, h, c.rgb)));
  const names = JSON.parse(fs.readFileSync(path.join(packDir, 'pack.json'), 'utf8')).instances.names;
  return {
    pack: g.pack, ref: g.ref, adapter, spp: ref.samples, size: g.size,
    floor: { status: floor.status, value: floorValue(floor, flipValue), threshold: floor.threshold ?? null, floor: floor.floor ?? null },
    welch: { pass: welch.pass, significantRatio: welch.significantRatio, alpha: welch.alpha, flat: welch.pHistogram.flat, testedUnits: welch.testedUnits, equivalentUnits: welch.equivalentUnits },
    ok: floor.status === 'pass' && welch.pass,
    balls: ballReadings(names, g.balls, cycles, cores),
  };
}
const floorValue = (f, v) => f.value ?? v;

export function nodeNegative(root, bin, g, judge = judgePack) {
  const source = path.join(root, 'scene-packs', g.pack);
  const mutated = editedScene(json(path.join(source, 'pack.json')), g.negativeControl);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-node-control-'));
  try {
    fs.mkdirSync(path.join(tmp, 'frames'));
    for (const file of sceneFiles) {
      if (file !== 'pack.json') fs.copyFileSync(path.join(source, file), path.join(tmp, file));
    }
    fs.writeFileSync(path.join(tmp, 'pack.json'), JSON.stringify(mutated));
    const { floor, welch } = judge(root, bin, g, { packDir: tmp });
    return { pack: g.pack, floor, welch, caught: floor.status === 'fail' || welch.pass === false };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

export async function runLevel3({ root, only, suite = 'materials', log = () => {} }) {
  if (!root) throw missing('参考包根目录（--root 或 BEIMING_CORE_LADDER_ROOT）');
  const resolvedSuite = suite === 'balls' ? 'materials' : suite;
  if (!['materials', 'nodes', 'all'].includes(resolvedSuite)) throw new Error(`未知的第 3 级套件 ${suite}`);
  const nodes = resolvedSuite === 'materials' ? [] : nodePacks(root);
  const materials = resolvedSuite === 'nodes' ? [] : level3Packs(root);
  if (resolvedSuite === 'all') requireNode(materials.some(g => !nodes.some(n => n.pack === g.pack)), '缺少材质扫参包');
  const packs = [...materials.filter(g => !nodes.some(n => n.pack === g.pack)), ...nodes].filter(g => !only || g.pack === only);
  if (!packs.length) throw new Error(only ? `第 3 级里没有场景包 ${only}` : '覆盖表里没有第 3 级的取值点');
  const { bin } = buildRenderer();
  const rows = [];
  const nodeNegatives = [];
  for (const g of packs) {
    log(`第 3 级 ${g.pack}：${SEEDS.length} 个种子`);
    rows.push(judgePack(root, bin, g));
    if (g.negativeControl) {
      log(`节点负对照：${g.pack}`);
      nodeNegatives.push(nodeNegative(root, bin, g));
    }
  }
  let negative = null;
  const ng = packs.find((g) => g.pack === NEGATIVE.pack);
  if (ng) {
    log(`负对照：${NEGATIVE.name}（${ng.pack}）`);
    const r = judgePack(root, bin, ng, { override: { ...MATCH(readRef(root, ng.ref).ref), ...NEGATIVE.override } });
    negative = { name: NEGATIVE.name, pack: ng.pack, floor: r.floor, welch: r.welch, caught: !r.ok };
  }
  let envNegative = null;
  const eg = packs.find((g) => g.pack === ENV_NEGATIVE.pack);
  if (eg) {
    log(`负对照：${ENV_NEGATIVE.name}（${eg.pack}）`);
    const r = judgePack(root, buildRenderer({ inject: ENV_NEGATIVE.inject }).bin, eg);
    envNegative = { name: ENV_NEGATIVE.name, pack: eg.pack, floor: r.floor, welch: r.welch, caught: !r.ok };
  }
  return { format: 'beiming.core.level3/1', k: THRESHOLDS.k, alpha: THRESHOLDS.welch.alpha, seeds: SEEDS.length, adapter: rows[0]?.adapter ?? null, rows, negative, envNegative,
    ...(resolvedSuite !== 'materials' && { suite: resolvedSuite, nodeNegatives }),
    ok: rows.every((r) => r.ok) && nodeNegatives.every(n => n.caught) && (negative === null || negative.caught) && (envNegative === null || envNegative.caught) };
}

export const command = defineCommand({
  name: 'chassis-level3',
  summary: '对拍阶梯第 3 级：材质球逐输入扫参，核心 16 个种子对标准答案机的参考包，过「噪声地板乘 k」与 Welch 两道门',
  usage: ['node beiming/sources/core/chassis/level3.mjs --root <参考包根目录> [--suite materials|balls|nodes|all] [--only <场景包名>] [--out 报告.json]'],
  options: {
    root: { type: 'string', arg: '<目录>', describe: '参考包根目录（coverage.json、scene-packs/、refs/）；默认读 BEIMING_CORE_LADDER_ROOT' },
    suite: { type: 'string', choices: ['materials', 'balls', 'nodes', 'all'], default: 'materials', describe: '材质（materials/balls）、节点或两组扫参；节点覆盖表为 l3-nodes-coverage.json' },
    only: { type: 'string', arg: '<场景包名>', describe: '只渲指定包及其负对照，节点组仍核对整张覆盖表' },
    out: { type: 'string', arg: '<文件>', describe: '报告写到哪里（默认 out/chassis/level3/report.json）' },
  },
  exitCodes: { 0: '全部过', 2: '用法错误', 3: '缺工具链或参考包', 4: '有一项不过' },
  async run(ctx) {
    let report;
    try {
      report = await runLevel3({ root: ctx.opts.root ?? process.env.BEIMING_CORE_LADDER_ROOT, only: ctx.opts.only, suite: ctx.opts.suite, log: (s) => ctx.log.info(s) });
    } catch (e) {
      if (e.missing) throw new CliError('env.chassis-toolchain', `缺：${e.missing}`, '参考包由标准答案机出，不在仓库里；要 cargo 与能跑 wgpu 的显卡');
      throw e;
    }
    const file = path.resolve(ctx.opts.out ?? path.join(WORK, 'report.json'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    for (const r of report.rows) {
      const worst = r.balls.reduce((a, b) => (Math.abs(b.rel) > Math.abs(a.rel) ? b : a));
      ctx.out(`${r.ok ? '✓' : '✗'} ${r.pack}  HDR-FLIP ${r.floor.value.toExponential(3)}（门 ${r.floor.threshold?.toExponential(3) ?? '未定线'}，${r.floor.status}）  Welch 显著比例 ${r.welch.significantRatio.toExponential(2)}（α ${r.welch.alpha}，p 值直方图${r.welch.flat ? '平' : '不平'}）  最差的球 ${worst.entity} 相对差 ${worst.rel.toExponential(2)}（${worst.z.toFixed(1)} 个标准误）`);
    }
    if (report.envNegative) ctx.out(`${report.envNegative.caught ? '✓' : '✗'} 负对照 ${report.envNegative.name}（${report.envNegative.pack}）：HDR-FLIP ${report.envNegative.floor.status}，Welch ${report.envNegative.welch.pass ? '过' : '不过'}（必须至少一道不过）`);
    if (report.negative) ctx.out(`${report.negative.caught ? '✓' : '✗'} 负对照 ${report.negative.name}（${report.negative.pack}）：HDR-FLIP ${report.negative.floor.status}，Welch ${report.negative.welch.pass ? '过' : '不过'}（必须至少一道不过）`);
    for (const n of report.nodeNegatives ?? []) ctx.out(`${n.caught ? '✓' : '✗'} 节点负对照 ${n.pack}：HDR-FLIP ${n.floor.status}，Welch ${n.welch.pass ? '过' : '不过'}`);
    ctx.out(`报告：${file}`);
    return { data: report, outputs: [{ path: file, kind: 'report' }], ...(!report.ok && { error: { code: 'contract.chassis-level3', message: '第 3 级有不过的项', hint: `明细见 ${file}` } }) };
  },
});

if (isMain(import.meta.url)) await runCli(command);
