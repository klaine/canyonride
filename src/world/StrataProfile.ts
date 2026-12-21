import { hashSeed } from '../core/SeededRandom';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export const STRATA_MAX_ELEVATION = 595.0;

/**
 * Deterministic gentle regional dip + broad anticlinal roll shared identically between
 * CPU mesh generation and GLSL fragment shading (`CANYON_STRATA_COORD_GLSL`), so 3D cliff/bench
 * breaks and stratigraphic color/hardness bands match 1:1 everywhere in the canyon.
 */
export function computeStrataDipOffset(wx: number, wz: number): number {
  const regionalDip = Math.sin(wx * 0.0019 + wz * 0.0013 + 0.7) * 10.5;
  const broadRoll = Math.sin(wx * 0.0058 - wz * 0.0047 + 2.3) * 4.2;
  const localBed = Math.sin(wx * 0.019 + wz * 0.016 + 1.1) * 1.35;
  return regionalDip + broadRoll + localBed;
}

export function computeStrataCoord(
  wx: number,
  wy: number,
  wz: number,
  maxElevation: number = STRATA_MAX_ELEVATION
): number {
  return strataCoordFromDip(wy, computeStrataDipOffset(wx, wz), maxElevation);
}

/** `computeStrataCoord` with the dip offset at (wx, wz) already known (callers reading several heights there). */
export function strataCoordFromDip(wy: number, dip: number, maxElevation: number = STRATA_MAX_ELEVATION): number {
  return clamp01((wy + dip) / Math.max(180.0, maxElevation));
}

export const CANYON_STRATA_COORD_GLSL = /* glsl */ `
float canyonStrataDipOffset(vec2 xz) {
  float regionalDip = sin(xz.x * 0.0019 + xz.y * 0.0013 + 0.7) * 10.5;
  float broadRoll = sin(xz.x * 0.0058 - xz.y * 0.0047 + 2.3) * 4.2;
  float localBed = sin(xz.x * 0.019 + xz.y * 0.016 + 1.1) * 1.35;
  return regionalDip + broadRoll + localBed;
}
float canyonStrataCoord(vec3 wp) {
  return clamp((wp.y + canyonStrataDipOffset(wp.xz)) / max(180.0, uStrataMaxY), 0.0, 1.0);
}
`;

/** Lattice frequency of the lateral facies noise: one cell per ~0.9 km of canyon. */
export const STRATA_FACIES_FREQ = 0.0011;
/** Contrast stretch on the value noise, so the outer facies rows show up as often as the middle ones. */
export const STRATA_FACIES_STRETCH = 1.6;

/**
 * Per-seed lattice offset of the facies noise (`uStrataFacies`), so every seed's units change tone in
 * different places. Lattice units, always in [256, 512): keeps cells positive for any world position.
 */
export function strataFaciesOffset(seed: string): { x: number; z: number } {
  const h = hashSeed(`${seed}-facies`) >>> 0;
  return { x: 256 + (h & 0xffff) / 256, z: 256 + (h >>> 16) / 256 };
}

function faciesHash(cx: number, cz: number): number {
  let h = (Math.imul(cx, 0x8da6b343) + Math.imul(cz, 0xd8163841)) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 8) / 16777216;
}

const FACIES_FREQ_F32 = Math.fround(STRATA_FACIES_FREQ);

/**
 * Lateral facies coordinate in [0, 1] at world (x, z): which facies row of the strata colour texture a wall
 * shows (`createStrataTexture`). Integer-hashed value noise, CPU twin of `canyonStrataFacies`
 * (`CANYON_STRATA_FACIES_GLSL`): the lattice values are bit-identical (uint hash), the blend is float32-rounded
 * here so the two agree to ~1e-6.
 */
export function computeStrataFacies(wx: number, wz: number, offset: { readonly x: number; readonly z: number }): number {
  const f32 = Math.fround;
  const px = f32(f32(f32(wx) * FACIES_FREQ_F32) + f32(offset.x));
  const pz = f32(f32(f32(wz) * FACIES_FREQ_F32) + f32(offset.z));
  const ix = Math.floor(px);
  const iz = Math.floor(pz);
  const fx = px - ix;
  const fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = faciesHash(ix, iz);
  const b = faciesHash(ix + 1, iz);
  const c = faciesHash(ix, iz + 1);
  const d = faciesHash(ix + 1, iz + 1);
  const n = (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
  return clamp01((n - 0.5) * STRATA_FACIES_STRETCH + 0.5);
}

/** Lattice frequency of the colour bed warp: one cell per ~90 m of wall. */
export const STRATA_BED_WARP_FREQ = 0.011;
/** The bed warp moves beds up or down by at most this many metres. */
export const STRATA_BED_WARP_M = 2.5;
/** Lattice offset of the bed warp: keeps cells positive for any world position within +-90 km. */
export const STRATA_BED_WARP_OFFSET = [1017.3, 1004.1] as const;
const BED_WARP_FREQ_F32 = Math.fround(STRATA_BED_WARP_FREQ);

/** GLSL twin of `computeStrataFacies`; needs `uniform vec2 uStrataFacies` (= `strataFaciesOffset(seed)`). */
export const CANYON_STRATA_FACIES_GLSL = /* glsl */ `
float canyonFaciesHash(uvec2 c) {
  uint h = c.x * 0x8da6b343u + c.y * 0xd8163841u;
  h ^= h >> 15u;
  h *= 0x2c1b3c6du;
  h ^= h >> 12u;
  h *= 0x297a2d39u;
  h ^= h >> 15u;
  return float(h >> 8u) * (1.0 / 16777216.0);
}
float canyonStrataFacies(vec2 xz) {
  vec2 p = xz * ${STRATA_FACIES_FREQ.toFixed(4)} + uStrataFacies;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  uvec2 c = uvec2(i);
  float n = mix(
    mix(canyonFaciesHash(c), canyonFaciesHash(c + uvec2(1u, 0u)), u.x),
    mix(canyonFaciesHash(c + uvec2(0u, 1u)), canyonFaciesHash(c + uvec2(1u, 1u)), u.x),
    u.y
  );
  return clamp((n - 0.5) * ${STRATA_FACIES_STRETCH.toFixed(2)} + 0.5, 0.0, 1.0);
}
// Colour bed warp (metres), twin of computeStrataBedWarp
float canyonStrataBedWarp(vec2 xz) {
  vec2 p = xz * ${STRATA_BED_WARP_FREQ.toFixed(4)} + vec2(${STRATA_BED_WARP_OFFSET[0].toFixed(1)}, ${STRATA_BED_WARP_OFFSET[1].toFixed(1)});
  vec2 i = floor(p);
  vec2 f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f);
  uvec2 c = uvec2(i);
  float n = mix(
    mix(canyonFaciesHash(c), canyonFaciesHash(c + uvec2(1u, 0u)), u.x),
    mix(canyonFaciesHash(c + uvec2(0u, 1u)), canyonFaciesHash(c + uvec2(1u, 1u)), u.x),
    u.y
  );
  return (n - 0.5) * ${(2 * STRATA_BED_WARP_M).toFixed(1)};
}
`;

/** Key facies rows of the strata colour and bed-data textures (`StrataTexture.ts`): bed tables 0..7. */
export const STRATA_FACIES_ROWS = 8;
/** Desktop strata colour texture width (texels along the strata coordinate); mobile lite uses 512. */
export const STRATA_TEXTURE_WIDTH = 1024;


/**
 * Desktop colour bed warp in metres at world (x, z): the rock shader reads the strata colour and bed data
 * this far up or down (`canyonStrataBedWarp`, ~90 m cells, +-2.5 m) and the trail-side hero cliff
 * (`createHeroBedProfile`) shapes its shelves at the same height, so ledges, colour beds and the geometric
 * shelves stay together. Integer-hashed value noise like `computeStrataFacies` (lattice bit-identical).
 */
export function computeStrataBedWarp(wx: number, wz: number): number {
  const f32 = Math.fround;
  const px = f32(f32(f32(wx) * BED_WARP_FREQ_F32) + f32(STRATA_BED_WARP_OFFSET[0]));
  const pz = f32(f32(f32(wz) * BED_WARP_FREQ_F32) + f32(STRATA_BED_WARP_OFFSET[1]));
  const ix = Math.floor(px);
  const iz = Math.floor(pz);
  const fx = px - ix;
  const fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = faciesHash(ix, iz);
  const b = faciesHash(ix + 1, iz);
  const c = faciesHash(ix, iz + 1);
  const d = faciesHash(ix + 1, iz + 1);
  const n = (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
  return (n - 0.5) * 2 * STRATA_BED_WARP_M;
}

/** The strata texture's alpha byte at t: hardness x (0.85 + 0.15 x seam), seams 0.65% of the column wide. */
export function strataHardnessAlphaByte(formations: readonly FormationUnit[], t: number): number {
  const base = evalFormationRaw(formations, t);
  let seamDarken = 1.0;
  for (let s = 1; s < formations.length; s++) {
    const d = Math.abs(t - formations[s].t0);
    if (d < 0.0065) seamDarken *= 0.78 + (d / 0.0065) * 0.22;
  }
  const a = base.hardness * (0.85 + 0.15 * seamDarken);
  return Math.round((a < 0 ? 0 : a > 1 ? 1 : a) * 255);
}

/** One row of the strata texture's alpha (texel i centred on t = (i + 0.5) / width). */
export function createStrataAlphaRow(formations: readonly FormationUnit[], width: number): Uint8Array {
  const alpha = new Uint8Array(width);
  for (let i = 0; i < width; i++) alpha[i] = strataHardnessAlphaByte(formations, (i + 0.5) / width);
  return alpha;
}

function sampleAlphaRow(alpha: Uint8Array, t: number): number {
  const w = alpha.length;
  const x = Math.min(w - 1, Math.max(0, t * w - 0.5));
  const i = Math.min(w - 2, Math.floor(x));
  const f = x - i;
  return (alpha[i] + (alpha[i + 1] - alpha[i]) * f) / 255;
}

/**
 * CPU twin of the shader's `bedWarpKeep`: 1 where the warped and unwarped strata taps have the same alpha,
 * fading to 0 where the warp would carry the colour across a formation contact or seam.
 */
export function strataBedWarpKeep(alpha: Uint8Array, t: number, tWarped: number): number {
  const d = Math.abs(sampleAlphaRow(alpha, clamp01(tWarped)) - sampleAlphaRow(alpha, clamp01(t)));
  return 1 - smoothstep(0.6 / 255, 5 / 255, d);
}

export interface FormationUnit {
  name: string;
  t0: number;
  t1: number;
  r0: number;
  g0: number;
  b0: number;
  r1: number;
  g1: number;
  b1: number;
  /** 0 = soft erodible shale slope/bench, 1 = massive sheer vertical cliff */
  hardness: number;
}

export interface StrataColumn {
  formations: readonly FormationUnit[];
  hardnessLut: Float32Array;
  retreatLut: Float32Array;
  sampleFormationHardness: (strataT: number) => number;
  sampleFormationRetreat: (strataT: number) => number;
  canyonCliffAndTalusProfile: (
    heightNorm: number,
    warp?: number,
    talusTop?: number,
    strataT?: number
  ) => number;
  strataWallProfile: (heightNorm: number, warp?: number, strataT?: number) => number;
}

/**
 * Default desert canyon stratigraphic column (used as canonical baseline & fallback).
 */
export const DEFAULT_FORMATIONS: readonly FormationUnit[] = [
  { name: 'Vishnu', t0: 0.00, t1: 0.11, r0: 66, g0: 70, b0: 78, r1: 92, g1: 86, b1: 84, hardness: 0.90 },
  { name: 'Tapeats', t0: 0.11, t1: 0.17, r0: 184, g0: 136, b0: 88, r1: 198, g1: 148, b1: 96, hardness: 0.89 },
  { name: 'BrightAngel', t0: 0.17, t1: 0.29, r0: 146, g0: 152, b0: 114, r1: 168, g1: 158, b1: 122, hardness: 0.16 },
  { name: 'Muav', t0: 0.29, t1: 0.37, r0: 194, g0: 184, b0: 166, r1: 180, g1: 168, b1: 150, hardness: 0.84 },
  { name: 'Redwall', t0: 0.37, t1: 0.53, r0: 162, g0: 96, b0: 68, r1: 176, g1: 108, b1: 76, hardness: 0.96 },
  { name: 'SupaiA', t0: 0.53, t1: 0.57, r0: 134, g0: 84, b0: 63, r1: 142, g1: 90, b1: 67, hardness: 0.24 },
  { name: 'SupaiB', t0: 0.57, t1: 0.62, r0: 178, g0: 118, b0: 82, r1: 184, g1: 124, b1: 86, hardness: 0.85 },
  { name: 'SupaiC', t0: 0.62, t1: 0.65, r0: 128, g0: 78, b0: 58, r1: 136, g1: 84, b1: 63, hardness: 0.24 },
  { name: 'SupaiD', t0: 0.65, t1: 0.70, r0: 184, g0: 126, b0: 86, r1: 174, g1: 115, b1: 78, hardness: 0.86 },
  { name: 'Hermit', t0: 0.70, t1: 0.78, r0: 126, g0: 74, b0: 57, r1: 136, g1: 82, b1: 63, hardness: 0.17 },
  { name: 'Coconino', t0: 0.78, t1: 0.88, r0: 218, g0: 193, b0: 151, r1: 210, g1: 184, b1: 142, hardness: 0.95 },
  { name: 'Toroweap', t0: 0.88, t1: 0.93, r0: 170, g0: 150, b0: 124, r1: 162, g1: 142, b1: 117, hardness: 0.30 },
  { name: 'Kaibab', t0: 0.93, t1: 1.00, r0: 202, g0: 186, b0: 158, r1: 188, g1: 170, b1: 142, hardness: 0.92 },
];

const LUT_SIZE = 512;

/**
 * Formation colour (sRGB 0-255, a linear gradient inside each unit) and hardness at strata coordinate `t`,
 * blended across each contact over 0.7% of the column. Hardness here builds `hardnessLut`; keep it as is.
 */
export function evalFormationRaw(
  formations: readonly FormationUnit[],
  t: number
): { r: number; g: number; b: number; hardness: number } {
  const ct = clamp01(t);
  let unit = formations[formations.length - 1];
  let idx = formations.length - 1;
  for (let i = 0; i < formations.length; i++) {
    if (ct <= formations[i].t1 || i === formations.length - 1) {
      unit = formations[i];
      idx = i;
      break;
    }
  }

  const span = Math.max(1e-4, unit.t1 - unit.t0);
  const u = clamp01((ct - unit.t0) / span);
  let r = unit.r0 + (unit.r1 - unit.r0) * u;
  let g = unit.g0 + (unit.g1 - unit.g0) * u;
  let b = unit.b0 + (unit.b1 - unit.b0) * u;
  let hardness = unit.hardness;

  // Smooth contact transition (~0.7% of column = ~4m) across formation boundaries
  const blendZone = 0.007;
  if (ct - unit.t0 < blendZone && idx > 0) {
    const prev = formations[idx - 1];
    const w = smoothstep(0, 1, 0.5 + (ct - unit.t0) / (2 * blendZone));
    r = prev.r1 * (1 - w) + r * w;
    g = prev.g1 * (1 - w) + g * w;
    b = prev.b1 * (1 - w) + b * w;
    hardness = prev.hardness * (1 - w) + hardness * w;
  } else if (unit.t1 - ct < blendZone && idx < formations.length - 1) {
    const next = formations[idx + 1];
    const w = smoothstep(0, 1, 0.5 - (unit.t1 - ct) / (2 * blendZone));
    r = r * (1 - w) + next.r0 * w;
    g = g * (1 - w) + next.g0 * w;
    b = b * (1 - w) + next.b0 * w;
    hardness = hardness * (1 - w) + next.hardness * w;
  }

  return { r, g, b, hardness };
}

/**
 * Builds the CPU stratigraphic column for a biome: `hardnessLut` & `retreatLut` shape 3D cliff benches,
 * sheer walls and horizon buttes, in the worker and on the main thread alike. Its colours go to the GPU
 * through `createStrataTexture` (`StrataTexture.ts`, main thread only, once the path's `strataMaxY` is known).
 */
export function createStrataColumn(formations: readonly FormationUnit[] = DEFAULT_FORMATIONS): StrataColumn {
  const hardnessLut = new Float32Array(LUT_SIZE);
  const retreatLut = new Float32Array(LUT_SIZE);

  // Build integrated lithological retreat LUT so soft shales form broad benches
  // and hard limestones/sandstones form sheer vertical cliffs at matching elevations.
  let accum = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / (LUT_SIZE - 1);
    const { hardness } = evalFormationRaw(formations, t);
    hardnessLut[i] = hardness;
    // Soft shale (hardness ~0.2) retreats ~13x faster horizontally per meter of rise than sheer sandstone (0.96)
    const slopeRate = Math.pow(1.0 - hardness, 1.45) * 0.92 + 0.055;
    if (i > 0) accum += slopeRate;
    retreatLut[i] = accum;
  }
  const invTotal = 1.0 / Math.max(1e-5, accum);
  for (let i = 0; i < LUT_SIZE; i++) {
    retreatLut[i] *= invTotal;
  }

  const sampleFormationHardness = (strataT: number): number => {
    const f = clamp01(strataT) * (LUT_SIZE - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(LUT_SIZE - 1, i0 + 1);
    return hardnessLut[i0] + (hardnessLut[i1] - hardnessLut[i0]) * (f - i0);
  };

  const sampleFormationRetreat = (strataT: number): number => {
    const f = clamp01(strataT) * (LUT_SIZE - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(LUT_SIZE - 1, i0 + 1);
    return retreatLut[i0] + (retreatLut[i1] - retreatLut[i0]) * (f - i0);
  };

  const canyonCliffAndTalusProfile = (
    heightNorm: number,
    warp = 0,
    talusTop = 0.44,
    strataT?: number
  ): number => {
    const h = clamp01(heightNorm + warp * 0.014);
    const split = Math.max(0.0, Math.min(0.68, talusTop));

    if (split > 0.001 && h <= split) {
      const t = h / split;
      return Math.pow(t, 0.88) * 0.58;
    }

    const baseFrac = split > 0.001 ? 0.58 : 0.0;
    const sLow = strataT !== undefined ? clamp01(strataT - (h - split) * 0.85) : split;
    const sCur = strataT !== undefined ? clamp01(strataT) : h;
    const r0 = sampleFormationRetreat(Math.min(sLow, sCur));
    const r1 = sampleFormationRetreat(1.0);
    const rCur = sampleFormationRetreat(sCur);
    const cliffProgress = (rCur - r0) / Math.max(0.08, r1 - r0);
    return baseFrac + clamp01(cliffProgress) * (1.0 - baseFrac);
  };

  const strataWallProfile = (heightNorm: number, warp = 0, strataT?: number): number => {
    const h = clamp01(heightNorm + warp * 0.018);
    const st = strataT !== undefined ? clamp01(strataT) : h;
    const litho = sampleFormationRetreat(st);
    const talusSkirt = Math.pow(smoothstep(0.0, 0.34, h), 0.85) * 0.42;
    return clamp01(talusSkirt + litho * 0.58);
  };

  return {
    formations,
    hardnessLut,
    retreatLut,
    sampleFormationHardness,
    sampleFormationRetreat,
    canyonCliffAndTalusProfile,
    strataWallProfile,
  };
}

// Default canonical column for backward compatibility with standalone callers & audit scripts
const DEFAULT_COLUMN = createStrataColumn(DEFAULT_FORMATIONS);

export function sampleFormationHardness(strataT: number): number {
  return DEFAULT_COLUMN.sampleFormationHardness(strataT);
}

export function sampleFormationRetreat(strataT: number): number {
  return DEFAULT_COLUMN.sampleFormationRetreat(strataT);
}

export function canyonCliffAndTalusProfile(
  heightNorm: number,
  warp = 0,
  talusTop = 0.44,
  strataT?: number
): number {
  return DEFAULT_COLUMN.canyonCliffAndTalusProfile(heightNorm, warp, talusTop, strataT);
}

export function strataWallProfile(heightNorm: number, warp = 0, strataT?: number): number {
  return DEFAULT_COLUMN.strataWallProfile(heightNorm, warp, strataT);
}
