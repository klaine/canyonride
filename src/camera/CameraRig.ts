import * as THREE from 'three';
import { CanyonPath } from '../world/CanyonPath';
import { BikePhysics } from '../entities/BikePhysics';
import { DirtBike } from '../entities/DirtBike';

export type CameraMode = 'third' | 'side' | 'top' | 'first';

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
  private smoothShoulder = 0.62;
  /** Crane azimuth for Side-Scroller mode: ~0.24 = Left Wall (+right gorge), PI/2 = rear bridge sweep, ~PI-0.24 = Right Wall (-right gorge) */
  private sideTheta = 0.24;
  private smoothBikeY = 535;
  /** Scroll-controlled distance (in meters) for From Above ('top') camera mode */
  readonly minTopDist = 10.5;
  readonly maxTopDist = 68.0;
  private topTargetDist = 25.0;
  private topSmoothDist = 25.0;
  private topGorgeBias = 1.0;
  private initialized = false;
  private trauma = 0;

  // Pre-allocated scratch vectors/quaternions (zero per-frame GC churn)
  private readonly tmpCamPos = new THREE.Vector3();
  private readonly tmpLookTarget = new THREE.Vector3();
  private readonly tmpEyePos = new THREE.Vector3();
  private readonly tmpBikeQuat = new THREE.Quaternion();
  private readonly tmpChaseDir = new THREE.Vector3();
  private readonly tmpChaseRight = new THREE.Vector3();
  private readonly tmpDesiredPos = new THREE.Vector3();
  private readonly tmpDesiredLook = new THREE.Vector3();
  private readonly tmpOffsetDir = new THREE.Vector3();
  private readonly tmpTargetFwd = new THREE.Vector3();
  private readonly tmpVec = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.25, 11000);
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

  addShake(amount: number): void {
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  reset(physics: BikePhysics, path: CanyonPath): void {
    this.initialized = false;
    this.trauma = 0;
    const ps = path.samplePath(physics.s, physics.branch);
    this.smoothShoulder = ps.wallSide === 1 ? -0.62 : 0.62;
    this.sideTheta = ps.wallSide === 1 ? Math.PI - 0.24 : 0.24;
    this.topGorgeBias = ps.onBridge ? 0.0 : ps.wallSide === 1 ? -1.0 : 1.0;
    this.topSmoothDist = this.topTargetDist;
    this.smoothFwd.copy(ps.tangent2D).normalize();
    this.smoothBikeY = physics.worldPos.y;
    this.update(0.016, 0, physics, null, path, false);
  }

  /**
   * Computes the target crane azimuth angle for Side-Scroller mode so the camera ALWAYS
   * stays over the open gorge abyss and sweeps smoothly behind the rider across gorge bridges.
   */
  private computeTargetSideTheta(physics: BikePhysics, path: CanyonPath): number {
    const restLeft = 0.16; // ~9 deg trailing behind perpendicular on Left Wall (+right gorge; rider moves Left -> Right)
    const restRight = Math.PI - 0.16; // ~9 deg trailing behind perpendicular on Right Wall (-right gorge)
    const ps = path.samplePath(physics.s, physics.branch);

    // Active bridge crossing: silky crane arc through PI/2 (rear 3/4 bridge vista) to the opposite wall's open gorge!
    if (ps.onBridge) {
      const fromTheta = ps.onBridge.fromSide === -1 ? restLeft : restRight;
      const toTheta = ps.onBridge.toSide === -1 ? restLeft : restRight;
      const u = smootherstep(0.0, 1.0, ps.bridgeU);
      return fromTheta + (toTheta - fromTheta) * u;
    }

    // Proactive anticipation 22m before entering a bridge on the active branch so crane sweep starts smoothly
    for (const br of path.bridges) {
      if (br.branch === physics.branch && physics.s >= br.sStart - 22 && physics.s < br.sStart) {
        const preU = smootherstep(br.sStart - 22, br.sStart, physics.s) * 0.16;
        const fromTheta = br.fromSide === -1 ? restLeft : restRight;
        const toTheta = br.toSide === -1 ? restLeft : restRight;
        return fromTheta + (toTheta - fromTheta) * preU;
      }
    }

    return ps.wallSide === 1 ? restRight : restLeft;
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
    const shakeAmp = this.trauma * this.trauma;

    if (isTitleOrbit) {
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
      const camPos = this.tmpCamPos
        .copy(physics.worldPos)
        .addScaledVector(ps.tangent2D, -6.4)
        .addScaledVector(ps.right2D, 2.6 + Math.sin(orbitAngle) * 2.0);
      camPos.y += 2.75;
      const lookTarget = this.tmpLookTarget
        .copy(physics.worldPos)
        .addScaledVector(ps.tangent2D, 32)
        .addScaledVector(ps.right2D, 8);
      lookTarget.y -= 3.5;

      this.camera.position.copy(camPos);
      this.camera.lookAt(lookTarget);
      this.setCameraLens(0.25, 62);
      this.smoothPos.copy(camPos);
      this.smoothLook.copy(lookTarget);
      this.initialized = true;
      return;
    }

    if (this.mode === 'first' && bike) {
      bike.getHelmetCameraPose(this.tmpEyePos, this.tmpBikeQuat);

      this.camera.position.copy(this.tmpEyePos);
      this.camera.quaternion.copy(this.tmpBikeQuat);

      if (shakeAmp > 0.001) {
        this.camera.position.x += (Math.random() - 0.5) * shakeAmp * 0.14;
        this.camera.position.y += (Math.random() - 0.5) * shakeAmp * 0.14;
      }

      const targetFov = 78 + Math.min(1, physics.speed / 30) * 10;
      const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.setCameraLens(0.06, nextFov);
      this.initialized = false;
      return;
    }

    if (this.mode === 'side') {
      this.updateSideScrollerCamera(dt, physics, path, shakeAmp);
      return;
    }

    if (this.mode === 'top') {
      this.updateTopDownCamera(dt, physics, path, shakeAmp);
      return;
    }

    // 3rd-Person Over-Shoulder Chase Camera (branch- & wallSide-aware, zero heap allocations!)
    const ps = path.samplePath(physics.s, physics.branch);
    const aheadS = Math.min(path.totalLength, physics.s + 18);
    const psAhead = path.samplePath(aheadS, physics.branch);

    this.tmpVec.set(physics.forwardDir.x, 0, physics.forwardDir.z).normalize();
    const chaseDir = this.tmpChaseDir
      .copy(ps.tangent2D)
      .lerp(this.tmpVec, physics.grounded ? 0.52 : 0.20)
      .normalize();
    const chaseRight = this.tmpChaseRight.set(-chaseDir.z, 0, chaseDir.x);

    const targetShoulder = ps.wallSide === -1 ? 0.62 : ps.wallSide === 1 ? -0.62 : 0.0;
    this.smoothShoulder += (targetShoulder - this.smoothShoulder) * Math.min(1, dt * 2.8);

    const dropAhead = Math.max(0, ps.ledgeY - psAhead.ledgeY);
    const dropExtraHeight = Math.min(2.6, dropAhead * 0.18);
    const bridgeExtraHeight = ps.onBridge ? 0.38 : 0.0;

    const desiredPos = this.tmpDesiredPos
      .copy(physics.worldPos)
      .addScaledVector(chaseDir, ps.onBridge ? -5.55 : -5.15)
      .addScaledVector(chaseRight, this.smoothShoulder);
    desiredPos.y += 2.22 + dropExtraHeight + bridgeExtraHeight;

    const lateralFromCenter = this.tmpVec.subVectors(desiredPos, ps.trailPos).dot(ps.right2D);
    if (ps.leftBound === 'wall' && lateralFromCenter < -ps.halfWidth + 1.0) {
      const push = -ps.halfWidth + 1.0 - lateralFromCenter;
      desiredPos.addScaledVector(ps.right2D, push);
    } else if (ps.rightBound === 'wall' && lateralFromCenter > ps.halfWidth - 1.0) {
      const push = lateralFromCenter - (ps.halfWidth - 1.0);
      desiredPos.addScaledVector(ps.right2D, -push);
    }

    const desiredLook = this.tmpDesiredLook
      .copy(physics.worldPos)
      .addScaledVector(chaseDir, 14.5)
      .addScaledVector(chaseRight, this.smoothShoulder * 0.55);
    desiredLook.y += 1.35 - Math.min(4.8, dropAhead * 0.32);

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLook.copy(desiredLook);
      this.smoothShoulder = targetShoulder;
      this.initialized = true;
    } else {
      const posLerp = Math.min(1, dt * 11.5);
      const lookLerp = Math.min(1, dt * 14.5);
      this.smoothPos.lerp(desiredPos, posLerp);
      this.smoothLook.lerp(desiredLook, lookLerp);
    }

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * shakeAmp * 0.42;
      this.camera.position.y += (Math.random() - 0.5) * shakeAmp * 0.42;
      this.camera.position.z += (Math.random() - 0.5) * shakeAmp * 0.42;
    }
    this.camera.lookAt(this.smoothLook);

    const speedNorm = Math.min(1, physics.speed / 31);
    const targetFov = 62 + speedNorm * 14 + (physics.airTime > 0.25 ? 3 : 0);
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.setCameraLens(0.25, nextFov);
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
    const ps = path.samplePath(physics.s, physics.branch);
    const psMid = path.samplePath(Math.min(path.totalLength, physics.s + 14), physics.branch);
    const psFar = path.samplePath(Math.min(path.totalLength, physics.s + 30), physics.branch);
    const dw = path.sampleDualWall(physics.s);

    const targetTheta = this.computeTargetSideTheta(physics, path);
    const targetFwd = this.tmpTargetFwd.copy(ps.tangent2D).lerp(psMid.tangent2D, 0.45).normalize();

    if (!this.initialized) {
      this.sideTheta = targetTheta;
      this.smoothFwd.copy(targetFwd);
      this.smoothBikeY = physics.worldPos.y;
    } else {
      const thetaRate = ps.onBridge ? 4.8 : 3.2;
      this.sideTheta += (targetTheta - this.sideTheta) * (1 - Math.exp(-thetaRate * dt));
      this.smoothFwd.lerp(targetFwd, 1 - Math.exp(-5.0 * dt)).normalize();
      const yRate = physics.grounded ? 6.8 : 4.2;
      this.smoothBikeY += (physics.worldPos.y - this.smoothBikeY) * (1 - Math.exp(-yRate * dt));
    }

    const fwd = this.smoothFwd;
    const right = this.tmpChaseRight.set(-fwd.z, 0, fwd.x);

    const speedNorm = Math.min(1, physics.speed / 31);
    const airBoost = Math.min(1, Math.max(0, physics.airTime - 0.08) / 0.85);
    const dropAhead = Math.max(0, ps.ledgeY - psFar.ledgeY);

    const gorgeSpan = dw.leftPos.distanceTo(dw.rightPos);
    const safeMaxSideDist = Math.max(11.5, gorgeSpan * 0.56 - 4.0);

    const rearSweepW = Math.pow(Math.max(0, Math.sin(this.sideTheta)), 2.2);

    const sideBaseDist = Math.min(
      safeMaxSideDist,
      16.2 + speedNorm * 4.4 + airBoost * 4.2 + Math.min(3.8, dropAhead * 0.24)
    );
    const bridgeRearDist = 9.8 + speedNorm * 2.4 + airBoost * 2.2;
    const radialDist = sideBaseDist * (1 - rearSweepW) + bridgeRearDist * rearSweepW;

    const offsetDir = this.tmpOffsetDir
      .set(0, 0, 0)
      .addScaledVector(right, Math.cos(this.sideTheta))
      .addScaledVector(fwd, -Math.sin(this.sideTheta))
      .normalize();

    const anchorX = ps.trailPos.x * 0.65 + physics.worldPos.x * 0.35;
    const anchorZ = ps.trailPos.z * 0.65 + physics.worldPos.z * 0.35;

    const camHeight =
      3.1 +
      speedNorm * 0.8 +
      airBoost * 1.8 +
      Math.min(2.6, dropAhead * 0.16) +
      rearSweepW * 1.1;

    const desiredPos = this.tmpDesiredPos.set(
      anchorX + offsetDir.x * radialDist,
      this.smoothBikeY + camHeight,
      anchorZ + offsetDir.z * radialDist
    );

    const lookAhead = 5.4 + speedNorm * 3.6 + airBoost * 1.4 + rearSweepW * 5.8;
    const lookDropBias = Math.min(5.2, dropAhead * 0.28);
    const desiredLook = this.tmpDesiredLook.set(
      physics.worldPos.x + fwd.x * lookAhead,
      this.smoothBikeY + 1.45 - lookDropBias - airBoost * 0.5,
      physics.worldPos.z + fwd.z * lookAhead
    );

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLook.copy(desiredLook);
      this.initialized = true;
    } else {
      const posLerp = 1 - Math.exp(-8.5 * dt);
      const lookLerp = 1 - Math.exp(-10.5 * dt);
      this.smoothPos.lerp(desiredPos, posLerp);
      this.smoothLook.lerp(desiredLook, lookLerp);
    }

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      this.camera.position.x += (Math.random() - 0.5) * shakeAmp * 0.38;
      this.camera.position.y += (Math.random() - 0.5) * shakeAmp * 0.38;
      this.camera.position.z += (Math.random() - 0.5) * shakeAmp * 0.38;
    }
    this.camera.lookAt(this.smoothLook);

    const targetFov = 50 + speedNorm * 4.5 + airBoost * 2.8 + rearSweepW * 8.5;
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * 5.5);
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
    const ps = path.samplePath(physics.s, physics.branch);
    const psMid = path.samplePath(Math.min(path.totalLength, physics.s + 16), physics.branch);
    const psFar = path.samplePath(Math.min(path.totalLength, physics.s + 32), physics.branch);

    const targetFwd = this.tmpTargetFwd.copy(ps.tangent2D).lerp(psMid.tangent2D, 0.42).normalize();
    const targetGorgeBias = ps.onBridge ? 0.0 : ps.wallSide === 1 ? -1.0 : 1.0;

    if (!this.initialized) {
      this.topSmoothDist = this.topTargetDist;
      this.topGorgeBias = targetGorgeBias;
      this.smoothFwd.copy(targetFwd);
      this.smoothBikeY = physics.worldPos.y;
    } else {
      this.topSmoothDist +=
        (this.topTargetDist - this.topSmoothDist) * (1 - Math.exp(-12.5 * dt));
      this.topGorgeBias +=
        (targetGorgeBias - this.topGorgeBias) * (1 - Math.exp(-2.8 * dt));
      this.smoothFwd.lerp(targetFwd, 1 - Math.exp(-5.4 * dt)).normalize();
      const yRate = physics.grounded ? 8.5 : 5.2;
      this.smoothBikeY += (physics.worldPos.y - this.smoothBikeY) * (1 - Math.exp(-yRate * dt));
    }

    const fwd = this.smoothFwd;
    const right = this.tmpChaseRight.set(-fwd.z, 0, fwd.x);

    const speedNorm = Math.min(1, physics.speed / 31);
    const airBoost = Math.min(1, Math.max(0, physics.airTime - 0.10) / 0.90);
    const dropAhead = Math.max(0, ps.ledgeY - psFar.ledgeY);

    const effDist =
      this.topSmoothDist + airBoost * 2.4 + Math.min(3.4, dropAhead * 0.16);
    const backDist = effDist * 0.46;
    const camHeight = effDist * 0.87 + Math.min(2.2, dropAhead * 0.12);

    const sBehind = Math.max(0, physics.s - backDist);
    const psBehind = path.samplePath(sBehind, physics.branch);
    const dwBehind = path.sampleDualWall(sBehind);
    const gorgeSpan = dwBehind.leftPos.distanceTo(dwBehind.rightPos);
    const gorgeOffset =
      this.topGorgeBias * Math.min(effDist * 0.22, Math.max(4.0, gorgeSpan * 0.42));

    // Blend anchor slightly toward trail centerline when zoomed high up so quick ledge carves don't whip the vista
    const highZoomT = THREE.MathUtils.clamp(
      (this.topSmoothDist - 14) / (this.maxTopDist - 14),
      0,
      1
    );
    const trailBlend = 0.22 + highZoomT * 0.36;
    const anchorX = ps.trailPos.x * trailBlend + physics.worldPos.x * (1 - trailBlend);
    const anchorZ = ps.trailPos.z * trailBlend + physics.worldPos.z * (1 - trailBlend);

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
    const desiredLook = this.tmpDesiredLook.set(
      anchorX + fwd.x * lookAhead + right.x * (gorgeOffset * 0.22),
      this.smoothBikeY + 0.95 - lookDropBias,
      anchorZ + fwd.z * lookAhead + right.z * (gorgeOffset * 0.22)
    );

    if (!this.initialized) {
      this.smoothPos.copy(desiredPos);
      this.smoothLook.copy(desiredLook);
      this.initialized = true;
    } else {
      const posLerp = 1 - Math.exp(-10.0 * dt);
      const lookLerp = 1 - Math.exp(-12.5 * dt);
      this.smoothPos.lerp(desiredPos, posLerp);
      this.smoothLook.lerp(desiredLook, lookLerp);
    }

    this.camera.position.copy(this.smoothPos);
    if (shakeAmp > 0.001) {
      const shakeScale = 0.34 * (1 + highZoomT * 0.35);
      this.camera.position.x += (Math.random() - 0.5) * shakeAmp * shakeScale;
      this.camera.position.y += (Math.random() - 0.5) * shakeAmp * shakeScale;
      this.camera.position.z += (Math.random() - 0.5) * shakeAmp * shakeScale;
    }
    this.camera.lookAt(this.smoothLook);

    const targetFov = 53 + speedNorm * 3.5;
    const nextFov = this.camera.fov + (targetFov - this.camera.fov) * Math.min(1, dt * 6.0);
    this.setCameraLens(0.25, nextFov);
  }
}
