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

const CLOSURE_NODES = [
  'emission', 'transparent_bsdf', 'add_closure', 'mix_closure', 'glass_bsdf', 'refraction_bsdf', 'principled_bsdf',
];

test('支持的节点：值节点与闭包节点严格分流校验；枚举的数值与着色器里的常数一致', () => {
  const VALUE_TYPES = ['float', 'vector', 'color'];
  const VALUE_SHAPES = [
    ['constantOnly', 'type'],
    ['constantOnly', 'max', 'type'],
    ['constantOnly', 'legacyBelowMin', 'max', 'min', 'type'],
    ['type', 'worldNormal'],
    ['optional', 'type', 'worldNormal'],
    ['generated', 'type'],
  ];
  const CLOSURE_OPTIONAL_SHAPES = [
    ['optional', 'type'],
    ['optional', 'type', 'worldNormal'],
    ['optional', 'type', 'worldTangent'],
  ];
  const matchKeys = (obj, shapes) => shapes.some(keys => JSON.stringify(Object.keys(obj).sort()) === JSON.stringify(keys));
  const checkValueInputObj = (name, k, v) => {
    assert.ok(matchKeys(v, VALUE_SHAPES) && (v.constantOnly || v.worldNormal || v.generated), `${name}.inputs.${k}`);
    if ('optional' in v) assert.equal(v.optional, true, `${name}.inputs.${k}.optional`);
    if ('max' in v) assert.ok(Number.isFinite(v.max) && v.type === 'float', `${name}.inputs.${k}.max`);
    if ('min' in v) assert.ok(Number.isFinite(v.min) && v.min <= v.max && typeof v.legacyBelowMin === 'string' && v.legacyBelowMin, `${name}.inputs.${k}.min`);
    if (v.worldNormal || v.generated) assert.equal(v.type, 'vector', `${name}.inputs.${k}`);
  };
  const checkOptionSpec = (name, optKey, spec, closureOnly = false) => {
    const hasEnum = 'enum' in spec;
    const hasBool = 'bool' in spec;
    const hasUnsup = 'unsupported' in spec;
    const hasElements = 'elements' in spec;
    assert.ok(!(hasEnum && hasBool), `${name}.options.${optKey}: enum 与 bool 不能同时出现`);
    assert.ok(!(hasBool && hasUnsup), `${name}.options.${optKey}: bool 选项不得同时声明 unsupported`);
    if (closureOnly) {
      assert.ok(hasEnum || hasBool, `${name}.options.${optKey}: 闭包节点选项必须为 enum 或 bool`);
      for (const k of Object.keys(spec)) {
        assert.ok(['enum', 'unsupported', 'bool'].includes(k), `${name}.options.${optKey}.${k}: 闭包节点选项不支持该键`);
      }
    }
    if (hasElements) {
      assert.ok(Array.isArray(spec.elements) && spec.elements.length === 2
        && Number.isInteger(spec.elements[0]) && Number.isInteger(spec.elements[1])
        && spec.elements[0] >= 2 && spec.elements[0] <= spec.elements[1] && spec.elements[1] <= 16,
        `${name}.options.${optKey}.elements 须为 [lo, hi] 且 2 <= lo <= hi <= 16`);
    }
    if (hasEnum) {
      assert.ok(spec.enum && typeof spec.enum === 'object' && !Array.isArray(spec.enum), `${name}.options.${optKey}.enum`);
      const unsup = spec.unsupported ?? [];
      assert.equal(new Set(unsup).size, unsup.length, `${name}.options.${optKey}.unsupported 不得重复`);
      for (const v of unsup) assert.ok(!(v in spec.enum), `${name}: ${v} 不能既支持又不支持`);
    }
    if (hasBool) {
      assert.ok(Array.isArray(spec.bool) && spec.bool.length > 0 && spec.bool.every(b => typeof b === 'boolean'), `${name}.options.${optKey}.bool`);
      assert.equal(new Set(spec.bool).size, spec.bool.length, `${name}.options.${optKey}.bool 不得重复`);
    }
  };

  const foundClosure = [];
  for (const [name, n] of Object.entries(caps.nodes).filter(([, n]) => n.status === 'supported')) {
    const outEntries = Object.entries(n.outputs);
    assert.ok(outEntries.length > 0, `${name} 至少要有一个输出`);
    const isClosureNode = outEntries.some(([, o]) => o.type === 'closure');
    const typeOf = v => (typeof v === 'string' ? v : v.type);

    if (isClosureNode) {
      foundClosure.push(name);
      assert.match(n.source, /kernel\/svm\/closure\.h/, `${name} 闭包节点出处须指向 kernel/svm/closure.h`);
      for (const [out, o] of outEntries) {
        assert.deepEqual(Object.keys(o), ['type'], `${name}.${out} 闭包输出不得含多余字段`);
        assert.equal(o.type, 'closure', `${name}.${out} 闭包节点不得混出值端口`);
      }
      for (const [k, v] of Object.entries(n.inputs)) {
        if (typeof v === 'string') {
          assert.ok(VALUE_TYPES.includes(v), `${name}.inputs.${k} 简写仅允许值类型`);
          continue;
        }
        const sorted = JSON.stringify(Object.keys(v).sort());
        if (matchKeys(v, CLOSURE_OPTIONAL_SHAPES)) {
          assert.equal(v.optional, true, `${name}.inputs.${k}.optional 必须为 true`);
          if (sorted === JSON.stringify(['optional', 'type'])) {
            assert.equal(v.type, 'closure', `${name}.inputs.${k}`);
          } else if (sorted === JSON.stringify(['optional', 'type', 'worldNormal'])) {
            assert.equal(v.type, 'vector', `${name}.inputs.${k}`);
            assert.ok(typeof v.worldNormal === 'string' && v.worldNormal.length > 0, `${name}.inputs.${k}.worldNormal`);
          } else {
            assert.equal(v.type, 'vector', `${name}.inputs.${k}`);
            assert.ok(typeof v.worldTangent === 'string' && v.worldTangent.length > 0, `${name}.inputs.${k}.worldTangent`);
          }
        } else {
          assert.ok(VALUE_TYPES.includes(typeOf(v)), `${name}.inputs.${k}`);
          checkValueInputObj(name, k, v);
        }
      }
      for (const [optKey, spec] of Object.entries(n.options ?? {})) {
        checkOptionSpec(name, optKey, spec, true);
      }
      continue;
    }

    // 值节点：严格保留原有全量校验，严禁接收 closure 端口
    assert.match(n.source, /kernel\/svm\//, `${name} 要写数学定义的出处`);
    // 凹凸节点的高度另有偏 dx、dy 两遍的占位；坐标节点（position）的 emit 里有这一遍的偏移与滤波宽度
    const extra = [...(n.bump ? [`${n.bump.height}_dx`, `${n.bump.height}_dy`] : []), ...(n.position ? ['bump_offset', 'bump_filter_width'] : [])];
    // 输入的定义：类型名，或 { type, constantOnly: 原因 }（只收常数）
    for (const [k, v] of Object.entries(n.inputs)) {
      assert.ok(VALUE_TYPES.includes(typeOf(v)), `${name}.inputs.${k}`);
      if (typeof v !== 'string') checkValueInputObj(name, k, v);
    }
    if (n.bump) for (const k of [n.bump.height, n.bump.filterWidth]) assert.equal(typeOf(n.inputs[k]), 'float', `${name}.bump 指的 ${k} 要是浮点输入`);
    if (n.bump) assert.ok(n.inputs[n.bump.filterWidth].constantOnly, `${name}：滤波宽度只收常数，要在输入的定义里写 constantOnly`);
    const keys = new Set([...Object.keys(n.options ?? {}), ...Object.keys(n.inputs), ...extra]);
    for (const [out, o] of outEntries) {
      assert.ok(VALUE_TYPES.includes(o.type), `${name}.${out}`);
      for (const [, key] of o.emit.matchAll(/\{(\w+)\}/g)) assert.ok(keys.has(key), `${name}.${out} 的 emit 里 {${key}} 不是选项也不是输入`);
    }
    for (const [optKey, spec] of Object.entries(n.options ?? {})) {
      checkOptionSpec(name, optKey, spec);
    }
  }
  assert.deepEqual([...foundClosure].sort(), [...CLOSURE_NODES].sort(), '支持的闭包节点集合应与登记的 7 个闭包节点一致');
  const constant = id => Number(svm.match(new RegExp(`const ${id}: u32 = (\\d+)u;`))?.[1]);
  for (const [op, code] of Object.entries(caps.nodes.math.options.operation.enum)) assert.equal(constant(`NODE_MATH_${op.toUpperCase()}`), code, op);
  for (const [kind, code] of Object.entries(caps.nodes.map_range.options.interpolation.enum)) assert.equal(constant(`NODE_MAP_RANGE_${kind.toUpperCase()}`), code, kind);
  for (const [op, code] of Object.entries(caps.nodes.vector_math.options.operation.enum)) assert.equal(constant(`NODE_VECTOR_MATH_${op.toUpperCase()}`), code, op);
  for (const [axis, code] of Object.entries(caps.nodes.tangent.options.axis.enum)) assert.equal(constant(`NODE_TANGENT_AXIS_${axis.toUpperCase()}`), code, axis);
});
