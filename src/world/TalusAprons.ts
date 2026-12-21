import type { FormationUnit } from './StrataProfile';

/**
 * Talus aprons under hard-over-soft contacts (no three.js, no DOM: the terrain worker imports it).
 *
 * A hard cliff unit sheds blocks onto the soft unit below it. The debris leans against the cliff foot at the
 * angle of repose and spills down over the soft slope until it meets it. In the kernel's wall profiles that is a
 * fill in front of the original surface: `x_new = x - fill`, where x is the horizontal distance into the wall
 * at a height. The fill is the smallest of three limits, each of which keeps the profile monotonic (no
 * overhang): the repose line through a point `cover` metres up the cliff face, a taper that takes 80 % of the
 * run left down to the apron's foot, and a cap.
 */

/** cot(34 deg): horizontal metres per metre of fall on the debris slope. */
export const TALUS_COT = 1 / Math.tan((34 * Math.PI) / 180);
/** The taper keeps `x_new` rising with height: it removes at most this share of the soft slope's own run. */
const TAPER_SHARE = 0.8;
/** Contacts weaker than this hardness step shed no apron. */
const MIN_STEP = 0.22;
/** The cliff unit must be at least this hard. */
const MIN_CLIFF_HARDNESS = 0.55;

export interface TalusContact {
  /** Contact height in metres up the strata column (strataT x spanM). */
  hM: number;
  /** Height of the hard cliff above the contact (consecutive hard units), metres. */
  capM: number;
  /** Thickness of the soft unit(s) below, metres. */
  softM: number;
  /** How far up the cliff face the apron leans, metres (before the gully swell). */
  coverM: number;
  /** Largest horizontal fill, metres (before the gully swell). */
  fillM: number;
  /** 0..1: hardness step across the contact. */
  strength: number;
}

/**
 * Hard-over-soft contacts of a column, lowest first. Pure function of the formations and the column span, so the
 * worker and the main thread agree.
 */
export function findTalusContacts(formations: readonly FormationUnit[], spanM: number): TalusContact[] {
  const units = formations.slice().sort((a, b) => a.t0 - b.t0);
  const out: TalusContact[] = [];
  for (let i = 1; i < units.length; i++) {
    const hard = units[i];
    const soft = units[i - 1];
    const step = hard.hardness - soft.hardness;
    if (hard.hardness < MIN_CLIFF_HARDNESS || step < MIN_STEP) continue;
    let capT = 0;
    for (let k = i; k < units.length && units[k].hardness >= MIN_CLIFF_HARDNESS; k++) capT += units[k].t1 - units[k].t0;
    let softT = 0;
    for (let k = i - 1; k >= 0 && units[k].hardness <= hard.hardness - MIN_STEP; k--) softT += units[k].t1 - units[k].t0;
    const capM = capT * spanM;
    const softM = softT * spanM;
    if (capM < 6 || softM < 4) continue;
    const strength = Math.min(1, step / 0.55);
    out.push({
      hM: hard.t0 * spanM,
      capM,
      softM,
      coverM: Math.min(0.12 * capM, 6),
      fillM: Math.min(0.45 * capM, 20) * (0.45 + 0.55 * strength),
      strength,
    });
  }
  return out;
}

/** Scratch result of `talusApronFill`: read it before the next call. */
export interface TalusFill {
  fill: number;
  /** 0..1 apron mask for the geoMetas talus channel. */
  mask: number;
  /**
   * Set by the caller to a value unique to the wall column being filled (or -1 for no caching): the profile at
   * each contact and at its apron's foot is then read once per column (when a vertex first falls in that
   * apron's reach) and reused down it, which also keeps them exactly constant along the column.
   */
  column: number;
  cachedColumn: number;
  posC: Float64Array;
  posBot: Float64Array;
}

const CACHE_SLOTS = 32;

export function createTalusFill(): TalusFill {
  return {
    fill: 0,
    mask: 0,
    column: -1,
    cachedColumn: -1,
    posC: new Float64Array(CACHE_SLOTS),
    posBot: new Float64Array(CACHE_SLOTS),
  };
}

/**
 * Apron fill at strata height `hM` of one wall column.
 *
 * `posAt(h)` is the column's horizontal profile (metres into the wall) at strata height h, `posHere` its value
 * at `hM`. `gully` (0..1) swells the apron into a cone under chutes and notches. Returns the largest fill over
 * the contacts in reach, written into `out`. No apron reaches below `floorM` (strata metres): the taper ends
 * there, so a wall's lower edge needs no fade that would undercut it.
 */
export function talusApronFill(
  contacts: readonly TalusContact[],
  hM: number,
  posHere: number,
  gully: number,
  posAt: (h: number) => number,
  out: TalusFill,
  floorM = -Infinity
): TalusFill {
  out.fill = 0;
  out.mask = 0;
  const g = Math.max(0, Math.min(1, gully));
  const cached = out.column >= 0 && contacts.length <= CACHE_SLOTS;
  if (cached && out.cachedColumn !== out.column) {
    out.cachedColumn = out.column;
    out.posC.fill(NaN);
  }
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i];
    const cover = c.coverM * (1 + 0.8 * g);
    if (hM > c.hM + cover) continue;
    const hBot = Math.max(floorM, c.hM - Math.min(c.softM, (c.coverM + c.fillM * 1.5) * (1 + 0.5 * g)));
    if (c.hM - hBot < 3 || hM <= hBot) continue;
    let posC: number;
    let posBot: number;
    if (cached && !Number.isNaN(out.posC[i])) {
      posC = out.posC[i];
      posBot = out.posBot[i];
    } else {
      posC = posAt(c.hM);
      posBot = posAt(hBot);
      if (cached) {
        out.posC[i] = posC;
        out.posBot[i] = posBot;
      }
    }
    const lineFill = posHere - posC + (c.hM + cover - hM) * TALUS_COT;
    if (lineFill <= 0) continue;
    // A share of the run left down to the apron's foot: x_new = 0.2 x + 0.8 x(foot), which rises with x.
    const taperFill = TAPER_SHARE * Math.max(0, posHere - posBot);
    const cap = c.fillM * (1 + 0.9 * g);
    const fill = Math.min(lineFill, taperFill, cap);
    if (fill > out.fill) {
      out.fill = fill;
      out.mask = Math.min(1, fill / 3.5) * (0.6 + 0.35 * c.strength);
    }
  }
  return out;
}
