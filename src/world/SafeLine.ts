import type { HazardDef } from './RunLayout';
import { WALL_CLEARANCE } from './RunLayout';

/** Lateral grid (m) the line is searched on (wide enough for colossal Deep Halls side aisles & Trick Bowls). */
const STEP = 0.25;
const REACH = 9.5;
const COLS = Math.round((REACH * 2) / STEP) + 1;
/** Extra room kept around every hazard (m), on top of the bike's own width. */
const MARGIN = 0.75;
/** Be in the clear this long (m) before a hazard, and stay there as long after. */
const SETTLE = 5.5;
const BLOCKED = 1e6;
/** Preferred distance (m) from a washout's pit edge, and the cost per metre short of it. */
const WASHOUT_COMFORT = 1.0;
const WASHOUT_LEAN = 3;

export interface LedgeSlice {
  halfWidth: number;
  wallSide: -1 | 0 | 1;
}

/**
 * The clean way down the main trail: how far from centre to ride at each metre so that nothing is in the way,
 * with as little swerving as possible. Assist, the side-scroller camera mode and respawns all steer by it.
 */
export function bakeSafeLine(
  length: number,
  ledgeAt: (s: number) => LedgeSlice,
  hazards: readonly HazardDef[],
  isCircuit = false,
  breachedBarricades?: ReadonlySet<number>,
  lap = 1
): Float32Array {
  const rows = Math.ceil(length) + 1;
  const activeHazards = hazards.filter(
    (hz) => (hz.minLap ?? 1) <= lap && (hz.breachId === undefined || !breachedBarricades?.has(hz.breachId))
  );
  const lateral = (c: number) => c * STEP - REACH;
  const cost = new Float32Array(COLS).fill(0);
  const from = new Int8Array(rows * COLS);

  for (let s = 0; s < rows; s++) {
    const { halfWidth, wallSide } = ledgeAt(s);
    const min = -halfWidth + (wallSide === -1 ? WALL_CLEARANCE + 0.1 : 0.9);
    const max = halfWidth - (wallSide === 1 ? WALL_CLEARANCE + 0.1 : 0.9);
    const near = activeHazards.filter((hz) => {
      let ds = Math.abs(s - hz.s);
      if (isCircuit && length > 1) ds = Math.min(ds, Math.abs(length - ds));
      return ds < hz.length / 2 + SETTLE;
    });

    const previous = cost.slice();
    for (let c = 0; c < COLS; c++) {
      const d = lateral(c);
      let here = 0.004 * d * d;
      if (d < min) here += 4 * (min - d);
      if (d > max) here += 4 * (d - max);
      for (const hz of near) {
        // Washouts leave only a narrow strip, so ask for less room beside them; pillars & barricades use crisp margins
        const pad =
          hz.kind === 'washout'
            ? 0.3
            : hz.kind === 'spine' || hz.kind === 'pillar' || hz.kind === 'barricade'
              ? 0.55
              : MARGIN;
        const across = Math.abs(d - hz.d) - hz.halfSpan - pad;
        if (across < 0) here += BLOCKED * -across;
        // Past the hard edge, still lean away from a pit where the lane allows: a nudge must not drop a rider in
        else if (hz.kind === 'washout' && across < WASHOUT_COMFORT - pad) here += WASHOUT_LEAN * (WASHOUT_COMFORT - pad - across);
      }
      let best = Infinity;
      let bestMove = 0;
      // At most one grid step sideways per metre: about 14 degrees, easy to ride flat out
      for (let move = -1; move <= 1; move++) {
        const p = c + move;
        if (p < 0 || p >= COLS) continue;
        const total = previous[p] + (move === 0 ? 0 : 0.02);
        if (total < best) {
          best = total;
          bestMove = move;
        }
      }
      cost[c] = best + here;
      from[s * COLS + c] = bestMove;
    }
    // Keep the running totals small enough for 32-bit floats to tell apart
    const floor = cost.reduce((a, b) => Math.min(a, b));
    for (let c = 0; c < COLS; c++) cost[c] -= floor;
  }

  const line = new Float32Array(rows);
  let c = cost.indexOf(cost.reduce((a, b) => Math.min(a, b)));
  for (let s = rows - 1; s >= 0; s--) {
    line[s] = lateral(c);
    c += from[s * COLS + c];
  }

  // Round off the grid's zigzag
  const smooth = new Float32Array(rows);
  for (let s = 0; s < rows; s++) {
    let sum = 0;
    let n = 0;
    for (let k = -4; k <= 4; k++) {
      if (s + k < 0 || s + k >= rows) continue;
      sum += line[s + k];
      n++;
    }
    smooth[s] = sum / n;
  }
  return smooth;
}
