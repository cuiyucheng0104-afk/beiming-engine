// SPDX-License-Identifier: MIT
// Copyright (c) 2026 北冥引擎 Beiming Engine
//! issue #290 最小验证：vello + parley 在 4K 画一帧显示层（带描边的中文标题、几条矢量描边线、一个半透明色块），
//! 读回成 PNG，并分段计时（场景编码 / GPU 渲染 / 读回）。
//! 用法：vello-overlay-poc <字体文件> <输出.png> [帧数=30] [预热=5]
use std::time::Instant;

use parley::{FontContext, FontFamily, LayoutContext, PositionedLayoutItem, StyleProperty};
use vello::kurbo::{Affine, BezPath, Rect, Stroke};
use vello::peniko::{Blob, Color, Fill};
use vello::wgpu;
use vello::{AaConfig, AaSupport, RenderParams, Renderer, RendererOptions, Scene};

const W: u32 = 3840;
const H: u32 = 2160;
const TITLE: &str = "北冥有鱼，其名为鲲。鲲之大，不知其几千里也";

fn build_scene(scene: &mut Scene, fcx: &mut FontContext, lcx: &mut LayoutContext<()>, family: &str) {
    scene.reset();
    // 半透明色块（字幕底板）
    scene.fill(Fill::NonZero, Affine::IDENTITY, Color::from_rgba8(20, 40, 70, 110), None, &Rect::new(240.0, 1700.0, 3600.0, 2020.0));
    // 几条矢量描边线
    for i in 0..6 {
        let y = 300.0 + i as f64 * 180.0;
        let mut p = BezPath::new();
        p.move_to((200.0, y));
        p.curve_to((1200.0, y - 220.0), (2600.0, y + 220.0), (3640.0, y));
        let c = Color::from_rgba8(200, 60 + i as u8 * 30, 40, 220);
        scene.stroke(&Stroke::new(4.0 + i as f64 * 3.0), Affine::IDENTITY, c, None, &p);
    }
    // 标题：先描边（黑），再填色（白）
    let mut b = lcx.ranged_builder(fcx, TITLE, 1.0, true);
    b.push_default(StyleProperty::FontSize(132.0));
    b.push_default(StyleProperty::FontFamily(FontFamily::from(family)));
    let mut layout = b.build(TITLE);
    layout.break_all_lines(Some(3400.0));
    let origin = Affine::translate((((W as f32 - layout.width()) / 2.0) as f64, 1780.0));
    for line in layout.lines() {
        for item in line.items() {
            let PositionedLayoutItem::GlyphRun(run) = item else { continue };
            let r = run.run();
            let nc: Vec<i16> = r.normalized_coords().iter().map(|c| c.to_bits()).collect();
            let glyphs = || run.positioned_glyphs().map(|g| vello::Glyph { id: g.id, x: g.x, y: g.y });
            scene.draw_glyphs(r.font()).font_size(r.font_size()).normalized_coords(&nc).transform(origin)
                .brush(Color::from_rgba8(0, 0, 0, 255)).draw(&Stroke::new(10.0), glyphs());
            scene.draw_glyphs(r.font()).font_size(r.font_size()).normalized_coords(&nc).transform(origin)
                .brush(Color::from_rgba8(255, 250, 235, 255)).draw(Fill::NonZero, glyphs());
        }
    }
}

fn median(v: &mut Vec<f64>) -> f64 { v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v[v.len() / 2] }

// 两帧 RGBA 逐字节对比：返回（不同的像素数，最大通道差）
fn diff(a: &[u8], b: &[u8]) -> (usize, u8) {
    let mut n = 0; let mut m = 0u8;
    for (p, q) in a.chunks(4).zip(b.chunks(4)) {
        if p != q { n += 1; for k in 0..4 { m = m.max(p[k].abs_diff(q[k])); } }
    }
    (n, m)
}

fn read_png(p: &str) -> Vec<u8> {
    let mut r = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(p).unwrap())).read_info().unwrap();
    let mut v = vec![0; r.output_buffer_size().unwrap()];
    let n = r.next_frame(&mut v).unwrap().buffer_size(); v.truncate(n); v
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.get(1).map(String::as_str) == Some("--cmp") {
        let (n, m) = diff(&read_png(&a[2]), &read_png(&a[3]));
        println!("diff_px={n} ({:.4}%) max_delta={m}", n as f64 * 100.0 / (W * H) as f64);
        return;
    }
    let font_path = a.get(1).expect("用法：vello-overlay-poc <字体> <输出.png> [帧数] [预热]");
    let out = a.get(2).expect("缺输出路径");
    let n: usize = a.get(3).map_or(30, |s| s.parse().unwrap());
    let warm: usize = a.get(4).map_or(5, |s| s.parse().unwrap());

    // 只用给定字体，不读系统字体：两台机器排版输入一致
    let mut fcx = FontContext { collection: parley::fontique::Collection::new(parley::fontique::CollectionOptions { shared: false, system_fonts: false }), source_cache: Default::default() };
    let reg = fcx.collection.register_fonts(Blob::new(std::sync::Arc::new(std::fs::read(font_path).unwrap())), None);
    let family = fcx.collection.family_name(reg[0].0).unwrap().to_string();
    let mut lcx = LayoutContext::new();

    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle());
    let adapter = pollster::block_on(instance.request_adapter(&wgpu::RequestAdapterOptions { power_preference: wgpu::PowerPreference::HighPerformance, ..Default::default() })).unwrap();
    let info = adapter.get_info();
    let (device, queue) = pollster::block_on(adapter.request_device(&wgpu::DeviceDescriptor::default())).unwrap();
    let mut renderer = Renderer::new(&device, RendererOptions { antialiasing_support: AaSupport::all(), ..Default::default() }).unwrap();

    let tex = device.create_texture(&wgpu::TextureDescriptor {
        label: None, size: wgpu::Extent3d { width: W, height: H, depth_or_array_layers: 1 }, mip_level_count: 1, sample_count: 1,
        dimension: wgpu::TextureDimension::D2, format: wgpu::TextureFormat::Rgba8Unorm,
        usage: wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::COPY_SRC, view_formats: &[],
    });
    let view = tex.create_view(&Default::default());
    let buf = device.create_buffer(&wgpu::BufferDescriptor { label: None, size: (W * H * 4) as u64, usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ, mapped_at_creation: false });
    // 抗锯齿：默认 area；环境变量 AA=msaa16 / msaa8 换成多重采样，用来看确定性是否与抗锯齿方式有关
    let aa = match std::env::var("AA").as_deref() { Ok("msaa16") => AaConfig::Msaa16, Ok("msaa8") => AaConfig::Msaa8, _ => AaConfig::Area };
    let params = RenderParams { base_color: Color::TRANSPARENT, width: W, height: H, antialiasing_method: aa };

    let mut scene = Scene::new();
    let (mut te, mut tg, mut tr) = (vec![], vec![], vec![]);
    let mut first: Option<Vec<u8>> = None;
    let mut prev_same = 0usize;
    let (mut worst_n, mut worst_m, mut same_frames) = (0usize, 0u8, 0usize);
    let mut pixels = vec![];
    let mut last: Vec<u8> = vec![];
    for i in 0..warm + n {
        let t0 = Instant::now();
        build_scene(&mut scene, &mut fcx, &mut lcx, &family);   // 每帧重新排版：字幕逐帧变时也是这样
        let t1 = Instant::now();
        renderer.render_to_texture(&device, &queue, &scene, &view, &params).unwrap();
        device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
        let t2 = Instant::now();
        let mut enc = device.create_command_encoder(&Default::default());
        enc.copy_texture_to_buffer(tex.as_image_copy(), wgpu::TexelCopyBufferInfo { buffer: &buf, layout: wgpu::TexelCopyBufferLayout { offset: 0, bytes_per_row: Some(W * 4), rows_per_image: Some(H) } }, wgpu::Extent3d { width: W, height: H, depth_or_array_layers: 1 });
        queue.submit([enc.finish()]);
        buf.slice(..).map_async(wgpu::MapMode::Read, |r| r.unwrap());
        device.poll(wgpu::PollType::wait_indefinitely()).unwrap();
        pixels = buf.slice(..).get_mapped_range().unwrap().to_vec();
        buf.unmap();
        let t3 = Instant::now();
        let pixels_prev = std::mem::take(&mut last);
        if i >= warm {
            te.push((t1 - t0).as_secs_f64() * 1e3); tg.push((t2 - t1).as_secs_f64() * 1e3); tr.push((t3 - t2).as_secs_f64() * 1e3);
        }
        match &first {
            None => first = Some(pixels.clone()),
            Some(f) => { if pixels == pixels_prev { prev_same += 1 } let (dn, dm) = diff(f, &pixels); if dn == 0 { same_frames += 1 } worst_n = worst_n.max(dn); worst_m = worst_m.max(dm); }
        }
        last = pixels.clone();
    }
    let mut enc = png::Encoder::new(std::io::BufWriter::new(std::fs::File::create(out).unwrap()), W, H);
    enc.set_color(png::ColorType::Rgba); enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(&pixels).unwrap();
    let nz = pixels.chunks(4).filter(|p| p[3] != 0).count();
    println!("adapter={} backend={:?} family={family} frames={n} warmup={warm}", info.name, info.backend);
    println!("median_ms encode={:.3} gpu={:.3} readback={:.3} total={:.3}", median(&mut te), median(&mut tg), median(&mut tr),
        median(&mut te.iter().zip(&tg).zip(&tr).map(|((a, b), c)| a + b + c).collect()));
    println!("in_process vs_first_frame: identical={same_frames}/{} same_as_prev={prev_same} aa={aa:?} worst_diff_px={worst_n} max_delta={worst_m} nonzero_alpha_px={nz}", warm + n - 1);
}
