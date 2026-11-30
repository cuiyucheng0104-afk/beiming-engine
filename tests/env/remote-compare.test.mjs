import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { compareRuns } from '../../tools/remote/lib/compare.mjs';

const CLI = fileURLToPath(new URL('../../tools/remote/cli.mjs', import.meta.url));
const SHA = 'a'.repeat(40);
const LOGICAL = 'delivery/master.mp4';
const digest = value => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'beiming-compare-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  function run(label, data, { customRoot = false } = {}) {
    const runId = `20261127-120000-aaaaaaa-${label === 'left' ? '1111' : '2222'}`;
    const recordPath = join(base, `${label}.json`);
    const root = customRoot ? join(base, `${label}-artifacts`) : join(base, runId);
    const file = join(root, LOGICAL);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
    const artifact = { path: LOGICAL, sha256: digest(data), size: Buffer.byteLength(data) };
    const record = {
      schemaVersion: 1, runId, sha: SHA, command: ['node', 'job.mjs', 'private argumento'], exitCode: 0,
      error: null, machine: { hostname: `${label}.private`, platform: label === 'left' ? 'darwin' : 'linux', arch: 'x64' },
      machineProfile: `private-${label}`, transport: 'ssh', files: [artifact],
      fetched: [{ ...artifact, kind: 'remote-output', path: file.replaceAll('\\', '/') }], fetchProblems: [],
      envelope: { ok: true, exitCode: 0, outputs: [{ path: LOGICAL, kind: 'master' }] },
    };
    function save() { writeFileSync(recordPath, JSON.stringify(record)); }
    save();
    return { record, recordPath, root, file, save };
  }
  return { run };
}

const code = value => error => error.code === value;

test('两份成功运行同提交同作业，复算后严格通过，CLI 不回显私有字段', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc', { customRoot: true });
  const result = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--right-root', right.root, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const j = JSON.parse(result.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.comparison.byteIdentical, true);
  assert.deepEqual(j.comparison.artifacts.map(a => [a.path, a.kind]), [[LOGICAL, 'master']]);
  assert.doesNotMatch(result.stdout, /private|beiming-compare/);
});

test('清单模式要显式开启并列出真实内容差异，严格模式返回不一致', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'different length');
  const strict = compareRuns(left.recordPath, right.recordPath);
  assert.equal(strict.ok, false);
  const inventory = compareRuns(left.recordPath, right.recordPath, { mode: 'inventory' });
  assert.equal(inventory.ok, true);
  assert.equal(inventory.byteIdentical, false);
  assert.deepEqual(inventory.contentDifferences, [LOGICAL]);
  assert.notEqual(inventory.artifacts[0].left.sha256, inventory.artifacts[0].right.sha256);
  const result = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 4);
  assert.deepEqual(JSON.parse(result.stdout).comparison.contentDifferences, [LOGICAL]);
});

test('拒绝提交、argv 或主机身份不同于成对验收要求', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  const originalId = right.record.runId;
  for (const [field, wrong, expected] of [
    ['sha', 'b'.repeat(40), 'remote.different-commit'],
    ['command', ['node', 'other.mjs'], 'remote.different-command'],
    ['machine', { ...right.record.machine, hostname: 'LEFT.PRIVATE.' }, 'remote.same-host'],
  ]) {
    const previous = right.record[field];
    right.record[field] = wrong;
    if (field === 'sha') right.record.runId = originalId.replace('aaaaaaa', 'bbbbbbb');
    right.save();
    assert.throws(() => compareRuns(left.recordPath, right.recordPath, { rightRoot: right.root }), code(expected));
    right.record[field] = previous;
    right.record.runId = originalId;
    right.save();
  }
});

test('拒绝失败、空清单、缺取回项和磁盘内容改变', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  for (const [field, wrong] of [['exitCode', 1], ['files', []], ['fetched', []], ['fetchProblems', ['failed']]]) {
    const previous = right.record[field];
    right.record[field] = wrong;
    right.save();
    assert.throws(() => compareRuns(left.recordPath, right.recordPath), code('remote.invalid-run'));
    right.record[field] = previous;
    right.save();
  }
  writeFileSync(right.file, 'abd');
  assert.throws(() => compareRuns(left.recordPath, right.recordPath), code('remote.artifact-integrity'));
  rmSync(right.file);
  assert.throws(() => compareRuns(left.recordPath, right.recordPath), code('remote.artifact-integrity'));
});

test('可读的两份清单也可缺件或类不符，清单模式仍失败', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  right.record.envelope.outputs[0].kind = 'web';
  right.save();
  const kinds = compareRuns(left.recordPath, right.recordPath, { mode: 'inventory' });
  assert.equal(kinds.ok, false);
  assert.deepEqual(kinds.kindDifferences, [LOGICAL]);
  const extra = 'report.json';
  const report = join(right.root, extra);
  writeFileSync(report, '{}');
  right.record.envelope.outputs[0].kind = 'master';
  right.record.files.push({ path: extra, size: 2, sha256: digest('{}') });
  right.record.fetched.push({ path: report.replaceAll('\\', '/'), size: 2, sha256: digest('{}'), kind: 'remote-output' });
  right.save();
  const missing = compareRuns(left.recordPath, right.recordPath, { mode: 'inventory' });
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.onlyRight, [extra]);
});

test('拒绝重复路径、大小写冲突、越界与绝对路径和重复输出', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  const raw = readFileSync(right.recordPath);
  for (const transform of [
    r => r.files.push(r.files[0]),
    r => r.files.push({ ...r.files[0], path: LOGICAL.toUpperCase() }),
    r => { r.files[0].path = '../outside'; },
    r => { r.files[0].path = 'delivery/../outside'; },
    r => { r.files[0].path = ['C:', 'outside'].join('/'); },
    r => { r.files[0].path = '/outside'; },
    r => { r.files[0].path = 'delivery\\outside'; },
    r => { r.fetched[0].path = 'delivery/../delivery/master.mp4'; },
    r => r.envelope.outputs.push(r.envelope.outputs[0]),
    r => { r.envelope.outputs[0].path = 'bad.mp4'; },
    r => { r.envelope.outputs[0].sha256 = digest('tamper'); },
  ]) {
    const invalid = JSON.parse(raw);
    transform(invalid);
    writeFileSync(right.recordPath, JSON.stringify(invalid));
    assert.throws(() => compareRuns(left.recordPath, right.recordPath), code('remote.invalid-run'));
  }
});

test('拒绝符号链接产物', { skip: process.platform === 'win32' && 'Windows 创建文件符号链接需要特权' }, t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  rmSync(right.file);
  symlinkSync(left.file, right.file);
  assert.throws(() => compareRuns(left.recordPath, right.recordPath), code('remote.artifact-integrity'));
});

const HAS_FFMPEG = ['ffmpeg', 'ffprobe'].every(bin => spawnSync(bin, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0);
const NEED_FFMPEG = { skip: !HAS_FFMPEG && '环境缺少 ffmpeg / ffprobe' };

function runFfmpeg(args) {
  const r = spawnSync('ffmpeg', ['-y', '-v', 'error', ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `ffmpeg 失败：${r.stderr}`);
}

function mediaFixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'beiming-compare-tol-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  function buildRun(label, items) {
    const runId = `20261130-120000-aaaaaaa-${label === 'left' ? '3333' : '4444'}`;
    const recordPath = join(base, `${label}.json`);
    const root = join(base, runId);
    const files = [];
    const fetched = [];
    const outputs = [];
    for (const item of items) {
      const target = join(root, ...item.path.split('/'));
      mkdirSync(dirname(target), { recursive: true });
      item.write(target);
      const buf = readFileSync(target);
      const entry = { path: item.path, sha256: digest(buf), size: buf.length };
      files.push(entry);
      fetched.push({ ...entry, kind: 'remote-output', path: target.replaceAll('\\', '/') });
      if (item.kind) outputs.push({ path: item.path, kind: item.kind, sha256: entry.sha256 });
    }
    const record = {
      schemaVersion: 1, runId, sha: SHA, command: ['node', 'render.mjs', 'private-secret-arg'], exitCode: 0,
      error: null, machine: { hostname: `${label}.private-host`, platform: label === 'left' ? 'darwin' : 'linux', arch: 'x64' },
      machineProfile: `private-profile-${label}`, transport: 'ssh', files, fetched, fetchProblems: [],
      envelope: { ok: true, exitCode: 0, outputs },
    };
    writeFileSync(recordPath, JSON.stringify(record));
    return { recordPath, root, record };
  }
  return { base, buildRun };
}

test('tolerance 模式：同源 H.264/AAC（crf 18 对 crf 20）严格模式 exit 4，容差模式 exit 0 且无私有泄露', NEED_FFMPEG, t => {
  const f = mediaFixture(t);
  const left = f.buildRun('left', [
    {
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
        '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    },
    {
      path: 'delivery/meta.json',
      kind: 'meta',
      write: out => writeFileSync(out, '{"frames":24}\n'),
    },
  ]);
  const right = f.buildRun('right', [
    {
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20',
        '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    },
    {
      path: 'delivery/meta.json',
      kind: 'meta',
      write: out => writeFileSync(out, '{"frames":24}\n'),
    },
  ]);

  // 严格模式必判字节不一致（exit 4）
  const strict = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--json'], { encoding: 'utf8' });
  assert.equal(strict.status, 4);
  assert.deepEqual(JSON.parse(strict.stdout).comparison.contentDifferences, [LOGICAL]);

  // 容差模式默认阈值通过（exit 0）
  const tol = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], { encoding: 'utf8' });
  assert.equal(tol.status, 0, tol.stderr || tol.stdout);
  const j = JSON.parse(tol.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.comparison.mode, 'tolerance');
  assert.equal(j.comparison.byteIdentical, false);
  assert.equal(j.comparison.toleranceMatches, true);
  assert.deepEqual(j.comparison.toleranceFailures, []);
  const videoItem = j.comparison.artifacts.find(a => a.path === LOGICAL);
  const metaItem = j.comparison.artifacts.find(a => a.path === 'delivery/meta.json');
  assert.equal(videoItem.status, 'within-tolerance');
  assert.equal(metaItem.status, 'identical');
  assert.ok(videoItem.tolerance.psnr.averageDb === 'inf' || videoItem.tolerance.psnr.averageDb >= 40);
  assert.ok(videoItem.tolerance.loudness.deltaLufs <= 0.5);
  assert.ok(videoItem.tolerance.loudness.deltaTruePeakDb <= 0.5);
  assert.doesNotMatch(tol.stdout, /private|beiming-compare-tol/);

  // 抬高 --min-psnr 到 90 dB 时必判失败（exit 4）且仍不泄露私有字段
  const tight = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--min-psnr', '90', '--json'], { encoding: 'utf8' });
  assert.equal(tight.status, 4);
  const jt = JSON.parse(tight.stdout);
  assert.equal(jt.ok, false);
  assert.equal(jt.comparison.toleranceMatches, false);
  assert.ok(jt.comparison.toleranceFailures.some(x => x.path === LOGICAL && x.reasons.some(r => r.code === 'video-psnr-below-threshold')));
  assert.doesNotMatch(tight.stdout, /private|beiming-compare-tol/);
});

test('tolerance 模式：拦截画面变异、分辨率不符、响度超差与非媒体字节差异', NEED_FFMPEG, t => {
  // 1) 画面颜色完全不同（PSNR << 40 dB）
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:size=160x90:rate=24:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]),
    }]);
    const right = f.buildRun('right', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'color=c=blue:size=160x90:rate=24:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]),
    }]);
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 4);
    const j = JSON.parse(r.stdout);
    assert.ok(j.comparison.toleranceFailures.some(x => x.path === LOGICAL && x.reasons.some(m => m.code === 'video-psnr-below-threshold')));
    assert.doesNotMatch(r.stdout, /private|beiming-compare-tol/);
  }

  // 2) 分辨率不同
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]),
    }]);
    const right = f.buildRun('right', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=24:duration=0.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]),
    }]);
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 4);
    const j = JSON.parse(r.stdout);
    assert.ok(j.comparison.toleranceFailures.some(x => x.path === LOGICAL && x.reasons.some(m => m.code === 'video-resolution-mismatch')));
  }

  // 3) 仅音频文件（.wav）响度容差通过与超差拦截
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: 'delivery/mix.wav',
      kind: 'audio',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-af', 'volume=-14dB', out]),
    }]);
    const rightSame = f.buildRun('right', [{
      path: 'delivery/mix.wav',
      kind: 'audio',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-af', 'volume=-14.2dB', out]),
    }]);
    const pass = compareRuns(left.recordPath, rightSame.recordPath, { mode: 'tolerance' });
    assert.equal(pass.ok, true);
    assert.equal(pass.artifacts[0].status, 'within-tolerance');

    const rightLoud = f.buildRun('right', [{
      path: 'delivery/mix.wav',
      kind: 'audio',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1', '-af', 'volume=-20dB', out]),
    }]);
    const fail = compareRuns(left.recordPath, rightLoud.recordPath, { mode: 'tolerance' });
    assert.equal(fail.ok, false);
    assert.ok(fail.toleranceFailures.some(x => x.path === 'delivery/mix.wav' && x.reasons.some(m => m.code === 'audio-loudness-diff')));
  }

  // 4) 图像（.png）PSNR=inf（仅元数据/压缩字节不同）通过；色块突变失败
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: 'delivery/still.png',
      kind: 'still',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=128x72:duration=0.1', '-frames:v', '1', '-compression_level', '1', out]),
    }]);
    const rightInf = f.buildRun('right', [{
      path: 'delivery/still.png',
      kind: 'still',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=128x72:duration=0.1', '-frames:v', '1', '-compression_level', '9', out]),
    }]);
    const infRes = compareRuns(left.recordPath, rightInf.recordPath, { mode: 'tolerance' });
    assert.equal(infRes.ok, true);
    assert.equal(infRes.byteIdentical, false);
    assert.equal(infRes.artifacts[0].status, 'within-tolerance');
    assert.equal(infRes.artifacts[0].tolerance.psnr.averageDb, 'inf');
    assert.equal(infRes.artifacts[0].tolerance.psnr.infinite, true);

    const rightMut = f.buildRun('right', [{
      path: 'delivery/still.png',
      kind: 'still',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'color=c=green:size=128x72:duration=0.1', '-frames:v', '1', out]),
    }]);
    const mutRes = compareRuns(left.recordPath, rightMut.recordPath, { mode: 'tolerance' });
    assert.equal(mutRes.ok, false);
    assert.ok(mutRes.toleranceFailures.some(x => x.path === 'delivery/still.png' && x.reasons.some(m => m.code === 'image-psnr-below-threshold')));
  }

  // 5) 非媒体文件字节不同必判 non-media-diff（exit 4），allowDiffPaths 显式豁免才过
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{ path: 'delivery/report.json', kind: 'report', write: out => writeFileSync(out, '{"v":1}\n') }]);
    const right = f.buildRun('right', [{ path: 'delivery/report.json', kind: 'report', write: out => writeFileSync(out, '{"v":2}\n') }]);
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 4);
    const j = JSON.parse(r.stdout);
    assert.ok(j.comparison.toleranceFailures.some(x => x.path === 'delivery/report.json' && x.reasons.some(m => m.code === 'non-media-diff')));

    const allowed = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance', allowDiffPaths: ['delivery/report.json'] });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.artifacts[0].status, 'allowed-diff');
  }

  // 6) 视频音轨响度偏移 + 色彩标签不一致 + 时长超差均拦截；缺失 ffprobe 时退出 3
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-af', 'volume=-14dB', '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    }]);
    const right = f.buildRun('right', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-colorspace', 'bt470bg', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
        '-af', 'volume=-20dB', '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    }]);
    const res = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(res.ok, false);
    const codes = res.toleranceFailures[0].reasons.map(r => r.code);
    assert.ok(codes.includes('video-color-mismatch'));
    assert.ok(codes.includes('audio-loudness-diff'));

    const missingTool = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, FFPROBE: join(f.base, 'no-such-ffprobe') },
    });
    assert.equal(missingTool.status, 3);
    assert.equal(JSON.parse(missingTool.stdout).error.code, 'remote.ffmpeg-missing');
    assert.doesNotMatch(missingTool.stdout, /private|beiming-compare-tol/);
  }
});

test('tolerance 模式 CLI 参数校验：非 tolerance 模式拒绝容差阈值参数，非法数值 exit 2', t => {
  const f = fixture(t);
  const left = f.run('left', 'abc'), right = f.run('right', 'abc');
  for (const extra of [
    ['--min-psnr', '40'],
    ['--mode', 'strict', '--min-psnr', '40'],
    ['--mode', 'inventory', '--min-psnr', '40'],
    ['--mode', 'tolerance', '--min-psnr', '-1'],
    ['--mode', 'tolerance', '--min-psnr', 'Infinity'],
    ['--mode', 'tolerance', '--max-lufs-diff', 'nope'],
    ['--mode', 'tolerance', '--max-peak-diff', ''],
    ['--mode', 'tolerance', '--max-duration-diff', 'NaN'],
  ]) {
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, ...extra, '--json'], { encoding: 'utf8' });
    assert.equal(r.status, 2, `期望 exit 2，实际 ${r.status}：${extra.join(' ')}`);
  }

  // 稀疏 allowDiffPaths 必须报用法错误
  const sparse = new Array(2);
  sparse[0] = 'delivery/master.mp4';
  assert.throws(() => compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance', allowDiffPaths: sparse }), { exitCode: 2 });
});

test('Phase 4 媒体容差强化：RGBA->RGB24 掉透明、音轨截断、缺音轨、多轨数差异、大写扩展名、静音 -inf 与 30000/1001 帧率', NEED_FFMPEG, t => {
  // 1) RGBA vs RGB24 PNG 掉透明通道（虽然 RGB PSNR=inf，pix_fmt 不同必判失败）
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: 'delivery/OVERLAY.PNG',
      kind: 'still',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red@0.5:size=64x64:duration=0.1', '-frames:v', '1', '-pix_fmt', 'rgba', out]),
    }]);
    const right = f.buildRun('right', [{
      path: 'delivery/OVERLAY.PNG',
      kind: 'still',
      write: out => runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:size=64x64:duration=0.1', '-frames:v', '1', '-pix_fmt', 'rgb24', out]),
    }]);
    const res = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(res.ok, false);
    assert.ok(res.toleranceFailures[0].reasons.some(r => r.code === 'image-pixfmt-mismatch'));
  }

  // 2) 1 秒视频内音轨被截断到 0.4 秒：容器时长同为 1s 但音轨时长不符，必拦截
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: 'delivery/MASTER.MP4',
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    }]);
    const right = f.buildRun('right', [{
      path: 'delivery/MASTER.MP4',
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.4',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-c:a', 'aac', '-b:a', '192k', out,
      ]),
    }]);
    const res = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(res.ok, false);
    assert.ok(res.toleranceFailures[0].reasons.some(r => r.code === 'audio-duration-diff'));
  }

  // 3) 丢音轨（有音轨对无音轨）必拦截
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=0.5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
      ]),
    }]);
    const right = f.buildRun('right', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=0.5',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out,
      ]),
    }]);
    const res = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(res.ok, false);
    assert.ok(res.toleranceFailures[0].reasons.some(r => r.code === 'audio-presence-mismatch'));
  }

  // 4) 丢失第二条音轨（双音轨对单音轨）必拦截
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=0.5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
        '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000:duration=0.5',
        '-map', '0:v:0', '-map', '1:a:0', '-map', '2:a:0',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
      ]),
    }]);
    const right = f.buildRun('right', [{
      path: LOGICAL,
      kind: 'master',
      write: out => runFfmpeg([
        '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=24:duration=0.5',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5',
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', out,
      ]),
    }]);
    const res = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(res.ok, false);
    assert.ok(res.toleranceFailures[0].reasons.some(r => r.code === 'audio-stream-count-mismatch'));
  }

  // 5) 静音 -inf 音轨 + 30000/1001 帧率 + 大写 .WAV：双静音通过，静音对有声失败
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [
      {
        path: LOGICAL,
        kind: 'master',
        write: out => runFfmpeg([
          '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=30000/1001:duration=1',
          '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
          '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-c:a', 'aac', out,
        ]),
      },
      {
        path: 'delivery/SILENT.WAV',
        kind: 'audio',
        write: out => runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.5', '-metadata', 'comment=a', out]),
      },
    ]);
    const right = f.buildRun('right', [
      {
        path: LOGICAL,
        kind: 'master',
        write: out => runFfmpeg([
          '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=30000/1001:duration=1',
          '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
          '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-c:a', 'aac', out,
        ]),
      },
      {
        path: 'delivery/SILENT.WAV',
        kind: 'audio',
        write: out => runFfmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.5', '-metadata', 'comment=b', out]),
      },
    ]);
    const pass = compareRuns(left.recordPath, right.recordPath, { mode: 'tolerance' });
    assert.equal(pass.ok, true, JSON.stringify(pass.toleranceFailures));
    const wavItem = pass.artifacts.find(a => a.path === 'delivery/SILENT.WAV');
    assert.equal(wavItem.tolerance.loudness.leftTruePeakDb, '-inf');
    assert.equal(wavItem.tolerance.loudness.deltaTruePeakDb, 0);

    // 一侧静音、一侧有声必拦截
    const rightAudible = f.buildRun('right', [
      {
        path: LOGICAL,
        kind: 'master',
        write: out => runFfmpeg([
          '-f', 'lavfi', '-i', 'smptebars=size=160x90:rate=30000/1001:duration=1',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=1',
          '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-c:a', 'aac', out,
        ]),
      },
      {
        path: 'delivery/SILENT.WAV',
        kind: 'audio',
        write: out => runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=0.5', out]),
      },
    ]);
    const failSilent = compareRuns(left.recordPath, rightAudible.recordPath, { mode: 'tolerance' });
    assert.equal(failSilent.ok, false);
    assert.ok(failSilent.toleranceFailures.some(x => x.path === 'delivery/SILENT.WAV' && x.reasons.some(m => m.code === 'audio-peak-diff')));
  }

  // 6) TOCTOU 竞态：readRun 完成后、容差检查前文件被删除，必须报 remote.artifact-integrity（exit 4）且不泄露本机路径
  if (process.platform !== 'win32') {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [
      { path: 'delivery/01.png', kind: 'still', write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=64x64:duration=0.1', '-frames:v', '1', '-compression_level', '1', out]) },
      { path: 'delivery/02.png', kind: 'still', write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=64x64:duration=0.1', '-frames:v', '1', '-compression_level', '1', out]) },
    ]);
    const right = f.buildRun('right', [
      { path: 'delivery/01.png', kind: 'still', write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=64x64:duration=0.1', '-frames:v', '1', '-compression_level', '9', out]) },
      { path: 'delivery/02.png', kind: 'still', write: out => runFfmpeg(['-f', 'lavfi', '-i', 'smptebars=size=64x64:duration=0.1', '-frames:v', '1', '-compression_level', '9', out]) },
    ]);
    const killerProbe = join(f.base, 'killer-ffprobe.sh');
    const secondFile = join(right.root, 'delivery', '02.png');
    writeFileSync(killerProbe, `#!/bin/sh\nrm -f "${secondFile}"\nexec ffprobe "$@"\n`, { mode: 0o755 });
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, FFPROBE: killerProbe },
    });
    assert.equal(r.status, 4);
    assert.equal(JSON.parse(r.stdout).error.code, 'remote.artifact-integrity');
    assert.doesNotMatch(r.stdout, /private|beiming-compare-tol/);
  }

  // 7) CLI 人工摘要：清单不符时不得输出「容差验收通过」
  {
    const f = mediaFixture(t);
    const left = f.buildRun('left', [{ path: 'delivery/a.json', kind: 'meta', write: out => writeFileSync(out, '{}\n') }]);
    const right = f.buildRun('right', [
      { path: 'delivery/a.json', kind: 'meta', write: out => writeFileSync(out, '{}\n') },
      { path: 'delivery/extra.json', kind: 'meta', write: out => writeFileSync(out, '{}\n') },
    ]);
    const r = spawnSync(process.execPath, [CLI, 'compare', left.recordPath, right.recordPath, '--mode', 'tolerance'], { encoding: 'utf8' });
    assert.equal(r.status, 4);
    assert.doesNotMatch(r.stdout, /容差验收通过/);
    assert.match(r.stdout, /容差验收未通过/);
  }
});
