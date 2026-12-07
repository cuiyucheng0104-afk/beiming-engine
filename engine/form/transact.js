// 北冥引擎 · 整备事务（实验）：在副本上依次跑整备步骤，结果只统计一次、按断言判定。
// 断言没过或某一步报错时不采纳，交回的还是传进来的网格；候选的统计和没过的断言一并带回，调用方看得到差多远。
//   transact(mesh, steps, asserts?, {strict}?) → {status, mesh, candidate}
//     steps    [{name, run}]：run(网格) 返回网格，或带 mesh 字段的对象（repair.js 等现有函数的返回形状）。可以是空数组（只当断言闸门用）。
//              run 要是同步函数：交回 Promise 按「不是网格」回滚。
//     asserts  [{metric, op, value}]：metric 是 meshStats 的标量字段（见 METRICS）；op 是 == != < <= > >= 之一；
//              value 是有限数，watertight 是布尔且只能配 == 或 !=。写错的断言在跑任何步骤之前就抛错。
//     strict   默认 true。false 时断言没过也采纳，没过的照样记在 candidate.failed。只传布尔值：null、0 这类假值同样会关掉严格判定。
//     status   'COMMIT'（mesh 是候选网格）或 'ROLLBACK'（mesh 就是传进来的那个对象，内容没被碰过）。
//              候选网格只带 makeMesh 认识的字段；步骤交回的是它拿到的副本或新建的网格时，候选与输入不共用数组。
//     candidate {stats, steps: [{name, ok}], failed: [{metric, op, value, actual}], error}
//       stats 是候选网格的 meshStats，某一步报错时为 null；error 是 {step, message} 或 null；报错那一步之后的步骤不跑也不列。
//       统计值不是有限数（坐标极大）时那条断言算没过；转成 JSON 后这个值是 null。
//   步骤拿到的是输入的副本：就地改网格的步骤也回滚得了。
//   METRICS  能写进断言的字段名（冻结）。
// shortcut: 断言只认 meshStats 的标量；要按拓扑质量（最小角、长宽比）断言时再把 repair.js 的 topologyStats 接进来。

import { makeMesh, meshStats } from './bvh.js';

export const METRICS = Object.freeze(['nVerts', 'nTris', 'area', 'volume', 'boundaryEdges', 'nonManifoldEdges', 'windingConflicts', 'components', 'watertight']);

const OPS = {
  '==': (a, b) => a === b, '!=': (a, b) => a !== b,
  '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
};

function checkAssert(a, i) {
  const where = `第 ${i} 条断言`;
  if (!METRICS.includes(a?.metric)) throw new RangeError(`${where}的 metric 不认识：${a?.metric}（可用：${METRICS.join('、')}）`);
  if (!Object.hasOwn(OPS, a.op)) throw new RangeError(`${where}的 op 不认识：${a.op}（可用：${Object.keys(OPS).join(' ')}）`);
  if (a.metric === 'watertight') {
    if (typeof a.value !== 'boolean' || (a.op !== '==' && a.op !== '!=')) throw new TypeError(`${where}：watertight 只能和布尔值比 == 或 !=`);
  } else if (!Number.isFinite(a.value)) {
    throw new TypeError(`${where}的 value 要是有限数`);
  }
  return { metric: a.metric, op: a.op, value: a.value };
}

function copyMesh(mesh) {
  const copy = {};
  for (const [key, value] of Object.entries(makeMesh(mesh))) copy[key] = value.slice();
  return copy;
}

export function transact(mesh, steps, asserts = [], { strict = true } = {}) {
  if (!Array.isArray(steps) || !Array.isArray(asserts)) throw new TypeError('steps 和 asserts 都要是数组');
  steps.forEach((s, i) => {
    if (typeof s?.name !== 'string' || !s.name || typeof s.run !== 'function') throw new TypeError(`第 ${i} 个步骤要有非空的 name 和函数 run`);
  });
  const checks = asserts.map(checkAssert);
  let work = copyMesh(mesh);
  const candidate = { stats: null, steps: [], failed: [], error: null };
  for (const step of steps) {
    try {
      const r = step.run(work);
      work = makeMesh(r?.mesh ?? r);
      candidate.steps.push({ name: step.name, ok: true });
    } catch (e) {
      candidate.steps.push({ name: step.name, ok: false });
      candidate.error = { step: step.name, message: String(e?.message ?? e) };
      return { status: 'ROLLBACK', mesh, candidate };
    }
  }
  const stats = candidate.stats = meshStats(work);
  for (const c of checks) {
    const actual = stats[c.metric];
    // 统计值不是有限数时一律算没过：NaN 和任何数比 != 都为真，不能让它混过去。
    if ((typeof actual === 'number' && !Number.isFinite(actual)) || !OPS[c.op](actual, c.value)) candidate.failed.push({ ...c, actual });
  }
  return candidate.failed.length && strict ? { status: 'ROLLBACK', mesh, candidate } : { status: 'COMMIT', mesh: work, candidate };
}
