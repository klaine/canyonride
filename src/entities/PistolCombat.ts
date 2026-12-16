import * as THREE from 'three';
import { InputManager } from '../core/InputManager';
import { DirtBike } from './DirtBike';

export interface ShootableTarget {
  id: number;
  kind: 'bandit_head' | 'bandit_body' | 'bullseye' | 'barrel';
  worldPos: THREE.Vector3;
  radius: number;
  active: boolean;
}

export interface ShotHitResult {
  hitTarget: ShootableTarget;
  hitPoint: THREE.Vector3;
}

interface TracerBeam {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

export class PistolCombat {
  readonly maxAmmo = 8;
  ammo = 8;
  isReloading = false;
  reloadProgress = 0;
  reloadDuration = 0.85;
  trickReloadActive = false;

  shotsFired = 0;
  shotsHit = 0;
  hitMarkerTimer = 0;
  hitMarkerCritical = false;

  readonly aimWorldPoint = new THREE.Vector3();
  private fireCooldown = 0;
  private muzzleFlashTimer = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly tracers: TracerBeam[] = [];
  private readonly tracerGeo = new THREE.CylinderGeometry(0.022, 0.022, 1, 6);
  private readonly tracerMat = new THREE.MeshBasicMaterial({
    color: 0xffd278,
    transparent: true,
    opacity: 0.95,
  });

  private readonly flashMesh: THREE.Mesh;
  private readonly flashLight: THREE.PointLight;
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.tracerGeo.rotateX(Math.PI * 0.5);

    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xffe49e,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashMesh = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), flashMat);
    this.flashMesh.visible = false;
    scene.add(this.flashMesh);

    this.flashLight = new THREE.PointLight(0xffb44c, 0, 14);
    scene.add(this.flashLight);
  }

  reset(): void {
    this.ammo = this.maxAmmo;
    this.isReloading = false;
    this.reloadProgress = 0;
    this.trickReloadActive = false;
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.fireCooldown = 0;
    this.hitMarkerTimer = 0;
    this.muzzleFlashTimer = 0;
    this.flashMesh.visible = false;
    this.flashLight.intensity = 0;
    for (const tr of this.tracers) {
      this.scene.remove(tr.mesh);
    }
    this.tracers.length = 0;
  }

  startReload(isAirborne: boolean): boolean {
    if (this.isReloading || this.ammo >= this.maxAmmo) return false;
    this.isReloading = true;
    this.reloadProgress = 0;
    this.trickReloadActive = isAirborne;
    this.reloadDuration = isAirborne ? 0.48 : 0.85;
    return true;
  }

  update(
    dt: number,
    input: InputManager,
    camera: THREE.Camera,
    bike: DirtBike,
    isAirborne: boolean,
    targets: ShootableTarget[],
    onFired: () => void,
    onReloaded: (trickReload: boolean) => void,
    onHit: (result: ShotHitResult) => void
  ): void {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.hitMarkerTimer > 0) this.hitMarkerTimer = Math.max(0, this.hitMarkerTimer - dt);

    // Update muzzle flash decay
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.flashMesh.visible = false;
        this.flashLight.intensity = 0;
      } else {
        this.flashLight.intensity = (this.muzzleFlashTimer / 0.055) * 6.5;
      }
    }

    // Update tracers
    for (let i = this.tracers.length - 1; i >= 0; i--) {
      const tr = this.tracers[i];
      tr.life -= dt;
      if (tr.life <= 0) {
        this.scene.remove(tr.mesh);
        (tr.mesh.material as THREE.Material).dispose();
        this.tracers.splice(i, 1);
      } else {
        (tr.mesh.material as THREE.MeshBasicMaterial).opacity = tr.life / tr.maxLife;
      }
    }

    // Compute world aim ray from camera through mouse reticle
    this.raycaster.setFromCamera(input.mouseNDC, camera);
    const ray = this.raycaster.ray;
    this.aimWorldPoint.copy(ray.origin).addScaledVector(ray.direction, 90);

    // Handle Reload
    if (input.wasPressed('KeyR')) {
      this.startReload(isAirborne);
    }
    if (this.isReloading) {
      this.reloadProgress += dt / this.reloadDuration;
      if (this.reloadProgress >= 1.0) {
        this.isReloading = false;
        this.reloadProgress = 0;
        this.ammo = this.maxAmmo;
        onReloaded(this.trickReloadActive);
        this.trickReloadActive = false;
      }
    }

    // Handle Firing (semi-auto click or steady hold fire at 5.5 RPS)
    if (!this.isReloading && this.fireCooldown <= 0 && input.firingHeld) {
      if (this.ammo <= 0) {
        this.startReload(isAirborne);
        return;
      }

      this.ammo--;
      this.shotsFired++;
      this.fireCooldown = 0.18;
      bike.triggerRecoil();
      onFired();

      const muzzlePos = bike.getMuzzleWorldPos(new THREE.Vector3());
      this.spawnMuzzleFlash(muzzlePos);

      // Evaluate hit with subtle 2.9 degree bullet magnetism cone for fluid high-speed gunplay
      const hit = this.findBestConeHit(ray, targets);
      const endPoint = hit
        ? hit.hitPoint
        : ray.origin.clone().addScaledVector(ray.direction, 130);

      this.spawnTracer(muzzlePos, endPoint);

      if (hit) {
        this.shotsHit++;
        this.hitMarkerTimer = 0.18;
        this.hitMarkerCritical = hit.hitTarget.kind === 'bandit_head' || hit.hitTarget.kind === 'bullseye';
        onHit(hit);
      }

      if (this.ammo === 0) {
        this.startReload(isAirborne);
      }
    }
  }

  private findBestConeHit(ray: THREE.Ray, targets: ShootableTarget[]): ShotHitResult | null {
    const maxRange = 145;
    const coneSin = Math.sin(THREE.MathUtils.degToRad(3.1));

    let bestTarget: ShootableTarget | null = null;
    let bestScore = Infinity;
    const toTarget = new THREE.Vector3();

    for (const t of targets) {
      if (!t.active) continue;
      toTarget.subVectors(t.worldPos, ray.origin);
      const along = toTarget.dot(ray.direction);
      if (along < 1.5 || along > maxRange) continue;

      // Closest distance from target sphere center to camera aim ray
      const perpSq = toTarget.lengthSq() - along * along;
      const perp = Math.sqrt(Math.max(0, perpSq));

      // Combine physical radius + angular magnetism allowance
      const effectiveRadius = t.radius + along * coneSin;
      if (perp <= effectiveRadius) {
        // Prioritize headshots over body hits at similar alignment, and closer alignment overall
        const normDist = perp / effectiveRadius;
        const headBonus = t.kind === 'bandit_head' ? -0.18 : 0;
        const score = normDist + along * 0.002 + headBonus;
        if (score < bestScore) {
          bestScore = score;
          bestTarget = t;
        }
      }
    }

    if (!bestTarget) return null;
    return {
      hitTarget: bestTarget,
      hitPoint: bestTarget.worldPos.clone(),
    };
  }

  private spawnMuzzleFlash(pos: THREE.Vector3): void {
    this.flashMesh.position.copy(pos);
    this.flashMesh.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
    this.flashMesh.scale.setScalar(0.85 + Math.random() * 0.45);
    this.flashMesh.visible = true;

    this.flashLight.position.copy(pos);
    this.flashLight.intensity = 6.5;
    this.muzzleFlashTimer = 0.055;
  }

  private spawnTracer(start: THREE.Vector3, end: THREE.Vector3): void {
    const dist = start.distanceTo(end);
    if (dist < 0.2) return;
    const mat = this.tracerMat.clone();
    const mesh = new THREE.Mesh(this.tracerGeo, mat);
    mesh.position.lerpVectors(start, end, 0.5);
    mesh.scale.set(1, 1, dist);
    mesh.lookAt(end);
    this.scene.add(mesh);
    this.tracers.push({ mesh, life: 0.085, maxLife: 0.085 });
  }

  dispose(): void {
    this.tracerGeo.dispose();
    this.tracerMat.dispose();
    this.flashMesh.geometry.dispose();
    (this.flashMesh.material as THREE.Material).dispose();
  }
}
