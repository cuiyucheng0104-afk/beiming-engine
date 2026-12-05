# -*- coding: utf-8 -*-
"""北冥测试助手 · 8 类跨平台可复用对抗测试夹具（纯标准库、零墙钟断言、自清理）。"""
from __future__ import annotations
import os, re, secrets  # noqa: E401
from pathlib import Path
from typing import Any, Callable

class SymlinkFixture:
    """自清理符号链接句柄：支持 with 上下文管理、cleanup() 与 os.PathLike。"""
    def __init__(self, link_path: Path, target: Path):
        self.path, self.target, self._abs_path = link_path, target, Path(os.path.abspath(link_path))
    def __fspath__(self) -> str: return os.fspath(self.path)
    def cleanup(self) -> None:
        try: self._abs_path.unlink()
        except FileNotFoundError: pass
    def __enter__(self) -> 'SymlinkFixture': return self
    def __exit__(self, *_exc: Any) -> None: self.cleanup()

def dangling_symlink(directory: str | os.PathLike[str], name: str = 'dangling-link') -> SymlinkFixture:
    """1. 悬空符号链接自清理夹具。"""
    base = Path(os.path.abspath(os.fspath(directory)))
    link_path, target = base / name, base / f'__missing_{secrets.token_hex(6)}__'
    link_path.parent.mkdir(parents=True, exist_ok=True)
    os.symlink(target, link_path)
    return SymlinkFixture(link_path, target)

def escape_symlink(directory: str | os.PathLike[str], outside_target: str | os.PathLike[str], name: str = 'escape-link') -> SymlinkFixture:
    """2. 指向目录外目标的逃逸符号链接自清理夹具。"""
    link_path, target = Path(directory) / name, Path(os.path.abspath(os.fspath(outside_target)))
    link_path.parent.mkdir(parents=True, exist_ok=True)
    os.symlink(target, link_path, target_is_directory=target.is_dir())
    return SymlinkFixture(link_path, target)

def traversal_payloads() -> tuple[str, ...]:
    """3. 路径穿越向量：../、Windows ..\\、NUL 字节、跨盘符与 POSIX safe\\link。"""
    return ('../escape.txt', 'sub/../../escape.txt', '..\\escape.txt', 'sub\\..\\..\\escape.txt',
            'ok.txt\x00.wav', 'D:' + '\\outside\\secret.txt', 'C:' + 'drive-rel.txt', 'safe\\link')

def win_extended_prefixes(p: str = 'work\\clip.wav') -> tuple[dict[str, str], ...]:
    """4. Windows 扩展路径前缀（\\\\?\\<Drive>:\\、\\\\?\\UNC\\server\\share\\）及保留边界向量。"""
    norm = str(p).replace('/', '\\').lstrip('\\')
    has_drive = bool(re.match(r'^[A-Za-z]:\\', norm))
    drive, tail = (norm, norm[3:]) if has_drive else ('C:' + '\\' + norm, norm)
    unc, ext = '\\\\server\\share\\' + tail, '\\\\?\\'
    return (
        {'kind': 'drive', 'input': ext + drive, 'expected': drive},
        {'kind': 'unc', 'input': ext + 'UNC\\server\\share\\' + tail, 'expected': unc},
        {'kind': 'unc-lower', 'input': ext + 'unc\\server\\share\\' + tail, 'expected': unc},
        {'kind': 'volume', 'input': ext + 'Volume{1234}\\' + tail, 'expected': ext + 'Volume{1234}\\' + tail},
        {'kind': 'bare-drive', 'input': ext + 'C:', 'expected': ext + 'C:'},
    )

def non_string_type_mutations() -> list[Any]:
    """5. 非字符串与空白类型变异向量。"""
    return [None, {}, ['a'], 123, True, '', '   ']

class _ReentrantPayload:
    def __init__(self, on_serialize: Callable[[str, int], Any] | None):
        self._cb, self._calls = on_serialize, 0
    def _hit(self, phase: str) -> int:
        self._calls += 1
        if callable(self._cb): self._cb(phase, self._calls)
        return self._calls
    @property
    def value(self) -> str: return f'reentrant-{self._hit("getter")}'
    def to_json(self) -> dict[str, Any]: return {'ok': True, 'calls': self._hit('to_json')}
    def __bytes__(self) -> bytes: return f'{{"calls":{self._hit("bytes")}}}'.encode('utf-8')

def reentrant_payload(on_serialize: Callable[[str, int], Any] | None = None) -> _ReentrantPayload:
    """6. 带 getter、to_json 与 __bytes__ 钩子的重入测试载荷。"""
    return _ReentrantPayload(on_serialize)

def truncated_or_corrupt_ndjson() -> tuple[str, ...]:
    """7. 截断、语法损坏、非法常量与二进制垃圾 NDJSON 样本。"""
    return ('{"id":"ok","frame":1}\n{"id":"cut","fra', '{"id":"a"}\n{not-json}\n{"id":"b"}\n',
            '{"id":"a"}\n\x00\xff\xfe\n', '{"score":NaN}\n', '\n   \n{"unterminated":"abc')

def unicode_confusables() -> tuple[str, ...]:
    """8. 零宽字符（\\u200B / \\uFEFF）与全角混淆 Unicode 样本。"""
    return ('safe\u200Bname', '\uFEFFleading-bom', '\uFF0E\uFF0E/escape', '..\uFF0Fescape', 'C\uFF1A\\escape', '\uFF41dmin')
