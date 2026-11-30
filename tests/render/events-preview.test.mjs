// 事件采集稀疏遥测对齐与预览后端事件表读取测试：
//   1. events.mjs --telemetry：AUDIO_TELEMETRY 仅在部分帧输出的稀疏通道按帧下标写入，长度恒等于 nFrames，
//      缺省帧补 0，且全帧有输出的常规通道结果不变；
//   2. preview.mjs scanFilmState：兼容读取 events.mjs 写出的 { dur, ev } 对象型 events.json（含运行目录与影片目录），
//      同时保持历史数组型 events.json 与异常输入的既有行为。
//   node --test tests/render/events-preview.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { miniRepo, run } from './helpers.mjs';
import { browserOk } from '../ci/browser.mjs';
import { scanFilmState } from '../../engine/render/lib/preview.mjs';

const browserSkip = !browserOk ? '没有 Playwright 浏览器（npm run setup）' : false;

function makeWavHeader(numSamples = 480, sampleRate = 48000, numChannels = 2) {
  const bytesPerSample = 2;
  const dataBytes = numSamples * numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

test('events.mjs --telemetry：稀疏 AUDIO_TELEMETRY 通道按帧下标对齐到 nFrames，常规密集通道不变', { skip: browserSkip, timeout: 60_000 }, async () => {
  const m = miniRepo(null, 'sparse-telemetry');
  const outDir = path.join(m.base, 'out');
  try {
    fs.mkdirSync(m.film, { recursive: true });
    fs.writeFileSync(path.join(m.film, 'index.html'), [
      '<!doctype html>',
      '<html lang="zh-CN"><head><meta charset="utf-8"><title>稀疏遥测测试片</title>',
      '<style>html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}</style></head><body>',
      '<canvas id="c"></canvas>',
      '<script>',
      'const c = document.getElementById("c");',
      'c.width = innerWidth; c.height = innerHeight;',
      'const g = c.getContext("2d");',
      'window.FPS = 8;',
      'window.DUR = 1;',
      'window.EV = [{ t: 0.25, cue: "hit-a" }, { t: 0.625, cue: "hit-b" }];',
      'window.render = t => {',
      '  const f = Math.round(t * window.FPS);',
      '  g.fillStyle = "#101820";',
      '  g.fillRect(0, 0, c.width, c.height);',
      '  g.fillStyle = "#e0c080";',
      '  g.fillRect((f * 4) % Math.max(8, c.width - 8), 8, 8, 8);',
      '};',
      'window.AUDIO_TELEMETRY = (_t, f) => {',
      '  const actor = { dense: +(f * 0.1 + 0.05).toFixed(5) };',
      '  if (f === 0) actor.sparse = 1;',
      '  if (f === 5) { actor.sparse = 2; actor.lateOnly = 3.25; }',
      '  if (f === 2) actor.partial = 0.5;',
      '  if (f === 3) actor.partial = Number.NaN;',
      '  if (f === 4) actor.partial = Number.POSITIVE_INFINITY;',
      '  if (f === 6) actor.partial = -0.25;',
      '  return { actor };',
      '};',
      'window.render(0);',
      'window.READY = true;',
      '</script></body></html>',
    ].join('\n'), 'utf8');

    const res = await run(
      m.script('events.mjs'),
      [m.film, '--telemetry', '--size', '64x64', '--telemetry-scale', '2', '--out', outDir, '--json'],
      { cwd: m.repo, timeout: 45_000 },
    );
    assert.equal(res.code, 0, `events.mjs 应成功退出：\n${res.log}`);
    assert.deepEqual(res.leftovers, [], 'events.mjs 退出后不应残留浏览器或子进程');

    const kinPath = path.join(outDir, 'kinematics.json');
    assert.ok(fs.existsSync(kinPath), '应写出 kinematics.json');
    const kin = JSON.parse(fs.readFileSync(kinPath, 'utf8'));
    const actor = kin.tracks?.actor;
    assert.ok(actor, 'kinematics.json 应包含 actor 遥测轨道');

    // 稀疏通道（仅第 0、5 帧有输出）必须长度为 8 且落在下标 0、5，其余补 0
    assert.equal(actor.sparse.length, 8);
    assert.deepEqual(actor.sparse, [1, 0, 0, 0, 0, 2, 0, 0]);

    // 晚出现且尾帧无输出的稀疏通道也必须补齐到 nFrames
    assert.equal(actor.lateOnly.length, 8);
    assert.deepEqual(actor.lateOnly, [0, 0, 0, 0, 0, 3.25, 0, 0]);

    // 中途夹杂非有限数值的稀疏通道保持帧位准确，非有限帧为 0
    assert.equal(actor.partial.length, 8);
    assert.deepEqual(actor.partial, [0, 0, 0.5, 0, 0, 0, -0.25, 0]);

    // 每帧都有输出的常规通道必须逐元素保持原样
    assert.equal(actor.dense.length, 8);
    assert.deepEqual(actor.dense, [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75]);

    // 顺带确认 events.mjs 写出的对象型 events.json 可被 preview.mjs scanFilmState 正确读回
    const evPath = path.join(outDir, 'events.json');
    const evObj = JSON.parse(fs.readFileSync(evPath, 'utf8'));
    assert.equal(evObj.dur, 1);
    assert.ok(Array.isArray(evObj.ev));
    fs.copyFileSync(evPath, path.join(m.film, 'events.json'));
    fs.writeFileSync(path.join(m.film, 'film.json'), JSON.stringify({
      schemaVersion: 2,
      id: 'sparse-telemetry',
      title: '稀疏遥测测试片',
      route: 'c',
      output: { fps: 8, frameCount: 8 },
    }), 'utf8');
    const state = scanFilmState({ root: m.repo, repoRoot: m.repo, filmDir: m.film, relDir: 'films/sparse-telemetry' });
    assert.deepEqual(state.events, [
      { id: 'hit-a', frame: 2, t: 0.25, shot: null, label: 'hit-a' },
      { id: 'hit-b', frame: 5, t: 0.625, shot: null, label: 'hit-b' },
    ]);
  } finally {
    m.cleanup();
  }
});

test('preview.mjs scanFilmState：兼容读取 { dur, ev } 对象型 events.json，并保持数组型与异常输入行为', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-prev-ev-')));
  try {
    // 1. 影片目录里的对象型 events.json（events.mjs 标准输出结构）
    const objDir = path.join(root, 'films', 'obj-ev');
    fs.mkdirSync(objDir, { recursive: true });
    fs.writeFileSync(path.join(objDir, 'film.json'), JSON.stringify({
      schemaVersion: 2,
      id: 'obj-ev',
      title: '对象事件表测试',
      output: { fps: 24, frameCount: 48 },
    }), 'utf8');
    fs.writeFileSync(path.join(objDir, 'events.json'), JSON.stringify({
      dur: 2,
      ev: [
        { t: 0.25, cue: 'ink-touch' },
        { t: 1.25, id: 'seal-land' },
        { t: -0.5, cue: 'negative-ignored' },
        { t: 0.5 },
      ],
    }), 'utf8');

    const objState = scanFilmState({ root, repoRoot: root, filmDir: objDir, relDir: 'films/obj-ev' });
    assert.deepEqual(objState.events, [
      { id: 'ink-touch', frame: 6, t: 0.25, shot: null, label: 'ink-touch' },
      { id: 'seal-land', frame: 30, t: 1.25, shot: null, label: 'seal-land' },
    ]);

    // 2. 运行目录 out/<run-id>/events.json 里的对象型事件表优先于影片目录
    const runDir = path.join(objDir, 'out', 'run-01');
    fs.mkdirSync(path.join(runDir, 'audio'), { recursive: true });
    fs.writeFileSync(path.join(objDir, 'out', 'latest'), 'run-01\n', 'utf8');
    fs.writeFileSync(path.join(runDir, 'audio', 'mix.wav'), makeWavHeader(480));
    fs.writeFileSync(path.join(runDir, 'events.json'), JSON.stringify({
      dur: 2,
      ev: [{ t: 0.5, cue: 'run-cue' }],
    }), 'utf8');

    const runState = scanFilmState({ root, repoRoot: root, filmDir: objDir, relDir: 'films/obj-ev' });
    assert.deepEqual(runState.events, [
      { id: 'run-cue', frame: 12, t: 0.5, shot: null, label: 'run-cue' },
    ]);

    // 3. 历史数组型 events.json 行为保持逐字节一致
    const arrDir = path.join(root, 'films', 'arr-ev');
    fs.mkdirSync(arrDir, { recursive: true });
    fs.writeFileSync(path.join(arrDir, 'film.json'), JSON.stringify({
      schemaVersion: 2,
      id: 'arr-ev',
      output: { fps: 24, frameCount: 48 },
    }), 'utf8');
    fs.writeFileSync(path.join(arrDir, 'events.json'), JSON.stringify([
      { t: 0.25, cue: 'legacy-a' },
      { t: 1.5, id: 'legacy-b' },
    ]), 'utf8');

    const arrState = scanFilmState({ root, repoRoot: root, filmDir: arrDir, relDir: 'films/arr-ev' });
    assert.deepEqual(arrState.events, [
      { id: 'legacy-a', frame: 6, t: 0.25, shot: null, label: 'legacy-a' },
      { id: 'legacy-b', frame: 36, t: 1.5, shot: null, label: 'legacy-b' },
    ]);

    // 4. 异常对象（缺少数组 ev）静默退回空列表，不抛错
    const badDir = path.join(root, 'films', 'bad-ev');
    fs.mkdirSync(badDir, { recursive: true });
    fs.writeFileSync(path.join(badDir, 'film.json'), JSON.stringify({
      schemaVersion: 2,
      id: 'bad-ev',
      output: { fps: 24, frameCount: 48 },
    }), 'utf8');
    fs.writeFileSync(path.join(badDir, 'events.json'), JSON.stringify({ dur: 2, ev: 'invalid' }), 'utf8');

    const badState = scanFilmState({ root, repoRoot: root, filmDir: badDir, relDir: 'films/bad-ev' });
    assert.deepEqual(badState.events, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
