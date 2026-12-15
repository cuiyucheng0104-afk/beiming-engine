#!/usr/bin/env node
// 内容总目录：把散在各处登记表里的风格、卡、手册、路线模版、案例、影片汇成一份，供 agent 找和取。只读现有登记表，不另存一份事实。
//   node tools/content.mjs                        重写 content/catalog.json（生成物，别手改）
//   node tools/content.mjs --check                只核对：总目录是否与各登记表一致、登记有没有矛盾、自家内容引用的文件是否都在（不写文件）
//   node tools/content.mjs find <关键词…> [--kind style|card|manual|template|case|film] [--top 8]
//   node tools/content.mjs get <编号> --to <空目录> 把这一条和它顺着相对引用用到的文件拷过去，保留仓库内的相对路径
//   node tools/content.mjs pack --to <空目录> [--pkg-version <版本>]  生成 npm 内容包 beiming-engine 的发布目录（风格、卡、手册、路线模版连同引用文件与署名）
//   装好的内容包里没有各登记表：find 与 get 直接读包里的 content/catalog.json；案例和影片只在仓库里有，get 会说明去哪里取。
//   通用：命令约定见 docs/CLI.md（tools/lib/cli.mjs）。
// 退出码：0 成功；2 用法错误；3 缺数据源；4 核对不通过（总目录过期或登记有矛盾）。
//
// 数据来源（只读）：
//   routes/c-style/styles.json                      外部 86 式快照（由 tools/c-styles.mjs 生成；只在仓库里，不进 npm 内容包）
//   routes/directing/craft/styles/catalog.json      自研 119 式；每式的代码在同名卡目录 beiming/cards/*/craft-style-<名字>/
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
import { headerInfo, isReuseIgnored, licenseIds, loadReuse, resolveFile } from './compliance/lib/reuse.mjs';
import { CliError, defineCommand, formatHelp, isMain, repoRel, runCli, sha256 } from './lib/cli.mjs';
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
  const add = it => {
    const norm = Array.isArray(it.tags) ? { ...it, tags: [...new Set(it.tags)] } : it;
    items.push(Object.fromEntries(Object.entries(norm).filter(([, v]) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length))));
  };
  const strs = list => list.filter(v => typeof v === 'string' && v);

  const ext = readJson(root, 'routes/c-style/styles.json');
  const lib = new Map(ext.libraries.map(l => [l.id, l]));
  for (const s of ext.styles) {
    const l = lib.get(s.library);
    add({
      id: `style:${s.id}`, kind: 'style', sub: s.library, title: strs([s.name?.zh, s.name?.en]).join(' · '), summary: clip(s.line?.zh || s.essence),
      tags: strs([s.code, s.category?.zh, s.category?.en, ...(s.uses ?? []), ...(s.surfaces ?? [])]),
      path: `${l.path}/${s.upstreamPath}`, made: s.case?.id, license: l.license, notice: [`${l.path}/LICENSE`, 'cases/NOTICES.md', ...(/CC-BY/i.test(l.license ?? '') || l.id === 'lemo' ? ['LICENSES/CC-BY-4.0.txt'] : [])],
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
    // 手册可以在任意一行写 <!-- 搜索词：口型、对口型 -->，收成标签：使用者常用的说法不一定出现在标题和第一段里
    const words = lines.flatMap(l => l.match(/^<!--\s*搜索词[:：](.+?)-->\s*$/)?.[1].split(/[、，,]/).map(w => w.trim()) ?? []);
    add({ id: `manual:${f.slice('routes/directing/'.length, -'.md'.length)}`, kind: 'manual', title, summary: clip(first), tags: strs(words), path: f });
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
const ELSEWHERE = /^engine\/native\//; // B 路线的运行时在引擎所在的仓库（D22），模版引用它是对的，这里不追也不算缺
const HTML_REF = /<(?:script|link)\b[^>]*?\s(?:src|href)\s*=\s*['"]([^'"\n#?]+)['"]/gi; // 页面直接挂的脚本与样式
/** files：这一条自己的文件加上顺着相对引用连带用到的文件（仓库内相对路径）；needs：用到的 npm 包名，取出后要自己装；missing：引用了但仓库里没有的文件。 */
export function filesOf(root, item) {
  const own = fs.statSync(path.join(root, item.path)).isDirectory() ? walk(root, item.path) : [item.path];
  // 路线模版里的相对引用是按“复制到 mount 之后”的位置写的（npm run new 做这一步），解析时按那个位置算
  const at = f => (item.mount && f.startsWith(`${item.path}/`) ? item.mount + f.slice(item.path.length) : f);
  const seen = new Set(), needs = new Set(), missing = new Set(), stack = [...own.map(f => [f, null]), ...(item.notice ?? []).map(f => [f, null]), ...(item.kind === 'template' && item.doc ? [[item.doc, null]] : [])]; // 路线模版带上它的手册
  while (stack.length) {
    const [f, from] = stack.pop();
    if (seen.has(f)) continue;
    if (!fs.existsSync(path.join(root, f))) { missing.add(`${f}（被 ${from} 引用）`); continue; }
    if (fs.statSync(path.join(root, f)).isDirectory()) continue; // 指向目录的引用（页面里的相对网址）不是要拷的文件
    seen.add(f);
    if (!/\.(mjs|js|html|ts|tsx)$/.test(f)) continue;
    // shortcut: 用正则认 import，注释行直接跳过；遇到跨行拼出来的路径会漏，真出现漏报再换成语法解析
    const code = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    // 页面写了 <base href="/"> 时地址按仓库根算；否则不带 ./ 的地址哪边（页面目录、仓库根）有文件就算哪边，两边都没有就不追
    const rootBase = f.endsWith('.html') && /<base\s+href\s*=\s*['"]\/['"]/i.test(code);
    const html = !f.endsWith('.html') ? [] : [...code.matchAll(HTML_REF)].map(m => m[1]).filter(u => !/^([a-z]+:|\/\/|\/)/i.test(u)).flatMap(u => {
      if (rootBase) { if (!posix.normalize(u).startsWith('..')) stack.push([posix.normalize(u), f]); return []; }
      if (u.startsWith('.')) return [u];
      if (fs.existsSync(path.join(root, posix.dirname(f), u))) return [`./${u}`];
      if (!posix.normalize(u).startsWith('..') && fs.existsSync(path.join(root, u))) { stack.push([posix.normalize(u), f]); return []; }
      return [];
    });
    for (const spec of [...[...code.matchAll(IMPORT)].map(m => m[1]), ...html]) {
      const alias = Object.keys(ALIAS).find(a => spec.startsWith(a));
      if (alias) stack.push([ALIAS[alias] + spec.slice(alias.length), f]);
      else if (spec.startsWith('.')) {
        const target = posix.normalize(posix.join(posix.dirname(at(f)), spec));
        if (!target.startsWith('..') && !ELSEWHERE.test(target)) stack.push([item.mount && target.startsWith(`${item.mount}/`) ? item.path + target.slice(item.mount.length) : target, f]);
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
  if (!fs.existsSync(path.join(root, item.path))) {
    throw new CliError('env.repo-only', `${item.id} 只在仓库里有，内容包里不带`, item.kind === 'case'
      ? `到仓库检出里还原：git clone ${REPO_URL}，再 npm run cases:restore -- ${item.id.slice('case:'.length)}`
      : `到仓库检出里取：git clone ${REPO_URL}，再 npm run content -- get ${item.id} --to <空目录>`);
  }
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

export const PACKAGE_NAME = 'beiming-engine';
export const REPO_URL = 'https://github.com/cuiyucheng0104-afk/beiming-engine';
const PACKED_KINDS = new Set(['style', 'card', 'manual', 'template']); // 案例走 cases:restore 按授权范围还原；影片工程只在仓库里
// 两套外部风格库的快照只留在仓库里（作品站与案例要用）；包里用参考它们重写的自研风格卡。
const SNAPSHOTS = 'cases/vendor/';
const inPackage = it => PACKED_KINDS.has(it.kind) && !String(it.path ?? '').startsWith(SNAPSHOTS);
const PACK_TOOLS = ['tools/content.mjs', 'tools/compliance/lib/reuse.mjs', 'tools/lib/cli.mjs', 'tools/lib/film-json.mjs', 'tools/lib/routes.mjs'];
const PACK_NOTICES = ['LICENSE', 'THIRD-PARTY.md'];
const TEXT_EXT = /\.(mjs|js|cjs|ts|tsx|json|md|txt|html|css|py|sh|yml|yaml|toml|glsl|wgsl|svg)$/i;
const MD_TOKEN = /(`+)(?:(?!\1)[\s\S])*\1|(!?\[(?:`[^`\n]*`|\\.|[^\]\n])*\])\((<[^>]+>|[^)\s]+)([^)]*)\)/g;

/** 是否运行在已安装的 npm 内容包里（无仓库登记表，仅有随包总目录）。 */
export const isInstalledPackage = (root = ROOT) =>
  !fs.existsSync(path.join(root, 'routes/c-style/styles.json')) && fs.existsSync(path.join(root, OUT));

/** 脱敏报错路径：把根目录内的路径转成相对路径，绝不回显宿主机绝对路径。 */
function safeSourcePath(root, filePath) {
  if (!filePath) return '仓库登记表';
  const norm = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  const rel = repoRel(norm(root), norm(filePath));
  return path.isAbsolute(rel) || /^[A-Za-z]:\//.test(rel) ? path.basename(filePath) : rel;
}

/** 按 REUSE.toml 与文件头核查包内全部文件的真实许可，只带入真正用到的 LICENSES/* 全文并算出准确 SPDX 表达式。 */
function packageLicenseInfo(root, baseFiles) {
  const { doc, error } = loadReuse(root);
  if (!doc) throw new CliError('contract.license', `读取 REUSE.toml 失败：${error}`, '修复根目录 REUSE.toml 后再打包');
  const used = new Set(['MIT']); // 生成的 package.json、README.md、THIRD-PARTY.md 均属本项目自有 MIT
  for (const rel of baseFiles) {
    if (isReuseIgnored(rel) || rel === 'THIRD-PARTY.md') continue;
    let hdr = { licenses: [], copyrights: [] };
    if (TEXT_EXT.test(rel)) {
      try { hdr = headerInfo(fs.readFileSync(path.join(root, rel), 'utf8')); } catch { /* 二进制按 REUSE.toml */ }
    }
    const r = resolveFile(doc, rel, hdr);
    for (const expr of r.licenses) for (const id of licenseIds(expr)) used.add(id);
  }
  const ids = [...used].sort();
  const nonSpdx = ids.filter(id => id.startsWith('LicenseRef-'));
  if (nonSpdx.length) {
    throw new CliError('contract.license', `内容包混入了自定义非开源许可文件：${nonSpdx.join('、')}`, '检查 packFiles 清单，只打包开源内容');
  }
  const licDir = path.join(root, 'LICENSES');
  const available = new Map(fs.readdirSync(licDir).filter(f => !f.startsWith('.')).map(f => [f.replace(/\.[^.]+$/, ''), `LICENSES/${f}`]));
  const licenseFiles = ids.map(id => {
    const f = available.get(id);
    if (!f) throw new CliError('contract.license', `包内许可 ${id} 缺少 LICENSES/${id}.txt`, `在 LICENSES/ 补齐 ${id}.txt`);
    return f;
  });
  return { licenseFiles, spdx: ids.length === 1 ? ids[0] : `(${ids.join(' AND ')})`, ids };
}

/** 生成与包内实际材料一致的 THIRD-PARTY.md：保留全部包内真实第三方署名，不列未入包的仓库资产。 */
function renderPackageThirdParty(counts) {
  return [
    '# 第三方来源、署名与许可说明（npm 内容包 `beiming-engine`）',
    '',
    `本包为北冥引擎内容包（${[...PACKED_KINDS].map(k => `${KIND_NAME[k]} ${counts[k]}`).join('、')}，连同关联引擎模块与总目录工具）。**包内全部文件均按 MIT 许可分发**；完整许可全文见 [LICENSE](LICENSE) 与 [LICENSES/MIT.txt](LICENSES/MIT.txt)。`,
    '',
    '## 1. 包内自有内容',
    '',
    '| 目录 / 文件 | 许可 | 权利人 |',
    '|---|---|---|',
    '| `beiming/cards/`、`beiming/kernel/`、`engine/`、`routes/`、`tools/`、`content/catalog.json` | MIT | Copyright (c) 2026 北冥引擎 Beiming Engine（派生代码段见第 2 节） |',
    '',
    '## 2. 包内包含的第三方代码片段',
    '',
    '| 来源 | 许可与版权 | 包内位置 | 义务 |',
    '|---|---|---|---|',
    '| David Hoskins「Hash without Sine」（<https://www.shadertoy.com/view/4djSRW>） | MIT，Copyright (c) 2014 David Hoskins | `engine/shade/noise.glsl.js`（`toonHash33`、`toonHash13` 公式） | 版权行与 MIT 许可全文保留在该文件头部 |',
    '',
    '## 3. 随包附带的第三方 MIT 许可与署名（手册改编与外部依赖）',
    '',
    '| 来源 | 固定版本 / 提交 | 许可与版权 | 在本包中的关系 | 随包许可文件 |',
    '|---|---|---|---|---|',
    '| [lemomo-ai/lemo-opuscar](https://github.com/lemomo-ai/lemo-opuscar) | `bebbbe1aa92a3cb4bb6f83500e61b23a17d1aa00` | MIT，Copyright (c) 2026 LemoLab | `routes/directing/` 导演与工艺手册改编或转述其导演与技术文档方法（详见 [routes/directing/SOURCES.md](routes/directing/SOURCES.md)）；上游快照不随本包分发 | [docs/rights/third-party-notices/LemoLab-MIT.txt](docs/rights/third-party-notices/LemoLab-MIT.txt) |',
    '| [xiaoxiong20xx-code/sy-style-100](https://github.com/xiaoxiong20xx-code/sy-style-100) | `e41dee31a5c05dffa12b2f241378e648d2a22df6` | MIT，Copyright (c) 2026 肖雄 XIAOXIONG | `routes/directing/` 手册参考其节奏与材质工序方法（详见 [routes/directing/SOURCES.md](routes/directing/SOURCES.md)）；上游快照不随本包分发 | [docs/rights/third-party-notices/XIAOXIONG-MIT.txt](docs/rights/third-party-notices/XIAOXIONG-MIT.txt) |',
    '| [three.js](https://github.com/mrdoob/three.js) | `0.170.0` | MIT，Copyright © 2010-2024 three.js authors | A 路线模版与 `engine/` 着色模块面向的外部依赖（本包不内嵌 three.js，由使用者按需自行安装） | [docs/rights/third-party-notices/three-MIT.txt](docs/rights/third-party-notices/three-MIT.txt) |',
    '',
    '## 4. 做法与算法参考（独立实现，未引入上游源码或媒体）',
    '',
    '| 参考 | 许可 / 权利人 | 包内位置 | 说明 |',
    '|---|---|---|---|',
    '| [petergpt/cpp-3d-styles](https://github.com/petergpt/cpp-3d-styles/tree/839fc738a85513fc7bd14fb36076029e3d6ac89f) | MIT，Copyright (c) 2026 petergpt and contributors | [routes/directing/judgment/README.md](routes/directing/judgment/README.md)、`routes/directing/templates/`、[routes/directing/studies/README.md](routes/directing/studies/README.md) | 参考导演手册判据与手记模板栏目写法；未引入上游源码、影片、音频或图片 |',
    '| [lemomo-ai/lemo-opuscar@439b98af](https://github.com/lemomo-ai/lemo-opuscar/tree/439b98af08b04400f8fd8a8dd19cd773c0c96532) | 权利人 SecondFirst Pty Ltd, trading as LemoLab（`crayon-world` 贡献作者 `2nd1st`） | [routes/directing/craft/styles/README.md](routes/directing/craft/styles/README.md) 及同目录六篇分册 | 离线考察媒介物理规律与色彩职责后独立撰写北冥原生工艺方法论；未引入上游源码、文档原文、提示词或素材 |',
    '| [feitangyuan/onetake@4e024be4](https://github.com/feitangyuan/onetake/tree/4e024be4c6c696b260f39a35aee6bd56d303b679) | 权利人 Patrick | [routes/directing/craft/continuous-take.md](routes/directing/craft/continuous-take.md)、[routes/directing/craft/onetake-study.md](routes/directing/craft/onetake-study.md) | 参考连续运镜与量测复查思路；未引入上游源码、文档原文或媒体 |',
    '| [meshy-dev/ThreeRT](https://github.com/meshy-dev/ThreeRT) | MIT，2026 Meshy LLC | `routes/d-pathtrace/`、`engine/pathtrace/` | D 路线调用的外部路径追踪运行时（运行包不随本包分发） |',
    '| 公开算法与标准 | 各自标准 / 论文出处 | `engine/look/kuwahara.js`、`engine/shade/util.glsl.js`、`engine/look/glsl.js`、`routes/directing/` | OKLab / OKLCH（Björn Ottosson 2020）、Papari 2007、Mikkelsen 2010、Jarzynski & Olano 2020、W3C clreq、ITU-R BT.1359 / BS.1770 / BT.709、EBU R37 / R95 / R128 |',
    '',
    '## 5. 未随本包分发的仓库资产',
    '',
    `完整仓库中的影片成品、底板、海报、历史案例归档、外部风格库快照、字体文件、采样与离线构建依赖均不随本 npm 包分发。完整仓库的逐路径许可与第三方清单见完整仓库的 [THIRD-PARTY.md](${REPO_URL}/blob/main/THIRD-PARTY.md) 与 [REUSE.toml](${REPO_URL}/blob/main/REUSE.toml)。`,
    '',
  ].join('\n');
}

/** 打包阶段把包内 .md 中指向“未打入 npm 包的仓库路径”的相对/根路径链接改写为 GitHub 链接，保留包内已存在文件的相对链接。 */
function rewritePackageMarkdown(root, relFile, text, packedSet, packedDirs, mountEntries) {
  const lines = text.split('\n');
  let fenceChar = null, fenceLen = 0;
  const mountEntry = mountEntries.find(([prefix]) => relFile.startsWith(`${prefix}/`));
  const mountedFile = mountEntry ? mountEntry[1] + relFile.slice(mountEntry[0].length) : null;
  const out = lines.map(line => {
    const fm = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fm) {
      if (!fenceChar) { fenceChar = fm[1][0]; fenceLen = fm[1].length; }
      else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*$/.test(line.slice(fm[0].length))) { fenceChar = null; fenceLen = 0; }
      return line;
    }
    if (fenceChar) return line;
    return line.replace(MD_TOKEN, (full, codeTick, label, rawTarget, trailing) => {
      if (codeTick) return full;
      const target = rawTarget.replace(/^<|>$/g, '');
      if (/^(https?:|mailto:|#)/i.test(target)) return full;
      const hashIdx = target.indexOf('#');
      const noHash = hashIdx >= 0 ? target.slice(0, hashIdx) : target;
      const hash = hashIdx >= 0 ? target.slice(hashIdx) : '';
      if (!noHash) return full;
      if (!noHash.startsWith('/')) {
        const relTarget = posix.normalize(posix.join(posix.dirname(relFile), noHash));
        const trimmed = relTarget.replace(/\/$/, '');
        if (!relTarget.startsWith('..') && (packedSet.has(relTarget) || packedSet.has(trimmed) || packedDirs.has(trimmed))) return full;
      }
      const candidates = [];
      if (noHash.startsWith('/')) candidates.push(posix.normalize(noHash.slice(1)).replace(/\/$/, ''));
      else {
        candidates.push(posix.normalize(posix.join(posix.dirname(relFile), noHash)).replace(/\/$/, ''));
        if (mountedFile) candidates.push(posix.normalize(posix.join(posix.dirname(mountedFile), noHash)).replace(/\/$/, ''));
      }
      for (const cand of candidates) {
        if (!cand || cand.startsWith('..')) continue;
        const abs = path.join(root, cand);
        if (!fs.existsSync(abs)) continue;
        const kind = fs.statSync(abs).isDirectory() ? 'tree' : 'blob';
        const url = `${REPO_URL}/${kind}/main/${encodeURI(cand)}${hash ? encodeURI(hash) : ''}`;
        return `${label}(${url}${trailing})`;
      }
      return full;
    });
  });
  return out.join('\n');
}

/** 内容包的文件清单：放进包的几类条目连同它们引用的文件、总目录、找和取要用的工具、许可与署名。node_modules 里的东西不打进去，由取出的人自己装（get 会提示）。 */
export function packFiles(root, items) {
  const files = new Set([OUT, ...PACK_TOOLS, ...PACK_NOTICES, ...walk(root, 'docs/rights/third-party-notices')]);
  for (const it of items) {
    if (!inPackage(it)) continue;
    for (const f of filesOf(root, it).files) if (!f.startsWith('node_modules/')) files.add(f);
    for (const f of it.notice ?? []) files.add(f);
  }
  const { licenseFiles } = packageLicenseInfo(root, files);
  for (const f of licenseFiles) files.add(f);
  return [...files].sort();
}

/** 生成发布目录：拷文件、写包描述和包里的说明页。发布由人在那个目录里执行 npm publish。 */
export function pack(root, to, { version } = {}) {
  if (fs.existsSync(to) && fs.readdirSync(to).length) throw new CliError('usage.target-not-empty', `目标目录不是空的：${to}`, '换一个空目录，免得把旧文件混进包里');
  const data = collect(root);
  if (data.problems.length) throw new CliError('contract.data', `登记有 ${data.problems.length} 处矛盾：${data.problems.join('；')}`, '先按提示修登记表，再打包');
  if (fs.readFileSync(path.join(root, OUT), 'utf8').replace(/\r\n/g, '\n') !== render(data)) {
    throw new CliError('contract.stale', `${OUT} 不是最新`, '先运行 node tools/content.mjs 重新生成并提交，再打包');
  }
  const files = packFiles(root, data.items);
  const { spdx } = packageLicenseInfo(root, files);
  const packedSet = new Set([...files, 'README.md', 'package.json']);
  const packedDirs = new Set();
  for (const f of packedSet) {
    let dir = posix.dirname(f);
    while (dir && dir !== '.') { packedDirs.add(dir); dir = posix.dirname(dir); }
  }
  const mountEntries = data.items.filter(it => it.mount && inPackage(it)).map(it => [it.path, it.mount]);
  const counts = Object.fromEntries([...PACKED_KINDS].map(k => [k, data.items.filter(it => it.kind === k && inPackage(it)).length]));
  for (const f of files) {
    const dst = path.join(to, f);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (f === 'THIRD-PARTY.md') {
      fs.writeFileSync(dst, renderPackageThirdParty(counts));
    } else if (f.endsWith('.md')) {
      const raw = fs.readFileSync(path.join(root, f), 'utf8');
      fs.writeFileSync(dst, rewritePackageMarkdown(root, f, raw, packedSet, packedDirs, mountEntries));
    } else {
      fs.copyFileSync(path.join(root, f), dst);
    }
  }
  // 包里的总目录去掉快照条目：搜不到也就不会排在自研替身前面却取不到；案例与影片照旧列出，标成只在仓库里
  const kept = data.items.filter(it => !String(it.path ?? '').startsWith(SNAPSHOTS) || !PACKED_KINDS.has(it.kind));
  const keptCounts = Object.fromEntries(KINDS.map(k => [k, kept.filter(it => it.kind === k).length]));
  fs.writeFileSync(path.join(to, OUT), render({ items: kept, counts: keptCounts }));
  const rootPkg = readJson(root, 'package.json');
  const pkg = {
    name: PACKAGE_NAME,
    version: version ?? rootPkg.version,
    description: '北冥引擎的内容：风格、工艺卡与风格卡、导演与工艺手册、路线模版，带内容总目录和找、取命令',
    type: 'module',
    license: spdx,
    repository: { type: 'git', url: `git+${REPO_URL}.git` },
    homepage: REPO_URL,
    engines: rootPkg.engines,
    bin: { [PACKAGE_NAME]: 'tools/content.mjs' }, // 只有这一个命令：npx beiming-engine 与装好后的 beiming-engine 是同一个
    exports: { '.': './tools/content.mjs', './catalog.json': './content/catalog.json', './package.json': './package.json' },
    beimingContent: { counts, repositoryOnly: ['case', 'film'] },
  };
  fs.writeFileSync(path.join(to, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  const line = [...PACKED_KINDS].map(k => `${KIND_NAME[k]} ${counts[k]}`).join('、');
  fs.writeFileSync(path.join(to, 'README.md'), [
    `# ${PACKAGE_NAME}`,
    '',
    `北冥引擎的内容包：${line}，每一条连同它引用到的文件、许可与署名。案例归档和影片工程只在仓库里（${REPO_URL}）。`,
    '',
    '```sh',
    'npx beiming-engine find 水墨 --kind style        # 找：按题材、画法、问题搜',
    'npx beiming-engine get style:bm/flatbed-pen-plotter --to ./plotter   # 取：拷到空目录，保留相对路径',
    '```',
    '',
    '在代码里用：',
    '',
    '```js',
    "import { find, get, ROOT } from 'beiming-engine';",
    "import catalog from 'beiming-engine/catalog.json' with { type: 'json' };",
    "const [top] = find(catalog.items, ['水墨'], { kind: 'style' }); // 第一个参数是总目录的条目表",
    "get(ROOT, top, './ink'); // 拷到空目录，返回 { files, needs }",
    '```',
    '',
    '取出来的东西如果用到别的 npm 包（取的时候会列出来），在目标目录里自己装。第三方材料与各自的许可见 `THIRD-PARTY.md`。',
    '',
    '路线模版在包里只当脚手架看（带着它的路线手册）：出片要的渲染器、页面运行时读的样式清单与字体、声音工具都在仓库里，要出片到仓库检出里用 `npm run new`。',
    '',
    '两套外部风格库（LemoLab、XIAOXIONG）的快照只留在仓库里，包里是参考它们重写的北冥自研风格卡。',
    '',
  ].join('\n'));
  return { files, pkg };
}

// ———————————————————————————— 命令行（docs/CLI.md，tools/lib/cli.mjs） ————————————————————————————
const INSTALLED = isInstalledPackage(ROOT);
const CLI_CMD = INSTALLED ? PACKAGE_NAME : 'node tools/content.mjs';
export const command = defineCommand({
  name: INSTALLED ? PACKAGE_NAME : 'content',
  summary: INSTALLED ? '北冥引擎内容包：找（find）、取（get）风格、卡、手册与路线模版' : '内容总目录：生成、核对（--check）、找（find）、取（get）',
  usage: INSTALLED ? [
    `${PACKAGE_NAME} find <关键词…> [--kind style|card|manual|template|case|film] [--top 8]`,
    `${PACKAGE_NAME} get <编号> --to <空目录>`,
  ] : [
    'node tools/content.mjs [--check]',
    'node tools/content.mjs find <关键词…> [--kind style|card|manual|template|case|film] [--top 8]',
    'node tools/content.mjs get <编号> --to <空目录>',
    'node tools/content.mjs pack --to <空目录> [--pkg-version <版本>]',
  ],
  description: INSTALLED ? [
    'find：按标题、编号、标签、说明给候选打分排序（多个词取并集）。',
    'get：把这一条和它顺着相对引用用到的文件拷到空目录，保留相对路径；案例与影片只在仓库里有，搜得到、取不到。',
    '不带参数或带 --help：打印本帮助并退出（退出码 0）。',
  ] : [
    `不带参数：按各登记表重写 ${OUT}（生成物，别手改）。`,
    '--check：只核对总目录是否最新、登记有没有矛盾、自家内容引用的文件是否都在，不写文件。',
    'find：按标题、编号、标签、说明给候选打分排序（多个词取并集）。',
    'get：把这一条和它顺着相对引用用到的文件拷到空目录，保留仓库内的相对路径；案例不在这里取，走 npm run cases:restore。',
    `pack：生成 npm 内容包 ${PACKAGE_NAME} 的发布目录（风格、卡、手册、路线模版连同引用文件与署名）；发布由人在那个目录里执行 npm publish。`,
    '在装好的内容包里只有 find 与 get（写成 npx beiming-engine find … / get …）：直接读包里的总目录；案例与影片只在仓库里，搜得到、取不到。',
  ],
  positionals: [{ name: 'words', label: INSTALLED ? '[find <关键词…> | get <编号>]' : '[find <关键词…> | get <编号> | pack]', describe: INSTALLED ? '第一个词写 find 或 get' : '第一个词写 find、get 或 pack', required: false, variadic: true }],
  options: {
    check: { type: 'boolean', describe: '只核对，不写文件（过期或登记矛盾时退出码 4）' },
    kind: { type: 'string', arg: '<类别>', choices: KINDS, describe: 'find：只要这一类' },
    top: { type: 'integer', arg: '<数>', min: 1, default: 8, example: 8, describe: 'find：最多给几个候选（默认 8）' },
    to: { type: 'string', arg: '<空目录>', describe: 'get：取到哪个目录；pack：发布目录' },
    'pkg-version': { type: 'string', arg: '<版本>', describe: 'pack：包的版本号（默认取 package.json 的 version，预览版写成 1.0.0-rc.0 这种）' },
  },
  exitCodes: { 0: '成功', 2: '用法错误', 3: '缺数据源（登记表不在），或要的条目只在仓库里有', 4: '核对不通过（总目录过期或登记矛盾）' },
  examples: INSTALLED ? [
    `${PACKAGE_NAME} find 水墨 --kind style`,
    `${PACKAGE_NAME} get style:bm/flatbed-pen-plotter --to ./plotter`,
  ] : [
    'node tools/content.mjs --check',
    'node tools/content.mjs find 水墨 --kind style',
    'node tools/content.mjs get style:bm/flatbed-pen-plotter --to /tmp/plotter',
  ],
  async run(ctx) {
    const o = ctx.opts, [verb, ...rest] = ctx.args.words;
    const pkgMode = isInstalledPackage(ROOT);
    const cmdHint = pkgMode ? PACKAGE_NAME : CLI_CMD;
    if (!verb && !o.check && pkgMode) {
      ctx.out(formatHelp(command));
      return { data: { help: true, usage: command.usage } };
    }
    if (verb && verb !== 'find' && verb !== 'get' && verb !== 'pack') {
      throw new CliError('usage.extra-argument', `不认识的子命令「${verb}」`, `写成 ${cmdHint} find <关键词…> 或 get <编号> --to <空目录>`);
    }
    if (verb === 'pack') {
      if (pkgMode) {
        throw new CliError('env.missing-source', '当前为已安装的内容包，不含仓库登记表（如 routes/c-style/styles.json）', `打包要在仓库检出里运行；装好的内容包里只能 ${PACKAGE_NAME} find 与 get`);
      }
      if (!o.to) throw new CliError('usage.missing-option', 'pack 要写 --to <空目录>', '例：node tools/content.mjs pack --to out/npm/beiming-engine');
      const to = path.resolve(o.to);
      let res;
      try { res = pack(ROOT, to, { version: o['pkg-version'] }); } catch (e) {
        if (e.code === 'ENOENT') throw new CliError('env.missing-source', `登记表不在：${safeSourcePath(ROOT, e.path)}`, '打包要在仓库检出里运行；装好的内容包里只能 find 与 get');
        throw e;
      }
      const { files, pkg } = res;
      ctx.out(`打包 ${pkg.name}@${pkg.version}：${files.length} 个文件 → ${to}`);
      ctx.out(`   先看清单：cd ${to} && npm pack --dry-run；发布（人来做）：npm publish${/-/.test(pkg.version) ? ' --tag next' : ''}`);
      return { data: { name: pkg.name, version: pkg.version, to, files: files.length } };
    }
    let data;
    try { data = collect(); } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      // 装好的内容包：没有各登记表，只有生成好的总目录，find 与 get 直接读它
      if (!verb || !fs.existsSync(path.join(ROOT, OUT))) {
        const msg = pkgMode ? '当前为已安装的内容包，不含仓库登记表（如 routes/c-style/styles.json）' : `登记表不在：${safeSourcePath(ROOT, e.path)}`;
        const hint = pkgMode ? `生成和核对要在仓库检出里运行；装好的内容包里只能 ${PACKAGE_NAME} find 与 get` : '生成和核对要在仓库检出里运行；装好的内容包里只能 find 与 get';
        throw new CliError('env.missing-source', msg, hint);
      }
      const { items, counts } = readJson(ROOT, OUT);
      data = { items, counts, problems: [] };
    }
    if (!verb) data.problems.push(...dangling(ROOT, data.items));
    if (data.problems.length) throw new CliError('contract.data', `登记有 ${data.problems.length} 处矛盾：${data.problems.join('；')}`, '先按提示修登记表，再重跑');

    if (verb === 'find') {
      const res = find(data.items, rest, { kind: o.kind, top: o.top });
      if (!res.length) ctx.out('没有匹配的条目：换个说法，或去掉 --kind');
      for (const [i, r] of res.entries()) {
        const away = fs.existsSync(path.join(ROOT, r.path)) ? '' : '  （只在仓库里有，内容包里取不到）';
        ctx.out(`${i + 1}. ${r.id}  ${KIND_NAME[r.kind]}  ${r.title}  分 ${r.score}${away}`);
        ctx.out(`   ${r.summary ?? ''}  →  ${r.path}`);
      }
      return { data: { candidates: res } };
    }
    if (verb === 'get') {
      const item = data.items.find(it => it.id === rest[0]);
      if (!item) throw new CliError('usage.unknown-id', `没有这个编号：${rest[0] ?? '（空）'}`, `先用 ${cmdHint} find <关键词…> 查编号`);
      if (!o.to) throw new CliError('usage.missing-option', 'get 要写 --to <空目录>', `例：${cmdHint} get style:bm/flatbed-pen-plotter --to ${pkgMode ? './plotter' : '/tmp/plotter'}`);
      const to = path.resolve(o.to), { files, needs } = get(ROOT, item, to);
      ctx.out(`取出 ${item.id}：${files.length} 个文件 → ${to}`);
      ctx.out(`   这一条在 ${item.path}${item.license ? `；许可 ${item.license}，署名文件已一并带上` : ''}`);
      if (needs.length) ctx.out(`   其中有文件用到 npm 包 ${needs.join('、')}，要跑它们先在目标目录装上`);
      if (item.mount) ctx.out(`   这是路线模版，只当脚手架看：引用按 ${item.mount}/ 的位置写；出片要的渲染器、页面运行时读的样式清单与字体、声音工具都在仓库里，要出片到仓库检出里用 npm run new`);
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
