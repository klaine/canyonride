import { SeededRandom } from '../../core/SeededRandom';
import type { CanyonPath } from '../../world/CanyonPath';

/** Most trail (in s) a tail rider works before it gives up, and the least worth starting one for. */
export const TAIL_SPAN = 420;
const MIN_SPAN = 200;
/** Plain trail kept before the trigger, and between where the tail gives up and the next blocked stretch. */
const LEAD_IN = 50;
const RUN_OUT = 70;
const FIRST_S = 250;
const FINISH_CLEAR = 150;

type Interval = readonly [number, number];

/**
 * The stretches tail riders work: plain trail clear of every set piece, jump, drop, bridge and stunt, started from
 * a point drawn with its own salted rng, so no layout draw (and no LAYOUT_VERSION) depends on it.
 */
export function planTailWindows(seed: string, totalLength: number, blocked: readonly Interval[], count = 2): Array<{ sStart: number; sEnd: number }> {
  const sorted = [...blocked].sort((a, b) => a[0] - b[0]);
  // Trigger positions that leave at least MIN_SPAN of plain trail ahead
  let free: Array<[number, number]> = [[FIRST_S, totalLength - FINISH_CLEAR - MIN_SPAN - RUN_OUT]];
  const cut = (a: number, b: number): void => {
    const next: Array<[number, number]> = [];
    for (const [lo, hi] of free) {
      if (b <= lo || a >= hi) next.push([lo, hi]);
      else {
        if (a > lo) next.push([lo, a]);
        if (b < hi) next.push([b, hi]);
      }
    }
    free = next;
  };
  for (const [a, b] of sorted) cut(a - MIN_SPAN - RUN_OUT, b + LEAD_IN);
  const rng = new SeededRandom(`${seed}-tails-v1`);
  const out: Array<{ sStart: number; sEnd: number }> = [];
  for (let k = 0; k < count; k++) {
    let total = 0;
    for (const [lo, hi] of free) total += Math.max(0, hi - lo);
    // Drawn before the bail-out so a seed's picks never depend on how many came before
    let u = rng.next() * total;
    if (total <= 0) break;
    for (const [lo, hi] of free) {
      const len = Math.max(0, hi - lo);
      if (u >= len) {
        u -= len;
        continue;
      }
      const sStart = Math.round(lo + u);
      let sEnd = Math.min(sStart + TAIL_SPAN, totalLength - FINISH_CLEAR - RUN_OUT);
      for (const [a, b] of sorted) if (b > sStart && a - RUN_OUT < sEnd) sEnd = Math.min(sEnd, a - RUN_OUT);
      out.push({ sStart, sEnd: Math.round(sEnd) });
      cut(sStart - TAIL_SPAN - 300, sEnd + 300);
      break;
    }
  }
  return out.sort((a, b) => a.sStart - b.sStart);
}

/** Tail rider stretches for a linear run (none on circuits, which wrap, or in the glider, which has no trail). */
export function tailWindowsFor(path: CanyonPath): Array<{ sStart: number; sEnd: number }> {
  if (path.isCircuit || path.isGlider) return [];
  const L = path.layout;
  const blocked: Interval[] = [];
  const add = (a: number, b: number) => blocked.push([Math.min(a, b), Math.max(a, b)]);
  for (const x of L.sections) {
    if (x.type === 'rockslide' || x.type === 'flood' || x.type === 'storm' || x.type === 'chase') add(x.sStart - 80, x.sEnd + 200);
  }
  for (const x of [...L.stunts, ...L.boostPads, ...L.trestles, ...L.halls, ...L.camps]) add(x.sStart, x.sEnd);
  for (const x of [...L.linearJumps, ...path.jumpCrossings]) add(x.sTakeoff - 40, x.sLand + 20);
  for (const x of [...L.drops, ...path.drops]) add(x.sLipStart - 30, x.sSlopeEnd);
  for (const x of path.bridges) add(x.sStart - 20, x.sEnd + 20);
  for (const x of path.stunts) add(x.sStart - 20, x.sEnd + 20);
  for (const x of [...L.vents, ...L.barricades]) add(x.s - 30, x.s + 30);
  return planTailWindows(path.seed, path.totalLength, blocked);
}
