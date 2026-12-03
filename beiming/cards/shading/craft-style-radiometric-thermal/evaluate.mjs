import card from './card.json' with { type: 'json' };
import { buildStyleCardMeta, frameToTime, resolveStyleParams } from '../../_style-lib/card-kit.mjs';
import { clamp, easeInOutCubic, easeOutCubic, lerp, smoothstep } from '../../_style-lib/noise.mjs';
import { hash1d } from '../../_style-lib/prng.mjs';

export const NATIVE_FPS = 30;
export const DURATION_SEC = 10;

/**
 * Shared physical surface temperature field (°C) for the nighttime urban street scene.
 * Coordinates nx, ny in [0, 1]^2 (viewport normalized). Both pixel buffer and HUD readouts
 * sample this exact function so numbers and Ironbow colors are 100% radiometrically identical.
 */
export function sampleUrbanTempC(nx, ny, t, emissivity = 0.94) {
  const skyReflectC = 14.4;
  // Night sky background (upper 34%).
  let tempC = lerp(14.5, 18.2, clamp(ny / 0.38, 0, 1));

  // Left mid-rise office tower (nx: 0.08..0.46, ny: 0.22..0.78).
  if (nx >= 0.08 && nx <= 0.46 && ny >= 0.22 && ny <= 0.78) {
    tempC = 25.5 + (0.78 - ny) * 3.5;
    // Horizontal concrete slab thermal bridges (warmer bands between floors).
    const floorPhase = ((ny - 0.25) / 0.115) % 1;
    if (floorPhase < 0.22) tempC += 5.2;
    // Cold sky-reflecting insulated glass windows (IR opaque, low emissivity reflects cold sky!).
    const colPhase = ((nx - 0.11) / 0.085) % 1;
    if (floorPhase >= 0.28 && floorPhase <= 0.84 && colPhase >= 0.16 && colPhase <= 0.84 && nx < 0.44 && ny < 0.72) {
      const glassEmiss = 0.22;
      tempC = glassEmiss * 23.0 + (1 - glassEmiss) * skyReflectC;
    }
  }

  // Right commercial building (nx: 0.50..0.85, ny: 0.30..0.78).
  if (nx >= 0.50 && nx <= 0.85 && ny >= 0.30 && ny <= 0.78) {
    tempC = 26.8 + (0.78 - ny) * 2.8;
    const floorPhase = ((ny - 0.33) / 0.11) % 1;
    const colPhase = ((nx - 0.53) / 0.078) % 1;
    if (floorPhase < 0.20) tempC += 4.6;
    if (floorPhase >= 0.28 && floorPhase <= 0.82 && colPhase >= 0.16 && colPhase <= 0.84 && nx < 0.83 && ny < 0.72) {
      tempC = 0.24 * 24.0 + 0.76 * skyReflectC;
    }
  }

  // Warm asphalt road & sidewalk (ny > 0.78).
  if (ny > 0.78) {
    tempC = lerp(24.2, 21.0, clamp((ny - 0.78) / 0.22, 0, 1));
  }

  // Rooftop HVAC heat-exhaust units (hottest architectural hotspots ~58.4°C inside 14..62.5°C bar!).
  const hvacA = Math.exp(-((nx - 0.27) * (nx - 0.27) / 0.0014 + (ny - 0.205) * (ny - 0.205) / 0.0007));
  const hvacB = Math.exp(-((nx - 0.67) * (nx - 0.67) / 0.0018 + (ny - 0.282) * (ny - 0.282) / 0.0008));
  tempC += hvacA * 33.4 + hvacB * 30.2;

  // Rising warm HVAC thermal plume.
  if (ny < 0.21) {
    const sway = Math.sin(t * 2.4 + ny * 18) * 0.012;
    const plume = Math.exp(-((nx - 0.27 - sway) * (nx - 0.27 - sway) / 0.0022 + (0.20 - ny) * 14));
    tempC += plume * 19.5;
  }

  // Idling sedan on foreground avenue (nx: 0.39..0.63, ny: 0.70..0.84) with glowing hood & exhaust!
  const carEngine = Math.exp(-((nx - 0.455) * (nx - 0.455) / 0.0020 + (ny - 0.772) * (ny - 0.772) / 0.0011));
  const carCabin = Math.exp(-((nx - 0.535) * (nx - 0.535) / 0.0045 + (ny - 0.752) * (ny - 0.752) / 0.0018));
  const carExhaust = Math.exp(-((nx - 0.638) * (nx - 0.638) / 0.0008 + (ny - 0.805) * (ny - 0.805) / 0.0005));
  const exhPlume = nx > 0.635 && nx < 0.78
    ? Math.exp(-((ny - 0.802 + (nx - 0.635) * 0.18 + Math.sin(t * 4.2 + nx * 35) * 0.008) ** 2 / 0.0005 + (nx - 0.635) * 11))
    : 0;
  tempC += carEngine * 35.8 + carCabin * 10.5 + carExhaust * 30.5 + exhPlume * 18.0;

  // Streetlamp warm sodium-head glow.
  const lamp = Math.exp(-((nx - 0.78) * (nx - 0.78) / 0.00045 + (ny - 0.52) * (ny - 0.52) / 0.00045));
  tempC += lamp * 28.0;

  // Apply surface emissivity apparent temperature formula: T_app = eps * T + (1 - eps) * T_sky.
  return clamp(emissivity * tempC + (1 - emissivity) * skyReflectC, 12.0, 66.0);
}

/** Pure deterministic 30fps radiometric thermal viewfinder & 6 Hz quantized spot-meter evaluation. */
export function evaluate(_ctx, params = {}, f = 0, dt = 0) {
  const p = resolveStyleParams(card, params);
  const frame = Number.isFinite(f) ? f : 0;
  const sub = Number.isFinite(dt) ? dt : 0;
  const { t, u, stage } = frameToTime(frame + sub, NATIVE_FPS, DURATION_SEC);

  // 6 Hz digital readout quantization (updates every 5 frames at 30fps).
  const tick6Hz = Math.floor(Math.max(0, frame) / 5);
  const t6Hz = (tick6Hz * 5) / NATIVE_FPS;

  // Act 1: Thermal wipe sweeps from left to right (0.2s -> 3.1s).
  // Act 2: Full thermal view with FFC shutter calibration blip at t=4.4..4.75s + isotherm alarm.
  // Act 3: Clean split-comparison settles at 24% visible / 76% Ironbow thermal by t=8.4s.
  let thermalSplitX;
  if (t < 3.3) {
    thermalSplitX = easeInOutCubic(smoothstep(0.2, 3.1, t));
  } else if (t < 6.8) {
    thermalSplitX = 1.0;
  } else {
    // Split settles with left 24% cool visible night reference and right 76% full Ironbow thermal!
    thermalSplitX = lerp(0.0, 0.24, easeInOutCubic(smoothstep(6.8, 8.2, t)));
  }
  const splitMode = t >= 6.8 ? 'visible-left' : 'thermal-left';

  // FFC (Flat-Field Correction) shutter calibration pulse in Act 2.
  const ffcActive = t >= 4.42 && t <= 4.76;
  const isothermActive = t >= 4.95;

  // Anchored spot-meter coordinates (never blindly chase noisy pixels frame-by-frame!).
  const jitter6 = (idx) => (hash1d(tick6Hz, 311 + idx * 29) - 0.5) * 0.2;
  const maxSpotC = Number((sampleUrbanTempC(0.27, 0.205, t6Hz, p.emissivity) + jitter6(1)).toFixed(1));
  const carSpotC = Number((sampleUrbanTempC(0.455, 0.772, t6Hz, p.emissivity) + jitter6(2)).toFixed(1));
  const glassSpotC = Number((sampleUrbanTempC(0.32, 0.44, t6Hz, p.emissivity) + jitter6(3)).toFixed(1));
  const minSpotC = Number((sampleUrbanTempC(0.18, 0.10, t6Hz, p.emissivity) + jitter6(4)).toFixed(1));

  const reticleReveal = easeOutCubic(smoothstep(3.2, 4.1, t));
  const titleReveal = easeOutCubic(smoothstep(7.0, 8.1, t));

  return {
    styleState: {
      meta: buildStyleCardMeta(card, { styleId: 'bm/radiometric-thermal', fps: NATIVE_FPS }),
      frame,
      tick6Hz,
      t,
      u,
      act: stage.act,
      actName: stage.name,
      params: p,
      thermalSplitX,
      splitMode,
      ffcActive,
      isothermActive,
      reticleReveal,
      titleReveal,
      spots: [
        { id: 'SP1', label: '屋顶 HVAC 排风', nx: 0.27, ny: 0.205, tempC: maxSpotC, kind: 'max' },
        { id: 'SP2', label: '车辆引擎热源', nx: 0.455, ny: 0.772, tempC: carSpotC, kind: 'hot' },
        { id: 'SP3', label: '幕墙玻璃(冷天反射)', nx: 0.32, ny: 0.44, tempC: glassSpotC, kind: 'cold' },
      ],
      maxSpotC,
      minSpotC,
    },
  };
}
