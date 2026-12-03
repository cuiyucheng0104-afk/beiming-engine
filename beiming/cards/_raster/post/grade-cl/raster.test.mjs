import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate as lockedGrade, gradePixel } from '../../../post/grade-cl/comp.mjs';
import { create as lockedPass } from '../../../post/grade-cl/three.js';
import { evaluate as evaluateTracks } from '../../../time/fx-post-state/index.mjs';
import { hdrTarget } from '../hdr-chain/raster.mjs';
import { THREE,buildRenderer,maxError,pixels,read,texture,withGpu } from '../hdr-chain/fixture.mjs';
import { create,evaluateGrade } from './raster.mjs';

const width = 47, height = 23, size = [width,height];
const image = pixels(width,height,(x,y,c) => c === 3 ? 0.25 : [x%7/8, (y+1)/16, (x+y)%2*1.2][c]);
const params = {grain:0,exposure:1.3,saturation:1.4,vignette:0.7,caBase:0.05,contrast:0.62,gamma:1.7};

test('a peak hit frame reaches both grade paths with kick 5 and preserves partial lens updates', () => {
  const {postState:state} = evaluateTracks({fps:50},{ca:0.03, events:[
    {kind:'hit',at:0,kick:5,amp:0.8},
    {kind:'ring',at:0,center:[0.22,0.71],strength:0.18,squash:1.6,angleDeg:37},
  ]},1);
  assert.equal(state.lens.kick,5);
  const ref = lockedPass({THREE,size},params), pass = create({THREE},params);
  try {
    for (const patch of [state, {ca:0.04,caBase:0.01,kick:3,fringe:1,lens:{ring:{strength:0.2}}},
      {ca:0.02,kick:0.4,ring:{x:0.25,radius:0.1}}, {caBase:0.005,lens:{kick:1.1}}]) {
      pass.setState(patch);
      ref.setState(patch);
      const u = ref.object.material.uniforms;
      assert.equal(pass.uniforms.caBase.value,u.uCaBase.value);
      assert.equal(pass.uniforms.kick.value,u.uKick.value);
      assert.equal(pass.uniforms.fringe.value,u.uFringe.value);
    }
    ref.setState(state);
    const u = ref.object.material.uniforms, flat = {...state, caBase:state.ca, kick:state.lens.kick, fringe:state.lens.fringe,
      ring:u.uRing.value.toArray(), ringShape:u.uRingS.value.toArray(), grain:0};
    const actual = evaluateGrade({color:image},{...state,grain:0},size);
    assert.deepEqual(actual,lockedGrade({color:image},flat,size));
    assert.ok(maxError(actual,lockedGrade({color:image},{...flat,kick:0},size)) > 1);
    assert.ok(maxError(lockedGrade({color:image},flat,size),lockedGrade({color:image},{...flat,ring:[0,0,0,0]},size)) > 1);
    for (const patch of [{ca:NaN},{lens:{fringe:Infinity}},{lens:{ring:{angleDeg:NaN}}}]) {
      assert.throws(() => pass.setState(patch),RangeError);
    }
    assert.equal(pass.uniforms.caBase.value,0.005);
  } finally { pass.dispose(); ref.dispose(); }
});

test('accumulated post-state values follow event output bounds across consecutive frames', () => {
  const pass = create({THREE});
  try {
    for (const gain of [20,-20]) {
      const {postState:state} = evaluateTracks({fps:50},{events:[
        {kind:'pulse',at:0,attack:0,flash:gain,shake:gain,kick:gain,white:gain,exposure:gain,god:gain,bloom:gain,ao:gain},
        {kind:'window',at:0,attack:0,shaft:gain},
        {kind:'ring',at:0,attack:0,center:[-70000,70000],radius0:70000,widthMin:70000,squash:70000,strength:70000},
      ]},0);
      assert.equal(state.lens.ring.radius,70000);
      pass.setState(state);
      pass.setState({fade:0.75});
      const u = pass.uniforms;
      assert.deepEqual([u.flash.value,u.shake.value,u.kick.value],[gain,gain,gain]);
      assert.deepEqual([u.exposure.value,u.god.value,u.bloom.value],
        [Math.max(0,1+5*gain),Math.max(0,0.55+gain),gain > 0 ? 1 : 0]);
      const {kick,fringe} = state.lens;
      const flat = {...state,caBase:state.ca,kick,fringe,ring:[-70000,70000,70000,70000],ringShape:[70000,1,0,70000]};
      assert.deepEqual(evaluateGrade({color:image},state,size),lockedGrade({color:image},flat,size));
    }
    assert.throws(() => create({THREE},{kick:5}),RangeError);
  } finally { pass.dispose(); }
});

test('clamps finite HDR texels and zeros nonfinite channels before filtering all grade layers', () => {
  const dirty = Float32Array.of(1e20,NaN,0.25,1, -1e20,0.5,Infinity,1, 0.75,-Infinity,1,1);
  const clean = Float32Array.of(65504,0,0.25,1, -65504,0.5,0,1, 0.75,0,1,1);
  const original = dirty.slice(), options = {...params,exposure:0.00001,bloom:0.25,god:0.7,flash:0.1,shaftColor:[1,0.5,0.25]};
  for (const key of ['color','bloom','god','shaft']) {
    const inputs = {color:clean, [key]:{width:3,height:1,channels:4,data:dirty}};
    const expected = lockedGrade({...inputs,[key]:clean},options,[3,1]);
    assert.deepEqual(evaluateGrade(inputs,options,[3,1]),expected);
  }
  assert.deepEqual(dirty,original);
});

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

test('dither modes use fractional time at negative and integer timestamps', async t => {
  async function check(grade) {
    for (const ditherMode of ['none','triangular','hash']) {
      const at = time => grade({ditherMode,time,grain:0.018});
      // These times and their phases are exactly representable in the WGSL f32 uniform.
      const zero = await at(0), fraction = await at(0.75);
      assert.deepEqual(await at(-0.25),fraction);
      assert.deepEqual(await at(-1),zero);
      assert.deepEqual(await at(47),zero);
      assert.equal(maxError(zero,fraction)>0,ditherMode!=='none');
    }
  }
  await check(p => evaluateGrade({color:image},p,size));
  await t.test('WGSL readback', t => withGpu(t,async renderer => {
    const pass = create({THREE}), src = texture(image,width,height), dst = hdrTarget(THREE,width,height);
    try {
      await check(p => {
        pass.setState(p);
        pass.render(renderer,src,dst);
        return read(renderer,dst);
      });
    } finally { pass.dispose(); src.dispose(); dst.dispose(); }
  }));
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
    {highlightTint:[0,NaN,0]},{shadowTint:[0,1]},{ringShape:[0,1,0,1]},{kick:null},{lens:{fringe:1.1}},
    {exposure:-1},{god:-1},{bloom:2},{fade:-1},{ao:2},{shaft:-1},{white:NaN},{flash:-Infinity},{shake:NaN},
    {lens:{ring:{x:Infinity}}},{lens:{ring:{radius:-1}}},{lens:{ring:{strength:-1}}},{lens:{ring:{width:0}}}]) {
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
  assert.throws(() => evaluateGrade({color:Float32Array.of(1,2)},params,[1,1]));
  assert.throws(() => evaluateGrade({color:{width:1,height:1,channels:4,data:Float32Array.of(1)}},params,[1,1]));
  assert.throws(() => pass.setLayers({shaft:2}),/texture/);
  const {renderer,shaders} = buildRenderer(), dst = hdrTarget(THREE,width,height), src = texture(image,width,height);
  pass.setState({time:46.6});
  assert.equal(u.time.value,46.6);
  u.time.setName('ditherTime');
  pass.render(renderer,src,dst);
  assert.match(shaders[0],/textureLoad/);
  assert.match(shaders[0],/smoothstep\(/);
  assert.match(shaders[0],/fract\(\s*object\.ditherTime\s*\)/);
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
  const dirty = image.slice();
  dirty.set([1e20,NaN,0.25,1,-1e20,-Infinity,Infinity,1]);
  const dirtyTexture = texture(dirty,width,height);
  try {
    const check = async (p,source = src) => {
      pass.render(renderer,source,dst);
      const actual = (await read(renderer,dst)).map(v => Math.round(v*255));
      assert.ok(maxError(actual,evaluateGrade(inputs,p,size)) <= 1);
      return actual;
    };
    const initial = await check(params);
    const updated = {...params,exposure:0.8,kick:1.2,fringe:0.8,ring:[0.25,0.7,0.15,0.1],ringShape:[1.8,0.8,0.6,0.1],
      flash:0.7,bloom:0.25,shaftColor:[0.3,0.1,0.01],grain:0.018,ditherMode:'triangular',time:46.6};
    const {caBase,kick,fringe,ring,ringShape,...grade} = updated;
    pass.setState({...grade, ca:caBase, lens:{kick,fringe,ring:{
      x:ring[0],y:ring[1],radius:ring[2],strength:ring[3],squash:ringShape[0],
      angleDeg:Math.atan2(ringShape[2],ringShape[1])*180/Math.PI,width:ringShape[3],
    }}});
    pass.setLayers({bloom:extra,god:extra,shaft:extra});
    Object.assign(inputs,{bloom:aux,god:aux,shaft:aux});
    const active = await check(updated);
    assert.ok(maxError(initial,active) > 15);
    inputs.color = dirty;
    inputs.bloom = dirty;
    pass.setLayers({bloom:dirtyTexture,god:extra,shaft:extra});
    await check(updated,dirtyTexture);
    pass.setState({fade:0});
    const black = await check({...updated,fade:0},dirtyTexture);
    assert.ok(black.every((v,i) => v === (i%4 === 3 ? 255 : 0)));
  } finally { pass.dispose(); src.dispose(); extra.dispose(); dirtyTexture.dispose(); dst.dispose(); }
}));
