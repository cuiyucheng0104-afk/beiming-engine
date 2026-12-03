import assert from 'node:assert/strict';
import test from 'node:test';
import manifest from './c14-craft-manifest.json' with { type: 'json' };
import { loadCardLibrary } from '../api/runtime.mjs';
import { createCardRegistry, scanCardLeaks, validateCard } from './index.mjs';

const library = loadCardLibrary();
const registry = createCardRegistry(Object.values(library).map(({ card }) => card));
const craft = manifest.ids.map(id => {
  assert.ok(library[id], id);
  return library[id];
});

test('每项占位工艺可按主版本读取，只有独立的参考资料输出', async () => {
  assert.equal(new Set(manifest.ids).size, 122);
  for (const { card, files, dir } of craft) {
    assert.deepEqual(registry.getCard(card.id + '@1'), card);
    const validation = validateCard(card);
    assert.ok(validation.ok, card.id + ': ' + JSON.stringify(validation));
    assert.deepEqual(card.status.map(({ level }) => level), ['read']);
    assert.equal(card.visibleToAgent, false);
    assert.deepEqual(registry.searchCards({ q: card.id, allowReproduced: true }), []);
    assert.deepEqual(card.params, {});
    assert.deepEqual(card.ports, {
      in: [], out: [{ name: 'reference', type: 'tracks.craftReference' }],
      order: { before: [], after: [] }, requires: [],
    });
    assert.deepEqual(card.livesIn, ['data']);
    assert.deepEqual(card.impl, [{
      livesIn: 'data', entry: dir + '/evaluate.mjs', shape: 'evaluate', hosts: [],
      selftest: 'cards/c14-craft.test.mjs',
    }]);
    assert.deepEqual(Object.keys(files).sort(), ['card.json', 'evaluate.mjs']);
    const { evaluate } = await import(new URL('../' + card.impl[0].entry, import.meta.url));
    const expected = { reference: { title: card.title, source: card.provenance.note } };
    assert.ok(card.provenance.note.startsWith(manifest.baseline + ' '));
    const first = evaluate({}, {}, 0, 0);
    assert.deepEqual(first, expected);
    first.reference.source = '';
    assert.deepEqual(evaluate({}, {}, 137, 0.5), expected);
  }
});

test('导演手册补充卡与工艺卡同口径：只读、隐藏、出处带基线、读回不受污染', async () => {
  const { ids, entries } = manifest.directingSupplements;
  assert.equal(ids.length, 13);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(entries.map(({ id }) => id), ids);
  for (const { id, baseline, sources } of entries) {
    assert.ok(library[id], id);
    const { card, files, dir } = library[id];
    assert.deepEqual(registry.getCard(card.id + '@1'), card);
    const validation = validateCard(card);
    assert.ok(validation.ok, id + ': ' + JSON.stringify(validation));
    assert.deepEqual(card.status.map(({ level }) => level), ['read']);
    assert.equal(card.visibleToAgent, false);
    assert.deepEqual(registry.searchCards({ q: card.id, allowReproduced: true }), []);
    assert.deepEqual(card.params, {});
    assert.deepEqual(card.ports, {
      in: [], out: [{ name: 'reference', type: 'tracks.craftReference' }],
      order: { before: [], after: [] }, requires: [],
    });
    assert.deepEqual(card.livesIn, ['data']);
    assert.deepEqual(card.impl, [{
      livesIn: 'data', entry: dir + '/evaluate.mjs', shape: 'evaluate', hosts: [],
      selftest: 'cards/c14-craft.test.mjs',
    }]);
    assert.deepEqual(Object.keys(files).sort(), ['card.json', 'evaluate.mjs']);
    assert.equal(card.provenance.note, `${baseline} ${sources.join(' · ')}`);
    const { evaluate } = await import(new URL('../' + card.impl[0].entry, import.meta.url));
    const expected = { reference: { title: card.title, source: card.provenance.note } };
    const first = evaluate({}, {}, 0, 0);
    assert.deepEqual(first, expected);
    first.reference.source = '';
    assert.deepEqual(evaluate({}, {}, 137, 0.5), expected);
  }
});

test('33 张同化风格可执行卡全部满足 reproduced 契约、双端文件齐全且无泄漏', () => {
  const { ids, entries } = manifest.upgradedStyleCards;
  assert.equal(ids.length, 33);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(entries.map(({ id }) => id), ids);
  for (const { id, baseline, sources } of entries) {
    assert.ok(library[id], id);
    const { card, files } = library[id];
    assert.deepEqual(registry.getCard(id + '@1'), card);
    const validation = validateCard(card);
    assert.ok(validation.ok, id + ': ' + JSON.stringify(validation));
    assert.deepEqual(scanCardLeaks(files), [], id + ': 存在源码泄漏');
    assert.deepEqual(card.status.map(({ level }) => level), ['reproduced']);
    assert.equal(card.visibleToAgent, true);
    assert.deepEqual(card.livesIn, ['data', 'comp']);
    assert.equal(card.provenance.note, `${baseline} ${sources.join(' · ')}`);
    for (const requiredFile of ['card.json', 'evaluate.mjs', 'comp.mjs', 'selftest.test.mjs']) {
      assert.ok(Object.hasOwn(files, requiredFile), `${id} 缺少文件 ${requiredFile}`);
    }
  }
});
