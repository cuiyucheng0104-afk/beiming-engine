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

test('登记没有矛盾，每一类都有条目，自研风格都带出片入口，标签保序去重无重复', () => {
  assert.deepEqual(data.problems, []);
  for (const k of KINDS) assert.ok(data.counts[k] > 0, `${k} 一条也没有`);
  const own = data.items.filter(it => it.kind === 'style' && it.sub === 'bm');
  assert.ok(own.length >= 33);
  for (const s of own) assert.ok(fs.existsSync(path.join(ROOT, s.entry)), `${s.id} 缺 ${s.entry}`);
  const dupTags = data.items.filter(it => Array.isArray(it.tags) && new Set(it.tags).size !== it.tags.length).map(it => `${it.id}:${JSON.stringify(it.tags)}`);
  assert.deepEqual(dupTags, [], `总目录存在重复标签：${dupTags.slice(0, 5).join('；')}`);
  assert.deepEqual(byId('card:asset.craft-plate-landmarks').tags, ['asset', 'data']);
  assert.deepEqual(byId('template:d').tags, ['d-pathtrace', 'pathtrace']);
});

test('自家内容引用的文件都在：风格卡、卡、路线模版、影片顺着引用走不到缺失的文件', () => {
  assert.deepEqual(dangling(ROOT, data.items), []);
  // 路线模版的引用按“复制到 films/<名字>/ 之后”的位置解析，所以能走到引擎文件
  assert.ok(filesOf(ROOT, byId('template:a')).files.includes('engine/core/clock.js'));
  // 页面直接挂的脚本（<script src>）、.ts 源码里的引用也要顺着走；路线模版带上自己的手册
  assert.ok(filesOf(ROOT, byId('style:sy/01-handdrawn')).files.includes('cases/vendor/sy-style-100/lib/core.js'));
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

test('取：自研风格卡取到空目录后，瘦身无桶依赖且零 npm 依赖直接跑通自带自检', () => {
  for (const [id, entry, selftest] of [
    ['style:bm/flatbed-pen-plotter', 'beiming/cards/motion/craft-style-flatbed-pen-plotter/comp.mjs', 'beiming/cards/motion/craft-style-flatbed-pen-plotter/selftest.test.mjs'],
    ['style:bm/brush-bleed-rice', 'beiming/cards/two-d/craft-style-brush-bleed-rice/comp.mjs', 'beiming/cards/two-d/craft-style-brush-bleed-rice/selftest.test.mjs'],
  ]) {
    const to = tmp();
    const { files, needs } = get(ROOT, byId(id), to);
    assert.ok(files.includes(entry));
    assert.deepEqual(needs, [], `${id} 自检不应依赖 ajv/yaml 等外部 npm 包，收到 ${JSON.stringify(needs)}`);
    assert.ok(files.length <= 16, `${id} 取出的文件应瘦身（<=16），实际 ${files.length} 个`);
    for (const bloat of ['beiming/cards/index.mjs', 'beiming/cards/registry.mjs', 'beiming/cards/sweep.mjs', 'beiming/cards/priors.mjs', 'beiming/cards/validate-card.mjs']) {
      assert.ok(!files.includes(bloat), `${id} 不应拖出 ${bloat}`);
    }
    // 干净空目录、无 node_modules，直接跑通自检
    const run = spawnSync(process.execPath, ['--test', selftest], { cwd: to, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    fs.rmSync(to, { recursive: true, force: true });
  }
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

test('打包：许可与第三方清单清洁、安装态 CLI 零路径泄露、包内 0 相对 Markdown 断链', () => {
  const to = path.join(tmp(), 'beiming-engine');
  const { files, pkg } = pack(ROOT, to, { version: '0.0.0-test' });
  assert.equal(pkg.name, 'beiming-engine');
  assert.equal(pkg.bin['beiming-engine'], 'tools/content.mjs');
  assert.equal(pkg.license, 'MIT', '包内全为 MIT，package.json 应使用合法 SPDX 表达式');
  assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.peerDependencies, '内容包不声明依赖：出片工具的依赖不许写进来，取出的东西用到哪个包由 get 报出来');
  for (const f of ['LICENSE', 'THIRD-PARTY.md', 'LICENSES/MIT.txt', OUT, 'tools/content.mjs']) assert.ok(files.includes(f), `包里缺 ${f}`);
  for (const unused of [
    'LICENSES/LicenseRef-AllRightsReserved.txt', 'LICENSES/LicenseRef-Casebook-Archive.txt',
    'LICENSES/CC-BY-4.0.txt', 'LICENSES/CC0-1.0.txt', 'LICENSES/OFL-1.1.txt', 'cases/NOTICES.md',
  ]) {
    assert.ok(!files.includes(unused) && !fs.existsSync(path.join(to, unused)), `包里不应带入无关许可/归档文件 ${unused}`);
  }
  assert.ok(!files.some(f => f.startsWith('cases/source/') || f.startsWith('films/') || f.startsWith('node_modules/')), '案例归档、影片工程和依赖不进包');
  // 两套外部风格库的快照不进包，也不进包里的总目录；手册改编自上游 MIT 文档（routes/directing/SOURCES.md），许可全文照旧随包
  assert.ok(!files.some(f => f.startsWith('cases/vendor/')), '外部风格库快照不进包');
  const packed = JSON.parse(fs.readFileSync(path.join(to, OUT), 'utf8'));
  assert.ok(!packed.items.some(it => it.path.startsWith('cases/vendor/')), '包里的总目录不列快照条目');
  assert.ok(!packed.items.some(it => Array.isArray(it.tags) && new Set(it.tags).size !== it.tags.length), '包里总目录不能有重复标签');
  assert.equal(pkg.beimingContent.counts.style, packed.items.filter(it => it.kind === 'style').length);
  for (const f of ['docs/rights/third-party-notices/LemoLab-MIT.txt', 'docs/rights/third-party-notices/XIAOXIONG-MIT.txt', 'docs/rights/third-party-notices/three-MIT.txt']) {
    assert.ok(files.includes(f), `包里缺 ${f}`);
  }

  // 包内 THIRD-PARTY.md 与实际打包材料一致，保留真实第三方署名且不列包内不存在的仓库资产
  const thirdParty = fs.readFileSync(path.join(to, 'THIRD-PARTY.md'), 'utf8');
  for (const keep of ['David Hoskins', 'engine/shade/noise.glsl.js', 'LemoLab', 'LemoLab-MIT.txt', 'XIAOXIONG-MIT.txt', 'three-MIT.txt', 'petergpt']) {
    assert.ok(thirdParty.includes(keep), `包内 THIRD-PARTY.md 缺少真实署名 ${keep}`);
  }
  for (const absent of ['assets/', 'media/', 'site/assets/', 'cases/vendor/', 'cases/source/', 'Salamander', 'MuldjordKit', 'VoxCPM2', 'GSAP']) {
    assert.ok(!thirdParty.includes(absent), `包内 THIRD-PARTY.md 不应列出包内不存在的仓库资产 ${absent}`);
  }

  // 包内全部 .md 文件 0 处相对 Markdown 断链，且改写后的 GitHub 链接都指向真实仓库路径
  const mdFiles = [];
  const walkMd = rel => {
    for (const e of fs.readdirSync(path.join(to, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walkMd(r);
      else if (e.name.endsWith('.md')) mdFiles.push(r);
    }
  };
  walkMd('');
  const mdToken = /(`+)(?:(?!\1)[\s\S])*\1|(!?\[(?:`[^`\n]*`|\\.|[^\]\n])*\])\((<[^>]+>|[^)\s]+)([^)]*)\)/g;
  const ghPrefix = 'https://github.com/cuiyucheng0104-afk/beiming-engine/';
  const brokenLinks = [], badGhLinks = [];
  let keptRelative = 0, rewrittenGh = 0;
  for (const f of mdFiles) {
    let inFence = false;
    for (const [idx, line] of fs.readFileSync(path.join(to, f), 'utf8').split('\n').entries()) {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      for (const m of line.matchAll(mdToken)) {
        if (m[1]) continue;
        const raw = m[3].replace(/^<|>$/g, '');
        if (/^(mailto:|#)/i.test(raw)) continue;
        if (/^https?:\/\//i.test(raw)) {
          if (raw.startsWith(`${ghPrefix}blob/main/`) || raw.startsWith(`${ghPrefix}tree/main/`)) {
            rewrittenGh++;
            const repoRel = decodeURI(raw.replace(new RegExp(`^${ghPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:blob|tree)/main/`), '').split('#')[0]);
            if (!fs.existsSync(path.join(ROOT, repoRel))) badGhLinks.push(`${f}:${idx + 1} -> ${raw}`);
          }
          continue;
        }
        const [noHash] = raw.split('#');
        if (!noHash) continue;
        if (noHash.startsWith('/')) { brokenLinks.push(`${f}:${idx + 1} -> ${raw}`); continue; }
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(f), noHash));
        if (target.startsWith('..') || !fs.existsSync(path.join(to, target))) brokenLinks.push(`${f}:${idx + 1} -> ${raw}`);
        else keptRelative++;
      }
    }
  }
  assert.deepEqual(brokenLinks, [], `包内存在相对 Markdown 断链：${brokenLinks.slice(0, 8).join('；')}`);
  assert.deepEqual(badGhLinks, [], `包内改写后的 GitHub 链接指向不存在的仓库路径：${badGhLinks.slice(0, 8).join('；')}`);
  assert.ok(keptRelative > 500, `包内应保留已入包文件的相对链接（实际 ${keptRelative}）`);
  assert.ok(rewrittenGh >= 100, `未入包仓库路径应改写为 GitHub 链接（实际 ${rewrittenGh}）`);

  assert.throws(() => pack(ROOT, to), /不是空的/);
  const cli = (...args) => spawnSync(process.execPath, [path.join(to, 'tools/content.mjs'), ...args], { cwd: tmp(), encoding: 'utf8' });
  const assertNoHostPath = (text, label) => {
    assert.ok(!text.includes(to) && !text.includes(fs.realpathSync(to)), `${label} 泄露了安装目录绝对路径：${text}`);
    assert.ok(!/(?:\/(?:private|Users|var|tmp|home)\/|[A-Za-z]:\\)/.test(text), `${label} 泄露了宿主机绝对路径：${text}`);
  };

  // 安装态无参数：打印帮助并退出 0，不泄露绝对路径
  const noArg = cli();
  assert.equal(noArg.status, 0, noArg.stderr);
  assert.match(noArg.stdout, /用法：/);
  assert.match(noArg.stdout, /beiming-engine find/);
  assert.equal(noArg.stderr, '');
  assertNoHostPath(noArg.stdout, '安装态无参数 stdout');

  const found = cli('find', '绘图仪', '--json');
  assert.equal(found.status, 0, found.stderr);
  assert.equal(JSON.parse(found.stdout).data.candidates[0].id, 'style:bm/flatbed-pen-plotter');
  const ink = JSON.parse(cli('find', '水墨', '--kind', 'style', '--json').stdout).data.candidates[0].id;
  assert.match(ink, /^style:bm\//, '包里搜水墨，排第一的是自研风格');

  // 安装态未知编号与缺参提示应写 beiming-engine，不写 node tools/content.mjs
  const unknown = cli('get', 'style:sy/18-ink', '--to', path.join(tmp(), 'sy'));
  assert.equal(unknown.status, 2, '快照条目在包里查无此号（用法错误）');
  assert.match(unknown.stderr, /beiming-engine find/);
  assert.ok(!unknown.stderr.includes('node tools/content.mjs'), `安装态提示不应写死 node tools/content.mjs：${unknown.stderr}`);
  const noTo = cli('get', 'style:bm/flatbed-pen-plotter');
  assert.equal(noTo.status, 2);
  assert.match(noTo.stderr, /beiming-engine get/);
  assert.ok(!noTo.stderr.includes('node tools/content.mjs'));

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

  // 安装态 --check 与 pack 仍退出 3，但错误信息脱敏不泄露宿主机绝对路径
  const chk = cli('--check');
  assert.equal(chk.status, 3, '包里没有登记表，生成与核对要回仓库做');
  assertNoHostPath(chk.stderr, '安装态 --check stderr');
  const pk = cli('pack', '--to', path.join(tmp(), 'repack'));
  assert.equal(pk.status, 3);
  assertNoHostPath(pk.stderr, '安装态 pack stderr');
  fs.rmSync(path.dirname(to), { recursive: true, force: true });
});
