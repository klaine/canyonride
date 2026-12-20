import * as THREE from 'three';
import { CanyonPath, PathBranch } from '../world/CanyonPath';
import type { TerrainSurfaceSample } from '../world/CanyonGenerator';
import type { WorldObstacleIndex } from '../world/WorldObstacles';
import type { GliderCourseRig, GliderRingDef } from '../world/GliderCourse';
import { InputManager } from '../core/InputManager';
import { TrickSystem } from './TrickSystem';

export interface GliderPhysicsEvents {
  ringPassed?: GliderRingDef;
  thermalEntered?: boolean;
  underBridge?: boolean;
  barrelRollComplete?: boolean;
  proximityBonus?: 'cliff' | 'river';
  grazedWall?: boolean;
  crashed?: boolean;
  finished?: boolean;
}

const GRAVITY = 9.81;
const MIN_FLY_SPEED = 13.5;
const CRUISE_SPEED = 27.5;
const MAX_DIVE_SPEED = 56.0;
const MAX_BOOST_SPEED = 64.0;
const CRUISE_PITCH = -0.105; // ~ -6 deg natural glide angle
const MAX_PITCH_UP = 0.62; // ~ +35 deg climb
const MAX_PITCH_DOWN = -0.94; // ~ -54 deg dive
const MAX_BANK = 1.14; // ~ 65 deg bank
/** Below this airspeed the wing starts to stall; at MIN_FLY_SPEED it is fully stalled. */
const STALL_SPEED = 16.5;
/** How fast a fully stalled wing drops its nose (rad/s): more than the pilot's pull-up rate, so it cannot be held up. */
const STALL_NOSE_DROP = 1.5;
/** Extra sink (m/s) of a fully stalled wing, so mushing along nose-high always loses more height than flying. */
const STALL_SINK = 3.5;
/** A plain barrel roll repeated with nothing else scored in between pays this share of the one before it. */
const ROLL_REPEAT_DECAY = 0.5;
const ROLL_BASE_POINTS = 350;
const ROLL_MIN_POINTS = 50;
const PROX_ROLL_POINTS = 550;
/** Wall-hugging rolls fade like plain ones, but only a ring, bridge or thermal restores full pay (skims do not). */
const PROX_ROLL_DECAY = 0.6;
/** Cliff/river skims and proximity rolls raise the combo multiplier at most once per this many seconds between them. */
const WALL_BUMP_INTERVAL = 3;
/** A respawn spot needs this much open air ahead along the gorge and beside the wings (m). */
const RESPAWN_CLEAR_AHEAD = 45;
const RESPAWN_CLEAR_SIDE = 6;
/** Highest a respawn is lifted above its usual height to find open air (m). */
const RESPAWN_MAX_LIFT = 64;
/** A roll press made while a roll or its cooldown is still running is remembered this long (s). */
const ROLL_PRESS_BUFFER = 0.4;

function wrapAngle(a: number): number {
  let x = (a + Math.PI) % (Math.PI * 2);
  if (x < 0) x += Math.PI * 2;
  return x - Math.PI;
}

export class GliderPhysics {
  // Core spatial & path-projected state (shared interface with GhostRecorder / HUD / World streaming)
  s = 16;
  d = 0;
  y = 550;
  branch: PathBranch = 'main';
  speed = 26;
  climbRate = -1.5;

  // Aerodynamic attitude (Euler YXZ: yaw = heading around +Y where 0 faces -Z, pitch > 0 nose up, roll > 0 right wing down)
  yaw = 0;
  pitch = CRUISE_PITCH;
  roll = 0;
  private visualRollOffset = 0;

  // Pilot control & flight state
  rollInput = 0;
  pitchInput = 0;
  gLoad = 1.0;
  flaring = false;
  tucking = false;
  inThermal = false;
  stalling = false;
  outOfBounds = false;
  proximity = 0; // 0..1 proximity to cliffs/river
  nearWater = false;
  boostCharge = 1.0;

  // Barrel roll stunt state
  barrelRolling = false;
  private barrelRollDir: -1 | 1 = 1;
  private barrelRollProgress = 0;
  private barrelRollCooldown = 0;
  /** Plain barrel rolls done since the last other scoring move (ring, thermal, skim, bridge). */
  private rollChain = 0;
  private crashY = 0;
  /** Metres above the river at the glider's current position. */
  heightAboveRiver = 0;
  private proxRollChain = 0;
  /** Counts down from WALL_BUMP_INTERVAL after a skim or proximity roll raised the multiplier. */
  private wallBumpTimer = 0;
  private rollKeyWasHeld = false;
  private rollQueuedDir: -1 | 0 | 1 = 0;
  private rollQueueTimer = 0;

  // Health, recovery & progression
  hp = 100;
  readonly maxHp = 100;
  isRespawning = false;
  private respawnTimer = 0;
  finished = false;
  assist = false;

  // Run counters
  ringsPassed = 0;
  readonly totalRings: number;
  thermalsCaught = 0;
  bridgesUnder = 0;
  barrelRollsDone = 0;
  skimsScored = 0;
  flightTime = 0;

  private overdriveTimer = 0;
  get isOverdrive(): boolean {
    return this.overdriveTimer > 0.05;
  }

  private collisionGrace = 0;
  private skimAccum = 0;
  private skimKind: 'cliff' | 'river' = 'cliff';
  private probeCounter = 0;
  private lastCliffClearance = 40;
  private readonly visitedThermals = new Set<number>();
  private readonly visitedBridges = new Set<number>();

  // World transforms
  readonly worldPos = new THREE.Vector3();
  readonly worldQuat = new THREE.Quaternion();
  readonly forwardDir = new THREE.Vector3(0, 0, -1);
  readonly velocity = new THREE.Vector3(0, 0, -26);

  // Sub-frame render interpolation
  readonly renderPos = new THREE.Vector3();
  readonly renderQuat = new THREE.Quaternion();
  readonly renderForwardDir = new THREE.Vector3(0, 0, -1);
  renderS = 16;
  renderD = 0;
  renderY = 550;

  private readonly prevWorldPos = new THREE.Vector3();
  private readonly prevWorldQuat = new THREE.Quaternion();
  private prevS = 16;
  private prevD = 0;
  private prevY = 550;

  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpPrevPos = new THREE.Vector3();
  private readonly tmpSeg = new THREE.Vector3();
  private readonly tmpToRing = new THREE.Vector3();
  private readonly tmpGorgeMidLook = new THREE.Vector3();

  private readonly path: CanyonPath;
  readonly course: GliderCourseRig;
  private readonly tricks: TrickSystem;
  private readonly obstacles: WorldObstacleIndex;
  private readonly sampleVisualTerrainSurface?: (
    s: number,
    wx: number,
    wy: number,
    wz: number,
    maxAbove?: number
  ) => TerrainSurfaceSample | null;

  constructor(
    path: CanyonPath,
    course: GliderCourseRig,
    tricks: TrickSystem,
    obstacles: WorldObstacleIndex,
    sampleVisualTerrainSurface?: (
      s: number,
      wx: number,
      wy: number,
      wz: number,
      maxAbove?: number
    ) => TerrainSurfaceSample | null
  ) {
    this.path = path;
    this.course = course;
    this.tricks = tricks;
    this.obstacles = obstacles;
    this.sampleVisualTerrainSurface = sampleVisualTerrainSurface;
    // A slalom ribbon of gates is one ring for the HUD total and the ring goal; the finish gate is not counted.
    const ribbons = new Set<number>();
    let singles = 0;
    for (const r of course.rings) {
      if (r.kind === 'finish') continue;
      if (r.kind === 'slalom' && r.ribbonId !== undefined) ribbons.add(r.ribbonId);
      else singles++;
    }
    this.totalRings = singles + ribbons.size;
    this.ribbonCount = ribbons.size;
    this.resetToStart();
  }

  resetToStart(): void {
    this.course.reset();
    this.s = 16;
    this.branch = 'main';
    this.worldPos.copy(this.course.launchOrigin);
    this.y = this.worldPos.y;
    this.yaw = Math.atan2(-this.course.launchForward.x, -this.course.launchForward.z);
    this.pitch = CRUISE_PITCH;
    this.roll = 0;
    this.visualRollOffset = 0;
    this.speed = 26.5;
    this.climbRate = -2.2;
    this.rollInput = 0;
    this.pitchInput = 0;
    this.gLoad = 1.0;
    this.flaring = false;
    this.tucking = false;
    this.inThermal = false;
    this.stalling = false;
    this.outOfBounds = false;
    this.proximity = 0;
    this.nearWater = false;
    this.boostCharge = 1.0;

    this.barrelRolling = false;
    this.barrelRollProgress = 0;
    this.barrelRollCooldown = 0;
    this.rollChain = 0;
    this.proxRollChain = 0;
    this.wallBumpTimer = 0;
    this.rollKeyWasHeld = false;
    this.rollQueuedDir = 0;
    this.rollQueueTimer = 0;

    this.hp = this.maxHp;
    this.isRespawning = false;
    this.respawnTimer = 0;
    this.finished = false;
    this.overdriveTimer = 0;
    this.collisionGrace = 1.0;
    this.skimAccum = 0;
    this.lastCliffClearance = 40;
    this.ringsPassed = 0;
    this.ringStreak = 0;
    this.ribbonsCleared = 0;
    this.lastRingMiss = 0;
    this.thermalsCaught = 0;
    this.bridgesUnder = 0;
    this.barrelRollsDone = 0;
    this.skimsScored = 0;
    this.flightTime = 0;
    this.visitedThermals.clear();
    this.visitedBridges.clear();

    this.projectOntoPath();
    this.heightAboveRiver = this.worldPos.y - this.path.sampleDualWall(this.s).riverY;
    this.syncOrientationAndVelocity();
    this.snapInterpolationToCurrent();
  }

  teleportTo(targetS: number): void {
    const clampedS = THREE.MathUtils.clamp(targetS, 16, this.path.totalLength - 80);
    const dw = this.path.sampleDualWall(clampedS);
    const dwNext = this.path.sampleDualWall(Math.min(this.path.canyonLength, clampedS + 32));
    const mid = new THREE.Vector3().addVectors(dw.leftPos, dw.rightPos).multiplyScalar(0.5);
    const midNext = new THREE.Vector3().addVectors(dwNext.leftPos, dwNext.rightPos).multiplyScalar(0.5);
    const fwd = new THREE.Vector3(midNext.x - mid.x, 0, midNext.z - mid.z).normalize();

    this.s = clampedS;
    this.worldPos.set(mid.x, Math.max(dw.riverY + 34, (dw.leftY + dw.rightY) * 0.5 + 14), mid.z);
    this.y = this.worldPos.y;
    this.yaw = Math.atan2(-fwd.x, -fwd.z);
    this.pitch = CRUISE_PITCH;
    this.roll = 0;
    this.rollInput = 0;
    this.pitchInput = 0;
    this.visualRollOffset = 0;
    this.rollQueuedDir = 0;
    this.rollQueueTimer = 0;
    this.rollKeyWasHeld = false;
    this.stalling = false;
    this.inThermal = false;
    this.flaring = false;
    this.tucking = false;
    this.boostCharge = 1.0;
    this.skimAccum = 0;
    this.proximity = 0;
    this.nearWater = false;
    this.outOfBounds = false;
    this.speed = CRUISE_SPEED;
    this.barrelRolling = false;
    this.collisionGrace = 1.0;
    this.projectOntoPath();
    this.syncOrientationAndVelocity();
    this.snapInterpolationToCurrent();
  }

  applyDamage(amount: number): void {
    if (this.finished || this.isRespawning) return;
    this.hp = Math.max(0, this.hp - amount);
  }

  grantOverdrive(duration: number, speedBoost = 5.5): void {
    this.overdriveTimer = Math.max(this.overdriveTimer, duration);
    this.speed = Math.min(MAX_BOOST_SPEED, this.speed + speedBoost);
  }

  snapInterpolationToCurrent(): void {
    this.prevWorldPos.copy(this.worldPos);
    this.prevWorldQuat.copy(this.worldQuat);
    this.prevS = this.s;
    this.prevD = this.d;
    this.prevY = this.y;
    this.renderPos.copy(this.worldPos);
    this.renderQuat.copy(this.worldQuat);
    this.renderForwardDir.copy(this.forwardDir);
    this.renderS = this.s;
    this.renderD = this.d;
    this.renderY = this.y;
  }

  updateRenderInterpolation(alpha: number): void {
    const t = THREE.MathUtils.clamp(alpha, 0, 1);
    this.renderPos.lerpVectors(this.prevWorldPos, this.worldPos, t);
    this.renderQuat.slerpQuaternions(this.prevWorldQuat, this.worldQuat, t);
    this.renderForwardDir.set(0, 0, -1).applyQuaternion(this.renderQuat).normalize();
    this.renderS = this.prevS + (this.s - this.prevS) * t;
    this.renderD = this.prevD + (this.d - this.prevD) * t;
    this.renderY = this.prevY + (this.y - this.prevY) * t;
  }

  step(dt: number, input: InputManager): GliderPhysicsEvents {
    const events: GliderPhysicsEvents = {};

    // Snapshot previous physics pose for smooth sub-frame interpolation
    this.prevWorldPos.copy(this.worldPos);
    this.prevWorldQuat.copy(this.worldQuat);
    this.prevS = this.s;
    this.prevD = this.d;
    this.prevY = this.y;

    if (this.finished) return events;

    this.flightTime += dt;
    this.tricks.updateGrounded(dt); // keeps combo decay timer ticking smoothly during flight

    if (this.collisionGrace > 0) this.collisionGrace = Math.max(0, this.collisionGrace - dt);
    if (this.overdriveTimer > 0) this.overdriveTimer = Math.max(0, this.overdriveTimer - dt);
    if (this.barrelRollCooldown > 0) this.barrelRollCooldown = Math.max(0, this.barrelRollCooldown - dt);
    if (this.wallBumpTimer > 0) this.wallBumpTimer = Math.max(0, this.wallBumpTimer - dt);

    if (this.isRespawning) {
      this.respawnTimer -= dt;
      if (this.respawnTimer <= 0) {
        this.isRespawning = false;
        this.respawnSafeInAir();
      }
      return events;
    }

    // 1. Read Flight Controls (honors custom keyboard bindings, touch stick, and analog Xbox/gamepad L-Stick!)
    // W/Up/L-Stick Up = Dive (nose down), S/Down/L-Stick Down = Pull Up (climb), A/D/L-Stick X = Bank Left/Right
    // Space/A = Flare / Airbrake, Shift/LB = Speed Tuck / Boost, Q/E or Y/B = Left/Right Barrel Roll
    const rawPitchCmd = input.airPitchAxis; // -1 dive, +1 climb
    const rawRollCmd = input.steerAxis; // -1 left, +1 right

    this.flaring = input.jumpHeld;
    this.tucking = input.shift && !this.flaring && this.boostCharge > 0.05;

    if (this.tucking) {
      this.boostCharge = Math.max(0, this.boostCharge - dt * 0.34);
    } else {
      this.boostCharge = Math.min(1, this.boostCharge + dt * (this.inThermal ? 0.45 : 0.16));
    }

    // Trigger Barrel Roll via remappable nac/superman actions. Each roll needs its own press.
    const rollLeftHeld = input.nacHeld;
    const rollRightHeld = input.supermanHeld;
    const rollKeyHeld = rollLeftHeld || rollRightHeld;
    if (rollKeyHeld && !this.rollKeyWasHeld) {
      this.rollQueuedDir = rollLeftHeld ? -1 : 1;
      this.rollQueueTimer = ROLL_PRESS_BUFFER;
    }
    this.rollKeyWasHeld = rollKeyHeld;
    if (this.rollQueueTimer > 0) {
      this.rollQueueTimer -= dt;
      if (this.rollQueueTimer <= 0) this.rollQueuedDir = 0;
    }
    if (this.rollQueuedDir !== 0 && !this.barrelRolling && this.barrelRollCooldown <= 0 && this.speed >= 18) {
      this.barrelRolling = true;
      this.barrelRollDir = this.rollQueuedDir;
      this.barrelRollProgress = 0;
      this.rollQueuedDir = 0;
      this.rollQueueTimer = 0;
    }

    // Smooth input shaping for silky feel
    this.rollInput += (rawRollCmd - this.rollInput) * (1 - Math.exp(-11 * dt));
    this.pitchInput += (rawPitchCmd - this.pitchInput) * (1 - Math.exp(-10 * dt));

    // 2. Canyon Spine & Flight Assist Guidance
    const dwNow = this.path.sampleDualWall(this.s);
    const dwLook = this.path.sampleDualWall(Math.min(this.path.canyonLength, this.s + 68));
    const gorgeMidNow = this.tmpToRing.addVectors(dwNow.leftPos, dwNow.rightPos).multiplyScalar(0.5);
    const gorgeMidLook = this.tmpGorgeMidLook.addVectors(dwLook.leftPos, dwLook.rightPos).multiplyScalar(0.5);
    const gorgeFwd = this.tmpSeg.set(gorgeMidLook.x - gorgeMidNow.x, 0, gorgeMidLook.z - gorgeMidNow.z);
    if (gorgeFwd.lengthSq() > 1e-4) gorgeFwd.normalize();
    else gorgeFwd.set(0, 0, -1);

    const gorgeRight = this.tmpRight.set(-gorgeFwd.z, 0, gorgeFwd.x);
    const lateralFromGorge =
      (this.worldPos.x - gorgeMidNow.x) * gorgeRight.x +
      (this.worldPos.z - gorgeMidNow.z) * gorgeRight.z;
    const canyonHalfSpan = Math.max(
      28,
      Math.hypot(dwNow.rightPos.x - dwNow.leftPos.x, dwNow.rightPos.z - dwNow.leftPos.z) * 0.5
    );
    const rimApproxY = Math.max(dwNow.leftY, dwNow.rightY) + 55;
    this.outOfBounds = Math.abs(lateralFromGorge) > canyonHalfSpan + 220 || this.worldPos.y > rimApproxY + 145;

    // Optional Flight Assist: gently steers toward canyon corridor centerline and upcoming ring
    let assistRoll = 0;
    let assistPitch = 0;
    if (this.assist || this.outOfBounds) {
      const targetPt = gorgeMidLook.clone();
      const desiredYaw = Math.atan2(-(targetPt.x - this.worldPos.x), -(targetPt.z - this.worldPos.z));
      const yawErr = wrapAngle(desiredYaw - this.yaw);
      const strength = this.outOfBounds ? 1.15 : 0.62;
      assistRoll = THREE.MathUtils.clamp(-yawErr * 1.45, -0.75, 0.75) * strength;
      if (this.worldPos.y < dwNow.riverY + 18) {
        assistPitch = 0.45;
      } else if (this.worldPos.y > rimApproxY + 110) {
        assistPitch = -0.35;
      }
    }

    // 3. Attitude Dynamics (Roll, Yaw, Pitch)
    const targetRoll = THREE.MathUtils.clamp(
      (this.rollInput + assistRoll * (1 - Math.abs(this.rollInput) * 0.6)) * MAX_BANK,
      -MAX_BANK,
      MAX_BANK
    );
    const rollRate = Math.abs(this.rollInput) > 0.05 ? 6.2 : this.assist ? 5.2 : 3.4;
    this.roll += (targetRoll - this.roll) * (1 - Math.exp(-rollRate * dt));

    const sensBoost = input.controlSensitivity > 1 ? 1 + (input.controlSensitivity - 1) * 0.45 : 1;
    // Coordinated bank-to-turn yaw rate (tighter turns when banking steeply)
    const speedTurnScale = THREE.MathUtils.clamp(28 / Math.max(16, this.speed), 0.65, 1.25);
    const yawRate = -Math.sin(this.roll) * 1.38 * speedTurnScale * sensBoost;
    this.yaw = wrapAngle(this.yaw + yawRate * dt);

    // Pitch response + gentle natural cruise trim + stall nose-drop protection
    const flarePitchBonus = this.flaring ? 0.22 : 0;
    const tuckPitchBias = this.tucking ? -0.14 : 0;
    // Stall: 0 while flying, 1 once airspeed has sunk to the floor. A stalled wing loses pull-up authority, drops
    // its nose and stops turning airspeed into climb. Without this, holding pull-up sat at the speed floor with the
    // nose high and climbed indefinitely, because the floor kept feeding in speed the glider had not earned.
    const stallDepth = THREE.MathUtils.clamp((STALL_SPEED - this.speed) / (STALL_SPEED - MIN_FLY_SPEED), 0, 1);
    const pitchCmd = this.pitchInput > 0 ? this.pitchInput * (1 - stallDepth) : this.pitchInput;
    const desiredPitch =
      Math.abs(this.pitchInput) > 0.04
        ? THREE.MathUtils.clamp(
            this.pitch + pitchCmd * 1.32 * sensBoost * dt,
            MAX_PITCH_DOWN,
            MAX_PITCH_UP
          )
        : this.pitch +
          (CRUISE_PITCH + flarePitchBonus + tuckPitchBias + assistPitch * 0.4 - this.pitch) *
            (1 - Math.exp(-2.1 * dt));
    this.pitch = THREE.MathUtils.clamp(desiredPitch, MAX_PITCH_DOWN, MAX_PITCH_UP);

    // Low airspeed + nose up: the nose falls through until the glider regains flying speed
    this.stalling = stallDepth > 0.2 && this.pitch > 0.08;
    if (stallDepth > 0 && this.pitch > -0.08) {
      this.pitch -= stallDepth * STALL_NOSE_DROP * dt;
    }

    // Barrel roll visual animation & completion
    if (this.barrelRolling) {
      const rollDuration = 0.68;
      this.barrelRollProgress += dt / rollDuration;
      if (this.barrelRollProgress >= 1.0) {
        this.barrelRolling = false;
        this.barrelRollProgress = 0;
        this.visualRollOffset = 0;
        this.barrelRollCooldown = 0.55;
        this.barrelRollsDone++;
        // A roll beside a wall carries its own risk and pays more, fading on its own chain. A plain roll in open air pays in full
        // (points, multiplier, boost) only as the first one after some other scoring move; repeats fade out.
        const proximityRoll = this.proximity > 0.35;
        const fresh = proximityRoll ? this.proxRollChain === 0 : this.rollChain === 0;
        const pts = proximityRoll
          ? Math.max(ROLL_MIN_POINTS, Math.round(PROX_ROLL_POINTS * Math.pow(PROX_ROLL_DECAY, this.proxRollChain)))
          : Math.max(ROLL_MIN_POINTS, Math.round(ROLL_BASE_POINTS * Math.pow(ROLL_REPEAT_DECAY, this.rollChain)));
        if (fresh) this.bumpMultiplierNearWall(proximityRoll);
        this.tricks.pushCallout(proximityRoll ? 'PROXIMITY BARREL ROLL!' : 'BARREL ROLL', pts, 'trick', true);
        if (fresh) this.grantOverdrive(1.4, 3.5);
        if (proximityRoll) this.proxRollChain++;
        else this.rollChain++;
        events.barrelRollComplete = true;
      } else {
        // Smooth eased 360 deg roll
        const u = this.barrelRollProgress;
        const eased = u * u * (3 - 2 * u);
        this.visualRollOffset = this.barrelRollDir * eased * Math.PI * 2;
      }
    } else {
      this.visualRollOffset = 0;
    }

    // 4. Airspeed & Energy Conservation Aerodynamics
    const sinP = Math.sin(this.pitch);
    const cosP = Math.cos(this.pitch);
    const dragCoeff = this.flaring ? 0.0145 : this.tucking ? 0.0022 : 0.0044;
    const bankDrag = Math.abs(Math.sin(this.roll)) * 0.0018;
    const gravityAlongPath = -GRAVITY * sinP * 1.18;
    const aeroDrag = -(dragCoeff + bankDrag) * this.speed * this.speed;
    // Gentle forward glide drive so level/shallow glides feel responsive and flowing
    const glideThrust = this.tucking ? 8.2 : this.isOverdrive ? 9.5 : 3.2;

    this.speed += (gravityAlongPath + aeroDrag + glideThrust) * dt;
    const maxCap = this.isOverdrive ? MAX_BOOST_SPEED : this.tucking ? MAX_DIVE_SPEED + 3.5 : MAX_DIVE_SPEED;
    this.speed = THREE.MathUtils.clamp(this.speed, MIN_FLY_SPEED, maxCap);

    // 5. Thermal Updrafts & Ridge/Ground-Effect Lift
    let thermalUpdraft = 0;
    let activeThermalId: number | null = null;
    for (let i = 0; i < this.course.thermals.length; i++) {
      const th = this.course.thermals[i];
      if (Math.abs(th.s - this.s) > 120) continue;
      if (this.worldPos.y < th.baseY - 4 || this.worldPos.y > th.topY) continue;
      const distSq = (this.worldPos.x - th.x) ** 2 + (this.worldPos.z - th.z) ** 2;
      if (distSq < th.radius * th.radius) {
        const radial = 1 - Math.sqrt(distSq) / th.radius;
        thermalUpdraft = Math.max(thermalUpdraft, th.strength * (0.55 + radial * 0.45));
        activeThermalId = th.id;
      }
    }
    this.inThermal = thermalUpdraft > 0.5;
    if (activeThermalId !== null && !this.visitedThermals.has(activeThermalId)) {
      this.visitedThermals.add(activeThermalId);
      this.thermalsCaught++;
      this.hp = Math.min(this.maxHp, this.hp + 10);
      this.tricks.bumpMultiplier(1);
      this.tricks.pushCallout('THERMAL SOAR', 300, 'bonus', true);
      this.rollChain = 0;
      this.proxRollChain = 0;
      this.grantOverdrive(2.0, 4.0);
      events.thermalEntered = true;
    }

    // Ground-effect cushion when skimming low over the river
    const heightAboveRiver = this.worldPos.y - dwNow.riverY;
    this.heightAboveRiver = heightAboveRiver;
    this.nearWater = heightAboveRiver < 9.5 && Math.abs(lateralFromGorge) < canyonHalfSpan * 0.72;
    const groundEffectLift =
      this.nearWater && heightAboveRiver > 1.2 && heightAboveRiver < 7.0
        ? (1 - (heightAboveRiver - 1.2) / 5.8) * 3.4
        : 0;

    // Ridge lift when skimming steep warm sandstone walls
    const ridgeLift = this.proximity > 0.25 && !this.nearWater ? this.proximity * 2.2 : 0;

    // Sink rate from gravity vs aerodynamic wing lift (scaled by airspeed & bank)
    const wingLiftFrac = THREE.MathUtils.clamp(
      (this.speed / CRUISE_SPEED) * Math.cos(this.roll * 0.85) * (this.flaring ? 1.22 : 1.0),
      0.42,
      1.35
    );
    const naturalSink = Math.max(0.45, 2.35 / wingLiftFrac) * (this.flaring ? 0.65 : 1.0);

    // Compute 3D velocity vector
    this.tmpPrevPos.copy(this.worldPos);
    const horizSpeed = this.speed * cosP;
    const vx = -Math.sin(this.yaw) * horizSpeed;
    const vz = -Math.cos(this.yaw) * horizSpeed;
    // A stalling wing cannot convert airspeed into climb (diving is unaffected)
    const pitchClimb = this.speed * sinP * (sinP > 0 ? 1 - stallDepth : 1);
    const vy =
      pitchClimb - naturalSink - stallDepth * STALL_SINK + thermalUpdraft * 0.72 + groundEffectLift + ridgeLift;

    // Gentle weather crosswind turbulence
    const windStr = this.path.theme.windStrength;
    const gust = windStr > 0.1 ? Math.sin(this.flightTime * 1.9 + this.s * 0.02) * windStr * 1.4 : 0;

    this.velocity.set(vx + gorgeRight.x * gust, vy, vz + gorgeRight.z * gust);
    this.climbRate = vy;
    this.gLoad = THREE.MathUtils.clamp(1.0 / Math.max(0.35, Math.cos(this.roll)) + this.pitchInput * 0.45, 0.5, 2.8);

    // Advance 3D position
    this.worldPos.addScaledVector(this.velocity, dt);
    this.y = this.worldPos.y;

    this.syncOrientationAndVelocity();
    this.projectOntoPath();

    // 6. Check Sky Rings, Under-Bridge Swoops & Finish
    const ringHit = this.checkRings(this.tmpPrevPos, this.worldPos);
    if (ringHit) {
      events.ringPassed = ringHit;
      if (ringHit.kind === 'finish') {
        this.tricks.bumpMultiplier(2);
        this.tricks.pushCallout('FINISH GATE!', 1000, 'bonus', true);
        this.finished = true;
        events.finished = true;
        return events;
      }
      if (ringHit.kind === 'slalom') {
        this.tricks.pushCallout('GATE', 120, 'bonus', true);
        let cleared = true;
        for (let i = 0; i < this.course.rings.length; i++) {
          const r = this.course.rings[i];
          if (r.ribbonId === ringHit.ribbonId && !r.passed) cleared = false;
        }
        if (cleared) {
          this.ringsPassed++;
          this.ringStreak++;
          this.ribbonsCleared++;
          this.rollChain = 0;
          this.proxRollChain = 0;
          this.hp = Math.min(this.maxHp, this.hp + 8);
          this.tricks.bumpMultiplier(1);
          this.tricks.pushCallout('RIBBON CLEARED', 800, 'bonus', true);
          this.grantOverdrive(3.0, 8.0);
        }
      } else {
        this.ringsPassed++;
        this.ringStreak++;
        this.rollChain = 0;
        this.proxRollChain = 0;
        if (ringHit.kind !== 'boost') this.hp = Math.min(this.maxHp, this.hp + 8);
        this.tricks.bumpMultiplier(ringHit.kind === 'under_bridge' ? 2 : 1);
        if (ringHit.kind === 'under_bridge') {
          this.bridgesUnder++;
          const lbl = ringHit.bridgeStyle === 'rock_arch' ? 'THREADED ARCH!' : 'UNDER THE BRIDGE!';
          this.tricks.pushCallout(lbl, 850, 'bonus', true);
          this.grantOverdrive(3.0, 7.5);
          events.underBridge = true;
        } else if (ringHit.kind === 'boost') {
          this.tricks.pushCallout('JET STREAM', 600, 'bonus', true);
          this.grantOverdrive(2.5, 9.0);
        } else if (ringHit.kind === 'river') {
          this.tricks.pushCallout('RIVER GATE', 500, 'bonus', true);
          this.grantOverdrive(2.4, 6.5);
        } else {
          this.tricks.pushCallout('SKY RING', 400, 'bonus', true);
          this.grantOverdrive(2.2, 6.0);
        }
        if (this.lastRingMiss < 0.35) {
          this.tricks.pushCallout('PERFECT', 150, 'bonus', true);
          this.hp = Math.min(this.maxHp, this.hp + 4);
        }
        if (this.ringStreak === 3 || (this.ringStreak > 3 && this.ringStreak % 5 === 0)) {
          this.tricks.bumpMultiplier(1);
          this.tricks.pushCallout(`RING STREAK x${this.ringStreak}`, 0, 'bonus', false);
        }
      }
    }

    // Check general Under-Bridge fly-through (even if player didn't hit the ring!)
    for (const br of this.path.bridges) {
      if (br.branch !== 'main' || this.visitedBridges.has(br.id)) continue;
      if (this.s >= br.sStart + 6 && this.s <= br.sEnd - 6) {
        // A bridge with its own swoop ring is scored by that ring. The ring hangs at mid-span, so paying here on
        // entry and again at the ring counted one pass twice. Only pay here if the pilot has flown past the ring
        // without threading it.
        let ringThreaded = false;
        let ringStillAhead = false;
        for (let i = 0; i < this.course.rings.length; i++) {
          const r = this.course.rings[i];
          if (r.kind !== 'under_bridge' || r.s < br.sStart || r.s > br.sEnd) continue;
          if (r.passed) ringThreaded = true;
          else if (this.s < r.s) ringStillAhead = true;
        }
        if (ringThreaded) {
          this.visitedBridges.add(br.id);
          continue;
        }
        if (ringStillAhead) continue;
        const psBr = this.path.samplePath(this.s, 'main');
        const deckY = psBr.ledgeY + br.midVerticalOffset;
        if (
          Math.abs(this.d) <= br.deckHalfWidth + 4.0 &&
          this.worldPos.y < deckY - 2.0 &&
          this.worldPos.y > psBr.riverY + 1.2
        ) {
          this.visitedBridges.add(br.id);
          // Avoid double-awarding if they already hit this bridge's under_bridge ring
          const alreadyFromRing = events.ringPassed?.kind === 'under_bridge';
          if (!alreadyFromRing) {
            this.bridgesUnder++;
            this.rollChain = 0;
            this.proxRollChain = 0;
            this.tricks.bumpMultiplier(2);
            this.tricks.pushCallout(
              br.style === 'rock_arch' ? 'THREADED ARCH!' : 'UNDER THE BRIDGE!',
              750,
              'bonus',
              true
            );
            this.grantOverdrive(2.6, 6.0);
            events.underBridge = true;
          }
        }
      }
    }

    // Finish trigger when crossing canyon mouth line within the canyon corridor
    if (
      this.s >= this.path.totalLength - 42 &&
      Math.abs(lateralFromGorge) < canyonHalfSpan + 140 &&
      this.worldPos.y < rimApproxY + 120
    ) {
      this.finished = true;
      events.finished = true;
      return events;
    }

    // 7. Proximity Skim Detection (periodic cheap obstacle ray probes)
    this.probeCounter++;
    if (this.probeCounter % 4 === 0) {
      this.updateProximity(dwNow.riverY, lateralFromGorge, canyonHalfSpan);
    }
    if (this.proximity > 0.35 && this.speed > 19) {
      this.skimAccum += dt * (0.7 + this.proximity * 0.9);
      if (this.skimAccum >= 1.35) {
        this.skimAccum = 0;
        this.skimsScored++;
        this.bumpMultiplierNearWall(true);
        this.tricks.pushCallout(
          this.skimKind === 'river' ? 'RIVER SKIM' : 'CLIFF SKIM',
          this.skimKind === 'river' ? 320 : 300,
          'trick',
          true
        );
        events.proximityBonus = this.skimKind;
      }
    } else {
      this.skimAccum = Math.max(0, this.skimAccum - dt * 0.5);
    }

    // 8. Solid 3D Collision Check (Cliffs, Bridges, Terrain Floor & River Splash)
    if (this.collisionGrace <= 0) {
      const col = this.checkCollision(this.tmpPrevPos, this.worldPos, dwNow.riverY);
      if (col === 'graze') {
        events.grazedWall = true;
      } else if (col === 'crash') {
        events.crashed = true;
      }
    }

    return events;
  }

  private syncOrientationAndVelocity(): void {
    this.euler.set(this.pitch, this.yaw, -(this.roll + this.visualRollOffset), 'YXZ');
    this.worldQuat.setFromEuler(this.euler);
    this.forwardDir.set(0, 0, -1).applyQuaternion(this.worldQuat).normalize();
  }

  /** Projects free-flight 3D worldPos onto the nearest canyon arc-length `s` and local trail offset `d`. */
  private projectOntoPath(): void {
    let bestS = this.s;
    let bestDistSq = Infinity;
    // Narrow local bracket around current s (~6-8 dual-wall samples/tick instead of ~43)
    const minS = Math.max(0, this.s - 8);
    const maxS = Math.min(this.path.totalLength, this.s + 14);
    for (let testS = minS; testS <= maxS; testS += 2.0) {
      const dw = this.path.sampleDualWall(testS);
      const cx = (dw.leftPos.x + dw.rightPos.x) * 0.5;
      const cz = (dw.leftPos.z + dw.rightPos.z) * 0.5;
      const d2 = (this.worldPos.x - cx) ** 2 + (this.worldPos.z - cz) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestS = testS;
      }
    }
    // Fine 0.5m refinement around bestS
    for (let testS = Math.max(0, bestS - 2.0); testS <= Math.min(this.path.totalLength, bestS + 2.0); testS += 0.5) {
      const dw = this.path.sampleDualWall(testS);
      const cx = (dw.leftPos.x + dw.rightPos.x) * 0.5;
      const cz = (dw.leftPos.z + dw.rightPos.z) * 0.5;
      const d2 = (this.worldPos.x - cx) ** 2 + (this.worldPos.z - cz) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestS = testS;
      }
    }
    this.s = bestS;
    const ps = this.path.samplePath(this.s, 'main');
    this.d = THREE.MathUtils.clamp(
      (this.worldPos.x - ps.trailPos.x) * ps.right2D.x +
        (this.worldPos.z - ps.trailPos.z) * ps.right2D.z,
      -315,
      315
    );
  }

  /** In-plane miss distance (fraction of ring radius) of the ring that last passed. */
  lastRingMiss = 0;
  /** Rings threaded in a row without letting one slip behind. */
  ringStreak = 0;
  ribbonsCleared = 0;
  /** Slalom ribbons on this course. */
  ribbonCount = 0;

  private checkRings(prevPos: THREE.Vector3, curPos: THREE.Vector3): GliderRingDef | null {
    this.tmpSeg.subVectors(curPos, prevPos);

    for (let i = 0; i < this.course.rings.length; i++) {
      const r = this.course.rings[i];
      if (r.passed) continue;
      if (!r.missed && r.kind !== 'finish' && r.s < this.s - 12) {
        r.missed = true;
        if (this.ringStreak > 0) this.tricks.pushCallout('RING MISSED', 0, 'bonus', false);
        this.ringStreak = 0;
      }
      if (Math.abs(r.s - this.s) > 36) continue;

      // The hoop is a disc: count the pass only when the flight segment crosses its plane travelling downstream
      // (r.forward) and the crossing point lies inside the hoop, so skimming past its side no longer scores.
      const sp =
        (prevPos.x - r.position.x) * r.forward.x +
        (prevPos.y - r.position.y) * r.forward.y +
        (prevPos.z - r.position.z) * r.forward.z;
      const sc =
        (curPos.x - r.position.x) * r.forward.x +
        (curPos.y - r.position.y) * r.forward.y +
        (curPos.z - r.position.z) * r.forward.z;
      if (!(sp < 0 && sc >= 0)) continue;
      const t = sp / (sp - sc);
      const dx = prevPos.x + this.tmpSeg.x * t - r.position.x;
      const dy = prevPos.y + this.tmpSeg.y * t - r.position.y;
      const dz = prevPos.z + this.tmpSeg.z * t - r.position.z;
      const along = dx * r.forward.x + dy * r.forward.y + dz * r.forward.z;
      const miss = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
      // A little forgiveness beyond the visible hoop
      if (miss <= r.radius + 1.5) {
        this.lastRingMiss = miss / r.radius;
        this.course.markRingPassed(r.id);
        return r;
      }
    }
    return null;
  }

  private updateProximity(riverY: number, lateralFromGorge: number, canyonHalfSpan: number): void {
    const rightVec = this.tmpRight.set(1, 0, 0).applyQuaternion(this.worldQuat).normalize();
    let minCliff = 14.0;

    const hitR = this.obstacles.castRay(this.worldPos, rightVec, 13.5, this.s, 0.5);
    if (hitR && hitR.distance < minCliff) minCliff = hitR.distance;

    rightVec.negate();
    const hitL = this.obstacles.castRay(this.worldPos, rightVec, 13.5, this.s, 0.5);
    if (hitL && hitL.distance < minCliff) minCliff = hitL.distance;

    const downDir = this.tmpDir.set(0, -1, 0);
    const hitDown = this.obstacles.castRay(this.worldPos, downDir, 12.0, this.s, 0.4);
    if (hitDown && hitDown.distance < minCliff) minCliff = hitDown.distance;

    this.lastCliffClearance = minCliff;
    const cliffProx = THREE.MathUtils.clamp(1 - (minCliff - 2.6) / 9.2, 0, 1);

    const riverDist = this.worldPos.y - riverY;
    const riverProx =
      Math.abs(lateralFromGorge) < canyonHalfSpan * 0.78
        ? THREE.MathUtils.clamp(1 - (riverDist - 1.6) / 6.5, 0, 1)
        : 0;

    if (riverProx >= cliffProx && riverProx > 0.15) {
      this.proximity = riverProx;
      this.skimKind = 'river';
    } else {
      this.proximity = cliffProx;
      this.skimKind = 'cliff';
    }
  }

  private checkCollision(
    prevPos: THREE.Vector3,
    curPos: THREE.Vector3,
    riverY: number
  ): 'none' | 'graze' | 'crash' {
    // 1. River splashdown check
    if (curPos.y <= riverY + 1.05) {
      this.triggerCrash('SPLASHED IN RIVER', 32);
      return 'crash';
    }

    // 2. Terrain floor check directly beneath glider
    if (this.sampleVisualTerrainSurface) {
      const surf = this.sampleVisualTerrainSurface(this.s, curPos.x, curPos.y + 1.2, curPos.z, 2.0);
      if (surf && curPos.y <= surf.y + 1.05) {
        if (this.pitch > -0.22 && surf.ny > 0.72) {
          // Gentle belly brush on a flat bench — bounce upward safely!
          this.worldPos.y = surf.y + 1.65;
          this.y = this.worldPos.y;
          this.pitch = Math.max(0.08, this.pitch + 0.22);
          this.speed = Math.max(MIN_FLY_SPEED + 2, this.speed * 0.84);
          this.applyDamage(14);
          this.collisionGrace = 0.75;
          this.tricks.pushCallout('BELLY GRAZE', 0, 'crash', false);
          return 'graze';
        }
        this.triggerCrash('TERRAIN IMPACT', 32);
        return 'crash';
      }
    }

    // 3. Forward velocity raycast against canyon cliffs, boulders & bridges
    this.tmpDir.subVectors(curPos, prevPos);
    const stepLen = this.tmpDir.length();
    if (stepLen > 1e-4) {
      this.tmpDir.multiplyScalar(1 / stepLen);
      const hit = this.obstacles.castRay(prevPos, this.tmpDir, stepLen + 1.85, this.s, 0.15);
      if (hit) {
        const impactDot = Math.abs(this.tmpDir.dot(hit.normal));
        if (impactDot < 0.48) {
          // Glancing wingtip brush against canyon wall: deflect smoothly back into the gorge!
          this.worldPos.copy(hit.point).addScaledVector(hit.normal, 2.8);
          this.y = this.worldPos.y;
          // Turn yaw gently along the outward normal
          const reflX = this.tmpDir.x + hit.normal.x * 0.9;
          const reflZ = this.tmpDir.z + hit.normal.z * 0.9;
          if (Math.hypot(reflX, reflZ) > 0.05) {
            this.yaw = Math.atan2(-reflX, -reflZ);
          }
          this.pitch = Math.max(-0.08, this.pitch + 0.12);
          const rightX = Math.cos(this.yaw);
          const rightZ = -Math.sin(this.yaw);
          const awaySide = hit.normal.x * rightX + hit.normal.z * rightZ;
          this.roll = Math.sign(awaySide || -this.roll || 1) * 0.35;
          this.speed = Math.max(MIN_FLY_SPEED + 2, this.speed * 0.80);
          this.applyDamage(16);
          this.collisionGrace = 0.85;
          this.tricks.pushCallout('WING GRAZE!', 0, 'crash', false);
          return 'graze';
        }
        this.triggerCrash('CLIFF IMPACT', 34);
        return 'crash';
      }
    }

    // 4. Lateral wingtip clearance probes (glider halfSpan = 3.35 m) so wingtips don't clip silently into walls
    const wx = Math.cos(this.yaw);
    const wz = -Math.sin(this.yaw);
    const tipCheck = this.obstacles.castRay(curPos, this.tmpSeg.set(wx, 0, wz), 2.6, this.s, 0.1) ??
      this.obstacles.castRay(curPos, this.tmpSeg.set(-wx, 0, -wz), 2.6, this.s, 0.1);
    if (tipCheck) {
      this.worldPos.addScaledVector(tipCheck.normal, 1.8);
      this.y = this.worldPos.y;
      const awaySide = tipCheck.normal.x * wx + tipCheck.normal.z * wz;
      this.roll = Math.sign(awaySide || -this.roll || 1) * 0.32;
      this.speed = Math.max(MIN_FLY_SPEED + 2, this.speed * 0.88);
      this.applyDamage(12);
      this.collisionGrace = 0.75;
      this.tricks.pushCallout('WING GRAZE!', 0, 'crash', false);
      return 'graze';
    }

    return 'none';
  }

  /** Hugging a wall pays points on every skim and roll, but raises the multiplier at most once per WALL_BUMP_INTERVAL. */
  private bumpMultiplierNearWall(nearWall: boolean): void {
    if (!nearWall) {
      this.tricks.bumpMultiplier(1);
      return;
    }
    if (this.wallBumpTimer > 0) return;
    this.wallBumpTimer = WALL_BUMP_INTERVAL;
    this.tricks.bumpMultiplier(1);
  }

  private triggerCrash(label: string, damage: number): void {
    this.crashY = this.worldPos.y;
    this.applyDamage(damage);
    this.tricks.breakCombo();
    this.tricks.pushCallout(label, 0, 'crash', false);
    this.barrelRolling = false;
    this.visualRollOffset = 0;
    this.overdriveTimer = 0;
    if (this.hp > 0) {
      this.isRespawning = true;
      this.respawnTimer = 1.05;
    }
  }

  private respawnSafeInAir(): void {
    const resumeS = Math.max(16, this.s - 22);
    const dw = this.path.sampleDualWall(resumeS);
    const dwAhead = this.path.sampleDualWall(Math.min(this.path.canyonLength, resumeS + 45));
    const mid = new THREE.Vector3().addVectors(dw.leftPos, dw.rightPos).multiplyScalar(0.5);
    const midAhead = new THREE.Vector3().addVectors(dwAhead.leftPos, dwAhead.rightPos).multiplyScalar(0.5);
    const fwd = new THREE.Vector3(midAhead.x - mid.x, 0, midAhead.z - mid.z);
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    else fwd.normalize();

    // Restart near the height that was lost, never above the old bench cap: a crash must not refill the glide budget.
    const safeY = Math.min((dw.leftY + dw.rightY) * 0.5 + 16, Math.max(dw.riverY + 38, this.crashY + 10));
    // Down in a narrow gorge, or beside a Moria hall, that spot can face rock and crash again before the pilot can turn,
    // over and over until the run ends. Take the first clear spot over the ledge midpoint or the river, rising only as
    // far as it takes.
    const probeDirs = [
      fwd,
      new THREE.Vector3(-fwd.z, 0, fwd.x),
      new THREE.Vector3(fwd.z, 0, -fwd.x),
      new THREE.Vector3(0, -1, 0),
      new THREE.Vector3(0, 1, 0),
    ];
    const spot = new THREE.Vector3();
    const respawnClear = (p: THREE.Vector3) =>
      probeDirs.every((d, i) => !this.obstacles.castRay(p, d, i === 0 ? RESPAWN_CLEAR_AHEAD : RESPAWN_CLEAR_SIDE, resumeS));
    let placed = false;
    for (let lift = 0; lift <= RESPAWN_MAX_LIFT && !placed; lift += 8) {
      for (const c of [mid, dw.riverCenter]) {
        spot.set(c.x, safeY + lift, c.z);
        if (respawnClear(spot)) {
          placed = true;
          break;
        }
      }
    }
    if (!placed) spot.set(mid.x, safeY, mid.z);
    this.s = resumeS;
    this.worldPos.copy(spot);
    this.y = spot.y;
    this.yaw = Math.atan2(-fwd.x, -fwd.z);
    this.pitch = CRUISE_PITCH;
    this.roll = 0;
    this.rollInput = 0;
    this.pitchInput = 0;
    this.visualRollOffset = 0;
    this.rollQueuedDir = 0;
    this.rollQueueTimer = 0;
    this.rollKeyWasHeld = false;
    this.stalling = false;
    this.inThermal = false;
    this.flaring = false;
    this.tucking = false;
    this.boostCharge = 1.0;
    this.skimAccum = 0;
    this.proximity = 0;
    this.nearWater = false;
    this.outOfBounds = false;
    this.speed = CRUISE_SPEED;
    this.climbRate = -1.8;
    this.collisionGrace = 1.4;
    this.projectOntoPath();
    this.syncOrientationAndVelocity();
    this.snapInterpolationToCurrent();
  }

  /** Helpful contextual flight cue for HUD alert banner (upcoming ring, bridge dive, thermal, stall, or OOB). */
  /** The first ring still to be threaded (rings are sorted along the canyon). */
  nextRing(): GliderRingDef | null {
    for (let i = 0; i < this.course.rings.length; i++) {
      const r = this.course.rings[i];
      if (!r.passed && !r.missed) return r;
    }
    return null;
  }

  getFlightCue(): { text: string; warning: boolean } | null {
    if (this.outOfBounds) {
      return { text: 'RETURN TO CANYON CORRIDOR', warning: true };
    }
    if (this.stalling) {
      return { text: 'STALL WARNING · PITCH DOWN [W]', warning: true };
    }
    if (this.inThermal) {
      return { text: `THERMAL UPDRAFT · +${Math.max(1, Math.round(this.climbRate))} M/S`, warning: false };
    }

    // Look ahead for the closest upcoming ring or thermal within 240m
    for (let i = 0; i < this.course.rings.length; i++) {
      const r = this.course.rings[i];
      if (r.passed) continue;
      const ds = r.s - this.s;
      if (ds > 10 && ds < 230) {
        const dy = r.position.y - this.worldPos.y;
        const altHint = dy > 18 ? ' · HIGH' : dy < -18 ? ' · DIVE LOW' : '';
        if (r.kind === 'finish') {
          return { text: `CANYON MOUTH FINISH · ${Math.round(ds)}M`, warning: false };
        }
        if (r.kind === 'under_bridge') {
          return { text: `DIVE UNDER BRIDGE · ${Math.round(ds)}M`, warning: false };
        }
        if (r.kind === 'slalom') {
          return { text: `SLALOM RIBBON · ${Math.round(ds)}M${altHint}`, warning: false };
        }
        if (r.kind === 'boost') {
          return { text: `JET STREAM RING · ${Math.round(ds)}M${altHint}`, warning: false };
        }
        return {
          text: `${r.kind === 'river' ? 'RIVER GATE' : 'SKY RING'} · ${Math.round(ds)}M${altHint}`,
          warning: false,
        };
      }
      if (ds >= 230) break;
    }

    return null;
  }

  get lastClearanceMeters(): number {
    return this.lastCliffClearance;
  }
}
