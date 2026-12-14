#!/usr/bin/env node
// 内容总目录：把散在各处登记表里的风格、卡、手册、路线模版、案例、影片汇成一份，供 agent 找和取。只读现有登记表，不另存一份事实。
//   node tools/content.mjs                        重写 content/catalog.json（生成物，别手改）
//   node tools/content.mjs --check                只核对：总目录是否与各登记表一致、登记有没有矛盾、自家内容引用的文件是否都在（不写文件）
//   node tools/content.mjs find <关键词…> [--kind style|card|manual|template|case|film] [--top 8]
//   node tools/content.mjs get <编号> --to <空目录> 把这一条和它顺着相对引用用到的文件拷过去，保留仓库内的相对路径
//   通用：命令约定见 docs/CLI.md（tools/lib/cli.mjs）。
// 退出码：0 成功；2 用法错误；3 缺数据源；4 核对不通过（总目录过期或登记有矛盾）。
//
// 数据来源（只读）：
//   routes/c-style/styles.json                      外部 86 式（由 tools/c-styles.mjs 生成）
//   routes/directing/craft/styles/catalog.json      自研 33 式；每式的代码在同名卡目录 beiming/cards/*/craft-style-<名字>/
//   beiming/cards/**/card.json                      卡
//   routes/directing/**/*.md                        导演与工艺手册
//   routes/routes.json                              四条路线与模版
//   cases/catalog.json                              案例归档
//   films/*/film.json                               影片工程
// 输出不含时间戳：同一份仓库重跑逐字节一致。
import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CliError, defineCommand, isMain, runCli, sha256 } from './lib/cli.mjs';
import { readFilmDocument } from './lib/film-json.mjs';
import { readRegistry } from './lib/routes.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'content/catalog.json';
export const KINDS = ['style', 'card', 'manual', 'template', 'case', 'film'];
const KIND_NAME = { style: '风格', card: '卡', manual: '手册', template: '路线模版', case: '案例', film: '影片' };
const SKIP_DIRS = new Set(['node_modules', 'out', '.git']);

const posix = path.posix;
const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const clip = (s, n = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
/** 按名字排序递归列文件，保证输出稳定。 */
function walk(root, rel, hit = () => true, out = []) {
  const entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const e of entries) {
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(root, `${rel}/${e.name}`, hit, out); } else if (hit(e.name)) out.push(`${rel}/${e.name}`);
  }
  return out;
}

/** 汇总全部内容条目；problems 是登记本身的矛盾（编号重复、路径不存在、风格没有对应的卡）。 */
export function collect(root = ROOT) {
  const items = [], problems = [];
  const add = it => items.push(Object.fromEntries(Object.entries(it).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))));
  const strs = list => list.filter(v => typeof v === 'string' && v);

  const ext = readJson(root, 'routes/c-style/styles.json');
  const lib = new Map(ext.libraries.map(l => [l.id, l]));
  for (const s of ext.styles) {
    const l = lib.get(s.library);
    add({
      id: `style:${s.id}`, kind: 'style', sub: s.library, title: strs([s.name?.zh, s.name?.en]).join(' · '), summary: clip(s.line?.zh || s.essence),
      tags: strs([s.code, s.category?.zh, s.category?.en, ...(s.uses ?? []), ...(s.surfaces ?? [])]),
      path: `${l.path}/${s.upstreamPath}`, made: s.case?.id, license: l.license, notice: [`${l.path}/LICENSE`, 'cases/NOTICES.md'],
    });
  }

  const cardDirs = walk(root, 'beiming/cards', n => n === 'card.json').map(f => posix.dirname(f));
  const dirByName = new Map(cardDirs.map(d => [posix.basename(d), d]));
  const own = readJson(root, 'routes/directing/craft/styles/catalog.json');
  const ownSlugs = new Set(own.styles.map(s => s.id.split('/')[1]));
  for (const s of own.styles) {
    const dir = dirByName.get(`craft-style-${s.id.split('/')[1]}`);
    if (!dir) { problems.push(`自研风格 ${s.id} 没有同名的卡目录 craft-style-${s.id.split('/')[1]}`); continue; }
    add({
      id: `style:${s.id}`, kind: 'style', sub: 'bm', title: s.name, summary: clip(s.colorRoleSummary),
      tags: strs([s.family, ...(s.keywords ?? []), ...(s.surfaces ?? [])]), path: dir, entry: `${dir}/comp.mjs`, doc: `routes/directing/craft/styles/${s.doc}#${s.anchor}`,
    });
  }

  for (const dir of cardDirs) {
    const c = readJson(root, `${dir}/card.json`), name = posix.basename(dir);
    const sub = name.startsWith('craft-style-') && ownSlugs.has(name.slice('craft-style-'.length)) ? 'style' : name.startsWith('craft-') ? 'craft' : 'tech';
    add({
      id: `card:${c.id}`, kind: 'card', sub, title: c.title, summary: clip(c.intent), tags: strs([c.kind, dir.split('/')[2], ...(c.livesIn ?? [])]),
      path: dir, status: c.status?.[0]?.level,
    });
  }

  for (const f of walk(root, 'routes/directing', n => n.endsWith('.md'))) {
    const lines = fs.readFileSync(path.join(root, f), 'utf8').split('\n');
    const title = (lines.find(l => /^#\s/.test(l)) ?? f).replace(/^#\s+/, '').trim();
    const first = lines.find(l => l.trim() && !/^[#>|\-*<`![]/.test(l.trim()));
    add({ id: `manual:${f.slice('routes/directing/'.length, -'.md'.length)}`, kind: 'manual', title, summary: clip(first), path: f });
  }

  const registry = readRegistry(root);
  if (registry.error) problems.push(registry.error);
  for (const r of registry.raw?.routes ?? []) {
    add({ id: `template:${r.id}`, kind: 'template', sub: r.slug, title: r.label, summary: clip(r.summary), tags: strs([...(r.aliases ?? []), r.backend]), path: r.template, doc: r.manual, mount: 'films/<名字>' });
  }

  for (const c of readJson(root, 'cases/catalog.json').cases) {
    add({
      id: `case:${c.id}`, kind: 'case', sub: c.group, title: c.displayTitle || c.title, summary: clip(c.summary), path: `cases/source/${c.id}`, doc: `cases/entries/${c.id}.md`,
      status: c.status, license: c.rights?.license, clearance: c.rights?.clearance,
    });
  }

  for (const name of fs.readdirSync(path.join(root, 'films')).sort()) {
    if (!fs.existsSync(path.join(root, 'films', name, 'film.json'))) continue;
    const f = readFilmDocument(path.join(root, 'films', name, 'film.json')).value;
    add({ id: `film:${name}`, kind: 'film', sub: f.route, title: f.title, path: `films/${name}` });
  }

  const seen = new Set();
  for (const it of items) {
    if (seen.has(it.id)) problems.push(`编号重复：${it.id}`);
    seen.add(it.id);
    if (!fs.existsSync(path.join(root, it.path))) problems.push(`${it.id} 的路径不存在：${it.path}`);
  }
  const counts = Object.fromEntries(KINDS.map(k => [k, items.filter(it => it.kind === k).length]));
  return { items, counts, problems };
}

/** 一条一行，改一条只动一行。 */
export function render({ items, counts }) {
  const head = { schemaVersion: 1, generatedBy: 'node tools/content.mjs', note: '生成物，别手改；登记表变了就重跑，node tools/content.mjs --check 核对。', counts };
  return `${JSON.stringify(head).slice(0, -1)},"items":[\n${items.map(it => JSON.stringify(it)).join(',\n')}\n]}\n`;
}

/** 按标题、编号、标签、说明打分；同分时风格排在卡前面。 */
export function find(items, words, { kind = null, top = 8 } = {}) {
  const ws = words.map(w => w.toLowerCase()).filter(Boolean);
  return items.filter(it => !kind || it.kind === kind).map(it => {
    const hay = [[it.title, 5], [it.id, 4], [(it.tags ?? []).join(' '), 3], [it.summary ?? '', 1]];
    const score = ws.reduce((n, w) => n + hay.reduce((m, [t, weight]) => m + (String(t).toLowerCase().includes(w) ? weight : 0), 0), 0);
    return { ...it, score };
  }).filter(r => r.score > 0)
    .sort((a, b) => b.score - a.score || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || (a.id < b.id ? -1 : 1))
    .slice(0, top);
}

const ALIAS = { '@engine/': 'engine/', '@film/': 'src/' }; // 影片页面的 importmap 约定（engine/render/README.md）
const IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"\n]+)['"]/g;
/** files：这一条自己的文件加上顺着相对引用连带用到的文件（仓库内相对路径）；needs：用到的 npm 包名，取出后要自己装；missing：引用了但仓库里没有的文件。 */
export function filesOf(root, item) {
  const own = fs.statSync(path.join(root, item.path)).isDirectory() ? walk(root, item.path) : [item.path];
  // 路线模版里的相对引用是按“复制到 mount 之后”的位置写的（npm run new 做这一步），解析时按那个位置算
  const at = f => (item.mount && f.startsWith(`${item.path}/`) ? item.mount + f.slice(item.path.length) : f);
  const seen = new Set(), needs = new Set(), missing = new Set(), stack = [...own.map(f => [f, null]), ...(item.notice ?? []).map(f => [f, null])];
  while (stack.length) {
    const [f, from] = stack.pop();
    if (seen.has(f)) continue;
    if (!fs.existsSync(path.join(root, f))) { missing.add(`${f}（被 ${from} 引用）`); continue; }
    seen.add(f);
    if (!/\.(mjs|js|html)$/.test(f)) continue;
    // shortcut: 用正则认 import，注释行直接跳过；遇到跨行拼出来的路径会漏，真出现漏报再换成语法解析
    const code = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const [, spec] of code.matchAll(IMPORT)) {
      const alias = Object.keys(ALIAS).find(a => spec.startsWith(a));
      if (alias) stack.push([ALIAS[alias] + spec.slice(alias.length), f]);
      else if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(at(f)), spec));
        if (!target.startsWith('..')) stack.push([item.mount && target.startsWith(`${item.mount}/`) ? item.path + target.slice(item.mount.length) : target, f]);
      } else if (!spec.startsWith('node:') && !spec.startsWith('/') && !builtinModules.includes(spec)) {
        needs.add(spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/'));
      }
    }
  }
  return { files: [...seen].sort(), needs: [...needs].sort(), missing: [...missing].sort() };
}

/** 自家内容（风格卡、卡、路线模版、影片）里引用了却不在仓库里的文件。归档案例与第三方快照不查：它们本来就不是可直接运行的工程。 */
export function dangling(root, items) {
  return items.filter(it => !it.path.startsWith('cases/')).flatMap(it => filesOf(root, it).missing.map(m => `${it.id} 缺 ${m}`));
}

export function get(root, item, to) {
  // 案例的归档源码带还原标记、授权范围各不相同，一律走已有的还原命令（它按授权范围把关），这里不另拷一份
  if (item.kind === 'case') {
    throw new CliError('usage.case-restore', `${item.id} 是归档案例，不在这里取`, `还原用 npm run cases:restore -- ${item.id.slice('case:'.length)}；只看说明读 ${item.doc}`);
  }
  if (fs.existsSync(to) && fs.readdirSync(to).length) throw new CliError('usage.target-not-empty', `目标目录不是空的：${to}`, '换一个空目录，免得盖掉已有文件');
  const res = filesOf(root, item);
  for (const f of res.files) {
    const dst = path.join(to, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(root, f), dst);
  }
  return res;
}

// ———————————————————————————— 命令行（docs/CLI.md，tools/lib/cli.mjs） ————————————————————————————
export const command = defineCommand({
  name: 'content',
  summary: '内容总目录：生成、核对（--check）、找（find）、取（get）',
  usage: [
    'node tools/content.mjs [--check]',
    'node tools/content.mjs find <关键词…> [--kind style|card|manual|template|case|film] [--top 8]',
    'node tools/content.mjs get <编号> --to <空目录>',
  ],
  description: [
    `不带参数：按各登记表重写 ${OUT}（生成物，别手改）。`,
    '--check：只核对总目录是否最新、登记有没有矛盾、自家内容引用的文件是否都在，不写文件。',
    'find：按标题、编号、标签、说明给候选打分排序（多个词取并集）。',
    'get：把这一条和它顺着相对引用用到的文件拷到空目录，保留仓库内的相对路径；案例不在这里取，走 npm run cases:restore。',
  ],
  positionals: [{ name: 'words', label: '[find <关键词…> | get <编号>]', describe: '第一个词写 find 或 get', required: false, variadic: true }],
  options: {
    check: { type: 'boolean', describe: '只核对，不写文件（过期或登记矛盾时退出码 4）' },
    kind: { type: 'string', arg: '<类别>', choices: KINDS, describe: 'find：只要这一类' },
    top: { type: 'integer', arg: '<数>', min: 1, default: 8, example: 8, describe: 'find：最多给几个候选（默认 8）' },
    to: { type: 'string', arg: '<空目录>', describe: 'get：取到哪个目录' },
  },
  exitCodes: { 0: '成功', 2: '用法错误', 3: '缺数据源（登记表不在）', 4: '核对不通过（总目录过期或登记矛盾）' },
  examples: [
    'node tools/content.mjs --check',
    'node tools/content.mjs find 水墨 --kind style',
    'node tools/content.mjs get style:bm/flatbed-pen-plotter --to /tmp/plotter',
  ],
  async run(ctx) {
    const o = ctx.opts, [verb, ...rest] = ctx.args.words;
    if (verb && verb !== 'find' && verb !== 'get') throw new CliError('usage.extra-argument', `不认识的子命令「${verb}」`, '写成 node tools/content.mjs find <关键词…> 或 get <编号> --to <空目录>');
    let data;
    try { data = collect(); } catch (e) {
      if (e.code === 'ENOENT') throw new CliError('env.missing-source', `登记表不在：${e.path}`, '确认是在仓库检出或完整的内容包里运行');
      throw e;
    }
    if (!verb) data.problems.push(...dangling(ROOT, data.items));
    if (data.problems.length) throw new CliError('contract.data', `登记有 ${data.problems.length} 处矛盾：${data.problems.join('；')}`, '先按提示修登记表，再重跑');

    if (verb === 'find') {
      const res = find(data.items, rest, { kind: o.kind, top: o.top });
      if (!res.length) ctx.out('没有匹配的条目：换个说法，或去掉 --kind');
      for (const [i, r] of res.entries()) {
        ctx.out(`${i + 1}. ${r.id}  ${KIND_NAME[r.kind]}  ${r.title}  分 ${r.score}`);
        ctx.out(`   ${r.summary ?? ''}  →  ${r.path}`);
      }
      return { data: { candidates: res } };
    }
    if (verb === 'get') {
      const item = data.items.find(it => it.id === rest[0]);
      if (!item) throw new CliError('usage.unknown-id', `没有这个编号：${rest[0] ?? '（空）'}`, '先用 node tools/content.mjs find <关键词…> 查编号');
      if (!o.to) throw new CliError('usage.missing-option', 'get 要写 --to <空目录>', '例：node tools/content.mjs get style:bm/flatbed-pen-plotter --to /tmp/plotter');
      const to = path.resolve(o.to), { files, needs } = get(ROOT, item, to);
      ctx.out(`取出 ${item.id}：${files.length} 个文件 → ${to}`);
      ctx.out(`   这一条在 ${item.path}${item.license ? `；许可 ${item.license}，署名文件已一并带上` : ''}`);
      if (needs.length) ctx.out(`   其中有文件用到 npm 包 ${needs.join('、')}，要跑它们先在目标目录装上`);
      if (item.mount) ctx.out(`   这是路线模版：里面的引用按 ${item.mount}/ 的位置写，要先把模版目录复制到那里才能运行（仓库里用 npm run new）`);
      return { data: { id: item.id, to, files, needs } };
    }

    const txt = render(data), abs = path.join(ROOT, OUT);
    const outputs = [{ path: OUT, sha256: sha256(txt), kind: 'content-catalog' }];
    const line = KINDS.map(k => `${KIND_NAME[k]} ${data.counts[k]}`).join('、');
    if (o.check) {
      if (!fs.existsSync(abs) || fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n') !== txt) {
        throw new CliError('contract.stale', `${OUT} 不是最新（与登记表不一致，或被手改过）`, '运行 node tools/content.mjs 重新生成后一起提交');
      }
      ctx.out(`${OUT} 已是最新（${line}）`);
      return { data: data.counts, outputs };
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, txt);
    ctx.log.info(`写入 ${OUT}：${line}`);
    return { data: data.counts, outputs };
  },
});

if (isMain(import.meta.url)) runCli(command);
