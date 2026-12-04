# -*- coding: utf-8 -*-
"""Step 0 洁净室冷启动端到端音频测试：resolve_sfx + audio.lock.json + 混音母带 + QA 门禁 + 配置强校验回归。"""
from __future__ import annotations
import contextlib, json, os, sys, tempfile, time, unittest  # noqa: E401
from pathlib import Path
from unittest import mock
import numpy as np, soundfile as sf  # noqa: E401
if str(REPO_ROOT := Path(__file__).resolve().parents[2]) not in sys.path: sys.path.insert(0, str(REPO_ROOT))
from engine.audio import AudioLock, AudioLockError, POLICY_GPU_BNE_FIRST, POLICY_REAL_FIRST, ResolvedSfx, dsp, mixing, prepare_audio_lock, qa, resolve_from_lock_only, resolve_sfx, sfx_library  # noqa: E402
from engine.audio.bne.codec import pack_bne  # noqa: E402
from tools.verify_provenance import _scan_text_for_private_leaks  # noqa: E402
def _clean_env(tmp_cache: Path) -> dict[str, str]: return {**{k: v for k, v in os.environ.items() if k not in ('BEIMING_SFX_CONFIG', 'BEIMING_SFX_ROOT', 'BEIMING_SFX_REMOTE', 'FREESOUND_TOKEN', 'BEIMING_SFX_POLICY')}, 'BEIMING_SFX_OFFLINE': '1', 'BEIMING_SFX_CACHE': str(tmp_cache)}
@contextlib.contextmanager
def _isolated(cache_name: str = 'c'):
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        with mock.patch.dict(os.environ, _clean_env(root / cache_name), clear=True), mock.patch.object(sfx_library, 'default_config_path', return_value=root / 'none.json'): yield root
def _write_wav(path: Path, dur_s: float = 0.4, freq_hz: float = 520.0, sr: int = 48000) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True); t = np.arange(int(round(dur_s * sr))) / float(sr)
    st = dsp.fade(dsp.stereo(0.45 * np.sin(2.0 * np.pi * freq_hz * t) * np.exp(-4.5 * t), 0.0), 0.004, 0.015); st[0], st[-1] = 0.0, 0.0; sf.write(str(path), st, sr, subtype='PCM_24'); return path
def _write_minimal_bne(path: Path, n: int = 14400, seed: int = 7) -> Path:
    g = np.random.default_rng(seed)
    z = {'sr': np.int32(48000), 'n': np.int32(n), 'nfft': np.int32(2048), 'hop': np.int32(512), 'nb': np.int32(28), 'seed': np.int32(seed), 'use_modal': np.int32(1), 'exc': np.array(json.dumps([{'kind': 'white'}, {'kind': 'sparse', 'p': 0.01}])), 'env_group': np.array([0, 1], np.int32), 'noise_A_all': np.exp(g.standard_normal((2, 128)) * 0.3 - 4).astype(np.float16), 'noise_EQ': np.exp(g.standard_normal(1025) * 0.1).astype(np.float16), 'noise_Gg': (g.standard_normal((28, 8)) * 0.5 - 2).astype(np.float16), 'noise_Gs': (g.standard_normal((28, 8)) * 0.5 - 3).astype(np.float16), 'mod_f': np.array([320.0, 880.0, 2400.0], np.float32), 'mod_alpha': np.array([12.0, 18.0, 9.0], np.float16), 'mod_A': np.array([0.04, 0.03, 0.015], np.float16), 'mod_phi': np.array([0.2, 1.1, 2.3], np.float16), 'mod_tau': np.array([0.0, 0.001, 0.0005], np.float32), 'mod_t0': np.float32(0.0)}
    path.parent.mkdir(parents=True, exist_ok=True); path.write_bytes(pack_bne(z)); return path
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
            with mock.patch.dict(os.environ, {**_clean_env(root / 'byo_cache'), 'BEIMING_SFX_CONFIG': str(cfg_p)}, clear=True):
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
        with _isolated() as root:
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
        with _isolated() as root:
            zero_wav, lp, cd = root / 'empty.wav', root / 'zero.lock.json', root / 'cd_zero'; zero_wav.write_bytes(b'')
            r = resolve_sfx('unmatched_zero', cue_id='z1', lock_path=lp, cache_dir=cd, judge_fn=None, offline=False, freesound_fetcher=lambda query, **_kw: {'path': str(zero_wav), 'source_id': 'fs_zero', 'license': 'cc0'})
            self.assertEqual((r.tier, r.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(AudioLock.load_lock(lp).entries['z1']['tier'], 'tier3_procedural'); self.assertGreater(Path(r.path).stat().st_size, 0); self.assertEqual(resolve_from_lock_only(lp, 'z1', cache_dir=cd).sha256, r.sha256)
            lib = root / 'lib_z'; _write_wav(lib / 'Mechanical' / 'iron_latch_z.wav', dur_s=0.35, freq_hz=520.0); zero_in_lib = lib / 'Mechanical' / 'empty_in_lib.wav'; zero_in_lib.write_bytes(b'')
            ra, lp_b, cd_b = {'name': 'lib_z', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}, root / 'bz.lock.json', root / 'cd_bz'
            with mock.patch.object(sfx_library, 'resolve', return_value=str(zero_in_lib)): rb = resolve_sfx('iron latch', cue_id='bz', lock_path=lp_b, cache_dir=cd_b, sfx_config={'roots': [ra]}, judge_fn=None)
            self.assertEqual((rb.tier, rb.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(resolve_from_lock_only(lp_b, 'bz', cache_dir=cd_b).sha256, rb.sha256)
    def test_bne_requires_explicit_allowed_license(self):
        with _isolated() as root:
            bank = root / 'bne_bank'; b1 = _write_minimal_bne(bank / 'sub' / 'brass_bolt.bne', n=9600, seed=3)
            r_no = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c0', bne_bank_dir=bank)
            self.assertEqual((r_no.tier, r_no.license), ('tier3_procedural', 'procedural-generated'))
            r_arg = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'arg.lock.json', cache_dir=root / 'c1', bne_bank_dir=bank, bne_license='cc0')
            self.assertEqual((r_arg.tier, r_arg.license), ('tier1_bne', 'cc0')); self.assertEqual(resolve_from_lock_only(root / 'arg.lock.json', 'brass_bolt', cache_dir=root / 'c1').license, 'cc0')
            (bank / 'manifest.json').write_text(json.dumps({'sub/brass_bolt.bne': {'license': 'owner-confirmed'}}), encoding='utf-8')
            r_man = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'man.lock.json', cache_dir=root / 'c2', bne_bank_dir=bank)
            self.assertEqual((r_man.tier, r_man.license), ('tier1_bne', 'owner-confirmed')); self.assertEqual(AudioLock.load_lock(root / 'man.lock.json').entries['brass_bolt']['license'], 'owner-confirmed')
            b1.with_name('brass_bolt.meta.json').write_text(json.dumps({'license': 'cc-by-nc'}), encoding='utf-8')
            self.assertEqual(resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, cache_dir=root / 'c3', bne_bank_dir=bank, bne_license='cc0').tier, 'tier3_procedural')
            b1.with_name('brass_bolt.meta.json').write_text(json.dumps({'license': 'byo-commercial'}), encoding='utf-8')
            r_meta = resolve_sfx('brass bolt', cue_id='brass_bolt', policy=POLICY_GPU_BNE_FIRST, lock_path=root / 'meta.lock.json', cache_dir=root / 'c4', bne_bank_dir=bank)
            self.assertEqual((r_meta.tier, r_meta.license), ('tier1_bne', 'byo-commercial')); self.assertEqual(resolve_from_lock_only(root / 'meta.lock.json', 'brass_bolt', cache_dir=root / 'c4').license, 'byo-commercial')
    def test_corrupt_fetcher_and_byo_wav_rejected_and_falls_back(self):
        with _isolated() as root:
            bad_riff, bad_html = root / 'bad_riff.wav', root / 'bad_html.wav'
            bad_riff.write_bytes(b'RIFF\x7c\x00\x00\x00WAVE' + b'\x00' * 120); bad_html.write_text('<html><body>502 Bad Gateway</body></html>', encoding='utf-8')
            self.assertEqual(bad_riff.stat().st_size, 132)
            for tag, fp in (('riff', bad_riff), ('html', bad_html)):
                lp, cd = root / f'{tag}.lock.json', root / f'cd_{tag}'
                r = resolve_sfx('unmatched_corrupt', cue_id=f'c_{tag}', lock_path=lp, cache_dir=cd, judge_fn=None, offline=False, freesound_fetcher=lambda query, _p=fp, **_kw: {'path': str(_p), 'source_id': f'fs_{tag}', 'license': 'cc0'})
                self.assertEqual((r.tier, r.license), ('tier3_procedural', 'procedural-generated')); self.assertGreater(r.duration_s, 0.0)
                self.assertEqual(resolve_from_lock_only(lp, f'c_{tag}', cache_dir=cd).sha256, r.sha256)
            lib = root / 'lib_bad'; _write_wav(lib / 'Mechanical' / 'iron_latch_ok.wav', dur_s=0.3, freq_hz=520.0); bad_in_lib = lib / 'Mechanical' / 'bad_in_lib.wav'; bad_in_lib.write_bytes(bad_riff.read_bytes())
            with mock.patch.object(sfx_library, 'resolve', return_value=str(bad_in_lib)):
                rb = resolve_sfx('iron latch', cue_id='cb', lock_path=root / 'cb.lock.json', cache_dir=root / 'cd_cb', sfx_config={'roots': [{'name': 'lb', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}]}, judge_fn=None)
            self.assertEqual((rb.tier, rb.license), ('tier3_procedural', 'procedural-generated')); self.assertEqual(resolve_from_lock_only(root / 'cb.lock.json', 'cb', cache_dir=root / 'cd_cb').sha256, rb.sha256)
    def test_stage_file_recovers_tampered_cached_asset(self):
        with _isolated() as root:
            lib, lp, cd = root / 'lib_t', root / 't.lock.json', root / 'cd_t'; src = _write_wav(lib / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=580.0); orig = src.read_bytes()
            ra = {'name': 'lib_t', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}
            r1 = resolve_sfx('iron latch', cue_id='t1', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual(Path(r1.path).read_bytes(), orig); Path(r1.path).write_bytes(b'TAMPERED_STAGED_BYTES')
            r2 = resolve_sfx('iron latch', cue_id='t2', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
            self.assertEqual((r2.tier, r2.path, r2.sha256), ('tier1_byo', r1.path, r1.sha256)); self.assertEqual(Path(r2.path).read_bytes(), orig)
            self.assertEqual(resolve_from_lock_only(lp, 't2', cache_dir=cd).sha256, r1.sha256)
    def test_byo_corrupt_wav_avoids_rescan_until_subdir_changes(self):
        with _isolated('def_c') as root:
            lib, lp, cd = root / 'lib_mix', root / 'mix.lock.json', root / 'cd_mix'
            _write_wav(lib / 'Mechanical' / 'iron_latch_01.wav', dur_s=0.35, freq_hz=520.0)
            (lib / 'Mechanical' / 'corrupt_noise.wav').write_bytes(b'RIFF\x7c\x00\x00\x00WAVE' + b'\x00' * 120)
            ra = {'name': 'lib_mix', 'path': str(lib), 'license': 'cc0', 'weight': 1.0}
            with mock.patch.object(sfx_library, 'scan_roots', wraps=sfx_library.scan_roots) as spy:
                for i in range(3):
                    r = resolve_sfx('iron latch', cue_id=f'm{i}', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
                    self.assertEqual((r.tier, r.license), ('tier1_byo', 'cc0'))
                self.assertEqual(spy.call_count, 1)
                _write_wav(lib / 'Mechanical' / 'nested' / 'silver_chime.wav', dur_s=0.35, freq_hz=880.0)
                r_new = resolve_sfx('silver chime', cue_id='m_new', lock_path=lp, cache_dir=cd, sfx_config={'roots': [ra]})
                self.assertEqual(spy.call_count, 2); self.assertEqual((r_new.tier, r_new.license), ('tier1_byo', 'cc0')); self.assertNotEqual(r_new.source_id, r.source_id)
                self.assertEqual(resolve_from_lock_only(lp, 'm_new', cache_dir=cd).sha256, r_new.sha256)

if __name__ == '__main__': unittest.main()
