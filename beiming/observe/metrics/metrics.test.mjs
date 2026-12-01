import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { layoutEdges, pixelBbox, colorPalette, motionZoomPan, loopClosurePsnr,
  deliverSpec, audioLoudness, BLACK_FREEZE_DUP_DEFAULTS, blackFreezeDup, cutYdif, cutScene } from './index.mjs';
import { EventEmitter } from 'node:events';
import { createPlaneWorkspace, createStreamingPlaneProcessor, roundSignalStats6 } from './plane-ops.mjs';
import { createPlaneWorkerPool, filterWorkerExecArgv } from './plane-worker.mjs';
import { readSignalFrames, readYdifSeries } from './video-audio.mjs';
import { evaluateAssertion } from '../../verify/predicates.mjs';

function frame(width, height, pixel) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set([...pixel(x, y), 255], (y * width + x) * 4);
  return { width, height, rgba };
}
const red = [255, 0, 0], white = [255, 255, 255], black = [0, 0, 0];

test('矩形与分隔线按像素报色差和偏移', () => {
  const sample = frame(8, 4, x => x === 3 ? white : x < 3 ? red : black);
  const region = { x: 0, y: 0, width: 3, height: 4, color: red };
  const line = { axis: 'x', position: 3, color: white };
  const exact = layoutEdges(sample, { regions: [region], lines: [line] });
  assert.equal(exact.value, 0);
  assert.equal(exact.details.lines[0].offset, 0);
  assert.equal(exact.details.regions[0].maxError, 0);
  const wrong = layoutEdges(sample, { regions: [{ ...region, width: 4 }], lines: [{ ...line, position: 2 }] });
  assert.equal(wrong.value, 8);
  assert.equal(wrong.details.lines[0].offset, 1);
  assert.equal(wrong.details.regions[0].maxError, 255);
});

test('包围盒、占比与色板取显示空间合成图的已知值', () => {
  const sample = frame(8, 4, (x, y) => x >= 1 && x < 5 && y >= 2 ? red : black);
  const box = pixelBbox(sample, black, 2);
  assert.deepEqual(box.value, [1, 2, 4, 2]);
  assert.deepEqual(box.details.normalized, [1 / 8, 1 / 2, 1 / 2, 1 / 2]);
  assert.equal(box.details.areaFraction, 0.25);
  assert.equal(box.details.pixelFraction, 0.25);
  assert.deepEqual(pixelBbox(sample, black, 255).value, [0, 0, 0, 0]);
  const palette = colorPalette(sample, 2);
  assert.equal(palette.value, 0);
  assert.deepEqual(palette.details.palette, [{ rgb: black, share: 0.75 }, { rgb: red, share: 0.25 }]);
  assert.ok(Math.abs(colorPalette(sample, 1).value - 50.4114 / 4) < 0.001);
});

test('联合估计居中缩放、整像素平移及静止漂移', () => {
  const w = 32, h = 28, cx = (w - 1) / 2, cy = (h - 1) / 2;
  const a = Uint8Array.from({ length: w * h }, (_, i) => (i * 137 + (i % w) ** 2 * 13) % 251);
  const b = Uint8Array.from(a, (_, i) => {
    const x = Math.round((i % w - cx - 2) / 1.1 + cx);
    const y = Math.round((Math.floor(i / w) - cy + 1) / 1.1 + cy);
    return x < 0 || x >= w || y < 0 || y >= h ? 0 : a[y * w + x];
  });
  assert.deepEqual(motionZoomPan(a, b, w, h).value, { scale: 1.1, dx: 2, dy: -1 });
  const still = motionZoomPan(a, a, w, h);
  assert.deepEqual(still.value, { scale: 1, dx: 0, dy: 0 });
  assert.equal(still.details.driftPx, 0);
});

test('闭合与相邻帧 PSNR 以 RGB 三个显示分量计算', () => {
  const first = frame(4, 2, () => black), second = frame(4, 2, () => white);
  const result = loopClosurePsnr(first, first, second);
  assert.equal(result.value, Infinity);
  assert.equal(result.details.adjacentPsnr, 0);
  assert.ok(Math.abs(loopClosurePsnr(first, frame(4, 2, () => [1, 1, 1]), second).value - 48.1308) < 0.0001);
});

test('两秒合成 MP4 的规格、响度、冻结和切点', async t => {
  if (['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).error?.code === 'ENOENT')) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-'));
  try {
    const file = join(dir, 'sample.mp4');
    const build = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=64x48:r=10:d=2',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=2', '-vf',
      "drawbox=y=24:w=iw:h=24:color=white:t=fill:enable='between(n,5,14)',drawbox=y=24:w=iw:h=24:color=gray:t=fill:enable='gte(n,15)',setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
      '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_trc', 'bt709',
      '-color_primaries', 'bt709', '-color_range', 'tv', '-c:a', 'alac', file]);
    assert.equal(build.status, 0, build.stderr.toString());
    const spec = await deliverSpec(file);
    assert.deepEqual(spec.value, { width: 64, height: 48, fps: 10, frames: 20, color_space: 'bt709',
      color_transfer: 'bt709', color_primaries: 'bt709', color_range: 'tv' });
    const audio = await audioLoudness(file);
    assert.ok(Math.abs(audio.value - (-21.1)) <= 0.2, `${audio.value} LUFS`);
    assert.ok(Math.abs(audio.details.truePeakDbtp - (-18.1)) <= 0.1, `${audio.details.truePeakDbtp} dBTP`);
    const stats = await blackFreezeDup(file, { blackLevel: 32, blackPercent: 98, freezeFrames: 5, duplicateDiff: 0, cutThreshold: 40 });
    assert.deepEqual(stats.value, { blackFrames: 5, freezeSegments: 3, duplicateFrames: 17 });
    assert.deepEqual(stats.details.black, [0, 1, 2, 3, 4]);
    assert.deepEqual(stats.details.freezes, [[0, 4], [5, 14], [15, 19]]);
    assert.deepEqual(stats.details.duplicates, Array.from({ length: 20 }, (_, i) => i).filter(n => ![0, 5, 15].includes(n)));
    const ydif = await cutYdif(file, 40), scene = await cutScene(file, 0.15);
    assert.deepEqual(stats.details.cuts, ydif.value);
    assert.deepEqual(ydif.value, [5, 15]); assert.deepEqual(scene.value, [5, 15]);
    const combined = await blackFreezeDup(file, { blackLevel: 32, blackPercent: 98, freezeFrames: 5, duplicateDiff: 0, cutThreshold: 40 });
    assert.deepEqual(combined, { ...stats, details: { ...stats.details, cuts: ydif.value } });
    assert.deepEqual((await cutYdif(file, 40, { x: 0, y: 0, width: 64, height: 24 })).value, []);
    const slowFile = join(dir, 'slow-push.mp4');
    const w = 160, h = 100, raw = Buffer.alloc(20 * w * h * 3);
    for (let f = 0; f < 20; f++) {
      const bx = 20 + Math.min(f, 10) * 2;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const hit = x >= bx && x < bx + 40 && y >= 25 && y < 75;
        const i = (f * w * h + y * w + x) * 3;
        raw[i] = hit ? 44 : 20; raw[i + 1] = hit ? 48 : 22; raw[i + 2] = hit ? 54 : 24;
      }
    }
    const slowBuild = spawnSync('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error',
      '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', '10', '-i', 'pipe:0',
      '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', slowFile], { input: raw });
    assert.equal(slowBuild.status, 0, slowBuild.stderr.toString());
    const slowStats = await blackFreezeDup(slowFile);
    assert.deepEqual(slowStats.details.freezes, [[10, 19]]);
    t.diagnostic(JSON.stringify({ spec: spec.value, lufs: audio.value, dbtp: audio.details.truePeakDbtp,
      ...stats.value, freezes: stats.details.freezes, ydif: ydif.value, scene: scene.value }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('工具缺失返回统一量测结构', async () => {
  const original = process.env.PATH;
  try {
    process.env.PATH = '';
    for (const [fn, tool] of [[deliverSpec, 'ffprobe'], [audioLoudness, 'ffmpeg'], [cutScene, 'ffmpeg']]) {
      const result = await fn('missing.mp4');
      assert.equal(result.metric, `metric:${fn.name}`);
      assert.deepEqual(result.details, { code: 'tool-missing', tool });
      assert.equal(result.value, null);
    }
  } finally { process.env.PATH = original; }
});

function buildLosslessMp4(file, inputs, filterComplex) {
  const args = ['-nostdin', '-hide_banner', '-v', 'error'];
  for (const input of inputs) args.push('-f', 'lavfi', '-i', input);
  args.push('-filter_complex', `${filterComplex},setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709`,
    '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', '-color_range', 'tv', file);
  const res = spawnSync('ffmpeg', args);
  assert.equal(res.status, 0, res.stderr.toString());
}

function hasFfmpeg() {
  return !['ffmpeg', 'ffprobe'].some(tool => spawnSync(tool, ['-version']).error?.code === 'ENOENT');
}

test('cut.scene：lavfi 三处硬切在阈值 0.30 下精确命中且不多报不漏报', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-scene-'));
  try {
    const file = join(dir, 'three-cuts.mp4');
    // 24 fps 共 48 帧：0..11 灰、12..23 红、24..35 绿、36..47 连续运动 testsrc2，硬切位于第 12、24、36 帧。
    buildLosslessMp4(file, [
      'color=c=0x808080:s=128x96:r=24:d=0.5',
      'color=c=0xFF0000:s=128x96:r=24:d=0.5',
      'color=c=0x00FF00:s=128x96:r=24:d=0.5',
      'testsrc2=s=128x96:r=24:d=0.5',
    ], '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0');
    const byDefault = await cutScene(file);
    const at030 = await cutScene(file, 0.3);
    assert.deepEqual(byDefault.value, [12, 24, 36]);
    assert.deepEqual(at030.value, [12, 24, 36]);
    assert.deepEqual(at030.details, { threshold: 0.3 });
    // 第 12 帧 select 约 0.45，第 24、36 帧均高于 0.50，验证 0-1 阈值按 select 口径过滤。
    assert.deepEqual((await cutScene(file, 0.5)).value, [24, 36]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('frame.black-freeze-dup：统一默认阈值表与 lavfi 已知黑帧段精确命中', async t => {
  assert.ok(Object.isFrozen(BLACK_FREEZE_DUP_DEFAULTS));
  assert.deepEqual(BLACK_FREEZE_DUP_DEFAULTS, {
    blackLevel: 32,
    blackPercent: 98,
    freezeDiff: 0.15,
    freezeFrames: 3,
    duplicateDiff: 0,
  });
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-black-'));
  try {
    const file = join(dir, 'black-seg.mp4');
    // 24 fps 共 48 帧：0..11 运动、12..17 纯黑（6 帧）、18..47 运动。
    buildLosslessMp4(file, [
      'testsrc2=s=128x96:r=24:d=0.5',
      'color=black:s=128x96:r=24:d=0.25',
      'testsrc2=s=128x96:r=24:d=1.25',
    ], '[0:v][1:v][2:v]concat=n=3:v=1:a=0');
    const res = await blackFreezeDup(file);
    assert.deepEqual(res.value, { blackFrames: 6, freezeSegments: 1, duplicateFrames: 5 });
    assert.deepEqual(res.details.black, [12, 13, 14, 15, 16, 17]);
    assert.deepEqual(res.details.freezes, [[12, 17]]);
    assert.deepEqual(res.details.duplicates, [13, 14, 15, 16, 17]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('frame.black-freeze-dup：lavfi 已知起止冻结段精确命中', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-freeze-'));
  try {
    const file = join(dir, 'freeze-seg.mp4');
    // 24 fps 共 48 帧：0..11 运动、12..23 静止同一帧（12 帧，含两端）、24..47 继续运动。
    buildLosslessMp4(file, ['testsrc2=s=128x96:r=24:d=2.0'],
      '[0:v]split=3[s0][s1][s2];'
      + '[s0]trim=start_frame=0:end_frame=12,setpts=PTS-STARTPTS[p0];'
      + '[s1]trim=start_frame=12:end_frame=13,setpts=PTS-STARTPTS,loop=loop=11:size=1:start=0,setpts=N/24/TB[p1];'
      + '[s2]trim=start_frame=24:end_frame=48,setpts=PTS-STARTPTS[p2];'
      + '[p0][p1][p2]concat=n=3:v=1:a=0');
    const res = await blackFreezeDup(file);
    assert.deepEqual(res.value, { blackFrames: 0, freezeSegments: 1, duplicateFrames: 11 });
    assert.deepEqual(res.details.black, []);
    assert.deepEqual(res.details.freezes, [[12, 23]]);
    assert.deepEqual(res.details.duplicates, [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('frame.black-freeze-dup：lavfi 单帧原样重复一次仅报重复帧不误报冻结', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-dup-'));
  try {
    const file = join(dir, 'dup-frame.mp4');
    // 24 fps 共 48 帧：第 15 帧原样重复第 14 帧一次，其余相邻帧持续变化。
    buildLosslessMp4(file, ['testsrc2=s=128x96:r=24:d=2.0'],
      '[0:v]split=3[s0][s1][s2];'
      + '[s0]trim=start_frame=0:end_frame=15,setpts=PTS-STARTPTS[p0];'
      + '[s1]trim=start_frame=14:end_frame=15,setpts=PTS-STARTPTS[p1];'
      + '[s2]trim=start_frame=15:end_frame=47,setpts=PTS-STARTPTS[p2];'
      + '[p0][p1][p2]concat=n=3:v=1:a=0');
    const res = await blackFreezeDup(file);
    assert.deepEqual(res.value, { blackFrames: 0, freezeSegments: 0, duplicateFrames: 1 });
    assert.deepEqual(res.details.black, []);
    assert.deepEqual(res.details.freezes, []);
    assert.deepEqual(res.details.duplicates, [15]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('plane-ops SIMD128 算子：任意长度/非对齐偏移/极端阈值与超 32 位累加结果与标量逐位一致', () => {
  const ws = createPlaneWorkspace(70_000);
  const [a, b] = ws.slots;
  for (let i = 0; i < 70_000; i++) {
    a[i] = (i * 131 + 17) & 255;
    b[i] = (i * 73 + 211) & 255;
  }
  for (const len of [0, 1, 7, 15, 16, 17, 31, 65535, 65536, 65537]) {
    for (const offset of [0, 3]) {
      let refSad = 0;
      for (let i = 0; i < len; i++) refSad += Math.abs(a[offset + i] - b[offset + i]);
      assert.equal(ws.sad(0, 1, offset, len), refSad, `sad len=${len} offset=${offset}`);
      for (const thresh of [0, 1, 32, 254, 255]) {
        let refCnt = 0;
        for (let i = 0; i < len; i++) if (a[offset + i] < thresh) refCnt++;
        assert.equal(ws.countLt(0, offset, len, thresh), refCnt, `countLt len=${len} offset=${offset} thresh=${thresh}`);
      }
    }
  }
  // 验证单遍流式融合算子在任意分片大小跨 16 字节与 4 KiB/64 KiB 边界时与整帧算子逐位一致
  const proc = createStreamingPlaneProcessor(70_000, 4096);
  const splits = [1, 3, 7, 15, 16, 17, 31, 63, 4095, 4096, 4097, 9973];
  let off = 0, si = 0, cntA = 0;
  while (off < 70_000) {
    const n = Math.min(70_000 - off, splits[si++ % splits.length]);
    cntA += proc.countLtAndCopy(a, off, off, n, 32);
    off += n;
  }
  assert.equal(cntA, ws.countLt(0, 0, 70_000, 32));
  off = 0;
  let cntB = 0, sadAB = 0;
  while (off < 70_000) {
    const n = Math.min(70_000 - off, splits[si++ % splits.length]);
    const pair = proc.countLtSadAndCopy(b, off, off, n, 32);
    cntB += pair.count;
    sadAB += pair.sad;
    off += n;
  }
  assert.equal(cntB, ws.countLt(1, 0, 70_000, 32));
  assert.equal(sadAB, ws.sad(1, 0, 0, 70_000));
  off = 0;
  let sadBA = 0;
  while (off < 70_000) {
    const n = Math.min(70_000 - off, splits[si++ % splits.length]);
    sadBA += proc.sadAndCopy(a, off, off, n);
    off += n;
  }
  assert.equal(sadBA, ws.sad(0, 1, 0, 70_000));
});

test('blackFreezeDup 与 cutYdif 的流式 Y4M/SIMD 实现与 FFmpeg signalstats 逐项一致', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-parity-'));
  try {
    const file = join(dir, 'parity.mp4');
    buildLosslessMp4(file, [
      'color=black:s=96x64:r=24:d=0.25',
      'testsrc2=s=96x64:r=24:d=0.5',
      'color=c=0x208040:s=96x64:r=24:d=0.25',
    ], '[0:v][1:v][2:v]concat=n=3:v=1:a=0');
    const fast = await blackFreezeDup(file, { cutThreshold: 20 });
    const fastCuts = await cutYdif(file, 20, { x: 8, y: 8, width: 48, height: 32 });
    const refBlack = [], refDup = [], refFreezes = [], refCuts = [];
    let start = 0, last = -1;
    const close = (end) => { if (end - start + 1 >= BLACK_FREEZE_DUP_DEFAULTS.freezeFrames) refFreezes.push([start, end]); };
    await readSignalFrames(file, `format=yuv444p,blackframe=amount=0:threshold=${BLACK_FREEZE_DUP_DEFAULTS.blackLevel},signalstats`, (n, tags) => {
      if (tags.get('lavfi.blackframe.pblack') >= BLACK_FREEZE_DUP_DEFAULTS.blackPercent) refBlack.push(n);
      const ydif = tags.get('lavfi.signalstats.YDIF');
      const diff = Math.max(ydif, tags.get('lavfi.signalstats.UDIF'), tags.get('lavfi.signalstats.VDIF'));
      if (n > 0 && diff <= BLACK_FREEZE_DUP_DEFAULTS.duplicateDiff) refDup.push(n);
      if (n > 0 && diff > BLACK_FREEZE_DUP_DEFAULTS.freezeDiff) { close(n - 1); start = n; }
      if (n > 0 && ydif > 20) refCuts.push(n);
      last = n;
    });
    close(last);
    const refCropCuts = [];
    await readSignalFrames(file, 'format=yuv444p,crop=48:32:8:8,signalstats', (n, tags) => {
      if (n > 0 && tags.get('lavfi.signalstats.YDIF') > 20) refCropCuts.push(n);
    });
    assert.deepEqual(fast.details, { black: refBlack, freezes: refFreezes, duplicates: refDup, cuts: refCuts });
    assert.deepEqual(fastCuts.value, refCropCuts);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

async function buildLosslessYuv444Mp4(file, width, height, fps, writeFrames) {
  const args = [
    '-nostdin', '-hide_banner', '-v', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'yuv444p', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0',
    '-c:v', 'libx264', '-qp', '0', '-preset', 'ultrafast', '-pix_fmt', 'yuv444p',
    '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', '-color_range', 'tv',
    file,
  ];
  const child = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (c) => { stderr += c; });
  const closed = new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('close', (code) => {
      if (code === 0) accept();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr}`));
    });
  });
  const push = (buf) => (child.stdin.write(buf)
    ? null
    : new Promise((accept, reject) => {
      const cleanup = () => { child.stdin.off('drain', onDrain); child.stdin.off('error', onErr); };
      const onDrain = () => { cleanup(); accept(); };
      const onErr = (err) => { cleanup(); reject(err); };
      child.stdin.once('drain', onDrain);
      child.stdin.once('error', onErr);
    }));
  try {
    await writeFrames(push);
    child.stdin.end();
    await closed;
  } catch (err) {
    if (child.exitCode === null) child.kill();
    throw err;
  }
}

function makeYuv444Frame(width, height, yBase, deltaPixels = 0, deltaStep = 1) {
  const plane = width * height;
  const buf = Buffer.allocUnsafe(plane * 3);
  buf.fill(yBase, 0, plane);
  buf.fill(128, plane, plane * 3);
  for (let i = 0; i < deltaPixels; i++) buf[i] = yBase + deltaStep;
  return buf;
}

test('帧差复现 signalstats 六位有效数字 %g（含偶数舍入中点）且 1080p 交付硬门不翻转', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-g6-gate-'));
  try {
    // 1) 精确舍入中点：32x16（512 像素）下 SAD=1/3/5 对应 1/512=0.001953125、3/512=0.005859375、5/512=0.009765625
    const midFile = join(dir, 'midpoints.mp4');
    await buildLosslessYuv444Mp4(midFile, 32, 16, 24, async (push) => {
      const seq = [
        makeYuv444Frame(32, 16, 128, 0),
        makeYuv444Frame(32, 16, 128, 1, 1),   // |1 - 0| = 1 -> 0.00195312
        makeYuv444Frame(32, 16, 128, 4, 1),   // |4 - 1| = 3 -> 0.00585938
        makeYuv444Frame(32, 16, 128, 9, 1),   // |9 - 4| = 5 -> 0.00976562
      ];
      for (const f of seq) { const w = push(f); if (w) await w; }
    });
    const refMid = [];
    await readSignalFrames(midFile, 'format=yuv444p,signalstats', (_n, tags) => {
      refMid.push(tags.get('lavfi.signalstats.YDIF'));
    });
    const gotMid = await readYdifSeries(midFile);
    assert.deepEqual(refMid, [0, 0.00195312, 0.00585938, 0.00976562]);
    assert.deepEqual(gotMid, refMid);

    // 2) 1080p 24fps 12 帧冻结边界：SAD = 311041 -> 0.150000482...，旧版 %g 读作 0.15，触发未声明半秒冻结（delivery fail）
    const freezeFile = join(dir, 'freeze-1080p-boundary.mp4');
    const base1080 = makeYuv444Frame(1920, 1080, 128, 0);
    const nudged1080 = makeYuv444Frame(1920, 1080, 128, 311041, 1);
    await buildLosslessYuv444Mp4(freezeFile, 1920, 1080, 24, async (push) => {
      for (let i = 0; i < 12; i++) {
        const w = push(i % 2 === 0 ? base1080 : nudged1080);
        if (w) await w;
      }
    });
    const freezeStats = await blackFreezeDup(freezeFile);
    assert.deepEqual(freezeStats.details.freezes, [[0, 11]]);
    const freezeFilm = { output: { size: [1920, 1080], fps: '24/1', frames: 12 }, shots: [{ id: 's01', in: 0, out: 12 }] };
    const deliveryVerdict = evaluateAssertion('delivery(output)', freezeFilm, {
      output: { size: [1920, 1080], fps: '24/1', frames: 12, colorTag: 'bt709' },
      blackFrames: freezeStats.details.black,
      freezes: freezeStats.details.freezes.map(([a, b]) => ({ in: a, out: b + 1 })),
    });
    assert.equal(deliveryVerdict.status, 'fail');
    assert.equal(deliveryVerdict.counterexampleFrame, 0);

    // 3) 1080p 24fps 切点边界：SAD = 49766401 -> 24.000000482...，旧版 %g 读作 24，不误报切点（no_cut @ all pass）
    const cutFile = join(dir, 'cut-1080p-boundary.mp4');
    const step24Plus1 = makeYuv444Frame(1920, 1080, 152, 1, 1); // 2073599 * 24 + 1 * 25 = 49766401
    await buildLosslessYuv444Mp4(cutFile, 1920, 1080, 24, async (push) => {
      const seq = [base1080, step24Plus1, base1080, base1080];
      for (const f of seq) { const w = push(f); if (w) await w; }
    });
    const cutBfd = await blackFreezeDup(cutFile, { cutThreshold: 24 });
    const cutOnly = await cutYdif(cutFile, 24);
    assert.deepEqual(cutBfd.details.cuts, []);
    assert.deepEqual(cutOnly.value, []);
    const cutFilm = { output: { size: [1920, 1080], fps: '24/1', frames: 4 }, shots: [{ id: 's01', in: 0, out: 4 }] };
    const noCutFromBfd = evaluateAssertion('no_cut @ all', cutFilm, { cuts: cutBfd.details.cuts });
    const noCutFromYdif = evaluateAssertion('no_cut @ all', cutFilm, { cuts: cutOnly.value });
    assert.equal(noCutFromBfd.status, 'pass');
    assert.equal(noCutFromYdif.status, 'pass');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('plane-worker 入口：非法路径类型在入队前拒绝且不阻塞 Node 自然退出', () => {
  const indexUrl = pathToFileURL(join(import.meta.dirname, 'index.mjs')).href;
  const script = `
    import(${JSON.stringify(indexUrl)}).then(async ({ blackFreezeDup }) => {
      let caught = null;
      try { await blackFreezeDup(() => {}); } catch (err) { caught = err; }
      if (!caught || caught.name !== 'TypeError') {
        console.error('unexpected:', caught);
        process.exit(2);
      }
    });
  `;
  const res = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.equal(res.error, undefined, `子进程不应超时卡死: ${res.error?.message}`);
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test('plane-worker 入口：node --input-type=module -e 调用量测正常执行不报 ERR_INPUT_TYPE_NOT_ALLOWED', async t => {
  if (!hasFfmpeg()) return t.skip('环境缺少音视频工具');
  const dir = mkdtempSync(join(tmpdir(), 'observe-input-type-'));
  try {
    const file = join(dir, 'sample.mp4');
    buildLosslessMp4(file, ['color=black:s=64x48:r=24:d=0.25'], '[0:v]null');
    const indexUrl = pathToFileURL(join(import.meta.dirname, 'index.mjs')).href;
    const script = `
      import { blackFreezeDup, cutYdif } from ${JSON.stringify(indexUrl)};
      const bfd = await blackFreezeDup(${JSON.stringify(file)}, { cutThreshold: 24 });
      const cut = await cutYdif(${JSON.stringify(file)}, 24);
      console.log(JSON.stringify({ black: bfd.value.blackFrames, freezes: bfd.details.freezes, cuts: cut.value }));
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    });
    assert.equal(res.error, undefined, res.error?.message);
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const out = JSON.parse(res.stdout.trim());
    assert.deepEqual(out, { black: 6, freezes: [[0, 5]], cuts: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(existsSync(dir), false);
});

test('roundSignalStats6 与 filterWorkerExecArgv 精确处理舍入中点与启动参数过滤', () => {
  assert.ok(Object.is(roundSignalStats6(0), 0));
  assert.ok(Object.is(roundSignalStats6(-0), 0));
  assert.equal(roundSignalStats6(1 / 512), 0.00195312);
  assert.equal(roundSignalStats6(3 / 512), 0.00585938);
  assert.equal(roundSignalStats6(5 / 512), 0.00976562);
  assert.equal(roundSignalStats6(311041 / 2073600), 0.15);
  assert.equal(roundSignalStats6(311042 / 2073600), 0.150001);
  assert.equal(roundSignalStats6(49766401 / 2073600), 24);
  assert.equal(roundSignalStats6(49766503 / 2073600), 24);
  assert.equal(roundSignalStats6(49766504 / 2073600), 24.0001);
  assert.equal(roundSignalStats6(9999995 / 1000000), 10);
  assert.equal(roundSignalStats6(1 / 2073600), 4.82253e-7);

  assert.deepEqual(
    filterWorkerExecArgv(['--max-old-space-size=4096', '--input-type=module', '-e', 'console.log(1)', '--conditions=development']),
    ['--max-old-space-size=4096', '--conditions=development'],
  );
  assert.deepEqual(
    filterWorkerExecArgv(['--input-type', 'commonjs', '--eval=1+1', '-p', '2', '--print=3', '--trace-warnings']),
    ['--trace-warnings'],
  );
});

test('plane-worker 线程池：postMessage 抛错立即回收忙槽位并 unref，后续任务正常复用', async () => {
  class MockWorker extends EventEmitter {
    constructor() {
      super();
      this.refCount = 0;
      this.unrefCount = 0;
      this.terminated = false;
      queueMicrotask(() => this.emit('message', { type: 'ready' }));
    }
    ref() { this.refCount += 1; }
    unref() { this.unrefCount += 1; }
    terminate() { this.terminated = true; return Promise.resolve(0); }
    postMessage(msg) {
      if (msg.opts?.bad) throw new DOMException('cannot clone', 'DataCloneError');
      queueMicrotask(() => this.emit('message', { id: msg.id, ok: true, result: { echoed: msg.filePath } }));
    }
  }
  const created = [];
  const pool = createPlaneWorkerPool({
    createWorker: () => {
      const w = new MockWorker();
      created.push(w);
      return w;
    },
    runInProcess: async () => { throw new Error('should not fallback'); },
    maxWorkers: 1,
    idleReapMs: 5000,
  });
  try {
    // 非字符串路径在入队前即报 TypeError，不创建任何 worker
    await assert.rejects(() => pool.run('blackFreezeDup', () => {}, {}), { name: 'TypeError' });
    assert.equal(created.length, 0);

    // 不可克隆的 opts 在 postMessage 抛 DataCloneError，槽位立即释放且调用 unref()
    await assert.rejects(() => pool.run('blackFreezeDup', 'demo.mp4', { bad: true }), { name: 'DataCloneError' });
    assert.equal(created.length, 1);
    assert.deepEqual(pool.stats(), { active: 1, busy: 0, queued: 0, disabled: false });
    assert.equal(created[0].unrefCount, 1);

    // 后续合法任务直接复用已回收的同一槽位
    const ok = await pool.run('blackFreezeDup', 'good.mp4', {});
    assert.ok(ok.echoed.endsWith('good.mp4'));
    assert.equal(created.length, 1);
    assert.deepEqual(pool.stats(), { active: 1, busy: 0, queued: 0, disabled: false });
  } finally {
    await pool.terminateAll();
  }
});

test('plane-worker 线程池：Worker 异步启动失败（error 或 exit）无感回退进程内执行', async () => {
  for (const mode of ['error', 'exit']) {
    const inProcCalls = [];
    class FailingStartWorker extends EventEmitter {
      ref() {}
      unref() {}
      terminate() { return Promise.resolve(0); }
      postMessage() {
        queueMicrotask(() => {
          this.emit('online');
          if (mode === 'error') {
            this.emit('error', Object.assign(new Error('boot boom'), { code: 'ERR_INPUT_TYPE_NOT_ALLOWED' }));
            this.emit('exit', 1);
          } else {
            this.emit('exit', 1);
          }
        });
      }
    }
    const pool = createPlaneWorkerPool({
      createWorker: () => new FailingStartWorker(),
      runInProcess: async (kind, filePath) => {
        inProcCalls.push({ kind, filePath });
        return { fallback: true, kind, filePath };
      },
      maxWorkers: 1,
      idleReapMs: 5000,
    });
    const [r1, r2] = await Promise.all([
      pool.run('blackFreezeDup', 'a.mp4', {}),
      pool.run('ydifSeries', 'b.mp4', {}),
    ]);
    assert.equal(r1.fallback, true);
    assert.equal(r2.fallback, true);
    assert.equal(inProcCalls.length, 2);
    assert.equal(pool.stats().disabled, true);
    // 后续调用直接走进程内回退，不再创建 Worker
    const r3 = await pool.run('blackFreezeDup', 'c.mp4', {});
    assert.equal(r3.fallback, true);
    assert.equal(inProcCalls.length, 3);
  }
});
