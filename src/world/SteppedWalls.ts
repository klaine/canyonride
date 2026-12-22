import type { FormationUnit } from './StrataProfile';

/**
 * Stepped canyon walls: hard units stand as cliffs, soft units lie back as slopes and benches (no three.js, no
 * DOM: the terrain worker imports it).
 *
 * The older wall profile knows about hard and soft rock too, but its mesh columns sit at fixed height fractions
 * ~10 m apart, so every ledge fell between two vertices. Here each mesh column belongs to one height in the
 * strata column (`wallLevels`): a pair at every formation contact and fills in between. A contact therefore runs
 * along the canyon on one mesh line. Levels outside a wall's height range collapse against its ends.
 */

/** Horizontal metres per metre of rise on a cliff (about 84 deg). */
export const CLIFF_COT = 0.1;
/** The same on a soft slope before a wall is fitted to its span (about 34 deg). */
export const SLOPE_COT = 1.5;
/** Benches never lie flatter than this (about 18 deg). */
export const SLOPE_COT_MAX = 3.0;

const GRID_M = 0.5;
/** Half-distance between the two mesh columns of a contact, metres. */
const CONTACT_HALF_M = 1.0;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 0 = cliff-former, 1 = slope-former. */
export function softnessOf(hardness: number): number {
  return 1 - smoothstep(0.3, 0.7, hardness);
}

export interface WallLevels {
  /** Strata heights in metres, rising. */
  readonly hM: Float64Array;
  /** 1 for the levels the thinned-out far mesh keeps (one per contact). */
  readonly far: Uint8Array;
}

export interface SteppedWallProfile {
  readonly spanM: number;
  readonly levels: WallLevels;
  /** 0..1 softness at strata height h (metres). */
  softAt(h: number): number;
  /** Metres of soft rock below strata height h. */
  softBelow(h: number): number;
}

function wallLevels(units: readonly FormationUnit[], spanM: number, mobileLite: boolean): WallLevels {
  const maxGap = mobileLite ? 48 : 24;
  const hs: number[] = [];
  const far: number[] = [];
  for (let i = 0; i < units.length; i++) {
    const lo = units[i].t0 * spanM;
    const hi = units[i].t1 * spanM;
    if (i > 0) {
      if (mobileLite) {
        hs.push(lo);
        far.push(1);
      } else {
        hs.push(lo - CONTACT_HALF_M, lo + CONTACT_HALF_M);
        far.push(1, 0);
      }
    }
    const fills = Math.ceil((hi - lo) / maxGap) - 1;
    for (let k = 1; k <= fills; k++) {
      hs.push(lo + ((hi - lo) * k) / (fills + 1));
      far.push(0);
    }
  }
  return { hM: Float64Array.from(hs), far: Uint8Array.from(far) };
}

export function createSteppedWallProfile(
  formations: readonly FormationUnit[],
  spanM: number,
  mobileLite = false
): SteppedWallProfile {
  const units = formations.slice().sort((a, b) => a.t0 - b.t0);
  const n = Math.ceil(spanM / GRID_M) + 1;
  const soft = new Float64Array(n);
  let unit = 0;
  for (let j = 0; j < n; j++) {
    const h = j * GRID_M;
    while (unit < units.length - 1 && h >= units[unit].t1 * spanM) unit++;
    soft[j] = softnessOf(units[unit].hardness);
  }
  const cum = new Float64Array(n);
  for (let j = 1; j < n; j++) cum[j] = cum[j - 1] + 0.5 * (soft[j] + soft[j - 1]) * GRID_M;
  const sample = (a: Float64Array, h: number): number => {
    const x = Math.max(0, Math.min(n - 1, h / GRID_M));
    const j = Math.min(n - 2, Math.floor(x));
    return a[j] + (a[j + 1] - a[j]) * (x - j);
  };
  return {
    spanM,
    levels: wallLevels(units, spanM, mobileLite),
    softAt: (h) => sample(soft, h),
    softBelow: (h) => sample(cum, h),
  };
}

/** Natural run (metres) of a wall between strata heights h0 and h1, before it is fitted to a span. */
export function naturalRun(p: SteppedWallProfile, h0: number, h1: number): number {
  const soft = p.softBelow(h1) - p.softBelow(h0);
  return Math.max(0, h1 - h0 - soft) * CLIFF_COT + soft * SLOPE_COT;
}

/**
 * Metres into the wall at strata height h of a wall from h0 to h1 that should run back `span` metres in all.
 * Spare span goes to the soft slopes, so the cliffs stay steep. When the benches reach `SLOPE_COT_MAX` the rest
 * is left over, unless `exact`: then the whole profile is stretched to end on `span`.
 */
export function steppedRun(
  p: SteppedWallProfile,
  h: number,
  h0: number,
  h1: number,
  span: number,
  exact = false
): number {
  const soft = p.softBelow(h1) - p.softBelow(h0);
  const hard = Math.max(0, h1 - h0 - soft);
  const cot = soft > 0.01 ? Math.max(0.3, Math.min(SLOPE_COT_MAX, (span - hard * CLIFF_COT) / soft)) : 0;
  const hc = Math.max(h0, Math.min(h1, h));
  const softHere = p.softBelow(hc) - p.softBelow(h0);
  const run = Math.max(0, hc - h0 - softHere) * CLIFF_COT + softHere * cot;
  const total = hard * CLIFF_COT + soft * cot;
  const scale = exact || total > span ? span / Math.max(1e-6, total) : 1;
  return run * scale;
}

/**
 * Height fractions (rising) of a wall column's vertices, one per level, written to `out`. `dipAt(u)` is the
 * strata dip offset where the wall stands at height fraction u. Levels below the base or above the top collapse
 * against that end `minGapM` apart, so the column order never changes. `footGapM` keeps the lowest four
 * vertices at least that far apart (river toe). `end` is the fraction the last vertex may reach.
 */
export function steppedColumnFractions(
  levels: WallLevels,
  baseY: number,
  height: number,
  dipAt: (u: number) => number,
  out: Float64Array,
  footGapM = 0,
  end = 1
): void {
  const n = levels.hM.length;
  const room = (end * height) / (n + 1);
  const gap = Math.min(0.3, room);
  const foot = Math.min(footGapM, room * 2);
  let dip = dipAt(0);
  let prev = 0;
  for (let k = 0; k < n; k++) {
    let y = levels.hM[k] - dip - baseY;
    if (y > 0 && y < height) {
      dip = dipAt(y / height);
      y = levels.hM[k] - dip - baseY;
    }
    prev = Math.max(y, prev + (k < 4 ? Math.max(gap, foot) : gap));
    out[k] = prev;
  }
  let next = end * height;
  for (let k = n - 1; k >= 0; k--) {
    next = Math.min(out[k], next);
    out[k] = next / height;
    next -= gap;
  }
}
