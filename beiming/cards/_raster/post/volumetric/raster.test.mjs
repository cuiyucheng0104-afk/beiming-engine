import assert from 'node:assert/strict';
import test from 'node:test';
import { volumetricCPU } from '../../../post/volumetric/three.js';
import { THREE, close, dataTexture, nativeDepthTarget, offlineRenderer, target, watchDisposal, withGpu } from '../../raster-test-utils.mjs';
import { create as createAO } from '../ao/raster.mjs';
import { create, integrateRay } from './raster.mjs';

const w = 64, h = 32, sw = w/4, sh = h/4;
const camera = () => new THREE.PerspectiveCamera(50, w/h, 0.5, 500);
function frame(cam) {
  return { camera:cam, lightColor:[2,1,0.5], shadow:null, sunDirection:[0.3,0.2,-1] };
}
function reference(cam, depth) {
  cam.updateWorldMatrix(true,false);
  return { width:w, height:h, depth, cameraWorld:cam.matrixWorld.toArray(),
    inverseFocal:[1/cam.projectionMatrix.elements[0],1/cam.projectionMatrix.elements[5]],
    color:new Float32Array(4*w*h), ...frame(cam) };
}
function jitter(x,y) {
  const f = Math.fround, fract = n => n-Math.floor(n);
  return fract(f(f(52.9829189)*fract(f(f((x+0.5)*f(0.06711056))+f((y+0.5)*f(0.00583715))))));
}

test('quarter-size quadrature matches the locked density, jitter, signed visibility, phase and extinction', () => {
  const cam = camera(); cam.position.y=2;
  const f = reference(cam,new Float32Array(w*h).fill(40));
  for (const params of [{mode:'standalone'}, {mode:'standalone',anisotropy:0.5,extinction:0.03}, {mode:'correction'}]) {
    const blocked = params.mode==='correction';
    const shadow = blocked ? {matrix:[0,0,0,0,0,0,0,0,0,0,0,0,0.5,0.5,0.7,1],width:1,height:1,data:[0.1]} : null;
    const result = volumetricCPU({...f,shadow},params);
    assert.deepEqual([result.shaftWidth,result.shaftHeight],[sw,sh]);
    for (let y=0;y<sh;y++) for (let x=0;x<sw;x++) {
      const ray=[(2*(x+0.5)/sw-1)*f.inverseFocal[0],(2*(y+0.5)/sh-1)*f.inverseFocal[1],-1];
      const val = integrateRay({origin:[0,2,0],ray,end:40,jitter:jitter(x,y),sunDirection:f.sunDirection,source:()=>blocked ? -1 : 1},params);
      close(val,result.shaft[y*sw+x],0.0005);
    }
  }
  const ray = { origin:[0,0,0],ray:[0,0,-1],end:40,jitter:0.5 };
  for (const params of [{steps:0},{intensity:0},{enabled:false}]) assert.equal(integrateRay(ray,params),0);
  assert.equal(integrateRay({...ray,end:0}),0);
  for (const p of [{steps:-1},{steps:0.4},{intensity:Infinity},{anisotropy:1},{extinction:NaN},{mode:'bad'}]) {
    assert.throws(()=>integrateRay(ray,p)); assert.throws(()=>create({THREE},p));
  }
});

test('WGSL marches a shadowed cloud field, flips the shaft and restores bindings on failure', () => {
  const {renderer,draws}=offlineRenderer(), cam=camera(), card=create({THREE},{mode:'standalone',anisotropy:0.2});
  const color=dataTexture(null,w,h), depth=dataTexture(null,w,h), dst=target(w,h);
  const args={color,depth,target:dst}, f=frame(cam);
  assert.throws(()=>card.render(renderer,args),/setFrame/);
  const shadow={matrix:new THREE.Matrix4(),texture:depth,packed:true};
  const tile=new THREE.DataTexture(new Uint8Array([255,128,0,255]),1,1);
  tile.minFilter=tile.magFilter=THREE.LinearFilter;
  const clouds={texture:tile,slope:[0,0],azimuth:[1,0],offset:[0,0],radii:[4,5],storm:[20,0.7,15,0.5],
    segments:Array(6).fill([-10,-25,10,-25]).flat(),frequency:0.02,cover:0.8,ceiling:35,edge:10};
  card.setFrame({...f,shadow,clouds});
  assert.throws(()=>card.setFrame({...f,lightColor:[0,0,0],camera:new THREE.PerspectiveCamera(45,1,0,20)}),/clip planes/);
  assert.throws(()=>card.setFrame({...f,camera:undefined,cameraWorld:new THREE.Matrix4().elements,inverseFocal:[1,1],near:2,far:1}),/clip planes/);
  assert.throws(()=>card.setFrame({...f,sunDirection:[0,0,0]}),/sunDirection|sun direction/);
  assert.throws(()=>card.setFrame({...f,shadow:undefined}),/shadow/);
  assert.throws(()=>card.setFrame({...f,clouds:{...clouds,segments:[]}}),/segments/);
  const before=target(2,2); renderer.setRenderTarget(before);
  const shaft=card.render(renderer,args);
  const scratch=draws[0].target;
  assert.notEqual(scratch,shaft);
  assert.deepEqual(draws.map(d=>d.target),[scratch,shaft,dst]);
  assert.deepEqual([shaft.width,shaft.height],[sw,sh]);
  assert.match(draws[0].shader,/textureSampleLevel/);
  assert.match(draws[1].shader,/textureLoad\(/);
  assert.doesNotMatch(draws[1].shader,/textureSample/);
  cam.near=0;
  assert.throws(()=>card.render(renderer,args),/clip planes/);
  assert.equal(draws.length,3);
  cam.near=0.5;
  cam.far=300; cam.position.y=12;
  const nativeDepth=new THREE.DepthTexture(w,h);
  card.setFrame(f); card.render(renderer,{...args,depthEncoding:'device',depth:nativeDepth});
  assert.match(draws[3].shader,/texture_depth_2d/);
  assert.equal(cam.matrixWorld.elements[13],12);
  assert.throws(()=>card.render(renderer,{...args,color:dst.texture}));
  renderer.render=()=>{throw new Error('draw failure');};
  assert.throws(()=>card.render(renderer,args),/draw failure/); assert.equal(renderer.getRenderTarget(),before);
  const released=watchDisposal([scratch,shaft,...new Set(draws.map(d=>d.material))]);
  card.dispose(); card.dispose(); released(); assert.throws(()=>card.setFrame(f),/disposed/);
  for (const t of [dst,before,color,depth,nativeDepth,tile]) t.dispose();
});

test('disabled, zero steps and zero intensity draw only a direct copy', () => {
  const color=dataTexture(null,4,4),depth=dataTexture(null,4,4),dst=target(4,4);
  const half=dataTexture(null,4,4,THREE.RGBAFormat,THREE.HalfFloatType);
  for (const opts of [{steps:0},{intensity:0},{enabled:false}]) {
    const card=create({THREE},opts), {renderer,draws}=offlineRenderer();
    for (const input of [half,color,half]) card.render(renderer,{color:input,depth,target:dst});
    assert.deepEqual(draws.map(d=>d.target),[dst,dst,dst]); assert.doesNotMatch(draws[0].shader,/textureDimensions/);
    assert.ok(draws[0].version<draws[1].version && draws[1].version<draws[2].version);
    card.dispose();
  }
  dst.dispose(); depth.dispose(); color.dispose(); half.dispose();
});

test('volumetric passes invalidate the bindings they read when color, depth, shadow or cloud changes', () => {
  const {renderer,draws}=offlineRenderer(), card=create({THREE}), f=frame(camera()), dst=target(8,8);
  const half=dataTexture(null,8,8,THREE.RGBAFormat,THREE.HalfFloatType), full=dataTexture(null,8,8);
  for (const texture of [half,full]) texture.minFilter=texture.magFilter=THREE.LinearFilter;
  const one=nativeDepthTarget(8,8,1), four=nativeDepthTarget(8,8,4);
  const shadow={matrix:new THREE.Matrix4(),texture:half}, clouds={texture:half,slope:[0,0],azimuth:[1,0],offset:[0,0],radii:[4,5],
    storm:[20,0.7,15,0.5],segments:Array(24).fill(0),frequency:0.02,cover:0.8,ceiling:35,edge:10};
  const initial={color:half,depth:one.depthTexture,shadow:half,cloud:half};
  let previous;
  try {
    card.setFrame({...f,shadow,clouds});
    for (const patch of [{},{color:full},{},{depth:four.depthTexture},{},{shadow:full},{},
      {shadow:one.depthTexture},{shadow:four.depthTexture},{},{cloud:full},{}]) {
      const inputs={...initial,...patch};
      shadow.texture=inputs.shadow; clouds.texture=inputs.cloud;
      card.render(renderer,{color:inputs.color,depth:inputs.depth,target:dst});
      const [march,,finish]=draws.splice(0);
      assert.equal(march.shader.includes('texture_depth_multisampled_2d'),[inputs.depth,inputs.shadow].includes(four.depthTexture));
      if (previous) {
        const changed=k=>inputs[k]!==previous.inputs[k];
        for (const [pass,prior,keys] of [[march,previous.march,['depth','shadow','cloud']],[finish,previous.finish,['color','depth']]]) {
          assert.equal(pass.version!==prior.version,keys.some(changed));
          assert.equal(pass.program!==prior.program,keys.some(changed));
        }
      }
      previous={inputs,march,finish};
    }
  } finally { for (const resource of [card,dst,half,full,one,four]) resource.dispose(); }
});

test('only RGBA metric captures compile an alpha hit test, including format switches on a live card', () => {
  const {renderer,draws}=offlineRenderer(), card=create({THREE});
  const scalar=dataTexture(null,4,4,THREE.RedFormat), rgba=dataTexture(null,4,4), dst=target(4,4);
  card.setFrame(frame(camera()));
  try {
    let last;
    for (const depth of [scalar,rgba,scalar]) {
      card.render(renderer,{color:rgba,depth,target:dst});
      assert.notEqual(card.object.material.fragmentNode,last);
      last=card.object.material.fragmentNode;
      const [march,flip,finish]=draws.splice(0);
      assert.doesNotMatch(flip.shader,/\.w > 0\.0/);
      for (const pass of [march,finish]) {
        assert.equal(/\.w > 0\.0/.test(pass.shader),depth===rgba,'only a stored alpha can mark a miss');
      }
    }
  } finally { card.dispose(); rgba.dispose(); scalar.dispose(); dst.dispose(); }
});

test('Dawn reversed-Z captures agree with metres across color and MSAA switches and keep the short-clip sky at 110 metres', t=>withGpu(t,async r=>{
  const cam=camera(); cam.far=20;
  const geometry=new THREE.PlaneGeometry(100,100), material=new THREE.MeshBasicNodeMaterial();
  const plane=new THREE.Mesh(geometry,material), scene=new THREE.Scene();
  plane.position.z=-5; scene.add(plane);
  const one=nativeDepthTarget(w,h,1), four=nativeDepthTarget(w,h,4), dst=target(w,h);
  const data=new Float32Array(w*h).fill(5), metric=dataTexture(data,w,h,THREE.RedFormat);
  const sky=dataTexture(new Float32Array(4*w*h),w,h); // RGBA alpha zero means no hit, including when red is zero.
  const full=dataTexture(new Float32Array(4*w*h).fill(1),w,h);
  const half=dataTexture(new Uint16Array(4*w*h).fill(THREE.DataUtils.toHalfFloat(0.5)),w,h,THREE.RGBAFormat,THREE.HalfFloatType);
  const opts={mode:'standalone'}, ao=createAO({THREE}), vol=create({THREE},opts);
  try {
    for (const capture of [one,four]) {
      r.setRenderTarget(capture); r.render(scene,cam);
    }
    assert.equal(cam.reversedDepth,true);
    r.setRenderTarget(null);
    vol.setFrame(frame(cam));
    assert.throws(()=>vol.setFrame({...frame(new THREE.PerspectiveCamera(45,1,0,20)),lightColor:[0,0,0]}),/clip planes/);
    const expected=volumetricCPU(reference(cam,data),opts).shaft[(sh-1)*sw];
    for (const [color,depth] of [[half,metric],[half,one.depthTexture],[full,one.depthTexture],[half,one.depthTexture],
      [half,four.depthTexture],[half,one.depthTexture]]) {
      const args={color,depth,camera:cam,target:dst};
      const {raw}=ao.render(r,args);
      const pixel=await r.readRenderTargetPixelsAsync(raw,0,0,1,1);
      close(THREE.DataUtils.fromHalfFloat(pixel[0]),1);
      close(THREE.DataUtils.fromHalfFloat(pixel[1]),cam.near*(cam.far/5-1)/(cam.far-cam.near),0.00005);
      const base=color===half ? 0.5 : 1;
      close((await r.readRenderTargetPixelsAsync(dst,0,0,1,1))[0],base);
      const shaft=vol.render(r,args), low=await r.readRenderTargetPixelsAsync(shaft,0,0,1,1);
      close(low[0],expected,0.0008); close(low[1],5,0.0001);
      close((await r.readRenderTargetPixelsAsync(dst,0,0,1,1))[0],base+2*base*expected,0.002);
    }
    const shaft=vol.render(r,{color:full,depth:sky,target:dst}), low=await r.readRenderTargetPixelsAsync(shaft,0,0,1,1);
    const noHit=volumetricCPU(reference(cam,data.fill(Infinity)),opts);
    close(low[0],noHit.shaft[(sh-1)*sw],0.001); close(low[1],cam.far);
  } finally {
    r.setRenderTarget(null);
    for (const resource of [ao,vol,one,four,dst,metric,sky,full,half,geometry,material]) resource.dispose();
  }
},{reversedDepthBuffer:true}));

test('Dawn pixels resolve depth-limited beams with bilateral edge isolation, top-row rays and changing clip planes', t => withGpu(t,async r=>{
  const cam=camera(), f=frame(cam), p={mode:'standalone',anisotropy:0.35,extinction:0.01};
  const card=create({THREE},p), original=new Float32Array(w*h*4);
  for (let i=0;i<w*h;i++) original.set([0.25,0.2,0.1,0.5],4*i);
  const color=dataTexture(original,w,h), plane=new Float32Array(w*h);
  const depth=dataTexture(plane,w,h,THREE.RedFormat), dst=target(w,h);
  try {
    card.setFrame(f);
    for (const encoding of ['linear-meters','device']) {
      if (encoding==='device') { cam.near=2; cam.far=300; cam.position.y=8; }
      const metric=Float32Array.from(plane,(_,i)=>i%w < w/2 ? 5 : 70);
      plane.set(encoding==='device' ? metric.map(z=>cam.far*(1-cam.near/z)/(cam.far-cam.near)) : metric);
      depth.needsUpdate=true;
      const shaft=card.render(r,{color,depth,target:dst,depthEncoding:encoding});
      const low=await r.readRenderTargetPixelsAsync(shaft,0,0,sw,sh), out=await r.readRenderTargetPixelsAsync(dst,0,0,w,h);
      const ref=volumetricCPU(reference(cam,metric),p);
      for (let y=0;y<sh;y++) for (let x=0;x<sw;x++) {
        const i=4*(y*sw+x);
        close(low[i],ref.shaft[(sh-1-y)*sw+x],0.0008);
        close(low[i+1],x<sw/2 ? 5 : 70,0.001);
      }
      // At the last near column every accepted tap belongs to the near layer, including at the silhouette.
      const y=14, x=w/2-1, lowY=(y+0.5)/4-0.5, a=Math.floor(lowY), frac=lowY-a;
      const first=4*(a*sw+sw/2-1), expectedShaft=(1-frac)*low[first]+frac*low[first+4*sw];
      close(out[4*(y*w+x)],0.25+expectedShaft,0.0001);
      assert.ok(out[4*(y*w+x+1)]>out[4*(y*w+x)]+0.05);
      assert.equal(out[4*(y*w+x)+3],0.5);
    }
    const capture=dataTexture(new Float32Array(4*w*h),w,h);
    try {
      // The same live card switches encoding and layout. Omitted encoding on a color texture means metres.
      for (const [map, encoding, value, alpha, meters] of [
        [depth,undefined,0,1,0], [depth,'device',0,1,cam.near], [depth,'device',1,1,Infinity],
        [depth,'linear-meters',cam.far,1,Infinity], [capture,undefined,0,1,0],
        [capture,'linear-meters',5,0,Infinity], [capture,'device',0,0,cam.near], [depth,undefined,0,1,0],
      ]) {
        const data=map.image.data;
        data.fill(value);
        if (map===capture) for (let i=3;i<data.length;i+=4) data[i]=alpha;
        map.needsUpdate=true;
        const shaft=card.render(r,{color,depth:map,target:dst,depthEncoding:encoding});
        const low=await r.readRenderTargetPixelsAsync(shaft,0,0,sw,sh);
        const ref=volumetricCPU(reference(cam,new Float32Array(w*h).fill(meters)),p);
        for (let y=0;y<sh;y++) for (let x=0;x<sw;x++) {
          close(low[4*(y*sw+x)+1],Math.min(cam.far,meters));
          close(low[4*(y*sw+x)],ref.shaft[(sh-1-y)*sw+x],0.001);
        }
        if (meters===0) assert.deepEqual(await r.readRenderTargetPixelsAsync(dst,0,0,w,h),original);
      }
    } finally { capture.dispose(); }
    const tile=new THREE.DataTexture(Uint8Array.of(230,128,32,255),1,1);
    tile.wrapS=tile.wrapT=THREE.RepeatWrapping; tile.minFilter=tile.magFilter=THREE.LinearFilter; tile.needsUpdate=true;
    const occluder=dataTexture(Float32Array.of(0.1,0.9),2,1,THREE.RedFormat);
    try {
      const shadow={matrix:[0.003,0,0,0,0,0,0,0,0,0,0,0,0.5,0.5,0.7,1],texture:occluder};
      const clouds={texture:tile,slope:[0.22,0.45],azimuth:[0.6,0.8],offset:[-0.1,0.2],radii:[4,7],
        storm:[20,0.7,15,0.5],segments:Array(6).fill([-10,-25,10,-25]).flat(),frequency:0.02,cover:0.8,ceiling:35,edge:10};
      plane.fill(40); depth.needsUpdate=true; card.setFrame({...f,shadow,clouds});
      const shaft=card.render(r,{color,depth,target:dst}), low=await r.readRenderTargetPixelsAsync(shaft,0,0,sw,sh);
      const ref=volumetricCPU({...reference(cam,plane),shadow:{...shadow,width:2,height:1,data:occluder.image.data},
        clouds:{...clouds,width:1,height:1,data:tile.image.data}},p);
      for (let y=0; y<sh; y++) for (let x=0; x<sw; x++) close(low[4*(y*sw+x)],ref.shaft[(sh-1-y)*sw+x],0.002);
    } finally { tile.dispose(); occluder.dispose(); }
  } finally { card.dispose(); dst.dispose(); color.dispose(); depth.dispose(); }
}));
