"""用独立进程和管道固定外部命令的取消时点；并在本进程核对信号状态不被 run() 改变。"""
import os
import selectors
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from engine.audio import _env


PROBE = r'''
import os
import select
import signal
import subprocess
import sys
import tempfile
from engine.audio import _cli, _env

stage, scratch = sys.argv[1:]
child_code = 'print("child-ready", flush=True); print(input())'
command = [sys.executable, '-c', child_code]
child = None
round_no = 0
wake_r, wake_w = os.pipe()
os.set_blocking(wake_r, False)
os.set_blocking(wake_w, False)
prev_wakeup_fd = signal.set_wakeup_fd(wake_w, warn_on_full_buffer=False)
stdin_fd = sys.stdin.fileno()
stdin_buf = bytearray()


def read_control_line():
    while b'\n' not in stdin_buf:
        ready, _, _ = select.select((stdin_fd, wake_r), (), ())
        if wake_r in ready:
            try:
                while os.read(wake_r, 64):
                    pass
            except BlockingIOError:
                pass
        if stdin_fd in ready:
            chunk = os.read(stdin_fd, 64)
            if not chunk:
                return ''
            stdin_buf.extend(chunk)
    nl = stdin_buf.index(b'\n') + 1
    line = bytes(stdin_buf[:nl])
    del stdin_buf[:nl]
    return line.decode()


def checkpoint():
    global round_no
    print('ready', flush=True)
    want = f'go-{round_no}\n'      # 取消可能打断上一次握手：跳过它留下的旧行，恢复逐轮同步
    round_no += 1
    while True:
        line = read_control_line()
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
        if self is child and stage in ('communicate', 'cli-int', 'cli-term'):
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


def seal():
    # 只隔离已返回或已向外抛出之后的取证。
    for s in (signal.SIGTERM, signal.SIGINT):
        signal.signal(s, signal.SIG_IGN)


def main(*_):
    with tempfile.TemporaryDirectory(dir=scratch):
        result = _env.run(command, input='done\n', capture_output=True, text=True)
        assert (result.returncode, result.stdout, result.stderr) == (0, 'done\n', '')
        if not stage.startswith('cli-'):
            os.kill(os.getpid(), signal.SIGUSR1)


subprocess.Popen = ObservedPopen
signal.signal(signal.SIGUSR1, lambda *_: os.write(1, b'unrelated\n'))
try:
    if stage.startswith('cli-'):
        code = _cli.run(main, _cli.ArgumentParser(prog='probe'), argv=['--json'])
        seal()
        assert_reaped()
        raise SystemExit(code)
    _env.exit_on_sigterm()
    try:
        main()
    except SystemExit:
        seal()
        assert_reaped()
        raise
    seal()
finally:
    signal.set_wakeup_fd(prev_wakeup_fd)
    os.close(wake_r)
    os.close(wake_w)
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
                self.assertEqual(code, 143)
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

    def assert_receipts(self, entry, sequence, expected, child=-9):
        read_fd, write_fd = os.pipe()
        probe = Path(__file__).with_name('_cancel_probe.py')
        with os.fdopen(read_fd, 'rb', buffering=0) as events, os.fdopen(write_fd, 'wb') as writer, \
                tempfile.TemporaryDirectory() as scratch, subprocess.Popen(
                    [sys.executable, str(probe), entry, scratch, str(write_fd), *(s for s, _ in sequence)],
                    pass_fds=(write_fd,), start_new_session=True, stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE, stderr=subprocess.PIPE) as parent:
            writer.close()
            started = time.monotonic()
            received, sends = [], []

            def elapsed():
                return round((time.monotonic() - started) * 1000, 1)

            def require(text):
                with selectors.DefaultSelector() as selector:
                    selector.register(events, selectors.EVENT_READ)
                    got = selector.select(4)
                    actual = events.readline().decode().rstrip() if got else '<超时>'
                    received.append((elapsed(), actual))
                    self.assertTrue(got, f'缺少 {text}')
                    self.assertEqual(actual, text, f'缺少 {text}，收到 {actual!r}')

            def diagnose():
                # 只在失败路径输出：回执、发送、子进程终态与负载，供间歇失败取证。
                out = err = b''
                try:
                    out, err = parent.communicate(timeout=10)
                except subprocess.TimeoutExpired:
                    pass
                try:
                    reaped = os.waitpid(parent.pid, os.WNOHANG)
                except ChildProcessError as exc:
                    reaped = f'ECHILD ({exc.errno})'
                print(f'\n--- assert_receipts 诊断：{entry} {[(s, int(g)) for s, g in sequence]} ---', file=sys.stderr)
                print(f'loadavg: {os.getloadavg()}', file=sys.stderr)
                print(f'已收回执（毫秒, 内容）: {received}', file=sys.stderr)
                print(f'实际发送（调用前毫秒, 返回毫秒, 目标 PID, 信号, send_signal 身份）: {sends}', file=sys.stderr)
                print(f'子进程终态: returncode={parent.returncode} waitpid={reaped}', file=sys.stderr)
                print(f'探针 stdout 尾部: {out[-2000:]!r}', file=sys.stderr)
                print(f'探针 stderr:\n{err.decode(errors="replace")}', file=sys.stderr)

            try:
                for n, (stage, sig) in enumerate(sequence, 1):
                    require(f'ready {n} {stage}')
                    before = elapsed()
                    sender = parent.send_signal
                    sender(sig)
                    sends.append((before, elapsed(), parent.pid, int(sig), sender.__qualname__))
                    receiver = 'caller' if entry == 'caller-int' and sig == signal.SIGINT else 'ack'
                    require(f'{receiver} {n} {stage} {sig}')
                    parent.stdin.write(f'{n}\n'.encode())
                    parent.stdin.flush()
                sent = [15, 9] if child == -9 else []
                callbacks = ['second', 'first'] if entry.startswith('cli') or entry == 'caller-int' else []
                require(f'result {expected} {child} {sent} {callbacks}')
                _, err = parent.communicate(timeout=5)
                self.assertEqual(parent.returncode, expected, err)
                if callbacks:
                    self.assertIn(b'callback-marker', err)
                if entry.startswith('cli-hard'):
                    self.assertIn(b'hard-marker', err)
                    self.assertIn(b'SIGTERM', err)
                    self.assertNotIn(b'signal.sigterm', err)
            except AssertionError:
                diagnose()
                raise
            finally:
                if parent.returncode is None:
                    try:
                        os.killpg(parent.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_repeated_cancel_during_cleanup_completes(self):
        self.assert_receipts('audio', [(s, signal.SIGTERM) for s in ('communicate', 'handoff', 'kill', 'wait')], 143)

    def test_repeated_cancel_during_cli_cleanup_completes(self):
        self.assert_receipts('cli', [(s, signal.SIGTERM) for s in ('communicate', 'term', 'callbacks', 'callback')], 143)

    def test_first_managed_signal_survives_handoff_escalation_and_wait(self):
        for first, second, code in ((signal.SIGTERM, signal.SIGINT, 143), (signal.SIGINT, signal.SIGTERM, 130)):
            for stage in ('constructing', 'handoff', 'kill', 'wait'):
                with self.subTest(first=first, stage=stage):
                    self.assert_receipts('audio', [('launched', first), (stage, second)], code)

    def test_communicate_unwind_before_cleanup_and_hard_errors(self):
        self.assert_receipts('audio', [('communicate', signal.SIGTERM), ('unwind', signal.SIGINT)], 143)
        self.assert_receipts('retry-wait', [('communicate', signal.SIGTERM)], 143)
        for entry in ('audio-hard-wait', 'cli-hard-wait', 'audio-hard-kill', 'cli-hard-kill'):
            with self.subTest(entry=entry):
                self.assert_receipts(entry, [('communicate', signal.SIGTERM)], 1)

    def test_caller_int_during_term_callback(self):
        self.assert_receipts('caller-int', [('communicate', signal.SIGTERM), ('callback', signal.SIGINT)], 143)

    def test_creation_failure_and_completed_child(self):
        self.assert_receipts('audio', [('before', signal.SIGTERM)], 143)
        self.assert_receipts('missing', [], 0, None)
        self.assert_receipts('missing-term', [('before', signal.SIGTERM)], 143, None)
        self.assert_receipts('audio', [('completed', signal.SIGTERM)], 143, 0)

    def test_cli_entry_interrupt_codes(self):
        for stage, sig, expected in (('cli-term', signal.SIGTERM, 143), ('cli-int', signal.SIGINT, 130)):
            with self.subTest(stage=stage):
                code, out, err = self.run_probe(stage, sig)
                self.assertEqual(code, expected)
                self.assertIn(b'reaped -15\n', out)


@unittest.skipUnless(hasattr(signal, 'siginterrupt') and hasattr(signal, 'pthread_sigmask'),
                     '需要 POSIX 的 siginterrupt / pthread_sigmask')
class AudioRunSignalState(unittest.TestCase):
    def test_external_handlers_mask_and_child_inheritance(self):
        sig = signal.SIGUSR1
        before = signal.pthread_sigmask(signal.SIG_BLOCK, {sig})
        old_hup = signal.signal(signal.SIGHUP, signal.SIG_IGN)
        mask = before | {sig}
        handlers = {s: signal.getsignal(s) for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP)}
        child = 'import signal; print(int(signal.SIGUSR1 in signal.pthread_sigmask(signal.SIG_BLOCK, set())), int(signal.getsignal(signal.SIGHUP) == signal.SIG_IGN))'
        try:
            result = _env.run([sys.executable, '-c', child], capture_output=True, text=True)
            self.assertEqual((result.returncode, result.stdout), (0, '1 1\n'))
            with self.assertRaises(subprocess.TimeoutExpired):
                _env.run([sys.executable, '-c', 'import signal; signal.pause()'], timeout=0.1)
            self.assertEqual(signal.pthread_sigmask(signal.SIG_BLOCK, set()), mask)
            for s, h in handlers.items():
                self.assertIs(signal.getsignal(s), h)
        finally:
            signal.signal(signal.SIGHUP, old_hup)
            signal.pthread_sigmask(signal.SIG_SETMASK, before)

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
