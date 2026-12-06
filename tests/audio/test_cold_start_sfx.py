# -*- coding: utf-8 -*-
"""Step 0 洁净室冷启动端到端音频测试：resolve_sfx + audio.lock.json + 混音母带 + QA 门禁 + 配置强校验回归。"""
from __future__ import annotations
import contextlib, importlib, json, multiprocessing, os, sqlite3, shutil, subprocess, sys, tempfile, threading, time, unittest  # noqa: E401
from pathlib import Path, PureWindowsPath
from unittest import mock
import numpy as np, soundfile as sf  # noqa: E401
if str(REPO_ROOT := Path(__file__).resolve().parents[2]) not in sys.path: sys.path.insert(0, str(REPO_ROOT))
from engine.audio import AudioLock, AudioLockError, POLICY_GPU_BNE_FIRST, POLICY_REAL_FIRST, ResolvedSfx, bne, dsp, mixing, prepare_audio_lock, qa, resolve_from_lock_only, resolve_sfx, sfx_library  # noqa: E402
rmod = importlib.import_module('engine.audio.resolve_sfx')
from engine.audio import _env  # noqa: E402
from engine.audio.bne.codec import pack_bne  # noqa: E402
from tools.verify_provenance import _scan_text_for_private_leaks  # noqa: E402
def _clean_env(tmp_cache: Path, *, offline: bool = True) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if k not in ('BEIMING_SFX_CONFIG', 'BEIMING_SFX_ROOT', 'BEIMING_SFX_REMOTE', 'FREESOUND_TOKEN', 'BEIMING_SFX_POLICY', 'BEIMING_SFX_OFFLINE')}
    env['BEIMING_SFX_CACHE'] = str(tmp_cache)
    if offline: env['BEIMING_SFX_OFFLINE'] = '1'
    return env
@contextlib.contextmanager
def _isolated(cache_name: str = 'c', *, offline: bool = True):
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        with mock.patch.dict(os.environ, _clean_env(root / cache_name, offline=offline), clear=True), mock.patch.object(sfx_library, 'default_config_path', return_value=root / 'none.json'): yield root
def _write_wav(path: Path, dur_s: float = 0.4, freq_hz: float = 520.0, sr: int = 48000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True); t = np.arange(int(round(dur_s * sr))) / float(sr)
    st = dsp.fade(dsp.stereo(0.45 * np.sin(2.0 * np.pi * freq_hz * t) * np.exp(-4.5 * t), 0.0), 0.004, 0.015); st[0], st[-1] = 0.0, 0.0; sf.write(str(path), st, sr, subtype='PCM_24'); return path
def _write_minimal_bne(path: Path, n: int = 14400, seed: int = 7, extra: dict | None = None) -> Path:
    g = np.random.default_rng(seed)
    z = {'sr': np.int32(48000), 'n': np.int32(n), 'nfft': np.int32(2048), 'hop': np.int32(512), 'nb': np.int32(28), 'seed': np.int32(seed), 'use_modal': np.int32(1), 'exc': np.array(json.dumps([{'kind': 'white'}, {'kind': 'sparse', 'p': 0.01}])), 'env_group': np.array([0, 1], np.int32), 'noise_A_all': np.exp(g.standard_normal((2, 128)) * 0.3 - 4).astype(np.float16), 'noise_EQ': np.exp(g.standard_normal(1025) * 0.1).astype(np.float16), 'noise_Gg': (g.standard_normal((28, 8)) * 0.5 - 2).astype(np.float16), 'noise_Gs': (g.standard_normal((28, 8)) * 0.5 - 3).astype(np.float16), 'mod_f': np.array([320.0, 880.0, 2400.0], np.float32), 'mod_alpha': np.array([12.0, 18.0, 9.0], np.float16), 'mod_A': np.array([0.04, 0.03, 0.015], np.float16), 'mod_phi': np.array([0.2, 1.1, 2.3], np.float16), 'mod_tau': np.array([0.0, 0.001, 0.0005], np.float32), 'mod_t0': np.float32(0.0)}
    if extra: z.update(extra)
    path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(pack_bne(z)); return path
def _write_dual_bne(bank: Path, stem: str, *, c_n: int = 14400, ext: str = '.bne') -> tuple[Path, Path]:
    ev = {'c_n': np.int32(c_n), 'ev_off': np.array([0] if c_n > 0 else [], np.int32), 'ev_len': np.array([min(1024, c_n)] if c_n > 0 else [], np.int32), 'ev_cpos': np.array([0] if c_n > 0 else [], np.int32)}
    return _write_minimal_bne(bank / f'{stem}_tex{ext}', n=14400, seed=5, extra=ev), _write_minimal_bne(bank / f'{stem}_evt{ext}', n=14400, seed=6)
def _start_byo_worker(barrier):
    global _cold_barrier
    _cold_barrier = barrier


def _resolve_cold_byo(args):
    cache, config, lock_path, cue = args
    _cold_barrier.wait(timeout=30)
    result = resolve_sfx('iron latch', cue_id=cue, cache_dir=cache, sfx_config=config, lock_path=lock_path)
    return os.getpid(), result.tier, result.sha256


def _resolve_after_signal(pipe, cache, config):
    pipe.send(True)
    pipe.close()
    return resolve_sfx('iron latch', cache_dir=cache, sfx_config=config).tier


class ColdStartSfxTest(unittest.TestCase):
    def test_clean_room_cold_start_three_micro_scenes_qa_and_wallclock(self):
        scenes = [
            ('macro_mechanical', [('mech_latch', 'mechanical clockwork gear latch click', 'mechanical', 0.08, 0.55, 11), ('mech_shutter', 'metal shutter ratchet snap', 'mechanical', 0.68, 0.50, 12), ('mech_coin', 'brass coin bounce clatter', 'mechanical', 1.22, 0.65, 13)]),
            ('indoor_foley', [('indoor_pour', 'pouring water into ceramic cup', 'foley', 0.05, 1.20, 21), ('indoor_cut', 'scissors shearing xuan paper', 'foley', 0.72, 0.30, 22), ('indoor_knock', 'wooden table hollow knock', 'foley', 1.30, 0.55, 23)]),
            ('outdoor_composite', [('outdoor_bed', 'outdoor forest wind dry leaves ambience', 'ambience', 0.00, 1.95, 31), ('outdoor_steps', 'gravel footsteps foley walking', 'foley', 0.35, 0.85, 32), ('outdoor_gust', 'distant wind whoosh passby', 'whoosh', 1.10, 0.75, 33)]),
        ]
        dur_s, fps, frames = 2.0, 24, 48; n_samp = dsp.N(dur_s)
        with _isolated('sfx_cache') as root:
            for scene_name, specs in scenes:
                sc_dir = root / scene_name; lock_p, cache_d = sc_dir / 'audio.lock.json', sc_dir / 'audio_cache'
                cues = [{'cue_id': c, 'query': q, 'category': cat, 'duration_s': d, 'seed': sd} for c, q, cat, _, d, sd in specs]
                t0_cold = time.perf_counter(); resolved = prepare_audio_lock(cues, lock_p, cache_dir=cache_d); mix = np.zeros((n_samp, 2), dtype=np.float64)
                for cid, _q, _cat, onset, _d, _sd in specs:
                    res = resolved[cid]
                    self.assertIsInstance(res, ResolvedSfx); self.assertEqual((res.tier, res.license, res.cache_hit), ('tier3_procedural', 'procedural-generated', False))
                    wav_data, sr = sf.read(res.path, dtype='float64', always_2d=True); self.assertEqual(sr, dsp.SR); mix += mixing.at(wav_data, onset, n_samp)
                master, _diag = mixing.master_chain(mix, target_lufs=-14.0, max_tp=-1.5); out_wav = sc_dir / f'{scene_name}_master.wav'
                sf.write(str(out_wav), master, dsp.SR, subtype='PCM_24'); cold_ms = (time.perf_counter() - t0_cold) * 1000.0
                self.assertEqual(_scan_text_for_private_leaks('audio.lock.json', lock_p.read_text(encoding='utf-8'), '.json'), [])
                checks, _info = qa.analyze(str(out_wav), fps=fps, frames=frames, target_lufs=-14.0, tol_lu=1.0, max_tp=-1.0); by_id = {c['id']: c for c in checks}
                self.assertEqual([c['id'] for c in checks if c['severity'] == 'hard' and c['status'] == 'fail'], [])
                lufs_v, tp_v, bal = by_id['audio.loudness']['evidence']['integrated'], by_id['audio.truepeak']['evidence']['truePeakDbTP'], by_id['audio.balance']
                self.assertTrue(-15.0 <= lufs_v <= -13.0); self.assertLessEqual(tp_v, -1.0); self.assertEqual((bal['status'], bal['evidence']['skewWindows']), ('pass', 0))
                t0_lock = time.perf_counter()
                for cid, *_ in specs:
                    hit = resolve_from_lock_only(lock_p, cid, cache_dir=cache_d)
                    self.assertEqual((hit.tier, hit.cache_hit, hit.sha256), ('tier0_lock', True, resolved[cid].sha256))
                lock_ms = (time.perf_counter() - t0_lock) * 1000.0
                print(f'[COLD_START_QA] scene={scene_name} lufs={lufs_v:.2f} dBTP={tp_v:.2f} bal_skew={bal["evidence"]["maxSustainedSkewDb"]:.2f}dB cold_ms={cold_ms:.1f} lock_hit_ms={lock_ms:.2f}')
                self.assertTrue(0.0 < lock_ms < cold_ms)
    def test_lock_reuse_zero_rescan_and_fail_closed_security(self):
        with _isolated() as root:
            lock_p, cache_d = root / 'audio.lock.json', root / 'audio_cache'
            r1 = resolve_sfx('mechanical latch click', cue_id='c1', lock_path=lock_p, cache_dir=cache_d, seed=5, duration_s=0.35); self.assertEqual((r1.tier, r1.cache_hit), ('tier3_procedural', False))
            with mock.patch.object(sfx_library, 'scan_roots', side_effect=AssertionError('must not scan')), mock.patch.object(sfx_library, 'search', side_effect=AssertionError('must not search')):
                r2, r3 = resolve_sfx('mechanical latch click', cue_id='c1', lock_path=lock_p, cache_dir=cache_d, seed=5, duration_s=0.35), resolve_from_lock_only(lock_p, 'c1', cache_dir=cache_d)
            self.assertEqual((r2.tier, r2.cache_hit, r2.sha256), ('tier0_lock', True, r1.sha256)); self.assertEqual((r3.tier, r3.cache_hit, r3.sha256), ('tier0_lock', True, r1.sha256))
            with self.assertRaises(AudioLockError): resolve_from_lock_only(lock_p, 'missing_cue', cache_dir=cache_d)
            data = json.loads(lock_p.read_text(encoding='utf-8')); orig_sha = data['entries']['c1']['sha256']
            data['entries']['c1']['sha256'] = ('0' if orig_sha[0] != '0' else '1') + orig_sha[1:]; lock_p.write_text(json.dumps(data), encoding='utf-8')
            with self.assertRaises(AudioLockError): resolve_sfx('mechanical latch click', cue_id='c1', lock_path=lock_p, cache_dir=cache_d, seed=5, duration_s=0.35)
            with self.assertRaises(AudioLockError): resolve_from_lock_only(lock_p, 'c1', cache_dir=cache_d)
            data['entries']['c1'].update({'sha256': orig_sha, 'cache_path': '../escape.wav'}); lock_p.write_text(json.dumps(data), encoding='utf-8')
            with self.assertRaises(AudioLockError): AudioLock.load_lock(lock_p)
            data['entries']['c1']['cache_path'] = Path(r1.path).resolve().relative_to(Path(cache_d).resolve()).as_posix(); AudioLock.save_lock(lock_p, data); Path(r1.path).write_bytes(Path(r1.path).read_bytes() + b'tamper')
            with self.assertRaises(AudioLockError): resolve_from_lock_only(lock_p, 'c1', cache_dir=cache_d)
    def test_policy_routing_byo_bne_freesound_judge_and_invalid_policy(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td); byo_dir, bne_dir, cfg_p = root / 'byo_lib', root / 'bne_bank', root / 'sfx.json'
            _write_wav(byo_dir / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.4, freq_hz=640.0); _write_minimal_bne(bne_dir / 'iron_latch.bne', n=14400, seed=9)
            sfx_library.write_config([{'name': 'local_cc0', 'path': str(byo_dir), 'license': 'cc0', 'weight': 1.0}], config_path=cfg_p, cache_dir=str(root / 'byo_cache'))
            sfx_library.scan_roots(config_path=cfg_p, cache_dir=root / 'byo_cache')
            with mock.patch.dict(os.environ, {**_clean_env(root / 'byo_cache', offline=False), 'BEIMING_SFX_CONFIG': str(cfg_p)}, clear=True):
                r_byo = resolve_sfx('iron latch', cue_id='iron_latch', policy=POLICY_REAL_FIRST, lock_path=root / 'real.lock.json', cache_dir=root / 'cache_real', sfx_config=cfg_p, bne_bank_dir=bne_dir)
                self.assertEqual((r_byo.tier, r_byo.license), ('tier1_byo', 'cc0'))
                self.assertEqual(resolve_sfx('iron latch', cache_dir=root / 'cache_rej', sfx_config=cfg_p, judge_fn=lambda _p: {'ok': False, 'physics_hard_fail': True}).tier, 'tier3_procedural')
                with mock.patch.dict(os.environ, {'BEIMING_SFX_POLICY': POLICY_GPU_BNE_FIRST}):
                    self.assertEqual(resolve_sfx('iron latch', cue_id='iron_latch', cache_dir=root / 'cache_bne_nolic', sfx_config={'roots': []}, bne_bank_dir=bne_dir, seed=7).tier, 'tier3_procedural')
                    r_bne = resolve_sfx('iron latch', cue_id='iron_latch', lock_path=root / 'bne.lock.json', cache_dir=root / 'cache_bne', sfx_config=cfg_p, bne_bank_dir=bne_dir, bne_license='cc0', seed=7)
                self.assertEqual((r_bne.tier, r_bne.source_id, r_bne.license), ('tier1_bne', 'bne:iron_latch', 'cc0'))
                fs_wav, calls = _write_wav(root / 'fs_src.wav', dur_s=0.3, freq_hz=440.0), []
                def fake_fs(query, **_kw): calls.append(query); return {'path': str(fs_wav), 'source_id': 'fs_demo_1', 'license': 'cc0'}
                self.assertEqual(resolve_sfx('unmatched_xyz', cache_dir=root / 'c_off', sfx_config=cfg_p, freesound_fetcher=fake_fs, offline=True).tier, 'tier3_procedural'); self.assertEqual(calls, [])
                self.assertEqual(resolve_sfx('unmatched_xyz', cache_dir=root / 'c_on', sfx_config=cfg_p, freesound_fetcher=fake_fs, offline=False).tier, 'tier2_freesound'); self.assertEqual(len(calls), 1)
                with self.assertRaises(ValueError): resolve_sfx('iron latch', policy='unknown_policy')
                with mock.patch.dict(os.environ, {'BEIMING_SFX_POLICY': 'bad_env_policy'}):
                    with self.assertRaises(ValueError): resolve_sfx('iron latch')
    def test_sfx_library_strict_str_and_reject_bool_weight(self):
        for bad in ({'name': 'x', 'path': {'a': 1}, 'license': 'cc0', 'weight': True}, {'name': 'x', 'path': '/mnt/sfx', 'license': 'cc0', 'weight': True}, {'name': 'x', 'path': '/mnt/sfx', 'license': 'cc0', 'weight': False}, {'name': 123, 'path': '/mnt/sfx', 'license': 'cc0', 'weight': 1.0}, {'name': 'x', 'path': '/mnt/sfx', 'license': ['cc0'], 'weight': 1.0}):
            with self.assertRaises(sfx_library.SfxConfigError, msg=repr(bad)): sfx_library.validate_root_entry(bad)
        for v in ({'a': 1}, ['p'], 42, True, None):
            with self.assertRaises(sfx_library.SfxConfigError): sfx_library.normalize_root_path(v)
            with self.assertRaises(sfx_library.SfxConfigError): sfx_library.validate_license(v)
    def test_freesound_rejects_missing_or_disallowed_license_and_measures_duration(self):
        with _isolated(offline=False) as root:
            fs_wav, seen = _write_wav(root / 'fs_03.wav', dur_s=0.3, freq_hz=440.0), []
            for idx, bad_ret in enumerate((str(fs_wav), fs_wav, {'path': str(fs_wav)}, {'path': str(fs_wav), 'license': ''}, {'path': str(fs_wav), 'license': 'cc-by-nc'})):
                lp = root / f'bad_{idx}.lock.json'
                r = resolve_sfx('unmatched_lic', cue_id=f'b{idx}', lock_path=lp, cache_dir=root / f'cb{idx}', freesound_fetcher=lambda query, _r=bad_ret, **_kw: (seen.append(query) or _r), offline=False)
                self.assertEqual((r.tier, r.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(AudioLock.load_lock(lp).entries[f'b{idx}']['license'], 'procedural-generated')
            self.assertEqual(len(seen), 5); lp_ok, cd_ok = root / 'dur.lock.json', root / 'cd_ok'
            r_ok = resolve_sfx('unmatched_dur', cue_id='fs_dur', lock_path=lp_ok, cache_dir=cd_ok, offline=False, freesound_fetcher=lambda query, **_kw: {'path': str(fs_wav), 'source_id': 'fs_03', 'license': 'cc0'})
            self.assertEqual((r_ok.tier, r_ok.license), ('tier2_freesound', 'cc0'))
            self.assertAlmostEqual(r_ok.duration_s, 0.3, places=2); self.assertAlmostEqual(resolve_from_lock_only(lp_ok, 'fs_dur', cache_dir=cd_ok).duration_s, 0.3, places=2)
    def test_content_addressed_cache_preserves_old_cue_and_honors_explicit_byo_roots(self):
        with _isolated('def_c') as root:
            lib_a, lib_b = root / 'lib_a', root / 'lib_b'; wav_a = _write_wav(lib_a / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=520.0); _write_wav(lib_b / 'Mechanical' / 'iron_latch_02.wav', dur_s=0.45, freq_hz=760.0)
            ra, rb, lp, cd = {'name': 'lib_a', 'path': str(lib_a), 'license': 'cc0', 'weight': 1.0}, {'name': 'lib_b', 'path': str(lib_b), 'license': 'byo-commercial', 'weight': 1.0}, root / 'audio.lock.json', root / 'cache'
            sfx_library.scan_roots([ra], cache_dir=cd); sfx_library.scan_roots([ra], cache_dir=root / 'def_c')
            r_old = resolve_sfx('iron latch', cue_id='old', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]}); old_bytes = Path(r_old.path).read_bytes(); _write_wav(wav_a, dur_s=0.5, freq_hz=880.0)
            r_new = resolve_sfx('iron latch', cue_id='new', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertNotEqual(r_old.path, r_new.path); self.assertNotEqual(r_old.sha256, r_new.sha256); self.assertIn(r_old.sha256[:16], Path(r_old.path).name); self.assertIn(r_new.sha256[:16], Path(r_new.path).name)
            old_hit = resolve_from_lock_only(lp, 'old', cache_dir=cd); self.assertEqual((old_hit.sha256, Path(old_hit.path).read_bytes()), (r_old.sha256, old_bytes))
            self.assertAlmostEqual(resolve_from_lock_only(lp, 'new', cache_dir=cd).duration_s, 0.5, places=2)
            r_b = resolve_sfx('iron latch', cache_dir=cd, sfx_config={'roots': [rb]}); self.assertEqual((r_b.tier, r_b.license, r_b.meta.get('source_root')), ('tier1_byo', 'byo-commercial', 'lib_b'))
            r_bp = resolve_sfx('iron latch', cache_dir=cd, sfx_config=sfx_library.write_config([rb], config_path=root / 'sfx_b.json'))
            self.assertEqual((r_bp.tier, r_bp.license, r_bp.meta.get('source_root')), ('tier1_byo', 'byo-commercial', 'lib_b')); self.assertEqual(resolve_sfx('iron latch', cache_dir=cd, sfx_config={'roots': []}).tier, 'tier3_procedural')
    def test_nested_subdir_change_invalidates_scoped_index_and_reuses_fresh_cache(self):
        with _isolated('def_c') as root:
            lib, lp, cd = root / 'lib', root / 'audio.lock.json', root / 'cache'; _write_wav(lib / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=520.0)
            ra = {'name': 'lib', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}; r1 = resolve_sfx('iron latch', cue_id='init', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]}); self.assertEqual(r1.tier, 'tier1_byo')
            _write_wav(lib / 'Mechanical' / 'copper_bell.wav', dur_s=0.4, freq_hz=720.0); r2 = resolve_sfx('copper bell', cue_id='bell', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((r2.tier, r2.license), ('tier1_byo', 'cc0')); self.assertNotEqual(r2.source_id, r1.source_id); self.assertEqual(resolve_from_lock_only(lp, 'bell', cache_dir=cd).sha256, r2.sha256)
            _write_wav(lib / 'Mechanical' / 'bronze_gong.wav', dur_s=0.45, freq_hz=310.0); sfx_library.scan_roots([ra], cache_dir=cd, incremental=True)
            with mock.patch.object(sfx_library, 'scan_roots', side_effect=AssertionError('must reuse fresh cache_dir')): r3 = resolve_sfx('bronze gong', cue_id='gong', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((r3.tier, r3.license), ('tier1_byo', 'cc0')); self.assertNotIn(r3.source_id, (r1.source_id, r2.source_id)); self.assertEqual(resolve_from_lock_only(lp, 'gong', cache_dir=cd).sha256, r3.sha256)
    def test_zero_byte_fetcher_and_byo_rejected_from_lock(self):
        with _isolated(offline=False) as root:
            zero_wav, lp, cd, seen = root / 'empty.wav', root / 'zero.lock.json', root / 'cd_zero', []; zero_wav.write_bytes(b'')
            r = resolve_sfx('unmatched_zero', cue_id='z1', lock_path=lp, cache_dir=cd, judge_fn=None, offline=False, freesound_fetcher=lambda query, **_kw: (seen.append(query) or {'path': str(zero_wav), 'source_id': 'fs_zero', 'license': 'cc0'}))
            self.assertEqual(len(seen), 1); self.assertEqual((r.tier, r.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(AudioLock.load_lock(lp).entries['z1']['tier'], 'tier3_procedural'); self.assertGreater(Path(r.path).stat().st_size, 0); self.assertEqual(resolve_from_lock_only(lp, 'z1', cache_dir=cd).sha256, r.sha256)
            lib = root / 'lib_z'; _write_wav(lib / 'Mechanical' / 'iron_latch_z.wav', dur_s=0.35, freq_hz=520.0); zero_in_lib = lib / 'Mechanical' / 'empty_in_lib.wav'; zero_in_lib.write_bytes(b'')
            ra, lp_b, cd_b = {'name': 'lib_z', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}, root / 'bz.lock.json', root / 'cd_bz'
            with mock.patch.object(sfx_library, 'resolve', return_value=str(zero_in_lib)): rb = resolve_sfx('iron latch', cue_id='bz', lock_path=lp_b, cache_dir=cd_b, sfx_config={'roots': [ra]}, judge_fn=None)
            self.assertEqual((rb.tier, rb.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(resolve_from_lock_only(lp_b, 'bz', cache_dir=cd_b).sha256, rb.sha256)
    def test_bne_requires_explicit_allowed_license(self):
        with _isolated() as root:
            bank = root / 'bne_bank'; b1 = _write_minimal_bne(bank / 'sub' / 'brass_bolt.bne', n=9600, seed=3)
            self.assertEqual(resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c0', bne_bank_dir=bank).tier, 'tier3_procedural')
            r_arg = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'arg.lock.json', cache_dir=root / 'c1', bne_bank_dir=bank, bne_license='cc0')
            self.assertEqual((r_arg.tier, r_arg.license), ('tier1_bne', 'cc0')); self.assertEqual(resolve_from_lock_only(root / 'arg.lock.json', 'brass_bolt', cache_dir=root / 'c1').license, 'cc0')
            (bank / 'manifest.json').write_text(json.dumps({'sub/brass_bolt.bne': {'license': 'owner-confirmed'}}), encoding='utf-8')
            r_man = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'man.lock.json', cache_dir=root / 'c2', bne_bank_dir=bank)
            self.assertEqual((r_man.tier, r_man.license), ('tier1_bne', 'owner-confirmed'))
            b1.with_name('brass_bolt.meta.json').write_text(json.dumps({'license': 'byo-commercial'}), encoding='utf-8')
            self.assertEqual(resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c3', bne_bank_dir=bank).tier, 'tier3_procedural')
            (bank / 'manifest.json').unlink()
            r_meta = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'meta.lock.json', cache_dir=root / 'c4', bne_bank_dir=bank)
            self.assertEqual((r_meta.tier, r_meta.license), ('tier1_bne', 'byo-commercial')); self.assertEqual(resolve_from_lock_only(root / 'meta.lock.json', 'brass_bolt', cache_dir=root / 'c4').license, 'byo-commercial')
    def test_corrupt_fetcher_and_byo_wav_rejected_and_falls_back(self):
        with _isolated(offline=False) as root:
            bad_riff, bad_html, seen = root / 'bad_riff.wav', root / 'bad_html.wav', []
            bad_riff.write_bytes(b'RIFF\x7c\x00\x00\x00WAVE' + b'\x00' * 120); bad_html.write_text('<html><body>502 Bad Gateway</body></html>', encoding='utf-8')
            for tag, fp in (('riff', bad_riff), ('html', bad_html)):
                lp, cd = root / f'{tag}.lock.json', root / f'cd_{tag}'
                r = resolve_sfx('unmatched_corrupt', cue_id=f'c_{tag}', lock_path=lp, cache_dir=cd, judge_fn=None, offline=False, freesound_fetcher=lambda query, _p=fp, **_kw: (seen.append(query) or {'path': str(_p), 'source_id': f'fs_{tag}', 'license': 'cc0'}))
                self.assertEqual((r.tier, r.license), ('tier3_procedural', 'procedural-generated')); self.assertGreater(r.duration_s, 0.0); self.assertEqual(resolve_from_lock_only(lp, f'c_{tag}', cache_dir=cd).sha256, r.sha256)
            self.assertEqual(len(seen), 2)
            lib = root / 'lib_bad'; _write_wav(lib / 'Mechanical' / 'iron_latch_ok.wav', dur_s=0.3, freq_hz=520.0); bad_in_lib = lib / 'Mechanical' / 'bad_in_lib.wav'; bad_in_lib.write_bytes(bad_riff.read_bytes())
            with mock.patch.object(sfx_library, 'resolve', return_value=str(bad_in_lib)):
                rb = resolve_sfx('iron latch', cue_id='cb', lock_path=root / 'cb.lock.json', cache_dir=root / 'cd_cb', sfx_config={'roots': [{'name': 'lb', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}]}, judge_fn=None)
            self.assertEqual((rb.tier, rb.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(resolve_from_lock_only(root / 'cb.lock.json', 'cb', cache_dir=root / 'cd_cb').sha256, rb.sha256)
    def test_stage_file_recovers_tampered_cached_asset(self):
        with _isolated() as root:
            lib, lp, cd = root / 'lib_t', root / 't.lock.json', root / 'cd_t'; src = _write_wav(lib / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=580.0); orig = src.read_bytes()
            ra = {'name': 'lib_t', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}; r1 = resolve_sfx('iron latch', cue_id='t1', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual(Path(r1.path).read_bytes(), orig); Path(r1.path).write_bytes(b'TAMPERED_STAGED_BYTES')
            r2 = resolve_sfx('iron latch', cue_id='t2', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((r2.tier, r2.path, r2.sha256), ('tier1_byo', r1.path, r1.sha256)); self.assertEqual(Path(r2.path).read_bytes(), orig); self.assertEqual(resolve_from_lock_only(lp, 't2', cache_dir=cd).sha256, r1.sha256)
    def test_byo_corrupt_wav_avoids_rescan_until_subdir_changes(self):
        with _isolated('def_c') as root:
            lib, lp, cd = root / 'lib_mix', root / 'mix.lock.json', root / 'cd_mix'; _write_wav(lib / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=520.0)
            (lib / 'Mechanical' / 'corrupt_noise.wav').write_bytes(b'RIFF\x7c\x00\x00\x00WAVE' + b'\x00' * 120); ra = {'name': 'lib_mix', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}
            with mock.patch.object(sfx_library, 'scan_roots', wraps=sfx_library.scan_roots) as spy:
                for i in range(3): self.assertEqual(resolve_sfx('iron latch', cue_id=f'm{i}', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]}).tier, 'tier1_byo')
                self.assertEqual(spy.call_count, 1)
                _write_wav(lib / 'Mechanical' / 'nested' / 'silver_chime.wav', dur_s=0.35, freq_hz=880.0)
                r_new = resolve_sfx('silver chime', cue_id='m_new', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
                self.assertEqual((spy.call_count, r_new.tier), (2, 'tier1_byo')); self.assertEqual(resolve_from_lock_only(lp, 'm_new', cache_dir=cd).sha256, r_new.sha256)
    def test_p1_1_meta_allowlist_and_sensitive_leak_scan(self):
        with _isolated(offline=False) as root:
            ip, bad_home, sec = '.'.join(('192', '168', '1', '9')), '/' + 'home' + '/alice/priv.wav', 'SECRET' + '_KEY_123'
            bad_url, fs_wav, lib = f'https://u:p@{ip}/x.wav', _write_wav(root / 'fs.wav', dur_s=0.3), root / 'byo'
            _write_wav(lib / 'Mechanical' / 'iron_latch.wav', dur_s=0.3)
            lp_byo, lp_fs = root / 'byo.lock.json', root / 'fs.lock.json'
            r_byo = resolve_sfx('iron latch', cue_id='byo1', lock_path=lp_byo, cache_dir=root / 'cb', sfx_config={'roots': [{'name': 'clean_lib', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}]})
            self.assertEqual(r_byo.tier, 'tier1_byo'); self.assertEqual(_scan_text_for_private_leaks('byo.lock.json', lp_byo.read_text(encoding='utf-8'), '.json'), [])
            r_fs = resolve_sfx('unmatched_sec', cue_id='fs1', lock_path=lp_fs, cache_dir=root / 'cf', offline=False, freesound_fetcher=lambda query, **_kw: {'path': str(fs_wav), 'source_id': bad_url, 'license': 'cc0', 'meta': {'api_key': sec, 'url': bad_url, 'author': bad_home, 'title': 'ok_tone', 'tags': ['metal', bad_url]}})
            txt = lp_fs.read_text(encoding='utf-8'); self.assertEqual((r_fs.tier, r_fs.meta), ('tier2_freesound', {'title': 'ok_tone', 'tags': ['metal']}))
            for tok in (sec, 'api_key', ip, 'u:p@', bad_home): self.assertNotIn(tok, txt)
            self.assertEqual(_scan_text_for_private_leaks('fs.lock.json', txt, '.json'), [])
            with self.assertRaises(AudioLockError): AudioLock.save_lock(root / 'bad_sid.lock.json', {'schema': 'beiming.audio-lock/1', 'policy': 'real_first', 'entries': {'x': {'cache_path': 'a/b.wav', 'sha256': '0' * 64, 'tier': 'tier2_freesound', 'source_id': bad_url, 'license': 'cc0', 'policy': 'real_first', 'duration_s': 0.2}}})
    def test_p1_2_concurrent_lock_writes_and_save_error_rollback(self):
        with _isolated() as root:
            lp, cd, bar, errs = root / 'conc.lock.json', root / 'cd', threading.Barrier(2), []
            def _worker(cid: str, q: str) -> None:
                try: bar.wait(timeout=5); resolve_sfx(q, cue_id=cid, lock_path=lp, cache_dir=cd, duration_s=0.2)
                except Exception as e: errs.append(e)
            ts = [threading.Thread(target=_worker, args=('a', 'wooden knock')), threading.Thread(target=_worker, args=('b', 'ceramic tap'))]
            [t.start() for t in ts]; [t.join(timeout=15) for t in ts]
            self.assertEqual((errs, set(AudioLock.load_lock(lp).entries)), ([], {'a', 'b'}))
            for cid in ('a', 'b'): self.assertEqual(resolve_from_lock_only(lp, cid, cache_dir=cd).tier, 'tier0_lock')
            lp_err, mem_lock = root / 'err_dir' / 'audio.lock.json', AudioLock()
            with mock.patch.object(AudioLock, 'save_lock', side_effect=OSError('disk full')):
                with self.assertRaises(OSError): resolve_sfx('wooden knock', cue_id='m1', lock=mem_lock, lock_path=lp_err, cache_dir=root / 'cd_e', duration_s=0.2)
            self.assertNotIn('m1', mem_lock.entries); self.assertEqual((lp_err.exists(), list(lp_err.parent.glob('*.tmp'))), (False, []))
    def test_p1_3_bne_dual_layer_license_conflict_and_empty_manifest(self):
        with _isolated() as root:
            b1 = root / 'b_pair'; _write_dual_bne(b1, 'storm_wind')
            (b1 / 'manifest.json').write_text(json.dumps({'storm_wind_tex.bne': {'license': 'cc0'}, 'storm_wind_evt.bne': {'license': 'mit'}}), encoding='utf-8')
            r_up = resolve_sfx('storm wind', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c1', bne_bank_dir=b1); self.assertEqual((r_up.tier, r_up.license), ('tier1_bne', 'mit'))
            (b1 / 'manifest.json').write_text(json.dumps({'storm_wind_tex.bne': {'license': 'mit'}, 'storm_wind_evt.bne': {'license': 'apache-2.0'}}), encoding='utf-8')
            self.assertEqual(resolve_sfx('storm wind', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c2', bne_bank_dir=b1).tier, 'tier3_procedural')
            b2 = root / 'b_conf'; p2 = _write_minimal_bne(b2 / 'brass_bolt.bne', n=9600)
            (b2 / 'manifest.json').write_text(json.dumps({'brass_bolt.bne': {'license': 'cc-by-nc'}}), encoding='utf-8'); p2.with_name('brass_bolt.meta.json').write_text(json.dumps({'license': 'cc0'}), encoding='utf-8')
            self.assertEqual(resolve_sfx('brass bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c3', bne_bank_dir=b2, bne_license='cc0').tier, 'tier3_procedural')
            p2.with_name('brass_bolt.meta.json').unlink(); (b2 / 'manifest.json').write_text(json.dumps({'brass_bolt.bne': {}}), encoding='utf-8')
            self.assertEqual(resolve_sfx('brass bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c4', bne_bank_dir=b2, bne_license='cc0').tier, 'tier3_procedural')
    def test_p1_4_bne_zero_frame_and_nan_inf_rejected(self):
        with _isolated() as root:
            b0, cd0, bn, cdn = root / 'b_zero', root / 'cd0', root / 'b_nan', root / 'cdn'; _write_dual_bne(b0, 'zero_pair', c_n=0); _write_minimal_bne(bn / 'nan_bolt.bne', n=9600)
            r0 = resolve_sfx('zero pair', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'z0.lock.json', cache_dir=cd0, bne_bank_dir=b0, bne_license='cc0')
            with mock.patch.object(bne, 'render_layer', return_value=(np.array([np.nan, np.inf, 0.1], dtype=np.float32), None)):
                rn = resolve_sfx('nan bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'zn.lock.json', cache_dir=cdn, bne_bank_dir=bn, bne_license='cc0')
            self.assertEqual((r0.tier, rn.tier), ('tier3_procedural', 'tier3_procedural'))
            for d in (cd0, cdn): self.assertEqual(list((d / 'tier1_bne').glob('*.wav')) if (d / 'tier1_bne').exists() else [], [])
    def test_p1_5_streaming_probe_rejects_truncated_flac_and_wav(self):
        with _isolated(offline=False) as root:
            t = np.arange(48000) / 48000.0; sig = (0.4 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32); calls = []
            for ext in ('.flac', '.wav'):
                full, trunc = root / f'ok{ext}', root / f'trunc{ext}'; sf.write(str(full), sig, 48000); raw = full.read_bytes(); trunc.write_bytes(raw[:len(raw) // 2])
                lp, cd = root / f'{ext[1:]}.lock.json', root / f'cd_{ext[1:]}'
                r = resolve_sfx('unmatched_trunc', cue_id=f'tr_{ext[1:]}', lock_path=lp, cache_dir=cd, offline=False, freesound_fetcher=lambda query, _p=trunc, **_kw: (calls.append(_p.name) or {'path': str(_p), 'source_id': 'fs_tr', 'license': 'cc0'}))
                self.assertEqual((r.tier, AudioLock.load_lock(lp).entries[f'tr_{ext[1:]}']['tier']), ('tier3_procedural', 'tier3_procedural'))
            self.assertEqual(len(calls), 2)
    def test_p1_6_walk_errors_suppress_live_sig_and_rescan_recovers(self):
        with _isolated('def_c') as root:
            lib, lp, cd = root / 'lib_we', root / 'we.lock.json', root / 'cd_we'; _write_wav(lib / 'Mechanical' / 'iron_latch.wav', dur_s=0.35)
            ra = {'name': 'lib_we', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}
            orig_scan = sfx_library.scan_roots
            with mock.patch.object(sfx_library, 'scan_roots', side_effect=lambda roots, *, cache_dir=None, **_kw: (orig_scan([], cache_dir=cache_dir) and {'walk_errors': 1, 'total': 0})):
                r1 = resolve_sfx('iron latch', cue_id='we1', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((r1.tier, list(cd.rglob('live_sig.sha256'))), ('tier3_procedural', []))
            with mock.patch.object(sfx_library, 'scan_roots', wraps=sfx_library.scan_roots) as spy:
                r2 = resolve_sfx('iron latch', cue_id='we2', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((spy.call_count, r2.tier, r2.license, len(list(cd.rglob('live_sig.sha256')))), (1, 'tier1_byo', 'cc0', 1))
    def test_p1_7_env_offline_precedence_cannot_be_bypassed(self):
        with _isolated(offline=True) as root:
            fs_wav, calls = _write_wav(root / 'fs.wav', dur_s=0.3), []
            r = resolve_sfx('unmatched_off', cache_dir=root / 'c', offline=False, freesound_fetcher=lambda query, **_kw: (calls.append(query) or {'path': str(fs_wav), 'source_id': 'fs_1', 'license': 'cc0'}))
            self.assertEqual((r.tier, len(calls)), ('tier3_procedural', 0))
    def test_p2_and_p3_uri_seed_case_bne_symlink_signature_and_validation(self):
        with _isolated(offline=False) as root:
            lib, cd_hash = root / 'lib_h', root / 'cache#one%20dir'; _write_wav(lib / 'Mechanical' / 'iron_latch.wav', dur_s=0.3)
            ra = {'name': 'lib_h', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}
            self.assertEqual(resolve_sfx('iron latch', cache_dir=cd_hash, sfx_config={'roots': [ra]}).tier, 'tier1_byo')
            with mock.patch.object(sfx_library, 'scan_roots', side_effect=AssertionError('must reuse #/% cache')): self.assertEqual(resolve_sfx('iron latch', cache_dir=cd_hash, sfx_config={'roots': [ra]}).tier, 'tier1_byo')
            ra_t = resolve_sfx('tone', cache_dir=root / 'ct1', seed=9, duration_s=0.25); rb_t = resolve_sfx(' Tone ', cache_dir=root / 'ct2', seed=9, duration_s=0.25)
            self.assertEqual(ra_t.sha256, rb_t.sha256)
            bank_up, outside = root / 'bank_up', root / 'outside_manifest.json'; p_up = _write_minimal_bne(bank_up / 'Brass_Bolt.BNE', n=9600); outside.write_text(json.dumps({'Brass_Bolt.BNE': {'license': 'cc0'}, 'license': 'cc0'}), encoding='utf-8')
            self.assertEqual(resolve_sfx('brass bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'cu1', bne_bank_dir=bank_up, bne_license='cc0').tier, 'tier1_bne')
            os.symlink(outside, bank_up / 'manifest.json'); self.assertEqual(resolve_sfx('brass bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'cu2', bne_bank_dir=bank_up, bne_license='cc0').tier, 'tier3_procedural')
            (bank_up / 'manifest.json').unlink(); os.symlink(outside, p_up.with_name('Brass_Bolt.meta.json')); self.assertEqual(resolve_sfx('brass bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'cu3', bne_bank_dir=bank_up, bne_license='cc0').tier, 'tier3_procedural')
            fs_wav, bad_calls = _write_wav(root / 'fs_sig.wav', dur_s=0.25), []
            def _boom(query, **_kw): bad_calls.append(query); raise TypeError('internal')
            self.assertEqual((resolve_sfx('unmatched_sig', cache_dir=root / 'cs1', offline=False, freesound_fetcher=_boom).tier, len(bad_calls)), ('tier3_procedural', 1))
            self.assertEqual(resolve_sfx('unmatched_pos', cache_dir=root / 'cs2', offline=False, freesound_fetcher=lambda q, d: {'path': str(fs_wav), 'source_id': 'pos1', 'license': 'cc0'}).tier, 'tier2_freesound')
            for bad_seed in (True, False, '1', 1.5):
                with self.assertRaises(ValueError): resolve_sfx('tone', cache_dir=root / 'cse', seed=bad_seed)
                with self.assertRaises(ValueError): rmod._try_tier1_bne('brass', None, None, bank_up, root / 'cse', bad_seed, 48000, None, bne_license='cc0')
                with self.assertRaises(ValueError): rmod._synthesize_procedural('tone', None, root / 'cse', bad_seed, 0.2, 48000)
            for bad_q in ('', '   ', None, 123):
                with self.assertRaises(ValueError): resolve_sfx(bad_q, cache_dir=root / 'cv')
                with self.assertRaises(ValueError): prepare_audio_lock([{'cue_id': 'c1', 'query': bad_q}], root / 'v.lock.json', cache_dir=root / 'cv')
            with self.assertRaises(ValueError): resolve_sfx('tone', cue_id='', cache_dir=root / 'cv')
            with self.assertRaises(ValueError): prepare_audio_lock([{'cue_id': '', 'query': 'tone'}], root / 'v2.lock.json', cache_dir=root / 'cv')
            res_p = prepare_audio_lock([{'query': 'tone'}], root / 'v3.lock.json', cache_dir=root / 'cv', _persist_lock=True); self.assertEqual((len(res_p), (root / 'v3.lock.json').is_file()), (1, True))
    def test_r6_concurrent_same_cue_preserves_first_writer_in_resolve_and_prepare(self):
        with _isolated(offline=False) as root:
            wav_a, wav_b = _write_wav(root / 'asset_a.wav', dur_s=0.35, freq_hz=440.0), _write_wav(root / 'asset_b.wav', dur_s=0.55, freq_hz=880.0)
            sha_b = rmod._sha256_file(wav_b)
            # (a) resolve_sfx concurrent same-cue miss: first writer wins, later writer reuses verified disk entry
            lp, cd, winners = root / 'race_resolve.lock.json', root / 'cd_race_resolve', []
            def _race_resolve(query, **_kw):
                first = resolve_sfx(query, cue_id='same_cue', lock_path=lp, cache_dir=cd, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_a), 'source_id': 'fs_asset_a', 'license': 'cc0'})
                winners.append(first)
                return {'path': str(wav_b), 'source_id': 'fs_asset_b', 'license': 'cc0'}
            second = resolve_sfx('unmatched_race', cue_id='same_cue', lock_path=lp, cache_dir=cd, offline=False, freesound_fetcher=_race_resolve)
            first = winners[0]
            self.assertEqual((first.tier, first.source_id, first.cache_hit), ('tier2_freesound', 'fs_asset_a', False))
            self.assertEqual((second.tier, second.cache_hit, second.sha256, second.path, second.source_id), ('tier0_lock', True, first.sha256, first.path, 'fs_asset_a'))
            self.assertNotEqual(second.sha256, sha_b)
            self.assertEqual((AudioLock.load_lock(lp).entries['same_cue']['sha256'], AudioLock.load_lock(lp).entries['same_cue']['source_id']), (first.sha256, 'fs_asset_a'))
            self.assertEqual(second, resolve_from_lock_only(lp, 'same_cue', cache_dir=cd))
            # dict lock passed alongside lock_path also syncs from disk without overwriting
            lock_dict = AudioLock().to_dict()
            synced = resolve_sfx('unmatched_race', cue_id='same_cue', lock=lock_dict, lock_path=lp, cache_dir=cd, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_b), 'source_id': 'fs_asset_b', 'license': 'cc0'})
            self.assertEqual((synced, lock_dict['entries']['same_cue']['sha256']), (second, first.sha256))
            # Fail-Closed if concurrent first writer's cached file was tampered before later writer commits
            lp_t, cd_t = root / 'race_tamper.lock.json', root / 'cd_race_tamper'
            def _race_tamper(query, **_kw):
                w = resolve_sfx(query, cue_id='tamper_cue', lock_path=lp_t, cache_dir=cd_t, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_a), 'source_id': 'fs_t_a', 'license': 'cc0'})
                Path(w.path).write_bytes(b'CORRUPTED')
                return {'path': str(wav_b), 'source_id': 'fs_t_b', 'license': 'cc0'}
            with self.assertRaises(AudioLockError): resolve_sfx('unmatched_tamper', cue_id='tamper_cue', lock_path=lp_t, cache_dir=cd_t, offline=False, freesound_fetcher=_race_tamper)
            # (b) prepare_audio_lock concurrent same-cue miss: preserves disk entry A, adds non-conflicting cue, matches lock-only
            lp2, cd2, winners_p = root / 'race_prep.lock.json', root / 'cd_race_prep', []
            def _race_prep(query, **_kw):
                if query == 'unmatched_shared':
                    winners_p.append(resolve_sfx(query, cue_id='c_shared', lock_path=lp2, cache_dir=cd2, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_a), 'source_id': 'fs_prep_a', 'license': 'cc0'}))
                    return {'path': str(wav_b), 'source_id': 'fs_prep_b', 'license': 'cc0'}
                return {'path': str(wav_b), 'source_id': 'fs_prep_only', 'license': 'cc0'}
            prep_res = prepare_audio_lock([{'cue_id': 'c_shared', 'query': 'unmatched_shared'}, {'cue_id': 'c_only', 'query': 'unmatched_only'}], lp2, cache_dir=cd2, offline=False, freesound_fetcher=_race_prep)
            first_p = winners_p[0]
            self.assertEqual((prep_res['c_shared'].tier, prep_res['c_shared'].cache_hit, prep_res['c_shared'].sha256, prep_res['c_shared'].path, prep_res['c_shared'].source_id), ('tier0_lock', True, first_p.sha256, first_p.path, 'fs_prep_a'))
            self.assertEqual(prep_res['c_shared'], resolve_from_lock_only(lp2, 'c_shared', cache_dir=cd2))
            self.assertEqual((prep_res['c_only'].tier, prep_res['c_only'].cache_hit, prep_res['c_only'].source_id), ('tier2_freesound', False, 'fs_prep_only'))
            self.assertEqual(prep_res['c_only'].sha256, resolve_from_lock_only(lp2, 'c_only', cache_dir=cd2).sha256)
            # Single-cue prepare_audio_lock where all cues lost race + Fail-Closed on tampered disk entry
            lp3, cd3, winners_s = root / 'race_prep_all.lock.json', root / 'cd_race_prep_all', []
            def _race_prep_all(query, **_kw):
                winners_s.append(resolve_sfx(query, cue_id='c_all', lock_path=lp3, cache_dir=cd3, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_a), 'source_id': 'fs_all_a', 'license': 'cc0'}))
                return {'path': str(wav_b), 'source_id': 'fs_all_b', 'license': 'cc0'}
            prep_all = prepare_audio_lock([{'cue_id': 'c_all', 'query': 'unmatched_all'}], lp3, cache_dir=cd3, offline=False, freesound_fetcher=_race_prep_all)
            self.assertEqual(prep_all['c_all'], resolve_from_lock_only(lp3, 'c_all', cache_dir=cd3))
            self.assertEqual(prep_all['c_all'].sha256, winners_s[0].sha256)
            lp4, cd4 = root / 'race_prep_tamper.lock.json', root / 'cd_race_prep_tamper'
            def _race_prep_tamper(query, **_kw):
                w = resolve_sfx(query, cue_id='c_bad', lock_path=lp4, cache_dir=cd4, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(wav_a), 'source_id': 'fs_bad_a', 'license': 'cc0'})
                Path(w.path).write_bytes(b'TAMPERED')
                return {'path': str(wav_b), 'source_id': 'fs_bad_b', 'license': 'cc0'}
            with self.assertRaises(AudioLockError): prepare_audio_lock([{'cue_id': 'c_bad', 'query': 'unmatched_bad'}], lp4, cache_dir=cd4, offline=False, freesound_fetcher=_race_prep_tamper)
    def test_r6_ffmpeg_probe_fallback_m4a_and_negative_guards(self):
        with _isolated(offline=False) as root:
            # (a1) Mocked .m4a through BYO index and Tier-2 fetcher
            fake_m4a_bytes = b'\x00\x00\x00\x18ftypM4A ' + b'\x00' * 32
            lib_m4a = root / 'lib_m4a'; (lib_m4a / 'Mechanical').mkdir(parents=True, exist_ok=True)
            (lib_m4a / 'Mechanical' / 'brass_chime.m4a').write_bytes(fake_m4a_bytes)
            fs_m4a = root / 'fs_chime.m4a'; fs_m4a.write_bytes(fake_m4a_bytes)
            ra = {'name': 'lib_m4a', 'path': str(lib_m4a), 'license': 'cc0', 'weight': 1.0}
            fake_pcm = (np.zeros((24000, 2), dtype=np.float64), 48000)
            with mock.patch.object(sfx_library, '_iter_ffmpeg_pcm', return_value=[fake_pcm]) as spy:
                self.assertEqual(rmod._probe_audio_duration_s(fs_m4a), 0.5); self.assertEqual(spy.call_count, 1)
                lp_byo, cd_byo = root / 'byo_m4a.lock.json', root / 'cd_byo_m4a'
                r_byo = resolve_sfx('brass chime', cue_id='byo_m4a', lock_path=lp_byo, cache_dir=cd_byo, sfx_config={'roots': [ra]})
                self.assertEqual((r_byo.tier, r_byo.license, r_byo.duration_s, Path(r_byo.path).suffix), ('tier1_byo', 'cc0', 0.5, '.m4a'))
                self.assertEqual((resolve_from_lock_only(lp_byo, 'byo_m4a', cache_dir=cd_byo).sha256, resolve_from_lock_only(lp_byo, 'byo_m4a', cache_dir=cd_byo).duration_s), (r_byo.sha256, 0.5))
                lp_fs, cd_fs = root / 'fs_m4a.lock.json', root / 'cd_fs_m4a'
                r_fs = resolve_sfx('unmatched_m4a', cue_id='fs_m4a', lock_path=lp_fs, cache_dir=cd_fs, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(fs_m4a), 'source_id': 'fs_m4a_1', 'license': 'cc0'})
                self.assertEqual((r_fs.tier, r_fs.license, r_fs.duration_s, Path(r_fs.path).suffix), ('tier2_freesound', 'cc0', 0.5, '.m4a'))
                self.assertEqual(resolve_from_lock_only(lp_fs, 'fs_m4a', cache_dir=cd_fs).sha256, r_fs.sha256)
            ff = shutil.which(_env.ffmpeg())
            self.assertIsNotNone(ff, '真实 AAC/M4A 回归需要 FFMPEG 或 PATH 中的 ffmpeg')
            with mock.patch.dict(os.environ, {'PATH': '', 'FFMPEG': ff}):
                src_wav, real_m4a = _write_wav(root / 'real_src.wav', dur_s=0.4, freq_hz=520.0), root / 'real_clip.m4a'
                subprocess.run([ff, '-v', 'error', '-y', '-i', str(src_wav), '-c:a', 'aac', str(real_m4a)], check=True, capture_output=True)
                real_lib = root / 'real_lib'; (real_lib / 'Mechanical').mkdir(parents=True, exist_ok=True)
                shutil.copyfile(real_m4a, real_lib / 'Mechanical' / 'copper_latch.m4a')
                ra_r = {'name': 'real_lib', 'path': str(real_lib), 'license': 'cc0', 'weight': 1.0}
                lp_rb, cd_rb = root / 'real_byo.lock.json', root / 'cd_real_byo'
                r_rb = resolve_sfx('copper latch', cue_id='real_byo', lock_path=lp_rb, cache_dir=cd_rb, sfx_config={'roots': [ra_r]})
                self.assertEqual((r_rb.tier, r_rb.license, Path(r_rb.path).suffix), ('tier1_byo', 'cc0', '.m4a'))
                self.assertTrue(0.35 <= r_rb.duration_s <= 0.55)
                self.assertEqual(resolve_from_lock_only(lp_rb, 'real_byo', cache_dir=cd_rb).sha256, r_rb.sha256)
                loaded, lsr = sfx_library._decode_via_ffmpeg(r_rb.path, 48000); self.assertTrue(lsr == 48000 and loaded.size > 0 and np.all(np.isfinite(loaded)))
                lp_rf, cd_rf = root / 'real_fs.lock.json', root / 'cd_real_fs'
                r_rf = resolve_sfx('unmatched_real_m4a', cue_id='real_fs', lock_path=lp_rf, cache_dir=cd_rf, offline=False, freesound_fetcher=lambda query, **_k: {'path': str(real_m4a), 'source_id': 'fs_real_m4a', 'license': 'cc0'})
                self.assertEqual((r_rf.tier, r_rf.license, Path(r_rf.path).suffix), ('tier2_freesound', 'cc0', '.m4a'))
                self.assertTrue(0.35 <= r_rf.duration_s <= 0.55)
                self.assertEqual(resolve_from_lock_only(lp_rf, 'real_fs', cache_dir=cd_rf).sha256, r_rf.sha256)
            # (b) Negative guards: ffmpeg error, empty array, NaN/Inf, invalid rate, and truncated WAV/FLAC never bypass via ffmpeg
            with mock.patch.object(sfx_library, '_iter_ffmpeg_pcm', side_effect=sfx_library.SfxFetchError('no ffmpeg')):
                self.assertEqual(rmod._probe_audio_duration_s(fs_m4a), 0.0)
                self.assertEqual(resolve_sfx('unmatched_err', cache_dir=root / 'cd_err', offline=False, freesound_fetcher=lambda query, **_k: {'path': str(fs_m4a), 'source_id': 'fs_err', 'license': 'cc0'}).tier, 'tier3_procedural')
            for bad_ret in ((np.empty((0, 2), dtype=np.float64), 48000), (np.array([[0.1, np.nan], [0.0, 0.0]], dtype=np.float64), 48000), (np.array([[np.inf, 0.0]], dtype=np.float64), 48000), (np.ones((100, 2), dtype=np.float64), 0), (np.ones((100, 2), dtype=np.float64), -48000), (np.ones((100, 2), dtype=np.float64), True), (np.ones((100, 2), dtype=np.float64), float('nan'))):
                with mock.patch.object(sfx_library, '_iter_ffmpeg_pcm', return_value=[bad_ret]):
                    self.assertEqual(rmod._probe_audio_duration_s(fs_m4a), 0.0)
            with mock.patch.object(sfx_library, '_iter_ffmpeg_pcm', return_value=[(np.empty((0, 2), dtype=np.float64), 48000)]):
                self.assertEqual(resolve_sfx('unmatched_empty', cache_dir=root / 'cd_empty', offline=False, freesound_fetcher=lambda query, **_k: {'path': str(fs_m4a), 'source_id': 'fs_empty', 'license': 'cc0'}).tier, 'tier3_procedural')
            t = np.arange(48000) / 48000.0; sig = (0.4 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)
            for ext in ('.wav', '.flac'):
                full_p, trunc_p = root / f'full_neg{ext}', root / f'trunc_neg{ext}'; sf.write(str(full_p), sig, 48000)
                raw_b = full_p.read_bytes(); trunc_p.write_bytes(raw_b[:len(raw_b) // 2])
                with mock.patch.object(sfx_library, '_iter_ffmpeg_pcm', return_value=[fake_pcm]) as spy_trunc:
                    self.assertEqual(rmod._probe_audio_duration_s(trunc_p), 0.0); self.assertEqual(spy_trunc.call_count, 0)

    def test_real_truncated_containers_never_enter_lock(self):
        with _isolated(offline=False) as root:
            source = _write_wav(root / 'tone.wav', dur_s=1.0)
            ff = shutil.which(_env.ffmpeg())
            self.assertIsNotNone(ff, '真实编解码测试需要 ffmpeg')
            complete = root / 'complete.m4a'
            subprocess.run([ff, '-v', 'error', '-i', str(source), '-c:a', 'aac', '-movflags', '+faststart', str(complete)], check=True)
            self.assertAlmostEqual(rmod._probe_audio_duration_s(complete), 1.0, delta=0.03)
            mp3 = root / 'complete.mp3'
            subprocess.run([ff, '-v', 'error', '-i', str(source), '-c:a', 'libmp3lame', str(mp3)], check=True)
            self.assertAlmostEqual(rmod._probe_audio_duration_s(mp3), 1.0, delta=0.03)
            full_aiff = _write_wav(root / 'complete.aiff', dur_s=1.0)
            self.assertEqual(rmod._probe_audio_duration_s(full_aiff), 1.0)
            for full, percent in [(complete, 50), (complete, 85), (complete, 95), (mp3, 95), (full_aiff, 75)]:
                with self.subTest(ext=full.suffix, percent=percent):
                    raw = full.read_bytes()
                    candidate = root / ('partial' + full.suffix)
                    candidate.write_bytes(raw[:len(raw) * percent // 100])
                    self.assertEqual(rmod._probe_audio_duration_s(candidate), 0)
                    cue = f'{full.suffix[1:]}_{percent}'
                    result = resolve_sfx('tone', cue_id=cue, lock_path=root / 'audio.lock.json', offline=False,
                                         freesound_fetcher=lambda **kw: {'path': candidate, 'license': 'cc0'})
                    locked = resolve_from_lock_only(root / 'audio.lock.json', cue)
                    self.assertEqual((result.tier, locked.meta['origin_tier']), ('tier3_procedural', 'tier3_procedural'))
                    self.assertNotEqual(locked.sha256, rmod._sha256_file(candidate))
            # 保留所有 MP4 块长度，仅破坏 AAC 包，须由解码器识别。
            damaged = bytearray(complete.read_bytes())
            pos = damaged.index(b'mdat') + 4
            damaged[pos:pos + 256] = bytes(256)
            complete.write_bytes(damaged)
            self.assertEqual(rmod._probe_audio_duration_s(complete), 0)
            # FORM 长度完好、COMM 声明比实际解码多一帧。
            raw = bytearray(full_aiff.read_bytes())
            pos = raw.index(b'COMM') + 10
            raw[pos:pos + 4] = (48001).to_bytes(4, 'big')
            full_aiff.write_bytes(raw)
            self.assertEqual(rmod._probe_audio_duration_s(full_aiff), 0)

    def test_default_index_outside_film_and_revocable(self):
        sample = 'films/demo/audio_cache/byo_index_deadbeef/index.sqlite'
        ignored = subprocess.run(['git', 'check-ignore', '-v', sample, 'films/demo/audio.lock.json.lock'], cwd=REPO_ROOT,
                                 capture_output=True, text=True, check=True)
        self.assertEqual(len(ignored.stdout.splitlines()), 2)
        with tempfile.TemporaryDirectory() as tmp, contextlib.chdir(tmp):
            root = Path.cwd()
            cfg = sfx_library.write_config([{'name': 'demo', 'path': str(root / 'library'), 'license': 'cc0'}], config_path=root / 'sfx.json')
            _write_wav(root / 'library' / 'iron_latch.wav')
            cache = root / 'private_cache'
            with mock.patch.dict(os.environ, {**_clean_env(cache), 'BEIMING_SFX_CONFIG': str(cfg)}, clear=True):
                lock = Path('films/demo/audio.lock.json')
                self.assertEqual(resolve_sfx('iron latch', lock_path=lock).tier, 'tier1_byo')
                self.assertEqual(list(lock.parent.rglob('index.sqlite')), [])
                self.assertEqual(len(list(cache.rglob('index.sqlite'))), 1)
                sfx_library.scan_roots(config_path=cfg, cache_dir=cache)
                cfg.write_text(json.dumps({'roots': []}), encoding='utf-8')
                self.assertTrue(sfx_library.load_config()['roots_disabled'])
                self.assertEqual(resolve_sfx('iron latch', cue_id='revoked', lock_path=lock).tier, 'tier3_procedural')
                replacement = _write_wav(root / 'env_library' / 'iron_latch.wav', freq_hz=880)
                with mock.patch.dict(os.environ, {'BEIMING_SFX_ROOT': str(replacement.parent)}):
                    self.assertFalse(sfx_library.load_config()['roots_disabled'])
                    result = resolve_sfx('iron latch', cue_id='override', lock_path=lock)
                    self.assertEqual((result.tier, result.sha256), ('tier1_byo', rmod._sha256_file(replacement)))
                cfg.write_text('{}', encoding='utf-8')
                self.assertEqual(resolve_sfx('iron latch', cue_id='indexed', lock_path=lock).tier, 'tier1_byo')

    def test_windows_lock_retries_on_empty_sidecar_and_unlocks(self):
        from engine.audio import _file_lock

        with _isolated() as root:
            crt = mock.Mock(LK_NBLCK=2, LK_UNLCK=0)
            operations = []

            def locking(fd, operation, length):
                self.assertEqual(os.fstat(fd).st_size, 0)
                self.assertEqual((os.lseek(fd, 0, os.SEEK_CUR), length), (0, 1))
                operations.append(operation)
                if len(operations) <= 2:
                    exc = OSError('模拟其他进程占锁')
                    exc.winerror = (33, 32)[len(operations) - 1]
                    raise exc
                if operation == crt.LK_NBLCK:
                    os.lseek(fd, 1, os.SEEK_SET)

            crt.locking.side_effect = locking
            with (mock.patch.object(_file_lock, 'os', name='os') as lock_os,
                  mock.patch.dict(sys.modules, {'msvcrt': crt})):
                lock_os.name = 'nt'
                with self.assertRaisesRegex(RuntimeError, '中断'), _file_lock._lock_file(root / 'index'):
                    raise RuntimeError('中断')
            self.assertEqual(operations, [crt.LK_NBLCK] * 3 + [crt.LK_UNLCK])

    def test_four_processes_share_cold_byo_index(self):
        with _isolated() as root:
            lib, cache, lock = root / 'library', root / 'shared', root / 'audio.lock.json'
            _write_wav(lib / 'iron_latch.wav')
            cfg = {'roots': [{'name': 'demo', 'path': str(lib), 'license': 'cc0'}]}
            ctx = multiprocessing.get_context('spawn')
            with ctx.Pool(4, initializer=_start_byo_worker, initargs=(ctx.Barrier(4),)) as pool:
                results = pool.map_async(_resolve_cold_byo, [(cache, cfg, lock, str(i)) for i in range(4)]).get(timeout=60)
            self.assertEqual(len({pid for pid, _, _ in results}), 4)
            self.assertEqual([tier for _, tier, _ in results], ['tier1_byo'] * 4)
            self.assertEqual(len({sha for _, _, sha in results}), 1)
            self.assertEqual(len(AudioLock.load_lock(lock).entries), 4)
            db, = cache.rglob('index.sqlite')
            self.assertTrue(db.with_name('index.sqlite.lock').is_file())
            with contextlib.closing(sqlite3.connect(db)) as conn:
                self.assertEqual(conn.execute('PRAGMA integrity_check').fetchone(), ('ok',))

            # 已建成的索引也要等占用方释放，避免一致性读取与重建并行。
            with ctx.Pool(1) as pool, contextlib.ExitStack() as stack:
                receive, send = ctx.Pipe(duplex=False)
                stack.callback(receive.close)
                stack.callback(send.close)
                with rmod._lock_file(db):
                    pending = pool.apply_async(_resolve_after_signal, (send, cache, cfg))
                    self.assertTrue(receive.poll(30))
                    self.assertTrue(receive.recv())
                    with self.assertRaises(multiprocessing.TimeoutError): pending.get(timeout=0.25)
                self.assertEqual(pending.get(timeout=30), 'tier1_byo')

    def test_memory_lock_concurrent_first_writer(self):
        from concurrent.futures import ThreadPoolExecutor
        with _isolated(offline=False) as root:
            memory, barrier = AudioLock(), threading.Barrier(2)
            sources = [_write_wav(root / f'{n}.wav', freq_hz=n) for n in (440, 880)]
            def run(src):
                def fetch(**kwargs):
                    barrier.wait(timeout=10)
                    return {'path': src, 'license': 'cc0', 'source_id': src.stem}
                return resolve_sfx('tone', cue_id='shared', lock=memory, cache_dir=root / 'cache',
                                   sfx_config={'roots': []}, freesound_fetcher=fetch, offline=False)
            with ThreadPoolExecutor(2) as pool:
                results = list(pool.map(run, sources))
            self.assertEqual(sum(r.cache_hit for r in results), 1)
            self.assertEqual({r.sha256 for r in results}, {memory.entries['shared']['sha256']})

    def test_bne_manifest_and_package_rate(self):
        with _isolated() as root:
            bank = root / 'bank'
            package = _write_minimal_bne(bank / 'bolt.bne', n=12000, extra={'sr': np.int32(24000)})
            def render():
                return resolve_sfx('bolt', policy=POLICY_GPU_BNE_FIRST, sfx_config={'roots': []},
                                   cache_dir=root / 'cache', bne_bank_dir=bank, bne_license='cc0')
            manifest = bank / 'manifest.json'
            good = {'path': 'bolt.bne', 'license': 'mit'}
            for invalid in (None, 123, [good, {'name': 'bolt.bne'}], [good, {**good, 'license': 'cc0'}]):
                with self.subTest(manifest=invalid):
                    manifest.write_text(json.dumps(invalid), encoding='utf-8')
                    self.assertEqual(render().tier, 'tier3_procedural')
            manifest.write_text(json.dumps([good, good]), encoding='utf-8')
            result = render()
            self.assertEqual((result.tier, result.license, result.duration_s), ('tier1_bne', 'mit', 0.5))
            pcm, sr = sf.read(result.path, always_2d=True)
            native = bne.ms_to_lr(*bne.render_layer(bne.load_bne(package), seed=0))
            self.assertEqual((sr, len(pcm)), (48000, 2 * len(native)))
            self.assertGreater(np.corrcoef(pcm[::2, 0], native[:, 0])[0, 1], 0.99)
            for rate in (np.float32(24000.5), np.int32(0)):
                _write_minimal_bne(package, extra={'sr': rate})
                self.assertEqual(render().tier, 'tier3_procedural')
            package.unlink()
            _, event = _write_dual_bne(bank, 'bolt')
            _write_minimal_bne(event, extra={'sr': np.int32(44100)})
            self.assertEqual(render().tier, 'tier3_procedural')

    def test_tilde_disk_winner_and_validated_memory_lock(self):
        with _isolated() as root, contextlib.chdir(root):
            home, cache = root / 'home', root / 'assets'
            path = '~/project/audio.lock.json'
            with mock.patch.dict(os.environ, {'HOME': str(home), 'USERPROFILE': str(home)}):
                first = prepare_audio_lock({'shared': {'cue_id': 'shared', 'query': 'latch'}}, path, cache_dir=cache)['shared']
                self.assertTrue(Path(path).expanduser().is_file())
                self.assertTrue((home / 'project' / 'audio.lock.json.lock').is_file())
                mem = AudioLock()
                stale = resolve_sfx('bell', cue_id='shared', lock=mem, cache_dir=cache)
                self.assertNotEqual(first.sha256, stale.sha256)
                winner = resolve_sfx('bell', cue_id='shared', lock=mem, lock_path=path, cache_dir=cache)
                self.assertEqual(winner, resolve_from_lock_only(path, 'shared', cache_dir=cache))
                self.assertEqual(mem.entries['shared']['sha256'], first.sha256)
                mem.entries['shared']['meta']['unknown'] = 'unpublished'
                self.assertNotIn('unknown', resolve_sfx('bell', cue_id='shared', lock=mem, cache_dir=cache).meta)
                self.assertNotIn('unknown', mem.entries['shared']['meta'])
                AudioLock.save_lock(path, mem)
                self.assertEqual(AudioLock.load_lock(path).entries, mem.entries)
                mem.entries['shared']['license'] = 'invalid'
                with self.assertRaises(AudioLockError): resolve_sfx('bell', cue_id='shared', lock=mem, cache_dir=cache)
                self.assertFalse((root / '~').exists())

    def test_stage_snapshot_sensitive_ids_and_cache_links(self):
        with _isolated(offline=False) as root:
            src = _write_wav(root / 'library' / 'iron_latch.wav')
            for byo in (True, False):
                _write_wav(src, dur_s=0.4)
                initial = src.read_bytes()
                def judge(path):
                    self.assertNotEqual(Path(path), src)
                    _write_wav(src, dur_s=0.25)
                    return True
                result = resolve_sfx('iron latch', judge_fn=judge, cache_dir=root / 'cache', offline=False,
                                     sfx_config={'roots': [{'name': 'demo', 'license': 'cc0', 'path': str(src.parent)}] if byo else []},
                                     freesound_fetcher=lambda **kw: {'license': 'cc0', 'path': src})
                self.assertEqual((result.duration_s, Path(result.path).read_bytes()), (0.4, initial))
            sensitive = ['/' + 'tmp' + '/clip', chr(92) * 2 + 'example.invalid' + chr(92) + 'demo', 'fd' + '00::1', 'fe' + '80::1']
            self.assertEqual(rmod._sanitize_meta({'tags': sensitive + ['ok']}), {'tags': ['ok']})
            lp = root / 'sensitive.lock.json'
            for cue in sensitive:
                result = resolve_sfx('tone', cue_id=cue, lock_path=lp)
                self.assertEqual(resolve_from_lock_only(lp, cue).sha256, result.sha256)
                self.assertNotIn(cue, AudioLock.load_lock(lp).entries)
            self.assertNotEqual(rmod._cue_key('a|b', None, 'c', 0, 1, 48000), rmod._cue_key('a', None, 'b|c', 0, 1, 48000))
            cache, outside = root / 'linked_cache', root / 'outside'
            cache.mkdir(); outside.mkdir()
            (cache / 'tier3_procedural').symlink_to(outside, target_is_directory=True)
            with self.assertRaises(AudioLockError): resolve_sfx('tone', cache_dir=cache, sfx_config={'roots': []})
            self.assertEqual(list(outside.iterdir()), [])

    def test_win_realpath_ext_prefix_norm_and_cache_child_guards(self):
        ext, unc = r'\\?' + '\\', r'\\'
        cd_s, unc_s = 'C:' + r'\w\cd', unc + r'srv\share\cd'
        long_s, vol_s, out_s = ext + 'C:' + r'\long\cd', ext + r'Volume{1234}\cd', ext + 'D:' + r'\out'
        res_map, symlinks, junctions = {}, set(), set()
        class _FakeWinPath(PureWindowsPath):
            def expanduser(self): return self
            def resolve(self): return type(self)(res_map.get(str(self), str(self)))
            def is_symlink(self): return str(self) in symlinks
            def is_junction(self): return str(self) in junctions
        win_os, posix_os = mock.Mock(wraps=os), mock.Mock(wraps=os)
        win_os.name, posix_os.name = 'nt', 'posix'
        with mock.patch.object(rmod, 'os', posix_os):
            self.assertEqual(str(rmod._strip_win_ext(_FakeWinPath(ext + cd_s))), ext + cd_s)
        with mock.patch.object(rmod, 'os', win_os):
            for raw, exp in ((ext + cd_s, cd_s), (ext + 'c:' + r'\w\cd', 'c:' + r'\w\cd'), (ext + r'UNC\srv\share\cd', unc_s), (ext + r'unc\srv\share\cd', unc_s), (vol_s, vol_s), (ext + 'C:', ext + 'C:')):
                self.assertEqual(str(rmod._strip_win_ext(_FakeWinPath(raw))), exp)
            cd_p, unc_p, long_p, t3, wav = _FakeWinPath(cd_s), _FakeWinPath(unc_s), _FakeWinPath(long_s), 'tier3_procedural', 'tier3_procedural/a.wav'
            res_map.update({
                str(cd_p / t3): ext + str(cd_p / t3), str(cd_p / t3 / 'a.wav'): ext + str(cd_p / t3 / 'a.wav'),
                str(unc_p / t3): ext + 'UNC\\' + str(unc_p / t3)[2:], str(unc_p / t3 / 'a.wav'): ext + 'UNC\\' + str(unc_p / t3 / 'a.wav')[2:],
                str(cd_p / 'vol'): vol_s, str(cd_p / 'esc'): out_s, str(cd_p / 'esc' / 'a.wav'): out_s + r'\a.wav', str(long_p / 'esc'): out_s,
            })
            self.assertEqual((rmod._resolve_norm(cd_p / t3), rmod._resolve_norm(unc_p / t3), rmod._resolve_norm(long_p / t3)), (cd_p / t3, unc_p / t3, long_p / t3))
            self.assertEqual(str(rmod._resolve_norm(cd_p / 'vol')), vol_s)
            for base in (cd_p, unc_p, long_p):
                self.assertEqual((rmod._cache_child(base, t3), rmod._safe_under(base, wav)), (base / t3, base / t3 / 'a.wav'))
            lock_f = _FakeWinPath('C:' + r'\w\proj\audio.lock.json')
            res_map[str(lock_f)], res_map[str(lock_f.parent / 'audio_cache')] = ext + str(lock_f), ext + str(lock_f.parent / 'audio_cache')
            with mock.patch.object(rmod, 'Path', _FakeWinPath):
                self.assertEqual((rmod._default_cache_dir(lock_f, None, None), rmod._default_cache_dir(None, long_p, None)), (lock_f.parent / 'audio_cache', long_p))
            symlinks.add(str(cd_p / 'sym')); junctions.add(str(cd_p / 'junc'))
            for bad in ('sym', 'junc', 'esc', 'vol', '..', '../out', '.', 'a/b'):
                with self.assertRaisesRegex(AudioLockError, '缓存子目录不能是符号链接'): rmod._cache_child(cd_p, bad)
            with self.assertRaisesRegex(AudioLockError, '缓存子目录不能是符号链接'): rmod._cache_child(long_p, 'esc')
            with self.assertRaises(AudioLockError): rmod._safe_under(cd_p, 'esc/a.wav')
        with _isolated() as root:
            cache = root / 'dangling_cache'; cache.mkdir()
            (cache / 'tier3_procedural').symlink_to(root / 'missing_target', target_is_directory=True)
            for bad in ('tier3_procedural', '..'):
                with self.assertRaisesRegex(AudioLockError, '缓存子目录不能是符号链接'): rmod._cache_child(cache, bad)

if __name__ == '__main__': unittest.main()
