import * as WebGPU from 'three-webgpu/webgpu';
import { create as hdrChain, fullscreen, hdrTarget } from '../../../cards/_raster/post/hdr-chain/raster.mjs';
import { create as ambient, depthNodes, projection, withTarget } from '../../../cards/_raster/post/ao/raster.mjs';
import { create as bloomPyramid } from '../../../cards/_raster/post/bloom/raster.mjs';
import { create as volumetric } from '../../../cards/_raster/post/volumetric/raster.mjs';
import { create as grading } from '../../../cards/_raster/post/grade-cl/raster.mjs';
import { bilinear, create as lensFx } from '../../../cards/_raster/post/lens-fx/raster.mjs';
import { create as breath } from '../../../cards/_raster/particle/fx-breath/raster.mjs';
import { attachNodeHook } from '../../../cards/_raster/mechanism/three-patch/raster.mjs';
import { createHeightFogNode } from '../../../cards/_raster/atmosphere/height-fog/raster.mjs';
import { samplePostState } from './pipeline.js';
import { createWeather } from './post-weather.js';
import { railPoint } from './motion-flight.js';
import { sampleFrame } from './scene.js';

export const stages = Object.freeze([
  'post.ao', 'particle.soft', 'post.bloom', 'post.volumetric', 'post.grade-cl', 'post.lens-fx',
]);

// fx.breath owns the min-pixel footprint, depth fade and premultiplied blend. The hard
// variant retains opaque occlusion at the same billboard centre as the soft variant.
export function createRasterFireBreathPass(ctx, { spec, soft, deviceDepth, metricDepth }) {
  const { THREE } = ctx, T = THREE.TSL;
  const fx = breath({ ...ctx, depthTexture: soft ? deviceDepth : null }, { spec: spec ?? { count: 1100 } });
  const scene = new THREE.Scene();
  scene.add(fx.object);
  let hook, disposed = false;
  if (!soft) {
    const z = T.varying(T.modelViewMatrix.mul(T.vec4(T.attribute('aCenter', 'vec3'), 1)).z.negate());
    const opaque = T.texture(metricDepth).load(T.ivec2(T.screenCoordinate)).r;
    hook = attachNodeHook(fx.material, {
      id: 'opaque-depth-test', slot: 'fragmentNode',
      apply: previous => T.select(z.lessThanEqual(opaque), previous, T.vec4(0)),
    });
  }
  return {
    render(renderer, camera, frame, sub) {
      if (disposed) throw new Error('Fire breath disposed');
      if (spec) fx.apply(frame, sub);
      else {
        const fire = sampleFrame(frame, sub).particles.fire;
        const g = fx.points.geometry, a = g.attributes;
        g.instanceCount = fire.length;
        for (const [i, p] of fire.entries()) {
          a.aCenter.setXYZ(i, ...p.world);
          a.aSize.setX(i, p.sizeM);
          a.aWeight.setX(i, p.weight);
          a.aLife.setX(i, p.lifeNorm);
        }
        for (const attr of [a.aCenter, a.aSize, a.aWeight, a.aLife]) attr.needsUpdate = true;
      }
      renderer.render(scene, camera);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      hook?.detach();
      fx.dispose();
      scene.clear();
    },
  };
}

/**
 * Fixed-size, single-sampled post chain. render({ scene, camera, frame, sub?, weather? })
 * borrows an opaque WebGPU scene and camera. Frame numbers are absolute at 60 Hz.
 * A supplied weather frame borrows the volume card's native shadow/cloud textures.
 * Every returned target belongs to this pipeline and is reused on the next frame.
 */
export function createRasterPipeline({ THREE = WebGPU, width, height, device, renderer, params = {} }) {
  const T = THREE.TSL, ctx = { THREE, size: [width, height], fps: 60, device, renderer };
  const disabled = new Set(typeof params.disableCards === 'string' ? [params.disableCards] : params.disableCards);
  for (const id of disabled) if (!stages.includes(id)) throw new RangeError('Unknown raster stage ' + id);
  if (params.zeroDepth !== undefined && typeof params.zeroDepth !== 'boolean') throw new TypeError('Expected boolean zeroDepth');
  const on = id => !disabled.has(id);
  const resources = [];
  const own = resource => { resources.push(resource); return resource; };
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const resource of resources.reverse()) resource.dispose();
    resources.length = 0;
  }

  try {
    const chain = own(hdrChain(ctx));
    const hdrScene = chain.sceneTarget;
    const half = () => own(hdrTarget(THREE, width, height));
    const target = (type, format = THREE.RGBAFormat, w = width, h = height) =>
      own(new THREE.RenderTarget(w, h, {
        type, format, depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      }));
    const depth = target(THREE.FloatType), deviceZ = target(THREE.FloatType, THREE.RedFormat);
    const hdrAo = half(), hdrFx = half(), bloomFull = half(), base = half(), beauty = half();
    const finalSrgb = target(THREE.UnsignedByteType);
    const passes = { hdrScene, depth, deviceZ, hdrAo, hdrFx, bloomFull, beauty, finalSrgb };
    for (const [name, rt] of Object.entries(passes)) rt.texture.name = name;

    const cameraDepth = depthNodes(THREE), reversed = T.uniform(false);
    const quad = (name, fragment) => own(fullscreen(THREE, name, fragment));
    const metric = quad('metric-depth', () => {
      if (params.zeroDepth) return T.vec4(0);
      const d = cameraDepth.unpack(T.screenUV).r, z = cameraDepth.meters(d);
      const hit = T.select(reversed, d.greaterThan(0), d.lessThan(1));
      return T.vec4(z, d, 0, T.float(hit));
    });
    const load = input => input.load(T.ivec2(T.screenCoordinate)).setUpdateMatrix(false);
    const extract = quad('device-depth-copy', input => T.vec4(load(input).g, 0, 0, 0));
    const copy = quad('copy-hdr', load);
    const ao = own(ambient(ctx, params.ao));
    const fx = own(createRasterFireBreathPass(ctx, {
      soft: on('particle.soft'), spec: params.breath, deviceDepth: deviceZ.texture, metricDepth: depth.texture,
    }));
    const bloom = own(bloomPyramid(ctx, { ...params.bloom, enabled: true, intensity: 1 }));
    const scatter = params.volumetric ?? {};
    const hasShaft = on('post.volumetric') && scatter.enabled !== false && scatter.steps !== 0 && scatter.intensity !== 0;
    const volume = hasShaft ? own(volumetric(ctx, scatter)) : null;
    const black = !volume && target(THREE.FloatType, THREE.RGBAFormat, Math.max(2, width >> 2), Math.max(2, height >> 2));
    const zero = !volume && quad('shaft-off', () => T.vec4(0));
    const grade = on('post.grade-cl') ? own(grading(ctx, params.grade)) : null;
    const lens = !grade && on('post.lens-fx') ? own(lensFx(ctx)) : null;
    const ungradedLens = lens && half();
    const mixGlow = T.uniform(0), flash = T.uniform(0);
    const glow = T.texture(bloomFull.texture);
    const blend = quad('linear-beauty', input => {
      const src = load(input), b = load(glow).rgb;
      return T.vec4(T.mix(src.rgb, b, mixGlow), src.a);
    });
    const finishBeauty = quad('beauty-flash', input => {
      const src = load(input);
      return T.vec4(src.rgb.max(0).add(load(glow).rgb.mul(flash).mul(0.25)), src.a);
    });
    let lit;
    const beam = T.uniformTexture(), lightColor = T.uniform(new THREE.Vector3());
    const display = !grade && own(fullscreen(THREE, 'display-transfer', input => {
      const src = load(input), b = load(glow).rgb;
      let sum = T.float(0);
      for (const x of [-4, 4]) for (const y of [-4, 4]) {
        const at = T.screenUV.add(T.vec2(x, y).div(T.screenSize));
        sum = sum.add(bilinear(T, beam, at).r);
      }
      const rgb = T.mix(src.rgb, b, mixGlow).add(lightColor.mul(sum.mul(0.25)).mul(src.a))
        .max(0).add(b.mul(flash).mul(0.25));
      const srgb = T.select(rgb.lessThanEqual(0.0031308), rgb.mul(12.92), rgb.pow(1 / 2.4).mul(1.055).sub(0.055));
      return T.vec4(srgb, src.a);
    }, [beam]));
    const fog = own(createHeightFogNode(params.fog, { THREE, TSL: T }));
    let weather;

    function renderRasterPostChain({ scene, camera, frame, sub = 0, weather: suppliedWeather }, r = renderer) {
      if (disposed) throw new Error('Raster pipeline disposed');
      if (!scene?.isScene || !camera?.isCamera || !r) throw new TypeError('Expected scene, camera and renderer');
      if (!Number.isInteger(frame) || frame < 0 || !Number.isFinite(sub) || sub < 0 || sub >= 1) {
        throw new RangeError('Expected absolute frame and subframe in [0,1)');
      }
      const st = samplePostState(frame, sub, params), time = (frame + sub) / 60;
      const { autoClear, autoClearColor, autoClearDepth } = r;
      const hadFog = Object.hasOwn(scene, 'fogNode'), oldFog = scene.fogNode;
      return withTarget(r, () => {
        try {
          r.autoClear = r.autoClearColor = r.autoClearDepth = true;
          scene.fogNode = oldFog ?? fog.fogNode;
          r.setRenderTarget(hdrScene);
          r.render(scene, camera);
          r.autoClear = false;
          // Resolve the opaque pass before sampling. FX draws into a depthless target.
          const proj = projection(camera, width, height);
          reversed.value = proj.reversed;
          cameraDepth.sync(proj, 'device', hdrScene.depthTexture);
          metric.render(r, hdrScene.depthTexture, depth);
          extract.render(r, depth.texture, deviceZ);

          ao.setState({ strength: on('post.ao') ? st.ao : 0 });
          const layers = ao.render(r, {
            camera,
            depth: deviceZ.texture,
            depthEncoding: 'device',
            color: hdrScene.texture,
            target: hdrAo,
          });
          Object.assign(passes, { aoRaw: layers.raw, aoX: layers.blurX, ao: layers.filtered });
          copy.render(r, hdrAo.texture, hdrFx);
          r.setRenderTarget(hdrFx);
          fx.render(r, camera, frame, sub);

          bloom.render(r, hdrFx.texture, bloomFull);
          passes.bloom = bloom.targets.up[0] ?? bloom.targets.down[0];
          passes.bloomDown = bloom.targets.down;
          passes.bloomUp = bloom.targets.up;
          mixGlow.value = on('post.bloom') ? st.bloom : 0;
          flash.value = on('post.bloom') ? st.flash : 0;
          const ordinaryCA = grade ? st.ca : 0;
          const optics = on('post.lens-fx') ? { ...st, caBase: ordinaryCA } : {
            caBase: grade ? ordinaryCA + Math.min(st.shake * 0.02, 0.01) : 0,
            shake: 0, lens: { kick: 0, fringe: 0, ring: { strength: 0 } },
          };
          if (lens) {
            lens.setState(optics);
            lens.render(r, hdrFx.texture, ungradedLens);
          }
          blend.render(r, hdrFx.texture, base);
          let light = [0, 0, 0];
          if (volume) {
            let state = suppliedWeather;
            if (!state) {
              // The opaque host supplies a native shadow capture when available. Reuse
              // the shot's cloud atlas and rail openings without its WebGL caster pass.
              weather ??= own(createWeather(THREE, { scene: new THREE.Scene(), railPoint }));
              state = weather.frame(r, width, time);
              state.clouds.texture.flipY = true;
            }
            light = state.lightColor.map(v => v * st.shaft);
            const { near, far } = camera;
            volume.setFrame({ ...state, camera, lightColor: light, skyDepth: near * far / (near + 0.00001 * (far - near)) });
            const target = flash.value ? (lit ??= half()) : beauty;
            passes.shaft = volume.render(r, { camera, color: base.texture, depth: depth.texture, target });
            if (target !== beauty) finishBeauty.render(r, target.texture, beauty);
          } else {
            zero.render(r, hdrFx.texture, black);
            passes.shaft = black;
            finishBeauty.render(r, base.texture, beauty);
          }
          if (grade) {
            // The locked display path samples all three layers at the lens UV inside
            // grade, once. The separate linear beauty uses the volume card's bilateral resolve.
            grade.setState({
              ...st, ...optics,
              exposure: st.exposure * 1.06,
              time,
              bloom: mixGlow.value,
              flash: flash.value,
              shaftColor: light,
            });
            grade.setLayers({ bloom: passes.bloom.texture, shaft: passes.shaft.texture });
            grade.render(r, hdrFx.texture, finalSrgb);
          } else {
            beam.value = passes.shaft.texture;
            lightColor.value.fromArray(light);
            display.render(r, (ungradedLens || hdrFx).texture, finalSrgb);
          }
          return passes;
        } finally {
          if (hadFog) scene.fogNode = oldFog;
          else delete scene.fogNode;
          Object.assign(r, { autoClear, autoClearColor, autoClearDepth });
        }
      });
    }
    return { passes, render: renderRasterPostChain, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
