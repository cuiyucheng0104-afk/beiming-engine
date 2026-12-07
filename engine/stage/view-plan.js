// 北冥引擎 · 视角规划。按右手系、Y 向上、米为单位，从真实机位探测三角面，再安排借色顺序。
//   sampleShotViews(table, {samplesPerShot}?) → 按全片帧号取样、镜头内连续静止去重的视角数组。
//   probeViewsCpu(mesh, views, {bvh, cellSize, probeSize, buckets}?) → 每个视角的升序格号、清晰度与画面构成。
//   orderAutoregressiveViews(lists, views, chosen, {painted, minShare, idealShare, parallel}?)
//       → 补桥后的 chosen、order、waves、hero、parent、context、affinity、weak、swaps。
//   computeBudgetAdvice({marginal, coverage, medianRatio}) → 建议张数 views、moreViewsHelp、瓶颈 limit、tailViews。
// 规划判断只用方向向量和半视场正切，不用三角函数、指数、对数、幂或复合求模函数。
// 取样按帧顺序调用镜头自己的 update，会推进其场景状态。视角丢弃滚转，因此画面四角的覆盖可能改变。
// 角度仅用于还原相机（取样时也把输入视场换成正切）：
//   aimCamera(cam, new THREE.Vector3(...v.position), v.yaw, v.pitch);
//   cam.fov = v.fov; cam.aspect = v.aspect; cam.near = v.near; cam.far = v.far; cam.updateProjectionMatrix();
import { clamp } from '../core/math.js';
import { buildBvh, raycast } from '../form/bvh.js';

const length3 = (x, y, z) => Math.sqrt(x*x + y*y + z*z);
const numberArray = a => Array.isArray(a) || (ArrayBuffer.isView(a) && typeof a.length === 'number');

function finite(value, name) {
  if (typeof value !== 'number') throw new TypeError(name + ' 必须是数值');
  if (!Number.isFinite(value)) throw new RangeError(name + ' 必须是有限数');
  return value;
}

function positive(value, name) {
  if (finite(value, name) <= 0) throw new RangeError(name + ' 必须大于零');
  return value;
}

function integer(value, name, min, max) {
  if (typeof value !== 'number') throw new TypeError(name + ' 必须是整数');
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name + ' 必须是 ' + min + ' 到 ' + max + ' 的整数');
  }
}

function vector(value, name, size) {
  if (!numberArray(value)) throw new TypeError(name + ' 必须是数值数组');
  if (value.length !== size) throw new RangeError(name + ' 长度必须为 ' + size);
  for (const x of value) finite(x, name);
}

function checkLens(aspect, near, far) {
  positive(aspect, 'aspect');
  if (typeof far !== 'number') throw new TypeError('far 必须是数值');
  if (finite(near, 'near') < 0 || !(near < far)) throw new RangeError('裁面必须满足 0 ≤ near < far');
}

function makeView(kind, position, direction, tanHalf, { aspect = 1, near = 0.05, far = 2000, ...extra } = {}) {
  const d = positive(length3(...direction), 'dir 长度');
  const dir = Float64Array.from(direction, x => x / d);
  return { id: 0, kind, position: new Float64Array(position), dir, tanHalf, aspect, near, far,
    yaw: Math.atan2(-dir[0], -dir[2]), pitch: Math.asin(clamp(dir[1], -1, 1)),
    fov: 2 * Math.atan(tanHalf) * 180 / Math.PI, ...extra };
}

function checkCamera(camera) {
  vector(camera?.matrixWorld?.elements, 'camera.matrixWorld.elements', 16);
  const { aspect, near, far, fov, zoom = 1 } = camera;
  checkLens(aspect, near, far);
  if (positive(fov, 'camera.fov') >= 180) throw new RangeError('camera.fov 必须小于 180 度');
  positive(zoom, 'camera.zoom');
}

function shotView(camera, id, frame) {
  checkCamera(camera);
  const { aspect, near, far, fov, zoom = 1 } = camera, e = camera.matrixWorld.elements;
  const tanHalf = Math.tan(fov / 2 * Math.PI / 180) / zoom;
  return makeView('shot', [e[12], e[13], e[14]], [-e[8], -e[9], -e[10]], positive(tanHalf, 'tanHalf'),
    { aspect, near, far, shot: { id, frame } });
}

function sameFraming(a, b) {
  return a.tanHalf === b.tanHalf && a.aspect === b.aspect &&
    a.position.every((x, i) => Object.is(x, b.position[i])) && a.dir.every((x, i) => Object.is(x, b.dir[i]));
}

export function sampleShotViews(table, { samplesPerShot = 3 } = {}) {
  if (!Array.isArray(table?.list) || typeof table.at !== 'function') {
    throw new TypeError('table 需要镜头数组 list 和选帧函数 at');
  }
  if (!table.list.length) throw new RangeError('table.list 至少需要一个镜头');
  if (typeof table.total !== 'number') throw new TypeError('table.total 必须是帧数');
  if (!Number.isSafeInteger(table.total) || table.total <= 0) throw new RangeError('table.total 必须是正安全整数，请给定 dur');
  integer(samplesPerShot, 'samplesPerShot', 1, 64);
  for (const entry of table.list) {
    if (typeof entry?.shot?.update !== 'function') throw new TypeError('镜头必须提供 shot.update 函数');
    checkCamera(entry.shot.camera);
    integer(entry.inFrame, 'inFrame', 0, Number.MAX_SAFE_INTEGER);
    integer(entry.outFrame, 'outFrame', 0, table.total);
  }
  const fps = positive(table.at(0, 0, 0)?.ctx?.fps, 'ctx.fps');
  const views = [], intervals = Math.max(1, samplesPerShot - 1);
  for (const { inFrame, outFrame } of table.list) {
    let lastFrame = -1, lastView;
    // 按开始秒建表时两个切点可能落在同一帧，前一镜没有可采的帧。
    if (outFrame <= inFrame) continue;
    // 先取商和余数，整段帧数乘以采样下标可能超出安全整数。
    const span = outFrame - 1 - inFrame, stride = Math.floor(span / intervals), remainder = span % intervals;
    for (let s = 0; s < samplesPerShot; s++) {
      const f = inFrame + s * stride + Math.floor(s * remainder / intervals);
      if (f === lastFrame) continue;
      lastFrame = f;
      const t = f / fps, { entry, ctx } = table.at(t, f, f);
      entry.shot.update(t, f, ctx);
      const camera = entry.shot.camera;
      camera?.updateMatrixWorld?.(true);
      const v = shotView(camera, entry.id, f);
      if (lastView && sameFraming(lastView, v)) continue;
      v.id = views.length;
      views.push(v);
      lastView = v;
    }
  }
  return views;
}

function surfaceCells({ verts, tris }, cellSize) {
  if (cellSize !== undefined) positive(cellSize, 'cellSize');
  const n = tris.length / 3, cellStart = new Uint32Array(n + 1), side = new Uint8Array(n);
  const area = new Float64Array(n), normal = new Float64Array(tris.length);
  let sum = 0;
  for (let t = 0; t < n; t++) {
    const at = 3*t, a = 3*tris[at], b = 3*tris[at+1], c = 3*tris[at+2];
    const bx = verts[b]-verts[a], by = verts[b+1]-verts[a+1], bz = verts[b+2]-verts[a+2];
    const cx = verts[c]-verts[a], cy = verts[c+1]-verts[a+1], cz = verts[c+2]-verts[a+2];
    const x = by*cz-bz*cy, y = bz*cx-bx*cz, z = bx*cy-by*cx, d = length3(x, y, z);
    area[t] = d / 2;
    sum += area[t];
    if (area[t] >= 1e-12) {
      normal[at] = x/d; normal[at+1] = y/d; normal[at+2] = z/d;
    }
  }
  cellSize ??= sum === 0 ? 1 : Math.max(0.02, Math.sqrt(sum / 65536));
  for (let t = 0; t < n; t++) {
    const k = clamp(Math.ceil(Math.sqrt(area[t]) / cellSize), 1, 64);
    side[t] = k;
    const end = cellStart[t] + 2*k*k;
    if (end > 0xffffffff) throw new RangeError('cellStart 超出无符号 32 位格号范围，请增大 cellSize');
    cellStart[t+1] = end;
  }
  return { cellSize, cellStart, side, area, normal, cellCount: cellStart[n] };
}

function hitCell(surface, t, u, v) {
  const k = surface.side[t], a = u*k, b = v*k;
  const i = Math.min(k-1, Math.floor(a)), j = Math.min(k-1-i, Math.floor(b));
  const upper = i+j < k-1 && (a-i) + (b-j) > 1 ? 1 : 0;
  return surface.cellStart[t] + 2*(i*k+j) + upper;
}

// eslint-disable-next-line no-unused-vars -- 两个规划器按格号取面、面积与补拍目标点。
function decodeCell(mesh, surface, cell) {
  if (!Number.isInteger(cell) || cell < 0 || cell >= surface.cellCount) return null;
  let lo = 0, hi = surface.side.length;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (surface.cellStart[mid] <= cell) lo = mid;
    else hi = mid;
  }
  const tri = lo, k = surface.side[tri], local = cell - surface.cellStart[tri];
  const upper = local & 1, p = local >> 1, i = Math.floor(p/k), j = p % k;
  if (i+j+upper >= k) return null;
  const offset = upper ? 2/3 : 1/3, u = (i+offset)/k, v = (j+offset)/k;
  const at = 3*tri, a = 3*mesh.tris[at], b = 3*mesh.tris[at+1], c = 3*mesh.tris[at+2];
  const center = new Float64Array(3), xyz = mesh.verts;
  for (let d = 0; d < 3; d++) center[d] = xyz[a+d] + u*(xyz[b+d]-xyz[a+d]) + v*(xyz[c+d]-xyz[a+d]);
  return { tri, i, j, upper, area: surface.area[tri]/(k*k), center, normal: surface.normal.slice(at, at+3) };
}

function checkPose(v) {
  vector(v?.position, 'position', 3);
  vector(v.dir, 'dir', 3);
  if (Math.abs(length3(...v.dir) - 1) >= 1e-6) throw new RangeError('dir 必须是单位向量');
}

function patchStats(width, height, faces, depth, sign, normal, triPart) {
  const n = faces.length, parent = new Uint32Array(n), counts = new Uint32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  function root(i) {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  function join(a, b) {
    const ta = faces[a], tb = faces[b];
    if (tb < 0 || (triPart && triPart[ta] !== triPart[tb])) return;
    if (!(Math.max(depth[a], depth[b]) / Math.min(depth[a], depth[b]) <= 1.3)) return;
    const i = 3*ta, j = 3*tb;
    const dot = normal[i]*normal[j] + normal[i+1]*normal[j+1] + normal[i+2]*normal[j+2];
    if (sign[a]*sign[b]*dot < 0.9) return;
    const ra = root(a), rb = root(b);
    parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y*width+x;
      if (faces[i] < 0) continue;
      if (x+1 < width) join(i, i+1);
      if (y+1 < height) join(i, i+width);
    }
  }
  for (let i = 0; i < n; i++) if (faces[i] >= 0) counts[root(i)]++;
  let patches = 0, largest = 0;
  for (const count of counts) {
    if (count >= 0.004*n) { patches++; largest = Math.max(largest, count); }
  }
  return { patches, largest: largest/n };
}

function probeView(mesh, bvh, surface, view, width, buckets, only) {
  checkPose(view);
  const { position, dir, tanHalf, aspect, near, far } = view;
  positive(tanHalf, 'tanHalf');
  checkLens(aspect, near, far);
  const height = Math.max(1, Math.round(width / aspect)), n = width*height;
  if (n > 0xffffffff) throw new RangeError('aspect 太小，像素数超出无符号 32 位范围');
  const result = { cells: new Uint32Array(0), clarity: new Float32Array(0), empty: 1, patches: 0, largest: 0 };
  const bucket = buckets ? new Uint16Array(n).fill(0xffff) : null;
  if (bucket) result.bucket = bucket;
  if (!surface.cellCount) return result;

  const horizontal = length3(dir[0], 0, dir[2]);
  const rx = horizontal < 1e-9 ? 1 : -dir[2]/horizontal, rz = horizontal < 1e-9 ? 0 : dir[0]/horizontal;
  const ux = -rz*dir[1], uy = rz*dir[0]-rx*dir[2], uz = rx*dir[1];
  const faces = new Int32Array(n).fill(-1), depth = new Float64Array(n), sign = new Int8Array(n);
  const normal = surface.normal, best = new Map(), ray = [0, 0, 0], clip = { tMin: near, tMax: far };
  let hits = 0;
  for (let py = 0; py < height; py++) {
    const y = (1 - 2*(py+0.5)/height)*tanHalf;
    for (let px = 0; px < width; px++) {
      const x = (2*(px+0.5)/width - 1)*tanHalf*aspect;
      const dx = dir[0]+x*rx+y*ux, dy = dir[1]+y*uy, dz = dir[2]+x*rz+y*uz;
      const d = length3(dx, dy, dz);
      ray[0] = dx/d; ray[1] = dy/d; ray[2] = dz/d;
      const hit = raycast(bvh, position, ray, clip);
      if (!hit) continue;
      hits++;
      const pixel = py*width+px, t = hit.tri, at = 3*t;
      const dot = ray[0]*normal[at] + ray[1]*normal[at+1] + ray[2]*normal[at+2];
      faces[pixel] = t; depth[pixel] = hit.t; sign[pixel] = dot > 0 ? -1 : 1;
      const ny = normal[at+1]*sign[pixel];
      if (bucket) {
        const part = Math.min(mesh.triPart?.[t] ?? 0, 16383);
        bucket[pixel] = (part << 2) | (ny > 0.6 ? 0 : ny < -0.6 ? 2 : 1);
      }
      if (surface.area[t] === 0 || (only && !only(t, position[1] + ray[1]*hit.t, ny))) continue;
      const cell = hitCell(surface, t, hit.u, hit.v), q = Math.abs(dot) / (tanHalf*Math.max(hit.t, 0.5));
      if (q > (best.get(cell) ?? -1)) best.set(cell, q);
    }
  }
  if (!hits) return result;
  result.cells = Uint32Array.from(best.keys()).sort();
  result.clarity = Float32Array.from(result.cells, cell => best.get(cell));
  result.empty = (n-hits)/n;
  return Object.assign(result, patchStats(width, height, faces, depth, sign, normal, mesh.triPart));
}

export function probeViewsCpu(mesh, views, { bvh, cellSize, probeSize = 48, buckets = false } = {}) {
  if (!Array.isArray(views)) throw new TypeError('views 必须是视角数组');
  integer(probeSize, 'probeSize', 1, 512);
  if (bvh !== undefined) {
    if (!bvh?.triOrder) throw new TypeError('bvh 必须包含三角面次序 triOrder');
    if (bvh.triOrder.length !== mesh.tris.length/3) throw new RangeError('bvh 面数必须与 mesh 一致');
  }
  const surface = surfaceCells(mesh, cellSize);
  bvh ??= buildBvh(mesh);
  return Array.from(views, view => probeView(mesh, bvh, surface, view, probeSize, buckets));
}

function sceneScale(views, chosen) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const id of chosen) {
    const p = views[id].position;
    for (let j = 0; j < 3; j++) { low[j] = Math.min(low[j], p[j]); high[j] = Math.max(high[j], p[j]); }
  }
  const diag = length3(high[0]-low[0], high[1]-low[1], high[2]-low[2]);
  return Number.isFinite(diag) && diag > 1 ? 1.4*diag : 20;
}

function viewAffinity(a, b, scale) {
  const s = Math.max(1, 0.35*scale), look = clamp(0.22*scale, 1.5, 8);
  const p = a.position, q = b.position, d = a.dir, e = b.dir;
  const x = length3(p[0]-q[0], p[1]-q[1], p[2]-q[2]) / s;
  const y = length3((p[0]+look*d[0])-(q[0]+look*e[0]), (p[1]+look*d[1])-(q[1]+look*e[1]),
    (p[2]+look*d[2])-(q[2]+look*e[2])) / (1.15*s);
  const pos = 1/(1+x+x*x/2), conv = 1/(1+y+y*y/2);
  const dirSim = 0.5 + 0.5*clamp(d[0]*e[0] + d[1]*e[1] + d[2]*e[2], -1, 1);
  return clamp(0.40*pos*(0.2+0.8*Math.max(dirSim, conv)) + 0.35*dirSim + 0.25*conv);
}

function colorBand(c, ideal) {
  if (c <= 1e-4) return 0;
  if (c <= ideal) { const t = c/ideal; return t*(2-t); }
  const o = (c-ideal)/(1-ideal);
  return Math.max(0.2, 1-0.75*o*o);
}

function fraction(cells, contains) {
  let count = 0;
  for (const cell of cells) if (contains(cell)) count++;
  return cells.length ? count/cells.length : 0;
}

function selectHero(lists, chosen, hits) {
  let maxSize = 1, hero = -1, high = -1;
  for (const id of chosen) maxSize = Math.max(maxSize, lists[id].cells.length);
  for (const [i, id] of chosen.entries()) {
    const cells = lists[id].cells, share = fraction(cells, cell => hits.get(cell) >= 2);
    const score = cells.length/maxSize * (0.60 + 0.35*share + 0.05*(1-i/chosen.length));
    if (score > high) { high = score; hero = id; }
  }
  return hero;
}

function addHits(hits, cells, delta) {
  for (const cell of cells) hits.set(cell, (hits.get(cell) ?? 0) + delta);
}

function bridgeViews(lists, views, chosen, hero, hits, painted, minShare, scale) {
  const count = cell => (hits.get(cell) ?? 0) + (painted?.[cell] === 1 ? 1 : 0);
  const selected = new Set(chosen);
  let swaps = 0;
  while (swaps < Math.min(4, chosen.length)) {
    let slot = -1, lowest = minShare;
    for (const [i, id] of chosen.entries()) {
      const cells = lists[id].cells;
      if (id === hero || !cells.length) continue;
      const share = fraction(cells, cell => count(cell) >= 2);
      if (share < lowest) { slot = i; lowest = share; }
    }
    if (slot < 0) break;
    const old = chosen[slot], oldCells = lists[old].cells;
    addHits(hits, oldCells, -1);
    const unique = new Set();
    for (const cell of oldCells) if (!count(cell)) unique.add(cell);
    let best = -1, high = -1;
    for (let id = 0; id < lists.length; id++) {
      const cells = lists[id].cells;
      if (selected.has(id) || cells.length < 16) continue;
      let overlap = 0, retained = 0;
      for (const cell of cells) {
        if (count(cell)) overlap++;
        else if (unique.has(cell)) retained++;
      }
      const ov = overlap/cells.length;
      if (ov < Math.max(minShare, lowest+0.08)) continue;
      const otherNew = cells.length-overlap-retained;
      const keep = unique.size ? (retained+0.65*otherNew)/unique.size : 1;
      if (keep < 0.78) continue;
      let nearest = 0;
      for (const other of chosen) if (other !== old) nearest = Math.max(nearest, viewAffinity(views[id], views[other], scale));
      const score = keep*(0.45 + 0.35*colorBand(ov, 0.32) + 0.20*nearest);
      if (score > high) { high = score; best = id; }
    }
    if (best < 0) { addHits(hits, oldCells, 1); break; }
    chosen[slot] = best;
    selected.delete(old);
    selected.add(best);
    addHits(hits, lists[best].cells, 1);
    swaps++;
  }
  return swaps;
}

function rankViews(lists, views, chosen, hero, painted, minShare, idealShare, scale) {
  const n = chosen.length, order = new Uint32Array(n), parent = new Int32Array(n).fill(-1);
  const context = new Float64Array(n), affinity = new Float64Array(n), weak = [];
  if (!n) return { order, parent, context, affinity, weak: new Uint32Array(0) };
  order[0] = hero; affinity[0] = 1;
  const done = new Set(lists[hero].cells), seen = cell => done.has(cell) || painted?.[cell] === 1;
  const placed = new Set([hero]), nearest = new Float64Array(n).fill(-1), second = new Float64Array(n);
  const closestId = new Int32Array(n);
  for (let step = 1; step < n; step++) {
    const prev = order[step-1];
    let slot = -1, high = -Infinity, anchored = false, bestShare = 0;
    for (const [i, id] of chosen.entries()) {
      if (placed.has(id)) continue;
      // 只加入上一张的新相近度，平手保留先画的父视角。
      const a = viewAffinity(views[id], views[prev], scale);
      if (a > nearest[i]) { second[i] = nearest[i]; nearest[i] = a; closestId[i] = prev; }
      else if (a > second[i]) second[i] = a;
      const ctx = fraction(lists[id].cells, seen), eligible = ctx >= 0.5*minShare;
      if (anchored && !eligible) continue;
      const continuity = step === 1 ? nearest[i] : 0.65*nearest[i] + 0.35*second[i];
      const score = 0.48*colorBand(ctx, idealShare) + 0.32*continuity + 0.14*(1-ctx) + 0.06*(1-i/n);
      if ((eligible && !anchored) || score > high) {
        slot = i; high = score; bestShare = ctx; anchored = eligible;
      }
    }
    const id = chosen[slot];
    order[step] = id; context[step] = bestShare; affinity[step] = nearest[slot]; parent[step] = closestId[slot];
    if (!anchored) weak.push(id);
    placed.add(id);
    for (const cell of lists[id].cells) done.add(cell);
  }
  return { order, parent, context, affinity, weak: Uint32Array.from(weak) };
}

function parallelWaves(lists, order, painted, minShare, parallel) {
  const waves = [], done = new Set(), seen = cell => done.has(cell) || painted?.[cell] === 1;
  let pending = Array.from(order.keys());
  if (pending.length && !painted?.includes(1)) {
    waves.push([pending.shift()]);
    for (const cell of lists[order[0]].cells) done.add(cell);
  }
  while (pending.length) {
    const wave = [], reserved = new Set();
    for (const threshold of [minShare, 0.35*minShare, 0]) {
      for (const i of pending) {
        const cells = lists[order[i]].cells;
        if (fraction(cells, seen) < threshold || fraction(cells, cell => reserved.has(cell)) > 0.02) continue;
        wave.push(i);
        for (const cell of cells) reserved.add(cell);
        if (wave.length === parallel) break;
      }
      if (wave.length) break;
    }
    // 门槛为零且本波尚无视角时，待画列表的第一张必然可加入。
    waves.push(wave);
    for (const i of wave) for (const cell of lists[order[i]].cells) done.add(cell);
    const scheduled = new Set(wave);
    pending = pending.filter(i => !scheduled.has(i));
  }
  return waves;
}

function ratio(value, name) {
  if (finite(value, name) < 0 || value > 1) throw new RangeError(name + ' 必须在 0 到 1 之间');
}

export function orderAutoregressiveViews(lists, views, chosen, { painted, minShare = 0.15, idealShare = 0.35, parallel = 1 } = {}) {
  if (!Array.isArray(lists) || !Array.isArray(views)) throw new TypeError('lists 与 views 必须是数组');
  if (lists.length !== views.length) throw new RangeError('lists 与 views 长度必须相等');
  if (!numberArray(chosen)) throw new TypeError('chosen 必须是下标数组');
  if (painted !== undefined && !(painted instanceof Uint8Array)) throw new TypeError('painted 必须是 Uint8Array');
  ratio(minShare, 'minShare'); ratio(idealShare, 'idealShare');
  integer(parallel, 'parallel', 1, Number.MAX_SAFE_INTEGER);
  const selected = new Set();
  for (const id of chosen) {
    if (!Number.isInteger(id) || id < 0 || id >= lists.length || selected.has(id)) {
      throw new RangeError('chosen 下标必须是范围内且不重复的整数');
    }
    selected.add(id);
  }
  for (let i = 0; i < lists.length; i++) {
    checkPose(views[i]);
    if (!numberArray(lists[i]?.cells)) throw new TypeError('lists 每项的 cells 必须是格号数组');
  }
  const ids = Uint32Array.from(chosen), scale = sceneScale(views, ids), hits = new Map();
  for (const id of ids) addHits(hits, lists[id].cells, 1);
  const hero = selectHero(lists, ids, hits);
  const swaps = bridgeViews(lists, views, ids, hero, hits, painted, minShare, scale);
  const ranked = rankViews(lists, views, ids, hero, painted, minShare, idealShare, scale);
  return { chosen: ids, ...ranked, waves: parallelWaves(lists, ranked.order, painted, minShare, parallel), hero, swaps };
}

export function computeBudgetAdvice({ marginal, coverage, medianRatio }) {
  if (!Array.isArray(marginal)) throw new TypeError('marginal 必须是增量数组');
  ratio(coverage, 'coverage');
  if (finite(medianRatio, 'medianRatio') < 0) throw new RangeError('medianRatio 必须非负');
  let views = marginal.length, tailViews = 0;
  for (const [i, m] of marginal.entries()) {
    if (finite(m, 'marginal 增量') < 0) throw new RangeError('marginal 增量必须非负');
    if (m < 0.008) views = Math.min(views, Math.max(1, i));
    if (m < 0.015) tailViews++;
  }
  return { views, moreViewsHelp: marginal.at(-1) >= 0.01 && coverage < 0.9,
    limit: medianRatio >= 1 ? 'layout' : medianRatio < 0.65 ? 'views' : 'balanced', tailViews };
}
