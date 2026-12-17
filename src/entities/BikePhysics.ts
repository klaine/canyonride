import * as THREE from 'three';
import { CanyonPath, PathBranch, PathSample, SurfaceQuery } from '../world/CanyonPath';
import { WALL_RIDE_LENGTH } from '../world/RunLayout';
import type { HazardDef, SurfaceId, TrailSection } from '../world/RunLayout';
import { TyreGrip } from './TyreGrip';
import { InputManager } from '../core/InputManager';
import { TrickSystem, LandingReport } from './TrickSystem';

export interface PhysicsEvents {
  landed?: LandingReport;
  scrapedWall?: boolean;
  fellOffCliff?: boolean;
  crashed?: boolean;
  finished?: boolean;
  switchedBranch?: PathBranch;
  /** Rode into something on the trail. Glancing a boulder or bumping over a log doesn't put you down. */
  hitHazard?: { kind: HazardDef['kind']; crashed: boolean };
  /** Rode a whole section without taking any damage. */
  cleanSection?: boolean;
  /** Made it down the hard side of a split trail. */
  riskLine?: boolean;
  enteredSection?: TrailSection;
}

/** Wheel contact points ahead of & behind the bike's origin (m). */
const WHEEL_OFFSET = 0.7;
/** Metres of bump to suspension compression units (DirtBike maps 1.0 to 0.16 m of fork travel). */
const BUMP_TO_TRAVEL = 1 / 0.16;
const MIN_SPEED = 6;
const MAX_SPEED = 32.5;
const MAX_OVERDRIVE_SPEED = 36.5;
/** Brief grace period after leaving ground where releasing Space still pops (s). */
const COYOTE_TIME = 0.095;
/** Half the bike's width, for hitting things (m). */
const BIKE_HALF_WIDTH = 0.4;
/** After a knock, hazards are ignored for this long (s) so one rock can't hit twice. */
const HAZARD_GRACE = 0.6;
/** Sideways speed into the cliff (m/s) that counts as a scrape rather than leaning on it. */
const SCRAPE_SPEED = 2.4;
const RESPAWN_BACKUP = 12;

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

  /** Sideways shove from wind or floodwater right now (m/s^2, + to the rider's right). */
  shove = 0;
  /** Overrides the trail's own surface while floodwater runs over it. */
  flooded = false;

  /** Easy mode: holds every corner and steers around hazards whenever the rider isn't steering. */
  assist = false;
  /** Sideways speed (m/s, + to the rider's right) from running wide in a bend. */
  slideVel = 0;
  surface: SurfaceId = 'dirt';
  readonly grip: TyreGrip;
  private slideYaw = 0;
  /** Sideways tilt of the ground under the bike (rise per metre toward +d). */
  private leanSlope = 0;
  private hazardGrace = 0;
  private section: TrailSection | null = null;
  private enteredSectionAtStart = false;
  /** Took the gorge side of the split trail being ridden, without going down since. */
  private onRiskLine = false;
  /** Sections the rider has been hurt in this run. */
  private readonly spoiledSections = new Set<number>();
  private readonly seenSections = new Set<number>();
  /** Decaying speed cap boost awarded by stomped tricks, risk lines, wall rides & gap clears (s). */
  private overdriveTimer = 0;
  get isOverdrive(): boolean {
    return this.overdriveTimer > 0.05;
  }
  /** Seconds since leaving water/ford; keeps tyres slick on dry waterfall exit aprons. */
  wetTyreTimer = 0;
  private coyoteTimer = 0;
  private forkBonusAwarded = false;
  private pendingResumeS: number | null = null;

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
    this.grip = new TyreGrip(path.theme);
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
    this.hazardGrace = 0;
    this.slideVel = 0;
    this.slideYaw = 0;
    this.shove = 0;
    this.flooded = false;
    this.surface = 'dirt';
    this.section = null;
    this.spoiledSections.clear();
    this.seenSections.clear();
    this.onRiskLine = false;
    this.overdriveTimer = 0;
    this.wetTyreTimer = 0;
    this.coyoteTimer = 0;
    this.forkBonusAwarded = false;
    this.pendingResumeS = null;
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
    this.slideVel = 0;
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
    if (this.section) this.spoiledSections.add(this.section.id);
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
      const nextSurf = this.path.getSurfaceInfo(s, this.d, y, this.branch);
      const groundVy = this.speed * nextSurf.slopeTan;
      if (vy < groundVy && y <= nextSurf.groundY) break;
    }
    return t;
  }

  /** Grants a short speed overdrive cap boost above MAX_SPEED. */
  private grantOverdrive(duration: number, impulse = 0): void {
    this.overdriveTimer = Math.max(this.overdriveTimer, duration);
    if (impulse > 0) {
      this.speed = Math.min(MAX_OVERDRIVE_SPEED, this.speed + impulse);
    }
  }

  get localWetness(): number {
    return THREE.MathUtils.clamp(this.wetTyreTimer / 1.5, 0, 1);
  }

  step(dt: number, input: InputManager, sideScrollerMode = false): PhysicsEvents {
    const events: PhysicsEvents = {};
    if (this.finished) return events;

    input.tickPhysicsBuffers(dt);
    this.capturePrevState();
    const wasGrounded = this.grounded;

    if (this.wallScrapeCooldown > 0) this.wallScrapeCooldown -= dt;
    if (this.hazardGrace > 0) this.hazardGrace -= dt;
    if (this.overdriveTimer > 0) this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);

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
    const guided = this.assist || sideScrollerMode;
    this.surface = this.flooded ? 'water' : ps.onBridge ? 'dirt' : this.path.surfaceAt(this.s, this.branch);
    if (this.grounded && this.surface === 'water') {
      this.wetTyreTimer = 2.6;
    } else if (this.wetTyreTimer > 0) {
      this.wetTyreTimer = Math.max(0, this.wetTyreTimer - dt);
    }
    const rut = this.path.relief.rutAmount(this.s, this.d, ps.halfWidth, this.branch);

    // 1. Speed, Throttle, Slope Gravity & Braking (brake takes priority over throttle on W+S overlap!)
    const speedCap =
      this.overdriveTimer > 0
        ? MAX_SPEED + (MAX_OVERDRIVE_SPEED - MAX_SPEED) * Math.min(1, this.overdriveTimer / 1.2)
        : MAX_SPEED;
    if (this.grounded) {
      const slopeAccel = -ps.slopeTan * 22.0;
      const drag = 0.012 * this.speed * this.speed + 1.4;
      let drive = 0;
      if (input.brake) {
        drive = -26.0;
      } else if (input.throttle) {
        // Pulls hard out of corners, then tails off toward top speed
        drive = 22.5 * (1 - 0.55 * Math.min(1.15, (this.speed / MAX_SPEED) ** 2));
      } else {
        // On climbs, compensate uphill gravity while coasting so touch/casual riders don't bog down to 21 km/h
        const climbComp = ps.slopeTan > 0 ? Math.min(8.5, ps.slopeTan * 20) : 0;
        drive = this.speed < 19.5 ? 7.5 + climbComp : 0;
      }

      const scrub = this.grip.drag(this.surface, this.speed, rut) + Math.min(6, Math.abs(this.slideVel) * 0.8);
      this.speed += (drive + slopeAccel - drag * 0.25 - scrub) * dt;
      this.speed = THREE.MathUtils.clamp(this.speed, MIN_SPEED, speedCap);
    } else {
      this.speed = THREE.MathUtils.clamp(this.speed * (1 - 0.03 * dt), MIN_SPEED, MAX_OVERDRIVE_SPEED);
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
          targetOffset = this.headingToSafeLine();
        }
        const steerRate = hasSteer ? 7.5 : 10;
        this.headingOffset += (targetOffset - this.headingOffset) * (1 - Math.exp(-steerRate * dt));
      } else if (hasSteer) {
        // Finer control at speed, where every degree moves the bike sideways faster
        const targetOffset = steerCmd * THREE.MathUtils.mapLinear(Math.max(18, this.speed), 18, MAX_SPEED, 0.48, 0.34);
        this.headingOffset += (targetOffset - this.headingOffset) * Math.min(1, dt * 6.0);
      } else if (
        this.assist &&
        (this.hazardWithin(70) || ps.halfWidth < 2.9 || ps.onBridge !== null || Math.abs(this.d) > ps.halfWidth - 1.7)
      ) {
        this.headingOffset += (this.headingToSafeLine() - this.headingOffset) * (1 - Math.exp(-10 * dt));
      } else {
        // Slightly stronger spline centering on narrow gorge bridges so crossings feel confident & fluid
        const centerRate = ps.onBridge ? 8.2 : 6.2;
        this.headingOffset *= Math.exp(-centerRate * dt);
      }
      this.steerVisual += (steerCmd - this.steerVisual) * Math.min(1, dt * 10.0);
      this.updateSlide(dt, ps, steerCmd, input.brake, rut, guided);
      const lean = THREE.MathUtils.clamp(
        -this.steerVisual * 0.34 - ps.curvature * this.speed * this.speed * 0.016,
        -0.6,
        0.6
      );
      const targetRoll = lean + Math.atan(this.leanSlope) * 0.9;
      this.roll += (targetRoll - this.roll) * Math.min(1, dt * 9.0);
    } else {
      this.steerVisual *= Math.exp(-5 * dt);
      this.slideYaw *= Math.exp(-5 * dt);
      // The bike straightens out in flight, so a slightly crooked take-off isn't a death sentence
      this.headingOffset *= Math.exp(-1.8 * dt);
      this.slideVel *= Math.exp(-1.5 * dt);
    }

    // 3. Advance along path coordinates (s, d) + Check Y-Fork Split & Merge
    const prevS = this.s;
    const ds = this.speed * Math.cos(this.headingOffset) * dt;
    const dd = (this.speed * Math.sin(this.headingOffset) + this.slideVel) * dt;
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
        if (!this.forkBonusAwarded) {
          this.forkBonusAwarded = true;
          this.tricks.pushCallout('GORGE BRIDGE HIGH LINE!', 200, 'bonus', true);
        }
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

    this.trackSection(events);

    // Check Finish Line at river sandbar camp
    if (this.s >= this.path.totalLength - 42) {
      this.s = this.path.totalLength - 42;
      this.finished = true;
      events.finished = true;
      this.syncWorldTransform();
      return events;
    }

    // 4. Preload & Pop (Space / Touch POP button — buffered for 144Hz+ displays + coyote time + desktop quick-tap floor)
    if (this.grounded) {
      this.coyoteTimer = COYOTE_TIME;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    const canPop = this.grounded || (this.coyoteTimer > 0 && !this.offCliff);
    const pressedJump = canPop && input.consumeJumpPress();
    if (canPop && (input.jumpHeld || pressedJump)) {
      if (this.preload < 0.18) {
        this.preload = 0.18;
      }
      this.preload = Math.min(1, this.preload + dt / 0.42);
    }

    let surf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);

    let poppedNow = false;
    if (canPop && this.preload > 0.05 && input.consumeJumpRelease()) {
      const popVel = 4.6 + this.preload * 4.0;
      this.vy = Math.max(this.vy, this.speed * surf.slopeTan + popVel);
      this.grounded = false;
      this.coyoteTimer = 0;
      this.airTime = 0.02;
      this.preload = 0;
      poppedNow = true;
    } else if (!input.jumpHeld && this.preload > 0) {
      // Smoothly unwind preload if Space was released without popping (e.g. window blur or expired buffer)
      this.preload = Math.max(0, this.preload - dt * 5.5);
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
        if (this.headingOffset < -0.14 || this.slideVel < -SCRAPE_SPEED) {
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
        this.slideVel = Math.max(0, this.slideVel);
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
        if (this.headingOffset > 0.14 || this.slideVel > SCRAPE_SPEED) {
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
        this.slideVel = Math.min(0, this.slideVel);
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

    if (this.branch === 'main' && this.meetHazards(prevS, surf, events)) {
      this.syncWorldTransform();
      return events;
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
        this.tricks.trickValue = this.section?.type === 'bowl' ? 2 : 1;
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
      // Tunnel/cave/gallery ceiling clearance so huge pops never clip straight through solid rock roofs
      if (this.branch === 'main') {
        const roof = this.path.roofAt(this.s);
        if (roof) {
          const ceilingH = roof.style === 'cave' ? 11.4 : 5.8;
          const ceilingY = ps.ledgeY + ceilingH;
          if (this.y > ceilingY) {
            this.y = ceilingY;
            if (this.vy > 0) this.vy = -this.vy * 0.25;
          }
        }
      }
      const targetSlopePitch = Math.atan(aheadSurf.slopeTan);
      const isDescendingRel = this.vy < this.speed * aheadSurf.slopeTan - 1.0;
      const dPitch = this.tricks.updateAirborne(
        dt,
        this.airTime,
        input,
        this.pitch,
        targetSlopePitch,
        isDescendingRel
      );
      this.pitch += dPitch;

      const landSurf = this.path.getSurfaceInfo(this.s, this.d, this.y, this.branch);
      if (landSurf.isPit && this.y < landSurf.ledgeY - 0.9) {
        this.crashInto('washout', 'CAME UP SHORT!', 20, events);
        this.syncWorldTransform();
        return events;
      }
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

      const slopeVy = this.speed * landSurf.slopeTan;
      if (this.y <= effectiveGroundY && this.vy < slopeVy + 4.0) {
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

          if (report.speedBonus > 0) {
            if (report.grade === 'clean' && report.speedBonus >= 2.0) {
              this.grantOverdrive(3.0, report.speedBonus);
            } else {
              this.speed = THREE.MathUtils.clamp(this.speed + report.speedBonus, 7.5, MAX_OVERDRIVE_SPEED);
            }
          } else if (report.speedBonus < 0) {
            this.overdriveTimer = 0;
            this.speed = THREE.MathUtils.clamp(this.speed + report.speedBonus, 7.5, MAX_SPEED);
          }
          if (report.healBonus > 0) this.heal(report.healBonus);
          if (report.damage > 0) {
            this.onRiskLine = false;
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
        this.onRiskLine = false;
        this.applyDamage(28);
        this.triggerWipeoutRespawn(1.05);
        events.fellOffCliff = true;
      }
    }

    this.syncWorldTransform();
    return events;
  }

  /** Runs the bike wide when a bend asks for more than the tyres can give, and lets it hook back up after. */
  private updateSlide(
    dt: number,
    ps: PathSample,
    steerCmd: number,
    braking: boolean,
    rut: number,
    guided: boolean
  ): void {
    const bend = Math.sign(ps.curvature);
    const steerIn = THREE.MathUtils.clamp(steerCmd * bend, 0, 1);
    const needed = this.speed * this.speed * Math.abs(ps.curvature);
    // Bridges meet the cliff at an angle; nobody should be thrown off for that
    const bridgeNear = this.path.bridges.some(
      (br) => br.branch === this.branch && this.s > br.sStart - 18 && this.s < br.sEnd + 18
    );
    // Banked ground pulls the bike back down toward the trail
    this.leanSlope = this.branch === 'main' ? this.path.crossSlope(this.s, this.d) : 0;
    if (!guided) this.slideVel += (this.shove - this.leanSlope * 8) * dt;

    const localWet = this.localWetness;
    const excess =
      guided || bridgeNear ? 0 : needed - this.grip.cornering(this.surface, steerIn, braking, rut, localWet);

    if (excess > 0) {
      this.slideVel -= bend * excess * dt;
      // Overloaded front tyre: turning the bars does less and less
      this.headingOffset *= 1 - Math.min(0.5, excess * 0.03) * Math.min(1, dt * 6);
    } else {
      const hookUp = (3 + Math.abs(this.slideVel) * 2.6) * this.grip.on(this.surface, localWet) * dt;
      this.slideVel -= Math.sign(this.slideVel) * Math.min(Math.abs(this.slideVel), hookUp);
    }

    // The rear steps out: nose into the bend
    const brakeSlide = braking && this.speed > 10 ? steerCmd * 0.26 : 0;
    const targetYaw = THREE.MathUtils.clamp(brakeSlide - this.slideVel * 0.06, -0.45, 0.45);
    this.slideYaw += (targetYaw - this.slideYaw) * Math.min(1, dt * 7);
  }

  /** 0..1 how much the tyres are sliding, for dust & sound. */
  get sliding(): number {
    return this.grounded ? Math.min(1, Math.abs(this.slideYaw) * 2.2 + Math.abs(this.slideVel) * 0.12) : 0;
  }

  /** Riding a section start to end without a scratch pays points and patches you up a little. */
  private trackSection(events: PhysicsEvents): void {
    const now = this.branch === 'main' ? this.path.sectionAt(this.s) : null;
    if (now === this.section) return;
    if (this.section && this.s >= this.section.sEnd && this.enteredSectionAtStart && !this.spoiledSections.has(this.section.id)) {
      this.tricks.pushCallout(`${this.section.name.replace('!', '')} CLEAN`, 150, 'bonus', true);
      this.heal(6);
      events.cleanSection = true;
    }
    this.section = now;
    if (now && !this.seenSections.has(now.id)) {
      this.seenSections.add(now.id);
      events.enteredSection = now;
    }
    // Dropping in halfway through doesn't count
    this.enteredSectionAtStart = now !== null && this.s < now.sStart + 8;
  }

  private hazardWithin(ahead: number): boolean {
    return (
      this.branch === 'main' &&
      this.path.layout.hazards.some((h) => h.s + h.length / 2 > this.s - 4 && h.s - h.length / 2 < this.s + ahead)
    );
  }

  /** Heading that follows the safe line: its own direction, plus a correction for being off it. */
  private headingToSafeLine(): number {
    if (this.branch !== 'main') return THREE.MathUtils.clamp(-this.d * 0.24, -0.34, 0.34);
    const ahead = this.s + this.speed * 0.12;
    const slope = (this.path.safeLine(ahead + 3) - this.path.safeLine(ahead - 3)) / 6;
    const error = this.path.safeLine(this.s) - this.d;
    return THREE.MathUtils.clamp(Math.atan(slope) + error * 0.22, -0.4, 0.4);
  }

  /** Boulders, logs & gaps on the main line. Returns true when the bike went down. */
  private meetHazards(prevS: number, surf: SurfaceQuery, events: PhysicsEvents): boolean {
    const height = this.y - surf.ledgeY;
    for (const h of this.path.layout.hazards) {
      const along = this.s - h.s;
      if (Math.abs(along) > h.length / 2 + 3) continue;
      const side = this.d - h.d;
      const overlap = h.halfSpan + BIKE_HALF_WIDTH - Math.abs(side);
      const passed = (at: number) => prevS < at && this.s >= at;

      if (h.kind === 'washout') {
        if (passed(h.s + h.length / 2) && !this.grounded && overlap > 0.6) {
          this.tricks.pushCallout('GAP CLEARED', 250, 'bonus', true);
          this.grantOverdrive(2.5, 2.5);
        } else if (passed(h.s + h.length / 2) && h.length > WALL_RIDE_LENGTH && this.grounded) {
          this.tricks.pushCallout('WALL RIDE', 300, 'bonus', true);
          this.grantOverdrive(2.8, 3.0);
        }
        continue;
      }
      if (h.kind === 'spine') {
        if (this.meetSpine(h, along, side, overlap, height, prevS, events)) return true;
        continue;
      }
      if (this.hazardGrace > 0) continue;

      if (h.kind === 'log') {
        if (!passed(h.s) || overlap <= 0) continue;
        if (height >= h.height) {
          if (!this.grounded) this.tricks.pushCallout('LOG HOP', 100, 'bonus', true);
          continue;
        }
        // The front wheel kicks up and over: costly, but you stay on
        this.hazardGrace = HAZARD_GRACE;
        this.applyDamage(8);
        this.speed = Math.max(MIN_SPEED, this.speed * 0.55);
        this.vy = this.speed * surf.slopeTan + 4.2;
        this.y = Math.max(this.y, surf.ledgeY + h.height);
        this.grounded = false;
        this.airTime = 0.02;
        events.hitHazard = { kind: 'log', crashed: false };
        continue;
      }

      const reach = h.halfSpan + BIKE_HALF_WIDTH;
      if (height < h.height * 0.8 && along * along + side * side < reach * reach) {
        if (overlap > 0.5) {
          this.crashInto('boulder', 'ROCK SOLID!', 16, events);
          return true;
        }
        this.hazardGrace = HAZARD_GRACE;
        this.applyDamage(5);
        this.speed = Math.max(MIN_SPEED, this.speed * 0.74);
        this.d += Math.sign(side) * overlap;
        this.headingOffset = Math.sign(side) * 0.1;
        this.slideVel = 0;
        events.hitHazard = { kind: 'boulder', crashed: false };
      } else if (passed(h.s) && overlap > -0.7 && this.speed > 17) {
        this.tricks.pushCallout('CLOSE CALL', 75, 'bonus', true);
      }
    }
    return false;
  }

  /** The rock fin between the two lines of a split trail. Returns true when the bike went down. */
  private meetSpine(
    h: HazardDef,
    along: number,
    side: number,
    overlap: number,
    height: number,
    prevS: number,
    events: PhysicsEvents
  ): boolean {
    const gorgeSide = side * h.d < 0;
    const end = h.s + h.length / 2;
    if (prevS < end && this.s >= end && gorgeSide && this.onRiskLine) {
      this.tricks.bumpMultiplier(1);
      this.tricks.pushCallout('RISK LINE', 700, 'bonus', true);
      this.grantOverdrive(3.2, 3.5);
      events.riskLine = true;
    }
    const start = h.s - h.length / 2;
    if (prevS < start && this.s >= start) this.onRiskLine = gorgeSide;
    if (Math.abs(along) > h.length / 2 || overlap <= 0 || height > h.height * 0.85) return false;

    const headOn = prevS < start + 1.5;
    if (headOn && overlap > 0.5) {
      this.onRiskLine = false;
      this.crashInto('spine', 'PICK A SIDE!', 16, events);
      return true;
    }
    // Brushing along the side of it
    this.d += Math.sign(side || 1) * overlap;
    this.headingOffset = Math.sign(side || 1) * 0.06;
    this.slideVel = 0;
    if (this.hazardGrace <= 0) {
      this.hazardGrace = HAZARD_GRACE;
      this.applyDamage(4);
      this.speed = Math.max(MIN_SPEED, this.speed * 0.85);
      events.hitHazard = { kind: 'spine', crashed: false };
    }
    return false;
  }

  /** Hit by something that doesn't put the bike down: hurts, slows and throws it sideways. */
  knock(damage: number, sideways: number, keepSpeed: number): void {
    if (this.isRespawning || this.finished) return;
    this.applyDamage(damage);
    this.speed = Math.max(MIN_SPEED, this.speed * keepSpeed);
    if (!this.assist) this.slideVel += sideways;
  }

  /** Puts the rider down. They get back up at `resumeAt`, or a little way back from here. */
  wipeOut(label: string, damage: number, resumeAt?: number): void {
    if (this.isRespawning || this.finished) return;
    this.tricks.breakCombo();
    this.tricks.pushCallout(label, 0, 'crash', false);
    this.applyDamage(damage);
    this.onRiskLine = false;
    this.pendingResumeS = resumeAt ?? null;
    this.triggerWipeoutRespawn(0.95);
  }

  /** Overrides where an active respawn will place the bike (used by BridgeCollapse if wiped out mid-bridge). */
  overrideRespawnAt(s: number): void {
    this.pendingResumeS = s;
  }

  private crashInto(kind: HazardDef['kind'], label: string, damage: number, events: PhysicsEvents): void {
    this.wipeOut(label, damage);
    events.hitHazard = { kind, crashed: true };
  }

  private triggerWipeoutRespawn(duration: number): void {
    this.isRespawning = true;
    this.respawnTimer = duration;
    this.overdriveTimer = 0;
    this.speed = 0;
    this.vy = 0;
  }

  private respawnOnLedge(): void {
    this.isRespawning = false;
    this.offCliff = false;
    if (this.pendingResumeS !== null) {
      this.s = Math.max(16, this.pendingResumeS);
      this.pendingResumeS = null;
    } else {
      this.s = Math.max(16, this.s - RESPAWN_BACKUP);
    }
    for (const dr of this.path.drops) {
      if (dr.branch === this.branch && this.s >= dr.sLipStart - 3 && this.s <= dr.sLipEnd + 5) {
        this.s = Math.max(16, dr.sLipStart - 16);
      }
    }
    if (this.branch === 'main') {
      // Back far enough to see what's coming: a run-up for gaps, a bike length or two for the rest
      for (const h of [...this.path.layout.hazards].sort((a, b) => b.s - a.s)) {
        // The safe line already runs beside a spine
        if (h.kind === 'spine') continue;
        const runUp = h.kind === 'washout' ? h.length / 2 + 30 : 11;
        if (this.s > h.s - runUp && this.s < h.s + h.length / 2 + 3) this.s = Math.max(16, h.s - runUp);
      }
    }
    const ps = this.path.samplePath(this.s, this.branch);
    this.d = this.branch === 'main' ? this.path.safeLine(this.s) : 0;
    this.slideVel = 0;
    this.slideYaw = 0;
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
    const totalYaw = baseYaw - this.headingOffset - this.slideYaw + this.tricks.spinYaw + this.tricks.whipYaw;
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
