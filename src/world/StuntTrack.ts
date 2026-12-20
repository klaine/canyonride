import * as THREE from 'three';
import type { PathBranch } from './CanyonPath';

export type StuntKind = 'death_loop' | 'corkscrew';

/**
 * A 3D gravity-defying stunt structure anchored cleanly to a straight or gently curved span of trail.
 * Both `death_loop` (360-deg vertical helical loop) and `corkscrew` (360-deg axial barrel-roll ribbon)
 * enter at `sStart` and exit at `sEnd` with exact C1 horizontal tangent & upright normal match.
 */
export interface StuntDef {
  id: number;
  kind: StuntKind;
  branch: PathBranch;
  sStart: number;
  sEnd: number;
  /** World-space origin on trail centerline at sStart. */
  anchorPos: THREE.Vector3;
  /** Unit horizontal forward vector from sStart -> sEnd. */
  forward: THREE.Vector3;
  /** Unit horizontal right vector perpendicular to forward. */
  right: THREE.Vector3;
  /** Vertical elevation delta from sStart to sEnd (m). */
  deltaY: number;
  /** World horizontal distance between sStart and sEnd (m). */
  spanLength: number;
  /** True 3D curve length riders traverse from u=0 to u=1 (m). */
  arcLength: number;
  /** Loop radius (11..13.5m) or corkscrew helix radius (4.0..5.2m). */
  radius: number;
  /**
   * Signed lateral offset (m, along `right`) for `death_loop` so entry & exit decks clear cleanly
   * side-by-side (pushed toward the open gorge side to avoid cliff intrusion), or twist direction (±1) for `corkscrew`.
   */
  latShift: number;
  /** Smooth vertical arch lift (m, along chord normal) so entry/loop/exit & rolled edges clear sloped/convex terrain. */
  archLift?: number;
  /** Smooth lateral bias toward the open gorge side (m, along `right`) to clear cliff walls on curved spans & corkscrews. */
  gorgeBias?: number;
  /** Deck half-width (m). */
  halfWidth: number;
  /** Minimum entry speed (m/s) recommended to hold centrifugal stickiness through the inverted apex. */
  minEntrySpeed: number;
  /** Whether a lower/side bypass strip exists (always true in forgivingGaps mode). */
  hasBypass: boolean;
  /** Which side (-1 left, +1 right) the optional bypass lane runs on. */
  bypassSide: -1 | 1;
  label: string;
}

/** Grounded canyon speed-boost strip (mine-rail launch track or geothermal jet bed) before uphill stunts & step-ups. */
export interface BoostPadDef {
  id: number;
  branch: PathBranch;
  sStart: number;
  sEnd: number;
  dCenter: number;
  halfWidth: number;
  /** Target cruise/launch speed (m/s) accelerated toward while riding the strip. */
  targetSpeed: number;
  style: 'rail_boost' | 'steam_jet';
}

export interface StuntFrame {
  /** World-space deck point at normalized progress u in [0..1] and lateral offset d (m). */
  pos: THREE.Vector3;
  /** Unit forward tangent along the stunt deck. */
  tangent: THREE.Vector3;
  /** Unit deck surface normal pointing toward rider's head (inward toward loop/helix center when inverted). */
  normal: THREE.Vector3;
  /** Unit lateral right vector across the deck (`tangent x normal` sign-consistent with rider right). */
  binormal: THREE.Vector3;
  /** Signed normal curvature (1/m) along the deck normal (positive = concave upward / centripetal pinning!). */
  curvatureN: number;
  /** True when the deck is inverted enough that stalling causes centrifugal detach. */
  isInverted: boolean;
  /** Normalized loop angle in radians [0..2*PI] during the stunt arc. */
  phaseRad: number;
  /** Local 3D arc-length rate |dp/du| (m per unit u) for exact constant-speed parametric stepping. */
  dsDu: number;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function smootherstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function smootherstepDeriv(e0: number, e1: number, x: number): number {
  const span = Math.max(1e-5, e1 - e0);
  const t = Math.max(0, Math.min(1, (x - e0) / span));
  if (t <= 0 || t >= 1) return 0;
  return (30 * t * t * (1 - t) * (1 - t)) / span;
}

/**
 * Evaluates the exact C1 3D deck centerline + orthonormal Frenet frame `(tangent, normal, binormal)`
 * for a `death_loop` or `corkscrew` at normalized arc parameter `u in [0..1]` and lateral deck offset `d`.
 *
 * Coordinate convention:
 * - `forward` = horizontal unit entry→exit axis
 * - `right`   = horizontal unit right axis (`forward × worldUp`)
 * - `up`      = `(0, 1, 0)`
 */
/** An empty frame for `evalStuntFrame` to fill. */
export function createStuntFrame(): StuntFrame {
  return {
    pos: new THREE.Vector3(),
    tangent: new THREE.Vector3(),
    normal: new THREE.Vector3(),
    binormal: new THREE.Vector3(),
    curvatureN: 0,
    isInverted: false,
    phaseRad: 0,
    dsDu: 0,
  };
}

export function evalStuntFrame(stunt: StuntDef, uRaw: number, d = 0, out: StuntFrame = createStuntFrame()): StuntFrame {
  const u = Math.max(0, Math.min(1, uRaw));
  const { anchorPos, forward, right, deltaY, spanLength, radius, latShift } = stunt;

  // Orthonormal chord frame (T0, N0, right) tilted to match the trail's entry->exit slope so
  // loops & corkscrews stay strictly above the sloped canyon shelf on both steep descents and climbs!
  const chord3D = Math.max(12, Math.hypot(spanLength, deltaY));
  const cosT = spanLength / chord3D;
  const sinT = deltaY / chord3D;
  const t0x = forward.x * cosT;
  const t0y = sinT;
  const t0z = forward.z * cosT;
  const n0x = -forward.x * sinT;
  const n0y = cosT;
  const n0z = -forward.z * sinT;

  if (stunt.kind === 'death_loop') {
    // Three seamless C1 segments in the chord-aligned (T0, N0, right) frame:
    // 1) Entry ramp (0..leadIn) rising smoothly by archLift
    // 2) Full 360-deg vertical loop (circumference = 2*PI*R) anchored at along = leadIn,
    //    shifting laterally toward the open gorge side (gorgeBias -> latShift)
    // 3) Exit S-curve (leadOut) returning smoothly from latShift -> 0 and archLift -> 0 onto p1
    const leadIn = Math.min(chord3D * 0.42, Math.max(8, chord3D * 0.32));
    const leadOut = Math.max(1, chord3D - leadIn);
    const loopCirc = Math.PI * 2 * radius;
    const totalL = leadIn + loopCirc + leadOut;
    const dist = u * totalL;
    const archLift = stunt.archLift ?? 0.55;
    const gorgeBias = stunt.gorgeBias ?? 0;

    let along: number;
    let lift: number;
    let lat: number;
    let dAlongDs: number;
    let dLiftDs: number;
    let dLatDs: number;
    let curvatureN = 0;
    let phaseRad = 0;

    if (dist < leadIn) {
      const f = dist / leadIn;
      along = dist;
      lift = archLift * smootherstep(0, 1, f);
      lat = gorgeBias * smootherstep(0, 1, f);
      dAlongDs = 1;
      dLiftDs = (archLift * smootherstepDeriv(0, 1, f)) / leadIn;
      dLatDs = (gorgeBias * smootherstepDeriv(0, 1, f)) / leadIn;
      curvatureN = 0;
    } else if (dist <= leadIn + loopCirc) {
      const sLoop = dist - leadIn;
      const frac = sLoop / loopCirc;
      phaseRad = frac * Math.PI * 2;
      const sinP = Math.sin(phaseRad);
      const cosP = Math.cos(phaseRad);
      along = leadIn + radius * sinP;
      lift = archLift + radius * (1 - cosP);
      lat = gorgeBias + (latShift - gorgeBias) * smootherstep(0, 1, frac);

      dAlongDs = cosP;
      dLiftDs = sinP;
      dLatDs = ((latShift - gorgeBias) * smootherstepDeriv(0, 1, frac)) / loopCirc;
      // Smooth curvature ramp right at loop entry/exit lips so suspension & centrifugal load ease in cleanly
      const lipEnv = smoothstep(0, 0.06, frac) * (1 - smoothstep(0.94, 1.0, frac));
      curvatureN = (1 / radius) * (0.45 + 0.55 * lipEnv);
    } else {
      const sExit = dist - leadIn - loopCirc;
      const f = sExit / leadOut;
      phaseRad = Math.PI * 2;
      along = leadIn + sExit;
      lift = archLift * (1 - smootherstep(0, 1, f));
      lat = latShift * (1 - smootherstep(0, 1, f));
      dAlongDs = 1;
      dLiftDs = (-archLift * smootherstepDeriv(0, 1, f)) / leadOut;
      dLatDs = (-latShift * smootherstepDeriv(0, 1, f)) / leadOut;
      curvatureN = 0;
    }

    const dsDu = totalL * Math.max(0.5, Math.hypot(dAlongDs, dLiftDs, dLatDs));

    const tangent = out.tangent.set(
      t0x * dAlongDs + n0x * dLiftDs + right.x * dLatDs,
      t0y * dAlongDs + n0y * dLiftDs,
      t0z * dAlongDs + n0z * dLiftDs + right.z * dLatDs
    ).normalize();

    // Analytic loop deck normal: starts N0 at phi=0, rotates smoothly through -T0 -> -N0 (apex!) -> +T0 -> +N0
    const sinP = Math.sin(phaseRad);
    const cosP = Math.cos(phaseRad);
    const rawNormal = out.normal.set(
      -t0x * sinP + n0x * cosP,
      -t0y * sinP + n0y * cosP,
      -t0z * sinP + n0z * cosP
    );
    // Gram-Schmidt orthogonalize normal against true tangent so (tangent, normal, binormal) is strictly orthonormal!
    rawNormal.addScaledVector(tangent, -rawNormal.dot(tangent)).normalize();
    const binormal = out.binormal.crossVectors(tangent, rawNormal).normalize();

    out.pos.set(
      anchorPos.x + t0x * along + n0x * lift + right.x * lat + binormal.x * d,
      anchorPos.y + t0y * along + n0y * lift + binormal.y * d,
      anchorPos.z + t0z * along + n0z * lift + right.z * lat + binormal.z * d
    );

    out.curvatureN = curvatureN;
    out.isInverted = rawNormal.y < -0.15;
    out.phaseRad = phaseRad;
    out.dsDu = dsDu;
    return out;
  }

  // --- CORKSCREW (360-deg axial barrel-roll helix ribbon) ---
  const twistSign = latShift >= 0 ? 1 : -1;
  const rollFrac = smootherstep(0.06, 0.94, u);
  const roll = rollFrac * Math.PI * 2 * twistSign;
  const dRollDu = smootherstepDeriv(0.06, 0.94, u) * Math.PI * 2 * twistSign;
  const archLift = stunt.archLift ?? 2.05;
  const aUp = smootherstep(0.0, 0.26, u);
  const aDown = 1 - smootherstep(0.74, 1.0, u);
  const archEnv = aUp * aDown;
  const dArchEnvDu =
    smootherstepDeriv(0.0, 0.26, u) * aDown - aUp * smootherstepDeriv(0.74, 1.0, u);
  const gorgeBias = stunt.gorgeBias ?? twistSign * radius * 0.72;
  const sUp = smootherstep(0.0, 0.24, u);
  const sDown = 1 - smootherstep(0.76, 1.0, u);
  const gorgeEnv = sUp * sDown;
  const dGorgeEnvDu =
    smootherstepDeriv(0.0, 0.24, u) * sDown - sUp * smootherstepDeriv(0.76, 1.0, u);

  const along = u * chord3D;
  const lat = gorgeBias * gorgeEnv + radius * Math.sin(roll);
  const lift = archLift * archEnv + radius * (1 - Math.cos(roll));

  const dAlongDu = chord3D;
  const dLatDu = gorgeBias * dGorgeEnvDu + radius * Math.cos(roll) * dRollDu;
  const dLiftDu = archLift * dArchEnvDu + radius * Math.sin(roll) * dRollDu;

  const tangent = out.tangent.set(
    t0x * dAlongDu + n0x * dLiftDu + right.x * dLatDu,
    t0y * dAlongDu + n0y * dLiftDu,
    t0z * dAlongDu + n0z * dLiftDu + right.z * dLatDu
  ).normalize();

  // Normal points radially inward toward the corkscrew axis as roll spins 0 -> 2*PI!
  const sinR = Math.sin(roll);
  const cosR = Math.cos(roll);
  const rawNormal = out.normal.set(
    -right.x * sinR + n0x * cosR,
    n0y * cosR,
    -right.z * sinR + n0z * cosR
  );
  rawNormal.addScaledVector(tangent, -rawNormal.dot(tangent)).normalize();
  const binormal = out.binormal.crossVectors(tangent, rawNormal).normalize();

  out.pos.set(
    anchorPos.x + t0x * along + n0x * lift + right.x * lat + binormal.x * d,
    anchorPos.y + t0y * along + n0y * lift + binormal.y * d,
    anchorPos.z + t0z * along + n0z * lift + right.z * lat + binormal.z * d
  );

  // Centripetal curvature of the helical corkscrew scales with (dRoll/ds)^2 * R
  const speedScale = Math.max(1, Math.hypot(dAlongDu, dLatDu, dLiftDu));
  const omegaPerM = Math.abs(dRollDu) / speedScale;
  const curvatureN = omegaPerM * omegaPerM * radius;

  out.curvatureN = curvatureN;
  out.isInverted = rawNormal.y < -0.15;
  out.phaseRad = Math.abs(roll);
  out.dsDu = speedScale;
  return out;
}

/** Projects a world-space bike entry position onto the stunt's initial parametric coordinates `(u, d)`. */
export function projectStuntEntry(
  stunt: StuntDef,
  worldPos: THREE.Vector3
): { u: number; d: number } {
  const { anchorPos, forward, right, deltaY, spanLength, radius } = stunt;
  const chord3D = Math.max(12, Math.hypot(spanLength, deltaY));
  const cosT = spanLength / chord3D;
  const sinT = deltaY / chord3D;
  const rx = worldPos.x - anchorPos.x;
  const ry = worldPos.y - anchorPos.y;
  const rz = worldPos.z - anchorPos.z;
  const along = Math.max(0, rx * (forward.x * cosT) + ry * sinT + rz * (forward.z * cosT));
  const d = rx * right.x + rz * right.z;
  if (stunt.kind === 'death_loop') {
    const leadIn = Math.min(chord3D * 0.42, Math.max(8, chord3D * 0.32));
    const leadOut = Math.max(1, chord3D - leadIn);
    const totalL = leadIn + Math.PI * 2 * radius + leadOut;
    return {
      u: Math.max(0, Math.min(0.08, along / Math.max(1, totalL))),
      d,
    };
  }
  return {
    u: Math.max(0, Math.min(0.10, along / chord3D)),
    d,
  };
}

/** Envelope weight in [0..1] of `stunt.archLift` at normalized arc parameter `u`. */
export function evalStuntArchWeight(stunt: StuntDef, uRaw: number): number {
  const u = Math.max(0, Math.min(1, uRaw));
  if (stunt.kind === 'death_loop') {
    const chord3D = Math.max(12, Math.hypot(stunt.spanLength, stunt.deltaY));
    const leadIn = Math.min(chord3D * 0.42, Math.max(8, chord3D * 0.32));
    const leadOut = Math.max(1, chord3D - leadIn);
    const loopCirc = Math.PI * 2 * stunt.radius;
    const dist = u * (leadIn + loopCirc + leadOut);
    if (dist < leadIn) {
      return smootherstep(0, 1, dist / leadIn);
    }
    if (dist <= leadIn + loopCirc) return 1;
    return 1 - smootherstep(0, 1, (dist - leadIn - loopCirc) / leadOut);
  }
  return smootherstep(0.0, 0.26, u) * (1 - smootherstep(0.74, 1.0, u));
}

/** Computes accurate 3D arc length of a stunt by numeric integration (called once at world build). */
export function computeStuntArcLength(stunt: StuntDef): number {
  const steps = 96;
  let total = 0;
  let prev = evalStuntFrame(stunt, 0, 0).pos;
  for (let i = 1; i <= steps; i++) {
    const cur = evalStuntFrame(stunt, i / steps, 0).pos;
    total += cur.distanceTo(prev);
    prev = cur;
  }
  return total;
}

const quatBack = new THREE.Vector3();
const quatBasis = new THREE.Matrix4();
const quatRoll = new THREE.Quaternion();

/** Builds a gimbal-free world quaternion from a StuntFrame + optional steering roll angle around tangent. */
export function stuntFrameToQuaternion(
  frame: StuntFrame,
  steerRoll = 0,
  targetQuat = new THREE.Quaternion()
): THREE.Quaternion {
  // DirtBike local axes: +X = right (binormal), +Y = up (normal), -Z = forward (tangent)
  const back = quatBack.copy(frame.tangent).negate();
  const mat = quatBasis.makeBasis(frame.binormal, frame.normal, back);
  targetQuat.setFromRotationMatrix(mat);
  if (Math.abs(steerRoll) > 1e-4) {
    // DirtBike forward is -Z while frame.tangent is +forward; negate angle so right steer leans right into the turn
    const rollQ = quatRoll.setFromAxisAngle(frame.tangent, -steerRoll);
    targetQuat.premultiply(rollQ);
  }
  return targetQuat;
}
