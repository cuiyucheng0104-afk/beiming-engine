// 画风注册表与字体加载回归测试：node --test tests/style/style-fixes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseStyleRef, parseLookPreset, loadRegistrySync, loadStyleSync, setStyleJsonLoader,
  resolveLook, checkOverrides, mergeParams, validateStyleLock, StyleError,
} from '../../engine/style/index.js';
import { loadFilmFonts } from '../../engine/style/fonts.js';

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
