/**
 * A small tabletop-style to-hit check for shots that auto-aim lined up.
 *
 * When the rider aims by hand, the sight decides: on target is a hit. When auto-aim does the pointing there
 * is no skill in the sight, so the shot is settled the way a role-playing game would settle it instead:
 * roll a d20, add the shooter's modifiers, and beat the target's defence. Nothing is shown for it beyond
 * what a shot already shows: a miss sends the tracer wide, a critical hit lights the gold hit marker.
 *
 * Kept free of three.js and the DOM so it can be rolled and tested headless.
 */

export type DiceTargetKind = 'bandit_head' | 'bandit_body' | 'bullseye' | 'barrel' | 'rival_rider';

export type ShotOutcome = 'fumble' | 'miss' | 'hit' | 'crit';

/** Everything about a shot that shifts its odds. */
export interface ShotCheck {
  targetKind: DiceTargetKind;
  /** Muzzle to target (m). */
  distance: number;
  /** How fast the shooter is travelling (m/s). */
  shooterSpeed: number;
  airborne: boolean;
  /** How long the sight has been settled on this target (s). */
  steadyFor: number;
  /** The target is flying across the sight (a clay pigeon), which raises its defence. */
  targetMoving?: boolean;
}

export interface ShotRoll {
  /** The d20 as it landed, 1..20. */
  natural: number;
  modifier: number;
  /** What `natural + modifier` had to reach. */
  defence: number;
  outcome: ShotOutcome;
}

/** How hard each kind of target is to hit: the number a roll has to reach (its "armour class"). */
export const TARGET_DEFENCE: Record<DiceTargetKind, number> = {
  barrel: 7, // a fuel drum standing still
  bullseye: 8, // a painted board standing still
  bandit_body: 11,
  rival_rider: 13, // another bike, weaving
  bandit_head: 15,
};

/** Added to the defence of a target in flight: harder than a board, still a hit most of the time. */
export const MOVING_TARGET_DEFENCE = 3;

/** The number this shot's roll has to reach. */
export function shotDefence(check: ShotCheck): number {
  return TARGET_DEFENCE[check.targetKind] + (check.targetMoving ? MOVING_TARGET_DEFENCE : 0);
}

/** The gunslinger's own skill, added to every roll. */
const PROFICIENCY = 5;
/** Inside this range (m) the shot is point blank. */
const POINT_BLANK = 15;
const POINT_BLANK_BONUS = 2;
/** Past this range (m) every further stretch costs a point, down to the cap. */
const LONG_RANGE = 35;
const LONG_RANGE_STEP = 25;
const LONG_RANGE_CAP = -4;
/** Riding faster than this (m/s) shakes the aim: a point per stretch of extra speed. */
const STEADY_SPEED = 16;
const SPEED_STEP = 11;
const SPEED_CAP = -2;
/** Shooting out of a jump is the hard way to do it (and the way that pays a bonus). */
const AIRBORNE_PENALTY = -1;
/** Holding the sight on a target pays: a point per stretch of time, up to the cap. */
const STEADY_STEP = 0.3;
const STEADY_CAP = 3;

/** The steady-aim part of the modifier: 0 up to `STEADY_CAP`. */
function steadyBonus(steadyFor: number): number {
  return Math.min(STEADY_CAP, Math.floor(Math.max(0, steadyFor) / STEADY_STEP));
}

/** Everything added to the d20 for this shot. */
export function shotModifier(check: ShotCheck): number {
  let mod = PROFICIENCY;
  if (check.distance < POINT_BLANK) {
    mod += POINT_BLANK_BONUS;
  } else if (check.distance > LONG_RANGE) {
    mod += Math.max(LONG_RANGE_CAP, -Math.ceil((check.distance - LONG_RANGE) / LONG_RANGE_STEP));
  }
  if (check.shooterSpeed > STEADY_SPEED) {
    mod += Math.max(SPEED_CAP, -Math.ceil((check.shooterSpeed - STEADY_SPEED) / SPEED_STEP));
  }
  if (check.airborne) mod += AIRBORNE_PENALTY;
  mod += steadyBonus(check.steadyFor);
  return mod;
}

/**
 * How a given face of the die settles this shot. A natural 1 always misses and a natural 20 always crits;
 * a sight held steady for the full bonus also crits on a 19, provided the 19 hits at all.
 */
export function resolveShot(natural: number, check: ShotCheck): ShotOutcome {
  if (natural <= 1) return 'fumble';
  if (natural >= 20) return 'crit';
  if (natural + shotModifier(check) < shotDefence(check)) return 'miss';
  return natural === 19 && steadyBonus(check.steadyFor) >= STEADY_CAP ? 'crit' : 'hit';
}

/** The share of rolls (0..1) that land this shot, crits included. */
export function hitChance(check: ShotCheck): number {
  let hits = 0;
  for (let face = 1; face <= 20; face++) {
    const outcome = resolveShot(face, check);
    if (outcome === 'hit' || outcome === 'crit') hits++;
  }
  return hits / 20;
}

export class HitDice {
  /** The most recent roll. One object, rewritten by every `roll`, so firing allocates nothing. */
  readonly last: ShotRoll = { natural: 0, modifier: 0, defence: 0, outcome: 'miss' };
  rolls = 0;
  hits = 0;
  crits = 0;

  private readonly random: () => number;

  /** `random` returns [0, 1) like `Math.random`; pass a seeded one for a repeatable sequence. */
  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  /** Rolls for one shot. The returned object is `last` and is overwritten by the next roll. */
  roll(check: ShotCheck): ShotRoll {
    const natural = 1 + Math.min(19, Math.floor(this.random() * 20));
    const roll = this.last;
    roll.natural = natural;
    roll.modifier = shotModifier(check);
    roll.defence = shotDefence(check);
    roll.outcome = resolveShot(natural, check);
    this.rolls++;
    if (roll.outcome === 'hit' || roll.outcome === 'crit') this.hits++;
    if (roll.outcome === 'crit') this.crits++;
    return roll;
  }

  reset(): void {
    this.rolls = 0;
    this.hits = 0;
    this.crits = 0;
    this.last.natural = 0;
    this.last.modifier = 0;
    this.last.defence = 0;
    this.last.outcome = 'miss';
  }
}
