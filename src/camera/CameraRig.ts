import * as THREE from 'three';
import { CanyonPath, type StuntDef } from '../world/CanyonPath';
import { BikePhysics } from '../entities/BikePhysics';
import { DirtBike } from '../entities/DirtBike';
import type { GliderPhysics } from '../entities/GliderPhysics';
import type { HangGlider } from '../entities/HangGlider';

export type CameraMode = 'third' | 'side' | 'top' | 'first';

export interface ChaseOccluder {
  rayDistance(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number, refS: number, minDist?: number): number;
}

/** Chase occlusion ray starts at the rider's chest, so the bike's own trail bed never counts. */
const CHASE_PIVOT_HEIGHT = 1.2;
/** Lens stays this far in front of whatever blocks the ray (near plane 0.25 plus margin). */
const CHASE_LENS_PAD = 0.35;
const CHASE_MIN_DIST = 0.9;
/** Pull in fast so the lens is out of a deck within a few frames; ease back out slowly so passing posts never pop. */
const CHASE_PULL_IN_RATE = 22;
const CHASE_EASE_OUT_RATE = 1.8;

function smootherstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'third';

  private readonly smoothPos = new THREE.Vector3();
  private readonly smoothLook = new THREE.Vector3();
  private readonly smoothFwd = new THREE.Vector3(0, 0, -1);
  private readonly smoothRelPos = new THREE.Vector3();
  private readonly smoothRelLook = new THREE.Vector3();
  private smoothShoulder = 0.62;
  /** Crane azimuth for Side-Scroller mode: ~0.24 = Left Wall (+right gorge), PI/2 = rear bridge sweep, ~PI-0.24 = Right Wall (-right gorge) */
  private sideTheta = 0.24;
  private smoothSideD = 0;
  private smoothBikeY = 535;
  /** Scroll-controlled distance (in meters) for From Above ('top') camera mode */
  readonly minTopDist = 10.5;
  readonly maxTopDist = 68.0;
  private topTargetDist = 25.0;
  private topSmoothDist = 25.0;
  private topGorgeBias = 1.0;
  private lastRearSweepW = 0;
  private initialized = false;
  private trauma = 0;
  private shakeTime = 0;
  // Smooth stunt showcase transition state (anticipates approach, frames loop/corkscrew, eases smoothly out)
  private stuntBlend = 0;
  private stuntFocus: StuntDef | null = null;
  // Smooth inside-bore ducking weight for Top & Side cameras so carved cliff tunnels stay watertight yet playable
  private boreBlend = 0;

  // Pre-allocated scratch vectors/quaternions (zero per-frame GC churn)
  private readonly tmpCamPos = new THREE.Vector3();
  private readonly tmpLookTarget = new THREE.Vector3();
  private readonly tmpEyePos = new THREE.Vector3();
  private readonly tmpBikeQuat = new THREE.Quaternion();
  private readonly tmpHorizonQuat = new THREE.Quaternion();
  private readonly tmpHorizonMat = new THREE.Matrix4();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpChaseDir = new THREE.Vector3();
  private readonly tmpChaseRight = new THREE.Vector3();
  private readonly tmpDesiredPos = new THREE.Vector3();
  private readonly tmpDesiredLook = new THREE.Vector3();
  private readonly tmpNormalPos = new THREE.Vector3();
  private readonly tmpNormalLook = new THREE.Vector3();
  private readonly tmpStuntPos = new THREE.Vector3();
  private readonly tmpStuntLook = new THREE.Vector3();
  private readonly tmpBorePos = new THREE.Vector3();
  private readonly tmpBoreLook = new THREE.Vector3();
  private readonly tmpOffsetDir = new THREE.Vector3();
  private readonly tmpTargetFwd = new THREE.Vector3();
  private readonly tmpVec = new THREE.Vector3();
  private gliderRollAssist = 0;
  private readonly tmpPivot = new THREE.Vector3();
  private readonly tmpRayDir = new THREE.Vector3();
  /** Metres the chase lens is currently pulled in towards the rider by an obstacle between them. */
  private occludePull = 0;
  private occludeSnap = true;

  /** World ray query (the world's `WorldObstacleIndex`) that keeps the chase lens out of solid props; null = off. */
  occluder: ChaseOccluder | null = null;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.25, 11000);
  }

  /** Solo views only: split-screen panes keep their authored framing. */
  portraitFov = true;

  /** Chase FOVs are vertical, so a portrait phone would see ~30 deg across. Widen until the horizontal view is about 52 deg. */
  private portraitFloor(): number {
    const aspect = this.camera.aspect;
    if (!this.portraitFov || aspect >= 1) return 0;
    return Math.min(92, (2 * Math.atan(Math.tan((52 * Math.PI) / 360) / aspect) * 180) / Math.PI);
  }

  private setCameraLens(near: number, fov: number): void {
    if (this.camera.near !== near || Math.abs(this.camera.fov - fov) > 1e-4) {
      this.camera.near = near;
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  setMode(nextMode: CameraMode): CameraMode {
    if (this.mode !== nextMode) {
      this.mode = nextMode;
      this.initialized = false;
    }
    return this.mode;
  }

  toggleMode(): CameraMode {
    const next: CameraMode =
      this.mode === 'third'
        ? 'side'
        : this.mode === 'side'
          ? 'top'
          : this.mode === 'top'
            ? 'first'
            : 'third';
    return this.setMode(next);
  }

  get topDistance(): number {
    return this.topTargetDist;
  }

  /** True when Side-Scroller camera is sweeping behind the rider on a bridge crossing (edge-on side plane invalid). */
  get isBridgeRearSweep(): boolean {
    return this.mode === 'side' && this.lastRearSweepW > 0.35;
  }

  setTopDistance(distance: number, instant = false): number {
    this.topTargetDist = THREE.MathUtils.clamp(distance, this.minTopDist, this.maxTopDist);
    if (instant) {
      this.topSmoothDist = this.topTargetDist;
    }
    return this.topTargetDist;
  }

  /**
   * Adjusts From Above camera distance using normalized mouse-wheel steps
   * (+wheelSteps zooms out higher above the canyon, -wheelSteps zooms closer to the rider).
   */
  adjustTopDistance(wheelSteps: number): number {
    if (!Number.isFinite(wheelSteps) || Math.abs(wheelSteps) < 1e-4) {
      return this.topTargetDist;
    }
    this.topTargetDist = THREE.MathUtils.clamp(
      this.topTargetDist * Math.exp(wheelSteps * 0.115),
      this.minTopDist,
      this.maxTopDist
    );
    return this.topTargetDist;
  }

  /** Smooth -1..1 wobble (6 to 16 Hz), so shake looks like a mounted camera and is the same at any frame rate. */
  private shakeNoise(channel: number): number {
    const t = this.shakeTime;
    return (
      0.55 * Math.sin(t * 41 + channel * 1.7) +
      0.3 * Math.sin(t * 67 + channel * 4.1) +
      0.15 * Math.sin(t * 103 + channel * 2.3)
    );
  }

  private applyShake(amplitude: number): void {
    this.camera.position.x += this.shakeNoise(1) * amplitude;
    this.camera.position.y += this.shakeNoise(2) * amplitude;
    this.camera.position.z += this.shakeNoise(3) * amplitude;
  }

  addShake(amount: number): void {
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  /** Keeps the camera trembling at least this much for now. */
  tremor(amount: number): void {
    this.trauma = Math.max(this.trauma, amount);
  }

  reset(physics: BikePhysics, path: CanyonPath): void {
    this.initialized = false;
    this.trauma = 0;
    this.stuntBlend = 0;
    this.stuntFocus = null;
    this.boreBlend = 0;
    this.occludePull = 0;
    // The caller sets the new world's index before the next frame; that frame snaps instead of easing.
    this.occluder = null;
    this.occludeSnap = true;
    const ps = path.samplePath(physics.renderS, physics.branch);
    this.smoothShoulder = ps.wallSide === 1 ? -0.62 : 0.62;
    this.sideTheta = ps.wallSide === 1 ? Math.PI - 0.24 : 0.24;
    this.smoothSideD = physics.renderD * 0.45;
    this.topGorgeBias = ps.onBridge ? 0.0 : ps.wallSide === 1 ? -1.0 : 1.0;
    this.topSmoothDist = this.topTargetDist;
    this.smoothFwd.copy(ps.tangent2D).normalize();
    this.smoothBikeY = physics.renderPos.y;
    this.update(0.016, 0, physics, null, path, false);
  }

  /**
   * Computes the target crane azimuth angle for Side-Scroller mode so the camera ALWAYS
   * stays over the open gorge abyss and sweeps smoothly behind the rider across gorge bridges.
   */
  private computeTargetSideTheta(sNow: number, branch: BikePhysics['branch'], path: CanyonPath): number {
    const restLeft = 0.16; // ~9 deg trailing behind perpendicular on Left Wall (+right gorge; rider moves Left -> Right)
    const restRight = Math.PI - 0.16; // ~9 deg trailing behind perpendicular on Right Wall (-right gorge)
    const ps = path.samplePath(sNow, branch);

    // Active bridge crossing: silky crane arc through PI/2 (rear 3/4 bridge vista) to the opposite wall's open gorge!
    if (ps.onBridge) {
      const fromTheta = ps.onBridge.fromSide === -1 ? restLeft : restRight;
      const toTheta = ps.onBridge.toSide === -1 ? restLeft : restRight;
      const u = smootherstep(0.0, 1.0, ps.bridgeU);
      return fromTheta + (toTheta - fromTheta) * u;
    }

    // Proactive anticipation 22m before entering a bridge on the active branch so crane sweep starts smoothly
    for (const br of path.bridges) {
      if (br.branch !== branch) continue;
      const distToStart = path.wrapDelta(br.sStart, sNow);
      if (distToStart > 0 && distToStart <= 22) {
        const preU = smootherstep(22, 0, distToStart) * 0.16;
        const fromTheta = br.fromSide === -1 ? restLeft : restRight;
        const toTheta = br.toSide === -1 ? restLeft : restRight;
        return fromTheta + (toTheta - fromTheta) * preU;
      }
    }

    return ps.wallSide === 1 ? restRight : restLeft;
  }

  /**
   * Computes a smooth 0..1 stunt showcase weight that anticipates approaching Death Loops & Corkscrews
   * ~34m ahead, holds iconic framing through the inverted arc, and begins gliding smoothly back on exit.
   */
  private updateStuntBlend(
    dt: number,
    physics: BikePhysics,
    path: CanyonPath
  ): { blend: number; stunt: StuntDef | null } {
    let targetBlend = 0;
    let activeOrApproach: StuntDef | null = null;

    if (physics.activeStunt) {
      activeOrApproach = physics.activeStunt;
      this.stuntFocus = activeOrApproach;
      const u = THREE.MathUtils.clamp(physics.stuntU, 0, 1);
      if (activeOrApproach.kind === 'death_loop') {
        const rampIn = 0.45 + 0.55 * smootherstep(0.0, 0.22, u);
        const rampOut = 1.0 - 0.72 * smootherstep(0.74, 1.0, u);
        targetBlend = Math.min(rampIn, rampOut);
      } else {
        const rampIn = 0.45 + 0.55 * smootherstep(0.0, 0.16, u);
        const rampOut = 1.0 - 0.72 * smootherstep(0.76, 1.0, u);
        targetBlend = Math.min(rampIn, rampOut);
      }
    } else if (
      physics.branch === 'main' &&
      !physics.offCliff &&
      !physics.isRespawning &&
      path.stunts.length > 0
    ) {
      const sNow = physics.renderS;
      const anticipateDist = 34;
      for (const st of path.stunts) {
        const distAhead = path.isCircuit ? path.wrapDelta(st.sStart, sNow) : st.sStart - sNow;
        if (distAhead > 0 && distAhead <= anticipateDist) {
          if (!physics.isTakingStuntBypass(st, physics.renderD)) {
            const preT = smootherstep(anticipateDist, 0, distAhead);
            targetBlend = preT * 0.46;
            activeOrApproach = st;
            this.stuntFocus = st;
          }
          break;
        }
      }
    }

    if (!this.initialized) {
      this.stuntBlend = targetBlend;
      if (targetBlend <= 0.001) this.stuntFocus = null;
    } else {
      const rising = targetBlend > this.stuntBlend;
      const rate = physics.activeStunt ? (rising ? 3.8 : 2.8) : rising ? 2.8 : 2.4;
      this.stuntBlend += (targetBlend - this.stuntBlend) * (1 - Math.exp(-rate * dt));
      if (!activeOrApproach && this.stuntBlend < 0.002) {
        this.stuntBlend = 0;
        this.stuntFocus = null;
      }
    }

    return { blend: this.stuntBlend, stunt: this.stuntFocus };
  }

  /**
   * Computes a smooth 0..1 weight when the rider is approaching or inside a terrain-carved bore tunnel
   * (`style === 'bore'` or circuit `bore_gallery`) so Top and Side cameras smoothly duck inside the tunnel
   * instead of being occluded by the solid mountainside / watertight tunnel rock shell.
   */
  private updateCarvedBoreBlend(
    dt: number,
    sNow: number,
    branch: BikePhysics['branch'],
    path: CanyonPath
  ): number {
    let target = 0;
    for (const t of path.layout.tunnels) {
      if ((t.branch ?? 'main') !== branch) continue;
      if (t.style !== 'bore' && !(path.isCircuit && t.style === 'bore_gallery')) continue;
      const dStart = path.isCircuit ? path.wrapDelta(sNow, t.sStart) : sNow - t.sStart;
      const dEnd = path.isCircuit ? path.wrapDelta(t.sEnd, sNow) : t.sEnd - sNow;
      if (dStart >= -10 && dEnd >= -10) {
        const wIn = smootherstep(-10, -1.5, dStart);
        const wOut = smootherstep(-10, -1.5, dEnd);
        target = Math.max(target, Math.min(wIn, wOut));
      }
    }
    if (!this.initialized) {
      this.boreBlend = target;
    } else {
      const rate = target > this.boreBlend ? 6.5 : 4.2;
      this.boreBlend += (target - this.boreBlend) * (1 - Math.exp(-rate * dt));
      if (target <= 0.001 && this.boreBlend < 0.002) this.boreBlend = 0;
    }
    return this.boreBlend;
  }

  /** Populates `tmpBorePos` & `tmpBoreLook` with a clean wall-clamped inside-bore follow view. */
  private computeInsideBoreFrame(
    sNow: number,
    physics: BikePhysics,
    path: CanyonPath
  ): void {
    const bikePos = physics.renderPos;
    const ps = path.samplePath(sNow, physics.branch);
    const arcScale = Math.max(0.5, ps.arcScale ?? 1);
    const sBehind = path.advanceS(sNow, -4.15 / arcScale);
    const psBehind = path.samplePath(sBehind, physics.branch);
    const psAhead = path.samplePath(path.advanceS(sNow, 14.5 / arcScale), physics.branch);
    const dropAhead = Math.max(0, ps.ledgeY - psAhead.ledgeY);
    const riseAhead = Math.max(0, psAhead.ledgeY - ps.ledgeY);

    this.tmpBorePos
      .copy(bikePos)
      .addScaledVector(ps.tangent2D, -4.15);
    const rawY = bikePos.y + 1.92 + Math.min(0.8, dropAhead * 0.08) + Math.min(0.6, riseAhead * 0.08);
    // Never clip below the downhill bore floor behind the bike or above the tunnel ceiling
    this.tmpBorePos.y = THREE.MathUtils.clamp(
      rawY,
      psBehind.ledgeY + 1.25,
      Math.max(psBehind.ledgeY + 1.6, Math.min(ps.ledgeY, psBehind.ledgeY) + 4.8)
    );

    // Clamp laterally inside the bore rock walls so curved tunnels never clip the lens
    const lat = this.tmpVec.subVectors(this.tmpBorePos, psBehind.trailPos).dot(psBehind.right2D);
    const maxLat = Math.max(0.5, psBehind.halfWidth - 0.55);
    if (lat < -maxLat) {
      this.tmpBorePos.addScaledVector(psBehind.right2D, -maxLat - lat);
    } else if (lat > maxLat) {
      this.tmpBorePos.addScaledVector(psBehind.right2D, maxLat - lat);
    }

    this.tmpBoreLook
      .copy(bikePos)
      .addScaledVector(ps.tangent2D, 14.0);
    this.tmpBoreLook.y = bikePos.y + 1.35 - Math.min(4.0, dropAhead * 0.28) + Math.min(4.2, riseAhead * 0.52);
  }

  update(
    dt: number,
    elapsed: number,
    physics: BikePhysics,
    bike: DirtBike | null,
    path: CanyonPath,
    isTitleOrbit: boolean
  ): void {
    this.trauma = Math.max(0, this.trauma - dt * 2.2);
    this.shakeTime += dt;
    const shakeAmp = this.trauma * this.trauma;

    if (isTitleOrbit) {
      this.stuntBlend = 0;
      this.stuntFocus = null;
      const ps = path.samplePath(physics.s, physics.branch);
      if (this.mode === 'side') {
        const sway = Math.sin(elapsed * 0.35) * 1.1;
        const fwd = ps.tangent2D;
        const right = ps.right2D;
        const camPos = this.tmpCamPos
          .copy(physics.worldPos)
          .addScaledVector(right, 16.4 + sway * 0.4)
          .addScaledVector(fwd, -2.4 + sway * 0.6);
        camPos.y += 3.2;
        const lookTarget = this.tmpLookTarget
          .copy(physics.worldPos)
          .addScaledVector(fwd, 5.4);
        lookTarget.y += 1.5;

        this.camera.position.copy(camPos);
        this.camera.lookAt(lookTarget);
        this.setCameraLens(0.25, 50);
        this.smoothPos.copy(camPos);
        this.smoothLook.copy(lookTarget);
        this.initialized = true;
        return;
      }

      if (this.mode === 'top') {
        this.topSmoothDist +=
          (this.topTargetDist - this.topSmoothDist) * (1 - Math.exp(-11.5 * dt));
        const dist = this.topSmoothDist;
        const sway = Math.sin(elapsed * 0.28);
        const gorgeSide = ps.wallSide === 1 ? -1 : 1;
        const camPos = this.tmpCamPos
          .copy(physics.worldPos)
          .addScaledVector(ps.tangent2D, -dist * 0.44 + sway * 1.1)
          .addScaledVector(
            ps.right2D,
            gorgeSide * dist * 0.20 + Math.cos(elapsed * 0.22) * 1.1
          );
        camPos.y += dist * 0.86;
        const lookTarget = this.tmpLookTarget
          .copy(physics.worldPos)
          .addScaledVector(ps.tangent2D, dist * 0.28 + 3.4)
          .addScaledVector(ps.right2D, gorgeSide * dist * 0.05);
        lookTarget.y += 0.85;

        this.camera.position.copy(camPos);
        this.camera.lookAt(lookTarget);
        this.setCameraLens(0.25, 54);
        this.smoothPos.copy(camPos);
        this.smoothLook.copy(lookTarget);
        this.initialized = true;
        return;
      }

      const orbitAngle = Math.sin(elapsed * 0.22) * 0.22;
      const psAheadTitle = path.samplePath(path.advanceS(physics.s, 26), physics.branch);
      const titleRise = Math.max(0, psAheadTitle.ledgeY - ps.ledgeY);
      const camPos = this.tmpCamPos
        .copy(physics.worldPos)
        .addScaledVector(ps.tangent2D, -6.4)
        .addScaledVector(ps.right2D, 2.6 + Math.sin(orbitAngle) * 2.0);
      camPos.y += 2.75 + Math.min(1.4, titleRise * 0.14);
      const lookTarget = this.tmpLookTarget
        .copy(physics.worldPos)
        .addScaledVector(ps.tangent2D, 32)
        .addScaledVector(ps.right2D, 8);
      lookTarget.y += Math.min(8.0, titleRise * 0.56) - 3.5 * (1 - Math.min(1, titleRise / 5.5));

      this.camera.position.copy(camPos);
      this.camera.lookAt(lookTarget);
      this.setCameraLens(0.25, 62);
      this.smoothPos.copy(camPos);
      this.smoothLook.copy(lookTarget);
      this.initialized = true;
      return;
    }

    if (this.mode === 'first' && bike) {
      this.lastRearSweepW = 0;
      this.stuntBlend = 0;
      this.stuntFocus = null;
      bike.getHelmetCameraPose(this.tmpEyePos, this.tmpBikeQuat);

      this.camera.position.copy(this.tmpEyePos);
      // Stabilize horizon softly during extreme mid-air flips/spins (disabled on Death Loops/Corkscrews so cockpit flips cleanly!)
      if (!physics.grounded && !physics.activeStunt) {
        const psFirst = path.samplePath(physics.renderS, physics.branch);
        const psFirstAhead = path.samplePath(path.advanceS(physics.renderS, 16), physics.branch);
        this.tmpLookTarget
          .copy(this.tmpEyePos)
          .addScaledVector(psFirst.tangent2D, 16);
        this.tmpLookTarget.y += (psFirstAhead.ledgeY - psFirst.ledgeY) * 0.55 - 0.35;
        this.tmpHorizonMat.lookAt(this.tmpEyePos, this.tmpLookTarget, this.tmpUp);
        this.tmpHorizonQuat.setFromRotationMatrix(this.tmpHorizonMat);
        const devAngle = this.tmpBikeQuat.angleTo(this.tmpHorizonQuat);
        const stuntIntensity = Math.min(1, Math.max(0, (devAngle - 0.42) / 0.95));
        if (stuntIntensity > 0.01) {
          this.tmpBikeQuat.slerp(this.tmpHorizonQuat, stuntIntensity * 0.68);
        }
      }
      this.camera.quaternion.copy(this.tmpBikeQuat);

      if (shakeAmp > 0.001) {
        this.applyShake(shakeAmp * 0.07);
      }
      // Ground chatter reaching the rider's head
      const rumble = physics.roughness * Math.min(1, physics.speed / 24);
      if (rumble > 0.01) {
        this.camera.position.y += this.shakeNoise(5) * rumble * 0.012;
        this.camera.rotateX(this.shakeNoise(6) * rumble * 0.0035);
      }

      const targetFov = 78 + Math.min(1, physics.speed / 34) * 10 + (physics.isOverdrive ? 4.0 : 0);
      const nextFov = this.camera.fov + (targetFov - this.camera.fov) * (1 - Math.exp(-8 * dt));
      this.setCameraLens(0.06, nextFov);
      this.initialized = false;
      return;
    }

    if (this.mode === 'side') {
      this.updateSideScrollerCamera(dt, physics, path, shakeAmp);
      return;
    }

    if (this.mode === 'top') {
      this.lastRearSweepW = 0;
      this.updateTopDownCamera(dt, physics, path, shakeAmp);
      return;
    }

    // 3rd-Person Over-Shoulder Chase Camera (branch- & wallSide-aware, gimbal-free airborne tracking!)
    this.lastRearSweepW = 0;
    const sNow = physics.renderS;
    const bikePos = physics.renderPos;
    const ps = path.samplePath(sNow, physics.branch);
    const aheadS = path.advanceS(sNow, 18);
    const psAhead = path.samplePath(aheadS, physics.branch);

    // Derive horizontal chase heading from actual travel direction so drifting sideways frames the bike's tail swinging out!
    const chaseHeading = physics.travelHeading;
    const headingBlend = physics.grounded ? chaseHeading * 0.56 : physics.headingOffset * 0.24;
    const cosH = Math.cos(headingBlend);
    const sinH = Math.sin(headingBlend);
    const chaseDir = this.tmpChaseDir
      .set(
        ps.tangent2D.x * cosH + ps.right2D.x * sinH,
        0,
        ps.tangent2D.z * cosH + ps.right2D.z * sinH
      )
      .normalize();
    const chaseRight = this.tmpChaseRight.set(-chaseDir.z, 0, chaseDir.x);

    const targetShoulder = ps.wallSide === -1 ? 0.62 : ps.wallSide === 1 ? -0.62 : 0.0;
    this.smoothShoulder += (targetShoulder - this.smoothShoulder) * (1 - Math.exp(-3.0 * dt));

    const roofNow = path.roofAt(sNow, physics.branch);
    const inBore = roofNow !== null && (roofNow.style === 'bore' || roofNow.style === 'bore_gallery');
    const inSlot = roofNow !== null && roofNow.style === 'slot';
    const inHall = roofNow !== null && roofNow.style === 'hall';
    const { blend: sb, stunt: stuntFocus } = this.updateStuntBlend(dt, physics, path);
    const isLoopStunt = stuntFocus?.kind === 'death_loop';
    const dropAhead = Math.max(0, ps.ledgeY - psAhead.ledgeY);
    const dropExtraHeight = inBore ? Math.min(0.8, dropAhead * 0.08) : Math.min(2.6, dropAhead * 0.18);
    const bridgeExtraHeight = ps.onBridge ? 0.38 : 0.0;
    const backDistNormal = inBore
      ? 4.05
      : inHall
        ? 6.45
        : ps.onBridge
          ? 5.55
          : 5.15;
    const stuntBackDist = isLoopStunt ? 11.2 : 8.8;
    const backDist3rd = backDistNormal + sb * (stuntBackDist - backDistNormal);

    const normalPos = this.tmpNormalPos
      .copy(bikePos)
      .addScaledVector(chaseDir, -backDistNormal)
      .addScaledVector(
        chaseRight,
        inBore || inSlot || inHall ? this.smoothShoulder * 0.2 : this.smoothShoulder
      );
    normalPos.y +=
      (inBore ? 1.88 : inHall ? 2.55 : 2.22) +
      dropExtraHeight +
      bridgeExtraHeight +
      Math.min(0.7, Math.max(0, psAhead.ledgeY - ps.ledgeY) * 0.1);

    const riseAhead = Math.max(0, psAhead.ledgeY - ps.ledgeY);
    const normalLook = this.tmpNormalLook
      .copy(bikePos)
      .addScaledVector(chaseDir, 14.5)
      .addScaledVector(chaseRight, this.smoothShoulder * 0.55);
    normalLook.y +=
      (inHall ? 2.85 : 1.35) - Math.min(4.8, dropAhead * 0.32) + Math.min(5, riseAhead * 0.62);

    const desiredPos = this.tmpDesiredPos.copy(normalPos);
    const desiredLook = this.tmpDesiredLook.copy(normalLook);

    if (stuntFocus && sb > 0.001) {
      const gorgeSign = Math.sign(stuntFocus.latShift || 1);
      const stuntSideOffset = gorgeSign * (isLoopStunt ? 9.8 : 5.4);
      const stFwd = stuntFocus.forward;
      const stRight = stuntFocus.right;

      const stuntPos = this.tmpStuntPos
        .copy(bikePos)
        .addScaledVector(stFwd, -stuntBackDist)
        .addScaledVector(stRight, stuntSideOffset);
      if (isLoopStunt) {
        // Hold camera near the mid-height of the loop ring so watching the bike invert at the top is iconic & gimbal-free!
        const loopBaseY =
          stuntFocus.anchorPos.y + stuntFocus.deltaY * 0.34 + (stuntFocus.archLift ?? 0.55);
        const loopMidY = loopBaseY + stuntFocus.radius * 0.90;
        stuntPos.y = bikePos.y * 0.44 + loopMidY * 0.56 + 2.1;
      } else {
        stuntPos.y = bikePos.y + 2.75;
      }

      const stuntLook = this.tmpStuntLook
        .copy(bikePos)
        .addScaledVector(stFwd, isLoopStunt ? 4.2 : 6.2);
      if (isLoopStunt) {
        const loopBaseY =
          stuntFocus.anchorPos.y + stuntFocus.deltaY * 0.34 + (stuntFocus.archLift ?? 0.55);
        const loopCenterY = loopBaseY + stuntFocus.radius * 0.94;
        stuntLook.y = bikePos.y * 0.65 + loopCenterY * 0.35;
      } else {
        stuntLook.y = bikePos.y + 1.4;
      }

      desiredPos.lerp(stuntPos, sb);
      desiredLook.lerp(stuntLook, sb);
    }

    // Check inner cliff clearance at both the bike's sNow AND the camera's actual sBehind (prevents inner-bend clipping!)
    const sBehind3rd = path.advanceS(sNow, -backDist3rd / Math.max(0.5, ps.arcScale ?? 1));
    const psBehind3rd = path.samplePath(sBehind3rd, physics.branch);
    const roofBehind = path.roofAt(sBehind3rd, physics.branch);
    if (inBore || (roofBehind !== null && (roofBehind.style === 'bore' || roofBehind.style === 'bore_gallery'))) {
      const boreFloorY = psBehind3rd.ledgeY + 1.25;
      const boreCeilY = Math.max(boreFloorY + 0.35, Math.min(ps.ledgeY, psBehind3rd.ledgeY) + 4.45);
      desiredPos.y = THREE.MathUtils.clamp(desiredPos.y, boreFloorY, boreCeilY);
    }
    for (const refPs of [ps, psBehind3rd]) {
      const lat = this.tmpVec.subVectors(desiredPos, refPs.trailPos).dot(refPs.right2D);
      const closedWalls = inBore || (refPs.leftBound === 'wall' && refPs.rightBound === 'wall');
      // Open canyon cliffs sit at halfWidth + 1.15m (toe) to +1.80m (at camera height); closed tunnels/bores sit near halfWidth
      const wallMargin = closedWalls ? -0.45 : 0.45;
      if (refPs.leftBound === 'wall' && lat < -(refPs.halfWidth + wallMargin)) {
        desiredPos.addScaledVector(refPs.right2D, -(refPs.halfWidth + wallMargin) - lat);
      } else if (refPs.rightBound === 'wall' && lat > refPs.halfWidth + wallMargin) {
        desiredPos.addScaledVector(refPs.right2D, -(lat - (refPs.halfWidth + wallMargin)));
      }
    }

    const snapOcclusion = !this.initialized;
    if (!this.initialized) {
      this.smoothRelPos.subVectors(desiredPos, bikePos);
      this.smoothRelLook.subVectors(desiredLook, bikePos);
      this.smoothShoulder = targetShoulder;
      this.initialized = true;
    } else {
      const posRate = 12.0 - sb * 5.6;
      const lookRate = 15.0 - sb * 6.2;
      const posLerp = 1 - Math.exp(-posRate * dt);
      const lookLerp = 1 - Math.exp(-lookRate * dt);
      this.tmpVec.subVectors(desiredPos, bikePos);
      this.smoothRelPos.lerp(this.tmpVec, posLerp);
      this.tmpVec.subVectors(desiredLook, bikePos);
      this.smoothRelLook.lerp(this.tmpVec, lookLerp);
    }

    this.smoothPos.addVectors(bikePos, this.smoothRelPos);
    this.smoothLook.addVectors(bikePos, this.smoothRelLook);

    this.camera.position.copy(this.smoothPos);
    // Roofed sections keep the analytic bore clamp above (their rock shell would pull the lens in) and the
    // stunt showcase frames loops from outside their trusses on purpose.
    const skipOcclusion = roofNow !== null || roofBehind !== null || (stuntFocus !== null && sb > 0.001);
    this.occludeChase(dt, bikePos, sNow, skipOcclusion, snapOcclusion);
    if (shakeAmp > 0.001) {
      this.applyShake(shakeAmp * 0.21);
    }
    // Subtle trail roughness micro-rumble in 3rd-person chase camera
    const chaseRumble = physics.roughness * Math.min(1, physics.speed / 26);
    if (chaseRumble > 0.01) {
      this.camera.position.y += this.shakeNoise(5) * chaseRumble * 0.025;
    }
    this.camera.lookAt(this.smoothLook);
    if (shakeAmp > 0.001) this.camera.rotateZ(this.shakeNoise(4) * shakeAmp * 0.03);

    const speedNorm = Math.min(1, physics.speed / 35);
    const stuntFovBoost = stuntFocus ? sb * (isLoopStunt ? 5.5 : 3.5) : 0;
    const targetFov =
      62 +
      speedNorm * 14 +
      (physics.airTime > 0.25 ? 3 : 0) +
      (physics.isOverdrive ? 4.5 : 0) +
      stuntFovBoost;
    const wideFov = Math.max(targetFov, this.portraitFloor() + speedNorm * 4);
    const nextFov = this.camera.fov + (wideFov - this.camera.fov) * (1 - Math.exp(-5.5 * dt));
    this.setCameraLens(0.25, nextFov);
  }

  /** Moves the chase lens along the chest-to-lens line until it sits in front of the first solid obstacle. */
  private occludeChase(dt: number, bikePos: THREE.Vector3, refS: number, skip: boolean, snap: boolean): void {
    const pivot = this.tmpPivot.copy(bikePos);
    pivot.y += CHASE_PIVOT_HEIGHT;
    const dir = this.tmpRayDir.subVectors(this.camera.position, pivot);
    const len = dir.length();
    if (len < CHASE_MIN_DIST) return;
    dir.multiplyScalar(1 / len);
    let targetPull = 0;
    if (this.occluder !== null && !skip) {
      const hit = this.occluder.rayDistance(pivot, dir, len + CHASE_LENS_PAD, refS, 0.1);
      if (hit < Infinity) targetPull = Math.max(0, len - Math.max(CHASE_MIN_DIST, hit - CHASE_LENS_PAD));
    }
    if (snap || (this.occludeSnap && this.occluder !== null)) {
      if (this.occluder !== null) this.occludeSnap = false;
      this.occludePull = targetPull;
    } else {
      const rate = targetPull > this.occludePull ? CHASE_PULL_IN_RATE : CHASE_EASE_OUT_RATE;
      this.occludePull += (targetPull - this.occludePull) * (1 - Math.exp(-rate * dt));
      if (targetPull === 0 && this.occludePull < 0.005) this.occludePull = 0;
    }
    if (this.occludePull > 0) {
      this.camera.position.copy(pivot).addScaledVector(dir, Math.max(CHASE_MIN_DIST, len - this.occludePull));
    }
  }

  /**
   * Smart Cinematic 2.5D Side-Scroller Follow Camera:
   * - Always floats out over the open gorge abyss (never clips into cliffs), pulling safely inside narrow gorges
   * - Sweeps smoothly through a 3/4 rear crane shot across gorge bridges when switching Left <-> Right canyon walls
   * - Rule-of-thirds speed-adaptive look-ahead puts ~68% of the screen ahead for reading kickers, drops & bandits
   * - Dynamic big-air & Strata Drop zoom-out frames both peak flip altitude and the landing ledge together
   * - Telephoto 48..55 deg FOV keeps bike silhouette crisp and canyon walls monumentally towering
   */
  private updateSideScrollerCamera(
    dt: number,
    physics: BikePhysics,
    path: CanyonPath,
    shakeAmp: number
  ): void {
    const sNow = physics.renderS;
    const bikePos = physics.renderPos;
    const ps = path.samplePath(sNow, physics.branch);
    const psMid = path.samplePath(path.advanceS(sNow, 14), physics.branch);
    const psFar = path.samplePath(path.advanceS(sNow, 30), physics.branch);
    const dw = path.sampleDualWall(ps.canyonU ?? sNow);

    const targetTheta = this.computeTargetSideTheta(sNow, physics.branch, path);
    const targetFwd = this.tmpTargetFwd.copy(ps.tangent2D).lerp(psMid.tangent2D, 0.45).normalize();
    const targetSideD = physics.renderD * 0.42;

    if (!this.initialized) {
      this.sideTheta = targetTheta;
      this.smoothFwd.copy(targetFwd);
      this.smoothSideD = targetSideD;
      this.smoothBikeY = bikePos.y;
    } else {
      const thetaRate = ps.onBridge ? 4.8 : 3.2;
      this.sideTheta += (targetTheta - this.sideTheta) * (1 - Math.exp(-thetaRate * dt));
      this.smoothFwd.lerp(targetFwd, 1 - Math.exp(-5.5 * dt)).normalize();
      this.smoothSideD += (targetSideD - this.smoothSideD) * (1 - Math.exp(-8.0 * dt));
      const yRate = physics.grounded ? 10.5 : 4.6;
      this.smoothBikeY += (bikePos.y - this.smoothBikeY) * (1 - Math.exp(-yRate * dt));
    }

    const fwd = this.smoothFwd;
    const right = this.tmpChaseRight.set(-fwd.z, 0, fwd.x);

    const speedNorm = Math.min(1, physics.speed / 35);
    const airBoost = Math.min(1, Math.max(0, physics.airTime - 0.08) / 0.85);
    const dropAhead = Math.max(0, ps.ledgeY - psFar.ledgeY);
    const riseAhead = Math.max(0, psFar.ledgeY - ps.ledgeY);

    const gorgeSpan = dw.leftPos.distanceTo(dw.rightPos);
    const safeMaxSideDist = Math.max(11.5, gorgeSpan * 0.56 - 4.0);

    const rearSweepW = Math.pow(Math.max(0, Math.sin(this.sideTheta)), 2.2);
    this.lastRearSweepW = rearSweepW;

    const { blend: sb, stunt: stuntFocus } = this.updateStuntBlend(dt, physics, path);
    const isLoopStunt = stuntFocus?.kind === 'death_loop';
    const stuntZoom = sb * (isLoopStunt ? 11.5 : 5.5);
    const desiredSideDist = 16.2 + stuntZoom + speedNorm * 4.4 + airBoost * 4.2 + Math.min(3.8, dropAhead * 0.24);
    const sideBaseDist = isLoopStunt
      ? Math.min(Math.max(safeMaxSideDist, 16.2 + stuntZoom), desiredSideDist)
      : Math.min(safeMaxSideDist, desiredSideDist);
    const bridgeRearDist = 9.8 + speedNorm * 2.4 + airBoost * 2.2;
    const radialDist = sideBaseDist * (1 - rearSweepW) + bridgeRearDist * rearSweepW;

    const offsetDir = this.tmpOffsetDir
      .set(0, 0, 0)
      .addScaledVector(right, Math.cos(this.sideTheta))
      .addScaledVector(fwd, -Math.sin(this.sideTheta))
      .normalize();

    // Rider-locked longitudinal anchor (blends gently toward bike X/Z around vertical loops so rider stays framed!)
    const trailAnchorX = ps.trailPos.x + ps.right2D.x * this.smoothSideD;
    const trailAnchorZ = ps.trailPos.z + ps.right2D.z * this.smoothSideD;
    const bikeAnchorW = isLoopStunt ? sb * 0.55 : 0;
    const anchorX = trailAnchorX + (bikePos.x - trailAnchorX) * bikeAnchorW;
    const anchorZ = trailAnchorZ + (bikePos.z - trailAnchorZ) * bikeAnchorW;

    const camHeight =
      3.1 +
      speedNorm * 0.8 +
      airBoost * 1.8 +
      Math.min(2.6, dropAhead * 0.16) +
      Math.min(1.6, riseAhead * 0.12) +
      rearSweepW * 1.1 +
      sb * (isLoopStunt ? 2.4 : 0.8);

    const trailBackBias = (1.15 + speedNorm * 1.65) * (1 - rearSweepW);
    const desiredRelPos = this.tmpDesiredPos.set(
      offsetDir.x * radialDist - fwd.x * trailBackBias,
      camHeight,
      offsetDir.z * radialDist - fwd.z * trailBackBias
    );

    const lookAhead = 4.6 + speedNorm * 3.4 + airBoost * 1.4 + rearSweepW * 5.6;
    const lookDropBias = Math.min(5.2, dropAhead * 0.28);
    const lookRiseBias = Math.min(5.4, riseAhead * 0.42);
    const desiredRelLook = this.tmpDesiredLook.set(
      fwd.x * lookAhead + (bikePos.x - anchorX) * 0.35,
      1.45 - lookDropBias + lookRiseBias - airBoost * 0.5,
      fwd.z * lookAhead + (bikePos.z - anchorZ) * 0.35
    );

    const bb = this.updateCarvedBoreBlend(dt, sNow, physics.branch, path);
    if (bb > 0.001) {
      this.lastRearSweepW = Math.max(this.lastRearSweepW, bb);
      this.computeInsideBoreFrame(sNow, physics, path);
      this.tmpVec.set(
        this.tmpBorePos.x - anchorX,
        this.tmpBorePos.y - this.smoothBikeY,
        this.tmpBorePos.z - anchorZ
      );
      desiredRelPos.lerp(this.tmpVec, bb);
      this.tmpVec.set(
        this.tmpBoreLook.x - anchorX,
        this.tmpBoreLook.y - this.smoothBikeY,
        this.tmpBoreLook.z - anchorZ
      );
      desiredRelLook.lerp(this.tmpVec, bb);
    }

    if (!this.initialized) {
      this.smoothRelPos.copy(desiredRelPos);
      this.smoothRelLook.copy(desiredRelLook);
      this.initialized = true;
    } else {
      const posLerp = 1 - Math.exp(-(7.5 + bb * 4.0) * dt);
      const lookLerp = 1 - Math.exp(-(9.5 + bb * 4.0) * dt);
      this.smoothRelPos.lerp(desiredRelPos, posLerp);
      this.smoothRelLook.lerp(desiredRelLook, lookLerp);
    }

    this.smoothPos.set(
      anchorX + this.smoothRelPos.x,
      this.smoothBikeY + this.smoothRelPos.y,
      anchorZ + this.smoothRelPos.z
    );
    this.smoothLook.set(
      anchorX + this.smoothRelLook.x,
      this.smoothBikeY + this.smoothRelLook.y,
      anchorZ + this.smoothRelLook.z
    );

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      this.applyShake(shakeAmp * 0.19);
    }
    this.camera.lookAt(this.smoothLook);

    const targetFov = 50 + speedNorm * 4.5 + airBoost * 2.8 + Math.max(rearSweepW * 8.5, bb * 14.0);
    const nextFov =
      this.camera.fov + (Math.max(targetFov, this.portraitFloor()) - this.camera.fov) * Math.min(1, dt * 5.5);
    this.setCameraLens(0.25, nextFov);
  }

  /**
   * Angled Overhead ("From Above") Follow Camera with Smooth Mouse-Wheel Distance Zoom:
   * - ~51 deg pitched overhead perspective preserves 3D jump/drop elevation & W/A/S/D screen alignment
   * - Mouse scroll smoothly zooms between 10.5m tight tactical overhead and 68m canyon-wide bird's-eye vista
   * - Subtle open-gorge lateral bias + inner-cliff clearance guard prevents sheer canyon walls from occluding the rider
   * - Forward look-ahead places rider in the lower-third of the frame so ~66% of the view shows upcoming trail & hazards
   */
  private updateTopDownCamera(
    dt: number,
    physics: BikePhysics,
    path: CanyonPath,
    shakeAmp: number
  ): void {
    const sNow = physics.renderS;
    const bikePos = physics.renderPos;
    const ps = path.samplePath(sNow, physics.branch);
    const psMid = path.samplePath(path.advanceS(sNow, 16), physics.branch);
    const psFar = path.samplePath(path.advanceS(sNow, 32), physics.branch);

    const targetFwd = this.tmpTargetFwd.copy(ps.tangent2D).lerp(psMid.tangent2D, 0.42).normalize();
    const targetGorgeBias = ps.onBridge ? 0.0 : ps.wallSide === 1 ? -1.0 : 1.0;

    if (!this.initialized) {
      this.topSmoothDist = this.topTargetDist;
      this.topGorgeBias = targetGorgeBias;
      this.smoothFwd.copy(targetFwd);
      this.smoothBikeY = bikePos.y;
    } else {
      this.topSmoothDist +=
        (this.topTargetDist - this.topSmoothDist) * (1 - Math.exp(-12.5 * dt));
      this.topGorgeBias +=
        (targetGorgeBias - this.topGorgeBias) * (1 - Math.exp(-2.8 * dt));
      this.smoothFwd.lerp(targetFwd, 1 - Math.exp(-5.4 * dt)).normalize();
      const yRate = physics.grounded ? 9.5 : 5.2;
      this.smoothBikeY += (bikePos.y - this.smoothBikeY) * (1 - Math.exp(-yRate * dt));
    }

    const fwd = this.smoothFwd;
    const right = this.tmpChaseRight.set(-fwd.z, 0, fwd.x);

    const speedNorm = Math.min(1, physics.speed / 35);
    const airBoost = Math.min(1, Math.max(0, physics.airTime - 0.10) / 0.90);
    const dropAhead = Math.max(0, ps.ledgeY - psFar.ledgeY);
    const riseAhead = Math.max(0, psFar.ledgeY - ps.ledgeY);

    const { blend: sb, stunt: stuntFocus } = this.updateStuntBlend(dt, physics, path);
    const isLoopStunt = stuntFocus?.kind === 'death_loop';
    const stuntTopBoost = sb * (isLoopStunt ? 11.0 : 5.0);
    const effDist =
      this.topSmoothDist + stuntTopBoost + airBoost * 2.4 + Math.min(3.4, dropAhead * 0.16);
    const backDist = effDist * 0.46;
    const camHeight = effDist * 0.87 + Math.min(2.2, dropAhead * 0.12) + Math.min(2.6, riseAhead * 0.18);

    const sBehind = path.advanceS(sNow, -backDist);
    const psBehind = path.samplePath(sBehind, physics.branch);
    const dwBehind = path.sampleDualWall(psBehind.canyonU ?? sBehind);
    const gorgeSpan = dwBehind.leftPos.distanceTo(dwBehind.rightPos);
    const gorgeOffset =
      this.topGorgeBias *
      Math.min(effDist * (0.22 + sb * 0.16), Math.max(4.0, gorgeSpan * 0.48));

    // Blend anchor slightly toward trail centerline when zoomed high up so quick ledge carves don't whip the vista
    const highZoomT = THREE.MathUtils.clamp(
      (this.topSmoothDist - 14) / (this.maxTopDist - 14),
      0,
      1
    );
    const trailBlend = 0.22 + highZoomT * 0.36;
    const anchorX = ps.trailPos.x * trailBlend + bikePos.x * (1 - trailBlend);
    const anchorZ = ps.trailPos.z * trailBlend + bikePos.z * (1 - trailBlend);

    const desiredPos = this.tmpDesiredPos.set(
      anchorX - fwd.x * backDist + right.x * gorgeOffset,
      this.smoothBikeY + camHeight,
      anchorZ - fwd.z * backDist + right.z * gorgeOffset
    );

    // Keep overhead camera clear of sheer inner cliff overhangs around curved canyon bends
    const heightAboveBehind = Math.max(0, desiredPos.y - psBehind.ledgeY);
    const wallMargin = 2.0 + Math.min(5.5, heightAboveBehind * 0.12);
    const latBehind = this.tmpVec.subVectors(desiredPos, psBehind.trailPos).dot(psBehind.right2D);
    if (psBehind.leftBound === 'wall' && latBehind < -psBehind.halfWidth + wallMargin) {
      desiredPos.addScaledVector(
        psBehind.right2D,
        -psBehind.halfWidth + wallMargin - latBehind
      );
    } else if (psBehind.rightBound === 'wall' && latBehind > psBehind.halfWidth - wallMargin) {
      desiredPos.addScaledVector(
        psBehind.right2D,
        -(latBehind - (psBehind.halfWidth - wallMargin))
      );
    }

    const lookAhead = effDist * 0.24 + 2.6 + speedNorm * 4.2 + airBoost * 1.2;
    const lookDropBias = Math.min(4.6, dropAhead * 0.24);
    const lookRiseBias = Math.min(5.0, riseAhead * 0.40);
    const desiredLook = this.tmpDesiredLook.set(
      anchorX + fwd.x * lookAhead + right.x * (gorgeOffset * 0.22),
      this.smoothBikeY + 0.95 - lookDropBias + lookRiseBias,
      anchorZ + fwd.z * lookAhead + right.z * (gorgeOffset * 0.22)
    );

    const bb = this.updateCarvedBoreBlend(dt, sNow, physics.branch, path);
    if (bb > 0.001) {
      this.computeInsideBoreFrame(sNow, physics, path);
      desiredPos.lerp(this.tmpBorePos, bb);
      desiredLook.lerp(this.tmpBoreLook, bb);
    }

    if (!this.initialized) {
      this.smoothRelPos.set(
        desiredPos.x - anchorX,
        desiredPos.y - this.smoothBikeY,
        desiredPos.z - anchorZ
      );
      this.smoothRelLook.set(
        desiredLook.x - anchorX,
        desiredLook.y - this.smoothBikeY,
        desiredLook.z - anchorZ
      );
      this.initialized = true;
    } else {
      const posLerp = 1 - Math.exp(-(10.0 + bb * 3.0) * dt);
      const lookLerp = 1 - Math.exp(-(12.5 + bb * 2.5) * dt);
      this.tmpVec.set(
        desiredPos.x - anchorX,
        desiredPos.y - this.smoothBikeY,
        desiredPos.z - anchorZ
      );
      this.smoothRelPos.lerp(this.tmpVec, posLerp);
      this.tmpVec.set(
        desiredLook.x - anchorX,
        desiredLook.y - this.smoothBikeY,
        desiredLook.z - anchorZ
      );
      this.smoothRelLook.lerp(this.tmpVec, lookLerp);
    }

    this.smoothPos.set(
      anchorX + this.smoothRelPos.x,
      this.smoothBikeY + this.smoothRelPos.y,
      anchorZ + this.smoothRelPos.z
    );
    this.smoothLook.set(
      anchorX + this.smoothRelLook.x,
      this.smoothBikeY + this.smoothRelLook.y,
      anchorZ + this.smoothRelLook.z
    );

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      const shakeScale = 0.34 * (1 + highZoomT * 0.35);
      this.applyShake(shakeAmp * shakeScale * 0.5);
    }
    this.camera.lookAt(this.smoothLook);

    const targetFov = 53 + speedNorm * 3.5 + bb * (11.0 + speedNorm * 2.5);
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * 6.0);
    this.setCameraLens(0.25, nextFov);
  }

  resetGlider(physics: GliderPhysics, glider: HangGlider | null): void {
    this.initialized = false;
    this.trauma = 0;
    this.stuntBlend = 0;
    this.stuntFocus = null;
    this.boreBlend = 0;
    this.topSmoothDist = this.topTargetDist;
    this.smoothFwd.copy(physics.renderForwardDir).normalize();
    this.updateGlider(0.016, 0, physics, glider, false);
  }

  updateGlider(
    dt: number,
    elapsed: number,
    physics: GliderPhysics,
    glider: HangGlider | null,
    isTitleOrbit: boolean
  ): void {
    this.trauma = Math.max(0, this.trauma - dt * 2.2);
    this.shakeTime += dt;
    const shakeAmp = this.trauma * this.trauma;
    this.lastRearSweepW = 0;

    const pos = physics.renderPos;
    const fwd = this.tmpChaseDir.copy(physics.renderForwardDir).normalize();
    const flatFwd = this.tmpTargetFwd.set(fwd.x, 0, fwd.z);
    if (flatFwd.lengthSq() < 1e-4) flatFwd.set(0, 0, -1);
    else flatFwd.normalize();
    const right = this.tmpChaseRight.set(-flatFwd.z, 0, flatFwd.x).normalize();

    if (isTitleOrbit) {
      const sway = Math.sin(elapsed * 0.28) * 2.4;
      const camPos = this.tmpCamPos
        .copy(pos)
        .addScaledVector(flatFwd, -9.2)
        .addScaledVector(right, 3.6 + sway);
      camPos.y += 3.2 + Math.cos(elapsed * 0.22) * 0.6;
      const lookTarget = this.tmpLookTarget
        .copy(pos)
        .addScaledVector(flatFwd, 48);
      lookTarget.y -= 10.5;
      this.camera.position.copy(camPos);
      this.camera.lookAt(lookTarget);
      this.setCameraLens(0.25, 64);
      this.smoothPos.copy(camPos);
      this.smoothLook.copy(lookTarget);
      this.initialized = true;
      return;
    }

    const speedNorm = THREE.MathUtils.clamp((physics.speed - 14) / 42, 0, 1);

    if (this.mode === 'first' && glider) {
      glider.getCockpitCameraPose(this.tmpEyePos, this.tmpBikeQuat);
      this.camera.position.copy(this.tmpEyePos);
      const assistTarget = physics.barrelRolling ? 0.72 : 0;
      this.gliderRollAssist += (assistTarget - this.gliderRollAssist) * (1 - Math.exp(-10 * dt));
      if (this.gliderRollAssist > 0.01) {
        this.tmpLookTarget.copy(this.tmpEyePos).addScaledVector(fwd, 28);
        this.tmpHorizonMat.lookAt(this.tmpEyePos, this.tmpLookTarget, this.tmpUp);
        this.tmpHorizonQuat.setFromRotationMatrix(this.tmpHorizonMat);
        this.tmpBikeQuat.slerp(this.tmpHorizonQuat, this.gliderRollAssist);
      }
      this.camera.quaternion.copy(this.tmpBikeQuat);
      if (shakeAmp > 0.001) {
        this.applyShake(shakeAmp * 0.08);
      }
      const targetFov = 76 + speedNorm * 16 + (physics.isOverdrive ? 5 : 0);
      const nextFov = this.camera.fov + (targetFov - this.camera.fov) * (1 - Math.exp(-7 * dt));
      this.setCameraLens(0.08, nextFov);
      this.initialized = false;
      return;
    }

    if (this.mode === 'side') {
      const desiredPos = this.tmpDesiredPos
        .copy(pos)
        .addScaledVector(right, 15.5)
        .addScaledVector(flatFwd, -3.5);
      desiredPos.y += 2.6;
      const desiredLook = this.tmpDesiredLook
        .copy(pos)
        .addScaledVector(fwd, 12.0);
      if (!this.initialized) {
        this.smoothPos.copy(desiredPos);
        this.smoothLook.copy(desiredLook);
        this.initialized = true;
      } else {
        this.smoothPos.lerp(desiredPos, 1 - Math.exp(-7.5 * dt));
        this.smoothLook.lerp(desiredLook, 1 - Math.exp(-10 * dt));
      }
      this.camera.position.copy(this.smoothPos);
      if (shakeAmp > 0.001) this.applyShake(shakeAmp * 0.25);
      this.camera.lookAt(this.smoothLook);
      this.setCameraLens(0.25, 56 + speedNorm * 8);
      return;
    }

    if (this.mode === 'top') {
      this.topSmoothDist += (this.topTargetDist - this.topSmoothDist) * (1 - Math.exp(-10 * dt));
      const dist = Math.max(16, this.topSmoothDist * 1.15);
      const desiredPos = this.tmpDesiredPos
        .copy(pos)
        .addScaledVector(flatFwd, -dist * 0.42);
      desiredPos.y += dist * 0.92;
      const desiredLook = this.tmpDesiredLook
        .copy(pos)
        .addScaledVector(flatFwd, dist * 0.38 + 6);
      if (!this.initialized) {
        this.smoothPos.copy(desiredPos);
        this.smoothLook.copy(desiredLook);
        this.initialized = true;
      } else {
        this.smoothPos.lerp(desiredPos, 1 - Math.exp(-8.5 * dt));
        this.smoothLook.lerp(desiredLook, 1 - Math.exp(-11 * dt));
      }
      this.camera.position.copy(this.smoothPos);
      if (shakeAmp > 0.001) this.applyShake(shakeAmp * 0.22);
      this.camera.lookAt(this.smoothLook);
      this.setCameraLens(0.25, 56 + speedNorm * 5);
      return;
    }

    // 3rd-Person Dynamic Soaring Chase Camera: lags smoothly into banks and showcases delta wing sweep!
    const backDist = 7.8 + speedNorm * 2.2 + (physics.isOverdrive ? 1.1 : 0);
    // Clamp climb pitch offset so the camera never sinks under the wing staring up at the pilot's belly
    const upDist = 2.65 + Math.max(-0.45, -physics.pitch * 1.45) + (physics.inThermal ? 0.45 : 0);
    const bankLag = -Math.sin(physics.roll) * 2.35;

    const desiredPos = this.tmpDesiredPos
      .copy(pos)
      .addScaledVector(fwd, -backDist)
      .addScaledVector(right, bankLag);
    desiredPos.y += upDist;

    const desiredLook = this.tmpDesiredLook
      .copy(pos)
      .addScaledVector(fwd, 24.0)
      .addScaledVector(right, -bankLag * 0.35);
    desiredLook.y += 0.6;

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLook.copy(desiredLook);
      this.initialized = true;
    } else {
      this.smoothPos.lerp(desiredPos, 1 - Math.exp(-9.5 * dt));
      this.smoothLook.lerp(desiredLook, 1 - Math.exp(-13.5 * dt));
    }

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      this.applyShake(shakeAmp * 0.28);
    }
    this.camera.lookAt(this.smoothLook);
    // Subtle Dutch bank tilt for kinetic soaring feel
    this.camera.rotateZ(-physics.roll * 0.16);

    const targetFov = 65 + speedNorm * 16 + (physics.isOverdrive ? 5.5 : 0) + (physics.tucking ? 3.5 : 0);
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * (1 - Math.exp(-6.5 * dt));
    this.setCameraLens(0.25, nextFov);
  }
}
