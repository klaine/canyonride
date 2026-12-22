import * as THREE from 'three';
import { hashSeed, SeededRandom } from '../core/SeededRandom';
import { pickWeighted } from './BiomeRoute';
import type { FormationUnit } from './StrataProfile';

export type CanyonBiomeId =
  | 'kaibab'
  | 'vermilion'
  | 'black_gorge'
  | 'bryce'
  | 'painted'
  | 'marble'
  | 'alpine_gorge'
  | 'himalaya';

export type TimeOfDayId = 'dawn' | 'morning' | 'noon' | 'golden' | 'sunset';

export type WeatherId = 'clear' | 'partly_cloudy' | 'overcast' | 'dust_storm' | 'monsoon' | 'snowfall';

/** Rim down to the river, river back up to the rim, a multi-level closed canyon circuit, or free-flight canyon glider descent. */
export type Route = 'descent' | 'climb' | 'circuit' | 'glider';

/** 3-lap timed circuit race or endless infinite hot-lap session. */
export type CircuitMode = 'race' | 'hotlap';

export type CircuitArchetype =
  | 'stacked_gorge'
  | 'figure_eight'
  | 'mesa_ring'
  | 'corkscrew_mine'
  | 'stunt_bowl';

export const CIRCUIT_ARCHETYPES: readonly CircuitArchetype[] = [
  'stacked_gorge',
  'figure_eight',
  'mesa_ring',
  'corkscrew_mine',
  'stunt_bowl',
];

export const CIRCUIT_ARCHETYPE_LABELS: Record<CircuitArchetype, string> = {
  stacked_gorge: 'STACKED GORGE',
  figure_eight: 'OVER-UNDER FIGURE-8',
  mesa_ring: 'MESA RING',
  corkscrew_mine: 'CORKSCREW MINE',
  stunt_bowl: 'STUNT BOWL',
};

const BIOME_CIRCUIT_WEIGHTS: Record<CanyonBiomeId, Record<CircuitArchetype, number>> = {
  kaibab: { stacked_gorge: 2.2, figure_eight: 2.0, mesa_ring: 1.0, corkscrew_mine: 1.0, stunt_bowl: 0.9 },
  vermilion: { stacked_gorge: 2.0, figure_eight: 1.2, mesa_ring: 0.9, corkscrew_mine: 2.2, stunt_bowl: 0.8 },
  black_gorge: { stacked_gorge: 1.2, figure_eight: 2.0, mesa_ring: 0.7, corkscrew_mine: 2.5, stunt_bowl: 0.6 },
  bryce: { stacked_gorge: 1.0, figure_eight: 1.6, mesa_ring: 2.2, corkscrew_mine: 0.9, stunt_bowl: 1.9 },
  painted: { stacked_gorge: 0.8, figure_eight: 1.0, mesa_ring: 2.0, corkscrew_mine: 0.7, stunt_bowl: 2.5 },
  marble: { stacked_gorge: 1.8, figure_eight: 1.3, mesa_ring: 1.8, corkscrew_mine: 2.0, stunt_bowl: 0.9 },
  alpine_gorge: { stacked_gorge: 2.4, figure_eight: 2.1, mesa_ring: 1.6, corkscrew_mine: 1.5, stunt_bowl: 0.7 },
  himalaya: { stacked_gorge: 2.1, figure_eight: 1.4, mesa_ring: 2.2, corkscrew_mine: 2.4, stunt_bowl: 0.6 },
};

export function resolveCircuitArchetype(
  seed: string,
  biomeId: CanyonBiomeId,
  requested?: CircuitArchetype | 'auto'
): CircuitArchetype {
  if (requested && requested !== 'auto' && CIRCUIT_ARCHETYPES.includes(requested)) {
    return requested;
  }
  if (hasOwnRoute(seed, biomeId)) {
    const usual = resolveCircuitArchetype(seed, resolveBiomeFromSeed(seed));
    return pickOwnArchetype(`${routeSeed(seed, biomeId)}-circuit-archetype`, BIOME_CIRCUIT_WEIGHTS[biomeId], usual);
  }
  const rng = new SeededRandom(`${seed.trim().toUpperCase()}-circuit-archetype-v1`);
  const weights = BIOME_CIRCUIT_WEIGHTS[biomeId];
  const total = CIRCUIT_ARCHETYPES.reduce((sum, a) => sum + weights[a], 0);
  let pick = rng.next() * total;
  for (const a of CIRCUIT_ARCHETYPES) {
    pick -= weights[a];
    if (pick <= 0) return a;
  }
  return 'stacked_gorge';
}

/**
 * A seed keeps the route it has always had in the biome its name draws. Picking any other biome for it builds a
 * different route, shaped by that biome (`BiomeRoute.ts`). `worldKey` tags those worlds, so keep the two in step.
 */
export function hasOwnRoute(seed: string, biomeId: CanyonBiomeId): boolean {
  return biomeId !== resolveBiomeFromSeed(seed);
}

/** The seed a route is drawn from. */
export function routeSeed(seed: string, biomeId: CanyonBiomeId): string {
  return hasOwnRoute(seed, biomeId) ? `${seed.trim().toUpperCase()}@${biomeId}` : seed;
}

/** Leans hard on the biome's favourites, and never repeats the archetype the seed usually rides. */
function pickOwnArchetype<T extends string>(rngSeed: string, weights: Record<T, number>, usual: T): T {
  const own = { ...weights };
  for (const key of Object.keys(own) as T[]) own[key] = key === usual ? 0 : own[key] ** 3;
  return pickWeighted(new SeededRandom(rngSeed), own);
}

export type LinearArchetype =
  | 'stunt_canyon'
  | 'switchback_pass'
  | 'abyss_crossings'
  | 'underworld'
  | 'river_slalom'
  | 'cataclysm';

export const LINEAR_ARCHETYPES: readonly LinearArchetype[] = [
  'stunt_canyon',
  'switchback_pass',
  'abyss_crossings',
  'underworld',
  'river_slalom',
  'cataclysm',
];

export const LINEAR_ARCHETYPE_LABELS: Record<LinearArchetype, string> = {
  stunt_canyon: 'DAREDEVIL EXPRESS',
  switchback_pass: 'SWITCHBACK PASS',
  abyss_crossings: 'ABYSS CROSSINGS',
  underworld: 'DEEP UNDERWORLD',
  river_slalom: 'RIVER SLALOM',
  cataclysm: 'CATACLYSM RUN',
};

export type ElevationProfileId =
  | 'terraced'
  | 'rim_hugger'
  | 'early_plunge'
  | 'rollercoaster'
  | 'staircase'
  | 'double_valley';

export type CanyonShapeId =
  | 'classic_meander'
  | 'dogleg'
  | 's_gorge'
  | 'horseshoe'
  | 'straight_slot';

export type RunModifierId = 'none' | 'bridges_out' | 'mega_air' | 'tight_gorge' | 'high_speed';

export const RUN_MODIFIER_LABELS: Record<RunModifierId, string> = {
  none: '',
  bridges_out: 'BRIDGES OUT',
  mega_air: 'MEGA AIR',
  tight_gorge: 'TIGHT GORGE',
  high_speed: 'SLICKROCK EXPRESS',
};

const BIOME_LINEAR_WEIGHTS: Record<CanyonBiomeId, Record<LinearArchetype, number>> = {
  kaibab: { stunt_canyon: 1.8, switchback_pass: 1.5, abyss_crossings: 1.8, underworld: 1.2, river_slalom: 1.4, cataclysm: 1.3 },
  vermilion: { stunt_canyon: 1.4, switchback_pass: 2.0, abyss_crossings: 1.7, underworld: 1.4, river_slalom: 1.6, cataclysm: 1.1 },
  black_gorge: { stunt_canyon: 1.1, switchback_pass: 1.6, abyss_crossings: 1.9, underworld: 2.4, river_slalom: 0.9, cataclysm: 1.7 },
  bryce: { stunt_canyon: 2.2, switchback_pass: 1.5, abyss_crossings: 1.5, underworld: 1.0, river_slalom: 1.3, cataclysm: 1.4 },
  painted: { stunt_canyon: 2.4, switchback_pass: 1.1, abyss_crossings: 1.2, underworld: 0.8, river_slalom: 2.0, cataclysm: 1.6 },
  marble: { stunt_canyon: 1.3, switchback_pass: 1.3, abyss_crossings: 1.6, underworld: 2.1, river_slalom: 2.1, cataclysm: 1.2 },
  alpine_gorge: { stunt_canyon: 1.5, switchback_pass: 2.1, abyss_crossings: 2.0, underworld: 1.3, river_slalom: 1.9, cataclysm: 1.2 },
  himalaya: { stunt_canyon: 1.4, switchback_pass: 2.2, abyss_crossings: 2.1, underworld: 1.9, river_slalom: 0.7, cataclysm: 1.9 },
};

export function resolveLinearArchetype(
  seed: string,
  biomeId: CanyonBiomeId,
  climbs: boolean,
  requested?: LinearArchetype | 'auto'
): LinearArchetype {
  if (requested && requested !== 'auto' && LINEAR_ARCHETYPES.includes(requested)) {
    return requested;
  }
  const clean = seed.trim().toUpperCase();
  if (hasOwnRoute(seed, biomeId)) {
    const usual = resolveLinearArchetype(seed, resolveBiomeFromSeed(seed), climbs);
    return pickOwnArchetype(
      `${routeSeed(seed, biomeId)}${climbs ? '-CLIMB' : ''}-linear-archetype`,
      BIOME_LINEAR_WEIGHTS[biomeId],
      usual
    );
  }
  const rng = new SeededRandom(`${clean}${climbs ? '-CLIMB' : ''}-linear-archetype-v1`);
  const weights = BIOME_LINEAR_WEIGHTS[biomeId];
  const total = LINEAR_ARCHETYPES.reduce((sum, a) => sum + weights[a], 0);
  let pick = rng.next() * total;
  for (const a of LINEAR_ARCHETYPES) {
    pick -= weights[a];
    if (pick <= 0) return a;
  }
  return 'stunt_canyon';
}

export interface CanyonCustomOptions {
  route?: Route;
  linearArchetype?: LinearArchetype | 'auto';
  circuitArchetype?: CircuitArchetype | 'auto';
  circuitMode?: CircuitMode;
  /** When false (default), multi-level gap & step-up jumps have no bailout bridges or bypass ramps. */
  forgivingGaps?: boolean;
  biome?: CanyonBiomeId | 'auto';
  timeOfDay?: TimeOfDayId | 'auto';
  weather?: WeatherId | 'auto';
}

export type MesaArchetype = 'temple' | 'spire' | 'mesa' | 'alpine_peak' | 'himalaya_massif';

export type TerrainProfile = 'canyon' | 'alpine_gorge' | 'himalaya';

export interface FloraBiomeMix {
  grassDensity: number;
  sageDensity: number;
  agaveDensity: number;
  cactusDensity: number;
  willowDensity: number;
  boulderDensity: number;
}

export interface CanyonTheme {
  seed: string;
  biomeId: CanyonBiomeId;
  timeOfDayId: TimeOfDayId;
  weatherId: WeatherId;
  displayName: string;
  timeLabel: string;
  weatherLabel: string;
  formations: FormationUnit[];

  // Sun, atmosphere & sky
  sunDir: THREE.Vector3;
  sunLightColor: THREE.Color;
  sunLightIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  skyZenith: THREE.Color;
  skyMid: THREE.Color;
  skyHorizCool: THREE.Color;
  skyHorizWarm: THREE.Color;
  sunGlowColor: THREE.Color;
  sunDiscScale: number;
  groundBounceColor: THREE.Color;
  cloudCoverage: number;
  cloudTint: THREE.Color;
  cloudShadowStrength: number;
  hazeCoolColor: THREE.Color;
  hazeWarmColor: THREE.Color;
  hazeDensity: number;
  sunShaftColor: THREE.Color;
  sunShaftScale: number;
  exposure: number;

  // Dynamic weather particle & wind intensity
  dustIntensity: number;
  rainIntensity: number;
  snowIntensity: number;
  windStrength: number;

  // River optics & flow
  waterShallowColor: THREE.Color;
  waterMidColor: THREE.Color;
  waterDeepColor: THREE.Color;
  waterAeratedColor: THREE.Color;
  waterWallLitColor: THREE.Color;
  waterWallShadowColor: THREE.Color;
  rapidBoost: number;
  riverWidthScale: number;

  // Canyon / mountain range architecture & track rhythm
  terrainProfile: TerrainProfile;
  isColdMountain: boolean;
  canyonWidthScale: number;
  rimHeightOffset: number;
  sideCanyonScale: number;
  meanderScale: number;
  dropCount: number;
  dropHeightScale: number;
  descentCurveBias: number;
  trailWidthBias: number;
  mesaStyle: MesaArchetype;

  // Desert flora & rockfall distribution
  flora: FloraBiomeMix;
}

const BIOME_ORDER: readonly CanyonBiomeId[] = [
  'kaibab',
  'vermilion',
  'black_gorge',
  'bryce',
  'painted',
  'marble',
  'alpine_gorge',
  'himalaya',
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clamp255(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/** Classic redrock canyon stratigraphic stack */
const KAIBAB_FORMATIONS: readonly FormationUnit[] = [
  { name: 'Vishnu', t0: 0.00, t1: 0.11, r0: 66, g0: 70, b0: 78, r1: 92, g1: 86, b1: 84, hardness: 0.90 },
  { name: 'Tapeats', t0: 0.11, t1: 0.17, r0: 184, g0: 136, b0: 88, r1: 198, g1: 148, b1: 96, hardness: 0.89 },
  { name: 'BrightAngel', t0: 0.17, t1: 0.29, r0: 146, g0: 152, b0: 114, r1: 168, g1: 158, b1: 122, hardness: 0.16 },
  { name: 'Muav', t0: 0.29, t1: 0.37, r0: 194, g0: 184, b0: 166, r1: 180, g1: 168, b1: 150, hardness: 0.84 },
  { name: 'Redwall', t0: 0.37, t1: 0.53, r0: 162, g0: 96, b0: 68, r1: 176, g1: 108, b1: 76, hardness: 0.96 },
  { name: 'SupaiA', t0: 0.53, t1: 0.57, r0: 134, g0: 84, b0: 63, r1: 142, g1: 90, b1: 67, hardness: 0.24 },
  { name: 'SupaiB', t0: 0.57, t1: 0.62, r0: 178, g0: 118, b0: 82, r1: 184, g1: 124, b1: 86, hardness: 0.85 },
  { name: 'SupaiC', t0: 0.62, t1: 0.65, r0: 128, g0: 78, b0: 58, r1: 136, g1: 84, b1: 63, hardness: 0.24 },
  { name: 'SupaiD', t0: 0.65, t1: 0.70, r0: 184, g0: 126, b0: 86, r1: 174, g1: 115, b1: 78, hardness: 0.86 },
  { name: 'Hermit', t0: 0.70, t1: 0.78, r0: 126, g0: 74, b0: 57, r1: 136, g1: 82, b1: 63, hardness: 0.17 },
  { name: 'Coconino', t0: 0.78, t1: 0.88, r0: 218, g0: 193, b0: 151, r1: 210, g1: 184, b1: 142, hardness: 0.95 },
  { name: 'Toroweap', t0: 0.88, t1: 0.93, r0: 170, g0: 150, b0: 124, r1: 162, g1: 142, b1: 117, hardness: 0.30 },
  { name: 'Kaibab', t0: 0.93, t1: 1.00, r0: 202, g0: 186, b0: 158, r1: 188, g1: 170, b1: 142, hardness: 0.92 },
];

/** Zion / Vermilion Cliffs — towering sheer crimson Navajo & Wingate monoliths with cream temples */
const VERMILION_FORMATIONS: readonly FormationUnit[] = [
  { name: 'Moenkopi', t0: 0.00, t1: 0.12, r0: 102, g0: 46, b0: 38, r1: 124, g1: 54, b1: 42, hardness: 0.86 },
  { name: 'Shinarump', t0: 0.12, t1: 0.19, r0: 188, g0: 112, b0: 66, r1: 176, g1: 96, b1: 58, hardness: 0.82 },
  { name: 'ChinleRed', t0: 0.19, t1: 0.27, r0: 138, g0: 56, b0: 46, r1: 156, g1: 66, b1: 50, hardness: 0.24 },
  { name: 'Wingate', t0: 0.27, t1: 0.49, r0: 178, g0: 66, b0: 42, r1: 196, g1: 78, b1: 48, hardness: 0.97 },
  { name: 'Kayenta', t0: 0.49, t1: 0.58, r0: 148, g0: 64, b0: 52, r1: 162, g1: 78, b1: 58, hardness: 0.34 },
  { name: 'NavajoRed', t0: 0.58, t1: 0.79, r0: 198, g0: 84, b0: 52, r1: 214, g1: 116, b1: 78, hardness: 0.96 },
  { name: 'NavajoBuff', t0: 0.79, t1: 0.91, r0: 224, g0: 174, b0: 132, r1: 232, g1: 196, b1: 158, hardness: 0.95 },
  { name: 'TempleCap', t0: 0.91, t1: 1.00, r0: 192, g0: 82, b0: 54, r1: 174, g1: 72, b1: 48, hardness: 0.91 },
];

/** Black Canyon / Gunnison — dramatic charcoal basalt, dark slate gneiss & silver-quartz cliffs */
const BLACK_GORGE_FORMATIONS: readonly FormationUnit[] = [
  { name: 'BasaltAbyss', t0: 0.00, t1: 0.18, r0: 42, g0: 46, b0: 54, r1: 58, g1: 62, b1: 72, hardness: 0.96 },
  { name: 'QuartzVein', t0: 0.18, t1: 0.24, r0: 136, g0: 134, b0: 128, r1: 112, g1: 110, b1: 112, hardness: 0.90 },
  { name: 'GneissWall', t0: 0.24, t1: 0.46, r0: 54, g0: 58, b0: 68, r1: 78, g1: 80, b1: 88, hardness: 0.95 },
  { name: 'SlateBench', t0: 0.46, t1: 0.55, r0: 94, g0: 96, b0: 102, r1: 108, g1: 104, b1: 98, hardness: 0.28 },
  { name: 'IronBasalt', t0: 0.55, t1: 0.73, r0: 66, g0: 68, b0: 76, r1: 92, g1: 86, b1: 82, hardness: 0.94 },
  { name: 'LichenLedge', t0: 0.73, t1: 0.82, r0: 126, g0: 116, b0: 96, r1: 146, g1: 132, b1: 108, hardness: 0.42 },
  { name: 'DakotaCap', t0: 0.82, t1: 1.00, r0: 114, g0: 112, b0: 110, r1: 152, g1: 142, b1: 126, hardness: 0.92 },
];

/** Bryce Canyon & Escalante — luminous ivory chalk, coral-apricot & golden-buff Claron limestone */
const BRYCE_FORMATIONS: readonly FormationUnit[] = [
  { name: 'LowerBuff', t0: 0.00, t1: 0.13, r0: 142, g0: 112, b0: 92, r1: 174, g1: 136, b1: 108, hardness: 0.82 },
  { name: 'CoralSilt', t0: 0.13, t1: 0.24, r0: 212, g0: 128, b0: 98, r1: 224, g1: 150, b1: 116, hardness: 0.30 },
  { name: 'IvoryChalk', t0: 0.24, t1: 0.36, r0: 232, g0: 218, b0: 196, r1: 224, g1: 204, b1: 178, hardness: 0.88 },
  { name: 'PinkClaron', t0: 0.36, t1: 0.52, r0: 218, g0: 126, b0: 96, r1: 234, g1: 154, b1: 114, hardness: 0.92 },
  { name: 'ApricotBench', t0: 0.52, t1: 0.62, r0: 206, g0: 146, b0: 104, r1: 222, g1: 168, b1: 124, hardness: 0.22 },
  { name: 'WhiteHoodoo', t0: 0.62, t1: 0.76, r0: 236, g0: 224, b0: 202, r1: 228, g1: 208, b1: 182, hardness: 0.94 },
  { name: 'RoseRim', t0: 0.76, t1: 0.88, r0: 216, g0: 132, b0: 100, r1: 228, g1: 166, b1: 126, hardness: 0.86 },
  { name: 'BoatMesa', t0: 0.88, t1: 1.00, r0: 234, g0: 222, b0: 198, r1: 220, g1: 204, b1: 176, hardness: 0.90 },
];

/** Painted Desert Badlands — colorful horizontal Chinle bentonite clays (mauve, ochre, chalk, terracotta, sage) */
const PAINTED_FORMATIONS: readonly FormationUnit[] = [
  { name: 'DarkClay', t0: 0.00, t1: 0.11, r0: 106, g0: 80, b0: 84, r1: 132, g1: 96, b1: 98, hardness: 0.72 },
  { name: 'BlueMesa', t0: 0.11, t1: 0.22, r0: 136, g0: 134, b0: 148, r1: 166, g1: 154, b1: 164, hardness: 0.20 },
  { name: 'OchreSand', t0: 0.22, t1: 0.33, r0: 214, g0: 156, b0: 88, r1: 202, g1: 140, b1: 78, hardness: 0.86 },
  { name: 'LavenderShale', t0: 0.33, t1: 0.45, r0: 168, g0: 120, b0: 126, r1: 188, g1: 138, b1: 138, hardness: 0.18 },
  { name: 'ChalkAsh', t0: 0.45, t1: 0.54, r0: 212, g0: 206, b0: 192, r1: 204, g1: 194, b1: 176, hardness: 0.80 },
  { name: 'BurgundyBand', t0: 0.54, t1: 0.67, r0: 158, g0: 76, b0: 66, r1: 184, g1: 96, b1: 74, hardness: 0.26 },
  { name: 'SunOchre', t0: 0.67, t1: 0.78, r0: 218, g0: 164, b0: 96, r1: 208, g1: 148, b1: 86, hardness: 0.88 },
  { name: 'SageBentonite', t0: 0.78, t1: 0.88, r0: 148, g0: 154, b0: 126, r1: 174, g1: 164, b1: 138, hardness: 0.22 },
  { name: 'MesaCap', t0: 0.88, t1: 1.00, r0: 192, g0: 132, b0: 94, r1: 178, g1: 118, b1: 84, hardness: 0.90 },
];

/** Marble Chasm — cool silver-blue dolomitic limestone paired with rich copper-ochre sandstone tiers */
const MARBLE_FORMATIONS: readonly FormationUnit[] = [
  { name: 'MarbleBase', t0: 0.00, t1: 0.14, r0: 112, g0: 124, b0: 136, r1: 144, g1: 152, b1: 160, hardness: 0.93 },
  { name: 'PearlLimestone', t0: 0.14, t1: 0.28, r0: 178, g0: 182, b0: 184, r1: 164, g1: 166, b1: 166, hardness: 0.91 },
  { name: 'CopperBench', t0: 0.28, t1: 0.38, r0: 166, g0: 112, b0: 78, r1: 182, g1: 126, b1: 88, hardness: 0.26 },
  { name: 'BlueDolomite', t0: 0.38, t1: 0.56, r0: 142, g0: 148, b0: 156, r1: 168, g1: 168, b1: 168, hardness: 0.95 },
  { name: 'WarmOchre', t0: 0.56, t1: 0.68, r0: 194, g0: 136, b0: 88, r1: 204, g1: 150, b1: 100, hardness: 0.86 },
  { name: 'SilverShale', t0: 0.68, t1: 0.77, r0: 150, g0: 152, b0: 144, r1: 166, g1: 162, b1: 150, hardness: 0.22 },
  { name: 'CreamRim', t0: 0.77, t1: 0.91, r0: 214, g0: 206, b0: 188, r1: 206, g1: 196, b1: 176, hardness: 0.93 },
  { name: 'ToroweapCap', t0: 0.91, t1: 1.00, r0: 184, g0: 154, b0: 122, r1: 172, g1: 142, b1: 112, hardness: 0.90 },
];

/** Alpine Gorge — damp river granite & dark alpine slate rising into pale silver-grey Dolomite limestone crags */
const ALPINE_GORGE_FORMATIONS: readonly FormationUnit[] = [
  { name: 'RiverGranite', t0: 0.00, t1: 0.14, r0: 76, g0: 84, b0: 90, r1: 102, g1: 110, b1: 114, hardness: 0.92 },
  { name: 'AlpineSlate', t0: 0.14, t1: 0.28, r0: 98, g0: 106, b0: 112, r1: 126, g1: 132, b1: 136, hardness: 0.68 },
  { name: 'MeadowScree', t0: 0.28, t1: 0.42, r0: 134, g0: 140, b0: 136, r1: 154, g1: 158, b1: 154, hardness: 0.42 },
  { name: 'SilverGranite', t0: 0.42, t1: 0.62, r0: 148, g0: 154, b0: 160, r1: 178, g1: 180, b1: 180, hardness: 0.91 },
  { name: 'DolomiteWall', t0: 0.62, t1: 0.84, r0: 186, g0: 186, b0: 182, r1: 204, g1: 202, b1: 196, hardness: 0.94 },
  { name: 'CirqueLimestone', t0: 0.84, t1: 1.00, r0: 174, g0: 178, b0: 182, r1: 196, g1: 198, b1: 200, hardness: 0.88 },
];

/** Himalayan Pass — stark high-contrast charcoal phyllite/gneiss bands sheared by pale silver-white leucogranite */
const HIMALAYA_FORMATIONS: readonly FormationUnit[] = [
  { name: 'GorgePhyllite', t0: 0.00, t1: 0.18, r0: 44, g0: 49, b0: 58, r1: 62, g1: 68, b1: 78, hardness: 0.94 },
  { name: 'LeucograniteA', t0: 0.18, t1: 0.30, r0: 164, g0: 170, b0: 178, r1: 142, g1: 148, b1: 158, hardness: 0.88 },
  { name: 'DarkGneiss', t0: 0.30, t1: 0.54, r0: 54, g0: 60, b0: 70, r1: 76, g1: 82, b1: 92, hardness: 0.92 },
  { name: 'MoraineSlate', t0: 0.54, t1: 0.66, r0: 96, g0: 102, b0: 112, r1: 118, g1: 124, b1: 132, hardness: 0.52 },
  { name: 'BlackPeakGneiss', t0: 0.66, t1: 0.84, r0: 58, g0: 64, b0: 74, r1: 88, g1: 94, b1: 106, hardness: 0.95 },
  { name: 'SummitGranite', t0: 0.84, t1: 1.00, r0: 158, g0: 166, b0: 176, r1: 192, g1: 198, b1: 208, hardness: 0.93 },
];

export function resolveBiomeFromSeed(seed: string): CanyonBiomeId {
  const upper = seed.trim().toUpperCase();
  const prefix = upper.split(/[-_\s]/)[0] || '';

  if (prefix === 'KAIBAB' || prefix === 'BRIGHT' || prefix === 'COLORADO') return 'kaibab';
  if (prefix === 'VERMILION' || prefix === 'ZION' || prefix === 'NAVAJO') return 'vermilion';
  if (prefix === 'BLACK' || prefix === 'BLACKGORGE' || prefix === 'VISHNU' || prefix === 'GUNNISON') {
    return 'black_gorge';
  }
  if (prefix === 'BRYCE' || prefix === 'ESCALANTE' || prefix === 'COCONINO' || prefix === 'ARCHES') {
    return 'bryce';
  }
  if (prefix === 'PAINTED' || prefix === 'SUPAI' || prefix === 'SHINARUMP' || prefix === 'CHINLE') {
    return 'painted';
  }
  if (prefix === 'MARBLE' || prefix === 'TOROWEAP' || prefix === 'REDWALL' || prefix === 'SEDONA') {
    return 'marble';
  }
  if (
    prefix === 'ALPINE' ||
    prefix === 'DOLOMITE' ||
    prefix === 'MATTERHORN' ||
    prefix === 'LAUTER' ||
    prefix === 'VERDON' ||
    prefix === 'ALPS'
  ) {
    return 'alpine_gorge';
  }
  if (
    prefix === 'HIMALAYA' ||
    prefix === 'KHUMBU' ||
    prefix === 'EVEREST' ||
    prefix === 'KARAKORAM' ||
    prefix === 'ANNAPURNA' ||
    prefix === 'ZANSKAR'
  ) {
    return 'himalaya';
  }

  return BIOME_ORDER[hashSeed(`${upper}-biome`) % BIOME_ORDER.length];
}

/** Units thicker than this share of the column are split by `weatherColumn`. */
const INTERBED_MIN_T = 0.075;

/**
 * Keeps a column from reading as a stack of flat colour slabs. `unify` pulls every unit toward the column's mean
 * colour, since real walls share one iron-stained rock family. Thick units are split at uneven heights: a hard one by
 * thin recessed partings, a soft one by thin ledges, each a shade off its parent. Draws come from a stream of their
 * own, because the caller's also decides the light and the shape of the canyon. Crystalline rock has no beds to split.
 */
function weatherColumn(units: FormationUnit[], unify: number, interbeds = true): FormationUnit[] {
  const keys = ['r0', 'g0', 'b0', 'r1', 'g1', 'b1'] as const;
  const mean = [0, 0, 0];
  for (const u of units) {
    const w = (u.t1 - u.t0) / 2;
    keys.forEach((k, i) => (mean[i % 3] += u[k] * w));
  }
  const tinted = units.map((u) => {
    const v = { ...u };
    keys.forEach((k, i) => (v[k] = clamp255(u[k] + (mean[i % 3] - u[k]) * unify)));
    return v;
  });
  if (!interbeds) return tinted;
  const rng = new SeededRandom(`interbeds-${units.map((u) => u.t1.toFixed(4)).join('-')}`);
  const out: FormationUnit[] = [];
  for (const u of tinted) {
    const span = u.t1 - u.t0;
    if (span < INTERBED_MIN_T) {
      out.push(u);
      continue;
    }
    const hard = u.hardness >= 0.55;
    const cuts = span > 0.15 ? 2 : 1;
    let from = u.t0;
    const piece = (t1: number, shade: number, hardness: number): void => {
      const v: FormationUnit = { ...u, t0: from, t1, hardness };
      const at = (t: number, c0: number, c1: number): number => clamp255((c0 + ((c1 - c0) * (t - u.t0)) / span) * shade);
      v.r0 = at(from, u.r0, u.r1);
      v.g0 = at(from, u.g0, u.g1);
      v.b0 = at(from, u.b0, u.b1);
      v.r1 = at(t1, u.r0, u.r1);
      v.g1 = at(t1, u.g0, u.g1);
      v.b1 = at(t1, u.b0, u.b1);
      out.push(v);
      from = t1;
    };
    for (let c = 0; c < cuts; c++) {
      const mid = u.t0 + (span * (c + rng.range(0.3, 0.72))) / cuts;
      const half = Math.min(span * 0.11, rng.range(0.006, 0.013));
      piece(mid - half, rng.range(0.94, 1.05), u.hardness);
      piece(mid + half, hard ? rng.range(0.84, 0.94) : rng.range(1.02, 1.12), hard ? rng.range(0.3, 0.46) : rng.range(0.7, 0.84));
    }
    piece(u.t1, rng.range(0.94, 1.05), u.hardness);
  }
  return out;
}

function jitterFormations(
  base: readonly FormationUnit[],
  rng: SeededRandom,
  isCanonical: boolean
): FormationUnit[] {
  if (isCanonical) {
    return base.map((u) => ({ ...u }));
  }

  const warmShift = rng.range(-0.07, 0.07);
  const brightShift = rng.range(0.93, 1.07);

  const rawWidths = base.map((u) => Math.max(0.03, (u.t1 - u.t0) * rng.range(0.78, 1.24)));
  const totalW = rawWidths.reduce((a, b) => a + b, 0);

  let cursor = 0;
  return base.map((u, idx) => {
    const t0 = cursor;
    const w = rawWidths[idx] / totalW;
    const t1 = idx === base.length - 1 ? 1.0 : cursor + w;
    cursor = t1;

    const unitBright = brightShift * rng.range(0.91, 1.09);
    const dr = unitBright * (1 + warmShift + rng.range(-0.04, 0.04));
    const dg = unitBright * (1 + warmShift * 0.35 + rng.range(-0.04, 0.04));
    const db = unitBright * (1 - warmShift * 0.85 + rng.range(-0.04, 0.04));
    const hard = clamp(u.hardness + rng.range(-0.09, 0.09), 0.12, 0.98);

    return {
      name: u.name,
      t0,
      t1,
      r0: clamp255(u.r0 * dr),
      g0: clamp255(u.g0 * dg),
      b0: clamp255(u.b0 * db),
      r1: clamp255(u.r1 * dr),
      g1: clamp255(u.g1 * dg),
      b1: clamp255(u.b1 * db),
      hardness: hard,
    };
  });
}

function jitterSunDir(
  baseDir: THREE.Vector3,
  rng: SeededRandom,
  isCanonical: boolean,
  allowMirrorX: boolean
): THREE.Vector3 {
  const dir = baseDir.clone().normalize();
  if (isCanonical) return dir;

  if (allowMirrorX && rng.chance(0.42)) {
    dir.x = -dir.x;
  }
  const az = Math.atan2(dir.x, -dir.z) + rng.range(-0.34, 0.34);
  const el = clamp(Math.asin(clamp(dir.y, 0.22, 0.82)) + rng.range(-0.08, 0.08), 0.23, 0.82);
  const cosEl = Math.cos(el);
  return new THREE.Vector3(Math.sin(az) * cosEl, Math.sin(el), -Math.cos(az) * cosEl).normalize();
}

interface TimeOfDayPreset {
  label: string;
  sunDir: THREE.Vector3;
  sunLightColor: THREE.Color;
  sunLightIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiIntensity: number;
  skyZenith: THREE.Color;
  skyMid: THREE.Color;
  skyHorizCool: THREE.Color;
  skyHorizWarm: THREE.Color;
  sunGlowColor: THREE.Color;
  hazeCoolColor: THREE.Color;
  hazeWarmColor: THREE.Color;
  sunShaftColor: THREE.Color;
  exposureOffset: number;
}

const TIME_OF_DAY_PRESETS: Record<TimeOfDayId, TimeOfDayPreset> = {
  dawn: {
    label: 'APRICOT DAWN',
    sunDir: new THREE.Vector3(-0.74, 0.29, -0.61).normalize(),
    sunLightColor: new THREE.Color(0xffdfc4),
    sunLightIntensity: 3.85,
    hemiSkyColor: new THREE.Color(0x96b8eb),
    hemiIntensity: 0.40,
    skyZenith: new THREE.Color(0.16, 0.33, 0.64),
    skyMid: new THREE.Color(0.49, 0.63, 0.84),
    skyHorizCool: new THREE.Color(0.84, 0.82, 0.88),
    skyHorizWarm: new THREE.Color(1.00, 0.78, 0.62),
    sunGlowColor: new THREE.Color(1.00, 0.85, 0.68),
    hazeCoolColor: new THREE.Color(0x889ec4),
    hazeWarmColor: new THREE.Color(0xf4c8a6),
    sunShaftColor: new THREE.Color(1.0, 0.80, 0.60),
    exposureOffset: -0.02,
  },
  morning: {
    label: 'DESERT MORNING',
    sunDir: new THREE.Vector3(0.60, 0.54, -0.59).normalize(),
    sunLightColor: new THREE.Color(0xfff2de),
    sunLightIntensity: 4.02,
    hemiSkyColor: new THREE.Color(0x7ab4ef),
    hemiIntensity: 0.40,
    skyZenith: new THREE.Color(0.10, 0.34, 0.66),
    skyMid: new THREE.Color(0.36, 0.64, 0.87),
    skyHorizCool: new THREE.Color(0.79, 0.87, 0.91),
    skyHorizWarm: new THREE.Color(0.93, 0.88, 0.78),
    sunGlowColor: new THREE.Color(1.00, 0.94, 0.83),
    hazeCoolColor: new THREE.Color(0x7099c4),
    hazeWarmColor: new THREE.Color(0xe4d4be),
    sunShaftColor: new THREE.Color(0.98, 0.92, 0.78),
    exposureOffset: -0.02,
  },
  noon: {
    label: 'ALPINE NOON',
    sunDir: new THREE.Vector3(0.36, 0.74, -0.57).normalize(),
    sunLightColor: new THREE.Color(0xf8fbff),
    sunLightIntensity: 4.18,
    hemiSkyColor: new THREE.Color(0x7cb6f6),
    hemiIntensity: 0.44,
    skyZenith: new THREE.Color(0.08, 0.25, 0.63),
    skyMid: new THREE.Color(0.33, 0.61, 0.90),
    skyHorizCool: new THREE.Color(0.79, 0.89, 0.96),
    skyHorizWarm: new THREE.Color(0.93, 0.94, 0.92),
    sunGlowColor: new THREE.Color(0.98, 0.98, 1.00),
    hazeCoolColor: new THREE.Color(0x6e95c6),
    hazeWarmColor: new THREE.Color(0xd2e0f0),
    sunShaftColor: new THREE.Color(0.90, 0.95, 1.00),
    exposureOffset: 0.01,
  },
  golden: {
    label: 'GOLDEN HOUR',
    sunDir: new THREE.Vector3(0.56, 0.36, -0.74).normalize(),
    sunLightColor: new THREE.Color(0xffe7c6),
    sunLightIntensity: 4.12,
    hemiSkyColor: new THREE.Color(0x7caae6),
    hemiIntensity: 0.36,
    skyZenith: new THREE.Color(0.14, 0.32, 0.58),
    skyMid: new THREE.Color(0.39, 0.59, 0.80),
    skyHorizCool: new THREE.Color(0.76, 0.82, 0.88),
    skyHorizWarm: new THREE.Color(0.95, 0.81, 0.65),
    sunGlowColor: new THREE.Color(1.00, 0.89, 0.72),
    hazeCoolColor: new THREE.Color(0x7c97b8),
    hazeWarmColor: new THREE.Color(0xe6c39b),
    sunShaftColor: new THREE.Color(1.00, 0.78, 0.48),
    exposureOffset: 0.0,
  },
  sunset: {
    label: 'CRIMSON SUNSET',
    sunDir: new THREE.Vector3(-0.67, 0.24, -0.70).normalize(),
    sunLightColor: new THREE.Color(0xffad72),
    sunLightIntensity: 4.35,
    hemiSkyColor: new THREE.Color(0x886ea6),
    hemiIntensity: 0.40,
    skyZenith: new THREE.Color(0.10, 0.14, 0.36),
    skyMid: new THREE.Color(0.42, 0.29, 0.47),
    skyHorizCool: new THREE.Color(0.75, 0.55, 0.62),
    skyHorizWarm: new THREE.Color(1.00, 0.52, 0.26),
    sunGlowColor: new THREE.Color(1.00, 0.64, 0.34),
    hazeCoolColor: new THREE.Color(0x765a7d),
    hazeWarmColor: new THREE.Color(0xf09658),
    sunShaftColor: new THREE.Color(1.00, 0.58, 0.30),
    exposureOffset: 0.04,
  },
};

const TIME_OF_DAY_IDS: readonly TimeOfDayId[] = ['dawn', 'morning', 'noon', 'golden', 'sunset'];

function applyTimeOfDayOverride(
  theme: CanyonTheme,
  timeId: TimeOfDayId,
  rng: SeededRandom,
  isCanonical: boolean
): void {
  const preset = TIME_OF_DAY_PRESETS[timeId];
  theme.timeOfDayId = timeId;
  theme.timeLabel = preset.label;
  theme.sunDir.copy(jitterSunDir(preset.sunDir, rng, isCanonical, false));
  theme.sunLightColor.copy(preset.sunLightColor);
  theme.sunLightIntensity = preset.sunLightIntensity + (isCanonical ? 0 : rng.range(-0.14, 0.14));
  theme.hemiSkyColor.copy(preset.hemiSkyColor);
  theme.hemiIntensity = preset.hemiIntensity;
  theme.skyZenith.copy(preset.skyZenith);
  theme.skyMid.copy(preset.skyMid);
  theme.skyHorizCool.copy(preset.skyHorizCool);
  theme.skyHorizWarm.copy(preset.skyHorizWarm);
  theme.sunGlowColor.copy(preset.sunGlowColor);
  theme.hazeCoolColor.copy(preset.hazeCoolColor);
  theme.hazeWarmColor.copy(preset.hazeWarmColor);
  theme.sunShaftColor.copy(preset.sunShaftColor);
  theme.exposure = clamp(theme.exposure + preset.exposureOffset, 0.82, 1.06);
}

/** Pulls a blue-leaning color toward its own luminance (linear space); warm colors are left alone. */
function muteBlue(color: THREE.Color, amount: number): void {
  if (color.b <= color.r) return;
  const lum = color.r * 0.2126 + color.g * 0.7152 + color.b * 0.0722;
  color.r += (lum - color.r) * amount;
  color.g += (lum - color.g) * amount;
  color.b += (lum - color.b) * amount;
}

/**
 * Saturated blue haze and skylight added onto red sandstone reads as purple rock and teal plants.
 * Real canyon haze is a pale blue-grey and shadows are only slightly cool, so mute both for every
 * time of day and weather. Dust storms keep their warm tint.
 */
function neutralizeCoolLight(theme: CanyonTheme): void {
  // Cold high-altitude mountain ranges naturally carry crisp azure sky-fill and glacial blue shadows;
  // only softly unify distant horizon haze luminance without stripping alpine/Himalayan blue clarity.
  if (theme.isColdMountain) {
    const muteAmt = theme.biomeId === 'himalaya' ? 0.14 : 0.24;
    muteBlue(theme.hazeCoolColor, muteAmt);
    const targetCool = theme.skyHorizCool.clone().multiplyScalar(0.90);
    theme.hazeCoolColor.lerp(targetCool, 0.50);
    const targetWarm = theme.skyHorizWarm.clone().multiplyScalar(0.92);
    theme.hazeWarmColor.lerp(targetWarm, 0.45);
    return;
  }
  muteBlue(theme.hazeCoolColor, 0.68);
  muteBlue(theme.hemiSkyColor, 0.45);
  // Unify skyHoriz (linear-authored) & haze (sRGB-hex-authored) luminance so distant canyon rims melt smoothly
  // into the sky horizon instead of reading as 2.5-3x darker silhouettes!
  const targetCool = theme.skyHorizCool.clone();
  muteBlue(targetCool, 0.52);
  targetCool.multiplyScalar(0.84);
  theme.hazeCoolColor.lerp(targetCool, 0.62);

  const targetWarm = theme.skyHorizWarm.clone().multiplyScalar(0.88);
  theme.hazeWarmColor.lerp(targetWarm, 0.55);
}

function applyWeatherPreset(theme: CanyonTheme, weatherId: WeatherId): void {
  theme.weatherId = weatherId;
  switch (weatherId) {
    case 'clear':
      theme.weatherLabel = 'CLEAR SKIES';
      theme.cloudCoverage = 0.04;
      theme.cloudShadowStrength = 0.06;
      theme.cloudTint.setRGB(1.0, 0.99, 0.97);
      theme.sunDiscScale = 1.08;
      theme.sunShaftScale = 1.0;
      theme.hazeDensity *= 0.72;
      theme.dustIntensity = 0.65;
      theme.rainIntensity = 0.0;
      theme.snowIntensity = theme.biomeId === 'himalaya' ? 0.22 : 0.0;
      theme.windStrength = 0.75;
      break;

    case 'partly_cloudy':
      theme.weatherLabel = 'PARTLY CLOUDY';
      theme.cloudCoverage = clamp(theme.cloudCoverage, 0.42, 0.74);
      theme.cloudShadowStrength = 0.62;
      theme.cloudTint.setRGB(0.98, 0.97, 0.95);
      theme.sunDiscScale = 1.0;
      theme.sunShaftScale = 1.05;
      theme.dustIntensity = 1.0;
      theme.rainIntensity = 0.0;
      theme.snowIntensity = theme.biomeId === 'himalaya' ? 0.30 : 0.0;
      theme.windStrength = 1.0;
      break;

    case 'overcast':
      theme.weatherLabel = 'STORM CLOUDS';
      theme.cloudCoverage = 0.96;
      theme.cloudShadowStrength = 0.22;
      theme.cloudTint.setRGB(0.48, 0.51, 0.57);
      theme.skyZenith.lerp(new THREE.Color(0.18, 0.21, 0.27), 0.72);
      theme.skyMid.lerp(new THREE.Color(0.32, 0.36, 0.42), 0.74);
      theme.skyHorizCool.lerp(new THREE.Color(0.50, 0.54, 0.60), 0.72);
      theme.skyHorizWarm.lerp(new THREE.Color(0.56, 0.55, 0.56), 0.72);
      theme.sunLightColor.lerp(new THREE.Color(0xd2dceb), 0.62);
      theme.sunLightIntensity *= 0.54;
      theme.hemiSkyColor.lerp(new THREE.Color(0x8896aa), 0.65);
      theme.hemiIntensity = Math.max(theme.hemiIntensity, 0.62);
      theme.hazeCoolColor.lerp(new THREE.Color(0x687484), 0.68);
      theme.hazeWarmColor.lerp(new THREE.Color(0x8a909a), 0.68);
      theme.hazeDensity *= 1.42;
      theme.sunDiscScale = 0.14;
      theme.sunShaftScale = 0.28;
      theme.exposure = clamp(theme.exposure + 0.07, 0.88, 1.08);
      theme.dustIntensity = 0.45;
      theme.rainIntensity = 0.0;
      theme.snowIntensity = theme.biomeId === 'himalaya' ? 0.42 : 0.0;
      theme.windStrength = 1.45;
      theme.rapidBoost *= 1.15;
      break;

    case 'dust_storm':
      theme.weatherLabel = 'SIROCCO DUST';
      theme.cloudCoverage = 0.48;
      theme.cloudShadowStrength = 0.18;
      theme.cloudTint.setRGB(0.84, 0.68, 0.49);
      theme.skyZenith.lerp(new THREE.Color(0.46, 0.35, 0.26), 0.62);
      theme.skyMid.lerp(new THREE.Color(0.68, 0.52, 0.36), 0.68);
      theme.skyHorizCool.lerp(new THREE.Color(0.84, 0.66, 0.46), 0.78);
      theme.skyHorizWarm.lerp(new THREE.Color(0.94, 0.72, 0.46), 0.75);
      theme.sunLightColor.lerp(new THREE.Color(0xffc985), 0.55);
      theme.sunLightIntensity *= 0.82;
      theme.hemiSkyColor.lerp(new THREE.Color(0xc89a6a), 0.60);
      theme.hemiGroundColor.lerp(new THREE.Color(0xb86e3c), 0.55);
      theme.hemiIntensity = Math.max(theme.hemiIntensity, 0.48);
      theme.hazeCoolColor.lerp(new THREE.Color(0xb88b62), 0.76);
      theme.hazeWarmColor.lerp(new THREE.Color(0xe6aa6e), 0.78);
      theme.hazeDensity = Math.max(theme.hazeDensity * 2.35, 0.00175);
      theme.sunDiscScale = 0.36;
      theme.sunShaftColor.lerp(new THREE.Color(1.0, 0.74, 0.40), 0.65);
      theme.sunShaftScale = 1.35;
      theme.dustIntensity = 3.2;
      theme.rainIntensity = 0.0;
      theme.snowIntensity = 0.0;
      theme.windStrength = 2.4;
      theme.rapidBoost *= 1.12;
      break;

    case 'monsoon':
      theme.weatherLabel = 'MONSOON RAIN';
      theme.cloudCoverage = 0.99;
      theme.cloudShadowStrength = 0.16;
      theme.cloudTint.setRGB(0.36, 0.41, 0.49);
      theme.skyZenith.lerp(new THREE.Color(0.11, 0.14, 0.21), 0.82);
      theme.skyMid.lerp(new THREE.Color(0.22, 0.27, 0.35), 0.82);
      theme.skyHorizCool.lerp(new THREE.Color(0.38, 0.44, 0.52), 0.82);
      theme.skyHorizWarm.lerp(new THREE.Color(0.44, 0.48, 0.54), 0.82);
      theme.sunLightColor.lerp(new THREE.Color(0xb8cae2), 0.72);
      theme.sunLightIntensity *= 0.44;
      theme.hemiSkyColor.lerp(new THREE.Color(0x7488a4), 0.75);
      theme.hemiGroundColor.lerp(new THREE.Color(0x4c4038), 0.55);
      theme.hemiIntensity = Math.max(theme.hemiIntensity, 0.68);
      theme.hazeCoolColor.lerp(new THREE.Color(0x52647a), 0.80);
      theme.hazeWarmColor.lerp(new THREE.Color(0x6e7e92), 0.80);
      theme.hazeDensity = Math.max(theme.hazeDensity * 1.90, 0.00142);
      theme.sunDiscScale = 0.06;
      theme.sunShaftScale = 0.12;
      theme.exposure = clamp(theme.exposure + 0.10, 0.90, 1.12);
      theme.dustIntensity = 0.18;
      theme.rainIntensity = 1.0;
      theme.snowIntensity = 0.0;
      theme.windStrength = 2.1;
      theme.rapidBoost = Math.min(1.65, theme.rapidBoost * 1.38);
      break;

    case 'snowfall':
      theme.weatherLabel = 'HIGHLAND SNOW';
      theme.cloudCoverage = 0.86;
      theme.cloudShadowStrength = 0.24;
      theme.cloudTint.setRGB(0.84, 0.89, 0.96);
      theme.skyZenith.lerp(new THREE.Color(0.24, 0.33, 0.46), 0.66);
      theme.skyMid.lerp(new THREE.Color(0.48, 0.57, 0.68), 0.68);
      theme.skyHorizCool.lerp(new THREE.Color(0.74, 0.81, 0.89), 0.74);
      theme.skyHorizWarm.lerp(new THREE.Color(0.84, 0.87, 0.92), 0.72);
      theme.sunLightColor.lerp(new THREE.Color(0xe2efff), 0.56);
      theme.sunLightIntensity *= 0.68;
      theme.hemiSkyColor.lerp(new THREE.Color(0xa6c4e8), 0.68);
      theme.hemiGroundColor.lerp(new THREE.Color(0x7c8ca4), 0.52);
      theme.hemiIntensity = Math.max(theme.hemiIntensity, 0.58);
      theme.hazeCoolColor.lerp(new THREE.Color(0x98b0cc), 0.74);
      theme.hazeWarmColor.lerp(new THREE.Color(0xc4d4e6), 0.74);
      theme.hazeDensity = Math.max(theme.hazeDensity * 1.62, 0.00118);
      theme.sunDiscScale = 0.28;
      theme.sunShaftColor.lerp(new THREE.Color(0.86, 0.93, 1.0), 0.68);
      theme.sunShaftScale = 0.42;
      theme.exposure = clamp(theme.exposure + 0.04, 0.86, 1.06);
      theme.dustIntensity = 0.22;
      theme.rainIntensity = 0.0;
      theme.snowIntensity = 1.0;
      theme.windStrength = 1.85;
      break;
  }
}

function defaultWeatherForBiome(biomeId: CanyonBiomeId, rng: SeededRandom, isCanonical: boolean): WeatherId {
  if (isCanonical) return 'partly_cloudy';
  const roll = rng.next();
  switch (biomeId) {
    case 'painted':
      return roll < 0.45 ? 'dust_storm' : roll < 0.78 ? 'clear' : 'partly_cloudy';
    case 'black_gorge':
      return roll < 0.42 ? 'partly_cloudy' : roll < 0.74 ? 'overcast' : roll < 0.88 ? 'monsoon' : 'clear';
    case 'bryce':
      return roll < 0.55 ? 'clear' : 'partly_cloudy';
    case 'vermilion':
      return roll < 0.52 ? 'partly_cloudy' : roll < 0.82 ? 'clear' : 'dust_storm';
    case 'marble':
      return roll < 0.46 ? 'clear' : roll < 0.84 ? 'partly_cloudy' : 'overcast';
    case 'alpine_gorge':
      return roll < 0.45 ? 'partly_cloudy' : roll < 0.76 ? 'clear' : roll < 0.90 ? 'overcast' : 'snowfall';
    case 'himalaya':
      return roll < 0.38 ? 'clear' : roll < 0.72 ? 'snowfall' : roll < 0.92 ? 'partly_cloudy' : 'overcast';
    case 'kaibab':
    default:
      return roll < 0.58 ? 'partly_cloudy' : roll < 0.88 ? 'clear' : 'overcast';
  }
}

export function createCanyonTheme(seedStr: string, custom?: CanyonCustomOptions): CanyonTheme {
  const cleanSeed = seedStr.trim().toUpperCase() || 'KAIBAB-402';
  const hasExplicitBiome = Boolean(custom?.biome && custom.biome !== 'auto');
  const hasExplicitTime = Boolean(custom?.timeOfDay && custom.timeOfDay !== 'auto');
  const hasExplicitWeather = Boolean(custom?.weather && custom.weather !== 'auto');

  const biomeId: CanyonBiomeId =
    hasExplicitBiome && custom?.biome && custom.biome !== 'auto'
      ? custom.biome
      : resolveBiomeFromSeed(cleanSeed);

  const isCanonical = cleanSeed === 'KAIBAB-402' && !hasExplicitBiome && !hasExplicitTime && !hasExplicitWeather;
  const rng = new SeededRandom(`${cleanSeed}-theme-v1`);
  const jRange = (lo: number, hi: number, canonVal = 0) => (isCanonical ? canonVal : rng.range(lo, hi));

  let theme: CanyonTheme;

  switch (biomeId) {
    case 'vermilion': {
      const sunDir = jitterSunDir(new THREE.Vector3(-0.66, 0.26, -0.70), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'sunset',
        weatherId: 'partly_cloudy',
        displayName: 'ZION CANYON',
        timeLabel: 'CRIMSON SUNSET',
        weatherLabel: 'PARTLY CLOUDY',
        formations: weatherColumn(jitterFormations(VERMILION_FORMATIONS, rng, false), 0.3),
        sunDir,
        sunLightColor: new THREE.Color(0xffb47d),
        sunLightIntensity: 4.35 + rng.range(-0.2, 0.25),
        hemiSkyColor: new THREE.Color(0x8a72a8),
        hemiGroundColor: new THREE.Color(0xc45630),
        hemiIntensity: 0.40,
        skyZenith: new THREE.Color(0.10, 0.15, 0.38),
        skyMid: new THREE.Color(0.42, 0.31, 0.48),
        skyHorizCool: new THREE.Color(0.76, 0.58, 0.64),
        skyHorizWarm: new THREE.Color(1.00, 0.56, 0.30),
        sunGlowColor: new THREE.Color(1.00, 0.68, 0.38),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.58, 0.25, 0.14),
        cloudCoverage: rng.range(0.32, 0.72),
        cloudTint: new THREE.Color(1.0, 0.92, 0.86),
        cloudShadowStrength: 0.62,
        hazeCoolColor: new THREE.Color(0x785c7e),
        hazeWarmColor: new THREE.Color(0xf09c60),
        hazeDensity: 0.00084 + rng.range(-0.00010, 0.00014),
        sunShaftColor: new THREE.Color(1.0, 0.62, 0.34),
        sunShaftScale: 1.0,
        exposure: 0.96,
        dustIntensity: 1.0,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 1.0,
        waterShallowColor: new THREE.Color(0.068, 0.044, 0.024),
        waterMidColor: new THREE.Color(0.012, 0.034, 0.036),
        waterDeepColor: new THREE.Color(0.005, 0.012, 0.020),
        waterAeratedColor: new THREE.Color(0.075, 0.115, 0.108),
        waterWallLitColor: new THREE.Color(0.28, 0.095, 0.044),
        waterWallShadowColor: new THREE.Color(0.046, 0.024, 0.030),
        rapidBoost: rng.range(0.78, 1.05),
        riverWidthScale: rng.range(0.88, 1.02),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: rng.range(0.74, 0.90),
        rimHeightOffset: rng.range(20, 44),
        sideCanyonScale: rng.range(0.72, 1.02),
        meanderScale: rng.range(1.02, 1.30),
        dropCount: rng.int(6, 8),
        dropHeightScale: rng.range(0.95, 1.18),
        descentCurveBias: rng.range(-0.22, 0.22),
        trailWidthBias: rng.range(-0.22, 0.10),
        mesaStyle: 'temple',
        flora: {
          grassDensity: 1.05,
          sageDensity: 1.15,
          agaveDensity: 1.35,
          cactusDensity: 1.40,
          willowDensity: 1.40,
          boulderDensity: 0.95,
        },
      };
      break;
    }

    case 'black_gorge': {
      const sunDir = jitterSunDir(new THREE.Vector3(0.38, 0.66, -0.64), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'noon',
        weatherId: 'partly_cloudy',
        displayName: 'BLACK GORGE',
        timeLabel: 'ALPINE NOON',
        weatherLabel: 'PARTLY CLOUDY',
        formations: weatherColumn(jitterFormations(BLACK_GORGE_FORMATIONS, rng, false), 0.3, false),
        sunDir,
        sunLightColor: new THREE.Color(0xf6f9ff),
        sunLightIntensity: 4.15 + rng.range(-0.2, 0.2),
        hemiSkyColor: new THREE.Color(0x7cb4f2),
        hemiGroundColor: new THREE.Color(0x525864),
        hemiIntensity: 0.44,
        skyZenith: new THREE.Color(0.08, 0.24, 0.62),
        skyMid: new THREE.Color(0.32, 0.60, 0.88),
        skyHorizCool: new THREE.Color(0.78, 0.88, 0.95),
        skyHorizWarm: new THREE.Color(0.92, 0.93, 0.90),
        sunGlowColor: new THREE.Color(0.96, 0.97, 1.00),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.24, 0.26, 0.30),
        cloudCoverage: rng.range(0.45, 0.74),
        cloudTint: new THREE.Color(0.95, 0.97, 1.0),
        cloudShadowStrength: 0.62,
        hazeCoolColor: new THREE.Color(0x6c92c2),
        hazeWarmColor: new THREE.Color(0xcbd9ea),
        hazeDensity: 0.00056 + rng.range(-0.00008, 0.00010),
        sunShaftColor: new THREE.Color(0.86, 0.93, 1.0),
        sunShaftScale: 1.0,
        exposure: 0.98,
        dustIntensity: 0.8,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 1.15,
        waterShallowColor: new THREE.Color(0.032, 0.092, 0.082),
        waterMidColor: new THREE.Color(0.008, 0.072, 0.078),
        waterDeepColor: new THREE.Color(0.003, 0.026, 0.040),
        waterAeratedColor: new THREE.Color(0.068, 0.195, 0.188),
        waterWallLitColor: new THREE.Color(0.095, 0.098, 0.108),
        waterWallShadowColor: new THREE.Color(0.018, 0.020, 0.028),
        rapidBoost: rng.range(1.28, 1.56),
        riverWidthScale: rng.range(0.84, 0.98),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: rng.range(0.66, 0.80),
        rimHeightOffset: rng.range(14, 38),
        sideCanyonScale: rng.range(0.62, 0.88),
        meanderScale: rng.range(1.12, 1.38),
        dropCount: rng.int(7, 9),
        dropHeightScale: rng.range(1.02, 1.24),
        descentCurveBias: rng.range(-0.24, 0.24),
        trailWidthBias: rng.range(-0.34, -0.05),
        mesaStyle: 'spire',
        flora: {
          grassDensity: 0.72,
          sageDensity: 1.25,
          agaveDensity: 0.45,
          cactusDensity: 0.35,
          willowDensity: 1.15,
          boulderDensity: 1.38,
        },
      };
      break;
    }

    case 'bryce': {
      const sunDir = jitterSunDir(new THREE.Vector3(-0.74, 0.35, -0.57), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'dawn',
        weatherId: 'clear',
        displayName: 'BRYCE HOODOOS',
        timeLabel: 'APRICOT DAWN',
        weatherLabel: 'CLEAR SKIES',
        formations: weatherColumn(jitterFormations(BRYCE_FORMATIONS, rng, false), 0.52),
        sunDir,
        sunLightColor: new THREE.Color(0xffe9cf),
        sunLightIntensity: 3.85 + rng.range(-0.15, 0.2),
        hemiSkyColor: new THREE.Color(0x9ac2f0),
        hemiGroundColor: new THREE.Color(0xd29c76),
        hemiIntensity: 0.40,
        skyZenith: new THREE.Color(0.17, 0.39, 0.68),
        skyMid: new THREE.Color(0.50, 0.68, 0.87),
        skyHorizCool: new THREE.Color(0.83, 0.87, 0.92),
        skyHorizWarm: new THREE.Color(0.99, 0.84, 0.70),
        sunGlowColor: new THREE.Color(1.00, 0.90, 0.76),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.66, 0.46, 0.33),
        cloudCoverage: rng.range(0.18, 0.56),
        cloudTint: new THREE.Color(1.0, 0.97, 0.93),
        cloudShadowStrength: 0.48,
        hazeCoolColor: new THREE.Color(0x8ba7c9),
        hazeWarmColor: new THREE.Color(0xf4d2b4),
        hazeDensity: 0.00064 + rng.range(-0.00008, 0.00010),
        sunShaftColor: new THREE.Color(1.0, 0.84, 0.64),
        sunShaftScale: 1.0,
        exposure: 0.86,
        dustIntensity: 0.85,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 0.9,
        waterShallowColor: new THREE.Color(0.048, 0.078, 0.068),
        waterMidColor: new THREE.Color(0.012, 0.056, 0.070),
        waterDeepColor: new THREE.Color(0.004, 0.022, 0.036),
        waterAeratedColor: new THREE.Color(0.068, 0.168, 0.172),
        waterWallLitColor: new THREE.Color(0.32, 0.21, 0.14),
        waterWallShadowColor: new THREE.Color(0.064, 0.050, 0.048),
        rapidBoost: rng.range(0.70, 0.96),
        riverWidthScale: rng.range(0.94, 1.08),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: rng.range(1.12, 1.32),
        rimHeightOffset: rng.range(-28, -4),
        sideCanyonScale: rng.range(1.18, 1.48),
        meanderScale: rng.range(0.76, 1.08),
        dropCount: rng.int(5, 7),
        dropHeightScale: rng.range(0.86, 1.12),
        descentCurveBias: rng.range(-0.24, 0.24),
        trailWidthBias: rng.range(0.06, 0.38),
        mesaStyle: 'spire',
        flora: {
          grassDensity: 1.30,
          sageDensity: 1.35,
          agaveDensity: 0.90,
          cactusDensity: 0.72,
          willowDensity: 0.85,
          boulderDensity: 0.84,
        },
      };
      break;
    }

    case 'painted': {
      const sunDir = jitterSunDir(new THREE.Vector3(0.76, 0.42, -0.49), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'golden',
        weatherId: 'dust_storm',
        displayName: 'PAINTED BADLANDS',
        timeLabel: 'GOLDEN HOUR',
        weatherLabel: 'SIROCCO DUST',
        formations: weatherColumn(jitterFormations(PAINTED_FORMATIONS, rng, false), 0.4),
        sunDir,
        sunLightColor: new THREE.Color(0xffe0b2),
        sunLightIntensity: 4.05 + rng.range(-0.15, 0.2),
        hemiSkyColor: new THREE.Color(0xa69eb0),
        hemiGroundColor: new THREE.Color(0xc48c60),
        hemiIntensity: 0.39,
        skyZenith: new THREE.Color(0.22, 0.34, 0.52),
        skyMid: new THREE.Color(0.54, 0.59, 0.68),
        skyHorizCool: new THREE.Color(0.82, 0.76, 0.72),
        skyHorizWarm: new THREE.Color(0.95, 0.78, 0.56),
        sunGlowColor: new THREE.Color(1.00, 0.86, 0.62),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.60, 0.44, 0.31),
        cloudCoverage: rng.range(0.18, 0.52),
        cloudTint: new THREE.Color(0.96, 0.90, 0.82),
        cloudShadowStrength: 0.45,
        hazeCoolColor: new THREE.Color(0x9a8c96),
        hazeWarmColor: new THREE.Color(0xebc090),
        hazeDensity: 0.00090 + rng.range(-0.00010, 0.00012),
        sunShaftColor: new THREE.Color(1.0, 0.80, 0.50),
        sunShaftScale: 1.0,
        exposure: 0.89,
        dustIntensity: 1.5,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 1.25,
        waterShallowColor: new THREE.Color(0.096, 0.064, 0.032),
        waterMidColor: new THREE.Color(0.056, 0.042, 0.024),
        waterDeepColor: new THREE.Color(0.024, 0.019, 0.014),
        waterAeratedColor: new THREE.Color(0.155, 0.125, 0.088),
        waterWallLitColor: new THREE.Color(0.26, 0.16, 0.11),
        waterWallShadowColor: new THREE.Color(0.058, 0.042, 0.044),
        rapidBoost: rng.range(1.05, 1.35),
        riverWidthScale: rng.range(0.96, 1.10),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: rng.range(1.16, 1.34),
        rimHeightOffset: rng.range(-34, -10),
        sideCanyonScale: rng.range(1.15, 1.45),
        meanderScale: rng.range(0.84, 1.16),
        dropCount: rng.int(5, 7),
        dropHeightScale: rng.range(0.84, 1.08),
        descentCurveBias: rng.range(-0.26, 0.22),
        trailWidthBias: rng.range(0.10, 0.40),
        mesaStyle: 'mesa',
        flora: {
          grassDensity: 0.68,
          sageDensity: 0.64,
          agaveDensity: 1.30,
          cactusDensity: 1.48,
          willowDensity: 0.52,
          boulderDensity: 1.14,
        },
      };
      break;
    }

    case 'marble': {
      const sunDir = jitterSunDir(new THREE.Vector3(0.60, 0.54, -0.59), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'morning',
        weatherId: 'partly_cloudy',
        displayName: 'MARBLE CHASM',
        timeLabel: 'DESERT MORNING',
        weatherLabel: 'PARTLY CLOUDY',
        formations: weatherColumn(jitterFormations(MARBLE_FORMATIONS, rng, false), 0.5),
        sunDir,
        sunLightColor: new THREE.Color(0xfff1dc),
        sunLightIntensity: 4.00 + rng.range(-0.15, 0.2),
        hemiSkyColor: new THREE.Color(0x78b2ee),
        hemiGroundColor: new THREE.Color(0x9e8468),
        hemiIntensity: 0.40,
        skyZenith: new THREE.Color(0.10, 0.33, 0.65),
        skyMid: new THREE.Color(0.35, 0.63, 0.86),
        skyHorizCool: new THREE.Color(0.78, 0.86, 0.90),
        skyHorizWarm: new THREE.Color(0.92, 0.88, 0.78),
        sunGlowColor: new THREE.Color(1.00, 0.94, 0.82),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.46, 0.39, 0.33),
        cloudCoverage: rng.range(0.28, 0.70),
        cloudTint: new THREE.Color(0.98, 0.98, 0.96),
        cloudShadowStrength: 0.62,
        hazeCoolColor: new THREE.Color(0x6f98c2),
        hazeWarmColor: new THREE.Color(0xe2d3bd),
        hazeDensity: 0.00058 + rng.range(-0.00008, 0.00010),
        sunShaftColor: new THREE.Color(0.98, 0.92, 0.78),
        sunShaftScale: 1.0,
        exposure: 0.89,
        dustIntensity: 0.9,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 1.0,
        waterShallowColor: new THREE.Color(0.036, 0.068, 0.068),
        waterMidColor: new THREE.Color(0.006, 0.042, 0.066),
        waterDeepColor: new THREE.Color(0.002, 0.014, 0.030),
        waterAeratedColor: new THREE.Color(0.058, 0.148, 0.175),
        waterWallLitColor: new THREE.Color(0.22, 0.18, 0.14),
        waterWallShadowColor: new THREE.Color(0.036, 0.040, 0.048),
        rapidBoost: rng.range(0.96, 1.24),
        riverWidthScale: rng.range(0.90, 1.05),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: rng.range(0.82, 1.02),
        rimHeightOffset: rng.range(4, 28),
        sideCanyonScale: rng.range(0.85, 1.15),
        meanderScale: rng.range(1.12, 1.38),
        dropCount: rng.int(6, 8),
        dropHeightScale: rng.range(0.92, 1.16),
        descentCurveBias: rng.range(-0.22, 0.22),
        trailWidthBias: rng.range(-0.14, 0.18),
        mesaStyle: 'mesa',
        flora: {
          grassDensity: 1.18,
          sageDensity: 0.95,
          agaveDensity: 1.05,
          cactusDensity: 0.88,
          willowDensity: 1.35,
          boulderDensity: 1.08,
        },
      };
      break;
    }

    case 'alpine_gorge': {
      // Swiss Lauterbrunnen / Dolomites — lush emerald meadows, pale limestone/granite spires, glacial-turquoise torrent
      const sunDir = jitterSunDir(new THREE.Vector3(0.46, 0.62, -0.63), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'morning',
        weatherId: 'partly_cloudy',
        displayName: 'ALPINE GORGE',
        timeLabel: 'ALPINE MORNING',
        weatherLabel: 'PARTLY CLOUDY',
        formations: jitterFormations(ALPINE_GORGE_FORMATIONS, rng, false),
        sunDir,
        sunLightColor: new THREE.Color(0xfff9ee),
        sunLightIntensity: 4.18 + rng.range(-0.15, 0.18),
        hemiSkyColor: new THREE.Color(0x78b8f8),
        hemiGroundColor: new THREE.Color(0x4b6a48),
        hemiIntensity: 0.46,
        skyZenith: new THREE.Color(0.07, 0.28, 0.68),
        skyMid: new THREE.Color(0.30, 0.60, 0.90),
        skyHorizCool: new THREE.Color(0.76, 0.87, 0.95),
        skyHorizWarm: new THREE.Color(0.92, 0.94, 0.92),
        sunGlowColor: new THREE.Color(1.00, 0.97, 0.90),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.24, 0.34, 0.24),
        cloudCoverage: rng.range(0.38, 0.68),
        cloudTint: new THREE.Color(0.98, 0.99, 1.0),
        cloudShadowStrength: 0.56,
        hazeCoolColor: new THREE.Color(0x7ca2c8),
        hazeWarmColor: new THREE.Color(0xcde0ec),
        hazeDensity: 0.00054 + rng.range(-0.00006, 0.00010),
        sunShaftColor: new THREE.Color(0.94, 0.97, 1.0),
        sunShaftScale: 0.95,
        exposure: 0.91,
        dustIntensity: 0.55,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 0.95,
        waterShallowColor: new THREE.Color(0.028, 0.135, 0.118),
        waterMidColor: new THREE.Color(0.006, 0.105, 0.116),
        waterDeepColor: new THREE.Color(0.002, 0.036, 0.056),
        waterAeratedColor: new THREE.Color(0.088, 0.265, 0.255),
        waterWallLitColor: new THREE.Color(0.14, 0.18, 0.14),
        waterWallShadowColor: new THREE.Color(0.022, 0.036, 0.044),
        rapidBoost: rng.range(1.16, 1.44),
        riverWidthScale: rng.range(1.18, 1.42),
        terrainProfile: 'alpine_gorge',
        isColdMountain: true,
        canyonWidthScale: rng.range(2.15, 2.55),
        rimHeightOffset: rng.range(-18, 22),
        sideCanyonScale: rng.range(1.35, 1.75),
        meanderScale: rng.range(0.85, 1.15),
        dropCount: rng.int(6, 8),
        dropHeightScale: rng.range(0.96, 1.18),
        descentCurveBias: rng.range(-0.20, 0.22),
        trailWidthBias: rng.range(-0.14, 0.16),
        mesaStyle: 'alpine_peak',
        flora: {
          grassDensity: 1.55,
          sageDensity: 0.0,
          agaveDensity: 0.0,
          cactusDensity: 0.0,
          willowDensity: 0.95,
          boulderDensity: 1.22,
        },
      };
      break;
    }

    case 'himalaya': {
      // Khumbu / Karakoram / Kali Gandaki — colossal dark gneiss & white snow tectonic gorge under deep cobalt sky
      const sunDir = jitterSunDir(new THREE.Vector3(-0.36, 0.64, -0.68), rng, false, true);
      theme = {
        seed: cleanSeed,
        biomeId,
        timeOfDayId: 'noon',
        weatherId: 'clear',
        displayName: 'HIMALAYAN PASS',
        timeLabel: 'HIGH-ALTITUDE SUN',
        weatherLabel: 'CLEAR SKIES',
        formations: jitterFormations(HIMALAYA_FORMATIONS, rng, false),
        sunDir,
        sunLightColor: new THREE.Color(0xf4f8ff),
        sunLightIntensity: 4.30 + rng.range(-0.15, 0.20),
        hemiSkyColor: new THREE.Color(0x6ea8f8),
        hemiGroundColor: new THREE.Color(0x6c7c94),
        hemiIntensity: 0.50,
        skyZenith: new THREE.Color(0.035, 0.13, 0.46),
        skyMid: new THREE.Color(0.18, 0.44, 0.82),
        skyHorizCool: new THREE.Color(0.72, 0.83, 0.94),
        skyHorizWarm: new THREE.Color(0.92, 0.94, 0.98),
        sunGlowColor: new THREE.Color(0.98, 0.99, 1.00),
        sunDiscScale: 1.05,
        groundBounceColor: new THREE.Color(0.38, 0.44, 0.52),
        cloudCoverage: rng.range(0.14, 0.48),
        cloudTint: new THREE.Color(0.96, 0.98, 1.0),
        cloudShadowStrength: 0.48,
        hazeCoolColor: new THREE.Color(0x769cc8),
        hazeWarmColor: new THREE.Color(0xd2e0f0),
        hazeDensity: 0.00044 + rng.range(-0.00006, 0.00008),
        sunShaftColor: new THREE.Color(0.90, 0.95, 1.0),
        sunShaftScale: 0.90,
        exposure: 0.88,
        dustIntensity: 0.45,
        rainIntensity: 0.0,
        snowIntensity: 0.24,
        windStrength: 1.55,
        waterShallowColor: new THREE.Color(0.048, 0.095, 0.125),
        waterMidColor: new THREE.Color(0.022, 0.068, 0.105),
        waterDeepColor: new THREE.Color(0.008, 0.024, 0.052),
        waterAeratedColor: new THREE.Color(0.165, 0.225, 0.275),
        waterWallLitColor: new THREE.Color(0.18, 0.20, 0.24),
        waterWallShadowColor: new THREE.Color(0.024, 0.034, 0.056),
        rapidBoost: rng.range(1.22, 1.52),
        riverWidthScale: rng.range(1.25, 1.55),
        terrainProfile: 'himalaya',
        isColdMountain: true,
        canyonWidthScale: rng.range(2.75, 3.35),
        rimHeightOffset: rng.range(-25, 35),
        sideCanyonScale: rng.range(1.45, 1.85),
        meanderScale: rng.range(0.75, 1.05),
        dropCount: rng.int(7, 9),
        dropHeightScale: rng.range(1.04, 1.24),
        descentCurveBias: rng.range(-0.22, 0.22),
        trailWidthBias: rng.range(-0.26, 0.04),
        mesaStyle: 'himalaya_massif',
        flora: {
          grassDensity: 0.34,
          sageDensity: 0.0,
          agaveDensity: 0.0,
          cactusDensity: 0.0,
          willowDensity: 0.0,
          boulderDensity: 1.48,
        },
      };
      break;
    }

    case 'kaibab':
    default: {
      const sunDir = jitterSunDir(new THREE.Vector3(0.56, 0.36, -0.74), rng, isCanonical, true);
      theme = {
        seed: cleanSeed,
        biomeId: 'kaibab',
        timeOfDayId: 'golden',
        weatherId: 'partly_cloudy',
        displayName: 'GRAND KAIBAB',
        timeLabel: 'GOLDEN HOUR',
        weatherLabel: 'PARTLY CLOUDY',
        formations: jitterFormations(KAIBAB_FORMATIONS, rng, isCanonical),
        sunDir,
        sunLightColor: new THREE.Color(0xffe7c6),
        sunLightIntensity: 4.10 + jRange(-0.18, 0.18, 0),
        hemiSkyColor: new THREE.Color(0x7caae6),
        hemiGroundColor: new THREE.Color(0xb0663b),
        hemiIntensity: 0.36,
        skyZenith: new THREE.Color(0.14, 0.32, 0.58),
        skyMid: new THREE.Color(0.39, 0.59, 0.80),
        skyHorizCool: new THREE.Color(0.76, 0.82, 0.88),
        skyHorizWarm: new THREE.Color(0.95, 0.81, 0.65),
        sunGlowColor: new THREE.Color(1.00, 0.89, 0.72),
        sunDiscScale: 1.0,
        groundBounceColor: new THREE.Color(0.55, 0.35, 0.21),
        cloudCoverage: isCanonical ? 0.56 : rng.range(0.28, 0.74),
        cloudTint: new THREE.Color(1.0, 0.98, 0.95),
        cloudShadowStrength: 0.62,
        hazeCoolColor: new THREE.Color(0x7c97b8),
        hazeWarmColor: new THREE.Color(0xe6c39b),
        hazeDensity: 0.00072 + jRange(-0.00010, 0.00012, 0),
        sunShaftColor: new THREE.Color(1.0, 0.78, 0.48),
        sunShaftScale: 1.0,
        exposure: 0.92,
        dustIntensity: 1.0,
        rainIntensity: 0.0,
        snowIntensity: 0.0,
        windStrength: 1.0,
        waterShallowColor: new THREE.Color(0.052, 0.058, 0.028),
        waterMidColor: new THREE.Color(0.010, 0.044, 0.040),
        waterDeepColor: new THREE.Color(0.0035, 0.014, 0.017),
        waterAeratedColor: new THREE.Color(0.055, 0.145, 0.132),
        waterWallLitColor: new THREE.Color(0.245, 0.128, 0.062),
        waterWallShadowColor: new THREE.Color(0.042, 0.028, 0.024),
        rapidBoost: isCanonical ? 1.0 : rng.range(0.86, 1.18),
        riverWidthScale: isCanonical ? 1.0 : rng.range(0.92, 1.08),
        terrainProfile: 'canyon',
        isColdMountain: false,
        canyonWidthScale: isCanonical ? 1.0 : rng.range(0.90, 1.14),
        rimHeightOffset: isCanonical ? 0 : rng.range(-14, 18),
        sideCanyonScale: isCanonical ? 1.0 : rng.range(0.88, 1.20),
        meanderScale: isCanonical ? 1.0 : rng.range(0.86, 1.18),
        dropCount: isCanonical ? 8 : rng.int(6, 9),
        dropHeightScale: isCanonical ? 1.0 : rng.range(0.92, 1.14),
        descentCurveBias: isCanonical ? 0 : rng.range(-0.20, 0.20),
        trailWidthBias: isCanonical ? 0 : rng.range(-0.15, 0.18),
        mesaStyle: 'temple',
        flora: {
          grassDensity: 1.0,
          sageDensity: 1.0,
          agaveDensity: 1.0,
          cactusDensity: 1.0,
          willowDensity: 1.0,
          boulderDensity: 1.0,
        },
      };
      break;
    }
  }

  // Apply explicit Time of Day override if requested (before weather so storms/dust tint any time of day realistically!)
  if (hasExplicitTime && custom?.timeOfDay && custom.timeOfDay !== 'auto') {
    const todRng = new SeededRandom(`${cleanSeed}-tod-${custom.timeOfDay}`);
    applyTimeOfDayOverride(theme, custom.timeOfDay, todRng, false);
  } else if (!isCanonical) {
    // Separate salted stream: must not shift the draws that feed layout or terrain. About 55% of seeds
    // keep the biome's signature time; the rest roll another one.
    const autoRng = new SeededRandom(`${cleanSeed}-tod-auto-v1`);
    const roll = autoRng.range(0, 1);
    const pick = autoRng.range(0, 1);
    if (roll >= 0.55) {
      const others = TIME_OF_DAY_IDS.filter((id) => id !== theme.timeOfDayId);
      const id = others[Math.min(others.length - 1, Math.floor(pick * others.length))];
      applyTimeOfDayOverride(theme, id, autoRng, false);
    }
  }

  // Resolve and apply Weather (explicit override or biome/seed-appropriate weather)
  const weatherRng = new SeededRandom(`${cleanSeed}-weather-v1`);
  const chosenWeather: WeatherId =
    hasExplicitWeather && custom?.weather && custom.weather !== 'auto'
      ? custom.weather
      : defaultWeatherForBiome(biomeId, weatherRng, isCanonical);

  // Only apply weather preset transform when user selected a weather OR non-default biome weather diverges from baseline
  if (hasExplicitWeather || !isCanonical) {
    applyWeatherPreset(theme, chosenWeather);
  }
  neutralizeCoolLight(theme);

  return theme;
}
