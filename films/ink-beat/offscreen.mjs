// 墨拍 · A 路线同源离屏样板（WebGPU TSL + createFilm + createLook + WP2.3 Fail-Closed stateKey）：
//   时间轴与切点全部以 film.json（shots / events / output.frameCount）为唯一真源（Single Source of Truth）：
//   S1：全画幅一拍二（on-2s），造型、墨线 boilHold=2、颗粒 holdFrames=2 与 2D 朱印同步量化；
//   S2：前半段一拍二蓄力上扬 + 自 hitstop-lock 事件起的整画幅定格停顿 Hitstop（qa.intentional kind="freeze" 声明）；
//   S3：一拍一连续缓推对照段，stateKey(f) 严格 Fail-Closed 返回 null。
// 顶层不导入任何 node:* 模块，Chrome WebGPU 预览与 Node + Dawn 离屏同源运行。
import { createFilm } from '../../engine/offscreen/film.mjs';
import { createLook } from '../../engine/offscreen/tsl/look.js';
import { toonKind, makeToonShared, setToonShared, useR170Shadow } from '../../engine/offscreen/tsl/toon.js';
import { loadPaperAsync } from '../../engine/offscreen/paper.mjs';
import { readJson } from '../../engine/offscreen/io.mjs';
import { loadStyle, parseLookPreset, resolveLook, mergeParams } from '../../engine/style/index.js';
import { hold, frameOf } from '../../engine/core/clock.js';
import { ss, seg } from '../../engine/core/math.js';

/** 纯函数：从 film.json 派生唯一时间轴（镜头边界、定格窗口与总帧数，零硬编码帧号）。 */
export function deriveTiming(film) {
  const frameCount = film?.output?.frameCount;
  const fps = film?.output?.fps;
  if (!Number.isInteger(frameCount) || frameCount <= 0) throw new Error('[ink-beat] film.json 缺少有效的 output.frameCount');
  if (!Number.isInteger(fps) || fps <= 0) throw new Error('[ink-beat] film.json 缺少有效的 output.fps');
  const shots = Array.isArray(film?.shots) ? film.shots : [];
  const shotById = id => {
    const s = shots.find(x => x?.id === id);
    if (!s || !Number.isInteger(s.in) || !Number.isInteger(s.out) || s.out <= s.in) {
      throw new Error(`[ink-beat] film.json 缺少有效镜头 ${id}`);
    }
    return { id: s.id, in: s.in, out: s.out };
  };
  const s1 = shotById('S1');
  const s2 = shotById('S2');
  const s3 = shotById('S3');
  if (s1.in !== 0 || s2.in !== s1.out || s3.in !== s2.out || s3.out !== frameCount) {
    throw new Error(`[ink-beat] film.json 镜头表必须首尾相接覆盖 [0, ${frameCount})`);
  }
  const evs = Array.isArray(film?.events) ? film.events : [];
  const hitEv = evs.find(e => e?.id === 'hitstop-lock');
  if (!hitEv || !Number.isInteger(hitEv.frame) || hitEv.frame < s2.in || hitEv.frame >= s2.out) {
    throw new Error('[ink-beat] film.json 缺少落在 S2 内的整数事件 hitstop-lock');
  }
  const hitstopIn = hitEv.frame;
  const hitstopOut = Number.isInteger(hitEv.end) && hitEv.end > hitstopIn && hitEv.end <= s2.out ? hitEv.end : s2.out;
  return Object.freeze({ frameCount, fps, s1, s2, s3, hitstopIn, hitstopOut });
}

/** 纯函数：计算第 f 帧的全部可视化状态输入（render 与 stateKey 共用唯一真值源）。 */
export function visualStateAt(f, {
  timing,
  fps = timing?.fps,
  width = 1920,
  height = 1080,
  animatic = false,
  msaa = 4,
  notext = false,
  lookdevSig = '',
} = {}) {
  const frameCount = timing?.frameCount ?? 0;
  const valid = Boolean(timing) && Number.isInteger(f) && f >= 0 && f < frameCount && Number.isFinite(fps) && fps > 0;
  if (!valid) {
    return {
      valid: false, shotId: 'out-of-range', cadence: 'on1s', frame: f, qFrame: f,
      shotIn: -1, shotOut: -1, hitstopIn: timing?.hitstopIn ?? -1, hitstopOut: timing?.hitstopOut ?? -1, frameCount,
      effectiveT: Number.isFinite(f) && fps > 0 ? f / fps : 0,
      boilSeed: -1, grainSeed: -1, overlayState: 'none',
      fps, width, height, animatic: Boolean(animatic), msaa, notext: Boolean(notext), lookdevSig: String(lookdevSig),
    };
  }
  const { s1, s2, s3, hitstopIn, hitstopOut } = timing;
  let shotId, shotIn, shotOut, cadence, qFrame, overlayState;
  if (f >= s1.in && f < s1.out) {
    shotId = s1.id; shotIn = s1.in; shotOut = s1.out;
    cadence = 'on2s';
    const step = hold(f - s1.in, 2);
    qFrame = s1.in + step * 2;
    overlayState = notext ? 'off' : `s1:${step}`;
  } else if (f >= s2.in && f < hitstopIn) {
    shotId = s2.id; shotIn = s2.in; shotOut = s2.out;
    cadence = 'on2s';
    const step = hold(f - s2.in, 2);
    qFrame = s2.in + step * 2;
    overlayState = notext ? 'off' : `s2-rise:${step}`;
  } else if (f >= hitstopIn && f < hitstopOut) {
    shotId = s2.id; shotIn = s2.in; shotOut = s2.out;
    cadence = 'hitstop';
    qFrame = hitstopIn;
    overlayState = notext ? 'off' : 's2-hitstop';
  } else if (f >= s2.in && f < s2.out) {
    shotId = s2.id; shotIn = s2.in; shotOut = s2.out;
    cadence = 'on1s';
    qFrame = f;
    overlayState = notext ? 'off' : `s2-tail:${f}`;
  } else {
    shotId = s3.id; shotIn = s3.in; shotOut = s3.out;
    cadence = 'on1s';
    qFrame = f;
    overlayState = notext ? 'off' : `s3:${f}`;
  }
  const effectiveT = qFrame / fps;
  const boilSeed = Math.floor(qFrame / 2) % 100000;
  const grainSeed = animatic ? 0 : Math.floor(qFrame / 2);
  return {
    valid: true, shotId, shotIn, shotOut, hitstopIn, hitstopOut, frameCount,
    cadence, frame: f, qFrame, effectiveT, boilSeed, grainSeed, overlayState,
    fps, width, height, animatic: Boolean(animatic), msaa, notext: Boolean(notext), lookdevSig: String(lookdevSig),
  };
}

/** 严格 Fail-Closed 的 stateKey 构造器：存在动态未量化输入、一拍一段或外部覆写时一律返回 null，绝不误复用。 */
export function buildStateKey(state, { hasDynamicLookdev = false, hasQaHide = false } = {}) {
  if (!state || !state.valid || hasDynamicLookdev || hasQaHide) return null;
  if (state.cadence !== 'on2s' && state.cadence !== 'hitstop') return null;
  const nums = [
    state.qFrame, state.boilSeed, state.grainSeed, state.shotIn, state.shotOut,
    state.hitstopIn, state.hitstopOut, state.frameCount, state.fps, state.width, state.height, state.msaa,
  ];
  if (!nums.every(Number.isFinite) || state.fps <= 0 || state.width <= 0 || state.height <= 0 || state.frameCount <= 0) return null;
  return JSON.stringify([
    'ink-beat/v2', state.shotId, state.shotIn, state.shotOut, state.hitstopIn, state.hitstopOut, state.frameCount,
    state.cadence, state.qFrame, state.boilSeed, state.grainSeed,
    state.overlayState, state.fps, state.width, state.height, state.animatic ? 1 : 0,
    state.msaa, state.notext ? 1 : 0, state.lookdevSig,
  ]);
}

function makeScene({ THREE, TSL, W, H }) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdfdccf);
  const camera = new THREE.PerspectiveCamera(34, W / H, 0.2, 220);
  const shared = makeToonShared({ THREE, TSL }, { keyDir: [0.55, 0.72, 0.42], skyDir: [0, 1, 0], fillDir: [-0.4, -0.3, -0.6] });
  const kind = toonKind({ THREE, TSL }, { name: 'ink-beat', shared, firstId: 1 });
  const makeMesh = (geo, spec, { castShadow = false, receiveShadow = false } = {}) => {
    const mat = kind.make(spec);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    kind.bind(mesh, mat);
    return mesh;
  };

  const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sun.position.set(14, 18, 10);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.near = 2; sun.shadow.camera.far = 60;
  sun.shadow.camera.left = -14; sun.shadow.camera.right = 14;
  sun.shadow.camera.top = 14; sun.shadow.camera.bottom = -14;
  useR170Shadow(TSL, sun);
  scene.add(sun, new THREE.AmbientLight(0xd9e3ef, 0.45));

  const ground = makeMesh(
    new THREE.CylinderGeometry(11, 13, 0.9, 48),
    { color: '#c8bfa8', shade1Tint: [0.68, 0.71, 0.80], shade2Tint: [0.44, 0.48, 0.62], outlineW: 0.8 },
    { receiveShadow: true },
  );
  ground.position.set(0, -2.0, 0);
  scene.add(ground);

  const peakSpecs = [
    [-7.5, -0.4, -9.5, 4.2, 7.6, '#4b5c6e'],
    [6.8, -0.2, -11.0, 5.0, 9.2, '#3f4e60'],
    [0.6, -0.8, -14.0, 6.2, 8.4, '#5d6e7f'],
  ];
  for (let i = 0; i < peakSpecs.length; i++) {
    const [x, y, z, r, h, color] = peakSpecs[i];
    const mesh = makeMesh(new THREE.ConeGeometry(r, h, 7), { color, rimAmt: 0.45, outlineW: 0.9 });
    mesh.position.set(x, y + h * 0.35, z);
    mesh.rotation.y = i * 0.9 + 0.35;
    scene.add(mesh);
  }

  const rig = new THREE.Group();
  const monolith = makeMesh(
    new THREE.BoxGeometry(1.7, 3.2, 1.7),
    { color: '#2d687d', rimColor: '#f5e8cc', rimAmt: 0.75, outlineW: 1.2 },
    { castShadow: true, receiveShadow: true },
  );
  const cap = makeMesh(
    new THREE.OctahedronGeometry(0.95, 0),
    { color: '#b63a2c', rimColor: '#ffe2c0', rimAmt: 0.8, outlineW: 1.1 },
    { castShadow: true },
  );
  cap.position.y = 2.45;
  const ring = makeMesh(
    new THREE.TorusGeometry(2.35, 0.14, 16, 48),
    { color: '#c89a4b', rimColor: '#fff0cc', rimAmt: 0.7, outlineW: 1.0 },
    { castShadow: true },
  );
  ring.rotation.x = Math.PI * 0.38;

  rig.add(monolith, cap, ring);
  scene.add(rig);

  const poseAt = (st, timing) => {
    const q = st.qFrame;
    if (st.shotId === timing.s1.id) {
      const u = seg(q, timing.s1.in, timing.s1.out);
      const lift = ss(u);
      camera.position.set(-1.6 + 1.2 * lift, 2.2 - 0.35 * lift, 12.8 - 1.6 * lift);
      camera.lookAt(0, 0.8 + 0.25 * lift, 0);
      rig.position.set(0, -0.35 + 0.95 * lift, 0);
      rig.rotation.set(0, u * Math.PI * 0.85, 0);
      ring.rotation.z = u * Math.PI * 1.2;
      cap.position.y = 2.35 + 0.28 * Math.sin(u * Math.PI * 2);
      setToonShared(shared, { keyDir: [0.55 - 0.12 * lift, 0.72, 0.42 + 0.08 * lift], exposure: 1.0, inkTime: st.effectiveT });
    } else if (st.shotId === timing.s2.id) {
      const u = timing.hitstopIn > timing.s2.in ? ss(seg(q, timing.s2.in, timing.hitstopIn)) : 1;
      const snap = st.cadence === 'hitstop' ? 1 : u;
      camera.position.set(1.4 - 0.9 * snap, 1.35 + 0.35 * snap, 8.2 - 1.5 * snap);
      camera.lookAt(0, 1.15 + 0.2 * snap, 0);
      rig.position.set(0, 0.6 + 0.55 * snap, 0);
      rig.rotation.set(0.08 * snap, Math.PI * 0.85 + snap * Math.PI * 0.4, -0.06 * snap);
      ring.rotation.z = Math.PI * 1.2 + snap * Math.PI * 0.8;
      cap.position.y = 2.65 + 0.35 * snap;
      setToonShared(shared, { keyDir: [0.43 + 0.18 * snap, 0.78, 0.50], exposure: 1.0 + 0.08 * snap, inkTime: st.effectiveT });
    } else {
      const s3End = Math.max(timing.s3.in + 1, timing.s3.out - 1);
      const u = ss(seg(q, timing.s3.in, s3End));
      camera.position.set(0.5 - 1.2 * u, 1.7 + 0.6 * u, 6.7 + 4.4 * u);
      camera.lookAt(0, 1.35 - 0.35 * u, 0);
      rig.position.set(0, 1.15 - 0.45 * u, 0);
      rig.rotation.set(0.08 * (1 - u), Math.PI * 1.25 + u * 0.35, -0.06 * (1 - u));
      ring.rotation.z = Math.PI * 2.0 + u * 0.5;
      cap.position.y = 3.0 - 0.4 * u;
      setToonShared(shared, { keyDir: [0.61 - 0.1 * u, 0.78 - 0.06 * u, 0.50], exposure: 1.08 - 0.08 * u, inkTime: st.effectiveT });
    }
  };
  return { scene, camera, poseAt };
}

function drawSealOverlay(ctx, st, { W, H, K, timing }) {
  if (st.notext) return false;
  const pad = Math.round(44 * K);
  const seal = Math.round(52 * K);
  const isHit = st.cadence === 'hitstop';
  ctx.strokeStyle = isHit ? 'rgba(182, 58, 44, 0.92)' : 'rgba(42, 45, 82, 0.45)';
  ctx.lineWidth = Math.max(2, Math.round((isHit ? 4 : 2) * K));
  ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);

  // 右下朱印方章与节拍刻度（一拍二与定格段严格随 st.qFrame 与 film.json 总帧数归一化）
  const sx = W - pad - seal - Math.round(18 * K);
  const sy = H - pad - seal - Math.round(18 * K);
  ctx.fillStyle = isHit ? '#b63a2c' : 'rgba(182, 58, 44, 0.85)';
  ctx.fillRect(sx, sy, seal, seal);
  ctx.strokeStyle = '#efe8d8';
  ctx.lineWidth = Math.max(2, Math.round(3 * K));
  ctx.strokeRect(sx + Math.round(8 * K), sy + Math.round(8 * K), seal - Math.round(16 * K), seal - Math.round(16 * K));

  const barW = Math.round(220 * K), barH = Math.max(4, Math.round(6 * K));
  const bx = pad + Math.round(18 * K), by = H - pad - Math.round(26 * K);
  const span = Math.max(1, timing.frameCount - 1);
  ctx.fillStyle = 'rgba(42, 45, 82, 0.22)';
  ctx.fillRect(bx, by, barW, barH);
  ctx.fillStyle = isHit ? '#b63a2c' : '#2d687d';
  ctx.fillRect(bx, by, Math.round(barW * Math.min(1, st.qFrame / span)), barH);
  return true;
}

export async function build({ THREE, TSL, renderer, pipeline, width: W, height: H, fps, query: q = new globalThis.URLSearchParams() }) {
  const FILM = await readJson(new globalThis.URL('./film.json', import.meta.url));
  const timing = deriveTiming(FILM);
  if (fps !== timing.fps) throw new Error(`[ink-beat] 离屏帧率 ${fps} 与 film.json 的 ${timing.fps} 不一致`);
  if (Math.abs(W / H - FILM.output.width / FILM.output.height) > 0.01) throw new Error(`[ink-beat] 画幅 ${W}×${H} 与 film.json 的 16:9 不一致`);
  const msaa = q.has('msaa') ? +q.get('msaa') : 4;
  const animatic = q.has('animatic') || q.has('previs');
  const notext = q.has('notext');
  const rawLookdev = q.get('lookdev') || '';
  const lookdev = rawLookdev ? JSON.parse(rawLookdev) : null;
  const keyOpts = { timing, fps, width: W, height: H, animatic, msaa, notext, lookdevSig: rawLookdev };

  const style = await loadStyle(FILM.style);
  const film = await createFilm({ THREE, TSL, renderer, pipeline, width: W, height: H, designHeight: FILM.output.height });
  const look = createLook({ THREE, TSL, renderer }, {
    width: W, height: H, ss: animatic ? 1 : 2, msaa, refHeight: style.lookDefaults.refHeight, fps,
    defaults: style.lookDefaults.params, paper: await loadPaperAsync(THREE, style.lookDefaults.paper.asset),
  });
  const stage = makeScene({ THREE, TSL, W, H });

  const makeShot = spec => {
    const p = parseLookPreset(spec.lookPreset);
    const base = resolveLook(style, p.preset, spec.lookOverrides || {}, { strict: true }).params;
    const tuned = lookdev ? mergeParams(base, lookdev) : base;
    return {
      scene: stage.scene,
      camera: stage.camera,
      update(_t, f) { stage.poseAt(visualStateAt(f, keyOpts), timing); },
      look(t) {
        const st = visualStateAt(frameOf(t, fps), keyOpts);
        const outline = tuned.outline ? { ...tuned.outline, boilHold: 2 } : tuned.outline;
        const grainAmt = typeof tuned.grain === 'object' ? (tuned.grain?.amount ?? 0) : (tuned.grain ?? 0);
        const grainSize = typeof tuned.grain === 'object' && tuned.grain?.size != null ? { size: tuned.grain.size } : {};
        const grain = animatic ? 0 : { amount: grainAmt, ...grainSize, holdFrames: 2 };
        return animatic
          ? { ...tuned, t: st.effectiveT, outline, kuwahara: false, paper: { strength: 0.04 }, grain }
          : { ...tuned, t: st.effectiveT, outline, grain };
      },
    };
  };

  return film.work({
    dur: timing.frameCount / fps,
    fps,
    look,
    shots: FILM.shots.map(s => ({ in: s.in, out: s.out, id: s.id, shot: makeShot(s) })),
    draw: (ctx, t) => drawSealOverlay(ctx, visualStateAt(frameOf(t, fps), keyOpts), { W: film.W, H: film.H, K: film.K, timing }),
    stateKey: f => buildStateKey(visualStateAt(f, keyOpts), {
      hasDynamicLookdev: globalThis.__LOOKDEV != null,
      hasQaHide: globalThis.__BMQA_OFFSCREEN != null,
    }),
  });
}
