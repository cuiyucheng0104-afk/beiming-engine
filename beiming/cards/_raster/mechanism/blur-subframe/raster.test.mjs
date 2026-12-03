import assert from 'node:assert/strict';
import test from 'node:test';
import { accumulateLinear as lockedMean, subframeTimes } from '../../../mechanism/blur-subframe/index.mjs';
import { accumulateLinear, create } from './raster.mjs';
import { THREE, close, dataTexture, offlineRenderer, watchDisposal, withGpu } from '../../raster-test-utils.mjs';

const shot = {in:31,frames:4};
test('shutter samples match the locked schedule, weighted linear HDR and alpha have analytical means', () => {
  const opts={samples:3,shutterAngleDeg:180}, card=create({THREE,shot},opts);
  assert.deepEqual(card.object.subframeTimes(0),subframeTimes(31,shot,opts));
  const frames = [
    {rgba:Float32Array.of(8,0,0,0.25),weight:1}, {rgba:Float32Array.of(0,4,0,0.5),weight:2},
    {rgba:Float32Array.of(0,0,2,1),weight:1},
  ];
  assert.deepEqual([...accumulateLinear(frames)],[2,2,0.5,0.5625]);
  assert.deepEqual(accumulateLinear(frames),lockedMean(frames));
  assert.deepEqual([...accumulateLinear(frames.slice(0,2).map(f=>({...f,weight:Number.MAX_VALUE})))],[4,2,0,0.375]);
  assert.deepEqual(card.object.subframeTimes(3),subframeTimes(34,shot,opts));
  const closed=create({THREE,shot},{samples:16,shutterAngleDeg:0});
  assert.deepEqual(closed.object.subframeTimes(0).map(s=>[s.t,s.weight]),[[31,1]]);
  for (const n of [0,null,NaN,1.5,65]) assert.throws(()=>create({THREE},{samples:n}));
  assert.throws(()=>create({THREE},{type:THREE.UnsignedByteType}));
  assert.throws(()=>accumulateLinear([]));
  for (const weight of [NaN,Infinity,0,-1]) assert.throws(()=>accumulateLinear([{...frames[0],weight}]));
  card.dispose(); closed.dispose();
});

test('ordered ping-pong WGSL, weight validation before drawing, retry, resize and idempotent disposal', () => {
  const {renderer,draws}=offlineRenderer(), card=create({THREE,shot,size:[3,2]},{samples:3});
  const input=dataTexture(null,3,2), seen=[];
  const sample=(time,s)=>{ seen.push([time,s.index]); return input; };
  for (const weights of [[],[1,2],[1,0,2],[1,-2,2],[1,NaN,3],[Infinity,1,1],Array(3),null]) {
    assert.throws(()=>card.renderFrame(renderer,0,sample,weights),err=>err.code==='usage.bad-argument');
  }
  assert.deepEqual(seen,[]);
  const out=card.renderFrame(renderer,0,sample,[Number.MAX_VALUE,Number.MAX_VALUE,1]);
  assert.deepEqual(seen.map(x=>x[1]),[0,1,2]);
  assert.deepEqual(seen.map(x=>x[0]),card.object.subframeTimes(0).map(s=>s.t));
  assert.equal(out,draws[0].target); assert.equal(out,draws[2].target); assert.notEqual(out,draws[1].target);
  assert.equal(out.texture.type,THREE.FloatType);
  assert.throws(()=>card.renderFrame(renderer,0,()=>out.texture),/separate/);
  assert.throws(()=>card.renderFrame(renderer,0,(_,s)=>{
    if (s.index===1) throw new Error('subframe failed');
    assert.throws(()=>card.resize(4,2),/progress/);
    return input;
  }),/subframe failed/);
  assert.equal(renderer.getRenderTarget(),null);
  assert.equal(card.renderFrame(renderer,0,sample),out);
  assert.throws(()=>card.resize(0,2)); assert.deepEqual([out.width,out.height],[3,2]);
  card.resize(4,3);
  assert.deepEqual([draws[0].target.width,draws[1].target.height],[4,3]);
  assert.throws(()=>card.renderFrame(renderer,0,sample),/matching/);
  const released=watchDisposal([out,draws[1].target,draws[0].material,draws[1].material]);
  card.dispose(); card.dispose(); released();
  assert.throws(()=>card.resize(3,2),/disposed/);
  assert.throws(()=>card.renderFrame(renderer,0,sample),/disposed/);
  input.dispose();
});

test('first and additive passes track their own input binding across frames and within a shutter', () => {
  const {renderer,draws}=offlineRenderer(), card=create({THREE},{samples:3});
  const half=dataTexture(null,1,1,THREE.RGBAFormat,THREE.HalfFloatType), full=dataTexture(null,1,1);
  const last=new Map();
  try {
    for (const sources of [[half,half,full],[full,full,half],[half,full,half]]) {
      card.renderFrame(renderer,0,(_,s)=>sources[s.index]);
      for (const [i,draw] of draws.splice(0).entries()) {
        const prior=last.get(draw.material);
        if (prior) {
          assert.equal(draw.version!==prior.draw.version,prior.source!==sources[i]);
          assert.equal(draw.program!==prior.draw.program,prior.source!==sources[i]);
        }
        last.set(draw.material,{draw,source:sources[i]});
      }
    }
    assert.equal(last.size,2);
  } finally { card.dispose(); half.dispose(); full.dispose(); }
});

test('Dawn pixels conserve weighted HDR and alpha in both float formats across frames and resize', t=>withGpu(t,async renderer=>{
  for (const type of [THREE.HalfFloatType,THREE.FloatType]) {
    const card=create({THREE,shot,size:[4,2]},{samples:3,type});
    try {
      for (const [width,height] of [[4,2],[1,3]]) {
        card.resize(width,height);
        const len=4*width*height;
        const frames=Array.from({length:3},(_,j)=>Float32Array.from({length:len},(_,i)=>
          i%4===3 ? (j+1)/4 : (i+1)*(j+1)/2));
        const full=dataTexture(new Float32Array(len),width,height);
        const half=dataTexture(new Uint16Array(len),width,height,THREE.RGBAFormat,THREE.HalfFloatType);
        try {
          for (const [i,weights] of [[1,1,1],[1,2,5],[1,2,5]].entries()) {
            const wanted=accumulateLinear(frames.map((rgba,i)=>({rgba,weight:weights[i]})));
            const out=card.renderFrame(renderer,0,(_,s)=>{
              const texture=(i+s.index)%2 ? full : half;
              texture.image.data.set(texture===half ? frames[s.index].map(THREE.DataUtils.toHalfFloat) : frames[s.index]);
              texture.needsUpdate=true;
              return texture;
            },weights);
            const pixels=await renderer.readRenderTargetPixelsAsync(out,0,0,width,height);
            for (const [i,raw] of pixels.entries()) {
              const v=type===THREE.HalfFloatType ? THREE.DataUtils.fromHalfFloat(raw) : raw;
              close(v,wanted[i],type===THREE.HalfFloatType ? 0.03 : 0.00001);
            }
          }
        } finally { half.dispose(); full.dispose(); }
      }
    } finally { card.dispose(); }
  }
}));
