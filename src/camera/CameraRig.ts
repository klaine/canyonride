import * as THREE from 'three';
import { CanyonPath } from '../world/CanyonPath';
import { BikePhysics } from '../entities/BikePhysics';
import { DirtBike } from '../entities/DirtBike';

export type CameraMode = 'third' | 'first';

export class CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  mode: CameraMode = 'third';

  private readonly smoothPos = new THREE.Vector3();
  private readonly smoothLook = new THREE.Vector3();
  private smoothShoulder = 0.62;
  private initialized = false;
  private trauma = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(64, aspect, 0.25, 11000);
  }

  toggleMode(): CameraMode {
    this.mode = this.mode === 'third' ? 'first' : 'third';
    return this.mode;
  }

  addShake(amount: number): void {
    this.trauma = Math.min(1.0, this.trauma + amount);
  }

  reset(physics: BikePhysics, path: CanyonPath): void {
    this.initialized = false;
    this.trauma = 0;
    this.smoothShoulder = 0.62;
    this.update(0.016, 0, physics, null, path, false);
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

      const targetFov = 82 + Math.min(1, physics.speed / 30) * 10;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();
      this.initialized = false;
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
}
