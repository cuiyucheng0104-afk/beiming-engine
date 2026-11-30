// 服务端签锁的显示变换：只给单张表时锁和以前逐项相同（没有 viewChain）；给了算子链（ensureViewChain 的结果）才写 viewChain，
// view 换成 5.9 的汇总哈希，别的字段不变。没有 Blender、也没有派生过的目录时 ensureViewChain 交回 null，签锁照旧用单张表。
// 执行器挑显示变换的几条路用注入的假 ensureViewChain、ensureLut 逐条走。
// 算子文件是测试现写的两个小文件，不要 Blender；临时目录跑完删掉。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { generateLock } from '../kernel/lock-gen.mjs';
import { scaffold } from './films.mjs';
import { analyticAgxCube, ensureViewChain, loadCardLibrary, lockContext } from './runtime.mjs';
import { hasSceneShots, pickView } from './work.mjs';

const sha = (b) => createHash('sha256').update(b).digest('hex');
const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-api-chain-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('签锁：只给单张表时没有 viewChain、view 是表的哈希；给了算子链写 viewChain 与汇总哈希，别的字段逐项相同', (t) => {
  const dir = temp(t), lutPath = path.join(dir, 'agx.cube');
  fs.writeFileSync(lutPath, analyticAgxCube());
  const lut = { path: lutPath, sha256: `sha256:${sha(fs.readFileSync(lutPath))}` };
  const chainDir = path.join(dir, 'agx-mhc.chain');
  fs.mkdirSync(chainDir);
  fs.writeFileSync(path.join(chainDir, '00-ops.json'), '[]\n');
  fs.writeFileSync(path.join(chainDir, '01-t.cube'), analyticAgxCube(2));
  const chain = { dir: chainDir, chain: ['00-ops.json', '01-t.cube'].map((file) => ({ file, sha256: sha(fs.readFileSync(path.join(chainDir, file))) })) };
  const film = scaffold({ id: 'f_001', template: 'title', output: { size: [16, 8], fps: '24/1', frames: 12 } }).film;
  const library = loadCardLibrary();
  const old = generateLock(film, lockContext({ rev: 1, library, lut, assets: {} }));
  assert.equal(Object.hasOwn(old, 'viewChain'), false);
  assert.deepEqual(old.view, { 'agx-mhc': lut.sha256 });
  const neu = generateLock(film, lockContext({ rev: 1, library, lut, chain, assets: {} }));
  assert.deepEqual(neu.viewChain, { 'agx-mhc': chain.chain });
  assert.deepEqual(neu.view, { 'agx-mhc': `sha256:${sha(JSON.stringify(chain.chain))}` });
  const rest = ({ view, viewChain, ...x }) => x;
  assert.deepEqual(rest(neu), rest(old));
  fs.writeFileSync(path.join(chainDir, '01-t.cube'), analyticAgxCube(3));
  assert.throws(() => lockContext({ rev: 1, library, lut, chain, assets: {} }), (e) => e.code === 'env.lib-mismatch' && /01-t\.cube/.test(e.message), '核过之后被换掉的算子文件不签进锁');
});

test('没有 Blender、也没有派生过的目录：ensureViewChain 交回 null', async (t) => {
  const prev = process.env.BEIMING_BLENDER;
  process.env.BEIMING_BLENDER = path.join(os.tmpdir(), 'no-such-blender');
  t.after(() => { if (prev === undefined) delete process.env.BEIMING_BLENDER; else process.env.BEIMING_BLENDER = prev; });
  assert.equal(await ensureViewChain(temp(t)), null);
});

test('执行器挑显示变换（pickView）：带链的锁四条路，旧锁一条路', async () => {
  const locked = [{ file: '00-ops.json', sha256: 'a'.repeat(64) }];
  const lock = { view: { 'agx-mhc': 'sha256:x' }, viewChain: { 'agx-mhc': locked } };
  const scene = [{ colorRef: 'display' }, { colorRef: 'scene' }], display = [{ colorRef: 'display' }];
  const never = () => { throw new Error('不该调用'); };
  const refused = (e) => e.code === 'env.lock-required';
  // 带链、有场景参考镜头、本机链对得上：照锁里的链，目录取本机的
  assert.deepEqual(await pickView(lock, scene, { chain: async () => ({ dir: '/d', chain: locked }), lut: never }), { viewChain: { dir: '/d', chain: locked } });
  // 带链、本机没有链；带链、本机链和锁不一致：都拒收
  await assert.rejects(pickView(lock, scene, { chain: async () => null, lut: never }), refused);
  await assert.rejects(pickView(lock, scene, { chain: async () => ({ dir: '/d', chain: [{ ...locked[0], sha256: 'b'.repeat(64) }] }), lut: never }), refused);
  // 带链、没有场景参考镜头：用不到显示变换，本机的链报什么错都不碰
  assert.deepEqual(await pickView(lock, display, { chain: never, lut: never }), {});
  // 旧锁：表的哈希对得上出片；对不上、或只有解析近似表，场景参考镜头拒收，显示参考镜头照常
  const old = { view: { 'agx-mhc': 'sha256:t' } };
  const lut = (sha256, fallback = false) => async () => ({ path: '/t.cube', sha256, fallback });
  assert.deepEqual(await pickView(old, scene, { chain: never, lut: lut('sha256:t') }), { lutPath: '/t.cube' });
  await assert.rejects(pickView(old, scene, { chain: never, lut: lut('sha256:u') }), refused);
  await assert.rejects(pickView(old, scene, { chain: never, lut: lut('sha256:t', true) }), refused);
  assert.deepEqual(await pickView(old, display, { chain: never, lut: lut('sha256:u', true) }), { lutPath: '/t.cube' });
  assert.equal(hasSceneShots([{}]), true, '没写 colorRef 的按场景参考算');
});
