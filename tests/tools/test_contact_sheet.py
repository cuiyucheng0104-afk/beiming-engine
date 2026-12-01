import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools' / 'contact_sheet.py'
spec = importlib.util.spec_from_file_location('contact_sheet', SCRIPT)
cs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cs)

try:
    from PIL import Image, ImageDraw, ImageFont
    HAS_PIL = True
except ImportError:
    HAS_PIL = False


@unittest.skipUnless(HAS_PIL, '缺少 Pillow')
class ContactSheetFontsTests(unittest.TestCase):
    def test_covers_caches_missing_glyph_per_font_size(self):
        fonts = cs.Fonts(Image, ImageDraw, ImageFont)
        fonts.paths = []

        self.assertIsNone(fonts.pick(30, '中文标题'))
        self.assertIsNone(fonts.pick(15, '工作版出片 · 档位 · 帧 · 秒'))
        self.assertIsNotNone(fonts.pick(15, 'BUILD · 24 fps'))

        fonts_rev = cs.Fonts(Image, ImageDraw, ImageFont)
        fonts_rev.paths = []
        self.assertIsNone(fonts_rev.pick(15, '工作版出片'))
        self.assertIsNone(fonts_rev.pick(30, '中文标题'))

        f30 = ImageFont.load_default(size=30)
        f15 = ImageFont.load_default(size=15)
        fonts_direct = cs.Fonts(Image, ImageDraw, ImageFont)
        self.assertFalse(fonts_direct.covers('<default>', f30, '标题'))
        self.assertFalse(fonts_direct.covers('<default>', f15, '帧数'))
        self.assertTrue(fonts_direct.covers('<default>', f15, 'ABC123'))

    def test_manifest_sheet_falls_back_to_english_without_cjk_font(self):
        with tempfile.TemporaryDirectory(prefix='contact-sheet-test-') as tmp:
            tmp_dir = Path(tmp)
            frame = tmp_dir / 'f0000.png'
            Image.new('RGB', (64, 36), (40, 80, 120)).save(frame)
            out_jpg = tmp_dir / 'contact.jpg'
            manifest = {
                'title': '测试中文标题',
                'film': 'demo-film',
                'run': 'run-01',
                'profile': 'web-1080p24',
                'kind': 'build',
                'final': False,
                'width': 64,
                'height': 36,
                'fps': 24,
                'frames': 24,
                'shots': [{'id': 'S1', 'in': 0, 'out': 24}],
                'cuts': [],
                'tiles': [{'file': str(frame), 'frame': 0, 'shot': 'S1', 'cut': False}],
                'strips': [],
                'truncatedStrips': 0,
            }
            drawn = []
            orig_text = ImageDraw.ImageDraw.text

            def record_text(draw_self, xy, text, *args, **kwargs):
                if getattr(draw_self, 'mode', None) == 'RGB':
                    drawn.append(str(text))
                return orig_text(draw_self, xy, text, *args, **kwargs)

            env = {k: v for k, v in os.environ.items() if k != 'BEIMING_CJK_FONT'}
            with mock.patch.dict(os.environ, env, clear=True), \
                    mock.patch.object(cs, 'FONT_CANDIDATES', []), \
                    mock.patch.object(ImageDraw.ImageDraw, 'text', record_text):
                size = cs.manifest_sheet(out_jpg, manifest, 120)

            self.assertTrue(out_jpg.is_file())
            self.assertGreater(size[0], 0)
            self.assertGreater(size[1], 0)
            joined = '\n'.join(drawn)
            self.assertIn('demo-film', joined)
            self.assertIn('BUILD', joined)
            self.assertNotIn('测试中文标题', joined)
            self.assertNotIn('工作版出片', joined)


if __name__ == '__main__':
    unittest.main()
