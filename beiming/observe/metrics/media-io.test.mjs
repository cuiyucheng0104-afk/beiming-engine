import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  audioLoudness,
  blackFreezeDup,
  colorCountEvent,
  cutGhost,
  cutScene,
  cutYdif,
  deliverSpec,
  lumaPercentile,
  onTwosCadence,
  regionalFlicker,
  videoAliasEdge,
  videoNoiseResidual,
} from './index.mjs';

const METRICS_DIR = dirname(fileURLToPath(import.meta.url));
const IS_WIN = process.platform === 'win32';

function findBinary(name, envKey) {
  const fromEnv = (process.env[envKey] ?? '').trim();
  if (fromEnv && spawnSync(fromEnv, ['-version']).status === 0) return fromEnv;
  const locator = IS_WIN ? 'where' : 'which';
  const res = spawnSync(locator, [name], { encoding: 'utf8' });
  if (res.status !== 0) return null;
  const found = res.stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  return found && spawnSync(found, ['-version']).status === 0 ? found : null;
}

const REAL_FFMPEG = findBinary('ffmpeg', 'FFMPEG');
const REAL_FFPROBE = findBinary('ffprobe', 'FFPROBE');
const HAS_MEDIA_TOOLS = Boolean(REAL_FFMPEG && REAL_FFPROBE);

async function withEnv(overrides, fn) {
  const saved = new Map();
  for (const key of Object.keys(overrides)) {
    saved.set(key, process.env[key]);
    const val = overrides[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  try {
    return await fn();
  } finally {
    for (const [key, val] of saved) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
}

function buildBaselineClips(dir) {
  // 主片用 Matroska + FFV1（yuv444p，与 lavfi 原生格式一致，避免色度下采样差异）+ 无损 PCM，
  // 同时保留 deliverSpec 所需的 bt709 / tv 色彩标签与 30/1 帧率，并开启 bitexact。
  const baselineFile = join(dir, 'baseline.mkv');
  const buildMain = spawnSync(REAL_FFMPEG, [
    '-nostdin', '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i',
    'nullsrc=s=96x64:r=30:d=1,format=yuv444p,geq=' +
    "lum='if(lt(N,5),16," +
      'if(lt(N,15),if(eq(N,10)*gte(X,64),230,if(gte(X,32+Y*0.25),200,48)+if(lt(X,32)*gte(Y,32),mod(X*13+Y*29+N*17,9)-4,0)),' +
      'if(eq(N,15),round(0.2*if(gte(X,32+Y*0.25),200,48)+0.8*112),' +
      "40+12*floor(floor(N*4/5)/2)+2*mod(floor(N*4/5),2))))':" +
    "cb='128':cr='128'," +
    "drawbox=x=4:y=4:w=20:h=20:color=0xf09800:t=fill:enable='between(n,5,11)'," +
    'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=48000:duration=1',
    '-bitexact', '-flags', '+bitexact', '-fflags', '+bitexact', '-sws_flags', '+bitexact',
    '-c:v', 'ffv1', '-level', '3', '-threads', '1', '-pix_fmt', 'yuv444p',
    '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', '-color_range', 'tv',
    '-c:a', 'pcm_s16le', baselineFile,
  ]);
  assert.equal(buildMain.status, 0, buildMain.stderr?.toString());

  // 噪声片直接生成 8 位灰度 FFV1（Matroska），编解码全程不触发 swscale 像素格式/色域转换。
  const noiseFile = join(dir, 'noise.mkv');
  const buildNoise = spawnSync(REAL_FFMPEG, [
    '-nostdin', '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i',
    "nullsrc=s=64x48:r=24:d=0.5,format=gray,geq=lum='128+mod(X*X*7+Y*Y*13+N*N*19+X*Y*3+N*31,15)-7'",
    '-bitexact', '-flags', '+bitexact', '-fflags', '+bitexact', '-sws_flags', '+bitexact',
    '-c:v', 'ffv1', '-level', '3', '-threads', '1', '-pix_fmt', 'gray', noiseFile,
  ]);
  assert.equal(buildNoise.status, 0, buildNoise.stderr?.toString());

  return { baselineFile, noiseFile };
}

async function measureAllMediaMetrics(baselineFile, noiseFile) {
  return {
    deliverSpec: await deliverSpec(baselineFile),
    audioLoudness: await audioLoudness(baselineFile),
    blackFreezeDup: await blackFreezeDup(baselineFile),
    cutYdif: await cutYdif(baselineFile, 24),
    cutYdifCrop: await cutYdif(baselineFile, 24, { x: 0, y: 0, width: 32, height: 32 }),
    cutScene: await cutScene(baselineFile, 0.25),
    videoNoiseResidual: await videoNoiseResidual(noiseFile),
    videoNoiseResidualSegmented: await videoNoiseResidual(noiseFile, { maxFrames: 9 }),
    videoAliasEdge: await videoAliasEdge(baselineFile),
    lumaPercentile: await lumaPercentile(baselineFile, { cuts: [5, 15] }),
    cutGhost: await cutGhost(baselineFile, { cuts: [5, 15] }),
    regionalFlicker: await regionalFlicker(baselineFile),
    onTwosCadence: await onTwosCadence(baselineFile, { cuts: [5, 15], crop: { x: 0, y: 0, width: 48, height: 32 } }),
    colorCountEvent: await colorCountEvent(baselineFile, { color: '#f09800', roi: { x: 0, y: 0, width: 32, height: 32 } }),
  };
}

const EXPECTED_BASELINE = {
  deliverSpec: {
    metric: 'metric:deliverSpec',
    unit: 'spec',
    value: {
      width: 96,
      height: 64,
      fps: 30,
      frames: 30,
      color_space: 'bt709',
      color_transfer: 'bt709',
      color_primaries: 'bt709',
      color_range: 'tv',
    },
    details: { frameRate: '30/1' },
  },
  audioLoudness: {
    metric: 'metric:audioLoudness',
    unit: 'LUFS',
    value: -21.1,
    details: { truePeakDbtp: -18.1 },
  },
  blackFreezeDup: {
    metric: 'metric:blackFreezeDup',
    unit: 'frames',
    value: { blackFrames: 5, freezeSegments: 1, duplicateFrames: 6 },
    details: { black: [0, 1, 2, 3, 4], freezes: [[0, 4]], duplicates: [1, 2, 3, 4, 21, 26] },
  },
  cutYdif: {
    metric: 'metric:cutYdif',
    unit: 'frames',
    value: [5, 15],
    details: { threshold: 24, crop: null },
  },
  cutYdifCrop: {
    metric: 'metric:cutYdif',
    unit: 'frames',
    value: [5, 12, 15],
    details: { threshold: 24, crop: { x: 0, y: 0, width: 32, height: 32 } },
  },
  cutScene: {
    metric: 'metric:cutScene',
    unit: 'frames',
    value: [5, 15],
    details: { threshold: 0.25 },
  },
  videoNoiseResidual: {
    metric: 'metric:noise.residual',
    unit: 'code8',
    value: 4.136712851634893,
    details: {
      status: 'ok',
      staticRatio: 1,
      staticPixels: 33792,
      totalPixels: 33792,
      pairs: 11,
      block: 8,
      motionThreshold: 2,
      maxShift: 6,
      sampledFrames: 12,
      totalFrames: 12,
      width: 64,
      height: 48,
      segments: [{ start: 0, end: 12, value: 4.136712851634893, status: 'ok', staticRatio: 1 }],
    },
  },
  videoNoiseResidualSegmented: {
    metric: 'metric:noise.residual',
    unit: 'code8',
    value: 4.030734722768244,
    details: {
      status: 'ok',
      staticRatio: 1,
      staticPixels: 18432,
      totalPixels: 18432,
      pairs: 6,
      block: 8,
      motionThreshold: 2,
      maxShift: 6,
      sampledFrames: 9,
      totalFrames: 12,
      width: 64,
      height: 48,
      segments: [
        { start: 0, end: 3, value: 3.9962124862955077, status: 'ok', staticRatio: 1 },
        { start: 4, end: 7, value: 4.030734722768244, status: 'ok', staticRatio: 1 },
        { start: 9, end: 12, value: 3.9962124862955077, status: 'ok', staticRatio: 1 },
      ],
    },
  },
  videoAliasEdge: {
    metric: 'metric:alias.edge',
    unit: 'px',
    value: 0.41377469300587294,
    details: {
      status: 'ok',
      jaggedness: 0.41377469300587294,
      edgePixels: 1873,
      edgeRatio: 0.010161675347222222,
      flicker: 0.2530472940029254,
      flickerUnit: 'code8',
      detailPixels: 293,
      edgeThreshold: 32,
      sampledFrames: 30,
      totalFrames: 30,
      width: 96,
      height: 64,
      segments: [{ start: 0, end: 30, value: 0.41377469300587294, status: 'ok', edgePixels: 1873, flicker: 0.2530472940029254 }],
    },
  },
  lumaPercentileSummary: {
    metric: 'metric:luma.percentile',
    value: 0.9764705882352941,
    unit: 'normalized',
    status: 'ok',
    summary: { p01: 0, p50: 0.5490196078431373, p99: 0.9764705882352941, code8: { p01: 0, p50: 140, p99: 249 } },
    crossCutExposureDelta: [
      { cutFrame: 5, beforeP50: 0, afterP50: 0.8392156862745098, deltaP50: 0.8392156862745098, deltaP99: 0.8392156862745098 },
      { cutFrame: 15, beforeP50: 0.8392156862745098, afterP50: 0.5215686274509804, deltaP50: -0.3176470588235294, deltaP99: -0.3176470588235294 },
    ],
    maxCrossCutDeltaP50: 0.8392156862745098,
    maxCrossCutDeltaP99: 0.8392156862745098,
    missingCutFrames: [],
    perFrameLen: 30,
    perFrameSample: [
      { frame: 0, p01: 0, p50: 0, p99: 0, code8: { p01: 0, p50: 0, p99: 0 } },
      { frame: 5, p01: 0.12941176470588237, p50: 0.8392156862745098, p99: 0.8392156862745098, code8: { p01: 33, p50: 214, p99: 214 } },
      { frame: 10, p01: 0.12941176470588237, p50: 0.8392156862745098, p99: 0.9764705882352941, code8: { p01: 33, p50: 214, p99: 249 } },
      { frame: 15, p01: 0.3803921568627451, p50: 0.5215686274509804, p99: 0.5215686274509804, code8: { p01: 97, p50: 133, p99: 133 } },
      { frame: 29, p01: 0.7215686274509804, p50: 0.7215686274509804, p99: 0.7215686274509804, code8: { p01: 184, p50: 184, p99: 184 } },
    ],
  },
  cutGhost: {
    metric: 'metric:cut.ghost',
    unit: 'ratio',
    value: 0.20423159743326175,
    status: 'ok',
    threshold: 0.15,
    minCutDiff: 0.05,
    perCut: [
      {
        cutFrame: 5,
        status: 'ok',
        meanAbsDiff: 0.580581724877451,
        alpha: 0.000030235862490460495,
        explained: 0.00001543952798643833,
        penetration: 0,
        ghostEnergy: 0,
        hasGhost: false,
      },
      {
        cutFrame: 15,
        status: 'ok',
        meanAbsDiff: 0.35538832720588237,
        alpha: 0.20429806147786744,
        explained: 0.9996746711930358,
        penetration: 1,
        ghostEnergy: 0.20423159743326175,
        hasGhost: true,
      },
    ],
    ghostFrames: [15],
    hasGhost: true,
  },
  regionalFlicker: {
    metric: 'metric:flicker.tri',
    unit: 'frames',
    value: { left: [], center: [], right: [10] },
    details: { startFrame: 1 },
  },
  onTwosCadence: {
    metric: 'metric:cadence.on-twos',
    unit: 'ratio',
    value: [
      { start: 0, end: 5, oddToEven: 0, evenToOdd: 0, ratio: 0 },
      { start: 5, end: 15, oddToEven: 0, evenToOdd: 0, ratio: 0 },
      { start: 15, end: 30, oddToEven: 10, evenToOdd: 2, ratio: 5 },
    ],
    details: { phaseMedians: [10, 0, 2, 10, 2], phaseOneRepeats: 5, phaseOneFrames: 6 },
  },
  colorCountEvent: {
    metric: 'metric:color.count-event',
    value: [12],
    unit: 'frames',
    details: {
      coveragePercent: [...Array(5).fill(0), ...Array(7).fill(39.0625), ...Array(18).fill(0)],
      lastAboveThresholdFrame: 11,
      displaySize: [96, 64],
      roi: { x: 0, y: 0, width: 32, height: 32 },
      exclude: null,
    },
  },
};

const FLOAT_REL_TOL = 1e-6;

// 以下浮点路径在输入片已无损且逐位确定后，仍经过 FFmpeg 滤镜内部的浮点运算或跨平台 libm / swscale 转换，
// 因此按相对容差 1e-6 校验；其余所有整数与离散字段（帧号、段起止、计数、像素数、code8、字符串、布尔、配置回显）
// 以及零 swscale 的灰度噪声残差（videoNoiseResidual / videoNoiseResidualSegmented）、lumaPercentile 均保持逐位严格相等：
// - audioLoudness: sine 经 libm 浮点三角函数生成，ebur128 滤镜内部采用浮点 K 计权 IIR 与 4 倍真峰值 FIR 滤波；
// - onTwosCadence: crop + scale + signalstats 滤镜链输出的 YDIF 为浮点均值；
// - videoAliasEdge: streamY4mGray 解码 bt709/tv 经 swscale 转灰度，锯齿度/闪烁度由 Math.hypot 与浮点均化求得；
// - cutGhost: 第 15 帧混合经 geq 浮点表达式生成并经 swscale 转灰度，随后做浮点最小二乘投影求比值。
const BASELINE_FLOAT_PATHS = {
  audioLoudness: new Set(['value', 'details.truePeakDbtp']),
  onTwosCadence: new Set([
    'value[].oddToEven',
    'value[].evenToOdd',
    'value[].ratio',
    'details.phaseMedians[]',
  ]),
  videoAliasEdge: new Set([
    'value',
    'details.jaggedness',
    'details.edgeRatio',
    'details.flicker',
    'details.segments[].value',
    'details.segments[].flicker',
  ]),
  cutGhost: new Set([
    'value',
    'perCut[].meanAbsDiff',
    'perCut[].alpha',
    'perCut[].explained',
    'perCut[].ghostEnergy',
  ]),
};

function assertBaselineMetric(metricName, actual, expected) {
  const floatPaths = BASELINE_FLOAT_PATHS[metricName];
  if (!floatPaths) {
    assert.deepStrictEqual(actual, expected, `${metricName} baseline mismatch`);
    return;
  }
  const matchedFloatPaths = new Set();
  const compare = (act, exp, path, pattern) => {
    if (exp === null || typeof exp !== 'object') {
      if (floatPaths.has(pattern)) {
        matchedFloatPaths.add(pattern);
        assert.strictEqual(typeof act, 'number', `${path}: expected number, got ${typeof act}`);
        assert.ok(Number.isFinite(act), `${path}: expected finite number, got ${act}`);
        if (exp === 0) {
          assert.strictEqual(act, 0, `${path}: expected exact 0, got ${act}`);
        } else {
          const relErr = Math.abs(act - exp) / Math.abs(exp);
          assert.ok(
            relErr <= FLOAT_REL_TOL,
            `${path}: actual=${act}, expected=${exp}, relErr=${relErr} > ${FLOAT_REL_TOL}`,
          );
        }
      } else {
        assert.strictEqual(act, exp, `${path} baseline mismatch`);
      }
      return;
    }
    if (Array.isArray(exp)) {
      assert.ok(Array.isArray(act), `${path}: expected array`);
      assert.strictEqual(act.length, exp.length, `${path}: array length mismatch`);
      for (let i = 0; i < exp.length; i++) {
        compare(act[i], exp[i], `${path}[${i}]`, `${pattern}[]`);
      }
      return;
    }
    assert.ok(act !== null && typeof act === 'object' && !Array.isArray(act), `${path}: expected object`);
    assert.deepStrictEqual(Object.keys(act).sort(), Object.keys(exp).sort(), `${path}: object keys mismatch`);
    for (const key of Object.keys(exp)) {
      compare(act[key], exp[key], `${path}.${key}`, pattern ? `${pattern}.${key}` : key);
    }
  };
  compare(actual, expected, metricName, '');
  assert.deepStrictEqual([...matchedFloatPaths].sort(), [...floatPaths].sort(), `${metricName}: unused float paths`);
}

// 仅在 POSIX 上使用：Node 禁止不经 shell 直接 spawn Windows .cmd/.bat，而真实 ffmpeg/ffprobe 为 .exe。
const WIN_MOCK_BIN_SKIP = IS_WIN && 'Windows 下 Node 禁止不经 shell 直接 spawn 批处理脚本，真实媒体工具为 .exe，本假工具用例仅在 POSIX 上运行';

function writeMockBin(dir, name, jsSource) {
  const scriptPath = join(dir, `${name}.mock.mjs`);
  writeFileSync(scriptPath, jsSource, 'utf8');
  const shPath = join(dir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8');
  chmodSync(shPath, 0o755);
  return shPath;
}

test('lavfi 无损合成片基线回归：离散与整数读数逐位相等，滤镜浮点读数在 1e-6 相对容差内一致', { skip: !HAS_MEDIA_TOOLS && '环境缺少音视频工具' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-baseline-'));
  try {
    const { baselineFile, noiseFile } = buildBaselineClips(dir);
    const actual = await measureAllMediaMetrics(baselineFile, noiseFile);
    for (const key of [
      'deliverSpec',
      'audioLoudness',
      'blackFreezeDup',
      'cutYdif',
      'cutYdifCrop',
      'cutScene',
      'videoNoiseResidual',
      'videoNoiseResidualSegmented',
      'videoAliasEdge',
      'cutGhost',
      'regionalFlicker',
      'onTwosCadence',
      'colorCountEvent',
    ]) {
      assertBaselineMetric(key, actual[key], EXPECTED_BASELINE[key]);
    }
    assert.deepStrictEqual({
      metric: actual.lumaPercentile.metric,
      value: actual.lumaPercentile.value,
      unit: actual.lumaPercentile.unit,
      status: actual.lumaPercentile.status,
      summary: actual.lumaPercentile.summary,
      crossCutExposureDelta: actual.lumaPercentile.crossCutExposureDelta,
      maxCrossCutDeltaP50: actual.lumaPercentile.maxCrossCutDeltaP50,
      maxCrossCutDeltaP99: actual.lumaPercentile.maxCrossCutDeltaP99,
      missingCutFrames: actual.lumaPercentile.missingCutFrames,
      perFrameLen: actual.lumaPercentile.perFrame.length,
      perFrameSample: [
        actual.lumaPercentile.perFrame[0],
        actual.lumaPercentile.perFrame[5],
        actual.lumaPercentile.perFrame[10],
        actual.lumaPercentile.perFrame[15],
        actual.lumaPercentile.perFrame[29],
      ],
    }, EXPECTED_BASELINE.lumaPercentileSummary);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('清空 PATH 仅设 FFMPEG 与 FFPROBE 环境变量时，全部音视频指标仍产出逐位一致的读数', { skip: !HAS_MEDIA_TOOLS && '环境缺少音视频工具' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-env-only-'));
  try {
    const { baselineFile, noiseFile } = buildBaselineClips(dir);
    const viaPath = await measureAllMediaMetrics(baselineFile, noiseFile);
    const viaEnvOnly = await withEnv(
      { PATH: '', FFMPEG: REAL_FFMPEG, FFPROBE: REAL_FFPROBE },
      () => measureAllMediaMetrics(baselineFile, noiseFile),
    );
    assert.deepStrictEqual(viaEnvOnly, viaPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('FFMPEG 与 FFPROBE 指向不存在路径时，各指标统一返回 tool-missing 且工具名为逻辑名', { skip: !HAS_MEDIA_TOOLS && '环境缺少音视频工具' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-env-missing-'));
  try {
    const { baselineFile, noiseFile } = buildBaselineClips(dir);
    const missingFfmpeg = join(dir, 'no-such-ffmpeg');
    const missingFfprobe = join(dir, 'no-such-ffprobe');

    await withEnv({ FFMPEG: missingFfmpeg, FFPROBE: missingFfprobe }, async () => {
      assert.deepStrictEqual((await deliverSpec(baselineFile)).details, { code: 'tool-missing', tool: 'ffprobe' });
      assert.deepStrictEqual((await audioLoudness(baselineFile)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await blackFreezeDup(baselineFile)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await cutYdif(baselineFile, 24)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await cutScene(baselineFile, 0.25)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await videoNoiseResidual(noiseFile)).details, { code: 'tool-missing', tool: 'ffprobe' });
      assert.deepStrictEqual((await videoAliasEdge(baselineFile)).details, { code: 'tool-missing', tool: 'ffprobe' });
      const luma = await lumaPercentile(baselineFile, { cuts: [5, 15] });
      assert.equal(luma.status, 'tool-missing');
      assert.deepStrictEqual(luma.details, { code: 'tool-missing', tool: 'ffmpeg' });
      const ghost = await cutGhost(baselineFile, { cuts: [5, 15] });
      assert.equal(ghost.status, 'tool-missing');
      assert.deepStrictEqual(ghost.details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await regionalFlicker(baselineFile)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await onTwosCadence(baselineFile, { crop: { x: 0, y: 0, width: 16, height: 16 } })).details, { code: 'tool-missing', tool: 'ffprobe' });
      assert.deepStrictEqual((await colorCountEvent(baselineFile, { color: '#f09800' })).details, { code: 'tool-missing', tool: 'ffmpeg' });
    });

    // FFPROBE 可用而 FFMPEG 缺失时，需准确报 tool: 'ffmpeg'
    await withEnv({ FFMPEG: missingFfmpeg, FFPROBE: REAL_FFPROBE }, async () => {
      assert.deepStrictEqual((await videoNoiseResidual(noiseFile)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await videoAliasEdge(baselineFile)).details, { code: 'tool-missing', tool: 'ffmpeg' });
      assert.deepStrictEqual((await onTwosCadence(baselineFile, { crop: { x: 0, y: 0, width: 16, height: 16 } })).details, { code: 'tool-missing', tool: 'ffmpeg' });
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Y4M 灰度流解析一致：video-energy 与 luma-ghost 均拒绝非 Cmono 头、畸形帧头与截断帧', { skip: WIN_MOCK_BIN_SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-y4m-strict-'));
  try {
    const ffprobeBin = writeMockBin(dir, 'ffprobe', `
      process.stdout.write(JSON.stringify({ streams: [{ width: 8, height: 8, nb_read_frames: '2' }] }));
    `);
    const ffmpegBin = writeMockBin(dir, 'ffmpeg', `
      const mode = process.env.MOCK_Y4M_MODE;
      const frame = Buffer.alloc(64, 128);
      if (mode === 'non-mono') {
        process.stdout.write('YUV4MPEG2 W8 H8 F24:1 C420\\nFRAME\\n');
        process.stdout.write(frame);
        process.stdout.write('FRAME\\n');
        process.stdout.write(frame);
      } else if (mode === 'bad-frame-header') {
        process.stdout.write('YUV4MPEG2 W8 H8 F24:1 Cmono\\nFRAMEBAD\\n');
        process.stdout.write(frame);
        process.stdout.write('FRAME\\n');
        process.stdout.write(frame);
      } else if (mode === 'truncated-frame') {
        process.stdout.write('YUV4MPEG2 W8 H8 F24:1 Cmono\\nFRAME\\n');
        process.stdout.write(frame);
        process.stdout.write('FRAME\\n');
        process.stdout.write(frame);
        process.stdout.write('FRAME\\n');
        process.stdout.write(frame.subarray(0, 10));
      }
    `);
    const dummy = join(dir, 'dummy.mkv');
    writeFileSync(dummy, '');

    for (const mode of ['non-mono', 'bad-frame-header', 'truncated-frame']) {
      await withEnv({ PATH: dir, FFMPEG: ffmpegBin, FFPROBE: ffprobeBin, MOCK_Y4M_MODE: mode }, async () => {
        await assert.rejects(() => videoNoiseResidual(dummy), Error, `videoNoiseResidual should reject ${mode}`);
        await assert.rejects(() => videoAliasEdge(dummy), Error, `videoAliasEdge should reject ${mode}`);
        await assert.rejects(() => lumaPercentile(dummy), Error, `lumaPercentile should reject ${mode}`);
        await assert.rejects(() => cutGhost(dummy, { cuts: [1] }), Error, `cutGhost should reject ${mode}`);
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('framecrc 显示尺寸解析一致：缺少已解码帧记录时 onTwosCadence 与 colorCountEvent 均拒绝', { skip: WIN_MOCK_BIN_SKIP }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-framecrc-'));
  try {
    const ffprobeBin = writeMockBin(dir, 'ffprobe', `
      process.stdout.write(JSON.stringify({
        streams: [{ width: 64, height: 48, avg_frame_rate: '30/1', nb_read_frames: '6' }],
      }));
    `);
    const ffmpegBin = writeMockBin(dir, 'ffmpeg', `
      const args = process.argv.slice(2);
      if (args.includes('framecrc')) {
        process.stdout.write('#dimensions 0: 64x48\\n');
      } else {
        let out = '';
        for (let i = 0; i < 6; i++) out += 'frame:' + i + ' pts:' + i + '\\nlavfi.signalstats.YDIF=1\\n';
        process.stdout.write(out);
      }
    `);
    const dummy = join(dir, 'dummy.mkv');
    writeFileSync(dummy, '');

    await withEnv({ PATH: dir, FFMPEG: ffmpegBin, FFPROBE: ffprobeBin }, async () => {
      await assert.rejects(() => colorCountEvent(dummy, { color: '#ff0000' }), /ffmpeg/i);
      await assert.rejects(
        () => onTwosCadence(dummy, { crop: { x: 0, y: 0, width: 16, height: 16 } }),
        /ffmpeg/i,
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('样本像 MPEG-TS 同步字节的 WAV：audioLoudness 仍按 WAV 读出响度', { skip: !HAS_MEDIA_TOOLS && '环境缺少音视频工具' }, async () => {
  // 1 kHz 正弦（48 帧一个周期），每 24 帧把一个样本的最低字节改成 0x47：0x47 每 192 字节出现一次，正是 M2TS 的包长；
  // 不写明输入格式时 FFmpeg 9 把这个文件识别成 mpegts
  const frames = 48000, data = Buffer.alloc(frames * 8);
  for (let i = 0; i < frames; i++) {
    data.writeFloatLE(0.25 * Math.sin(2 * Math.PI * i / 48), i * 8);
    if (i % 24 === 5) data[i * 8] = 0x47;
    data.copy(data, i * 8 + 4, i * 8, i * 8 + 4);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8, 'latin1');
  head.writeUInt32LE(16, 16); head.writeUInt16LE(3, 20); head.writeUInt16LE(2, 22); head.writeUInt32LE(48000, 24);
  head.writeUInt32LE(48000 * 8, 28); head.writeUInt16LE(8, 32); head.writeUInt16LE(32, 34);
  head.write('data', 36, 'latin1'); head.writeUInt32LE(data.length, 40);
  const dir = mkdtempSync(join(tmpdir(), 'bm-wav-sync-'));
  try {
    const file = join(dir, 'tone.wav');
    writeFileSync(file, Buffer.concat([head, data]));
    const loud = await audioLoudness(file);
    assert.ok(Math.abs(loud.value - -12) < 0.5, JSON.stringify(loud));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('指标模块内所有子进程调用均显式传入 windowsHide: true', () => {
  const files = readdirSync(METRICS_DIR).filter(name => name.endsWith('.mjs') && !name.endsWith('.test.mjs'));
  const violations = [];
  for (const name of files) {
    const source = readFileSync(join(METRICS_DIR, name), 'utf8');
    if (!source.includes('node:child_process')) continue;
    const callPattern = /(?<!\.)\b(?:spawn|execFile|exec)\s*\(/g;
    let match;
    while ((match = callPattern.exec(source)) !== null) {
      let depth = 0;
      let end = match.index + match[0].length - 1;
      for (; end < source.length; end++) {
        if (source[end] === '(') depth++;
        else if (source[end] === ')') {
          depth--;
          if (depth === 0) break;
        }
      }
      const callText = source.slice(match.index, end + 1);
      if (!/\bwindowsHide\s*:\s*true\b/.test(callText)) {
        violations.push(`${name}: ${callText.replace(/\s+/g, ' ').slice(0, 120)}`);
      }
    }
  }
  assert.deepStrictEqual(violations, []);
});
