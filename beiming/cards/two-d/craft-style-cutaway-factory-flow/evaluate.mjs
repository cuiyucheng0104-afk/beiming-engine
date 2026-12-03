import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeOutBack, smoothstep, TAU } from '../../_style-lib/noise.mjs';

const FPS = 24;
const DURATION = 10;

/** Pure data evaluation: continuous conveyor belt, 4-station sequential activation & throughput counter. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, FPS, DURATION);

  // Continuous belt distance & roller rotation driven by beltSpeed.
  const beltDist = t * p.beltSpeed;
  const rollerRad = beltDist * TAU * 0.85;

  // 4 stations activate sequentially as the hero wafer batch progresses across 0..7.6s.
  // Station arrival times: 0.4s, 2.4s, 4.5s, 6.5s.
  const arrivals = [0.4, 2.4, 4.5, 6.5];
  const stationLit = arrivals.map((t0) => {
    const prog = clamp((t - t0) / 0.45, 0, 1);
    return prog > 0 ? easeOutBack(prog, 1.35) : 0;
  });

  let activeStation = 1;
  if (t >= 6.5) activeStation = 4;
  else if (t >= 4.5) activeStation = 3;
  else if (t >= 2.4) activeStation = 2;

  // Machine cyclic beat actions (polisher press, laser sweep, packaging stamp, technician 2-frame step).
  const cycle = beltDist * 1.4;
  const polishStroke = 0.5 + 0.5 * Math.sin(cycle * TAU);
  const laserSweep = Math.sin(cycle * TAU * 0.75);
  const packStamp = Math.pow(Math.max(0, Math.sin(cycle * TAU * 0.85)), 3);
  const workerPose = Math.floor(beltDist * 3.0) % 2;

  // Live cleanroom throughput counter.
  const throughput = Math.floor(t * 5.2 * p.beltSpeed);
  const titleReveal = smoothstep(0.15, 0.85, t);
  const heroSettle = smoothstep(7.4, 8.6, t);

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/cutaway-factory-flow', fps: FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      beltDist,
      rollerRad,
      stationLit,
      activeStation,
      polishStroke,
      laserSweep,
      packStamp,
      workerPose,
      throughput,
      titleReveal,
      heroSettle,
      misprintOffset: p.misprintOffset,
      paperGrain: p.paperGrain,
      accentPipe: p.accentPipe,
    },
  };
}
