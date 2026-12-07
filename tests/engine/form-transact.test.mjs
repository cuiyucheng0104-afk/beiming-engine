// 整备事务：断言没过或步骤报错时交回的是原网格（没被碰过），候选的统计和没过的断言带回来。
import test from 'node:test';
import assert from 'node:assert/strict';
import { hashMesh, makeMesh } from '../../engine/form/bvh.js';
import { fillHoles, fixNormals } from '../../engine/form/repair.js';
import { METRICS, transact } from '../../engine/form/transact.js';

// 单位立方体，面朝外；drop 是去掉的三角形个数（从末尾去，去 2 个正好少一个面）。
function cube(drop = 0) {
  const verts = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1];
  const tris = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return makeMesh({ verts, tris: tris.slice(0, tris.length - 3 * drop) });
}
const STEPS = [{ name: 'fill', run: fillHoles }, { name: 'orient', run: fixNormals }];
const CLOSED = [{ metric: 'watertight', op: '==', value: true }, { metric: 'components', op: '==', value: 1 }];

test('断言都过：采纳候选，输入不变', () => {
  const input = cube(2), before = hashMesh(input);
  const r = transact(input, STEPS, [...CLOSED, { metric: 'volume', op: '>', value: 0.99 }]);
  assert.equal(r.status, 'COMMIT');
  assert.notEqual(r.mesh, input);
  assert.equal(r.candidate.stats.watertight, true);
  assert.equal(r.candidate.stats.nTris, 12);
  assert.deepEqual(r.candidate.steps, [{ name: 'fill', ok: true }, { name: 'orient', ok: true }]);
  assert.deepEqual(r.candidate.failed, []);
  assert.equal(r.candidate.error, null);
  assert.equal(hashMesh(input), before);
  assert.equal(input.tris.length, 30);
});

test('断言没过：交回原网格，候选的统计和没过的断言带回来', () => {
  const input = cube(2), before = hashMesh(input);
  const r = transact(input, STEPS, [...CLOSED, { metric: 'nTris', op: '<=', value: 4 }, { metric: 'area', op: '<', value: 1 }]);
  assert.equal(r.status, 'ROLLBACK');
  assert.equal(r.mesh, input);
  assert.equal(hashMesh(input), before);
  assert.equal(r.candidate.stats.nTris, 12);
  assert.equal(r.candidate.stats.watertight, true);
  assert.deepEqual(r.candidate.failed, [
    { metric: 'nTris', op: '<=', value: 4, actual: 12 },
    { metric: 'area', op: '<', value: 1, actual: 6 },
  ]);
  assert.doesNotThrow(() => JSON.stringify(r.candidate));
});

test('strict 关掉：断言没过也采纳，没过的照样记下', () => {
  const r = transact(cube(2), STEPS, [{ metric: 'nTris', op: '<=', value: 4 }], { strict: false });
  assert.equal(r.status, 'COMMIT');
  assert.equal(r.mesh.tris.length, 36);
  assert.deepEqual(r.candidate.failed, [{ metric: 'nTris', op: '<=', value: 4, actual: 12 }]);
});

test('步骤报错或交回的不是网格：回滚，后面的步骤不跑；strict 关掉也不采纳', () => {
  for (const [bad, message] of [
    [() => { throw new Error('补不上'); }, '补不上'],
    [() => 42, 'verts 必须是数值数组'],
    [m => ({ mesh: { verts: m.verts, tris: [0, 1, 99] } }), 'tris 顶点索引越界'],
  ]) {
    const input = cube(2), before = hashMesh(input);
    let later = 0;
    const r = transact(input, [STEPS[0], { name: 'bad', run: bad }, { name: 'later', run: m => { later++; return m; } }], CLOSED, { strict: false });
    assert.equal(r.status, 'ROLLBACK');
    assert.equal(r.mesh, input);
    assert.equal(hashMesh(input), before);
    assert.equal(later, 0);
    assert.equal(r.candidate.stats, null);
    assert.deepEqual(r.candidate.steps, [{ name: 'fill', ok: true }, { name: 'bad', ok: false }]);
    assert.deepEqual(r.candidate.error, { step: 'bad', message });
  }
});

test('就地改网格的步骤也回滚得了', () => {
  const input = cube(), before = hashMesh(input);
  const wreck = m => { m.verts.fill(7); m.tris.fill(0); return m; };
  const r = transact(input, [{ name: 'wreck', run: wreck }], CLOSED);
  assert.equal(r.status, 'ROLLBACK');
  assert.equal(r.mesh, input);
  assert.equal(hashMesh(input), before);
  assert.equal(r.candidate.stats.watertight, false);
  // 采纳时交出去的也不是输入本身：步骤原样交回网格，输入之后再被改，结果不跟着变。
  const kept = transact(input, [{ name: 'same', run: m => m }], CLOSED);
  assert.equal(kept.status, 'COMMIT');
  assert.notEqual(kept.mesh.verts, input.verts);
});

test('没有步骤：只当断言闸门用', () => {
  assert.equal(transact(cube(), [], CLOSED).status, 'COMMIT');
  const open = transact(cube(2), [], CLOSED);
  assert.equal(open.status, 'ROLLBACK');
  assert.deepEqual(open.candidate.failed, [{ metric: 'watertight', op: '==', value: true, actual: false }]);
  assert.equal(transact(cube(2), [], [{ metric: 'boundaryEdges', op: '==', value: 4 }, { metric: 'watertight', op: '!=', value: true }]).status, 'COMMIT');
});

test('写错的断言和步骤在跑任何步骤之前就抛错', () => {
  let ran = 0;
  const spy = [{ name: 'spy', run: m => { ran++; return m; } }];
  for (const [steps, asserts, Type] of [
    [spy, [{ metric: 'triangles', op: '==', value: 1 }], RangeError],
    [spy, [{ metric: 'nTris', op: '=', value: 1 }], RangeError],
    [spy, [{ metric: 'nTris', op: 'constructor', value: 1 }], RangeError],
    [spy, [{ metric: 'nTris', op: '<', value: NaN }], TypeError],
    [spy, [{ metric: 'nTris', op: '<', value: '4' }], TypeError],
    [spy, [{ metric: 'watertight', op: '<', value: true }], TypeError],
    [spy, [{ metric: 'watertight', op: '==', value: 1 }], TypeError],
    [spy, [null], RangeError],
    [spy, 'watertight', TypeError],
    [[...spy, { name: '', run: m => m }], [], TypeError],
    [[...spy, { name: 'x' }], [], TypeError],
    [null, [], TypeError],
  ]) assert.throws(() => transact(cube(), steps, asserts), Type);
  assert.throws(() => transact({ verts: [0, 0], tris: [] }, spy, []), RangeError);
  assert.equal(ran, 0);
  assert.ok(Object.isFrozen(METRICS));
  assert.ok(METRICS.includes('watertight'));
});

test('统计值不是有限数时断言一律算没过', () => {
  // 坐标大到叉积溢出：面积成了无穷大、体积成了 NaN，「不等于 0」「大于 0」都不能让它混过去。
  const huge = makeMesh({ verts: Array.from(cube().verts, x => x * 1e200), tris: cube().tris });
  const r = transact(huge, [], [{ metric: 'volume', op: '!=', value: 0 }, { metric: 'area', op: '>', value: 0 }, { metric: 'nTris', op: '==', value: 12 }]);
  assert.equal(r.status, 'ROLLBACK');
  assert.deepEqual(r.candidate.failed.map(f => f.metric), ['volume', 'area']);
  assert.ok(r.candidate.failed.every(f => !Number.isFinite(f.actual)));
});
