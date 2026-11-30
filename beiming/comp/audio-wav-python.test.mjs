import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { describe, test } from 'node:test';
import { mixEvents, readWav, writeWav } from './audio.mjs';
import { resolvePython, runAudioScript } from './script-audio.mjs';
import { CompError } from './stitch.mjs';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-audio-wav-py-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const isCode = (code) => (err) => err instanceof CompError && err.code === code;

function chunk(id, body) {
  const head = Buffer.alloc(8);
  head.write(id, 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  const pad = (body.length & 1) ? Buffer.alloc(1) : Buffer.alloc(0);
  return Buffer.concat([head, body, pad]);
}

function fmtBody({ format = 1, channels = 2, rate = 48000, bits = 16, blockAlign } = {}) {
  const bytes = bits / 8;
  const align = blockAlign ?? (channels * bytes);
  const b = Buffer.alloc(16);
  b.writeUInt16LE(format, 0);
  b.writeUInt16LE(channels, 2);
  b.writeUInt32LE(rate, 4);
  b.writeUInt32LE(rate * align, 8);
  b.writeUInt16LE(align, 12);
  b.writeUInt16LE(bits, 14);
  return b;
}

function extensibleFmtBody({ subFormat = 1, channels = 2, rate = 48000, bits = 16, blockAlign } = {}) {
  const bytes = bits / 8;
  const align = blockAlign ?? (channels * bytes);
  const b = Buffer.alloc(40);
  b.writeUInt16LE(0xfffe, 0);
  b.writeUInt16LE(channels, 2);
  b.writeUInt32LE(rate, 4);
  b.writeUInt32LE(rate * align, 8);
  b.writeUInt16LE(align, 12);
  b.writeUInt16LE(bits, 14);
  b.writeUInt16LE(22, 16);
  b.writeUInt16LE(bits, 18);
  b.writeUInt32LE(channels === 2 ? 3 : 4, 20);
  b.writeUInt16LE(subFormat, 24);
  return b;
}

function buildRiff(chunks, declaredSizeOffset = 0) {
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), ...chunks]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + declaredSizeOffset, 4);
  return Buffer.concat([head, body]);
}

function floatBytes(arr) {
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function assertWavByteEqual(actual, expected, label) {
  assert.equal(actual.left.length, expected.left.length, `${label}: 左声道长度应一致`);
  assert.equal(actual.right.length, expected.right.length, `${label}: 右声道长度应一致`);
  assert.equal(Buffer.compare(floatBytes(actual.left), floatBytes(expected.left)), 0, `${label}: 左声道浮点字节应逐字节一致`);
  assert.equal(Buffer.compare(floatBytes(actual.right), floatBytes(expected.right)), 0, `${label}: 右声道浮点字节应逐字节一致`);
}

function makePcm16Data(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], i * 2);
  return buf;
}

function makePcm24Data(samples) {
  const buf = Buffer.alloc(samples.length * 3);
  for (let i = 0; i < samples.length; i++) buf.writeIntLE(samples[i], i * 3, 3);
  return buf;
}

function makePcm32Data(samples) {
  const buf = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) buf.writeInt32LE(samples[i], i * 4);
  return buf;
}

function makeFloat32Data(samples) {
  const buf = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) buf.writeFloatLE(samples[i], i * 4);
  return buf;
}

const MIN_EVENTS = {
  format: 'events/0.1',
  film: 'wav-validation-test',
  fps: '30/1',
  frames: 30,
  events: [],
};

describe('WAV 严格校验、样本逐字节不变性与外部音轨增益校验', () => {
  test('合法 WAV（PCM 16/24/32、Float 32、单/双声道、Extensible 与合法非音频块）样本逐字节不变', () => {
    // 1. 32-bit float 立体声
    const srcFloat = {
      left: Float32Array.from([0, 0.25, -0.5, 0.9999695, -1]),
      right: Float32Array.from([-0.125, 0.75, 0, -0.25, 0.5]),
    };
    const cleanFloat = writeWav(srcFloat);
    assertWavByteEqual(readWav(cleanFloat), srcFloat, 'float32 立体声往返');

    // 2. 16-bit PCM 立体声 + 单声道
    const pcm16StereoRaw = makePcm16Data([0, 16384, -32768, 8192, -16384, 32767]);
    const wav16Stereo = buildRiff([chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })), chunk('data', pcm16StereoRaw)]);
    const exp16Stereo = {
      left: Float32Array.from([0, -1, -0.5]),
      right: Float32Array.from([0.5, 0.25, 32767 / 32768]),
    };
    assertWavByteEqual(readWav(wav16Stereo), exp16Stereo, 'pcm16 立体声');

    const pcm16MonoRaw = makePcm16Data([16384, -32768, 0]);
    const wav16Mono = buildRiff([chunk('fmt ', fmtBody({ format: 1, channels: 1, bits: 16 })), chunk('data', pcm16MonoRaw)]);
    const exp16Mono = {
      left: Float32Array.from([0.5, -1, 0]),
      right: Float32Array.from([0.5, -1, 0]),
    };
    assertWavByteEqual(readWav(wav16Mono), exp16Mono, 'pcm16 单声道');

    // 3. 24-bit PCM 立体声
    const pcm24Raw = makePcm24Data([4194304, -8388608, 0, 2097152]);
    const wav24 = buildRiff([chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 24 })), chunk('data', pcm24Raw)]);
    const exp24 = {
      left: Float32Array.from([0.5, 0]),
      right: Float32Array.from([-1, 0.25]),
    };
    assertWavByteEqual(readWav(wav24), exp24, 'pcm24 立体声');

    // 4. 32-bit PCM 立体声
    const pcm32Raw = makePcm32Data([1073741824, -2147483648, -536870912, 0]);
    const wav32 = buildRiff([chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 32 })), chunk('data', pcm32Raw)]);
    const exp32 = {
      left: Float32Array.from([0.5, -0.25]),
      right: Float32Array.from([-1, 0]),
    };
    assertWavByteEqual(readWav(wav32), exp32, 'pcm32 立体声');

    // 5. WAVE_FORMAT_EXTENSIBLE (0xfffe)
    const wavExt16 = buildRiff([chunk('fmt ', extensibleFmtBody({ subFormat: 1, channels: 2, bits: 16 })), chunk('data', pcm16StereoRaw)]);
    assertWavByteEqual(readWav(wavExt16), exp16Stereo, 'extensible pcm16');

    const floatRaw = makeFloat32Data([0.25, -0.5, 0.125, -0.75]);
    const wavExtFloat = buildRiff([chunk('fmt ', extensibleFmtBody({ subFormat: 3, channels: 2, bits: 32 })), chunk('data', floatRaw)]);
    assertWavByteEqual(readWav(wavExtFloat), {
      left: Float32Array.from([0.25, 0.125]),
      right: Float32Array.from([-0.5, -0.75]),
    }, 'extensible float32');

    // 6. RIFF 边界内含合法非音频块（奇数长度 JUNK 块 + 尾部 LIST/INFO 元数据块）
    const wavWithMeta = buildRiff([
      chunk('JUNK', Buffer.from('abc', 'latin1')),
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('data', pcm16StereoRaw),
      chunk('LIST', Buffer.from('INFOINAM\x04\x00\x00\x00test', 'latin1')),
    ]);
    assertWavByteEqual(readWav(wavWithMeta), exp16Stereo, '带合法 JUNK 与尾部 LIST 元数据块');
  });

  test('RIFF 边界外附带旧 data 尾块时，readWav 以 RIFF 边界为准而不被尾块静默覆盖', () => {
    const validRaw = makePcm16Data([1024, -1024, 2048, -2048]);
    const staleRaw = makePcm16Data([16384, 16384, 16384, 16384, 16384, 16384]);
    const cleanWav = buildRiff([
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('data', validRaw),
    ]);
    const wavWithTrailingStaleData = Buffer.concat([cleanWav, chunk('data', staleRaw)]);

    const expected = readWav(cleanWav);
    const actual = readWav(wavWithTrailingStaleData);
    assertWavByteEqual(actual, expected, 'RIFF 边界外尾块不得覆盖主音频样本');
  });

  test('readWav 拦截截断 RIFF、截断子块、不完整采样帧、重复 fmt/data 与乱序 data 段', () => {
    const validRaw = makePcm16Data([1000, -1000, 2000, -2000]);
    const clean = buildRiff([chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })), chunk('data', validRaw)]);

    // 1. RIFF 声明长度大于实际文件字节数（截断）
    const truncatedRiff = clean.subarray(0, clean.length - 4);
    assert.throws(() => readWav(truncatedRiff), isCode('usage.bad-argument'));

    // 2. data 块声明长度大于 RIFF 剩余字节（子块截断）
    const truncatedDataChunk = Buffer.from(clean);
    truncatedDataChunk.writeUInt32LE(validRaw.length + 16, 40);
    assert.throws(() => readWav(truncatedDataChunk), isCode('usage.bad-argument'));

    // 3. RIFF 声明长度内尾部仅余不足 8 字节的残缺子块头
    const trailingGarbageInsideRiff = buildRiff([
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('data', validRaw),
      Buffer.from('JUNK', 'latin1'),
    ]);
    assert.throws(() => readWav(trailingGarbageInsideRiff), isCode('usage.bad-argument'));

    // 4. data 字节数不是完整采样帧（4 字节）的整数倍
    const partialFrame = buildRiff([
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('data', Buffer.alloc(6)),
    ]);
    assert.throws(() => readWav(partialFrame), isCode('usage.bad-argument'));

    // 5. RIFF 内含重复 fmt 段
    const dupFmt = buildRiff([
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('fmt ', fmtBody({ format: 1, channels: 1, bits: 16 })),
      chunk('data', validRaw),
    ]);
    assert.throws(() => readWav(dupFmt), isCode('usage.bad-argument'));

    // 6. RIFF 内含重复 data 段
    const dupData = buildRiff([
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
      chunk('data', validRaw),
      chunk('data', validRaw),
    ]);
    assert.throws(() => readWav(dupData), isCode('usage.bad-argument'));

    // 7. data 段出现在 fmt 段之前
    const dataBeforeFmt = buildRiff([
      chunk('data', validRaw),
      chunk('fmt ', fmtBody({ format: 1, channels: 2, bits: 16 })),
    ]);
    assert.throws(() => readWav(dataBeforeFmt), isCode('usage.bad-argument'));
  });

  test('readWav 与 mixEvents 拦截含 NaN 或 Infinity 的 32 位浮点 WAV', (t) => {
    const dir = makeTempDir(t);
    for (const [label, samples] of [
      ['NaN', [Number.NaN, 0]],
      ['+Infinity', [0, Number.POSITIVE_INFINITY]],
      ['-Infinity', [Number.NEGATIVE_INFINITY, 0]],
    ]) {
      const badFloatWav = buildRiff([
        chunk('fmt ', fmtBody({ format: 3, channels: 2, bits: 32 })),
        chunk('data', makeFloat32Data(samples)),
      ]);
      assert.throws(() => readWav(badFloatWav), isCode('usage.bad-argument'), `readWav 应拦截 ${label}`);

      const badPath = join(dir, `bad-${label.replace(/[^a-z]/gi, '')}.wav`);
      writeFileSync(badPath, badFloatWav);
      assert.throws(
        () => mixEvents(MIN_EVENTS, { tracks: [{ path: badPath, at: 0 }] }),
        isCode('usage.bad-argument'),
        `mixEvents 应拦截含 ${label} 的外部音轨`,
      );
    }
  });

  test('mixEvents 校验外部音轨 gainDb 为有限数且不溢出，合法增益逐字节不变', (t) => {
    const dir = makeTempDir(t);
    const wavPath = join(dir, 'ok.wav');
    writeFileSync(wavPath, writeWav({ left: Float32Array.from([0.5, -0.25]), right: Float32Array.from([0.25, 0.5]) }));

    const baseline = mixEvents(MIN_EVENTS, { tracks: [{ path: wavPath, at: 1 }] });
    const explicitZero = mixEvents(MIN_EVENTS, { tracks: [{ path: wavPath, at: 1, gainDb: 0 }] });
    assertWavByteEqual(explicitZero, baseline, 'gainDb=0 与省略 gainDb 输出逐字节一致');

    for (const badGain of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '0', null, {}, 10000]) {
      assert.throws(
        () => mixEvents(MIN_EVENTS, { tracks: [{ path: wavPath, at: 0, gainDb: badGain }] }),
        isCode('usage.bad-argument'),
        `gainDb=${String(badGain)} 应被拒绝`,
      );
    }
  });

  test('runAudioScript 复用统一 WAV 校验：接受带合法尾部 LIST 元数据块的脚本输出', (t) => {
    const dir = makeTempDir(t);
    const scriptPath = join(dir, 'emit-with-list.py');
    writeFileSync(scriptPath, [
      'import os, pathlib, struct',
      'pcm = struct.pack("<3200h", *([1024, -1024] * 1600))',
      'fmt = struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, 2, 48000, 48000 * 4, 4, 16)',
      'data = struct.pack("<4sI", b"data", len(pcm)) + pcm',
      'info = b"INFOINAM" + struct.pack("<I", 4) + b"demo"',
      'lst = struct.pack("<4sI", b"LIST", len(info)) + info',
      'body = b"WAVE" + fmt + data + lst',
      'head = struct.pack("<4sI", b"RIFF", len(body))',
      'pathlib.Path(os.environ["BEIMING_AUDIO_OUT"]).write_bytes(head + body)',
      '',
    ].join('\n'));

    const res = runAudioScript({
      script: scriptPath,
      events: { format: 'events/0.1', film: 'list-meta', fps: '30/1', frames: 1, events: [] },
      outPath: join(dir, 'out.wav'),
      expectedFrames: 1,
      fps: '30/1',
    });
    assert.equal(res.samples, 1600);
    assert.equal(res.wav.left[0], 1024 / 32768);
    assert.equal(res.wav.right[0], -1024 / 32768);
    assertWavByteEqual(readWav(readFileSync(res.path)), res.wav, '落盘带 LIST 块的 WAV 重读一致');
  });
});

describe('resolvePython 缓存失效与环境隔离', () => {
  test('已缓存的显式或 PATH 解释器路径被删除后，resolvePython 不命中旧缓存并报 env.python-missing', (t) => {
    const dir = makeTempDir(t);
    const realPy = resolvePython();

    // Windows 下孤立符号链接在收窄 PATH 时找不到 python3xx.dll，且受符号链接权限限制；
    // 改用最小无 pip 虚拟环境提供原生 python.exe 启动器（不走 .cmd），POSIX 用符号链接。
    const makeTempPython = (slot, posixName) => {
      if (process.platform === 'win32') {
        const venvDir = join(dir, slot);
        const r = spawnSync(realPy, ['-m', 'venv', '--without-pip', venvDir], {
          shell: false,
          windowsHide: true,
          timeout: 60000,
          encoding: 'utf8',
        });
        assert.equal(r.status, 0, `创建临时虚拟环境失败：${r.stderr || r.error?.message || ''}`);
        const binDir = join(venvDir, 'Scripts');
        const cmdName = 'python.exe';
        return { binDir, cmdName, fullPath: join(binDir, cmdName) };
      }
      const binDir = join(dir, slot);
      mkdirSync(binDir);
      const fullPath = join(binDir, posixName);
      symlinkSync(realPy, fullPath);
      return { binDir, cmdName: posixName, fullPath };
    };

    // 1. 显式路径删除后缓存失效
    const explicitPy = makeTempPython('explicit-py', 'tmp-py');
    assert.equal(resolvePython(explicitPy.fullPath), explicitPy.fullPath);
    rmSync(explicitPy.fullPath);
    assert.throws(() => resolvePython(explicitPy.fullPath), isCode('env.python-missing'));

    // 2. 通过 BEIMING_PYTHON + PATH 解析的可执行文件删除后缓存失效
    const pathPy = makeTempPython('path-py', 'cached-py-link');
    const found = resolvePython({ env: { BEIMING_PYTHON: pathPy.cmdName, PATH: pathPy.binDir } });
    assert.ok(found.length > 0);
    rmSync(pathPy.fullPath);
    assert.throws(
      () => resolvePython({ env: { BEIMING_PYTHON: pathPy.cmdName, PATH: pathPy.binDir } }),
      isCode('env.python-missing'),
    );

    // 3. PATH 中的包装入口删除后，即使 sys.executable 指向的底层解释器仍在，也不得命中旧缓存（POSIX shell 包装脚本）
    if (process.platform !== 'win32') {
      const shimDir = join(dir, 'shim-bin');
      mkdirSync(shimDir);
      const shimName = 'cached-py-shim';
      const shimPath = join(shimDir, shimName);
      writeFileSync(shimPath, `#!/bin/sh\nexec "${realPy}" "$@"\n`, { mode: 0o755 });
      const shimFound = resolvePython({ env: { BEIMING_PYTHON: shimName, PATH: shimDir } });
      assert.ok(shimFound.length > 0);
      rmSync(shimPath);
      assert.throws(
        () => resolvePython({ env: { BEIMING_PYTHON: shimName, PATH: shimDir } }),
        isCode('env.python-missing'),
      );
    }
  });

  test('切换 PYTHONPATH、PYTHONHOME、VIRTUAL_ENV 时 resolvePython 不串用旧探测缓存', (t) => {
    const dir = makeTempDir(t);
    const realPy = resolvePython();

    // 1. 切换 PYTHONPATH：前者正常启动，后者 sitecustomize 立即非零退出
    const okPyPath = join(dir, 'pypath-ok');
    const badPyPath = join(dir, 'pypath-bad');
    mkdirSync(okPyPath);
    mkdirSync(badPyPath);
    writeFileSync(join(okPyPath, 'sitecustomize.py'), 'pass\n');
    writeFileSync(join(badPyPath, 'sitecustomize.py'), 'import os\nos._exit(2)\n');

    assert.equal(resolvePython({ python: realPy, env: { PYTHONPATH: okPyPath } }), realPy);
    assert.throws(
      () => resolvePython({ python: realPy, env: { PYTHONPATH: badPyPath } }),
      isCode('env.python-missing'),
    );

    // 2. 切换 PYTHONHOME：指向不存在目录时 Python 无法初始化
    const missingHome = join(dir, 'nonexistent-python-home');
    assert.equal(resolvePython({ python: realPy, env: { PYTHONHOME: '' } }), realPy);
    assert.throws(
      () => resolvePython({ python: realPy, env: { PYTHONHOME: missingHome } }),
      isCode('env.python-missing'),
    );

    // 3. 切换 VIRTUAL_ENV：在同一 PYTHONPATH 下仅改变 VIRTUAL_ENV
    const checkVenvDir = join(dir, 'pypath-venv');
    mkdirSync(checkVenvDir);
    writeFileSync(
      join(checkVenvDir, 'sitecustomize.py'),
      'import os\nif os.environ.get("VIRTUAL_ENV") == "broken-venv":\n    os._exit(2)\n',
    );
    assert.equal(
      resolvePython({ python: realPy, env: { PYTHONPATH: checkVenvDir, VIRTUAL_ENV: 'valid-venv' } }),
      realPy,
    );
    assert.throws(
      () => resolvePython({ python: realPy, env: { PYTHONPATH: checkVenvDir, VIRTUAL_ENV: 'broken-venv' } }),
      isCode('env.python-missing'),
    );
  });

  test('Windows 下 Path 与 PATH 大小写键规范化且互不串用缓存', (t) => {
    if (process.platform !== 'win32') {
      t.skip('Windows PATH/Path 大小写无关环境变量语义仅在 Windows 平台生效');
      return;
    }
    const dir = makeTempDir(t);
    const realPy = resolvePython();
    const pyDir = dirname(realPy);
    const pyName = basename(realPy);
    const emptyDir = join(dir, 'empty-bin');
    mkdirSync(emptyDir);

    const viaMixed = resolvePython({ env: { BEIMING_PYTHON: pyName, Path: pyDir } });
    assert.ok(viaMixed.length > 0);
    assert.throws(
      () => resolvePython({ env: { BEIMING_PYTHON: pyName, PATH: emptyDir } }),
      isCode('env.python-missing'),
    );

    const viaUpper = resolvePython({ env: { BEIMING_PYTHON: pyName, PATH: pyDir } });
    assert.ok(viaUpper.length > 0);
    assert.throws(
      () => resolvePython({ env: { BEIMING_PYTHON: pyName, Path: emptyDir } }),
      isCode('env.python-missing'),
    );
  });
});
