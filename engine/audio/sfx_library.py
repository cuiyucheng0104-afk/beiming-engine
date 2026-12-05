# -*- coding: utf-8 -*-
"""北冥引擎 · 通用 BYO（Bring Your Own）本地/内网共享盘音效库扫盘、FTS5 索引与检索加载。

公仓不含任何私有静态音效索引或云盘硬编码：
  - 配置文件：`~/.config/beiming/sfx.json`（可用 `BEIMING_SFX_CONFIG` 覆盖），支持多目录 `roots`
    （兼容 Windows UNC `\\\\server\\share\\...`、盘符 `Z:\\...`、macOS `/Volumes/...` 与 Linux `/mnt/...`）。
  - 环境变量覆盖：`BEIMING_SFX_ROOT`（快速指定本地/挂载库根）、`BEIMING_SFX_CACHE`（FTS5 数据库与本地缓存目录）。
  - 扫盘建索引：`scan_roots()` / `build_fts_from_roots()` 递归扫描音频目录，纯 Python 解析 WAV/AIFF/FLAC 头
    （其余格式可选 `ffprobe`、无则优雅降级），按 `(root_id, rel_path, mtime_ns, size)` 做 O(1) 增量更新并写入本地 SQLite FTS5。
  - 无外部库时（如 CI 环境）：`available()` 返回 `False`，`load_index()` / `search()` 优雅返回空列表 `[]`，零网络请求、不报错。

许可证白名单与合规门禁见 `docs/rights/sfx-library.md` 与 `tools/verify_provenance.py`。
"""
from __future__ import annotations

import gzip
import hashlib
import json
import math
import os
import re
import shutil
import sqlite3
import struct
import subprocess
import tempfile
import threading
import time
import warnings
from functools import lru_cache
from pathlib import Path

from . import _env
from ._file_lock import _lock_file
from .sfx_vocab import CJK_RE, load_ucs, search_ucs, tokenize_query

INDEX_PATH = Path(__file__).resolve().parent / 'sfx_library_index.jsonl'
MANIFEST_PATH = Path(__file__).resolve().parent / 'sfx_library_manifest.json'
GIDS_PATH = Path(__file__).resolve().parent / 'sfx_library_gids.json.gz'

ENV_CONFIG = 'BEIMING_SFX_CONFIG'
ENV_ROOT = 'BEIMING_SFX_ROOT'
ENV_CACHE = 'BEIMING_SFX_CACHE'

_FTS_SCHEMA_VERSION = '3'

AUDIO_EXTS = frozenset({'.wav', '.aif', '.aiff', '.flac', '.mp3', '.ogg', '.m4a'})
# 纯 Python 不解析时长的有损/容器格式（需 ffprobe 获取准确时长与采样率）
_FFPROBE_EXTS = frozenset({'.mp3', '.ogg', '.m4a'})

# BYO 允许许可白名单（未知或空 license 一律拒绝）
ALLOWED_LICENSES = frozenset({
    'cc0',
    'byo-commercial',
    'owner-confirmed',
    'procedural-generated',
    'mit',
    'apache-2.0',
})

RIGHTS_STATUS = 'byo-commercial'
RESIDUE_TAG = 'third-party-files'
SOURCE_RESIDUE: dict[str, list[str]] = {}
SUBLIBRARY_NOTES: dict[str, str] = {}

# 瑕疵清单的小节标题 → 缺陷标记（向后兼容旧 CSV 离线工具）
_DEFECT_KINDS = (
    (('FORM', 'AIFF'), 'aiff_renamed_from_wav'),
    (('0 字节', '空文件'), 'zero_byte_deleted'),
)

_REQUIRED_COLS = ('品牌', '子库', '文件名', '所在目录', '时长(秒)', '采样率', '位深', '声道', '描述/关键词', '分类', '子分类')

NORM_CATEGORIES = {
    'ambience': '环境底噪与城市/自然实景（人群、交通、房间底、风雨）',
    'mechanical': '机械机关、金属咬合、伺服电机、齿轮与门锁',
    'impact': '撞击、重击、落物、拳击与低频冲击',
    'whoosh': '破空、挥砍、飞掠、扫频、转场与上升音',
    'energy': '能量、电流、雷电、等离子、蓄力与充放电',
    'ui_scifi': '科幻界面、按键提示音、全息、雷达、警报与故障音',
    'weapon': '枪械、炮火、激光武器、爆炸与装弹',
    'creature': '怪兽、生物吼叫、动物虫鸟与奇幻生物',
    'debris': '碎裂、石块、木头、玻璃、金属残片与坍塌',
    'foley': '拟音脚步、衣物摩擦、身体动作与日常器物',
    'vocal': '人声呼喊、呼吸、低语、嘶吼与实验人声',
    'drone': '持续低鸣、嗡鸣、紧张氛围与噪声底',
    'other': '其他设计音效与实验素材',
}

ROLE_DESCRIPTIONS = {
    'oneshot': '短促单发拟音/打击/提示音（<=4s）',
    'transition': '转场/扫频/破空/蓄力变换（<=12s）',
    'bed': '长环境底/持续氛围（>=10s，适合循环铺底）',
    'sequence': '中长段连续动作/多段机械或演化事件',
}

# 加权分类词表：避免线性短路导致 ui_scifi / creature 偏科，按字段权重打分
_CAT_KEYWORDS: dict[str, re.Pattern] = {
    'foley': re.compile(
        r'\b(footsteps?|foley|cloth|fabric|leather|paper|book|pages?|chair|table|water|splash|droplets?|'
        r'pour|glassware|scissors?|snip|brush|scrape|slide|body.?movement|flesh|jump|climb|keys?|zipper|'
        r'velcro|rustle|writing|pen|pencil|keyboard|typing|cup|plate|cutlery|kitchen)\b',
        re.I,
    ),
    'mechanical': re.compile(
        r'\b(mechan(?:ic|ical|ism|isms)?|servo|gears?|ratchet|clockwork|escapement|click|clack|latch|lock|'
        r'unlock|doors?|hatch|gate|metal|metallic|forge|drill|motor|engine|industrial|hydraulic|pneumatic|'
        r'chain|drawbridge|machine|machinery|steam|lever|valve|piston|hinge|bolt|spring|switch|button|'
        r'knob|dial|shutter|motorcycle|vehicle|car|truck|train|machining|winch|pulley|cog|robotic?)\b',
        re.I,
    ),
    'impact': re.compile(
        r'\b(impacts?|hits?|punch(?:es)?|kicks?|snare|slams?|thuds?|thumps?|boom|crash(?:es)?|bash|'
        r'strikes?|melee|smack|knock|drop|fall|clang|bang|stomp|slap|punching|transient|drum|kickdrum)\b',
        re.I,
    ),
    'whoosh': re.compile(
        r'\b(whoosh(?:es)?|woosh(?:es)?|swish|passby|pass.?by|flyby|fly.?by|swings?|swipes?|risers?|'
        r'swells?|sweeps?|morph|transform|teleport|takeoff|accelerat\w*|decelerat\w*|shepard|stingers?|'
        r'power.?up|power.?down|whip|transition|flypast)\b',
        re.I,
    ),
    'ambience': re.compile(
        r'\b(ambien\w*|atmos(?:phere)?|room.?tone|roomtone|crowd|walla|street|traffic|city|urban|metro|'
        r'subway|park|riverside|museum|restaurant|cafe|mall|market|rain|thunderstorm|river|ocean|sea|waves?|'
        r'forest|jungle|woods?|wind|breeze|mangrove|ferry|rooftop|outdoor|indoor|nature|wilderness|'
        r'harbor|airport|station|office|hallway|waitan|shanghai)\b',
        re.I,
    ),
    'debris': re.compile(
        r'\b(debris|shatter\w*|collapse\w*|rubble|pebbles?|gravel|glass.?break|glass|stones?|rocks?|'
        r'wood.?break|brick|crumble\w*|break(?:ing)?|smash\w*|destruction|rockfall|splinter\w*|crack\w*|'
        r'cave.?in|avalanche)\b',
        re.I,
    ),
    'weapon': re.compile(
        r'\b(weapons?|guns?|rifles?|pistols?|shotguns?|blasters?|cannons?|rockets?|grenades?|mines?|'
        r'ammo|ammunition|reload\w*|lasers?|snipers?|flamer|crossbow|explos\w*|explode\w*|blasts?|'
        r'turrets?|bullets?|shells?|gunshot|firearm|swords?|blades?|arrows?|bow|artillery|bomb)\b',
        re.I,
    ),
    'energy': re.compile(
        r'\b(energy|electric(?:ity|al)?|lightning|sparks?|plasma|neutron|particle|centrifuge|reactor|'
        r'charge|discharge|shield|volt|arc|zap|ion|beam|forcefield|magnetic|electromagnetic|tesla)\b',
        re.I,
    ),
    'ui_scifi': re.compile(
        r'\b(ui|hud|beeps?|chimes?|notification|interface|console|hologram|glitch\w*|alarms?|confirm|'
        r'denied|scanners?|telemetry|menus?|hover|popup|cyber|digital|sonar|radar|computer|display|'
        r'screen|readout|sci.?fi|scifi|hitech|hi.?tech|futuristic|data.?stream|terminal)\b',
        re.I,
    ),
    'creature': re.compile(
        r'\b(monsters?|creatures?|beasts?|roars?|growls?|snarls?|hiss(?:es|ing)?|dragons?|aliens?|'
        r'insects?|bugs?|birds?|frogs?|animals?|wolves?|wolf|dogs?|cats?|horses?|lions?|wings?|'
        r'chirp\w*|bark\w*|howl\w*|dinosaur|creature_vox)\b',
        re.I,
    ),
    'vocal': re.compile(
        r'\b(vocals?|voices?|screams?|shouts?|grunts?|breaths?|breathing|sighs?|whispers?|coughs?|'
        r'laughs?|laughter|cry|crying|gasps?|pain|taunts?|evp|speech|chants?|dialogue|yell\w*|groans?)\b',
        re.I,
    ),
    'drone': re.compile(
        r'\b(drones?|hums?|buzz(?:es|ing)?|static|noise|tones?|pulses?|textures?|waterphone|bowed|'
        r'sustained|tension|nightmare|subbass|sub.?bass|rumble|pads?|ominous|dark.?atmos)\b',
        re.I,
    ),
}

# UCS 顶层大类 → 北冥标准大类映射
_UCS_CATEGORY_TO_NORM: dict[str, str] = {
    'AMBIENCE': 'ambience',
    'AIR': 'ambience',
    'RAIN': 'ambience',
    'WATER': 'foley',
    'WEATHER': 'ambience',
    'WIND': 'ambience',
    'ANIMALS': 'creature',
    'BIRDS': 'creature',
    'CREATURES': 'creature',
    'DESTRUCTION': 'debris',
    'GLASS': 'debris',
    'ICE': 'debris',
    'ROCK': 'debris',
    'WOOD': 'debris',
    'DOORS': 'mechanical',
    'CLOCKS': 'mechanical',
    'GEARS': 'mechanical',
    'MACHINES': 'mechanical',
    'MECHANICAL': 'mechanical',
    'METAL': 'mechanical',
    'MOTORS': 'mechanical',
    'TOOLS': 'mechanical',
    'VEHICLES': 'mechanical',
    'AIRCRAFT': 'mechanical',
    'BOATS': 'mechanical',
    'TRAINS': 'mechanical',
    'ELECTRICITY': 'energy',
    'LASERS': 'energy',
    'SCI-FI': 'ui_scifi',
    'USER INTERFACE': 'ui_scifi',
    'COMMUNICATIONS': 'ui_scifi',
    'COMPUTERS': 'ui_scifi',
    'ALARMS': 'ui_scifi',
    'BELLS': 'ui_scifi',
    'EXPLOSIONS': 'weapon',
    'GUNS': 'weapon',
    'WEAPONS': 'weapon',
    'BULLETS': 'weapon',
    'FIGHT': 'impact',
    'GORE': 'impact',
    'FOLEY': 'foley',
    'FOOTSTEPS': 'foley',
    'CLOTH': 'foley',
    'PAPER': 'foley',
    'OBJECTS': 'foley',
    'HUMAN': 'vocal',
    'VOICES': 'vocal',
    'WHOOSH': 'whoosh',
    'SWOOSH': 'whoosh',
    'DESIGNED': 'other',
    'DRONES': 'drone',
    'MOVEMENT': 'foley',
}

_TRANSITION_RE = re.compile(
    r'\b(whoosh|woosh|passby|pass.?by|flyby|riser|swell|sweep|morph|transform|power.?up|power.?down|'
    r'stinger|teleport|takeoff|accelerat\w*|decelerat\w*|swing|swipe|transition)\b',
    re.I,
)
_BED_RE = re.compile(
    r'\b(ambien\w*|atmos\w*|loop|room.?tone|roomtone|drone|hum|crowd|walla|traffic|rain|river|wind|'
    r'static|bed|sustained|texture|noise|engine|motor|idle|rooftop|hallway|street|market|restaurant|'
    r'park|ferry|forest|ocean|sea)\b',
    re.I,
)
_VGROUP_SUFFIX_RE = re.compile(r'(?:[_\-\s]+(?:v|var|take|alt|pt|part)?\d+[a-z]?)+$', re.I)
_CAMEL_SPLIT_RE = re.compile(r'(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])')
_WIN_DRIVE_RE = re.compile(r'^([A-Za-z]):([\\/].*)?$')
_SHORT_ID_RE = re.compile(r'^sfx_[0-9a-f]{10}$')
_DEFECT_PATH_RE = re.compile(r'^\S.*\.(wav|aif|aiff|mp3|m4a|flac|ogg)$', re.I)


class IndexBuildError(ValueError):
    """总目录 CSV 缺列或某行数值坏了：消息带行号，调用方（CLI）转成契约错误。"""


class SfxFetchError(RuntimeError):
    """音效路径校验失败或本地/缓存解析失败（不静默吞错、绝不隐式联网）。"""


class SfxConfigError(ValueError):
    """BYO 配置文件（sfx.json）格式、路径穿越或 license 白名单校验失败。"""


# ———— 路径规范化与 BYO 配置 ————
def is_unc_path(raw_path: str) -> bool:
    if not isinstance(raw_path, str):
        return False
    s = raw_path.strip()
    return s.startswith('\\\\') or s.startswith('//')


def normalize_root_path(raw_path: str) -> str:
    """规范化音效库根目录路径，兼容 Windows UNC / 盘符 / macOS /Volumes / Linux /mnt，严禁路径穿越。"""
    if not isinstance(raw_path, str):
        raise SfxConfigError(f'非法库根目录路径（须为字符串）：{raw_path!r}')
    s = raw_path.strip()
    if not s or '\x00' in s:
        raise SfxConfigError(f'非法库根目录路径：{raw_path!r}')

    # Windows UNC: \\server\share\path 或 //server/share/path
    if s.startswith('\\\\') or s.startswith('//'):
        body = s.lstrip('\\/')
        parts = [seg for seg in re.split(r'[\\/]+', body) if seg]
        if len(parts) < 2:
            raise SfxConfigError(f'非法 UNC 路径（缺少共享名）：{raw_path!r}')
        if any(seg in ('.', '..') for seg in parts):
            raise SfxConfigError(f'非法 UNC 路径（禁止路径穿越）：{raw_path!r}')
        if os.name == 'nt':
            return '\\\\' + '\\'.join(parts)
        return '//' + '/'.join(parts)

    # Windows 盘符路径（形如 <drive>:/<dir>）
    m = _WIN_DRIVE_RE.match(s)
    if m:
        drive = m.group(1).upper()
        rest = m.group(2) or ''
        parts = [seg for seg in re.split(r'[\\/]+', rest) if seg]
        if any(seg in ('.', '..') for seg in parts):
            raise SfxConfigError(f'非法 Windows 路径（禁止路径穿越）：{raw_path!r}')
        if not parts:
            return f'{drive}:/'
        return f'{drive}:/' + '/'.join(parts)

    # POSIX 路径（支持 ~ 展开），先校验原始段禁止 '..'
    raw_parts = [seg for seg in re.split(r'[\\/]+', s) if seg]
    if any(seg == '..' for seg in raw_parts):
        raise SfxConfigError(f'非法库根目录路径（禁止路径穿越）：{raw_path!r}')

    expanded = os.path.expanduser(s)
    norm = expanded.replace('\\', '/')
    # 去掉多余重复斜杠（非 UNC）
    norm = re.sub(r'/+', '/', norm)
    if len(norm) > 1 and norm.endswith('/'):
        norm = norm.rstrip('/')
    return norm


def validate_license(lic: str) -> str:
    if not isinstance(lic, str):
        raise SfxConfigError(f'不允许或缺失的 license（须为字符串）：{lic!r}')
    val = lic.strip().lower()
    if not val or val not in ALLOWED_LICENSES:
        raise SfxConfigError(
            f'不允许或缺失的 license：{lic!r}（白名单：{", ".join(sorted(ALLOWED_LICENSES))}）'
        )
    return val


def validate_root_entry(entry: dict, idx: int = 0) -> dict:
    if not isinstance(entry, dict):
        raise SfxConfigError(f'roots[{idx}] 必须是对象')
    raw_name = entry.get('name')
    if not isinstance(raw_name, str):
        raise SfxConfigError(f'roots[{idx}].name 必须是字符串：{raw_name!r}')
    name = raw_name.strip()
    if not name or '/' in name or '\\' in name or '..' in name or '\x00' in name:
        raise SfxConfigError(f'roots[{idx}].name 非法：{name!r}')
    path_str = normalize_root_path(entry.get('path'))
    lic = validate_license(entry.get('license'))
    weight_raw = entry.get('weight', 1.0)
    if isinstance(weight_raw, bool):
        raise SfxConfigError(f'roots[{idx}].weight 不能是布尔值：{weight_raw!r}')
    try:
        weight = float(weight_raw)
    except (TypeError, ValueError):
        raise SfxConfigError(f'roots[{idx}].weight 必须是正数：{weight_raw!r}') from None
    if not math.isfinite(weight) or weight <= 0:
        raise SfxConfigError(f'roots[{idx}].weight 必须是有限正数：{weight_raw!r}')
    return {
        'name': name,
        'path': path_str,
        'license': lic,
        'weight': weight,
    }


def _split_env_roots(raw: str) -> list[str]:
    text = str(raw or '').strip()
    if not text:
        return []
    if ';' in text:
        return [p.strip() for p in text.split(';') if p.strip()]
    if os.name == 'nt':
        return [text]
    # POSIX: 若整个串是单个 Windows 盘符路径（<drive>:/...），不按 ':' 误拆
    if _WIN_DRIVE_RE.match(text):
        return [text]
    return [p.strip() for p in text.split(':') if p.strip()]


def default_config_path() -> Path:
    """默认 BYO 配置文件路径（可通过 BEIMING_SFX_CONFIG 覆盖）。"""
    env = os.environ.get(ENV_CONFIG)
    if env:
        return Path(env).expanduser()
    return Path.home() / '.config' / 'beiming' / 'sfx.json'


def root():
    """可选本地库根（BEIMING_SFX_ROOT）；未设时返回 None。"""
    return os.environ.get(ENV_ROOT) or None


def default_cache_dir(config_path=None) -> Path:
    """本地缓存与 FTS5 数据库目录（BEIMING_SFX_CACHE > config.cache_dir > ~/.cache/beiming/sfx）。"""
    env = os.environ.get(ENV_CACHE)
    if env:
        return Path(env).expanduser()
    cfg_p = Path(config_path).expanduser() if config_path is not None else default_config_path()
    if cfg_p.is_file():
        try:
            obj = json.loads(cfg_p.read_text(encoding='utf-8'))
            cdir = obj.get('cache_dir') if isinstance(obj, dict) else None
            if isinstance(cdir, str) and cdir.strip():
                return Path(normalize_root_path(cdir)).expanduser()
        except (OSError, ValueError):
            pass
    return Path.home() / '.cache' / 'beiming' / 'sfx'


def load_config(config_path=None, *, env_override: bool = True) -> dict:
    """加载 BYO 音效库配置；优先级：BEIMING_SFX_ROOT 环境变量 > 配置文件（BEIMING_SFX_CONFIG / ~/.config/beiming/sfx.json）。"""
    cfg_p = Path(config_path).expanduser() if config_path is not None else default_config_path()
    roots: list[dict] = []
    cfg_cache_dir: str | None = None
    config_exists = cfg_p.is_file()

    if config_exists:
        try:
            raw = json.loads(cfg_p.read_text(encoding='utf-8'))
        except (OSError, ValueError) as e:
            raise SfxConfigError(f'无法解析配置文件 {cfg_p}：{e}') from None
        if not isinstance(raw, dict):
            raise SfxConfigError(f'配置文件顶层必须是 JSON 对象：{cfg_p}')
        raw_roots = raw.get('roots', [])
        if not isinstance(raw_roots, list):
            raise SfxConfigError(f'配置文件 roots 必须是数组：{cfg_p}')
        seen_names: set[str] = set()
        for i, item in enumerate(raw_roots):
            v = validate_root_entry(item, i)
            if v['name'] in seen_names:
                raise SfxConfigError(f'配置文件存在重复 root 名称：{v["name"]!r}')
            seen_names.add(v['name'])
            roots.append(v)
        cdir = raw.get('cache_dir')
        if isinstance(cdir, str) and cdir.strip():
            cfg_cache_dir = normalize_root_path(cdir)

    if env_override:
        env_raw = os.environ.get(ENV_ROOT) or ''
        env_paths = _split_env_roots(env_raw)
        if env_paths:
            by_path = {r['path']: r for r in roots}
            existing_names = {r['name'] for r in roots}
            promoted: list[dict] = []
            promoted_paths: set[str] = set()
            for idx, ep in enumerate(env_paths):
                norm_ep = normalize_root_path(ep)
                if norm_ep in promoted_paths:
                    continue
                promoted_paths.add(norm_ep)
                if norm_ep in by_path:
                    promoted.append(by_path[norm_ep])
                else:
                    base_name = 'env_root' if idx == 0 else f'env_root_{idx + 1}'
                    name = base_name
                    n = 2
                    while name in existing_names:
                        name = f'{base_name}_{n}'
                        n += 1
                    existing_names.add(name)
                    promoted.append({
                        'name': name,
                        'path': norm_ep,
                        'license': RIGHTS_STATUS,
                        'weight': 1.0,
                    })
            rest = [r for r in roots if r['path'] not in promoted_paths]
            roots = promoted + rest

    env_cache = os.environ.get(ENV_CACHE)
    if env_cache:
        eff_cache = str(Path(env_cache).expanduser())
    elif cfg_cache_dir:
        eff_cache = str(Path(cfg_cache_dir).expanduser())
    else:
        eff_cache = str(Path.home() / '.cache' / 'beiming' / 'sfx')

    return {
        'schema': 'beiming.sfx-config/1',
        'config_path': str(cfg_p),
        'config_exists': config_exists,
        'roots_disabled': config_exists and raw.get('roots') == [] and not roots,
        'cache_dir': eff_cache,
        'roots': roots,
    }


def write_config(roots: list[dict], config_path=None, *, cache_dir: str | None = None) -> Path:
    """校验并写出 BYO 配置文件（sfx.json）。"""
    validated = []
    seen: set[str] = set()
    for i, item in enumerate(roots or []):
        v = validate_root_entry(item, i)
        if v['name'] in seen:
            raise SfxConfigError(f'重复的 root 名称：{v["name"]!r}')
        seen.add(v['name'])
        validated.append(v)
    payload: dict = {
        'schema': 'beiming.sfx-config/1',
        'roots': validated,
    }
    if cache_dir:
        payload['cache_dir'] = normalize_root_path(cache_dir)
    cfg_p = Path(config_path).expanduser() if config_path is not None else default_config_path()
    cfg_p.parent.mkdir(parents=True, exist_ok=True)
    cfg_p.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return cfg_p


# ———— 音频头纯 Python 解析与可选 ffprobe 降级 ————
def _parse_ieee_extended_80(b10: bytes) -> float:
    """解析 AIFF COMM chunk 中的 80-bit IEEE 754 扩展精度浮点数（采样率）。"""
    if len(b10) != 10:
        return 0.0
    expon, hi_mant, lo_mant = struct.unpack('>HII', b10)
    sign = -1.0 if (expon & 0x8000) else 1.0
    expon &= 0x7FFF
    if expon == 0 and hi_mant == 0 and lo_mant == 0:
        return 0.0
    if expon == 0x7FFF:
        return 0.0
    exp = expon - 16383
    if exp < -1022 or exp > 1023:
        return 0.0
    try:
        val = math.ldexp(float(hi_mant), exp - 31) + math.ldexp(float(lo_mant), exp - 63)
    except (OverflowError, ValueError, ZeroDivisionError):
        return 0.0
    if not math.isfinite(val):
        return 0.0
    return sign * val


def _parse_wav_header(f, file_size: int) -> dict | None:
    f.seek(0)
    head = f.read(12)
    if len(head) < 12:
        return None
    riff, _riff_size, wave = struct.unpack('<4sI4s', head)
    if riff == b'FORM' and wave in (b'AIFF', b'AIFC'):
        meta = _parse_aiff_header(f, file_size)
        if meta is not None:
            meta['defect'] = 'aiff_renamed_from_wav'
        return meta
    if riff != b'RIFF' or wave != b'WAVE':
        return None

    ch = sr = bits = byte_rate = block_align = 0
    data_size = -1
    pos = 12
    for _ in range(128):
        if pos + 8 > file_size:
            break
        f.seek(pos)
        hdr = f.read(8)
        if len(hdr) < 8:
            break
        cid, csize = struct.unpack('<4sI', hdr)
        if cid == b'fmt ':
            fmt_raw = f.read(min(csize, 40))
            if len(fmt_raw) < 16:
                return None
            _afmt, ch, sr, byte_rate, block_align, bits = struct.unpack('<HHIIHH', fmt_raw[:16])
        elif cid == b'data':
            data_size = csize
            if ch > 0 and sr > 0:
                break
        step = csize + (csize & 1)
        if step < 0:
            return None
        pos += 8 + step

    if ch <= 0 or sr <= 0 or data_size < 0:
        return None
    bps = byte_rate if byte_rate > 0 else (sr * (block_align if block_align > 0 else ch * max(1, bits // 8)))
    if bps <= 0:
        return None
    dur = round(float(data_size) / float(bps), 4)
    return {'dur': dur, 'sr': int(sr), 'bits': int(bits), 'ch': int(ch), 'format': 'wav'}


def _parse_aiff_header(f, file_size: int) -> dict | None:
    f.seek(0)
    head = f.read(12)
    if len(head) < 12:
        return None
    form, form_size, ftype = struct.unpack('>4sI4s', head)
    end = form_size + 8
    if form != b'FORM' or ftype not in (b'AIFF', b'AIFC') or end > file_size:
        return None

    ch = sr = bits = num_frames = 0
    pos = 12
    for _ in range(128):
        if pos + 8 > end:
            break
        f.seek(pos)
        hdr = f.read(8)
        if len(hdr) < 8:
            break
        cid, csize = struct.unpack('>4sI', hdr)
        if pos + 8 + csize > end:
            return None
        if cid == b'COMM':
            comm = f.read(min(csize, 26))
            if len(comm) < 18:
                return None
            ch, num_frames, bits = struct.unpack('>HIH', comm[:8])
            sr_f = _parse_ieee_extended_80(comm[8:18])
            if not math.isfinite(sr_f) or sr_f <= 0 or sr_f > 10_000_000:
                return None
            sr = int(round(sr_f))
            break
        step = csize + (csize & 1)
        if step < 0:
            return None
        pos += 8 + step

    if ch <= 0 or sr <= 0:
        return None
    dur = round(float(num_frames) / float(sr), 4) if num_frames > 0 else 0.0
    return {'dur': dur, 'frames': num_frames, 'sr': int(sr), 'bits': int(bits), 'ch': int(ch), 'format': 'aiff'}


def _parse_flac_header(f, file_size: int) -> dict | None:
    f.seek(0)
    head = f.read(42)
    if len(head) < 42 or head[:4] != b'fLaC':
        return None
    block_hdr = head[4]
    block_type = block_hdr & 0x7F
    block_len = int.from_bytes(head[5:8], 'big')
    if block_type != 0 or block_len < 34:
        return None
    # STREAMINFO: bytes 18..26 (offset 8+10 = 18 in head -> head[18:26])
    # 20 bits sample_rate | 3 bits (ch-1) | 5 bits (bits-1) | 36 bits total_samples
    packed = int.from_bytes(head[18:26], 'big')
    sr = (packed >> 44) & 0xFFFFF
    ch = ((packed >> 41) & 0x7) + 1
    bits = ((packed >> 36) & 0x1F) + 1
    total_samples = packed & 0xFFFFFFFFF
    if sr <= 0 or ch <= 0:
        return None
    dur = round(float(total_samples) / float(sr), 4) if total_samples > 0 else 0.0
    return {'dur': dur, 'sr': int(sr), 'bits': int(bits), 'ch': int(ch), 'format': 'flac'}


def _probe_via_ffprobe(path: str) -> dict | None:
    ffp = shutil.which(_env.ffprobe())
    if not ffp:
        return None
    try:
        r = subprocess.run(
            [
                ffp, '-v', 'error', '-select_streams', 'a:0',
                '-show_entries', 'stream=sample_rate,channels,bits_per_raw_sample,bits_per_sample,duration',
                '-show_entries', 'format=duration',
                '-of', 'json', path,
            ],
            capture_output=True, text=True, timeout=10,
        )
        if r.returncode != 0 or not r.stdout.strip():
            return None
        obj = json.loads(r.stdout)
        streams = obj.get('streams') or []
        fmt = obj.get('format') or {}
        st = streams[0] if streams else {}
        sr = int(st.get('sample_rate') or 0)
        ch = int(st.get('channels') or 0)
        bits = int(st.get('bits_per_raw_sample') or st.get('bits_per_sample') or 0)
        dur_raw = st.get('duration') or fmt.get('duration') or 0.0
        dur = round(float(dur_raw), 4) if dur_raw else 0.0
        return {'dur': dur, 'sr': sr, 'bits': bits, 'ch': ch}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def probe_audio_header(file_path, *, use_ffprobe: bool = False) -> tuple[dict | None, str | None]:
    """探测单个音频文件的头信息，返回 (meta_dict | None, skip_reason | None)。

    - 0 字节文件 → (None, 'zero_byte')
    - 损坏文件头 → (None, 'corrupt_header')
    - WAV/AIFF/FLAC 纯 Python 解析；MP3/OGG/M4A 魔数校验 + 可选 ffprobe（无 ffprobe 优雅降级）。
    """
    p = Path(file_path)
    try:
        st = p.stat()
    except OSError:
        return None, 'unreadable'
    except (struct.error, OverflowError, ValueError, ZeroDivisionError):
        return None, 'corrupt_header'
    if st.st_size <= 0:
        return None, 'zero_byte'

    ext = p.suffix.lower()
    if ext not in AUDIO_EXTS:
        return None, 'unsupported_ext'

    try:
        with open(p, 'rb') as f:
            if ext == '.wav':
                meta = _parse_wav_header(f, st.st_size)
                return (meta, None) if meta is not None else (None, 'corrupt_header')
            if ext in ('.aif', '.aiff'):
                meta = _parse_aiff_header(f, st.st_size)
                return (meta, None) if meta is not None else (None, 'corrupt_header')
            if ext == '.flac':
                meta = _parse_flac_header(f, st.st_size)
                return (meta, None) if meta is not None else (None, 'corrupt_header')

            # 其余格式：先验证魔数防止损坏文件混入
            head = f.read(16)
            if ext == '.ogg':
                if len(head) < 4 or head[:4] != b'OggS':
                    return None, 'corrupt_header'
            elif ext == '.mp3':
                is_id3 = len(head) >= 3 and head[:3] == b'ID3'
                is_sync = len(head) >= 2 and head[0] == 0xFF and (head[1] & 0xE0) == 0xE0
                if not (is_id3 or is_sync):
                    return None, 'corrupt_header'
            elif ext == '.m4a':
                if len(head) < 8 or head[4:8] != b'ftyp':
                    return None, 'corrupt_header'
    except OSError:
        return None, 'unreadable'
    except (struct.error, OverflowError, ValueError, ZeroDivisionError):
        return None, 'corrupt_header'

    if use_ffprobe:
        probed = _probe_via_ffprobe(str(p))
        if probed is not None:
            probed['format'] = ext.lstrip('.')
            return probed, None

    return {'dur': 0.0, 'sr': 0, 'bits': 0, 'ch': 0, 'format': ext.lstrip('.')}, None


# ———— UCS 命名与元数据提取 ————
@lru_cache(maxsize=1)
def _ucs_catid_map() -> dict[str, dict]:
    try:
        data = load_ucs()
    except Exception:
        return {}
    entries = data.get('entries') if isinstance(data, dict) else (data if isinstance(data, list) else [])
    out: dict[str, dict] = {}
    for e in entries:
        cid = str(e.get('catId') or '').strip()
        if cid:
            out[cid.lower()] = e
    return out


def _split_tokens(text: str) -> list[str]:
    expanded = _CAMEL_SPLIT_RE.sub(' ', str(text or ''))
    parts = re.split(r'[^0-9a-zA-Z\u4e00-\u9fff]+', expanded)
    return [t.lower() for t in parts if t and len(t) >= 2]


def parse_ucs_metadata(stem: str, rel_dir: str = '') -> dict:
    """从文件名（含可选 UCS CatID 前缀）与相对目录层级提取 cat/subcat/desc/brand/sub。"""
    ucs_map = _ucs_catid_map()
    raw_segs = [s for s in re.split(r'[_\-\s]+', stem) if s]
    ucs_entry = None
    if raw_segs:
        cand = raw_segs[0].lower()
        ucs_entry = ucs_map.get(cand)
        if ucs_entry is None and len(raw_segs) >= 2:
            ucs_entry = ucs_map.get((raw_segs[0] + raw_segs[1]).lower())

    dir_parts = [p for p in str(rel_dir or '').replace('\\', '/').split('/') if p]
    brand = dir_parts[0] if len(dir_parts) >= 2 else ''
    sub = dir_parts[1] if len(dir_parts) >= 2 else (dir_parts[0] if dir_parts else '')
    leaf_dir = dir_parts[-1] if dir_parts else ''

    cat = ''
    subcat = ''
    desc_tokens: list[str] = []
    seen: set[str] = set()

    def add_tok(t: str):
        t = t.strip().lower()
        if t and len(t) >= 2 and t not in seen:
            seen.add(t)
            desc_tokens.append(t)

    if ucs_entry:
        cat = str(ucs_entry.get('category') or '')
        subcat = str(ucs_entry.get('subCategory') or '')
        for t in _split_tokens(cat) + _split_tokens(subcat):
            add_tok(t)
        for syn in (ucs_entry.get('synonymsEn') or [])[:6]:
            for t in _split_tokens(syn):
                add_tok(t)
    elif leaf_dir:
        cat = leaf_dir

    for t in _split_tokens(stem):
        if not t.isdigit():
            add_tok(t)
    for seg in dir_parts:
        for t in _split_tokens(seg):
            if not t.isdigit():
                add_tok(t)

    return {
        'brand': brand,
        'sub': sub,
        'cat': cat,
        'subcat': subcat,
        'desc': ', '.join(desc_tokens[:32]),
        'ucs_cat_id': ucs_entry.get('catId') if ucs_entry else '',
    }


# ———— 通用工具函数与向后兼容解析 ————
def parse_defects(text: str) -> dict:
    """解析《音效库瑕疵清单.txt》→ {相对路径: 缺陷标记}。识别不了的小节（如处理记录）跳过。"""
    out: dict = {}
    kind = None
    for line in str(text or '').splitlines():
        s = line.strip()
        if s.startswith('#'):
            kind = None
            for keys, tag in _DEFECT_KINDS:
                if all(k in s for k in keys):
                    kind = tag
                    break
            continue
        if kind and s and not s.startswith('-') and _DEFECT_PATH_RE.match(s):
            out[s.lstrip('./')] = kind
    return out


def _s(r, col):
    return (r.get(col) or '').strip()


def _num(r, col, cast):
    v = _s(r, col)
    if v == '':
        return cast(0)
    try:
        x = cast(v)
    except ValueError:
        raise ValueError(f'{col} 不是数字 {v!r}') from None
    if not math.isfinite(x):
        raise ValueError(f'{col} 不是有限数值 {v!r}')
    return x


def _rel_path(row: dict) -> str:
    if row.get('rel_path'):
        return row['rel_path']
    if row.get('path'):
        return row['path']
    d = row.get('dir', '')
    f = row.get('file', '')
    return f'{d}/{f}' if d else f


def stable_id(rel_path: str) -> str:
    """相对路径 → 确定性短 ID（sfx_<10位sha1>），无空格、跨平台稳定。"""
    norm = str(rel_path).replace('\\', '/').lstrip('/')
    return 'sfx_' + hashlib.sha1(norm.encode('utf-8')).hexdigest()[:10]


def _root_id(name: str, norm_path: str) -> str:
    key = f'{name}|{norm_path}'
    return 'root_' + hashlib.sha1(key.encode('utf-8')).hexdigest()[:10]


def normalize_category(row: dict) -> str:
    """按字段权重将文件/目录/UCS分类归一化为 12 个标准大类之一（或 other），避免子库名偏科。"""
    file_stem = _CAMEL_SPLIT_RE.sub(' ', str(row.get('file') or '').rsplit('.', 1)[0])
    file_stem = re.sub(r'[._\-]+', ' ', file_stem)
    cat_text = f"{row.get('cat', '')} {row.get('subcat', '')}".strip()
    desc_text = str(row.get('desc') or '')
    dir_parts = [p for p in str(row.get('dir') or '').replace('\\', '/').split('/') if p]
    leaf_dir = re.sub(r'[._\-]+', ' ', dir_parts[-1]) if dir_parts else ''
    sub_text = re.sub(r'[._\-]+', ' ', f"{row.get('sub', '')} {row.get('brand', '')}").strip()

    scores: dict[str, float] = {}

    # 显式 UCS 大类先给高置信基分
    cat_upper = str(row.get('cat') or '').strip().upper()
    if cat_upper in _UCS_CATEGORY_TO_NORM:
        mapped = _UCS_CATEGORY_TO_NORM[cat_upper]
        scores[mapped] = scores.get(mapped, 0.0) + 3.2

    fields = (
        (file_stem, 3.0),
        (cat_text, 2.5),
        (leaf_dir, 1.8),
        (desc_text, 1.4),
        (sub_text, 0.5),
    )

    for text, weight in fields:
        if not text:
            continue
        for norm_cat, rx in _CAT_KEYWORDS.items():
            hits = rx.findall(text)
            if hits:
                # 同一字段多词命中做次线性累加，避免单字段长描述刷爆
                distinct = len({(h if isinstance(h, str) else h[0]).lower() for h in hits})
                scores[norm_cat] = scores.get(norm_cat, 0.0) + weight * (1.0 + 0.25 * min(distinct - 1, 4))

    if not scores:
        return 'other'

    # 确定性并列打破顺序：贴近物理/声学本体优先于泛类
    tie_order = (
        'whoosh', 'foley', 'impact', 'mechanical', 'debris', 'weapon',
        'energy', 'ambience', 'vocal', 'creature', 'ui_scifi', 'drone',
    )
    order_rank = {k: i for i, k in enumerate(tie_order)}
    best = max(scores.items(), key=lambda kv: (round(kv[1], 4), -order_rank.get(kv[0], 99)))
    return best[0]


def classify_role(row: dict, norm_cat: str | None = None) -> str:
    """按时长与声学用途自动分型：oneshot / transition / bed / sequence。"""
    dur = float(row.get('dur', 0) or 0)
    nc = norm_cat or normalize_category(row)
    text = ' '.join((row.get('file', ''), row.get('cat', ''), row.get('subcat', ''), row.get('desc', '')))
    if dur >= 10.0 and (nc in ('ambience', 'drone') or _BED_RE.search(text)):
        return 'bed'
    if dur >= 25.0:
        return 'bed'
    if dur <= 12.0 and (nc == 'whoosh' or _TRANSITION_RE.search(text)):
        return 'transition'
    if dur <= 4.0:
        return 'oneshot'
    return 'sequence'


def variant_group(rel_path: str) -> str:
    """剥离文件名尾部编号/变体后缀，把同类变体（如 attack_01..06）归为同一组。"""
    norm = str(rel_path).replace('\\', '/').lstrip('/')
    parent, _, fname = norm.rpartition('/')
    stem = fname.rsplit('.', 1)[0]
    base = _VGROUP_SUFFIX_RE.sub('', stem).strip(' _-.').lower() or stem.lower()
    return f'{parent}/{base}' if parent else base


def enrich_row(row: dict) -> dict:
    """返回补全了 id / path / norm_cat / role / vgroup / rights / license 的副本（不改原 dict）。"""
    path = _rel_path(row)
    sr = str(row.get('source_root') or '').strip()
    qualified = f'{sr}/{path}' if sr else path
    nc = row.get('norm_cat') or normalize_category(row)
    role = row.get('role') or classify_role(row, nc)
    out = dict(row)
    out['path'] = path
    out.setdefault('rel_path', path)
    out['id'] = row.get('id') or stable_id(qualified)
    out['norm_cat'] = nc
    out['role'] = role
    out['vgroup'] = row.get('vgroup') or variant_group(qualified)
    lic = row.get('license') or row.get('rights') or RIGHTS_STATUS
    out['license'] = lic
    out['rights'] = lic
    if row.get('source_residue'):
        out['residue_files'] = SOURCE_RESIDUE.get(row.get('sub', ''), [])
    return out


# ———— 离线 CSV 工具（向后兼容旧单测与手动导入） ————
def build_index(csv_path, defects_path=None) -> tuple:
    """读总目录 CSV（UTF-8 BOM）生成索引行；给瑕疵清单时打缺陷标记（离线工具向后兼容）。"""
    import csv

    defects = {}
    if defects_path:
        with open(defects_path, encoding='utf-8-sig') as f:
            defects = parse_defects(f.read())

    rows, stats = [], {'renamed': 0, 'deleted': 0, 'total': 0}
    with open(csv_path, encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        missing = [c for c in _REQUIRED_COLS if c not in (reader.fieldnames or [])]
        if missing:
            raise IndexBuildError(f'总目录 CSV 缺少必需列：{"、".join(missing)}（表头：{reader.fieldnames}）')
        for r in reader:
            stats['total'] += 1
            lineno = reader.line_num
            name = _s(r, '文件名')
            if not name:
                raise IndexBuildError(f'总目录 CSV 第 {lineno} 行：文件名为空')
            try:
                dur, sr, bits, ch = (
                    _num(r, '时长(秒)', float), _num(r, '采样率', int),
                    _num(r, '位深', int), _num(r, '声道', int),
                )
            except ValueError as e:
                raise IndexBuildError(f'总目录 CSV 第 {lineno} 行（{name}）：{e}') from None
            if dur < 0:
                raise IndexBuildError(f'总目录 CSV 第 {lineno} 行（{name}）：时长(秒) 为负数 {dur}')
            rel = '/'.join(x for x in (_s(r, '所在目录'), name) if x)
            defect = defects.get(rel)
            if defect is None and rel.lower().endswith('.aif'):
                defect = defects.get(re.sub(r'\.aif$', '.wav', rel, flags=re.I))
            if defect == 'aiff_renamed_from_wav':
                stats['renamed'] += 1
            elif defect == 'zero_byte_deleted':
                stats['deleted'] += 1
            row = {
                'brand': _s(r, '品牌'),
                'sub': _s(r, '子库'),
                'file': name,
                'dir': _s(r, '所在目录'),
                'dur': dur,
                'sr': sr,
                'bits': bits,
                'ch': ch,
                'desc': _s(r, '描述/关键词'),
                'cat': _s(r, '分类'),
                'subcat': _s(r, '子分类'),
                'license': RIGHTS_STATUS,
            }
            if defect:
                row['defect'] = defect
            if row['sub'] in SOURCE_RESIDUE:
                row['source_residue'] = RESIDUE_TAG
            rows.append(row)
    return rows, stats


def write_index(rows, out_path):
    """写紧凑 JSONL 索引；返回字节数（离线导出工具，不提交进公仓）。"""
    dirs, d_idx = [], {}
    for row in rows:
        d = row.get('dir', '')
        if d not in d_idx:
            d_idx[d] = len(dirs)
            dirs.append(d)
    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    skip = {
        'dir', 'path', 'rel_path', 'id', 'role', 'norm_cat', 'vgroup', 'rights',
        'residue_files', 'score', 'variant_count', 'variants',
    }
    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(json.dumps({'dirs': dirs}, ensure_ascii=False, separators=(',', ':')) + '\n')
        for row in rows:
            packed = {'d': d_idx[row.get('dir', '')]}
            packed.update({k: v for k, v in row.items() if k not in skip and v is not None})
            f.write(json.dumps(packed, ensure_ascii=False, separators=(',', ':')) + '\n')
    _load_jsonl.cache_clear()
    return os.path.getsize(out_path)


@lru_cache(maxsize=4)
def _load_jsonl(path: str):
    dirs = None
    rows = []
    with open(path, encoding='utf-8') as f:
        first = True
        for line in f:
            if not line.strip():
                continue
            obj = json.loads(line)
            if first and isinstance(obj, dict) and 'dirs' in obj:
                dirs = obj['dirs']
                first = False
                continue
            first = False
            if dirs is not None and 'd' in obj:
                obj['dir'] = dirs[obj['d']]
                del obj['d']
            rows.append(obj)
    return rows


# ———— 已废弃的 GID 接口（保留最小离线兼容，绝不联网） ————
def load_gids(path=None) -> dict:
    """[已废弃] 读取旧式本地 id->gid 映射文件；公仓已移除云盘机制，不存在时返回空字典。"""
    warnings.warn('sfx_library.load_gids 已废弃：公仓已切换为通用 BYO 本地扫盘模式', DeprecationWarning, stacklevel=2)
    if path is None:
        return {}
    p = Path(path)
    if not p.exists():
        return {}
    if p.suffix == '.gz':
        with gzip.open(p, 'rt', encoding='utf-8') as f:
            return json.load(f)
    return json.loads(p.read_text(encoding='utf-8'))


def write_gids(rows_or_map, out_path=None) -> int:
    """[已废弃] 最小兼容写函数，仅在显式指定 out_path 时写入，绝不写入公仓默认路径。"""
    warnings.warn('sfx_library.write_gids 已废弃：公仓禁止提交云盘 gid 映射文件', DeprecationWarning, stacklevel=2)
    if out_path is None:
        raise SfxFetchError('write_gids 已废弃且禁止写入默认公仓路径；请改用 scan_roots() 建本地 FTS5 索引')
    p = Path(out_path)
    if isinstance(rows_or_map, dict):
        gmap = {str(k): str(v) for k, v in rows_or_map.items() if k and v}
    else:
        gmap = {}
        for r in rows_or_map:
            gid = r.get('gid')
            if gid:
                gmap[stable_id(_rel_path(r))] = str(gid)
    p.parent.mkdir(parents=True, exist_ok=True)
    payload = (json.dumps(gmap, ensure_ascii=False, separators=(',', ':'), sort_keys=True) + '\n').encode('utf-8')
    if p.suffix == '.gz':
        with open(p, 'wb') as raw, gzip.GzipFile(filename='', mode='wb', fileobj=raw, mtime=0) as gz:
            gz.write(payload)
    else:
        p.write_bytes(payload)
    return p.stat().st_size


def backfill_gids(rows: list, lsjson_items: list) -> tuple[list, dict]:
    """[已废弃] 保留纯内存最小兼容，不再关联任何云盘或外网。"""
    warnings.warn('sfx_library.backfill_gids 已废弃：公仓已切换为通用 BYO 本地扫盘模式', DeprecationWarning, stacklevel=2)
    by_path: dict[str, str] = {}
    for item in lsjson_items or []:
        if not isinstance(item, dict) or item.get('IsDir'):
            continue
        p = str(item.get('Path') or item.get('path') or '').replace('\\', '/').lstrip('/')
        gid = str(item.get('ID') or item.get('id') or item.get('gid') or '').strip()
        if p and gid:
            by_path[p] = gid

    matched = 0
    out = []
    for row in rows:
        r = dict(row)
        rel = _rel_path(r).replace('\\', '/').lstrip('/')
        gid = by_path.get(rel)
        if gid:
            r['gid'] = gid
            matched += 1
        out.append(r)
    return out, {
        'total': len(rows),
        'lsjson_files': len(by_path),
        'matched': matched,
        'unmatched_rows': len(rows) - matched,
    }


# ———— 本地 SQLite FTS5 数据库管理与扫盘增量建库 ————
def _fts_db_path(cache_dir=None, config_path=None) -> Path:
    base = Path(cache_dir).expanduser() if cache_dir is not None else default_cache_dir(config_path)
    return base / 'index.sqlite'


def _jsonl_fts_db_path(index_path: Path, cache_dir=None, config_path=None) -> Path:
    """为离线 JSONL 索引派生独立的源特定 FTS5 缓存库路径，与主扫盘库 index.sqlite 物理隔离。"""
    base = Path(cache_dir).expanduser() if cache_dir is not None else default_cache_dir(config_path)
    src_hash = hashlib.sha1(str(index_path.resolve()).encode('utf-8')).hexdigest()[:16]
    return base / f'jsonl_{src_hash}.sqlite'


def _init_fts_schema(con: sqlite3.Connection) -> None:
    con.execute('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)')
    con.execute(
        'CREATE TABLE IF NOT EXISTS roots ('
        ' root_id TEXT PRIMARY KEY, name TEXT, path TEXT, license TEXT, weight REAL)'
    )
    con.execute(
        'CREATE TABLE IF NOT EXISTS items ('
        ' idx INTEGER PRIMARY KEY AUTOINCREMENT,'
        ' id TEXT UNIQUE,'
        ' root_id TEXT, source_root TEXT, root_path TEXT, license TEXT,'
        ' rel_path TEXT, path TEXT,'
        ' brand TEXT, sub TEXT, file TEXT, dir TEXT,'
        ' dur REAL, sr INTEGER, bits INTEGER, ch INTEGER,'
        ' size INTEGER, mtime_ns INTEGER,'
        ' cat TEXT, subcat TEXT, norm_cat TEXT, role TEXT, vgroup TEXT,'
        ' defect TEXT, source_residue TEXT, gid TEXT, desc TEXT,'
        ' fts_stem TEXT, fts_desc TEXT, fts_ctx TEXT)'
    )
    con.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_items_root_rel ON items(root_id, rel_path)')
    con.execute('CREATE INDEX IF NOT EXISTS idx_items_norm_cat ON items(norm_cat)')
    con.execute('CREATE INDEX IF NOT EXISTS idx_items_role ON items(role)')
    con.execute(
        'CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5('
        ' stem, desc, ctx, content="", tokenize="unicode61")'
    )


def _fts_delete_rowid(con: sqlite3.Connection, rowid: int, stem: str, desc: str, ctx: str) -> None:
    con.execute(
        "INSERT INTO items_fts(items_fts, rowid, stem, desc, ctx) VALUES('delete', ?, ?, ?, ?)",
        (rowid, stem or '', desc or '', ctx or ''),
    )


def _fts_db_has_v3_schema(db_path: Path) -> bool:
    if not db_path.is_file():
        return False
    try:
        con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
        try:
            row = con.execute("SELECT v FROM meta WHERE k='schema_version'").fetchone()
            return bool(row and row[0] == _FTS_SCHEMA_VERSION)
        finally:
            con.close()
    except sqlite3.Error:
        return False


def _load_rows_from_fts(db_path: Path) -> list[dict]:
    if not _fts_db_has_v3_schema(db_path):
        return []
    try:
        con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
        try:
            cur = con.execute(
                'SELECT id, root_id, source_root, root_path, license, rel_path, path,'
                ' brand, sub, file, dir, dur, sr, bits, ch, size, mtime_ns,'
                ' cat, subcat, norm_cat, role, vgroup, defect, source_residue, gid, desc'
                ' FROM items ORDER BY idx'
            )
            rows = []
            for r in cur:
                obj = {
                    'id': r[0], 'root_id': r[1], 'source_root': r[2], 'root_path': r[3],
                    'license': r[4], 'rights': r[4], 'rel_path': r[5], 'path': r[6],
                    'brand': r[7], 'sub': r[8], 'file': r[9], 'dir': r[10],
                    'dur': r[11], 'sr': r[12], 'bits': r[13], 'ch': r[14],
                    'size': r[15], 'mtime_ns': r[16],
                    'cat': r[17], 'subcat': r[18], 'norm_cat': r[19], 'role': r[20], 'vgroup': r[21],
                    'desc': r[25],
                }
                if r[22]:
                    obj['defect'] = r[22]
                if r[23]:
                    obj['source_residue'] = r[23]
                if r[24]:
                    obj['gid'] = r[24]
                rows.append(obj)
            return rows
        finally:
            con.close()
    except sqlite3.Error:
        return []


def scan_roots(
    roots: list[dict] | None = None,
    *,
    db_path=None,
    cache_dir=None,
    config_path=None,
    incremental: bool = True,
    use_ffprobe: bool = False,
    prune_missing: bool = True,
) -> dict:
    """递归扫描一个或多个本地/共享盘目录，自动构建或增量更新 SQLite FTS5 索引数据库。

    - 按 `(root_id, rel_path, mtime_ns, size)` O(1) 跳过未修改文件；
    - 新增/修改文件自动解析音频头 + 目录/文件名/UCS 关键词 + 归一化分类；
    - 0 字节文件与损坏文件头自动跳过并计入统计；
    - 已删除文件在可达 root 中自动从 items 与 items_fts 清理。
    """
    if roots is None:
        cfg = load_config(config_path=config_path)
        root_list = cfg['roots']
        if db_path is None and cache_dir is None:
            cache_dir = cfg['cache_dir']
    else:
        root_list = []
        seen_names: set[str] = set()
        for i, item in enumerate(roots):
            v = validate_root_entry(item, i)
            if v['name'] in seen_names:
                raise SfxConfigError(f'重复的 root 名称：{v["name"]!r}')
            seen_names.add(v['name'])
            root_list.append(v)

    target_db = Path(db_path).expanduser() if db_path is not None else _fts_db_path(cache_dir, config_path)
    target_db.parent.mkdir(parents=True, exist_ok=True)

    with _lock_file(target_db):
        rebuild = (not incremental) or (not _fts_db_has_v3_schema(target_db))
        if not rebuild:
            return _scan_db(target_db, root_list, False, use_ffprobe, prune_missing)
        # 完整重建在同卷的临时数据库完成，关闭连接后再发布。
        with tempfile.TemporaryDirectory(dir=target_db.parent) as work:
            fresh = Path(work) / target_db.name
            stats = _scan_db(fresh, root_list, True, use_ffprobe, prune_missing)
            os.replace(fresh, target_db)
            stats['db_path'] = str(target_db)
            return stats


def _scan_db(target_db, root_list, rebuild, use_ffprobe, prune_missing):
    con = sqlite3.connect(str(target_db), timeout=30)
    stats = {
        'db_path': str(target_db),
        'mode': 'byo-scan',
        'incremental': not rebuild,
        'roots': [],
        'unreachable_roots': [],
        'total': 0,
        'added': 0,
        'updated': 0,
        'unchanged': 0,
        'removed': 0,
        'skipped_zero': 0,
        'skipped_corrupt': 0,
        'walk_errors': 0,
    }

    try:
        con.execute('PRAGMA journal_mode=DELETE')
        con.execute('PRAGMA synchronous=NORMAL')
        _init_fts_schema(con)

        # 读出已有索引元数据用于 O(1) 增量判定与 root 派生元数据同步
        existing: dict[tuple[str, str], dict] = {}
        if not rebuild:
            cur = con.execute(
                'SELECT idx, root_id, rel_path, mtime_ns, size, fts_stem, fts_desc, fts_ctx,'
                ' id, source_root, root_path, license, cat, subcat, sub, brand, norm_cat, role, vgroup,'
                ' dur, sr, ch'
                ' FROM items'
            )
            for row in cur:
                existing[(row[1], row[2])] = {
                    'idx': row[0],
                    'mtime_ns': row[3],
                    'size': row[4],
                    'fts_stem': row[5],
                    'fts_desc': row[6],
                    'fts_ctx': row[7],
                    'id': row[8],
                    'source_root': row[9],
                    'root_path': row[10],
                    'license': row[11],
                    'cat': row[12],
                    'subcat': row[13],
                    'sub': row[14],
                    'brand': row[15],
                    'norm_cat': row[16],
                    'role': row[17],
                    'vgroup': row[18],
                    'dur': float(row[19] or 0.0),
                    'sr': int(row[20] or 0),
                    'ch': int(row[21] or 0),
                }

        def _delete_displaced_dup(target_id: str, exclude_idx: int | None = None) -> None:
            """删除同 id 的位移旧条目并同步从 existing 摘除，防止无内容 FTS5 表被二次删除腐库。"""
            if exclude_idx is None:
                dup = con.execute(
                    'SELECT idx, root_id, rel_path, fts_stem, fts_desc, fts_ctx FROM items WHERE id=?',
                    (target_id,),
                ).fetchone()
            else:
                dup = con.execute(
                    'SELECT idx, root_id, rel_path, fts_stem, fts_desc, fts_ctx FROM items WHERE id=? AND idx!=?',
                    (target_id, exclude_idx),
                ).fetchone()
            if dup is not None:
                dup_idx, dup_rid, dup_rel, dup_stem, dup_desc, dup_ctx = dup
                _fts_delete_rowid(con, dup_idx, dup_stem, dup_desc, dup_ctx)
                con.execute('DELETE FROM items WHERE idx=?', (dup_idx,))
                existing.pop((dup_rid, dup_rel), None)

        active_root_ids: set[str] = set()

        con.execute('DELETE FROM roots')
        for rdef in root_list:
            rid = _root_id(rdef['name'], rdef['path'])
            active_root_ids.add(rid)
            con.execute(
                'INSERT OR REPLACE INTO roots(root_id, name, path, license, weight) VALUES (?,?,?,?,?)',
                (rid, rdef['name'], rdef['path'], rdef['license'], float(rdef['weight'])),
            )

            root_dir = Path(rdef['path'])
            if not root_dir.is_dir():
                stats['unreachable_roots'].append({'name': rdef['name'], 'path': rdef['path']})
                stats['roots'].append({**rdef, 'root_id': rid, 'reachable': False, 'files': 0, 'walk_errors': 0})
                continue

            root_resolved = root_dir.resolve()
            seen_rels: set[str] = set()
            root_files = 0
            walk_errors = 0
            failed_rel_prefixes: set[str] = set()

            def _on_walk_error(err: OSError) -> None:
                nonlocal walk_errors
                walk_errors += 1
                fname = getattr(err, 'filename', None)
                if not fname:
                    failed_rel_prefixes.add('')
                    return
                try:
                    err_path = Path(os.fsdecode(fname))
                    try:
                        rel_err = err_path.resolve().relative_to(root_resolved)
                    except (OSError, ValueError):
                        rel_err = err_path.relative_to(root_resolved)
                    rel_prefix = rel_err.as_posix().strip('/')
                    failed_rel_prefixes.add('' if rel_prefix in ('', '.') else rel_prefix)
                except (OSError, ValueError, TypeError):
                    # 无法定位具体失败子树时，保守跳过整个 root 的 pruning 防误删
                    failed_rel_prefixes.add('')

            def _is_under_failed_prefix(rel_path: str) -> bool:
                if not failed_rel_prefixes:
                    return False
                if '' in failed_rel_prefixes:
                    return True
                for pref in failed_rel_prefixes:
                    if rel_path == pref or rel_path.startswith(pref + '/'):
                        return True
                return False

            for dirpath, dirnames, filenames in os.walk(root_resolved, onerror=_on_walk_error):
                # 忽略隐藏目录并排序保证确定性遍历
                dirnames[:] = sorted(d for d in dirnames if not d.startswith('.'))
                filenames.sort()
                for fname in filenames:
                    if fname.startswith('.'):
                        continue
                    ext = os.path.splitext(fname)[1].lower()
                    if ext not in AUDIO_EXTS:
                        continue
                    full_p = Path(dirpath) / fname
                    try:
                        resolved_p = full_p.resolve()
                        rel_obj = resolved_p.relative_to(root_resolved)
                    except (OSError, ValueError):
                        # 跳过逃逸出 root 目录的符号链接
                        continue
                    rel_str = rel_obj.as_posix()
                    if rel_str in seen_rels:
                        continue
                    try:
                        st = full_p.stat()
                    except FileNotFoundError:
                        continue
                    except OSError:
                        walk_errors += 1
                        failed_rel_prefixes.add(rel_str)
                        continue

                    if st.st_size <= 0:
                        stats['skipped_zero'] += 1
                        continue

                    seen_rels.add(rel_str)
                    key = (rid, rel_str)
                    prev = existing.get(key)
                    # 条目 ID 与变体组始终基于 root 限定路径，与配置 root 总数解耦
                    qualified_rel = f"{rdef['name']}/{rel_str}"
                    item_id = stable_id(qualified_rel)
                    vg = variant_group(qualified_rel)

                    # 开启 ffprobe 时，对需 ffprobe 且此前仅存占位元数据（dur<=0 或 sr<=0）的条目强制重探
                    needs_ffprobe_reprobe = (
                        use_ffprobe
                        and ext in _FFPROBE_EXTS
                        and prev is not None
                        and (prev['dur'] <= 0.0 or prev['sr'] <= 0)
                    )

                    if (
                        not rebuild
                        and prev is not None
                        and not needs_ffprobe_reprobe
                        and prev['mtime_ns'] == st.st_mtime_ns
                        and prev['size'] == st.st_size
                    ):
                        new_fts_ctx = ' '.join((
                            prev['cat'], prev['subcat'], prev['sub'],
                            prev['brand'], rdef['name'], prev['norm_cat'], prev['role'], rdef['license'],
                        )).lower()
                        meta_changed = (
                            prev['id'] != item_id
                            or prev['source_root'] != rdef['name']
                            or prev['root_path'] != rdef['path']
                            or prev['license'] != rdef['license']
                            or prev['vgroup'] != vg
                            or prev['fts_ctx'] != new_fts_ctx
                        )
                        if not meta_changed:
                            stats['unchanged'] += 1
                            root_files += 1
                            continue
                        old_idx = prev['idx']
                        if prev['id'] != item_id:
                            _delete_displaced_dup(item_id, exclude_idx=old_idx)
                        _fts_delete_rowid(con, old_idx, prev['fts_stem'], prev['fts_desc'], prev['fts_ctx'])
                        con.execute(
                            'UPDATE items SET id=?, source_root=?, root_path=?, license=?, vgroup=?, fts_ctx=? WHERE idx=?',
                            (item_id, rdef['name'], rdef['path'], rdef['license'], vg, new_fts_ctx, old_idx),
                        )
                        con.execute(
                            'INSERT INTO items_fts(rowid, stem, desc, ctx) VALUES (?,?,?,?)',
                            (old_idx, prev['fts_stem'], prev['fts_desc'], new_fts_ctx),
                        )
                        stats['updated'] += 1
                        root_files += 1
                        continue

                    meta, skip_reason = probe_audio_header(full_p, use_ffprobe=use_ffprobe)
                    if meta is None:
                        if skip_reason == 'zero_byte':
                            stats['skipped_zero'] += 1
                        else:
                            stats['skipped_corrupt'] += 1
                        seen_rels.discard(rel_str)
                        continue

                    rel_dir = rel_obj.parent.as_posix() if rel_obj.parent.as_posix() != '.' else ''
                    stem_raw = fname.rsplit('.', 1)[0]
                    parsed = parse_ucs_metadata(stem_raw, rel_dir)
                    if not parsed['sub']:
                        parsed['sub'] = rdef['name']

                    row_dict = {
                        'id': item_id,
                        'root_id': rid,
                        'source_root': rdef['name'],
                        'root_path': rdef['path'],
                        'license': rdef['license'],
                        'rel_path': rel_str,
                        'path': rel_str,
                        'brand': parsed['brand'],
                        'sub': parsed['sub'],
                        'file': fname,
                        'dir': rel_dir,
                        'dur': float(meta.get('dur') or 0.0),
                        'sr': int(meta.get('sr') or 0),
                        'bits': int(meta.get('bits') or 0),
                        'ch': int(meta.get('ch') or 0),
                        'size': int(st.st_size),
                        'mtime_ns': int(st.st_mtime_ns),
                        'cat': parsed['cat'],
                        'subcat': parsed['subcat'],
                        'desc': parsed['desc'],
                        'defect': meta.get('defect') or '',
                    }
                    nc = normalize_category(row_dict)
                    rl = classify_role(row_dict, nc)
                    fts_stem = re.sub(r'[._\-]+', ' ', _CAMEL_SPLIT_RE.sub(' ', stem_raw)).lower()
                    fts_desc = row_dict['desc'].lower()
                    fts_ctx = ' '.join((
                        row_dict['cat'], row_dict['subcat'], row_dict['sub'],
                        row_dict['brand'], rdef['name'], nc, rl, rdef['license'],
                    )).lower()

                    if prev is not None:
                        old_idx = prev['idx']
                        if prev['id'] != item_id:
                            _delete_displaced_dup(item_id, exclude_idx=old_idx)
                        _fts_delete_rowid(con, old_idx, prev['fts_stem'], prev['fts_desc'], prev['fts_ctx'])
                        con.execute(
                            'UPDATE items SET id=?, source_root=?, root_path=?, license=?, path=?,'
                            ' brand=?, sub=?, file=?, dir=?, dur=?, sr=?, bits=?, ch=?, size=?, mtime_ns=?,'
                            ' cat=?, subcat=?, norm_cat=?, role=?, vgroup=?, defect=?, desc=?,'
                            ' fts_stem=?, fts_desc=?, fts_ctx=? WHERE idx=?',
                            (
                                item_id, rdef['name'], rdef['path'], rdef['license'], rel_str,
                                row_dict['brand'], row_dict['sub'], fname, rel_dir,
                                row_dict['dur'], row_dict['sr'], row_dict['bits'], row_dict['ch'],
                                row_dict['size'], row_dict['mtime_ns'],
                                row_dict['cat'], row_dict['subcat'], nc, rl, vg, row_dict['defect'], row_dict['desc'],
                                fts_stem, fts_desc, fts_ctx, old_idx,
                            ),
                        )
                        con.execute(
                            'INSERT INTO items_fts(rowid, stem, desc, ctx) VALUES (?,?,?,?)',
                            (old_idx, fts_stem, fts_desc, fts_ctx),
                        )
                        stats['updated'] += 1
                    else:
                        # 若同 ID 已存在（例如单/多 root 切换或同名 root 迁移路径），先删旧条并从 existing 摘除防双删与 UNIQUE 冲突
                        _delete_displaced_dup(item_id)
                        cur = con.execute(
                            'INSERT INTO items ('
                            ' id, root_id, source_root, root_path, license, rel_path, path,'
                            ' brand, sub, file, dir, dur, sr, bits, ch, size, mtime_ns,'
                            ' cat, subcat, norm_cat, role, vgroup, defect, source_residue, gid, desc,'
                            ' fts_stem, fts_desc, fts_ctx)'
                            ' VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                            (
                                item_id, rid, rdef['name'], rdef['path'], rdef['license'], rel_str, rel_str,
                                row_dict['brand'], row_dict['sub'], fname, rel_dir,
                                row_dict['dur'], row_dict['sr'], row_dict['bits'], row_dict['ch'],
                                row_dict['size'], row_dict['mtime_ns'],
                                row_dict['cat'], row_dict['subcat'], nc, rl, vg, row_dict['defect'], '', '', row_dict['desc'],
                                fts_stem, fts_desc, fts_ctx,
                            ),
                        )
                        new_idx = cur.lastrowid
                        con.execute(
                            'INSERT INTO items_fts(rowid, stem, desc, ctx) VALUES (?,?,?,?)',
                            (new_idx, fts_stem, fts_desc, fts_ctx),
                        )
                        stats['added'] += 1
                    root_files += 1

            # 清理该可达 root 中已从磁盘删除的文件（跳过因遍历错误未能扫描的子树防误删）
            if prune_missing and not rebuild:
                for (ex_rid, ex_rel), ex_val in list(existing.items()):
                    if ex_rid == rid and ex_rel not in seen_rels:
                        if _is_under_failed_prefix(ex_rel):
                            continue
                        ex_idx = ex_val['idx']
                        _fts_delete_rowid(con, ex_idx, ex_val['fts_stem'], ex_val['fts_desc'], ex_val['fts_ctx'])
                        con.execute('DELETE FROM items WHERE idx=?', (ex_idx,))
                        del existing[(ex_rid, ex_rel)]
                        stats['removed'] += 1

            stats['walk_errors'] += walk_errors
            stats['roots'].append({
                **rdef, 'root_id': rid, 'reachable': True, 'files': root_files, 'walk_errors': walk_errors,
            })

        # 清理已从配置移除的旧 root 数据
        if prune_missing and not rebuild:
            for (ex_rid, ex_rel), ex_val in list(existing.items()):
                if ex_rid not in active_root_ids:
                    ex_idx = ex_val['idx']
                    _fts_delete_rowid(con, ex_idx, ex_val['fts_stem'], ex_val['fts_desc'], ex_val['fts_ctx'])
                    con.execute('DELETE FROM items WHERE idx=?', (ex_idx,))
                    del existing[(ex_rid, ex_rel)]
                    stats['removed'] += 1

        total_row = con.execute('SELECT COUNT(*) FROM items').fetchone()
        stats['total'] = int(total_row[0]) if total_row else 0

        con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('schema_version', ?)", (_FTS_SCHEMA_VERSION,))
        con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('mode', 'byo-scan')")
        con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('updated_at', ?)", (str(int(time.time())),))
        con.commit()
    finally:
        con.close()

    return stats


# 别名兼容
build_fts_from_roots = scan_roots


def _ensure_fts_for_jsonl(index_path: Path, cache_dir=None, config_path=None) -> Path | None:
    """为显式传入的 JSONL 离线索引构建或复用独立只读 SQLite FTS5 缓存（绝不覆写主库 index.sqlite）。"""
    try:
        st = index_path.stat()
    except OSError:
        return None
    db_path = _jsonl_fts_db_path(index_path, cache_dir=cache_dir, config_path=config_path)
    sig = f'{index_path.resolve()}|{st.st_mtime_ns}|{st.st_size}|{_FTS_SCHEMA_VERSION}|jsonl'
    if db_path.exists():
        try:
            con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
            try:
                row = con.execute("SELECT v FROM meta WHERE k='sig'").fetchone()
                if row and row[0] == sig:
                    return db_path
            finally:
                con.close()
        except sqlite3.Error:
            pass
    tmp_path = None
    try:
        db_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = db_path.with_suffix(f'.tmp.{os.getpid()}.sqlite')
        if tmp_path.exists():
            tmp_path.unlink()
        rows = load_index(index_path)
        con = sqlite3.connect(str(tmp_path))
        try:
            con.execute('PRAGMA journal_mode=OFF')
            con.execute('PRAGMA synchronous=OFF')
            _init_fts_schema(con)
            for i, raw in enumerate(rows, start=1):
                e = enrich_row(raw)
                stem = re.sub(r'[._\-]+', ' ', _CAMEL_SPLIT_RE.sub(' ', e['file'].rsplit('.', 1)[0])).lower()
                ctx = ' '.join((e['cat'], e['subcat'], e['sub'], e['brand'], e['norm_cat'], e['role'])).lower()
                con.execute(
                    'INSERT INTO items ('
                    ' idx, id, root_id, source_root, root_path, license, rel_path, path,'
                    ' brand, sub, file, dir, dur, sr, bits, ch, size, mtime_ns,'
                    ' cat, subcat, norm_cat, role, vgroup, defect, source_residue, gid, desc,'
                    ' fts_stem, fts_desc, fts_ctx)'
                    ' VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                    (
                        i, e['id'], '', e.get('source_root') or '', e.get('root_path') or '',
                        e['license'], e['rel_path'], e['path'],
                        e.get('brand', ''), e.get('sub', ''), e['file'], e.get('dir', ''),
                        float(e.get('dur') or 0.0), int(e.get('sr') or 0), int(e.get('bits') or 0), int(e.get('ch') or 0),
                        int(e.get('size') or 0), int(e.get('mtime_ns') or 0),
                        e.get('cat', ''), e.get('subcat', ''), e['norm_cat'], e['role'], e['vgroup'],
                        e.get('defect') or '', e.get('source_residue') or '', e.get('gid') or '', e.get('desc', ''),
                        stem, e.get('desc', '').lower(), ctx,
                    ),
                )
                con.execute(
                    'INSERT INTO items_fts(rowid, stem, desc, ctx) VALUES (?,?,?,?)',
                    (i, stem, e.get('desc', '').lower(), ctx),
                )
            con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('schema_version', ?)", (_FTS_SCHEMA_VERSION,))
            con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('mode', 'jsonl')")
            con.execute("INSERT OR REPLACE INTO meta(k, v) VALUES ('sig', ?)", (sig,))
            con.commit()
        finally:
            con.close()
        os.replace(tmp_path, db_path)
        return db_path
    except (OSError, sqlite3.Error):
        return None
    finally:
        if tmp_path is not None and tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def load_index(path=None, *, cache_dir=None, config_path=None) -> list:
    """读索引：显式指定 JSONL 路径时读 JSONL；否则优先读本地 BYO FTS5 DB；无外库时优雅返回空列表 []。"""
    if path is not None:
        return _load_jsonl(str(Path(path).resolve()))
    db_path = _fts_db_path(cache_dir, config_path)
    if _fts_db_has_v3_schema(db_path):
        return _load_rows_from_fts(db_path)
    if INDEX_PATH.is_file():
        return _load_jsonl(str(INDEX_PATH.resolve()))
    return []


def available(cache_dir=None, config_path=None) -> bool:
    """检查当前环境是否有可用的本地 FTS5 索引（或显式存在的传统 JSONL）。"""
    db_path = _fts_db_path(cache_dir, config_path)
    if _fts_db_has_v3_schema(db_path):
        try:
            con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
            try:
                cnt = con.execute('SELECT COUNT(*) FROM items').fetchone()
                if cnt and cnt[0] > 0:
                    return True
            finally:
                con.close()
        except sqlite3.Error:
            pass
    return INDEX_PATH.is_file()


def abs_path(rel_path, *, config_path=None) -> str | None:
    """把相对路径解析到环境变量 BEIMING_SFX_ROOT 或已配置 BYO root 下的本地绝对路径。"""
    r = root()
    if r:
        return os.path.join(r, rel_path)
    try:
        cfg = load_config(config_path=config_path, env_override=False)
    except SfxConfigError:
        return None
    for item in cfg.get('roots', []):
        cand = os.path.join(item['path'], rel_path)
        if os.path.isfile(cand):
            return cand
    return None


def build_manifest(rows, source=None, *, roots=None) -> dict:
    """根据索引行构建通用 BYO 总地图 manifest.json（beiming.sfx-manifest/2）。"""
    cat_counts: dict[str, int] = {}
    role_counts: dict[str, int] = {}
    sub_map: dict[str, dict] = {}
    defective = 0
    for r in rows:
        e = enrich_row(r)
        if e.get('defect'):
            defective += 1
        nc = e['norm_cat']
        cat_counts[nc] = cat_counts.get(nc, 0) + 1
        rl = e['role']
        role_counts[rl] = role_counts.get(rl, 0) + 1
        sub = e.get('sub', '')
        if sub not in sub_map:
            sub_map[sub] = {
                'brand': e.get('brand', ''),
                'count': 0,
                'note': SUBLIBRARY_NOTES.get(sub, ''),
                'source_residue': bool(e.get('source_residue')),
            }
        sub_map[sub]['count'] += 1

    src = {
        'provider': 'byo',
        'config_default': '~/.config/beiming/sfx.json',
        'env_config': ENV_CONFIG,
        'env_root': ENV_ROOT,
        'env_cache': ENV_CACHE,
        'rights': RIGHTS_STATUS,
        'allowed_licenses': sorted(ALLOWED_LICENSES),
    }
    if isinstance(source, dict):
        # 严格过滤任何旧版 gdrive 遗留字段，禁止回流到 manifest v2
        forbidden_keys = {'folder_id', 'folder_url', 'rclone_remote', 'env_remote'}
        for k, v in source.items():
            if k in forbidden_keys or v is None:
                continue
            if k == 'provider' and str(v).lower() == 'gdrive':
                continue
            src[k] = v

    roots_summary = []
    for item in (roots or []):
        roots_summary.append({
            'name': item.get('name', ''),
            'license': item.get('license', RIGHTS_STATUS),
            'weight': float(item.get('weight', 1.0)),
            'files': int(item.get('files', 0)),
        })

    return {
        'schema': 'beiming.sfx-manifest/2',
        'mode': 'byo-local-scan',
        'source': src,
        'stats': {
            'total': len(rows),
            'active': len(rows) - defective,
            'defective': defective,
            'roots': len(roots_summary),
            'sublibraries': len(sub_map),
        },
        'roles': {
            k: {'count': role_counts.get(k, 0), 'desc': v}
            for k, v in ROLE_DESCRIPTIONS.items()
        },
        'categories': {
            k: {'count': cat_counts.get(k, 0), 'desc': v}
            for k, v in NORM_CATEGORIES.items()
        },
        'roots': roots_summary,
        'sublibraries': dict(sorted(sub_map.items(), key=lambda kv: (-kv[1]['count'], kv[0]))),
    }


def write_manifest(manifest_obj: dict, out_path=None) -> int:
    p = Path(out_path) if out_path is not None else MANIFEST_PATH
    p.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(manifest_obj, ensure_ascii=False, indent=2) + '\n'
    p.write_text(text, encoding='utf-8')
    return p.stat().st_size


def load_manifest(path=None) -> dict:
    p = Path(path) if path is not None else MANIFEST_PATH
    return json.loads(p.read_text(encoding='utf-8'))


def library_status(*, cache_dir=None, config_path=None) -> dict:
    """离线查询当前 BYO 音效库配置、根目录可达状态与本地 FTS5 索引统计。"""
    cfg = load_config(config_path=config_path)
    eff_cache = Path(cache_dir).expanduser() if cache_dir is not None else Path(cfg['cache_dir'])
    db_path = eff_cache / 'index.sqlite'
    roots_info = []
    for r in cfg['roots']:
        p = Path(r['path'])
        roots_info.append({
            **r,
            'reachable': p.is_dir(),
        })
    db_exists = _fts_db_has_v3_schema(db_path)
    total = active = defective = 0
    cat_counts: dict[str, int] = {}
    role_counts: dict[str, int] = {}
    if db_exists:
        try:
            con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
            try:
                total = int(con.execute('SELECT COUNT(*) FROM items').fetchone()[0])
                defective = int(con.execute("SELECT COUNT(*) FROM items WHERE defect != ''").fetchone()[0])
                active = total - defective
                for nc, cnt in con.execute('SELECT norm_cat, COUNT(*) FROM items GROUP BY norm_cat'):
                    cat_counts[nc] = int(cnt)
                for rl, cnt in con.execute('SELECT role, COUNT(*) FROM items GROUP BY role'):
                    role_counts[rl] = int(cnt)
            finally:
                con.close()
        except sqlite3.Error:
            db_exists = False
    return {
        'schema': 'beiming.sfx-status/1',
        'configured': len(roots_info) > 0,
        'config_path': cfg['config_path'],
        'config_exists': cfg['config_exists'],
        'cache_dir': str(eff_cache),
        'db_path': str(db_path),
        'db_ready': db_exists,
        'available': bool(db_exists and total > 0),
        'roots': roots_info,
        'stats': {
            'total': total,
            'active': active,
            'defective': defective,
            'categories': cat_counts,
            'roles': role_counts,
        },
    }


# ———— 检索逻辑 ————
def _query_terms(query: str) -> list:
    """检索词展开：英文词原样；中文经 UCS 词表（sfx_vocab.search_ucs）翻成英文类别名与同义词。"""
    terms, seen = [], set()

    def add(t):
        t = t.strip().lower()
        if t and t not in seen and len(t) >= 2:
            seen.add(t)
            terms.append(t)

    for t in tokenize_query(query):
        if '_' in t or '.' in t:
            for sub in re.split(r'[_.]+', t):
                add(sub)
        else:
            add(t)
    if not CJK_RE.search(query):
        return terms[:24]
    chunks = [(query, True)]
    chunks += [(query[i:i + 2], True) for i in range(max(0, len(query) - 1))]
    chunks += [(c, False) for c in query]
    for q, rich in chunks:
        for u in search_ucs(q, top_n=4):
            add(u['category'])
            if rich:
                add(u['subCategory'])
                for en in (u['matchedEn'] or u['synonymsEn'][:6]):
                    add(en)
        if sum(1 for t in terms if not CJK_RE.search(t)) >= 4:
            break
    return terms[:24]


def _score_row(row: dict, terms: list, phrase: str | None) -> float:
    stem = re.sub(r'[._\-]+', ' ', _CAMEL_SPLIT_RE.sub(' ', row['file'].rsplit('.', 1)[0])).lower()
    stem_toks = set(stem.split())
    desc = row.get('desc', '').lower()
    ctx = ' '.join((
        row.get('cat', ''), row.get('subcat', ''), row.get('sub', ''),
        row.get('brand', ''), row.get('source_root', ''),
    )).lower()
    score = 0.0
    for t in terms:
        if t in stem_toks:
            score += 3.0
        elif t in stem:
            score += 1.5
        if t in desc.split(', '):
            score += 2.0
        elif t in desc:
            score += 1.0
        if t in ctx:
            score += 1.0
    if phrase:
        if phrase in desc:
            score += 4.0
        elif phrase in stem:
            score += 3.0
    return round(score, 1)


def _hit(row: dict, score: float) -> dict:
    h = enrich_row(row)
    h['score'] = score
    return h


def _collapse_variants(hits: list) -> list:
    groups: dict[str, list] = {}
    order: list[str] = []
    for h in hits:
        vg = h['vgroup']
        if vg not in groups:
            groups[vg] = []
            order.append(vg)
        groups[vg].append(h)
    out = []
    for vg in order:
        members = groups[vg]
        rep = dict(members[0])
        rep['variant_count'] = len(members)
        rep['variants'] = [
            {'id': m['id'], 'file': m['file'], 'path': m['path'], 'dur': m['dur'], 'score': m['score']}
            for m in members
        ]
        out.append(rep)
    return out


def _fts_candidates(
    db_path: Path, terms: list, *,
    brand, sub, cat, subcat, role, norm_cat, source_root, license_filter,
    dur_min, dur_max, include_defective,
) -> list[dict] | None:
    where = []
    params: list = []
    if not include_defective:
        where.append("i.defect = ''")
    if brand:
        where.append('lower(i.brand) = ?')
        params.append(brand)
    if sub:
        where.append('lower(i.sub) LIKE ?')
        params.append(sub + '%')
    if cat:
        where.append('instr(lower(i.cat), ?) > 0')
        params.append(cat)
    if subcat:
        where.append('instr(lower(i.subcat), ?) > 0')
        params.append(subcat)
    if role:
        where.append('i.role = ?')
        params.append(role)
    if norm_cat:
        where.append('i.norm_cat = ?')
        params.append(norm_cat)
    if source_root:
        where.append('lower(i.source_root) = ?')
        params.append(source_root)
    if license_filter:
        where.append('lower(i.license) = ?')
        params.append(license_filter)
    if dur_min is not None:
        where.append('i.dur >= ?')
        params.append(float(dur_min))
    if dur_max is not None:
        where.append('i.dur <= ?')
        params.append(float(dur_max))

    fts_tokens = []
    for t in terms:
        tok = re.sub(r'[^0-9a-zA-Z\u4e00-\u9fff]+', ' ', t).strip()
        if tok:
            fts_tokens.append('"' + tok.replace('"', '') + '"*')

    cols = (
        'i.id, i.root_id, i.source_root, i.root_path, i.license, i.rel_path, i.path,'
        ' i.brand, i.sub, i.file, i.dir, i.dur, i.sr, i.bits, i.ch,'
        ' i.desc, i.cat, i.subcat, i.defect, i.source_residue, i.gid, i.norm_cat, i.role, i.vgroup'
    )
    if fts_tokens:
        match_expr = ' OR '.join(fts_tokens)
        sql = f'SELECT {cols} FROM items_fts f JOIN items i ON i.idx = f.rowid WHERE items_fts MATCH ?'
        q_params = [match_expr] + params
        if where:
            sql += ' AND ' + ' AND '.join(where)
    else:
        sql = f'SELECT {cols} FROM items i'
        q_params = params
        if where:
            sql += ' WHERE ' + ' AND '.join(where)

    try:
        con = sqlite3.connect(f'{Path(db_path).resolve().as_uri()}?mode=ro', uri=True)
        try:
            cur = con.execute(sql, q_params)
            rows = []
            for r in cur:
                obj = {
                    'id': r[0], 'root_id': r[1], 'source_root': r[2], 'root_path': r[3],
                    'license': r[4], 'rights': r[4], 'rel_path': r[5], 'path': r[6],
                    'brand': r[7], 'sub': r[8], 'file': r[9], 'dir': r[10],
                    'dur': r[11], 'sr': r[12], 'bits': r[13], 'ch': r[14],
                    'desc': r[15], 'cat': r[16], 'subcat': r[17],
                    'norm_cat': r[21], 'role': r[22], 'vgroup': r[23],
                }
                if r[18]:
                    obj['defect'] = r[18]
                if r[19]:
                    obj['source_residue'] = r[19]
                if r[20]:
                    obj['gid'] = r[20]
                rows.append(obj)
            return rows
        finally:
            con.close()
    except sqlite3.Error:
        return None


def search(
    query=None, *, brand=None, sub=None, cat=None, subcat=None,
    role=None, norm_cat=None, source_root=None, license=None,
    dur_min=None, dur_max=None,
    include_defective=False, group_variants=False, limit=20,
    index=None, index_path=None, cache_dir=None, config_path=None,
    use_fts=True,
) -> list:
    """检索 BYO 本地 FTS5 或显式索引；无外部库时优雅返回空列表 []（0 网络请求）。"""
    terms = _query_terms(query or '')
    phrase = (query or '').strip().lower()
    phrase = phrase if phrase and ' ' in phrase and not CJK_RE.search(phrase) else None
    q_brand = (brand or '').strip().lower() or None
    q_sub = (sub or '').strip().lower() or None
    q_cat = (cat or '').strip().lower() or None
    q_subcat = (subcat or '').strip().lower() or None
    q_role = (role or '').strip().lower() or None
    q_norm_cat = (norm_cat or '').strip().lower() or None
    q_source_root = (source_root or '').strip().lower() or None
    q_license = (license or '').strip().lower() or None

    candidates = None
    if index is None and use_fts:
        if index_path is not None:
            idx_p = Path(index_path)
            if idx_p.is_file():
                db_path = _ensure_fts_for_jsonl(idx_p, cache_dir=cache_dir, config_path=config_path)
                if db_path is not None:
                    candidates = _fts_candidates(
                        db_path, terms,
                        brand=q_brand, sub=q_sub, cat=q_cat, subcat=q_subcat,
                        role=q_role, norm_cat=q_norm_cat,
                        source_root=q_source_root, license_filter=q_license,
                        dur_min=dur_min, dur_max=dur_max,
                        include_defective=include_defective,
                    )
        else:
            db_path = _fts_db_path(cache_dir, config_path)
            if _fts_db_has_v3_schema(db_path):
                candidates = _fts_candidates(
                    db_path, terms,
                    brand=q_brand, sub=q_sub, cat=q_cat, subcat=q_subcat,
                    role=q_role, norm_cat=q_norm_cat,
                    source_root=q_source_root, license_filter=q_license,
                    dur_min=dur_min, dur_max=dur_max,
                    include_defective=include_defective,
                )
            elif INDEX_PATH.is_file():
                db_path = _ensure_fts_for_jsonl(INDEX_PATH, cache_dir=cache_dir, config_path=config_path)
                if db_path is not None:
                    candidates = _fts_candidates(
                        db_path, terms,
                        brand=q_brand, sub=q_sub, cat=q_cat, subcat=q_subcat,
                        role=q_role, norm_cat=q_norm_cat,
                        source_root=q_source_root, license_filter=q_license,
                        dur_min=dur_min, dur_max=dur_max,
                        include_defective=include_defective,
                    )

    rows = candidates if candidates is not None else (
        load_index(index_path, cache_dir=cache_dir, config_path=config_path) if index is None else index
    )
    if not rows:
        return []

    hits = []
    for row in rows:
        if candidates is None:
            if row.get('defect') and not include_defective:
                continue
            if q_brand and row.get('brand', '').lower() != q_brand:
                continue
            if q_sub and not row.get('sub', '').lower().startswith(q_sub):
                continue
            if q_cat and q_cat not in row.get('cat', '').lower():
                continue
            if q_subcat and q_subcat not in row.get('subcat', '').lower():
                continue
            if q_source_root and row.get('source_root', '').lower() != q_source_root:
                continue
            if q_license and (row.get('license') or row.get('rights') or RIGHTS_STATUS).lower() != q_license:
                continue
            if dur_min is not None and float(row.get('dur') or 0) < float(dur_min):
                continue
            if dur_max is not None and float(row.get('dur') or 0) > float(dur_max):
                continue
            if q_norm_cat or q_role:
                nc = row.get('norm_cat') or normalize_category(row)
                if q_norm_cat and nc != q_norm_cat:
                    continue
                if q_role and (row.get('role') or classify_role(row, nc)) != q_role:
                    continue
        if not terms and not phrase:
            hits.append(_hit(row, 0))
            continue
        score = _score_row(row, terms, phrase)
        if score > 0:
            hits.append(_hit(row, score))

    hits.sort(key=lambda h: (-h['score'], h['dur'], h['path']))
    if group_variants:
        hits = _collapse_variants(hits)
    return hits[:max(1, int(limit))]


# ———— 路径解析、本地/共享盘读取与缓存（零外网） ————
def _validate_rel_path(rel_path: str) -> str:
    p = str(rel_path or '').replace('\\', '/').strip()
    if not p or '\x00' in p or p.startswith('/') or re.match(r'^[A-Za-z]:', p):
        raise SfxFetchError(f'非法音效路径：{rel_path!r}（仅允许库内相对路径）')
    parts = [seg for seg in p.split('/') if seg]
    if any(seg in ('.', '..') for seg in parts):
        raise SfxFetchError(f'非法音效路径（禁止路径穿越）：{rel_path!r}')
    return '/'.join(parts)


def _safe_join_under(base_dir: str, rel_path: str) -> Path | None:
    base = Path(base_dir).expanduser()
    if not base.is_dir():
        return None
    base_res = base.resolve()
    cand = (base_res / rel_path).resolve()
    try:
        cand.relative_to(base_res)
    except ValueError:
        raise SfxFetchError(f'解析路径越界（禁止路径穿越）：{rel_path!r}') from None
    return cand


def _cache_namespace(entry: dict) -> str:
    """为缓存音频生成源隔离命名空间，防止不同 root 同相对路径文件串音替换。"""
    rid = str(entry.get('root_id') or '').strip()
    if rid and re.fullmatch(r'[A-Za-z0-9._-]+', rid):
        return rid
    sr = str(entry.get('source_root') or '').strip()
    if sr:
        return 'root_' + hashlib.sha1(sr.encode('utf-8')).hexdigest()[:10]
    eid = str(entry.get('id') or '').strip()
    if eid and re.fullmatch(r'[A-Za-z0-9._-]+', eid):
        return eid
    rel = str(entry.get('path') or entry.get('rel_path') or '').replace('\\', '/').lstrip('/')
    return stable_id(rel)


def _cache_audio_path(entry: dict, rel: str, *, cache_dir=None, config_path=None) -> Path:
    """返回隔离在 `cache/raw/<namespace>/<rel>` 下的安全缓存路径（resolve/fetch/info 三处统一）。"""
    cbase = Path(cache_dir).expanduser() if cache_dir is not None else default_cache_dir(config_path)
    raw_root = (cbase / 'raw').resolve()
    ns = _cache_namespace(entry)
    cpath = (raw_root / ns / rel).resolve()
    try:
        cpath.relative_to(raw_root)
    except ValueError:
        raise SfxFetchError(f'缓存目标越界：{rel}') from None
    return cpath


def _find_entry(id_or_path: str, *, index=None, index_path=None, cache_dir=None, config_path=None) -> dict | None:
    key = str(id_or_path or '').strip()
    if not key:
        return None
    norm = key.replace('\\', '/').lstrip('/')
    rows = load_index(index_path, cache_dir=cache_dir, config_path=config_path) if index is None else index
    # 第一轮：精确匹配当前权威 ID 或 root 限定路径 source_root/rel_path
    for row in rows:
        p = _rel_path(row)
        sr = str(row.get('source_root') or '').strip()
        qualified = f'{sr}/{p}' if sr else p
        rid = row.get('id') or stable_id(qualified)
        if rid == key or qualified == norm:
            return enrich_row(row)
    # 第二轮：显式兼容回退（裸相对路径、root 限定短 ID、历史单 root 旧短 ID stable_id(rel_path)）
    for row in rows:
        p = _rel_path(row)
        sr = str(row.get('source_root') or '').strip()
        qualified = f'{sr}/{p}' if sr else p
        if p == norm or stable_id(qualified) == key or stable_id(p) == key:
            return enrich_row(row)
    return None


def info(id_or_path: str, *, index=None, index_path=None, cache_dir=None, config_path=None) -> dict | None:
    """按短 ID 或相对路径查单条完整元数据 + 同组变体列表 + 本地可用状态。"""
    rows = load_index(index_path, cache_dir=cache_dir, config_path=config_path) if index is None else index
    entry = _find_entry(id_or_path, index=rows)
    if entry is None:
        return None
    vg = entry['vgroup']
    variants = []
    for r in rows:
        er = enrich_row(r)
        if er['vgroup'] == vg:
            variants.append({
                'id': er['id'],
                'file': er['file'],
                'path': er['path'],
                'dur': er['dur'],
                'defect': er.get('defect'),
            })
    variants.sort(key=lambda v: v['path'])
    rel = _validate_rel_path(entry['path'])
    cpath = _cache_audio_path(entry, rel, cache_dir=cache_dir, config_path=config_path)
    lpath = resolve(entry['id'], fetch=False, index=rows, cache_dir=cache_dir, config_path=config_path)
    entry['variants'] = variants
    entry['cached'] = cpath.is_file() and cpath.stat().st_size > 0
    entry['cached_path'] = str(cpath) if entry['cached'] else None
    entry['local_path'] = lpath
    return entry


def resolve(
    id_or_path: str, *, fetch: bool = False, index=None, index_path=None,
    cache_dir=None, config_path=None, remote: str | None = None, downloader=None,
) -> str | None:
    """解析音效本机路径：优先本机缓存 → 条目所属 BYO root / 已配置 roots / BEIMING_SFX_ROOT → 可选显式 downloader。

    绝不隐式连接 Google Drive 或外部网络。
    """
    _ = remote  # 保留参数签名兼容，不再连接远端云盘
    entry = _find_entry(id_or_path, index=index, index_path=index_path, cache_dir=cache_dir, config_path=config_path)
    if entry is not None:
        rel = _validate_rel_path(entry['path'])
    else:
        if _SHORT_ID_RE.match(str(id_or_path or '').strip()):
            raise SfxFetchError(f'索引中找不到短 ID：{id_or_path!r}（请用 search 确认 ID，或先运行 scan 更新本地索引）')
        rel = _validate_rel_path(id_or_path)
        entry = {'id': stable_id(rel), 'path': rel, 'rel_path': rel}

    cpath = _cache_audio_path(entry, rel, cache_dir=cache_dir, config_path=config_path)

    # 1. 优先命中源隔离的本机缓存
    if cpath.is_file() and cpath.stat().st_size > 0:
        return str(cpath)

    # 2. 查条目自身记录的 root_path（扫盘写入）
    cand_roots: list[str] = []
    entry_root_path = str(entry.get('root_path') or '').strip()
    entry_source_root = str(entry.get('source_root') or '').strip()
    if entry_root_path:
        cand_roots.append(entry_root_path)

    # 3. 若条目归属已知 source_root，仅回退匹配配置中同名 root（防跨 root 串音）；
    #    若为无归属离线条目或裸相对路径，则查环境变量 BEIMING_SFX_ROOT 与全部配置 roots。
    try:
        cfg = load_config(config_path=config_path)
        for ritem in cfg.get('roots', []):
            if entry_root_path or entry_source_root:
                if entry_source_root and ritem.get('name') == entry_source_root and ritem['path'] not in cand_roots:
                    cand_roots.append(ritem['path'])
            else:
                if ritem['path'] not in cand_roots:
                    cand_roots.append(ritem['path'])
    except SfxConfigError:
        if not (entry_root_path or entry_source_root):
            r_env = root()
            if r_env and r_env not in cand_roots:
                cand_roots.append(r_env)

    for rdir in cand_roots:
        cand = _safe_join_under(rdir, rel)
        if cand is not None and cand.is_file() and cand.stat().st_size > 0:
            return str(cand)

    if not fetch:
        return None

    # 4. 仅当调用方显式注入 downloader 时才调用（不默认联网）
    if downloader is not None:
        cpath.parent.mkdir(parents=True, exist_ok=True)
        downloader(entry, str(cpath))
        if not (cpath.is_file() and cpath.stat().st_size > 0):
            raise SfxFetchError(f'downloader 未产出有效文件：{cpath}')
        return str(cpath)

    raise SfxFetchError(
        f'本地与配置的 BYO 目录中均未找到音效 {rel}。'
        '请检查 ~/.config/beiming/sfx.json（或 BEIMING_SFX_CONFIG / BEIMING_SFX_ROOT）中的本地/共享盘挂载点，'
        '并运行 `node tools/env/py.mjs tools/sfx_library.py scan` 刷新本地 FTS5 索引。'
    )


def fetch(
    id_or_path: str, *, index=None, index_path=None, cache_dir=None,
    config_path=None, remote: str | None = None, downloader=None,
    copy_to_cache: bool = False,
) -> str:
    """确保单条音效本地可用并返回路径（可选从本地/共享盘复制到本机缓存）；失败抛 SfxFetchError，不联网。"""
    p = resolve(
        id_or_path, fetch=True, index=index, index_path=index_path,
        cache_dir=cache_dir, config_path=config_path, remote=remote, downloader=downloader,
    )
    if not p:
        raise SfxFetchError(f'无法获取音效：{id_or_path}')
    if copy_to_cache:
        entry = _find_entry(id_or_path, index=index, index_path=index_path, cache_dir=cache_dir, config_path=config_path)
        if entry is not None:
            rel = _validate_rel_path(entry['path'])
        else:
            rel = _validate_rel_path(id_or_path)
            entry = {'id': stable_id(rel), 'path': rel, 'rel_path': rel}
        cpath = _cache_audio_path(entry, rel, cache_dir=cache_dir, config_path=config_path)
        if Path(p).resolve() != cpath:
            cpath.parent.mkdir(parents=True, exist_ok=True)
            tmp = cpath.with_name(cpath.name + f'.part.{os.getpid()}')
            try:
                shutil.copy2(p, tmp)
                os.replace(tmp, cpath)
            finally:
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass
            return str(cpath)
    return p


# ———— 确定性音频加载与混音工具（48 kHz float64 立体声） ————
def _check_compressed_size(path):
    """即使最后一个完整音包恰好能解码，也不能忽略容器声明的剩余字节。"""
    with open(path, 'rb') as stream:
        size = os.fstat(stream.fileno()).st_size
        header = stream.read(10)
        if header[4:8] == b'ftyp':
            pos = 0
            while pos < size:
                stream.seek(pos)
                box = stream.read(8)
                if len(box) < 8: raise SfxFetchError('MP4 块头不完整')
                length = int.from_bytes(box[:4], 'big')
                if length == 0: break  # 延伸到 EOF 的块由解码器验证。
                minimum = 8
                if length == 1:
                    minimum = 16
                    length = int.from_bytes(stream.read(8), 'big')
                if length < minimum or length > size - pos: raise SfxFetchError('MP4 块长度越界')
                pos += length
        elif Path(path).suffix.lower() == '.mp3':
            start = 0
            if header.startswith(b'ID3') and len(header) == 10:
                for octet in header[6:10]: start = (start << 7) | (octet & 127)
                start += 10
            stream.seek(start)
            frame = stream.read(64)
            if len(frame) < 48 or frame[0] != 255 or frame[1] & 0xe6 != 0xe2: return
            mpeg1, mono = frame[1] & 0x18 == 0x18, frame[3] >> 6 == 3
            side_bytes = (17 if mono else 32) if mpeg1 else (9 if mono else 17)
            tag = 4 + side_bytes
            if frame[tag:tag + 4] not in (b'Xing', b'Info'): return
            flags = int.from_bytes(frame[tag + 4:tag + 8], 'big')
            if flags & 2:
                pos = tag + 8 + (4 if flags & 1 else 0)
                if int.from_bytes(frame[pos:pos + 4], 'big') > size - start:
                    raise SfxFetchError('MP3 数据短于首帧声明的字节数')


def _iter_ffmpeg_pcm(path: str, target_sr: int):
    """按块解码同一音轨，输出帧数与容器声明时长交叉核对。"""
    import numpy as np

    cmd = [_env.ffmpeg(), '-nostdin', '-v', 'error', '-xerror', '-i', path, '-map', '0:a:0',
           '-f', 'f64le', '-ar', str(target_sr), '-ac', '2', 'pipe:1']
    frames = 0
    try:
        _check_compressed_size(path)
        with tempfile.TemporaryFile() as errors, subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=errors) as proc:
            timer = threading.Timer(120, proc.kill)
            timer.start()
            try:
                while block := proc.stdout.read(65536 * 16):
                    if len(block) % 16:
                        raise SfxFetchError('ffmpeg 返回了不完整的 PCM 帧')
                    pcm = np.frombuffer(block, dtype='<f8').reshape(-1, 2)
                    if not np.isfinite(pcm).all():
                        raise SfxFetchError('ffmpeg 返回了非有限采样')
                    frames += len(pcm)
                    yield pcm, target_sr
                code = proc.wait()
                errors.seek(0)
                detail = errors.read(512).strip()
                if code or detail or not frames:
                    raise SfxFetchError(f'ffmpeg 解码失败：{detail.decode("utf-8", "replace")}')
            finally:
                timer.cancel()
                proc.kill()
                timer.join()
    except OSError as exc:
        raise SfxFetchError(f'无法运行 ffmpeg：{exc}') from exc
    meta = _probe_via_ffprobe(path)
    if meta and meta['sr'] > 0:
        # 有损编码的起止填充可占两个音频包。
        if frames / target_sr + 2304 / meta['sr'] < meta['dur']:
            raise SfxFetchError('解码时长短于容器声明')


def _decode_via_ffmpeg(path: str, target_sr: int):
    import numpy as np

    return np.concatenate([pcm for pcm, _ in _iter_ffmpeg_pcm(path, target_sr)]), target_sr


def _to_stereo(x):
    import numpy as np

    if x.ndim == 1:
        return np.repeat(x[:, None], 2, axis=1)
    ch = x.shape[1]
    if ch == 1:
        return np.repeat(x, 2, axis=1)
    if ch == 2:
        return x
    left = x[:, 0] + (0.7071 * x[:, 2] if ch > 2 else 0.0) + (0.5 * x[:, 4] if ch > 4 else 0.0)
    right = x[:, 1] + (0.7071 * x[:, 2] if ch > 2 else 0.0) + (0.5 * x[:, 5] if ch > 5 else 0.0)
    st = np.stack([left, right], axis=1)
    peak = float(np.abs(st).max())
    if peak > 1.0:
        st = st / peak
    return st


def load_audio(
    id_or_path: str, *, fetch: bool = False, sr: int = 48000,
    in_s: float = 0.0, out_s: float | None = None,
    pitch_st: float = 0.0, fade_ms: float = 5.0,
    index=None, index_path=None, cache_dir=None, config_path=None,
    remote: str | None = None, downloader=None,
):
    """加载音效为 48 kHz float64 立体声 (N, 2)；支持 AIFF 兜底、多声道缩混、降调保高频与微淡入淡出。"""
    import numpy as np
    import soundfile as sf
    import soxr

    local_path = resolve(
        id_or_path, fetch=fetch, index=index, index_path=index_path,
        cache_dir=cache_dir, config_path=config_path, remote=remote, downloader=downloader,
    )
    if not local_path:
        raise FileNotFoundError(f'本地未找到音效 {id_or_path}（请检查 BYO 配置或设 {ENV_ROOT}）')

    try:
        x, rate = sf.read(local_path, dtype='float64', always_2d=True)
    except Exception:
        x, rate = _decode_via_ffmpeg(local_path, sr)

    if len(x) == 0:
        raise ValueError(f'空音频文件：{local_path}')
    x = _to_stereo(x)

    start_i = max(0, int(round(max(0.0, float(in_s)) * rate)))
    end_i = len(x) if out_s is None else min(len(x), int(round(float(out_s) * rate)))
    if end_i <= start_i:
        raise ValueError(f'无效裁剪区间 [{in_s}, {out_s}]（总长 {len(x) / rate:.3f}s）')
    x = x[start_i:end_i]

    ratio = 2.0 ** (float(pitch_st) / 12.0)
    effective_in_sr = rate * ratio
    if abs(effective_in_sr - sr) > 1e-3:
        x = soxr.resample(x, effective_in_sr, sr, quality='HQ')
    x = np.asarray(x, dtype=np.float64)

    fn = int(round(max(0.0, float(fade_ms)) * 0.001 * sr))
    if fn > 1 and len(x) >= 2 * fn:
        ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fn)))
        x = x.copy()
        x[:fn] *= ramp[:, None]
        x[-fn:] *= ramp[::-1, None]
    return x


def one_shot(
    pool: list, seed: int = 0, *, pitch_jitter: float = 0.4,
    gain_jitter_db: float = 1.2, sr: int = 48000, **load_kwargs,
):
    """从同类变体池里按 seed 确定性挑一条并加轻微音高/电平抖动，避免机枪效应。"""
    import numpy as np

    if not pool:
        raise ValueError('one_shot: pool 不能为空')
    rng = np.random.default_rng(int(seed))
    chosen = pool[int(rng.integers(0, len(pool)))]
    pitch = float(rng.uniform(-abs(pitch_jitter), abs(pitch_jitter))) if pitch_jitter else 0.0
    gain_db = float(rng.uniform(-abs(gain_jitter_db), abs(gain_jitter_db))) if gain_jitter_db else 0.0
    x = load_audio(chosen, sr=sr, pitch_st=pitch, **load_kwargs)
    if gain_db != 0.0:
        x = x * (10.0 ** (gain_db / 20.0))
    return x


def bed(
    id_or_path: str, dur: float, seed: int = 0, *, xfade: float = 1.5,
    sr: int = 48000, **load_kwargs,
):
    """生成精确时长 dur 秒的环境底：够长时按 seed 确定性选起点截取；不够长时等功率交叉淡化循环。"""
    import numpy as np

    target_n = int(round(float(dur) * sr))
    if target_n <= 0:
        raise ValueError(f'bed: dur 必须为正数（收到 {dur}）')
    x = load_audio(id_or_path, sr=sr, fade_ms=0.0, **load_kwargs)
    rng = np.random.default_rng(int(seed))

    if len(x) >= target_n:
        max_off = len(x) - target_n
        off = int(rng.integers(0, max_off + 1)) if max_off > 0 else 0
        out = x[off:off + target_n].copy()
    else:
        xf = min(int(round(max(0.01, float(xfade)) * sr)), len(x) // 3)
        step = max(1, len(x) - xf)
        out = np.zeros((target_n, 2), dtype=np.float64)
        fade_in = np.sin(np.linspace(0.0, np.pi / 2.0, xf))[:, None] if xf > 0 else None
        fade_out = np.cos(np.linspace(0.0, np.pi / 2.0, xf))[:, None] if xf > 0 else None
        pos = 0
        first = True
        while pos < target_n:
            chunk = x.copy()
            if not first and xf > 0:
                chunk[:xf] *= fade_in
            end = min(target_n, pos + len(chunk))
            n_write = end - pos
            if not first and xf > 0:
                ov = min(xf, n_write)
                out[pos:pos + ov] *= fade_out[:ov]
            out[pos:end] += chunk[:n_write]
            pos += step
            first = False

    fn = min(int(round(0.01 * sr)), target_n // 4)
    if fn > 1:
        ramp = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fn)))
        out[:fn] *= ramp[:, None]
        out[-fn:] *= ramp[::-1, None]
    return out
