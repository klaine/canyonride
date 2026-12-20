import * as THREE from 'three';
import type { PlayerInput } from '../core/InputManager';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';
import type { WorldObstacleIndex } from '../world/WorldObstacles';
import { HitDice } from './HitDice';

export interface PistolShooter {
  triggerRecoil(): void;
  getMuzzleWorldPos(out: THREE.Vector3): THREE.Vector3;
}

export interface ShootableTarget {
  id: number;
  kind: 'bandit_head' | 'bandit_body' | 'bullseye' | 'barrel' | 'rival_rider';
  worldPos: THREE.Vector3;
  radius: number;
  active: boolean;
  /** Auto-aim preference overriding the per-kind default (higher is picked first). */
  priority?: number;
  /** In flight across the sight right now (a clay pigeon): harder for the dice to hit. */
  moving?: boolean;
}

export interface ShotHitResult {
  hitTarget: ShootableTarget;
  hitPoint: THREE.Vector3;
  /** An auto-aimed shot that rolled a critical hit (see `HitDice`): a body shot counts as a headshot. */
  critical?: boolean;
}

interface TracerSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  life: number;
  maxLife: number;
  active: boolean;
}

const TRACER_POOL_SIZE = 6;

interface ConeCandidate {
  target: ShootableTarget;
  along: number;
  perp: number;
  directHit: boolean;
  score: number;
}

/** Strict weak ordering: rank by composite score where direct hits get strong priority and closer beats farther */
function compareConeCandidates(a: ConeCandidate, b: ConeCandidate): number {
  const keyA = (a.directHit ? -2.0 : 0) + a.score + a.along * 0.008;
  const keyB = (b.directHit ? -2.0 : 0) + b.score + b.along * 0.008;
  return keyA - keyB;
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

  /** Settles shots that auto-aim lined up; shots aimed by hand never touch it. */
  readonly dice = new HitDice();

  readonly aimWorldPoint = new THREE.Vector3();
  private fireCooldown = 0;
  private autoAimed = false;
  private steadyFor = 0;
  private shooterSpeed = 0;
  private muzzleFlashTimer = 0;

  private readonly raycaster = new THREE.Raycaster();
  private readonly sidePlane = new THREE.Plane();
  private readonly sidePlaneHit = new THREE.Vector3();
  private readonly tracerPool: TracerSlot[] = [];
  private tracerCursor = 0;
  private readonly tracerGeo = new THREE.CylinderGeometry(0.015, 0.032, 1, 6);

  // Pre-allocated scratch vectors for zero-allocation firing & cone magnetism
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpMissEnd = new THREE.Vector3();
  private readonly tmpRawTarget = new THREE.Vector3();
  private readonly tmpMuzzleDir = new THREE.Vector3();
  private readonly tmpToTarget = new THREE.Vector3();
  private readonly candidateScratch: ConeCandidate[] = [];
  /** Every candidate object made so far; `candidateScratch` borrows from it by index each shot. */
  private readonly candidatePool: ConeCandidate[] = [];
  /** Reused every shot: `onHit` must read it before the next trigger pull. */
  private readonly shotHit: ShotHitResult = { hitTarget: null as unknown as ShootableTarget, hitPoint: new THREE.Vector3(), critical: false };
  private readonly tmpSegVec = new THREE.Vector3();
  private readonly tmpSegDir = new THREE.Vector3();
  private readonly tmpToOther = new THREE.Vector3();

  private readonly flashGroup = new THREE.Group();
  private readonly flashLight: THREE.PointLight | null;
  private readonly flashGeos: THREE.BufferGeometry[] = [];
  private readonly flashMats: THREE.Material[] = [];
  private readonly scene: THREE.Scene;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.tracerGeo.rotateX(Math.PI * 0.5);

    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffdf88,
        transparent: true,
        opacity: 0.96,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.tracerGeo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.tracerPool.push({ mesh, mat, life: 0, maxLife: 0.085, active: false });
    }

    // Multi-layered star-burst revolver muzzle flash (bright hot core + crossed flame plumes)
    const coreGeo = new THREE.OctahedronGeometry(0.11, 1);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfff8dc,
      transparent: true,
      opacity: 0.96,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const petalGeo = new THREE.ConeGeometry(0.085, 0.34, 5);
    const petalMat = new THREE.MeshBasicMaterial({
      color: 0xffa638,
      transparent: true,
      opacity: 0.86,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flashGeos.push(coreGeo, petalGeo);
    this.flashMats.push(coreMat, petalMat);

    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.flashGroup.add(coreMesh);
    for (let i = 0; i < 4; i++) {
      const p = new THREE.Mesh(petalGeo, petalMat);
      p.rotation.z = (i * Math.PI) / 2 + Math.PI * 0.25;
      p.rotation.x = Math.PI * 0.42;
      p.position.z = -0.10;
      this.flashGroup.add(p);
    }
    this.flashGroup.visible = false;
    scene.add(this.flashGroup);

    // Keep mobile NUM_POINT_LIGHTS === 0 invariant intact (avoid triggering PointLight shader variant on phones!)
    if (!IS_MOBILE_LITE) {
      this.flashLight = new THREE.PointLight(0xffb84d, 0, 16);
      scene.add(this.flashLight);
    } else {
      this.flashLight = null;
    }
  }

  reset(): void {
    this.ammo = this.maxAmmo;
    this.isReloading = false;
    this.reloadProgress = 0;
    this.trickReloadActive = false;
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.dice.reset();
    this.fireCooldown = 0;
    this.hitMarkerTimer = 0;
    this.muzzleFlashTimer = 0;
    this.flashGroup.visible = false;
    if (this.flashLight) this.flashLight.intensity = 0;
    for (const tr of this.tracerPool) {
      tr.active = false;
      tr.life = 0;
      tr.mesh.visible = false;
    }
  }

  /**
   * Call before `update`. While auto-aim is doing the pointing a shot that reaches its target is decided by
   * a dice roll (range, speed, air and how long the sight has been steady all count); otherwise by the sight.
   */
  setAutoAimed(autoAimed: boolean, steadyFor = 0, shooterSpeed = 0): void {
    this.autoAimed = autoAimed;
    this.steadyFor = steadyFor;
    this.shooterSpeed = shooterSpeed;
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
    input: PlayerInput,
    camera: THREE.Camera,
    shooter: PistolShooter,
    isAirborne: boolean,
    targets: ShootableTarget[],
    onFired: () => void,
    onReloaded: (trickReload: boolean) => void,
    onHit: (result: ShotHitResult) => void,
    sideAimPlane?: { point: THREE.Vector3; normal: THREE.Vector3 },
    obstacles?: WorldObstacleIndex,
    playerS = 0,
    onObstacleHit?: (point: THREE.Vector3, normal: THREE.Vector3) => void
  ): void {
    if (this.fireCooldown > 0) this.fireCooldown -= dt;
    if (this.hitMarkerTimer > 0) this.hitMarkerTimer = Math.max(0, this.hitMarkerTimer - dt);

    // Update muzzle flash decay
    if (this.muzzleFlashTimer > 0) {
      this.muzzleFlashTimer -= dt;
      if (this.muzzleFlashTimer <= 0) {
        this.flashGroup.visible = false;
        if (this.flashLight) this.flashLight.intensity = 0;
      } else {
        const frac = this.muzzleFlashTimer / 0.06;
        if (this.flashLight) this.flashLight.intensity = frac * 7.2;
        this.flashGroup.scale.setScalar(0.75 + frac * 0.65);
      }
    }

    // Update pooled tracers (zero scene graph churn or material disposal)
    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      const tr = this.tracerPool[i];
      if (!tr.active) continue;
      tr.life -= dt;
      if (tr.life <= 0) {
        tr.active = false;
        tr.mesh.visible = false;
      } else {
        tr.mat.opacity = tr.life / tr.maxLife;
      }
    }

    // Compute world aim ray from camera through mouse reticle
    this.raycaster.setFromCamera(input.mouseNDC, camera);
    const ray = this.raycaster.ray;
    let hasSidePlaneHit = false;
    if (sideAimPlane) {
      this.sidePlane.setFromNormalAndCoplanarPoint(sideAimPlane.normal, sideAimPlane.point);
      if (
        ray.intersectPlane(this.sidePlane, this.sidePlaneHit) &&
        this.sidePlaneHit.distanceTo(sideAimPlane.point) < 150
      ) {
        this.aimWorldPoint.copy(this.sidePlaneHit);
        this.tmpMissEnd.copy(this.sidePlaneHit);
        hasSidePlaneHit = true;
      } else {
        this.aimWorldPoint.copy(ray.origin).addScaledVector(ray.direction, 90);
      }
    } else {
      this.aimWorldPoint.copy(ray.origin).addScaledVector(ray.direction, 90);
    }

    // Handle Reload (KeyR or Touch Reload button / ammo tap)
    if (input.reloadJustPressed) {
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

    // Handle Firing (instant tap / semi-auto click or steady hold fire at 5.5 RPS)
    if (!this.isReloading && this.fireCooldown <= 0 && (input.firingHeld || input.firingJustPressed)) {
      if (this.ammo <= 0) {
        this.startReload(isAirborne);
        return;
      }

      this.ammo--;
      this.shotsFired++;
      this.fireCooldown = 0.18;
      shooter.triggerRecoil();
      onFired();

      const muzzlePos = shooter.getMuzzleWorldPos(this.tmpMuzzlePos);

      // 1. Check solid world obstacles along the camera crosshair ray first
      const camObsHit = obstacles
        ? obstacles.castRay(ray.origin, ray.direction, 155, playerS, 0.45)
        : null;
      const camWallDist = camObsHit ? camObsHit.distance : Infinity;

      // 2. Evaluate hit with bullet magnetism while strictly preventing shots through cliffs, boulders, bridges, or closer targets
      // Slightly wider cone assist on touchscreens so high-speed tap/drag gunplay feels crisp and natural
      const coneRadius = (sideAimPlane ? 3.9 : 3.1) + (input.isTouchActive ? 0.95 : 0);
      let hit = this.findBestConeHit(
        ray,
        muzzlePos,
        targets,
        coneRadius,
        obstacles,
        playerS,
        camWallDist,
        Boolean(sideAimPlane)
      );

      // 3. Auto-aim put the sight there, so the dice decide whether the bullet does what the sight says
      let wideOf: ShootableTarget | null = null;
      if (hit && this.autoAimed) {
        const roll = this.dice.roll({
          targetKind: hit.hitTarget.kind,
          distance: muzzlePos.distanceTo(hit.hitTarget.worldPos),
          shooterSpeed: this.shooterSpeed,
          airborne: isAirborne,
          steadyFor: this.steadyFor,
          targetMoving: hit.hitTarget.moving === true,
        });
        if (roll.outcome === 'crit') {
          hit.critical = true;
        } else if (roll.outcome !== 'hit') {
          wideOf = hit.hitTarget;
          hit = null;
        }
      }

      let endPoint: THREE.Vector3;
      if (hit) {
        endPoint = hit.hitPoint;
      } else if (wideOf) {
        endPoint = this.missPast(muzzlePos, wideOf, obstacles, playerS, onObstacleHit);
      } else {
        const rawTarget = sideAimPlane
          ? hasSidePlaneHit
            ? this.tmpRawTarget.copy(this.tmpMissEnd)
            : this.tmpRawTarget.copy(ray.origin).addScaledVector(ray.direction, 130)
          : camObsHit
            ? this.tmpRawTarget.copy(camObsHit.point)
            : this.tmpRawTarget.copy(ray.origin).addScaledVector(ray.direction, 130);
        const muzzleDir = this.tmpMuzzleDir.subVectors(rawTarget, muzzlePos);
        const rawDist = muzzleDir.length();
        let obsHit = sideAimPlane ? null : camObsHit;
        if (obstacles && rawDist > 0.25) {
          muzzleDir.multiplyScalar(1 / rawDist);
          const castMax = sideAimPlane ? Math.max(rawDist, 130) : rawDist + 0.35;
          const muzzleObs = obstacles.castRay(muzzlePos, muzzleDir, castMax, playerS, 0.18);
          if (muzzleObs) {
            obsHit = muzzleObs;
          }
        }
        if (obsHit) {
          endPoint = obsHit.point;
          onObstacleHit?.(obsHit.point, obsHit.normal);
        } else {
          endPoint = rawTarget;
        }
      }

      this.spawnMuzzleFlash(muzzlePos, endPoint);
      this.spawnTracer(muzzlePos, endPoint);

      if (hit) {
        this.shotsHit++;
        this.hitMarkerTimer = 0.18;
        this.hitMarkerCritical =
          Boolean(hit.critical) ||
          hit.hitTarget.kind === 'bandit_head' ||
          hit.hitTarget.kind === 'bullseye' ||
          hit.hitTarget.kind === 'rival_rider';
        onHit(hit);
      }

      if (this.ammo === 0) {
        this.startReload(isAirborne);
      }
    }
  }

  /**
   * Where a shot that rolled a miss goes: just wide of the target and on past it, stopping at the first
   * rock in the way. Returns a scratch vector.
   */
  private missPast(
    muzzlePos: THREE.Vector3,
    target: ShootableTarget,
    obstacles: WorldObstacleIndex | undefined,
    playerS: number,
    onObstacleHit?: (point: THREE.Vector3, normal: THREE.Vector3) => void
  ): THREE.Vector3 {
    const dir = this.tmpMuzzleDir.subVectors(target.worldPos, muzzlePos);
    const dist = Math.max(0.5, dir.length());
    dir.multiplyScalar(1 / dist);
    // Any two directions square to the shot, then a random bearing around it
    const side = this.tmpSegDir.set(dir.z, 0, -dir.x);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    const up = this.tmpSegVec.crossVectors(side, dir);
    const bearing = Math.random() * Math.PI * 2;
    const wide = target.radius + 0.45 + Math.random() * 0.9;
    const end = this.tmpRawTarget
      .copy(target.worldPos)
      .addScaledVector(side, Math.cos(bearing) * wide)
      .addScaledVector(up, Math.sin(bearing) * wide);
    dir.subVectors(end, muzzlePos).normalize();
    const reach = dist + 22;
    end.copy(muzzlePos).addScaledVector(dir, reach);
    const blocked = obstacles?.castRay(muzzlePos, dir, reach, playerS, 0.18) ?? null;
    if (blocked) {
      end.copy(blocked.point);
      onObstacleHit?.(blocked.point, blocked.normal);
    }
    return end;
  }

  private findBestConeHit(
    ray: THREE.Ray,
    muzzlePos: THREE.Vector3,
    targets: ShootableTarget[],
    coneDeg = 3.1,
    obstacles?: WorldObstacleIndex,
    playerS = 0,
    camWallDist = Infinity,
    useAimPlane = false
  ): ShotHitResult | null {
    const maxRange = 155;
    const coneSin = Math.sin(THREE.MathUtils.degToRad(coneDeg));
    const toTarget = this.tmpToTarget;

    const candidates = this.candidateScratch;
    candidates.length = 0;

    for (const t of targets) {
      if (!t.active) continue;
      toTarget.subVectors(t.worldPos, ray.origin);
      const along = toTarget.dot(ray.direction);
      if (along < 1.5 || along > maxRange) continue;

      // Reject targets sitting behind a solid obstacle that the crosshair is directly aimed at
      const targetGrace = useAimPlane
        ? Math.max(2.2, t.radius * 1.5)
        : Math.min(0.65, t.radius * 0.75);
      if (along > camWallDist + targetGrace) continue;

      // Closest distance from target sphere center to camera aim ray
      const perpSq = toTarget.lengthSq() - along * along;
      const perp = Math.sqrt(Math.max(0, perpSq));

      // Combine physical radius + angular magnetism allowance
      const effectiveRadius = t.radius + along * coneSin;
      if (perp <= effectiveRadius) {
        const normDist = perp / effectiveRadius;
        const directHit = perp <= t.radius * 1.05;
        const headBonus = t.kind === 'bandit_head' ? -0.18 : 0;
        const score = normDist + along * 0.004 + headBonus;
        let cand = this.candidatePool[candidates.length];
        if (!cand) {
          cand = { target: t, along, perp, directHit, score };
          this.candidatePool.push(cand);
        } else {
          cand.target = t;
          cand.along = along;
          cand.perp = perp;
          cand.directHit = directHit;
          cand.score = score;
        }
        candidates.push(cand);
      }
    }

    if (candidates.length === 0) return null;

    candidates.sort(compareConeCandidates);

    // Pick the first candidate with unobstructed line-of-sight from BOTH camera and gun muzzle
    let bestTarget: ShootableTarget | null = null;
    for (const cand of candidates) {
      const t = cand.target;
      if (obstacles) {
        const marginEnd = Math.min(0.65, t.radius * 0.75);
        if (!obstacles.hasLineOfSight(ray.origin, t.worldPos, playerS, 0.45, marginEnd)) continue;
        if (!obstacles.hasLineOfSight(muzzlePos, t.worldPos, playerS, 0.18, marginEnd)) continue;
      }
      bestTarget = t;
      break;
    }

    if (!bestTarget) return null;

    // Prevent shooting through a closer solid target (e.g. steel fuel drum or closer bandit) directly along the muzzle line
    const segVec = this.tmpSegVec.subVectors(bestTarget.worldPos, muzzlePos);
    const segLen = segVec.length();
    if (segLen > 2.0) {
      const segDir = this.tmpSegDir.copy(segVec).multiplyScalar(1 / segLen);
      let closestBlockerDist = segLen - 1.2;
      const toOther = this.tmpToOther;
      for (const other of targets) {
        if (!other.active || other.id === bestTarget.id) continue;
        toOther.subVectors(other.worldPos, muzzlePos);
        const proj = toOther.dot(segDir);
        if (proj < 0.8 || proj >= closestBlockerDist) continue;
        const perpSq = toOther.lengthSq() - proj * proj;
        const blockRad = other.radius * 0.88;
        if (perpSq <= blockRad * blockRad) {
          closestBlockerDist = proj;
          bestTarget = other;
        }
      }
    }

    const out = this.shotHit;
    out.hitTarget = bestTarget;
    out.hitPoint.copy(bestTarget.worldPos);
    out.critical = false;
    return out;
  }

  private spawnMuzzleFlash(pos: THREE.Vector3, lookPoint: THREE.Vector3): void {
    this.flashGroup.position.copy(pos);
    this.flashGroup.lookAt(lookPoint);
    this.flashGroup.rotateZ(Math.random() * Math.PI * 2);
    this.flashGroup.scale.setScalar(0.95 + Math.random() * 0.40);
    this.flashGroup.visible = true;

    if (this.flashLight) {
      this.flashLight.position.copy(pos);
      this.flashLight.intensity = 7.2;
    }
    this.muzzleFlashTimer = 0.06;
  }

  private spawnTracer(start: THREE.Vector3, end: THREE.Vector3): void {
    const dist = start.distanceTo(end);
    if (dist < 0.2) return;
    const slot = this.tracerPool[this.tracerCursor];
    this.tracerCursor = (this.tracerCursor + 1) % TRACER_POOL_SIZE;
    slot.active = true;
    slot.life = 0.085;
    slot.maxLife = 0.085;
    slot.mat.opacity = 0.96;
    slot.mesh.position.lerpVectors(start, end, 0.5);
    slot.mesh.scale.set(1, 1, dist);
    slot.mesh.lookAt(end);
    slot.mesh.visible = true;
  }

  dispose(): void {
    this.tracerGeo.dispose();
    for (const tr of this.tracerPool) {
      this.scene.remove(tr.mesh);
      tr.mat.dispose();
    }
    this.scene.remove(this.flashGroup);
    if (this.flashLight) this.scene.remove(this.flashLight);
    for (const g of this.flashGeos) g.dispose();
    for (const m of this.flashMats) m.dispose();
  }
}
