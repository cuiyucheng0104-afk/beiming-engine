// 北冥引擎 · 平滑曲线与弧长：稀疏折线 → Catmull-Rom 平滑曲线，并支持按弧长取点、求最近点。
// 曲线对象 sp = { pts: [[x, y], ...], L: 每点的累计弧长, total: 总长 }
//   catmullRom(P, steps)              P = [[x, y], ...]（至少 2 个点），每段细分 steps 份
//   pointAt(sp, d)                    弧长 d 处的点（两端夹住）
//   spanPoints(sp, d0, d1, step, f)   从弧长 d0 到 d1 每 step 取一点 [x, y, f(d)]，末点落在 d1（给 engine/core/stroke.js 当带笔压的中心线）
//   project(sp, x, y)                 → [到曲线的最近距离, 最近点的弧长, 在曲线哪一侧 ±1]
//
// 来源：catmullRom() 改写自 LemoLab 的 lemo-opuscar（cases/vendor/lemo-opuscar/styles/urban-sketch/demo/engine.js 的 spline，
// 固定提交 bebbbe1）；曲线对象 { pts, L, total } 与 pointAt、project 的做法取自同库 styles/transit-map/demo/film.js；按其 MIT 许可
// 使用并保留版权声明，许可全文见 docs/rights/third-party-notices/LemoLab-MIT.txt；spanPoints 与 project 的侧向符号为北冥引擎原创。
// @provenance lemo-opuscar@bebbbe1:styles/urban-sketch/demo/engine.js
// @provenance lemo-opuscar@bebbbe1:styles/transit-map/demo/film.js
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 LemoLab
// LemoLab 部分的许可原文（作品站按文件分发这些模块，许可声明随文件走；与 docs/rights/third-party-notices/LemoLab-MIT.txt 相同）：
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
//   documentation files (the "Software"), to deal in the Software without restriction, including without limitation
//   the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and
//   to permit persons to whom the Software is furnished to do so, subject to the following conditions:
//   The above copyright notice and this permission notice shall be included in all copies or substantial portions
//   of the Software.
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
//   THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
//   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
//   CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//   IN THE SOFTWARE.

import { clamp, lerp } from '../core/math.js';

export function catmullRom(P, steps) {
  if (!(Number.isInteger(steps) && steps >= 1)) throw new TypeError(`catmullRom：steps 必须是正整数，收到 ${JSON.stringify(steps)}`);
  if (!P || !P.length) return { pts: [], L: [], total: 0 };
  const out = [];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)], p1 = P[i], p2 = P[i + 1], p3 = P[Math.min(P.length - 1, i + 2)];
    for (let k = 0; k < steps; k++) {
      const u = k / steps, u2 = u * u, u3 = u2 * u;
      out.push([0, 1].map(d => 0.5 * ((2 * p1[d]) + (-p0[d] + p2[d]) * u + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * u2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * u3)));
    }
  }
  out.push(P[P.length - 1]);
  const L = [0]; for (let i = 1; i < out.length; i++) L.push(L[i - 1] + Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]));
  return { pts: out, L, total: L[L.length - 1] };
}

export function pointAt(sp, d) {
  const { pts, L } = sp; if (d <= 0) return pts[0]; if (d >= sp.total) return pts[pts.length - 1];
  let i = 1; while (L[i] < d) i++;
  const u = (d - L[i - 1]) / (L[i] - L[i - 1] || 1);
  return [lerp(pts[i - 1][0], pts[i][0], u), lerp(pts[i - 1][1], pts[i][1], u)];
}

export function spanPoints(sp, d0, d1, step, f) {
  if (!(typeof step === 'number' && Number.isFinite(step) && step > 0)) {
    throw new TypeError(`spanPoints：step 必须是有限正数，收到 ${JSON.stringify(step)}`);
  }
  const pts = [];
  for (let d = d0; d < d1; d += step) { const q = pointAt(sp, d); pts.push([q[0], q[1], f(d)]); }
  const q1 = pointAt(sp, d1); pts.push([q1[0], q1[1], f(d1)]);
  return pts;
}

export function project(sp, x, y) {
  const { pts, L } = sp;
  if (!pts.length) return [Infinity, 0, 1];
  if (pts.length === 1) return [Math.hypot(pts[0][0] - x, pts[0][1] - y), L[0] ?? 0, 1];
  let best = Infinity, bs = 0, side = 1;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
    const u = clamp(((x - ax) * dx + (y - ay) * dy) / l2);
    const px = ax + u * dx - x, py = ay + u * dy - y, d = px * px + py * py;
    if (d < best) { best = d; bs = L[i] + u * (L[i + 1] - L[i]); side = dx * (y - ay) - dy * (x - ax) >= 0 ? 1 : -1; }
  }
  return [Math.sqrt(best), bs, side];
}
