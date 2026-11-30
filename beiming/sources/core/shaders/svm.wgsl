// SPDX-FileCopyrightText: 2011-2022 Blender Foundation
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: Apache-2.0
//
// 材质节点的数学，照 Cycles（Blender v5.2.3）的 SVM 节点逐式移植；这些源文件都是 Apache-2.0。路径相对 intern/cycles/。
// 节点图编译器（../path/src/nodegraph.rs）把材质的节点图编成对这里函数的调用，哪个节点调哪个函数写在 ../node-caps.json。
// 这个文件只拼进带节点图的内核；没有节点图的内核里没有它。用到 util.wgsl 的 safe_divide、safe_sqrtf、average。
// 枚举的数值照 Cycles 的次序（kernel/svm/types.h），只列移植了的；没列的取值编译器不会写出来。

// kernel/svm/types.h: NodeMathType
const NODE_MATH_ADD: u32 = 0u;
const NODE_MATH_SUBTRACT: u32 = 1u;
const NODE_MATH_MULTIPLY: u32 = 2u;
const NODE_MATH_DIVIDE: u32 = 3u;
const NODE_MATH_POWER: u32 = 10u;
const NODE_MATH_MINIMUM: u32 = 12u;
const NODE_MATH_MAXIMUM: u32 = 13u;
const NODE_MATH_LESS_THAN: u32 = 15u;
const NODE_MATH_GREATER_THAN: u32 = 16u;
const NODE_MATH_ABSOLUTE: u32 = 18u;
const NODE_MATH_FLOOR: u32 = 20u;
const NODE_MATH_CEIL: u32 = 21u;
const NODE_MATH_FRACTION: u32 = 22u;
const NODE_MATH_SQRT: u32 = 23u;
const NODE_MATH_SIGN: u32 = 25u;
const NODE_MATH_COMPARE: u32 = 35u;
const NODE_MATH_MULTIPLY_ADD: u32 = 36u;

// kernel/svm/types.h: NodeClampType、NodeMapRangeType（STEPPED = 1 没移植）
const NODE_CLAMP_MINMAX: u32 = 0u;
const NODE_CLAMP_RANGE: u32 = 1u;
const NODE_MAP_RANGE_LINEAR: u32 = 0u;
const NODE_MAP_RANGE_SMOOTHSTEP: u32 = 2u;
const NODE_MAP_RANGE_SMOOTHERSTEP: u32 = 3u;

// util/math_base.h: compatible_signf（signf 在 0 处给 1，这里 0 给 0）
fn compatible_signf(f: f32) -> f32 {
  if (f == 0.0) { return 0.0; }
  if (f < 0.0) { return -1.0; }
  return 1.0;
}

// util/math_base.h: safe_powf 与 compatible_powf。底数为负时取 __KERNEL_GPU__ 那一支（显卡的 pow 不收负底数）：
// 指数是偶数取 pow(−x, y)，否则取它的相反数；CPU 那一支直接调 powf，对整数指数两者同值。
fn safe_powf(a: f32, b: f32) -> f32 {
  if (a < 0.0 && b != trunc(b)) { return 0.0; }
  if (b == 0.0) { return 1.0; }
  if (a == 0.0) { return 0.0; }
  if (a < 0.0) {
    let p = pow(-a, b);
    if ((-b) % 2.0 == 0.0) { return p; }
    return -p;
  }
  return pow(a, b);
}

// kernel/svm/math_util.h: svm_math
fn svm_math(op: u32, a: f32, b: f32, c: f32) -> f32 {
  switch (op) {
    case NODE_MATH_ADD: { return a + b; }
    case NODE_MATH_SUBTRACT: { return a - b; }
    case NODE_MATH_MULTIPLY: { return a * b; }
    case NODE_MATH_DIVIDE: { return safe_divide(a, b); }
    case NODE_MATH_POWER: { return safe_powf(a, b); }
    case NODE_MATH_MINIMUM: { return min(a, b); }
    case NODE_MATH_MAXIMUM: { return max(a, b); }
    case NODE_MATH_LESS_THAN: { return f32(a < b); }
    case NODE_MATH_GREATER_THAN: { return f32(a > b); }
    case NODE_MATH_ABSOLUTE: { return abs(a); }
    case NODE_MATH_FLOOR: { return floor(a); }
    case NODE_MATH_CEIL: { return ceil(a); }
    case NODE_MATH_FRACTION: { return a - floor(a); }
    case NODE_MATH_SQRT: { return safe_sqrtf(a); }
    case NODE_MATH_SIGN: { return compatible_signf(a); }
    // FLT_EPSILON（C 标准库 float.h，2^-23）
    case NODE_MATH_COMPARE: { return f32((a == b) || (abs(a - b) <= max(c, 1.1920929e-7))); }
    case NODE_MATH_MULTIPLY_ADD: { return a * b + c; }
    default: { return 0.0; }
  }
}

// kernel/svm/clamp.h: svm_node_clamp（util/math_base.h 的 clamp 是 min(max(a, mn), mx)）
fn svm_clamp(clamp_type: u32, value: f32, mn: f32, mx: f32) -> f32 {
  if (clamp_type == NODE_CLAMP_RANGE && mn > mx) { return min(max(value, mx), mn); }
  return min(max(value, mn), mx);
}

// Math 节点：svm_math，勾了夹取时照 scene/shader_nodes.cpp 的 MathNode::expand 再过一个 MINMAX 的 Clamp 节点（0 到 1）
fn svm_node_math(op: u32, use_clamp: bool, a: f32, b: f32, c: f32) -> f32 {
  let r = svm_math(op, a, b, c);
  if (use_clamp) { return svm_clamp(NODE_CLAMP_MINMAX, r, 0.0, 1.0); }
  return r;
}

// util/math_base.h: smoothstep（三个参数的那个）
fn smoothstep_ccl(edge0: f32, edge1: f32, x: f32) -> f32 {
  if (x < edge0) { return 0.0; }
  if (x >= edge1) { return 1.0; }
  let t = (x - edge0) / (edge1 - edge0);
  return (3.0 - 2.0 * t) * (t * t);
}

// kernel/svm/map_range.h: smootherstep
fn smootherstep_ccl(edge0: f32, edge1: f32, x_in: f32) -> f32 {
  let x = min(max(safe_divide(x_in - edge0, edge1 - edge0), 0.0), 1.0);
  return x * x * x * (x * (x * 6.0 - 15.0) + 10.0);
}

// kernel/svm/map_range.h: svm_node_map_range（浮点那个；STEPPED 没移植，编译器不会给这个取值）
fn svm_map_range(range_type: u32, value: f32, from_min: f32, from_max: f32, to_min: f32, to_max: f32) -> f32 {
  if (from_max != from_min) {
    var factor = value;
    switch (range_type) {
      case NODE_MAP_RANGE_SMOOTHSTEP: {
        if (from_min > from_max) { factor = 1.0 - smoothstep_ccl(from_max, from_min, factor); }
        else { factor = smoothstep_ccl(from_min, from_max, factor); }
      }
      case NODE_MAP_RANGE_SMOOTHERSTEP: {
        if (from_min > from_max) { factor = 1.0 - smootherstep_ccl(from_max, from_min, factor); }
        else { factor = smootherstep_ccl(from_min, from_max, factor); }
      }
      default: { factor = (value - from_min) / (from_max - from_min); }
    }
    return to_min + factor * (to_max - to_min);
  }
  return 0.0;
}

// Map Range 节点：勾了夹取时照 scene/shader_nodes.cpp 的 MapRangeNode::expand 再过一个 RANGE 的 Clamp 节点（to_min 到 to_max）
fn svm_node_map_range(range_type: u32, use_clamp: bool, value: f32, from_min: f32, from_max: f32, to_min: f32, to_max: f32) -> f32 {
  let r = svm_map_range(range_type, value, from_min, from_max, to_min, to_max);
  if (use_clamp) { return svm_clamp(NODE_CLAMP_RANGE, r, to_min, to_max); }
  return r;
}

// kernel/svm/color_util.h: svm_mix_blend（util/math_float3.h 的 interp：a + t·(b − a)）
fn svm_mix_blend(t: f32, col1: vec3f, col2: vec3f) -> vec3f {
  return col1 + t * (col2 - col1);
}

// MixRGB 节点的 MIX：kernel/svm/mix.h 的 svm_node_mix 经 svm_mix_clamped_factor 把系数夹到 0 到 1；勾了夹取时照
// scene/shader_nodes.cpp 的 MixNode::compile 再过 NODE_MIX_CLAMP（svm_mix_clamp：逐分量夹到 0 到 1）
fn svm_node_mix_blend(use_clamp: bool, fac: f32, col1: vec3f, col2: vec3f) -> vec3f {
  let r = svm_mix_blend(min(max(fac, 0.0), 1.0), col1, col2);
  if (use_clamp) { return min(max(r, vec3f(0.0)), vec3f(1.0)); }
  return r;
}

// kernel/svm/convert.h 的 NODE_CONVERT_CF：颜色接到浮点输入时取亮度，linear_rgb_to_gray = dot(c, rgb_to_y)。
// rgb_to_y 在 Cycles 里由场景线性空间的 XYZ 矩阵算出（scene/shader.cpp）；场景包的颜色是 Rec.709 原色，取它的亮度系数。
fn svm_convert_color_to_float(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126729, 0.7151522, 0.0721750));
}
