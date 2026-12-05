# -*- coding: utf-8 -*-
"""北冥音频 · 跨平台安全文件 IO 原语（纯标准库、Fail-Closed，对齐 Windows realpath 与 junction 防护）。"""
from __future__ import annotations

import os
import re
import secrets
import sys
from pathlib import Path
from typing import Any

_WIN_DRIVE_RE = re.compile(r'^[A-Za-z]:')
_SEG_SPLIT_RE = re.compile(r'[\\/]+')
_DARWIN_CANONICAL_ALIASES: dict[str, str] = {
    '/var': '/private/var',
    '/tmp': '/private/tmp',
    '/etc': '/private/etc',
}


def _coerce_path_str(value: Any, label: str, *, as_value_error: bool = False) -> str:
    err_cls = ValueError if as_value_error else TypeError
    try:
        raw = os.fspath(value)
    except TypeError as exc:
        raise err_cls(f'{label} 须为路径字符串或 PathLike：{type(value).__name__}') from exc
    if not isinstance(raw, str):
        raise err_cls(f'{label} 不支持字节路径：{type(raw).__name__}')
    if not raw.strip() or '\x00' in raw:
        raise ValueError(f'{label} 不能为空或包含 NUL 字节')
    return raw


def _strip_trailing_seps(s: str) -> str:
    if len(s) <= 1:
        return s
    trimmed = s.rstrip('/') if os.name != 'nt' else s.rstrip('/\\')
    if not trimmed:
        return s[0]
    if os.name == 'nt' and len(trimmed) == 2 and _WIN_DRIVE_RE.match(trimmed):
        return trimmed + '\\'
    return trimmed


def strip_win_ext(p: str) -> str:
    """剥离 Windows \\\\?\\UNC\\ 与 \\\\?\\<Drive>:\\ 扩展前缀，保留 POSIX、Volume GUID 与裸盘符语义。"""
    if not isinstance(p, str):
        raise TypeError(f'strip_win_ext 仅接受 str：{type(p).__name__}')
    if len(p) > 8 and p[:8].upper() == '\\\\?\\UNC\\':
        return '\\\\' + p[8:]
    if len(p) >= 7 and p.startswith('\\\\?\\') and p[4].isascii() and p[4].isalpha() and p[5:7] == ':\\':
        return p[4:]
    return p


def resolve_norm(p: str | os.PathLike[str]) -> Path:
    """先剥离扩展前缀再 os.path.realpath 并在返回后再剥一次，消除 Windows realpath \\\\?\\ 前缀泄漏。"""
    cleaned = strip_win_ext(_coerce_path_str(p, 'path'))
    return Path(strip_win_ext(os.path.realpath(os.path.expanduser(cleaned))))


def is_reparse_or_symlink(p: str | os.PathLike[str]) -> bool:
    """同时检测 os.path.islink 与 os.path.isjunction（兼容 Python < 3.12），规避尾部斜杠解引用绕过。"""
    probe = _strip_trailing_seps(strip_win_ext(_coerce_path_str(p, 'path')))
    if os.path.islink(probe):
        return True
    is_junction = getattr(os.path, 'isjunction', None)
    return bool(callable(is_junction) and is_junction(probe))


def _normalize_abs_path(p: str | os.PathLike[str], label: str, *, as_value_error: bool = False) -> Path:
    cleaned = strip_win_ext(_coerce_path_str(p, label, as_value_error=as_value_error))
    return Path(strip_win_ext(os.path.abspath(os.path.expanduser(cleaned))))


def _is_darwin_canonical_alias(
    cur: str | os.PathLike[str],
    platform: str | None = None,
    realpath_fn: Any = os.path.realpath,
) -> bool:
    """仅当 Darwin 根级规范系统符号链接（/var、/tmp、/etc -> /private/*）严格匹配时豁免。"""
    if (sys.platform if platform is None else platform) != 'darwin':
        return False
    cur_str = os.fspath(cur) if isinstance(cur, os.PathLike) else cur
    if not isinstance(cur_str, str):
        return False
    expected = _DARWIN_CANONICAL_ALIASES.get(cur_str)
    if expected is None:
        return False
    try:
        return realpath_fn(cur_str) == expected
    except OSError:
        return False


def _has_reparse_or_symlink_ancestor(
    path: str | os.PathLike[str],
    stop_at: str | os.PathLike[str] | None = None,
    platform: str | None = None,
    realpath_fn: Any = os.path.realpath,
) -> bool:
    """逐级向上检测目标或祖先是否为 symlink/junction（支持 stop_at 受控工作区边界与 Darwin 规范别名豁免）。"""
    cur = _normalize_abs_path(path, 'path', as_value_error=True)
    stop_key: str | None = None
    if stop_at is not None:
        stop_key = os.path.normcase(str(_normalize_abs_path(stop_at, 'stop_at', as_value_error=True)))
    while True:
        if stop_key is not None and os.path.normcase(str(cur)) == stop_key:
            break
        if is_reparse_or_symlink(cur) and not _is_darwin_canonical_alias(cur, platform=platform, realpath_fn=realpath_fn):
            return True
        parent = cur.parent
        if parent == cur:
            break
        cur = parent
    return False


def safe_child_path(
    base_dir: str | os.PathLike[str],
    *parts: str,
    allow_missing_leaf: bool = True,
    stop_at: str | os.PathLike[str] | None = None,
) -> Path:
    """强制解析规范路径并校验严格包含于 base_dir（拦截 ..、绝对路径、盘符切换、悬空 symlink 祖先链与 junction），越界抛 ValueError。"""
    base_raw = _coerce_path_str(base_dir, 'base_dir', as_value_error=True)
    if is_reparse_or_symlink(base_raw) and not os.path.exists(base_raw):
        raise ValueError(f'base_dir 是悬空符号链接或 junction：{base_raw!r}')
    if stop_at is not None and is_reparse_or_symlink(stop_at) and not os.path.exists(stop_at):
        raise ValueError(f'stop_at 是悬空符号链接或 junction：{stop_at!r}')
    if _has_reparse_or_symlink_ancestor(base_raw, stop_at=stop_at):
        raise ValueError(f'base_dir 或其祖先包含符号链接或 junction：{base_raw!r}')
    base_res = resolve_norm(base_raw)
    if base_res.exists() and not base_res.is_dir():
        raise ValueError(f'base_dir 必须是目录：{base_res}')
    if not parts:
        raise ValueError('safe_child_path 至少需要一个子路径片段')
    for part in parts:
        if not isinstance(part, str) or not part.strip() or '\x00' in part:
            raise ValueError(f'非法子路径片段：{part!r}')
        if part.startswith(('/', '\\')) or os.path.isabs(part) or _WIN_DRIVE_RE.match(part):
            raise ValueError(f'子路径禁止绝对路径或盘符切换：{part!r}')
        segs = [seg for seg in _SEG_SPLIT_RE.split(part) if seg]
        if not segs or any(seg == '..' for seg in segs):
            raise ValueError(f'子路径禁止 .. 路径穿越：{part!r}')
    cand = base_res.joinpath(*parts)
    cur = cand
    while cur != base_res:
        if is_reparse_or_symlink(cur):
            raise ValueError(f'子路径命中符号链接或 junction：{cur}')
        if cur.parent == cur:
            raise ValueError(f'子路径逃逸允许根目录：{cand}')
        cur = cur.parent
    resolved = resolve_norm(cand)
    try:
        rel = Path(os.path.normcase(str(resolved))).relative_to(Path(os.path.normcase(str(base_res))))
    except ValueError:
        raise ValueError(f'解析后的目标路径越界：{cand}') from None
    if rel == Path('.'):
        raise ValueError('目标路径必须严格位于 base_dir 之下')
    anc = resolved.parent
    while anc != base_res and anc != anc.parent:
        if anc.exists() and not anc.is_dir():
            raise ValueError(f'目标路径祖先不是目录：{anc}')
        anc = anc.parent
    if not allow_missing_leaf and not resolved.exists():
        raise FileNotFoundError(f'目标路径不存在：{resolved}')
    return resolved


def atomic_write_bytes(
    dest: str | os.PathLike[str],
    payload: bytes,
    *,
    stop_at: str | os.PathLike[str] | None = None,
) -> Path:
    """全祖先链拒 symlink/junction（支持 stop_at 受控工作区边界与 Darwin 规范别名豁免），同目录独占临时文件 + os.replace 原子替换，失败零残片。"""
    dest_raw = _coerce_path_str(dest, 'dest')
    if not isinstance(payload, (bytes, bytearray, memoryview)):
        raise TypeError(f'atomic_write_bytes 仅接受字节载荷：{type(payload).__name__}')
    target = Path(strip_win_ext(os.path.abspath(strip_win_ext(dest_raw))))
    parent = target.parent
    if is_reparse_or_symlink(target) or _has_reparse_or_symlink_ancestor(target, stop_at=stop_at):
        raise ValueError(f'拒绝写入符号链接或 junction：{target}')
    if target.exists() and target.is_dir():
        raise IsADirectoryError(f'目标路径是目录：{target}')
    if not parent.is_dir():
        raise FileNotFoundError(f'目标父目录不存在：{parent}')
    tmp = parent / f'.{target.name}.{os.getpid()}.{secrets.token_hex(8)}.tmp'
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_BINARY', 0)
    fd = os.open(tmp, flags, 0o600)
    try:
        with os.fdopen(fd, 'wb') as fh:
            fd = -1
            fh.write(payload)
            fh.flush()
        if is_reparse_or_symlink(target) or _has_reparse_or_symlink_ancestor(target, stop_at=stop_at):
            raise ValueError(f'拒绝覆盖符号链接或 junction：{target}')
        os.replace(tmp, target)
        return target
    except BaseException:
        if fd >= 0: os.close(fd)
        try: os.unlink(tmp)
        except OSError: pass
        raise
