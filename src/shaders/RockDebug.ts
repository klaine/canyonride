/**
 * DEV-only per-term ablation mask for the canyon rock shader (`?rockDbg=<bits>`, `__CANYON_RIDE__.setRockDebug`).
 *
 * Every snippet goes through `rockDbg()`, which returns '' unless the dev server is running AND the mask was
 * switched on, so production builds (and dev pages without `?rockDbg=`) compile byte-for-byte the same shader
 * source as before. Once on, the rock material adds `#define CANYON_ROCK_DEBUG 1` and an `int uRockDbg` uniform
 * and each bit switches one term off; the bits can then change live without a recompile.
 */

export const ROCK_DEBUG_BITS = {
  /** Strata LUT colour replaced by one flat sandstone tone (hardness kept) */
  lutFlat: 1,
  /** Chisel bedding ledges, vertical joints and lateral tilt (normal + joint AO) off */
  chiselOff: 2,
  /** Cliff/caprock photo albedo and its AO/roughness (ARM) neutral */
  photoAlbedoOff: 4,
  /** Photo normals (macro, micro, ultra-near) off */
  photoNormalOff: 8,
  /** Biome detail texture (`uBiomeRockDetail`: normal, AO, vein colour, micro-shadow) off */
  biomeDetailOff: 16,
  /** Macro sun shadow off: DEM visibility, far cascades, alcove AO */
  macroShadowOff: 32,
  /** Micro sun shadow off: normal-map horizon shadow, biome and trail micro-shadows */
  microShadowOff: 64,
  /** Desert varnish curtains and rockfall scars off */
  varnishOff: 128,
  /** Coconino / Wingate cross-bedding off */
  crossBedOff: 256,
  /** Broad `macroWeather` albedo patches off */
  macroWeatherOff: 512,
  /** Strata LUT smoothed over about +-13 m (7 taps) */
  lutSmooth: 1024,
  /** Strata facies rows off: every wall shows key row 0, and no bed warp */
  faciesOff: 2048,
  /** Albedo shows the triplanar weights (red = X, green = Y/top, blue = Z) */
  triplanarView: 4096,
  /** Albedo replaced by flat grey (lighting only) */
  greyAlbedo: 8192,
  /** Shading normal = smooth vertex normal (no maps, chisel or rubble relief) */
  flatNormal: 16384,
  /** Colour-only bed warp of the strata texture off (facies rows kept) */
  bedWarpOff: 32768,
  /** Bed-data ledges, lips, undercuts and partings off (joints and lateral tilt kept) */
  bedLedgesOff: 65536,
  /** Varnish not anchored under hard lips (no depth-below-lip decay) */
  lipVarnishOff: 131072,
  /** Albedo shows the bed data: red = metres to the nearest contact / 2, green = side (0 below, 1 above), blue = bed thickness / 20 m */
  bedDataView: 262144,
  /** Baked seeps at hard-over-soft contacts off (aWallMeta.b) */
  seepOff: 524288,
  /** Baked rim bleaching off (aWallMeta.a) */
  rimBleachOff: 1048576,
  /** Albedo shows the baked wall data: red = drip source, green = seep, blue = rim exposure */
  wallMetaView: 2097152,
  /** Far strata contacts drawn on the real wall blocks instead of the smoothed wall (aWallFlat, WallFlatten.ts) */
  wallFlatOff: 4194304,
  /** Trail dust coat on bedrock under the trail off, and with it the trail's rougher dust and its shade warming */
  trailDustOff: 8388608,
  /** Near bed-tone gain off (inside 140 m each bed's colour pushed away from its formation's ~12 m mip mean) */
  bedToneNearOff: 16777216,
  /** Near parting ledges off (inside 130 m, small steps at partings between beds of the same hardness) */
  partLedgeNearOff: 33554432,
  /** Near varnish runnels off (inside 110 m, a few thin plumb brown runnels inside a lighter streak stain) */
  varnishRunnelOff: 67108864,
  /** Near sub-beds off (inside 130 m, thin hashed beds with partings and tones inside table beds 2 m+ thick) */
  subBedNearOff: 134217728,
  /** Fallen blocks shaded like other prop rocks: strata at their own world height, boulder mineral tints */
  fallenSrcOff: 268435456,
} as const;

export const ROCK_DEBUG_UNIFORM: { value: number } = { value: 0 };

let enabled = false;

/** True once the mask is compiled into rock shaders (dev server only). */
export function rockDebugEnabled(): boolean {
  return import.meta.env.DEV && enabled;
}

/**
 * Sets the mask. Returns true when this call switched the debug variant on, i.e. rock materials must
 * recompile (`material.needsUpdate = true`) before the bits take effect.
 */
export function setRockDebugMask(bits: number): boolean {
  if (!import.meta.env.DEV) return false;
  ROCK_DEBUG_UNIFORM.value = Math.max(0, Math.floor(bits)) | 0;
  if (enabled) return false;
  enabled = true;
  return true;
}

/** GLSL snippet that exists only in the dev debug variant ('' otherwise, keeping production source unchanged). */
export function rockDbg(code: string): string {
  return rockDebugEnabled() ? code : '';
}

/** Parses `?rockDbg=` / `setRockDebug()` input: a number (`24`, `0x18`) or names joined by `,` / `+` (`grey,flatNormal`). */
export function parseRockDebugMask(input: string | number): number {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.max(0, Math.floor(input)) : 0;
  let bits = 0;
  for (const raw of input.split(/[,+|\s]+/)) {
    const tok = raw.trim();
    if (!tok) continue;
    const n = Number(tok);
    if (Number.isFinite(n)) {
      bits |= Math.max(0, Math.floor(n));
      continue;
    }
    const key = (Object.keys(ROCK_DEBUG_BITS) as (keyof typeof ROCK_DEBUG_BITS)[]).find(
      (k) => k.toLowerCase() === tok.toLowerCase() || k.toLowerCase().startsWith(tok.toLowerCase())
    );
    if (key) bits |= ROCK_DEBUG_BITS[key];
  }
  return bits;
}
