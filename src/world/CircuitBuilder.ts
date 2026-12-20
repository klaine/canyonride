import * as THREE from 'three';
import { SeededRandom, SimplexNoise } from '../core/SeededRandom';
import type {
  BoundaryType,
  BridgeDef,
  BridgeStyle,
  DropDef,
  DualWallRowSample,
  EncounterDef,
  ForkZoneDef,
  KickerDef,
  PathBranch,
  PathSample,
} from './CanyonPath';
import type { CanyonTheme, CircuitArchetype } from './CanyonTheme';
import {
  GALLERY_FIRST,
  GALLERY_OPENING,
  GALLERY_PITCH,
  MomentSection,
  RoofStyle,
  RunLayout,
  SECTION_NAMES,
  SectionType,
  SPINE_HALF_WIDTH,
} from './RunLayout';

export type JumpCrossingKind = 'gorge_gap' | 'tier_drop' | 'step_up';

export interface JumpCrossingDef {
  id: number;
  branch: PathBranch;
  kind: JumpCrossingKind;
  /** Kicker lip ends at sTakeoff; catch landing ramp starts at sLand. */
  sTakeoff: number;
  sLand: number;
  yTakeoff: number;
  yLand: number;
  minClearSpeed: number;
  kickerHeight: number;
  kickerLength: number;
  landingHalfWidth: number;
  /** True only when forgivingGaps setting is enabled: builds a lower bailout bridge/ramp across the gap. */
  hasBailout: boolean;
  label: string;
}

export interface PortalCutoutDef {
  pos: THREE.Vector3;
  tangent: THREE.Vector3;
  radius: number;
  height: number;
  canyonU: number;
  canyonSide: -1 | 1;
}

export interface CircuitMonolithDef {
  pos: THREE.Vector3;
  radius: number;
  height: number;
  baseY: number;
}

export interface CircuitBuildResult {
  archetype: CircuitArchetype;
  totalLength: number;
  canyonLength: number;
  isRingCanyon: boolean;
  hasUpperTiers: boolean;
  mesaCenter?: THREE.Vector3;
  mesaCapY?: number;
  dualWallRows: DualWallRowSample[];
  samples: PathSample[];
  altSamples: PathSample[];
  bridges: BridgeDef[];
  forkZone: ForkZoneDef;
  hasFork: boolean;
  forkBridge: BridgeDef | null;
  jumpCrossings: JumpCrossingDef[];
  portals: PortalCutoutDef[];
  monoliths: CircuitMonolithDef[];
  layout: RunLayout;
  kickers: KickerDef[];
  drops: DropDef[];
  encounters: EncounterDef[];
  /** Rope suspension bridge that collapses on Lap 2 and turns into a broken-bridge jump on Lap 3. */
  mutatingBridgeId: number | null;
  /** Stretch where Lap 2 rockfall boulders drop onto the circuit. */
  lap2RockfallS: number | null;
}

interface RawPoint {
  pos: THREE.Vector3;
  halfWidth: number;
  /** Rider-relative wallSide: -1 = cliff on rider's left, 0 = bridge/jump/bore, +1 = cliff on rider's right. */
  wallSide: -1 | 0 | 1;
  leftBound: BoundaryType;
  rightBound: BoundaryType;
  tier: 0 | 1;
  canyonU: number;
  canyonSide: -1 | 0 | 1;
  travelDir: 1 | -1;
  segTag: string;
  bridgeTag?: {
    tag: string;
    style: BridgeStyle;
    role: BridgeDef['role'];
    fromSide: -1 | 1;
    toSide: -1 | 1;
    deckHalfWidth: number;
    midVerticalOffset: number;
    u: number;
  };
  jumpTag?: {
    tag: string;
    kind: JumpCrossingKind;
    yTakeoff: number;
    yLand: number;
    minClearSpeed: number;
    kickerHeight: number;
    kickerLength: number;
    landingHalfWidth: number;
    label: string;
    u: number;
  };
  roofTag?: {
    tag: string;
    style: RoofStyle;
  };
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Cubic Hermite evaluation in 3D for smooth C1 tangent-matched connectors (bridges, jumps, hairpins, tunnels). */
function evalHermite(
  p0: THREE.Vector3,
  m0: THREE.Vector3,
  p1: THREE.Vector3,
  m1: THREE.Vector3,
  t: number
): THREE.Vector3 {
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
}

function bridgeVerticalCurve(style: BridgeStyle, midOffset: number, u: number): number {
  if (style === 'rope_suspension') {
    return midOffset * Math.pow(Math.sin(Math.PI * u), 2.75);
  }
  return midOffset * Math.pow(Math.sin(Math.PI * u), 1.15);
}

/** Computes cyclic 2D curvature at index i of a closed point loop. */
function cyclicCurvature(points: readonly THREE.Vector3[], i: number): number {
  const n = points.length;
  const span = 6;
  const a = points[(i - span + n) % n];
  const p = points[i];
  const b = points[(i + span) % n];
  const ax = p.x - a.x;
  const az = p.z - a.z;
  const bx = b.x - p.x;
  const bz = b.z - p.z;
  const la = Math.hypot(ax, az) || 1;
  const lb = Math.hypot(bx, bz) || 1;
  const cross = (ax * bz - az * bx) / (la * lb);
  return Math.asin(Math.max(-1, Math.min(1, cross))) / ((la + lb) / 2);
}

interface CorridorSpine {
  canyonLength: number;
  rows: {
    u: number;
    riverCenter: THREE.Vector3;
    riverRight2D: THREE.Vector3;
    riverTang2D: THREE.Vector3;
    riverY: number;
    riverHalfWidth: number;
    leftLowPos: THREE.Vector3;
    leftLowY: number;
    leftLowDist: number;
    rightLowPos: THREE.Vector3;
    rightLowY: number;
    rightLowDist: number;
    leftHighPos: THREE.Vector3;
    leftHighY: number;
    leftHighDist: number;
    rightHighPos: THREE.Vector3;
    rightHighY: number;
    rightHighDist: number;
  }[];
  dualWallRows: DualWallRowSample[];
  wallPoint(u: number, side: -1 | 1, tier: 0 | 1): THREE.Vector3;
  wallTangent(u: number, side: -1 | 1, tier: 0 | 1, dir: 1 | -1): THREE.Vector3;
  markShelf(
    side: -1 | 1,
    tier: 0 | 1,
    uFrom: number,
    uTo: number,
    halfWidth: number | ((u: number) => number)
  ): void;
}

/**
 * Builds a meandering linear canyon corridor with 2 independent elevation tiers on both West (-1) and East (+1) walls.
 * Upper tier shelves always sit strictly higher (>= +44m) AND further back from the river (>= +34m) than low shelves,
 * keeping CanyonTerrainKernel a clean non-folding 2.5D stepped heightfield.
 */
function createCorridorSpine(
  canyonLength: number,
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  opts: {
    widthScale?: number;
    pinchUs?: number[];
    yLeftLow: (u: number) => number;
    yRightLow: (u: number) => number;
    yLeftHigh: (u: number) => number;
    yRightHigh: (u: number) => number;
    distBoost?: (u: number, side: -1 | 1, tier: 0 | 1) => number;
  }
): CorridorSpine {
  const count = canyonLength + 1;
  const sign1 = rng.chance(0.5) ? 1 : -1;
  const sign2 = rng.chance(0.5) ? 1 : -1;
  const amp1 = rng.range(52, 84) * Math.min(1.1, theme.meanderScale) * sign1;
  const freq1 = rng.range(0.0028, 0.0040);
  const phase1 = rng.range(0, Math.PI * 2);
  const amp2 = rng.range(18, 32) * sign2;
  const freq2 = rng.range(0.0062, 0.0084);
  const phase2 = rng.range(0, Math.PI * 2);
  const noiseOff = rng.range(5, 110);
  const wScale = (opts.widthScale ?? 1.0) * (0.90 + 0.14 * theme.canyonWidthScale);
  const pinches = opts.pinchUs ?? [];

  const rPts: { x: number; z: number; y: number; hw: number }[] = [];
  for (let u = 0; u < count; u++) {
    const x =
      Math.sin(u * freq1 + phase1) * amp1 +
      Math.sin(u * freq2 + phase2) * amp2 +
      noise.noise2D(u * 0.0011, noiseOff) * 24;
    const z = -u * 0.94;
    const y = 21.0 - (u / canyonLength) * 7.2;
    let pinch = 0;
    for (const pu of pinches) {
      pinch = Math.max(pinch, Math.exp(-Math.pow((u - pu) / 68, 2)));
    }
    const baseHW = (17.5 + Math.sin(u * 0.008 + phase1) * 3.0) * theme.riverWidthScale;
    const hw = clamp(baseHW * (1 - pinch * 0.24), 12.5, 22.0);
    rPts.push({ x, z, y, hw });
  }

  const rows: CorridorSpine['rows'] = [];
  const dualWallRows: DualWallRowSample[] = [];

  for (let u = 0; u < count; u++) {
    const p0 = rPts[Math.max(0, u - 3)];
    const p1 = rPts[Math.min(count - 1, u + 3)];
    const tx = p1.x - p0.x;
    const tz = p1.z - p0.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const rTang = new THREE.Vector3(tx / tLen, 0, tz / tLen);
    const rRight = new THREE.Vector3(-rTang.z, 0, rTang.x);
    const rc = rPts[u];

    let pinch = 0;
    for (const pu of pinches) {
      pinch = Math.max(pinch, Math.exp(-Math.pow((u - pu) / 72, 2)));
    }

    const yLL = Math.max(rc.y + 4.5, opts.yLeftLow(u));
    const yRL = Math.max(rc.y + 4.5, opts.yRightLow(u));
    const yLH = Math.max(yLL + 44, opts.yLeftHigh(u));
    const yRH = Math.max(yRL + 44, opts.yRightHigh(u));

    const alcoveL = Math.sin(u * 0.015 + phase1) * 4.5;
    const alcoveR = Math.sin(u * 0.015 + phase2) * 4.5;

    const baseLowL = (rc.hw + 14.5 + Math.max(0, yLL - rc.y - 8) * 0.16 + alcoveL) * (1 - pinch * 0.16) * wScale;
    const baseLowR = (rc.hw + 14.5 + Math.max(0, yRL - rc.y - 8) * 0.16 + alcoveR) * (1 - pinch * 0.16) * wScale;
    const dLL = Math.max(rc.hw + 11.5, baseLowL) + (opts.distBoost?.(u, -1, 0) ?? 0);
    const dRL = Math.max(rc.hw + 11.5, baseLowR) + (opts.distBoost?.(u, 1, 0) ?? 0);

    const highGapL = Math.max(36, (yLH - yLL) * 0.42 * (1 - pinch * 0.25) * wScale);
    const highGapR = Math.max(36, (yRH - yRL) * 0.42 * (1 - pinch * 0.25) * wScale);
    const dLH = dLL + highGapL + (opts.distBoost?.(u, -1, 1) ?? 0);
    const dRH = dRL + highGapR + (opts.distBoost?.(u, 1, 1) ?? 0);

    const leftLowPos = new THREE.Vector3(rc.x - rRight.x * dLL, yLL, rc.z - rRight.z * dLL);
    const rightLowPos = new THREE.Vector3(rc.x + rRight.x * dRL, yRL, rc.z + rRight.z * dRL);
    const leftHighPos = new THREE.Vector3(rc.x - rRight.x * dLH, yLH, rc.z - rRight.z * dLH);
    const rightHighPos = new THREE.Vector3(rc.x + rRight.x * dRH, yRH, rc.z + rRight.z * dRH);

    rows.push({
      u,
      riverCenter: new THREE.Vector3(rc.x, rc.y, rc.z),
      riverRight2D: rRight,
      riverTang2D: rTang,
      riverY: rc.y,
      riverHalfWidth: rc.hw,
      leftLowPos,
      leftLowY: yLL,
      leftLowDist: dLL,
      rightLowPos,
      rightLowY: yRL,
      rightLowDist: dRL,
      leftHighPos,
      leftHighY: yLH,
      leftHighDist: dLH,
      rightHighPos,
      rightHighY: yRH,
      rightHighDist: dRH,
    });

    dualWallRows.push({
      s: u,
      riverCenter: new THREE.Vector3(rc.x, rc.y, rc.z),
      riverRight2D: rRight,
      riverY: rc.y,
      riverHalfWidth: rc.hw,
      leftPos: leftLowPos.clone(),
      leftY: yLL,
      leftHalfWidth: 4.8,
      leftExtraOuterWidth: 0,
      leftShelfWeight: 0,
      rightPos: rightLowPos.clone(),
      rightY: yRL,
      rightHalfWidth: 4.8,
      rightExtraInnerWidth: 0,
      rightShelfWeight: 0,
      leftHighPos: leftHighPos.clone(),
      leftHighY: yLH,
      leftHighHalfWidth: 4.8,
      leftHighShelfWeight: 0,
      rightHighPos: rightHighPos.clone(),
      rightHighY: yRH,
      rightHighHalfWidth: 4.8,
      rightHighShelfWeight: 0,
      leftTrackS: -1,
      rightTrackS: -1,
      leftHighTrackS: -1,
      rightHighTrackS: -1,
      leftDir: 1,
      rightDir: 1,
      leftHighDir: 1,
      rightHighDir: 1,
    });
  }

  const wallPoint = (u: number, side: -1 | 1, tier: 0 | 1): THREE.Vector3 => {
    const cu = clamp(u, 0, canyonLength);
    const i0 = Math.floor(cu);
    const i1 = Math.min(canyonLength, i0 + 1);
    const t = cu - i0;
    const pick = (r: CorridorSpine['rows'][number]) =>
      tier === 0 ? (side < 0 ? r.leftLowPos : r.rightLowPos) : side < 0 ? r.leftHighPos : r.rightHighPos;
    return new THREE.Vector3().lerpVectors(pick(rows[i0]), pick(rows[i1]), t);
  };

  const wallTangent = (u: number, side: -1 | 1, tier: 0 | 1, dir: 1 | -1): THREE.Vector3 => {
    const a = wallPoint(u - 3 * dir, side, tier);
    const b = wallPoint(u + 3 * dir, side, tier);
    const v = new THREE.Vector3(b.x - a.x, 0, b.z - a.z);
    if (v.lengthSq() < 1e-6) return new THREE.Vector3(0, 0, -dir);
    return v.normalize();
  };

  const markShelf = (
    side: -1 | 1,
    tier: 0 | 1,
    uFrom: number,
    uTo: number,
    halfWidth: number | ((u: number) => number)
  ) => {
    const lo = Math.min(uFrom, uTo);
    const hi = Math.max(uFrom, uTo);
    const dir: 1 | -1 = uTo >= uFrom ? 1 : -1;
    // Upper tiers taper gently over 11m so high canyon cliffs never shear 12m sideways in a 3m boxy step;
    // lower tiers keep a crisp 3.5m fade so narrow step-up jump gaps remain clean and unbridged.
    const pad = tier === 1 ? 11.0 : 3.5;
    for (let u = Math.max(0, Math.floor(lo - pad)); u <= Math.min(canyonLength, Math.ceil(hi + pad)); u++) {
      const w = smoothstep(lo - pad, lo - 0.5, u) * (1 - smoothstep(hi + 0.5, hi + pad, u));
      if (w <= 0.001) continue;
      const hwAtU = typeof halfWidth === 'function' ? halfWidth(u) : halfWidth;
      const dw = dualWallRows[u];
      if (tier === 0 && side < 0) {
        dw.leftShelfWeight = Math.max(dw.leftShelfWeight, w);
        if (w > 0.4) {
          dw.leftHalfWidth = hwAtU;
          dw.leftDir = dir;
        }
      } else if (tier === 0 && side > 0) {
        dw.rightShelfWeight = Math.max(dw.rightShelfWeight, w);
        if (w > 0.4) {
          dw.rightHalfWidth = hwAtU;
          dw.rightDir = dir;
        }
      } else if (tier === 1 && side < 0) {
        dw.leftHighShelfWeight = Math.max(dw.leftHighShelfWeight ?? 0, w);
        if (w > 0.4) {
          dw.leftHighHalfWidth = hwAtU;
          dw.leftHighDir = dir;
        }
      } else {
        dw.rightHighShelfWeight = Math.max(dw.rightHighShelfWeight ?? 0, w);
        if (w > 0.4) {
          dw.rightHighHalfWidth = hwAtU;
          dw.rightHighDir = dir;
        }
      }
    }
  };

  return { canyonLength, rows, dualWallRows, wallPoint, wallTangent, markShelf };
}

interface ShelfFlareStart {
  halfWidth: number;
  holdSpan: number;
  taperSpan: number;
}

/** Appends a canyon shelf run onto the raw point list. */
function appendShelfSegment(
  pts: RawPoint[],
  spine: CorridorSpine,
  side: -1 | 1,
  tier: 0 | 1,
  uFrom: number,
  uTo: number,
  halfWidth: number,
  segTag: string,
  roof?: { tag: string; style: RoofStyle },
  flareStart?: ShelfFlareStart
): void {
  const hwAt = flareStart
    ? (u: number) => {
        const dist = Math.abs(u - uFrom);
        const t = smoothstep(flareStart.holdSpan, flareStart.holdSpan + Math.max(1, flareStart.taperSpan), dist);
        return lerp(flareStart.halfWidth, halfWidth, t);
      }
    : () => halfWidth;
  spine.markShelf(side, tier, uFrom, uTo, flareStart ? hwAt : halfWidth);
  const dir: 1 | -1 = uTo >= uFrom ? 1 : -1;
  // Rider-relative cliff wallSide: West(-1) going downstream(+1) -> cliff on rider's left (-1); upstream(-1) -> rider's right (+1)!
  const wallSide: -1 | 1 = (side * dir) as -1 | 1;
  const closedRoof = roof && roof.style !== 'gallery' && roof.style !== 'bore_gallery';
  const leftBound: BoundaryType = closedRoof ? 'wall' : wallSide === -1 ? 'wall' : 'drop';
  const rightBound: BoundaryType = closedRoof ? 'wall' : wallSide === 1 ? 'wall' : 'drop';

  const span = Math.abs(uTo - uFrom);
  const steps = Math.max(8, Math.round(span));
  const startIdx = pts.length > 0 ? 1 : 0;
  for (let i = startIdx; i <= steps; i++) {
    const t = i / steps;
    const u = lerp(uFrom, uTo, t);
    const pos = spine.wallPoint(u, side, tier);
    pts.push({
      pos,
      halfWidth: hwAt(u),
      wallSide,
      leftBound,
      rightBound,
      tier,
      canyonU: u,
      canyonSide: side,
      travelDir: dir,
      segTag,
      roofTag: roof,
    });
  }
}

/** Appends a C1 Hermite bridge crossing between two wall anchors. */
function appendBridgeSegment(
  pts: RawPoint[],
  p0: THREE.Vector3,
  t0: THREE.Vector3,
  p1: THREE.Vector3,
  t1: THREE.Vector3,
  u0: number,
  u1: number,
  opts: {
    tag: string;
    style: BridgeStyle;
    role: BridgeDef['role'];
    fromSide: -1 | 1;
    toSide: -1 | 1;
    deckHalfWidth: number;
    midVerticalOffset: number;
  }
): void {
  const horizDist = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  const handle = Math.max(24, horizDist * 0.44);
  const m0 = new THREE.Vector3(t0.x * handle, p1.y - p0.y, t0.z * handle);
  const m1 = new THREE.Vector3(t1.x * handle, p1.y - p0.y, t1.z * handle);
  const steps = Math.max(36, Math.round(horizDist * 1.15));
  const bound: BoundaryType = opts.style === 'rope_suspension' ? 'railing' : 'drop';

  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const pos = evalHermite(p0, m0, p1, m1, u);
    const chordY = lerp(p0.y, p1.y, u);
    pos.y = chordY + bridgeVerticalCurve(opts.style, opts.midVerticalOffset, u);
    const archTaper = opts.style === 'rock_arch' ? 1 - Math.sin(Math.PI * u) * 0.14 : 1;
    pts.push({
      pos,
      halfWidth: opts.deckHalfWidth * archTaper,
      wallSide: 0,
      leftBound: bound,
      rightBound: bound,
      tier: p0.y > 115 || p1.y > 115 ? 1 : 0,
      canyonU: lerp(u0, u1, u),
      canyonSide: 0,
      travelDir: u1 >= u0 ? 1 : -1,
      segTag: opts.tag,
      bridgeTag: { ...opts, u },
    });
  }
}

/**
 * Appends a smooth 180-degree Horseshoe Bridge (over the river or rim) OR a 180-degree Bored Hairpin Tunnel
 * (inside a cliff massif or headwall), using a two-quarter circular cubic Hermite arc (k = 0.5523).
 */
function appendHairpinConnector(
  pts: RawPoint[],
  p0: THREE.Vector3,
  t0: THREE.Vector3,
  p1: THREE.Vector3,
  t1: THREE.Vector3,
  u0: number,
  u1: number,
  opts: {
    tag: string;
    mode: 'bridge' | 'bore' | 'bore_gallery';
    bridgeStyle?: BridgeStyle;
    deckHalfWidth: number;
    apexExtend: number;
    /** Optional lateral shift of the hairpin apex in world XZ (e.g. pushing deep into cliff massif). */
    apexShift?: THREE.Vector3;
    fromSide: -1 | 1;
    toSide: -1 | 1;
    midVerticalOffset?: number;
  }
): { apex: THREE.Vector3 } {
  const mid = new THREE.Vector3().addVectors(p0, p1).multiplyScalar(0.5);
  const chordDir = new THREE.Vector3(p1.x - p0.x, 0, p1.z - p0.z);
  const halfChord = Math.max(18, chordDir.length() * 0.5);

  const avgDir = new THREE.Vector3(t0.x - t1.x, 0, t0.z - t1.z);
  if (avgDir.lengthSq() < 1e-4) avgDir.copy(t0);
  avgDir.y = 0;
  avgDir.normalize();

  // Strictly orthogonalize apex tangent against avgDir so staggered-u hairpins (e.g. Corkscrew Mine)
  // form a clean wide 180-deg spiral turn instead of a pinched self-crossing loop!
  const perp = chordDir.clone().addScaledVector(avgDir, -chordDir.dot(avgDir));
  if (perp.lengthSq() < 1e-4) perp.set(-avgDir.z, 0, avgDir.x);
  else perp.normalize();

  const apex = mid.clone().addScaledVector(avgDir, Math.max(halfChord * 0.98, opts.apexExtend));
  if (opts.apexShift) apex.add(opts.apexShift);
  apex.y = (p0.y + p1.y) * 0.5;

  const leg1Dist = Math.hypot(apex.x - p0.x, apex.z - p0.z);
  const leg2Dist = Math.hypot(p1.x - apex.x, p1.z - apex.z);
  // Cubic Bezier circle factor (~0.5523 * pi/2 => ~0.78 * chord) gives silky constant-radius hairpin turning!
  const h1 = leg1Dist * 0.78;
  const h2 = leg2Dist * 0.78;

  const m0 = new THREE.Vector3(t0.x * h1, 0, t0.z * h1);
  const mApexIn = new THREE.Vector3(perp.x * h1, 0, perp.z * h1);
  const mApexOut = new THREE.Vector3(perp.x * h2, 0, perp.z * h2);
  const m1 = new THREE.Vector3(t1.x * h2, 0, t1.z * h2);

  const totalArc = (leg1Dist + leg2Dist) * 1.18;
  const steps = Math.max(64, Math.round(totalArc));
  const isBridge = opts.mode === 'bridge';
  const brStyle: BridgeStyle = opts.bridgeStyle ?? 'rope_suspension';
  const bound: BoundaryType = isBridge
    ? brStyle === 'rope_suspension'
      ? 'railing'
      : 'drop'
    : 'wall';

  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    let pos: THREE.Vector3;
    if (u <= 0.5) {
      pos = evalHermite(p0, m0, apex, mApexIn, u * 2);
    } else {
      pos = evalHermite(apex, mApexOut, p1, m1, (u - 0.5) * 2);
    }
    const smoothY = lerp(p0.y, p1.y, u);
    const vertCurve = isBridge
      ? bridgeVerticalCurve(brStyle, opts.midVerticalOffset ?? (brStyle === 'rope_suspension' ? -1.4 : 2.1), u)
      : 0;
    pos.y = smoothY + vertCurve;

    pts.push({
      pos,
      halfWidth: opts.deckHalfWidth,
      wallSide: 0,
      leftBound: bound,
      rightBound: bound,
      tier: pos.y > 115 ? 1 : 0,
      canyonU: lerp(u0, u1, u),
      canyonSide: 0,
      travelDir: u < 0.5 ? 1 : -1,
      segTag: opts.tag,
      bridgeTag: isBridge
        ? {
            tag: opts.tag,
            style: brStyle,
            role: 'mandatory_crossing',
            fromSide: opts.fromSide,
            toSide: opts.toSide,
            deckHalfWidth: opts.deckHalfWidth,
            midVerticalOffset: opts.midVerticalOffset ?? (brStyle === 'rope_suspension' ? -1.4 : 2.1),
            u,
          }
        : undefined,
      roofTag: opts.mode === 'bridge' ? undefined : { tag: opts.tag, style: opts.mode },
    });
  }

  return { apex };
}

/** Minimum landing half-width on big gap jumps (gorge_gap / tier_drop): 1.5x the previous 6.4m minimum (19.2m wide). */
const MIN_BIG_GAP_LANDING_HALF_WIDTH = 9.6;
/** Minimum landing half-width on step-up jumps: >= 1.5x the previous 5.8m minimum (17.6m wide). */
const MIN_STEPUP_LANDING_HALF_WIDTH = 8.8;

/**
 * Per-seed size of a big circuit jump: how much of the min-speed ballistic range the open gap spans and how tall
 * the kicker is. The gap stays under that range, so every roll clears at the jump's stated `minClearSpeed`.
 */
function rollJumpSize(
  variety: SeededRandom,
  kind: 'tier_drop' | 'gorge_gap',
  kickerHeight: number
): { kickerHeight: number; gapFraction: number } {
  return {
    kickerHeight: Math.round(kickerHeight * variety.range(0.9, 1.12) * 100) / 100,
    gapFraction: kind === 'tier_drop' ? variety.range(0.64, 0.8) : variety.range(0.7, 0.82),
  };
}

/**
 * Appends a multi-level Jump Crossing (gorge_gap, tier_drop, or step_up).
 * The spline traces the nominal flight path from takeoff lip to landing catch ramp.
 * When `forgivingGaps` is true, a bailout bridge/bypass deck is added along this span;
 * when false (default), the middle of the span is pure open chasm air!
 */
function appendJumpCrossingSegment(
  pts: RawPoint[],
  p0: THREE.Vector3,
  t0: THREE.Vector3,
  p1: THREE.Vector3,
  t1: THREE.Vector3,
  u0: number,
  u1: number,
  opts: {
    tag: string;
    kind: JumpCrossingKind;
    kickerHeight: number;
    kickerLength: number;
    minClearSpeed: number;
    landingHalfWidth: number;
    /** Optional exit half-width at the cliff end of a gorge_gap catch arch for a seamless merge onto the shelf. */
    catchExitHalfWidth?: number;
    label: string;
    forgivingGaps: boolean;
    fromSide: -1 | 1;
    toSide: -1 | 1;
    /** Optional unit 2D direction of the receiving lower runway so tier-drops align directly down the landing shelf. */
    landRunwayDir?: THREE.Vector3;
    /** Share of the min-speed ballistic range the open gap spans (tier_drop / gorge_gap); below 1 keeps it clearable. */
    gapFraction?: number;
  }
): void {
  const minLandingHW =
    opts.kind === 'step_up' ? MIN_STEPUP_LANDING_HALF_WIDTH : MIN_BIG_GAP_LANDING_HALF_WIDTH;
  const landingHW = Math.max(opts.landingHalfWidth, minLandingHW);
  const catchExitHW = opts.catchExitHalfWidth ?? Math.min(landingHW, 7.8);
  const horizDist = Math.hypot(p1.x - p0.x, p1.z - p0.z);
  const handle = Math.max(14, horizDist * 0.42);
  const m0 = new THREE.Vector3(t0.x * handle, 0, t0.z * handle);
  const m1 = new THREE.Vector3(t1.x * handle, 0, t1.z * handle);
  const steps = Math.max(24, Math.round(horizDist * 1.1));

  // Chasm jumps (gorge_gap) and multi-tier drops (tier_drop) use cantilevered stone arch promontories on both cliffs
  // so the rider curves away from the upper cliff wall onto a dead-straight launch pad aimed straight at the landing,
  // flying over open air with zero mid-air spline curvature and zero cliff intrusion!
  const useBrokenArchStubs =
    opts.kind === 'tier_drop' || (opts.kind === 'gorge_gap' && horizDist > 58);

  if (useBrokenArchStubs) {
    const tDir: 1 | -1 = u1 >= u0 ? 1 : -1;
    const approachHW = opts.kind === 'tier_drop' ? 5.4 : 4.4;

    if (opts.kind === 'tier_drop') {
      // Ballistically aligned Tier-Drop:
      // 1) Cantilevered sandstone launch promontory sweeps out from the upper cliff to sit directly in line with
      //    the receiving lower shelf runway (landDir), ending in a dead-straight launch pad carrying the kicker.
      // 2) Open-air jump flies dead-straight along landDir directly down the lower shelf, so both min-speed and
      //    full-throttle jumps land squarely on the lower shelf without ever overshooting into the river or clipping cliffs!
      const landDir = (opts.landRunwayDir ?? t1).clone().setY(0).normalize();
      const approxApproach = clamp(horizDist * 0.42, 26, 48);
      const yAtTakeoff = p0.y - Math.min(Math.max(0, p0.y - p1.y) * 0.08, approxApproach * 0.08);
      const dropH = Math.max(10, yAtTakeoff + opts.kickerHeight - p1.y);
      const vMin = opts.minClearSpeed;
      const kickerSlope = Math.max(0.25, (opts.kickerHeight * 1.6) / Math.max(1, opts.kickerLength));
      const vyMin = vMin * kickerSlope + 0.8;
      const tFlightMin = (vyMin + Math.sqrt(vyMin * vyMin + 2 * 23.5 * dropH)) / 23.5;
      const minRange = vMin * tFlightMin;
      const gapLen = clamp(minRange * (opts.gapFraction ?? 0.7), 32, Math.min(50, horizDist * 0.52));

      const pCatch = p1.clone();
      const yAtLand = p1.y;
      const pTake = new THREE.Vector3(
        pCatch.x - landDir.x * gapLen,
        yAtTakeoff,
        pCatch.z - landDir.z * gapLen
      );
      const padLen = opts.kickerLength + 2.5;
      const pPadStart = new THREE.Vector3(
        pTake.x - landDir.x * padLen,
        yAtTakeoff,
        pTake.z - landDir.z * padLen
      );

      const curveALen = Math.max(10, Math.hypot(pPadStart.x - p0.x, pPadStart.z - p0.z));
      const hA = curveALen * 0.36;
      const mA0 = new THREE.Vector3(t0.x * hA, 0, t0.z * hA);
      const mA1 = new THREE.Vector3(landDir.x * hA, 0, landDir.z * hA);

      const totalRun = curveALen + padLen + gapLen;
      const uPadStart = lerp(u0, u1, curveALen / Math.max(1, totalRun));
      const uTake = lerp(u0, u1, (curveALen + padLen) / Math.max(1, totalRun));

      // Stage 1a: Sweeping cantilevered sandstone approach spur off the high shelf
      const stepsA = Math.max(16, Math.round(curveALen * 1.15));
      const stepsPad = Math.max(10, Math.round(padLen * 1.15));
      const totalApproachSteps = stepsA + stepsPad;
      for (let i = 1; i <= stepsA; i++) {
        const f = i / stepsA;
        const pos = evalHermite(p0, mA0, pPadStart, mA1, f);
        pos.y = lerp(p0.y, yAtTakeoff, smoothstep(0, 1, f));
        pts.push({
          pos,
          halfWidth: approachHW,
          wallSide: 0,
          leftBound: 'drop',
          rightBound: 'drop',
          tier: 1,
          canyonU: lerp(u0, uPadStart, f),
          canyonSide: 0,
          travelDir: tDir,
          segTag: opts.tag,
          bridgeTag: {
            tag: `${opts.tag}_approach`,
            style: 'rock_arch',
            role: 'mandatory_crossing',
            fromSide: opts.fromSide,
            toSide: opts.toSide,
            deckHalfWidth: approachHW,
            midVerticalOffset: 0.35,
            u: i / totalApproachSteps,
          },
        });
      }

      // Stage 1b: Dead-straight launch pad carrying the dirt kicker aimed straight down the lower shelf!
      for (let i = 1; i <= stepsPad; i++) {
        const f = i / stepsPad;
        const pos = new THREE.Vector3(
          lerp(pPadStart.x, pTake.x, f),
          yAtTakeoff,
          lerp(pPadStart.z, pTake.z, f)
        );
        pts.push({
          pos,
          halfWidth: approachHW,
          wallSide: 0,
          leftBound: 'drop',
          rightBound: 'drop',
          tier: 1,
          canyonU: lerp(uPadStart, uTake, f),
          canyonSide: 0,
          travelDir: tDir,
          segTag: opts.tag,
          bridgeTag: {
            tag: `${opts.tag}_approach`,
            style: 'rock_arch',
            role: 'mandatory_crossing',
            fromSide: opts.fromSide,
            toSide: opts.toSide,
            deckHalfWidth: approachHW,
            midVerticalOffset: 0.35,
            u: (stepsA + i) / totalApproachSteps,
          },
        });
      }

      // Stage 2: Straight-line open-air drop straight onto the receiving lower shelf (0.0 deg curvature!)
      const stepsGap = Math.max(28, Math.round(gapLen * 1.15));
      for (let i = 1; i <= stepsGap; i++) {
        const ug = i / stepsGap;
        const pos = new THREE.Vector3(
          lerp(pTake.x, pCatch.x, ug),
          lerp(yAtTakeoff, yAtLand, ug) + (opts.forgivingGaps ? -Math.sin(Math.PI * ug) * 1.1 : 0),
          lerp(pTake.z, pCatch.z, ug)
        );
        const bailoutBridge = opts.forgivingGaps
          ? {
              tag: `${opts.tag}_bailout`,
              style: 'rope_suspension' as BridgeStyle,
              role: 'mandatory_crossing' as BridgeDef['role'],
              fromSide: opts.fromSide,
              toSide: opts.toSide,
              deckHalfWidth: 3.1,
              midVerticalOffset: -1.1,
              u: ug,
            }
          : undefined;
        pts.push({
          pos,
          halfWidth: lerp(approachHW, landingHW, smoothstep(0.55, 0.95, ug)),
          wallSide: 0,
          leftBound: bailoutBridge ? 'railing' : 'drop',
          rightBound: bailoutBridge ? 'railing' : 'drop',
          tier: pos.y > 115 ? 1 : 0,
          canyonU: lerp(uTake, u1, ug),
          canyonSide: 0,
          travelDir: tDir,
          segTag: opts.tag,
          bridgeTag: bailoutBridge,
          jumpTag: {
            tag: opts.tag,
            kind: opts.kind,
            yTakeoff: yAtTakeoff,
            yLand: yAtLand,
            minClearSpeed: opts.minClearSpeed,
            kickerHeight: opts.kickerHeight,
            kickerLength: opts.kickerLength,
            landingHalfWidth: landingHW,
            label: opts.label,
            u: ug,
          },
        });
      }
      return;
    }

    // Ballistically size gorge_gap to ~76% of min-speed range so the chasm feels massive yet comfortably clearable,
    // and solve (uGapStart, uGapEnd) directly against 2D Hermite distance so curved chords never overshoot the target gap.
    const yApproxTake = lerp(p0.y, p1.y, 0.14);
    const yApproxLand = lerp(p0.y, p1.y, 0.86);
    const dropH = Math.max(2, yApproxTake + opts.kickerHeight - yApproxLand);
    const kickerSlope = (opts.kickerHeight * 1.6) / Math.max(1, opts.kickerLength);
    const launchTan = Math.max(0.36, kickerSlope);
    const vyMin = opts.minClearSpeed * launchTan + 0.8;
    const tFlightMin = (vyMin + Math.sqrt(vyMin * vyMin + 2 * 23.5 * dropH)) / 23.5;
    const minRange = opts.minClearSpeed * tFlightMin;
    const targetGap = clamp(minRange * (opts.gapFraction ?? 0.76), 34, 50);

    let loU = 0.06;
    let hiU = 0.36;
    for (let iter = 0; iter < 12; iter++) {
      const midU = (loU + hiU) * 0.5;
      const a = evalHermite(p0, m0, p1, m1, 0.5 - midU);
      const b = evalHermite(p0, m0, p1, m1, 0.5 + midU);
      if (Math.hypot(b.x - a.x, b.z - a.z) < targetGap) loU = midU;
      else hiU = midU;
    }
    const halfU = (loU + hiU) * 0.5;
    const uGapStart = clamp(0.5 - halfU, 0.14, 0.44);
    const uGapEnd = clamp(0.5 + halfU, 0.56, 0.86);

    const pTake = evalHermite(p0, m0, p1, m1, uGapStart);
    const pCatch = evalHermite(p0, m0, p1, m1, uGapEnd);
    const jumpDx = pCatch.x - pTake.x;
    const jumpDz = pCatch.z - pTake.z;
    const gapLen = Math.max(12, Math.hypot(jumpDx, jumpDz));
    const jumpDir = new THREE.Vector3(jumpDx / gapLen, 0, jumpDz / gapLen);

    const approachChord = Math.max(8, Math.hypot(pTake.x - p0.x, pTake.z - p0.z));
    const catchChord = Math.max(8, Math.hypot(p1.x - pCatch.x, p1.z - pCatch.z));

    const yAtTakeoff = lerp(p0.y, p1.y, uGapStart * 0.45);
    const yAtLand = lerp(p0.y, p1.y, 1 - (1 - uGapEnd) * 0.45);

    pTake.y = yAtTakeoff;
    pCatch.y = yAtLand;

    const padLen = Math.min(opts.kickerLength + 2.0, approachChord * 0.52);
    const pPadStart = new THREE.Vector3(
      pTake.x - jumpDir.x * padLen,
      yAtTakeoff,
      pTake.z - jumpDir.z * padLen
    );
    const curveALen = Math.max(4, Math.hypot(pPadStart.x - p0.x, pPadStart.z - p0.z));
    const hA = curveALen * 0.46;
    const mA0 = new THREE.Vector3(t0.x * hA, 0, t0.z * hA);
    const mA1 = new THREE.Vector3(jumpDir.x * hA, 0, jumpDir.z * hA);

    const apronLen = Math.min(14.0, catchChord * 0.52);
    const pCatchEnd = new THREE.Vector3(
      pCatch.x + jumpDir.x * apronLen,
      lerp(yAtLand, p1.y, apronLen / Math.max(1, catchChord)),
      pCatch.z + jumpDir.z * apronLen
    );
    const curveCLen = Math.max(4, Math.hypot(p1.x - pCatchEnd.x, p1.z - pCatchEnd.z));
    const hC = curveCLen * 0.46;
    const mC0 = new THREE.Vector3(jumpDir.x * hC, 0, jumpDir.z * hC);
    const mC1 = new THREE.Vector3(t1.x * hC, 0, t1.z * hC);

    const uTake = lerp(u0, u1, uGapStart);
    const uCatch = lerp(u0, u1, uGapEnd);
    const uPadStart = lerp(u0, uTake, curveALen / Math.max(1, curveALen + padLen));
    const uCatchEnd = lerp(uCatch, u1, apronLen / Math.max(1, apronLen + curveCLen));

    // Stage 1a: Curved cantilevered sandstone approach spur peeling cleanly off the cliff wall
    const stepsA = Math.max(10, Math.round(curveALen * 1.15));
    const stepsPad = Math.max(8, Math.round(padLen * 1.15));
    const totalApproachSteps = stepsA + stepsPad;
    for (let i = 1; i <= stepsA; i++) {
      const f = i / stepsA;
      const pos = evalHermite(p0, mA0, pPadStart, mA1, f);
      pos.y = lerp(p0.y, yAtTakeoff, smoothstep(0, 1, f));
      const ua = i / totalApproachSteps;
      pts.push({
        pos,
        halfWidth: approachHW,
        wallSide: 0,
        leftBound: 'drop',
        rightBound: 'drop',
        tier: pos.y > 115 ? 1 : 0,
        canyonU: lerp(u0, uPadStart, f),
        canyonSide: 0,
        travelDir: tDir,
        segTag: opts.tag,
        bridgeTag: {
          tag: `${opts.tag}_approach`,
          style: 'rock_arch',
          role: 'mandatory_crossing',
          fromSide: opts.fromSide,
          toSide: opts.toSide,
          deckHalfWidth: approachHW,
          midVerticalOffset: 0.4,
          u: ua,
        },
      });
    }

    // Stage 1b: Dead-straight launch pad carrying the dirt kicker aimed 0.0 deg at the landing catch deck!
    for (let i = 1; i <= stepsPad; i++) {
      const f = i / stepsPad;
      const pos = new THREE.Vector3(
        lerp(pPadStart.x, pTake.x, f),
        yAtTakeoff,
        lerp(pPadStart.z, pTake.z, f)
      );
      const ua = (stepsA + i) / totalApproachSteps;
      pts.push({
        pos,
        halfWidth: approachHW,
        wallSide: 0,
        leftBound: 'drop',
        rightBound: 'drop',
        tier: pos.y > 115 ? 1 : 0,
        canyonU: lerp(uPadStart, uTake, f),
        canyonSide: 0,
        travelDir: tDir,
        segTag: opts.tag,
        bridgeTag: {
          tag: `${opts.tag}_approach`,
          style: 'rock_arch',
          role: 'mandatory_crossing',
          fromSide: opts.fromSide,
          toSide: opts.toSide,
          deckHalfWidth: approachHW,
          midVerticalOffset: 0.4,
          u: ua,
        },
      });
    }

    // Stage 2: Pure straight-line open-air jump flight (0.0 deg curvature from takeoff lip to landing lip!)
    const stepsGap = Math.max(24, Math.round(gapLen * 1.15));
    for (let i = 1; i <= stepsGap; i++) {
      const ug = i / stepsGap;
      const pos = new THREE.Vector3(
        lerp(pTake.x, pCatch.x, ug),
        lerp(yAtTakeoff, yAtLand, ug) + (opts.forgivingGaps ? -Math.sin(Math.PI * ug) * 1.1 : 0),
        lerp(pTake.z, pCatch.z, ug)
      );
      const bailoutBridge = opts.forgivingGaps
        ? {
            tag: `${opts.tag}_bailout`,
            style: 'rope_suspension' as BridgeStyle,
            role: 'mandatory_crossing' as BridgeDef['role'],
            fromSide: opts.fromSide,
            toSide: opts.toSide,
            deckHalfWidth: 3.1,
            midVerticalOffset: -1.1,
            u: ug,
          }
        : undefined;
      pts.push({
        pos,
        halfWidth: lerp(approachHW, landingHW, smoothstep(0.55, 0.95, ug)),
        wallSide: 0,
        leftBound: bailoutBridge ? 'railing' : 'drop',
        rightBound: bailoutBridge ? 'railing' : 'drop',
        tier: pos.y > 115 ? 1 : 0,
        canyonU: lerp(uTake, uCatch, ug),
        canyonSide: 0,
        travelDir: tDir,
        segTag: opts.tag,
        bridgeTag: bailoutBridge,
        jumpTag: {
          tag: opts.tag,
          kind: opts.kind,
          yTakeoff: yAtTakeoff,
          yLand: yAtLand,
          minClearSpeed: opts.minClearSpeed,
          kickerHeight: opts.kickerHeight,
          kickerLength: opts.kickerLength,
          landingHalfWidth: landingHW,
          label: opts.label,
          u: ug,
        },
      });
    }

    // Stage 3a: Straight touchdown apron aligned with flight direction so fast/long landings stay rock-steady
    const stepsApron = Math.max(6, Math.round(apronLen * 1.15));
    const stepsC = Math.max(10, Math.round(curveCLen * 1.15));
    const totalCatchSteps = stepsApron + stepsC;
    for (let i = 1; i <= stepsApron; i++) {
      const f = i / stepsApron;
      const pos = new THREE.Vector3(
        lerp(pCatch.x, pCatchEnd.x, f),
        lerp(yAtLand, pCatchEnd.y, f),
        lerp(pCatch.z, pCatchEnd.z, f)
      );
      const uc = i / totalCatchSteps;
      pts.push({
        pos,
        halfWidth: landingHW,
        wallSide: 0,
        leftBound: 'drop',
        rightBound: 'drop',
        tier: pos.y > 115 ? 1 : 0,
        canyonU: lerp(uCatch, uCatchEnd, f),
        canyonSide: 0,
        travelDir: tDir,
        segTag: opts.tag,
        bridgeTag: {
          tag: `${opts.tag}_catch`,
          style: 'rock_arch',
          role: 'mandatory_crossing',
          fromSide: opts.fromSide,
          toSide: opts.toSide,
          deckHalfWidth: landingHW,
          midVerticalOffset: 0.4,
          u: uc,
        },
      });
    }

    // Stage 3b: Smooth C1 Hermite merge back onto the receiving canyon shelf (holds full landing width, then tapers cleanly)
    for (let i = 1; i <= stepsC; i++) {
      const f = i / stepsC;
      const pos = evalHermite(pCatchEnd, mC0, p1, mC1, f);
      pos.y = lerp(pCatchEnd.y, p1.y, smoothstep(0, 1, f));
      const uc = (stepsApron + i) / totalCatchSteps;
      const catchHW = lerp(landingHW, catchExitHW, smoothstep(0.35, 1.0, f));
      pts.push({
        pos,
        halfWidth: catchHW,
        wallSide: 0,
        leftBound: 'drop',
        rightBound: 'drop',
        tier: pos.y > 115 ? 1 : 0,
        canyonU: lerp(uCatchEnd, u1, f),
        canyonSide: 0,
        travelDir: tDir,
        segTag: opts.tag,
        bridgeTag: {
          tag: `${opts.tag}_catch`,
          style: 'rock_arch',
          role: 'mandatory_crossing',
          fromSide: opts.fromSide,
          toSide: opts.toSide,
          deckHalfWidth: landingHW,
          midVerticalOffset: 0.4,
          u: uc,
        },
      });
    }
    return;
  }

  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const pos = evalHermite(p0, m0, p1, m1, u);
    const chordY = lerp(p0.y, p1.y, u);
    const archLift = opts.forgivingGaps ? -Math.sin(Math.PI * u) * (opts.kind === 'step_up' ? 0.0 : 1.1) : 0;
    pos.y = chordY + archLift;

    const stubBridge = opts.forgivingGaps
      ? {
          tag: `${opts.tag}_bailout`,
          style: 'rope_suspension' as BridgeStyle,
          role: 'mandatory_crossing' as BridgeDef['role'],
          fromSide: opts.fromSide,
          toSide: opts.toSide,
          deckHalfWidth: 3.1,
          midVerticalOffset: opts.kind === 'step_up' ? 0 : -1.1,
          u,
        }
      : undefined;

    pts.push({
      pos,
      halfWidth: lerp(4.4, landingHW, smoothstep(0.55, 0.95, u)),
      wallSide: 0,
      leftBound: stubBridge ? 'railing' : 'drop',
      rightBound: stubBridge ? 'railing' : 'drop',
      tier: pos.y > 115 ? 1 : 0,
      canyonU: lerp(u0, u1, u),
      canyonSide: 0,
      travelDir: u1 >= u0 ? 1 : -1,
      segTag: opts.tag,
      bridgeTag: stubBridge,
      jumpTag: {
        tag: opts.tag,
        kind: opts.kind,
        yTakeoff: p0.y,
        yLand: p1.y,
        minClearSpeed: opts.minClearSpeed,
        kickerHeight: opts.kickerHeight,
        kickerLength: opts.kickerLength,
        landingHalfWidth: landingHW,
        label: opts.label,
        u,
      },
    });
  }
}

/**
 * Resamples a closed raw loop into exact 1.0m 2D-arc-length PathSamples with cyclic Catmull-Rom derivatives,
 * extracting bridges, jump crossings, bore tunnels, portals, and reverse-mapping wall shelf trackS/dir!
 */
function finalizeClosedLoop(
  rawPts: RawPoint[],
  spine: CorridorSpine | null,
  dualWallRows: DualWallRowSample[],
  canyonLength: number,
  isRingCanyon: boolean,
  hasUpperTiers: boolean,
  archetype: CircuitArchetype,
  rng: SeededRandom,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  monoliths: CircuitMonolithDef[],
  mesaCenter?: THREE.Vector3,
  mesaCapY?: number,
  altBuilder?: (mainSamples: PathSample[], totalLength: number) => {
    altSamples: PathSample[];
    forkZone: ForkZoneDef;
    forkBridge: BridgeDef | null;
    altExtraBridges?: BridgeDef[];
    altRoofs: { sStart: number; sEnd: number; style: RoofStyle }[];
    altKickers: KickerDef[];
    altEncounters: EncounterDef[];
    altPortals: PortalCutoutDef[];
  }
): CircuitBuildResult {
  // Compute cumulative 2D horizontal arc length around the closed loop
  const nRaw = rawPts.length;
  const cumLen = new Float64Array(nRaw + 1);
  for (let i = 0; i < nRaw; i++) {
    const a = rawPts[i].pos;
    const b = rawPts[(i + 1) % nRaw].pos;
    cumLen[i + 1] = cumLen[i] + Math.max(0.05, Math.hypot(b.x - a.x, b.z - a.z));
  }
  const rawTotal = cumLen[nRaw];
  const totalLength = Math.max(900, Math.round(rawTotal));
  const scale = rawTotal / totalLength;

  // Resample at exact 1.0m intervals around the closed loop
  const resampled: RawPoint[] = new Array(totalLength);
  let rIdx = 0;
  for (let s = 0; s < totalLength; s++) {
    const target = s * scale;
    while (rIdx < nRaw - 1 && cumLen[rIdx + 1] < target) rIdx++;
    const segLen = Math.max(1e-5, cumLen[rIdx + 1] - cumLen[rIdx]);
    const t = clamp((target - cumLen[rIdx]) / segLen, 0, 1);
    const a = rawPts[rIdx];
    const b = rawPts[(rIdx + 1) % nRaw];
    const pick = t < 0.5 ? a : b;
    resampled[s] = {
      ...pick,
      pos: new THREE.Vector3().lerpVectors(a.pos, b.pos, t),
      halfWidth: lerp(a.halfWidth, b.halfWidth, t),
      canyonU: isRingCanyon
        ? a.canyonU + ((((b.canyonU - a.canyonU) % canyonLength) + canyonLength * 1.5) % canyonLength - canyonLength * 0.5) * t
        : lerp(a.canyonU, b.canyonU, t),
      bridgeTag: pick.bridgeTag ? { ...pick.bridgeTag } : undefined,
      jumpTag: pick.jumpTag ? { ...pick.jumpTag } : undefined,
      roofTag: pick.roofTag ? { ...pick.roofTag } : undefined,
    };
  }

  // Light elevation & XZ smoothing pass across connector seams (preserves shelf exactness while eliminating kinks!)
  const smoothPos = resampled.map((r) => r.pos.clone());
  for (let pass = 0; pass < 3; pass++) {
    const prev = smoothPos.map((p) => p.clone());
    for (let i = 0; i < totalLength; i++) {
      // Only smooth around transitions or connector spans (bridges/tunnels/hairpins)
      const prevTag = resampled[(i - 2 + totalLength) % totalLength].segTag;
      const nextTag = resampled[(i + 2) % totalLength].segTag;
      const cur = resampled[i];
      const onConnector = cur.wallSide === 0 || prevTag !== nextTag;
      if (!onConnector) continue;
      const pM2 = prev[(i - 2 + totalLength) % totalLength];
      const pM1 = prev[(i - 1 + totalLength) % totalLength];
      const p0 = prev[i];
      const pP1 = prev[(i + 1) % totalLength];
      const pP2 = prev[(i + 2) % totalLength];
      const nearJump =
        Boolean(cur.jumpTag) ||
        Boolean(resampled[(i + 2) % totalLength].jumpTag) ||
        Boolean(resampled[(i - 2 + totalLength) % totalLength].jumpTag);
      smoothPos[i].set(
        (pM2.x + 2 * pM1.x + 4 * p0.x + 2 * pP1.x + pP2.x) / 10,
        nearJump ? p0.y : (pM2.y + 2 * pM1.y + 4 * p0.y + 2 * pP1.y + pP2.y) / 10,
        (pM2.z + 2 * pM1.z + 4 * p0.z + 2 * pP1.z + pP2.z) / 10
      );
    }
  }
  for (let i = 0; i < totalLength; i++) {
    resampled[i].pos.copy(smoothPos[i]);
  }

  // Extract contiguous bridges, jump crossings, and bore/gallery roofs
  const bridges: BridgeDef[] = [];
  const jumpCrossings: JumpCrossingDef[] = [];
  const roofSpans: { sStart: number; sEnd: number; style: RoofStyle; tag: string }[] = [];

  const extractSpans = <T>(
    getTag: (rp: RawPoint) => { tag: string; data: T } | null,
    onSpan: (sStart: number, sEnd: number, tag: string, first: T, last: T) => void
  ) => {
    let i = 0;
    while (i < totalLength) {
      const cur = getTag(resampled[i]);
      if (!cur) {
        i++;
        continue;
      }
      const start = i;
      let lastData = cur.data;
      while (i + 1 < totalLength) {
        const nxt = getTag(resampled[i + 1]);
        if (!nxt || nxt.tag !== cur.tag) break;
        i++;
        lastData = nxt.data;
      }
      if (i - start >= 6) {
        onSpan(start, i, cur.tag, cur.data, lastData);
      }
      i++;
    }
  };

  extractSpans(
    (rp) => (rp.bridgeTag ? { tag: rp.bridgeTag.tag, data: rp.bridgeTag } : null),
    (sStart, sEnd, _tag, first) => {
      bridges.push({
        id: bridges.length,
        branch: 'main',
        style: first.style,
        role: first.role,
        sStart,
        sEnd,
        fromSide: first.fromSide,
        toSide: first.toSide,
        deckHalfWidth: first.deckHalfWidth,
        midVerticalOffset: first.midVerticalOffset,
      });
    }
  );

  extractSpans(
    (rp) => (rp.jumpTag ? { tag: rp.jumpTag.tag, data: rp.jumpTag } : null),
    (sStart, sEnd, _tag, first) => {
      jumpCrossings.push({
        id: jumpCrossings.length,
        branch: 'main',
        kind: first.kind,
        sTakeoff: sStart,
        sLand: sEnd,
        yTakeoff: first.yTakeoff,
        yLand: first.yLand,
        minClearSpeed: first.minClearSpeed,
        kickerHeight: first.kickerHeight,
        kickerLength: first.kickerLength,
        landingHalfWidth: first.landingHalfWidth,
        hasBailout: forgivingGaps,
        label: first.label,
      });
    }
  );

  extractSpans(
    (rp) => (rp.roofTag ? { tag: rp.roofTag.tag, data: rp.roofTag } : null),
    (sStart, sEnd, tag, first) => {
      roofSpans.push({ sStart, sEnd, style: first.style, tag });
    }
  );

  // Build cyclic PathSample array (length = totalLength + 1, with [totalLength] === [0])
  const posArr = resampled.map((r) => r.pos);
  const samples: PathSample[] = [];
  for (let i = 0; i <= totalLength; i++) {
    const idx = i % totalLength;
    const rp = resampled[idx];
    const pPrev = posArr[(idx - 3 + totalLength) % totalLength];
    const pNext = posArr[(idx + 3) % totalLength];
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const tangent2D = new THREE.Vector3(tx / tLen, 0, tz / tLen);
    const right2D = new THREE.Vector3(-tangent2D.z, 0, tangent2D.x);

    const p1Prev = posArr[(idx - 1 + totalLength) % totalLength];
    const p1Next = posArr[(idx + 1) % totalLength];
    // Resampled by 3D distance, so slopes run a little short of a metre of ground per unit s (see PathSample.arcScale)
    const arcScale = Math.max(0.45, Math.hypot(p1Next.x - p1Prev.x, p1Next.z - p1Prev.z) * 0.5);
    const slopeTan = ((p1Next.y - p1Prev.y) * 0.5) / arcScale;
    const curvature = cyclicCurvature(posArr, idx);

    const uClamped = isRingCanyon
      ? ((rp.canyonU % canyonLength) + canyonLength) % canyonLength
      : clamp(rp.canyonU, 0, canyonLength);
    const dwRow = dualWallRows[Math.min(dualWallRows.length - 1, Math.round(uClamped))];

    const activeBridge = bridges.find((br) => idx >= br.sStart && idx <= br.sEnd) ?? null;
    const bridgeU = activeBridge
      ? clamp((idx - activeBridge.sStart) / Math.max(1, activeBridge.sEnd - activeBridge.sStart), 0, 1)
      : 0;

    samples.push({
      s: i,
      trailPos: rp.pos.clone(),
      tangent2D,
      right2D,
      riverCenter: dwRow.riverCenter.clone(),
      riverRight2D: dwRow.riverRight2D.clone(),
      riverY: dwRow.riverY,
      riverHalfWidth: dwRow.riverHalfWidth,
      ledgeY: rp.pos.y,
      halfWidth: rp.halfWidth,
      slopeTan,
      curvature,
      wallSide: rp.wallSide,
      leftBound: rp.leftBound,
      rightBound: rp.rightBound,
      onBridge: activeBridge,
      bridgeU,
      canyonU: uClamped,
      canyonSide: rp.canyonSide,
      tier: rp.tier,
      travelDir: rp.travelDir,
      arcScale,
    });
  }

  // Reverse-map wall shelf rows -> trackS & dir so CanyonTerrainKernel renders exact ruts/banks/surfaces/darkening!
  for (let s = 0; s < totalLength; s++) {
    const rp = resampled[s];
    if (rp.canyonSide === 0) continue;
    const uIdx = isRingCanyon
      ? Math.round(((rp.canyonU % canyonLength) + canyonLength) % canyonLength) % dualWallRows.length
      : clamp(Math.round(rp.canyonU), 0, dualWallRows.length - 1);
    const dw = dualWallRows[uIdx];
    if (rp.tier === 0 && rp.canyonSide < 0) {
      dw.leftTrackS = s;
      dw.leftDir = rp.travelDir;
      dw.leftHalfWidth = rp.halfWidth;
    } else if (rp.tier === 0 && rp.canyonSide > 0) {
      dw.rightTrackS = s;
      dw.rightDir = rp.travelDir;
      dw.rightHalfWidth = rp.halfWidth;
    } else if (rp.tier === 1 && rp.canyonSide < 0) {
      dw.leftHighTrackS = s;
      dw.leftHighDir = rp.travelDir;
      dw.leftHighHalfWidth = rp.halfWidth;
    } else if (rp.tier === 1 && rp.canyonSide > 0) {
      dw.rightHighTrackS = s;
      dw.rightHighDir = rp.travelDir;
      dw.rightHighHalfWidth = rp.halfWidth;
    }
  }
  // Fill 1-2m gaps along shelf trackS tables from nearest neighbour so terrain rows never drop track lookup
  for (let u = 1; u < dualWallRows.length - 1; u++) {
    const dw = dualWallRows[u];
    const prev = dualWallRows[u - 1];
    if (dw.leftShelfWeight > 0.5 && (dw.leftTrackS ?? -1) < 0 && (prev.leftTrackS ?? -1) >= 0) {
      dw.leftTrackS = prev.leftTrackS;
      dw.leftDir = prev.leftDir;
    }
    if (dw.rightShelfWeight > 0.5 && (dw.rightTrackS ?? -1) < 0 && (prev.rightTrackS ?? -1) >= 0) {
      dw.rightTrackS = prev.rightTrackS;
      dw.rightDir = prev.rightDir;
    }
    if ((dw.leftHighShelfWeight ?? 0) > 0.5 && (dw.leftHighTrackS ?? -1) < 0 && (prev.leftHighTrackS ?? -1) >= 0) {
      dw.leftHighTrackS = prev.leftHighTrackS;
      dw.leftHighDir = prev.leftHighDir;
    }
    if ((dw.rightHighShelfWeight ?? 0) > 0.5 && (dw.rightHighTrackS ?? -1) < 0 && (prev.rightHighTrackS ?? -1) >= 0) {
      dw.rightHighTrackS = prev.rightHighTrackS;
      dw.rightHighDir = prev.rightHighDir;
    }
  }

  // Register Portal Cutouts wherever a 360-deg bore tunnel enters or exits a canyon cliff wall
  const portals: PortalCutoutDef[] = [];
  for (const rf of roofSpans) {
    if (rf.style !== 'bore' && rf.style !== 'bore_gallery') continue;
    for (const sEndPt of [rf.sStart, rf.sEnd]) {
      const ps = samples[clamp(sEndPt, 0, totalLength - 1)];
      const nearSide = resampled[clamp(sEndPt === rf.sStart ? sEndPt - 2 : sEndPt + 2, 0, totalLength - 1)];
      const canyonSide: -1 | 1 = nearSide.canyonSide !== 0 ? nearSide.canyonSide : -1;
      portals.push({
        pos: ps.trailPos.clone(),
        tangent: ps.tangent2D.clone(),
        radius: ps.halfWidth + 3.6,
        height: 9.8,
        canyonU: ps.canyonU ?? 0,
        canyonSide,
      });
    }
  }

  // Optional alt branch (Mesa Core Shortcut on mesa_ring, Sky Stunt Line on stunt_bowl)
  let altSamples: PathSample[] = samples.map((ps) => ({ ...ps }));
  let forkZone: ForkZoneDef = { sWidenStart: -999, sSplitDecision: -999, sMergeEnd: -999 };
  let hasFork = false;
  let forkBridge: BridgeDef | null = null;
  const altKickers: KickerDef[] = [];
  const altEncounters: EncounterDef[] = [];

  const layout: RunLayout = {
    sections: [],
    corners: [],
    widths: [],
    surfaces: [],
    hazards: [],
    banks: [],
    tunnels: roofSpans.map((r) => ({ sStart: r.sStart, sEnd: r.sEnd, style: r.style, branch: 'main' })),
    fords: [],
    camps: [],
    halls: [],
    trestles: [],
    vents: [],
    barricades: [],
    stunts: [],
    boostPads: [],
    linearJumps: [],
    riverMonoliths: [],
    collapsingBridge: null,
    kickers: [],
    drops: [],
    encounters: [],
  };

  if (altBuilder) {
    const builtAlt = altBuilder(samples, totalLength);
    altSamples = builtAlt.altSamples;
    forkZone = builtAlt.forkZone;
    hasFork = true;
    forkBridge = builtAlt.forkBridge;
    if (forkBridge) {
      forkBridge.id = bridges.length;
      bridges.push(forkBridge);
    }
    if (builtAlt.altExtraBridges) {
      for (const extraBr of builtAlt.altExtraBridges) {
        extraBr.id = bridges.length;
        bridges.push(extraBr);
      }
    }
    for (const r of builtAlt.altRoofs) {
      layout.tunnels.push({ sStart: r.sStart, sEnd: r.sEnd, style: r.style, branch: 'alt' });
    }
    altKickers.push(...builtAlt.altKickers);
    altEncounters.push(...builtAlt.altEncounters);
    portals.push(...builtAlt.altPortals);
  }

  // Populate circuit sections, kickers, hazards, banks, encounters, and lap-mutation hooks!
  const { mutatingBridgeId, lap2RockfallS } = populateCircuitFeatures(
    archetype,
    samples,
    resampled,
    bridges,
    jumpCrossings,
    layout,
    totalLength,
    rng,
    theme,
    forkZone,
    hasFork,
    altSamples,
    forgivingGaps
  );

  // Add jump-crossing launch kickers (every JumpCrossingDef gets a crisp takeoff ramp ending at sTakeoff!)
  for (const jc of jumpCrossings) {
    const kStart = (jc.sTakeoff - jc.kickerLength + totalLength) % totalLength;
    if (kStart < jc.sTakeoff) {
      layout.kickers.push({
        id: layout.kickers.length,
        branch: jc.branch,
        sStart: kStart,
        sEnd: jc.sTakeoff,
        length: jc.kickerLength,
        height: jc.kickerHeight,
        dCenter: 0,
        halfWidth: Math.max(3.6, samples[jc.sTakeoff].halfWidth - 0.35),
      });
    }
    // Boost rails in the run-up so a rider who scrubbed speed in the corner before still reaches the gap's speed
    const padEnd = Math.floor(kStart) - 2;
    const padStart = padEnd - 22;
    if (
      kStart < jc.sTakeoff &&
      padStart > 0 &&
      !jumpCrossings.some((o) => padStart < o.sLand + 4 && padEnd > o.sTakeoff - 2)
    ) {
      layout.boostPads.push({
        id: layout.boostPads.length,
        branch: jc.branch,
        sStart: padStart,
        sEnd: padEnd,
        dCenter: 0,
        halfWidth: Math.min(3.2, samples[padEnd].halfWidth - 0.6),
        targetSpeed: jc.minClearSpeed + 6,
        style: archetype === 'corkscrew_mine' ? 'steam_jet' : 'rail_boost',
      });
    }
    // Hanging aerial bullseye right over the middle of the multi-level jump!
    layout.encounters.push({
      id: layout.encounters.length,
      branch: jc.branch,
      type: 'target_gallery',
      sCenter: Math.round((jc.sTakeoff + jc.sLand) * 0.5),
      hasAerialTarget: true,
      banditCount: 0,
      barrelCount: 0,
      targetCount: 0,
    });
  }

  // Add aerial bullseyes over bridges (leaving deck clear; skip jump-crossing approach/catch stubs!)
  for (const br of bridges) {
    if (br.branch !== 'main') continue;
    if (
      jumpCrossings.some(
        (jc) =>
          Math.abs(br.sEnd - jc.sTakeoff) <= 4 ||
          Math.abs(br.sStart - jc.sLand) <= 4 ||
          Math.abs((br.sStart + br.sEnd) * 0.5 - (jc.sTakeoff + jc.sLand) * 0.5) < 25
      )
    ) {
      continue;
    }
    layout.encounters.push({
      id: layout.encounters.length,
      branch: br.branch,
      type: 'target_gallery',
      sCenter: Math.round((br.sStart + br.sEnd) * 0.5),
      hasAerialTarget: true,
      banditCount: 0,
      barrelCount: 0,
      targetCount: 0,
    });
  }

  // Add banked floor inside tight hairpins & bore loops so cornering feels electric!
  for (const rf of layout.tunnels) {
    if (rf.branch !== 'main') continue;
    if (rf.style === 'bore' || rf.style === 'bore_gallery') {
      // Measure peak curvature inside the bore tunnel; if curving, bank the outer wall!
      let maxK = 0;
      for (let s = rf.sStart + 5; s < rf.sEnd - 5; s += 4) {
        maxK = Math.max(maxK, Math.abs(samples[s % totalLength].curvature));
      }
      if (maxK > 0.016) {
        layout.banks.push({ sStart: rf.sStart, sEnd: rf.sEnd, width: 3.8, height: 1.5 });
      }
    }
  }

  const kickers: KickerDef[] = [...layout.kickers, ...altKickers].map((k, idx) => ({ ...k, id: idx }));
  const drops: DropDef[] = [...layout.drops];
  const encounters: EncounterDef[] = [...layout.encounters, ...altEncounters]
    .sort((a, b) => a.sCenter - b.sCenter)
    .map((e, idx) => ({ ...e, id: idx }));
  layout.kickers = kickers;
  layout.encounters = encounters;

  // Keep spine referenced cleanly if needed for future extensions
  void spine;

  return {
    archetype,
    totalLength,
    canyonLength,
    isRingCanyon,
    hasUpperTiers,
    mesaCenter,
    mesaCapY,
    dualWallRows,
    samples,
    altSamples,
    bridges,
    forkZone,
    hasFork,
    forkBridge,
    jumpCrossings,
    portals,
    monoliths,
    layout,
    kickers,
    drops,
    encounters,
    mutatingBridgeId,
    lap2RockfallS,
  };
}

const CIRCUIT_STUNT_PAD = 26;
const CIRCUIT_STUNT_RUN_IN = 30;
const CIRCUIT_STUNT_EXIT = 16;

/**
 * Whether a Death Loop or Corkscrew spanning [s0, s1] (boost rails from s0 - CIRCUIT_STUNT_RUN_IN) fits the circuit:
 * one wall, a straight and gentle shelf wide enough for the deck and its bypass, open air on the gorge side, and no
 * other part of the circuit (another tier, a crossing, the alt line) inside the volume the structure sweeps.
 */
function circuitStuntFits(
  samples: PathSample[],
  altSamples: PathSample[] | null,
  totalLength: number,
  mergeS: number | null,
  s0: number,
  s1: number
): boolean {
  const from = s0 - CIRCUIT_STUNT_RUN_IN;
  const to = s1 + CIRCUIT_STUNT_EXIT;
  if (from < 30 || to > totalLength - 60) return false;
  // Riders rejoining from the alt line must find open trail, not the stunt's run-in or exit
  if (mergeS !== null && to > mergeS - 8 && from < mergeS + 10) return false;
  const wall = samples[s0].wallSide;
  if (wall === 0) return false;
  for (let k = from; k <= to; k++) {
    const ps = samples[k];
    if (ps.wallSide !== wall || ps.onBridge || Math.abs(ps.slopeTan) > 0.3) return false;
    if (k >= s0 - 4 && k <= s1 + 4 && ps.halfWidth < 4.4) return false;
  }
  const a = samples[s0].trailPos;
  const b = samples[s1].trailPos;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const chord = Math.hypot(dx, dz);
  if (chord < (s1 - s0) * 0.9) return false;
  const t0 = samples[s0].tangent2D;
  const t1 = samples[s1].tangent2D;
  if (t0.x * t1.x + t0.z * t1.z < 0.85) return false;
  if (Math.abs(samples[s1].ledgeY - samples[s0].ledgeY) / chord > 0.25) return false;
  const fx = dx / chord;
  const fz = dz / chord;
  for (let k = s0; k <= s1; k += 2) {
    const ps = samples[k];
    const p = ps.trailPos;
    if (Math.abs((p.x - a.x) * -fz + (p.z - a.z) * fx) > 3.0) return false;
    // The loop swings up to ~10 m out over the gorge side of the shelf
    const gx = -wall * ps.right2D.x;
    const gz = -wall * ps.right2D.z;
    const gorgeRoom = (ps.riverCenter.x - p.x) * gx + (ps.riverCenter.z - p.z) * gz + ps.riverHalfWidth;
    if (gorgeRoom < 14) return false;
  }
  const y0 = Math.min(samples[s0].ledgeY, samples[s1].ledgeY);
  const y1 = Math.max(samples[s0].ledgeY, samples[s1].ledgeY);
  const intrudes = (q: PathSample): boolean => {
    if (q.ledgeY < y0 - 12 || q.ledgeY > y1 + 36) return false;
    const rx = q.trailPos.x - a.x;
    const rz = q.trailPos.z - a.z;
    const along = Math.max(0, Math.min(chord, rx * fx + rz * fz));
    return Math.hypot(rx - fx * along, rz - fz * along) < 20;
  };
  const near = (k: number) => {
    const mid = (s0 + s1) * 0.5;
    let d = Math.abs(k - mid) % totalLength;
    if (d > totalLength * 0.5) d = totalLength - d;
    return d < (s1 - s0) * 0.5 + 50;
  };
  for (let k = 0; k < totalLength; k += 2) {
    if (!near(k) && intrudes(samples[k])) return false;
    if (!altSamples) continue;
    const q = altSamples[k];
    const offMain = Math.abs(q.trailPos.x - samples[k].trailPos.x) + Math.abs(q.trailPos.z - samples[k].trailPos.z) > 1;
    if ((offMain || !near(k)) && intrudes(q)) return false;
  }
  return true;
}

/**
 * Seeds Death Loops and Corkscrews (each fed by boost rails) onto straight open stretches of a circuit and takes
 * their spans out of `freeSpans`, so no section, hazard or Lap 2 rockfall lands on them. A stretch that leaves
 * room for both Lap 2 features is preferred; failing that one that costs the rockfall (the Lap 3 bridge collapse
 * still mutates the lap); the Big Moment's room is given up only on the Stunt Bowl.
 */
function placeCircuitStunts(
  archetype: CircuitArchetype,
  samples: PathSample[],
  altSamples: PathSample[] | null,
  freeSpans: [number, number][],
  layout: RunLayout,
  totalLength: number,
  rng: SeededRandom,
  forgivingGaps: boolean,
  mergeS: number | null
): void {
  // Mirrors how populateCircuitFeatures hands out the spans left: the Big Moment takes the longest, the rockfall the middle one
  const lapTwoRoom = (spans: [number, number][]) => {
    const rest = [...spans];
    const big = [...rest].sort((x, y) => y[1] - y[0] - (x[1] - x[0]))[0];
    const moment = big !== undefined && big[1] - big[0] >= 120;
    if (moment) {
      rest.splice(rest.indexOf(big), 1);
      const len = Math.min(big[1] - big[0], 210);
      const start = big[0] + (big[1] - big[0] - len) * 0.5;
      if (start - big[0] > 75) rest.push([big[0], start - 10]);
      if (big[1] - (start + len) > 75) rest.push([start + len + 10, big[1]]);
    }
    const mid = rest[Math.floor(rest.length / 2)];
    return { moment, rockfall: mid !== undefined && mid[1] - mid[0] >= 85 };
  };
  const maxStunts = archetype === 'mesa_ring' ? 2 : 1;
  let preferLoop = rng.chance(0.5);
  for (let n = 0; n < maxStunts; n++) {
    const pick = rng.next();
    const loopRadius = rng.range(11.2, 13.0);
    const corkRadius = rng.range(4.1, 4.9);
    const room = lapTwoRoom(freeSpans);
    let chosen: { kind: 'death_loop' | 'corkscrew'; spanIdx: number; s0: number } | null = null;
    // The seed's favourite first, the other kind where that one does not fit
    for (const kind of preferLoop ? (['death_loop', 'corkscrew'] as const) : (['corkscrew', 'death_loop'] as const)) {
      const span = kind === 'death_loop' ? 52 : 68;
      const keepsLapTwo: { spanIdx: number; s0: number }[] = [];
      const costsRockfall: { spanIdx: number; s0: number }[] = [];
      const lastResort: { spanIdx: number; s0: number }[] = [];
      freeSpans.forEach(([a, b], spanIdx) => {
        // The opening span starts at the start gantry's keep-out, so its run-in may use that stretch
        const first = a <= 56 ? 64 : Math.ceil(a) + CIRCUIT_STUNT_RUN_IN + 6;
        for (let s0 = first; s0 + span + CIRCUIT_STUNT_EXIT + 4 <= b; s0 += 4) {
          if (!circuitStuntFits(samples, altSamples, totalLength, mergeS, s0, s0 + span)) continue;
          const rest = freeSpans.filter((_, i) => i !== spanIdx);
          rest.push([a, s0 - CIRCUIT_STUNT_RUN_IN - 6], [s0 + span + CIRCUIT_STUNT_EXIT + 4, b]);
          rest.sort((x, y) => x[0] - y[0]);
          const left = lapTwoRoom(rest.filter(([x, y]) => y - x > 75));
          if (room.moment && !left.moment) {
            if (archetype === 'stunt_bowl') lastResort.push({ spanIdx, s0 });
          } else if (room.rockfall && !left.rockfall) {
            costsRockfall.push({ spanIdx, s0 });
          } else {
            keepsLapTwo.push({ spanIdx, s0 });
          }
        }
      });
      const pool = [keepsLapTwo, costsRockfall, lastResort].find((p) => p.length > 0) ?? [];
      if (pool.length === 0) continue;
      chosen = { kind, ...pool[Math.min(pool.length - 1, Math.floor(pick * pool.length))] };
      break;
    }
    if (!chosen) continue;
    const { kind, spanIdx, s0 } = chosen;
    const span = kind === 'death_loop' ? 52 : 68;
    const radius = kind === 'death_loop' ? loopRadius : corkRadius;
    preferLoop = kind !== 'death_loop';
    const s1 = s0 + span;
    const [a, b] = freeSpans[spanIdx];
    freeSpans.splice(spanIdx, 1);
    const before: [number, number] = [a, s0 - CIRCUIT_STUNT_RUN_IN - 6];
    const after: [number, number] = [s1 + CIRCUIT_STUNT_EXIT + 4, b];
    for (const part of [before, after]) if (part[1] - part[0] > 75) freeSpans.push(part);
    freeSpans.sort((x, y) => x[0] - y[0]);

    const padEnd = s0 - 4;
    layout.boostPads.push({
      id: layout.boostPads.length,
      branch: 'main',
      sStart: padEnd - CIRCUIT_STUNT_PAD,
      sEnd: padEnd,
      dCenter: 0,
      halfWidth: Math.min(3.2, samples[padEnd].halfWidth - 0.6),
      targetSpeed: kind === 'death_loop' ? 31.8 : 31.0,
      style: archetype === 'corkscrew_mine' ? 'steam_jet' : 'rail_boost',
    });
    layout.stunts.push({
      id: layout.stunts.length,
      kind,
      sStart: s0,
      sEnd: s1,
      radius,
      halfWidth: kind === 'death_loop' ? 2.75 : 2.7,
      minEntrySpeed: kind === 'death_loop' ? 23.5 : 21.0,
      hasBypass: forgivingGaps,
      label: kind === 'death_loop' ? 'DEATH LOOP' : 'CANYON CORKSCREW',
    });
    layout.sections.push({
      id: layout.sections.length,
      type: kind,
      name: SECTION_NAMES[kind],
      sStart: s0 - CIRCUIT_STUNT_RUN_IN - 6,
      sEnd: s1 + CIRCUIT_STUNT_EXIT,
      finale: false,
    });
    layout.encounters.push({
      id: layout.encounters.length,
      branch: 'main',
      type: 'target_gallery',
      sCenter: s1 + 14,
      hasAerialTarget: true,
      banditCount: 0,
      barrelCount: 0,
      targetCount: kind === 'death_loop' ? 1 : 2,
    });
  }
}

/**
 * Populates shelf stretches of a circuit with themed sections, kickers, boulders, targets, bandits,
 * a Lap 2 Big Moment + Rockfall mutation, and a Lap 3 Collapsing Bridge mutation.
 */
function populateCircuitFeatures(
  archetype: CircuitArchetype,
  samples: PathSample[],
  resampled: RawPoint[],
  bridges: BridgeDef[],
  jumpCrossings: JumpCrossingDef[],
  layout: RunLayout,
  totalLength: number,
  rng: SeededRandom,
  theme: CanyonTheme,
  forkZone: ForkZoneDef,
  hasFork: boolean,
  altSamples: PathSample[],
  forgivingGaps: boolean
): { mutatingBridgeId: number | null; lap2RockfallS: number | null } {
  // Collect open shelf spans (clear of start/finish gantry, bridges, jumps, bore tunnels, and fork split)
  const blocked: [number, number][] = [
    [0, 56],
    [totalLength - 68, totalLength],
  ];
  for (const br of bridges) {
    if (br.branch === 'main') blocked.push([br.sStart - 22, br.sEnd + 20]);
  }
  for (const jc of jumpCrossings) {
    blocked.push([jc.sTakeoff - jc.kickerLength - 22, jc.sLand + 26]);
  }
  for (const t of layout.tunnels) {
    if (t.branch === 'main') blocked.push([t.sStart - 10, t.sEnd + 10]);
  }
  if (hasFork) {
    blocked.push([forkZone.sWidenStart - 12, forkZone.sSplitDecision + 24]);
  }
  blocked.sort((a, b) => a[0] - b[0]);

  const freeSpans: [number, number][] = [];
  let cursor = 0;
  for (const [a, b] of blocked) {
    if (a > cursor + 75) freeSpans.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (totalLength - cursor > 75) freeSpans.push([cursor, totalLength]);

  placeCircuitStunts(
    archetype,
    samples,
    hasFork ? altSamples : null,
    freeSpans,
    layout,
    totalLength,
    rng,
    forgivingGaps,
    hasFork ? forkZone.sMergeEnd : null
  );

  // Pick a Rope Suspension Bridge on the main line for Lap 2->3 Collapse Mutation!
  const ropeCandidates = bridges.filter(
    (br) =>
      br.branch === 'main' &&
      br.style === 'rope_suspension' &&
      !jumpCrossings.some((jc) => Math.abs(jc.sTakeoff - br.sStart) < 12)
  );
  const mutBridge = ropeCandidates.length > 0 ? rng.pick(ropeCandidates) : null;
  if (mutBridge) {
    layout.collapsingBridge = mutBridge;
  }

  // Pick a roomy open stretch for the Lap 2 Big Moment (Outlaw Chase, Flash Flood, Rockslide, or Dust Wall)
  const momentCandidates = [...freeSpans].sort((a, b) => b[1] - b[0] - (a[1] - a[0]));
  const momentSpan = momentCandidates[0];
  let lap2MomentPlaced = false;
  if (momentSpan && momentSpan[1] - momentSpan[0] >= 120) {
    const [mA, mB] = momentSpan;
    const midY = samples[Math.round((mA + mB) * 0.5)].ledgeY;
    let momentType: MomentSection;
    if (theme.rainIntensity > 0.3 || (midY < 85 && rng.chance(0.45))) {
      momentType = 'flood';
    } else if (theme.weatherId === 'dust_storm') {
      momentType = 'storm';
    } else {
      momentType = rng.pick(['chase', 'rockslide', 'flood'] as const);
    }
    const len = Math.min(mB - mA, 210);
    const sStart = mA + (mB - mA - len) * 0.5;
    layout.sections.push({
      id: layout.sections.length,
      type: momentType,
      name: SECTION_NAMES[momentType],
      sStart,
      sEnd: sStart + len,
      finale: false,
    });
    lap2MomentPlaced = true;
    const idx = freeSpans.indexOf(momentSpan);
    freeSpans.splice(idx, 1);
    if (sStart - mA > 75) freeSpans.push([mA, sStart - 10]);
    if (mB - (sStart + len) > 75) freeSpans.push([sStart + len + 10, mB]);
  }
  void lap2MomentPlaced;

  // Pick a second open span for Lap 2 Rockfall Mutation (fresh boulders tumble onto the track on Lap 2+!)
  let lap2RockfallS: number | null = null;
  if (freeSpans.length > 0) {
    const rockSpan = freeSpans[Math.floor(freeSpans.length / 2)];
    if (rockSpan[1] - rockSpan[0] >= 85) {
      lap2RockfallS = Math.round((rockSpan[0] + rockSpan[1]) * 0.5);
      let side = rng.chance(0.5) ? 1 : -1;
      for (let s = rockSpan[0] + 18; s < rockSpan[1] - 18; s += 26) {
        const r = rng.range(0.85, 1.3);
        layout.hazards.push({
          id: layout.hazards.length,
          kind: 'boulder',
          s,
          d: side * rng.range(0.4, 1.8),
          halfSpan: r,
          length: r,
          height: r * 1.55,
          minLap: 2,
        });
        side = -side;
      }
    }
  }

  // Fill remaining open shelf spans with archetype-flavored sections!
  const poolByArchetype: Record<CircuitArchetype, SectionType[]> = {
    stacked_gorge: ['classic', 'rhythm', 'boulders', 'camp', 'split', 'wallride', 'logs'],
    figure_eight: ['classic', 'rhythm', 'bowl', 'boulders', 'camp', 'split', 'sand'],
    mesa_ring: ['rhythm', 'bowl', 'classic', 'camp', 'sand', 'split', 'logs'],
    corkscrew_mine: ['classic', 'boulders', 'camp', 'rhythm', 'logs', 'sand'],
    stunt_bowl: ['bowl', 'rhythm', 'classic', 'split', 'camp', 'wallride'],
  };
  const pool = poolByArchetype[archetype];
  let poolCursor = 0;

  // Also register explicit sections for cliff galleries & bore tunnels so banners & clean-section bonuses work!
  for (const rf of layout.tunnels) {
    if (rf.branch !== 'main') continue;
    const type: SectionType =
      rf.style === 'gallery' || rf.style === 'bore_gallery' ? 'gallery' : rf.style === 'cave' ? 'cave' : 'tunnel';
    layout.sections.push({
      id: layout.sections.length,
      type,
      name: rf.style === 'bore' ? 'CLIFF BORE TUNNEL' : rf.style === 'bore_gallery' ? 'SPIRAL GALLERY' : SECTION_NAMES[type],
      sStart: rf.sStart,
      sEnd: rf.sEnd,
      finale: false,
    });
    if (rf.style === 'gallery' || rf.style === 'bore_gallery') {
      const midPs = samples[Math.round((rf.sStart + rf.sEnd) * 0.5) % totalLength];
      const wall = midPs.wallSide || -1;
      const targetSpots: { s: number; d: number }[] = [];
      for (let s = rf.sStart + GALLERY_FIRST + GALLERY_OPENING * 0.5 + GALLERY_PITCH; s < rf.sEnd - 8; s += GALLERY_PITCH * 2) {
        targetSpots.push({ s, d: -wall * (midPs.halfWidth - 0.5) });
      }
      if (targetSpots.length > 0) {
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'target_gallery',
          sCenter: Math.round((rf.sStart + rf.sEnd) * 0.5),
          hasAerialTarget: false,
          banditCount: 0,
          barrelCount: 1,
          targetCount: targetSpots.length,
          targetSpots,
        });
      }
    } else {
      layout.encounters.push({
        id: layout.encounters.length,
        branch: 'main',
        type: 'bandit_outpost',
        sCenter: Math.round((rf.sStart + rf.sEnd) * 0.5),
        hasAerialTarget: false,
        banditCount: 1,
        barrelCount: 2,
        targetCount: 1,
      });
    }
  }

  for (const [s0, s1] of freeSpans) {
    const span = s1 - s0;
    const type = pool[poolCursor % pool.length];
    poolCursor++;
    layout.sections.push({
      id: layout.sections.length,
      type,
      name: SECTION_NAMES[type],
      sStart: s0,
      sEnd: s1,
      finale: false,
    });

    const midS = Math.round((s0 + s1) * 0.5);
    const midPs = samples[midS];
    const wall = midPs.wallSide || -1;

    switch (type) {
      case 'bowl': {
        for (let s = s0 + 22; s < s1 - 28; s += 54) {
          layout.kickers.push({
            id: layout.kickers.length,
            branch: 'main',
            sStart: s,
            sEnd: s + 9.5,
            length: 9.5,
            height: rng.range(2.2, 3.1),
            dCenter: rng.range(-1.4, 1.4),
            halfWidth: 2.5,
          });
          layout.encounters.push({
            id: layout.encounters.length,
            branch: 'main',
            type: 'target_gallery',
            sCenter: s + 22,
            hasAerialTarget: true,
            banditCount: rng.chance(0.45) ? 1 : 0,
            barrelCount: 1,
            targetCount: 2,
          });
        }
        break;
      }
      case 'rhythm': {
        for (let s = s0 + 16; s < s1 - 28; s += 42) {
          layout.kickers.push({
            id: layout.kickers.length,
            branch: 'main',
            sStart: s,
            sEnd: s + 6.5,
            length: 6.5,
            height: rng.range(1.3, 1.65),
            dCenter: 0,
            halfWidth: Math.min(3.9, midPs.halfWidth - 0.5),
          });
        }
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'target_gallery',
          sCenter: midS,
          hasAerialTarget: true,
          banditCount: 0,
          barrelCount: 1,
          targetCount: 2,
        });
        break;
      }
      case 'boulders': {
        let side = rng.chance(0.5) ? 1 : -1;
        for (let s = s0 + 20; s < s1 - 16; s += 32) {
          const r = rng.range(0.75, 1.15);
          layout.hazards.push({
            id: layout.hazards.length,
            kind: 'boulder',
            s,
            d: -side * rng.range(0.2, 1.1),
            halfSpan: r,
            length: r,
            height: r * 1.45,
          });
          side = -side;
        }
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'bandit_outpost',
          sCenter: s1 - 18,
          hasAerialTarget: false,
          banditCount: 1,
          barrelCount: 1,
          targetCount: 1,
        });
        break;
      }
      case 'logs': {
        let side = rng.chance(0.5) ? 1 : -1;
        for (let s = s0 + 20; s < s1 - 16; s += 34) {
          const halfSpan = rng.range(2.2, 2.7);
          layout.hazards.push({
            id: layout.hazards.length,
            kind: 'log',
            s,
            d: side * Math.max(0.5, midPs.halfWidth - halfSpan - 0.4),
            halfSpan,
            length: 0.5,
            height: rng.range(0.42, 0.54),
          });
          side = -side;
        }
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'target_gallery',
          sCenter: midS,
          hasAerialTarget: false,
          banditCount: 1,
          barrelCount: 0,
          targetCount: 2,
        });
        break;
      }
      case 'sand': {
        layout.surfaces.push({ sStart: s0 + 4, sEnd: s1 - 4, surface: 'sand' });
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'bandit_outpost',
          sCenter: midS,
          hasAerialTarget: false,
          banditCount: 2,
          barrelCount: 1,
          targetCount: 1,
        });
        break;
      }
      case 'wallride': {
        const len = Math.min(34, span * 0.45);
        layout.banks.push({
          sStart: midS - len * 0.5 - 16,
          sEnd: midS + len * 0.5 + 14,
          width: 3.8,
          height: 2.5,
        });
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'target_gallery',
          sCenter: midS,
          hasAerialTarget: true,
          banditCount: 0,
          barrelCount: 0,
          targetCount: 1,
        });
        break;
      }
      case 'split': {
        if (midPs.halfWidth >= 5.6 && span >= 110) {
          const spineLen = Math.min(82, span - 42);
          layout.hazards.push({
            id: layout.hazards.length,
            kind: 'spine',
            s: midS,
            d: wall * 0.5,
            halfSpan: SPINE_HALF_WIDTH,
            length: spineLen,
            height: 2.0,
          });
          layout.kickers.push({
            id: layout.kickers.length,
            branch: 'main',
            sStart: midS - 10,
            sEnd: midS - 2,
            length: 8,
            height: 1.9,
            dCenter: -wall * 3.1,
            halfWidth: 1.9,
          });
          layout.encounters.push({
            id: layout.encounters.length,
            branch: 'main',
            type: 'target_gallery',
            sCenter: midS + 10,
            hasAerialTarget: true,
            banditCount: 0,
            barrelCount: 1,
            targetCount: 1,
          });
        } else {
          layout.kickers.push({
            id: layout.kickers.length,
            branch: 'main',
            sStart: midS - 10,
            sEnd: midS - 1,
            length: 9,
            height: 2.2,
            dCenter: 0,
            halfWidth: 3.6,
          });
        }
        break;
      }
      case 'camp': {
        layout.camps.push({ sStart: s0 + 8, sEnd: s1 - 8 });
        layout.encounters.push({
          id: layout.encounters.length,
          branch: 'main',
          type: 'bandit_outpost',
          sCenter: midS,
          hasAerialTarget: false,
          banditCount: rng.int(2, 3),
          barrelCount: 2,
          targetCount: 1,
        });
        break;
      }
      default: {
        // classic
        for (let s = s0 + 18; s < s1 - 36; s += 74) {
          layout.kickers.push({
            id: layout.kickers.length,
            branch: 'main',
            sStart: s,
            sEnd: s + 9.5,
            length: 9.5,
            height: rng.range(2.0, 2.8),
            dCenter: 0,
            halfWidth: Math.min(3.8, midPs.halfWidth - 0.5),
          });
          layout.encounters.push({
            id: layout.encounters.length,
            branch: 'main',
            type: 'target_gallery',
            sCenter: s + 22,
            hasAerialTarget: true,
            banditCount: rng.chance(0.4) ? 1 : 0,
            barrelCount: rng.chance(0.5) ? 1 : 0,
            targetCount: 1,
          });
        }
        break;
      }
    }

    // Add subtle slickrock variety on high shelves
    if (resampled[midS].tier === 1 && type !== 'sand' && rng.chance(0.35)) {
      layout.surfaces.push({ sStart: s0 + 6, sEnd: s1 - 6, surface: 'slickrock' });
    }
  }

  layout.sections.sort((a, b) => a.sStart - b.sStart);
  layout.sections.forEach((sec, idx) => (sec.id = idx));

  return {
    mutatingBridgeId: mutBridge ? mutBridge.id : null,
    lap2RockfallS,
  };
}

/* ============================================================================
 * ARCHETYPE 1: STACKED GORGE (Out-and-Back 2-Tier Terraces)
 * ============================================================================ */
function buildStackedGorge(
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  variety: SeededRandom
): CircuitBuildResult {
  const canyonLength = 760;
  const spine = createCorridorSpine(canyonLength, rng, noise, theme, {
    pinchUs: [280, 410],
    // West High (Start/Finish Rim): u 110..365 -> y 196..156
    yLeftHigh: (u) => lerp(202, 128, clamp(u / canyonLength, 0, 1)),
    // East High: u 445..585 -> y 150..126
    yRightHigh: (u) => lerp(194, 118, clamp(u / canyonLength, 0, 1)),
    // West Low (Return Climb): u 640..325 -> y 28..88
    yLeftLow: (u) => lerp(128, 25, clamp((u - 120) / (canyonLength - 180), 0, 1)),
    // East Low (River Turnaround & Tunnel Approach): u 640..640 & u 245..180 -> y 50..28 & 104..118
    yRightLow: (u) => {
      if (u >= 560) return lerp(56, 28, clamp((u - 560) / 110, 0, 1));
      return lerp(130, 56, clamp((u - 120) / 440, 0, 1));
    },
    // Give the widened East Low tier-drop catch apron extra cliff room away from the river
    distBoost: (u, side, tier) =>
      side === 1 && tier === 0
        ? 3.8 * smoothstep(565, 588, u) * (1 - smoothstep(638, 662, u))
        : 0,
  });

  const pts: RawPoint[] = [];
  // 1. West High Rim Start/Finish straight -> gallery descent (u: 110 -> 365)
  appendShelfSegment(pts, spine, -1, 1, 110, 260, 5.4, 'west_high_start');
  appendShelfSegment(pts, spine, -1, 1, 260, 365, 5.0, 'west_high_gallery', {
    tag: 'sg_high_gallery',
    style: 'gallery',
  });

  // 2. High Natural Rock Arch crossing West High -> East High (u: 365 -> 445)
  appendBridgeSegment(
    pts,
    spine.wallPoint(365, -1, 1),
    spine.wallTangent(365, -1, 1, 1),
    spine.wallPoint(445, 1, 1),
    spine.wallTangent(445, 1, 1, 1),
    365,
    445,
    {
      tag: 'sg_high_arch',
      style: 'rock_arch',
      role: 'mandatory_crossing',
      fromSide: -1,
      toSide: 1,
      deckHalfWidth: 3.3,
      midVerticalOffset: 3.1,
    }
  );

  // 3. East High Terrace (u: 445 -> 485) -> Multi-Level Tier-Drop Jump aligned down East Low (u: 485 -> 590)!
  appendShelfSegment(pts, spine, 1, 1, 445, 485, 5.0, 'east_high_terrace');
  const sgLandRunway = spine.wallPoint(642, 1, 0).sub(spine.wallPoint(590, 1, 0)).setY(0).normalize();
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(485, 1, 1),
    spine.wallTangent(485, 1, 1, 1),
    spine.wallPoint(590, 1, 0),
    spine.wallTangent(590, 1, 0, 1),
    485,
    590,
    {
      tag: 'sg_tier_drop',
      kind: 'tier_drop',
      ...rollJumpSize(variety, 'tier_drop', 2.3),
      kickerLength: 9.0,
      minClearSpeed: 20,
      landingHalfWidth: 9.6,
      label: 'TIER DROP JUMP · SEND IT!',
      forgivingGaps,
      fromSide: 1,
      toSide: 1,
      landRunwayDir: sgLandRunway,
    }
  );

  // 4. East Low Catch Apron (u: 590 -> 645) -> 180-deg River Monolith Horseshoe Bridge -> West Low (u: 645)!
  appendShelfSegment(pts, spine, 1, 0, 590, 645, 6.2, 'east_low_catch', undefined, {
    halfWidth: 9.6,
    holdSpan: 34,
    taperSpan: 20,
  });
  const riverHairpin = appendHairpinConnector(
    pts,
    spine.wallPoint(645, 1, 0),
    spine.wallTangent(645, 1, 0, 1),
    spine.wallPoint(645, -1, 0),
    spine.wallTangent(645, -1, 0, -1),
    645,
    645,
    {
      tag: 'sg_river_horseshoe',
      mode: 'bridge',
      bridgeStyle: 'rock_arch',
      deckHalfWidth: 3.8,
      apexExtend: 46,
      fromSide: 1,
      toSide: -1,
      midVerticalOffset: 1.8,
    }
  );

  // 5. West Low Return Climb passing UNDER the High Rock Arch (u: 645 -> 320)!
  appendShelfSegment(pts, spine, -1, 0, 645, 320, 5.1, 'west_low_return');

  // 6. Low Climbing Rope Suspension Bridge (West Low -> East Low, Lap 2/3 Collapse candidate!)
  appendBridgeSegment(
    pts,
    spine.wallPoint(320, -1, 0),
    spine.wallTangent(320, -1, 0, -1),
    spine.wallPoint(242, 1, 0),
    spine.wallTangent(242, 1, 0, -1),
    320,
    242,
    {
      tag: 'sg_low_rope',
      style: 'rope_suspension',
      role: 'mandatory_crossing',
      fromSide: 1,
      toSide: -1,
      deckHalfWidth: 3.15,
      midVerticalOffset: -1.6,
    }
  );

  // 7. East Low Climb Approach (u: 242 -> 188) -> 180-deg Bored Corkscrew Hairpin Tunnel back up to West High (u: 110)!
  appendShelfSegment(pts, spine, 1, 0, 242, 188, 5.0, 'east_low_approach');
  appendHairpinConnector(
    pts,
    spine.wallPoint(188, 1, 0),
    spine.wallTangent(188, 1, 0, -1),
    spine.wallPoint(110, -1, 1),
    spine.wallTangent(110, -1, 1, 1),
    188,
    110,
    {
      tag: 'sg_climb_bore',
      mode: 'bore_gallery',
      deckHalfWidth: 4.8,
      apexExtend: 114,
      fromSide: -1,
      toSide: -1,
    }
  );

  const rMid = spine.rows[645];
  const monoliths: CircuitMonolithDef[] = [
    {
      pos: new THREE.Vector3(
        lerp(rMid.riverCenter.x, riverHairpin.apex.x, 0.25),
        rMid.riverY - 2,
        lerp(rMid.riverCenter.z, riverHairpin.apex.z, 0.25)
      ),
      radius: 13.5,
      height: 58,
      baseY: rMid.riverY - 2,
    },
  ];

  return finalizeClosedLoop(
    pts,
    spine,
    spine.dualWallRows,
    canyonLength,
    false,
    true,
    'stacked_gorge',
    rng,
    theme,
    forgivingGaps,
    monoliths
  );
}

/* ============================================================================
 * ARCHETYPE 2: OVER-UNDER FIGURE-8 (Vertical Crossroads Gorge)
 * ============================================================================ */
function buildFigureEight(
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  variety: SeededRandom
): CircuitBuildResult {
  const canyonLength = 820;
  const spine = createCorridorSpine(canyonLength, rng, noise, theme, {
    pinchUs: [410],
    // West High (u 115..355 -> 208..162)
    yLeftHigh: (u) => lerp(218, 134, clamp(u / canyonLength, 0, 1)),
    // East High (u 465..670 -> 148..108)
    yRightHigh: (u) => lerp(212, 102, clamp(u / canyonLength, 0, 1)),
    // West Low (u 670..465 -> 34..56): passes under central pinch at u = 410!
    yLeftLow: (u) => lerp(115, 28, clamp((u - 120) / (canyonLength - 180), 0, 1)),
    // East Low (u 355..175 -> 74..136): climbs steeply up to Step-Up / High Arch back to Start!
    yRightLow: (u) => lerp(146, 36, clamp((u - 150) / (canyonLength - 210), 0, 1)),
    // Give the widened East Low tier-drop catch apron extra cliff room away from the river
    distBoost: (u, side, tier) =>
      side === 1 && tier === 0
        ? 2.8 * smoothstep(605, 628, u) * (1 - smoothstep(668, 692, u))
        : 0,
  });

  const pts: RawPoint[] = [];
  // 1. West High Start/Finish -> approach to Upper Crossroads Arch (u: 115 -> 355)
  appendShelfSegment(pts, spine, -1, 1, 115, 355, 5.2, 'f8_west_high');

  // 2. UPPER CROSSOVER ARCH (West High u=355, y=166 -> East High u=465, y=148) DIRECTLY ABOVE the low rope bridge!
  appendBridgeSegment(
    pts,
    spine.wallPoint(355, -1, 1),
    spine.wallTangent(355, -1, 1, 1),
    spine.wallPoint(465, 1, 1),
    spine.wallTangent(465, 1, 1, 1),
    355,
    465,
    {
      tag: 'f8_upper_arch',
      style: 'rock_arch',
      role: 'mandatory_crossing',
      fromSide: -1,
      toSide: 1,
      deckHalfWidth: 3.4,
      midVerticalOffset: 3.5,
    }
  );

  // 3. East High Descent (u: 465 -> 522) -> Tier-Drop Jump aligned down East Low (u: 522 -> 630)!
  appendShelfSegment(pts, spine, 1, 1, 465, 522, 5.1, 'f8_east_high');
  const f8LandRunway = spine.wallPoint(672, 1, 0).sub(spine.wallPoint(630, 1, 0)).setY(0).normalize();
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(522, 1, 1),
    spine.wallTangent(522, 1, 1, 1),
    spine.wallPoint(630, 1, 0),
    spine.wallTangent(630, 1, 0, 1),
    522,
    630,
    {
      tag: 'f8_tier_drop',
      kind: 'tier_drop',
      ...rollJumpSize(variety, 'tier_drop', 2.3),
      kickerLength: 9.0,
      minClearSpeed: 20,
      landingHalfWidth: 9.6,
      label: 'CLIFF TIER DROP · FULL GAS!',
      forgivingGaps,
      fromSide: 1,
      toSide: 1,
      landRunwayDir: f8LandRunway,
    }
  );

  // 4. South Crystal Cavern 180-deg Hairpin (East Low u=675 -> West Low u=675)
  appendShelfSegment(pts, spine, 1, 0, 630, 675, 6.2, 'f8_east_low_catch', undefined, {
    halfWidth: 9.6,
    holdSpan: 28,
    taperSpan: 17,
  });
  appendHairpinConnector(
    pts,
    spine.wallPoint(675, 1, 0),
    spine.wallTangent(675, 1, 0, 1),
    spine.wallPoint(675, -1, 0),
    spine.wallTangent(675, -1, 0, -1),
    675,
    675,
    {
      tag: 'f8_south_cavern',
      mode: 'bore',
      deckHalfWidth: 4.8,
      apexExtend: 52,
      fromSide: 1,
      toSide: -1,
    }
  );

  // 5. West Low Approach toward the Crossroads (u: 675 -> 465) — looking UP at the Upper Arch!
  appendShelfSegment(pts, spine, -1, 0, 675, 465, 5.1, 'f8_west_low');

  // 6. LOWER CROSSOVER ROPE BRIDGE (West Low u=465, y=58 -> East Low u=355, y=82) PASSING DIRECTLY UNDER Upper Arch!
  appendBridgeSegment(
    pts,
    spine.wallPoint(465, -1, 0),
    spine.wallTangent(465, -1, 0, -1),
    spine.wallPoint(355, 1, 0),
    spine.wallTangent(355, 1, 0, -1),
    465,
    355,
    {
      tag: 'f8_lower_rope',
      style: 'rope_suspension',
      role: 'mandatory_crossing',
      fromSide: 1,
      toSide: -1,
      deckHalfWidth: 3.15,
      midVerticalOffset: -1.8,
    }
  );

  // 7. East Low Climbing Gallery (u: 355 -> 185) -> Sweeping High Rim Arch Turnaround back to West High Start (u: 115)!
  appendShelfSegment(pts, spine, 1, 0, 355, 255, 5.0, 'f8_east_climb');
  appendShelfSegment(pts, spine, 1, 0, 255, 175, 5.0, 'f8_east_gallery', {
    tag: 'f8_climb_gallery',
    style: 'gallery',
  });
  appendHairpinConnector(
    pts,
    spine.wallPoint(175, 1, 0),
    spine.wallTangent(175, 1, 0, -1),
    spine.wallPoint(115, -1, 1),
    spine.wallTangent(115, -1, 1, 1),
    175,
    115,
    {
      tag: 'f8_north_arch',
      mode: 'bridge',
      bridgeStyle: 'rock_arch',
      deckHalfWidth: 3.6,
      apexExtend: 82,
      fromSide: -1,
      toSide: -1,
      midVerticalOffset: 2.6,
    }
  );

  return finalizeClosedLoop(
    pts,
    spine,
    spine.dualWallRows,
    canyonLength,
    false,
    true,
    'figure_eight',
    rng,
    theme,
    forgivingGaps,
    []
  );
}

/* ============================================================================
 * ARCHETYPE 3: MESA RING (360-deg Cathedral Butte Loop + Core-Bore Shortcut!)
 * ============================================================================ */
function buildMesaRing(
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  variety: SeededRandom
): CircuitBuildResult {
  const baseRadius = rng.range(325, 355);
  const a2 = rng.range(16, 28);
  const p2 = rng.range(0, Math.PI * 2);
  const a3 = rng.range(8, 16);
  const p3 = rng.range(0, Math.PI * 2);
  const canyonLength = Math.round(2 * Math.PI * baseRadius);
  const riverY = 18.0; // Flat Lake Powell emerald canyon reservoir
  const mesaCapY = 278 + theme.rimHeightOffset * 0.4;

  // Periodic ring river centerline (counter-clockwise => +riverRight2D is OUTWARD outer canyon rim, -riverRight2D is INNER central mesa!)
  const ringPts: { x: number; z: number; r: number; hw: number; theta: number }[] = [];
  for (let u = 0; u <= canyonLength; u++) {
    const theta = ((u % canyonLength) / canyonLength) * Math.PI * 2;
    const r = baseRadius + a2 * Math.cos(2 * theta + p2) + a3 * Math.cos(3 * theta + p3);
    const x = -r * Math.sin(theta);
    const z = -r * Math.cos(theta);
    // Pinch gorge slightly around bridges & gorge jump (fractions 0.23, 0.62, 0.80)
    const angDist = (f: number) => {
      const d = Math.abs((((u / canyonLength) - f + 1.5) % 1) - 0.5);
      return Math.exp(-Math.pow(d / 0.036, 2));
    };
    const pinch = Math.max(angDist(0.235), angDist(0.62), angDist(0.80));
    const hw = clamp((19.0 + Math.cos(theta * 4 + p2) * 2.5) * theme.riverWidthScale * (1 - pinch * 0.28), 12.5, 22.5);
    ringPts.push({ x, z, r, hw, theta });
  }

  // Smooth periodic elevation curve around the 360-deg ring:
  // Outer Wall (Right): Start 144m -> 0.21: 112m -> (jump to Mesa) -> 0.65: 106m -> 0.86: 164m -> 1.0: 144m
  // Inner Mesa (Left):  0.26: 72m -> 0.44: 46m -> 0.59: 84m (and rises into central mesa cliffs elsewhere)
  const outerYAt = (frac: number): number => {
    const f = ((frac % 1) + 1) % 1;
    if (f < 0.24) return lerp(144, 108, smoothstep(0, 0.24, f));
    if (f < 0.62) return lerp(108, 102, smoothstep(0.24, 0.62, f));
    if (f < 0.86) return lerp(102, 166, smoothstep(0.62, 0.86, f));
    return lerp(166, 144, smoothstep(0.86, 1.0, f));
  };
  const innerYAt = (frac: number): number => {
    const f = ((frac % 1) + 1) % 1;
    if (f < 0.24) return lerp(92, 74, smoothstep(0, 0.24, f));
    if (f < 0.43) return lerp(74, 46, smoothstep(0.24, 0.43, f));
    if (f < 0.62) return lerp(46, 84, smoothstep(0.43, 0.62, f));
    return lerp(84, 92, smoothstep(0.62, 1.0, f));
  };

  const dualWallRows: DualWallRowSample[] = [];
  const innerWallPos: THREE.Vector3[] = [];
  const outerWallPos: THREE.Vector3[] = [];
  const ringTang: THREE.Vector3[] = [];

  for (let u = 0; u <= canyonLength; u++) {
    const idx = u % canyonLength;
    const pPrev = ringPts[(idx - 3 + canyonLength) % canyonLength];
    const pNext = ringPts[(idx + 3) % canyonLength];
    const tx = pNext.x - pPrev.x;
    const tz = pNext.z - pPrev.z;
    const tLen = Math.hypot(tx, tz) || 1;
    const tang = new THREE.Vector3(tx / tLen, 0, tz / tLen);
    const rRight = new THREE.Vector3(-tang.z, 0, tang.x); // OUTWARD toward outer rim!
    ringTang.push(tang);

    const rp = ringPts[idx];
    const f = idx / canyonLength;
    const yOut = outerYAt(f);
    const yIn = innerYAt(f);

    const angDist = (targetF: number) => {
      const d = Math.abs(((f - targetF + 1.5) % 1) - 0.5);
      return Math.exp(-Math.pow(d / 0.035, 2));
    };
    const pinch = Math.max(angDist(0.235), angDist(0.62));
    const waveOut = noise.noise2D(Math.cos(rp.theta) * 2.2, Math.sin(rp.theta) * 2.2) * 8.0;
    const waveIn = noise.noise2D(Math.cos(rp.theta) * 2.2 + 17, Math.sin(rp.theta) * 2.2 + 17) * 6.5;

    const jumpLandBump = smoothstep(0.246, 0.258, f) * (1 - smoothstep(0.278, 0.294, f));
    const dOut = Math.max(rp.hw + 12, (rp.hw + 16 + (yOut - riverY) * 0.17 + waveOut) * (1 - pinch * 0.24));
    const dIn =
      Math.max(rp.hw + 11, (rp.hw + 14 + (yIn - riverY) * 0.14 + waveIn) * (1 - pinch * 0.24)) +
      jumpLandBump * 2.6;

    const lPos = new THREE.Vector3(rp.x - rRight.x * dIn, yIn, rp.z - rRight.z * dIn);
    const rPos = new THREE.Vector3(rp.x + rRight.x * dOut, yOut, rp.z + rRight.z * dOut);
    innerWallPos.push(lPos);
    outerWallPos.push(rPos);

    // Shelf weights around the ring: Outer active on [0..0.215] & [0.645..1.0], Inner active on [0.258..0.595]
    // Tight 0.0022 (~4.5m) transitions keep solid cliff shelves crisp right up to bridge & jump abutments!
    const outerW = Math.max(
      1 - smoothstep(0.215, 0.2175, f),
      smoothstep(0.6425, 0.645, f)
    );
    const innerW = smoothstep(0.2555, 0.258, f) * (1 - smoothstep(0.595, 0.5975, f));

    dualWallRows.push({
      s: u,
      riverCenter: new THREE.Vector3(rp.x, riverY, rp.z),
      riverRight2D: rRight,
      riverY,
      riverHalfWidth: rp.hw,
      leftPos: lPos.clone(),
      leftY: yIn,
      leftHalfWidth: 5.2,
      leftExtraOuterWidth: 0,
      leftShelfWeight: innerW,
      rightPos: rPos.clone(),
      rightY: yOut,
      rightHalfWidth: 5.2,
      rightExtraInnerWidth: 0,
      rightShelfWeight: outerW,
      leftTrackS: -1,
      rightTrackS: -1,
      leftDir: 1,
      rightDir: 1,
      innerMaxDist: Math.max(dIn + 24, rp.r - 22),
    });
  }

  const uAt = (f: number) => Math.round(f * canyonLength);
  const uJump0 = uAt(0.215);
  const uJump1 = uAt(0.258);
  const uArch0 = uAt(0.595);
  const uArch1 = uAt(0.645);
  const uCove0 = uAt(0.79);
  const uCove1 = uAt(0.835);

  // Pull outer wall outward strictly behind the open bridge span (uCove0..uCove1) to form a dramatic side-cove
  // without ever weakening the adjoining approach/landing shelves at uCove0 and uCove1!
  for (let u = uCove0; u <= uCove1; u++) {
    const dw = dualWallRows[u % canyonLength];
    const coveMask = smoothstep(uCove0 + 1, uCove0 + 10, u) * (1 - smoothstep(uCove1 - 10, uCove1 - 1, u));
    dw.rightShelfWeight *= 1 - coveMask * 0.96;
    const recessMask = smoothstep(uCove0 + 2, uCove0 + 18, u) * (1 - smoothstep(uCove1 - 18, uCove1 - 2, u));
    dw.rightPos.addScaledVector(dw.riverRight2D, recessMask * 24);
  }

  const pts: RawPoint[] = [];
  const pushRingShelf = (
    side: -1 | 1,
    uStart: number,
    uEnd: number,
    halfWidth: number,
    segTag: string,
    roof?: { tag: string; style: RoofStyle },
    flareStart?: ShelfFlareStart
  ) => {
    const closed = roof && roof.style !== 'gallery' && roof.style !== 'bore_gallery';
    const leftBound: BoundaryType = closed ? 'wall' : side < 0 ? 'wall' : 'drop';
    const rightBound: BoundaryType = closed ? 'wall' : side > 0 ? 'wall' : 'drop';
    const first = pts.length > 0 ? 1 : 0;
    for (let u = uStart + first; u <= uEnd; u++) {
      const idx = u % canyonLength;
      const pos = side < 0 ? innerWallPos[idx] : outerWallPos[idx];
      let hw = halfWidth;
      if (flareStart) {
        const dist = u - uStart;
        const t = smoothstep(flareStart.holdSpan, flareStart.holdSpan + Math.max(1, flareStart.taperSpan), dist);
        hw = lerp(flareStart.halfWidth, halfWidth, t);
      }
      pts.push({
        pos: pos.clone(),
        halfWidth: hw,
        wallSide: side,
        leftBound,
        rightBound,
        tier: pos.y > 115 ? 1 : 0,
        canyonU: idx,
        canyonSide: side,
        travelDir: 1,
        segTag,
        roofTag: roof,
      });
    }
  };

  // 1. Outer Rim Start/Finish straight -> high-speed sweep to Gorge Jump (0 -> uJump0)
  pushRingShelf(1, 0, uJump0, 5.4, 'mr_outer_start');

  // 2. Outer Rim -> Inner Mesa Gorge-Crossing Gap Jump!
  appendJumpCrossingSegment(
    pts,
    outerWallPos[uJump0],
    ringTang[uJump0],
    innerWallPos[uJump1],
    ringTang[uJump1],
    uJump0,
    uJump1,
    {
      tag: 'mr_gorge_jump',
      kind: 'gorge_gap',
      ...rollJumpSize(variety, 'gorge_gap', 2.8),
      kickerLength: 9.5,
      minClearSpeed: 23,
      landingHalfWidth: 9.6,
      catchExitHalfWidth: 7.8,
      label: 'LAKE CHASM JUMP · FULL GAS!',
      forgivingGaps,
      fromSide: 1,
      toSide: -1,
    }
  );

  // 3. Inner Central Mesa Shelf (with Y-fork to Central Mesa Core-Bore Crystal Tunnel Shortcut!)
  const uForkStart = uAt(0.305);
  const uForkEnd = uAt(0.545);
  // Flare Inner Mesa shelf gently inward into the cliff at BOTH fork entry and exit so the alt tunnel mouth sits
  // cleanly inside the mesa wall to the left of main with zero overlap onto the main road!
  for (let u = uForkStart - 32; u <= uForkStart + 26; u++) {
    const flare = smoothstep(uForkStart - 32, uForkStart - 2, u) * (1 - smoothstep(uForkStart + 10, uForkStart + 26, u));
    const dw = dualWallRows[(u + canyonLength) % canyonLength];
    dw.leftHalfWidth += flare * 5.2;
    dw.leftPos.addScaledVector(dw.riverRight2D, -flare * 5.2);
  }
  for (let u = uForkEnd - 26; u <= uForkEnd + 32; u++) {
    const flare = smoothstep(uForkEnd - 26, uForkEnd - 10, u) * (1 - smoothstep(uForkEnd + 2, uForkEnd + 32, u));
    const dw = dualWallRows[(u + canyonLength) % canyonLength];
    dw.leftHalfWidth += flare * 5.2;
    dw.leftPos.addScaledVector(dw.riverRight2D, -flare * 5.2);
  }
  pushRingShelf(-1, uJump1, uArch0, 5.3, 'mr_inner_mesa', undefined, {
    halfWidth: 7.8,
    holdSpan: 12,
    taperSpan: 26,
  });

  // 4. Inner Mesa -> Outer Wall Climbing Natural Sandstone Arch
  appendBridgeSegment(
    pts,
    innerWallPos[uArch0],
    ringTang[uArch0],
    outerWallPos[uArch1],
    ringTang[uArch1],
    uArch0,
    uArch1,
    {
      tag: 'mr_climb_arch',
      style: 'rock_arch',
      role: 'mandatory_crossing',
      fromSide: -1,
      toSide: 1,
      deckHalfWidth: 3.3,
      midVerticalOffset: 3.0,
    }
  );

  // 5. Outer Wall Climbing Gallery -> Side-Cove Rope Suspension Bridge (Lap 2/3 Collapse!) -> Final Rim Descent!
  pushRingShelf(1, uArch1, uAt(0.73), 5.2, 'mr_outer_climb');
  pushRingShelf(1, uAt(0.73), uCove0, 5.0, 'mr_outer_gallery', {
    tag: 'mr_cliff_gallery',
    style: 'gallery',
  });
  appendBridgeSegment(
    pts,
    outerWallPos[uCove0],
    ringTang[uCove0],
    outerWallPos[uCove1],
    ringTang[uCove1],
    uCove0,
    uCove1,
    {
      tag: 'mr_cove_rope',
      style: 'rope_suspension',
      role: 'mandatory_crossing',
      fromSide: 1,
      toSide: 1,
      deckHalfWidth: 3.1,
      midVerticalOffset: -1.7,
    }
  );
  pushRingShelf(1, uCove1, canyonLength - 1, 5.4, 'mr_outer_finish');

  // Build Alt Branch: Central Mesa Core-Bore Crystal Tunnel Shortcut (cuts straight across the chord through the central mesa!)
  const altBuilder = (mainSamples: PathSample[], totalLength: number) => {
    const sSplit = Math.round(totalLength * 0.305);
    const sWiden = sSplit - 36;
    const sMerge = Math.round(totalLength * 0.545);
    const sTunnelStart = sSplit + 18;
    const sTunnelEnd = sMerge - 18;
    const portalPeel = 13.8;
    const psEntry = mainSamples[sTunnelStart];
    const psExit = mainSamples[sTunnelEnd];
    // Offset both tunnel mouths 13.8m LEFT into the mesa cliff wall so the alt tunnel collar NEVER encroaches on main!
    const pEntry = psEntry.trailPos.clone().addScaledVector(psEntry.right2D, -portalPeel);
    const tEntry = psEntry.tangent2D.clone();
    const pExit = psExit.trailPos.clone().addScaledVector(psExit.right2D, -portalPeel);
    const tExit = psExit.tangent2D.clone();

    // Control handle pulls chord cleanly inward through the solid central mesa core!
    const chordDist = Math.hypot(pExit.x - pEntry.x, pExit.z - pEntry.z);
    const handle = chordDist * 0.36;
    // Slight inward bend toward (0,0) so it stays strictly inside the central sandstone massif
    const inDir0 = new THREE.Vector3(-pEntry.x, 0, -pEntry.z).normalize();
    const inDir1 = new THREE.Vector3(-pExit.x, 0, -pExit.z).normalize();
    const m0 = tEntry.clone().multiplyScalar(0.55).addScaledVector(inDir0, 0.45).normalize().multiplyScalar(handle);
    const m1 = tExit.clone().multiplyScalar(0.55).addScaledVector(inDir1, -0.45).normalize().multiplyScalar(handle);

    // The Hermite's pace varies 0.3-1.5 m per unit of u: walk it by arc length so the bore is ridden at an even pace
    const HERMITE_STEPS = 256;
    const hermiteArc = new Float64Array(HERMITE_STEPS + 1);
    let hPrev = evalHermite(pEntry, m0, pExit, m1, 0);
    for (let k = 1; k <= HERMITE_STEPS; k++) {
      const hp = evalHermite(pEntry, m0, pExit, m1, k / HERMITE_STEPS);
      hermiteArc[k] = hermiteArc[k - 1] + Math.hypot(hp.x - hPrev.x, hp.z - hPrev.z);
      hPrev = hp;
    }
    const hermiteUAt = (frac: number): number => {
      const target = frac * hermiteArc[HERMITE_STEPS];
      let k = 1;
      while (k < HERMITE_STEPS && hermiteArc[k] < target) k++;
      const seg = hermiteArc[k] - hermiteArc[k - 1] || 1;
      return (k - 1 + Math.max(0, Math.min(1, (target - hermiteArc[k - 1]) / seg))) / HERMITE_STEPS;
    };

    const altSamples: PathSample[] = mainSamples.map((ps) => ({ ...ps, trailPos: ps.trailPos.clone() }));

    for (let s = sWiden; s <= sMerge; s++) {
      if (s < sTunnelStart) {
        // Peel smoothly LEFT (inward toward the mesa cliff face) from main's line into the portal mouth
        const peel = smoothstep(sWiden, sTunnelStart, s) * portalPeel;
        const psM = mainSamples[s];
        const p = psM.trailPos.clone().addScaledVector(psM.right2D, -peel);
        altSamples[s] = {
          ...psM,
          trailPos: p,
          halfWidth: 4.5,
          leftBound: 'wall',
          rightBound: 'wall',
          wallSide: -1,
        };
      } else if (s <= sTunnelEnd) {
        const u = (s - sTunnelStart) / Math.max(1, sTunnelEnd - sTunnelStart);
        const pos = evalHermite(pEntry, m0, pExit, m1, hermiteUAt(u));
        pos.y = lerp(pEntry.y, pExit.y, u);
        altSamples[s] = {
          ...mainSamples[s],
          trailPos: pos,
          ledgeY: pos.y,
          halfWidth: 4.5,
          wallSide: 0,
          leftBound: 'wall',
          rightBound: 'wall',
          onBridge: null,
          bridgeU: 0,
        };
      } else {
        // Rejoin smoothly from the mesa cliff exit back onto the main lake-rim shelf
        const peel = (1 - smoothstep(sTunnelEnd, sMerge, s)) * portalPeel;
        const psM = mainSamples[s];
        const p = psM.trailPos.clone().addScaledVector(psM.right2D, -peel);
        altSamples[s] = {
          ...psM,
          trailPos: p,
          halfWidth: 4.5,
          leftBound: 'wall',
          rightBound: 'wall',
          wallSide: -1,
        };
      }
    }
    // Recompute alt tangents, slopes & curvature cleanly across [sWiden..sMerge]
    for (let s = sWiden; s <= sMerge; s++) {
      const a = altSamples[Math.max(0, s - 3)].trailPos;
      const b = altSamples[Math.min(totalLength, s + 3)].trailPos;
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const tl = Math.hypot(tx, tz) || 1;
      const tang = new THREE.Vector3(tx / tl, 0, tz / tl);
      const right = new THREE.Vector3(-tang.z, 0, tang.x);
      const yA = altSamples[Math.max(0, s - 1)].ledgeY;
      const yB = altSamples[Math.min(totalLength, s + 1)].ledgeY;
      // World metres per unit s, measured: the bore's chord runs shorter than main's s span and the Hermite's pace
      // along it is uneven, and the peels either side run a little longer (see PathSample.arcScale)
      const pA = altSamples[Math.max(0, s - 1)].trailPos;
      const pB = altSamples[Math.min(totalLength, s + 1)].trailPos;
      const arcScale = Math.max(0.45, Math.hypot(pB.x - pA.x, pB.z - pA.z) / (Math.min(totalLength, s + 1) - Math.max(0, s - 1)));
      altSamples[s].tangent2D = tang;
      altSamples[s].right2D = right;
      altSamples[s].arcScale = arcScale;
      altSamples[s].slopeTan = (yB - yA) / (2 * arcScale);
    }

    const sMidAlt = Math.round((sTunnelStart + sTunnelEnd) * 0.5);
    return {
      altSamples,
      forkZone: { sWidenStart: sWiden, sSplitDecision: sSplit, sMergeEnd: sMerge, forkSide: -1 as const },
      forkBridge: null,
      altRoofs: [{ sStart: sTunnelStart, sEnd: sTunnelEnd, style: 'bore' as RoofStyle }],
      altKickers: [
        {
          id: 0,
          branch: 'alt' as PathBranch,
          sStart: sMidAlt - 12,
          sEnd: sMidAlt - 3,
          length: 9,
          height: 2.1,
          dCenter: 0,
          halfWidth: 3.6,
        },
      ],
      altEncounters: [
        {
          id: 0,
          branch: 'alt' as PathBranch,
          type: 'target_gallery' as const,
          sCenter: sMidAlt + 12,
          hasAerialTarget: true,
          banditCount: 1,
          barrelCount: 2,
          targetCount: 2,
        },
      ],
      altPortals: [
        {
          pos: pEntry.clone(),
          tangent: tEntry.clone(),
          radius: 7.8,
          height: 9.8,
          canyonU: mainSamples[sTunnelStart].canyonU ?? uForkStart,
          canyonSide: -1 as const,
        },
        {
          pos: pExit.clone(),
          tangent: tExit.clone(),
          radius: 7.8,
          height: 9.8,
          canyonU: mainSamples[sTunnelEnd].canyonU ?? uForkEnd,
          canyonSide: -1 as const,
        },
      ],
    };
  };

  return finalizeClosedLoop(
    pts,
    null,
    dualWallRows,
    canyonLength,
    true,
    false,
    'mesa_ring',
    rng,
    theme,
    forgivingGaps,
    [],
    new THREE.Vector3(0, 0, 0),
    mesaCapY,
    altBuilder
  );
}

/* ============================================================================
 * ARCHETYPE 4: CORKSCREW MINE (Plunge Outside, Spiral Up Inside the Cliffs!)
 * ============================================================================ */
function buildCorkscrewMine(
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  variety: SeededRandom
): CircuitBuildResult {
  const canyonLength = 720;
  const spine = createCorridorSpine(canyonLength, rng, noise, theme, {
    pinchUs: [320, 610],
    // West High Rim (u: 95..285 -> y: 242..182)
    yLeftHigh: (u) => lerp(255, 162, clamp(u / canyonLength, 0, 1)),
    // East High/Mid Plunge (u: 350..580 -> y: 146..34)
    yRightHigh: (u) => lerp(235, 112, clamp(u / canyonLength, 0, 1)),
    // West Low->Mid Climbing Mine Gallery (u: 580..185 -> y: 30..162)
    yLeftLow: (u) => lerp(176, 26, clamp((u - 140) / (canyonLength - 220), 0, 1)),
    // East Low Plunge Shelf (u: 355..580 -> y: 122..34)
    yRightLow: (u) => lerp(164, 28, clamp((u - 220) / (canyonLength - 280), 0, 1)),
  });

  const pts: RawPoint[] = [];
  // 1. West High Rim Start/Finish + fast sunlit downhill drop run (u: 95 -> 285)
  appendShelfSegment(pts, spine, -1, 1, 95, 285, 5.2, 'cm_west_high_drop');

  // 2. Massive High Gorge-Crossing Gap Jump (West High u=285, y=194 -> East Low/Mid u=355, y=126)!
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(285, -1, 1),
    spine.wallTangent(285, -1, 1, 1),
    spine.wallPoint(355, 1, 0),
    spine.wallTangent(355, 1, 0, 1),
    285,
    355,
    {
      tag: 'cm_chasm_jump',
      kind: 'gorge_gap',
      ...rollJumpSize(variety, 'gorge_gap', 2.9),
      kickerLength: 9.5,
      minClearSpeed: 22,
      landingHalfWidth: 9.6,
      catchExitHalfWidth: 7.8,
      label: 'ABYSS CHASM JUMP · SEND IT!',
      forgivingGaps,
      fromSide: -1,
      toSide: 1,
    }
  );

  // 3. East Wall Steep Plunge down to the River Floor (u: 355 -> 585, y: 126 -> 32)
  appendShelfSegment(pts, spine, 1, 0, 355, 585, 5.3, 'cm_east_plunge', undefined, {
    halfWidth: 7.8,
    holdSpan: 14,
    taperSpan: 28,
  });

  // 4. River-Level Rope Suspension Horseshoe Bridge (East Low u=585 -> West Low Mine Portal u=585, Lap 2/3 Collapse!)
  const riverApex = appendHairpinConnector(
    pts,
    spine.wallPoint(585, 1, 0),
    spine.wallTangent(585, 1, 0, 1),
    spine.wallPoint(585, -1, 0),
    spine.wallTangent(585, -1, 0, -1),
    585,
    585,
    {
      tag: 'cm_river_rope',
      mode: 'bridge',
      bridgeStyle: 'rope_suspension',
      deckHalfWidth: 3.4,
      apexExtend: 44,
      fromSide: 1,
      toSide: -1,
      midVerticalOffset: -1.5,
    }
  );

  // 5. The Corkscrew Mine Ascent (West Wall u: 585 -> 170, y: 30 -> 170):
  //    Lower half = lantern-lit Rock Tunnel, Upper half = open-window Cliff Gallery overlooking the abyss!
  appendShelfSegment(pts, spine, -1, 0, 585, 395, 4.8, 'cm_lower_mine', {
    tag: 'cm_mine_tunnel',
    style: 'tunnel',
  });
  appendShelfSegment(pts, spine, -1, 0, 395, 175, 5.0, 'cm_upper_gallery', {
    tag: 'cm_mine_gallery',
    style: 'gallery',
  });

  // 6. Banked 180-deg Cliff-Massif Corkscrew Bore Tunnel (West Mid u=175, y=168 -> West High Rim u=95, y=242)!
  //    Curves OUTWARD deep inside the West Mountain massif so it stays 100% underground until bursting into sunlight!
  const entryRow = spine.rows[175];
  appendHairpinConnector(
    pts,
    spine.wallPoint(175, -1, 0),
    spine.wallTangent(175, -1, 0, -1),
    spine.wallPoint(95, -1, 1),
    spine.wallTangent(95, -1, 1, 1),
    175,
    95,
    {
      tag: 'cm_spiral_bore',
      mode: 'bore',
      deckHalfWidth: 4.8,
      apexExtend: 112,
      apexShift: entryRow.riverRight2D.clone().multiplyScalar(-24),
      fromSide: 1,
      toSide: -1,
    }
  );

  const rMid = spine.rows[585];
  const monoliths: CircuitMonolithDef[] = [
    {
      pos: new THREE.Vector3(
        lerp(rMid.riverCenter.x, riverApex.apex.x, 0.25),
        rMid.riverY - 2,
        lerp(rMid.riverCenter.z, riverApex.apex.z, 0.25)
      ),
      radius: 12.0,
      height: 52,
      baseY: rMid.riverY - 2,
    },
  ];

  return finalizeClosedLoop(
    pts,
    spine,
    spine.dualWallRows,
    canyonLength,
    false,
    true,
    'corkscrew_mine',
    rng,
    theme,
    forgivingGaps,
    monoliths
  );
}

/* ============================================================================
 * ARCHETYPE 5: STUNT BOWL PARK (Compact Multi-Tier Freestyle Amphitheatre)
 * ============================================================================ */
function buildStuntBowl(
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  variety: SeededRandom
): CircuitBuildResult {
  const canyonLength = 660;
  const spine = createCorridorSpine(canyonLength, rng, noise, theme, {
    widthScale: 1.24,
    pinchUs: [190],
    // West High (Start/Finish Bowl & Ramp): u 95..255 -> 148..112
    yLeftHigh: (u) => lerp(158, 92, clamp(u / canyonLength, 0, 1)),
    // East High (Alt Stunt Terrace): u 275..465 -> 126..102
    yRightHigh: (u) => lerp(152, 90, clamp(u / canyonLength, 0, 1)),
    // West Low (Main Speed Groove): u 295..535 -> 78..42
    yLeftLow: (u) => lerp(104, 38, clamp((u - 160) / (canyonLength - 220), 0, 1)),
    // East Low (Step-Up Rhythm Climb!): u 535..220 -> 42..118 (with 2 punchy +4m step-up jumps!)
    yRightLow: (u) => {
      const base = lerp(122, 40, clamp((u - 180) / (canyonLength - 250), 0, 1));
      // Add crisp step-up benches at u = 415 and u = 305 (going upstream: lower u is higher!)
      const step1 = 3.8 * (1 - smoothstep(411, 424, u));
      const step2 = 3.8 * (1 - smoothstep(301, 314, u));
      return base + step1 + step2;
    },
  });

  const pts: RawPoint[] = [];
  // 1. Wide Start/Finish Trick Bowl on West High (u: 95 -> 240)
  appendShelfSegment(pts, spine, -1, 1, 95, 240, 7.6, 'sb_west_bowl');

  // 2. Main Line drops via Tier-Drop Jump aligned straight down West Low Speed Groove (u: 240 -> 352)
  //    (Alt Y-fork peels off at u ~ 215 onto a High Rock Arch -> East High Stunt Terrace!)
  const sbLandRunway = spine.wallPoint(384, -1, 0).sub(spine.wallPoint(352, -1, 0)).setY(0).normalize();
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(240, -1, 1),
    spine.wallTangent(240, -1, 1, 1),
    spine.wallPoint(352, -1, 0),
    spine.wallTangent(352, -1, 0, 1),
    240,
    352,
    {
      tag: 'sb_bowl_drop',
      kind: 'tier_drop',
      ...rollJumpSize(variety, 'tier_drop', 2.2),
      kickerLength: 8.5,
      minClearSpeed: 19,
      landingHalfWidth: 9.6,
      label: 'BOWL DROP-IN!',
      forgivingGaps,
      fromSide: -1,
      toSide: -1,
      landRunwayDir: sbLandRunway,
    }
  );

  // 3. West Low Fast Slickrock Groove (u: 352 -> 535)
  appendShelfSegment(pts, spine, -1, 0, 352, 535, 6.2, 'sb_west_groove', undefined, {
    halfWidth: 9.6,
    holdSpan: 42,
    taperSpan: 28,
  });

  // 4. Wide Banked Amphitheatre Horseshoe Arch around a central hoodoo spire (West Low u=535 -> East Low u=535)
  const bowlApex = appendHairpinConnector(
    pts,
    spine.wallPoint(535, -1, 0),
    spine.wallTangent(535, -1, 0, 1),
    spine.wallPoint(535, 1, 0),
    spine.wallTangent(535, 1, 0, -1),
    535,
    535,
    {
      tag: 'sb_amphitheatre_turn',
      mode: 'bridge',
      bridgeStyle: 'rock_arch',
      deckHalfWidth: 4.5,
      apexExtend: 48,
      fromSide: -1,
      toSide: 1,
      midVerticalOffset: 1.6,
    }
  );

  // 5. East Low Rhythm Climb with TWO Multi-Level Step-Up Jumps (u: 535 -> 425 -> 409 -> 315 -> 299 -> 210)!
  appendShelfSegment(pts, spine, 1, 0, 535, 425, 5.8, 'sb_east_run1');
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(425, 1, 0),
    spine.wallTangent(425, 1, 0, -1),
    spine.wallPoint(409, 1, 0),
    spine.wallTangent(409, 1, 0, -1),
    425,
    409,
    {
      tag: 'sb_stepup_1',
      kind: 'step_up',
      kickerHeight: 3.1,
      kickerLength: 8.8,
      minClearSpeed: 23,
      landingHalfWidth: 8.8,
      label: 'STEP-UP JUMP · POP!',
      forgivingGaps,
      fromSide: -1,
      toSide: -1,
    }
  );
  appendShelfSegment(pts, spine, 1, 0, 409, 315, 5.6, 'sb_east_run2', undefined, {
    halfWidth: 8.8,
    holdSpan: 24,
    taperSpan: 20,
  });
  appendJumpCrossingSegment(
    pts,
    spine.wallPoint(315, 1, 0),
    spine.wallTangent(315, 1, 0, -1),
    spine.wallPoint(299, 1, 0),
    spine.wallTangent(299, 1, 0, -1),
    315,
    299,
    {
      tag: 'sb_stepup_2',
      kind: 'step_up',
      kickerHeight: 3.1,
      kickerLength: 8.8,
      minClearSpeed: 23,
      landingHalfWidth: 8.8,
      label: 'UPPER STEP-UP · POP!',
      forgivingGaps,
      fromSide: -1,
      toSide: -1,
    }
  );
  appendShelfSegment(pts, spine, 1, 0, 299, 210, 5.6, 'sb_east_run3', undefined, {
    halfWidth: 8.8,
    holdSpan: 24,
    taperSpan: 20,
  });

  // 6. Climbing Rope Suspension Bridge Turnaround (East Low u=210, y=126 -> West High Start u=95, y=148, Lap 2/3 Collapse!)
  appendHairpinConnector(
    pts,
    spine.wallPoint(210, 1, 0),
    spine.wallTangent(210, 1, 0, -1),
    spine.wallPoint(95, -1, 1),
    spine.wallTangent(95, -1, 1, 1),
    210,
    95,
    {
      tag: 'sb_sky_rope',
      mode: 'bridge',
      bridgeStyle: 'rope_suspension',
      deckHalfWidth: 3.4,
      apexExtend: 76,
      fromSide: -1,
      toSide: -1,
      midVerticalOffset: -1.4,
    }
  );

  // Mark East High shelf active for the Alt High-Line Stunt Terrace!
  spine.markShelf(1, 1, 290, 445, 5.8);
  // Widen West High bowl slightly at fork entrance
  for (let u = 178; u <= 222; u++) {
    const flare = smoothstep(178, 210, u) * (1 - smoothstep(212, 222, u)) * 5.2;
    spine.dualWallRows[u].leftExtraOuterWidth = flare;
  }

  // Alt Branch: High Sky-Bridge from West High Bowl -> East High Stunt Terrace -> Descent Arch back into West Low Groove!
  const altBuilder = (mainSamples: PathSample[], totalLength: number) => {
    // Locate s near u=212 (start) and u=495 (merge) on main
    let sSplit = 120;
    let sMerge = 420;
    for (let s = 30; s < totalLength * 0.5; s++) {
      if ((mainSamples[s].canyonU ?? 0) >= 210 && mainSamples[s].tier === 1) {
        sSplit = s;
        break;
      }
    }
    for (let s = sSplit + 80; s < totalLength * 0.7; s++) {
      if ((mainSamples[s].canyonU ?? 0) >= 490 && mainSamples[s].canyonSide !== 1) {
        sMerge = s;
        break;
      }
    }
    const sWiden = Math.max(40, sSplit - 32);
    const sBrStart = sSplit + 6;
    const sBrEnd = sBrStart + 76;
    const sDropStart = Math.max(sBrEnd + 70, sMerge - 78);

    const altSamples: PathSample[] = mainSamples.map((ps) => ({ ...ps, trailPos: ps.trailPos.clone() }));
    const pBr0 = mainSamples[sBrStart].trailPos.clone().addScaledVector(mainSamples[sBrStart].right2D, 6.0);
    const tBr0 = mainSamples[sBrStart].tangent2D.clone();
    const pBr1 = spine.wallPoint(295, 1, 1);
    const tBr1 = spine.wallTangent(295, 1, 1, 1);
    const pTerrEnd = spine.wallPoint(435, 1, 1);
    const tTerrEnd = spine.wallTangent(435, 1, 1, 1);
    const pMerge = mainSamples[sMerge].trailPos.clone();
    const tMerge = mainSamples[sMerge].tangent2D.clone();

    const brH = Math.hypot(pBr1.x - pBr0.x, pBr1.z - pBr0.z) * 0.44;
    const dropH = Math.hypot(pMerge.x - pTerrEnd.x, pMerge.z - pTerrEnd.z) * 0.44;

    const forkBridge: BridgeDef = {
      id: 0,
      branch: 'alt',
      style: 'rock_arch',
      role: 'optional_fork',
      sStart: sBrStart,
      sEnd: sBrEnd,
      fromSide: -1,
      toSide: 1,
      deckHalfWidth: 3.2,
      midVerticalOffset: 2.8,
    };

    const dropBridge: BridgeDef = {
      id: 0,
      branch: 'alt',
      style: 'rope_suspension',
      role: 'optional_fork',
      sStart: sDropStart,
      sEnd: sMerge,
      fromSide: 1,
      toSide: -1,
      deckHalfWidth: 3.2,
      midVerticalOffset: -1.8,
    };

    for (let s = sWiden; s <= sMerge; s++) {
      if (s < sBrStart) {
        const peel = smoothstep(sWiden, sBrStart, s) * 6.0;
        const psM = mainSamples[s];
        altSamples[s] = {
          ...psM,
          trailPos: psM.trailPos.clone().addScaledVector(psM.right2D, peel),
        };
      } else if (s <= sBrEnd) {
        const u = (s - sBrStart) / Math.max(1, sBrEnd - sBrStart);
        const pos = evalHermite(
          pBr0,
          tBr0.clone().multiplyScalar(brH),
          pBr1,
          tBr1.clone().multiplyScalar(brH),
          u
        );
        pos.y = lerp(pBr0.y, pBr1.y, u) + bridgeVerticalCurve('rock_arch', 2.8, u);
        altSamples[s] = {
          ...mainSamples[s],
          trailPos: pos,
          ledgeY: pos.y,
          halfWidth: 3.2 * (1 - Math.sin(Math.PI * u) * 0.14),
          wallSide: 0,
          leftBound: 'drop',
          rightBound: 'drop',
          onBridge: forkBridge,
          bridgeU: u,
          tier: 1,
        };
      } else if (s <= sDropStart) {
        const u = (s - sBrEnd) / Math.max(1, sDropStart - sBrEnd);
        const uCanyon = lerp(295, 435, u);
        const pos = spine.wallPoint(uCanyon, 1, 1);
        altSamples[s] = {
          ...mainSamples[s],
          trailPos: pos,
          ledgeY: pos.y,
          halfWidth: 5.8,
          wallSide: 1,
          leftBound: 'drop',
          rightBound: 'wall',
          onBridge: null,
          bridgeU: 0,
          canyonU: uCanyon,
          tier: 1,
        };
      } else {
        const u = (s - sDropStart) / Math.max(1, sMerge - sDropStart);
        const pos = evalHermite(
          pTerrEnd,
          tTerrEnd.clone().multiplyScalar(dropH),
          pMerge,
          tMerge.clone().multiplyScalar(dropH),
          u
        );
        pos.y = lerp(pTerrEnd.y, pMerge.y, u) + bridgeVerticalCurve('rope_suspension', -1.8, u);
        altSamples[s] = {
          ...mainSamples[s],
          trailPos: pos,
          ledgeY: pos.y,
          halfWidth: 3.2,
          wallSide: 0,
          leftBound: 'railing',
          rightBound: 'railing',
          onBridge: dropBridge,
          bridgeU: u,
          tier: 0,
        };
      }
    }

    for (let s = sWiden; s <= sMerge; s++) {
      const a = altSamples[Math.max(0, s - 3)].trailPos;
      const b = altSamples[Math.min(totalLength, s + 3)].trailPos;
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const tl = Math.hypot(tx, tz) || 1;
      const tang = new THREE.Vector3(tx / tl, 0, tz / tl);
      const right = new THREE.Vector3(-tang.z, 0, tang.x);
      // The Sky Terrace is laid out on main's s but runs much further: world metres per unit s (see PathSample)
      const pA = altSamples[Math.max(0, s - 1)].trailPos;
      const pB = altSamples[Math.min(totalLength, s + 1)].trailPos;
      const arcScale = Math.max(0.45, Math.hypot(pB.x - pA.x, pB.z - pA.z) / (Math.min(totalLength, s + 1) - Math.max(0, s - 1)));
      altSamples[s].tangent2D = tang;
      altSamples[s].right2D = right;
      altSamples[s].arcScale = arcScale;
      altSamples[s].slopeTan =
        ((altSamples[Math.min(totalLength, s + 1)].ledgeY - altSamples[Math.max(0, s - 1)].ledgeY) * 0.5) / arcScale;
    }

    const sTerrMid = Math.round((sBrEnd + sDropStart) * 0.5);
    return {
      altSamples,
      forkZone: { sWidenStart: sWiden, sSplitDecision: sSplit, sMergeEnd: sMerge, forkSide: 1 as const },
      forkBridge,
      altExtraBridges: [dropBridge],
      altRoofs: [],
      altKickers: [
        {
          id: 0,
          branch: 'alt' as PathBranch,
          sStart: sTerrMid - 14,
          sEnd: sTerrMid - 4,
          length: 10,
          height: 3.1,
          dCenter: 0,
          halfWidth: 4.0,
        },
      ],
      altEncounters: [
        {
          id: 0,
          branch: 'alt' as PathBranch,
          type: 'target_gallery' as const,
          sCenter: sTerrMid + 14,
          hasAerialTarget: true,
          banditCount: 1,
          barrelCount: 1,
          targetCount: 2,
        },
      ],
      altPortals: [],
    };
  };

  const rMid = spine.rows[535];
  const monoliths: CircuitMonolithDef[] = [
    {
      pos: new THREE.Vector3(
        lerp(rMid.riverCenter.x, bowlApex.apex.x, 0.22),
        rMid.riverY - 2,
        lerp(rMid.riverCenter.z, bowlApex.apex.z, 0.22)
      ),
      radius: 15.0,
      height: 62,
      baseY: rMid.riverY - 2,
    },
  ];

  return finalizeClosedLoop(
    pts,
    spine,
    spine.dualWallRows,
    canyonLength,
    false,
    true,
    'stunt_bowl',
    rng,
    theme,
    forgivingGaps,
    monoliths,
    undefined,
    undefined,
    altBuilder
  );
}

/** Main entry point: builds any of the 5 multi-level canyon circuit archetypes. */
export function buildCircuitPath(
  archetype: CircuitArchetype,
  rng: SeededRandom,
  noise: SimplexNoise,
  theme: CanyonTheme,
  forgivingGaps: boolean,
  /** Separate stream for per-seed jump sizing, so the rest of the circuit draws the same numbers as before. */
  variety: SeededRandom
): CircuitBuildResult {
  switch (archetype) {
    case 'stacked_gorge':
      return buildStackedGorge(rng, noise, theme, forgivingGaps, variety);
    case 'figure_eight':
      return buildFigureEight(rng, noise, theme, forgivingGaps, variety);
    case 'mesa_ring':
      return buildMesaRing(rng, noise, theme, forgivingGaps, variety);
    case 'corkscrew_mine':
      return buildCorkscrewMine(rng, noise, theme, forgivingGaps, variety);
    case 'stunt_bowl':
      return buildStuntBowl(rng, noise, theme, forgivingGaps, variety);
  }
}
