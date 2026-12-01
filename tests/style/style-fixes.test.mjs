// 画风注册表与字体加载回归测试：node --test tests/style/style-fixes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseStyleRef, parseLookPreset, loadRegistrySync, loadStyle, loadStyleSync, setStyleJsonLoader,
  resolveLook, checkOverrides, mergeParams, validateStyleLock, StyleError,
} from '../../engine/style/index.js';
import { loadFilmFonts } from '../../engine/style/fonts.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function withMockBrowserFonts(fn) {
  const prevFontFace = Object.getOwnPropertyDescriptor(globalThis, 'FontFace');
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const calls = [];
  const added = [];
  class MockFontFace {
    constructor(family, source, descriptors) {
      this.family = family;
      this.source = source;
      this.descriptors = descriptors;
      calls.push({ family, source, descriptors });
    }
    async load() { return this; }
  }
  const mockDoc = {
    fonts: {
      add(face) { added.push(face); },
      ready: Promise.resolve(),
    },
  };
  Object.defineProperty(globalThis, 'FontFace', { value: MockFontFace, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: mockDoc, configurable: true, writable: true });
  return Promise.resolve()
    .then(() => fn({ calls, added }))
    .finally(() => {
      if (prevFontFace) Object.defineProperty(globalThis, 'FontFace', prevFontFace);
      else delete globalThis.FontFace;
      if (prevDocument) Object.defineProperty(globalThis, 'document', prevDocument);
      else delete globalThis.document;
    });
}

test('镜头覆盖校验：NaN、非有限数、错误类型、空数组在 strict 下必须报错且不被静默转成 null', () => {
  const st = loadStyleSync('beiming-original@v1');
  const badOverrides = [
    { paper: { strength: NaN } },
    { paper: { strength: Infinity } },
    { paper: { strength: -Infinity } },
    { paper: { strength: '0.13' } },
    { paper: { strength: null } },
    { paper: { strength: true } },
    { paper: { strength: undefined } },
    { paper: { strength: [] } },
    { paper: { strength: [0.13, NaN] } },
    { paper: { strength: [0.13, '0.13'] } },
    { kuwahara: { farStart: NaN } },
    { kuwahara: { farStart: Infinity } },
  ];
  for (const over of badOverrides) {
    assert.throws(
      () => resolveLook(st, 'wide', over, { strict: true }),
      e => e instanceof StyleError && e.code === 'override-out-of-range',
      `非法覆盖应当在 strict 下报错：${JSON.stringify(over)}`,
    );
  }
  const loose = resolveLook(st, 'wide', { paper: { strength: NaN } });
  assert.ok(loose.problems.length >= 1, '非 strict 也应记录 NaN 问题');
  assert.ok(Number.isNaN(loose.params.paper.strength), 'clone 不得把 NaN 静默转成 null');
  assert.ok(Number.isNaN(mergeParams({ a: 1 }, { a: NaN }).a), 'mergeParams 不得把 NaN 静默转成 null');
  assert.deepEqual(checkOverrides(st, { paper: { strength: 0.13 }, grade: { lift: [0.02, 0.012, 0.045] } }), []);
});

test('画风引用解析：字符串与对象写法对零版本和前导零保持一致报错', () => {
  for (const bad of [
    'beiming-original@v0',
    'beiming-original@0',
    'beiming-original@v00',
    'beiming-original@v01',
    { id: 'beiming-original', version: 0 },
    { id: 'beiming-original', version: 'v0' },
    { id: 'beiming-original', version: '0' },
    { id: 'beiming-original', version: 'v01' },
    { id: 'beiming-original', version: '01' },
    { id: 'beiming-original', version: '1e1' },
    { id: 'beiming-original', version: '+1' },
  ]) {
    assert.throws(
      () => parseStyleRef(bad),
      e => e instanceof StyleError && e.code === 'bad-style-ref',
      `非法画风引用应当报错：${JSON.stringify(bad)}`,
    );
  }
  for (const bad of ['beiming-original@v0/wide', 'beiming-original@0/wide', 'beiming-original@v01/wide']) {
    assert.throws(
      () => parseLookPreset(bad),
      e => e instanceof StyleError && e.code === 'bad-look-preset',
      `非法预设引用应当报错：${bad}`,
    );
  }
  assert.deepEqual(parseStyleRef('beiming-original@v1'), { id: 'beiming-original', version: 1 });
  assert.deepEqual(parseStyleRef('beiming-original@10'), { id: 'beiming-original', version: 10 });
  assert.deepEqual(parseStyleRef({ id: 'beiming-original', version: 'v2' }), { id: 'beiming-original', version: 2 });
  assert.deepEqual(parseStyleRef({ id: 'beiming-original', version: '12' }), { id: 'beiming-original', version: 12 });
  assert.deepEqual(parseLookPreset('beiming-original@v2/wide'), { id: 'beiming-original', version: 2, preset: 'wide' });
});

test('画风缓存隔离：修改 resolveLook 返回的 paper 不污染缓存，且缓存对象禁止就地改写', () => {
  const st = loadStyleSync('beiming-original@v1');
  const first = resolveLook(st, 'wide');
  const expectedAsset = first.paper.asset;
  first.paper.asset = 'hack.png';
  const second = resolveLook(st, 'wide');
  assert.equal(second.paper.asset, expectedAsset, '再次调用 resolveLook 不得受上次修改影响');
  assert.equal(st.lookDefaults.paper.asset, expectedAsset, '缓存内的 paper.asset 不得被改动');
  assert.throws(() => { st.lookDefaults.paper.asset = 'hack.png'; }, TypeError, '缓存画风对象应深冻结');
  const reg = loadRegistrySync();
  assert.throws(() => { reg.styles[0].id = 'hack'; }, TypeError, '缓存登记表对象应深冻结');

  const mutableCopy = structuredClone(st);
  const fromCopy = resolveLook(mutableCopy, 'wide');
  fromCopy.paper.asset = 'hack.png';
  assert.equal(mutableCopy.lookDefaults.paper.asset, expectedAsset, '传入可变对象时 paper 也必须深克隆');

  const rawReg = structuredClone(reg);
  const rawStyle = structuredClone(st);
  try {
    setStyleJsonLoader(rel => (rel === 'registry.json' ? rawReg : rawStyle));
    const loaded = loadStyleSync('beiming-original@v1');
    rawStyle.lookDefaults.paper.asset = 'external-mutated.png';
    assert.equal(loaded.lookDefaults.paper.asset, expectedAsset, '外部改写源对象不影响已缓存画风');
    assert.equal(resolveLook(loaded, 'wide').paper.asset, expectedAsset);
  } finally {
    setStyleJsonLoader(null);
  }
});

test('字体加载：URL 含空格、括号或引号时按 CSS 字符串安全转义', async () => {
  await withMockBrowserFonts(async ({ calls }) => {
    const manifest = {
      schemaVersion: 1,
      fonts: [{ family: 'BM Title', file: 'a (1).woff2', chars: '北冥' }],
    };
    await loadFilmFonts('https://example.com/my fonts/dir (1)/', { manifest });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].source, 'url("https://example.com/my%20fonts/dir%20(1)/a%20(1).woff2")');
  });

  await withMockBrowserFonts(async ({ calls }) => {
    const manifest = {
      schemaVersion: 1,
      fonts: [{ family: 'BM Title', file: 'a.woff2', chars: '北冥' }],
    };
    await loadFilmFonts('https://example.com/fonts/', {
      manifest,
      resolve: () => 'my fonts/a "1" (b)\\c.woff2',
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].source, 'url("my fonts/a \\"1\\" (b)\\\\c.woff2")');
  });
});

test('字体加载：内联 manifest 与 resolve 同时传入时允许 baseUrl 为 null 或 undefined', async () => {
  const manifest = {
    schemaVersion: 1,
    fonts: [{ family: 'BM Title', file: 'a.woff2', chars: '北冥' }],
  };
  await withMockBrowserFonts(async ({ calls, added }) => {
    const fonts = await loadFilmFonts(null, { manifest, resolve: () => 'data:font/woff2;base64,AAAA' });
    assert.equal(calls.length, 1);
    assert.equal(added.length, 1);
    assert.equal(fonts.assert('BM Title', '北冥'), true);
    assert.equal(calls[0].source, 'url("data:font/woff2;base64,AAAA")');
    assert.equal(calls[0].descriptors.unicodeRange, 'U+51A5, U+5317');
  });

  await withMockBrowserFonts(async ({ calls }) => {
    await loadFilmFonts(undefined, { manifest, resolve: () => 'data:font/woff2;base64,BBBB' });
    assert.equal(calls.length, 1);
  });

  await withMockBrowserFonts(async () => {
    await assert.rejects(() => loadFilmFonts(null, { manifest }), TypeError, '缺少 resolve 时仍需合法 baseUrl');
  });
});

test('字体加载：空 chars 省略 FontFace 的 unicodeRange 描述符而非传空串', async () => {
  const manifest = {
    schemaVersion: 1,
    fonts: [
      { family: 'Empty', file: 'empty.woff2', chars: '' },
      { family: 'CtlOnly', file: 'ctl.woff2', chars: '\n\t' },
      { family: 'NonEmpty', file: 'nonempty.woff2', chars: '北冥' },
    ],
  };
  await withMockBrowserFonts(async ({ calls }) => {
    await loadFilmFonts('https://example.com/fonts/', { manifest, resolve: f => `data:font/woff2;base64,${f}` });
    assert.equal(calls.length, 3);
    assert.equal('unicodeRange' in calls[0].descriptors, false, '空 chars 不应传空串 unicodeRange');
    assert.equal('unicodeRange' in calls[1].descriptors, false, '仅控制字符不应传空串 unicodeRange');
    assert.equal(calls[2].descriptors.unicodeRange, 'U+51A5, U+5317', '非空 chars 保持原有 unicodeRange');
  });
});

test('画风锁定校验：支持 d 路线，并校验强调色 only 规则', () => {
  const base = loadStyleSync('beiming-original@v1');
  assert.deepEqual(validateStyleLock(base), []);

  const routeD = structuredClone(base);
  routeD.route = 'd';
  assert.deepEqual(validateStyleLock(routeD), [], 'route 为 d 应当合法');

  const badRoute = structuredClone(base);
  badRoute.route = 'e';
  assert.match(validateStyleLock(badRoute).join('\n'), /route 应为 a \/ b \/ c \/ d/);

  const missingOnly = structuredClone(base);
  delete missingOnly.palette.colors.find(c => c.id === 'hudAccent').only;
  assert.match(validateStyleLock(missingOnly).join('\n'), /only/);

  const missingOnlyByRole = structuredClone(base);
  missingOnlyByRole.palette.colors.push({ id: 'spark', hex: '#FF4400', role: '强调色' });
  assert.match(validateStyleLock(missingOnlyByRole).join('\n'), /only/);

  const emptyOnly = structuredClone(base);
  emptyOnly.palette.colors.find(c => c.id === 'window').only = [];
  assert.match(validateStyleLock(emptyOnly).join('\n'), /only/);
});

test('画风锁定与模板中的 docs/ 文档引用全部存在且行号落在实际内容上', () => {
  const lockFiles = [
    'engine/style/beiming-original.v1.json',
    'routes/directing/templates/style-lock.json',
  ];
  const docRefRe = /(?<![A-Za-z0-9_/-])(docs\/[A-Za-z0-9_\u4e00-\u9fff./-]+\.(?:md|json))(?::(\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*))?/g;
  const lineCache = new Map();
  const readLines = rel => {
    if (!lineCache.has(rel)) {
      lineCache.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8').split('\n'));
    }
    return lineCache.get(rel);
  };

  for (const relLock of lockFiles) {
    const raw = fs.readFileSync(path.join(ROOT, relLock), 'utf8');
    const doc = JSON.parse(raw);
    assert.deepEqual(validateStyleLock(doc), [], `${relLock} 应通过画风锁定校验`);

    const missing = [];
    const outOfRange = [];
    let count = 0;
    for (const m of raw.matchAll(docRefRe)) {
      count++;
      const [, docRel, rangeSpec] = m;
      const abs = path.join(ROOT, docRel);
      if (!fs.existsSync(abs)) {
        missing.push(m[0]);
        continue;
      }
      if (!rangeSpec) continue;
      const lines = readLines(docRel);
      for (const part of rangeSpec.split(',')) {
        const [aStr, bStr] = part.split('-');
        const start = Number(aStr);
        const end = bStr === undefined ? start : Number(bStr);
        if (!(start >= 1 && end >= start && end <= lines.length)) {
          outOfRange.push(`${m[0]}（共 ${lines.length} 行）`);
        }
      }
    }
    assert.ok(count >= 14, `${relLock} 应包含可核对的 docs/ 引用`);
    assert.deepEqual(missing, [], `${relLock} 不应存在指向缺失文档的引用`);
    assert.deepEqual(outOfRange, [], `${relLock} 引用的文档行号不得越界`);
    assert.equal(raw.includes('docs/作品.md'), false, `${relLock} 不得残留已更名的 docs/作品.md 引用`);

    // 核对各字段里 docs/北冥样片.md 的行号确实落在对应段落
    const sampleLines = readLines('docs/北冥样片.md');
    const checkFieldRef = (text, expectedRef, expectedPattern) => {
      assert.ok(text.includes(expectedRef), `${relLock} 应引用 ${expectedRef}，实际：${text}`);
      const m = /docs\/北冥样片\.md:(\d+)(?:-(\d+))?/.exec(expectedRef);
      if (m) {
        const a = Number(m[1]);
        const b = m[2] ? Number(m[2]) : a;
        assert.match(sampleLines.slice(a - 1, b).join('\n'), expectedPattern, `${expectedRef} 对应原文不符`);
      }
    };
    checkFieldRef(doc.palette.rules.join('\n'), 'docs/北冥样片.md:49-55', /现实层[\s\S]*眼镜显示层/);
    checkFieldRef(doc.colorScript.source, 'docs/北冥样片.md:57-67', /色板由冷到暖/);
    checkFieldRef(doc.colorScript.segments.find(s => s.id === 'fog-night').valueKeySource, 'docs/北冥样片.md:61', /雾夜/);
    checkFieldRef(doc.colorScript.segments.find(s => s.id === 'city-lights').valueKeySource, 'docs/北冥样片.md:62', /城市灯海/);
    checkFieldRef(doc.colorScript.segments.find(s => s.id === 'moon-river').valueKeySource, 'docs/北冥样片.md:63', /月光下江/);
    checkFieldRef(doc.colorScript.segments.find(s => s.id === 'lights-out').valueKeySource, 'docs/北冥样片.md:64', /关灯/);
    checkFieldRef(doc.light.key.intent, 'docs/北冥样片.md:65', /日出/);
    checkFieldRef(doc.camera.rulesSource, 'docs/北冥样片.md:73-76', /固定机位或缓推/);
    checkFieldRef(doc.motion.source, 'docs/北冥样片.md:78-88', /帧节奏/);
    checkFieldRef(doc.form.rules.join('\n'), 'docs/北冥样片.md:32', /鲲.*600 米/);
    checkFieldRef(doc.soundPalette.rules.join('\n'), 'docs/北冥样片.md:92', /配乐稀疏/);
    checkFieldRef(doc.soundPalette.source, 'docs/北冥样片.md:92-94', /配乐稀疏[\s\S]*提示音/);
    checkFieldRef(doc.overlay.source, 'docs/北冥样片.md:47-55', /两层世界[\s\S]*眼镜显示层/);
    assert.ok(doc.sources.includes('docs/北冥样片.md'), `${relLock} 的 sources 应列出 docs/北冥样片.md`);
  }
});

function formatLockedFilesError(relLock, issues) {
  return [
    `${relLock} 中的 lockedFiles 哈希核对失败（共 ${issues.length} 处）：`,
    ...issues.map(line => `  - ${line}`),
    '处理步骤：',
    '  1. 先跑 `npm run golden -- compare --set beiming-core,lab,templates,fixtures --strict` 确认金标准画面仍逐像素一致；若画面是有意变更，须按 `docs/style-baselines/POLICY.md` 第 6 节审批，不得自行批准。',
    '  2. 确认无误后，重算各锁定文件的 SHA-256，并同步更新 `engine/style/beiming-original.v1.json` 与 `routes/directing/templates/style-lock.json` 中的 `lockedFiles[].sha256` 与 `sourceCommit`。',
  ].join('\n');
}

function verifyLockedFiles(relLock, doc, root = ROOT) {
  const issues = [];
  if (!Array.isArray(doc?.lockedFiles) || doc.lockedFiles.length === 0) {
    issues.push('缺少 lockedFiles 列表');
  } else {
    for (const item of doc.lockedFiles) {
      const abs = path.join(root, item.path);
      if (!fs.existsSync(abs)) {
        issues.push(`${item.path}：文件不存在（登记 ${item.sha256}）`);
        continue;
      }
      const actual = crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
      if (actual !== item.sha256) {
        issues.push(`${item.path}：登记 ${item.sha256}，实际 ${actual}`);
      }
    }
  }
  return issues.length ? formatLockedFilesError(relLock, issues) : null;
}

function collectDollarKeys(v, prefix = '', out = []) {
  if (Array.isArray(v)) {
    v.forEach((item, i) => collectDollarKeys(item, `${prefix}[${i}]`, out));
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (k.startsWith('$')) out.push(p);
      collectDollarKeys(val, p, out);
    }
  }
  return out;
}

test('画风锁定与模板中登记的 9 个 lockedFiles 均存在且当前 SHA-256 逐个一致', () => {
  const lockFiles = [
    'engine/style/beiming-original.v1.json',
    'routes/directing/templates/style-lock.json',
  ];
  for (const relLock of lockFiles) {
    const doc = JSON.parse(fs.readFileSync(path.join(ROOT, relLock), 'utf8'));
    assert.equal(doc.lockedFiles.length, 9, `${relLock} 应登记 9 个锁定文件`);
    assert.match(doc.sourceCommit, /^[0-9a-f]{40}$/, `${relLock} 的 sourceCommit 应为 40 位提交号`);
    const err = verifyLockedFiles(relLock, doc, ROOT);
    assert.equal(err, null, err || '');
  }
});

test('lockedFiles 哈希失配或文件缺失时，报错信息写清金标准核对、审批与同步更新步骤', () => {
  const relLock = 'engine/style/beiming-original.v1.json';
  const doc = JSON.parse(fs.readFileSync(path.join(ROOT, relLock), 'utf8'));
  const tampered = structuredClone(doc);
  tampered.lockedFiles[0].sha256 = '0'.repeat(64);
  tampered.lockedFiles.push({ path: 'films/beiming-10s/src/no-such-file.js', sha256: 'f'.repeat(64) });
  const msg = verifyLockedFiles(relLock, tampered, ROOT);
  assert.ok(msg, '篡改哈希与缺失文件必须返回报错信息');
  assert.match(msg, /films\/beiming-10s\/src\/toon\.js/);
  assert.match(msg, /no-such-file\.js：文件不存在/);
  assert.match(msg, /npm run golden -- compare --set beiming-core,lab,templates,fixtures --strict/);
  assert.match(msg, /docs\/style-baselines\/POLICY\.md` 第 6 节/);
  assert.match(msg, /engine\/style\/beiming-original\.v1\.json/);
  assert.match(msg, /routes\/directing\/templates\/style-lock\.json/);
  assert.match(msg, /lockedFiles\[\]\.sha256/);
  assert.match(msg, /sourceCommit/);
});

test('loadStyle 与 loadStyleSync 递归跳过所有 $ 开头键，toonGlobals 不再混入 $comment', async () => {
  const rawDisk = JSON.parse(fs.readFileSync(path.join(ROOT, 'engine/style/beiming-original.v1.json'), 'utf8'));
  assert.ok('$comment' in rawDisk.lookPresets['hero-sunrise'].toonGlobals, '原 JSON 中的 $comment 保持不动');

  try {
    setStyleJsonLoader(null);
    const stSync = loadStyleSync('beiming-original@v1');
    assert.deepEqual(collectDollarKeys(stSync), [], 'loadStyleSync 返回结果不应含任何 $ 开头键');
    const syncSunrise = resolveLook(stSync, 'hero-sunrise');
    assert.deepEqual(syncSunrise.toonGlobals, { fillGain: 0.62, exposure: 1.12 });
    assert.equal('$comment' in syncSunrise.toonGlobals, false);

    setStyleJsonLoader(null);
    const stAsync = await loadStyle('beiming-original@v1');
    assert.deepEqual(collectDollarKeys(stAsync), [], 'loadStyle 返回结果不应含任何 $ 开头键');
    const asyncSunrise = resolveLook(stAsync, 'hero-sunrise');
    assert.deepEqual(asyncSunrise.toonGlobals, { fillGain: 0.62, exposure: 1.12 });
    assert.deepEqual(stAsync, stSync, 'loadStyle 与 loadStyleSync 结果应一致');

    const rawReg = structuredClone(loadRegistrySync());
    const custom = structuredClone(rawDisk);
    custom.$extra = '顶层注释';
    custom.palette.colors[0].$note = '数组元素内注释';
    custom.allowedOverrides[0].paths.$doc = '路径表内注释';
    custom.lookPresets.hero.toonGlobals = { fillGain: 0.85, exposure: 1.05, $comment: '不应进入运行时参数' };

    setStyleJsonLoader(rel => (rel === 'registry.json' ? rawReg : custom));
    const injectedSync = loadStyleSync('beiming-original@v1');
    assert.deepEqual(collectDollarKeys(injectedSync), [], '经 setStyleJsonLoader 同步读取也应跳过所有 $ 键');
    assert.deepEqual(resolveLook(injectedSync, 'hero').toonGlobals, { fillGain: 0.85, exposure: 1.05 });
    assert.equal(custom.$extra, '顶层注释', '过滤不得就地改写调用方原始对象');
    assert.equal(custom.lookPresets.hero.toonGlobals.$comment, '不应进入运行时参数');
    assert.throws(() => { injectedSync.lookPresets.hero.toonGlobals.fillGain = 0; }, TypeError, '过滤后的缓存对象仍应深冻结');

    setStyleJsonLoader(rel => (rel === 'registry.json' ? rawReg : custom));
    const injectedAsync = await loadStyle('beiming-original@v1');
    assert.deepEqual(collectDollarKeys(injectedAsync), [], '经 setStyleJsonLoader 异步读取也应跳过所有 $ 键');
    assert.deepEqual(resolveLook(injectedAsync, 'hero').toonGlobals, { fillGain: 0.85, exposure: 1.05 });
    assert.deepEqual(injectedAsync, injectedSync);
  } finally {
    setStyleJsonLoader(null);
  }
});
