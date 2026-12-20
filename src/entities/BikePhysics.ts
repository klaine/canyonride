import * as THREE from 'three';
import { CanyonPath, createPathSample, createSurfaceQuery, BIKE_GRAVITY, evalInnerBerm, ForkZoneDef, gapLaunchVy, JumpCrossingDef, PathBranch, StuntDef, SurfaceQuery } from '../world/CanyonPath';
import type { TerrainSurfaceSample } from '../world/CanyonGenerator';
import { WALL_CLEARANCE, WALL_RIDE_LENGTH } from '../world/RunLayout';
import type { HazardDef, SurfaceId, TrailSection } from '../world/RunLayout';
import { createStuntFrame, evalStuntFrame, projectStuntEntry, stuntFrameToQuaternion } from '../world/StuntTrack';
import { evalVentState } from '../world/ThermalVents';
import { TyreGrip } from './TyreGrip';
import type { PlayerInput } from '../core/InputManager';
import { TrickSystem, LandingReport } from './TrickSystem';

export interface BikeCollisionReport {
  collided: boolean;
  impact: number;
  midpoint: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface LapCompletionEvent {
  completedLap: number;
  nextLap: number;
  lapTime: number;
  clean: boolean;
  newBestLap: boolean;
  isFinalLapNext: boolean;
}

export interface PhysicsEvents {
  landed?: LandingReport;
  scrapedWall?: boolean;
  fellOffCliff?: boolean;
  crashed?: boolean;
  finished?: boolean;
  completedLap?: LapCompletionEvent;
  clearedMultiJump?: JumpCrossingDef;
  switchedBranch?: PathBranch;
  /** Rode into something on the trail. Glancing a boulder or bumping over a log doesn't put you down. */
  hitHazard?: { kind: HazardDef['kind']; crashed: boolean };
  /** Rode a whole section without taking any damage. */
  cleanSection?: boolean;
  /** Made it down the hard side of a split trail. */
  riskLine?: boolean;
  /** Launched skyward by an erupting Boiling Basin thermal steam vent. */
  thermalBoost?: boolean;
  /** Completed a 3D Death Loop or Corkscrew stunt cleanly. */
  clearedStunt?: StuntDef;
  enteredSection?: TrailSection;
}

/** Wheel contact points ahead of & behind the bike's origin (m). */
const WHEEL_OFFSET = 0.7;
/** Metres of bump to suspension compression units (DirtBike maps 1.0 to 0.16 m of fork travel). */
const BUMP_TO_TRAVEL = 1 / 0.16;
/** Maximum suspension droop extension (m) before tyres physically leave the ground over a crest or ledge. */
const SUSPENSION_DROOP = 0.12;
const MIN_SPEED = 6;
const MAX_SPEED = 36.15;
const MAX_OVERDRIVE_SPEED = 40.5;
/** Brief grace period after leaving ground where releasing Space still pops (s). */
const COYOTE_TIME = 0.095;
/** Half the bike's width, for hitting things (m). */
const BIKE_HALF_WIDTH = 0.4;
/** After a knock, hazards are ignored for this long (s) so one rock can't hit twice. */
const HAZARD_GRACE = 0.6;
/** Sideways speed into the cliff (m/s) that counts as a scrape rather than leaning on it. */
const SCRAPE_SPEED = 2.4;
const RESPAWN_BACKUP = 12;
/** How far ahead (m) a respawn looks for the hazard to line up beside. */
const RESPAWN_LANE_LOOKAHEAD = 45;
/** Steepest off-trail terrain normal.y still rideable as a gentle shoulder (~30° slope). Steeper is a cliff drop. */
const SHOULDER_MIN_NORMAL_Y = 0.86;
/** Maximum lateral distance (m) past the trail's drop edge where a gentle visual shoulder can still be ridden. */
const SHOULDER_MAX_OVER_EDGE = 1.6;
/** Maximum vertical drop (m) below ledgeY where an off-edge shoulder still counts as rideable. */
const SHOULDER_MAX_DROP = 1.35;
const TUMBLE_AXIS = new THREE.Vector3(1, 0.3, 0.2).normalize();

function isRideableShoulder(hit: TerrainSurfaceSample, ledgeY: number, overEdge: number): boolean {
  return overEdge <= SHOULDER_MAX_OVER_EDGE && hit.ny >= SHOULDER_MIN_NORMAL_Y && hit.y >= ledgeY - SHOULDER_MAX_DROP;
}
/** Touch line hold: full thumb deflection holds this heading to the trail (rad) at walking pace... */
const LINE_HOLD_MAX_SLOW = 0.52;
/** ...easing down to this at top speed, so a full push always crosses the trail at a similar pace. */
const LINE_HOLD_MAX_FAST = 0.30;
/** Line hold: how hard a heading error is steered out (1/s). Critically damped against the steering lag. */
const LINE_HOLD_GAIN = 7.0;
/** Line hold: share of the trail's own bend that is steered for the rider; the rest is theirs to carve. */
const LINE_HOLD_BEND_FOLLOW = 0.9;
/** How fast steering swings the bike's heading in the air with Auto Tricks on (rad/s at full input). */
const AIR_STEER_RATE = 0.65;
/** Seconds of sliding/tumbling on an unrideable cliff slope before triggering a cliff plunge wipeout. */
const CLIFF_SLIDE_MAX_TIME = 0.35;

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
  /** Run mutator hook: scales the gravity constant (1 = normal). Not reset between runs. */
  gravityScale = 1;
  respawnTimer = 0;
  finished = false;
  offCliff = false;

  /** Sideways shove from wind or floodwater right now (m/s^2, + to the rider's right). */
  shove = 0;
  /** Overrides the trail's own surface while floodwater runs over it. */
  flooded = false;

/** Auto Steering (spline-following cornering & hazard avoidance); OFF by default for true manual steering. */
  assist = false;
  /** Auto Throttle (hands-free gas unless braking); OFF by default for true manual throttle/coasting/braking to 0 km/h. */
  autoThrottle = false;
  /** Bike-local sideways slip velocity (m/s, + sliding to the chassis's right). */
  slideVel = 0;
  /** 0..1 rear-tyre wheelspin above ground speed (launch chirp, sand/wet, corner power-oversteer). */
  wheelSpin = 0;
  /** 0..1 rear-tyre brake lock / skid intensity. */
  rearLock = 0;
  /** Physical chassis slip angle relative to travel velocity (rad; + nose right, tail kicked left). */
  driftAngle = 0;
  surface: SurfaceId = 'dirt';
  readonly grip: TyreGrip;
  private slideYaw = 0;
  /** Smooth angular steering velocity (rad/s) for physical lean-in inertia. */
  private steerRateCur = 0;
  /** How fast the trail is bending away under the bike (rad/s of heading offset), smoothed; feeds line hold. */
  private roadYawRate = 0;
  /** Longitudinal weight transfer (-1 = forward nose-dive / front bite, +1 = rear squat / light front). */
  private weightTransfer = 0;
  /** Smoothed lateral tire acceleration (m/s^2, + turning right) for lean angle during drifts. */
  private latAccelVisual = 0;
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
  /** Vent and boost pad cooldowns hold the `cooldownClock` time they expire at, so no step rewrites them. */
  private readonly ventCooldowns = new Map<number, number>();
  private cooldownClock = 0;
  /** Decaying speed cap boost awarded by stomped tricks, risk lines, wall rides & gap clears (s). */
  private overdriveTimer = 0;
  get isOverdrive(): boolean {
    return this.overdriveTimer > 0.05;
  }
  /** Seconds since leaving water/ford; keeps tyres slick on dry waterfall exit aprons. */
  wetTyreTimer = 0;
  private coyoteTimer = 0;
  private readonly forkBonusAwarded = new Set<number>();
  private pendingResumeS: number | null = null;
  private pendingResumeSpeed: number | null = null;

  // Circuit lap & multi-level jump tracking
  lap = 1;
  lapElapsed = 0;
  lapTimes: number[] = [];
  bestLapTime: number | null = null;
  cleanLaps = 0;
  gapJumpsCleared = 0;
  private sectorMask = 0;
  private lapCrashes = 0;
  private inMultiJump: JumpCrossingDef | null = null;
  /** Set while airborne over gap air; the first sample past the gap judges whether the bike made the landing. */
  private gapFlight = false;
  private gapFlightJump: JumpCrossingDef | null = null;

  // Active 3D Stunt Track (Death Loop / Corkscrew) state — gimbal-free quaternion Frenet physics!
  activeStunt: StuntDef | null = null;
  stuntU = 0;
  private stuntD = 0;
  private stuntDetached = false;
  private stuntDetachTimer = 0;
  private readonly stuntDetachPos = new THREE.Vector3();
  private readonly stuntDetachVel = new THREE.Vector3();
  private readonly stuntCompletedIds = new Set<number>();
  private readonly boostPadCooldowns = new Map<number, number>();
  readonly activeStuntNormal = new THREE.Vector3(0, 1, 0);
  // Smooth entry pull-in residual decay (eliminates single-tick lateral/vertical/orientation snaps on latch!)
  private stuntEntryTimer = 0;
  private stuntEntryDuration = 0.42;
  private stuntEntryS = 0;
  private readonly stuntEntryPosErr = new THREE.Vector3();
  private readonly stuntEntryQuatErr = new THREE.Quaternion();
  private readonly stuntTmpErrQuat = new THREE.Quaternion();
  private readonly stuntTmpTargetQuat = new THREE.Quaternion();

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
  renderDriftAngle = 0;

  private readonly prevWorldPos = new THREE.Vector3();
  private readonly prevWorldQuat = new THREE.Quaternion();
  private prevS = 18;
  private prevD = 0;
  private prevY = 535;
  private prevSteerVisual = 0;
  private prevFrontComp = 0;
  private prevRearComp = 0;
  private prevDriftAngle = 0;

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  /** Path samples reused by the 120 Hz step, one per call site so none is overwritten while still being read. */
  private readonly stepSample = createPathSample();
  private readonly yawSample = createPathSample();
  private readonly forkMainSample = createPathSample();
  private readonly forkAltSample = createPathSample();
  private readonly probeSample = createPathSample();
  private readonly syncSample = createPathSample();
  private readonly stepSurface = createSurfaceQuery();
  private readonly aheadSurface = createSurfaceQuery();
  private readonly landSurface = createSurfaceQuery();
  private readonly predictSurface = createSurfaceQuery();
  private readonly tumbleQuat = new THREE.Quaternion();
  private readonly stuntFrame = createStuntFrame();
  private readonly meshProbe: { hit: TerrainSurfaceSample; rightX: number; rightZ: number; tangX: number; tangZ: number } = {
    hit: { y: 0, nx: 0, ny: 1, nz: 0 },
    rightX: 0,
    rightZ: 0,
    tangX: 0,
    tangZ: 0,
  };
  private readonly stuntNextFrame = createStuntFrame();
  private readonly path: CanyonPath;
  private readonly tricks: TrickSystem;
  private readonly sampleVisualTerrainSurface?: (
    s: number,
    wx: number,
    wy: number,
    wz: number,
    maxAbove?: number
  ) => TerrainSurfaceSample | null;
  private cliffSlideTime = 0;
  private wallScrapeCooldown = 0;
  /** Remaining duration (s) of eased post-wall-hit deflection & recovery. */
  private wallBounceTimer = 0;
  private wallBounceDuration = 0.28;
  /** +1 when deflecting off left wall toward +d, -1 when deflecting off right wall toward -d. */
  private wallBounceDir: -1 | 0 | 1 = 0;
  private wallBounceTargetHeading = 0;
  /** Queued speed loss (m/s) scrubbed smoothly over the wall-hit ease instead of a single-tick cliff. */
  private wallSpeedScrub = 0;
  /** Smooth chassis roll impulse (rad) leaning away from a wall impact. */
  private wallRollKick = 0;
  /** PvP shot spinout state: spins bike 360 deg and breaks forward speed. */
  private shotSpinTimer = 0;
  private shotSpinDuration = 1.05;
  private shotSpinImmunity = 0;
  private shotSpinDir: -1 | 1 = 1;
  private shotSpinYaw = 0;
  private shotSpinRoll = 0;
  private shotSpeedBrake = 0;
  private shotSpinReason: 'shot' | 'barrel' = 'shot';
  /** Set when a damaging log bounce kicks the bike airborne so Auto-Trick does not fire off a stumble. */
  private suppressAirTrick = false;
  /** Reusable per-step event object to avoid allocating 120-480 objects/sec in fixed-timestep physics. */
  private readonly stepEvents: PhysicsEvents = {};
  /** Ground height under each wheel as the sprung bike body has settled to it (suspension reference). */
  private frontBodyH = 0;
  private rearBodyH = 0;
  /** 0..1 how hard the ground is currently working the suspension; drives camera rumble. */
  roughness = 0;

  constructor(
    path: CanyonPath,
    tricks: TrickSystem,
    sampleVisualTerrainSurface?: (
      s: number,
      wx: number,
      wy: number,
      wz: number,
      maxAbove?: number
    ) => TerrainSurfaceSample | null
  ) {
    this.path = path;
    this.tricks = tricks;
    this.grip = new TyreGrip(path.theme);
    this.sampleVisualTerrainSurface = sampleVisualTerrainSurface;
    this.resetToStart();
  }

  resetToStart(startD = 0, startS = 16): void {
    this.s = startS;
    this.d = startD;
    this.branch = 'main';
    const ps = this.path.samplePath(this.s, this.branch);
    this.y = ps.ledgeY;
    this.vy = 0;
    // Start rolling when Auto Throttle is ON; start ready at 0 km/h (pure gravity/throttle) when Manual Throttle!
    this.speed = this.autoThrottle ? 11 : 0;
    this.vy = ps.slopeTan * this.speed;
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
    this.cliffSlideTime = 0;
    this.wallScrapeCooldown = 0;
    this.resetWallBounce();
    this.resetShotSpinout();
    this.hazardGrace = 0;
    this.slideVel = 0;
    this.slideYaw = 0;
    this.wheelSpin = 0;
    this.rearLock = 0;
    this.driftAngle = 0;
    this.steerRateCur = 0;
    this.roadYawRate = 0;
    this.weightTransfer = 0;
    this.latAccelVisual = 0;
    this.shove = 0;
    this.flooded = false;
    this.surface = 'dirt';
    this.section = null;
    this.spoiledSections.clear();
    this.seenSections.clear();
    this.ventCooldowns.clear();
    this.onRiskLine = false;
    this.overdriveTimer = 0;
    this.wetTyreTimer = 0;
    this.coyoteTimer = 0;
    this.forkBonusAwarded.clear();
    this.pendingResumeS = null;
    this.pendingResumeSpeed = null;
    this.lap = 1;
    this.lapElapsed = 0;
    this.lapTimes = [];
    this.bestLapTime = null;
    this.cleanLaps = 0;
    this.gapJumpsCleared = 0;
    this.sectorMask = 0;
    this.lapCrashes = 0;
    this.inMultiJump = null;
    this.gapFlight = false;
    this.gapFlightJump = null;
    this.activeStunt = null;
    this.stuntU = 0;
    this.stuntD = 0;
    this.stuntDetached = false;
    this.stuntDetachTimer = 0;
    this.stuntEntryTimer = 0;
    this.stuntEntryPosErr.set(0, 0, 0);
    this.stuntEntryQuatErr.identity();
    this.stuntCompletedIds.clear();
    this.boostPadCooldowns.clear();
    this.activeStuntNormal.set(0, 1, 0);
    this.syncWorldTransform();
    this.snapInterpolationToCurrent();
  }

  /** Dev helper for jumping directly to any arc-length / branch for visual verification */
  teleportTo(s: number, branch: PathBranch = 'main', d = 0): void {
    this.s = this.path.isCircuit
      ? this.path.wrapS(s)
      : THREE.MathUtils.clamp(s, 16, this.path.totalLength - 60);
    this.branch = branch;
    this.d = d;
    if (this.path.isCircuit) {
      // Count the sectors behind the drop-in point as ridden, so the start/finish gate (3 of 4) still
      // counts the lap; bounds mirror the sector tracking in step()
      const frac = this.s / this.path.totalLength;
      this.sectorMask = (frac >= 0.36 ? 1 : 0) | (frac >= 0.58 ? 2 : 0) | (frac >= 0.8 ? 4 : 0) | (frac >= 0.98 ? 8 : 0);
    }
    const surf = this.path.getSurfaceInfo(this.s, this.d, undefined, this.branch);
    this.y = surf.groundY;
    this.vy = surf.slopeTan * 18;
    this.speed = 18;
    this.headingOffset = 0;
    this.slideVel = 0;
    this.slideYaw = 0;
    this.wheelSpin = 0;
    this.rearLock = 0;
    this.driftAngle = 0;
    this.steerRateCur = 0;
    this.roadYawRate = 0;
    this.weightTransfer = 0;
    this.latAccelVisual = 0;
    this.pitch = Math.atan(surf.slopeTan);
    this.roll = 0;
    this.grounded = true;
    this.airTime = 0;
    this.offCliff = false;
    this.cliffSlideTime = 0;
    this.isRespawning = false;
    this.activeStunt = null;
    this.stuntDetached = false;
    this.stuntEntryTimer = 0;
    this.stuntEntryPosErr.set(0, 0, 0);
    this.stuntEntryQuatErr.identity();
    this.stuntCompletedIds.clear();
    this.resetWallBounce();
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

  /** Seconds until touchdown if the bike left the ground right now (capped at 3.6 for huge multi-level tier drops). */
  private predictAirTime(gravity: number): number {
    const stepDt = 1 / 30;
    const fwdSpeed = Math.max(2, this.speed * Math.cos(this.headingOffset));
    let s = this.s;
    let y = this.y;
    let vy = this.vy;
    let t = 0;
    while (t < 3.6) {
      t += stepDt;
      vy -= gravity * stepDt;
      y += vy * stepDt;
      s = this.path.advanceS(s, (fwdSpeed * stepDt) / this.path.arcScaleAt(s, this.branch));
      const nextSurf = this.path.getSurfaceInfoInto(s, this.d, y, this.branch, this.predictSurface);
      if (nextSurf.isGapAir) continue;
      const groundVy = fwdSpeed * nextSurf.slopeTan;
      if (vy < groundVy && y <= nextSurf.groundY) break;
    }
    return t;
  }

  /** Grants a short speed overdrive cap boost above MAX_SPEED. */
  grantOverdrive(duration: number, impulse = 0): void {
    this.overdriveTimer = Math.max(this.overdriveTimer, duration);
    if (impulse > 0) {
      this.speed = Math.min(MAX_OVERDRIVE_SPEED, this.speed + impulse);
    }
  }

  get isSpunOut(): boolean {
    return this.shotSpinTimer > 0.04;
  }

  get spinoutReason(): 'shot' | 'barrel' {
    return this.shotSpinReason;
  }

  get isShotSpinImmune(): boolean {
    return this.shotSpinTimer > 0 || this.shotSpinImmunity > 0;
  }

  /**
   * PvP pistol or nearby fuel barrel blast reaction: breaks combo & overdrive, whips the bike through
   * a dramatic 360-degree spinout, and sharply cuts forward speed (with brief post-spin immunity).
   */
  applyShotSpinout(
    dir?: -1 | 1,
    opts?: {
      speedKeepFrac?: number;
      duration?: number;
      lateralKick?: number;
      damage?: number;
      source?: 'shot' | 'barrel';
    }
  ): boolean {
    if (this.isRespawning || this.finished || this.isShotSpinImmune) return false;
    this.shotSpinDir = dir ?? (this.shotSpinDir === 1 ? -1 : 1);
    this.shotSpinDuration = opts?.duration ?? 1.08;
    this.shotSpinTimer = this.shotSpinDuration;
    this.shotSpinImmunity = 0.72;
    this.shotSpinYaw = 0;
    this.shotSpinRoll = 0;
    this.shotSpinReason = opts?.source ?? 'shot';
    this.overdriveTimer = 0;
    this.preload = 0;
    this.tricks.breakCombo();
    // Cut forward speed smoothly over ~0.24s
    const keepFrac = THREE.MathUtils.clamp(opts?.speedKeepFrac ?? 0.40, 0.25, 0.85);
    const targetSpeed = Math.max(this.autoThrottle ? MIN_SPEED * 0.65 : 2.5, this.speed * keepFrac);
    this.shotSpeedBrake = Math.max(0, this.speed - targetSpeed);
    // Lateral kick & chassis wobble
    const kick = opts?.lateralKick ?? 3.4;
    this.addRoadLateralVel(this.shotSpinDir * kick);
    this.wallRollKick = -this.shotSpinDir * (opts?.source === 'barrel' ? 0.42 : 0.34);
    // Light non-lethal grit chip so PvP spinouts focus on momentum & control loss rather than instant KO
    const maxChip = opts?.damage ?? 8;
    const chip = Math.min(maxChip, Math.max(0, this.hp - 10));
    if (chip > 0) this.applyDamage(chip);
    return true;
  }

  private resetShotSpinout(): void {
    this.shotSpinTimer = 0;
    this.shotSpinImmunity = 0;
    this.shotSpinYaw = 0;
    this.shotSpinRoll = 0;
    this.shotSpeedBrake = 0;
  }

  get localWetness(): number {
    return THREE.MathUtils.clamp(this.wetTyreTimer / 1.5, 0, 1);
  }

  /** True when the rider at lateral offset `d` is taking a stunt's optional side bypass lane. */
  isTakingStuntBypass(st: StuntDef, d = this.d): boolean {
    return st.hasBypass && Math.sign(d) === st.bypassSide && Math.abs(d) > st.halfWidth + 0.55;
  }

  /** Actual horizontal direction of travel relative to the trail tangent (chassis heading + drift slip). */
  get travelHeading(): number {
    if (this.speed < 1.5 && Math.abs(this.slideVel) < 0.4) return this.headingOffset;
    return this.headingOffset + Math.atan2(this.slideVel, Math.max(1.5, this.speed));
  }

  /** Projects a road-crosswise velocity impulse (+ toward +d) into the bike-local (speed, slideVel) frame. */
  private addRoadLateralVel(dvRight: number): void {
    const c = Math.cos(this.headingOffset);
    const s = Math.sin(this.headingOffset);
    this.slideVel = THREE.MathUtils.clamp(this.slideVel + dvRight * c, -18, 18);
    this.speed = THREE.MathUtils.clamp(this.speed + dvRight * s, 0, MAX_OVERDRIVE_SPEED);
  }

  step(dt: number, input: PlayerInput, sideScrollerMode = false, elapsedTime = 0): PhysicsEvents {
    const events = this.stepEvents;
    events.landed = undefined;
    events.scrapedWall = undefined;
    events.fellOffCliff = undefined;
    events.crashed = undefined;
    events.finished = undefined;
    events.completedLap = undefined;
    events.clearedMultiJump = undefined;
    events.switchedBranch = undefined;
    events.hitHazard = undefined;
    events.cleanSection = undefined;
    events.riskLine = undefined;
    events.thermalBoost = undefined;
    events.clearedStunt = undefined;
    events.enteredSection = undefined;
    if (this.finished) {
      // Parked: collapse the interpolation window so a split-screen finisher doesn't shake between frames
      this.capturePrevState();
      return events;
    }

    this.cooldownClock += dt;

    input.tickPhysicsBuffers(dt);
    this.capturePrevState();
    const wasGrounded = this.grounded;
    if (this.path.isCircuit) this.lapElapsed += dt;

    if (this.wallScrapeCooldown > 0) this.wallScrapeCooldown -= dt;
    if (this.hazardGrace > 0) this.hazardGrace -= dt;
    if (this.overdriveTimer > 0) this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);
    if (this.shotSpinTimer > 0) {
      this.shotSpinTimer = Math.max(0, this.shotSpinTimer - dt);
      const prog = 1 - this.shotSpinTimer / Math.max(0.05, this.shotSpinDuration);
      // Fast whip-spin at hit impact, easing cleanly back to 2*PI (facing forward) at recovery
      const spinEase = 1 - Math.pow(1 - prog, 2.35);
      this.shotSpinYaw = this.shotSpinDir * Math.PI * 2 * spinEase;
      this.shotSpinRoll = Math.sin(prog * Math.PI * 2) * (1 - prog) * 0.42 * this.shotSpinDir;
      if (this.shotSpinTimer <= 0) {
        this.shotSpinYaw = 0;
        this.shotSpinRoll = 0;
      }
    } else if (this.shotSpinImmunity > 0) {
      this.shotSpinImmunity = Math.max(0, this.shotSpinImmunity - dt);
    }
    if (Math.abs(this.wallRollKick) > 1e-4) {
      this.wallRollKick *= Math.exp(-6.5 * dt);
    } else {
      this.wallRollKick = 0;
    }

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

    if (this.activeStunt) {
      this.stepActiveStunt(dt, input, events);
      return events;
    }

    const ps = this.path.samplePathInto(this.s, this.branch, this.stepSample);
    const guided = this.assist || sideScrollerMode;
    this.surface = this.flooded ? 'water' : ps.onBridge ? 'dirt' : this.path.surfaceAt(this.s, this.branch);
    if (this.grounded && this.surface === 'water') {
      this.wetTyreTimer = 2.6;
    } else if (this.wetTyreTimer > 0) {
      this.wetTyreTimer = Math.max(0, this.wetTyreTimer - dt);
    }
    const rut = this.path.relief.rutAmount(this.s, this.d, ps.halfWidth, this.branch);
    const localWet = this.localWetness;
    const cover = this.path.tunnelCover(this.s, this.branch);
    const longTraction = this.grip.traction(this.surface, rut, localWet, cover);
    const steerAxis = input.steerAxis;
    // Touch line hold turns the thumb's "where to point along the trail" into the same handlebar command a
    // key or stick gives, so tyres, slides and wall hits behave identically underneath it.
    const lineHold = input.steerHold && this.grounded && !guided && this.speed > 0.25;
    const steerCmd = lineHold ? this.lineHoldSteer(steerAxis) : steerAxis;
    const hasSteer = Math.abs(steerCmd) > 0.01;
    const spinThrottleScale =
      this.shotSpinTimer > 0
        ? THREE.MathUtils.smoothstep(
            1 - this.shotSpinTimer / Math.max(0.05, this.shotSpinDuration),
            0.48,
            1.0
          )
        : 1.0;

    const throttleAmt = input.throttle ? THREE.MathUtils.clamp(input.throttleAxis, 0.08, 1) : 0;
    const brakeAmt = input.brake ? THREE.MathUtils.clamp(input.brakeAxis, 0.08, 1) : 0;

    // 0. Weight Transfer, Rear Wheelspin & Brake Lock (traction circle couples throttle/brake to cornering!)
    if (this.grounded) {
      const targetWeight = input.brake
        ? -0.88 * brakeAmt
        : input.throttle
          ? 0.76 * throttleAmt * (1 - 0.35 * Math.min(1, this.speed / MAX_SPEED))
          : this.speed > 5
            ? -0.34
            : 0;
      this.weightTransfer += (targetWeight - this.weightTransfer) * (1 - Math.exp(-9.5 * dt));

      const leanLoad = Math.min(1, Math.abs(this.roll) / 0.54);
      const slideLoad = Math.min(1, Math.abs(this.slideVel) / 7.5);
      const availRearTraction = Math.max(0.22, longTraction * (1 - 0.34 * leanLoad - 0.28 * slideLoad));

      if (input.throttle && !input.brake) {
        const speedFrac = Math.min(1, this.speed / MAX_SPEED);
        const climbTorque = ps.slopeTan > 0.06 ? Math.min(0.24, ps.slopeTan * 0.7) : 0;
        const torqueDemand = (1.22 - 0.40 * speedFrac + climbTorque) * throttleAmt * spinThrottleScale;
        const spinExcess = Math.max(0, torqueDemand - availRearTraction * 0.86);
        const targetSpin = THREE.MathUtils.clamp(spinExcess * 1.48, 0, 1);
        const spinRate = targetSpin > this.wheelSpin ? 10.5 : 13.5;
        this.wheelSpin += (targetSpin - this.wheelSpin) * (1 - Math.exp(-spinRate * dt));
      } else {
        this.wheelSpin *= Math.exp(-15.5 * dt);
      }

      if (input.brake && this.speed > 3.5) {
        const lockDemand =
          ((0.84 - longTraction * 0.42) * Math.min(1, this.speed / 11) +
            Math.abs(steerCmd) * 0.36) *
          brakeAmt;
        const targetLock = THREE.MathUtils.clamp(lockDemand, 0, 1);
        this.rearLock += (targetLock - this.rearLock) * (1 - Math.exp(-12.0 * dt));
      } else {
        this.rearLock *= Math.exp(-16.0 * dt);
      }
    } else {
      this.weightTransfer *= Math.exp(-6.0 * dt);
      const airSpinTarget = input.brake ? 0 : input.throttle ? 0.65 * throttleAmt : 0;
      this.wheelSpin += (airSpinTarget - this.wheelSpin) * (1 - Math.exp(-8.0 * dt));
      this.rearLock = input.brake ? 0.85 * brakeAmt : 0;
    }

    // 1. Speed, Throttle, Slope Gravity & Braking (brake takes priority over throttle on W+S overlap!)
    const activeTrestle = this.branch === 'main' ? this.path.trestleAt(this.s) : null;
    const onTrestleRails =
      activeTrestle !== null &&
      Math.abs(this.d - activeTrestle.railSide * (ps.halfWidth - 1.35)) <= 0.85;
    const railBonus = onTrestleRails ? 2.2 : 0;
    const speedCap =
      (this.overdriveTimer > 0
        ? MAX_SPEED + (MAX_OVERDRIVE_SPEED - MAX_SPEED) * Math.min(1, this.overdriveTimer / 1.2)
        : MAX_SPEED) + railBonus;
    const minGroundSpeed = this.autoThrottle || input.forceThrottle ? MIN_SPEED : 0;
    if (this.grounded) {
      const slopeAccel = -ps.slopeTan * 13.5;
      // Rolling resistance + aerodynamic drag (zero when stationary so bike rests cleanly at 0 km/h)
      const drag = this.speed > 0.05 ? 0.012 * this.speed * this.speed + 1.4 : 0;
      let drive = 0;
      if (input.brake) {
        // Braking scales mildly with surface bite and smoothly with analog brake trigger pressure
        drive = -17.0 * brakeAmt * (0.74 + 0.26 * Math.min(1.2, longTraction));
      } else if (input.throttle) {
        // Pulls cleanly off the line (~3.3s 0-100 km/h on flat dirt); scales smoothly with analog RT pressure
        const tractionEfficiency = 1 - 0.32 * this.wheelSpin;
        drive =
          11.8 *
          throttleAmt *
          (1 - 0.46 * Math.min(1.15, (this.speed / MAX_SPEED) ** 2)) *
          tractionEfficiency *
          spinThrottleScale;
      } else if (this.autoThrottle) {
        // Auto Throttle cruise compensation when enabled
        const climbComp = ps.slopeTan > 0 ? Math.min(8.5, ps.slopeTan * 20) : 0;
        drive = (this.speed < 19.5 ? 7.5 + climbComp : 0) * spinThrottleScale;
      } else {
        // Pure manual throttle: realistic 4-stroke thumper engine braking when chopping the gas at speed,
        // decaying cleanly near rest so the bike rolls gently on downhills and stops naturally on flats.
        drive = this.speed > 2.5 ? -3.6 * Math.min(1, (this.speed - 2.5) / 14) : 0;
      }
      if (this.shotSpinTimer > 0) {
        // Scrub momentum while sliding sideways in a shot spinout
        drive -= 8.5 * (this.shotSpinTimer / Math.max(0.05, this.shotSpinDuration));
      }

      // Geometric inertial rotation already supplies natural cornering drag; add only mild tyre scrub
      const driftDrag = Math.min(1.8, Math.abs(this.slideVel) * 0.14);
      const scrub = this.speed > 0.05 ? this.grip.drag(this.surface, this.speed, rut, cover) + driftDrag : 0;
      // When holding brake at rest, or sitting still on flat/mild terrain without gas, hold cleanly at 0 km/h
      if (input.brake && this.speed <= 0.15) {
        this.speed = 0;
      } else if (
        !input.throttle &&
        !this.autoThrottle &&
        !input.forceThrottle &&
        this.speed <= 0.15 &&
        slopeAccel < 1.35
      ) {
        this.speed = 0;
      } else {
        this.speed += (drive + slopeAccel - drag * 0.25 - scrub) * dt;
        this.speed = THREE.MathUtils.clamp(this.speed, minGroundSpeed, speedCap);
      }

      // Grounded Speed Boost Strips (heated mine rails / steam launch grates ahead of Death Loops & Climb Step-Ups)
      const bp = this.path.boostPadAt(this.s, this.d, this.branch);
      if (bp && !input.brake) {
        if (this.speed < bp.targetSpeed) {
          this.speed = Math.min(bp.targetSpeed, this.speed + 34.0 * dt);
        }
        this.grantOverdrive(1.85);
        if ((this.boostPadCooldowns.get(bp.id) ?? 0) <= this.cooldownClock) {
          this.boostPadCooldowns.set(bp.id, this.cooldownClock + 3.5);
          this.tricks.pushCallout(bp.style === 'steam_jet' ? 'STEAM LAUNCH!' : 'BOOST RAILS!', 120, 'bonus', true);
          events.thermalBoost = true;
        }
      }
    } else {
      this.speed = THREE.MathUtils.clamp(this.speed * (1 - 0.03 * dt), minGroundSpeed, MAX_OVERDRIVE_SPEED);
    }
    if (this.wallSpeedScrub > 0.005) {
      const scrubStep = this.wallSpeedScrub * (1 - Math.exp(-10.5 * dt));
      this.speed = Math.max(minGroundSpeed, this.speed - scrubStep);
      this.wallSpeedScrub = Math.max(0, this.wallSpeedScrub - scrubStep);
    } else {
      this.wallSpeedScrub = 0;
    }
    if (this.shotSpeedBrake > 0.005) {
      const brakeStep = this.shotSpeedBrake * (1 - Math.exp(-13.5 * dt));
      const spinFloor = this.autoThrottle ? MIN_SPEED * 0.5 : 0;
      this.speed = Math.max(spinFloor, this.speed - brakeStep);
      this.shotSpeedBrake = Math.max(0, this.shotSpeedBrake - brakeStep);
    } else {
      this.shotSpeedBrake = 0;
    }

    // 2. Steering & Drift Dynamics: Guided (Side-Scroller / Auto Steering) vs True Manual Drift Physics (default!)
    let bridgeNear = false;
    for (let bi = 0; bi < this.path.bridges.length; bi++) {
      const br = this.path.bridges[bi];
      if (br.branch === this.branch && this.s > br.sStart - 18 && this.s < br.sEnd + 18) {
        bridgeNear = true;
        break;
      }
    }
    if (this.grounded) {
      if (sideScrollerMode) {
        // Side-Scroller Smart Lane Assist: keeps bike safely centered on narrow cliff shelves & bridges
        // while still letting A/D or touch joystick gently dodge barrels or steer onto an optional Y-fork!
        let activeHeadlandFork: ForkZoneDef | null = null;
        if (this.branch === 'main') {
          for (const fz of this.path.forkZones) {
            const forkStartS = fz.tunnelZone?.sStart ?? fz.forkBridge?.sStart ?? fz.sSplitDecision + 14;
            if (this.s >= fz.sWidenStart - 6 && this.s <= forkStartS + 2) {
              activeHeadlandFork = fz;
              break;
            }
          }
        }
        const inForkHeadland = activeHeadlandFork !== null;
        const fSide = activeHeadlandFork?.forkSide ?? 1;
        const forkReach = activeHeadlandFork?.kind === 'tunnel_shortcut' ? 13.8 : 5.8;
        const safeHalf = Math.max(1.0, ps.halfWidth - (ps.onBridge ? 1.15 : 1.35));
        const minSafeD = inForkHeadland && fSide < 0 ? -(ps.halfWidth + forkReach) : -safeHalf;
        const maxSafeD = inForkHeadland && fSide > 0 ? ps.halfWidth + forkReach : safeHalf;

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
        this.steerRateCur = 0;
      } else if (this.assist) {
        // Auto Steering ON: spline-following corner assist & safe-line hazard guidance
        if (hasSteer) {
          const targetOffset = steerCmd * THREE.MathUtils.mapLinear(Math.max(18, this.speed), 18, MAX_SPEED, 0.48, 0.34);
          this.headingOffset += (targetOffset - this.headingOffset) * Math.min(1, dt * 6.0);
        } else if (
          this.hazardWithin(70) ||
          ps.halfWidth < 2.9 ||
          ps.onBridge !== null ||
          Math.abs(this.d) > ps.halfWidth - 1.7
        ) {
          this.headingOffset += (this.headingToSafeLine() - this.headingOffset) * (1 - Math.exp(-10 * dt));
        } else {
          const centerRate = ps.onBridge ? 8.2 : 6.2;
          this.headingOffset *= Math.exp(-centerRate * dt);
        }
        this.steerRateCur = 0;
      } else {
        // Pure Manual Steering (default): real steering inertia, weight-transfer turn-in,
        // inertial sideways drift momentum & caster self-alignment (zero spline-centering!).
        const lowSpeedScale = THREE.MathUtils.clamp(this.speed / 2.8, 0, 1);
        const baseTurnRate = this.baseTurnRate();
        // Weight transfer: lifting off gas / braking loads the front wheel for sharper bite;
        // staying pinned on full throttle makes the front slightly lighter.
        const weightTurnMult =
          1.0 -
          Math.max(0, this.weightTransfer) * 0.16 +
          Math.max(0, -this.weightTransfer) * 0.18;
        const brakeKickMult = input.brake && this.speed > 8 ? 1.14 : 1.0;

        // Caster self-alignment / bounded drift envelope (~25 deg max controlled slide, crisp counter-steering!)
        const curSlip = this.speed > 2.5 ? -Math.atan2(this.slideVel, this.speed) : 0;
        const maxDrift = bridgeNear ? 0.32 : 0.44;
        let slipSteerScale = 1.0;
        if (hasSteer && Math.abs(curSlip) > 0.06) {
          if (steerCmd * curSlip > 0) {
            const used = THREE.MathUtils.clamp((Math.abs(curSlip) - 0.10) / Math.max(0.10, maxDrift - 0.10), 0, 1);
            slipSteerScale = 1.0 - used * 0.78;
          } else {
            slipSteerScale = 1.24;
          }
        }

        // Briefly soften steering back INTO the wall during the initial post-hit rebound ease so it doesn't jitter.
        let bounceSteerScale = 1;
        if (this.wallBounceTimer > 0 && this.wallBounceDir !== 0 && steerCmd * this.wallBounceDir < 0) {
          const u = THREE.MathUtils.clamp(this.wallBounceTimer / Math.max(0.05, this.wallBounceDuration), 0, 1);
          const ease = u * u * (3 - 2 * u);
          bounceSteerScale = 1 - ease * 0.65;
        }

        const sensBoost = input.controlSensitivity > 1 ? 1 + (input.controlSensitivity - 1) * 0.5 : 1;
        let targetTurnRate =
          hasSteer && this.speed > 0.25
            ? steerCmd *
              baseTurnRate *
              sensBoost *
              lowSpeedScale *
              weightTurnMult *
              brakeKickMult *
              slipSteerScale *
              bounceSteerScale
            : 0;

        // Power-oversteer: pinning gas with strong rear wheelspin in a bend gently kicks & holds the tail out
        if (input.throttle && !input.brake && this.wheelSpin > 0.20 && this.speed > 7 && !bridgeNear) {
          const driftDir =
            Math.abs(curSlip) > 0.05 ? Math.sign(curSlip) : Math.abs(steerCmd) > 0.08 ? Math.sign(steerCmd) : 0;
          if (driftDir !== 0 && Math.abs(curSlip) < maxDrift * 0.90) {
            const room = 1 - THREE.MathUtils.clamp(Math.abs(curSlip) / (maxDrift * 0.90), 0, 1);
            targetTurnRate += driftDir * this.wheelSpin * 0.22 * room;
          }
        }

        // Natural fork caster alignment: releasing steering lets the bike smoothly straighten into its travel vector
        if (Math.abs(steerCmd) < 0.12 && Math.abs(curSlip) > 0.02 && this.speed > 3) {
          const alignRate = (2.6 + 1.6 * this.grip.on(this.surface, localWet, cover)) * (1 - Math.abs(steerCmd) / 0.12);
          targetTurnRate -= curSlip * alignRate;
        }

        const steerResp = Math.abs(targetTurnRate) > Math.abs(this.steerRateCur) ? 16.5 : 19.5;
        this.steerRateCur += (targetTurnRate - this.steerRateCur) * (1 - Math.exp(-steerResp * dt));

        const prevHeading = this.headingOffset;
        this.headingOffset = THREE.MathUtils.clamp(this.headingOffset + this.steerRateCur * dt, -1.22, 1.22);
        const dYaw = this.headingOffset - prevHeading;

        // Inertial slip transfer: part of the steer carves cleanly with tyre bite while the remainder
        // spills into sideways drift momentum (livelier under braking or heavy rear wheelspin).
        if (Math.abs(dYaw) > 1e-6) {
          const slipTransfer = 0.72 + (input.brake ? 0.08 : 0) + this.wheelSpin * 0.08;
          const dYawSlip = dYaw * slipTransfer;
          const cY = Math.cos(dYawSlip);
          const sY = Math.sin(dYawSlip);
          const nextFwd = this.speed * cY + this.slideVel * sY;
          const nextLat = -this.speed * sY + this.slideVel * cY;
          this.speed = Math.max(minGroundSpeed, nextFwd);
          this.slideVel = nextLat;
        }
      }

      // Gentle pre-entry stunt approach funnel: over the final ~24m runway before a Death Loop or Corkscrew,
      // softly curve wide riders into the ramp corridor & align entry heading so latching feels silky, never abrupt!
      if (this.branch === 'main' && !this.offCliff && this.speed > 4 && this.path.stunts.length > 0) {
        for (const st of this.path.stunts) {
          if (this.stuntCompletedIds.has(st.id)) continue;
          const distAhead = st.sStart - this.s;
          if (distAhead <= 0 || distAhead > 24) continue;
          const steeringToBypass =
            st.hasBypass &&
            ((Math.sign(this.d) === st.bypassSide && Math.abs(this.d) > st.halfWidth - 0.15) ||
              (steerCmd * st.bypassSide > 0.25 && this.d * st.bypassSide > 0.5));
          if (steeringToBypass) break;

          const approachT = THREE.MathUtils.smootherstep(24 - distAhead, 0, 24);
          const deckLimit = Math.max(0.8, st.halfWidth - 0.65);
          const targetD = THREE.MathUtils.clamp(this.d, -deckLimit * 0.88, deckLimit * 0.88);
          const errD = targetD - this.d;

          const chordSin = st.forward.x * ps.right2D.x + st.forward.z * ps.right2D.z;
          const chordCos = st.forward.x * ps.tangent2D.x + st.forward.z * ps.tangent2D.z;
          const chordHeading = Math.atan2(chordSin, chordCos);

          if (Math.abs(errD) > 0.05) {
            const rem = Math.max(3.5, distAhead);
            const desiredAngle = THREE.MathUtils.clamp(Math.atan2(errD, rem * 0.72), -0.34, 0.34);
            const funnelHeading = THREE.MathUtils.clamp(chordHeading + desiredAngle, -0.42, 0.42);
            const pullRate = (1.6 + approachT * 4.2) * (1 - Math.min(0.45, Math.abs(steerCmd) * 0.45));
            this.headingOffset += (funnelHeading - this.headingOffset) * (1 - Math.exp(-pullRate * dt));
            this.slideVel *= Math.exp(-(1.2 + approachT * 3.5) * dt);
          } else if (distAhead < 12) {
            const alignT = THREE.MathUtils.smootherstep(12 - distAhead, 0, 12);
            const alignRate = alignT * (hasSteer ? 1.0 : 2.8);
            this.headingOffset += (chordHeading - this.headingOffset) * (1 - Math.exp(-alignRate * dt));
            this.slideVel *= Math.exp(-alignT * 2.5 * dt);
          }
          break;
        }
      }

      this.steerVisual += (steerCmd - this.steerVisual) * Math.min(1, dt * 10.0);
      this.updateSlide(dt, steerCmd, input.throttle, input.brake, rut, guided, bridgeNear);
      const bendLean = guided
        ? -ps.curvature * this.speed * this.speed * 0.016
        : -this.latAccelVisual * 0.022 - this.driftAngle * 0.24;
      const lean = THREE.MathUtils.clamp(
        -this.steerVisual * (guided ? 0.38 : 0.28) + bendLean,
        -0.64,
        0.64
      );
      const targetRoll = lean + Math.atan(this.leanSlope) * 0.9 + this.wallRollKick;
      this.roll += (targetRoll - this.roll) * Math.min(1, dt * 9.0);
    } else {
      this.steerVisual += ((this.tricks.autoTricks ? steerCmd * 0.45 : 0) - this.steerVisual) * Math.min(1, dt * 6.0);
      this.steerRateCur *= Math.exp(-8 * dt);
      this.slideYaw *= Math.exp(-5 * dt);
      this.driftAngle *= Math.exp(-4.5 * dt);
      this.latAccelVisual *= Math.exp(-6 * dt);
      // Never air-steer back uphill after dropping off a cliff below the trail deck
      const fallenOffCliff = this.offCliff && (this.cliffSlideTime > 0 || this.y < ps.ledgeY - 0.45);
      if (guided) {
        // Guided / Auto Steering keeps easing onto the safe line in flight: crests often launch the bike
        // just before a hazard, and straightening out there carries it into the hazard's span.
        const target = fallenOffCliff ? 0 : this.headingToSafeLine();
        this.headingOffset += (target - this.headingOffset) * (1 - Math.exp(-(fallenOffCliff ? 1.8 : 4) * dt));
        this.slideVel *= Math.exp(-1.5 * dt);
      } else {
        // In Auto Tricks mode, A/D stays free for gentle mid-air steering line adjustments on jumps
        if (this.tricks.autoTricks && !fallenOffCliff) {
          if (input.steerHold) {
            // Line hold keeps working in flight with the same gentle authority, so a jump taken slightly
            // crooked or over a bending trail still comes down on it instead of sailing off the outside.
            const airRate = THREE.MathUtils.clamp(this.lineHoldRate(steerAxis), -AIR_STEER_RATE, AIR_STEER_RATE);
            this.headingOffset = THREE.MathUtils.clamp(this.headingOffset + airRate * dt, -1.22, 1.22);
          } else if (hasSteer) {
            this.headingOffset = THREE.MathUtils.clamp(
              this.headingOffset + steerAxis * AIR_STEER_RATE * dt,
              -1.22,
              1.22
            );
          }
        }
        if (this.cliffSlideTime <= 0) {
          this.slideVel *= Math.exp(-0.55 * dt);
        }
      }
    }

    // 3. Advance along path coordinates (s, d) + Check Y-Fork Split & Merge + Circuit Lap Wrapping
    const prevS = this.s;
    const prevBaseYaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const arcScale = Math.max(0.45, ps.arcScale ?? 1.0);
    const cosH = Math.cos(this.headingOffset);
    const sinH = Math.sin(this.headingOffset);
    const vAlong = this.speed * cosH - this.slideVel * sinH;
    const vCross = this.speed * sinH + this.slideVel * cosH;
    const ds = (vAlong * dt) / arcScale;
    const dd = vCross * dt;
    this.s += ds;
    this.d += dd;

    // When Auto Steering is OFF (and not in Side-Scroller), preserve true world-space heading as the canyon spline curves:
    // travelling straight ahead into a bend naturally lets the curve pull away from you until YOU steer into it!
    if (!guided && Math.abs(ds) > 1e-5) {
      const sYawSample = this.path.isCircuit ? this.path.wrapS(this.s) : THREE.MathUtils.clamp(this.s, 0, this.path.totalLength);
      const nextPs = this.path.samplePathInto(sYawSample, this.branch, this.yawSample);
      const nextBaseYaw = Math.atan2(-nextPs.tangent2D.x, -nextPs.tangent2D.z);
      let dRoadYaw = nextBaseYaw - prevBaseYaw;
      if (dRoadYaw > Math.PI) dRoadYaw -= Math.PI * 2;
      else if (dRoadYaw < -Math.PI) dRoadYaw += Math.PI * 2;
      this.headingOffset = THREE.MathUtils.clamp(this.headingOffset + dRoadYaw, -1.22, 1.22);
      this.roadYawRate += (dRoadYaw / dt - this.roadYawRate) * (1 - Math.exp(-14 * dt));
    } else {
      this.roadYawRate = 0;
    }

    if (this.path.isCircuit) {
      const L = this.path.totalLength;
      if (this.s >= L) {
        this.s -= L;
        this.prevS -= L;
      }
      // Track 4 loop sectors so Start/Finish line only increments a lap after genuinely riding the circuit
      const frac = this.s / L;
      if (frac > 0.16 && frac < 0.36) this.sectorMask |= 1;
      else if (frac > 0.38 && frac < 0.58) this.sectorMask |= 2;
      else if (frac > 0.60 && frac < 0.80) this.sectorMask |= 4;
      else if (frac > 0.82 && frac < 0.98) this.sectorMask |= 8;

      const finishGateS = 24;
      const crossedStartFinish =
        (prevS < finishGateS && this.s >= finishGateS) ||
        (prevS > L - 40 && this.s >= finishGateS && this.s < 80);
      const hitSectors =
        (this.sectorMask & 1) +
        ((this.sectorMask >> 1) & 1) +
        ((this.sectorMask >> 2) & 1) +
        ((this.sectorMask >> 3) & 1);
      if (crossedStartFinish && hitSectors >= 3) {
        const lapTime = this.lapElapsed;
        const completedLap = this.lap;
        const clean = this.lapCrashes === 0;
        if (clean) this.cleanLaps++;
        const newBestLap = this.bestLapTime === null || lapTime < this.bestLapTime;
        if (newBestLap) this.bestLapTime = lapTime;
        this.lapTimes.push(lapTime);
        this.lapElapsed = 0;
        this.sectorMask = 0;
        this.lapCrashes = 0;
        this.forkBonusAwarded.clear();
        this.stuntCompletedIds.clear();
        this.seenSections.clear();
        this.spoiledSections.clear();

        if (!this.path.infiniteLaps && completedLap >= this.path.totalLaps) {
          this.finished = true;
          events.completedLap = {
            completedLap,
            nextLap: completedLap,
            lapTime,
            clean,
            newBestLap,
            isFinalLapNext: false,
          };
          events.finished = true;
          this.syncWorldTransform();
          return events;
        }
        if (this.path.infiniteLaps) {
          // Recover rider grit on each completed hot lap so skilled riders can chase PBs indefinitely
          this.heal(clean ? 45 : 25);
        }
        this.lap = completedLap + 1;
        events.completedLap = {
          completedLap,
          nextLap: this.lap,
          lapTime,
          clean,
          newBestLap,
          isFinalLapNext: !this.path.infiniteLaps && this.lap === this.path.totalLaps,
        };
      }
    }

    if (this.path.forkZones.length > 0) {
      for (let forkIdx = 0; forkIdx < this.path.forkZones.length; forkIdx++) {
        const fz = this.path.forkZones[forkIdx];
        const forkStartS = fz.tunnelZone?.sStart ?? fz.forkBridge?.sStart ?? fz.sSplitDecision + 12;
        if (this.branch === 'main' && this.s >= fz.sSplitDecision - 14 && this.s <= forkStartS + 5) {
          const psM = this.path.samplePathInto(this.s, 'main', this.forkMainSample);
          const psA = this.path.samplePathInto(this.s, 'alt', this.forkAltSample);
          const wx = psM.trailPos.x + psM.right2D.x * this.d;
          const wz = psM.trailPos.z + psM.right2D.z * this.d;
          const distMainSq = (wx - psM.trailPos.x) ** 2 + (wz - psM.trailPos.z) ** 2;
          const distAltSq = (wx - psA.trailPos.x) ** 2 + (wz - psA.trailPos.z) ** 2;
          if (distAltSq < distMainSq) {
            this.switchBranchSeamless('alt');
            this.prevD = this.d;
            if (!this.forkBonusAwarded.has(forkIdx)) {
              this.forkBonusAwarded.add(forkIdx);
              const bonusText =
                this.path.circuitArchetype === 'mesa_ring'
                  ? 'MESA CORE SHORTCUT!'
                  : this.path.circuitArchetype === 'stunt_bowl'
                    ? 'SKY TERRACE LINE!'
                    : fz.kind === 'tunnel_shortcut'
                      ? 'CLIFF TUNNEL SHORTCUT!'
                      : fz.kind === 'double_cross'
                        ? 'DOUBLE-CROSS HIGH LINE!'
                        : fz.kind === 'long_duel'
                          ? 'SPLIT CANYON HIGH LINE!'
                          : 'GORGE BRIDGE HIGH LINE!';
              this.tricks.pushCallout(bonusText, 200, 'bonus', true);
            }
            events.switchedBranch = 'alt';
            break;
          }
        } else if (this.branch === 'alt' && this.s < forkStartS - 0.5 && this.s >= fz.sSplitDecision - 14) {
          const psM = this.path.samplePathInto(this.s, 'main', this.forkMainSample);
          const psA = this.path.samplePathInto(this.s, 'alt', this.forkAltSample);
          const wx = psA.trailPos.x + psA.right2D.x * this.d;
          const wz = psA.trailPos.z + psA.right2D.z * this.d;
          const distMainSq = (wx - psM.trailPos.x) ** 2 + (wz - psM.trailPos.z) ** 2;
          const distAltSq = (wx - psA.trailPos.x) ** 2 + (wz - psA.trailPos.z) ** 2;
          if (distMainSq + 0.45 < distAltSq) {
            this.switchBranchSeamless('main');
            this.prevD = this.d;
            events.switchedBranch = 'main';
            break;
          }
        } else if (this.branch === 'alt' && prevS < fz.sMergeEnd && this.s >= fz.sMergeEnd) {
          this.switchBranchSeamless('main');
          this.prevD = this.d;
          events.switchedBranch = 'main';
          break;
        }
      }
    }

    this.trackSection(events);

    // Check Finish Line on linear descent / climb runs
    if (!this.path.isCircuit && this.s >= this.path.totalLength - 42) {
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

    let surf = this.path.getSurfaceInfoInto(this.s, this.d, this.y, this.branch, this.stepSurface);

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
    // - Visual-matched margins (surf.leftWallMargin / rightWallMargin against rock walls, 0.42m against bridge curbs/ropes)
    // - Rope suspension cables & vertical hangers reach up to 5.6m high, so railing bounds hold through jumps too!
    // - Gently funnel riders approaching a rope suspension bridge tower so entering slightly wide stays inside the rails.
    let dClamped = false;

    // Only apply automatic rope-bridge entrance funneling when Auto Steering / Side-Scroller is active!
    if (guided && !surf.onBridgeStyle) {
      for (const br of this.path.bridges) {
        if (br.branch === this.branch && br.style === 'rope_suspension' && this.s >= br.sStart - 8 && this.s < br.sStart) {
          const funnelT = Math.max(0, Math.min(1, (this.s - (br.sStart - 8)) / 8));
          const maxEntranceD = surf.halfWidth * (1 - funnelT) + (br.deckHalfWidth - 0.55) * funnelT;
          // On a Y-fork headland (alt), give the inner side toward the main trail a brief grace window until near bridge towers
          const allowInnerLeft = br.role !== 'optional_fork' || br.fromSide === 1 || this.s >= br.sStart - 3.5;
          const allowInnerRight = br.role !== 'optional_fork' || br.fromSide === -1 || this.s >= br.sStart - 3.5;
          if (this.d < -maxEntranceD && allowInnerLeft) {
            this.d = -maxEntranceD;
            this.headingOffset = Math.max(0.04, this.headingOffset);
            dClamped = true;
          } else if (this.d > maxEntranceD && allowInnerRight) {
            this.d = maxEntranceD;
            this.headingOffset = Math.min(-0.04, this.headingOffset);
            dClamped = true;
          }
        }
      }
    }

    if (surf.leftBound === 'wall') {
      const noseOffset = Math.sin(Math.max(0, -this.headingOffset)) * 0.34;
      const minWallD = surf.minLedgeD + surf.leftWallMargin + noseOffset;
      if (this.d < minWallD) {
        this.d = minWallD;
        dClamped = true;
        this.resolveSidewallHit(1, false, dt, minGroundSpeed, events);
      }
    } else if (surf.leftBound === 'railing' && this.y < surf.ledgeY + 6.0 && this.y > surf.ledgeY - 2.5) {
      const minRailD = -surf.halfWidth + 0.42;
      if (this.d < minRailD) {
        this.d = minRailD;
        dClamped = true;
        this.resolveSidewallHit(1, true, dt, minGroundSpeed, events);
      }
    }

    if (surf.rightBound === 'wall') {
      // Right Canyon Wall: cliff rises on rider's right (+d)!
      const noseOffset = Math.sin(Math.max(0, this.headingOffset)) * 0.34;
      const maxWallD = surf.maxLedgeD - surf.rightWallMargin - noseOffset;
      if (this.d > maxWallD) {
        this.d = maxWallD;
        dClamped = true;
        this.resolveSidewallHit(-1, false, dt, minGroundSpeed, events);
      }
    } else if (surf.rightBound === 'railing' && this.y < surf.ledgeY + 6.0 && this.y > surf.ledgeY - 2.5) {
      const maxRailD = surf.halfWidth - 0.42;
      if (this.d > maxRailD) {
        this.d = maxRailD;
        dClamped = true;
        this.resolveSidewallHit(-1, true, dt, minGroundSpeed, events);
      }
    }

    // Continue easing heading smoothly off the wall during the brief post-hit recovery window
    if (this.wallBounceTimer > 0) {
      const u = THREE.MathUtils.clamp(this.wallBounceTimer / Math.max(0.05, this.wallBounceDuration), 0, 1);
      const ease = u * u * (3 - 2 * u);
      if (!dClamped && this.wallBounceDir !== 0) {
        const toTarget = this.wallBounceTargetHeading - this.headingOffset;
        if (toTarget * this.wallBounceDir > 0) {
          const easeRate = (5.5 + 7.5 * ease) * dt;
          this.headingOffset += toTarget * (1 - Math.exp(-easeRate));
        }
      }
      this.wallBounceTimer = Math.max(0, this.wallBounceTimer - dt);
      if (this.wallBounceTimer <= 0) {
        this.wallBounceDir = 0;
        this.wallBounceTargetHeading = 0;
      }
    }

    // CRITICAL: Re-query surface after wall/railing clamping so groundY & isOnLedge never use stale unclamped `d`!
    if (dClamped) {
      surf = this.path.getSurfaceInfoInto(this.s, this.d, this.y, this.branch, this.stepSurface);
    }

    if (this.branch === 'main' && this.meetHazards(prevS, surf, events)) {
      this.syncWorldTransform();
      return events;
    }

    // 6. Vertical Motion, Launch Detection, Real-Mesh Shoulder Grounding & Gorge Plunge
    const GRAVITY = BIKE_GRAVITY * this.gravityScale;

    if (this.grounded && !poppedNow) {
      if (surf.isGapAir) {
        // Launched cleanly off a multi-level chasm / tier-drop / step-up / broken-bridge kicker into open flight!
        this.grounded = false;
        this.offCliff = false;
        this.cliffSlideTime = 0;
        this.airTime = 0.02;
        if (surf.activeJump) this.inMultiJump = surf.activeJump;
        const popBoost = this.preload > 0.05 ? 2.8 + this.preload * 3.8 : 0;
        if (popBoost > 0) input.consumeJumpRelease();
        this.vy = Math.max(this.vy, gapLaunchVy(surf.activeJump?.kind ?? null, this.speed)) + popBoost;
        this.preload = 0;
      } else {
        const steppedOffLeftDrop = surf.leftBound === 'drop' && this.d < surf.minLedgeD;
        const steppedOffRightDrop = surf.rightBound === 'drop' && this.d > surf.maxLedgeD;
        if (steppedOffLeftDrop || steppedOffRightDrop) {
          const overEdge = steppedOffRightDrop ? this.d - surf.maxLedgeD : surf.minLedgeD - this.d;
          const sampled = this.queryRealMeshSurface(surf.onBridgeStyle);
          if (
            sampled !== null &&
            isRideableShoulder(sampled.hit, surf.ledgeY, overEdge) &&
            this.y - sampled.hit.y <= 0.55
          ) {
            const { hit, rightX, rightZ, tangX, tangZ } = sampled;
            this.y = hit.y;
            const alongSlope = -(hit.nx * tangX + hit.nz * tangZ) / Math.max(0.25, hit.ny);
            const crossDot = hit.nx * rightX + hit.nz * rightZ;
            const crossSlope = -crossDot / Math.max(0.25, hit.ny);
            this.vy = Math.min(0, this.speed * alongSlope);
            this.pitch += (Math.atan(alongSlope) - this.pitch) * Math.min(1, dt * 12.0);
            this.roll += (Math.atan(crossSlope) * 0.9 - this.roll) * Math.min(1, dt * 10.0);
            // Off-camber gravel shoulder scrubs speed and gently pulls tires downslope toward the drop edge
            if (!guided) {
              this.addRoadLateralVel(crossDot * GRAVITY * 0.42 * dt);
            }
            this.speed = Math.max(minGroundSpeed, this.speed * Math.exp(-0.55 * dt));
            this.frontComp += (0.20 - this.frontComp) * Math.min(1, dt * 16);
            this.rearComp += (0.20 - this.rearComp) * Math.min(1, dt * 16);
            this.offCliff = false;
            this.cliffSlideTime = 0;
            this.tricks.updateGrounded(dt);
          } else {
            this.grounded = false;
            this.offCliff = true;
            this.airTime = 0.02;
            this.vy = Math.min(this.vy, this.speed * ps.slopeTan);
            this.preload = 0;
          }
        } else {
          const prevY = this.y;
          const prevVy = this.vy;
          const targetGroundY = surf.groundY;
          const onBankableDirt = !surf.onBridgeStyle && !surf.isKicker && !surf.isDropLip;
          const bankSlope = onBankableDirt && this.branch === 'main' ? this.path.crossSlope(this.s, this.d) : 0;
          const bermSlope =
            onBankableDirt && surf.wallSide !== 0
              ? (evalInnerBerm(this.d + 0.25, surf.halfWidth, surf.wallSide) -
                  evalInnerBerm(this.d - 0.25, surf.halfWidth, surf.wallSide)) /
                0.5
              : 0;
          const latSlope = THREE.MathUtils.clamp(bankSlope + bermSlope, -1.5, 1.5);
          const groundVy = vAlong * surf.slopeTan + (dClamped ? 0 : vCross * latSlope);

          // True ballistic separation: tyres only stay on the ground while gravity can hold the bike within
          // suspension droop travel; crests, bumps, banked lips & ledges that drop away faster launch naturally!
          const ballisticVy = prevVy - GRAVITY * dt;
          const ballisticY = prevY + prevVy * dt - 0.5 * GRAVITY * dt * dt;
          const droopGap = ballisticY - targetGroundY;

          if (droopGap > SUSPENSION_DROOP) {
            this.grounded = false;
            this.airTime = 0.02;
            const popBoost = this.preload > 0.05 ? 2.5 + this.preload * 3.5 : 0;
            if (popBoost > 0) input.consumeJumpRelease();
            this.vy = Math.max(prevVy, groundVy * 0.95) + popBoost;
            this.preload = 0;
          } else {
            const unweighting = droopGap > 0;
            const droopFrac = unweighting ? droopGap / SUSPENSION_DROOP : 0;
            if (unweighting) {
              // Tyres still lightly touching via extended suspension — preserve upward ballistic momentum
              // across 120Hz ticks so smooth crests & rollers build cleanly into lift-off instead of gluing!
              this.y = ballisticY;
              this.vy = ballisticVy;
            } else {
              this.y = targetGroundY;
              this.vy = groundVy;
            }

            const squatPitch = this.weightTransfer * 0.068 + this.wheelSpin * 0.045;
            const slopePitch = Math.atan(surf.slopeTan) + squatPitch;
            const targetPitch = unweighting
              ? THREE.MathUtils.lerp(slopePitch, Math.atan2(this.vy, Math.max(4, this.speed)), droopFrac * 0.85)
              : slopePitch;
            this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 13.0);

            // Subtle plank vibration feedback when riding across rope suspension bridges or timber trestle decking
            const plankJitter =
              surf.onBridgeStyle === 'rope_suspension'
                ? Math.sin(this.s * 19.5) * 0.045
                : activeTrestle && !onTrestleRails
                  ? Math.sin(this.s * 17.5) * 0.042
                  : 0;
            // Each wheel follows the ruts, rollers & stones under it while the body lags behind: the gap is fork travel
            const onDirt = !surf.onBridgeStyle && !surf.isKicker && !surf.isDropLip;
            const bumpF = onDirt ? this.wheelBump(WHEEL_OFFSET, surf.halfWidth) : 0;
            const bumpR = onDirt ? this.wheelBump(-WHEEL_OFFSET, surf.halfWidth) : 0;
            const settle = 1 - Math.exp(-7 * dt);
            this.frontBodyH += (bumpF - this.frontBodyH) * settle;
            this.rearBodyH += (bumpR - this.rearBodyH) * settle;
            const workF = THREE.MathUtils.clamp((bumpF - this.frontBodyH) * BUMP_TO_TRAVEL, -0.3, 0.5);
            const workR = THREE.MathUtils.clamp((bumpR - this.rearBodyH) * BUMP_TO_TRAVEL, -0.3, 0.5);
            const targetRough =
              droopFrac > 0.35 ? 0 : Math.min(1, (Math.abs(workF) + Math.abs(workR)) * 1.6) * (1 - droopFrac);
            this.roughness += (targetRough - this.roughness) * Math.min(1, dt * 6);

            let frontTarget =
              0.12 +
              this.preload * 0.55 +
              Math.max(0, -this.weightTransfer) * 0.26 -
              Math.max(0, this.weightTransfer) * 0.08 +
              plankJitter +
              workF;
            let rearTarget =
              0.14 +
              this.preload * 0.55 +
              Math.max(0, this.weightTransfer) * 0.20 +
              this.wheelSpin * 0.08 -
              plankJitter +
              workR;
            if (droopFrac > 0) {
              frontTarget = THREE.MathUtils.lerp(frontTarget, -0.12, droopFrac);
              rearTarget = THREE.MathUtils.lerp(rearTarget, -0.12, droopFrac);
            }
            // Quick enough to show individual stones; landings still settle over a few tenths
            const response = Math.min(1, dt * 26);
            this.frontComp += (frontTarget - this.frontComp) * response;
            this.rearComp += (rearTarget - this.rearComp) * response;

            this.tricks.updateGrounded(dt);
          }
        }
      }
    }

    if (!this.grounded) {
      if (wasGrounded) {
        // Slipping off the side into the gorge or stumbling off a log is not a trick jump
        this.tricks.trickValue = this.section?.type === 'bowl' ? 2 : 1;
        this.tricks.beginAir(this.offCliff || this.suppressAirTrick ? 0 : this.predictAirTime(GRAVITY), input);
        this.suppressAirTrick = false;
      }
      this.airTime += dt;
      this.vy -= GRAVITY * dt;
      this.y += this.vy * dt;

      this.frontComp += (-0.12 - this.frontComp) * Math.min(1, dt * 8);
      this.rearComp += (-0.12 - this.rearComp) * Math.min(1, dt * 8);
      this.roughness *= Math.exp(-8 * dt);

      const lookAheadDist = Math.max(3, Math.min(10, this.speed * 0.14));
      const aheadSurf = this.path.getSurfaceInfoInto(
        this.path.advanceS(this.s, lookAheadDist / Math.max(0.45, ps.arcScale ?? 1.0)),
        this.d,
        undefined,
        this.branch,
        this.aheadSurface
      );
      // Tunnel/cave/gallery/hall/bore ceiling clearance so huge pops never clip straight through solid rock roofs
      // (Serpent Slot has an open sky slit down the center, so no ceiling clamp is applied there)
      const roof = this.path.roofAt(this.s, this.branch);
      if (roof && roof.style !== 'slot') {
        const ceilingH =
          roof.style === 'hall'
            ? 38.0
            : roof.style === 'cave'
              ? 11.4
              : roof.style === 'bore' || roof.style === 'bore_gallery'
                ? 6.4
                : 5.8;
        const ceilingY = ps.ledgeY + ceilingH;
        if (this.y > ceilingY) {
          this.y = ceilingY;
          if (this.vy > 0) this.vy = -this.vy * 0.25;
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

      const landSurf = this.path.getSurfaceInfoInto(this.s, this.d, this.y, this.branch, this.landSurface);
      if (landSurf.activeJump) this.inMultiJump = landSurf.activeJump;
      if (landSurf.isPit && this.y < landSurf.ledgeY - 0.9) {
        this.crashInto('washout', 'CAME UP SHORT!', 20, events);
        this.syncWorldTransform();
        return events;
      }
      // Strict multi-level jump / broken-bridge shortfall & solid-cliff impact detection!
      let jc: JumpCrossingDef | null = null;
      let casedStepUp = false;
      let hitSolidCliff = false;
      let cameUpShort = false;
      if (landSurf.isGapAir) {
        jc = landSurf.activeJump ?? null;
        this.gapFlight = true;
        this.gapFlightJump = jc;
        const floorFailY = jc
          ? Math.min(jc.yTakeoff, jc.yLand) - (jc.kind === 'step_up' ? 4.8 : 14.0)
          : landSurf.ledgeY - 12.5;
        casedStepUp =
          jc !== null && jc.kind === 'step_up' && this.s >= jc.sLand - 2.2 && this.y < jc.yLand - 1.5;
        if (this.sampleVisualTerrainSurface && !roof && this.airTime > 0.12 && !this.isRespawning) {
          const curPs = this.path.samplePathInto(this.s, this.branch, this.probeSample);
          const wx = curPs.trailPos.x + curPs.right2D.x * this.d;
          const wz = curPs.trailPos.z + curPs.right2D.z * this.d;
          const cliffHit = this.sampleVisualTerrainSurface(this.s, wx, this.y, wz, 80);
          if (cliffHit !== null && cliffHit.y > this.y + 1.6) {
            hitSolidCliff = true;
          }
        }
        cameUpShort = this.y < floorFailY || casedStepUp || hitSolidCliff;
      } else if (this.gapFlight) {
        // Past the gap: a bike well below the landing deck hit its face, it must not be lifted onto it.
        // 2.5 m, as a gap taken at exactly its minClearSpeed can arrive up to ~1.7 m under the deck.
        jc = this.gapFlightJump;
        this.gapFlight = false;
        this.gapFlightJump = null;
        cameUpShort = this.y < landSurf.groundY - (jc !== null && jc.kind === 'step_up' ? 1.5 : 2.5);
        casedStepUp = cameUpShort && jc !== null && jc.kind === 'step_up';
      }
      if (cameUpShort && !this.isRespawning) {
        const runUpS = jc
          ? this.path.advanceS(jc.sTakeoff, -(jc.kickerLength + 38))
          : this.path.advanceS(this.s, -44);
        this.pendingResumeSpeed = jc ? Math.max(20, jc.minClearSpeed - 1) : 22;
        this.inMultiJump = null;
        const failLabel = casedStepUp
          ? 'CASED THE STEP-UP!'
          : hitSolidCliff
            ? 'CLIFF IMPACT!'
            : 'CAME UP SHORT!';
        this.wipeOut(failLabel, hitSolidCliff ? 22 : 18, runUpS);
        events.fellOffCliff = true;
        this.syncWorldTransform();
        return events;
      }
      const fellLeft = !landSurf.isGapAir && landSurf.leftBound === 'drop' && this.d < landSurf.minLedgeD;
      const fellRight = !landSurf.isGapAir && landSurf.rightBound === 'drop' && this.d > landSurf.maxLedgeD;
      let effectiveGroundY = landSurf.groundY;
      let canLandHere = !landSurf.isGapAir && (landSurf.isOnLedge || (!fellLeft && !fellRight));

      // If airborne outside the analytic ledge, probe the exact 3D terrain triangle:
      // - Allow landing ONLY on a genuine gentle shoulder right beside the track (<=30°, <=1.6m wide, <=1.35m below ledge)
      // - On steeper cliff slopes or further out: keep tires flush on the rock (zero float!), tumble/slide downslope, and wipe out!
      if (!canLandHere && !landSurf.isGapAir) {
        const overEdge = fellRight ? this.d - landSurf.maxLedgeD : fellLeft ? landSurf.minLedgeD - this.d : 0;
        const sampled = this.queryRealMeshSurface(surf.onBridgeStyle);
        if (sampled !== null) {
          const { hit, rightX, rightZ } = sampled;
          effectiveGroundY = hit.y;
          if (isRideableShoulder(hit, landSurf.ledgeY, overEdge)) {
            canLandHere = true;
          } else if (this.y <= hit.y) {
            this.y = hit.y;
            this.vy = Math.min(0, this.vy * 0.25);
            this.offCliff = true;
            this.cliffSlideTime += dt;

            // Gravity slides the bike rapidly down the cliff face instead of skimming horizontally along it
            const dropSign = fellRight ? 1 : fellLeft ? -1 : 1;
            const crossDot = hit.nx * rightX + hit.nz * rightZ;
            const downhillDir = Math.abs(crossDot) > 0.15 ? crossDot : dropSign * 0.45;
            this.addRoadLateralVel(downhillDir * GRAVITY * 1.15 * dt);
            this.speed *= Math.exp(-3.2 * dt);
            const slopeRoll = Math.atan(-crossDot / Math.max(0.25, hit.ny));
            this.roll += (THREE.MathUtils.clamp(slopeRoll, -1.15, 1.15) - this.roll) * Math.min(1, dt * 14.0);
            this.frontComp += (0.55 - this.frontComp) * Math.min(1, dt * 14);
            this.rearComp += (0.55 - this.rearComp) * Math.min(1, dt * 14);

            if (
              !this.isRespawning &&
              (this.cliffSlideTime >= CLIFF_SLIDE_MAX_TIME ||
                this.y < landSurf.ledgeY - 3.6 ||
                overEdge > 2.6)
            ) {
              const isGentleBank = hit.ny >= SHOULDER_MIN_NORMAL_Y && landSurf.ledgeY - ps.riverY <= 12;
              this.tricks.breakCombo();
              this.tricks.pushCallout(isGentleBank ? 'OFF THE TRAIL!' : 'CLIFF PLUNGE!', 0, 'crash', false);
              this.onRiskLine = false;
              this.applyDamage(isGentleBank ? 16 : 28);
              this.triggerWipeoutRespawn(1.0);
              events.fellOffCliff = true;
              this.syncWorldTransform();
              return events;
            }
          }
        }
      }

      const slopeVy = vAlong * landSurf.slopeTan;
      if (!landSurf.isGapAir && this.y <= effectiveGroundY && this.vy < slopeVy + 4.0) {
        if (!canLandHere) {
          this.offCliff = true;
        } else {
          const impactSpeed = Math.max(0, slopeVy - this.vy);
          // Saturates near the 90th-percentile closing speed so a hop, a jump and a tier drop each land differently
          const impactIntensity = THREE.MathUtils.clamp((impactSpeed - 1.5) / 26.0, 0.12, 1.0);
          this.y = effectiveGroundY;
          this.grounded = true;
          this.offCliff = false;
          const landPitch = Math.atan(landSurf.slopeTan);
          const report = this.tricks.evaluateLanding(this.airTime, this.pitch, landPitch, impactIntensity);
          events.landed = report;

          // Reward clearing a multi-level chasm / tier-drop / step-up jump cleanly!
          if (this.inMultiJump && report.damage === 0 && this.s >= this.inMultiJump.sLand - 3.5) {
            const cleared = this.inMultiJump;
            this.inMultiJump = null;
            this.gapJumpsCleared++;
            const bonusLabel =
              cleared.kind === 'gorge_gap'
                ? 'CHASM TRANSFER!'
                : cleared.kind === 'tier_drop'
                  ? 'TIER DROP STOMPED!'
                  : 'STEP-UP CLEARED!';
            this.tricks.pushCallout(bonusLabel, 450, 'bonus', true);
            this.grantOverdrive(3.2, 3.2);
            events.clearedMultiJump = cleared;
          } else {
            this.inMultiJump = null;
          }

          // Matching a long flight to the downslope is a skill: reward a landing slope that soaks up a third of the fall
          if (report.grade === 'clean' && this.airTime > 0.9 && impactSpeed < 0.65 * -this.vy) {
            this.tricks.pushCallout('BUTTER LANDING!', 150, 'bonus', true);
            this.grantOverdrive(2.0, 1.5);
          }

          // Blend landing pitch/roll partially instead of hard-teleporting upright in one 8.3ms tick
          // Blend the wrapped error: after a flip this.pitch is landPitch + n*2PI.
          const pitchErr = this.pitch - landPitch;
          this.pitch = landPitch + Math.atan2(Math.sin(pitchErr), Math.cos(pitchErr)) * 0.28;
          this.roll *= 0.25;
          this.vy = slopeVy;
          this.frontComp = THREE.MathUtils.lerp(0.24, 0.85, impactIntensity);
          this.rearComp = THREE.MathUtils.lerp(0.28, 0.92, impactIntensity);
          this.airTime = 0;

          if (report.speedBonus > 0) {
            if (report.grade === 'clean' && report.speedBonus >= 2.0) {
              this.grantOverdrive(3.0, report.speedBonus);
            } else {
              this.speed = THREE.MathUtils.clamp(this.speed + report.speedBonus, minGroundSpeed, MAX_OVERDRIVE_SPEED);
            }
          } else if (report.speedBonus < 0) {
            this.overdriveTimer = 0;
            this.speed = THREE.MathUtils.clamp(this.speed + report.speedBonus, minGroundSpeed, MAX_SPEED);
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

    // Detect plunging off an open cliff or bridge edge into the gorge (exempt clean multi-level jump flight!)
    const overDropLeft = !surf.isGapAir && surf.leftBound === 'drop' && this.d < surf.minLedgeD - 0.15;
    const overDropRight = !surf.isGapAir && surf.rightBound === 'drop' && this.d > surf.maxLedgeD + 0.15;
    if (surf.isOnLedge && this.y >= surf.ledgeY - 1.2) {
      this.offCliff = false;
      this.cliffSlideTime = 0;
    }
    if (!surf.isGapAir && (overDropLeft || overDropRight || this.y < surf.ledgeY - 14.0)) {
      if (!this.grounded && !this.isRespawning && !this.offCliff) {
        this.offCliff = true;
      }
      const plungeDepth = overDropLeft || overDropRight ? 7.5 : 12.5;
      if (this.y < surf.ledgeY - plungeDepth && !this.isRespawning) {
        this.tricks.breakCombo();
        this.tricks.pushCallout('CLIFF PLUNGE!', 0, 'crash', false);
        this.onRiskLine = false;
        this.applyDamage(28);
        this.triggerWipeoutRespawn(1.05);
        events.fellOffCliff = true;
      }
    }

    // Boiling Basin timed thermal vents: direct hit during eruption rockets the bike skyward; edge blasts shove sideways
    if (this.branch === 'main' && this.path.layout.vents.length > 0 && !this.offCliff) {
      for (const vent of this.path.layout.vents) {
        const dsVent = this.s - vent.s;
        if (Math.abs(dsVent) > vent.radius + 1.4) continue;
        const st = evalVentState(vent, elapsedTime);
        if (st.erupt <= 0.32 || this.y > ps.ledgeY + 7.5) continue;
        const ddVent = this.d - vent.d;
        const dist = Math.hypot(dsVent, ddVent);
        if (dist <= vent.radius * 0.88 && (this.ventCooldowns.get(vent.id) ?? 0) <= this.cooldownClock) {
          this.ventCooldowns.set(vent.id, this.cooldownClock + 1.3);
          const launchedOffGround = this.grounded;
          this.grounded = false;
          this.offCliff = false;
          this.cliffSlideTime = 0;
          this.airTime = Math.max(this.airTime, 0.02);
          this.vy = Math.max(this.vy, 13.8 + st.erupt * 4.4);
          this.preload = 0;
          if (launchedOffGround) {
            // The take-off block above already ran this tick while the bike was still grounded, and next tick it
            // sees a bike that was airborne all along. Hand the flight to the trick system here, or auto-tricks get
            // no plan and held throttle/brake counts as a fresh flip input the instant the bike leaves the ground.
            this.tricks.trickValue = this.section?.type === 'bowl' ? 2 : 1;
            this.tricks.beginAir(this.predictAirTime(GRAVITY), input);
          }
          this.grantOverdrive(2.4, 2.5);
          this.tricks.pushCallout('THERMAL BOOST', 250, 'bonus', true);
          events.thermalBoost = true;
        } else if (dist <= vent.radius + 1.15 && this.grounded) {
          this.wetTyreTimer = Math.max(this.wetTyreTimer, 1.6);
          if (!guided) {
            this.addRoadLateralVel(Math.sign(ddVent || 1) * st.erupt * 9.5 * dt);
          }
        }
      }
    }

    // Latch onto 3D Stunt Structures (Death Loops & Corkscrews) when crossing their entry portal!
    if (this.branch === 'main' && !this.activeStunt && !this.offCliff && this.path.stunts.length > 0) {
      for (const st of this.path.stunts) {
        if (this.stuntCompletedIds.has(st.id)) continue;
        if (this.s >= st.sStart && this.s <= st.sStart + 6.5 && this.y <= st.anchorPos.y + 4.4) {
          if (!this.isTakingStuntBypass(st, this.d)) {
            // Sync current-tick world transform BEFORE latching so the entry residual is 100% C0-continuous
            this.syncWorldTransform();
            this.tricks.resetAirState();
            const proj = projectStuntEntry(st, this.worldPos);
            const maxD = Math.max(0.6, st.halfWidth - 0.55);

            this.activeStunt = st;
            this.stuntU = proj.u;
            this.stuntD = THREE.MathUtils.clamp(proj.d, -maxD, maxD);
            this.stuntEntryS = this.s;
            this.stuntDetached = false;
            this.stuntDetachTimer = 0;
            this.grounded = true;
            this.airTime = 0;
            this.slideVel = 0;
            this.slideYaw = 0;
            this.driftAngle = 0;
            this.wheelSpin = 0;
            this.rearLock = 0;
            this.steerRateCur = 0;
            this.headingOffset = 0;

            // Compute exact initial 3D position & orientation residuals to ease out smoothly over the entry apron
            const initFrame = evalStuntFrame(st, this.stuntU, this.stuntD);
            const initSteerLean = -this.steerVisual * 0.26;
            stuntFrameToQuaternion(initFrame, initSteerLean, this.stuntTmpTargetQuat);

            this.stuntEntryPosErr.subVectors(this.worldPos, initFrame.pos);
            this.stuntEntryQuatErr
              .copy(this.stuntTmpTargetQuat)
              .invert()
              .multiply(this.worldQuat)
              .normalize();
            if (this.stuntEntryQuatErr.w < 0) {
              this.stuntEntryQuatErr.set(
                -this.stuntEntryQuatErr.x,
                -this.stuntEntryQuatErr.y,
                -this.stuntEntryQuatErr.z,
                -this.stuntEntryQuatErr.w
              );
            }

            const posErrMag = this.stuntEntryPosErr.length();
            const baseDur = st.kind === 'death_loop' ? 0.38 : 0.44;
            const speedScale = THREE.MathUtils.clamp(28 / Math.max(14, this.speed), 0.72, 1.35);
            this.stuntEntryDuration = THREE.MathUtils.clamp(
              (baseDur + Math.min(0.18, posErrMag * 0.06)) * speedScale,
              0.28,
              0.62
            );
            this.stuntEntryTimer = this.stuntEntryDuration;
            this.activeStuntNormal.copy(initFrame.normal);
            return events;
          }
        }
      }
    }

    this.syncWorldTransform();
    return events;
  }

  /**
   * Simulates true 3D parametric Frenet-frame physics along a Death Loop or Canyon Corkscrew:
   * - Real tangential gravity + throttle drive + high-G suspension compression
   * - Real centrifugal normal-force check: stalling or braking inverted detaches tires into 3D freefall!
   * - Gimbal-free orthonormal basis -> Quaternion orientation (zero Euler ±90deg flip snaps)
   */
  /** Probes the exact rendered terrain triangle (height + surface normal), only used when off the analytic ledge. */
  /** The result is shared between calls: read it at once. */
  private queryRealMeshSurface(onBridgeStyle: SurfaceQuery['onBridgeStyle']): typeof this.meshProbe | null {
    if (!this.sampleVisualTerrainSurface || onBridgeStyle) return null;
    const curPs = this.path.samplePathInto(this.s, this.branch, this.probeSample);
    const wx = curPs.trailPos.x + curPs.right2D.x * this.d;
    const wz = curPs.trailPos.z + curPs.right2D.z * this.d;
    const hit = this.sampleVisualTerrainSurface(this.s, wx, Math.max(this.y, curPs.ledgeY), wz);
    if (!hit) return null;
    const out = this.meshProbe;
    out.hit = hit;
    out.rightX = curPs.right2D.x;
    out.rightZ = curPs.right2D.z;
    out.tangX = curPs.tangent2D.x;
    out.tangZ = curPs.tangent2D.z;
    return out;
  }

  private stepActiveStunt(dt: number, input: PlayerInput, events: PhysicsEvents): void {
    const st = this.activeStunt!;
    const GRAVITY = 23.5 * this.gravityScale;

    if (this.stuntDetached) {
      this.stuntDetachTimer += dt;
      this.stuntDetachVel.y -= GRAVITY * dt;
      this.stuntDetachPos.addScaledVector(this.stuntDetachVel, dt);
      this.worldPos.copy(this.stuntDetachPos);
      this.y = this.stuntDetachPos.y;
      // Tumble cleanly in freefall
      this.worldQuat.multiply(this.tumbleQuat.setFromAxisAngle(TUMBLE_AXIS, dt * 4.2)).normalize();
      this.forwardDir.set(0, 0, -1).applyQuaternion(this.worldQuat).normalize();
      this.grounded = false;
      this.airTime += dt;
      const stuntFloorY = Math.min(st.anchorPos.y, st.anchorPos.y + st.deltaY) - 2.0;
      if (!this.isRespawning && (this.stuntDetachTimer >= 0.62 || this.y <= stuntFloorY)) {
        const runUpS = this.path.isCircuit ? this.path.advanceS(st.sStart, -44) : Math.max(24, st.sStart - 44);
        this.pendingResumeSpeed = Math.max(25, st.minEntrySpeed + 2.5);
        this.activeStunt = null;
        this.stuntDetached = false;
        this.wipeOut(st.kind === 'death_loop' ? 'STALLED THE LOOP!' : 'SLIPPED THE CORKSCREW!', 20, runUpS);
        events.crashed = true;
      }
      return;
    }

    const frame = evalStuntFrame(st, this.stuntU, this.stuntD, this.stuntFrame);
    const minStuntAuto = this.autoThrottle || input.forceThrottle ? MIN_SPEED : 0;

    if (dt > 0) {
      // Tangential gravity pulls backward going up the vertical face and accelerates plunging down the back side!
      const gravAlongT = -GRAVITY * frame.tangent.y * 0.56;
      const drive = input.brake
        ? -18.5
        : input.throttle || this.autoThrottle || input.forceThrottle
          ? 24.5 * (1 - 0.32 * Math.min(1, (this.speed / MAX_OVERDRIVE_SPEED) ** 2))
          : -1.6;
      const drag = 0.008 * this.speed * this.speed;
      this.speed = THREE.MathUtils.clamp(
        this.speed + (drive + gravAlongT - drag) * dt,
        minStuntAuto,
        MAX_OVERDRIVE_SPEED + 2.0
      );

      // Bounded lateral steering across the stunt deck
      const steerCmd = input.steerAxis;
      this.steerVisual += (steerCmd - this.steerVisual) * Math.min(1, dt * 10);
      if (Math.abs(steerCmd) > 0.01) {
        this.stuntD += steerCmd * Math.min(8.5, this.speed * 0.32) * dt;
      } else {
        this.stuntD *= Math.exp(-1.8 * dt);
      }
      const maxD = Math.max(0.6, st.halfWidth - 0.55);
      this.stuntD = THREE.MathUtils.clamp(this.stuntD, -maxD, maxD);

      // Advance parametric arc coordinate u using exact local ds/du for zero entry/mid-stunt speed hitch
      this.stuntU += (Math.max(0, this.speed) * dt) / Math.max(10, frame.dsDu);
    }

    let entryW = 0;
    if (this.stuntEntryTimer > 0) {
      this.stuntEntryTimer = Math.max(0, this.stuntEntryTimer - dt);
      const p = 1 - this.stuntEntryTimer / Math.max(0.05, this.stuntEntryDuration);
      entryW = 1 - THREE.MathUtils.smootherstep(p, 0, 1);
    }

    const nextFrame = evalStuntFrame(st, Math.min(1, this.stuntU), this.stuntD, this.stuntNextFrame);
    this.activeStuntNormal.copy(nextFrame.normal);

    // Real centrifugal normal force per unit mass: N/m = v^2 * curvatureN + g * normal.y
    // - At the inverted apex (normal.y = -1), tires stay pinned iff v^2 / R >= g (v >= ~16.8 m/s for R=12m).
    // - On a near-vertical wall (normal.y < 0.35), stalling out below ~5 m/s also loses grip and drops off!
    const normalAccel = this.speed * this.speed * nextFrame.curvatureN + GRAVITY * nextFrame.normal.y;
    const minAttachNormal = st.kind === 'death_loop' ? -1.8 : -4.5;
    const stalledOnVerticalWall =
      nextFrame.normal.y < 0.35 && (normalAccel < minAttachNormal || (this.speed < 5.0 && nextFrame.tangent.y > 0.45));
    if (dt > 0 && (nextFrame.isInverted ? normalAccel < minAttachNormal : stalledOnVerticalWall) && !this.path.forgivingGaps) {
      this.stuntDetached = true;
      this.stuntDetachTimer = 0;
      this.stuntDetachPos.copy(nextFrame.pos);
      this.stuntDetachVel.copy(nextFrame.tangent).multiplyScalar(this.speed * 0.85);
      this.stuntDetachVel.y -= 1.8;
      this.grounded = false;
      this.tricks.breakCombo();
      return;
    }

    // High-G suspension compression & rumble feel on the loop ring!
    const gLoad = THREE.MathUtils.clamp(normalAccel / GRAVITY, 0.15, 3.8);
    const compTarget = THREE.MathUtils.clamp(0.14 + (gLoad - 1.0) * 0.24, 0.06, 0.84);
    this.frontComp += (compTarget - this.frontComp) * Math.min(1, dt * 16 + (dt === 0 ? 1 : 0));
    this.rearComp += (compTarget * 1.06 - this.rearComp) * Math.min(1, dt * 16 + (dt === 0 ? 1 : 0));
    this.roughness = THREE.MathUtils.clamp(0.18 + gLoad * 0.14, 0, 0.72);

    // Sync world transform directly from orthonormal Frenet basis + smooth C2 entry pull-in blend (zero gimbal lock!)
    this.worldPos.copy(nextFrame.pos);
    if (entryW > 1e-4) {
      this.worldPos.addScaledVector(this.stuntEntryPosErr, entryW);
    }
    const steerLean = -this.steerVisual * 0.26;
    stuntFrameToQuaternion(nextFrame, steerLean, this.worldQuat);
    if (entryW > 1e-4) {
      this.stuntTmpErrQuat.identity().slerp(this.stuntEntryQuatErr, entryW);
      this.worldQuat.multiply(this.stuntTmpErrQuat).normalize();
    }
    this.forwardDir.set(0, 0, -1).applyQuaternion(this.worldQuat).normalize();
    const mappedS = st.sStart + Math.min(1, this.stuntU) * (st.sEnd - st.sStart);
    this.s = Math.max(this.stuntEntryS, mappedS);
    this.d = this.stuntD;
    this.y = this.worldPos.y;
    this.grounded = true;
    this.airTime = 0;
    this.tricks.updateGrounded(dt);

    // Seamless exit handoff back to 2.5D canyon shelf at u >= 1.0!
    if (this.stuntU >= 1.0) {
      const exitFrame = evalStuntFrame(st, 1, this.stuntD);
      this.stuntCompletedIds.add(st.id);
      this.activeStunt = null;
      this.stuntDetached = false;
      this.stuntEntryTimer = 0;
      this.activeStuntNormal.set(0, 1, 0);

      const psEnd = this.path.samplePath(st.sEnd, this.branch);
      const dxEnd = exitFrame.pos.x - psEnd.trailPos.x;
      const dzEnd = exitFrame.pos.z - psEnd.trailPos.z;
      const alongEnd = dxEnd * psEnd.tangent2D.x + dzEnd * psEnd.tangent2D.z;
      const latEnd = dxEnd * psEnd.right2D.x + dzEnd * psEnd.right2D.z;
      const excessArc = Math.max(0, (this.stuntU - 1.0) * exitFrame.dsDu);
      this.s = st.sEnd + (alongEnd + excessArc) / Math.max(0.45, psEnd.arcScale ?? 1.0);

      const psExit = this.path.samplePath(this.s, this.branch);
      this.d = THREE.MathUtils.clamp(latEnd, -(psExit.halfWidth - 0.8), psExit.halfWidth - 0.8);
      const surfExit = this.path.getSurfaceInfo(this.s, this.d, exitFrame.pos.y, this.branch);
      this.y = surfExit.groundY;
      this.vy = this.speed * surfExit.slopeTan;

      const sinH = exitFrame.tangent.x * psExit.right2D.x + exitFrame.tangent.z * psExit.right2D.z;
      const cosH = exitFrame.tangent.x * psExit.tangent2D.x + exitFrame.tangent.z * psExit.tangent2D.z;
      this.headingOffset = THREE.MathUtils.clamp(Math.atan2(sinH, cosH), -0.45, 0.45);
      this.slideVel = 0;
      this.slideYaw = 0;
      this.driftAngle = 0;
      this.wheelSpin = 0;
      this.rearLock = 0;
      this.steerRateCur = 0;
      this.pitch = Math.asin(THREE.MathUtils.clamp(exitFrame.tangent.y, -0.95, 0.95));
      this.roll = -this.steerVisual * 0.26;
      this.grounded = true;
      this.grantOverdrive(3.6, 3.2);
      const pts = st.kind === 'death_loop' ? 600 : 500;
      this.tricks.bumpMultiplier(1);
      this.tricks.pushCallout(st.kind === 'death_loop' ? 'DEATH LOOP!' : 'CORKSCREW!', pts, 'bonus', true);
      events.clearedStunt = st;
      this.syncWorldTransform();
    }
  }

  private resetWallBounce(): void {
    this.wallBounceTimer = 0;
    this.wallBounceDuration = 0.28;
    this.wallBounceDir = 0;
    this.wallBounceTargetHeading = 0;
    this.wallSpeedScrub = 0;
    this.wallRollKick = 0;
  }

  /**
   * Resolves rock-wall or bridge-railing contact with eased heading deflection, cushioned rebound,
   * smooth speed scrub, and subtle chassis roll kick instead of an abrupt single-tick snap.
   */
  private resolveSidewallHit(
    pushDir: -1 | 1,
    isRailing: boolean,
    dt: number,
    minGroundSpeed: number,
    events: PhysicsEvents
  ): void {
    const cosH = Math.cos(this.headingOffset);
    const sinH = Math.sin(this.headingOffset);
    const lateralVel = this.speed * sinH + this.slideVel * cosH;
    const intoWallVel = -lateralVel * pushDir;
    const inwardAngle = -this.headingOffset * pushDir;
    const impact = THREE.MathUtils.clamp((Math.max(0, intoWallVel) - 0.5) / 8.5, 0, 1);

    const targetHeading = pushDir * (isRailing ? 0.055 + impact * 0.075 : 0.06 + impact * 0.11);

    // Smoothly rotate heading out of the wall across frames instead of teleporting yaw in one tick
    const headingDiff = targetHeading - this.headingOffset;
    if (headingDiff * pushDir > 0) {
      const turnRate = (isRailing ? 10.0 : 9.2) + Math.min(9.5, Math.max(0, inwardAngle) * 10.5);
      this.headingOffset += headingDiff * (1 - Math.exp(-turnRate * dt));
    }
    if (this.steerRateCur * pushDir < 0) {
      this.steerRateCur *= Math.exp(-16.0 * dt);
    }

    // Cushion inward lateral slide and apply a gentle outward rebound velocity
    const slideRoad = this.slideVel * cosH;
    const invCosH = 1 / Math.max(0.5, cosH);
    if (slideRoad * pushDir < 0) {
      const reboundSlide = pushDir * Math.min(isRailing ? 2.6 : 3.6, 0.7 + impact * (isRailing ? 1.6 : 2.3));
      this.slideVel += (reboundSlide * invCosH - this.slideVel) * (1 - Math.exp(-18.0 * dt));
    } else if (intoWallVel > 0.6) {
      const minOutSlide = 0.55 + impact * (isRailing ? 1.3 : 1.9);
      if (slideRoad * pushDir < minOutSlide) {
        this.slideVel += (pushDir * minOutSlide * invCosH - this.slideVel) * (1 - Math.exp(-14.0 * dt));
      }
    }

    // Continuous frame-rate-independent wall friction while rubbing against the barrier
    const rubDrag = (isRailing ? 0.35 : 0.85) * (0.4 + 0.6 * impact);
    this.speed = Math.max(minGroundSpeed, this.speed * Math.exp(-rubDrag * dt));

    // Queue smooth impact speed scrub & damage/scrape feedback once per impact
    const isHardHit = inwardAngle > 0.14 || intoWallVel > SCRAPE_SPEED;
    if (isHardHit && this.wallScrapeCooldown <= 0) {
      this.wallScrapeCooldown = 0.55;
      const scrubFrac = isRailing ? 0.03 + impact * 0.05 : 0.06 + impact * 0.11;
      this.wallSpeedScrub = Math.max(this.wallSpeedScrub, this.speed * scrubFrac);
      if (!isRailing) {
        this.applyDamage(5);
        events.scrapedWall = true;
      }
    }

    // Arm/refresh the post-hit easing envelope so heading & roll continue gliding smoothly off the wall after contact
    if (intoWallVel > 0.25 || inwardAngle > 0.03) {
      const dur = (isRailing ? 0.22 : 0.26) + impact * 0.16;
      const switchingSide = this.wallBounceDir !== pushDir;
      if (switchingSide || dur > this.wallBounceTimer) {
        this.wallBounceDuration = switchingSide ? dur : Math.max(dur, this.wallBounceDuration * 0.85);
        this.wallBounceTimer = dur;
        this.wallBounceDir = pushDir;
      }
      if (switchingSide || Math.abs(targetHeading) > Math.abs(this.wallBounceTargetHeading)) {
        this.wallBounceTargetHeading = targetHeading;
      }
      const rollImpulse = -pushDir * (0.07 + impact * (isRailing ? 0.13 : 0.19));
      if (
        Math.abs(rollImpulse) > Math.abs(this.wallRollKick) ||
        Math.sign(rollImpulse) !== Math.sign(this.wallRollKick)
      ) {
        this.wallRollKick += (rollImpulse - this.wallRollKick) * (1 - Math.exp(-16.0 * dt));
      }
    }
  }

  /** Applies traction-limited lateral tyre grip, banking forces & slip-angle drift damping. */
  private updateSlide(
    dt: number,
    steerCmd: number,
    throttling: boolean,
    braking: boolean,
    rut: number,
    guided: boolean,
    bridgeNear: boolean
  ): void {
    // Banked ground pulls the bike back down toward the trail
    this.leanSlope = this.branch === 'main' ? this.path.crossSlope(this.s, this.d) : 0;
    const localWet = this.localWetness;
    const cover = this.path.tunnelCover(this.s, this.branch);

    if (guided) {
      // Guided / Auto Steering: hooks up cleanly while keeping a touch of expressive rear brake-slide feel
      const hookUp = (3.4 + Math.abs(this.slideVel) * 2.8) * this.grip.on(this.surface, localWet, cover) * dt;
      this.slideVel -= Math.sign(this.slideVel) * Math.min(Math.abs(this.slideVel), hookUp);
      const brakeSlide = braking && this.speed > 10 ? steerCmd * 0.24 : 0;
      const targetYaw = THREE.MathUtils.clamp(brakeSlide - this.slideVel * 0.055, -0.38, 0.38);
      this.slideYaw += (targetYaw - this.slideYaw) * Math.min(1, dt * 7);
      this.driftAngle = this.slideYaw;
      this.latAccelVisual *= Math.exp(-8 * dt);
      return;
    }

    // Manual Steering: external sideways forces (wind/flood shove & banked trail slope) in bike-local frame
    const cosH = Math.cos(this.headingOffset);
    this.slideVel += (this.shove - this.leanSlope * 9.0) * cosH * dt;

    // Traction circle: lateral cornering grip depends on surface, rut berm, AND whether you lifted off throttle!
    const curSlip = this.speed > 2.5 ? Math.abs(Math.atan2(this.slideVel, this.speed)) : 0;
    const steerIn = Math.min(1, Math.max(Math.abs(steerCmd), curSlip * 1.8));
    let availLatGrip = this.grip.cornering(this.surface, steerIn, braking, rut, localWet, cover);
    if (throttling && !braking) {
      // Staying pinned on gas shares the tyre's friction circle with drive & wheelspin -> drifts wider!
      availLatGrip *= Math.max(0.76, 0.90 - this.wheelSpin * 0.14);
    } else if (!braking) {
      // Lifting off throttle frees 100% of the traction circle + front weight bite -> carves much tighter!
      availLatGrip *= 1.12;
    } else {
      // Trail-braking / brake-slide: strong front bite while the rear steps out smoothly
      availLatGrip *= 1.02;
    }
    if (bridgeNear) availLatGrip *= 1.32;

    // Progressive slip-angle tyre curve: crisp at small slip (snappy obstacle dodges),
    // then gently plateaus past peak slip so drifts hold smoothly without washing out too easily!
    const absLat = Math.abs(this.slideVel);
    const slipTan = absLat / Math.max(4.0, this.speed);
    const lowSlipRamp = Math.min(1, absLat / 0.55);
    const peakDropoff = slipTan > 0.26 ? Math.max(0.92, 1 - (slipTan - 0.26) * 0.20) : 1.0;
    const lowSpeedFloor = this.speed < 5 ? (1 - this.speed / 5) * 10.0 : 0;
    const latForce = (availLatGrip * peakDropoff + lowSpeedFloor) * lowSlipRamp;
    const prevSign = Math.sign(this.slideVel);
    const latApplied = Math.min(absLat, latForce * dt);
    this.slideVel -= prevSign * latApplied;
    this.slideVel = THREE.MathUtils.clamp(this.slideVel, -14, 14);

    // Track smoothed lateral tyre acceleration (+ turning right) so bike stays leaned through drifts
    const signedLatAccel = -prevSign * (dt > 1e-5 ? latApplied / dt : 0);
    this.latAccelVisual += (signedLatAccel - this.latAccelVisual) * (1 - Math.exp(-10 * dt));

    // True physical slip angle (+ = nose right, tail kicked left)
    const rawDrift = this.speed > 2.0 ? -Math.atan2(this.slideVel, this.speed) : 0;
    this.driftAngle += (THREE.MathUtils.clamp(rawDrift, -0.52, 0.52) - this.driftAngle) * Math.min(1, dt * 16);

    // Subtle extra tail-whip visual angle on rear brake lock & power-oversteer (headingOffset already holds main drift!)
    const extraWhip =
      (braking && this.speed > 9 ? steerCmd * 0.06 * this.rearLock : 0) +
      (throttling && this.wheelSpin > 0.22 ? Math.sign(this.driftAngle || steerCmd) * this.wheelSpin * 0.045 : 0);
    this.slideYaw += (THREE.MathUtils.clamp(extraWhip, -0.11, 0.11) - this.slideYaw) * Math.min(1, dt * 10);
  }

  /** 0..1 how much the tyres are sliding or spinning, for dust, skid marks & sound. */
  get sliding(): number {
    if (!this.grounded) return 0;
    const spinBoost = this.shotSpinTimer > 0 ? 0.92 : 0;
    return Math.min(
      1,
      Math.max(
        spinBoost,
        Math.abs(this.driftAngle) * 1.95 +
          Math.abs(this.slideYaw) * 1.6 +
          Math.abs(this.slideVel) * 0.085 +
          this.wheelSpin * 0.45 +
          this.rearLock * 0.55
      )
    );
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
    if (this.branch !== 'main') return false;
    for (const h of this.path.layout.hazards) {
      if ((h.minLap ?? 1) > this.lap) continue;
      if (h.breachId !== undefined && this.path.breachedBarricades.has(h.breachId)) continue;
      const along = this.path.wrapDelta(h.s, this.s);
      if (along > -4 - h.length / 2 && along < ahead + h.length / 2) return true;
    }
    return false;
  }

  /** Turn rate (rad/s) a full steering command gives at this speed, before grip & weight transfer shape it. */
  private baseTurnRate(): number {
    return THREE.MathUtils.mapLinear(THREE.MathUtils.clamp(this.speed, 6, MAX_SPEED), 6, MAX_SPEED, 2.25, 1.36);
  }

  /**
   * Line hold (touch): `axis` asks for a heading relative to the trail, 0 being parallel to it. Returns the
   * turn rate (rad/s) that gets there while following the trail's own bend.
   */
  private lineHoldRate(axis: number): number {
    const speedFrac = THREE.MathUtils.clamp((this.speed - 6) / (MAX_SPEED - 6), 0, 1);
    const maxHeading = LINE_HOLD_MAX_SLOW + (LINE_HOLD_MAX_FAST - LINE_HOLD_MAX_SLOW) * speedFrac;
    const error = axis * maxHeading - this.headingOffset;
    return error * LINE_HOLD_GAIN - this.roadYawRate * LINE_HOLD_BEND_FOLLOW;
  }

  /**
   * The steering command that line hold needs on the ground, capped at what full lock can do: a thumb at
   * rest follows the trail, and a tight bend taken too fast still runs wide.
   */
  private lineHoldSteer(axis: number): number {
    const fullLockRate = this.baseTurnRate() * THREE.MathUtils.clamp(this.speed / 2.8, 0.2, 1);
    return THREE.MathUtils.clamp(this.lineHoldRate(axis) / fullLockRate, -1, 1);
  }

  /** Heading that follows the safe line: its own direction, plus a correction for being off it. */
  private headingToSafeLine(): number {
    if (this.branch !== 'main') return THREE.MathUtils.clamp(-this.d * 0.24, -0.34, 0.34);
    const arc = this.path.arcScaleAt(this.s, 'main');
    const ahead = this.s + (this.speed * 0.12) / arc;
    const slope = (this.path.safeLine(ahead + 3, this.lap) - this.path.safeLine(ahead - 3, this.lap)) / (6 * arc);
    const error = this.path.safeLine(this.s, this.lap) - this.d;
    return THREE.MathUtils.clamp(Math.atan(slope) + error * 0.22, -0.4, 0.4);
  }

  /** Boulders, logs & gaps on the main line. Returns true when the bike went down. */
  private meetHazards(prevS: number, surf: SurfaceQuery, events: PhysicsEvents): boolean {
    const height = this.y - surf.ledgeY;
    for (const h of this.path.layout.hazards) {
      if ((h.minLap ?? 1) > this.lap) continue;
      const along = -this.path.wrapDelta(h.s, this.s);
      if (Math.abs(along) > h.length / 2 + 3) continue;
      const side = this.d - h.d;
      const overlap = h.halfSpan + BIKE_HALF_WIDTH - Math.abs(side);
      if (h.kind === 'washout') {
        if (this.passedS(prevS, h.s + h.length / 2) && !this.grounded && overlap > 0.6) {
          this.tricks.pushCallout('GAP CLEARED', 250, 'bonus', true);
          this.grantOverdrive(2.5, 2.5);
        } else if (this.passedS(prevS, h.s + h.length / 2) && h.length > WALL_RIDE_LENGTH && this.grounded) {
          this.tricks.pushCallout('WALL RIDE', 300, 'bonus', true);
          this.grantOverdrive(2.8, 3.0);
        }
        continue;
      }
      if (h.kind === 'spine') {
        if (this.meetSpine(h, along, side, overlap, height, prevS, events)) return true;
        continue;
      }
      if (h.kind === 'barricade') {
        if (h.breachId !== undefined && this.path.breachedBarricades.has(h.breachId)) continue;
        if (this.hazardGrace > 0) continue;
        if (height < h.height * 0.9 && Math.abs(along) <= h.length * 0.5 + 0.5 && overlap > 0) {
          if (overlap > 0.55) {
            this.crashInto('barricade', 'BARRICADE!', 16, events);
            return true;
          }
          this.hazardGrace = HAZARD_GRACE;
          this.applyDamage(5);
          this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * 0.72);
          this.d += Math.sign(side || 1) * overlap;
          this.clampGlanceD(surf);
          this.headingOffset = Math.sign(side || 1) * 0.1;
          this.slideVel = 0;
          events.hitHazard = { kind: 'barricade', crashed: false };
        }
        continue;
      }
      if (h.kind === 'pillar') {
        if (this.hazardGrace > 0) continue;
        if (Math.abs(along) <= h.length * 0.5 + 0.45 && overlap > 0) {
          if (overlap > 0.48) {
            this.crashInto('pillar', 'STONE PILLAR!', 18, events);
            return true;
          }
          this.hazardGrace = HAZARD_GRACE;
          this.applyDamage(6);
          this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * 0.72);
          this.d += Math.sign(side || 1) * overlap;
          this.clampGlanceD(surf);
          this.headingOffset = Math.sign(side || 1) * 0.1;
          this.slideVel = 0;
          events.hitHazard = { kind: 'pillar', crashed: false };
        } else if (this.passedS(prevS, h.s) && overlap > -0.75 && this.speed > 18) {
          this.tricks.pushCallout('CLOSE CALL', 75, 'bonus', true);
        }
        continue;
      }
      if (this.hazardGrace > 0) continue;

      if (h.kind === 'log') {
        if (!this.passedS(prevS, h.s) || overlap <= 0) continue;
        if (height >= h.height) {
          if (!this.grounded) this.tricks.pushCallout('LOG HOP', 100, 'bonus', true);
          continue;
        }
        // The front wheel kicks up and over: costly, but you stay on
        this.hazardGrace = HAZARD_GRACE;
        this.applyDamage(8);
        this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * 0.55);
        this.vy = this.speed * surf.slopeTan + 4.2;
        this.y = Math.max(this.y, surf.ledgeY + h.height);
        this.grounded = false;
        this.suppressAirTrick = true;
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
        this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * 0.74);
        this.d += Math.sign(side || 1) * overlap;
        this.clampGlanceD(surf);
        this.headingOffset = Math.sign(side || 1) * 0.1;
        this.slideVel = 0;
        events.hitHazard = { kind: 'boulder', crashed: false };
      } else if (this.passedS(prevS, h.s) && overlap > -0.7 && this.speed > 17) {
        this.tricks.pushCallout('CLOSE CALL', 75, 'bonus', true);
      }
    }
    return false;
  }

  /** True when this step carried the bike across `at`. */
  private passedS(prevS: number, at: number): boolean {
    return this.path.wrapDelta(prevS, at) < 0 && this.path.wrapDelta(this.s, at) >= 0;
  }

  /** Keeps a bike glancing off a hazard on the rideable ledge. */
  private clampGlanceD(surf: SurfaceQuery): void {
    const minD = surf.minLedgeD + (surf.leftBound === 'wall' ? WALL_CLEARANCE : 0.65);
    const maxD = surf.maxLedgeD - (surf.rightBound === 'wall' ? WALL_CLEARANCE : 0.65);
    if (minD < maxD) this.d = THREE.MathUtils.clamp(this.d, minD, maxD);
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
      this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * 0.85);
      events.hitHazard = { kind: 'spine', crashed: false };
    }
    return false;
  }

  /** Hit by something that doesn't put the bike down: hurts, slows and throws it sideways. */
  knock(damage: number, sideways: number, keepSpeed: number): void {
    if (this.isRespawning || this.finished) return;
    this.applyDamage(damage);
    this.speed = Math.max(this.autoThrottle ? MIN_SPEED : 0, this.speed * keepSpeed);
    if (!this.assist) this.addRoadLateralVel(sideways);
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
    this.lapCrashes++;
    this.inMultiJump = null;
    this.gapFlight = false;
    this.gapFlightJump = null;
  }

  private respawnOnLedge(): void {
    this.isRespawning = false;
    this.offCliff = false;
    this.cliffSlideTime = 0;
    this.activeStunt = null;
    this.stuntDetached = false;
    this.stuntEntryTimer = 0;
    this.stuntEntryPosErr.set(0, 0, 0);
    this.stuntEntryQuatErr.identity();
    this.activeStuntNormal.set(0, 1, 0);
    let resumeSpeed = this.pendingResumeSpeed ?? 15;
    this.pendingResumeSpeed = null;
    const crashS = this.s;
    if (this.pendingResumeS !== null) {
      this.s = this.path.isCircuit ? this.path.wrapS(this.pendingResumeS) : Math.max(16, this.pendingResumeS);
      this.pendingResumeS = null;
    } else {
      this.s = this.path.isCircuit
        ? this.path.advanceS(this.s, -RESPAWN_BACKUP)
        : Math.max(16, this.s - RESPAWN_BACKUP);
    }
    // Never respawn inside a multi-level gap crossing or 3D stunt: back up cleanly to the run-up!
    for (const st of this.path.stunts) {
      if (st.branch === this.branch && this.s >= st.sStart - 8 && this.s <= st.sEnd + 4) {
        this.s = this.path.isCircuit ? this.path.advanceS(st.sStart, -44) : Math.max(16, st.sStart - 44);
        this.stuntCompletedIds.delete(st.id);
      }
    }
    for (const jc of this.path.jumpCrossings) {
      if (jc.branch === this.branch && this.s >= jc.sTakeoff - jc.kickerLength - 4 && this.s <= jc.sLand + 3) {
        this.s = this.path.advanceS(jc.sTakeoff, -(jc.kickerLength + 38));
      }
    }
    for (const dr of this.path.drops) {
      if (dr.branch === this.branch && this.s >= dr.sLipStart - 3 && this.s <= dr.sLipEnd + 5) {
        this.s = this.path.isCircuit ? this.path.advanceS(dr.sLipStart, -16) : Math.max(16, dr.sLipStart - 16);
      }
    }
    // A broken bridge's gap is open air: strict gaps back up to a run-up, forgiving ones restart on the catwalk
    let onCatwalk = false;
    for (const br of this.path.bridges) {
      if ((br.branch ?? 'main') !== this.branch || !this.path.collapsedBridgeIds.has(br.id)) continue;
      const gap = this.path.getCollapsedBridgeGap(br);
      const into = this.path.wrapDelta(this.s, gap.sRampStart);
      if (into < -4 || into > gap.sGapEnd - gap.sRampStart + 3) continue;
      if (this.path.forgivingGaps) {
        onCatwalk = true;
      } else {
        this.s = this.path.isCircuit ? this.path.advanceS(gap.sRampStart, -38) : Math.max(16, gap.sRampStart - 38);
        resumeSpeed = Math.max(resumeSpeed, 22);
      }
    }
    if (this.branch === 'main') {
      // Back far enough to see what's coming: a run-up for gaps, a bike length or two for the rest
      for (const h of [...this.path.layout.hazards].sort((a, b) => b.s - a.s)) {
        if ((h.minLap ?? 1) > this.lap) continue;
        // The safe line already runs beside a spine; breached barricades are cleared
        if (h.kind === 'spine') continue;
        if (h.kind === 'barricade' && h.breachId !== undefined && this.path.breachedBarricades.has(h.breachId)) continue;
        const runUp = h.kind === 'washout' ? h.length / 2 + 30 : 11;
        if (this.s > h.s - runUp && this.s < h.s + h.length / 2 + 3) {
          this.s = this.path.isCircuit ? this.path.advanceS(h.s, -runUp) : Math.max(16, h.s - runUp);
        }
      }
    }
    // A deck that fell during the run cannot be crossed any more: carry on from its far end. That holds for a rider
    // who went down on it too, whose run-up restart would otherwise put them back in front of the hole for good.
    for (const br of this.path.bridges) {
      if ((br.branch ?? 'main') !== this.branch || !this.path.brokenDeckIds.has(br.id)) continue;
      const onDeck = (s: number): boolean => s >= br.sStart - 4 && s <= br.sEnd + 3;
      if (onDeck(this.s) || onDeck(crashS)) this.s = br.sEnd + 10;
    }
    const ps = this.path.samplePath(this.s, this.branch);
    this.d = this.branch === 'main' && !onCatwalk ? this.respawnLaneD() : 0;
    this.slideVel = 0;
    this.slideYaw = 0;
    this.wheelSpin = 0;
    this.rearLock = 0;
    this.driftAngle = 0;
    this.steerRateCur = 0;
    this.roadYawRate = 0;
    this.weightTransfer = 0;
    this.latAccelVisual = 0;
    this.resetWallBounce();
    this.resetShotSpinout();
    this.y = ps.ledgeY;
    this.vy = ps.slopeTan * resumeSpeed;
    this.speed = resumeSpeed;
    this.headingOffset = 0;
    this.pitch = Math.atan(ps.slopeTan);
    this.roll = 0;
    this.grounded = true;
    this.airTime = 0;
    this.preload = 0;
    this.tricks.resetAirState();
  }

  /**
   * Where across the trail to restart: the safe line beside the next hazard rather than here, because a few
   * metres back the line has not moved over yet and would aim the bike straight at what just put it down.
   */
  private respawnLaneD(): number {
    let next: HazardDef | null = null;
    let nextAhead = RESPAWN_LANE_LOOKAHEAD;
    for (const h of this.path.layout.hazards) {
      if ((h.minLap ?? 1) > this.lap) continue;
      if (h.kind === 'barricade' && h.breachId !== undefined && this.path.breachedBarricades.has(h.breachId)) continue;
      const ahead = this.path.wrapDelta(h.s - h.length / 2, this.s);
      // Already beside one (spines are not backed out of): the line here is the clear one
      if (ahead < 0 && ahead > -h.length - 1) return this.path.safeLine(this.s, this.lap);
      if (ahead >= 0 && ahead < nextAhead) {
        next = h;
        nextAhead = ahead;
      }
    }
    if (!next) return this.path.safeLine(this.s, this.lap);
    const at = next.kind === 'spine' ? next.s - next.length / 2 + 2 : next.s;
    const surf = this.path.getSurfaceInfo(this.s, 0, undefined, 'main');
    const minD = surf.minLedgeD + (surf.leftBound === 'wall' ? WALL_CLEARANCE : 0.65);
    const maxD = surf.maxLedgeD - (surf.rightBound === 'wall' ? WALL_CLEARANCE : 0.65);
    return THREE.MathUtils.clamp(this.path.safeLine(at, this.lap), minD, Math.max(minD, maxD));
  }

  syncWorldTransform(): void {
    if (this.activeStunt) return;
    const ps = this.path.samplePathInto(this.s, this.branch, this.syncSample);
    this.worldPos.set(
      ps.trailPos.x + ps.right2D.x * this.d,
      this.y,
      ps.trailPos.z + ps.right2D.z * this.d
    );

    const baseYaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
    const totalYaw =
      baseYaw - this.headingOffset - this.slideYaw + this.tricks.spinYaw + this.tricks.whipYaw + this.shotSpinYaw;
    const totalRoll = this.roll + this.tricks.airRoll + this.shotSpinRoll;

    this.euler.set(this.pitch, totalYaw, totalRoll, 'YXZ');
    this.worldQuat.setFromEuler(this.euler);

    this.forwardDir.set(0, 0, -1).applyQuaternion(this.worldQuat).normalize();
  }

  /**
   * Resolves physical 2-circle bike-to-bike collision in world space and projects positional separation
   * and bump impulses cleanly back onto each rider's canyon spline coordinates without pushing into rock walls.
   */
  static resolveBikeCollision(
    a: BikePhysics,
    b: BikePhysics,
    out: BikeCollisionReport
  ): boolean {
    out.collided = false;
    out.impact = 0;
    if (a.isRespawning || b.isRespawning || a.finished || b.finished || a.activeStunt || b.activeStunt) return false;
    if (Math.abs(a.y - b.y) > 1.75) return false;

    // 2-circle bike hull (front + rear hubs along horizontal forward vector) for accurate side-by-side & nose-to-tail hits
    const ax = a.worldPos.x;
    const az = a.worldPos.z;
    const bx = b.worldPos.x;
    const bz = b.worldPos.z;
    const roughDx = bx - ax;
    const roughDz = bz - az;
    if (roughDx * roughDx + roughDz * roughDz > 7.5) return false;

    const aFx = a.forwardDir.x;
    const aFz = a.forwardDir.z;
    const aFLen = Math.hypot(aFx, aFz) || 1;
    const aUx = aFx / aFLen;
    const aUz = aFz / aFLen;

    const bFx = b.forwardDir.x;
    const bFz = b.forwardDir.z;
    const bFLen = Math.hypot(bFx, bFz) || 1;
    const bUx = bFx / bFLen;
    const bUz = bFz / bFLen;

    const hubOff = 0.56;
    const rad = 0.55;
    const minDist = rad * 2;
    let maxPen = 0;
    let bestNx = 1;
    let bestNz = 0;
    let bestMidX = (ax + bx) * 0.5;
    let bestMidZ = (az + bz) * 0.5;

    for (const sa of [-hubOff, hubOff]) {
      const cax = ax + aUx * sa;
      const caz = az + aUz * sa;
      for (const sb of [-hubOff, hubOff]) {
        const cbx = bx + bUx * sb;
        const cbz = bz + bUz * sb;
        const dx = cbx - cax;
        const dz = cbz - caz;
        const distSq = dx * dx + dz * dz;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          const pen = minDist - dist;
          if (pen > maxPen) {
            maxPen = pen;
            if (dist > 1e-4) {
              bestNx = dx / dist;
              bestNz = dz / dist;
            } else {
              bestNx = -aUz;
              bestNz = aUx;
            }
            bestMidX = (cax + cbx) * 0.5;
            bestMidZ = (caz + cbz) * 0.5;
          }
        }
      }
    }

    if (maxPen <= 0.002) return false;

    const psA = a.path.samplePath(a.s, a.branch);
    const psB = b.path.samplePath(b.s, b.branch);
    const surfA = a.path.getSurfaceInfo(a.s, a.d, a.y, a.branch);
    const surfB = b.path.getSurfaceInfo(b.s, b.d, b.y, b.branch);

    // Push each bike apart along world collision normal, clamped cleanly inside walls/railings
    const clampD = (rider: BikePhysics, surf: SurfaceQuery, nextD: number): number => {
      let d = nextD;
      if (surf.leftBound === 'wall') {
        d = Math.max(d, surf.minLedgeD + surf.leftWallMargin);
      } else if (surf.leftBound === 'railing' && rider.y < surf.ledgeY + 6.0) {
        d = Math.max(d, -surf.halfWidth + 0.42);
      }
      if (surf.rightBound === 'wall') {
        d = Math.min(d, surf.maxLedgeD - surf.rightWallMargin);
      } else if (surf.rightBound === 'railing' && rider.y < surf.ledgeY + 6.0) {
        d = Math.min(d, surf.halfWidth - 0.42);
      }
      return d;
    };

    const push = maxPen * 0.54;
    // Project -push * n onto A's (tangent2D, right2D)
    const dsA = (-bestNx * psA.tangent2D.x - bestNz * psA.tangent2D.z) * push;
    const ddA = (-bestNx * psA.right2D.x - bestNz * psA.right2D.z) * push;
    const dsB = (bestNx * psB.tangent2D.x + bestNz * psB.tangent2D.z) * push;
    const ddB = (bestNx * psB.right2D.x + bestNz * psB.right2D.z) * push;

    const arcA = Math.max(0.45, psA.arcScale ?? 1.0);
    const arcB = Math.max(0.45, psB.arcScale ?? 1.0);
    a.s = a.path.isCircuit
      ? a.path.wrapS(a.s + dsA / arcA)
      : THREE.MathUtils.clamp(a.s + dsA / arcA, 16, a.path.totalLength - 43);
    b.s = b.path.isCircuit
      ? b.path.wrapS(b.s + dsB / arcB)
      : THREE.MathUtils.clamp(b.s + dsB / arcB, 16, b.path.totalLength - 43);
    a.d = clampD(a, surfA, a.d + ddA);
    b.d = clampD(b, surfB, b.d + ddB);

    // Compute world horizontal velocities & elastic rub/bump impulse along collision normal
    const cosA = Math.cos(a.headingOffset);
    const sinA = Math.sin(a.headingOffset);
    const cosB = Math.cos(b.headingOffset);
    const sinB = Math.sin(b.headingOffset);
    const vAx =
      psA.tangent2D.x * (a.speed * cosA - a.slideVel * sinA) +
      psA.right2D.x * (a.speed * sinA + a.slideVel * cosA);
    const vAz =
      psA.tangent2D.z * (a.speed * cosA - a.slideVel * sinA) +
      psA.right2D.z * (a.speed * sinA + a.slideVel * cosA);
    const vBx =
      psB.tangent2D.x * (b.speed * cosB - b.slideVel * sinB) +
      psB.right2D.x * (b.speed * sinB + b.slideVel * cosB);
    const vBz =
      psB.tangent2D.z * (b.speed * cosB - b.slideVel * sinB) +
      psB.right2D.z * (b.speed * sinB + b.slideVel * cosB);

    const vRelN = (vBx - vAx) * bestNx + (vBz - vAz) * bestNz;
    const closingSpeed = Math.max(0, -vRelN);
    const impulse = Math.min(8.5, 1.35 + closingSpeed * 0.72);

    // Lateral slide + heading deflection + chassis roll kick
    const latA = -bestNx * psA.right2D.x - bestNz * psA.right2D.z;
    const latB = bestNx * psB.right2D.x + bestNz * psB.right2D.z;
    a.addRoadLateralVel(latA * impulse * 0.72);
    b.addRoadLateralVel(latB * impulse * 0.72);

    const yawKick = THREE.MathUtils.clamp(impulse * 0.022, 0.02, 0.14);
    a.headingOffset = THREE.MathUtils.clamp(a.headingOffset + Math.sign(latA || -1) * yawKick, -1.18, 1.18);
    b.headingOffset = THREE.MathUtils.clamp(b.headingOffset + Math.sign(latB || 1) * yawKick, -1.18, 1.18);

    const rollKick = THREE.MathUtils.clamp(impulse * 0.045, 0.06, 0.28);
    a.wallRollKick = -Math.sign(latA || -1) * rollKick;
    b.wallRollKick = -Math.sign(latB || 1) * rollKick;

    // Longitudinal speed transfer (rear-ender slows slightly, leading bike gets a nudge!)
    const longA = -bestNx * psA.tangent2D.x - bestNz * psA.tangent2D.z;
    const longB = bestNx * psB.tangent2D.x + bestNz * psB.tangent2D.z;
    if (closingSpeed > 0.4) {
      const speedTransfer = Math.min(4.5, closingSpeed * 0.35);
      a.speed = THREE.MathUtils.clamp(a.speed + longA * speedTransfer, 0, MAX_OVERDRIVE_SPEED);
      b.speed = THREE.MathUtils.clamp(b.speed + longB * speedTransfer, 0, MAX_OVERDRIVE_SPEED);
    }

    a.syncWorldTransform();
    b.syncWorldTransform();

    out.collided = true;
    out.impact = THREE.MathUtils.clamp(closingSpeed / 8.0 + maxPen * 0.4, 0.15, 1.0);
    out.midpoint.set(bestMidX, (a.y + b.y) * 0.5 + 0.85, bestMidZ);
    out.normal.set(bestNx, 0.25, bestNz).normalize();
    return true;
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
    this.prevDriftAngle = this.driftAngle;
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
    this.renderDriftAngle = this.driftAngle;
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
    this.renderDriftAngle = this.prevDriftAngle + (this.driftAngle - this.prevDriftAngle) * a;
  }
}
