// SPDX-FileCopyrightText: 2009-2010 Sony Pictures Imageworks Inc., et al. All Rights Reserved.
// SPDX-FileCopyrightText: 2011-2024 Blender Foundation
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
//
// 次表面散射（Random Walk / Random Walk Skin / Christensen-Burley）、半透漫射（Translucent BSDF）
// 与均质体积（吸收、散射、原理化体积、指数/等角采样、自发光解析积分）核心数学，
// 照 Cycles（Blender v5.2.3，路径相对 intern/cycles/）逐行移植：
//   Apache-2.0（许可全文见仓库根的 LICENSES/Apache-2.0.txt）：
//     - util/math_base.h（M_1_4PI_F、M_4PI_F）、util/math_float3.h（reduce_min）、util/projection.h（spherical_cos_to_direction）
//     - util/math_intersect.h（ray_plane_intersect -> ray_plane_valid_segment）
//     - kernel/closure/volume.h（VOLUME_THROUGHPUT_EPSILON、volume_color_transmittance、volume_channel_get、
//       volume_sample_channel_pdf、volume_sample_channel）
//     - kernel/closure/volume_util.h（phase_sample_direction、phase_henyey_greenstein、phase_henyey_greenstein_sample）
//     - kernel/svm/closure.h（Principled Volume 均质系数 -> principled_volume_coeffs）
//     - kernel/integrator/shade_volume.h（VOLUME_SAMPLE_PDF_CUTOFF、volume_equiangular_sample、
//       volume_equiangular_pdf、volume_emission_integrate）
//     - kernel/closure/bssrdf.h（BURLEY_TRUNCATE、BURLEY_TRUNCATE_CDF、bssrdf_dipole_compute_Rd、
//       bssrdf_dipole_compute_alpha_prime、bssrdf_setup_radius、bssrdf_burley_fitting、bssrdf_burley_compatible_mfp、
//       bssrdf_burley_eval、bssrdf_burley_pdf、bssrdf_burley_root_find、bssrdf_burley_sample、
//       bssrdf_num_channels、bssrdf_sample、bssrdf_eval、bssrdf_pdf）
//     - kernel/integrator/subsurface.h（subsurface_entry_bounce）
//     - kernel/integrator/subsurface_random_walk.h（subsurface_random_walk_remap_chiang、subsurface_random_walk_remap_vdh、
//       subsurface_random_walk_coefficients、eval_phase_dwivedi、sample_phase_dwivedi、diffusion_length_dwivedi、
//       direction_from_cosine、subsurface_random_walk_pdf）
//     - kernel/integrator/subsurface_disk.h（subsurface_disk_eval）
//   BSD-3-Clause（许可全文见仓库根的 LICENSES/BSD-3-Clause.txt）：
//     - kernel/closure/bsdf_diffuse.h（bsdf_translucent_eval、bsdf_translucent_sample）
//     - kernel/sample/mapping.h（sample_exponential_distribution、pdf_exponential_distribution）
//
// 依赖同目录的 util.wgsl、microfacet.wgsl、area_light.wgsl（M_PI_F、M_1_PI_F、M_2PI_F、M_1_2PI_F、
// sqr、safe_sqrtf、safe_divide、sincosf、atan2_pos、len_ccl、make_orthonormals、to_global、average、
// reduce_max、safe_divide_color、sample_cos_hemisphere、microfacet_ggx_sample_vndf、MicrofacetEval、
// MicrofacetSample、LABEL_*）。

// util/math_base.h: M_1_4PI_F、M_4PI_F
const M_1_4PI_F: f32 = 0.07957747154594767;
const M_4PI_F: f32 = 12.566370614359172;

// kernel/types.h / kernel/closure/volume.h / kernel/closure/bssrdf.h / kernel/integrator/subsurface_random_walk.h
const BSSRDF_MIN_RADIUS: f32 = 1e-8;
const BSSRDF_MAX_BOUNCES: u32 = 256u;
const BSSRDF_MAX_HITS: u32 = 4u;
const SUBSURFACE_RANDOM_WALK_SIMILARITY_LEVEL: u32 = 9u;
const VOLUME_THROUGHPUT_EPSILON: f32 = 1e-6;
const BURLEY_TRUNCATE: f32 = 16.0;
const BURLEY_TRUNCATE_CDF: f32 = 0.9963790093708328;

// ------------------------------------------------------------------------------------------------
// 公共数学与光谱通道重要性采样

// util/math_float3.h: reduce_min(float3)
fn reduce_min(a: vec3f) -> f32 {
  return min(min(a.x, a.y), a.z);
}

// util/projection.h:24-28: spherical_cos_to_direction（sin_from_cos = safe_sqrtf(1 - cos^2)，用 sincosf 避开驱动内建三角偏差）
fn spherical_cos_to_direction(cos_theta: f32, phi: f32) -> vec3f {
  let sin_theta = safe_sqrtf(1.0 - cos_theta * cos_theta);
  let sc = sincosf(phi);
  return vec3f(sin_theta * sc.y, sin_theta * sc.x, cos_theta);
}

// kernel/closure/volume.h:144-147: volume_color_transmittance（sigma == 0 分量置 1，避免 0 * INF 在 Metal 上出 NaN）
fn volume_color_transmittance(sigma: vec3f, t: f32) -> vec3f {
  return select(exp(-sigma * t), vec3f(1.0), sigma == vec3f(0.0));
}

// kernel/closure/volume.h:149-152: volume_channel_get
fn volume_channel_get(value: vec3f, channel: i32) -> f32 {
  if (channel == 0) { return value.x; }
  if (channel == 1) { return value.y; }
  return value.z;
}

// kernel/closure/volume.h:159-171: volume_sample_channel_pdf
fn volume_sample_channel_pdf(albedo: vec3f, throughput: vec3f) -> vec3f {
  let weights = abs(throughput * albedo);
  let sum_weights = weights.x + weights.y + weights.z;
  if ((1.0 - sum_weights) < 1.0) {
    return weights / sum_weights;
  }
  return vec3f(1.0 / 3.0);
}

struct VolumeChannelSample {
  channel: i32,
  rand: f32,
  pdf: vec3f,
}

// kernel/closure/volume.h:173-191: volume_sample_channel
fn volume_sample_channel(albedo: vec3f, throughput: vec3f, rand_in: f32) -> VolumeChannelSample {
  let pdf = volume_sample_channel_pdf(albedo, throughput);
  var pdf_sum = 0.0;
  if (rand_in < pdf_sum + pdf.x) {
    return VolumeChannelSample(0, (rand_in - pdf_sum) / pdf.x, pdf);
  }
  pdf_sum += pdf.x;
  if (rand_in < pdf_sum + pdf.y) {
    return VolumeChannelSample(1, (rand_in - pdf_sum) / pdf.y, pdf);
  }
  pdf_sum += pdf.y;
  if (rand_in < pdf_sum + pdf.z) {
    return VolumeChannelSample(2, (rand_in - pdf_sum) / pdf.z, pdf);
  }
  return VolumeChannelSample(2, rand_in, pdf);
}

// ------------------------------------------------------------------------------------------------
// Henyey-Greenstein 相位函数（kernel/closure/volume_util.h:13-50）

fn phase_sample_direction(D: vec3f, cos_theta: f32, rand: f32) -> vec3f {
  let phi = M_2PI_F * rand;
  let dir = spherical_cos_to_direction(cos_theta, phi);
  let TB = make_orthonormals(D);
  return to_global(dir, TB.a, TB.b, D);
}

fn phase_henyey_greenstein(cos_theta: f32, g: f32) -> f32 {
  if (abs(g) < 1e-3) {
    return M_1_4PI_F;
  }
  let fac = 1.0 + g * (g - 2.0 * cos_theta);
  return (1.0 - sqr(g)) / (M_4PI_F * fac * safe_sqrtf(fac));
}

struct PhaseSample {
  wo: vec3f,
  pdf: f32,
}

fn phase_henyey_greenstein_sample(D: vec3f, g: f32, rand: vec2f) -> PhaseSample {
  var cos_theta = 1.0 - 2.0 * rand.x;
  if (abs(g) >= 1e-3) {
    let k = (1.0 - sqr(g)) / (1.0 - g * cos_theta);
    cos_theta = (1.0 + sqr(g) - sqr(k)) / (2.0 * g);
  }
  let pdf = phase_henyey_greenstein(cos_theta, g);
  return PhaseSample(phase_sample_direction(D, cos_theta, rand.y), pdf);
}

// ------------------------------------------------------------------------------------------------
// Dipole 半径映射与 Christensen-Burley BSSRDF（kernel/closure/bssrdf.h:30-266）

fn bssrdf_dipole_compute_Rd(alpha_prime: f32, fourthirdA: f32) -> f32 {
  let s = sqrt(3.0 * (1.0 - alpha_prime));
  return 0.5 * alpha_prime * (1.0 + exp(-fourthirdA * s)) * exp(-s);
}

fn bssrdf_dipole_compute_alpha_prime(rd: f32, fourthirdA: f32) -> f32 {
  if (rd < 1e-4) {
    return 0.0;
  }
  if (rd >= 0.995) {
    return 0.999999;
  }
  var x0 = 0.0;
  var x1 = 1.0;
  var xmid = 0.5;
  for (var i = 0; i < 12; i++) {
    xmid = 0.5 * (x0 + x1);
    let fmid = bssrdf_dipole_compute_Rd(xmid, fourthirdA);
    if (fmid < rd) {
      x0 = xmid;
    } else {
      x1 = xmid;
    }
  }
  return xmid;
}

// method: 0u = RANDOM_WALK, 1u = BURLEY, 2u = RANDOM_WALK_SKIN（照 bssrdf.h:66-88）
fn bssrdf_setup_radius(radius: vec3f, albedo: vec3f, ior: f32, method: u32) -> vec3f {
  if (method == 1u) {
    return radius * (0.25 * M_1_PI_F);
  }
  if (method == 2u) {
    let inv_eta = 1.0 / ior;
    let F_dr = inv_eta * (-1.440 * inv_eta + 0.710) + 0.668 + 0.0636 * ior;
    let fourthirdA = (4.0 / 3.0) * (1.0 + F_dr) / (1.0 - F_dr);
    let alpha_prime = vec3f(
      bssrdf_dipole_compute_alpha_prime(albedo.x, fourthirdA),
      bssrdf_dipole_compute_alpha_prime(albedo.y, fourthirdA),
      bssrdf_dipole_compute_alpha_prime(albedo.z, fourthirdA),
    );
    return radius * sqrt(3.0 * (vec3f(1.0) - alpha_prime));
  }
  return radius;
}

fn bssrdf_burley_fitting(A: f32) -> f32 {
  return 1.9 - A + 3.5 * (A - 0.8) * (A - 0.8);
}

fn bssrdf_burley_compatible_mfp(r: vec3f) -> vec3f {
  return (0.25 * M_1_PI_F) * r;
}

fn bssrdf_burley_eval(d: f32, r: f32) -> f32 {
  let Rm = BURLEY_TRUNCATE * d;
  if (r >= Rm) {
    return 0.0;
  }
  let exp_r_3_d = exp(-r / (3.0 * d));
  let exp_r_d = exp_r_3_d * exp_r_3_d * exp_r_3_d;
  return (exp_r_d + exp_r_3_d) / (4.0 * d);
}

fn bssrdf_burley_pdf(d: f32, r: f32) -> f32 {
  if (r == 0.0) {
    return 0.0;
  }
  return bssrdf_burley_eval(d, r) * (1.0 / BURLEY_TRUNCATE_CDF);
}

fn bssrdf_burley_root_find(xi: f32) -> f32 {
  let tolerance = 1e-6;
  var r = 15.0;
  if (xi <= 0.9) {
    r = exp(xi * xi * 2.4) - 1.0;
  }
  for (var i = 0; i < 10; i++) {
    let exp_r_3 = exp(-r / 3.0);
    let exp_r = exp_r_3 * exp_r_3 * exp_r_3;
    let f = 1.0 - 0.25 * exp_r - 0.75 * exp_r_3 - xi;
    let f_ = 0.25 * exp_r + 0.25 * exp_r_3;
    if (abs(f) < tolerance || f_ == 0.0) {
      break;
    }
    r = max(r - f / f_, 0.0);
  }
  return r;
}

struct BssrdfSampleRH {
  r: f32,
  h: f32,
}

fn bssrdf_burley_sample(d: f32, xi: f32) -> BssrdfSampleRH {
  let Rm = BURLEY_TRUNCATE * d;
  let r_ = bssrdf_burley_root_find(xi * BURLEY_TRUNCATE_CDF) * d;
  let h = safe_sqrtf(Rm * Rm - r_ * r_);
  return BssrdfSampleRH(r_, h);
}

fn bssrdf_num_channels(radius: vec3f) -> f32 {
  return select(0.0, 1.0, radius.x > 0.0) + select(0.0, 1.0, radius.y > 0.0) + select(0.0, 1.0, radius.z > 0.0);
}

fn bssrdf_sample(radius: vec3f, xi_in: f32) -> BssrdfSampleRH {
  let num_channels = bssrdf_num_channels(radius);
  var xi = xi_in * num_channels;
  var sampled_radius = 0.0;
  var sum = 0.0;
  var picked = false;
  if (radius.x > 0.0) {
    let next_sum = sum + 1.0;
    if (xi < next_sum) {
      xi -= sum;
      sampled_radius = radius.x;
      picked = true;
    }
    sum = next_sum;
  }
  if (!picked && radius.y > 0.0) {
    let next_sum = sum + 1.0;
    if (xi < next_sum) {
      xi -= sum;
      sampled_radius = radius.y;
      picked = true;
    }
    sum = next_sum;
  }
  if (!picked && radius.z > 0.0) {
    let next_sum = sum + 1.0;
    if (xi < next_sum) {
      xi -= sum;
      sampled_radius = radius.z;
    }
  }
  return bssrdf_burley_sample(sampled_radius, xi);
}

fn bssrdf_eval(radius: vec3f, r: f32) -> vec3f {
  return vec3f(
    bssrdf_burley_pdf(radius.x, r),
    bssrdf_burley_pdf(radius.y, r),
    bssrdf_burley_pdf(radius.z, r),
  );
}

fn bssrdf_pdf(radius: vec3f, r: f32) -> f32 {
  let pdf = bssrdf_eval(radius, r);
  return (pdf.x + pdf.y + pdf.z) / bssrdf_num_channels(radius);
}

// kernel/integrator/subsurface_disk.h:26-33: subsurface_disk_eval
fn subsurface_disk_eval(radius: vec3f, disk_r: f32, r: f32) -> vec3f {
  let eval = bssrdf_eval(radius, r);
  let pdf = bssrdf_pdf(radius, disk_r);
  return select(vec3f(0.0), eval / pdf, pdf > 0.0);
}

// ------------------------------------------------------------------------------------------------
// Random Walk 系数映射与 Dwivedi 双向引导（kernel/integrator/subsurface_random_walk.h:29-196）

// Chiang / Wrenninge 标量重映射（Random Walk Skin 在 anisotropy >= 0 时使用；WGSL 守卫 pow(0, e)）
fn subsurface_random_walk_remap_chiang(albedo: f32, d: f32, g: f32) -> vec2f {
  let g2 = g * g;
  let g3 = g2 * g;
  let g4 = g3 * g;
  let g5 = g4 * g;
  let g6 = g5 * g;
  let g7 = g6 * g;

  let A = 1.8260523782 + -1.28451056436 * g + -1.79904629312 * g2 +
          9.19393289202 * g3 + -22.8215585862 * g4 + 32.0234874259 * g5 +
          -23.6264803333 * g6 + 7.21067002658 * g7;
  let B = 4.98511194385 +
          0.127355959438 *
              exp(31.1491581433 * g + -201.847017512 * g2 + 841.576016723 * g3 +
                  -2018.09288505 * g4 + 2731.71560286 * g5 + -1935.41424244 * g6 +
                  559.009054474 * g7);
  let C = 1.09686102424 + -0.394704063468 * g + 1.05258115941 * g2 +
          -8.83963712726 * g3 + 28.8643230661 * g4 + -46.8802913581 * g5 +
          38.5402837518 * g6 + -12.7181042538 * g7;
  let D = 0.496310210422 + 0.360146581622 * g + -2.15139309747 * g2 +
          17.8896899217 * g3 + -55.2984010333 * g4 + 82.065982243 * g5 +
          -58.5106008578 * g6 + 15.8478295021 * g7;
  let E = 4.23190299701 +
          0.00310603949088 *
              exp(76.7316253952 * g + -594.356773233 * g2 + 2448.8834203 * g3 +
                  -5576.68528998 * g4 + 7116.60171912 * g5 + -4763.54467887 * g6 +
                  1303.5318055 * g7);
  let F = 2.40602999408 + -2.51814844609 * g + 9.18494908356 * g2 +
          -79.2191708682 * g3 + 259.082868209 * g4 + -403.613804597 * g5 +
          302.85712436 * g6 + -87.4370473567 * g7;

  var alpha = 0.0;
  if (albedo > 0.0) {
    let blend = pow(albedo, 0.25);
    let t1 = atan(B * albedo);
    let t2 = atan(E * albedo);
    let p1 = select(0.0, pow(t1, C), t1 > 0.0);
    let p2 = select(0.0, pow(t2, F), t2 > 0.0);
    alpha = clamp((1.0 - blend) * A * p1 + blend * D * p2, 0.0, 0.999999);
  }
  let sigma_t_prime = 1.0 / max(d, 1e-16);
  let sigma_t = sigma_t_prime / (1.0 - g);
  return vec2f(sigma_t, alpha);
}

struct RandomWalkCoeffs {
  sigma_t: vec3f,
  alpha: vec3f,
  throughput: vec3f,
}

// Van de Hulst 向量重映射（d'Eon Hitchhiker's Guide Eq. 53.7，Random Walk 默认及 Skin g < 0）
fn subsurface_random_walk_remap_vdh(color: vec3f, radius: vec3f, g: f32) -> RandomWalkCoeffs {
  let root = sqrt(9.59217 + 41.6808 * color + 17.7126 * (color * color));
  let s = 4.20863 * color - root + 4.09712;
  let s_sq = s * s;
  let denom = vec3f(1.0) - g * s_sq;
  let alpha_raw = select(vec3f(0.0), (vec3f(1.0) - s_sq) / denom, denom != vec3f(0.0));
  let alpha = clamp(alpha_raw, vec3f(0.0), vec3f(0.999999));
  let sigma_t = vec3f(1.0) / max(radius, vec3f(1e-16));
  return RandomWalkCoeffs(sigma_t, alpha, vec3f(1.0));
}

fn subsurface_random_walk_coefficients(albedo: vec3f, radius: vec3f, anisotropy: f32, van_de_hulst: bool, throughput_in: vec3f) -> RandomWalkCoeffs {
  var sigma_t: vec3f;
  var alpha: vec3f;
  if (van_de_hulst) {
    let m = subsurface_random_walk_remap_vdh(albedo, radius, anisotropy);
    sigma_t = m.sigma_t;
    alpha = m.alpha;
  } else {
    let rx = subsurface_random_walk_remap_chiang(albedo.x, radius.x, anisotropy);
    let ry = subsurface_random_walk_remap_chiang(albedo.y, radius.y, anisotropy);
    let rz = subsurface_random_walk_remap_chiang(albedo.z, radius.z, anisotropy);
    sigma_t = vec3f(rx.x, ry.x, rz.x);
    alpha = vec3f(rx.y, ry.y, rz.y);
  }
  var throughput = safe_divide_color(throughput_in, albedo);
  let min_alpha = 0.2;
  if (alpha.x < min_alpha) {
    throughput.x *= alpha.x / min_alpha;
    alpha.x = min_alpha;
  }
  if (alpha.y < min_alpha) {
    throughput.y *= alpha.y / min_alpha;
    alpha.y = min_alpha;
  }
  if (alpha.z < min_alpha) {
    throughput.z *= alpha.z / min_alpha;
    alpha.z = min_alpha;
  }
  return RandomWalkCoeffs(sigma_t, alpha, throughput);
}

fn eval_phase_dwivedi(v: f32, phase_log: f32, cos_theta: f32) -> f32 {
  return 1.0 / ((v - cos_theta) * phase_log);
}

fn sample_phase_dwivedi(v: f32, phase_log: f32, rand: f32) -> f32 {
  return v - (v + 1.0) * exp(-rand * phase_log);
}

fn diffusion_length_dwivedi(alpha: f32) -> f32 {
  let p = select(0.0, pow(alpha, 2.44294 - 0.0215813 * alpha + 0.578637 / alpha), alpha > 0.0);
  return 1.0 / sqrt(max(1.0 - p, 0.0));
}

fn direction_from_cosine(D: vec3f, cos_theta: f32, randv: f32) -> vec3f {
  let phi = M_2PI_F * randv;
  let dir = spherical_cos_to_direction(cos_theta, phi);
  let TB = make_orthonormals(D);
  return to_global(dir, TB.a, TB.b, D);
}

struct RandomWalkPdf {
  pdf: vec3f,
  transmittance: vec3f,
}

fn subsurface_random_walk_pdf(sigma_t: vec3f, t: f32, hit: bool) -> RandomWalkPdf {
  let T = volume_color_transmittance(sigma_t, t);
  let pdf = select(sigma_t * T, T, hit);
  return RandomWalkPdf(pdf, T);
}

// kernel/integrator/subsurface.h:21-75: subsurface_entry_bounce（纯标量/向量版，w = 1 有效、0 失败）
fn subsurface_entry_bounce_dir(N: vec3f, wi: vec3f, alpha: f32, ior: f32, is_skin: bool, rand_in: vec2f) -> vec4f {
  var rand_bsdf = rand_in;
  if (is_skin) {
    if (rand_bsdf.x < 0.5) {
      rand_bsdf.x *= 2.0;
      let s = sample_cos_hemisphere(-N, rand_bsdf);
      return vec4f(s.wo, 1.0);
    }
    rand_bsdf.x = 2.0 * (rand_bsdf.x - 0.5);
  }
  let cos_NI = dot(N, wi);
  if (cos_NI <= 0.0) {
    return vec4f(0.0);
  }
  let TB = make_orthonormals(N);
  let neta = 1.0 / ior;
  let local_I = vec3f(dot(TB.a, wi), dot(TB.b, wi), cos_NI);
  let local_H = microfacet_ggx_sample_vndf(local_I, alpha, alpha, rand_bsdf);
  let H = to_global(local_H, TB.a, TB.b, N);
  let cos_HI = dot(H, wi);
  let arg = 1.0 - (sqr(neta) * (1.0 - sqr(cos_HI)));
  let dnp = max(safe_sqrtf(arg), 1e-7);
  let nK = (neta * cos_HI) - dnp;
  let wo = -(neta * wi) + (nK * H);
  return vec4f(wo, 1.0);
}

// ------------------------------------------------------------------------------------------------
// Translucent BSDF（BSD-3-Clause，kernel/closure/bsdf_diffuse.h:90-125）

fn bsdf_translucent_eval(N: vec3f, wo: vec3f) -> MicrofacetEval {
  let cosNO = max(-dot(N, wo), 0.0) * M_1_PI_F;
  return MicrofacetEval(vec3f(cosNO), cosNO);
}

fn bsdf_translucent_sample(N: vec3f, Ng: vec3f, rand: vec2f) -> MicrofacetSample {
  let s = sample_cos_hemisphere(-N, rand);
  if (dot(Ng, s.wo) < 0.0) {
    return MicrofacetSample(LABEL_TRANSMIT | LABEL_DIFFUSE, vec3f(s.pdf), s.wo, s.pdf);
  }
  return MicrofacetSample(LABEL_TRANSMIT | LABEL_DIFFUSE, vec3f(0.0), s.wo, 0.0);
}

// ------------------------------------------------------------------------------------------------
// 均质体积：有界指数分布采样/PDF、等角采样/PDF、解析自发光积分、原理化体积系数与面光有效区间

// kernel/integrator/shade_volume.h:717: VOLUME_SAMPLE_PDF_CUTOFF
const VOLUME_SAMPLE_PDF_CUTOFF: f32 = 1e-8;

// kernel/sample/mapping.h:239-245: sample_exponential_distribution（有界/无界统一，低光学厚度回退均匀采样防 0/0）
fn sample_exponential_distribution(rand: f32, lambda: f32, t_min: f32, t_max: f32) -> f32 {
  let span = t_max - t_min;
  if (!(span > 0.0)) {
    return t_min;
  }
  if (!(lambda > 0.0)) {
    return mix(t_min, t_max, rand);
  }
  let attenuation = 1.0 - exp(-lambda * span);
  if (!(attenuation > 0.0)) {
    return mix(t_min, t_max, rand);
  }
  let arg = max(1.0 - rand * attenuation, 1e-30);
  return clamp(t_min - log(arg) / lambda, t_min, t_max);
}

// kernel/sample/mapping.h:247-253: pdf_exponential_distribution（提取 exp(-lambda * t_min) 防大 t_min 下溢）
fn pdf_exponential_distribution(x: f32, lambda: vec3f, t_min: f32, t_max: f32) -> vec3f {
  let span = t_max - t_min;
  if (!(span > 0.0)) {
    return vec3f(0.0);
  }
  let xc = clamp(x, t_min, t_max);
  let dx = max(xc - t_min, 0.0);
  let pos = lambda > vec3f(0.0);
  let att = vec3f(1.0) - volume_color_transmittance(lambda, span);
  let num = lambda * volume_color_transmittance(lambda, dx);
  let thin_pdf = select(0.0, 1.0 / span, span < 1.0e30);
  let safe_att = select(vec3f(1.0), att, att > vec3f(0.0));
  let normal_pdf = select(vec3f(thin_pdf), num / safe_att, att > vec3f(0.0));
  return select(vec3f(0.0), normal_pdf, pos);
}

// x > 0 时的有符号无偏 atan2(y, x)，复用 util.wgsl atan2_pos 消除跨卡驱动偏差
fn volume_atan2_pos_x(y: f32, x: f32) -> f32 {
  if (y >= 0.0) {
    return atan2_pos(y, x);
  }
  return -atan2_pos(-y, x);
}

// kernel/integrator/shade_volume.h:719-746: volume_equiangular_sample，返回 vec2f(sample_t, pdf)
fn volume_equiangular_sample(
  ray_P: vec3f,
  ray_D: vec3f,
  light_P: vec3f,
  t_min: f32,
  t_max: f32,
  xi: f32,
) -> vec2f {
  let delta = dot(light_P - ray_P, ray_D);
  let D = len_ccl(light_P - ray_P - ray_D * delta);
  if (!(D > 0.0)) {
    return vec2f(0.0, 0.0);
  }
  let theta_a = volume_atan2_pos_x(t_min - delta, D);
  let theta_b = volume_atan2_pos_x(t_max - delta, D);
  let theta_d = theta_b - theta_a;
  if (theta_d < 1e-6) {
    return vec2f(mix(t_min, t_max, xi), safe_divide(1.0, t_max - t_min));
  }
  let theta = xi * theta_b + (1.0 - xi) * theta_a;
  let sc = sincosf(theta);
  if (abs(sc.y) < 1e-7) {
    return vec2f(clamp(delta, t_min, t_max), 0.0);
  }
  let t_ = D * (sc.x / sc.y);
  let sample_t = clamp(delta + t_, t_min, t_max);
  if (abs(t_) > 1e18) {
    return vec2f(sample_t, 0.0);
  }
  let pdf = D / (theta_d * (D * D + t_ * t_));
  return vec2f(sample_t, pdf);
}

// kernel/integrator/shade_volume.h:748-772: volume_equiangular_pdf
fn volume_equiangular_pdf(
  ray_P: vec3f,
  ray_D: vec3f,
  light_P: vec3f,
  t_min: f32,
  t_max: f32,
  sample_t: f32,
) -> f32 {
  let delta = dot(light_P - ray_P, ray_D);
  let D = len_ccl(light_P - ray_P - ray_D * delta);
  if (!(D > 0.0)) {
    return 0.0;
  }
  let theta_a = volume_atan2_pos_x(t_min - delta, D);
  let theta_b = volume_atan2_pos_x(t_max - delta, D);
  let theta_d = theta_b - theta_a;
  if (theta_d < 1e-6) {
    return safe_divide(1.0, t_max - t_min);
  }
  let t_ = sample_t - delta;
  if (abs(t_) > 1e18) {
    return 0.0;
  }
  return D / (theta_d * (D * D + t_ * t_));
}

// kernel/integrator/shade_volume.h:800-820: volume_emission_integrate
// 小光学厚度（<= 1e-2）用三阶泰勒展开（t*(1 - od/2 + od^2/6 - od^3/24)），截断误差 <= 8e-11 且彻底消除 f32 下 1-exp(-od) 在 1e-5..1e-2 的灾难性抵消
fn volume_emission_integrate(emission: vec3f, sigma_t: vec3f, t: f32) -> vec3f {
  let nz = sigma_t > vec3f(0.0);
  let safe_st = select(vec3f(1.0), sigma_t, nz);
  let optical_depth = select(vec3f(0.0), sigma_t * t, nz);
  let exact = (vec3f(1.0) - volume_color_transmittance(sigma_t, t)) / safe_st;
  let taylor = vec3f(t) * (vec3f(1.0) - optical_depth * (vec3f(0.5) - optical_depth * (vec3f(1.0 / 6.0) - optical_depth * vec3f(1.0 / 24.0))));
  let factor = select(vec3f(t), select(taylor, exact, optical_depth > vec3f(1e-2)), nz);
  return emission * factor;
}

struct PrincipledVolumeCoeffs {
  sigma_t: vec3f,
  sigma_s: vec3f,
  emission: vec3f,
}

// kernel/svm/closure.h:1330-1384: Principled Volume 均质系数
fn principled_volume_coeffs(
  color: vec3f,
  density_in: f32,
  absorption_color: vec3f,
  emission_strength_in: f32,
  emission_color: vec3f,
) -> PrincipledVolumeCoeffs {
  let density = max(density_in, 0.0);
  let col = max(color, vec3f(0.0));
  let sigma_s = col * density;
  let abs_col = max(sqrt(max(absorption_color, vec3f(0.0))), vec3f(0.0));
  let sigma_a = max(vec3f(1.0) - col, vec3f(0.0)) * max(vec3f(1.0) - abs_col, vec3f(0.0)) * density;
  let sigma_t = sigma_s + sigma_a;
  let emission = max(emission_strength_in, 0.0) * max(emission_color, vec3f(0.0));
  return PrincipledVolumeCoeffs(sigma_t, sigma_s, emission);
}

// util/math_intersect.h:342-361: ray_plane_intersect（限定在平面法线 N 正侧的有效射线区间，返回 (tmin, tmax, valid)）
fn ray_plane_valid_segment(
  plane_n: vec3f,
  ray_P_rel: vec3f,
  ray_D: vec3f,
  t_min_in: f32,
  t_max_in: f32,
) -> vec3f {
  let dn = dot(ray_D, plane_n);
  let pn = dot(ray_P_rel, plane_n);
  var t_min = t_min_in;
  var t_max = t_max_in;
  if (abs(dn) < 1e-12) {
    return vec3f(t_min, t_max, select(0.0, 1.0, pn > 0.0 && t_min < t_max));
  }
  let t = -pn / dn;
  if (dn > 0.0) {
    t_min = max(t_min, t);
  } else {
    t_max = min(t_max, t);
  }
  return vec3f(t_min, t_max, select(0.0, 1.0, t_min < t_max));
}
