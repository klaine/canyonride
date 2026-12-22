import * as THREE from 'three';
import type { CanyonBiomeId } from '../world/CanyonTheme';
import type { TextureQuality } from '../core/GraphicsSettings';
import type { TextureWorkerRequest, TextureWorkerResponse } from './TextureCompressionWorker';
import { FrameBudget, LoadingProgressCallback } from '../core/LoadingProgress';
import { clamp01, fillBiomeDetailRows, periodicFbm2, periodicNoise2, smoothstep } from './BiomeDetailData';

export interface PlankTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  armMap: THREE.Texture;
}

export interface ProceduralRockTextureSet {
  // Sandstone cliff wall (Poly Haven CC0: cliff_side)
  cliffDiff: { value: THREE.Texture };
  cliffNor: { value: THREE.Texture };
  cliffArm: { value: THREE.Texture };
  // Isotropic caprock / slickrock (Poly Haven CC0: rock_boulder_dry)
  caprockDiff: { value: THREE.Texture };
  caprockNor: { value: THREE.Texture };
  caprockArm: { value: THREE.Texture };
  // Desert scree / colluvium pebbles & gravel (Poly Haven CC0: sandy_gravel_02)
  gravelDiff: { value: THREE.Texture };
  gravelNor: { value: THREE.Texture };
  // High-res 1024x1024 (Ultra) / 512x512 (High/Med) angular faceted rocky gravel + embedded cobbles, a 2-layer array so
  // both maps cost the rock shader one sampler (it sits at the 16-sampler limit):
  // layer 0 RGB=normal, A=height; layer 1 R=crevice AO, G=stone mask, B=mineral tint index, A=roughness
  trailGravel: { value: THREE.DataArrayTexture };
  // Per-biome 1024x1024 (Ultra) / 512x512 geological detail map (RG=normal XY, B=displacement height, A=feature mask)
  /** Layer 0: the biome's own detail map. Layer 1 (every biome but Kaibab, whose map it is): jointed blocks. */
  biomeRockDetail: { value: THREE.DataArrayTexture };
  // Photoscanned weathered timber planks for suspension bridges & ramps
  planks: PlankTextureSet;
  /** 0 while using instant procedural fallback, 1 once cliff photoscan diffuse is resident */
  photoscanMix: { value: number };
  setBiome: (biomeId: CanyonBiomeId) => void;
  prepareBiomeAsync: (biomeId: CanyonBiomeId) => Promise<void>;
  setTextureQuality: (quality: TextureQuality) => void;
  setFastFilterMode: () => void;
  dispose: () => void;
}

function packBiomeDetailRgba(
  biomeId: CanyonBiomeId,
  size: number,
  height: Float32Array,
  feature: Float32Array
): Uint8Array {
  const total = size * size;
  // Pack RG = tangent-space normal XY, B = displacement height [0..1], A = biome geological feature mask
  const rgba = new Uint8Array(total * 4);
  const mask = size - 1;
  const baseNormalStrength =
    biomeId === 'black_gorge' || biomeId === 'himalaya'
      ? 3.8
      : biomeId === 'painted' || biomeId === 'alpine_gorge'
        ? 3.4
        : biomeId === 'marble'
          ? 2.4
          : 3.2;
  // Compensate Sobel texel spacing when synthesizing 1024x1024 maps so macro slopes match while fine cracks double in crispness
  const normalStrength = baseNormalStrength * Math.max(1.0, size / 512);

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

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * normalStrength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * normalStrength;
      const invLen = 1.0 / Math.hypot(-dx, -dy, 1.0);
      const nx = -dx * invLen;
      const ny = -dy * invLen;

      const p4 = (y * size + x) * 4;
      rgba[p4] = Math.round(clamp01(nx * 0.5 + 0.5) * 255);
      rgba[p4 + 1] = Math.round(clamp01(ny * 0.5 + 0.5) * 255);
      rgba[p4 + 2] = Math.round(clamp01(height[y * size + x]) * 255);
      rgba[p4 + 3] = Math.round(clamp01(feature[y * size + x]) * 255);
    }
  }

  return rgba;
}

/** Kaibab's jointed blocks per size, the wall-crack layer of every biome's map. */
const jointLayerCache = new Map<number, Uint8Array>();

function makeBiomeDetailTexture(
  biomeId: CanyonBiomeId,
  size: number,
  own: Uint8Array,
  joints: Uint8Array,
  configureTex: (tex: THREE.Texture, isSrgb: boolean) => THREE.Texture
): THREE.DataArrayTexture {
  let data = own;
  if (biomeId !== 'kaibab') {
    data = new Uint8Array(own.length * 2);
    data.set(own);
    data.set(joints, own.length);
  }
  const tex = new THREE.DataArrayTexture(data as Uint8Array<ArrayBuffer>, size, size, data.length / own.length);
  configureTex(tex, false);
  return tex;
}

/**
 * Synthesizes a seamless 512x512 (256x256 mobile) biome-specific geological micro-detail map:
 * - R, G: tangent-space normal XY
 * - B:    sculpted displacement height [0..1] for Parallax Occlusion Mapping & crevice AO
 * - A:    geological feature mask (veins, joints, mud-cracks, chalk flutes, cross-bedding)
 */
function buildBiomeGeologicalDetailTexture(
  biomeId: CanyonBiomeId,
  size: number,
  configureTex: (tex: THREE.Texture, isSrgb: boolean) => THREE.Texture
): THREE.DataArrayTexture {
  const build = (id: CanyonBiomeId): Uint8Array => {
    const height = new Float32Array(size * size);
    const feature = new Float32Array(size * size);
    fillBiomeDetailRows(id, size, height, feature, 0, size);
    return packBiomeDetailRgba(id, size, height, feature);
  };
  let joints = jointLayerCache.get(size);
  if (!joints) jointLayerCache.set(size, (joints = build('kaibab')));
  const own = biomeId === 'kaibab' ? joints : build(biomeId);
  return makeBiomeDetailTexture(biomeId, size, own, joints, configureTex);
}

async function buildBiomeGeologicalDetailTextureAsync(
  biomeId: CanyonBiomeId,
  size: number,
  configureTex: (tex: THREE.Texture, isSrgb: boolean) => THREE.Texture,
  budget: FrameBudget
): Promise<THREE.DataArrayTexture> {
  const build = async (id: CanyonBiomeId): Promise<Uint8Array> => {
    const height = new Float32Array(size * size);
    const feature = new Float32Array(size * size);
    const band = 32;
    for (let y = 0; y < size; y += band) {
      fillBiomeDetailRows(id, size, height, feature, y, Math.min(size, y + band));
      await budget.yieldIfNeeded();
    }
    const rgba = packBiomeDetailRgba(id, size, height, feature);
    await budget.yieldIfNeeded();
    return rgba;
  };
  let joints = jointLayerCache.get(size);
  if (!joints) jointLayerCache.set(size, (joints = await build('kaibab')));
  const own = biomeId === 'kaibab' ? joints : await build(biomeId);
  return makeBiomeDetailTexture(biomeId, size, own, joints, configureTex);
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

function makeSolidDataTexture(
  r: number,
  g: number,
  b: number,
  a: number,
  colorSpace: THREE.ColorSpace
): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds instant procedural fallback textures + asynchronously streams 1K CC0 photoscanned PBR
 * rock, slickrock, sand, scree gravel, and weathered timber maps from `./textures/`.
 */
interface TrailGravelBuffers {
  size: number;
  /** Two size x size RGBA8 layers back to back: normal + height, then AO / stone / tint / roughness. */
  layers: Uint8Array;
}

function proceduralDetailSizeFor(isMobileLite: boolean, quality: TextureQuality): number {
  if (isMobileLite) return 256;
  return quality === 'ultra' ? 1024 : 512;
}

function createTrailGravelRunner(gSize: number) {
  const TWO_PI = Math.PI * 2;
  const gScale = gSize / 512;
  const isUltraSize = gSize >= 1024;
  const isMobileSize = gSize <= 256;
  const gMask = gSize - 1;
  const gTotal = gSize * gSize;
  const gHeight = new Float32Array(gTotal);
  const gStone = new Float32Array(gTotal);
  const gTint = new Float32Array(gTotal);
  const gRough = new Float32Array(gTotal);
  const gCrevice = new Float32Array(gTotal).fill(1.0);

  let rngState = 0x5c3a1f29;
  const nextRand = () => {
    rngState = (rngState + 0x6d2b79f5) | 0;
    let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randRange = (a: number, b: number) => a + (b - a) * nextRand();

  const faceCos = new Float32Array(7);
  const faceSin = new Float32Array(7);
  const faceCut = new Float32Array(7);

  const stampAngularStone = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    rot: number,
    peakH: number,
    stoneMaskVal: number,
    tintVal: number,
    roughVal: number
  ) => {
    const numFaces = 5 + ((nextRand() * 3) | 0); // 5..7 planar fracture sides
    const baseAngle = nextRand() * TWO_PI;
    for (let f = 0; f < numFaces; f++) {
      const a = baseAngle + (f / numFaces) * TWO_PI + randRange(-0.24, 0.24);
      faceCos[f] = Math.cos(a);
      faceSin[f] = Math.sin(a);
      faceCut[f] = randRange(0.70, 0.96);
    }
    const cosR = Math.cos(-rot);
    const sinR = Math.sin(-rot);
    const invRx = 1 / rx;
    const invRy = 1 / ry;
    const tiltX = randRange(-0.18, 0.18);
    const tiltY = randRange(-0.18, 0.18);
    const crownFlat = randRange(0.42, 0.68);

    const bound = Math.ceil(Math.max(rx, ry) * 1.32);
    const x0 = Math.floor(cx) - bound;
    const x1 = Math.floor(cx) + bound;
    const y0 = Math.floor(cy) - bound;
    const y1 = Math.floor(cy) + bound;

    for (let py = y0; py <= y1; py++) {
      const dy = py - cy;
      const wy = py & gMask;
      const rowOff = wy * gSize;
      for (let px = x0; px <= x1; px++) {
        const dx = px - cx;
        const lx = (dx * cosR - dy * sinR) * invRx;
        const ly = (dx * sinR + dy * cosR) * invRy;
        const r2 = lx * lx + ly * ly;
        if (r2 > 1.72) continue;

        let maxProj = 0;
        for (let f = 0; f < numFaces; f++) {
          const proj = (lx * faceCos[f] + ly * faceSin[f]) / faceCut[f];
          if (proj > maxProj) maxProj = proj;
        }
        const polyD = maxProj * 0.84 + Math.sqrt(r2) * 0.18;
        if (polyD >= 1.28) continue;

        const idx = rowOff + (px & gMask);
        if (polyD < 1.0) {
          // Flat-topped / chipped angular rock shoulder rising sharply out of the packed dirt
          const shoulder = 1.0 - smoothstep(crownFlat, 1.0, polyD);
          const bevel = Math.pow(shoulder, 0.65);
          const chip = (lx * tiltX + ly * tiltY) * 0.24 * bevel;
          const baseUnder = Math.min(gHeight[idx], 0.24);
          const stoneH = baseUnder + peakH * bevel + chip;
          if (stoneH > gHeight[idx]) {
            const seam = Math.abs(stoneH - gHeight[idx]);
            if (gStone[idx] > 0.3 && seam < 0.08) {
              gCrevice[idx] = Math.min(gCrevice[idx], 0.58 + seam * 3.5);
            }
            gHeight[idx] = stoneH;
            const cov = smoothstep(1.0, 0.78, polyD) * stoneMaskVal;
            if (cov > gStone[idx] * 0.85) {
              gStone[idx] = Math.max(gStone[idx], cov);
              gTint[idx] = tintVal;
              gRough[idx] = roughVal;
            }
          }
        } else {
          // Subtle seated dirt-contact collar AO around each embedded stone
          const collar = 1.0 - (polyD - 1.0) / 0.28;
          gCrevice[idx] = Math.min(gCrevice[idx], 1.0 - collar * 0.34 * stoneMaskVal);
        }
      }
    }
  };

  const fillDirtRows = (yStart: number, yEnd: number) => {
    for (let y = yStart; y < yEnd; y++) {
      const v = y / gSize;
      for (let x = 0; x < gSize; x++) {
        const u = x / gSize;
        const idx = y * gSize + x;
        const baseMacro = periodicFbm2(u, v, 5, 3, 907);
        const baseMid = periodicFbm2(u, v, 18, 2, 1013);
        const grit = periodicNoise2(u, v, 96, 1117);
        const fineSand = isUltraSize ? periodicNoise2(u, v, 256, 1229) * 0.036 : 0.0;
        gHeight[idx] = 0.06 + baseMacro * 0.13 + baseMid * 0.08 + grit * 0.05 + fineSand;
        gTint[idx] = 0.45 + (baseMid - 0.5) * 0.25;
        gRough[idx] = clamp01(0.92 + (grit - 0.5) * 0.10);
      }
    }
  };

  const tier1Count = isMobileSize ? 360 : isUltraSize ? 2100 : 1500;
  const tier2Count = isMobileSize ? 110 : 380;
  const tier3Count = isMobileSize ? 20 : 58;

  const stampTier1Range = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const cx = nextRand() * gSize;
      const cy = nextRand() * gSize;
      const rx = randRange(2.6, 6.8) * gScale;
      const ry = rx * randRange(0.54, 0.94);
      stampAngularStone(cx, cy, Math.max(1.4, rx), Math.max(1.2, ry), nextRand() * TWO_PI, randRange(0.14, 0.30), 0.72, nextRand(), randRange(0.78, 0.94));
    }
  };

  const stampTier2Range = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const cx = nextRand() * gSize;
      const cy = nextRand() * gSize;
      const cluster = periodicFbm2(cx / gSize, cy / gSize, 3, 2, 1301);
      if (cluster < 0.34 && nextRand() > 0.35) continue;
      const rx = randRange(7.5, 16.5) * gScale;
      const ry = rx * randRange(0.52, 0.90);
      stampAngularStone(cx, cy, Math.max(2.5, rx), Math.max(2.0, ry), nextRand() * TWO_PI, randRange(0.28, 0.52), 0.92, nextRand(), randRange(0.74, 0.90));
    }
  };

  const stampTier3Range = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const cx = nextRand() * gSize;
      const cy = nextRand() * gSize;
      const rx = randRange(17.0, 34.0) * gScale;
      const ry = rx * randRange(0.50, 0.86);
      stampAngularStone(cx, cy, Math.max(5.0, rx), Math.max(4.0, ry), nextRand() * TWO_PI, randRange(0.44, 0.72), 1.0, nextRand(), randRange(0.72, 0.88));
    }
  };

  const finalizeGravel = (): TrailGravelBuffers => {
    // Normalize height to [0..1]
    let maxGH = 0.001;
    for (let i = 0; i < gTotal; i++) {
      if (gHeight[i] > maxGH) maxGH = gHeight[i];
    }
    const invMaxGH = 1.0 / maxGH;
    for (let i = 0; i < gTotal; i++) gHeight[i] *= invMaxGH;

    // Compute true multi-pixel local cavity AO via O(N) sliding-window separable box blur
    const blurTmp = new Float32Array(gTotal);
    const blurMean = new Float32Array(gTotal);
    const bRad = isMobileSize ? 3 : Math.round(5 * gScale);
    const invSpan = 1 / (bRad * 2 + 1);
    for (let y = 0; y < gSize; y++) {
      const row = y * gSize;
      let sum = 0;
      for (let k = -bRad; k <= bRad; k++) sum += gHeight[row + (k & gMask)];
      blurTmp[row] = sum * invSpan;
      for (let x = 1; x < gSize; x++) {
        sum += gHeight[row + ((x + bRad) & gMask)] - gHeight[row + ((x - bRad - 1) & gMask)];
        blurTmp[row + x] = sum * invSpan;
      }
    }
    for (let x = 0; x < gSize; x++) {
      let sum = 0;
      for (let k = -bRad; k <= bRad; k++) sum += blurTmp[(k & gMask) * gSize + x];
      blurMean[x] = sum * invSpan;
      for (let y = 1; y < gSize; y++) {
        sum += blurTmp[((y + bRad) & gMask) * gSize + x] - blurTmp[((y - bRad - 1) & gMask) * gSize + x];
        blurMean[y * gSize + x] = sum * invSpan;
      }
    }

    const layers = new Uint8Array(gTotal * 8);
    const gravelDataRgba = layers.subarray(gTotal * 4);
    for (let i = 0; i < gTotal; i++) {
      const cav = clamp01(0.74 + (gHeight[i] - blurMean[i]) * 2.65) * gCrevice[i];
      const p4 = i * 4;
      gravelDataRgba[p4] = Math.round(clamp01(cav) * 255);
      gravelDataRgba[p4 + 1] = Math.round(clamp01(gStone[i]) * 255);
      gravelDataRgba[p4 + 2] = Math.round(clamp01(gTint[i]) * 255);
      gravelDataRgba[p4 + 3] = Math.round(clamp01(gRough[i]) * 255);
    }

    layers.set(buildNormalDataFromHeight(gHeight, gSize, 4.4 * Math.max(1.0, gScale), gHeight), 0);
    return { size: gSize, layers };
  };

  return {
    gSize,
    tier1Count,
    tier2Count,
    tier3Count,
    fillDirtRows,
    stampTier1Range,
    stampTier2Range,
    stampTier3Range,
    finalizeGravel,
  };
}

function createProceduralRockTexturesFromBuffers(
  maxAnisotropy: number,
  renderer: THREE.WebGLRenderer | undefined,
  isMobileLite: boolean,
  gravel: TrailGravelBuffers,
  initialBiomeId: CanyonBiomeId,
  initialQuality: TextureQuality,
  initialBiomeTex?: THREE.DataArrayTexture
): ProceduralRockTextureSet {
  const hwMaxAniso = Math.max(1, maxAnisotropy);
  let fastMode = false;
  let disposed = false;
  let currentQuality: TextureQuality = initialQuality;
  let currentBiomeId: CanyonBiomeId = initialBiomeId;
  const allManaged: THREE.Texture[] = [];
  const mobileMaxTexDim = isMobileLite ? 512 : undefined;

  const targetAnisoFor = (quality: TextureQuality): number => {
    if (fastMode) return 1;
    if (isMobileLite) return Math.min(2, hwMaxAniso);
    if (quality === 'ultra') return Math.min(8, hwMaxAniso);
    if (quality === 'high') return Math.min(8, hwMaxAniso);
    return Math.min(4, hwMaxAniso);
  };

  let aniso = targetAnisoFor(currentQuality);
  let detailSize = gravel.size;

  const hasS3tc = renderer ? renderer.extensions.has('WEBGL_compressed_texture_s3tc') : false;
  const hasS3tcSrgb = renderer ? renderer.extensions.has('WEBGL_compressed_texture_s3tc_srgb') : false;

  const configureTex = (tex: THREE.Texture, isSrgb: boolean) => {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = fastMode ? THREE.LinearMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = fastMode ? 1 : aniso;
    tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    allManaged.push(tex);
    return tex;
  };

  const makeTrailGravelTex = (buf: TrailGravelBuffers): THREE.DataArrayTexture => {
    const tex = new THREE.DataArrayTexture(buf.layers, buf.size, buf.size, 2);
    configureTex(tex, false);
    return tex;
  };

  const gravelCache = new Map<number, THREE.DataArrayTexture>();
  const initialGravelTex = makeTrailGravelTex(gravel);
  gravelCache.set(gravel.size, initialGravelTex);
  const trailGravel = { value: initialGravelTex };

  // Per-biome cached geological normal + displacement height + feature mask textures keyed by `${size}:${biomeId}`
  const biomeTexCache = new Map<string, THREE.DataArrayTexture>();
  if (initialBiomeTex) {
    configureTex(initialBiomeTex, false);
    biomeTexCache.set(`${gravel.size}:${initialBiomeId}`, initialBiomeTex);
  }
  const getOrBuildBiomeTex = (biomeId: CanyonBiomeId, size = detailSize): THREE.DataArrayTexture => {
    const key = `${size}:${biomeId}`;
    const cached = biomeTexCache.get(key);
    if (cached) return cached;
    const built = buildBiomeGeologicalDetailTexture(biomeId, size, configureTex);
    biomeTexCache.set(key, built);
    return built;
  };
  const biomeRockDetail = { value: getOrBuildBiomeTex(initialBiomeId, detailSize) };

  // --- 2. Lightweight Procedural Fallbacks (active for ~30ms until photoscans decode, or if offline) ---
  const pSize = isMobileLite ? 64 : 128;
  const pTotal = pSize * pSize;
  const fbCliffDiffData = new Uint8Array(pTotal * 4);
  const fbCliffH = new Float32Array(pTotal);
  const fbCliffArmData = new Uint8Array(pTotal * 4);
  const fbOnes = new Float32Array(pTotal).fill(1);
  // Mean of the bed ramp below (1 - 0.08 - 0.18 / 2), kept as the softened beds' midpoint
  const FB_BED_MEAN = 0.83;

  for (let y = 0; y < pSize; y++) {
    const v = y / pSize;
    for (let x = 0; x < pSize; x++) {
      const u = x / pSize;
      const idx = y * pSize + x;
      const n1 = periodicFbm2(u, v, 6, 3, 101);
      const n2 = periodicFbm2(u, v, 18, 3, 211);
      const bed = smoothstep(0.08, 0.26, (v * 6 + (n1 - 0.5) * 0.35 + 10) % 1);
      // Beds soften like the photo's (scripts/deband_cliff_photo.py): albedo and AO keep 15% of the banding,
      // relief 40%, so offline play does not paint 2.25 m stripes on every wall.
      const bedTone = FB_BED_MEAN + (bed - FB_BED_MEAN) * 0.15;
      const bedRelief = FB_BED_MEAN + (bed - FB_BED_MEAN) * 0.4;
      const grain = n2 * 0.35 + n1 * 0.15;
      fbCliffH[idx] = bedRelief * 0.5 + grain;
      const ao = clamp01(0.55 + 0.45 * bedTone);
      const lum = clamp01(0.45 + 0.35 * (bedTone * 0.5 + grain));
      const p4 = idx * 4;
      fbCliffDiffData[p4] = Math.round(lum * 165);
      fbCliffDiffData[p4 + 1] = Math.round(lum * 124);
      fbCliffDiffData[p4 + 2] = Math.round(lum * 88);
      fbCliffDiffData[p4 + 3] = 255;
      fbCliffArmData[p4] = Math.round(ao * 255);
      fbCliffArmData[p4 + 1] = Math.round((0.88 - bedTone * 0.12) * 255);
      fbCliffArmData[p4 + 2] = 0;
      fbCliffArmData[p4 + 3] = 255;
    }
  }
  const fbCliffNorData = buildNormalDataFromHeight(fbCliffH, pSize, 2.4, fbOnes);

  const makeProcTex = (arr: Uint8Array, isSrgb: boolean) => {
    const t = new THREE.DataTexture(arr, pSize, pSize, THREE.RGBAFormat);
    return configureTex(t, isSrgb);
  };

  const fbCliffDiff = makeProcTex(fbCliffDiffData, true);
  const fbCliffNor = makeProcTex(fbCliffNorData, false);
  const fbCliffArm = makeProcTex(fbCliffArmData, false);
  const neutralDiff = makeSolidDataTexture(148, 136, 118, 255, THREE.SRGBColorSpace);
  const sandFbDiff = makeSolidDataTexture(166, 134, 98, 255, THREE.SRGBColorSpace);
  allManaged.push(neutralDiff, sandFbDiff);

  const cliffDiff = { value: fbCliffDiff as THREE.Texture };
  const cliffNor = { value: fbCliffNor as THREE.Texture };
  const cliffArm = { value: fbCliffArm as THREE.Texture };
  const caprockDiff = { value: neutralDiff as THREE.Texture };
  const caprockNor = { value: fbCliffNor as THREE.Texture };
  const caprockArm = { value: fbCliffArm as THREE.Texture };
  const gravelDiff = { value: sandFbDiff as THREE.Texture };
  const gravelNor = { value: fbCliffNor as THREE.Texture };
  const photoscanMix = { value: 0.0 };

  // --- 3. Stream Real 1K CC0 Photoscans via Off-Thread Worker + Hardware BC1/KTX2 Compression ---
  const loader = new THREE.TextureLoader();
  let texWorker: Worker | null = null;
  let nextTexJobId = 1;
  let pendingWorkerJobs = 0;
  const workerCallbacks = new Map<
    number,
    {
      onBc1: (res: Extract<TextureWorkerResponse, { kind: 'bc1' }>) => void;
      onBitmap: (bitmap: ImageBitmap) => void;
      onError: () => void;
    }
  >();

  if (typeof Worker !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    try {
      texWorker = new Worker(new URL('./TextureCompressionWorker.ts', import.meta.url), {
        type: 'module',
      });
      texWorker.onmessage = (ev: MessageEvent<TextureWorkerResponse>) => {
        const res = ev.data;
        const cb = workerCallbacks.get(res.id);
        workerCallbacks.delete(res.id);
        pendingWorkerJobs = Math.max(0, pendingWorkerJobs - 1);
        if (cb) {
          if (res.kind === 'bc1') cb.onBc1(res);
          else if (res.kind === 'bitmap') cb.onBitmap(res.bitmap);
          else cb.onError();
        }
        // Auto-terminate compression worker once all 14 photoscans are uploaded (zero idle RAM!)
        if (pendingWorkerJobs === 0 && workerCallbacks.size === 0 && texWorker) {
          texWorker.terminate();
          texWorker = null;
        }
      };
      texWorker.onerror = () => {
        for (const cb of workerCallbacks.values()) cb.onError();
        workerCallbacks.clear();
        pendingWorkerJobs = 0;
        texWorker?.terminate();
        texWorker = null;
      };
    } catch {
      texWorker = null;
    }
  }

  const resolveTexUrl = (file: string): string => {
    try {
      return new URL(`./textures/${file}`, document.baseURI).href;
    } catch {
      return `./textures/${file}`;
    }
  };

  const configureCompressedTex = (cTex: THREE.CompressedTexture, isSrgb: boolean) => {
    cTex.wrapS = THREE.RepeatWrapping;
    cTex.wrapT = THREE.RepeatWrapping;
    cTex.minFilter = fastMode ? THREE.LinearMipmapNearestFilter : THREE.LinearMipmapLinearFilter;
    cTex.magFilter = THREE.LinearFilter;
    cTex.generateMipmaps = false;
    cTex.flipY = false;
    cTex.anisotropy = fastMode ? 1 : aniso;
    cTex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    cTex.needsUpdate = true;
    allManaged.push(cTex);
    return cTex;
  };

  const streamInto = (
    holder: { value: THREE.Texture },
    file: string,
    isSrgb: boolean,
    onReady?: () => void,
    allowBlockCompress = true,
    packBlueFile?: string
  ) => {
    const fallbackLoad = () => {
      loader.load(
        `./textures/${file}`,
        (tex) => {
          configureTex(tex, isSrgb);
          holder.value = tex;
          if (onReady) onReady();
        },
        undefined,
        () => {}
      );
    };

    const canBc1 = allowBlockCompress && (isSrgb ? hasS3tc && hasS3tcSrgb : hasS3tc);
    if (texWorker) {
      const id = nextTexJobId++;
      pendingWorkerJobs++;
      workerCallbacks.set(id, {
        onBc1(res) {
          const cTex = new THREE.CompressedTexture(
            res.mipmaps as unknown as ImageData[],
            res.width,
            res.height,
            THREE.RGB_S3TC_DXT1_Format
          );
          configureCompressedTex(cTex, isSrgb);
          holder.value = cTex;
          if (onReady) onReady();
        },
        onBitmap(bitmap) {
          const bTex = new THREE.Texture(bitmap);
          bTex.flipY = false;
          configureTex(bTex, isSrgb);
          holder.value = bTex;
          if (onReady) onReady();
        },
        onError: fallbackLoad,
      });
      const req: TextureWorkerRequest = {
        id,
        url: resolveTexUrl(file),
        packBlueChannelUrl: packBlueFile ? resolveTexUrl(packBlueFile) : undefined,
        compressBc1: canBc1,
        isSrgb,
        maxDimension: mobileMaxTexDim,
      };
      texWorker.postMessage(req);
      return;
    }

    fallbackLoad();
  };

  let cliffLoadedCount = 0;
  const markCliffLoaded = () => {
    cliffLoadedCount++;
    if (cliffLoadedCount >= 3) photoscanMix.value = 1.0;
  };

  // Ultra desktop loads full lossless 8-bit sRGB photoscans (zero BC1 4x4 block quantization);
  // High/Med & Mobile use hardware S3TC BC1 (~8x lower VRAM). ARM & normal maps always stay 8-bit lossless.
  const allowBc1Diffuse = isMobileLite || currentQuality !== 'ultra';
  let diffuseIsLossless = !allowBc1Diffuse;
  let losslessUpgradeStarted = false;
  let ultraDetailUpgradeInFlight = false;

  streamInto(cliffDiff, 'cliff_side_diff_1k.jpg', true, markCliffLoaded, allowBc1Diffuse);
  streamInto(cliffNor, 'cliff_side_nor_gl_1k.jpg', false, markCliffLoaded, false);
  streamInto(cliffArm, 'cliff_side_arm_1k.jpg', false, markCliffLoaded, false);

  streamInto(caprockDiff, 'rock_boulder_dry_diff_1k.jpg', true, undefined, allowBc1Diffuse);
  streamInto(caprockNor, 'rock_boulder_dry_nor_gl_1k.jpg', false, undefined, false);
  streamInto(caprockArm, 'rock_boulder_dry_arm_1k.jpg', false, undefined, false);

  streamInto(gravelDiff, 'sandy_gravel_02_diff_1k.jpg', true, undefined, allowBc1Diffuse);
  streamInto(gravelNor, 'sandy_gravel_02_nor_gl_1k.jpg', false, undefined, false);

  const upgradeDiffuseToLosslessAsync = () => {
    if (diffuseIsLossless || losslessUpgradeStarted || isMobileLite || fastMode || disposed) return;
    losslessUpgradeStarted = true;
    const upgradeOne = async (holder: { value: THREE.Texture }, file: string) => {
      try {
        if (typeof createImageBitmap !== 'undefined') {
          const resp = await fetch(resolveTexUrl(file));
          if (!resp.ok || disposed) return;
          const blob = await resp.blob();
          const bitmap = await createImageBitmap(blob, {
            imageOrientation: 'flipY',
            premultiplyAlpha: 'none',
          });
          if (disposed) {
            bitmap.close();
            return;
          }
          const bTex = new THREE.Texture(bitmap);
          bTex.flipY = false;
          configureTex(bTex, true);
          holder.value = bTex;
          return;
        }
      } catch {
        // fall through to TextureLoader
      }
      if (disposed) return;
      loader.load(`./textures/${file}`, (tex) => {
        if (disposed) {
          tex.dispose();
          return;
        }
        configureTex(tex, true);
        holder.value = tex;
      });
    };
    void Promise.all([
      upgradeOne(cliffDiff, 'cliff_side_diff_1k.jpg'),
      upgradeOne(caprockDiff, 'rock_boulder_dry_diff_1k.jpg'),
      upgradeOne(gravelDiff, 'sandy_gravel_02_diff_1k.jpg'),
    ]).then(() => {
      if (!disposed) diffuseIsLossless = true;
    });
  };

  const upgradeProceduralDetailSizeAsync = async (targetSize: number) => {
    if (disposed || isMobileLite || fastMode) return;
    if (gravelCache.has(targetSize)) {
      trailGravel.value = gravelCache.get(targetSize)!;
    } else if (!ultraDetailUpgradeInFlight) {
      ultraDetailUpgradeInFlight = true;
      try {
        const budget = new FrameBudget(10);
        const runner = createTrailGravelRunner(targetSize);
        for (let y = 0; y < targetSize; y += 64) {
          if (disposed) return;
          runner.fillDirtRows(y, Math.min(targetSize, y + 64));
          await budget.yieldIfNeeded();
        }
        for (let i = 0; i < runner.tier1Count; i += 250) {
          if (disposed) return;
          runner.stampTier1Range(i, Math.min(runner.tier1Count, i + 250));
          await budget.yieldIfNeeded();
        }
        for (let i = 0; i < runner.tier2Count; i += 100) {
          if (disposed) return;
          runner.stampTier2Range(i, Math.min(runner.tier2Count, i + 100));
          await budget.yieldIfNeeded();
        }
        if (disposed) return;
        runner.stampTier3Range(0, runner.tier3Count);
        await budget.yieldIfNeeded();
        if (disposed) return;
        const upgraded = runner.finalizeGravel();
        await budget.yieldIfNeeded();
        if (disposed) return;
        const gravelTex = makeTrailGravelTex(upgraded);
        gravelCache.set(targetSize, gravelTex);
        if (detailSize === targetSize) {
          trailGravel.value = gravelTex;
        }
      } finally {
        ultraDetailUpgradeInFlight = false;
      }
    }

    if (disposed || detailSize !== targetSize) return;
    const activeBiome = currentBiomeId;
    const key = `${targetSize}:${activeBiome}`;
    const existing = biomeTexCache.get(key);
    if (existing) {
      biomeRockDetail.value = existing;
      return;
    }
    const budget = new FrameBudget(10);
    const built = await buildBiomeGeologicalDetailTextureAsync(activeBiome, targetSize, configureTex, budget);
    if (disposed) {
      built.dispose();
      return;
    }
    biomeTexCache.set(key, built);
    if (currentBiomeId === activeBiome && detailSize === targetSize) {
      biomeRockDetail.value = built;
    }
  };

  // Weathered timber planks for suspension bridges & kicker lips (decoded off-main-thread in-place)
  const loadStandardTex = (
    file: string,
    isSrgb: boolean,
    repeatX: number,
    repeatY: number,
    fallbackRgba: [number, number, number, number]
  ) => {
    if (texWorker) {
      const placeholderCanvas = document.createElement('canvas');
      placeholderCanvas.width = 1;
      placeholderCanvas.height = 1;
      const pCtx = placeholderCanvas.getContext('2d');
      if (pCtx) {
        pCtx.fillStyle = `rgba(${fallbackRgba[0]},${fallbackRgba[1]},${fallbackRgba[2]},${fallbackRgba[3] / 255})`;
        pCtx.fillRect(0, 0, 1, 1);
      }

      const tex: THREE.Texture = new THREE.Texture(placeholderCanvas);
      configureTex(tex, isSrgb);
      tex.repeat.set(repeatX, repeatY);

      const id = nextTexJobId++;
      pendingWorkerJobs++;
      workerCallbacks.set(id, {
        onBc1() {},
        onBitmap(bitmap) {
          tex.image = bitmap;
          tex.flipY = false;
          tex.needsUpdate = true;
        },
        onError() {
          loader.load(`./textures/${file}`, (loaded) => {
            tex.image = loaded.image;
            tex.flipY = true;
            tex.needsUpdate = true;
          });
        },
      });
      const req: TextureWorkerRequest = {
        id,
        url: resolveTexUrl(file),
        compressBc1: false,
        maxDimension: mobileMaxTexDim,
      };
      texWorker.postMessage(req);
      return tex;
    }

    const tex = loader.load(`./textures/${file}`);
    configureTex(tex, isSrgb);
    tex.repeat.set(repeatX, repeatY);
    return tex;
  };
  const planks: PlankTextureSet = {
    map: loadStandardTex('weathered_planks_diff_1k.jpg', true, 1, 1, [142, 112, 84, 255]),
    normalMap: loadStandardTex('weathered_planks_nor_gl_1k.jpg', false, 1, 1, [128, 128, 255, 255]),
    armMap: loadStandardTex('weathered_planks_arm_1k.jpg', false, 1, 1, [220, 225, 0, 255]),
  };

  return {
    cliffDiff,
    cliffNor,
    cliffArm,
    caprockDiff,
    caprockNor,
    caprockArm,
    gravelDiff,
    gravelNor,
    trailGravel,
    biomeRockDetail,
    planks,
    photoscanMix,
    setBiome(biomeId: CanyonBiomeId) {
      currentBiomeId = biomeId;
      biomeRockDetail.value = getOrBuildBiomeTex(biomeId, detailSize);
    },
    async prepareBiomeAsync(biomeId: CanyonBiomeId) {
      currentBiomeId = biomeId;
      const targetSize = detailSize;
      const key = `${targetSize}:${biomeId}`;
      const cached = biomeTexCache.get(key);
      if (cached) {
        biomeRockDetail.value = cached;
        return;
      }
      const budget = new FrameBudget(12);
      const built = await buildBiomeGeologicalDetailTextureAsync(biomeId, targetSize, configureTex, budget);
      if (disposed) {
        built.dispose();
        return;
      }
      biomeTexCache.set(key, built);
      if (currentBiomeId === biomeId && detailSize === targetSize) {
        biomeRockDetail.value = built;
      }
    },
    setTextureQuality(quality: TextureQuality) {
      currentQuality = quality;
      if (fastMode) return;
      const nextAniso = targetAnisoFor(quality);
      if (nextAniso !== aniso) {
        aniso = nextAniso;
        for (const tex of allManaged) {
          tex.anisotropy = aniso;
        }
      }
      if (!isMobileLite) {
        const nextDetailSize = proceduralDetailSizeFor(false, quality);
        if (nextDetailSize !== detailSize) {
          detailSize = nextDetailSize;
          const cachedGravel = gravelCache.get(nextDetailSize);
          if (cachedGravel) {
            trailGravel.value = cachedGravel;
          }
          const cachedBiome = biomeTexCache.get(`${nextDetailSize}:${currentBiomeId}`);
          if (cachedBiome) {
            biomeRockDetail.value = cachedBiome;
          }
          if (!cachedGravel || !cachedBiome) {
            void upgradeProceduralDetailSizeAsync(nextDetailSize);
          }
        }
        if (quality === 'ultra') {
          upgradeDiffuseToLosslessAsync();
        }
      }
    },
    setFastFilterMode() {
      fastMode = true;
      aniso = 1;
      for (const tex of allManaged) {
        tex.anisotropy = 1;
        tex.minFilter = THREE.LinearMipmapNearestFilter;
        tex.needsUpdate = true;
      }
    },
    dispose() {
      disposed = true;
      if (texWorker) {
        texWorker.terminate();
        texWorker = null;
      }
      for (const tex of allManaged) {
        if (typeof ImageBitmap !== 'undefined' && tex.image instanceof ImageBitmap) {
          tex.image.close();
        }
        tex.dispose();
      }
    },
  };
}

export function createProceduralRockTextures(
  maxAnisotropy = 16,
  renderer?: THREE.WebGLRenderer,
  isMobileLite = false,
  initialBiomeId: CanyonBiomeId = 'kaibab',
  initialQuality: TextureQuality = 'ultra'
): ProceduralRockTextureSet {
  const gSize = proceduralDetailSizeFor(isMobileLite, initialQuality);
  const runner = createTrailGravelRunner(gSize);
  runner.fillDirtRows(0, runner.gSize);
  runner.stampTier1Range(0, runner.tier1Count);
  runner.stampTier2Range(0, runner.tier2Count);
  runner.stampTier3Range(0, runner.tier3Count);
  const gravel = runner.finalizeGravel();
  return createProceduralRockTexturesFromBuffers(
    maxAnisotropy,
    renderer,
    isMobileLite,
    gravel,
    initialBiomeId,
    initialQuality
  );
}

/**
 * Time-sliced async rock texture synthesizer: yields between row bands & stone tiers
 * so initial startup stays smooth and updates progress without freezing the browser.
 */
export async function createProceduralRockTexturesAsync(
  maxAnisotropy = 16,
  renderer?: THREE.WebGLRenderer,
  isMobileLite = false,
  initialBiomeId: CanyonBiomeId = 'kaibab',
  onProgress?: LoadingProgressCallback,
  initialQuality: TextureQuality = 'ultra'
): Promise<ProceduralRockTextureSet> {
  const budget = new FrameBudget(12);
  const gSize = proceduralDetailSizeFor(isMobileLite, initialQuality);
  const runner = createTrailGravelRunner(gSize);

  onProgress?.(0.05, 'SYNTHESIZING ROCK TEXTURES', 'TRAIL GRAVEL');
  for (let y = 0; y < gSize; y += 64) {
    runner.fillDirtRows(y, Math.min(gSize, y + 64));
    await budget.yieldIfNeeded();
  }
  onProgress?.(0.22, 'SYNTHESIZING ROCK TEXTURES', 'CRUSHED STONES');
  for (let i = 0; i < runner.tier1Count; i += 250) {
    runner.stampTier1Range(i, Math.min(runner.tier1Count, i + 250));
    await budget.yieldIfNeeded();
  }
  for (let i = 0; i < runner.tier2Count; i += 100) {
    runner.stampTier2Range(i, Math.min(runner.tier2Count, i + 100));
    await budget.yieldIfNeeded();
  }
  runner.stampTier3Range(0, runner.tier3Count);
  await budget.yieldIfNeeded();

  onProgress?.(0.55, 'SYNTHESIZING ROCK TEXTURES', 'GRAVEL NORMALS & AO');
  const gravel = runner.finalizeGravel();
  await budget.yieldIfNeeded();

  onProgress?.(0.68, 'SYNTHESIZING ROCK TEXTURES', 'BIOME STRATA DETAIL');
  const passThrough = (tex: THREE.Texture) => tex;
  const initialBiomeTex = await buildBiomeGeologicalDetailTextureAsync(initialBiomeId, gSize, passThrough, budget);
  onProgress?.(0.95, 'SYNTHESIZING ROCK TEXTURES', 'STREAMING PHOTOSCANS');
  await budget.yieldIfNeeded();

  const set = createProceduralRockTexturesFromBuffers(
    maxAnisotropy,
    renderer,
    isMobileLite,
    gravel,
    initialBiomeId,
    initialQuality,
    initialBiomeTex
  );
  onProgress?.(1.0, 'ROCK TEXTURES READY');
  return set;
}
