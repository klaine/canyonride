import type { CanyonBiomeId } from './CanyonTheme';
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

/**
 * How a biome's walls weather. Lengths are metres into the wall, frequencies are noise cells per metre along it.
 * The recipe shapes the plan relief (`steppedRelief` in CanyonTerrainKernel); the strata give the profile.
 */
export interface WallLandform {
  /** Run per metre of rise on hard units, on soft ones, and the flattest a soft one may get. */
  cliffCot: number;
  slopeCot: number;
  slopeCotMax: number;
  /** Big buttresses; `blocky` 1 squares them off along joints, 0 leaves them rounded. */
  prow: number;
  prowFreq: number;
  blocky: number;
  /** Hollows between the buttresses. */
  alcove: number;
  /** Joint-bounded steps on the cliffs. */
  joint: number;
  /** Tall narrow clefts that split the cliffs, in the same place from cliff to cliff. */
  chimney: number;
  chimneyFreq: number;
  /** Rills down the slopes, and the share of them that cuts the hard units too. */
  gully: number;
  gullyFreq: number;
  gullyHard: number;
  /** Thin walls standing out from the cliff. */
  fin: number;
  /** Smooth water-worn vertical scallops. */
  flute: number;
  /** How far the top of the wall rounds back into a dome. */
  dome: number;
  /** Depth of the cracks and broken slabs in the trailside cliff (1 = Kaibab, 0 = none). */
  fracture: number;
  /** Depth in metres of the rills that rain cuts into soft units of the trailside cliff. */
  rill: number;
}

const KAIBAB_WALL: WallLandform = {
  cliffCot: CLIFF_COT, slopeCot: SLOPE_COT, slopeCotMax: SLOPE_COT_MAX,
  prow: 21, prowFreq: 0.014, blocky: 1, alcove: 24, joint: 2.9,
  chimney: 9, chimneyFreq: 0.038, gully: 5.5, gullyFreq: 0.031, gullyHard: 0,
  fin: 0, flute: 0, dome: 0, fracture: 1, rill: 0,
};

/** The canyon biomes' walls. The mountain biomes have no strata cliffs and are not listed. */
export const WALL_LANDFORMS: Partial<Record<CanyonBiomeId, WallLandform>> = {
  kaibab: KAIBAB_WALL,
  // Zion: sheer massive sandstone, wide-spaced deep slots, big hollows, domed tops
  vermilion: {
    ...KAIBAB_WALL, cliffCot: 0.06, slopeCot: 1.7, slopeCotMax: 3.2,
    prow: 25, prowFreq: 0.01, blocky: 0.55, alcove: 30, joint: 1.4,
    chimney: 17, chimneyFreq: 0.021, dome: 16, fracture: 0.6,
  },
  // Gunnison: dark crystalline rock split top to bottom by close-set clefts, hardly any benches
  black_gorge: {
    ...KAIBAB_WALL, cliffCot: 0.12, slopeCot: 0.95, slopeCotMax: 2.0,
    prow: 17, prowFreq: 0.019, alcove: 18, joint: 3.6,
    chimney: 16, chimneyFreq: 0.052, gully: 7, gullyHard: 0.35, fracture: 1.2,
  },
  // Bryce: thin fins and gullies between them, stepped by the bands
  bryce: {
    ...KAIBAB_WALL, cliffCot: 0.16, slopeCot: 1.15, slopeCotMax: 2.6,
    prow: 13, blocky: 0.3, alcove: 20, joint: 1.2,
    chimney: 6, chimneyFreq: 0.05, gully: 9, gullyFreq: 0.045, gullyHard: 0.5,
    fin: 15, dome: 5, fracture: 0.7, rill: 3.4,
  },
  // Badlands: soft clay hills, rounded and rilled all the way up, with thin firmer bands
  painted: {
    ...KAIBAB_WALL, cliffCot: 0.42, slopeCot: 1.25, slopeCotMax: 2.6,
    prow: 19, prowFreq: 0.016, blocky: 0, alcove: 20, joint: 0,
    chimney: 0, gully: 11, gullyFreq: 0.05, gullyHard: 0.8, dome: 14, fracture: 0.25, rill: 3.2,
  },
  // Marble: narrow, water-polished, scalloped walls
  marble: {
    ...KAIBAB_WALL, cliffCot: 0.05, slopeCot: 1.1, slopeCotMax: 2.2,
    prow: 15, prowFreq: 0.012, blocky: 0.2, alcove: 26, joint: 0.8,
    chimney: 5, chimneyFreq: 0.027, gully: 4, flute: 5.5, dome: 6, fracture: 0.35,
  },
};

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
  readonly form: WallLandform;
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
  mobileLite = false,
  form: WallLandform = KAIBAB_WALL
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
    form,
    spanM,
    levels: wallLevels(units, spanM, mobileLite),
    softAt: (h) => sample(soft, h),
    softBelow: (h) => sample(cum, h),
  };
}

/** Natural run (metres) of a wall between strata heights h0 and h1, before it is fitted to a span. */
export function naturalRun(p: SteppedWallProfile, h0: number, h1: number): number {
  const soft = p.softBelow(h1) - p.softBelow(h0);
  return Math.max(0, h1 - h0 - soft) * p.form.cliffCot + soft * p.form.slopeCot;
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
  const cot = soft > 0.01 ? Math.max(0.3, Math.min(p.form.slopeCotMax, (span - hard * p.form.cliffCot) / soft)) : 0;
  const hc = Math.max(h0, Math.min(h1, h));
  const softHere = p.softBelow(hc) - p.softBelow(h0);
  const run = Math.max(0, hc - h0 - softHere) * p.form.cliffCot + softHere * cot;
  const total = hard * p.form.cliffCot + soft * cot;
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
