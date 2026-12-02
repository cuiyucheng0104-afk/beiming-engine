// 源自 ThreeRT（github.com/meshy-dev/ThreeRT）固定提交 c946cc96bdb08979224e851a7fc67a066b1b456b 的 renderer/src/denoise.rs，MIT 许可，版权人 Meshy LLC（2026）。这个文件北冥有没有改过、改了什么，见 ../PROVENANCE.md，许可全文见 ../LICENSE-upstream.txt。
//! Edge-avoiding a-trous wavelet denoiser (Dammertz et al. 2010) guided by first-hit albedo / normal and
//! per-pixel luminance variance of the mean. Operates on demodulated irradiance so texture detail survives.
//! The luminance edge-stopping width comes from the variance filtered over 3 x 3 pixels (SVGF, Schied et al. 2017):
//! with each pixel's own, a pixel among fireflies that drew none (low mean, low variance) rejected all its neighbours
//! and stayed a dark hole (Bistro's glossy shop windows, Zero Day's machine tops).

use glam::Vec3;
use rayon::prelude::*;

pub fn denoise(w: usize, h: usize, color: &[Vec3], albedo: &[Vec3], normal: &[Vec3], variance: &[f32], iterations: u32) -> Vec<Vec3> {
    let n = w * h;
    let eps = Vec3::splat(1e-3);
    let demod: Vec<Vec3> = (0..n).map(|i| color[i] / albedo[i].max(eps)).collect();
    let mut cur = demod;
    let mut var: Vec<f32> = (0..n).map(|i| variance[i] / albedo[i].max(eps).dot(Vec3::new(0.2126, 0.7152, 0.0722)).powi(2)).collect();
    const K: [f32; 3] = [3.0 / 8.0, 1.0 / 4.0, 1.0 / 16.0];
    for it in 0..iterations {
        let step = 1isize << it;
        // 3 x 3 Gaussian of the variance (the edge-stopping width; the propagated variance stays per pixel).
        let var_f: Vec<f32> = (0..n)
            .into_par_iter()
            .map(|i| {
                let (x, y) = ((i % w) as isize, (i / w) as isize);
                let (mut s, mut ws) = (0.0f32, 0.0f32);
                for dy in -1isize..=1 {
                    for dx in -1isize..=1 {
                        let (qx, qy) = (x + dx, y + dy);
                        if qx < 0 || qy < 0 || qx >= w as isize || qy >= h as isize {
                            continue;
                        }
                        let k = [0.5f32, 0.25][dx.unsigned_abs().min(1)] * [0.5f32, 0.25][dy.unsigned_abs().min(1)];
                        s += k * var[qy as usize * w + qx as usize];
                        ws += k;
                    }
                }
                s / ws
            })
            .collect();
        let (next, next_var): (Vec<Vec3>, Vec<f32>) = (0..n)
            .into_par_iter()
            .map(|i| {
                let (x, y) = ((i % w) as isize, (i / w) as isize);
                let cp = cur[i];
                let lp = luminance(cp);
                let np = normal[i];
                let ap = albedo[i];
                let sigma_l = 4.0 * var_f[i].max(0.0).sqrt() + 1e-4;
                let (mut sum, mut wsum, mut vsum) = (Vec3::ZERO, 0.0f32, 0.0f32);
                for dy in -2isize..=2 {
                    for dx in -2isize..=2 {
                        let (qx, qy) = (x + dx * step, y + dy * step);
                        if qx < 0 || qy < 0 || qx >= w as isize || qy >= h as isize {
                            continue;
                        }
                        let q = qy as usize * w + qx as usize;
                        let k = K[dx.unsigned_abs()] * K[dy.unsigned_abs()];
                        let cq = cur[q];
                        let wl = (-(lp - luminance(cq)).abs() / sigma_l).exp();
                        let wn = np.dot(normal[q]).max(0.0).powi(64);
                        let wa = (-(ap - albedo[q]).length_squared() / 0.01).exp();
                        let wt = k * wl * wn * wa;
                        sum += cq * wt;
                        vsum += wt * wt * var[q];
                        wsum += wt;
                    }
                }
                if wsum > 0.0 { (sum / wsum, vsum / (wsum * wsum)) } else { (cp, var[i]) }
            })
            .unzip();
        cur = next;
        var = next_var;
    }
    (0..n).map(|i| cur[i] * albedo[i].max(eps)).collect()
}

fn luminance(c: Vec3) -> f32 {
    c.dot(Vec3::new(0.2126, 0.7152, 0.0722))
}

/// 北冥：OIDN 降噪在哪台设备上做。Cycles 最终渲染默认在 CPU 上降噪（界面属性 `denoising_use_gpu` 默认关）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OidnDevice {
    Cpu,
    Cuda,
    Hip,
    Metal,
    /// 库自己挑（最快的一个）
    Default,
}

/// 北冥：辅助层（反照率、法线）的预过滤，照 Cycles 的 `denoising_prefilter`（默认 `Accurate`）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Prefilter {
    /// 辅助层当作没有噪声：不单独降噪，颜色那一遍开 `cleanAux`
    None,
    /// 颜色与带噪的辅助层一起降噪：`cleanAux` 关
    Fast,
    /// 先各用一个 RT 过滤器单独降噪反照率与法线（原地），颜色那一遍开 `cleanAux`
    Accurate,
}

impl OidnDevice {
    pub const NAMES: &str = "cpu、cuda、hip、metal、default";

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "cpu" => Self::Cpu,
            "cuda" => Self::Cuda,
            "hip" => Self::Hip,
            "metal" => Self::Metal,
            "default" => Self::Default,
            _ => return None,
        })
    }
}

impl Prefilter {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "none" => Self::None,
            "fast" => Self::Fast,
            "accurate" => Self::Accurate,
            _ => return None,
        })
    }
}

/// Intel Open Image Denoise (RT filter, albedo + normal guided).
/// 北冥：照 Cycles 最终渲染的降噪接法（对照表见 ../README.md「降噪的口径」）：颜色是场景线性的样本均值，不乘曝光、不设
/// `inputScale`（库自己从图上估）；`hdr` 开、`srgb` 关；引导是反照率加法线，法线是降噪特征的相机空间均值（看 +Z、Y 向上），
/// 不归一；质量 `HIGH`，预过滤的两个过滤器也是。颜色原地输出。`cleanAux` 直接经 C 接口按 OIDN 的参数名设：`oidn` crate 2.5.1
/// 的 `RayTracing::clean_aux` 设的名字是 `clean_aux`，OIDN 2.5 不认（只认 `cleanAux`），设了等于没设；单独降噪辅助层
/// 这个 crate 也没有接口。所以整段都走 crate 的 C 绑定（`oidn::sys`），设备与缓冲用 crate 的安全接口。
/// 两档（特性 `oidn` 链 crate 2.5.1 与 OIDN 2.5；特性 `oidn23` 链 crate 2.3.3 与 OIDN 2.3，清单由 ../chassis/build.mjs 生成）
/// 用同一段：两版 C 绑定里用到的函数、参数名、`OIDN_FORMAT_FLOAT3` 与 `OIDN_QUALITY_HIGH`（6）都一样，2.3.3 的 `RayTracing`
/// 同样把 `cleanAux` 写成 `clean_aux`；差别只在安全接口的返回值，见下面的 `api`。
#[cfg(any(feature = "oidn", feature = "oidn23"))]
pub fn oidn(w: usize, h: usize, color: &[Vec3], albedo: &[Vec3], normal: &[Vec3], device: OidnDevice, prefilter: Prefilter) -> Result<Vec<Vec3>, String> {
    use oidn::sys::*;
    let dev = api::device(device).map_err(|e| format!("建不了 OIDN 设备（{device:?}）：{e}"))?;
    let buf = |v: &[Vec3]| api::buffer(&dev, &v.iter().flat_map(|c| [c.x, c.y, c.z]).collect::<Vec<f32>>()).map_err(|e| format!("OIDN 缓冲：{e}"));
    let (c, a, n) = (buf(color)?, buf(albedo)?, buf(normal)?);
    // 一个 RT 过滤器：inputs 是 (图名, 缓冲)，输出写进 out；color 为真时是颜色那一遍（hdr、srgb、cleanAux）
    let run = |inputs: &[(&std::ffi::CStr, &oidn::Buffer)], out: &oidn::Buffer, color: bool, clean_aux: bool| -> Result<(), String> {
        api::check(&dev).map_err(|e| format!("OIDN 之前的错：{e}"))?;
        unsafe {
            let f = oidnNewFilter(dev.raw(), c"RT".as_ptr());
            if f.is_null() {
                return Err(format!("oidnNewFilter：{:?}", dev.get_error()));
            }
            for (name, b) in inputs.iter().chain([(c"output", out)].iter()) {
                oidnSetFilterImage(f, name.as_ptr(), b.raw(), OIDNFormat_OIDN_FORMAT_FLOAT3, w, h, 0, 0, 0);
            }
            if color {
                oidnSetFilterBool(f, c"hdr".as_ptr(), true);
                oidnSetFilterBool(f, c"srgb".as_ptr(), false);
                oidnSetFilterBool(f, c"cleanAux".as_ptr(), clean_aux);
            }
            oidnSetFilterInt(f, c"quality".as_ptr(), OIDNQuality_OIDN_QUALITY_HIGH as _);
            oidnCommitFilter(f);
            oidnExecuteFilter(f);
            oidnReleaseFilter(f);
        }
        api::check(&dev).map_err(|e| format!("OIDN：{e}"))
    };
    if prefilter == Prefilter::Accurate {
        run(&[(c"albedo", &a)], &a, false, false)?;
        run(&[(c"normal", &n)], &n, false, false)?;
    }
    run(&[(c"color", &c), (c"albedo", &a), (c"normal", &n)], &c, true, prefilter != Prefilter::Fast)?;
    let out = api::read(&c).map_err(|e| format!("读回 OIDN 的输出：{e}"))?;
    Ok(out.chunks(3).map(|p| Vec3::new(p[0], p[1], p[2])).collect())
}

#[cfg(all(feature = "oidn", feature = "oidn23"))]
compile_error!("特性 oidn（OIDN 2.5）与 oidn23（OIDN 2.3）只能开一个：两档链接不同版本的库，crate 也是同名的两个版本");

/// crate 2.5.1 的安全接口：设备、缓冲、读回都返回 `Result<_, oidn::Error>`
#[cfg(feature = "oidn")]
mod api {
    use super::OidnDevice;
    pub fn device(d: OidnDevice) -> Result<oidn::Device, String> {
        match d {
            OidnDevice::Cpu => oidn::Device::cpu(),
            OidnDevice::Cuda => oidn::Device::cuda(),
            OidnDevice::Hip => oidn::Device::hip(),
            OidnDevice::Metal => oidn::Device::metal(),
            OidnDevice::Default => oidn::Device::new(),
        }
        .map_err(|e| e.to_string())
    }
    pub fn buffer(dev: &oidn::Device, v: &[f32]) -> Result<oidn::Buffer, String> {
        dev.create_buffer(v).map_err(|e| e.to_string())
    }
    pub fn check(dev: &oidn::Device) -> Result<(), String> {
        dev.get_error().map_err(|e| e.to_string())
    }
    pub fn read(b: &oidn::Buffer) -> Result<Vec<f32>, String> {
        b.read().map_err(|e| e.to_string())
    }
}

/// crate 2.3.3 的安全接口：`Device::cpu()`、`new()` 直接返回设备（不查空句柄，所以建完先查一次错），`cuda()`、`hip()`、`metal()` 返回
/// `Option`；`create_buffer` 返回 `Option`，`read` 直接返回数据；`get_error` 的错是（错误码，库给的说明）
#[cfg(feature = "oidn23")]
mod api {
    use super::OidnDevice;
    pub fn device(d: OidnDevice) -> Result<oidn::Device, String> {
        let dev = match d {
            OidnDevice::Cpu => Some(oidn::Device::cpu()),
            OidnDevice::Cuda => oidn::Device::cuda(),
            OidnDevice::Hip => oidn::Device::hip(),
            OidnDevice::Metal => oidn::Device::metal(),
            OidnDevice::Default => Some(oidn::Device::new()),
        }
        .ok_or("库没建出这类设备")?;
        check(&dev)?;
        Ok(dev)
    }
    pub fn buffer(dev: &oidn::Device, v: &[f32]) -> Result<oidn::Buffer, String> {
        dev.create_buffer(v).ok_or_else(|| check(dev).err().unwrap_or_else(|| "建不了缓冲".into()))
    }
    pub fn check(dev: &oidn::Device) -> Result<(), String> {
        dev.get_error().map_err(|(e, msg)| format!("{e:?}：{msg}"))
    }
    pub fn read(b: &oidn::Buffer) -> Result<Vec<f32>, String> {
        Ok(b.read())
    }
}

#[cfg(not(any(feature = "oidn", feature = "oidn23")))]
pub fn oidn(_w: usize, _h: usize, _c: &[Vec3], _a: &[Vec3], _n: &[Vec3], _d: OidnDevice, _p: Prefilter) -> Result<Vec<Vec3>, String> {
    Err("这个程序没编进 OIDN（cargo 特性 oidn 或 oidn23）".into())
}

#[cfg(test)]
mod tests {
    use super::OidnDevice;

    #[test]
    fn oidn_device_parse_all_variants_and_rejects_invalid() {
        assert_eq!(OidnDevice::parse("cpu"), Some(OidnDevice::Cpu));
        assert_eq!(OidnDevice::parse("cuda"), Some(OidnDevice::Cuda));
        assert_eq!(OidnDevice::parse("hip"), Some(OidnDevice::Hip));
        assert_eq!(OidnDevice::parse("metal"), Some(OidnDevice::Metal));
        assert_eq!(OidnDevice::parse("default"), Some(OidnDevice::Default));
        for bad in ["", "HIP", "sycl", "gpu", "rocm"] {
            assert_eq!(OidnDevice::parse(bad), None, "{bad:?}");
        }
        assert_eq!(OidnDevice::NAMES, "cpu、cuda、hip、metal、default");
    }
}
