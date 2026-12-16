import * as THREE from 'three';
import { CanyonPath, PathBranch } from '../world/CanyonPath';
import { InputManager } from '../core/InputManager';
import { TrickSystem, LandingReport } from './TrickSystem';

export interface PhysicsEvents {
  landed?: LandingReport;
  scrapedWall?: boolean;
  fellOffCliff?: boolean;
  crashed?: boolean;
  finished?: boolean;
  switchedBranch?: PathBranch;
}

export class BikePhysics {
  s = 18;
  d = 0;
  y = 535;
  vy = 0;
  speed = 0;
  headingOffset = 0;
  pitch = 0;
  roll = 0;
  steerVisual = 0;
  branch: PathBranch = 'main';

  grounded = true;
  airTime = 0;
  preload = 0;
  frontComp = 0;
  rearComp = 0;

  hp = 100;
  readonly maxHp = 100;

  isRespawning = false;
  respawnTimer = 0;
  finished = false;
  offCliff = false;

  readonly worldPos = new THREE.Vector3();
  readonly worldQuat = new THREE.Quaternion();
  readonly forwardDir = new THREE.Vector3(0, 0, -1);

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly path: CanyonPath;
  private readonly tricks: TrickSystem;
  private wallScrapeCooldown = 0;

  constructor(path: CanyonPath, tricks: TrickSystem) {
    this.path = path;
    this.tricks = tricks;
    this.resetToStart();
  }

  resetToStart(): void {
    this.s = 16;
    this.d = 0;
    this.branch = 'main';
    const ps = this.path.samplePath(this.s, this.branch);
    this.y = ps.ledgeY;
    this.vy = 0;
    this.speed = 11;
    this.headingOffset = 0;
    this.pitch = Math.atan(ps.slopeTan);
    this.roll = 0;
    this.steerVisual = 0;
    this.grounded = true;
    this.airTime = 0;
    this.preload = 0;
    this.frontComp = 0;
    this.rearComp = 0;
    this.hp = this.maxHp;
    this.isRespawning = false;
    this.respawnTimer = 0;
    this.finished = false;
    this.offCliff = false;
    this.wallScrapeCooldown = 0;
    this.syncWorldTransform();
  }

  /** Dev helper for jumping directly to any arc-length / branch for visual verification */
  teleportTo(s: number, branch: PathBranch = 'main', d = 0): void {
    this.s = THREE.MathUtils.clamp(s, 16, this.path.totalLength - 60);
    this.branch = branch;
    this.d = d;
    const surf = this.path.getSurfaceInfo(this.s, this.d, undefined, this.branch);
    this.y = surf.groundY;
    this.vy = surf.slopeTan * 18;
    this.speed = 18;
    this.headingOffset = 0;
    this.pitch = Math.atan(surf.slopeTan);
    this.roll = 0;
    this.grounded = true;
    this.airTime = 0;
    this.offCliff = false;
    this.isRespawning = false;
    this.syncWorldTransform();
  }

  /**
   * Re-projects (d, headingOffset) onto a new spline branch so worldPos and worldYaw remain C0-continuous.
   */
  private switchBranchSeamless(nextBranch: PathBranch): void {
    if (this.branch === nextBranch) return;
    const psOld = this.path.samplePath(this.s, this.branch);
    const wx = psOld.trailPos.x + psOld.right2D.x * this.d;
    const wz = psOld.trailPos.z + psOld.right2D.z * this.d;

    const sinOld = Math.sin(this.headingOffset);
    const cosOld = Math.cos(this.headingOffset);
    const fwdX = psOld.tangent2D.x * cosOld + psOld.right2D.x * sinOld;
    const fwdZ = psOld.tangent2D.z * cosOld + psOld.right2D.z * sinOld;

    this.branch = nextBranch;
    const psNew = this.path.samplePath(this.s, nextBranch);
    this.d = (wx - psNew.trailPos.x) * psNew.right2D.x + (wz - psNew.trailPos.z) * psNew.right2D.z;
    const sinNew = fwdX * psNew.right2D.x + fwdZ * psNew.right2D.z;
    const cosNew = fwdX * psNew.tangent2D.x + fwdZ * psNew.tangent2D.z;
    this.headingOffset = Math.atan2(sinNew, cosNew);
  }

  applyDamage(amount: number): void {
    if (this.finished || this.isRespawning) return;
    this.hp = Math.max(0, this.hp - amount);
  }

  heal(amount: number): void {
    if (this.hp <= 0) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
  }

  step(dt: number, input: InputManager): PhysicsEvents {
    const events: PhysicsEvents = {};
    if (this.finished) return events;

    if (this.wallScrapeCooldown > 0) this.wallScrapeCooldown -= dt;

    if (this.isRespawning) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.respawnOnLedge();
      }
      this.syncWorldTransform();
      return events;
    }

    const ps = this.path.samplePath(this.s, this.branch);

    // 1. Speed, Throttle, Slope Gravity & Braking
    if (this.grounded) {
      const slopeAccel = -ps.slopeTan * 22.0;
      const drag = 0.012 * this.speed * this.speed + 1.4;
      let drive = 0;
      if (input.throttle) {
        drive = 22.5;
      } else if (input.brake) {
        drive = -26.0;
      } else {
        drive = this.speed < 19.5 ? 7.5 : 0;
      }

      this.speed += (drive + slopeAccel - drag * 0.25) * dt;
      this.speed = THREE.MathUtils.clamp(this.speed, 6.0, 32.5);
    } else {
      this.speed = Math.max(6.0, this.speed * (1 - 0.03 * dt));
    }

    // 2. Spline-Assisted Ledge & Bridge Steering (grounded)
    const steerCmd = (input.steerRight ? 1 : 0) - (input.steerLeft ? 1 : 0);
    if (this.grounded) {
      if (steerCmd !== 0) {
        const targetOffset = steerCmd * 0.48;
        this.headingOffset += (targetOffset - this.headingOffset) * Math.min(1, dt * 6.0);
      } else {
        // Slightly stronger spline centering on narrow gorge bridges so crossings feel confident & fluid
        const centerRate = ps.onBridge ? 8.2 : 6.2;
        this.headingOffset *= Math.exp(-centerRate * dt);
      }
      this.steerVisual += (steerCmd - this.steerVisual) * Math.min(1, dt * 10.0);
      const targetRoll = -this.steerVisual * 0.34 - ps.curvature * this.speed * 0.22;
      this.roll += (THREE.MathUtils.clamp(targetRoll, -0.52, 0.52) - this.roll) * Math.min(1, dt * 9.0);
    } else {
      this.steerVisual *= Math.exp(-5 * dt);
    }

    // 3. Advance along path coordinates (s, d) + Check Y-Fork Split & Merge
    const prevS = this.s;
    const ds = this.speed * Math.cos(this.headingOffset) * dt;
    const dd = this.speed * Math.sin(this.headingOffset) * dt;
    this.s += ds;
    this.d += dd;

    const fz = this.path.forkZone;
    if (this.branch === 'main' && prevS < fz.sSplitDecision && this.s >= fz.sSplitDecision) {
      const psM = this.path.samplePath(this.s, 'main');
      const psA = this.path.samplePath(this.s, 'alt');
      const wx = psM.trailPos.x + psM.right2D.x * this.d;
      const wz = psM.trailPos.z + psM.right2D.z * this.d;
      const distMainSq = (wx - psM.trailPos.x) ** 2 + (wz - psM.trailPos.z) ** 2;
      const distAltSq = (wx - psA.trailPos.x) ** 2 + (wz - psA.trailPos.z) ** 2;
      if (distAltSq < distMainSq) {
        this.switchBranchSeamless('alt');
        this.tricks.pushCallout('GORGE BRIDGE HIGH LINE!', 200, 'bonus', true);
        events.switchedBranch = 'alt';
      }
    } else if (this.branch === 'alt' && prevS < fz.sMergeEnd && this.s >= fz.sMergeEnd) {
      this.switchBranchSeamless('main');
      events.switchedBranch = 'main';
    }

    // Check Finish Line at river sandbar camp
    if (this.s >= this.path.totalLength - 42) {
      this.s = this.path.totalLength - 42;
      this.finished = true;
      events.finished = true;
      this.syncWorldTransform();
      return events;
    }

    // 4. Preload & Pop (Space)
    if (this.grounded && input.jumpHeld) {
      this.preload = Math.min(1, this.preload + dt / 0.42);
    }

    const surf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);

    let poppedNow = false;
    if (this.grounded && input.jumpJustReleased && this.preload > 0.05) {
      const popVel = 4.6 + this.preload * 4.0;
      this.vy = Math.max(this.vy, this.speed * surf.slopeTan + popVel);
      this.grounded = false;
      this.airTime = 0.02;
      this.preload = 0;
      poppedNow = true;
    }

    // 5. Generalized Left & Right Boundary Collision (Cliff Wall vs Rope Railing vs Sheer Gorge Drop!)
    // Use generous bike + handlebar + lean half-width margins (1.05m against rock walls, 0.68m against bridge curbs/ropes)
    if (surf.leftBound === 'wall') {
      const minWallD = surf.minLedgeD + 1.05;
      if (this.d < minWallD) {
        this.d = minWallD;
        if (this.headingOffset < -0.14) {
          this.headingOffset = 0.14;
          this.speed *= 0.84;
          if (this.wallScrapeCooldown <= 0) {
            this.wallScrapeCooldown = 0.55;
            this.applyDamage(5);
            events.scrapedWall = true;
          }
        } else {
          this.headingOffset = Math.max(0.05, this.headingOffset);
        }
      }
    } else if (surf.leftBound === 'railing' && this.y < surf.ledgeY + 1.15) {
      const minRailD = -surf.halfWidth + 0.68;
      if (this.d < minRailD) {
        this.d = minRailD;
        this.headingOffset = Math.max(0.07, -this.headingOffset * 0.4);
        this.speed *= 0.96;
      }
    }

    if (surf.rightBound === 'wall') {
      // Right Canyon Wall: cliff rises on rider's right (+d)!
      const maxWallD = surf.maxLedgeD - 1.05;
      if (this.d > maxWallD) {
        this.d = maxWallD;
        if (this.headingOffset > 0.14) {
          this.headingOffset = -0.14;
          this.speed *= 0.84;
          if (this.wallScrapeCooldown <= 0) {
            this.wallScrapeCooldown = 0.55;
            this.applyDamage(5);
            events.scrapedWall = true;
          }
        } else {
          this.headingOffset = Math.min(-0.05, this.headingOffset);
        }
      }
    } else if (surf.rightBound === 'railing' && this.y < surf.ledgeY + 1.15) {
      const maxRailD = surf.halfWidth - 0.68;
      if (this.d > maxRailD) {
        this.d = maxRailD;
        this.headingOffset = Math.min(-0.07, -this.headingOffset * 0.4);
        this.speed *= 0.96;
      }
    }

    // 6. Vertical Motion, Launch Detection, and Gorge Plunge
    const GRAVITY = 23.5;

    if (this.grounded && !poppedNow) {
      // Immediately launch off an open gorge cliff lip instead of snapping/clipping down the vertical drop wall!
      const steppedOffLeftDrop = surf.leftBound === 'drop' && this.d < surf.minLedgeD;
      const steppedOffRightDrop = surf.rightBound === 'drop' && this.d > surf.maxLedgeD;
      if (steppedOffLeftDrop || steppedOffRightDrop) {
        this.grounded = false;
        this.offCliff = true;
        this.airTime = 0.02;
        this.vy = Math.min(this.vy, this.speed * ps.slopeTan);
        this.preload = 0;
      } else {
        const prevSlopeVel = this.vy;
        const targetGroundY = surf.groundY;
        const verticalGap = this.y - targetGroundY;

        if (verticalGap > 0.36 && this.y + prevSlopeVel * dt > targetGroundY + 0.25) {
          this.grounded = false;
          this.airTime = 0.02;
          const popBoost = this.preload > 0.05 ? 2.5 + this.preload * 3.5 : 0;
          this.vy = Math.max(prevSlopeVel, this.speed * surf.slopeTan * 0.95) + popBoost;
          this.preload = 0;
        } else {
          this.y = targetGroundY;
          const slopeVel = this.speed * surf.slopeTan;
          this.vy = slopeVel;

          const wheelie = input.throttle ? 0.055 : 0;
          const targetPitch = Math.atan(surf.slopeTan) + wheelie;
          this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 13.0);

          // Subtle plank vibration feedback when riding across rope suspension bridges
          const plankJitter =
            surf.onBridgeStyle === 'rope_suspension' ? Math.sin(this.s * 19.5) * 0.045 : 0;
          const targetComp = 0.12 + this.preload * 0.55 + (input.brake ? 0.18 : 0) + plankJitter;
          this.frontComp += (targetComp - this.frontComp) * Math.min(1, dt * 12);
          this.rearComp +=
            (0.14 + this.preload * 0.55 + (input.throttle ? 0.15 : 0) - plankJitter - this.rearComp) *
            Math.min(1, dt * 12);

          this.tricks.updateGrounded(dt);
        }
      }
    }

    if (!this.grounded) {
      this.airTime += dt;
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;

      this.frontComp += (-0.12 - this.frontComp) * Math.min(1, dt * 8);
      this.rearComp += (-0.12 - this.rearComp) * Math.min(1, dt * 8);

      const aheadSurf = this.path.getSurfaceInfo(
        Math.min(this.path.totalLength, this.s + 3),
        this.d,
        undefined,
        this.branch
      );
      const targetSlopePitch = Math.atan(aheadSurf.slopeTan);
      const dPitch = this.tricks.updateAirborne(
        dt,
        this.airTime,
        input,
        this.pitch,
        targetSlopePitch,
        this.vy < -1.0
      );
      this.pitch += dPitch;

      const landSurf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);
      if (this.y <= landSurf.groundY && this.vy < 4.0) {
        const fellLeft = landSurf.leftBound !== 'wall' && this.d < landSurf.minLedgeD;
        const fellRight = landSurf.rightBound !== 'wall' && this.d > landSurf.maxLedgeD;
        if (!landSurf.isOnLedge && (fellLeft || fellRight)) {
          this.offCliff = true;
        } else {
          this.y = landSurf.groundY;
          this.grounded = true;
          const landPitch = Math.atan(landSurf.slopeTan);
          const report = this.tricks.evaluateLanding(this.airTime, this.pitch, landPitch);
          events.landed = report;

          this.pitch = landPitch;
          this.roll = 0;
          this.vy = this.speed * landSurf.slopeTan;
          this.frontComp = 0.85;
          this.rearComp = 0.92;
          this.airTime = 0;

          if (report.speedBonus !== 0) {
            this.speed = THREE.MathUtils.clamp(this.speed + report.speedBonus, 7.5, 33.5);
          }
          if (report.healBonus > 0) this.heal(report.healBonus);
          if (report.damage > 0) {
            this.applyDamage(report.damage);
            this.triggerWipeoutRespawn(0.95);
            events.crashed = true;
          }
        }
      }
    }

    // Detect plunging off an open cliff or bridge edge into the gorge
    const overDropLeft = surf.leftBound !== 'wall' && this.d < surf.minLedgeD - 0.15;
    const overDropRight = surf.rightBound !== 'wall' && this.d > surf.maxLedgeD + 0.15;
    if (overDropLeft || overDropRight || this.y < surf.ledgeY - 14.0) {
      if (!this.isRespawning && !this.offCliff) {
        this.offCliff = true;
      }
      if (this.y < surf.ledgeY - 12.5 && !this.isRespawning) {
        this.tricks.breakCombo();
        this.tricks.pushCallout('CLIFF PLUNGE!', 0, 'crash', false);
        this.applyDamage(28);
        this.triggerWipeoutRespawn(1.05);
        events.fellOffCliff = true;
      }
    }

    this.syncWorldTransform();
    return events;
  }

  private triggerWipeoutRespawn(duration: number): void {
    this.isRespawning = true;
    this.respawnTimer = duration;
    this.speed = 0;
    this.vy = 0;
  }

  private respawnOnLedge(): void {
    this.isRespawning = false;
    this.offCliff = false;
    this.s = Math.max(16, this.s - 12);
    for (const dr of this.path.drops) {
      if (dr.branch === this.branch && this.s >= dr.sLipStart - 3 && this.s <= dr.sLipEnd + 5) {
        this.s = Math.max(16, dr.sLipStart - 16);
      }
    }
    const ps = this.path.samplePath(this.s, this.branch);
    this.d = 0;
    this.y = ps.ledgeY;
    this.vy = ps.slopeTan * 15;
    this.speed = 15;
    this.headingOffset = 0;
    this.pitch = Math.atan(ps.slopeTan);
    this.roll = 0;
    this.grounded = true;
    this.airTime = 0;
    this.preload = 0;
    this.tricks.resetAirState();
  }

  syncWorldTransform(): void {
    const ps = this.path.samplePath(this.s, this.branch);
    this.worldPos.set(
      ps.trailPos.x + ps.right2D.x * this.d,
      this.y,
      ps.trailPos.z + ps.right2D.z * this.d
    );

    const baseYaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const totalYaw = baseYaw - this.headingOffset + this.tricks.spinYaw + this.tricks.whipYaw;
    const totalRoll = this.roll + this.tricks.airRoll;

    this.euler.set(this.pitch, totalYaw, totalRoll, 'YXZ');
    this.worldQuat.setFromEuler(this.euler);

    this.forwardDir.set(0, 0, -1).applyQuaternion(this.worldQuat).normalize();
  }
}
