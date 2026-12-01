// 逐组比对被测与标准答案。合格：|被测−标准| ≤ rel·|标准| + abs；任一边非有限数单独计数并判不合格。
// abs 是一个数（各输出分量共用），或每个输出分量各一个数的数组：一组输出里只有个别分量有相减抵消时，abs 只给那几个，
// 别的分量不靠它兜底。
// 一组有多个输出分量时，任一分量不合格整组不合格。最差的几组按「差值 / 容差」排序。
// maxRel 统计全部分量；maxRelNonTiny 只统计 rel·|标准| ≥ 这个分量的 abs 的分量，即不靠绝对容差兜底的地方。
// zeroRef 是标准答案整组为 0 的组数：带「返回零」分支的函数（半球检查不过等）用它报走到那一支的比例。
// skip(标准答案这一组, 被测这一组, 这一组的输入) 为真的组不比，只计数到 skipped：给登记表里写明了理由的病态区域用。
// 不比是因为那里条件数大、两边的值对不齐，不是因为可以出坏值：任一边有非有限数的组不问 skip，照样判不合格。
// needAbs 是让全部有限分量都合格所需的最小 abs（只靠 rel 时为 0），needAbsBy 按输出分量各记一个，用来定 abs；
// absOk 是「每个分量的实测差值都在它的 abs 的一半以内」。
// exempt(标准答案这一组, 被测这一组, 这一组的输入) 返回这一组里不比的输出分量下标（空数组或假值：全比），只计数到 exempted：
// 一组里只有部分输出病态时用（Voronoi 两点近等距时的颜色与位置），别的分量照比。任一分量非有限照样判不合格。
// 两边不一样长、不是整组、输入的组数对不上（读回被截断、接错了输出）直接抛错，不拿短的那一边的长度比。

/** @returns {{ groups, fails, nonFinite, zeroRef, skipped, exempted, needAbs, needAbsBy: number[], absOk, maxRel, maxRelNonTiny, worst: { index, input, ref, test, relErr, ratio }[] }} */
export function compare({ input, nIn, ref, test, nOut, rel, abs, skip, exempt, worst: keep = 5 }) {
  const groups = ref.length / nOut;
  if (test.length !== ref.length || !Number.isInteger(groups) || input.length !== groups * nIn) throw new Error(`比不了：标准 ${ref.length} 个数、被测 ${test.length} 个、输入 ${input.length} 个，每组输出 ${nOut} 个、输入 ${nIn} 个`);
  const absOf = Array.isArray(abs) ? c => abs[c] : () => abs;
  if (Array.isArray(abs) && abs.length !== nOut) throw new Error(`abs 有 ${abs.length} 个，每组输出 ${nOut} 个`);
  let fails = 0, nonFinite = 0, zeroRef = 0, skipped = 0, exempted = 0, maxRel = 0, maxRelNonTiny = 0;
  const worst = [], needAbsBy = new Float64Array(nOut);
  for (let g = 0; g < groups; g++) {
    const o = g * nOut;
    if (skip) {
      let finite = true;
      for (let k = o; k < o + nOut && finite; k++) finite = Number.isFinite(ref[k]) && Number.isFinite(test[k]);
      if (finite && skip(ref.subarray(o, o + nOut), test.subarray(o, o + nOut), input.subarray(g * nIn, (g + 1) * nIn))) { skipped++; continue; }
    }
    let ratio = 0, relErr = 0, bad = false, zero = true;
    const off = exempt ? exempt(ref.subarray(o, o + nOut), test.subarray(o, o + nOut), input.subarray(g * nIn, (g + 1) * nIn)) || [] : [];
    if (off.length) exempted++;
    for (let c = 0; c < nOut; c++) {
      const r = ref[o + c], t = test[o + c], a = absOf(c);
      if (r !== 0) zero = false;
      if (!Number.isFinite(r) || !Number.isFinite(t)) { bad = true; ratio = Infinity; relErr = Infinity; continue; }
      if (off.includes(c)) continue;
      const d = Math.abs(t - r), tol = rel * Math.abs(r) + a;
      needAbsBy[c] = Math.max(needAbsBy[c], d - rel * Math.abs(r));
      if (d > tol) bad = true;
      ratio = Math.max(ratio, d === 0 ? 0 : d / tol);
      if (r !== 0) relErr = Math.max(relErr, d / Math.abs(r));
      if (r !== 0 && rel * Math.abs(r) >= a) maxRelNonTiny = Math.max(maxRelNonTiny, d / Math.abs(r));
    }
    if (relErr === Infinity) nonFinite++; else maxRel = Math.max(maxRel, relErr);
    if (bad) fails++;
    if (zero) zeroRef++;
    if (ratio > 0 && (worst.length < keep || ratio > worst[worst.length - 1].ratio)) {
      worst.push({ index: g, input: [...input.subarray(g * nIn, (g + 1) * nIn)], ref: [...ref.subarray(g * nOut, (g + 1) * nOut)], test: [...test.subarray(g * nOut, (g + 1) * nOut)], relErr, ratio });
      worst.sort((a, b) => b.ratio - a.ratio);
      if (worst.length > keep) worst.pop();
    }
  }
  return { groups, fails, nonFinite, zeroRef, skipped, exempted, needAbs: Math.max(...needAbsBy), needAbsBy: [...needAbsBy], absOk: needAbsBy.every((v, c) => v <= absOf(c) / 2), maxRel, maxRelNonTiny, worst };
}

/** float32 数 x 处的一个末位（相邻 float32 的间距）；0 与非规格数取最小规格数的末位 2^-149 */
export function ulpOf(x) {
  const e = (new Uint32Array(Float32Array.of(x).buffer)[0] >>> 23) & 0xff;
  return 2 ** (Math.max(e, 1) - 150);
}

/**
 * 分段平均偏差（以末位计）：默认对单输入、单输出的函数，被测减标准除以标准处的末位，按输入在每一段里对数等分成 bins 个小段求平均，
 * 每段取小段平均的绝对值最大者，超过这一段的 max 记一段不合格。查的是「误差随位置光滑变化、一段里同号」这种逐组比查不出的偏差。
 * segments：[{ lo, hi, bins, max }]，分段的量落在 [lo, hi) 的组进这一段。
 * of：可选，(标准这一组, 被测这一组, 输入这一组) => [分段的量, 以末位计的差]，给多输入、多输出或要折算的项用；差不是有限数的组不算
 * （两边的值本身不是有限数由 compare 判，不在这里）。
 * 一段里一组都没有、或有小段是空的（emptyBins > 0），这一段也记不合格：那一块的门槛没在查任何东西。
 * @returns {{ fails, segments: { lo, hi, max, worst, worstBin: [number, number], n, emptyBins }[] }}
 */
export function ulpBias({ input, ref, test, segments, nIn = 1, nOut = 1, of = (r, t, i) => [i[0], (t[0] - r[0]) / ulpOf(r[0])] }) {
  const groups = ref.length / nOut, xs = new Float64Array(groups), ds = new Float64Array(groups);
  for (let g = 0; g < groups; g++) [xs[g], ds[g]] = of(ref.subarray(g * nOut, (g + 1) * nOut), test.subarray(g * nOut, (g + 1) * nOut), input.subarray(g * nIn, (g + 1) * nIn));
  const out = segments.map(({ lo, hi, bins, max }) => {
    const sum = new Float64Array(bins), cnt = new Float64Array(bins), w = Math.log(hi / lo) / bins;
    for (let g = 0; g < groups; g++) {
      const x = xs[g];
      if (!(x >= lo && x < hi) || !Number.isFinite(ds[g])) continue;
      const k = Math.min(bins - 1, Math.floor(Math.log(x / lo) / w));
      sum[k] += ds[g];
      cnt[k]++;
    }
    let worst = 0, at = 0;
    for (let k = 0; k < bins; k++) if (cnt[k] && Math.abs(sum[k] / cnt[k]) >= Math.abs(worst)) { worst = sum[k] / cnt[k]; at = k; }
    return { lo, hi, max, worst, worstBin: [lo * Math.exp(at * w), lo * Math.exp((at + 1) * w)], n: cnt.reduce((a, b) => a + b, 0), emptyBins: cnt.filter(c => c === 0).length };
  });
  return { fails: out.filter(s => !(Math.abs(s.worst) <= s.max) || s.emptyBins > 0).length, segments: out };
}
