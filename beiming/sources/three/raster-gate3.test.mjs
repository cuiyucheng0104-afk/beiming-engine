import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRenderer, read, THREE } from '../../cards/_raster/post/hdr-chain/fixture.mjs';
import { watchDisposal } from '../../cards/_raster/raster-test-utils.mjs';
import { createRasterPipeline, stages } from './fire-breath/raster-pipeline.mjs';
import { samplePostState } from './fire-breath/pipeline.js';
import { createWeather } from './fire-breath/post-weather.js';
import { evaluateRasterGate, REQUIRED_NEGATIVE_CONTROLS } from '../../verify/raster-gate.mjs';
import config from '../../verify/raster-gate.json' with { type: 'json' };
import { probeOffscreenGpu } from '../../host/offscreen/host.mjs';
import { applyAO } from '../../cards/post/ao/three.js';
import { volumetricCPU } from '../../cards/post/volumetric/three.js';
import { bloomReference } from '../../cards/post/bloom/three.js';
import { evaluate as gradeReference } from '../../cards/post/grade-cl/comp.mjs';
import { evaluate as evaluateFire } from '../../cards/particle/fx-breath/index.mjs';
import { evaluateBreathPixel } from '../../cards/_raster/particle/fx-breath/raster.mjs';
import { computeMinPxClamp } from '../../cards/_raster/particle/minpx/raster.mjs';
import { blendPremultStep } from '../../cards/_raster/particle/premult/raster.mjs';
import { f16Fallback } from '../../cards/_raster/post/bloom/raster.mjs';
import { evaluateLensFx } from '../../cards/_raster/post/lens-fx/raster.mjs';
import { evaluateHeightFog } from '../../cards/atmosphere/height-fog/three.js';
import { evaluatePxLod, tslPxLodWeight } from '../../cards/_raster/shading/px-lod/raster.mjs';
import { evaluateThinLine, tslThinLineClamp } from '../../cards/_raster/shading/thin-line/raster.mjs';
import { partitionEmitters } from '../../cards/_raster/lighting/emit-pool/raster.mjs';
import { accumulateLinear } from '../../cards/_raster/mechanism/blur-subframe/raster.mjs';

const T = THREE.TSL, half = Math.f16round ?? f16Fallback;
const width = 128, height = 64, size = [width, height], frames = [2796, 2838, 2856];
const controls = REQUIRED_NEGATIVE_CONTROLS.gate3;
const spec = { count: 42, mouth: [-7, 0, -14], direction: [1, 0.045, 0.01],
  speedMps: 24, reach: 1.15, beamLengthM: 17, roar: 1.05, seed: 11, softnessM: 3 };
const params = {
  breath: spec, ao: { radius: 3, bias: 0.02 }, grade: { ditherMode: 'triangular' },
  // Register a hit inside the shot: the historical 42-second kick has decayed at shot-in.
  postState: { events: [
    { kind: 'hit', at: 47.25, kick: 1.35, amp: 0.8 },
    { kind: 'ring', at: 47.25, center: [0.31, 0.55], strength: 0.14, squash: 1.4, angleDeg: 28 },
    { kind: 'pulse', at: 47.25, attack: 0.02, release: 0.22, bloom: 0.08, flash: 0.2 },
  ] },
};
const switchFor = id => id === 'zero-depth-texture' ? { zeroDepth: true } :
  { disableCards: [stages.find(stage => 'ablate-' + stage.replaceAll('.', '-') === id)] };

function flip(data, w, h, stride) {
  const out = new data.constructor(data.length);
  for (let y = 0; y < h; y++) out.set(data.subarray(y*w*stride, (y+1)*w*stride), (h-1-y)*w*stride);
  return out;
}

const sky = [0.125, 0.25, 0.5], stone = [0.27, 0.28, 0.32], scales = [0.39, 0.15, 0.075];
// Pixel-edge bounds of camera-facing opaque surfaces, far to near. The steps on the
// canyon floor put AO contacts and partially intersecting billboards in the same image.
const surfaces = [
  [0, 20, 128, 64, 16, stone], [0, 32, 72, 64, 15.2, stone], [72, 40, 128, 64, 15, stone],
  [0, 36, 16, 48, 12, scales], [8, 28, 24, 44, 12, scales], [16, 24, 32, 36, 12, scales],
  [24, 20, 36, 32, 12, scales], [28, 24, 40, 28, 12, scales], [24, 16, 28, 20, 12, scales],
];
const emitters = [
  { position: spec.mouth, color: [1, 0.4, 0.1], intensity: 1.5, distance: 25 },
  { position: [0, 0, -14], color: [1, 0.6, 0.2], intensity: 0.5, distance: 25 },
];
const camera = () => {
  const c = new THREE.PerspectiveCamera(54, width / height, 0.5, 160);
  c.coordinateSystem = THREE.WebGPUCoordinateSystem;
  c.updateProjectionMatrix();
  c.updateMatrixWorld();
  return c;
};

function fixture() {
  const cam = camera(), scene = new THREE.Scene(), geometry = new THREE.PlaneGeometry(1, 1);
  const pxK = 2 / (height * cam.projectionMatrix.elements[5]);
  const [light] = partitionEmitters(emitters);
  const material = rgb => {
    const z = T.positionView.z.negate();
    const lod = tslPxLodWeight(T, { worldSize: 0.7, viewDepth: z, pxK, fadeStartPx: 1, fadeEndPx: 4 });
    const { coverage } = tslThinLineClamp(T, { worldWidth: 0.15, viewDepth: z, minPx: 1.25, pxK });
    const stripe = T.screenCoordinate.x.floor().mod(8).lessThan(2);
    const detail = T.select(stripe, lod.mul(coverage), 0);
    const dx = T.positionWorld.sub(T.vec3(...light.position));
    const pool = T.vec3(...light.color).mul(light.intensity).div(dx.dot(dx).add(1));
    return new THREE.MeshBasicNodeMaterial({ fragmentNode: T.vec4(T.vec3(...rgb).add(detail.mul(0.2)).add(pool), 1),
      fog: true, toneMapped: false });
  };
  const ground = material(stone), dragon = material(scales);
  scene.background = new THREE.Color(...sky);
  for (const [x0,y0,x1,y1,z,rgb] of surfaces) {
    const mesh = new THREE.Mesh(geometry, rgb === stone ? ground : dragon), unit = z * pxK;
    mesh.position.set(((x0+x1-width)/2)*unit, ((height-y0-y1)/2)*unit, -z);
    mesh.scale.set((x1-x0)*unit, (y1-y0)*unit, 1);
    scene.add(mesh);
  }
  const weather = createWeather(THREE, { scene, railPoint: (i, t, d) => [8*i+0.5*Math.sin(t), 0, -d] });
  function at(frame) {
    const state = weather.frame(null, width, frame / 60);
    state.clouds.texture.flipY = true; // The locked tile's first row is its southern edge.
    return { scene, camera: cam, frame, weather: state };
  }
  return { at, dispose() { geometry.dispose(); ground.dispose(); dragon.dispose(); weather.dispose(); scene.clear(); } };
}

function opaqueReference(cam) {
  const depth = new Float32Array(width*height), color = new Float32Array(width*height*4);
  const p = { fovYDeg: cam.fov, viewportHeight: height };
  const pxK = 2 / (height * cam.projectionMatrix.elements[5]);
  // Independent analytic screen coverage and inverse projection of the rectangles.
  const center = [-5.25, 0, -14], light = [1, 0.45, 0.125];
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const i = y*width+x;
    depth[i] = cam.far;
    let rgb = sky;
    for (const [x0,y0,x1,y1,z,tint] of surfaces) {
      if (x<x0 || x>=x1 || y<y0 || y>=y1 || z>depth[i]) continue;
      depth[i] = z;
      const wp = [(x+0.5-width/2)*z*pxK, (height/2-y-0.5)*z*pxK, -z];
      const lod = evaluatePxLod(0.7,z,{...p,fadeStartPx:1,fadeEndPx:4}).weight;
      const line = evaluateThinLine(0.15,z,{...p,minPx:1.25}).coverage;
      const dist2 = wp.reduce((sum,v,c) => sum + (v-center[c])**2, 0);
      rgb = evaluateHeightFog(tint.map((v,c) => v+(x%8<2 ? 0.2*lod*line : 0)+2*light[c]/(1+dist2)), wp, [0,0,0]).color;
    }
    color.set([...rgb.map(half),1],4*i);
  }
  return { depth, color };
}

function overlayReference(base, meters, cam, frame, hard = false) {
  const out = base.slice(), proj = cam.projectionMatrix.elements;
  const {particles} = evaluateFire({fps:60,size,camera:{matrixWorldInverse:cam.matrixWorldInverse.elements,projectionMatrix:proj}}, {spec},frame);
  for (const p of particles) {
    const [x,y,z] = p.world.map(Math.fround), distance = -z;
    if (distance < cam.near || distance > cam.far) continue;
    const cx = (1+x*proj[0]/distance)*width/2, cy = (1-y*proj[5]/distance)*height/2;
    const footprint = computeMinPxClamp({worldSize:p.sizeM,depth:distance,camera:cam,viewportHeight:height});
    const radius = Math.max(1,footprint.clampedPx)/2;
    for (let j=Math.max(0,Math.floor(cy-radius)); j<Math.min(height,cy+radius); j++) {
      for (let k=Math.max(0,Math.floor(cx-radius)); k<Math.min(width,cx+radius); k++) {
        const i = j*width+k, d = meters[i];
        if (hard && d<distance) continue;
        const src = evaluateBreathPixel({offsetPx:[k+0.5-cx,j+0.5-cy],worldSize:p.sizeM,depth:distance,weight:p.weight,
          life:p.lifeNorm,pxK:footprint.pxK,camera:cam,softnessM:spec.softnessM,reversedDepth:false,
          deviceDepth:hard ? null : cam.far*(1-cam.near/d)/(cam.far-cam.near)});
        out.set(blendPremultStep([...out.subarray(4*i,4*i+4)],src).map(half),4*i);
      }
    }
  }
  return out;
}

// Replay the raster volume card's bilateral resolve. The locked display compositor
// consumes the low-resolution shaft separately and uses its own four optical taps.
function bilateralBeauty(meters, shaft, hdrFx, glow, light, st) {
  const w = width/4, h = height/4;
  const index = (x,y) => Math.max(0,Math.min(h-1,y))*w + Math.max(0,Math.min(w-1,x));
  const guide = shaft.map((_,i) => {
    const x = (i%w)*4+2, y = Math.floor(i/w)*4+2;
    return Math.max(...[-1,1].flatMap(dy=>[-1,1].map(dx=>meters[(y+dy)*width+x+dx])));
  });
  const out = hdrFx.slice();
  for (let i=0; i<meters.length; i++) {
    const x = ((i%width)+0.5)/4-0.5, y = (Math.floor(i/width)+0.5)/4-0.5;
    let sum = 0, total = 0;
    for (const j of [Math.floor(y),Math.floor(y)+1]) for (const k of [Math.floor(x),Math.floor(x)+1]) {
      const n = index(k,j), wgt = (1-Math.abs(x-k))*(1-Math.abs(y-j));
      if (Math.abs(guide[n]-meters[i])>meters[i]*0.035+1e-5) continue;
      sum += wgt*shaft[n]; total += wgt;
    }
    for (let c=0; c<3; c++) {
      const k = 4*i+c, b = half(glow[k]);
      const base = half(hdrFx[k]*(1-st.bloom)+b*st.bloom);
      const lit = half(Math.max(0,base+sum/Math.max(1e-10,total)*light[c]*hdrFx[4*i+3]));
      out[k] = half(lit+0.25*st.flash*b);
    }
  }
  return out;
}

function reference({frame, camera:cam, weather}, opaque, control) {
  const st = samplePostState(frame,0,params);
  const zero = control === 'zero-depth-texture';
  const meters = zero ? new Float32Array(width*height).fill(cam.near) : opaque.depth;
  const depth = flip(meters,width,height,1);
  const hdrScene = accumulateLinear([opaque.color]); // Shot shutter has one scene-linear sample.
  const layers = applyAO({width,height,camera:cam,depth,color:flip(hdrScene,width,height,4),...params.ao,
    strength:control === 'ablate-post-ao' ? 0 : st.ao});
  const ao = flip(layers.filtered,width/2,height/2,2).filter((_,i) => i%2===0);
  const hdrAo = flip(layers.color,width,height,4).map(half);
  // The GPU compose excludes sky even where the bilinear visibility footprint touches geometry.
  for (let i=0; i<meters.length; i++) if (meters[i]===cam.far) hdrAo.set(hdrScene.subarray(i*4,i*4+4),i*4);
  const hdrFx = overlayReference(hdrAo,meters,cam,frame,control === 'ablate-particle-soft');
  const pyramid = bloomReference({width,height,color:hdrFx},{intensity:1}), bloom = pyramid.up[0];
  if (control === 'ablate-post-bloom') st.bloom = st.flash = 0;
  if (control === 'ablate-post-lens-fx') {
    st.ca += Math.min(st.shake*0.02,0.01);
    st.shake = 0;
    st.lens = {kick:0,fringe:0,ring:{x:0.5,y:0.5,radius:0,strength:0,squash:1,angleDeg:0,width:0.05}};
  }
  const ungraded = control === 'ablate-post-grade-cl';
  const base = ungraded ? evaluateLensFx(hdrFx,width,height,{...st,caBase:0}).map((v,i) =>
    i%4===3 ? v : half(v)*(1-st.bloom)+pyramid.color[i]*st.bloom) : hdrFx;
  const lightColor = weather.lightColor.map(v => v*st.shaft);
  const clouds = {...weather.clouds,...weather.clouds.texture.image};
  const volume = volumetricCPU({width,height,depth:zero ? depth.fill(cam.far) : depth,color:flip(base,width,height,4),lightColor,clouds,shadow:null,
    cameraWorld:cam.matrixWorld.elements,inverseFocal:[1/cam.projectionMatrix.elements[0],1/cam.projectionMatrix.elements[5]],
    skyDepth:cam.near*cam.far/(cam.near+0.00001*(cam.far-cam.near))},{enabled:control !== 'ablate-post-volumetric'});
  const shaft = flip(volume.shaft,width/4,height/4,1);
  const ring = st.lens.ring, angle = ring.angleDeg*Math.PI/180;
  const finalSrgb = ungraded ? Uint8ClampedArray.from(flip(volume.color,width,height,4),(v,i) => {
    if (i%4===3) return v*255;
    const c = v+0.25*st.flash*pyramid.color[i];
    return (c<=0.0031308 ? 12.92*c : 1.055*c**(1/2.4)-0.055)*255;
  }) : gradeReference({color:hdrFx,bloom,shaft:{data:shaft,width:width/4,height:height/4}},
    {...params.grade,...st,time:frame/60,caBase:st.ca,exposure:st.exposure*1.06,shaftColor:lightColor,
      kick:st.lens.kick,fringe:st.lens.fringe,ring:[ring.x,ring.y,ring.radius,ring.strength],
      ringShape:[ring.squash,Math.cos(angle),Math.sin(angle),ring.width]},size);
  const beauty = !control && bilateralBeauty(meters,shaft,hdrFx,pyramid.color,lightColor,st);
  return {frame,ao,shaft,hdrScene,hdrAo,hdrFx,finalSrgb,beauty};
}

const luma = (a,i) => 0.2126*a[i]+0.7152*a[i+1]+0.0722*a[i+2];
function features({hdrAo,hdrFx,finalSrgb}) {
  const mask = [], warm = [];
  let peak = 0, mass = 0, cx = 0, cy = 0;
  for (let i=0; i<hdrFx.length; i+=4) {
    const x = (i/4)%width+0.5, y = Math.floor(i/4/width)+0.5;
    const gain = luma(hdrFx,i)-luma(hdrAo,i);
    if (gain >= 0.15 && hdrFx[i]-hdrFx[i+2] >= 0.25) {
      mask.push({i,x,y,gain}); peak = Math.max(peak,gain);
      mass += gain; cx += x*gain; cy += y*gain;
    }
    const w = (finalSrgb[i]-finalSrgb[i+2])/255-0.1;
    if (w>0 && luma(finalSrgb,i)>255*0.18) warm.push([x,y,w*luma(finalSrgb,i)]);
  }
  if (!mass) return {mask,peakX:0,peakY:0,length:0,radius:0};
  cx /= mass; cy /= mass;
  let xx = 0, xy = 0, yy = 0, px = 0, py = 0, core = 0;
  for (const {x,y,gain} of mask) {
    xx += gain*(x-cx)**2; xy += gain*(x-cx)*(y-cy); yy += gain*(y-cy)**2;
    if (gain >= peak/4) { px += x*gain; py += y*gain; core += gain; }
  }
  const angle = 0.5*Math.atan2(2*xy,xx-yy), u = Math.cos(angle), v = Math.sin(angle);
  const span = mask.map(p => p.x*u+p.y*v);
  let weight = 0, moment = 0;
  for (const [x,y,w] of warm) { weight += w; moment += w*((y-cy)*u-(x-cx)*v)**2; }
  return {mask,peakX:px/core,peakY:py/core,length:Math.max(...span)-Math.min(...span),radius:weight ? Math.sqrt(moment/weight) : 0};
}
function error(actual,expected,relative = false) {
  assert.equal(actual.length,expected.length);
  let sum = 0, norm = 0;
  for (let i=0; i<actual.length; i++) { sum += (actual[i]-expected[i])**2; norm += expected[i]**2; }
  return Math.sqrt(sum/(relative ? norm : actual.length));
}
function compare(actual,expected) {
  const rows = [], semantic = {peakPositionRelError:0,plumeLengthRelError:0,bloomRadiusRelError:0,fireVigorRelError:0};
  const rel = (v,ref) => { assert.ok(ref>0); return Math.abs(v-ref)/ref; };
  let previous;
  for (let n=0; n<frames.length; n++) {
    const a = actual[n], b = expected[n], fa = features(a), fb = features(b);
    let sum = 0, different = 0;
    assert.equal(a.finalSrgb.length,width*height*4);
    for (let i=0; i<a.finalSrgb.length; i+=4) {
      let max = 0;
      for (let c=0; c<3; c++) {
        const d = a.finalSrgb[i+c]-b.finalSrgb[i+c];
        sum += d*d; max = Math.max(max,Math.abs(d));
      }
      if (max>=5) different++;
    }
    const rmse = Math.sqrt(sum/(width*height*3))/255;
    // The locked schema accepts finite PSNR only. An exact byte match is above 100 dB.
    rows.push({frame:a.frame,rmse,psnrDb:rmse ? -20*Math.log10(rmse) : 100,diffGe5Pct:100*different/(width*height),
      aoRmse:error(a.ao,b.ao),shaftRmse:error(a.shaft,b.shaft),hdrSceneRelError:error(a.hdrScene,b.hdrScene,true),
      hdrFxRelError:error(a.hdrFx,b.hdrFx,true)});
    semantic.peakPositionRelError = Math.max(semantic.peakPositionRelError,Math.hypot((fa.peakX-fb.peakX)/width,(fa.peakY-fb.peakY)/height));
    semantic.plumeLengthRelError = Math.max(semantic.plumeLengthRelError,rel(fa.length,fb.length));
    semantic.bloomRadiusRelError = Math.max(semantic.bloomRadiusRelError,rel(fa.radius,fb.radius));
    if (previous) {
      const mask = new Set([...previous.mask,...fb.mask.map(p=>p.i)]);
      for (const channel of ['hdrFx','finalSrgb']) {
        let motion = 0, refMotion = 0;
        for (const i of mask) {
          motion += Math.abs(luma(a[channel],i)-luma(actual[n-1][channel],i));
          refMotion += Math.abs(luma(b[channel],i)-luma(expected[n-1][channel],i));
        }
        semantic.fireVigorRelError = Math.max(semantic.fireVigorRelError,rel(motion,refMotion));
      }
    }
    previous = {mask:fb.mask.map(p=>p.i)};
  }
  return {stages:[...stages],frames:rows,semantic};
}

function verify(positive,negativeControls) {
  const result = evaluateRasterGate('gate3',{...positive,negativeControls});
  assert.equal(result.pass,true,result.failures.join('\n'));
  for (const id of controls) {
    assert.equal(result.negativeControls.results[id].caught,true,id);
    const swapped = evaluateRasterGate('gate3',{...negativeControls[id],negativeControls});
    assert.equal(swapped.coverageOk,true);
    assert.equal(swapped.pass,false,id);
    assert.ok(swapped.checks.some(c=>c.validInput && !c.pass),id);
  }
  return result;
}

test('locked CPU images exercise all seven controls and the formal submission contract', () => {
  const f = fixture();
  try {
    assert.deepEqual(stages,config.gates.gate3.targets.stages);
    const inputs = frames.map(f.at), opaque = opaqueReference(inputs[0].camera);
    const ref = inputs.map(s=>reference(s,opaque));
    assert.ok(ref[0].ao.some(x=>x<0.9));
    assert.ok(ref[0].shaft.some(x=>Math.abs(x)>0.01));
    const negative = Object.fromEntries(controls.map(id=>[id,compare(inputs.map(s=>reference(s,opaque,id)),ref)]));
    verify(compare(ref,ref),negative);
  } finally { f.dispose(); }
});

test('r187 builds the full pass graph and each ablation without an adapter; restores and releases owned targets', () => {
  const f = fixture(), state = f.at(frames[1]), st = samplePostState(state.frame,0,params);
  try {
    for (const id of [null,...controls]) {
      const { renderer:r, shaders } = buildRenderer(), draw = r.render;
      const host = new THREE.RenderTarget(2,2), mrt = T.mrt({output:T.output});
      const draws = [];
      const build = r.backend.createNodeBuilder.bind(r.backend);
      let builder;
      r.backend.createNodeBuilder = (...args) => (builder = build(...args));
      r.setRenderTarget(host); r.setMRT(mrt);
      r.render = (object,cam) => {
        if (object.isScene) object.updateMatrixWorld(true);
        object.traverse(o => {
          if (!o.isMesh) return;
          if (o.name==='fx.breath.points') o.onBeforeRender(r,object,cam);
          draw(o,cam);
          const values = builder.uniforms.fragment.filter(u=>u.type==='float').map(u=>u.value);
          draws.push({target:r.getRenderTarget(),mesh:o,shader:shaders.at(-1),values});
        });
      };
      const pipeline = createRasterPipeline({THREE,width,height,renderer:r,params:{...params,...(id && switchFor(id))}});
      try {
        const p = pipeline.render(state);
        assert.match(draws[0].shader,/smoothstep\(/);
        const destinations = [...new Set(draws.map(d=>d.target))];
        assert.deepEqual(destinations.slice(0,8),[p.hdrScene,p.depth,p.deviceZ,p.aoRaw,p.aoX,p.ao,p.hdrAo,p.hdrFx]);
        assert.deepEqual(p.bloomDown.map(rt=>rt.width),[64,32,16,8]);
        for (const rt of [...p.bloomDown,...p.bloomUp,p.shaft,p.beauty]) assert.ok(destinations.includes(rt));
        assert.equal(destinations.at(-1),p.finalSrgb);
        assert.deepEqual([p.ao.width,p.ao.height,p.shaft.width,p.shaft.height],[64,32,32,16]);
        assert.deepEqual([p.hdrScene.texture.type,p.hdrScene.depthTexture.type,p.depth.texture.type,p.finalSrgb.texture.type],
          [THREE.HalfFloatType,THREE.FloatType,THREE.FloatType,THREE.UnsignedByteType]);
        const plume = draws.find(d=>d.mesh.name==='fx.breath.points');
        assert.equal(plume.target,p.hdrFx);
        assert.equal(plume.mesh.material.uniforms.tDepth.value,id==='ablate-particle-soft' ? null : p.deviceZ.texture);
        assert.equal(plume.target.depthTexture,null);
        assert.match(plume.shader,/textureLoad/);
        const metric = draws.find(d=>d.target===p.depth);
        assert.equal(metric.shader.includes('texture_depth_2d'),id!=='zero-depth-texture');
        assert.equal(draws.find(d=>d.target===p.hdrAo).values.includes(st.ao), id!=='ablate-post-ao');
        assert.equal(draws.find(d=>d.mesh.name==='linear-beauty').values.includes(st.bloom), id!=='ablate-post-bloom');
        assert.equal(draws.find(d=>d.target===p.shaft).shader.includes('for ('), id!=='ablate-post-volumetric');
        const optics = draws.find(d=>d.mesh.name===(id==='ablate-post-grade-cl' ? 'post.lens-fx' : 'post.grade-cl'));
        assert.equal(optics.values.includes(st.lens.kick), id!=='ablate-post-lens-fx');
        assert.equal(draws.at(-1).mesh.name==='post.grade-cl', id!=='ablate-post-grade-cl');
        assert.equal(r.getRenderTarget(),host);
        assert.equal(r.getMRT(),mrt);
        const post = draws.filter(d=>d.mesh.isQuadMesh);
        const released = watchDisposal([...destinations,...new Set(post.map(d=>d.mesh.material)),plume.mesh.material,plume.mesh.geometry]);
        const fog = state.scene.fogNode, autoClear = r.autoClear;
        r.render = () => { if (r.getRenderTarget()===p.hdrFx) throw new Error('interrupted FX'); };
        assert.throws(()=>pipeline.render(state),/interrupted FX/);
        assert.equal(r.getRenderTarget(),host); assert.equal(r.getMRT(),mrt);
        assert.equal(state.scene.fogNode,fog); assert.equal(r.autoClear,autoClear);
        pipeline.dispose(); pipeline.dispose(); released();
        assert.throws(()=>pipeline.render(state),/disposed/);
      } finally { pipeline.dispose(); host.dispose(); }
    }
  } finally { f.dispose(); }
});

async function capture(r,pipeline,input) {
  const targets = pipeline.render(input), result = {frame:input.frame};
  for (const name of ['ao','shaft','hdrScene','hdrAo','hdrFx','finalSrgb','depth','deviceZ','beauty']) {
    const pixels = await read(r,targets[name]);
    result[name] = name==='ao' || name==='shaft' ? pixels.filter((_,i)=>i%4===0) : pixels;
  }
  return result;
}

async function withDevice(adapter,depthModes,run) {
  const device = await adapter.requestDevice();
  const saved = Object.getOwnPropertyDescriptor(globalThis,'self');
  try {
    globalThis.self = {requestAnimationFrame:()=>0,cancelAnimationFrame(){}};
    const canvas = {width,height,style:{},addEventListener(){},removeEventListener(){},getContext:()=>null};
    for (const reversedDepthBuffer of depthModes) {
      const renderer = new THREE.WebGPURenderer({device,canvas,antialias:false,reversedDepthBuffer});
      try {
        await renderer.init();
        assert.ok(renderer.backend.isWebGPUBackend);
        device.pushErrorScope('validation');
        try { await run(renderer,device,reversedDepthBuffer); }
        finally { assert.equal((await device.popErrorScope())?.message ?? null,null); }
      } finally { await renderer.dispose(); }
    }
  } finally {
    device.destroy();
    if (saved) Object.defineProperty(globalThis,'self',saved);
    else delete globalThis.self;
  }
}

test('Dawn null backend validates WGSL and attachment layouts without a hardware adapter', async () => {
  const {create,globals} = await import('webgpu');
  Object.assign(globalThis,globals);
  const gpu = create(['backend=null']), adapter = await gpu.requestAdapter();
  const saved = Object.getOwnPropertyDescriptor(globalThis.navigator,'gpu'), f = fixture();
  try {
    Object.defineProperty(globalThis.navigator,'gpu',{value:gpu,configurable:true});
    await withDevice(adapter,[false,true],async (renderer,device) => {
      const input = f.at(frames[1]);
      for (const id of [null,...controls]) {
        const pipeline = createRasterPipeline({THREE,width,height,device,renderer,params:{...params,...(id && switchFor(id))}});
        try {
          pipeline.render(input);
          await device.queue.onSubmittedWorkDone();
        } finally { pipeline.dispose(); }
      }
      const shot = createRasterPipeline({THREE,width,height,device,renderer});
      try {
        shot.render({...input,weather:undefined});
        await device.queue.onSubmittedWorkDone();
      } finally { shot.dispose(); }
    });
  } finally {
    f.dispose();
    if (saved) Object.defineProperty(globalThis.navigator,'gpu',saved);
    else delete globalThis.navigator.gpu;
  }
});

test('Dawn readbacks meet every Gate 3 bound and reject every ablated submission', async t => {
  const probe = await probeOffscreenGpu();
  if (!probe.available) {
    assert.equal(probe.reason,'Dawn 未找到可用的 WebGPU 适配器');
    return t.skip(probe.reason);
  }
  const f = fixture();
  try {
    await withDevice(probe.adapter,[false,true],async (renderer,device,reversedDepthBuffer) => {
      const inputs = frames.map(f.at), opaque = opaqueReference(inputs[0].camera);
      const ref = inputs.map(s=>reference(s,opaque)), negative = {};
      let positive;
      for (const id of [null,...controls]) {
        const pipeline = createRasterPipeline({THREE,width,height,device,renderer,params:{...params,...(id && switchFor(id))}});
        try {
          const images = [];
          for (const [n,input] of inputs.entries()) {
            const image = await capture(renderer,pipeline,input);
            if (id==='zero-depth-texture') {
              assert.ok(image.depth.every(x=>x===0) && image.deviceZ.every(x=>x===0));
            } else if (!id) {
              assert.ok(error(image.beauty,ref[n].beauty,true) <= config.gates.gate3.thresholds.intermediate.hdrFxRelErrorMax,
                'linear beauty with bilateral shaft');
              for (let i=0; i<opaque.depth.length; i++) {
                const z = opaque.depth[i], cam = input.camera;
                const d = cam.far*(1-cam.near/z)/(cam.far-cam.near);
                assert.ok(Math.abs(image.depth[4*i]-z) < 0.0002);
                assert.ok(Math.abs(image.deviceZ[i]-(reversedDepthBuffer ? 1-d : d)) < 1e-6);
                assert.equal(image.depth[4*i+1],image.deviceZ[i]);
                assert.equal(image.depth[4*i+3],Number(z<cam.far));
              }
            }
            images.push(image);
          }
          const sample = compare(images,ref);
          if (id) negative[id] = sample;
          else positive = sample;
        } finally { pipeline.dispose(); }
      }
      const result = verify(positive,negative);
      t.diagnostic(JSON.stringify({reversedDepthBuffer,metrics:Object.fromEntries(result.checks.map(c=>[c.metric,c.value])),
        controls:Object.fromEntries(controls.map(id=>[id,{
          caught:result.negativeControls.results[id].caught,
          psnrDb:Math.min(...negative[id].frames.map(row=>row.psnrDb)),
          rmse:Math.max(...negative[id].frames.map(row=>row.rmse)),
          diffGe5Pct:Math.max(...negative[id].frames.map(row=>row.diffGe5Pct)),
        }]))}));
    });
  } finally { f.dispose(); }
});
