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
  const baselineFile = join(dir, 'baseline.mp4');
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
    '-c:v', 'libx264', '-qp', '0', '-threads', '1', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_trc', 'bt709', '-color_primaries', 'bt709', '-color_range', 'tv',
    '-c:a', 'alac', baselineFile,
  ]);
  assert.equal(buildMain.status, 0, buildMain.stderr?.toString());

  const noiseFile = join(dir, 'noise.mp4');
  const buildNoise = spawnSync(REAL_FFMPEG, [
    '-nostdin', '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i',
    "nullsrc=s=64x48:r=24:d=0.5,format=yuv444p,geq=lum='128+mod(X*X*7+Y*Y*13+N*N*19+X*Y*3+N*31,15)-7':cb='128':cr='128'",
    '-c:v', 'libx264', '-qp', '0', '-threads', '1', '-pix_fmt', 'yuv420p', noiseFile,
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
    value: 4.769346476893013,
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
      segments: [{ start: 0, end: 12, value: 4.769346476893013, status: 'ok', staticRatio: 1 }],
    },
  },
  videoNoiseResidualSegmented: {
    metric: 'metric:noise.residual',
    unit: 'code8',
    value: 4.664411229492106,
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
        { start: 0, end: 3, value: 4.543283731919426, status: 'ok', staticRatio: 1 },
        { start: 4, end: 7, value: 4.664411229492106, status: 'ok', staticRatio: 1 },
        { start: 9, end: 12, value: 4.543283731919426, status: 'ok', staticRatio: 1 },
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
    value: 0.9686274509803922,
    unit: 'normalized',
    status: 'ok',
    summary: { p01: 0, p50: 0.5411764705882353, p99: 0.9686274509803922, code8: { p01: 0, p50: 138, p99: 247 } },
    crossCutExposureDelta: [
      { cutFrame: 5, beforeP50: 0, afterP50: 0.8313725490196079, deltaP50: 0.8313725490196079, deltaP99: 0.8313725490196079 },
      { cutFrame: 15, beforeP50: 0.8313725490196079, afterP50: 0.5137254901960784, deltaP50: -0.3176470588235295, deltaP99: -0.3176470588235295 },
    ],
    maxCrossCutDeltaP50: 0.8313725490196079,
    maxCrossCutDeltaP99: 0.8313725490196079,
    missingCutFrames: [],
    perFrameLen: 30,
    perFrameSample: [
      { frame: 0, p01: 0, p50: 0, p99: 0, code8: { p01: 0, p50: 0, p99: 0 } },
      { frame: 5, p01: 0.12156862745098039, p50: 0.8313725490196079, p99: 0.8313725490196079, code8: { p01: 31, p50: 212, p99: 212 } },
      { frame: 10, p01: 0.12156862745098039, p50: 0.8313725490196079, p99: 0.9686274509803922, code8: { p01: 31, p50: 212, p99: 247 } },
      { frame: 15, p01: 0.37254901960784315, p50: 0.5137254901960784, p99: 0.5137254901960784, code8: { p01: 95, p50: 131, p99: 131 } },
      { frame: 29, p01: 0.7137254901960784, p50: 0.7137254901960784, p99: 0.7137254901960784, code8: { p01: 182, p50: 182, p99: 182 } },
    ],
  },
  cutGhost: {
    metric: 'metric:cut.ghost',
    unit: 'ratio',
    value: 0.20426490268360073,
    status: 'ok',
    threshold: 0.15,
    minCutDiff: 0.05,
    perCut: [
      {
        cutFrame: 5,
        status: 'ok',
        meanAbsDiff: 0.5731375102124183,
        alpha: 0.00003059877940362979,
        explained: 0.00001550073588552081,
        penetration: 0,
        ghostEnergy: 0,
        hasGhost: false,
      },
      {
        cutFrame: 15,
        status: 'ok',
        meanAbsDiff: 0.35531556372549017,
        alpha: 0.20433130181719147,
        explained: 0.9996750417924213,
        penetration: 1,
        ghostEnergy: 0.20426490268360073,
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

function writeMockBin(dir, name, jsSource) {
  const scriptPath = join(dir, `${name}.mock.mjs`);
  writeFileSync(scriptPath, jsSource, 'utf8');
  if (IS_WIN) {
    const cmdPath = join(dir, `${name}.cmd`);
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  const shPath = join(dir, name);
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, 'utf8');
  chmodSync(shPath, 0o755);
  return shPath;
}

test('lavfi 合成片基线回归：全部音视频观察指标读数逐位一致', { skip: !HAS_MEDIA_TOOLS && '环境缺少音视频工具' }, async () => {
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
      assert.deepStrictEqual(actual[key], EXPECTED_BASELINE[key], `${key} baseline mismatch`);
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

test('Y4M 灰度流解析一致：video-energy 与 luma-ghost 均拒绝非 Cmono 头、畸形帧头与截断帧', async () => {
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

test('framecrc 显示尺寸解析一致：缺少已解码帧记录时 onTwosCadence 与 colorCountEvent 均拒绝', async () => {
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
