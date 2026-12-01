// 材质节点能力表（node-caps.json）的守卫：实际工程里出现过的每种节点都登记了（支持，或登记为不支持、编译时报错）；
// 表的结构是编译器（path/src/nodegraph.rs）读得懂的那一种。编译器一侧的核对在它自己的库测试里。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';

const caps = JSON.parse(fs.readFileSync(new URL('./node-caps.json', import.meta.url), 'utf8'));
const svm = fs.readFileSync(new URL('./shaders/svm.wgsl', import.meta.url), 'utf8');

// 在实际工程的材质里数到的 Blender 节点类型（输出节点与原理化 BSDF 不算节点图里的节点：前者是图的出口，后者的输入就是图的输出）。
// 再有工程用到新的节点类型，加进这张表，同时在能力表里登记。
const SEEN = [
  'ShaderNodeMapRange', 'ShaderNodeMath', 'ShaderNodeMapping', 'ShaderNodeTexNoise', 'ShaderNodeTexCoord', 'ShaderNodeBevel', 'ShaderNodeMixRGB',
  'ShaderNodeAmbientOcclusion', 'ShaderNodeBump', 'ShaderNodeCameraData', 'ShaderNodeValToRGB', 'ShaderNodeVectorMath', 'ShaderNodeTexWave',
  'ShaderNodeAddShader', 'ShaderNodeAttribute', 'ShaderNodeBsdfTransparent', 'ShaderNodeEmission', 'ShaderNodeCombineXYZ', 'ShaderNodeSeparateXYZ',
  'ShaderNodeLayerWeight', 'ShaderNodeTangent', 'ShaderNodeTexVoronoi',
];
// 实际工程里用到的取值：这些必须在能力表里有着落（支持，或列在 unsupported 里）
const SEEN_OPTIONS = {
  math: { operation: ['multiply_add', 'multiply', 'compare', 'greater_than', 'power', 'maximum'], clamp: [false] },
  map_range: { dataType: ['float'], interpolation: ['linear', 'smoothstep'], clamp: [true] },
  mix: { blend: ['mix'], clamp: [false] },
  ambient_occlusion: { inside: [false], onlyLocal: [false] },
  mapping: { vectorType: ['point'] },
  noise_texture: { dimensions: ['3d'], noiseType: ['fbm'], normalize: [true] },
  bump: { invert: [false] },
  rgb_ramp: { interpolation: ['linear'], colorMode: ['rgb'] },
  vector_math: { operation: ['multiply', 'length'] },
  voronoi_texture: { dimensions: ['3d'], feature: ['f1'], distance: ['chebychev'], normalize: [false] },
  wave_texture: { waveType: ['bands'], bandsDirection: ['x', 'z'], waveProfile: ['sin'] },
};

test('实际工程里出现过的节点类型，能力表里都登记了：支持，或写明原因的不支持', () => {
  assert.equal(caps.format, 'core-node-caps/0.1');
  // 一个 Blender 节点按数据类型同步成几种 Cycles 节点时（新版 Mix），每种各登记一项，写 blenderDataType；别的只登记一次
  const key = n => `${n.blender}/${n.blenderDataType ?? ''}`;
  const byBlender = new Map(Object.entries(caps.nodes).map(([name, n]) => [key(n), [name, n]]));
  assert.equal(byBlender.size, Object.keys(caps.nodes).length, '一个 Blender 节点类型（与数据类型）只登记一次');
  for (const [name, n] of Object.entries(caps.nodes)) {
    if (n.blenderDataType) assert.ok(!byBlender.has(`${n.blender}/`), `${name}：分数据类型登记的节点不能再有一项不分的`);
  }
  for (const type of SEEN) {
    const hits = [...byBlender.values()].filter(([, n]) => n.blender === type);
    assert.ok(hits.length, `${type} 没登记：在 node-caps.json 里加一项（还没做就写 status: unsupported 与 reason）`);
    for (const [name, n] of hits) {
      assert.ok(n.status === 'supported' || (n.status === 'unsupported' && n.reason), `${name} 的 status 要是 supported，或 unsupported 加 reason`);
    }
  }
});

test('实际工程里用到的选项取值，支持的节点都认：能编，或登记为不支持', () => {
  for (const [name, options] of Object.entries(SEEN_OPTIONS)) {
    const n = caps.nodes[name];
    assert.equal(n.status, 'supported', name);
    for (const [key, values] of Object.entries(options)) {
      const spec = n.options[key];
      assert.ok(spec, `${name}.${key}`);
      for (const v of values) {
        const known = spec.enum ? v in spec.enum || (spec.unsupported ?? []).includes(v) : spec.bool.includes(v);
        assert.ok(known, `${name}.${key} = ${v} 在能力表里没有着落`);
      }
    }
  }
});

test('支持的节点：每个输出有类型与 emit，emit 里的占位都是它的选项或输入；枚举的数值与着色器里的常数一致', () => {
  for (const [name, n] of Object.entries(caps.nodes).filter(([, n]) => n.status === 'supported')) {
    assert.match(n.source, /kernel\/svm\//, `${name} 要写数学定义的出处`);
    // 凹凸节点的高度另有偏 dx、dy 两遍的占位；坐标节点（position）的 emit 里有这一遍的偏移与滤波宽度
    const extra = [...(n.bump ? [`${n.bump.height}_dx`, `${n.bump.height}_dy`] : []), ...(n.position ? ['bump_offset', 'bump_filter_width'] : [])];
    // 输入的定义：类型名，或 { type, constantOnly: 原因 }（只收常数）
    const typeOf = v => (typeof v === 'string' ? v : v.type);
    for (const [k, v] of Object.entries(n.inputs)) {
      assert.ok(['float', 'vector', 'color'].includes(typeOf(v)), `${name}.inputs.${k}`);
      // 其余的键是说明：constantOnly（只收常数的原因，可再带 max：常数的上限；min：常数的下限，导出器照它拒，
      // legacyBelowMin：核心读旧场景包时不拒低于下限的值、照旧版算的理由）、worldNormal（世界坐标里的法线：没接线时取着色法线）
      // 或 generated（Blender 节点上没有、由导出器补的生成坐标：Blender 的切线节点从网格属性取）
      const shapes = [['constantOnly', 'type'], ['constantOnly', 'max', 'type'], ['constantOnly', 'legacyBelowMin', 'max', 'min', 'type'], ['type', 'worldNormal'], ['generated', 'type']];
      if (typeof v !== 'string') assert.ok(shapes.some(keys => JSON.stringify(Object.keys(v).sort()) === JSON.stringify(keys)) && (v.constantOnly || v.worldNormal || v.generated), `${name}.inputs.${k}`);
      if (typeof v !== 'string' && 'max' in v) assert.ok(Number.isFinite(v.max) && v.type === 'float', `${name}.inputs.${k}.max`);
      if (typeof v !== 'string' && 'min' in v) assert.ok(Number.isFinite(v.min) && v.min <= v.max && typeof v.legacyBelowMin === 'string' && v.legacyBelowMin, `${name}.inputs.${k}.min`);
      if (typeof v !== 'string' && (v.worldNormal || v.generated)) assert.equal(v.type, 'vector', `${name}.inputs.${k}`);
    }
    if (n.bump) for (const k of [n.bump.height, n.bump.filterWidth]) assert.equal(typeOf(n.inputs[k]), 'float', `${name}.bump 指的 ${k} 要是浮点输入`);
    if (n.bump) assert.ok(n.inputs[n.bump.filterWidth].constantOnly, `${name}：滤波宽度只收常数，要在输入的定义里写 constantOnly`);
    const keys = new Set([...Object.keys(n.options ?? {}), ...Object.keys(n.inputs), ...extra]);
    for (const [out, o] of Object.entries(n.outputs)) {
      assert.ok(['float', 'vector', 'color'].includes(o.type), `${name}.${out}`);
      for (const [, key] of o.emit.matchAll(/\{(\w+)\}/g)) assert.ok(keys.has(key), `${name}.${out} 的 emit 里 {${key}} 不是选项也不是输入`);
    }
    for (const spec of Object.values(n.options ?? {})) {
      for (const v of spec.unsupported ?? []) assert.ok(!(v in spec.enum), `${name}: ${v} 不能既支持又不支持`);
    }
  }
  const constant = id => Number(svm.match(new RegExp(`const ${id}: u32 = (\\d+)u;`))?.[1]);
  for (const [op, code] of Object.entries(caps.nodes.math.options.operation.enum)) assert.equal(constant(`NODE_MATH_${op.toUpperCase()}`), code, op);
  for (const [kind, code] of Object.entries(caps.nodes.map_range.options.interpolation.enum)) assert.equal(constant(`NODE_MAP_RANGE_${kind.toUpperCase()}`), code, kind);
  for (const [op, code] of Object.entries(caps.nodes.vector_math.options.operation.enum)) assert.equal(constant(`NODE_VECTOR_MATH_${op.toUpperCase()}`), code, op);
  for (const [axis, code] of Object.entries(caps.nodes.tangent.options.axis.enum)) assert.equal(constant(`NODE_TANGENT_AXIS_${axis.toUpperCase()}`), code, axis);
});
