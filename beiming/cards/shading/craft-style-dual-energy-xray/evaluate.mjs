import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

/** Pure deterministic 30fps airport dual-energy X-ray conveyor & inspection evaluation. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  // Act 1: Carry-on suitcase glides onto the belt and decelerates smoothly to stop by t=2.9s.
  const beltProgress = easeOutCubic(clamp((t * p.sweepSpeed) / 2.85, 0, 1));
  const bagOffsetX = lerp(-0.18, 0.0, beltProgress);
  const beltSpeedMs = Number((0.24 * (1 - beltProgress)).toFixed(2));

  // Vertical X-ray scanning curtain sweeps left-to-right across the suitcase (0.3s -> 3.4s).
  const sweepX = clamp(easeInOutCubic(clamp((t * p.sweepSpeed - 0.25) / 3.15, 0, 1)), 0, 1);

  // Act 2: Operator review reticle expands cleanly around the camera lens & battery pack (3.4s -> 6.8s).
  const boxReveal = easeOutCubic(smoothstep(3.4, 4.2, t));
  const stripSweep = p.organicStrip
    ? 1
    : smoothstep(4.5, 5.5, t) * (1 - smoothstep(6.2, 6.9, t));

  // Act 3: Callout leader brackets + clearance stamp settle cleanly before t=9.1s.
  const calloutReveal = easeOutCubic(smoothstep(6.8, 7.8, t));
  const verdictStamp = easeOutCubic(smoothstep(7.7, 8.2, t));
  const verdictMode = t >= 7.6 ? 'CLEAR' : t >= 3.4 ? 'REVIEW' : 'SCANNING';

  const items = [
    { id: 'ORG-01', label: '棉织衣物 / 鲜果', zEff: 7.4, cls: 'ORGANIC', density: 0.44 },
    { id: 'MIX-02', label: '铝合金笔电机身', zEff: 13.0, cls: 'INORGANIC', density: 0.62 },
    { id: 'MET-03', label: '相机钢制镜头 / 锂电', zEff: 26.2, cls: 'METAL', density: 0.84 },
    { id: 'HID-04', label: '高密屏蔽块 / 锁芯', zEff: 74.0, cls: 'OPAQUE', density: 0.98 },
  ];

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/dual-energy-xray', fps: NATIVE_FPS }),
      frame,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      bagOffsetX,
      beltSpeedMs,
      sweepX,
      boxReveal,
      stripSweep,
      calloutReveal,
      verdictStamp,
      verdictMode,
      items,
    },
  };
}
