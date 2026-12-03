import assert from 'node:assert/strict';
import test from 'node:test';
import { THREE,buildRenderer,maxError,pixels,read,texture,withGpu } from './fixture.mjs';
import { create, fullscreen, hdrTarget } from './raster.mjs';

test('a renderer awaiting init cannot resize or draw until its device limit is known', () => {
  const renderer = new THREE.WebGPURenderer({canvas:{width:1,height:1}});
  assert.ok(!renderer.backend.device);
  const chain = create({THREE,renderer,size:[2,2]});
  const oversized = create({THREE,renderer,size:[8193,1]});
  const scene = chain.sceneTarget;
  let disposals = 0;
  scene.addEventListener('dispose',() => disposals++);
  try {
    assert.throws(() => chain.resize(8193,1),/await renderer\.init/);
    assert.throws(() => chain.render(renderer),/await renderer\.init/);
    const ready = buildRenderer();
    renderer.backend.device = ready.renderer.backend.device;
    assert.throws(() => chain.resize(8193,1),/maxTextureDimension2D 8192/);
    assert.throws(() => oversized.render(ready.renderer),/maxTextureDimension2D 8192/);
    assert.equal(ready.shaders.length,0);
    assert.equal(disposals,0);
    for (const texture of [scene.texture,scene.depthTexture]) {
      assert.deepEqual([texture.image.width,texture.image.height],[2,2]);
    }
    chain.resize(8192,1);
    assert.deepEqual([scene.width,scene.height],[8192,1]);
  } finally { chain.dispose(); oversized.dispose(); }
});

test('device limit rejects either oversized dimension before resizing any attachment', () => {
  const {renderer} = buildRenderer(), device = renderer.backend.device;
  device.limits.maxTextureDimension2D = 8;
  assert.throws(() => create({THREE,device,size:[9,3]}),/maxTextureDimension2D 8/);
  const early = create({THREE,renderer,size:[2,2]});
  assert.throws(() => early.resize(1,9),/maxTextureDimension2D 8/);
  early.dispose();

  const chain = create({THREE,size:[2,2]}), scene = chain.sceneTarget;
  const first = chain.render(renderer).renderTarget;
  const second = chain.render(renderer,first.texture).renderTarget;
  chain.resize(8,8);
  const attachments = [scene.texture, scene.depthTexture, first.texture, second.texture];
  let disposals = 0;
  for (const target of [scene,first,second]) target.addEventListener('dispose',() => disposals++);
  for (const size of [[9,4],[4,9]]) assert.throws(() => chain.resize(...size),/maxTextureDimension2D 8/);
  assert.equal(disposals,0);
  for (const attachment of attachments) assert.deepEqual([attachment.image.width,attachment.image.height],[8,8]);
  assert.equal(chain.render(renderer),first.texture);
  assert.equal(chain.render(renderer,first.texture),second.texture);
  chain.dispose();
});

test('HDR graph owns half-float color, float depth and two reusable full-size targets', () => {
  const {renderer} = buildRenderer(), seen = [];
  const passes = ['blur','lens','grade'].map((id,i) => ({
    id,after:i ? [i === 1 ? 'blur' : 'lens'] : [],
    render(r,src,dst,depth) { seen.push({src,dst,depth}); r.setRenderTarget(dst); },
  }));
  const chain = create({THREE,size:[7,3]}, {passes}), scene = chain.sceneTarget;
  const host = hdrTarget(THREE,2,2);
  renderer.setRenderTarget(host,3,1);
  assert.equal(scene.texture.type,THREE.HalfFloatType);
  assert.equal(scene.texture.format,THREE.RGBAFormat);
  assert.equal(scene.depthTexture.type,THREE.FloatType);
  assert.equal(chain.render(renderer),seen[0].dst.texture);
  assert.deepEqual(seen.map(p => p.src),[scene.texture,seen[0].dst.texture,seen[1].dst.texture]);
  assert.ok(seen.every(p => p.depth === scene.depthTexture && p.dst.texture !== p.src && !p.dst.depthBuffer));
  assert.equal(seen[0].dst,seen[2].dst);
  chain.render(renderer,seen[2].dst.texture);
  assert.equal(seen[3].dst,seen[1].dst);
  assert.equal(renderer.getRenderTarget(),host);
  assert.equal(renderer.getActiveCubeFace(),3);
  assert.equal(renderer.getActiveMipmapLevel(),1);
  chain.resize(3,9);
  const targets = [scene,seen[0].dst,seen[1].dst];
  assert.ok(targets.every(rt => rt.width === 3 && rt.height === 9));
  assert.equal(scene.depthTexture.image.height,9);
  let releases = 0;
  for (const rt of targets) rt.addEventListener('dispose',() => releases++);
  chain.resize(3,9);
  chain.dispose(); chain.dispose();
  assert.equal(releases,3);
  assert.throws(() => chain.render(renderer),/disposed/);
  assert.throws(() => chain.resize(7,3),/disposed/);
  host.dispose();
});

test('rejects bad sizes and pass plans before mutation, restores the target after a failed draw', () => {
  const {renderer,shaders} = buildRenderer(), old = hdrTarget(THREE,1,1), mrt = {};
  renderer.setRenderTarget(old);
  renderer.setMRT(mrt);
  const pass = {id:'pass',render(){}}, grade = {...pass,id:'post.grade-cl'};
  for (const size of [[0,1],[1,-1],[1.5,2],[NaN,2],[1,Infinity],[2**32,1]]) assert.throws(() => create({THREE,size}),RangeError);
  const ctx = {THREE,size:[5,2]}, chain = create(ctx);
  for (const plan of [null,[{}],[pass,pass],[grade,pass],[{...pass,after:['later']}],[{...pass,after:'earlier'}],
    [{...pass,before:['absent']}],[pass,{...grade,before:['pass']}]]) {
    assert.throws(() => chain.setPasses(plan));
  }
  assert.throws(() => chain.resize(2,0),RangeError);
  assert.throws(() => chain.render(renderer,old.texture),/size/);
  assert.throws(() => create(ctx,{ao:true}),/explicit/);
  assert.equal(chain.render(renderer).image.width,5);
  assert.match(shaders[0],/textureLoad/);
  chain.setPasses([{id:'failure',render(r,src,dst){ r.setRenderTarget(dst); throw new Error('draw failed'); }}]);
  assert.throws(() => chain.render(renderer),/draw failed/);
  assert.equal(renderer.getRenderTarget(),old);
  assert.equal(renderer.getMRT(),mrt);
  chain.dispose(); old.dispose();
});

test('Dawn reads HDR and alpha after copy, ordered gain and additive passes', t => withGpu(t,async renderer => {
  const w = 8, h = 5, data = pixels(w,h,(x,y,c) => (x+2*y+c)/4);
  const src = texture(data,w,h), chain = create({THREE,size:[w,h]}), T = THREE.TSL;
  const effect = (id,transform) => fullscreen(THREE,id,input => {
    const v = input.load(T.ivec2(T.screenCoordinate));
    return T.vec4(transform(v.rgb),v.a);
  });
  const gain = effect('gain',v => v.mul(2)), lift = effect('lift',v => v.add(1));
  const input = fullscreen(THREE,'scene',tex => tex.load(T.ivec2(T.screenCoordinate)));
  input.object.material.depthWrite = input.object.material.depthTest = true;
  input.object.material.depthNode = T.float(0.375);
  const depth = effect('depth',() => T.vec3(T.textureLoad(chain.sceneTarget.depthTexture,T.ivec2(T.screenCoordinate))));
  try {
    input.render(renderer,src,chain.sceneTarget);
    assert.deepEqual(await read(renderer,chain.render(renderer).renderTarget),data);
    chain.setPasses([depth]);
    const depthPixels = await read(renderer,chain.render(renderer).renderTarget);
    assert.equal(maxError(depthPixels,data.map((v,i) => i%4 === 3 ? v : 0.375)),0);
    chain.setPasses([gain,lift]);
    const result = await read(renderer,chain.render(renderer,src).renderTarget);
    assert.equal(maxError(result,data.map((v,i) => i%4 === 3 ? v : 2*v+1)),0);
    chain.setPasses([lift,gain]);
    assert.equal(maxError(result,await read(renderer,chain.render(renderer,src).renderTarget)),1);
  } finally { chain.dispose(); gain.dispose(); lift.dispose(); input.dispose(); depth.dispose(); src.dispose(); }
}));
