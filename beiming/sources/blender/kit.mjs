// Blender 帧源 · 零件清单（kit-spec）：结构校验，和渲染之前的几何审计。纯计算，不起 Blender、不读墙钟、没有随机。
//   validateKit(spec) → string[]            清单写法上的问题；空数组是合格。host.mjs 的 loadAssets 载 .json 资产时调
//   primitivesOf(spec) → 基本体[]            每个零件项展开成带距离场和包围盒的基本体（box 的 repeat 逐个展开，blades 逐片展开）
//   auditKit(spec, { tolM }) → 审计结果      穿模（sunk）、悬空（floating）、管线端头没接上（loose-end）
// 命令行：node beiming/sources/blender/kit.mjs <清单.json>… [--json] [--tol <米>]   退出码 0 没有问题，4 有问题，2 用法不对
// 单位与坐标同 kit-spec：长度米，北冥坐标（右手系，Y 向上）。形状的搭法以同目录 assets.py 为准，这里的距离场照它的几何写。
// 做法参考：零件词汇（车削件、管线、棱柱）和「先记下真实形状、再量穿模与支撑」的审计思路来自 wheresryan22/anatomy（MIT），这里是另写的实现，没有用它的代码。
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const KIT_FORMATS = ['kit-spec/0.1', 'kit-spec/0.2'];
const SHAPES_01 = ['box', 'cylinder', 'ring', 'blades'];
const SHAPES_02 = [...SHAPES_01, 'lathe', 'tube', 'prism', 'sphere'];
/** 审计的默认容差（米）：穿进去比它深算穿模，隔开比它远算没碰上。和帧源 intersect 查询的示例容差同一个数 */
export const DEFAULT_TOL_M = 0.0003;
// 管线在一个拐点上最多转这么多度：再大，按折角对拼的截面会拉得很长
const MAX_TURN_DEG = 150;

const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const mul = (a, k) => a.map((x) => x * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => mul(a, 1 / len(a));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round = (x) => Math.round(x * 1e6) / 1e6;

/** 从轴向量定一组正交基 { u, v, a }：u = Y × a，v = a × u；a 平行 Y 时式子里的 Y 换成 −Z（a 是 +Y 时 u 是 +X、v 是 −Z）。assets.py 的 _frame 是同一个算法 */
export function frameOf(axis = [0, 0, 1]) {
  const a = unit(axis), u = unit(cross(Math.abs(a[1]) > 0.999 ? [0, 0, -1] : [0, 1, 0], a));
  return { u, v: cross(a, u), a };
}

/** 折线的拐角换成半径 bend 的圆弧，切点最远到相邻线段的一半；重合的点只留一个。assets.py 的 _fillet 是同一个算法 */
export function filletPath(points, bend = 0) {
  const out = [points[0]];
  for (let i = 1; i < points.length - 1 && bend > 0; i++) {
    const e1 = sub(points[i], points[i - 1]), e2 = sub(points[i + 1], points[i]), l1 = len(e1), l2 = len(e2);
    const d1 = mul(e1, 1 / l1), d2 = mul(e2, 1 / l2), theta = Math.acos(clamp(dot(d1, d2), -1, 1));
    if (theta < 1e-6) { out.push(points[i]); continue; }
    const t = Math.min(bend * Math.tan(theta / 2), l1 / 2, l2 / 2), r = t / Math.tan(theta / 2);
    const n = unit(sub(d2, mul(d1, dot(d1, d2)))), c = add(sub(points[i], mul(d1, t)), mul(n, r));
    const k = Math.max(2, Math.ceil(theta / (Math.PI / 12)));
    for (let j = 0; j <= k; j++) {
      const phi = (theta * j) / k;
      out.push(add(sub(c, mul(n, r * Math.cos(phi))), mul(d1, r * Math.sin(phi))));
    }
  }
  if (bend > 0) out.push(points.at(-1));
  else out.push(...points.slice(1));
  return out.filter((p, i) => i === 0 || len(sub(p, out[i - 1])) > 1e-9);
}

// ------------------------------------------------------------------------------------------------
// 校验

const num = (x) => typeof x === 'number' && Number.isFinite(x);
const pos = (x) => num(x) && x > 0;
const vec = (x, n) => Array.isArray(x) && x.length === n && x.every(num);
const count = (x) => Number.isInteger(x) && x >= 1;
const record = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

function itemProblems(item) {
  const out = [], need = (ok, what) => { if (!ok) out.push(what); };
  const axis = () => need(item.axis === undefined || (vec(item.axis, 3) && len(item.axis) > 0), 'axis 要是不为零的三个数');
  if (item.shape !== 'tube') need(vec(item.at, 3), 'at 要是三个数');
  if (item.shape === 'box') {
    need(vec(item.size, 3) && item.size.every((x) => x >= 0), 'size 要是三个不小于零的数');
    need(item.bevel === undefined || (num(item.bevel) && item.bevel >= 0), 'bevel 要是不小于零的数');
    need(item.repeat === undefined || (record(item.repeat) && count(item.repeat.count) && vec(item.repeat.step, 3)), 'repeat 要写成 { count: 正整数, step: 三个数 }');
  } else if (item.shape === 'cylinder') {
    need(pos(item.radius) && pos(item.depth), 'radius、depth 要是正数');
  } else if (item.shape === 'ring') {
    need(pos(item.inner) && pos(item.outer) && item.inner < item.outer && pos(item.depth), 'inner、outer、depth 要是正数，且 inner 小于 outer');
  } else if (item.shape === 'blades') {
    need(count(item.count) && num(item.inner) && item.inner >= 0 && pos(item.outer) && item.inner < item.outer, 'count 要是正整数，inner 不小于零且小于 outer');
    need(pos(item.width) && pos(item.thickness) && num(item.pitchDeg), 'width、thickness 要是正数，pitchDeg 要是数');
  } else if (item.shape === 'lathe') {
    axis();
    const p = item.profile, ok = Array.isArray(p) && p.length >= 2 && p.every((q) => vec(q, 2) && q[1] >= 0);
    need(ok, 'profile 要是至少两个 [沿轴的位置, 半径]，半径不小于零');
    if (ok) {
      need(p.some((q) => q[1] > 0), 'profile 的半径不能全是零');
      need(p.every((q, i) => i === 0 || q[1] > 0 || p[i - 1][1] > 0), 'profile 里相邻两点不能都在轴上');
      need(p.every((q, i) => i === 0 || q[0] !== p[i - 1][0] || q[1] !== p[i - 1][1]), 'profile 里相邻两点不能重合');
      need(p.some((q) => q[0] !== p[0][0]), 'profile 沿轴要有长度（不能所有点都在同一个位置上）');
    }
  } else if (item.shape === 'tube') {
    const p = item.points, ok = Array.isArray(p) && p.length >= 2 && p.every((q) => vec(q, 3));
    need(ok, 'points 要是至少两个 [x, y, z]');
    need(pos(item.radius), 'radius 要是正数');
    need(item.bend === undefined || (num(item.bend) && (item.bend === 0 || item.bend >= item.radius)), 'bend 要么不写或写 0（折角），要么不小于 radius');
    if (ok && pos(item.radius)) {
      const dirs = p.slice(1).map((q, i) => sub(q, p[i])), L = dirs.map(len);
      need(L.every((l) => l > 0), 'points 里相邻两点不能重合');
      if (L.every((l) => l > 0)) {
        // turn[i] 是第 i + 1 个拐点（points 的第 i + 2 个点）上转过的角
        const turn = dirs.slice(1).map((d, i) => Math.acos(clamp(dot(unit(d), unit(dirs[i])), -1, 1))), R = item.radius;
        need(turn.every((t) => t <= (MAX_TURN_DEG * Math.PI) / 180), `一个拐点上最多转 ${MAX_TURN_DEG} 度`);
        // 截面是按拐点的角平分面对拼的：拐得太急、线段太短，相邻两个拼面会在管子内侧先交上，搭出来的网格自己穿自己
        if (item.bend > 0) {
          turn.forEach((t, i) => {
            const fit = t < 1e-6 ? Infinity : Math.min(item.bend * Math.tan(t / 2), L[i] / 2, L[i + 1] / 2) / Math.tan(t / 2);
            need(fit >= R * (1 - 1e-9), `第 ${i + 1} 个拐点的圆角只放得下半径 ${round(fit)}（切点最远到相邻线段的一半），小于 radius ${R}：把相邻的线段拉长，或者把 radius 调小`);
          });
        } else {
          L.forEach((l, k) => {
            const least = R * ((k > 0 ? Math.tan(turn[k - 1] / 2) : 0) + (k < turn.length ? Math.tan(turn[k] / 2) : 0));
            need(l >= least * (1 - 1e-9), `第 ${k + 1} 段太短（${round(l)} 米）：折角对拼的截面会在内侧互相折进去，至少要 ${round(least)} 米，或者把 radius 调小、改用圆角`);
          });
        }
      }
    }
  } else if (item.shape === 'prism') {
    axis();
    const g = item.polygon, ok = Array.isArray(g) && g.length >= 3 && g.every((q) => vec(q, 2));
    need(ok, 'polygon 要是至少三个 [u, v]');
    if (ok) {
      need(g.every((q, i) => q[0] !== g.at(i - 1)[0] || q[1] !== g.at(i - 1)[1]), 'polygon 里相邻两点不能重合（首尾两点也算相邻）');
      need(Math.abs(g.reduce((sum, q, i) => sum + g.at(i - 1)[0] * q[1] - q[0] * g.at(i - 1)[1], 0)) > 0, 'polygon 围出的面积不能是零');
    }
    need(pos(item.depth), 'depth 要是正数');
  } else if (item.shape === 'sphere') {
    need(pos(item.radius), 'radius 要是正数');
  }
  return out;
}

/** 清单写法上的问题，一条一句；空数组是合格。只管零件：材质、灯和环境光的字段由 assets.py 用到时自己报 */
export function validateKit(spec) {
  if (!record(spec)) return ['清单要是一个对象'];
  if (!KIT_FORMATS.includes(spec.format)) return [`format 要是 ${KIT_FORMATS.join(' 或 ')}，给的是 ${JSON.stringify(spec.format)}`];
  if (!record(spec.materials) || !record(spec.parts) || !Object.keys(spec.parts).length) return ['materials 和 parts 要是对象，parts 里至少一个零件'];
  const shapes = spec.format === 'kit-spec/0.1' ? SHAPES_01 : SHAPES_02, out = [];
  for (const [part, items] of Object.entries(spec.parts)) {
    if (!Array.isArray(items) || !items.length) { out.push(`零件 ${part} 要是至少一项的数组`); continue; }
    items.forEach((item, i) => {
      const where = `零件 ${part} 第 ${i + 1} 项`;
      if (!record(item)) return out.push(`${where}要是对象`);
      if (!shapes.includes(item.shape)) return out.push(`${where}的 shape ${JSON.stringify(item.shape)} 不在 ${spec.format} 里（${shapes.join('、')}）${SHAPES_02.includes(item.shape) ? '：这个形状从 kit-spec/0.2 起才有' : ''}`);
      if (!Object.hasOwn(spec.materials, item.material)) out.push(`${where}的材质 ${JSON.stringify(item.material)} 不在 materials 里`);
      for (const p of itemProblems(item)) out.push(`${where}（${item.shape}）：${p}`);
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// 距离场：外正内负

/** 点到闭合多边形的带符号距离（里面为负） */
function sdPolygon(px, py, poly) {
  let d = Infinity, inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], ex = poly[i][0] - ax, ey = poly[i][1] - ay, wx = px - ax, wy = py - ay;
    const t = clamp((wx * ex + wy * ey) / (ex * ex + ey * ey || 1), 0, 1);
    d = Math.min(d, (wx - ex * t) ** 2 + (wy - ey * t) ** 2);
    if ((ay > py) !== (poly[i][1] > py) && px < ax + ((py - ay) * ex) / ey) inside = !inside;
  }
  return (inside ? -1 : 1) * Math.sqrt(d);
}

// 两个方向各自的带符号距离合成一个：用在「截面 × 厚度」这类形状上
const combine = (d1, d2) => Math.hypot(Math.max(d1, 0), Math.max(d2, 0)) + Math.min(Math.max(d1, d2), 0);

/** 斜放的长方体：中心 c，三根单位轴 axes，三个半长 half */
function orientedBox(c, axes, half) {
  const reach = [0, 1, 2].map((k) => Math.abs(axes[0][k]) * half[0] + Math.abs(axes[1][k]) * half[1] + Math.abs(axes[2][k]) * half[2]);
  return {
    sdf(p) {
      const q = sub(p, c), d = axes.map((ax, i) => Math.abs(dot(q, ax)) - half[i]);
      return Math.hypot(Math.max(d[0], 0), Math.max(d[1], 0), Math.max(d[2], 0)) + Math.min(Math.max(d[0], d[1], d[2]), 0);
    },
    min: sub(c, reach), max: add(c, reach),
  };
}

/** 回转体：闭合的截面多边形 [沿轴的位置, 半径] 绕过 at、方向 a 的轴转一圈 */
function revolved(at, a, poly) {
  const s0 = Math.min(...poly.map((q) => q[0])), s1 = Math.max(...poly.map((q) => q[0])), r = Math.max(...poly.map((q) => Math.abs(q[1])));
  const p0 = add(at, mul(a, s0)), p1 = add(at, mul(a, s1));
  return {
    sdf(p) {
      const q = sub(p, at), s = dot(q, a);
      return sdPolygon(s, len(sub(q, mul(a, s))), poly);
    },
    min: [0, 1, 2].map((k) => Math.min(p0[k], p1[k]) - r), max: [0, 1, 2].map((k) => Math.max(p0[k], p1[k]) + r),
  };
}

// 从轴上起、到轴上止的剖面：对着轴镜像一份拼成闭合截面，轴上就没有假的边
const mirrored = (profile) => [...profile, ...profile.toReversed().map(([s, r]) => [s, -r])];

/** 把清单的每个零件项展开成基本体 { part, item, label, shape, sdf, min, max, ends? }；label 是 零件名[第几项]，repeat 和 blades 展开出的几个同一个 label；ends 只有管线有，是两个端头的中心 */
export function primitivesOf(spec) {
  const out = [];
  for (const [part, items] of Object.entries(spec.parts)) {
    items.forEach((item, i) => {
      const push = (geom) => out.push({ part, item: i, label: `${part}[${i + 1}]`, shape: item.shape, ...geom });
      const Z = [0, 0, 1];
      if (item.shape === 'box') {
        // shortcut: 倒角不进距离场，按没倒角的方块量（偏保守，差不到一个倒角宽）；要量到倒角时换成圆角方块的距离场
        const rep = item.repeat ?? { count: 1, step: [0, 0, 0] };
        for (let k = 0; k < rep.count; k++) push(orientedBox(add(item.at, mul(rep.step, k)), [[1, 0, 0], [0, 1, 0], Z], mul(item.size, 0.5)));
      } else if (item.shape === 'cylinder') {
        push(revolved(item.at, Z, mirrored([[-item.depth / 2, item.radius], [item.depth / 2, item.radius]])));
      } else if (item.shape === 'ring') {
        const h = item.depth / 2;
        push(revolved(item.at, Z, [[-h, item.inner], [-h, item.outer], [h, item.outer], [h, item.inner]]));
      } else if (item.shape === 'blades') {
        // 同 assets.py 的 _blades：先绕自己的长轴（局部 X）转 pitchDeg，再挪到半径中点，再绕 Z 均布
        const pitch = (item.pitchDeg * Math.PI) / 180, half = [(item.outer - item.inner) / 2, item.width / 2, item.thickness / 2];
        for (let k = 0; k < item.count; k++) {
          const phi = (2 * Math.PI * k) / item.count, c = Math.cos(phi), s = Math.sin(phi);
          const x = [c, s, 0], y = add(mul([-s, c, 0], Math.cos(pitch)), mul(Z, Math.sin(pitch))), z = add(mul([-s, c, 0], -Math.sin(pitch)), mul(Z, Math.cos(pitch)));
          push(orientedBox(add(item.at, mul(x, (item.inner + item.outer) / 2)), [x, y, z], half));
        }
      } else if (item.shape === 'lathe') {
        push(revolved(item.at, frameOf(item.axis).a, mirrored(item.profile)));
      } else if (item.shape === 'prism') {
        const { u, v, a } = frameOf(item.axis), h = item.depth / 2;
        const corners = item.polygon.flatMap(([x, y]) => [-h, h].map((w) => add(item.at, add(add(mul(u, x), mul(v, y)), mul(a, w)))));
        push({
          sdf(p) {
            const q = sub(p, item.at);
            return combine(sdPolygon(dot(q, u), dot(q, v), item.polygon), Math.abs(dot(q, a)) - h);
          },
          min: [0, 1, 2].map((k) => Math.min(...corners.map((c) => c[k]))), max: [0, 1, 2].map((k) => Math.max(...corners.map((c) => c[k]))),
        });
      } else if (item.shape === 'sphere') {
        const r = [item.radius, item.radius, item.radius];
        push({ sdf: (p) => len(sub(p, item.at)) - item.radius, min: sub(item.at, r), max: add(item.at, r) });
      } else if (item.shape === 'tube') {
        // shortcut: 按一段段平头圆柱的并集量，拐点外侧缺一小块楔形（折角越大缺得越多）；要量准拐点时换成对拼截面的距离场
        const path = filletPath(item.points, item.bend), R = item.radius;
        const segs = path.slice(1).map((b, k) => ({ mid: mul(add(path[k], b), 0.5), dir: unit(sub(b, path[k])), half: len(sub(b, path[k])) / 2 }));
        push({
          sdf(p) {
            let d = Infinity;
            for (const { mid, dir, half } of segs) {
              const q = sub(p, mid), s = dot(q, dir);
              d = Math.min(d, combine(len(sub(q, mul(dir, s))) - R, Math.abs(s) - half));
            }
            return d;
          },
          min: [0, 1, 2].map((k) => Math.min(...path.map((q) => q[k])) - R), max: [0, 1, 2].map((k) => Math.max(...path.map((q) => q[k])) + R),
          ends: [path[0], path.at(-1)],
        });
      }
    });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// 审计

// 在盒子里找 f 最小的点：8³ 个点的网格，每层以当前最好的点为中心把盒子缩到七成，共 12 层；一样好的点里取离盒子中心近的。
// 给了 seed 就从它起步：网格上没有比它更好的点时，盒子围着它缩
// （f 常有一片平台，比如沿着管线的轴向距离不变：取靠角上的点，下一层就把真正的最低点缩到盒子外面去了）
// shortcut: 定数网格，f 的谷很窄又不沿坐标轴时会量偏（量出的间距偏大、穿深偏浅）；要更准就加层数，或者换成按面采样
function minimize(f, lo, hi, seed) {
  const box = [lo, hi], N = 8, EPS = 1e-12;
  let best = seed ? f(seed) : Infinity, at = seed ?? lo;
  for (let level = 0; level < 12; level++) {
    const ext = [0, 1, 2].map((k) => hi[k] - lo[k]), step = ext.map((e) => e / (N - 1));
    let off = Infinity;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) {
      const p = [lo[0] + step[0] * i, lo[1] + step[1] * j, lo[2] + step[2] * k], v = f(p);
      if (v > best + EPS) continue;
      const d = (i - (N - 1) / 2) ** 2 + (j - (N - 1) / 2) ** 2 + (k - (N - 1) / 2) ** 2;
      if (v < best - EPS || d < off) { best = Math.min(best, v); at = p; off = d; }
    }
    lo = [0, 1, 2].map((k) => Math.max(box[0][k], at[k] - 0.35 * ext[k]));
    hi = [0, 1, 2].map((k) => Math.min(box[1][k], at[k] + 0.35 * ext[k]));
  }
  return { value: best, at };
}

/**
 * 两个基本体之间的带符号间距（米）和取到它的位置：正数是隔开多远，负数是穿进去多深，包围盒（各放大 tol）够不着的返回 null。
 * 间距：到两个形状的距离之和最小的点，那个最小值就是两个形状之间的距离。
 * 穿深（depth 为真、间距又在容差里才量）：max(sdfA, sdfB) 最小的点是重叠区里最靠里的一点，它到两个面的距离的两倍当作重叠的厚度。
 * 量穿深从量间距找到的那一点起步，再在它周围 64 倍容差的小盒子里细找一遍：细杆斜穿大板这类重叠区，整个盒子的粗网格一个点都落不进去。
 */
function separation(a, b, tol, depth) {
  const lo = [0, 1, 2].map((k) => Math.max(a.min[k], b.min[k]) - tol), hi = [0, 1, 2].map((k) => Math.min(a.max[k], b.max[k]) + tol);
  if (lo.some((v, k) => v > hi[k])) return null;
  const gap = minimize((p) => Math.max(a.sdf(p), 0) + Math.max(b.sdf(p), 0), lo, hi);
  if (!depth || gap.value > tol) return { gapM: gap.value, at: gap.at };
  const both = (p) => Math.max(a.sdf(p), b.sdf(p)), wide = minimize(both, lo, hi, gap.at);
  const deep = minimize(both, wide.at.map((x, k) => Math.max(lo[k], x - 64 * tol)), wide.at.map((x, k) => Math.min(hi[k], x + 64 * tol)), wide.at);
  return deep.value < 0 ? { gapM: 2 * deep.value, at: deep.at } : { gapM: gap.value, at: gap.at };
}

/**
 * 渲染之前的几何审计。返回 { format, tolM, counts: { parts, primitives, pairs }, problems, ok }，problems 的每一条：
 *   sunk       两个不同零件的项互相穿进去，深过 tolM（同一个零件里的项是拼在一起的，重叠不算）：{ kind, a, b, count, depthM, at }，
 *              一对项记一条，count 是穿了几处（repeat、blades 展开出的各算一处），depthM 和 at 取最深的那处
 *   floating   一组项和主体之间没有任何接触，间距都大于 tolM：{ kind, parts, members }。主体是连在一起的各组里包围盒体积合计最大的那一组
 *   loose-end  管线的端头没有落在别的项上（只看端头的中心：它离别的项最近的面超过 tolM）：{ kind, a, end, at }
 * 只看静止的装配；零件拆开、移动过程中的穿模要到帧源里用 intersect、contact 查询逐帧量
 */
export function auditKit(spec, { tolM = DEFAULT_TOL_M } = {}) {
  const bad = validateKit(spec);
  if (bad.length) throw new TypeError(`清单不合 kit-spec：${bad.join('；')}`);
  if (!(typeof tolM === 'number' && tolM > 0 && Number.isFinite(tolM))) throw new TypeError('tolM 要是正数（米）');
  const prims = primitivesOf(spec), problems = [], sunk = new Map(), sunkDepth = new Map(), group = prims.map((_, i) => i);
  const find = (i) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
  let pairs = 0;
  for (let i = 0; i < prims.length; i++) for (let j = i + 1; j < prims.length; j++) {
    const a = prims[i], b = prims[j], sep = separation(a, b, tolM, a.part !== b.part);
    if (!sep) continue;
    pairs++;
    if (sep.gapM <= tolM) group[find(i)] = find(j);
    if (sep.gapM >= -tolM) continue; // 同一个零件的两项没量穿深，gapM 不会是负数
    const key = `${a.label}|${b.label}`, seen = sunk.get(key) ?? { kind: 'sunk', a: a.label, b: b.label, count: 0, depthM: 0, at: null };
    if (!sunk.has(key)) { sunk.set(key, seen); problems.push(seen); }
    seen.count++;
    const depth = -sep.gapM;
    if (seen.at === null || depth > sunkDepth.get(key)) {
      sunkDepth.set(key, depth);
      Object.assign(seen, { depthM: round(depth), at: sep.at.map(round) });
    }
  }
  const sizes = new Map();
  prims.forEach((q, i) => sizes.set(find(i), (sizes.get(find(i)) ?? 0) + (q.max[0] - q.min[0]) * (q.max[1] - q.min[1]) * (q.max[2] - q.min[2])));
  const main = [...sizes].reduce((m, e) => (e[1] > m[1] ? e : m))[0];
  for (const root of sizes.keys()) {
    if (root === main) continue;
    const members = prims.filter((_, i) => find(i) === root);
    problems.push({ kind: 'floating', parts: [...new Set(members.map((m) => m.part))], members: [...new Set(members.map((m) => m.label))] });
  }
  prims.forEach((t, i) => (t.ends ?? []).forEach((end, e) => {
    if (!prims.some((o, j) => j !== i && o.sdf(end) <= tolM)) problems.push({ kind: 'loose-end', a: t.label, end: e === 0 ? 'start' : 'end', at: end.map(round) });
  }));
  return { format: 'kit-audit/0.1', tolM, counts: { parts: Object.keys(spec.parts).length, primitives: prims.length, pairs }, problems, ok: problems.length === 0 };
}

/** 审计结果写成给人看的几行字 */
export function formatAudit(name, r) {
  const lines = [`${name}：${r.counts.parts} 个零件、${r.counts.primitives} 个基本体，量了 ${r.counts.pairs} 对，容差 ${r.tolM} 米，${r.ok ? '没有问题' : `有问题 ${r.problems.length} 处`}`];
  for (const p of r.problems) {
    if (p.kind === 'sunk') lines.push(`  - 穿模：${p.a} 和 ${p.b} 互相穿进去 ${p.count} 处，最深 ${p.depthM} 米，在 [${p.at.join(', ')}]。让两件贴面相接，或者把其中一件挪开`);
    else if (p.kind === 'floating') lines.push(`  - 悬空：${p.members.join('、')} 没有碰到主体。给它加一个托着它的零件，或者挪到贴上`);
    else lines.push(`  - 管线端头没接上：${p.a} 的${p.end === 'start' ? '起点' : '终点'} [${p.at.join(', ')}] 没有落在别的项上。让端头停在接口的面上`);
  }
  return lines.join('\n');
}

// argv[1] 可能带符号链接（macOS 的 /tmp、/var），import.meta.url 是解开之后的：不解开就比，直接运行会什么都不查
const entry = process.argv[1];
if (entry && existsSync(entry) && fileURLToPath(import.meta.url) === realpathSync(entry)) {
  const args = process.argv.slice(2), json = args.includes('--json'), t = args.indexOf('--tol');
  const tolM = t < 0 ? DEFAULT_TOL_M : Number(args[t + 1]);
  const files = args.filter((x, i) => x !== '--json' && x !== '--tol' && (t < 0 || i !== t + 1));
  if (!files.length || !(tolM > 0) || files.some((f) => f.startsWith('--'))) {
    process.stderr.write('用法：node beiming/sources/blender/kit.mjs <清单.json>… [--json] [--tol <米>]\n');
    process.exitCode = 2;
  } else {
    const results = {};
    for (const f of files) {
      try { results[f] = auditKit(JSON.parse(readFileSync(f, 'utf8')), { tolM }); }
      catch (e) { results[f] = { ok: false, error: e.message }; }
    }
    if (json) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    else for (const [f, r] of Object.entries(results)) process.stdout.write(`${r.error ? `${f}：${r.error}` : formatAudit(f, r)}\n`);
    process.exitCode = Object.values(results).every((r) => r.ok) ? 0 : 4;
  }
}
