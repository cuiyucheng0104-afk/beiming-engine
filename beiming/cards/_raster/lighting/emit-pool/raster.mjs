// light.emit-pool（core:raster / WebGPURenderer 双端并存实现）：
// 动态点光池的创建、激活、回收与上限边界管理；默认 maxLights = 1 与 three.js 单盏加权点光严格同口径，
// maxLights > 1 时按辐射能量确定性分配前 K-1 强源并将尾部合并进末槽，保证总光通量守恒且不触发着色器重编（非活跃槽仅置 intensity = 0）。

import { evaluate as evaluateEmitPool, parseColorRgb, poolEmitters } from '../../../lighting/emit-pool/index.mjs';

export const DEFAULT_RASTER_EMIT_POOL_LIMITS = Object.freeze({
  maxLights: 1,
  hardMaxLights: 16,
});

function bad(message) {
  return Object.assign(new TypeError(message), { code: 'usage.bad-argument' });
}

function assertNum(x, name, min = -Infinity, max = Infinity) {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max) {
    throw bad(`Invalid ${name}`);
  }
  return x;
}

function assertInt(x, name, min, max) {
  if (!Number.isInteger(x) || x < min || x > max) {
    throw bad(`Invalid ${name}`);
  }
  return x;
}

/** 将单个池化光源状态写进 WebGPURenderer 兼容的 THREE.PointLight（保持 visible 不变避免灯光管线重编） */
export function applyPooledLight(pointLight, pooled, THREE) {
  if (!pointLight || !pooled) throw bad('Invalid pointLight or pooled state');
  if (typeof pooled.intensity !== 'number' || !Number.isFinite(pooled.intensity) || pooled.intensity < 0) {
    throw bad('Invalid pooled.intensity');
  }
  if (pooled.intensity > 0) {
    pointLight.position.set(pooled.position[0], pooled.position[1], pooled.position[2]);
    if (typeof pointLight.color?.setRGB === 'function') {
      pointLight.color.setRGB(pooled.color[0], pooled.color[1], pooled.color[2]);
    } else if (THREE?.Color) {
      pointLight.color = new THREE.Color(pooled.color[0], pooled.color[1], pooled.color[2]);
    }
    pointLight.distance = pooled.distance;
    pointLight.intensity = pooled.intensity;
  } else {
    pointLight.intensity = 0;
  }
  return pointLight;
}

/**
 * 将发光体列表确定性分配到 maxLights 个点光池槽位中：
 * - maxLights === 1：严格退化为 poolEmitters 单盏归并（与 three.js 100% 同口径）；
 * - maxLights > 1：按权重降序（同权重按原索引稳定排序）取前段强源，超出上限时将尾部归并进末槽以守恒总辐射强度。
 */
export function partitionEmitters(emitters, maxLights = 1, options = {}) {
  if (!Array.isArray(emitters)) throw bad('emitters must be an array');
  const cap = assertInt(maxLights, 'maxLights', 1, DEFAULT_RASTER_EMIT_POOL_LIMITS.hardMaxLights);
  if (cap === 1) return [poolEmitters(emitters, options)];

  const defaultRangeM = assertNum(options.defaultRangeM ?? 150, 'defaultRangeM', 1e-3, 100000);
  const minIntensity = assertNum(options.minIntensity ?? 1e-4, 'minIntensity', 0, 1e6);
  const intensityScale = assertNum(options.intensityScale ?? 1.0, 'intensityScale', 0, 1e6);
  const fallbackPosition = options.fallbackPosition ? [...options.fallbackPosition] : [0, 0, 0];
  const fallbackColor = options.fallbackColor ? parseColorRgb(options.fallbackColor, 'fallbackColor') : [1.0, 0.38, 0.10];

  // 先用 poolEmitters 完成全量字段校验与总能量门槛判定
  const mergedAll = poolEmitters(emitters, {
    defaultRangeM,
    minIntensity,
    intensityScale,
    fallbackPosition,
    fallbackColor,
  });

  const emptySlot = () => ({
    position: [...fallbackPosition],
    color: [...fallbackColor],
    intensity: 0,
    distance: defaultRangeM,
    activeCount: 0,
  });

  if (mergedAll.intensity <= 0) {
    return Array.from({ length: cap }, emptySlot);
  }

  const weighted = [];
  for (let i = 0; i < emitters.length; i++) {
    const item = emitters[i];
    const w = item.intensity * intensityScale;
    if (w > 0) weighted.push({ item, weight: w, index: i });
  }
  weighted.sort((a, b) => (b.weight - a.weight) || (a.index - b.index));

  const slots = [];
  if (weighted.length <= cap) {
    // 总辐射强度已通过 minIntensity 门槛，各正权重源直接入槽，避免多盏弱灯合计超阈却逐槽归零
    for (const entry of weighted) {
      slots.push(poolEmitters([entry.item], {
        defaultRangeM,
        minIntensity: 0,
        intensityScale,
        fallbackPosition,
        fallbackColor,
      }));
    }
  } else {
    for (let i = 0; i < cap - 1; i++) {
      slots.push(poolEmitters([weighted[i].item], {
        defaultRangeM,
        minIntensity: 0,
        intensityScale,
        fallbackPosition,
        fallbackColor,
      }));
    }
    const tail = weighted.slice(cap - 1).map((w) => w.item);
    slots.push(poolEmitters(tail, {
      defaultRangeM,
      minIntensity: 0,
      intensityScale,
      fallbackPosition,
      fallbackColor,
    }));
  }

  while (slots.length < cap) slots.push(emptySlot());
  return slots;
}

export function create(ctx, params = {}) {
  const THREE = ctx?.THREE;
  if (!THREE || typeof THREE.PointLight !== 'function' || typeof THREE.Color !== 'function') {
    throw bad('Missing THREE in ctx');
  }
  const defaultRangeM = assertNum(params.defaultRangeM ?? 150, 'defaultRangeM', 1, 5000);
  const decay = assertNum(params.decay ?? 1.7, 'decay', 0, 4);
  const minIntensity = assertNum(params.minIntensity ?? 1e-4, 'minIntensity', 0, 10);
  const intensityScale = assertNum(params.intensityScale ?? 1.0, 'intensityScale', 0, 100);
  const maxLights = assertInt(params.maxLights ?? DEFAULT_RASTER_EMIT_POOL_LIMITS.maxLights, 'maxLights', 1, DEFAULT_RASTER_EMIT_POOL_LIMITS.hardMaxLights);
  const baseRgb = parseColorRgb(params.baseColor ?? '#ff611a', 'baseColor');

  const lights = Array.from({ length: maxLights }, (_, i) => {
    const light = new THREE.PointLight(
      new THREE.Color(baseRgb[0], baseRgb[1], baseRgb[2]),
      0,
      defaultRangeM,
      decay,
    );
    light.name = maxLights === 1 ? 'light.emit-pool' : `light.emit-pool.${i}`;
    return light;
  });

  let rootObj;
  if (maxLights === 1) {
    rootObj = lights[0];
  } else {
    if (typeof THREE.Group !== 'function') throw bad('Missing THREE.Group in ctx');
    rootObj = new THREE.Group();
    rootObj.name = 'light.emit-pool';
    for (const l of lights) rootObj.add(l);
  }

  const normalizedParams = {
    defaultRangeM,
    decay,
    minIntensity,
    intensityScale,
    baseColor: params.baseColor ?? '#ff611a',
  };

  let lastActiveLights = 0;
  let disposed = false;

  function sourceListAt(f, sub) {
    return typeof ctx.emittersAt === 'function'
      ? ctx.emittersAt(f, sub)
      : (ctx.emitters ?? params.emitters ?? []);
  }

  function recycle() {
    for (const light of lights) {
      light.intensity = 0;
      light.distance = defaultRangeM;
      light.decay = decay;
    }
    lastActiveLights = 0;
  }

  function sync(f, sub = 0) {
    if (disposed) throw bad('light.emit-pool handle already disposed');
    // 单帧只采样一次 emittersAt，确保总能量元数据与实际多槽灯光状态完全同源
    const list = sourceListAt(f, sub);
    const snapCtx = { ...ctx, emitters: list, emittersAt: undefined };
    const out = evaluateEmitPool(snapCtx, normalizedParams, f, sub);
    if (maxLights === 1) {
      applyPooledLight(lights[0], out.light, THREE);
      lights[0].decay = decay;
      lastActiveLights = out.light.intensity > 0 ? 1 : 0;
    } else if (out.light.intensity <= 0) {
      // 复用 evaluateEmitPool 已完成的总门槛判定，亚阈值/空帧直接安全归零全部槽位，不重复判阈
      recycle();
    } else {
      const slots = partitionEmitters(list, maxLights, {
        defaultRangeM,
        minIntensity: 0,
        intensityScale,
        fallbackColor: baseRgb,
      });
      let active = 0;
      for (let i = 0; i < maxLights; i++) {
        applyPooledLight(lights[i], slots[i], THREE);
        lights[i].decay = decay;
        if (slots[i].intensity > 0) active++;
      }
      lastActiveLights = active;
    }
    return out;
  }

  sync(0, 0);

  return {
    object: rootObj,
    entities: { pool: { object: rootObj, root: true } },
    pool: {
      get capacity() { return maxLights; },
      get activeLights() { return lastActiveLights; },
      lights,
      recycle,
    },
    sync,
    apply(f, sub = 0) {
      sync(f, sub);
    },
    meta(f) {
      const out = evaluateEmitPool(ctx, normalizedParams, f, 0);
      return {
        readings: {
          ...out.readings,
          poolCapacity: maxLights,
          activeLights: maxLights === 1 ? (out.light.intensity > 0 ? 1 : 0) : lastActiveLights,
        },
      };
    },
    dispose() {
      if (disposed) return;
      recycle();
      if (maxLights > 1) rootObj.clear();
      disposed = true;
    },
  };
}
