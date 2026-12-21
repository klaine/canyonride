// Strata colour texture (`uStrataLUT`): metric beds, lateral facies rows and real mips.
//
// Main thread only: it needs three.js and `path.strataMaxY`, which comes out of the CanyonPath layout rng,
// so main.ts builds it once the path exists. The terrain worker never builds it; geometry reads the
// column's `hardnessLut` / `retreatLut` (StrataProfile.ts), which this file never touches.
//
// Layout: `width` texels along the strata coordinate t (texel i is centred on t = (i + 0.5) / width) by
// STRATA_TEXTURE_HEIGHT texels across. Across is the lateral facies coordinate: STRATA_FACIES_ROWS key rows,
// each its own bed table (`createBedTable(column, seed, strataMaxY, row)`: the same formation contacts, its
// own bed draw, thickness and tone drift), with the linear blend between neighbouring key rows baked into
// the rows between them. Filtering an 8-row texture would give the same picture at level 0, but its mips
// would merge the facies rows after three levels; baked out to 64 rows they stay apart down to level 3.
// The shader addresses it with v = facies * (R - 1) / R + 0.5 / R (`strataFaciesV`), facies from
// `computeStrataFacies(x, z, faciesOffset)`.
//
// RGB is sRGB colour: formation gradient x bed tone (value and warm/cool hue) x partings and contact seams,
// box-sampled 8x per texel and pre-filtered with a gaussian (sigma 1.2 texels, at least 0.6 m) so no bed is narrower than
// the texture can hold. Mips are built here, in linear light. A is hardness for the shader's cliff masks,
// with the old LUT's formula (unit hardness, its contact blend and seam dip), the same in every row and,
// unfiltered, at every mip level: hardness masks never drift sideways off the geometry, near or far.
//
// Built next to it from the same bed tables: the bed-data texture (`uStrataBeds`, see `StrataTexture.bedData`),
// which the rock shader's ledges, undercuts, cross-bed seams and varnish origin read, so they sit on the colour beds.

import * as THREE from 'three';
import { bedIndexAt, createBedTable, type BedTable } from './StrataBeds';
import {
  DEFAULT_FORMATIONS,
  STRATA_MAX_ELEVATION,
  evalFormationRaw,
  strataFaciesOffset,
  type FormationUnit,
} from './StrataProfile';

export const STRATA_FACIES_ROWS = 8;
export const STRATA_TEXTURE_HEIGHT = 64;
export const STRATA_TEXTURE_WIDTH = 1024;
/** Mobile lite keeps textures at 512 px or less. */
export const STRATA_TEXTURE_WIDTH_MOBILE = 512;

/**
 * Bed-data texture (`uStrataBeds`): RGBA16F, linear filtering, no mips, one row per key facies row (the GPU's
 * vertical filter blends neighbouring rows exactly as the colour texture's baked rows do).
 */
export const STRATA_BED_DATA_WIDTH = 4096;
/** Mobile lite keeps textures at 512 px or less; contacts closer than two texels (2.3 m) merge there. */
export const STRATA_BED_DATA_WIDTH_MOBILE = 512;
/** Caps of the bed-data channels in metres: R (contact distance) and B (bed thickness), and A (depth below a lip). */
export const BED_DATA_MAX_DIST_M = 64;
export const BED_DATA_MAX_LIP_M = 2048;
/** Contacts are kept at least this many texels apart (weaker ones merge), so the R tent is always resolved. */
const BED_DATA_MIN_SEP_TEXELS = 2;

/** Sub-samples per texel when the bed profile is box-sampled. */
const SUPERSAMPLE = 8;
/** Pre-filter width: sigma in texels, and at least this many metres (short columns have sub-metre texels). */
const PREFILTER_SIGMA = 1.2;
const PREFILTER_SIGMA_M = 0.6;
/** Half-width in metres of the colour blend across a formation contact (hardness keeps its own 0.7%). */
const CONTACT_BLEND_M = 1.5;
/** Dark seam on formation contacts: depth at the contact and half-width in metres. */
const CONTACT_SEAM_DEPTH = 0.18;
const CONTACT_SEAM_M = 1.5;
/** Partings between beds of one formation: half-width in metres and depth per regime of the darker side. */
const PARTING_M = 0.7;
const PARTING_DEPTH = [0.16, 0.03, 0.07, 0.05, 0.1] as const; // massive, thin, cyclicThick, cyclicThin, marker
/**
 * Gain per regime on the bed table's value tones (about +-3-6%): under the photo detail and lighting the table's
 * own amplitudes barely read on thick beds, so the texture carries them stronger there. Thin beds stay low-contrast.
 */
const TONE_VALUE_GAIN = [1.8, 0.7, 1.6, 1.6, 1.2] as const; // massive, thin, cyclicThick, cyclicThin, marker
const TONE_WARM_GAIN = 1.5;

export interface StrataTexture {
  readonly texture: THREE.DataTexture;
  readonly seed: string;
  readonly width: number;
  readonly height: number;
  /** Metres per unit of strata coordinate (`max(180, strataMaxY)`). */
  readonly spanM: number;
  /** Level 0, RGBA8 (RGB sRGB-encoded), `width * height * 4` bytes; also `texture.mipmaps[0].data`. */
  readonly data: Uint8Array;
  /** `uStrataFacies`: lattice offset of the facies noise (`computeStrataFacies`). */
  readonly faciesOffset: { readonly x: number; readonly z: number };
  /** The key rows' bed tables, row 0 first (row 0 is the canonical table the geometry steps use). */
  readonly beds: readonly BedTable[];
  /**
   * `uStrataBeds`: per texel along t (centred like the colour texture), per key facies row, only quantities that
   * filter correctly: R metres to the nearest bed contact (a tent), G that contact's signed hardness contrast (bed
   * below minus bed above: > 0 a lip, < 0 a hard bed over a softer one), B thickness in metres of the bed between
   * the contacts around the texel, A metres below the nearest hard-bed lip at or above (`BED_DATA_MAX_LIP_M` if
   * none). R and A are continuous; G and B change only at bed middles (R at its peak) and at lips (A). Contacts
   * closer than two texels merge (the stronger is kept), so mobile drops the thinnest beds.
   */
  readonly bedData: THREE.DataTexture;
  readonly bedDataWidth: number;
  /** The bed data as floats before half-float rounding, `bedDataWidth * STRATA_FACIES_ROWS * 4`. */
  readonly bedValues: Float32Array;
}

export interface StrataTextureOptions {
  width?: number;
  /** Bed-data width; defaults to STRATA_BED_DATA_WIDTH_MOBILE when `width` is the mobile width or less. */
  bedDataWidth?: number;
}

/** Contacts of one bed table kept for the bed-data texture: positions (m, ascending) and signed contrasts. */
interface ResolvedContacts {
  pos: Float64Array;
  contrast: Float32Array;
}

function resolveContacts(table: BedTable, minSepM: number): ResolvedContacts {
  const n = Math.max(0, table.count - 1);
  const order: number[] = [];
  const priority = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    order.push(k);
    // Formation contacts first, then the strongest hardness contrast, then the thicker beds' partings
    priority[k] =
      (table.formation[k] !== table.formation[k + 1] ? 10 : 0) +
      Math.abs(table.hardness[k] - table.hardness[k + 1]) +
      0.001 * Math.min(table.thickM[k], table.thickM[k + 1]);
  }
  order.sort((a, b) => priority[b] - priority[a] || a - b);
  const kept: number[] = []; // sorted by position
  for (const k of order) {
    const p = table.topM[k];
    let lo = 0;
    let hi = kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (table.topM[kept[mid]] < p) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && p - table.topM[kept[lo - 1]] < minSepM) continue;
    if (lo < kept.length && table.topM[kept[lo]] - p < minSepM) continue;
    kept.splice(lo, 0, k);
  }
  const pos = new Float64Array(kept.length);
  const contrast = new Float32Array(kept.length);
  for (let i = 0; i < kept.length; i++) {
    pos[i] = table.topM[kept[i]];
    contrast[i] = table.hardness[kept[i]] - table.hardness[kept[i] + 1];
  }
  return { pos, contrast };
}

/** Fills one row (`width` texels, RGBA floats) of the bed data from `table`. */
function fillBedDataRow(table: BedTable, width: number, out: Float32Array, offset: number): void {
  const spanM = table.spanM;
  const { pos, contrast } = resolveContacts(table, (BED_DATA_MIN_SEP_TEXELS * spanM) / width);
  let j = 0; // first kept contact at or above h
  for (let i = 0; i < width; i++) {
    const h = ((i + 0.5) / width) * spanM;
    while (j < pos.length && pos[j] < h) j++;
    const below = j > 0 ? pos[j - 1] : -Infinity;
    const above = j < pos.length ? pos[j] : Infinity;
    const dBelow = h - below;
    const dAbove = above - h;
    const d = Math.min(dBelow, dAbove, BED_DATA_MAX_DIST_M);
    const c = dAbove === Infinity && dBelow === Infinity ? 0 : dAbove <= dBelow ? contrast[j] : contrast[j - 1];
    const thick = Math.min(BED_DATA_MAX_DIST_M, (above === Infinity ? spanM : above) - (below === -Infinity ? 0 : below));
    const lip = table.nextLipM[bedIndexAt(table, h)] - h;
    const o = offset + i * 4;
    out[o] = d;
    out[o + 1] = c;
    out[o + 2] = thick;
    out[o + 3] = lip === Infinity ? BED_DATA_MAX_LIP_M : Math.min(BED_DATA_MAX_LIP_M, Math.max(0, lip));
  }
}

function createBedData(beds: readonly BedTable[], width: number): { texture: THREE.DataTexture; values: Float32Array } {
  const rows = beds.length;
  const values = new Float32Array(width * rows * 4);
  for (let r = 0; r < rows; r++) fillBedDataRow(beds[r], width, values, r * width * 4);
  const half = new Uint16Array(values.length);
  for (let i = 0; i < values.length; i++) half[i] = THREE.DataUtils.toHalfFloat(values[i]);
  const texture = new THREE.DataTexture(half, width, rows, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.NoColorSpace;
  texture.name = 'StrataBedData';
  texture.needsUpdate = true;
  return { texture, values };
}

/** Texture v of a facies coordinate in [0, 1]: from key row 0's centre to the last key row's centre. */
export function strataFaciesV(facies: number): number {
  const f = facies < 0 ? 0 : facies > 1 ? 1 : facies;
  return (f * (STRATA_FACIES_ROWS - 1) + 0.5) / STRATA_FACIES_ROWS;
}

const SRGB_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgbExact(c: number): number {
  return c <= 0 ? 0 : c >= 1 ? 1 : c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** LINEAR_ROUND_UP[i]: the linear value at which the rounded sRGB byte steps from i to i + 1. */
const LINEAR_ROUND_UP = new Float64Array(255);
for (let i = 0; i < 255; i++) LINEAR_ROUND_UP[i] = srgbToLinear((i + 0.5) / 255);

/** Same as Math.round(linearToSrgbExact(c) * 255), by a binary search instead of a pow. */
function linearToSrgbByte(c: number): number {
  let lo = 0;
  let hi = 255;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (c >= LINEAR_ROUND_UP[mid]) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The old 512 x 1 LUT's alpha: hardness x (0.85 + 0.15 x seam), seams 0.65% of the column wide. */
function hardnessAlpha(formations: readonly FormationUnit[], t: number): number {
  const base = evalFormationRaw(formations, t);
  let seamDarken = 1.0;
  for (let s = 1; s < formations.length; s++) {
    const d = Math.abs(t - formations[s].t0);
    if (d < 0.0065) seamDarken *= 0.78 + (d / 0.0065) * 0.22;
  }
  const a = base.hardness * (0.85 + 0.15 * seamDarken);
  return Math.round((a < 0 ? 0 : a > 1 ? 1 : a) * 255);
}

/** Formation colour (sRGB 0-1) at t with a metric contact blend; writes out[0..2]. */
function formationColorInto(
  formations: readonly FormationUnit[],
  bounds: Float64Array,
  f: number,
  t: number,
  blendT: number,
  out: Float64Array
): void {
  const unit = formations[f];
  const t0 = bounds[f];
  const t1 = bounds[f + 1];
  const u = t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 0;
  let r = unit.r0 + (unit.r1 - unit.r0) * u;
  let g = unit.g0 + (unit.g1 - unit.g0) * u;
  let b = unit.b0 + (unit.b1 - unit.b0) * u;
  if (t - t0 < blendT && f > 0) {
    const prev = formations[f - 1];
    const x = Math.min(1, Math.max(0, 0.5 + (t - t0) / (2 * blendT)));
    const w = x * x * (3 - 2 * x);
    r = prev.r1 + (r - prev.r1) * w;
    g = prev.g1 + (g - prev.g1) * w;
    b = prev.b1 + (b - prev.b1) * w;
  } else if (t1 - t < blendT && f < formations.length - 1) {
    const next = formations[f + 1];
    const x = Math.min(1, Math.max(0, 0.5 - (t1 - t) / (2 * blendT)));
    const w = x * x * (3 - 2 * x);
    r += (next.r0 - r) * w;
    g += (next.g0 - g) * w;
    b += (next.b0 - b) * w;
  }
  out[0] = r / 255;
  out[1] = g / 255;
  out[2] = b / 255;
}

/** sRGB colour profile (0-1) of one bed table, `n` samples along the column. Filtered in sRGB: its contrasts are small. */
function bedProfile(formations: readonly FormationUnit[], table: BedTable, n: number): Float64Array {
  const out = new Float64Array(n * 3);
  const bounds = table.formationT;
  const spanM = table.spanM;
  const blendT = CONTACT_BLEND_M / spanM;
  const col = new Float64Array(3);
  const nF = formations.length;
  let bi = 0;
  let f = 0;
  for (let m = 0; m < n; m++) {
    const t = (m + 0.5) / n;
    const h = t * spanM;
    while (bi < table.count - 1 && h >= table.topM[bi]) bi++;
    while (f < nF - 1 && t >= bounds[f + 1]) f++;
    formationColorInto(formations, bounds, f, t, blendT, col);

    // Seam on the nearest formation contact (the column's ends are not contacts)
    const dF = Math.min(f > 0 ? (t - bounds[f]) * spanM : Infinity, f < nF - 1 ? (bounds[f + 1] - t) * spanM : Infinity);
    const seam = 1 - CONTACT_SEAM_DEPTH * Math.max(0, 1 - dF / CONTACT_SEAM_M);

    // Parting on the nearest bed contact inside one formation
    let parting = 1;
    const dBelow = bi > 0 && table.formation[bi - 1] === table.formation[bi] ? h - table.bottomM[bi] : Infinity;
    const dAbove =
      bi < table.count - 1 && table.formation[bi + 1] === table.formation[bi] ? table.topM[bi] - h : Infinity;
    const dP = Math.min(dBelow, dAbove);
    if (dP < PARTING_M) {
      const other = dAbove <= dBelow ? bi + 1 : bi - 1;
      const depth = Math.max(PARTING_DEPTH[table.regime[bi]], PARTING_DEPTH[table.regime[other]]);
      parting = 1 - depth * (1 - dP / PARTING_M);
    }

    const value = 1 + table.toneValue[bi] * TONE_VALUE_GAIN[table.regime[bi]];
    const warm = table.toneWarm[bi] * TONE_WARM_GAIN;
    const k = value * seam * parting;
    out[m * 3] = Math.min(1, col[0] * k * (1 + warm));
    out[m * 3 + 1] = Math.min(1, col[1] * k);
    out[m * 3 + 2] = Math.min(1, col[2] * k * (1 - warm));
  }
  return out;
}

/** Gaussian pre-filter of a supersampled profile down to `width` texels (clamped at the ends), out in linear light. */
function prefilter(profile: Float64Array, width: number, sigmaTexels: number, out: Float64Array): void {
  const n = width * SUPERSAMPLE;
  const sigma = sigmaTexels * SUPERSAMPLE;
  const radius = Math.ceil(sigma * 3);
  const weights = new Float64Array(radius * 2);
  let wsum = 0;
  for (let k = 0; k < radius * 2; k++) {
    // Taps at sub-sample centres around the texel centre, which falls between two sub-samples
    const x = k - radius + 0.5;
    weights[k] = Math.exp(-(x * x) / (2 * sigma * sigma));
    wsum += weights[k];
  }
  for (let k = 0; k < weights.length; k++) weights[k] /= wsum;
  for (let i = 0; i < width; i++) {
    const c = i * SUPERSAMPLE + SUPERSAMPLE / 2; // first sub-sample above the texel centre
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = 0; k < weights.length; k++) {
      let m = c - radius + k;
      m = m < 0 ? 0 : m >= n ? n - 1 : m;
      const w = weights[k];
      r += profile[m * 3] * w;
      g += profile[m * 3 + 1] * w;
      b += profile[m * 3 + 2] * w;
    }
    out[i * 3] = srgbToLinear(r);
    out[i * 3 + 1] = srgbToLinear(g);
    out[i * 3 + 2] = srgbToLinear(b);
  }
}

/**
 * Builds the strata colour and bed-data textures for (column, seed, strataMaxY). Deterministic; about 10-20 ms on
 * desktop. Dispose `texture` and `bedData` with the world (`disposeCurrentWorld`); their CPU data is kept, so a
 * context restore re-uploads them.
 */
export function createStrataTexture(
  column: { readonly formations: readonly FormationUnit[] },
  seed: string,
  strataMaxY: number,
  options: StrataTextureOptions = {}
): StrataTexture {
  const formations = column.formations;
  const width = options.width ?? STRATA_TEXTURE_WIDTH;
  const height = STRATA_TEXTURE_HEIGHT;
  const rows = STRATA_FACIES_ROWS;

  const sigmaTexels = Math.max(PREFILTER_SIGMA, PREFILTER_SIGMA_M / (Math.max(180, strataMaxY) / width));
  const beds: BedTable[] = [];
  const keyRows: Float64Array[] = [];
  for (let r = 0; r < rows; r++) {
    const table = createBedTable(column, seed, strataMaxY, r);
    beds.push(table);
    const row = new Float64Array(width * 3);
    prefilter(bedProfile(formations, table, width * SUPERSAMPLE), width, sigmaTexels, row);
    keyRows.push(row);
  }

  // Level 0 in linear light: key rows with the blend between them baked in
  let lin = new Float64Array(width * height * 3);
  for (let j = 0; j < height; j++) {
    const kp = Math.min(rows - 1, Math.max(0, ((j + 0.5) / height) * rows - 0.5));
    const k0 = Math.floor(kp);
    const k1 = Math.min(rows - 1, k0 + 1);
    const w = kp - k0;
    const a = keyRows[k0];
    const b = keyRows[k1];
    const base = j * width * 3;
    for (let i = 0; i < width * 3; i++) lin[base + i] = a[i] + (b[i] - a[i]) * w;
  }

  const mipmaps: { data: Uint8Array; width: number; height: number }[] = [];
  let w = width;
  let h = height;
  for (;;) {
    const bytes = new Uint8Array(w * h * 4);
    const alpha = new Uint8Array(w);
    for (let i = 0; i < w; i++) alpha[i] = hardnessAlpha(formations, (i + 0.5) / w);
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const s = (j * w + i) * 3;
        const d = (j * w + i) * 4;
        bytes[d] = linearToSrgbByte(lin[s]);
        bytes[d + 1] = linearToSrgbByte(lin[s + 1]);
        bytes[d + 2] = linearToSrgbByte(lin[s + 2]);
        bytes[d + 3] = alpha[i];
      }
    }
    mipmaps.push({ data: bytes, width: w, height: h });
    if (w === 1 && h === 1) break;
    const nw = Math.max(1, w >> 1);
    const nh = Math.max(1, h >> 1);
    const next = new Float64Array(nw * nh * 3);
    for (let j = 0; j < nh; j++) {
      const j0 = Math.min(h - 1, j * 2);
      const j1 = Math.min(h - 1, j * 2 + (h > 1 ? 1 : 0));
      for (let i = 0; i < nw; i++) {
        const i0 = Math.min(w - 1, i * 2);
        const i1 = Math.min(w - 1, i * 2 + (w > 1 ? 1 : 0));
        for (let c = 0; c < 3; c++) {
          next[(j * nw + i) * 3 + c] =
            0.25 *
            (lin[(j0 * w + i0) * 3 + c] + lin[(j0 * w + i1) * 3 + c] + lin[(j1 * w + i0) * 3 + c] + lin[(j1 * w + i1) * 3 + c]);
        }
      }
    }
    lin = next;
    w = nw;
    h = nh;
  }

  const data = mipmaps[0].data;
  const bedDataWidth =
    options.bedDataWidth ?? (width <= STRATA_TEXTURE_WIDTH_MOBILE ? STRATA_BED_DATA_WIDTH_MOBILE : STRATA_BED_DATA_WIDTH);
  const bedData = createBedData(beds, bedDataWidth);
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.mipmaps = mipmaps;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.name = 'StrataColour';
  texture.needsUpdate = true;

  return {
    texture,
    seed,
    width,
    height,
    spanM: Math.max(180, strataMaxY),
    data,
    faciesOffset: strataFaciesOffset(seed),
    beds,
    bedData: bedData.texture,
    bedDataWidth,
    bedValues: bedData.values,
  };
}

/**
 * The bed data at strata coordinate `strataT` and `facies`, bilinear on the float values as the GPU filters them
 * (`out` = [R, G, B, A], see `StrataTexture.bedData`).
 */
export function sampleStrataBedData(strata: StrataTexture, strataT: number, facies: number, out: Float32Array): Float32Array {
  const width = strata.bedDataWidth;
  const rows = STRATA_FACIES_ROWS;
  const v = strata.bedValues;
  const t = strataT < 0 ? 0 : strataT > 1 ? 1 : strataT;
  const x = t * width - 0.5;
  const y = strataFaciesV(facies) * rows - 0.5;
  const xf = Math.floor(x);
  const yf = Math.floor(y);
  const fx = x - xf;
  const fy = y - yf;
  const x0 = Math.min(width - 1, Math.max(0, xf));
  const x1 = Math.min(width - 1, Math.max(0, xf + 1));
  const y0 = Math.min(rows - 1, Math.max(0, yf));
  const y1 = Math.min(rows - 1, Math.max(0, yf + 1));
  for (let c = 0; c < 4; c++) {
    const a = v[(y0 * width + x0) * 4 + c] * (1 - fx) + v[(y0 * width + x1) * 4 + c] * fx;
    const b = v[(y1 * width + x0) * 4 + c] * (1 - fx) + v[(y1 * width + x1) * 4 + c] * fx;
    out[c] = a * (1 - fy) + b * fy;
  }
  return out;
}

/**
 * Linear-light colour of the strata texture at strata coordinate `strataT` and facies coordinate `facies`
 * (`computeStrataFacies`), bilinear on level 0 exactly as the GPU filters it (sRGB decoded per texel, then
 * blended). Props and dynamic rocks use it to match the walls.
 */
export function sampleFormationColor(
  strata: StrataTexture,
  strataT: number,
  facies: number,
  target = new THREE.Color()
): THREE.Color {
  const { width, height, data } = strata;
  const t = strataT < 0 ? 0 : strataT > 1 ? 1 : strataT;
  const x = t * width - 0.5;
  const y = strataFaciesV(facies) * height - 0.5;
  const xf = Math.floor(x);
  const yf = Math.floor(y);
  const fx = x - xf;
  const fy = y - yf;
  const x0 = Math.min(width - 1, Math.max(0, xf));
  const x1 = Math.min(width - 1, Math.max(0, xf + 1));
  const y0 = Math.min(height - 1, Math.max(0, yf));
  const y1 = Math.min(height - 1, Math.max(0, yf + 1));
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  // No closure or array: dropped rockslide boulders sample this mid-ride
  let r = 0;
  let g = 0;
  let b = 0;
  for (let k = 0; k < 4; k++) {
    const i = k === 0 ? i00 : k === 1 ? i10 : k === 2 ? i01 : i11;
    const w = k === 0 ? w00 : k === 1 ? w10 : k === 2 ? w01 : w11;
    r += SRGB_TO_LINEAR[data[i]] * w;
    g += SRGB_TO_LINEAR[data[i + 1]] * w;
    b += SRGB_TO_LINEAR[data[i + 2]] * w;
  }
  return target.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
}

/** Placeholder bound before the first world: the default column at the default depth. */
export function createDefaultStrataTexture(mobileLite = false): StrataTexture {
  return createStrataTexture({ formations: DEFAULT_FORMATIONS }, 'KAIBAB-402', STRATA_MAX_ELEVATION, {
    width: mobileLite ? STRATA_TEXTURE_WIDTH_MOBILE : STRATA_TEXTURE_WIDTH,
  });
}
