import * as THREE from 'three';
import { CanyonPath, DualWallRowSample, evalInnerBerm, PathBranch, PIT_RIM, PIT_WALL } from './CanyonPath';
import { roofHoles } from './RockTunnel';
import { CanyonCustomOptions, CanyonTheme, createCanyonTheme, TerrainProfile } from './CanyonTheme';
import {
  computeStrataBedWarp,
  computeStrataCoord,
  computeStrataDipOffset,
  computeStrataFacies,
  createStrataAlphaRow,
  createStrataColumn,
  FormationUnit,
  STRATA_FACIES_ROWS,
  STRATA_TEXTURE_WIDTH,
  StrataColumn,
  strataBedWarpKeep,
  strataCoordFromDip,
  strataFaciesOffset,
} from './StrataProfile';
import { BED_MASSIVE_HARDNESS, BedTable, bedIndexAt, createBedTable } from './StrataBeds';
import { RUT_COLUMN_OFFSETS } from './TrailRelief';
import { createTalusFill, findTalusContacts, talusApronFill } from './TalusAprons';
import { createBounceBaker } from './BounceLight';
import {
  createSteppedWallProfile,
  naturalRun,
  steppedColumnFractions,
  SteppedWallProfile,
  steppedRun,
  WALL_LANDFORMS,
} from './SteppedWalls';
import { crest, erode, ledgeStair } from './MountainShape';

export interface SerializedChunkPayload {
  sStart: number;
  sEnd: number;
  numRows: number;
  totalCols: number;
  outerRidgeCols: number;
  /** Stepped walls: the columns the far mesh keeps, so its ledges stay on the strata contacts. */
  farCols?: number[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  positions: Float32Array;
  normals: Float32Array;
  trailInfos: Float32Array;
  geoMetas: Float32Array;
  /**
   * Wall-scale weathering data, 4 normalized bytes per vertex (`aWallMeta`, baked per row in `computeCanyonTerrainPayload`): drip-source
   * strength, weathering tone, seep propensity, rim shelter (1 - rim exposure). Neutral is (0, 128, 0, 255).
   */
  wallMetas: Uint8Array;
  /** Baked one-bounce wall light (see BounceLight.ts), 4 signed bytes per vertex. */
  bounce: Int8Array;
  uvs: Float32Array;
  indices: Uint32Array;
}

export interface DemGridPayload {
  dem: Float32Array;
  gw: number;
  gh: number;
  minX: number;
  minZ: number;
  spanX: number;
  spanZ: number;
  maxDemY: number;
}

export interface MacroProbePayload {
  halfRgba: Uint16Array;
  width: number;
  height: number;
  minX: number;
  minZ: number;
  invSpanX: number;
  invSpanZ: number;
}

export interface CanyonTerrainPayload {
  seed: string;
  chunks: SerializedChunkPayload[];
  riverProfiles: { s: number; pts: { d: number; y: number }[] }[];
  demGrid: DemGridPayload;
  probeData: MacroProbePayload;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function hash11(p: number): number {
  const s = Math.sin(p * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Half-width (in tiers) of the blend between neighbouring spur seeds on the upper and lower walls. Each tier keeps
 * its own seed over the middle 56% and hands over across the contour, so spurs of up to +-24 m no longer jump across
 * one vertex step where `st * 6` (or `st * 7.5`) crosses a whole number. 0 would be the old hard step.
 */
const TIER_BLEND = 0.22;
/** Metres above the upper-wall base (the hero cliff top) below which no talus apron reaches: the join slab's zone. */
const UPPER_APRON_FLOOR = 14.0;
/** Frequency along s of the talus cone swell (per unit s). */
const APRON_GULLY_FREQ = 0.008;

/** Strata-coordinate window of the lower-gorge bench (Tonto platform / shale bench), or null for no bench. */
export interface SoftBenchWindow {
  readonly t0: number;
  readonly t1: number;
  /** 0-1: how much softer the bench unit is than the cliff it rests on. */
  readonly strength: number;
}

/** A bench unit is softer than this and rests on a unit at least this hard. */
const BENCH_SOFT_MAX = 0.45;
const BENCH_FOOT_MIN = 0.6;

/**
 * The lower-gorge bench comes from the column: the thickest soft unit (hardness < 0.45) that rests on a hard one
 * (>= 0.6) and starts in the lower 62% of the column, above the inner gorge. For the default (Kaibab) column that
 * is the Bright Angel shale, t 0.17-0.29, which reproduces the old fixed windows exactly. Columns without such a
 * unit get no bench. Pure function of the formations, so worker and main thread agree.
 */
export function findSoftBench(formations: readonly FormationUnit[]): SoftBenchWindow | null {
  let best: SoftBenchWindow | null = null;
  let bestThick = 0;
  for (let i = 1; i < formations.length; i++) {
    const u = formations[i];
    const below = formations[i - 1];
    if (u.hardness >= BENCH_SOFT_MAX || below.hardness < BENCH_FOOT_MIN) continue;
    if (u.t0 < 0.04 || u.t0 > 0.62) continue;
    const thick = u.t1 - u.t0;
    if (thick > bestThick + 1e-9) {
      bestThick = thick;
      best = { t0: u.t0, t1: u.t1, strength: Math.min(1, (below.hardness - u.hardness) / 0.55) };
    }
  }
  return best;
}

/** Grid step (metres) of the precomputed hero-cliff shelf profile. */
const HERO_PROFILE_STEP = 0.25;
/** Hard beds spread this far (metres) into softer neighbours before smoothing, so a lip stays sharp at its contact. */
const HERO_LIP_DILATE = 0.75;
/** Taps each side of the final box filter: (2 * 3 + 1) * 0.25 = 1.75 m, so no shelf edge is under 1.5 m tall. */
const HERO_SMOOTH_TAPS = 3;
/** Undercut beneath a hard bed resting on a softer one (metres of extra recess). */
const HERO_UNDERCUT = 1.45;
/** Groove at a weak parting inside a massive unit (metres). */
const HERO_PARTING = 2.0;
/** Block cells are 1.1x the mean with boundaries jittered +-0.227 cell: widths 0.6-1.6x the mean. */
const HERO_CELL_SCALE = 1.1;
const HERO_CELL_JITTER = 0.227;

/** One facies row of the hero-cliff shelves: built from bed table `row` (`createBedTable(..., row)`). */
export interface HeroBedRow {
  readonly table: BedTable;
  /** Shelf protrusion against metres up the strata column, on a HERO_PROFILE_STEP grid. */
  readonly profile: Float32Array;
  /** Mean block (vertical joint) spacing per bed: clamp(1.3 x thickness, 3, 18) m. */
  readonly blockMean: Float32Array;
  /** How strongly a bed shows its joints: 0 for beds the 2 m vertex grid cannot resolve, 1 from 4 m up. */
  readonly jointAmp: Float32Array;
  /** Memo of `heroBlock` (see `HeroBlockMemo`); it never changes a result. */
  readonly blockMemo: HeroBlockMemo;
}

/**
 * Last `heroBlock` result per (bed, wall side) of one row. A terrain row reads the same few beds at one s for
 * every hero vertex of a wall, so most calls repeat the previous one; the key holds every input, so a hit
 * returns exactly what the computation would.
 */
interface HeroBlockMemo {
  path: CanyonPath | null;
  readonly s: Float64Array;
  readonly sOff: Float64Array;
  readonly side: Float64Array;
  readonly factor: Float64Array;
  readonly tone: Float64Array;
}

/** Wall sides kept apart in `HeroBlockMemo` (callers pass sideSeed 0-3). */
const HERO_MEMO_SIDES = 4;

function createHeroBlockMemo(beds: number): HeroBlockMemo {
  const n = beds * HERO_MEMO_SIDES;
  return {
    path: null,
    s: new Float64Array(n).fill(NaN),
    sOff: new Float64Array(n),
    side: new Float64Array(n),
    factor: new Float64Array(n),
    tone: new Float64Array(n),
  };
}

/**
 * Hero-cliff shelves derived from the seed's bed tables (`StrataBeds.ts`), built once per payload in the
 * worker and on the main thread alike from (column, seed, path.strataMaxY, mobileLite). There is one row per
 * facies row of the strata textures (row 0 canonical), and a vertex blends its two rows by
 * `computeStrataFacies(x, z)` exactly as the shader's texture filtering blends the colour and bed-data rows, at
 * the same height: `y + computeStrataDipOffset`, plus on desktop the shader's colour bed warp
 * (`computeStrataBedWarp`, held back near formation contacts by `strataBedWarpKeep` on the texture's alpha).
 * So the geometric shelves sit on the beds the colour and chisel ledges draw.
 * Each row's profile is `mix(-0.9, 3.0, bedHardness)`, hard beds dilated into softer neighbours, an undercut
 * below hard-over-soft contacts, then box-filtered so every edge spans >= 1.5 m.
 */
export interface HeroBedProfile {
  readonly rows: readonly HeroBedRow[];
  readonly faciesOffset: { readonly x: number; readonly z: number };
  /** Strata texture alpha row (desktop width) for the bed-warp keep; null on mobile lite (no warp there). */
  readonly warpAlpha: Uint8Array | null;
  readonly spanM: number;
  /** Cut by tall cracks and broken-off slabs (`fractureRecess`) this deep; 0 = not at all. */
  readonly fracture: number;
  /** Metres that rain rills cut into its soft beds (`rillRecess`). */
  readonly rill: number;
}

export function createHeroBedProfile(
  column: { readonly formations: readonly FormationUnit[] },
  seed: string,
  strataMaxY: number,
  mobileLite = false,
  fracture = 0,
  rill = 0
): HeroBedProfile {
  const rows: HeroBedRow[] = [];
  for (let r = 0; r < STRATA_FACIES_ROWS; r++) rows.push(createHeroBedRow(createBedTable(column, seed, strataMaxY, r)));
  return {
    rows,
    faciesOffset: strataFaciesOffset(seed),
    warpAlpha: mobileLite ? null : createStrataAlphaRow(column.formations, STRATA_TEXTURE_WIDTH),
    spanM: rows[0].table.spanM,
    fracture,
    rill,
  };
}

function createHeroBedRow(table: BedTable): HeroBedRow {
  const n = Math.ceil(table.spanM / HERO_PROFILE_STEP) + 1;
  const raw = new Float32Array(n);
  let bed = 0;
  for (let j = 0; j < n; j++) {
    const h = j * HERO_PROFILE_STEP;
    while (bed < table.count - 1 && table.topM[bed] <= h) bed++;
    const hard = Math.max(0, Math.min(1, table.hardness[bed]));
    raw[j] = -0.9 + 3.9 * hard;
  }
  const r = Math.round(HERO_LIP_DILATE / HERO_PROFILE_STEP);
  const dil = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let m = raw[j];
    for (let k = Math.max(0, j - r); k <= Math.min(n - 1, j + r); k++) if (raw[k] > m) m = raw[k];
    dil[j] = m;
  }
  // Undercut: a hard bed on a softer one overhangs its base. The recess sits in the softer rock below the
  // contact, past the dilated hard face, and scales with the hardness contrast.
  for (let i = 1; i < table.count; i++) {
    if (!table.hardOverSoft[i]) continue;
    const base = table.bottomM[i];
    const contrast = Math.max(0, table.hardness[i] - table.hardness[i - 1]);
    const amt = HERO_UNDERCUT * Math.min(1, 0.4 + contrast * 1.5);
    const j0 = Math.max(0, Math.floor((base - 3.0) / HERO_PROFILE_STEP));
    const j1 = Math.min(n - 1, Math.ceil(base / HERO_PROFILE_STEP));
    for (let j = j0; j <= j1; j++) {
      const d = base - j * HERO_PROFILE_STEP;
      if (d >= HERO_LIP_DILATE && d < 3.0) dil[j] -= amt;
    }
  }
  // Partings between beds of one massive unit: a shallow groove, so a 10-30 m face still reads as beds.
  for (let i = 0; i + 1 < table.count; i++) {
    const hi = Math.min(table.hardness[i], table.hardness[i + 1]);
    if (hi < BED_MASSIVE_HARDNESS || Math.abs(table.hardness[i] - table.hardness[i + 1]) > 0.12) continue;
    const c = table.topM[i];
    const j0 = Math.max(0, Math.floor((c - 0.75) / HERO_PROFILE_STEP));
    const j1 = Math.min(n - 1, Math.ceil((c + 0.75) / HERO_PROFILE_STEP));
    for (let j = j0; j <= j1; j++) if (Math.abs(j * HERO_PROFILE_STEP - c) <= 0.75) dil[j] -= HERO_PARTING;
  }
  const profile = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let sum = 0;
    for (let k = j - HERO_SMOOTH_TAPS; k <= j + HERO_SMOOTH_TAPS; k++) sum += dil[k < 0 ? 0 : k >= n ? n - 1 : k];
    profile[j] = sum / (2 * HERO_SMOOTH_TAPS + 1);
  }
  const blockMean = new Float32Array(table.count);
  const jointAmp = new Float32Array(table.count);
  for (let i = 0; i < table.count; i++) {
    const t = table.thickM[i];
    blockMean[i] = Math.max(3, Math.min(18, 1.3 * t));
    jointAmp[i] = smoothstep(1.5, 4.0, t);
  }
  return { table, profile, blockMean, jointAmp, blockMemo: createHeroBlockMemo(table.count) };
}

function heroProfileAt(row: HeroBedRow, hM: number): number {
  const p = row.profile;
  const x = Math.max(0, Math.min(p.length - 1, hM / HERO_PROFILE_STEP));
  const j = Math.min(p.length - 2, Math.floor(x));
  const f = x - j;
  return p[j] + (p[j + 1] - p[j]) * f;
}

/** Result of `heroStrataAt` (module scratch; read it before the next call). */
const heroStrataOut = { hM: 0, row0: 0, row1: 0, w: 0 };
/**
 * Where the shader reads the beds at world (x, y, z): metres up the strata column (dip offset, desktop bed
 * warp) and the two facies rows with the second row's weight.
 */
function heroStrataAt(beds: HeroBedProfile, x: number, z: number, y: number): typeof heroStrataOut {
  const span = beds.spanM;
  let t = Math.max(0, Math.min(1, (y + computeStrataDipOffset(x, z)) / span));
  if (beds.warpAlpha) {
    const wT = computeStrataBedWarp(x, z) / span;
    t = Math.max(0, Math.min(1, t + wT * strataBedWarpKeep(beds.warpAlpha, t, t + wT)));
  }
  const rf = computeStrataFacies(x, z, beds.faciesOffset) * (STRATA_FACIES_ROWS - 1);
  const r0 = Math.min(STRATA_FACIES_ROWS - 2, Math.floor(rf));
  heroStrataOut.hM = t * span;
  heroStrataOut.row0 = r0;
  heroStrataOut.row1 = r0 + 1;
  heroStrataOut.w = rf - r0;
  return heroStrataOut;
}

/** Boundary k of `jitteredCell`'s grid (a plain function, so a call allocates no closure). */
function cellBound(k: number, salt: number, jitter: number, period: number, shiftScale: number, shiftSalt: number): number {
  const kk = period > 0 ? ((k % period) + period) % period : k;
  let b = k + jitter * (2 * hash11(kk * 1.618 + salt) - 1);
  if (shiftScale !== 0) b += shiftScale * (2 * hash11(kk * 2.173 + shiftSalt) - 1);
  return b;
}

/** Result of `jitteredCell` (module scratch; read it before the next call). */
const cellOut = { k: 0, f: 0, width: 1 };
/**
 * Cell containing `x` on a grid of unit cells whose boundaries are hashed +-`jitter` (< 0.5): widths
 * 1 +- 2 * jitter. `period > 0` makes the boundaries (and the returned k) repeat every `period` cells.
 * `shift(k)` (cell units) tilts boundary k with height: callers pass the per-boundary dip offset.
 */
function jitteredCell(x: number, salt: number, jitter: number, period: number, shiftScale = 0, shiftSalt = 0): typeof cellOut {
  const k0 = Math.floor(x);
  const b0 = cellBound(k0, salt, jitter, period, shiftScale, shiftSalt);
  let k: number;
  let lo: number;
  let hi: number;
  if (x < b0) {
    k = k0 - 1;
    lo = cellBound(k0 - 1, salt, jitter, period, shiftScale, shiftSalt);
    hi = b0;
  } else {
    const b1 = cellBound(k0 + 1, salt, jitter, period, shiftScale, shiftSalt);
    if (x >= b1) {
      k = k0 + 1;
      lo = b1;
      hi = cellBound(k0 + 2, salt, jitter, period, shiftScale, shiftSalt);
    } else {
      k = k0;
      lo = b0;
      hi = b1;
    }
  }
  cellOut.k = period > 0 ? ((k % period) + period) % period : k;
  cellOut.width = Math.max(1e-6, hi - lo);
  cellOut.f = Math.max(0, Math.min(1, (x - lo) / cellOut.width));
  return cellOut;
}

/** Smooth per-segment value along the wall: segments of ~`mean` metres (0.6-1.6x), blended over `blend` m. */
function segmentValue(sOff: number, mean: number, blend: number, salt: number): number {
  const c = jitteredCell(sOff / (mean * HERO_CELL_SCALE), salt, HERO_CELL_JITTER, 0);
  const k = c.k;
  const wM = c.width * mean * HERO_CELL_SCALE;
  const posM = c.f * wM;
  const v = 2 * hash11(k * 3.31 + salt) - 1;
  const half = Math.min(blend * 0.5, wM * 0.5);
  if (posM < half) {
    const vPrev = 2 * hash11((k - 1) * 3.31 + salt) - 1;
    return vPrev + (v - vPrev) * smoothstep(-half, half, posM);
  }
  if (wM - posM < half) {
    const vNext = 2 * hash11((k + 1) * 3.31 + salt) - 1;
    return v + (vNext - v) * smoothstep(-half, half, posM - wM);
  }
  return v;
}

/** Last `dipJitter` call: a wall's hero vertices of one row all ask with the same (sOff, salt). */
const dipJitterMemo = { sOff: NaN, salt: NaN, value: 0 };
/** Signed 4-6 deg per segment, as a fraction of a radian. */
function dipJitter(sOff: number, salt: number): number {
  const m = dipJitterMemo;
  if (m.sOff === sOff && m.salt === salt) return m.value;
  const v = segmentValue(sOff, 70, 18, salt);
  m.sOff = sOff;
  m.salt = salt;
  m.value = Math.sign(v) * (4 + 2 * Math.abs(v)) * (Math.PI / 180) * Math.min(1, Math.abs(v) * 4);
  return m.value;
}

const blockOut = { factor: 1, tone: 0.5 };
/** Joint block factor and tone of bed `bed` at s (memoised in `beds.blockMemo`). */
function heroBlock(
  beds: HeroBedRow,
  bed: number,
  s: number,
  sOff: number,
  path: CanyonPath,
  sideSeed: number
): typeof blockOut {
  const memo = beds.blockMemo;
  if (memo.path !== path) {
    memo.path = path;
    memo.s.fill(NaN);
  }
  const slot = bed * HERO_MEMO_SIDES + (sideSeed & (HERO_MEMO_SIDES - 1));
  if (memo.s[slot] === s && memo.sOff[slot] === sOff && memo.side[slot] === sideSeed) {
    blockOut.factor = memo.factor[slot];
    blockOut.tone = memo.tone[slot];
    return blockOut;
  }
  computeHeroBlock(beds, bed, s, sOff, path, sideSeed);
  memo.s[slot] = s;
  memo.sOff[slot] = sOff;
  memo.side[slot] = sideSeed;
  memo.factor[slot] = blockOut.factor;
  memo.tone[slot] = blockOut.tone;
  return blockOut;
}

function computeHeroBlock(
  beds: HeroBedRow,
  bed: number,
  s: number,
  sOff: number,
  path: CanyonPath,
  sideSeed: number
): typeof blockOut {
  const mean = beds.blockMean[bed];
  const cellM = mean * HERO_CELL_SCALE;
  const salt = bed * 17.31 + sideSeed * 7.3;
  let c: typeof cellOut;
  if (path.isRingCanyon) {
    // Whole number of cells around the ring so the joints close at u = 0 == canyonLength.
    const L = Math.max(1, path.canyonLength);
    const cells = Math.max(3, Math.round(L / cellM));
    const wrapped = ((s % L) + L) % L;
    c = jitteredCell((wrapped / L) * cells + bed * 0.613 + sideSeed * 0.37, salt, HERO_CELL_JITTER, cells);
  } else {
    c = jitteredCell(sOff / cellM + bed * 0.613, salt, HERO_CELL_JITTER, 0);
  }
  const wM = c.width * cellM;
  const fm = c.f * wM;
  const ramp = Math.min(1.5, 0.3 * wM);
  const notch = smoothstep(0, ramp, fm) * smoothstep(wM, wM - ramp, fm);
  const tone = hash11(c.k + bed * 19.1 + sideSeed * 7.3);
  const amp = beds.jointAmp[bed];
  blockOut.factor = 1 + ((0.4 + 1.1 * tone) * notch - 1) * amp;
  blockOut.tone = 0.5 + (tone - 0.5) * amp;
  return blockOut;
}

const rowBlockOut = { factor: 1, tone: 0.5 };
/**
 * Block pattern of one facies row at strata height hM. Joints differ per bed; the two beds' patterns blend
 * across the nearest contact (0.75 m each side) so a contact never steps between neighbouring vertices.
 */
function heroRowBlock(
  row: HeroBedRow,
  hM: number,
  s: number,
  sOff: number,
  path: CanyonPath,
  sideSeed: number
): typeof rowBlockOut {
  const table = row.table;
  const bed = bedIndexAt(table, hM);
  const block = heroBlock(row, bed, s, sOff, path, sideSeed);
  let factor = block.factor;
  let tone = block.tone;
  const dBelow = bed > 0 ? hM - table.bottomM[bed] : Infinity;
  const dAbove = bed < table.count - 1 ? table.topM[bed] - hM : Infinity;
  const nearAbove = dAbove <= dBelow;
  const dContact = nearAbove ? dAbove : dBelow;
  if (dContact < 0.75) {
    const w = 0.5 * (1 - smoothstep(0, 0.75, Math.max(0, dContact)));
    const other = heroBlock(row, nearAbove ? bed + 1 : bed - 1, s, sOff, path, sideSeed);
    factor += (other.factor - factor) * w;
    tone += (other.tone - tone) * w;
  }
  rowBlockOut.factor = factor;
  rowBlockOut.tone = tone;
  return rowBlockOut;
}

/** Cell along the wall of `mean` metres; around a ring a whole number of cells, so it closes at s = canyonLength. */
function wallCell(s: number, lean: number, mean: number, salt: number, path: CanyonPath): typeof cellOut {
  if (!path.isRingCanyon) return jitteredCell((s + lean) / mean, salt, HERO_CELL_JITTER, 0);
  const L = Math.max(1, path.canyonLength);
  const cells = Math.max(3, Math.round(L / mean));
  return jitteredCell(((((s % L) + L) % L) + lean) * (cells / L), salt, HERO_CELL_JITTER, cells);
}

const FRACTURE_SPACING = 15.0;
const FRACTURE_TIER = 9.0;
const FRACTURE_PANEL = 11.0;
/**
 * Metres a jointed cliff is set back at (s, hM): tall master cracks that run up through several beds, and panels
 * between them where a slab has broken off. Recess only, so the wall never comes nearer the trail; callers fade it out
 * at the toe, where a set-back would leave a flat ledge that is drawn as trail. Every edge spans
 * about one 2.1 m terrain row.
 */
function fractureRecess(s: number, hM: number, path: CanyonPath, sideSeed: number): number {
  const salt = 131.7 + sideSeed * 11.3;
  const crack = wallCell(s, hM * 0.07, FRACTURE_SPACING, salt, path);
  const wM = crack.width * FRACTURE_SPACING;
  const pos = crack.f * wM;
  const d = Math.min(pos, wM - pos);
  const period = path.isRingCanyon ? Math.max(3, Math.round(Math.max(1, path.canyonLength) / FRACTURE_SPACING)) : 0;
  const side = crack.f < 0.5 ? crack.k : period > 0 ? (crack.k + 1) % period : crack.k + 1;
  const depth = 0.5 + 2.6 * hash11(side * 2.71 + salt);
  let recess = depth * (1 - smoothstep(0.4, 2.4, d));
  // Whole columns between cracks stand a little forward or back
  recess += hash11(crack.k * 1.93 + salt + 4.1) * 1.1 * smoothstep(0, 2.0, d);

  const tier = jitteredCell(hM / FRACTURE_TIER, salt + 7.7, HERO_CELL_JITTER, 0);
  const tierK = tier.k;
  const tM = tier.width * FRACTURE_TIER;
  const tPos = tier.f * tM;
  const panel = wallCell(s, 0, FRACTURE_PANEL, salt + tierK * 5.9, path);
  const broke = hash11(panel.k * 3.17 + tierK * 7.9 + salt);
  if (broke > 0.6) {
    const pM = panel.width * FRACTURE_PANEL;
    const pPos = panel.f * pM;
    const inside = smoothstep(0, 1.8, pPos) * smoothstep(0, 1.8, pM - pPos) * smoothstep(0, 1.2, tPos) * smoothstep(0, 1.2, tM - tPos);
    recess += (0.9 + (broke - 0.6) * 4.0) * inside;
  }
  return recess;
}

/**
 * 0..1 depth of the rain rills on a soft cliff at (s, hM): V-shaped gutters some 8 m apart that lean and wander a
 * little, with a rounded rib between each pair. Every second or so is shallow. Recess only, like `fractureRecess`.
 */
function rillRecess(s: number, hM: number, path: CanyonPath, sideSeed: number): number {
  const salt = 213.1 + sideSeed * 7.9;
  const spacing = 8.0;
  const cell = wallCell(s, Math.sin(hM * 0.21 + sideSeed) * 0.9 + hM * 0.05, spacing, salt, path);
  const wM = cell.width * spacing;
  const pos = cell.f * wM;
  const period = path.isRingCanyon ? Math.max(3, Math.round(Math.max(1, path.canyonLength) / spacing)) : 0;
  const side = cell.f < 0.5 ? cell.k : period > 0 ? (cell.k + 1) % period : cell.k + 1;
  const x = Math.min(1, Math.min(pos, wM - pos) / Math.max(1.6, wM * 0.5));
  return (0.35 + 0.65 * hash11(side * 3.37 + salt)) * (1 - x) * (1 - x * 0.4);
}

/**
 * Horizontal protrusion (and a small vertical jitter) of the trail-side hero cliff.
 * `(x, y, z)` is the vertex's approximate world position: the shelves are read where the shader reads its beds
 * (`heroStrataAt`: strata height with dip and desktop bed warp, facies rows blended), so they sit on the same
 * beds as the colour bands and chisel ledges instead of sliding with the trail; mountain profiles (alpine,
 * Himalaya) do not use the beds.
 */
export function heroCliffSlabDisplacement(
  s: number,
  heightAboveTrail: number,
  path: CanyonPath,
  sideSeed: number,
  profile: TerrainProfile,
  beds: HeroBedProfile,
  x: number,
  z: number,
  y: number
): {
  protrusion: number;
  yJitter: number;
} {
  const toeFade = smoothstep(0.0, 1.35, heightAboveTrail);
  if (toeFade <= 0.001) return { protrusion: 0, yJitter: 0 };

  if (profile === 'alpine_gorge') {
    // Ice-scoured alpine granite & cleaved Dolomite buttresses: vertical glacial ribs + angled joint blocks (no horizontal sandstone shelves).
    // Joint sets: cell-hashed spacing (0.6-1.6x the ~24 m mean) with each wall segment's dip turned 4-6 deg.
    const sOff = s + sideSeed * 137.4;
    const ribA = Math.pow(path.noise.ridgeNoise2D(sOff * 0.036, heightAboveTrail * 0.018 + sideSeed * 2.1), 1.45);
    const ribB = path.noise.fbm2D(sOff * 0.075, heightAboveTrail * 0.052 + sideSeed * 4.3, 2);
    const baseDip = Math.atan2(0.14, 0.22);
    const kh = 0.14 / Math.tan(baseDip + dipJitter(sOff, 41.7 + sideSeed * 5.1));
    const phase = (sOff * 0.14 - (heightAboveTrail - 17) * kh - 17 * 0.22 + ribB * 2.4) / (Math.PI * 2);
    const cell = jitteredCell(phase / HERO_CELL_SCALE, 23.9 + sideSeed * 3.7, HERO_CELL_JITTER, 0);
    const diagJoint = Math.sin(cell.f * Math.PI * 2);
    const cleavage = smoothstep(-0.35, 0.55, diagJoint) * 1.45 - 0.55;
    const rawProtrusion = ((ribA - 0.35) * 3.1 + cleavage + ribB * 1.2) * toeFade;
    const yJitter = ribB * 0.32 * toeFade;
    return { protrusion: rawProtrusion, yJitter };
  }

  if (profile === 'himalaya') {
    // Steeply-tilted tectonic Himalayan gneiss thrust slabs & frost-shattered jagged crags. Slabs ~6.4 m
    // (cell-hashed 0.6-1.6x), each wall segment's tilt turned 4-6 deg.
    const sOff = s + sideSeed * 151.7;
    const baseDip = Math.atan2(0.34, 0.85);
    const kh = 0.34 / Math.tan(baseDip + dipJitter(sOff, 87.3 + sideSeed * 6.7));
    const tiltedH = (heightAboveTrail - 17) * kh + 17 * 0.85 + sOff * 0.34;
    const thrustWarp = path.noise.fbm2D(sOff * 0.020, heightAboveTrail * 0.010 + sideSeed, 2) * 3.6;
    const slab = jitteredCell((tiltedH + thrustWarp) / (6.4 * HERO_CELL_SCALE), 61.3 + sideSeed * 2.9, HERO_CELL_JITTER, 0);
    const slabPhase = slab.f;
    const thrustEdge = smoothstep(0.08, 0.24, slabPhase) * (1.0 - smoothstep(0.80, 0.98, slabPhase) * 0.55);
    // Ribs and joints run up the face. Relief that also comes and goes with height dimples it, and snow fills each
    // dimple with its own round patch.
    const crag = Math.pow(path.noise.ridgeNoise2D(sOff * 0.045 + heightAboveTrail * 0.014, heightAboveTrail * 0.006 + sideSeed * 3.3), 1.55) * 3.2;
    const shatter = (path.noise.noise2D(sOff * 0.13, heightAboveTrail * 0.022 + sideSeed * 9.1) - 0.5) * 1.4;
    const rawProtrusion = (thrustEdge * 1.15 - 0.42 + crag * 0.6 + shatter * 0.28) * toeFade;
    const yJitter = shatter * 0.38 * toeFade;
    return { protrusion: rawProtrusion, yJitter };
  }

  const at = heroStrataAt(beds, x, z, y);
  const hM = at.hM;
  const wRow = at.w;
  const rowA = beds.rows[at.row0];
  const rowB = beds.rows[at.row1];
  const sOff = s + sideSeed * 137.4;
  // Facies rows blend like the shader's texture rows: shelf profile and block pattern alike.
  let shelf = heroProfileAt(rowA, hM);
  heroRowBlock(rowA, hM, s, sOff, path, sideSeed);
  let factor = rowBlockOut.factor;
  let tone = rowBlockOut.tone;
  if (wRow > 1e-4) {
    shelf += (heroProfileAt(rowB, hM) - shelf) * wRow;
    heroRowBlock(rowB, hM, s, sOff, path, sideSeed);
    factor += (rowBlockOut.factor - factor) * wRow;
    tone += (rowBlockOut.tone - tone) * wRow;
  }

  let buttress: number;
  let crumble: number;
  let rough: number;
  if (path.isRingCanyon) {
    const L = Math.max(1, path.canyonLength);
    const ringR = L / (Math.PI * 2);
    const ang = ((((s % L) + L) % L) / L) * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    buttress =
      Math.pow(
        path.noise.ridgeNoise2D(ca * 0.028 * ringR + hM * 0.035 + sideSeed * 3.7, sa * 0.028 * ringR - hM * 0.027),
        1.45
      ) * 2.6;
    crumble = path.noise.noise2D(ca * 0.21 * ringR + hM * 0.3 + sideSeed * 5.3, sa * 0.21 * ringR) * 0.6;
    rough = path.noise.ridgeNoise2D(ca * 0.16 * ringR - hM * 0.11, sa * 0.16 * ringR + hM * 0.19 + sideSeed * 2.9);
  } else {
    buttress = Math.pow(path.noise.ridgeNoise2D(sOff * 0.028, hM * 0.035 + sideSeed), 1.45) * 2.6;
    crumble = path.noise.noise2D(sOff * 0.21, hM * 0.3 + sideSeed * 5.3) * 0.6;
    rough = path.noise.ridgeNoise2D(sOff * 0.16, hM * 0.22 + sideSeed * 2.9);
  }
  // Soft units recess into a crumbly slope; hard beds stand out as jointed blocks.
  const softness = Math.max(0, Math.min(1, 1 - (shelf + 0.9) / 3.9));
  // Hard faces get a weathered ~6 m knobbly relief so a single massive bed is not a smooth sheet.
  const rawProtrusion =
    (Math.max(shelf, 0) * factor +
      Math.min(shelf, 0) +
      crumble * 0.9 * softness +
      (rough - 0.62) * 2.4 * (1 - softness) +
      buttress * 0.58 -
      (beds.fracture > 0 ? fractureRecess(s, hM, path, sideSeed) * beds.fracture * (1 - softness * 0.6) * smoothstep(1.2, 5.0, heightAboveTrail) : 0) -
      (beds.rill > 0 ? rillRecess(s, hM, path, sideSeed) * beds.rill * (0.25 + 0.75 * softness) * smoothstep(1.2, 5.0, heightAboveTrail) : 0)) *
    toeFade;
  const yJitter = (tone - 0.5) * 0.44 * toeFade;
  return { protrusion: rawProtrusion, yJitter };
}

/**
 * Area-weighted vertex normals of an indexed triangle list, the same arithmetic in the same order as
 * `BufferGeometry.computeVertexNormals` + `normalizeNormals` (three.js r187): per triangle cb = (C - B) x (A - B),
 * added to each corner's float32 sum, then every sum scaled by 1 / (length || 1). So the result is bit-identical,
 * without a geometry, Vector3 scratch or attribute accessors per corner.
 */
function computeIndexedVertexNormals(pos: Float32Array, index: Uint32Array): Float32Array {
  const nrm = new Float32Array(pos.length);
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i] * 3;
    const b = index[i + 1] * 3;
    const c = index[i + 2] * 3;
    const bx = pos[b];
    const by = pos[b + 1];
    const bz = pos[b + 2];
    const cbx = pos[c] - bx;
    const cby = pos[c + 1] - by;
    const cbz = pos[c + 2] - bz;
    const abx = pos[a] - bx;
    const aby = pos[a + 1] - by;
    const abz = pos[a + 2] - bz;
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    // Read all three corners before writing any, as three.js does (equal corners then add once)
    const ax0 = nrm[a], ay0 = nrm[a + 1], az0 = nrm[a + 2];
    const bx0 = nrm[b], by0 = nrm[b + 1], bz0 = nrm[b + 2];
    const cx0 = nrm[c], cy0 = nrm[c + 1], cz0 = nrm[c + 2];
    nrm[a] = ax0 + nx;
    nrm[a + 1] = ay0 + ny;
    nrm[a + 2] = az0 + nz;
    nrm[b] = bx0 + nx;
    nrm[b + 1] = by0 + ny;
    nrm[b + 2] = bz0 + nz;
    nrm[c] = cx0 + nx;
    nrm[c + 1] = cy0 + ny;
    nrm[c + 2] = cz0 + nz;
  }
  for (let i = 0; i < nrm.length; i += 3) {
    const x = nrm[i];
    const y = nrm[i + 1];
    const z = nrm[i + 2];
    const k = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    nrm[i] = x * k;
    nrm[i + 1] = y * k;
    nrm[i + 2] = z * k;
  }
  return nrm;
}

const MARCH_DISTS = [
  10, 18, 28, 40, 54, 70, 88, 108, 130, 155, 182, 212, 245, 280, 318, 360, 405, 455,
];
const INV_MARCH_DENOM = MARCH_DISTS.map((t) => 1.0 / (3.4 + t * 0.036));
const AZ_DIRS: readonly [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.707, 0.707],
  [-0.707, 0.707],
  [0.707, -0.707],
  [-0.707, -0.707],
];
const AO_RADII = [34, 82, 160];
const INV_AO_RADII = [1 / 34, 1 / 82, 1 / 160];

export function createMacroLightingSamplerFromDem(
  demGrid: DemGridPayload,
  sunDir: { x: number; y: number; z: number },
  fastMarch = false
): (wx: number, wy: number, wz: number) => { shadowDeficit: number; skyDeficit: number } {
  const { dem, gw, gh, minX, minZ, spanX, spanZ, maxDemY } = demGrid;
  const invSpanX = (gw - 1) / Math.max(1, spanX);
  const invSpanZ = (gh - 1) / Math.max(1, spanZ);
  const sx = sunDir.x;
  const sy = sunDir.y;
  const sz = sunDir.z;

  const sampleDem = (wx: number, wz: number): number => {
    const fx = (wx - minX) * invSpanX;
    const fz = (wz - minZ) * invSpanZ;
    if (fx < 0 || fx >= gw - 1 || fz < 0 || fz >= gh - 1) return -9999;
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = dem[z0 * gw + x0];
    const i10 = dem[z0 * gw + x0 + 1];
    const i01 = dem[(z0 + 1) * gw + x0];
    const i11 = dem[(z0 + 1) * gw + x0 + 1];
    const a = i00 + (i10 - i00) * tx;
    const b = i01 + (i11 - i01) * tx;
    return a + (b - a) * tz;
  };

  const marchStride = fastMarch ? 2 : 1;
  const azStride = fastMarch ? 2 : 1;
  const aoRadCount = fastMarch ? 2 : 3;
  const skyScale = fastMarch ? 0.25 * 0.76 : 0.125 * 0.76;

  return (wx: number, wy: number, wz: number) => {
    let shadowDeficit = 0.0;
    for (let m = 0; m < 18; m += marchStride) {
      const t = MARCH_DISTS[m];
      const rayY = wy + sy * t;
      if (rayY + 1.4 >= maxDemY) break;
      const demY = sampleDem(wx + sx * t, wz + sz * t);
      if (demY > rayY + 1.4) {
        const occ = (demY - rayY - 1.4) * INV_MARCH_DENOM[m];
        if (occ > shadowDeficit) {
          if (occ >= 0.88) {
            shadowDeficit = 0.88;
            break;
          }
          shadowDeficit = occ;
        }
      }
    }

    let sinHorizonSum = 0;
    const minH = wy + 1.0;
    if (minH < maxDemY) {
      for (let a = 0; a < 8; a += azStride) {
        const dx = AZ_DIRS[a][0];
        const dz = AZ_DIRS[a][1];
        let maxSlope = 0;
        for (let rIdx = 0; rIdx < aoRadCount; rIdx++) {
          const rad = AO_RADII[rIdx];
          const h = sampleDem(wx + dx * rad, wz + dz * rad);
          if (h > minH) {
            const slope = (h - wy) * INV_AO_RADII[rIdx];
            if (slope > maxSlope) maxSlope = slope;
          }
        }
        if (maxSlope > 0) {
          sinHorizonSum += maxSlope / Math.sqrt(1.0 + maxSlope * maxSlope);
        }
      }
    }
    const skyDeficit = Math.min(0.60, sinHorizonSum * skyScale);
    return { shadowDeficit, skyDeficit };
  };
}

/** 3x3 max-dilation passes over the splatted DEM before the shadow, sky and bounce bakes read it. */
const DEM_DILATE_PASSES = 1;

/** Share of skylight blocked deep inside a rock tunnel. */
export const TUNNEL_DARKNESS = 0.82;

/** Metres of trail per terrain chunk; chunks are hidden and shadowed as a whole. */
const CHUNK_LENGTH = 150;

function vertDist2(p: Float32Array, i: number, j: number): number {
  const x = p[i * 3] - p[j * 3];
  const y = p[i * 3 + 1] - p[j * 3 + 1];
  const z = p[i * 3 + 2] - p[j * 3 + 2];
  return x * x + y * y + z * z;
}

/**
 * Where each row of a chunk sits along the trail: evenly spaced, except that rows near a washed-out gap are
 * moved onto its rim and the foot of its end walls, so the hole you see is exactly the hole you ride.
 * The rows a chunk shares with its neighbours never move.
 */
function chunkRowPositions(path: CanyonPath, sStart: number, step: number, rowCount: number): Float64Array {
  const rows = new Float64Array(rowCount).map((_, r) => sStart + (r - 1) * step);
  const locked = new Uint8Array(rowCount);
  const snap = (rim: number, foot: number) => {
    const r = Math.round((rim - rows[0]) / step);
    const inward = Math.sign(foot - rim);
    if (r < 3 || r > rowCount - 4) return;
    if (!locked[r]) {
      rows[r] = rim;
      locked[r] = 1;
    }
    const rFoot = r + inward;
    if (!locked[rFoot]) {
      rows[rFoot] = foot;
      locked[rFoot] = 1;
    }
  };
  for (const h of path.layout.hazards) {
    if (h.kind !== 'washout') continue;
    const half = h.length / 2;
    snap(h.s - half - PIT_RIM, h.s - half + PIT_WALL);
    snap(h.s + half + PIT_RIM, h.s + half - PIT_WALL);
  }
  return rows;
}

/** Where the trail's dense columns gather: along the wheel rut, or along the edge of a washed-out gap. */
function trailFocus(path: CanyonPath, s: number, halfWidth: number, branch: PathBranch | null): number {
  if (!branch) return 0;
  let focus = path.relief.rutCenter(s, halfWidth, branch);
  if (branch !== 'main') return focus;
  for (const h of path.layout.hazards) {
    if (h.kind !== 'washout') continue;
    const near = 1 - smoothstep(1, 12, Math.abs(s - h.s) - h.length / 2);
    if (near > 0) focus += (h.d - Math.sign(h.d) * h.halfSpan - focus) * near;
  }
  return focus;
}

/**
 * Pure worker-safe terrain & DEM shadow baking kernel (zero DOM/WebGL dependencies).
 * Can execute either inside CanyonTerrainWorker.ts or synchronously on boot.
 */
/**
 * Lateral positions (m) of the trail's columns, dense around the wheel rut and sparse elsewhere, plus the same
 * positions as 0..1 fractions across the ledge. Always ascending, so neighbouring columns never cross.
 */
function trailColumnLaterals(
  innerLat: number,
  outerLat: number,
  rutCenter: number,
  shelfWeight: number
): { lats: number[]; fracs: number[] } {
  const width = outerLat - innerLat;
  const foot = width * 0.11;
  const reach = RUT_COLUMN_OFFSETS[RUT_COLUMN_OFFSETS.length - 1];
  // Squeeze the cluster on narrow or fading ledges so it always fits between the two feet
  const room = Math.max(0, Math.min(rutCenter - (innerLat + foot), outerLat - foot - rutCenter));
  const scale = Math.min(1, (room * 0.85) / reach) * shelfWeight;
  const first = rutCenter - reach * scale;
  const last = rutCenter + reach * scale;
  const lats = [
    innerLat,
    innerLat + foot,
    (innerLat + foot + first) * 0.5,
    ...RUT_COLUMN_OFFSETS.map((o) => rutCenter + o * scale),
    (last + outerLat - foot) * 0.5,
    outerLat - foot,
    outerLat,
  ];
  const n = lats.length - 1;
  return { lats, fracs: lats.map((l, i) => (width > 1e-3 ? (l - innerLat) / width : i / n)) };
}

export function computeCanyonTerrainPayload(
  seed: string,
  customOptions: CanyonCustomOptions = {},
  existing?: {
    path: CanyonPath;
    theme: CanyonTheme;
    strataCol: StrataColumn;
  },
  mobileLite = false,
  onProgress?: (fraction: number, stage: string, detail?: string) => void
): CanyonTerrainPayload {
  onProgress?.(0.02, 'TRACING CANYON PATH');
  const effTheme = existing?.theme ?? createCanyonTheme(seed, customOptions);
  const strataCol = existing?.strataCol ?? createStrataColumn(effTheme.formations);
  const path =
    existing?.path ??
    new CanyonPath(seed, effTheme, customOptions.route, {
      archetype: customOptions.circuitArchetype,
      linearArchetype: customOptions.linearArchetype,
      forgivingGaps: customOptions.forgivingGaps,
    });
  onProgress?.(0.07, 'SCULPTING CANYON TERRAIN');
  // Same (column, seed, strataMaxY) on the worker and the main thread, so both build the same beds.
  const landform = WALL_LANDFORMS[effTheme.biomeId];
  const heroBeds = createHeroBedProfile(strataCol, seed, path.strataMaxY, mobileLite, landform?.fracture ?? 0, landform?.rill ?? 0);
  // Lower-gorge bench (Tonto platform) at the column's thickest soft unit above the inner gorge.
  const softBench = findSoftBench(strataCol.formations);

  const playableStep = mobileLite ? 3.1 : 2.1;
  const vistaStep = mobileLite ? 8.8 : 6.2;
  const chunkSpecs: { sStart: number; sEnd: number; step: number }[] = [];

  if (path.isRingCanyon) {
    // Closed 360-deg ring canyon: partition [0, canyonLength] cleanly with periodic wrap at the seam!
    const ringChunkCount = Math.max(8, Math.round(path.canyonLength / CHUNK_LENGTH));
    const ringSpan = path.canyonLength / ringChunkCount;
    for (let ci = 0; ci < ringChunkCount; ci++) {
      chunkSpecs.push({
        sStart: ci * ringSpan,
        sEnd: (ci + 1) * ringSpan,
        step: playableStep,
      });
    }
  } else {
    const totalGenStart = -56;
    const playableGenEnd = path.canyonLength + 64;
    const vistaGenEnd = path.canyonLength + path.downstreamLength;
    const playableChunkCount = Math.max(4, Math.round((playableGenEnd - totalGenStart) / CHUNK_LENGTH));
    const vistaChunkCount = Math.max(2, Math.round((vistaGenEnd - playableGenEnd) / 220));
    const playableSpan = (playableGenEnd - totalGenStart) / playableChunkCount;
    const vistaSpan = (vistaGenEnd - playableGenEnd) / vistaChunkCount;
    // Behind the start, only ever seen over the rider's shoulder or by a camera out to the side
    const behindStart = -path.upstreamLength;
    const behindMiddle = (behindStart + totalGenStart) / 2;
    chunkSpecs.push(
      { sStart: behindStart, sEnd: behindMiddle, step: vistaStep },
      { sStart: behindMiddle, sEnd: totalGenStart, step: vistaStep }
    );
    for (let ci = 0; ci < playableChunkCount; ci++) {
      chunkSpecs.push({
        sStart: totalGenStart + ci * playableSpan,
        sEnd: totalGenStart + (ci + 1) * playableSpan,
        step: playableStep,
      });
    }
    for (let vi = 0; vi < vistaChunkCount; vi++) {
      chunkSpecs.push({
        sStart: playableGenEnd + vi * vistaSpan,
        sEnd: playableGenEnd + (vi + 1) * vistaSpan,
        step: vistaStep,
      });
    }
  }

  const terrainProfile: TerrainProfile = effTheme.terrainProfile;
  const isAlpine = terrainProfile === 'alpine_gorge';
  const isHimalaya = terrainProfile === 'himalaya';
  const isMountain = isAlpine || isHimalaya;

  // Talus aprons under hard-over-soft contacts (canyon biomes: mountain walls have no strata cliffs).
  const talusSpanM = Math.max(180.0, path.strataMaxY);
  const talusContacts = isMountain ? [] : findTalusContacts(strataCol.formations, talusSpanM);
  const apronOut = createTalusFill();
  // Each wall column (one per side and wall per row) gets its own key, so the apron reads its profile once.
  let apronColumnSeq = 0;
  // The wall column being filled: `shape(hn)` is its horizontal profile (metres into the wall) at height fraction
  // hn = (y - baseY) / h, set per vertex before `talusApronFill` reads it through `apronPosAt` (strata metres).
  const apronCtx = { baseY: 0, h: 1, dip: 0, shape: (hn: number): number => hn };
  const apronPosAt = (hAt: number): number =>
    apronCtx.shape(Math.max(0, Math.min(1, (hAt - apronCtx.dip - apronCtx.baseY) / apronCtx.h)));
  // Canyon walls step with the strata: cliffs in hard units, benches in soft ones, mesh columns on the contacts.
  const stepped = landform ? createSteppedWallProfile(strataCol.formations, talusSpanM, mobileLite, landform) : null;
  const wallLevelCount = stepped ? stepped.levels.hM.length : 0;
  const levelU = new Float64Array(wallLevelCount);
  const steppedDist = new Float64Array(wallLevelCount + 1);
  const steppedY = new Float64Array(wallLevelCount + 1);
  const steppedTalus = new Float64Array(wallLevelCount + 1);
  // Scratch outputs of the upper-wall shape closures (read at once).
  const upShape = { wy: 0, approxX: 0, approxZ: 0, dip: 0, run: 0, spurs: 0 };

  const hasUpper = path.hasUpperTiers;
  const outerRidgeCols = isMountain ? (mobileLite ? 14 : 30) : 3;
  const leftPlateauCols = outerRidgeCols;
  const leftUpperCols = stepped ? wallLevelCount + 1 : hasUpper ? (mobileLite ? 11 : isMountain ? 22 : 16) : mobileLite ? 15 : isMountain ? 34 : 24;
  const leftHighHeroCols = hasUpper ? (mobileLite ? 10 : 14) : 0;
  const leftTrailCols = RUT_COLUMN_OFFSETS.length + 6;
  const leftHighTrailCols = hasUpper ? leftTrailCols : 0;
  const leftMidCliffCols = hasUpper ? (mobileLite ? 11 : 16) : 0;
  const leftHeroCols = hasUpper ? (mobileLite ? 10 : 14) : mobileLite ? 12 : 18;
  // Mountain gorges need rows enough for their ledges
  const leftDropCols = stepped ? wallLevelCount + 3 : mobileLite ? 20 : 40;
  const riverCols = 3;
  const rightDropCols = leftDropCols;
  const rightTrailCols = leftTrailCols;
  const rightHeroCols = leftHeroCols;
  const rightMidCliffCols = leftMidCliffCols;
  const rightHighTrailCols = leftHighTrailCols;
  const rightHighHeroCols = leftHighHeroCols;
  const rightUpperCols = leftUpperCols;
  const rightPlateauCols = outerRidgeCols;
  const totalCols =
    leftPlateauCols +
    leftUpperCols +
    leftHighHeroCols +
    leftHighTrailCols +
    leftMidCliffCols +
    leftHeroCols +
    leftTrailCols +
    leftDropCols +
    riverCols +
    rightDropCols +
    rightTrailCols +
    rightHeroCols +
    rightMidCliffCols +
    rightHighTrailCols +
    rightHighHeroCols +
    rightUpperCols +
    rightPlateauCols;

  const leftHighTrailStartCol = leftPlateauCols + leftUpperCols + leftHighHeroCols;
  const leftLowTrailStartCol = leftHighTrailStartCol + leftHighTrailCols + leftMidCliffCols + leftHeroCols;
  const rightLowTrailStartCol = leftLowTrailStartCol + leftTrailCols + leftDropCols + riverCols + rightDropCols;
  const rightHighTrailStartCol = rightLowTrailStartCol + rightTrailCols + rightHeroCols + rightMidCliffCols;
  // First column of the right canyon side for the aWallMeta bake (the middle river column)
  const wallMetaMidCol = leftLowTrailStartCol + leftTrailCols + leftDropCols + 1;

  // Far mesh columns of stepped walls: one per strata contact on the walls, every third elsewhere
  let farCols: number[] | undefined;
  if (stepped) {
    const keep = new Set<number>([0, totalCols - 1]);
    const levelled = new Set<number>();
    const mark = (first: number, last: number, rising: boolean): void => {
      for (let k = 0; k < wallLevelCount; k++) {
        const c = rising ? first + k : last - k;
        levelled.add(c);
        if (stepped.levels.far[k]) keep.add(c);
      }
      keep.add(first).add(last);
    };
    mark(leftPlateauCols + 1, leftPlateauCols + leftUpperCols - 1, false);
    const leftDrop = leftLowTrailStartCol + leftTrailCols;
    mark(leftDrop, leftDrop + wallLevelCount - 1, false);
    const rightDrop = leftDrop + leftDropCols + riverCols;
    mark(rightDrop + 3, rightDrop + 2 + wallLevelCount, true);
    const rightUpper = totalCols - rightPlateauCols - rightUpperCols;
    mark(rightUpper, rightUpper + wallLevelCount - 1, true);
    keep.add(leftPlateauCols).add(totalCols - rightPlateauCols - 1);
    for (let c = 0, since = 0; c < totalCols; c++) {
      if (levelled.has(c) || keep.has(c)) since = 0;
      else if (++since === 3) {
        keep.add(c);
        since = 0;
      }
    }
    farCols = [...keep].sort((a, b) => a - b);
  }

  // Spatial 2D hash grid of 3D riding corridor envelopes on circuits:
  // 1) openCorridorSlices: bridges (including abutments & 180-deg hairpins!) + multi-level jump crossings
  //    -> smoothly depresses non-trail terrain below the riding deck with ZERO cliff tearing or abutment clipping!
  // 2) boreCorridorSlices: 360-deg bored cliff tunnels ('bore' / 'bore_gallery') on main & alt branches
  //    -> cleanly cuts ONLY non-trail cliff wall quads strictly inside the tunnel aperture (sealed by thick RockTunnel collars)
  //       so road floors NEVER get deleted and terrain NEVER slices through tunnel interiors!
  interface CircuitCorridorSlice {
    posX: number;
    posZ: number;
    tangX: number;
    tangZ: number;
    rightX: number;
    rightZ: number;
    deckY: number;
    clearHW: number;
    halfLen: number;
    depressDepth: number;
  }
  interface BoreApertureSlice {
    posX: number;
    posZ: number;
    tangX: number;
    tangZ: number;
    rightX: number;
    rightZ: number;
    floorY: number;
    halfW: number;
    ceilH: number;
  }
  const CORR_CELL = 16;
  const openGrid = new Map<string, CircuitCorridorSlice[]>();
  const boreGrid = new Map<string, BoreApertureSlice[]>();
  const addToGrid = <T extends { posX: number; posZ: number }>(
    grid: Map<string, T[]>,
    item: T,
    rad: number
  ) => {
    const x0 = Math.floor((item.posX - rad) / CORR_CELL);
    const x1 = Math.floor((item.posX + rad) / CORR_CELL);
    const z0 = Math.floor((item.posZ - rad) / CORR_CELL);
    const z1 = Math.floor((item.posZ + rad) / CORR_CELL);
    for (let gx = x0; gx <= x1; gx++) {
      for (let gz = z0; gz <= z1; gz++) {
        const k = `${gx},${gz}`;
        let arr = grid.get(k);
        if (!arr) {
          arr = [];
          grid.set(k, arr);
        }
        arr.push(item);
      }
    }
  };

  if (path.isCircuit) {
    // 1a. All bridges (full abutment coverage for cliff walls; active shelves protected in writeVert!)
    for (const br of path.bridges) {
      const sLo = br.sStart;
      const sHi = br.sEnd;
      for (let ts = sLo; ts <= sHi + 0.01; ts += 1.2) {
        const sSample = Math.min(ts, sHi);
        const bps = path.samplePath(sSample, br.branch);
        const sl: CircuitCorridorSlice = {
          posX: bps.trailPos.x,
          posZ: bps.trailPos.z,
          tangX: bps.tangent2D.x,
          tangZ: bps.tangent2D.z,
          rightX: bps.right2D.x,
          rightZ: bps.right2D.z,
          deckY: bps.ledgeY,
          clearHW: Math.max(br.deckHalfWidth, bps.halfWidth) + 3.0,
          halfLen: 1.0,
          depressDepth: 2.6,
        };
        addToGrid(openGrid, sl, sl.clearHW + 7);
        if (ts >= sHi) break;
      }
    }
    // 1b. All multi-level jump crossings (strictly across open flight gap; never depresses takeoff/landing shelves!)
    for (const jc of path.jumpCrossings) {
      const sLo = Math.min(jc.sTakeoff + 1.9, (jc.sTakeoff + jc.sLand) * 0.5);
      const sHi = Math.max(jc.sLand - 1.1, sLo);
      for (let ts = sLo; ts <= sHi + 0.01; ts += 1.3) {
        const sSample = Math.min(ts, sHi);
        const bps = path.samplePath(sSample, jc.branch);
        const u = Math.max(0, Math.min(1, (sSample - jc.sTakeoff) / Math.max(1, jc.sLand - jc.sTakeoff)));
        const chordY = jc.yTakeoff + (jc.yLand - jc.yTakeoff) * u;
        const sl: CircuitCorridorSlice = {
          posX: bps.trailPos.x,
          posZ: bps.trailPos.z,
          tangX: bps.tangent2D.x,
          tangZ: bps.tangent2D.z,
          rightX: bps.right2D.x,
          rightZ: bps.right2D.z,
          deckY: Math.min(bps.ledgeY, chordY),
          clearHW: Math.max(bps.halfWidth, jc.landingHalfWidth) + 2.5,
          halfLen: 1.1,
          depressDepth: jc.kind === 'step_up' ? 2.2 : 4.2,
        };
        addToGrid(openGrid, sl, sl.clearHW + 7);
        if (ts >= sHi) break;
      }
    }
    // 1c. All 360-deg bored cliff tunnels ('bore' & 'bore_gallery') on circuits:
    //     Linear main-line bore_gallery sections already carve a continuous shelf & intact cliff wall,
    //     so only cut bore apertures on circuits OR on linear alt-branch cliff-tunnel shortcuts (`branch === 'alt'`).
    for (const rz of path.layout.tunnels) {
      if (rz.style !== 'bore' && rz.style !== 'bore_gallery') continue;
      const branch = rz.branch ?? 'main';
      const isAltBore = branch === 'alt';
      const sPad = isAltBore ? 2.5 : 5.0;
      for (let ts = rz.sStart - sPad; ts <= rz.sEnd + sPad; ts += 1.6) {
        const bps = path.samplePath(ts, branch);
        const sl: BoreApertureSlice = {
          posX: bps.trailPos.x,
          posZ: bps.trailPos.z,
          tangX: bps.tangent2D.x,
          tangZ: bps.tangent2D.z,
          rightX: bps.right2D.x,
          rightZ: bps.right2D.z,
          floorY: bps.ledgeY,
          // Keep alt-branch cliff portals tight so their carved opening stays 100% enclosed by the tunnel rock collar!
          halfW: bps.halfWidth + (isAltBore ? 0.8 : 2.6),
          ceilH: isAltBore ? 6.6 : 8.0,
        };
        addToGrid(boreGrid, sl, sl.halfW + 4.5);
      }
    }
  } else {
    // Linear alt-branch cliff-bore shortcut tunnels need tight portal apertures cut into the cliff wall
    for (const rz of path.layout.tunnels) {
      if (rz.style !== 'bore' || rz.branch !== 'alt') continue;
      const sPad = 2.5;
      for (let ts = rz.sStart - sPad; ts <= rz.sEnd + sPad; ts += 1.6) {
        const bps = path.samplePath(ts, 'alt');
        const sl: BoreApertureSlice = {
          posX: bps.trailPos.x,
          posZ: bps.trailPos.z,
          tangX: bps.tangent2D.x,
          tangZ: bps.tangent2D.z,
          rightX: bps.right2D.x,
          rightZ: bps.right2D.z,
          floorY: bps.ledgeY,
          halfW: bps.halfWidth + 0.8,
          ceilH: 6.6,
        };
        addToGrid(boreGrid, sl, sl.halfW + 4.5);
      }
    }
  }

  const sampleDualClamped = (s: number): DualWallRowSample => path.sampleExtendedDualWall(s);

  interface PendingChunkData {
    sStart: number;
    sEnd: number;
    numRows: number;
    positions: Float32Array;
    trailInfos: Float32Array;
    geoMetas: Float32Array;
    wallMetas: Uint8Array;
    uvs: Float32Array;
    /** Triangle indices over the extended rows (the skirt rows included), for the normals. */
    indices: Uint32Array;
    /** Per row: how roofed-over a trail tier is, and the columns that lie under that roof. */
    rowCover: { cover: number; from: number; to: number }[];
  }
  const pendingChunks: PendingChunkData[] = [];
  const riverProfiles: { s: number; pts: { d: number; y: number }[] }[] = [];
  const riverProfileColStart = leftLowTrailStartCol + leftTrailCols + leftDropCols - 5;
  const riverProfileColCount = 5 + riverCols + 5;

  // Cuts ONLY vertical/sloped cliff-wall quads that slice through a bore tunnel interior (NEVER deletes flat road floors!)
  const isQuadInBoreAperture = (
    pos: Float32Array,
    tInfo: Float32Array,
    a: number,
    b: number,
    d: number,
    e: number
  ): boolean => {
    if (boreGrid.size === 0) return false;
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
    const dx = pos[d * 3], dy = pos[d * 3 + 1], dz = pos[d * 3 + 2];
    const ex = pos[e * 3], ey = pos[e * 3 + 1], ez = pos[e * 3 + 2];
    const minY = Math.min(ay, by, dy, ey);
    const maxY = Math.max(ay, by, dy, ey);
    const avgTMask = (tInfo[a * 4 + 1] + tInfo[b * 4 + 1] + tInfo[d * 4 + 1] + tInfo[e * 4 + 1]) * 0.25;
    const isFlatShelf = avgTMask >= 0.35 && maxY - minY < 3.4;

    const cx = (ax + bx + dx + ex) * 0.25;
    const cy = (ay + by + dy + ey) * 0.25;
    const cz = (az + bz + dz + ez) * 0.25;

    const testPt = (px: number, py: number, pz: number, useQuadYRange: boolean): boolean => {
      const list = boreGrid.get(`${Math.floor(px / CORR_CELL)},${Math.floor(pz / CORR_CELL)}`);
      if (!list) return false;
      for (let i = 0; i < list.length; i++) {
        const sl = list[i];
        // Protect genuine flat road floor quads at tunnel floor elevation (even on steep mountain descents!);
        // cut only cliff wall quads rising across the bore opening.
        if (isFlatShelf && cy <= sl.floorY + 2.8) continue;
        if (useQuadYRange) {
          if (maxY < sl.floorY + 0.45 || minY > sl.floorY + sl.ceilH) continue;
        } else {
          if (py < sl.floorY + 0.35 || py > sl.floorY + sl.ceilH + 0.35) continue;
        }
        const rx = px - sl.posX;
        const rz = pz - sl.posZ;
        const along = Math.abs(rx * sl.tangX + rz * sl.tangZ);
        if (along > 2.6) continue;
        const lat = Math.abs(rx * sl.rightX + rz * sl.rightZ);
        if (lat < sl.halfW) return true;
      }
      return false;
    };

    if (testPt(cx, cy, cz, true)) return true;
    // Also test quad corners & edge midpoints at their true elevation so large cliff quads can't poke an edge
    // across the tunnel, without falsely deleting high mountainside quads far above the tunnel ceiling!
    if (!isFlatShelf) {
      if (
        testPt(ax, ay, az, false) ||
        testPt(bx, by, bz, false) ||
        testPt(dx, dy, dz, false) ||
        testPt(ex, ey, ez, false) ||
        testPt((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5, false) ||
        testPt((dx + ex) * 0.5, (dy + ey) * 0.5, (dz + ez) * 0.5, false) ||
        testPt((ax + dx) * 0.5, (ay + dy) * 0.5, (az + dz) * 0.5, false) ||
        testPt((bx + ex) * 0.5, (by + ey) * 0.5, (bz + ez) * 0.5, false)
      ) {
        return true;
      }
    }
    return false;
  };

  // Mountain walls on linear runs. Rows run out along x, so where the trail swings across the canyon neighbouring rows
  // start far apart in x and only metres apart in z: rims that kept their distance from the trail would stand there as
  // rows of needles. `rangeAxis` is the canyon's x smoothed over some 600 m (see `rangeX`); `rimLag` is how much farther
  // out each side's rim must stand for its line not to swing out faster than it runs along, which leaves a long slope
  // up to it: a coarse probe pass (chunk -1 below) lays the rims first and measures it.
  const RANGE_STEP = 10;
  let rangeAxis: Float64Array | null = null;
  let rimLag: [Float64Array, Float64Array] | null = null;
  let rangeStart = 0;
  if (isMountain && !path.isRingCanyon) {
    rangeStart = chunkSpecs[0].sStart - RANGE_STEP;
    const sLast = chunkSpecs[chunkSpecs.length - 1].sEnd + RANGE_STEP;
    const samples = Array.from({ length: Math.ceil((sLast - rangeStart) / RANGE_STEP) + 2 }, (_, i) =>
      path.sampleExtendedDualWall(rangeStart + i * RANGE_STEP)
    );
    const at = (i: number) => samples[Math.max(0, Math.min(samples.length - 1, i))];
    const smooth = (get: (i: number) => number, sigma: number): Float64Array =>
      Float64Array.from(samples, (_, i) => {
        let sum = 0;
        let wt = 0;
        for (let k = -Math.ceil(sigma * 2.5); k <= sigma * 2.5; k++) {
          const w = Math.exp((-0.5 * k * k) / (sigma * sigma));
          sum += get(i + k) * w;
          wt += w;
        }
        return sum / wt;
      });
    rangeAxis = smooth((i) => at(i).riverCenter.x, 16);
    rimLag = [new Float64Array(samples.length), new Float64Array(samples.length)];
  }
  const rangeLerp = (t: Float64Array, s: number): number => {
    const f = Math.max(0, Math.min(t.length - 1.001, (s - rangeStart) / RANGE_STEP));
    const k = Math.floor(f);
    return t[k] + (t[k + 1] - t[k]) * (f - k);
  };

  for (let ci = rimLag ? -1 : 0; ci < chunkSpecs.length; ci++) {
    const { sStart, sEnd, step: sStep } =
      ci < 0
        ? { sStart: rangeStart, sEnd: rangeStart + (rimLag![0].length - 1) * RANGE_STEP, step: RANGE_STEP }
        : chunkSpecs[ci];
    const numRows = Math.max(2, Math.ceil((sEnd - sStart) / sStep) + 1);
    const actualStep = (sEnd - sStart) / (numRows - 1);
    const numRowsExt = numRows + 2;

    const positions = new Float32Array(numRowsExt * totalCols * 3);
    const trailInfos = new Float32Array(numRowsExt * totalCols * 4);
    const rowS = path.isCircuit
      ? new Float64Array(numRowsExt).map((_, r) => sStart + (r - 1) * actualStep)
      : chunkRowPositions(path, sStart, actualStep, numRowsExt);
    const rowCover: PendingChunkData['rowCover'] = [];
    const geoMetas = new Float32Array(numRowsExt * totalCols * 3);
    const wallMetas = new Uint8Array(numRowsExt * totalCols * 4);
    const uvs = new Float32Array(numRowsExt * totalCols * 2);

    for (let r = 0; r < numRowsExt; r++) {
      const s = rowS[r];
      const dw = sampleDualClamped(s);
      const rRight = dw.riverRight2D;

      if (!path.isCircuit) {
        const cover = path.tunnelCover(s);
        if (cover > 0) {
          const onRightWall = path.samplePath(s, 'main').wallSide === 1;
          if (onRightWall) {
            rowCover.push({
              cover,
              from: r * totalCols + rightLowTrailStartCol,
              to: r * totalCols + rightLowTrailStartCol + rightTrailCols + 5,
            });
          } else {
            rowCover.push({
              cover,
              from: r * totalCols + leftLowTrailStartCol - 5,
              to: r * totalCols + leftLowTrailStartCol + leftTrailCols,
            });
          }
        }
      } else {
        // Multi-tier circuit tunnel darkening: look up each active shelf's exact trackS!
        const checkCover = (trackS: number | undefined, colStart: number, colLen: number, padL: number, padR: number) => {
          if (trackS === undefined || trackS < 0) return;
          const cov = path.tunnelCover(trackS, 'main');
          if (cov > 0) {
            rowCover.push({
              cover: cov,
              from: r * totalCols + colStart - padL,
              to: r * totalCols + colStart + colLen + padR,
            });
          }
        };
        checkCover(dw.leftTrackS, leftLowTrailStartCol, leftTrailCols, 5, 0);
        checkCover(dw.rightTrackS, rightLowTrailStartCol, rightTrailCols, 0, 5);
        if (hasUpper) {
          checkCover(dw.leftHighTrackS, leftHighTrailStartCol, leftHighTrailCols, 5, 0);
          checkCover(dw.rightHighTrackS, rightHighTrailStartCol, rightHighTrailCols, 0, 5);
        }
      }

      // Periodic noise coordinates on Mesa Ring guarantee 0.000m watertight seam between u = 0 and u = canyonLength!
      const ringL = Math.max(1, path.canyonLength);
      const ringR = ringL / (Math.PI * 2);
      const ringAngle = path.isRingCanyon ? ((((s % ringL) + ringL) % ringL) / ringL) * Math.PI * 2 : 0;
      const ringCos = Math.cos(ringAngle);
      const ringSin = Math.sin(ringAngle);
      const sNoise2D = (freqS: number, y: number, sAdd = 0): number =>
        path.isRingCanyon
          ? path.noise.noise2D(ringCos * freqS * ringR + sAdd * 0.71 + y * 1.13, ringSin * freqS * ringR - y * 0.79)
          : path.noise.noise2D(s * freqS + sAdd, y);
      const sFbm2D = (freqS: number, y: number, octaves: number, sAdd = 0): number =>
        path.isRingCanyon
          ? path.noise.fbm2D(ringCos * freqS * ringR + sAdd * 0.71 + y * 1.13, ringSin * freqS * ringR - y * 0.79, octaves)
          : path.noise.fbm2D(s * freqS + sAdd, y, octaves);
      const sRidge2D = (freqS: number, y: number, sAdd = 0): number =>
        path.isRingCanyon
          ? path.noise.ridgeNoise2D(ringCos * freqS * ringR + sAdd * 0.71 + y * 1.13, ringSin * freqS * ringR - y * 0.79)
          : path.noise.ridgeNoise2D(s * freqS + sAdd, y);
      /**
       * `sFbm2D` seeded per tier (`sAdd = k * tierStep + sAddBase`, k = floor(tierCoord)), blended into the next
       * tier's seed around each boundary with the variance kept (mix / sqrt(a^2 + b^2)). Outside the blend band it
       * is exactly the old per-tier value.
       */
      const sFbm2DTiered = (
        freqS: number,
        y: number,
        octaves: number,
        tierCoord: number,
        tierStep: number,
        sAddBase: number
      ): number => {
        const tp = tierCoord - 0.5;
        const k = Math.floor(tp);
        const w = smoothstep(0.5 - TIER_BLEND, 0.5 + TIER_BLEND, tp - k);
        if (w <= 0) return sFbm2D(freqS, y, octaves, k * tierStep + sAddBase);
        if (w >= 1) return sFbm2D(freqS, y, octaves, (k + 1) * tierStep + sAddBase);
        const a = sFbm2D(freqS, y, octaves, k * tierStep + sAddBase);
        const b = sFbm2D(freqS, y, octaves, (k + 1) * tierStep + sAddBase);
        return (a * (1 - w) + b * w) / Math.sqrt((1 - w) * (1 - w) + w * w);
      };

      const nCoordA = path.isRingCanyon ? ringCos * 1.4 : s * 0.0035;
      const nCoordB = path.isRingCanyon ? ringSin * 1.4 : 1.7;
      // On mountain ranges, keep the near rim undulating through mountain saddles/cols so the open sky & soaring
      // outer peaks dominate the view instead of an enclosing flat canyon box wall!
      const linearRimBase = path.startElevation;
      const leftRimY = path.isRingCanyon
        ? path.mesaCapY + path.noise.noise2D(nCoordA * 1.6, nCoordB * 1.6) * 8
        : isMountain
          ? Math.max(
              (dw.leftHighY ?? dw.leftY) + (isHimalaya ? 62 : 48),
              (path.isCircuit ? 360 : linearRimBase + (isHimalaya ? 10 : -5)) +
                effTheme.rimHeightOffset +
                path.noise.fbm2D(nCoordA * 0.9, nCoordB * 0.9, 3) * (isHimalaya ? 95 : 70)
            )
          : Math.max(
              (dw.leftHighY ?? dw.leftY) + Math.min(90, Math.max(52, linearRimBase * 0.22)),
              (path.isCircuit ? 380 : linearRimBase + 53) + effTheme.rimHeightOffset + path.noise.noise2D(nCoordA, nCoordB) * 24
            );
      const rightRimY = isMountain
        ? Math.max(
            (dw.rightHighY ?? dw.rightY) + (isHimalaya ? 62 : 48),
            (path.isCircuit ? 355 : linearRimBase + (isHimalaya ? 0 : -15)) +
              effTheme.rimHeightOffset +
              path.noise.fbm2D(
                path.isRingCanyon ? nCoordA + 19 : s * 0.0028,
                path.isRingCanyon ? nCoordB + 19 : 44.2,
                3
              ) *
                (isHimalaya ? 105 : 75)
          )
        : Math.max(
            (dw.rightHighY ?? dw.rightY) + Math.min(90, Math.max(52, linearRimBase * 0.22)),
            (path.isCircuit ? 375 : linearRimBase + 49) +
              effTheme.rimHeightOffset +
              path.noise.noise2D(path.isRingCanyon ? nCoordA + 19 : s * 0.0032, path.isRingCanyon ? nCoordB + 19 : 44.2) * 28
          );

      const dwPrev = sampleDualClamped(s - 3);
      const dwNext = sampleDualClamped(s + 3);
      const ltx = dwNext.leftPos.x - dwPrev.leftPos.x;
      const ltz = dwNext.leftPos.z - dwPrev.leftPos.z;
      const ltLen = Math.hypot(ltx, ltz) || 1;
      const leftTrailRightX = -ltz / ltLen;
      const leftTrailRightZ = ltx / ltLen;

      const rtx = dwNext.rightPos.x - dwPrev.rightPos.x;
      const rtz = dwNext.rightPos.z - dwPrev.rightPos.z;
      const rtLen = Math.hypot(rtx, rtz) || 1;
      const rightTrailRightX = -rtz / rtLen;
      const rightTrailRightZ = rtx / rtLen;

      const wL = dw.leftShelfWeight;
      const wR = dw.rightShelfWeight;
      const lAxisRawX = rRight.x * (1.0 - wL) + leftTrailRightX * wL;
      const lAxisRawZ = rRight.z * (1.0 - wL) + leftTrailRightZ * wL;
      const lAxisLen = Math.hypot(lAxisRawX, lAxisRawZ) || 1;
      const lRightX = lAxisRawX / lAxisLen;
      const lRightZ = lAxisRawZ / lAxisLen;

      const rAxisRawX = rRight.x * (1.0 - wR) + rightTrailRightX * wR;
      const rAxisRawZ = rRight.z * (1.0 - wR) + rightTrailRightZ * wR;
      const rAxisLen = Math.hypot(rAxisRawX, rAxisRawZ) || 1;
      const rAxisX = rAxisRawX / rAxisLen;
      const rAxisZ = rAxisRawZ / rAxisLen;

      const effLeftHW = dw.leftHalfWidth * wL;
      const effLeftFlare = dw.leftExtraOuterWidth * wL;
      const effLeftCliffFlare = (dw.leftExtraCliffWidth ?? 0) * wL;
      const leftPadIn = 1.15 * wL;
      const leftPadOut = 0.18 * wL;
      const leftInnerX = dw.leftPos.x - lRightX * (effLeftHW + effLeftCliffFlare + leftPadIn);
      const leftInnerZ = dw.leftPos.z - lRightZ * (effLeftHW + effLeftCliffFlare + leftPadIn);
      const leftOuterX = dw.leftPos.x + lRightX * (effLeftHW + effLeftFlare + leftPadOut);
      const leftOuterZ = dw.leftPos.z + lRightZ * (effLeftHW + effLeftFlare + leftPadOut);

      const effRightHW = dw.rightHalfWidth * wR;
      const effRightFlare = dw.rightExtraInnerWidth * wR;
      const effRightCliffFlare = (dw.rightExtraCliffWidth ?? 0) * wR;
      const rightPadIn = 0.18 * wR;
      const rightPadOut = 1.15 * wR;
      const rightInnerX = dw.rightPos.x - rAxisX * (effRightHW + effRightFlare + rightPadIn);
      const rightInnerZ = dw.rightPos.z - rAxisZ * (effRightHW + effRightFlare + rightPadIn);
      const rightOuterX = dw.rightPos.x + rAxisX * (effRightHW + effRightCliffFlare + rightPadOut);
      const rightOuterZ = dw.rightPos.z + rAxisZ * (effRightHW + effRightCliffFlare + rightPadOut);

      const riverLeftX = dw.riverCenter.x - rRight.x * dw.riverHalfWidth;
      const riverLeftZ = dw.riverCenter.z - rRight.z * dw.riverHalfWidth;
      const riverRightX = dw.riverCenter.x + rRight.x * dw.riverHalfWidth;
      const riverRightZ = dw.riverCenter.z + rRight.z * dw.riverHalfWidth;

      const leftOuterDistFromRiver =
        -(leftOuterX - dw.riverCenter.x) * rRight.x - (leftOuterZ - dw.riverCenter.z) * rRight.z;
      const rightInnerDistFromRiver =
        (rightInnerX - dw.riverCenter.x) * rRight.x + (rightInnerZ - dw.riverCenter.z) * rRight.z;
      const rawLeftBarW = 9.5 + Math.max(0, sNoise2D(0.012, 8.2)) * 11.0;
      const rawRightBarW = 10.0 + Math.max(0, sNoise2D(0.011, 29.5)) * 12.0;
      const leftBarWidth = Math.min(
        rawLeftBarW,
        Math.max(1.4, (leftOuterDistFromRiver - dw.riverHalfWidth) * 0.62)
      );
      const rightBarWidth = Math.min(
        rawRightBarW,
        Math.max(1.4, (rightInnerDistFromRiver - dw.riverHalfWidth) * 0.62)
      );
      const leftBarEdgeX = riverLeftX - rRight.x * leftBarWidth;
      const leftBarEdgeZ = riverLeftZ - rRight.z * leftBarWidth;
      const rightBarEdgeX = riverRightX + rRight.x * rightBarWidth;
      const rightBarEdgeZ = riverRightZ + rRight.z * rightBarWidth;

      const rowBridgeGuards: {
        posX: number;
        posZ: number;
        rightX: number;
        rightZ: number;
        deckY: number;
        deckHW: number;
        spanMask: number;
        protectParallelTrail: boolean;
      }[] = [];
      if (!path.isCircuit) {
        for (const br of path.bridges) {
          if (s >= br.sStart - 4 && s <= br.sEnd + 4) {
            const uBr = (s - br.sStart) / Math.max(1, br.sEnd - br.sStart);
            const spanMask = smoothstep(0.01, 0.08, uBr) * (1.0 - smoothstep(0.92, 0.99, uBr));
            if (spanMask > 0.005) {
              const bps = path.samplePath(Math.max(0, Math.min(path.totalLength, s)), br.branch);
              const protectParallelTrail =
                (br.role === 'optional_fork' && (uBr < 0.45 || uBr > 0.55)) ||
                (br.role === 'main_merge' && uBr > 0.55);
              rowBridgeGuards.push({
                posX: bps.trailPos.x,
                posZ: bps.trailPos.z,
                rightX: bps.right2D.x,
                rightZ: bps.right2D.z,
                deckY: bps.ledgeY,
                deckHW: br.deckHalfWidth,
                spanMask,
                protectParallelTrail,
              });
            }
          }
        }
      }

      const wLH = hasUpper ? (dw.leftHighShelfWeight ?? 0) : 0;
      const wRH = hasUpper ? (dw.rightHighShelfWeight ?? 0) : 0;
      const leftActiveUpperW = hasUpper ? wLH : wL;
      const rightActiveUpperW = hasUpper ? wRH : wR;

      const leftSideDrain = Math.max(0, sFbm2D(0.0036, 61.7, 3) + 0.06);
      const leftSideCut = (path.isRingCanyon ? 0.18 : 1.0) * Math.pow(leftSideDrain, 1.45) * (95.0 + (1.0 - leftActiveUpperW) * 125.0) * effTheme.sideCanyonScale;
      const leftTalusTop = Math.max(0.28, Math.min(0.58, 0.38 + leftSideDrain * 0.22));

      const rightSideDrain = Math.max(0, sFbm2D(0.0034, 17.3, 3) + 0.08);
      const rightSideCut = Math.pow(rightSideDrain, 1.45) * (105.0 + (1.0 - rightActiveUpperW) * 135.0) * effTheme.sideCanyonScale;
      const rightTalusTop = Math.max(0.28, Math.min(0.60, 0.40 + rightSideDrain * 0.24));

      const upperSpanScale = isMountain ? (isHimalaya ? 2.15 : 2.45) : 0.72 + 0.28 * effTheme.canyonWidthScale;
      const leftHighYVal = dw.leftHighY ?? dw.leftY + 80;
      const rightHighYVal = dw.rightHighY ?? dw.rightY + 80;
      const totalLeftWallH = Math.max(38, leftRimY - (hasUpper ? leftHighYVal : dw.leftY));
      const leftHeroTopH = hasUpper
        ? Math.min(28, Math.max(12, (leftHighYVal - dw.leftY) * 0.48))
        : Math.min(totalLeftWallH * 0.78, isMountain ? 34.0 : 38.0);
      const leftHighHeroTopH = Math.min(totalLeftWallH * 0.78, 38.0);
      // Natural 42..50 deg mountainside slope beside the road instead of a 72 deg sheer canyon cliff!
      const heroBaseRetreat = isAlpine
        ? 38.0
        : isHimalaya
          ? 30.0
          : 12.5 * (0.82 + 0.18 * effTheme.canyonWidthScale);
      const leftInnerDistFromRiver =
        -(leftInnerX - dw.riverCenter.x) * rRight.x - (leftInnerZ - dw.riverCenter.z) * rRight.z;
      const rawLeftUpperSpan =
        Math.max(
          isMountain ? 120 : 34,
          (totalLeftWallH - (hasUpper ? leftHighHeroTopH : leftHeroTopH)) * (isMountain ? 0.68 : 0.38) * upperSpanScale
        ) + leftSideCut;
      let leftUpperSpan = path.isRingCanyon
        ? Math.max(18, Math.min(rawLeftUpperSpan, Math.max(22, (dw.innerMaxDist ?? 260) - leftInnerDistFromRiver - heroBaseRetreat - 16)))
        : rawLeftUpperSpan + (rimLag ? rangeLerp(rimLag[0], s) : 0);

      const totalRightWallH = Math.max(38, rightRimY - (hasUpper ? rightHighYVal : dw.rightY));
      const rightHeroTopH = hasUpper
        ? Math.min(28, Math.max(12, (rightHighYVal - dw.rightY) * 0.48))
        : Math.min(totalRightWallH * 0.78, isMountain ? 34.0 : 38.0);
      const rightHighHeroTopH = Math.min(totalRightWallH * 0.78, 38.0);
      let rightUpperSpan =
        Math.max(
          isMountain ? 125 : 36,
          (totalRightWallH - (hasUpper ? rightHighHeroTopH : rightHeroTopH)) * (isMountain ? 0.70 : 0.40) * upperSpanScale
        ) + rightSideCut + (rimLag ? rangeLerp(rimLag[1], s) : 0);

      const angularButtress = (nVal: number) => {
        const q = Math.round(nVal * 3.5) / 3.5;
        return nVal * 0.42 + q * 0.58;
      };

      /**
       * Plan shape of a stepped wall (metres into the wall): blocky buttresses and alcoves that hold their line
       * from one cliff to the next, joint-bounded blocks on cliffs and gullies on soft slopes. Clefts, fins and
       * gullies come in clusters with plain faces between, and drift, end and start again with height: evenly spaced
       * and constant from rim to river they read as a pleated curtain.
       */
      const steppedRelief = (hn: number, soft: number, salt: number): number => {
        const f = stepped!.form;
        const prowN = sFbm2D(f.prowFreq, hn * 1.1 + salt, 3, salt * 1.7);
        const prow = (f.blocky === 1 ? angularButtress(prowN) : prowN + (angularButtress(prowN) - prowN) * f.blocky) * f.prow;
        const alcove = Math.max(0, sFbm2D(0.0085, hn * 0.9 + salt + 5.1, 3, salt * 2.3) + 0.08) * f.alcove;
        const jointN = sNoise2D(0.062, hn * 0.5 + salt + 9.4, salt * 3.1) * 2.5;
        const jointQ = Math.floor(jointN) + smoothstep(0.3, 0.7, jointN - Math.floor(jointN));
        const cluster = smoothstep(-0.35, 0.45, sNoise2D(0.0068, hn * 1.3 + salt + 12.6, salt * 7.7));
        // Gullies gather water: shallow near the rim, wide and deep near the foot
        const gully =
          Math.max(0, 1.0 - Math.abs(sNoise2D(f.gullyFreq, hn * 0.85 + salt, salt * 4.7)) * (1.7 + 1.6 * hn)) *
          f.gully * (1.35 - 0.8 * hn) * (0.35 + 0.95 * cluster);
        // Tall chimneys split the cliffs into towers: narrow and deep
        const chimneyN = Math.abs(sNoise2D(f.chimneyFreq, hn * 0.6 + salt + 3.3, salt * 5.9));
        const chimney = Math.pow(Math.max(0, 1.0 - chimneyN * 4.0), 1.5) * f.chimney * (0.15 + 1.25 * cluster);
        let relief = prow + alcove + (jointQ * f.joint + chimney) * (1.0 - soft) + gully * (soft + f.gullyHard * (1.0 - soft));
        if (f.fin > 0) {
          // Thin walls run up through the bands
          const finN = Math.abs(sNoise2D(0.03, hn * 0.5 + salt + 7.9, salt * 6.7));
          const side = Math.abs(sNoise2D(0.071, hn * 0.2 + salt + 2.2, salt * 8.3));
          relief += (smoothstep(0.05, 0.3, finN) - 0.55) * f.fin * (0.3 + 0.95 * cluster) + (smoothstep(0.0, 0.35, side) - 0.6) * f.fin * 0.3;
        }
        if (f.flute > 0) {
          relief += (sNoise2D(0.045, hn * 0.35 + salt + 4.6, salt * 7.1) + 0.45 * sNoise2D(0.1, hn * 0.5 + salt + 8.8, salt * 9.7)) * f.flute * (1.0 - soft * 0.6);
        }
        return relief;
      };

      const plateauSteps: number[] = isMountain
        ? Array.from({ length: outerRidgeCols }, (_, idx) => {
            const k = outerRidgeCols - idx; // outerRidgeCols (farthest) .. 1 (closest to rim)
            const t = k / outerRidgeCols;
            const maxSpan = isHimalaya ? (mobileLite ? 1060 : 1180) : mobileLite ? 780 : 860;
            return maxSpan * (0.28 * t + 0.72 * t * t);
          })
        : [340, 145, 22];

      // Smoothly unwind outer corridor extrusions toward global +-X beyond baseRetreat so inner-bend rays
      // can NEVER cross or fold back on themselves (kills caustic mountain fins & stretched sawtooth pleats!).
      const projectOutwardXZ = (
        anchorX: number,
        anchorZ: number,
        sideSign: -1 | 1,
        dist: number,
        baseRetreat: number
      ): [number, number] => {
        if (path.isRingCanyon) {
          return [anchorX + sideSign * rRight.x * dist, anchorZ + sideSign * rRight.z * dist];
        }
        const nearD = Math.min(dist, baseRetreat);
        const extra = Math.max(0, dist - baseRetreat);
        if (extra <= 0.001) {
          return [anchorX + sideSign * rRight.x * nearD, anchorZ + sideSign * rRight.z * nearD];
        }
        const zDecay = 120.0;
        const intDecay = zDecay * (1.0 - Math.exp(-extra / zDecay));
        const offX = rRight.x * nearD + extra - (1.0 - rRight.x) * intDecay;
        const offZ = rRight.z * (nearD + intDecay);
        return [anchorX + sideSign * offX, anchorZ + sideSign * offZ];
      };

      /**
       * Mountain rock relief, keyed on where the rock stands: keyed on `s` it tears into vertical stripes wherever the
       * rows slide past each other.
       */
      const rockFbm = (f: number, x: number, y: number, z: number, octaves: number, salt: number): number =>
        path.noise.fbm2D((x + y * 0.55) * f + salt, (z - y * 0.65) * f - salt * 1.7, octaves);

      /** Height fraction on a mountain's upper slope, bent into cliff bands and ledges that wander along the wall. */
      const mountainBandU = (u: number, wallH: number, salt: number): number => {
        const bands = Math.max(2, Math.min(6, wallH / 40));
        const wander = sNoise2D(0.008, salt) * 0.9 + sNoise2D(0.034, salt + 6.2) * 0.2;
        const w = 0.62 * smoothstep(0.03, 0.18, u) * (1.0 - smoothstep(0.82, 1.0, u));
        return Math.max(0, Math.min(1, u + (ledgeStair(u, bands, wander) - u) * w));
      };

      /**
       * World x of a range vertex. Rows run out along x, so where the canyon swings sideways neighbouring rows would
       * slide past each other and shred the ridges; the range settles onto the canyon's smoothed line instead.
       */
      const rangeX = (rowX: number, side: -1 | 1, step: number): number => {
        if (!rangeAxis) return rowX;
        const axis = rangeLerp(rangeAxis, s);
        const span = plateauSteps[0];
        const t = step / span;
        const rimX = rowX - side * step;
        const outer = Math.max(span * 0.6, side * (axis - rimX) + 430 + span);
        return rimX + side * step * (1 + (outer / span - 1) * Math.min(1, 0.35 + t));
      };

      /** Main massifs and their arms (m above the range's foot), before erosion. */
      const massifY = (wx: number, wz: number): number => {
        const warpScale = isHimalaya ? 0.00052 : 0.00065;
        const warpAmp = isHimalaya ? 210.0 : 175.0;
        const wxW = wx + path.noise.fbm2D(wx * warpScale + 4.1, wz * warpScale - 2.3, 2) * warpAmp;
        const wzW = wz + path.noise.fbm2D(wx * warpScale - 7.8, wz * warpScale + 5.9, 2) * warpAmp;
        if (isHimalaya) {
          const m1 = Math.pow(crest(path.noise.noise2D(wxW * 0.00062 + 1.3, wzW * 0.00062 - 2.7), 0.045), 1.2);
          const m2 = Math.pow(crest(path.noise.noise2D(wxW * 0.00142 - 4.1, wzW * 0.00142 + 6.2), 0.07), 1.2) * (0.28 + 0.72 * m1);
          const env = 0.42 + 0.58 * smoothstep(-0.45, 0.55, path.noise.fbm2D(wx * 0.00072 + 6.4, wz * 0.00072 - 8.1, 2));
          return (m1 * 470.0 + m2 * 205.0) * env;
        }
        const m1 = Math.pow(crest(path.noise.noise2D(wxW * 0.0008 + 5.7, wzW * 0.0008 + 3.1), 0.045), 1.2);
        const m2 = Math.pow(crest(path.noise.noise2D(wxW * 0.0018 - 2.4, wzW * 0.0018 + 8.3), 0.07), 1.2) * (0.3 + 0.7 * m1);
        const env = 0.44 + 0.56 * smoothstep(-0.45, 0.55, path.noise.fbm2D(wx * 0.0009 - 3.3, wz * 0.0009 + 7.2, 2));
        return (m1 * 315.0 + m2 * 140.0) * env;
      };

      const evalMountainRidgeY = (wx: number, wz: number, rimY: number, outFrac: number, sideSign: -1 | 1): number => {
        // outFrac in (0..1]: 0 at the mountain's shoulder, 1 at the far edge. Sharp-crested massifs, then branching
        // spurs and gullies cut down their flanks (MountainShape.ts).
        const riseEnv = smoothstep(0.0, 0.18, outFrac);
        const worldBaseY = (path.isCircuit ? (isHimalaya ? 360 : 355) : path.startElevation + (isHimalaya ? 0 : -20)) + effTheme.rimHeightOffset;
        const baseY = rimY + (worldBaseY - rimY) * smoothstep(0.0, 0.42, outFrac);
        const broadSlope = isHimalaya ? Math.pow(outFrac, 0.88) * 185.0 : Math.pow(outFrac, 0.92) * 110.0;
        const env = 0.23 + 0.77 * smoothstep(0.0, 0.85, outFrac);
        const m = massifY(wx, wz);
        const e = 9.0;
        const gx = ((massifY(wx + e, wz) - m) / e) * env + rRight.x * sideSign * 0.22;
        const gz = ((massifY(wx, wz + e) - m) / e) * env + rRight.z * sideSign * 0.22;
        const carved = erode(wx, wz, gx, gz, isHimalaya ? 330 : 250, mobileLite ? 2 : 3);
        return baseY + (broadSlope + m * env + carved) * riseEnv;
      };
      /** Stepped upper wall at height fraction u: fills `upShape`, returns the metres into the wall past its base. */
      const evalSteppedUpper = (
        prof: SteppedWallProfile,
        u: number,
        wy: number,
        baseY: number,
        wallH: number,
        span: number,
        anchorX: number,
        anchorZ: number,
        sideSign: -1 | 1,
        band: number,
        baseRetreat: number,
        salt: number
      ): number => {
        const env = (path.isRingCanyon ? 0.35 : 1.0) * smoothstep(0.0, 0.2, u) * (1.0 - smoothstep(0.85, 1.0, u) * 0.4);
        // The dip depends on where the wall stands, which depends on the dip: two passes settle it
        let run = u * span;
        let spurs = 0;
        for (let pass = 0; pass < 2; pass++) {
          const [x, z] = projectOutwardXZ(anchorX, anchorZ, sideSign, band + baseRetreat + run + spurs, baseRetreat);
          const dip = computeStrataDipOffset(x, z);
          const h0 = baseY + dip;
          run = steppedRun(prof, wy + dip, h0, h0 + wallH, span);
          spurs = steppedRelief(u, prof.softAt(wy + dip), salt) * env;
          if (prof.form.dome > 0) {
            // The wall below stands forward by the dome's depth and curves back to the rim over the top fifth
            const t = Math.max(0, (u - 0.8) / 0.2);
            spurs -= prof.form.dome * env * Math.sqrt(Math.max(0, 1 - t * t)) * smoothstep(0.1, 0.45, u);
          }
          upShape.approxX = x;
          upShape.approxZ = z;
          upShape.dip = dip;
        }
        upShape.wy = wy;
        upShape.run = run;
        upShape.spurs = spurs;
        return run + spurs;
      };
      let col = 0;

      const writeVert = (
        wx: number,
        wy: number,
        wz: number,
        tLat: number,
        tMask: number,
        talus: number,
        rut = 0,
        surface = 0
      ) => {
        if (!path.isCircuit && rowBridgeGuards.length > 0) {
          for (let g = 0; g < rowBridgeGuards.length; g++) {
            const bg = rowBridgeGuards[g];
            if (bg.protectParallelTrail && tMask >= 0.25) continue;
            const dx = wx - bg.posX;
            const dz = wz - bg.posZ;
            const lat = dx * bg.rightX + dz * bg.rightZ;
            const absLat = Math.abs(lat);
            const clearHW = bg.deckHW + 3.2 * bg.spanMask;
            if (absLat < clearHW && wy > bg.deckY - 1.8) {
              if (tMask < 0.25 && wy > bg.deckY + 1.1) {
                const pushSign = lat >= 0 ? 1 : -1;
                const pushAmt = (clearHW - absLat) * bg.spanMask;
                wx += bg.rightX * pushSign * pushAmt;
                wz += bg.rightZ * pushSign * pushAmt;
              } else if (absLat < bg.deckHW + 1.4) {
                const maxUnderY = bg.deckY - 0.35 - bg.spanMask * 2.6;
                if (wy > maxUnderY) wy = maxUnderY;
              }
            }
          }
        } else if (path.isCircuit && openGrid.size > 0) {
          // Exact 3D spatial corridor clearance for bridges, abutments, hairpins & jump crossings:
          // smoothly depresses protruding cliff/drop rock vertically below the deck (zero horizontal tears!)
          const list = openGrid.get(`${Math.floor(wx / CORR_CELL)},${Math.floor(wz / CORR_CELL)}`);
          if (list) {
            for (let g = 0; g < list.length; g++) {
              const sl = list[g];
              // Protect active road shelves on other tiers OR flush with the deck; clear shelf overshoots >0.65m above!
              if (tMask >= 0.55 && (Math.abs(wy - sl.deckY) > 10.0 || wy <= sl.deckY + 0.65)) continue;
              const rx = wx - sl.posX;
              const rz = wz - sl.posZ;
              const along = Math.abs(rx * sl.tangX + rz * sl.tangZ);
              if (along > sl.halfLen + 0.6) continue;
              const lat = Math.abs(rx * sl.rightX + rz * sl.rightZ);
              const featherOut = sl.clearHW + 6.5;
              if (lat >= featherOut) continue;
              const targetY = sl.deckY - sl.depressDepth;
              if (wy <= targetY) continue;
              const fLat = 1.0 - smoothstep(sl.clearHW, featherOut, lat);
              const fAlong = 1.0 - smoothstep(sl.halfLen, sl.halfLen + 0.6, along);
              const f = fLat * fAlong;
              if (f > 0.001) {
                const clampedY = wy + (targetY - wy) * f;
                if (clampedY < wy) wy = clampedY;
              }
            }
          }
        }

        const idx = r * totalCols + col;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;
        trailInfos[idx * 4] = tLat;
        trailInfos[idx * 4 + 1] = tMask;
        trailInfos[idx * 4 + 2] = rut;
        trailInfos[idx * 4 + 3] = 1 + surface;
        geoMetas[idx * 3] = talus;
        uvs[idx * 2] = col / (totalCols - 1);
        uvs[idx * 2 + 1] = s * 0.02;
        col++;
      };

      const inactiveL = 1.0 - wL;
      const inactiveR = 1.0 - wR;
      const approxDropSpanL = Math.hypot(leftBarEdgeX - leftOuterX, leftBarEdgeZ - leftOuterZ);
      const approxDropHL = Math.max(40, dw.leftY - dw.riverY);
      const approxDropSpanR = Math.hypot(rightInnerX - rightBarEdgeX, rightInnerZ - rightBarEdgeZ);
      const approxDropHR = Math.max(40, dw.rightY - dw.riverY);

      const localDropSlopeL = Math.max(0.06, Math.min(0.28, (approxDropSpanL / approxDropHL) * 0.52));
      const localDropSlopeR = Math.max(0.06, Math.min(0.28, (approxDropSpanR / approxDropHR) * 0.52));
      const bandHalfYL = 4.0 * inactiveL;
      const bandHalfXL = bandHalfYL * localDropSlopeL;
      const bandHalfYR = 4.0 * inactiveR;
      const bandHalfXR = bandHalfYR * localDropSlopeR;

      // On sloped mountain biomes (Alpine / Himalaya), locally steepen the cliff escarpment behind
      // linear cliff-bore shortcuts so the tunnel stays deeply embedded inside solid mountain rock.
      let tunnelSteepL = 0;
      let tunnelSteepR = 0;
      if (isMountain && !path.isCircuit) {
        for (const fz of path.forkZones) {
          if (fz.kind !== 'tunnel_shortcut' || !fz.tunnelZone) continue;
          const tz = fz.tunnelZone;
          const tw =
            smoothstep(tz.sStart - 22, tz.sStart - 4, s) *
            (1.0 - smoothstep(tz.sEnd + 4, tz.sEnd + 22, s));
          if (tw > 0) {
            if ((fz.fromSide ?? -1) === -1) tunnelSteepL = Math.max(tunnelSteepL, tw);
            else tunnelSteepR = Math.max(tunnelSteepR, tw);
          }
        }
      }
      const heroBaseRetreatL = heroBaseRetreat + (11.5 - heroBaseRetreat) * tunnelSteepL;
      const heroBaseRetreatR = heroBaseRetreat + (11.5 - heroBaseRetreat) * tunnelSteepR;

      const heroRetreatScaleL = hasUpper ? Math.min(1.0, leftHeroTopH / 34.0) : 1.0;
      const heroRetreatScaleR = hasUpper ? Math.min(1.0, rightHeroTopH / 34.0) : 1.0;
      const effHeroRetreatL =
        heroBaseRetreatL * heroRetreatScaleL * (0.42 + 0.58 * wL) + localDropSlopeL * leftHeroTopH * 0.58 * inactiveL;
      const effHeroRetreatR =
        heroBaseRetreatR * heroRetreatScaleR * (0.42 + 0.58 * wR) + localDropSlopeR * rightHeroTopH * 0.58 * inactiveR;
      const inactiveLH = 1.0 - wLH;
      const inactiveRH = 1.0 - wRH;
      const effHighHeroRetreatL = heroBaseRetreat * (0.42 + 0.58 * wLH) + 0.14 * leftHighHeroTopH * 0.58 * inactiveLH;
      const effHighHeroRetreatR = heroBaseRetreat * (0.42 + 0.58 * wRH) + 0.14 * rightHighHeroTopH * 0.58 * inactiveRH;

      /**
       * Talus apron on an upper-wall vertex: fills `apronOut` and returns the weight to apply it with (0 on
       * mountain walls). No apron reaches into the join with the hero cliff (`UPPER_APRON_FLOOR`): the taper ends
       * there, so the join is not undercut and the join slab stays out of the profile the apron reads. Cones swell
       * under chutes (a per-column noise along the wall).
       */
      /** 0..1 cone swell of a talus apron along the wall: cones some 20-25 units of s wide, a few per 100. */
      // Depends on the row's s and the salt only, and a wall asks for one salt column after column: keep the last.
      let gullySalt = NaN;
      let gullyLast = 0;
      const apronGully = (salt: number): number => {
        if (salt !== gullySalt) {
          gullySalt = salt;
          gullyLast = smoothstep(0.2, 0.85, 1.0 - Math.abs(sNoise2D(APRON_GULLY_FREQ, 2.3, salt)) * 2.0);
        }
        return gullyLast;
      };
      const upperApron = (
        wy: number,
        dip: number,
        baseY: number,
        wallH: number,
        shapeX: number,
        gullySalt: number,
        shape: (u: number) => number
      ): number => {
        apronOut.fill = 0;
        apronOut.mask = 0;
        if (isMountain || talusContacts.length === 0) return 0;
        if (wy - baseY < UPPER_APRON_FLOOR) return 0;
        apronCtx.baseY = baseY;
        apronCtx.h = wallH;
        apronCtx.dip = dip;
        apronCtx.shape = shape;
        // Chutes run down the whole wall: the swell must not change with height inside a column, or the apron
        // would step against itself (gully, cover and cap stay per column). Its noise is slow along s: a cone
        // must span many rows, or neighbouring rows alternate between swollen and bare and the contact reads
        // as a comb of pale teeth.
        const gully = apronGully(gullySalt);
        talusApronFill(
          talusContacts,
          wy + apronCtx.dip,
          shapeX,
          gully,
          apronPosAt,
          apronOut,
          baseY + UPPER_APRON_FLOOR + apronCtx.dip
        );
        return 1;
      };

      const evalLowerGorgeDisplacement = (
        hNorm: number,
        wy: number,
        approxX: number,
        approxZ: number,
        dropSpan: number,
        dropH: number,
        talusTop: number,
        activeWeight: number,
        seedOff: number,
        withApron = true
      ): { horizFrac: number; reliefTowardWall: number; benchTalus: number } => {
        // One dip offset for every strata height read at this column (the apron's included)
        const dip = computeStrataDipOffset(approxX, approxZ);
        const st = strataCoordFromDip(wy, dip, path.strataMaxY);
        let horizFrac: number;
        // Mountain gorge walls break into cliff bands and sloping ledges that wander up and down along the wall
        let hLedge = hNorm;
        if (isMountain) {
          const bands = Math.max(2, Math.min(7, dropH / 42));
          const wander = sNoise2D(0.0075, seedOff + 3.7, seedOff * 2.9) * 0.9 + sNoise2D(0.031, seedOff + 8.1, seedOff * 4.3) * 0.22;
          const stair = ledgeStair(hNorm, bands, wander);
          hLedge += (stair - hNorm) * 0.78 * smoothstep(0.0, 0.16, hNorm) * (1.0 - smoothstep(0.84, 1.0, hNorm));
          hLedge = Math.max(0, Math.min(1, hLedge));
        }
        if (isAlpine) {
          // Continuous sweeping U-shaped Alpine mountainside from meadow valley floor up into grassy slopes (no sharp top crease!)
          const uTrough = Math.pow(hLedge, 1.08) * 0.80 + smoothstep(0.0, 0.90, hLedge) * 0.20;
          const glacialWave = sNoise2D(0.012, hNorm * 2.1, seedOff) * 0.045;
          horizFrac = Math.max(0, Math.min(1, uTrough + glacialWave));
        } else if (isHimalaya) {
          // Seamless sweeping glaciated Himalayan valley flank with broad moraine/snow slopes rising smoothly into upper ridges
          const vWall = Math.pow(hLedge, 1.10) * 0.82 + smoothstep(0.0, 0.88, hLedge) * 0.18;
          const moraineSpur = sFbm2D(0.009, hNorm * 1.8 + 4.1, 2, seedOff) * 0.055;
          horizFrac = Math.max(0, Math.min(1, vWall + moraineSpur));
        } else {
          const stBot = strataCoordFromDip(dw.riverY + 0.5, dip, path.strataMaxY);
          const stTop = strataCoordFromDip(dw.riverY + 0.5 + dropH, dip, path.strataMaxY);
          const rBot = strataCol.sampleFormationRetreat(stBot);
          const rTop = strataCol.sampleFormationRetreat(stTop);
          const rCur = strataCol.sampleFormationRetreat(st);
          const lithoFrac = Math.max(0, Math.min(1, (rCur - rBot) / Math.max(0.06, rTop - rBot)));

          const baseProf = strataCol.canyonCliffAndTalusProfile(
            hNorm,
            sNoise2D(0.017, hNorm * 3.0, seedOff),
            talusTop,
            st
          );
          horizFrac = baseProf * 0.42 + lithoFrac * 0.58;
        }

        let softHere = 0;
        if (stepped) {
          // Debris toe at the river, then cliffs and benches; the profile must end on the trail lip
          const h0 = dw.riverY + 0.35 + dip;
          softHere = stepped.softAt(wy + dip);
          const run = steppedRun(stepped, wy + dip, h0, h0 + dropH, dropSpan * 0.86, true);
          horizFrac = Math.min(1, run / Math.max(1e-3, dropSpan) + 0.14 * smoothstep(-0.12, 0.12, hNorm) * 2 - 0.14);
        }

        const botEnv = smoothstep(0.0, 0.13, hNorm);
        const topStart = 0.66 + activeWeight * 0.12;
        const topCut = 1.0 - smoothstep(topStart, 0.975, hNorm);
        const depthScale = Math.min(1.0, Math.max(0.18, dropH / 220.0));
        const env = botEnv * topCut * depthScale;

        const macroAlcoveRaw = isMountain ? rockFbm(0.0085, approxX, wy, approxZ, 3, seedOff + 1.3) : sFbm2D(0.0085, hNorm * 1.35 + seedOff, 3, seedOff * 1.7);
        const alcoveCarve = Math.max(0, macroAlcoveRaw + 0.12) * (isMountain ? 20.0 : 26.0);
        const spurRaw = isMountain ? rockFbm(0.017, approxX, wy, approxZ, 3, seedOff + 4.3) : sFbm2DTiered(0.018, hNorm * 2.1 + 2.7, 2, st * 7.5, 4.3, seedOff);
        const angularProw = isMountain ? spurRaw : angularButtress(spurRaw);

        const vGully1 = 1.0 - Math.abs((isMountain ? rockFbm(0.03, approxX, wy * 0.4, approxZ, 1, seedOff + 9.1) : sNoise2D(0.042, hNorm * 0.55 + 1.4, seedOff * 3.1))) * 2.0;
        const vGully2 = 1.0 - Math.abs((isMountain ? rockFbm(0.06, approxX, wy * 0.5, approxZ, 1, seedOff + 14.7) : sNoise2D(0.095, hNorm * 0.85 + 6.2, seedOff * 5.7))) * 2.0;
        const chimneyNotch = Math.max(0, vGully1) * (isMountain ? 12.0 : 11.5) + Math.max(0, vGully2) * (isMountain ? 4.0 : 5.2);
        // Crags some 25 m across that change with height, so mountain walls do not smear into vertical pleats
        const crag = isMountain ? rockFbm(0.034, approxX, wy, approxZ, 3, seedOff + 21.9) * 13.0 : 0;

        const cragRib = ((isMountain ? 1.0 - 2.0 * Math.abs(rockFbm(0.02, approxX, wy, approxZ, 2, seedOff + 27.3)) - 0.1 : sRidge2D(0.036, st * 5.5 + 2.1, seedOff)) - 0.48) * (isHimalaya ? 21.0 : 14.0);
        const tontoShelf =
          isMountain || !softBench
            ? 0.0
            : smoothstep(softBench.t0 - 0.01, softBench.t0 + 0.05, st) *
              (1.0 - smoothstep(softBench.t1 - 0.01, softBench.t1 + 0.05, st)) *
              9.5 *
              softBench.strength;

        const rawTowardWall = stepped
          ? steppedRelief(hNorm, softHere, seedOff)
          : alcoveCarve + chimneyNotch - angularProw * 16.5 - cragRib - crag - tontoShelf * 0.45;
        // Under the trail's lip a recess would undercut it, but a mountain wall may still bulge out there: otherwise
        // the top fifth of the wall, some 90 m, is a flat sheet
        const lipBulge = isMountain && !path.isCircuit ? (1.0 - topCut) * (1.0 - smoothstep(0.93, 0.99, hNorm)) : 0;
        const maxOutwardJut = Math.min(18.0, dropSpan * horizFrac * 0.62);
        let reliefTowardWall = Math.max(-maxOutwardJut, Math.min(36.0, rawTowardWall * env - lipBulge * depthScale * Math.max(0, 7.0 - rawTowardWall * 0.6)));
        // Talus apron: debris fill in front of the wall below hard-over-soft contacts, swelling into cones under
        // the chimney notches. The apron reads this same profile (`withApron` false) at its contact and foot.
        // It is kept 15 m clear of the trail lip (fading out upward only steepens the wall) and stops at a floor
        // above the river bar instead of fading in there, which would undercut the wall.
        let apronMask = 0;
        if (withApron && !isMountain && talusContacts.length > 0) {
          const apronFade = 1.0 - smoothstep(dropH - 30.0, dropH - 15.0, hNorm * dropH);
          if (apronFade > 0.001) {
            lgCtx.approxX = approxX;
            lgCtx.approxZ = approxZ;
            lgCtx.dropSpan = dropSpan;
            lgCtx.dropH = dropH;
            lgCtx.talusTop = talusTop;
            lgCtx.activeWeight = activeWeight;
            lgCtx.seedOff = seedOff;
            apronCtx.baseY = dw.riverY + 0.35;
            apronCtx.h = Math.max(1, dropH);
            apronCtx.dip = dip;
            apronCtx.shape = lowerShape;
            // Per column, so the swell does not change with height; slow along s like the upper walls' cones
            // (the chimney notches are only a few rows wide, too narrow for a debris cone)
            const gully = apronGully(seedOff * 3.1 + 40.0);
            talusApronFill(
              talusContacts,
              wy + apronCtx.dip,
              horizFrac * dropSpan + reliefTowardWall,
              gully,
              apronPosAt,
              apronOut,
              apronCtx.baseY + 0.13 * dropH + apronCtx.dip
            );
            reliefTowardWall = Math.max(-maxOutwardJut, reliefTowardWall - apronOut.fill * apronFade);
            apronMask = apronOut.mask * apronFade;
          }
        }

        const baseTalus = (1.0 - smoothstep(talusTop - 0.08, talusTop + 0.08, hNorm)) * (dropH > 85 ? 0.88 : 0.42) * (stepped ? 0.35 : 1);
        const shaleBench =
          isMountain || !softBench
            ? 0.0
            : smoothstep(softBench.t0 - 0.01, softBench.t0 + 0.04, st) *
              (1.0 - smoothstep(softBench.t1 - 0.02, softBench.t1 + 0.03, st)) *
              0.72 *
              softBench.strength;
        const benchTalus = Math.max(baseTalus, shaleBench, apronMask);

        return { horizFrac, reliefTowardWall, benchTalus };
      };
      /**
       * Lower-gorge column of a stepped wall, solved from the lip down so it never overhangs. Vertex k sits at
       * `levelU[k - 1]` (k = 0 the foot): relief into `steppedDist`, talus mask into `steppedTalus`, base run into
       * `steppedY` (all indexed by k).
       */
      const solveSteppedGorge = (
        x0: number, z0: number, x1: number, z1: number,
        dropSpan: number, dropH: number, talusTop: number, activeWeight: number, seedOff: number
      ): void => {
        let backLimit = dropSpan;
        for (let k = wallLevelCount; k >= 0; k--) {
          const hn = k === 0 ? 0 : levelU[k - 1];
          const lg = evalLowerGorgeDisplacement(
            hn, dw.riverY + 0.35 + hn * dropH, x0 + (x1 - x0) * hn, z0 + (z1 - z0) * hn,
            dropSpan, dropH, talusTop, activeWeight, seedOff
          );
          const run = lg.horizFrac * dropSpan;
          backLimit = Math.min(backLimit, run + lg.reliefTowardWall);
          steppedDist[k] = backLimit - run;
          steppedY[k] = lg.horizFrac;
          steppedTalus[k] = lg.benchTalus;
        }
      };
      const steppedGorgeOut = { horizFrac: 0, reliefTowardWall: 0, benchTalus: 0 };
      const steppedGorgeAt = (k: number): typeof steppedGorgeOut => {
        steppedGorgeOut.horizFrac = steppedY[k];
        steppedGorgeOut.reliefTowardWall = steppedDist[k];
        steppedGorgeOut.benchTalus = steppedTalus[k];
        return steppedGorgeOut;
      };
      // The lower-gorge column being filled (set by `evalLowerGorgeDisplacement` before it calls the apron).
      const lgCtx = { approxX: 0, approxZ: 0, dropSpan: 1, dropH: 1, talusTop: 0, activeWeight: 0, seedOff: 0 };
      const lowerShape = (hn: number): number => {
        const lg = evalLowerGorgeDisplacement(
          hn,
          dw.riverY + 0.35 + hn * lgCtx.dropH,
          lgCtx.approxX,
          lgCtx.approxZ,
          lgCtx.dropSpan,
          lgCtx.dropH,
          lgCtx.talusTop,
          lgCtx.activeWeight,
          lgCtx.seedOff,
          false
        );
        return lg.horizFrac * lgCtx.dropSpan + lg.reliefTowardWall;
      };

      // Upper-tier (Tier 1) geometry anchors when multi-level walls are active
      const leftHighHW = dw.leftHighHalfWidth ?? 4.8;
      const effLeftHighHW = leftHighHW * wLH;
      const leftHighPadIn = 1.15 * wLH;
      const leftHighPadOut = 0.18 * wLH;
      const leftHighPosX = dw.leftHighPos?.x ?? leftInnerX - rRight.x * 42;
      const leftHighPosZ = dw.leftHighPos?.z ?? leftInnerZ - rRight.z * 42;
      const leftHighInnerX = leftHighPosX - rRight.x * (effLeftHighHW + leftHighPadIn);
      const leftHighInnerZ = leftHighPosZ - rRight.z * (effLeftHighHW + leftHighPadIn);
      const leftHighOuterX = leftHighPosX + rRight.x * (effLeftHighHW + leftHighPadOut);
      const leftHighOuterZ = leftHighPosZ + rRight.z * (effLeftHighHW + leftHighPadOut);

      const leftAnchorX = hasUpper ? leftHighInnerX : leftInnerX;
      const leftAnchorZ = hasUpper ? leftHighInnerZ : leftInnerZ;
      const leftBaseRetreat = hasUpper ? effHighHeroRetreatL : bandHalfXL + effHeroRetreatL;
      const leftUpperBaseY = hasUpper ? leftHighYVal + leftHighHeroTopH : dw.leftY + leftHeroTopH;
      const leftUpperH = Math.max(24, leftRimY - leftUpperBaseY);
      if (stepped && !path.isRingCanyon) {
        const h0 = leftUpperBaseY + computeStrataDipOffset(leftAnchorX, leftAnchorZ);
        leftUpperSpan = Math.max(leftUpperSpan, naturalRun(stepped, h0, h0 + leftUpperH));
      }

      if (path.isRingCanyon && path.mesaCenter) {
        // Watertight central massif: flat-topped Cathedral Mesa for canyons, sculpted pyramidal Alpine/Himalayan peak for mountain biomes!
        const edgeDist = leftBaseRetreat + leftUpperSpan;
        const edgeX = leftAnchorX - rRight.x * edgeDist;
        const edgeZ = leftAnchorZ - rRight.z * edgeDist;
        for (let i = 0; i < leftPlateauCols; i++) {
          const cf = leftPlateauCols > 1 ? (i / (leftPlateauCols - 1)) * 0.94 : 0.0;
          const wx = path.mesaCenter.x + (edgeX - path.mesaCenter.x) * cf;
          const wz = path.mesaCenter.z + (edgeZ - path.mesaCenter.z) * cf;
          if (isMountain) {
            const peakBoost = isHimalaya ? 225.0 : 145.0;
            const arete = 0.84 + 0.18 * Math.pow(Math.abs(Math.cos(ringAngle * 2.0 + 0.4)), 1.25);
            // Spurs and gullies run down from the summit; nothing at the summit itself or on the rim
            const pull = 1 / Math.max(1, Math.hypot(edgeX - path.mesaCenter.x, edgeZ - path.mesaCenter.z));
            const carved =
              erode(wx, wz, (path.mesaCenter.x - edgeX) * pull * 0.8, (path.mesaCenter.z - edgeZ) * pull * 0.8, 120, mobileLite ? 2 : 3) *
              smoothstep(0.0, 0.2, cf) * (1.0 - smoothstep(0.7, 0.94, cf));
            const cone = Math.pow(1.0 - cf, 1.05) * peakBoost * (cf < 0.02 ? 1.0 : arete) + carved;
            const crag = cf < 0.02 ? 0 : path.noise.fbm2D(wx * 0.007, wz * 0.007, 3) * 16.0 * (1 - cf);
            const wy = path.mesaCapY + (leftRimY - path.mesaCapY) * cf + cone + crag;
            writeVert(wx, wy, wz, -1.2, 0.0, 0.0);
          } else {
            const relief = path.noise.fbm2D(wx * 0.012, wz * 0.012, 2) * 5.0 * (1 - cf * 0.4);
            const wy = path.mesaCapY + (leftRimY - path.mesaCapY) * cf + relief;
            writeVert(wx, wy, wz, -1.2, 0.0, 0.0);
          }
        }
      } else {
        const leftRimDist = (hasUpper ? 0 : bandHalfXL) + leftBaseRetreat + leftUpperSpan;
        for (let i = 0; i < leftPlateauCols; i++) {
          const distOut = leftRimDist + plateauSteps[i];
          const [rowX, wz] = projectOutwardXZ(leftAnchorX, leftAnchorZ, -1, distOut, leftBaseRetreat);
          const wx = rangeX(rowX, -1, plateauSteps[i]);
          const outFrac = (leftPlateauCols - i) / leftPlateauCols;
          let wy: number;
          if (isMountain) {
            wy = evalMountainRidgeY(wx, wz, leftRimY, outFrac, -1);
          } else {
            const relief = path.noise.fbm2D(wx * 0.0055, wz * 0.0055, 3) * 16.0;
            wy = leftRimY + relief * (1.0 - i / leftPlateauCols);
          }
          writeVert(wx, wy, wz, -1.2, 0.0, 0.0);
        }
      }

      // Left upper-wall profile at height fraction u (also read by the talus apron through `upperPosAt`).
      const upperTalusTopL = (hasUpper ? 1 - wLH : inactiveL) * leftTalusTop * 0.55;
      const leftUpperShape = (u: number): number => {
        const wy = leftUpperBaseY + u * leftUpperH;
        if (stepped) {
          return evalSteppedUpper(
            stepped,
            u,
            wy,
            leftUpperBaseY,
            leftUpperH,
            leftUpperSpan,
            leftAnchorX,
            leftAnchorZ,
            -1,
            hasUpper ? 0 : bandHalfXL,
            leftBaseRetreat,
            2.9
          );
        }
        const [approxX, approxZ] = projectOutwardXZ(
          leftAnchorX,
          leftAnchorZ,
          -1,
          (hasUpper ? 0 : bandHalfXL) + leftBaseRetreat + u * leftUpperSpan,
          leftBaseRetreat
        );
        const dip = computeStrataDipOffset(approxX, approxZ);
        const st = strataCoordFromDip(wy, dip, path.strataMaxY);
        const mtnRimTaper = 1.0 - smoothstep(0.76, 1.0, u);
        const bandU = isMountain ? mountainBandU(u, leftUpperH, 5.1) : u;
        const tierProgress = isMountain
          ? Math.max(
              0,
              Math.min(
                1,
                Math.pow(bandU, isHimalaya ? 1.06 : 0.92) +
                  sNoise2D(0.014, u * 2.8) * (isHimalaya ? 0.075 : 0.065) * mtnRimTaper
              )
            )
          : strataCol.canyonCliffAndTalusProfile(
              u,
              sNoise2D(0.015, u * 3.2),
              upperTalusTopL,
              st
            );
        const rawSpur = isMountain ? rockFbm(0.012, approxX, wy, approxZ, 3, 5.1) : sFbm2DTiered(0.014, u * 2.6 + 3.1, 2, st * 6.0, 9.7, 0);
        const cragRib = ((isMountain ? 0.9 - 2.0 * Math.abs(rockFbm(0.021, approxX, wy, approxZ, 2, 5.1 + 8.8)) : sRidge2D(0.042, st * 4.0 + 1.7)) - 0.45) * (isHimalaya ? 19.0 : isAlpine ? 14.0 : 9.5);
        const spurScale = path.isRingCanyon ? 0.35 : 1.0;
        const spurs =
          ((isMountain ? rawSpur * 26.0 : angularButtress(rawSpur) * 24.0) + cragRib + (isMountain ? rockFbm(0.036, approxX, wy, approxZ, 2, 5.1 + 3.9) * 7.0 : 0)) *
          spurScale *
          smoothstep(0.04, 0.28, u) *
          (isMountain ? mtnRimTaper : 1.0 - smoothstep(0.88, 1.0, u) * 0.6);
        upShape.wy = wy;
        upShape.approxX = approxX;
        upShape.approxZ = approxZ;
        upShape.dip = dip;
        upShape.run = tierProgress * leftUpperSpan;
        upShape.spurs = spurs;
        return tierProgress * leftUpperSpan + spurs;
      };

      apronOut.column = ++apronColumnSeq;
      if (stepped) {
        steppedColumnFractions(stepped.levels, leftUpperBaseY, leftUpperH, (u) => (leftUpperShape(u), upShape.dip), levelU, 0, 0.995);
      }
      // A stepped wall never overhangs: from the rim down, no vertex stands farther back than the one above it
      let backLimit = Infinity;
      for (let i = 0; i < leftUpperCols; i++) {
        const rawU = 1.0 - i / leftUpperCols;
        const u = stepped ? (i === 0 ? 1 : levelU[wallLevelCount - i]) : Math.pow(rawU, isMountain ? 1.12 : 1.22);
        const shapeX = leftUpperShape(u);
        const wy = upShape.wy;
        const approxX = upShape.approxX;
        const approxZ = upShape.approxZ;
        const dip = upShape.dip;
        const run = upShape.run;
        const spurs = upShape.spurs;
        const joinFade = 1.0 - smoothstep(0.0, 14.0, u * leftUpperH);
        const joinSlab =
          joinFade > 0.01
            ? heroCliffSlabDisplacement(
                s,
                (hasUpper ? leftHighHeroTopH : leftHeroTopH) + u * 14.0,
                path,
                hasUpper ? 2 : 0,
                terrainProfile,
                heroBeds,
                approxX,
                approxZ,
                (hasUpper ? leftHighYVal + leftHighHeroTopH : dw.leftY + leftHeroTopH) + u * 14.0
              ).protrusion * joinFade
            : 0;
        const apronL = upperApron(wy, dip, leftUpperBaseY, leftUpperH, shapeX, 5.7, leftUpperShape);
        let distFromToe =
          (hasUpper ? 0 : bandHalfXL) +
          Math.max(
            (hasUpper ? effHighHeroRetreatL : effHeroRetreatL) * 0.75,
            leftBaseRetreat + run + spurs - joinSlab - apronOut.fill * apronL
          );
        if (path.isRingCanyon && dw.innerMaxDist !== undefined) {
          distFromToe = Math.min(distFromToe, Math.max(8, dw.innerMaxDist - leftInnerDistFromRiver - 4));
        }
        if (stepped) backLimit = distFromToe = Math.min(distFromToe, backLimit);
        const [wx, wz] = projectOutwardXZ(leftAnchorX, leftAnchorZ, -1, distFromToe, leftBaseRetreat);
        const talus = Math.max(
          (hasUpper ? 1 - wLH : inactiveL) * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42,
          apronOut.mask * apronL
        );
        writeVert(wx, wy, wz, -1.2, 0.0, talus);
      }

      if (hasUpper) {
        // Tier 1 (Left High Shelf) steep hero cliff face so high shelves & galleries seat cleanly into vertical rock
        const leftHighS = dw.leftHighTrackS ?? -1;
        const leftHighDir = dw.leftHighDir ?? 1;
        const leftHighBranch: PathBranch | null = wLH > 0.45 && leftHighS >= 0 ? 'main' : null;
        const leftHighWallShapeLift =
          leftHighBranch === 'main'
            ? Math.max(0, path.trailShape(leftHighS, -(effLeftHighHW + leftHighPadIn) * leftHighDir) * wLH)
            : 0;
        for (let i = 0; i < leftHighHeroCols; i++) {
          const rawU = 1.0 - i / leftHighHeroCols;
          const u = Math.pow(rawU, 1.15);
          const hAbove = u * leftHighHeroTopH;
          const baseStep = Math.pow(u, 1.0 + 0.12 * wLH) * effHighHeroRetreatL;
          const slab = heroCliffSlabDisplacement(
            s,
            hAbove,
            path,
            2,
            terrainProfile,
            heroBeds,
            leftHighInnerX - rRight.x * baseStep,
            leftHighInnerZ - rRight.z * baseStep,
            leftHighYVal + hAbove
          );
          const inactiveSmooth = wLH + inactiveLH * smoothstep(0.06, 0.32, u);
          const headClear = wLH > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
          const safeProtrude = Math.min(
            baseStep * (0.50 + 0.32 * headClear),
            Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wLH) * inactiveSmooth * (0.20 + 0.80 * headClear))
          );
          const distLeft = Math.max(0.65 * wLH + 0.08 * inactiveLH, baseStep - safeProtrude);
          const wx = leftHighInnerX - rRight.x * distLeft;
          const wz = leftHighInnerZ - rRight.z * distLeft;
          const bankLift = leftHighWallShapeLift * (1.0 - smoothstep(0.0, 0.25, u));
          const wy = leftHighYVal + hAbove + bankLift + slab.yJitter * (0.4 + 0.6 * wLH) * inactiveSmooth;
          const skirtSand = wLH * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
          writeVert(wx, wy, wz, -1.1, skirtSand, 0.0);
        }

        // Tier 1 (Left High Shelf) rideable trail columns
        const lhLats = trailColumnLaterals(
          -(effLeftHighHW + leftHighPadIn),
          effLeftHighHW + leftHighPadOut,
          leftHighBranch ? trailFocus(path, leftHighS, leftHighHW, leftHighBranch) * leftHighDir : 0,
          wLH
        );
        const lhSurface = leftHighBranch ? path.surfaceBlend(leftHighS, leftHighBranch) * wLH : 0;
        for (let i = 0; i < leftHighTrailCols; i++) {
          const frac = lhLats.fracs[i];
          const lat = lhLats.lats[i];
          const trackD = lat * leftHighDir;
          const latNorm = frac * 2.0 - 1.0;
          const wx = leftHighInnerX + (leftHighOuterX - leftHighInnerX) * frac;
          const wz = leftHighInnerZ + (leftHighOuterZ - leftHighInnerZ) * frac;
          const innerBerm = evalInnerBerm(lat, leftHighHW, -1) * wLH;
          const outerLipCrag =
            i === leftHighTrailCols - 1
              ? path.noise.noise2D(s * 0.38, 18.4) * 0.16 * wLH
              : path.noise.noise2D(s * 0.32, frac * 3.0) * 0.03 * wLH;
          const relief = leftHighBranch ? path.relief.height(leftHighS, trackD, leftHighHW, leftHighBranch) * wLH : 0;
          const rut = leftHighBranch ? path.relief.rutAmount(leftHighS, trackD, leftHighHW, leftHighBranch) * wLH : 0;
          const pit = leftHighBranch ? path.pitDepth(leftHighS, trackD) * wLH : 0;
          const shape = leftHighBranch ? path.trailShape(leftHighS, trackD) * wLH : 0;
          const wy = leftHighYVal + innerBerm + outerLipCrag + relief + shape - pit;
          writeVert(wx, wy, wz, latNorm, wLH, 0.0, rut, lhSurface);
        }

        // Stepped sandstone mid-cliff connecting Left High Outer Lip down & inward to Left Low Hero Top!
        const heroTopX = leftInnerX - rRight.x * (bandHalfXL + effHeroRetreatL);
        const heroTopZ = leftInnerZ - rRight.z * (bandHalfXL + effHeroRetreatL);
        const heroTopY = dw.leftY + leftHeroTopH;
        const midCliffH = Math.max(8, leftHighYVal - heroTopY);
        for (let i = 0; i < leftMidCliffCols; i++) {
          const frac = (i + 1) / (leftMidCliffCols + 1); // 0 = high outer lip, 1 = low hero top
          const hNorm = 1.0 - frac;
          const wy = heroTopY + hNorm * midCliffH;
          const approxX = heroTopX + (leftHighOuterX - heroTopX) * hNorm;
          const approxZ = heroTopZ + (leftHighOuterZ - heroTopZ) * hNorm;
          const st = computeStrataCoord(approxX, wy, approxZ, path.strataMaxY);
          const stepped = strataCol.canyonCliffAndTalusProfile(
            hNorm,
            path.noise.noise2D(s * 0.019 + 3.1, hNorm * 3.0),
            0.22 * (1 - wLH),
            st
          );
          const wx = heroTopX + (leftHighOuterX - heroTopX) * stepped;
          const wz = heroTopZ + (leftHighOuterZ - heroTopZ) * stepped;
          const talus = (1 - smoothstep(0.05, 0.3, hNorm)) * 0.25;
          writeVert(wx, wy, wz, -1.2, 0.0, talus);
        }
      }

      const leftTrackS = path.isCircuit ? (dw.leftTrackS ?? -1) : s;
      const leftDir = path.isCircuit ? (dw.leftDir ?? 1) : 1;
      const leftBranch = path.isCircuit
        ? wL > 0.45 && leftTrackS >= 0
          ? 'main'
          : null
        : wL > 0.5
          ? path.branchOnWall(s, -1)
          : null;
      const leftWallShapeLift =
        leftBranch === 'main' ? Math.max(0, path.trailShape(leftTrackS, -(effLeftHW + leftPadIn) * leftDir) * wL) : 0;
      const leftHallCarve = leftBranch === 'main' ? path.hallCarveWidth(leftTrackS) * wL : 0;
      const leftHallChasm = leftBranch === 'main' ? path.hallChasmDrop(leftTrackS, 0) * wL : 0;

      for (let i = 0; i < leftHeroCols; i++) {
        const u = 1.0 - i / leftHeroCols;
        const hAbove = bandHalfYL + u * (leftHeroTopH - bandHalfYL);
        const baseStep = Math.pow(u, 1.0 + 0.12 * wL) * effHeroRetreatL;
        const dirBlend = smoothstep(0.15, 1.0, u);
        const dirX = lRightX * (1.0 - dirBlend) + rRight.x * dirBlend;
        const dirZ = lRightZ * (1.0 - dirBlend) + rRight.z * dirBlend;
        const dirL = Math.hypot(dirX, dirZ) || 1;
        const baseDist = bandHalfXL + baseStep + leftHallCarve;
        const slab = heroCliffSlabDisplacement(
          s,
          hAbove,
          path,
          0,
          terrainProfile,
          heroBeds,
          leftInnerX - (dirX / dirL) * baseDist,
          leftInnerZ - (dirZ / dirL) * baseDist,
          dw.leftY + hAbove
        );
        const inactiveSmooth = wL + inactiveL * smoothstep(0.06, 0.32, u);
        const headClear = wL > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
        const safeProtrude = Math.min(
          baseStep * (0.50 + 0.32 * headClear),
          Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wL) * inactiveSmooth * (0.20 + 0.80 * headClear))
        );
        const distLeft = bandHalfXL + Math.max(0.65 * wL + 0.08 * inactiveL, baseStep - safeProtrude) + leftHallCarve;
        const wx = leftInnerX - (dirX / dirL) * distLeft;
        const wz = leftInnerZ - (dirZ / dirL) * distLeft;
        // Blend banked wallride lift smoothly into the hero cliff toe so no V-trench folds behind wallrides!
        const bankLift = leftWallShapeLift * (1.0 - smoothstep(0.0, 0.25, u));
        const chasmSink = leftHallChasm * (1.0 - smoothstep(0.0, 0.45, u));
        const wy = dw.leftY + hAbove + bankLift - chasmSink + slab.yJitter * (0.4 + 0.6 * wL) * inactiveSmooth;
        const skirtSand = wL * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, -1.1, skirtSand, 0.0);
      }

      const leftHW = dw.leftHalfWidth;
      const leftLats = trailColumnLaterals(
        -(effLeftHW + leftPadIn),
        effLeftHW + effLeftFlare + leftPadOut,
        leftBranch ? trailFocus(path, leftTrackS, leftHW, leftBranch) * leftDir : 0,
        wL
      );
      const leftSurface = leftBranch ? path.surfaceBlend(leftTrackS, leftBranch) * wL : 0;
      const leftInHall = leftBranch === 'main' && path.hallAt(leftTrackS) !== null;
      const leftPit = (lat: number) =>
        leftBranch === 'main'
          ? Math.max(
              path.pitDepth(leftTrackS, lat * leftDir),
              path.trestleUndercut(leftTrackS, lat * leftDir),
              path.hallChasmDrop(leftTrackS, lat * leftDir),
              path.linearJumpChasmDrop(leftTrackS)
            ) * wL
          : 0;
      for (let i = 0; i < leftTrailCols; i++) {
        const frac = leftLats.fracs[i];
        const lat = leftLats.lats[i];
        const trackD = lat * leftDir;
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXL;
        const slopeOffY = (0.5 - frac) * 2.0 * bandHalfYL;
        const wx = leftInnerX + (leftOuterX - leftInnerX) * frac + lRightX * slopeOffX;
        const wz = leftInnerZ + (leftOuterZ - leftInnerZ) * frac + lRightZ * slopeOffX;
        const innerBerm = leftInHall ? 0 : evalInnerBerm(lat, leftHW, -1) * wL;
        const outerLipCrag =
          i === leftTrailCols - 1
            ? sNoise2D(0.38, 12.4) * 0.16 * wL
            : sNoise2D(0.32, frac * 3.0) * 0.03 * wL;
        const relief = leftBranch ? path.relief.height(leftTrackS, trackD, leftHW, leftBranch) * wL : 0;
        const rut = leftBranch ? path.relief.rutAmount(leftTrackS, trackD, leftHW, leftBranch) * wL : 0;
        const pit = leftPit(lat);
        const rubble = pit * 0.13 * sNoise2D(0.55, lat * 0.6);
        const shape = leftBranch === 'main' ? path.trailShape(leftTrackS, trackD) * wL : 0;
        const wy = dw.leftY + innerBerm + outerLipCrag + slopeOffY + relief + shape - pit + rubble;
        writeVert(wx, wy, wz, latNorm, wL, 0.0, rut, leftSurface);
      }

      const leftOuterLat = leftLats.lats[leftTrailCols - 1];
      const leftOuterShape = leftBranch === 'main' ? path.trailShape(leftTrackS, leftOuterLat * leftDir) * wL : 0;
      const leftDropTopY = dw.leftY - bandHalfYL + leftOuterShape - leftPit(leftOuterLat);
      const leftDropStartX = leftOuterX + lRightX * bandHalfXL;
      const leftDropStartZ = leftOuterZ + lRightZ * bandHalfXL;
      const leftDropH = Math.max(0.5, leftDropTopY - (dw.riverY + 0.35));
      const leftDropSpan = Math.hypot(leftBarEdgeX - leftDropStartX, leftBarEdgeZ - leftDropStartZ);
      apronOut.column = ++apronColumnSeq;
      if (stepped) {
        const dipAt = (u: number): number =>
          computeStrataDipOffset(
            leftBarEdgeX + (leftDropStartX - leftBarEdgeX) * u,
            leftBarEdgeZ + (leftDropStartZ - leftBarEdgeZ) * u
          );
        steppedColumnFractions(stepped.levels, dw.riverY + 0.35, leftDropH, dipAt, levelU, 2.5, 0.985);
        solveSteppedGorge(
          leftBarEdgeX, leftBarEdgeZ, leftDropStartX, leftDropStartZ, leftDropSpan, leftDropH, leftTalusTop, wL, 7.3
        );
      }
      for (let i = 0; i < leftDropCols; i++) {
        if (i >= leftDropCols - 2) {
          const barU = i === leftDropCols - 2 ? 0.48 : 1.0;
          const wx = leftBarEdgeX + (riverLeftX - leftBarEdgeX) * barU;
          const wz = leftBarEdgeZ + (riverLeftZ - leftBarEdgeZ) * barU;
          const wy = dw.riverY + (barU === 1.0 ? -0.32 : 0.20);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          const slopeSteps = leftDropCols - 2;
          const hNorm = !stepped ? 1.0 - (i + 1) / slopeSteps : i === slopeSteps - 1 ? 0 : levelU[wallLevelCount - 1 - i];
          const wallFrac = 1.0 - hNorm;
          const wy = dw.riverY + 0.35 + hNorm * leftDropH;
          const approxX = leftDropStartX + (leftBarEdgeX - leftDropStartX) * wallFrac;
          const approxZ = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * wallFrac;
          const lg = stepped
            ? steppedGorgeAt(slopeSteps - 1 - i)
            : evalLowerGorgeDisplacement(
                hNorm,
                wy,
                approxX,
                approxZ,
                leftDropSpan,
                leftDropH,
                leftTalusTop,
                wL,
                7.3
              );
          const horizProg = 1.0 - lg.horizFrac;
          const wx = leftDropStartX + (leftBarEdgeX - leftDropStartX) * horizProg - rRight.x * lg.reliefTowardWall;
          const wz = leftDropStartZ + (leftBarEdgeZ - leftDropStartZ) * horizProg - rRight.z * lg.reliefTowardWall;
          const toeSand = hNorm < 0.10 ? (1.0 - hNorm / 0.10) * 0.55 : 0.0;
          const nearWater = wy - dw.riverY < 2.8;
          writeVert(
            wx,
            wy,
            wz,
            toeSand > 0.05 || nearWater ? 2.0 + Math.max(0, wy - dw.riverY) : 1.2,
            toeSand,
            lg.benchTalus
          );
        }
      }

      const bedInset = Math.min(3.4, dw.riverHalfWidth * 0.24);
      const bedLeftX = riverLeftX + rRight.x * bedInset;
      const bedLeftZ = riverLeftZ + rRight.z * bedInset;
      const bedRightX = riverRightX - rRight.x * bedInset;
      const bedRightZ = riverRightZ - rRight.z * bedInset;
      for (let i = 0; i < riverCols; i++) {
        const frac = i / (riverCols - 1);
        const wx = bedLeftX + (bedRightX - bedLeftX) * frac;
        const wz = bedLeftZ + (bedRightZ - bedLeftZ) * frac;
        const wy = dw.riverY - 1.80 - Math.sin(frac * Math.PI) * 1.85;
        writeVert(wx, wy, wz, 2.0, 0.88, 0.45);
      }

      const rightTrackS = path.isCircuit ? (dw.rightTrackS ?? -1) : s;
      const rightDir = path.isCircuit ? (dw.rightDir ?? 1) : 1;
      const rightBranch = path.isCircuit
        ? wR > 0.45 && rightTrackS >= 0
          ? 'main'
          : null
        : wR > 0.5
          ? path.branchOnWall(s, 1)
          : null;
      const rightInHall = rightBranch === 'main' && path.hallAt(rightTrackS) !== null;
      const rightPit = (lat: number) =>
        rightBranch === 'main'
          ? Math.max(
              path.pitDepth(rightTrackS, lat * rightDir),
              path.trestleUndercut(rightTrackS, lat * rightDir),
              path.hallChasmDrop(rightTrackS, lat * rightDir),
              path.linearJumpChasmDrop(rightTrackS)
            ) * wR
          : 0;
      const rightOuterLat = -(effRightHW + effRightFlare + rightPadIn);
      const rightOuterShape = rightBranch === 'main' ? path.trailShape(rightTrackS, rightOuterLat * rightDir) * wR : 0;
      const rightDropTopY = dw.rightY - bandHalfYR + rightOuterShape - rightPit(rightOuterLat);
      const rightDropEndX = rightInnerX - rAxisX * bandHalfXR;
      const rightDropEndZ = rightInnerZ - rAxisZ * bandHalfXR;
      const rightDropH = Math.max(0.5, rightDropTopY - (dw.riverY + 0.35));
      const rightDropSpan = Math.hypot(rightDropEndX - rightBarEdgeX, rightDropEndZ - rightBarEdgeZ);
      apronOut.column = ++apronColumnSeq;
      if (stepped) {
        const dipAt = (u: number): number =>
          computeStrataDipOffset(
            rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * u,
            rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * u
          );
        steppedColumnFractions(stepped.levels, dw.riverY + 0.35, rightDropH, dipAt, levelU, 2.5, 0.985);
        solveSteppedGorge(
          rightBarEdgeX, rightBarEdgeZ, rightDropEndX, rightDropEndZ, rightDropSpan, rightDropH, rightTalusTop, wR, 23.9
        );
      }
      for (let i = 0; i < rightDropCols; i++) {
        if (i < 2) {
          const barU = i === 0 ? 0.0 : 0.52;
          const wx = riverRightX + (rightBarEdgeX - riverRightX) * barU;
          const wz = riverRightZ + (rightBarEdgeZ - riverRightZ) * barU;
          const wy = dw.riverY + (i === 0 ? -0.32 : 0.22);
          writeVert(wx, wy, wz, 2.0 + Math.max(0, wy - dw.riverY), 0.92, 0.35);
        } else {
          const slopeSteps = rightDropCols - 2;
          const hNorm = !stepped ? (i - 2) / slopeSteps : i === 2 ? 0 : levelU[i - 3];
          const wy = dw.riverY + 0.35 + hNorm * rightDropH;
          const approxX = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * hNorm;
          const approxZ = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * hNorm;
          const lg = stepped
            ? steppedGorgeAt(i - 2)
            : evalLowerGorgeDisplacement(
                hNorm,
                wy,
                approxX,
                approxZ,
                rightDropSpan,
                rightDropH,
                rightTalusTop,
                wR,
                23.9
              );
          const wx = rightBarEdgeX + (rightDropEndX - rightBarEdgeX) * lg.horizFrac + rRight.x * lg.reliefTowardWall;
          const wz = rightBarEdgeZ + (rightDropEndZ - rightBarEdgeZ) * lg.horizFrac + rRight.z * lg.reliefTowardWall;
          const toeSand = hNorm < 0.10 ? (1.0 - hNorm / 0.10) * 0.55 : 0.0;
          const nearWater = wy - dw.riverY < 2.8;
          writeVert(
            wx,
            wy,
            wz,
            toeSand > 0.05 || nearWater ? 2.0 + Math.max(0, wy - dw.riverY) : -1.2,
            toeSand,
            lg.benchTalus
          );
        }
      }

      const rightHW = dw.rightHalfWidth;
      const rightSurface = rightBranch ? path.surfaceBlend(rightTrackS, rightBranch) * wR : 0;
      const rightLats = trailColumnLaterals(
        -(effRightHW + effRightFlare + rightPadIn),
        effRightHW + rightPadOut,
        rightBranch ? trailFocus(path, rightTrackS, rightHW, rightBranch) * rightDir : 0,
        wR
      );
      for (let i = 0; i < rightTrailCols; i++) {
        const frac = rightLats.fracs[i];
        const lat = rightLats.lats[i];
        const trackD = lat * rightDir;
        const latNorm = frac * 2.0 - 1.0;
        const slopeOffX = (frac - 0.5) * 2.0 * bandHalfXR;
        const slopeOffY = (frac - 0.5) * 2.0 * bandHalfYR;
        const wx = rightInnerX + (rightOuterX - rightInnerX) * frac + rAxisX * slopeOffX;
        const wz = rightInnerZ + (rightOuterZ - rightInnerZ) * frac + rAxisZ * slopeOffX;
        const wallBerm = rightInHall ? 0 : evalInnerBerm(lat, rightHW, 1) * wR;
        const gorgeLipCrag =
          i === 0
            ? sNoise2D(0.38, 41.7) * 0.16 * wR
            : sNoise2D(0.32, frac * 3.0 + 9.0) * 0.03 * wR;
        const relief = rightBranch ? path.relief.height(rightTrackS, trackD, rightHW, rightBranch) * wR : 0;
        const rut = rightBranch ? path.relief.rutAmount(rightTrackS, trackD, rightHW, rightBranch) * wR : 0;
        const pit = rightPit(lat);
        const rubble = pit * 0.13 * sNoise2D(0.55, lat * 0.6 + 8.1);
        const shape = rightBranch === 'main' ? path.trailShape(rightTrackS, trackD) * wR : 0;
        const wy = dw.rightY + wallBerm + gorgeLipCrag + slopeOffY + relief + shape - pit + rubble;
        writeVert(wx, wy, wz, latNorm, wR, 0.0, rut, rightSurface);
      }

      const rightWallShapeLift =
        rightBranch === 'main' ? Math.max(0, path.trailShape(rightTrackS, (effRightHW + rightPadOut) * rightDir) * wR) : 0;
      const rightHallCarve = rightBranch === 'main' ? path.hallCarveWidth(rightTrackS) * wR : 0;
      const rightHallChasm = rightBranch === 'main' ? path.hallChasmDrop(rightTrackS, 0) * wR : 0;
      for (let i = 0; i < rightHeroCols; i++) {
        const u = (i + 1) / rightHeroCols;
        const hAbove = bandHalfYR + u * (rightHeroTopH - bandHalfYR);
        const baseStep = Math.pow(u, 1.0 + 0.12 * wR) * effHeroRetreatR;
        const dirBlend = smoothstep(0.15, 1.0, u);
        const dirX = rAxisX * (1.0 - dirBlend) + rRight.x * dirBlend;
        const dirZ = rAxisZ * (1.0 - dirBlend) + rRight.z * dirBlend;
        const dirL = Math.hypot(dirX, dirZ) || 1;
        const baseDist = bandHalfXR + baseStep + rightHallCarve;
        const slab = heroCliffSlabDisplacement(
          s,
          hAbove,
          path,
          1,
          terrainProfile,
          heroBeds,
          rightOuterX + (dirX / dirL) * baseDist,
          rightOuterZ + (dirZ / dirL) * baseDist,
          dw.rightY + hAbove
        );
        const inactiveSmooth = wR + inactiveR * smoothstep(0.06, 0.32, u);
        const headClear = wR > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
        const safeProtrude = Math.min(
          baseStep * (0.50 + 0.32 * headClear),
          Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wR) * inactiveSmooth * (0.20 + 0.80 * headClear))
        );
        const distRight = bandHalfXR + Math.max(0.65 * wR + 0.08 * inactiveR, baseStep - safeProtrude) + rightHallCarve;
        const wx = rightOuterX + (dirX / dirL) * distRight;
        const wz = rightOuterZ + (dirZ / dirL) * distRight;
        const bankLift = rightWallShapeLift * (1.0 - smoothstep(0.0, 0.25, u));
        const chasmSink = rightHallChasm * (1.0 - smoothstep(0.0, 0.45, u));
        const wy = dw.rightY + hAbove + bankLift - chasmSink + slab.yJitter * (0.4 + 0.6 * wR) * inactiveSmooth;
        const skirtSand = wR * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
        writeVert(wx, wy, wz, 1.1, skirtSand, 0.0);
      }

      const rightHighHW = dw.rightHighHalfWidth ?? 4.8;
      const effRightHighHW = rightHighHW * wRH;
      const rightHighPadIn = 0.18 * wRH;
      const rightHighPadOut = 1.15 * wRH;
      const rightHighPosX = dw.rightHighPos?.x ?? rightOuterX + rRight.x * 42;
      const rightHighPosZ = dw.rightHighPos?.z ?? rightOuterZ + rRight.z * 42;
      const rightHighInnerX = rightHighPosX - rRight.x * (effRightHighHW + rightHighPadIn);
      const rightHighInnerZ = rightHighPosZ - rRight.z * (effRightHighHW + rightHighPadIn);
      const rightHighOuterX = rightHighPosX + rRight.x * (effRightHighHW + rightHighPadOut);
      const rightHighOuterZ = rightHighPosZ + rRight.z * (effRightHighHW + rightHighPadOut);

      if (hasUpper) {
        // Stepped sandstone mid-cliff connecting Right Low Hero Top up & outward to Right High Inner Lip!
        const heroTopX = rightOuterX + rRight.x * (bandHalfXR + effHeroRetreatR);
        const heroTopZ = rightOuterZ + rRight.z * (bandHalfXR + effHeroRetreatR);
        const heroTopY = dw.rightY + rightHeroTopH;
        const midCliffH = Math.max(8, rightHighYVal - heroTopY);
        for (let i = 0; i < rightMidCliffCols; i++) {
          const hNorm = (i + 1) / (rightMidCliffCols + 1);
          const wy = heroTopY + hNorm * midCliffH;
          const approxX = heroTopX + (rightHighInnerX - heroTopX) * hNorm;
          const approxZ = heroTopZ + (rightHighInnerZ - heroTopZ) * hNorm;
          const st = computeStrataCoord(approxX, wy, approxZ, path.strataMaxY);
          const stepped = strataCol.canyonCliffAndTalusProfile(
            hNorm,
            path.noise.noise2D(s * 0.019 + 14.7, hNorm * 3.0),
            0.22 * (1 - wRH),
            st
          );
          const wx = heroTopX + (rightHighInnerX - heroTopX) * stepped;
          const wz = heroTopZ + (rightHighInnerZ - heroTopZ) * stepped;
          const talus = (1 - smoothstep(0.05, 0.3, hNorm)) * 0.25;
          writeVert(wx, wy, wz, 1.2, 0.0, talus);
        }

        // Tier 1 (Right High Shelf) rideable trail columns
        const rightHighS = dw.rightHighTrackS ?? -1;
        const rightHighDir = dw.rightHighDir ?? 1;
        const rightHighBranch: PathBranch | null = wRH > 0.45 && rightHighS >= 0 ? 'main' : null;
        const rhLats = trailColumnLaterals(
          -(effRightHighHW + rightHighPadIn),
          effRightHighHW + rightHighPadOut,
          rightHighBranch ? trailFocus(path, rightHighS, rightHighHW, rightHighBranch) * rightHighDir : 0,
          wRH
        );
        const rhSurface = rightHighBranch ? path.surfaceBlend(rightHighS, rightHighBranch) * wRH : 0;
        for (let i = 0; i < rightHighTrailCols; i++) {
          const frac = rhLats.fracs[i];
          const lat = rhLats.lats[i];
          const trackD = lat * rightHighDir;
          const latNorm = frac * 2.0 - 1.0;
          const wx = rightHighInnerX + (rightHighOuterX - rightHighInnerX) * frac;
          const wz = rightHighInnerZ + (rightHighOuterZ - rightHighInnerZ) * frac;
          const wallBerm = evalInnerBerm(lat, rightHighHW, 1) * wRH;
          const gorgeLipCrag =
            i === 0
              ? path.noise.noise2D(s * 0.38, 47.7) * 0.16 * wRH
              : path.noise.noise2D(s * 0.32, frac * 3.0 + 9.0) * 0.03 * wRH;
          const relief = rightHighBranch ? path.relief.height(rightHighS, trackD, rightHighHW, rightHighBranch) * wRH : 0;
          const rut = rightHighBranch ? path.relief.rutAmount(rightHighS, trackD, rightHighHW, rightHighBranch) * wRH : 0;
          const pit = rightHighBranch ? path.pitDepth(rightHighS, trackD) * wRH : 0;
          const shape = rightHighBranch ? path.trailShape(rightHighS, trackD) * wRH : 0;
          const wy = rightHighYVal + wallBerm + gorgeLipCrag + relief + shape - pit;
          writeVert(wx, wy, wz, latNorm, wRH, 0.0, rut, rhSurface);
        }

        // Tier 1 (Right High Shelf) steep hero cliff face so high shelves & galleries seat cleanly into vertical rock
        const rightHighWallShapeLift =
          rightHighBranch === 'main'
            ? Math.max(0, path.trailShape(rightHighS, (effRightHighHW + rightHighPadOut) * rightHighDir) * wRH)
            : 0;
        for (let i = 0; i < rightHighHeroCols; i++) {
          const rawU = (i + 1) / rightHighHeroCols;
          const u = Math.pow(rawU, 1.15);
          const hAbove = u * rightHighHeroTopH;
          const baseStep = Math.pow(u, 1.0 + 0.12 * wRH) * effHighHeroRetreatR;
          const slab = heroCliffSlabDisplacement(
            s,
            hAbove,
            path,
            3,
            terrainProfile,
            heroBeds,
            rightHighOuterX + rRight.x * baseStep,
            rightHighOuterZ + rRight.z * baseStep,
            rightHighYVal + hAbove
          );
          const inactiveSmooth = wRH + inactiveRH * smoothstep(0.06, 0.32, u);
          const headClear = wRH > 0.1 ? smoothstep(2.4, 7.0, hAbove) : 1.0;
          const safeProtrude = Math.min(
            baseStep * (0.50 + 0.32 * headClear),
            Math.max(-2.4, slab.protrusion * (0.58 + 0.42 * wRH) * inactiveSmooth * (0.20 + 0.80 * headClear))
          );
          const distRight = Math.max(0.65 * wRH + 0.08 * inactiveRH, baseStep - safeProtrude);
          const wx = rightHighOuterX + rRight.x * distRight;
          const wz = rightHighOuterZ + rRight.z * distRight;
          const bankLift = rightHighWallShapeLift * (1.0 - smoothstep(0.0, 0.25, u));
          const wy = rightHighYVal + hAbove + bankLift + slab.yJitter * (0.4 + 0.6 * wRH) * inactiveSmooth;
          const skirtSand = wRH * (hAbove < 1.3 ? (1.0 - hAbove / 1.3) * 0.45 : 0.0);
          writeVert(wx, wy, wz, 1.1, skirtSand, 0.0);
        }
      }

      const rightAnchorX = hasUpper ? rightHighOuterX : rightOuterX;
      const rightAnchorZ = hasUpper ? rightHighOuterZ : rightOuterZ;
      const rightBaseRetreat = hasUpper ? effHighHeroRetreatR : bandHalfXR + effHeroRetreatR;
      const rightUpperBaseY = hasUpper ? rightHighYVal + rightHighHeroTopH : dw.rightY + rightHeroTopH;
      const rightUpperH = Math.max(24, rightRimY - rightUpperBaseY);
      if (stepped && !path.isRingCanyon) {
        const h0 = rightUpperBaseY + computeStrataDipOffset(rightAnchorX, rightAnchorZ);
        rightUpperSpan = Math.max(rightUpperSpan, naturalRun(stepped, h0, h0 + rightUpperH));
      }

      // Right upper-wall profile at height fraction u (also read by the talus apron through `upperPosAt`).
      const upperTalusTopR = (hasUpper ? 1 - wRH : inactiveR) * rightTalusTop * 0.55;
      const rightUpperShape = (u: number): number => {
        const wy = rightUpperBaseY + u * rightUpperH;
        if (stepped) {
          return evalSteppedUpper(
            stepped,
            u,
            wy,
            rightUpperBaseY,
            rightUpperH,
            rightUpperSpan,
            rightAnchorX,
            rightAnchorZ,
            1,
            hasUpper ? 0 : bandHalfXR,
            rightBaseRetreat,
            14.3
          );
        }
        const [approxX, approxZ] = projectOutwardXZ(
          rightAnchorX,
          rightAnchorZ,
          1,
          (hasUpper ? 0 : bandHalfXR) + rightBaseRetreat + u * rightUpperSpan,
          rightBaseRetreat
        );
        const dip = computeStrataDipOffset(approxX, approxZ);
        const st = strataCoordFromDip(wy, dip, path.strataMaxY);
        const mtnRimTaper = 1.0 - smoothstep(0.76, 1.0, u);
        const bandU = isMountain ? mountainBandU(u, rightUpperH, 33.7) : u;
        const tierProgress = isMountain
          ? Math.max(
              0,
              Math.min(
                1,
                Math.pow(bandU, isHimalaya ? 1.06 : 0.92) +
                  sNoise2D(0.011, u * 2.8 + 21.0) * (isHimalaya ? 0.075 : 0.065) * mtnRimTaper
              )
            )
          : strataCol.canyonCliffAndTalusProfile(
              u,
              sNoise2D(0.011, u * 3.2 + 21.0),
              upperTalusTopR,
              st
            );
        const rawSpur = isMountain ? rockFbm(0.012, approxX, wy, approxZ, 3, 33.7) : sFbm2DTiered(0.013, u * 2.6 + 7.1, 2, st * 6.0, 11.3, 0);
        const cragRib = ((isMountain ? 0.9 - 2.0 * Math.abs(rockFbm(0.021, approxX, wy, approxZ, 2, 33.7 + 8.8)) : sRidge2D(0.041, st * 4.0 + 8.2, 5.3)) - 0.45) * (isHimalaya ? 20.0 : isAlpine ? 14.5 : 10.5);
        const tierSpurs =
          ((isMountain ? rawSpur * 28.0 : angularButtress(rawSpur) * 28.0) + cragRib + (isMountain ? rockFbm(0.036, approxX, wy, approxZ, 2, 33.7 + 3.9) * 7.0 : 0)) *
          smoothstep(0.04, 0.28, u) *
          (isMountain ? mtnRimTaper : 1.0 - smoothstep(0.88, 1.0, u) * 0.6);
        upShape.wy = wy;
        upShape.approxX = approxX;
        upShape.approxZ = approxZ;
        upShape.dip = dip;
        upShape.run = tierProgress * rightUpperSpan;
        upShape.spurs = tierSpurs;
        return tierProgress * rightUpperSpan + tierSpurs;
      };

      apronOut.column = ++apronColumnSeq;
      if (stepped) {
        steppedColumnFractions(stepped.levels, rightUpperBaseY, rightUpperH, (u) => (rightUpperShape(u), upShape.dip), levelU, 0, 0.995);
      }
      for (let i = 0; i < rightUpperCols; i++) {
        const rawU = (i + 1) / rightUpperCols;
        const u = stepped ? (i === wallLevelCount ? 1 : levelU[i]) : Math.pow(rawU, isMountain ? 1.12 : 1.22);
        const shapeX = rightUpperShape(u);
        const wy = upShape.wy;
        const approxX = upShape.approxX;
        const approxZ = upShape.approxZ;
        const dip = upShape.dip;
        const run = upShape.run;
        const spurs = upShape.spurs;
        const joinFade = 1.0 - smoothstep(0.0, 14.0, u * rightUpperH);
        const joinSlab =
          joinFade > 0.01
            ? heroCliffSlabDisplacement(
                s,
                (hasUpper ? rightHighHeroTopH : rightHeroTopH) + u * 14.0,
                path,
                hasUpper ? 3 : 1,
                terrainProfile,
                heroBeds,
                approxX,
                approxZ,
                (hasUpper ? rightHighYVal + rightHighHeroTopH : dw.rightY + rightHeroTopH) + u * 14.0
              ).protrusion * joinFade
            : 0;
        const apronR = upperApron(wy, dip, rightUpperBaseY, rightUpperH, shapeX, 17.3, rightUpperShape);
        const distOut =
          (hasUpper ? 0 : bandHalfXR) +
          Math.max(
            (hasUpper ? effHighHeroRetreatR : effHeroRetreatR) * 0.75,
            rightBaseRetreat + run + spurs - joinSlab - apronOut.fill * apronR
          );
        const talus = Math.max(
          (hasUpper ? 1 - wRH : inactiveR) * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(0.14, 0.28, u)) * 0.42,
          apronOut.mask * apronR
        );
        if (stepped) {
          steppedDist[i] = distOut;
          steppedY[i] = wy;
          steppedTalus[i] = talus;
          continue;
        }
        const [wx, wz] = projectOutwardXZ(rightAnchorX, rightAnchorZ, 1, distOut, rightBaseRetreat);
        writeVert(wx, wy, wz, 1.2, 0.0, talus);
      }
      if (stepped) {
        for (let i = rightUpperCols - 2; i >= 0; i--) steppedDist[i] = Math.min(steppedDist[i], steppedDist[i + 1]);
        for (let i = 0; i < rightUpperCols; i++) {
          const [wx, wz] = projectOutwardXZ(rightAnchorX, rightAnchorZ, 1, steppedDist[i], rightBaseRetreat);
          writeVert(wx, steppedY[i], wz, 1.2, 0.0, steppedTalus[i]);
        }
      }

      const rightRimDist = (hasUpper ? 0 : bandHalfXR) + rightBaseRetreat + rightUpperSpan;
      for (let i = 0; i < rightPlateauCols; i++) {
        const pStep = plateauSteps[rightPlateauCols - 1 - i];
        const distOut = rightRimDist + pStep;
        const [rowX, wz] = projectOutwardXZ(rightAnchorX, rightAnchorZ, 1, distOut, rightBaseRetreat);
        const wx = rangeX(rowX, 1, pStep);
        const outFrac = (i + 1) / rightPlateauCols;
        let wy: number;
        if (isMountain) {
          wy = evalMountainRidgeY(wx, wz, rightRimY, outFrac, 1);
        } else {
          const relief = path.noise.fbm2D(wx * 0.005, wz * 0.005, 3) * 16.0;
          wy = rightRimY + relief * ((i + 1) / rightPlateauCols);
        }
        writeVert(wx, wy, wz, 1.2, 0.0, 0.0);
      }

      // Wall-scale weathering per vertex (aWallMeta), from this row's finished positions. Along-wall keys use the
      // row's s through sNoise2D (periodic on the ring canyon); the tone is keyed on world position.
      for (let side = 0; side < 2; side++) {
        const left = side === 0;
        const salt = left ? 0 : 47.3;
        const rimY = left ? leftRimY : rightRimY;
        // Pour-off sources: ~46 m and ~17 m peaks along the rim, stronger under rim low points and side drainages
        const peak = Math.max(0, sNoise2D(1 / 46, 131.7 + salt) * 0.7 + sNoise2D(1 / 17, 157.1 + salt) * 0.45 - 0.06);
        const rimN = isMountain
          ? 0
          : left
            ? path.isRingCanyon
              ? path.noise.noise2D(nCoordA * 1.6, nCoordB * 1.6)
              : path.noise.noise2D(nCoordA, nCoordB)
            : path.noise.noise2D(path.isRingCanyon ? nCoordA + 19 : s * 0.0032, path.isRingCanyon ? nCoordB + 19 : 44.2);
        const drain = left ? leftSideDrain : rightSideDrain;
        const pour = Math.min(
          1,
          smoothstep(0.0, 0.4, peak) * (0.55 + 0.45 * smoothstep(0.5, -0.5, rimN)) * (1 + 0.7 * smoothstep(0.1, 0.5, drain))
        );
        // How far down the wall a rim curtain stays strong (70-220 m)
        const reach = 145 + 75 * sNoise2D(1 / 120, 171.9 + salt);
        // Seep-prone stretches (~30 m patches with ~9 m breakup): the shader puts them at hard-over-soft contacts
        const seep = smoothstep(
          0.05,
          0.5,
          sNoise2D(1 / 29, 191.3 + salt) * 0.75 + sNoise2D(1 / 9, 203.7 + salt) * 0.35 + 0.02
        );
        const c0 = left ? 0 : wallMetaMidCol;
        const c1 = left ? wallMetaMidCol : totalCols;
        // From 34 m under the rim down, belowRim is exactly 1 and rimExposure exactly 0, so seep and shelter are
        // the row's constants and only the drip decay is per vertex (none at all without a pour-off).
        const deepSeep = Math.round(Math.max(0, Math.min(1, seep)) * 255);
        for (let c = c0; c < c1; c++) {
          const v = r * totalCols + c;
          const depth = rimY - positions[v * 3 + 1];
          if (depth >= 34) {
            wallMetas[v * 4] =
              pour === 0 ? 0 : Math.round(Math.max(0, Math.min(1, pour * (0.6 + 0.4 * Math.exp(-depth / reach)))) * 255);
            wallMetas[v * 4 + 1] = 128;
            wallMetas[v * 4 + 2] = deepSeep;
            wallMetas[v * 4 + 3] = 255;
            continue;
          }
          const belowRim = smoothstep(-3, 6, depth);
          const drip = pour * belowRim * (0.6 + 0.4 * Math.exp(-Math.max(0, depth) / reach));
          const rimExposure = belowRim * (1 - smoothstep(4, 34, depth));
          wallMetas[v * 4] = Math.round(Math.max(0, Math.min(1, drip)) * 255);
          // G is unused (128): the weathering tone is one shader field for every rock mesh (canyonWallTone)
          wallMetas[v * 4 + 1] = 128;
          wallMetas[v * 4 + 2] = Math.round(Math.max(0, Math.min(1, seep * belowRim)) * 255);
          wallMetas[v * 4 + 3] = Math.round((1 - Math.max(0, Math.min(1, rimExposure))) * 255);
        }
      }

      if (r >= 1 && r <= numRows) {
        const prevS = riverProfiles.length > 0 ? riverProfiles[riverProfiles.length - 1].s : -1e9;
        if (s > prevS + 0.25) {
          const pts: { d: number; y: number }[] = [];
          const rowBase = r * totalCols;
          for (let k = 0; k < riverProfileColCount; k++) {
            const vIdx = (rowBase + riverProfileColStart + k) * 3;
            const vx = positions[vIdx];
            const vy = positions[vIdx + 1];
            const vz = positions[vIdx + 2];
            const signedD = (vx - dw.riverCenter.x) * rRight.x + (vz - dw.riverCenter.z) * rRight.z;
            pts.push({ d: signedD, y: vy });
          }
          pts.sort((a, b) => a.d - b.d);
          riverProfiles.push({ s, pts });
        }
      }
    }

    if (ci < 0) {
      riverProfiles.length = 0;
      const rows = rimLag![0].length;
      for (const side of [0, 1] as const) {
        const col = side === 0 ? leftPlateauCols - 1 : totalCols - rightPlateauCols;
        const out = side === 0 ? -1 : 1;
        // Extended rows carry one skirt row in front
        const px = (i: number, axis: 0 | 2) => positions[((i + 1) * totalCols + col) * 3 + axis];
        const raw = new Float64Array(rows);
        for (let i = 0; i < rows; i++) {
          for (let k = Math.max(0, i - 45); k <= Math.min(rows - 1, i + 45); k++) {
            raw[i] = Math.max(raw[i], out * (px(k, 0) - px(i, 0)) - 1.2 * Math.abs(px(k, 2) - px(i, 2)));
          }
        }
        for (let i = 0; i < rows; i++) {
          rimLag![side][i] = (raw[Math.max(0, i - 1)] + raw[i] * 2 + raw[Math.min(rows - 1, i + 1)]) / 4;
        }
      }
      continue;
    }

    // Sized for every quad up front (bore apertures only drop some), then cut to the triangles written
    const extIndices = new Uint32Array((numRowsExt - 1) * (totalCols - 1) * 6);
    let extIndexCount = 0;
    for (let r = 0; r < numRowsExt - 1; r++) {
      for (let c = 0; c < totalCols - 1; c++) {
        const a = r * totalCols + c;
        const b = a + 1;
        const d = (r + 1) * totalCols + c;
        const e = d + 1;
        if (isQuadInBoreAperture(positions, trailInfos, a, b, d, e)) continue;
        // Mountain ranges are cut along each quad's shorter diagonal: with a fixed one, every ridge that crosses the
        // grid at a slant comes out as a row of pickets
        const flip = isMountain && (c < outerRidgeCols || c >= totalCols - 1 - outerRidgeCols) && vertDist2(positions, a, e) < vertDist2(positions, b, d);
        extIndices[extIndexCount] = a;
        extIndices[extIndexCount + 1] = b;
        extIndices[extIndexCount + 2] = flip ? e : d;
        extIndices[extIndexCount + 3] = flip ? a : b;
        extIndices[extIndexCount + 4] = e;
        extIndices[extIndexCount + 5] = d;
        extIndexCount += 6;
      }
    }
    const indices = extIndices.subarray(0, extIndexCount);

    pendingChunks.push({ sStart, sEnd, numRows, positions, trailInfos, geoMetas, wallMetas, uvs, indices, rowCover });
    onProgress?.(
      0.08 + ((ci + 1) / Math.max(1, chunkSpecs.length)) * 0.40,
      'SCULPTING CANYON TERRAIN',
      `CHUNK ${ci + 1} / ${chunkSpecs.length}`
    );
  }

  onProgress?.(0.49, 'BUILDING ELEVATION MAP');
  // Build the DEM grid (420x720 for a 2.3 km run) & bake macro canyon shadows + an RGBA16F GPU probe texture
  let minX = Infinity,
    maxX = -Infinity,
    minZ = Infinity,
    maxZ = -Infinity;
  // Where range rows crowd together, their heights still jitter against each other along the rim: even them out over
  // some 14 m of ground, across chunk borders too, leaving the rest of the wall alone.
  if (rimLag) {
    const rows: { p: Float32Array; r: number }[] = [];
    pendingChunks.forEach((ch, ci) => {
      for (let r = ci === 0 ? 0 : 1; r <= ch.numRows; r++) {
        // A chunk's last row is the next one's first
        if (r === ch.numRows && ci < pendingChunks.length - 1) continue;
        rows.push({ p: ch.positions, r });
      }
      if (ci === pendingChunks.length - 1) rows.push({ p: ch.positions, r: ch.numRows + 1 });
    });
    const reach = outerRidgeCols + 6;
    const smoothed = new Float32Array(rows.length);
    for (let n = 0; n < reach * 2; n++) {
      const k = n % reach;
      const c = n < reach ? k : totalCols - 1 - k;
      const blend = k < outerRidgeCols ? 1 : 1 - (k - outerRidgeCols + 1) / 7;
      for (let i = 0; i < rows.length; i++) {
        const v = (rows[i].r * totalCols + c) * 3;
        const P = rows[i].p;
        let sum = 0;
        let wt = 0;
        for (let j = Math.max(0, i - 8); j <= Math.min(rows.length - 1, i + 8); j++) {
          const q = (rows[j].r * totalCols + c) * 3;
          const Q = rows[j].p;
          const dx = Q[q] - P[v];
          const dz = Q[q + 2] - P[v + 2];
          const w = Math.exp(-(dx * dx + dz * dz) / 200);
          sum += Q[q + 1] * w;
          wt += w;
        }
        smoothed[i] = P[v + 1] + (sum / wt - P[v + 1]) * blend;
      }
      for (let i = 0; i < rows.length; i++) rows[i].p[(rows[i].r * totalCols + c) * 3 + 1] = smoothed[i];
      // The shared border row, and the skirt rows on both sides of it
      for (let ci = 0; ci + 1 < pendingChunks.length; ci++) {
        const A = pendingChunks[ci];
        const B = pendingChunks[ci + 1];
        const y = (r: number) => (r * totalCols + c) * 3 + 1;
        A.positions[y(A.numRows)] = B.positions[y(1)];
        A.positions[y(A.numRows + 1)] = B.positions[y(2)];
        B.positions[y(0)] = A.positions[y(A.numRows - 1)];
      }
    }
  }

  for (const ch of pendingChunks) {
    const pos = ch.positions;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i];
      const z = pos[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  const spanX = Math.max(1, maxX - minX);
  const spanZ = Math.max(1, maxZ - minZ);
  // Longer runs get more rows, so shadows stay equally sharp
  const stretch = Math.max(1, Math.min(1.7, spanZ / 3000));
  const gw = mobileLite ? 250 : 420;
  const gh = Math.round((mobileLite ? 430 : 720) * stretch);
  const invSpanX = (gw - 1) / spanX;
  const invSpanZ = (gh - 1) / spanZ;
  const dem = new Float32Array(gw * gh);
  dem.fill(-9999);

  // Rasterize column spans & coarse row bands into the DEM so wide plateau steps (123..195m) never leave -9999 voids!
  const splatSeg = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
    const gx0 = (x0 - minX) * invSpanX;
    const gz0 = (z0 - minZ) * invSpanZ;
    const gx1 = (x1 - minX) * invSpanX;
    const gz1 = (z1 - minZ) * invSpanZ;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(gx1 - gx0), Math.abs(gz1 - gz0))));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const ix = Math.max(0, Math.min(gw - 1, Math.round(gx0 + (gx1 - gx0) * t)));
      const iz = Math.max(0, Math.min(gh - 1, Math.round(gz0 + (gz1 - gz0) * t)));
      const y = y0 + (y1 - y0) * t;
      const cell = iz * gw + ix;
      if (y > dem[cell]) dem[cell] = y;
    }
  };
  for (const ch of pendingChunks) {
    const pos = ch.positions;
    const rows = ch.numRows + 2;
    for (let r = 0; r < rows; r++) {
      const rowBase = r * totalCols;
      for (let c = 0; c < totalCols - 1; c++) {
        const i0 = (rowBase + c) * 3;
        const i1 = (rowBase + c + 1) * 3;
        splatSeg(pos[i0], pos[i0 + 1], pos[i0 + 2], pos[i1], pos[i1 + 1], pos[i1 + 2]);
      }
      if (r < rows - 1) {
        const nextBase = (r + 1) * totalCols;
        for (let c = 0; c < totalCols; c += 2) {
          const i0 = (rowBase + c) * 3;
          const i1 = (nextBase + c) * 3;
          const dx = Math.abs(pos[i1] - pos[i0]) * invSpanX;
          const dz = Math.abs(pos[i1 + 2] - pos[i0 + 2]) * invSpanZ;
          if (dx > 1.2 || dz > 1.2) {
            splatSeg(pos[i0], pos[i0 + 1], pos[i0 + 2], pos[i1], pos[i1 + 1], pos[i1 + 2]);
          }
        }
      }
    }
  }

  // One 3x3 max pass closes splat gaps between columns. A second pass fattened every wall by another cell
  // (5-12 m), so sunlit cliff faces shadowed themselves in the bake and shadow edges sat past the cliff edges.
  const temp = new Float32Array(gw * gh);
  let maxDemY = -9999;
  for (let pass = 0; pass < DEM_DILATE_PASSES; pass++) {
    for (let z = 0; z < gh; z++) {
      const z0 = Math.max(0, z - 1);
      const z1 = Math.min(gh - 1, z + 1);
      for (let x = 0; x < gw; x++) {
        const x0 = Math.max(0, x - 1);
        const x1 = Math.min(gw - 1, x + 1);
        let m = dem[z * gw + x];
        for (let nz = z0; nz <= z1; nz++) {
          const row = nz * gw;
          for (let nx = x0; nx <= x1; nx++) {
            const v = dem[row + nx];
            if (v > m) m = v;
          }
        }
        temp[z * gw + x] = m;
        if (pass === DEM_DILATE_PASSES - 1 && m > maxDemY) maxDemY = m;
      }
    }
    dem.set(temp);
  }

  const demGrid: DemGridPayload = { dem, gw, gh, minX, minZ, spanX, spanZ, maxDemY };
  const sunDir = effTheme.sunDir;
  const evalLighting = createMacroLightingSamplerFromDem(demGrid, sunDir, mobileLite);

  onProgress?.(0.56, 'BAKING CANYON SHADOWS', `CHUNK 1 / ${pendingChunks.length}`);
  for (let chIdx = 0; chIdx < pendingChunks.length; chIdx++) {
    const ch = pendingChunks[chIdx];
    const pos = ch.positions;
    const meta = ch.geoMetas;
    const vStart = totalCols;
    const vEnd = (ch.numRows + 1) * totalCols;
    for (let v = vStart; v < vEnd; v++) {
      const lit = evalLighting(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]);
      meta[v * 3 + 1] = lit.shadowDeficit;
      meta[v * 3 + 2] = lit.skyDeficit;
    }
    const wm = ch.wallMetas;
    for (const { cover, from, to } of ch.rowCover) {
      for (let v = Math.max(vStart, from); v < Math.min(vEnd, to); v++) {
        meta[v * 3 + 1] = Math.max(meta[v * 3 + 1], cover * 0.86);
        meta[v * 3 + 2] = Math.max(meta[v * 3 + 2], cover * TUNNEL_DARKNESS);
        // No varnish, seeps or rim bleaching under a roof
        const keep = 1 - cover;
        wm[v * 4] = Math.round(wm[v * 4] * keep);
        wm[v * 4 + 2] = Math.round(wm[v * 4 + 2] * keep);
        wm[v * 4 + 3] = Math.round(255 - (255 - wm[v * 4 + 3]) * keep);
      }
    }
    onProgress?.(
      0.56 + ((chIdx + 1) / Math.max(1, pendingChunks.length)) * 0.22,
      'BAKING CANYON SHADOWS',
      `CHUNK ${chIdx + 1} / ${pendingChunks.length}`
    );
  }

  onProgress?.(0.79, 'BAKING LIGHTING PROBES');
  // Bake RGBA16F GPU Macro Shadow-Ceiling & Horizon-Elevation Probe Grid
  const sampleDem = (wx: number, wz: number): number => {
    const fx = (wx - minX) * invSpanX;
    const fz = (wz - minZ) * invSpanZ;
    if (fx < 0 || fx >= gw - 1 || fz < 0 || fz >= gh - 1) return -9999;
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const i00 = dem[z0 * gw + x0];
    const i10 = dem[z0 * gw + x0 + 1];
    const i01 = dem[(z0 + 1) * gw + x0];
    const i11 = dem[(z0 + 1) * gw + x0 + 1];
    const a = i00 + (i10 - i00) * tx;
    const b = i01 + (i11 - i01) * tx;
    return a + (b - a) * tz;
  };

  const pw = mobileLite ? 96 : 140;
  const ph = Math.round((mobileLite ? 164 : 240) * stretch);
  const probeHalf = new Uint16Array(pw * ph * 4);
  const toHalf = THREE.DataUtils.toHalfFloat;
  const halfOne = toHalf(1.0);
  const sx = sunDir.x;
  const sy = sunDir.y;
  const sz = sunDir.z;

  for (let pz = 0; pz < ph; pz++) {
    const wz = minZ + (pz / (ph - 1)) * spanZ;
    for (let px = 0; px < pw; px++) {
      const wx = minX + (px / (pw - 1)) * spanX;
      let bestTopY = -9999;
      let bestInvW = INV_MARCH_DENOM[5];
      for (let m = 5; m < 18; m++) {
        const t = MARCH_DISTS[m];
        const demY = sampleDem(wx + sx * t, wz + sz * t);
        if (demY > -900) {
          const topY = demY - sy * t;
          if (topY > bestTopY) {
            bestTopY = topY;
            bestInvW = INV_MARCH_DENOM[m];
          }
        }
      }

      let horizonSum = 0;
      let horizonCnt = 0;
      for (let a = 0; a < 8; a++) {
        const h = sampleDem(wx + AZ_DIRS[a][0] * 110, wz + AZ_DIRS[a][1] * 110);
        if (h > -900) {
          horizonSum += h;
          horizonCnt++;
        }
      }
      const meanHorizonY = horizonCnt > 0 ? horizonSum / horizonCnt : -999;
      const dst = (pz * pw + px) * 4;
      probeHalf[dst] = toHalf(Math.max(-500, Math.min(2000, bestTopY)));
      probeHalf[dst + 1] = toHalf(bestInvW);
      probeHalf[dst + 2] = toHalf(Math.max(-500, Math.min(2000, meanHorizonY)));
      probeHalf[dst + 3] = halfOne;
    }
  }

  // Stamp cave/tunnel/gallery/bore roof occlusion (minus skylight holes) into probeHalf so bikes, bandits, dust & ruins darken indoors!
  const fromHalf = THREE.DataUtils.fromHalfFloat;
  for (const zone of path.layout.tunnels) {
    const branch = zone.branch ?? 'main';
    const holes = zone.style === 'cave' || zone.style === 'hall' ? roofHoles(path, zone) : [];
    const holeHalf = 4.2;
    const roofStrength =
      zone.style === 'gallery' || zone.style === 'bore_gallery' ? 0.6 : zone.style === 'slot' ? 0.45 : 1.0;
    const hall = zone.style === 'hall' ? path.hallAt((zone.sStart + zone.sEnd) * 0.5) : null;
    for (let s = zone.sStart; s <= zone.sEnd; s += 2.5) {
      const cover = path.tunnelCover(s, branch);
      if (cover <= 0.02) continue;
      if (holes.some((hs) => Math.abs(s - hs) < holeHalf)) continue;
      const ps = path.samplePath(s, branch);
      const latSpan = hall ? hall.cavernHalfWidth : ps.halfWidth + 2.5;
      for (let d = -latSpan; d <= latSpan; d += hall ? 4.0 : 2.5) {
        const wx = ps.trailPos.x + ps.right2D.x * d;
        const wz = ps.trailPos.z + ps.right2D.z * d;
        const px = Math.round(((wx - minX) / spanX) * (pw - 1));
        const pz = Math.round(((wz - minZ) / spanZ) * (ph - 1));
        if (px < 0 || px >= pw || pz < 0 || pz >= ph) continue;
        const dst = (pz * pw + px) * 4;
        const curTop = fromHalf(probeHalf[dst]);
        const curSky = fromHalf(probeHalf[dst + 2]);
        const roofTop = ps.ledgeY + 24 * cover * roofStrength;
        const roofSky = ps.ledgeY + 135 * cover * roofStrength;
        if (roofTop > curTop) {
          probeHalf[dst] = toHalf(Math.min(2000, roofTop));
          probeHalf[dst + 1] = toHalf(0.08);
        }
        if (roofSky > curSky) {
          probeHalf[dst + 2] = toHalf(Math.min(2000, roofSky));
        }
      }
    }
  }

  onProgress?.(0.85, 'BAKING BOUNCE LIGHT & NORMALS', `CHUNK 1 / ${pendingChunks.length}`);
  const bakeBounce = createBounceBaker(demGrid, sunDir, effTheme.sunLightIntensity / 4.1, true);

  // Compute seamless vertex normals & trim overlap skirts for all chunks
  const chunks: SerializedChunkPayload[] = [];
  for (let pcIdx = 0; pcIdx < pendingChunks.length; pcIdx++) {
    const pc = pendingChunks[pcIdx];
    const extNormals = computeIndexedVertexNormals(pc.positions, pc.indices);

    const trim = (arr: Float32Array, itemSize: number) =>
      arr.slice(totalCols * itemSize, (pc.numRows + 1) * totalCols * itemSize);

    const trimmedPos = trim(pc.positions, 3);
    const trimmedTrailInfos = trim(pc.trailInfos, 4);
    const triList = new Uint32Array((pc.numRows - 1) * (totalCols - 1) * 6);
    let triCount = 0;
    for (let r = 0; r < pc.numRows - 1; r++) {
      for (let c = 0; c < totalCols - 1; c++) {
        const a = r * totalCols + c;
        const b = a + 1;
        const d = (r + 1) * totalCols + c;
        const e = d + 1;
        if (isQuadInBoreAperture(trimmedPos, trimmedTrailInfos, a, b, d, e)) continue;
        triList[triCount] = a;
        triList[triCount + 1] = b;
        triList[triCount + 2] = d;
        triList[triCount + 3] = b;
        triList[triCount + 4] = e;
        triList[triCount + 5] = d;
        triCount += 6;
      }
    }
    // Its own buffer (the payload transfers it), exactly triCount long
    const idxArr = triList.slice(0, triCount);

    let cMinX = Infinity,
      cMaxX = -Infinity,
      cMinZ = Infinity,
      cMaxZ = -Infinity;
    for (let i = 0; i < trimmedPos.length; i += 3) {
      const vx = trimmedPos[i];
      const vz = trimmedPos[i + 2];
      if (vx < cMinX) cMinX = vx;
      if (vx > cMaxX) cMaxX = vx;
      if (vz < cMinZ) cMinZ = vz;
      if (vz > cMaxZ) cMaxZ = vz;
    }

    const bounce = bakeBounce(trimmedPos);
    // Suppress outdoor sunlit wall bounce under covered tunnels & caves so floors don't glow terracotta
    for (const { cover, from, to } of pc.rowCover) {
      const startV = Math.max(0, from - totalCols);
      const endV = Math.min(pc.numRows * totalCols, to - totalCols);
      const keep = Math.max(0, 1 - cover * 0.92);
      for (let v = startV; v < endV; v++) {
        bounce[v * 4 + 3] = Math.round(-127 + (bounce[v * 4 + 3] + 127) * keep);
      }
    }

    chunks.push({
      sStart: pc.sStart,
      sEnd: pc.sEnd,
      numRows: pc.numRows,
      totalCols,
      outerRidgeCols,
      farCols,
      minX: cMinX,
      maxX: cMaxX,
      minZ: cMinZ,
      maxZ: cMaxZ,
      positions: trimmedPos,
      normals: trim(extNormals, 3),
      trailInfos: trim(pc.trailInfos, 4),
      geoMetas: trim(pc.geoMetas, 3),
      wallMetas: pc.wallMetas.slice(totalCols * 4, (pc.numRows + 1) * totalCols * 4),
      bounce,
      uvs: trim(pc.uvs, 2),
      indices: idxArr,
    });
    onProgress?.(
      0.85 + ((pcIdx + 1) / Math.max(1, pendingChunks.length)) * 0.14,
      'BAKING BOUNCE LIGHT & NORMALS',
      `CHUNK ${pcIdx + 1} / ${pendingChunks.length}`
    );
  }

  onProgress?.(1.0, 'TERRAIN READY');
  return {
    seed,
    chunks,
    riverProfiles,
    demGrid,
    probeData: {
      halfRgba: probeHalf,
      width: pw,
      height: ph,
      minX,
      minZ,
      invSpanX: 1.0 / spanX,
      invSpanZ: 1.0 / spanZ,
    },
  };
}
