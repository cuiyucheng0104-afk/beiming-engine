// 内容总目录（tools/content.mjs）：登记自洽、总目录不过期、找得准、取出来的东西能独立跑。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collect, dangling, filesOf, find, get, KINDS, OUT, pack, render, ROOT } from '../../tools/content.mjs';

const data = collect();
const byId = id => data.items.find(it => it.id === id);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'beiming-content-'));

test('登记没有矛盾，每一类都有条目，自研风格都带出片入口', () => {
  assert.deepEqual(data.problems, []);
  for (const k of KINDS) assert.ok(data.counts[k] > 0, `${k} 一条也没有`);
  const own = data.items.filter(it => it.kind === 'style' && it.sub === 'bm');
  assert.ok(own.length >= 33);
  for (const s of own) assert.ok(fs.existsSync(path.join(ROOT, s.entry)), `${s.id} 缺 ${s.entry}`);
});

test('自家内容引用的文件都在：风格卡、卡、路线模版、影片顺着引用走不到缺失的文件', () => {
  assert.deepEqual(dangling(ROOT, data.items), []);
  // 路线模版的引用按“复制到 films/<名字>/ 之后”的位置解析，所以能走到引擎文件
  assert.ok(filesOf(ROOT, byId('template:a')).files.includes('engine/core/clock.js'));
  // 页面直接挂的脚本（<script src>）、.ts 源码里的引用也要顺着走；路线模版带上自己的手册
  assert.ok(filesOf(ROOT, byId('style:sy/01-handdrawn')).files.includes('cases/vendor/sy-style-100/lib/core.js'));
  // 改写自上游的自研风格卡：文件头点名的 MIT 全文随副本一起取走
  assert.ok(filesOf(ROOT, byId('style:bm/brush-bleed-rice')).files.includes('docs/rights/third-party-notices/LemoLab-MIT.txt'));
  const d = filesOf(ROOT, byId('template:d'));
  assert.ok(d.files.includes('engine/pathtrace/index.js') && d.files.includes('routes/d-pathtrace/README.md') && d.needs.includes('@threert/scene'));
});

test('提交的总目录与登记表一致', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, OUT), 'utf8').replace(/\r\n/g, '\n'), render(data), `${OUT} 过期：运行 node tools/content.mjs 重新生成`);
});

test('找：按题材词搜，排第一的是对应风格', () => {
  assert.equal(find(data.items, ['绘图仪'])[0].id, 'style:bm/flatbed-pen-plotter');
  assert.equal(find(data.items, ['双重曝光'])[0].id, 'style:bm/darkroom-double-exp');
  assert.equal(find(data.items, ['水墨'], { kind: 'style' })[0].id, 'style:lemo/ink-wash'); // 仓库里快照仍在；包里见下面打包那条
  assert.deepEqual(find(data.items, ['水墨'], { kind: 'film' }), []);
});

test('取：自研风格卡取到空目录后，它自带的自检在那里能跑通', () => {
  const to = tmp();
  const { files, needs } = get(ROOT, byId('style:bm/flatbed-pen-plotter'), to);
  assert.ok(files.includes('beiming/cards/motion/craft-style-flatbed-pen-plotter/comp.mjs'));
  assert.ok(needs.includes('ajv'), '用到的 npm 包要报出来');
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(to, 'node_modules'), 'junction'); // 取出的副本不带依赖，测试里借仓库的
  const run = spawnSync(process.execPath, ['--test', 'beiming/cards/motion/craft-style-flatbed-pen-plotter/selftest.test.mjs'], { cwd: to, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  fs.rmSync(to, { recursive: true, force: true });
});

test('取：外部风格带上许可与署名；案例和非空目录被拒绝', () => {
  const to = tmp();
  const { files } = get(ROOT, byId('style:lemo/ink-wash'), to);
  assert.ok(files.includes('cases/vendor/lemo-opuscar/LICENSE') && files.includes('cases/NOTICES.md'));
  assert.throws(() => get(ROOT, byId('style:sy/18-ink'), to), /不是空的/);
  assert.throws(() => get(ROOT, data.items.find(it => it.kind === 'case'), tmp()), /归档案例/);
  fs.rmSync(to, { recursive: true, force: true });
});

test('找：手册末尾的搜索词收进标签，做片时的说法能搜到对应条目', () => {
  assert.equal(find(data.items, ['口型'], { kind: 'manual' })[0]?.id, 'manual:judgment/speaking-face');
  assert.equal(find(data.items, ['脚滑'], { kind: 'manual' })[0]?.id, 'manual:judgment/find-first-bad-frame');
});

test('取：页面里指向目录的相对网址不当成要拷的文件', () => {
  const to = tmp();
  const { files } = get(ROOT, byId('style:lemo/art-deco'), to); // 它的页面引用了 demo/ 目录本身
  assert.ok(files.length > 0 && files.every(f => fs.statSync(path.join(to, f)).isFile()));
  fs.rmSync(to, { recursive: true, force: true });
});

test('打包：内容包里在空目录装好后，找和取直接读总目录；案例与影片说明去仓库取', () => {
  const to = path.join(tmp(), 'beiming-engine');
  const { files, pkg } = pack(ROOT, to, { version: '0.0.0-test' });
  assert.equal(pkg.name, 'beiming-engine');
  assert.equal(pkg.bin['beiming-engine'], 'tools/content.mjs');
  assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.peerDependencies, '内容包不声明依赖：出片工具的依赖不许写进来，取出的东西用到哪个包由 get 报出来');
  for (const f of ['LICENSE', 'THIRD-PARTY.md', 'cases/NOTICES.md', OUT, 'tools/content.mjs']) assert.ok(files.includes(f), `包里缺 ${f}`);
  assert.ok(!files.some(f => f.startsWith('cases/source/') || f.startsWith('films/') || f.startsWith('node_modules/')), '案例归档、影片工程和依赖不进包');
  // 两套外部风格库的快照不进包，也不进包里的总目录；派生卡引用的上游 MIT 全文要在
  assert.ok(!files.some(f => f.startsWith('cases/vendor/')), '外部风格库快照不进包');
  const packed = JSON.parse(fs.readFileSync(path.join(to, OUT), 'utf8'));
  assert.ok(!packed.items.some(it => it.path.startsWith('cases/vendor/')), '包里的总目录不列快照条目');
  assert.equal(pkg.beimingContent.counts.style, packed.items.filter(it => it.kind === 'style').length);
  for (const f of ['docs/rights/third-party-notices/LemoLab-MIT.txt', 'docs/rights/third-party-notices/XIAOXIONG-MIT.txt']) assert.ok(files.includes(f), `包里缺 ${f}`);
  assert.throws(() => pack(ROOT, to), /不是空的/);
  const cli = (...args) => spawnSync(process.execPath, [path.join(to, 'tools/content.mjs'), ...args], { cwd: tmp(), encoding: 'utf8' });
  const found = cli('find', '绘图仪', '--json');
  assert.equal(found.status, 0, found.stderr);
  assert.equal(JSON.parse(found.stdout).data.candidates[0].id, 'style:bm/flatbed-pen-plotter');
  const ink = JSON.parse(cli('find', '水墨', '--kind', 'style', '--json').stdout).data.candidates[0].id;
  assert.match(ink, /^style:bm\//, '包里搜水墨，排第一的是自研风格');
  const inkOut = path.join(tmp(), 'ink');
  assert.equal(cli('get', ink, '--to', inkOut).status, 0);
  assert.ok(fs.existsSync(path.join(inkOut, 'docs/rights/third-party-notices/LemoLab-MIT.txt')), '派生卡取出来要带上游 MIT 全文');
  assert.equal(cli('get', 'style:sy/18-ink', '--to', path.join(tmp(), 'sy')).status, 2, '快照条目在包里查无此号（用法错误）');
  const out = path.join(tmp(), 'got');
  const got = cli('get', 'manual:judgment/speaking-face', '--to', out);
  assert.equal(got.status, 0, got.stderr);
  assert.ok(fs.existsSync(path.join(out, 'routes/directing/judgment/speaking-face.md')));
  const film = cli('get', 'film:beiming-10s', '--to', path.join(tmp(), 'film'));
  assert.equal(film.status, 3);
  assert.match(film.stderr, /只在仓库里有/);
  const kase = cli('get', data.items.find(it => it.kind === 'case').id, '--to', path.join(tmp(), 'case'));
  assert.equal(kase.status, 3);
  assert.match(kase.stderr, /cases:restore/, '案例在仓库里也不走 get，提示要给还原命令');
  assert.equal(cli('--check').status, 3, '包里没有登记表，生成与核对要回仓库做');
  fs.rmSync(path.dirname(to), { recursive: true, force: true });
});
