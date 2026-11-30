// Blender 帧源 · 零件清单的写法校验与渲染前几何审计（kit.mjs）。纯计算，不起 Blender；新形状在 Blender 里搭出来对不对，见 source.test.mjs 的实跑一条。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { BUILTIN_ASSETS, loadAssets } from './host.mjs';
import { auditKit, DEFAULT_TOL_M, filletPath, formatAudit, frameOf, primitivesOf, validateKit } from './kit.mjs';

const KIT = fileURLToPath(new URL('./kit.mjs', import.meta.url));
const RTX = JSON.parse(await readFile(BUILTIN_ASSETS['asset:rtx-card@1'], 'utf8'));
const kit = (parts, format = 'kit-spec/0.2') => ({ format, materials: { m: { base: [0.5, 0.5, 0.5], metallic: 0, roughness: 0.5 } }, parts });
const box = (at, size = [0.1, 0.1, 0.1]) => ({ shape: 'box', at, size, material: 'm' });
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}：${a} 应在 ${b} ± ${tol}`);
// 八种形状各一项，都以原点为中心或从原点起
const EVERY = {
  box: box([0, 0, 0]),
  cylinder: { shape: 'cylinder', at: [0, 0, 0], radius: 0.05, depth: 0.1, material: 'm' },
  ring: { shape: 'ring', at: [0, 0, 0], inner: 0.03, outer: 0.05, depth: 0.02, material: 'm' },
  blades: { shape: 'blades', at: [0, 0, 0], count: 3, inner: 0.01, outer: 0.05, width: 0.01, thickness: 0.002, pitchDeg: 20, material: 'm' },
  lathe: { shape: 'lathe', at: [0, 0, 0], axis: [0, 1, 0], profile: [[0, 0.05], [0.04, 0.05], [0.1, 0.02]], material: 'm' },
  tube: { shape: 'tube', points: [[0, 0, 0], [0.1, 0, 0], [0.1, 0.1, 0]], radius: 0.01, bend: 0.03, material: 'm' },
  prism: { shape: 'prism', at: [0, 0, 0], polygon: [[-0.05, -0.03], [0.05, -0.03], [0, 0.06]], depth: 0.02, material: 'm' },
  sphere: { shape: 'sphere', at: [0, 0, 0], radius: 0.05, material: 'm' },
};

test('写法校验：自带的显卡清单合格；八种形状在 0.2 里合格；0.1 里用新形状、形状名不认识、材质没登记、数不对都逐条说出来', () => {
  assert.deepEqual(validateKit(RTX), []);
  assert.deepEqual(validateKit(kit(Object.fromEntries(Object.entries(EVERY).map(([name, item]) => [name, [item]])))), []);
  for (const shape of ['lathe', 'tube', 'prism', 'sphere']) {
    const [msg, ...rest] = validateKit(kit({ p: [EVERY[shape]] }, 'kit-spec/0.1'));
    assert.match(msg, new RegExp(`零件 p 第 1 项的 shape "${shape}" 不在 kit-spec/0.1 里.*从 kit-spec/0.2 起才有`));
    assert.equal(rest.length, 0);
  }
  assert.match(validateKit(kit({ p: [{ ...EVERY.box, shape: 'cone' }] }))[0], /shape "cone" 不在 kit-spec\/0\.2 里/);
  assert.match(validateKit(kit({ p: [{ ...EVERY.box, material: 'gold' }] }))[0], /材质 "gold" 不在 materials 里/);
  assert.match(validateKit({ ...kit({ p: [EVERY.box] }), format: 'kit-spec/9' })[0], /format 要是 kit-spec\/0\.1 或 kit-spec\/0\.2/);
  const wrong = [
    [{ ...EVERY.box, size: [0.1, -1, 0.1] }, /size 要是三个不小于零的数/],
    [{ ...EVERY.box, repeat: { count: 0, step: [0, 0, 0] } }, /repeat 要写成/],
    [{ ...EVERY.cylinder, radius: -1 }, /radius、depth 要是正数/],
    [{ ...EVERY.ring, inner: 0.06 }, /inner 小于 outer/],
    [{ ...EVERY.blades, count: 2.5 }, /count 要是正整数/],
    [{ ...EVERY.lathe, profile: [[0, 0.05]] }, /profile 要是至少两个/],
    [{ ...EVERY.lathe, profile: [[0, 0], [0.1, 0]] }, /半径不能全是零/],
    [{ ...EVERY.lathe, profile: [[0, 0], [0.05, 0], [0.1, 0.02]] }, /相邻两点不能都在轴上/],
    [{ ...EVERY.lathe, axis: [0, 0, 0] }, /axis 要是不为零的三个数/],
    [{ ...EVERY.tube, points: [[0, 0, 0]] }, /points 要是至少两个/],
    [{ ...EVERY.tube, points: [[0, 0, 0], [0, 0, 0], [1, 0, 0]] }, /相邻两点不能重合/],
    [{ ...EVERY.tube, bend: 0.005 }, /bend 要么不写或写 0（折角），要么不小于 radius/],
    [{ ...EVERY.tube, points: [[0, 0, 0], [0.1, 0, 0], [0, 0.001, 0]] }, /一个拐点上最多转 150 度/],
    [{ ...EVERY.prism, polygon: [[0, 0], [1, 0]] }, /polygon 要是至少三个/],
    [{ ...EVERY.prism, polygon: [[0, 0], [1, 0], [2, 0]] }, /polygon 围出的面积不能是零/],
    [{ ...EVERY.prism, polygon: [[0, 0], [0, 0], [1, 0], [0, 1]] }, /polygon 里相邻两点不能重合/],
    [{ ...EVERY.lathe, profile: [[0, 0.1], [0, 0.2]] }, /profile 沿轴要有长度/],
    // 管线拐得太急，按角平分面对拼的截面会在内侧互相折进去：圆角被短线段截小到不足管半径，或者折角之间的线段太短
    [{ ...EVERY.tube, points: [[0, 0, 0], [0.06, 0, 0], [0.06, 0.06, 0]], radius: 0.05, bend: 0.1 }, /第 1 个拐点的圆角只放得下半径 0\.03.*小于 radius/],
    [{ ...EVERY.tube, points: [[0, 0, 0], [0.5, 0, 0], [0.5, 0.01, 0], [0, 0.01, 0]], radius: 0.05, bend: 0 }, /第 2 段太短/],
    [{ ...EVERY.sphere, at: [0, 0, NaN] }, /at 要是三个数/],
  ];
  assert.deepEqual(validateKit(kit({ p: [{ ...EVERY.box, size: [0.1, 0, 0.1] }] })), []); // 没有厚度的薄片照旧能搭
  for (const [item, re] of wrong) {
    const out = validateKit(kit({ p: [item] }));
    assert.ok(out.length >= 1 && out.some((m) => re.test(m)), `${JSON.stringify(item)} → ${JSON.stringify(out)}`);
  }
});

test('载入资产：零件清单写得不对，loadAssets 报 usage.bad-argument，说出是哪个资产、哪一项', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'beiming-kit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const good = join(dir, 'good.json'), bad = join(dir, 'bad.json'), broken = join(dir, 'broken.json');
  await writeFile(good, JSON.stringify(kit({ p: [EVERY.lathe] })));
  await writeFile(bad, JSON.stringify(kit({ p: [EVERY.lathe] }, 'kit-spec/0.1')));
  await writeFile(broken, '{ "format": ');
  assert.equal((await loadAssets({ 'asset:good@1': good }))['asset:good@1'].kind, 'kit');
  await assert.rejects(() => loadAssets({ 'asset:bad@1': bad }), (e) => e.code === 'usage.bad-argument' && /资产 asset:bad@1 的零件清单写得不对：零件 p 第 1 项的 shape "lathe"/.test(e.message));
  await assert.rejects(() => loadAssets({ 'asset:broken@1': broken }), (e) => e.code === 'usage.bad-argument' && /不是合法的 JSON/.test(e.message));
});

test('正交基与圆角：frameOf 对任意轴交回右手正交基，默认轴是 X、Y、Z；filletPath 的圆弧每一点离圆心都是 bend，两头和原折线相切', () => {
  const same = (got, want, what) => want.forEach((x, k) => near(got[k], x, 1e-12, what));
  same(frameOf().u, [1, 0, 0], '默认轴的 u');
  same(frameOf().v, [0, 1, 0], '默认轴的 v');
  same(frameOf().a, [0, 0, 1], '默认轴的 a');
  same(frameOf([0, 2, 0]).u, [1, 0, 0], '轴平行 Y 时的 u');
  same(frameOf([0, 2, 0]).v, [0, 0, -1], '轴平行 Y 时的 v');
  same(frameOf([0, -1, 0]).u, [-1, 0, 0], '轴是 −Y 时的 u');
  same(frameOf([0, -1, 0]).v, [0, 0, -1], '轴是 −Y 时的 v');
  for (const axis of [[0, 0, 1], [0, 1, 0], [0, -1, 0], [1, 0, 0], [1, 2, 3], [-0.3, 0.999, 0.01]]) {
    const { u, v, a } = frameOf(axis), d = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
    for (const [p, q, want] of [[u, u, 1], [v, v, 1], [a, a, 1], [u, v, 0], [v, a, 0], [u, a, 0]]) near(d(p, q), want, 1e-12, `轴 ${axis}`);
    near(d([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], a), 1, 1e-12, `轴 ${axis} 的手性`);
  }
  const corner = [[-1, 0, 0], [0, 0, 0], [0, 1, 0]];
  assert.deepEqual(filletPath(corner), corner);
  const path = filletPath(corner, 0.25);
  assert.equal(path.length, 2 + 7); // 90 度按每 15 度一段，圆弧 7 个点
  assert.deepEqual([path[0], path.at(-1)], [corner[0], corner[2]]);
  for (const p of path.slice(1, -1)) near(Math.hypot(p[0] + 0.25, p[1] - 0.25, p[2]), 0.25, 1e-12, '圆弧上的点到圆心');
  [[-0.25, 0, 0], [0, 0.25, 0]].forEach((want, i) => want.forEach((x, k) => near(path[i === 0 ? 1 : path.length - 2][k], x, 1e-12, '切点')));
  // 圆角大到相邻线段放不下：切点停在线段中点，两个相邻圆角共用的那一点不重复
  const zig = filletPath([[0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0]], 5);
  assert.ok(zig.every((p, i) => i === 0 || Math.hypot(p[0] - zig[i - 1][0], p[1] - zig[i - 1][1], p[2] - zig[i - 1][2]) > 1e-9));
});

test('距离场：八种形状里面为负、外面为正，包围盒包住里面的点；面上的点读数是零', () => {
  const inside = { box: [0.04, 0.04, 0.04], cylinder: [0.04, 0, 0.04], ring: [0.04, 0, 0], blades: [0.03, 0, 0], lathe: [0.04, 0.02, 0], tube: [0.05, 0, 0.005], prism: [0, 0.04, 0], sphere: [0.03, 0.03, 0] };
  const outside = { box: [0.06, 0, 0], cylinder: [0, 0, 0.06], ring: [0, 0, 0], blades: [0.03, 0, 0.01], lathe: [0.04, 0.09, 0], tube: [0.05, 0.05, 0], prism: [0.04, 0.03, 0], sphere: [0.04, 0.04, 0] };
  const surface = { box: [0.05, 0, 0], cylinder: [0.05, 0, 0], ring: [0.05, 0, 0], lathe: [0, 0.02, 0.05], tube: [0.05, 0.01, 0], prism: [0, 0, 0.01], sphere: [0, 0.05, 0] };
  for (const [shape, item] of Object.entries(EVERY)) {
    const prims = primitivesOf(kit({ p: [item] })), sdf = (p) => Math.min(...prims.map((q) => q.sdf(p)));
    assert.ok(sdf(inside[shape]) < 0, `${shape} 里面的点 ${sdf(inside[shape])}`);
    assert.ok(sdf(outside[shape]) > 0, `${shape} 外面的点 ${sdf(outside[shape])}`);
    if (surface[shape]) near(sdf(surface[shape]), 0, 1e-12, `${shape} 面上的点`);
    assert.ok(prims.some((q) => inside[shape].every((x, k) => x >= q.min[k] && x <= q.max[k])), `${shape} 的包围盒`);
    assert.ok(prims.every((q) => q.label === 'p[1]' && q.shape === shape));
  }
  assert.equal(primitivesOf(kit({ p: [{ ...EVERY.box, repeat: { count: 4, step: [0.2, 0, 0] } }, EVERY.blades] })).length, 4 + 3);
  // 车削件的剖面从轴上起、到半径 0.02 止：0.02 那头是平底，轴线上离平底 0.01 的里面读 -0.01，不会被轴上的假边拉成 0
  near(primitivesOf(kit({ p: [EVERY.lathe] }))[0].sdf([0, 0.09, 0]), -0.01, 1e-12, '车削件轴线上的读数');
});

test('审计：贴面相接的没有问题；穿进去的报穿模并量出深度；隔开的报悬空；同一个零件里重叠不算', () => {
  const flush = kit({ a: [box([0, 0, 0])], b: [box([0.1, 0, 0])], c: [EVERY.lathe].map((x) => ({ ...x, at: [0, 0.05, 0] })), d: [{ ...EVERY.sphere, at: [0, -0.1, 0] }] });
  const ok = auditKit(flush);
  assert.deepEqual([ok.format, ok.tolM, ok.ok, ok.problems, ok.counts.parts, ok.counts.primitives], ['kit-audit/0.1', DEFAULT_TOL_M, true, [], 4, 4]);
  assert.deepEqual(auditKit(flush), ok); // 同一份清单量两遍，结果一样

  const sunk = auditKit(kit({ a: [box([0, 0, 0])], b: [box([0.095, 0, 0])] }));
  assert.deepEqual(sunk.problems.map((p) => [p.kind, p.a, p.b, p.count]), [['sunk', 'a[1]', 'b[1]', 1]]);
  near(sunk.problems[0].depthM, 0.005, 0.0005, '两个方块重叠 5 毫米');
  near(sunk.problems[0].at[0], 0.0475, 0.001, '最深处在重叠的正中');
  // 刚好在容差里的不报
  assert.equal(auditKit(kit({ a: [box([0, 0, 0])], b: [box([0.0998, 0, 0])] })).ok, true);
  assert.equal(auditKit(kit({ a: [box([0, 0, 0]), box([0.05, 0, 0])] })).ok, true);

  const apart = auditKit(kit({ a: [box([0, 0, 0]), box([0.1, 0, 0])], b: [box([0.21, 0, 0])] }));
  assert.deepEqual(apart.problems, [{ kind: 'floating', parts: ['b'], members: ['b[1]'] }]);
  // 主体是包围盒体积合计最大的一组，不是件数最多的一组：一个大机身，旁边一组九片小扇叶没挨着，悬空的是扇叶
  const fan = [{ ...EVERY.blades, count: 9, at: [1, 0, 0] }, { ...EVERY.cylinder, radius: 0.012, depth: 0.01, at: [1, 0, 0] }];
  assert.deepEqual(auditKit(kit({ body: [box([0, 0, 0], [0.5, 0.5, 0.5])], fan })).problems, [{ kind: 'floating', parts: ['fan'], members: ['fan[1]', 'fan[2]'] }]);
  assert.equal(auditKit(kit({ a: [box([0, 0, 0]), box([0.1, 0, 0])], b: [box([0.2002, 0, 0])] })).ok, true);
  // 包围盒叠着、面没碰上的也算悬空：两个球斜着错开，球面之间还差 1.3 厘米
  assert.deepEqual(auditKit(kit({ a: [EVERY.sphere, box([0, -0.1, 0])], b: [{ ...EVERY.sphere, at: [0.08, 0.08, 0] }] })).problems, [{ kind: 'floating', parts: ['b'], members: ['b[1]'] }]);
  // 容差放大到一厘米半，隔开一厘米的就算碰上
  assert.equal(auditKit(kit({ a: [box([0, 0, 0])], b: [box([0.11, 0, 0])] }), { tolM: 0.015 }).ok, true);
  assert.throws(() => auditKit(kit({ a: [box([0, 0, 0])] }), { tolM: 0 }), /tolM 要是正数/);
  assert.throws(() => auditKit(kit({ a: [EVERY.lathe] }, 'kit-spec/0.1')), /清单不合 kit-spec/);
});

test('审计：管线两头落在接口的面上没有问题；短了一截的那头报端头没接上；穿过别的零件报穿模', () => {
  const posts = [box([0, 0, 0]), box([0.5, 0, 0]), box([0.25, -0.06, 0], [0.6, 0.02, 0.1])]; // 两根立柱站在一块底板上
  const pipe = (points) => [{ shape: 'tube', points, radius: 0.01, bend: 0.03, material: 'm' }];
  const route = [[0, 0.05, 0], [0, 0.2, 0], [0.5, 0.2, 0], [0.5, 0.05, 0]];
  assert.deepEqual(auditKit(kit({ posts, pipe: pipe(route) })).problems, []);
  const short = auditKit(kit({ posts, pipe: pipe([...route.slice(0, 3), [0.5, 0.06, 0]]) }));
  assert.deepEqual(short.problems, [{ kind: 'loose-end', a: 'pipe[1]', end: 'end', at: [0.5, 0.06, 0] }]);
  const through = auditKit(kit({ posts, wall: [box([0.25, 0.1, 0], [0.02, 0.3, 0.3])], pipe: pipe(route) }));
  assert.deepEqual(through.problems.map((p) => [p.kind, p.a, p.b]), [['sunk', 'wall[1]', 'pipe[1]']]);
  near(through.problems[0].depthM, 0.02, 0.002, '管线穿过 2 厘米厚的墙');
  // 细杆斜着穿过一块大板：重叠区又窄又斜，落不到粗网格的格点上，也要量出来（杆直径 2 毫米）
  const pin = auditKit(kit({ plate: [box([0, 0, 0], [1, 0.01, 1])], pin: [{ shape: 'tube', points: [[-0.4, -0.4, 0.3], [0.4, 0.4, -0.35]], radius: 0.001, material: 'm' }] }));
  const hit = pin.problems.filter((p) => p.kind === 'sunk');
  assert.deepEqual(hit.map((p) => [p.a, p.b]), [['plate[1]', 'pin[1]']]);
  near(hit[0].depthM, 0.002, 0.0004, '细杆斜穿大板');
});

test('审计自带的显卡清单：两组风扇叶各有 9 片扎进外壳约 1 毫米，供电接口悬在两块板之间', () => {
  const r = auditKit(RTX);
  assert.deepEqual(r.counts, { parts: 3, primitives: 90, pairs: 269 });
  assert.deepEqual(r.problems.map((p) => [p.kind, p.a ?? p.members.join(), p.b, p.count]), [['sunk', 'body[1]', 'fan_L[3]', 9], ['sunk', 'body[1]', 'fan_R[3]', 9], ['floating', 'body[5]', undefined, undefined]]);
  for (const p of r.problems.slice(0, 2)) near(p.depthM, 0.00104, 0.0001, `${p.b} 扎进外壳的深度`);
  const text = formatAudit('rtx-card', r);
  assert.match(text, /^rtx-card：3 个零件、90 个基本体，量了 269 对，容差 0\.0003 米，有问题 3 处\n {2}- 穿模：body\[1\] 和 fan_L\[3\] 互相穿进去 9 处/);
  assert.match(text, /悬空：body\[5\] 没有碰到主体/);
});

test('命令行：没有问题退出 0，有问题退出 4 并逐条写出来，--json 给机器读，用法不对退出 2', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'beiming-kit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const good = join(dir, 'good.json'), run = (...args) => spawnSync(process.execPath, [KIT, ...args], { encoding: 'utf8' });
  await writeFile(good, JSON.stringify(kit({ a: [box([0, 0, 0])], b: [box([0.1, 0, 0])] })));
  const ok = run(good);
  assert.deepEqual([ok.status, /2 个零件、2 个基本体.*没有问题/.test(ok.stdout)], [0, true], ok.stdout + ok.stderr);
  const bad = run(BUILTIN_ASSETS['asset:rtx-card@1'], '--json');
  assert.equal(bad.status, 4);
  assert.equal(Object.values(JSON.parse(bad.stdout))[0].problems.length, 3);
  assert.equal(run(BUILTIN_ASSETS['asset:rtx-card@1'], '--tol', '0.002').stdout.includes('穿模'), false); // 容差放到 2 毫米，1 毫米的穿模不报
  assert.equal(run(join(dir, 'missing.json')).status, 4); // 读不了的清单也算有问题
  assert.deepEqual([run().status, run(good, '--tol', '0').status, run('--nope').status], [2, 2, 2]);
});
