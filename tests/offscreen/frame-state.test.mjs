// 离屏出片 · 跨后端最小帧状态采样器（engine/offscreen/frame-state.mjs）：纯 JS，不需要 GPU。
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FRAME_STATE_FORMAT,
  createTimeline,
  selectShotAtFrame,
  resolveFrameContext,
  sampleFrameState,
  canonicalizeFrameState,
  hashFrameState,
  applyFrameState,
  createBackendAdapter,
  createLegacyFilmAdapter,
} from '../../engine/offscreen/frame-state.mjs';

const SHOTS = [
  { id: 'shot0', startFrame: 0, endFrame: 12 },
  { id: 'shot1', startFrame: 12, endFrame: 30 },
  { id: 'shot2', startFrame: 30, endFrame: 48 },
];
const timeline = createTimeline(SHOTS, { fps: 24 });
const timelineStep3 = createTimeline(SHOTS, { fps: 24, step: 3 });

// 纯函数 sampler：只依赖 FrameContext，不读时钟、不用随机数。
function sampler(ctx) {
  const phase = ctx.globalFrame / 24;
  return {
    camera: {
      position: [Math.sin(phase) * 2, 1.5, 6 - ctx.localFrame * 0.05],
      rotationQuat: [0, 0, 0, 1],
      fovDeg: 35,
      near: 0.1,
      far: 200,
    },
    actors: [
      {
        id: 'kun',
        position: [ctx.globalFrame * 0.1, 0, 0],
        rotationQuat: [0, 0, 0, 1],
        scale: 1,
        posePhase: phase,
      },
      {
        id: 'girl',
        position: [0, 0, -3],
        rotationQuat: [0, 0, 0, 1],
        scale: [1, 1, 1],
        posePhase: ctx.localFrame / 12,
      },
    ],
    lights: [
      { id: 'key', type: 'directional', position: [4, 8, 2], color: [1, 1, 1], intensity: 2.5 },
      { id: 'fill', position: [-4, 2, 2], intensity: 0.4 },
    ],
    world: { background: '#0b1a2b', fogDensity: 0.02 },
    look: { style: 'beiming-original@v1', inkWidth: 1.5 },
    overlay: { designWidth: 1920, designHeight: 1080, title: { x: 120, y: 96 } },
  };
}

const sample = (frame, tl = timeline) => sampleFrameState({ timeline: tl, frame, sampler });

// ───────────────────────── 时间轴校验 ─────────────────────────

test('createTimeline 产出冻结的半开区间时间轴', () => {
  assert.equal(timeline.format, FRAME_STATE_FORMAT);
  assert.equal(timeline.fps, 24);
  assert.equal(timeline.totalFrames, 48);
  assert.deepEqual(timeline.shots.map(s => [s.id, s.startFrame, s.endFrame]), [
    ['shot0', 0, 12], ['shot1', 12, 30], ['shot2', 30, 48],
  ]);
  assert.ok(Object.isFrozen(timeline) && Object.isFrozen(timeline.shots) && Object.isFrozen(timeline.shots[0]));
});

test('createTimeline 拒绝空列表、重复 id 与非法 id', () => {
  assert.throws(() => createTimeline([], { fps: 24 }), /非空数组/);
  assert.throws(() => createTimeline(undefined, { fps: 24 }), /非空数组/);
  assert.throws(() => createTimeline([SHOTS[0], { ...SHOTS[1], id: 'shot0' }], { fps: 24 }), /重复/);
  assert.throws(() => createTimeline([{ id: '', startFrame: 0, endFrame: 4 }], { fps: 24 }), /clean ID/);
  assert.throws(() => createTimeline([{ id: 'a b', startFrame: 0, endFrame: 4 }], { fps: 24 }), /clean ID/);
  assert.throws(() => createTimeline([{ id: 7, startFrame: 0, endFrame: 4 }], { fps: 24 }), /clean ID/);
});

test('createTimeline 拒绝非整数帧、负起点与空区间', () => {
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 0.5, endFrame: 4 }], { fps: 24 }), /安全整数/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 0, endFrame: NaN }], { fps: 24 }), /安全整数/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 0, endFrame: Number.MAX_SAFE_INTEGER + 2 }], { fps: 24 }), /安全整数/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: -1, endFrame: 4 }], { fps: 24 }), /非法/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 4, endFrame: 4 }], { fps: 24 }), /非法/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 6, endFrame: 4 }], { fps: 24 }), /非法/);
});

test('createTimeline 拒绝重叠、乱序与默认空洞', () => {
  const overlap = [{ id: 'a', startFrame: 0, endFrame: 10 }, { id: 'b', startFrame: 9, endFrame: 20 }];
  assert.throws(() => createTimeline(overlap, { fps: 24 }), /重叠或乱序/);
  const reversed = [{ id: 'a', startFrame: 12, endFrame: 20 }, { id: 'b', startFrame: 0, endFrame: 12 }];
  assert.throws(() => createTimeline(reversed, { fps: 24 }), /重叠或乱序/);
  const hole = [{ id: 'a', startFrame: 0, endFrame: 10 }, { id: 'b', startFrame: 12, endFrame: 20 }];
  assert.throws(() => createTimeline(hole, { fps: 24 }), /空洞/);
  assert.throws(() => createTimeline([{ id: 'a', startFrame: 2, endFrame: 10 }], { fps: 24 }), /第 0 帧/);
});

test('createTimeline 的 allowGaps 显式放行空洞但仍拒绝重叠', () => {
  const hole = [{ id: 'a', startFrame: 0, endFrame: 10 }, { id: 'b', startFrame: 12, endFrame: 20 }];
  const gapped = createTimeline(hole, { fps: 24, allowGaps: true });
  assert.equal(gapped.totalFrames, 20);
  assert.throws(() => selectShotAtFrame(gapped, 11), /空洞/);
  assert.throws(() => createTimeline(hole, { fps: 24, allowGaps: true, totalFrames: 19 }), /totalFrames/);
  const overlap = [{ id: 'a', startFrame: 0, endFrame: 10 }, { id: 'b', startFrame: 9, endFrame: 20 }];
  assert.throws(() => createTimeline(overlap, { fps: 24, allowGaps: true }), /重叠或乱序/);
});

test('createTimeline 拒绝非正 fps 与非法 step', () => {
  for (const fps of [0, -24, NaN, Infinity, '24', undefined]) {
    assert.throws(() => createTimeline(SHOTS, { fps }), /fps/);
  }
  for (const step of [0, -1, 1.5, NaN]) {
    assert.throws(() => createTimeline(SHOTS, { fps: 24, step }), /step/);
  }
});

// ───────────────────────── 半开区间精确性 ─────────────────────────

test('selectShotAtFrame 按半开区间命中：切点帧归下一镜头', () => {
  assert.equal(selectShotAtFrame(timeline, 0).shot.id, 'shot0');
  assert.equal(selectShotAtFrame(timeline, 11).shot.id, 'shot0');
  assert.equal(selectShotAtFrame(timeline, 12).shot.id, 'shot1');
  assert.equal(selectShotAtFrame(timeline, 29).shot.id, 'shot1');
  assert.equal(selectShotAtFrame(timeline, 30).shot.id, 'shot2');
  assert.equal(selectShotAtFrame(timeline, 47).shot.id, 'shot2');
  assert.equal(selectShotAtFrame(timeline, 12).index, 1);
});

test('selectShotAtFrame 越界、非整数与 NaN 一律 Fail-Closed', () => {
  assert.throws(() => selectShotAtFrame(timeline, 48), /越界/);
  assert.throws(() => selectShotAtFrame(timeline, -1), /越界/);
  assert.throws(() => selectShotAtFrame(timeline, 1.5), /安全整数/);
  assert.throws(() => selectShotAtFrame(timeline, NaN), /安全整数/);
  assert.throws(() => selectShotAtFrame(timeline, Infinity), /安全整数/);
  assert.throws(() => selectShotAtFrame(timeline, '3'), /安全整数/);
  assert.throws(() => selectShotAtFrame(null, 0), /timeline 非法/);
});

test('resolveFrameContext 分层时钟：切点 localFrame 归零、全局时间不回零', () => {
  const before = resolveFrameContext(timeline, 11);
  const cut = resolveFrameContext(timeline, 12);
  assert.deepEqual(
    { ...cut },
    {
      globalFrame: 12,
      shotId: 'shot1',
      shotIndex: 1,
      localFrame: 0,
      shotFrames: 18,
      fps: 24,
      globalTimeSec: 0.5,
      localTimeSec: 0,
      steppedFrame: 0,
    },
  );
  assert.equal(before.localFrame, 11);
  assert.ok(cut.globalTimeSec > before.globalTimeSec, '切镜头后全局时间持续递增');
  assert.equal(cut.localTimeSec, 0);
});

test('resolveFrameContext 的 steppedFrame 支持一拍三', () => {
  assert.equal(resolveFrameContext(timelineStep3, 0).steppedFrame, 0);
  assert.equal(resolveFrameContext(timelineStep3, 2).steppedFrame, 0);
  assert.equal(resolveFrameContext(timelineStep3, 3).steppedFrame, 3);
  assert.equal(resolveFrameContext(timelineStep3, 14).steppedFrame, 0, '切镜头后局部步进从 0 起算');
  assert.equal(resolveFrameContext(timelineStep3, 17).steppedFrame, 3);
  assert.equal(resolveFrameContext(timeline, 17).steppedFrame, 5, '默认 step=1 时等于镜头局部帧');
});

// ───────────────────────── 采样与确定性 ─────────────────────────

test('sampleFrameState 产出完整契约字段并深冻结', () => {
  const state = sample(20);
  assert.equal(state.format, FRAME_STATE_FORMAT);
  assert.equal(state.frame, 20);
  assert.equal(state.shotId, 'shot1');
  assert.deepEqual(Object.keys(state).sort(), [
    'actors', 'camera', 'clock', 'format', 'frame', 'lights', 'look', 'overlay', 'shotId', 'world',
  ]);
  assert.equal(state.clock.localFrame, 8);
  assert.deepEqual(state.camera.rotationQuat, [0, 0, 0, 1]);
  assert.deepEqual(state.actors.map(a => a.id), ['girl', 'kun'], 'actors 按 id 排序');
  assert.deepEqual(state.lights.map(l => l.id), ['fill', 'key'], 'lights 按 id 排序');
  assert.deepEqual(state.actors.find(a => a.id === 'kun').scale, [1, 1, 1], '标量 scale 规范成 vec3');
  assert.ok(Object.isFrozen(state) && Object.isFrozen(state.actors) && Object.isFrozen(state.actors[0]));
  assert.ok(Object.isFrozen(state.clock) && Object.isFrozen(state.overlay.title));
});

test('同一帧顺序、倒序、随机跳帧采样的 FrameState 与 stateHash 逐字相同', () => {
  const frames = [...Array(timeline.totalFrames).keys()];
  const jumps = [47, 0, 12, 30, 11, 13, 29, 31, 5, 40, 1, 46];
  const forward = frames.map(f => [f, sample(f), hashFrameState(sample(f))]);
  const backward = [...frames].reverse().map(f => [f, sample(f), hashFrameState(sample(f))]);
  const random = jumps.map(f => [f, sample(f), hashFrameState(sample(f))]);
  const byFrame = new Map(forward.map(([f, state, hash]) => [f, { state, hash }]));
  for (const [f, state, hash] of [...backward, ...random]) {
    assert.deepEqual(state, byFrame.get(f).state, `帧 ${f} 的 FrameState 必须深度相等`);
    assert.equal(hash, byFrame.get(f).hash, `帧 ${f} 的 stateHash 必须逐字相同`);
  }
  assert.equal(new Set(forward.map(([, , hash]) => hash)).size, timeline.totalFrames, '不同帧的哈希互不相同');
  for (const [, , hash] of forward) assert.match(hash, /^[0-9a-f]{64}$/);
});

test('切镜头不重启持续相位：全局时间单调递增', () => {
  let last = -1;
  for (let f = 0; f < timeline.totalFrames; f += 1) {
    const ctx = resolveFrameContext(timeline, f);
    assert.ok(ctx.globalTimeSec > last);
    last = ctx.globalTimeSec;
  }
  const cut = sample(12);
  assert.equal(cut.clock.localFrame, 0);
  assert.equal(cut.clock.globalTimeSec, 0.5);
  assert.equal(cut.actors.find(a => a.id === 'kun').posePhase, 12 / 24, '持续游动相位用全局帧');
});

test('canonicalizeFrameState 对键插入顺序与 -0 稳定', () => {
  const a = sample(7);
  const b = JSON.parse(JSON.stringify(a));
  const reordered = {};
  for (const key of Object.keys(b).reverse()) reordered[key] = b[key];
  reordered.camera = { far: 200, near: 0.1, fovDeg: 35, rotationQuat: [0, 0, 0, 1], position: b.camera.position };
  assert.equal(canonicalizeFrameState(reordered), canonicalizeFrameState(a));
  assert.equal(hashFrameState(reordered), hashFrameState(a));
  const negativeZero = JSON.parse(JSON.stringify(a));
  negativeZero.camera.position = [-0, 0, 6];
  const positiveZero = JSON.parse(JSON.stringify(a));
  positiveZero.camera.position = [0, 0, 6];
  assert.equal(hashFrameState(negativeZero), hashFrameState(positiveZero));
  assert.ok(!canonicalizeFrameState(negativeZero).includes('-0'));
});

test('sampleFrameState 拒绝原型污染键、NaN/Infinity 与畸形数值', () => {
  const bad = patch => sampleFrameState({ timeline, frame: 5, sampler: ctx => patch(sampler(ctx)) });
  assert.throws(() => bad(s => ({ ...s, world: JSON.parse('{"__proto__":{"polluted":true}}') })), /原型污染键/);
  assert.throws(() => bad(s => ({ ...s, look: JSON.parse('{"constructor":1}') })), /原型污染键/);
  assert.throws(() => bad(s => ({ ...s, overlay: JSON.parse('{"prototype":1}') })), /原型污染键/);
  assert.throws(() => bad(s => ({ ...s, world: { fog: NaN } })), /有限数/);
  assert.throws(() => bad(s => ({ ...s, look: { ink: Infinity } })), /有限数/);
  assert.throws(() => bad(s => ({ ...s, world: { fog: -Infinity } })), /有限数/);
  assert.throws(() => bad(s => ({ ...s, camera: { ...s.camera, rotationQuat: [0, 0, 0, 0] } })), /单位四元数/);
  assert.throws(() => bad(s => ({ ...s, camera: { ...s.camera, rotationQuat: [0, 0, 0] } })), /长度 4/);
  assert.throws(() => bad(s => ({ ...s, camera: { ...s.camera, position: [1, 2] } })), /长度 3/);
  assert.throws(() => bad(s => ({ ...s, camera: { ...s.camera, near: 10, far: 10 } })), /near < far/);
  assert.throws(() => bad(s => ({ ...s, camera: { ...s.camera, near: 0, far: 10 } })), /near < far/);
  assert.throws(() => bad(s => ({ ...s, actors: [{ ...s.actors[0], id: 'x' }, { ...s.actors[0], id: 'x' }] })), /重复/);
  assert.throws(() => bad(s => ({ ...s, lights: [{ id: 'k', intensity: NaN }] })), /有限数/);
  assert.throws(() => bad(s => ({ ...s, overlay: { nested: undefined } })), /不支持的类型/);
  assert.throws(() => bad(s => ({ ...s, world: new Map() })), /纯对象/);
  assert.throws(() => bad(s => ({ ...s, camera: null })), /camera 必须是对象/);
  assert.throws(() => sampleFrameState({ timeline, frame: 5, sampler: null }), /sampler 必须是函数/);
  assert.throws(() => sampleFrameState({ timeline, frame: 5, sampler: () => 3 }), /sampler 返回值/);
  assert.equal({}.polluted, undefined, '原型未被污染');
});

test('hashFrameState 拒绝畸形 FrameState（Fail-Closed）', () => {
  const state = sample(3);
  assert.throws(() => hashFrameState({ ...state, format: 'frame-state/0.2' }), /format/);
  assert.throws(() => hashFrameState({ ...state, frame: 4 }), /clock.globalFrame/);
  assert.throws(() => hashFrameState({ ...state, shotId: 'other' }), /clock.shotId/);
  assert.throws(() => hashFrameState(null), /state 必须是对象/);
  assert.throws(() => hashFrameState({ ...state, clock: { ...state.clock, globalTimeSec: NaN } }), /有限数/);
});

// ───────────────────────── 后端适配 ─────────────────────────

function makeTarget() {
  const vec = () => ({ x: 0, y: 0, z: 0, w: 0, set(...v) { [this.x, this.y, this.z, this.w] = [v[0], v[1], v[2], v[3] ?? 0]; } });
  return {
    camera: { position: vec(), quaternion: vec(), fov: 0, near: 0, far: 0, projectionCalls: 0, updateProjectionMatrix() { this.projectionCalls += 1; } },
    actors: new Map([
      ['kun', { position: vec(), quaternion: vec(), scale: vec(), posePhase: 0 }],
      ['girl', { position: vec(), quaternion: vec(), scale: vec(), posePhase: 0 }],
    ]),
    lights: new Map([
      ['key', { position: vec(), quaternion: vec(), color: vec(), intensity: 0 }],
      ['fill', { position: vec(), quaternion: vec(), intensity: 0 }],
    ]),
    world: {},
    look: {},
    overlay: {},
  };
}

test('applyFrameState 写入后端目标且不改动上游 FrameState', () => {
  const state = sample(20);
  const before = canonicalizeFrameState(state);
  const target = makeTarget();
  const returned = applyFrameState(target, state);
  assert.equal(returned, target);
  assert.deepEqual([target.camera.position.x, target.camera.position.y], [state.camera.position[0], state.camera.position[1]]);
  assert.equal(target.camera.fov, 35);
  assert.equal(target.camera.near, 0.1);
  assert.equal(target.camera.far, 200);
  assert.equal(target.camera.projectionCalls, 1);
  assert.equal(target.actors.get('kun').posePhase, state.actors.find(a => a.id === 'kun').posePhase);
  assert.deepEqual([target.lights.get('key').intensity, target.lights.get('fill').intensity], [2.5, 0.4]);
  assert.equal(target.world.background, '#0b1a2b');
  assert.equal(target.look.style, 'beiming-original@v1');
  assert.equal(target.overlay.designWidth, 1920);
  assert.equal(canonicalizeFrameState(state), before, '上游 FrameState 不可变');
  assert.throws(() => { state.camera.position[0] = 99; }, TypeError);
  assert.throws(() => { state.actors.push({}); }, TypeError);
});

test('sceneScale 尺度换算只发生在适配器层', () => {
  const state = sample(20);
  const before = canonicalizeFrameState(state);
  const target = makeTarget();
  const adapter = createBackendAdapter('three', { sceneScale: 20 });
  adapter.apply(target, state);
  assert.equal(target.camera.position.x, state.camera.position[0] * 20);
  assert.equal(target.actors.get('kun').position.x, state.actors.find(a => a.id === 'kun').position[0] * 20);
  assert.deepEqual([target.actors.get('girl').scale.x, target.actors.get('girl').scale.y], [1, 1], 'scale 不随场景尺度换算');
  assert.equal(canonicalizeFrameState(state), before, '尺度换算不污染上游 FrameState');
});

test('applyFrameState 对非法目标与畸形状态 Fail-Closed', () => {
  const state = sample(20);
  assert.throws(() => applyFrameState(null, state), /target 必须是非空对象/);
  assert.throws(() => applyFrameState([], state), /target 必须是非空对象/);
  assert.throws(() => applyFrameState({}, state), /没有任何可应用的槽位/);
  assert.throws(() => applyFrameState({ camera: 5 }, state), /target.camera/);
  assert.throws(() => applyFrameState({ actors: new Map() }, state), /缺少 girl/);
  assert.throws(() => applyFrameState({ actors: 7 }, state), /target.actors/);
  assert.throws(() => applyFrameState({ world: 'x' }, state), /target.world/);
  assert.throws(() => applyFrameState({ camera: makeTarget().camera }, { ...state, format: 'x' }), /format/);
  assert.throws(() => applyFrameState({ camera: makeTarget().camera }, { ...state, frame: 21 }), /clock.globalFrame/);
  assert.throws(() => applyFrameState({ camera: makeTarget().camera }, state, { sceneScale: 0 }), /sceneScale/);
  assert.throws(() => applyFrameState({ camera: makeTarget().camera }, state, { sceneScale: NaN }), /sceneScale/);
});

test('createBackendAdapter 只接受已声明的后端', () => {
  assert.equal(createBackendAdapter('three').backend, 'three');
  assert.equal(createBackendAdapter('offscreen-webgpu').backend, 'offscreen-webgpu');
  assert.equal(createBackendAdapter('three').sceneScale, 1);
  assert.throws(() => createBackendAdapter('raea'), /未声明的后端/);
  assert.throws(() => createBackendAdapter(undefined), /未声明的后端/);
  assert.throws(() => createBackendAdapter('three', { sceneScale: -1 }), /sceneScale/);
});

// ───────────────────────── 旧作品兼容适配 ─────────────────────────

test('createLegacyFilmAdapter 保留 update(t,f) 语义并恢复 Euler 顺序', () => {
  const calls = [];
  const object = { rotation: { order: 'XYZ' } };
  const film = {
    update(t, f) { calls.push(['update', t, f]); object.rotation.order = 'ZYX'; },
    look(t) { calls.push(['look', t]); object.rotation.order = 'YXZ'; },
    render(ctx) { calls.push(['render', ctx.globalFrame]); },
  };
  const adapter = createLegacyFilmAdapter(film, { objects: [object] });
  const ctx = resolveFrameContext(timeline, 20);
  adapter.runFrame(ctx);
  assert.deepEqual(calls, [['update', 20 / 24, 8], ['look', 20 / 24], ['render', 20]]);
  assert.equal(object.rotation.order, 'XYZ', 'look 之后 Euler 顺序被显式恢复');
  calls.length = 0;
  adapter.update(0.25, 6);
  assert.deepEqual(calls, [['update', 0.25, 6]]);
  assert.equal(object.rotation.order, 'XYZ', 'update 之后 Euler 顺序也被恢复');
  const order = adapter.guardRotationOrder(() => { object.rotation.order = 'ZXY'; return 'ok'; });
  assert.equal(order, 'ok');
  assert.equal(object.rotation.order, 'XYZ');
  assert.equal(adapter.look(1), undefined);
});

test('createLegacyFilmAdapter 对非法作品与非法旋转对象 Fail-Closed', () => {
  assert.throws(() => createLegacyFilmAdapter(null), /film.update/);
  assert.throws(() => createLegacyFilmAdapter({}), /film.update/);
  assert.throws(() => createLegacyFilmAdapter({ update() {} }, { objects: [{}] }), /rotation.order/);
  assert.throws(() => createLegacyFilmAdapter({ update() {} }, { objects: 'x' }), /objects 必须是数组/);
  const adapter = createLegacyFilmAdapter({ update() {} });
  assert.throws(() => adapter.guardRotationOrder(null), /fn 必须是函数/);
  assert.throws(() => adapter.runFrame({ globalFrame: 1, localFrame: 0, globalTimeSec: NaN }), /有限数/);
  assert.throws(() => adapter.runFrame({ globalFrame: 1.5, localFrame: 0, globalTimeSec: 0 }), /安全整数/);
  assert.throws(() => adapter.runFrame(null), /ctx 必须是对象/);
  assert.equal(adapter.look(0), undefined, '没有 look 的作品不报错');
  assert.equal(adapter.render({}), undefined, '没有 render 的作品不报错');
});
