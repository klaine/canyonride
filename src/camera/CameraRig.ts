import * as THREE from 'three';
import { CanyonPath } from '../world/CanyonPath';
import { BikePhysics } from '../entities/BikePhysics';
import { DirtBike } from '../entities/DirtBike';

export type CameraMode = 'third' | 'side' | 'first';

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
  private initialized = false;
  private trauma = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.25, 11000);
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
      this.mode === 'third' ? 'side' : this.mode === 'side' ? 'first' : 'third';
    return this.setMode(next);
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
      if (this.camera.near !== 0.25) {
        this.camera.near = 0.25;
      }
      const ps = path.samplePath(physics.s, physics.branch);
      if (this.mode === 'side') {
        // Dramatic side-scroller hero showcase over the open gorge looking across the rider & starting arch
        const sway = Math.sin(elapsed * 0.35) * 1.1;
        const fwd = ps.tangent2D;
        const right = ps.right2D;
        const camPos = physics.worldPos
          .clone()
          .addScaledVector(right, 16.4 + sway * 0.4)
          .addScaledVector(fwd, -2.4 + sway * 0.6)
          .add(new THREE.Vector3(0, 3.2, 0));
        const lookTarget = physics.worldPos
          .clone()
          .addScaledVector(fwd, 5.4)
          .add(new THREE.Vector3(0, 1.5, 0));

        this.camera.position.copy(camPos);
        this.camera.lookAt(lookTarget);
        this.camera.fov = 50;
        this.camera.updateProjectionMatrix();
        this.smoothPos.copy(camPos);
        this.smoothLook.copy(lookTarget);
        this.initialized = true;
        return;
      }

      const orbitAngle = Math.sin(elapsed * 0.22) * 0.22;
      const back = ps.tangent2D.clone().multiplyScalar(-6.4);
      const side = ps.right2D.clone().multiplyScalar(2.6 + Math.sin(orbitAngle) * 2.0);
      const camPos = physics.worldPos.clone().add(back).add(side).add(new THREE.Vector3(0, 2.75, 0));
      const lookTarget = physics.worldPos
        .clone()
        .addScaledVector(ps.tangent2D, 32)
        .addScaledVector(ps.right2D, 8)
        .add(new THREE.Vector3(0, -3.5, 0));

      this.camera.position.copy(camPos);
      this.camera.lookAt(lookTarget);
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();
      this.smoothPos.copy(camPos);
      this.smoothLook.copy(lookTarget);
      this.initialized = true;
      return;
    }

    if (this.mode === 'first' && bike) {
      const eyePos = new THREE.Vector3();
      const bikeQuat = new THREE.Quaternion();
      bike.getHelmetCameraPose(eyePos, bikeQuat);

      this.camera.position.copy(eyePos);
      this.camera.quaternion.copy(bikeQuat);

      if (shakeAmp > 0.001) {
        this.camera.position.x += (Math.random() - 0.5) * shakeAmp * 0.14;
        this.camera.position.y += (Math.random() - 0.5) * shakeAmp * 0.14;
      }

      // Close near plane in Helmet Cam so rider's forearms, wrists & gloved hands are never sliced off
      if (this.camera.near !== 0.06) {
        this.camera.near = 0.06;
      }
      const targetFov = 78 + Math.min(1, physics.speed / 30) * 10;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();
      this.initialized = false;
      return;
    }

    if (this.camera.near !== 0.25) {
      this.camera.near = 0.25;
      this.camera.updateProjectionMatrix();
    }

    if (this.mode === 'side') {
      this.updateSideScrollerCamera(dt, physics, path, shakeAmp);
      return;
    }

    // 3rd-Person Over-Shoulder Chase Camera (branch- & wallSide-aware!)
    const ps = path.samplePath(physics.s, physics.branch);
    const aheadS = Math.min(path.totalLength, physics.s + 18);
    const psAhead = path.samplePath(aheadS, physics.branch);

    const chaseDir = ps.tangent2D
      .clone()
      .lerp(
        new THREE.Vector3(physics.forwardDir.x, 0, physics.forwardDir.z).normalize(),
        physics.grounded ? 0.52 : 0.20
      )
      .normalize();
    const chaseRight = new THREE.Vector3(-chaseDir.z, 0, chaseDir.x);

    // Mirror over-shoulder framing toward the gorge side (+0.62 on Left Wall, 0 centered on Bridges, -0.62 on Right Wall!)
    const targetShoulder = ps.wallSide === -1 ? 0.62 : ps.wallSide === 1 ? -0.62 : 0.0;
    this.smoothShoulder += (targetShoulder - this.smoothShoulder) * Math.min(1, dt * 2.8);

    const dropAhead = Math.max(0, ps.ledgeY - psAhead.ledgeY);
    const dropExtraHeight = Math.min(2.6, dropAhead * 0.18);
    const bridgeExtraHeight = ps.onBridge ? 0.38 : 0.0;

    const desiredPos = physics.worldPos
      .clone()
      .addScaledVector(chaseDir, ps.onBridge ? -5.55 : -5.15)
      .addScaledVector(chaseRight, this.smoothShoulder)
      .add(new THREE.Vector3(0, 2.22 + dropExtraHeight + bridgeExtraHeight, 0));

    // Keep camera safely out of whichever side has the rising cliff wall!
    const lateralFromCenter = desiredPos.clone().sub(ps.trailPos).dot(ps.right2D);
    if (ps.leftBound === 'wall' && lateralFromCenter < -ps.halfWidth + 1.0) {
      const push = -ps.halfWidth + 1.0 - lateralFromCenter;
      desiredPos.addScaledVector(ps.right2D, push);
    } else if (ps.rightBound === 'wall' && lateralFromCenter > ps.halfWidth - 1.0) {
      const push = lateralFromCenter - (ps.halfWidth - 1.0);
      desiredPos.addScaledVector(ps.right2D, -push);
    }

    const desiredLook = physics.worldPos
      .clone()
      .addScaledVector(chaseDir, 14.5)
      .addScaledVector(chaseRight, this.smoothShoulder * 0.55)
      .add(new THREE.Vector3(0, 1.35 - Math.min(4.8, dropAhead * 0.32), 0));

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
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.camera.updateProjectionMatrix();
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
    const targetFwd = ps.tangent2D.clone().lerp(psMid.tangent2D, 0.45).normalize();

    if (!this.initialized) {
      this.sideTheta = targetTheta;
      this.smoothFwd.copy(targetFwd);
      this.smoothBikeY = physics.worldPos.y;
    } else {
      const thetaRate = ps.onBridge ? 4.8 : 3.2;
      this.sideTheta += (targetTheta - this.sideTheta) * (1 - Math.exp(-thetaRate * dt));
      this.smoothFwd.lerp(targetFwd, 1 - Math.exp(-5.0 * dt)).normalize();
      // Gently filter vertical chatter over trail bumps while tracking drops & big air responsively
      const yRate = physics.grounded ? 6.8 : 4.2;
      this.smoothBikeY += (physics.worldPos.y - this.smoothBikeY) * (1 - Math.exp(-yRate * dt));
    }

    const fwd = this.smoothFwd;
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);

    const speedNorm = Math.min(1, physics.speed / 31);
    const airBoost = Math.min(1, Math.max(0, physics.airTime - 0.08) / 0.85);
    const dropAhead = Math.max(0, ps.ledgeY - psFar.ledgeY);

    // Measure exact distance across the gorge so narrow biomes (Black Gorge / bridge headlands) NEVER clip the far wall!
    const gorgeSpan = dw.leftPos.distanceTo(dw.rightPos);
    const safeMaxSideDist = Math.max(11.5, gorgeSpan * 0.56 - 4.0);

    // Smooth blend weight: 0 when in pure side-profile on canyon wall, 1 when swinging behind rider at bridge mid-span
    const rearSweepW = Math.pow(Math.max(0, Math.sin(this.sideTheta)), 2.2);

    const sideBaseDist = Math.min(
      safeMaxSideDist,
      16.2 + speedNorm * 4.4 + airBoost * 4.2 + Math.min(3.8, dropAhead * 0.24)
    );
    const bridgeRearDist = 9.8 + speedNorm * 2.4 + airBoost * 2.2;
    const radialDist = sideBaseDist * (1 - rearSweepW) + bridgeRearDist * rearSweepW;

    // Horizontal offset vector around bike: +right at theta=0, -fwd at theta=PI/2, -right at theta=PI
    const offsetDir = new THREE.Vector3()
      .addScaledVector(right, Math.cos(this.sideTheta))
      .addScaledVector(fwd, -Math.sin(this.sideTheta))
      .normalize();

    // Anchor horizontally near trail centerline (with subtle bike bias) so side-to-side lane dodging stays smooth
    const anchorX = ps.trailPos.x * 0.65 + physics.worldPos.x * 0.35;
    const anchorZ = ps.trailPos.z * 0.65 + physics.worldPos.z * 0.35;

    const camHeight =
      3.1 +
      speedNorm * 0.8 +
      airBoost * 1.8 +
      Math.min(2.6, dropAhead * 0.16) +
      rearSweepW * 1.1;

    // offsetDir already trails ~9 deg aft (-sin(0.16)*18 ≈ -2.9m), placing rider squarely in the trailing ~28..32% third!
    const desiredPos = new THREE.Vector3(
      anchorX + offsetDir.x * radialDist,
      this.smoothBikeY + camHeight,
      anchorZ + offsetDir.z * radialDist
    );

    // Look ahead along the upcoming slope & landing zone (~18..22 deg ahead of bike = ~70% clear forward view)
    const lookAhead = 5.4 + speedNorm * 3.6 + airBoost * 1.4 + rearSweepW * 5.8;
    const lookDropBias = Math.min(5.2, dropAhead * 0.28);
    const desiredLook = new THREE.Vector3(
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

    // Crisp telephoto framing (50..56 deg) compresses towering canyon walls & sharpens bike silhouette
    const targetFov = 50 + speedNorm * 4.5 + airBoost * 2.8 + rearSweepW * 8.5;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 5.5);
    this.camera.updateProjectionMatrix();
  }
}
