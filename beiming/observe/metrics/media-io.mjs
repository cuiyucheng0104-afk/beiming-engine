// 音视频观察指标共用的内部媒体进程封装、流头探测与逐帧读取模块。
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { env } from 'node:process';
import { createInterface } from 'node:readline';

const STDERR_TAIL = 8192;
const MAX_Y4M_LINE = 4096;

export const FFMPEG_DECODE_ARGS = Object.freeze(['-nostdin', '-hide_banner', '-v', 'error', '-xerror']);

/** 解析 ffmpeg / ffprobe 可执行路径：优先取对应环境变量，未设或空白时回落默认命令名。 */
export function resolveMediaTool(tool, customEnv = env) {
  const key = tool === 'ffmpeg' ? 'FFMPEG' : tool === 'ffprobe' ? 'FFPROBE' : null;
  const configured = key ? (customEnv[key] ?? '').trim() : '';
  return configured || tool;
}

function tagMissingTool(error, tool) {
  if (error && typeof error === 'object' && error.code === 'ENOENT') {
    error.tool = tool;
  }
  return error;
}

/** 构造统一的 tool-missing 详情，始终暴露逻辑工具名而非环境变量中的本机路径。 */
export function toolMissingDetails(error, fallbackTool = 'ffmpeg') {
  return { code: 'tool-missing', tool: error?.tool ?? fallbackTool };
}

/** 统一包装媒体量测函数，在缺少 ffmpeg/ffprobe 时返回结构化 tool-missing 读数。 */
export async function measureMedia(metric, unit, run, { statusOnMissing } = {}) {
  try {
    return { metric, unit, ...await run() };
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    return {
      metric,
      value: null,
      unit,
      ...(statusOnMissing === undefined ? {} : { status: statusOnMissing }),
      details: toolMissingDetails(error),
    };
  }
}

function spawnMediaTool(tool, args, spawnEnv = env) {
  const child = spawn(resolveMediaTool(tool, spawnEnv), args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: spawnEnv,
    windowsHide: true,
  });
  let stderr = '';
  let spawnError = null;
  let settled = false;
  child.stderr.setEncoding('utf8').on('data', text => {
    stderr = (stderr + text).slice(-STDERR_TAIL);
  });
  const closed = new Promise(done => {
    const finish = code => {
      if (!settled) {
        settled = true;
        done(code);
      }
    };
    child.once('error', err => {
      spawnError = tagMissingTool(err, tool);
      finish(null);
    });
    child.once('close', finish);
  });
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null && child.pid) child.kill();
  };
  return {
    child,
    closed,
    stop,
    getStderr: () => stderr,
    getSpawnError: () => spawnError,
  };
}

/** 运行媒体工具并逐行消费 stdout，返回 stderr 尾部诊断文本。 */
export async function runMediaLines(tool, args, onLine) {
  const proc = spawnMediaTool(tool, args);
  const lines = createInterface({ input: proc.child.stdout, crlfDelay: Infinity });
  let readerError = null;
  try {
    try {
      for await (const line of lines) onLine(line);
    } catch (err) {
      readerError = err;
      proc.child.stdout.destroy();
      proc.stop();
    }
    const code = await proc.closed;
    if (readerError) throw readerError;
    const spawnError = proc.getSpawnError();
    if (spawnError) throw spawnError;
    const diagnostic = proc.getStderr();
    if (code !== 0) throw new Error(`${tool}: ${diagnostic}`);
    return diagnostic;
  } finally {
    lines.close();
    proc.stop();
    await proc.closed;
  }
}

/** 运行媒体工具并收集完整 UTF-8 stdout 文本。 */
export async function runMediaStdout(tool, args) {
  const proc = spawnMediaTool(tool, args);
  let stdout = '';
  proc.child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  try {
    const code = await proc.closed;
    const spawnError = proc.getSpawnError();
    if (spawnError) throw spawnError;
    const stderr = proc.getStderr();
    if (code !== 0) throw new Error(`${tool}: ${stderr.trim() || `退出码 ${code}`}`);
    return stdout;
  } finally {
    proc.stop();
    await proc.closed;
  }
}

/** 运行媒体工具并按二进制块流式消费 stdout；onChunk 返回 false 可提前安全终止。 */
export async function streamMediaStdout(tool, args, onChunk, { env: spawnEnv = env } = {}) {
  const proc = spawnMediaTool(tool, args, spawnEnv);
  let stoppedEarly = false;
  let readerError = null;
  proc.child.stdout.on('data', chunk => {
    if (stoppedEarly) return;
    try {
      if (onChunk(chunk) === false) {
        stoppedEarly = true;
        proc.child.stdout.destroy();
        proc.stop();
      }
    } catch (err) {
      readerError = err;
      stoppedEarly = true;
      proc.child.stdout.destroy();
      proc.stop();
    }
  });
  // 防止提前销毁 stdout 时触发未捕获的 stream error
  proc.child.stdout.on('error', () => {});
  try {
    const code = await proc.closed;
    if (readerError) throw readerError;
    const spawnError = proc.getSpawnError();
    if (spawnError) throw spawnError;
    const stderr = proc.getStderr();
    if (!stoppedEarly && code !== 0) throw new Error(`${tool}: ${stderr.trim() || `退出码 ${code}`}`);
    return { aborted: stoppedEarly, stderr };
  } finally {
    proc.stop();
    await proc.closed;
  }
}

/** 用 ffprobe 查询首个视频流的指定字段。 */
export async function probeVideoStream(filePath, entries) {
  const output = await runMediaStdout('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', `stream=${entries}`, '-of', 'json', resolve(filePath),
  ]);
  const stream = JSON.parse(output).streams?.[0];
  if (!stream) throw new Error('缺少视频轨');
  return stream;
}

/** 用 framecrc 探测自动应用显示旋转后的实际解码宽高，并确认至少解码出一帧。 */
export async function probeDisplaySize(filePath) {
  const stdout = await runMediaStdout('ffmpeg', [
    ...FFMPEG_DECODE_ARGS, '-i', resolve(filePath),
    '-map', '0:v:0', '-frames:v', '1', '-f', 'framecrc', '-',
  ]);
  const size = /^#dimensions 0:\s*(\d+)x(\d+)\s*$/m.exec(stdout);
  if (!size || !/^0,\s*\S+/m.test(stdout)) throw new Error('ffmpeg: 缺少解码视频帧');
  const width = Number(size[1]);
  const height = Number(size[2]);
  if (!(width > 0 && height > 0 && Number.isSafeInteger(width * height))) {
    throw new Error('ffmpeg: 解码视频尺寸无效');
  }
  return { width, height };
}

/** 逐帧读取 FFmpeg 滤镜链打印的帧级 metadata 键值，保留 VFR 原帧序。 */
export async function readSignalFrames(file, filters, visit) {
  let frame = -1;
  let tags = new Map();
  await runMediaLines('ffmpeg', [
    '-nostdin', '-hide_banner', '-v', 'error', '-i', resolve(file), '-map', '0:v:0',
    '-vf', `${filters},metadata=print:file=-`, '-f', 'null', '-',
  ], line => {
    if (line.startsWith('frame:')) {
      if (frame >= 0) visit(frame, tags);
      frame = Number(/^frame:(\d+)/.exec(line)[1]);
      tags = new Map();
    } else {
      const eq = line.indexOf('=');
      if (eq >= 0) tags.set(line.slice(0, eq), Number(line.slice(eq + 1)));
    }
  });
  if (frame < 0) throw new Error('缺少视频帧量测');
  visit(frame, tags);
}

function parseY4mGrayHeader(line) {
  const wm = /\bW(\d+)\b/.exec(line);
  const hm = /\bH(\d+)\b/.exec(line);
  const width = wm ? Number(wm[1]) : 0;
  const height = hm ? Number(hm[1]) : 0;
  if (
    !line.startsWith('YUV4MPEG2 ')
    || !/\bCmono\b/.test(line)
    || !(width > 0 && height > 0 && Number.isSafeInteger(width * height))
  ) {
    throw new Error('无效灰度 Y4M 流头');
  }
  return { width, height };
}

/**
 * 以严格口径流式解码 Y4M（yuv4mpegpipe + gray）8 位灰度帧：
 * 校验 Cmono 流头、安全像素数、合法 FRAME 帧头与流尾完整性；
 * 支持按帧号按需跳过缓冲分配（shouldReadFrame）与读头后提前终止（onHeader 返回 false）。
 */
export async function streamY4mGray(filePath, { onHeader, shouldReadFrame, onFrame } = {}) {
  let state = 'header';
  let lineChunks = [];
  let lineLen = 0;
  let width = 0;
  let height = 0;
  let frameBytes = 0;
  let frameIndex = 0;
  let offset = 0;
  let currentBuf = null;
  let headerParsed = false;

  const takeLine = (chunk, pos) => {
    const nl = chunk.indexOf(0x0a, pos);
    if (nl === -1) {
      const slice = chunk.subarray(pos);
      lineLen += slice.length;
      if (lineLen > MAX_Y4M_LINE) throw new Error('Y4M 头行过长');
      lineChunks.push(slice);
      return { line: null, nextPos: chunk.length };
    }
    const slice = chunk.subarray(pos, nl);
    lineLen += slice.length;
    if (lineLen > MAX_Y4M_LINE) throw new Error('Y4M 头行过长');
    lineChunks.push(slice);
    const line = Buffer.concat(lineChunks).toString('ascii').replace(/\r$/, '');
    lineChunks = [];
    lineLen = 0;
    return { line, nextPos: nl + 1 };
  };

  const { aborted } = await streamMediaStdout('ffmpeg', [
    '-nostdin', '-hide_banner', '-v', 'error',
    '-i', resolve(filePath),
    '-map', '0:v:0',
    '-fps_mode', 'passthrough',
    '-strict', '-1',
    '-f', 'yuv4mpegpipe', '-pix_fmt', 'gray', '-',
  ], chunk => {
    let pos = 0;
    while (pos < chunk.length) {
      if (state === 'header') {
        const { line, nextPos } = takeLine(chunk, pos);
        pos = nextPos;
        if (line === null) break;
        ({ width, height } = parseY4mGrayHeader(line));
        frameBytes = width * height;
        headerParsed = true;
        if (onHeader && onHeader({ width, height }) === false) return false;
        state = 'frame-hdr';
      } else if (state === 'frame-hdr') {
        const { line, nextPos } = takeLine(chunk, pos);
        pos = nextPos;
        if (line === null) break;
        if (!/^FRAME(?:\s|$)/.test(line)) throw new Error('无效 Y4M 帧头');
        offset = 0;
        state = 'frame-data';
      } else {
        const need = frameBytes - offset;
        const take = Math.min(need, chunk.length - pos);
        const keep = !shouldReadFrame || shouldReadFrame(frameIndex);
        if (keep) {
          if (offset === 0) currentBuf = new Uint8Array(frameBytes);
          currentBuf.set(chunk.subarray(pos, pos + take), offset);
        }
        offset += take;
        pos += take;
        if (offset === frameBytes) {
          if (keep && onFrame) onFrame({ frame: frameIndex, width, height, data: currentBuf });
          currentBuf = null;
          frameIndex++;
          offset = 0;
          state = 'frame-hdr';
        }
      }
    }
    return true;
  });

  if (!aborted && (!headerParsed || state !== 'frame-hdr' || lineLen > 0 || frameIndex === 0)) {
    throw new Error('灰度视频流缺帧或被截断');
  }
  return { width, height, decoded: frameIndex, aborted };
}

function parseY4mHeader(line, chromaPattern, planes) {
  const wm = /\bW(\d+)\b/.exec(line);
  const hm = /\bH(\d+)\b/.exec(line);
  const width = wm ? Number(wm[1]) : 0;
  const height = hm ? Number(hm[1]) : 0;
  if (
    !line.startsWith('YUV4MPEG2 ')
    || !chromaPattern.test(line)
    || !(width > 0 && height > 0 && Number.isSafeInteger(width * height * planes))
  ) {
    throw new Error('无效 Y4M 流头');
  }
  return { width, height };
}

/**
 * 流式解码 8 位平面 Y4M（yuv4mpegpipe）视频帧，保留 VFR 原帧序：
 * 支持自定义滤镜链（vf）、像素格式（pixFmt）、逐块回调（onData，零整帧缓冲拷贝）与复用目标缓冲（getTarget）。
 */
export async function streamY4mRaw(filePath, {
  vf,
  pixFmt = 'gray',
  chromaPattern = pixFmt === 'yuv444p' ? /\bC444\b/ : /\bCmono\b/,
  planes = pixFmt === 'yuv444p' ? 3 : 1,
  onHeader,
  getTarget,
  onData,
  onFrame,
  env: spawnEnv = env,
} = {}) {
  let state = 'header';
  let lineChunks = [];
  let lineLen = 0;
  let width = 0;
  let height = 0;
  let frameBytes = 0;
  let frameIndex = 0;
  let offset = 0;
  let currentBuf = null;
  let headerParsed = false;

  const takeLine = (chunk, pos) => {
    const nl = chunk.indexOf(0x0a, pos);
    if (nl === -1) {
      const slice = chunk.subarray(pos);
      lineLen += slice.length;
      if (lineLen > MAX_Y4M_LINE) throw new Error('Y4M 头行过长');
      lineChunks.push(slice);
      return { line: null, nextPos: chunk.length };
    }
    const slice = chunk.subarray(pos, nl);
    lineLen += slice.length;
    if (lineLen > MAX_Y4M_LINE) throw new Error('Y4M 头行过长');
    lineChunks.push(slice);
    const line = Buffer.concat(lineChunks).toString('ascii').replace(/\r$/, '');
    lineChunks = [];
    lineLen = 0;
    return { line, nextPos: nl + 1 };
  };

  const args = [
    '-nostdin', '-hide_banner', '-v', 'error',
    '-i', resolve(filePath),
    '-map', '0:v:0',
    ...(vf ? ['-vf', vf] : []),
    '-fps_mode', 'passthrough',
    '-strict', '-1',
    '-f', 'yuv4mpegpipe', '-pix_fmt', pixFmt, '-',
  ];

  const { aborted } = await streamMediaStdout('ffmpeg', args, chunk => {
    let pos = 0;
    while (pos < chunk.length) {
      if (state === 'header') {
        const { line, nextPos } = takeLine(chunk, pos);
        pos = nextPos;
        if (line === null) break;
        ({ width, height } = parseY4mHeader(line, chromaPattern, planes));
        frameBytes = width * height * planes;
        headerParsed = true;
        if (onHeader && onHeader({ width, height, frameBytes }) === false) return false;
        state = 'frame-hdr';
      } else if (state === 'frame-hdr') {
        const { line, nextPos } = takeLine(chunk, pos);
        pos = nextPos;
        if (line === null) break;
        if (!/^FRAME(?:\s|$)/.test(line)) throw new Error('无效 Y4M 帧头');
        offset = 0;
        currentBuf = onData ? null : (getTarget ? getTarget(frameIndex, frameBytes) : new Uint8Array(frameBytes));
        state = 'frame-data';
      } else {
        const need = frameBytes - offset;
        const take = Math.min(need, chunk.length - pos);
        if (onData) {
          onData(frameIndex, offset, chunk, pos, take);
        } else if (currentBuf) {
          currentBuf.set(chunk.subarray(pos, pos + take), offset);
        }
        offset += take;
        pos += take;
        if (offset === frameBytes) {
          if (onFrame && onFrame({ frame: frameIndex, width, height, data: currentBuf }) === false) return false;
          currentBuf = null;
          frameIndex++;
          offset = 0;
          state = 'frame-hdr';
        }
      }
    }
    return true;
  }, { env: spawnEnv });

  if (!aborted && (!headerParsed || state !== 'frame-hdr' || lineLen > 0 || frameIndex === 0)) {
    throw new Error('缺少视频帧量测');
  }
  return { width, height, decoded: frameIndex, aborted };
}
