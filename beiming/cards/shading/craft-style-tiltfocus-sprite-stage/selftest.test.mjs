import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fontInfo } from '../../../../tools/fonts/sfnt.mjs';
import { mat4, projectPerspective } from '../../_style-lib/math3d.mjs';
import { makeTestCtx, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import * as compMod from './comp.mjs';
import * as evalMod from './evaluate.mjs';

const ID = 'shading.craft-style-tiltfocus-sprite-stage';
const FPS = evalMod.NATIVE_FPS;
const LAST = FPS * evalMod.DURATION_SEC - 1;

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { spriteRate: 5, tiltBlur: 20, bandHalf: 0.2, bloomGain: 1.2, ambientTint: '#334466', practicalTint: '#FF8030' },
  invalidParams: { spriteRate: 99 },
  frames: [30, 300, 540],
});

const at = (f, params = {}) => evalMod.evaluate(makeTestCtx(), params, f, 0).styleState;

test(`${ID}: the sprite holds one drawing for 1/spriteRate s while camera, lights and focus move every frame`, () => {
  for (const rate of [6, 8, 10]) {
    let prev = at(0, { spriteRate: rate });
    let changes = 0;
    for (let f = 1; f <= LAST; f++) {
      const cur = at(f, { spriteRate: rate });
      if (cur.spriteStep === prev.spriteStep) {
        assert.equal(cur.fisher.pose, prev.fisher.pose, `rate ${rate}: frame ${f} keeps the held pose`);
        assert.equal(cur.fisher.blink, prev.fisher.blink);
      } else {
        changes++;
      }
      assert.notDeepEqual(cur.cam.eye, prev.cam.eye, `rate ${rate}: camera moves on frame ${f}`);
      prev = cur;
    }
    // 10 秒里换画的次数等于 画速 × 时长（误差一张）。
    assert.ok(Math.abs(changes - rate * evalMod.DURATION_SEC) <= 1, `rate ${rate}: ${changes} drawing changes`);
  }
  // 走路时四张步态循环，站定后不再出现步态张。
  const walkPoses = new Set();
  for (let f = 0; f <= LAST; f++) {
    const s = at(f);
    if (s.fisher.walking) walkPoses.add(s.fisher.pose);
    else assert.ok(!s.fisher.pose.startsWith('stride'), `frame ${f} standing still uses no stride drawing`);
  }
  assert.deepEqual([...walkPoses].sort(), ['stride0', 'stride1', 'stride2', 'stride3']);
});

test(`${ID}: the camera always looks down at a high three-quarter angle and glides without overshoot`, () => {
  let prevFov = null;
  for (let f = 0; f <= LAST; f += 3) {
    const { cam } = at(f);
    const dx = cam.target[0] - cam.eye[0];
    const dy = cam.target[1] - cam.eye[1];
    const dz = cam.target[2] - cam.eye[2];
    const pitch = (Math.atan2(-dy, Math.hypot(dx, dz)) * 180) / Math.PI;
    assert.ok(pitch > 18 && pitch < 50, `frame ${f}: pitch ${pitch.toFixed(1)} deg stays a high three-quarter view`);
    if (prevFov !== null) assert.ok(cam.fov >= prevFov - 1e-9, 'fov only widens');
    prevFov = cam.fov;
  }
  // 单调插值：每个分量都落在相邻关键帧之间。
  const path = evalMod.glidePath([[0, [0]], [1, [10]], [2, [10.5]], [3, [0]]]);
  for (let t = 0; t <= 3; t += 0.01) {
    const v = path(t)[0];
    assert.ok(v >= -1e-9 && v <= 10.5 + 1e-9, `t=${t.toFixed(2)}: ${v} stays inside the key range`);
  }
});

test(`${ID}: the focus band sits on the subject's projected height, clamped to 0.2..0.8, and hands over to the kun`, () => {
  for (let f = 0; f <= LAST; f += 10) {
    const s = at(f);
    const view = mat4.lookAt(s.cam.eye, s.cam.target, [0, 1, 0]);
    const proj = mat4.perspective(s.cam.fov, evalMod.FRAME_ASPECT, 0.3, 400);
    const raw = projectPerspective(s.focus.subject, mat4.mul(proj, view), 1, 1).y;
    const want = Math.min(0.8, Math.max(0.2, raw));
    assert.ok(Math.abs(s.focus.bandCenter - want) < 1e-9, `frame ${f}: band follows the subject`);
    assert.ok(s.focus.bandCenter >= 0.2 && s.focus.bandCenter <= 0.8);
  }
  assert.equal(at(60).focus.handover, 0, 'the fisher holds focus in act one');
  assert.equal(at(LAST).focus.handover, 1, 'the kun holds focus at the end');
});

test(`${ID}: lights come on one by one, never go out, and one level drives power, glow alpha and glow size`, () => {
  // 桥灯在渔人走过灯位时点亮，按顺序。
  const ignite = evalMod.POST_IGNITE;
  for (let i = 0; i < ignite.length; i++) {
    if (i > 0) assert.ok(ignite[i] > ignite[i - 1]);
    assert.ok(evalMod.fisherXAt(ignite[i]) >= evalMod.HARBOR.posts[i].x, `post ${i} lights after the fisher passes it`);
  }
  let seenOn = evalMod.HARBOR.posts.map(() => false);
  let prevSpots = null;
  for (let f = 0; f <= LAST; f++) {
    const s = at(f);
    s.posts.forEach((lv, i) => {
      if (lv > 0) seenOn[i] = true;
      else assert.ok(!seenOn[i], `post ${i} never goes dark again (frame ${f})`);
    });
    if (prevSpots) s.kun.spots.forEach((v, i) => assert.ok(v >= prevSpots[i], `spot ${i} never dims`));
    for (let i = 1; i < s.kun.spots.length; i++) assert.ok(s.kun.spots[i] <= s.kun.spots[i - 1], 'spots light head to tail');
    prevSpots = s.kun.spots;
  }
  assert.ok(seenOn.every(Boolean));
  assert.ok(at(LAST).kun.spots.every((v) => v === 1));

  let prev = evalMod.lightDrive(0);
  for (let lv = 0.05; lv <= 1.5; lv += 0.05) {
    const d = evalMod.lightDrive(lv);
    assert.ok(Math.abs(d.power - lv ** 1.3) < 1e-12);
    assert.ok(d.power > prev.power && d.glowAlpha >= prev.glowAlpha && d.glowScale >= prev.glowScale);
    prev = d;
  }
  // 火苗呼吸幅度约 ±20 %。
  for (let t = 0; t < 10; t += 0.013) {
    const k = evalMod.flameFlicker(t, 3);
    assert.ok(k > 0.79 && k < 1.21);
  }
});

test(`${ID}: the carried light sits in front of the lantern toward the lens`, () => {
  for (const f of [40, 200, 330, 500]) {
    const s = at(f);
    const off = [0, 2].map((k) => s.lantern.light[k] - s.lantern.pos[k]);
    const along = off[0] * s.toLens[0] + off[1] * s.toLens[2];
    assert.ok(Math.abs(along - evalMod.LAMP_TOWARD_LENS) < 1e-9, `frame ${f}: offset ${along}`);
  }
});

test(`${ID}: tilt blur is zero inside the band and full outside; process keeps the band sharp`, () => {
  assert.equal(compMod.tiltCoc(0.5, 0.5, 0.1, 12, 720), 0);
  assert.equal(compMod.tiltCoc(0.59, 0.5, 0.1, 12, 720), 0);
  assert.ok(Math.abs(compMod.tiltCoc(0.0, 0.5, 0.1, 12, 720) - 12) < 1e-9);
  assert.ok(Math.abs(compMod.tiltCoc(0.0, 0.5, 0.1, 12, 1080) - 18) < 1e-9, 'blur scales with frame height');

  const W = 160;
  const H = 90;
  const img = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = ((x >> 1) + (y >> 1)) % 2 ? 220 : 30;
      img.set([v, v, v, 255], (y * W + x) * 4);
    }
  }
  const h = compMod.create(makeTestCtx(), { bandHalf: 0.08, tiltBlur: 16 });
  h.apply(120, 0);
  const out = h.object.process(img, [W, H]);
  const band = at(120).focus.bandCenter;
  const rowContrast = (y) => {
    let sum = 0;
    for (let x = 1; x < W; x++) sum += Math.abs(out[(y * W + x) * 4 + 1] - out[(y * W + x - 1) * 4 + 1]);
    return sum / (W - 1);
  };
  const inBand = rowContrast(Math.round(band * H));
  const far = rowContrast(band > 0.5 ? 2 : H - 3);
  assert.ok(inBand > far * 4, `band row contrast ${inBand.toFixed(1)} vs far row ${far.toFixed(1)}`);
});

test(`${ID}: a rendered frame has cold ambient against warm practicals and a warm ink floor, never black`, () => {
  const s = at(330);
  const W = 192;
  const H = 108;
  const px = compMod.renderFrame(s, W, H);
  let warm = 0;
  let cool = 0;
  let minLuma = 255;
  let minPix = null;
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]];
    if (r > b + 40 && r > 120) warm++;
    if (b > r + 15) cool++;
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (l < minLuma) { minLuma = l; minPix = [r, g, b]; }
  }
  assert.ok(warm > W * H * 0.01, `warm practical pixels: ${warm}`);
  assert.ok(cool > W * H * 0.3, `cool ambient pixels: ${cool}`);
  assert.ok(minLuma > 8, `darkest pixel ${minPix} stays above black`);
  assert.ok(minPix[0] >= minPix[1], 'the ink floor leans warm');
});

test(`${ID}: on-screen text only uses glyphs present in the repo font subsets`, () => {
  const cps = (file) => fontInfo(fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url))).cmap;
  const mashan = cps('MaShanZheng-400.woff2');
  const noto = cps('NotoSansSC-var.woff2');
  const barlow = cps('Barlow-500.woff2');
  const T = compMod.SCREEN_TEXT;
  for (const ch of T.title) assert.ok(mashan.has(ch.codePointAt(0)), `title glyph ${ch} missing`);
  for (const ch of T.chapterNum) assert.ok(barlow.has(ch.codePointAt(0)), `chapter number glyph ${ch} missing`);
  for (const ch of T.chapterName + T.line) assert.ok(noto.has(ch.codePointAt(0)), `glyph ${ch} missing in NotoSansSC subset`);
});
