"""由 test_audio_env 在自有子进程运行。控制行与回执走专用管道，和 CLI 输出分开。"""
import errno
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from engine.audio import _cli, _env  # noqa: E402


entry, scratch, channel, *stages = sys.argv[1:]
channel = int(channel)
sequence = 0
phase = None
child = None
sent = []
callbacks = []
life_r, life_w = os.pipe()


def event(text):
    os.write(channel, (text + '\n').encode())


def checkpoint(name):
    global sequence, phase
    if sequence >= len(stages) or stages[sequence] != name:
        return
    sequence += 1
    phase = f'{sequence} {name}'
    event('ready ' + phase)
    while True:
        line = sys.stdin.readline()
        assert line, '控制管道提前关闭'
        token = int(line)
        if token == sequence:
            return
        assert token < sequence, (token, sequence)


original_handler = _cli._lib.CancelHandler.__call__


def received(handler, sig, frame):
    delivered = frame is sys._getframe(1)
    try:
        return original_handler(handler, sig, frame)
    finally:
        if delivered:  # 解释器送达并执行完处理器。手动调用或重放不产生回执。
            event(f'ack {phase} {sig}')


_cli._lib.CancelHandler.__call__ = received
if entry == 'caller-int':
    signal.signal(signal.SIGINT, lambda sig, frame: event(f'caller {phase} {sig}'))

# 后代独占寿命管道的写端。EOF 表示它已退出，连僵尸也不会留下写端。
child_program = '''
import os, signal, subprocess, sys
fd = int(sys.argv[1])
signal.signal(signal.SIGTERM, signal.SIG_IGN)
signal.alarm(30)
leaf = subprocess.Popen([sys.executable, '-c', 'import signal; signal.alarm(30); print("leaf", flush=True); signal.pause()'],
                        pass_fds=(fd,), stdout=subprocess.PIPE, text=True)
os.close(fd)
assert leaf.stdout.readline() == 'leaf\\n'
print('child-ready', flush=True)
signal.pause()
'''
normal = 'completed' in stages
missing = entry in ('missing', 'missing-term')
cmd = ([str(Path(scratch) / 'missing')] if missing else
       [sys.executable, '-c', 'print("child-ready", flush=True)' if normal else child_program, str(life_w)])


class ObservedPopen(subprocess.Popen):
    def __init__(self, command, **kw):
        global child
        if command == cmd:
            checkpoint('before')
        super().__init__(command, **kw)
        if command == cmd:
            child = self
            assert self.stdout.readline() == 'child-ready\n'
            checkpoint('launched')
            checkpoint('constructing')

    def communicate(self, *args, **kw):
        if self is child:
            checkpoint('communicate')
        result = super().communicate(*args, **kw)
        if self is child:
            checkpoint('completed')
        return result

    def wait(self, *args, **kw):
        if self is child:
            checkpoint('wait')
            if entry == 'retry-wait' and not getattr(self, 'interrupted', False):
                self.interrupted = True
                raise InterruptedError(errno.EINTR, 'retry-marker')
        status = super().wait(*args, **kw)
        if self is child and entry.endswith('hard-wait'):
            raise OSError(errno.EIO, 'hard-marker')
        return status


real_kill = os.kill
real_tree = _env.kill_tree


def observed_kill(pid, sig):
    if child and pid == child.pid and sig:
        sent.append(int(sig))
        checkpoint('term' if sig == signal.SIGTERM else 'kill')
        if entry.endswith('hard-kill') and sig == signal.SIGTERM:
            raise PermissionError(errno.EPERM, 'hard-marker')
    return real_kill(pid, sig)


def observed_tree(p):
    checkpoint('handoff')
    real_tree(p, grace=0.12)


def callback(name):
    callbacks.append(name)
    if name == 'second':
        checkpoint('callback')
        raise ValueError('callback-marker')


def main(args=None, ctx=None):
    if ctx:
        ctx.on_cleanup(lambda: callback('first'))
        ctx.on_cleanup(lambda: callback('second'))
    with tempfile.TemporaryDirectory(dir=scratch):
        _env.run(cmd, pass_fds=(life_w,), capture_output=True, text=True)


real_callbacks = _cli._lib._Context.run_cleanups


def observed_callbacks(ctx):
    checkpoint('callbacks')
    return real_callbacks(ctx)


subprocess.Popen = ObservedPopen
os.kill = observed_kill
_env.kill_tree = observed_tree
_cli._lib._Context.run_cleanups = observed_callbacks
def unwind(frame, event_name, arg):
    if event_name == 'exception' and frame.f_code is _env.run.__code__ and isinstance(arg[1], (SystemExit, _cli._lib._Terminated)):
        checkpoint('unwind')
    return unwind


if 'unwind' in stages:
    sys.settrace(unwind)
try:
    if entry.startswith('cli') or entry == 'caller-int':
        code = _cli.run(main, _cli.ArgumentParser(prog='probe'), argv=['--json'])
    else:
        _env.exit_on_sigterm()
        try:
            main()
            code = 0
        except SystemExit as exc:
            code = exc.code
        except _cli._lib.CleanupError as exc:
            assert entry.startswith('audio-hard') and exc.signum == signal.SIGTERM, exc
            assert isinstance(exc.__cause__, OSError) and 'hard-marker' in str(exc.__cause__), exc
            code = 1
        except FileNotFoundError as exc:
            assert entry == 'missing' and exc.errno == errno.ENOENT
            code = 0
    # 调用已经返回，此后只取证。父端已收到各轮收件回执。
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, signal.SIG_IGN)
    os.close(life_w)
    os.set_blocking(life_r, False)
    assert os.read(life_r, 1) == b'', '后代仍持有寿命管道'
    try:
        status = os.waitpid(-1 if child is None else child.pid, os.WNOHANG)
    except ChildProcessError as exc:
        assert exc.errno == errno.ECHILD
    else:
        raise AssertionError(f'未在受管期回收 {status}')
    assert not list(Path(scratch).iterdir())
    event(f'result {code} {child.returncode if child else None} {sent} {callbacks}')
    sys.exit(code)
finally:
    os.close(life_r)
