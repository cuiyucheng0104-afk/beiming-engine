"""以稳定的旁路文件串行化资产锁和索引的跨进程读改写。"""
import contextlib
import errno
import os
import random
import threading
import time
import weakref
from pathlib import Path


_PATH_LOCKS = weakref.WeakValueDictionary()
_GUARD = threading.Lock()
_HELD = threading.local()


@contextlib.contextmanager
def _lock_file(path):
    target = Path(path).expanduser().absolute()
    sidecar = target.with_name(target.name + '.lock')
    if target.is_symlink() or sidecar.is_symlink():
        raise ValueError('锁文件不能是符号链接')
    key = sidecar.resolve()
    held = vars(_HELD).setdefault('paths', set())
    if key in held:
        yield
        return
    with _GUARD:
        mutex = _PATH_LOCKS.setdefault(key, threading.Lock())
    with mutex:
        sidecar.parent.mkdir(parents=True, exist_ok=True)
        with sidecar.open('a+b') as stream:
            if os.name == 'nt':
                import msvcrt
                # 字节锁可跨过 EOF，写入占位字节会与其他进程的锁冲突。
                stream.seek(0)
                deadline, delay = time.monotonic() + 30, 0.01
                while True:
                    try:
                        msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                        break
                    except OSError as exc:
                        remaining = deadline - time.monotonic()
                        busy = (exc.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK)
                                or getattr(exc, 'winerror', None) in (33, 32))
                        if not busy or remaining <= 0:
                            raise
                        time.sleep(min(remaining, random.uniform(delay / 2, delay)))
                        delay = min(0.5, delay * 2)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
            held.add(key)
            try:
                yield
            finally:
                held.remove(key)
                if os.name == 'nt':
                    with contextlib.suppress(OSError):
                        stream.seek(0)
                        msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
