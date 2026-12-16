import * as THREE from 'three';

export interface ProceduralRockTextureSet {
  cliffNormalAO: THREE.DataTexture;
  cliffAlbedoRough: THREE.DataTexture;
  sandRippleNormalRough: THREE.DataTexture;
  setFastFilterMode: () => void;
  dispose: () => void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

function hash2i(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function periodicNoise2(u: number, v: number, freq: number, seed: number): number {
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

function periodicFbm2(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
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

interface VoronoiSample {
  f1: number;
  edge: number;
  planeVal: number;
  cellTone: number;
}

interface VoronoiGrid {
  countX: number;
  countY: number;
  ptsX: Float32Array;
  ptsY: Float32Array;
  tiltX: Float32Array;
  tiltY: Float32Array;
  tone: Float32Array;
}

function buildVoronoiGrid(
  countX: number,
  countY: number,
  jitterX: number,
  jitterY: number,
  seed: number
): VoronoiGrid {
  const total = countX * countY;
  const ptsX = new Float32Array(total);
  const ptsY = new Float32Array(total);
  const tiltX = new Float32Array(total);
  const tiltY = new Float32Array(total);
  const tone = new Float32Array(total);

  for (let cy = 0; cy < countY; cy++) {
    for (let cx = 0; cx < countX; cx++) {
      const idx = cy * countX + cx;
      const rx = hash2i(cx, cy, seed + 1);
      const ry = hash2i(cx, cy, seed + 2);
      ptsX[idx] = cx + 0.5 + (rx - 0.5) * jitterX;
      ptsY[idx] = cy + 0.5 + (ry - 0.5) * jitterY;
      tiltX[idx] = (hash2i(cx, cy, seed + 3) - 0.5) * 0.48;
      tiltY[idx] = (hash2i(cx, cy, seed + 4) - 0.5) * 0.42;
      tone[idx] = hash2i(cx, cy, seed + 5);
    }
  }
  return { countX, countY, ptsX, ptsY, tiltX, tiltY, tone };
}

function evalVoronoiGrid(grid: VoronoiGrid, u: number, v: number, out: VoronoiSample): void {
  const { countX, countY, ptsX, ptsY, tiltX, tiltY, tone } = grid;
  const px = u * countX;
  const py = v * countY;
  const baseX = Math.floor(px);
  const baseY = Math.floor(py);

  let d1 = 99.0;
  let d2 = 99.0;
  let bestIdx = 0;
  let bestRx = 0;
  let bestRy = 0;

  for (let dy = -1; dy <= 1; dy++) {
    const wy = (((baseY + dy) % countY) + countY) % countY;
    const offsetY = Math.floor((baseY + dy - wy) / countY) * countY;
    for (let dx = -1; dx <= 1; dx++) {
      const wx = (((baseX + dx) % countX) + countX) % countX;
      const offsetX = Math.floor((baseX + dx - wx) / countX) * countX;
      const idx = wy * countX + wx;
      const rx = ptsX[idx] + offsetX - px;
      const ry = ptsY[idx] + offsetY - py;
      const distSq = rx * rx + ry * ry;
      if (distSq < d1) {
        d2 = d1;
        d1 = distSq;
        bestIdx = idx;
        bestRx = rx;
        bestRy = ry;
      } else if (distSq < d2) {
        d2 = distSq;
      }
    }
  }

  const sd1 = Math.sqrt(d1);
  const sd2 = Math.sqrt(d2);
  out.f1 = sd1;
  out.edge = sd2 - sd1;
  out.planeVal = 0.5 + bestRx * tiltX[bestIdx] + bestRy * tiltY[bestIdx];
  out.cellTone = tone[bestIdx];
}

function buildNormalDataFromHeight(
  height: Float32Array,
  size: number,
  strength: number,
  alphaValues: Float32Array
): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  const mask = size - 1;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;

      const tl = height[ym * size + xm];
      const tc = height[ym * size + x];
      const tr = height[ym * size + xp];
      const ml = height[y * size + xm];
      const mr = height[y * size + xp];
      const bl = height[yp * size + xm];
      const bc = height[yp * size + x];
      const br = height[yp * size + xp];

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;

      let nx = -dx;
      let ny = -dy;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const i = (y * size + x) * 4;
      rgba[i] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      rgba[i + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      rgba[i + 2] = Math.round(clamp01(nz * 0.5 + 0.5) * 255);
      rgba[i + 3] = Math.round(clamp01(alphaValues[y * size + x]) * 255);
    }
  }
  return rgba;
}

/**
 * Synthesizes 3 seamlessly tileable 512x512 procedural PBR maps:
 * - cliffNormalAO: horizontal sedimentary sandstone beds & stepped ledges + subtle vertical joints
 * - cliffAlbedoRough: natural horizontal stratification tint & sandstone roughness (zero mud-crack outlines)
 * - sandRippleNormalRough: soft wind-blown desert sand ripples angled transversely + sand grain
 */
export function createProceduralRockTextures(maxAnisotropy = 4): ProceduralRockTextureSet {
  const size = 512;
  const total = size * size;
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));

  // --- 1 & 2. HORIZONTAL SEDIMENTARY SANDSTONE NORMAL + AO + ALBEDO ---
  const cliffHeight = new Float32Array(total);
  const cliffAO = new Float32Array(total);
  const cliffAlbedoData = new Uint8Array(total * 4);

  // Horizontally elongated sedimentary rock beds (wide along u, stacked tightly along v)
  const slabGrid = buildVoronoiGrid(3, 22, 0.85, 0.24, 101);
  const subSlabGrid = buildVoronoiGrid(8, 44, 0.88, 0.28, 207);
  const vSlab: VoronoiSample = { f1: 0, edge: 0, planeVal: 0, cellTone: 0 };
  const vSub: VoronoiSample = { f1: 0, edge: 0, planeVal: 0, cellTone: 0 };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      const fbmWarp = periodicFbm2(u, v, 4, 3, 41);
      const fbmRock = periodicFbm2(u, v, 16, 3, 83);
      const fbmFine = periodicFbm2(u, v, 32, 3, 149);
      const grain = periodicNoise2(u, v, 128, 127);

      // Gentle bedding undulation in v while preserving horizontal sedimentary continuity
      const wu = (u + (fbmRock - 0.5) * 0.035 + 1.0) % 1.0;
      const wv = (v + (fbmWarp - 0.5) * 0.025 + 1.0) % 1.0;

      evalVoronoiGrid(slabGrid, wu, wv, vSlab);
      evalVoronoiGrid(subSlabGrid, (wu + 0.23) % 1.0, (wv + 0.11) % 1.0, vSub);

      // Multi-scale horizontal sedimentary bedding shelves & sharp overhang recesses
      const bedV1 = v * 10.0 + (fbmWarp - 0.5) * 0.45;
      const f1 = bedV1 - Math.floor(bedV1);
      const shelf1 = smoothstep(0.06, 0.22, f1) * (1.0 - smoothstep(0.84, 0.98, f1) * 0.45);

      const bedV2 = v * 28.0 + (fbmRock - 0.5) * 0.38;
      const f2 = bedV2 - Math.floor(bedV2);
      const shelf2 = smoothstep(0.08, 0.28, f2) * (1.0 - smoothstep(0.82, 0.98, f2) * 0.35);

      // Subtle vertical joint notches (not dark polygon outlines)
      const jointCrack = smoothstep(0.015, 0.11, vSlab.edge);
      const subCrack = smoothstep(0.02, 0.12, vSub.edge);

      // Combine horizontal stepped rock strata + tilted sandstone slab faces + chiseled spall noise
      const combinedH =
        shelf1 * 0.46 +
        shelf2 * 0.22 +
        vSlab.planeVal * 0.24 * jointCrack +
        vSub.planeVal * 0.12 +
        fbmFine * 0.24 +
        grain * 0.05 -
        (1.0 - jointCrack) * 0.16 -
        (1.0 - subCrack) * 0.06;

      cliffHeight[idx] = combinedH;

      // Subtle cavity AO tucked into recessed bedding seams & occasional vertical cleavage
      const ao =
        (0.56 + 0.44 * shelf1) *
        (0.76 + 0.24 * shelf2) *
        (0.72 + 0.28 * jointCrack);
      cliffAO[idx] = clamp01(ao);

      // Subtle horizontal sedimentary banding + mild slab tone (no dark mud-crack outlines!)
      const sedShade = 0.86 + 0.20 * shelf1 + 0.08 * shelf2;
      const slabTone = 0.90 + vSlab.cellTone * 0.18;
      const crackShade = 0.76 + 0.24 * jointCrack * (0.85 + 0.15 * subCrack);
      const grainMod = 0.90 + fbmFine * 0.16 + grain * 0.06;

      const lum = clamp01(sedShade * slabTone * crackShade * grainMod * 0.95);
      const warmShift = (vSlab.cellTone - 0.5) * 0.06 + (shelf1 - 0.5) * 0.04;
      const r = clamp01(lum * (1.0 + warmShift));
      const g = clamp01(lum * (0.96 - warmShift * 0.2));
      const b = clamp01(lum * (0.92 - warmShift * 0.5));
      const rough = clamp01(0.72 + (1.0 - shelf1) * 0.18 + (1.0 - grain) * 0.09);

      const p4 = idx * 4;
      cliffAlbedoData[p4] = Math.round(r * 255);
      cliffAlbedoData[p4 + 1] = Math.round(g * 255);
      cliffAlbedoData[p4 + 2] = Math.round(b * 255);
      cliffAlbedoData[p4 + 3] = Math.round(rough * 255);
    }
  }

  const cliffNormalData = buildNormalDataFromHeight(cliffHeight, size, 3.0, cliffAO);

  // --- 3. WIND-BLOWN DESERT SAND RIPPLES + FINE GRAIN ---
  const sandHeight = new Float32Array(total);
  const sandRough = new Float32Array(total);
  const pebbleGrid = buildVoronoiGrid(14, 14, 0.85, 0.85, 313);
  const vPebble: VoronoiSample = { f1: 0, edge: 0, planeVal: 0, cellTone: 0 };
  const TWO_PI = Math.PI * 2;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      const warp = periodicFbm2(u, v, 4, 3, 503);
      const fine = periodicNoise2(u, v, 96, 611);
      const micro = periodicNoise2(u, v, 192, 719);

      // Transverse/diagonal gentle wind ripples (not parallel corduroy lines!)
      const phase = (u * 7.0 + v * 22.0 + (warp - 0.5) * 1.8) * TWO_PI;
      const baseWave = 0.5 + 0.5 * Math.sin(phase);
      const gentleRipple = Math.pow(baseWave, 1.35) + 0.08 * Math.sin(phase * 2.0 + 0.45);

      evalVoronoiGrid(pebbleGrid, u, v, vPebble);
      const pebbleBump =
        vPebble.cellTone > 0.78 ? (1.0 - smoothstep(0.08, 0.22, vPebble.f1)) * 0.28 : 0.0;

      sandHeight[idx] = gentleRipple * 0.34 + warp * 0.24 + fine * 0.14 + micro * 0.08 + pebbleBump;
      sandRough[idx] = clamp01(0.86 + micro * 0.10 - pebbleBump * 0.15);
    }
  }

  const sandNormalData = buildNormalDataFromHeight(sandHeight, size, 1.45, sandRough);

  const makeRepeatTexture = (data: Uint8Array): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = aniso;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    return tex;
  };

  const cliffNormalAO = makeRepeatTexture(cliffNormalData);
  const cliffAlbedoRough = makeRepeatTexture(cliffAlbedoData);
  const sandRippleNormalRough = makeRepeatTexture(sandNormalData);

  return {
    cliffNormalAO,
    cliffAlbedoRough,
    sandRippleNormalRough,
    setFastFilterMode() {
      for (const tex of [cliffNormalAO, cliffAlbedoRough, sandRippleNormalRough]) {
        tex.anisotropy = 1;
        tex.minFilter = THREE.LinearMipmapNearestFilter;
        tex.needsUpdate = true;
      }
    },
    dispose() {
      cliffNormalAO.dispose();
      cliffAlbedoRough.dispose();
      sandRippleNormalRough.dispose();
    },
  };
}
