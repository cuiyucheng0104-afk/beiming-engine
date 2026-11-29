"""公共 casebook 入口、安装回滚与原生系统调用策略。这些探针只向自己的进程发信号。"""
import errno
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path


CASEBOOK = '''
import contextlib, io, os, runpy, signal, sys
mode = sys.argv[1]
calls = []
def handler(signum, frame):
    calls.append(signum)
    if mode == 'raise':
        raise SystemExit(73)
if mode in ('return', 'raise'):
    signal.signal(signal.SIGINT, handler)
elif mode == 'ignore':
    signal.signal(signal.SIGINT, signal.SIG_IGN)
elif mode == 'dfl':
    signal.signal(signal.SIGINT, signal.SIG_DFL)
elif mode == 'native':
    assert signal.getsignal(signal.SIGTERM) is None
    assert signal.getsignal(signal.SIGINT) is None
before = signal.getsignal(signal.SIGINT)
def at_main(frame, event, arg):
    if event == 'call' and frame.f_code.co_name == 'main' and frame.f_code.co_filename.endswith('casebook.py'):
        sys.setprofile(None)
        os.kill(os.getpid(), signal.SIGINT)
        if mode == 'native':
            os.kill(os.getpid(), signal.SIGTERM)
sys.setprofile(at_main)
sys.argv = ['tools/casebook.py', 'list']
try:
    with contextlib.redirect_stdout(io.StringIO()):
        runpy.run_path(sys.argv[0], run_name='__main__')
except SystemExit as exc:
    assert signal.getsignal(signal.SIGINT) is before
    if mode == 'native':
        os.kill(os.getpid(), signal.SIGTERM)
    print('INT', len(calls))
    raise
'''


@unittest.skipUnless(os.name == 'posix', '需要 POSIX 信号')
class PublicCliSignals(unittest.TestCase):
    def test_constructor_error_survives_pending_term_with_caller_owned_int(self):
        program = '''
            import errno, io, json, os, signal, sys
            from engine.audio import _cli, _env
            mode, missing = sys.argv[1:]
            marker = FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), missing)
            if mode == 'exit': marker = SystemExit(73)
            if mode == 'runtime': marker = RuntimeError('caller-marker')
            calls, errors, cleanups = [], [], []
            def caller(sig, frame):
                calls.append(sig)
                if mode in ('caller', 'exit', 'runtime'):
                    raise marker
            def audit(event, args):
                if event == 'subprocess.Popen' and args[0] == missing:
                    os.kill(os.getpid(), signal.SIGTERM)
                    if mode != 'term-only':
                        os.kill(os.getpid(), signal.SIGINT)
            signal.signal(signal.SIGINT, caller)
            sys.addaudithook(audit)
            def main(args, ctx):
                ctx.on_cleanup(lambda: cleanups.append(1))
                ctx.on_cleanup(lambda: cleanups.append(2))
                try:
                    _env.run([missing])
                except BaseException as exc:
                    errors.append(exc)
                    raise
            out = io.StringIO()
            try:
                code = _cli.run(main, _cli.ArgumentParser(prog='probe'), ['--json'], stdout=out)
            except SystemExit as exc:
                assert mode == 'exit' and exc is marker and exc.code == 73
            else:
                assert code == 1 and json.loads(out.getvalue())['error']['code'] == 'failure.internal'
            assert cleanups == [2, 1] and calls == ([] if mode == 'term-only' else [signal.SIGINT])
            assert len(errors) == 1
            if mode in ('real', 'term-only'):
                assert isinstance(errors[0], FileNotFoundError) and errors[0].errno == errno.ENOENT
                assert errors[0].filename == missing
            else:
                assert errors[0] is marker
        '''
        with tempfile.TemporaryDirectory() as td:
            for mode in ('real', 'caller', 'exit', 'runtime', 'term-only'):
                with self.subTest(mode=mode):
                    p = subprocess.run([sys.executable, '-c', textwrap.dedent(program), mode, str(Path(td, 'missing'))],
                                       capture_output=True, timeout=10)
                    self.assertEqual(p.returncode, 0, p.stderr)

    def test_real_casebook_caller_int(self):
        for mode, code, count in [('default', 130, 0), ('return', 0, 1), ('raise', 73, 1),
                                  ('ignore', 0, 0), ('dfl', -signal.SIGINT, None)]:
            with self.subTest(mode=mode):
                p = subprocess.run([sys.executable, '-c', CASEBOOK, mode], capture_output=True, timeout=10)
                self.assertEqual(p.returncode, code, p.stderr)
                if count is not None:
                    self.assertEqual(p.stdout, f'INT {count}\n'.encode())

    @unittest.skipUnless(sys.platform == 'linux' and shutil.which('cc'), '需要 Linux 动态链接器和 cc')
    def test_real_casebook_native_handlers_before_python_initialization(self):
        source = '''
            #include <signal.h>
            #include <unistd.h>
            static void receive(int sig) {
                const char c = sig == SIGTERM ? 'T' : 'I';
                (void)write(1, &c, 1);
            }
            __attribute__((constructor)) static void install(void) {
                signal(SIGINT, receive);
                signal(SIGTERM, receive);
            }
        '''
        with tempfile.TemporaryDirectory() as td:
            path = Path(td, 'caller.so')
            subprocess.run(['cc', '-shared', '-fPIC', '-x', 'c', '-', '-o', str(path)],
                           input=source, text=True, check=True, timeout=20)
            p = subprocess.run([sys.executable, '-c', CASEBOOK, 'native'], env={**os.environ, 'LD_PRELOAD': str(path)},
                               capture_output=True, timeout=10)
            self.assertEqual((p.returncode, p.stdout), (0, b'ITTINT 0\n'), p.stderr)

    @unittest.skipUnless(sys.platform == 'linux' and os.uname().machine == 'x86_64', '需要 x86_64 Linux rt_sigaction ABI')
    def test_kernel_action_roundtrip_including_inherited_default(self):
        program = '''
            import ctypes, signal
            from engine.audio import _cli
            libc = ctypes.CDLL(None)
            def kernel_action():
                action = (ctypes.c_ulong * 4)()
                assert libc.syscall(13, signal.SIGTERM, None, ctypes.byref(action), 8) == 0
                return tuple(action)
            for handler in (None, lambda *_: None, signal.SIG_IGN):
                if handler is not None:
                    signal.signal(signal.SIGTERM, handler)
                    signal.siginterrupt(signal.SIGTERM, False)
                before = kernel_action()
                assert _cli.run(lambda *_: None, _cli.ArgumentParser(prog='probe'), []) == 0
                assert kernel_action() == before, (before, kernel_action())
        '''
        p = subprocess.run([sys.executable, '-c', textwrap.dedent(program)], capture_output=True, timeout=10)
        self.assertEqual(p.returncode, 0, p.stderr)

    def test_install_rollback_nested_scopes_and_restore_failure(self):
        program = '''
            import io, signal, os
            from unittest.mock import patch
            from engine.audio import _env, _cli
            lib = _cli._lib
            sigs = [signal.SIGTERM, signal.SIGINT, signal.SIGHUP]
            old = {s: signal.getsignal(s) for s in sigs}
            real = signal.signal
            writes = []
            def fail_third(sig, h):
                if sig == signal.SIGHUP:
                    raise OSError('install-marker')
                writes.append(sig)
                return real(sig, h)
            try:
                with patch.object(signal, 'signal', fail_third):
                    _env.exit_on_sigterm()
            except OSError as exc:
                assert str(exc) == 'install-marker'
            else:
                raise AssertionError('安装错误消失')
            assert writes == [*sigs[:2], *reversed(sigs[:2])], writes
            assert all(signal.getsignal(s) is h for s, h in old.items())
            def cancel_after_install(sig, h):
                prior = real(sig, h)
                if sig == signal.SIGTERM and isinstance(h, lib.CancelHandler):
                    os.kill(os.getpid(), sig)
                return prior
            with patch.object(signal, 'signal', cancel_after_install):
                try:
                    _env.exit_on_sigterm()
                except SystemExit as exc:
                    assert exc.code == 143
                else:
                    raise AssertionError('安装期间的 TERM 消失')
            assert all(signal.getsignal(s) is h for s, h in old.items())
            parser = lib.ArgumentParser(prog='probe')
            def term(*args):
                os.kill(os.getpid(), signal.SIGTERM)
            def outer(*args):
                before = signal.getsignal(signal.SIGTERM)
                assert lib.run(term, parser, []) == 143
                assert signal.getsignal(signal.SIGTERM) is before
                term()
            assert lib.run(outer, parser, []) == 143
            assert signal.getsignal(signal.SIGTERM) is old[signal.SIGTERM]
            def fail_restore():
                raise OSError('restore-marker')
            err = io.StringIO()
            with patch.object(lib, '_native_restore', return_value=fail_restore):
                assert lib.run(term, parser, [], stderr=err) == 1
            assert 'SIGTERM' in err.getvalue() and 'restore-marker' in err.getvalue(), err.getvalue()
            def terminate(sig):
                raise SystemExit(143)
            handler = lib.CancelHandler(terminate)
            with patch.object(lib, '_native_restore', return_value=fail_restore):
                try:
                    with handler.installed([signal.SIGTERM]):
                        term()
                except lib.CleanupError as exc:
                    assert exc.signum == signal.SIGTERM and str(exc.error) == 'restore-marker'
                else:
                    raise AssertionError('库丢失恢复错误')
        '''
        p = subprocess.run([sys.executable, '-c', textwrap.dedent(program)], capture_output=True, timeout=10)
        self.assertEqual(p.returncode, 0, p.stderr)


# 只在内核能指出目标已进入 pipe_read 的平台验证 EINTR；写端等底层信号回执再供给数据。
@unittest.skipUnless(sys.platform == 'linux' and Path('/proc/thread-self/syscall').exists(), '需要 Linux /proc')
class RestartPolicy(unittest.TestCase):
    def test_libc_read_after_casebook_and_audio_run(self):
        import selectors
        import time

        program = '''
            import contextlib, ctypes, io, os, runpy, signal, subprocess, sys
            from engine.audio import _env
            stage, sig, data, ack, interrupt = sys.argv[1:]
            sig, data, ack, interrupt = map(int, (sig, data, ack, interrupt))
            calls = []
            def caller(s, frame): calls.append(s)
            signal.signal(sig, caller)
            signal.siginterrupt(sig, interrupt)
            os.set_blocking(ack, False)
            signal.set_wakeup_fd(ack)
            def read_once():
                assert signal.getsignal(sig) is caller
                libc = ctypes.CDLL(None, use_errno=True)
                buf = ctypes.create_string_buffer(1)
                print('read', file=sys.__stdout__, flush=True)
                ctypes.set_errno(0)
                n = libc.read(data, buf, 1)
                print(n, ctypes.get_errno(), len(calls), file=sys.__stdout__, flush=True)

            def at_main(frame, event, arg):
                if event == 'call' and frame.f_code.co_name == 'main' and frame.f_code.co_filename.endswith('casebook.py'):
                    sys.setprofile(None)
                    read_once()
            if stage == 'active':
                sys.setprofile(at_main)
            if stage in ('active', 'casebook'):
                sys.argv = ['tools/casebook.py', 'list']
                try:
                    with contextlib.redirect_stdout(io.StringIO()):
                        runpy.run_path(sys.argv[0], run_name='__main__')
                except SystemExit as exc:
                    assert exc.code == 0
            elif stage == 'normal':
                _env.run([sys.executable, '-c', 'pass'])
            elif stage == 'timeout':
                try: _env.run([sys.executable, '-c', 'import signal; signal.pause()'], timeout=0.1)
                except subprocess.TimeoutExpired: pass
                else: raise AssertionError('缺少超时')
            if stage != 'active':
                read_once()
        '''
        for stage in ('baseline', 'active', 'casebook', 'normal', 'timeout'):
            signals = (signal.SIGINT,) if stage == 'active' else (signal.SIGTERM, signal.SIGINT)
            for sig in signals:
                for interrupt in (0, 1):
                    with self.subTest(stage=stage, sig=sig, interrupt=interrupt):
                        r, w = os.pipe()
                        ack_r, ack_w = os.pipe()
                        with os.fdopen(r, 'rb'), os.fdopen(w, 'wb'), os.fdopen(ack_r, 'rb'), os.fdopen(ack_w, 'wb'), \
                                subprocess.Popen([sys.executable, '-c', textwrap.dedent(program), stage, str(sig),
                                                  str(r), str(ack_w), str(interrupt)], pass_fds=(r, ack_w),
                                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE) as p:
                            try:
                                with selectors.DefaultSelector() as selector:
                                    selector.register(p.stdout, selectors.EVENT_READ)
                                    self.assertTrue(selector.select(5))
                                    self.assertEqual(p.stdout.readline(), b'read\n')
                                    deadline = time.monotonic() + 4
                                    while time.monotonic() < deadline:
                                        fields = Path(f'/proc/{p.pid}/syscall').read_text().split()
                                        if len(fields) > 1 and int(fields[1], 16) == r and 'pipe_read' in Path(f'/proc/{p.pid}/wchan').read_text():
                                            break
                                    else:
                                        self.fail('内核未确认探针阻塞在指定管道')
                                    p.send_signal(sig)
                                    selector.unregister(p.stdout)
                                    selector.register(ack_r, selectors.EVENT_READ)
                                    self.assertTrue(selector.select(4), '缺少底层处理器回执')
                                    self.assertEqual(os.read(ack_r, 1), bytes([sig]))
                                    os.write(w, b'x')
                                out, err = p.communicate(timeout=4)
                                self.assertEqual((p.returncode, out), (0, f'{-1 if interrupt else 1} {errno.EINTR if interrupt else 0} 1\n'.encode()), err)
                            finally:
                                if p.poll() is None:
                                    p.kill()
