/**
 * Height and feature data for the per-biome rock detail map (`uBiomeRockDetail`), plus the tileable noise
 * helpers the procedural rock textures share. Free of three.js and the DOM so tests can run it headless.
 *
 * Every line pattern (beds, flutes, laminae, veins, foliation) is tileable but not periodic inside the tile:
 * spacings come from short lognormal width sequences normalised to the tile (`IrregularSeq`), never from a bare
 * `sin(v * k)` or `fract(v * k)`, so a wall does not show the same 0.4-2 m rhythm many times per tile.
 */
import type { CanyonBiomeId } from '../world/CanyonTheme';

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

export function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function periodicNoise2(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq;
  const y = v * freq;
  const ix0 = Math.floor(x);
  const iy0 = Math.floor(y);
  const fx = x - ix0;
  const fy = y - iy0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const wx0 = ((ix0 % freq) + freq) % freq;
  const wy0 = ((iy0 % freq) + freq) % freq;
  const wx1 = (wx0 + 1) % freq;
  const wy1 = (wy0 + 1) % freq;

  const n00 = hash2i(wx0, wy0, seed);
  const n10 = hash2i(wx1, wy0, seed);
  const n01 = hash2i(wx0, wy1, seed);
  const n11 = hash2i(wx1, wy1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

export function periodicFbm2(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = baseFreq;
  for (let i = 0; i < octaves; i++) {
    sum += amp * periodicNoise2(u, v, freq, seed + i * 31);
    norm += amp;
    freq *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Tileable periodic Worley / Voronoi cellular distance (returns F1, edge distance F2-F1, and cell hash)
 * for hexagonal basalt jointing, desiccated bentonite mud-cracks, and fractured cliff blocks.
 */
export function periodicWorley2(
  u: number,
  v: number,
  freqX: number,
  freqY: number,
  seed: number,
  jitter = 0.82
): { f1: number; edge: number; cellId: number } {
  const x = u * freqX;
  const y = v * freqY;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let d1 = 999;
  let d2 = 999;
  let bestId = 0;

  for (let oy = -1; oy <= 1; oy++) {
    const cy = iy + oy;
    const wy = ((cy % freqY) + freqY) % freqY;
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      const wx = ((cx % freqX) + freqX) % freqX;
      const hx = hash2i(wx, wy, seed);
      const hy = hash2i(wx, wy, seed + 173);
      // Offset every other row slightly so low-jitter cells pack into natural hexagonal basalt prisms
      const hexOff = (wy & 1) * 0.5 * (1 - jitter * 0.5);
      const px = cx + 0.5 + (hx - 0.5) * jitter + hexOff;
      const py = cy + 0.5 + (hy - 0.5) * jitter;
      const dx = px - x;
      const dy = py - y;
      const dist = Math.hypot(dx, dy);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
        bestId = hash2i(wx, wy, seed + 419);
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  return { f1: d1, edge: d2 - d1, cellId: bestId };
}

/**
 * A tile-periodic but irregular 1D sequence: `count` cells across one tile, widths lognormal (clamped to
 * 0.45-2.1x the mean) and normalised to sum to 1, each with its own hashed value. Replaces `v * count` phases.
 */
export interface IrregularSeq {
  readonly count: number;
  /** count + 1 ascending cell boundaries, bounds[0] = 0, bounds[count] = 1 */
  readonly bounds: Float64Array;
  /** per-cell hash in [0, 1) */
  readonly value: Float64Array;
}

export function createIrregularSeq(count: number, seed: number, sigma: number): IrregularSeq {
  const widths = new Float64Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    // Box-Muller normal from two hashes
    const a = Math.max(1e-7, hash2i(i, 0, seed));
    const b = hash2i(i, 1, seed);
    const g = Math.sqrt(-2 * Math.log(a)) * Math.cos(Math.PI * 2 * b);
    const w = Math.min(2.1, Math.max(0.45, Math.exp(sigma * g)));
    widths[i] = w;
    sum += w;
  }
  const bounds = new Float64Array(count + 1);
  const value = new Float64Array(count);
  let acc = 0;
  for (let i = 0; i < count; i++) {
    bounds[i] = acc / sum;
    acc += widths[i];
    value[i] = hash2i(i, 2, seed);
  }
  bounds[count] = 1;
  return { count, bounds, value };
}

/** Result of the last `seqAt` call (module scratch, so the per-texel loop does not allocate). */
export const seqHit = {
  /** cell index in [0, count) */
  index: 0,
  /** 0..1 across the cell */
  phase: 0,
  /** distance above the cell's lower boundary, in units of the mean cell width */
  local: 0,
  /** cell width in units of the mean cell width */
  width: 1,
  /** the cell's hash */
  value: 0,
  /**
   * Monotone irregular map of t with map(t + 1) = map(t) + count: use it wherever the old code had `t * count`
   * inside a periodic function (diagonal lines, sines).
   */
  map: 0,
};

export function seqAt(seq: IrregularSeq, t: number): typeof seqHit {
  const wraps = Math.floor(t);
  const tf = t - wraps;
  const b = seq.bounds;
  const n = seq.count;
  let i = Math.min(n - 1, Math.floor(tf * n));
  while (i > 0 && tf < b[i]) i--;
  while (i < n - 1 && tf >= b[i + 1]) i++;
  const w = b[i + 1] - b[i];
  const phase = Math.min(1, Math.max(0, (tf - b[i]) / w));
  seqHit.index = i;
  seqHit.phase = phase;
  seqHit.local = (tf - b[i]) * n;
  seqHit.width = w * n;
  seqHit.value = seq.value[i];
  seqHit.map = wraps * n + i + phase;
  return seqHit;
}

/** Monotone irregular stand-in for `t * seq.count` (see `seqHit.map`). */
function seqMap(seq: IrregularSeq, t: number): number {
  return seqAt(seq, t).map;
}

/**
 * Jittered lamina cells on an unbounded coordinate c, keyed by `n mod period` so the pattern still tiles when
 * one tile step moves c by a whole multiple of `period`. Writes the lamina's phase and hash into `lamHit`.
 */
const lamHit = { phase: 0, value: 0 };
function laminaKey(n: number, period: number): number {
  return ((n % period) + period) % period;
}
function laminaBound(n: number, period: number, seed: number, jitter: number): number {
  return n + (hash2i(laminaKey(n, period), 7, seed) - 0.5) * jitter;
}
function laminaAt(c: number, period: number, seed: number, jitter: number): typeof lamHit {
  let n = Math.floor(c);
  if (c < laminaBound(n, period, seed, jitter)) n -= 1;
  else if (c >= laminaBound(n + 1, period, seed, jitter)) n += 1;
  const b0 = laminaBound(n, period, seed, jitter);
  const b1 = laminaBound(n + 1, period, seed, jitter);
  lamHit.phase = Math.min(1, Math.max(0, (c - b0) / (b1 - b0)));
  lamHit.value = hash2i(laminaKey(n, period), 9, seed);
  return lamHit;
}

const VERMILION_SLOPES = [5, -5, 3, -4, 6, -3];

interface BiomeSeqs {
  a: IrregularSeq;
  b: IrregularSeq;
  c: IrregularSeq;
}

function biomeSeqs(biomeId: CanyonBiomeId): BiomeSeqs {
  switch (biomeId) {
    case 'black_gorge':
      // a: horizontal joints (5 per tile), b/c: the diagonal vein family in u (3) and v (2)
      return { a: createIrregularSeq(5, 7101, 0.55), b: createIrregularSeq(3, 7103, 0.5), c: createIrregularSeq(2, 7105, 0.5) };
    case 'vermilion':
      // a: cross-bed sets (3 per tile)
      return { a: createIrregularSeq(3, 7201, 0.5), b: createIrregularSeq(1, 7203, 0), c: createIrregularSeq(1, 7205, 0) };
    case 'bryce':
      // a: main flutes (14), b: fine flutes (29), c: chalky beds with undercuts (9)
      return { a: createIrregularSeq(14, 7301, 0.45), b: createIrregularSeq(29, 7303, 0.4), c: createIrregularSeq(9, 7305, 0.55) };
    case 'painted':
      // a: silt rills (10)
      return { a: createIrregularSeq(10, 7401, 0.5), b: createIrregularSeq(1, 7403, 0), c: createIrregularSeq(1, 7405, 0) };
    case 'marble':
      // a: scour bands (7), b: thin veins (15)
      return { a: createIrregularSeq(7, 7501, 0.5), b: createIrregularSeq(15, 7503, 0.5), c: createIrregularSeq(1, 7505, 0) };
    case 'alpine_gorge':
      // a: diagonal cleavage in v (3)
      return { a: createIrregularSeq(3, 7601, 0.5), b: createIrregularSeq(1, 7603, 0), c: createIrregularSeq(1, 7605, 0) };
    case 'himalaya':
      // a: foliation in v (6), b: leucogranite veins in v (3)
      return { a: createIrregularSeq(6, 7701, 0.5), b: createIrregularSeq(3, 7703, 0.5), c: createIrregularSeq(1, 7705, 0) };
    case 'kaibab':
    default:
      // a: sandstone beds (9), each jointed by `kaibabJoints`
      return { a: createIrregularSeq(9, 7801, 0.6), b: createIrregularSeq(1, 7803, 0), c: createIrregularSeq(1, 7805, 0) };
  }
}

/** Joint set of each of the 9 beds: neighbours that share one are cut by the same cracks, so it is not brickwork. */
const KAIBAB_JOINT_SET = [0, 0, 0, 1, 2, 2, 3, 3, 3];
const kaibabJointCache = new Map<number, IrregularSeq>();
/** Vertical joints of one Kaibab joint set: 3-7 blocks across the tile. */
function kaibabJoints(bed: number): IrregularSeq {
  let seq = kaibabJointCache.get(bed);
  if (!seq) {
    seq = createIrregularSeq(3 + Math.floor(hash2i(bed, 3, 7831) * 5), 7811 + bed * 17, 0.6);
    kaibabJointCache.set(bed, seq);
  }
  return seq;
}

const TAU = Math.PI * 2;

/**
 * Fills rows [yStart, yEnd) of a size x size tile: `height` (relief, 0..1) and `feature` (vein / joint / flute
 * mask, 0..1). Tileable in u and v; deterministic per biome and size.
 */
export function fillBiomeDetailRows(
  biomeId: CanyonBiomeId,
  size: number,
  height: Float32Array,
  feature: Float32Array,
  yStart: number,
  yEnd: number
): void {
  const hasMicroGrain = size >= 1024;
  const microAmp = biomeId === 'marble' || biomeId === 'painted' ? 0.036 : 0.056;
  const seqs = biomeSeqs(biomeId);
  for (let y = yStart; y < yEnd; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const nMacro = periodicFbm2(u, v, 4, 3, 211);
      const nMid = periodicFbm2(u, v, 12, 3, 433);
      const nFine = periodicFbm2(u, v, 32, 2, 719);
      const nMicro = hasMicroGrain ? (periodicNoise2(u, v, 96, 1031) - 0.5) * microAmp : 0.0;

      let h = 0.5;
      let feat = 0.0;

      switch (biomeId) {
        case 'black_gorge': {
          // Crisp sheared hexagonal basalt column joints + angular crystalline schist facets + diagonal quartz veins
          const col = periodicWorley2(u, v, 8, 2, 911, 0.36);
          const crack = 1.0 - smoothstep(0.02, 0.14, col.edge);
          const jointCoord = seqMap(seqs.a, v) + col.cellId * 1.7 + (nMacro - 0.5) * 0.18;
          const horzJoint = 1.0 - smoothstep(0.0, 0.07, Math.abs((((jointCoord % 1) + 1) % 1) - 0.5) * 2);
          const facet = 0.65 + (col.cellId - 0.5) * 0.34 + (nMid - 0.5) * 0.18;
          // Diagonal pegmatite / quartz dike seams: irregular spacing in both axes, in patches along their length
          const veinC = seqMap(seqs.b, u) + seqMap(seqs.c, v) + (nMacro - 0.5) * 0.65 + (nMid - 0.5) * 0.18;
          const veinCoord = ((veinC % 1) + 1) % 1;
          const veinGate = smoothstep(0.34, 0.62, periodicFbm2(u, v, 3, 2, 941));
          const quartzVein = (1.0 - smoothstep(0.015, 0.065, Math.abs(veinCoord - 0.5) * 2)) * veinGate;
          h = clamp01(facet - crack * 0.52 - horzJoint * 0.24 + (nFine - 0.5) * 0.12 + quartzVein * 0.10);
          feat = clamp01(quartzVein * 0.92 + (1.0 - crack) * 0.18 * (col.cellId > 0.62 ? 1.0 : 0.0));
          break;
        }

        case 'vermilion': {
          // Aeolian Navajo cross-bed sets of irregular thickness, each with its own foreset slope and laminae
          const tS = v + ((nMacro - 0.5) * 0.22) / 3;
          const set = seqAt(seqs.a, tS);
          const setLocal = set.local / 3; // tile units above the set base
          const dBound = Math.min(set.local, set.width - set.local) * 2;
          const setBound = 1.0 - smoothstep(0.0, 0.09, dBound);
          const slope = VERMILION_SLOPES[Math.min(VERMILION_SLOPES.length - 1, Math.floor(set.value * VERMILION_SLOPES.length))];
          const lamC = setLocal * 14 + slope * u + (nMacro - 0.5) * 1.2 + (nMid - 0.5) * 0.35;
          const lam = laminaAt(lamC, Math.abs(slope), 7207 + set.index * 13, 0.5);
          const lamAmp = 0.55 + 0.45 * lam.value;
          const laminae = 0.5 + 0.5 * lamAmp * Math.sin(lam.phase * TAU);
          const fineLam = 0.5 + 0.5 * Math.sin(lam.phase * TAU * 2 + 1.3);
          const pits = smoothstep(0.68, 0.92, nFine);
          h = clamp01(0.42 + laminae * 0.30 + fineLam * 0.12 - setBound * 0.28 - pits * 0.14 + (nMid - 0.5) * 0.16);
          feat = clamp01(laminae * 0.65 + setBound * 0.35);
          break;
        }

        case 'bryce': {
          // Vertical rain-fluted Claron limestone ribs of irregular width, chalky beds with undercuts, karst pits
          const bed = seqAt(seqs.c, v + ((nMacro - 0.5) * 0.42) / 9);
          const undercut = 1.0 - smoothstep(0.0, 0.18, bed.local);
          const fluteStr = 0.48 + 0.42 * bed.value;
          const fA = seqAt(seqs.a, u + ((nMacro - 0.5) * 0.85) / 14);
          const fluteA = Math.sin(fA.phase * TAU) * (0.7 + 0.45 * fA.value);
          const fB = seqAt(seqs.b, u + ((nMid - 0.5) * 0.65) / 29);
          const fluteB = Math.sin((fB.phase + 0.1) * TAU) * (0.6 + 0.6 * fB.value);
          const flutes = 0.5 + (0.34 * fluteA + 0.16 * fluteB) * fluteStr;
          const chalkPit = smoothstep(0.64, 0.88, nFine);
          // Undercut AO weight roughly halved (0.34 -> 0.18): the strata own bedding
          h = clamp01(0.40 + flutes * 0.36 - undercut * 0.18 - chalkPit * 0.12 + (nMid - 0.5) * 0.14);
          feat = clamp01(smoothstep(0.48, 0.84, flutes) * 0.72 + (1.0 - undercut) * 0.22);
          break;
        }

        case 'painted': {
          // Desiccated polygonal Voronoi bentonite mud-cracks ("popcorn clay") + soft powdery silt rills
          const mudA = periodicWorley2(u, v, 9, 9, 1301, 0.86);
          const mudB = periodicWorley2(u, v, 18, 18, 1777, 0.88);
          const crackA = 1.0 - smoothstep(0.02, 0.15, mudA.edge);
          const crackB = 1.0 - smoothstep(0.02, 0.18, mudB.edge);
          const dome = 1.0 - clamp01(mudA.f1 * 1.15);
          const rill = seqAt(seqs.a, u + ((nMacro - 0.5) * 1.4) / 10);
          const siltRill = 0.5 + 0.5 * Math.sin(rill.phase * TAU) * (0.5 + 0.5 * rill.value);
          h = clamp01(0.56 + dome * 0.24 - crackA * 0.46 - crackB * 0.20 + siltRill * 0.08 + (nFine - 0.5) * 0.08);
          feat = clamp01(crackA * 0.78 + mudA.cellId * 0.24);
          break;
        }

        case 'marble': {
          // Warped sinuous dolomitic marble/calcite mineral veins + water-scoured smooth bands, irregular spacing
          const warpX = (nMacro - 0.5) * 1.35 + (nMid - 0.5) * 0.38;
          const warpY = (periodicFbm2(u + 0.37, v + 0.61, 4, 3, 557) - 0.5) * 1.25;
          const bandA = Math.sin((seqMap(seqs.a, v) + u * 2 + warpX * 2.2 + warpY * 1.4) * TAU);
          const bandB = Math.sin((seqMap(seqs.b, v) - u * 3 + warpX * 3.1) * TAU);
          const veinThin = Math.pow(1.0 - Math.abs(bandB), 4.0) * (0.35 + 0.65 * smoothstep(0.3, 0.6, periodicFbm2(u, v, 3, 2, 563)));
          const scour = 0.5 + 0.5 * bandA;
          h = clamp01(0.46 + scour * 0.24 + (nMid - 0.5) * 0.14 - veinThin * 0.16 + (nFine - 0.5) * 0.06);
          feat = clamp01(veinThin * 0.90 + smoothstep(0.55, 0.92, scour) * 0.32);
          break;
        }

        case 'alpine_gorge': {
          // Fractured crystalline alpine granite & cleaved Dolomite limestone blocks with angular diagonal joints
          const blocks = periodicWorley2(u, v, 6, 5, 1607, 0.62);
          const subFract = periodicWorley2(u, v, 14, 11, 2111, 0.72);
          const jointA = 1.0 - smoothstep(0.02, 0.13, blocks.edge);
          const jointB = 1.0 - smoothstep(0.02, 0.14, subFract.edge);
          const cleavC = u * 4 - seqMap(seqs.a, v) + (nMacro - 0.5) * 0.45;
          const cleavGate = smoothstep(0.3, 0.6, periodicFbm2(u, v, 3, 2, 1613));
          const diagCleav = (1.0 - smoothstep(0.02, 0.09, Math.abs((((cleavC % 1) + 1) % 1) - 0.5) * 2)) * cleavGate;
          const crystalGrain = (nFine - 0.5) * 0.18 + (nMid - 0.5) * 0.20;
          h = clamp01(0.58 + (blocks.cellId - 0.5) * 0.24 - jointA * 0.42 - jointB * 0.18 - diagCleav * 0.18 + crystalGrain);
          feat = clamp01(jointA * 0.72 + diagCleav * 0.58);
          break;
        }

        case 'himalaya': {
          // Steeply tilted (~35 deg) metamorphic gneiss foliation of irregular spacing + frost-shattered slate
          // cracks + quartz thrust veins in patches
          const shearC = u * 4 + seqMap(seqs.a, v) + (nMacro - 0.5) * 0.72 + (nMid - 0.5) * 0.24;
          const shearCoord = ((shearC % 1) + 1) % 1;
          const gneissBand = 0.5 + 0.5 * Math.sin(shearCoord * TAU);
          const sharpShale = 1.0 - smoothstep(0.015, 0.085, Math.abs(shearCoord - 0.5) * 2);
          const shatter = periodicWorley2(u, v, 10, 7, 2503, 0.68);
          const frostCrack = 1.0 - smoothstep(0.02, 0.12, shatter.edge);
          const veinC = u * 2 + seqMap(seqs.b, v) + (nMacro - 0.5) * 0.50;
          const veinCoord = ((veinC % 1) + 1) % 1;
          const veinGate = smoothstep(0.32, 0.62, periodicFbm2(u, v, 3, 2, 2509));
          const leucoVein = (1.0 - smoothstep(0.01, 0.055, Math.abs(veinCoord - 0.35) * 2)) * veinGate;
          h = clamp01(0.50 + gneissBand * 0.24 + (shatter.cellId - 0.5) * 0.22 - frostCrack * 0.44 - sharpShale * 0.22 + (nFine - 0.5) * 0.14);
          feat = clamp01(leucoVein * 0.85 + frostCrack * 0.55);
          break;
        }

        case 'kaibab':
        default: {
          // Jointed sandstone: beds of irregular thickness, each cut by its own vertical joints into blocks that stand
          // proud or have broken back, with tilted faces, chipped edges, open and healed cracks, laminae and pits.
          // The terrain lays this along the wall and up the strata (`uBiomeRockDetail` in CanyonRockMaterial) and
          // slides each tile row sideways, so the wobble dies out at v = 0: there the seam is a bed contact.
          const seamEase = Math.sin(Math.PI * (v - Math.floor(v))) ** 2;
          const vw = v + (nMacro - 0.5) * 0.05 * seamEase + (nMid - 0.5) * 0.012 * seamEase;
          const bed = seqAt(seqs.a, vw);
          const bedN = seqs.a.count;
          const bedI = bed.index;
          const bedV = bed.value;
          const bedPhase = bed.phase;
          const dBed = Math.min(bed.local, bed.width - bed.local) / bedN;
          const jSet = KAIBAB_JOINT_SET[bedI];
          const jSeq = kaibabJoints(jSet);
          const jn = jSeq.count;
          const joint = seqAt(jSeq, u + hash2i(jSet, 11, 7833) + (nMid - 0.5) * 0.034 + (nMacro - 0.5) * 0.05);
          const blockV = joint.value;
          const jPhase = joint.phase;
          const side = jPhase < 0.5 ? joint.index : (joint.index + 1) % jn;
          const dJoint = Math.min(joint.local, joint.width - joint.local) / jn;
          // Some joints gape, some are hairlines; bed partings vary block by block
          const open = 0.08 + 0.92 * smoothstep(0.45, 0.95, hash2i(side, jSet, 7851));
          const chip = 0.004 + 0.012 * nFine + 0.010 * nMid;
          const jCrack = (1.0 - smoothstep(0.0015, 0.0045 + 0.004 * open, dJoint)) * open;
          const part = smoothstep(0.15, 1.0, hash2i(joint.index, bedI, 7853));
          const bCrack = (1.0 - smoothstep(0.0015, 0.006, dBed)) * part;
          const crack = Math.max(jCrack, bCrack);
          const bevel = smoothstep(0.0, chip, dJoint) * smoothstep(0.0, chip * 0.8, dBed);
          const tiltU = (hash2i(joint.index, bedI, 7857) - 0.5) * 0.16;
          const tiltV = (hash2i(joint.index, bedI, 7859) - 0.62) * 0.14;
          const depth = 0.60 + (bedV - 0.5) * 0.20 + (hash2i(joint.index, bedI, 7855) - 0.5) * 0.14 + (blockV - 0.5) * 0.24;
          // Slabs spalled off the face leave a shallow scar with a sharp rim
          const spall = smoothstep(0.60, 0.64, periodicFbm2(u, v, 9, 2, 7861)) * 0.09;
          const laminae = (periodicNoise2(u + nMid * 0.02, vw, 112, 7867) - 0.5) * 0.02 + Math.sin((bedPhase * (3 + Math.floor(bedV * 6)) + nMid) * TAU) * 0.012;
          const pits = smoothstep(0.74, 0.92, nFine) * 0.05;
          const face = depth + tiltU * (jPhase - 0.5) + tiltV * (bedPhase - 0.5) - spall + laminae - pits + (nMid - 0.5) * 0.10 + (nFine - 0.5) * 0.05;
          h = clamp01(face - (1.0 - bevel) * 0.13 - crack * 0.36);
          feat = clamp01(crack);
          break;
        }
      }

      height[idx] = clamp01(h + nMicro);
      feature[idx] = feat;
    }
  }
}
