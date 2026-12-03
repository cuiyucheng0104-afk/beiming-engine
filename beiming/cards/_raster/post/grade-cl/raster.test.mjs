import assert from 'node:assert/strict';
import test from 'node:test';
import { gradePixel } from '../../../post/grade-cl/comp.mjs';
import { hdrTarget } from '../hdr-chain/raster.mjs';
import { THREE,buildRenderer,maxError,pixels,read,texture,withGpu } from '../hdr-chain/raster.test.mjs';
import { create,evaluateGrade } from './raster.mjs';

const width = 47, height = 23, size = [width,height];
const image = pixels(width,height,(x,y,c) => c === 3 ? 0.25 : [x%7/8, (y+1)/16, (x+y)%2*1.2][c]);
const params = {grain:0,exposure:1.3,saturation:1.4,vignette:0.7,caBase:0.05,contrast:0.62,gamma:1.7};

test('ACES matrices, exposure, split tone, contrast, vignette and gamma follow the compositor', () => {
  for (const rgb of [[0,0,0],[0.02,0.02,0.02],[65504,1,0],[2,0.1,4],[-1,0.25,0.125]]) {
    const color = pixels(5,3,(x,y,c) => c === 3 ? 0.5 : rgb[c]);
    const p = {...params,bloom:0,caBase:0};
    const out = evaluateGrade({color},p,[5,3]);
    for (let y=0; y<3; y++) for (let x=0; x<5; x++) {
      const expected = gradePixel(rgb,p,[(x+0.5)/5,1-(y+0.5)/3]).map(v => Math.round(v*255));
      assert.deepEqual([...out.slice(4*(y*5+x),4*(y*5+x+1))],[...expected,255]);
    }
  }
  const graded = evaluateGrade({color:image},params,size);
  for (const patch of [{caBase:0},{vignette:0},{saturation:0},{shadowTint:[0,0,0],highlightTint:[0,0,0]},
    {gamma:1},{contrast:0},{exposure:0.2}]) {
    assert.ok(maxError(graded,evaluateGrade({color:image},{...params,...patch},size)) >= 2);
  }
});

test('radial red and blue offsets match analytic bilinear sampling on a horizontal ramp', () => {
  const w = 65, h = 9, color = pixels(w,h,(x,y,c) => c === 3 ? 1 : x/64);
  const p = {...params,caBase:0.05,bloom:0,shadowTint:[0,0,0],highlightTint:[0,0,0]};
  const actual = evaluateGrade({color},p,[w,h]), x = 61, y = 1;
  const u = (x+0.5)/w, v = 1-(y+0.5)/h, qx = u-0.5, qy = v-0.5;
  const ca = qx*(qx*qx+qy*qy)*p.caBase;
  const rgb = [-1,0,1].map(sign => ((u+sign*ca)*w-0.5)/64);
  const expected = gradePixel(rgb,p,[u,v]).map(n => Math.round(n*255));
  assert.deepEqual([...actual.slice(4*(y*w+x),4*(y*w+x)+3)],expected);
});

test('invalid updates leave all uniforms untouched and valid updates reuse the node graph', () => {
  const pass = create({THREE},params), u = pass.uniforms, node = pass.object.material.fragmentNode;
  for (const patch of [{gamma:0},{exposure:NaN},{vignette:Infinity},{grain:-0.01},{caBase:0.1},{ditherMode:'bad'},
    {highlightTint:[0,NaN,0]},{shadowTint:[0,1]},{ringShape:[0,1,0,1]},{kick:null}]) {
    assert.throws(() => pass.setState({exposure:2,...patch}));
    assert.equal(u.exposure.value,params.exposure);
    assert.throws(() => evaluateGrade({color:image},patch,size));
  }
  const tint = [-0.1,0,0.1];
  pass.setState({exposure:0,gamma:3,shadowTint:tint,ditherMode:'none'});
  tint[0] = 1;
  pass.setState({fade:0.9});
  assert.equal(u.shadowTint.value.x,-0.1);
  assert.equal(u.exposure.value,0);
  assert.equal(u.grain.value,0);
  assert.equal(pass.object.material.fragmentNode,node);
  assert.throws(() => evaluateGrade({color:Float32Array.of(1,NaN,2)},params,[1,1]));
  assert.throws(() => evaluateGrade({color:{width:1,height:1,channels:4,data:Float32Array.of(1)}},params,[1,1]));
  assert.throws(() => pass.setLayers({shaft:2}),/texture/);
  const {renderer,shaders} = buildRenderer(), dst = hdrTarget(THREE,width,height), src = texture(image,width,height);
  pass.render(renderer,src,dst);
  assert.match(shaders[0],/textureLoad/);
  assert.match(shaders[0],/smoothstep\(/);
  const blackLayout = pass.object.material.customProgramCacheKey();
  pass.setLayers({bloom:src});
  pass.render(renderer,src,dst);
  assert.notEqual(pass.object.material.customProgramCacheKey(),blackLayout);
  pass.setLayers({bloom:dst.texture});
  assert.throws(() => pass.render(renderer,src,dst),/feedback/);
  pass.setLayers();
  pass.render(renderer,src,dst);
  assert.equal(pass.object.material.customProgramCacheKey(),blackLayout);
  let releases = 0;
  for (const v of [src,pass.object.material,dst]) v.addEventListener('dispose',() => releases++);
  pass.dispose(); pass.dispose();
  assert.equal(releases,1);
  assert.throws(() => pass.render(renderer,src,dst),/disposed/);
  src.dispose(); dst.dispose();
});

test('Dawn matches display bytes before and after live updates and auxiliary HDR composition', t => withGpu(t,async renderer => {
  const pass = create({THREE},params), src = texture(image,width,height), dst = hdrTarget(THREE,width,height);
  const layer = pixels(9,5,(x,y,c) => (x+c*y)/16), extra = texture(layer,9,5);
  const inputs = {color:image}, aux = {width:9,height:5,channels:4,data:layer};
  try {
    const check = async p => {
      pass.render(renderer,src,dst);
      const actual = (await read(renderer,dst)).map(v => Math.round(v*255));
      assert.ok(maxError(actual,evaluateGrade(inputs,p,size)) <= 1);
      return actual;
    };
    const initial = await check(params);
    const updated = {...params,exposure:0.8,kick:1.2,fringe:0.8,ring:[0.25,0.7,0.15,0.1],ringShape:[1.8,0.8,0.6,0.1],
      flash:0.7,bloom:0.25,shaftColor:[0.3,0.1,0.01],grain:0.012,ditherMode:'triangular',time:0.25};
    pass.setState(updated);
    pass.setLayers({bloom:extra,god:extra,shaft:extra});
    Object.assign(inputs,{bloom:aux,god:aux,shaft:aux});
    const active = await check(updated);
    assert.ok(maxError(initial,active) > 15);
    pass.setState({fade:0});
    const black = await check({...updated,fade:0});
    assert.ok(black.every((v,i) => v === (i%4 === 3 ? 255 : 0)));
  } finally { pass.dispose(); src.dispose(); extra.dispose(); dst.dispose(); }
}));
