// engine/overlay/brush.js 的输出画布确定性测试（Node 内存画布替身）：
//   · 先以非零进度绘制，再回跳到 0 或无像素露出时刻，输出画布必须彻底清空；
//   · 顺序推进与乱序/回跳取帧在任意时刻逐像素一致；
//   · 经 buildBrushGlyph 预计算的字形对象同样满足回跳清屏契约。
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrushGlyph, paintBrushGlyph } from '../../engine/overlay/brush.js';

function createMemoryCanvas(initialSize = 0) {
  let width = initialSize;
  let height = initialSize;
  let pixels = new Uint8ClampedArray(width * height * 4);

  const resize = () => {
    pixels = new Uint8ClampedArray(width * height * 4);
  };

  const ctx = {
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fillStyle: '#000',
    createImageData(w, h) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(img, dx = 0, dy = 0) {
      const ix0 = Math.trunc(dx);
      const iy0 = Math.trunc(dy);
      for (let y = 0; y < img.height; y++) {
        const ty = iy0 + y;
        if (ty < 0 || ty >= height) continue;
        for (let x = 0; x < img.width; x++) {
          const tx = ix0 + x;
          if (tx < 0 || tx >= width) continue;
          const so = (y * img.width + x) * 4;
          const to = (ty * width + tx) * 4;
          pixels[to] = img.data[so];
          pixels[to + 1] = img.data[so + 1];
          pixels[to + 2] = img.data[so + 2];
          pixels[to + 3] = img.data[so + 3];
        }
      }
    },
    clearRect(x, y, w, h) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const o = (py * width + px) * 4;
          pixels[o] = 0;
          pixels[o + 1] = 0;
          pixels[o + 2] = 0;
          pixels[o + 3] = 0;
        }
      }
    },
    getImageData(x, y, w, h) {
      const out = new Uint8ClampedArray(w * h * 4);
      const x0 = Math.trunc(x);
      const y0 = Math.trunc(y);
      for (let py = 0; py < h; py++) {
        const sy = y0 + py;
        if (sy < 0 || sy >= height) continue;
        for (let px = 0; px < w; px++) {
          const sx = x0 + px;
          if (sx < 0 || sx >= width) continue;
          const so = (sy * width + sx) * 4;
          const to = (py * w + px) * 4;
          out[to] = pixels[so];
          out[to + 1] = pixels[so + 1];
          out[to + 2] = pixels[so + 2];
          out[to + 3] = pixels[so + 3];
        }
      }
      return { width: w, height: h, data: out };
    },
    fillText(_ch, cx, cy) {
      const halfW = Math.max(2, Math.floor(width * 0.25));
      const halfH = Math.max(1, Math.floor(height * 0.12));
      const x0 = Math.max(0, Math.floor(cx - halfW));
      const x1 = Math.min(width, Math.ceil(cx + halfW));
      const y0 = Math.max(0, Math.floor(cy - halfH));
      const y1 = Math.min(height, Math.ceil(cy + halfH));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const o = (py * width + px) * 4;
          pixels[o] = 255;
          pixels[o + 1] = 255;
          pixels[o + 2] = 255;
          pixels[o + 3] = 255;
        }
      }
    },
  };

  return {
    get width() { return width; },
    set width(v) { width = v; resize(); },
    get height() { return height; },
    set height(v) { height = v; resize(); },
    getContext() { return ctx; },
    snapshot() { return Uint8ClampedArray.from(pixels); },
  };
}

function makeGlyphFixture() {
  const size = 16;
  const out = createMemoryCanvas(size);
  const octx = out.getContext('2d');
  const idx = [];
  const k = [];
  const s = [];
  const a = [];
  const dry = [];
  for (let x = 4; x < 12; x++) {
    idx.push(8 * size + x);
    k.push(0);
    s.push(0.15 + ((x - 4) / 7) * 0.5);
    a.push(255);
    dry.push(255);
  }
  return {
    size,
    idx: Int32Array.from(idx),
    k: Uint8Array.from(k),
    s: Float32Array.from(s),
    a: Uint8Array.from(a),
    dry: Uint8Array.from(dry),
    strokes: [{ L: 1, t0: 0, t1: 1 }],
    out,
    octx,
    img: octx.createImageData(size, size),
  };
}

function countNonZeroBytes(buf) {
  let n = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] !== 0) n++;
  return n;
}

test('paintBrushGlyph：先以 t=0.8 绘制再回跳 t=0.0 时清空输出画布，无旧像素残留', () => {
  const glyph = makeGlyphFixture();
  const fresh = makeGlyphFixture();

  assert.equal(paintBrushGlyph(glyph, 0.8, { rgb: [240, 230, 220] }), true);
  assert.ok(countNonZeroBytes(glyph.out.snapshot()) > 0, 't=0.8 时应写入可见像素');

  assert.equal(paintBrushGlyph(glyph, 0.0, { rgb: [240, 230, 220] }), false);
  assert.equal(countNonZeroBytes(glyph.out.snapshot()), 0, '回跳到 t=0.0 后输出画布必须全清为零');

  assert.equal(paintBrushGlyph(fresh, 0.0, { rgb: [240, 230, 220] }), false);
  assert.deepEqual(glyph.out.snapshot(), fresh.out.snapshot(), '回跳结果应与初次绘制 t=0.0 逐字节一致');
});

test('paintBrushGlyph：进度刚过起点但尚无像素露出时同样清空输出画布', () => {
  const glyph = makeGlyphFixture();

  assert.equal(paintBrushGlyph(glyph, 0.8), true);
  assert.ok(countNonZeroBytes(glyph.out.snapshot()) > 0);

  // t=0.05 时笔锋在 0.00725，远小于像素起点 s=0.15，any 为 false
  assert.equal(paintBrushGlyph(glyph, 0.05, { edge: 0.035 }), false);
  assert.equal(countNonZeroBytes(glyph.out.snapshot()), 0, '无像素露出时输出画布不得残留上一帧内容');
});

test('paintBrushGlyph：乱序与回跳取帧的结果和顺序渲染逐字节一致', () => {
  const times = [0.0, 0.25, 0.5, 0.8, 1.0];
  const seq = makeGlyphFixture();
  const expected = new Map();
  for (const t of times) {
    const any = paintBrushGlyph(seq, t, { rgb: [255, 252, 246] });
    expected.set(t, { any, pixels: seq.out.snapshot() });
  }

  const seek = makeGlyphFixture();
  for (const t of [1.0, 0.8, 0.0, 0.5, 0.25, 0.0, 0.8]) {
    const any = paintBrushGlyph(seek, t, { rgb: [255, 252, 246] });
    const ref = expected.get(t);
    assert.equal(any, ref.any, `t=${t} 返回值应一致`);
    assert.deepEqual(seek.out.snapshot(), ref.pixels, `t=${t} 像素应与顺序渲染逐字节一致`);
  }
});

test('buildBrushGlyph 与 paintBrushGlyph：预计算字形先画 0.8 再回跳 0.0 不留残影', () => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return createMemoryCanvas(0);
    },
  };
  try {
    const glyph = buildBrushGlyph('一', {
      font: '400 20px sans-serif',
      size: 20,
      strokes: [[[-0.3, 0], [0.3, 0]]],
      span: [0, 1],
    });
    assert.ok(glyph.idx.length > 0, '预计算字形应包含非空像素');
    assert.equal(paintBrushGlyph(glyph, 0.8, { rgb: [30, 25, 20] }), true);
    assert.ok(countNonZeroBytes(glyph.out.snapshot()) > 0, 't=0.8 应有像素');

    assert.equal(paintBrushGlyph(glyph, 0.0, { rgb: [30, 25, 20] }), false);
    assert.equal(countNonZeroBytes(glyph.out.snapshot()), 0, '回跳 t=0.0 后预计算字形画布应全清为零');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});
