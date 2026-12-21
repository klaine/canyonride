// Metric bed table for a strata column: the beds inside each formation, in metres.
//
// Three.js-free and DOM-free so the terrain worker can import it. The table is built
// from `hashSeed(`${seed}-beds`)` only (never the theme or path rng), so the worker and
// the main thread get the same beds from (column, seed, path.strataMaxY) without any
// new option, world-key entry or shift in existing rng draws. It never writes to the
// column: `hardnessLut` / `retreatLut` (geometry) are untouched.
//
// Height convention: every query takes `hM`, metres up the strata column, i.e.
// `y + computeStrataDipOffset(x, z)` clamped to [0, spanM], which is
// `computeStrataCoord(...) * spanM`. `spanM = max(180, strataMaxY)` is the same
// denominator `computeStrataCoord` divides by.

import { hashSeed, SeededRandom } from '../core/SeededRandom';
import type { FormationUnit } from './StrataProfile';

/** Units above this hardness are massive cliff-formers (few thick beds, weak partings). */
export const BED_MASSIVE_HARDNESS = 0.75;
/** Units below this hardness are thin-bedded slope-formers. */
export const BED_THIN_HARDNESS = 0.45;

/** Bed thickness bounds in metres per regime (a bed that fills a whole short segment may be thinner). */
export const BED_MASSIVE_RANGE = [5, 30] as const;
export const BED_THIN_RANGE = [0.3, 3] as const;
export const BED_CYCLIC_THICK_RANGE = [3, 9] as const;
export const BED_CYCLIC_THIN_RANGE = [0.5, 2.5] as const;
export const BED_MARKER_RANGE = [0.5, 2.5] as const;

/** A bed's top is a lip when it is at least this hard and this much harder than the bed above. */
export const BED_LIP_MIN_HARDNESS = 0.6;
export const BED_LIP_CONTRAST = 0.2;

export const BedRegime = {
  massive: 0,
  thin: 1,
  cyclicThick: 2,
  cyclicThin: 3,
  marker: 4,
} as const;
export type BedRegimeId = (typeof BedRegime)[keyof typeof BedRegime];

export interface BedTable {
  readonly seed: string;
  /** 0 is the canonical row geometry uses; rows > 0 are lateral facies variants. */
  readonly row: number;
  /** Metres per unit of strata coordinate: `max(180, strataMaxY)`. */
  readonly spanM: number;
  readonly count: number;
  /** Bed i spans [bottom, top). bottom[i + 1] === top[i] exactly; bed 0 starts at 0, the last ends at 1 / spanM. */
  readonly bottomT: Float64Array;
  readonly topT: Float64Array;
  readonly bottomM: Float64Array;
  readonly topM: Float64Array;
  readonly thickM: Float64Array;
  /** Bed hardness: its formation's hardness plus a small per-bed offset (cyclic pairs +-0.12). */
  readonly hardness: Float32Array;
  /** Brightness offset, multiply rgb by (1 + toneValue). About +-3-6%, markers about +-10-14%. */
  readonly toneValue: Float32Array;
  /** Hue offset along iron-stained (+) / bleached (-): r *= 1 + toneWarm, b *= 1 - toneWarm. */
  readonly toneWarm: Float32Array;
  /** Strength of the bed's TOP contact: |hardness[i] - hardness[i + 1]|, 0 for the last bed. */
  readonly contactStrength: Float32Array;
  /** 1 when the bed's top is a lip: a hard bed under a softer one (or the hard column top). */
  readonly lipTop: Uint8Array;
  /** 1 when the bed is hard and sits on a softer bed: its base overhangs (undercut). */
  readonly hardOverSoft: Uint8Array;
  /** Index into column.formations. */
  readonly formation: Uint16Array;
  readonly regime: Uint8Array;
  /** 1 for the seed's 1-3 marker beds (same formation and relative place in every row). */
  readonly marker: Uint8Array;
  /** Metres of the nearest lip at or above this bed's top (its own top if lipTop), Infinity if none. */
  readonly nextLipM: Float64Array;
  /** Formation boundaries in strata coordinate (length formations + 1, from 0 to 1); identical in every row. */
  readonly formationT: Float64Array;
}

/** Reusable result of `queryBedInto` (one per call site; the next call overwrites it). */
export interface BedQuery {
  index: number;
  /** 0 at the bed's base, 1 at its top. */
  phase: number;
  thicknessM: number;
  hardness: number;
  /** Metres to the nearest bed contact (column ends are not contacts). */
  contactDistM: number;
  /** Strength of that nearest contact. */
  contactStrength: number;
  /** True when the nearest contact is the bed's top. */
  contactAbove: boolean;
  /** Metres below the nearest lip at or above hM, Infinity if none. */
  depthBelowLipM: number;
}

export function createBedQuery(): BedQuery {
  return {
    index: 0,
    phase: 0,
    thicknessM: 0,
    hardness: 0,
    contactDistM: Infinity,
    contactStrength: 0,
    contactAbove: false,
    depthBelowLipM: Infinity,
  };
}

interface BedSpec {
  lo: number;
  hi: number;
  median: number;
  sigma: number;
  regime: BedRegimeId;
}

interface DraftBed {
  thick: number;
  regime: BedRegimeId;
  formation: number;
  marker: boolean;
  markerKind: number;
}

interface MarkerPlan {
  formation: number;
  /** Relative place of the marker's base inside its unit before the row warp, 0..1. */
  place: number;
  thick: number;
  /** 0 = pale ash (soft, bright), 1 = dark chert (hard, dark). */
  kind: number;
  toneMag: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function gaussian(rng: SeededRandom): number {
  const u1 = Math.max(1e-12, rng.next());
  const u2 = rng.next();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function regimeOf(hardness: number): 'massive' | 'thin' | 'cyclic' {
  if (hardness > BED_MASSIVE_HARDNESS) return 'massive';
  if (hardness < BED_THIN_HARDNESS) return 'thin';
  return 'cyclic';
}

function specsFor(kind: 'massive' | 'thin' | 'cyclic', medianScale: number): BedSpec[] {
  if (kind === 'massive') {
    return [{ lo: BED_MASSIVE_RANGE[0], hi: BED_MASSIVE_RANGE[1], median: 10 * medianScale, sigma: 0.5, regime: BedRegime.massive }];
  }
  if (kind === 'thin') {
    return [{ lo: BED_THIN_RANGE[0], hi: BED_THIN_RANGE[1], median: 0.9 * medianScale, sigma: 0.6, regime: BedRegime.thin }];
  }
  return [
    { lo: BED_CYCLIC_THICK_RANGE[0], hi: BED_CYCLIC_THICK_RANGE[1], median: 5.2 * medianScale, sigma: 0.3, regime: BedRegime.cyclicThick },
    { lo: BED_CYCLIC_THIN_RANGE[0], hi: BED_CYCLIC_THIN_RANGE[1], median: 1.2 * medianScale, sigma: 0.35, regime: BedRegime.cyclicThin },
  ];
}

/**
 * Splits a segment of `h` metres into beds whose thicknesses are lognormal draws, held
 * inside their regime's bounds, that add up to exactly `h`. Cyclic specs alternate.
 */
function fillSegment(
  h: number,
  kind: 'massive' | 'thin' | 'cyclic',
  medianScale: number,
  formation: number,
  rng: SeededRandom,
  out: DraftBed[]
): void {
  if (!(h > 1e-9)) return;
  const specs = specsFor(kind, medianScale);
  const phase0 = specs.length > 1 && rng.next() < 0.5 ? 1 : 0;
  let meanMedian = 0;
  for (const s of specs) meanMedian += s.median;
  meanMedian /= specs.length;

  const specAt = (k: number, phase: number): BedSpec => specs[(k + phase) % specs.length];
  const feasible = (n: number, phase: number): boolean => {
    let lo = 0;
    let hi = 0;
    for (let k = 0; k < n; k++) {
      const s = specAt(k, phase);
      lo += s.lo;
      hi += s.hi;
    }
    return lo <= h + 1e-9 && h <= hi + 1e-9;
  };

  const n0 = Math.max(1, Math.round(h / meanMedian));
  let n = 0;
  let phase = phase0;
  for (let step = 0; step < 4096 && n === 0; step++) {
    const cand = step === 0 ? n0 : n0 + (step % 2 === 1 ? (step + 1) >> 1 : -(step >> 1));
    if (cand < 1) continue;
    if (feasible(cand, phase0)) {
      n = cand;
      phase = phase0;
    } else if (specs.length > 1 && feasible(cand, 1 - phase0)) {
      n = cand;
      phase = 1 - phase0;
    }
  }
  if (n === 0) {
    // Shorter than the thinnest allowed bed: the whole segment is one bed.
    out.push({ thick: h, regime: specAt(0, h < specs[0].lo && specs.length > 1 ? 1 : phase).regime, formation, marker: false, markerKind: 0 });
    return;
  }

  const t: number[] = [];
  const lo: number[] = [];
  const hi: number[] = [];
  for (let k = 0; k < n; k++) {
    const s = specAt(k, phase);
    t.push(clamp(s.median * Math.exp(s.sigma * gaussian(rng)), s.lo, s.hi));
    lo.push(s.lo);
    hi.push(s.hi);
  }
  // Proportional fit with clamping: scale the free beds to fill h, pin any that leave
  // their bounds, repeat. Pins only ever go one way, so this ends within n passes.
  const pinned = new Array<boolean>(n).fill(false);
  for (let pass = 0; pass <= n; pass++) {
    let fixedSum = 0;
    let freeSum = 0;
    for (let k = 0; k < n; k++) {
      if (pinned[k]) fixedSum += t[k];
      else freeSum += t[k];
    }
    if (freeSum <= 0) break;
    const scale = (h - fixedSum) / freeSum;
    let changed = false;
    for (let k = 0; k < n; k++) {
      if (pinned[k]) continue;
      const v = t[k] * scale;
      if (v < lo[k]) {
        t[k] = lo[k];
        pinned[k] = true;
        changed = true;
      } else if (v > hi[k]) {
        t[k] = hi[k];
        pinned[k] = true;
        changed = true;
      } else {
        t[k] = v;
      }
    }
    if (!changed) break;
  }
  for (let k = 0; k < n; k++) {
    out.push({ thick: t[k], regime: specAt(k, phase).regime, formation, marker: false, markerKind: 0 });
  }
}

function minBedOf(kind: 'massive' | 'thin' | 'cyclic'): number {
  return kind === 'massive' ? BED_MASSIVE_RANGE[0] : kind === 'thin' ? BED_THIN_RANGE[0] : BED_CYCLIC_THIN_RANGE[0];
}

/** Seed-level marker beds: the same formation, kind and relative place in every row. */
function planMarkers(formations: readonly FormationUnit[], bounds: Float64Array, spanM: number, seed: string): MarkerPlan[] {
  const rng = new SeededRandom(hashSeed(`${seed}-beds-markers`));
  const count = 1 + Math.min(2, Math.floor(rng.next() * 3));
  const plans: MarkerPlan[] = [];
  const weights: number[] = [];
  let total = 0;
  for (let f = 0; f < formations.length; f++) {
    const h = (bounds[f + 1] - bounds[f]) * spanM;
    const w = h >= BED_MARKER_RANGE[1] * 2 ? h * (regimeOf(formations[f].hardness) === 'massive' ? 0.3 : 1) : 0;
    weights.push(w);
    total += w;
  }
  for (let m = 0; m < count && total > 0; m++) {
    let r = rng.next() * total;
    let f = 0;
    for (; f < weights.length - 1; f++) {
      if (r < weights[f]) break;
      r -= weights[f];
    }
    const place = rng.range(0.15, 0.85);
    const thick = rng.range(BED_MARKER_RANGE[0], BED_MARKER_RANGE[1]);
    const kind = rng.next() < 0.5 ? 0 : 1;
    const toneMag = rng.range(0.1, 0.14);
    if (weights[f] <= 0) continue;
    plans.push({ formation: f, place, thick, kind, toneMag });
    // One marker per formation.
    total -= weights[f];
    weights[f] = 0;
  }
  return plans;
}

/**
 * Builds the metric bed table for `column` (only `formations` is read).
 * Deterministic from (formations, seed, strataMaxY, row). Formation boundaries are bed
 * contacts and identical in every row; each row draws its own beds inside them, with a
 * +-15% per-unit thickness scale and a +-6% per-unit tone drift for rows > 0.
 */
export function createBedTable(
  column: { readonly formations: readonly FormationUnit[] },
  seed: string,
  strataMaxY: number,
  row = 0
): BedTable {
  const formations = column.formations;
  const nF = formations.length;
  const spanM = Math.max(180, strataMaxY);

  const bounds = new Float64Array(nF + 1);
  bounds[0] = 0;
  for (let f = 0; f < nF; f++) {
    bounds[f + 1] = f === nF - 1 ? 1 : Math.min(1, Math.max(bounds[f], formations[f].t1));
  }

  const base = hashSeed(`${seed}-beds`);
  const rng = new SeededRandom(row === 0 ? base : hashSeed(`${seed}-beds-row${row}`));
  const markers = planMarkers(formations, bounds, spanM, seed);

  const drafts: DraftBed[] = [];
  const unitDriftValue = new Float32Array(nF);
  const unitDriftWarm = new Float32Array(nF);
  for (let f = 0; f < nF; f++) {
    const kind = regimeOf(formations[f].hardness);
    // Facies remap: rows > 0 get their own thickness scale, place warp and tone drift per unit.
    const medianScale = row === 0 ? 1 : rng.range(0.85, 1.15);
    const warpA = row === 0 ? 0 : rng.range(-0.15, 0.15);
    if (row !== 0) {
      unitDriftValue[f] = rng.range(-0.06, 0.06);
      unitDriftWarm[f] = rng.range(-0.04, 0.04);
    }
    const h = (bounds[f + 1] - bounds[f]) * spanM;
    let marker: MarkerPlan | undefined;
    for (const m of markers) if (m.formation === f) marker = m;
    if (!marker || h < marker.thick * 2) {
      fillSegment(h, kind, medianScale, f, rng, drafts);
      continue;
    }
    const minBed = minBedOf(kind);
    const p = marker.place + warpA * marker.place * (1 - marker.place);
    let below = p * (h - marker.thick);
    let above = h - marker.thick - below;
    if (below < minBed) {
      above += below;
      below = 0;
    } else if (above < minBed) {
      below += above;
      above = 0;
    }
    fillSegment(below, kind, medianScale, f, rng, drafts);
    drafts.push({ thick: marker.thick, regime: BedRegime.marker, formation: f, marker: true, markerKind: marker.kind });
    fillSegment(above, kind, medianScale, f, rng, drafts);
  }

  const count = drafts.length;
  const bottomT = new Float64Array(count);
  const topT = new Float64Array(count);
  const bottomM = new Float64Array(count);
  const topM = new Float64Array(count);
  const thickM = new Float64Array(count);
  const hardness = new Float32Array(count);
  const toneValue = new Float32Array(count);
  const toneWarm = new Float32Array(count);
  const contactStrength = new Float32Array(count);
  const lipTop = new Uint8Array(count);
  const hardOverSoft = new Uint8Array(count);
  const formation = new Uint16Array(count);
  const regime = new Uint8Array(count);
  const marker = new Uint8Array(count);
  const nextLipM = new Float64Array(count);

  // Positions: accumulate inside each unit and pin every unit's last top to its boundary.
  let i = 0;
  let prevSign = rng.next() < 0.5 ? -1 : 1;
  for (let f = 0; f < nF; f++) {
    const unitBottomM = bounds[f] * spanM;
    let cursorM = unitBottomM;
    let cursorT = bounds[f];
    const unitHard = formations[f].hardness;
    while (i < count && drafts[i].formation === f) {
      const d = drafts[i];
      const last = i + 1 >= count || drafts[i + 1].formation !== f;
      bottomT[i] = cursorT;
      bottomM[i] = cursorM;
      if (last) {
        topT[i] = bounds[f + 1];
        topM[i] = bounds[f + 1] * spanM;
      } else {
        topM[i] = cursorM + d.thick;
        topT[i] = topM[i] / spanM;
      }
      thickM[i] = topM[i] - bottomM[i];
      cursorM = topM[i];
      cursorT = topT[i];

      formation[i] = f;
      regime[i] = d.regime;
      marker[i] = d.marker ? 1 : 0;

      let hard = unitHard;
      let value: number;
      let warm = rng.range(-0.03, 0.03);
      if (d.marker) {
        const plan = markers.find((m) => m.formation === f)!;
        hard = d.markerKind === 1 ? unitHard + 0.15 : unitHard - 0.1;
        value = d.markerKind === 1 ? -plan.toneMag : plan.toneMag;
        warm = d.markerKind === 1 ? 0.02 : -0.04;
      } else {
        // Neighbouring beds mostly alternate light / dark.
        const sign = rng.next() < 0.75 ? -prevSign : prevSign;
        prevSign = sign;
        if (d.regime === BedRegime.massive) {
          hard += rng.range(-0.04, 0.04);
          value = sign * rng.range(0.03, 0.045);
        } else if (d.regime === BedRegime.cyclicThick) {
          hard += 0.12 + rng.range(-0.03, 0.03);
          value = rng.range(0.03, 0.06);
        } else if (d.regime === BedRegime.cyclicThin) {
          hard += -0.12 + rng.range(-0.03, 0.03);
          value = -rng.range(0.03, 0.06);
        } else {
          hard += rng.range(-0.05, 0.05);
          value = sign * rng.range(0.03, 0.06);
        }
      }
      hardness[i] = clamp(hard, 0, 1);
      toneValue[i] = value + unitDriftValue[f];
      toneWarm[i] = warm + unitDriftWarm[f];
      i++;
    }
  }

  for (let k = 0; k < count; k++) {
    const above = k + 1 < count ? hardness[k + 1] : -1;
    contactStrength[k] = k + 1 < count ? Math.abs(hardness[k] - above) : 0;
    lipTop[k] =
      hardness[k] >= BED_LIP_MIN_HARDNESS && (k + 1 >= count || hardness[k] - above >= BED_LIP_CONTRAST) ? 1 : 0;
    hardOverSoft[k] =
      k > 0 && hardness[k] >= BED_LIP_MIN_HARDNESS && hardness[k] - hardness[k - 1] >= BED_LIP_CONTRAST ? 1 : 0;
  }
  let lip = Infinity;
  for (let k = count - 1; k >= 0; k--) {
    if (lipTop[k]) lip = topM[k];
    nextLipM[k] = lip;
  }

  return {
    seed,
    row,
    spanM,
    count,
    bottomT,
    topT,
    bottomM,
    topM,
    thickM,
    hardness,
    toneValue,
    toneWarm,
    contactStrength,
    lipTop,
    hardOverSoft,
    formation,
    regime,
    marker,
    nextLipM,
    formationT: bounds,
  };
}

function clampToColumn(table: BedTable, hM: number): number {
  return hM > 0 ? (hM < table.spanM ? hM : table.spanM) : 0;
}

/** Index of the bed containing `hM` (metres up the column; clamped to the column). Binary search, no allocation. */
export function bedIndexAt(table: BedTable, hM: number): number {
  const tops = table.topM;
  let hi = table.count - 1;
  if (!(hM > 0)) return 0;
  if (hM >= tops[hi]) return hi;
  let lo = 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid] <= hM) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Same as `bedIndexAt` for a strata coordinate t in [0, 1]. */
export function bedIndexAtT(table: BedTable, t: number): number {
  return bedIndexAt(table, t * table.spanM);
}

/** Metres from `hM` to the nearest bed contact (the column's bottom and top are not contacts). */
export function contactDistanceAt(table: BedTable, hM: number, index = bedIndexAt(table, hM)): number {
  const h = clampToColumn(table, hM);
  const dBelow = index > 0 ? h - table.bottomM[index] : Infinity;
  const dAbove = index < table.count - 1 ? table.topM[index] - h : Infinity;
  const d = dBelow < dAbove ? dBelow : dAbove;
  return d < 0 ? 0 : d;
}

/** Strength (hardness contrast) of the contact nearest `hM`, 0 if the table has a single bed. */
export function contactStrengthAt(table: BedTable, hM: number, index = bedIndexAt(table, hM)): number {
  const h = clampToColumn(table, hM);
  const dBelow = index > 0 ? h - table.bottomM[index] : Infinity;
  const dAbove = index < table.count - 1 ? table.topM[index] - h : Infinity;
  if (dBelow === Infinity && dAbove === Infinity) return 0;
  return dAbove <= dBelow ? table.contactStrength[index] : table.contactStrength[index - 1];
}

/** Thickness in metres of the bed containing `hM`. */
export function bedThicknessAt(table: BedTable, hM: number, index = bedIndexAt(table, hM)): number {
  return table.thickM[index];
}

/** Metres below the nearest hard-unit lip at or above `hM`; Infinity when no lip is above. */
export function depthBelowLipAt(table: BedTable, hM: number, index = bedIndexAt(table, hM)): number {
  const d = table.nextLipM[index] - clampToColumn(table, hM);
  return d < 0 ? 0 : d;
}

/** One binary search, every per-height quantity written into `out` (no allocation). */
export function queryBedInto(table: BedTable, hM: number, out: BedQuery): BedQuery {
  const i = bedIndexAt(table, hM);
  const bottom = table.bottomM[i];
  const thick = table.thickM[i];
  const h = clampToColumn(table, hM);
  out.index = i;
  out.thicknessM = thick;
  out.hardness = table.hardness[i];
  out.phase = thick > 0 ? clamp((h - bottom) / thick, 0, 1) : 0;
  const dBelow = i > 0 ? h - bottom : Infinity;
  const dAbove = i < table.count - 1 ? table.topM[i] - h : Infinity;
  if (dAbove <= dBelow) {
    out.contactAbove = dAbove !== Infinity;
    out.contactDistM = dAbove < 0 ? 0 : dAbove;
    out.contactStrength = dAbove === Infinity ? 0 : table.contactStrength[i];
  } else {
    out.contactAbove = false;
    out.contactDistM = dBelow < 0 ? 0 : dBelow;
    out.contactStrength = table.contactStrength[i - 1];
  }
  const lip = table.nextLipM[i] - h;
  out.depthBelowLipM = lip < 0 ? 0 : lip;
  return out;
}
