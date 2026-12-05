# -*- coding: utf-8 -*-
"""北冥引擎 · 统一声源路由层（resolve_sfx）与确定性资产锁（audio.lock.json）。"""
from __future__ import annotations
import contextlib, hashlib, inspect, json, math, os, re, shutil, sqlite3, struct, tempfile, threading, wave  # noqa: E401
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from ._file_lock import _lock_file
AUDIO_LOCK_SCHEMA, ENV_POLICY, ENV_OFFLINE = 'beiming.audio-lock/1', 'BEIMING_SFX_POLICY', 'BEIMING_SFX_OFFLINE'
POLICY_REAL_FIRST, POLICY_GPU_BNE_FIRST = 'real_first', 'gpu_bne_first'
VALID_POLICIES, VALID_TIERS = frozenset({POLICY_REAL_FIRST, POLICY_GPU_BNE_FIRST}), frozenset({'tier0_lock', 'tier1_byo', 'tier1_bne', 'tier2_freesound', 'tier3_procedural'})
ALLOWED_LICENSES = frozenset({'cc0', 'byo-commercial', 'owner-confirmed', 'procedural-generated', 'mit', 'apache-2.0'})
_ALLOWED_META_KEYS = frozenset({'norm_cat', 'source_root', 'bne_asset', 'seed', 'sr', 'generator', 'tags', 'category', 'title', 'author', 'attribution', 'duration_s'})
_HEX64_RE, _WIN_DRIVE_RE, _TOK_RE = re.compile(r'^[0-9a-f]{64}$'), re.compile(r'^[A-Za-z]:'), re.compile(r'[0-9a-zA-Z\u4e00-\u9fff]+')
_PRIV_IP_RE = re.compile(r'(?<![0-9.])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|169\.254\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?![0-9.])')
_SENSITIVE_RE = re.compile(r'(?i)(?:://[^\s/@]+@|(?:\\\\|(?<!:)//)[^\s/\\]+[/\\]|\b(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):[0-9a-f:]+|/(?:home|Users|tmp)/|[A-Za-z]:[/\\]|/mnt/data\d+/|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|\b(?:token|secret|password|passwd|authorization)\b)')
_MEMORY_LOCK = threading.RLock()
class AudioLockError(ValueError): """audio.lock.json 损坏、路径穿越、缺条目或 sha256 校验失败（Fail-Closed）。"""
@dataclass(frozen=True)
class ResolvedSfx:
    path: str; tier: str; source_id: str; license: str; sha256: str; policy: str; cache_hit: bool; duration_s: float; meta: dict[str, Any] = field(default_factory=dict)
def _check_seed(seed: Any) -> int:
    if isinstance(seed, bool) or not isinstance(seed, int): raise ValueError(f'seed 须为整数：{seed!r}')
    return seed
def _resolve_policy(policy: str | None) -> str:
    raw = os.environ.get(ENV_POLICY) if policy is None else policy
    if raw is None or (isinstance(raw, str) and not raw.strip()): return POLICY_REAL_FIRST
    if not isinstance(raw, str) or raw.strip().lower() not in VALID_POLICIES: raise ValueError(f'非法音效路由策略：{raw!r}（仅允许 real_first / gpu_bne_first）')
    return raw.strip().lower()
def _validate_rel_path(raw: Any) -> str:
    if not isinstance(raw, str): raise AudioLockError(f'锁内缓存路径须为字符串：{raw!r}')
    s = raw.replace('\\', '/').strip(); parts = [seg for seg in s.split('/') if seg]
    if not s or '\x00' in s or s.startswith('/') or _WIN_DRIVE_RE.match(s) or not parts or any(seg in ('.', '..') for seg in parts): raise AudioLockError(f'锁内缓存路径非法或含路径穿越：{raw!r}')
    return '/'.join(parts)
def _strip_win_ext(p: Path) -> Path:
    if os.name != 'nt': return p
    s = str(p)
    if len(s) > 8 and s[:8].upper() == '\\\\?\\UNC\\': return type(p)('\\\\' + s[8:])
    if len(s) >= 7 and s.startswith('\\\\?\\') and s[4].isascii() and s[4].isalpha() and s[5:7] == ':\\': return type(p)(s[4:])
    return p
def _resolve_norm(p: Path) -> Path:
    exp = p.expanduser(); res = exp.resolve()
    return res if str(exp).startswith('\\\\?\\') else _strip_win_ext(res)
def _safe_under(base_dir: Path, rel_path: str) -> Path:
    rel, base_res = _validate_rel_path(rel_path), _resolve_norm(base_dir); cand = _resolve_norm(base_res / rel)
    try: cand.relative_to(base_res); return cand
    except ValueError: raise AudioLockError(f'锁内缓存路径越界：{rel_path!r}') from None
def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''): h.update(chunk)
    return h.hexdigest()
def _is_nonempty_file(path: Path) -> bool:
    try: return path.is_file() and path.stat().st_size > 0
    except OSError: return False
def _atomic_write(dst: Path, writer: Any, *, suffix: str = '.tmp') -> Path:
    dst.parent.mkdir(parents=True, exist_ok=True); tmp: str | None = None
    try: fd, tmp = tempfile.mkstemp(dir=str(dst.parent), prefix=f'.{dst.stem}.', suffix=suffix); os.close(fd); writer(tmp); os.replace(tmp, dst); tmp = None
    finally:
        if tmp: Path(tmp).unlink(missing_ok=True)
    return dst
def _has_sensitive_text(s: str) -> bool: return bool(_PRIV_IP_RE.search(s) or _SENSITIVE_RE.search(s))
def _sanitize_meta(meta: Any) -> dict[str, Any]:
    if not isinstance(meta, dict): return {}
    out: dict[str, Any] = {}
    for k, v in meta.items():
        if not isinstance(k, str) or k not in _ALLOWED_META_KEYS: continue
        if isinstance(v, str) and not _has_sensitive_text(v): out[k] = v
        elif k == 'tags' and isinstance(v, (list, tuple)): out[k] = [x for x in v if isinstance(x, str) and not _has_sensitive_text(x)]
        elif not isinstance(v, str) and (isinstance(v, (int, bool)) or v is None or (isinstance(v, float) and math.isfinite(v))): out[k] = v
    return out
def _validate_entry(entry: Any, cid: str = '') -> dict[str, Any]:
    if not isinstance(entry, dict): raise AudioLockError(f'锁条目 {cid!r} 须为对象')
    rel, sha = _validate_rel_path(entry.get('cache_path')), entry.get('sha256')
    if not isinstance(sha, str) or not _HEX64_RE.fullmatch(sha.lower()): raise AudioLockError(f'锁条目 {cid!r} sha256 非法：{sha!r}')
    tier, sid, lic, pol, dur = entry.get('tier'), entry.get('source_id'), entry.get('license'), entry.get('policy'), entry.get('duration_s', 0.0)
    if not isinstance(tier, str) or tier not in VALID_TIERS or not isinstance(sid, str) or not sid.strip() or _has_sensitive_text(sid): raise AudioLockError(f'锁条目 {cid!r} tier/source_id 非法或含敏感信息')
    if not isinstance(lic, str) or lic.strip().lower() not in ALLOWED_LICENSES or not isinstance(pol, str) or pol not in VALID_POLICIES: raise AudioLockError(f'锁条目 {cid!r} license/policy 非法')
    if isinstance(dur, bool) or not isinstance(dur, (int, float)) or not math.isfinite(dur) or dur < 0: raise AudioLockError(f'锁条目 {cid!r} duration_s 非法：{dur!r}')
    return {'cache_path': rel, 'sha256': sha.lower(), 'tier': tier, 'source_id': sid.strip(), 'license': lic.strip().lower(), 'policy': pol, 'duration_s': round(float(dur), 6), 'meta': _sanitize_meta(entry.get('meta'))}
def _validate_lock(data: Any) -> dict[str, Any]:
    raw = data.to_dict() if isinstance(data, AudioLock) else data
    if not isinstance(raw, dict) or raw.get('schema') != AUDIO_LOCK_SCHEMA: raise AudioLockError(f'audio.lock.json schema 不匹配（期望 {AUDIO_LOCK_SCHEMA!r}）')
    pol, raw_entries = raw.get('policy', POLICY_REAL_FIRST), raw.get('entries')
    if not isinstance(pol, str) or pol not in VALID_POLICIES or not isinstance(raw_entries, dict): raise AudioLockError('audio.lock.json policy 或 entries 非法')
    entries = {}
    for cid, ent in raw_entries.items():
        if not isinstance(cid, str) or not cid.strip() or _has_sensitive_text(cid): raise AudioLockError(f'audio.lock.json cue_id 非法：{cid!r}')
        entries[cid] = _validate_entry(ent, cid)
    return {'schema': AUDIO_LOCK_SCHEMA, 'policy': pol, 'entries': entries}
class AudioLock:
    """项目级确定性音频资产锁（beiming.audio-lock/1，原子落盘 + sha256 Fail-Closed）。"""
    def __init__(self, entries: dict[str, dict[str, Any]] | None = None, *, policy: str = POLICY_REAL_FIRST, schema: str = AUDIO_LOCK_SCHEMA):
        self.schema, self.policy, self.entries = schema, _resolve_policy(policy), dict(entries or {})
    def to_dict(self) -> dict[str, Any]: return {'schema': self.schema, 'policy': self.policy, 'entries': dict(self.entries)}
    def __getitem__(self, key: str) -> Any: return self.to_dict()[key]
    def __contains__(self, key: object) -> bool: return key in self.to_dict()
    def get(self, key: str, default: Any = None) -> Any: return self.to_dict().get(key, default)
    @classmethod
    def load_lock(cls, path: str | os.PathLike) -> 'AudioLock':
        p = Path(path).expanduser()
        if not p.is_file(): raise AudioLockError(f'找不到音频资产锁：{p}')
        try: raw = json.loads(p.read_text(encoding='utf-8'), parse_constant=lambda c: (_ for _ in ()).throw(AudioLockError(f'非法 JSON 常量：{c!r}')))
        except AudioLockError: raise
        except (OSError, UnicodeDecodeError, ValueError) as e: raise AudioLockError(f'无法解析音频资产锁 {p}：{e}') from None
        v = _validate_lock(raw); return cls(v['entries'], policy=v['policy'], schema=v['schema'])
    @staticmethod
    def save_lock(path: str | os.PathLike, data: 'AudioLock | dict[str, Any]') -> Path:
        payload = json.dumps(_validate_lock(data), ensure_ascii=False, indent=2, sort_keys=True) + '\n'
        def _w(tmp: str) -> None:
            with open(tmp, 'w', encoding='utf-8', newline='\n') as f: f.write(payload); f.flush(); os.fsync(f.fileno())
        return _atomic_write(Path(path).expanduser(), _w, suffix='.tmp')
    @staticmethod
    def verify_entry(entry: dict[str, Any], base_dir: str | os.PathLike) -> Path:
        v = _validate_entry(entry); full = _safe_under(Path(base_dir), v['cache_path'])
        if not _is_nonempty_file(full): raise AudioLockError(f'锁引用缓存文件缺失或为空：{v["cache_path"]}')
        actual = _sha256_file(full)
        if actual != v['sha256']: raise AudioLockError(f'锁缓存 sha256 不匹配：{v["cache_path"]}（期望 {v["sha256"][:12]}，实际 {actual[:12]}）')
        return full
def _default_cache_dir(lock_path: Any, cache_dir: Any, sfx_config: Any) -> Path:
    if cache_dir is not None: return _resolve_norm(Path(cache_dir))
    if lock_path is not None: return _resolve_norm(_resolve_norm(Path(lock_path)).parent / 'audio_cache')
    from . import sfx_library; return _resolve_norm(sfx_library.default_cache_dir(config_path=sfx_config if isinstance(sfx_config, (str, os.PathLike)) else None))
def _cue_key(query: str, cue_id: str | None, category: str | None, seed: int, duration_s: float, sr: int) -> str:
    _check_seed(seed)
    if cue_id is not None:
        if not isinstance(cue_id, str) or not cue_id.strip(): raise ValueError(f'cue_id 须为非空字符串：{cue_id!r}')
        return ('cue_' + hashlib.sha256(cue_id.strip().encode()).hexdigest()[:16]
                if _has_sensitive_text(cue_id) else cue_id.strip())
    fields = [query.strip().lower(), (category or '').strip().lower(), str(seed), str(round(float(duration_s), 4)), str(sr)]
    # 普通键保持对既有锁的兼容，含分隔符的输入采用有边界的编码。
    raw = json.dumps(fields, ensure_ascii=False) if any('|' in v for v in fields[:2]) else '|'.join(fields)
    return 'cue_' + hashlib.sha256(raw.encode()).hexdigest()[:16]
def _pass_judge(judge_fn: Any, path: Path) -> bool:
    if judge_fn is None: return True
    res = judge_fn(str(path))
    return (bool(res.get('ok', False)) and not bool(res.get('physics_hard_fail', False))) if isinstance(res, dict) else bool(res)
def _valid_lic(raw: Any) -> str | None:
    from . import sfx_library
    try: lic = sfx_library.validate_license(raw)
    except sfx_library.SfxConfigError: return None
    return lic if lic in ALLOWED_LICENSES else None
def _probe_via_ffmpeg_duration_s(path: Path) -> float:
    try:
        import numpy as np
        from . import sfx_library
        d = 0.0
        for raw, rate in sfx_library._iter_ffmpeg_pcm(str(path), 48000):
            if isinstance(rate, bool) or not isinstance(rate, (int, float)) or not math.isfinite(rate) or rate <= 0: return 0.0
            arr = np.asarray(raw)
            if arr.ndim == 0 or not arr.size or not np.all(np.isfinite(arr)): return 0.0
            d += len(arr) / float(rate)
    except Exception: return 0.0
    return rd if math.isfinite(d) and (rd := round(d, 6)) > 0.0 else 0.0
def _probe_audio_duration_s(path: Path) -> float:
    if not _is_nonempty_file(path): return 0.0
    try:
        st_size = path.stat().st_size
        aiff_frames = 0
        with open(path, 'rb') as fh:
            hdr = fh.read(12)
            if hdr[:4] == b'FORM':
                from .sfx_library import _parse_aiff_header
                info = _parse_aiff_header(fh, st_size)
                if not info or info['frames'] <= 0: return 0.0
                aiff_frames = info['frames']
    except OSError: return 0.0
    if len(hdr) == 12 and hdr[:4] == b'RIFF' and hdr[8:12] == b'WAVE' and (rsz := struct.unpack('<I', hdr[4:8])[0]) != 0xFFFFFFFF and rsz + 8 > st_size: return 0.0
    if not aiff_frames and path.suffix.lower() in ('.mp3', '.m4a', '.mp4', '.aac'):
        return _probe_via_ffmpeg_duration_s(path)
    try: import numpy as np, soundfile as sf  # noqa: E401
    except ImportError:
        if path.suffix.lower() != '.wav':
            dur = _probe_via_ffmpeg_duration_s(path)
            return 0.0 if aiff_frames and round(dur * info['sr']) < aiff_frames else dur
        try:
            with wave.open(str(path), 'rb') as wf:
                sr, decl, sw, nc, tot_b = wf.getframerate(), wf.getnframes(), wf.getsampwidth(), wf.getnchannels(), 0
                if sr <= 0 or decl <= 0 or sw <= 0 or nc <= 0: return 0.0
                while chunk := wf.readframes(65536): tot_b += len(chunk)
                d = (decl / float(sr)) if tot_b == decl * sw * nc else 0.0
        except Exception: return 0.0
        return rd if math.isfinite(d) and (rd := round(d, 6)) > 0.0 else 0.0
    opened = False
    try:
        with sf.SoundFile(str(path)) as f:
            opened = True
            sr, decl, total_frames = int(f.samplerate), int(f.frames), 0
            if sr <= 0: return 0.0
            while len(blk := f.read(65536, always_2d=True)) > 0:
                if not np.all(np.isfinite(blk)): return 0.0
                total_frames += len(blk)
            d = (total_frames / float(sr)) if total_frames > 0 and (decl <= 0 or total_frames >= decl) and total_frames >= aiff_frames else 0.0
    except Exception as exc:
        if opened or getattr(exc, 'code', None) in (2, 3): return 0.0
        dur = _probe_via_ffmpeg_duration_s(path)
        return 0.0 if aiff_frames and round(dur * info['sr']) < aiff_frames else dur
    return rd if math.isfinite(d) and (rd := round(d, 6)) > 0.0 else 0.0
def _cache_child(cache_dir: Path, name: str) -> Path:
    if not isinstance(name, str) or not name or name in ('.', '..') or any(c in name for c in ('/', '\\', '\x00')) or _WIN_DRIVE_RE.match(name):
        raise AudioLockError('缓存子目录不能是符号链接')
    child = cache_dir / name; chk = child.expanduser()
    if chk.is_symlink() or getattr(chk, 'is_junction', lambda: False)() or _resolve_norm(child) != _resolve_norm(cache_dir) / name:
        raise AudioLockError('缓存子目录不能是符号链接')
    return child

@contextlib.contextmanager
def _stage_path(cache_dir: Path, tier: str, suffix: str):
    directory = _cache_child(cache_dir, tier)
    directory.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, prefix='.stage_', suffix=suffix)
    os.close(fd)
    try: yield Path(tmp)
    finally: Path(tmp).unlink(missing_ok=True)

def _stage_file(cache_dir: Path, tier: str, tag: str, src: Path) -> tuple[str, Path, str]:
    digest = _sha256_file(src)
    safe = re.sub(r'[^0-9A-Za-z._-]+', '_', str(tag)).strip('._')[:48] or 'asset'
    dst = _cache_child(cache_dir, tier) / f'{tier}_{safe}_{digest[:16]}{src.suffix.lower()}'
    with _lock_file(dst):
        if not dst.is_file() or _sha256_file(dst) != digest:
            os.replace(src, dst)
    return dst.relative_to(cache_dir).as_posix(), dst, digest

def _stage_candidate(cache_dir, tier, tag, src, judge_fn):
    if not _is_nonempty_file(src): return None
    with _stage_path(cache_dir, tier, src.suffix or '.wav') as tmp:
        try: shutil.copyfile(src, tmp)
        except FileNotFoundError: return None
        duration = _probe_audio_duration_s(tmp)
        if duration <= 0 or not _pass_judge(judge_fn, tmp): return None
        return (*_stage_file(cache_dir, tier, tag, tmp), duration)
def _write_staged_wav(cache_dir: Path, tier: str, tag: str, arr: Any, sr: int, *, judge_fn: Any = None) -> tuple[str, Path, str] | None:
    try:
        import numpy as np, soundfile as sf  # noqa: E401
        if (a := np.asarray(arr)).size == 0 or len(a) == 0 or not np.all(np.isfinite(a)): return None
    except Exception: return None
    with _stage_path(cache_dir, tier, '.wav') as tmp:
        sf.write(str(tmp), a, int(sr), subtype='PCM_24')
        if _probe_audio_duration_s(tmp) <= 0.0 or not _pass_judge(judge_fn, tmp): return None
        return _stage_file(cache_dir, tier, tag, tmp)
def _canon_roots(roots: list[dict[str, Any]]) -> list[tuple[str, str, str, float]]: return sorted((str(r['name']), str(Path(r['path']).expanduser().resolve()) if Path(r['path']).expanduser().is_dir() else str(r['path']), str(r['license']).strip().lower(), round(float(r.get('weight', 1.0)), 6)) for r in roots)
def _live_audio_sig(reach: list[dict[str, Any]], audio_exts: frozenset[str]) -> set[tuple[str, str, int, int]] | None:
    sig: set[tuple[str, str, int, int]] = set(); failed = False
    def _on_err(_e: OSError) -> None: nonlocal failed; failed = True
    for r in reach:
        try: root_res = Path(r['path']).expanduser().resolve()
        except OSError: return None
        for dp, dns, fns in os.walk(root_res, onerror=_on_err):
            if failed: return None
            dns[:] = sorted(d for d in dns if not d.startswith('.'))
            for fn in fns:
                if fn.startswith('.') or os.path.splitext(fn)[1].lower() not in audio_exts: continue
                fp = Path(dp) / fn
                try: rel = fp.resolve().relative_to(root_res).as_posix(); st = fp.stat()
                except (FileNotFoundError, ValueError): continue
                except OSError: return None
                if st.st_size > 0: sig.add((str(r['name']), rel, int(st.st_size), int(st.st_mtime_ns)))
    return None if failed else sig
def _live_sig_hash(live_sig: set[tuple[str, str, int, int]]) -> str: return hashlib.sha256(json.dumps(sorted(live_sig), ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()
def _index_matches_roots(db_dir: Path, expected: list[tuple[str, str, str, float]], live_sig: set[tuple[str, str, int, int]] | None, reach_names: set[str], sig_hash: str | None = None) -> bool:
    from . import sfx_library; db = sfx_library._fts_db_path(cache_dir=db_dir)
    if not db.is_file(): return False
    try:
        con = sqlite3.connect(f'{db.resolve().as_uri()}?mode=ro', uri=True, timeout=30)
        try:
            row = con.execute("SELECT v FROM meta WHERE k='schema_version'").fetchone()
            if not (row and row[0] == sfx_library._FTS_SCHEMA_VERSION): return False
            if _canon_roots([{'name': n, 'path': p, 'license': lc, 'weight': w} for n, p, lc, w in con.execute('SELECT name, path, license, weight FROM roots')]) != expected: return False
            if live_sig is not None and (db_sig := {(n, rp, int(sz), int(mt)) for n, rp, sz, mt in con.execute('SELECT r.name, i.rel_path, i.size, i.mtime_ns FROM items i JOIN roots r ON r.root_id = i.root_id') if n in reach_names}) != live_sig:
                try: saved = (db_dir / 'live_sig.sha256').read_text(encoding='utf-8').strip()
                except OSError: saved = ''
                if not (sig_hash and saved == sig_hash and db_sig <= live_sig): return False
        finally: con.close()
        return True
    except (OSError, sqlite3.Error, TypeError, ValueError): return False
@contextlib.contextmanager
def _byo_index(index_base, default_base, roots, reach, cfg_path):
    from . import sfx_library
    shared = list(dict.fromkeys((index_base, default_base)))
    if not roots:
        for directory in shared:
            db = directory / 'index.sqlite'
            if not db.is_file() and not sfx_library.INDEX_PATH.is_file(): continue
            with _lock_file(db):
                if sfx_library.available(cache_dir=directory, config_path=cfg_path):
                    # 没有配置时，已有索引登记的根仍可用；命中路径也须校验。
                    bases = []
                    if sfx_library._fts_db_has_v3_schema(db):
                        with contextlib.closing(sqlite3.connect(f'{db.as_uri()}?mode=ro', uri=True, timeout=30)) as con:
                            bases = [Path(row[0]).resolve() for row in con.execute('SELECT path FROM roots')]
                    yield directory, bases
                    return
        yield None, []
        return
    expected = _canon_roots(roots)
    fp = hashlib.sha256(json.dumps(expected, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()[:12]
    scoped = _cache_child(index_base, f'byo_index_{fp}')
    bases = [Path(r['path']).expanduser().resolve() for r in reach]
    live = _live_audio_sig(reach, sfx_library.AUDIO_EXTS)
    names = {r['name'] for r in reach}
    sig = _live_sig_hash(live) if live is not None else None
    for directory in [*shared, scoped]:
        db = directory / 'index.sqlite'
        if directory != scoped and not db.is_file(): continue
        with _lock_file(db):
            if live is None or not _index_matches_roots(directory, expected, live, names, sig):
                if directory != scoped: continue
                stats = sfx_library.scan_roots(roots, cache_dir=scoped, incremental=True)
                marker = scoped / 'live_sig.sha256'
                if sig and not stats['walk_errors']:
                    _atomic_write(marker, lambda tmp: Path(tmp).write_text(sig + '\n', encoding='utf-8'))
                else: marker.unlink(missing_ok=True)
            yield directory, bases
            return

def _try_tier1_byo(query, category, cache_dir, sfx_config, judge_fn, *, index_base=None):
    from . import sfx_library
    cfg_p = sfx_config if isinstance(sfx_config, (str, os.PathLike)) else None
    if isinstance(sfx_config, dict):
        raw = sfx_config.get('roots', [])
        if not isinstance(raw, list): raise sfx_library.SfxConfigError('sfx_config.roots 必须是数组')
        if 'roots' in sfx_config and not raw: return None
        roots = [sfx_library.validate_root_entry(item, i) for i, item in enumerate(raw)]
        if len({r['name'] for r in roots}) != len(roots): raise sfx_library.SfxConfigError('重复的 root 名称')
    else:
        cfg = sfx_library.load_config(config_path=cfg_p, env_override=cfg_p is None)
        if cfg['roots_disabled']: return None
        roots = cfg['roots']
    reach = [r for r in roots if Path(r['path']).expanduser().is_dir()]
    if roots and not reach: return None
    default = sfx_library.default_cache_dir(config_path=cfg_p).resolve()
    nc = category.strip().lower() if isinstance(category, str) and category.strip().lower() in sfx_library.NORM_CATEGORIES else None
    candidates = []
    with _byo_index(index_base or default, default, roots, reach, cfg_p) as (directory, bases):
        if directory is None: return None
        allowed = [*bases, _cache_child(directory, 'raw')]
        hits = sfx_library.search(query, norm_cat=nc, cache_dir=directory, config_path=cfg_p, limit=8)
        if not hits and nc: hits = sfx_library.search(query, cache_dir=directory, config_path=cfg_p, limit=8)
        for h in hits:
            lic = _valid_lic(h.get('license') or h.get('rights'))
            if not lic: continue
            local = sfx_library.resolve(h['id'], fetch=False, cache_dir=directory, config_path=cfg_p)
            if local:
                src = Path(local).resolve()
                if any(src.is_relative_to(b) for b in allowed): candidates.append((h, lic, src))
    for h, lic, src in candidates:
        raw_sid = str(h['id']).strip()
        sid = raw_sid if raw_sid and not _has_sensitive_text(raw_sid) else ('byo_' + hashlib.sha256(raw_sid.encode()).hexdigest()[:12])
        staged = _stage_candidate(cache_dir, 'tier1_byo', sid, src, judge_fn)
        if staged:
            rel, dst, digest, dur = staged
            return {'cache_path': rel, 'full_path': dst, 'sha256': digest, 'tier': 'tier1_byo', 'source_id': sid, 'license': lic, 'duration_s': dur, 'meta': _sanitize_meta({'norm_cat': h.get('norm_cat', ''), 'source_root': h.get('source_root', '')})}
    return None
def _norm_key(raw: Any) -> str:
    s = raw.replace('\\', '/').strip() if isinstance(raw, str) else ''
    while s.startswith('./'): s = s[2:]
    return s
def _lookup_bne_manifest(manifest: Any, keys: tuple[str, ...]) -> tuple[bool, Any]:
    wk = ('assets', 'entries', 'files', 'items')
    dicts = ([manifest] if isinstance(manifest, dict) else []) + ([v for k in wk if isinstance(manifest, dict) and isinstance(v := manifest.get(k), dict)])
    lists = ([manifest] if isinstance(manifest, list) else []) + ([v for k in wk if isinstance(manifest, dict) and isinstance(v := manifest.get(k), list)])
    names = {k.casefold() for k in keys}
    licenses = set()
    for mapping in dicts:
        for key, value in mapping.items():
            if mapping is manifest and key in wk and isinstance(value, (dict, list)): continue
            if _norm_key(key).casefold() in names:
                licenses.add(_valid_lic(value.get('license') if isinstance(value, dict) else value))
    for entries in lists:
        for entry in entries:
            if isinstance(entry, dict) and any(_norm_key(entry.get(f)).casefold() in names for f in ('path', 'rel_path', 'file', 'name', 'stem')):
                licenses.add(_valid_lic(entry.get('license')))
    return bool(licenses), licenses.pop() if len(licenses) == 1 else None
def _bne_asset_license(p: Path, rel_bne: str, bank: Path, manifest: Any, bne_license: str | None) -> str | None:
    side_hit, side_lic, meta_p = False, None, p.with_name(f'{p.stem}.meta.json')
    if not (meta_p.exists() or meta_p.is_symlink()):
        try: meta_p = next((c for c in p.parent.iterdir() if c.name.lower() == f'{p.stem.lower()}.meta.json'), meta_p)
        except OSError: pass
    if meta_p.exists() or meta_p.is_symlink():
        try:
            if not (mr := meta_p.resolve()).is_relative_to(bank) or not mr.is_file(): return None
            meta = json.loads(mr.read_text(encoding='utf-8'))
        except (OSError, UnicodeDecodeError, ValueError): return None
        if not isinstance(meta, dict) or (side_lic := _valid_lic(meta.get('license'))) is None: return None
        side_hit = True
    if manifest is False: return None
    man_hit, man_lic = False, None
    if manifest is not None and (hit := _lookup_bne_manifest(manifest, (rel_bne, p.name, p.stem)))[0]:
        if (man_lic := _valid_lic(hit[1])) is None: return None
        man_hit = True
    return (side_lic if side_lic == man_lic else None) if (side_hit and man_hit) else (side_lic if side_hit else (man_lic if man_hit else (_valid_lic(bne_license) if bne_license is not None else None)))
def _merge_bne_licenses(a: str, b: str) -> str | None: return a if a == b else (b if a == 'cc0' else (a if b == 'cc0' else None))
def _package_rate(package, default):
    import numpy as np
    rate = np.asarray(package.setdefault('sr', default))
    if rate.ndim or rate.dtype.kind not in 'iu' or int(rate) <= 0:
        raise ValueError('音色包采样率须为正整数')
    return int(rate)

def _try_tier1_bne(query: str, cue_id: str | None, category: str | None, bne_bank_dir: Any, cache_dir: Path, seed: int, sr: int, judge_fn: Any, bne_license: str | None = None) -> dict[str, Any] | None:
    s0 = _check_seed(seed) & 0x7FFFFFFF
    if not bne_bank_dir or not Path(bne_bank_dir).expanduser().is_dir(): return None
    bank, q_toks, all_bne, by_dir, cands = Path(bne_bank_dir).expanduser().resolve(), {t.lower() for t in _TOK_RE.findall(f'{cue_id or ""} {query} {category or ""}') if len(t) >= 2}, [], {}, []
    for p in sorted(bank.rglob('*')):
        if p.suffix.lower() != '.bne' or not p.is_file(): continue
        try: rel_bne = p.resolve().relative_to(bank).as_posix()
        except (OSError, ValueError): continue
        all_bne.append((p, rel_bne)); by_dir.setdefault((p.parent, p.stem.lower()), (p, rel_bne))
    for p, rel_bne in all_bne:
        stem = p.stem.lower()
        if stem.endswith('_evt') and (p.parent, stem[:-4] + '_tex') in by_dir: continue
        if (sc := len(q_toks & {t.lower() for t in _TOK_RE.findall(rel_bne[:-4]) if len(t) >= 2}) + (10 if cue_id and cue_id.strip().lower() == stem else 0)) > 0: cands.append((sc, rel_bne, p))
    if not cands: return None
    mp, manifest = bank / 'manifest.json', None
    if mp.exists() or mp.is_symlink():
        try: mp_res = mp.resolve(); manifest = json.loads(mp_res.read_text(encoding='utf-8')) if mp_res.is_relative_to(bank) and mp_res.is_file() else False
        except (OSError, UnicodeDecodeError, ValueError): manifest = False
        if not isinstance(manifest, (dict, list)): return None
    import numpy as np; from scipy.signal import resample_poly; from . import bne
    for _sc, rel_bne, p in sorted(cands, key=lambda x: (-x[0], x[1])):
        if (lic := _bne_asset_license(p, rel_bne, bank, manifest, bne_license)) is None: continue
        evt_info = by_dir.get((p.parent, p.stem.lower()[:-4] + '_evt')) if p.stem.lower().endswith('_tex') else None
        if evt_info and ((evt_lic := _bne_asset_license(evt_info[0], evt_info[1], bank, manifest, bne_license)) is None or (lic := _merge_bne_licenses(lic, evt_lic)) is None): continue
        try:
            package = bne.load_bne(p)
            src_sr = _package_rate(package, bne.SR)
            if evt_info is not None:
                events = bne.load_bne(evt_info[0])
                if _package_rate(events, bne.SR) != src_sr or int(package.get('c_n', 0)) <= 0: continue
                y, s = bne.full_render(package, events, int(package['c_n']), seed=s0)
            else: y, s = bne.render_layer(package, seed=s0)
            x = np.asarray(bne.ms_to_lr(y, s), dtype=np.float64)
        except Exception: continue
        if x.size == 0 or len(x) == 0 or not np.all(np.isfinite(x)): continue
        if sr != src_sr:
            g = math.gcd(sr, src_sr)
            x = resample_poly(x, sr // g, src_sr // g, axis=0)
        if x.size == 0 or len(x) == 0 or not np.all(np.isfinite(x)) or not math.isfinite(pk := float(np.max(np.abs(x)))): continue
        x = x * (0.95 / pk) if pk > 0.99 else x
        if np.all(np.isfinite(x)) and (staged := _write_staged_wav(cache_dir, 'tier1_bne', p.stem, x, sr, judge_fn=judge_fn)) is not None:
            return {'cache_path': staged[0], 'full_path': staged[1], 'sha256': staged[2], 'tier': 'tier1_bne', 'source_id': f'bne:{p.stem}', 'license': lic, 'duration_s': round(len(x) / float(sr), 6), 'meta': {'bne_asset': p.name, 'seed': s0, 'sr': int(sr)}}
    return None
def _try_tier2_freesound(query: str, category: str | None, cache_dir: Path, fetcher: Any, offline: bool, duration_s: float, sr: int, judge_fn: Any) -> dict[str, Any] | None:
    if offline or fetcher is None: return None
    t2_dir = _cache_child(cache_dir, 'tier2_freesound'); t2_dir.mkdir(parents=True, exist_ok=True)
    kw_args, use_kw = {'query': query, 'category': category, 'cache_dir': str(t2_dir), 'duration_s': duration_s, 'sr': sr}, True
    try: sig = inspect.signature(fetcher)
    except (TypeError, ValueError): sig = None
    if sig is not None:
        try: sig.bind(**kw_args)
        except TypeError:
            try: sig.bind(query, str(t2_dir)); use_kw = False
            except TypeError: return None
    try: res = fetcher(**kw_args) if use_kw else fetcher(query, str(t2_dir))
    except Exception: return None
    if not res or isinstance(res, (str, bytes, os.PathLike)): return None
    src_raw, sid, raw_lic, extra = ((res.get('path'), res.get('source_id'), res.get('license'), res.get('meta')) if isinstance(res, dict) else (getattr(res, 'path', None), getattr(res, 'source_id', None), getattr(res, 'license', None), getattr(res, 'meta', None)))
    if (lic_low := _valid_lic(raw_lic)) is None or not isinstance(src_raw, (str, os.PathLike)) or not str(src_raw).strip(): return None
    src = Path(src_raw)
    tag = str(sid).strip() if isinstance(sid, str) and sid.strip() and not _has_sensitive_text(sid) else ('fs_' + hashlib.sha256(f'{query}|{src.name}'.encode()).hexdigest()[:12])
    staged = _stage_candidate(cache_dir, 'tier2_freesound', tag, src, judge_fn)
    if not staged: return None
    rel, dst, digest, dur = staged
    return {'cache_path': rel, 'full_path': dst, 'sha256': digest, 'tier': 'tier2_freesound', 'source_id': tag, 'license': lic_low, 'duration_s': dur, 'meta': _sanitize_meta(extra)}
def _synthesize_procedural(query: str, category: str | None, cache_dir: Path, seed: int, duration_s: float, sr: int) -> dict[str, Any]:
    _check_seed(seed); import numpy as np; from scipy.signal import resample_poly; from . import dsp, procedural as P
    nq, nc = query.strip().lower(), (category or '').strip().lower()
    dur, txt = max(0.08, float(duration_s)), f'{nc} {nq}'
    s0 = int(hashlib.sha256(f'{nq}|{nc}|{seed}'.encode()).hexdigest()[:8], 16) & 0x7FFFFFFF
    rules = (
        (('scissor', 'shear', 'paper', 'cloth', '剪', '纸', '布'), lambda: (P.shearing_cut(dur=dur, material='silk_fabric' if any(k in txt for k in ('cloth', 'silk', '布', '衣')) else 'xuan_paper', seed=s0)[0], 'shearing_cut')),
        (('pour', 'water', 'cup', 'tea', 'coffee', '倒水', '注水', '水'), lambda: (P.pouring_vessel(dur=dur, seed=s0)[0], 'pouring_vessel')),
        (('bubble', 'drip', '气泡', '滴'), lambda: (P.minnaert_bubbles(dur=dur, seed=s0)[0], 'minnaert_bubbles')),
        (('thunder', 'storm', '雷', '暴'), lambda: (P.thunder_strike(dur=max(dur, 0.4), seed=s0)[0], 'thunder_strike')),
        (('blast', 'explos', 'firework', '爆', '炮'), lambda: (P.shock_blast(dur=dur, seed=s0)[0], 'shock_blast')),
        (('coin', 'disc', '硬币', '弹跳'), lambda: (P.bouncing_disc(dur=dur, material='coin_brass', seed=s0)[0], 'bouncing_disc')),
        (('ambien', 'outdoor', 'wind', 'rain', 'forest', 'street', '户外', '环境', '风', '雨'), lambda: (
            (lambda gw, tw: 0.65 * dsp.un_safe(gw[:min(len(gw), len(tw))]) + 0.45 * dsp.un_safe(tw[:min(len(gw), len(tw))]))(
                P.aerodynamic_whoosh(dur=dur, profile='wing_gust', seed=s0)[0], P.phisem_particles(dur=dur, material='dry_leaves' if any(k in txt for k in ('forest', 'leaf', 'leaves', 'wind', '户外', '风')) else 'gravel', count=max(16, int(dur * 30)), seed=s0 + 1)[0]), 'outdoor_bed')),
        (('whoosh', 'swish', '破空', '挥'), lambda: (P.aerodynamic_whoosh(dur=dur, profile='whip', seed=s0)[0], 'aerodynamic_whoosh')),
        (('mech', 'gear', 'clock', 'latch', 'metal', 'shutter', 'ratchet', '机械', '齿轮', '发条', '快门', '锁', '金属'), lambda: (P.modal_impact(material='metal_plate', dur=dur, hardness=0.82, radiation='accel', seed=s0)[0], 'modal_impact:metal_plate')),
        (('ceramic', 'glass', '瓷', '杯', '玻璃'), lambda: (P.modal_impact(material='ceramic', dur=dur, hardness=0.72, seed=s0)[0], 'modal_impact:ceramic')),
        (('foley', 'footstep', 'gravel', 'indoor', 'room', '拟音', '脚步', '室内'), lambda: (P.phisem_particles(dur=dur, material='gravel', count=max(12, int(dur * 24)), seed=s0)[0], 'phisem_particles:gravel')),
        (('ui', 'beep', 'pop', 'cartoon', '提示'), lambda: (P.stylized_cartoon(kind='pop', dur=dur, seed=s0)[0], 'stylized_cartoon:pop')),
    )
    w, gen = next((fn() for ks, fn in rules if any(k in txt for k in ks)), (None, ''))
    if w is None: w, gen = P.modal_impact(material='wood_hollow', dur=dur, seed=s0)[0], 'modal_impact:wood_hollow'
    arr = np.nan_to_num(np.asarray(w, dtype=np.float64), nan=0.0, posinf=0.0, neginf=0.0)
    st = dsp.hp(arr if arr.ndim == 2 and arr.shape[1] == 2 else dsp.stereo(arr.reshape(-1), 0.0), 30.0, 2) if len(arr) > 64 else (arr if arr.ndim == 2 and arr.shape[1] == 2 else dsp.stereo(arr.reshape(-1), 0.0))
    lr, rr = dsp.rms(st[:, 0]), dsp.rms(st[:, 1])
    if max(lr, rr) > 1e-9 and (max(lr, rr) / max(min(lr, rr), 1e-9)) > 1.8:
        mid, side = 0.5 * (st[:, 0] + st[:, 1]), 0.25 * (st[:, 0] - st[:, 1]); st = np.stack([mid + side, mid - side], axis=1)
    st = dsp.fade(dsp.norm(st, 0.75), min(0.005, dur * 0.05), min(0.015, dur * 0.12))
    if len(st): st[0], st[-1] = 0.0, 0.0
    if int(sr) != dsp.SR: g = math.gcd(int(sr), dsp.SR); st = resample_poly(st, int(sr) // g, dsp.SR // g, axis=0)
    if (staged := _write_staged_wav(cache_dir, 'tier3_procedural', f'{gen}_{s0}', st, sr)) is None: raise AudioLockError(f'程序化合成写出校验失败：{gen}')
    return {'cache_path': staged[0], 'full_path': staged[1], 'sha256': staged[2], 'tier': 'tier3_procedural', 'source_id': f'proc:{gen}:seed={s0}', 'license': 'procedural-generated', 'duration_s': round(len(st) / float(sr), 6), 'meta': {'generator': gen, 'seed': s0, 'sr': int(sr)}}
def _locked_result(entry: dict[str, Any], verified: Path, pol: str) -> ResolvedSfx: return ResolvedSfx(str(verified), 'tier0_lock', entry['source_id'], entry['license'], entry['sha256'], entry.get('policy', pol), True, float(entry.get('duration_s', 0.0)), {**dict(entry.get('meta') or {}), 'origin_tier': entry['tier']})
def resolve_sfx(query: str, *, cue_id: str | None = None, category: str | None = None, policy: str | None = None, lock_path: str | os.PathLike | None = None, lock: AudioLock | dict[str, Any] | None = None,
                cache_dir: str | os.PathLike | None = None, sfx_config: str | os.PathLike | dict[str, Any] | None = None, bne_bank_dir: str | os.PathLike | None = None, bne_license: str | None = None, freesound_fetcher: Any = None,
                judge_fn: Any = None, offline: bool | None = None, seed: int = 0, duration_s: float = 0.6, sr: int = 48000, _persist_lock: bool = True) -> ResolvedSfx:
    """统一声源路由解析：优先命中确定性资产锁，其次按策略逐级回退并原子写入 audio.lock.json。"""
    if not isinstance(query, str) or not query.strip(): raise ValueError(f'query 须为非空字符串：{query!r}')
    if isinstance(seed, bool) or not isinstance(seed, int) or isinstance(sr, bool) or not isinstance(sr, int) or sr <= 0: raise ValueError(f'seed/sr 参数非法：seed={seed!r}, sr={sr!r}')
    if isinstance(duration_s, bool) or not isinstance(duration_s, (int, float)) or not math.isfinite(duration_s) or duration_s <= 0: raise ValueError(f'duration_s 须为正有限数：{duration_s!r}')
    eff_policy, env_offline = _resolve_policy(policy), str(os.environ.get(ENV_OFFLINE, '')).strip().lower() in ('1', 'true', 'yes', 'on')
    is_offline, eff_cache, key = env_offline or bool(offline), _default_cache_dir(lock_path, cache_dir, sfx_config), _cue_key(query, cue_id, category, seed, duration_s, sr)
    lp = Path(lock_path).expanduser() if lock_path is not None else None
    persistent = lp is not None and _persist_lock
    def current_lock():
        data = _validate_lock(lock) if lock is not None else None
        obj = AudioLock(data['entries'], policy=data['policy']) if data else AudioLock(policy=eff_policy)
        if lp is not None and (persistent or lock is None) and lp.is_file():
            disk = AudioLock.load_lock(lp)
            obj.entries.update(disk.entries)
            obj.policy = disk.policy
            return obj, disk
        return obj, None

    def sync(obj):
        if isinstance(lock, AudioLock): lock.entries.update(obj.entries)
        elif isinstance(lock, dict): lock['entries'].update(obj.entries)

    def winner(obj, disk):
        entry = obj.entries[key]
        result = _locked_result(entry, AudioLock.verify_entry(entry, eff_cache), obj.policy)
        if persistent and (disk is None or key not in disk.entries): AudioLock.save_lock(lp, obj)
        sync(obj)
        return result

    use_lock = lock is not None or lp is not None
    if use_lock:
        with (_lock_file(lp) if persistent else contextlib.nullcontext()), (_MEMORY_LOCK if lock is not None else contextlib.nullcontext()):
            obj, disk = current_lock()
            if key in obj.entries: return winner(obj, disk)
    picked = (_try_tier1_bne(query, cue_id, category, bne_bank_dir, eff_cache, seed, sr, judge_fn, bne_license=bne_license) if eff_policy == POLICY_GPU_BNE_FIRST else None) or _try_tier1_byo(query, category, eff_cache, sfx_config, judge_fn, index_base=eff_cache if cache_dir is not None else None) or _try_tier2_freesound(query, category, eff_cache, freesound_fetcher, is_offline, duration_s, sr, judge_fn) or _synthesize_procedural(query, category, eff_cache, seed, duration_s, sr)
    entry = _validate_entry({**picked, 'policy': eff_policy}, key)
    if use_lock:
        with (_lock_file(lp) if persistent else contextlib.nullcontext()), (_MEMORY_LOCK if lock is not None else contextlib.nullcontext()):
            obj, disk = current_lock()
            if key in obj.entries: return winner(obj, disk)
            obj.entries[key] = entry
            if persistent: AudioLock.save_lock(lp, obj)
            sync(obj)
    return ResolvedSfx(str(picked['full_path']), entry['tier'], entry['source_id'], entry['license'], entry['sha256'], eff_policy, False, entry['duration_s'], dict(entry['meta']))
def prepare_audio_lock(cues: list[dict[str, Any]] | dict[str, Any], lock_path: str | os.PathLike, **kwargs: Any) -> dict[str, ResolvedSfx]:
    """渲染前批量选材并原子写入 audio.lock.json。"""
    eff_policy, lp = _resolve_policy(kwargs.get('policy')), Path(lock_path).expanduser()
    with _lock_file(lp): lock_obj = AudioLock.load_lock(lp) if lp.is_file() else AudioLock(policy=eff_policy)
    items = [(cid, {'query': s} if isinstance(s, str) else dict(s)) for cid, s in cues.items()] if isinstance(cues, dict) else [(s.get('cue_id'), {k: v for k, v in s.items() if k != 'cue_id'}) for s in cues]
    results: dict[str, ResolvedSfx] = {}; cue_caches: dict[str, Path] = {}
    for cid, spec in items:
        q, merged = spec.pop('query', None), {k: v for k, v in {**kwargs, **spec}.items() if k not in ('lock', 'lock_path', '_persist_lock', 'cue_id')}
        if not isinstance(q, str) or not q.strip(): raise ValueError(f'query 须为非空字符串：{q!r}')
        eff_cid = _cue_key(q, cid, merged.get('category'), merged.get('seed', 0), merged.get('duration_s', 0.6), merged.get('sr', 48000))
        cue_caches[eff_cid] = _default_cache_dir(lp, merged.get('cache_dir'), merged.get('sfx_config'))
        results[eff_cid] = resolve_sfx(q, cue_id=eff_cid, lock=lock_obj, lock_path=lp, _persist_lock=False, **merged)
    with _lock_file(lp):
        disk = AudioLock.load_lock(lp) if lp.is_file() else AudioLock(policy=eff_policy)
        new_entries: dict[str, dict[str, Any]] = {}
        for k in results:
            if k in disk.entries:
                existing = disk.entries[k]; results[k] = _locked_result(existing, AudioLock.verify_entry(existing, cue_caches[k]), eff_policy)
            else: new_entries[k] = lock_obj.entries[k]
        if new_entries or not lp.is_file(): AudioLock.save_lock(lp, AudioLock({**new_entries, **disk.entries}, policy=disk.policy))
    return results
def resolve_from_lock_only(lock_path: str | os.PathLike, cue_id: str, cache_dir: str | os.PathLike | None = None) -> ResolvedSfx:
    """渲染期严格读锁：零网络、零扫盘、零重合成；缺锁、缺条目或哈希不匹配一律 Fail-Closed。"""
    if not isinstance(cue_id, str) or not cue_id.strip(): raise AudioLockError(f'cue_id 须为非空字符串：{cue_id!r}')
    lock_path = Path(lock_path).expanduser()
    lock_obj, key = AudioLock.load_lock(lock_path), _cue_key('', cue_id, None, 0, 0, 0)
    if key not in lock_obj.entries: raise AudioLockError(f'audio.lock.json 缺少 cue_id：{key!r}')
    entry = lock_obj.entries[key]; return _locked_result(entry, AudioLock.verify_entry(entry, _default_cache_dir(lock_path, cache_dir, None)), lock_obj.policy)


def _decode_template_audio(path: Path, *, sr: int, max_dur_s: float | None, mono: bool, strict: bool) -> tuple[Any, float] | None:
    import numpy as np, soundfile as sf, soxr  # noqa: E401
    from . import library, sfx_library
    try:
        sr_i = int(sr)
        try: x, rate = sf.read(str(path), dtype='float64', always_2d=True)
        except Exception: x, rate = sfx_library._decode_via_ffmpeg(str(path), sr_i)
        if len(x) == 0 or not np.all(np.isfinite(x)):
            raise AudioLockError(f'模板音频为空或含非有限样本：{path.name}')
        x = sfx_library._to_stereo(np.asarray(x, dtype=np.float64))
        if int(rate) != sr_i: x = np.asarray(soxr.resample(x, float(rate), float(sr_i), quality='HQ'), dtype=np.float64)
        if len(x) == 0 or not np.all(np.isfinite(x)):
            raise AudioLockError(f'模板音频重采样后无效：{path.name}')
        orig_len = len(x)
        orig_anchor = float(min(max(0.0, float(library.sync_anchor(x, sr=sr_i))), max(0, orig_len - 1) / float(sr_i)))
        anchor_s = orig_anchor
        if max_dur_s is not None:
            max_n = max(1, int(round(float(max_dur_s) * sr_i)))
            if orig_len > max_n:
                anchor_idx = int(round(orig_anchor * sr_i))
                lead_n = min(anchor_idx, int(round(min(0.08, float(max_dur_s) * 0.25) * sr_i)))
                start = max(0, min(anchor_idx - lead_n, orig_len - max_n))
                end = start + max_n
                x = x[start:end].copy()
                if start > 0:
                    fi = min(max_n // 8, max(0, anchor_idx - start) // 2, int(round(0.003 * sr_i)))
                    if fi > 1: x[:fi] *= (0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fi))))[:, None]
                if end < orig_len:
                    fn = min(max_n // 4, int(round(min(0.03, float(max_dur_s) * 0.25) * sr_i)))
                    if fn > 1: x[-fn:] *= (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fn))))[:, None]
                anchor_s = float(min(max(0.0, orig_anchor - start / float(sr_i)), max(0, len(x) - 1) / float(sr_i)))
        return (x.mean(axis=1) if mono else x), anchor_s
    except AudioLockError:
        if strict: raise
        return None
    except Exception as exc:
        if strict: raise AudioLockError(f'模板锁定音频解码失败（{path.name}）：{exc}') from None
        return None


def load_template_cue(cue_id: str, query: str, *, sr: int = 48000, max_dur_s: float | None = None, mono: bool = False,
                      lock_path: str | os.PathLike | None = None, cache_dir: str | os.PathLike | None = None,
                      policy: str | None = None, bne_bank_dir: str | os.PathLike | None = None, bne_license: str | None = None) -> tuple[Any, float] | None:
    """模板实录优先加载（三态：渲染期锁 Fail-Closed > 本地离线 BYO/BNE > CI/离线程序化兜底）。"""
    if not isinstance(cue_id, str) or not cue_id.strip(): raise ValueError(f'cue_id 须为非空字符串：{cue_id!r}')
    if not isinstance(query, str) or not query.strip(): raise ValueError(f'query 须为非空字符串：{query!r}')
    if isinstance(sr, bool) or not isinstance(sr, int) or sr <= 0: raise ValueError(f'sr 须为正整数：{sr!r}')
    if max_dur_s is not None and (isinstance(max_dur_s, bool) or not isinstance(max_dur_s, (int, float)) or not math.isfinite(max_dur_s) or max_dur_s <= 0):
        raise ValueError(f'max_dur_s 须为正有限数：{max_dur_s!r}')
    env_lock = (os.environ.get('BEIMING_AUDIO_LOCK') or '').strip()
    if lock_path is not None or env_lock:
        raw_lp = lock_path if lock_path is not None else env_lock
        if isinstance(raw_lp, str) and not raw_lp.strip(): raise AudioLockError('lock_path 不能为空')
        lp = Path(raw_lp).expanduser()
        lock_obj, key = AudioLock.load_lock(lp), _cue_key('', cue_id, None, 0, 0, 0)
        if key not in lock_obj.entries: return None
        res = resolve_from_lock_only(lp, cue_id, cache_dir=cache_dir)
        origin_tier = res.meta.get('origin_tier') or res.tier
        if res.tier == 'tier3_procedural' or origin_tier == 'tier3_procedural': return None
        return _decode_template_audio(Path(res.path), sr=sr, max_dur_s=max_dur_s, mono=mono, strict=True)
    env_offline = str(os.environ.get(ENV_OFFLINE, '')).strip().lower() in ('1', 'true', 'yes', 'on')
    has_byo = bool((os.environ.get('BEIMING_SFX_CONFIG') or '').strip() or (os.environ.get('BEIMING_SFX_ROOT') or '').strip())
    if (has_byo or bne_bank_dir) and not env_offline:
        eff_policy = _resolve_policy(policy)
        eff_cache = _default_cache_dir(None, cache_dir, None)
        picked = (
            _try_tier1_bne(query, cue_id, None, bne_bank_dir, eff_cache, 0, sr, None, bne_license=bne_license)
            if eff_policy == POLICY_GPU_BNE_FIRST else None
        ) or (
            _try_tier1_byo(query, None, eff_cache, None, None, index_base=eff_cache if cache_dir is not None else None)
            if has_byo else None
        )
        if picked is not None:
            return _decode_template_audio(Path(picked['full_path']), sr=sr, max_dur_s=max_dur_s, mono=mono, strict=False)
    return None
