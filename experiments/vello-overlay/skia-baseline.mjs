// issue #290 对照：现状离屏显示层这一步（engine/offscreen/film.mjs）——@napi-rs/canvas（Skia，CPU）画同一帧内容，
// getImageData 整幅读出，再经 Dawn writeTexture 上传 4K RGBA。分段计时，预热后取中位数。
// 用法：node skia-baseline.mjs <字体文件> [帧数=30] [预热=5] [输出.png]
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { create, globals } from 'webgpu';
import { writeFileSync } from 'node:fs';

const [font, nArg = '30', warmArg = '5', out] = process.argv.slice(2);
const W = 3840, H = 2160, N = +nArg, WARM = +warmArg;
const TITLE = '北冥有鱼，其名为鲲。鲲之大，不知其几千里也';
GlobalFonts.registerFromPath(font, 'BMTitle');

const c = createCanvas(W, H), ctx = c.getContext('2d');
function draw() {
  ctx.fillStyle = 'rgba(20,40,70,0.431)'; ctx.fillRect(240, 1700, 3360, 320);
  for (let i = 0; i < 6; i++) {
    const y = 300 + i * 180;
    ctx.beginPath(); ctx.moveTo(200, y); ctx.bezierCurveTo(1200, y - 220, 2600, y + 220, 3640, y);
    ctx.strokeStyle = `rgba(200,${60 + i * 30},40,0.863)`; ctx.lineWidth = 4 + i * 3; ctx.stroke();
  }
  ctx.font = '132px BMTitle'; ctx.textBaseline = 'alphabetic';
  const w = ctx.measureText(TITLE).width, x = (W - w) / 2, y = 1780 + 132;
  ctx.lineJoin = 'round'; ctx.lineWidth = 10; ctx.strokeStyle = '#000'; ctx.strokeText(TITLE, x, y);
  ctx.fillStyle = 'rgb(255,250,235)'; ctx.fillText(TITLE, x, y);
}

Object.assign(globalThis, globals);
const gpu = create([]);   // 要留住引用：被回收后 Dawn 会段错误（仓库 load.mjs 也是挂在 navigator.gpu 上）
const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
const device = await adapter.requestDevice();
const tex = device.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });

const med = a => a.slice().sort((p, q) => p - q)[a.length >> 1];
const tDraw = [], tRead = [], tUp = [];
for (let i = 0; i < WARM + N; i++) {
  const t0 = performance.now();
  ctx.clearRect(0, 0, W, H); draw();
  const t1 = performance.now();
  const d = ctx.getImageData(0, 0, W, H).data;
  const t2 = performance.now();
  device.queue.writeTexture({ texture: tex }, d, { bytesPerRow: W * 4, rowsPerImage: H }, [W, H]);
  await device.queue.onSubmittedWorkDone();
  const t3 = performance.now();
  if (i >= WARM) { tDraw.push(t1 - t0); tRead.push(t2 - t1); tUp.push(t3 - t2); }
}
const tot = tDraw.map((v, i) => v + tRead[i] + tUp[i]);
console.log(`adapter=${adapter.info?.description || adapter.info?.vendor} frames=${N} warmup=${WARM}`);
console.log(`median_ms skia_draw=${med(tDraw).toFixed(3)} getImageData=${med(tRead).toFixed(3)} upload=${med(tUp).toFixed(3)} total=${med(tot).toFixed(3)}`);

if (out) writeFileSync(out, c.toBuffer('image/png'));   // 最后一帧，用来做跨机器对比
process.exit(0);
