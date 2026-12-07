import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { makeMesh } from '../../engine/form/bvh.js';
import { layoutFingerprint } from '../../engine/form/uv.js';

const root = path.resolve(import.meta.dirname,'../..');
function run(args) {
  // 与仓库的命令测试共用 30 秒子进程上限，超时能回收子进程。
  return spawnSync(process.execPath,[path.join('tools','plates','uv-plan.mjs'),...args],{
    cwd: root, encoding: 'utf8', timeout: 30_000,
  });
}
function json(args,code = 0) {
  const r = run([...args,'--json']);
  assert.equal(r.status,code,r.stderr || r.stdout);
  const env = JSON.parse(r.stdout);
  assert.equal(env.exitCode,code); assert.equal(env.ok,code === 0);
  return env;
}

function bar(len = 2, partOf = () => 0, scale = 0.1) {
  const a = 0.4, verts = [], tris = [], uvs = [], triPart = [];
  const faces = [
    [[a,0,0],[a,a,0],[a,a,len],[a,0,len]], [[0,a,0],[0,0,0],[0,0,len],[0,a,len]],
    [[a,a,0],[0,a,0],[0,a,len],[a,a,len]], [[0,0,0],[a,0,0],[a,0,len],[0,0,len]],
    [[0,0,len],[a,0,len],[a,a,len],[0,a,len]], [[0,0,0],[0,a,0],[a,a,0],[a,0,0]],
  ];
  for (const [i,f] of faces.entries()) {
    const n = 4*i, u = 0.05+0.1*i, v = 0.05;
    const length = p => Math.sqrt(p.reduce((s,x,k) => s+(x-f[0][k])*(x-f[0][k]),0));
    const w = length(f[1])*scale, h = length(f[3])*scale;
    verts.push(...f.flat()); tris.push(n,n+1,n+2,n,n+2,n+3); triPart.push(partOf(i),partOf(i));
    uvs.push(u,v,u+w,v,u+w,v+h,u,v+h);
  }
  return makeMesh({ verts, tris, uvs, triPart });
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'beiming-uv-plan-'));
  t.after(() => fs.rmSync(dir,{ recursive: true, force: true }));
  const input = path.join(dir,'mesh.json'), out = path.join(dir,'result'), file = path.join(out,'uv-plan.json');
  const m = bar(), body = {};
  for (const key of ['verts','tris','uvs','triPart']) body[key] = Array.from(m[key]);
  function write(value) { fs.writeFileSync(input,JSON.stringify(value)); }
  write(body);
  return { dir, input, out, file, body, write };
}

test('帮助包含命令名和页数选项', () => {
  const r = run(['--help']);
  assert.equal(r.status,0,r.stderr); assert.match(r.stdout,/plates:uv-plan/); assert.match(r.stdout,/--pages/);
});

test('无效选项、输入与三角形属性用法错误均退出 2', t => {
  const { dir, input, body, write } = fixture(t);
  for (const [args,code] of [
    [[input,'--pages','3','--dry-run'],'usage.bad-pages'],[[input,'--unwrap','sometimes','--dry-run'],'usage.bad-unwrap'],
    [[path.join(dir,'missing.json'),'--dry-run'],'usage.bad-input'],[[input],'usage.missing-out'],
  ]) {
    const { error } = json(args,2);
    assert.equal(error.code,code); assert.ok(!error.message.includes(dir));
  }
  const io = json([input,'--out',input],1).error;
  assert.equal(io.code,'failure.io'); assert.ok(!io.message.includes(dir));
  for (const [fields,message] of [[{ weight: [1] },'weight 长度不正确'],[{ seen: [0] },'seen 长度不正确'],
    [{ weight: Array(12).fill(0) },'weight 含有无效值'],[{ seen: Array(12).fill(2) },'seen 含有无效值']]) {
    write({ ...body, ...fields });
    const { error } = json([input,'--dry-run'],2);
    assert.equal(error.code,'usage.bad-input'); assert.ok(error.message.includes(message));
  }
  write({ ...body, verts: [0,0] });
  assert.equal(json([input,'--dry-run'],2).error.code,'usage.bad-input');
  fs.writeFileSync(input,'{');
  assert.equal(json([input,'--dry-run'],2).error.code,'usage.bad-input');
});

test('四页长盒的布局指纹、切块和三角形来源都能从文件读回', t => {
  const { input, out, file, body, write } = fixture(t);
  body.colors = body.verts; body.triMat = Array.from({ length: 12 },(_,i) => i); body.partNames = ['长盒']; write(body);
  const { data, outputs } = json([input,'--pages','4','--out',out]);
  assert.equal(data.health.healthy,true); assert.equal(data.unwrap,null); assert.equal(data.weighted,null);
  assert.deepEqual(data.strips,{ before: 6, islands: 3 });
  assert.deepEqual([data.split.cut,data.split.pieces,data.islands,data.gain,data.fingerprint,data.metrics.overlap],[1,20,22,8.203125,'b6c7a577',0]);
  assert.deepEqual([data.pages,data.grid,data.fill.length],[4,2,4]);
  assert.equal(outputs.length,1); assert.equal(path.resolve(root,outputs[0].path),fs.realpathSync(file));
  const saved = JSON.parse(fs.readFileSync(file,'utf8')), mesh = makeMesh(saved);
  assert.equal(layoutFingerprint(mesh),'b6c7a577'); assert.equal(mesh.tris.length/3,76);
  assert.equal(saved.triSource.length,76); assert.ok(saved.triSource.every(i => Number.isInteger(i) && i >= 0 && i < 12));
  assert.deepEqual(saved.triMat,saved.triSource); assert.deepEqual(saved.partNames,body.partNames);
  // 横截面的位置按双精度读入，颜色端点在裁剪前已舍入单精度。
  const colorPerMeter = Float32Array.of(0.4)[0]/0.4;
  assert.deepEqual(mesh.colors,Float32Array.from(mesh.verts,(x,i) => i%3 === 2 ? x : x*colorPerMeter));
  assert.deepEqual([saved.pages,saved.grid,saved.fingerprint],[4,2,data.fingerprint]);
});

test('默认一页、十六页和强制重展都产生对应指纹', t => {
  const { input } = fixture(t);
  const one = json([input,'--dry-run']).data, many = json([input,'--pages','16','--dry-run']).data;
  assert.deepEqual([one.pages,one.islands,one.gain,one.fingerprint],[1,8,4.6142578125,'5c49d492']);
  assert.deepEqual([many.islands,many.fingerprint],[71,'9e3d0c95']);
  const always = json([input,'--pages','4','--unwrap','always','--dry-run']).data;
  assert.equal(always.unwrap.islands,6); assert.equal(always.fingerprint,'d6e30c91');
});

test('权重和可见性在拼条后应用', t => {
  const { input, body, write } = fixture(t);
  write({ ...body, weight: Array.from({ length: 12 },(_,i) => i < 8 ? 1.2 : 0.8),
    seen: Array.from({ length: 12 },(_,i) => Number(i < 10)) });
  const { data } = json([input,'--pages','4','--dry-run']);
  assert.deepEqual(data.weighted,{ islands: 3, gain: 4.1337890625 }); assert.equal(data.fingerprint,'ba68041a');
});

test('缺坐标时自动重展，禁止重展、空网格和最终翻面均返回验收错误', t => {
  const { input, out, body, write } = fixture(t);
  delete body.uvs; write(body);
  const args = [input,'--pages','4'], { data } = json([...args,'--dry-run']);
  assert.equal(data.health.missing,true); assert.equal(data.unwrap.islands,6); assert.equal(data.fingerprint,'107af78c');
  const { error } = json([...args,'--out',out,'--unwrap','never'],4);
  assert.equal(error.code,'contract.uv-unhealthy'); assert.match(error.message,/没有贴图坐标/);
  write({ verts: [], tris: [] });
  const empty = json([...args,'--out',out],4).error;
  assert.equal(empty.code,'contract.uv-plan'); assert.equal(empty.message,'网格没有三角形');
  write({ verts: [0,0,0,1,0,0,0,1,0,0,0,1,0,1,1,1,0,1], tris: [0,1,2,3,4,5],
    uvs: [0,0,0.25,0,0,0.25,0.5,0.5,0.5,0.75,0.75,0.5] });
  assert.equal(json([...args,'--out',out],4).error.code,'contract.uv-layout');
  assert.equal(fs.existsSync(out),false);
});

test('试算无写入，重复写入须显式覆盖，独立两次输出逐字节相同', t => {
  const { dir, input, out, file } = fixture(t), args = [input,'--pages','4','--out',out];
  const dry = json([...args,'--dry-run']);
  assert.deepEqual(dry.outputs,[]); assert.equal(dry.data.fingerprint,'b6c7a577');
  assert.deepEqual(fs.readdirSync(dir),['mesh.json']);
  json(args);
  const bytes = fs.readFileSync(file);
  fs.writeFileSync(file,'保留原文件');
  assert.equal(json(args,2).error.code,'usage.out-exists'); assert.equal(fs.readFileSync(file,'utf8'),'保留原文件');
  json([...args,'--force']); assert.deepEqual(fs.readFileSync(file),bytes);
  const second = path.join(dir,'second');
  const human = run([input,'--pages','4','--out',second]);
  assert.equal(human.status,0,human.stderr); assert.match(human.stdout,/b6c7a577/);
  assert.deepEqual(fs.readFileSync(path.join(second,'uv-plan.json')),bytes);
  assert.deepEqual(fs.readdirSync(out),['uv-plan.json']);
});

test('切块后有原面面积不守恒时退出 4，写明原面编号且不写文件', t => {
  const { input, out, write } = fixture(t);
  // 第 2 面在贴图上退化成线段，三维面积占不到 1%，体检判为健康；它所在的片会被切开。
  write({ verts: [0,0,0, 1,0,0, 1,0.5,0, 0,0.5,0, 0.5,0,0.01], tris: [0,1,2, 0,2,3, 0,4,1],
    uvs: [0,0, 1,0, 1,0.5, 0,0.5, 0.5,0] });
  const { error } = json([input,'--out',out],4);
  assert.equal(error.code,'contract.uv-coverage'); assert.match(error.message,/第 2 个三角形/);
  assert.equal(fs.existsSync(out),false);
});

test('输出目录含符号链接和 .. 时按文件系统语义解析', { skip: process.platform === 'win32' && '需要符号链接' }, t => {
  const { dir, input } = fixture(t), run = path.join(dir,'run'), source = path.join(dir,'assets','source');
  fs.mkdirSync(run); fs.mkdirSync(source,{ recursive: true });
  fs.symlinkSync(path.join('..','assets','source'),path.join(run,'link'));
  fs.writeFileSync(path.join(run,'uv-plan.json'),'保留原文件');
  const { outputs } = json([input,'--out',path.join(run,'link')+path.sep+'..','--force']);
  const target = path.join(fs.realpathSync(dir),'assets','uv-plan.json');
  assert.equal(path.resolve(root,outputs[0].path),target); assert.ok(fs.existsSync(target));
  assert.equal(fs.readFileSync(path.join(run,'uv-plan.json'),'utf8'),'保留原文件');
  assert.deepEqual(fs.readdirSync(path.join(dir,'assets')).sort(),['source','uv-plan.json']);
});
