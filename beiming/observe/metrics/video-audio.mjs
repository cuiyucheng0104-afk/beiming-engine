import { resolve } from 'node:path';
import { measureMedia, probeVideoStream, readSignalFrames, runMediaLines } from './media-io.mjs';
import { runPlaneScan } from './plane-worker.mjs';

// 视频帧号从 0 起，按解码显示次序编号，保留可变帧率素材的原帧序。
function measure(name, unit, run) {
  return measureMedia(`metric:${name}`, unit, run);
}

export function deliverSpec(filePath) {
  return measure('deliverSpec', 'spec', async () => {
    const stream = await probeVideoStream(
      filePath,
      'width,height,avg_frame_rate,nb_read_frames,color_space,color_transfer,color_primaries,color_range',
    );
    const [num, den] = stream.avg_frame_rate.split('/').map(Number);
    const tags = {};
    for (const tag of ['color_space', 'color_transfer', 'color_primaries', 'color_range']) tags[tag] = stream[tag] ?? null;
    return { value: { width: stream.width, height: stream.height, fps: den ? num / den : null,
      frames: Number(stream.nb_read_frames), ...tags }, details: { frameRate: stream.avg_frame_rate } };
  });
}

export function audioLoudness(filePath) {
  return measure('audioLoudness', 'LUFS', async () => {
    const summary = await runMediaLines('ffmpeg', ['-nostdin', '-hide_banner', '-nostats', '-i', resolve(filePath),
      '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-'], () => {});
    const final = summary.slice(summary.lastIndexOf('Summary:'));
    const integrated = /\bI:\s*(-?[\d.]+|-inf) LUFS/.exec(final);
    const peak = /\bPeak:\s*(-?[\d.]+|-inf) dBFS/.exec(final);
    if (!integrated || !peak) throw new Error('缺少 EBU R128 汇总');
    const db = match => match[1] === '-inf' ? -Infinity : Number(match[1]);
    return { value: db(integrated), details: { truePeakDbtp: db(peak) } };
  });
}

function range(value, low, high, name, integer = false) {
  if (!Number.isFinite(value) || value < low || value > high || (integer && !Number.isInteger(value))) {
    throw new RangeError(`无效参数 ${name}`);
  }
  return value;
}

export { readSignalFrames };

const frames = readSignalFrames;

function reading(tags, key) {
  const value = tags.get(key);
  if (!Number.isFinite(value)) throw new Error(`缺少帧量测 ${key}`);
  return value;
}

// frame.black-freeze-dup 三种现象的统一默认阈值表（单一来源，8 位 yuv444p 码值）：
// - black:     单帧亮度 < blackLevel 的像素占比 >= blackPercent% 即记为黑帧（按帧计）
// - freeze:    相邻帧 max(YDIF, UDIF, VDIF) <= freezeDiff（约 -64.6 dB，区分 H.264 静止底噪与暗调慢推镜）
//              且连续帧数 >= freezeFrames（起止均含端点）即记为冻结段
// - duplicate: 相邻帧 max(YDIF, UDIF, VDIF) <= duplicateDiff 即记为重复帧（报后一帧帧号）
export const BLACK_FREEZE_DUP_DEFAULTS = Object.freeze({
  blackLevel: 32,
  blackPercent: 98,
  freezeDiff: 0.15,
  freezeFrames: 3,
  duplicateDiff: 0,
});

// 指定 cutThreshold 时，复用全幅 yuv444p 的 YDIF，同时收集切点。
// 直接流式解码 format=yuv444p 平面并用 SIMD128 计算黑像素占比与相邻帧 Y/U/V 平均绝对差，
// 与 FFmpeg blackframe（严格小于 blackLevel 的像素占比整数下取整 >= blackPercent）及 signalstats（YDIF/UDIF/VDIF）同口径，
// 避开 signalstats 每像素计算色相角 atan2 / 饱和度 sqrt 与直方图的巨大开销。
export function blackFreezeDup(filePath, {
  blackLevel = BLACK_FREEZE_DUP_DEFAULTS.blackLevel,
  blackPercent = BLACK_FREEZE_DUP_DEFAULTS.blackPercent,
  freezeDiff = BLACK_FREEZE_DUP_DEFAULTS.freezeDiff,
  freezeFrames = BLACK_FREEZE_DUP_DEFAULTS.freezeFrames,
  duplicateDiff = BLACK_FREEZE_DUP_DEFAULTS.duplicateDiff,
  cutThreshold,
} = {}) {
  range(blackLevel, 0, 255, 'blackLevel', true);
  range(blackPercent, 0, 100, 'blackPercent', true);
  range(freezeDiff, 0, 255, 'freezeDiff');
  range(freezeFrames, 2, Infinity, 'freezeFrames', true);
  range(duplicateDiff, 0, 255, 'duplicateDiff');
  if (cutThreshold !== undefined) range(cutThreshold, 0, 255, 'threshold');
  return measure('blackFreezeDup', 'frames', () => runPlaneScan('blackFreezeDup', filePath, {
    blackLevel,
    blackPercent,
    freezeDiff,
    freezeFrames,
    duplicateDiff,
    cutThreshold,
  }));
}

// 逐帧读取 8 位 yuv444p（可选裁剪）亮度平面的相邻帧平均绝对差（与 FFmpeg signalstats.YDIF 同口径，第 0 帧为 0）。
export async function readYdifSeries(filePath, crop) {
  let filter = 'format=yuv444p';
  if (crop) {
    for (const key of ['x', 'y', 'width', 'height']) range(crop[key], ['x', 'y'].includes(key) ? 0 : 1, Infinity, key, true);
    filter += `,crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}`;
  }
  return runPlaneScan('ydifSeries', filePath, { filter });
}

// YDIF 为相邻帧的亮度码值平均绝对差。裁剪窗口单位为像素。
export function cutYdif(filePath, threshold = 24, crop) {
  range(threshold, 0, 255, 'threshold');
  if (crop) {
    for (const key of ['x', 'y', 'width', 'height']) range(crop[key], ['x', 'y'].includes(key) ? 0 : 1, Infinity, key, true);
  }
  return measure('cutYdif', 'frames', async () => {
    const series = await readYdifSeries(filePath, crop);
    const value = [];
    for (let n = 1; n < series.length; n++) {
      if (series[n] > threshold) value.push(n);
    }
    return { value, details: { threshold, crop: crop ?? null } };
  });
}

// 采用 FFmpeg select 滤镜的 scene 分数口径（lavfi.scene_score，范围 0 至 1），与历史量测 select='gt(scene,0.30)' 一致。
// select 将 8 位等效平均绝对帧差（MAFD）与相邻 MAFD 变化量取小值后除以 100 并截断至 [0, 1]；
// 而 scdet 按位深满幅（8 位为 256）归一为百分数，同一硬切在 8 位视频下 select 分数约为 scdet/100 的 2.56 倍。
export function cutScene(filePath, threshold = 0.3) {
  range(threshold, 0, 1, 'threshold');
  return measure('cutScene', 'frames', async () => {
    const value = [];
    await frames(filePath, "select='gte(scene,0)'", (n, tags) => {
      if (n > 0 && reading(tags, 'lavfi.scene_score') > threshold) value.push(n);
    });
    return { value, details: { threshold } };
  });
}
