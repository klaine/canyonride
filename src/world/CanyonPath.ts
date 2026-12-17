import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';
import {
  CanyonTheme,
  CircuitArchetype,
  createCanyonTheme,
  ElevationProfileId,
  LinearArchetype,
  resolveCircuitArchetype,
  resolveLinearArchetype,
  Route,
  RunModifierId,
} from './CanyonTheme';
import { TrailRelief } from './TrailRelief';
import { BankZone, HallDef, planRun, RoofStyle, RoofZone, RunLayout, SurfaceId, TrailSection, TrestleDef } from './RunLayout';
import { bakeSafeLine } from './SafeLine';
import {
  buildCircuitPath,
  CircuitMonolithDef,
  JumpCrossingDef,
  PortalCutoutDef,
} from './CircuitBuilder';
import { BoostPadDef, computeStuntArcLength, evalStuntArchWeight, evalStuntFrame, StuntDef } from './StuntTrack';

export type { CircuitMonolithDef, JumpCrossingDef, PortalCutoutDef } from './CircuitBuilder';
export type { BoostPadDef, StuntDef, StuntKind } from './StuntTrack';

/** Shared cliff-toe dirt berm height (m) so terrain mesh, physics, and loose stones agree 1:1. */
export function evalInnerBerm(lat: number, hw: number, wallSide: -1 | 1): number {
  const toWall = (lat * wallSide) / Math.max(1, hw);
  if (toWall <= 0.72) return 0;
  const t = Math.min(1.25, (toWall - 0.72) / 0.28);
  return Math.pow(t, 1.6) * 0.32;
}

export type PathBranch = 'main' | 'alt';
export type BoundaryType = 'wall' | 'drop' | 'railing';
export type BridgeStyle = 'rope_suspension' | 'rock_arch';

export interface BridgeDef {
  id: number;
  branch: PathBranch;
  style: BridgeStyle;
  role: 'optional_fork' | 'main_merge' | 'mandatory_crossing';
  sStart: number;
  sEnd: number;
  fromSide: -1 | 1;
  toSide: -1 | 1;
  deckHalfWidth: number;
  /** Vertical midpoint offset: negative catenary sag for rope bridge, positive crown rise for rock arch */
  midVerticalOffset: number;
}

export interface ForkZoneDef {
  sWidenStart: number;
  sSplitDecision: number;
  sMergeEnd: number;
  /** Which side (+1 right, -1 left) the alt branch peels toward at the Y-fork. Default +1. */
  forkSide?: -1 | 1;
}

export interface KickerDef {
  id: number;
  branch: PathBranch;
  sStart: number;
  sEnd: number;
  length: number;
  height: number;
  dCenter: number;
  halfWidth: number;
}

export interface DropDef {
  id: number;
  branch: PathBranch;
  sLipStart: number;
  sLipEnd: number;
  sSlopeEnd: number;
  yUpper: number;
  yLower: number;
  dropHeight: number;
}

export interface EncounterDef {
  id: number;
  branch: PathBranch;
  type: 'target_gallery' | 'bandit_outpost';
  sCenter: number;
  hasAerialTarget: boolean;
  banditCount: number;
  barrelCount: number;
  targetCount: number;
  /** Exact spots for the roadside targets, when the section has somewhere particular for them. */
  targetSpots?: readonly { s: number; d: number }[];
  /** Exact spots for explosive TNT barrels (e.g. rigged in front of a destructible quarry barricade). */
  barrelSpots?: readonly { s: number; d: number }[];
}

export interface PathSample {
  s: number;
  trailPos: THREE.Vector3;
  tangent2D: THREE.Vector3;
  right2D: THREE.Vector3;
  riverCenter: THREE.Vector3;
  riverRight2D: THREE.Vector3;
  riverY: number;
  riverHalfWidth: number;
  ledgeY: number;
  halfWidth: number;
  slopeTan: number;
  curvature: number;
  /** -1 = left (west) canyon wall, 0 = gorge bridge span, +1 = right (east) canyon wall */
  wallSide: -1 | 0 | 1;
  leftBound: BoundaryType;
  rightBound: BoundaryType;
  onBridge: BridgeDef | null;
  bridgeU: number;
  /** Circuit metadata: canyon spine coordinate u, world wall side, vertical tier (0=low, 1=high), travel direction, arc scale. */
  canyonU?: number;
  canyonSide?: -1 | 0 | 1;
  tier?: 0 | 1;
  travelDir?: 1 | -1;
  arcScale?: number;
}

export interface DualWallRowSample {
  s: number;
  riverCenter: THREE.Vector3;
  riverRight2D: THREE.Vector3;
  riverY: number;
  riverHalfWidth: number;
  /** Left (-riverRight) canyon wall ledge center, elevation, halfWidth, and active trail blend (0..1) */
  leftPos: THREE.Vector3;
  leftY: number;
  leftHalfWidth: number;
  leftExtraOuterWidth: number;
  leftShelfWeight: number;
  /** Right (+riverRight) canyon wall ledge center, elevation, halfWidth, and active trail blend (0..1) */
  rightPos: THREE.Vector3;
  rightY: number;
  rightHalfWidth: number;
  rightExtraInnerWidth: number;
  rightShelfWeight: number;
  /** Optional Tier 1 (Upper Shelf) per wall for multi-level canyon circuits. */
  leftHighPos?: THREE.Vector3;
  leftHighY?: number;
  leftHighHalfWidth?: number;
  leftHighShelfWeight?: number;
  rightHighPos?: THREE.Vector3;
  rightHighY?: number;
  rightHighHalfWidth?: number;
  rightHighShelfWeight?: number;
  /** Reverse mapping from canyon row to circuit track s and travel direction (+1 downstream / -1 upstream). */
  leftTrackS?: number;
  rightTrackS?: number;
  leftHighTrackS?: number;
  rightHighTrackS?: number;
  leftDir?: 1 | -1;
  rightDir?: 1 | -1;
  leftHighDir?: 1 | -1;
  rightHighDir?: 1 | -1;
  /** Mesa Ring: maximum inward distance toward central mesa crown before clamping. */
  innerMaxDist?: number;
}

export interface SurfaceQuery {
  groundY: number;
  ledgeY: number;
  slopeTan: number;
  isOnLedge: boolean;
  isKicker: boolean;
  isDropLip: boolean;
  halfWidth: number;
  minLedgeD: number;
  maxLedgeD: number;
  /** Lateral half-width clearance (m) from minLedgeD / maxLedgeD to bike center at visual wall contact. */
  leftWallMargin: number;
  rightWallMargin: number;
  wallSide: -1 | 0 | 1;
  leftBound: BoundaryType;
  rightBound: BoundaryType;
  onBridgeStyle: BridgeStyle | null;
  /** Over a washed-out gap: dropping in is a crash, not a landing. */
  isPit: boolean;
  /** Airborne across an open multi-level chasm / step-up jump (forgivingGaps = false) or collapsed bridge gap. */
  isGapAir?: boolean;
  activeJump?: JumpCrossingDef | null;
}

/** A bend tight enough to call out to the rider. */
export interface TurnDef {
  sStart: number;
  sApex: number;
  dir: -1 | 1;
  radius: number;
}

/** Run length varies by seed; undulating climbs make longer rides (up to ~5.4 km) viable and varied. */
const MIN_RUN_LENGTH = 1800;
const MAX_RUN_LENGTH = 5400;
export const START_ELEVATION = 535;
export const FINISH_ELEVATION = 10;

interface ElevationWave {
  center: number;
  halfWidth: number;
  /** Positive winds back up over a canyon headland; negative dips into a side basin before climbing again. */
  height: number;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function smootherstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Stream beds sit this far below the trail, with ramps this long at both ends (m). */
export const FORD_DEPTH = 0.5;
const FORD_RAMP = 8;
/** Crest of the bank on a stream's downstream side, this far past its bed (m). */
export const FORD_BANK = 3;

/** A washed-out gap's end walls start this far outside its length and reach full depth this far inside (m). */
export const PIT_RIM = 0.2;
export const PIT_WALL = 1.3;

/** Share of the light each kind of roof keeps out. */
const ROOF_SHADE: Record<RoofStyle, number> = {
  tunnel: 0.95,
  cave: 1,
  gallery: 0.5,
  bore: 0.96,
  bore_gallery: 0.62,
  hall: 0.98,
  slot: 0.44,
};

/** Samples either side used to measure how sharply the trail bends (~metres). */
const CURVATURE_SPAN = 6;

/** Signed bend (1/m) at sample i; positive turns to the rider's right. */
function curvatureAt(points: readonly THREE.Vector3[], i: number): number {
  const a = points[Math.max(0, i - CURVATURE_SPAN)];
  const p = points[i];
  const b = points[Math.min(points.length - 1, i + CURVATURE_SPAN)];
  const ax = p.x - a.x;
  const az = p.z - a.z;
  const bx = b.x - p.x;
  const bz = b.z - p.z;
  const la = Math.hypot(ax, az) || 1;
  const lb = Math.hypot(bx, bz) || 1;
  const cross = (ax * bz - az * bx) / (la * lb);
  return Math.asin(Math.max(-1, Math.min(1, cross))) / ((la + lb) / 2);
}

/** Eases a cliff line's distance from the river, in place, wherever it would bend harder than `limits` allows. */
function relaxTightBends(
  dists: number[],
  toWorld: (dists: number[]) => THREE.Vector3[],
  limits: readonly number[]
): void {
  const REACH = 14;
  for (let pass = 0; pass < 40; pass++) {
    const points = toWorld(dists);
    const weight = new Float32Array(dists.length);
    let any = false;
    for (let i = CURVATURE_SPAN; i < dists.length - CURVATURE_SPAN; i++) {
      if (Math.abs(curvatureAt(points, i)) <= limits[i]) continue;
      any = true;
      for (let k = -REACH; k <= REACH; k++) {
        const j = i + k;
        if (j >= 0 && j < weight.length) weight[j] = Math.max(weight[j], 1 - Math.abs(k) / (REACH + 1));
      }
    }
    if (!any) return;
    const before = dists.slice();
    const at = (i: number) => before[Math.max(0, Math.min(before.length - 1, i))];
    for (let i = 0; i < dists.length; i++) {
      if (weight[i] === 0) continue;
      const eased = (at(i - 8) + at(i - 4) + at(i) + at(i + 4) + at(i + 8)) / 5;
      dists[i] = before[i] + (eased - before[i]) * weight[i];
    }
  }
}

export class CanyonPath {
  readonly seed: string;
  readonly theme: CanyonTheme;
  /** Rides up from the river to the rim instead of down. */
  readonly climbs: boolean;
  /** Closed multi-lap circuit run. */
  readonly isCircuit: boolean;
  /** Free-flight hang glider canyon descent. */
  readonly isGlider: boolean;
  /** Endless hot-lap session (loops indefinitely chasing best lap time & live ghost). */
  readonly infiniteLaps: boolean;
  readonly circuitArchetype: CircuitArchetype | null;
  readonly linearArchetype: LinearArchetype | null;
  readonly elevationProfile: ElevationProfileId;
  readonly runModifier: RunModifierId;
  /** Which canyon wall linear runs start on: -1 = Left (West) wall, +1 = Right (East) wall. */
  readonly startSide: -1 | 1;
  /** When false (default), multi-level gap/step-up jumps have no lower bailout bridge or bypass ramp. */
  readonly forgivingGaps: boolean;
  readonly totalLaps: number;
  /** Extent of dualWallRows (equals totalLength on linear runs; corridor or ring length on circuits). */
  readonly canyonLength: number;
  readonly isRingCanyon: boolean;
  readonly hasUpperTiers: boolean;
  readonly hasFork: boolean;
  readonly forkBridge: BridgeDef | null;
  readonly mesaCenter: THREE.Vector3 | null;
  readonly mesaCapY: number;
  readonly jumpCrossings: JumpCrossingDef[] = [];
  readonly stunts: StuntDef[] = [];
  readonly boostPads: BoostPadDef[] = [];
  readonly portals: PortalCutoutDef[] = [];
  readonly monoliths: CircuitMonolithDef[] = [];
  readonly mutatingBridgeId: number | null;
  readonly lap2RockfallS: number | null;
  /** Bridges whose decks have collapsed (on Circuit Lap 3 OR pre-collapsed on linear Bridges-Out/Abyss/Cataclysm runs). */
  readonly collapsedBridgeIds = new Set<number>();
  /** Destructible quarry barricades whose TNT barrels have been detonated during this run. */
  readonly breachedBarricades = new Set<number>();
  /** Macro up-and-down ridge/basin swells on linear runs so longer runs can climb back up and plunge again. */
  private readonly elevationWaves: ElevationWave[] = [];

  readonly rng: SeededRandom;
  readonly noise: SimplexNoise;
  /** Worn trail shape shared by the terrain mesh, bike physics & suspension. */
  relief!: TrailRelief;
  readonly totalLength: number;
  readonly sampleStep = 1.0;

  readonly samples: PathSample[] = [];
  readonly altSamples: PathSample[] = [];
  readonly dualWallRows: DualWallRowSample[] = [];
  private readonly downstreamRows: DualWallRowSample[] = [];
  private readonly downstreamStep = 4.0;
  /** Scenery past the finish. Up on the rim the canyon is wide, so it takes a longer bend to close off the view. */
  readonly downstreamLength: number;
  /** Scenery behind the start (m). */
  readonly upstreamLength: number;

  readonly bridges: BridgeDef[] = [];
  readonly forkZone: ForkZoneDef;
  readonly kickers: KickerDef[] = [];
  readonly drops: DropDef[] = [];
  readonly encounters: EncounterDef[] = [];
  readonly layout!: RunLayout;
  readonly turns: TurnDef[] = [];
  private safeLineTable: Float32Array | null = null;

  private readonly riverCache: { x: number; z: number; y: number; hw: number }[] = [];
  private readonly isCanonicalSeed: boolean;
  private readonly meanderAmp1: number = 0;
  private readonly meanderFreq1: number = 0.002;
  private readonly meanderPhase1: number = 0;
  private readonly meanderAmp2: number = 0;
  private readonly meanderFreq2: number = 0.004;
  private readonly meanderPhase2: number = 0;
  private readonly riverNoiseAmp: number = 0;
  private readonly riverNoiseFreq: number = 0.0008;
  private readonly riverNoiseOffset: number = 0;
  private readonly alcovePhaseL: number = 0;
  private readonly alcovePhaseR: number = 0;

  constructor(
    canyonSeed: string,
    theme?: CanyonTheme,
    route: Route = 'descent',
    circuitOpts?: {
      archetype?: CircuitArchetype | 'auto';
      linearArchetype?: LinearArchetype | 'auto';
      forgivingGaps?: boolean;
      infiniteLaps?: boolean;
    }
  ) {
    this.climbs = route === 'climb';
    this.isCircuit = route === 'circuit';
    this.isGlider = route === 'glider';
    this.infiniteLaps = this.isCircuit && Boolean(circuitOpts?.infiniteLaps ?? false);
    this.forgivingGaps = Boolean(circuitOpts?.forgivingGaps ?? false);
    this.totalLaps = this.isCircuit ? (this.infiniteLaps ? 0 : 3) : 1;
    this.theme = theme ?? createCanyonTheme(canyonSeed);

    if (this.isCircuit) {
      const archetype = resolveCircuitArchetype(canyonSeed, this.theme.biomeId, circuitOpts?.archetype);
      this.circuitArchetype = archetype;
      this.linearArchetype = null;
      this.elevationProfile = 'terraced';
      this.runModifier = 'none';
      this.startSide = -1;
      const seed = `${canyonSeed}-CIRCUIT-${archetype.toUpperCase()}`;
      this.seed = seed;
      this.rng = new SeededRandom(seed);
      this.noise = new SimplexNoise(`${seed}-path`);
      this.isCanonicalSeed = false;

      const built = buildCircuitPath(archetype, this.rng, this.noise, this.theme, this.forgivingGaps);
      this.totalLength = built.totalLength;
      this.canyonLength = built.canyonLength;
      this.isRingCanyon = built.isRingCanyon;
      this.hasUpperTiers = built.hasUpperTiers;
      this.hasFork = built.hasFork;
      this.forkBridge = built.forkBridge;
      this.mesaCenter = built.mesaCenter ?? null;
      this.mesaCapY = built.mesaCapY ?? 300;
      this.mutatingBridgeId = built.mutatingBridgeId;
      this.lap2RockfallS = built.lap2RockfallS;
      this.upstreamLength = built.isRingCanyon ? 0 : 420;
      this.downstreamLength = built.isRingCanyon ? 0 : 780;

      this.dualWallRows.push(...built.dualWallRows);
      this.samples.push(...built.samples);
      this.altSamples.push(...built.altSamples);
      this.bridges.push(...built.bridges);
      this.forkZone = built.forkZone;
      this.jumpCrossings.push(...built.jumpCrossings);
      this.portals.push(...built.portals);
      this.monoliths.push(...built.monoliths);
      this.layout = built.layout;
      this.kickers.push(...built.kickers);
      this.drops.push(...built.drops);
      this.encounters.push(...built.encounters);

      if (!this.isRingCanyon) {
        this.bakeDownstreamContinuation();
      }
      this.relief = this.createCircuitTrailRelief();
      this.findTurns();
      return;
    }

    this.circuitArchetype = null;
    this.isRingCanyon = false;
    this.hasUpperTiers = false;
    this.hasFork = true;
    this.mesaCenter = null;
    this.mesaCapY = 300;
    this.mutatingBridgeId = null;
    this.lap2RockfallS = null;
    this.upstreamLength = 420;
    this.downstreamLength = this.climbs ? 1620 : 940;
    // The way up is a different trail with its own layout, under the same sky & in the same rock
    const seed = this.climbs ? `${canyonSeed}-CLIMB` : canyonSeed;
    this.seed = seed;
    this.rng = new SeededRandom(seed);
    this.noise = new SimplexNoise(`${seed}-path`);
    this.isCanonicalSeed =
      seed.trim().toUpperCase() === 'KAIBAB-402' &&
      (!circuitOpts?.linearArchetype || circuitOpts.linearArchetype === 'auto');

    this.linearArchetype = this.isGlider
      ? null
      : resolveLinearArchetype(canyonSeed, this.theme.biomeId, this.climbs, circuitOpts?.linearArchetype);

    const lengthRng = new SeededRandom(`${seed}-length-v1`);
    this.totalLength = this.isCanonicalSeed
      ? 2400
      : Math.round(lengthRng.range(MIN_RUN_LENGTH, MAX_RUN_LENGTH) / 10) * 10;
    this.canyonLength = this.totalLength;

    const layoutRng = new SeededRandom(`${seed}-layout-v3-${this.linearArchetype ?? 'base'}`);

    // Seeded starting canyon wall: 50% of runs begin on the Right Wall (cliff on right, gorge on left)!
    this.startSide = this.isCanonicalSeed || this.isGlider ? -1 : layoutRng.chance(0.5) ? -1 : 1;

    // Seeded macro elevation profile & flavor modifier so every seed carves a distinct vertical & structural rhythm
    if (this.isCanonicalSeed || this.isGlider) {
      this.elevationProfile = 'terraced';
      this.runModifier = 'none';
    } else {
      const epRoll = layoutRng.next();
      if (this.linearArchetype === 'river_slalom') {
        this.elevationProfile = epRoll < 0.62 ? 'early_plunge' : epRoll < 0.86 ? 'rollercoaster' : 'terraced';
      } else if (this.linearArchetype === 'stunt_canyon' || this.linearArchetype === 'cataclysm') {
        this.elevationProfile = epRoll < 0.45 ? 'rollercoaster' : epRoll < 0.78 ? 'rim_hugger' : 'terraced';
      } else if (this.linearArchetype === 'abyss_crossings') {
        this.elevationProfile = epRoll < 0.50 ? 'rim_hugger' : epRoll < 0.78 ? 'terraced' : 'rollercoaster';
      } else {
        this.elevationProfile =
          epRoll < 0.30 ? 'terraced' : epRoll < 0.56 ? 'rim_hugger' : epRoll < 0.80 ? 'early_plunge' : 'rollercoaster';
      }

      const modRoll = layoutRng.next();
      if (modRoll < 0.42) {
        this.runModifier = 'none';
      } else if (this.linearArchetype === 'abyss_crossings' || this.linearArchetype === 'cataclysm') {
        this.runModifier = modRoll < 0.70 ? 'bridges_out' : modRoll < 0.86 ? 'mega_air' : 'high_speed';
      } else if (this.linearArchetype === 'stunt_canyon') {
        this.runModifier = modRoll < 0.72 ? 'mega_air' : modRoll < 0.88 ? 'high_speed' : 'bridges_out';
      } else if (this.linearArchetype === 'switchback_pass' || this.linearArchetype === 'underworld') {
        this.runModifier = modRoll < 0.70 ? 'tight_gorge' : modRoll < 0.86 ? 'high_speed' : 'bridges_out';
      } else {
        this.runModifier = modRoll < 0.62 ? 'high_speed' : modRoll < 0.80 ? 'mega_air' : 'tight_gorge';
      }
    }

    // Seed-varied river meander harmonics (amplified for switchback_pass & river_slalom, gentle for stunt_canyon)
    if (this.isCanonicalSeed) {
      this.meanderAmp1 = 142.0;
      this.meanderFreq1 = 0.0021;
      this.meanderPhase1 = 0.5;
      this.meanderAmp2 = 56.0;
      this.meanderFreq2 = 0.0049;
      this.meanderPhase2 = 2.1;
      this.riverNoiseAmp = 72.0;
      this.riverNoiseFreq = 0.0008;
      this.riverNoiseOffset = 12.3;
      this.alcovePhaseL = 0.8;
      this.alcovePhaseR = 2.4;
    } else {
      const sign1 = layoutRng.chance(0.5) ? 1 : -1;
      const sign2 = layoutRng.chance(0.5) ? 1 : -1;
      const archMeanderBoost =
        this.linearArchetype === 'switchback_pass'
          ? 1.24
          : this.linearArchetype === 'river_slalom'
            ? 1.15
            : this.linearArchetype === 'stunt_canyon'
              ? 0.88
              : 1.0;
      // Wide valleys (Alpine Gorge, Himalaya) sit up to ~450m from the river axis.
      // An offset curve at distance D folds into a self-intersecting cusp whenever |riverCurv| * D >= 1,
      // so scale meander frequency & curvature ceiling inversely with peak wall retreat D so inner bends never fold!
      const alcoveMax = 28.0 * (0.78 + 0.24 * this.theme.sideCanyonScale);
      const maxWallDist = 25.0 + 126.0 * this.theme.canyonWidthScale + alcoveMax + 36.0;
      const widthRatio = Math.max(1.0, maxWallDist / 205.0);
      const freqScale = 1.0 / Math.sqrt(widthRatio);
      this.meanderFreq1 =
        layoutRng.range(0.0016, 0.0028) * (this.linearArchetype === 'switchback_pass' ? 1.12 : 1.0) * freqScale;
      this.meanderFreq2 = layoutRng.range(0.0038, 0.0058) * freqScale;
      this.meanderPhase1 = layoutRng.range(0, Math.PI * 2);
      this.meanderPhase2 = layoutRng.range(0, Math.PI * 2);
      const rawA1 = layoutRng.range(108, 178) * this.theme.meanderScale * archMeanderBoost;
      const rawA2 = layoutRng.range(36, 76) * this.theme.meanderScale * archMeanderBoost;
      this.riverNoiseFreq = 0.0008 * freqScale;
      const rawNoise = layoutRng.range(54, 96) * Math.min(1.18, this.theme.meanderScale);
      const maxCurv =
        rawA1 * this.meanderFreq1 * this.meanderFreq1 +
        rawA2 * this.meanderFreq2 * this.meanderFreq2 +
        rawNoise * this.riverNoiseFreq * this.riverNoiseFreq * 8.0;
      const maxSlope = rawA1 * this.meanderFreq1 + rawA2 * this.meanderFreq2 + rawNoise * this.riverNoiseFreq * 2.2;
      const maxCurvBudget = Math.min(0.00215, 0.34 / maxWallDist);
      const safeScale = Math.min(1.0, maxCurvBudget / Math.max(1e-6, maxCurv), 0.70 / Math.max(1e-6, maxSlope));
      this.meanderAmp1 = rawA1 * safeScale * sign1;
      this.meanderAmp2 = rawA2 * safeScale * sign2;
      this.riverNoiseAmp = rawNoise * safeScale;
      this.riverNoiseOffset = layoutRng.range(4, 140);
      this.alcovePhaseL = layoutRng.range(0, Math.PI * 2);
      this.alcovePhaseR = layoutRng.range(0, Math.PI * 2);
    }

    // Seed-varied fork & mandatory crossing positions (generalized for BOTH Left-Wall and Right-Wall starts!)
    let sForkSplit: number;
    let sMainCross: number;
    let sMandCross: number;
    let br0Len: number;
    let br1Len: number;
    let br2Len: number;

    {
      br0Len = Math.round(layoutRng.range(78, 98));
      br1Len = Math.round(layoutRng.range(78, 98));
      br2Len = Math.round(layoutRng.range(78, 98));
      const scale = Math.max(0.74, Math.min(1.22, this.totalLength / 2300));
      // Vary whether the Y-fork arrives early (~380m) or deep mid-run (~920m) so run pacing diverges seed to seed
      const earlyFork = this.linearArchetype === 'abyss_crossings' || layoutRng.chance(0.45);
      sForkSplit = Math.round(
        (earlyFork ? layoutRng.range(360, 560) : layoutRng.range(620, 920)) * scale
      );
      const altSpan = Math.round(layoutRng.range(Math.max(270, br0Len + 185), 290 + 150 * scale));
      sMainCross = sForkSplit + altSpan;
      const mergeEndEst = sMainCross + br1Len + 28;
      const mandMin = mergeEndEst + 170;
      const mandMax = this.totalLength - 330 - br2Len;
      sMandCross = Math.round(layoutRng.range(mandMin, Math.max(mandMin + 12, Math.min(mandMax, mandMin + 420 * scale))));
    }

    const otherSide: -1 | 1 = this.startSide === -1 ? 1 : -1;
    this.forkZone = {
      sWidenStart: sForkSplit - 42,
      sSplitDecision: sForkSplit,
      sMergeEnd: sMainCross + br1Len + 28,
      // Peel toward the open gorge: +1 right when starting on Left Wall (-1), -1 left when starting on Right Wall (+1)!
      forkSide: otherSide,
    };

    const styleA: BridgeStyle = this.rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
    const styleB: BridgeStyle = styleA === 'rope_suspension' ? 'rock_arch' : 'rope_suspension';
    const styleC: BridgeStyle = this.rng.chance(0.55) ? 'rope_suspension' : 'rock_arch';
    const finalStyleC: BridgeStyle = styleB === styleC ? styleA : styleC;

    this.bridges.push(
      {
        id: 0,
        branch: 'alt',
        style: styleA,
        role: 'optional_fork',
        sStart: sForkSplit + 2,
        sEnd: sForkSplit + 2 + br0Len,
        fromSide: this.startSide,
        toSide: otherSide,
        deckHalfWidth: styleA === 'rope_suspension' ? 2.85 : 3.05,
        midVerticalOffset: styleA === 'rope_suspension' ? -2.35 : 2.75,
      },
      {
        id: 1,
        branch: 'main',
        style: styleB,
        role: 'main_merge',
        sStart: sMainCross,
        sEnd: sMainCross + br1Len,
        fromSide: this.startSide,
        toSide: otherSide,
        deckHalfWidth: styleB === 'rope_suspension' ? 2.95 : 3.15,
        midVerticalOffset: styleB === 'rope_suspension' ? -2.45 : 2.85,
      },
      {
        id: 2,
        branch: 'main',
        style: finalStyleC,
        role: 'mandatory_crossing',
        sStart: sMandCross,
        sEnd: sMandCross + br2Len,
        fromSide: otherSide,
        toSide: this.startSide,
        deckHalfWidth: finalStyleC === 'rope_suspension' ? 2.95 : 3.15,
        midVerticalOffset: finalStyleC === 'rope_suspension' ? -2.55 : 2.65,
      }
    );

    this.addLateCrossings(layoutRng, sMandCross + br2Len);
    this.forkBridge = this.bridges[0] ?? null;

    // Seed-varied undulating climbs & plunges on linear runs so longer tracks wind up and down again naturally!
    this.planElevationWaves(layoutRng);
    const waveGain = this.elevationWaves.reduce((sum, w) => sum + Math.max(0, w.height), 0);

    this.layout = planRun({
      rng: new SeededRandom(`${seed}-run-v5-${this.linearArchetype ?? 'base'}`),
      theme: this.theme,
      totalLength: this.totalLength,
      bridges: this.bridges,
      forkZone: this.forkZone,
      hasFork: this.hasFork,
      wallSideAt: (at) => this.mainWallSide(at) || this.startSide,
      climbs: this.climbs,
      archetype: this.linearArchetype ?? undefined,
      modifier: this.runModifier,
      forgivingGaps: this.forgivingGaps,
      extraDropBudget: Math.round(waveGain * 0.65),
    });

    // Pre-collapsed broken-bridge gap jumps on Bridges-Out / Abyss Crossings / Cataclysm / Stunt linear runs!
    if (!this.isCanonicalSeed && !this.isGlider) {
      const mainRopes = this.bridges.filter(
        (br) =>
          br.branch === 'main' &&
          br.style === 'rope_suspension' &&
          br.id !== this.layout.collapsingBridge?.id
      );
      const wantBrokenBridge =
        this.runModifier === 'bridges_out' ||
        ((this.linearArchetype === 'abyss_crossings' ||
          this.linearArchetype === 'cataclysm' ||
          this.linearArchetype === 'stunt_canyon') &&
          layoutRng.chance(0.55));
      if (wantBrokenBridge && mainRopes.length > 0) {
        const picked = layoutRng.pick(mainRopes);
        this.collapsedBridgeIds.add(picked.id);
        if (this.runModifier === 'bridges_out' && mainRopes.length > 1) {
          const second = mainRopes.find((r) => r.id !== picked.id);
          if (second) this.collapsedBridgeIds.add(second.id);
        }
      }
    }

    this.kickers.push(...this.layout.kickers);
    this.drops.push(...this.layout.drops);
    this.encounters.push(...this.layout.encounters);
    this.boostPads.push(...this.layout.boostPads);
    this.addForkAndBridgeFeatures();
    this.bakePathSamples();
    this.findTurns();
  }

  /** Bridges the main line crosses, in order. Each one swaps canyon walls. */
  private get mainCrossings(): BridgeDef[] {
    return this.bridges.filter((br) => br.branch === 'main');
  }

  /** Cliff wall side on the main line at s, or 0 on a bridge. */
  private mainWallSide(s: number): -1 | 0 | 1 {
    let side: -1 | 1 = this.startSide;
    for (const br of this.mainCrossings) {
      if (s < br.sStart) return side;
      if (s <= br.sEnd) return 0;
      side = br.toSide;
    }
    return side;
  }

  /** Long runs (or Abyss Crossings) cross the gorge and back once or twice more to keep both canyon walls active. */
  private addLateCrossings(rng: SeededRandom, after: number): void {
    let cursor = after;
    const otherSide: -1 | 1 = this.startSide === -1 ? 1 : -1;
    const maxPairs =
      this.linearArchetype === 'abyss_crossings'
        ? 2
        : this.totalLength >= 3800
          ? 2
          : 1;
    for (let pair = 0; pair < maxPairs; pair++) {
      const remainingPairs = maxPairs - pair;
      const room = this.totalLength - 300 - cursor;
      if (room < 720) return;
      const pairRoom = pair < maxPairs - 1 ? room / remainingPairs : room;
      const span = () => Math.round(rng.range(78, 98));
      const [lenA, lenB] = [span(), span()];
      const maxA = Math.max(240, pairRoom - 440 - lenA - lenB);
      const sA = Math.round(cursor + rng.range(220, Math.max(230, maxA)));
      const sB = Math.round(
        sA + lenA + rng.range(230, Math.max(240, cursor + pairRoom - lenB - (sA + lenA)))
      );
      if (sB + lenB > this.totalLength - 300) return;
      for (const [sStart, len, fromSide] of [[sA, lenA, this.startSide], [sB, lenB, otherSide]] as const) {
        const style: BridgeStyle = rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
        const rope = style === 'rope_suspension';
        this.bridges.push({
          id: this.bridges.length,
          branch: 'main',
          style,
          role: 'mandatory_crossing',
          sStart,
          sEnd: sStart + len,
          fromSide,
          toSide: fromSide === -1 ? 1 : -1,
          deckHalfWidth: rope ? 2.95 : 3.15,
          midVerticalOffset: rope ? -2.5 : 2.7,
        });
      }
      cursor = sB + lenB;
    }
  }

  /**
   * Plans 0–3 sweeping elevation swells on linear descent/climb runs so the trail can wind uphill over
   * canyon headlands and plunge back down again—keeping long (3–5.4 km) runs steep and vertically dramatic
   * while keeping peak climb gradients smooth and fast for the dirt bike.
   */
  private planElevationWaves(rng: SeededRandom): void {
    const L = this.totalLength;
    // Short climb runs already ascend steeply (~0.28 grade); reserve climb dip-waves for medium/long runs
    if (this.climbs && L < 2600) return;

    // Longer runs always get undulating climbs; rollercoaster profile adds extra pronounced canyon swells!
    const roller = this.elevationProfile === 'rollercoaster';
    const waveCount =
      L >= 4200
        ? rng.int(roller ? 3 : 2, roller ? 4 : 3)
        : L >= 3000
          ? roller
            ? 3
            : 2
          : L >= 2200
            ? this.isCanonicalSeed || roller || rng.chance(0.76)
              ? roller
                ? 2
                : 1
              : 0
            : roller || rng.chance(0.55)
              ? 1
              : 0;
    if (waveCount <= 0) return;

    const usableStart = 320;
    const usableEnd = L - 340;
    const span = usableEnd - usableStart;
    if (span < 480) return;

    const slotW = span / waveCount;
    const avgDescentSlope = (START_ELEVATION - FINISH_ELEVATION) / Math.max(1800, L);
    for (let i = 0; i < waveCount; i++) {
      const slotCenter = usableStart + (i + 0.5) * slotW;
      const jitter = Math.min(95, slotW * 0.14);
      const center = this.isCanonicalSeed ? slotCenter : slotCenter + rng.range(-jitter, jitter);
      const halfWidth = this.isCanonicalSeed
        ? 320
        : Math.min(slotW * 0.46, roller ? rng.range(240, 340) : rng.range(300, 420));
      // Raised-cosine peak derivative is |h| * (pi / 2) / halfWidth; cap so net uphill grade stays fast & rideable!
      const maxWaveSlope = this.climbs
        ? roller
          ? 0.145
          : 0.115
        : Math.min(roller ? 0.28 : 0.24, (roller ? 0.215 : 0.175) + avgDescentSlope * 0.45);
      const maxH = (halfWidth * maxWaveSlope) / (Math.PI * 0.5);
      const minH = Math.min(maxH * 0.72, this.climbs ? 26 : roller ? 42 : 34);
      const rawH = this.isCanonicalSeed ? Math.min(44, maxH) : rng.range(minH, maxH);
      // On climb runs, waves dip down into a side gorge and then ramp back up toward the rim;
      // on descent runs, waves climb back up over a headland and plunge down again!
      const height = this.climbs ? -rawH : rawH;
      this.elevationWaves.push({ center, halfWidth, height });
    }
  }

  /** Wraps s modulo totalLength for circuits, or clamps to [0, totalLength] for linear runs. */
  wrapS(s: number): number {
    if (!this.isCircuit) return Math.max(0, Math.min(this.totalLength, s));
    const L = this.totalLength;
    const m = s % L;
    return m < 0 ? m + L : m;
  }

  /** Advances s by delta with circuit wrap-around or linear clamping. */
  advanceS(s: number, delta: number): number {
    return this.wrapS(s + delta);
  }

  /** Signed shortest arc-length delta from refS to targetS (wraps around lap seam on circuits). */
  wrapDelta(targetS: number, refS: number): number {
    if (!this.isCircuit) return targetS - refS;
    const L = this.totalLength;
    let d = ((targetS - refS) % L + L) % L;
    if (d > L * 0.5) d -= L;
    return d;
  }

  /** Records bends under ~70 m radius on the main line, for signs & pace notes. */
  private findTurns(): void {
    const TIGHT = 1 / 70;
    const { samples } = this;
    const startIdx = this.isCircuit ? 4 : 40;
    const endIdx = this.isCircuit ? samples.length - 4 : samples.length - 80;
    for (let i = startIdx; i < endIdx; i++) {
      const k = Math.abs(samples[i].curvature);
      if (k < TIGHT || samples[i].onBridge) continue;
      const dir = samples[i].curvature > 0 ? 1 : -1;
      const start = i;
      let apex = i;
      while (i < endIdx && Math.abs(samples[i].curvature) >= TIGHT * 0.8 && samples[i].curvature * dir > 0) {
        if (Math.abs(samples[i].curvature) > Math.abs(samples[apex].curvature)) apex = i;
        i++;
      }
      this.turns.push({ sStart: samples[start].s, sApex: samples[apex].s, dir, radius: 1 / Math.abs(samples[apex].curvature) });
    }
  }

  surfaceAt(s: number, branch: PathBranch): SurfaceId {
    if (branch !== 'main') return 'dirt';
    const ws = this.wrapS(s);
    for (const z of this.layout.surfaces) if (ws >= z.sStart && ws <= z.sEnd) return z.surface;
    return 'dirt';
  }

  /** Active roof zone (tunnel, cave, gallery, or bore tunnel) at s on the given branch, or null. */
  roofAt(s: number, branch: PathBranch = 'main'): RoofZone | null {
    const ws = this.wrapS(s);
    for (const t of this.layout.tunnels) {
      if ((t.branch ?? 'main') !== branch) continue;
      if (ws >= t.sStart && ws <= t.sEnd) return t;
    }
    return null;
  }

  /** 0..1 how much of the sky is shut out at s on the given branch. */
  tunnelCover(s: number, branch: PathBranch = 'main'): number {
    const ws = this.wrapS(s);
    let cover = 0;
    for (const t of this.layout.tunnels) {
      if ((t.branch ?? 'main') !== branch) continue;
      const inside = smoothstep(t.sStart - 2, t.sStart + 12, ws) * (1 - smoothstep(t.sEnd - 12, t.sEnd + 2, ws));
      cover = Math.max(cover, inside * ROOF_SHADE[t.style]);
    }
    return cover;
  }

  /** Active colossal Moria mountain hall at s on the main line, or null. */
  hallAt(s: number): HallDef | null {
    const ws = this.wrapS(s);
    for (const h of this.layout.halls) {
      if (ws >= h.sStart && ws <= h.sEnd) return h;
    }
    return null;
  }

  /**
   * Extra cliffside mountain retreat (m) carved out behind a colossal Moria mountain hall so the outer
   * cliff-side colonnade, upper arched galleries & sentinel monoliths sit in real unobstructed 3D cavern space.
   */
  hallCarveWidth(s: number): number {
    const ws = this.wrapS(s);
    for (const h of this.layout.halls) {
      if (ws <= h.sStart + 1 || ws >= h.sEnd - 1) continue;
      const enter = smoothstep(h.sStart + 2, h.sStart + 18, ws);
      const exit = 1 - smoothstep(h.sEnd - 18, h.sEnd - 2, ws);
      return Math.max(0, h.cavernHalfWidth - 6.0) * enter * exit;
    }
    return 0;
  }

  /**
   * Subterranean chasm terrain drop (m) carved beneath Chamber II (The Great Chasm Bridge) of a Moria hall
   * so the narrow stone viaduct soars over a genuine 26m deep dark underground abyss on both sides.
   */
  hallChasmDrop(s: number, _d: number): number {
    const ws = this.wrapS(s);
    for (const h of this.layout.halls) {
      if (ws <= h.chasmStart - 4 || ws >= h.chasmEnd + 4) continue;
      const enter = smoothstep(h.chasmStart - 4, h.chasmStart + 8, ws);
      const exit = 1 - smoothstep(h.chasmEnd - 8, h.chasmEnd + 4, ws);
      return 26.0 * enter * exit;
    }
    return 0;
  }

  /** Active 3D stunt structure (Death Loop or Corkscrew) covering s on the given branch, or null. */
  stuntAt(s: number, branch: PathBranch = 'main'): StuntDef | null {
    const ws = this.wrapS(s);
    for (const st of this.stunts) {
      if (st.branch !== branch) continue;
      if (ws >= st.sStart && ws <= st.sEnd) return st;
    }
    return null;
  }

  /** Active speed-boost strip (rail boost or geothermal jet bed) at (s, d) on the given branch, or null. */
  boostPadAt(s: number, d: number, branch: PathBranch = 'main'): BoostPadDef | null {
    const ws = this.wrapS(s);
    for (const bp of this.boostPads) {
      if (bp.branch !== branch) continue;
      if (ws >= bp.sStart && ws <= bp.sEnd && Math.abs(d - bp.dCenter) <= bp.halfWidth) return bp;
    }
    return null;
  }

  /**
   * Deep perpendicular tributary ravine carved cleanly through the trail shelf beneath a linear open-air
   * `side_chasm` or `step_up` jump crossing, so jumping looks down into a genuine 26m deep canyon chasm!
   */
  linearJumpChasmDrop(s: number): number {
    if (this.isCircuit || this.jumpCrossings.length === 0) return 0;
    const ws = this.wrapS(s);
    let drop = 0;
    for (const jc of this.jumpCrossings) {
      if (jc.branch !== 'main') continue;
      if (ws <= jc.sTakeoff - 0.5 || ws >= jc.sLand + 0.5) continue;
      const enter = smoothstep(jc.sTakeoff - 0.2, jc.sTakeoff + 2.8, ws);
      const exit = 1 - smoothstep(jc.sLand - 2.8, jc.sLand + 0.2, ws);
      const depth = jc.kind === 'step_up' ? 16.0 : 26.0;
      drop = Math.max(drop, depth * enter * exit);
    }
    return drop;
  }

  /** Active trestle viaduct at s on the main line, or null. */
  trestleAt(s: number): TrestleDef | null {
    const ws = this.wrapS(s);
    for (const tr of this.layout.trestles) {
      if (ws >= tr.sStart && ws <= tr.sEnd) return tr;
    }
    return null;
  }

  /**
   * Extra terrain shelf drop (m) carved beneath a cantilevered timber mining trestle so the cliff rock falls
   * cleanly away beneath the outer plank deck while the bike rides level on the timber structure above.
   */
  trestleUndercut(s: number, d: number): number {
    const ws = this.wrapS(s);
    for (const tr of this.layout.trestles) {
      if (ws <= tr.sStart - 2 || ws >= tr.sEnd + 2) continue;
      const along = smoothstep(tr.sStart - 2, tr.sStart + 5, ws) * (1 - smoothstep(tr.sEnd - 5, tr.sEnd + 2, ws));
      if (along <= 0.001) continue;
      // Leave a solid inner rock shelf right along the cliff toe, and drop the outer 75% away beneath the stilts
      const ps = this.samplePath(ws, 'main');
      const fromWall = (ps.halfWidth - d * tr.railSide) / Math.max(1, ps.halfWidth * 2);
      const outer = smoothstep(0.18, 0.45, fromWall);
      return 4.2 * along * outer;
    }
    return 0;
  }

  /** Height (m) of a bank at `t`: 0 at its inner foot, 1 against the cliff. */
  private bankProfile(bank: BankZone, s: number, t: number): number {
    const ends = smoothstep(bank.sStart, bank.sStart + 14, s) * (1 - smoothstep(bank.sEnd - 12, bank.sEnd, s));
    return bank.height * ends * Math.pow(Math.max(0, Math.min(1.25, t)), 1.5);
  }

  /**
   * Built-up or worn-down trail at (s, d) on the main line (m, added to the bare ledge): banked walls rising
   * toward the cliff (or both walls inside a Serpent Slot canyon), and level stream beds.
   */
  trailShape(s: number, d: number): number {
    const ws = this.wrapS(s);
    let shape = 0;
    for (const bank of this.layout.banks) {
      if (ws <= bank.sStart || ws >= bank.sEnd) continue;
      const ps = this.samplePath(ws, 'main');
      if (bank.side === 'both') {
        const tLeft = 1 - (ps.halfWidth + d) / bank.width;
        const tRight = 1 - (ps.halfWidth - d) / bank.width;
        shape += this.bankProfile(bank, ws, tLeft) + this.bankProfile(bank, ws, tRight);
      } else {
        const bankSide = ps.wallSide !== 0 ? ps.wallSide : ps.curvature >= 0 ? -1 : 1;
        shape += this.bankProfile(bank, ws, 1 - (ps.halfWidth - d * bankSide) / bank.width);
      }
    }
    for (const ford of this.layout.fords) {
      // Uneven banks, so the water's edge wanders
      const out = Math.abs(ws - ford.s) - ford.halfLength + 1.3 * this.noise.noise2D(d * 0.42, ws > ford.s ? 3.7 : 8.2);
      if (out >= FORD_RAMP) continue;
      const level = 1 - smoothstep(0, FORD_RAMP, out);
      const midY = this.samplePath(ford.s, 'main').ledgeY;
      shape += (midY - FORD_DEPTH - this.samplePath(ws, 'main').ledgeY) * level;
      const lower = this.climbs ? -1 : 1;
      if ((ws - ford.s) * lower > 0) {
        // The trail falls away on one side, so a bank of washed-up gravel holds the water in there
        const bankS = ford.s + lower * (ford.halfLength + FORD_BANK);
        const height = 0.3 * (midY - this.samplePath(bankS, 'main').ledgeY) + 0.22;
        shape += Math.max(0.25, height) * Math.exp(-(((out - FORD_BANK) / 1.8) ** 2));
      }
    }
    return shape;
  }

  /** Which way & how steeply (rise per metre toward +d) the trail leans sideways at (s, d). */
  crossSlope(s: number, d: number): number {
    if (!this.layout.banks.some((b) => s > b.sStart && s < b.sEnd)) return 0;
    return (this.trailShape(s, d + 0.3) - this.trailShape(s, d - 0.3)) / 0.6;
  }

  /** Surface look at s, fading in and out: +1 deep sand, 0 hardpack, -1 bare slickrock. */
  surfaceBlend(s: number, branch: PathBranch): number {
    if (branch !== 'main') return 0;
    let blend = 0;
    for (const z of this.layout.surfaces) {
      const w = smoothstep(z.sStart - 3, z.sStart + 4, s) * (1 - smoothstep(z.sEnd - 4, z.sEnd + 3, s));
      blend += z.surface === 'sand' ? w : z.surface === 'slickrock' ? -w : 0;
    }
    return Math.max(-1, Math.min(1, blend));
  }

  sectionAt(s: number): TrailSection | null {
    return this.layout.sections.find((sec) => s >= sec.sStart && s <= sec.sEnd) ?? null;
  }

  /** Where to ride (m from centre) to miss every hazard on the main line. */
  safeLine(s: number): number {
    this.safeLineTable ??= bakeSafeLine(this.totalLength, (at) => this.samplePath(at, 'main'), this.layout.hazards);
    const table = this.safeLineTable;
    const at = Math.max(0, Math.min(table.length - 1.001, s));
    const i = Math.floor(at);
    return table[i] + (table[i + 1] - table[i]) * (at - i);
  }

  /** The nearest spot past s where something can stand without being in, or hiding, a hazard. */
  clearOfHazards(s: number, branch: PathBranch): number {
    if (branch !== 'main') return s;
    for (const h of [...this.layout.hazards].sort((a, b) => a.s - b.s)) {
      const reach = h.length / 2 + 3;
      if (Math.abs(s - h.s) < reach) s = h.s + reach;
    }
    return s;
  }

  /** How far (m) the ledge has fallen away at (s, d): 0 on solid trail. */
  pitDepth(s: number, d: number): number {
    let depth = 0;
    for (const h of this.layout.hazards) {
      if (h.kind !== 'washout') continue;
      if (Math.abs(s - h.s) > h.length / 2 + 1) continue;
      // Crumbled, uneven rim. It only ever eats into the gap, never into the strip left to ride on.
      const ragged = (x: number, seed: number) => 0.35 * (1 + this.noise.noise2D(x, h.id * 7.3 + seed));
      const along = h.length / 2 - Math.abs(s - h.s) - ragged(d * 0.55, s > h.s ? 2.1 : 5.4);
      const across = h.halfSpan - Math.abs(d - h.d) - ragged(s * 0.45, 9.2);
      // The slump falls away more steeply toward the gorge
      const slump = 0.7 + 0.1 * Math.max(0, across);
      depth = Math.max(depth, h.height * slump * smoothstep(-PIT_RIM, PIT_WALL, along) * smoothstep(-0.25, 0.75, across));
    }
    return depth;
  }

  /** Features that belong to the fork & bridges rather than to a trail section. */
  private addForkAndBridgeFeatures(): void {
    const br0 = this.bridges[0];
    const br1 = this.bridges[1];
    const altMidS = (br0.sEnd + br1.sStart) * 0.5;
    const add = (branch: PathBranch, sCenter: number, banditCount: number, barrelCount: number, targetCount: number) =>
      this.encounters.push({
        id: this.encounters.length,
        branch,
        type: 'target_gallery',
        sCenter,
        hasAerialTarget: true,
        banditCount,
        barrelCount,
        targetCount,
      });

    // The fork's high line: one big kicker and well-stocked target galleries
    this.kickers.push({
      id: this.kickers.length,
      branch: 'alt',
      sStart: altMidS - 18,
      sEnd: altMidS - 8,
      length: 10.0,
      height: 2.8,
      dCenter: 0,
      halfWidth: 4.1,
    });
    for (const s of [br0.sEnd + 36, altMidS + 14, br1.sStart - 34]) add('alt', s, 1, 1, 2);
    // One aerial bullseye over each bridge, leaving the deck clear
    for (const br of this.bridges) add(br.branch, (br.sStart + br.sEnd) * 0.5, 0, 0, 0);
    this.encounters.sort((x, y) => x.sCenter - y.sCenter);
  }

  private computeRiverPoint(s: number): { x: number; z: number; y: number; hw: number } {
    const x =
      Math.sin(s * this.meanderFreq1 + this.meanderPhase1) * this.meanderAmp1 +
      Math.sin(s * this.meanderFreq2 + this.meanderPhase2) * this.meanderAmp2 +
      this.noise.noise2D(s * this.riverNoiseFreq, this.riverNoiseOffset) * this.riverNoiseAmp;
    const z = -s * 0.90;
    // The river always runs downhill, so on the way up the rider follows it upstream
    const along = s / this.totalLength;
    const y = 17.5 - (this.climbs ? 1 - along : along) * 9.0;
    // Slight river channel bottleneck in gorge bridge narrows creates fast whitewater rapids beneath bridges
    let pinch = 0;
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      pinch = Math.max(pinch, Math.exp(-Math.pow((s - mid) / 54.0, 2)));
    }
    const baseHW =
      (21.0 + Math.sin(s * 0.007 + this.meanderPhase1) * 4.8 + this.noise.noise2D(s * 0.004, 4.1) * 4.2) *
      this.theme.riverWidthScale;
    const hw = Math.max(14.5, Math.min(25.5, baseHW * (1.0 - pinch * 0.24)));
    return { x, z, y, hw };
  }

  private computeMainLedgeY(s: number): number {
    const totalDrops = this.drops.reduce((acc, d) => acc + d.dropHeight, 0);
    const totalStepRises = this.layout.linearJumps.reduce((acc, j) => acc + Math.max(0, j.stepRise), 0);
    const totalVertical = START_ELEVATION - FINISH_ELEVATION;
    const slopeDescent = Math.max(220, totalVertical - totalDrops + totalStepRises);

    const u = Math.max(0, Math.min(1, (s - 25) / (this.totalLength - 115)));
    const smoothU = u * 0.88 + u * u * (3 - 2 * u) * 0.12;
    const biasExp = Math.pow(2.0, -this.theme.descentCurveBias);
    const valleyFlare = 1.0 - Math.pow(1.0 - u, 1.28);
    let easeU = smoothU * 0.46 + Math.pow(u, biasExp) * 0.30 + valleyFlare * 0.24;

    // 4 macro elevation profiles so two seeds never share the exact same rim-to-river curve!
    if (this.elevationProfile === 'rim_hugger') {
      // Stays high on dramatic rim overlooks for the first ~55% of the run, then plunges steeply in the back half
      easeU = easeU * 0.25 + Math.pow(u, 1.82) * 0.75;
    } else if (this.elevationProfile === 'early_plunge') {
      // Drops rapidly into the lower gorge early, spending the middle racing right above foaming rapids!
      easeU = easeU * 0.25 + (1.0 - Math.pow(1.0 - u, 2.05)) * 0.75;
    } else if (this.elevationProfile === 'rollercoaster') {
      easeU = easeU * 0.65 + u * 0.35;
    }

    // Going up, every ledge dropped off along the way has to be climbed again (while step-ups help lift you!)
    let climbU = u * 0.6 + Math.pow(u, 1.4) * 0.25 + u * u * (3 - 2 * u) * 0.15;
    if (this.elevationProfile === 'early_plunge') {
      // Stays low along the roaring river floor for longer before a dramatic final climb to the rim!
      climbU = climbU * 0.35 + Math.pow(u, 1.85) * 0.65;
    } else if (this.elevationProfile === 'rim_hugger') {
      // Climbs fast out of the river gorge early, then races along high cliff overlooks
      climbU = climbU * 0.35 + (1.0 - Math.pow(1.0 - u, 1.85)) * 0.65;
    }
    const climbTotal = Math.max(220, totalVertical + totalDrops - totalStepRises);
    let y = this.climbs
      ? FINISH_ELEVATION + climbU * climbTotal
      : START_ELEVATION - easeU * slopeDescent;

    for (const dr of this.drops) {
      if (s > dr.sLipStart) {
        const t = Math.min(1, (s - dr.sLipStart) / 4.2);
        const ss = t * t * (3 - 2 * t);
        y -= dr.dropHeight * ss;
      }
      if (s > dr.sLipStart + 2.0 && s < dr.sSlopeEnd) {
        const lt = (s - (dr.sLipStart + 2.0)) / (dr.sSlopeEnd - (dr.sLipStart + 2.0));
        y -= Math.sin(lt * Math.PI) * 1.1;
      }
    }

    // Vertical step-up rises for linear `step_up` open-air jumps!
    for (const lj of this.layout.linearJumps) {
      if (lj.stepRise > 0 && s > lj.sTakeoff + 1.5) {
        const t = smoothstep(lj.sTakeoff + 1.5, lj.sLand - 1.5, s);
        y += lj.stepRise * t;
      }
    }

    const undulateEnd = this.totalLength - 100;
    if (s > 45 && s < undulateEnd) {
      let bridgeFlatten = 1.0;
      for (const br of this.bridges) {
        if (s > br.sStart - 16 && s < br.sEnd + 16) {
          const d = Math.min(Math.abs(s - br.sStart), Math.abs(s - br.sEnd));
          bridgeFlatten = Math.min(bridgeFlatten, s >= br.sStart && s <= br.sEnd ? 0.15 : Math.min(1, d / 16));
        }
      }
      const undMask = Math.min(1, (s - 45) / 60) * Math.min(1, (undulateEnd - s) / 80) * bridgeFlatten;
      y += this.noise.noise2D(s * 0.011, 33.7) * 2.1 * undMask;
    }

    // Macro up-and-down canyon ridge/basin swells so non-circuit tracks can climb back up and plunge again
    if (this.elevationWaves.length > 0 && s > 60 && s < this.totalLength - 90) {
      const endFade = smoothstep(60, 145, s) * (1 - smoothstep(this.totalLength - 185, this.totalLength - 90, s));
      let waveY = 0;
      for (const w of this.elevationWaves) {
        const dx = Math.abs(s - w.center);
        if (dx >= w.halfWidth) continue;
        const c = 0.5 * (1 + Math.cos((Math.PI * dx) / w.halfWidth));
        waveY += w.height * c;
      }
      y += waveY * endFade;
    }

    // Keep the trail safely above the river everywhere except the final finish descent ramp, and below the rim
    const riverY = this.computeRiverPoint(s).y;
    const finishRamp = this.climbs ? 1 : 1 - smoothstep(this.totalLength - 165, this.totalLength - 35, s);
    const minY = Math.max(FINISH_ELEVATION, riverY + 9.5 * finishRamp);
    const maxY = START_ELEVATION + 32;
    return Math.max(minY, Math.min(maxY, y));
  }

  private bridgeVerticalCurve(br: BridgeDef, u: number): number {
    if (br.style === 'rope_suspension') {
      // Smooth catenary sag that levels flush through both cliff abutments so planks never dip below rock lips
      return br.midVerticalOffset * Math.pow(Math.sin(Math.PI * u), 2.75);
    }
    // Natural sandstone arch crown rise (smooth sin^1.15 arch profile)
    return br.midVerticalOffset * Math.pow(Math.sin(Math.PI * u), 1.15);
  }

  /**
   * Computes lateral offset distance from river centerline to canyon wall shelf at `s`.
   * Pulls both walls inward smoothly at bridge headlands to form dramatic narrow gorge crossings,
   * while guaranteeing low-elevation riverside trails & the finish camp always sit strictly BESIDE
   * the river shoreline with a wide natural sandbar bank (never overhanging above the water!).
   */
  private computeWallDistanceFromRiver(
    s: number,
    elevY: number,
    side: -1 | 1,
    riverHW: number,
    riverY: number,
    shelfHW: number,
    retreatElevY: number = elevY
  ): number {
    // `retreatElevY` is a drop-smoothed elevation reference so canyon width never jerks sideways right at a
    // strata drop lip; the riverbank safety clearance below still uses the TRUE shelf elevation `elevY`.
    const elevNorm = Math.max(0, Math.min(1, (retreatElevY - FINISH_ELEVATION) / (START_ELEVATION - FINISH_ELEVATION)));
    const baseRetreat = 25.0 + Math.pow(elevNorm, 0.86) * (126.0 * this.theme.canyonWidthScale);
    const seedPhase = side < 0 ? 77.4 : 141.9;
    const alcovePhase = side < 0 ? this.alcovePhaseL : this.alcovePhaseR;
    const alcoveAmp = 0.78 + 0.24 * this.theme.sideCanyonScale;
    const alcoveWave =
      (this.noise.noise2D(s * 0.0045, seedPhase) * 18.0 + Math.sin(s * 0.014 + alcovePhase) * 10.0) *
      alcoveAmp *
      Math.min(1, elevNorm * 2.2);

    let dist = baseRetreat + alcoveWave;

    // Dramatic rock headland narrows around each bridge crossing (keeps bridge spans realistic even in wide mountain valleys!)
    const narrowsScale = Math.min(1.14, 0.86 + 0.14 * this.theme.canyonWidthScale);
    const pinchStrength = this.theme.canyonWidthScale > 1.6 ? 0.96 : 0.88;
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      const halfSpan = (br.sEnd - br.sStart) * 0.5;
      const dMid = Math.abs(s - mid);
      const pinch = Math.exp(-Math.pow(dMid / (halfSpan + (this.theme.canyonWidthScale > 1.6 ? 48.0 : 24.0)), 2.0));
      const narrowsTarget = (28.5 + elevNorm * 5.2) * narrowsScale;
      dist = dist * (1.0 - pinch * pinchStrength) + narrowsTarget * (pinch * pinchStrength);
    }

    // As the shelf descends near river elevation (<60m above water), guarantee a wide natural sloping riverbank
    // between the river shoreline (riverHW) and the outer edge of the trail (dist - shelfHW) so the path runs
    // cleanly NEXT to the river rather than overhanging above it!
    const lowRiverProximity = 1.0 - smoothstep(10.0, 62.0, elevY - riverY);
    const minBankClearance = 3.2 + lowRiverProximity * 7.8;
    const minSafeDist = riverHW + shelfHW + minBankClearance;

    // Corner zones swing the whole ledge out from the river and back
    let swing = 0;
    for (const c of this.layout.corners) {
      // Step back from the river gradually, so there is room to swing both ways without a sharp kink at either end
      swing += c.amp * smootherstep(c.sStart - 85, c.sStart + 10, s) * (1 - smootherstep(c.sEnd - 10, c.sEnd + 85, s));
      if (s <= c.sStart || s >= c.sEnd) continue;
      const ease = smoothstep(c.sStart, c.sStart + 26, s) * (1 - smoothstep(c.sEnd - 26, c.sEnd, s));
      swing += c.amp * c.sign * Math.sin(((s - c.sStart) * Math.PI * 2) / c.period) * ease;
    }

    return Math.max(24.0, minSafeDist, dist) + swing;
  }

  private bakePathSamples(): void {
    const count = Math.floor(this.totalLength / this.sampleStep) + 1;

    const riverPt = (s: number) => {
      if (s >= 0 && s <= this.totalLength && Number.isInteger(s)) {
        const idx = Math.round(s);
        if (this.riverCache[idx]) return this.riverCache[idx];
      }
      return this.computeRiverPoint(s);
    };

    for (let i = 0; i < count; i++) {
      this.riverCache.push(this.computeRiverPoint(i * this.sampleStep));
    }

    const br0 = this.bridges[0]; // alt: startSide -> otherSide (optional fork)
    const br1 = this.bridges[1]; // main: startSide -> otherSide (merge)

    // Where each wall has a rideable ledge: startSide from the start, otherSide from the fork bridge's landing!
    const toTheEnd = this.totalLength + 1000;
    const leftShelves: [number, number][] = this.startSide === -1 ? [[-100, br1.sStart]] : [[br0.sEnd, toTheEnd]];
    const rightShelves: [number, number][] = this.startSide === 1 ? [[-100, br1.sStart]] : [[br0.sEnd, toTheEnd]];
    for (const br of this.mainCrossings.slice(1)) {
      const [leaving, landing] = br.fromSide === 1 ? [rightShelves, leftShelves] : [leftShelves, rightShelves];
      leaving[leaving.length - 1][1] = br.sStart;
      landing.push([br.sEnd, toTheEnd]);
    }
    const shelfWeight = (shelves: [number, number][], at: number) =>
      Math.max(...shelves.map(([a, b]) => smoothstep(a - 14, a - 1, at) * (1 - smoothstep(b + 1, b + 14, at))));

    // 1. Base shelf elevations for Left Wall and Right Wall
    const baseMainY: number[] = new Array(count);
    for (let i = 0; i < count; i++) {
      baseMainY[i] = this.computeMainLedgeY(i * this.sampleStep);
    }

    // Resolve drop upper/lower y values on main path
    for (const dr of this.drops) {
      const iUp = Math.max(0, Math.min(count - 1, Math.round(dr.sLipStart / this.sampleStep)));
      const iLo = Math.max(0, Math.min(count - 1, Math.round((dr.sLipStart + 7) / this.sampleStep)));
      dr.yUpper = baseMainY[iUp];
      dr.yLower = baseMainY[iLo];
    }

    // Smooth 'alt' shelf elevation between br0.sEnd and br1.sStart so 'alt' bypasses any start-wall cliff drop
    // via a fast smooth slickrock chute on the opposite wall and matches baseMainY identically by br1.sStart - 25!
    const altBaseY: number[] = new Array(count);
    const altMainWeight: number[] = new Array(count);
    const sAltSmoothStart = br0.sStart;
    const sAltSmoothEnd = br1.sStart - 24;
    const yAlt0 = baseMainY[Math.max(0, Math.min(count - 1, Math.round(sAltSmoothStart)))];
    const yAlt1 = baseMainY[Math.max(0, Math.min(count - 1, Math.round(sAltSmoothEnd)))];

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      if (s >= sAltSmoothStart && s <= sAltSmoothEnd) {
        const u = (s - sAltSmoothStart) / Math.max(1, sAltSmoothEnd - sAltSmoothStart);
        const smoothChute = yAlt0 + (yAlt1 - yAlt0) * (u * 0.75 + u * u * (3 - 2 * u) * 0.25);
        const blendBack = smoothstep(sAltSmoothEnd - 22, sAltSmoothEnd, s);
        altBaseY[i] = smoothChute * (1 - blendBack) + baseMainY[i] * blendBack;
        altMainWeight[i] = blendBack;
      } else {
        altBaseY[i] = baseMainY[i];
        altMainWeight[i] = 1;
      }
    }

    // 2. Precompute per-row shelf half-width + Left Wall & Right Wall shelf 3D anchor positions at every row s
    const baseHWArr: number[] = new Array(count);
    const tightBias = this.runModifier === 'tight_gorge' ? -0.35 : 0;
    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      let bhw = Math.max(
        3.4,
        Math.min(5.15, 4.25 + this.theme.trailWidthBias + tightBias + this.noise.noise2D(s * 0.018, 9.2) * 0.72)
      );
      if (s < 40) bhw = 7.0 - (s / 40) * 2.4;
      const flare = this.totalLength - 130;
      if (s > flare) bhw = 4.6 + smootherstep(flare, flare + 115, s) * 3.8;
      for (const z of this.layout.widths) {
        const inZone = smoothstep(z.sStart - 12, z.sStart + 6, s) * (1 - smoothstep(z.sEnd - 6, z.sEnd + 12, s));
        bhw += (z.halfWidth - bhw) * inZone;
      }
      for (const dr of this.drops) {
        if (s >= dr.sLipStart && s <= dr.sSlopeEnd + 16) bhw = Math.max(bhw, 5.2);
      }
      baseHWArr[i] = bhw;
    }

    const leftWallPos: THREE.Vector3[] = new Array(count);
    const rightWallPos: THREE.Vector3[] = new Array(count);
    const leftWallY: number[] = new Array(count);
    const rightWallY: number[] = new Array(count);
    const riverRightArr: THREE.Vector3[] = new Array(count);

    // Strata-drop retreat smoothing: replaces each drop's sudden 4.2m elevation step with a gentle ~120m ramp
    // for the canyon-width calculation only, so the shelf no longer jogs 3-5m sideways across the drop lip.
    const dropRetreatCorrection = (s: number): number => {
      let c = 0;
      for (const dr of this.drops) {
        if (dr.branch !== 'main') continue;
        const t = Math.max(0, Math.min(1, (s - dr.sLipStart) / 4.2));
        const step = t * t * (3 - 2 * t);
        const wide = smoothstep(dr.sLipStart - 45, dr.sLipStart + 75, s);
        c += dr.dropHeight * (step - wide);
      }
      return c;
    };

    const distLArr: number[] = new Array(count);
    const distRArr: number[] = new Array(count);

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const rp0 = riverPt(s - 3);
      const rp1 = riverPt(s + 3);
      const rtx = rp1.x - rp0.x;
      const rtz = rp1.z - rp0.z;
      const rLen = Math.hypot(rtx, rtz) || 1;
      const rRight = new THREE.Vector3(-rtz / rLen, 0, rtx / rLen);
      riverRightArr[i] = rRight;

      const rc = riverPt(s);
      // Start wall uses mainY; Opposite wall uses altBaseY (which equals mainY from br1.sStart - 24 onward!)
      const ly = this.startSide === -1 ? baseMainY[i] : altBaseY[i];
      const ry = this.startSide === 1 ? baseMainY[i] : altBaseY[i];
      leftWallY[i] = ly;
      rightWallY[i] = ry;

      const bhw = baseHWArr[i];
      const retreatCorr = dropRetreatCorrection(s);
      const lWeight = this.startSide === -1 ? 1 : altMainWeight[i];
      const rWeight = this.startSide === 1 ? 1 : altMainWeight[i];
      distLArr[i] = this.computeWallDistanceFromRiver(s, ly, -1, rc.hw, rc.y, bhw, ly + retreatCorr * lWeight);
      distRArr[i] = this.computeWallDistanceFromRiver(s, ry, 1, rc.hw, rc.y, bhw, ry + retreatCorr * rWeight);
    }

    const maxCurvature = baseMainY.map((_, i) => this.maxCurvatureAt(i * this.sampleStep));
    const toWorld = (dists: number[], side: -1 | 1, heights: number[]) =>
      dists.map((dist, i) => {
        const rc = riverPt(i * this.sampleStep);
        const out = riverRightArr[i];
        return new THREE.Vector3(rc.x + out.x * dist * side, heights[i], rc.z + out.z * dist * side);
      });
    for (const [dists, side, heights, target] of [
      [distLArr, -1, leftWallY, leftWallPos],
      [distRArr, 1, rightWallY, rightWallPos],
    ] as const) {
      relaxTightBends(dists, (d) => toWorld(d, side, heights), maxCurvature);
      toWorld(dists, side, heights).forEach((p, i) => (target[i] = p));
    }

    // 3. Build raw 3D spline positions & bridge metadata for 'main' and 'alt' branches (generalized for startSide!)
    const startWallPos = this.startSide === -1 ? leftWallPos : rightWallPos;
    const startWallY = this.startSide === -1 ? leftWallY : rightWallY;
    const otherWallPos = this.startSide === -1 ? rightWallPos : leftWallPos;
    const otherWallY = this.startSide === -1 ? rightWallY : leftWallY;
    const peelSign: -1 | 1 = this.startSide === -1 ? 1 : -1;

    const mainPos: THREE.Vector3[] = new Array(count);
    const mainY: number[] = new Array(count);
    const altPos: THREE.Vector3[] = new Array(count);
    const altY: number[] = new Array(count);

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const rRight = riverRightArr[i];

      // --- MAIN BRANCH: Start Wall -> Bridge 1 (br1) -> Opposite Wall -> Bridge 2 (br2) -> ... ---
      if (s < br1.sStart) {
        mainPos[i] = startWallPos[i].clone();
        mainY[i] = startWallY[i];
      } else if (s <= br1.sEnd) {
        const u = (s - br1.sStart) / (br1.sEnd - br1.sStart);
        const su = smoothstep(0, 1, Math.pow(u, 1.44));
        const p = new THREE.Vector3().lerpVectors(startWallPos[i], otherWallPos[i], su);
        const i0 = Math.round(br1.sStart);
        const i1 = Math.round(br1.sEnd);
        const chordY = startWallY[i0] + (otherWallY[i1] - startWallY[i0]) * u;
        const landMatch = smoothstep(0.66, 0.86, u);
        const baseY = chordY * (1.0 - landMatch) + otherWallY[i] * landMatch;
        const y = baseY + this.bridgeVerticalCurve(br1, u);
        p.y = y;
        mainPos[i] = p;
        mainY[i] = y;
      } else {
        const crossing = this.mainCrossings.find((br) => s >= br.sStart && s <= br.sEnd);
        if (crossing) {
          const u = (s - crossing.sStart) / (crossing.sEnd - crossing.sStart);
          const [fromPos, fromY, toPos, toY] =
            crossing.fromSide === 1
              ? [rightWallPos, rightWallY, leftWallPos, leftWallY]
              : [leftWallPos, leftWallY, rightWallPos, rightWallY];
          const p = new THREE.Vector3().lerpVectors(fromPos[i], toPos[i], smootherstep(0, 1, u));
          const y0 = fromY[Math.round(crossing.sStart)];
          const y1 = toY[Math.round(crossing.sEnd)];
          p.y = y0 + (y1 - y0) * u + this.bridgeVerticalCurve(crossing, u);
          mainPos[i] = p;
          mainY[i] = p.y;
        } else if (this.mainWallSide(s) === 1) {
          mainPos[i] = rightWallPos[i].clone();
          mainY[i] = rightWallY[i];
        } else {
          mainPos[i] = leftWallPos[i].clone();
          mainY[i] = leftWallY[i];
        }
      }

      // Compute exact trail-perpendicular vector on Start Wall so alt's Y-fork spur peels cleanly toward the gorge!
      const iS0 = Math.max(0, i - 3);
      const iS1 = Math.min(count - 1, i + 3);
      const stx = startWallPos[iS1].x - startWallPos[iS0].x;
      const stz = startWallPos[iS1].z - startWallPos[iS0].z;
      const stLen = Math.hypot(stx, stz) || 1;
      const startTrailRight = new THREE.Vector3(-stz / stLen, 0, stx / stLen);

      // --- ALT BRANCH: Peels cleanly 7.4m toward the gorge on the widened Y-fork headland -> Bridge 0 -> Opposite Wall ---
      if (s < this.forkZone.sWidenStart) {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      } else if (s < br0.sStart) {
        const peel = smootherstep(this.forkZone.sWidenStart, br0.sStart, s) * 7.4 * peelSign;
        altPos[i] = startWallPos[i].clone().addScaledVector(startTrailRight, peel);
        altY[i] = startWallY[i];
      } else if (s <= br0.sEnd) {
        const u = (s - br0.sStart) / (br0.sEnd - br0.sStart);
        const su = smoothstep(0, 1, Math.pow(u, 0.85));
        const startSpur = startWallPos[i].clone().addScaledVector(startTrailRight, 7.4 * peelSign * (1.0 - su));
        const p = new THREE.Vector3().lerpVectors(startSpur, otherWallPos[i], su);
        const i0 = Math.round(br0.sStart);
        const i1 = Math.round(br0.sEnd);
        const chordY = startWallY[i0] + (otherWallY[i1] - startWallY[i0]) * u;
        const y = chordY + this.bridgeVerticalCurve(br0, u);
        p.y = y;
        altPos[i] = p;
        altY[i] = y;
      } else if (s <= this.forkZone.sMergeEnd) {
        altPos[i] = otherWallPos[i].clone();
        altY[i] = otherWallY[i];
      } else {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      }

      // --- 4. Store Dual-Wall Terrain Row Metadata for CanyonGenerator ---
      const baseHW = baseHWArr[i];
      const forkFlare =
        smootherstep(this.forkZone.sWidenStart - 10, br0.sStart - 4, s) *
        (1.0 - smoothstep(br0.sStart + 1, br0.sStart + 11, s)) *
        6.3;
      const leftShelfWeight = shelfWeight(leftShelves, s);
      const rightShelfWeight = shelfWeight(rightShelves, s);
      const mergeFlare =
        smoothstep(br1.sEnd - 3, br1.sEnd + 5, s) * (1.0 - smoothstep(br1.sEnd + 16, br1.sEnd + 36, s)) * 2.4;

      const inAltForkSpan = s >= br0.sEnd - 8 && s <= this.forkZone.sMergeEnd + 8;
      const leftHW = this.startSide === 1 && inAltForkSpan ? Math.max(baseHW, 4.45) : baseHW;
      const rightHW = this.startSide === -1 && inAltForkSpan ? Math.max(baseHW, 4.45) : baseHW;
      const leftExtraOuterWidth = this.startSide === -1 ? forkFlare : mergeFlare;
      const rightExtraInnerWidth = this.startSide === -1 ? mergeFlare : forkFlare;

      const rc = riverPt(s);
      this.dualWallRows.push({
        s,
        riverCenter: new THREE.Vector3(rc.x, rc.y, rc.z),
        riverRight2D: rRight,
        riverY: rc.y,
        riverHalfWidth: rc.hw,
        leftPos: leftWallPos[i],
        leftY: leftWallY[i],
        leftHalfWidth: leftHW,
        leftExtraOuterWidth,
        leftShelfWeight,
        rightPos: rightWallPos[i],
        rightY: rightWallY[i],
        rightHalfWidth: rightHW,
        rightExtraInnerWidth,
        rightShelfWeight,
      });
    }

    // 5. Bake full PathSample arrays for both 'main' and 'alt' + downstream scenic river-bend continuation
    this.bakeBranchArray('main', mainPos, mainY, this.samples);
    this.bakeBranchArray('alt', altPos, altY, this.altSamples);

    // 5b. Resolve linear open-air gap jumps (`side_chasm` & `step_up`) into JumpCrossingDef!
    for (const lj of this.layout.linearJumps) {
      const iTake = Math.max(0, Math.min(count - 1, Math.round(lj.sTakeoff)));
      const iLand = Math.max(0, Math.min(count - 1, Math.round(lj.sLand)));
      this.jumpCrossings.push({
        id: this.jumpCrossings.length,
        branch: 'main',
        kind: lj.kind,
        sTakeoff: lj.sTakeoff,
        sLand: lj.sLand,
        yTakeoff: mainY[iTake],
        yLand: mainY[iLand],
        minClearSpeed: lj.minClearSpeed,
        kickerHeight: lj.kickerHeight,
        kickerLength: lj.kickerLength,
        landingHalfWidth: lj.landingHalfWidth,
        hasBailout: this.forgivingGaps,
        label: lj.label,
      });
    }

    // 5c. Resolve 3D gravity-defying stunt structures (Death Loops & Corkscrews) into world-space StuntDefs!
    for (const sp of this.layout.stunts) {
      const targetSpan = Math.max(44, sp.sEnd - sp.sStart);
      const minSpan = sp.kind === 'death_loop' ? 38 : 48;
      let i0 = Math.max(0, Math.min(count - 2, Math.round(sp.sStart)));
      let i1 = Math.max(i0 + 1, Math.min(count - 1, Math.round(sp.sEnd)));
      const wallAtStart = this.mainWallSide(i0 * this.sampleStep) || this.startSide;

      // Helper to check if index k stays cleanly on the same cliff wall and clear of bridges/drops
      const isClearMainIdx = (k: number): boolean => {
        if (k < 20 || k >= count - 25) return false;
        const sk = k * this.sampleStep;
        if ((this.mainWallSide(sk) || this.startSide) !== wallAtStart) return false;
        for (const br of this.bridges) {
          if (sk >= br.sStart - 10 && sk <= br.sEnd + 10) return false;
        }
        for (const dr of this.drops) {
          if (sk >= dr.sLipStart - 6 && sk <= dr.sSlopeEnd + 6) return false;
        }
        return true;
      };

      // Inner meander bends can compress river-axis `s` relative to world meters: extend i1 forward
      // until the true horizontal chord reaches minSpan (up to targetSpan) without crossing bridges/drops or hairpins!
      const evaluateSpan = (startIdx: number, endIdx: number) => {
        const a = mainPos[startIdx];
        const b = mainPos[endIdx];
        const ddx = b.x - a.x;
        const ddz = b.z - a.z;
        const dist = Math.hypot(ddx, ddz);
        const t0 = this.samples[startIdx].tangent2D;
        const t1 = this.samples[endIdx].tangent2D;
        const dot = t0.x * t1.x + t0.z * t1.z;
        const grade = dist > 1 ? Math.abs(b.y - a.y) / dist : 99;
        // Measure max lateral bow of the trail relative to the straight chord a->b (and direction toward cliff wall)
        let maxWallBow = 0;
        let maxAbsBow = 0;
        if (dist > 1) {
          const rx = -ddz / dist;
          const rz = ddx / dist;
          const step = Math.max(1, Math.floor((endIdx - startIdx) / 14));
          for (let k = startIdx + step; k < endIdx; k += step) {
            const pk = mainPos[k];
            const lat = (pk.x - a.x) * rx + (pk.z - a.z) * rz;
            maxAbsBow = Math.max(maxAbsBow, Math.abs(lat));
            // Trail curving toward gorge means chord cuts into cliff wall (-lat * wallAtStart > 0)
            maxWallBow = Math.max(maxWallBow, -lat * wallAtStart);
          }
        }
        return { endIdx, dist, dot, grade, maxAbsBow, maxWallBow };
      };

      const extendSpanFrom = (startIdx: number) => {
        const a = mainPos[startIdx];
        let endIdx = Math.min(count - 25, startIdx + Math.round(targetSpan));
        let dist = Math.hypot(mainPos[endIdx].x - a.x, mainPos[endIdx].z - a.z);
        if (dist < minSpan) {
          const maxEnd = Math.min(count - 25, startIdx + Math.round(targetSpan * 1.9));
          for (let k = endIdx + 1; k <= maxEnd; k++) {
            if (!isClearMainIdx(k)) break;
            const d = Math.hypot(mainPos[k].x - a.x, mainPos[k].z - a.z);
            endIdx = k;
            dist = d;
            if (dist >= targetSpan) break;
          }
        }
        return evaluateSpan(startIdx, endIdx);
      };

      let resolved = extendSpanFrom(i0);
      // If the planned entry falls inside a compressed hairpin, steep chute, or sharp inner cliff curve,
      // search nearby along the stunt zone for a clean straight shelf span!
      const isCleanSpan = (r: ReturnType<typeof evaluateSpan>) =>
        r.dist >= minSpan && r.dot >= 0.72 && r.grade <= 0.52 && r.maxAbsBow <= 4.5 && r.maxWallBow <= 3.0;

      if (!isCleanSpan(resolved)) {
        let bestScore = -Infinity;
        let bestI0 = i0;
        let bestRes = resolved;
        for (let shift = -64; shift <= 80; shift += 4) {
          const cand0 = i0 + shift;
          if (!isClearMainIdx(cand0)) continue;
          const res = extendSpanFrom(cand0);
          if (res.dist < 28 || res.dot < 0.55 || res.grade > 0.58 || res.maxAbsBow > 6.5) continue;
          const score =
            Math.min(res.dist, targetSpan) +
            res.dot * 30 -
            res.maxAbsBow * 5 -
            res.maxWallBow * 6 -
            Math.max(0, res.grade - 0.35) * 40 -
            Math.abs(shift) * 0.08;
          if (score > bestScore) {
            bestScore = score;
            bestI0 = cand0;
            bestRes = res;
          }
        }
        i0 = bestI0;
        resolved = bestRes;
      }
      i1 = resolved.endIdx;
      const p0 = mainPos[i0];
      const p1 = mainPos[i1];
      const dx = p1.x - p0.x;
      const dz = p1.z - p0.z;
      const rawDist = Math.hypot(dx, dz);
      // Guard against extreme hairpins / near-vertical cliff bends where no safe stunt span exists
      if (rawDist < 26 || resolved.dot < 0.50 || resolved.grade > 0.60 || resolved.maxAbsBow > 7.5) continue;

      const spanLength = rawDist;
      const forward = new THREE.Vector3(dx / rawDist, 0, dz / rawDist);
      const right = new THREE.Vector3(-forward.z, 0, forward.x);
      const resolvedStart = i0 * this.sampleStep;
      const resolvedEnd = i1 * this.sampleStep;
      const wallAtMid = this.mainWallSide((resolvedStart + resolvedEnd) * 0.5) || wallAtStart;
      // Push loop exit helix & corkscrew axis outward over the open gorge side (-wallAtMid) so they NEVER clip the cliff wall!
      const gorgeSign: -1 | 1 = wallAtMid === 1 ? -1 : 1;
      const latShift = sp.kind === 'death_loop' ? gorgeSign * 6.2 : gorgeSign;
      const deltaY = p1.y - p0.y;
      const chord3D = Math.max(12, Math.hypot(spanLength, deltaY));
      const cosT = spanLength / chord3D;

      const stunt: StuntDef = {
        id: sp.id,
        kind: sp.kind,
        branch: 'main',
        sStart: resolvedStart,
        sEnd: resolvedEnd,
        anchorPos: p0.clone(),
        forward,
        right,
        deltaY,
        spanLength,
        arcLength: spanLength,
        radius: sp.radius,
        latShift,
        archLift: sp.kind === 'death_loop' ? 0.55 : 2.05,
        gorgeBias: sp.kind === 'death_loop' ? 0 : gorgeSign * sp.radius * 0.72,
        halfWidth: sp.halfWidth,
        minEntrySpeed: sp.minEntrySpeed,
        hasBypass: sp.hasBypass,
        bypassSide: wallAtMid === 1 ? 1 : -1,
        label: sp.label,
      };

      // Local nearest-sample helper along main trail for exact cliff-wall & ground clearance solving
      const sSearchMin = Math.max(0, i0 - 18);
      const sSearchMax = Math.min(count - 1, i1 + 18);
      const nearestTrailAt = (x: number, z: number) => {
        let bestIdx = i0;
        let bestD2 = Infinity;
        for (let k = sSearchMin; k <= sSearchMax; k++) {
          const mp = mainPos[k];
          const ddx = x - mp.x;
          const ddz = z - mp.z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = k;
          }
        }
        const ps = this.samples[bestIdx];
        const latTrail = (x - ps.trailPos.x) * ps.right2D.x + (z - ps.trailPos.z) * ps.right2D.z;
        return { ps, latTrail };
      };

      // Pass 1: Lateral cliff-wall clearance — ensure curved trail bends never push either deck edge into the cliff wall/berm!
      let maxCliffIntrusion = 0;
      const latSteps = 44;
      for (let i = 1; i < latSteps; i++) {
        const u = i / latSteps;
        for (const dEdge of [-stunt.halfWidth, stunt.halfWidth]) {
          const fr = evalStuntFrame(stunt, u, dEdge);
          const { ps, latTrail } = nearestTrailAt(fr.pos.x, fr.pos.z);
          if (ps.wallSide === 0) continue;
          const wallReach = latTrail * ps.wallSide;
          const safeLimit = ps.halfWidth - 1.35;
          if (wallReach > safeLimit) {
            maxCliffIntrusion = Math.max(maxCliffIntrusion, wallReach - safeLimit);
          }
        }
      }
      if (maxCliffIntrusion > 0) {
        const extraShift = Math.min(4.5, maxCliffIntrusion + 0.35);
        stunt.gorgeBias = (stunt.gorgeBias ?? 0) + gorgeSign * extraShift;
        if (stunt.kind === 'death_loop' && Math.abs(stunt.gorgeBias) > Math.abs(stunt.latShift) - 1.5) {
          stunt.latShift = gorgeSign * (Math.abs(stunt.gorgeBias) + 5.6);
        }
      }

      // Pass 2: Vertical ground clearance — lift archLift if convex trail crests or rolled deck edges dip near the shelf!
      let neededArchLift = stunt.archLift ?? 0.55;
      const vertSteps = 60;
      for (let i = 2; i < vertSteps - 1; i++) {
        const u = i / vertSteps;
        const w = evalStuntArchWeight(stunt, u);
        if (w < 0.2) continue;
        for (const dEdge of [-stunt.halfWidth, 0, stunt.halfWidth]) {
          const fr = evalStuntFrame(stunt, u, dEdge);
          const { ps, latTrail } = nearestTrailAt(fr.pos.x, fr.pos.z);
          // Only check against shelf elevation when horizontally over the shelf or cliff side (not out over the open gorge dropoff)
          if (latTrail * gorgeSign > ps.halfWidth + 1.2) continue;
          const wallEdgeDist = ps.wallSide !== 0 ? Math.max(0, latTrail * ps.wallSide - (ps.halfWidth - 1.4)) : 0;
          const estGroundY = ps.ledgeY + wallEdgeDist * 0.65;
          // Taper deck-thickness + safety margin smoothly to 0 at entry/exit abutments so endpoints stay flush with the trail
          const margin = (0.28 + Math.max(0, fr.normal.y) * 0.34) * w;
          const deficit = estGroundY + margin - fr.pos.y;
          if (deficit > 0) {
            neededArchLift = Math.max(neededArchLift, (stunt.archLift ?? 0.55) + deficit / (w * Math.max(0.65, cosT)));
          }
        }
      }
      stunt.archLift = Math.min(6.0, neededArchLift);
      stunt.arcLength = computeStuntArcLength(stunt);
      this.stunts.push(stunt);
    }

    // 5d. Resolve freestanding river-floor monolith spires for River Slalom sections
    for (const rm of this.layout.riverMonoliths) {
      const ps = this.samplePath(rm.s, 'main');
      const pos = new THREE.Vector3(
        ps.trailPos.x + ps.right2D.x * rm.d,
        ps.ledgeY,
        ps.trailPos.z + ps.right2D.z * rm.d
      );
      this.monoliths.push({
        pos,
        radius: rm.radius,
        height: rm.height,
        baseY: ps.ledgeY - 4.0,
      });
    }

    this.bakeDownstreamContinuation();
    this.relief = this.createTrailRelief();
  }

  /** How sharply (1/m) the trail may bend at s: tight in switchback chutes, straight through 3D stunts & gaps. */
  private maxCurvatureAt(s: number): number {
    if (this.layout.stunts.some((st) => s > st.sStart - 22 && s < st.sEnd + 22)) return 1 / 260;
    if (this.layout.linearJumps.some((lj) => s > lj.sTakeoff - 24 && s < lj.sLand + 20)) return 1 / 160;
    if (this.layout.corners.some((c) => c.amp > 4 && s > c.sStart - 10 && s < c.sEnd + 10)) return 1 / 27;
    if (this.bridges.some((br) => s > br.sStart - 70 && s < br.sEnd + 70)) return 1 / 34;
    return 1 / 55;
  }

  private createTrailRelief(): TrailRelief {
    const [br0, br1] = this.bridges;
    const end = this.totalLength;
    const blockedOn = (branch: PathBranch): [number, number][] => [
      ...this.kickers
        .filter((k) => k.branch === branch)
        .map((k): [number, number] => [k.sStart - 1.5, k.sEnd + 2]),
      ...this.drops
        .filter((dr) => dr.branch === branch)
        .map((dr): [number, number] => [dr.sLipStart - 3, dr.sLipEnd + 5]),
      ...this.bridges.map((br): [number, number] => [br.sStart - 4, br.sEnd + 4]),
      ...this.jumpCrossings
        .filter((jc) => jc.branch === branch)
        .map((jc): [number, number] => [jc.sTakeoff - jc.kickerLength - 4, jc.sLand + 8]),
      ...this.stunts
        .filter((st) => st.branch === branch)
        .map((st): [number, number] => [st.sStart - 8, st.sEnd + 8]),
      ...this.boostPads
        .filter((bp) => bp.branch === branch)
        .map((bp): [number, number] => [bp.sStart - 2, bp.sEnd + 2]),
      ...this.layout.hazards
        .filter((h) => h.kind === 'washout' && branch === 'main')
        .map((h): [number, number] => [h.s - h.length / 2 - 2, h.s + h.length / 2 + 2]),
      ...this.layout.fords
        .filter(() => branch === 'main')
        .map((f): [number, number] => [f.s - f.halfLength - FORD_RAMP, f.s + f.halfLength + FORD_RAMP]),
      ...this.layout.trestles
        .filter(() => branch === 'main')
        .map((tr): [number, number] => [tr.sStart - 3, tr.sEnd + 3]),
      ...this.layout.halls
        .filter(() => branch === 'main')
        .map((h): [number, number] => [h.sStart - 4, h.sEnd + 4]),
      ...this.layout.vents
        .filter(() => branch === 'main')
        .map((v): [number, number] => [v.s - v.radius - 2, v.s + v.radius + 2]),
      ...this.layout.barricades
        .filter(() => branch === 'main')
        .map((b): [number, number] => [b.s - 3, b.s + 3]),
    ];
    return new TrailRelief(this.noise, end, {
      main: [
        ...blockedOn('main'),
        [0, 24],
        [this.forkZone.sWidenStart - 4, br0.sEnd + 4],
        [br1.sStart - 6, this.forkZone.sMergeEnd + 4],
        [end - 70, end],
      ],
      // The alt line only has a ledge of its own between its bridge and the merge
      alt: [...blockedOn('alt'), [0, br0.sEnd + 6], [br1.sStart - 8, end]],
    });
  }

  private createCircuitTrailRelief(): TrailRelief {
    const end = this.totalLength;
    const blockedOn = (branch: PathBranch): [number, number][] => [
      ...this.kickers
        .filter((k) => k.branch === branch)
        .map((k): [number, number] => [k.sStart - 1.5, k.sEnd + 2]),
      ...this.drops
        .filter((dr) => dr.branch === branch)
        .map((dr): [number, number] => [dr.sLipStart - 3, dr.sLipEnd + 5]),
      ...this.bridges.map((br): [number, number] => [br.sStart - 4, br.sEnd + 4]),
      ...this.jumpCrossings.map((jc): [number, number] => [jc.sTakeoff - jc.kickerLength - 4, jc.sLand + 8]),
      ...this.layout.tunnels
        .filter((t) => (t.branch ?? 'main') === branch && (t.style === 'bore' || t.style === 'bore_gallery'))
        .map((t): [number, number] => [t.sStart - 4, t.sEnd + 4]),
    ];
    return new TrailRelief(this.noise, end, {
      main: [...blockedOn('main'), [0, 22], [end - 22, end]],
      alt: [...blockedOn('alt')],
    });
  }

  /** Which branch, if any, rides the ledge on this canyon wall at s. */
  branchOnWall(s: number, side: -1 | 1): PathBranch | null {
    if (this.isCircuit) return 'main';
    if (s <= 0 || s >= this.totalLength) return null;
    const ps = this.samplePath(s, 'main');
    if (!ps.onBridge && ps.wallSide === side) return 'main';
    const altSide: -1 | 1 = this.startSide === -1 ? 1 : -1;
    return side === altSide && this.bridges.length >= 2 && s > this.bridges[0].sEnd && s < this.bridges[1].sStart ? 'alt' : null;
  }

  /**
   * Bakes a smooth sweeping canyon & river bend past `canyonLength` (min radius >= 660m so inner walls
   * never fold) so looking past the far end of the valley reveals a continuous curving gorge instead of a world cutoff gap!
   */
  private bakeDownstreamContinuation(): void {
    const endRow = this.dualWallRows[this.dualWallRows.length - 1];
    const prevRow = this.dualWallRows[Math.max(0, this.dualWallRows.length - 5)];
    let curX = endRow.riverCenter.x;
    let curZ = endRow.riverCenter.z;
    const dx0 = endRow.riverCenter.x - prevRow.riverCenter.x;
    const dz0 = endRow.riverCenter.z - prevRow.riverCenter.z;
    let heading = Math.atan2(dx0, dz0); // angle from +Z toward +X (around -Z is ~PI)

    const steps = Math.round(this.downstreamLength / this.downstreamStep);
    const distL0 = Math.hypot(endRow.leftPos.x - curX, endRow.leftPos.z - curZ);
    const distR0 = Math.hypot(endRow.rightPos.x - curX, endRow.rightPos.z - curZ);
    const distLH0 = endRow.leftHighPos ? Math.hypot(endRow.leftHighPos.x - curX, endRow.leftHighPos.z - curZ) : 0;
    const distRH0 = endRow.rightHighPos ? Math.hypot(endRow.rightHighPos.x - curX, endRow.rightHighPos.z - curZ) : 0;

    for (let k = 0; k <= steps; k++) {
      const ds = k * this.downstreamStep;
      const s = this.canyonLength + ds;
      if (k > 0) {
        // Gentle sweeping right-hand canyon river bend (radius ~680m, ~56 deg total turn) closes the horizon naturally
        const bendEnv = smoothstep(35, 240, ds) * (1.0 - smoothstep(this.downstreamLength - 200, this.downstreamLength, ds));
        const turnRate = -0.00145 * bendEnv; // negative heading turn bends toward +riverRight2D
        heading += turnRate * this.downstreamStep;
        curX += Math.sin(heading) * this.downstreamStep;
        curZ += Math.cos(heading) * this.downstreamStep;
      }

      const tangX = Math.sin(heading);
      const tangZ = Math.cos(heading);
      const rRight = new THREE.Vector3(-tangZ, 0, tangX);

      const riverY = Math.max(4.5, endRow.riverY - ds * (this.climbs ? -0.0032 : 0.0032));
      const hwWave = Math.sin(s * 0.0065 + this.meanderPhase1) * 2.4;
      const riverHW = Math.max(16.0, Math.min(26.0, endRow.riverHalfWidth + hwWave * smoothstep(0, 120, ds)));

      const shelfFade = 1.0 - smoothstep(80, 320, ds);
      const leftHW = endRow.leftHalfWidth * shelfFade + 4.8 * (1.0 - shelfFade);
      const rightHW = endRow.rightHalfWidth;
      // Past a finish on the rim the canyon simply carries on as deep & wide as it is there
      const settle = this.climbs || this.isCircuit ? 1 : shelfFade;
      const leftY = riverY + (endRow.leftY - endRow.riverY) * settle + 1.55 * (1.0 - settle);
      const rightY = riverY + (endRow.rightY - endRow.riverY) * settle + 2.4 * (1.0 - settle);

      const targetDistL = riverHW + leftHW + 10.5 + this.noise.noise2D(s * 0.004, 77.4) * 6.0 * (1.0 - shelfFade);
      const targetDistR = riverHW + rightHW + 11.5 + this.noise.noise2D(s * 0.004, 141.9) * 7.0 * (1.0 - shelfFade);
      const blendDist = this.climbs || this.isCircuit ? 0 : smoothstep(0, 140, ds);
      const distL = Math.max(riverHW + leftHW + 9.5, distL0 * (1.0 - blendDist) + targetDistL * blendDist);
      const distR = Math.max(riverHW + rightHW + 9.5, distR0 * (1.0 - blendDist) + targetDistR * blendDist);

      const row: DualWallRowSample = {
        s,
        riverCenter: new THREE.Vector3(curX, riverY, curZ),
        riverRight2D: rRight,
        riverY,
        riverHalfWidth: riverHW,
        leftPos: new THREE.Vector3(curX - rRight.x * distL, leftY, curZ - rRight.z * distL),
        leftY,
        leftHalfWidth: leftHW,
        leftExtraOuterWidth: 0,
        leftShelfWeight: endRow.leftShelfWeight * shelfFade,
        rightPos: new THREE.Vector3(curX + rRight.x * distR, rightY, curZ + rRight.z * distR),
        rightY,
        rightHalfWidth: rightHW,
        rightExtraInnerWidth: 0,
        rightShelfWeight: endRow.rightShelfWeight * shelfFade,
      };
      if (endRow.leftHighPos && endRow.leftHighY !== undefined) {
        row.leftHighY = endRow.leftHighY;
        row.leftHighPos = new THREE.Vector3(curX - rRight.x * Math.max(distL + 36, distLH0), endRow.leftHighY, curZ - rRight.z * Math.max(distL + 36, distLH0));
        row.leftHighHalfWidth = endRow.leftHighHalfWidth ?? 4.8;
        row.leftHighShelfWeight = 0;
      }
      if (endRow.rightHighPos && endRow.rightHighY !== undefined) {
        row.rightHighY = endRow.rightHighY;
        row.rightHighPos = new THREE.Vector3(curX + rRight.x * Math.max(distR + 36, distRH0), endRow.rightHighY, curZ + rRight.z * Math.max(distR + 36, distRH0));
        row.rightHighHalfWidth = endRow.rightHighHalfWidth ?? 4.8;
        row.rightHighShelfWeight = 0;
      }
      this.downstreamRows.push(row);
    }
  }

  private bakeBranchArray(
    branch: PathBranch,
    posArr: THREE.Vector3[],
    yArr: number[],
    target: PathSample[]
  ): void {
    const count = posArr.length;
    const br0 = this.bridges[0];
    const br1 = this.bridges[1];

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const iPrev = Math.max(0, i - 3);
      const iNext = Math.min(count - 1, i + 3);
      const tx = posArr[iNext].x - posArr[iPrev].x;
      const tz = posArr[iNext].z - posArr[iPrev].z;
      const tLen = Math.hypot(tx, tz) || 1;
      const tangent2D = new THREE.Vector3(tx / tLen, 0, tz / tLen);
      const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);

      const dw = this.dualWallRows[i];

      // Determine active bridge or canyon wall side for this branch
      let onBridge: BridgeDef | null = null;
      let bridgeU = 0;
      let wallSide: -1 | 0 | 1 = -1;

      const ownAlt = branch === 'alt' && s >= br0.sStart && s <= br1.sEnd;
      const crossing = ownAlt
        ? s <= br0.sEnd
          ? br0
          : null
        : (this.mainCrossings.find((br) => s >= br.sStart && s <= br.sEnd) ?? null);
      if (crossing) {
        onBridge = crossing;
        bridgeU = (s - crossing.sStart) / (crossing.sEnd - crossing.sStart);
        wallSide = 0;
      } else {
        wallSide = ownAlt ? (this.startSide === -1 ? 1 : -1) : this.mainWallSide(s);
      }

      let leftBound: BoundaryType;
      let rightBound: BoundaryType;
      let halfWidth: number;

      if (onBridge) {
        const bound: BoundaryType = onBridge.style === 'rope_suspension' ? 'railing' : 'drop';
        leftBound = bound;
        rightBound = bound;
        // Natural rock arch tapers slightly at the crown; rope bridge has steady plank width
        const archTaper =
          onBridge.style === 'rock_arch' ? 1.0 - Math.sin(Math.PI * bridgeU) * 0.16 : 1.0;
        halfWidth = onBridge.deckHalfWidth * archTaper;
      } else if (wallSide === -1) {
        leftBound = 'wall';
        rightBound = 'drop';
        halfWidth = dw.leftHalfWidth;
      } else {
        // Right Canyon Wall: gorge abyss is on rider's LEFT (-d), cliff wall rises on rider's RIGHT (+d)!
        leftBound = 'drop';
        rightBound = 'wall';
        halfWidth = dw.rightHalfWidth;
      }

      if (
        branch === 'main' &&
        !onBridge &&
        this.layout.tunnels.some((t) => t.style !== 'gallery' && t.style !== 'bore_gallery' && s > t.sStart && s < t.sEnd)
      ) {
        const hall = this.hallAt(s);
        if (hall && s > hall.chasmStart + 2 && s < hall.chasmEnd - 2) {
          // Chamber II: The Bridge of Khazad-dum — genuine subterranean abyss drops on BOTH sides!
          leftBound = 'drop';
          rightBound = 'drop';
        } else {
          leftBound = 'wall';
          rightBound = 'wall';
        }
      }

      const yPrev = yArr[Math.max(0, i - 1)];
      const yNext = yArr[Math.min(count - 1, i + 1)];
      const dsSpan = (Math.min(count - 1, i + 1) - Math.max(0, i - 1)) * this.sampleStep || 1;
      const slopeTan = (yNext - yPrev) / dsSpan;

      const curvature = curvatureAt(posArr, i);

      target.push({
        s,
        trailPos: posArr[i],
        tangent2D,
        right2D,
        riverCenter: dw.riverCenter,
        riverRight2D: dw.riverRight2D,
        riverY: dw.riverY,
        riverHalfWidth: dw.riverHalfWidth,
        ledgeY: yArr[i],
        halfWidth,
        slopeTan,
        curvature,
        wallSide,
        leftBound,
        rightBound,
        onBridge,
        bridgeU,
      });
    }
  }

  /**
   * Samples dual-wall canyon & river geometry across the entire valley domain (or periodic ring for Mesa Ring),
   * sharing the exact same curving river spine between CanyonTerrainKernel and RiverMesh!
   */
  sampleExtendedDualWall(s: number): DualWallRowSample {
    if (this.isRingCanyon) {
      const L = this.canyonLength;
      const wrapped = ((s % L) + L) % L;
      return this.sampleDualWall(wrapped);
    }
    if (s >= 0 && s <= this.canyonLength) {
      return this.sampleDualWall(s);
    }
    if (s < 0) {
      const base = this.dualWallRows[0];
      const next = this.dualWallRows[Math.min(this.dualWallRows.length - 1, 4)];
      const tx = (next.riverCenter.x - base.riverCenter.x) / 4 || 0;
      const tz = (next.riverCenter.z - base.riverCenter.z) / 4 || -0.9;
      const len = Math.hypot(tx, tz) || 1;
      const dir = new THREE.Vector3(tx / len, 0, tz / len);
      const out: DualWallRowSample = {
        ...base,
        s,
        riverCenter: base.riverCenter.clone().addScaledVector(dir, s),
        leftPos: base.leftPos.clone().addScaledVector(dir, s),
        rightPos: base.rightPos.clone().addScaledVector(dir, s),
        riverY: base.riverY - s * (this.climbs ? -0.004 : 0.004),
        leftShelfWeight: this.isCircuit ? 0 : base.leftShelfWeight,
        rightShelfWeight: this.isCircuit ? 0 : base.rightShelfWeight,
      };
      if (base.leftHighPos) {
        out.leftHighPos = base.leftHighPos.clone().addScaledVector(dir, s);
        out.leftHighShelfWeight = 0;
      }
      if (base.rightHighPos) {
        out.rightHighPos = base.rightHighPos.clone().addScaledVector(dir, s);
        out.rightHighShelfWeight = 0;
      }
      return out;
    }

    const ds = Math.min(this.downstreamLength, s - this.canyonLength);
    const fIdx = ds / this.downstreamStep;
    const idx0 = Math.min(this.downstreamRows.length - 1, Math.floor(fIdx));
    const idx1 = Math.min(this.downstreamRows.length - 1, idx0 + 1);
    const t = fIdx - idx0;
    if (idx0 === idx1 || t <= 0.0001) return this.downstreamRows[idx0];
    const a = this.downstreamRows[idx0];
    const b = this.downstreamRows[idx1];
    const res: DualWallRowSample = {
      s,
      riverCenter: new THREE.Vector3().lerpVectors(a.riverCenter, b.riverCenter, t),
      riverRight2D: new THREE.Vector3().lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize(),
      riverY: a.riverY + (b.riverY - a.riverY) * t,
      riverHalfWidth: a.riverHalfWidth + (b.riverHalfWidth - a.riverHalfWidth) * t,
      leftPos: new THREE.Vector3().lerpVectors(a.leftPos, b.leftPos, t),
      leftY: a.leftY + (b.leftY - a.leftY) * t,
      leftHalfWidth: a.leftHalfWidth + (b.leftHalfWidth - a.leftHalfWidth) * t,
      leftExtraOuterWidth: 0,
      leftShelfWeight: a.leftShelfWeight + (b.leftShelfWeight - a.leftShelfWeight) * t,
      rightPos: new THREE.Vector3().lerpVectors(a.rightPos, b.rightPos, t),
      rightY: a.rightY + (b.rightY - a.rightY) * t,
      rightHalfWidth: a.rightHalfWidth + (b.rightHalfWidth - a.rightHalfWidth) * t,
      rightExtraInnerWidth: 0,
      rightShelfWeight: a.rightShelfWeight + (b.rightShelfWeight - a.rightShelfWeight) * t,
    };
    if (a.leftHighPos && b.leftHighPos && a.leftHighY !== undefined && b.leftHighY !== undefined) {
      res.leftHighPos = new THREE.Vector3().lerpVectors(a.leftHighPos, b.leftHighPos, t);
      res.leftHighY = a.leftHighY + (b.leftHighY - a.leftHighY) * t;
      res.leftHighHalfWidth = a.leftHighHalfWidth ?? 4.8;
      res.leftHighShelfWeight = 0;
    }
    if (a.rightHighPos && b.rightHighPos && a.rightHighY !== undefined && b.rightHighY !== undefined) {
      res.rightHighPos = new THREE.Vector3().lerpVectors(a.rightHighPos, b.rightHighPos, t);
      res.rightHighY = a.rightHighY + (b.rightHighY - a.rightHighY) * t;
      res.rightHighHalfWidth = a.rightHighHalfWidth ?? 4.8;
      res.rightHighShelfWeight = 0;
    }
    return res;
  }

  sampleDualWall(s: number): DualWallRowSample {
    const clamped = this.isRingCanyon
      ? ((s % this.canyonLength) + this.canyonLength) % this.canyonLength
      : Math.max(0, Math.min(this.canyonLength, s));
    const idx0 = Math.min(this.dualWallRows.length - 1, Math.floor(clamped / this.sampleStep));
    const idx1 = this.isRingCanyon
      ? (idx0 + 1) % this.dualWallRows.length
      : Math.min(this.dualWallRows.length - 1, idx0 + 1);
    const t = clamped / this.sampleStep - idx0;
    if (idx0 === idx1 || t <= 0.0001) return this.dualWallRows[idx0];
    const a = this.dualWallRows[idx0];
    const b = this.dualWallRows[idx1];
    const pick = t < 0.5 ? a : b;
    const out: DualWallRowSample = {
      s: clamped,
      riverCenter: new THREE.Vector3().lerpVectors(a.riverCenter, b.riverCenter, t),
      riverRight2D: new THREE.Vector3().lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize(),
      riverY: a.riverY + (b.riverY - a.riverY) * t,
      riverHalfWidth: a.riverHalfWidth + (b.riverHalfWidth - a.riverHalfWidth) * t,
      leftPos: new THREE.Vector3().lerpVectors(a.leftPos, b.leftPos, t),
      leftY: a.leftY + (b.leftY - a.leftY) * t,
      leftHalfWidth: a.leftHalfWidth + (b.leftHalfWidth - a.leftHalfWidth) * t,
      leftExtraOuterWidth: a.leftExtraOuterWidth + (b.leftExtraOuterWidth - a.leftExtraOuterWidth) * t,
      leftShelfWeight: a.leftShelfWeight + (b.leftShelfWeight - a.leftShelfWeight) * t,
      rightPos: new THREE.Vector3().lerpVectors(a.rightPos, b.rightPos, t),
      rightY: a.rightY + (b.rightY - a.rightY) * t,
      rightHalfWidth: a.rightHalfWidth + (b.rightHalfWidth - a.rightHalfWidth) * t,
      rightExtraInnerWidth: a.rightExtraInnerWidth + (b.rightExtraInnerWidth - a.rightExtraInnerWidth) * t,
      rightShelfWeight: a.rightShelfWeight + (b.rightShelfWeight - a.rightShelfWeight) * t,
      leftTrackS: pick.leftTrackS,
      rightTrackS: pick.rightTrackS,
      leftHighTrackS: pick.leftHighTrackS,
      rightHighTrackS: pick.rightHighTrackS,
      leftDir: pick.leftDir,
      rightDir: pick.rightDir,
      leftHighDir: pick.leftHighDir,
      rightHighDir: pick.rightHighDir,
      innerMaxDist:
        a.innerMaxDist !== undefined && b.innerMaxDist !== undefined
          ? a.innerMaxDist + (b.innerMaxDist - a.innerMaxDist) * t
          : pick.innerMaxDist,
    };
    if (a.leftHighPos && b.leftHighPos && a.leftHighY !== undefined && b.leftHighY !== undefined) {
      out.leftHighPos = new THREE.Vector3().lerpVectors(a.leftHighPos, b.leftHighPos, t);
      out.leftHighY = a.leftHighY + (b.leftHighY - a.leftHighY) * t;
      out.leftHighHalfWidth = (a.leftHighHalfWidth ?? 4.8) + ((b.leftHighHalfWidth ?? 4.8) - (a.leftHighHalfWidth ?? 4.8)) * t;
      out.leftHighShelfWeight = (a.leftHighShelfWeight ?? 0) + ((b.leftHighShelfWeight ?? 0) - (a.leftHighShelfWeight ?? 0)) * t;
    }
    if (a.rightHighPos && b.rightHighPos && a.rightHighY !== undefined && b.rightHighY !== undefined) {
      out.rightHighPos = new THREE.Vector3().lerpVectors(a.rightHighPos, b.rightHighPos, t);
      out.rightHighY = a.rightHighY + (b.rightHighY - a.rightHighY) * t;
      out.rightHighHalfWidth = (a.rightHighHalfWidth ?? 4.8) + ((b.rightHighHalfWidth ?? 4.8) - (a.rightHighHalfWidth ?? 4.8)) * t;
      out.rightHighShelfWeight = (a.rightHighShelfWeight ?? 0) + ((b.rightHighShelfWeight ?? 0) - (a.rightHighShelfWeight ?? 0)) * t;
    }
    return out;
  }

  samplePath(s: number, branch: PathBranch = 'main'): PathSample {
    const arr = branch === 'alt' ? this.altSamples : this.samples;
    const lastIdx = arr.length - 1;
    const clamped = this.isCircuit ? this.wrapS(s) : Math.max(0, Math.min(this.totalLength, s));
    const idx1 = Math.min(lastIdx, Math.floor(clamped / this.sampleStep));
    const loopN = this.isCircuit ? this.totalLength : lastIdx;
    const idx2 = this.isCircuit ? (idx1 + 1) % loopN : Math.min(lastIdx, idx1 + 1);
    const t = clamped / this.sampleStep - idx1;

    if (idx1 === idx2 || t <= 0.00001) return arr[idx1];
    const idx0 = this.isCircuit ? (idx1 - 1 + loopN) % loopN : Math.max(0, idx1 - 1);
    const idx3 = this.isCircuit ? (idx2 + 1) % loopN : Math.min(lastIdx, idx2 + 1);

    const p0 = arr[idx0];
    const a = arr[idx1];
    const b = arr[idx2];
    const p3 = arr[idx3];

    // C1-continuous Catmull-Rom cubic evaluation eliminates 1.0m polyline facet/slope kinks at high speed
    const t2 = t * t;
    const t3 = t2 * t;
    const catmull = (v0: number, v1: number, v2: number, v3: number): number =>
      0.5 *
      (2 * v1 +
        (-v0 + v2) * t +
        (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 +
        (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
    const catmullDeriv = (v0: number, v1: number, v2: number, v3: number): number =>
      0.5 *
      (-v0 +
        v2 +
        2 * (2 * v0 - 5 * v1 + 4 * v2 - v3) * t +
        3 * (-v0 + 3 * v1 - 3 * v2 + v3) * t2);

    const tx = catmull(p0.trailPos.x, a.trailPos.x, b.trailPos.x, p3.trailPos.x);
    const tz = catmull(p0.trailPos.z, a.trailPos.z, b.trailPos.z, p3.trailPos.z);
    const ledgeY = catmull(p0.ledgeY, a.ledgeY, b.ledgeY, p3.ledgeY);

    const dx = catmullDeriv(p0.trailPos.x, a.trailPos.x, b.trailPos.x, p3.trailPos.x);
    const dz = catmullDeriv(p0.trailPos.z, a.trailPos.z, b.trailPos.z, p3.trailPos.z);
    const dLen = Math.hypot(dx, dz);
    const tangent2D =
      dLen > 1e-5
        ? new THREE.Vector3(dx / dLen, 0, dz / dLen)
        : new THREE.Vector3().lerpVectors(a.tangent2D, b.tangent2D, t).normalize();
    const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);
    const riverRight2D = new THREE.Vector3().lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize();
    const pick = t < 0.5 ? a : b;

    return {
      s: clamped,
      trailPos: new THREE.Vector3(tx, ledgeY, tz),
      tangent2D,
      right2D,
      riverCenter: new THREE.Vector3().lerpVectors(a.riverCenter, b.riverCenter, t),
      riverRight2D,
      riverY: a.riverY + (b.riverY - a.riverY) * t,
      riverHalfWidth: a.riverHalfWidth + (b.riverHalfWidth - a.riverHalfWidth) * t,
      ledgeY,
      halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t,
      slopeTan: a.slopeTan + (b.slopeTan - a.slopeTan) * t,
      curvature: a.curvature + (b.curvature - a.curvature) * t,
      wallSide: pick.wallSide,
      leftBound: pick.leftBound,
      rightBound: pick.rightBound,
      onBridge: pick.onBridge,
      bridgeU: a.bridgeU + (b.bridgeU - a.bridgeU) * t,
      canyonU: pick.canyonU,
      canyonSide: pick.canyonSide,
      tier: pick.tier,
      travelDir: pick.travelDir,
      arcScale: pick.arcScale,
    };
  }

  /** Computes the exact 20m blown-out center gap & emergency launch ramp on a Lap-3 collapsed bridge. */
  getCollapsedBridgeGap(br: BridgeDef): { sRampStart: number; sGapStart: number; sGapEnd: number } {
    const span = br.sEnd - br.sStart;
    const mid = (br.sStart + br.sEnd) * 0.5;
    const halfGap = Math.min(10.0, Math.max(6.5, span * 0.24));
    const sGapStart = mid - halfGap;
    const sGapEnd = mid + halfGap;
    const sRampStart = Math.max(br.sStart + 2, sGapStart - 11.0);
    return { sRampStart, sGapStart, sGapEnd };
  }

  /**
   * Computes exact rideable ground elevation & boundary physics at (s, d) on either branch,
   * accounting for left/right ledges, stacked circuit tiers, bridges, bore tunnels, kickers,
   * strata drop lips, multi-level gap jumps (strict vs forgiving), and collapsed Lap-3 bridges.
   */
  getSurfaceInfo(s: number, d: number, riderY?: number, branch: PathBranch = 'main'): SurfaceQuery {
    const ws = this.wrapS(s);
    const ps = this.samplePath(ws, branch);
    const hw = ps.halfWidth;
    const dw = this.sampleDualWall(this.isCircuit ? (ps.canyonU ?? 0) : ws);
    // Match the exact visual shelf width on BOTH main & alt branches (including Y-fork spur and merge terrace!)
    let extraLeft = 0;
    let extraRight = 0;
    if (!this.isCircuit) {
      if (ps.wallSide === -1) {
        if (branch === 'main') {
          extraRight = dw.leftExtraOuterWidth;
        } else {
          const peel = Math.hypot(ps.trailPos.x - dw.leftPos.x, ps.trailPos.z - dw.leftPos.z);
          extraLeft = peel;
          extraRight = Math.max(0, dw.leftExtraOuterWidth - peel);
        }
      } else if (ps.wallSide === 1) {
        if (branch === 'main') {
          extraLeft = dw.rightExtraInnerWidth;
        } else {
          const peel = Math.hypot(ps.trailPos.x - dw.rightPos.x, ps.trailPos.z - dw.rightPos.z);
          extraRight = peel;
          extraLeft = Math.max(0, dw.rightExtraInnerWidth - peel);
        }
      }
    } else if (this.hasFork && ws >= this.forkZone.sWidenStart - 6 && ws <= this.forkZone.sSplitDecision + 14) {
      const fSide = this.forkZone.forkSide ?? 1;
      const flare = smoothstep(this.forkZone.sWidenStart - 4, this.forkZone.sSplitDecision + 4, ws) * 5.8;
      if (branch === 'main') {
        if (fSide > 0) extraRight = flare;
        else extraLeft = flare;
      } else {
        extraLeft = 3.2;
        extraRight = 3.2;
      }
    }

    // Check active multi-level Jump Crossing (gorge_gap / tier_drop / step_up) and its takeoff kicker lip
    let activeJump: JumpCrossingDef | null = null;
    let takeoffJump: JumpCrossingDef | null = null;
    for (const jc of this.jumpCrossings) {
      if (jc.branch !== branch) continue;
      if (ws >= jc.sTakeoff + 0.7 && ws <= jc.sLand - 1.1) {
        activeJump = jc;
        break;
      }
      if (ws >= jc.sTakeoff - jc.kickerLength && ws < jc.sTakeoff + 0.7) {
        takeoffJump = jc;
        break;
      }
    }

    // Check Lap-3 collapsed rope suspension bridge (exact 20m blown-out middle gap; forgiving mode keeps 2.7m center catwalk!)
    const isCollapsedBridge =
      ps.onBridge !== null && this.collapsedBridgeIds.has(ps.onBridge.id);
    const collapsedGap = isCollapsedBridge && ps.onBridge ? this.getCollapsedBridgeGap(ps.onBridge) : null;
    const inCollapsedGap =
      collapsedGap !== null && ws >= collapsedGap.sGapStart && ws <= collapsedGap.sGapEnd;
    const collapsedBridgeOpenGap =
      inCollapsedGap && (!this.forgivingGaps || Math.abs(d) > 1.35);
    const collapsedEmergencyRamp =
      collapsedGap !== null && !this.forgivingGaps && ws >= collapsedGap.sRampStart && ws < collapsedGap.sGapStart;

    if ((activeJump && !activeJump.hasBailout) || collapsedBridgeOpenGap) {
      const chasmFloor = activeJump
        ? Math.min(activeJump.yTakeoff, activeJump.yLand) - 28
        : ps.riverY - 2;
      // Linear shelf gaps (side_chasm, step_up) carve the trail deck while the hero cliff wall remains solid beside it;
      // preserve the cliff-side wall boundary so airborne riders deflect off the cliff instead of flying through it!
      const keepWall = !collapsedBridgeOpenGap && ps.wallSide !== 0;
      const gapLeftBound: BoundaryType = keepWall && ps.leftBound === 'wall' ? 'wall' : 'drop';
      const gapRightBound: BoundaryType = keepWall && ps.rightBound === 'wall' ? 'wall' : 'drop';
      return {
        groundY: chasmFloor,
        ledgeY: ps.ledgeY,
        slopeTan: ps.slopeTan,
        isOnLedge: false,
        isKicker: false,
        isDropLip: false,
        halfWidth: hw,
        minLedgeD: -(hw + (gapLeftBound === 'wall' ? 1.15 : 0.2)),
        maxLedgeD: hw + (gapRightBound === 'wall' ? 1.15 : 0.2),
        leftWallMargin: gapLeftBound === 'wall' ? 0.30 : 0.42,
        rightWallMargin: gapRightBound === 'wall' ? 0.30 : 0.42,
        wallSide: keepWall ? ps.wallSide : 0,
        leftBound: gapLeftBound,
        rightBound: gapRightBound,
        onBridgeStyle: null,
        isPit: false,
        isGapAir: true,
        activeJump,
      };
    }

    // Exact 1:1 visual boundary padding:
    // - Drop edges: 0.18m on canyon ledges, 0.42m on natural rock arches, 0.05m on rope bridge decks.
    // - Wall edges: match CanyonTerrainKernel cliff toe (+1.15m) on open cliffs and RockTunnel inner skins
    //   inside tunnels/caves/bores, with a smooth 6m portal funnel into bore apertures.
    const effHW = inCollapsedGap && this.forgivingGaps ? Math.min(hw, 1.35) : hw;
    const dropPad = ps.onBridge ? (ps.onBridge.style === 'rock_arch' ? 0.42 : 0.05) : 0.18;
    const roof = ps.onBridge ? null : this.roofAt(ws, branch);
    let boreBlend = 0;
    if (!ps.onBridge) {
      for (const t of this.layout.tunnels) {
        if ((t.branch ?? 'main') !== branch) continue;
        if (t.style !== 'bore' && t.style !== 'bore_gallery') continue;
        const enter = smoothstep(t.sStart - 6, t.sStart + 0.5, ws);
        const exit = 1 - smoothstep(t.sEnd - 0.5, t.sEnd + 6, ws);
        boreBlend = Math.max(boreBlend, enter * exit);
      }
    }
    const wallExtentForSide = (side: -1 | 1): { pad: number; margin: number } => {
      // Open canyon cliff toe sits at effHW + 1.15m and slopes outward (~68 deg) to ~effHW + 1.56m at bar height;
      // 0.30m bike-center margin from the cliff toe puts tires on the berm and bars right against the rock face.
      const openPad = 1.15;
      const openMargin = 0.30;
      if (boreBlend > 0.001) {
        // Bore / bore_gallery inner rock walls sit at effHW + 0.12m (vertical), so bike half-width margin is 0.42m.
        const pad = openPad + (0.12 - openPad) * boreBlend;
        const margin = openMargin + (0.42 - openMargin) * boreBlend;
        return { pad, margin };
      }
      if (roof && roof.style === 'hall') {
        // Dressed stone side-aisle balustrades bound Chambers I & III cleanly on BOTH sides
        return { pad: 0.25, margin: 0.42 };
      }
      if (roof && ps.wallSide !== side) {
        // Gorge-side rock wall of a closed tunnel, cave, or Serpent Slot canyon
        if (roof.style === 'tunnel') return { pad: -0.05, margin: 0.42 };
        if (roof.style === 'cave') return { pad: 0.45, margin: 0.42 };
        if (roof.style === 'slot') return { pad: 0.18, margin: 0.42 };
      }
      return { pad: openPad, margin: openMargin };
    };
    const leftWallExt = ps.leftBound === 'wall' ? wallExtentForSide(-1) : { pad: dropPad, margin: 0.42 };
    const rightWallExt = ps.rightBound === 'wall' ? wallExtentForSide(1) : { pad: dropPad, margin: 0.42 };
    const minLedgeD = -(effHW + leftWallExt.pad) - extraLeft;
    const maxLedgeD = effHW + rightWallExt.pad + extraRight;

    let groundY = ps.ledgeY;
    let slopeTan = ps.slopeTan;
    let isKicker = false;
    let isDropLip = false;

    if (activeJump && activeJump.hasBailout && !this.isCircuit) {
      // Forgiving mode: flat timber catwalk chord connecting takeoff lip to landing apron cleanly over the chasm
      const span = Math.max(1, activeJump.sLand - activeJump.sTakeoff);
      const uCat = Math.max(0, Math.min(1, (ws - activeJump.sTakeoff) / span));
      groundY = activeJump.yTakeoff + (activeJump.yLand - activeJump.yTakeoff) * uCat;
      slopeTan = (activeJump.yLand - activeJump.yTakeoff) / span;
    } else if (takeoffJump && !takeoffJump.hasBailout) {
      // Dedicated clean upward kicker ramp leading into a multi-level jump (immune to chord plunge past sTakeoff!)
      const uRamp = Math.max(0, Math.min(1, (ws - (takeoffJump.sTakeoff - takeoffJump.kickerLength)) / Math.max(1, takeoffJump.kickerLength)));
      const rampY = takeoffJump.kickerHeight * Math.pow(uRamp, 1.6);
      const rampSlope =
        (takeoffJump.kickerHeight * 1.6 * Math.pow(Math.max(uRamp, 0.08), 0.6)) /
        Math.max(1, takeoffJump.kickerLength);
      groundY = takeoffJump.yTakeoff + rampY;
      slopeTan = Math.max(takeoffJump.kind === 'step_up' ? 0.42 : 0.24, rampSlope);
      isKicker = true;
    } else if (collapsedEmergencyRamp && collapsedGap) {
      // Torn timber launch ramp right before the 20m Lap-3 broken-bridge gap!
      const rampLen = Math.max(6, collapsedGap.sGapStart - collapsedGap.sRampStart);
      const uRamp = Math.max(0, Math.min(1, (ws - collapsedGap.sRampStart) / rampLen));
      groundY += 2.8 * Math.pow(uRamp, 1.6);
      slopeTan = Math.max(0.32, ps.slopeTan + (2.8 * 1.6 * Math.pow(Math.max(uRamp, 0.08), 0.6)) / rampLen);
      isKicker = true;
    } else if (ps.onBridge) {
      if (ps.onBridge.style === 'rope_suspension') {
        // Subtle rhythmic timber-plank rumble across tightly-spaced suspension deck (~33cm pitch)
        groundY += Math.sin(ws * 19.5) * 0.008;
      } else {
        // Slight natural camber crown across wind-carved sandstone arch
        const crownLat = Math.min(1, Math.abs(d) / Math.max(0.5, effHW));
        groundY -= crownLat * crownLat * 0.14;
      }
    } else if (d >= minLedgeD - 0.15 && d <= maxLedgeD + 0.15) {
      const trestle = branch === 'main' ? this.trestleAt(ws) : null;
      const inHall = branch === 'main' && this.hallAt(ws) !== null;
      if (trestle) {
        // Timber mining trestle: twin iron rails are dead-smooth; plank decking adds subtle timber rumble
        const railD = trestle.railSide * (effHW - 1.35);
        if (Math.abs(d - railD) > 0.85) {
          groundY += Math.sin(ws * 17.5) * 0.008;
        }
      } else if (inHall) {
        // Ancient dressed-stone causeway & viaduct flags: dead-flat & fast
      } else {
        const edgeFrac = Math.min(1.1, Math.abs(d) / Math.max(1, effHW));
        groundY += this.noise.noise2D(ws * 0.35, d * 0.4) * 0.06 * edgeFrac;
        groundY += this.relief.height(ws, d, effHW, branch);
        slopeTan += (this.relief.height(ws + 0.6, d, effHW, branch) - this.relief.height(ws - 0.6, d, effHW, branch)) / 1.2;
        if (branch === 'main' && (this.layout.banks.length > 0 || this.layout.fords.length > 0)) {
          groundY += this.trailShape(ws, d);
          slopeTan += (this.trailShape(ws + 0.5, d) - this.trailShape(ws - 0.5, d)) / 1;
        }
        // Match visual inner cliff-toe dirt berm 1:1 with CanyonTerrainKernel via evalInnerBerm
        if (boreBlend < 0.5 && ps.wallSide === -1) {
          groundY += evalInnerBerm(d, effHW, -1);
        } else if (boreBlend < 0.5 && ps.wallSide === 1) {
          groundY += evalInnerBerm(d, effHW, 1);
        }
      }
    }

    // Check strata drop overhang lips (only on active branch)
    if (!ps.onBridge) {
      for (const dr of this.drops) {
        if (dr.branch !== branch) continue;
        if (ws >= dr.sLipStart && ws <= dr.sLipEnd && d >= minLedgeD - 0.15 && d <= maxLedgeD + 0.15) {
          const lipU = (ws - dr.sLipStart) / (dr.sLipEnd - dr.sLipStart);
          const lipY = dr.yUpper - lipU * 0.35;
          if (riderY === undefined || riderY >= lipY - 1.4) {
            groundY = lipY;
            slopeTan = -0.14;
            isDropLip = true;
            break;
          }
        }
      }
    }

    // Check kickers (branch-aware)
    if (!isDropLip && !isKicker) {
      for (const k of this.kickers) {
        if (k.branch !== branch) continue;
        if (ws >= k.sStart && ws <= k.sEnd && Math.abs(d - k.dCenter) <= k.halfWidth) {
          const u = (ws - k.sStart) / k.length;
          const rampY = k.height * Math.pow(u, 1.68);
          const rampSlope = (k.height * 1.68 * Math.pow(Math.max(u, 0.02), 0.68)) / k.length;
          groundY += rampY;
          slopeTan += rampSlope;
          isKicker = true;
          break;
        }
      }
    }

    const pit = branch === 'main' && !ps.onBridge && !isKicker ? this.pitDepth(ws, d) : 0;
    groundY -= pit;

    const isOnLedge = d >= minLedgeD && d <= maxLedgeD;

    // Off-edge behavior generalized for Left Wall, Right Wall, and Open Gorge Bridges!
    if (d < minLedgeD) {
      const over = minLedgeD - d;
      if (ps.leftBound === 'wall') {
        groundY = ps.ledgeY + over * 3.8;
      } else {
        groundY = Math.max(ps.riverY - 1.5, ps.ledgeY - over * 4.6);
        slopeTan = -0.65;
      }
    } else if (d > maxLedgeD) {
      const over = d - maxLedgeD;
      if (ps.rightBound === 'wall') {
        groundY = ps.ledgeY + over * 3.8;
      } else {
        groundY = Math.max(ps.riverY - 1.5, ps.ledgeY - over * 4.6);
        slopeTan = -0.65;
      }
    }

    return {
      groundY,
      ledgeY: ps.ledgeY,
      slopeTan,
      isOnLedge,
      isKicker,
      isDropLip,
      halfWidth: effHW,
      minLedgeD,
      maxLedgeD,
      leftWallMargin: leftWallExt.margin,
      rightWallMargin: rightWallExt.margin,
      wallSide: ps.wallSide,
      leftBound: ps.leftBound,
      rightBound: ps.rightBound,
      onBridgeStyle: ps.onBridge ? ps.onBridge.style : null,
      isPit: pit > 1,
      isGapAir: false,
      activeJump: null,
    };
  }

  /** Converts (s, d, y) into 3D world coordinates on the given branch */
  toWorld(s: number, d: number, y: number, branch: PathBranch = 'main'): THREE.Vector3 {
    const ps = this.samplePath(s, branch);
    return new THREE.Vector3(
      ps.trailPos.x + ps.right2D.x * d,
      y,
      ps.trailPos.z + ps.right2D.z * d
    );
  }
}
