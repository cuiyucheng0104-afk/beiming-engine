#!/usr/bin/env node
// 测试桩：模拟 P07 tools/qa/cli.mjs 的命令面（附录 C1 退出码、C2 --json 信封），只供 tests/eval/ 使用。
//
//   node cli.mjs <delivery|visual> <成片> --film <film.json> --profile <档位> --json
//   node cli.mjs texts --film <film.json> --profile <档位> [--run-dir <运行目录>] --json
//   node cli.mjs plates [图片…] --film <film.json> --profile <档位> [--run-dir <运行目录>] --json
//
// 行为由环境变量 EVAL_STUB_QA（JSON）控制：{ "<子命令>": "pass" | "fail" | "usage" | "env" | "double" | "crash" }，缺省 pass。
//   delivery 另外用 ffprobe 核对成片与 film.json 的 output（尺寸、帧率、帧数），不符判 fail，口径与真 QA 一致。
//   texts 按真实 QA 契约拒绝多余位置参数，无页面 / offscreen.mjs / work/texts.json 时以 exit 2 报错。
//   double：stdout 先多打一行 JSON（模拟违反 C2 的工具），结论照常。
// 真正的 QA 门由 P07 实现；这里只为让 gates.mjs 的判定逻辑可以离线测试。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const [sub, ...rest] = argv;
const BOOL_OPTS = new Set(['--json', '--help', '-h', '--offscreen', '--no-contrast']);
const opts = {};
const positionals = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (BOOL_OPTS.has(a)) { opts[a] = true; continue; }
  if (a.startsWith('--')) {
    const eq = a.indexOf('=');
    if (eq > 0) opts[a.slice(0, eq)] = a.slice(eq + 1);
    else opts[a] = rest[++i] ?? null;
    continue;
  }
  positionals.push(a);
}
const opt = name => opts[`--${name}`] ?? null;
const modes = JSON.parse(process.env.EVAL_STUB_QA || '{}');
const mode = modes[sub] ?? 'pass';
const envelope = (ok, exitCode, checks, error = null) => ({
  schemaVersion: 1, ok, exitCode, command: `qa ${sub}`, error, outputs: [], runJson: null, warnings: [],
  result: checks ? { checks } : null,
});
const emit = (value, code) => { process.stdout.write(JSON.stringify(value) + '\n'); process.exit(code); };

if (argv.includes('--help')) {
  process.stdout.write('测试桩：qa <delivery|visual> <成片> | texts | plates [图片…] --film <film.json> --profile <档位> --json\n');
  process.exit(0);
}
if (!['delivery', 'visual', 'texts', 'plates'].includes(sub)) emit(envelope(false, 2, null, { code: 'usage.unknown-command', message: `未知子命令 ${sub}`, hint: null }), 2);
if (mode === 'usage') emit(envelope(false, 2, null, { code: 'usage.bad-value', message: '未知参数 --film', hint: '加 --help 查看用法' }), 2);
if (mode === 'env') emit(envelope(false, 3, null, { code: 'ffmpeg-missing', message: '找不到 ffprobe', hint: '安装 FFmpeg ≥ 7' }), 3);
if (mode === 'crash') { process.stderr.write('Error: 桩模拟的内部错误\n'); process.exit(1); }

const file = positionals[0] ?? null;
if (sub === 'texts') {
  if (positionals.length > 0) {
    emit(envelope(false, 2, null, { code: 'usage.extra-argument', message: `多余的参数：${positionals.join(' ')}`, hint: '用 --help 查看用法' }), 2);
  }
  const filmOpt = opt('film');
  if (filmOpt && !fs.existsSync(filmOpt)) {
    emit(envelope(false, 2, null, { code: 'usage.no-file', message: `找不到作品描述：${filmOpt}`, hint: null }), 2);
  }
  const filmDir = filmOpt ? (fs.statSync(filmOpt).isDirectory() ? filmOpt : path.dirname(filmOpt)) : null;
  const pageDir = opt('page') ? path.resolve(opt('page')) : filmDir;
  const runDir = opt('run-dir') ? path.resolve(opt('run-dir')) : null;
  const hasPage = Boolean(pageDir && fs.existsSync(path.join(pageDir, 'index.html')));
  const hasOff = Boolean(pageDir && fs.existsSync(path.join(pageDir, 'offscreen.mjs')));
  const hasTexts = Boolean(
    (opt('texts') && fs.existsSync(opt('texts')))
    || (runDir && fs.existsSync(path.join(runDir, 'work', 'texts.json')))
    || (filmDir && fs.existsSync(path.join(filmDir, 'work', 'texts.json'))),
  );
  if (!hasPage && !hasOff && !hasTexts) {
    emit(envelope(false, 2, null, {
      code: 'usage.bad-value',
      message: '没有可打开的作品页面、offscreen.mjs 或 work/texts.json（B 路线原生片没有页面；页面型或离屏作品用 --page 或 --film 指定）',
      hint: null,
    }), 2);
  }
} else if (sub === 'plates') {
  for (const img of positionals) {
    if (!fs.existsSync(img)) emit(envelope(false, 2, null, { code: 'usage.no-file', message: `找不到图片：${img}`, hint: null }), 2);
  }
} else {
  if (positionals.length > 1) emit(envelope(false, 2, null, { code: 'usage.extra-argument', message: `多余的参数：${positionals.slice(1).join(' ')}`, hint: null }), 2);
  if (!file || !fs.existsSync(file)) emit(envelope(false, 2, null, { code: 'usage.no-file', message: `成片不存在：${file}`, hint: null }), 2);
}

const checks = [];
if (sub === 'delivery') {
  const film = JSON.parse(fs.readFileSync(opt('film'), 'utf8'));
  const probe = spawnSync('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,nb_read_packets', '-of', 'json', file], { encoding: 'utf8' });
  if (probe.status !== 0) emit(envelope(false, 3, null, { code: 'ffprobe-failed', message: 'ffprobe 失败', hint: null }), 3);
  const s = JSON.parse(probe.stdout).streams[0];
  const [n, d] = String(s.r_frame_rate).split('/').map(Number);
  const o = film.output ?? {};
  checks.push({ id: 'delivery.size', status: s.width === o.width && s.height === o.height ? 'pass' : 'fail', value: `${s.width}x${s.height}`, expected: `${o.width}x${o.height}` });
  checks.push({ id: 'delivery.fps', status: n / (d || 1) === o.fps ? 'pass' : 'fail', value: n / (d || 1), expected: o.fps });
  checks.push({ id: 'delivery.frames', status: Number(s.nb_read_packets) === o.frameCount ? 'pass' : 'fail', value: Number(s.nb_read_packets), expected: o.frameCount });
  if (mode === 'fail') checks.push({ id: 'delivery.loudness', status: 'fail', value: -20.1, expected: '-14±1 LUFS' });
} else {
  checks.push({ id: `${sub}.stub`, status: mode === 'fail' ? 'fail' : 'pass' });
}
const ok = checks.every(c => c.status !== 'fail');
if (mode === 'double') process.stdout.write(JSON.stringify({ progress: 1 }) + '\n');
emit(envelope(ok, ok ? 0 : 4, checks, ok ? null : { code: 'qa-failed', message: 'QA 硬门不通过', hint: '按报告逐项修正' }), ok ? 0 : 4);
