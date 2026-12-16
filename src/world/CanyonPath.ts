import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';

export interface KickerDef {
  id: number;
  sStart: number;
  sEnd: number;
  length: number;
  height: number;
  dCenter: number;
  halfWidth: number;
}

export interface DropDef {
  id: number;
  sLipStart: number;
  sLipEnd: number;
  sSlopeEnd: number;
  yUpper: number;
  yLower: number;
  dropHeight: number;
}

export interface EncounterDef {
  id: number;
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
}

export interface SurfaceQuery {
  groundY: number;
  ledgeY: number;
  slopeTan: number;
  isOnLedge: boolean;
  isKicker: boolean;
  isDropLip: boolean;
  halfWidth: number;
}

export const TOTAL_PATH_LENGTH = 2300;
export const START_ELEVATION = 535;
export const FINISH_ELEVATION = 10;

export class CanyonPath {
  readonly seed: string;
  readonly rng: SeededRandom;
  readonly noise: SimplexNoise;
  readonly totalLength = TOTAL_PATH_LENGTH;
  readonly sampleStep = 1.0;

  readonly samples: PathSample[] = [];
  readonly kickers: KickerDef[] = [];
  readonly drops: DropDef[] = [];
  readonly encounters: EncounterDef[] = [];

  private readonly riverCache: { x: number; z: number; y: number; hw: number }[] = [];

  constructor(seed: string) {
    this.seed = seed;
    this.rng = new SeededRandom(seed);
    this.noise = new SimplexNoise(`${seed}-path`);

    this.generateSetPieces();
    this.bakePathSamples();
  }

  private generateSetPieces(): void {
    // 1. Place ~9 dramatic Strata Step Drops evenly across the descent (excluding start/finish)
    const dropZones = [215, 430, 670, 910, 1145, 1380, 1615, 1850, 2045];
    let cumulativeDrop = 0;

    for (let i = 0; i < dropZones.length; i++) {
      const sLipStart = dropZones[i] + this.rng.range(-22, 22);
      const dropHeight = this.rng.range(7.5, 13.5);
      cumulativeDrop += dropHeight;
      this.drops.push({
        id: i,
        sLipStart,
        sLipEnd: sLipStart + 2.4,
        sSlopeEnd: sLipStart + 26.0,
        yUpper: 0, // resolved after vertical curve
        yLower: 0,
        dropHeight,
      });
    }

    // Store total drop height sum implicitly via drop list, then place kickers safely away from drops
    void cumulativeDrop;

    // 2. Place ~16 Kickers between drops
    let kickerId = 0;
    for (let s = 115; s < 2145; s += this.rng.range(108, 145)) {
      // Avoid overlapping any drop lip or landing zone
      const nearDrop = this.drops.some((dr) => s > dr.sLipStart - 34 && s < dr.sSlopeEnd + 24);
      if (nearDrop) continue;

      const length = this.rng.range(8.5, 11.2);
      const height = this.rng.range(1.9, 3.1);
      const fullWidth = this.rng.chance(0.55);
      const halfWidth = fullWidth ? 4.4 : this.rng.range(2.1, 2.7);
      const dCenter = fullWidth ? 0 : this.rng.range(-1.3, 1.3);

      this.kickers.push({
        id: kickerId++,
        sStart: s,
        sEnd: s + length,
        length,
        height,
        dCenter,
        halfWidth,
      });
    }

    // 3. Place ~22 Encounters (Bandit Outposts + Target Galleries + Aerial Jump Targets)
    let encId = 0;
    // Every kicker & drop gets an exciting target/bandit cluster near its airtime or landing!
    for (const k of this.kickers) {
      if (this.rng.chance(0.75)) {
        this.encounters.push({
          id: encId++,
          type: this.rng.chance(0.45) ? 'bandit_outpost' : 'target_gallery',
          sCenter: k.sEnd + this.rng.range(12, 24),
          hasAerialTarget: true,
          banditCount: this.rng.chance(0.48) ? this.rng.int(1, 2) : 0,
          barrelCount: this.rng.chance(0.5) ? 1 : 0,
          targetCount: this.rng.int(1, 2),
        });
      }
    }

    for (const dr of this.drops) {
      this.encounters.push({
        id: encId++,
        type: 'bandit_outpost',
        sCenter: dr.sLipStart + this.rng.range(14, 24),
        hasAerialTarget: true,
        banditCount: this.rng.int(1, 3),
        barrelCount: this.rng.chance(0.68) ? this.rng.int(1, 2) : 0,
        targetCount: 1,
      });
    }

    // Additional cruising bandit ambushes in open straightaways
    for (let s = 155; s < 2160; s += this.rng.range(150, 210)) {
      const tooClose = this.encounters.some((e) => Math.abs(e.sCenter - s) < 42)
        || this.drops.some((dr) => s > dr.sLipStart - 16 && s < dr.sLipEnd + 16);
      if (tooClose) continue;
      this.encounters.push({
        id: encId++,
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
    // River flows generally -Z (toward sunset horizon), with broad sweeping Grand Canyon bends
    const phase1 = this.rng ? 0.4 : 0;
    void phase1;
    const x =
      Math.sin(s * 0.0021 + 0.5) * 145.0 +
      Math.sin(s * 0.0049 + 2.1) * 58.0 +
      this.noise.noise2D(s * 0.0008, 12.3) * 75.0;
    const z = -s * 0.90;
    const y = 17.5 - (s / TOTAL_PATH_LENGTH) * 9.0;
    const hw = 21.0 + Math.sin(s * 0.007) * 5.0 + this.noise.noise2D(s * 0.004, 4.1) * 4.5;
    return { x, z, y, hw };
  }

  private computeRawLedgeY(s: number): number {
    // Total non-drop gradual slope descent + step drops from 535m down to 10m
    const totalDrops = this.drops.reduce((acc, d) => acc + d.dropHeight, 0);
    const totalVertical = START_ELEVATION - FINISH_ELEVATION;
    const slopeDescent = Math.max(220, totalVertical - totalDrops);

    // Smooth flattening at start overlook (s < 35) and river sandbar finish (s > 2195)
    let u = Math.max(0, Math.min(1, (s - 25) / (TOTAL_PATH_LENGTH - 95)));
    // Slightly steeper mid-canyon descent, gentler top overlook & bottom sandbar
    const easeU = u * 0.88 + (u * u * (3 - 2 * u)) * 0.12;
    let y = START_ELEVATION - easeU * slopeDescent;

    // Subtract strata step drops smoothly over the landing rock face [sLipStart, sLipStart + 5]
    for (const dr of this.drops) {
      if (s > dr.sLipStart) {
        const t = Math.min(1, (s - dr.sLipStart) / 4.2);
        // Quick vertical shelf step-down, followed by a forgiving landing ramp dip
        const smoothStep = t * t * (3 - 2 * t);
        y -= dr.dropHeight * smoothStep;
      }
    }

    // Add gentle landing down-slope catch pockets right after drops and subtle trail undulation
    for (const dr of this.drops) {
      if (s > dr.sLipStart + 2.0 && s < dr.sSlopeEnd) {
        const lt = (s - (dr.sLipStart + 2.0)) / (dr.sSlopeEnd - (dr.sLipStart + 2.0));
        // Gentle transition bowl
        y -= Math.sin(lt * Math.PI) * 1.1;
      }
    }

    // Subtle organic undulation outside start/finish
    if (s > 45 && s < 2200) {
      const undMask = Math.min(1, (s - 45) / 60) * Math.min(1, (2200 - s) / 80);
      y += this.noise.noise2D(s * 0.011, 33.7) * 2.2 * undMask;
    }

    return Math.max(FINISH_ELEVATION, y);
  }

  private bakePathSamples(): void {
    const count = Math.floor(this.totalLength / this.sampleStep) + 1;

    // Extended river points for computing tangents beyond bounds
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

    // First compute raw trail XZ positions from river left wall retreat
    const rawPos: THREE.Vector3[] = [];
    const rawY: number[] = [];

    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const y = this.computeRawLedgeY(s);
      rawY.push(y);

      const rp0 = riverPt(s - 2);
      const rp1 = riverPt(s + 2);
      const rtx = rp1.x - rp0.x;
      const rtz = rp1.z - rp0.z;
      const rLen = Math.hypot(rtx, rtz) || 1;
      const rRightX = -rtz / rLen;
      const rRightZ = rtx / rLen;

      const rc = riverPt(s);
      // Distance from river centerline to left cliff ledge shrinks smoothly as elevation drops
      const elevNorm = Math.max(0, Math.min(1, (y - FINISH_ELEVATION) / (START_ELEVATION - FINISH_ELEVATION)));
      const wallRetreat = 26.0 + Math.pow(elevNorm, 0.86) * 138.0;
      // Organic side-canyon coves & spurs along the ledge
      const alcoveWave =
        (this.noise.noise2D(s * 0.0045, 77.4) * 20.0 + Math.sin(s * 0.014 + 0.8) * 11.0) *
        Math.min(1, elevNorm * 2.2);

      const offsetLeft = -(wallRetreat + alcoveWave);
      rawPos.push(new THREE.Vector3(rc.x + rRightX * offsetLeft, y, rc.z + rRightZ * offsetLeft));
    }

    // Resolve drop upper/lower y values accurately
    for (const dr of this.drops) {
      const iUp = Math.max(0, Math.min(count - 1, Math.floor(dr.sLipStart)));
      const iLo = Math.max(0, Math.min(count - 1, Math.floor(dr.sLipStart + 7)));
      dr.yUpper = rawY[iUp];
      dr.yLower = rawY[iLo];
    }

    // Second pass: smooth XZ tangents & bake PathSample array
    for (let i = 0; i < count; i++) {
      const s = i * this.sampleStep;
      const iPrev = Math.max(0, i - 3);
      const iNext = Math.min(count - 1, i + 3);
      const pPrev = rawPos[iPrev];
      const pNext = rawPos[iNext];

      const tx = pNext.x - pPrev.x;
      const tz = pNext.z - pPrev.z;
      const tLen = Math.hypot(tx, tz) || 1;
      const tangent2D = new THREE.Vector3(tx / tLen, 0, tz / tLen);
      // Right-hand side vector (T x Up) points toward the gorge & river on the right!
      const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);

      const rp0 = riverPt(s - 3);
      const rp1 = riverPt(s + 3);
      const rtx = rp1.x - rp0.x;
      const rtz = rp1.z - rp0.z;
      const rLen = Math.hypot(rtx, rtz) || 1;
      const riverRight2D = new THREE.Vector3(-rtz / rLen, 0, rtx / rLen);
      const rc = riverPt(s);

      // Trail ledge width: wide at start overlook & river finish, exhilarating 7.4..10.5m along cliffs
      let halfWidth = 4.25 + this.noise.noise2D(s * 0.018, 9.2) * 0.75;
      if (s < 40) halfWidth = 7.0 - (s / 40) * 2.4;
      if (s > 2180) halfWidth = 4.5 + ((s - 2180) / 120) * 9.5;
      // Slightly widen drop landing zones for fair, rewarding landings
      for (const dr of this.drops) {
        if (s >= dr.sLipStart && s <= dr.sSlopeEnd + 16) {
          halfWidth = Math.max(halfWidth, 5.2);
        }
      }

      const yPrev = rawY[Math.max(0, i - 1)];
      const yNext = rawY[Math.min(count - 1, i + 1)];
      const dsSpan = (Math.min(count - 1, i + 1) - Math.max(0, i - 1)) * this.sampleStep || 1;
      const slopeTan = (yNext - yPrev) / dsSpan;

      // Curvature estimate
      const iP2 = Math.max(0, i - 6);
      const iN2 = Math.min(count - 1, i + 6);
      const vA = new THREE.Vector2(rawPos[i].x - rawPos[iP2].x, rawPos[i].z - rawPos[iP2].z).normalize();
      const vB = new THREE.Vector2(rawPos[iN2].x - rawPos[i].x, rawPos[iN2].z - rawPos[i].z).normalize();
      const cross = vA.x * vB.y - vA.y * vB.x;
      const curvature = cross / 6.0;

      this.samples.push({
        s,
        trailPos: rawPos[i],
        tangent2D,
        right2D,
        riverCenter: new THREE.Vector3(rc.x, rc.y, rc.z),
        riverRight2D,
        riverY: rc.y,
        riverHalfWidth: rc.hw,
        ledgeY: rawY[i],
        halfWidth,
        slopeTan,
        curvature,
      });
    }
  }

  samplePath(s: number): PathSample {
    const clamped = Math.max(0, Math.min(this.totalLength, s));
    const idx0 = Math.floor(clamped / this.sampleStep);
    const idx1 = Math.min(this.samples.length - 1, idx0 + 1);
    const t = clamped / this.sampleStep - idx0;

    if (idx0 === idx1 || t <= 0.0001) return this.samples[idx0];
    const a = this.samples[idx0];
    const b = this.samples[idx1];

    const tangent2D = new THREE.Vector3().lerpVectors(a.tangent2D, b.tangent2D, t).normalize();
    const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);
    const riverRight2D = new THREE.Vector3().lerpVectors(a.riverRight2D, b.riverRight2D, t).normalize();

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
    };
  }

  /**
   * Computes exact rideable ground elevation & surface slope at (s, d),
   * accounting for kickers, drop overhang lips, and off-ledge cliff plunge.
   */
  getSurfaceInfo(s: number, d: number, riderY?: number): SurfaceQuery {
    const ps = this.samplePath(s);
    const hw = ps.halfWidth;
    let groundY = ps.ledgeY;
    let slopeTan = ps.slopeTan;
    let isKicker = false;
    let isDropLip = false;

    // Gentle natural banking/camber on ledge edges
    const edgeFrac = d / hw;
    if (Math.abs(edgeFrac) <= 1.05) {
      // Slight rocky bumpiness near outer/inner shoulders
      const micro = this.noise.noise2D(s * 0.35, d * 0.4) * 0.06 * Math.abs(edgeFrac);
      groundY += micro;
    }

    // Check drop overhang lip (rider stays on projecting upper deck while above lip)
    for (const dr of this.drops) {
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

    // Check kickers
    if (!isDropLip) {
      for (const k of this.kickers) {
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

    const isOnLedge = d >= -hw && d <= hw + 0.35;

    // If bike rides off the outer cliff edge (+d > hw + 0.35), terrain drops rapidly down outer cliff
    if (d > hw + 0.35) {
      const over = d - (hw + 0.35);
      // Sheer cliff drop down toward river elevation
      groundY = Math.max(ps.riverY - 1.5, ps.ledgeY - over * 4.4);
      slopeTan = -0.65;
    } else if (d < -hw) {
      // Inner cliff wall rising steeply on rider's left
      const inWall = -hw - d;
      groundY = ps.ledgeY + inWall * 3.8;
    }

    return {
      groundY,
      ledgeY: ps.ledgeY,
      slopeTan,
      isOnLedge,
      isKicker,
      isDropLip,
      halfWidth: hw,
    };
  }

  /** Converts (s, d, yOffset) into 3D world coordinates */
  toWorld(s: number, d: number, y: number): THREE.Vector3 {
    const ps = this.samplePath(s);
    return new THREE.Vector3(
      ps.trailPos.x + ps.right2D.x * d,
      y,
      ps.trailPos.z + ps.right2D.z * d
    );
  }
}
