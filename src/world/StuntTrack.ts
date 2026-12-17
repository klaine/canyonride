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
export function evalStuntFrame(stunt: StuntDef, uRaw: number, d = 0): StuntFrame {
  const u = Math.max(0, Math.min(1, uRaw));
  const { anchorPos, forward, right, deltaY, spanLength, radius, latShift } = stunt;

  if (stunt.kind === 'death_loop') {
    // Three seamless segments parameterized by true arc length:
    // 1) Entry straight run (0..leadIn) along lat = 0
    // 2) Full 360-deg vertical loop (circumference = 2*PI*R) smoothly shifting laterally 0 -> latShift
    // 3) Exit S-curve (leadOut) returning smoothly from lat = latShift -> 0 back onto main trail center
    const leadIn = Math.max(10, spanLength * 0.32);
    const leadOut = Math.max(18, spanLength - leadIn);
    const loopCirc = Math.PI * 2 * radius;
    const totalL = leadIn + loopCirc + leadOut;
    const dist = u * totalL;

    let along: number;
    let height: number;
    let lat: number;
    let dAlongDs: number;
    let dHeightDs: number;
    let dLatDs: number;
    let curvatureN = 0;
    let phaseRad = 0;

    if (dist < leadIn) {
      const f = dist / leadIn;
      along = dist;
      height = deltaY * (f * 0.2);
      lat = 0;
      dAlongDs = 1;
      dHeightDs = (deltaY * 0.2) / leadIn;
      dLatDs = 0;
      curvatureN = 0;
    } else if (dist <= leadIn + loopCirc) {
      const sLoop = dist - leadIn;
      const frac = sLoop / loopCirc;
      phaseRad = frac * Math.PI * 2;
      const sinP = Math.sin(phaseRad);
      const cosP = Math.cos(phaseRad);
      const baseH = deltaY * (0.2 + 0.55 * frac);
      along = leadIn + radius * sinP;
      height = baseH + radius * (1 - cosP);
      lat = latShift * smootherstep(0, 1, frac);

      dAlongDs = cosP;
      dHeightDs = sinP + (deltaY * 0.55) / loopCirc;
      dLatDs = (latShift * smootherstepDeriv(0, 1, frac)) / loopCirc;
      // Smooth curvature ramp right at loop entry/exit lips so suspension & centrifugal load ease in cleanly
      const lipEnv = smoothstep(0, 0.06, frac) * (1 - smoothstep(0.94, 1.0, frac));
      curvatureN = (1 / radius) * (0.45 + 0.55 * lipEnv);
    } else {
      const sExit = dist - leadIn - loopCirc;
      const f = sExit / leadOut;
      phaseRad = Math.PI * 2;
      along = leadIn + sExit;
      height = deltaY * (0.75 + 0.25 * f);
      lat = latShift * (1 - smootherstep(0, 1, f));
      dAlongDs = 1;
      dHeightDs = (deltaY * 0.25) / leadOut;
      dLatDs = (-latShift * smootherstepDeriv(0, 1, f)) / leadOut;
      curvatureN = 0;
    }

    const tangent = new THREE.Vector3(
      forward.x * dAlongDs + right.x * dLatDs,
      dHeightDs,
      forward.z * dAlongDs + right.z * dLatDs
    ).normalize();

    // Analytic loop deck normal: starts +Y at phi=0, rotates smoothly through -forward -> -Y (apex!) -> +forward -> +Y
    const rawNormal = new THREE.Vector3(
      -forward.x * Math.sin(phaseRad),
      Math.cos(phaseRad),
      -forward.z * Math.sin(phaseRad)
    );
    // Gram-Schmidt orthogonalize normal against true tangent so (tangent, normal, binormal) is strictly orthonormal!
    rawNormal.addScaledVector(tangent, -rawNormal.dot(tangent)).normalize();
    const binormal = new THREE.Vector3().crossVectors(tangent, rawNormal).normalize();

    const pos = new THREE.Vector3(
      anchorPos.x + forward.x * along + right.x * lat + binormal.x * d,
      anchorPos.y + height + binormal.y * d,
      anchorPos.z + forward.z * along + right.z * lat + binormal.z * d
    );

    return {
      pos,
      tangent,
      normal: rawNormal,
      binormal,
      curvatureN,
      isInverted: rawNormal.y < -0.15,
      phaseRad,
    };
  }

  // --- CORKSCREW (360-deg axial barrel-roll helix ribbon) ---
  const twistSign = latShift >= 0 ? 1 : -1;
  const rollFrac = smootherstep(0.05, 0.95, u);
  const roll = rollFrac * Math.PI * 2 * twistSign;
  const dRollDu = smootherstepDeriv(0.05, 0.95, u) * Math.PI * 2 * twistSign;
  const env = smoothstep(0.02, 0.16, u) * (1 - smoothstep(0.84, 0.98, u));
  const dEnvDu =
    (u > 0.02 && u < 0.16 ? 1 / 0.14 : 0) - (u > 0.84 && u < 0.98 ? 1 / 0.14 : 0);

  const along = u * spanLength;
  const lat = radius * Math.sin(roll) * env;
  const height = deltaY * u + radius * (1 - Math.cos(roll)) * env;

  const dAlongDu = spanLength;
  const dLatDu = radius * (Math.cos(roll) * dRollDu * env + Math.sin(roll) * dEnvDu);
  const dHeightDu = deltaY + radius * (Math.sin(roll) * dRollDu * env + (1 - Math.cos(roll)) * dEnvDu);

  const tangent = new THREE.Vector3(
    forward.x * dAlongDu + right.x * dLatDu,
    dHeightDu,
    forward.z * dAlongDu + right.z * dLatDu
  ).normalize();

  // Normal points radially inward toward the corkscrew axis (0, radius) as roll spins 0 -> 2*PI!
  const rawNormal = new THREE.Vector3(
    -right.x * Math.sin(roll),
    Math.cos(roll),
    -right.z * Math.sin(roll)
  );
  rawNormal.addScaledVector(tangent, -rawNormal.dot(tangent)).normalize();
  const binormal = new THREE.Vector3().crossVectors(tangent, rawNormal).normalize();

  const pos = new THREE.Vector3(
    anchorPos.x + forward.x * along + right.x * lat + binormal.x * d,
    anchorPos.y + height + binormal.y * d,
    anchorPos.z + forward.z * along + right.z * lat + binormal.z * d
  );

  // Centripetal curvature of the helical corkscrew scales with (dRoll/ds)^2 * R
  const speedScale = Math.max(1, Math.hypot(dAlongDu, dLatDu, dHeightDu));
  const omegaPerM = Math.abs(dRollDu) / speedScale;
  const curvatureN = omegaPerM * omegaPerM * radius * env;

  return {
    pos,
    tangent,
    normal: rawNormal,
    binormal,
    curvatureN,
    isInverted: rawNormal.y < -0.15,
    phaseRad: Math.abs(roll),
  };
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

/** Builds a gimbal-free world quaternion from a StuntFrame + optional steering roll angle around tangent. */
export function stuntFrameToQuaternion(
  frame: StuntFrame,
  steerRoll = 0,
  targetQuat = new THREE.Quaternion()
): THREE.Quaternion {
  // DirtBike local axes: +X = right (binormal), +Y = up (normal), -Z = forward (tangent)
  const back = frame.tangent.clone().negate();
  const mat = new THREE.Matrix4().makeBasis(frame.binormal, frame.normal, back);
  targetQuat.setFromRotationMatrix(mat);
  if (Math.abs(steerRoll) > 1e-4) {
    const rollQ = new THREE.Quaternion().setFromAxisAngle(frame.tangent, steerRoll);
    targetQuat.premultiply(rollQ);
  }
  return targetQuat;
}
