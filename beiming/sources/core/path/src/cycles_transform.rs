// SPDX-FileCopyrightText: 2011-2022 Blender Foundation
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: Apache-2.0
//! 照 Cycles（Blender v5.2.3）移植的「变换分解后插值」：运动模糊里物体与相机在两个关键帧之间的变换。
//! Cycles 不对矩阵逐项线性插值：先把每个关键帧的矩阵拆成旋转（四元数）、平移、缩放与切变，旋转走球面插值、其余线性插值，
//! 再合成矩阵。逐行移植自 intern/cycles/util/transform.cpp（第 23 到 70 行 `transform_to_quat`、第 72 到 156 行
//! `transform_decompose` 生效的那一支、第 158 到 195 行 `transform_motion_decompose`）与 intern/cycles/util/transform.h
//! （第 438 到 445 行 `transform_negative_scale`、第 467 到 490 行 `quat_interpolate`、第 586 到 634 行 `transform_compose`、
//! 第 638 到 660 行 `transform_motion_array_interpolate`），这两个文件都是 Apache-2.0。
//! `quat_interpolate` 取 CPU 那一支（球面插值）；Cycles 在 OptiX 与 MetalRT 上改用四元数线性插值再归一，这里不照那一支。
//! 运算照原文用 32 位浮点（`transform_to_quat` 里原文就是双精度的地方照旧）。

use glam::{Mat4, Vec3, Vec4};

/// Cycles 的 `Transform`：3 行 4 列，`m[行][列]`，第 4 列是平移。
type Transform = [[f32; 4]; 3];

/// Cycles 的 `DecomposedTransform`：`x` 旋转的四元数 (x, y, z, w)；`y` 平移与 scale.x；`z` (shear.z, shear.y, 0, scale.y)；
/// `w` (shear.x, 0, 0, scale.z)。
#[derive(Clone, Copy)]
struct Decomposed {
    x: Vec4,
    y: Vec4,
    z: Vec4,
    w: Vec4,
}

fn column(m: &Transform, c: usize) -> Vec3 {
    Vec3::new(m[0][c], m[1][c], m[2][c])
}

fn set_column(m: &mut Transform, c: usize, v: Vec3) {
    m[0][c] = v.x;
    m[1][c] = v.y;
    m[2][c] = v.z;
}

fn safe_divide(v: Vec3, s: f32) -> Vec3 {
    if s != 0.0 { v / s } else { Vec3::ZERO }
}

/// util/transform.cpp:23 `transform_to_quat`
fn transform_to_quat(tfm: &Transform) -> Vec4 {
    let trace = (tfm[0][0] + tfm[1][1] + tfm[2][2]) as f64;
    if trace > 0.0 {
        let mut s = (trace + 1.0).sqrt();
        let w = (s / 2.0) as f32;
        s = 0.5 / s;
        Vec4::new(((tfm[2][1] - tfm[1][2]) as f64 * s) as f32, ((tfm[0][2] - tfm[2][0]) as f64 * s) as f32, ((tfm[1][0] - tfm[0][1]) as f64 * s) as f32, w)
    } else {
        let mut i = 0;
        if tfm[1][1] > tfm[i][i] {
            i = 1;
        }
        if tfm[2][2] > tfm[i][i] {
            i = 2;
        }
        let j = (i + 1) % 3;
        let k = (j + 1) % 3;
        let mut s = ((tfm[i][i] - (tfm[j][j] + tfm[k][k])) as f64 + 1.0).sqrt();
        let mut q = [0.0f64; 3];
        q[i] = s * 0.5;
        if s != 0.0 {
            s = 0.5 / s;
        }
        let w = (tfm[k][j] - tfm[j][k]) as f64 * s;
        q[j] = (tfm[j][i] + tfm[i][j]) as f64 * s;
        q[k] = (tfm[k][i] + tfm[i][k]) as f64 * s;
        Vec4::new(q[0] as f32, q[1] as f32, q[2] as f32, w as f32)
    }
}

/// util/transform.cpp:72 `transform_decompose`（`#else` 那一支：先取缩放与切变，剩下的是旋转）
fn transform_decompose(tfm: &Transform) -> Decomposed {
    // extract translation
    let mut y = Vec4::new(tfm[0][3], tfm[1][3], tfm[2][3], 0.0);
    // extract rotation
    let mut m = *tfm;
    m[0][3] = 0.0;
    m[1][3] = 0.0;
    m[2][3] = 0.0;
    let mut colx = column(&m, 0);
    let mut coly = column(&m, 1);
    let mut colz = column(&m, 2);
    // extract scale and shear first
    let mut scale = Vec3::ZERO;
    let mut shear = Vec3::ZERO;
    scale.x = colx.length();
    colx = safe_divide(colx, scale.x);
    shear.z = colx.dot(coly);
    coly -= shear.z * colx;
    scale.y = coly.length();
    coly = safe_divide(coly, scale.y);
    shear.y = colx.dot(colz);
    colz -= shear.y * colx;
    shear.x = coly.dot(colz);
    colz -= shear.x * coly;
    scale.z = colz.length();
    colz = safe_divide(colz, scale.z);
    set_column(&mut m, 0, colx);
    set_column(&mut m, 1, coly);
    set_column(&mut m, 2, colz);
    // transform_negative_scale（util/transform.h:438）；M * transform_scale(-1, -1, -1) 就是三列都取反
    if column(&m, 0).cross(column(&m, 1)).dot(column(&m, 2)) < 0.0 {
        scale *= -1.0;
        for c in 0..3 {
            let v = -column(&m, c);
            set_column(&mut m, c, v);
        }
    }
    let x = transform_to_quat(&m);
    y.w = scale.x;
    Decomposed { x, y, z: Vec4::new(shear.z, shear.y, 0.0, scale.y), w: Vec4::new(shear.x, 0.0, 0.0, scale.z) }
}

/// util/transform.cpp:158 `transform_motion_decompose`，两个关键帧
fn transform_motion_decompose(motion: &[Transform; 2]) -> [Decomposed; 2] {
    // Decompose and correct rotation.
    let mut decomp = [transform_decompose(&motion[0]), transform_decompose(&motion[1])];
    // Ensure rotation around shortest angle, negated quaternions are the same
    // but this means we don't have to do the check in quat_interpolate
    if decomp[0].x.dot(decomp[1].x) < 0.0 {
        decomp[1].x = -decomp[1].x;
    }
    // Copy rotation to decomposed transform where scale is degenerate.
    for i in 0..2 {
        if Vec3::new(decomp[i].y.w, decomp[i].z.w, decomp[i].w.w) != Vec3::ZERO {
            continue;
        }
        // （原文：i > 0 取前一个，否则取后一个；只有两个关键帧时就是取另一个）
        decomp[i].x = decomp[1 - i].x;
    }
    decomp
}

/// util/transform.h:467 `quat_interpolate`（CPU 那一支）
fn quat_interpolate(q1: Vec4, q2: Vec4, t: f32) -> Vec4 {
    // NOTE: this does not ensure rotation around shortest angle, q1 and q2
    // are assumed to be matched already in transform_motion_decompose
    let costheta = q1.dot(q2);
    if costheta > 0.9995 {
        // linear interpolation in degenerate case
        return ((1.0 - t) * q1 + t * q2).normalize();
    }
    // slerp
    let theta = costheta.clamp(-1.0, 1.0).acos();
    let qperp = (q2 - q1 * costheta).normalize();
    let thetap = theta * t;
    q1 * thetap.cos() + qperp * thetap.sin()
}

/// util/transform.h:586 `transform_compose`
fn transform_compose(decomp: &Decomposed) -> Transform {
    // rotation
    let q0 = std::f32::consts::SQRT_2 * decomp.x.w;
    let q1 = std::f32::consts::SQRT_2 * decomp.x.x;
    let q2 = std::f32::consts::SQRT_2 * decomp.x.y;
    let q3 = std::f32::consts::SQRT_2 * decomp.x.z;
    let qda = q0 * q1;
    let qdb = q0 * q2;
    let qdc = q0 * q3;
    let qaa = q1 * q1;
    let qab = q1 * q2;
    let qac = q1 * q3;
    let qbb = q2 * q2;
    let qbc = q2 * q3;
    let qcc = q3 * q3;
    let rotation_x = Vec3::new(1.0 - qbb - qcc, -qdc + qab, qdb + qac);
    let rotation_y = Vec3::new(qdc + qab, 1.0 - qaa - qcc, -qda + qbc);
    let rotation_z = Vec3::new(-qdb + qac, qda + qbc, 1.0 - qaa - qbb);
    // scale
    let scale_x = Vec3::new(decomp.y.w, decomp.z.z, decomp.w.y);
    let scale_y = Vec3::new(decomp.z.x, decomp.z.w, decomp.w.z);
    let scale_z = Vec3::new(decomp.z.y, decomp.w.x, decomp.w.w);
    // compose with translation
    [
        [rotation_x.dot(scale_x), rotation_x.dot(scale_y), rotation_x.dot(scale_z), decomp.y.x],
        [rotation_y.dot(scale_x), rotation_y.dot(scale_y), rotation_y.dot(scale_z), decomp.y.y],
        [rotation_z.dot(scale_x), rotation_z.dot(scale_y), rotation_z.dot(scale_z), decomp.y.z],
    ]
}

/// 两个关键帧 `a`、`b`（物体或相机到世界的仿射矩阵）之间 `t`（[0, 1]）处的变换：util/transform.h:638
/// `transform_motion_array_interpolate` 在两个关键帧时的情形（step 恒为 0，t 就是 time）。
pub fn interpolate(a: Mat4, b: Mat4, t: f32) -> Mat4 {
    let rows = |m: Mat4| -> Transform { std::array::from_fn(|r| std::array::from_fn(|c| m.col(c)[r])) };
    let [a, b] = transform_motion_decompose(&[rows(a), rows(b)]);
    // Interpolate rotation, translation and scale.
    let decomp = Decomposed { x: quat_interpolate(a.x, b.x, t), y: (1.0 - t) * a.y + t * b.y, z: (1.0 - t) * a.z + t * b.z, w: (1.0 - t) * a.w + t * b.w };
    // Compose rotation, translation, scale into matrix.
    let m = transform_compose(&decomp);
    Mat4::from_cols(Vec4::new(m[0][0], m[1][0], m[2][0], 0.0), Vec4::new(m[0][1], m[1][1], m[2][1], 0.0), Vec4::new(m[0][2], m[1][2], m[2][2], 0.0), Vec4::new(m[0][3], m[1][3], m[2][3], 1.0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Quat;

    fn close(a: Mat4, b: Mat4, tol: f32) -> bool {
        a.to_cols_array().iter().zip(b.to_cols_array()).all(|(x, y)| (x - y).abs() <= tol)
    }

    /// 两端取到关键帧本身；带不等比缩放、镜像（行列式为负）的矩阵拆了再合也回到原样。
    #[test]
    fn the_ends_are_the_keyframes() {
        let a = Mat4::from_scale_rotation_translation(Vec3::new(1.0, 2.0, 0.5), Quat::from_euler(glam::EulerRot::XYZ, 0.3, -0.7, 1.1), Vec3::new(1.0, -2.0, 3.0));
        let b = Mat4::from_scale_rotation_translation(Vec3::new(-1.5, 1.0, 1.0), Quat::from_rotation_y(2.0), Vec3::new(0.0, 4.0, -1.0));
        assert!(close(interpolate(a, b, 0.0), a, 1e-5), "{:?}", interpolate(a, b, 0.0));
        assert!(close(interpolate(a, b, 1.0), b, 1e-5), "{:?}", interpolate(a, b, 1.0));
        assert!(interpolate(a, b, 1.0).determinant() < 0.0);
    }

    /// 匀速转动：绕 z 轴从 0 转到 2 弧度，t 处就是转了 2t 弧度，半径不变。矩阵逐项线性插值（负对照）在 t = 1/3 处
    /// 只转到 0.52 弧度、半径缩到 0.61，对不上。
    #[test]
    fn rotation_is_interpolated_on_the_arc_not_through_the_chord() {
        let (a, b) = (Mat4::IDENTITY, Mat4::from_rotation_z(2.0));
        for t in [0.1f32, 1.0 / 3.0, 0.5, 0.9] {
            let p = interpolate(a, b, t).transform_point3(Vec3::X);
            assert!((p.length() - 1.0).abs() < 1e-6 && (p.y.atan2(p.x) - 2.0 * t).abs() < 1e-6, "t = {t}: {p:?}");
        }
        let lerp = (a * (2.0 / 3.0) + b * (1.0 / 3.0)).transform_point3(Vec3::X);
        assert!((lerp.y.atan2(lerp.x) - 2.0 / 3.0).abs() > 0.1 && lerp.length() < 0.7, "{lerp:?}");
    }

    /// 平移与缩放线性插值；两个关键帧的四元数异号时走短的那一边（350° 到 10° 经过 0°，不绕一整圈）。
    #[test]
    fn translation_and_scale_are_linear_and_rotation_takes_the_short_way() {
        let a = Mat4::from_scale_rotation_translation(Vec3::splat(1.0), Quat::IDENTITY, Vec3::new(0.0, 0.0, 0.0));
        let b = Mat4::from_scale_rotation_translation(Vec3::splat(3.0), Quat::IDENTITY, Vec3::new(4.0, -8.0, 2.0));
        assert!(close(interpolate(a, b, 0.25), Mat4::from_scale_rotation_translation(Vec3::splat(1.5), Quat::IDENTITY, Vec3::new(1.0, -2.0, 0.5)), 1e-6));
        let deg = |d: f32| Mat4::from_rotation_z(d.to_radians());
        let p = interpolate(deg(350.0), deg(10.0), 0.5).transform_point3(Vec3::X);
        assert!((p - Vec3::X).length() < 1e-5, "{p:?}");
    }
}
