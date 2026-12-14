// 命名随机流（rng.mjs）：流名的形状、同名同序列、加删无关对象不串流。119 式自研风格卡的画面靠它可复现。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stream, streamName } from './rng.mjs';

const PINNED = [3805304422, 282460036];

test('流名是四段，参数必须正好两段', () => {
  assert.equal(streamName(20261118, 's02', 'scatter/rock.03'), '20261118/s02/scatter/rock.03');
  for (const bad of ['scatter', 'a/b/c', 'a /b', '/b', 'a/', 123, {}, null, undefined, 1n, Symbol('arg')]) {
    assert.throws(() => streamName(1, 's01', bad), RangeError);
  }
  for (const badShot of ['', 's01/extra', 's 01', 's01\t', 123, {}, { a: 1 }, null, undefined, 1n, Symbol('shot')]) {
    assert.throws(() => streamName(1, badShot, 'a/b'), RangeError);
  }
  for (const badSeed of [-1, 1.5, 4294967296, '1', NaN, Symbol('seed')]) {
    assert.throws(() => streamName(badSeed, 's01', 'a/b'), RangeError);
  }
});

test('随机流拒绝非字符串流名，防止不同入参静默碰撞到空串序列', () => {
  for (const bad of [123, 456, 0, true, false, {}, { length: 0 }, [], null, undefined, 1n, Symbol('rng'), new String('7/s01/a/b')]) {
    assert.throws(() => stream(bad), TypeError);
  }
});

test('同名的流出同样的序列，和别的流、取数先后无关', () => {
  const take = (s, n) => Array.from({ length: n }, () => s.u32());
  const alone = take(stream('7/s01/a/b'), 16);
  const x = stream('7/s01/a/b'), y = stream('7/s01/a/c');
  const mixed = [];
  for (let i = 0; i < 16; i++) { y.next(); mixed.push(x.u32()); }
  assert.deepEqual(mixed, alone);
  assert.notDeepEqual(take(stream('7/s01/a/c'), 16), alone);
  assert.equal(x.name, '7/s01/a/b');
  // name 只读：镜头代码改不了
  assert.throws(() => { x.name = 'other'; }, TypeError);
  // 钉住算法：改了出数方法，这个数会变
  assert.deepEqual(take(stream('20261118/s02/scatter/rock.03'), 2), PINNED);
  const s = stream('1/s01/a/b');
  for (let i = 0; i < 1000; i++) { const v = s.next(); assert.ok(v >= 0 && v < 1); }
});

test('加删无关对象不改变其余对象的命名随机流', () => {
  const sampleObjects = ids => Object.fromEntries(ids.map(id => {
    const rng = stream(streamName(7, 's01', `scatter/${id}`));
    return [id, Array.from({ length: 4 }, () => rng.u32())];
  }));
  const baseline = sampleObjects(['rock', 'tree']);
  const { cloud, ...afterAddition } = sampleObjects(['cloud', 'rock', 'tree']);
  assert.equal(cloud.length, 4);
  assert.deepEqual(afterAddition, baseline);
  assert.deepEqual(sampleObjects(['tree']), { tree: baseline.tree });
});

