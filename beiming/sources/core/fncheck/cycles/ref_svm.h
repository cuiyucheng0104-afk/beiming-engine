// 标准答案程序的材质节点一组（ref.cpp 包含它，表名 svm_table）：调 Cycles 的真函数，不抄函数体。
// 节点函数（svm_node_map_range、svm_node_clamp）从求值栈读输入：这里把输入编成常数（SVMInputFloat 直接装浮点的位），结果写到栈的第 0 格。
// 勾了夹取的 Math 与 Map Range 照 scene/shader_nodes.cpp 的 MathNode::expand、MapRangeNode::expand 接一个 Clamp 节点。
#pragma once

#include "kernel/svm/camera.h"
#include "kernel/svm/clamp.h"
#include "kernel/svm/closure.h"
#include "kernel/svm/color_util.h"
#include "kernel/svm/displace.h"
#include "kernel/svm/fresnel.h"
#include "kernel/svm/geometry.h"
#include "kernel/svm/map_range.h"
#include "kernel/svm/mapping_util.h"
#include "kernel/svm/math_util.h"
#include "kernel/svm/mix.h"
#include "kernel/svm/noisetex.h"
#include "kernel/svm/ramp_util.h"
#include "kernel/svm/sepcomb_vector.h"
#include "kernel/svm/tex_coord.h"
#include "kernel/svm/voronoi.h"
#include "kernel/svm/wave.h"
#include "kernel/util/colorspace.h"
#include "kernel/util/differential.h"

static SVMInputFloat svm_const(const float f) { return SVMInputFloat{__float_as_uint(f)}; }

static float ref_map_range(const NodeMapRangeType type, const float *i)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeMapRange node = {};
  node.range_type = type;
  node.value = svm_const(i[0]);
  node.from_min = svm_const(i[1]);
  node.from_max = svm_const(i[2]);
  node.to_min = svm_const(i[3]);
  node.to_max = svm_const(i[4]);
  node.steps = svm_const(0.0f);
  node.result_offset = 0;
  svm_node_map_range(stack, node);
  return stack[0];
}

static float ref_clamp(const NodeClampType type, const float value, const float mn, const float mx)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeClamp node = {};
  node.clamp_type = type;
  node.value = svm_const(value);
  node.min = svm_const(mn);
  node.max = svm_const(mx);
  node.result_offset = 0;
  svm_node_clamp(stack, node);
  return stack[0];
}

/* 颜色接到浮点输入时的亮度系数：场景线性空间是 Rec.709 时 scene/shader.cpp 算出的 rgb_to_y */
static void init_svm()
{
  ThreadKernelGlobalsCPU *g = reinterpret_cast<ThreadKernelGlobalsCPU *>(kg_storage);
  g->data.film.rgb_to_y = make_float4(0.2126729f, 0.7151522f, 0.0721750f, 0.0f);
}

/* ---- 第二批：坐标、Mapping、噪声、色带、向量数学、相机数据、凹凸 ----
 * 坐标节点与凹凸节点读着色点：填一个零初始化的 ShaderData 里它们读的几个成员。 */

/* 紧凑微分展开：kernel/util/differential.h 的真函数 */
static void ref_differential_from_compact(const float *i, float *o)
{
  const differential3 d = differential_from_compact(get3(i), i[3]);
  put3(o, d.dx);
  put3(o + 3, d.dy);
}

/* 紧凑微分传输：kernel/util/differential.h 的 differential_transfer_compact */
static float ref_differential_transfer_compact(const float *i)
{
  return differential_transfer_compact(i[0], zero_float3(), i[1], i[2]);
}

/* 二次弹射微分展宽：kernel/closure/bsdf.h 的 bsdf_widen_dD（配 scene/integrator.cpp:270 的 widen_scale） */
static float ref_bsdf_widen_dD(const float *i)
{
  ThreadKernelGlobalsCPU *g = reinterpret_cast<ThreadKernelGlobalsCPU *>(kg_storage);
  const float fg_inv = i[2];
  g->data.integrator.differential_widen_scale = (fg_inv > 0.0f) ? fminf(1.0f, 1.0f / fg_inv) : 0.0f;
  return bsdf_widen_dD(kg, i[0], i[1]);
}

/* 闭包粗糙度平方：kernel/closure/bsdf.h 的 bsdf_get_specular_roughness_squared */
static float ref_bsdf_specular_roughness_squared(const float *i)
{
  const int mode = int(i[0]);
  MicrofacetBsdf bsdf = {};
  if (mode == 0) {
    bsdf.type = CLOSURE_BSDF_TRANSPARENT_ID;
  }
  else if (mode == 1) {
    bsdf.type = CLOSURE_BSDF_DIFFUSE_ID;
  }
  else {
    bsdf.type = CLOSURE_BSDF_MICROFACET_GGX_ID;
    bsdf.alpha_x = i[1];
    bsdf.alpha_y = i[2];
  }
  return bsdf_get_specular_roughness_squared(reinterpret_cast<const ShaderClosure *>(&bsdf));
}

/* 坐标节点的凹凸偏移：svm_node_tex_coord_derivative 的 NODE_TEXCO_OBJECT，不经物体变换（OBJECT_NONE）。shading_position 的
 * dx 是 dPdu·du.dx + dPdv·dv.dx：dPdu、dPdv 取输入的 dx、dy，du、dv 取单位，得到的就是输入的 dx、dy。 */
static float3 ref_texco_object(const float *i, const NodeBumpOffset bump_offset)
{
  ShaderData sd = {};
  sd.P = get3(i);
  sd.dPdu = get3(i + 3);
  sd.dPdv = get3(i + 6);
  sd.du.dx = 1.0f;
  sd.dv.dy = 1.0f;
  sd.object = OBJECT_NONE;
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeTexCoord node = {};
  node.texco_type = NODE_TEXCO_OBJECT;
  node.bump_offset = bump_offset;
  node.store_derivatives = 0;
  node.out_offset = 0;
  node.bump_filter_width = i[9];
  svm_node_tex_coord_derivative(kg, &sd, PathRayVisibility(0), stack, node, 0);
  return stack_load_float3(stack, 0);
}

/* Noise Texture 节点（3D、fBM），Vector 放在栈的第 0 到 2 格，其余输入编成常数；Fac 写到第 3 格 */
static float ref_noise_fbm_3d(const float *i, const bool normalize)
{
  float stack[SVM_STACK_SIZE] = {};
  stack_store_float3(stack, 0, get3(i));
  SVMNodeTexNoise node = {};
  node.dimensions = 3;
  node.noise_type = NODE_NOISE_FBM;
  node.normalize = normalize;
  node.w = svm_const(0.0f);
  node.scale = svm_const(i[3]);
  node.detail = svm_const(i[4]);
  node.roughness = svm_const(i[5]);
  node.lacunarity = svm_const(i[6]);
  node.offset = svm_const(0.0f);
  node.gain = svm_const(1.0f);
  node.distortion = svm_const(i[7]);
  node.vector = 0;
  node.value_offset = 3;
  node.color_offset = SVM_STACK_INVALID;
  svm_node_tex_noise(stack, node);
  return stack[3];
}

/* 色带：Blender 同步色带时将 RAMP_TABLE_SIZE 个区间的两个端点都纳入表。表照 Blender 同步色带时的取法建（两个色标、
 * 线性；Blender 的 BKE_colorband_evaluate 不在 Cycles 源码里，这一段与 svm.wgsl 的 ramp_linear2_at 同一个式子） */
static float3 ref_ramp(const float *i)
{
  const float p0 = i[1], p1 = i[5];
  const float3 c0 = get3(i + 2), c1 = get3(i + 6);
  packed_float3 table[RAMP_TABLE_SIZE + 1];
  for (int k = 0; k <= RAMP_TABLE_SIZE; k++) {
    const float x = float(k) / float(RAMP_TABLE_SIZE);
    float3 c;
    if (x <= p0) {
      c = c0;
    }
    else if (x >= p1) {
      c = c1;
    }
    else {
      const float fac = (x - p1) / (p0 - p1);
      c = (1.0f - fac) * c1 + fac * c0;
    }
    table[k] = c;
  }
  return rgb_ramp_lookup(table, i[0], true, false, RAMP_TABLE_SIZE + 1);
}

/* 多色标色带（2..16 色标，LINEAR / RGB）：i[0]=fac，i[1]=实际色标数 count（2..16），
 * i[2 + 4*s .. 2 + 4*s + 3] = (r, g, b, position)。表照 Blender BKE_colorband_evaluate 只读前 count 个色标，
 * 查表调 Cycles 真函数 rgb_ramp_lookup（插值、不外推）。 */
static float3 ref_ramp16(const float *i)
{
  const int count = clamp(int(i[1]), 2, 16);
  float pos[16];
  float3 col[16];
  for (int s = 0; s < count; s++) {
    col[s] = get3(i + 2 + 4 * s);
    pos[s] = i[2 + 4 * s + 3];
  }
  packed_float3 table[RAMP_TABLE_SIZE + 1];
  for (int k = 0; k <= RAMP_TABLE_SIZE; k++) {
    const float x = float(k) / float(RAMP_TABLE_SIZE);
    float3 c;
    if (x <= pos[0]) {
      c = col[0];
    }
    else {
      int a = 0;
      for (; a < count; a++) {
        if (pos[a] > x) {
          break;
        }
      }
      if (a == count) {
        c = col[count - 1];
      }
      else {
        const float fac = (x - pos[a]) / (pos[a - 1] - pos[a]);
        c = (1.0f - fac) * col[a] + fac * col[a - 1];
      }
    }
    table[k] = c;
  }
  return rgb_ramp_lookup(table, i[0], true, false, RAMP_TABLE_SIZE + 1);
}

/* 相机数据的 View Distance：worldtocamera 取「平移到 t = i[3..5]、照 i[6..8] 的欧拉角转 R」的相机矩阵的逆，即 [Rᵀ | −Rᵀ·t]
 * （transform_inverse 要宿主一侧的库，刚体变换的逆直接写） */
static float ref_camera_distance(const float *i)
{
  ThreadKernelGlobalsCPU *g = reinterpret_cast<ThreadKernelGlobalsCPU *>(kg_storage);
  const Transform r = euler_to_transform(get3(i + 6));
  const float3 t = get3(i + 3);
  Transform w;
  w.x = make_float4(r.x.x, r.y.x, r.z.x, 0.0f);
  w.y = make_float4(r.x.y, r.y.y, r.z.y, 0.0f);
  w.z = make_float4(r.x.z, r.y.z, r.z.z, 0.0f);
  w.x.w = -dot(make_float3(w.x), t);
  w.y.w = -dot(make_float3(w.y), t);
  w.z.w = -dot(make_float3(w.z), t);
  g->data.cam.worldtocamera = w;
  ShaderData sd = {};
  sd.P = get3(i);
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeCamera node = {};
  node.vector_offset = SVM_STACK_INVALID;
  node.zdepth_offset = SVM_STACK_INVALID;
  node.distance_offset = 0;
  svm_node_camera(kg, &sd, stack, node);
  return stack[0];
}

/* 凹凸：svm_node_set_bump 的真函数。linked_normal 为假时 Normal 不接（取 sd->N），为真时从栈第 6..8 格读取显式 Normal 输入
 * （且 sd->N 填与输入法线不同的哨兵值，验证串联法线完全经 normal_offset 读入）。 */
static float3 ref_bump(const float *i, const bool invert, const bool linked_normal = false)
{
  ShaderData sd = {};
  // The graph supplies Y-up normals; the Cycles kernel constructs its tangent frame in Z-up.
  const float3 normal = make_float3(i[0], -i[2], i[1]);
  sd.N = linked_normal ? make_float3(0.0f, 0.0f, 1.0f) : normal;
  sd.Ng = make_float3(i[3], -i[5], i[4]);
  sd.dP = i[6];
  float stack[SVM_STACK_SIZE] = {};
  stack[0] = i[7];
  stack[1] = i[8];
  stack[2] = i[9];
  if (linked_normal) {
    stack_store_float3(stack, 6, normal);
  }
  SVMNodeSetBump node = {};
  node.strength = svm_const(i[10]);
  node.scale = svm_const(i[11]);
  node.bump_filter_width = i[12];
  node.normal_offset = linked_normal ? 6 : SVM_STACK_INVALID;
  node.invert = invert;
  node.use_object_space = 0;
  node.center_offset = 0;
  node.dx_offset = 1;
  node.dy_offset = 2;
  node.out_offset = 3;
  node.bump_state_offset = SVM_STACK_INVALID;
  svm_node_set_bump<KERNEL_FEATURE_NODE_BUMP>(kg, &sd, stack, node);
  const float3 n = stack_load_float3(stack, 3);
  return make_float3(n.x, n.z, -n.y);
}

static float3 ref_vector_math_vector(const NodeVectorMathType type, const float *i)
{
  float value = 0.0f;
  float3 vector = zero_float3();
  svm_vector_math(&value, &vector, type, get3(i), get3(i + 3), zero_float3(), 0.0f);
  return vector;
}

static float ref_vector_math_value(const NodeVectorMathType type, const float *i)
{
  float value = 0.0f;
  float3 vector = zero_float3();
  svm_vector_math(&value, &vector, type, get3(i), get3(i + 3), zero_float3(), 0.0f);
  return value;
}

/* ---- 第三批：新版 Mix（浮点、向量、颜色）与拆合向量：kernel/svm/mix.h、sepcomb_vector.h 的真节点函数，输入编成常数 ---- */

static SVMInputFloat3 svm_const3(const float *v) { return SVMInputFloat3{svm_const(v[0]), svm_const(v[1]), svm_const(v[2])}; }

/* 颜色：factor、a、b 在 i[0]、i[1..3]、i[4..6]；混合方式 MIX */
static float3 ref_mix_color(const float *i, const bool clamp_factor, const bool clamp_result)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeMixColor node = {};
  node.blend_type = NODE_MIX_BLEND;
  node.fac = svm_const(i[0]);
  node.a = svm_const3(i + 1);
  node.b = svm_const3(i + 4);
  node.use_clamp = clamp_factor;
  node.use_clamp_result = clamp_result;
  node.result_offset = 0;
  svm_node_mix_color(stack, node);
  return stack_load_float3(stack, 0);
}

static float ref_mix_float(const float *i, const bool clamp_factor)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeMixFloat node = {};
  node.fac = svm_const(i[0]);
  node.a = svm_const(i[1]);
  node.b = svm_const(i[2]);
  node.use_clamp = clamp_factor;
  node.result_offset = 0;
  svm_node_mix_float(stack, node);
  return stack[0];
}

static float3 ref_mix_vector(const float *i, const bool clamp_factor)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeMixVector node = {};
  node.fac = svm_const(i[0]);
  node.a = svm_const3(i + 1);
  node.b = svm_const3(i + 4);
  node.use_clamp = clamp_factor;
  node.result_offset = 0;
  svm_node_mix_vector(stack, node);
  return stack_load_float3(stack, 0);
}

/* Separate XYZ：scene/shader_nodes.cpp 的 SeparateXYZNode::compile 每个分量发一个节点，这里只发第 index 个 */
static float ref_separate(const float *i, const uint8_t index)
{
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeSeparateVector node = {};
  node.vector = svm_const3(i);
  node.vector_index = index;
  node.out_offset = 0;
  svm_node_separate_vector<float3>(stack, node);
  return stack[0];
}

/* Combine XYZ：CombineXYZNode::compile 发三个节点，各写输出的一格 */
static float3 ref_combine(const float *i)
{
  float stack[SVM_STACK_SIZE] = {};
  for (uint8_t k = 0; k < 3; k++) {
    SVMNodeCombineVector node = {};
    node.in = svm_const(i[k]);
    node.vector_index = k;
    node.out_offset = 0;
    svm_node_combine_vector<float3>(stack, node);
  }
  return stack_load_float3(stack, 0);
}

/* ---- 第四批：波纹、Voronoi（三维、F1）、层权重：wave.h、voronoi.h、fresnel.h 的真节点函数 ---- */

/* Wave Texture：坐标在栈的第 0 到 2 格，其余输入编成常数（i[3..8]：scale、distortion、detail、dscale、droughness、phase）；Fac 写第 3 格 */
static float ref_wave(const float *i, const NodeWaveType type, const NodeWaveBandsDirection bands, const NodeWaveRingsDirection rings,
                      const NodeWaveProfile profile)
{
  float stack[SVM_STACK_SIZE] = {};
  stack_store_float3(stack, 0, get3(i));
  SVMNodeTexWave node = {};
  node.wave_type = type;
  node.bands_direction = bands;
  node.rings_direction = rings;
  node.profile = profile;
  node.scale = svm_const(i[3]);
  node.distortion = svm_const(i[4]);
  node.detail = svm_const(i[5]);
  node.dscale = svm_const(i[6]);
  node.droughness = svm_const(i[7]);
  node.phase = svm_const(i[8]);
  node.co = 0;
  node.fac_offset = 3;
  node.color_offset = SVM_STACK_INVALID;
  svm_node_tex_wave(stack, node);
  return stack[3];
}

/* Voronoi Texture（三维、F1）：坐标在栈的第 0 到 2 格，i[3..7] 是 scale、detail、roughness、lacunarity、randomness；
 * 输出距离（第 3 格）、颜色（4 到 6）、位置（7 到 9）。VORONOI_EXTRA 那一位打开（三维要它） */
static void ref_voronoi(const float *i, float *o, const NodeVoronoiDistanceMetric metric, const bool normalize)
{
  float stack[SVM_STACK_SIZE] = {};
  stack_store_float3(stack, 0, get3(i));
  SVMNodeTexVoronoi node = {};
  node.dimensions = 3;
  node.feature = NODE_VORONOI_F1;
  node.metric = metric;
  node.w = svm_const(0.0f);
  node.scale = svm_const(i[3]);
  node.detail = svm_const(i[4]);
  node.roughness = svm_const(i[5]);
  node.lacunarity = svm_const(i[6]);
  node.smoothness = svm_const(1.0f);
  node.exponent = svm_const(0.5f);
  node.randomness = svm_const(i[7]);
  node.normalize = normalize;
  node.coord = 0;
  node.distance_offset = 3;
  node.color_offset = 4;
  node.position_offset = 7;
  node.w_out_offset = SVM_STACK_INVALID;
  node.radius_offset = SVM_STACK_INVALID;
  svm_node_tex_voronoi<KERNEL_FEATURE_NODE_VORONOI_EXTRA>(stack, node);
  o[0] = stack[3];
  put3(o + 1, stack_load_float3(stack, 4));
  put3(o + 4, stack_load_float3(stack, 7));
}

/* Layer Weight：着色点的 wi（i[3..5]）与 N（不接 Normal 时取它；这里接上 i[0..2] 的法线，放在栈的第 0 到 2 格），
 * blend 是 i[6]，i[7] 不为 0 时着色点打在背面 */
static float ref_layer_weight(const float *i, const NodeBlendWeightType type)
{
  ShaderData sd = {};
  sd.wi = get3(i + 3);
  sd.N = make_float3(0.0f, 0.0f, 1.0f);
  sd.flag = (i[7] != 0.0f) ? SD_BACKFACING : 0;
  float stack[SVM_STACK_SIZE] = {};
  stack_store_float3(stack, 0, get3(i));
  SVMNodeLayerWeight node = {};
  node.weight_type = type;
  node.blend = svm_const(i[6]);
  node.normal_offset = 0;
  node.out_offset = 3;
  svm_node_layer_weight(&sd, stack, node);
  return stack[3];
}

/* 切线节点（径向）：调真的 svm_node_tangent<float3>。物体 0 的 itfm 三列取 n0、n1、n2（即逆转置矩阵的三行，
 * transform_direction_transposed(&itfm, t) 的第 k 分量就是 dot(n_k, t)）；属性表留空哨兵，让 svm_node_tangent 落到
 * shading_position(sd) = sd->P，于是把 generated 放进 sd->P；着色法线放进 sd->N */
static KernelObject tangent_object;
static AttributeMap tangent_attr_map = {};
static float3 ref_tangent_radial(const float *i, const NodeTangentAxis axis)
{
  ThreadKernelGlobalsCPU *g = reinterpret_cast<ThreadKernelGlobalsCPU *>(kg_storage);
  const float3 n0 = get3(i + 3), n1 = get3(i + 6), n2 = get3(i + 9);
  tangent_object = {};
  tangent_object.itfm = make_transform(
      n0.x, n1.x, n2.x, 0.0f,
      n0.y, n1.y, n2.y, 0.0f,
      n0.z, n1.z, n2.z, 0.0f);
  tangent_object.attribute_map_offset = 0;
  g->objects.data = &tangent_object;
  g->objects.width = 1;
  g->attributes_map.data = &tangent_attr_map;
  g->attributes_map.width = 1;
  ShaderData sd = {};
  sd.object = 0;
  sd.prim = 0;
  sd.P = get3(i);
  sd.N = get3(i + 12);
  float stack[SVM_STACK_SIZE] = {};
  SVMNodeTangent node = {};
  node.direction_type = NODE_TANGENT_RADIAL;
  node.axis = axis;
  node.attr = ATTR_STD_GENERATED;
  node.tangent_offset = 0;
  svm_node_tangent<float3>(kg, &sd, stack, node);
  return stack_load_float3(stack, 0);
}

static const Entry svm_table[] = {
    {"svm_math_add", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_ADD, i[0], i[1], i[2]); }},
    {"svm_math_subtract", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_SUBTRACT, i[0], i[1], i[2]); }},
    {"svm_math_multiply", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_MULTIPLY, i[0], i[1], i[2]); }},
    {"svm_math_divide", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_DIVIDE, i[0], i[1], i[2]); }},
    {"svm_math_power", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_POWER, i[0], i[1], i[2]); }},
    {"svm_math_minimum", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_MINIMUM, i[0], i[1], i[2]); }},
    {"svm_math_maximum", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_MAXIMUM, i[0], i[1], i[2]); }},
    {"svm_math_less_than", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_LESS_THAN, i[0], i[1], i[2]); }},
    {"svm_math_greater_than", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_GREATER_THAN, i[0], i[1], i[2]); }},
    {"svm_math_absolute", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_ABSOLUTE, i[0], i[1], i[2]); }},
    {"svm_math_floor", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_FLOOR, i[0], i[1], i[2]); }},
    {"svm_math_ceil", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_CEIL, i[0], i[1], i[2]); }},
    {"svm_math_fraction", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_FRACTION, i[0], i[1], i[2]); }},
    {"svm_math_sqrt", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_SQRT, i[0], i[1], i[2]); }},
    {"svm_math_sign", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_SIGN, i[0], i[1], i[2]); }},
    {"svm_math_compare", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_COMPARE, i[0], i[1], i[2]); }},
    {"svm_math_multiply_add", 3, 1, [](const float *i, float *o) { o[0] = svm_math(NODE_MATH_MULTIPLY_ADD, i[0], i[1], i[2]); }},
    {"svm_node_math_clamped", 3, 1, [](const float *i, float *o) { o[0] = ref_clamp(NODE_CLAMP_MINMAX, svm_math(NODE_MATH_MULTIPLY_ADD, i[0], i[1], i[2]), 0.0f, 1.0f); }},
    {"svm_clamp_minmax", 3, 1, [](const float *i, float *o) { o[0] = ref_clamp(NODE_CLAMP_MINMAX, i[0], i[1], i[2]); }},
    {"svm_clamp_range", 3, 1, [](const float *i, float *o) { o[0] = ref_clamp(NODE_CLAMP_RANGE, i[0], i[1], i[2]); }},
    {"svm_map_range_linear", 5, 1, [](const float *i, float *o) { o[0] = ref_map_range(NODE_MAP_RANGE_LINEAR, i); }},
    {"svm_map_range_smoothstep", 5, 1, [](const float *i, float *o) { o[0] = ref_map_range(NODE_MAP_RANGE_SMOOTHSTEP, i); }},
    {"svm_map_range_smootherstep", 5, 1, [](const float *i, float *o) { o[0] = ref_map_range(NODE_MAP_RANGE_SMOOTHERSTEP, i); }},
    {"svm_node_map_range_clamped", 5, 1, [](const float *i, float *o) { o[0] = ref_clamp(NODE_CLAMP_RANGE, ref_map_range(NODE_MAP_RANGE_LINEAR, i), i[3], i[4]); }},
    {"svm_node_mix_blend", 7, 3, [](const float *i, float *o) { put3(o, svm_mix_clamped_factor(NODE_MIX_BLEND, i[0], get3(i + 1), get3(i + 4))); }},
    {"svm_node_mix_blend_clamped", 7, 3, [](const float *i, float *o) {
       put3(o, svm_mix(NODE_MIX_CLAMP, 0.0f, svm_mix_clamped_factor(NODE_MIX_BLEND, i[0], get3(i + 1), get3(i + 4)), zero_float3()));
     }},
    {"svm_node_mix_color", 7, 3, [](const float *i, float *o) { put3(o, ref_mix_color(i, false, false)); }},
    {"svm_node_mix_color_clamped", 7, 3, [](const float *i, float *o) { put3(o, ref_mix_color(i, true, true)); }},
    {"svm_node_mix_float", 3, 1, [](const float *i, float *o) { o[0] = ref_mix_float(i, false); }},
    {"svm_node_mix_float_clamped", 3, 1, [](const float *i, float *o) { o[0] = ref_mix_float(i, true); }},
    {"svm_node_mix_vector", 7, 3, [](const float *i, float *o) { put3(o, ref_mix_vector(i, false)); }},
    {"svm_node_mix_vector_clamped", 7, 3, [](const float *i, float *o) { put3(o, ref_mix_vector(i, true)); }},
    {"svm_node_separate_vector_x", 3, 1, [](const float *i, float *o) { o[0] = ref_separate(i, 0); }},
    {"svm_node_separate_vector_y", 3, 1, [](const float *i, float *o) { o[0] = ref_separate(i, 1); }},
    {"svm_node_separate_vector_z", 3, 1, [](const float *i, float *o) { o[0] = ref_separate(i, 2); }},
    {"svm_node_combine_vector", 3, 3, [](const float *i, float *o) { put3(o, ref_combine(i)); }},
    {"svm_node_tex_wave_bands_x", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_bands_y", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_Y, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_bands_z", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_Z, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_bands_diagonal", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_DIAGONAL, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_rings_x", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_RINGS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_rings_y", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_RINGS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_Y, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_rings_z", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_RINGS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_Z, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_rings_spherical", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_RINGS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_SPHERICAL, NODE_WAVE_PROFILE_SIN); }},
    {"svm_node_tex_wave_saw", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SAW); }},
    {"svm_node_tex_wave_tri", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_X, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_TRI); }},
    {"svm_node_tex_wave_distorted", 9, 1, [](const float *i, float *o) { o[0] = ref_wave(i, NODE_WAVE_BANDS, NODE_WAVE_BANDS_DIRECTION_Z, NODE_WAVE_RINGS_DIRECTION_X, NODE_WAVE_PROFILE_SIN); }},
    {"svm_voronoi_f1_3d_euclidean", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_EUCLIDEAN, false); }},
    {"svm_voronoi_f1_3d_euclidean_normalized", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_EUCLIDEAN, true); }},
    {"svm_voronoi_f1_3d_manhattan", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_MANHATTAN, false); }},
    {"svm_voronoi_f1_3d_manhattan_normalized", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_MANHATTAN, true); }},
    {"svm_voronoi_f1_3d_chebychev", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_CHEBYCHEV, false); }},
    {"svm_voronoi_f1_3d_chebychev_normalized", 8, 7, [](const float *i, float *o) { ref_voronoi(i, o, NODE_VORONOI_CHEBYCHEV, true); }},
    {"noise_fbm_3d_wave", 5, 1, [](const float *i, float *o) { o[0] = noise_fbm(get3(i), i[3], i[4], 2.0f, true); }},
    /* 旧场景包的负细节（核心照旧版算一层，Cycles 在 detail ≤ −1 时一层也不算、归一成 0/0）：旧版的结果等于细节取小数部分
     * detail − floorf(detail) 时 Cycles 的结果（倍频数 0、余数相同），标准答案照这个换算再调真的 noise_fbm */
    {"noise_fbm_3d_wave_legacy", 5, 1, [](const float *i, float *o) { o[0] = noise_fbm(get3(i), i[3] - floorf(i[3]), i[4], 2.0f, true); }},
    /* snoise_3d 的取余：标准答案程序的 fmodf 是精确的（shim/util/optimization.h 那一支，同 Cycles 显卡内核） */
    {"fmodf_ccl", 3, 3, [](const float *i, float *o) { put3(o, make_float3(fmodf(i[0], 100000.0f), fmodf(i[1], 100000.0f), fmodf(i[2], 100000.0f))); }},
    {"svm_layer_weight_fresnel", 8, 1, [](const float *i, float *o) { o[0] = ref_layer_weight(i, NODE_LAYER_WEIGHT_FRESNEL); }},
    {"svm_layer_weight_facing", 8, 1, [](const float *i, float *o) { o[0] = ref_layer_weight(i, NODE_LAYER_WEIGHT_FACING); }},
    {"svm_geometry_normal", 3, 3, [](const float *i, float *o) { ShaderData sd = {}; sd.N = get3(i); float stack[SVM_STACK_SIZE] = {}; SVMNodeGeometry node = {}; node.geom_type = NODE_GEOM_N; node.out_offset = 0; svm_node_geometry<float3>(kg, &sd, stack, node); put3(o, stack_load_float3(stack, 0)); }},
    {"svm_convert_color_to_float", 3, 1, [](const float *i, float *o) { o[0] = linear_rgb_to_gray(kg, get3(i)); }},
    {"differential_from_compact", 4, 6, ref_differential_from_compact},
    {"differential_transfer_compact", 3, 1, [](const float *i, float *o) { o[0] = ref_differential_transfer_compact(i); }},
    {"bsdf_widen_dD", 3, 1, [](const float *i, float *o) { o[0] = ref_bsdf_widen_dD(i); }},
    {"bsdf_specular_roughness_squared", 3, 1, [](const float *i, float *o) { o[0] = ref_bsdf_specular_roughness_squared(i); }},
    {"svm_texco_bump_offset_dx", 10, 3, [](const float *i, float *o) { put3(o, ref_texco_object(i, NODE_BUMP_OFFSET_DX)); }},
    {"svm_texco_bump_offset_dy", 10, 3, [](const float *i, float *o) { put3(o, ref_texco_object(i, NODE_BUMP_OFFSET_DY)); }},
    {"svm_mapping_point", 12, 3, [](const float *i, float *o) { put3(o, svm_mapping(NODE_MAPPING_TYPE_POINT, get3(i), get3(i + 3), get3(i + 6), get3(i + 9))); }},
    {"svm_node_tex_noise_fbm_3d", 8, 1, [](const float *i, float *o) { o[0] = ref_noise_fbm_3d(i, true); }},
    {"svm_node_tex_noise_fbm_3d_raw", 8, 1, [](const float *i, float *o) { o[0] = ref_noise_fbm_3d(i, false); }},
    {"svm_node_tex_noise_fbm_3d_distorted", 8, 1, [](const float *i, float *o) { o[0] = ref_noise_fbm_3d(i, true); }},
    {"svm_rgb_ramp_linear2", 9, 3, [](const float *i, float *o) { put3(o, ref_ramp(i)); }},
    {"svm_rgb_ramp_linear16", 66, 3, [](const float *i, float *o) { put3(o, ref_ramp16(i)); }},
    {"svm_vector_math_multiply", 6, 3, [](const float *i, float *o) { put3(o, ref_vector_math_vector(NODE_VECTOR_MATH_MULTIPLY, i)); }},
    {"svm_vector_math_length", 6, 1, [](const float *i, float *o) { o[0] = ref_vector_math_value(NODE_VECTOR_MATH_LENGTH, i); }},
    {"svm_camera_view_distance", 9, 1, [](const float *i, float *o) { o[0] = ref_camera_distance(i); }},
    {"svm_node_set_bump", 13, 3, [](const float *i, float *o) { put3(o, ref_bump(i, false)); }},
    {"svm_node_set_bump_inverted", 13, 3, [](const float *i, float *o) { put3(o, ref_bump(i, true)); }},
    {"svm_node_set_bump_linked_normal", 13, 3, [](const float *i, float *o) { put3(o, ref_bump(i, false, true)); }},
    {"svm_node_tangent_radial_x", 15, 3, [](const float *i, float *o) { put3(o, ref_tangent_radial(i, NODE_TANGENT_AXIS_X)); }},
    {"svm_node_tangent_radial_y", 15, 3, [](const float *i, float *o) { put3(o, ref_tangent_radial(i, NODE_TANGENT_AXIS_Y)); }},
    {"svm_node_tangent_radial_z", 15, 3, [](const float *i, float *o) { put3(o, ref_tangent_radial(i, NODE_TANGENT_AXIS_Z)); }},
    {"principled_volume_coeffs", 11, 9, [](const float *i, float *o) {
       ShaderData sd = {};
       sd.object = OBJECT_NONE;
       sd.flag = SD_IS_VOLUME_SHADER_EVAL;
       sd.num_closure_left = MAX_CLOSURE;
       float stack[SVM_STACK_SIZE] = {};
       SVMNodePrincipledVolume node = {};
       node.absorption_color = {svm_const(i[4]), svm_const(i[5]), svm_const(i[6])};
       node.emission_color = {svm_const(i[8]), svm_const(i[9]), svm_const(i[10])};
       node.blackbody_tint = {svm_const(1.0f), svm_const(1.0f), svm_const(1.0f)};
       node.density = svm_const(i[3]);
       node.anisotropy = svm_const(0.0f);
       node.emission = svm_const(i[7]);
       node.blackbody = svm_const(0.0f);
       node.temperature = svm_const(1000.0f);
       node.attr_density = ATTR_STD_NONE;
       node.attr_color = ATTR_STD_NONE;
       node.attr_temperature = ATTR_STD_NONE;
       node.mix_weight_offset = SVM_STACK_INVALID;
       svm_node_principled_volume<SHADER_TYPE_VOLUME>(
           kg, &sd, stack, max(get3(i), zero_float3()), node, PATH_RAY_VISIBILITY_CAMERA);
       const Spectrum sigma_t = (sd.flag & SD_EXTINCTION) ? sd.closure_transparent_extinction : zero_spectrum();
       Spectrum sigma_s = zero_spectrum();
       for (int c = 0; c < sd.num_closure; c++) {
         HenyeyGreensteinVolume hg = {};
         memcpy(&hg, &sd.closure[c], sizeof(hg));
         if (CLOSURE_IS_VOLUME(hg.type)) {
           sigma_s += hg.weight;
         }
       }
       const Spectrum emission = (sd.flag & SD_EMISSION) ? sd.closure_emission_background : zero_spectrum();
       put3(o, sigma_t);
       put3(o + 3, sigma_s);
       put3(o + 6, emission);
     }},
    /* 自发光、透明与混合闭包权重（调 Cycles kernel/svm/closure.h 与 bsdf_transparent.h / surface_shader.h 真函数） */
    {"svm_closure_emission_weight", 5, 3, [](const float *i, float *o) {
       const float mix_weight = i[4];
       if (mix_weight <= 0.0f) {
         put3(o, zero_float3());
         return;
       }
       ShaderData sd = {};
       float stack[SVM_STACK_SIZE] = {};
       stack[0] = mix_weight;
       const float3 color = max(get3(i), zero_float3());
       const float strength = fmaxf(i[3], 0.0f);
       Spectrum closure_weight = zero_spectrum();
       SVMNodeEmissionWeight wn = {};
       wn.color = {svm_const(color.x), svm_const(color.y), svm_const(color.z)};
       wn.strength = svm_const(strength);
       svm_node_emission_weight(stack, &closure_weight, wn);
       SVMNodeClosureEmission en = {};
       en.mix_weight_offset = 0;
       svm_node_closure_emission(kg, &sd, stack, closure_weight, en);
       put3(o, (sd.flag & SD_EMISSION) ? sd.closure_emission_background : zero_spectrum());
     }},
    {"svm_closure_transparent_weight", 4, 3, [](const float *i, float *o) {
       const float mix_weight = i[3];
       if (mix_weight <= 0.0f) {
         put3(o, zero_float3());
         return;
       }
       ShaderData sd = {};
       sd.num_closure_left = MAX_CLOSURE;
       const Spectrum weight = rgb_to_spectrum(max(get3(i), zero_float3())) * mix_weight;
       bsdf_transparent_setup(&sd, weight, 0);
       put3(o, (sd.flag & SD_TRANSPARENT) ? sd.closure_transparent_extinction : zero_spectrum());
     }},
    {"svm_mix_closure_weights", 2, 2, [](const float *i, float *o) {
       float stack[SVM_STACK_SIZE] = {};
       stack[0] = i[1];
       SVMNodeMixClosure node = {};
       node.fac = svm_const(i[0]);
       node.in_weight_offset = 0;
       node.weight1_offset = 1;
       node.weight2_offset = 2;
       svm_node_mix_closure(stack, node);
       o[0] = stack[1];
       o[1] = stack[2];
     }},
    {"closure_transparent_pick_weight", 5, 3, [](const float *i, float *o) {
       const float3 c_weight = get3(i);
       const float c_sw = i[3];
       const float sum_sw = i[4];
       if (c_sw <= 0.0f) {
         put3(o, zero_float3());
         return;
       }
       ThreadKernelGlobalsCPU *g = reinterpret_cast<ThreadKernelGlobalsCPU *>(kg_storage);
       tangent_object = {};
       g->objects.data = &tangent_object;
       g->objects.width = 1;
       ShaderData sd = {};
       sd.object = 0;
       sd.wi = make_float3(0.0f, 0.0f, 1.0f);
       sd.N = make_float3(0.0f, 0.0f, 1.0f);
       sd.Ng = make_float3(0.0f, 0.0f, 1.0f);
       sd.num_closure = 1;
       sd.closure[0].type = CLOSURE_BSDF_TRANSPARENT_ID;
       sd.closure[0].weight = rgb_to_spectrum(c_weight);
       sd.closure[0].sample_weight = c_sw;
       sd.closure[0].N = sd.N;
       const float other_sw = sum_sw - c_sw;
       if (other_sw > 0.0f) {
         sd.num_closure = 2;
         sd.closure[1].type = CLOSURE_BSDF_DIFFUSE_ID;
         sd.closure[1].weight = one_spectrum();
         sd.closure[1].sample_weight = other_sw;
         sd.closure[1].N = sd.N;
       }
       BsdfEval bsdf_eval = {};
       float3 wo = zero_float3();
       float pdf = 0.0f, eta = 1.0f, avg_r2 = 0.0f;
       float2 rough = zero_float2();
       surface_shader_bsdf_sample_closure(
           kg, &sd, &sd.closure[0], make_float3(0.5f, 0.5f, 0.5f), &bsdf_eval, &wo, &pdf, &rough, &eta, avg_r2);
       put3(o, (pdf > 0.0f) ? (bsdf_eval_sum(&bsdf_eval) / pdf) : zero_spectrum());
     }},
};
