// 契约校验器的自测：正例全过；每条不变量都有判定函数，正好拒掉自己的反例。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintContract } from './lint.mjs';
import { loadContracts, runContract } from './validate.mjs';

const loaded = await loadContracts();

test('每份契约：正例全部通过，没有判错的反例', () => {
  for (const name of loaded.contracts.keys()) {
    const { rows } = runContract(loaded, name);
    const bad = rows.filter((r) => !r.ok).map((r) => `${name}/${r.file}：${r.detail.join('；')}`);
    assert.deepEqual(bad, []);
  }
});

test('每份契约：每条不变量都有判定函数，每个反例都被自己那一条拒掉', () => {
  for (const [name, { dir, checks }] of loaded.contracts) {
    const { counts } = lintContract(dir);
    const { summary } = runContract(loaded, name);
    assert.equal(Object.keys(checks).length, counts.invariants, `${name}：判定函数的个数和第 4 节的不变量个数不一样`);
    assert.deepEqual({ byCheck: summary.byCheck, bySchema: summary.bySchema, unchecked: summary.unchecked }, { byCheck: counts.counterexamples, bySchema: 0, unchecked: 0 }, name);
  }
});

test('合法记录改坏一处就被对应的那一条拒掉', () => {
  const rec = { format: 'time-check/0.1', fps: '24/1', shots: [{ id: 's01', start: 0, frames: 48, seed: 1, shutterAngleDeg: 180 }], holds: [{ f: 5, n: 2, result: 4 }] };
  assert.deepEqual(loaded.validate(rec), { contract: 'time', schemaErrors: [], violations: {} });
  rec.holds[0].result = 6;
  assert.deepEqual(Object.keys(loaded.validate(rec).violations), ['T10']);
});

test('场景包材质的自发光参数：负的强度、负的颜色分量是结构非法', async () => {
  const { readFile } = await import('node:fs/promises');
  const head = JSON.parse(await readFile(new URL('./scene-pack/examples/head.json', import.meta.url), 'utf8'));
  const lens = () => head.materials.find((m) => m.name === 'lens').params;
  assert.deepEqual(loaded.validate(head).schemaErrors, []);
  for (const [key, bad] of [['emissionStrength', -1], ['emissionColor', [0.2, -0.1, 0.5]]]) {
    const keep = lens()[key];
    lens()[key] = bad;
    assert.ok(loaded.validate(head).schemaErrors.some((e) => e.includes(`/params/${key}`)), key);
    lens()[key] = keep;
  }
});

test('场景包材质的节点图：与图案节点同时出现、输出接到登记表之外的参数、连线多了键，都是结构非法', async () => {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('./scene-pack/examples/graph.json', import.meta.url), 'utf8');
  assert.deepEqual(loaded.validate(JSON.parse(text)).schemaErrors, []);
  for (const edit of [
    (m) => { m.pattern = [{ node: 'bevel', radius: 0.01, samples: 4, out: 'normal' }]; },
    (m) => { m.graph.outputs.sheen = { node: 'r', output: 'value' }; },
    (m) => { m.graph.nodes[2].inputs.a.extra = 1; },
    (m) => { delete m.graph.nodes[0].inputs; },
    (m) => { m.params.anisotropic = 0.8; },
    (m) => { m.graph.outputs.anisotropic = { node: 'r', output: 'value' }; },
  ]) {
    const pack = JSON.parse(text);
    edit(pack.materials[0]);
    assert.notDeepEqual(loaded.validate(pack).schemaErrors, [], String(edit));
  }
  // 正例：anisotropic == 0 允许不带 tangent；带 graph.outputs.tangent 的各向异性材质通过校验
  const okZero = JSON.parse(text);
  delete okZero.materials[0].graph;
  okZero.materials[0].params.anisotropic = 0;
  assert.deepEqual(loaded.validate(okZero).schemaErrors, []);
  const okTan = JSON.parse(text);
  okTan.materials[0].params.anisotropic = 0.8;
  okTan.materials[0].graph.outputs.tangent = { node: 'r', output: 'value' };
  assert.deepEqual(loaded.validate(okTan).schemaErrors, []);
  const okSpecMax = JSON.parse(text);
  okSpecMax.materials[0].params.specularIorLevel = 1e38;
  assert.deepEqual(loaded.validate(okSpecMax).schemaErrors, []);
  for (const badSpec of [2e38, 1e39]) {
    const pack = JSON.parse(text);
    pack.materials[0].params.specularIorLevel = badSpec;
    assert.notDeepEqual(loaded.validate(pack).schemaErrors, [], `specularIorLevel=${badSpec} 应被 schema 拒收`);
  }
});

test('场景包图案节点 mix.set：不得出现高光等级与各向异性参数', async () => {
  const { readFile } = await import('node:fs/promises');
  const text = await readFile(new URL('./scene-pack/examples/head.json', import.meta.url), 'utf8');
  for (const [k, v] of [['specularIorLevel', 0.8], ['anisotropic', 0.5], ['anisotropicRotation', 0.25]]) {
    const pack = JSON.parse(text);
    const mat = pack.materials.find((m) => m.pattern?.some((n) => n.node === 'mix'));
    mat.pattern.find((n) => n.node === 'mix').set[k] = v;
    assert.notDeepEqual(loaded.validate(pack).schemaErrors, [], `mix.set.${k} 应被 schema 拒收`);
  }
});

test('锁文件的算子链：空数组是结构非法', async () => {
  const { readFile } = await import('node:fs/promises');
  const lock = JSON.parse(await readFile(new URL('./lock/examples/view-chain.json', import.meta.url), 'utf8'));
  assert.deepEqual(loaded.validate(lock).schemaErrors, []);
  const [key] = Object.keys(lock.viewChain);
  lock.viewChain[key] = [];
  assert.ok(loaded.validate(lock).schemaErrors.some((e) => e.includes(`/viewChain/${key}`)), key);
});

test('事件核对 EV4 拒绝指向非切点的 cut 算式', () => {
  const film = {
    format: 'film/3.0',
    id: 'f_cut',
    output: { size: [640, 360], fps: '24/1', frames: 1000 },
    shots: [{ id: 's01', in: 0, out: 1000, source: 'blender', host: 'cycles', mode: 'cards-data', colorRef: 'scene' }],
    events: [{ id: 'bad', frame: 'cut(999)' }],
    style: { view: { scene: 'agx-mhc', display: 'srgb' } },
    predicates: { base: ['floor@1'] },
    delivery: { master: 'h264-crf14-bt709' },
  };
  const events = {
    format: 'events/0.1',
    film: 'f_cut',
    fps: '24/1',
    frames: 1000,
    events: [{ id: 'bad', frame: 999, sub: 0, kind: 'named', from: 'film' }],
  };
  const res = loaded.validate({ format: 'events-check/0.1', events, film });
  assert.deepEqual(res.schemaErrors, []);
  assert.deepEqual(Object.keys(res.violations), ['EV4']);
});
