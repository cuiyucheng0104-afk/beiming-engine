"""用独立进程和管道固定外部命令的取消时点。"""
import selectors
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


PROBE = r'''
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

from engine.audio import _env

stage, scratch = sys.argv[1:]
command = [sys.executable, '-c', 'print("child-ready", flush=True); print(input())']
child = None


def checkpoint():
    print('ready', flush=True)
    assert sys.stdin.readline() == 'continue\n'


class ObservedPopen(subprocess.Popen):
    def __init__(self, cmd, **kw):
        global child
        if cmd == command and stage == 'before_spawn':
            checkpoint()
        super().__init__(cmd, **kw)
        if cmd == command:
            child = self
            assert self.stdout.readline() == 'child-ready\n'
            if stage == 'after_spawn':
                checkpoint()

    def communicate(self, *args, **kw):
        if self is child and stage == 'communicate':
            checkpoint()
        return super().communicate(*args, **kw)


subprocess.Popen = ObservedPopen
_env.exit_on_sigterm()
signal.signal(signal.SIGUSR1, lambda *_: os.write(1, b'unrelated\n'))
try:
    with tempfile.TemporaryDirectory(dir=scratch):
        result = _env.run(command, input='done\n', capture_output=True, text=True)
    assert (result.returncode, result.stdout, result.stderr) == (0, 'done\n', '')
    os.kill(os.getpid(), signal.SIGUSR1)
except SystemExit:
    if child is None:
        print('no child', flush=True)
    else:
        try:
            os.waitpid(child.pid, os.WNOHANG)
        except ChildProcessError:
            print(f'reaped {child.returncode}', flush=True)
        else:
            print('not reaped', flush=True)
    raise
finally:
    if child is not None and child.returncode is None:
        with child:
            child.kill()
'''


@unittest.skipUnless(hasattr(signal, 'SIGUSR1'), '需要 POSIX 信号与管道')
class AudioRunSignals(unittest.TestCase):
    def run_probe(self, stage, sig):
        def read_event(pipe):
            with selectors.DefaultSelector() as selector:
                selector.register(pipe, selectors.EVENT_READ)
                self.assertTrue(selector.select(timeout=10), '等待握手超时')
                return pipe.readline()

        with tempfile.TemporaryDirectory() as scratch, subprocess.Popen(
            [sys.executable, '-c', PROBE, stage, scratch],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            start_new_session=True,
        ) as parent:
            try:
                self.assertEqual(read_event(parent.stdout), b'ready\n')
                if sig is not None:
                    parent.send_signal(sig)
                if sig == signal.SIGUSR1:
                    self.assertEqual(read_event(parent.stdout), b'unrelated\n')
                out, err = parent.communicate(b'continue\n', timeout=10)
                self.assertEqual(err, b'')
                self.assertEqual(list(Path(scratch).iterdir()), [])
                return parent.returncode, out
            finally:
                if parent.poll() is None:
                    parent.kill()

    def test_sigterm_during_launch_and_communication(self):
        for stage in ('before_spawn', 'after_spawn', 'communicate'):
            with self.subTest(stage=stage):
                code, out = self.run_probe(stage, signal.SIGTERM)
                self.assertEqual(code, 143)
                if stage == 'before_spawn' and out == b'no child\n':
                    continue
                self.assertEqual(out, b'reaped -15\n')

    def test_legacy_interrupt_codes_during_launch(self):
        for sig, expected in ((signal.SIGINT, 130), (signal.SIGHUP, 143)):
            with self.subTest(signal=sig):
                self.assertEqual(self.run_probe('after_spawn', sig), (expected, b'reaped -15\n'))

    def test_normal_completion(self):
        self.assertEqual(self.run_probe('after_spawn', None), (0, b'unrelated\n'))

    def test_unrelated_signal_runs_during_launch_and_afterward(self):
        self.assertEqual(self.run_probe('after_spawn', signal.SIGUSR1), (0, b'unrelated\n'))
