# -*- coding: utf-8 -*-
"""Step 0 洁净室冷启动端到端音频测试：resolve_sfx + audio.lock.json + 混音母带 + QA 门禁 + 配置强校验回归。"""
from __future__ import annotations
import contextlib, importlib, json, os, sys, tempfile, threading, time, unittest  # noqa: E401
from pathlib import Path
from unittest import mock
import numpy as np, soundfile as sf  # noqa: E401
if str(REPO_ROOT := Path(__file__).resolve().parents[2]) not in sys.path: sys.path.insert(0, str(REPO_ROOT))
from engine.audio import AudioLock, AudioLockError, POLICY_GPU_BNE_FIRST, POLICY_REAL_FIRST, ResolvedSfx, bne, dsp, mixing, prepare_audio_lock, qa, resolve_from_lock_only, resolve_sfx, sfx_library  # noqa: E402
rmod = importlib.import_module('engine.audio.resolve_sfx')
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

if __name__ == '__main__': unittest.main()
