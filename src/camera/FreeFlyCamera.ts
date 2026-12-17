import * as THREE from 'three';

export interface FreeFlyInput {
  forward: number; // -1..1 (W/S)
  right: number; // -1..1 (D/A)
  up: number; // -1..1 (E,Space / Q,C,Ctrl)
  lookDx: number; // mouse drag pixels X
  lookDy: number; // mouse drag pixels Y
  keyYaw: number; // -1..1 (ArrowLeft/ArrowRight)
  keyPitch: number; // -1..1 (ArrowUp/ArrowDown)
  fast: boolean; // Shift
  slow: boolean; // Alt
  speedWheelSteps: number; // scroll wheel / +/-
}

export interface FreeFlyState {
  active: boolean;
  pos: { x: number; y: number; z: number };
  yawDeg: number;
  pitchDeg: number;
  speed: number;
  showRoofs: boolean;
  hideHud: boolean;
}

/**
 * Lightweight 6-DOF Free-Fly Debug / Inspection Camera.
 * Lets both players (for bug reports with F9) and developers fly anywhere in the canyon
 * while the ride stays frozen in place.
 */
export class FreeFlyCamera {
  active = false;
  speed = 28;
  readonly minSpeed = 3;
  readonly maxSpeed = 260;
  showRoofs = true;
  hideHud = false;

  /** Yaw in radians (0 = -Z, +90° = -X), matching DebugSnapshot's `atan2(-dir.x, -dir.z)`. */
  yaw = 0;
  /** Pitch in radians, clamped to ±88°. */
  pitch = 0;

  readonly position = new THREE.Vector3();
  private readonly velocity = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpMove = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private prevNear = 0.25;
  private prevFov = 64;

  /** Initializes free-fly seamlessly from the current camera transform (zero jump). */
  enterFromCamera(camera: THREE.PerspectiveCamera): void {
    this.prevNear = camera.near;
    this.prevFov = camera.fov;
    this.position.copy(camera.position);
    this.velocity.set(0, 0, 0);

    const lookDir = this.tmpFwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    this.yaw = Math.atan2(-lookDir.x, -lookDir.z);
    this.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(lookDir.y, -1, 1)), -1.53, 1.53);

    this.active = true;
    this.hideHud = false;
    this.applyToCamera(camera);
  }

  exit(camera: THREE.PerspectiveCamera): void {
    if (!this.active) return;
    this.active = false;
    this.velocity.set(0, 0, 0);
    if (camera.near !== this.prevNear || Math.abs(camera.fov - this.prevFov) > 1e-4) {
      camera.near = this.prevNear;
      camera.fov = this.prevFov;
      camera.updateProjectionMatrix();
    }
  }

  /** Teleports the free-fly camera to an exact world coordinate and yaw/pitch (in degrees). */
  setPose(
    camera: THREE.PerspectiveCamera,
    pos: { x: number; y: number; z: number },
    yawDeg?: number,
    pitchDeg?: number
  ): void {
    this.position.set(pos.x, pos.y, pos.z);
    this.velocity.set(0, 0, 0);
    if (yawDeg !== undefined && Number.isFinite(yawDeg)) {
      this.yaw = THREE.MathUtils.degToRad(yawDeg);
    }
    if (pitchDeg !== undefined && Number.isFinite(pitchDeg)) {
      this.pitch = THREE.MathUtils.clamp(THREE.MathUtils.degToRad(pitchDeg), -1.53, 1.53);
    }
    this.applyToCamera(camera);
  }

  /** Aims the free-fly camera at a specific world target point. */
  lookAt(camera: THREE.PerspectiveCamera, target: { x: number; y: number; z: number }): void {
    const dir = this.tmpFwd
      .set(target.x - this.position.x, target.y - this.position.y, target.z - this.position.z);
    if (dir.lengthSq() < 1e-6) return;
    dir.normalize();
    this.yaw = Math.atan2(-dir.x, -dir.z);
    this.pitch = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)), -1.53, 1.53);
    this.applyToCamera(camera);
  }

  adjustSpeed(wheelSteps: number): number {
    if (!Number.isFinite(wheelSteps) || Math.abs(wheelSteps) < 1e-4) return this.speed;
    // Scroll up (-wheelSteps) increases speed; scroll down (+wheelSteps) decreases speed
    this.speed = THREE.MathUtils.clamp(this.speed * Math.exp(-wheelSteps * 0.14), this.minSpeed, this.maxSpeed);
    return this.speed;
  }

  update(dt: number, input: FreeFlyInput, camera: THREE.PerspectiveCamera): void {
    if (!this.active) return;

    if (Math.abs(input.speedWheelSteps) > 1e-4) {
      this.adjustSpeed(input.speedWheelSteps);
    }

    // Mouse drag look + arrow key look
    const mouseSens = 0.0042;
    const keyTurnSpeed = 1.85;
    this.yaw -= input.lookDx * mouseSens + input.keyYaw * keyTurnSpeed * dt;
    this.pitch = THREE.MathUtils.clamp(
      this.pitch - input.lookDy * mouseSens + input.keyPitch * keyTurnSpeed * dt,
      -1.53,
      1.53
    );

    this.tmpEuler.set(this.pitch, this.yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(this.tmpEuler);

    // Camera-relative horizontal/3D forward & right + world-up vertical movement
    const fwd = this.tmpFwd.set(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
    const right = this.tmpRight.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();

    const move = this.tmpMove
      .set(0, 0, 0)
      .addScaledVector(fwd, input.forward)
      .addScaledVector(right, input.right);
    move.y += input.up;
    if (move.lengthSq() > 1e-6) {
      move.normalize();
    }

    const mult = input.fast ? 3.2 : input.slow ? 0.25 : 1.0;
    const targetSpeed = this.speed * mult;
    const damp = 1 - Math.exp(-14 * dt);
    this.velocity.lerp(move.multiplyScalar(targetSpeed), damp);
    this.position.addScaledVector(this.velocity, dt);

    this.applyToCamera(camera);
  }

  applyToCamera(camera: THREE.PerspectiveCamera): void {
    if (camera.near !== 0.2 || Math.abs(camera.fov - 72) > 1e-4) {
      camera.near = 0.2;
      camera.fov = 72;
      camera.updateProjectionMatrix();
    }
    this.tmpEuler.set(this.pitch, this.yaw, 0, 'YXZ');
    camera.position.copy(this.position);
    camera.quaternion.setFromEuler(this.tmpEuler);
    camera.updateMatrixWorld();
  }

  getState(): FreeFlyState {
    return {
      active: this.active,
      pos: { x: this.position.x, y: this.position.y, z: this.position.z },
      yawDeg: THREE.MathUtils.radToDeg(this.yaw),
      pitchDeg: THREE.MathUtils.radToDeg(this.pitch),
      speed: this.speed,
      showRoofs: this.showRoofs,
      hideHud: this.hideHud,
    };
  }
}
