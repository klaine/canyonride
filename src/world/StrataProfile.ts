import * as THREE from 'three';
import { hashSeed } from '../core/SeededRandom';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function hash1i(n: number): number {
  let x = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function noise1D(x: number, seedHash = 0): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash1i(i ^ seedHash) * (1 - u) + hash1i((i + 1) ^ seedHash) * u;
}

function strataFbm1D(t: number, seedHash = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 34.0;
  for (let o = 0; o < 4; o++) {
    sum += amp * noise1D(t * freq + o * 19.7, seedHash);
    norm += amp;
    freq *= 2.13;
    amp *= 0.5;
  }
  return sum / norm;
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
  return clamp01((wy + computeStrataDipOffset(wx, wz)) / Math.max(180.0, maxElevation));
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
  texture: THREE.DataTexture;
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

function evalFormationRaw(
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
 * Samples the biome's stratigraphic column color at `strataT` in linear working space,
 * matching the sRGB-encoded `uStrataLUT` texture 1:1 for dynamic rocks and props.
 */
export function sampleFormationColor(
  formations: readonly FormationUnit[],
  strataT: number,
  target = new THREE.Color()
): THREE.Color {
  const { r, g, b } = evalFormationRaw(formations, strataT);
  return target.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
}

/**
 * Builds a complete CPU+GPU coupled stratigraphic column for a biome/seed:
 * - CPU `hardnessLut` & `retreatLut` shape 3D cliff benches, sheer walls, and horizon buttes
 * - GPU 512x1 RGBA `texture` (`uStrataLUT`) supplies matching formation colors & hardness to all terrain/rock shaders
 */
export function createStrataColumn(
  formations: readonly FormationUnit[] = DEFAULT_FORMATIONS,
  seedStr?: string
): StrataColumn {
  const seedHash = seedStr && seedStr !== 'KAIBAB-402' ? hashSeed(`${seedStr}-strata`) : 0;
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

  // Derive natural dark contact seams directly from this biome's formation boundaries
  const seamPositions: number[] = [];
  for (let i = 1; i < formations.length; i++) {
    seamPositions.push(formations[i].t0);
  }

  const data = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) {
    const t = i / (LUT_SIZE - 1);
    const base = evalFormationRaw(formations, t);

    // Subtle sedimentary bed variation (gentler inside massive cliffs, stronger in interbedded units)
    const bedVarAmp = 0.10 + (1.0 - base.hardness) * 0.12;
    const fbmMod = 1.0 + (strataFbm1D(t, seedHash) - 0.5) * bedVarAmp * 2.0;

    let seamDarken = 1.0;
    for (let s = 0; s < seamPositions.length; s++) {
      const d = Math.abs(t - seamPositions[s]);
      if (d < 0.0065) {
        seamDarken *= 0.78 + (d / 0.0065) * 0.22;
      }
    }

    const mod = fbmMod * seamDarken;
    const r = clamp01((base.r / 255) * mod);
    const g = clamp01((base.g / 255) * (mod * 0.995));
    const b = clamp01((base.b / 255) * (mod * 0.985));
    const hardnessOut = clamp01(base.hardness * (0.85 + 0.15 * seamDarken));

    const idx = i * 4;
    data[idx] = Math.round(r * 255);
    data[idx + 1] = Math.round(g * 255);
    data[idx + 2] = Math.round(b * 255);
    data[idx + 3] = Math.round(hardnessOut * 255);
  }

  const texture = new THREE.DataTexture(data, LUT_SIZE, 1, THREE.RGBAFormat);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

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
    texture,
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

export function createStrataLUTTexture(): THREE.DataTexture {
  return createStrataColumn(DEFAULT_FORMATIONS).texture;
}
