import type { SurfaceId } from '../world/RunLayout';

/**
 * How hard the bike can corner. It follows bends by itself up to HANDS_OFF; past that it runs wide unless the
 * rider steers into the bend, brakes into a slide, or sits in the rut, each of which adds some more.
 * All in m/s^2 of sideways acceleration on dry hardpack.
 */
const HANDS_OFF = 10;
const STEERING_IN = 6;
const BRAKE_SLIDE = 3.5;
const RUT_WALL = 3.5;

interface SurfaceFeel {
  dry: number;
  wet: number;
  /** Extra drag, as a share of speed squared. */
  drag: number;
}

const SURFACES: Record<SurfaceId, SurfaceFeel> = {
  dirt: { dry: 1, wet: 0.82, drag: 0 },
  // Rain packs sand down a little
  sand: { dry: 0.72, wet: 0.82, drag: 0.034 },
  // Bare sandstone bites like sandpaper until it gets wet
  slickrock: { dry: 1.18, wet: 0.62, drag: 0 },
  water: { dry: 0.7, wet: 0.7, drag: 0.03 },
};

export class TyreGrip {
  private readonly wetness: number;
  private readonly dust: number;

  constructor(weather: { rainIntensity: number; dustIntensity: number }) {
    this.wetness = Math.min(1, weather.rainIntensity);
    this.dust = weather.dustIntensity > 2 ? 0.92 : 1;
  }

  /** Grip relative to dry hardpack (`localWet` adds localized water-apron slickness even in dry weather). */
  on(surface: SurfaceId, localWet = 0): number {
    const feel = SURFACES[surface];
    const wet = Math.max(this.wetness, Math.min(1, localWet));
    return (feel.dry + (feel.wet - feel.dry) * wet) * this.dust;
  }

  /** Deceleration (m/s^2) from soft ground. The packed rut rolls much easier. */
  drag(surface: SurfaceId, speed: number, rut: number): number {
    return SURFACES[surface].drag * speed * speed * (1 - 0.65 * rut);
  }

  /** Most sideways acceleration available. `steerIn` is 0..1, how hard the rider steers into the bend. */
  cornering(surface: SurfaceId, steerIn: number, braking: boolean, rut: number, localWet = 0): number {
    const slide = braking ? BRAKE_SLIDE * Math.min(1, steerIn * 2) : 0;
    return (HANDS_OFF + STEERING_IN * steerIn + slide) * this.on(surface, localWet) + RUT_WALL * rut;
  }

  /** Highest speed (m/s) that holds a bend of this radius while steering into it. */
  safeSpeed(surface: SurfaceId, radius: number, localWet = 0): number {
    return Math.sqrt(this.cornering(surface, 1, false, 0, localWet) * radius);
  }
}
