import type { PlayerInput } from '../core/InputManager';
import { RiderStuntPose } from './DirtBike';

export interface CalloutItem {
  id: number;
  label: string;
  points: number;
  kind: 'trick' | 'kill' | 'target' | 'bonus' | 'crash';
}

export interface LandingReport {
  grade: 'clean' | 'sloppy' | 'crash';
  pointsAwarded: number;
  speedBonus: number;
  healBonus: number;
  damage: number;
  summaryLabel: string;
  /** 0..1 touchdown severity from relative vertical impact speed (scales thud, dust, rumble & fork soak). */
  impact: number;
}

/** Predicted air time (s) from which a take-off counts as a real jump (kickers & ledges give 0.8+), enabling adaptive flip speed. */
const REAL_JUMP_AIR_TIME = 0.75;

/** Normal flip & 360 speeds (rad/s), used whenever the jump is long enough for a full rotation. */
const FLIP_SPEED = 5.45;
const SPIN_SPEED = 4.95;
/** Fastest either may spin up to on a short ledge (rad/s). */
const MAX_FLIP_SPEED = 8.4;
/** Rotation a held key should finish before touchdown (rad), and the time kept spare to level out (s). */
const FULL_FLIP = 6.15;
const LANDING_MARGIN = 0.1;
/** Completion threshold for flips and 360 spins (~317 deg): stays inside the post-trick auto-level window. */
const FLIP_COMPLETE_RAD = Math.PI * 1.76;
const SPIN_COMPLETE_RAD = Math.PI * 1.76;

interface AutoTrickPlan {
  leadIn: number;
  duration: number;
  pitchTurns: number; // +1 backflip, -1 frontflip, +2 double backflip, -2 double frontflip
  spinTurns: number;  // ±1 360, ±2 720
  hasWhip: boolean;
  whipSign: -1 | 1;
  pose: RiderStuntPose;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function wrapAngle(a: number): number {
  let x = (a + Math.PI) % (Math.PI * 2);
  if (x < 0) x += Math.PI * 2;
  return x - Math.PI;
}

export class TrickSystem {
  score = 0;
  multiplier = 1;
  bestMultiplier = 1;
  comboTimer = 0;
  readonly comboMaxDuration = 5.0;

  tricksLanded = 0;
  currentStuntPose: RiderStuntPose = 'none';

  /** What tricks are worth where the bike took off (the trick bowl pays double). */
  trickValue = 1;

  /**
   * When ON (default), automatically selects & executes a landable trick sized to the jump's hangtime,
   * leaving W/S/A/D free for pure throttle, braking, and steering without accidental flips or spins.
   */
  autoTricks = true;

  // Per-jump accumulators
  spinYaw = 0;
  whipYaw = 0;
  airRoll = 0;

  private autoPlan: AutoTrickPlan | null = null;
  private autoPitchApplied = 0;
  private autoTrickSeq = 0;

  private flipSpeed = FLIP_SPEED;
  private expectedAirTime = 0;
  private frontflipCarried = false;
  private backflipCarried = false;
  /** Still steering the corner the bike took off from; spins need a fresh press. */
  private steerCarried = false;
  private spinSpeed = SPIN_SPEED;
  private flipRate = 0;
  private airPitchAccum = 0;
  private airSpinAccum = 0;
  private backflipsDone = 0;
  private frontflipsDone = 0;
  private spinsDone = 0;
  private whipAwarded = false;
  private nacAwarded = false;
  private superAwarded = false;
  private heelAwarded = false;
  private poseHoldTime = 0;
  private jumpRawPoints = 0;
  private jumpLabels: string[] = [];

  private nextCalloutId = 1;
  readonly recentCallouts: CalloutItem[] = [];
  private onCalloutCb?: (item: CalloutItem) => void;

  setCalloutListener(cb: (item: CalloutItem) => void): void {
    this.onCalloutCb = cb;
  }

  /** A rotation milestone replaces the previous tier's label, so a double flip is one trick, not two. */
  private awardRotation(kind: 'back' | 'front' | 'spin', count: number): void {
    const tier = Math.min(3, count);
    const labels =
      kind === 'back'
        ? ['BACKFLIP', 'DOUBLE BACKFLIP', 'TRIPLE BACKFLIP']
        : kind === 'front'
          ? ['FRONTFLIP', 'DOUBLE FRONTFLIP', 'TRIPLE FRONTFLIP']
          : ['360 SPIN', '720 SPIN', '1080 SPIN'];
    const points = kind === 'back' ? [250, 450, 650] : kind === 'front' ? [275, 475, 675] : [280, 500, 720];
    const label = labels[tier - 1];
    this.jumpRawPoints += points[tier - 1];
    const at = tier > 1 ? this.jumpLabels.indexOf(count > 3 ? label : labels[tier - 2]) : -1;
    if (at >= 0) this.jumpLabels[at] = label;
    else this.jumpLabels.push(label);
    this.pushCallout(`${label} (AIR)`, points[tier - 1], 'trick', false);
  }

  pushCallout(label: string, points: number, kind: CalloutItem['kind'], addScore = true): number {
    const awarded = addScore ? points * this.multiplier : 0;
    if (addScore && points > 0) {
      this.score += awarded;
      this.comboTimer = this.comboMaxDuration;
    }
    const item: CalloutItem = {
      id: this.nextCalloutId++,
      label,
      points: awarded || points,
      kind,
    };
    this.recentCallouts.unshift(item);
    if (this.recentCallouts.length > 5) this.recentCallouts.pop();
    this.onCalloutCb?.(item);
    return awarded;
  }

  bumpMultiplier(amount = 1): void {
    this.multiplier = Math.min(10, this.multiplier + amount);
    if (this.multiplier > this.bestMultiplier) this.bestMultiplier = this.multiplier;
    this.comboTimer = this.comboMaxDuration;
  }

  breakCombo(): void {
    this.multiplier = 1;
    this.comboTimer = 0;
    this.resetAirState();
  }

  resetAirState(): void {
    this.flipSpeed = FLIP_SPEED;
    this.expectedAirTime = 0;
    this.frontflipCarried = false;
    this.backflipCarried = false;
    this.steerCarried = false;
    this.flipRate = 0;
    this.airPitchAccum = 0;
    this.airSpinAccum = 0;
    this.spinYaw = 0;
    this.whipYaw = 0;
    this.airRoll = 0;
    this.backflipsDone = 0;
    this.frontflipsDone = 0;
    this.spinsDone = 0;
    this.whipAwarded = false;
    this.nacAwarded = false;
    this.superAwarded = false;
    this.heelAwarded = false;
    this.poseHoldTime = 0;
    this.jumpRawPoints = 0;
    this.jumpLabels = [];
    this.currentStuntPose = 'none';
    this.autoPlan = null;
    this.autoPitchApplied = 0;
  }

  updateGrounded(dt: number): void {
    if (this.comboTimer > 0) {
      this.comboTimer = Math.max(0, this.comboTimer - dt);
      if (this.comboTimer === 0 && this.multiplier > 1) {
        this.multiplier = 1;
      }
    }
    this.spinYaw *= Math.exp(-12 * dt);
    this.whipYaw *= Math.exp(-12 * dt);
    this.airRoll *= Math.exp(-12 * dt);
    this.currentStuntPose = 'none';
  }

  /** Call at take-off with the predicted time until touchdown. */
  beginAir(expectedAirTime: number, input: PlayerInput): void {
    this.expectedAirTime = expectedAirTime;
    this.flipSpeed = FLIP_SPEED;
    this.frontflipCarried = input.airFrontflip;
    this.backflipCarried = input.airBackflip;
    this.steerCarried = Math.abs(input.steerAxis) > 0.12;
    this.flipRate = 0;
    this.poseHoldTime = 0;
    this.autoPlan = null;
    this.autoPitchApplied = 0;

    if (this.autoTricks && expectedAirTime >= 0.56) {
      this.autoPlan = this.planAutoTrick(expectedAirTime);
    }
  }

  /** Picks a varied, guaranteed-landable trick combo sized strictly to the jump's predicted hangtime. */
  private planAutoTrick(expectedAirTime: number): AutoTrickPlan {
    const seq = this.autoTrickSeq++;
    const sign: -1 | 1 = seq % 2 === 0 ? 1 : -1;
    const leadIn = 0.08;
    const duration = Math.max(0.32, expectedAirTime - 0.24);

    if (expectedAirTime < 0.88) {
      // Short hop / lip pop: crisp whip or one-handed pose that finishes well before touchdown
      const pick = seq % 3;
      return {
        leadIn,
        duration,
        pitchTurns: 0,
        spinTurns: 0,
        hasWhip: pick === 0,
        whipSign: sign,
        pose: pick === 1 ? 'nacnac' : pick === 2 ? 'superman' : 'none',
      };
    }

    if (expectedAirTime < 1.48) {
      // Medium kicker / step-up: single rotation or whip + grab combo
      const pick = seq % 4;
      if (pick === 0) return { leadIn, duration, pitchTurns: 1, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'none' };
      if (pick === 1) return { leadIn, duration, pitchTurns: 0, spinTurns: sign, hasWhip: false, whipSign: sign, pose: 'none' };
      if (pick === 2) return { leadIn, duration, pitchTurns: -1, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'none' };
      return { leadIn, duration, pitchTurns: 0, spinTurns: 0, hasWhip: true, whipSign: sign, pose: 'superman' };
    }

    if (expectedAirTime < 2.2) {
      // Big air / strata drop / chasm jump: rotation + pose or clean double rotation when hangtime >= 1.72s
      const canDouble = expectedAirTime >= 1.72;
      const pick = seq % 5;
      if (pick === 0) return { leadIn, duration, pitchTurns: 1, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'superman' };
      if (pick === 1) return { leadIn, duration, pitchTurns: 0, spinTurns: sign, hasWhip: true, whipSign: sign, pose: 'none' };
      if (pick === 2) {
        return {
          leadIn,
          duration,
          pitchTurns: canDouble ? 2 : 1,
          spinTurns: 0,
          hasWhip: false,
          whipSign: sign,
          pose: canDouble ? 'none' : 'nacnac',
        };
      }
      if (pick === 3) return { leadIn, duration, pitchTurns: -1, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'nacnac' };
      return {
        leadIn,
        duration,
        pitchTurns: 0,
        spinTurns: canDouble ? sign * 2 : sign,
        hasWhip: false,
        whipSign: sign,
        pose: canDouble ? 'none' : 'superman',
      };
    }

    // Massive multi-level tier drop (>= 2.2s hangtime): showstopper double rotation + pose / whip!
    const pick = seq % 3;
    if (pick === 0) return { leadIn, duration, pitchTurns: 2, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'superman' };
    if (pick === 1) return { leadIn, duration, pitchTurns: 0, spinTurns: sign * 2, hasWhip: true, whipSign: sign, pose: 'none' };
    return { leadIn, duration, pitchTurns: -2, spinTurns: 0, hasWhip: false, whipSign: sign, pose: 'nacnac' };
  }

  /** Just fast enough to get all the way round in the air that's left. */
  private rotationSpeed(normal: number, airTime: number): number {
    const timeLeft = Math.max(0.1, this.expectedAirTime - airTime - LANDING_MARGIN);
    return Math.min(MAX_FLIP_SPEED, Math.max(normal, FULL_FLIP / timeLeft));
  }

  /**
   * Updates mid-air flips, spins, whips, and rider pose tricks.
   * Returns pitch delta to apply to physics pitch.
   */
  updateAirborne(
    dt: number,
    airTime: number,
    input: PlayerInput,
    currentPitch: number,
    targetSlopePitch: number,
    isDescending: boolean
  ): number {
    if (this.comboTimer > 0) {
      // Slow combo decay while airborne so big air rewards chain cleanly
      this.comboTimer = Math.max(0.15, this.comboTimer - dt * 0.25);
    }

    // Auto Tricks mode (ON by default): smoothly executes the airtime-fitted trick plan while leaving
    // W/S/A/D completely free for throttle, braking, and steering (zero accidental flips/spins!).
    if (this.autoTricks) {
      let dPitch = 0;
      const plan = this.autoPlan;
      if (plan) {
        const u = clamp01((airTime - plan.leadIn) / plan.duration);
        const eased = u * u * (3 - 2 * u);

        // 1. Eased flip pitch rotation (completes cleanly before landing, then tracks landing slope)
        if (plan.pitchTurns !== 0) {
          const desiredPitch = plan.pitchTurns * Math.PI * 2 * eased;
          dPitch = desiredPitch - this.autoPitchApplied;
          this.autoPitchApplied = desiredPitch;
          this.airPitchAccum += dPitch;
        }
        if ((plan.pitchTurns === 0 || u >= 0.88) && (isDescending || u >= 0.92)) {
          const err = wrapAngle(targetSlopePitch - (currentPitch + dPitch));
          dPitch += err * Math.min(1, dt * 10.5);
        }

        // 2. Eased 360 / 720 yaw spin
        if (plan.spinTurns !== 0) {
          const desiredSpin = plan.spinTurns * Math.PI * 2 * eased;
          this.spinYaw = desiredSpin;
          this.airSpinAccum = desiredSpin;
        } else {
          this.spinYaw *= Math.exp(-10 * dt);
        }

        // 3. Smooth whip envelope (peaks mid-jump, returns flat to 0 before touchdown)
        if (plan.hasWhip) {
          const whipEnv = Math.sin(Math.PI * u);
          this.whipYaw = plan.whipSign * 1.05 * whipEnv;
          this.airRoll = plan.whipSign * 0.72 * whipEnv;
          if (!this.whipAwarded && u >= 0.42) {
            this.whipAwarded = true;
            this.jumpRawPoints += 200;
            this.jumpLabels.push('TAILWHIP');
            this.pushCallout('MOTOCROSS WHIP', 200, 'trick', false);
          }
        } else {
          this.whipYaw *= Math.exp(-10 * dt);
          this.airRoll *= Math.exp(-10 * dt);
        }

        // 4. Rider stunt pose (cleanly releases before touchdown)
        if (plan.pose !== 'none' && u >= 0.14 && u <= 0.78) {
          this.currentStuntPose = plan.pose;
          if (plan.pose === 'superman' && !this.superAwarded && u >= 0.36) {
            this.superAwarded = true;
            this.jumpRawPoints += 225;
            this.jumpLabels.push('SUPERMAN GRAB');
            this.pushCallout('SUPERMAN PISTOL-GRAB', 225, 'trick', false);
          } else if (plan.pose === 'nacnac' && !this.nacAwarded && u >= 0.36) {
            this.nacAwarded = true;
            this.jumpRawPoints += 175;
            this.jumpLabels.push('NAC-NAC');
            this.pushCallout('ONE-HANDED NAC-NAC', 175, 'trick', false);
          }
        } else {
          this.currentStuntPose = 'none';
        }

        // Award completed rotation milestones as the auto-trick completes them
        if (this.airPitchAccum > FLIP_COMPLETE_RAD * (this.backflipsDone + 1)) {
          this.backflipsDone++;
          this.awardRotation('back', this.backflipsDone);
        }
        if (-this.airPitchAccum > FLIP_COMPLETE_RAD * (this.frontflipsDone + 1)) {
          this.frontflipsDone++;
          this.awardRotation('front', this.frontflipsDone);
        }
        if (Math.abs(this.airSpinAccum) > SPIN_COMPLETE_RAD * (this.spinsDone + 1)) {
          this.spinsDone++;
          this.awardRotation('spin', this.spinsDone);
        }
      } else {
        // Tiny hop / unplanned air: stay level and settle smoothly onto landing slope
        if (isDescending && airTime > 0.14) {
          const err = wrapAngle(targetSlopePitch - currentPitch);
          dPitch = err * Math.min(1, dt * 8.0);
        }
        this.spinYaw *= Math.exp(-10 * dt);
        this.whipYaw *= Math.exp(-10 * dt);
        this.airRoll *= Math.exp(-10 * dt);
        this.currentStuntPose = 'none';
      }
      return dPitch;
    }

    let dPitch = 0;

    // Frontflip (W / Up Stick) / Backflip (S / Down Stick): require a fresh press after takeoff so holding
    // throttle/brake off a kicker or drop never triggers an accidental flip. Fresh presses start immediately
    // at the lip with adaptive rotation speed to comfortably complete even on short ledges.
    if (!input.airFrontflip) this.frontflipCarried = false;
    if (!input.airBackflip) this.backflipCarried = false;
    const flipDir =
      input.airFrontflip && !this.frontflipCarried
        ? -1
        : input.airBackflip && !this.backflipCarried
          ? 1
          : 0;
    if (flipDir !== 0) {
      if (this.flipRate === 0 && this.expectedAirTime >= REAL_JUMP_AIR_TIME) {
        // Recompute adaptive rotation speed whenever initiating a fresh flip so 2nd+ flips aren't stuck at flip #1's speed
        this.flipSpeed = this.rotationSpeed(FLIP_SPEED, airTime);
      }
      // Short ease-in so the rotation rolls off the lip instead of snapping
      this.flipRate += (flipDir * this.flipSpeed - this.flipRate) * Math.min(1, dt * 24);
      dPitch = this.flipRate * dt;
      this.airPitchAccum += dPitch;
    } else {
      this.flipRate = 0;
    }
    if (flipDir === 0 && isDescending && airTime > 0.22) {
      // Upright pitch assist toward landing slope; wider snap window once a flip is completed so releasing
      // right on the "(AIR)" callout cleanly stomps the landing instead of wiping out.
      const err = wrapAngle(targetSlopePitch - currentPitch);
      const didFlip = this.backflipsDone + this.frontflipsDone > 0;
      const assistWindow = didFlip ? 1.12 : 0.92;
      const assistRate = didFlip ? 6.8 : 5.4;
      if (Math.abs(err) < assistWindow) {
        dPitch = err * Math.min(1, dt * assistRate);
      }
    }

    // Track completed full flips (aligned with post-flip auto-level window)
    if (this.airPitchAccum > FLIP_COMPLETE_RAD * (this.backflipsDone + 1)) {
      this.backflipsDone++;
      this.awardRotation('back', this.backflipsDone);
    }
    if (-this.airPitchAccum > FLIP_COMPLETE_RAD * (this.frontflipsDone + 1)) {
      this.frontflipsDone++;
      this.awardRotation('front', this.frontflipsDone);
    }

    // Whip (Shift + A/D or Touch WHIP button) vs 360 Spin (A/D or Touch Stick X)
    const whipDir = input.whipDir;
    const steerDir = input.steerAxis;
    if (Math.abs(whipDir) > 0.05 && airTime > 0.14) {
      // Prevent releasing Shift/WHIP one frame before A/D from accidentally kicking into a 360 spin
      this.steerCarried = true;
      const targetWhip = -whipDir * 1.05;
      const targetRoll = -whipDir * 0.78;
      this.whipYaw += (targetWhip - this.whipYaw) * Math.min(1, dt * 10);
      this.airRoll += (targetRoll - this.airRoll) * Math.min(1, dt * 10);
      if (!this.whipAwarded && Math.abs(this.whipYaw) > 0.75) {
        this.whipAwarded = true;
        this.jumpRawPoints += 200;
        this.jumpLabels.push('TAILWHIP');
        this.pushCallout('MOTOCROSS WHIP', 200, 'trick', false);
      }
    } else {
      this.whipYaw *= Math.exp(-9.0 * dt);
      this.airRoll *= Math.exp(-9.0 * dt);

      if (Math.abs(steerDir) <= 0.12) this.steerCarried = false;
      if (Math.abs(steerDir) > 0.12 && airTime > 0.14 && !this.steerCarried) {
        if (Math.abs(this.airSpinAccum) < 0.05) {
          this.spinSpeed =
            this.expectedAirTime >= REAL_JUMP_AIR_TIME ? this.rotationSpeed(SPIN_SPEED, airTime) : SPIN_SPEED;
        }
        const dSpin = -steerDir * this.spinSpeed * dt;
        this.spinYaw += dSpin;
        // Signed accumulation prevents A/D wiggle exploits from awarding free 360/720s
        this.airSpinAccum += dSpin;
        if (Math.abs(this.airSpinAccum) > SPIN_COMPLETE_RAD * (this.spinsDone + 1)) {
          this.spinsDone++;
          this.awardRotation('spin', this.spinsDone);
        }
      } else if (isDescending && airTime > 0.24) {
        // Spin settle assist near upright (wider window after completing a spin)
        const spinErr = wrapAngle(-this.spinYaw);
        const spinWindow = this.spinsDone > 0 ? 1.05 : 0.72;
        const spinRate = this.spinsDone > 0 ? 6.2 : 4.8;
        if (Math.abs(spinErr) < spinWindow) {
          this.spinYaw += spinErr * Math.min(1, dt * spinRate);
        }
      }
    }

    // Stunt Pose Modifiers: Q / Touch NAC = One-Handed Nac-Nac, E / Touch SUPER = Superman Pistol-Grab
    // Require a brief deliberate hold (0.14s) so stunts feel earned rather than 1-frame freebies
    if (airTime > 0.14 && input.supermanHeld && input.nacHeld) {
      // Both stunt keys together: hands off, feet kicked up and clicked. Manual only, never planned
      if (this.currentStuntPose !== 'heelclicker') this.poseHoldTime = 0;
      this.currentStuntPose = 'heelclicker';
      this.poseHoldTime += dt;
      if (!this.heelAwarded && this.poseHoldTime >= 0.14) {
        this.heelAwarded = true;
        this.jumpRawPoints += 260;
        this.jumpLabels.push('HEEL CLICKER');
        this.pushCallout('HEEL CLICKER', 260, 'trick', false);
      }
    } else if (airTime > 0.14 && input.supermanHeld) {
      if (this.currentStuntPose !== 'superman') this.poseHoldTime = 0;
      this.currentStuntPose = 'superman';
      this.poseHoldTime += dt;
      if (!this.superAwarded && this.poseHoldTime >= 0.14) {
        this.superAwarded = true;
        this.jumpRawPoints += 225;
        this.jumpLabels.push('SUPERMAN GRAB');
        this.pushCallout('SUPERMAN PISTOL-GRAB', 225, 'trick', false);
      }
    } else if (airTime > 0.14 && input.nacHeld) {
      if (this.currentStuntPose !== 'nacnac') this.poseHoldTime = 0;
      this.currentStuntPose = 'nacnac';
      this.poseHoldTime += dt;
      if (!this.nacAwarded && this.poseHoldTime >= 0.14) {
        this.nacAwarded = true;
        this.jumpRawPoints += 175;
        this.jumpLabels.push('NAC-NAC');
        this.pushCallout('ONE-HANDED NAC-NAC', 175, 'trick', false);
      }
    } else {
      this.currentStuntPose = 'none';
      this.poseHoldTime = 0;
    }

    return dPitch;
  }

  evaluateLanding(
    airTime: number,
    bikePitch: number,
    groundSlopePitch: number,
    impact = 1.0
  ): LandingReport {
    const pitchErr = Math.abs(wrapAngle(bikePitch - groundSlopePitch));
    const yawErr = Math.abs(wrapAngle(this.spinYaw));
    const whipErr = Math.abs(this.whipYaw);
    const clampedImpact = clamp01(impact);
    // Auto Tricks guarantees a cleanly landable attitude even if an unexpected ridge/bump shortens airtime
    const totalErr =
      this.autoTricks && this.autoPlan !== null
        ? 0
        : Math.max(pitchErr, yawErr * 0.85, whipErr * 0.55);

    const hadTricks = this.jumpRawPoints > 0;
    const bigAirPts = airTime > 0.9 ? Math.round(airTime * 75) : 0;
    // Manual execution risks a wipeout, so a clean landing pays a premium (extra for a near-perfect one).
    const manualPremium = !this.autoTricks && hadTricks ? (totalErr < 0.12 ? 1.5 * 1.25 : 1.5) : 1;
    const rawTotal = Math.round((this.jumpRawPoints + (hadTricks ? bigAirPts : 0)) * this.trickValue * manualPremium);

    let report: LandingReport;

    if (totalErr > 0.98 && airTime > 0.35) {
      // Wipeout crash!
      this.breakCombo();
      this.pushCallout('WIPEOUT CRASH', 0, 'crash', false);
      report = {
        grade: 'crash',
        pointsAwarded: 0,
        speedBonus: 0,
        healBonus: 0,
        damage: 24,
        summaryLabel: 'WIPEOUT',
        impact: 1.0,
      };
    } else if (totalErr > 0.56 && airTime > 0.35) {
      // Sloppy / sketchy landing: half the base value, without the clean-landing manual premium
      const pts = Math.round((rawTotal / manualPremium) * 0.5);
      if (pts > 0) {
        this.tricksLanded += Math.max(1, this.jumpLabels.length);
        const awarded = this.pushCallout(`SKETCHY LANDING`, pts, 'trick', true);
        report = {
          grade: 'sloppy',
          pointsAwarded: awarded,
          speedBonus: -4.0,
          healBonus: 0,
          damage: 0,
          summaryLabel: 'SKETCHY',
          impact: Math.max(0.7, clampedImpact),
        };
      } else {
        report = {
          grade: 'sloppy',
          pointsAwarded: 0,
          speedBonus: -3.0,
          healBonus: 0,
          damage: 0,
          summaryLabel: 'HEAVY',
          impact: Math.max(0.7, clampedImpact),
        };
      }
    } else {
      // Clean stomped landing!
      if (rawTotal > 0) {
        const distinct = Math.max(1, this.jumpLabels.length);
        // Auto plans stack several labels per jump, so they only raise the multiplier once.
        this.bumpMultiplier(this.autoTricks ? 1 : distinct);
        this.tricksLanded += distinct;
        const label = this.jumpLabels.join(' + ') || 'CLEAN AIR';
        const awarded = this.pushCallout(`STOMPED ${label}`, rawTotal, 'trick', true);
        if (manualPremium > 1) {
          this.pushCallout(manualPremium > 1.5 ? 'MANUAL PERFECT x1.9' : 'MANUAL x1.5', 0, 'trick', false);
        }
        const heal = rawTotal >= 400 ? 6 : 3;
        report = {
          grade: 'clean',
          pointsAwarded: awarded,
          speedBonus: 3.5,
          healBonus: heal,
          damage: 0,
          summaryLabel: label,
          impact: Math.max(0.55, clampedImpact),
        };
      } else if (airTime > 0.85) {
        this.bumpMultiplier(1);
        const awarded = this.pushCallout('CLEAN DROP', 120 * this.trickValue, 'trick', true);
        report = {
          grade: 'clean',
          pointsAwarded: awarded,
          speedBonus: 2.2,
          healBonus: 0,
          damage: 0,
          summaryLabel: 'CLEAN DROP',
          impact: Math.max(0.6, clampedImpact),
        };
      } else {
        const hopBonus = clamp01((airTime - 0.22) / 0.30) * 0.8;
        report = {
          grade: 'clean',
          pointsAwarded: 0,
          speedBonus: hopBonus,
          healBonus: 0,
          damage: 0,
          summaryLabel: '',
          impact: clampedImpact,
        };
      }
    }

    this.resetAirState();
    return report;
  }

  resetRun(): void {
    this.score = 0;
    this.multiplier = 1;
    this.bestMultiplier = 1;
    this.comboTimer = 0;
    this.tricksLanded = 0;
    this.recentCallouts.length = 0;
    this.resetAirState();
  }
}
