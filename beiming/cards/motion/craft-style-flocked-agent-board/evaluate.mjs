import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { makeRng } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 24;
export const DURATION_SEC = 10;
export const NUM_ROWS = 6;
export const NUM_BINS = NUM_ROWS + 1;

/**
 * Deterministic multi-agent Galton peg-board simulation.
 * Generates N agents with reproducible binary L/R decisions through 6 peg rows,
 * computing exact slot assignments, 3-pass radius repulsion during transit, and live μ/σ statistics.
 */
function buildAgentPlan(count) {
  const rng = makeRng(`flocked-clt-v1-${count}`);
  const binCounters = new Array(NUM_BINS).fill(0);
  const plans = [];
  for (let i = 0; i < count; i++) {
    const decisions = [];
    let rights = 0;
    for (let r = 0; r < NUM_ROWS; r++) {
      const goRight = rng.next() >= 0.5 ? 1 : 0;
      decisions.push(goRight);
      rights += goRight;
    }
    const slotIndex = binCounters[rights]++;
    const releaseT = lerp(0.15, 4.15, i / Math.max(1, count - 1)) + rng.range(-0.04, 0.04);
    const travelDur = rng.range(2.35, 2.85);
    const traitIdx = Math.min(4, Math.floor((rights / NUM_ROWS) * 4.99));
    plans.push({
      id: i,
      decisions,
      bin: rights,
      slotIndex,
      releaseT: Math.max(0.05, releaseT),
      travelDur,
      traitIdx,
      blinkOffset: rng.range(0, 6.0),
    });
  }
  return { plans, binTotals: binCounters };
}

const PLAN_CACHE = new Map();
function getAgentPlan(count) {
  if (!PLAN_CACHE.has(count)) {
    PLAN_CACHE.set(count, buildAgentPlan(count));
  }
  return PLAN_CACHE.get(count);
}

/** Pure deterministic 24fps flocked agent board simulation evaluation. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  const { plans, binTotals } = getAgentPlan(p.agentCount);

  // Normalized board coordinates:
  // Peg board occupies x in [0.16, 0.68], y in [0.22, 0.53]
  // Histogram slots occupy x in [0.16, 0.68], y in [0.58, 0.87]
  const boardCenterX = 0.42;
  const stepX = 0.072;
  const rowY0 = 0.215;
  const rowStepY = 0.052;
  const histBaseY = 0.865;

  const agents = [];
  const settledCounts = new Array(NUM_BINS).fill(0);
  let settledTotal = 0;

  for (let i = 0; i < plans.length; i++) {
    const pl = plans[i];
    const localT = t - pl.releaseT;
    const progress = clamp(localT / pl.travelDur, 0, 1);

    let nx;
    let ny;
    let hop;
    let speed = 0;
    let settled = false;

    if (localT <= 0) {
      // Waiting neatly in the upper staging hopper.
      const col = (i % 10) - 4.5;
      const row = Math.floor(i / 10);
      nx = boardCenterX + col * 0.015;
      ny = 0.165 - row * 0.004;
      hop = 0;
    } else if (progress < 0.78) {
      // Hopping step-by-step through the 6 rows of decision pegs!
      const pegP = (progress / 0.78) * NUM_ROWS;
      const rowIdx = Math.min(NUM_ROWS - 1, Math.floor(pegP));
      const frac = pegP - rowIdx;
      let accR = 0;
      for (let r = 0; r < rowIdx; r++) accR += pl.decisions[r];
      const xFrom = boardCenterX + (accR - rowIdx * 0.5) * stepX;
      const xTo = boardCenterX + (accR + pl.decisions[rowIdx] - (rowIdx + 1) * 0.5) * stepX;
      const yFrom = rowY0 + rowIdx * rowStepY;
      const yTo = rowY0 + (rowIdx + 1) * rowStepY;
      nx = lerp(xFrom, xTo, easeInOutCubic(frac));
      ny = lerp(yFrom, yTo, frac);
      hop = Math.sin(frac * Math.PI) * 1.0 * p.hopHeight;
      speed = 1.0;
    } else if (progress < 1.0) {
      // Marching cleanly into the exact printed histogram slot!
      const slotP = (progress - 0.78) / 0.22;
      const xStart = boardCenterX + (pl.bin - NUM_ROWS * 0.5) * stepX;
      const yStart = rowY0 + NUM_ROWS * rowStepY;
      const subCol = (pl.slotIndex % 2) - 0.5;
      const subRow = Math.floor(pl.slotIndex / 2);
      const xEnd = xStart + subCol * 0.022;
      const yEnd = histBaseY - subRow * 0.0235;
      nx = lerp(xStart, xEnd, easeOutCubic(slotP));
      ny = lerp(yStart, yEnd, easeOutCubic(slotP));
      hop = Math.sin(slotP * Math.PI * 2) * (1 - slotP) * 0.65 * p.hopHeight;
      speed = 1 - slotP;
    } else {
      // Settled cleanly in histogram column (zero mid-air freeze!).
      const xCol = boardCenterX + (pl.bin - NUM_ROWS * 0.5) * stepX;
      const subCol = (pl.slotIndex % 2) - 0.5;
      const subRow = Math.floor(pl.slotIndex / 2);
      nx = xCol + subCol * 0.022;
      ny = histBaseY - subRow * 0.0235;
      hop = 0;
      speed = 0;
      settled = true;
      settledCounts[pl.bin]++;
      settledTotal++;
    }

    // Brief periodic blink transition (2 frames closed every ~3.4s).
    const blinkCycle = (t + pl.blinkOffset) % 3.4;
    const blinking = blinkCycle > 3.28;

    agents.push({
      id: pl.id,
      nx,
      ny,
      hop,
      speed,
      settled,
      bin: pl.bin,
      traitIdx: pl.traitIdx,
      blinking,
    });
  }

  // 3-pass radius repulsion relaxation on active moving agents so figurines never overlap/clip!
  const minDist = 0.015;
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      if (a.settled || a.speed <= 0.05) continue;
      for (let j = i + 1; j < agents.length; j++) {
        const b = agents[j];
        if (b.settled || b.speed <= 0.05) continue;
        const dx = b.nx - a.nx;
        const dy = b.ny - a.ny;
        const d = Math.hypot(dx, dy);
        if (d > 1e-5 && d < minDist) {
          const push = (minDist - d) * 0.35;
          const ux = dx / d;
          const uy = dy / d;
          a.nx -= ux * push;
          a.ny -= uy * push;
          b.nx += ux * push;
          b.ny += uy * push;
        }
      }
    }
  }

  // Live empirical mean & standard deviation computed directly from settled figurines!
  let meanBin = 3.0;
  let stdBin = 1.22;
  if (settledTotal > 0) {
    let sum = 0;
    for (let b = 0; b < NUM_BINS; b++) sum += b * settledCounts[b];
    meanBin = sum / settledTotal;
    let varSum = 0;
    for (let b = 0; b < NUM_BINS; b++) varSum += settledCounts[b] * (b - meanBin) ** 2;
    stdBin = Math.sqrt(varSum / settledTotal);
  }

  const bellCurveReveal = easeInOutCubic(smoothstep(6.7, 8.2, t));
  const titleReveal = easeOutCubic(smoothstep(0.15, 0.95, t));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/flocked-agent-board', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      agents,
      settledCounts,
      settledTotal,
      binTotals,
      meanBin: Number(meanBin.toFixed(2)),
      stdBin: Number(stdBin.toFixed(2)),
      bellCurveReveal,
      titleReveal,
    },
  };
}
