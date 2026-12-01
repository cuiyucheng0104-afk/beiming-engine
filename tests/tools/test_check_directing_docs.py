import importlib.util
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools' / 'check_directing_docs.py'
spec = importlib.util.spec_from_file_location('check_directing_docs', SCRIPT)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def run_cli(*args):
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding='utf-8',
    )


class CheckDirectingDocsTests(unittest.TestCase):
    def test_help_prints_usage_and_exits_zero(self):
        for flag in ('-h', '--help'):
            with self.subTest(flag=flag):
                r = run_cli(flag)
                self.assertEqual(r.returncode, 0, r.stderr)
                self.assertIn('用法', r.stdout)
                self.assertNotIn('问题数', r.stdout)

    def test_nonexistent_or_file_path_exits_two(self):
        with tempfile.TemporaryDirectory(prefix='directing-docs-test-') as tmp:
            base = Path(tmp)
            missing = base / 'does-not-exist'
            r = run_cli(str(missing))
            self.assertEqual(r.returncode, 2, f'stdout={r.stdout!r} stderr={r.stderr!r}')
            self.assertTrue(r.stderr.strip())

            single_file = base / 'doc.md'
            single_file.write_text('# 正常\n', encoding='utf-8')
            r_file = run_cli(str(single_file))
            self.assertEqual(r_file.returncode, 2, f'stdout={r_file.stdout!r} stderr={r_file.stderr!r}')
            self.assertTrue(r_file.stderr.strip())

            with self.assertRaises(OSError):
                mod.scan(missing)
            with self.assertRaises(OSError):
                mod.scan(single_file)

    def test_unknown_option_and_extra_arguments_exit_two(self):
        with tempfile.TemporaryDirectory(prefix='directing-docs-test-') as tmp:
            for argv in (('--no-such-option',), ('-x',), ('--self-test', tmp), (tmp, tmp)):
                with self.subTest(argv=argv):
                    r = run_cli(*argv)
                    self.assertEqual(r.returncode, 2, f'stdout={r.stdout!r} stderr={r.stderr!r}')
                    self.assertTrue(r.stderr.strip())

    def test_valid_directory_and_self_test(self):
        self.assertEqual(run_cli('--self-test').returncode, 0)
        with tempfile.TemporaryDirectory(prefix='directing-docs-test-') as tmp:
            base = Path(tmp)
            (base / 'clean.md').write_text('# 规范\n一切正常。\n', encoding='utf-8')
            ok = run_cli(str(base))
            self.assertEqual(ok.returncode, 0, ok.stderr)
            self.assertIn('问题数 0', ok.stdout)

            (base / 'bad.md').write_text('# 正文\n用 UTS 做测试\n', encoding='utf-8')
            bad = run_cli(str(base))
            self.assertEqual(bad.returncode, 1, bad.stderr)
            self.assertIn('问题数 1', bad.stdout)


if __name__ == '__main__':
    unittest.main()
