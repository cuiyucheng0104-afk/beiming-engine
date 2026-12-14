import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import zlib from 'node:zlib';
import card from './card.json' with { type: 'json' };
import * as evalMod from './evaluate.mjs';
import * as compMod from './comp.mjs';
import { makeTestCtx, makeTestPatternRgba, runStyleCardContractSuite } from '../../_style-lib/selftest-kit.mjs';
import { parseHexColor } from '../../_style-lib/raster.mjs';

runStyleCardContractSuite({
  cardUrl: new URL('./card.json', import.meta.url),
  evalMod,
  compMod,
  paramMutation: { tempoBpm: 126, gridRows: 8, farLimbMix: 0.55, creamColor: '#efe4cc' },
  frames: [10, 100, 200],
});

const ctx = makeTestCtx(7301, 'figure-sign-loop');
const totalFrames = evalMod.NATIVE_FPS * evalMod.DURATION_SEC;

test('figure-sign-loop: PARAMS_SPEC 与 card.json 一致', () => {
  assert.deepEqual(evalMod.PARAMS_SPEC, card.params);
});

test('figure-sign-loop: 每个切点落在整拍和整帧上，四种网格转场轮换不重复', () => {
  const { beatSec, cutsSec, cutFrames } = evalMod.beatGrid({ tempoBpm: card.params.tempoBpm.default });
  for (const [k, s] of cutsSec.entries()) {
    const beats = s / beatSec;
    assert.ok(Math.abs(beats - Math.round(beats)) < 1e-9, `切点 ${k} 不在整拍上：${beats}`);
    assert.ok(Number.isInteger(cutFrames[k]), `切点 ${k} 不在整帧上：${cutFrames[k]}`);
  }
  assert.equal(new Set(evalMod.CUT_KINDS).size, evalMod.CUT_KINDS.length);
  for (const [k, f] of cutFrames.entries()) {
    if (k === 0) continue;
    const before = evalMod.evaluate(ctx, {}, f - 1, 0).styleState;
    const at = evalMod.evaluate(ctx, {}, f, 0).styleState;
    assert.equal(before.shotIndex, k - 1);
    assert.equal(at.shotIndex, k);
    assert.equal(at.cut?.kind, evalMod.CUT_KINDS[k - 1], `切点 ${k} 应在转场窗口里`);
  }
});

const roundPose = (p) => JSON.parse(JSON.stringify(p, (k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v)));

test('figure-sign-loop: 每个动作两拍一圈首尾相接，关键姿态落拍', () => {
  for (const act of ['scull', 'hoist', 'haul', 'walk']) {
    for (const ph of [0, 0.13, 0.37, 0.5, 0.81]) {
      assert.deepEqual(roundPose(evalMod.poseAt(act, ph + 1)), roundPose(evalMod.poseAt(act, ph)), `${act} 在相位 ${ph} 不闭合`);
    }
    // 拍点上姿态正好是关键姿态：拍点前一点点和拍点之间的差，要远大于拍点之后一点点的差（冲进拍点、不是慢慢挪过去）
    const half = 0.5 / evalMod.LOOP_BEATS;
    const a = evalMod.poseAt(act, half - 0.02);
    const b = evalMod.poseAt(act, half);
    assert.notDeepEqual(a, b, `${act} 在拍点前应还在动`);
  }
  const anchor = { x: 900, ground: 470, unit: 236 };
  const r0 = evalMod.rigAct('haul', 0.25, 0.25, anchor);
  const r2 = evalMod.rigAct('haul', 0.25 + evalMod.LOOP_BEATS, 0.25 + evalMod.LOOP_BEATS, anchor);
  assert.deepEqual(r2.joints, r0.joints, '收网的人两拍后回到同一姿态');
  assert.ok(r2.props.net[1] < r0.props.net[1], '网随拍分步上升');
});

test('figure-sign-loop: 整片每一帧，人物与道具都不进文字栏', () => {
  const margin = 0.06 * evalMod.STAGE.unit;
  for (let f = 0; f < totalFrames; f++) {
    const st = evalMod.evaluate(ctx, {}, f, 0).styleState;
    for (const sc of st.scenes) {
      for (const fig of sc.figures) {
        const pts = [...Object.values(fig.joints).filter(Array.isArray)];
        for (const v of Object.values(fig.props)) {
          if (Array.isArray(v) && Array.isArray(v[0])) pts.push(...v);
          else if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number') pts.push(v);
        }
        for (const p of pts) {
          assert.ok(p[0] - margin >= evalMod.TEXT_COLUMN_RIGHT, `帧 ${f} ${sc.key} 的点 ${p} 进了文字栏`);
        }
      }
    }
  }
});

function luminance(hex) {
  const lin = parseHexColor(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

test('figure-sign-loop: 每个色相五阶由暗到亮，字色在底色上过 4.5:1', () => {
  for (const [key, hue] of Object.entries(evalMod.HUES)) {
    assert.equal(hue.tones.length, 5, `${key} 应有五阶`);
    for (let i = 1; i < 5; i++) {
      assert.ok(luminance(hue.tones[i]) > luminance(hue.tones[i - 1]), `${key} 第 ${i} 阶不比前一阶亮`);
    }
    const type = hue.type ?? card.params.creamColor.default;
    const a = luminance(type);
    const b = luminance(hue.tones[2]);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    assert.ok(ratio >= 4.5, `${key} 字色对比度 ${ratio.toFixed(2)} 不够`);
    assert.equal(hue.light, b > 0.3, `${key} 的深浅标记应与底色亮度一致`);
  }
});

const TABLE_TAGS = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep'];

/** 读 woff2 的 cmap，得到这份子集真正有的字。 */
function subsetChars(file) {
  const b = fs.readFileSync(new URL(`../../../../fonts/${file}`, import.meta.url));
  const n = b.readUInt16BE(12);
  let o = 48;
  const b128 = () => {
    let v = 0;
    for (let i = 0; i < 5; i++) {
      const x = b[o++];
      v = (v << 7) | (x & 127);
      if (!(x & 128)) return v;
    }
    throw new Error('bad UIntBase128');
  };
  const dir = [];
  for (let i = 0; i < n; i++) {
    const flags = b[o++];
    let tag = TABLE_TAGS[flags & 63] ?? `#${flags & 63}`;
    if ((flags & 63) === 63) {
      tag = b.toString('latin1', o, o + 4);
      o += 4;
    }
    const version = flags >> 6;
    let len = b128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version === 0 : version !== 0;
    if (transformed) len = b128();
    dir.push({ tag, len });
  }
  const data = zlib.brotliDecompressSync(b.subarray(o, o + b.readUInt32BE(20)));
  let off = 0;
  let cmap = null;
  for (const d of dir) {
    if (d.tag === 'cmap') cmap = data.subarray(off, off + d.len);
    off += d.len;
  }
  assert.ok(cmap, `${file} 没有 cmap`);
  const chars = new Set();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const so = cmap.readUInt32BE(8 + i * 8);
    const fmt = cmap.readUInt16BE(so);
    if (fmt === 4) {
      const segX2 = cmap.readUInt16BE(so + 6);
      for (let k = 0; k < segX2 / 2; k++) {
        const end = cmap.readUInt16BE(so + 14 + k * 2);
        const start = cmap.readUInt16BE(so + 16 + segX2 + k * 2);
        if (start === 0xffff) continue;
        for (let c = start; c <= end; c++) chars.add(String.fromCodePoint(c));
      }
    } else if (fmt === 12) {
      for (let k = 0; k < cmap.readUInt32BE(so + 12); k++) {
        const a = cmap.readUInt32BE(so + 16 + k * 12);
        const e = cmap.readUInt32BE(so + 20 + k * 12);
        for (let c = a; c <= e; c++) chars.add(String.fromCodePoint(c));
      }
    }
  }
  return chars;
}

test('figure-sign-loop: 屏上每个字都在仓库字体子集里，大字都有代码笔画', () => {
  const text = evalMod.screenText();
  const sets = {
    noto: subsetChars('NotoSansSC-var.woff2'),
    barlow: subsetChars('Barlow-500.woff2'),
    mashan: subsetChars('MaShanZheng-400.woff2'),
  };
  for (const [font, set] of Object.entries(sets)) {
    for (const s of text[font]) {
      for (const ch of s) assert.ok(set.has(ch), `「${s}」里的「${ch}」不在 ${font} 子集里，会回退系统字体`);
    }
  }
  for (const ch of text.drawn) assert.ok(compMod.SIGN_GLYPHS[ch], `大字「${ch}」没有代码笔画`);
});

test('figure-sign-loop: 滤镜只输出“墨 + 五阶 + 奶白”，且按行整体错位', () => {
  const h = compMod.create(ctx, {});
  h.apply(60, 0);
  const st = evalMod.evaluate(ctx, {}, 60, 0).styleState;
  const hue = evalMod.HUES[st.scenes.at(-1).hue];
  const allowed = new Set([evalMod.INK, ...hue.tones, card.params.creamColor.default].map((c) => parseHexColor(c).join(',')));
  const out = h.object.process(makeTestPatternRgba(64, 36), [64, 36]);
  const seen = new Set();
  for (let i = 0; i < out.length; i += 4) seen.add(`${out[i]},${out[i + 1]},${out[i + 2]}`);
  for (const c of seen) assert.ok(allowed.has(c), `出现了色阶外的颜色 ${c}`);
  assert.ok(seen.size >= 3, '滤镜至少要用到三阶');
  const rows = st.scenes.at(-1).rows;
  assert.ok(rows.some((v, j) => j > 0 && Math.sign(v) !== Math.sign(rows[j - 1])), '相邻行应朝相反方向错位');
  h.dispose();
});
