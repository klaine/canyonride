import * as THREE from 'three';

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

function noise1D(x: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash1i(i) * (1 - u) + hash1i(i + 1) * u;
}

function strataFbm1D(t: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 26.0;
  for (let o = 0; o < 4; o++) {
    sum += amp * noise1D(t * freq + o * 19.7);
    norm += amp;
    freq *= 2.13;
    amp *= 0.5;
  }
  return sum / norm;
}

/**
 * Two-tier Grand Canyon / Colorado Plateau profile matching reference imagery:
 * - Lower zone (0.0 -> talusTop): sweeping ~34 deg conical talus debris apron
 * - Upper zone (talusTop -> 1.0): sheer crenellated vertical caprock cliff wall with stepped benches
 * Allows spatially varying talusTop so talus cones rise high into chutes and drop low on headlands.
 */
export function canyonCliffAndTalusProfile(
  heightNorm: number,
  warp = 0,
  talusTop = 0.48
): number {
  const h = clamp01(heightNorm + warp * 0.035);
  const split = Math.max(0.26, Math.min(0.72, talusTop));

  if (h <= split) {
    const t = h / split;
    const concave = Math.pow(t, 0.88);
    return concave * 0.66;
  }

  // Sheer vertical crenellated caprock cliff with irregular stepped benches
  const c = (h - split) / (1.0 - split);
  const cliffBands = 4.0;
  const scaled = c * cliffBands;
  const idx = Math.floor(scaled);
  const f = scaled - idx;
  const riser = smoothstep(0.68, 0.96, f) * 0.72 + smoothstep(0.0, 0.68, f) * 0.28;
  const cliffRetreat = (idx + riser) / cliffBands;
  return 0.66 + cliffRetreat * 0.34;
}

/**
 * Stepped profile for isolated sandstone spires and mesa monoliths.
 */
export function strataWallProfile(heightNorm: number, warp = 0): number {
  const h = clamp01(heightNorm + warp * 0.04);
  const steps = 6.0;
  const scaled = h * steps;
  const idx = Math.floor(scaled);
  const f = scaled - idx;
  const bench = smoothstep(0.62, 0.95, f) * 0.70 + smoothstep(0.0, 0.62, f) * 0.30;
  return ((idx + bench) / steps) * (0.34 + 0.66 * smoothstep(0.0, 0.32, h));
}

interface PaletteStop {
  t: number;
  r: number;
  g: number;
  b: number;
  rough: number;
}

// Aperiodic Colorado Plateau geological units with unequal formation thicknesses:
// thick massive sandstone cliffs, thin dark recessed shale seams, and weathered slope units.
const STRATA_STOPS: PaletteStop[] = [
  { t: 0.00, r: 194, g: 147, b: 101, rough: 0.92 }, // Riverbank sandy wash
  { t: 0.07, r: 152, g: 103, b: 69,  rough: 0.90 }, // Lower Vishnu / Tapeats outcrop
  { t: 0.21, r: 142, g: 88,  b: 56,  rough: 0.88 }, // Thick Bright Angel slope shale
  { t: 0.25, r: 96,  g: 54,  b: 34,  rough: 0.84 }, // Thin dark ironstone marker seam
  { t: 0.29, r: 168, g: 94,  b: 56,  rough: 0.78 }, // Massive Redwall cliff base
  { t: 0.51, r: 160, g: 84,  b: 49,  rough: 0.79 }, // Massive Redwall cliff top (22% span!)
  { t: 0.56, r: 132, g: 73,  b: 46,  rough: 0.85 }, // Recessed Supai shale bench
  { t: 0.63, r: 184, g: 114, b: 71,  rough: 0.80 }, // Mid Supai sandstone ledge
  { t: 0.71, r: 150, g: 82,  b: 49,  rough: 0.83 }, // Upper Supai stepped cliff
  { t: 0.74, r: 110, g: 61,  b: 38,  rough: 0.87 }, // Thin dark Hermit shale recess
  { t: 0.77, r: 196, g: 144, b: 98,  rough: 0.80 }, // Massive Coconino buff sandstone cliff
  { t: 0.94, r: 188, g: 138, b: 92,  rough: 0.82 }, // Massive Kaibab caprock unit (17% span!)
  { t: 1.00, r: 174, g: 126, b: 86,  rough: 0.89 }, // Plateau desert rim crust
];

export function createStrataLUTTexture(): THREE.DataTexture {
  const width = 512;
  const data = new Uint8Array(width * 4);

  // Sparse aperiodic dark bedding seam positions
  const seamPositions = [0.142, 0.365, 0.448, 0.588, 0.672, 0.835, 0.892];

  for (let i = 0; i < width; i++) {
    const t = i / (width - 1);

    let s0 = STRATA_STOPS[0];
    let s1 = STRATA_STOPS[STRATA_STOPS.length - 1];
    for (let k = 0; k < STRATA_STOPS.length - 1; k++) {
      if (t >= STRATA_STOPS[k].t && t <= STRATA_STOPS[k + 1].t) {
        s0 = STRATA_STOPS[k];
        s1 = STRATA_STOPS[k + 1];
        break;
      }
    }

    const span = Math.max(0.0001, s1.t - s0.t);
    const localT = smoothstep(0, 1, (t - s0.t) / span);

    // Aperiodic 1D FBM sedimentary bed modulation (no periodic sine striping)
    const fbmMod = 0.86 + strataFbm1D(t) * 0.26;
    let seamDarken = 1.0;
    for (let s = 0; s < seamPositions.length; s++) {
      const d = Math.abs(t - seamPositions[s]);
      if (d < 0.011) {
        seamDarken *= 0.72 + (d / 0.011) * 0.28;
      }
    }

    const mod = fbmMod * seamDarken;
    const r = clamp01(((s0.r + (s1.r - s0.r) * localT) / 255) * mod);
    const g = clamp01(((s0.g + (s1.g - s0.g) * localT) / 255) * (mod * 0.99));
    const b = clamp01(((s0.b + (s1.b - s0.b) * localT) / 255) * (mod * 0.97));
    const rough = clamp01(s0.rough + (s1.rough - s0.rough) * localT + (1.0 - seamDarken) * 0.25);

    const idx = i * 4;
    data[idx] = Math.round(r * 255);
    data[idx + 1] = Math.round(g * 255);
    data[idx + 2] = Math.round(b * 255);
    data[idx + 3] = Math.round(rough * 255);
  }

  const tex = new THREE.DataTexture(data, width, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
