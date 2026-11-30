// 合成各段共用的底层：错误类、起外部程序（带超时、长滤镜图落盘）、滤镜值转义。只依赖 node 与 ffmpeg 路径，不引用 stitch 或 lut，免得两边互相引用。
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FFMPEG, FFPROBE } from './ffmpeg-bins.mjs';

export class CompError extends Error {
  constructor(code, message, hint = '') {
    super(message);
    this.name = 'CompError';
    this.code = code;
    this.hint = hint;
  }

  static toolTimeout(what, timeoutMs) {
    return new CompError('timeout.ffmpeg', `${what}：超过 ${timeoutMs} 毫秒没有结束，已终止`);
  }

  static toolUnavailable(bin, error, what = bin) {
    return new CompError('env.ffmpeg-missing', `${what}：无法运行 ${bin}（${error.code ?? error.message}）`, '装 FFmpeg ≥ 7，或设 FFMPEG / FFPROBE 为完整路径');
  }
}

export const bad = (message, hint = '') => new CompError('usage.bad-argument', message, hint);

export const tools = () => ({ ffmpeg: FFMPEG(), ffprobe: FFPROBE() });

const DEFAULT_TIMEOUT_MS = 600000;

// 滤镜图长过这个数就写进文件、用 -/filter_complex 交给 ffmpeg（FFmpeg ≥ 7）：多镜头的算子链会超过 Windows 整条命令行 32767 字符、Linux 单个参数 128 KiB 的上限
const FILTER_INLINE_MAX = 8192;

/** 参数里过长的 -filter_complex 换成文件。返回 { args, cleanup }；没换时 cleanup 什么都不做 */
export function spillFilter(args) {
  const i = args.indexOf('-filter_complex');
  if (i < 0 || i + 1 >= args.length) return { args, cleanup() {} };
  const text = String(args[i + 1]);
  if (text.length <= FILTER_INLINE_MAX) return { args, cleanup() {} };
  const dir = mkdtempSync(join(tmpdir(), 'beiming-filter-'));
  const file = join(dir, 'graph.txt');
  try {
    writeFileSync(file, text);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { args: [...args.slice(0, i), '-/filter_complex', file, ...args.slice(i + 2)], cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/**
 * 起一个外部程序：参数数组直传，不经 shell，带超时，Windows 上不弹窗。
 * 返回 { stdout, stderr }（stdout 是 Buffer）；起不来、超时、非零退出都抛 CompError。
 */
export function runTool(bin, args, { cwd, input, timeoutMs = DEFAULT_TIMEOUT_MS, what = bin } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw bad('timeoutMs 必须是有限正整数');
  const spilled = spillFilter(args);
  let r;
  try {
    r = spawnSync(bin, spilled.args, {
      cwd, input, shell: false, windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL',
      maxBuffer: 1 << 30, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    throw CompError.toolUnavailable(String(bin), e, what);
  } finally { spilled.cleanup(); }
  const stderr = r.stderr ? r.stderr.toString('utf8') : '';
  if (r.error?.code === 'ETIMEDOUT') throw CompError.toolTimeout(what, timeoutMs);
  if (r.error?.code === 'ENOBUFS') throw new CompError('failure.ffmpeg', `${what}：${bin} 输出超过缓冲区上限`);
  if (r.error) throw CompError.toolUnavailable(bin, r.error, what);
  if (r.status !== 0) throw new CompError('failure.ffmpeg', `${what}：${bin} 退出码 ${r.status ?? r.signal}：${stderr.trim().split('\n').slice(-3).join(' | ')}`);
  return { stdout: r.stdout ?? Buffer.alloc(0), stderr };
}

/** 滤镜选项值的两级转义（先选项级 \ ' : = 与空白，再滤镜图级 \ ' [ ] , ; 与空白），路径里有空格、冒号、逗号、引号都能原样传给 ffmpeg */
export function escapeFilterValue(value) {
  const level1 = String(value).replace(/[\\':= \t\r\n]/g, (c) => `\\${c}`);
  return level1.replace(/[\\'[\],; \t\r\n]/g, (c) => `\\${c}`);
}
