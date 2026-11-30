// 标准答案程序的材质节点一组（ref.cpp 包含它，表名 svm_table）：调 Cycles 的真函数，不抄函数体。
// 节点函数（svm_node_map_range、svm_node_clamp）从求值栈读输入：这里把输入编成常数（SVMInputFloat 直接装浮点的位），结果写到栈的第 0 格。
// 勾了夹取的 Math 与 Map Range 照 scene/shader_nodes.cpp 的 MathNode::expand、MapRangeNode::expand 接一个 Clamp 节点。
#pragma once

#include "kernel/svm/clamp.h"
#include "kernel/svm/color_util.h"
#include "kernel/svm/map_range.h"
#include "kernel/svm/math_util.h"
#include "kernel/util/colorspace.h"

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
    {"svm_convert_color_to_float", 3, 1, [](const float *i, float *o) { o[0] = linear_rgb_to_gray(kg, get3(i)); }},
};
