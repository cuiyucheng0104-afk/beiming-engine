// 北冥引擎 · 八位整数微策略运行库（experimental），用固定权重给几何候选打分。
// 所有策略默认不启用，调用方显式打开才会用到这里。
//   POLICY_TABLES — 按策略名索引的冻结编码表。
//   policyTableBytes(dims) — 各层宽度 → 权重、缩放和偏置合计的字节数。
//   encodePolicyTable({ dims, weights, scales, biases, inputLo, inputHi }) — 分层参数与输入上下限 → { dims, weights, range } 编码表。
//   decodePolicyTable(entry) — 编码表 → 各层宽度、整数权重、缩放、偏置、输入上下限及权重段字节数。
//   evalInt8Mlp(table, features) — 解码表和特征序列 → Float64Array，每项保存一个单精度输出。
//   policyInputInRange(table, features) — 解码表和特征序列 → 截断前各维是否均在训练范围内。
//   quantizePolicyInput(features) — 特征序列 → 截断到 ±127 的 Int32Array。
//   loadPolicy(name) — 名字 → 共享的只读解码结果，查无此名返回 null。
//   formatPolicyTables(tables) — 按名索引的编码表 → 含首尾标记和末尾换行的源码文字。

// === POLICY_WEIGHTS_START ===
export const POLICY_TABLES = Object.freeze({
});
// === POLICY_WEIGHTS_END ===

const structureError = '网络结构必须是 2 到 8 项、每项 1 到 256 的整数';
const weightCountError = '权重个数与网络结构不符';
const scaleError = '每层缩放必须是有限正数';
const biasError = '偏置个数或数值不对';
const rangeError = '输入范围必须是 -127 到 127 的整数且下限不大于上限';

export function policyTableBytes(dims) {
  if (!Array.isArray(dims) || dims.length < 2 || dims.length > 8) throw new RangeError(structureError);
  let bytes = 0;
  for (let l = 0; l < dims.length; l++) {
    const width = dims[l];
    if (!Number.isInteger(width) || width < 1 || width > 256) throw new RangeError(structureError);
    if (l > 0) bytes += width * dims[l - 1] + 4 * (width + 1);
  }
  return bytes;
}

function isQuantized(value) {
  return Number.isInteger(value) && value >= -127 && value <= 127;
}

function encodeBytes(view) {
  let binary = '';
  for (const byte of new Uint8Array(view.buffer)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function encodePolicyTable(spec) {
  const { dims, weights, scales, biases, inputLo, inputHi } = spec ?? {};
  const view = new DataView(new ArrayBuffer(policyTableBytes(dims)));
  const layers = dims.length - 1;
  if (weights?.length !== layers) throw new RangeError(weightCountError);
  if (scales?.length !== layers) throw new RangeError(scaleError);
  if (biases?.length !== layers) throw new RangeError(biasError);

  let offset = 0;
  for (let l = 0; l < layers; l++) {
    const rowWeights = weights[l];
    if (rowWeights?.length !== dims[l] * dims[l + 1]) throw new RangeError(weightCountError);
    for (let i = 0; i < rowWeights.length; i++) {
      const weight = rowWeights[i];
      if (!isQuantized(weight)) throw new RangeError('权重必须是 -127 到 127 的整数');
      view.setInt8(offset++, weight);
    }
  }
  for (let l = 0; l < layers; l++) {
    const scale = scales[l];
    if (!Number.isFinite(scale) || !Number.isFinite(Math.fround(scale)) || Math.fround(scale) <= 0) {
      throw new RangeError(scaleError);
    }
    view.setFloat32(offset, scale, true);
    offset += 4;
    const layerBiases = biases[l];
    if (layerBiases?.length !== dims[l + 1]) throw new RangeError(biasError);
    for (let o = 0; o < layerBiases.length; o++) {
      const bias = layerBiases[o];
      if (!Number.isFinite(bias) || !Number.isFinite(Math.fround(bias))) throw new RangeError(biasError);
      view.setFloat32(offset, bias, true);
      offset += 4;
    }
  }

  const n = dims[0];
  if (inputLo?.length !== n || inputHi?.length !== n) throw new RangeError(rangeError);
  const range = new DataView(new ArrayBuffer(2 * n));
  for (let i = 0; i < n; i++) {
    const lo = inputLo[i], hi = inputHi[i];
    if (!isQuantized(lo) || !isQuantized(hi) || lo > hi) throw new RangeError(rangeError);
    range.setInt8(i, lo);
    range.setInt8(n + i, hi);
  }
  return { dims: dims.slice(), weights: encodeBytes(view), range: encodeBytes(range) };
}

function decodeBytes(encoded, length, message) {
  if (typeof encoded !== 'string') throw new RangeError(message);
  let binary;
  try {
    binary = atob(encoded);
  } catch {
    throw new RangeError(message);
  }
  if (binary.length !== length) throw new RangeError(message);
  return Int8Array.from(binary, c => c.charCodeAt(0));
}

export function decodePolicyTable(entry) {
  const dims = entry?.dims;
  const bytes = policyTableBytes(dims);
  const data = decodeBytes(entry.weights, bytes, '策略权重表长度与网络结构不符');
  const n = dims[0];
  const range = decodeBytes(entry.range, 2 * n, '策略输入范围表长度与网络结构不符');
  const weights = [], scales = [], biases = [];
  let offset = 0;
  for (let l = 1; l < dims.length; l++) {
    const end = offset + dims[l - 1] * dims[l];
    weights.push(data.slice(offset, end));
    offset = end;
  }
  // 权重按字节紧排，后面的缩放和偏置可以从任意字节开始。
  const view = new DataView(data.buffer);
  for (let l = 1; l < dims.length; l++) {
    scales.push(view.getFloat32(offset, true));
    offset += 4;
    const layerBiases = new Float32Array(dims[l]);
    for (let o = 0; o < layerBiases.length; o++) {
      layerBiases[o] = view.getFloat32(offset, true);
      offset += 4;
    }
    biases.push(layerBiases);
  }
  return { dims: dims.slice(), weights, scales, biases, inputLo: range.slice(0, n), inputHi: range.slice(n), bytes };
}

function rawInput(feature) {
  const r = feature * 127;
  if (!Number.isFinite(r)) return NaN;
  return r < 0 ? -Math.round(-r) : Math.round(r);
}

export function quantizePolicyInput(features) {
  const input = new Int32Array(features.length);
  for (let i = 0; i < input.length; i++) {
    const raw = rawInput(features[i]);
    input[i] = Number.isNaN(raw) ? 0 : Math.min(127, Math.max(-127, raw));
  }
  return input;
}

function checkInputWidth(table, features) {
  if (features?.length !== table.dims[0]) throw new RangeError('特征个数与网络输入宽度不符');
}

export function policyInputInRange(table, features) {
  checkInputWidth(table, features);
  for (let i = 0; i < features.length; i++) {
    const raw = rawInput(features[i]);
    if (!(table.inputLo[i] <= raw && raw <= table.inputHi[i])) return false;
  }
  return true;
}

export function evalInt8Mlp(table, features) {
  checkInputWidth(table, features);
  let input = quantizePolicyInput(features);
  for (let l = 0; l < table.weights.length; l++) {
    const weights = table.weights[l], biases = table.biases[l], scale = table.scales[l];
    const last = l === table.weights.length - 1;
    const output = last ? new Float64Array(biases.length) : new Int32Array(biases.length);
    const n = input.length;
    for (let o = 0; o < output.length; o++) {
      const row = o * n;
      let acc = 0;
      for (let i = 0; i < n; i++) acc = (acc + Math.imul(input[i], weights[row + i])) | 0;
      const v = Math.fround(Math.fround(acc * scale) + biases[o]);
      if (last) output[o] = v;
      else output[o] = v > 0 ? Math.min(127, Math.round(v * 32)) : 0;
    }
    input = output;
  }
  return input;
}

const cache = new Map();

export function loadPolicy(name) {
  if (!Object.hasOwn(POLICY_TABLES, name)) return null;
  if (!cache.has(name)) cache.set(name, decodePolicyTable(POLICY_TABLES[name]));
  return cache.get(name);
}

export function formatPolicyTables(tables) {
  const marker = end => `// === POLICY_WEIGHTS_${end} ===`;
  const lines = [marker('START'), 'export const POLICY_TABLES = Object.freeze({'];
  for (const name of Object.keys(tables).sort()) {
    if (!/^[a-z][A-Za-z0-9]*$/.test(name)) throw new RangeError('策略名只能用小写字母开头的字母和数字');
    // 重编码让写进源码的字面量只含整数和标准 base64 字符。
    const { dims, weights, range } = encodePolicyTable(decodePolicyTable(tables[name]));
    lines.push(`  ${name}: Object.freeze({ dims: [${dims.join(', ')}], weights: '${weights}', range: '${range}' }),`);
  }
  return [...lines, '});', marker('END'), ''].join('\n');
}
