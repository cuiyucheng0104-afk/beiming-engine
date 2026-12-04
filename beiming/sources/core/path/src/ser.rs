// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-License-Identifier: MIT
//! Opt-in Vulkan hardware Shader Execution Reordering (SER) support for `core-render`.
//!
//! Rely-Guarantee / Fail-Closed invariants:
//! 1. Default `SerMode::Off`: zero extra features/limits, `COMPUTE` stage visibility,
//!    and byte-for-byte identical baseline WGSL.
//! 2. `SerMode::Auto`: enables SER only when `hwrt && !merged`, Vulkan backend, both
//!    `EXPERIMENTAL_RAY_TRACING_PIPELINES` and `EXPERIMENTAL_RAY_TRACING_INVOCATION_REORDER`,
//!    driver `RayTracingInvocationReorderMode::Reorder`, and non-zero ray limits hold;
//!    otherwise silently falls back to standard compute with an explicit `SerFallbackReason`.
//! 3. `SerMode::Require`: fails closed with `Err(...)` before device/pipeline creation if any
//!    prerequisite is unmet.
//! 4. Because `VK_EXT_ray_tracing_invocation_reorder` / `SPV_EXT_shader_invocation_reorder`
//!    restricts `reorderThread` to `RayGenerationKHR`, active SER rewrites only `fn main` into
//!    `@ray_generation` (keeping inline `ray_query` and `@compute fn aux_sample` intact).

use anyhow::{anyhow, Result};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum SerMode {
    #[default]
    Off,
    Auto,
    Require,
}

impl SerMode {
    pub fn as_str(self) -> &'static str {
        match self {
            SerMode::Off => "off",
            SerMode::Auto => "auto",
            SerMode::Require => "require",
        }
    }

    pub fn parse(raw: &str) -> Result<SerMode> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "0" | "off" | "false" | "none" => Ok(SerMode::Off),
            "1" | "on" | "auto" | "true" => Ok(SerMode::Auto),
            "require" | "required" | "force" => Ok(SerMode::Require),
            other => Err(anyhow!("invalid SER mode `{other}`: expected one of off|0, auto|1|on, require")),
        }
    }

    pub fn from_vars(var: &dyn Fn(&str) -> Option<String>) -> Result<SerMode> {
        for name in ["BEIMING_SER", "THREERT_SER"] {
            if let Some(v) = var(name) {
                if !v.trim().is_empty() {
                    return Self::parse(&v).map_err(|e| anyhow!("{name}: {e}"));
                }
            }
        }
        Ok(SerMode::Off)
    }

    pub fn from_cli(args: &[String]) -> Result<Option<SerMode>> {
        let mut found = None;
        let mut i = 0;
        while i < args.len() {
            let a = args[i].as_str();
            if a == "--ser" {
                match args.get(i + 1).map(String::as_str) {
                    Some(v) if !v.starts_with('-') && Self::parse(v).is_ok() => {
                        found = Some(Self::parse(v)?);
                        i += 2;
                        continue;
                    }
                    _ => found = Some(SerMode::Auto),
                }
            } else if let Some(val) = a.strip_prefix("--ser=") {
                found = Some(Self::parse(val).map_err(|e| anyhow!("--ser: {e}"))?);
            }
            i += 1;
        }
        Ok(found)
    }

    pub fn resolve_cli_and_env(args: &[String], var: &dyn Fn(&str) -> Option<String>) -> Result<SerMode> {
        match Self::from_cli(args)? {
            Some(cli) => Ok(cli),
            None => Self::from_vars(var),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SerCaps {
    pub backend: wgpu::Backend,
    pub ray_tracing_pipelines: bool,
    pub invocation_reorder: bool,
    pub reorder_mode: wgpu::RayTracingInvocationReorderMode,
    pub max_ray_dispatch_count: u32,
    pub max_ray_recursion_depth: u32,
}

impl SerCaps {
    pub fn probe(adapter: &wgpu::Adapter, info: &wgpu::AdapterInfo) -> SerCaps {
        let features = adapter.features();
        let limits = adapter.limits();
        SerCaps {
            backend: info.backend,
            ray_tracing_pipelines: features.contains(wgpu::Features::EXPERIMENTAL_RAY_TRACING_PIPELINES),
            invocation_reorder: features.contains(wgpu::Features::EXPERIMENTAL_RAY_TRACING_INVOCATION_REORDER),
            reorder_mode: adapter.ray_tracing_invocation_reorder_mode(),
            max_ray_dispatch_count: limits.max_ray_dispatch_count,
            max_ray_recursion_depth: limits.max_ray_recursion_depth,
        }
    }

    pub fn reorder_mode_str(self) -> &'static str {
        match self.reorder_mode {
            wgpu::RayTracingInvocationReorderMode::None => "none",
            wgpu::RayTracingInvocationReorderMode::Reorder => "reorder",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SerContext {
    pub hwrt: bool,
    pub merged: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SerFallbackReason {
    OptedOut,
    MergedLayout,
    NoHwrt,
    NonVulkanBackend,
    MissingRtPipelinesFeature,
    MissingReorderFeature,
    ReorderModeNone,
    InsufficientRayLimits,
}

impl SerFallbackReason {
    pub fn as_str(self) -> &'static str {
        match self {
            SerFallbackReason::OptedOut => "opted_out",
            SerFallbackReason::MergedLayout => "merged_layout",
            SerFallbackReason::NoHwrt => "no_hwrt",
            SerFallbackReason::NonVulkanBackend => "non_vulkan_backend",
            SerFallbackReason::MissingRtPipelinesFeature => "missing_rt_pipelines_feature",
            SerFallbackReason::MissingReorderFeature => "missing_reorder_feature",
            SerFallbackReason::ReorderModeNone => "reorder_mode_none",
            SerFallbackReason::InsufficientRayLimits => "insufficient_ray_limits",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SerState {
    pub requested: SerMode,
    pub active: bool,
    pub caps: SerCaps,
    pub fallback: Option<SerFallbackReason>,
}

pub fn resolve_policy(requested: SerMode, ctx: SerContext, caps: SerCaps) -> Result<SerState> {
    if requested == SerMode::Off {
        return Ok(SerState { requested, active: false, caps, fallback: Some(SerFallbackReason::OptedOut) });
    }
    let blocker = if ctx.merged {
        Some(SerFallbackReason::MergedLayout)
    } else if !ctx.hwrt {
        Some(SerFallbackReason::NoHwrt)
    } else if caps.backend != wgpu::Backend::Vulkan {
        Some(SerFallbackReason::NonVulkanBackend)
    } else if !caps.ray_tracing_pipelines {
        Some(SerFallbackReason::MissingRtPipelinesFeature)
    } else if !caps.invocation_reorder {
        Some(SerFallbackReason::MissingReorderFeature)
    } else if caps.reorder_mode != wgpu::RayTracingInvocationReorderMode::Reorder {
        Some(SerFallbackReason::ReorderModeNone)
    } else if caps.max_ray_dispatch_count == 0 || caps.max_ray_recursion_depth == 0 {
        Some(SerFallbackReason::InsufficientRayLimits)
    } else {
        None
    };

    match (requested, blocker) {
        (_, None) => Ok(SerState { requested, active: true, caps, fallback: None }),
        (SerMode::Auto, Some(reason)) => Ok(SerState { requested, active: false, caps, fallback: Some(reason) }),
        (SerMode::Require, Some(reason)) => Err(anyhow!(
            "SER required (--ser=require / BEIMING_SER=require) but unavailable: {} (backend={:?}, rt_pipelines={}, reorder_feature={}, reorder_mode={}, max_ray_dispatch_count={}, max_ray_recursion_depth={})",
            reason.as_str(),
            caps.backend,
            caps.ray_tracing_pipelines,
            caps.invocation_reorder,
            caps.reorder_mode_str(),
            caps.max_ray_dispatch_count,
            caps.max_ray_recursion_depth,
        )),
        (SerMode::Off, _) => unreachable!(),
    }
}

pub fn probe_and_resolve(adapter: &wgpu::Adapter, info: &wgpu::AdapterInfo, requested: SerMode, hwrt: bool, merged: bool) -> Result<SerState> {
    resolve_policy(requested, SerContext { hwrt, merged }, SerCaps::probe(adapter, info))
}

impl SerState {
    pub fn required_features(&self, adapter_features: wgpu::Features, timestamps: bool) -> wgpu::Features {
        if !self.active {
            return wgpu::Features::empty();
        }
        let mut f = wgpu::Features::EXPERIMENTAL_RAY_TRACING_PIPELINES | wgpu::Features::EXPERIMENTAL_RAY_TRACING_INVOCATION_REORDER;
        if timestamps && adapter_features.contains(wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS) {
            f |= wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS;
        }
        f
    }

    pub fn apply_limits(&self, limits: &mut wgpu::Limits, adapter_limits: &wgpu::Limits) {
        if !self.active {
            return;
        }
        limits.max_ray_dispatch_count = adapter_limits.max_ray_dispatch_count;
        limits.max_ray_recursion_depth = adapter_limits.max_ray_recursion_depth.min(1);
    }

    pub fn stage_visibility(&self) -> wgpu::ShaderStages {
        if self.active { wgpu::ShaderStages::COMPUTE | wgpu::ShaderStages::RAY_GENERATION } else { wgpu::ShaderStages::COMPUTE }
    }

    pub fn report_json(&self) -> serde_json::Value {
        serde_json::json!({
            "requested": self.requested.as_str(),
            "active": self.active,
            "fallbackReason": self.fallback.map(SerFallbackReason::as_str),
            "caps": {
                "backend": format!("{:?}", self.caps.backend),
                "rayTracingPipelines": self.caps.ray_tracing_pipelines,
                "invocationReorder": self.caps.invocation_reorder,
                "reorderMode": self.caps.reorder_mode_str(),
                "maxRayDispatchCount": self.caps.max_ray_dispatch_count,
                "maxRayRecursionDepth": self.caps.max_ray_recursion_depth,
            }
        })
    }
}

/// Intersection-group layout constants shared between TLAS instances and SER `RayTracingPipeline`.
/// `wgpu-core` (`command/ray_tracing.rs` `AsAction::TraceTlas`) validates every bound TLAS's
/// `intersection_index` against `pipeline.intersections.len()` and `required_intersection_ty`
/// even when `@ray_generation` only uses inline `ray_query`.
pub const SER_TRIANGLE_INTERSECTION_INDEX: u32 = 0;
pub const SER_INTERSECTION_GROUP_COUNT: usize = 1;

/// Per-scene Fail-Closed check: `wgpu` trunk `53f6f96e` exposes only `RayTracingIntersectionDescriptor::Triangle`
/// (no AABB variant yet), so scenes with procedural AABB BLASes (`F_PROC`) cannot bind their TLAS to a
/// `RayTracingPass`. In `Auto`, fall back cleanly to `@compute`; in `Require`, fail closed.
pub fn check_scene_ser_compat(requested: SerMode, has_proc_aabb: bool) -> Result<bool> {
    if !has_proc_aabb {
        return Ok(true);
    }
    match requested {
        SerMode::Off | SerMode::Auto => Ok(false),
        SerMode::Require => Err(anyhow!(
            "SER required (--ser=require / BEIMING_SER=require) but scene uses procedural AABB BLAS (F_PROC); current wgpu RayTracingIntersectionDescriptor supports Triangle intersection groups only"
        )),
    }
}

/// Trivial `@miss` + `@closest_hit` stub shader required by `wgpu::RayTracingPipelineDescriptor`
/// and `wgpu-core`'s `AsAction::TraceTlas` SBT validation (unused: raygen uses inline `ray_query`).
pub const SER_MISS_WGSL: &str = "enable wgpu_ray_tracing_pipeline;\nvar<incoming_ray_payload> _ser_unused_payload: u32;\n@miss\n@incoming_payload(_ser_unused_payload)\nfn ser_miss() {}\n@closest_hit\n@incoming_payload(_ser_unused_payload)\nfn ser_closest_hit() {}\n";
pub const SER_MISS_ENTRY: &str = "ser_miss";
pub const SER_CLOSEST_HIT_ENTRY: &str = "ser_closest_hit";

/// Rewrite only `fn main` from `@compute @workgroup_size(...)` + `global_invocation_id` to `@ray_generation` + `ray_invocation_id`.
pub fn rewrite_main_as_raygen(tu: &mut wesl::syntax::TranslationUnit) {
    use wesl::syntax::{Attribute, AttributeNode, BuiltinValue, GlobalDeclaration};
    let mut rewritten = false;
    for decl in tu.global_declarations.iter_mut() {
        let GlobalDeclaration::Function(func) = decl.node_mut() else { continue };
        if func.ident.name().as_str() != "main" {
            continue;
        }
        func.attributes.retain(|a| !matches!(a.node(), Attribute::Compute | Attribute::WorkgroupSize(_)));
        func.attributes.push(AttributeNode::from(Attribute::RayGeneration));
        for param in func.parameters.iter_mut() {
            for attr in param.attributes.iter_mut() {
                if matches!(attr.node(), Attribute::Builtin(BuiltinValue::GlobalInvocationId)) {
                    *attr.node_mut() = Attribute::Builtin(BuiltinValue::RayInvocationId);
                }
            }
        }
        rewritten = true;
        break;
    }
    assert!(rewritten, "SER raygen rewrite: entry point `fn main` not found");
}

pub fn create_miss_module(device: &wgpu::Device) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("ser miss"),
        source: wgpu::ShaderSource::Wgsl(SER_MISS_WGSL.into()),
    })
}

pub fn create_rt_pipeline(
    device: &wgpu::Device,
    pipeline_layout: &wgpu::PipelineLayout,
    module: &wgpu::ShaderModule,
    stub_module: &wgpu::ShaderModule,
    entry: &str,
    constants: &[(&str, f64)],
    cache: Option<&wgpu::PipelineCache>,
) -> wgpu::RayTracingPipeline {
    let intersections = [wgpu::RayTracingIntersectionDescriptor::Triangle {
        closest_hit: wgpu::RayTracingStage {
            module: stub_module,
            entry_point: Some(SER_CLOSEST_HIT_ENTRY),
            compilation_options: Default::default(),
        },
        any_hit: None,
    }];
    debug_assert_eq!(intersections.len(), SER_INTERSECTION_GROUP_COUNT);
    device.create_ray_tracing_pipeline(&wgpu::RayTracingPipelineDescriptor {
        label: Some("pathtrace-ser"),
        layout: Some(pipeline_layout),
        ray_generation: wgpu::RayTracingStage {
            module,
            entry_point: Some(entry),
            compilation_options: wgpu::PipelineCompilationOptions { constants, ..Default::default() },
        },
        miss: wgpu::RayTracingStage {
            module: stub_module,
            entry_point: Some(SER_MISS_ENTRY),
            compilation_options: Default::default(),
        },
        intersections: &intersections,
        max_recursion_depth: 1,
        cache,
    })
}

/// Fail-closed bounds check before `RayTracingPass::trace_rays(w, h, 1)`.
pub fn check_dispatch_dims(w: u32, h: u32, max_ray_dispatch_count: u32) -> Result<()> {
    let total = u64::from(w).saturating_mul(u64::from(h));
    if total == 0 || total > u64::from(max_ray_dispatch_count) {
        return Err(anyhow!(
            "SER ray dispatch {w}x{h} ({total} rays) exceeds device max_ray_dispatch_count ({max_ray_dispatch_count}); disable SER or lower resolution"
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn dispatch_raygen(
    enc: &mut wgpu::CommandEncoder,
    pipeline: &wgpu::RayTracingPipeline,
    bg: &wgpu::BindGroup,
    no_vis: &wgpu::BindGroup,
    w: u32,
    h: u32,
    timestamps: Option<(&wgpu::QuerySet, u32, u32)>,
) {
    if let Some((qs, start_idx, _)) = timestamps {
        enc.write_timestamp(qs, start_idx);
    }
    {
        let mut pass = enc.begin_ray_tracing_pass(&wgpu::RayTracingPassDescriptor { label: Some("pathtrace-ser") });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, bg, &[]);
        pass.set_bind_group(1, no_vis, &[]);
        pass.trace_rays(w, h, 1);
    }
    if let Some((qs, _, end_idx)) = timestamps {
        enc.write_timestamp(qs, end_idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn full_vk_caps() -> SerCaps {
        SerCaps {
            backend: wgpu::Backend::Vulkan,
            ray_tracing_pipelines: true,
            invocation_reorder: true,
            reorder_mode: wgpu::RayTracingInvocationReorderMode::Reorder,
            max_ray_dispatch_count: 1 << 24,
            max_ray_recursion_depth: 1,
        }
    }

    #[test]
    fn ser_mode_default_is_off_and_parsing_is_fail_closed() {
        assert_eq!(SerMode::default(), SerMode::Off);
        for (raw, want) in [
            ("0", SerMode::Off), ("off", SerMode::Off), ("OFF", SerMode::Off), (" false ", SerMode::Off), ("none", SerMode::Off),
            ("1", SerMode::Auto), ("on", SerMode::Auto), ("auto", SerMode::Auto), ("AUTO", SerMode::Auto), ("true", SerMode::Auto),
            ("require", SerMode::Require), ("REQUIRE", SerMode::Require), ("required", SerMode::Require), ("force", SerMode::Require),
        ] {
            assert_eq!(SerMode::parse(raw).unwrap(), want, "raw={raw:?}");
        }
        for bad in ["", "2", "yes", "no", "vulkan", "ser", "enabled"] {
            assert!(SerMode::parse(bad).is_err(), "bad value {bad:?} must fail closed");
        }
    }

    #[test]
    fn env_and_cli_precedence_matrix() {
        let vars = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| (*v).to_string());
        let to_args = |s: &[&str]| s.iter().map(|x| (*x).to_string()).collect::<Vec<_>>();
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&[]), &vars(&[])).unwrap(), SerMode::Off);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&[]), &vars(&[("BEIMING_SER", "   ")])).unwrap(), SerMode::Off);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&[]), &vars(&[("BEIMING_SER", "require"), ("THREERT_SER", "off")])).unwrap(), SerMode::Require);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&[]), &vars(&[("THREERT_SER", "1")])).unwrap(), SerMode::Auto);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&["render-pack", "--ser"]), &vars(&[("BEIMING_SER", "off")])).unwrap(), SerMode::Auto);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&["render-pack", "--ser", "--spp", "16"]), &vars(&[])).unwrap(), SerMode::Auto);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&["render-pack", "--ser", "scene_dir"]), &vars(&[])).unwrap(), SerMode::Auto);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&["--ser", "require"]), &vars(&[("BEIMING_SER", "off")])).unwrap(), SerMode::Require);
        assert_eq!(SerMode::resolve_cli_and_env(&to_args(&["--ser=off"]), &vars(&[("BEIMING_SER", "require")])).unwrap(), SerMode::Off);
        assert!(SerMode::resolve_cli_and_env(&to_args(&[]), &vars(&[("BEIMING_SER", "bogus")])).is_err());
        assert!(SerMode::resolve_cli_and_env(&to_args(&["--ser=bogus"]), &vars(&[])).is_err());
        assert!(check_dispatch_dims(1920, 1080, 1 << 24).is_ok());
        assert!(check_dispatch_dims(0, 1080, 1 << 24).is_err());
        assert!(check_dispatch_dims(8192, 8192, 1 << 24).is_err());
    }

    #[test]
    fn truth_table_exhaustive_cartesian_product() {
        let modes = [SerMode::Off, SerMode::Auto, SerMode::Require];
        let backends = [wgpu::Backend::Vulkan, wgpu::Backend::Metal, wgpu::Backend::Dx12, wgpu::Backend::Gl, wgpu::Backend::BrowserWebGpu];
        let reorder_modes = [wgpu::RayTracingInvocationReorderMode::None, wgpu::RayTracingInvocationReorderMode::Reorder];
        let mut count = 0usize;
        for &mode in &modes {
            for hwrt in [false, true] {
                for merged in [false, true] {
                    for &backend in &backends {
                        for rt_pipelines in [false, true] {
                            for invocation_reorder in [false, true] {
                                for &reorder_mode in &reorder_modes {
                                    for max_dispatch in [0u32, 1 << 20] {
                                        for max_rec in [0u32, 1] {
                                            let ctx = SerContext { hwrt, merged };
                                            let caps = SerCaps { backend, ray_tracing_pipelines: rt_pipelines, invocation_reorder, reorder_mode, max_ray_dispatch_count: max_dispatch, max_ray_recursion_depth: max_rec };
                                            let all_ok = hwrt && !merged && backend == wgpu::Backend::Vulkan && rt_pipelines && invocation_reorder && reorder_mode == wgpu::RayTracingInvocationReorderMode::Reorder && max_dispatch > 0 && max_rec > 0;
                                            let res = resolve_policy(mode, ctx, caps);
                                            match mode {
                                                SerMode::Off => { let st = res.unwrap(); assert!(!st.active && st.fallback == Some(SerFallbackReason::OptedOut)); }
                                                SerMode::Auto => { let st = res.unwrap(); assert_eq!(st.active, all_ok); assert_eq!(st.fallback.is_none(), all_ok); }
                                                SerMode::Require => if all_ok { let st = res.unwrap(); assert!(st.active && st.fallback.is_none()); } else { assert!(res.is_err()); }
                                            }
                                            count += 1;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(count, 3 * 2 * 2 * 5 * 2 * 2 * 2 * 2 * 2);
    }

    #[test]
    fn property_based_rely_guarantee_invariants() {
        let mut seed = 0x5EED_0288_u64;
        let mut next = || { seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407); seed };
        let backends = [wgpu::Backend::Vulkan, wgpu::Backend::Metal, wgpu::Backend::Dx12, wgpu::Backend::Gl, wgpu::Backend::Noop];
        let modes = [SerMode::Off, SerMode::Auto, SerMode::Require];
        for _ in 0..1024 {
            let mode = modes[(next() as usize) % modes.len()];
            let ctx = SerContext { hwrt: (next() & 1) != 0, merged: (next() & 1) != 0 };
            let caps = SerCaps {
                backend: backends[(next() as usize) % backends.len()],
                ray_tracing_pipelines: (next() & 1) != 0,
                invocation_reorder: (next() & 1) != 0,
                reorder_mode: if (next() & 1) != 0 { wgpu::RayTracingInvocationReorderMode::Reorder } else { wgpu::RayTracingInvocationReorderMode::None },
                max_ray_dispatch_count: if (next() & 1) != 0 { (next() as u32).max(1) } else { 0 },
                max_ray_recursion_depth: (next() % 4) as u32,
            };
            if let Ok(st) = resolve_policy(mode, ctx, caps) {
                let mut lim = wgpu::Limits::default();
                let mut adapter_lim = wgpu::Limits::default();
                adapter_lim.max_ray_dispatch_count = caps.max_ray_dispatch_count;
                adapter_lim.max_ray_recursion_depth = caps.max_ray_recursion_depth;
                st.apply_limits(&mut lim, &adapter_lim);
                if !st.active {
                    assert!(st.required_features(wgpu::Features::all(), true).is_empty());
                    assert_eq!(st.stage_visibility(), wgpu::ShaderStages::COMPUTE);
                    assert_eq!((lim.max_ray_dispatch_count, lim.max_ray_recursion_depth), (0, 0));
                    assert!(st.fallback.is_some());
                } else {
                    assert!(caps.backend == wgpu::Backend::Vulkan && ctx.hwrt && !ctx.merged && caps.ray_tracing_pipelines && caps.invocation_reorder && caps.reorder_mode == wgpu::RayTracingInvocationReorderMode::Reorder);
                    let req = st.required_features(wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS, true);
                    assert!(req.contains(wgpu::Features::EXPERIMENTAL_RAY_TRACING_PIPELINES | wgpu::Features::EXPERIMENTAL_RAY_TRACING_INVOCATION_REORDER | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS));
                    assert_eq!(st.stage_visibility(), wgpu::ShaderStages::COMPUTE | wgpu::ShaderStages::RAY_GENERATION);
                    assert_eq!((lim.max_ray_dispatch_count, lim.max_ray_recursion_depth), (caps.max_ray_dispatch_count, 1));
                    assert!(st.fallback.is_none());
                }
                let j = st.report_json();
                assert!(j["requested"].is_string() && j["active"].is_boolean() && j["caps"]["backend"].is_string() && j["caps"]["reorderMode"].is_string());
            }
        }
    }

    #[test]
    fn rewrite_main_as_raygen_preserves_aux_sample() {
        let src = "@compute @workgroup_size(8, 8, 1)\nfn aux_sample(@builtin(global_invocation_id) gid: vec3<u32>) {}\n@compute @workgroup_size(8, 8, 1)\nfn main(@builtin(global_invocation_id) gid: vec3<u32>) {}\n";
        let mut tu: wesl::syntax::TranslationUnit = src.parse().unwrap();
        rewrite_main_as_raygen(&mut tu);
        let out = tu.to_string();
        assert!(out.contains("@compute") && out.contains("fn aux_sample") && out.contains("@ray_generation") && out.contains("@builtin(ray_invocation_id)"));
        assert_eq!((out.matches("@compute").count(), out.matches("global_invocation_id").count()), (1, 1));
    }

    #[test]
    fn ser_miss_wgsl_validates_and_generates_spirv() {
        let m = naga::front::wgsl::parse_str(SER_MISS_WGSL).expect("SER_MISS_WGSL parses");
        let stages: Vec<(&str, naga::ShaderStage)> = m.entry_points.iter().map(|e| (e.name.as_str(), e.stage)).collect();
        assert!(stages.contains(&(SER_MISS_ENTRY, naga::ShaderStage::Miss)), "missing @miss entry: {stages:?}");
        assert!(stages.contains(&(SER_CLOSEST_HIT_ENTRY, naga::ShaderStage::ClosestHit)), "missing @closest_hit entry: {stages:?}");
        let info = naga::valid::Validator::new(naga::valid::ValidationFlags::all(), naga::valid::Capabilities::all()).validate(&m).expect("SER_MISS_WGSL validates");
        let spv = naga::back::spv::Options { lang_version: (1, 4), fake_missing_bindings: true, ..Default::default() };
        assert!(!naga::back::spv::write_vec(&m, &info, &spv, None).expect("SPIR-V").is_empty());
    }

    #[test]
    fn sbt_hit_group_bounds_and_proc_aabb_compat() {
        // Lock invariant: Triangle TLAS instance intersection_index (0) is strictly in bounds of SBT hit groups.
        assert!((SER_TRIANGLE_INTERSECTION_INDEX as usize) < SER_INTERSECTION_GROUP_COUNT);
        assert_eq!(SER_INTERSECTION_GROUP_COUNT, 1);
        // Triangle scenes always stay on SER path; F_PROC AABB scenes fall back in Auto and fail closed in Require.
        assert_eq!(check_scene_ser_compat(SerMode::Off, false).unwrap(), true);
        assert_eq!(check_scene_ser_compat(SerMode::Auto, false).unwrap(), true);
        assert_eq!(check_scene_ser_compat(SerMode::Require, false).unwrap(), true);
        assert_eq!(check_scene_ser_compat(SerMode::Off, true).unwrap(), false);
        assert_eq!(check_scene_ser_compat(SerMode::Auto, true).unwrap(), false);
        assert!(check_scene_ser_compat(SerMode::Require, true).is_err());
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn ser_rt_pipeline_sbt_and_tlas_submit_on_gpu() {
        use wgpu::util::DeviceExt;
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
        let Ok(adapter) = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            ..Default::default()
        })) else {
            return eprintln!("skipped: no GPU adapter");
        };
        let need = wgpu::Features::EXPERIMENTAL_RAY_QUERY | wgpu::Features::EXPERIMENTAL_RAY_TRACING_PIPELINES;
        if !adapter.features().contains(need) {
            return eprintln!("skipped: adapter {} lacks ray tracing pipelines", adapter.get_info().name);
        }
        let ts_feats = wgpu::Features::TIMESTAMP_QUERY | wgpu::Features::TIMESTAMP_QUERY_INSIDE_ENCODERS;
        let has_ts = adapter.features().contains(ts_feats);
        let req_feats = if has_ts { need | ts_feats } else { need };
        let al = adapter.limits();
        if al.max_ray_dispatch_count == 0 || al.max_ray_recursion_depth == 0 {
            return eprintln!("skipped: adapter {} reports zero ray dispatch/recursion limits", adapter.get_info().name);
        }
        let mut limits = wgpu::Limits::default().or_worse_values_from(&al);
        limits.max_acceleration_structures_per_shader_stage = al.max_acceleration_structures_per_shader_stage;
        limits.max_blas_geometry_count = al.max_blas_geometry_count;
        limits.max_blas_primitive_count = al.max_blas_primitive_count;
        limits.max_tlas_instance_count = al.max_tlas_instance_count;
        limits.max_ray_dispatch_count = al.max_ray_dispatch_count;
        limits.max_ray_recursion_depth = al.max_ray_recursion_depth.min(1);
        let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor {
            label: Some("ser-sbt-test"),
            required_features: req_feats,
            required_limits: limits,
            experimental_features: unsafe { wgpu::ExperimentalFeatures::enabled() },
            ..Default::default()
        })).expect("request_device");

        // Build a 1-triangle BLAS and a TLAS with intersection_index = SER_TRIANGLE_INTERSECTION_INDEX (0).
        let verts: [[f32; 3]; 3] = [[-1.0, -1.0, 2.0], [1.0, -1.0, 2.0], [0.0, 1.0, 2.0]];
        let vbuf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("tri"), contents: bytemuck::cast_slice(&verts), usage: wgpu::BufferUsages::BLAS_INPUT,
        });
        let size = wgpu::BlasTriangleGeometrySizeDescriptor {
            vertex_format: wgpu::VertexFormat::Float32x3, vertex_count: 3, index_format: None, index_count: None,
            flags: wgpu::AccelerationStructureGeometryFlags::OPAQUE,
        };
        let blas = device.create_blas(
            &wgpu::CreateBlasDescriptor { label: Some("blas"), flags: wgpu::AccelerationStructureFlags::PREFER_FAST_TRACE, update_mode: wgpu::AccelerationStructureUpdateMode::Build },
            wgpu::BlasGeometrySizeDescriptors::Triangles { descriptors: vec![size.clone()] },
        );
        let mut tlas = device.create_tlas(&wgpu::CreateTlasDescriptor {
            label: Some("tlas"), max_instances: 1, flags: wgpu::AccelerationStructureFlags::PREFER_FAST_TRACE, update_mode: wgpu::AccelerationStructureUpdateMode::Build,
        });
        tlas[0] = Some(wgpu::TlasInstance::new(&blas, [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0], 0, 0xff, SER_TRIANGLE_INTERSECTION_INDEX, wgpu::AccelerationStructureInstanceFlags::empty()));

        let mut enc = device.create_command_encoder(&Default::default());
        enc.build_acceleration_structures(
            [&wgpu::BlasBuildEntry {
                blas: &blas,
                geometry: wgpu::BlasGeometries::TriangleGeometries(vec![wgpu::BlasTriangleGeometry {
                    size: &size, vertex_buffer: &vbuf, first_vertex: 0, vertex_stride: 12,
                    index_buffer: None, first_index: None, transform_buffer: None, transform_buffer_offset: None,
                }]),
            }],
            [&tlas],
        );
        queue.submit([enc.finish()]);

        // Raygen shader using inline ray_query (matching SER kernel architecture) through create_rt_pipeline + dispatch_raygen.
        let rgen_wgsl = r#"
enable wgpu_ray_query;
enable wgpu_ray_tracing_pipeline;
@group(0) @binding(0) var acc: acceleration_structure;
@group(0) @binding(1) var<storage, read_write> out: array<u32, 2>;
@ray_generation
fn main(@builtin(ray_invocation_id) id: vec3<u32>) {
    var rq: ray_query;
    let dir = select(vec3<f32>(0.0, 0.0, -1.0), vec3<f32>(0.0, 0.0, 1.0), id.x == 1u);
    rayQueryInitialize(&rq, acc, RayDesc(RAY_FLAG_FORCE_OPAQUE, 0xffu, 0.001, 100.0, vec3<f32>(0.0), dir));
    rayQueryProceed(&rq);
    let hit = rayQueryGetCommittedIntersection(&rq);
    out[id.x] = select(0u, 1u, hit.kind == RAY_QUERY_INTERSECTION_TRIANGLE);
}
"#;
        let vis = wgpu::ShaderStages::COMPUTE | wgpu::ShaderStages::RAY_GENERATION;
        let bgl0 = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("bg0"),
            entries: &[
                wgpu::BindGroupLayoutEntry { binding: 0, visibility: vis, ty: wgpu::BindingType::AccelerationStructure { vertex_return: false }, count: None },
                wgpu::BindGroupLayoutEntry { binding: 1, visibility: vis, ty: wgpu::BindingType::Buffer { ty: wgpu::BufferBindingType::Storage { read_only: false }, has_dynamic_offset: false, min_binding_size: None }, count: None },
            ],
        });
        let bgl1 = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor { label: Some("bg1"), entries: &[] });
        let pl = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor { label: None, bind_group_layouts: &[Some(&bgl0), Some(&bgl1)], immediate_size: 0 });
        let rgen_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor { label: Some("rgen"), source: wgpu::ShaderSource::Wgsl(rgen_wgsl.into()) });
        let stub_mod = create_miss_module(&device);
        let pipe = create_rt_pipeline(&device, &pl, &rgen_mod, &stub_mod, "main", &[], None);

        let out_buf = device.create_buffer(&wgpu::BufferDescriptor { label: Some("out"), size: 8, usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC, mapped_at_creation: false });
        let read_buf = device.create_buffer(&wgpu::BufferDescriptor { label: Some("read"), size: 8, usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST, mapped_at_creation: false });
        let bg0 = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None, layout: &bgl0,
            entries: &[
                wgpu::BindGroupEntry { binding: 0, resource: tlas.as_binding() },
                wgpu::BindGroupEntry { binding: 1, resource: out_buf.as_entire_binding() },
            ],
        });
        let bg1 = device.create_bind_group(&wgpu::BindGroupDescriptor { label: None, layout: &bgl1, entries: &[] });

        let qs = has_ts.then(|| device.create_query_set(&wgpu::QuerySetDescriptor { label: Some("ser-ts"), ty: wgpu::QueryType::Timestamp, count: 2 }));
        let ts_res = has_ts.then(|| device.create_buffer(&wgpu::BufferDescriptor { label: Some("ser-ts-res"), size: 16, usage: wgpu::BufferUsages::QUERY_RESOLVE, mapped_at_creation: false }));
        let mut enc = device.create_command_encoder(&Default::default());
        dispatch_raygen(&mut enc, &pipe, &bg0, &bg1, 2, 1, qs.as_ref().map(|q| (q, 0, 1)));
        if let (Some(q), Some(r)) = (&qs, &ts_res) {
            enc.resolve_query_set(q, 0..2, r, 0);
        }
        enc.copy_buffer_to_buffer(&out_buf, 0, &read_buf, 0, 8);
        queue.submit([enc.finish()]);
        read_buf.slice(..).map_async(wgpu::MapMode::Read, |_| {});
        device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
        let data = read_buf.slice(..).get_mapped_range().unwrap();
        let vals: &[u32] = bytemuck::cast_slice(&data);
        assert_eq!(vals, &[0u32, 1u32], "ray 0 must miss, ray 1 must hit via inline ray_query in @ray_generation");
    }

    #[test]
    fn non_vulkan_and_metal_always_fail_closed_in_auto() {
        let mut metal = full_vk_caps();
        metal.backend = wgpu::Backend::Metal;
        let st = resolve_policy(SerMode::Auto, SerContext { hwrt: true, merged: false }, metal).unwrap();
        assert!(!st.active && st.fallback == Some(SerFallbackReason::NonVulkanBackend));

        let mut no_reorder = full_vk_caps();
        no_reorder.reorder_mode = wgpu::RayTracingInvocationReorderMode::None;
        let st2 = resolve_policy(SerMode::Auto, SerContext { hwrt: true, merged: false }, no_reorder).unwrap();
        assert!(!st2.active && st2.fallback == Some(SerFallbackReason::ReorderModeNone));
    }
}
