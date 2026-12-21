/**
 * Lathe profile of a far horizon butte (three.js- and DOM-free; `CanyonGenerator.buildHorizonMesas` turns it into a
 * mesh). The butte is the seed's strata column standing alone: hard units rise as near-vertical cliffs, soft units
 * weather back into 34 deg aprons under the cliff above, and a concave debris skirt covers the foot. Rings sit on the
 * column's major contacts, two per edge, so the steps land on the same elevations as the colour bands the rock
 * shader draws from world height. Decorative only: nothing collides with it.
 */

/** One formation unit as the profile needs it (a `FormationUnit` fits). */
export interface ButteUnit {
  readonly t0: number;
  readonly hardness: number;
}

export interface ButteProfileOptions {
  /** Butte height (m), from its base at `baseY` to the cliff top of the cap. */
  readonly height: number;
  /** Radius of the old cylinder's base: the skirt's toe stays within `BUTTE_TOE_SCALE` of it. */
  readonly rBot: number;
  /** Radius at the top of the cap. */
  readonly rTop: number;
  /** Skirt height as a fraction of `height` (0.10-0.25). */
  readonly skirtFrac: number;
  /** World y of the butte's base. */
  readonly baseY: number;
  /** Strata dip offset (`computeStrataDipOffset`) at the butte's centre. */
  readonly dipCentre: number;
  /** Metres per unit strata coordinate: `max(180, path.strataMaxY)`. */
  readonly spanM: number;
  readonly formations: readonly ButteUnit[];
  /** Hardness at a strata coordinate (`StrataColumn.sampleFormationHardness`). */
  readonly hardnessAt: (strataT: number) => number;
  /** Per-butte hash seed for the cap partings. */
  readonly seed: number;
  /** Ring budget, skirt and cap rim included (the old cylinder had 27 rings). */
  readonly maxRings?: number;
}

export interface ButteProfile {
  /** Ring heights above the base (m, ascending; the first ring is buried below the base). */
  readonly y: Float64Array;
  /** Ring radii before elongation, fluting and joints. */
  readonly r: Float64Array;
  /** 0-1 per ring: how much the ring follows the strata dip (0 on the skirt, 1 on the stack). */
  readonly follow: Float64Array;
  /** 1 for rings on the cliff stack (joints apply), 0 on the skirt. */
  readonly stack: Float64Array;
  readonly skirtH: number;
  /** Number of contact rings placed (two per contact). */
  readonly contactRings: number;
}

/** The skirt's toe stays within this multiple of `rBot`. */
export const BUTTE_TOE_SCALE = 1.04;
/** A contact counts as major when the hardness steps by at least this much. */
const MAJOR_CONTACT = 0.25;
/** Half the spacing of the two rings that hold an edge (m). */
const EDGE_HALF = 2.0;
/** Retreat per metre of rise: soft aprons at 34 deg, hard cliffs at 88 deg. */
const APRON_RUN = 1 / Math.tan((34 * Math.PI) / 180);
const CLIFF_RUN = 1 / Math.tan((88 * Math.PI) / 180);
/** Aprons are steepened to fit no further than about 60 deg (0.39 x the 34 deg run) while the cap can still shrink. */
const APRON_MIN_K = 0.39;
/** Skirt: concave, 36 deg under the cliff foot easing to 17 deg at the toe. */
const SKIRT_BEND = 0.4;
const SKIRT_TOP_SLOPE = Math.tan((36 * Math.PI) / 180);
const TABLE_STEP = 2.0;
/**
 * Above the column's top the butte is all cap rock (the shader paints it the top unit's colour), so a 100-250 m cap
 * would stand as one smooth prism. Thin weak partings every 34-70 m (hashed) step it back like a massive sandstone.
 */
const PARTING_GAP_MIN = 34;
const PARTING_GAP_MAX = 70;
const PARTING_THICK = 10;
const PARTING_HARDNESS = 0.22;
/** Set-back of the cliff above a parting, as a fraction of the base radius (not squeezed with the aprons). */
const PARTING_SETBACK = 0.05;

function hash1(p: number): number {
  const s = Math.sin(p * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function buildButteProfile(o: ButteProfileOptions): ButteProfile {
  const H = o.height;
  const maxRings = Math.max(12, o.maxRings ?? 30);
  const skirtH = H * Math.max(0.08, Math.min(0.3, o.skirtFrac));
  const toeR = o.rBot * BUTTE_TOE_SCALE;
  // Skirt run: as wide as the slope wants, but at most 42% of the base radius and 45% of the toe-to-cap run, so the
  // cliff stack keeps room to step back.
  const skirtW = Math.max(
    1,
    Math.min((skirtH * (1 + SKIRT_BEND)) / SKIRT_TOP_SLOPE, o.rBot * 0.42, Math.max(0, toeR - o.rTop) * 0.45)
  );
  const footR = toeR - skirtW;
  const topR = Math.max(4, Math.min(o.rTop, footR * 0.95));
  const stAt = (yLocal: number): number => Math.max(0, Math.min(1, (yLocal + o.baseY + o.dipCentre) / o.spanM));
  // Column top (local y) and the cap partings above it
  const colTopY = o.spanM - o.dipCentre - o.baseY;
  const capH = o.formations.length ? o.formations[o.formations.length - 1].hardness : 0.9;
  const partings: number[] = [];
  for (let y = colTopY, k = 0; k < 16; k++) {
    y += PARTING_GAP_MIN + (PARTING_GAP_MAX - PARTING_GAP_MIN) * hash1(o.seed * 1.37 + k * 7.1);
    if (y > H - PARTING_GAP_MIN * 0.6) break;
    partings.push(y);
  }
  const inParting = (yLocal: number): boolean => {
    if (yLocal <= colTopY) return false;
    for (const py of partings) if (yLocal >= py - PARTING_THICK && yLocal < py) return true;
    return false;
  };

  // Retreat integral up the stack, split into cliff and apron parts so the aprons can be steepened to fit.
  const n = Math.max(2, Math.ceil((H - skirtH) / TABLE_STEP) + 1);
  const hard = new Float64Array(n);
  const soft = new Float64Array(n);
  const fixedRet = new Float64Array(n);
  const partRun = (o.rBot * PARTING_SETBACK) / PARTING_THICK;
  for (let i = 1; i < n; i++) {
    const y0 = skirtH + (i - 1) * TABLE_STEP;
    const y1 = Math.min(H, y0 + TABLE_STEP);
    const ym = (y0 + y1) * 0.5;
    const dy = y1 - y0;
    if (inParting(ym)) {
      hard[i] = hard[i - 1];
      soft[i] = soft[i - 1];
      fixedRet[i] = fixedRet[i - 1] + dy * partRun;
      continue;
    }
    const cliffW = smoothstep(0.35, 0.75, o.hardnessAt(stAt(ym)));
    hard[i] = hard[i - 1] + dy * CLIFF_RUN * cliffW;
    soft[i] = soft[i - 1] + dy * APRON_RUN * (1 - cliffW);
    fixedRet[i] = fixedRet[i - 1];
  }
  // Parting set-backs come off the top first (at most half the run), the rest is shared by cliffs and aprons.
  const kFixed = fixedRet[n - 1] > 1e-6 ? Math.min(1, ((footR - topR) * 0.5) / fixedRet[n - 1]) : 0;
  const avail = Math.max(0, footR - topR - fixedRet[n - 1] * kFixed);
  // The cap may shrink to 60% of its radius (and no less than 20% of the base) to keep the aprons <= ~60 deg.
  const availMax = Math.max(avail, footR - fixedRet[n - 1] * kFixed - Math.max(topR * 0.6, o.rBot * 0.2, 4));
  const hardTot = hard[n - 1];
  const softTot = soft[n - 1];
  // Cliffs keep their angle; the aprons steepen until the stack fits between foot and cap.
  const kHard = hardTot > avail * 0.5 ? (avail * 0.5) / Math.max(1e-6, hardTot) : 1;
  let kSoft = softTot > 1e-6 ? Math.min(1, Math.max(0, avail - hardTot * kHard) / softTot) : 0;
  if (softTot > 1e-6 && kSoft < APRON_MIN_K) {
    kSoft = Math.min(APRON_MIN_K, Math.max(0, availMax - hardTot * kHard) / softTot);
  }
  const stackR = (yLocal: number): number => {
    const f = Math.max(0, Math.min(n - 1, (yLocal - skirtH) / TABLE_STEP));
    const i0 = Math.floor(f);
    const i1 = Math.min(n - 1, i0 + 1);
    const a = f - i0;
    const ret =
      (hard[i0] + (hard[i1] - hard[i0]) * a) * kHard +
      (soft[i0] + (soft[i1] - soft[i0]) * a) * kSoft +
      (fixedRet[i0] + (fixedRet[i1] - fixedRet[i0]) * a) * kFixed;
    return footR - ret;
  };

  // Major contacts inside the stack, strongest first, as many as the ring budget takes.
  const contacts: { y: number; lo: number; hi: number; step: number }[] = [];
  for (let i = 1; i < o.formations.length; i++) {
    const step = Math.abs(o.formations[i].hardness - o.formations[i - 1].hardness);
    if (step < MAJOR_CONTACT) continue;
    const y = o.formations[i].t0 * o.spanM - o.dipCentre - o.baseY;
    if (y < skirtH + EDGE_HALF * 3 || y > H - EDGE_HALF * 3) continue;
    contacts.push({ y, lo: y - EDGE_HALF, hi: y + EDGE_HALF, step });
  }
  // A parting's edge is its top, where the cliff above overhangs the weak bed's apron
  for (const py of partings) {
    // A parting's rings hold both ends of its set-back, so it reads as a ledge rather than a slope; partings rank
    // first because the cap above the column has no other relief.
    if (py - PARTING_THICK > skirtH + EDGE_HALF * 3 && py < H - EDGE_HALF * 3) {
      contacts.push({ y: py - PARTING_THICK * 0.5, lo: py - PARTING_THICK, hi: py, step: 1 + capH - PARTING_HARDNESS });
    }
  }
  contacts.sort((a, b) => b.step - a.step);
  // Fixed rings: buried toe, 3 skirt rings, the cliff foot, cap edge and cap rim.
  const fixed = 7;
  const keep: { y: number; lo: number; hi: number; step: number }[] = [];
  const pairBudget = Math.max(0, Math.floor((maxRings - fixed) / 2));
  for (const c of contacts) {
    if (keep.length >= pairBudget) break;
    // A weaker contact closer than 8 m to a kept one shares its edge
    if (keep.some((k) => c.lo < k.hi + EDGE_HALF * 2 && c.hi > k.lo - EDGE_HALF * 2)) continue;
    keep.push(c);
  }
  const stackYs: number[] = [skirtH, H];
  for (const c of keep) stackYs.push(c.lo, c.hi);
  stackYs.sort((a, b) => a - b);
  // Spend the rest of the budget splitting the longest open spans, so tall cliffs still bend with the joints.
  let free = maxRings - fixed - keep.length * 2;
  while (free > 0) {
    let best = -1;
    let bestGap = 0;
    for (let i = 0; i + 1 < stackYs.length; i++) {
      const gap = stackYs[i + 1] - stackYs[i];
      if (gap > bestGap) {
        bestGap = gap;
        best = i;
      }
    }
    if (best < 0 || bestGap < 24) break;
    stackYs.splice(best + 1, 0, (stackYs[best] + stackYs[best + 1]) * 0.5);
    free--;
  }

  const ys: number[] = [];
  const rs: number[] = [];
  const follow: number[] = [];
  const stack: number[] = [];
  // Skirt: y = skirtH * (1 - u) * (1 - SKIRT_BEND * u), u = run from the foot / skirtW. Its toe slope stays >= 17 deg,
  // so it meets the plain at y = base + 2 at an angle rather than lying flat against it. One ring 5 m below the base.
  const toeSlope = (skirtH * (1 - SKIRT_BEND)) / Math.max(1, skirtW);
  ys.push(-5);
  rs.push(toeR + 5 / Math.max(0.2, toeSlope));
  follow.push(0);
  stack.push(0);
  for (const u of [1.0, 0.62, 0.3]) {
    ys.push(skirtH * (1 - u) * (1 - SKIRT_BEND * u));
    rs.push(footR + skirtW * u);
    follow.push(0);
    stack.push(0);
  }
  for (const y of stackYs) {
    ys.push(y);
    rs.push(stackR(y));
    follow.push(smoothstep(skirtH, skirtH + 30, y));
    stack.push(1);
  }
  // Cap rim: a slightly rounded lip a few metres in from the cliff edge.
  ys.push(H + 1.2);
  rs.push(stackR(H) * 0.94);
  follow.push(1);
  stack.push(1);

  return {
    y: Float64Array.from(ys),
    r: Float64Array.from(rs),
    follow: Float64Array.from(follow),
    stack: Float64Array.from(stack),
    skirtH,
    contactRings: keep.length * 2,
  };
}
