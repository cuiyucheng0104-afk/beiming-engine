// beiming/comp/audio.mjs（audioLock 实录优先 + VOICES 兜底）与 script-audio.mjs（锁透传/自动发现）端到端单测。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAudioLock, mixEvents, SAMPLE_RATE, writeWav } from '../../beiming/comp/audio.mjs';
import { runAudioScript } from '../../beiming/comp/script-audio.mjs';
import { CompError } from '../../beiming/comp/stitch.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const isBad = (err) => err instanceof CompError && err.code === 'usage.bad-argument';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const floatBytes = (arr) => Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
const makeEvents = (events, frames = 60, fps = '30/1') => ({ format: 'events/0.1', film: 'real-first-unit', fps, frames, events });

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-comp-real-first-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeTone(freqHz, seconds, { amp = 0.5, leadSec = 0, pan = 0 } = {}) {
  const leadN = Math.round(leadSec * SAMPLE_RATE), bodyN = Math.round(seconds * SAMPLE_RATE);
  const left = new Float32Array(leadN + bodyN), right = new Float32Array(leadN + bodyN);
  const gl = Math.sqrt((1 - pan) / 2), gr = Math.sqrt((1 + pan) / 2);
  for (let i = 0; i < bodyN; i++) {
    const t = i / SAMPLE_RATE, v = amp * Math.sin(2 * Math.PI * freqHz * t) * Math.exp(-t / 0.12);
    left[leadN + i] = v * gl; right[leadN + i] = v * gr;
  }
  return { left, right };
}

function makeMonoPcm16Wav(freqHz, seconds, sr = SAMPLE_RATE) {
  const n = Math.round(seconds * sr), pcm = Buffer.alloc(n * 2), head = Buffer.alloc(44);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    pcm.writeInt16LE(Math.round(0.45 * Math.sin(2 * Math.PI * freqHz * t) * Math.exp(-t / 0.1) * 32767), i * 2);
  }
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(sr, 24); head.writeUInt32LE(sr * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36, 'latin1'); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

describe('beiming/comp/audio.mjs：audioLock 实录优先 + 确定性 VOICES 兜底', () => {
  test('未传 audioLock 时与既有确定性 VOICES 逐样本完全一致', () => {
    const table = makeEvents([
      { id: 'ev.hit', frame: 10, sub: 0, kind: 'named', from: 'film', audio: 'hit.low', sync: 'onset' },
      { id: 'ev.step', frame: 25, sub: 0.5, kind: 'named', from: 'film', audio: 'foley.step', sync: 'pcenter' },
    ]);
    const a = mixEvents(table, { seed: 42 }), b = mixEvents(table, { seed: 42, audioLock: undefined });
    assert.ok(floatBytes(a.left).equals(floatBytes(b.left)) && floatBytes(a.right).equals(floatBytes(b.right)));
    assert.deepEqual(a.placements, b.placements);
    assert.equal('source' in a.placements[0], false);
  });

  test('合法 audioLock 精准混入 48 kHz 单/立体声实录（onset/pcenter/peak），未命中与 tier3_procedural 回落 VOICES', (t) => {
    const dir = makeTempDir(t), cacheDir = join(dir, 'audio_cache');
    mkdirSync(join(cacheDir, 'tier1_byo'), { recursive: true });
    const stereoTone = makeTone(1777, 0.25, { amp: 0.6, pan: 0.2 }), stereoBuf = writeWav(stereoTone);
    const monoBuf = makeMonoPcm16Wav(2666, 0.2), leadBuf = writeWav(makeTone(2100, 0.2, { amp: 0.7, leadSec: 0.025 }));
    const stereoRel = 'tier1_byo/id_hit.wav', monoRel = 'tier1_byo/audio_soft.wav', leadRel = 'tier1_byo/lead_pcenter.wav';
    writeFileSync(join(cacheDir, stereoRel), stereoBuf);
    writeFileSync(join(cacheDir, monoRel), monoBuf);
    writeFileSync(join(cacheDir, leadRel), leadBuf);

    const lockPath = join(dir, 'audio.lock.json');
    const lockObj = {
      schema: 'beiming.audio-lock/1', policy: 'real_first',
      entries: {
        'ev.byid': { tier: 'tier1_byo', cache_path: stereoRel, sha256: sha256(stereoBuf) },
        'hit.soft': { tier: 'tier1_byo', rel_path: monoRel, sha256: sha256(monoBuf) },
        'ev.lead': { tier: 'tier1_byo', cache_path: leadRel, sha256: sha256(leadBuf) },
        'ev.proc': { tier: 'tier3_procedural', cache_path: monoRel, sha256: sha256(monoBuf) },
      },
    };
    writeFileSync(lockPath, JSON.stringify(lockObj, null, 2));

    const table = makeEvents([
      { id: 'ev.byid', frame: 6, sub: 0, kind: 'named', from: 'film', audio: 'hit.low', sync: 'onset' },
      { id: 'ev.byaudio', frame: 20, sub: 0, kind: 'named', from: 'film', audio: 'hit.soft', sync: 'onset' },
      { id: 'ev.lead', frame: 36, sub: 0, kind: 'named', from: 'film', audio: 'hit.low', sync: 'pcenter' },
      { id: 'ev.proc', frame: 48, sub: 0, kind: 'named', from: 'film', audio: 'hit.soft', sync: 'onset' },
    ], 90);

    const mixFile = mixEvents(table, { audioLock: lockPath, seed: 7 });
    const mixLoaded = mixEvents(table, { audioLock: loadAudioLock(lockPath), seed: 7 });
    const mixObj = mixEvents(table, { audioLock: lockObj, audioLockCacheDir: cacheDir, seed: 7 });
    assert.ok(floatBytes(mixFile.left).equals(floatBytes(mixLoaded.left)) && floatBytes(mixFile.left).equals(floatBytes(mixObj.left)));

    const [p0, p1, p2, p3] = mixFile.placements;
    assert.deepEqual([p0.source, p0.tier, p0.sha256, p0.start], ['audio_lock', 'tier1_byo', sha256(stereoBuf), 9600]);
    assert.ok(Math.abs(mixFile.left[9610] - stereoTone.left[10]) < 1e-6 && Math.abs(mixFile.right[9610] - stereoTone.right[10]) < 1e-6);
    assert.equal(p1.source, 'audio_lock'); assert.equal(p1.start, 32000);
    assert.equal(mixFile.left[32005], mixFile.right[32005]); assert.ok(Math.abs(mixFile.left[32005]) > 0.05);
    const leadOffset = p2.sample - p2.start;
    assert.ok(p2.source === 'audio_lock' && leadOffset >= 1100 && leadOffset <= 1450);
    assert.equal('source' in p3, false);
    const procOnly = mixEvents(makeEvents([table.events[3]], 90), { seed: 7 });
    assert.ok(floatBytes(mixFile.left.subarray(p3.start, p3.start + 4000)).equals(floatBytes(procOnly.left.subarray(p3.start, p3.start + 4000))));

    const peakMix = mixEvents(makeEvents([table.events[2]], 90), { audioLock: lockPath, sync: 'peak' });
    let peakIdx = 0;
    for (let i = 1; i < peakMix.left.length; i++) if (Math.abs(peakMix.left[i]) > Math.abs(peakMix.left[peakIdx])) peakIdx = i;
    assert.equal(peakIdx, peakMix.placements[0].sample);
  });

  test('Fail-Closed 负向态：非法 schema、路径穿越、符号链接逃逸、SHA-256 篡改、缺文件、非 48kHz 均抛 CompError', (t) => {
    const dir = makeTempDir(t), cacheDir = join(dir, 'audio_cache');
    mkdirSync(join(cacheDir, 'tier1_byo'), { recursive: true });
    const wavBuf = writeWav(makeTone(1200, 0.1)), wavSha = sha256(wavBuf);
    writeFileSync(join(cacheDir, 'tier1_byo/ok.wav'), wavBuf);
    const ev = makeEvents([{ id: 'e1', frame: 5, sub: 0, kind: 'named', from: 'film', audio: 'hit.low', sync: 'onset' }]);
    const mk = (ent) => ({ schema: 'beiming.audio-lock/1', entries: { e1: ent } });

    assert.throws(() => mixEvents(ev, { audioLock: { schema: 'bad/1', entries: {} } }), isBad);
    assert.throws(() => mixEvents(ev, { audioLock: join(dir, 'absent.lock.json') }), isBad);
    const broken = join(dir, 'broken.json'); writeFileSync(broken, '{broken');
    assert.throws(() => loadAudioLock(broken), isBad);
    assert.throws(() => loadAudioLock({ schema: 'beiming.audio-lock/1', entries: [] }), isBad);
    assert.throws(() => loadAudioLock(mk({ tier: 'tier1_byo', cache_path: 'tier1_byo/a.wav', rel_path: 'tier1_byo/b.wav', sha256: wavSha })), isBad);

    const winDriveRel = `${String.fromCharCode(67)}:/evil.wav`;
    for (const badRel of ['../escape.wav', 'tier1_byo/../../escape.wav', '/etc/passwd', winDriveRel, 'a/./b.wav', '']) {
      assert.throws(() => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: badRel, sha256: wavSha }), audioLockCacheDir: cacheDir }), isBad);
    }
    const badSha = (wavSha[0] === '0' ? '1' : '0') + wavSha.slice(1);
    assert.throws(() => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: 'tier1_byo/ok.wav', sha256: badSha }), audioLockCacheDir: cacheDir }), isBad);
    assert.throws(() => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: 'tier1_byo/missing.wav', sha256: wavSha }), audioLockCacheDir: cacheDir }), isBad);
    assert.throws(() => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: 'tier1_byo/ok.wav', sha256: wavSha }) }), isBad);

    const wav44 = makeMonoPcm16Wav(880, 0.1, 44100);
    writeFileSync(join(cacheDir, 'tier1_byo/r44.wav'), wav44);
    assert.throws(
      () => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: 'tier1_byo/r44.wav', sha256: sha256(wav44) }), audioLockCacheDir: cacheDir }),
      (err) => isBad(err) && /beiming\/comp\/audio\.mjs/.test(err.message) && /48000|48 kHz/.test(err.message),
    );

    if (process.platform !== 'win32') {
      const outside = join(dir, 'outside.wav'); writeFileSync(outside, wavBuf);
      symlinkSync(outside, join(cacheDir, 'tier1_byo/link_escape.wav'));
      assert.throws(() => mixEvents(ev, { audioLock: mk({ tier: 'tier1_byo', rel_path: 'tier1_byo/link_escape.wav', sha256: wavSha }), audioLockCacheDir: cacheDir }), isBad);
    }
  });

  test('P1-1 回归：磁盘锁与外部普通对象伪造 raw.cacheDir 一律忽略，仅 loadAudioLock 返回对象幂等继承 cacheDir', (t) => {
    const dir = makeTempDir(t), lockDir = join(dir, 'film'), outsideDir = join(dir, 'outside');
    const expectedCache = join(lockDir, 'audio_cache');
    mkdirSync(join(expectedCache, 'tier1_byo'), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const outWav = join(outsideDir, 'secret.wav'), outBuf = writeWav(makeTone(1550, 0.12)), outSha = sha256(outBuf);
    writeFileSync(outWav, outBuf);
    const inBuf = writeWav(makeTone(1950, 0.12)), inSha = sha256(inBuf);
    writeFileSync(join(expectedCache, 'tier1_byo/legit.wav'), inBuf);
    const ev = makeEvents([{ id: 'e1', frame: 5, sub: 0, kind: 'named', from: 'film', audio: 'hit.low', sync: 'onset' }]);

    // (a) 磁盘锁伪造 cacheDir=outsideDir 与 cacheDir="/" + 去前导斜杠 rel_path：必须约束在 <lockDir>/audio_cache 内拒单
    const lockOutsidePath = join(lockDir, 'escape-dir.lock.json');
    const lockOutsideJson = {
      schema: 'beiming.audio-lock/1', policy: 'real_first', cacheDir: outsideDir,
      entries: { e1: { tier: 'tier1_byo', rel_path: 'secret.wav', sha256: outSha } },
    };
    writeFileSync(lockOutsidePath, JSON.stringify(lockOutsideJson, null, 2));
    assert.equal(loadAudioLock(lockOutsidePath).cacheDir, expectedCache);
    assert.throws(() => mixEvents(ev, { audioLock: lockOutsidePath }), isBad);

    // (b) 经 JSON.parse() 得到的普通对象（无 audioLockCacheDir）：必须忽略伪造 cacheDir 并以缺少 audioLockCacheDir 拒单
    const parsedOutside = JSON.parse(readFileSync(lockOutsidePath, 'utf8'));
    assert.equal(loadAudioLock(parsedOutside).cacheDir, null);
    assert.throws(
      () => mixEvents(ev, { audioLock: parsedOutside }),
      (err) => isBad(err) && /audioLockCacheDir/.test(err.message),
    );

    if (process.platform !== 'win32') {
      const rootRel = resolve(outWav).replace(/^\/+/, '');
      const lockRootPath = join(lockDir, 'escape-root.lock.json');
      writeFileSync(lockRootPath, JSON.stringify({
        schema: 'beiming.audio-lock/1', policy: 'real_first', cacheDir: '/',
        entries: { e1: { tier: 'tier1_byo', rel_path: rootRel, sha256: outSha } },
      }, null, 2));
      assert.equal(loadAudioLock(lockRootPath).cacheDir, expectedCache);
      assert.throws(() => mixEvents(ev, { audioLock: lockRootPath }), isBad);

      const parsedRoot = JSON.parse(readFileSync(lockRootPath, 'utf8'));
      assert.equal(loadAudioLock(parsedRoot).cacheDir, null);
      assert.throws(
        () => mixEvents(ev, { audioLock: parsedRoot }),
        (err) => isBad(err) && /audioLockCacheDir/.test(err.message),
      );
    }

    // (c) 合法 loadAudioLock(lockPath) 返回对象再次传入 mixEvents / loadAudioLock 仍幂等工作；浅拷贝或原型继承篡改 cacheDir 均失效
    const legitLockPath = join(lockDir, 'audio.lock.json');
    writeFileSync(legitLockPath, JSON.stringify({
      schema: 'beiming.audio-lock/1', policy: 'real_first',
      entries: { e1: { tier: 'tier1_byo', cache_path: 'tier1_byo/legit.wav', sha256: inSha } },
    }, null, 2));
    const loaded = loadAudioLock(legitLockPath);
    assert.equal(loaded.cacheDir, expectedCache);
    const mixFromPath = mixEvents(ev, { audioLock: legitLockPath, seed: 3 });
    const mixFromLoaded = mixEvents(ev, { audioLock: loaded, seed: 3 });
    const mixFromReloaded = mixEvents(ev, { audioLock: loadAudioLock(loaded), seed: 3 });
    assert.ok(floatBytes(mixFromPath.left).equals(floatBytes(mixFromLoaded.left)));
    assert.ok(floatBytes(mixFromPath.left).equals(floatBytes(mixFromReloaded.left)));
    assert.equal(mixFromLoaded.placements[0].source, 'audio_lock');

    const spoofedSpread = { ...loaded, cacheDir: outsideDir, entries: { e1: { tier: 'tier1_byo', rel_path: 'secret.wav', sha256: outSha } } };
    assert.equal(loadAudioLock(spoofedSpread).cacheDir, null);
    assert.throws(() => mixEvents(ev, { audioLock: spoofedSpread }), (err) => isBad(err) && /audioLockCacheDir/.test(err.message));

    assert.throws(() => { loaded.cacheDir = outsideDir; }, TypeError);
    const spoofedProto = Object.create(loaded, { cacheDir: { value: outsideDir, enumerable: true } });
    assert.equal(loadAudioLock(spoofedProto).cacheDir, null);
  });
});

describe('beiming/comp/script-audio.mjs：audioLock 透传、同目录自动发现与 BEIMING_SFX_POLICY 默认透传', () => {
  test('runAudioScript 默认透传 BEIMING_SFX_POLICY=real_first，支持显式 opts.audioLock 与同目录 audio.lock.json 自动透传', (t) => {
    const dir = makeTempDir(t), scriptPath = join(dir, 'probe_env.py');
    writeFileSync(scriptPath, [
      'import json, os, pathlib, struct, wave',
      'with wave.open(os.environ["BEIMING_AUDIO_OUT"], "wb") as w:',
      '    w.setparams((2, 2, 48000, 1600, "NONE", "")); w.writeframes(struct.pack("<3200h", *([512, -512] * 1600)))',
      'pathlib.Path("report.json").write_text(json.dumps({"lock": os.environ.get("BEIMING_AUDIO_LOCK"), "policy": os.environ.get("BEIMING_SFX_POLICY")}), encoding="utf-8")',
    ].join('\n'));
    const events = { format: 'events/0.1', film: 'env-probe', fps: '30/1', frames: 1, events: [] };
    const savedLock = process.env.BEIMING_AUDIO_LOCK, savedPolicy = process.env.BEIMING_SFX_POLICY;
    delete process.env.BEIMING_AUDIO_LOCK; delete process.env.BEIMING_SFX_POLICY;
    t.after(() => {
      if (savedLock !== undefined) process.env.BEIMING_AUDIO_LOCK = savedLock; else delete process.env.BEIMING_AUDIO_LOCK;
      if (savedPolicy !== undefined) process.env.BEIMING_SFX_POLICY = savedPolicy; else delete process.env.BEIMING_SFX_POLICY;
    });

    const rDef = runAudioScript({ script: scriptPath, events, outPath: join(dir, 'o1', 'a.wav'), expectedFrames: 1, fps: '30/1' });
    assert.deepEqual(rDef.report, { lock: null, policy: 'real_first' });

    const siblingLock = join(dir, 'audio.lock.json');
    writeFileSync(siblingLock, '{"schema":"beiming.audio-lock/1","entries":{}}\n');
    const rAuto = runAudioScript({ script: scriptPath, events, outPath: join(dir, 'o2', 'a.wav'), expectedFrames: 1, fps: '30/1' });
    assert.deepEqual(rAuto.report, { lock: siblingLock, policy: 'real_first' });

    const explicitLock = join(dir, 'custom.lock.json');
    writeFileSync(explicitLock, '{"schema":"beiming.audio-lock/1","entries":{}}\n');
    const rExp = runAudioScript({
      script: scriptPath, events, outPath: join(dir, 'o3', 'a.wav'), expectedFrames: 1, fps: '30/1',
      audioLock: explicitLock, env: { BEIMING_SFX_POLICY: 'gpu_bne_first' },
    });
    assert.deepEqual(rExp.report, { lock: explicitLock, policy: 'gpu_bne_first' });

    for (const badLock of ['', '   ', 123, 'bad\0lock.json']) {
      assert.throws(() => runAudioScript({ script: scriptPath, events, outPath: join(dir, 'o4', 'a.wav'), audioLock: badLock }), isBad);
    }
  });

  test('P2-2 回归：同目录悬空符号链接 audio.lock.json 必须注入 BEIMING_AUDIO_LOCK 并由下游 Fail-Closed 拒单', (t) => {
    if (process.platform === 'win32') return;
    const dir = makeTempDir(t);
    const probeScript = join(dir, 'probe_dangling.py');
    writeFileSync(probeScript, [
      'import json, os, pathlib, struct, wave',
      'with wave.open(os.environ["BEIMING_AUDIO_OUT"], "wb") as w:',
      '    w.setparams((2, 2, 48000, 1600, "NONE", "")); w.writeframes(struct.pack("<3200h", *([256, -256] * 1600)))',
      'pathlib.Path("report.json").write_text(json.dumps({"lock": os.environ.get("BEIMING_AUDIO_LOCK")}), encoding="utf-8")',
    ].join('\n'));
    const cueScript = join(dir, 'cue_dangling.py');
    writeFileSync(cueScript, [
      'import os, struct, wave',
      'from engine.audio.resolve_sfx import load_template_cue',
      'load_template_cue("sun-break", "bronze bell")',
      'with wave.open(os.environ["BEIMING_AUDIO_OUT"], "wb") as w:',
      '    w.setparams((2, 2, 48000, 1600, "NONE", "")); w.writeframes(struct.pack("<3200h", *([256, -256] * 1600)))',
    ].join('\n'));

    const danglingLock = join(dir, 'audio.lock.json');
    symlinkSync(join(dir, 'missing-target.lock.json'), danglingLock);
    const events = { format: 'events/0.1', film: 'dangling-lock', fps: '30/1', frames: 1, events: [] };
    const savedLock = process.env.BEIMING_AUDIO_LOCK;
    delete process.env.BEIMING_AUDIO_LOCK;
    t.after(() => {
      if (savedLock !== undefined) process.env.BEIMING_AUDIO_LOCK = savedLock; else delete process.env.BEIMING_AUDIO_LOCK;
    });

    const rProbe = runAudioScript({ script: probeScript, events, outPath: join(dir, 'o1', 'a.wav'), expectedFrames: 1, fps: '30/1' });
    assert.equal(rProbe.report.lock, danglingLock);

    const pyPath = process.env.PYTHONPATH ? `${REPO_ROOT}${delimiter}${process.env.PYTHONPATH}` : REPO_ROOT;
    assert.throws(
      () => runAudioScript({
        script: cueScript, events, outPath: join(dir, 'o2', 'a.wav'), expectedFrames: 1, fps: '30/1',
        env: { PYTHONPATH: pyPath },
      }),
      (err) => err instanceof CompError && err.code === 'failure.audio-script' && /AudioLockError/.test(err.message),
    );
  });
});
