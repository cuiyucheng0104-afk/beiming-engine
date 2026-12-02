// 程序化棚拍参考包写出器（refpack-studio.mjs）的单测：几何闭合法线、契约不变量、确定性内容摘要与 L5 作业表。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checks as scenePackChecks } from '../../../kernel/contracts/scene-pack/check.mjs';
import { LIGHT_NEGATIVE, scaledLightsPack } from './level5.mjs';
import { STUDIO_L5_PROFILES, STUDIO_LIMITS, boxMesh, lookAt, main, sphereMesh, studioL5Jobs, studioMotionPack, studioStillPack, wedgeMesh, writeStudioPacks } from './refpack-studio.mjs';
import { packDigest } from './rerender.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'refpack-studio-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

function assertCleanClosedMesh(mesh) {
  assert.ok(mesh.indices.length > 0 && mesh.indices.length % 3 === 0, `${mesh.name} 索引数必须是 3 的倍数`);
  let signedVol6 = 0;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [ia, ib, ic] = [mesh.indices[t], mesh.indices[t + 1], mesh.indices[t + 2]];
    const p = (i) => [mesh.positions[3 * i], mesh.positions[3 * i + 1], mesh.positions[3 * i + 2]];
    const n = (i) => [mesh.normals[3 * i], mesh.normals[3 * i + 1], mesh.normals[3 * i + 2]];
    const [a, b, c] = [p(ia), p(ib), p(ic)];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const fn = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    const area2 = Math.hypot(fn[0], fn[1], fn[2]);
    assert.ok(area2 > 1e-8, `${mesh.name} 第 ${t / 3} 个三角形面积退化（${area2}）`);
    for (const idx of [ia, ib, ic]) {
      const vn = n(idx);
      const len = Math.hypot(vn[0], vn[1], vn[2]);
      assert.ok(Math.abs(len - 1) < 1e-5, `${mesh.name} 顶点 ${idx} 法线长度不是 1（${len}）`);
      assert.ok(vn[0] * fn[0] + vn[1] * fn[1] + vn[2] * fn[2] > 0, `${mesh.name} 顶点 ${idx} 法线与面绕序反向`);
    }
    signedVol6 += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  assert.ok(signedVol6 > 0, `${mesh.name} 有向体积必须为正（${signedVol6}）`);
}

test('程序化封闭几何：球、方块与非对称楔块无退化面、法线归一且绕序朝外', () => {
  assertCleanClosedMesh(sphereMesh('sphere', 0.24, 48, 24));
  assertCleanClosedMesh(boxMesh('cube', 0.15, 0.15, 0.15));
  assertCleanClosedMesh(wedgeMesh('wedge'));
});

test('lookAt 矩阵右手正交且局部 -Z 指向目标', () => {
  const m = lookAt([1, 2, 3], [0, 0.5, -1]);
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  assert.ok(Math.abs(det - 1) < 1e-6);
  const want = [-1, -1.5, -4];
  const l = Math.hypot(...want);
  const dot = (-m[8] * want[0] - m[9] * want[1] - m[10] * want[2]) / l;
  assert.ok(Math.abs(dot - 1) < 1e-6);
});

test('静帧包与动态包均通过 scene-pack/0.1 契约检查且覆盖 L5 必需要素', () => {
  for (const spec of [studioStillPack(), studioMotionPack(13)]) {
    for (const [id, check] of Object.entries(scenePackChecks)) {
      assert.deepEqual(check(spec.manifest), [], `${spec.manifest.id} 违反 ${id}`);
    }
    const mats = spec.manifest.materials;
    assert.ok(mats.some((m) => m.params.metallic === 1 && m.params.roughness <= 0.2), '含低粗糙度镜面金属');
    assert.ok(mats.some((m) => m.params.metallic === 0 && m.params.roughness >= 0.5), '含粗糙电介质');
    assert.ok(mats.some((m) => (m.pattern ?? []).some((n) => n.node === 'bevel')), '含倒角节点');
    assert.ok(mats.some((m) => (m.pattern ?? []).some((n) => n.node === 'ao')), '含遮蔽节点');
    assert.ok(mats.some((m) => (m.params.emissionStrength ?? 0) > 0), '含自发光表面');
    assert.ok(spec.rows.some((r) => r[3] === 1), '含镜像实例');
    assert.ok(spec.manifest.lights.length >= 4 && spec.manifest.lights.every((l) => typeof l.watts === 'number' && l.group), '含多组可缩放分灯组');
    assert.ok(!spec.manifest.frames.lights.fields.includes('watts'), '灯表不含 watts 列，兼容 L5 分灯组负对照');
  }
  assert.equal(studioStillPack().manifest.frames.count, 1);
  assert.equal(studioMotionPack(25).manifest.frames.count, 25);
});

test('写出确定性、L5 作业表与分灯组负对照兼容', (t) => {
  const a = tmp(t), b = tmp(t);
  const ra = writeStudioPacks(a, { frames: 11 });
  const rb = writeStudioPacks(b, { frames: 11 });
  assert.equal(ra.still.contentSha256, rb.still.contentSha256, '静帧包内容摘要逐字节确定');
  assert.equal(ra.motion.contentSha256, rb.motion.contentSha256, '动态包内容摘要逐字节确定');
  assert.equal(packDigest(ra.still.dir), ra.still.contentSha256);
  const jobs = JSON.parse(fs.readFileSync(ra.jobsFile, 'utf8'));
  assert.deepEqual(jobs.jobs.map((j) => j.profile), ['physical', 'production']);
  assert.deepEqual(jobs.jobs[0].settings, STUDIO_L5_PROFILES.physical);
  assert.deepEqual(jobs.jobs[1].settings, STUDIO_L5_PROFILES.production);
  assert.deepEqual(studioL5Jobs().size, [640, 360]);
  const scaled = scaledLightsPack(ra.still.dir, LIGHT_NEGATIVE, path.join(tmp(t), 'scaled'));
  const scaledManifest = JSON.parse(fs.readFileSync(path.join(scaled, 'pack.json'), 'utf8'));
  assert.ok(Math.abs(scaledManifest.lights[0].watts - studioStillPack().manifest.lights[0].watts * LIGHT_NEGATIVE) < 1e-9);
});

const STILL_DIGEST = 'f78c428acdf9f3f0347dc535a2a53e1d66fa84b8b098a623ebb757ea0eaa98d9';
const MOTION_DIGEST = 'e4db85f45c1e52ba3b0dc421824accdcfd28bc596aaef781162d0ab3011e807b';

test('写盘前校验与防破坏：--only all --frames 1 在非空目录直接失败且原内容与作业表逐字节不变', (t) => {
  const dir = tmp(t);
  const first = writeStudioPacks(dir, { only: 'still' });
  const keepFile = path.join(first.still.dir, 'extra-keep.txt');
  fs.writeFileSync(keepFile, 'keep-me');
  const jobsBefore = fs.readFileSync(first.jobsFile);
  const stillBefore = packDigest(first.still.dir);

  assert.throws(() => main(['--out', dir, '--only', 'all', '--frames', '1', '--force']), (e) => e.exit === 2);
  assert.throws(() => writeStudioPacks(dir, { only: 'all', frames: 1, force: true }), (e) => e.exit === 2);

  assert.equal(fs.readFileSync(keepFile, 'utf8'), 'keep-me');
  assert.equal(Buffer.compare(fs.readFileSync(first.jobsFile), jobsBefore), 0);
  assert.equal(packDigest(first.still.dir), stillBefore);
  assert.equal(fs.existsSync(path.join(dir, 'scene-packs', 'studio-motion')), false);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.refpack-studio-stage-')), []);
});

test('覆盖保护：默认拒绝覆盖已有目标，传 --force 暂存替换且内容摘要与登记值逐位一致', (t) => {
  const dir = tmp(t);
  const r0 = writeStudioPacks(dir, { only: 'still' });
  assert.equal(r0.still.contentSha256, STILL_DIGEST);

  // 未传 --force 时拒绝覆盖已有 studio-still 与 l5-jobs.json
  const marker = path.join(r0.still.dir, 'sentinel.txt');
  fs.writeFileSync(marker, 'do-not-touch');
  const jobsOrig = Buffer.from('{"custom":true}\n');
  fs.writeFileSync(r0.jobsFile, jobsOrig);
  assert.throws(() => writeStudioPacks(dir, { only: 'all' }), (e) => e.code === 'EEXIST');
  assert.throws(() => main(['--out', dir, '--only', 'still']), (e) => e.code === 'EEXIST');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'do-not-touch');
  assert.equal(Buffer.compare(fs.readFileSync(r0.jobsFile), jobsOrig), 0);
  assert.equal(fs.existsSync(path.join(dir, 'scene-packs', 'studio-motion')), false);

  // 仅写尚未存在的 motion 子目标时允许成功（不碰已有 still）
  const rMotion = writeStudioPacks(dir, { only: 'motion', frames: 25 });
  assert.equal(rMotion.motion.contentSha256, MOTION_DIGEST);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'do-not-touch');
  assert.throws(() => writeStudioPacks(dir, { only: 'motion', frames: 25 }), (e) => e.code === 'EEXIST');

  // 显式 --force 暂存完整生成后替换，清除旧多余文件且不残留临时目录（覆盖 API 与 CLI 两条入口）
  const rForce = writeStudioPacks(dir, { only: 'all', frames: 25, force: true });
  assert.equal(rForce.still.contentSha256, STILL_DIGEST);
  assert.equal(rForce.motion.contentSha256, MOTION_DIGEST);
  assert.equal(packDigest(rForce.still.dir), STILL_DIGEST);
  assert.equal(packDigest(rForce.motion.dir), MOTION_DIGEST);
  assert.equal(fs.existsSync(marker), false);
  fs.writeFileSync(marker, 'cli-force-clean');
  assert.equal(main(['--out', dir, '--only', 'all', '--frames', '25', '--force']), 0);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(packDigest(rForce.still.dir), STILL_DIGEST);
  assert.equal(packDigest(rForce.motion.dir), MOTION_DIGEST);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.startsWith('.refpack-studio-stage-')), []);
});

test('越界数值、非安全整数与非法选项在触盘前全部被拒', (t) => {
  const base = tmp(t);
  const badCli = [
    ['--only', 'bogus'],
    ['--only', 'motion', '--frames', '1'],
    ['--frames', String(STUDIO_LIMITS.frames[1] + 1)],
    ['--frames', '9007199254740993'],
    ['--frames', '1e20'],
    ['--frames', '2.5'],
    ['--width', '0'],
    ['--width', String(STUDIO_LIMITS.width[1] + 1)],
    ['--height', String(STUDIO_LIMITS.height[1] + 1)],
    ['--samples', String(STUDIO_LIMITS.samples[1] + 1)],
    ['--seeds', String(STUDIO_LIMITS.seeds[1] + 1)],
    ['--converged', '16384'],
    ['--converged', `${STUDIO_LIMITS.convergedSamples[1] + 1},16`],
    ['--converged', `16384,${STUDIO_LIMITS.convergedParts[1] + 1}`],
    ['--converged', '9007199254740993,16'],
  ];
  for (let i = 0; i < badCli.length; i++) {
    const outDir = path.join(base, `bad-${i}`);
    assert.throws(() => main(['--out', outDir, ...badCli[i]]), (e) => e.exit === 2, `CLI 应拒绝 ${badCli[i].join(' ')}`);
    assert.equal(fs.existsSync(outDir), false, `参数非法时不应创建输出目录 ${outDir}`);
  }
  assert.throws(() => studioMotionPack(STUDIO_LIMITS.frames[1] + 1), (e) => e.exit === 2);
  assert.throws(() => studioMotionPack(Number.MAX_SAFE_INTEGER + 1), (e) => e.exit === 2);
  assert.throws(() => studioL5Jobs({ size: [Number.MAX_SAFE_INTEGER + 1, 360] }), (e) => e.exit === 2);
  assert.throws(() => writeStudioPacks(path.join(base, 'bad-api'), { samples: 0 }), (e) => e.exit === 2);
  assert.equal(fs.existsSync(path.join(base, 'bad-api')), false);
});
