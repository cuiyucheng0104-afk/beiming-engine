import assert from 'node:assert/strict';
import test from 'node:test';
import { bloomReference as locked } from '../../../post/bloom/three.js';
import { hdrTarget } from '../hdr-chain/raster.mjs';
import { THREE,buildRenderer,maxError,pixels,read,texture,withGpu } from '../hdr-chain/raster.test.mjs';
import { bloomReference,create,f16Fallback } from './raster.mjs';

const width = 41, height = 27;
const image = pixels(width,height,(x,y,c) => c === 3 ? (x+y)/128 : ((x*7+y*3+c)%19)/4);
const frame = {width,height,color:image}, options = {threshold:1.1,knee:0.4,strength:0.7,radius:1.4,additive:true};

test('binary16 fallback preserves exact values and rounds every midpoint to the even significand', () => {
  function decode(bits) {
    const exponent = bits >>> 10, fraction = bits & 1023;
    return exponent ? (1024 + fraction) * 2 ** (exponent - 25) : fraction * 2 ** -24;
  }
  for (let bits = 0; bits < 0x7bff; bits++) {
    const lo = decode(bits), hi = decode(bits + 1), mid = (lo + hi) / 2;
    for (const sign of [1, -1]) {
      assert.equal(f16Fallback(sign * lo), sign * lo);
      assert.equal(f16Fallback(sign * mid), sign * (bits % 2 ? hi : lo));
      assert.equal(f16Fallback(sign * (mid - mid * Number.EPSILON)), sign * lo);
      assert.equal(f16Fallback(sign * (mid + mid * Number.EPSILON)), sign * hi);
    }
  }
  for (const sign of [1, -1]) {
    assert.equal(f16Fallback(sign * 65519.99), sign * 65504);
    assert.equal(f16Fallback(sign * 65520), sign * Infinity);
    assert.equal(f16Fallback(sign * Infinity), sign * Infinity);
  }
  assert.ok(Number.isNaN(f16Fallback(NaN)));
});

test('signed HDR strip is interpolated before the first Karis clamp', () => {
  const strip = {width:5, height:1, color:pixels(5,1,(x,y,c) => c === 3 ? 1 : [-4,8,10,-16,2][x])};
  const p = {strength:0.4}, actual = bloomReference(strip,p), expected = locked(strip,p);
  assert.deepEqual(actual.down[0].data,expected.down[0].data);
  assert.deepEqual(actual.color,expected.color);
  const earlyClamp = bloomReference({...strip,color:strip.color.map(v => Math.max(v,0))},p);
  assert.ok(maxError(actual.down[0].data,earlyClamp.down[0].data) > 0.1);
});

test('Karis, wide and tent match each intermediate locked half-float layer on odd sizes', () => {
  for (const p of [{},options,{threshold:3,knee:0,strength:1},{radius:0,strength:1}]) {
    const out = bloomReference(frame,p), ref = locked(frame,p);
    for (const key of ['up','down']) {
      assert.equal(out[key].length,ref[key].length);
      out[key].forEach((v,i) => assert.ok(maxError(v.data,ref[key][i].data) < 0.002));
    }
    assert.ok(maxError(out.color,ref.color) < 0.002);
  }
  const full = bloomReference(frame,options);
  for (const p of [{strength:0},{radius:0},{mipLevels:1},{threshold:0,knee:0}]) {
    assert.ok(maxError(full.color,bloomReference(frame,{...options,...p}).color) > 0.01);
  }
});

test('isolated hot block follows Karis, the soft knee extracts a quarter at threshold, NaN stays local', () => {
  const firefly = pixels(32,32,(x,y,c) => c === 3 ? 1 : x>=7 && x<=8 && y>=7 && y<=8 ? [15,3,1][c] : 0);
  const {down} = bloomReference({width:32,height:32,color:firefly});
  assert.equal(down[0].data[3*(3*16+3)],1254 / 4096);
  const flat = {width:1,height:1,color:Float32Array.of(2,2,2,0.75)};
  const soft = bloomReference(flat,{threshold:2,knee:1,strength:1,mipLevels:999});
  assert.equal(soft.down.length,1);
  assert.equal(soft.up.length,0);
  assert.deepEqual([...soft.color],[0.25,0.25,0.25,0.75]);
  assert.deepEqual(bloomReference(flat,{threshold:2,knee:Number.MIN_VALUE}),bloomReference(flat,{threshold:2,knee:0}));
  const dirty = image.slice();
  dirty.set([NaN,-Infinity,Infinity,NaN,-5,1e25,1,1]);
  const sanitized = dirty.map(v => Number.isFinite(v) ? v : 0);
  assert.deepEqual(bloomReference({...frame,color:dirty},options),bloomReference({...frame,color:sanitized},options));
  assert.deepEqual(bloomReference({...frame,color:dirty},{strength:0}).color,dirty);
  assert.equal(bloomReference({width:1,height:1,color:Float32Array.of(65504,65504,65504)},
    {additive:true,strength:1}).color[0],65504);
});

test('mips cap at one texel, reuse their allocations and release truncated levels exactly once', () => {
  for (const p of [{threshold:NaN},{knee:-1},{radius:Infinity},{strength:1.1},{mipLevels:0},{mipLevels:1.5},{enabled:1}]) {
    assert.throws(() => bloomReference(frame,p));
    assert.throws(() => create({THREE},p));
  }
  assert.throws(() => bloomReference({...frame,width:1.25}),RangeError);
  assert.throws(() => bloomReference({...frame,color:image.slice(1)}),TypeError);
  const pass = create({THREE},{mipLevels:32});
  pass.resize(1,13);
  const {down,up} = pass.targets, refs = [...down,...up];
  assert.deepEqual(down.map(rt => [rt.width,rt.height]),[[1,6],[1,3],[1,1]]);
  const freed = refs.map(() => 0);
  refs.forEach((rt,i) => rt.addEventListener('dispose',() => freed[i]++));
  pass.resize(1,13);
  assert.ok(refs.every((rt,i) => [...down,...up][i] === rt && freed[i] === 0));
  assert.throws(() => pass.resize(0,1),RangeError);
  pass.resize(1,2);
  assert.deepEqual(freed,[1,1,1,1,1]); // retained level resized, the other four released
  assert.equal(down[0],refs[0]);
  pass.dispose(); pass.dispose();
  assert.deepEqual(freed,[2,1,1,1,1]);
  assert.throws(() => pass.resize(2,2),/disposed/);
});

test('builds extraction, both filter kernels and composition with the WGSL backend', () => {
  const pass = create({THREE},options), {renderer,shaders} = buildRenderer();
  const src = texture(image,width,height), dst = hdrTarget(THREE,width,height);
  pass.render(renderer,src,dst);
  assert.equal(shaders.length,8);
  assert.match(shaders[0],/bitcast<u32>/);
  assert.equal((shaders[1].match(/textureSample\(/g) ?? []).length,13);
  assert.equal((shaders.at(-2).match(/textureSample\(/g) ?? []).length,9);
  assert.match(shaders.at(-1),/textureLoad/);
  pass.dispose(); src.dispose(); dst.dispose();
});

test('Dawn matches every pyramid level and composed pixels, including a contaminated HDR input and ablation', t => withGpu(t,async renderer => {
  const data = image.slice();
  data.set([NaN,-1,Infinity,1]);
  const src = texture(data,width,height), dst = hdrTarget(THREE,width,height);
  const pass = create({THREE},options), off = create({THREE},{strength:0});
  try {
    pass.render(renderer,src,dst);
    const cpu = bloomReference({...frame,color:data},options);
    for (const key of ['down','up']) for (const [i,rt] of pass.targets[key].entries()) {
      assert.ok(maxError((await read(renderer,rt)).filter((_,j) => j%4 !== 3),cpu[key][i].data) < 0.012);
    }
    const on = await read(renderer,dst);
    assert.ok(maxError(on,cpu.color) < 0.015);
    off.render(renderer,src,dst);
    const idle = await read(renderer,dst);
    assert.equal(maxError(idle.slice(4),data.slice(4)),0);
    assert.ok(maxError(on.slice(4),idle.slice(4)) > 0.2);
  } finally { pass.dispose(); off.dispose(); src.dispose(); dst.dispose(); }
}));
