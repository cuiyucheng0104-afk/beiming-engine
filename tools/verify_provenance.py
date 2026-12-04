#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Step 0 溯源与合规门禁（tools/verify_provenance.py，Fail-Closed）。

检查公仓音频与音效库目录的 4 条硬门禁：
  1. no_gdrive_hardcode      公仓零硬编码 Google Drive folder_id / URL / rclone_remote: gdrive: / provider: gdrive
  2. no_static_private_index 禁止 sfx_library_index.jsonl / sfx_library_gids.json.gz 等超大私有静态索引回流
  3. no_private_leak         禁止内网主机名、私网 IP、宿主机用户绝对路径泄露
  4. license_whitelist       校验 manifest.json（及可选 BYO sfx.json）的许可白名单与路径安全

用法：
  python3 tools/verify_provenance.py [--root <repo_root>] [--manifest <path>] [--config <sfx.json>] [--json]
  node tools/env/py.mjs tools/verify_provenance.py --json

退出码（docs/CLI.md 附录 C1）：
  0  全部检查通过
  4  存在至少一条溯源/合规违规（Fail-Closed）
  2  用法错误
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from engine.audio import sfx_library  # noqa: E402
from engine.audio._cli import ArgumentParser, EXIT, run  # noqa: E402

ALLOWED_LICENSES = sfx_library.ALLOWED_LICENSES

# 禁止回流到公仓的静态私有索引文件
FORBIDDEN_STATIC_FILES = (
    'engine/audio/sfx_library_index.jsonl',
    'engine/audio/sfx_library_gids.json.gz',
    'engine/audio/sfx_library_gids.json',
)
MAX_STATIC_INDEX_BYTES = 512 * 1024  # 512 KiB

# 文本扩展名（只扫可读文本文件，避免误扫二进制音频/图片）
_TEXT_EXTS = frozenset({
    '.py', '.mjs', '.js', '.ts', '.json', '.jsonl', '.md', '.txt', '.yml', '.yaml', '.toml', '.sh', '.cfg', '.ini',
})

# 跳过自带扫描规则字面量的工具目录，避免正则定义自身误报
_SKIP_REL_PREFIXES = (
    'tools/compliance/',
    'tools/repo-check/',
    'cases/vendor/',
    'cases/source/',
    '.git/',
    'node_modules/',
    '.venv/',
    'out/',
)
_SKIP_SELF = 'tools/verify_provenance.py'

# 历史遗留非 SFX 模块注释例外（仅限 hostname 规则，绝不放行私网 IP / 宿主机路径 / gdrive）
_LEGACY_HOSTNAME_ALLOW = frozenset({
    'engine/audio/foundry.py',
    'tools/audio/foundry.mjs',
})

# 1) Google Drive 硬编码检测规则（不含任何真实 ID/URL 字面量）
_GDRIVE_RULES = (
    ('gdrive_folder_url', re.compile(r'drive\.google\.com/(?:drive/folders|uc\?)', re.I), '禁止硬编码 Google Drive 链接'),
    ('gdrive_rclone_remote', re.compile(r'rclone_remote["\']?\s*[:=]\s*["\']gdrive:', re.I), '禁止硬编码 gdrive rclone remote'),
    ('gdrive_rclone_literal', re.compile(r'\bgdrive:[A-Za-z0-9._-]+', re.I), '禁止硬编码 gdrive:<remote> 路径'),
    ('gdrive_folder_id', re.compile(r'["\']?folder_id["\']?\s*[:=]\s*["\'][A-Za-z0-9_-]{20,}["\']'), '禁止硬编码 Google Drive folder_id'),
    ('gdrive_provider', re.compile(r'["\']provider["\']\s*:\s*["\']gdrive["\']', re.I), 'manifest/配置禁止 provider=gdrive'),
)

# 3) 内网主机名 / 私网 IP / 宿主机用户绝对路径泄露检测规则
_PRIVATE_IP_RE = re.compile(
    r'(?<![0-9.])(?:192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(?![0-9.])'
)
_HOST_PATH_RE = re.compile(
    r'(?:/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/|[A-Za-z]:(?:\\+|/)[Uu]sers(?:\\+|/)[A-Za-z0-9._-]+(?:\\+|/)|/mnt/data\d+/)',
)
_INTERNAL_HOST_RE = re.compile(
    r'(?:\brog-\d{3,4}\b|\b[a-z0-9-]+\.(?:internal|lan|corp)\b)',
    re.I,
)


def _iter_scan_files(repo_root: Path, rel_targets: list[str]) -> list[tuple[str, Path]]:
    found: list[tuple[str, Path]] = []
    seen: set[str] = set()
    for rel_target in rel_targets:
        target = repo_root / rel_target
        if not target.exists():
            continue
        if target.is_file():
            rel_str = target.relative_to(repo_root).as_posix()
            if rel_str not in seen:
                seen.add(rel_str)
                found.append((rel_str, target))
            continue
        for p in sorted(target.rglob('*')):
            if not p.is_file():
                continue
            rel_str = p.relative_to(repo_root).as_posix()
            if rel_str == _SKIP_SELF or any(rel_str.startswith(pref) for pref in _SKIP_REL_PREFIXES):
                continue
            if p.suffix.lower() not in _TEXT_EXTS:
                continue
            if rel_str not in seen:
                seen.add(rel_str)
                found.append((rel_str, p))
    return found


def _check_no_gdrive(repo_root: Path) -> list[dict]:
    findings: list[dict] = []
    targets = ['engine/audio', 'tools', 'docs/rights', 'docs/ENVIRONMENT.md', 'docs/CLI.md']
    for rel_str, fpath in _iter_scan_files(repo_root, targets):
        try:
            text = fpath.read_text(encoding='utf-8', errors='replace')
        except OSError:
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            for rule_id, rx, msg in _GDRIVE_RULES:
                if rx.search(line):
                    findings.append({
                        'check': 'no_gdrive_hardcode',
                        'rule': rule_id,
                        'file': rel_str,
                        'line': lineno,
                        'message': msg,
                    })
    return findings


def _check_no_static_index(repo_root: Path) -> list[dict]:
    findings: list[dict] = []
    for rel_f in FORBIDDEN_STATIC_FILES:
        p = repo_root / rel_f
        if p.exists():
            findings.append({
                'check': 'no_static_private_index',
                'rule': 'forbidden_static_file',
                'file': rel_f,
                'line': 0,
                'message': f'禁止提交静态私有音频索引文件：{rel_f}（请使用 BYO 本地扫盘生成 FTS5 索引）',
            })
    audio_dir = repo_root / 'engine' / 'audio'
    if audio_dir.is_dir():
        for p in sorted(audio_dir.rglob('*')):
            if not p.is_file():
                continue
            rel_str = p.relative_to(repo_root).as_posix()
            if rel_str in FORBIDDEN_STATIC_FILES:
                continue
            name_low = p.name.lower()
            if (name_low.endswith('.jsonl') or name_low.endswith('.json.gz')) and p.stat().st_size > MAX_STATIC_INDEX_BYTES:
                findings.append({
                    'check': 'no_static_private_index',
                    'rule': 'oversized_static_index',
                    'file': rel_str,
                    'line': 0,
                    'message': f'禁止向公仓提交超大静态索引（{p.stat().st_size} 字节 > {MAX_STATIC_INDEX_BYTES} 字节）：{rel_str}',
                })
    return findings


def _iter_json_strings(obj):
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for k, v in obj.items():
            if isinstance(k, str):
                yield k
            yield from _iter_json_strings(v)
    elif isinstance(obj, list):
        for item in obj:
            yield from _iter_json_strings(item)


def _scan_text_for_private_leaks(rel_str: str, text: str, suffix: str) -> list[dict]:
    findings: list[dict] = []
    seen_rules: set[str] = set()
    allow_host = rel_str in _LEGACY_HOSTNAME_ALLOW

    for lineno, line in enumerate(text.splitlines(), start=1):
        if _PRIVATE_IP_RE.search(line):
            seen_rules.add('private_ip')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'private_ip',
                'file': rel_str,
                'line': lineno,
                'message': '检测到私网 IP 地址泄露',
            })
        if _HOST_PATH_RE.search(line):
            seen_rules.add('host_abs_path')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'host_abs_path',
                'file': rel_str,
                'line': lineno,
                'message': '检测到宿主机绝对用户/数据盘路径泄露',
            })
        if not allow_host and _INTERNAL_HOST_RE.search(line):
            seen_rules.add('internal_hostname')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'internal_hostname',
                'file': rel_str,
                'line': lineno,
                'message': '检测到内网主机名泄露',
            })

    # 对 JSON / JSONL 解析后的字符串值做递归扫描，防止反斜杠或 Unicode 转义绕过原始文本正则
    low_suf = suffix.lower()
    decoded_items: list[tuple[int, str]] = []
    if low_suf == '.json':
        try:
            parsed = json.loads(text)
            for s in _iter_json_strings(parsed):
                decoded_items.append((0, s))
        except ValueError:
            pass
    elif low_suf == '.jsonl':
        for lineno, line in enumerate(text.splitlines(), start=1):
            if not line.strip():
                continue
            try:
                parsed = json.loads(line)
                for s in _iter_json_strings(parsed):
                    decoded_items.append((lineno, s))
            except ValueError:
                pass

    for lineno, s in decoded_items:
        if 'private_ip' not in seen_rules and _PRIVATE_IP_RE.search(s):
            seen_rules.add('private_ip')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'private_ip',
                'file': rel_str,
                'line': lineno,
                'message': '检测到私网 IP 地址泄露（JSON 解码值）',
            })
        if 'host_abs_path' not in seen_rules and _HOST_PATH_RE.search(s):
            seen_rules.add('host_abs_path')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'host_abs_path',
                'file': rel_str,
                'line': lineno,
                'message': '检测到宿主机绝对用户/数据盘路径泄露（JSON 解码值）',
            })
        if not allow_host and 'internal_hostname' not in seen_rules and _INTERNAL_HOST_RE.search(s):
            seen_rules.add('internal_hostname')
            findings.append({
                'check': 'no_private_leak',
                'rule': 'internal_hostname',
                'file': rel_str,
                'line': lineno,
                'message': '检测到内网主机名泄露（JSON 解码值）',
            })

    return findings


def _check_no_private_leak(repo_root: Path, manifest_path: Path | None = None) -> list[dict]:
    findings: list[dict] = []
    targets = [
        'engine/audio',
        'tools/sfx_library.py',
        'tools/fetch_sfx.py',
        'docs/rights',
        'tests/audio/test_sfx_library.py',
    ]
    scanned_paths: set[Path] = set()
    for rel_str, fpath in _iter_scan_files(repo_root, targets):
        scanned_paths.add(fpath.resolve())
        try:
            text = fpath.read_text(encoding='utf-8', errors='replace')
        except OSError:
            continue
        findings.extend(_scan_text_for_private_leaks(rel_str, text, fpath.suffix))

    if manifest_path is not None and manifest_path.is_file():
        mres = manifest_path.resolve()
        if mres not in scanned_paths:
            try:
                mrel = mres.relative_to(repo_root).as_posix()
            except ValueError:
                mrel = str(manifest_path)
            try:
                text = manifest_path.read_text(encoding='utf-8', errors='replace')
            except OSError:
                text = ''
            if text:
                findings.extend(_scan_text_for_private_leaks(mrel, text, manifest_path.suffix or '.json'))
    return findings


def _check_manifest_and_config(repo_root: Path, manifest_path: Path | None = None, config_path: Path | None = None) -> list[dict]:
    findings: list[dict] = []
    mpath = manifest_path if manifest_path is not None else (repo_root / 'engine' / 'audio' / 'sfx_library_manifest.json')
    mrel = mpath.relative_to(repo_root).as_posix() if str(mpath).startswith(str(repo_root)) else str(mpath)

    if not mpath.is_file():
        findings.append({
            'check': 'license_whitelist',
            'rule': 'manifest_missing',
            'file': mrel,
            'line': 0,
            'message': f'缺少音效库清单文件：{mrel}',
        })
    else:
        try:
            m = json.loads(mpath.read_text(encoding='utf-8'))
        except (OSError, ValueError) as e:
            findings.append({
                'check': 'license_whitelist',
                'rule': 'manifest_invalid_json',
                'file': mrel,
                'line': 0,
                'message': f'manifest 不是合法 JSON：{e}',
            })
            m = None
        else:
            if not isinstance(m, dict):
                findings.append({
                    'check': 'license_whitelist',
                    'rule': 'manifest_not_object',
                    'file': mrel,
                    'line': 0,
                    'message': f'manifest 顶层必须是 JSON 对象，实际为 {type(m).__name__}',
                })
                m = None

        if isinstance(m, dict):
            if m.get('schema') != 'beiming.sfx-manifest/2':
                findings.append({
                    'check': 'license_whitelist',
                    'rule': 'manifest_schema_version',
                    'file': mrel,
                    'line': 0,
                    'message': f'manifest schema 须为 beiming.sfx-manifest/2，当前为 {m.get("schema")!r}',
                })
            src = m.get('source')
            if not isinstance(src, dict):
                findings.append({
                    'check': 'license_whitelist',
                    'rule': 'manifest_missing_source',
                    'file': mrel,
                    'line': 0,
                    'message': 'manifest 缺少 source 对象',
                })
            else:
                prov = str(src.get('provider') or '').strip().lower()
                if not prov or prov == 'gdrive':
                    findings.append({
                        'check': 'license_whitelist',
                        'rule': 'manifest_bad_provider',
                        'file': mrel,
                        'line': 0,
                        'message': f'manifest source.provider 非法：{src.get("provider")!r}（须为 byo 等非云盘模式）',
                    })
                for bad_k in ('folder_id', 'folder_url', 'rclone_remote'):
                    if src.get(bad_k):
                        findings.append({
                            'check': 'no_gdrive_hardcode',
                            'rule': f'manifest_{bad_k}',
                            'file': mrel,
                            'line': 0,
                            'message': f'manifest source 禁止包含非空云盘字段 {bad_k}',
                        })
                rights = str(src.get('rights') or '').strip().lower()
                if not rights or rights not in ALLOWED_LICENSES:
                    findings.append({
                        'check': 'license_whitelist',
                        'rule': 'manifest_invalid_rights',
                        'file': mrel,
                        'line': 0,
                        'message': f'manifest source.rights 不在允许白名单内：{src.get("rights")!r}',
                    })
                allowed_list = src.get('allowed_licenses')
                if allowed_list is not None:
                    if not isinstance(allowed_list, list) or not allowed_list:
                        findings.append({
                            'check': 'license_whitelist',
                            'rule': 'manifest_bad_allowed_licenses',
                            'file': mrel,
                            'line': 0,
                            'message': 'manifest source.allowed_licenses 必须是非空数组',
                        })
                    else:
                        for item in allowed_list:
                            val = str(item or '').strip().lower()
                            if not val or val not in ALLOWED_LICENSES:
                                findings.append({
                                    'check': 'license_whitelist',
                                    'rule': 'manifest_unknown_allowed_license',
                                    'file': mrel,
                                    'line': 0,
                                    'message': f'manifest source.allowed_licenses 含非法项：{item!r}',
                                })

            roots = m.get('roots')
            if isinstance(roots, list):
                for i, r in enumerate(roots):
                    if not isinstance(r, dict):
                        findings.append({
                            'check': 'license_whitelist',
                            'rule': 'manifest_bad_root',
                            'file': mrel,
                            'line': 0,
                            'message': f'manifest roots[{i}] 必须是对象',
                        })
                        continue
                    lic = str(r.get('license') or '').strip().lower()
                    if not lic or lic not in ALLOWED_LICENSES:
                        findings.append({
                            'check': 'license_whitelist',
                            'rule': 'manifest_root_license',
                            'file': mrel,
                            'line': 0,
                            'message': f'manifest roots[{i}].license 不在白名单内：{r.get("license")!r}',
                        })
                    if r.get('path'):
                        try:
                            sfx_library.normalize_root_path(r['path'])
                        except sfx_library.SfxConfigError as e:
                            findings.append({
                                'check': 'license_whitelist',
                                'rule': 'manifest_root_path',
                                'file': mrel,
                                'line': 0,
                                'message': f'manifest roots[{i}].path 非法：{e}',
                            })

    if config_path is not None:
        cp = Path(config_path)
        crel = str(cp)
        if not cp.is_file():
            findings.append({
                'check': 'license_whitelist',
                'rule': 'config_missing',
                'file': crel,
                'line': 0,
                'message': f'指定的 BYO 配置文件不存在：{crel}',
            })
        else:
            try:
                cfg_raw = json.loads(cp.read_text(encoding='utf-8'))
            except (OSError, ValueError) as e:
                findings.append({
                    'check': 'license_whitelist',
                    'rule': 'config_invalid_json',
                    'file': crel,
                    'line': 0,
                    'message': f'BYO 配置文件不是合法 JSON：{e}',
                })
                cfg_raw = None
            else:
                if not isinstance(cfg_raw, dict):
                    findings.append({
                        'check': 'license_whitelist',
                        'rule': 'config_not_object',
                        'file': crel,
                        'line': 0,
                        'message': f'BYO 配置文件顶层必须是 JSON 对象，实际为 {type(cfg_raw).__name__}',
                    })
                    cfg_raw = None
            if isinstance(cfg_raw, dict):
                roots = cfg_raw.get('roots')
                if not isinstance(roots, list):
                    findings.append({
                        'check': 'license_whitelist',
                        'rule': 'config_bad_roots',
                        'file': crel,
                        'line': 0,
                        'message': 'BYO 配置文件 roots 必须是数组',
                    })
                else:
                    for i, item in enumerate(roots):
                        try:
                            sfx_library.validate_root_entry(item, i)
                        except sfx_library.SfxConfigError as e:
                            findings.append({
                                'check': 'license_whitelist',
                                'rule': 'config_invalid_root',
                                'file': crel,
                                'line': 0,
                                'message': str(e),
                            })

    return findings


def verify_provenance(
    repo_root: Path | str = ROOT,
    *,
    manifest_path: Path | str | None = None,
    config_path: Path | str | None = None,
) -> dict:
    """执行 Step 0 全部 4 项溯源与合规检查，返回结构化报告。"""
    root_p = Path(repo_root).resolve()
    mpath = Path(manifest_path) if manifest_path is not None else None
    cpath = Path(config_path) if config_path is not None else None

    f_gdrive = _check_no_gdrive(root_p)
    f_static = _check_no_static_index(root_p)
    f_leak = _check_no_private_leak(root_p, manifest_path=mpath)
    f_lic = _check_manifest_and_config(root_p, manifest_path=mpath, config_path=cpath)

    findings = f_gdrive + f_static + f_leak + f_lic
    by_check = {
        'no_gdrive_hardcode': len(f_gdrive),
        'no_static_private_index': len(f_static),
        'no_private_leak': len(f_leak),
        'license_whitelist': len(f_lic),
    }
    return {
        'schema': 'beiming.provenance-verify/1',
        'ok': len(findings) == 0,
        'checks': by_check,
        'violation_count': len(findings),
        'findings': findings,
        'allowed_licenses': sorted(ALLOWED_LICENSES),
    }


def _parser():
    p = ArgumentParser(prog='verify_provenance', description='Step 0 音频溯源与公仓合规门禁（Fail-Closed）')
    p.add_argument('--root', default=str(ROOT), help='仓库根目录（默认当前仓库）')
    p.add_argument('--manifest', help='指定待校验的 manifest JSON 路径')
    p.add_argument('--config', help='可选校验指定 BYO 配置文件（sfx.json）的 license 白名单与路径安全')
    return p


def main(args, ctx):
    res = verify_provenance(
        repo_root=args.root,
        manifest_path=args.manifest,
        config_path=args.config,
    )
    if not ctx.json and not ctx.quiet:
        if res['ok']:
            print('Step 0 溯源与合规门禁通过（0 违规）：' + ', '.join(f'{k}=0' for k, v in res['checks'].items()))
        else:
            print(f"Step 0 溯源与合规门禁失败（{res['violation_count']} 处违规）：")
            for f in res['findings']:
                loc = f"{f['file']}:{f['line']}" if f['line'] else f['file']
                print(f"  [{f['check']}/{f['rule']}] {loc} — {f['message']}")
    if not res['ok']:
        return {
            'exitCode': EXIT.CONTRACT,
            'error': {
                'code': 'contract.provenance-violation',
                'message': f"检测到 {res['violation_count']} 处溯源或合规违规",
                'hint': '清理违规项后重跑 python3 tools/verify_provenance.py --json',
            },
            'data': res,
        }
    return {'data': res}


if __name__ == '__main__':
    raise SystemExit(run(main, _parser()))
