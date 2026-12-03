import { checkFrame, checkRange, checkSize, fullscreen } from '../hdr-chain/raster.mjs';

const ranges = {
  ringCenterX: [0.5,-1,2], ringCenterY: [0.5,-1,2], ringRadius: [0,0,4],
  ringWidth: [0.05,0.005,1], ringStrength: [0,0,0.25], ringSquash: [1,0.1,4],
  ringAngleDeg: [0,-180,180], kick: [0,0,4], fringe: [0,0,2], shake: [0,0,8],
  smearCenterX: [0.5,0,1], smearCenterY: [0.5,0,1], caBase: [0,0,0.05],
};
function state(patch, base = {}) {
  const ring = patch.ring ?? patch.lens?.ring ?? {};
  const values = { ...base, ...patch };
  for (const [field, key] of Object.entries({
    x: 'ringCenterX', y: 'ringCenterY', radius: 'ringRadius', width: 'ringWidth',
    strength: 'ringStrength', squash: 'ringSquash', angleDeg: 'ringAngleDeg',
  })) if (Object.hasOwn(ring, field)) values[key] = ring[field];
  for (const key of ['kick', 'fringe']) if (patch.lens && Object.hasOwn(patch.lens,key)) values[key] = patch.lens[key];
  const result = {};
  for (const [key, [initial, lo, hi]] of Object.entries(ranges)) {
    const value = Object.hasOwn(values,key) ? values[key] : initial;
    checkRange(key, value, lo, hi);
    result[key] = value;
  }
  return result;
}

function coefficients(p) {
  const angle = p.ringAngleDeg * Math.PI / 180;
  return {
    center: [p.smearCenterX, p.smearCenterY], ring: [p.ringCenterX,p.ringCenterY,p.ringRadius,p.ringStrength],
    shape: [p.ringSquash,Math.cos(angle),Math.sin(angle),p.ringWidth],
    kick: p.kick, ca: p.caBase + Math.min(p.shake * 0.02, 0.0015) + p.fringe * 0.004,
    smear: Math.max(0, Math.min(p.kick - 0.2, 1.4)) * 0.020,
    active: p.ringStrength > 0 || p.kick > 1e-4 || p.fringe > 0 || p.shake > 1e-4 || p.caBase > 0,
  };
}

// Explicit bilinear at texel centers also handles nearest-filtered or repeating host textures.
// coord is top-down. An optional decode sanitizes individual texels before interpolation.
export function bilinear(T, input, coord, decode = value => value) {
  const size = T.vec2(T.textureSize(input)), last = size.sub(1);
  const pos = coord.mul(size).sub(0.5).clamp(0, last);
  const lo = pos.floor(), hi = lo.add(1).min(last), f = pos.fract();
  const read = (x,y) => decode(input.load(T.ivec2(x,y)));
  return T.mix(T.mix(read(lo.x,lo.y), read(hi.x,lo.y), f.x),
    T.mix(read(lo.x,hi.y), read(hi.x,hi.y), f.x), f.y);
}

export function lensUniforms(THREE) {
  const { uniform } = THREE.TSL;
  return {
    center: uniform(new THREE.Vector2()), ring: uniform(new THREE.Vector4()), shape: uniform(new THREE.Vector4()),
    kick: uniform(0), ca: uniform(0), smear: uniform(0), active: uniform(false),
  };
}

export function writeLensUniforms(u, p) {
  for (const key of ['center','ring','shape']) u[key].value.fromArray(p[key]);
  for (const key of ['kick','ca','smear','active']) u[key].value = p[key];
}

// The authored ring angle and centers use lower-left UVs. Flip only at the sampling boundary.
export function lensNodes(T, input, u, decode) {
  const origin = T.screenUV.flipY(), q = origin.sub(u.center), r2 = q.dot(q);
  const aspect = T.screenSize.x.div(T.screenSize.y);
  const axes = T.vec2(aspect, 1), d = origin.sub(u.ring.xy).mul(axes);
  const ex = d.x.mul(u.shape.y).add(d.y.mul(u.shape.z)).div(u.shape.x);
  const ey = d.y.mul(u.shape.y).sub(d.x.mul(u.shape.z)), rr = T.vec2(ex, ey).length();
  const x = rr.sub(u.ring.z).div(u.shape.w);
  const wave = x.mul(x.mul(x).negate().exp()).mul(u.ring.w).mul(ex.abs().div(rr.max(1e-4)).mul(0.75).add(0.25));
  const uv = origin.sub(q.mul(r2).mul(u.kick).mul(0.20)).sub(d.div(d.length().max(1e-4)).div(axes).mul(wave));
  const read = pos => bilinear(T, input, pos.flipY(), decode);
  const center = read(uv), ca = q.mul(r2).mul(u.ca), rb = q.mul(r2).mul(u.smear);
  const split = T.vec3(read(uv.sub(ca)).r, center.g, read(uv.add(ca)).b);
  const blurred = split.mul(1.4).add(read(uv.sub(rb)).rgb.mul(1.2))
    .add(read(uv.sub(rb.mul(2))).rgb.mul(0.9)).add(read(uv.sub(rb.mul(3))).rgb.mul(0.5)).mul(0.25);
  const color = T.vec4(T.select(u.smear.greaterThan(0), blurred, split), center.a);
  return { uv, color, r2 };
}

export function create({ THREE }, params = {}) {
  let current = state(params);
  const T = THREE.TSL, uniforms = lensUniforms(THREE);
  writeLensUniforms(uniforms, coefficients(current));
  const pass = fullscreen(THREE, 'post.lens-fx', input => T.Fn(() => {
    const result = input.load(T.ivec2(T.screenCoordinate)).toVar();
    T.If(uniforms.active, () => { result.assign(lensNodes(T, input, uniforms).color); });
    return result;
  })());
  return {
    ...pass, uniforms,
    setState(patch) {
      current = state(patch, current);
      writeLensUniforms(uniforms, coefficients(current));
    },
    isActive: () => uniforms.active.value,
    render(renderer, source, target) { checkFrame(source, target); pass.render(renderer, source, target); },
  };
}

/** CPU oracle in top-down RGBA memory, with lower-left editorial coordinates. */
export function evaluateLensFx(data, width, height, params = {}) {
  checkSize(width, height);
  if (!(data instanceof Float32Array) || data.length !== 4 * width * height) throw new RangeError('expected float RGBA');
  const p = coefficients(state(params)), out = data.slice();
  if (!p.active) return out;
  function sample(u,v,c) {
    const x = Math.max(0,Math.min(width-1,u*width-0.5)), y = Math.max(0,Math.min(height-1,(1-v)*height-0.5));
    const ix = Math.floor(x), iy = Math.floor(y), fx = x-ix, fy = y-iy;
    const at = (i,j) => data[4*(Math.min(j,height-1)*width+Math.min(i,width-1))+c];
    return (at(ix,iy)*(1-fx)+at(ix+1,iy)*fx)*(1-fy) + (at(ix,iy+1)*(1-fx)+at(ix+1,iy+1)*fx)*fy;
  }
  const [cx,cy,radius,strength] = p.ring, [squash,cos,sin,band] = p.shape, aspect = width/height;
  for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
    const u0 = (x+0.5)/width, v0 = 1-(y+0.5)/height, qx = u0-p.center[0], qy = v0-p.center[1];
    const r2 = qx*qx+qy*qy, dx = (u0-cx)*aspect, dy = v0-cy;
    const ex = (dx*cos+dy*sin)/squash, rr = Math.hypot(ex,dy*cos-dx*sin), t = (rr-radius)/band;
    const mag = t*Math.exp(-t*t)*strength*(0.25+0.75*Math.abs(ex)/Math.max(rr,1e-4))/Math.max(Math.hypot(dx,dy),1e-4);
    const u = u0-qx*r2*p.kick*0.2-dx/aspect*mag, v = v0-qy*r2*p.kick*0.2-dy*mag;
    const i = 4*(y*width+x);
    for (let c=0; c<3; c++) {
      const ca = (c-1)*r2*p.ca, rb = r2*p.smear;
      const split = sample(u+qx*ca,v+qy*ca,c);
      out[i+c] = !rb ? split : (1.4*split+1.2*sample(u-qx*rb,v-qy*rb,c)
        +0.9*sample(u-2*qx*rb,v-2*qy*rb,c)+0.5*sample(u-3*qx*rb,v-3*qy*rb,c))*0.25;
    }
    out[i+3] = sample(u,v,3);
  }
  return out;
}
