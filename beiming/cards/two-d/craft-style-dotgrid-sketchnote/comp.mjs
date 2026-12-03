// bm/dotgrid-sketchnote comp implementation:
// 10s pure-code film "思维脉络 · 太阳系能源笔记" + pure-JS dot-grid & marker-multiply pixel filter.
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, lerp, smoothstep, TAU } from '../../_style-lib/noise.mjs';
import { hash1d, hash2d } from '../../_style-lib/prng.mjs';
import { applyPaperGrainVignette, applySobelInkEdges, parseHexColor } from '../../_style-lib/raster.mjs';
import { CARD_ID, evaluate, PARAMS_SPEC } from './evaluate.mjs';

const INK = '#1d1f24';
const SUB_INK = '#57554f';
const GRAY_LIGHT = 'rgba(182, 179, 170, 0.42)';
const GRAY_SHADOW = 'rgba(138, 135, 126, 0.45)';
const MINT_HL = '#8fd4b8';
const CORAL_HL = '#f08a73';

function drawWobblePolyline(ctx, pts, progress, boilPhase, wobble, seed, width = 2.2, color = INK) {
  if (pts.length < 2 || progress <= 0.005) return;
  let total = 0;
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    segs.push(l);
    total += l;
  }
  const target = total * clamp(progress, 0, 1);
  if (target <= 0.5) return;

  const drawPass = (wMul, alpha, passSeed) => {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = width * wMul;
    ctx.globalAlpha = alpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let rem = target;
    let started = false;
    for (let i = 0; i < pts.length; i++) {
      const jx = (hash2d(i, boilPhase, passSeed) - 0.5) * 2 * wobble;
      const jy = (hash2d(i + 71, boilPhase, passSeed + 19) - 0.5) * 2 * wobble;
      const px = pts[i][0] + jx;
      const py = pts[i][1] + jy;
      if (!started) {
        ctx.moveTo(px, py);
        started = true;
        continue;
      }
      const sl = segs[i - 1];
      if (rem >= sl) {
        ctx.lineTo(px, py);
        rem -= sl;
      } else {
        const frac = sl > 1e-4 ? rem / sl : 0;
        const p0x = pts[i - 1][0] + (hash2d(i - 1, boilPhase, passSeed) - 0.5) * 2 * wobble;
        const p0y = pts[i - 1][1] + (hash2d(i - 1 + 71, boilPhase, passSeed + 19) - 0.5) * 2 * wobble;
        ctx.lineTo(lerp(p0x, px, frac), lerp(p0y, py, frac));
        break;
      }
    }
    ctx.stroke();
    ctx.restore();
  };

  drawPass(1.0, 0.94, seed);
  drawPass(0.55, 0.36, seed + 409);
}

function sampleRectLoop(x, y, w, h, r = 12) {
  const pts = [];
  const corners = [
    [x + r, y + r, Math.PI, Math.PI * 1.5],
    [x + w - r, y + r, Math.PI * 1.5, TAU],
    [x + w - r, y + h - r, 0, Math.PI * 0.5],
    [x + r, y + h - r, Math.PI * 0.5, Math.PI],
  ];
  for (const [cx, cy, a0, a1] of corners) {
    for (let k = 0; k <= 4; k++) {
      const a = lerp(a0, a1, k / 4);
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
  }
  pts.push([pts[0][0] + 5, pts[0][1] - 1.5]); // slight fineliner overshoot
  return pts;
}

function drawMarkerHighlightSweep(ctx, x, y, w, h, progress, color) {
  if (progress <= 0.01) return;
  const sw = w * clamp(progress, 0, 1);
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.62;
  ctx.beginPath();
  ctx.moveTo(x - 3, y + 2);
  ctx.lineTo(x + sw + 2, y);
  ctx.lineTo(x + sw - 2, y + h);
  ctx.lineTo(x - 5, y + h - 1);
  ctx.closePath();
  ctx.fill();
  // Edge ink pooling at start & end of chisel marker stroke
  ctx.globalAlpha = 0.24;
  ctx.fillRect(x - 3, y + 1, 5, h - 1);
  if (sw > 10) ctx.fillRect(x + sw - 5, y, 5, h);
  ctx.restore();
}

function drawSketchnoteCard(ctx, x, y, w, h, numStr, title, sub, hlColor, progress, bp, wobble, seed, paperTint, drawIconFn) {
  if (progress <= 0.01) return;
  const frameP = clamp(progress / 0.45, 0, 1);
  const fillP = clamp((progress - 0.25) / 0.45, 0, 1);
  const textP = clamp((progress - 0.48) / 0.52, 0, 1);

  // 1. Uniform bottom-right gray marker drop shadow (never boils)
  if (fillP > 0.02) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = GRAY_SHADOW;
    ctx.globalAlpha = fillP;
    ctx.beginPath();
    ctx.roundRect(x + 8, y + 8, w, h, 12);
    ctx.fill();
    ctx.restore();
  }

  // 2. Opaque paper mask blocking underlying dot-grid inside card
  if (frameP > 0.15) {
    ctx.save();
    ctx.fillStyle = paperTint;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 12);
    ctx.fill();
    ctx.restore();
  }

  // 3. Subtle angled gray marker volume band on left side of card (never boils)
  if (fillP > 0.05) {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 2, w - 4, h - 4, 10);
    ctx.clip();
    ctx.globalCompositeOperation = 'multiply';
    ctx.strokeStyle = GRAY_LIGHT;
    ctx.lineWidth = 10;
    const bandW = 108 * fillP;
    for (let sx = x - 20; sx < x + bandW; sx += 14) {
      ctx.beginPath();
      ctx.moveTo(sx, y + h);
      ctx.lineTo(sx + 48, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 4. Double-pass fineliner hand-drawn card border (1-on-2 boil)
  drawWobblePolyline(ctx, sampleRectLoop(x, y, w, h, 12), frameP, bp, wobble, seed, 2.3, INK);

  // 5. Numbered badge in top-left corner
  if (fillP > 0.1) {
    const bx = x + 26, by = y + 26, br = 17 * smoothstep(0.1, 0.5, fillP);
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = hlColor;
    ctx.beginPath();
    ctx.arc(bx + 2, by + 2, br, 0, TAU);
    ctx.fill();
    ctx.restore();

    const ringPts = [];
    for (let k = 0; k <= 20; k++) {
      const a = (k / 20) * TAU;
      ringPts.push([bx + Math.cos(a) * br, by + Math.sin(a) * br]);
    }
    drawWobblePolyline(ctx, ringPts, fillP, bp, wobble * 0.6, seed + 51, 1.9, INK);

    if (fillP > 0.45) {
      ctx.save();
      ctx.fillStyle = INK;
      ctx.font = '700 15px "Barlow", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(numStr, bx, by + 1);
      ctx.restore();
    }
  }

  // 6. Card icon
  if (drawIconFn && fillP > 0.05) {
    drawIconFn(ctx, x + 56, y + h * 0.60, fillP, bp, wobble);
  }

  // 7. Crisp sketchnote title + highlighter underline + subtitle (clipped left-to-right write reveal)
  if (textP > 0.02) {
    const tx = x + 114;
    const ty = y + 20;
    ctx.save();
    ctx.beginPath();
    ctx.rect(tx - 6, y + 6, (w - 118) * textP + 6, h - 12);
    ctx.clip();

    ctx.font = '700 22px "NotoSansSC", sans-serif';
    const tw = ctx.measureText(title).width;
    drawMarkerHighlightSweep(ctx, tx, ty + 20, tw + 8, 9, textP, hlColor);

    ctx.fillStyle = INK;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(title, tx, ty);

    ctx.fillStyle = SUB_INK;
    ctx.font = '500 14.5px "NotoSansSC", "Barlow", sans-serif';
    const lines = sub.split('\n');
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], tx, ty + 42 + i * 24);
    }
    ctx.restore();
  }
}

function drawCurvedArrow(ctx, p0, p1, p2, progress, markerColor, bp, wobble, seed) {
  if (progress <= 0.01) return;
  const steps = 18;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const inv = 1 - u;
    pts.push([
      inv * inv * p0[0] + 2 * inv * u * p1[0] + u * u * p2[0],
      inv * inv * p0[1] + 2 * inv * u * p1[1] + u * u * p2[1],
    ]);
  }
  // Bold amber highlighter backing stroke (never boils)
  const nDraw = Math.max(2, Math.round(pts.length * clamp(progress, 0, 1)));
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.strokeStyle = markerColor;
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.56;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < nDraw; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
  ctx.restore();

  // Fineliner ink center curve
  drawWobblePolyline(ctx, pts, progress, bp, wobble * 0.8, seed, 2.2, INK);

  // Arrowhead at tip
  if (progress > 0.78) {
    const tip = pts[pts.length - 1];
    const prev = pts[pts.length - 3];
    const ang = Math.atan2(tip[1] - prev[1], tip[0] - prev[0]);
    const headLen = 14 * smoothstep(0.78, 1.0, progress);
    const wingA = [tip[0] - Math.cos(ang - 0.45) * headLen, tip[1] - Math.sin(ang - 0.45) * headLen];
    const wingB = [tip[0] - Math.cos(ang + 0.45) * headLen, tip[1] - Math.sin(ang + 0.45) * headLen];
    drawWobblePolyline(ctx, [wingA, tip, wingB], 1, bp, wobble * 0.5, seed + 97, 2.4, INK);
  }
}

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;

  function renderCanvas(ctx2d, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const bp = st.boilPhase ?? 0;
    const wob = p.inkWobble;
    const sp = p.dotSpacing;

    // 1. Warm dot-grid notebook page (anchored to canvas, zero boil)
    ctx2d.fillStyle = p.paperTint;
    ctx2d.fillRect(0, 0, W, H);

    // Subtle notebook binder margin rule on far left
    ctx2d.save();
    ctx2d.strokeStyle = 'rgba(206, 128, 114, 0.28)';
    ctx2d.lineWidth = 1.4;
    ctx2d.beginPath();
    ctx2d.moveTo(52, 0);
    ctx2d.lineTo(52, H);
    ctx2d.stroke();
    // Subtle binder punch rings along left edge
    for (let y = 44; y < H - 24; y += 56) {
      ctx2d.fillStyle = 'rgba(130, 126, 116, 0.16)';
      ctx2d.beginPath();
      ctx2d.arc(24, y, 7, 0, TAU);
      ctx2d.fill();
      ctx2d.strokeStyle = 'rgba(90, 88, 82, 0.30)';
      ctx2d.lineWidth = 1.1;
      ctx2d.stroke();
    }
    // Crisp dot-grid matrix
    ctx2d.fillStyle = 'rgba(104, 102, 96, 0.30)';
    for (let y = sp; y < H - 10; y += sp) {
      for (let x = 64; x < W - 16; x += sp) {
        ctx2d.fillRect(x - 1, y - 1, 2, 2);
      }
    }
    ctx2d.restore();

    // 2. Top Sketchnote Banner ("思维脉络 · 太阳系能源笔记")
    if (st.headerDraw > 0.01) {
      ctx2d.save();
      const bx = 76, by = 26;
      const titleStr = '思维脉络 · 太阳系能源笔记';
      const subStr = 'SOLAR SYSTEM ENERGY SKETCHNOTE  ·  一页式知识脉络  ·  24 FPS';
      ctx2d.font = '700 36px "NotoSansSC", sans-serif';
      const tw = ctx2d.measureText(titleStr).width;
      drawMarkerHighlightSweep(ctx2d, bx, by + 30, tw + 18, 14, st.headerHighlight, p.markerColor);

      ctx2d.beginPath();
      ctx2d.rect(bx - 4, by - 4, (W - 140) * st.headerDraw, 92);
      ctx2d.clip();
      ctx2d.fillStyle = INK;
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'top';
      ctx2d.fillText(titleStr, bx + 4, by);
      ctx2d.fillStyle = SUB_INK;
      ctx2d.font = '500 14px "Barlow", "NotoSansSC", sans-serif';
      ctx2d.fillText(subStr, bx + 4, by + 50);
      ctx2d.restore();

      // Hand-drawn horizontal rule beneath header
      drawWobblePolyline(ctx2d, [[76, 104], [W - 48, 104]], st.headerDraw, bp, wob * 0.7, 101, 1.8, INK);
    }

    // 3. Node 01: Solar Radiation (Top-Left)
    drawSketchnoteCard(
      ctx2d, 78, 134, 362, 224, '01', '太阳辐射 · 光子采集',
      '日地能量通量 1361 W/m²\n光伏阵列捕获短波辐射\n直流汇流进入转换总线',
      p.markerColor, st.node1Draw, bp, wob, 201, p.paperTint,
      (g, cx, cy, fp, bPhase, wAmp) => {
        const r = 24 * fp;
        g.save();
        g.globalCompositeOperation = 'multiply';
        g.fillStyle = p.markerColor;
        g.beginPath();
        g.arc(cx, cy, r, 0, TAU);
        g.fill();
        g.restore();
        const sunPts = [];
        for (let k = 0; k <= 20; k++) {
          const a = (k / 20) * TAU;
          sunPts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
        }
        drawWobblePolyline(g, sunPts, fp, bPhase, wAmp * 0.5, 220, 2.0, INK);
        for (let rIdx = 0; rIdx < 8; rIdx++) {
          const a = (rIdx / 8) * TAU + 0.2;
          drawWobblePolyline(g, [
            [cx + Math.cos(a) * (r + 5), cy + Math.sin(a) * (r + 5)],
            [cx + Math.cos(a) * (r + 15), cy + Math.sin(a) * (r + 15)],
          ], fp, bPhase, wAmp * 0.4, 230 + rIdx, 1.8, INK);
        }
      },
    );

    // 4. Node 02: Fluid Turbine (Top-Center)
    drawSketchnoteCard(
      ctx2d, 492, 134, 362, 224, '02', '流体转化 · 涡轮发电',
      '大气热对流驱动叶轮旋转\n机械能耦合永磁同步电机\n稳频输出三相交流功率',
      MINT_HL, st.node2Draw, bp, wob, 301, p.paperTint,
      (g, cx, cy, fp, bPhase, wAmp) => {
        // Tower mast
        drawWobblePolyline(g, [[cx, cy + 4], [cx - 8, cy + 48], [cx + 8, cy + 48], [cx, cy + 4]], fp, bPhase, wAmp * 0.5, 320, 2.0, INK);
        // 3 spinning blades (1-on-2 held angle)
        for (let b = 0; b < 3; b++) {
          const a = st.turbineAngle + (b * TAU) / 3;
          const bx = cx + Math.cos(a) * 32 * fp;
          const by = cy + Math.sin(a) * 32 * fp;
          drawWobblePolyline(g, [[cx, cy], [bx, by]], fp, bPhase, wAmp * 0.4, 330 + b, 3.2, INK);
        }
        g.save();
        g.fillStyle = MINT_HL;
        g.beginPath();
        g.arc(cx, cy, 6 * fp, 0, TAU);
        g.fill();
        g.strokeStyle = INK;
        g.lineWidth = 1.8;
        g.stroke();
        g.restore();
      },
    );

    // 5. Right Panel: Energy Loop Metrics (Top-Right)
    drawSketchnoteCard(
      ctx2d, 906, 134, 326, 224, '∑', '能源闭环占比',
      '光电直供  38%\n风热涡轮  34%\n峰谷储能  28%',
      CORAL_HL, st.metricsDraw, bp, wob, 401, p.paperTint,
      (g, cx, cy, fp) => {
        // Hand-drawn mini bar chart inside icon bay
        const bars = [
          { h: 52, col: p.markerColor, x: cx - 26 },
          { h: 44, col: MINT_HL, x: cx - 6 },
          { h: 36, col: CORAL_HL, x: cx + 14 },
        ];
        g.save();
        g.globalCompositeOperation = 'multiply';
        for (const bar of bars) {
          const bh = bar.h * fp;
          g.fillStyle = bar.col;
          g.fillRect(bar.x, cy + 32 - bh, 14, bh);
          g.strokeStyle = INK;
          g.lineWidth = 1.5;
          g.strokeRect(bar.x, cy + 32 - bh, 14, bh);
        }
        g.restore();
      },
    );

    // 6. Node 03: Chemical Storage Battery (Bottom-Left)
    drawSketchnoteCard(
      ctx2d, 134, 424, 412, 226, '03', '化学储能 · 电池矩阵',
      '削峰填谷平滑昼夜波动\n液冷温控维持循环寿命\n毫秒级响应电网调频指令',
      p.markerColor, st.node3Draw, bp, wob, 501, p.paperTint,
      (g, cx, cy, fp, bPhase, wAmp) => {
        // Battery shell
        const bx = cx - 24, by = cy - 30, bw = 48, bh = 68;
        drawWobblePolyline(g, sampleRectLoop(bx, by, bw, bh, 5), fp, bPhase, wAmp * 0.5, 520, 2.2, INK);
        drawWobblePolyline(g, [[cx - 10, by], [cx - 10, by - 7], [cx + 10, by - 7], [cx + 10, by]], fp, bPhase, wAmp * 0.4, 525, 2.0, INK);
        // 4 charge cells filling with batteryCharge
        const cells = 4;
        for (let c = 0; c < cells; c++) {
          const cellP = clamp(st.batteryCharge * cells - c, 0, 1);
          if (cellP <= 0.05) continue;
          const cyCell = by + bh - 14 - c * 15;
          g.save();
          g.globalCompositeOperation = 'multiply';
          g.fillStyle = c >= 2 ? MINT_HL : p.markerColor;
          g.fillRect(bx + 6, cyCell, (bw - 12) * cellP, 11);
          g.restore();
        }
      },
    );

    // 7. Node 04: Smart Microgrid Dispatch (Bottom-Right)
    drawSketchnoteCard(
      ctx2d, 648, 424, 584, 226, '04', '智能微网 · 终端调度',
      '双向逆变器连接社区、轨道与科研负载\nAI 负荷预测动态匹配发电曲线\n构建零碳弹性分布式能源生态',
      MINT_HL, st.node4Draw, bp, wob, 601, p.paperTint,
      (g, cx, cy, fp, bPhase, wAmp) => {
        // 3 connected grid nodes triangle
        const pts = [[cx, cy - 28], [cx - 26, cy + 20], [cx + 26, cy + 20]];
        drawWobblePolyline(g, [pts[0], pts[1], pts[2], pts[0]], fp, bPhase, wAmp * 0.5, 620, 1.9, INK);
        for (let k = 0; k < 3; k++) {
          g.save();
          g.fillStyle = k === 0 ? p.markerColor : MINT_HL;
          g.beginPath();
          g.arc(pts[k][0], pts[k][1], 8 * fp, 0, TAU);
          g.fill();
          g.strokeStyle = INK;
          g.lineWidth = 1.8;
          g.stroke();
          g.restore();
        }
      },
    );

    // 8. Curved Hand-Drawn Connecting Arrows (Main Thread in Amber Marker)
    drawCurvedArrow(ctx2d, [444, 240], [468, 226], [488, 240], st.arrow12, p.markerColor, bp, wob, 701);
    drawCurvedArrow(ctx2d, [560, 362], [450, 396], [350, 420], st.arrow23, p.markerColor, bp, wob, 711);
    drawCurvedArrow(ctx2d, [550, 536], [598, 518], [642, 536], st.arrow34, p.markerColor, bp, wob, 721);
    drawCurvedArrow(ctx2d, [1068, 420], [1084, 392], [1068, 364], st.loopArrow, CORAL_HL, bp, wob, 731);

    // 9. Act 3 Traveling Energy Pulse Dot & Footer Stamp
    if (st.pulsePos > 0.01 && st.pulsePos < 0.99) {
      const pathPts = [
        [258, 246], [468, 232], [673, 246], [450, 396], [340, 536], [598, 524], [940, 536],
      ];
      const segF = st.pulsePos * (pathPts.length - 1);
      const idx = Math.min(pathPts.length - 2, Math.floor(segF));
      const frac = segF - idx;
      const px = lerp(pathPts[idx][0], pathPts[idx + 1][0], frac);
      const py = lerp(pathPts[idx][1], pathPts[idx + 1][1], frac);
      ctx2d.save();
      ctx2d.fillStyle = CORAL_HL;
      ctx2d.beginPath();
      ctx2d.arc(px, py, 8, 0, TAU);
      ctx2d.fill();
      ctx2d.strokeStyle = INK;
      ctx2d.lineWidth = 2;
      ctx2d.stroke();
      ctx2d.restore();
    }

    if (st.summaryStamp > 0.02) {
      ctx2d.save();
      const sx = 78, sy = H - 52;
      ctx2d.beginPath();
      ctx2d.rect(sx - 4, sy - 6, 620 * st.summaryStamp, 44);
      ctx2d.clip();
      drawMarkerHighlightSweep(ctx2d, sx, sy + 4, 248, 22, st.summaryStamp, p.markerColor);
      ctx2d.fillStyle = INK;
      ctx2d.font = '700 16px "NotoSansSC", "Barlow", sans-serif';
      ctx2d.textAlign = 'left';
      ctx2d.textBaseline = 'middle';
      ctx2d.fillText('NOTE #02 · 一页式能源知识地图  |  点阵双遍墨线 + 叠乘马克笔', sx + 8, sy + 15);
      ctx2d.restore();
    }
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const paperRgb = parseHexColor(p.paperTint, [250, 247, 239]);
    const markRgb = parseHexColor(p.markerColor, [242, 197, 61]);
    const inkRgb = [29, 31, 36];

    const inked = applySobelInkEdges(rgba, [w, h], {
      threshold: clamp(0.18 - p.inkWobble * 0.03, 0.06, 0.24),
      ink: inkRgb,
      paper: paperRgb,
      strength: 0.88,
    });
    const grained = applyPaperGrainVignette(inked, [w, h], {
      grain: 0.03,
      fiber: 0.025,
      vignette: 0.04,
      warmth: 0.03,
      seed: 24,
      lockToPaper: true,
    });

    const out = new Uint8ClampedArray(grained);
    const dotStep = Math.max(4, Math.round(p.dotSpacing * (w / 1280) * 2.5));
    const sweepX = Math.round(lerp(0.15, 0.92, st.u) * w);
    const bp = st.boilPhase;
    for (let y = 0; y < h; y++) {
      const onDotY = (y % dotStep) === 0;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // Dot-grid matrix
        if (onDotY && (x % dotStep) === 0) {
          out[i] = Math.round(lerp(out[i], 108, 0.45));
          out[i + 1] = Math.round(lerp(out[i + 1], 106, 0.45));
          out[i + 2] = Math.round(lerp(out[i + 2], 98, 0.45));
        }
        // Angled multiply highlighter band sweeping with time
        if (x <= sweepX && y >= Math.floor(h * 0.36) && y <= Math.floor(h * 0.64)) {
          const hatch = Math.sin((x + y * 0.65) * 0.45 + hash1d(bp, 31) * 0.4);
          const mMix = hatch > -0.35 ? 0.36 : 0.14;
          out[i] = Math.round((out[i] * lerp(255, markRgb[0], mMix)) / 255);
          out[i + 1] = Math.round((out[i + 1] * lerp(255, markRgb[1], mMix)) / 255);
          out[i + 2] = Math.round((out[i + 2] * lerp(255, markRgb[2], mMix)) / 255);
        }
      }
    }
    return out;
  }

  return {
    apply(frame, dt = 0) {
      lastState = evaluate(ctx, params, frame, dt).styleState;
      applied = true;
    },
    object: {
      applyPostToCanvas: false,
      renderCanvas,
      process,
    },
    dispose() {
      applied = false;
      lastState = null;
    },
  };
}
