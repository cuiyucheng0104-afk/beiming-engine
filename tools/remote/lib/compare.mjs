import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { CliError, EXIT, usageError } from '../../env/lib/cli.mjs';

const DIGEST = /^[a-f0-9]{64}$/;
const COMMIT = /^[a-f0-9]{40}$/;
const RUN_ID = /^\d{8}-\d{6}-[a-f0-9]{7}-[a-f0-9]{4}$/;
const LABEL = /^[a-zA-Z0-9_.-]{1,64}$/;
const RESERVED = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const CONTROL = /\p{Cc}/u;

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.mkv', '.webm']);
const AUDIO_EXTS = new Set(['.wav', '.flac', '.aac', '.m4a']);
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MEDIA_TIMEOUT_MS = 120_000;

const DEFAULT_THRESHOLDS = Object.freeze({
  minPsnrDb: 40,
  maxLoudnessDiffLufs: 0.5,
  maxTruePeakDiffDb: 0.5,
  maxDurationDiffSec: 0.05,
});

function safeRelative(value) {
  return typeof value === 'string' && value.split('/').every(segment =>
    segment && segment !== '.' && segment !== '..' && !/[<>:"\\|?*]/.test(segment) && !CONTROL.test(segment) &&
    segment === segment.trim() && !segment.endsWith('.') && !RESERVED.test(segment));
}

function checkAllowDiffPaths(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw usageError('allowDiffPaths 必须是安全相对路径数组');
  }
  const set = new Set();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i) || !safeRelative(value[i])) {
      throw usageError('allowDiffPaths 必须是无空洞的安全相对路径数组');
    }
    set.add(value[i]);
  }
  return set;
}

function validFacts(file) {
  return file && typeof file.sha256 === 'string' && DIGEST.test(file.sha256) && Number.isSafeInteger(file.size) && file.size >= 0;
}

function equalFacts(a, b) {
  return a.sha256 === b.sha256 && a.size === b.size;
}

function mediaTypeFor(relativePath) {
  const ext = path.posix.extname(relativePath).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return 'video';
  if (AUDIO_EXTS.has(ext)) return 'audio';
  if (IMAGE_EXTS.has(ext)) return 'image';
  return 'non-media';
}

function readArtifact(root, relative) {
  const target = path.join(root, ...relative.split('/'));
  if (fs.realpathSync(target) !== target || !fs.statSync(target).isFile()) throw new Error('bad artifact path');
  const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
  const fd = fs.openSync(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('not a regular file');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let size = 0;
    let read;
    while ((read = fs.readSync(fd, buffer)) !== 0) {
      hash.update(buffer.subarray(0, read));
      size += read;
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    fs.closeSync(fd);
  }
}

function runError(code, message) {
  return new CliError(EXIT.CONTRACT, `remote.${code}`, message);
}

function checkNonNegativeNumber(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw usageError(`${name} 必须是不小于 0 的有限数值`);
  }
  return value;
}

function runMediaTool(bin, args, toolLabel) {
  const r = spawnSync(bin, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 << 20, timeout: MEDIA_TIMEOUT_MS });
  if (r.error) {
    if (r.error.code === 'ENOENT') {
      throw new CliError(
        EXIT.ENV,
        'remote.ffmpeg-missing',
        `容差模式需要可用的 ${toolLabel}`,
        '安装 FFmpeg（含 ffprobe），或用环境变量 FFMPEG / FFPROBE 指定可执行文件',
      );
    }
    throw new CliError(EXIT.FAIL, 'remote.media-tool-error', `调用 ${toolLabel} 失败（${r.error.code || r.error.name}）`);
  }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

function normalizeRational(raw) {
  if (typeof raw !== 'string') return null;
  const m = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) return null;
  const g = gcd(num, den);
  return `${num / g}/${den / g}`;
}

function finiteNumberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeColorTag(value) {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  if (!clean || clean === 'unknown') return null;
  return clean;
}

function jsonNum(value) {
  if (value === Infinity) return 'inf';
  if (value === -Infinity) return '-inf';
  return Number.isFinite(value) ? value : null;
}

function metricDiff(a, b) {
  if (a === -Infinity && b === -Infinity) return 0;
  if (a === Infinity && b === Infinity) return 0;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Infinity;
  return Math.abs(a - b);
}

function probeMedia(file, { countFrames = false, ffprobeBin }) {
  const args = [
    '-v', 'error',
    ...(countFrames ? ['-count_frames'] : []),
    '-show_format', '-show_streams',
    '-of', 'json',
    file,
  ];
  const r = runMediaTool(ffprobeBin, args, 'ffprobe');
  if (r.status !== 0) return { ok: false };
  let parsed;
  try { parsed = JSON.parse(r.stdout); } catch { return { ok: false }; }
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
  const formatDuration = finiteNumberOrNull(parsed?.format?.duration);
  const videoStreams = streams.filter(s => s?.codec_type === 'video' && !s.disposition?.attached_pic);
  const audioStreams = streams.filter(s => s?.codec_type === 'audio');
  const vStream = videoStreams[0] || null;
  const aStream = audioStreams[0] || null;

  const video = vStream ? {
    index: Number.isSafeInteger(vStream.index) ? vStream.index : null,
    codec: typeof vStream.codec_name === 'string' && vStream.codec_name ? vStream.codec_name : null,
    width: finiteNumberOrNull(vStream.width),
    height: finiteNumberOrNull(vStream.height),
    avgFrameRate: normalizeRational(vStream.avg_frame_rate),
    rFrameRate: normalizeRational(vStream.r_frame_rate),
    fps: normalizeRational(vStream.avg_frame_rate) || normalizeRational(vStream.r_frame_rate),
    frames: (() => {
      const n = finiteNumberOrNull(vStream.nb_read_frames ?? vStream.nb_frames);
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    })(),
    pixFmt: typeof vStream.pix_fmt === 'string' && vStream.pix_fmt ? vStream.pix_fmt : null,
    colorTags: {
      colorSpace: normalizeColorTag(vStream.color_space),
      colorTransfer: normalizeColorTag(vStream.color_transfer),
      colorPrimaries: normalizeColorTag(vStream.color_primaries),
      colorRange: normalizeColorTag(vStream.color_range),
    },
    duration: finiteNumberOrNull(vStream.duration) ?? formatDuration,
  } : null;

  const audio = aStream ? {
    index: Number.isSafeInteger(aStream.index) ? aStream.index : null,
    codec: typeof aStream.codec_name === 'string' && aStream.codec_name ? aStream.codec_name : null,
    sampleRate: finiteNumberOrNull(aStream.sample_rate),
    channels: finiteNumberOrNull(aStream.channels),
    duration: finiteNumberOrNull(aStream.duration) ?? formatDuration,
  } : null;

  return {
    ok: true,
    duration: formatDuration ?? video?.duration ?? audio?.duration ?? null,
    videoStreamCount: videoStreams.length,
    audioStreamCount: audioStreams.length,
    video,
    audio,
  };
}

function parsePsnrValue(token) {
  if (/^[+-]?inf$/i.test(token)) return Infinity;
  const n = Number(token);
  return Number.isFinite(n) ? n : NaN;
}

function measurePsnr(leftFile, rightFile, { ffmpegBin, leftStreamIndex = null, rightStreamIndex = null }) {
  const leftRef = Number.isSafeInteger(leftStreamIndex) ? `0:${leftStreamIndex}` : '0:V:0';
  const rightRef = Number.isSafeInteger(rightStreamIndex) ? `1:${rightStreamIndex}` : '1:V:0';
  const filter = `[${leftRef}]settb=AVTB,setpts=N[v0];[${rightRef}]settb=AVTB,setpts=N[v1];[v0][v1]psnr=eof_action=endall`;
  const args = [
    '-hide_banner', '-nostats',
    '-i', leftFile,
    '-i', rightFile,
    '-filter_complex', filter,
    '-f', 'null', '-',
  ];
  const r = runMediaTool(ffmpegBin, args, 'ffmpeg');
  if (r.status !== 0) return { ok: false };
  const matches = [...r.stderr.matchAll(/\bPSNR\b[^\n]*?\baverage:(\S+)\s+min:(\S+)\s+max:(\S+)/g)];
  const last = matches.at(-1);
  if (!last) return { ok: false };
  const average = parsePsnrValue(last[1]);
  const min = parsePsnrValue(last[2]);
  const max = parsePsnrValue(last[3]);
  if (Number.isNaN(average)) return { ok: false };
  return {
    ok: true,
    average,
    publicPsnr: {
      averageDb: jsonNum(average),
      minDb: Number.isNaN(min) ? null : jsonNum(min),
      maxDb: Number.isNaN(max) ? null : jsonNum(max),
      infinite: average === Infinity,
    },
  };
}

function parseEbur128Summary(stderr) {
  const idx = stderr.lastIndexOf('Summary:');
  if (idx < 0) return null;
  const tail = stderr.slice(idx);
  const parse = re => {
    const m = re.exec(tail);
    if (!m) return NaN;
    return /^-inf$/i.test(m[1]) ? -Infinity : Number(m[1]);
  };
  const integratedLufs = parse(/\bI:\s+([+-]?[\d.]+|-inf)\s+LUFS/i);
  const truePeakDb = parse(/\bPeak:\s+([+-]?[\d.]+|-inf)\s+dBFS/i);
  if (Number.isNaN(integratedLufs) || Number.isNaN(truePeakDb)) return null;
  return { integratedLufs, truePeakDb };
}

function measureLoudness(file, { ffmpegBin, streamIndex = null }) {
  const mapRef = Number.isSafeInteger(streamIndex) ? `0:${streamIndex}` : '0:a:0';
  const args = [
    '-hide_banner', '-nostats',
    '-i', file,
    '-map', mapRef, '-vn',
    '-af', 'ebur128=peak=true:framelog=quiet',
    '-f', 'null', '-',
  ];
  const r = runMediaTool(ffmpegBin, args, 'ffmpeg');
  if (r.status !== 0) return { ok: false };
  const parsed = parseEbur128Summary(r.stderr);
  if (!parsed) return { ok: false };
  return { ok: true, ...parsed };
}

function compareAudioSpecs(leftAudio, rightAudio, thresholds, reasons) {
  const incomplete = !leftAudio.codec || !rightAudio.codec ||
    !(leftAudio.sampleRate > 0) || !(rightAudio.sampleRate > 0) ||
    !(leftAudio.channels > 0) || !(rightAudio.channels > 0);
  if (incomplete) {
    reasons.push({ code: 'audio-spec-incomplete', message: '音轨缺少编码、采样率或声道数元数据' });
  } else {
    if (leftAudio.codec !== rightAudio.codec) {
      reasons.push({ code: 'audio-codec-mismatch', message: `音频编码不同（${leftAudio.codec} 对 ${rightAudio.codec}）` });
    }
    if (leftAudio.sampleRate !== rightAudio.sampleRate) {
      reasons.push({ code: 'audio-samplerate-mismatch', message: `音频采样率不同（${leftAudio.sampleRate} 对 ${rightAudio.sampleRate}）` });
    }
    if (leftAudio.channels !== rightAudio.channels) {
      reasons.push({ code: 'audio-channels-mismatch', message: `音频声道数不同（${leftAudio.channels} 对 ${rightAudio.channels}）` });
    }
  }
  let audioDurationDiffSec = null;
  if (leftAudio.duration === null || rightAudio.duration === null) {
    reasons.push({ code: 'audio-duration-missing', message: '音轨缺少有效时长元数据' });
  } else {
    audioDurationDiffSec = Math.abs(leftAudio.duration - rightAudio.duration);
    if (audioDurationDiffSec > thresholds.maxDurationDiffSec) {
      reasons.push({
        code: 'audio-duration-diff',
        message: `音轨时长差 ${audioDurationDiffSec.toFixed(4)} 秒超过阈值 ${thresholds.maxDurationDiffSec} 秒`,
      });
    }
  }
  return { audioDurationDiffSec };
}

function compareAudioLoudness(leftFile, rightFile, leftStreamIndex, rightStreamIndex, thresholds, bins, reasons) {
  const left = measureLoudness(leftFile, { ffmpegBin: bins.ffmpegBin, streamIndex: leftStreamIndex });
  const right = measureLoudness(rightFile, { ffmpegBin: bins.ffmpegBin, streamIndex: rightStreamIndex });
  if (!left.ok || !right.ok) {
    reasons.push({ code: 'audio-loudness-failed', message: '无法用 ebur128 测量音频响度或真峰值' });
    return null;
  }
  const deltaLufs = metricDiff(left.integratedLufs, right.integratedLufs);
  const deltaTruePeakDb = metricDiff(left.truePeakDb, right.truePeakDb);
  if (deltaLufs > thresholds.maxLoudnessDiffLufs) {
    reasons.push({
      code: 'audio-loudness-diff',
      message: `积分响度差 ${jsonNum(deltaLufs)} LU 超过阈值 ${thresholds.maxLoudnessDiffLufs} LU`,
    });
  }
  if (deltaTruePeakDb > thresholds.maxTruePeakDiffDb) {
    reasons.push({
      code: 'audio-peak-diff',
      message: `真峰值差 ${jsonNum(deltaTruePeakDb)} dB 超过阈值 ${thresholds.maxTruePeakDiffDb} dB`,
    });
  }
  return {
    leftIntegratedLufs: jsonNum(left.integratedLufs),
    rightIntegratedLufs: jsonNum(right.integratedLufs),
    deltaLufs: jsonNum(deltaLufs),
    leftTruePeakDb: jsonNum(left.truePeakDb),
    rightTruePeakDb: jsonNum(right.truePeakDb),
    deltaTruePeakDb: jsonNum(deltaTruePeakDb),
  };
}

function publicVideoSpec(video) {
  if (!video) return null;
  const { index: _index, ...rest } = video;
  return rest;
}

function publicAudioSpec(audio) {
  if (!audio) return null;
  const { index: _index, ...rest } = audio;
  return rest;
}

function compareToleranceArtifact(name, leftRoot, rightRoot, thresholds, allowDiffSet, bins) {
  const mediaType = mediaTypeFor(name);
  const leftFile = path.join(leftRoot, ...name.split('/'));
  const rightFile = path.join(rightRoot, ...name.split('/'));
  try {
    if (fs.realpathSync(leftFile) !== leftFile || fs.realpathSync(rightFile) !== rightFile) {
      throw new Error('symlink');
    }
  } catch {
    throw runError('artifact-integrity', '产物在容差比较前无法读取或为符号链接');
  }

  if (mediaType === 'non-media') {
    if (allowDiffSet.has(name)) {
      return { status: 'allowed-diff', mediaType, tolerance: null };
    }
    const reasons = [{ code: 'non-media-diff', message: '非媒体文件在容差模式下必须逐字节一致' }];
    return { status: 'failed', mediaType, tolerance: { ok: false, reasons } };
  }

  const reasons = [];
  if (mediaType === 'video') {
    const left = probeMedia(leftFile, { countFrames: true, ffprobeBin: bins.ffprobeBin });
    const right = probeMedia(rightFile, { countFrames: true, ffprobeBin: bins.ffprobeBin });
    if (!left.ok || !right.ok) {
      reasons.push({ code: 'probe-failed', message: '无法用 ffprobe 读取视频规格' });
      return { status: 'failed', mediaType, tolerance: { ok: false, reasons } };
    }
    if (left.videoStreamCount !== right.videoStreamCount) {
      reasons.push({
        code: 'video-stream-count-mismatch',
        message: `视频轨数量不同（${left.videoStreamCount} 对 ${right.videoStreamCount}）`,
      });
    }
    if (!left.video || !right.video) {
      reasons.push({ code: 'video-missing', message: '视频产物缺少视频轨' });
    } else {
      const incomplete = !left.video.codec || !right.video.codec ||
        !(left.video.width > 0) || !(right.video.width > 0) ||
        !(left.video.height > 0) || !(right.video.height > 0) ||
        !left.video.pixFmt || !right.video.pixFmt ||
        !(left.video.frames > 0) || !(right.video.frames > 0) ||
        !left.video.avgFrameRate || !right.video.avgFrameRate ||
        !left.video.rFrameRate || !right.video.rFrameRate;
      if (incomplete) {
        reasons.push({ code: 'video-spec-incomplete', message: '视频轨缺少编码、尺寸、像素格式、帧数或帧率元数据' });
      }
      if (left.video.codec && right.video.codec && left.video.codec !== right.video.codec) {
        reasons.push({ code: 'video-codec-mismatch', message: `视频编码不同（${left.video.codec} 对 ${right.video.codec}）` });
      }
      if (left.video.width > 0 && right.video.width > 0 && left.video.height > 0 && right.video.height > 0 &&
          (left.video.width !== right.video.width || left.video.height !== right.video.height)) {
        reasons.push({ code: 'video-resolution-mismatch', message: `分辨率不同（${left.video.width}x${left.video.height} 对 ${right.video.width}x${right.video.height}）` });
      }
      if ((left.video.avgFrameRate && right.video.avgFrameRate && left.video.avgFrameRate !== right.video.avgFrameRate) ||
          (left.video.rFrameRate && right.video.rFrameRate && left.video.rFrameRate !== right.video.rFrameRate)) {
        reasons.push({
          code: 'video-fps-mismatch',
          message: `帧率不同（avg ${left.video.avgFrameRate} / r ${left.video.rFrameRate} 对 avg ${right.video.avgFrameRate} / r ${right.video.rFrameRate}）`,
        });
      }
      if (left.video.frames > 0 && right.video.frames > 0 && left.video.frames !== right.video.frames) {
        reasons.push({ code: 'video-frame-count-mismatch', message: `帧数不同（${left.video.frames} 对 ${right.video.frames}）` });
      }
      if (left.video.pixFmt && right.video.pixFmt && left.video.pixFmt !== right.video.pixFmt) {
        reasons.push({ code: 'video-pixfmt-mismatch', message: `像素格式不同（${left.video.pixFmt} 对 ${right.video.pixFmt}）` });
      }
      const colorKeys = ['colorSpace', 'colorTransfer', 'colorPrimaries', 'colorRange'];
      const mismatchedColor = colorKeys.filter(k =>
        (left.video.colorTags[k] !== null || right.video.colorTags[k] !== null) &&
        left.video.colorTags[k] !== right.video.colorTags[k]);
      if (mismatchedColor.length) {
        reasons.push({ code: 'video-color-mismatch', message: `色彩标签不同（${mismatchedColor.join('、')}）` });
      }
    }

    let durationDiffSec = null;
    if (left.duration === null || right.duration === null) {
      reasons.push({ code: 'duration-missing', message: '视频产物缺少有效时长元数据' });
    } else {
      durationDiffSec = Math.abs(left.duration - right.duration);
      if (durationDiffSec > thresholds.maxDurationDiffSec) {
        reasons.push({
          code: 'duration-diff',
          message: `时长差 ${durationDiffSec.toFixed(4)} 秒超过阈值 ${thresholds.maxDurationDiffSec} 秒`,
        });
      }
    }

    let audioDurationDiffSec = null;
    if (Boolean(left.audio) !== Boolean(right.audio)) {
      reasons.push({ code: 'audio-presence-mismatch', message: '一侧包含音轨而另一侧缺少音轨' });
    } else {
      if (left.audioStreamCount !== right.audioStreamCount) {
        reasons.push({
          code: 'audio-stream-count-mismatch',
          message: `音轨数量不同（${left.audioStreamCount} 对 ${right.audioStreamCount}）`,
        });
      }
      if (left.audio && right.audio) {
        ({ audioDurationDiffSec } = compareAudioSpecs(left.audio, right.audio, thresholds, reasons));
      }
    }

    let psnr = null;
    if (left.video && right.video &&
        left.video.width > 0 && right.video.width > 0 &&
        left.video.width === right.video.width && left.video.height === right.video.height &&
        left.video.frames > 0 && left.video.frames === right.video.frames) {
      const measured = measurePsnr(leftFile, rightFile, {
        ffmpegBin: bins.ffmpegBin,
        leftStreamIndex: left.video.index,
        rightStreamIndex: right.video.index,
      });
      if (!measured.ok) {
        reasons.push({ code: 'video-psnr-failed', message: '无法计算视频 PSNR' });
      } else {
        psnr = measured.publicPsnr;
        if (measured.average < thresholds.minPsnrDb) {
          reasons.push({
            code: 'video-psnr-below-threshold',
            message: `平均 PSNR ${psnr.averageDb} dB 低于阈值 ${thresholds.minPsnrDb} dB`,
          });
        }
      }
    }

    let loudness = null;
    if (left.audio && right.audio) {
      loudness = compareAudioLoudness(
        leftFile, rightFile, left.audio.index, right.audio.index, thresholds, bins, reasons,
      );
    }

    const ok = reasons.length === 0;
    return {
      status: ok ? 'within-tolerance' : 'failed',
      mediaType,
      tolerance: {
        ok,
        psnr,
        loudness,
        durationDiffSec,
        audioDurationDiffSec,
        leftSpec: { duration: left.duration, videoStreamCount: left.videoStreamCount, audioStreamCount: left.audioStreamCount, video: publicVideoSpec(left.video), audio: publicAudioSpec(left.audio) },
        rightSpec: { duration: right.duration, videoStreamCount: right.videoStreamCount, audioStreamCount: right.audioStreamCount, video: publicVideoSpec(right.video), audio: publicAudioSpec(right.audio) },
        reasons,
      },
    };
  }

  if (mediaType === 'audio') {
    const left = probeMedia(leftFile, { countFrames: false, ffprobeBin: bins.ffprobeBin });
    const right = probeMedia(rightFile, { countFrames: false, ffprobeBin: bins.ffprobeBin });
    if (!left.ok || !right.ok) {
      reasons.push({ code: 'probe-failed', message: '无法用 ffprobe 读取音频规格' });
      return { status: 'failed', mediaType, tolerance: { ok: false, reasons } };
    }
    if (left.audioStreamCount !== right.audioStreamCount) {
      reasons.push({
        code: 'audio-stream-count-mismatch',
        message: `音轨数量不同（${left.audioStreamCount} 对 ${right.audioStreamCount}）`,
      });
    }
    let audioDurationDiffSec = null;
    if (!left.audio || !right.audio) {
      reasons.push({ code: 'audio-missing', message: '音频产物缺少音轨' });
    } else {
      ({ audioDurationDiffSec } = compareAudioSpecs(left.audio, right.audio, thresholds, reasons));
    }
    let durationDiffSec = null;
    if (left.duration === null || right.duration === null) {
      reasons.push({ code: 'duration-missing', message: '音频产物缺少有效时长元数据' });
    } else {
      durationDiffSec = Math.abs(left.duration - right.duration);
      if (durationDiffSec > thresholds.maxDurationDiffSec) {
        reasons.push({
          code: 'duration-diff',
          message: `时长差 ${durationDiffSec.toFixed(4)} 秒超过阈值 ${thresholds.maxDurationDiffSec} 秒`,
        });
      }
    }
    const loudness = (left.audio && right.audio)
      ? compareAudioLoudness(leftFile, rightFile, left.audio.index, right.audio.index, thresholds, bins, reasons)
      : null;
    const ok = reasons.length === 0;
    return {
      status: ok ? 'within-tolerance' : 'failed',
      mediaType,
      tolerance: {
        ok,
        psnr: null,
        loudness,
        durationDiffSec,
        audioDurationDiffSec,
        leftSpec: { duration: left.duration, audioStreamCount: left.audioStreamCount, audio: publicAudioSpec(left.audio) },
        rightSpec: { duration: right.duration, audioStreamCount: right.audioStreamCount, audio: publicAudioSpec(right.audio) },
        reasons,
      },
    };
  }

  // image
  const left = probeMedia(leftFile, { countFrames: false, ffprobeBin: bins.ffprobeBin });
  const right = probeMedia(rightFile, { countFrames: false, ffprobeBin: bins.ffprobeBin });
  if (!left.ok || !right.ok) {
    reasons.push({ code: 'probe-failed', message: '无法用 ffprobe 读取图像规格' });
    return { status: 'failed', mediaType, tolerance: { ok: false, reasons } };
  }
  if (left.videoStreamCount !== right.videoStreamCount) {
    reasons.push({
      code: 'image-stream-count-mismatch',
      message: `图像流数量不同（${left.videoStreamCount} 对 ${right.videoStreamCount}）`,
    });
  }
  if (!left.video || !right.video) {
    reasons.push({ code: 'image-missing', message: '图像产物缺少图像流' });
  } else {
    const incomplete = !left.video.codec || !right.video.codec ||
      !(left.video.width > 0) || !(right.video.width > 0) ||
      !(left.video.height > 0) || !(right.video.height > 0) ||
      !left.video.pixFmt || !right.video.pixFmt;
    if (incomplete) {
      reasons.push({ code: 'image-spec-incomplete', message: '图像缺少编码、尺寸或像素格式元数据' });
    }
    if (left.video.codec && right.video.codec && left.video.codec !== right.video.codec) {
      reasons.push({ code: 'image-codec-mismatch', message: `图像编码不同（${left.video.codec} 对 ${right.video.codec}）` });
    }
    if (left.video.width > 0 && right.video.width > 0 && left.video.height > 0 && right.video.height > 0 &&
        (left.video.width !== right.video.width || left.video.height !== right.video.height)) {
      reasons.push({
        code: 'image-resolution-mismatch',
        message: `图像尺寸不同（${left.video.width}x${left.video.height} 对 ${right.video.width}x${right.video.height}）`,
      });
    }
    if (left.video.pixFmt && right.video.pixFmt && left.video.pixFmt !== right.video.pixFmt) {
      reasons.push({
        code: 'image-pixfmt-mismatch',
        message: `图像像素格式不同（${left.video.pixFmt} 对 ${right.video.pixFmt}）`,
      });
    }
  }
  let psnr = null;
  if (left.video && right.video &&
      left.video.width > 0 && right.video.width > 0 &&
      left.video.width === right.video.width && left.video.height === right.video.height) {
    const measured = measurePsnr(leftFile, rightFile, {
      ffmpegBin: bins.ffmpegBin,
      leftStreamIndex: left.video.index,
      rightStreamIndex: right.video.index,
    });
    if (!measured.ok) {
      reasons.push({ code: 'image-psnr-failed', message: '无法计算图像 PSNR' });
    } else {
      psnr = measured.publicPsnr;
      if (measured.average < thresholds.minPsnrDb) {
        reasons.push({
          code: 'image-psnr-below-threshold',
          message: `图像 PSNR ${psnr.averageDb} dB 低于阈值 ${thresholds.minPsnrDb} dB`,
        });
      }
    }
  }
  const ok = reasons.length === 0;
  return {
    status: ok ? 'within-tolerance' : 'failed',
    mediaType,
    tolerance: {
      ok,
      psnr,
      loudness: null,
      durationDiffSec: null,
      leftSpec: left.video ? { codec: left.video.codec, width: left.video.width, height: left.video.height, pixFmt: left.video.pixFmt } : null,
      rightSpec: right.video ? { codec: right.video.codec, width: right.video.width, height: right.video.height, pixFmt: right.video.pixFmt } : null,
      reasons,
    },
  };
}

function readRun(file, rootOverride, side) {
  const invalid = reason => runError('invalid-run', `${side}运行记录无效：${reason}`);
  const integrity = () => runError('artifact-integrity', `${side}取回目录或产物无法读取，或产物摘要不符`);
  let record;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw invalid('无法读取 JSON'); }
  if (record?.schemaVersion !== 1 || typeof record.sha !== 'string' || !COMMIT.test(record.sha) ||
      typeof record.runId !== 'string' || !RUN_ID.test(record.runId) || record.runId.split('-')[2] !== record.sha.slice(0, 7) ||
      !Array.isArray(record.command) ||
      !record.command.length || !record.command[0] || !record.command.every(arg => typeof arg === 'string' && !arg.includes('\0'))) {
    throw invalid('记录版本、运行号、提交或命令不符');
  }
  if (record.exitCode !== 0 || record.error != null || !Array.isArray(record.fetchProblems) || record.fetchProblems.length ||
      (record.envelope != null && (record.envelope.exitCode !== 0 || record.envelope.ok !== true || record.envelope.error != null))) {
    throw invalid('作业或取回失败');
  }
  const { hostname, platform, arch } = record.machine || {};
  if (typeof hostname !== 'string' || !hostname.trim().replace(/\.+$/, '') || /\s/.test(hostname.trim()) || CONTROL.test(hostname) ||
      typeof platform !== 'string' || !LABEL.test(platform) || typeof arch !== 'string' || !LABEL.test(arch) ||
      !['ssh', 'local'].includes(record.transport)) {
    throw invalid('缺少机器指纹或传输类型');
  }
  if (!Array.isArray(record.files) || !record.files.length || !Array.isArray(record.fetched) || record.fetched.length !== record.files.length) {
    throw invalid('产物清单为空或取回项数量不符');
  }
  const artifacts = new Map();
  const names = new Set();
  for (const entry of record.files) {
    if (!validFacts(entry) || !safeRelative(entry.path)) throw invalid('产物路径或摘要不符');
    const name = entry.path.normalize('NFC').toLowerCase();
    if (names.has(name)) throw invalid('产物路径重复或有歧义');
    names.add(name);
    artifacts.set(entry.path, { sha256: entry.sha256, size: entry.size, kind: null });
  }

  const fetched = new Map();
  for (const entry of record.fetched) {
    if (!validFacts(entry) || entry.kind !== 'remote-output' || typeof entry.path !== 'string' ||
        entry.path.includes('\\') || CONTROL.test(entry.path) || entry.path.split('/').some(part => part === '.' || part === '..') ||
        fetched.has(entry.path)) {
      throw invalid('取回路径或摘要不符');
    }
    fetched.set(entry.path, entry);
  }
  const firstPath = record.files[0].path;
  let matchingRoots = 0;
  // fetched.path 只用来核对记录中的逻辑路径和摘要。绝不按记录提供的本机地址读取。
  for (const fetchedPath of fetched.keys()) {
    if (fetchedPath !== firstPath && !fetchedPath.endsWith(`/${firstPath}`)) continue;
    const prefix = fetchedPath.slice(0, -firstPath.length);
    if ([...artifacts].every(([name, facts]) => {
      const got = fetched.get(prefix + name);
      return got && equalFacts(got, facts);
    })) matchingRoots++;
  }
  if (matchingRoots !== 1) throw invalid('声明的清单与取回记录不符');

  const outputs = record.envelope?.outputs;
  if (record.envelope != null && !Array.isArray(outputs)) throw invalid('作业信封缺少 outputs');
  const declared = new Set();
  for (const item of outputs ?? []) {
    const artifact = artifacts.get(item?.path);
    if (!artifact || declared.has(item.path) || (item.kind != null && (typeof item.kind !== 'string' || !LABEL.test(item.kind))) ||
        (item.sha256 != null && item.sha256 !== artifact.sha256)) {
      throw invalid('作业信封列出的产物与取回记录不符');
    }
    declared.add(item.path);
    artifact.kind = item.kind ?? null;
  }

  let root;
  try { root = fs.realpathSync(rootOverride ?? path.join(path.dirname(file), record.runId)); } catch { throw integrity(); }
  for (const [name, artifact] of artifacts) {
    let facts;
    try { facts = readArtifact(root, name); } catch { throw integrity(); }
    if (!equalFacts(artifact, facts)) throw integrity();
  }
  return {
    root, sha: record.sha, command: record.command, host: hostname.trim().replace(/\.+$/, '').toLowerCase(), artifacts,
    publicRun: { runId: record.runId, platform, arch, transport: record.transport },
  };
}

export function compareRuns(leftPath, rightPath, {
  leftRoot,
  rightRoot,
  mode = 'strict',
  minPsnrDb = DEFAULT_THRESHOLDS.minPsnrDb,
  maxLoudnessDiffLufs = DEFAULT_THRESHOLDS.maxLoudnessDiffLufs,
  maxTruePeakDiffDb = DEFAULT_THRESHOLDS.maxTruePeakDiffDb,
  maxDurationDiffSec = DEFAULT_THRESHOLDS.maxDurationDiffSec,
  allowDiffPaths = [],
  tools,
} = {}) {
  if (mode !== 'strict' && mode !== 'inventory' && mode !== 'tolerance') {
    throw usageError('--mode 只支持 strict、inventory 或 tolerance');
  }
  if (leftRoot === '' || rightRoot === '') throw usageError('取回目录不能为空');

  const thresholds = {
    minPsnrDb: checkNonNegativeNumber(minPsnrDb, 'minPsnrDb'),
    maxLoudnessDiffLufs: checkNonNegativeNumber(maxLoudnessDiffLufs, 'maxLoudnessDiffLufs'),
    maxTruePeakDiffDb: checkNonNegativeNumber(maxTruePeakDiffDb, 'maxTruePeakDiffDb'),
    maxDurationDiffSec: checkNonNegativeNumber(maxDurationDiffSec, 'maxDurationDiffSec'),
  };
  const allowDiffSet = checkAllowDiffPaths(allowDiffPaths);

  const left = readRun(leftPath, leftRoot, '左侧');
  const right = readRun(rightPath, rightRoot, '右侧');
  if (left.sha !== right.sha) throw runError('different-commit', '两份运行记录的提交不同');
  if (JSON.stringify(left.command) !== JSON.stringify(right.command)) throw runError('different-command', '两份运行记录的作业命令不同');
  if (left.host === right.host) throw runError('same-host', '两份运行记录来自同一主机');

  const bins = {
    ffmpegBin: tools?.ffmpeg || (process.env.FFMPEG || '').trim() || 'ffmpeg',
    ffprobeBin: tools?.ffprobe || (process.env.FFPROBE || '').trim() || 'ffprobe',
  };

  const onlyLeft = [], onlyRight = [], kindDifferences = [], contentDifferences = [], artifacts = [], toleranceFailures = [];
  const paths = new Set([...left.artifacts.keys(), ...right.artifacts.keys()]);
  for (const name of [...paths].sort()) {
    const a = left.artifacts.get(name), b = right.artifacts.get(name);
    if (!b) onlyLeft.push(name);
    if (!a) onlyRight.push(name);
    if (a && b) {
      if (a.kind !== b.kind) kindDifferences.push(name);
      if (!equalFacts(a, b)) contentDifferences.push(name);
    }
    const baseItem = { path: name, kind: a && b && a.kind !== b.kind ? null : (a ?? b).kind, left: a ?? null, right: b ?? null };
    if (mode !== 'tolerance') {
      artifacts.push(baseItem);
      continue;
    }
    if (!a || !b) {
      artifacts.push({ ...baseItem, status: 'missing', mediaType: mediaTypeFor(name), tolerance: null });
      continue;
    }
    if (equalFacts(a, b)) {
      artifacts.push({ ...baseItem, status: 'identical', mediaType: mediaTypeFor(name), tolerance: null });
      continue;
    }
    const check = compareToleranceArtifact(name, left.root, right.root, thresholds, allowDiffSet, bins);
    artifacts.push({ ...baseItem, ...check });
    if (check.status === 'failed') {
      toleranceFailures.push({ path: name, mediaType: check.mediaType, reasons: check.tolerance.reasons });
    }
  }

  const inventoryMatches = onlyLeft.length + onlyRight.length + kindDifferences.length === 0;
  const byteIdentical = onlyLeft.length + onlyRight.length + contentDifferences.length === 0;
  if (mode !== 'tolerance') {
    return {
      ok: inventoryMatches && (mode === 'inventory' || byteIdentical), mode, sha: left.sha,
      left: left.publicRun, right: right.publicRun, inventoryMatches, byteIdentical,
      onlyLeft, onlyRight, kindDifferences, contentDifferences, artifacts,
    };
  }
  const toleranceMatches = toleranceFailures.length === 0;
  return {
    ok: inventoryMatches && toleranceMatches, mode, sha: left.sha,
    left: left.publicRun, right: right.publicRun, inventoryMatches, byteIdentical,
    toleranceMatches, thresholds, toleranceFailures,
    onlyLeft, onlyRight, kindDifferences, contentDifferences, artifacts,
  };
}
