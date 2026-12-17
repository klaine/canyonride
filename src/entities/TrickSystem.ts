import { InputManager } from '../core/InputManager';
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

  // Per-jump accumulators
  spinYaw = 0;
  whipYaw = 0;
  airRoll = 0;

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
  private poseHoldTime = 0;
  private jumpRawPoints = 0;
  private jumpLabels: string[] = [];

  private nextCalloutId = 1;
  readonly recentCallouts: CalloutItem[] = [];
  private onCalloutCb?: (item: CalloutItem) => void;

  setCalloutListener(cb: (item: CalloutItem) => void): void {
    this.onCalloutCb = cb;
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
    this.poseHoldTime = 0;
    this.jumpRawPoints = 0;
    this.jumpLabels = [];
    this.currentStuntPose = 'none';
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
  beginAir(expectedAirTime: number, input: InputManager): void {
    this.expectedAirTime = expectedAirTime;
    this.flipSpeed = FLIP_SPEED;
    this.frontflipCarried = input.airFrontflip;
    this.backflipCarried = input.airBackflip;
    this.steerCarried = Math.abs(input.steerAxis) > 0.12;
    this.flipRate = 0;
    this.poseHoldTime = 0;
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
    input: InputManager,
    currentPitch: number,
    targetSlopePitch: number,
    isDescending: boolean
  ): number {
    if (this.comboTimer > 0) {
      // Slow combo decay while airborne so big air rewards chain cleanly
      this.comboTimer = Math.max(0.15, this.comboTimer - dt * 0.25);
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
      if (this.flipRate === 0 && Math.abs(this.airPitchAccum) < 0.2 && this.expectedAirTime >= REAL_JUMP_AIR_TIME) {
        // With little air left (short ledge or late press), spin just fast enough to get all the way round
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
      const label =
        this.backflipsDone >= 3
          ? 'TRIPLE BACKFLIP'
          : this.backflipsDone === 2
            ? 'DOUBLE BACKFLIP'
            : 'BACKFLIP';
      const pts = this.backflipsDone >= 3 ? 650 : this.backflipsDone === 2 ? 450 : 250;
      this.jumpRawPoints += pts;
      this.jumpLabels.push(label);
      this.pushCallout(`${label} (AIR)`, pts, 'trick', false);
    }
    if (-this.airPitchAccum > FLIP_COMPLETE_RAD * (this.frontflipsDone + 1)) {
      this.frontflipsDone++;
      const label =
        this.frontflipsDone >= 3
          ? 'TRIPLE FRONTFLIP'
          : this.frontflipsDone === 2
            ? 'DOUBLE FRONTFLIP'
            : 'FRONTFLIP';
      const pts = this.frontflipsDone >= 3 ? 675 : this.frontflipsDone === 2 ? 475 : 275;
      this.jumpRawPoints += pts;
      this.jumpLabels.push(label);
      this.pushCallout(`${label} (AIR)`, pts, 'trick', false);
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
          const label =
            this.spinsDone >= 3 ? '1080 SPIN' : this.spinsDone === 2 ? '720 SPIN' : '360 SPIN';
          const pts = this.spinsDone >= 3 ? 720 : this.spinsDone === 2 ? 500 : 280;
          this.jumpRawPoints += pts;
          this.jumpLabels.push(label);
          this.pushCallout(`${label} (AIR)`, pts, 'trick', false);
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
    if (airTime > 0.14 && input.supermanHeld) {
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
    groundSlopePitch: number
  ): LandingReport {
    const pitchErr = Math.abs(wrapAngle(bikePitch - groundSlopePitch));
    const yawErr = Math.abs(wrapAngle(this.spinYaw));
    const whipErr = Math.abs(this.whipYaw);
    const totalErr = Math.max(pitchErr, yawErr * 0.85, whipErr * 0.55);

    const hadTricks = this.jumpRawPoints > 0;
    const bigAirPts = airTime > 0.9 ? Math.round(airTime * 75) : 0;
    const rawTotal = (this.jumpRawPoints + (hadTricks ? bigAirPts : 0)) * this.trickValue;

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
      };
    } else if (totalErr > 0.56 && airTime > 0.35) {
      // Sloppy / sketchy landing
      const pts = Math.round(rawTotal * 0.5);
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
        };
      } else {
        report = {
          grade: 'sloppy',
          pointsAwarded: 0,
          speedBonus: -3.0,
          healBonus: 0,
          damage: 0,
          summaryLabel: 'HEAVY',
        };
      }
    } else {
      // Clean stomped landing!
      if (rawTotal > 0) {
        const distinct = Math.max(1, this.jumpLabels.length);
        this.bumpMultiplier(distinct);
        this.tricksLanded += distinct;
        const label = this.jumpLabels.join(' + ') || 'CLEAN AIR';
        const awarded = this.pushCallout(`STOMPED ${label}`, rawTotal, 'trick', true);
        const heal = rawTotal >= 400 ? 6 : 3;
        report = {
          grade: 'clean',
          pointsAwarded: awarded,
          speedBonus: 3.5,
          healBonus: heal,
          damage: 0,
          summaryLabel: label,
        };
      } else if (airTime > 0.85) {
        const awarded = this.pushCallout('CLEAN DROP', 120, 'trick', true);
        report = {
          grade: 'clean',
          pointsAwarded: awarded,
          speedBonus: 2.2,
          healBonus: 0,
          damage: 0,
          summaryLabel: 'CLEAN DROP',
        };
      } else {
        report = {
          grade: 'clean',
          pointsAwarded: 0,
          speedBonus: 0.8,
          healBonus: 0,
          damage: 0,
          summaryLabel: '',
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
