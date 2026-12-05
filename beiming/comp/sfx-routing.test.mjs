// comp 默认声源路由接线测试：runAudioScript 给声音脚本的默认环境（real_first、离线透传、不带在线凭据），
// 以及默认路径在 BEIMING_SFX_OFFLINE=1 下经 resolve_sfx 选材时零网络、不回落在线 fetcher。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SFX_POLICY, SFX_POLICIES, runAudioScript, sfxRoutingEnv } from './script-audio.mjs';
import { CompError } from './stitch.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const isCode = (code) => (err) => err instanceof CompError && err.code === code;

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'beiming-comp-sfx-routing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** 写一个 48 kHz 立体声 16 bit 的最小 WAV（1600 样本 = 30fps 下 1 帧），并把 probe 落到脚本同目录。 */
const EMIT_WAV = [
  'import os, pathlib, struct',
  'pcm = struct.pack("<3200h", *([1024, -1024] * 1600))',
  'fmt = struct.pack("<4sIHHIIHH", b"fmt ", 16, 1, 2, 48000, 48000 * 4, 4, 16)',
  'data = struct.pack("<4sI", b"data", len(pcm)) + pcm',
  'body = b"WAVE" + fmt + data',
  'head = struct.pack("<4sI", b"RIFF", len(body))',
  'pathlib.Path(os.environ["BEIMING_AUDIO_OUT"]).write_bytes(head + body)',
];

const EVENTS = { format: 'events/0.1', film: 'sfx-routing', fps: '30/1', frames: 1, events: [] };

describe('sfxRoutingEnv：comp 默认声源路由接线', () => {
  test('缺省取 real_first，只认白名单', () => {
    assert.equal(DEFAULT_SFX_POLICY, 'real_first');
    assert.deepEqual([...SFX_POLICIES], ['real_first', 'gpu_bne_first']);
    assert.equal(sfxRoutingEnv({}).BEIMING_SFX_POLICY, 'real_first');
    assert.equal(sfxRoutingEnv({ BEIMING_SFX_POLICY: '  ' }).BEIMING_SFX_POLICY, 'real_first');
    assert.equal(sfxRoutingEnv({ BEIMING_SFX_POLICY: 'GPU_BNE_FIRST' }).BEIMING_SFX_POLICY, 'gpu_bne_first');
  });

  test('非法策略 Fail-Closed', () => {
    assert.throws(() => sfxRoutingEnv({ BEIMING_SFX_POLICY: 'freesound_first' }), isCode('usage.bad-argument'));
  });

  test('离线透传并去掉在线凭据；在线时原样保留', () => {
    const off = sfxRoutingEnv({ BEIMING_SFX_OFFLINE: '1', FREESOUND_TOKEN: 'secret' });
    assert.equal(off.BEIMING_SFX_OFFLINE, '1');
    assert.ok(!Object.hasOwn(off, 'FREESOUND_TOKEN') || off.FREESOUND_TOKEN === undefined, '离线时不得把在线凭据带进声音脚本');
    const on = sfxRoutingEnv({ FREESOUND_TOKEN: 'secret' });
    assert.equal(on.BEIMING_SFX_OFFLINE, '');
    assert.ok(!Object.hasOwn(on, 'FREESOUND_TOKEN'));
  });
});

describe('runAudioScript 默认接线', () => {
  test('声音脚本拿到的默认策略是 real_first，离线时不带在线凭据', (t) => {
    const dir = makeTempDir(t);
    const probe = join(dir, 'probe.json');
    const scriptPath = join(dir, 'probe-env.py');
    writeFileSync(scriptPath, [
      'import json, os, pathlib',
      ...EMIT_WAV,
      `pathlib.Path(${JSON.stringify(probe)}).write_text(json.dumps({`,
      '    "policy": os.environ.get("BEIMING_SFX_POLICY"),',
      '    "offline": os.environ.get("BEIMING_SFX_OFFLINE"),',
      '    "token": os.environ.get("FREESOUND_TOKEN"),',
      '}), encoding="utf-8")',
      '',
    ].join('\n'));

    runAudioScript({
      script: scriptPath, events: EVENTS, outPath: join(dir, 'out.wav'), expectedFrames: 1, fps: '30/1',
      env: { BEIMING_SFX_OFFLINE: '1', FREESOUND_TOKEN: 'secret' },
    });
    const seen = JSON.parse(readFileSync(probe, 'utf8'));
    assert.equal(seen.policy, 'real_first');
    assert.equal(seen.offline, '1');
    assert.equal(seen.token, null, '离线时子进程不得拿到在线凭据');
  });

  test('非法 BEIMING_SFX_POLICY 在起子进程前拒收', (t) => {
    const dir = makeTempDir(t);
    const scriptPath = join(dir, 'noop.py');
    writeFileSync(scriptPath, [...EMIT_WAV, ''].join('\n'));
    assert.throws(
      () => runAudioScript({
        script: scriptPath, events: EVENTS, outPath: join(dir, 'out.wav'), expectedFrames: 1, fps: '30/1',
        env: { BEIMING_SFX_POLICY: 'online_first' },
      }),
      isCode('usage.bad-argument'),
    );
  });

  test('默认路径经 resolve_sfx 选材：离线零网络、不回落在线 fetcher，并写出 audio.lock.json', (t) => {
    const dir = makeTempDir(t);
    const probe = join(dir, 'resolve.json');
    const lock = join(dir, 'audio.lock.json');
    const scriptPath = join(dir, 'resolve-sfx.py');
    writeFileSync(scriptPath, [
      'import json, os, pathlib, socket, sys',
      `sys.path.insert(0, ${JSON.stringify(REPO_ROOT)})`,
      'attempts = []',
      'def deny(*a, **k):',
      '    attempts.append(1)',
      '    raise RuntimeError("离线时不得访问网络")',
      'socket.socket = deny',
      'socket.create_connection = deny',
      'socket.getaddrinfo = deny',
      'from engine.audio.resolve_sfx import resolve_sfx',
      `r = resolve_sfx("bronze bell", cue_id="probe:bell", lock_path=${JSON.stringify(lock)},`,
      `                  cache_dir=${JSON.stringify(join(dir, 'sfx-cache'))}, freesound_fetcher=None, offline=True, seed=7, duration_s=0.5)`,
      `pathlib.Path(${JSON.stringify(probe)}).write_text(json.dumps({`,
      '    "tier": r.tier, "policy": r.policy, "networkAttempts": len(attempts),',
      '    "lockWritten": pathlib.Path(' + JSON.stringify(lock) + ').is_file(),',
      '}), encoding="utf-8")',
      ...EMIT_WAV,
      '',
    ].join('\n'));

    runAudioScript({
      script: scriptPath, events: EVENTS, outPath: join(dir, 'out.wav'), expectedFrames: 1, fps: '30/1',
      env: { BEIMING_SFX_OFFLINE: '1' },
    });
    const seen = JSON.parse(readFileSync(probe, 'utf8'));
    assert.equal(seen.policy, 'real_first');
    assert.equal(seen.networkAttempts, 0, '离线时零网络');
    assert.notEqual(seen.tier, 'tier2_freesound', '离线时不得回落在线 fetcher');
    assert.equal(seen.lockWritten, true, '应写出确定性资产锁');
  });
});
