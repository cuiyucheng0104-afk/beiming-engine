"""用独立进程和管道固定外部命令的取消时点；并在本进程核对信号状态不被 run() 改变。"""
import os
import selectors
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from engine.audio import _env


PROBE = r'''
import os
import signal
import subprocess
import sys
import tempfile
from engine.audio import _cli, _env

stage, scratch = sys.argv[1:]
repeat = stage in ('cleanup', 'cli-cleanup')
child_code = 'print("child-ready", flush=True); print(input())'
if repeat:
    child_code = 'import signal; signal.signal(signal.SIGTERM, signal.SIG_IGN); ' + child_code
command = [sys.executable, '-c', child_code]
child = None
round_no = 0


def checkpoint():
    global round_no
    print('ready', flush=True)
    want = f'go-{round_no}\n'      # 取消可能打断上一次握手：跳过它留下的旧行，恢复逐轮同步
    round_no += 1
    while True:
        line = sys.stdin.readline()
        assert line, '父进程提前退出'
        if line == want:
            return
        assert line.startswith('go-') and int(line[3:]) < int(want[3:]), \
            f'握手乱序：收到 {line!r}，期待 {want!r}'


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
        if self is child and stage in ('communicate', 'cleanup', 'cli-cleanup', 'cli-int', 'cli-term'):
            checkpoint()
        return super().communicate(*args, **kw)


def assert_reaped():
    if child is None:
        print('no child', flush=True)
    else:
        try:
            os.waitpid(child.pid, os.WNOHANG)
        except ChildProcessError:
            print(f'reaped {child.returncode}', flush=True)
        else:
            print('not reaped', flush=True)


kill_tree = _env.kill_tree
send_signal = os.kill
signals_sent = []


def seal():
    # 管理流程的结论已定：之后到达的游离取消信号（共享 CI 上的 pid 复用、组信号误伤等协议外来源）
    # 不再改变退出码——_cli.run 收尾时会恢复原处理器，那个窗口里 SIGTERM 的默认动作会把 143 打成 -15
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, signal.SIG_IGN)


def observe_signal(pid, sig):
    if child is not None and pid == child.pid:
        signals_sent.append(sig)
        if repeat and sig == signal.SIGTERM:
            checkpoint()
    return send_signal(pid, sig)


def short_cleanup(p):
    kill_tree(p, grace=0.1)


def main(*_):
    with tempfile.TemporaryDirectory(dir=scratch):
        if stage == 'cli-cleanup':
            # 清理回调中也要合并后续取消。
            _[1].on_cleanup(checkpoint)
        result = _env.run(command, input='done\n', capture_output=True, text=True)
        assert (result.returncode, result.stdout, result.stderr) == (0, 'done\n', '')
        if not stage.startswith('cli-'):
            os.kill(os.getpid(), signal.SIGUSR1)


subprocess.Popen = ObservedPopen
if repeat:
    _env.kill_tree = short_cleanup
    os.kill = observe_signal
signal.signal(signal.SIGUSR1, lambda *_: os.write(1, b'unrelated\n'))
try:
    if stage.startswith('cli-'):
        code = _cli.run(main, _cli.ArgumentParser(prog='probe'), argv=['--json'])
        seal()
        assert_reaped()
        if repeat:
            print('signals', *map(int, signals_sent), flush=True)
        raise SystemExit(code)
    _env.exit_on_sigterm()
    try:
        main()
    except SystemExit:
        seal()
        assert_reaped()
        if repeat:
            print('signals', *map(int, signals_sent), flush=True)
        raise
    seal()
finally:
    if child is not None and child.returncode is None:
        with child:
            child.kill()
'''


@unittest.skipUnless(hasattr(signal, 'SIGUSR1'), '需要 POSIX 信号与管道')
class AudioRunSignals(unittest.TestCase):
    def run_probe(self, stage, sig, rounds=1):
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
                for r in range(rounds):
                    self.assertEqual(read_event(parent.stdout), b'ready\n')
                    if sig is not None:
                        parent.send_signal(sig)
                    if sig == signal.SIGUSR1:
                        self.assertEqual(read_event(parent.stdout), b'unrelated\n')
                    parent.stdin.write(f'go-{r}\n'.encode())
                    parent.stdin.flush()
                out, err = parent.communicate(timeout=10)
                self.assertEqual(list(Path(scratch).iterdir()), [])
                return parent.returncode, out, err
            finally:
                if parent.poll() is None:
                    parent.kill()

    def test_sigterm_during_launch_and_communication(self):
        for stage in ('before_spawn', 'after_spawn', 'communicate'):
            with self.subTest(stage=stage):
                code, out, err = self.run_probe(stage, signal.SIGTERM)
                self.assertEqual(err, b'')
                if stage == 'before_spawn' and out == b'no child\n':
                    continue
                self.assertEqual((code, out), (143, b'reaped -15\n'))

    def test_legacy_interrupt_codes_during_launch(self):
        for sig, expected in ((signal.SIGINT, 130), (signal.SIGHUP, 143)):
            with self.subTest(signal=sig):
                self.assertEqual(self.run_probe('after_spawn', sig), (expected, b'reaped -15\n', b''))

    def test_normal_completion(self):
        self.assertEqual(self.run_probe('after_spawn', None), (0, b'unrelated\n', b''))

    def test_unrelated_signal_runs_during_launch_and_afterward(self):
        self.assertEqual(self.run_probe('after_spawn', signal.SIGUSR1), (0, b'unrelated\n', b''))

    def test_repeated_cancel_during_cleanup_completes(self):
        code, out, err = self.run_probe('cleanup', signal.SIGTERM, rounds=2)
        self.assertEqual((code, out, err), (143, b'reaped -9\nsignals 15 9\n', b''))

    def test_repeated_cancel_during_cli_cleanup_completes(self):
        code, out, err = self.run_probe('cli-cleanup', signal.SIGTERM, rounds=3)
        ctx = f'探针输出：out={out!r} err={err!r}'      # 偶发失败时在 CI 日志里保留现场
        self.assertEqual(code, 143, ctx)
        self.assertIn(b'reaped -9\nsignals 15 9\n', out, ctx)
        self.assertIn(b'signal.sigterm', err, ctx)

    def test_cli_entry_interrupt_codes(self):
        for stage, sig, expected in (('cli-term', signal.SIGTERM, 143), ('cli-int', signal.SIGINT, 130)):
            with self.subTest(stage=stage):
                code, out, err = self.run_probe(stage, sig)
                self.assertEqual(code, expected)
                self.assertIn(b'reaped -15\n', out)


@unittest.skipUnless(hasattr(signal, 'siginterrupt') and hasattr(signal, 'pthread_sigmask'),
                     '需要 POSIX 的 siginterrupt / pthread_sigmask')
class AudioRunSignalState(unittest.TestCase):
    def test_handlers_mask_and_restart_behavior_survive_run(self):
        """run() 不触碰调用者的信号状态：处理器对象、siginterrupt(False) 的重启行为、屏蔽字在返回后原样。"""
        import ctypes
        import threading
        import time

        libc = ctypes.CDLL(None, use_errno=True)
        buf = ctypes.create_string_buffer(64)

        def restart_works(sig):
            r, w = os.pipe()
            try:
                def sender():
                    time.sleep(0.15)
                    os.kill(os.getpid(), sig)
                    time.sleep(0.35)
                    os.write(w, b'x')
                t = threading.Thread(target=sender)
                t.start()
                ctypes.set_errno(0)
                n = libc.read(r, buf, 64)
                t.join()
                return n == 1
            finally:
                os.close(r)
                os.close(w)

        def h(_s, _f):
            pass

        old_term, old_hup = signal.getsignal(signal.SIGTERM), signal.getsignal(signal.SIGHUP)
        signal.signal(signal.SIGTERM, h)          # 第三方可调用处理器：保留对象与语义
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
        signal.siginterrupt(signal.SIGTERM, False)
        mask_before = signal.pthread_sigmask(signal.SIG_BLOCK, set())
        try:
            self.assertIs(signal.getsignal(signal.SIGINT), signal.default_int_handler)
            self.assertTrue(restart_works(signal.SIGTERM), '前置：siginterrupt(False) 应让阻塞 read 重启')

            _env.run([sys.executable, '-c', 'pass'])
            self.assertIs(signal.getsignal(signal.SIGTERM), h)
            self.assertIs(signal.getsignal(signal.SIGHUP), signal.SIG_IGN)
            self.assertIs(signal.getsignal(signal.SIGINT), signal.default_int_handler)
            self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), mask_before)
            self.assertTrue(restart_works(signal.SIGTERM), '正常返回后重启行为应与调用前一致')

            with self.assertRaises(subprocess.TimeoutExpired):
                _env.run([sys.executable, '-c', 'import time; time.sleep(30)'], timeout=0.2)
            self.assertIs(signal.getsignal(signal.SIGTERM), h)
            self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), mask_before)
            self.assertTrue(restart_works(signal.SIGTERM), '异常返回后重启行为应与调用前一致')
        finally:
            signal.signal(signal.SIGTERM, old_term)
            signal.siginterrupt(signal.SIGTERM, True)
            signal.signal(signal.SIGHUP, old_hup)

    def test_run_from_non_main_thread(self):
        """非主线程：不碰任何信号接口，正常与取消路径都不报 ValueError。"""
        import threading

        errors = []

        def worker():
            try:
                r = _env.run([sys.executable, '-c', 'pass'])
                if r.returncode != 0:
                    errors.append(f'退出码 {r.returncode}')
            except BaseException as e:
                errors.append(repr(e))

        t = threading.Thread(target=worker)
        t.start()
        t.join(timeout=10)
        self.assertFalse(t.is_alive(), '非主线程的 run() 卡住')
        self.assertEqual(errors, [])
