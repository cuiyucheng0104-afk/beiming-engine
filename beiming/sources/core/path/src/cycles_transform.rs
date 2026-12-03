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
//! 运算照原文用 32 位浮点（`transform_to_quat` 里原文就是双精度的地方照旧）；`double` 是同一份代码的双精度版，motion 层用。

/// 同一份移植生成两份：32 位浮点（颜色样本的快门用，和 Cycles 一样）在这一层；双精度（motion 层用）在 `double` 里。
/// `$linear_above`：两个四元数的点积大过它时改走线性插值再归一（Cycles 的 0.9995）。
macro_rules! cycles_motion {
    ($f:ident, $vec3:ident, $vec4:ident, $mat:ident, $sqrt2:expr, $linear_above:expr) => {
        /// Cycles 的 `Transform`：3 行 4 列，`m[行][列]`，第 4 列是平移。
        type Transform = [[$f; 4]; 3];

        /// Cycles 的 `DecomposedTransform`：`x` 旋转的四元数 (x, y, z, w)；`y` 平移与 scale.x；`z` (shear.z, shear.y, 0, scale.y)；
        /// `w` (shear.x, 0, 0, scale.z)。
        #[derive(Clone, Copy)]
        struct Decomposed {
            x: $vec4,
            y: $vec4,
            z: $vec4,
            w: $vec4,
        }

        fn column(m: &Transform, c: usize) -> $vec3 {
            $vec3::new(m[0][c], m[1][c], m[2][c])
        }

        fn set_column(m: &mut Transform, c: usize, v: $vec3) {
            m[0][c] = v.x;
            m[1][c] = v.y;
            m[2][c] = v.z;
        }

        fn safe_divide(v: $vec3, s: $f) -> $vec3 {
            if s != 0.0 { v / s } else { $vec3::ZERO }
        }

        /// util/transform.cpp:23 `transform_to_quat`
        fn transform_to_quat(tfm: &Transform) -> $vec4 {
            let trace = (tfm[0][0] + tfm[1][1] + tfm[2][2]) as f64;
            if trace > 0.0 {
                let mut s = (trace + 1.0).sqrt();
                let w = (s / 2.0) as $f;
                s = 0.5 / s;
                $vec4::new(((tfm[2][1] - tfm[1][2]) as f64 * s) as $f, ((tfm[0][2] - tfm[2][0]) as f64 * s) as $f, ((tfm[1][0] - tfm[0][1]) as f64 * s) as $f, w)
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
                $vec4::new(q[0] as $f, q[1] as $f, q[2] as $f, w as $f)
            }
        }

        /// util/transform.cpp:72 `transform_decompose`（`#else` 那一支：先取缩放与切变，剩下的是旋转）
        fn transform_decompose(tfm: &Transform) -> Decomposed {
            // extract translation
            let mut y = $vec4::new(tfm[0][3], tfm[1][3], tfm[2][3], 0.0);
            // extract rotation
            let mut m = *tfm;
            m[0][3] = 0.0;
            m[1][3] = 0.0;
            m[2][3] = 0.0;
            let mut colx = column(&m, 0);
            let mut coly = column(&m, 1);
            let mut colz = column(&m, 2);
            // extract scale and shear first
            let mut scale = $vec3::ZERO;
            let mut shear = $vec3::ZERO;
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
            // 原文这里只把旋转基与缩放取反、切变不跟着取反，所以行列式为负又带切变的矩阵拆了再合回不到原样（第二列 (1, 1, 0)
            // 合回来是 (-1, 1, 0)）。照原文不改，调用方先用 `recomposes` 把这类矩阵拦下来报不支持。
            if column(&m, 0).cross(column(&m, 1)).dot(column(&m, 2)) < 0.0 {
                scale *= -1.0;
                for c in 0..3 {
                    let v = -column(&m, c);
                    set_column(&mut m, c, v);
                }
            }
            let x = transform_to_quat(&m);
            y.w = scale.x;
            Decomposed { x, y, z: $vec4::new(shear.z, shear.y, 0.0, scale.y), w: $vec4::new(shear.x, 0.0, 0.0, scale.z) }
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
                if $vec3::new(decomp[i].y.w, decomp[i].z.w, decomp[i].w.w) != $vec3::ZERO {
                    continue;
                }
                // （原文：i > 0 取前一个，否则取后一个；只有两个关键帧时就是取另一个）
                decomp[i].x = decomp[1 - i].x;
            }
            decomp
        }

        /// util/transform.h:467 `quat_interpolate`（CPU 那一支）
        fn quat_interpolate(q1: $vec4, q2: $vec4, t: $f) -> $vec4 {
            // NOTE: this does not ensure rotation around shortest angle, q1 and q2
            // are assumed to be matched already in transform_motion_decompose
            let costheta = q1.dot(q2);
            if costheta > $linear_above {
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
            let q0 = $sqrt2 * decomp.x.w;
            let q1 = $sqrt2 * decomp.x.x;
            let q2 = $sqrt2 * decomp.x.y;
            let q3 = $sqrt2 * decomp.x.z;
            let qda = q0 * q1;
            let qdb = q0 * q2;
            let qdc = q0 * q3;
            let qaa = q1 * q1;
            let qab = q1 * q2;
            let qac = q1 * q3;
            let qbb = q2 * q2;
            let qbc = q2 * q3;
            let qcc = q3 * q3;
            let rotation_x = $vec3::new(1.0 - qbb - qcc, -qdc + qab, qdb + qac);
            let rotation_y = $vec3::new(qdc + qab, 1.0 - qaa - qcc, -qda + qbc);
            let rotation_z = $vec3::new(-qdb + qac, qda + qbc, 1.0 - qaa - qbb);
            // scale
            let scale_x = $vec3::new(decomp.y.w, decomp.z.z, decomp.w.y);
            let scale_y = $vec3::new(decomp.z.x, decomp.z.w, decomp.w.z);
            let scale_z = $vec3::new(decomp.z.y, decomp.w.x, decomp.w.w);
            // compose with translation
            [
                [rotation_x.dot(scale_x), rotation_x.dot(scale_y), rotation_x.dot(scale_z), decomp.y.x],
                [rotation_y.dot(scale_x), rotation_y.dot(scale_y), rotation_y.dot(scale_z), decomp.y.y],
                [rotation_z.dot(scale_x), rotation_z.dot(scale_y), rotation_z.dot(scale_z), decomp.y.z],
            ]
        }

        fn rows(m: $mat) -> Transform {
            std::array::from_fn(|r| std::array::from_fn(|c| m.col(c)[r]))
        }

        /// `m` 拆了不插值直接合回来，左上 3×3 与原矩阵逐项相差不超过其中最大绝对值的 1e-4（平移原样拷贝，不用比）。
        /// Cycles 自己对行列式为负又带切变的矩阵、某一轴缩放为 0 的矩阵合不回原样，它的运动模糊在这些实例上本来就是错的；
        /// 这里不比 Cycles 修得更对，而是在插值前拦下来报不支持，不悄悄渲错。
        pub fn recomposes(m: $mat) -> bool {
            let (a, b) = (rows(m), transform_compose(&transform_decompose(&rows(m))));
            let big = (0..3).flat_map(|r| (0..3).map(move |c| (r, c))).map(|(r, c)| a[r][c].abs()).fold(0.0, $f::max);
            (0..3).all(|r| (0..3).all(|c| (a[r][c] - b[r][c]).abs() <= 1e-4 * big))
        }

        /// 两个关键帧 `a`、`b`（物体或相机到世界的仿射矩阵）之间 `t`（[0, 1]）处的变换：util/transform.h:638
        /// `transform_motion_array_interpolate` 在两个关键帧时的情形（step 恒为 0，t 就是 time）。两端先过 `recomposes`。
        pub fn interpolate(a: $mat, b: $mat, t: $f) -> $mat {
            let [a, b] = transform_motion_decompose(&[rows(a), rows(b)]);
            // Interpolate rotation, translation and scale.
            let decomp = Decomposed { x: quat_interpolate(a.x, b.x, t), y: (1.0 - t) * a.y + t * b.y, z: (1.0 - t) * a.z + t * b.z, w: (1.0 - t) * a.w + t * b.w };
            // Compose rotation, translation, scale into matrix.
            let m = transform_compose(&decomp);
            $mat::from_cols($vec4::new(m[0][0], m[1][0], m[2][0], 0.0), $vec4::new(m[0][1], m[1][1], m[2][1], 0.0), $vec4::new(m[0][2], m[1][2], m[2][2], 0.0), $vec4::new(m[0][3], m[1][3], m[2][3], 1.0))
        }
    };
}

use glam::{Mat4, Vec3, Vec4};
cycles_motion!(f32, Vec3, Vec4, Mat4, std::f32::consts::SQRT_2, 0.9995);

/// 北冥：双精度的同一份插值。运动矢量（motion 层）在宿主一侧求快门打开、关上两个时刻的矩阵用它，不带 32 位浮点的舍入：
/// 绕定轴慢转时 32 位的球面插值（反余弦取在 1 附近）差到 1e-7 弧度的量级，投到画面上是 1e-4 像素的量级。也不走 Cycles 在小角度时
/// 改用线性插值的那一支（两帧之间转不到 0.063 弧度时，转角差到 θ³ 的量级，离转轴 1000 像素的点在 90 度快门下差到 3e-3 像素），
/// 只在两帧之间转不到约 3e-6 弧度时才线性插值，那里差到 1e-17 弧度的量级。
pub mod double {
    use glam::{DMat4, DVec3, DVec4};
    cycles_motion!(f64, DVec3, DVec4, DMat4, std::f64::consts::SQRT_2, 1.0 - 1e-12);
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

    /// 双精度的同一份（`double`，motion 层用）：和 32 位的读数一致到 32 位的舍入；绕定轴慢转时转角对到 1e-12 弧度，32 位的那一份
    /// 差到 1e-7 弧度的量级（反余弦取在 1 附近）。
    #[test]
    fn the_double_precision_copy_is_the_same_interpolation() {
        let (a, b) = (Mat4::from_rotation_y(0.1), Mat4::from_rotation_y(0.2));
        let angle = |m: glam::DMat4| m.z_axis.x.atan2(m.z_axis.z);
        let (ta, tb) = (angle(a.as_dmat4()), angle(b.as_dmat4()));
        let mut worst32 = 0.0f64;
        for t in [0.25f32, 0.5, 0.75] {
            let (s, d) = (interpolate(a, b, t), double::interpolate(a.as_dmat4(), b.as_dmat4(), f64::from(t)));
            assert!(close(s, d.as_mat4(), 1e-6), "t = {t}: {s:?} {d:?}");
            let want = ta + (tb - ta) * f64::from(t);
            assert!((angle(d) - want).abs() < 1e-12, "t = {t}: {} vs {want}", angle(d));
            worst32 = worst32.max((angle(s.as_dmat4()) - want).abs());
        }
        assert!(worst32 > 1e-9, "32 位的那一份应带舍入：{worst32}");
        // 每帧只转 0.03 弧度：Cycles 在这里走四元数线性插值再归一，转角差到 1e-7 弧度的量级；双精度那份照样走球面插值
        let (a, b) = (Mat4::from_rotation_y(0.03), Mat4::from_rotation_y(0.06));
        let (ta, tb) = (angle(a.as_dmat4()), angle(b.as_dmat4()));
        let want = ta + (tb - ta) * 0.25;
        assert!((angle(double::interpolate(a.as_dmat4(), b.as_dmat4(), 0.25)) - want).abs() < 1e-12);
        assert!((angle(interpolate(a, b, 0.25).as_dmat4()) - want).abs() > 1e-8, "32 位的那一份走线性插值，应差出来");
    }

    /// 第二列是 (1, 1, 0) 的镜像切变矩阵（x 轴取反、y 列带 x 方向的切变）。
    fn mirror_shear() -> Mat4 {
        Mat4::from_cols(Vec4::new(-1.0, 0.0, 0.0, 0.0), Vec4::new(1.0, 1.0, 0.0, 0.0), Vec4::new(0.0, 0.0, 1.0, 0.0), Vec4::new(2.0, 3.0, 4.0, 1.0))
    }

    /// 拆了不插值直接合回来：纯镜像、镜像加不等比缩放、切变、接近 180 度的转动都回到原样；镜像加切变照 Cycles 原文合不回来，
    /// `recomposes` 把它报出来（第二列合成 (-1, 1, 0)）。
    #[test]
    fn decompose_then_compose_returns_the_matrix() {
        let back = |m: Mat4| {
            let r = transform_compose(&transform_decompose(&rows(m)));
            Mat4::from_cols(Vec4::new(r[0][0], r[1][0], r[2][0], 0.0), Vec4::new(r[0][1], r[1][1], r[2][1], 0.0), Vec4::new(r[0][2], r[1][2], r[2][2], 0.0), Vec4::new(r[0][3], r[1][3], r[2][3], 1.0))
        };
        let shear = Mat4::from_cols(Vec4::X, Vec4::new(0.5, 1.0, 0.0, 0.0), Vec4::new(0.2, -0.3, 1.0, 0.0), Vec4::new(1.0, 0.0, 0.0, 1.0));
        let ok = [
            ("纯镜像", Mat4::from_scale(Vec3::new(-1.0, 1.0, 1.0))),
            ("镜像加不等比缩放", Mat4::from_scale_rotation_translation(Vec3::new(2.0, -0.5, 3.0), Quat::from_rotation_x(0.4), Vec3::new(1.0, 2.0, 3.0))),
            ("切变", Mat4::from_rotation_y(0.7) * shear),
            ("接近 180 度的转动", Mat4::from_rotation_translation(Quat::from_axis_angle(Vec3::new(1.0, 2.0, -1.0).normalize(), std::f32::consts::PI - 1e-3), Vec3::Y)),
            ("正好 180 度", Mat4::from_rotation_z(std::f32::consts::PI)),
        ];
        for (name, m) in ok {
            assert!(close(back(m), m, 1e-5), "{name}: {:?}", back(m));
            assert!(recomposes(m), "{name}");
        }
        let m = mirror_shear();
        assert!((back(m).y_axis.truncate() - Vec3::new(-1.0, 1.0, 0.0)).length() < 1e-6, "{:?}", back(m));
        assert!(!recomposes(m));
        assert!(!recomposes(Mat4::from_rotation_y(0.3) * Mat4::from_scale(Vec3::new(1.0, 1.0, -2.0)) * shear));
    }

    /// 快门内只平移：合得回来的镜像矩阵在快门两端与中间合出的线性部分都和原矩阵相同。镜像加切变的那个两端合出的线性部分
    /// 彼此相同、但都不是原矩阵的（Cycles 原文如此），所以由 `recomposes` 拦在前面，渲染时报不支持。
    #[test]
    fn translation_only_keeps_the_linear_part() {
        let l = |x: Mat4| Mat4::from_cols(x.x_axis, x.y_axis, x.z_axis, Vec4::W);
        let lin = Mat4::from_scale_rotation_translation(Vec3::new(-1.0, 2.0, 0.5), Quat::from_rotation_z(0.9), Vec3::ZERO);
        let (a, b) = (Mat4::from_translation(Vec3::new(1.0, 0.0, 0.0)) * lin, Mat4::from_translation(Vec3::new(5.0, -2.0, 1.0)) * lin);
        for t in [0.0f32, 0.5, 1.0] {
            let m = interpolate(a, b, t);
            assert!(close(l(m), lin, 1e-5), "t = {t}: {m:?}");
        }
        let ms = mirror_shear();
        let (a, b) = (ms, Mat4::from_translation(Vec3::X) * ms);
        let (m0, m1) = (interpolate(a, b, 0.0), interpolate(a, b, 1.0));
        assert!(close(l(m0), l(m1), 1e-6), "{m0:?} {m1:?}");
        assert!(!close(l(m0), l(ms), 0.5));
        assert!(!recomposes(a) && !recomposes(b));
    }
}
