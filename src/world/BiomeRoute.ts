import type { SeededRandom } from '../core/SeededRandom';
import type { CanyonBiomeId, CanyonShapeId, ElevationProfileId } from './CanyonTheme';

/** How a biome bends, tilts and paces the linear routes drawn for it. */
export interface RouteCharacter {
  /** Multiplies the seed's run length. */
  length: number;
  shapes: Record<CanyonShapeId, number>;
  profiles: Record<ElevationProfileId, number>;
  /** Multiplies the radius of the winding sections' bends and the distance between them. */
  bends: { radius: number; period: number };
  /** Added to the trail's half width (m). */
  width: number;
  /** Multiplies the height of the mid-run climbs. */
  swell: number;
}

const shapes = (classic_meander: number, dogleg: number, s_gorge: number, horseshoe: number, straight_slot: number) => ({
  classic_meander,
  dogleg,
  s_gorge,
  horseshoe,
  straight_slot,
});
const profiles = (
  terraced: number,
  rim_hugger: number,
  early_plunge: number,
  rollercoaster: number,
  staircase: number,
  double_valley: number
) => ({ terraced, rim_hugger, early_plunge, rollercoaster, staircase, double_valley });

export const ROUTE_CHARACTERS: Record<CanyonBiomeId, RouteCharacter> = {
  // Broad benches stepping down between long cliff lines
  kaibab: { length: 1, shapes: shapes(3, 2, 2, 1, 0.5), profiles: profiles(4, 2, 0.5, 0.5, 4, 0.5), bends: { radius: 1.15, period: 1.1 }, width: 0.1, swell: 0.9 },
  // Long high lines round the big walls, then a late plunge
  vermilion: { length: 1.05, shapes: shapes(1, 1, 3, 4, 0.5), profiles: profiles(1, 5, 0.5, 0.5, 1.5, 1), bends: { radius: 1.1, period: 1.25 }, width: -0.1, swell: 0.8 },
  // Short, straight and narrow, diving to the river early
  black_gorge: { length: 0.8, shapes: shapes(0.5, 2, 0.5, 0.3, 5), profiles: profiles(0.5, 0.5, 5, 0.5, 2, 1), bends: { radius: 0.95, period: 0.8 }, width: -0.35, swell: 0.7 },
  // Quick flicks between the fins over constant ups and downs
  bryce: { length: 0.9, shapes: shapes(3, 2, 3, 0.5, 0.3), profiles: profiles(0.5, 0.5, 0.5, 5, 1, 2), bends: { radius: 0.85, period: 0.85 }, width: -0.1, swell: 1.3 },
  // Wide, fast and open over rolling clay
  painted: { length: 1.1, shapes: shapes(2, 3, 0.5, 0.5, 3), profiles: profiles(0.5, 0.5, 0.5, 5, 0.5, 3), bends: { radius: 1.7, period: 1.5 }, width: 0.45, swell: 1.25 },
  // Down to the water early, then winding along it
  marble: { length: 0.95, shapes: shapes(3, 0.5, 4, 2, 0.3), profiles: profiles(0.5, 0.3, 5, 0.5, 0.5, 3), bends: { radius: 0.95, period: 1.1 }, width: -0.2, swell: 0.8 },
  // Big sweeping curves through valleys
  alpine_gorge: { length: 1.2, shapes: shapes(2, 2, 2, 4, 0.3), profiles: profiles(2, 1, 0.5, 1.5, 0.5, 5), bends: { radius: 1.45, period: 1.65 }, width: 0.15, swell: 1.2 },
  // High and exposed, zigzagging down in steps
  himalaya: { length: 1.15, shapes: shapes(0.5, 3, 4, 2, 0.5), profiles: profiles(0.5, 5, 0.3, 0.5, 4, 0.5), bends: { radius: 0.8, period: 1 }, width: -0.3, swell: 1.1 },
};

export function pickWeighted<T extends string>(rng: SeededRandom, weights: Record<T, number>): T {
  const entries = Object.entries(weights) as [T, number][];
  let pick = rng.next() * entries.reduce((sum, [, w]) => sum + w, 0);
  for (const [key, w] of entries) {
    pick -= w;
    if (pick <= 0) return key;
  }
  return entries[entries.length - 1][0];
}
