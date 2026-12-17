import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';
import { CanyonTheme, createCanyonTheme, Route } from './CanyonTheme';
import { TrailRelief } from './TrailRelief';
import { BankZone, planRun, RoofStyle, RoofZone, RunLayout, SurfaceId, TrailSection } from './RunLayout';
import { bakeSafeLine } from './SafeLine';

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
  wallSide: -1 | 0 | 1;
  leftBound: BoundaryType;
  rightBound: BoundaryType;
  onBridgeStyle: BridgeStyle | null;
  /** Over a washed-out gap: dropping in is a crash, not a landing. */
  isPit: boolean;
}

/** A bend tight enough to call out to the rider. */
export interface TurnDef {
  sStart: number;
  sApex: number;
  dir: -1 | 1;
  radius: number;
}

/** Run length varies by seed, for rides of roughly one to two and a half minutes (m). */
const MIN_RUN_LENGTH = 1800;
const MAX_RUN_LENGTH = 4200;
export const START_ELEVATION = 535;
export const FINISH_ELEVATION = 10;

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
const ROOF_SHADE: Record<RoofStyle, number> = { tunnel: 0.95, cave: 1, gallery: 0.5 };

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
  readonly upstreamLength = 420;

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
  private readonly meanderAmp1: number;
  private readonly meanderFreq1: number;
  private readonly meanderPhase1: number;
  private readonly meanderAmp2: number;
  private readonly meanderFreq2: number;
  private readonly meanderPhase2: number;
  private readonly riverNoiseAmp: number;
  private readonly riverNoiseOffset: number;
  private readonly alcovePhaseL: number;
  private readonly alcovePhaseR: number;

  constructor(canyonSeed: string, theme?: CanyonTheme, route: Route = 'descent') {
    this.climbs = route === 'climb';
    this.downstreamLength = this.climbs ? 1620 : 940;
    // The way up is a different trail with its own layout, under the same sky & in the same rock
    const seed = this.climbs ? `${canyonSeed}-CLIMB` : canyonSeed;
    this.seed = seed;
    this.theme = theme ?? createCanyonTheme(canyonSeed);
    this.rng = new SeededRandom(seed);
    this.noise = new SimplexNoise(`${seed}-path`);
    this.isCanonicalSeed = seed.trim().toUpperCase() === 'KAIBAB-402';
    const lengthRng = new SeededRandom(`${seed}-length-v1`);
    this.totalLength = this.isCanonicalSeed
      ? 2400
      : Math.round(lengthRng.range(MIN_RUN_LENGTH, MAX_RUN_LENGTH) / 10) * 10;

    const layoutRng = new SeededRandom(`${seed}-layout-v2`);

    // Seed-varied river meander harmonics with strict curvature/slope caps (min radius >= 465m)
    // so every seed carves unique sweeping S-bends & reversals without ever folding an inner canyon wall!
    if (this.isCanonicalSeed) {
      this.meanderAmp1 = 142.0;
      this.meanderFreq1 = 0.0021;
      this.meanderPhase1 = 0.5;
      this.meanderAmp2 = 56.0;
      this.meanderFreq2 = 0.0049;
      this.meanderPhase2 = 2.1;
      this.riverNoiseAmp = 72.0;
      this.riverNoiseOffset = 12.3;
      this.alcovePhaseL = 0.8;
      this.alcovePhaseR = 2.4;
    } else {
      const sign1 = layoutRng.chance(0.5) ? 1 : -1;
      const sign2 = layoutRng.chance(0.5) ? 1 : -1;
      this.meanderFreq1 = layoutRng.range(0.0016, 0.0026);
      this.meanderFreq2 = layoutRng.range(0.0038, 0.0055);
      this.meanderPhase1 = layoutRng.range(0, Math.PI * 2);
      this.meanderPhase2 = layoutRng.range(0, Math.PI * 2);
      const rawA1 = layoutRng.range(108, 175) * this.theme.meanderScale;
      const rawA2 = layoutRng.range(34, 72) * this.theme.meanderScale;
      const maxCurv = rawA1 * this.meanderFreq1 * this.meanderFreq1 + rawA2 * this.meanderFreq2 * this.meanderFreq2;
      const maxSlope = rawA1 * this.meanderFreq1 + rawA2 * this.meanderFreq2;
      const safeScale = Math.min(1.0, 0.00215 / Math.max(1e-6, maxCurv), 0.66 / Math.max(1e-6, maxSlope));
      this.meanderAmp1 = rawA1 * safeScale * sign1;
      this.meanderAmp2 = rawA2 * safeScale * sign2;
      this.riverNoiseAmp = layoutRng.range(52, 92) * Math.min(1.15, this.theme.meanderScale);
      this.riverNoiseOffset = layoutRng.range(4, 140);
      this.alcovePhaseL = layoutRng.range(0, Math.PI * 2);
      this.alcovePhaseR = layoutRng.range(0, Math.PI * 2);
    }

    // Seed-varied fork & mandatory crossing positions:
    // Every seed has a distinct track rhythm — early vs late Y-fork, short vs extended Right-Wall ride,
    // varied bridge lengths & styles — while strictly respecting abutment & gallery clearances.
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
      // Short runs pull everything forward; long ones leave their extra distance for after the crossings
      const scale = Math.max(0.74, Math.min(1.2, this.totalLength / 2300));
      sForkSplit = Math.round(layoutRng.range(480, 760) * scale);
      const altSpan = Math.round(layoutRng.range(Math.max(280, br0Len + 195), 280 + 130 * scale));
      sMainCross = sForkSplit + altSpan;
      const mergeEndEst = sMainCross + br1Len + 28;
      const mandMin = mergeEndEst + 170;
      const mandMax = this.totalLength - 330 - br2Len;
      sMandCross = Math.round(layoutRng.range(mandMin, Math.max(mandMin + 12, Math.min(mandMax, mandMin + 420 * scale))));
    }

    this.forkZone = {
      sWidenStart: sForkSplit - 42,
      sSplitDecision: sForkSplit,
      sMergeEnd: sMainCross + br1Len + 28,
    };

    const styleA: BridgeStyle = this.rng.chance(0.5) ? 'rope_suspension' : 'rock_arch';
    const styleB: BridgeStyle = styleA === 'rope_suspension' ? 'rock_arch' : 'rope_suspension';
    const styleC: BridgeStyle = this.rng.chance(0.55) ? 'rope_suspension' : 'rock_arch';
    // Guarantee both bridge archetypes appear on the main path OR fork in every seed
    const finalStyleC: BridgeStyle = styleB === styleC ? styleA : styleC;

    this.bridges.push(
      {
        id: 0,
        branch: 'alt',
        style: styleA,
        role: 'optional_fork',
        sStart: sForkSplit + 2,
        sEnd: sForkSplit + 2 + br0Len,
        fromSide: -1,
        toSide: 1,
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
        fromSide: -1,
        toSide: 1,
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
        fromSide: 1,
        toSide: -1,
        deckHalfWidth: finalStyleC === 'rope_suspension' ? 2.95 : 3.15,
        midVerticalOffset: finalStyleC === 'rope_suspension' ? -2.55 : 2.65,
      }
    );

    this.addLateCrossings(layoutRng, sMandCross + br2Len);

    this.layout = planRun({
      rng: new SeededRandom(`${seed}-run-v3`),
      theme: this.theme,
      totalLength: this.totalLength,
      bridges: this.bridges,
      forkZone: this.forkZone,
      wallSideAt: (at) => this.mainWallSide(at) || -1,
      climbs: this.climbs,
    });
    this.kickers.push(...this.layout.kickers);
    this.drops.push(...this.layout.drops);
    this.encounters.push(...this.layout.encounters);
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
    let side: -1 | 1 = -1;
    for (const br of this.mainCrossings) {
      if (s < br.sStart) return side;
      if (s <= br.sEnd) return 0;
      side = br.toSide;
    }
    return side;
  }

  /** Long runs cross the gorge and back once more. */
  private addLateCrossings(rng: SeededRandom, after: number): void {
    const room = this.totalLength - 300 - after;
    if (room < 760) return;
    const span = () => Math.round(rng.range(78, 98));
    const [lenA, lenB] = [span(), span()];
    const sA = Math.round(after + rng.range(240, room - 480 - lenA - lenB));
    const sB = Math.round(sA + lenA + rng.range(240, Math.max(250, after + room - lenB - (sA + lenA))));
    for (const [sStart, len, fromSide] of [[sA, lenA, -1], [sB, lenB, 1]] as const) {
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
  }

  /** Records bends under ~70 m radius on the main line, for signs & pace notes. */
  private findTurns(): void {
    const TIGHT = 1 / 70;
    const { samples } = this;
    for (let i = 40; i < samples.length - 80; i++) {
      const k = Math.abs(samples[i].curvature);
      if (k < TIGHT || samples[i].onBridge) continue;
      const dir = samples[i].curvature > 0 ? 1 : -1;
      const start = i;
      let apex = i;
      while (i < samples.length - 80 && Math.abs(samples[i].curvature) >= TIGHT * 0.8 && samples[i].curvature * dir > 0) {
        if (Math.abs(samples[i].curvature) > Math.abs(samples[apex].curvature)) apex = i;
        i++;
      }
      this.turns.push({ sStart: samples[start].s, sApex: samples[apex].s, dir, radius: 1 / Math.abs(samples[apex].curvature) });
    }
  }

  surfaceAt(s: number, branch: PathBranch): SurfaceId {
    if (branch !== 'main') return 'dirt';
    for (const z of this.layout.surfaces) if (s >= z.sStart && s <= z.sEnd) return z.surface;
    return 'dirt';
  }

  /** Active roof zone (tunnel, cave, or gallery) at s on the main line, or null. */
  roofAt(s: number): RoofZone | null {
    for (const t of this.layout.tunnels) {
      if (s >= t.sStart && s <= t.sEnd) return t;
    }
    return null;
  }

  /** 0..1 how much of the sky is shut out at s on the main line. */
  tunnelCover(s: number): number {
    let cover = 0;
    for (const t of this.layout.tunnels) {
      const inside = smoothstep(t.sStart - 2, t.sStart + 12, s) * (1 - smoothstep(t.sEnd - 12, t.sEnd + 2, s));
      cover = Math.max(cover, inside * ROOF_SHADE[t.style]);
    }
    return cover;
  }

  /** Height (m) of a bank at `t`: 0 at its inner foot, 1 against the cliff. */
  private bankProfile(bank: BankZone, s: number, t: number): number {
    const ends = smoothstep(bank.sStart, bank.sStart + 14, s) * (1 - smoothstep(bank.sEnd - 12, bank.sEnd, s));
    return bank.height * ends * Math.pow(Math.max(0, Math.min(1.25, t)), 1.5);
  }

  /**
   * Built-up or worn-down trail at (s, d) on the main line (m, added to the bare ledge): banked walls rising
   * toward the cliff, and level stream beds. Terrain mesh & physics both use it.
   */
  trailShape(s: number, d: number): number {
    let shape = 0;
    for (const bank of this.layout.banks) {
      if (s <= bank.sStart || s >= bank.sEnd) continue;
      const ps = this.samplePath(s, 'main');
      shape += this.bankProfile(bank, s, 1 - (ps.halfWidth - d * ps.wallSide) / bank.width);
    }
    for (const ford of this.layout.fords) {
      // Uneven banks, so the water's edge wanders
      const out = Math.abs(s - ford.s) - ford.halfLength + 1.3 * this.noise.noise2D(d * 0.42, s > ford.s ? 3.7 : 8.2);
      if (out >= FORD_RAMP) continue;
      const level = 1 - smoothstep(0, FORD_RAMP, out);
      const midY = this.samplePath(ford.s, 'main').ledgeY;
      shape += (midY - FORD_DEPTH - this.samplePath(s, 'main').ledgeY) * level;
      const lower = this.climbs ? -1 : 1;
      if ((s - ford.s) * lower > 0) {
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
      this.noise.noise2D(s * 0.0008, this.riverNoiseOffset) * this.riverNoiseAmp;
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
    const totalVertical = START_ELEVATION - FINISH_ELEVATION;
    const slopeDescent = Math.max(220, totalVertical - totalDrops);

    const u = Math.max(0, Math.min(1, (s - 25) / (this.totalLength - 115)));
    const smoothU = u * 0.88 + u * u * (3 - 2 * u) * 0.12;
    const biasExp = Math.pow(2.0, -this.theme.descentCurveBias);
    const valleyFlare = 1.0 - Math.pow(1.0 - u, 1.28);
    const easeU = smoothU * 0.46 + Math.pow(u, biasExp) * 0.30 + valleyFlare * 0.24;
    // Going up, every ledge dropped off along the way has to be climbed again
    const climbU = u * 0.6 + Math.pow(u, 1.4) * 0.25 + u * u * (3 - 2 * u) * 0.15;
    let y = this.climbs
      ? FINISH_ELEVATION + climbU * (totalVertical + totalDrops)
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

    return Math.max(FINISH_ELEVATION, y);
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

    // Dramatic rock headland narrows around each bridge crossing (narrows lateral span to ~58..68m)
    const narrowsScale = 0.86 + 0.14 * this.theme.canyonWidthScale;
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      const halfSpan = (br.sEnd - br.sStart) * 0.5;
      const dMid = Math.abs(s - mid);
      const pinch = Math.exp(-Math.pow(dMid / (halfSpan + 24.0), 2.0));
      const narrowsTarget = (28.5 + elevNorm * 5.2) * narrowsScale;
      dist = dist * (1.0 - pinch * 0.88) + narrowsTarget * (pinch * 0.88);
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

    const br0 = this.bridges[0]; // alt: Left -> Right (optional fork)
    const br1 = this.bridges[1]; // main: Left -> Right (merge)

    // Where each wall has a rideable ledge: the left from the start, the right from the fork bridge's landing
    const leftShelves: [number, number][] = [[-100, br1.sStart]];
    const toTheEnd = this.totalLength + 1000;
    const rightShelves: [number, number][] = [[br0.sEnd, toTheEnd]];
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

    // Smooth 'alt' shelf elevation between br0.sEnd and br1.sStart so 'alt' bypasses any Left-Wall cliff drop
    // via a fast smooth slickrock chute on the Right Wall and matches baseMainY identically by br1.sStart - 25!
    const altBaseY: number[] = new Array(count);
    // Weight of baseMainY inside altBaseY (1 outside the alt smoothing chute) so drop-retreat smoothing
    // only applies where the right shelf actually carries the strata drop step.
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
    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      let bhw = Math.max(
        3.55,
        Math.min(5.15, 4.25 + this.theme.trailWidthBias + this.noise.noise2D(s * 0.018, 9.2) * 0.72)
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
      // Left wall uses mainY; Right wall uses altBaseY (which equals mainY from br1.sStart - 24 onward!)
      const ly = baseMainY[i];
      const ry = altBaseY[i];
      leftWallY[i] = ly;
      rightWallY[i] = ry;

      const bhw = baseHWArr[i];
      const retreatCorr = dropRetreatCorrection(s);
      distLArr[i] = this.computeWallDistanceFromRiver(s, ly, -1, rc.hw, rc.y, bhw, ly + retreatCorr);
      distRArr[i] = this.computeWallDistanceFromRiver(
        s,
        ry,
        1,
        rc.hw,
        rc.y,
        bhw,
        ry + retreatCorr * altMainWeight[i]
      );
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

    // 3. Build raw 3D spline positions & bridge metadata for 'main' and 'alt' branches
    const mainPos: THREE.Vector3[] = new Array(count);
    const mainY: number[] = new Array(count);
    const altPos: THREE.Vector3[] = new Array(count);
    const altY: number[] = new Array(count);

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const rRight = riverRightArr[i];

      // --- MAIN BRANCH: Left Wall -> Bridge 1 (br1) -> Right Wall -> Bridge 2 (br2) -> Left Wall ---
      if (s < br1.sStart) {
        mainPos[i] = leftWallPos[i].clone();
        mainY[i] = leftWallY[i];
      } else if (s <= br1.sEnd) {
        const u = (s - br1.sStart) / (br1.sEnd - br1.sStart);
        // Stay clear over the gorge until near br1.sEnd so rope-suspension br1 never clips wide Right Wall shelves
        const su = smoothstep(0, 1, Math.pow(u, 1.44));
        const p = new THREE.Vector3().lerpVectors(leftWallPos[i], rightWallPos[i], su);
        // Chord between exact takeoff & landing shelf heights (matching rightWallY flush before touching lip) + sag/arch
        const i0 = Math.round(br1.sStart);
        const i1 = Math.round(br1.sEnd);
        const chordY = leftWallY[i0] + (rightWallY[i1] - leftWallY[i0]) * u;
        const landMatch = smoothstep(0.66, 0.86, u);
        const baseY = chordY * (1.0 - landMatch) + rightWallY[i] * landMatch;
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

      // Compute exact trail-perpendicular vector on Left Wall so alt's Y-fork spur peels cleanly OUTSIDE main's lane!
      const iL0 = Math.max(0, i - 3);
      const iL1 = Math.min(count - 1, i + 3);
      const ltx = leftWallPos[iL1].x - leftWallPos[iL0].x;
      const ltz = leftWallPos[iL1].z - leftWallPos[iL0].z;
      const ltLen = Math.hypot(ltx, ltz) || 1;
      const leftTrailRight = new THREE.Vector3(-ltz / ltLen, 0, ltx / ltLen);

      // --- ALT BRANCH: Peels cleanly 7.4m outside main's lane on the widened Y-fork headland -> Bridge 0 -> Right Wall ---
      if (s < this.forkZone.sWidenStart) {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      } else if (s < br0.sStart) {
        const peel = smootherstep(this.forkZone.sWidenStart, br0.sStart, s) * 7.4;
        altPos[i] = leftWallPos[i].clone().addScaledVector(leftTrailRight, peel);
        altY[i] = leftWallY[i];
      } else if (s <= br0.sEnd) {
        const u = (s - br0.sStart) / (br0.sEnd - br0.sStart);
        // Separate cleanly away from the Left Wall early so Bridge 0 never touches main's lane
        const su = smoothstep(0, 1, Math.pow(u, 0.85));
        const startSpur = leftWallPos[i].clone().addScaledVector(leftTrailRight, 7.4 * (1.0 - su));
        const p = new THREE.Vector3().lerpVectors(startSpur, rightWallPos[i], su);
        const i0 = Math.round(br0.sStart);
        const i1 = Math.round(br0.sEnd);
        const chordY = leftWallY[i0] + (rightWallY[i1] - leftWallY[i0]) * u;
        const y = chordY + this.bridgeVerticalCurve(br0, u);
        p.y = y;
        altPos[i] = p;
        altY[i] = y;
      } else if (s <= this.forkZone.sMergeEnd) {
        altPos[i] = rightWallPos[i].clone();
        altY[i] = rightWallY[i];
      } else {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      }

      // --- 4. Store Dual-Wall Terrain Row Metadata for CanyonGenerator ---
      const baseHW = baseHWArr[i];

      // Flare Left Wall headland outward at the Y-fork to frame Bridge 0's right tower post (+7.4 + 2.9 = +10.3m)
      // cleanly with zero phantom extra ledge sticking out past the bridge!
      const forkFlare =
        smootherstep(this.forkZone.sWidenStart - 10, br0.sStart - 4, s) *
        (1.0 - smoothstep(br0.sStart + 1, br0.sStart + 11, s)) *
        6.3;

      // Each wall carries a ledge from just before a bridge lands on it to just after the next one leaves it
      const leftShelfWeight = shelfWeight(leftShelves, s);
      const rightShelfWeight = shelfWeight(rightShelves, s);

      // Slight landing flare right at br1.sEnd where Bridge 1 meets Right Wall so merge is roomy without intruding early
      const mergeFlare =
        smoothstep(br1.sEnd - 3, br1.sEnd + 5, s) * (1.0 - smoothstep(br1.sEnd + 16, br1.sEnd + 36, s)) * 2.4;

      // Keep the alt high-line shelf roomy during the split so main-line narrows never crush the alt kicker!
      const inAltForkSpan = s >= br0.sEnd - 8 && s <= this.forkZone.sMergeEnd + 8;
      const rightHW = inAltForkSpan ? Math.max(baseHW, 4.45) : baseHW;

      const rc = riverPt(s);
      this.dualWallRows.push({
        s,
        riverCenter: new THREE.Vector3(rc.x, rc.y, rc.z),
        riverRight2D: rRight,
        riverY: rc.y,
        riverHalfWidth: rc.hw,
        leftPos: leftWallPos[i],
        leftY: leftWallY[i],
        leftHalfWidth: baseHW,
        leftExtraOuterWidth: forkFlare,
        leftShelfWeight,
        rightPos: rightWallPos[i],
        rightY: rightWallY[i],
        rightHalfWidth: rightHW,
        rightExtraInnerWidth: mergeFlare,
        rightShelfWeight,
      });
    }

    // 5. Bake full PathSample arrays for both 'main' and 'alt' + downstream scenic river-bend continuation
    this.bakeBranchArray('main', mainPos, mainY, this.samples);
    this.bakeBranchArray('alt', altPos, altY, this.altSamples);
    this.bakeDownstreamContinuation();
    this.relief = this.createTrailRelief();
  }

  /** How sharply (1/m) the trail may bend at s: tight in switchback chutes, gentle where you have jumps to line up. */
  private maxCurvatureAt(s: number): number {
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
      ...this.layout.hazards
        .filter((h) => h.kind === 'washout' && branch === 'main')
        .map((h): [number, number] => [h.s - h.length / 2 - 2, h.s + h.length / 2 + 2]),
      ...this.layout.fords
        .filter(() => branch === 'main')
        .map((f): [number, number] => [f.s - f.halfLength - FORD_RAMP, f.s + f.halfLength + FORD_RAMP]),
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

  /** Which branch, if any, rides the ledge on this canyon wall at s. */
  branchOnWall(s: number, side: -1 | 1): PathBranch | null {
    if (s <= 0 || s >= this.totalLength) return null;
    const ps = this.samplePath(s, 'main');
    if (!ps.onBridge && ps.wallSide === side) return 'main';
    return side === 1 && s > this.bridges[0].sEnd && s < this.bridges[1].sStart ? 'alt' : null;
  }

  /**
   * Bakes a smooth 940m sweeping canyon & river bend past `totalLength` (min radius >= 660m so inner walls
   * never fold) so looking past the finish arch reveals a continuous curving Colorado River gorge instead of a world cutoff gap!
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

    for (let k = 0; k <= steps; k++) {
      const ds = k * this.downstreamStep;
      const s = this.totalLength + ds;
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
      const settle = this.climbs ? 1 : shelfFade;
      const leftY = riverY + (endRow.leftY - endRow.riverY) * settle + 1.55 * (1.0 - settle);
      const rightY = riverY + (endRow.rightY - endRow.riverY) * settle + 2.4 * (1.0 - settle);

      const targetDistL = riverHW + leftHW + 10.5 + this.noise.noise2D(s * 0.004, 77.4) * 6.0 * (1.0 - shelfFade);
      const targetDistR = riverHW + rightHW + 11.5 + this.noise.noise2D(s * 0.004, 141.9) * 7.0 * (1.0 - shelfFade);
      const blendDist = this.climbs ? 0 : smoothstep(0, 140, ds);
      const distL = Math.max(riverHW + leftHW + 9.5, distL0 * (1.0 - blendDist) + targetDistL * blendDist);
      const distR = Math.max(riverHW + rightHW + 9.5, distR0 * (1.0 - blendDist) + targetDistR * blendDist);

      this.downstreamRows.push({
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
        rightShelfWeight: 0,
      });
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
        wallSide = ownAlt ? 1 : this.mainWallSide(s);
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

      if (branch === 'main' && !onBridge && this.layout.tunnels.some((t) => t.style !== 'gallery' && s > t.sStart && s < t.sEnd)) {
        leftBound = 'wall';
        rightBound = 'wall';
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
   * Samples dual-wall canyon & river geometry across the entire world domain `[-64 .. totalLength + 940]`,
   * sharing the exact same curving downstream river bend between CanyonTerrainKernel and RiverMesh!
   */
  sampleExtendedDualWall(s: number): DualWallRowSample {
    if (s >= 0 && s <= this.totalLength) {
      return this.sampleDualWall(s);
    }
    if (s < 0) {
      const base = this.dualWallRows[0];
      const next = this.dualWallRows[Math.min(this.dualWallRows.length - 1, 4)];
      const tx = (next.riverCenter.x - base.riverCenter.x) / 4 || 0;
      const tz = (next.riverCenter.z - base.riverCenter.z) / 4 || -0.9;
      const len = Math.hypot(tx, tz) || 1;
      const dir = new THREE.Vector3(tx / len, 0, tz / len);
      return {
        ...base,
        s,
        riverCenter: base.riverCenter.clone().addScaledVector(dir, s),
        leftPos: base.leftPos.clone().addScaledVector(dir, s),
        rightPos: base.rightPos.clone().addScaledVector(dir, s),
        riverY: base.riverY - s * (this.climbs ? -0.004 : 0.004),
      };
    }

    const ds = Math.min(this.downstreamLength, s - this.totalLength);
    const fIdx = ds / this.downstreamStep;
    const idx0 = Math.min(this.downstreamRows.length - 1, Math.floor(fIdx));
    const idx1 = Math.min(this.downstreamRows.length - 1, idx0 + 1);
    const t = fIdx - idx0;
    if (idx0 === idx1 || t <= 0.0001) return this.downstreamRows[idx0];
    const a = this.downstreamRows[idx0];
    const b = this.downstreamRows[idx1];
    return {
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
      rightShelfWeight: 0,
    };
  }

  sampleDualWall(s: number): DualWallRowSample {
    const clamped = Math.max(0, Math.min(this.totalLength, s));
    const idx0 = Math.floor(clamped / this.sampleStep);
    const idx1 = Math.min(this.dualWallRows.length - 1, idx0 + 1);
    const t = clamped / this.sampleStep - idx0;
    if (idx0 === idx1 || t <= 0.0001) return this.dualWallRows[idx0];
    const a = this.dualWallRows[idx0];
    const b = this.dualWallRows[idx1];
    return {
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
    };
  }

  samplePath(s: number, branch: PathBranch = 'main'): PathSample {
    const arr = branch === 'alt' ? this.altSamples : this.samples;
    const lastIdx = arr.length - 1;
    const clamped = Math.max(0, Math.min(this.totalLength, s));
    const idx1 = Math.min(lastIdx, Math.floor(clamped / this.sampleStep));
    const idx2 = Math.min(lastIdx, idx1 + 1);
    const t = clamped / this.sampleStep - idx1;

    if (idx1 === idx2 || t <= 0.00001) return arr[idx1];
    const idx0 = Math.max(0, idx1 - 1);
    const idx3 = Math.min(lastIdx, idx2 + 1);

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
    };
  }

  /**
   * Computes exact rideable ground elevation & boundary physics at (s, d) on either branch,
   * accounting for left-wall ledges, right-wall ledges, rope suspension bridges, rock arches,
   * kickers, and strata drop lips.
   */
  getSurfaceInfo(s: number, d: number, riderY?: number, branch: PathBranch = 'main'): SurfaceQuery {
    const ps = this.samplePath(s, branch);
    const hw = ps.halfWidth;
    const dw = this.sampleDualWall(s);
    // Match the exact visual shelf width on BOTH main & alt branches (including Y-fork spur and merge terrace!)
    let extraLeft = 0;
    let extraRight = 0;
    if (ps.wallSide === -1) {
      if (branch === 'main') {
        extraRight = dw.leftExtraOuterWidth;
      } else {
        // On 'alt' before Bridge 0, trailPos peels right from dw.leftPos by `peel` across the widened headland
        const peel = Math.hypot(ps.trailPos.x - dw.leftPos.x, ps.trailPos.z - dw.leftPos.z);
        extraLeft = peel;
        extraRight = Math.max(0, dw.leftExtraOuterWidth - peel);
      }
    } else if (ps.wallSide === 1) {
      extraLeft = dw.rightExtraInnerWidth;
    }

    // Exact 1:1 visual drop-edge padding: 0.18m on canyon ledges, 0.42m on natural rock arches (shoulder rock top),
    // and exact deckHalfWidth on rope suspension bridges (railings keep bike safely inside!).
    const dropPad = ps.onBridge ? (ps.onBridge.style === 'rock_arch' ? 0.42 : 0.05) : 0.18;
    const minLedgeD = (ps.leftBound === 'wall' ? -hw : -(hw + dropPad)) - extraLeft;
    const maxLedgeD = (ps.rightBound === 'wall' ? hw : hw + dropPad) + extraRight;

    let groundY = ps.ledgeY;
    let slopeTan = ps.slopeTan;
    let isKicker = false;
    let isDropLip = false;

    if (ps.onBridge) {
      if (ps.onBridge.style === 'rope_suspension') {
        // Subtle rhythmic timber-plank rumble across tightly-spaced suspension deck (~33cm pitch)
        groundY += Math.sin(s * 19.5) * 0.008;
      } else {
        // Slight natural camber crown across wind-carved sandstone arch
        const crownLat = Math.min(1, Math.abs(d) / Math.max(0.5, hw));
        groundY -= crownLat * crownLat * 0.14;
      }
    } else if (d >= minLedgeD - 0.15 && d <= maxLedgeD + 0.15) {
      const edgeFrac = Math.min(1.1, Math.abs(d) / Math.max(1, hw));
      groundY += this.noise.noise2D(s * 0.35, d * 0.4) * 0.06 * edgeFrac;
      groundY += this.relief.height(s, d, hw, branch);
      slopeTan += (this.relief.height(s + 0.6, d, hw, branch) - this.relief.height(s - 0.6, d, hw, branch)) / 1.2;
      if (branch === 'main' && (this.layout.banks.length > 0 || this.layout.fords.length > 0)) {
        groundY += this.trailShape(s, d);
        slopeTan += (this.trailShape(s + 0.5, d) - this.trailShape(s - 0.5, d)) / 1;
      }
      // Match visual inner cliff-toe dirt berm 1:1 with CanyonTerrainKernel via evalInnerBerm
      if (ps.leftBound === 'wall' && ps.rightBound !== 'wall') {
        groundY += evalInnerBerm(d, hw, -1);
      } else if (ps.rightBound === 'wall' && ps.leftBound !== 'wall') {
        groundY += evalInnerBerm(d, hw, 1);
      }
    }

    // Check strata drop overhang lips (only on active branch)
    if (!ps.onBridge) {
      for (const dr of this.drops) {
        if (dr.branch !== branch) continue;
        // Full shelf width: matches the visual lip slab which now spans wall toe to gorge edge
        if (s >= dr.sLipStart && s <= dr.sLipEnd && d >= minLedgeD - 0.15 && d <= maxLedgeD + 0.15) {
          const lipU = (s - dr.sLipStart) / (dr.sLipEnd - dr.sLipStart);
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
    if (!isDropLip) {
      for (const k of this.kickers) {
        if (k.branch !== branch) continue;
        if (s >= k.sStart && s <= k.sEnd && Math.abs(d - k.dCenter) <= k.halfWidth) {
          const u = (s - k.sStart) / k.length;
          const rampY = k.height * Math.pow(u, 1.68);
          const rampSlope = (k.height * 1.68 * Math.pow(Math.max(u, 0.02), 0.68)) / k.length;
          groundY += rampY;
          slopeTan += rampSlope;
          isKicker = true;
          break;
        }
      }
    }

    const pit = branch === 'main' && !ps.onBridge && !isKicker ? this.pitDepth(s, d) : 0;
    groundY -= pit;

    const isOnLedge = d >= minLedgeD && d <= maxLedgeD;

    // Off-edge behavior generalized for Left Wall, Right Wall, and Open Gorge Bridges!
    if (d < minLedgeD) {
      const over = minLedgeD - d;
      if (ps.leftBound === 'wall') {
        groundY = ps.ledgeY + over * 3.8;
      } else {
        // Sheer plunge into gorge on left side (Right Canyon Wall or Bridge!)
        groundY = Math.max(ps.riverY - 1.5, ps.ledgeY - over * 4.6);
        slopeTan = -0.65;
      }
    } else if (d > maxLedgeD) {
      const over = d - maxLedgeD;
      if (ps.rightBound === 'wall') {
        // Inner cliff wall rising steeply on rider's right (Right Canyon Wall!)
        groundY = ps.ledgeY + over * 3.8;
      } else {
        // Sheer plunge into gorge on right side (Left Canyon Wall or Bridge!)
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
      halfWidth: hw,
      minLedgeD,
      maxLedgeD,
      wallSide: ps.wallSide,
      leftBound: ps.leftBound,
      rightBound: ps.rightBound,
      onBridgeStyle: ps.onBridge ? ps.onBridge.style : null,
      isPit: pit > 1,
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
