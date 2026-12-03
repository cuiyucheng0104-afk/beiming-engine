import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import manifest from '../../beiming/cards/c14-craft-manifest.json' with { type: 'json' };
import { loadCardLibrary } from '../../beiming/api/runtime.mjs';
import { createCardRegistry, scanCardLeaks, validateCard } from '../../beiming/cards/index.mjs';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const library = loadCardLibrary();
const guide = read('beiming/cards/C14-CRAFT.md');
const origin = 'https://github.com/cuiyucheng0104-afk/beiming-engine/blob/' + manifest.baseline + '/';

// 排除术语图例、表头、清单标题，以及样片缺少的海面镜头。
const chapters = {
  toon: { notes: [6, 435], count: 27, backlog: [465, 476] },
  'two-five-d': { notes: [7, 396, 513], count: 28, backlog: [515, 524] },
  animation: { notes: [6, 553], count: 22, backlog: [555, 569] },
  video: { notes: [6, 443], count: 36, backlog: [445, 456] },
  threejs: { notes: [6, 502], count: 17, backlog: [504, 513] },
};

test('目录中的工艺卡与固定提交的原文行号双向对应', () => {
  assert.equal(manifest.baseline, '490e76dba0e4fb29c39f3c932392a100f9e92e2a');
  const expectedRows = [];
  const counts = new Map();
  const covered = new Map();
  for (const id of manifest.ids) {
    const { card, dir } = library[id];
    const prefix = manifest.baseline + ' ';
    assert.ok(card.provenance.note.startsWith(prefix));
    const locations = card.provenance.note.slice(prefix.length);
    for (const location of locations.split(' · ')) {
      const [, chapter, numbers] = /^routes\/directing\/craft\/([\w-]+)\.md:([\d,]+)$/.exec(location);
      assert.ok(Object.hasOwn(chapters, chapter));
      counts.set(chapter, (counts.get(chapter) ?? 0) + 1);
      const path = 'routes/directing/craft/' + chapter + '.md';
      const lines = numbers.split(',').map(Number);
      const mapped = covered.get(chapter) ?? new Set();
      for (const n of lines) mapped.add(n);
      covered.set(chapter, mapped);
      const links = lines.map(n => '[' + n + '](' + origin + path + '?plain=1#L' + n + ')');
      expectedRows.push('| ' + card.title + ' | [`' + id + '@1`](' + dir.slice('cards/'.length)
        + '/card.json) | ' + links.join('、') + ' |');
    }
  }
  const actualRows = guide.split('\n').filter(line => line.includes('@1`]('));
  assert.deepEqual(actualRows.sort(), expectedRows.sort());

  for (const [chapter, { count, notes, backlog }] of Object.entries(chapters)) {
    const snapshot = manifest.chapters[chapter];
    const path = 'routes/directing/craft/' + chapter + '.md';
    assert.ok(guide.includes('[' + chapter + '.md](' + origin + path + ')'));
    assert.equal(counts.get(chapter), count);
    const mapped = covered.get(chapter);
    assert.deepEqual([...mapped].sort((a, b) => a - b), snapshot.citedLines);
    for (const n of notes) assert.ok(snapshot.markedLines.includes(n));
    for (const n of snapshot.markedLines) assert.ok(notes.includes(n) || mapped.has(n), path + ':' + n);
    for (let n = backlog[0]; n <= backlog[1]; n++) assert.ok(mapped.has(n), path + ':' + n);
  }
});

test('工作树仍含基线版本时，复核固定提交的章节索引', () => {
  for (const [chapter, snapshot] of Object.entries(manifest.chapters)) {
    const url = new URL('routes/directing/craft/' + chapter + '.md', root);
    let bytes;
    try {
      bytes = readFileSync(url);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== snapshot.sha256) continue;
    const lines = bytes.toString('utf8').split('\n');
    assert.deepEqual(lines.flatMap((line, index) => line.includes('未实现') ? [index + 1] : []),
      snapshot.markedLines);
    for (const n of snapshot.citedLines) assert.ok(lines[n - 1]?.trim(), chapter + ':' + n);
  }
});

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

test('导演手册补充只读占位卡与 33 张同化风格可执行卡全部通过契约校验并在总目双向登记', () => {
  const registry = createCardRegistry(Object.values(library).map(({ card }) => card));

  const supplementHeading = '## 导演手册其他章节与模板补充卡';
  const styleHeading = '## 同化风格可执行卡（33 张 · reproduced）';
  const afterSupplements = guide.split(supplementHeading)[1];
  assert.ok(afterSupplements, '总目缺少补充卡章节');
  const [supplementSection, styleSection] = afterSupplements.split(styleHeading);
  assert.ok(styleSection, '总目缺少同化风格可执行卡章节');

  const { ids, entries } = manifest.directingSupplements;
  assert.equal(ids.length, 13);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(entries.map(({ id }) => id), ids);

  const supplementRows = supplementSection
    .split('\n')
    .filter(line => line.startsWith('| ') && line.includes('/card.json)'));
  assert.equal(supplementRows.length, entries.length);

  for (const { id, baseline, sources } of entries) {
    assert.ok(library[id], `卡库缺少补充占位卡：${id}`);
    const { card, dir } = library[id];
    const validation = validateCard(card);
    assert.ok(validation.ok, `${id} 未通过卡契约校验：${JSON.stringify(validation)}`);
    assert.deepEqual(registry.getCard(id + '@1'), card);
    assert.deepEqual(card.status.map(({ level }) => level), ['read']);
    assert.equal(card.visibleToAgent, false);
    assert.equal(card.provenance.note, `${baseline} ${sources.join(' · ')}`);
    const expectedCell = '| ' + card.title + ' | [`' + id + '`](' + dir.slice('cards/'.length) + '/card.json) |';
    assert.ok(
      supplementRows.some(row => row.startsWith(expectedCell)),
      `总目缺少或格式不匹配补充卡行：${expectedCell}`,
    );
  }

  const upgraded = manifest.upgradedStyleCards;
  assert.equal(upgraded.ids.length, 33);
  assert.equal(new Set(upgraded.ids).size, upgraded.ids.length);
  assert.deepEqual(upgraded.entries.map(({ id }) => id), upgraded.ids);

  const styleRows = styleSection
    .split('\n')
    .filter(line => line.startsWith('| ') && line.includes('/card.json)'));
  assert.equal(styleRows.length, upgraded.entries.length);

  for (const { id, baseline, sources } of upgraded.entries) {
    assert.ok(library[id], `卡库缺少同化风格可执行卡：${id}`);
    const { card, files, dir } = library[id];
    const validation = validateCard(card);
    assert.ok(validation.ok, `${id} 未通过卡契约校验：${JSON.stringify(validation)}`);
    assert.deepEqual(scanCardLeaks(files), [], `${id} 存在源码泄漏`);
    assert.deepEqual(registry.getCard(id + '@1'), card);
    assert.deepEqual(card.status.map(({ level }) => level), ['reproduced']);
    assert.equal(card.visibleToAgent, true);
    assert.deepEqual(card.livesIn, ['data', 'comp']);
    for (const requiredFile of ['card.json', 'evaluate.mjs', 'comp.mjs', 'selftest.test.mjs']) {
      assert.ok(Object.hasOwn(files, requiredFile), `${id} 缺少文件 ${requiredFile}`);
    }
    assert.equal(card.provenance.note, `${baseline} ${sources.join(' · ')}`);
    const expectedCell = '| ' + card.title + ' | [`' + id + '`](' + dir.slice('cards/'.length) + '/card.json) |';
    assert.ok(
      styleRows.some(row => row.startsWith(expectedCell)),
      `总目缺少或格式不匹配风格可执行卡行：${expectedCell}`,
    );
  }
});

test('导演手册目录与画风锁定文件清零旧版占位标记且全部卡片链接有效', () => {
  const rootDir = fileURLToPath(root);
  const directingDir = path.join(rootDir, 'routes/directing');
  const legacyMarker = '\u672a\u5b9e\u73b0';
  const cardLinkRe = /\((\.\.\/)+beiming\/cards\/([a-z0-9-]+)\/([a-z0-9-]+)\/card\.json\)/g;

  const targets = [
    ...walkFiles(directingDir),
    path.join(rootDir, 'engine/style/beiming-original.v1.json'),
  ];
  const residual = [];
  const brokenLinks = [];
  let checkedCardLinks = 0;

  for (const abs of targets) {
    const rel = path.relative(rootDir, abs).replaceAll(path.sep, '/');
    const text = readFileSync(abs, 'utf8');
    if (text.includes(legacyMarker)) residual.push(rel);
    if (abs.endsWith('.md')) {
      for (const m of text.matchAll(cardLinkRe)) {
        checkedCardLinks++;
        const [, , kind, slug] = m;
        const cardRel = `beiming/cards/${kind}/${slug}/card.json`;
        const resolved = path.resolve(path.dirname(abs), m[0].slice(1, -1));
        if (!existsSync(resolved)) {
          brokenLinks.push(`${rel} -> ${cardRel}`);
          continue;
        }
        const linkedCard = JSON.parse(readFileSync(resolved, 'utf8'));
        if (!library[linkedCard.id]) {
          brokenLinks.push(`${rel} -> ${cardRel} (${linkedCard.id})`);
        }
      }
    }
  }

  assert.deepEqual(residual, [], `不应残留旧版能力占位标记：${residual.join(', ')}`);
  assert.deepEqual(brokenLinks, [], `发现无效占位卡链接：${brokenLinks.join(', ')}`);
  assert.ok(checkedCardLinks >= 150, `应核验足够数量的占位卡链接，实际：${checkedCardLinks}`);

  // 确认 33 式风格分册全部链接到对应只读占位卡
  const styleCatalog = JSON.parse(readFileSync(path.join(directingDir, 'craft/styles/catalog.json'), 'utf8'));
  for (const style of styleCatalog.styles) {
    const slug = style.id.slice('bm/'.length);
    const docText = readFileSync(path.join(directingDir, 'craft/styles', style.doc), 'utf8');
    assert.ok(
      docText.includes(`/craft-style-${slug}/card.json)`),
      `${style.doc} 缺少风格 ${style.id} 对应的只读占位卡链接`,
    );
  }
});
