// 画面底层五个目录（core / form / stage / paint / overlay）的边界与确定性回归测试（Node，不开浏览器）：
//   · core/tempo：原型键隔离与非法节拍参数校验；
//   · form/loft：TypedArray 属性封口、unwrap 奇数步数与短区间、axisStations 单点退化；
//   · form/curves：空点列、非正圈数、不足两点的旋涡拼接与非正步距方旋涡；
//   · stage/motion、deck-audio、deck-ui：零段贝塞尔、垂直航向退化、部分更新分轨保留音量、销毁清理提示定时器；
//   · paint/affine、curve、path、watercolor、strand、ink、brushwork：矩阵校验与 chain、步距防死循环、大距离投影、退化多边形与画布状态恢复；
//   · overlay/kinetic、widgets、brush、text、skeleton：原型键防绕过、负圆角与多圈角度断弧、空笔画与零长飞白、嵌套 collect 恢复、小掩码梯度不越界。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createTempo } from '../../engine/core/tempo.js';
import { createNoise2D } from '../../engine/core/noise.js';
import { mulberry } from '../../engine/core/math.js';
import { brushOutline } from '../../engine/core/stroke.js';

import { profileBody, axisStations, loftRings, unwrap } from '../../engine/form/loft.js';
import { catmull, spiral, withSpiral, squareSpiral } from '../../engine/form/curves.js';

import { headingQuat, integratePath, bezierPoints } from '../../engine/stage/motion.js';
import { createDeckAudio } from '../../engine/stage/deck-audio.js';
import { createDeckUI } from '../../engine/stage/deck-ui.js';

import { asMatrix, apply, chain, mul, translate } from '../../engine/paint/affine.js';
import { catmullRom, spanPoints, project } from '../../engine/paint/curve.js';
import { samplePath, polyPath } from '../../engine/paint/path.js';
import { wetPolygonLayers, flowHatch, ridgeField } from '../../engine/paint/watercolor.js';
import { strandSpine, strandOutline } from '../../engine/paint/strand.js';
import { createInk } from '../../engine/paint/ink.js';
import { dryRuns } from '../../engine/paint/brushwork.js';

import { glyphState, drawKinetic, quantizeP } from '../../engine/overlay/kinetic.js';
import { roundRect, arcGap } from '../../engine/overlay/widgets.js';
import { buildBrushGlyph, paintBrushGlyph } from '../../engine/overlay/brush.js';
import { createOverlay } from '../../engine/overlay/text.js';
import { alignMediansToMask } from '../../engine/overlay/skeleton.js';

// ── engine/core/tempo.js ──────────────────────────────────────────────────

test('tempo：createTempo 拒绝原型键段落名并校验 fps / bpm / meter', () => {
  const tempo = createTempo([{ id: 'A', t0: 0, bpm: 120, meter: 4 }], { fps: 24 });
  for (const protoKey of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    assert.throws(() => tempo.beat(protoKey), /没有段落/, `beat(${protoKey}) 应报错而非命中原型属性`);
    assert.throws(() => tempo.at(protoKey, 1, 1), /没有段落/, `at(${protoKey}) 应报错`);
    assert.throws(() => tempo.framesPerBeat(protoKey), /没有段落/, `framesPerBeat(${protoKey}) 应报错`);
  }
  assert.throws(() => createTempo([{ id: 'A', t0: 0, bpm: 0, meter: 4 }]), TypeError);
  assert.throws(() => createTempo([{ id: 'A', t0: 0, bpm: 120, meter: 0 }]), TypeError);
  assert.throws(() => createTempo([{ id: 'A', t0: 0, bpm: 120, meter: 4 }], { fps: 0 }), TypeError);
  assert.throws(() => createTempo([{ id: 'A', t0: 0, bpm: 120, meter: 4 }], { fps: NaN }), TypeError);
});

// ── engine/form/loft.js ───────────────────────────────────────────────────

test('loft：loftRings 接受 TypedArray 顶点属性且带封口不抛错', () => {
  const ring = x => [
    new THREE.Vector3(x, 1, 0),
    new THREE.Vector3(x, 0, 1),
    new THREE.Vector3(x, -1, 0),
    new THREE.Vector3(x, 0, -1),
  ];
  const rings = [ring(0), ring(1)];
  const aTag = new Float32Array(8).fill(0.5);
  const g = loftRings(rings, {
    startCap: { p: new THREE.Vector3(-0.2, 0, 0) },
    endCap: { p: new THREE.Vector3(1.2, 0, 0), attr: { aTag: 1 } },
    attrs: { aTag: { data: aTag, size: 1 } },
  });
  assert.equal(g.attributes.aTag.count, 10);
  assert.equal(g.attributes.aTag.getX(8), 0.5);
  assert.equal(g.attributes.aTag.getX(9), 1);
});

test('loft：unwrap 校验偶数步数 M 且单站位短区间不产出 NaN；axisStations 处理 n=1', () => {
  assert.deepEqual(axisStations(-2, 2, 1), [-2]);
  assert.deepEqual(axisStations(-2, 2, 0), []);

  const body = profileBody({
    xs: [-2, 0, 2],
    top: [0.2, 0.5, 0.2],
    bottom: [-0.2, -0.5, -0.2],
    width: [0.1, 0.4, 0.1],
    exp: [2, 2],
  });
  assert.throws(() => unwrap(body, -1, 1, 15), TypeError, '奇数 M 应明确拒绝而非产出全 NaN 表');
  assert.throws(() => unwrap(body, -1, 1, 0), TypeError, '非正 M 应明确拒绝');

  const uShort = unwrap(body, 0, 0.4, 16);
  assert.ok(Number.isFinite(uShort.Ux(0.2)), `短区间 Ux 应有限，实际 ${uShort.Ux(0.2)}`);
  assert.ok(Number.isFinite(uShort.sX(0.2, 0.3)), `短区间 sX 应有限，实际 ${uShort.sX(0.2, 0.3)}`);
  assert.ok(Number.isFinite(uShort.xU(0)), `短区间 xU 应有限，实际 ${uShort.xU(0)}`);
});

// ── engine/form/curves.js ─────────────────────────────────────────────────

test('curves：空输入、非正圈数、过短折线与非正方旋涡步距安全处理', () => {
  assert.deepEqual(catmull([], 8, false), []);
  assert.deepEqual(catmull([], 8, true), []);
  assert.throws(() => catmull([[0, 0], [1, 1]], 0), TypeError);

  assert.deepEqual(spiral(0, 0, 10, 0), []);
  assert.deepEqual(spiral(0, 0, 10, -2), []);
  assert.deepEqual(spiral(0, 0, 0, 2), []);

  assert.throws(() => withSpiral([[0, 0]], [1, 1], 2), TypeError);
  assert.throws(() => squareSpiral(0, 10, 0, 10, 0), TypeError);
  assert.throws(() => squareSpiral(0, 10, 0, 10, -1), TypeError);
});

// ── engine/stage/motion.js & deck-audio.js & deck-ui.js ───────────────────

test('stage/motion：bezierPoints 校验段数；headingQuat 垂直航向不退化；integratePath 不受外部修改 p0 影响', () => {
  const a = new THREE.Vector3(0, 0, 0);
  const b = new THREE.Vector3(1, 0, 0);
  const c = new THREE.Vector3(2, 1, 0);
  const d = new THREE.Vector3(3, 1, 0);
  assert.throws(() => bezierPoints(a, b, c, d, 0), TypeError);
  assert.throws(() => bezierPoints(a, b, c, d, -3), TypeError);

  for (const dir of [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0)]) {
    const q = headingQuat(dir, 0);
    assert.ok(Number.isFinite(q.x) && Number.isFinite(q.y) && Number.isFinite(q.z) && Number.isFinite(q.w));
    assert.ok(Math.abs(q.length() - 1) < 1e-6, '垂直航向四元数仍应为单位四元数');
    const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    assert.ok(fwd.distanceTo(dir) < 1e-6, `本地 +X 应指向航向 ${dir.toArray()}，实际 ${fwd.toArray()}`);
  }

  const p0 = new THREE.Vector3(1, 2, 3);
  const at = integratePath(p0, () => new THREE.Vector3(1, 0, 0), () => 2, { t0: 0, steps: 4, fps: 24 });
  p0.set(99, 99, 99);
  assert.deepEqual(at(0).toArray(), [1, 2, 3], '修改调用方 p0 不应污染已积分轨迹起点');
  assert.throws(() => integratePath(new THREE.Vector3(), () => new THREE.Vector3(1, 0, 0), () => 1, { steps: 4, fps: 0 }), TypeError);
  assert.throws(() => integratePath(new THREE.Vector3(), () => new THREE.Vector3(1, 0, 0), () => 1, { steps: -1, fps: 24 }), TypeError);
});

test('stage/deck-audio：部分更新已有分轨（不传 volume）时保留原音量', () => {
  const audio = createDeckAudio();
  audio.setStem('pad', { name: '和声', buffer: { duration: 10 }, volume: 0.45 });
  audio.setStem('pad', { buffer: { duration: 20 } });
  const [st] = audio.getStemsState();
  assert.equal(st.volume, 0.45, '更新 buffer 不应把原音量重置成 1');
  assert.equal(st.name, '和声');
});

test('stage/deck-ui：dispose 清理未到期的 toast 定时器，清空分轨后同步清空 stemDom', t => {
  const makeNode = () => {
    const cls = new Set();
    const node = {
      className: '',
      textContent: '',
      style: {},
      dataset: {},
      children: [],
      removed: false,
      classList: {
        add(c) { cls.add(c); },
        remove(c) { cls.delete(c); },
        contains(c) { return cls.has(c); },
        toggle(c, on) { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); },
      },
      addEventListener() {},
      querySelector() { return makeNode(); },
      querySelectorAll() { return []; },
      replaceChildren(...items) { this.children = items; },
      append(...items) { this.children.push(...items); },
      appendChild(item) { this.children.push(item); return item; },
      remove() { this.removed = true; },
      attachShadow() { return makeNode(); },
    };
    return node;
  };

  const prevDoc = globalThis.document;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;
  const body = makeNode();
  const activeTimers = new Map();
  let nextTimerId = 1;

  globalThis.document = {
    body,
    createElement() { return makeNode(); },
  };
  globalThis.setTimeout = (fn) => {
    const id = nextTimerId++;
    activeTimers.set(id, fn);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    activeTimers.delete(id);
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
  });

  const deck = { model: { toggleVo: () => true, seekFrame() {} } };
  let stems = [{ id: 'pad', name: '和声', muted: false, soloed: false, volume: 1 }];
  const audio = { getStemsState: () => stems, toggleMuteStem() {}, toggleSoloStem() {}, setVoEnabled() {} };
  const ui = createDeckUI(deck, audio);
  const snap = {
    chapterIndex: 0, totalChapters: 1, autoMode: false, chapter: { id: 'S1', name: '一', in: 0, note: '' },
    beat: { name: '拍' }, tier: 'full', tierLocked: false, time: 0, dur: 1, frame: 0, progress: 0,
    totalBeats: 1, totalFrames: 24, beats: [{ frame: 0 }], chapters: [{ id: 'S1', index: 0, name: '一', in: 0, note: '' }],
    fps: 24, voEnabled: false, muted: false, note: '',
  };
  ui.update(snap);
  stems = [];
  ui.update(snap);
  ui.toast('降档提示');
  assert.equal(activeTimers.size, 1);
  ui.dispose();
  assert.equal(activeTimers.size, 0, 'dispose 必须清理仍在排队的 toast 定时器');
});

// ── engine/paint/affine.js ────────────────────────────────────────────────

test('paint/affine：asMatrix 拒绝字符串与缺字段对象；chain 支持 0/1 参并校验输入', () => {
  for (const bad of ['abcdef', null, undefined, { a: 1, f: 2 }, { a: 1, b: '0', c: 0, d: 1, e: 0, f: 0 }]) {
    assert.throws(() => asMatrix(bad), TypeError, `asMatrix 应拒绝 ${JSON.stringify(bad)}`);
  }
  assert.throws(() => mul(null, translate(1, 2)), TypeError);
  assert.throws(() => apply('abcdef', [1, 2]), TypeError);
  assert.deepEqual(chain(), [1, 0, 0, 1, 0, 0]);
  assert.deepEqual(chain({ a: 1, b: 0, c: 0, d: 1, e: 5, f: 6 }), [1, 0, 0, 1, 5, 6]);
  assert.throws(() => chain('abcdef'), TypeError);
});

// ── engine/paint/curve.js ─────────────────────────────────────────────────

test('paint/curve：spanPoints 拒绝非正步距；project 不受 1e9 平方距离上限截断；catmullRom 校验输入', () => {
  const sp = catmullRom([[0, 0], [100, 0]], 4);
  for (const bad of [NaN, Infinity, 0, -1]) {
    assert.throws(() => spanPoints(sp, 0, 10, bad, () => 0.5), TypeError, `step=${String(bad)}`);
  }
  const [dist, at, side] = project(sp, 50, 40000);
  assert.ok(Math.abs(dist - 40000) < 1e-6, `距离超过 sqrt(1e9) 时仍应返回真实距离 40000，实际 ${dist}`);
  assert.ok(Math.abs(at - 50) < 1e-6);
  assert.equal(side, 1);

  const single = { pts: [[10, 20]], L: [0], total: 0 };
  const [sd, sa] = project(single, 13, 24);
  assert.ok(Math.abs(sd - 5) < 1e-9 && sa === 0);

  assert.deepEqual(catmullRom([], 4), { pts: [], L: [], total: 0 });
  assert.throws(() => catmullRom([[0, 0], [10, 0]], 0), TypeError);
});

// ── engine/paint/path.js ──────────────────────────────────────────────────

test('paint/path：samplePath 拒绝非正或非有限 step；polyPath 空数组返回空', () => {
  const cmds = [['M', 0, 0], ['L', 10, 0]];
  for (const bad of [-1, NaN, Infinity, 0]) {
    assert.throws(() => samplePath(cmds, bad), TypeError, `samplePath step=${String(bad)}`);
  }
  assert.deepEqual(polyPath([]), []);
});

// ── engine/paint/watercolor.js ────────────────────────────────────────────

test('paint/watercolor：flowHatch 拒绝非正 spacing / stepLen；wetPolygonLayers 退化多边形返回空数组', () => {
  const sq = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const field = ridgeField({ seed: 1 });
  for (const bad of [NaN, Infinity, 0, -4]) {
    assert.throws(() => flowHatch(sq, field, { spacing: bad }), TypeError, `spacing=${String(bad)}`);
    assert.throws(() => flowHatch(sq, field, { stepLen: bad }), TypeError, `stepLen=${String(bad)}`);
  }
  assert.deepEqual(wetPolygonLayers(null, { layers: 5 }), []);
  assert.deepEqual(wetPolygonLayers([[0, 0], [10, 0]], { layers: 5 }), []);
});

// ── engine/paint/strand.js & ink.js & brushwork.js ────────────────────────

test('paint/strand、ink、brushwork：校验非法分段、噪声函数、画布异常恢复与笔宽边界', () => {
  const noise = createNoise2D(mulberry(7));
  const strand = { r: [0, 0], a: 0, len: 20, b: 10, amp: 5, f: 1, ph: 0, w: 4, thin: false };
  assert.throws(() => strandSpine(strand, 0, 0, noise, { n: 0, stretch: 0, wave: [1, 1, 1], drift: [1, 1, 1], sway: 1 }), TypeError);
  assert.deepEqual(strandOutline([[10, 20, 0]], strand), []);
  assert.deepEqual(strandOutline([], strand), []);

  assert.throws(() => createInk(), TypeError);
  assert.throws(() => createInk(null), TypeError);

  // createInk.line 在 fill 抛错时也应恢复 globalAlpha 与 fillStyle
  const origPath2D = globalThis.Path2D;
  globalThis.Path2D = class FakePath2D {
    moveTo() {}
    quadraticCurveTo() {}
    closePath() {}
  };
  try {
    const ink = createInk(noise);
    const g = {
      globalAlpha: 0.75,
      fillStyle: '#123456',
      fill() { throw new Error('画布填充失败'); },
    };
    assert.throws(
      () => ink.line(g, [[0, 0], [10, 0], [20, 0], [30, 0]], { px: v => v, alpha: 0.5, color: '#ffffff' }),
      /画布填充失败/,
    );
    assert.equal(g.globalAlpha, 0.75, '异常后 globalAlpha 应还原');
    assert.equal(g.fillStyle, '#123456', '异常后 fillStyle 应还原');
  } finally {
    if (origPath2D === undefined) delete globalThis.Path2D; else globalThis.Path2D = origPath2D;
  }

  const { spine } = brushOutline([[0, 0, 0.5], [40, 0, 0.5], [80, 0, 0.5]], { size: 12 });
  assert.throws(() => dryRuns(spine, { size: 0, dry: 0.6, noise }), TypeError);
  assert.throws(() => dryRuns(spine, { size: 12, dry: 0.6, noise: null }), TypeError);
});

// ── engine/overlay/kinetic.js ─────────────────────────────────────────────

test('overlay/kinetic：拒绝原型键动效名；quantizeP 校验非正 dur 与非法 hold', () => {
  for (const protoKey of ['toString', 'constructor', 'valueOf']) {
    assert.throws(() => glyphState(protoKey, { p: 0.5 }), /不认识的动效/, `glyphState(${protoKey}) 应报错`);
    assert.throws(() => drawKinetic({}, [], { effect: protoKey, p: 0.5 }), /不认识的动效/, `drawKinetic(${protoKey}) 应报错`);
  }
  assert.throws(() => quantizeP({ p: 0.5, dur: 0, hold: 2, fps: 24 }), TypeError);
  assert.throws(() => quantizeP({ p: 0.5, dur: -1, hold: 2, fps: 24 }), TypeError);
  assert.throws(() => quantizeP({ p: 0.5, dur: 1, hold: -2, fps: 24 }), TypeError);
  assert.throws(() => quantizeP({ p: 0.5, dur: 1, hold: NaN, fps: 24 }), TypeError);
});

// ── engine/overlay/widgets.js ─────────────────────────────────────────────

test('overlay/widgets：roundRect 钳制负半径；arcGap 支持任意旋转圈数的断口与非正 gh', () => {
  const radii = [];
  const ctx = {
    moveTo() {},
    arcTo(_x1, _y1, _x2, _y2, r) { radii.push(r); },
    closePath() {},
  };
  roundRect(ctx, 0, 0, 100, 50, -8);
  assert.ok(radii.every(r => r >= 0), `arcTo 半径不得为负：${radii}`);

  const arcs = [];
  const actx = {
    moveTo() {},
    arc(_x, _y, _R, u, v) { arcs.push([u, v]); },
  };
  // gc 旋转超过 2 圈后仍应在 π 处断开
  arcGap(actx, 0, 0, 50, 0, Math.PI * 2, Math.PI * 5, 0.2);
  assert.equal(arcs.length, 2, `旋转超过 2 圈后仍应切出两段弧，实际 ${JSON.stringify(arcs)}`);
  assert.ok(Math.abs(arcs[0][1] - (Math.PI - 0.2)) < 1e-6);
  assert.ok(Math.abs(arcs[1][0] - (Math.PI + 0.2)) < 1e-6);

  // gh <= 0 不应反向裁切
  const arcsNoGap = [];
  arcGap({ moveTo() {}, arc(_x, _y, _R, u, v) { arcsNoGap.push([u, v]); } }, 0, 0, 50, 0, Math.PI * 2, 1, -0.2);
  assert.equal(arcsNoGap.length, 1);
  assert.deepEqual(arcsNoGap[0], [0, Math.PI * 2]);
});

// ── engine/overlay/brush.js & text.js & skeleton.js ───────────────────────

test('overlay/brush：空 strokes 校验、零长笔画飞白不产出全零与过密间隙不出现倒流时间', t => {
  const makeMemCanvas = () => {
    let w = 0, h = 0, px = new Uint8ClampedArray(0);
    const ctx = {
      font: '', textAlign: 'start', textBaseline: 'alphabetic', fillStyle: '#000',
      createImageData: (W, H) => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4) }),
      putImageData() {},
      clearRect() {},
      getImageData: (x, y, W, H) => ({ width: W, height: H, data: Uint8ClampedArray.from(px) }),
      fillText(_ch, cx, cy) {
        const o = (Math.floor(cy) * w + Math.floor(cx)) * 4;
        px[o] = px[o + 1] = px[o + 2] = px[o + 3] = 255;
      },
    };
    return {
      get width() { return w; }, set width(v) { w = v; px = new Uint8ClampedArray(w * h * 4); },
      get height() { return h; }, set height(v) { h = v; px = new Uint8ClampedArray(w * h * 4); },
      getContext: () => ctx,
    };
  };
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: () => makeMemCanvas() };
  t.after(() => { if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc; });

  assert.throws(
    () => buildBrushGlyph('一', { font: '20px sans-serif', size: 20, strokes: [], span: [0, 1] }),
    /strokes/,
  );

  // 零长笔画带 dry > 0 时 dry 系数不应因 0/0 NaN 全清零
  const zeroLen = buildBrushGlyph('点', {
    font: '20px sans-serif', size: 20,
    strokes: [[[0, 0], [0, 0]]],
    span: [0, 1],
    dry: [0.8],
  });
  assert.ok(zeroLen.dry.length > 0 && zeroLen.dry[0] > 0, `零长笔画飞白系数不应坍成 0，实际 ${zeroLen.dry[0]}`);

  // 间隙总额超过 span 时各笔起止时间仍应满足 t0 <= t1 且单调推进
  const crowded = buildBrushGlyph('多', {
    font: '20px sans-serif', size: 20,
    strokes: Array.from({ length: 6 }, (_, i) => [[-0.2, -0.2 + i * 0.08], [0.2, -0.2 + i * 0.08]]),
    span: [0, 0.04],
    gap: 0.02,
  });
  for (let i = 0; i < crowded.strokes.length; i++) {
    const st = crowded.strokes[i];
    assert.ok(st.t1 >= st.t0, `第 ${i} 笔 t1=${st.t1} 不应早于 t0=${st.t0}`);
    if (i > 0) assert.ok(st.t0 >= crowded.strokes[i - 1].t1 - 1e-12, '相邻两笔时间应单调不倒流');
  }

  // paintBrushGlyph 拒绝非正 edge
  assert.throws(() => paintBrushGlyph(crowded, 0.5, { edge: 0 }), TypeError);
  assert.throws(() => paintBrushGlyph(crowded, 0.5, { edge: -0.05 }), TypeError);
});

test('overlay/text：嵌套 O.collect 恢复外层 draw 与 out，不丢外层记录', () => {
  const O = createOverlay({ ink: [255, 255, 255], glow: [0, 0, 0], halo: [0, 0, 0], fill: [0, 0, 0] });
  const outer = O.collect(() => {
    O.rec('before', '前', 0, 0, 10, 10, 1);
    const inner = O.collect(() => {
      O.rec('in', '内', 10, 10, 20, 20, 1);
    });
    assert.equal(inner.length, 1);
    assert.equal(O.draw, false, '内层 collect 结束后外层仍应处于只量不画状态');
    O.rec('after', '后', 20, 20, 30, 30, 1);
  });
  assert.deepEqual(outer.map(r => r.id), ['before', 'after']);
  assert.equal(O.draw, true);
  assert.equal(O.out, null);
});

test('overlay/skeleton：alignMediansToMask 在极小掩码（W < 3 或 H < 3）下不越界产出 NaN', () => {
  const res = alignMediansToMask(
    [[[0, 0], [100, 100]]],
    new Uint8Array([1, 1, 1, 1]),
    2,
    2,
    { emSize: 2, snapSteps: 3 },
  );
  assert.equal(res.strokes.length, 1);
  for (const pt of res.strokes[0]) {
    assert.ok(Number.isFinite(pt[0]) && Number.isFinite(pt[1]), `极小掩码坐标应有限，实际 ${JSON.stringify(pt)}`);
  }
});
