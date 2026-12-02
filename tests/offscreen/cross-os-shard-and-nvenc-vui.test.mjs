import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encoderArgs, H264_BT709_METADATA_BSF, nvencLosslessArgs } from '../../engine/offscreen/encode.mjs';
import { concatChunks } from '../../engine/render/lib/chunks.mjs';
import { FFMPEG, FFPROBE } from '../../engine/render/lib/ffmpeg.mjs';
import { mergeAndVerify } from '../../tools/offscreen/farm.mjs';

const width = 160, height = 96, fps = 24, timescale = 12288, shardFrames = 48;
const rawOpts = { width, height, fps, pixFmt: 'yuv420p' };
const valueOf = (args, key) => {
  const i = args.indexOf(key);
  return i < 0 ? undefined : args[i + 1];
};
const ffmpegReady = [FFMPEG(), FFPROBE()].every(bin => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0);

function filmMd5(file) {
  return execFileSync(FFMPEG(), ['-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-'], { encoding: 'utf8' })
    .split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split(',').at(-1).trim());
}

test('跨系统协议两片合并保留 96 帧哈希、512 刻度步长与 BT.709', { skip: !ffmpegReady && '缺少 FFmpeg 或 ffprobe' }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'beiming-stitchable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [path.join(dir, 'shard-a.mp4'), path.join(dir, 'shard-b.mp4')];
  for (const [index, out] of files.entries()) {
    const pixels = execFileSync(FFMPEG(), ['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${width}x${height}:r=${fps}`, '-ss', String(index * 2),
      '-frames:v', String(shardFrames), '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], { maxBuffer: 4 * 1024 * 1024 });
    const args = encoderArgs({ ...rawOpts, out, crf: index ? 20 : 14, gop: shardFrames, stitchable: true });
    execFileSync(FFMPEG(), ['-v', 'error', '-xerror', ...args], { input: pixels });
  }
  const out = path.join(dir, 'joined.mp4');
  const expectFrames = shardFrames * files.length;
  const result = await concatChunks(files, out, { expectFrames, workDir: dir, normalizePts: true, timescale, fps });
  const hashes = files.flatMap(filmMd5);
  assert.equal(hashes.length, expectFrames);
  assert.deepEqual(filmMd5(out), hashes);
  assert.deepEqual(result.video.color, { range: 'tv', space: 'bt709', primaries: 'bt709', transfer: 'bt709' });
  const { packets, streams } = JSON.parse(execFileSync(FFPROBE(), ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'packet=pts,dts,duration:stream=time_base,has_b_frames', '-of', 'json', out], { encoding: 'utf8' }));
  assert.equal(streams[0].time_base, '1/12288');
  assert.ok(streams[0].has_b_frames > 0);
  assert.deepEqual(packets.map(p => p.pts).sort((a, b) => a - b), Array.from({ length: expectFrames }, (_, i) => i * 512));
  assert.ok(packets.every((packet, i) => packet.duration === 512 && (i === 0 || packet.dts - packets[i - 1].dts === 512)));

  const merged = await mergeAndVerify({ files, out: path.join(dir, 'farm.mp4'), from: 0, to: expectFrames,
    width, height, fps, stitchable: true, workDir: dir });
  assert.equal(merged.verify.step, 512);
  assert.equal(merged.verify.md5Continuous, true);
});

test('x264 锁定协议使用封闭 GOP、High profile 和明确的 level', () => {
  const opts = { ...rawOpts, out: 'shard.mp4', gop: 48, stitchable: true };
  const args = encoderArgs(opts);
  assert.deepEqual(['-profile:v', '-level:v', '-g', '-keyint_min', '-sc_threshold', '-bf', '-video_track_timescale'].map(key => valueOf(args, key)),
    ['high', '4.1', '48', '48', '0', '3', '12288']);
  assert.equal(valueOf(args, '-x264-params'), 'ref=4:bframes=3:b-pyramid=strict:open-gop=0:sps-id=0:stitchable=1:aud=1:repeat-headers=1:sar=1/1:colorprim=bt709:transfer=bt709:colormatrix=bt709:fullrange=off');
  assert.equal(valueOf(encoderArgs({ ...opts, width: 3840, height: 2160 }), '-level:v'), '5.1');
  assert.equal(valueOf(encoderArgs({ ...opts, level: '5.2' }), '-level:v'), '5.2');
});

test('NVENC 裸 YUV 输入标记与 H.264 VUI 在有损和无损档一致', () => {
  assert.deepEqual(nvencLosslessArgs(), ['-c:v', 'h264_nvenc', '-preset', 'p5', '-tune', 'lossless', '-rc', 'constqp', '-qp', '0']);
  assert.equal(valueOf(nvencLosslessArgs({ preset: 'p7' }), '-preset'), 'p7');
  assert.equal(H264_BT709_METADATA_BSF, 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0');
  for (const nvencLossless of [false, true]) {
    const args = encoderArgs({ ...rawOpts, out: 'nvenc.mp4', encoder: 'nvenc', nvencLossless });
    const inputIndex = args.indexOf('-i');
    assert.equal(args[inputIndex + 1], '-');
    const input = args.slice(0, inputIndex);
    assert.equal(valueOf(input, '-color_range'), 'tv');
    for (const flag of ['-colorspace', '-color_primaries', '-color_trc']) assert.equal(valueOf(input, flag), 'bt709');
    assert.equal(valueOf(args.slice(inputIndex + 2), '-bsf:v'), H264_BT709_METADATA_BSF);
    assert.equal(valueOf(args, '-rc'), nvencLossless ? 'constqp' : 'vbr');
  }
});
