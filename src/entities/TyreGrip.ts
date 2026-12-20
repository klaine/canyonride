import type { SurfaceId } from '../world/RunLayout';

/**
 * How hard the bike can corner before breaking traction into a sideways drift.
 * All lateral capacities are in m/s^2 on dry hardpack.
 * Coasting/lifting throttle gives full lateral grip; staying pinned on throttle shares
 * this budget with longitudinal drive (traction circle), while sitting in a packed rut adds berm bite.
 */
const HANDS_OFF = 9.8;
const STEERING_IN = 6.2;
const BRAKE_SLIDE = 3.5;
const RUT_WALL = 4.0;

interface SurfaceFeel {
  dry: number;
  wet: number;
  /** Extra rolling drag, as a share of speed squared. */
  drag: number;
  /** Relative longitudinal bite for rear-wheel acceleration & wheelspin (1.0 = dry dirt). */
  driveGrip: number;
  /** Grip multiplier on fully snow-covered ground. */
  snow: number;
}

const SURFACES: Record<SurfaceId, SurfaceFeel> = {
  dirt: { dry: 1.0, wet: 0.82, drag: 0, driveGrip: 1.0, snow: 0.8 },
  // Loose sand breaks rear traction easily; rain packs it down slightly
  sand: { dry: 0.72, wet: 0.80, drag: 0.006, driveGrip: 0.82, snow: 0.85 },
  // Bare sandstone bites hard when dry, gets glassy when wet
  slickrock: { dry: 1.18, wet: 0.62, drag: 0, driveGrip: 1.08, snow: 0.55 },
  water: { dry: 0.68, wet: 0.68, drag: 0.0055, driveGrip: 0.78, snow: 1 },
};

export class TyreGrip {
  private readonly wetness: number;
  private readonly snow: number;
  private readonly dust: number;

  constructor(weather: { rainIntensity: number; dustIntensity: number; snowIntensity?: number }) {
    this.wetness = Math.min(1, weather.rainIntensity);
    this.snow = Math.min(1, weather.snowIntensity ?? 0);
    this.dust = weather.dustIntensity > 2 ? 0.92 : 1;
  }

  /**
   * Grip relative to dry hardpack (`localWet` adds localized water-apron slickness even in dry weather;
   * `cover` 0..1 is how much roof shuts rain and snow out).
   */
  on(surface: SurfaceId, localWet = 0, cover = 0): number {
    const feel = SURFACES[surface];
    const open = 1 - cover;
    const wet = Math.max(this.wetness * open, Math.min(1, localWet));
    const snowy = 1 + (feel.snow - 1) * this.snow * open;
    return (feel.dry + (feel.wet - feel.dry) * wet) * snowy * this.dust;
  }

  /** Longitudinal rear-tyre traction multiplier for acceleration, wheelspin & braking bite. */
  traction(surface: SurfaceId, rut: number, localWet = 0, cover = 0): number {
    const base = this.on(surface, localWet, cover) * SURFACES[surface].driveGrip;
    return base + 0.22 * rut;
  }

  /** Deceleration (m/s^2) from soft ground. The packed rut rolls much easier. */
  drag(surface: SurfaceId, speed: number, rut: number, cover = 0): number {
    const powder = 0.003 * this.snow * (1 - cover);
    return (SURFACES[surface].drag + powder) * speed * speed * (1 - 0.65 * rut);
  }

  /** Most sideways acceleration available. `steerIn` is 0..1, how hard the rider steers into the bend. */
  cornering(surface: SurfaceId, steerIn: number, braking: boolean, rut: number, localWet = 0, cover = 0): number {
    const slide = braking ? BRAKE_SLIDE * Math.min(1, steerIn * 2) : 0;
    return (HANDS_OFF + STEERING_IN * steerIn + slide) * this.on(surface, localWet, cover) + RUT_WALL * rut;
  }

  /** Highest speed (m/s) that holds a bend of this radius while steering into it cleanly (off-throttle). */
  safeSpeed(surface: SurfaceId, radius: number, localWet = 0, cover = 0): number {
    return Math.sqrt(this.cornering(surface, 1, false, 0, localWet, cover) * radius);
  }
}
