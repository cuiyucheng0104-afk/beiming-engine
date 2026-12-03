import { checkFrame, checkRange, checkSize, finiteChannel, fullscreen, hdrTarget } from '../hdr-chain/raster.mjs';
import { bilinear } from '../lens-fx/raster.mjs';

const limit = 65504;
const first = [[-1,-1,1],[1,-1,1],[-1,1,1],[1,1,1]];
const wide = [[0,0,4],[-2,-2,1],[2,-2,1],[-2,2,1],[2,2,1],
  [-2,0,2],[2,0,2],[0,-2,2],[0,2,2],...first.map(([x,y]) => [x,y,4])];
const tent = [];
for (let y=-1; y<=1; y++) for (let x=-1; x<=1; x++) tent.push([x,y,(2-Math.abs(x))*(2-Math.abs(y))]);

function settings(params) {
  const p = { threshold: 0, knee: 0, strength: 0.085, radius: 1, mipLevels: 4,
    clamp: limit, enabled: true, additive: false, ...params };
  if (Object.hasOwn(params,'intensity')) p.strength = params.intensity;
  for (const [key, hi] of Object.entries({ threshold: limit, knee: limit, strength: 1, radius: 8, clamp: limit })) {
    checkRange(key,p[key],0,hi);
  }
  if (!Number.isSafeInteger(p.mipLevels) || p.mipLevels < 1) throw new RangeError('mipLevels must be a positive integer');
  if (typeof p.enabled !== 'boolean' || typeof p.additive !== 'boolean') throw new TypeError('enabled and additive must be boolean');
  // A subnormal knee can flush to zero in shader arithmetic; its soft band is below binary16 resolution.
  if (p.knee < 2 ** -126) p.knee = 0;
  return p;
}

function pyramid(width,height,levels) {
  checkSize(width,height);
  const sizes = [];
  do {
    width = Math.max(1,Math.floor(width/2));
    height = Math.max(1,Math.floor(height/2));
    sizes.push([width,height]);
  } while (sizes.length < levels && (width > 1 || height > 1));
  return sizes;
}

export function f16Fallback(value) {
  if (value === 0 || !Number.isFinite(value)) return value;
  const magnitude = Math.abs(value);
  if (magnitude >= 65520) return Math.sign(value) * Infinity;
  const step = 2 ** Math.max(-24, Math.floor(Math.log2(magnitude)) - 10);
  const units = magnitude / step, lower = Math.floor(units);
  const rounded = units - lower === 0.5 ? lower + lower % 2 : Math.round(units);
  return Math.sign(value) * rounded * step;
}
const roundHalf = typeof Math.f16round === 'function' ? Math.f16round : f16Fallback;

function sample(src, x, y, c) {
  x = Math.max(0, Math.min(src.width-1,x));
  y = Math.max(0, Math.min(src.height-1,y));
  const ix = Math.floor(x), iy = Math.floor(y), fx = x-ix, fy = y-iy;
  const at = (i,j) => src.data[src.stride*(Math.min(j,src.height-1)*src.width+Math.min(i,src.width-1))+c];
  const a = at(ix,iy), b = at(ix,iy+1);
  return (a+(at(ix+1,iy)-a)*fx)*(1-fy)+(b+(at(ix+1,iy+1)-b)*fx)*fy;
}

function filter(src,width,height,taps,p,base) {
  const data = new Float32Array(3*width*height), radius = base ? p.radius : 1;
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const sx = (x+0.5)*src.width/width-0.5, sy = (y+0.5)*src.height/height-0.5;
    const sum = [0,0,0];
    let total = 0;
    for (const [dx,dy,gain] of taps) {
      const rgb = [0,1,2].map(c => sample(src,sx+dx*radius,sy+dy*radius,c));
      let fraction = 1, weight = gain;
      if (taps === first) {
        for (let c=0; c<3; c++) rgb[c] = Math.min(p.clamp, Math.max(0, rgb[c]));
        const peak = Math.max(...rgb), soft = Math.min(2*p.knee,Math.max(0,peak-p.threshold+p.knee));
        const kept = Math.max(peak-p.threshold,p.knee ? soft*soft/(4*p.knee) : 0);
        fraction = peak ? Math.min(1,kept/peak) : 0;
        weight = 1/(1+peak*fraction);
      }
      for (let c=0; c<3; c++) sum[c] += rgb[c]*fraction*weight;
      total += weight;
    }
    for (let c=0; c<3; c++) {
      const i = 3*(y*width+x)+c, value = sum[c]/total;
      data[i] = roundHalf(base ? base.data[i]*0.38+value*0.62 : value);
    }
  }
  return { width,height,stride:3,data };
}

export function bloomReference({ width,height,color }, params = {}) {
  const p = settings(params);
  checkSize(width,height);
  const stride = color?.length/(width*height);
  if (!(color instanceof Float32Array) || ![3,4].includes(stride)) throw new TypeError('expected float RGB or RGBA');
  const down = [], up = [];
  if (!p.enabled || p.strength === 0) return { color:color.slice(), down, up };
  const out = color.map(v => Number.isFinite(v) ? v : 0);
  let src = {width,height,data:out,stride};
  for (const [w,h] of pyramid(width,height,p.mipLevels)) {
    src = filter(src,w,h,down.length ? wide : first,p);
    down.push(src);
  }
  for (let i=down.length-2; i>=0; i--) {
    const base = down[i];
    src = up[i] = filter(src,base.width,base.height,tent,p,base);
  }
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const i = stride*(y*width+x);
    for (let c=0; c<3; c++) {
      const glow = sample(src,(x+0.5)*src.width/width-0.5,(y+0.5)*src.height/height-0.5,c);
      const value = out[i+c]*(p.additive ? 1 : 1-p.strength)+p.strength*glow;
      out[i+c] = Math.min(limit, Math.max(-limit, value));
    }
    if (stride === 4) out[i+3] = Math.min(limit,Math.max(0,out[i+3]));
  }
  return { color:out,down,up };
}

export function create({ THREE }, params = {}) {
  const p = settings(params), T = THREE.TSL, off = !p.enabled || p.strength === 0;
  const down = [], up = [], id = 'post.bloom';
  const base = T.uniformTexture(), glow = T.uniformTexture();
  const sanitize = v => finiteChannel(T, v);
  const safeRgb = v => T.vec3(sanitize(v.r),sanitize(v.g),sanitize(v.b));
  const karis = fullscreen(THREE,id,input => {
    let sum = T.vec3(0), total = T.float(0);
    for (const [x,y] of first) {
      const uv = T.screenUV.add(T.vec2(x,y).div(T.vec2(T.textureSize(input))));
      const rgb = bilinear(T,input,uv,safeRgb).clamp(0,p.clamp);
      const peak = rgb.r.max(rgb.g).max(rgb.b);
      const soft = peak.sub(p.threshold).add(p.knee).clamp(0,2*p.knee);
      const kept = peak.sub(p.threshold).max(p.knee ? soft.mul(soft).div(4*p.knee) : 0);
      const fraction = kept.min(peak).div(T.select(peak.greaterThan(0),peak,1));
      const weight = T.float(1).div(peak.mul(fraction).add(1));
      sum = sum.add(rgb.mul(fraction).mul(weight));
      total = total.add(weight);
    }
    return T.vec4(sum.div(total),1);
  });
  function weighted(taps) {
    const rising = taps === tent;
    return fullscreen(THREE,id,input => {
      const step = T.vec2(rising ? p.radius : 1).div(T.vec2(T.textureSize(input)));
      let sum = T.vec3(0);
      for (const [x,y,weight] of taps) {
        sum = sum.add(input.sample(T.screenUV.add(step.mul(T.vec2(x,y)))).rgb.mul(weight));
      }
      const blur = sum.div(rising ? 16 : 32);
      return T.vec4(rising ? T.mix(base.load(T.ivec2(T.screenCoordinate)).rgb,blur,0.62) : blur,1);
    }, rising ? [base] : []);
  }
  const lower = weighted(wide), raise = weighted(tent);
  const compose = fullscreen(THREE,id,input => {
    const src = input.load(T.ivec2(T.screenCoordinate));
    if (off) return src;
    const rgb = safeRgb(src).mul(p.additive ? 1 : 1-p.strength).add(glow.sample(T.screenUV).rgb.mul(p.strength));
    return T.vec4(rgb.clamp(-limit,limit),sanitize(src.a).clamp(0,limit));
  }, off ? [] : [glow]);
  let disposed = false;
  function resize(width,height) {
    if (disposed) throw new Error(id + ' disposed');
    const sizes = pyramid(width,height,p.mipLevels);
    for (const [targets,count] of [[down,sizes.length],[up,sizes.length-1]]) {
      const n = off ? 0 : count;
      while (targets.length > n) targets.pop().dispose();
      for (let i=0; i<n; i++) {
        const [w,h] = sizes[i];
        if (targets[i]) targets[i].setSize(w,h);
        else targets.push(hdrTarget(THREE,w,h));
      }
    }
  }
  return {
    id, targets: {down,up}, resize,
    render(renderer, source, target) {
      checkFrame(source,target);
      if (down.some(rt => rt.texture === source || rt === target) || up.some(rt => rt.texture === source || rt === target)) {
        throw new Error('pyramid feedback');
      }
      resize(target.width,target.height);
      let tex = source;
      for (let i=0; i<down.length; i++) {
        (i ? lower : karis).render(renderer,tex,down[i]);
        tex = down[i].texture;
      }
      for (let i=up.length-1; i>=0; i--) {
        base.value = down[i].texture;
        raise.render(renderer,tex,up[i]);
        tex = up[i].texture;
      }
      if (!off) glow.value = tex;
      compose.render(renderer,source,target);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const resource of [...down,...up,karis,lower,raise,compose]) resource.dispose();
      down.length = up.length = 0;
    },
  };
}
