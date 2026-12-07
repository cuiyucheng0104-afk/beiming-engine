// 北冥引擎 · 多视角绘制整合：在画面中校色、对齐边缘，在贴图中评估观测。
//   dilateMask(mask, width, height, radius) → 方形膨胀后的掩码。
//   chamferDistance(mask, width, height) → 各像素到掩码的倒角距离。
//   unchangedMask(before, after, region, width, height) → 指定区中原样交回的像素掩码。
//   paintRegion(solid, kept, width, height) → 待重画的几何区掩码。
//   blendFeathered(before, after, solid, kept, width, height) → 新旧画面羽化合成图。
//   matchBoundaryColor(before, after, solid, kept, width, height) → 边界低频色差校正后的新图。
//   clearOutside(image, keep, solid) → 清除未保留几何像素后的图。
//   occlusionContinuity({ width, height, dist, nrm, label }) → 各像素的遮挡连续性。
//   rimContinuity(同上画面几何) → 各像素在轮廓远侧的连续性。
//   preAlignView({ side, drawn, shot, solid, kept?, dist, nrm, label }, { reach1024 }?)
//       → { rgba, changed, cells, corrBefore, corrAfter, shiftMean, shiftMax }，位移以输出像素计。
//   atlasAdjacency({ width, height, pos, nrm, label }) → { linkX, linkY, texels, reach }。
//   measureSeams(rgba, chosen, adjacency, width, height) → { across, within, contrast, edges }。
//   carveSilhouetteBleed(views, guide) → { views, mask, texels, observations }，只复制被清除的可信度图。
//   画面和观测颜色均为显示编码的直通 RGBA；距离以米计，数组行主序，掩码非零为真。
import { estimatePlaneTolerance } from './jbu.js';

const params = Object.freeze({
  byte: 255, unchangedRadius: 3, unchangedGap: 6, paintRadius: 3, featherBand: 6,
  minArea: 64, boxRadius: 8, fadeLength: 120, epsilon: 1e-6, diagonal: Math.SQRT2,
  relGap: 0.04, absGap: 0.025, frontCap: 0.008, frontFraction: 0.5, normalSplit: 0.45,
  contour: 0.08, relativeDecay: 0.5, absoluteDecay: 0.4, minBand: 2, rimBand: 8,
  tapX: Object.freeze([1, -1, 0, 0, 2, -2, 0, 0]), tapY: Object.freeze([0, 0, 1, -1, 0, 0, 2, -2]),
  referenceSide: 1024, climbFloor: 0.004, ringBase: 0.15, ringGain: 0.62,
  reach1024: 6, minReach: 0.5, minSide: 32, workSide: 512, maxRadius: 10, grid: 24,
  windowFraction: 0.95, minHalf: 8, minWindow: 6, minCoverage: 0.12, anchorCoverage: 0.72,
  anchorWeight: 1.5, minEdge: 0.04, minScore: 0.30, scoreGain: 0.025, weightGain: 8,
  maxWeight: 2, stillWeight: 0.6, curvatureFloor: 1e-5, iterations: 8, smooth: 0.55,
  damping: 0.08, globalGain: 0.0015, localGain: 0.012, movedMin: 0.2, outputMin: 0.05,
  redLuma: 0.299, greenLuma: 0.587, blueLuma: 0.114,
  lumaEdge: 0.25, rgEdge: 0.35, ybEdge: 0.25, flatEdge: 1e-4, edgeFloor: 0.18, edgeRange: 0.65,
  clayWeight: 0.55, depthFloor: 0.02, depthScale: 0.025, leapBase: 0.75, leapGain: 0.25,
  labelEdge: 0.92, creaseDot: 0.88, creaseGain: 1.4, creaseCap: 0.95,
  blur: Object.freeze([1, 4, 6, 4, 1]), blurSum: 16,
  planeFactor: 0.45, reachSteps: 6, linkDot: 0.8, seamFloor: 0.5,
  clean: 0.9, rim: 0.85, offFloor: 42, spreadGain: 1.6, hueFloor: 22, hueGain: 0.9, hueOff: 30,
});

function size(width, height) {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError('宽高必须是非负整数');
  }
  return width * height;
}

function check(a, Type, n, name) {
  if (!(a instanceof Type) || a.length !== n) throw new RangeError(name + ' 的数组类型或长度与尺寸不符');
}

function checkPair(before, after, n) {
  check(before, Float32Array, 4 * n, 'before');
  check(after, Float32Array, 4 * n, 'after');
}

function unkept(solid, kept, n) {
  check(solid, Uint8Array, n, 'solid');
  check(kept, Uint8Array, n, 'kept');
  return solid.map((v, i) => v && !kept[i]);
}

function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

function sample(data, width, height, x, y, stride = 1, channel = 0) {
  x = clamp(x, 0, width - 1);
  y = clamp(y, 0, height - 1);
  const x0 = Math.floor(x), x1 = Math.min(x0 + 1, width - 1);
  const y0 = Math.floor(y), y1 = Math.min(y0 + 1, height - 1);
  const tx = x - x0, ty = y - y0;
  const a = (y0 * width + x0) * stride + channel, b = a + (x1 - x0) * stride;
  const next = (y1 - y0) * width * stride;
  return (data[a] * (1 - tx) + data[b] * tx) * (1 - ty)
    + (data[a + next] * (1 - tx) + data[b + next] * tx) * ty;
}

export function dilateMask(mask, width, height, radius) {
  const n = size(width, height);
  check(mask, Uint8Array, n, 'mask');
  const r = Math.floor(radius);
  if (!(r > 0) || !n) return mask.map(v => v !== 0);
  const rows = new Uint8Array(n), out = new Uint8Array(n);
  // 每行、每列各走两遍；到最近非零点的单向距离决定是否覆盖。
  function sweep(src, dst, start, step, length) {
    let last = -Infinity, next = Infinity;
    for (let k = 0; k < length; k++) {
      const a = start + k * step, j = length - 1 - k, b = start + j * step;
      if (src[a]) last = k;
      if (src[b]) next = j;
      if (last >= 0 && k - last <= r) dst[a] = 1;
      if (next < length && next - j <= r) dst[b] = 1;
    }
  }
  for (let y = 0; y < height; y++) sweep(mask, rows, y * width, 1, width);
  for (let x = 0; x < width; x++) sweep(rows, out, x, width, height);
  return out;
}

export function chamferDistance(mask, width, height) {
  const n = size(width, height);
  check(mask, Uint8Array, n, 'mask');
  const dist = Float32Array.from(mask, v => v ? 0 : Infinity);
  for (const step of [1, -1]) {
    for (let i = step === 1 ? 0 : n - 1; i >= 0 && i < n; i += step) {
      const x = i % width, prev = i - step * width;
      const left = x - step >= 0 && x - step < width, right = x + step >= 0 && x + step < width;
      let d = dist[i];
      if (left) d = Math.min(d, dist[i - step] + 1);
      if (prev >= 0 && prev < n) {
        d = Math.min(d, dist[prev] + 1);
        if (left) d = Math.min(d, dist[prev - step] + params.diagonal);
        if (right) d = Math.min(d, dist[prev + step] + params.diagonal);
      }
      dist[i] = d;
    }
  }
  return dist;
}

export function unchangedMask(before, after, region, width, height) {
  const n = size(width, height);
  checkPair(before, after, n);
  check(region, Uint8Array, n, 'region');
  const delta = new Float64Array(n), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = 4 * i;
    delta[i] = Math.max(Math.abs(after[p] - before[p]), Math.abs(after[p + 1] - before[p + 1]),
      Math.abs(after[p + 2] - before[p + 2]));
  }
  const r = params.unchangedRadius;
  for (let i = 0; i < n; i++) {
    if (!region[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    const x0 = Math.max(0, x - r), x1 = Math.min(width - 1, x + r);
    const y0 = Math.max(0, y - r), y1 = Math.min(height - 1, y + r);
    let sum = 0;
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) sum += delta[yy * width + xx];
    }
    out[i] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1)) < params.unchangedGap / params.byte;
  }
  return out;
}

export function paintRegion(solid, kept, width, height) {
  const u = unkept(solid, kept, size(width, height));
  const out = dilateMask(u, width, height, params.paintRadius);
  for (let i = 0; i < out.length; i++) if (!solid[i]) out[i] = 0;
  return out;
}

export function blendFeathered(before, after, solid, kept, width, height) {
  const n = size(width, height);
  checkPair(before, after, n);
  const u = unkept(solid, kept, n), far = chamferDistance(u, width, height);
  const out = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) {
    const t = !solid[i] || u[i] ? 1 : far[i] <= params.featherBand ? 1 - far[i] / (params.featherBand + 1) : 0;
    for (let p = 4 * i; p < 4 * i + 3; p++) out[p] = before[p] + (after[p] - before[p]) * t;
    out[4 * i + 3] = 1;
  }
  return out;
}

// 四通道分别存三路值和置信权重。
function pushPull(base, width, height) {
  const levels = [{ data: base.slice(), width, height }];
  while (width > 1 || height > 1) {
    const fine = levels.at(-1).data;
    const w = Math.ceil(width / 2), h = Math.ceil(height / 2), data = new Float64Array(4 * w * h);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x), a = fine[i + 3];
      if (!a) continue;
      const p = 4 * (Math.floor(y / 2) * w + Math.floor(x / 2));
      for (let c = 0; c < 3; c++) data[p + c] += fine[i + c] * a;
      data[p + 3] += a;
    }
    for (let p = 0; p < data.length; p += 4) {
      const sw = data[p + 3];
      if (!sw) continue;
      for (let c = 0; c < 3; c++) data[p + c] /= sw;
      data[p + 3] = Math.min(1, sw);
    }
    levels.push({ data, width: w, height: h });
    width = w; height = h;
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const fine = levels[l], coarse = levels[l + 1];
    for (let y = 0; y < fine.height; y++) for (let x = 0; x < fine.width; x++) {
      const i = 4 * (y * fine.width + x), a = fine.data[i + 3];
      if (a >= 1) continue;
      for (let c = 0; c < 3; c++) {
        const m = sample(coarse.data, coarse.width, coarse.height, (x + 0.5) / 2 - 0.5, (y + 0.5) / 2 - 0.5, 4, c);
        fine.data[i + c] = a * fine.data[i + c] + (1 - a) * m;
      }
      fine.data[i + 3] = 1;
    }
  }
  return levels[0].data;
}

function boundaryShift(before, after, known, toU, width, height) {
  const n = known.length, field = new Float64Array(4 * n);
  const radius = params.boxRadius;
  // 只求边界会读取的行和；每个窗口仍按坐标递增直接累加，复用两张图的分母。
  const rows = new Float64Array(7 * n), ready = new Uint8Array(n), sums = new Float64Array(7);
  for (let i = 0; i < n; i++) {
    if (!known[i] || toU[i] > params.featherBand) continue;
    const x = i % width, y = Math.floor(i / width);
    sums.fill(0);
    for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++) {
      const row = yy * width, q = row + x, k = 7 * q;
      if (!ready[q]) {
        for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
          if (!known[row + xx]) continue;
          const p = 4 * (row + xx);
          for (let c = 0; c < 3; c++) {
            rows[k + c] += before[p + c];
            rows[k + 3 + c] += after[p + c];
          }
          rows[k + 6]++;
        }
        ready[q] = 1;
      }
      for (let c = 0; c < 7; c++) sums[c] += rows[k + c];
    }
    if (sums[6] > params.epsilon) {
      for (let c = 0; c < 3; c++) field[4 * i + c] = sums[c] / sums[6] - sums[3 + c] / sums[6];
    }
    field[4 * i + 3] = 1;
  }
  return pushPull(field, width, height);
}

export function matchBoundaryColor(before, after, solid, kept, width, height) {
  const n = size(width, height);
  checkPair(before, after, n);
  const u = unkept(solid, kept, n), k = new Uint8Array(n);
  let known = 0, unknown = 0;
  for (let i = 0; i < n; i++) {
    if (solid[i] && kept[i]) { k[i] = 1; known++; }
    unknown += u[i];
  }
  const out = after.slice();
  if (Math.min(known, unknown) < params.minArea) return out;
  const toU = chamferDistance(u, width, height), toK = chamferDistance(k, width, height);
  const drift = boundaryShift(before, after, k, toU, width, height);
  for (let i = 0; i < n; i++) {
    const f = !solid[i] ? 0 : toK[i] === 0 ? 1 : Math.exp(-toK[i] / params.fadeLength);
    for (let p = 4 * i; p < 4 * i + 3; p++) out[p] = clamp(after[p] + drift[p] * f, 0, 1);
    out[4 * i + 3] = 1;
  }
  return out;
}

export function clearOutside(image, keep, solid) {
  const n = keep?.length === solid?.length ? solid?.length : image?.length / 4;
  check(solid, Uint8Array, n, 'solid');
  check(keep, Uint8Array, n, 'keep');
  check(image, Float32Array, 4 * n, 'image');
  const out = image.slice();
  for (let i = 0; i < n; i++) if (solid[i] && !keep[i]) out.fill(0, 4 * i, 4 * i + 4);
  return out;
}

function checkGeometry({ dist, nrm, label }, n) {
  check(dist, Float32Array, n, 'dist');
  check(nrm, Float32Array, 3 * n, 'nrm');
  check(label, Uint32Array, n, 'label');
}

function dot(nrm, i, j) {
  const a = 3 * i, b = 3 * j;
  return nrm[a] * nrm[b] + nrm[a + 1] * nrm[b + 1] + nrm[a + 2] * nrm[b + 2];
}

function hasDepth(d) {
  return d > 0 && Number.isFinite(d);
}

function frontGap() {
  return Math.min(params.frontCap, params.frontFraction * params.absGap);
}

function frontContour({ dist, label, nrm }, i, j) {
  return label[j] !== 0 && dist[i] - dist[j] > frontGap()
    && ((label[i] !== 0 && label[i] !== label[j]) || dot(nrm, i, j) < params.normalSplit);
}

export function occlusionContinuity(view) {
  const { width, height, dist } = view, n = size(width, height);
  checkGeometry(view, n);
  const out = new Float32Array(n);
  const { tapX, tapY } = params;
  for (let i = 0; i < n; i++) {
    const d = dist[i];
    if (!hasDepth(d)) continue;
    const x = i % width, y = Math.floor(i / width);
    let leap = 0;
    for (let k = 0; k < tapX.length; k++) {
      const xx = x + tapX[k], yy = y + tapY[k];
      if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue;
      const j = yy * width + xx;
      if (!hasDepth(dist[j]) || frontContour(view, i, j)) { leap = Infinity; break; }
      leap = Math.max(leap, Math.abs(dist[j] - d));
    }
    out[i] = leap > params.relGap * d + params.absGap ? params.contour
      : Math.exp(-leap / (params.relativeDecay * params.relGap * d + params.absoluteDecay * params.absGap));
  }
  return out;
}

export function rimContinuity(view) {
  const { width, height, dist, label } = view, n = size(width, height);
  checkGeometry(view, n);
  const out = new Float32Array(n).fill(1);
  if (!n) return out;
  const ring = new Int32Array(n).fill(-1), queue = new Uint32Array(n);
  const offsets = [-1, 1, -width, width];
  const band = Math.max(params.minBand, Math.round(params.rimBand * width / params.referenceSide));
  const climb = Math.max(params.climbFloor, frontGap());
  let tail = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x, d = dist[i];
    if (!hasDepth(d)) continue;
    for (const offset of offsets) {
      const j = i + offset;
      if (!hasDepth(dist[j])) continue;
      if (d - dist[j] > params.relGap * d + params.absGap || frontContour(view, i, j)) {
        ring[i] = 0; out[i] = params.contour; queue[tail++] = i;
        break;
      }
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head], x = i % width, y = Math.floor(i / width), r = ring[i] + 1;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
        const j = yy * width + xx;
        if (ring[j] >= 0 || !hasDepth(dist[j]) || dist[j] < dist[i] - climb) continue;
        if (label[i] && label[j] && label[i] !== label[j]) continue;
        ring[j] = r;
        out[j] = Math.min(out[j], params.ringBase + params.ringGain * r / band);
        if (r < band) queue[tail++] = j;
      }
    }
  }
  return out;
}

function length2(x, y) {
  return Math.sqrt(x * x + y * y);
}

function imageEdges(image, side, w, scale) {
  const n = w * w, lum = new Float64Array(n), rg = new Float64Array(n), yb = new Float64Array(n);
  const lo = new Uint32Array(w), hi = new Uint32Array(w);
  for (let k = 0; k < w; k++) {
    lo[k] = Math.min(side - 1, Math.floor(k * scale));
    hi[k] = Math.min(side - 1, Math.max(lo[k], Math.floor((k + 1) * scale) - 1));
  }
  const rgb = new Float64Array(3);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const a = 4 * (lo[y] * side + lo[x]), b = 4 * (lo[y] * side + hi[x]);
    const c = 4 * (hi[y] * side + lo[x]), d = 4 * (hi[y] * side + hi[x]);
    for (let k = 0; k < 3; k++) rgb[k] = (image[a + k] + image[b + k] + image[c + k] + image[d + k]) / 4;
    const [r, g, blue] = rgb;
    lum[i] = params.redLuma * r + params.greenLuma * g + params.blueLuma * blue;
    rg[i] = r - g;
    yb[i] = (r + g) / 2 - blue;
  }
  const edge = new Float64Array(n);
  let max = 0;
  for (let y = 1; y < w - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x, up = i - w, dn = i + w;
    const dx = -lum[up - 1] + lum[up + 1] - 2 * lum[i - 1] + 2 * lum[i + 1] - lum[dn - 1] + lum[dn + 1];
    const dy = -lum[up - 1] - 2 * lum[up] - lum[up + 1] + lum[dn - 1] + 2 * lum[dn] + lum[dn + 1];
    edge[i] = params.lumaEdge * length2(dx, dy)
      + params.rgEdge * length2(rg[i + 1] - rg[i - 1], rg[dn] - rg[up])
      + params.ybEdge * length2(yb[i + 1] - yb[i - 1], yb[dn] - yb[up]);
    max = Math.max(max, edge[i]);
  }
  const gain = max > params.flatEdge ? 1 / Math.max(params.edgeFloor, params.edgeRange * max) : 0;
  for (let i = 0; i < n; i++) edge[i] = Math.min(1, edge[i] * gain);
  return edge;
}

function blurEdges(edge, w) {
  const row = new Float64Array(edge.length), out = new Float64Array(edge.length);
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += params.blur[k + 2] * edge[y * w + clamp(x + k, 0, w - 1)];
    row[y * w + x] = sum / params.blurSum;
  }
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += params.blur[k + 2] * row[clamp(y + k, 0, w - 1) * w + x];
    out[y * w + x] = sum / params.blurSum;
  }
  return out;
}

function alignmentFields({ drawn, shot, side, solid, dist, nrm, label }, kept, w, scale) {
  const geo = imageEdges(shot, side, w, scale), gW = new Uint8Array(w * w), kW = new Uint8Array(w * w);
  const sd = Math.max(1, Math.round(scale));
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    const cx = Math.min(side - 1, Math.floor((x + 0.5) * scale)), cy = Math.min(side - 1, Math.floor((y + 0.5) * scale));
    gW[i] = solid[cy * side + cx];
    kW[i] = kept[cy * side + cx];
    if (!x || !y || x === w - 1 || y === w - 1) continue;
    const sx = clamp(cx, 1, side - 2), sy = clamp(cy, 1, side - 2), s = sy * side + sx;
    let e = params.clayWeight * geo[i];
    const gap = Math.max(params.depthFloor, dist[s] * params.depthScale);
    for (let k = 0; k < 4; k++) {
      const j = clamp(sy + sd * params.tapY[k], 0, side - 1) * side + clamp(sx + sd * params.tapX[k], 0, side - 1);
      if (Boolean(solid[s]) !== Boolean(solid[j])) { e = 1; continue; }
      if (!solid[s]) continue;
      const leap = Math.abs(dist[s] - dist[j]);
      if (leap > gap) e = Math.max(e, Math.min(1, params.leapBase + params.leapGain * leap / gap));
      if (label[s] && label[j] && label[s] !== label[j]) e = Math.max(e, params.labelEdge);
      const cosine = dot(nrm, s, j);
      if (cosine < params.creaseDot) e = Math.max(e, Math.min(params.creaseCap, params.creaseGain * (1 - cosine)));
    }
    geo[i] = Math.min(1, e);
  }
  return { geo: blurEdges(geo, w), img: blurEdges(imageEdges(drawn, side, w, scale), w), gW, kW };
}

function normalizedProduct(ab, aa, bb) {
  const den = Math.sqrt(aa * bb);
  return den > params.epsilon ? ab / den : 0;
}

function correlation(a, b, mask) {
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i];
  }
  return normalizedProduct(ab, aa, bb);
}

function subpixel(l, best, r) {
  const den = l - 2 * best + r;
  return Math.abs(den) > params.curvatureFloor ? clamp(0.5 * (l - r) / den, -0.5, 0.5) : 0;
}

function searchCells({ geo, img, gW, kW }, w, radius) {
  const g = params.grid, cell = w / g, half = Math.max(params.minHalf, Math.round(params.windowFraction * cell));
  const rawX = new Float64Array(g * g), rawY = new Float64Array(g * g), weight = new Float64Array(g * g);
  const span = 2 * radius + 1, scores = new Float64Array(span * span);
  let cells = 0;
  for (let gy = 0; gy < g; gy++) {
    const cy = Math.round((gy + 0.5) * cell), y0 = Math.max(radius + 1, cy - half), y1 = Math.min(w - radius - 1, cy + half);
    if (y1 - y0 < params.minWindow) continue;
    for (let gx = 0; gx < g; gx++) {
      const cx = Math.round((gx + 0.5) * cell), x0 = Math.max(radius + 1, cx - half), x1 = Math.min(w - radius - 1, cx + half);
      if (x1 - x0 < params.minWindow) continue;
      const p = gy * g + gx;
      let gc = 0, kc = 0, es = 0, aa = 0;
      for (let y = y0; y < y1; y++) for (let i = y * w + x0; i < y * w + x1; i++) {
        aa += geo[i] * geo[i];
        if (gW[i]) { gc++; if (kW[i]) kc++; es += geo[i]; }
      }
      if (gc < params.minCoverage * ((x1 - x0) * (y1 - y0))) continue;
      const ks = kc / gc;
      if (ks > params.anchorCoverage) { weight[p] = params.anchorWeight; continue; }
      if (es / gc < params.minEdge) continue;
      let best = -Infinity, bx = 0, by = 0;
      // 窗口预留了完整搜索半径，各位移的几何平方和相同。
      for (let sy = -radius; sy <= radius; sy++) for (let sx = -radius; sx <= radius; sx++) {
        const offset = sy * w + sx;
        let ab = 0, bb = 0;
        for (let y = y0; y < y1; y++) for (let i = y * w + x0; i < y * w + x1; i++) {
          const v = img[i + offset];
          ab += geo[i] * v; bb += v * v;
        }
        const score = normalizedProduct(ab, aa, bb);
        scores[(sy + radius) * span + sx + radius] = score;
        if (score > best) { best = score; bx = sx; by = sy; }
      }
      const zero = scores[radius * span + radius];
      if (best >= params.minScore && best > zero + params.scoreGain) {
        const j = (by + radius) * span + bx + radius;
        rawX[p] = bx + (Math.abs(bx) < radius ? subpixel(scores[j - 1], best, scores[j + 1]) : 0);
        rawY[p] = by + (Math.abs(by) < radius ? subpixel(scores[j - span], best, scores[j + span]) : 0);
        weight[p] = Math.min(params.maxWeight, params.weightGain * (best - zero) * (1 - ks));
        cells++;
      } else if (zero >= params.minScore) weight[p] = params.stillWeight;
    }
  }
  return { rawX, rawY, weight, cells };
}

function smoothCells({ rawX, rawY, weight }, limit) {
  const g = params.grid, n = g * g;
  let x = rawX, y = rawY;
  for (let pass = 0; pass < params.iterations; pass++) {
    const nextX = new Float64Array(n), nextY = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sx = weight[i] * rawX[i], sy = weight[i] * rawY[i], ws = weight[i] + params.damping;
      for (const j of [i % g ? i - 1 : -1, i % g < g - 1 ? i + 1 : -1, i - g, i + g]) {
        if (j < 0 || j >= n) continue;
        sx += params.smooth * x[j]; sy += params.smooth * y[j]; ws += params.smooth;
      }
      const vx = sx / ws, vy = sy / ws, len = length2(vx, vy);
      const factor = len > limit ? limit / len : 1;
      nextX[i] = vx * factor; nextY[i] = vy * factor;
    }
    x = nextX; y = nextY;
  }
  return { x, y };
}

function validateShift({ geo, img, gW, kW }, field, w, before) {
  const g = params.grid, cell = w / g, moved = new Uint8Array(w * w), warped = img.slice();
  for (let i = 0; i < moved.length; i++) {
    if (!gW[i] || kW[i]) continue;
    const x = i % w, y = Math.floor(i / w), fx = (x + 0.5) / cell - 0.5, fy = (y + 0.5) / cell - 0.5;
    const dx = sample(field.x, g, g, fx, fy), dy = sample(field.y, g, g, fx, fy);
    moved[i] = length2(dx, dy) >= params.movedMin;
    warped[i] = sample(img, w, w, x + dx, y + dy);
  }
  const after = correlation(geo, warped, gW);
  const improved = after >= before && (after > before + params.globalGain
    || correlation(geo, warped, moved) > correlation(geo, img, moved) + params.localGain);
  return improved ? after : null;
}

export function preAlignView(view, { reach1024 = params.reach1024 } = {}) {
  const { side, drawn, shot, solid } = view, n = size(side, side);
  const kept = view.kept === undefined ? new Uint8Array(n) : view.kept;
  check(drawn, Float32Array, 4 * n, 'drawn'); check(shot, Float32Array, 4 * n, 'shot');
  check(solid, Uint8Array, n, 'solid'); check(kept, Uint8Array, n, 'kept');
  checkGeometry(view, n);
  const result = { rgba: drawn.slice(), changed: false, cells: 0, corrBefore: 1, corrAfter: 1, shiftMean: 0, shiftMax: 0 };
  const maxOut = reach1024 * side / params.referenceSide;
  if (maxOut < params.minReach || side < params.minSide) return result;
  const w = Math.min(side, params.workSide), scale = side / w;
  const fields = alignmentFields(view, kept, w, scale);
  result.corrBefore = result.corrAfter = correlation(fields.geo, fields.img, fields.gW);
  const limit = maxOut / scale;
  const grid = searchCells(fields, w, clamp(Math.ceil(limit), 1, params.maxRadius));
  result.cells = grid.cells;
  if (!grid.cells) return result;
  const field = smoothCells(grid, limit);
  const accepted = validateShift(fields, field, w, result.corrBefore);
  if (accepted === null) return result;
  result.corrAfter = accepted;
  const g = params.grid, cell = side / g;
  let sum = 0, count = 0;
  for (let i = 0; i < n; i++) {
    if (!solid[i] || kept[i]) continue;
    const x = i % side, y = Math.floor(i / side), fx = (x + 0.5) / cell - 0.5, fy = (y + 0.5) / cell - 0.5;
    const dx = sample(field.x, g, g, fx, fy) * scale, dy = sample(field.y, g, g, fx, fy) * scale;
    const len = length2(dx, dy);
    if (len < params.outputMin) continue;
    sum += len; count++;
    result.shiftMax = Math.max(result.shiftMax, len);
    const p = 4 * i;
    for (let c = 0; c < 3; c++) result.rgba[p + c] = sample(drawn, side, side, x + dx, y + dy, 4, c);
    result.rgba[p + 3] = 1;
    if (!result.changed) {
      for (let c = 0; c < 4; c++) if (!Object.is(result.rgba[p + c], drawn[p + c])) result.changed = true;
    }
  }
  result.shiftMean = count ? sum / count : 0;
  return result;
}

export function atlasAdjacency(guide) {
  const reach = estimatePlaneTolerance(guide) / params.planeFactor * params.reachSteps;
  const { width, label, nrm, pos } = guide, n = label.length;
  const linkX = new Uint8Array(n), linkY = new Uint8Array(n);
  const texels = new Uint32Array(n);
  let count = 0;
  function linked(i, j) {
    if (label[j] !== label[i] || !(dot(nrm, i, j) >= params.linkDot)) return false;
    const a = 3 * i, b = 3 * j;
    const dx = pos[a] - pos[b], dy = pos[a + 1] - pos[b + 1], dz = pos[a + 2] - pos[b + 2];
    return length3(dx, dy, dz) <= reach;
  }
  for (let i = 0; i < n; i++) {
    if (!label[i]) continue;
    texels[count++] = i;
    if (i % width + 1 < width) linkX[i] = linked(i, i + 1);
    if (i + width < n) linkY[i] = linked(i, i + width);
  }
  return { linkX, linkY, texels: texels.slice(0, count), reach };
}

function gapOf(rgba, p, q) {
  const a = 4 * p, b = 4 * q;
  return (Math.abs(rgba[a] - rgba[b]) + Math.abs(rgba[a + 1] - rgba[b + 1]) + Math.abs(rgba[a + 2] - rgba[b + 2])) / 3;
}

export function measureSeams(rgba, chosen, adjacency, width, height) {
  const n = size(width, height), { linkX, linkY } = adjacency;
  check(rgba, Float32Array, 4 * n, 'rgba'); check(chosen, Int16Array, n, 'chosen');
  check(linkX, Uint8Array, n, 'linkX'); check(linkY, Uint8Array, n, 'linkY');
  let across = 0, within = 0, edges = 0, neighbors = 0;
  function measure(p, step, links, coord, end) {
    const q = p + step;
    if (coord + 1 >= end || !links[p] || chosen[q] < 0 || chosen[p] === chosen[q]) return;
    across += gapOf(rgba, p, q); edges++;
    if (coord && links[p - step] && chosen[p - step] === chosen[p]) {
      within += gapOf(rgba, p - step, p); neighbors++;
    }
    if (coord + 2 < end && links[q] && chosen[q + step] === chosen[q]) {
      within += gapOf(rgba, q, q + step); neighbors++;
    }
  }
  for (let p = 0; p < n; p++) {
    if (chosen[p] < 0) continue;
    measure(p, 1, linkX, p % width, width);
    measure(p, width, linkY, Math.floor(p / width), height);
  }
  if (edges) across /= edges;
  if (neighbors) within /= neighbors;
  return { across, within, contrast: edges ? across / Math.max(params.seamFloor / params.byte, within) : 1, edges };
}

function length3(x, y, z) {
  return Math.sqrt(x * x + y * y + z * z);
}

export function carveSilhouetteBleed(views, guide) {
  estimatePlaneTolerance(guide);
  const { label } = guide, n = label.length, mask = new Uint8Array(n), result = views.slice();
  for (let k = 0; k < views.length; k++) {
    const v = views[k], name = 'views[' + k + '].';
    check(v.rgba, Float32Array, 4 * n, name + 'rgba');
    check(v.trust, Float32Array, n, name + 'trust'); check(v.interior, Float32Array, n, name + 'interior');
  }
  let texels = 0, observations = 0;
  if (views.length < 2) return { views: result, mask, texels, observations };
  for (let p = 0; p < n; p++) {
    if (!label[p]) continue;
    const i = 4 * p;
    let clean = 0, rim = false, total = 0, r = 0, g = 0, b = 0;
    for (const v of views) {
      const w = v.trust[p], interior = v.interior[p];
      if (!(w > 0)) continue;
      if (interior >= params.clean) {
        clean++; total += w;
        r += w * (v.rgba[i] * params.byte);
        g += w * (v.rgba[i + 1] * params.byte);
        b += w * (v.rgba[i + 2] * params.byte);
      } else if (interior < params.rim) rim = true;
    }
    if (!clean || !rim) continue;
    r /= total; g /= total; b /= total;
    const lum = (r + g + b) / 3;
    let spread = 0;
    if (clean >= 2) for (const v of views) {
      if (!(v.trust[p] > 0) || !(v.interior[p] >= params.clean)) continue;
      spread = Math.max(spread, length3(v.rgba[i] * params.byte - r, v.rgba[i + 1] * params.byte - g, v.rgba[i + 2] * params.byte - b));
    }
    const limit = Math.max(params.offFloor, params.spreadGain * spread);
    const hueLimit = Math.max(params.hueFloor, params.hueGain * spread);
    for (let k = 0; k < views.length; k++) {
      const v = views[k];
      if (!(v.trust[p] > 0) || !(v.interior[p] < params.rim)) continue;
      const vr = v.rgba[i] * params.byte, vg = v.rgba[i + 1] * params.byte, vb = v.rgba[i + 2] * params.byte;
      const off = length3(vr - r, vg - g, vb - b), l = (vr + vg + vb) / 3;
      const hue = length3((vr - l) - (r - lum), (vg - l) - (g - lum), (vb - l) - (b - lum));
      if (off > limit || (hue > hueLimit && off > Math.min(limit, params.hueOff))) {
        if (result[k] === v) result[k] = { rgba: v.rgba, trust: v.trust.slice(), interior: v.interior };
        result[k].trust[p] = 0;
        observations++; mask[p] = 1;
      }
    }
    texels += mask[p];
  }
  return { views: result, mask, texels, observations };
}
