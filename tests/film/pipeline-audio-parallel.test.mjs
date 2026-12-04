// 出片编排 · 音频缓存精准隔离（mix@3）与 (mix -> cuecheck) || video/pathtrace 并发解耦及早停单测。
//   node --test tests/film/pipeline-audio-parallel.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { mix as buildMix, pageSteps } from '../../engine/render/build.mjs';
import { pathtraceSteps } from '../../tools/film/lib/pathtrace-steps.mjs';
import { runSteps, stepIds } from '../../tools/film/lib/pipeline.mjs';
import { EXIT, FilmError } from '../../tools/film/lib/exit.mjs';
import { fileHash, hashJson, hashTree } from '../../tools/film/lib/repo.mjs';
import { Legacy } from '../../tools/film/lib/legacy.mjs';

const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pipe-par-'));
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function awaitHandshake(promise, label, guardMs = 5000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`handshake timeout: ${label}`)), guardMs); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
}

function sleep(ms, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('aborted'));
    const onAbort = () => { clearTimeout(timer); reject(signal.reason || new Error('aborted')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function makeCtx(root, filmDir, outRoot, runId, rawFilm, extra = {}) {
  const runDir = path.join(outRoot, runId), work = path.join(runDir, 'work'), logs = path.join(runDir, 'logs');
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(logs, { recursive: true });
  return {
    kind: 'build', opts: { noQa: true, timeout: 60, stall: 60 },
    film: { id: 'demo', dir: filmDir, pageDir: filmDir, relDir: 'films/demo', pathBase: filmDir, raw: rawFilm, cuecheck: rawFilm.cuecheck || null },
    audio: { mode: 'script', path: path.join(filmDir, 'mix.py') },
    profile: { id: 'web-1080p24', custom: false },
    width: 1920, height: 1080, fps: 24, frames: 48, outRoot,
    run: { id: runId, dir: runDir, work, logs },
    tools: { python: 'Python 3.12.0' }, env: { ...process.env },
    art: {}, meta: {}, steps: [], timing: {}, warnings: [], notes: [], currentStep: null,
    legacy: new Legacy(path.join(work, 'legacy-backup')),
    rel: p => path.relative(root, p).split(path.sep).join('/'),
    fileHash, hashJson, hashTree,
    logFile: step => path.join(logs, `${step}.log`), relLog: step => `logs/${step}.log`,
    log: () => {}, warn: () => {}, note: () => {},
    fail: (code, short, message, hint) => { throw new FilmError(code, short, message, hint); },
    py: args => ['python3', args], media: { FFPROBE: () => 'ffprobe' },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    ...extra,
  };
}

test('1. Audio Cache Key Isolation (mix@3 + audio.lock.json)：改视觉文件命中缓存，改音频输入必失效且透传 BEIMING_AUDIO_LOCK', async () => {
  const root = mkTmp();
  try {
    const filmDir = path.join(root, 'films', 'demo'), outRoot = path.join(root, 'out');
    fs.mkdirSync(path.join(filmDir, 'audio'), { recursive: true });
    fs.writeFileSync(path.join(filmDir, 'index.html'), '<html><body>v1</body></html>\n');
    fs.writeFileSync(path.join(filmDir, 'style.css'), 'body { color: #111; }\n');
    fs.writeFileSync(path.join(filmDir, 'shader.glsl'), 'void main() { gl_FragColor = vec4(1.0); }\n');
    fs.writeFileSync(path.join(filmDir, 'mix.py'), 'print("mix v1")\n');
    fs.writeFileSync(path.join(filmDir, 'audio', 'helper.py'), 'GAIN = 1.0\n');
    fs.writeFileSync(path.join(filmDir, 'audio.lock.json'), JSON.stringify({ schema: 1, items: [{ id: 's1', sha256: 'aaa' }] }) + '\n');
    const eventsFile = path.join(root, 'events.json'), timelineFile = path.join(root, 'timeline.json');
    fs.writeFileSync(eventsFile, JSON.stringify({ events: [{ id: 'hit', t: 1.0 }] }) + '\n');
    fs.writeFileSync(timelineFile, JSON.stringify({ fps: 24, secs: [0, 0.5, 1.0] }) + '\n');
    const rawFilm = {
      schemaVersion: 2, id: 'demo', dur: 2, fps: 24, size: [1920, 1080],
      output: { profile: 'web-1080p24', width: 1920, height: 1080, fps: 24, frameCount: 48 },
      shots: [{ id: 'S1', in: 0, out: 48, lookPreset: 'v1' }],
      audio: { mode: 'script', script: 'mix.py', targetLUFS: -14 },
      events: [{ id: 'hit', frame: 24 }], style: { id: 'ink', version: 1 },
    };

    let mixRuns = 0;
    const mixStep = {
      ...buildMix,
      async run(ctx) {
        mixRuns++;
        const out = path.join(ctx.run.dir, 'audio', 'mix.wav');
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, `WAV-RUN-${mixRuns}`);
        return { runs: mixRuns };
      },
    };
    const art = () => ({ events: eventsFile, timeline: timelineFile });

    const ctx1 = makeCtx(root, filmDir, outRoot, 'run-1', rawFilm, { art: art() });
    const k1 = buildMix.key(ctx1);
    await runSteps(ctx1, [mixStep]);
    assert.equal(mixRuns, 1);
    assert.equal(ctx1.steps[0].status, 'done');

    // 修改纯视觉文件与纯视觉 film.json 字段：mix.key 不变且 O(1) 命中缓存
    fs.writeFileSync(path.join(filmDir, 'shader.glsl'), 'void main() { gl_FragColor = vec4(0.2, 0.4, 0.8, 1.0); }\n');
    fs.writeFileSync(path.join(filmDir, 'index.html'), '<html><body>v2-relight</body></html>\n');
    fs.writeFileSync(path.join(filmDir, 'style.css'), 'body { color: #eee; background: #000; }\n');
    const rawVisual = { ...rawFilm, size: [1280, 720], output: { ...rawFilm.output, width: 1280, height: 720 }, shots: [{ id: 'S1', in: 0, out: 48, lookPreset: 'v2' }], style: { id: 'ink', version: 2 } };
    const ctx2 = makeCtx(root, filmDir, outRoot, 'run-2', rawVisual, { art: art(), width: 1280, height: 720 });
    assert.equal(buildMix.key(ctx2), k1, '改着色器/HTML/CSS 与画幅/纯视觉配置不应使无对白作品 mix.key 失效');
    await runSteps(ctx2, [mixStep]);
    assert.equal(ctx2.steps[0].status, 'cached');
    assert.equal(mixRuns, 1);

    // 改 audio.lock.json / events.json / mix.py / audio 子树：mix.key 必变并重跑
    fs.writeFileSync(path.join(filmDir, 'audio.lock.json'), JSON.stringify({ schema: 1, items: [{ id: 's1', sha256: 'bbb' }] }) + '\n');
    const ctx3 = makeCtx(root, filmDir, outRoot, 'run-3', rawFilm, { art: art() });
    const k3 = buildMix.key(ctx3);
    assert.notEqual(k3, k1);
    await runSteps(ctx3, [mixStep]);
    assert.equal(ctx3.steps[0].status, 'done');
    assert.equal(mixRuns, 2);

    fs.writeFileSync(eventsFile, JSON.stringify({ events: [{ id: 'hit', t: 1.25 }] }) + '\n');
    const ctx4 = makeCtx(root, filmDir, outRoot, 'run-4', rawFilm, { art: art() });
    const k4 = buildMix.key(ctx4);
    assert.notEqual(k4, k3);
    await runSteps(ctx4, [mixStep]);
    assert.equal(ctx4.steps[0].status, 'done');
    assert.equal(mixRuns, 3);

    fs.writeFileSync(path.join(filmDir, 'mix.py'), 'print("mix v2")\n');
    const ctx5 = makeCtx(root, filmDir, outRoot, 'run-5', rawFilm, { art: art() });
    const k5 = buildMix.key(ctx5);
    assert.notEqual(k5, k4);
    await runSteps(ctx5, [mixStep]);
    assert.equal(ctx5.steps[0].status, 'done');
    assert.equal(mixRuns, 4);

    fs.writeFileSync(path.join(filmDir, 'audio', 'helper.py'), 'GAIN = 0.5\n');
    assert.notEqual(buildMix.key(makeCtx(root, filmDir, outRoot, 'run-5b', rawFilm, { art: art() })), k5);

    // dialogue.json 引用 audio/ 外的录音文件：替换录音内容必须改变 mix.key 并触发重混，畸形 JSON 不崩溃
    fs.mkdirSync(path.join(filmDir, 'recordings'), { recursive: true });
    const recFile = path.join(filmDir, 'recordings', 'take.wav');
    fs.writeFileSync(recFile, 'RIFF-TAKE-1');
    fs.writeFileSync(path.join(filmDir, 'dialogue.json'), JSON.stringify({
      schema: 'beiming.dialogue/1', speakers: { narrator: { provider: 'synthetic' } },
      lines: [{ id: 'L1', speaker: 'narrator', text: '测试台词', at: 0, audio: 'recordings/take.wav' }],
    }) + '\n');
    const ctxDlg1 = makeCtx(root, filmDir, outRoot, 'run-dlg-1', rawFilm, { art: art() }), kDlg1 = buildMix.key(ctxDlg1);
    assert.notEqual(buildMix.key(makeCtx(root, filmDir, outRoot, 'run-dlg-size', rawFilm, { art: art(), width: 1080, height: 1920 })), kDlg1, '启用 dialogue.json 时改画幅必须使 mix.key 失效');
    const rawDlgOff = { ...rawFilm, audio: { ...rawFilm.audio, dialogue: false } };
    assert.equal(buildMix.key(makeCtx(root, filmDir, outRoot, 'run-dlg-off-a', rawDlgOff, { art: art() })), buildMix.key(makeCtx(root, filmDir, outRoot, 'run-dlg-off-b', rawDlgOff, { art: art(), width: 1080, height: 1920 })), '禁用 dialogue 时改画幅不应使 mix.key 失效');
    await runSteps(ctxDlg1, [mixStep]);
    assert.deepEqual([ctxDlg1.steps[0].status, mixRuns], ['done', 5]);
    fs.writeFileSync(recFile, 'RIFF-TAKE-2-RETAKE');
    const ctxDlg2 = makeCtx(root, filmDir, outRoot, 'run-dlg-2', rawFilm, { art: art() }), kDlg2 = buildMix.key(ctxDlg2);
    assert.notEqual(kDlg2, kDlg1, '替换 dialogue.json 引用的外部录音必须使 mix.key 失效');
    await runSteps(ctxDlg2, [mixStep]);
    assert.deepEqual([ctxDlg2.steps[0].status, mixRuns], ['done', 6]);
    fs.writeFileSync(path.join(filmDir, 'dialogue.json'), '{ malformed json');
    assert.equal(typeof buildMix.key(makeCtx(root, filmDir, outRoot, 'run-dlg-bad', rawFilm, { art: art() })), 'string');
    fs.rmSync(path.join(filmDir, 'dialogue.json'));

    // 验证 mix.run 透传 BEIMING_AUDIO_LOCK 与 signal
    const ac = new AbortController();
    let seenLockEnv = null, seenSignal = null;
    const ctxEnv = makeCtx(root, filmDir, outRoot, 'run-env', rawFilm, {
      signal: ac.signal, art: art(),
      exec: async (cmd, _args, o = {}) => {
        if (cmd === 'python3') {
          seenLockEnv = o.env?.BEIMING_AUDIO_LOCK || null;
          seenSignal = o.signal || null;
          fs.writeFileSync(o.env.BEIMING_AUDIO_OUT, 'RIFF');
          return { code: 0, stdout: '', stderr: '' };
        }
        return { code: 0, stdout: JSON.stringify({ streams: [{ codec_type: 'audio', sample_rate: '48000', channels: 2 }], format: { duration: '2.0' } }), stderr: '' };
      },
    });
    try {
      await buildMix.run(ctxEnv);
      assert.equal(seenLockEnv, path.resolve(filmDir, 'audio.lock.json'));
      assert.equal(seenSignal, ac.signal);
    } finally { ctxEnv.legacy.restore(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('2. Fork-Join Parallel Pipeline：A/C 与 D 路线拓扑标注无回归，双支路因果握手证明真并行且保持规范步骤序', async () => {
  assert.deepEqual(stepIds(pageSteps({ kind: 'build' })), ['probe', 'mix', 'cuecheck', 'video', 'mux']);
  assert.deepEqual(stepIds(pageSteps({ kind: 'animatic' })), ['probe', 'mix', 'video', 'preview']);
  assert.deepEqual(stepIds(pathtraceSteps({ kind: 'build' })), ['preflight', 'bundle', 'mix', 'cuecheck', 'pathtrace', 'mux']);
  assert.deepEqual(stepIds(pathtraceSteps({ kind: 'animatic' })), ['preflight', 'bundle', 'mix', 'pathtrace', 'preview']);
  const ptBuild = Object.fromEntries(pathtraceSteps({ kind: 'build' }).map(s => [s.id, s]));
  assert.deepEqual([ptBuild.mix.parallelGroup, ptBuild.mix.parallelBranch, ptBuild.cuecheck.parallelBranch, ptBuild.pathtrace.parallelGroup, ptBuild.pathtrace.parallelBranch],
    ['audio-video', 'audio', 'audio', 'audio-video', 'video']);

  const root = mkTmp();
  try {
    const filmDir = path.join(root, 'films', 'demo'), outRoot = path.join(root, 'out');
    fs.mkdirSync(filmDir, { recursive: true });
    const ctx = makeCtx(root, filmDir, outRoot, 'run-par', {});
    const mixEntered = defer(), videoEntered = defer(), trace = [];
    const steps = [
      { id: 'probe', title: 'probe', async run() { trace.push('probe'); return {}; } },
      { id: 'mix', title: 'mix', parallelGroup: 'audio-video', parallelBranch: 'audio', async run(c) { assert.equal(c.currentStep, 'mix'); trace.push('mix:enter'); mixEntered.resolve(); await awaitHandshake(videoEntered.promise, 'videoEntered'); c.art.mix = 'mix.wav'; trace.push('mix:exit'); return {}; } },
      { id: 'cuecheck', title: 'cuecheck', parallelGroup: 'audio-video', parallelBranch: 'audio', async run(c) { assert.equal(c.art.mix, 'mix.wav'); assert.equal(c.currentStep, 'cuecheck'); trace.push('cuecheck'); return {}; } },
      { id: 'video', title: 'video', parallelGroup: 'audio-video', parallelBranch: 'video', async run(c) { assert.equal(c.currentStep, 'video'); trace.push('video:enter'); videoEntered.resolve(); await awaitHandshake(mixEntered.promise, 'mixEntered'); c.gpu = 'MockGPU'; c.art.video = 'video.mp4'; trace.push('video:exit'); return {}; } },
      { id: 'mux', title: 'mux', async run(c) { assert.equal(c.art.mix, 'mix.wav'); assert.equal(c.art.video, 'video.mp4'); trace.push('mux'); return {}; } },
    ];
    const res = await runSteps(ctx, steps);
    assert.equal(res.complete, true);
    assert.deepEqual(ctx.steps.map(s => s.id), ['probe', 'mix', 'cuecheck', 'video', 'mux']);
    assert.ok(typeof ctx.timing.parallelSavedSeconds === 'number' && ctx.timing.parallelSavedSeconds >= 0);
    assert.equal(ctx.gpu, 'MockGPU');
    assert.ok(trace[0] === 'probe' && trace.at(-1) === 'mux');
    assert.ok(trace.indexOf('mix:enter') < trace.indexOf('video:exit') && trace.indexOf('video:enter') < trace.indexOf('mix:exit') && trace.indexOf('mix:exit') < trace.indexOf('cuecheck'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('3. Fail-Fast Cooperative Cancellation：cuecheck 失败因果触发 video 中止监听并抛出原始错误，mux 不执行', async () => {
  const root = mkTmp();
  try {
    const filmDir = path.join(root, 'films', 'demo'), outRoot = path.join(root, 'out');
    fs.mkdirSync(filmDir, { recursive: true });
    const ctx = makeCtx(root, filmDir, outRoot, 'run-abort', {});
    const videoEntered = defer();
    let videoSignal = null, abortListenerFired = false, videoFinishedNormalWork = false, muxRan = false;
    const cueErr = new FilmError(EXIT.CONTRACT, 'cuecheck-failed', '声画拍点核对不通过（CUECHECK FAIL）');
    const steps = [
      { id: 'probe', title: 'probe', async run() { return {}; } },
      { id: 'mix', title: 'mix', parallelGroup: 'audio-video', parallelBranch: 'audio', async run() { await awaitHandshake(videoEntered.promise, 'videoEntered'); return {}; } },
      { id: 'cuecheck', title: 'cuecheck', parallelGroup: 'audio-video', parallelBranch: 'audio', async run() { throw cueErr; } },
      { id: 'video', title: 'video', parallelGroup: 'audio-video', parallelBranch: 'video', async run(c) {
        videoSignal = c.signal;
        await awaitHandshake(new Promise((_resolve, reject) => {
          const onAbort = () => { abortListenerFired = true; reject(c.signal.reason || new Error('aborted')); };
          if (c.signal?.aborted) return onAbort();
          c.signal?.addEventListener('abort', onAbort, { once: true });
          videoEntered.resolve();
        }), 'videoAbort');
        videoFinishedNormalWork = true;
        return {};
      } },
      { id: 'mux', title: 'mux', async run() { muxRan = true; return {}; } },
    ];
    await assert.rejects(() => runSteps(ctx, steps), err => err === cueErr && err.exitCode === EXIT.CONTRACT && err.short === 'cuecheck-failed');
    assert.equal(videoSignal?.aborted, true);
    assert.equal(abortListenerFired, true);
    assert.equal(videoFinishedNormalWork, false);
    assert.equal(muxRan, false);
    assert.equal(ctx.currentStep, 'cuecheck');
    assert.deepEqual(ctx.steps.map(s => s.id), ['probe', 'mix', 'cuecheck']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('4. 兼容性与逃生开关：--to cuecheck、--from video、--from mux 与 BEIMING_PIPELINE_SERIAL=1 零回归', async () => {
  const root = mkTmp();
  try {
    const filmDir = path.join(root, 'films', 'demo'), outRoot = path.join(root, 'out');
    fs.mkdirSync(filmDir, { recursive: true });
    const ran = [];
    const makeSteps = (delayMs = 0) => [
      { id: 'probe', title: 'probe', async run() { ran.push('probe'); return {}; } },
      { id: 'mix', title: 'mix', parallelGroup: 'audio-video', parallelBranch: 'audio', key: () => 'mix-k', outputs: () => ({ mix: 'audio/mix.wav' }), async run(c) { ran.push('mix'); if (delayMs) await sleep(delayMs); fs.mkdirSync(path.join(c.run.dir, 'audio'), { recursive: true }); fs.writeFileSync(path.join(c.run.dir, 'audio', 'mix.wav'), 'wav'); return {}; } },
      { id: 'cuecheck', title: 'cuecheck', parallelGroup: 'audio-video', parallelBranch: 'audio', key: () => 'cue-k', outputs: () => ({ cue: 'audio/cuecheck.txt' }), async run(c) { ran.push('cuecheck'); if (delayMs) await sleep(delayMs); fs.writeFileSync(path.join(c.run.dir, 'audio', 'cuecheck.txt'), 'CUECHECK OK'); return {}; } },
      { id: 'video', title: 'video', parallelGroup: 'audio-video', parallelBranch: 'video', key: () => 'vid-k', outputs: () => ({ video: 'work/video.mp4' }), async run(c) { ran.push('video'); if (delayMs) await sleep(delayMs); fs.writeFileSync(path.join(c.run.dir, 'work', 'video.mp4'), 'mp4'); return {}; } },
      { id: 'mux', title: 'mux', async run() { ran.push('mux'); return {}; } },
    ];

    await assert.rejects(
      () => runSteps(makeCtx(root, filmDir, outRoot, 'run-miss', {}), makeSteps(), { from: 'video' }),
      err => err instanceof FilmError && err.exitCode === EXIT.USAGE && err.short === 'from-needs-cache',
    );
    assert.deepEqual(ran, ['probe']);

    ran.length = 0;
    const ctxToCue = makeCtx(root, filmDir, outRoot, 'run-to-cue', {});
    assert.equal((await runSteps(ctxToCue, makeSteps(), { to: 'cuecheck' })).complete, false);
    assert.deepEqual(ran, ['probe', 'mix', 'cuecheck']);
    assert.deepEqual(ctxToCue.steps.map(s => s.id), ['probe', 'mix', 'cuecheck']);

    ran.length = 0;
    const ctxFromVid = makeCtx(root, filmDir, outRoot, 'run-from-vid', {});
    assert.equal((await runSteps(ctxFromVid, makeSteps(), { from: 'video' })).complete, true);
    assert.deepEqual(ran, ['probe', 'video', 'mux']);
    assert.equal(ctxFromVid.steps.find(s => s.id === 'mix')?.status, 'cached');
    assert.equal(ctxFromVid.steps.find(s => s.id === 'cuecheck')?.status, 'cached');

    ran.length = 0;
    const ctxFromMux = makeCtx(root, filmDir, outRoot, 'run-from-mux', {});
    assert.equal((await runSteps(ctxFromMux, makeSteps(), { from: 'mux' })).complete, true);
    assert.deepEqual(ran, ['probe', 'mux']);
    assert.equal(ctxFromMux.steps.find(s => s.id === 'video')?.status, 'cached');

    const prevSerial = process.env.BEIMING_PIPELINE_SERIAL;
    process.env.BEIMING_PIPELINE_SERIAL = '1';
    try {
      ran.length = 0;
      const ctxSerial = makeCtx(root, filmDir, outRoot, 'run-serial', {});
      const t0 = performance.now();
      await runSteps(ctxSerial, makeSteps(70), { noCache: true });
      assert.deepEqual(ran, ['probe', 'mix', 'cuecheck', 'video', 'mux']);
      assert.ok(performance.now() - t0 >= 190);
      assert.equal(ctxSerial.timing.parallelSavedSeconds, undefined);
    } finally {
      if (prevSerial === undefined) delete process.env.BEIMING_PIPELINE_SERIAL;
      else process.env.BEIMING_PIPELINE_SERIAL = prevSerial;
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
