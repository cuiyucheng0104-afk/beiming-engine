import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAO } from '../../../post/ao/three.js';
import { THREE, close, dataTexture, nativeDepthTarget, offlineRenderer, target, watchDisposal, withGpu } from '../../raster-test-utils.mjs';
import { create, evaluateAOPixel, horizonTap, projection, viewDepth, viewPosition } from './raster.mjs';

function flipRows(array, w, h) {
  const out = new Float32Array(array.length);
  for (let y = 0; y < h; y++) out.set(array.subarray(y*w, (y+1)*w), (h-1-y)*w);
  return out;
}
function fixture() {
  const width = 97, height = 65, camera = new THREE.PerspectiveCamera(45, width/height, 0.5, 500);
  const depth = Float32Array.from({ length: width*height }, (_,i) => i%width > 38 && i/width > 19 ? 8 : 8.24);
  const color = new Float32Array(width*height*4);
  for (let i=0; i<depth.length; i++) color.set([4,1,0.25,0.5], i*4);
  return { width, height, camera, depth, color };
}

test('device depth and off-axis inverse projection recover both camera types in top-row coordinates', () => {
  for (const camera of [new THREE.PerspectiveCamera(53, 1.6, 0.3, 80), new THREE.OrthographicCamera(-3, 5, 4, -2, 0, 80)]) {
    camera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    camera.setViewOffset(160, 100, 11, 17, 85, 60);
    for (const reversed of [false,true]) {
      camera._reversedDepth = reversed;
      const p = projection(camera, 85, 60);
      for (const device of [0,1e-8,0.1,0.77,0.999,1]) {
        const expected = new THREE.Vector3(-0.58, 0.32, device).applyMatrix4(camera.projectionMatrixInverse);
        const z = viewDepth(device,'device',p);
        close(z, -expected.z);
        viewPosition(0.21,0.34,z,p).forEach((v,i) => close(v,expected.getComponent(i)));
      }
      for (const d of [reversed ? 0 : 1, 2, NaN, Infinity, -0.1]) assert.equal(viewDepth(d,'device',p),80);
      for (const d of [0,-1,80,81,NaN,Infinity]) assert.equal(viewDepth(d,'linear-meters',p),80);
      assert.equal(viewDepth(5,'linear-meters',p),5);
      assert.throws(() => viewDepth(1,'unknown',p));
    }
  }
});

function shortClipRamp() {
  const camera = new THREE.PerspectiveCamera(45,1,0.1,2);
  const depth = Float32Array.from({length:1024}, (_,i) => i%32 <= 14 ? 1.95+(i%32-14)*0.1 : camera.far);
  return {camera,depth,width:32,height:32,color:new Float32Array(4096).fill(1)};
}

test('short-clip ramp includes far-plane neighbours in locked obscurance and leaves the sky center clear', () => {
  const f = shortClipRamp();
  const ref = applyAO(f);
  const expected = ref.raw[2*((ref.halfHeight-1-14)*ref.halfWidth+6)];
  assert.ok(expected < 0.75);
  close(evaluateAOPixel(f,6,14)[0],expected,0.0003);
  assert.deepEqual(evaluateAOPixel(f,8,14),[1,0]);
});

test('raw visibility and depth guide agree with the locked AO kernel; invalid normals and backgrounds have no occlusion', () => {
  const f = fixture(), { width:w, height:h } = f;
  const ref = applyAO({ ...f, depth: flipRows(f.depth,w,h) });
  let dark = 0;
  for (let y=0; y<ref.halfHeight; y++) for (let x=0; x<ref.halfWidth; x++) {
    const [vis,guide] = evaluateAOPixel(f,x,y), i=2*((ref.halfHeight-1-y)*ref.halfWidth+x);
    close(vis,ref.raw[i],0.0003); close(guide,ref.raw[i+1],0.00004);
    if (vis < 0.95) dark++;
  }
  assert.ok(dark>0);
  for (const n of [[0,0,0],[NaN,0,1]]) assert.equal(horizonTap([0,0,1],n,8,1,0),0);
  for (const [encoding, d] of [['device',0],['device',1],['linear-meters',0],['linear-meters',500],['linear-meters',NaN]]) {
    f.depth.fill(d);
    assert.equal(evaluateAOPixel({ ...f, depthEncoding:encoding },0,0)[0],1);
  }
  const c = new THREE.OrthographicCamera(-5, 5, 3, -3, 0, 100);
  f.depth.fill(7);
  assert.equal(evaluateAOPixel({ ...f, camera:c },12,5)[0],1);
});

test('AO renders bottom-up, flips, filters and composes with atomic controls and owned resources', () => {
  const { renderer, draws } = offlineRenderer(), h = create({ THREE }), dst = target(31,17);
  const args = { target:dst, color:dataTexture(null,31,17), depth:new THREE.DepthTexture(31,17), depthEncoding:'device' };
  const before = target(1,1);
  renderer.setRenderTarget(before);
  const layers = h.render(renderer,args);
  const scratch = draws[0].target;
  assert.notEqual(scratch,layers.raw);
  assert.deepEqual(draws.map(d=>d.target),[scratch,layers.raw,layers.blurX,layers.filtered,dst]);
  for (const layer of Object.values(layers)) assert.deepEqual([layer.width,layer.height],[15,8]);
  assert.match(draws[0].shader,/texture_depth_2d/);
  assert.match(draws[1].shader,/textureLoad\(/);
  assert.doesNotMatch(draws[1].shader,/textureSample/);
  renderer.setRenderTarget(dst);
  h.object.material.uniforms.tInput.value=args.color;
  h.object.material.uniforms.tDepth.value=args.depth;
  h.object.onBeforeRender(renderer);
  assert.deepEqual(draws.slice(5).map(d=>d.target),[scratch,layers.raw,layers.blurX,layers.filtered]);
  renderer.setRenderTarget(before);
  h.setState({ radius:2, samples:6 });
  for (const patch of [{ samples:1.5 },{ bias:NaN },{ enabled:1 },{ strength:-1 },{ method:'unknown' }]) {
    assert.throws(() => h.setState({ radius:3,...patch }));
    assert.equal(h.uniforms.radius.value,2);
  }
  assert.throws(() => h.render(renderer,{ ...args,color:dst.texture }));
  assert.throws(() => h.render(renderer,{ ...args,depthEncoding:'unknown' }));
  assert.throws(() => h.render(renderer,{ ...args,camera:{near:0,far:0,fov:40} }));
  renderer.render = () => { throw new Error('injected draw failure'); };
  assert.throws(() => h.render(renderer,args),/injected/);
  assert.equal(renderer.getRenderTarget(),before);
  const released = watchDisposal([scratch,...Object.values(layers),...new Set(draws.map(d=>d.material))]);
  h.dispose(); h.dispose(); released();
  assert.throws(() => h.render(renderer,args),/disposed/);
  for (const r of [args.color,args.depth,dst,before]) r.dispose();
});

test('AO switches live color and native depth bindings independently, including the return to single-sampled depth', () => {
  const {renderer,draws}=offlineRenderer(), card=create({THREE}), dst=target(8,8);
  const half=dataTexture(null,8,8,THREE.RGBAFormat,THREE.HalfFloatType), full=dataTexture(null,8,8);
  const one=nativeDepthTarget(8,8,1), four=nativeDepthTarget(8,8,4);
  try {
    let previous;
    for (const [color,capture] of [[half,one],[full,one],[half,one],[half,four],[half,one]]) {
      card.render(renderer,{color,depth:capture.depthTexture,target:dst});
      const passes=draws.splice(0), raw=passes[0], finish=passes.at(-1);
      assert.ok(raw.shader.includes(capture===four ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'));
      assert.doesNotMatch(finish.shader,/texture_depth_/);
      if (previous) {
        assert.equal(raw.version!==previous.raw.version,capture!==previous.capture);
        assert.equal(raw.program!==previous.raw.program,capture!==previous.capture);
        assert.equal(finish.version!==previous.finish.version,color!==previous.color);
        assert.equal(finish.program!==previous.finish.program,color!==previous.color);
      }
      previous={raw,finish,capture,color};
    }
  } finally { card.dispose(); half.dispose(); full.dispose(); dst.dispose(); one.dispose(); four.dispose(); }
});

test('HBAO integrates only newly visible horizon angles along each radial slice', () => {
  const camera = new THREE.OrthographicCamera(-2,2,2,-2,0,100);
  const depth = new Float32Array(64*64).fill(9.75);
  for (const [dx,dy] of [[0,0],[-2,0],[2,0],[0,-2],[0,2]]) depth[(33+dy)*64+33+dx]=10;
  const f = {width:64,height:64,camera,depth,method:'hbao',radius:2,bias:0,samples:8};
  // All slices meet the same ledge at radius 1/4. Later, lower elevations add no solid angle.
  const firstDistance = Math.hypot(0.25,0.25);
  close(evaluateAOPixel(f,16,16)[0],1-(0.25-0.004)/firstDistance*(1-firstDistance**2));
  depth.fill(10);
  assert.equal(evaluateAOPixel(f,16,16)[0],1);
  const h=create({THREE},{method:'hbao'}), dst=target(64,64), tex=dataTexture(null,64,64);
  const { renderer,draws }=offlineRenderer();
  h.render(renderer,{color:tex,depth:tex,camera,target:dst});
  assert.ok(Array.from(draws[0].shader.matchAll(/\bfor\s*\(/g)).length >= 2);
  h.dispose(); dst.dispose(); tex.dispose();
});

test('Dawn pixels darken a recess, preserve alpha and keep sky and flat surfaces clear', t => withGpu(t, async r => {
  const f = fixture(), { width:w,height:h } = f, dst = target(w,h), input = dataTexture(f.color,w,h);
  const map = dataTexture(f.depth,w,h,THREE.RedFormat), card = create({THREE});
  try {
    for (const encoding of ['linear-meters','device']) {
      const {near,far} = f.camera;
      map.image.data = encoding === 'device' ? f.depth.map(z=>far*(1-near/z)/(far-near)) : f.depth;
      map.needsUpdate = true;
      const layers = card.render(r,{color:input,depth:map,camera:f.camera,target:dst,depthEncoding:encoding});
      const { raw } = layers;
      assert.deepEqual([raw.width,raw.height],[48,32]);
      const out = await r.readRenderTargetPixelsAsync(dst,0,0,w,h);
      const ref = applyAO({...f, depth:flipRows(f.depth,w,h)});
      // These half-resolution taps contribute to full-resolution pixel (93,16).
      for (const name of ['raw','blurX','filtered']) {
        const pixels = await r.readRenderTargetPixelsAsync(layers[name],46,8,2,1);
        for (const x of [46,47]) {
          const i = 2*((raw.height-1-8)*raw.width+x);
          close(THREE.DataUtils.fromHalfFloat(pixels[4*(x-46)]),ref[name][i],0.002);
        }
      }
      let dark = 0;
      for (let y=3; y<h-3; y++) for (let x=3; x<w-3; x++) {
        const i=4*(y*w+x);
        close(out[i],ref.color[4*((h-1-y)*w+x)],0.022);
        close(out[i+3],0.5);
        if (out[i]<3.8) dark++;
      }
      assert.ok(dark>0);
    }
    // Write the fixture into an actual depth attachment, then sample it through the native depth binding.
    const capture=target(w,h);
    capture.depthBuffer=true; capture.depthTexture=new THREE.DepthTexture(w,h,THREE.FloatType);
    const { vec4, screenCoordinate, textureLoad }=THREE.TSL;
    const writer=new THREE.NodeMaterial();
    writer.fragmentNode=vec4(0);
    writer.depthNode=textureLoad(map,screenCoordinate.xy).r;
    const quad=new THREE.QuadMesh(writer);
    try {
      r.setRenderTarget(capture); quad.render(r);
      card.render(r,{color:input,depth:capture.depthTexture,camera:f.camera,target:dst});
      const native=await r.readRenderTargetPixelsAsync(dst,0,0,w,h);
      card.render(r,{color:input,depth:map,camera:f.camera,target:dst,depthEncoding:'device'});
      const scalar=await r.readRenderTargetPixelsAsync(dst,0,0,w,h);
      native.forEach((v,i)=>close(v,scalar[i],0.002));
    } finally { r.setRenderTarget(null); writer.dispose(); capture.dispose(); }
    card.setState({method:'hbao'});
    const {raw}=card.render(r,{color:input,depth:map,camera:f.camera,target:dst,depthEncoding:'device'});
    const low=await r.readRenderTargetPixelsAsync(raw,0,0,raw.width,raw.height);
    let recess=0;
    for (let y=2; y<raw.height-2; y++) for (let x=2; x<raw.width-2; x++) {
      const got=THREE.DataUtils.fromHalfFloat(low[4*(y*raw.width+x)]);
      close(got,evaluateAOPixel({...f,method:'hbao'},x,y)[0],0.006);
      if (got<0.95) recess++;
    }
    assert.ok(recess>0);
    map.image.data.fill(1); map.needsUpdate=true;
    card.render(r,{color:input,depth:map,camera:f.camera,target:dst,depthEncoding:'device'});
    assert.deepEqual(await r.readRenderTargetPixelsAsync(dst,0,0,w,h),f.color);
    const ramp=shortClipRamp(), depth=dataTexture(ramp.depth,32,32,THREE.RedFormat);
    const color=dataTexture(ramp.color,32,32), output=target(32,32);
    try {
      card.setState({method:'obscurance'});
      const {raw}=card.render(r,{color,depth,target:output,camera:ramp.camera});
      const pixels=await r.readRenderTargetPixelsAsync(raw,6,14,3,1), ref=applyAO(ramp);
      close(THREE.DataUtils.fromHalfFloat(pixels[0]),ref.raw[2*((ref.halfHeight-1-14)*ref.halfWidth+6)],0.002);
      assert.equal(THREE.DataUtils.fromHalfFloat(pixels[8]),1);

      // The sky pixel at (12,28) lies three quarters across each axis of its AO footprint.
      ramp.depth[28*32+12]=ramp.camera.far; depth.needsUpdate=true;
      const {filtered}=card.render(r,{color,depth,target:output,camera:ramp.camera});
      const taps=await r.readRenderTargetPixelsAsync(filtered,5,13,2,2);
      const visibility=[1,3,3,9].reduce((sum,weight,i)=>sum+weight*THREE.DataUtils.fromHalfFloat(taps[4*i]),0)/16;
      assert.ok(visibility<0.99);
      const edge=await r.readRenderTargetPixelsAsync(output,12,28,1,1);
      close(edge[0],1+(visibility-1)*card.uniforms.strength.value,0.0005);
      assert.equal(edge[3],1);
    } finally { depth.dispose(); color.dispose(); output.dispose(); }
  } finally { card.dispose(); map.dispose(); input.dispose(); dst.dispose(); }
}));
