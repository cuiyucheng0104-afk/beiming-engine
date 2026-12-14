// 内容总目录（tools/content.mjs）：登记自洽、总目录不过期、找得准、取出来的东西能独立跑。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collect, dangling, filesOf, find, get, KINDS, OUT, render, ROOT } from '../../tools/content.mjs';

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
});

test('提交的总目录与登记表一致', () => {
  assert.equal(fs.readFileSync(path.join(ROOT, OUT), 'utf8').replace(/\r\n/g, '\n'), render(data), `${OUT} 过期：运行 node tools/content.mjs 重新生成`);
});

test('找：按题材词搜，排第一的是对应风格', () => {
  assert.equal(find(data.items, ['绘图仪'])[0].id, 'style:bm/flatbed-pen-plotter');
  assert.equal(find(data.items, ['双重曝光'])[0].id, 'style:bm/darkroom-double-exp');
  assert.equal(find(data.items, ['水墨'])[0].id, 'style:lemo/ink-wash');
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
