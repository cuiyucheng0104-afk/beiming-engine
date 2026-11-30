// 交付路径脱敏、Windows 已有空目录发布与截断媒体解析的回归测试。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { eventsTable } from '../kernel/eval/index.mjs';
import * as deliverMod from './deliver.mjs';
import { CompError, PIECES, deliver, escapeFilterValue, isFaststart, runTool, tools, topLevelBoxes } from './index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const MINIMAL_FILM = JSON.parse(readFileSync(join(HERE, '../kernel/contracts/film/examples/minimal.json'), 'utf8'));
const LOCK_MIN = JSON.parse(readFileSync(join(HERE, '../kernel/contracts/lock/examples/minimal.json'), 'utf8'));

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const isCompError = (code) => (err) => err instanceof CompError && err.code === code;

let HAS_FFMPEG = false;
try {
  const bin = tools();
  HAS_FFMPEG = spawnSync(bin.ffmpeg, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }).status === 0
    && spawnSync(bin.ffprobe, ['-version'], { stdio: 'ignore', windowsHide: true, timeout: 15000 }).status === 0;
} catch { HAS_FFMPEG = false; }
const NEED_FFMPEG = { skip: !HAS_FFMPEG && '环境缺少 ffmpeg / ffprobe' };

function makeTempDir(t, prefix = 'comp-deliver-fix-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTinyCube(path) {
  writeFileSync(path, 'LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
}

function makeSolidFrames(dir, count, { ext = 'png', color = 'gray', size = [32, 16] } = {}) {
  mkdirSync(dir, { recursive: true });
  const pattern = join(dir, `f.%04d.${ext}`);
  const outArgs = ext === 'exr'
    ? ['-vf', "format=gbrpf32le,geq=r='0.25':g='0.25':b='0.25'", '-c:v', 'exr', '-format', 'half', '-compression', 'zip16']
    : ['-pix_fmt', 'rgba'];
  runTool(tools().ffmpeg, [
    '-hide_banner', '-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${size[0]}x${size[1]}:r=24`,
    '-frames:v', String(count), ...outArgs, '-start_number', '0', pattern,
  ], { what: '生成测试帧序列' });
  return pattern;
}

function makeBaseFilm({ colorRef = 'display', framesCount = 4, contact = false } = {}) {
  const film = structuredClone(MINIMAL_FILM);
  film.output = { size: [32, 16], fps: '24/1', frames: framesCount };
  film.shots = [{ ...film.shots[0], id: 's01', in: 0, out: framesCount, colorRef }];
  delete film.audio;
  film.events = [];
  film.delivery = { master: 'h264-crf14-bt709', web: false, contact };
  const lock = structuredClone(LOCK_MIN);
  return { film, lock, events: eventsTable(film) };
}

describe('交付记录路径脱敏与跨目录确定性', () => {
  test('带 overlay.pattern 在两目录交付时 run.json 与 report.json 逐位一致且不泄漏本机路径', NEED_FFMPEG, (t) => {
    const root = makeTempDir(t);
    const { film, lock, events } = makeBaseFilm({ colorRef: 'display', framesCount: 4 });
    const dirA = join(root, 'workspace-alpha');
    const dirB = join(root, 'workspace-beta');

    const runOne = (baseDir) => {
      const basePattern = makeSolidFrames(join(baseDir, 'base'), 4, { color: 'gray' });
      const overlayPattern = makeSolidFrames(join(baseDir, 'overlay'), 4, { color: 'white@0.5' });
      return deliver({
        film, events, lock, view: {},
        frames: { s01: { pattern: basePattern, overlay: { pattern: overlayPattern, start: 0, kind: 'png', opacity: 0.75 } } },
        outDir: join(baseDir, 'out'),
      });
    };

    const resA = runOne(dirA);
    const resB = runOne(dirB);
    const runA = readFileSync(join(resA.dir, PIECES.run), 'utf8');
    const runB = readFileSync(join(resB.dir, PIECES.run), 'utf8');
    const reportA = readFileSync(join(resA.dir, PIECES.report), 'utf8');
    const reportB = readFileSync(join(resB.dir, PIECES.report), 'utf8');

    assert.ok(runA.includes('<overlay:s01>'), 'run.json 应使用 <overlay:s01> 占位符');
    assert.ok(!runA.includes('workspace-alpha'), 'run.json 不得泄漏本机目录名');
    assert.ok(!runA.includes(dirA), 'run.json 不得泄漏本机绝对路径');
    assert.equal(runA, runB, '两目录交付的 run.json 必须逐位一致');
    assert.equal(reportA, reportB, '两目录交付的 report.json 必须逐位一致');
  });

  test('带非规范 view.chainDir（含 .. / 尾部斜杠 / 相对路径）在两目录交付时 run.json 逐位一致且不泄漏路径', NEED_FFMPEG, (t) => {
    const root = makeTempDir(t);
    const { film, lock, events } = makeBaseFilm({ colorRef: 'scene', framesCount: 4 });

    const prepareChain = (chainDir) => {
      mkdirSync(chainDir, { recursive: true });
      writeFileSync(
        join(chainDir, '00-ops.json'),
        `${JSON.stringify([{ op: 'matrix', m: [0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1], offset: [0, 0, 0, 0], forward: true }])}\n`,
      );
      writeTinyCube(join(chainDir, '01-id.cube'));
      return ['00-ops.json', '01-id.cube'].map((file) => ({ file, sha256: sha(readFileSync(join(chainDir, file))) }));
    };

    const dirA = join(root, 'chain-alpha');
    const dirB = join(root, 'chain-beta');
    const chainDirA = join(dirA, 'chain');
    const chainDirB = join(dirB, 'chain');
    const chain = prepareChain(chainDirA);
    prepareChain(chainDirB);
    lock.viewChain = { 'agx-mhc': chain };
    lock.view['agx-mhc'] = `sha256:${sha(JSON.stringify(chain))}`;

    const exrA = makeSolidFrames(join(dirA, 'exr'), 4, { ext: 'exr' });
    const exrB = makeSolidFrames(join(dirB, 'exr'), 4, { ext: 'exr' });

    // 非规范路径：包含 nested/.. 与尾部分隔符，以及相对路径形式
    mkdirSync(join(dirA, 'nested'), { recursive: true });
    const nonCanonicalDotDot = `${join(dirA, 'nested', '..', 'chain')}${sep}`;
    const relChainDir = relative(process.cwd(), chainDirA);
    const nonCanonicalRel = relChainDir.startsWith('.') ? relChainDir : `.${sep}${relChainDir}`;

    const resDotDot = deliver({
      film, events, lock,
      frames: { s01: { pattern: exrA } },
      view: { chainDir: nonCanonicalDotDot },
      outDir: join(dirA, 'out-dotdot'),
    });
    const resRel = deliver({
      film, events, lock,
      frames: { s01: { pattern: exrA } },
      view: { chainDir: nonCanonicalRel },
      outDir: join(dirA, 'out-rel'),
    });
    const resB = deliver({
      film, events, lock,
      frames: { s01: { pattern: exrB } },
      view: { chainDir: chainDirB },
      outDir: join(dirB, 'out-b'),
    });

    const runDotDot = readFileSync(join(resDotDot.dir, PIECES.run), 'utf8');
    const runRel = readFileSync(join(resRel.dir, PIECES.run), 'utf8');
    const runB = readFileSync(join(resB.dir, PIECES.run), 'utf8');

    for (const [label, text] of [['dotdot', runDotDot], ['relative', runRel], ['canonical', runB]]) {
      assert.ok(text.includes('<view-chain>/01-id.cube'), `${label} 的 run.json 应规范为 <view-chain>/01-id.cube`);
      assert.ok(!text.includes('chain-alpha') && !text.includes('chain-beta'), `${label} 不得泄漏本机目录名`);
      assert.ok(!text.includes(escapeFilterValue(chainDirA)), `${label} 不得泄漏转义后的本机算子路径`);
    }
    assert.equal(runDotDot, runB, '含 .. 与尾部斜杠的 chainDir 产出的 run.json 必须与规范路径逐位一致');
    assert.equal(runRel, runB, '相对路径形式的 chainDir 产出的 run.json 必须与规范路径逐位一致');
  });
});

describe('已有空目录发布与 Windows EPERM 兜底', () => {
  test('模拟 Windows renameSync 遇已存在空目录抛 EPERM 时安全删空目录并完成发布，非空目录与普通文件不受破坏', (t) => {
    assert.equal(typeof deliverMod.publishDirectory, 'function', 'deliver.mjs 应导出目录发布函数');
    const root = makeTempDir(t);

    // 模拟 Windows MoveFileExW：目标已存在时 renameSync 抛 EPERM，否则走真实 renameSync
    const winRename = (src, dst) => {
      if (existsSync(dst)) {
        const err = new Error(`EPERM: operation not permitted, rename '${src}' -> '${dst}'`);
        err.code = 'EPERM';
        throw err;
      }
      renameSync(src, dst);
    };

    // 1. 预建空目录：先 rmdirSync 再重试 renameSync，成果完整落盘
    const src1 = join(root, 'stage-1');
    const dst1 = join(root, 'empty-dest');
    mkdirSync(src1);
    writeFileSync(join(src1, 'master.mp4'), 'video-bytes');
    mkdirSync(dst1);
    deliverMod.publishDirectory(src1, dst1, { renameSync: winRename, rmdirSync, lstatSync });
    assert.equal(existsSync(src1), false);
    assert.equal(readFileSync(join(dst1, 'master.mp4'), 'utf8'), 'video-bytes');

    // 2. 并发变为非空目录：rmdirSync 拒绝删非空目录，保留并发文件并报 usage.bad-argument
    const src2 = join(root, 'stage-2');
    const dst2 = join(root, 'nonempty-dest');
    mkdirSync(src2);
    writeFileSync(join(src2, 'master.mp4'), 'new-bytes');
    mkdirSync(dst2);
    writeFileSync(join(dst2, 'concurrent.txt'), 'keep-me');
    assert.throws(
      () => deliverMod.publishDirectory(src2, dst2, { renameSync: winRename, rmdirSync, lstatSync }),
      (err) => isCompError('usage.bad-argument')(err) && /交付输出目录已被占用或不是空目录/.test(err.message),
    );
    assert.equal(readFileSync(join(dst2, 'concurrent.txt'), 'utf8'), 'keep-me');
    assert.equal(readFileSync(join(src2, 'master.mp4'), 'utf8'), 'new-bytes');

    // 3. 目标已变成普通文件：不调用 rmdirSync、不删文件，报占用错误
    const src3 = join(root, 'stage-3');
    const dst3 = join(root, 'file-dest');
    mkdirSync(src3);
    writeFileSync(dst3, 'existing-file');
    let rmdirCalled = false;
    assert.throws(
      () => deliverMod.publishDirectory(src3, dst3, {
        renameSync: winRename,
        rmdirSync: () => { rmdirCalled = true; },
        lstatSync,
      }),
      (err) => isCompError('usage.bad-argument')(err) && /交付输出目录已被占用或不是空目录/.test(err.message),
    );
    assert.equal(rmdirCalled, false, '目标不是目录时不得调用 rmdirSync');
    assert.equal(readFileSync(dst3, 'utf8'), 'existing-file');

    // 4. 目标不存在但 renameSync 抛真实 EPERM（如父目录权限不足）：不调用 rmdirSync，原样抛出 EPERM
    const realEperm = Object.assign(new Error('EPERM: parent denied'), { code: 'EPERM' });
    rmdirCalled = false;
    assert.throws(
      () => deliverMod.publishDirectory(join(root, 'stage-4'), join(root, 'absent-dest'), {
        renameSync: () => { throw realEperm; },
        rmdirSync: () => { rmdirCalled = true; },
        lstatSync,
      }),
      (err) => err === realEperm,
    );
    assert.equal(rmdirCalled, false);
  });

  test('Windows 上向预建空目录调用 deliver() 成功落盘且不触发清理', {
    skip: process.platform !== 'win32'
      ? '非 Windows 平台（当前 macOS/POSIX 的 renameSync 可直接覆盖空目录，无法复现 Windows EPERM 行为）'
      : (!HAS_FFMPEG && '环境缺少 ffmpeg / ffprobe'),
  }, (t) => {
    const root = makeTempDir(t);
    const { film, lock, events } = makeBaseFilm({ colorRef: 'display', framesCount: 4 });
    const pattern = makeSolidFrames(join(root, 'frames'), 4);
    const outDir = join(root, 'precreated-empty');
    mkdirSync(outDir);
    const res = deliver({ film, events, lock, frames: { s01: { pattern } }, view: {}, outDir });
    assert.ok(existsSync(join(res.dir, PIECES.master)));
    assert.ok(existsSync(join(res.dir, PIECES.report)));
  });
});

describe('截断媒体输入防越界崩溃', () => {
  test('topLevelBoxes 与 isFaststart 遇到截断 64 位扩展盒或 size < 16 不抛 RangeError', () => {
    // 1. 仅 8 字节的 64 位扩展盒头（size = 1，缺后续 8 字节 largesize）
    const trunc8 = Buffer.from([0, 0, 0, 1, 0x6d, 0x6f, 0x6f, 0x76]);
    assert.deepEqual(topLevelBoxes(trunc8), []);
    assert.equal(isFaststart(trunc8), false);

    // 2. 12 字节截断扩展盒（合法 ftyp + 截断 moov）
    const ftyp = Buffer.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]);
    const trunc12 = Buffer.concat([ftyp, Buffer.from([0, 0, 0, 1, 0x6d, 0x6f, 0x6f, 0x76, 0, 0, 0, 0])]);
    assert.deepEqual(topLevelBoxes(trunc12), ['ftyp']);
    assert.equal(isFaststart(trunc12), false);

    // 3. 64 位扩展盒 largesize < 16（如 8 或 15）：属于非法盒，停止解析，不把 largesize 字节误读作下一个盒
    const badLarge = Buffer.alloc(16);
    badLarge.writeUInt32BE(1, 0);
    badLarge.write('moov', 4, 'latin1');
    badLarge.writeBigUInt64BE(8n, 8);
    assert.deepEqual(topLevelBoxes(badLarge), []);
    assert.equal(isFaststart(badLarge), false);

    // 4. 合法 64 位扩展盒（largesize = 16，后接 mdat）：仍正常解析且 faststart 为 true
    const validMoov = Buffer.alloc(16);
    validMoov.writeUInt32BE(1, 0);
    validMoov.write('moov', 4, 'latin1');
    validMoov.writeBigUInt64BE(16n, 8);
    const validMdat = Buffer.from([0, 0, 0, 8, 0x6d, 0x64, 0x61, 0x74]);
    const validBuf = Buffer.concat([ftyp, validMoov, validMdat]);
    assert.deepEqual(topLevelBoxes(validBuf), ['ftyp', 'moov', 'mdat']);
    assert.equal(isFaststart(validBuf), true);
  });

  test('topLevelBoxes 与 isFaststart 拒绝长度越过缓冲区末尾的截断盒（不把截断 mdat 判为 faststart）', () => {
    const ftyp = Buffer.from([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70]);
    const moov = Buffer.from([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x76]);

    // 32 位盒声明 100 字节，但实际只剩 12 字节
    const truncMdat32 = Buffer.alloc(12);
    truncMdat32.writeUInt32BE(100, 0);
    truncMdat32.write('mdat', 4, 'latin1');
    const buf32 = Buffer.concat([ftyp, moov, truncMdat32]);
    assert.deepEqual(topLevelBoxes(buf32), ['ftyp', 'moov']);
    assert.equal(isFaststart(buf32), false);

    // 64 位扩展盒声明 100 字节，但实际只剩 20 字节
    const truncMdat64 = Buffer.alloc(20);
    truncMdat64.writeUInt32BE(1, 0);
    truncMdat64.write('mdat', 4, 'latin1');
    truncMdat64.writeBigUInt64BE(100n, 8);
    const buf64 = Buffer.concat([ftyp, moov, truncMdat64]);
    assert.deepEqual(topLevelBoxes(buf64), ['ftyp', 'moov']);
    assert.equal(isFaststart(buf64), false);

    // size = 0 表示延伸到文件末尾的合法末盒，仍应判为完整 faststart
    const eofMdat = Buffer.from([0, 0, 0, 0, 0x6d, 0x64, 0x61, 0x74, 1, 2, 3, 4]);
    const bufEof = Buffer.concat([ftyp, moov, eofMdat]);
    assert.deepEqual(topLevelBoxes(bufEof), ['ftyp', 'moov', 'mdat']);
    assert.equal(isFaststart(bufEof), true);
  });

  test('pngSize 遇到小于 24 字节的截断 PNG 返回 null 不抛 RangeError，合法 PNG 头正常返回尺寸', () => {
    assert.equal(typeof deliverMod.pngSize, 'function', 'deliver.mjs 应导出 pngSize 供直接单测');
    assert.equal(deliverMod.pngSize(Buffer.alloc(0)), null);
    assert.equal(deliverMod.pngSize(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), null);
    const len23 = Buffer.alloc(23);
    len23.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
    assert.equal(deliverMod.pngSize(len23), null);

    const validHeader = Buffer.alloc(24);
    validHeader.write('\x89PNG\r\n\x1a\n', 0, 'latin1');
    validHeader.writeUInt32BE(1280, 16);
    validHeader.writeUInt32BE(720, 20);
    assert.deepEqual(deliverMod.pngSize(validHeader), [1280, 720]);
  });

  test('deliver() 收到截断的联系表 PNG（<24 字节）返回 contract.delivery-mismatch 而非未捕获 RangeError', {
    skip: process.platform === 'win32'
      ? 'Windows 上不通过脚本包装器假冒可执行文件'
      : (!HAS_FFMPEG && '环境缺少 ffmpeg / ffprobe'),
  }, (t) => {
    const root = makeTempDir(t);
    const { film, lock, events } = makeBaseFilm({ colorRef: 'display', framesCount: 4, contact: true });
    const pattern = makeSolidFrames(join(root, 'frames'), 4);
    const realFfmpeg = tools().ffmpeg;
    const jsPath = join(root, 'trunc-contact.mjs');
    const shPath = join(root, 'trunc-contact.sh');
    writeFileSync(jsPath, `
      import { spawnSync } from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      const args = process.argv.slice(2);
      const vfIdx = args.indexOf('-vf');
      if (vfIdx >= 0 && String(args[vfIdx + 1]).includes('tile=')) {
        writeFileSync(args.at(-1), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        process.exit(0);
      }
      const r = spawnSync(${JSON.stringify(realFfmpeg)}, args, { stdio: 'inherit' });
      process.exit(r.status ?? 1);
    `);
    writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`);
    chmodSync(shPath, 0o755);

    const prevFfmpeg = process.env.FFMPEG;
    process.env.FFMPEG = shPath;
    t.after(() => {
      if (prevFfmpeg === undefined) delete process.env.FFMPEG;
      else process.env.FFMPEG = prevFfmpeg;
    });

    const outDir = join(root, 'out-trunc-contact');
    assert.throws(
      () => deliver({ film, events, lock, frames: { s01: { pattern } }, view: {}, outDir }),
      (err) => isCompError('contract.delivery-mismatch')(err) && /contact\.png\.size/.test(err.message),
    );
    assert.equal(existsSync(outDir), false);
    assert.equal(readdirSync(root).some((n) => n.startsWith('.beiming-')), false);
  });
});
