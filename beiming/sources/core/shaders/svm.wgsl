// SPDX-FileCopyrightText: 2009-2010 Sony Pictures Imageworks Inc., et al. All Rights Reserved.
// SPDX-FileCopyrightText: 2011-2022 Blender Foundation
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
//
// 材质节点的数学，照 Cycles（Blender v5.2.3）的 SVM 节点逐式移植。路径相对 intern/cycles/；噪声那一段取自 kernel/svm/noise.h
// （BSD-3-Clause，改编自 Open Shading Language），其余源文件都是 Apache-2.0。
// 节点图编译器（../path/src/nodegraph.rs）把材质的节点图编成对这里函数的调用，哪个节点调哪个函数写在 ../node-caps.json。
// 这个文件只拼进带节点图的内核；没有节点图的内核里没有它。用到 util.wgsl 的 safe_divide、safe_sqrtf、average、len_ccl、
// normalize_ccl、safe_normalize_fallback、make_orthonormals，与内核 ../path/shaders/hash.wgsl 的 hash_rot、hash_uint3。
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

// ------------------------------------------------------------------------------------------------
// 混合、拆合向量

// kernel/svm/color_util.h: svm_mix_blend（util/math_float3.h 的 interp：a + t·(b − a)）
fn svm_mix_blend(t: f32, col1: vec3f, col2: vec3f) -> vec3f {
  return col1 + t * (col2 - col1);
}

// 颜色混合的 MIX：kernel/svm/mix.h 的 svm_node_mix_color（混合方式只移植了 MIX，svm_mix 走 svm_mix_blend）。use_clamp 先把
// 系数夹到 0 到 1，use_clamp_result 再把结果逐分量夹到 0 到 1（svm_mix_clamp）。两种 Blender 节点共用它：
// 新版 Mix 的颜色（MixColorNode）两个开关照节点上的 clamp_factor、clamp_result；旧版 MixRGB（kernel/svm/mix.h 的 svm_node_mix
// 经 svm_mix_clamped_factor）总夹系数，勾了夹取时照 scene/shader_nodes.cpp 的 MixNode::compile 再过 NODE_MIX_CLAMP 夹结果
fn svm_node_mix_color(use_clamp: bool, use_clamp_result: bool, fac: f32, a: vec3f, b: vec3f) -> vec3f {
  let t = select(fac, min(max(fac, 0.0), 1.0), use_clamp);
  let r = svm_mix_blend(t, a, b);
  if (use_clamp_result) { return min(max(r, vec3f(0.0)), vec3f(1.0)); }
  return r;
}

// MixRGB 节点：系数总夹，use_clamp 夹结果。保留这个名字与参数表，旧节点图编出的代码与之前逐字节相同（字节数有上限）
fn svm_node_mix_blend(use_clamp: bool, fac: f32, col1: vec3f, col2: vec3f) -> vec3f {
  return svm_node_mix_color(true, use_clamp, fac, col1, col2);
}

// kernel/svm/mix.h: svm_node_mix_float（新版 Mix 的浮点）。式子是 a·(1 − t) + b·t，与颜色那支的 a + t·(b − a) 舍入不同
fn svm_node_mix_float(use_clamp: bool, fac: f32, a: f32, b: f32) -> f32 {
  let t = select(fac, min(max(fac, 0.0), 1.0), use_clamp);
  return a * (1.0 - t) + b * t;
}

// kernel/svm/mix.h: svm_node_mix_vector（新版 Mix 的向量，系数是一个数；分量各自的系数那支 NON_UNIFORM 没移植）
fn svm_node_mix_vector(use_clamp: bool, fac: f32, a: vec3f, b: vec3f) -> vec3f {
  let t = select(fac, min(max(fac, 0.0), 1.0), use_clamp);
  return a * (vec3f(1.0) - t) + b * t;
}

// kernel/svm/sepcomb_vector.h: svm_node_separate_vector（取第 index 个分量）与 svm_node_combine_vector（三个分量各写一格）
fn svm_node_separate_vector(index: u32, v: vec3f) -> f32 {
  return v[index];
}
fn svm_node_combine_vector(x: f32, y: f32, z: f32) -> vec3f {
  return vec3f(x, y, z);
}

// kernel/svm/convert.h 的 NODE_CONVERT_CF：颜色接到浮点输入时取亮度，linear_rgb_to_gray = dot(c, rgb_to_y)。
// rgb_to_y 在 Cycles 里由场景线性空间的 XYZ 矩阵算出（scene/shader.cpp）；场景包的颜色是 Rec.709 原色，取它的亮度系数。
fn svm_convert_color_to_float(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126729, 0.7151522, 0.0721750));
}

// ------------------------------------------------------------------------------------------------
// 纹理坐标与 Mapping

// kernel/util/differential.h: differential_from_compact。Cycles 的紧凑微分只有一个宽度 dD，展开成垂直于 D 的两个切向量
// （util/math_float3.h 的 make_orthonormals）各乘 dD。
struct Differential3 { dx: vec3f, dy: vec3f };
fn differential_from_compact(D: vec3f, dD: f32) -> Differential3 {
  let o = make_orthonormals(D);
  return Differential3(dD * o.a, dD * o.b);
}

// make_orthonormals chooses an axis in Cycles' Z-up frame; finite height offsets depend on that choice.
fn svm_world_to_cycles(v: vec3f) -> vec3f { return vec3f(v.x, -v.z, v.y); }
fn svm_world_from_cycles(v: vec3f) -> vec3f { return vec3f(v.x, v.z, -v.y); }

// kernel/util/differential.h: differential_transfer_compact。沿射线传输距离 ray_t 后的紧凑微分宽度。
fn differential_transfer_compact(ray_dP: f32, ray_dD: f32, ray_t: f32) -> f32 {
  return ray_dP + ray_t * ray_dD;
}

// scene/integrator.cpp:270: differential_widen_scale = min(1.0f, filter_glossy)。
// 全局参数 filter_glossy_inv 存 1 / filter_glossy（0 表示关闭），正值时还原为 min(1.0, 1.0 / filter_glossy_inv)。
fn differential_widen_scale(filter_glossy_inv: f32) -> f32 {
  if (!(filter_glossy_inv > 0.0)) { return 0.0; }
  return min(1.0, 1.0 / filter_glossy_inv);
}

// kernel/closure/bsdf.h:29-41: bsdf_get_specular_roughness_squared。
// 奇异瓣（LABEL_SINGULAR）为 0，漫反射（LABEL_DIFFUSE）为 1，微表面为 alpha_x * alpha_y = (r_x * r_y)^2。
fn bsdf_specular_roughness_squared(label: i32, sampled_roughness: vec2f) -> f32 {
  if ((label & LABEL_SINGULAR) != 0) { return 0.0; }
  if ((label & LABEL_DIFFUSE) != 0) { return 1.0; }
  let r_xy = sampled_roughness.x * sampled_roughness.y;
  return r_xy * r_xy;
}

// kernel/closure/bsdf.h:77-87: bsdf_widen_dD（kernel/integrator/shade_surface.h:589 二次弹射微分展宽）。
fn bsdf_widen_dD(prev_dD: f32, avg_roughness_squared: f32, widen_scale: f32) -> f32 {
  if (!(avg_roughness_squared > 0.0)) { return prev_dD; }
  return max(prev_dD, widen_scale * sqrt(avg_roughness_squared));
}

// kernel/svm/types.h: NodeBumpOffset
const NODE_BUMP_OFFSET_CENTER: u32 = 0u;
const NODE_BUMP_OFFSET_DX: u32 = 1u;
const NODE_BUMP_OFFSET_DY: u32 = 2u;

// kernel/svm/tex_coord.h: svm_node_tex_coord_derivative 的凹凸偏移（data.val += data.dx · bump_filter_width）。凹凸节点要高度
// 在偏一点的地方再算两遍：Cycles 建图时把高度的上游复制两份，其中的坐标节点带 NODE_BUMP_OFFSET_DX、_DY，偏的量是坐标对屏幕
// 的偏导乘凹凸节点的滤波宽度。val、dx、dy 已经在坐标所在的空间里。
fn svm_texco_bump_offset(val: vec3f, dx: vec3f, dy: vec3f, bump_offset: u32, bump_filter_width: f32) -> vec3f {
  if (bump_offset == NODE_BUMP_OFFSET_DX) { return val + dx * bump_filter_width; }
  if (bump_offset == NODE_BUMP_OFFSET_DY) { return val + dy * bump_filter_width; }
  return val;
}

// kernel/svm/mapping_util.h: svm_mapping 的 NODE_MAPPING_TYPE_POINT（只移植了这一种）。旋转矩阵照 util/transform.h 的
// euler_to_transform（三行 tx、ty、tz），transform_direction 是三行各与向量点乘一次。
fn svm_mapping_point(vector: vec3f, location: vec3f, rotation: vec3f, scale: vec3f) -> vec3f {
  let c = cos(rotation);
  let s = sin(rotation);
  let tx = vec3f(c.y * c.z, s.y * s.x * c.z - c.x * s.z, s.y * c.x * c.z + s.x * s.z);
  let ty = vec3f(c.y * s.z, s.y * s.x * s.z + c.x * c.z, s.y * c.x * s.z - s.x * c.z);
  let tz = vec3f(-s.y, c.y * s.x, c.y * c.x);
  let v = vector * scale;
  return vec3f(dot(tx, v), dot(ty, v), dot(tz, v)) + location;
}

// ------------------------------------------------------------------------------------------------
// 噪声纹理（3D、fBM）。kernel/svm/noise.h 是 BSD-3-Clause（Copyright 2009-2010 Sony Pictures Imageworks Inc., et al.；
// 2011-2022 Blender Foundation；改编自 Open Shading Language），取的是它不用 SSE 的那一支（显卡上 Cycles 也走这一支）。

// util/hash.h: hash_uint2（Bob Jenkins 的 lookup3；final 混合与 hash_uint3 相同，hash_rot、hash_uint3 在 ../path/shaders/hash.wgsl）
fn hash_uint2(kx: u32, ky: u32) -> u32 {
  var a = 0xdeadbeefu + (2u << 2u) + 13u;
  var b = a;
  var c = a;
  b += ky;
  a += kx;
  c ^= b; c -= hash_rot(b, 14u);
  a ^= c; a -= hash_rot(c, 11u);
  b ^= a; b -= hash_rot(a, 25u);
  c ^= b; c -= hash_rot(b, 16u);
  a ^= c; a -= hash_rot(c, 4u);
  b ^= a; b -= hash_rot(a, 14u);
  c ^= b; c -= hash_rot(b, 24u);
  return c;
}

// util/hash.h: uint_to_float_incl（乘的是 1 / (float)0xFFFFFFFF，即 2^-32）、hash_float2_to_float
fn hash_float2_to_float(k: vec2f) -> f32 {
  return f32(hash_uint2(bitcast<u32>(k.x), bitcast<u32>(k.y))) * (1.0 / 4294967296.0);
}

// kernel/svm/noisetex.h: random_float3_offset
fn random_float3_offset(seed: f32) -> vec3f {
  return vec3f(100.0 + hash_float2_to_float(vec2f(seed, 0.0)) * 100.0,
               100.0 + hash_float2_to_float(vec2f(seed, 1.0)) * 100.0,
               100.0 + hash_float2_to_float(vec2f(seed, 2.0)) * 100.0);
}

// kernel/svm/noise.h: fade、negate_if、grad3、tri_mix
fn noise_fade(t: f32) -> f32 {
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}
fn negate_if(val: f32, condition: u32) -> f32 {
  return select(val, -val, condition != 0u);
}
fn grad3(hash: u32, x: f32, y: f32, z: f32) -> f32 {
  let h = hash & 15u;
  let u = select(y, x, h < 8u);
  let vt = select(z, x, (h == 12u) || (h == 14u));
  let v = select(vt, y, h < 4u);
  return negate_if(u, h & 1u) + negate_if(v, h & 2u);
}
fn tri_mix(v0: f32, v1: f32, v2: f32, v3: f32, v4: f32, v5: f32, v6: f32, v7: f32, x: f32, y: f32, z: f32) -> f32 {
  let x1 = 1.0 - x;
  let y1 = 1.0 - y;
  let z1 = 1.0 - z;
  return z1 * (y1 * (v0 * x1 + v1 * x) + y * (v2 * x1 + v3 * x)) + z * (y1 * (v4 * x1 + v5 * x) + y * (v6 * x1 + v7 * x));
}

// kernel/svm/noise.h: perlin_3d（floorfrac 照 util/math_base.h：整数部分是 floorf 的结果转 int）。格点的整数坐标按位当 uint
// 交给 hash_uint3，同 Cycles 里 int 到 uint 的隐式转换。
fn perlin_3d(x: f32, y: f32, z: f32) -> f32 {
  let f = floor(vec3f(x, y, z));
  let X = bitcast<u32>(i32(f.x));
  let Y = bitcast<u32>(i32(f.y));
  let Z = bitcast<u32>(i32(f.z));
  let fx = x - f.x;
  let fy = y - f.y;
  let fz = z - f.z;
  let u = noise_fade(fx);
  let v = noise_fade(fy);
  let w = noise_fade(fz);
  return tri_mix(grad3(hash_uint3(X, Y, Z), fx, fy, fz),
                 grad3(hash_uint3(X + 1u, Y, Z), fx - 1.0, fy, fz),
                 grad3(hash_uint3(X, Y + 1u, Z), fx, fy - 1.0, fz),
                 grad3(hash_uint3(X + 1u, Y + 1u, Z), fx - 1.0, fy - 1.0, fz),
                 grad3(hash_uint3(X, Y, Z + 1u), fx, fy, fz - 1.0),
                 grad3(hash_uint3(X + 1u, Y, Z + 1u), fx - 1.0, fy, fz - 1.0),
                 grad3(hash_uint3(X, Y + 1u, Z + 1u), fx, fy - 1.0, fz - 1.0),
                 grad3(hash_uint3(X + 1u, Y + 1u, Z + 1u), fx - 1.0, fy - 1.0, fz - 1.0),
                 u, v, w);
}

// C 的 fmodf：x − n·y，n 是商向零取整，结果与 x 同号、精确（fmodf 的结果总能精确表示）。WGSL 的 %（x − y·trunc(x / y)）在
// |x| 远大于 y 时乘积与相减各舍入一次，不精确；高倍频的噪声坐标会到 1e5 以上（倍频的缩放是 lacunarity 的 detail 次方），
// 波纹扭曲细节到 31 层时到 1e12 以上。
// 分几步约简：每步 n = trunc(r / y)，r − n·y 用一次 fma 算。商超过 2^24 时 n 本身就差出好几个 1（除法有 2.5 个末位的误差），
// 只算一步、补一个 y 不够（细节 31 的波纹上差一整个 1e5）；但这一步的差 r − n·y 落在 r 与 n·y 的公共末位的不到 2^14 倍以内，
// 单精度装得下，fma 精确，|r| 每步缩小约 2^21 倍。从单精度最大的数到 2y 以内不过 6 步，循环给 8 步。已经在 (−|y|, |y|) 里的分量
// 不再动。最后还在 [|y|, 2|y|) 的减一个 y，与 x 反号的补一个 y（这两步的结果是精确的余数，装得下，加减也精确）。
fn fmodf_ccl(x: vec3f, y: f32) -> vec3f {
  let ay = abs(y);
  var r = x;
  for (var k = 0; k < 8; k++) {
    let big = abs(r) >= vec3f(ay);
    if (!any(big)) { break; }
    r = select(r, fma(-trunc(r / y), vec3f(y), r), big);
  }
  let s = select(vec3f(-1.0), vec3f(1.0), x >= vec3f(0.0));
  r = select(r, r - sign(r) * ay, abs(r) >= vec3f(ay));
  r = select(r, r + s * ay, r * s < vec3f(0.0));
  return r;
}

// 让一个已经舍入成单精度的值原样往下用：显卡编译器可以重排浮点乘法的结合次序（(a·b)·c 算成 a·(b·c)，结果差一个末位），
// 经一次编译期定不下来的整数异或就排不过去。|v.x| 不超过 3e38 时异或的是 0，值不变（超过时各分量最低位翻一下，到不了那么大）
fn pin_rounding(v: vec3f) -> vec3f {
  let z = select(0u, 1u, abs(v.x) > 3.0e38);
  return bitcast<vec3f>(bitcast<vec3u>(v) ^ vec3u(z));
}

// kernel/svm/noise.h: snoise_3d（含 noise_scale3）
fn snoise_3d(p_in: vec3f) -> f32 {
  let precision_correction = 0.5 * select(vec3f(0.0), vec3f(1.0), abs(p_in) >= vec3f(1000000.0));
  let p = fmodf_ccl(p_in, 100000.0) + precision_correction;
  return 0.9820 * perlin_3d(p.x, p.y, p.z);
}

// kernel/svm/fractal_noise.h: noise_fbm（float3 的那个；mix 照 util/math_base.h：a + t·(b − a)）
// max_octaves：倍频数 float_to_int(detail) 的上限（噪声节点先把 detail 夹到 15；波纹的扭曲不夹，由能力表限定常数的上限）
fn noise_fbm_3d(p: vec3f, detail: f32, roughness: f32, lacunarity: f32, use_normalize: bool, max_octaves: i32) -> f32 {
  var fscale = 1.0;
  var amp = 1.0;
  var maxamp = 0.0;
  var sum = 0.0;
  // float_to_int(detail)：向零取整。下限夹到 0（至少算一层）：Cycles 在 detail 不大于 −1 时一层也不算（循环 0 到 n），归一成 0/0；
  // 能力表与导出器只收不小于 0 的细节，旧场景包里写了负细节的照旧版算一层（再按余数混下一层），等于细节取小数部分时的 Cycles，
  // 不出非数值（fncheck 的 noise_fbm_3d_wave_legacy）。转整数之前先把浮点夹到 [0, max_octaves]（防超大负数转换溢出），
  // 转完再 clamp 一遍守住非数值（各家显卡对 NaN 转整数的结果不同），有效的输入结果不变
  let n = clamp(i32(min(max(detail, 0.0), f32(max_octaves))), 0, max_octaves);
  for (var i = 0; i <= n; i++) {
    let t = snoise_3d(fscale * p);
    sum += t * amp;
    maxamp += amp;
    amp *= roughness;
    fscale *= lacunarity;
  }
  let rmd = detail - floor(detail);
  if (rmd != 0.0) {
    let t = snoise_3d(fscale * p);
    let sum2 = sum + t * amp;
    if (use_normalize) {
      let a = 0.5 * sum / maxamp + 0.5;
      return a + rmd * ((0.5 * sum2 / (maxamp + amp) + 0.5) - a);
    }
    return sum + rmd * (sum2 - sum);
  }
  if (use_normalize) { return 0.5 * sum / maxamp + 0.5; }
  return sum;
}

// Noise Texture 节点的 Fac 输出：kernel/svm/noisetex.h 的 svm_node_tex_noise（dimensions = 3）与 noise_texture_3d，
// noise_select 取 NODE_NOISE_FBM（只移植了这一种；offset、gain 只有别的种类用）；Color 输出没移植。
fn svm_node_tex_noise_fbm_3d(vector: vec3f, scale: f32, detail_in: f32, roughness_in: f32, lacunarity: f32, distortion: f32, use_normalize: bool) -> f32 {
  let detail = min(max(detail_in, 0.0), 15.0);
  let roughness = max(roughness_in, 0.0);
  var p = vector * scale;
  if (distortion != 0.0) {
    p += vec3f(snoise_3d(p + random_float3_offset(0.0)) * distortion,
               snoise_3d(p + random_float3_offset(1.0)) * distortion,
               snoise_3d(p + random_float3_offset(2.0)) * distortion);
  }
  return noise_fbm_3d(p, detail, roughness, lacunarity, use_normalize, 15);
}

// ------------------------------------------------------------------------------------------------
// 波纹纹理

// kernel/svm/types.h: NodeWaveType、NodeWaveBandsDirection、NodeWaveRingsDirection、NodeWaveProfile
const NODE_WAVE_BANDS: u32 = 0u;
const NODE_WAVE_RINGS: u32 = 1u;
const NODE_WAVE_BANDS_DIRECTION_X: u32 = 0u;
const NODE_WAVE_BANDS_DIRECTION_Y: u32 = 1u;
const NODE_WAVE_BANDS_DIRECTION_Z: u32 = 2u;
const NODE_WAVE_BANDS_DIRECTION_DIAGONAL: u32 = 3u;
const NODE_WAVE_RINGS_DIRECTION_X: u32 = 0u;
const NODE_WAVE_RINGS_DIRECTION_Y: u32 = 1u;
const NODE_WAVE_RINGS_DIRECTION_Z: u32 = 2u;
const NODE_WAVE_RINGS_DIRECTION_SPHERICAL: u32 = 3u;
const NODE_WAVE_PROFILE_SIN: u32 = 0u;
const NODE_WAVE_PROFILE_SAW: u32 = 1u;
const NODE_WAVE_PROFILE_TRI: u32 = 2u;

// 波纹扭曲的倍频数上限：Cycles 不夹 detail（float_to_int(detail) + 1 层）；这里收不大于 WAVE_MAX_OCTAVES 的常数 detail
// （能力表 wave_texture 的 detail 只收常数、max 31，下限见 noise_fbm_3d），倍频数与 Cycles 相同。第 k 层的坐标是 2^k 倍，
// 细节 31 时到 1e12 以上，snoise_3d 的 fmodf_ccl 照样精确（分步约简，见那里）
const WAVE_MAX_OCTAVES: i32 = 31;

// kernel/svm/wave.h: svm_wave。扭曲那一支调 kernel/svm/fractal_noise.h 的 noise_fbm（lacunarity 2、归一），细节不夹
fn svm_wave(wave_type: u32, bands_dir: u32, rings_dir: u32, profile: u32, p_in: vec3f, distortion: f32, detail: f32, dscale: f32, droughness: f32, phase: f32) -> f32 {
  // Cycles：防止整数坐标上的精度问题。照 Cycles 一步一舍入（pin_rounding）：不挡的话显卡编译器会把 co·scale + 1e-6 合成 FMA、
  // 把 (x + 1e-6)·0.999999 拆成 fma(x, 0.999999, 9.99999e-7)（英伟达实测）、把 (y·0.999999)·dscale 重排成 y·(0.999999·dscale)
  // （苹果实测），坐标差一个末位，扭曲细节到 31 层时第 31 层把它放大 2^31 倍，落到别的格点上
  let p = pin_rounding(pin_rounding(pin_rounding(p_in) + 0.000001) * 0.999999);
  var n: f32;
  if (wave_type == NODE_WAVE_BANDS) {
    if (bands_dir == NODE_WAVE_BANDS_DIRECTION_X) { n = p.x * 20.0; }
    else if (bands_dir == NODE_WAVE_BANDS_DIRECTION_Y) { n = p.y * 20.0; }
    else if (bands_dir == NODE_WAVE_BANDS_DIRECTION_Z) { n = p.z * 20.0; }
    else { n = (p.x + p.y + p.z) * 10.0; }
  } else {
    var rp = p;
    if (rings_dir == NODE_WAVE_RINGS_DIRECTION_X) { rp *= vec3f(0.0, 1.0, 1.0); }
    else if (rings_dir == NODE_WAVE_RINGS_DIRECTION_Y) { rp *= vec3f(1.0, 0.0, 1.0); }
    else if (rings_dir == NODE_WAVE_RINGS_DIRECTION_Z) { rp *= vec3f(1.0, 1.0, 0.0); }
    n = len_ccl(rp) * 20.0;
  }
  n += phase;
  if (distortion != 0.0) {
    n += distortion * (noise_fbm_3d(p * dscale, detail, droughness, 2.0, true, WAVE_MAX_OCTAVES) * 2.0 - 1.0);
  }
  if (profile == NODE_WAVE_PROFILE_SIN) {
    return 0.5 + 0.5 * sin(n - 1.5707963267948966);
  }
  let m = n / 6.2831853071795864;
  if (profile == NODE_WAVE_PROFILE_SAW) {
    return m - floor(m);
  }
  return abs(m - floor(m + 0.5)) * 2.0;
}

// Wave Texture 节点：kernel/svm/wave.h 的 svm_node_tex_wave（坐标先乘缩放）。Fac 输出；Color 输出是三个分量都取 Fac
fn svm_node_tex_wave(wave_type: u32, bands_dir: u32, rings_dir: u32, profile: u32, co: vec3f, scale: f32, distortion: f32, detail: f32, dscale: f32, droughness: f32, phase: f32) -> f32 {
  return svm_wave(wave_type, bands_dir, rings_dir, profile, co * scale, distortion, detail, dscale, droughness, phase);
}
fn svm_node_tex_wave_color(wave_type: u32, bands_dir: u32, rings_dir: u32, profile: u32, co: vec3f, scale: f32, distortion: f32, detail: f32, dscale: f32, droughness: f32, phase: f32) -> vec3f {
  return vec3f(svm_node_tex_wave(wave_type, bands_dir, rings_dir, profile, co, scale, distortion, detail, dscale, droughness, phase));
}

// ------------------------------------------------------------------------------------------------
// Voronoi 纹理（3D、F1）

// kernel/svm/types.h: NodeVoronoiDistanceMetric（MINKOWSKI = 3 没移植）
const NODE_VORONOI_EUCLIDEAN: u32 = 0u;
const NODE_VORONOI_MANHATTAN: u32 = 1u;
const NODE_VORONOI_CHEBYCHEV: u32 = 2u;

// util/hash.h: hash_pcg3d_i 与 hash_int3_to_float3（有符号整数的乘加照二进制补码回绕，右移是算术移位）
fn hash_pcg3d_i(k: vec3i) -> vec3i {
  var v = k * vec3i(1664525) + vec3i(1013904223);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v = v ^ (v >> vec3u(16u));
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v & vec3i(0x7fffffff);
}
fn hash_int3_to_float3(k: vec3i) -> vec3f {
  // 1 / (float)0x7FFFFFFFu：0x7FFFFFFF 转成单精度是 2³¹
  return vec3f(hash_pcg3d_i(k)) * (1.0 / 2147483648.0);
}

// kernel/svm/voronoi.h: voronoi_distance 与 voronoi_distance_bound（三维）。欧氏距离的「界」是距离的平方
fn voronoi_distance_3d(metric: u32, a: vec3f, b: vec3f) -> f32 {
  if (metric == NODE_VORONOI_EUCLIDEAN) { return len_ccl(a - b); }
  if (metric == NODE_VORONOI_MANHATTAN) { let d = abs(a - b); return d.x + d.y + d.z; }
  if (metric == NODE_VORONOI_CHEBYCHEV) { return reduce_max(abs(a - b)); }
  return 0.0;
}
fn voronoi_distance_bound_3d(metric: u32, a: vec3f, b: vec3f) -> f32 {
  if (metric == NODE_VORONOI_EUCLIDEAN) { let d = a - b; return dot(d, d); }
  return voronoi_distance_3d(metric, a, b);
}

// voronoi.h 的 VoronoiOutput（三维：位置的 w 恒 0，不带）
struct VoronoiOutput3 {
  distance: f32,
  color: vec3f,
  position: vec3f,
};

// kernel/svm/voronoi.h: voronoi_f1（三维）
fn voronoi_f1_3d(metric: u32, randomness: f32, coord: vec3f) -> VoronoiOutput3 {
  let cell_f = floor(coord);
  let local = coord - cell_f;
  let cell = vec3i(cell_f);
  var min_distance = bitcast<f32>(0x7f7fffffu); // FLT_MAX
  var target_offset = vec3i(0);
  var target_position = vec3f(0.0);
  for (var k = -1; k <= 1; k++) {
    for (var j = -1; j <= 1; j++) {
      for (var i = -1; i <= 1; i++) {
        let offset = vec3i(i, j, k);
        let point = vec3f(offset) + hash_int3_to_float3(cell + offset) * randomness;
        let d = voronoi_distance_bound_3d(metric, point, local);
        if (d < min_distance) {
          target_offset = offset;
          min_distance = d;
          target_position = point;
        }
      }
    }
  }
  var o = VoronoiOutput3();
  o.distance = voronoi_distance_3d(metric, target_position, local);
  o.color = hash_int3_to_float3(cell + target_offset);
  o.position = target_position + cell_f;
  return o;
}

// Voronoi Texture 节点（3D、F1）：kernel/svm/voronoi.h 的 svm_node_tex_voronoi（夹细节、粗糙度、随机度，坐标乘缩放，
// max_distance 照度量算）与 fractal_voronoi_x_fx。三个输出各调一个包装，各自整套重算
fn svm_voronoi_f1_3d(metric: u32, use_normalize: bool, vector: vec3f, scale: f32, detail_in: f32, roughness_in: f32, lacunarity: f32, randomness_in: f32) -> VoronoiOutput3 {
  let detail = min(max(detail_in, 0.0), 15.0);
  let roughness = min(max(roughness_in, 0.0), 1.0);
  let randomness = min(max(randomness_in, 0.0), 1.0);
  let coord = vector * scale;
  let h = 0.5 + 0.5 * randomness;
  let max_distance = voronoi_distance_3d(metric, vec3f(0.0), vec3f(h, h, h));
  var amplitude = 1.0;
  var max_amplitude = 0.0;
  var fscale = 1.0;
  var out = VoronoiOutput3();
  let zero_input = detail == 0.0 || roughness == 0.0;
  // ceilf(detail)：detail 已夹到 0 到 15；非数值时各家显卡转整数不一，循环次数再夹一次（同 noise_fbm_3d）
  let n = clamp(i32(ceil(detail)), 0, 15);
  for (var i = 0; i <= n; i++) {
    let octave = voronoi_f1_3d(metric, randomness, coord * fscale);
    if (zero_input) {
      max_amplitude = 1.0;
      out = octave;
      break;
    }
    if (f32(i) <= detail) {
      max_amplitude += amplitude;
      out.distance += octave.distance * amplitude;
      out.color += octave.color * amplitude;
      out.position = out.position + amplitude * (octave.position / fscale - out.position);
      fscale *= lacunarity;
      amplitude *= roughness;
    } else {
      let remainder = detail - floor(detail);
      if (remainder != 0.0) {
        max_amplitude = max_amplitude + remainder * ((max_amplitude + amplitude) - max_amplitude);
        out.distance = out.distance + remainder * ((out.distance + octave.distance * amplitude) - out.distance);
        out.color = out.color + remainder * ((out.color + octave.color * amplitude) - out.color);
        let lerp_position = out.position + amplitude * (octave.position / fscale - out.position);
        out.position = out.position + remainder * (lerp_position - out.position);
      }
    }
  }
  if (use_normalize) {
    out.distance /= max_amplitude * max_distance;
    out.color /= max_amplitude;
  }
  out.position = select(vec3f(0.0), out.position / scale, scale != 0.0);
  return out;
}
fn svm_node_tex_voronoi_f1_3d_distance(metric: u32, use_normalize: bool, vector: vec3f, scale: f32, detail: f32, roughness: f32, lacunarity: f32, randomness: f32) -> f32 {
  return svm_voronoi_f1_3d(metric, use_normalize, vector, scale, detail, roughness, lacunarity, randomness).distance;
}
fn svm_node_tex_voronoi_f1_3d_color(metric: u32, use_normalize: bool, vector: vec3f, scale: f32, detail: f32, roughness: f32, lacunarity: f32, randomness: f32) -> vec3f {
  return svm_voronoi_f1_3d(metric, use_normalize, vector, scale, detail, roughness, lacunarity, randomness).color;
}
fn svm_node_tex_voronoi_f1_3d_position(metric: u32, use_normalize: bool, vector: vec3f, scale: f32, detail: f32, roughness: f32, lacunarity: f32, randomness: f32) -> vec3f {
  return svm_voronoi_f1_3d(metric, use_normalize, vector, scale, detail, roughness, lacunarity, randomness).position;
}

// ------------------------------------------------------------------------------------------------
// 层权重、几何法线

// 1/x 照处理器上的正确舍入：显卡的除法允许 2.5 个末位的误差，η 贴近 1 时 η 差一个末位就让 Fresnel 差到 3e-7（结果在 5e-3 上下时，
// 超过 8 个末位的 abs 的一半）。牛顿一步：残差 1 − x·r 用 fma 精确算出，修正之后与正确舍入的结果相同（正好落在两个数中间的除外）
fn recip_rn(x: f32) -> f32 {
  let r = 1.0 / x;
  return fma(fma(-x, r, 1.0), r, r);
}

// kernel/closure/bsdf_util.h: fresnel_dielectric_cos。式子同 Cycles，两处相减换成不相消的等价写法（对 Cycles 原式的有意偏离，
// 结果更接近真值）：η² − 1 写成 h = (η − 1)(η + 1)（η 贴近 1 时 η − 1 精确）；g − c 写成 h/(g + c)（g² − c² = h，g 贴近 c 时
// 不再是两个接近的数相减）。层权重的 blend 贴近 0 时 η 贴近 1，原式在这两处丢掉末位，苹果显卡上要比 8 个末位的 abs 一半还多的
// 余量才对得上；换写法之后照 8 个末位比，「η² − 1 多加 2⁻²³」这种改错也判得出（fncheck 的 svm_layer_weight_fresnel 的负对照）
fn fresnel_dielectric_cos(cosi: f32, eta: f32) -> f32 {
  let c = abs(cosi);
  let h = (eta - 1.0) * (eta + 1.0);
  var g = h + c * c;
  if (g > 0.0) {
    g = sqrt(g);
    let gpc = g + c;
    let gmc = h / gpc;
    let A = gmc / gpc;
    let B = (c * gpc - 1.0) / (c * gmc + 1.0);
    return 0.5 * A * A * (1.0 + B * B);
  }
  return 1.0;
}

// Layer Weight 节点：kernel/svm/fresnel.h 的 svm_node_layer_weight。wi 是指向来路的方向（sd->wi），backfacing 是着色点的
// SD_BACKFACING；normal 没接线时由图里的几何法线节点给着色法线（sd->N）
fn svm_layer_weight_fresnel(blend: f32, normal: vec3f, wi: vec3f, backfacing: bool) -> f32 {
  var eta = max(1.0 - blend, 1e-5);
  eta = select(recip_rn(eta), eta, backfacing);
  return fresnel_dielectric_cos(dot(wi, normal), eta);
}
fn svm_layer_weight_facing(blend_in: f32, normal: vec3f, wi: vec3f) -> f32 {
  var f = abs(dot(wi, normal));
  var blend = blend_in;
  if (blend != 0.5) {
    blend = min(max(blend, 0.0), 1.0 - 1e-5);
    blend = select(0.5 / (1.0 - blend), 2.0 * blend, blend < 0.5);
    // powf：底数 0 时 WGSL 的 pow 没定义，照 C 的 powf 写出（0 的 0 次方是 1，正数次方是 0）
    f = select(pow(f, blend), select(0.0, 1.0, blend == 0.0), f == 0.0);
  }
  return 1.0 - f;
}

// Geometry 节点的 Normal 输出：kernel/svm/geometry.h 的 svm_node_geometry（NODE_GEOM_N 取 sd->N）。北冥的世界坐标
fn svm_geometry_normal(N: vec3f) -> vec3f {
  return N;
}

// ------------------------------------------------------------------------------------------------
// 色带、向量数学、相机数据

// Blender samples both ends of 256 intervals. RGBRampNode::compile passes the sample count to SVM.
const RAMP_TABLE_SIZE: i32 = 257;

fn ramp_table_x(i: i32) -> f32 {
  return f32(i) / f32(RAMP_TABLE_SIZE - 1);
}

// 色带单段线性插值（Blender BKE_colorband_evaluate，LINEAR / RGB）：p0 <= x < p1，fac = (x − p1) / (p0 − p1)。
// x == p0 时直接返回 c0，避免显卡近似除法 (p0 - p1)/(p0 - p1) 差 1 ULP 渗入 c1。
fn ramp_linear_seg(x: f32, p0: f32, c0: vec3f, p1: f32, c1: vec3f) -> vec3f {
  if (x == p0) { return c0; }
  let fac = (x - p1) / (p0 - p1);
  return (1.0 - fac) * c1 + fac * c0;
}

// 色带交给 Cycles 时是一张 RAMP_TABLE_SIZE 格的表：Blender 同步时在 i / (RAMP_TABLE_SIZE − 1) 处求色带的颜色（Blender 的
// BKE_colorband_evaluate，不在 Cycles 源码里）。两色标（p0 ≤ p1）、线性插值、RGB 混色：不大于 p0 取 c0；不小于 p1 取 c1；
// 否则按 ramp_linear_seg 插值。
fn ramp_linear2_at(i: i32, p0: f32, c0: vec3f, p1: f32, c1: vec3f) -> vec3f {
  let x = ramp_table_x(i);
  if (x <= p0 || x >= p1) { return select(c1, c0, x <= p0); }
  return ramp_linear_seg(x, p0, c0, p1, c1);
}

// 色带查表下标两头夹（NaN 转整数在各家显卡行为不同，必须先夹到 [0, RAMP_TABLE_SIZE - 1]）。
fn ramp_table_index(f: f32) -> i32 {
  let i = clamp(i32(f), 0, RAMP_TABLE_SIZE - 1);
  return i;
}

// ColorRamp 节点的 Color 输出（2 色标）：kernel/svm/ramp.h 的 svm_node_rgb_ramp 与 rgb_ramp_lookup（插值、不外推），
// 表的格现算（ramp_linear2_at），不另存一张表。Alpha 输出没移植。
fn svm_rgb_ramp_linear2(fac: f32, p0: f32, c0: vec3f, p1: f32, c1: vec3f) -> vec3f {
  let f = min(max(fac, 0.0), 1.0) * f32(RAMP_TABLE_SIZE - 1);
  let i = ramp_table_index(f);
  let t = f - f32(i);
  var result = ramp_linear2_at(i, p0, c0, p1, c1);
  if (t > 0.0) {
    result = (1.0 - t) * result + t * ramp_linear2_at(i + 1, p0, c0, p1, c1);
  }
  return result;
}

// 多色标色带（2..16 色标，LINEAR / RGB）：每个色标打包为 vec4f(r, g, b, position)，按 position 单调不减排布；
// 实际色标数小于 16 时末尾以最后一个色标补齐（颜色与位置均同末色标，与 Blender BKE_colorband_evaluate 逐位等价，
// 含首/中/尾任意重合色标：x <= s0.w 取首色标，否则找首个严格大于 x 的色标 s_k 与 s_{k-1} 插值，找不到取末色标）。
// 全展开分支、无动态数组下标、无大结构按值传参，避免 Metal/SPIR-V 栈溢出。
fn ramp_linear16_at(
  i: i32,
  s0: vec4f, s1: vec4f, s2: vec4f, s3: vec4f,
  s4: vec4f, s5: vec4f, s6: vec4f, s7: vec4f,
  s8: vec4f, s9: vec4f, s10: vec4f, s11: vec4f,
  s12: vec4f, s13: vec4f, s14: vec4f, s15: vec4f,
) -> vec3f {
  let x = ramp_table_x(i);
  if (x <= s0.w) { return s0.xyz; }
  if (s1.w > x) { return ramp_linear_seg(x, s0.w, s0.xyz, s1.w, s1.xyz); }
  if (s2.w > x) { return ramp_linear_seg(x, s1.w, s1.xyz, s2.w, s2.xyz); }
  if (s3.w > x) { return ramp_linear_seg(x, s2.w, s2.xyz, s3.w, s3.xyz); }
  if (s4.w > x) { return ramp_linear_seg(x, s3.w, s3.xyz, s4.w, s4.xyz); }
  if (s5.w > x) { return ramp_linear_seg(x, s4.w, s4.xyz, s5.w, s5.xyz); }
  if (s6.w > x) { return ramp_linear_seg(x, s5.w, s5.xyz, s6.w, s6.xyz); }
  if (s7.w > x) { return ramp_linear_seg(x, s6.w, s6.xyz, s7.w, s7.xyz); }
  if (s8.w > x) { return ramp_linear_seg(x, s7.w, s7.xyz, s8.w, s8.xyz); }
  if (s9.w > x) { return ramp_linear_seg(x, s8.w, s8.xyz, s9.w, s9.xyz); }
  if (s10.w > x) { return ramp_linear_seg(x, s9.w, s9.xyz, s10.w, s10.xyz); }
  if (s11.w > x) { return ramp_linear_seg(x, s10.w, s10.xyz, s11.w, s11.xyz); }
  if (s12.w > x) { return ramp_linear_seg(x, s11.w, s11.xyz, s12.w, s12.xyz); }
  if (s13.w > x) { return ramp_linear_seg(x, s12.w, s12.xyz, s13.w, s13.xyz); }
  if (s14.w > x) { return ramp_linear_seg(x, s13.w, s13.xyz, s14.w, s14.xyz); }
  if (s15.w > x) { return ramp_linear_seg(x, s14.w, s14.xyz, s15.w, s15.xyz); }
  return s15.xyz;
}

// ColorRamp 节点的 Color 输出（2..16 色标，LINEAR / RGB）：照 Cycles kernel/svm/ramp.h rgb_ramp_lookup（插值、不外推）。
// 首次浮点比较前先按 IEEE-754 位型归一化非有限值（NaN / -Inf → 0，+Inf → 1），在 WGSL 有限数学假设下跨 Metal/Vulkan/DX12 确定有限。
fn svm_rgb_ramp_linear16(
  fac: f32,
  s0: vec4f, s1: vec4f, s2: vec4f, s3: vec4f,
  s4: vec4f, s5: vec4f, s6: vec4f, s7: vec4f,
  s8: vec4f, s9: vec4f, s10: vec4f, s11: vec4f,
  s12: vec4f, s13: vec4f, s14: vec4f, s15: vec4f,
) -> vec3f {
  let bits = bitcast<u32>(fac);
  let non_fin = (bits & 0x7f800000u) == 0x7f800000u;
  let safe_fac = select(fac, select(0.0, 1.0, bits == 0x7f800000u), non_fin);
  let f = min(max(safe_fac, 0.0), 1.0) * f32(RAMP_TABLE_SIZE - 1);
  let i = ramp_table_index(f);
  let t = f - f32(i);
  var result = ramp_linear16_at(i, s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15);
  if (t > 0.0) {
    result = (1.0 - t) * result + t * ramp_linear16_at(i + 1, s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14, s15);
  }
  return result;
}

// kernel/svm/types.h: NodeVectorMathType（只列移植了的）
const NODE_VECTOR_MATH_MULTIPLY: u32 = 2u;
const NODE_VECTOR_MATH_LENGTH: u32 = 9u;

// kernel/svm/math_util.h: svm_vector_math，拆成 Vector 与 Value 两个输出（svm_node_vector_math 先把两个都置零，运算只写其中一个）
fn svm_vector_math_vector(op: u32, a: vec3f, b: vec3f) -> vec3f {
  if (op == NODE_VECTOR_MATH_MULTIPLY) { return a * b; }
  return vec3f(0.0);
}
fn svm_vector_math_value(op: u32, a: vec3f, b: vec3f) -> f32 {
  if (op == NODE_VECTOR_MATH_LENGTH) { return len_ccl(a); }
  return 0.0;
}

// kernel/svm/camera.h: svm_node_camera 的 View Distance：len(transform_point(worldtocamera, P))。Cycles 的相机矩阵去掉了缩放，
// worldtocamera 是刚体变换，这个长度就是 P 到相机位置的距离。
fn svm_camera_view_distance(P: vec3f, camera_position: vec3f) -> f32 {
  return len_ccl(P - camera_position);
}

// ------------------------------------------------------------------------------------------------
// 凹凸

// util/math_base.h: signf（0 给 1）
fn signf(f: f32) -> f32 {
  return select(1.0, -1.0, f < 0.0);
}

// kernel/svm/displace.h: svm_node_set_bump。不在物体空间（use_object_space 为假）；没有置换，取 bump_state_offset 无效那一支：
// dP 由紧凑微分沿几何法线展开（differential_from_compact(sd->Ng, sd->dP)）。normal_in 是 Normal 输入（没接时是着色法线），
// scale 是 Distance 输入，h_c、h_x、h_y 是高度在中心与偏 dx、dy 处的值。
fn svm_node_set_bump(normal_world: vec3f, Ng: vec3f, dP_compact: f32, h_c: f32, h_x: f32, h_y: f32, strength_in: f32, scale_in: f32, invert: bool, bump_filter_width: f32) -> vec3f {
  let normal_in = svm_world_to_cycles(normal_world);
  let dP = differential_from_compact(svm_world_to_cycles(Ng), dP_compact);
  let Rx = cross(dP.dy, normal_in);
  let Ry = cross(normal_in, dP.dx);
  let det = dot(dP.dx, Rx);
  let surfgrad = (h_x - h_c) * Rx + (h_y - h_c) * Ry;
  let absdet = abs(det);
  let scale = select(scale_in, -scale_in, invert);
  let strength = max(strength_in, 0.0);
  var normal_out = safe_normalize_fallback(bump_filter_width * absdet * normal_in - scale * signf(det) * surfgrad, vec3f(0.0));
  if (all(normal_out == vec3f(0.0))) {
    return normal_world;
  }
  return svm_world_from_cycles(normalize_ccl(strength * normal_out + (1.0 - strength) * normal_in));
}

// ------------------------------------------------------------------------------------------------
// 切线节点（径向）

// kernel/svm/types.h:380: NodeTangentAxis
const NODE_TANGENT_AXIS_X: u32 = 0u;
const NODE_TANGENT_AXIS_Y: u32 = 1u;
const NODE_TANGENT_AXIS_Z: u32 = 2u;

// kernel/svm/tex_coord.h:345-417: svm_node_tangent 的 RADIAL 一支（kernel/geom/object.h:201-216 object_normal_transform）。
// n0、n1、n2 是逆转置矩阵 M_n 的三行，第 i 分量 dot(n_i, t) 对应 Cycles 的 transform_direction_transposed(&itfm, t)；
// N 是着色法线（sd->N）。常规非退化输入逐位同 Cycles；先做尺度无关单位化，并用缩放伴随矩阵 adj(R)*N 把 N 拉回对象空间
// 判共线（消除非等比实例缩放对 16 位法线量化误差的放大，如 x=0 的 YZ 平面加 X 缩放 10 倍），再做世界空间正交化与有限性守卫，
// 退化或非有限输入回退到确定性正交基 make_orthonormals(N).a
fn svm_node_tangent_radial(axis: u32, generated: vec3f, n0: vec3f, n1: vec3f, n2: vec3f, N: vec3f) -> vec3f {
  var tangent: vec3f;
  if (axis == NODE_TANGENT_AXIS_X) {
    tangent = vec3f(0.0, -(generated.z - 0.5), generated.y - 0.5);
  } else if (axis == NODE_TANGENT_AXIS_Y) {
    tangent = vec3f(-(generated.z - 0.5), 0.0, generated.x - 0.5);
  } else {
    tangent = vec3f(-(generated.y - 0.5), generated.x - 0.5, 0.0);
  }
  let t_obj = safe_unit_vec3(tangent);
  if (dot(t_obj, t_obj) <= 0.5 || !vec3_finite(n0) || !vec3_finite(n1) || !vec3_finite(n2) || !vec3_finite(N)) {
    return make_orthonormals(N).a;
  }
  let m_scale = max(
    max(abs(n0.x), max(abs(n0.y), abs(n0.z))),
    max(max(abs(n1.x), max(abs(n1.y), abs(n1.z))), max(abs(n2.x), max(abs(n2.y), abs(n2.z))))
  );
  if (m_scale < 1.17549435e-38) {
    return make_orthonormals(N).a;
  }
  let r0 = n0 / m_scale;
  let r1 = n1 / m_scale;
  let r2 = n2 / m_scale;
  // M_n 把对象空间法线 N_obj 映到世界空间 N，故 adj(R) * N 与 N_obj 共线；在对象空间判共线不被非等比缩放放大法线量化误差
  let u_obj = N.x * cross(r1, r2) + N.y * cross(r2, r0) + N.z * cross(r0, r1);
  let n_obj = safe_unit_vec3(u_obj);
  if (dot(n_obj, n_obj) <= 0.5) {
    return make_orthonormals(N).a;
  }
  let co = cross(t_obj, n_obj);
  if (dot(co, co) <= 1e-8) {
    return make_orthonormals(N).a;
  }
  let t_scaled = vec3f(dot(r0, t_obj), dot(r1, t_obj), dot(r2, t_obj));
  let t_unit = safe_unit_vec3(t_scaled);
  if (dot(t_unit, t_unit) <= 0.5) {
    return make_orthonormals(N).a;
  }
  let cu = cross(t_unit, N);
  if (dot(cu, cu) <= 1e-8) {
    return make_orthonormals(N).a;
  }
  let t_world = vec3f(dot(n0, tangent), dot(n1, tangent), dot(n2, tangent));
  let t_l2 = dot(t_world, t_world);
  var t_dir: vec3f;
  if (vec3_finite(t_world) && (bitcast<u32>(t_l2) & 0x7fffffffu) < 0x7f800000u && t_l2 > 1e-30) {
    t_dir = t_world / sqrt(t_l2);
  } else {
    t_dir = t_unit;
  }
  let c = cross(t_dir, N);
  let c_l2 = dot(c, c);
  var b: vec3f;
  if (vec3_finite(c) && (bitcast<u32>(c_l2) & 0x7fffffffu) < 0x7f800000u && c_l2 > 1e-30) {
    b = c / sqrt(c_l2);
  } else {
    b = safe_unit_vec3(cu);
  }
  let b2 = dot(b, b);
  if (vec3_finite(b) && b2 >= 0.99 && b2 <= 1.01) {
    return cross(N, b);
  }
  return make_orthonormals(N).a;
}
