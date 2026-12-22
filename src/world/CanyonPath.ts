import * as THREE from 'three';
import { ROUTE_CHARACTERS, pickWeighted, type RouteCharacter } from './BiomeRoute';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';
import {
  CanyonShapeId,
  CanyonTheme,
  CircuitArchetype,
  createCanyonTheme,
  ElevationProfileId,
  LinearArchetype,
  resolveCircuitArchetype,
  hasOwnRoute,
  resolveLinearArchetype,
  routeSeed,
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
  JumpCrossingKind,
  PortalCutoutDef,
} from './CircuitBuilder';
import { BoostPadDef, computeStuntArcLength, evalStuntArchWeight, evalStuntFrame, StuntDef } from './StuntTrack';

export type { CircuitMonolithDef, JumpCrossingDef, PortalCutoutDef } from './CircuitBuilder';
export type { BoostPadDef, StuntDef, StuntKind } from './StuntTrack';

/** Shared cliff-toe dirt berm height (m) so terrain mesh, physics, and loose stones agree 1:1. */
/**
 * Vertical speed `BikePhysics` gives a grounded bike leaving a gap lip at `speed` (before any pre-load pop and before
 * taking the larger of this and its speed up the lip). `kind` null is a broken bridge's emergency ramp.
 */
export function gapLaunchVy(kind: JumpCrossingKind | null, speed: number): number {
  const launchTan = kind === 'step_up' ? 0.56 : kind === 'gorge_gap' ? 0.36 : kind === 'tier_drop' ? 0.25 : 0.42;
  const lipBoost = kind === 'step_up' ? 2.4 : kind === null ? 2.6 : 0.8;
  return speed * launchTan + lipBoost;
}

/** Gravity of the bike's ballistic flight in `BikePhysics`. */
export const BIKE_GRAVITY = 23.5;

/** Fastest a run-up boost pad is set to: the bike's ordinary top speed (`MAX_SPEED` in `BikePhysics`). */
const MAX_RUN_UP_SPEED = 36.15;

/**
 * Slowest grounded speed that carries a bike from a jump's lip (at `lipSlope`, the lip's true gradient per world
 * metre) across `gapMetres` of world distance to the landing deck's height at `sLand`, with no pre-load pop. Infinity
 * when even `maxSpeed` falls short. `CanyonPath.jumpClearSpeedOf` fills in the slope and distance from the baked path.
 */
export function jumpClearSpeed(jc: JumpCrossingDef, lipSlope: number, maxSpeed = 40, gapMetres = jc.sLand - jc.sTakeoff): number {
  const gap = Math.max(0.5, gapMetres);
  const clears = (v: number): boolean => {
    const vy = Math.max(v * lipSlope, gapLaunchVy(jc.kind, v));
    const t = gap / v;
    return jc.yTakeoff + jc.kickerHeight + vy * t - 0.5 * BIKE_GRAVITY * t * t >= jc.yLand;
  };
  if (!clears(maxSpeed)) return Infinity;
  let lo = 4;
  let hi = maxSpeed;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (clears(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

export function evalInnerBerm(lat: number, hw: number, wallSide: -1 | 1): number {
  const toWall = (lat * wallSide) / Math.max(1, hw);
  if (toWall <= 0.72) return 0;
  const t = Math.min(1.25, (toWall - 0.72) / 0.28);
  return Math.pow(t, 1.6) * 0.32;
}

export type PathBranch = 'main' | 'alt';
export type BoundaryType = 'wall' | 'drop' | 'railing';
export type BridgeStyle = 'rope_suspension' | 'rock_arch';

export type ForkKind = 'standard_bridge' | 'long_duel' | 'double_cross' | 'tunnel_shortcut';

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
  /** True for dramatic wide-chasm high-altitude suspension bridges with gentler headland pinching. */
  wideSpan?: boolean;
}

export interface ForkZoneDef {
  sWidenStart: number;
  sSplitDecision: number;
  sMergeEnd: number;
  /** Which side (+1 right, -1 left) the alt branch peels toward at the Y-fork. Default +1. */
  forkSide?: -1 | 1;
  /** Fork topology archetype on linear runs. */
  kind?: ForkKind;
  /** Which canyon wall the fork leaves from (-1 left, +1 right) on linear runs. */
  fromSide?: -1 | 1;
  /** Which canyon wall the alt branch crosses to (-1 left, +1 right) on linear runs (same as fromSide on tunnel_shortcut). */
  toSide?: -1 | 1;
  /** Optional bridge taking the alt branch across the gorge (null on tunnel-only forks). */
  forkBridge?: BridgeDef | null;
  /** Main-line bridge that crosses to rejoin the alt branch on standard_bridge / long_duel forks. */
  mergeBridge?: BridgeDef | null;
  /** Second alt-branch bridge bringing the rider back to main's wall on double_cross forks. */
  returnBridge?: BridgeDef | null;
  /** Cliff-bore tunnel span on tunnel_shortcut forks. */
  tunnelZone?: { sStart: number; sEnd: number } | null;
  /** Chord length over s span of a tunnel_shortcut (< 1 = genuine shortcut). A layout figure: physics reads `PathSample.arcScale`. */
  arcScale?: number;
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
  /** Circuit metadata: canyon spine coordinate u, world wall side, vertical tier (0=low, 1=high), travel direction. */
  canyonU?: number;
  canyonSide?: -1 | 0 | 1;
  tier?: 0 | 1;
  travelDir?: 1 | -1;
  /**
   * World metres of trail per unit of s here (floored at 0.45). On linear runs s follows the canyon, so a bridge's
   * deck can run 2-3.7x its s span; anything that moves or measures in metres along s divides by this. Baked as the
   * centred difference of `trailPos`; between samples it is the Catmull-Rom pace of the interpolated position, so the
   * bike's world speed matches `speed` exactly.
   */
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
  leftExtraCliffWidth?: number;
  leftShelfWeight: number;
  /** Right (+riverRight) canyon wall ledge center, elevation, halfWidth, and active trail blend (0..1) */
  rightPos: THREE.Vector3;
  rightY: number;
  rightHalfWidth: number;
  rightExtraInnerWidth: number;
  rightExtraCliffWidth?: number;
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

/** Fastest take-off (m/s) a side-chasm gap may ask for: a boosted run-up reaches the lip at about 34. */
const MAX_GAP_SPEED = 31;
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

interface WidthWave {
  center: number;
  halfWidth: number;
  /** Positive opens a wide sunlit amphitheater basin; negative squeezes into dramatic gorge narrows. */
  delta: number;
  side: -1 | 0 | 1;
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

export type ElevationTierId = 'shallow_gorge' | 'classic_canyon' | 'high_skyway' | 'mega_gorge';

interface ShelfFlare {
  leftPosX: number;
  leftPosZ: number;
  leftExtraOuterWidth: number;
  leftExtraCliffWidth: number;
  rightPosX: number;
  rightPosZ: number;
  rightExtraInnerWidth: number;
  rightExtraCliffWidth: number;
}

/** An empty query for `CanyonPath.getSurfaceInfoInto` to fill. */
export function createSurfaceQuery(): SurfaceQuery {
  return {
    groundY: 0,
    ledgeY: 0,
    slopeTan: 0,
    isOnLedge: false,
    isKicker: false,
    isDropLip: false,
    halfWidth: 0,
    minLedgeD: 0,
    maxLedgeD: 0,
    leftWallMargin: 0,
    rightWallMargin: 0,
    wallSide: 0,
    leftBound: 'drop',
    rightBound: 'drop',
    onBridgeStyle: null,
    isPit: false,
    isGapAir: false,
    activeJump: null,
  };
}

const wallExtent = { pad: 0, margin: 0 };

function setWallExtent(pad: number, margin: number): typeof wallExtent {
  wallExtent.pad = pad;
  wallExtent.margin = margin;
  return wallExtent;
}

/** Wall padding past the trail half-width and bike-centre margin for one side; the result is shared, read it at once. */
function wallExtentForSide(
  side: -1 | 1,
  wallSide: -1 | 0 | 1,
  roofStyle: RoofZone['style'] | null,
  boreBlend: number
): typeof wallExtent {
  // Open canyon cliff toe sits at effHW + 1.15m and slopes outward (~68 deg) to ~effHW + 1.56m at bar height;
  // 0.30m bike-center margin from the cliff toe puts tires on the berm and bars right against the rock face.
  const openPad = 1.15;
  const openMargin = 0.30;
  if (boreBlend > 0.001) {
    // Bore / bore_gallery inner rock walls sit at effHW + 0.12m (vertical), so bike half-width margin is 0.42m.
    const pad = openPad + (0.12 - openPad) * boreBlend;
    const margin = openMargin + (0.42 - openMargin) * boreBlend;
    return setWallExtent(pad, margin);
  }
  if (roofStyle === 'hall') {
    // Dressed stone side-aisle balustrades bound Chambers I & III cleanly on BOTH sides
    return setWallExtent(0.25, 0.42);
  }
  if (roofStyle !== null && wallSide !== side) {
    // Gorge-side rock wall of a closed tunnel, cave, or Serpent Slot canyon
    if (roofStyle === 'tunnel') return setWallExtent(-0.05, 0.42);
    if (roofStyle === 'cave') return setWallExtent(0.45, 0.42);
    if (roofStyle === 'slot') return setWallExtent(0.18, 0.42);
  }
  return setWallExtent(openPad, openMargin);
}

/** An empty sample for `CanyonPath.samplePathInto` to fill. */
export function createPathSample(): PathSample {
  return {
    s: 0,
    trailPos: new THREE.Vector3(),
    tangent2D: new THREE.Vector3(),
    right2D: new THREE.Vector3(),
    riverCenter: new THREE.Vector3(),
    riverRight2D: new THREE.Vector3(),
    riverY: 0,
    riverHalfWidth: 0,
    ledgeY: 0,
    halfWidth: 0,
    slopeTan: 0,
    curvature: 0,
    wallSide: 0,
    leftBound: 'drop',
    rightBound: 'drop',
    onBridge: null,
    bridgeU: 0,
    canyonU: undefined,
    canyonSide: undefined,
    tier: undefined,
    travelDir: undefined,
    arcScale: undefined,
  };
}

function copyPathSample(src: PathSample, out: PathSample): PathSample {
  out.s = src.s;
  out.trailPos.copy(src.trailPos);
  out.tangent2D.copy(src.tangent2D);
  out.right2D.copy(src.right2D);
  out.riverCenter.copy(src.riverCenter);
  out.riverRight2D.copy(src.riverRight2D);
  out.riverY = src.riverY;
  out.riverHalfWidth = src.riverHalfWidth;
  out.ledgeY = src.ledgeY;
  out.halfWidth = src.halfWidth;
  out.slopeTan = src.slopeTan;
  out.curvature = src.curvature;
  out.wallSide = src.wallSide;
  out.leftBound = src.leftBound;
  out.rightBound = src.rightBound;
  out.onBridge = src.onBridge;
  out.bridgeU = src.bridgeU;
  out.canyonU = src.canyonU;
  out.canyonSide = src.canyonSide;
  out.tier = src.tier;
  out.travelDir = src.travelDir;
  out.arcScale = src.arcScale;
  return out;
}

function catmullRom(v0: number, v1: number, v2: number, v3: number, t: number, t2: number, t3: number): number {
  return 0.5 * (2 * v1 + (-v0 + v2) * t + (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 + (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
}

function catmullRomDeriv(v0: number, v1: number, v2: number, v3: number, t: number, t2: number): number {
  return 0.5 * (-v0 + v2 + 2 * (2 * v0 - 5 * v1 + 4 * v2 - v3) * t + 3 * (-v0 + 3 * v1 - 3 * v2 + v3) * t2);
}

/** World metres per unit s of the Catmull-Rom trail between samples `a` and `b` (see `PathSample.arcScale`). */
function catmullPace(p0: PathSample, a: PathSample, b: PathSample, p3: PathSample, t: number, step: number): number {
  const t2 = t * t;
  const dx = catmullRomDeriv(p0.trailPos.x, a.trailPos.x, b.trailPos.x, p3.trailPos.x, t, t2);
  const dz = catmullRomDeriv(p0.trailPos.z, a.trailPos.z, b.trailPos.z, p3.trailPos.z, t, t2);
  return Math.max(0.45, Math.hypot(dx, dz) / step);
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
  readonly canyonShape: CanyonShapeId;
  readonly elevationProfile: ElevationProfileId;
  readonly elevationTier: ElevationTierId;
  /** Seed-varied upper/start elevation (m) on descents (or top rim elevation on climbs). */
  readonly startElevation: number;
  /** Seed-varied lower/finish elevation (m) on descents (or bottom start elevation on climbs). */
  readonly finishElevation: number;
  /** Upper bound (m) for CPU/GPU stratigraphic rock banding on this world. */
  readonly strataMaxY: number;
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
  /** Scratch samples owned by `getSurfaceInfo`, `toWorld` and `trailShape` (none of them calls another's while reading it). */
  private readonly surfaceSample = createPathSample();
  private readonly shapeSample = createPathSample();
  private readonly kickerProfile = { y: 0, slopeTan: 0 };
  private readonly collapsedGapCache = new Map<BridgeDef, { sRampStart: number; sGapStart: number; sGapEnd: number }>();
  private readonly toWorldSample = createPathSample();
  private readonly shelfFlare: ShelfFlare = {
    leftPosX: 0,
    leftPosZ: 0,
    leftExtraOuterWidth: 0,
    leftExtraCliffWidth: 0,
    rightPosX: 0,
    rightPosZ: 0,
    rightExtraInnerWidth: 0,
    rightExtraCliffWidth: 0,
  };
  readonly boostPads: BoostPadDef[] = [];
  readonly portals: PortalCutoutDef[] = [];
  readonly monoliths: CircuitMonolithDef[] = [];
  readonly mutatingBridgeId: number | null;
  readonly lap2RockfallS: number | null;
  /** Bridges whose decks have collapsed (on Circuit Lap 3 OR pre-collapsed on linear Bridges-Out/Abyss/Cataclysm runs). */
  readonly collapsedBridgeIds = new Set<number>();
  /** Linear-run bridges that are already broken when the run starts; `resetCollapsedBridges()` puts them back. */
  private readonly preCollapsedBridgeIds: number[] = [];
  /**
   * Linear-run bridges whose whole deck fell during this run (`BridgeCollapse`): open air from end to end, so riders
   * further back and respawns no longer cross planks that are gone. `resetCollapsedBridges()` stands them up again.
   */
  readonly brokenDeckIds = new Set<number>();
  /** Destructible quarry barricades whose TNT barrels have been detonated during this run. */
  readonly breachedBarricades = new Set<number>();
  /** Macro up-and-down ridge/basin swells on linear runs so longer runs can climb back up and plunge again. */
  private readonly elevationWaves: ElevationWave[] = [];
  /** Seed-varied amphitheater basins & tight slot narrows modulating canyon wall retreat along the run. */
  private readonly widthWaves: WidthWave[] = [];
  /** Pre-integrated 2D river centerline & signed curvature along s = 0..totalLength (supports doglegs, S-gorges, horseshoes!). */
  private readonly riverSpineXZ: { x: number; z: number; curv: number }[] = [];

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
  readonly forkZones: ForkZoneDef[] = [];
  readonly forkZone: ForkZoneDef;
  readonly kickers: KickerDef[] = [];
  readonly drops: DropDef[] = [];
  readonly encounters: EncounterDef[] = [];
  readonly layout!: RunLayout;
  readonly turns: TurnDef[] = [];
  /** Safe lines by lap (index lap - 1, capped at the last lap that adds hazards, e.g. the Lap 2 rockfall). */
  private readonly safeLineTables: (Float32Array | undefined)[] = [];
  private safeLineLastLap = 0;

  private readonly riverCache: { x: number; z: number; y: number; hw: number }[] = [];
  private readonly isCanonicalSeed: boolean;
  /** Set when the biome draws its own linear route instead of the seed's usual one. */
  private readonly character: RouteCharacter | null = null;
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
      this.canyonShape = 'classic_meander';
      this.elevationProfile = 'terraced';
      this.elevationTier = 'classic_canyon';
      this.startElevation = START_ELEVATION;
      this.finishElevation = FINISH_ELEVATION;
      this.strataMaxY = 595.0;
      this.runModifier = 'none';
      this.startSide = -1;
      const seed = `${routeSeed(canyonSeed, this.theme.biomeId)}-CIRCUIT-${archetype.toUpperCase()}`;
      this.seed = seed;
      this.rng = new SeededRandom(seed);
      this.noise = new SimplexNoise(`${seed}-path`);
      this.isCanonicalSeed = false;

      const built = buildCircuitPath(
        archetype,
        this.rng,
        this.noise,
        this.theme,
        this.forgivingGaps,
        new SeededRandom(`${seed}-variety`)
      );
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
      if (built.hasFork) {
        this.forkZones.push({
          ...built.forkZone,
          forkBridge: built.forkBridge,
        });
      }
      this.jumpCrossings.push(...built.jumpCrossings);
      this.portals.push(...built.portals);
      this.monoliths.push(...built.monoliths);
      this.layout = built.layout;
      this.kickers.push(...built.kickers);
      this.drops.push(...built.drops);
      this.encounters.push(...built.encounters);
      this.boostPads.push(...built.layout.boostPads);
      this.resolveStunts(
        this.samples.map((ps) => new THREE.Vector3(ps.trailPos.x, ps.ledgeY, ps.trailPos.z)),
        (at) => this.samples[Math.max(0, Math.min(this.samples.length - 1, Math.round(at)))].wallSide,
        false
      );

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
    const ownSeed = routeSeed(canyonSeed, this.theme.biomeId);
    const seed = this.climbs ? `${ownSeed}-CLIMB` : ownSeed;
    this.character = hasOwnRoute(canyonSeed, this.theme.biomeId) ? ROUTE_CHARACTERS[this.theme.biomeId] : null;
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
      : Math.round(
          Math.max(
            MIN_RUN_LENGTH,
            Math.min(MAX_RUN_LENGTH, lengthRng.range(MIN_RUN_LENGTH, MAX_RUN_LENGTH) * (this.character?.length ?? 1))
          ) / 10
        ) * 10;
    this.canyonLength = this.totalLength;

    const layoutRng = new SeededRandom(`${seed}-layout-v3-${this.linearArchetype ?? 'base'}`);

    // Seeded starting canyon wall: 50% of runs begin on the Right Wall (cliff on right, gorge on left)!
    this.startSide = this.isCanonicalSeed || this.isGlider ? -1 : layoutRng.chance(0.5) ? -1 : 1;

    // Seeded macro elevation range (startElevation..finishElevation), profile, canyon spine silhouette & modifier
    if (this.isCanonicalSeed) {
      this.canyonShape = 'classic_meander';
      this.elevationProfile = 'terraced';
      this.elevationTier = 'classic_canyon';
      this.startElevation = START_ELEVATION;
      this.finishElevation = FINISH_ELEVATION;
      this.strataMaxY = 595.0;
      this.runModifier = 'none';
    } else if (this.isGlider) {
      this.canyonShape = 'classic_meander';
      this.elevationProfile = 'terraced';
      this.runModifier = 'none';
      const isMountain = this.theme.biomeId === 'himalaya' || this.theme.biomeId === 'alpine_gorge';
      this.finishElevation = Math.round(layoutRng.range(10, 40));
      this.startElevation = Math.round(
        isMountain ? layoutRng.range(580, 1020) : layoutRng.range(480, 840)
      );
      this.elevationTier = this.startElevation >= 680 ? 'mega_gorge' : 'classic_canyon';
      this.strataMaxY = Math.max(260, this.startElevation + 60);
    } else {
      // Seed-varied elevation regime: shallow intimate gorges (~165-330m), classic canyons (~390-620m),
      // high rim-to-overlook skyways (finishing 110-310m above the river!), and colossal 640-1080m mega-gorges!
      const isMountain = this.theme.biomeId === 'himalaya' || this.theme.biomeId === 'alpine_gorge';
      const isBadlands = this.theme.biomeId === 'bryce' || this.theme.biomeId === 'painted';
      const maxVertGrade = this.climbs ? 0.275 : 0.36;
      const maxSafeVert = Math.max(150, Math.round(this.totalLength * maxVertGrade));
      const canMega = this.totalLength >= 2400 && maxSafeVert >= 560;
      const tierRoll = layoutRng.next();
      let tier: ElevationTierId;
      if (isMountain) {
        tier =
          tierRoll < 0.14
            ? 'shallow_gorge'
            : tierRoll < 0.34
              ? 'classic_canyon'
              : tierRoll < 0.62
                ? 'high_skyway'
                : canMega
                  ? 'mega_gorge'
                  : 'high_skyway';
      } else if (isBadlands) {
        tier =
          tierRoll < 0.30
            ? 'shallow_gorge'
            : tierRoll < 0.58
              ? 'classic_canyon'
              : tierRoll < 0.82
                ? 'high_skyway'
                : canMega
                  ? 'mega_gorge'
                  : 'classic_canyon';
      } else {
        tier =
          tierRoll < 0.24
            ? 'shallow_gorge'
            : tierRoll < 0.50
              ? 'classic_canyon'
              : tierRoll < 0.74
                ? 'high_skyway'
                : canMega
                  ? 'mega_gorge'
                  : 'classic_canyon';
      }
      this.elevationTier = tier;

      let sElev: number;
      let fElev: number;
      if (tier === 'shallow_gorge') {
        fElev = Math.round(layoutRng.range(10, 32));
        const rawDrop = layoutRng.range(145, 315);
        sElev = Math.round(fElev + Math.min(maxSafeVert, rawDrop));
      } else if (tier === 'classic_canyon') {
        fElev = Math.round(layoutRng.range(10, 26));
        const rawDrop = layoutRng.range(380, 605);
        sElev = Math.round(fElev + Math.min(maxSafeVert, rawDrop));
      } else if (tier === 'high_skyway') {
        // Finishes perched on a dramatic mid-canyon overlook high above the river!
        fElev = Math.round(layoutRng.range(115, 310));
        const rawDrop = layoutRng.range(260, isMountain ? 680 : 560);
        const capTop = isMountain ? 1040 : 880;
        sElev = Math.round(Math.min(capTop, fElev + Math.min(maxSafeVert, rawDrop)));
      } else {
        // mega_gorge: massive snowline/plateau-to-river plunge
        fElev = Math.round(layoutRng.range(10, 85));
        const rawTop = isMountain ? layoutRng.range(720, 1080) : layoutRng.range(640, 880);
        sElev = Math.round(Math.min(rawTop, fElev + maxSafeVert));
      }
      this.finishElevation = fElev;
      this.startElevation = Math.max(fElev + 130, sElev);
      this.strataMaxY = Math.max(250, this.startElevation + 60);

      const shapeRoll = layoutRng.next();
      if (this.character) {
        this.canyonShape = pickWeighted(layoutRng, this.character.shapes);
      } else if (this.linearArchetype === 'switchback_pass') {
        this.canyonShape =
          shapeRoll < 0.30
            ? 's_gorge'
            : shapeRoll < 0.56
              ? 'horseshoe'
              : shapeRoll < 0.80
                ? 'dogleg'
                : 'classic_meander';
      } else if (this.linearArchetype === 'stunt_canyon') {
        this.canyonShape =
          shapeRoll < 0.28
            ? 'straight_slot'
            : shapeRoll < 0.52
              ? 'dogleg'
              : shapeRoll < 0.74
                ? 'classic_meander'
                : shapeRoll < 0.88
                  ? 's_gorge'
                  : 'horseshoe';
      } else {
        this.canyonShape =
          shapeRoll < 0.20
            ? 'classic_meander'
            : shapeRoll < 0.42
              ? 'dogleg'
              : shapeRoll < 0.64
                ? 's_gorge'
                : shapeRoll < 0.84
                  ? 'horseshoe'
                  : 'straight_slot';
      }

      // Balanced 6-profile elevation distribution across all archetypes (terraced, rim_hugger, early_plunge, rollercoaster, staircase, double_valley)
      const epRoll = layoutRng.next();
      if (this.character) {
        this.elevationProfile = pickWeighted(layoutRng, this.character.profiles);
      } else if (this.linearArchetype === 'river_slalom') {
        this.elevationProfile =
          epRoll < 0.34
            ? 'early_plunge'
            : epRoll < 0.58
              ? 'double_valley'
              : epRoll < 0.76
                ? 'rollercoaster'
                : epRoll < 0.90
                  ? 'staircase'
                  : 'terraced';
      } else if (this.linearArchetype === 'stunt_canyon' || this.linearArchetype === 'cataclysm') {
        this.elevationProfile =
          epRoll < 0.24
            ? 'rollercoaster'
            : epRoll < 0.46
              ? 'staircase'
              : epRoll < 0.66
                ? 'double_valley'
                : epRoll < 0.84
                  ? 'rim_hugger'
                  : 'early_plunge';
      } else if (this.linearArchetype === 'abyss_crossings') {
        this.elevationProfile =
          epRoll < 0.28
            ? 'rim_hugger'
            : epRoll < 0.50
              ? 'staircase'
              : epRoll < 0.70
                ? 'double_valley'
                : epRoll < 0.86
                  ? 'terraced'
                  : 'rollercoaster';
      } else {
        this.elevationProfile =
          epRoll < 0.17
            ? 'terraced'
            : epRoll < 0.34
              ? 'rim_hugger'
              : epRoll < 0.51
                ? 'early_plunge'
                : epRoll < 0.68
                  ? 'rollercoaster'
                  : epRoll < 0.84
                    ? 'staircase'
                    : 'double_valley';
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

    // 1. Pre-integrate the 2D macro canyon river spine (classic meander, dogleg, S-gorge, horseshoe bend, or straight slot)
    this.bakeRiverCenterline(layoutRng);

    // 2. Plan asymmetric canyon width basins / slot narrows so canyon silhouette opens & pinches organically
    if (!this.isCanonicalSeed) {
      this.planWidthWaves(layoutRng);
    }

    // 3. Seed-varied crossing & Y-fork sequence: forks can arrive early, mid-run, or late (after mandatory crossings),
    //    can occur 1–3 times per run, and vary across 4 distinct topologies (standard, long duel, double-cross, cliff tunnel)!
    this.planLinearCrossings(layoutRng);
    this.hasFork = this.forkZones.length > 0;
    this.forkZone = this.forkZones[0] ?? { sWidenStart: -999, sSplitDecision: -999, sMergeEnd: -999 };
    this.forkBridge = this.forkZones[0]?.forkBridge ?? null;

    // 4. Populate full riverCache (x, z, y, hw with bridge narrows pinch) before elevation/layout baking
    this.bakeRiverProfiles();

    // 5. Seed-varied undulating climbs & plunges on linear runs so longer tracks wind up and down again naturally!
    this.planElevationWaves(layoutRng);
    const waveGain = this.elevationWaves.reduce((sum, w) => sum + Math.max(0, w.height), 0);

    this.layout = planRun({
      rng: new SeededRandom(`${seed}-run-v5-${this.linearArchetype ?? 'base'}`),
      theme: this.theme,
      totalLength: this.totalLength,
      bridges: this.bridges,
      forkZone: this.forkZone,
      forkZones: this.forkZones,
      hasFork: this.hasFork,
      wallSideAt: (at) => this.mainWallSide(at) || this.startSide,
      climbs: this.climbs,
      archetype: this.linearArchetype ?? undefined,
      modifier: this.runModifier,
      forgivingGaps: this.forgivingGaps,
      extraDropBudget: Math.round(waveGain * 0.65),
      totalVertical: Math.max(100, this.startElevation - this.finishElevation),
      biomeBends: this.character?.bends,
    });

    // Register alt-branch cliff-bore shortcut tunnels into layout.tunnels so RockTunnel, RoofDressing & CanyonTerrainKernel build them!
    for (const fz of this.forkZones) {
      if (fz.kind === 'tunnel_shortcut' && fz.tunnelZone) {
        this.layout.tunnels.push({
          style: 'bore',
          sStart: fz.tunnelZone.sStart,
          sEnd: fz.tunnelZone.sEnd,
          branch: 'alt',
        });
      }
    }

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
    this.preCollapsedBridgeIds.push(...this.collapsedBridgeIds);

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

  /**
   * Pre-integrates the 2D macro canyon river spine along s = 0..totalLength.
   * Non-canonical seeds integrate a curvature-clamped heading curve θ(s) across 5 macro silhouettes
   * (`classic_meander`, `dogleg`, `s_gorge`, `horseshoe`, `straight_slot`), guaranteeing inner canyon walls
   * never fold and horseshoe legs remain widely separated.
   */
  private bakeRiverCenterline(rng: SeededRandom): void {
    const count = Math.floor(this.totalLength / this.sampleStep) + 1;
    const L = this.totalLength;
    this.riverSpineXZ.length = 0;

    if (this.isCanonicalSeed) {
      for (let i = 0; i < count; i++) {
        const s = i * this.sampleStep;
        const x =
          Math.sin(s * this.meanderFreq1 + this.meanderPhase1) * this.meanderAmp1 +
          Math.sin(s * this.meanderFreq2 + this.meanderPhase2) * this.meanderAmp2 +
          this.noise.noise2D(s * this.riverNoiseFreq, this.riverNoiseOffset) * this.riverNoiseAmp;
        const z = -s * 0.90;
        this.riverSpineXZ.push({ x, z, curv: 0 });
      }
      return;
    }

    // Strict curvature ceiling derived from max canyon wall retreat so inner bends NEVER fold into cusps!
    const alcoveMax = 28.0 * (0.78 + 0.24 * this.theme.sideCanyonScale);
    const maxWallDist = 25.0 + 126.0 * this.theme.canyonWidthScale + alcoveMax + 46.0;
    const maxCurv = Math.min(0.0021, 0.34 / maxWallDist);
    // Horseshoe legs stay separated by >= 2 * R >= 5.1 * maxWallDist so opposite canyon arms never collide!
    const maxHorseshoeCurv = Math.min(maxCurv, 1.0 / Math.max(460, maxWallDist * 2.55));
    const turnSign: -1 | 1 = rng.chance(0.5) ? 1 : -1;

    // Build macro curvature lobes depending on canyonShape
    interface CurvLobe {
      center: number;
      halfWidth: number;
      peak: number;
    }
    const lobes: CurvLobe[] = [];
    const addLobe = (uCenter: number, uHalfW: number, targetRad: number, cap: number) => {
      const hw = Math.max(260, uHalfW * L);
      // Raised cosine integral over [c - hw, c + hw] is peak * hw
      const rawPeak = targetRad / hw;
      const peak = Math.max(-cap, Math.min(cap, rawPeak));
      lobes.push({ center: uCenter * L, halfWidth: hw, peak });
    };

    if (this.canyonShape === 'dogleg') {
      const u0 = rng.range(0.32, 0.68);
      const uHW = rng.range(0.24, 0.36);
      const rad = ((rng.range(68, 112) * Math.PI) / 180) * turnSign;
      addLobe(u0, uHW, rad, maxCurv * 0.82);
    } else if (this.canyonShape === 's_gorge') {
      const u1 = rng.range(0.20, 0.34);
      const u2 = rng.range(0.64, 0.78);
      const rad1 = ((rng.range(62, 96) * Math.PI) / 180) * turnSign;
      const rad2 = -((rng.range(105, 152) * Math.PI) / 180) * turnSign;
      addLobe(u1, rng.range(0.18, 0.25), rad1, maxCurv * 0.82);
      addLobe(u2, rng.range(0.20, 0.28), rad2, maxCurv * 0.82);
    } else if (this.canyonShape === 'horseshoe') {
      const u0 = rng.range(0.38, 0.62);
      const uHW = rng.range(0.32, 0.44);
      const rad = ((rng.range(135, 172) * Math.PI) / 180) * turnSign;
      addLobe(u0, uHW, rad, maxHorseshoeCurv * 0.90);
    } else if (this.canyonShape === 'straight_slot') {
      // Very subtle gentle drift so high-speed sightlines stay taut & dramatic
      const rad = ((rng.range(8, 22) * Math.PI) / 180) * turnSign;
      addLobe(rng.range(0.35, 0.65), 0.42, rad, maxCurv * 0.25);
    }

    // Secondary organic meander curvature waves
    const meanderMult =
      this.canyonShape === 'straight_slot'
        ? 0.24
        : this.canyonShape === 'horseshoe'
          ? 0.42
          : this.canyonShape === 'classic_meander'
            ? 0.88
            : 0.56;
    const mCurv1 =
      Math.min(maxCurv * 0.52, Math.abs(this.meanderAmp1) * this.meanderFreq1 * this.meanderFreq1 * 1.15) *
      meanderMult *
      (this.meanderAmp1 >= 0 ? 1 : -1);
    const mCurv2 =
      Math.min(maxCurv * 0.28, Math.abs(this.meanderAmp2) * this.meanderFreq2 * this.meanderFreq2 * 1.1) *
      meanderMult *
      (this.meanderAmp2 >= 0 ? 1 : -1);
    const nCurv = maxCurv * 0.22 * meanderMult;

    let x = 0;
    let z = 0;
    let theta = 0;
    const dsStep = 0.90 * this.sampleStep;

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      let macroK = 0;
      for (const lb of lobes) {
        const dx = Math.abs(s - lb.center);
        if (dx < lb.halfWidth) {
          macroK += lb.peak * 0.5 * (1 + Math.cos((Math.PI * dx) / lb.halfWidth));
        }
      }
      const organicK =
        Math.sin(s * this.meanderFreq1 + this.meanderPhase1) * mCurv1 +
        Math.sin(s * this.meanderFreq2 + this.meanderPhase2) * mCurv2 +
        this.noise.noise2D(s * this.riverNoiseFreq * 1.4, this.riverNoiseOffset) * nCurv;
      const startEndEase = smoothstep(0, 75, s) * (1 - smoothstep(L - 75, L, s));
      const curvLimit = this.canyonShape === 'horseshoe' ? maxHorseshoeCurv : maxCurv;
      const k = Math.max(-curvLimit, Math.min(curvLimit, (macroK + organicK) * startEndEase));

      this.riverSpineXZ.push({ x, z, curv: k });
      if (i < count - 1) {
        // Midpoint integration for smooth C1 river curve
        const midTheta = theta + k * 0.5 * dsStep;
        x += Math.sin(midTheta) * dsStep;
        z -= Math.cos(midTheta) * dsStep;
        theta += k * dsStep;
      }
    }
  }

  /**
   * Plans 2–4 asymmetric amphitheater basins & tight slot narrows along linear runs
   * so canyon width breathes dramatically independent of elevation.
   */
  private planWidthWaves(rng: SeededRandom): void {
    const L = this.totalLength;
    const waveCount = L >= 3800 ? rng.int(3, 4) : rng.int(2, 3);
    const usable = L - 520;
    if (usable < 500) return;
    const slotW = usable / waveCount;
    for (let i = 0; i < waveCount; i++) {
      const center = 260 + (i + 0.5) * slotW + rng.range(-slotW * 0.18, slotW * 0.18);
      const halfWidth = rng.range(180, Math.min(420, slotW * 0.55));
      const isBasin = this.canyonShape === 'straight_slot' ? rng.chance(0.32) : rng.chance(0.58);
      const delta = isBasin
        ? rng.range(18, 42) * Math.min(1.25, this.theme.canyonWidthScale)
        : -rng.range(10, 22) * Math.min(1.15, this.theme.canyonWidthScale);
      const sideRoll = rng.next();
      const side: -1 | 0 | 1 = sideRoll < 0.45 ? 0 : sideRoll < 0.72 ? -1 : 1;
      this.widthWaves.push({ center, halfWidth, delta, side });
    }
  }

  /** Populates riverCache (x, z, y, hw) using the integrated river spine and bridge narrows pinches. */
  private bakeRiverProfiles(): void {
    const count = Math.floor(this.totalLength / this.sampleStep) + 1;
    this.riverCache.length = 0;
    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const sp = this.riverSpineXZ[i];
      const along = s / this.totalLength;
      const y = 17.5 - (this.climbs ? 1 - along : along) * 9.0;
      let pinch = 0;
      for (const br of this.bridges) {
        const mid = (br.sStart + br.sEnd) * 0.5;
        const pScale = br.wideSpan ? 0.52 : 1.0;
        pinch = Math.max(pinch, Math.exp(-Math.pow((s - mid) / 54.0, 2)) * pScale);
      }
      const baseHW =
        (21.0 + Math.sin(s * 0.007 + this.meanderPhase1) * 4.8 + this.noise.noise2D(s * 0.004, 4.1) * 4.2) *
        this.theme.riverWidthScale;
      const hw = Math.max(14.5, Math.min(25.5, baseHW * (1.0 - pinch * 0.24)));
      this.riverCache.push({ x: sp.x, z: sp.z, y, hw });
    }
  }

  /**
   * Plans the sequence of mandatory gorge crossings and optional Y-fork pairs along a linear run.
   * Non-canonical seeds vary:
   * - whether a mandatory bridge or a Y-fork appears first (forks can arrive early, mid-run, or late),
   * - how many optional Y-forks occur along the run (1, 2, or 3 depending on seed & run length),
   * - fork topology (`standard_bridge`, `long_duel`, `double_cross`, `tunnel_shortcut`),
   * - wide high-altitude suspension bridges alongside tight gorge crossings.
   */
  private planLinearCrossings(rng: SeededRandom): void {
    const L = this.totalLength;
    const isAbyss = this.linearArchetype === 'abyss_crossings';

    type SlotKind = 'mandatory' | 'fork';
    interface SlotSpec {
      kind: SlotKind;
      forkKind?: ForkKind;
      /** Length of the first bridge (mandatory crossing or fork bridge). */
      lenA: number;
      /** Length of the second bridge (merge or return bridge). */
      lenB: number;
      /** Distance from sSplitDecision to sMainCross / returnBridge / tunnelEnd. */
      altSpan: number;
      /** True for dramatic wide-chasm suspension span. */
      wideSpan: boolean;
      /** Total reserved arc-length footprint [slotStart .. slotEnd]. */
      footprint: number;
    }

    const pushBridge = (
      branch: PathBranch,
      style: BridgeStyle,
      role: BridgeDef['role'],
      sStart: number,
      len: number,
      fromSide: -1 | 1,
      toSide: -1 | 1,
      wideSpan = false
    ): BridgeDef => {
      const rope = style === 'rope_suspension';
      const br: BridgeDef = {
        id: this.bridges.length,
        branch,
        style,
        role,
        sStart,
        sEnd: sStart + len,
        fromSide,
        toSide,
        deckHalfWidth: role === 'optional_fork' ? (rope ? 2.85 : 3.05) : rope ? 2.95 : 3.15,
        midVerticalOffset:
          role === 'optional_fork'
            ? rope
              ? -2.35
              : 2.75
            : role === 'main_merge'
              ? rope
                ? -2.45
                : 2.85
              : rope
                ? -2.5
                : 2.7,
        wideSpan: rope && wideSpan,
      };
      this.bridges.push(br);
      return br;
    };

    // Preserve classic KAIBAB-402 early-fork baseline layout
    if (this.isCanonicalSeed) {
      const br0Len = Math.round(rng.range(78, 98));
      const br1Len = Math.round(rng.range(78, 98));
      const br2Len = Math.round(rng.range(78, 98));
      const scale = Math.max(0.74, Math.min(1.22, L / 2300));
      const sForkSplit = Math.round(rng.range(360, 560) * scale);
      const altSpan = Math.round(rng.range(Math.max(270, br0Len + 185), 290 + 150 * scale));
      const sMainCross = sForkSplit + altSpan;
      const mergeEnd = sMainCross + br1Len + 28;
      const mandMin = mergeEnd + 170;
      const mandMax = L - 330 - br2Len;
      const sMandCross = Math.round(rng.range(mandMin, Math.max(mandMin + 12, Math.min(mandMax, mandMin + 420 * scale))));
      const otherSide: -1 | 1 = this.startSide === -1 ? 1 : -1;
      const styleA: BridgeStyle = this.rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
      const styleB: BridgeStyle = styleA === 'rope_suspension' ? 'rock_arch' : 'rope_suspension';
      const styleC: BridgeStyle = this.rng.chance(0.55) ? 'rope_suspension' : 'rock_arch';
      const finalStyleC: BridgeStyle = styleB === styleC ? styleA : styleC;

      const fb = pushBridge('alt', styleA, 'optional_fork', sForkSplit + 2, br0Len, this.startSide, otherSide);
      const mb = pushBridge('main', styleB, 'main_merge', sMainCross, br1Len, this.startSide, otherSide);
      pushBridge('main', finalStyleC, 'mandatory_crossing', sMandCross, br2Len, otherSide, this.startSide);
      this.forkZones.push({
        sWidenStart: sForkSplit - 42,
        sSplitDecision: sForkSplit,
        sMergeEnd: mergeEnd,
        kind: 'standard_bridge',
        forkSide: otherSide,
        fromSide: this.startSide,
        toSide: otherSide,
        forkBridge: fb,
        mergeBridge: mb,
      });
      return;
    }

    const startMin = 300;
    const endMax = L - 310;
    const usableSpan = endMax - startMin;
    const minGap = 175;
    const scale = Math.max(0.76, Math.min(1.22, L / 2600));

    // Choose total crossing count and fork count based on run length and archetype
    let numSlots: number;
    let desiredForks: number;
    if (L < 2450) {
      numSlots = rng.chance(isAbyss ? 0.72 : 0.45) ? 3 : 2;
      desiredForks = L >= 2050 && rng.chance(isAbyss ? 0.42 : 0.28) ? 2 : 1;
    } else if (L < 3650) {
      numSlots = rng.int(3, isAbyss ? 5 : 4);
      desiredForks = rng.chance(isAbyss ? 0.62 : 0.52) ? 2 : 1;
    } else if (L < 4650) {
      numSlots = rng.int(4, isAbyss ? 6 : 5);
      const r = rng.next();
      desiredForks = r < 0.22 ? 1 : r < 0.72 ? 2 : 3;
    } else {
      numSlots = rng.int(5, isAbyss ? 7 : 6);
      const r = rng.next();
      desiredForks = r < 0.16 ? 1 : r < 0.62 ? 2 : 3;
    }
    desiredForks = Math.min(desiredForks, numSlots);

    const indices = Array.from({ length: numSlots }, (_, i) => i);
    for (let i = indices.length - 1; i > 0; i--) {
      const j = rng.int(0, i);
      const tmp = indices[i];
      indices[i] = indices[j];
      indices[j] = tmp;
    }
    const forkSet = new Set<number>(indices.slice(0, desiredForks));

    // Pick a varied ForkKind for each fork slot (avoiding duplicate long_duel or back-to-back tunnel_shortcut)
    let usedLongDuel = false;
    const pickForkKind = (): ForkKind => {
      const canLongDuel = !usedLongDuel && L >= 2650;
      const tunnelBoost =
        this.canyonShape === 'horseshoe' ||
        this.canyonShape === 'dogleg' ||
        this.canyonShape === 's_gorge' ||
        this.linearArchetype === 'underworld'
          ? 0.28
          : 0.18;
      const r = rng.next();
      if (canLongDuel && r < 0.24) {
        usedLongDuel = true;
        return 'long_duel';
      }
      if (r < (canLongDuel ? 0.24 : 0) + tunnelBoost) {
        return 'tunnel_shortcut';
      }
      if (r < (canLongDuel ? 0.24 : 0) + tunnelBoost + 0.24) {
        return 'double_cross';
      }
      return 'standard_bridge';
    };

    const makeSlot = (kind: SlotKind, compact: boolean, forcedForkKind?: ForkKind): SlotSpec => {
      if (kind === 'mandatory') {
        const wideSpan = !compact && rng.chance(0.32);
        const lenA = Math.round(wideSpan ? rng.range(104, 124) : rng.range(78, compact ? 90 : 98));
        return { kind, lenA, lenB: 0, altSpan: 0, wideSpan, footprint: lenA };
      }
      const fk: ForkKind = forcedForkKind ?? pickForkKind();
      if (fk === 'tunnel_shortcut') {
        const span = Math.round(rng.range(compact ? 220 : 250, compact ? 275 : 365));
        // sWidenStart = sSplit - 36; sMergeEnd = sSplit + span
        return { kind, forkKind: fk, lenA: 0, lenB: 0, altSpan: span, wideSpan: false, footprint: 36 + span };
      }
      const lenA = Math.round(rng.range(78, compact ? 90 : 98));
      const lenB = Math.round(rng.range(78, compact ? 90 : 98));
      if (fk === 'long_duel') {
        const altSpan = Math.round(rng.range(compact ? 480 : 580, compact ? 600 : Math.min(880, L * 0.26)));
        return { kind, forkKind: fk, lenA, lenB, altSpan, wideSpan: false, footprint: 42 + altSpan + lenB + 28 };
      }
      if (fk === 'double_cross') {
        const minAlt = Math.max(265, lenA + 185);
        const maxAlt = compact ? minAlt + 45 : Math.round(310 + 130 * scale);
        const altSpan = Math.round(rng.range(minAlt, Math.max(minAlt + 15, maxAlt)));
        return { kind, forkKind: fk, lenA, lenB, altSpan, wideSpan: false, footprint: 42 + altSpan + lenB + 28 };
      }
      // standard_bridge
      const minAlt = Math.max(255, lenA + 175);
      const maxAlt = compact ? minAlt + 45 : Math.round(290 + 140 * scale);
      const altSpan = Math.round(rng.range(minAlt, Math.max(minAlt + 15, maxAlt)));
      return { kind, forkKind: fk, lenA, lenB, altSpan, wideSpan: false, footprint: 42 + altSpan + lenB + 28 };
    };

    let slots: SlotSpec[] = [];
    for (let i = 0; i < numSlots; i++) {
      slots.push(makeSlot(forkSet.has(i) ? 'fork' : 'mandatory', false));
    }

    // Guarantee at least one wall-flipping main gorge bridge so every run crosses the canyon!
    const hasMainCrossing = (list: SlotSpec[]) =>
      list.some(
        (sl) => sl.kind === 'mandatory' || sl.forkKind === 'standard_bridge' || sl.forkKind === 'long_duel'
      );
    if (!hasMainCrossing(slots) && slots.length > 0) {
      slots[slots.length - 1] = makeSlot('fork', false, 'standard_bridge');
    }

    const requiredSpan = (list: SlotSpec[]) =>
      list.reduce((sum, sl) => sum + sl.footprint, 0) + Math.max(0, list.length - 1) * minGap;

    // Fit cleanly inside usableSpan while preserving generous open stretches for RunLayout sections & Big Moments
    if (requiredSpan(slots) > usableSpan - 80) {
      slots = slots.map((sl) =>
        makeSlot(sl.kind, true, sl.forkKind === 'long_duel' ? 'standard_bridge' : sl.forkKind)
      );
    }
    while (slots.length > 2 && requiredSpan(slots) > usableSpan - 80) {
      const mandIdx = slots.findIndex((sl) => sl.kind === 'mandatory');
      if (mandIdx >= 0 && hasMainCrossing(slots.filter((_, idx) => idx !== mandIdx))) {
        slots.splice(mandIdx, 1);
      } else {
        slots.pop();
      }
    }
    if (requiredSpan(slots) > usableSpan) {
      for (let i = slots.length - 1; i >= 0 && requiredSpan(slots) > usableSpan; i--) {
        if (slots[i].kind === 'fork' && slots.filter((sl) => sl.kind === 'fork').length > 1) {
          slots[i] = makeSlot('mandatory', true);
        }
      }
    }

    const slack = Math.max(0, usableSpan - requiredSpan(slots));
    const bucketCount = slots.length + 1;
    const weights: number[] = [];
    for (let i = 0; i < bucketCount; i++) {
      const base = i === 0 ? rng.range(0.35, 1.85) : i === bucketCount - 1 ? rng.range(0.55, 1.75) : rng.range(0.45, 2.1);
      weights.push(base);
    }
    const heroBucket = rng.int(0, bucketCount - 1);
    weights[heroBucket] += 1.4;
    const weightSum = weights.reduce((a, b) => a + b, 0) || 1;

    let cursor = startMin + Math.round((slack * weights[0]) / weightSum);
    let side: -1 | 1 = this.startSide;
    let prevMainStyle: BridgeStyle | null = null;

    for (let i = 0; i < slots.length; i++) {
      const sl = slots[i];
      const nextSide: -1 | 1 = side === -1 ? 1 : -1;

      if (sl.kind === 'mandatory') {
        const style: BridgeStyle = sl.wideSpan
          ? 'rope_suspension'
          : prevMainStyle && rng.chance(0.72)
            ? prevMainStyle === 'rope_suspension'
              ? 'rock_arch'
              : 'rope_suspension'
            : rng.chance(0.52)
              ? 'rope_suspension'
              : 'rock_arch';
        const sStart = Math.round(cursor);
        pushBridge('main', style, 'mandatory_crossing', sStart, sl.lenA, side, nextSide, sl.wideSpan);
        prevMainStyle = style;
        cursor = sStart + sl.lenA;
        side = nextSide;
      } else if (sl.forkKind === 'tunnel_shortcut') {
        const sWidenStart = Math.round(cursor);
        const sForkSplit = sWidenStart + 36;
        const sMergeEnd = sForkSplit + sl.altSpan;
        const sTunnelStart = sForkSplit + 18;
        const sTunnelEnd = sMergeEnd - 18;
        this.forkZones.push({
          sWidenStart,
          sSplitDecision: sForkSplit,
          sMergeEnd,
          kind: 'tunnel_shortcut',
          // Peels INTO the cliff wall (side = -1 left on Left Wall, +1 right on Right Wall)!
          forkSide: side,
          fromSide: side,
          toSide: side,
          forkBridge: null,
          mergeBridge: null,
          returnBridge: null,
          tunnelZone: { sStart: sTunnelStart, sEnd: sTunnelEnd },
        });
        cursor = sMergeEnd;
        // Main stays on `side`!
      } else if (sl.forkKind === 'double_cross') {
        const sWidenStart = Math.round(cursor);
        const sForkSplit = sWidenStart + 42;
        const sReturnStart = sForkSplit + sl.altSpan;
        const sMergeEnd = sReturnStart + sl.lenB + 28;
        const styleA: BridgeStyle = rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
        const styleB: BridgeStyle = styleA === 'rope_suspension' ? 'rock_arch' : 'rope_suspension';
        const fb = pushBridge('alt', styleA, 'optional_fork', sForkSplit + 2, sl.lenA, side, nextSide);
        const rb = pushBridge('alt', styleB, 'optional_fork', sReturnStart, sl.lenB, nextSide, side);
        this.forkZones.push({
          sWidenStart,
          sSplitDecision: sForkSplit,
          sMergeEnd,
          kind: 'double_cross',
          forkSide: nextSide,
          fromSide: side,
          toSide: nextSide,
          forkBridge: fb,
          mergeBridge: null,
          returnBridge: rb,
        });
        cursor = sMergeEnd;
        // Main never crossed — stays on `side`!
      } else {
        // standard_bridge or long_duel
        const sWidenStart = Math.round(cursor);
        const sForkSplit = sWidenStart + 42;
        const sMainCross = sForkSplit + sl.altSpan;
        const sMergeEnd = sMainCross + sl.lenB + 28;
        const styleA: BridgeStyle = rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
        const styleB: BridgeStyle = styleA === 'rope_suspension' ? 'rock_arch' : 'rope_suspension';
        const fb = pushBridge('alt', styleA, 'optional_fork', sForkSplit + 2, sl.lenA, side, nextSide);
        const mb = pushBridge('main', styleB, 'main_merge', sMainCross, sl.lenB, side, nextSide);
        this.forkZones.push({
          sWidenStart,
          sSplitDecision: sForkSplit,
          sMergeEnd,
          kind: sl.forkKind ?? 'standard_bridge',
          forkSide: nextSide,
          fromSide: side,
          toSide: nextSide,
          forkBridge: fb,
          mergeBridge: mb,
        });
        prevMainStyle = styleB;
        cursor = sMergeEnd;
        side = nextSide;
      }

      if (i < slots.length - 1) {
        cursor += minGap + Math.round((slack * weights[i + 1]) / weightSum);
      }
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
    const totalVertical = Math.max(120, this.startElevation - this.finishElevation);
    const avgDescentSlope = totalVertical / Math.max(1800, L);
    const vertCap = Math.max(24, totalVertical * 0.24);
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
      const maxH = Math.min(vertCap, (halfWidth * maxWaveSlope) / (Math.PI * 0.5));
      const minH = Math.min(maxH * 0.72, this.climbs ? 20 : roller ? 36 : 26);
      const rawH = this.isCanonicalSeed ? Math.min(44, maxH) : Math.min(maxH, rng.range(minH, maxH) * (this.character?.swell ?? 1));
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
      const ps = this.samplePathInto(ws, 'main', this.shapeSample);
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
      const midY = this.samplePathInto(ford.s, 'main', this.shapeSample).ledgeY;
      shape += (midY - FORD_DEPTH - this.samplePathInto(ws, 'main', this.shapeSample).ledgeY) * level;
      const lower = this.climbs ? -1 : 1;
      if ((ws - ford.s) * lower > 0) {
        // The trail falls away on one side, so a bank of washed-up gravel holds the water in there
        const bankS = ford.s + lower * (ford.halfLength + FORD_BANK);
        const height = 0.3 * (midY - this.samplePathInto(bankS, 'main', this.shapeSample).ledgeY) + 0.22;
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
  safeLine(s: number, lap = 1): number {
    if (this.safeLineLastLap === 0) {
      this.safeLineLastLap = this.layout.hazards.reduce((m, hz) => Math.max(m, hz.minLap ?? 1), 1);
    }
    const tier = Math.max(1, Math.min(this.safeLineLastLap, Math.floor(lap)));
    const table = (this.safeLineTables[tier - 1] ??= bakeSafeLine(
      this.totalLength,
      (at) => this.samplePath(at, 'main'),
      this.layout.hazards,
      this.isCircuit,
      this.breachedBarricades,
      tier
    ));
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
      const along = h.length / 2 - Math.abs(s - h.s) - 0.35 * (1 + this.noise.noise2D(d * 0.55, h.id * 7.3 + (s > h.s ? 2.1 : 5.4)));
      const across = h.halfSpan - Math.abs(d - h.d) - 0.35 * (1 + this.noise.noise2D(s * 0.45, h.id * 7.3 + 9.2));
      // The slump falls away more steeply toward the gorge
      const slump = 0.7 + 0.1 * Math.max(0, across);
      depth = Math.max(depth, h.height * slump * smoothstep(-PIT_RIM, PIT_WALL, along) * smoothstep(-0.25, 0.75, across));
    }
    return depth;
  }

  /** Features that belong to the fork(s) & bridges rather than to a trail section. */
  private addForkAndBridgeFeatures(): void {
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

    // Every optional Y-fork high line gets kickers and well-stocked target galleries scaled to its length & kind
    for (const fz of this.forkZones) {
      if (fz.kind === 'tunnel_shortcut' && fz.tunnelZone) {
        const midT = (fz.tunnelZone.sStart + fz.tunnelZone.sEnd) * 0.5;
        this.kickers.push({
          id: this.kickers.length,
          branch: 'alt',
          sStart: midT - 14,
          sEnd: midT - 5,
          length: 9.0,
          height: 1.9,
          dCenter: 0,
          halfWidth: 3.6,
        });
        add('alt', fz.tunnelZone.sStart + 38, 0, 1, 2);
        add('alt', fz.tunnelZone.sEnd - 38, 1, 1, 2);
        continue;
      }
      const fb = fz.forkBridge;
      const endBr = fz.returnBridge ?? fz.mergeBridge;
      if (!fb || !endBr) continue;
      const altSpan = endBr.sStart - fb.sEnd;
      const kickerCount = altSpan >= 650 ? 3 : altSpan >= 430 ? 2 : 1;
      for (let ki = 0; ki < kickerCount; ki++) {
        const frac = (ki + 1) / (kickerCount + 1);
        const ks = fb.sEnd + altSpan * frac;
        this.kickers.push({
          id: this.kickers.length,
          branch: 'alt',
          sStart: ks - 16,
          sEnd: ks - 6,
          length: 10.0,
          height: 2.8,
          dCenter: 0,
          halfWidth: 4.1,
        });
      }
      const encCount = altSpan >= 620 ? 5 : altSpan >= 420 ? 4 : altSpan >= 150 ? 3 : 2;
      for (let ei = 0; ei < encCount; ei++) {
        const frac = (ei + 0.5) / encCount;
        const es = fb.sEnd + 28 + (altSpan - 56) * frac;
        add('alt', es, 1, 1, 2);
      }
    }
    // One aerial bullseye over each bridge, leaving the deck clear
    for (const br of this.bridges) add(br.branch, (br.sStart + br.sEnd) * 0.5, 0, 0, 0);
    this.encounters.sort((x, y) => x.sCenter - y.sCenter);
  }

  private computeRiverPoint(s: number): { x: number; z: number; y: number; hw: number } {
    const cache = this.riverCache;
    if (cache.length >= 2) {
      const lastIdx = cache.length - 1;
      if (s <= 0) {
        const p0 = cache[0];
        const p1 = cache[1];
        const ds = s / this.sampleStep;
        return {
          x: p0.x + (p1.x - p0.x) * ds,
          z: p0.z + (p1.z - p0.z) * ds,
          y: p0.y + (p1.y - p0.y) * ds,
          hw: p0.hw,
        };
      }
      if (s >= this.totalLength) {
        const pPrev = cache[lastIdx - 1];
        const pEnd = cache[lastIdx];
        const ds = (s - this.totalLength) / this.sampleStep;
        return {
          x: pEnd.x + (pEnd.x - pPrev.x) * ds,
          z: pEnd.z + (pEnd.z - pPrev.z) * ds,
          y: pEnd.y + (pEnd.y - pPrev.y) * ds,
          hw: pEnd.hw,
        };
      }
      const fIdx = s / this.sampleStep;
      const i0 = Math.min(lastIdx, Math.floor(fIdx));
      const i1 = Math.min(lastIdx, i0 + 1);
      const t = fIdx - i0;
      if (i0 === i1 || t <= 1e-5) return cache[i0];
      const a = cache[i0];
      const b = cache[i1];
      return {
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        y: a.y + (b.y - a.y) * t,
        hw: a.hw + (b.hw - a.hw) * t,
      };
    }
    const along = s / this.totalLength;
    const y = 17.5 - (this.climbs ? 1 - along : along) * 9.0;
    return { x: 0, z: -s * 0.90, y, hw: 21.0 * this.theme.riverWidthScale };
  }

  private computeMainLedgeY(s: number): number {
    const totalDrops = this.drops.reduce((acc, d) => acc + d.dropHeight, 0);
    const totalStepRises = this.layout.linearJumps.reduce((acc, j) => acc + Math.max(0, j.stepRise), 0);
    const totalVertical = Math.max(90, this.startElevation - this.finishElevation);
    const slopeDescent = Math.max(totalVertical * 0.45, totalVertical - totalDrops + totalStepRises);

    const u = Math.max(0, Math.min(1, (s - 25) / (this.totalLength - 115)));
    const smoothU = u * 0.88 + u * u * (3 - 2 * u) * 0.12;
    const biasExp = Math.pow(2.0, -this.theme.descentCurveBias);
    const valleyFlare = 1.0 - Math.pow(1.0 - u, 1.28);
    let easeU = smoothU * 0.46 + Math.pow(u, biasExp) * 0.30 + valleyFlare * 0.24;

    // 6 macro elevation profiles so two seeds never share the exact same rim-to-river curve!
    if (this.elevationProfile === 'rim_hugger') {
      // Stays high on dramatic rim overlooks for the first ~55% of the run, then plunges steeply in the back half
      easeU = easeU * 0.25 + Math.pow(u, 1.82) * 0.75;
    } else if (this.elevationProfile === 'early_plunge') {
      // Drops rapidly into the lower gorge early, spending the middle racing right above foaming rapids!
      easeU = easeU * 0.25 + (1.0 - Math.pow(1.0 - u, 2.05)) * 0.75;
    } else if (this.elevationProfile === 'rollercoaster') {
      easeU = easeU * 0.65 + u * 0.35;
    } else if (this.elevationProfile === 'staircase') {
      // 3 distinct flat high mesa benches separated by dramatic stepped plunges
      const steps = 3;
      const scaled = u * steps;
      const k = Math.floor(scaled);
      const f = scaled - k;
      const stair = (k + smootherstep(0.18, 0.82, f)) / steps;
      easeU = easeU * 0.28 + stair * 0.72;
    } else if (this.elevationProfile === 'double_valley') {
      // Deep mid-run gorge basin plunge followed by a sweeping climb back up over a high ridge, then final river drop
      const valleyDip = Math.sin(u * Math.PI * 2.0) * 0.14 * Math.sin(u * Math.PI);
      easeU = Math.max(0, Math.min(1, easeU * 0.55 + u * 0.45 + valleyDip));
    }

    // Going up, every ledge dropped off along the way has to be climbed again (while step-ups help lift you!)
    let climbU = u * 0.6 + Math.pow(u, 1.4) * 0.25 + u * u * (3 - 2 * u) * 0.15;
    if (this.elevationProfile === 'early_plunge') {
      // Stays low along the roaring river floor for longer before a dramatic final climb to the rim!
      climbU = climbU * 0.35 + Math.pow(u, 1.85) * 0.65;
    } else if (this.elevationProfile === 'rim_hugger') {
      // Climbs fast out of the river gorge early, then races along high cliff overlooks
      climbU = climbU * 0.35 + (1.0 - Math.pow(1.0 - u, 1.85)) * 0.65;
    } else if (this.elevationProfile === 'staircase') {
      const steps = 3;
      const scaled = u * steps;
      const k = Math.floor(scaled);
      const f = scaled - k;
      const stair = (k + smootherstep(0.18, 0.82, f)) / steps;
      climbU = climbU * 0.30 + stair * 0.70;
    } else if (this.elevationProfile === 'double_valley') {
      const valleyBump = Math.sin(u * Math.PI * 2.0) * 0.13 * Math.sin(u * Math.PI);
      climbU = Math.max(0, Math.min(1, climbU * 0.55 + u * 0.45 + valleyBump));
    }
    const climbTotal = Math.max(totalVertical * 0.45, totalVertical + totalDrops - totalStepRises);
    let y = this.climbs
      ? this.finishElevation + climbU * climbTotal
      : this.startElevation - easeU * slopeDescent;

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
    const minY = Math.max(this.finishElevation, riverY + 9.5 * finishRamp);
    const maxY = this.startElevation + 48;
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
    // Normalize canyon retreat against this seed's rim height (keeping baseRetreat inside the safe fold-free width envelope!)
    const elevNorm = Math.max(0, Math.min(1, (retreatElevY - FINISH_ELEVATION) / Math.max(220, this.startElevation - FINISH_ELEVATION)));
    const slotScale = this.canyonShape === 'straight_slot' ? 0.80 : 1.0;
    const baseRetreat = (25.0 + Math.pow(elevNorm, 0.86) * (126.0 * this.theme.canyonWidthScale)) * slotScale;
    const seedPhase = side < 0 ? 77.4 : 141.9;
    const alcovePhase = side < 0 ? this.alcovePhaseL : this.alcovePhaseR;
    const alcoveAmp = 0.78 + 0.24 * this.theme.sideCanyonScale;
    const alcoveWave =
      (this.noise.noise2D(s * 0.0045, seedPhase) * 18.0 + Math.sin(s * 0.014 + alcovePhase) * 10.0) *
      alcoveAmp *
      Math.min(1, elevNorm * 2.2);

    // Seed-varied amphitheater basins & tight slot narrows
    let widthMod = 0;
    if (this.widthWaves.length > 0) {
      for (const ww of this.widthWaves) {
        if (ww.side !== 0 && ww.side !== side) continue;
        const dx = Math.abs(s - ww.center);
        if (dx >= ww.halfWidth) continue;
        widthMod += ww.delta * 0.5 * (1 + Math.cos((Math.PI * dx) / ww.halfWidth));
      }
      widthMod *= Math.min(1, elevNorm * 1.8 + 0.2);
    }

    let dist = Math.max(24.0, baseRetreat + alcoveWave + widthMod);

    // Dramatic rock headland narrows around each bridge crossing (wideSpan bridges pinch gently for airy long spans!)
    const narrowsScale = Math.min(1.14, 0.86 + 0.14 * this.theme.canyonWidthScale);
    const basePinchStrength = this.theme.canyonWidthScale > 1.6 ? 0.96 : 0.88;
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      const halfSpan = (br.sEnd - br.sStart) * 0.5;
      const dMid = Math.abs(s - mid);
      const pinch = Math.exp(-Math.pow(dMid / (halfSpan + (this.theme.canyonWidthScale > 1.6 ? 48.0 : 24.0)), 2.0));
      const pinchStrength = br.wideSpan ? basePinchStrength * 0.60 : basePinchStrength;
      const narrowsTarget = ((br.wideSpan ? 43.0 : 28.5) + elevNorm * (br.wideSpan ? 9.5 : 5.2)) * narrowsScale;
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

    const riverPt = (s: number) => this.computeRiverPoint(s);

    // Build rideable shelf intervals for Left Wall (-1) and Right Wall (+1) across arbitrary crossings & fork types!
    const toTheEnd = this.totalLength + 1000;
    const mergeToForkBridge = new Map<number, BridgeDef>();
    for (const fz of this.forkZones) {
      if (fz.forkBridge && fz.mergeBridge) {
        mergeToForkBridge.set(fz.mergeBridge.id, fz.forkBridge);
      }
    }

    const leftShelves: [number, number][] = this.startSide === -1 ? [[-100, toTheEnd]] : [];
    const rightShelves: [number, number][] = this.startSide === 1 ? [[-100, toTheEnd]] : [];
    for (const br of this.mainCrossings) {
      const [leaving, landing] = br.fromSide === 1 ? [rightShelves, leftShelves] : [leftShelves, rightShelves];
      if (leaving.length > 0) {
        leaving[leaving.length - 1][1] = br.sStart;
      }
      // If this main crossing merges an optional Y-fork, the landing wall's shelf begins early where the fork bridge lands!
      const fb = mergeToForkBridge.get(br.id);
      const landStart = fb ? fb.sEnd : br.sEnd;
      landing.push([landStart, toTheEnd]);
    }
    // Double-cross forks add an isolated opposite-wall shelf [forkBridge.sEnd .. returnBridge.sStart] while main stays on its wall!
    for (const fz of this.forkZones) {
      if (fz.kind === 'double_cross' && fz.forkBridge && fz.returnBridge) {
        const altShelves = (fz.toSide ?? fz.forkBridge.toSide) === 1 ? rightShelves : leftShelves;
        altShelves.push([fz.forkBridge.sEnd, fz.returnBridge.sStart]);
      }
    }
    const shelfWeight = (shelves: [number, number][], at: number) =>
      shelves.length === 0
        ? 0
        : Math.max(...shelves.map(([a, b]) => smoothstep(a - 14, a - 1, at) * (1 - smoothstep(b + 1, b + 14, at))));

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

    // Smooth each fork's opposite-wall 'alt' shelf elevation between forkBridge.sStart and mergeBridge.sStart - 24
    // so every alt high-line bypasses main-wall cliff drops via a fast smooth chute and rejoins mainY seamlessly!
    const leftWallY: number[] = baseMainY.slice();
    const rightWallY: number[] = baseMainY.slice();
    const leftMainW: number[] = new Array(count).fill(1);
    const rightMainW: number[] = new Array(count).fill(1);

    for (const fz of this.forkZones) {
      const fb = fz.forkBridge;
      const endBr = fz.returnBridge ?? fz.mergeBridge;
      if (!fb || !endBr) continue;
      const sAltSmoothStart = fb.sStart;
      const sAltSmoothEnd = fz.returnBridge ? endBr.sEnd : endBr.sStart - 24;
      const iStart = Math.max(0, Math.min(count - 1, Math.floor(sAltSmoothStart / this.sampleStep)));
      const iEnd = Math.max(0, Math.min(count - 1, Math.ceil(sAltSmoothEnd / this.sampleStep)));
      const yAlt0 = baseMainY[Math.max(0, Math.min(count - 1, Math.round(sAltSmoothStart)))];
      const yAlt1 = baseMainY[Math.max(0, Math.min(count - 1, Math.round(sAltSmoothEnd)))];
      const targetY = fz.toSide === -1 ? leftWallY : rightWallY;
      const targetW = fz.toSide === -1 ? leftMainW : rightMainW;

      for (let i = iStart; i <= iEnd; i++) {
        const s = i * this.sampleStep;
        if (s < sAltSmoothStart || s > sAltSmoothEnd) continue;
        const u = (s - sAltSmoothStart) / Math.max(1, sAltSmoothEnd - sAltSmoothStart);
        const smoothChute = yAlt0 + (yAlt1 - yAlt0) * (u * 0.75 + u * u * (3 - 2 * u) * 0.25);
        const blendBack = fz.returnBridge ? 0 : smoothstep(sAltSmoothEnd - 22, sAltSmoothEnd, s);
        targetY[i] = smoothChute * (1 - blendBack) + baseMainY[i] * blendBack;
        targetW[i] = blendBack;
      }
    }

    // 2. Precompute per-row shelf half-width + Left Wall & Right Wall shelf 3D anchor positions at every row s
    const baseHWArr: number[] = new Array(count);
    const tightBias = this.runModifier === 'tight_gorge' ? -0.35 : 0;
    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      let bhw = Math.max(
        3.4,
        Math.min(5.15, 4.25 + this.theme.trailWidthBias + (this.character?.width ?? 0) + tightBias + this.noise.noise2D(s * 0.018, 9.2) * 0.72)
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
      const ly = leftWallY[i];
      const ry = rightWallY[i];
      const bhw = baseHWArr[i];
      const retreatCorr = dropRetreatCorrection(s);
      distLArr[i] = this.computeWallDistanceFromRiver(s, ly, -1, rc.hw, rc.y, bhw, ly + retreatCorr * leftMainW[i]);
      distRArr[i] = this.computeWallDistanceFromRiver(s, ry, 1, rc.hw, rc.y, bhw, ry + retreatCorr * rightMainW[i]);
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

    // Precompute Hermite control data for any cliff-bore tunnel_shortcut forks
    const tunnelSplineMap = new Map<
      ForkZoneDef,
      {
        pEntry: THREE.Vector3;
        m0: THREE.Vector3;
        pExit: THREE.Vector3;
        m1: THREE.Vector3;
        yEntry: number;
        yExit: number;
        sStart: number;
        sEnd: number;
        peelDist: number;
      }
    >();
    const wallTrailRight = (arr: THREE.Vector3[], idx: number): THREE.Vector3 => {
      const a = arr[Math.max(0, idx - 3)];
      const b = arr[Math.min(count - 1, idx + 3)];
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const len = Math.hypot(tx, tz) || 1;
      return new THREE.Vector3(-tz / len, 0, tx / len);
    };
    const wallTrailTang = (arr: THREE.Vector3[], idx: number): THREE.Vector3 => {
      const a = arr[Math.max(0, idx - 3)];
      const b = arr[Math.min(count - 1, idx + 3)];
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const len = Math.hypot(tx, tz) || 1;
      return new THREE.Vector3(tx / len, 0, tz / len);
    };
    const evalHermite3 = (
      p0: THREE.Vector3,
      m0: THREE.Vector3,
      p1: THREE.Vector3,
      m1: THREE.Vector3,
      t: number
    ): THREE.Vector3 => {
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      return new THREE.Vector3(
        h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x,
        h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y,
        h00 * p0.z + h10 * m0.z + h01 * p1.z + h11 * m1.z
      );
    };
    for (const fz of this.forkZones) {
      if (fz.kind !== 'tunnel_shortcut' || !fz.tunnelZone) continue;
      const fromSide = fz.fromSide ?? -1;
      const [fromPos, fromY] = fromSide === 1 ? [rightWallPos, rightWallY] : [leftWallPos, leftWallY];
      const i0 = Math.max(0, Math.min(count - 1, Math.round(fz.tunnelZone.sStart)));
      const i1 = Math.max(0, Math.min(count - 1, Math.round(fz.tunnelZone.sEnd)));
      const peelDist = 13.8;
      const r0 = wallTrailRight(fromPos, i0);
      const r1 = wallTrailRight(fromPos, i1);
      const t0 = wallTrailTang(fromPos, i0);
      const t1 = wallTrailTang(fromPos, i1);
      const pEntry = fromPos[i0].clone().addScaledVector(r0, peelDist * fromSide);
      const pExit = fromPos[i1].clone().addScaledVector(r1, peelDist * fromSide);
      const chordDist = Math.hypot(pExit.x - pEntry.x, pExit.z - pEntry.z);
      const mainSpan = Math.max(1, fz.tunnelZone.sEnd - fz.tunnelZone.sStart);
      fz.arcScale = Math.max(0.56, Math.min(1.0, chordDist / mainSpan));
      const handle = chordDist * 0.92;
      tunnelSplineMap.set(fz, {
        pEntry,
        m0: t0.multiplyScalar(handle),
        pExit,
        m1: t1.multiplyScalar(handle),
        yEntry: fromY[i0],
        yExit: fromY[i1],
        sStart: fz.tunnelZone.sStart,
        sEnd: fz.tunnelZone.sEnd,
        peelDist,
      });
    }

    // 3. Build raw 3D spline positions & bridge metadata for 'main' and 'alt' branches across all crossings & forks!
    const mainCrossings = this.mainCrossings;
    const mainPos: THREE.Vector3[] = new Array(count);
    const mainY: number[] = new Array(count);
    const altPos: THREE.Vector3[] = new Array(count);
    const altY: number[] = new Array(count);

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const rRight = riverRightArr[i];

      // --- MAIN BRANCH: follows active wall & crosses every main bridge (mandatory_crossing or main_merge) ---
      const crossing = mainCrossings.find((br) => s >= br.sStart && s <= br.sEnd);
      if (crossing) {
        const u = (s - crossing.sStart) / (crossing.sEnd - crossing.sStart);
        const [fromPos, fromY, toPos, toY] =
          crossing.fromSide === 1
            ? [rightWallPos, rightWallY, leftWallPos, leftWallY]
            : [leftWallPos, leftWallY, rightWallPos, rightWallY];
        const i0 = Math.round(crossing.sStart);
        const i1 = Math.round(crossing.sEnd);
        if (crossing.role === 'main_merge') {
          const su = smoothstep(0, 1, Math.pow(u, 1.44));
          const p = new THREE.Vector3().lerpVectors(fromPos[i], toPos[i], su);
          const chordY = fromY[i0] + (toY[i1] - fromY[i0]) * u;
          const landMatch = smoothstep(0.66, 0.86, u);
          const baseY = chordY * (1.0 - landMatch) + toY[i] * landMatch;
          p.y = baseY + this.bridgeVerticalCurve(crossing, u);
          mainPos[i] = p;
          mainY[i] = p.y;
        } else {
          const p = new THREE.Vector3().lerpVectors(fromPos[i], toPos[i], smootherstep(0, 1, u));
          p.y = fromY[i0] + (toY[i1] - fromY[i0]) * u + this.bridgeVerticalCurve(crossing, u);
          mainPos[i] = p;
          mainY[i] = p.y;
        }
      } else if (this.mainWallSide(s) === 1) {
        mainPos[i] = rightWallPos[i].clone();
        mainY[i] = rightWallY[i];
      } else {
        mainPos[i] = leftWallPos[i].clone();
        mainY[i] = leftWallY[i];
      }

      // --- ALT BRANCH: handles standard_bridge, long_duel, double_cross, AND tunnel_shortcut seamlessly! ---
      const activeFork = this.forkZones.find((fz) => s >= fz.sWidenStart && s <= fz.sMergeEnd);
      if (!activeFork) {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      } else if (activeFork.kind === 'tunnel_shortcut' && tunnelSplineMap.has(activeFork)) {
        const ts = tunnelSplineMap.get(activeFork)!;
        const fromSide = activeFork.fromSide ?? -1;
        const [fromPos, fromY] = fromSide === 1 ? [rightWallPos, rightWallY] : [leftWallPos, leftWallY];
        const fromRight = wallTrailRight(fromPos, i);
        if (s < ts.sStart) {
          const peel = smootherstep(activeFork.sWidenStart, ts.sStart, s) * ts.peelDist * fromSide;
          altPos[i] = fromPos[i].clone().addScaledVector(fromRight, peel);
          altY[i] = fromY[i];
        } else if (s <= ts.sEnd) {
          const u = (s - ts.sStart) / Math.max(1, ts.sEnd - ts.sStart);
          const pos = evalHermite3(ts.pEntry, ts.m0, ts.pExit, ts.m1, u);
          // Guarantee the tunnel bore always stays >= 13.4m inside solid cliff rock even on outer bends!
          const cliffDepth = ((pos.x - fromPos[i].x) * fromRight.x + (pos.z - fromPos[i].z) * fromRight.z) * fromSide;
          if (cliffDepth < ts.peelDist - 0.35) {
            const push = ts.peelDist - 0.35 - cliffDepth;
            pos.x += fromRight.x * fromSide * push;
            pos.z += fromRight.z * fromSide * push;
          }
          pos.y = ts.yEntry + (ts.yExit - ts.yEntry) * u;
          altPos[i] = pos;
          altY[i] = pos.y;
        } else {
          const peel = (1.0 - smootherstep(ts.sEnd, activeFork.sMergeEnd, s)) * ts.peelDist * fromSide;
          altPos[i] = fromPos[i].clone().addScaledVector(fromRight, peel);
          altY[i] = fromY[i];
        }
      } else if (activeFork.forkBridge) {
        const fb = activeFork.forkBridge;
        const rb = activeFork.returnBridge ?? null;
        const fromSide = activeFork.fromSide ?? fb.fromSide;
        const peelSign: -1 | 1 = activeFork.forkSide ?? (fromSide === -1 ? 1 : -1);
        const [fromPos, fromY, toPos, toY] =
          fromSide === 1
            ? [rightWallPos, rightWallY, leftWallPos, leftWallY]
            : [leftWallPos, leftWallY, rightWallPos, rightWallY];

        if (s < fb.sStart) {
          const fromRight = wallTrailRight(fromPos, i);
          const peel = smootherstep(activeFork.sWidenStart, fb.sStart, s) * 7.4 * peelSign;
          altPos[i] = fromPos[i].clone().addScaledVector(fromRight, peel);
          altY[i] = fromY[i];
        } else if (s <= fb.sEnd) {
          const fromRight = wallTrailRight(fromPos, i);
          const u = (s - fb.sStart) / (fb.sEnd - fb.sStart);
          const su = smoothstep(0, 1, Math.pow(u, 0.85));
          const startSpur = fromPos[i].clone().addScaledVector(fromRight, 7.4 * peelSign * (1.0 - su));
          const p = new THREE.Vector3().lerpVectors(startSpur, toPos[i], su);
          const i0 = Math.round(fb.sStart);
          const i1 = Math.round(fb.sEnd);
          const chordY = fromY[i0] + (toY[i1] - fromY[i0]) * u;
          p.y = chordY + this.bridgeVerticalCurve(fb, u);
          altPos[i] = p;
          altY[i] = p.y;
        } else if (rb && s >= rb.sStart && s <= rb.sEnd) {
          // Double-cross return bridge bringing alt cleanly back from opposite wall to main's wall!
          const u = (s - rb.sStart) / (rb.sEnd - rb.sStart);
          const su = smoothstep(0, 1, Math.pow(u, 1.35));
          const p = new THREE.Vector3().lerpVectors(toPos[i], fromPos[i], su);
          const i0 = Math.round(rb.sStart);
          const i1 = Math.round(rb.sEnd);
          const chordY = toY[i0] + (fromY[i1] - toY[i0]) * u;
          const landMatch = smoothstep(0.66, 0.86, u);
          p.y = chordY * (1.0 - landMatch) + fromY[i] * landMatch + this.bridgeVerticalCurve(rb, u);
          altPos[i] = p;
          altY[i] = p.y;
        } else if (rb && s > rb.sEnd) {
          altPos[i] = fromPos[i].clone();
          altY[i] = fromY[i];
        } else {
          altPos[i] = toPos[i].clone();
          altY[i] = toY[i];
        }
      } else {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      }

      // --- 4. Store Dual-Wall Terrain Row Metadata for CanyonGenerator ---
      const baseHW = baseHWArr[i];
      const leftShelfWeight = shelfWeight(leftShelves, s);
      const rightShelfWeight = shelfWeight(rightShelves, s);
      let leftHW = baseHW;
      let rightHW = baseHW;
      let leftExtraOuterWidth = 0;
      let rightExtraInnerWidth = 0;
      let leftExtraCliffWidth = 0;
      let rightExtraCliffWidth = 0;

      for (const fz of this.forkZones) {
        if (fz.kind === 'tunnel_shortcut' && fz.tunnelZone) {
          const fFrom = fz.fromSide ?? -1;
          const tz = fz.tunnelZone;
          const entryFlare =
            smootherstep(fz.sWidenStart - 6, tz.sStart - 2, s) *
            (1.0 - smoothstep(tz.sStart + 2, tz.sStart + 10, s)) *
            14.2;
          const exitFlare =
            smoothstep(tz.sEnd - 10, tz.sEnd - 2, s) *
            (1.0 - smootherstep(tz.sEnd + 2, fz.sMergeEnd + 6, s)) *
            14.2;
          const cFlare = Math.max(entryFlare, exitFlare);
          if (fFrom === -1) leftExtraCliffWidth = Math.max(leftExtraCliffWidth, cFlare);
          else rightExtraCliffWidth = Math.max(rightExtraCliffWidth, cFlare);
          continue;
        }
        const fb = fz.forkBridge;
        const endBr = fz.returnBridge ?? fz.mergeBridge;
        if (!fb || !endBr) continue;
        const fFrom = fz.fromSide ?? fb.fromSide;
        const fTo = fz.toSide ?? fb.toSide;
        const forkFlare =
          smootherstep(fz.sWidenStart - 10, fb.sStart - 4, s) *
          (1.0 - smoothstep(fb.sStart + 1, fb.sStart + 11, s)) *
          6.3;
        const mergeFlare =
          smoothstep(endBr.sEnd - 3, endBr.sEnd + 5, s) *
          (1.0 - smoothstep(endBr.sEnd + 16, endBr.sEnd + 36, s)) *
          2.4;
        if (fFrom === -1) {
          leftExtraOuterWidth = Math.max(leftExtraOuterWidth, forkFlare);
        } else {
          rightExtraInnerWidth = Math.max(rightExtraInnerWidth, forkFlare);
        }
        const mergeWall = fz.returnBridge ? fFrom : fTo;
        if (mergeWall === -1) {
          leftExtraOuterWidth = Math.max(leftExtraOuterWidth, mergeFlare);
        } else {
          rightExtraInnerWidth = Math.max(rightExtraInnerWidth, mergeFlare);
        }
        const altShelfEnd = fz.returnBridge ? fz.returnBridge.sStart + 8 : fz.sMergeEnd + 8;
        if (s >= fb.sEnd - 8 && s <= altShelfEnd) {
          if (fTo === -1) leftHW = Math.max(leftHW, 4.45);
          else rightHW = Math.max(rightHW, 4.45);
        }
      }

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
        leftExtraCliffWidth,
        leftShelfWeight,
        rightPos: rightWallPos[i],
        rightY: rightWallY[i],
        rightHalfWidth: rightHW,
        rightExtraInnerWidth,
        rightExtraCliffWidth,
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
      const jc: JumpCrossingDef = {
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
      };
      // The landing's height comes from the baked trail (elevation waves and undulation on top of the step), so the
      // layout's nominal speed can be well short of what the gap really takes. Store the real figure plus a margin:
      // respawns resume at it.
      let need = this.jumpClearSpeedOf(jc);
      // Just past a bridge in a wide valley the trail swings out so fast that 25 m of s can be 90 m of air: bring the
      // far lip in until the run-up can carry the bike over
      while (jc.kind === 'gorge_gap' && !(need <= MAX_GAP_SPEED) && jc.sLand - jc.sTakeoff > 7) {
        jc.sLand = lj.sLand = jc.sLand - 1;
        jc.yLand = mainY[Math.min(count - 1, Math.round(jc.sLand))];
        need = this.jumpClearSpeedOf(jc);
      }
      if (Number.isFinite(need)) jc.minClearSpeed = Math.round((need + 1.5) * 10) / 10;
      // The layout sizes gaps along s before the trail exists; where it runs long (a gap across a bend's outside) the
      // run-up's boost pad has to carry the bike to the real figure, plus the speed the kicker's climb takes off it
      for (const bp of this.boostPads) {
        if (bp.branch !== 'main' || bp.sEnd > jc.sTakeoff || bp.sEnd < jc.sTakeoff - jc.kickerLength - 10) continue;
        bp.targetSpeed = Math.max(bp.targetSpeed, Math.min(MAX_RUN_UP_SPEED, jc.minClearSpeed + 1.5));
      }
      this.jumpCrossings.push(jc);
    }

    // 5c. Resolve 3D gravity-defying stunt structures (Death Loops & Corkscrews) into world-space StuntDefs!
    this.resolveStunts(mainPos, (at) => this.mainWallSide(at) || this.startSide, true);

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

  /**
   * Fits each layout stunt placement onto the trail as a world-space StuntDef. `mainPos` is the main trail's position
   * per sample. Circuits place their stunts on spans they already checked, so they pass `searchShift` false: a span
   * that does not fit is dropped rather than slid onto a stretch the circuit never checked.
   */
  private resolveStunts(mainPos: THREE.Vector3[], wallSideAt: (s: number) => -1 | 0 | 1, searchShift: boolean): void {
    const count = mainPos.length;
    for (const sp of this.layout.stunts) {
      const targetSpan = Math.max(44, sp.sEnd - sp.sStart);
      const minSpan = sp.kind === 'death_loop' ? 38 : 48;
      let i0 = Math.max(0, Math.min(count - 2, Math.round(sp.sStart)));
      let i1 = Math.max(i0 + 1, Math.min(count - 1, Math.round(sp.sEnd)));
      const wallAtStart = wallSideAt(i0 * this.sampleStep);

      // Helper to check if index k stays cleanly on the same cliff wall and clear of bridges/drops
      const isClearMainIdx = (k: number): boolean => {
        if (k < 20 || k >= count - 25) return false;
        const sk = k * this.sampleStep;
        if (wallSideAt(sk) !== wallAtStart) return false;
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

      if (!isCleanSpan(resolved) && searchShift) {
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
      if (rawDist < 26 || resolved.dot < 0.50 || resolved.grade > 0.60 || resolved.maxAbsBow > 7.5) {
        // Downgrade orphaned stunt section & strip its approach boost pad so PaceNotes & world stay consistent
        for (const sec of this.layout.sections) {
          if (sec.type === sp.kind && sec.sEnd >= sp.sStart - 4 && sec.sStart <= sp.sEnd + 4) {
            sec.type = 'classic';
            sec.name = 'CANYON RUN';
          }
        }
        for (let bi = this.boostPads.length - 1; bi >= 0; bi--) {
          const bp = this.boostPads[bi];
          if (
            bp.branch === 'main' &&
            bp.sEnd >= sp.sStart - 22 &&
            bp.sStart <= sp.sEnd + 6 &&
            Math.abs(bp.dCenter) < 4
          ) {
            this.boostPads.splice(bi, 1);
          }
        }
        continue;
      }

      const spanLength = rawDist;
      const forward = new THREE.Vector3(dx / rawDist, 0, dz / rawDist);
      const right = new THREE.Vector3(-forward.z, 0, forward.x);
      const resolvedStart = i0 * this.sampleStep;
      const resolvedEnd = i1 * this.sampleStep;
      const wallAtMid = wallSideAt((resolvedStart + resolvedEnd) * 0.5) || wallAtStart;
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

    const mainForkBlocked: [number, number][] = [];
    const altOutsideBlocked: [number, number][] = [];
    let altCursor = 0;
    for (const fz of this.forkZones) {
      if (fz.kind === 'tunnel_shortcut' && fz.tunnelZone) {
        mainForkBlocked.push([fz.sWidenStart - 4, fz.tunnelZone.sStart + 8]);
        mainForkBlocked.push([fz.tunnelZone.sEnd - 8, fz.sMergeEnd + 4]);
        continue;
      }
      const fb = fz.forkBridge;
      const endBr = fz.returnBridge ?? fz.mergeBridge;
      if (!fb || !endBr) continue;
      mainForkBlocked.push([fz.sWidenStart - 4, fb.sEnd + 4]);
      mainForkBlocked.push([endBr.sStart - 6, fz.sMergeEnd + 4]);
      altOutsideBlocked.push([altCursor, fb.sEnd + 6]);
      altCursor = endBr.sStart - 8;
    }
    altOutsideBlocked.push([altCursor, end]);

    return new TrailRelief(this.noise, end, {
      main: [...blockedOn('main'), [0, 24], ...mainForkBlocked, [end - 70, end]],
      // Each alt line only has a ledge of its own between its fork bridge and its merge bridge
      alt: [...blockedOn('alt'), ...altOutsideBlocked],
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
    for (const fz of this.forkZones) {
      const fb = fz.forkBridge;
      const endBr = fz.returnBridge ?? fz.mergeBridge;
      if (fb && endBr && side === (fz.toSide ?? fb.toSide) && s > fb.sEnd && s < endBr.sStart) {
        return 'alt';
      }
    }
    return null;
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
    const mainCrossings = this.mainCrossings;

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const iPrev = Math.max(0, i - 3);
      const iNext = Math.min(count - 1, i + 3);
      const tx = posArr[iNext].x - posArr[iPrev].x;
      const tz = posArr[iNext].z - posArr[iPrev].z;
      const tLen = Math.hypot(tx, tz) || 1;
      const tangent2D = new THREE.Vector3(tx / tLen, 0, tz / tLen);
      const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);
      // World metres per unit of s. On linear runs s follows the canyon, so where the trail swings across the gorge
      // (every bridge) or hugs the outside of a bend it covers far more ground than its s span: BikePhysics divides
      // its s advance by this so the bike moves at its speedometer speed.
      const pA = posArr[Math.max(0, i - 1)];
      const pB = posArr[Math.min(count - 1, i + 1)];
      const arcSpan = (Math.min(count - 1, i + 1) - Math.max(0, i - 1)) * this.sampleStep || 1;
      const sampleArcScale = Math.max(0.45, Math.hypot(pB.x - pA.x, pB.z - pA.z) / arcSpan);

      const dw = this.dualWallRows[i];

      // Determine active bridge, tunnel bore, or canyon wall side for this branch
      let onBridge: BridgeDef | null = null;
      let bridgeU = 0;
      let wallSide: -1 | 0 | 1 = -1;
      let inAltTunnel = false;

      const activeTunnelFork =
        branch === 'alt'
          ? (this.forkZones.find(
              (fz) => fz.kind === 'tunnel_shortcut' && fz.tunnelZone && s >= fz.tunnelZone.sStart && s <= fz.tunnelZone.sEnd
            ) ?? null)
          : null;

      if (activeTunnelFork) {
        inAltTunnel = true;
        wallSide = 0;
      } else {
        const activeBridgeFork =
          branch === 'alt'
            ? (this.forkZones.find((fz) => {
                const fb = fz.forkBridge;
                const endBr = fz.returnBridge ?? fz.mergeBridge;
                return Boolean(fb && endBr && s >= fb.sStart && s <= endBr.sEnd);
              }) ?? null)
            : null;
        let crossing: BridgeDef | null = null;
        if (activeBridgeFork && activeBridgeFork.forkBridge) {
          const fb = activeBridgeFork.forkBridge;
          const rb = activeBridgeFork.returnBridge ?? null;
          if (s <= fb.sEnd) crossing = fb;
          else if (rb && s >= rb.sStart && s <= rb.sEnd) crossing = rb;
        } else {
          crossing = mainCrossings.find((br) => s >= br.sStart && s <= br.sEnd) ?? null;
        }
        if (crossing) {
          onBridge = crossing;
          bridgeU = (s - crossing.sStart) / (crossing.sEnd - crossing.sStart);
          wallSide = 0;
        } else {
          wallSide = activeBridgeFork
            ? (activeBridgeFork.toSide ?? activeBridgeFork.forkBridge!.toSide)
            : this.mainWallSide(s);
        }
      }

      let leftBound: BoundaryType;
      let rightBound: BoundaryType;
      let halfWidth: number;

      if (inAltTunnel) {
        leftBound = 'wall';
        rightBound = 'wall';
        halfWidth = 4.5;
      } else if (onBridge) {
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
        this.layout.tunnels.some(
          (t) =>
            (t.branch ?? 'main') === 'main' &&
            t.style !== 'gallery' &&
            t.style !== 'bore_gallery' &&
            s > t.sStart &&
            s < t.sEnd
        )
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
      const slopeTan = (yNext - yPrev) / (dsSpan * sampleArcScale);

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
        arcScale: sampleArcScale,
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

  /**
   * The few `sampleDualWall` fields `getSurfaceInfo` reads, interpolated the same way, written into a reused
   * object instead of a new row sample.
   */
  private sampleShelfFlare(s: number): ShelfFlare {
    const clamped = this.isRingCanyon
      ? ((s % this.canyonLength) + this.canyonLength) % this.canyonLength
      : Math.max(0, Math.min(this.canyonLength, s));
    const idx0 = Math.min(this.dualWallRows.length - 1, Math.floor(clamped / this.sampleStep));
    const idx1 = this.isRingCanyon
      ? (idx0 + 1) % this.dualWallRows.length
      : Math.min(this.dualWallRows.length - 1, idx0 + 1);
    const t = clamped / this.sampleStep - idx0;
    const out = this.shelfFlare;
    const a = this.dualWallRows[idx0];
    if (idx0 === idx1 || t <= 0.0001) {
      out.leftPosX = a.leftPos.x;
      out.leftPosZ = a.leftPos.z;
      out.leftExtraOuterWidth = a.leftExtraOuterWidth;
      out.leftExtraCliffWidth = a.leftExtraCliffWidth ?? 0;
      out.rightPosX = a.rightPos.x;
      out.rightPosZ = a.rightPos.z;
      out.rightExtraInnerWidth = a.rightExtraInnerWidth;
      out.rightExtraCliffWidth = a.rightExtraCliffWidth ?? 0;
      return out;
    }
    const b = this.dualWallRows[idx1];
    out.leftPosX = a.leftPos.x + (b.leftPos.x - a.leftPos.x) * t;
    out.leftPosZ = a.leftPos.z + (b.leftPos.z - a.leftPos.z) * t;
    out.leftExtraOuterWidth = a.leftExtraOuterWidth + (b.leftExtraOuterWidth - a.leftExtraOuterWidth) * t;
    out.leftExtraCliffWidth =
      (a.leftExtraCliffWidth ?? 0) + ((b.leftExtraCliffWidth ?? 0) - (a.leftExtraCliffWidth ?? 0)) * t;
    out.rightPosX = a.rightPos.x + (b.rightPos.x - a.rightPos.x) * t;
    out.rightPosZ = a.rightPos.z + (b.rightPos.z - a.rightPos.z) * t;
    out.rightExtraInnerWidth = a.rightExtraInnerWidth + (b.rightExtraInnerWidth - a.rightExtraInnerWidth) * t;
    out.rightExtraCliffWidth =
      (a.rightExtraCliffWidth ?? 0) + ((b.rightExtraCliffWidth ?? 0) - (a.rightExtraCliffWidth ?? 0)) * t;
    return out;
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
      leftExtraCliffWidth: (a.leftExtraCliffWidth ?? 0) + ((b.leftExtraCliffWidth ?? 0) - (a.leftExtraCliffWidth ?? 0)) * t,
      leftShelfWeight: a.leftShelfWeight + (b.leftShelfWeight - a.leftShelfWeight) * t,
      rightPos: new THREE.Vector3().lerpVectors(a.rightPos, b.rightPos, t),
      rightY: a.rightY + (b.rightY - a.rightY) * t,
      rightHalfWidth: a.rightHalfWidth + (b.rightHalfWidth - a.rightHalfWidth) * t,
      rightExtraInnerWidth: a.rightExtraInnerWidth + (b.rightExtraInnerWidth - a.rightExtraInnerWidth) * t,
      rightExtraCliffWidth: (a.rightExtraCliffWidth ?? 0) + ((b.rightExtraCliffWidth ?? 0) - (a.rightExtraCliffWidth ?? 0)) * t,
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

  /** World metres per unit of s at `s` (see `PathSample.arcScale`), interpolated like `samplePath` but without a sample. */
  arcScaleAt(s: number, branch: PathBranch = 'main'): number {
    const arr = branch === 'alt' ? this.altSamples : this.samples;
    const lastIdx = arr.length - 1;
    const clamped = this.isCircuit ? this.wrapS(s) : Math.max(0, Math.min(this.totalLength, s));
    const idx1 = Math.min(lastIdx, Math.floor(clamped / this.sampleStep));
    const loopN = this.isCircuit ? this.totalLength : lastIdx;
    const idx2 = this.isCircuit ? (idx1 + 1) % loopN : Math.min(lastIdx, idx1 + 1);
    const t = clamped / this.sampleStep - idx1;
    if (idx1 === idx2 || t <= 0.00001) return Math.max(0.45, arr[idx1].arcScale ?? 1);
    const idx0 = this.isCircuit ? (idx1 - 1 + loopN) % loopN : Math.max(0, idx1 - 1);
    const idx3 = this.isCircuit ? (idx2 + 1) % loopN : Math.min(lastIdx, idx2 + 1);
    return catmullPace(arr[idx0], arr[idx1], arr[idx2], arr[idx3], t, this.sampleStep);
  }

  /** The s reached after `metres` of world travel from `s` (negative goes back), integrating `arcScaleAt`. */
  advanceWorldS(s: number, metres: number, branch: PathBranch = 'main'): number {
    const steps = Math.max(1, Math.ceil(Math.abs(metres) / 0.5));
    const stepM = metres / steps;
    let cur = s;
    for (let i = 0; i < steps; i++) {
      const mid = this.advanceS(cur, (stepM * 0.5) / this.arcScaleAt(cur, branch));
      cur = this.advanceS(cur, stepM / this.arcScaleAt(mid, branch));
    }
    return cur;
  }

  samplePath(s: number, branch: PathBranch = 'main'): PathSample {
    return this.pathSampleAt(s, branch, null);
  }

  /**
   * `samplePath` without allocating: fills and returns `out`, a sample the caller owns (see `createPathSample`).
   * For the physics hot path; `out` is overwritten on the next call, so never store it.
   */
  samplePathInto(s: number, branch: PathBranch, out: PathSample): PathSample {
    return this.pathSampleAt(s, branch, out);
  }

  private pathSampleAt(s: number, branch: PathBranch, into: PathSample | null): PathSample {
    const arr = branch === 'alt' ? this.altSamples : this.samples;
    const lastIdx = arr.length - 1;
    const clamped = this.isCircuit ? this.wrapS(s) : Math.max(0, Math.min(this.totalLength, s));
    const idx1 = Math.min(lastIdx, Math.floor(clamped / this.sampleStep));
    const loopN = this.isCircuit ? this.totalLength : lastIdx;
    const idx2 = this.isCircuit ? (idx1 + 1) % loopN : Math.min(lastIdx, idx1 + 1);
    const t = clamped / this.sampleStep - idx1;

    if (idx1 === idx2 || t <= 0.00001) return into ? copyPathSample(arr[idx1], into) : arr[idx1];
    const idx0 = this.isCircuit ? (idx1 - 1 + loopN) % loopN : Math.max(0, idx1 - 1);
    const idx3 = this.isCircuit ? (idx2 + 1) % loopN : Math.min(lastIdx, idx2 + 1);

    const p0 = arr[idx0];
    const a = arr[idx1];
    const b = arr[idx2];
    const p3 = arr[idx3];
    const out = into ?? createPathSample();

    // C1-continuous Catmull-Rom cubic evaluation eliminates 1.0m polyline facet/slope kinks at high speed
    const t2 = t * t;
    const t3 = t2 * t;
    const tx = catmullRom(p0.trailPos.x, a.trailPos.x, b.trailPos.x, p3.trailPos.x, t, t2, t3);
    const tz = catmullRom(p0.trailPos.z, a.trailPos.z, b.trailPos.z, p3.trailPos.z, t, t2, t3);
    const ledgeY = catmullRom(p0.ledgeY, a.ledgeY, b.ledgeY, p3.ledgeY, t, t2, t3);

    const dx = catmullRomDeriv(p0.trailPos.x, a.trailPos.x, b.trailPos.x, p3.trailPos.x, t, t2);
    const dz = catmullRomDeriv(p0.trailPos.z, a.trailPos.z, b.trailPos.z, p3.trailPos.z, t, t2);
    const dLen = Math.hypot(dx, dz);
    const tangent2D = out.tangent2D;
    if (dLen > 1e-5) tangent2D.set(dx / dLen, 0, dz / dLen);
    else tangent2D.lerpVectors(a.tangent2D, b.tangent2D, t).normalize();
    out.right2D.set(-tangent2D.z, 0, tangent2D.x);
    out.riverRight2D.lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize();
    const pick = t < 0.5 ? a : b;

    out.s = clamped;
    out.trailPos.set(tx, ledgeY, tz);
    out.riverCenter.lerpVectors(a.riverCenter, b.riverCenter, t);
    out.riverY = a.riverY + (b.riverY - a.riverY) * t;
    out.riverHalfWidth = a.riverHalfWidth + (b.riverHalfWidth - a.riverHalfWidth) * t;
    out.ledgeY = ledgeY;
    out.halfWidth = a.halfWidth + (b.halfWidth - a.halfWidth) * t;
    out.slopeTan = a.slopeTan + (b.slopeTan - a.slopeTan) * t;
    out.curvature = a.curvature + (b.curvature - a.curvature) * t;
    out.wallSide = pick.wallSide;
    out.leftBound = pick.leftBound;
    out.rightBound = pick.rightBound;
    out.onBridge = pick.onBridge;
    out.bridgeU = a.bridgeU + (b.bridgeU - a.bridgeU) * t;
    out.canyonU = pick.canyonU;
    out.canyonSide = pick.canyonSide;
    out.tier = pick.tier;
    out.travelDir = pick.travelDir;
    out.arcScale = a.arcScale !== undefined ? Math.max(0.45, dLen / this.sampleStep) : undefined;
    return out;
  }

  /**
   * Returns the collapsed-bridge set to its start-of-run state: the seed's pre-broken linear bridges stay broken
   * (their planks are missing from the world mesh), while bridges that collapsed during the run stand again.
   */
  resetCollapsedBridges(): void {
    this.collapsedBridgeIds.clear();
    for (const id of this.preCollapsedBridgeIds) this.collapsedBridgeIds.add(id);
    this.brokenDeckIds.clear();
  }

  /**
   * Height and gradient of a jump crossing's takeoff kicker at `ws`. Shared by physics (`getSurfaceInfo`) and the
   * ramp mesh (`CanyonGenerator`) so they stay 1:1.
   *
   * - `slopeTan` is the true derivative of `y`. The bike's vertical speed on the ground is `speed * slopeTan`, so a
   *   gradient steeper than the surface (the old 0.24 / 0.42 minimum) made it outrun the ramp and leave the ground at
   *   the ramp's first metre, well before the lip.
   * - On linear runs the ramp sits on the trail beneath it (`trailY`), which usually descends toward the lip. Anchoring
   *   it to the lip's height instead put the ramp's start below the trail: a buried mesh and a step down in physics.
   *   Circuits shape their own level takeoff pad, so there the ramp stays on `yTakeoff`.
   * - Past `sTakeoff` the surface carries straight on at the lip's gradient for the short solid lip before the open
   *   gap. A flat lip top would fall away under the bike, which would then already be airborne on reaching the gap and
   *   miss the launch `BikePhysics` gives a grounded bike there (the one `minClearSpeed` is sized for).
   * The result is shared between calls: read it at once.
   */
  jumpKickerProfile(
    jc: JumpCrossingDef,
    ws: number,
    trailY: number,
    trailSlopeTan: number
  ): { y: number; slopeTan: number } {
    const kickLen = Math.max(1, jc.kickerLength);
    const lipRampSlope = (jc.kickerHeight * 1.6) / kickLen;
    // y is shaped along s; `slopeTan` (like `trailSlopeTan`) is per world metre, so s gradients divide by arcScale
    const arc = this.arcScaleAt(ws, jc.branch);
    const out = this.kickerProfile;
    if (ws > jc.sTakeoff) {
      const trailSlopeS = this.isCircuit
        ? 0
        : this.samplePathInto(jc.sTakeoff, jc.branch, this.shapeSample).slopeTan * this.arcScaleAt(jc.sTakeoff, jc.branch);
      const lipSlope = lipRampSlope + trailSlopeS;
      out.y = jc.yTakeoff + jc.kickerHeight + lipSlope * (ws - jc.sTakeoff);
      out.slopeTan = lipSlope / arc;
      return out;
    }
    const u = Math.max(0, (ws - (jc.sTakeoff - jc.kickerLength)) / kickLen);
    out.y = (this.isCircuit ? jc.yTakeoff : trailY) + jc.kickerHeight * Math.pow(u, 1.6);
    out.slopeTan = (this.isCircuit ? 0 : trailSlopeTan) + (lipRampSlope * Math.pow(u, 0.6)) / arc;
    return out;
  }

  /** Computes the exact 20m blown-out center gap & emergency launch ramp on a Lap-3 collapsed bridge. */
  getCollapsedBridgeGap(br: BridgeDef): { sRampStart: number; sGapStart: number; sGapEnd: number } {
    // Sized in world metres: a bridge's s span is much shorter than its deck (see `PathSample.arcScale`)
    const cached = this.collapsedGapCache.get(br);
    if (cached) return cached;
    const mid = (br.sStart + br.sEnd) * 0.5;
    const deckLen = this.worldLengthBetween(br.sStart, br.sEnd, br.branch);
    const halfGap = Math.min(10.0, Math.max(6.5, deckLen * 0.24));
    const sGapStart = this.advanceWorldS(mid, -halfGap, br.branch);
    const sGapEnd = this.advanceWorldS(mid, halfGap, br.branch);
    const sRampStart = Math.max(br.sStart + 2, this.advanceWorldS(sGapStart, -11.0, br.branch));
    const gap = { sRampStart, sGapStart, sGapEnd };
    this.collapsedGapCache.set(br, gap);
    return gap;
  }

  /** World metres of trail from `sA` forward to `sB` (wrapping on circuits). */
  worldLengthBetween(sA: number, sB: number, branch: PathBranch = 'main'): number {
    const span = this.isCircuit ? (this.wrapDelta(sB, sA) + this.totalLength) % this.totalLength : sB - sA;
    let len = 0;
    for (let u = 0; u < span; u += 0.5) {
      const step = Math.min(0.5, span - u);
      len += step * this.arcScaleAt(sA + u + step * 0.5, branch);
    }
    return len;
  }

  /**
   * `jumpClearSpeed` for a jump on this path: the gap measured in world metres and the lip's gradient per world metre,
   * as `jumpKickerProfile` hands it to the bike (the kicker is shaped along s, which can be shorter or longer than the
   * ground it covers).
   */
  jumpClearSpeedOf(jc: JumpCrossingDef, maxSpeed = 40): number {
    const lipRampSlope = (jc.kickerHeight * 1.6) / Math.max(1, jc.kickerLength);
    const trailSlope = this.isCircuit ? 0 : this.samplePath(jc.sTakeoff, jc.branch).slopeTan;
    const lipSlope = trailSlope + lipRampSlope / this.arcScaleAt(jc.sTakeoff, jc.branch);
    return jumpClearSpeed(jc, lipSlope, maxSpeed, this.worldLengthBetween(jc.sTakeoff, jc.sLand, jc.branch));
  }

  /**
   * Computes exact rideable ground elevation & boundary physics at (s, d) on either branch,
   * accounting for left/right ledges, stacked circuit tiers, bridges, bore tunnels, kickers,
   * strata drop lips, multi-level gap jumps (strict vs forgiving), and collapsed Lap-3 bridges.
   */
  getSurfaceInfo(s: number, d: number, riderY?: number, branch: PathBranch = 'main'): SurfaceQuery {
    return this.getSurfaceInfoInto(s, d, riderY, branch, createSurfaceQuery());
  }

  /** `getSurfaceInfo` without allocating: fills and returns `out`, which the next call with it overwrites. */
  getSurfaceInfoInto(s: number, d: number, riderY: number | undefined, branch: PathBranch, out: SurfaceQuery): SurfaceQuery {
    const ws = this.wrapS(s);
    const ps = this.samplePathInto(ws, branch, this.surfaceSample);
    const hw = ps.halfWidth;
    // `ps.slopeTan` is per world metre; gradients measured along s below divide by this to match it
    const arc = Math.max(0.45, ps.arcScale ?? 1);
    // Match the exact visual shelf width on BOTH main & alt branches (including Y-fork spur and merge terrace!)
    let extraLeft = 0;
    let extraRight = 0;
    if (!this.isCircuit) {
      const dw = this.sampleShelfFlare(ws);
      if (ps.wallSide === -1) {
        const cliffFlare = dw.leftExtraCliffWidth;
        if (branch === 'main') {
          extraRight = dw.leftExtraOuterWidth;
          extraLeft = cliffFlare;
        } else {
          const peelDot = (ps.trailPos.x - dw.leftPosX) * ps.right2D.x + (ps.trailPos.z - dw.leftPosZ) * ps.right2D.z;
          if (peelDot >= 0) {
            extraLeft = peelDot;
            extraRight = Math.max(0, dw.leftExtraOuterWidth - peelDot);
          } else {
            extraRight = -peelDot;
            extraLeft = Math.max(0, cliffFlare + peelDot);
          }
        }
      } else if (ps.wallSide === 1) {
        const cliffFlare = dw.rightExtraCliffWidth;
        if (branch === 'main') {
          extraLeft = dw.rightExtraInnerWidth;
          extraRight = cliffFlare;
        } else {
          const peelDot = (ps.trailPos.x - dw.rightPosX) * ps.right2D.x + (ps.trailPos.z - dw.rightPosZ) * ps.right2D.z;
          if (peelDot <= 0) {
            extraRight = -peelDot;
            extraLeft = Math.max(0, dw.rightExtraInnerWidth + peelDot);
          } else {
            extraLeft = peelDot;
            extraRight = Math.max(0, cliffFlare - peelDot);
          }
        }
      }
    } else if (this.forkZones.length > 0) {
      let activeCircuitFork: ForkZoneDef | undefined;
      for (const fz of this.forkZones) {
        if (ws >= fz.sWidenStart - 6 && ws <= fz.sSplitDecision + 14) {
          activeCircuitFork = fz;
          break;
        }
      }
      if (activeCircuitFork) {
        const fSide = activeCircuitFork.forkSide ?? 1;
        const flare = smoothstep(activeCircuitFork.sWidenStart - 4, activeCircuitFork.sSplitDecision + 4, ws) * 5.8;
        if (branch === 'main') {
          if (fSide > 0) extraRight = flare;
          else extraLeft = flare;
        } else {
          extraLeft = 3.2;
          extraRight = 3.2;
        }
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
      (inCollapsedGap && (!this.forgivingGaps || Math.abs(d) > 1.35)) ||
      (ps.onBridge !== null && this.brokenDeckIds.size > 0 && this.brokenDeckIds.has(ps.onBridge.id));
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
      out.groundY = chasmFloor;
      out.ledgeY = ps.ledgeY;
      out.slopeTan = ps.slopeTan;
      out.isOnLedge = false;
      out.isKicker = false;
      out.isDropLip = false;
      out.halfWidth = hw;
      out.minLedgeD = -(hw + (gapLeftBound === 'wall' ? 1.15 : 0.2));
      out.maxLedgeD = hw + (gapRightBound === 'wall' ? 1.15 : 0.2);
      out.leftWallMargin = gapLeftBound === 'wall' ? 0.30 : 0.42;
      out.rightWallMargin = gapRightBound === 'wall' ? 0.30 : 0.42;
      out.wallSide = keepWall ? ps.wallSide : 0;
      out.leftBound = gapLeftBound;
      out.rightBound = gapRightBound;
      out.onBridgeStyle = null;
      out.isPit = false;
      out.isGapAir = true;
      out.activeJump = activeJump;
      return out;
    }

    // Exact 1:1 visual boundary padding:
    // - Drop edges: 0.18m on canyon ledges, 0.42m on natural rock arches, 0.05m on rope bridge decks.
    // - Wall edges: match CanyonTerrainKernel cliff toe (+1.15m) on open cliffs and RockTunnel inner skins
    //   inside tunnels/caves/bores, with a smooth 6m portal funnel into bore apertures.
    let effHW = inCollapsedGap && this.forgivingGaps ? Math.min(hw, 1.35) : hw;
    if (
      collapsedGap !== null &&
      this.forgivingGaps &&
      ps.onBridge?.style === 'rope_suspension' &&
      ws >= collapsedGap.sGapStart - 8 &&
      ws < collapsedGap.sGapStart
    ) {
      // Rope railings funnel the rider onto the catwalk before the gap: off it is open air with no lip to clear
      const u = smoothstep(collapsedGap.sGapStart - 8, collapsedGap.sGapStart - 1, ws);
      effHW = hw + (Math.min(hw, 1.35) - hw) * u;
    }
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
    const roofStyle = roof ? roof.style : null;
    let leftPad = dropPad;
    let leftMargin = 0.42;
    if (ps.leftBound === 'wall') {
      const ext = wallExtentForSide(-1, ps.wallSide, roofStyle, boreBlend);
      leftPad = ext.pad;
      leftMargin = ext.margin;
    }
    let rightPad = dropPad;
    let rightMargin = 0.42;
    if (ps.rightBound === 'wall') {
      const ext = wallExtentForSide(1, ps.wallSide, roofStyle, boreBlend);
      rightPad = ext.pad;
      rightMargin = ext.margin;
    }
    const minLedgeD = -(effHW + leftPad) - extraLeft;
    const maxLedgeD = effHW + rightPad + extraRight;

    let groundY = ps.ledgeY;
    let slopeTan = ps.slopeTan;
    let isKicker = false;
    let isDropLip = false;

    if (activeJump && activeJump.hasBailout && !this.isCircuit) {
      // Forgiving mode: flat timber catwalk chord connecting takeoff lip to landing apron cleanly over the chasm
      const span = Math.max(1, activeJump.sLand - activeJump.sTakeoff);
      const uCat = Math.max(0, Math.min(1, (ws - activeJump.sTakeoff) / span));
      groundY = activeJump.yTakeoff + (activeJump.yLand - activeJump.yTakeoff) * uCat;
      slopeTan = (activeJump.yLand - activeJump.yTakeoff) / (span * arc);
    } else if (takeoffJump && !takeoffJump.hasBailout) {
      // Dedicated clean upward kicker ramp leading into a multi-level jump (immune to chord plunge past sTakeoff!)
      const kick = this.jumpKickerProfile(takeoffJump, ws, ps.ledgeY, ps.slopeTan);
      groundY = kick.y;
      slopeTan = kick.slopeTan;
      isKicker = true;
    } else if (collapsedEmergencyRamp && collapsedGap) {
      // Torn timber launch ramp right before the 20m Lap-3 broken-bridge gap!
      const rampLen = Math.max(0.5, collapsedGap.sGapStart - collapsedGap.sRampStart);
      const uRamp = Math.max(0, Math.min(1, (ws - collapsedGap.sRampStart) / rampLen));
      groundY += 2.8 * Math.pow(uRamp, 1.6);
      // The ramp's real gradient, with no minimum: see `jumpKickerProfile` for why a floor launches the bike early
      slopeTan = ps.slopeTan + (2.8 * 1.6 * Math.pow(uRamp, 0.6)) / (rampLen * arc);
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
        slopeTan += (this.relief.height(ws + 0.6, d, effHW, branch) - this.relief.height(ws - 0.6, d, effHW, branch)) / (1.2 * arc);
        if (branch === 'main' && (this.layout.banks.length > 0 || this.layout.fords.length > 0)) {
          groundY += this.trailShape(ws, d);
          slopeTan += (this.trailShape(ws + 0.5, d) - this.trailShape(ws - 0.5, d)) / arc;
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
          slopeTan += rampSlope / arc;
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

    out.groundY = groundY;
    out.ledgeY = ps.ledgeY;
    out.slopeTan = slopeTan;
    out.isOnLedge = isOnLedge;
    out.isKicker = isKicker;
    out.isDropLip = isDropLip;
    out.halfWidth = effHW;
    out.minLedgeD = minLedgeD;
    out.maxLedgeD = maxLedgeD;
    out.leftWallMargin = leftMargin;
    out.rightWallMargin = rightMargin;
    out.wallSide = ps.wallSide;
    out.leftBound = ps.leftBound;
    out.rightBound = ps.rightBound;
    out.onBridgeStyle = ps.onBridge ? ps.onBridge.style : null;
    out.isPit = pit > 1;
    out.isGapAir = false;
    out.activeJump = null;
    return out;
  }

  /** Converts (s, d, y) into 3D world coordinates on the given branch */
  toWorld(s: number, d: number, y: number, branch: PathBranch = 'main'): THREE.Vector3 {
    const ps = this.samplePathInto(s, branch, this.toWorldSample);
    return new THREE.Vector3(
      ps.trailPos.x + ps.right2D.x * d,
      y,
      ps.trailPos.z + ps.right2D.z * d
    );
  }
}
