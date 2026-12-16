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

/** Wheel contact points ahead of & behind the bike's origin (m). */
const WHEEL_OFFSET = 0.7;
/** Metres of bump to suspension compression units (DirtBike maps 1.0 to 0.16 m of fork travel). */
const BUMP_TO_TRAVEL = 1 / 0.16;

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

  // Temporally interpolated sub-frame render state (eliminates 120Hz fixed-step beat stutter across all monitor Hz!)
  readonly renderPos = new THREE.Vector3();
  readonly renderQuat = new THREE.Quaternion();
  readonly renderForwardDir = new THREE.Vector3(0, 0, -1);
  renderS = 18;
  renderD = 0;
  renderY = 535;
  renderSteerVisual = 0;
  renderFrontComp = 0;
  renderRearComp = 0;

  private readonly prevWorldPos = new THREE.Vector3();
  private readonly prevWorldQuat = new THREE.Quaternion();
  private prevS = 18;
  private prevD = 0;
  private prevY = 535;
  private prevSteerVisual = 0;
  private prevFrontComp = 0;
  private prevRearComp = 0;

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly path: CanyonPath;
  private readonly tricks: TrickSystem;
  private readonly sampleVisualTerrainY?: (s: number, wx: number, wy: number, wz: number) => number | null;
  private wallScrapeCooldown = 0;
  /** Ground height under each wheel as the sprung bike body has settled to it (suspension reference). */
  private frontBodyH = 0;
  private rearBodyH = 0;
  /** 0..1 how hard the ground is currently working the suspension; drives camera rumble. */
  roughness = 0;

  constructor(
    path: CanyonPath,
    tricks: TrickSystem,
    sampleVisualTerrainY?: (s: number, wx: number, wy: number, wz: number) => number | null
  ) {
    this.path = path;
    this.tricks = tricks;
    this.sampleVisualTerrainY = sampleVisualTerrainY;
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
    this.snapInterpolationToCurrent();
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
    this.snapInterpolationToCurrent();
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

  /** Height of the ground under a wheel (m, relative to the bare ledge), `offset` metres ahead of the bike. */
  private wheelBump(offset: number, halfWidth: number): number {
    const s = this.s + offset;
    const { relief } = this.path;
    return (
      relief.height(s, this.d, halfWidth, this.branch) + relief.chatter(s, this.d, halfWidth, this.branch)
    );
  }

  /** Seconds until touchdown if the bike left the ground right now (capped at 2.5). */
  private predictAirTime(gravity: number): number {
    const stepDt = 1 / 30;
    let s = this.s;
    let y = this.y;
    let vy = this.vy;
    let t = 0;
    while (t < 2.5) {
      t += stepDt;
      vy -= gravity * stepDt;
      y += vy * stepDt;
      s = Math.min(this.path.totalLength, s + this.speed * stepDt);
      if (vy < 0 && y <= this.path.getSurfaceInfo(s, this.d, y, this.branch).groundY) break;
    }
    return t;
  }

  step(dt: number, input: InputManager, sideScrollerMode = false): PhysicsEvents {
    const events: PhysicsEvents = {};
    if (this.finished) return events;

    this.capturePrevState();
    const wasGrounded = this.grounded;

    if (this.wallScrapeCooldown > 0) this.wallScrapeCooldown -= dt;

    if (this.isRespawning) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.respawnOnLedge();
        this.syncWorldTransform();
        this.snapInterpolationToCurrent();
        return events;
      }
      this.syncWorldTransform();
      this.snapInterpolationToCurrent();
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

    // 2. Spline-Assisted Ledge & Bridge Steering (grounded — supports smooth analog [-1..1] touch stick)
    const steerCmd = input.steerAxis;
    const hasSteer = Math.abs(steerCmd) > 0.01;
    if (this.grounded) {
      if (sideScrollerMode) {
        // Side-Scroller Smart Lane Assist: keeps bike safely centered on narrow cliff shelves & bridges
        // while still letting A/D or touch joystick gently dodge barrels or steer onto the optional Y-fork bridge!
        const fz = this.path.forkZone;
        const br0 = this.path.bridges[0];
        const inForkHeadland =
          this.branch === 'main' && this.s >= fz.sWidenStart - 6 && this.s <= br0.sStart + 2;
        const safeHalf = Math.max(1.0, ps.halfWidth - (ps.onBridge ? 1.15 : 1.35));
        const minSafeD = -safeHalf;
        const maxSafeD = inForkHeadland ? ps.halfWidth + 5.8 : safeHalf;

        let targetOffset: number;
        if (hasSteer) {
          // Smooth proportional boundary cushion over the last 1.15m eliminates single-tick yaw snaps & edge chatter!
          const cushion = 1.15;
          const avail =
            steerCmd > 0
              ? THREE.MathUtils.clamp((maxSafeD - this.d) / cushion, -0.32, 1.0)
              : THREE.MathUtils.clamp((this.d - minSafeD) / cushion, -0.32, 1.0);
          targetOffset = Math.abs(steerCmd) * 0.36 * (steerCmd > 0 ? avail : -avail);
        } else {
          targetOffset = THREE.MathUtils.clamp(-this.d * 0.24, -0.34, 0.34);
        }
        const steerRate = hasSteer ? 7.5 : 6.0;
        this.headingOffset += (targetOffset - this.headingOffset) * (1 - Math.exp(-steerRate * dt));
      } else if (hasSteer) {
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
    const br0 = this.path.bridges[0];
    // Continuous Y-fork decision window across the widened headland so steering right onto Bridge 0
    // (early, mid, or late) ALWAYS locks cleanly onto 'alt' and NEVER rides through Bridge 0's railings!
    if (this.branch === 'main' && this.s >= fz.sSplitDecision - 14 && this.s <= br0.sStart + 5) {
      const psM = this.path.samplePath(this.s, 'main');
      const psA = this.path.samplePath(this.s, 'alt');
      const wx = psM.trailPos.x + psM.right2D.x * this.d;
      const wz = psM.trailPos.z + psM.right2D.z * this.d;
      const distMainSq = (wx - psM.trailPos.x) ** 2 + (wz - psM.trailPos.z) ** 2;
      const distAltSq = (wx - psA.trailPos.x) ** 2 + (wz - psA.trailPos.z) ** 2;
      if (distAltSq < distMainSq) {
        this.switchBranchSeamless('alt');
        this.prevD = this.d;
        this.tricks.pushCallout('GORGE BRIDGE HIGH LINE!', 200, 'bonus', true);
        events.switchedBranch = 'alt';
      }
    } else if (this.branch === 'alt' && this.s < br0.sStart - 0.5 && this.s >= fz.sSplitDecision - 14) {
      // Allow steering back left onto 'main' before committing onto Bridge 0
      const psM = this.path.samplePath(this.s, 'main');
      const psA = this.path.samplePath(this.s, 'alt');
      const wx = psA.trailPos.x + psA.right2D.x * this.d;
      const wz = psA.trailPos.z + psA.right2D.z * this.d;
      const distMainSq = (wx - psM.trailPos.x) ** 2 + (wz - psM.trailPos.z) ** 2;
      const distAltSq = (wx - psA.trailPos.x) ** 2 + (wz - psA.trailPos.z) ** 2;
      if (distMainSq + 0.45 < distAltSq) {
        this.switchBranchSeamless('main');
        this.prevD = this.d;
        events.switchedBranch = 'main';
      }
    } else if (this.branch === 'alt' && prevS < fz.sMergeEnd && this.s >= fz.sMergeEnd) {
      this.switchBranchSeamless('main');
      this.prevD = this.d;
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

    // 4. Preload & Pop (Space / Touch POP button)
    if (this.grounded && (input.jumpHeld || (input.isTouchActive && input.jumpJustPressed))) {
      if (input.isTouchActive && this.preload < 0.18) {
        this.preload = 0.18;
      }
      this.preload = Math.min(1, this.preload + dt / 0.42);
    }

    let surf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);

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
    // - Generous half-width margins (1.05m against rock walls, 0.70m against bridge curbs/ropes)
    // - Rope suspension cables & vertical hangers reach up to 5.6m high, so railing bounds hold through jumps too!
    // - Gently funnel riders approaching a rope suspension bridge tower so entering slightly wide stays inside the rails.
    let dClamped = false;

    if (!surf.onBridgeStyle) {
      for (const br of this.path.bridges) {
        if (br.branch === this.branch && br.style === 'rope_suspension' && this.s >= br.sStart - 8 && this.s < br.sStart) {
          const funnelT = Math.max(0, Math.min(1, (this.s - (br.sStart - 8)) / 8));
          const maxEntranceD = surf.halfWidth * (1 - funnelT) + (br.deckHalfWidth - 0.72) * funnelT;
          // On the right side of the Y-fork headland (alt), only clamp outer right & inner left once approaching bridge towers
          if (this.d < -maxEntranceD && (br.id !== 0 || this.s >= br.sStart - 3.5)) {
            this.d = -maxEntranceD;
            this.headingOffset = Math.max(0.04, this.headingOffset);
            dClamped = true;
          } else if (this.d > maxEntranceD) {
            this.d = maxEntranceD;
            this.headingOffset = Math.min(-0.04, this.headingOffset);
            dClamped = true;
          }
        }
      }
    }

    if (surf.leftBound === 'wall') {
      const minWallD = surf.minLedgeD + 1.05;
      if (this.d < minWallD) {
        this.d = minWallD;
        dClamped = true;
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
    } else if (surf.leftBound === 'railing' && this.y < surf.ledgeY + 6.0 && this.y > surf.ledgeY - 2.5) {
      const minRailD = -surf.halfWidth + 0.72;
      if (this.d < minRailD) {
        this.d = minRailD;
        dClamped = true;
        this.headingOffset = Math.max(0.07, -this.headingOffset * 0.4);
        this.speed *= 0.96;
      }
    }

    if (surf.rightBound === 'wall') {
      // Right Canyon Wall: cliff rises on rider's right (+d)!
      const maxWallD = surf.maxLedgeD - 1.05;
      if (this.d > maxWallD) {
        this.d = maxWallD;
        dClamped = true;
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
    } else if (surf.rightBound === 'railing' && this.y < surf.ledgeY + 6.0 && this.y > surf.ledgeY - 2.5) {
      const maxRailD = surf.halfWidth - 0.72;
      if (this.d > maxRailD) {
        this.d = maxRailD;
        dClamped = true;
        this.headingOffset = Math.min(-0.07, -this.headingOffset * 0.4);
        this.speed *= 0.96;
      }
    }

    // CRITICAL: Re-query surface after wall/railing clamping so groundY & isOnLedge never use stale unclamped `d`!
    if (dClamped) {
      surf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);
    }

    // 6. Vertical Motion, Launch Detection, Real-Mesh Shoulder Grounding & Gorge Plunge
    const GRAVITY = 23.5;

    // Helper: probe real 3D rendered terrain mesh ONLY when off the analytic ledge (prevents EVER falling through solid visible ground!)
    const queryRealMeshGround = (): number | null => {
      if (!this.sampleVisualTerrainY || surf.onBridgeStyle) return null;
      const curPs = this.path.samplePath(this.s, this.branch);
      const wx = curPs.trailPos.x + curPs.right2D.x * this.d;
      const wz = curPs.trailPos.z + curPs.right2D.z * this.d;
      return this.sampleVisualTerrainY(this.s, wx, Math.max(this.y, curPs.ledgeY), wz);
    };

    if (this.grounded && !poppedNow) {
      const steppedOffLeftDrop = surf.leftBound === 'drop' && this.d < surf.minLedgeD;
      const steppedOffRightDrop = surf.rightBound === 'drop' && this.d > surf.maxLedgeD;
      if (steppedOffLeftDrop || steppedOffRightDrop) {
        // Before dropping into free-fall, verify if actual visible solid ground still supports the tires right here!
        const meshY = queryRealMeshGround();
        if (meshY !== null && this.y - meshY <= 0.55 && meshY >= surf.ledgeY - 4.5) {
          this.y = meshY;
          this.vy = Math.min(0, this.speed * surf.slopeTan);
          this.offCliff = false;
        } else {
          this.grounded = false;
          this.offCliff = true;
          this.airTime = 0.02;
          this.vy = Math.min(this.vy, this.speed * ps.slopeTan);
          this.preload = 0;
        }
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
          // Each wheel follows the ruts, rollers & stones under it while the body lags behind: the gap is fork travel
          const onDirt = !surf.onBridgeStyle && !surf.isKicker && !surf.isDropLip;
          const bumpF = onDirt ? this.wheelBump(WHEEL_OFFSET, surf.halfWidth) : 0;
          const bumpR = onDirt ? this.wheelBump(-WHEEL_OFFSET, surf.halfWidth) : 0;
          const settle = 1 - Math.exp(-7 * dt);
          this.frontBodyH += (bumpF - this.frontBodyH) * settle;
          this.rearBodyH += (bumpR - this.rearBodyH) * settle;
          const workF = THREE.MathUtils.clamp((bumpF - this.frontBodyH) * BUMP_TO_TRAVEL, -0.3, 0.5);
          const workR = THREE.MathUtils.clamp((bumpR - this.rearBodyH) * BUMP_TO_TRAVEL, -0.3, 0.5);
          this.roughness += (Math.min(1, (Math.abs(workF) + Math.abs(workR)) * 1.6) - this.roughness) * Math.min(1, dt * 6);

          const frontTarget = 0.12 + this.preload * 0.55 + (input.brake ? 0.18 : 0) + plankJitter + workF;
          const rearTarget = 0.14 + this.preload * 0.55 + (input.throttle ? 0.15 : 0) - plankJitter + workR;
          // Quick enough to show individual stones; landings still settle over a few tenths
          const response = Math.min(1, dt * 26);
          this.frontComp += (frontTarget - this.frontComp) * response;
          this.rearComp += (rearTarget - this.rearComp) * response;

          this.tricks.updateGrounded(dt);
        }
      }
    }

    if (!this.grounded) {
      if (wasGrounded) {
        // Slipping off the side into the gorge is a fall, not a jump
        this.tricks.beginAir(this.offCliff ? 0 : this.predictAirTime(GRAVITY), input);
      }
      this.airTime += dt;
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;

      this.frontComp += (-0.12 - this.frontComp) * Math.min(1, dt * 8);
      this.rearComp += (-0.12 - this.rearComp) * Math.min(1, dt * 8);
      this.roughness *= Math.exp(-8 * dt);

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
      const fellLeft = landSurf.leftBound === 'drop' && this.d < landSurf.minLedgeD;
      const fellRight = landSurf.rightBound === 'drop' && this.d > landSurf.maxLedgeD;
      let effectiveGroundY = landSurf.groundY;
      let canLandHere = landSurf.isOnLedge || (!fellLeft && !fellRight);

      // If airborne outside the analytic ledge, probe the real 3D terrain mesh so bike never ghosts through solid slopes/sandbars!
      if (!canLandHere) {
        const meshY = queryRealMeshGround();
        if (meshY !== null) {
          effectiveGroundY = meshY;
          if (meshY >= landSurf.ledgeY - 4.0) {
            canLandHere = true;
          } else if (this.y < meshY) {
            // Sliding down a lower steep cliff/sandbar before plunge respawn: stay on top of the visual mesh
            this.y = meshY;
            this.vy = Math.min(0, this.vy * 0.4);
          }
        }
      }

      if (this.y <= effectiveGroundY && this.vy < 4.0) {
        if (!canLandHere) {
          this.offCliff = true;
        } else {
          this.y = effectiveGroundY;
          this.grounded = true;
          this.offCliff = false;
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

    // Detect plunging off an open cliff or bridge edge into the gorge (clear offCliff if safely back over solid ground)
    const overDropLeft = surf.leftBound === 'drop' && this.d < surf.minLedgeD - 0.15;
    const overDropRight = surf.rightBound === 'drop' && this.d > surf.maxLedgeD + 0.15;
    if (surf.isOnLedge && this.y >= surf.ledgeY - 1.2) {
      this.offCliff = false;
    }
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

  private capturePrevState(): void {
    this.prevWorldPos.copy(this.worldPos);
    this.prevWorldQuat.copy(this.worldQuat);
    this.prevS = this.s;
    this.prevD = this.d;
    this.prevY = this.y;
    this.prevSteerVisual = this.steerVisual;
    this.prevFrontComp = this.frontComp;
    this.prevRearComp = this.rearComp;
  }

  snapInterpolationToCurrent(): void {
    this.capturePrevState();
    this.renderPos.copy(this.worldPos);
    this.renderQuat.copy(this.worldQuat);
    this.renderForwardDir.copy(this.forwardDir);
    this.renderS = this.s;
    this.renderD = this.d;
    this.renderY = this.y;
    this.renderSteerVisual = this.steerVisual;
    this.renderFrontComp = this.frontComp;
    this.renderRearComp = this.rearComp;
  }

  /**
   * Blends between previous and current 120Hz physics states using the fractional step remainder `alpha in [0..1)`
   * so rendering and side-scroller camera tracking run completely free of fixed-timestep quantization beat stutter.
   */
  updateRenderInterpolation(alpha: number): void {
    const a = THREE.MathUtils.clamp(alpha, 0, 1);
    this.renderPos.lerpVectors(this.prevWorldPos, this.worldPos, a);
    this.renderQuat.slerpQuaternions(this.prevWorldQuat, this.worldQuat, a);
    this.renderForwardDir.set(0, 0, -1).applyQuaternion(this.renderQuat).normalize();
    this.renderS = this.prevS + (this.s - this.prevS) * a;
    this.renderD = this.prevD + (this.d - this.prevD) * a;
    this.renderY = this.prevY + (this.y - this.prevY) * a;
    this.renderSteerVisual = this.prevSteerVisual + (this.steerVisual - this.prevSteerVisual) * a;
    this.renderFrontComp = this.prevFrontComp + (this.frontComp - this.prevFrontComp) * a;
    this.renderRearComp = this.prevRearComp + (this.rearComp - this.prevRearComp) * a;
  }
}
