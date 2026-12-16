import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';
import { CanyonTheme, createCanyonTheme } from './CanyonTheme';
import { TrailRelief } from './TrailRelief';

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
}

export const TOTAL_PATH_LENGTH = 2300;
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

export class CanyonPath {
  readonly seed: string;
  readonly theme: CanyonTheme;
  readonly rng: SeededRandom;
  readonly noise: SimplexNoise;
  /** Worn trail shape shared by the terrain mesh, bike physics & suspension. */
  relief!: TrailRelief;
  readonly totalLength = TOTAL_PATH_LENGTH;
  readonly sampleStep = 1.0;

  readonly samples: PathSample[] = [];
  readonly altSamples: PathSample[] = [];
  readonly dualWallRows: DualWallRowSample[] = [];
  private readonly downstreamRows: DualWallRowSample[] = [];
  private readonly downstreamStep = 4.0;
  readonly downstreamLength = 940;

  readonly bridges: BridgeDef[] = [];
  readonly forkZone: ForkZoneDef;
  readonly kickers: KickerDef[] = [];
  readonly drops: DropDef[] = [];
  readonly encounters: EncounterDef[] = [];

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

  constructor(seed: string, theme?: CanyonTheme) {
    this.seed = seed;
    this.theme = theme ?? createCanyonTheme(seed);
    this.rng = new SeededRandom(seed);
    this.noise = new SimplexNoise(`${seed}-path`);
    this.isCanonicalSeed = seed.trim().toUpperCase() === 'KAIBAB-402';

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

    if (this.isCanonicalSeed) {
      const forkJitter = Math.round(this.rng.range(-16, 16));
      const mandJitter = Math.round(this.rng.range(-18, 18));
      sForkSplit = 696 + forkJitter;
      sMainCross = 1022 + forkJitter;
      sMandCross = 1622 + mandJitter;
      br0Len = 88;
      br1Len = 88;
      br2Len = 88;
    } else {
      br0Len = Math.round(layoutRng.range(78, 98));
      br1Len = Math.round(layoutRng.range(78, 98));
      br2Len = Math.round(layoutRng.range(78, 98));
      sForkSplit = Math.round(layoutRng.range(500, 785));
      const altSpan = Math.round(layoutRng.range(Math.max(280, br0Len + 195), 415));
      sMainCross = Math.min(1250, sForkSplit + altSpan);
      const mergeEndEst = sMainCross + br1Len + 28;
      const mandMin = Math.max(mergeEndEst + 210, 1420);
      const mandMax = Math.min(1870, 1980 - br2Len);
      sMandCross = Math.round(layoutRng.range(mandMin, Math.max(mandMin + 24, mandMax)));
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

    this.generateSetPieces();
    this.bakePathSamples();
  }

  private isNearAnyBridge(s: number, padBefore = 28, padAfter = 26): boolean {
    return this.bridges.some((br) => s > br.sStart - padBefore && s < br.sEnd + padAfter);
  }

  private generateSetPieces(): void {
    // 1. Place biome/seed-varied Strata Step Drops cleanly outside bridge spans & fork/merge zones
    let cumulativeDropH = 0;
    if (this.isCanonicalSeed) {
      const candidateDrops = [205, 415, 585, 868, 1235, 1455, 1835, 2040];
      for (let i = 0; i < candidateDrops.length; i++) {
        const sLipStart = Math.round(candidateDrops[i] + this.rng.range(-12, 12));
        if (this.isNearAnyBridge(sLipStart, 36, 26)) continue;
        if (Math.abs(sLipStart - this.forkZone.sSplitDecision) < 42) continue;
        const dropHeight = this.rng.range(7.5, 13.2);
        this.drops.push({
          id: this.drops.length,
          branch: 'main',
          sLipStart,
          sLipEnd: sLipStart + 2.4,
          sSlopeEnd: sLipStart + 26.0,
          yUpper: 0,
          yLower: 0,
          dropHeight,
        });
      }
    } else {
      const targetSlots = Math.max(5, Math.min(10, this.theme.dropCount + 2));
      const sLo = 175;
      const sHi = 2060;
      const slotW = (sHi - sLo) / targetSlots;
      for (let i = 0; i < targetSlots && this.drops.length < this.theme.dropCount; i++) {
        const slotCenter = sLo + (i + 0.5) * slotW;
        // Integer-aligned lip start: the 1m baked path samples then hold the exact upper shelf elevation right at
        // the lip (no interpolated pre-dip), so physics, terrain and the lip slab all share one clean edge.
        const sLipStart = Math.round(slotCenter + this.rng.range(-slotW * 0.34, slotW * 0.34));
        if (sLipStart < 155 || sLipStart > 2085) continue;
        if (this.isNearAnyBridge(sLipStart, 42, 32)) continue;
        if (Math.abs(sLipStart - this.forkZone.sSplitDecision) < 48) continue;
        if (Math.abs(sLipStart - this.forkZone.sMergeEnd) < 36) continue;
        if (this.drops.some((dr) => Math.abs(dr.sLipStart - sLipStart) < 110)) continue;

        const rawH = this.rng.range(7.2, 13.4) * this.theme.dropHeightScale;
        const dropHeight = Math.max(6.5, Math.min(15.2, rawH));
        if (cumulativeDropH + dropHeight > 165) continue;
        cumulativeDropH += dropHeight;

        this.drops.push({
          id: this.drops.length,
          branch: 'main',
          sLipStart,
          sLipEnd: sLipStart + 2.4,
          sSlopeEnd: sLipStart + 26.0,
          yUpper: 0,
          yLower: 0,
          dropHeight,
        });
      }
      this.drops.sort((a, b) => a.sLipStart - b.sLipStart);
      this.drops.forEach((d, idx) => {
        d.id = idx;
      });
    }

    // 2. Place Kickers on main path + bonus high-air kickers on the diverging 'alt' shelf & rock arches
    let kickerId = 0;
    for (let s = 115; s < 2145; s += this.rng.range(108, 144)) {
      const nearDrop = this.drops.some((dr) => s > dr.sLipStart - 34 && s < dr.sSlopeEnd + 24);
      const nearBridge = this.isNearAnyBridge(s, 22, 20);
      const nearSplit = Math.abs(s - this.forkZone.sSplitDecision) < 28;
      if (nearDrop || nearBridge || nearSplit) continue;

      const length = this.rng.range(8.5, 11.2);
      const height = this.rng.range(1.9, 3.1);
      const fullWidth = this.rng.chance(0.55);
      const halfWidth = fullWidth ? 4.3 : this.rng.range(2.1, 2.7);
      const dCenter = fullWidth ? 0 : this.rng.range(-1.2, 1.2);

      this.kickers.push({
        id: kickerId++,
        branch: 'main',
        sStart: s,
        sEnd: s + length,
        length,
        height,
        dCenter,
        halfWidth,
      });
    }

    // Bonus kicker on the 'alt' diverging Right-Wall high line (between Bridge 0 landing and merge)
    const br0 = this.bridges[0];
    const br1 = this.bridges[1];
    const altMidS = (br0.sEnd + br1.sStart) * 0.5;
    this.kickers.push({
      id: kickerId++,
      branch: 'alt',
      sStart: altMidS - 18,
      sEnd: altMidS - 8,
      length: 10.0,
      height: 2.8,
      dCenter: 0,
      halfWidth: 4.1,
    });

    // 3. Place Encounters (skipping narrow bridge decks so bandits/barrels never block bridge traffic,
    //    while placing exciting aerial bullseyes alongside bridges & bonus galleries on 'alt'!)
    let encId = 0;
    for (const k of this.kickers) {
      if (k.branch === 'main' && this.rng.chance(0.75)) {
        const sEnc = k.sEnd + this.rng.range(12, 22);
        if (this.isNearAnyBridge(sEnc, 14, 14)) continue;
        this.encounters.push({
          id: encId++,
          branch: 'main',
          type: this.rng.chance(0.45) ? 'bandit_outpost' : 'target_gallery',
          sCenter: sEnc,
          hasAerialTarget: true,
          banditCount: this.rng.chance(0.48) ? this.rng.int(1, 2) : 0,
          barrelCount: this.rng.chance(0.5) ? 1 : 0,
          targetCount: this.rng.int(1, 2),
        });
      }
    }

    for (const dr of this.drops) {
      const sEnc = dr.sLipStart + this.rng.range(14, 22);
      if (this.isNearAnyBridge(sEnc, 14, 14)) continue;
      this.encounters.push({
        id: encId++,
        branch: 'main',
        type: 'bandit_outpost',
        sCenter: sEnc,
        hasAerialTarget: true,
        banditCount: this.rng.int(1, 3),
        barrelCount: this.rng.chance(0.68) ? this.rng.int(1, 2) : 0,
        targetCount: 1,
      });
    }

    // Aerial target gallery over the center of each bridge + high-reward target galleries on 'alt' shelf!
    for (const br of this.bridges) {
      this.encounters.push({
        id: encId++,
        branch: br.branch,
        type: 'target_gallery',
        sCenter: (br.sStart + br.sEnd) * 0.5,
        hasAerialTarget: true,
        banditCount: 0,
        barrelCount: 0,
        targetCount: 0, // aerial bullseye only so bridge deck stays clean & scenic
      });
    }

    // High-value bonus target galleries along the 'alt' diverging Right-Wall shelf
    for (const sAlt of [br0.sEnd + 36, altMidS + 14, br1.sStart - 34]) {
      this.encounters.push({
        id: encId++,
        branch: 'alt',
        type: 'target_gallery',
        sCenter: sAlt,
        hasAerialTarget: true,
        banditCount: 1,
        barrelCount: 1,
        targetCount: 2,
      });
    }

    for (let s = 155; s < 2160; s += this.rng.range(155, 210)) {
      const tooClose =
        this.encounters.some((e) => e.branch === 'main' && Math.abs(e.sCenter - s) < 42) ||
        this.drops.some((dr) => s > dr.sLipStart - 16 && s < dr.sLipEnd + 16) ||
        this.isNearAnyBridge(s, 18, 18) ||
        Math.abs(s - this.forkZone.sSplitDecision) < 25;
      if (tooClose) continue;
      this.encounters.push({
        id: encId++,
        branch: 'main',
        type: 'bandit_outpost',
        sCenter: s,
        hasAerialTarget: false,
        banditCount: this.rng.int(2, 3),
        barrelCount: this.rng.chance(0.72) ? 1 : 0,
        targetCount: this.rng.int(1, 2),
      });
    }

    this.encounters.sort((a, b) => a.sCenter - b.sCenter);
  }

  private computeRiverPoint(s: number): { x: number; z: number; y: number; hw: number } {
    const x =
      Math.sin(s * this.meanderFreq1 + this.meanderPhase1) * this.meanderAmp1 +
      Math.sin(s * this.meanderFreq2 + this.meanderPhase2) * this.meanderAmp2 +
      this.noise.noise2D(s * 0.0008, this.riverNoiseOffset) * this.riverNoiseAmp;
    const z = -s * 0.90;
    const y = 17.5 - (s / TOTAL_PATH_LENGTH) * 9.0;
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

    const u = Math.max(0, Math.min(1, (s - 25) / (TOTAL_PATH_LENGTH - 115)));
    const smoothU = u * 0.88 + u * u * (3 - 2 * u) * 0.12;
    const biasExp = Math.pow(2.0, -this.theme.descentCurveBias);
    const valleyFlare = 1.0 - Math.pow(1.0 - u, 1.28);
    const easeU = smoothU * 0.46 + Math.pow(u, biasExp) * 0.30 + valleyFlare * 0.24;
    let y = START_ELEVATION - easeU * slopeDescent;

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

    if (s > 45 && s < 2200) {
      let bridgeFlatten = 1.0;
      for (const br of this.bridges) {
        if (s > br.sStart - 16 && s < br.sEnd + 16) {
          const d = Math.min(Math.abs(s - br.sStart), Math.abs(s - br.sEnd));
          bridgeFlatten = Math.min(bridgeFlatten, s >= br.sStart && s <= br.sEnd ? 0.15 : Math.min(1, d / 16));
        }
      }
      const undMask = Math.min(1, (s - 45) / 60) * Math.min(1, (2200 - s) / 80) * bridgeFlatten;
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

    return Math.max(24.0, minSafeDist, dist);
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
    const br2 = this.bridges[2]; // main & alt: Right -> Left (mandatory crossing)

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
      if (s > 2170) bhw = 4.6 + smootherstep(2170, 2285, s) * 3.8;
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
      const distL = this.computeWallDistanceFromRiver(s, ly, -1, rc.hw, rc.y, bhw, ly + retreatCorr);
      const distR = this.computeWallDistanceFromRiver(
        s,
        ry,
        1,
        rc.hw,
        rc.y,
        bhw,
        ry + retreatCorr * altMainWeight[i]
      );

      leftWallPos[i] = new THREE.Vector3(rc.x - rRight.x * distL, ly, rc.z - rRight.z * distL);
      rightWallPos[i] = new THREE.Vector3(rc.x + rRight.x * distR, ry, rc.z + rRight.z * distR);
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
      } else if (s < br2.sStart) {
        mainPos[i] = rightWallPos[i].clone();
        mainY[i] = rightWallY[i];
      } else if (s <= br2.sEnd) {
        const u = (s - br2.sStart) / (br2.sEnd - br2.sStart);
        const su = smootherstep(0, 1, u);
        const p = new THREE.Vector3().lerpVectors(rightWallPos[i], leftWallPos[i], su);
        const i0 = Math.round(br2.sStart);
        const i1 = Math.round(br2.sEnd);
        const chordY = rightWallY[i0] + (leftWallY[i1] - rightWallY[i0]) * u;
        const y = chordY + this.bridgeVerticalCurve(br2, u);
        p.y = y;
        mainPos[i] = p;
        mainY[i] = y;
      } else {
        mainPos[i] = leftWallPos[i].clone();
        mainY[i] = leftWallY[i];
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

      // Left wall active on [0 .. br1.sStart + 14] and [br2.sEnd - 14 .. end] (tight to bridge abutments so rock never pokes into spans!)
      const leftActiveUpper = 1.0 - smoothstep(br1.sStart + 1, br1.sStart + 14, s);
      const leftActiveLower = smoothstep(br2.sEnd - 14, br2.sEnd - 1, s);
      const leftShelfWeight = Math.max(leftActiveUpper, leftActiveLower);

      // Right wall active from Bridge 0 arrival [br0.sEnd - 14] all the way to Bridge 2 departure [br2.sStart + 14]
      const rightActiveIn = smoothstep(br0.sEnd - 14, br0.sEnd - 1, s);
      const rightActiveOut = 1.0 - smoothstep(br2.sStart + 1, br2.sStart + 14, s);
      const rightShelfWeight = Math.min(rightActiveIn, rightActiveOut);

      // Slight landing flare right at br1.sEnd where Bridge 1 meets Right Wall so merge is roomy without intruding early
      const mergeFlare =
        smoothstep(br1.sEnd - 3, br1.sEnd + 5, s) * (1.0 - smoothstep(br1.sEnd + 16, br1.sEnd + 36, s)) * 2.4;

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
        rightHalfWidth: baseHW,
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
        const bendEnv = smoothstep(35, 240, ds) * (1.0 - smoothstep(740, 940, ds));
        const turnRate = -0.00145 * bendEnv; // negative heading turn bends toward +riverRight2D
        heading += turnRate * this.downstreamStep;
        curX += Math.sin(heading) * this.downstreamStep;
        curZ += Math.cos(heading) * this.downstreamStep;
      }

      const tangX = Math.sin(heading);
      const tangZ = Math.cos(heading);
      const rRight = new THREE.Vector3(-tangZ, 0, tangX);

      const riverY = Math.max(4.5, endRow.riverY - ds * 0.0032);
      const hwWave = Math.sin(s * 0.0065 + this.meanderPhase1) * 2.4;
      const riverHW = Math.max(16.0, Math.min(26.0, endRow.riverHalfWidth + hwWave * smoothstep(0, 120, ds)));

      const shelfFade = 1.0 - smoothstep(80, 320, ds);
      const leftHW = endRow.leftHalfWidth * shelfFade + 4.8 * (1.0 - shelfFade);
      const rightHW = endRow.rightHalfWidth;
      const leftY = riverY + (endRow.leftY - endRow.riverY) * shelfFade + 1.55 * (1.0 - shelfFade);
      const rightY = riverY + (endRow.rightY - endRow.riverY) * shelfFade + 2.4 * (1.0 - shelfFade);

      const targetDistL = riverHW + leftHW + 10.5 + this.noise.noise2D(s * 0.004, 77.4) * 6.0 * (1.0 - shelfFade);
      const targetDistR = riverHW + rightHW + 11.5 + this.noise.noise2D(s * 0.004, 141.9) * 7.0 * (1.0 - shelfFade);
      const blendDist = smoothstep(0, 140, ds);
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
    const br2 = this.bridges[2];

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

      if (branch === 'alt' && s >= br0.sStart && s <= br0.sEnd) {
        onBridge = br0;
        bridgeU = (s - br0.sStart) / (br0.sEnd - br0.sStart);
        wallSide = 0;
      } else if (branch === 'main' && s >= br1.sStart && s <= br1.sEnd) {
        onBridge = br1;
        bridgeU = (s - br1.sStart) / (br1.sEnd - br1.sStart);
        wallSide = 0;
      } else if (s >= br2.sStart && s <= br2.sEnd) {
        onBridge = br2;
        bridgeU = (s - br2.sStart) / (br2.sEnd - br2.sStart);
        wallSide = 0;
      } else if (branch === 'alt' && s > br0.sEnd && s < br2.sStart) {
        wallSide = 1;
      } else if (branch === 'main' && s > br1.sEnd && s < br2.sStart) {
        wallSide = 1;
      } else {
        wallSide = -1;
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

      const yPrev = yArr[Math.max(0, i - 1)];
      const yNext = yArr[Math.min(count - 1, i + 1)];
      const dsSpan = (Math.min(count - 1, i + 1) - Math.max(0, i - 1)) * this.sampleStep || 1;
      const slopeTan = (yNext - yPrev) / dsSpan;

      const iP2 = Math.max(0, i - 6);
      const iN2 = Math.min(count - 1, i + 6);
      const vA = new THREE.Vector2(posArr[i].x - posArr[iP2].x, posArr[i].z - posArr[iP2].z).normalize();
      const vB = new THREE.Vector2(posArr[iN2].x - posArr[i].x, posArr[iN2].z - posArr[i].z).normalize();
      const cross = vA.x * vB.y - vA.y * vB.x;
      const curvature = cross / 6.0;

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
        riverY: base.riverY - s * 0.004,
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
      // Match visual inner cliff-toe dirt berm so wheels ride cleanly up the bank instead of clipping through it
      if (ps.leftBound === 'wall' && d < -hw * 0.72) {
        const bermT = Math.min(1, (-d / Math.max(1, hw) - 0.72) / 0.28);
        groundY += Math.pow(bermT, 1.6) * 0.32;
      } else if (ps.rightBound === 'wall' && d > hw * 0.72) {
        const bermT = Math.min(1, (d / Math.max(1, hw) - 0.72) / 0.28);
        groundY += Math.pow(bermT, 1.6) * 0.32;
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
