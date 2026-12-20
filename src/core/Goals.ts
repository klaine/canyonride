import type { CalloutItem } from '../entities/TrickSystem';
import { WALL_RIDE_LENGTH } from '../world/RunLayout';
import type { CanyonPath } from '../world/CanyonPath';
import { SeededRandom } from './SeededRandom';

/** Everything a goal can ask about, counted as the run goes. */
export interface RunTally {
  cleanSections: number;
  crashes: number;
  gapsJumped: number;
  logHops: number;
  closeCalls: number;
  wallRides: number;
  riskLines: number;
  flips: number;
  spins: number;
  tricksLanded: number;
  /** Different tricks landed at least once. */
  trickKinds: Set<string>;
  /** Most tricks landed in a single jump. */
  bestJump: number;
  bestMultiplier: number;
  longestAir: number;
  targets: number;
  airborneHits: number;
  outlaws: number;
  headshots: number;
  barrels: number;
  ridersDown: number;
  lapsCompleted: number;
  cleanLaps: number;
  gapJumpsCleared: number;
  bestLap: number | null;
  lapTimes: number[];
  ringsPassed: number;
  thermalsCaught: number;
  bridgesUnder: number;
  /** Glider slalom ribbons with every gate threaded. */
  ribbonsCleared: number;
  barrelRolls: number;
  skims: number;
  stuntsCleared: number;
  barricadesBreached: number;
  thermalBoosts: number;
  dynamiteShots: number;
  bigMomentsSurvived: number;
  rockslidesOutrun: number;
  floodsBeaten: number;
  stormsRidden: number;
  highLines: number;
  finishTime: number | null;
  nuggets: number;
}

export function createTally(): RunTally {
  return {
    cleanSections: 0,
    crashes: 0,
    gapsJumped: 0,
    logHops: 0,
    closeCalls: 0,
    wallRides: 0,
    riskLines: 0,
    flips: 0,
    spins: 0,
    tricksLanded: 0,
    trickKinds: new Set(),
    bestJump: 0,
    bestMultiplier: 1,
    longestAir: 0,
    targets: 0,
    airborneHits: 0,
    outlaws: 0,
    headshots: 0,
    barrels: 0,
    ridersDown: 0,
    lapsCompleted: 0,
    cleanLaps: 0,
    gapJumpsCleared: 0,
    bestLap: null,
    lapTimes: [],
    ringsPassed: 0,
    thermalsCaught: 0,
    bridgesUnder: 0,
    ribbonsCleared: 0,
    barrelRolls: 0,
    skims: 0,
    stuntsCleared: 0,
    barricadesBreached: 0,
    thermalBoosts: 0,
    dynamiteShots: 0,
    bigMomentsSurvived: 0,
    rockslidesOutrun: 0,
    floodsBeaten: 0,
    stormsRidden: 0,
    highLines: 0,
    finishTime: null,
    nuggets: 0,
  };
}

/**
 * Callouts are the one stream every system already reports through, so the tally listens to those.
 * Mid-air trick callouts end in "(AIR)" and don't count until the jump is stomped.
 */
export function tallyCallout(tally: RunTally, { label, kind }: CalloutItem): void {
  if (kind === 'crash') {
    // Glider grazes deflect off rock without breaking the run, so they are not a crash.
    if (!label.includes('GRAZE')) tally.crashes++;
    return;
  }
  if (label.startsWith('STOMPED ')) {
    const tricks = label.slice('STOMPED '.length).split(' + ');
    tally.tricksLanded += tricks.length;
    tally.bestJump = Math.max(tally.bestJump, tricks.length);
    for (const trick of tricks) {
      tally.trickKinds.add(
        trick.replace(/^(DOUBLE|TRIPLE) /, '').replace(/^(720|1080)/, '360')
      );
      // A double or triple is one label that carries its rotation count.
      const turns = /^(DOUBLE|720)/.test(trick) ? 2 : /^(TRIPLE|1080)/.test(trick) ? 3 : 1;
      if (trick.includes('FLIP')) tally.flips += turns;
      if (trick.includes('SPIN')) tally.spins += turns;
    }
    return;
  }
  if (label.endsWith(' CLEAN')) tally.cleanSections++;
  else if (
    label === 'CHASM TRANSFER!' ||
    label === 'TIER DROP STOMPED!' ||
    label === 'STEP-UP CLEARED!'
  ) {
    tally.gapJumpsCleared++;
    tally.gapsJumped++;
  } else if (label === 'GAP CLEARED') tally.gapsJumped++;
  else if (label === 'LOG HOP') tally.logHops++;
  else if (label === 'CLOSE CALL') tally.closeCalls++;
  else if (label === 'WALL RIDE') tally.wallRides++;
  else if (label === 'RISK LINE') tally.riskLines++;
  else if (label === 'BARREL BLAST' || label === 'CHAIN BLAST') tally.barrels++;
  else if (
    label === 'BULLSEYE' ||
    label === 'AIRBORNE DEADEYE' ||
    label === 'BLAST TARGET' ||
    label === 'CLAY PIGEON' ||
    label === 'AIRBORNE CLAY PIGEON'
  ) {
    tally.targets++;
  }
  else if (label === 'UNDER THE BRIDGE!' || label === 'THREADED ARCH!') tally.bridgesUnder++;
  else if (label === 'THERMAL SOAR') tally.thermalsCaught++;
  else if (label === 'RIBBON CLEARED') tally.ribbonsCleared++;
  else if (label === 'BARRICADE BREACHED') tally.barricadesBreached++;
  else if (label === 'THERMAL BOOST') tally.thermalBoosts++;
  else if (label === 'DEATH LOOP!' || label === 'CORKSCREW!' || label === 'LOOP CLEARED!' || label === 'CORKSCREW CLEARED!') {
    tally.stuntsCleared++;
  } else if (label === 'MID-AIR DYNAMITE' || label === 'AIRBORNE DYNAMITE SHOT') {
    tally.dynamiteShots++;
  } else if (
    label === 'OUTRAN THE ROCKSLIDE' ||
    label === 'SURVIVED THE ROCKSLIDE' ||
    label === 'RODE OUT THE STORM' ||
    label === 'BEAT THE FLOOD' ||
    label === 'BRIDGE OUT BEHIND YOU'
  ) {
    tally.bigMomentsSurvived++;
    if (label === 'OUTRAN THE ROCKSLIDE') tally.rockslidesOutrun++;
    else if (label === 'BEAT THE FLOOD') tally.floodsBeaten++;
    else if (label === 'RODE OUT THE STORM') tally.stormsRidden++;
  } else if (label.endsWith('HIGH LINE!') || label.endsWith('SHORTCUT!')) tally.highLines++;
  else if (label === 'BARREL ROLL' || label === 'PROXIMITY BARREL ROLL!') {
    tally.barrelRolls++;
    tally.tricksLanded++;
  } else if (label === 'CLIFF SKIM' || label === 'RIVER SKIM') tally.skims++;

  if (label.startsWith('AIRBORNE ') && label !== 'AIRBORNE TRICK RELOAD') tally.airborneHits++;
  if (label.includes('HEADSHOT')) tally.headshots++;
  if (label.includes('RIDER ')) tally.ridersDown++;
  if (kind === 'kill' || label.includes('RIDER ')) tally.outlaws++;
}

export type GoalState = 'open' | 'done' | 'failed';

export interface Goal {
  id: string;
  text: string;
  target: number;
  count: (tally: RunTally) => number;
  /** For goals that can be lost part-way, or only decided at the finish. */
  state?: (tally: RunTally) => GoalState;
  /** Shown with the others but never counted toward the medal. */
  bonus?: boolean;
}

export function goalState(goal: Goal, tally: RunTally): GoalState {
  if (goal.state) return goal.state(tally);
  return goal.count(tally) >= goal.target ? 'done' : 'open';
}

interface GoalContext {
  path: CanyonPath;
  enemies: boolean;
  parTime: number;
  /** Run length relative to a 2.3 km run, for scaling counts. */
  scale: number;
  /** Available glider Sky Rings (excluding finish gate). */
  totalRings: number;
  /** Slalom ribbons on the glider course. */
  ribbons: number;
}

type GoalMaker = (ctx: GoalContext, rng: SeededRandom) => Goal | null;

const destination = (path: CanyonPath) => (path.isCircuit ? 'finish' : path.climbs ? 'rim' : 'river');
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`;
const atLeast = (id: string, text: string, target: number, count: Goal['count']): Goal => ({ id, text, target, count });

const RIDING: readonly GoalMaker[] = [
  ({ path }) => {
    if (path.isCircuit) {
      return atLeast('clean_laps', 'Ride 2 clean laps', 2, (t) => t.cleanLaps);
    }
    const n = Math.max(3, Math.round(path.layout.sections.length * 0.55));
    return atLeast('clean', `Ride ${n} sections clean`, n, (t) => t.cleanSections);
  },
  ({ path, parTime }) => {
    if (path.infiniteLaps) return null;
    const limit = Math.round(parTime * 1.12);
    return {
      id: 'time',
      text: path.isCircuit
        ? `Finish ${path.totalLaps} laps in ${clock(limit)}`
        : `Reach the ${destination(path)} in ${clock(limit)}`,
      target: 1,
      count: (t) => (t.finishTime !== null && t.finishTime <= limit ? 1 : 0),
      state: (t) => (t.finishTime === null ? 'open' : t.finishTime <= limit ? 'done' : 'failed'),
    };
  },
  ({ path, parTime }) => {
    if (!path.isCircuit) return null;
    const singleLapPar = path.infiniteLaps ? parTime : parTime / Math.max(1, path.totalLaps);
    const lapLimit = Math.round(singleLapPar * 1.05);
    return {
      id: 'hotlap',
      text: `Post a lap under ${clock(lapLimit)}`,
      target: 1,
      count: (t) => (t.bestLap !== null && t.bestLap <= lapLimit ? 1 : 0),
      state: (t) =>
        t.bestLap !== null && t.bestLap <= lapLimit
          ? 'done'
          : t.finishTime !== null
            ? 'failed'
            : 'open',
    };
  },
  ({ path }) => {
    if (!path.infiniteLaps) return null;
    return atLeast('hotlap_endurance', 'Complete 3 laps in one session', 3, (t) => t.lapsCompleted);
  },
  ({ path }) => {
    if (!path.infiniteLaps) return null;
    return {
      id: 'hotlap_improve',
      text: 'Beat your Lap 1 time on a later lap',
      target: 1,
      count: (t) => (t.lapTimes.length >= 2 && Math.min(...t.lapTimes.slice(1)) < t.lapTimes[0] ? 1 : 0),
      state: (t) =>
        t.lapTimes.length >= 2 && Math.min(...t.lapTimes.slice(1)) < t.lapTimes[0]
          ? 'done'
          : t.finishTime !== null
            ? 'failed'
            : 'open',
    };
  },
  ({ path }) => {
    if (!path.isCircuit || path.jumpCrossings.length === 0) return null;
    const n = Math.min(4, Math.max(2, path.jumpCrossings.length * 2));
    return atLeast('multi_jumps', `Clear ${n} multi-level jumps`, n, (t) => t.gapJumpsCleared);
  },
  ({ path }) => {
    if (!path.isCircuit || path.infiniteLaps) return null;
    return {
      id: 'neg_split',
      text: 'Ride Lap 3 faster than Lap 1',
      target: 1,
      count: (t) => (t.lapTimes.length >= 3 && t.lapTimes[2] < t.lapTimes[0] ? 1 : 0),
      state: (t) =>
        t.lapTimes.length < 3
          ? t.finishTime !== null
            ? 'failed'
            : 'open'
          : t.lapTimes[2] < t.lapTimes[0]
            ? 'done'
            : 'failed',
    };
  },
  ({ path }) => {
    if (path.infiniteLaps) return null;
    return {
      id: 'upright',
      text: path.isCircuit
        ? `Finish all ${path.totalLaps} laps without crashing`
        : `Reach the ${destination(path)} without going down`,
      target: 1,
      count: (t) => (t.crashes === 0 && t.finishTime !== null ? 1 : 0),
      state: (t) => (t.crashes > 0 ? 'failed' : t.finishTime !== null ? 'done' : 'open'),
    };
  },
  ({ path }) => {
    const n = path.layout.hazards.filter((h) => h.kind === 'spine').length;
    if (n === 0) return null;
    return atLeast('risk', n === 1 ? 'Take the risk line' : `Take ${n} risk lines`, n, (t) => t.riskLines);
  },
  ({ path }) => {
    const n = path.layout.hazards.filter((h) => h.kind === 'washout' && h.length < WALL_RIDE_LENGTH).length;
    return n >= 2 ? atLeast('gaps', `Jump ${Math.min(3, n)} gaps`, Math.min(3, n), (t) => t.gapsJumped) : null;
  },
  ({ path }) =>
    path.layout.hazards.filter((h) => h.kind === 'boulder').length >= 6
      ? atLeast('close', 'Get 3 close calls', 3, (t) => t.closeCalls)
      : null,
  ({ path }) =>
    path.layout.hazards.filter((h) => h.kind === 'log').length >= 3
      ? atLeast('logs', 'Hop 2 fallen logs', 2, (t) => t.logHops)
      : null,
  ({ path }) =>
    path.layout.sections.some((s) => s.type === 'rockslide')
      ? atLeast('moment_rockslide', 'Outrun the rockslide', 1, (t) => t.rockslidesOutrun)
      : null,
  ({ path }) =>
    path.layout.sections.some((s) => s.type === 'flood')
      ? atLeast('moment_flood', 'Beat the flash flood', 1, (t) => t.floodsBeaten)
      : null,
  ({ path }) =>
    path.layout.sections.some((s) => s.type === 'storm')
      ? atLeast('moment_storm', 'Ride out the dust wall', 1, (t) => t.stormsRidden)
      : null,
  ({ path }) =>
    path.layout.hazards.some((h) => h.kind === 'washout' && h.length >= WALL_RIDE_LENGTH)
      ? atLeast('wallride', 'Ride the wall past a washout', 1, (t) => t.wallRides)
      : null,
  ({ path }) =>
    !path.isCircuit && path.forkZones.length > 0
      ? atLeast('high_line', 'Take a high line', 1, (t) => t.highLines)
      : null,
];

const STYLE: readonly GoalMaker[] = [
  ({ scale }) => {
    const n = Math.max(2, Math.round(3 * scale));
    return atLeast('flips', `Stomp ${n} flips`, n, (t) => t.flips);
  },
  () => atLeast('variety', 'Land 4 different tricks', 4, (t) => t.trickKinds.size),
  () => atLeast('combo', 'Land 2 tricks in one jump', 2, (t) => t.bestJump),
  (_ctx, rng) => {
    const n = rng.int(6, 8);
    return atLeast('multiplier', `Build a x${n} combo`, n, (t) => t.bestMultiplier);
  },
  () => atLeast('spin', 'Land a 360', 1, (t) => t.spins),
  ({ path }) =>
    path.drops.some((d) => d.dropHeight > 20)
      ? atLeast('air', 'Stay in the air for 1.8 seconds', 1, (t) => (t.longestAir >= 1.8 ? 1 : 0))
      : null,
  ({ path }) =>
    path.stunts.length > 0
      ? atLeast('stunts', 'Clear a 3D stunt structure', 1, (t) => t.stuntsCleared)
      : null,
  ({ path }) =>
    path.layout.barricades.length > 0
      ? atLeast('barricade', 'Breach a quarry barricade', 1, (t) => t.barricadesBreached)
      : null,
  ({ path }) =>
    path.layout.sections.some((s) => s.type === 'geysers')
      ? atLeast('thermal_boost', 'Catch a thermal steam boost', 1, (t) => t.thermalBoosts)
      : null,
];

/** Counts only what the main trail passes: the high line is optional, so a goal may not depend on it. */
const mainLine = (path: CanyonPath) => path.encounters.filter((e) => e.branch === 'main');
const chaseRiders = (path: CanyonPath) => (path.layout.sections.some((s) => s.type === 'chase') ? 2 : 0);

const GUNS: readonly GoalMaker[] = [
  ({ path, enemies }) =>
    enemies && path.layout.sections.some((s) => s.type === 'chase')
      ? atLeast('dynamite', 'Shoot a dynamite stick out of the air', 1, (t) => t.dynamiteShots)
      : null,
  ({ path, scale }) => {
    const mult = path.isCircuit ? (path.infiniteLaps ? 3 : path.totalLaps) : 1;
    const available =
      path.encounters.reduce((n, e) => n + e.targetCount + (e.hasAerialTarget ? 1 : 0), 0) * mult;
    const n = Math.min(Math.round(5 * scale), Math.floor(available * 0.6));
    return n >= 3 ? atLeast('targets', `Hit ${n} targets`, n, (t) => t.targets) : null;
  },
  () => atLeast('airshot', 'Hit 2 targets in mid-air', 2, (t) => t.airborneHits),
  ({ path, enemies }) => {
    const mult = path.isCircuit ? (path.infiniteLaps ? 3 : path.totalLaps) : 1;
    const available = mainLine(path).reduce((n, e) => n + e.banditCount, 0) * mult + chaseRiders(path);
    const n = Math.min(6, Math.floor(available * 0.5));
    return enemies && n >= 3 ? atLeast('outlaws', `Take down ${n} outlaws`, n, (t) => t.outlaws) : null;
  },
  ({ path, enemies }) => {
    const bandits = mainLine(path).reduce((n, e) => n + e.banditCount, 0) + chaseRiders(path);
    return enemies && bandits >= 2 ? atLeast('headshots', 'Land 2 headshots', 2, (t) => t.headshots) : null;
  },
  ({ path }) =>
    mainLine(path).reduce((n, e) => n + e.barrelCount, 0) >= 4
      ? atLeast('barrels', 'Blow up 2 barrels', 2, (t) => t.barrels)
      : null,
  ({ path, enemies }) =>
    enemies && path.layout.sections.some((s) => s.type === 'chase')
      ? atLeast('riders', 'Take out both outlaw riders', 2, (t) => t.ridersDown)
      : null,
];

const GLIDER_FLIGHT: readonly GoalMaker[] = [
  ({ totalRings }) => {
    const n = Math.max(4, Math.round(totalRings * 0.55));
    return atLeast('glider_rings', `Fly through ${n} sky rings`, n, (t) => t.ringsPassed);
  },
  ({ parTime }) => {
    const limit = Math.round(parTime * 1.12);
    return {
      id: 'glider_time',
      text: `Reach the canyon mouth in ${clock(limit)}`,
      target: 1,
      count: (t) => (t.finishTime !== null && t.finishTime <= limit ? 1 : 0),
      state: (t) => (t.finishTime === null ? 'open' : t.finishTime <= limit ? 'done' : 'failed'),
    };
  },
  () => ({
    id: 'glider_clean',
    text: 'Soar to the canyon mouth without crashing',
    target: 1,
    count: (t) => (t.crashes === 0 && t.finishTime !== null ? 1 : 0),
    state: (t) => (t.crashes > 0 ? 'failed' : t.finishTime !== null ? 'done' : 'open'),
  }),
];

const GLIDER_STYLE: readonly GoalMaker[] = [
  () => atLeast('glider_rolls', 'Perform 3 barrel rolls', 3, (t) => t.barrelRolls),
  () => atLeast('glider_skims', 'Score 3 cliff or river skims', 3, (t) => t.skims),
  ({ path }) =>
    path.bridges.some((b) => b.branch === 'main')
      ? atLeast('glider_bridge', 'Swoop under a canyon bridge', 1, (t) => t.bridgesUnder)
      : null,
  (_ctx, rng) => {
    const n = rng.int(5, 7);
    return atLeast('glider_combo', `Build a x${n} flight combo`, n, (t) => t.bestMultiplier);
  },
  // Last in the pool so the makers above keep their draws
  ({ ribbons }) =>
    ribbons > 0 ? atLeast('glider_ribbon', 'Thread every gate of a slalom ribbon', 1, (t) => t.ribbonsCleared) : null,
];

const GLIDER_SKY: readonly GoalMaker[] = [
  ({ scale }) => {
    const n = Math.max(2, Math.round(3 * scale));
    return atLeast('glider_thermals', `Ride ${n} canyon thermals`, n, (t) => t.thermalsCaught);
  },
  ({ path }) =>
    path.encounters.reduce((n, e) => n + e.targetCount + (e.hasAerialTarget ? 1 : 0), 0) >= 4
      ? atLeast('glider_targets', 'Shoot 3 targets in flight', 3, (t) => t.targets)
      : null,
  ({ path }) =>
    path.encounters.reduce((n, e) => n + e.barrelCount, 0) >= 3
      ? atLeast('glider_barrels', 'Detonate 2 fuel barrels from the air', 2, (t) => t.barrels)
      : null,
];

/** Three goals for this canyon: one for riding, one for style, one for shooting. The same seed always sets the same three. */
export function chooseGoals(path: CanyonPath, parTime: number, enemies: boolean, totalRings = 0, ribbons = 0): Goal[] {
  const rng = new SeededRandom(
    `${path.seed}${path.isGlider ? '-glider' : path.infiniteLaps ? '-hotlap' : ''}-goals-v2`
  );
  const effectiveLen = path.isCircuit
    ? path.infiniteLaps
      ? Math.min(3200, path.totalLength * 2.15)
      : Math.min(3600, path.totalLength * path.totalLaps * 0.72)
    : path.totalLength;
  const ctx: GoalContext = { path, enemies, parTime, scale: effectiveLen / 2300, totalRings, ribbons };
  const pools = path.isGlider ? [GLIDER_FLIGHT, GLIDER_STYLE, GLIDER_SKY] : [RIDING, STYLE, GUNS];
  return pools.map((pool) => {
    const options = pool.map((make) => make(ctx, rng)).filter((g): g is Goal => g !== null);
    return rng.pick(options);
  });
}

export type Medal = 'none' | 'bronze' | 'silver' | 'gold';

/** One goal earns bronze, two silver, all three gold, and only if you reach the river. */
export function medalFor(goalsDone: number, finished: boolean): Medal {
  if (!finished) return 'none';
  return (['none', 'bronze', 'silver', 'gold'] as const)[Math.min(3, goalsDone)];
}

/**
 * The gold-nugget goal rides alongside the three from `chooseGoals` instead of joining a pool, so adding it
 * left every seed's existing picks (and medals) as they were.
 */
export function nuggetGoal(path: CanyonPath, nuggetsPerLap: number): Goal | null {
  const laps = path.isCircuit ? (path.infiniteLaps ? 2 : path.totalLaps) : 1;
  const n = Math.round(nuggetsPerLap * laps * 0.6);
  if (n < 5) return null;
  return { ...atLeast('nuggets', `Bonus: collect ${n} gold nuggets`, n, (t) => t.nuggets), bonus: true };
}
