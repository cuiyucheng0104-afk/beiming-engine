"""作品站构建器（tools/build-showcase.py）数据校验与文档一致性测试。"""
# SPDX-License-Identifier: MIT
# SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'tools' / 'build-showcase.py'
CONTRACT = ROOT / 'site' / 'CONTRACT.md'


def _load_builder():
    spec = importlib.util.spec_from_file_location('build_showcase_mod', SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


BUILDER = _load_builder()

FAMILIES = [
    {'key': 'paint', 'title': '手绘与水墨'},
    {'key': 'paper', 'title': '纸艺与透光'},
    {'key': 'print', 'title': '版画与印刷'},
    {'key': 'graphic', 'title': '平面与信息图'},
    {'key': 'toon', 'title': '卡通与默片'},
    {'key': 'screen', 'title': '游戏与界面'},
]


def _build_fixture(
    root: Path,
    *,
    include_catalog_keynote: bool = False,
    include_keynote_in_meta: bool = False,
    wonder_films: list[dict] | None = None,
    missing_posters: set[str] | None = None,
) -> tuple[Path, Path]:
    """在临时目录中构造最小可用的 catalog.json、site/data 与海报夹具。"""
    cases_dir = root / 'cases'
    (cases_dir / 'previews').mkdir(parents=True, exist_ok=True)
    site_dir = root / 'site'
    posters_dir = site_dir / 'data' / 'posters'
    posters_dir.mkdir(parents=True, exist_ok=True)

    catalog_cases = []
    meta_works = {}

    for idx, fam in enumerate(FAMILIES, 1):
        cid = f'style-{idx:02d}-demo'
        poster_rel = f'previews/{cid}.jpg'
        (cases_dir / poster_rel).write_bytes(b'\xff\xd8\xff\xd9')
        catalog_cases.append({
            'id': cid,
            'group': 'styles',
            'status': 'historical-render',
            'poster': poster_rel,
            'preview': {
                'url': f'https://example.invalid/{cid}-preview.mp4',
                'filename': f'{cid}-preview.mp4',
                'duration': 19.5,
                'size': 1024,
                'sha256': '0' * 64,
            },
        })
        meta_works[cid] = {
            'title': f'画风示例{idx}',
            'styleName': fam['title'],
            'family': fam['key'],
            'blurb': f'第{idx}部代码动画的简短说明。',
            'previewStart': 5.0,
        }

    story_id = 'ppt-story-demo'
    story_poster = f'previews/{story_id}.jpg'
    (cases_dir / story_poster).write_bytes(b'\xff\xd8\xff\xd9')
    catalog_cases.append({
        'id': story_id,
        'group': 'ppt-stories',
        'status': 'historical-render',
        'poster': story_poster,
        'preview': {
            'url': f'https://example.invalid/{story_id}-preview.mp4',
            'filename': f'{story_id}-preview.mp4',
            'duration': 150.0,
            'size': 2048,
            'sha256': '1' * 64,
        },
    })
    meta_works[story_id] = {
        'title': '品牌故事示例',
        'styleName': '印刷水墨',
        'family': None,
        'blurb': '一部两分半的品牌故事简介。',
        'previewStart': 20.0,
    }

    # catalog 里仍保留的历史发布会案例，但作品站该分组已改由 wonder-films.json 提供
    if include_catalog_keynote:
        for kid in ('keynote-B-kaitou', 'keynote-C-kaitou'):
            kposter = f'previews/{kid}.jpg'
            (cases_dir / kposter).write_bytes(b'\xff\xd8\xff\xd9')
            catalog_cases.append({
                'id': kid,
                'group': 'ppt-keynote',
                'status': 'historical-render',
                'poster': kposter,
                'preview': {
                    'url': f'https://example.invalid/{kid}-preview.mp4',
                    'filename': f'{kid}-preview.mp4',
                    'duration': 20.0,
                    'size': 1024,
                    'sha256': '2' * 64,
                },
            })
            if include_keynote_in_meta:
                meta_works[kid] = {
                    'title': f'旧发布会{kid[-1]}',
                    'styleName': '旧画风',
                    'family': None,
                    'blurb': '已停用的旧发布会元数据。',
                    'previewStart': 5.0,
                }

    catalog_path = cases_dir / 'catalog.json'
    catalog_path.write_text(json.dumps({'cases': catalog_cases}, ensure_ascii=False), encoding='utf-8')

    meta_path = site_dir / 'data' / 'works-meta.json'
    meta_path.write_text(
        json.dumps({'families': FAMILIES, 'works': meta_works}, ensure_ascii=False),
        encoding='utf-8',
    )

    if wonder_films is None:
        wonder_films = [
            {
                'id': 'wonder-01',
                'title': '化工 · 中国水墨',
                'styleName': '中国水墨',
                'duration': 150.0,
                'filename': 'wonder-01-preview.mp4',
                'size': 4096,
                'sha256': 'a' * 64,
            },
            {
                'id': 'wonder-02',
                'title': '化工 · 低多边形等距',
                'styleName': '低多边形等距',
                'duration': 175.0,
                'filename': 'wonder-02-preview.mp4',
                'size': 4096,
                'sha256': 'b' * 64,
                'previewStart': 25,
            },
        ]

    missing_posters = missing_posters or set()
    for film in wonder_films:
        if isinstance(film, dict):
            fid = film.get('id')
            if isinstance(fid, str) and fid and '/' not in fid and '\\' not in fid and '..' not in fid:
                if fid not in missing_posters:
                    (posters_dir / f'{fid}.jpg').write_bytes(b'\xff\xd8\xff\xd9')

    (site_dir / 'data' / 'wonder-films.json').write_text(
        json.dumps(wonder_films, ensure_ascii=False),
        encoding='utf-8',
    )
    return catalog_path, site_dir


class BuildShowcaseValidationTest(unittest.TestCase):
    def _run_load(self, root: Path, catalog_path: Path, site_dir: Path, *, expected_keynote: int = 2):
        log = BUILDER.Log(lenient=False)
        expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': expected_keynote}
        with mock.patch.multiple(
            BUILDER,
            ROOT=root,
            CATALOG=catalog_path,
            EXPECTED_COUNTS=expected,
        ):
            data = BUILDER.load_works(site_dir, None, log)
        return data, log

    def test_ppt_keynote_duration_range_threshold_unchanged(self):
        group = next(g for g in BUILDER.GROUPS if g['key'] == 'ppt-keynote')
        self.assertEqual(group['durationRange'], (19.5, 181))

    def test_curation_excludes_catalog_keynote_and_allows_clean_works_meta(self):
        self.assertFalse(BUILDER.keep_case({
            'id': 'keynote-B-kaitou',
            'group': 'ppt-keynote',
            'status': 'historical-render',
            'preview': {'url': 'https://example.invalid/x.mp4'},
        }))
        with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
            root = Path(tmp)
            catalog_path, site_dir = _build_fixture(root, include_catalog_keynote=True, include_keynote_in_meta=False)
            data, log = self._run_load(root, catalog_path, site_dir)
            self.assertEqual(log.errors, [])
            self.assertEqual(data['counts']['all'], 9)
            self.assertEqual(data['counts']['ppt-keynote'], 2)

    def test_stale_keynote_entries_in_works_meta_are_rejected(self):
        with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
            root = Path(tmp)
            catalog_path, site_dir = _build_fixture(root, include_catalog_keynote=True, include_keynote_in_meta=True)
            log = BUILDER.Log(lenient=False)
            expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
            with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                with self.assertRaises(BUILDER.BuildError):
                    BUILDER.load_works(site_dir, None, log)
            joined = '\n'.join(log.errors)
            self.assertIn('keynote-B-kaitou', joined)
            self.assertIn('keynote-C-kaitou', joined)
            self.assertIn('多余条目', joined)

    def test_wonder_film_duration_out_of_range_is_rejected(self):
        cases = [
            ('超上限', 193.344),
            ('低于下限', 10.0),
            ('缺失时长', None),
            ('布尔时长', True),
        ]
        for label, bad_duration in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
                    root = Path(tmp)
                    films = [
                        {
                            'id': 'wonder-01',
                            'title': '化工 · 中国水墨',
                            'styleName': '中国水墨',
                            'duration': bad_duration,
                            'filename': 'wonder-01-preview.mp4',
                            'size': 4096,
                            'sha256': 'a' * 64,
                        },
                        {
                            'id': 'wonder-02',
                            'title': '化工 · 低多边形等距',
                            'styleName': '低多边形等距',
                            'duration': 150.0,
                            'filename': 'wonder-02-preview.mp4',
                            'size': 4096,
                            'sha256': 'b' * 64,
                        },
                    ]
                    catalog_path, site_dir = _build_fixture(root, wonder_films=films)
                    log = BUILDER.Log(lenient=False)
                    expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
                    with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                        with self.assertRaises(BUILDER.BuildError):
                            BUILDER.load_works(site_dir, None, log)
                    joined = '\n'.join(log.errors)
                    self.assertIn('wonder-01', joined)
                    self.assertIn('19.5–181', joined)

    def test_wonder_film_copy_rules_are_enforced(self):
        mutations = [
            ('片名禁用词', {'title': '化工 · RAEA 演示'}, 'RAEA'),
            ('画风禁用词', {'styleName': 'Lemo 水墨'}, 'Lemo'),
            ('片名破折号', {'title': '化工——中国水墨'}, '破折号'),
            ('画风双连字符', {'styleName': '中国--水墨'}, '破折号'),
            ('简介超长', {'blurb': '一' * 41}, '超过 40 字'),
            ('空片名', {'title': '   '}, '缺 title / styleName / blurb'),
            ('空画风名', {'styleName': ''}, '缺 title / styleName / blurb'),
        ]
        for label, patch_fields, expected_msg in mutations:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
                    root = Path(tmp)
                    bad = {
                        'id': 'wonder-01',
                        'title': '化工 · 中国水墨',
                        'styleName': '中国水墨',
                        'duration': 150.0,
                        'filename': 'wonder-01-preview.mp4',
                        'size': 4096,
                        'sha256': 'a' * 64,
                    }
                    bad.update(patch_fields)
                    good = {
                        'id': 'wonder-02',
                        'title': '化工 · 低多边形等距',
                        'styleName': '低多边形等距',
                        'duration': 150.0,
                        'filename': 'wonder-02-preview.mp4',
                        'size': 4096,
                        'sha256': 'b' * 64,
                    }
                    catalog_path, site_dir = _build_fixture(root, wonder_films=[bad, good])
                    log = BUILDER.Log(lenient=False)
                    expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
                    with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                        with self.assertRaises(BUILDER.BuildError):
                            BUILDER.load_works(site_dir, None, log)
                    self.assertIn(expected_msg, '\n'.join(log.errors))

    def test_wonder_film_title_residue_is_rejected(self):
        cases = [
            ('秒数残留', '化工 20s', '秒数'),
            ('编号残留', '01·中国水墨', '编号'),
            ('工程后缀', '中国水墨(TREATMENT)', 'TREATMENT'),
        ]
        for label, bad_title, expected_what in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
                    root = Path(tmp)
                    films = [
                        {
                            'id': 'wonder-01',
                            'title': bad_title,
                            'styleName': '中国水墨',
                            'duration': 150.0,
                            'filename': 'wonder-01-preview.mp4',
                            'size': 4096,
                            'sha256': 'a' * 64,
                        },
                        {
                            'id': 'wonder-02',
                            'title': '化工 · 低多边形等距',
                            'styleName': '低多边形等距',
                            'duration': 150.0,
                            'filename': 'wonder-02-preview.mp4',
                            'size': 4096,
                            'sha256': 'b' * 64,
                        },
                    ]
                    catalog_path, site_dir = _build_fixture(root, wonder_films=films)
                    log = BUILDER.Log(lenient=False)
                    expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
                    with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                        with self.assertRaises(BUILDER.BuildError):
                            BUILDER.load_works(site_dir, None, log)
                    joined = '\n'.join(log.errors)
                    self.assertIn(expected_what, joined)

    def test_wonder_film_missing_poster_is_rejected(self):
        with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
            root = Path(tmp)
            catalog_path, site_dir = _build_fixture(root, missing_posters={'wonder-01'})
            log = BUILDER.Log(lenient=False)
            expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
            with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                with self.assertRaises(BUILDER.BuildError):
                    BUILDER.load_works(site_dir, None, log)
            joined = '\n'.join(log.errors)
            self.assertIn('wonder-01', joined)
            self.assertIn('缺少海报', joined)

    def test_wonder_film_invalid_preview_start_is_rejected(self):
        for bad_start in (-1, 150.0, 180.0, '5', True):
            with self.subTest(previewStart=bad_start):
                with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
                    root = Path(tmp)
                    films = [
                        {
                            'id': 'wonder-01',
                            'title': '化工 · 中国水墨',
                            'styleName': '中国水墨',
                            'duration': 150.0,
                            'filename': 'wonder-01-preview.mp4',
                            'size': 4096,
                            'sha256': 'a' * 64,
                            'previewStart': bad_start,
                        },
                        {
                            'id': 'wonder-02',
                            'title': '化工 · 低多边形等距',
                            'styleName': '低多边形等距',
                            'duration': 150.0,
                            'filename': 'wonder-02-preview.mp4',
                            'size': 4096,
                            'sha256': 'b' * 64,
                        },
                    ]
                    catalog_path, site_dir = _build_fixture(root, wonder_films=films)
                    log = BUILDER.Log(lenient=False)
                    expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
                    with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                        with self.assertRaises(BUILDER.BuildError):
                            BUILDER.load_works(site_dir, None, log)
                    self.assertIn('previewStart', '\n'.join(log.errors))

    def test_wonder_film_non_null_family_and_duplicate_id_rejected(self):
        with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
            root = Path(tmp)
            films = [
                {
                    'id': 'wonder-01',
                    'title': '化工 · 中国水墨',
                    'styleName': '中国水墨',
                    'family': 'paint',
                    'duration': 150.0,
                    'filename': 'wonder-01-preview.mp4',
                    'size': 4096,
                    'sha256': 'a' * 64,
                },
                {
                    'id': 'wonder-01',
                    'title': '化工 · 低多边形等距',
                    'styleName': '低多边形等距',
                    'duration': 150.0,
                    'filename': 'wonder-02-preview.mp4',
                    'size': 4096,
                    'sha256': 'b' * 64,
                },
            ]
            catalog_path, site_dir = _build_fixture(root, wonder_films=films)
            log = BUILDER.Log(lenient=False)
            expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
            with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                with self.assertRaises(BUILDER.BuildError):
                    BUILDER.load_works(site_dir, None, log)
            joined = '\n'.join(log.errors)
            self.assertIn('family 应为 null', joined)
            self.assertIn('重复', joined)

    def test_stale_meta_and_wonder_errors_reported_together(self):
        with tempfile.TemporaryDirectory(prefix='bm-showcase-') as tmp:
            root = Path(tmp)
            films = [
                {
                    'id': 'wonder-01',
                    'title': '化工 · 中国水墨',
                    'styleName': '中国水墨',
                    'duration': 193.344,
                    'filename': 'wonder-01-preview.mp4',
                    'size': 4096,
                    'sha256': 'a' * 64,
                },
                {
                    'id': 'wonder-02',
                    'title': '化工 · 低多边形等距',
                    'styleName': '低多边形等距',
                    'duration': 150.0,
                    'filename': 'wonder-02-preview.mp4',
                    'size': 4096,
                    'sha256': 'b' * 64,
                },
            ]
            catalog_path, site_dir = _build_fixture(
                root,
                include_catalog_keynote=True,
                include_keynote_in_meta=True,
                wonder_films=films,
            )
            log = BUILDER.Log(lenient=False)
            expected = {'styles': len(FAMILIES), 'ppt-stories': 1, 'ppt-keynote': 2}
            with mock.patch.multiple(BUILDER, ROOT=root, CATALOG=catalog_path, EXPECTED_COUNTS=expected):
                with self.assertRaises(BUILDER.BuildError):
                    BUILDER.load_works(site_dir, None, log)
            joined = '\n'.join(log.errors)
            self.assertIn('keynote-B-kaitou', joined)
            self.assertIn('wonder-01', joined)

    def test_cli_builds_clean_temp_site_with_real_catalog(self):
        with tempfile.TemporaryDirectory(prefix='bm-showcase-e2e-') as tmp:
            tmp_path = Path(tmp)
            site_copy = tmp_path / 'site'
            shutil.copytree(ROOT / 'site', site_copy)

            # 移除旧 keynote-* 死条目，只保留当前 73 部 catalog 策展条目
            meta_path = site_copy / 'data' / 'works-meta.json'
            meta = json.loads(meta_path.read_text(encoding='utf-8'))
            meta['works'] = {k: v for k, v in meta['works'].items() if not k.startswith('keynote-')}
            meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding='utf-8')

            # 临时副本里把超范围时长钳到合法区间内，验证正常输入端到端构建通过
            wonder_path = site_copy / 'data' / 'wonder-films.json'
            films = json.loads(wonder_path.read_text(encoding='utf-8'))
            for film in films:
                if film['duration'] > 181:
                    film['duration'] = 180.0
            wonder_path.write_text(json.dumps(films, ensure_ascii=False, indent=2), encoding='utf-8')

            out_dir = tmp_path / 'out-site'
            proc = subprocess.run(
                [sys.executable, str(SCRIPT), '--site', str(site_copy), '--out', str(out_dir), '--offline', '--no-hover-clips'],
                cwd=ROOT,
                text=True,
                capture_output=True,
            )
            self.assertEqual(proc.returncode, 0, f'构建失败：\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}')
            works_json = json.loads((out_dir / 'data' / 'works.json').read_text(encoding='utf-8'))
            self.assertEqual(
                works_json['counts'],
                {'all': 97, 'styles': 66, 'ppt-stories': 7, 'ppt-keynote': 24, 'archived': 96},
            )


class ShowcaseDocsSyncTest(unittest.TestCase):
    def test_contract_counts_and_commands_match_current_repo(self):
        text = CONTRACT.read_text(encoding='utf-8')
        self.assertNotIn('79 部', text)
        self.assertNotIn('"all": 79', text)
        self.assertNotIn('"ppt-keynote": 6', text)
        self.assertNotIn('python3 -m http.server', text)
        self.assertNotIn('# = python3 tools/build-showcase.py', text)
        self.assertIn('97 部作品', text)
        self.assertIn('"all": 97', text)
        self.assertIn('"ppt-keynote": 24', text)
        self.assertIn('node tools/env/py.mjs tools/build-showcase.py', text)
        self.assertIn('node engine/render/serve.mjs --root out/site --port 8090', text)

    def test_builder_docstring_command_matches_package_json(self):
        text = SCRIPT.read_text(encoding='utf-8')
        self.assertNotIn('# = python3 tools/build-showcase.py', text)
        self.assertIn('# = node tools/env/py.mjs tools/build-showcase.py', text)


if __name__ == '__main__':
    unittest.main()
