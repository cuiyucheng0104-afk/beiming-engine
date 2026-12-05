// 北冥内核 · fs-safe.mjs 单元测试（零外部依赖、零墙钟断言、跨平台安全边界全覆盖）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  atomicWriteFileSync, createTrustedStamp, hasSymlinkAncestor, isDarwinCanonicalAlias, resolveContainedPath, stripWinExtendedPrefix,
} from './fs-safe.mjs';

function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-fs-safe-'));
  const base = path.join(root, 'base'), outside = path.join(root, 'outside');
  fs.mkdirSync(base, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, base, outside };
}

test('stripWinExtendedPrefix: 剥离盘符与 UNC 扩展前缀，保留 POSIX、Volume GUID 与裸盘符', () => {
  const drive = `${'C:'}\\w\\clip.wav`, unc = '\\\\srv\\share\\clip.wav', vol = '\\\\?\\Volume{1234}\\clip.wav';
  assert.equal(stripWinExtendedPrefix(`\\\\?\\${drive}`), drive);
  assert.equal(stripWinExtendedPrefix(`\\\\?\\${'c:'}\\w\\a.wav`), `${'c:'}\\w\\a.wav`);
  assert.equal(stripWinExtendedPrefix('\\\\?\\UNC\\srv\\share\\clip.wav'), unc);
  assert.equal(stripWinExtendedPrefix('\\\\?\\unc\\srv\\share\\clip.wav'), unc);
  assert.equal(stripWinExtendedPrefix(vol), vol);
  assert.equal(stripWinExtendedPrefix('\\\\?\\C:'), '\\\\?\\C:');
  assert.equal(stripWinExtendedPrefix('\\\\?\\UNC\\'), '\\\\?\\UNC\\');
  assert.equal(stripWinExtendedPrefix('/tmp/audio/clip.wav'), '/tmp/audio/clip.wav');
  assert.equal(stripWinExtendedPrefix('safe\\link'), 'safe\\link');
  assert.equal(stripWinExtendedPrefix(''), '');
  for (const bad of [null, undefined, {}, ['a'], 123, true]) assert.throws(() => stripWinExtendedPrefix(bad), TypeError);
});

test('hasSymlinkAncestor: 检出目标/祖先/悬空链与 POSIX 含反斜杠文件名，stopAt 隔离外部软链', (t) => {
  const { base, outside } = makeSandbox(t);
  const sub = path.join(base, 'sub');
  fs.mkdirSync(sub);
  const realFile = path.join(sub, 'ok.txt');
  fs.writeFileSync(realFile, 'ok');
  assert.equal(hasSymlinkAncestor(realFile, { stopAt: base }), false);
  assert.equal(hasSymlinkAncestor(path.join(sub, 'missing', 'leaf.txt'), { stopAt: base }), false);
  const linkDir = path.join(base, 'link-dir');
  fs.symlinkSync(outside, linkDir, 'dir');
  assert.equal(hasSymlinkAncestor(linkDir, { stopAt: base }), true);
  assert.equal(hasSymlinkAncestor(path.join(linkDir, 'future.txt'), { stopAt: base }), true);
  const dangling = path.join(base, 'dangling');
  fs.symlinkSync(path.join(outside, 'no-such-target'), dangling);
  assert.equal(hasSymlinkAncestor(dangling, { stopAt: base }), true);
  assert.equal(hasSymlinkAncestor(path.join(dangling, 'child.txt'), { stopAt: base }), true);
  if (process.platform !== 'win32') {
    const bsLink = path.join(base, 'safe\\link');
    fs.symlinkSync(outside, bsLink);
    assert.equal(hasSymlinkAncestor(bsLink, { stopAt: base }), true);
    assert.equal(hasSymlinkAncestor(path.join(bsLink, 'leaf.txt'), { stopAt: base }), true);
  }
  for (const bad of [null, undefined, {}, ['a'], 123, true, '', '   ', 'a\0b']) {
    assert.throws(() => hasSymlinkAncestor(bad), { code: 'security.path-escape' });
  }
});

test('resolveContainedPath: 放行合法路径与 ..foo，拦截穿越、跨盘符、悬空链与逃逸祖先', (t) => {
  const { base, outside } = makeSandbox(t);
  const baseReal = fs.realpathSync(base);
  fs.writeFileSync(path.join(base, '..foo'), 'ok');
  assert.equal(resolveContainedPath(base, '..foo'), path.join(baseReal, '..foo'));
  assert.equal(resolveContainedPath(base, 'new/sub/out.json'), path.join(baseReal, 'new', 'sub', 'out.json'));
  assert.equal(resolveContainedPath(base, path.join(base, 'new/abs.txt')), path.join(baseReal, 'new', 'abs.txt'));
  assert.throws(
    () => resolveContainedPath(base, 'absent.txt', { allowMissingLeaf: false }),
    (err) => err.code === 'security.path-escape' && err.cause?.code === 'ENOENT',
  );
  const outFile = path.join(outside, 'secret.txt');
  const siblingPrefix = `${base}-evil`;
  fs.mkdirSync(siblingPrefix, { recursive: true });
  fs.writeFileSync(outFile, 'secret');
  fs.symlinkSync(outFile, path.join(base, 'esc-file'));
  fs.symlinkSync(outside, path.join(base, 'esc-dir'), 'dir');
  fs.symlinkSync(path.join(outside, 'missing'), path.join(base, 'dangling-leaf'));
  fs.writeFileSync(path.join(base, 'plain.txt'), 'x');
  const attacks = [
    '../outside/secret.txt', 'sub/../../outside/secret.txt', '..\\outside\\secret.txt',
    'sub\\..\\..\\outside\\secret.txt', 'ok.txt\0.wav', `${'D:'}\\outside\\secret.txt`,
    `${'C:'}drive-rel.txt`, '\\\\srv\\share\\secret.txt', outside, path.join(siblingPrefix, 'x.txt'), 'esc-file',
    'esc-dir/missing.txt', 'dangling-leaf', 'dangling-leaf/child.txt', 'plain.txt/child.txt',
  ];
  for (const bad of attacks) assert.throws(() => resolveContainedPath(base, bad), { code: 'security.path-escape' });
  if (process.platform !== 'win32') {
    fs.symlinkSync(outside, path.join(base, 'safe\\link'));
    assert.throws(() => resolveContainedPath(base, 'safe\\link'), { code: 'security.path-escape' });
  }
  for (const mut of [null, undefined, {}, ['a'], 123, true, '', '   ']) {
    assert.throws(() => resolveContainedPath(base, mut), { code: 'security.path-escape' });
    assert.throws(() => resolveContainedPath(mut, 'ok.txt'), { code: 'security.path-escape' });
  }
  assert.throws(() => resolveContainedPath(path.join(base, 'dangling-leaf', 'sub'), 'a.wav'), { code: 'security.path-escape' });
});

test('atomicWriteFileSync: 原子写入、fsync、覆盖与零残片清理，拒绝符号链接目标及任意层级祖先目录', (t) => {
  const sb = makeSandbox(t), base = fs.realpathSync(sb.base), outside = fs.realpathSync(sb.outside);
  const dest = path.join(base, 'state.json');
  assert.equal(atomicWriteFileSync(dest, '{"v":1}', { fsync: true }), path.resolve(dest));
  assert.equal(fs.readFileSync(dest, 'utf8'), '{"v":1}');
  atomicWriteFileSync(dest, new Uint8Array([1, 2, 3, 4]));
  assert.deepEqual([...fs.readFileSync(dest)], [1, 2, 3, 4]);
  assert.deepEqual(fs.readdirSync(base).filter((n) => n.endsWith('.tmp')), []);
  const symTarget = path.join(base, 'sym-out.txt');
  fs.symlinkSync(path.join(outside, 'pwn.txt'), symTarget);
  assert.throws(() => atomicWriteFileSync(symTarget, 'evil'), { code: 'security.path-escape' });
  assert.equal(fs.existsSync(path.join(outside, 'pwn.txt')), false);
  const symParent = path.join(base, 'sym-parent');
  fs.symlinkSync(outside, symParent, 'dir');
  assert.throws(() => atomicWriteFileSync(path.join(symParent, 'pwn.txt'), 'evil'), { code: 'security.path-escape' });
  assert.equal(fs.readdirSync(outside).length, 0);
  const outsideSub = path.join(outside, 'sub'); fs.mkdirSync(outsideSub);
  fs.writeFileSync(path.join(outsideSub, 'keep.txt'), 'keep');
  assert.throws(() => atomicWriteFileSync(path.join(symParent, 'sub', 'state'), 'evil'), { code: 'security.path-escape' });
  assert.throws(() => atomicWriteFileSync(path.join(symParent, 'sub', 'keep.txt'), 'evil'), { code: 'security.path-escape' });
  assert.equal(fs.existsSync(path.join(outsideSub, 'state')), false);
  assert.equal(fs.readFileSync(path.join(outsideSub, 'keep.txt'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(outsideSub), ['keep.txt']);
  const dirTarget = path.join(base, 'dir-dest');
  fs.mkdirSync(dirTarget);
  assert.throws(() => atomicWriteFileSync(dirTarget, 'x'), { code: 'EISDIR' });
  assert.throws(() => atomicWriteFileSync(dest, { bad: true }), TypeError);
  assert.deepEqual(fs.readdirSync(base).filter((n) => n.endsWith('.tmp')), []);
});

test('createTrustedStamp: 签章隔离封堵 JSON、展开拷贝、原型继承、符号窃取、getter 重入、嵌套篡改与跨签章伪造', () => {
  const stampA = createTrustedStamp('audio-lock'), stampB = createTrustedStamp('audio-lock');
  let getterHits = 0;
  const raw = {
    cacheDir: '/safe/cache',
    nested: { dir: '/safe/sub', tags: ['a', { id: 1 }] },
    get dynamic() { getterHits += 1; return `v${getterHits}`; },
  };
  const sealed = stampA.seal(raw);
  assert.equal(stampA.isTrusted(sealed), true);
  assert.equal(stampB.isTrusted(sealed), false);
  assert.equal(Object.isFrozen(sealed), true);
  assert.equal(Object.isFrozen(sealed.nested), true);
  assert.equal(Object.isFrozen(sealed.nested.tags), true);
  assert.equal(Object.isFrozen(sealed.nested.tags[1]), true);
  raw.cacheDir = '/mutated';
  raw.nested.dir = '/evil';
  raw.nested.tags[0] = 'mutated';
  raw.nested.tags[1].id = 999;
  raw.nested.tags.push('extra');
  assert.equal(sealed.cacheDir, '/safe/cache');
  assert.equal(sealed.nested.dir, '/safe/sub');
  assert.deepEqual(sealed.nested.tags, ['a', { id: 1 }]);
  assert.throws(() => { sealed.nested.dir = '/evil'; }, TypeError);
  assert.throws(() => { sealed.nested.tags.push('x'); }, TypeError);
  assert.equal(sealed.dynamic, 'v1');
  assert.equal(sealed.dynamic, 'v1');
  assert.equal(getterHits, 1);
  const protoForge = Object.freeze(Object.defineProperty(Object.create(sealed), 'cacheDir', { value: '/evil', enumerable: true }));
  const [leakedSym] = Object.getOwnPropertySymbols(sealed);
  const symForge = Object.freeze(Object.defineProperty({ cacheDir: '/evil' }, leakedSym, { value: true }));
  for (const fake of [raw, JSON.parse(JSON.stringify(sealed)), { ...sealed }, Object.assign({}, sealed), protoForge, symForge, null, undefined, [], 's', 42]) {
    assert.equal(stampA.isTrusted(fake), false);
  }
  assert.throws(() => createTrustedStamp(''), TypeError);
  assert.throws(() => stampA.seal(null), TypeError);
  assert.throws(() => stampA.seal(['a']), TypeError);
});

test('atomicWriteFileSync: 不经 realpathSync 预处理直接写系统 os.tmpdir()，并验证 stopAt 受控软链工作区边界', (t) => {
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-raw-tmp-'));
  t.after(() => fs.rmSync(rawRoot, { recursive: true, force: true }));
  const rawDest = path.join(rawRoot, 'direct.json');
  assert.equal(atomicWriteFileSync(rawDest, '{"raw":true}'), path.resolve(rawDest));
  assert.equal(fs.readFileSync(rawDest, 'utf8'), '{"raw":true}');

  const realWs = path.join(rawRoot, 'real-ws'), outside = path.join(rawRoot, 'outside');
  fs.mkdirSync(path.join(realWs, 'sub'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  const wsLink = path.join(rawRoot, 'ws-link');
  fs.symlinkSync(realWs, wsLink, 'dir');
  const nestedLink = path.join(wsLink, 'nested-link');
  fs.symlinkSync(outside, nestedLink, 'dir');
  const symLeaf = path.join(wsLink, 'sym-leaf.txt');
  fs.symlinkSync(path.join(outside, 'leaf.txt'), symLeaf);

  assert.throws(() => atomicWriteFileSync(path.join(wsLink, 'blocked.json'), 'x'), { code: 'security.path-escape' });
  const rootOut = path.join(wsLink, 'root.json'), subOut = path.join(wsLink, 'sub', 'child.json');
  atomicWriteFileSync(rootOut, '{"scope":"root"}', { stopAt: wsLink });
  atomicWriteFileSync(subOut, '{"scope":"sub"}', { stopAt: wsLink });
  assert.equal(fs.readFileSync(path.join(realWs, 'root.json'), 'utf8'), '{"scope":"root"}');
  assert.equal(fs.readFileSync(path.join(realWs, 'sub', 'child.json'), 'utf8'), '{"scope":"sub"}');
  assert.throws(() => atomicWriteFileSync(path.join(nestedLink, 'pwn.json'), 'evil', { stopAt: wsLink }), { code: 'security.path-escape' });
  assert.throws(() => atomicWriteFileSync(symLeaf, 'evil', { stopAt: wsLink }), { code: 'security.path-escape' });
  assert.throws(() => atomicWriteFileSync(wsLink, 'evil', { stopAt: wsLink }), { code: 'security.path-escape' });
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('isDarwinCanonicalAlias & hasSymlinkAncestor: 仅 Darwin 根级规范系统软链豁免，用户软链与异常指向 100% 拦截', () => {
  const canonicalReal = (p) => ({ '/var': '/private/var', '/tmp': '/private/tmp', '/etc': '/private/etc' }[p] ?? p);
  assert.equal(isDarwinCanonicalAlias('/var', { platform: 'darwin', realpathFn: canonicalReal }), true);
  assert.equal(isDarwinCanonicalAlias('/tmp', { platform: 'darwin', realpathFn: canonicalReal }), true);
  assert.equal(isDarwinCanonicalAlias('/etc', { platform: 'darwin', realpathFn: canonicalReal }), true);
  assert.equal(isDarwinCanonicalAlias('/var', { platform: 'darwin', realpathFn: () => '/evil' }), false);
  assert.equal(isDarwinCanonicalAlias('/var/folders/x/user-link', { platform: 'darwin', realpathFn: () => '/private/var/folders/x/real' }), false);
  assert.equal(isDarwinCanonicalAlias('/var', { platform: 'linux', realpathFn: canonicalReal }), false);
  assert.equal(isDarwinCanonicalAlias('/var', { platform: 'win32', realpathFn: canonicalReal }), false);
  assert.equal(isDarwinCanonicalAlias('/var', { platform: 'darwin', realpathFn: () => { throw new Error('ENOENT'); } }), false);
  if (process.platform !== 'win32') {
    const mkLstat = (links) => (p) => ({ isSymbolicLink: () => links.has(p) });
    assert.equal(
      hasSymlinkAncestor('/var/folders/x/out.json', { platform: 'darwin', lstatFn: mkLstat(new Set(['/var'])), realpathFn: canonicalReal }),
      false,
    );
    assert.equal(
      hasSymlinkAncestor('/var/folders/x/user-link/out.json', {
        platform: 'darwin', lstatFn: mkLstat(new Set(['/var', '/var/folders/x/user-link'])), realpathFn: canonicalReal,
      }),
      true,
    );
    assert.equal(
      hasSymlinkAncestor('/var/folders/x/out.json', { platform: 'darwin', lstatFn: mkLstat(new Set(['/var'])), realpathFn: () => '/evil' }),
      true,
    );
    assert.equal(
      hasSymlinkAncestor('/var/folders/x/out.json', { platform: 'linux', lstatFn: mkLstat(new Set(['/var'])), realpathFn: canonicalReal }),
      true,
    );
  }
});
