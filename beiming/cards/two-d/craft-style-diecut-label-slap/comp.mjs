// 来源：本文件参考 肖雄 sy-style-100 固定快照里 07-sticker 画风的演示代码改写（改名、调参与重组都算派生），
// 按其 MIT 许可使用并保留版权声明（许可全文 docs/rights/third-party-notices/XIAOXIONG-MIT.txt）；演示片题材、角色与屏上文字为本项目原创。
// @provenance sy-style-100@e41dee31:styles/07-sticker/index.html
// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 北冥引擎 Beiming Engine
// SPDX-FileCopyrightText: 2026 肖雄 XIAOXIONG
// bm/diecut-label-slap comp side. renderCanvas paints the 10 s sticker board: a self-healing cutting mat seen
// from above, vector labels with a white die-cut margin that follows the artwork, a two-level soft shadow that
// tightens as each label lands, a glossy streak across fresh vinyl, paint-marker arrows and a camera over the mat.
// process() slaps any frame onto the mat as one die-cut label (white margin, resting shadow, moving glint).
// Pure isomorphic ES module: zero host imports, zero nondeterministic globals.

import { checkRgba, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, TAU } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';
import { mixRgb, parseHexColor } from '../../_style-lib/raster.mjs';
import {
  ARROWS, CARD_ID, MAT, PARAMS_SPEC, PIECES, VIEW, arrowPoint, evaluate,
} from './evaluate.mjs';

/** Glyphs each repo font subset carries; nothing else may be put on screen as text. */
export const FONT_SUBSETS = Object.freeze({
  NotoSansSC: ' %0123456789:AIkm·…中乐书分别发口吴品回复奇导已念截提有未样概止洋淞片牌眼短聘能航识距还远送醒钟镜',
  MaShanZheng: '北冥',
  Barlow: ' %.0123456789:AIKMkm·…',
});
const FAMILY = Object.freeze({ sans: 'NotoSansSC', brush: 'MaShanZheng', figures: 'Barlow' });
const font = (weight, px, family) => `${weight} ${Math.round(px)}px "${FAMILY[family]}"`;

const INK = '#1B2433';
const VINYL_WHITE = '#FBFAF5';
const LINE = 5;
/** Extra canvas margin around each label so blurred, lifted shadows never clip. */
const BAKE_MARGIN = 34;
const SHADOW_REST = 0.5;
const SHADOW_AIR = 0.34;
const MAX_ZOOM = 1.05;

/** Where a label's shadow falls (design units) for a given lift; light comes from the upper left. */
export function shadowOffset(lift, liftPx) {
  return [5 + 0.72 * liftPx * lift, 8 + liftPx * lift];
}

// ---------- pen: paints either the artwork or its die-cut silhouette ----------

/**
 * cutColor = null paints the artwork; a colour paints the silhouette grown by `border` on every side
 * (fills are also stroked 2*border wide, strokes widened by 2*border, text outlined), which is the
 * white vinyl margin a die-cut leaves around printed art.
 */
function makePen(g, cutColor, border) {
  const cut = cutColor !== null;
  return {
    g,
    cut,
    fill(color, outline = LINE) {
      g.lineJoin = 'round';
      g.lineCap = 'round';
      if (cut) {
        g.fillStyle = cutColor;
        g.fill();
        g.lineWidth = border * 2 + outline;
        g.strokeStyle = cutColor;
        g.stroke();
        return;
      }
      g.fillStyle = color;
      g.fill();
      if (outline > 0) {
        g.lineWidth = outline;
        g.strokeStyle = INK;
        g.stroke();
      }
    },
    line(color, width) {
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.lineWidth = width + (cut ? border * 2 : 0);
      g.strokeStyle = cut ? cutColor : color;
      g.stroke();
    },
    word(text, x, y, fnt, color) {
      g.font = fnt;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      if (cut) {
        g.lineJoin = 'round';
        g.lineWidth = border * 2;
        g.strokeStyle = cutColor;
        g.strokeText(text, x, y);
        g.fillStyle = cutColor;
      } else {
        g.fillStyle = color;
      }
      g.fillText(text, x, y);
    },
  };
}

function roundBox(g, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  g.beginPath();
  g.moveTo(x + rr, y);
  g.arcTo(x + w, y, x + w, y + h, rr);
  g.arcTo(x + w, y + h, x, y + h, rr);
  g.arcTo(x, y + h, x, y, rr);
  g.arcTo(x, y, x + w, y, rr);
  g.closePath();
}

function disc(g, x, y, r) {
  g.beginPath();
  g.arc(x, y, r, 0, TAU);
}

function poly(g, pts) {
  g.beginPath();
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath();
}

function starPoly(g, cx, cy, points, rOut, rIn, rot = -Math.PI / 2, jitter = 0, seed = 0) {
  const pts = [];
  for (let i = 0; i < points * 2; i++) {
    const a = rot + (i / (points * 2)) * TAU;
    const r = (i % 2 ? rIn : rOut) * (1 + jitter * (hash1d(i, seed) - 0.5));
    pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  poly(g, pts);
}

// ---------- artwork, one function per label kind; local box is (0,0)-(w,h) ----------

const ART = {
  title(p, w, h, spec) {
    roundBox(p.g, 0, 0, w, h, 30);
    p.fill('#FFD44D');
    if (!p.cut) {
      roundBox(p.g, 12, 12, w - 24, h - 24, 20);
      p.line('rgba(27, 36, 51, 0.18)', 3);
    }
    p.word(spec.word, w / 2, h / 2 + 3, font(900, h * 0.56, 'sans'), INK);
  },

  badge(p, w, h, spec) {
    disc(p.g, w / 2, h / 2, w / 2);
    p.fill(INK, 0);
    p.word(spec.word, w / 2, h / 2 + 2, font(500, w * 0.66, 'figures'), '#FFFFFF');
  },

  pill(p, w, h, spec) {
    roundBox(p.g, 0, 0, w, h, h / 2);
    p.fill(spec.fill);
    const px = spec.family === 'brush' ? h * 0.72 : h * (spec.word.length > 6 ? 0.5 : 0.6);
    p.word(spec.word, w / 2, h / 2 + 2, font(spec.family === 'brush' ? 400 : 900, px, spec.family), spec.ink ?? '#FFFFFF');
  },

  tag(p, w, h, spec) {
    roundBox(p.g, 0, 0, w, h, 14);
    p.fill(INK, 0);
    p.word(spec.word, w / 2, h / 2 + 2, font(500, h * 0.62, 'figures'), '#FFD44D');
  },

  note(p, w, h, spec) {
    const c = 46;
    poly(p.g, [[0, 0], [w, 0], [w, h - c], [w - c, h], [0, h]]);
    p.fill(spec.fill, 3);
    if (!p.cut) {
      const g = p.g;
      g.fillStyle = 'rgba(27, 36, 51, 0.07)';
      g.fillRect(2, 2, w - 4, 28);
      // the peeled corner: the vinyl's pale back folded over the face, with a soft crease shadow
      poly(g, [[w - c - 6, h - c - 6], [w, h - c], [w - c, h]]);
      g.fillStyle = 'rgba(27, 36, 51, 0.16)';
      g.fill();
      poly(g, [[w - c, h - c], [w, h - c], [w - c, h]]);
      p.fill('#E9E6DC', 3);
    }
    p.word(spec.word, w / 2 - 10, h / 2 + 8, font(700, 54, 'sans'), INK);
  },

  lighthouse(p, w, h) {
    const g = p.g;
    // beams first so the die-cut margin wraps them too
    poly(g, [[120, 62], [6, 28], [6, 100]]);
    p.fill('rgba(255, 222, 110, 0.6)', 0);
    poly(g, [[120, 62], [234, 20], [234, 92]]);
    p.fill('rgba(255, 222, 110, 0.6)', 0);
    g.beginPath();
    g.moveTo(48, 232);
    g.quadraticCurveTo(58, 196, 100, 194);
    g.lineTo(150, 192);
    g.quadraticCurveTo(198, 196, 206, 232);
    g.closePath();
    p.fill('#56606B');
    const edge = (y, side) => (side < 0 ? 84 + ((206 - y) / 120) * 14 : 156 - ((206 - y) / 120) * 14);
    poly(g, [[84, 206], [156, 206], [142, 86], [98, 86]]);
    p.fill('#FFFFFF');
    if (!p.cut) {
      for (const [y0, y1] of [[86, 108], [134, 158], [182, 206]]) {
        poly(g, [[edge(y1, -1), y1], [edge(y1, 1), y1], [edge(y0, 1), y0], [edge(y0, -1), y0]]);
        p.fill('#E2483D', 4);
      }
      roundBox(g, 113, 184, 14, 22, 6);
      p.fill(INK, 0);
    }
    roundBox(g, 90, 76, 60, 12, 3);
    p.fill(INK, 0);
    roundBox(g, 100, 46, 40, 32, 4);
    p.fill('#FFE07A');
    poly(g, [[94, 48], [146, 48], [120, 22]]);
    p.fill('#E2483D');
    disc(g, 120, 17, 5);
    p.fill(INK, 0);
  },

  compass(p, w, h) {
    const g = p.g;
    g.beginPath();
    g.arc(120, 14, 11, 0, TAU);
    p.line('#E7B04A', 6);
    disc(g, 120, 124, 106);
    p.fill('#E7B04A');
    if (p.cut) return;
    disc(g, 120, 124, 88);
    p.fill('#FFF6E0');
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * TAU;
      const r0 = i % 4 === 0 ? 66 : 76;
      g.beginPath();
      g.moveTo(120 + Math.cos(a) * r0, 124 + Math.sin(a) * r0);
      g.lineTo(120 + Math.cos(a) * 84, 124 + Math.sin(a) * 84);
      p.line(INK, i % 4 === 0 ? 5 : 3);
    }
    g.save();
    g.translate(120, 124);
    g.rotate(0.42);
    poly(g, [[0, -70], [15, 0], [-15, 0]]);
    p.fill('#E2483D', 4);
    poly(g, [[0, 70], [15, 0], [-15, 0]]);
    p.fill('#2B4C7E', 4);
    g.restore();
    disc(g, 120, 124, 10);
    p.fill('#E7B04A', 4);
  },

  boat(p, w, h) {
    const g = p.g;
    g.beginPath();
    g.moveTo(6, 168);
    for (let i = 0; i < 6; i++) {
      const x = 6 + i * 41.3;
      g.quadraticCurveTo(x + 20.6, 146, x + 41.3, 168);
    }
    g.lineTo(254, 224);
    g.lineTo(6, 224);
    g.closePath();
    p.fill('#2F7FD6');
    g.beginPath();
    g.moveTo(176, 142);
    g.lineTo(176, 36);
    p.line(INK, 6);
    poly(g, [[180, 40], [232, 104], [180, 104]]);
    p.fill('#FFD44D');
    poly(g, [[36, 140], [226, 140], [198, 182], [66, 182]]);
    p.fill('#E2483D');
    roundBox(g, 82, 100, 64, 40, 6);
    p.fill('#FFFFFF');
    if (p.cut) return;
    disc(g, 114, 120, 9);
    p.fill('#6EC6F0', 3);
    g.beginPath();
    g.moveTo(52, 156);
    g.lineTo(212, 156);
    p.line('#FFFFFF', 5);
    for (let i = 0; i < 5; i++) {
      g.beginPath();
      g.moveTo(22 + i * 48, 200);
      g.quadraticCurveTo(34 + i * 48, 192, 46 + i * 48, 200);
      p.line('#BFE6F2', 4);
    }
  },

  sky(p, w, h) {
    const g = p.g;
    disc(g, 120, 120, 108);
    p.fill('#203A6B');
    if (p.cut) return;
    g.beginPath();
    g.ellipse(120, 120, 86, 30, -0.4, 0, TAU);
    p.line('rgba(191, 230, 242, 0.35)', 3);
    starPoly(g, 120, 116, 4, 70, 15);
    p.fill('#FFD44D', 4);
    starPoly(g, 58, 70, 4, 20, 5);
    p.fill('#FFF6E0', 3);
    starPoly(g, 176, 178, 4, 15, 4);
    p.fill('#FFF6E0', 3);
    disc(g, 180, 62, 5);
    p.fill('#FFFFFF', 0);
    disc(g, 64, 170, 4);
    p.fill('#FFFFFF', 0);
  },

  burst(p, w, h) {
    starPoly(p.g, w / 2, h / 2, 26, w / 2 - 6, w / 2 * 0.78, -Math.PI / 2, 0.08, 7);
    p.fill('#F2553C');
    if (p.cut) return;
    disc(p.g, w / 2, h / 2, w * 0.31);
    p.fill('#FF8A4A', 0);
  },

  kun(p, w, h) {
    const g = p.g;
    // spout first: part of the silhouette
    g.beginPath();
    g.moveTo(170, 84);
    g.bezierCurveTo(150, 50, 120, 40, 104, 18);
    g.bezierCurveTo(132, 30, 160, 30, 172, 12);
    g.bezierCurveTo(186, 30, 214, 30, 240, 20);
    g.bezierCurveTo(222, 42, 194, 52, 180, 84);
    g.closePath();
    p.fill('#9FE2F5');
    g.beginPath();
    g.moveTo(30, 200);
    g.bezierCurveTo(30, 110, 130, 70, 250, 78);
    g.bezierCurveTo(360, 86, 430, 130, 470, 170);
    g.lineTo(540, 96);
    g.quadraticCurveTo(536, 150, 516, 178);
    g.quadraticCurveTo(540, 210, 548, 252);
    g.lineTo(468, 204);
    g.bezierCurveTo(420, 252, 330, 286, 220, 284);
    g.bezierCurveTo(110, 282, 30, 262, 30, 200);
    g.closePath();
    p.fill('#2B5DAE');
    if (p.cut) return;
    g.beginPath();
    g.moveTo(60, 232);
    g.bezierCurveTo(120, 276, 300, 288, 404, 234);
    g.bezierCurveTo(300, 262, 140, 258, 60, 232);
    g.closePath();
    p.fill('#BFE6F2', 4);
    g.beginPath();
    g.moveTo(120, 98);
    g.bezierCurveTo(210, 72, 340, 92, 440, 156);
    g.bezierCurveTo(340, 112, 220, 100, 120, 98);
    g.closePath();
    p.fill('#1F4888', 0);
    for (const [x, y, r] of [[230, 120, 7], [272, 116, 5], [312, 128, 6], [352, 140, 5], [258, 146, 4], [300, 156, 5]]) {
      disc(g, x, y, r);
      p.fill('#E6F6FB', 0);
    }
    poly(g, [[232, 236], [306, 292], [300, 240]]);
    p.fill('#244F95', 4);
    disc(g, 110, 168, 17);
    p.fill('#FFFFFF', 4);
    disc(g, 114, 170, 8);
    p.fill(INK, 0);
    g.beginPath();
    g.moveTo(42, 214);
    g.quadraticCurveTo(80, 226, 124, 214);
    p.line(INK, 4);
  },

  bird(p, w, h) {
    const g = p.g;
    const wing = (m) => {
      const X = (x) => (m ? w - x : x);
      g.beginPath();
      g.moveTo(X(84), 94);
      g.quadraticCurveTo(X(34), 30, X(6), 50);
      g.quadraticCurveTo(X(38), 76, X(30), 100);
      g.quadraticCurveTo(X(60), 106, X(86), 110);
      g.closePath();
      p.fill('#F7C35A');
    };
    wing(false);
    wing(true);
    poly(g, [[70, 102], [34, 138], [76, 126]]);
    p.fill('#E79A2E');
    g.beginPath();
    g.ellipse(110, 104, 48, 30, -0.15, 0, TAU);
    p.fill('#F3A73B');
    disc(g, 152, 78, 22);
    p.fill('#F3A73B');
    poly(g, [[168, 70], [198, 78], [168, 88]]);
    p.fill('#E2483D', 4);
    if (p.cut) return;
    disc(g, 156, 74, 4.5);
    p.fill(INK, 0);
  },

  star(p, w, h) {
    starPoly(p.g, w / 2, h / 2 + 4, 5, w / 2 - 6, (w / 2 - 6) * 0.46);
    p.fill('#FFD44D');
  },

  eye(p, w, h) {
    const g = p.g;
    g.beginPath();
    g.moveTo(8, 70);
    g.quadraticCurveTo(90, -8, 172, 70);
    g.quadraticCurveTo(90, 142, 8, 70);
    g.closePath();
    p.fill('#FFFFFF');
    for (const [x0, y0, x1, y1] of [[48, 40, 40, 22], [90, 32, 90, 12], [132, 40, 140, 22]]) {
      g.beginPath();
      g.moveTo(x0, y0);
      g.lineTo(x1, y1);
      p.line(INK, 5);
    }
    if (p.cut) return;
    disc(g, 90, 70, 30);
    p.fill('#3C82D8', 4);
    disc(g, 90, 70, 13);
    p.fill(INK, 0);
    disc(g, 100, 60, 6);
    p.fill('#FFFFFF', 0);
  },

  wave(p, w, h) {
    const g = p.g;
    g.beginPath();
    g.moveTo(10, 154);
    g.bezierCurveTo(10, 62, 90, 10, 152, 40);
    g.bezierCurveTo(112, 42, 82, 82, 112, 112);
    g.bezierCurveTo(132, 130, 162, 122, 168, 154);
    g.closePath();
    p.fill('#2F7FD6');
    if (p.cut) return;
    g.beginPath();
    g.moveTo(40, 150);
    g.bezierCurveTo(40, 96, 76, 62, 112, 58);
    g.bezierCurveTo(84, 80, 76, 118, 98, 150);
    g.closePath();
    p.fill('#6EC6F0', 0);
    for (const [x, y, r] of [[150, 34, 7], [164, 48, 5], [138, 22, 4]]) {
      disc(g, x, y, r);
      p.fill('#FFFFFF', 3);
    }
  },

  seal(p, w, h, spec) {
    disc(p.g, w / 2, h / 2, w / 2 - 4);
    p.fill('#D8342C');
    if (!p.cut) {
      disc(p.g, w / 2, h / 2, w / 2 - 18);
      p.line('#FFF1DC', 4);
    }
    p.word(spec.word, w / 2, h / 2 + 4, font(400, w * 0.36, 'brush'), '#FFF1DC');
  },
};

/** Draw one label's artwork (cutColor null) or its die-cut silhouette, centred on the origin. */
function paintLabel(g, spec, cutColor, border) {
  g.save();
  g.translate(-spec.w / 2, -spec.h / 2);
  ART[spec.art](makePen(g, cutColor, border), spec.w, spec.h, spec);
  g.restore();
}

// ---------- cutting mat ----------

function paintMat(g, matColor, grain) {
  const { w, h } = MAT;
  g.fillStyle = matColor;
  g.fillRect(0, 0, w, h);
  if (grain) {
    // rubber mottling and old knife scores, all hashed so every render is identical
    for (let i = 0; i < 7000; i++) {
      const light = hash1d(i, 11) < 0.5;
      g.fillStyle = light ? `rgba(255, 255, 255, ${(hash1d(i, 12) * 0.04).toFixed(3)})`
        : `rgba(0, 0, 0, ${(hash1d(i, 12) * 0.05).toFixed(3)})`;
      const s = 2 + hash1d(i, 13) * 4;
      g.fillRect(hash1d(i, 14) * w, hash1d(i, 15) * h, s, s);
    }
    g.lineWidth = 1.3;
    for (let i = 0; i < 48; i++) {
      const x = hash1d(i, 21) * w;
      const y = hash1d(i, 22) * h;
      const a = hash1d(i, 23) * Math.PI;
      const l = 50 + hash1d(i, 24) * 220;
      g.strokeStyle = `rgba(255, 255, 255, ${(0.04 + hash1d(i, 25) * 0.05).toFixed(3)})`;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  }
  const FINE = 30;
  const BOLD = FINE * 5;
  for (let x = 0; x <= w; x += FINE) {
    const bold = x % BOLD === 0;
    g.strokeStyle = bold ? 'rgba(222, 242, 238, 0.36)' : 'rgba(222, 242, 238, 0.14)';
    g.lineWidth = bold ? 2.2 : 1;
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, h);
    g.stroke();
  }
  for (let y = 0; y <= h; y += FINE) {
    const bold = y % BOLD === 0;
    g.strokeStyle = bold ? 'rgba(222, 242, 238, 0.36)' : 'rgba(222, 242, 238, 0.14)';
    g.lineWidth = bold ? 2.2 : 1;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(w, y);
    g.stroke();
  }
  // ruler ticks and figures along the top and left edges
  g.strokeStyle = 'rgba(232, 246, 242, 0.6)';
  g.lineWidth = 2;
  for (let x = FINE; x < w; x += FINE) {
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, x % BOLD === 0 ? 26 : 10);
    g.stroke();
  }
  for (let y = FINE; y < h; y += FINE) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(y % BOLD === 0 ? 26 : 10, y);
    g.stroke();
  }
  g.fillStyle = 'rgba(232, 246, 242, 0.62)';
  g.font = font(500, 22, 'figures');
  g.textBaseline = 'top';
  g.textAlign = 'left';
  for (let x = BOLD, n = 1; x < w; x += BOLD, n++) g.fillText(String(n), x + 5, 30);
  g.textBaseline = 'bottom';
  for (let y = BOLD, n = 1; y < h; y += BOLD, n++) g.fillText(String(n), 32, y - 4);
  // 45-degree guides and a protractor quarter in the lower-left corner
  g.strokeStyle = 'rgba(222, 242, 238, 0.11)';
  g.lineWidth = 1.6;
  for (let k = -h; k < w; k += 640) {
    g.beginPath();
    g.moveTo(k, h);
    g.lineTo(k + h, 0);
    g.stroke();
  }
  g.strokeStyle = 'rgba(222, 242, 238, 0.3)';
  g.lineWidth = 2;
  for (const r of [380, 420]) {
    g.beginPath();
    g.arc(0, h, r, -Math.PI / 2, 0);
    g.stroke();
  }
  for (let d = 5; d < 90; d += 5) {
    const a = -(d / 180) * Math.PI;
    const r0 = d % 15 === 0 ? 350 : 380;
    g.beginPath();
    g.moveTo(Math.cos(a) * r0, h + Math.sin(a) * r0);
    g.lineTo(Math.cos(a) * 420, h + Math.sin(a) * 420);
    g.stroke();
  }
  g.fillStyle = 'rgba(232, 246, 242, 0.5)';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const d of [30, 60]) {
    const a = -(d / 180) * Math.PI;
    g.fillText(String(d), Math.cos(a) * 322, h + Math.sin(a) * 322);
  }
}

// ---------- paint marker ----------

function paintArrow(g, a, st) {
  if (st.draw <= 0) return;
  const seed = a.id.length * 3.1 + a.from[0] * 0.01;
  const steps = 36;
  const n = Math.max(1, Math.round(steps * st.draw));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * st.draw;
    const [x, y] = arrowPoint(a, u);
    const j = 2.2 * Math.sin(u * 15 + seed);
    pts.push([x + j, y - j * 0.7]);
  }
  const trace = (dx, dy) => {
    g.beginPath();
    pts.forEach(([x, y], i) => (i ? g.lineTo(x + dx, y + dy) : g.moveTo(x + dx, y + dy)));
  };
  g.lineCap = 'round';
  g.lineJoin = 'round';
  trace(0, 0);
  g.strokeStyle = 'rgba(246, 244, 236, 0.93)';
  g.lineWidth = 9;
  g.stroke();
  trace(1.4, 1.4);
  g.strokeStyle = 'rgba(176, 196, 192, 0.35)';
  g.lineWidth = 2.6;
  g.stroke();
  if (st.head > 0) {
    const [x1, y1, cx, cy] = arrowPoint(a, 1);
    const ang = Math.atan2(y1 - cy, x1 - cx);
    const len = 40 * st.head;
    for (const s of [-0.52, 0.52]) {
      g.beginPath();
      g.moveTo(x1, y1);
      g.lineTo(x1 - Math.cos(ang + s) * len, y1 - Math.sin(ang + s) * len);
      g.strokeStyle = 'rgba(246, 244, 236, 0.93)';
      g.lineWidth = 9;
      g.stroke();
    }
  }
}

// ---------- baking (browser) ----------

function makeSurface(g, w, h) {
  const doc = g?.canvas?.ownerDocument;
  if (doc && typeof doc.createElement === 'function') {
    const c = doc.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  if (typeof globalThis.OffscreenCanvas === 'function') return new globalThis.OffscreenCanvas(w, h);
  return null;
}

function bakeLabel(g, spec, scale, border) {
  const pad = border + BAKE_MARGIN;
  const dw = spec.w + pad * 2;
  const dh = spec.h + pad * 2;
  const cw = Math.ceil(dw * scale);
  const ch = Math.ceil(dh * scale);
  const mask = makeSurface(g, cw, ch);
  if (!mask) return null;
  const face = makeSurface(g, cw, ch);
  const near = makeSurface(g, cw, ch);
  const far = makeSurface(g, cw, ch);
  const centre = (c) => c.setTransform(scale, 0, 0, scale, (dw / 2) * scale, (dh / 2) * scale);

  const m = mask.getContext('2d');
  centre(m);
  paintLabel(m, spec, '#000000', border);

  const fc = face.getContext('2d');
  fc.globalAlpha = 0.3;
  fc.drawImage(mask, 1.2 * scale, 2 * scale);
  fc.globalAlpha = 1;
  centre(fc);
  paintLabel(fc, spec, VINYL_WHITE, border);
  paintLabel(fc, spec, null, border);
  // fixed vinyl sheen: a soft lighter upper-left, a hair darker lower-right, only on the label itself
  fc.setTransform(1, 0, 0, 1, 0, 0);
  fc.globalCompositeOperation = 'source-atop';
  const sg = fc.createLinearGradient(0, 0, cw, ch);
  sg.addColorStop(0, 'rgba(255, 255, 255, 0.22)');
  sg.addColorStop(0.44, 'rgba(255, 255, 255, 0.05)');
  sg.addColorStop(0.46, 'rgba(255, 255, 255, 0)');
  sg.addColorStop(1, 'rgba(0, 0, 0, 0.06)');
  fc.fillStyle = sg;
  fc.fillRect(0, 0, cw, ch);
  fc.globalCompositeOperation = 'source-over';

  for (const [surface, blur] of [[near, 3.5], [far, 16]]) {
    const sc = surface.getContext('2d');
    sc.filter = `blur(${(blur * scale).toFixed(2)}px)`;
    sc.drawImage(mask, 0, 0);
    sc.filter = 'none';
  }
  return { face, mask, near, far, cw, ch, dw, dh };
}

function paintSheen(g, scratch, baked, centre, strength) {
  const sc = scratch.getContext('2d');
  const { cw, ch } = baked;
  sc.setTransform(1, 0, 0, 1, 0, 0);
  sc.globalCompositeOperation = 'source-over';
  sc.clearRect(0, 0, cw, ch);
  sc.drawImage(baked.mask, 0, 0);
  sc.globalCompositeOperation = 'source-in';
  const gr = sc.createLinearGradient(0, ch * 0.2, cw, ch * 0.8);
  const a = clamp(centre - 0.13, 0, 1);
  const b = clamp(centre, 0, 1);
  const c = clamp(centre + 0.09, 0, 1);
  gr.addColorStop(0, 'rgba(255, 255, 255, 0)');
  if (a > 0) gr.addColorStop(a, 'rgba(255, 255, 255, 0)');
  gr.addColorStop(b, `rgba(255, 255, 255, ${(0.9 * strength).toFixed(3)})`);
  if (c < 1) gr.addColorStop(c, 'rgba(255, 255, 255, 0)');
  gr.addColorStop(1, 'rgba(255, 255, 255, 0)');
  sc.fillStyle = gr;
  sc.fillRect(0, 0, cw, ch);
  sc.globalCompositeOperation = 'source-over';
  g.drawImage(scratch, 0, 0, cw, ch, -baked.dw / 2, -baked.dh / 2, baked.dw, baked.dh);
}

// ---------- process(): any frame becomes one label slapped on the mat ----------

/** Signed distance to a rounded box centred on the origin (negative inside). */
function roundBoxDistance(px, py, hx, hy, r) {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const FILTER_TILT = -0.035;
/** Resting height of the filter label above the mat, as a fraction of a full lift. */
const FILTER_REST_LIFT = 0.25;

export function create(ctx = {}, givenParams = {}) {
  const params = resolveStyleParams({ id: CARD_ID, params: PARAMS_SPEC }, givenParams);
  let applied = false;
  let lastState = null;
  let bakedFor = null;
  let mat = null;
  let labels = null;
  let scratch = null;

  function bake(g, k) {
    const key = `${k.toFixed(5)}`;
    if (bakedFor === key) return;
    bakedFor = key;
    const scale = k * MAX_ZOOM;
    mat = makeSurface(g, Math.ceil(MAT.w * scale), Math.ceil(MAT.h * scale));
    labels = null;
    scratch = null;
    if (!mat) return;
    const mg = mat.getContext('2d');
    mg.setTransform(scale, 0, 0, scale, 0, 0);
    paintMat(mg, params.matColor, true);
    labels = PIECES.map((spec) => bakeLabel(g, spec, scale, params.borderPx));
    scratch = makeSurface(g, Math.max(...labels.map((b) => b.cw)), Math.max(...labels.map((b) => b.ch)));
  }

  function renderCanvas(g, size, externalState = null) {
    const [W, H] = size;
    const st = externalState ?? lastState ?? evaluate(ctx, params, 0, 0).styleState;
    const p = st.params ?? params;
    const k = W / VIEW.w;
    bake(g, k);
    const deep = mixRgb(parseHexColor(p.matColor), [0, 0, 0], 0.45);
    g.save();
    g.fillStyle = `rgb(${deep.join(', ')})`;
    g.fillRect(0, 0, W, H);
    g.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in g) g.imageSmoothingQuality = 'high';
    const cam = st.camera;
    g.scale(k, (H / VIEW.h));
    g.translate(VIEW.w / 2 + st.thump.x, VIEW.h / 2 + st.thump.y);
    g.scale(cam.z, cam.z);
    g.translate(-cam.x, -cam.y);
    if (mat) g.drawImage(mat, 0, 0, MAT.w, MAT.h);
    else paintMat(g, p.matColor, false);
    ARROWS.forEach((a, i) => paintArrow(g, a, st.arrows[i]));

    PIECES.forEach((spec, i) => {
      const ls = st.pieces[i];
      if (!ls.on) return;
      const rot = spec.tilt + ls.spin;
      const baked = labels?.[i];
      if (!baked) {
        g.save();
        g.translate(spec.x, spec.y);
        g.rotate(rot);
        g.scale(ls.scale, ls.scale);
        paintLabel(g, spec, VINYL_WHITE, p.borderPx);
        paintLabel(g, spec, null, p.borderPx);
        g.restore();
        return;
      }
      const [ox, oy] = shadowOffset(ls.lift, p.liftPx);
      g.save();
      g.translate(spec.x + ox, spec.y + oy);
      g.rotate(rot);
      g.scale(ls.scale, ls.scale);
      const total = SHADOW_REST + (SHADOW_AIR - SHADOW_REST) * ls.lift;
      if (ls.lift < 1) {
        g.globalAlpha = total * (1 - ls.lift);
        g.drawImage(baked.near, -baked.dw / 2, -baked.dh / 2, baked.dw, baked.dh);
      }
      if (ls.lift > 0) {
        g.globalAlpha = total * ls.lift;
        g.drawImage(baked.far, -baked.dw / 2, -baked.dh / 2, baked.dw, baked.dh);
      }
      g.globalAlpha = 1;
      g.restore();
      g.save();
      g.translate(spec.x, spec.y);
      g.rotate(rot);
      g.scale(ls.scale, ls.scale);
      g.drawImage(baked.face, -baked.dw / 2, -baked.dh / 2, baked.dw, baked.dh);
      if (ls.sheen !== null && scratch && p.glossStrength > 0) paintSheen(g, scratch, baked, ls.sheen, p.glossStrength);
      g.restore();
    });
    g.restore();

    // overhead lamp: warm pool upper left, falling off to a dim rim
    const lamp = g.createRadialGradient(W * 0.4, H * 0.3, 0, W * 0.5, H * 0.5, W * 0.82);
    lamp.addColorStop(0, 'rgba(255, 246, 226, 0.12)');
    lamp.addColorStop(0.55, 'rgba(255, 246, 226, 0)');
    lamp.addColorStop(1, 'rgba(3, 10, 14, 0.48)');
    g.fillStyle = lamp;
    g.fillRect(0, 0, W, H);
  }

  function process(rgba, size) {
    if (!applied) {
      throw new Error(`${CARD_ID}: apply(frame, dt) must be called before process()`);
    }
    const [w, h] = checkRgba(rgba, size, CARD_ID);
    const st = lastState;
    const p = st.params;
    const s = w / VIEW.w;
    const matRgb = parseHexColor(p.matColor);
    const grid = mixRgb(matRgb, [226, 244, 240], 0.16);
    const gridBold = mixRgb(matRgb, [226, 244, 240], 0.34);
    const white = parseHexColor(VINYL_WHITE);
    const fine = Math.max(4, Math.round(30 * s));
    const border = Math.max(1, p.borderPx * s);
    const hx = w * 0.4;
    const hy = h * 0.39;
    const rad = Math.min(hx, hy) * 0.16 + border;
    const ix = hx - border;
    const iy = hy - border;
    const irad = Math.max(0, rad - border);
    const cx = w * 0.5;
    const cy = h * 0.49;
    const cos = Math.cos(FILTER_TILT);
    const sin = Math.sin(FILTER_TILT);
    const [sox, soy] = shadowOffset(FILTER_REST_LIFT, p.liftPx).map((v) => v * s);
    const soft = Math.max(1, 9 * s);
    const band = st.filterGlint;
    const gloss = 0.55 * p.glossStrength;
    const out = new Uint8ClampedArray(rgba.length);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const onBold = x % (fine * 5) === 0 || y % (fine * 5) === 0;
        const onFine = x % fine === 0 || y % fine === 0;
        const base = onBold ? gridBold : onFine ? grid : matRgb;
        const px = x + 0.5 - cx;
        const py = y + 0.5 - cy;
        const shx = (px - sox) * cos + (py - soy) * sin;
        const shy = -(px - sox) * sin + (py - soy) * cos;
        const ds = roundBoxDistance(shx, shy, hx, hy, rad);
        const shade = 0.42 * (1 - clamp((ds + soft) / (2 * soft), 0, 1));
        let r = base[0] * (1 - shade);
        let gg = base[1] * (1 - shade);
        let b = base[2] * (1 - shade);
        const lx = px * cos + py * sin;
        const ly = -px * sin + py * cos;
        const cover = clamp(0.5 - roundBoxDistance(lx, ly, hx, hy, rad), 0, 1);
        if (cover > 0) {
          const art = clamp(0.5 - roundBoxDistance(lx, ly, ix, iy, irad), 0, 1);
          let sr = white[0];
          let sg = white[1];
          let sb = white[2];
          if (art > 0) {
            const sx = clamp(Math.floor(((lx + ix) / (2 * ix)) * w), 0, w - 1);
            const sy = clamp(Math.floor(((ly + iy) / (2 * iy)) * h), 0, h - 1);
            const j = (sy * w + sx) * 4;
            sr += (rgba[j] - sr) * art;
            sg += (rgba[j + 1] - sg) * art;
            sb += (rgba[j + 2] - sb) * art;
          }
          const q = ((lx / hx) * 0.8 + (ly / hy) * 0.2 + 1) / 2;
          const glint = gloss * Math.max(0, 1 - Math.abs(q - band) / 0.08);
          sr += (255 - sr) * glint;
          sg += (255 - sg) * glint;
          sb += (255 - sb) * glint;
          r += (sr - r) * cover;
          gg += (sg - gg) * cover;
          b += (sb - b) * cover;
        }
        out[i] = r;
        out[i + 1] = gg;
        out[i + 2] = b;
        out[i + 3] = rgba[i + 3];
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
      lastState = null;
      applied = false;
      bakedFor = null;
      mat = null;
      labels = null;
      scratch = null;
    },
  };
}
