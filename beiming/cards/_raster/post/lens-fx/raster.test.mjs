import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateLensFx as locked } from '../../../post/lens-fx/three.js';
import { hdrTarget } from '../hdr-chain/raster.mjs';
import { THREE,buildRenderer,maxError,pixels,read,texture,withGpu } from '../hdr-chain/raster.test.mjs';
import { create,evaluateLensFx } from './raster.mjs';

const width = 41, height = 25;
const image = pixels(width,height,(x,y,c) => c === 3 ? y/32 : ((x+3*y+2*c)%11)/8);
const ring = {ringCenterX:0.27,ringCenterY:0.78,ringRadius:0.30,ringWidth:0.1,
  ringStrength:0.22,ringSquash:1.8,ringAngleDeg:37};
const action = {...ring,kick:1.5,smearCenterX:0.1,smearCenterY:0.8,fringe:1.1,shake:0.3};

test('lower-left authored ellipse, chromatic offsets and normalized smear match the locked sampler', () => {
  const idle = evaluateLensFx(image,width,height);
  assert.deepEqual(idle,image);
  assert.notEqual(idle,image);
  for (const p of [ring,action,{kick:0.2},{kick:0.2001},{kick:4},{fringe:2},{shake:8},{caBase:0.05}]) {
    const out = evaluateLensFx(image,width,height,p);
    assert.ok(maxError(out,locked(image,width,height,p)) < 2e-6);
    assert.ok(maxError(out,idle) > 1e-4);
  }
  const out = evaluateLensFx(image,width,height,ring);
  assert.ok(maxError(out,evaluateLensFx(image,width,height,{...ring,ringCenterY:1-ring.ringCenterY})) > 0.2);
  const flat = pixels(width,height,(x,y,c) => [6,3,0.5,0.375][c]);
  assert.deepEqual(evaluateLensFx(flat,width,height,action),flat);
});

test('clamps beyond the last texel and leaves the singular center finite and unchanged', () => {
  const p = {...ring,ringCenterX:0.25,ringCenterY:0.5,ringRadius:1,ringWidth:1,ringSquash:1,ringAngleDeg:0};
  const ramp = pixels(5,5,(x,y,c) => x);
  assert.equal(evaluateLensFx(ramp,5,5,p)[0],0);
  const odd = {...action,ringCenterX:0.5,ringCenterY:0.5,smearCenterX:0.5,smearCenterY:0.5};
  const out = evaluateLensFx(image,width,height,odd), i = 4*(Math.floor(height/2)*width+Math.floor(width/2));
  assert.deepEqual(out.slice(i,i+4),image.slice(i,i+4));
  assert.deepEqual(evaluateLensFx(image.slice(0,4),1,1,action),image.slice(0,4));
});

test('updates uniforms atomically, rejects nonfinite and out-of-range states, releases only its material', () => {
  const pass = create({THREE},ring), uniforms = pass.uniforms;
  pass.setState({lens:{kick:2,ring:{angleDeg:-90,strength:0.125}}});
  assert.equal(uniforms.ring.value.w,0.125);
  assert.equal(uniforms.shape.value.z,-1);
  for (const p of [{kick:NaN},{ringStrength:-0.1},{ring:{width:Infinity}},{lens:{fringe:-Infinity}},
    {caBase:0.06},{smearCenterY:null},{ringSquash:0}]) {
    assert.throws(() => pass.setState({...p,shake:1}),RangeError);
    assert.throws(() => evaluateLensFx(image,width,height,p),RangeError);
    assert.equal(uniforms.kick.value,2);
  }
  assert.throws(() => evaluateLensFx(image,0,2),RangeError);
  assert.throws(() => evaluateLensFx(new Float32Array(3),1,1),RangeError);
  pass.setState({ringStrength:0,kick:0});
  assert.equal(pass.isActive(),false);
  const {renderer,shaders} = buildRenderer(), src = texture(image,width,height), dst = hdrTarget(THREE,width,height);
  pass.render(renderer,src,dst);
  assert.match(shaders[0],/textureLoad/);
  assert.match(shaders[0],/exp\(/);
  assert.throws(() => pass.render(renderer,dst.texture,dst),/feedback/);
  let count = 0;
  for (const item of [pass.object.material,pass.object.geometry,src,dst]) item.addEventListener('dispose',() => count++);
  pass.dispose(); pass.dispose();
  assert.equal(count,1);
  assert.throws(() => pass.render(renderer,src,dst),/disposed/);
  src.dispose(); dst.dispose();
});

test('Dawn preserves RGBA at zero and matches an asymmetric tilted wave and radial smear', t => withGpu(t,async renderer => {
  const pass = create({THREE}), src = texture(image,width,height), dst = hdrTarget(THREE,width,height);
  src.wrapS = src.wrapT = THREE.RepeatWrapping;
  try {
    pass.render(renderer,src,dst);
    const idle = await read(renderer,dst);
    assert.equal(maxError(idle,image),0);
    for (const p of [ring,action]) {
      pass.setState(p);
      pass.render(renderer,src,dst);
      const out = await read(renderer,dst);
      assert.ok(maxError(out,locked(image,width,height,p)) < 0.002);
      assert.ok(maxError(out,idle) > 0.2);
    }
  } finally { pass.dispose(); src.dispose(); dst.dispose(); }
}));
