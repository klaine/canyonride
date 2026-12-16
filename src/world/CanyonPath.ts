import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';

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
  readonly rng: SeededRandom;
  readonly noise: SimplexNoise;
  readonly totalLength = TOTAL_PATH_LENGTH;
  readonly sampleStep = 1.0;

  readonly samples: PathSample[] = [];
  readonly altSamples: PathSample[] = [];
  readonly dualWallRows: DualWallRowSample[] = [];

  readonly bridges: BridgeDef[] = [];
  readonly forkZone: ForkZoneDef;
  readonly kickers: KickerDef[] = [];
  readonly drops: DropDef[] = [];
  readonly encounters: EncounterDef[] = [];

  private readonly riverCache: { x: number; z: number; y: number; hw: number }[] = [];

  constructor(seed: string) {
    this.seed = seed;
    this.rng = new SeededRandom(seed);
    this.noise = new SimplexNoise(`${seed}-path`);

    // Seed-varied fork & mandatory crossing positions so every track has:
    // 1) An optional diverging Y-fork around s ~ 695 (branch 'alt' crosses Bridge 0 to the Right Wall high line,
    //    while 'main' stays on the Left Wall until crossing Bridge 1 at s ~ 1022 to merge on the Right Wall).
    // 2) Extended Right-Wall riding from s ~ 1110..1620 (cliff on rider's right, gorge abyss on rider's left!).
    // 3) A mandatory lower-gorge crossing (Bridge 2) at s ~ 1622 carrying the trail back to the Left Wall finale.
    const forkJitter = Math.round(this.rng.range(-16, 16));
    const mandJitter = Math.round(this.rng.range(-18, 18));

    const sForkSplit = 696 + forkJitter;
    const sMainCross = 1022 + forkJitter;
    const sMandCross = 1622 + mandJitter;

    this.forkZone = {
      sWidenStart: sForkSplit - 42,
      sSplitDecision: sForkSplit,
      sMergeEnd: sMainCross + 116,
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
        sEnd: sForkSplit + 90,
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
        sEnd: sMainCross + 88,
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
        sEnd: sMandCross + 88,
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
    // 1. Place 8 dramatic Strata Step Drops cleanly outside bridge spans & fork split
    const candidateDrops = [205, 415, 585, 868, 1235, 1455, 1835, 2040];

    for (let i = 0; i < candidateDrops.length; i++) {
      const sLipStart = candidateDrops[i] + this.rng.range(-12, 12);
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
      Math.sin(s * 0.0021 + 0.5) * 142.0 +
      Math.sin(s * 0.0049 + 2.1) * 56.0 +
      this.noise.noise2D(s * 0.0008, 12.3) * 72.0;
    const z = -s * 0.90;
    const y = 17.5 - (s / TOTAL_PATH_LENGTH) * 9.0;
    // Slight river channel bottleneck in gorge bridge narrows creates fast whitewater rapids beneath bridges
    let pinch = 0;
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      pinch = Math.max(pinch, Math.exp(-Math.pow((s - mid) / 54.0, 2)));
    }
    const hw = (21.0 + Math.sin(s * 0.007) * 4.8 + this.noise.noise2D(s * 0.004, 4.1) * 4.2) * (1.0 - pinch * 0.24);
    return { x, z, y, hw };
  }

  private computeMainLedgeY(s: number): number {
    const totalDrops = this.drops.reduce((acc, d) => acc + d.dropHeight, 0);
    const totalVertical = START_ELEVATION - FINISH_ELEVATION;
    const slopeDescent = Math.max(220, totalVertical - totalDrops);

    const u = Math.max(0, Math.min(1, (s - 25) / (TOTAL_PATH_LENGTH - 95)));
    const easeU = u * 0.88 + u * u * (3 - 2 * u) * 0.12;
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
      // Smooth catenary sag that stays level through both cliff abutments so planks never dip below rock lips
      return br.midVerticalOffset * Math.pow(Math.sin(Math.PI * u), 2.1);
    }
    // Natural sandstone arch crown rise (smooth sin^1.2 arch profile)
    return br.midVerticalOffset * Math.pow(Math.sin(Math.PI * u), 1.15);
  }

  /**
   * Computes lateral offset distance from river centerline to canyon wall shelf at `s`.
   * Pulls both walls inward smoothly at bridge headlands to form dramatic narrow gorge crossings.
   */
  private computeWallDistanceFromRiver(s: number, elevY: number, side: -1 | 1): number {
    const elevNorm = Math.max(0, Math.min(1, (elevY - FINISH_ELEVATION) / (START_ELEVATION - FINISH_ELEVATION)));
    const baseRetreat = 26.0 + Math.pow(elevNorm, 0.86) * 126.0;
    const seedPhase = side < 0 ? 77.4 : 141.9;
    const alcoveWave =
      (this.noise.noise2D(s * 0.0045, seedPhase) * 18.0 + Math.sin(s * 0.014 + (side < 0 ? 0.8 : 2.4)) * 10.0) *
      Math.min(1, elevNorm * 2.2);

    let dist = baseRetreat + alcoveWave;

    // Dramatic rock headland narrows around each bridge crossing (narrows lateral span to ~62m)
    for (const br of this.bridges) {
      const mid = (br.sStart + br.sEnd) * 0.5;
      const halfSpan = (br.sEnd - br.sStart) * 0.5;
      const dMid = Math.abs(s - mid);
      const pinch = Math.exp(-Math.pow(dMid / (halfSpan + 24.0), 2.0));
      const narrowsTarget = 29.5 + elevNorm * 5.5;
      dist = dist * (1.0 - pinch * 0.88) + narrowsTarget * (pinch * 0.88);
    }

    return Math.max(23.5, dist);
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
      const iUp = Math.max(0, Math.min(count - 1, Math.floor(dr.sLipStart)));
      const iLo = Math.max(0, Math.min(count - 1, Math.floor(dr.sLipStart + 7)));
      dr.yUpper = baseMainY[iUp];
      dr.yLower = baseMainY[iLo];
    }

    // Smooth 'alt' shelf elevation between br0.sEnd and br1.sStart so 'alt' bypasses any Left-Wall cliff drop
    // via a fast smooth slickrock chute on the Right Wall and matches baseMainY identically by br1.sStart - 25!
    const altBaseY: number[] = new Array(count);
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
      } else {
        altBaseY[i] = baseMainY[i];
      }
    }

    // 2. Compute Left Wall & Right Wall shelf 3D anchor positions at every row s
    const leftWallPos: THREE.Vector3[] = new Array(count);
    const rightWallPos: THREE.Vector3[] = new Array(count);
    const leftWallY: number[] = new Array(count);
    const rightWallY: number[] = new Array(count);
    const riverRightArr: THREE.Vector3[] = new Array(count);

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

      const distL = this.computeWallDistanceFromRiver(s, ly, -1);
      const distR = this.computeWallDistanceFromRiver(s, ry, 1);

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
        // Stay clear over the gorge until near br1.sEnd so rope-suspension br1 never clips the parallel Right Wall shelf
        const su = smoothstep(0, 1, Math.pow(u, 1.32));
        const p = new THREE.Vector3().lerpVectors(leftWallPos[i], rightWallPos[i], su);
        // Chord between exact takeoff & landing shelf heights (blending smoothly into rightWallY near landing) + sag/arch
        const i0 = Math.round(br1.sStart);
        const i1 = Math.round(br1.sEnd);
        const chordY = leftWallY[i0] + (rightWallY[i1] - leftWallY[i0]) * u;
        const landMatch = smoothstep(0.76, 0.96, u);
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

      // --- ALT BRANCH: Peels out onto headland spur at forkZone -> Bridge 0 (br0) -> Right Wall -> merges with main ---
      if (s < this.forkZone.sWidenStart) {
        altPos[i] = mainPos[i].clone();
        altY[i] = mainY[i];
      } else if (s < br0.sStart) {
        // Peel smoothly 4.8m toward gorge side on the widened Y-junction headland platform
        const peel = smootherstep(this.forkZone.sWidenStart, br0.sStart, s) * 4.8;
        altPos[i] = leftWallPos[i].clone().addScaledVector(rRight, peel);
        altY[i] = leftWallY[i];
      } else if (s <= br0.sEnd) {
        const u = (s - br0.sStart) / (br0.sEnd - br0.sStart);
        const su = smootherstep(0, 1, u);
        const startSpur = leftWallPos[i].clone().addScaledVector(rRight, 4.8 * (1.0 - su));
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
      let baseHW = 4.25 + this.noise.noise2D(s * 0.018, 9.2) * 0.72;
      if (s < 40) baseHW = 7.0 - (s / 40) * 2.4;
      if (s > 2180) baseHW = 4.5 + ((s - 2180) / 120) * 9.5;
      for (const dr of this.drops) {
        if (s >= dr.sLipStart && s <= dr.sSlopeEnd + 16) baseHW = Math.max(baseHW, 5.2);
      }

      // Flare Left Wall headland outward at the Y-fork [sWidenStart .. br0.sStart + 10] so BOTH main & alt branches
      // stay solidly supported on rock all the way to the Bridge 0 abutment!
      const forkFlare =
        smootherstep(this.forkZone.sWidenStart - 12, this.forkZone.sSplitDecision - 8, s) *
        (1.0 - smoothstep(br0.sStart + 2, br0.sStart + 18, s)) *
        6.4;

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
        smoothstep(br1.sEnd - 6, br1.sEnd + 4, s) * (1.0 - smoothstep(br1.sEnd + 16, br1.sEnd + 36, s)) * 2.4;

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

    // 5. Bake full PathSample arrays for both 'main' and 'alt'
    this.bakeBranchArray('main', mainPos, mainY, this.samples);
    this.bakeBranchArray('alt', altPos, altY, this.altSamples);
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
    const clamped = Math.max(0, Math.min(this.totalLength, s));
    const idx0 = Math.floor(clamped / this.sampleStep);
    const idx1 = Math.min(arr.length - 1, idx0 + 1);
    const t = clamped / this.sampleStep - idx0;

    if (idx0 === idx1 || t <= 0.0001) return arr[idx0];
    const a = arr[idx0];
    const b = arr[idx1];

    const tangent2D = new THREE.Vector3().lerpVectors(a.tangent2D, b.tangent2D, t).normalize();
    const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);
    const riverRight2D = new THREE.Vector3().lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize();
    const pick = t < 0.5 ? a : b;

    return {
      s: clamped,
      trailPos: new THREE.Vector3().lerpVectors(a.trailPos, b.trailPos, t),
      tangent2D,
      right2D,
      riverCenter: new THREE.Vector3().lerpVectors(a.riverCenter, b.riverCenter, t),
      riverRight2D,
      riverY: a.riverY + (b.riverY - a.riverY) * t,
      riverHalfWidth: a.riverHalfWidth + (b.riverHalfWidth - a.riverHalfWidth) * t,
      ledgeY: a.ledgeY + (b.ledgeY - a.ledgeY) * t,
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
    // On the widened Y-fork headland (Left Wall), only 'main' needs extraRight to flare onto the Bridge 0 spur
    // (on 'alt', trailPos already peels +4.8m right onto the spur!). On the Right-Wall merge terrace, extraLeft flares for Bridge 1.
    const extraRight = ps.wallSide === -1 && branch === 'main' ? dw.leftExtraOuterWidth : 0;
    const extraLeft = ps.wallSide === 1 ? dw.rightExtraInnerWidth : 0;

    // Match exact visual trail edges: no overhanging mid-air lip past the gorge edge!
    const minLedgeD = (ps.leftBound === 'wall' ? -hw : -(hw - 0.05)) - extraLeft;
    const maxLedgeD = (ps.rightBound === 'wall' ? hw : hw - 0.05) + extraRight;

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
        if (s >= dr.sLipStart && s <= dr.sLipEnd && Math.abs(d) <= hw * 0.92) {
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
