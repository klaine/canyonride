/** One rider's standing at the end of a split-screen race (no three.js, no DOM). */
export interface SplitStanding {
  finishTime: number | null;
  wiped: boolean;
  lap: number;
  s: number;
  bestLap: number | null;
  score: number;
}

/** Finish times are kept per 120 Hz physics step: closer than half a step is a dead heat. */
export const FINISH_TIE_S = 1 / 240;

/**
 * Results order, < 0 when `a` places ahead of `b`. Races follow the live place badges
 * (finish time, then still riding, then lap, then distance) with score only as the last
 * tie-break; a Hot Lap session has no finish line, so it is decided by the best lap.
 */
export function compareSplitStanding(a: SplitStanding, b: SplitStanding, circuit: boolean, hotLap: boolean): number {
  if (hotLap) {
    if (a.bestLap !== null && b.bestLap !== null) {
      if (a.bestLap !== b.bestLap) return a.bestLap - b.bestLap;
    } else if (a.bestLap !== null) {
      return -1;
    } else if (b.bestLap !== null) {
      return 1;
    }
    return b.score - a.score;
  }
  if (a.finishTime !== null && b.finishTime !== null) {
    if (Math.abs(a.finishTime - b.finishTime) > FINISH_TIE_S) return a.finishTime - b.finishTime;
    return b.score - a.score;
  }
  if (a.finishTime !== null) return -1;
  if (b.finishTime !== null) return 1;
  if (a.wiped !== b.wiped) return a.wiped ? 1 : -1;
  if (circuit && a.lap !== b.lap) return b.lap - a.lap;
  if (Math.abs(b.s - a.s) > 0.05) return b.s - a.s;
  return b.score - a.score;
}
