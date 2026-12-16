import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { TextureWorkerRequest, TextureWorkerResponse } from './TextureCompressionWorker';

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
  cliffDisp: { value: THREE.Texture };
  // Isotropic caprock / slickrock (Poly Haven CC0: rock_boulder_dry)
  caprockDiff: { value: THREE.Texture };
  caprockNor: { value: THREE.Texture };
  caprockArm: { value: THREE.Texture };
  // Desert hardpan & fine sand (Poly Haven CC0: dense_sand)
  sandDiff: { value: THREE.Texture };
  sandNor: { value: THREE.Texture };
  // Desert scree / colluvium pebbles & gravel (Poly Haven CC0: sandy_gravel_02)
  gravelDiff: { value: THREE.Texture };
  gravelNor: { value: THREE.Texture };
  // Procedural transverse wind-ripple normal + micro-roughness overlay
  sandRippleNormalRough: THREE.DataTexture;
  // High-res 512x512 angular faceted rocky gravel + embedded cobbles (RGB=normal, A=height for POM/micro-shadow)
  trailGravelNor: THREE.DataTexture;
  // Packed 512x512 gravel metadata (R=crevice AO, G=stone mask, B=mineral tint index, A=roughness)
  trailGravelData: THREE.DataTexture;
  // Photoscanned weathered timber planks for suspension bridges & ramps
  planks: PlankTextureSet;
  /** 0 while using instant procedural fallback, 1 once cliff photoscan diffuse is resident */
  photoscanMix: { value: number };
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
export function createProceduralRockTextures(
  maxAnisotropy = 8,
  renderer?: THREE.WebGLRenderer,
  isMobileLite = false
): ProceduralRockTextureSet {
  const aniso = isMobileLite ? Math.min(2, Math.max(1, maxAnisotropy)) : Math.min(16, Math.max(1, maxAnisotropy));
  const allManaged: THREE.Texture[] = [];
  let fastMode = false;
  const mobileMaxTexDim = isMobileLite ? 512 : undefined;

  const hasS3tc = renderer ? renderer.extensions.has('WEBGL_compressed_texture_s3tc') : false;
  const hasS3tcSrgb = renderer ? renderer.extensions.has('WEBGL_compressed_texture_s3tc_srgb') : false;

  let ktx2Loader: KTX2Loader | null = null;
  const getKtx2Loader = (): KTX2Loader | null => {
    if (!renderer) return null;
    if (!ktx2Loader) {
      ktx2Loader = new KTX2Loader();
      ktx2Loader.setTranscoderPath('./basis/');
      ktx2Loader.detectSupport(renderer);
    }
    return ktx2Loader;
  };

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

  // --- 1. Procedural Wind-Blown Sand Ripple Normal + Micro-Roughness Overlay (256x256 desktop / 128x128 mobile) ---
  const rSize = isMobileLite ? 128 : 256;
  const rTotal = rSize * rSize;
  const sandHeight = new Float32Array(rTotal);
  const sandRough = new Float32Array(rTotal);
  const TWO_PI = Math.PI * 2;

  for (let y = 0; y < rSize; y++) {
    const v = y / rSize;
    for (let x = 0; x < rSize; x++) {
      const u = x / rSize;
      const idx = y * rSize + x;
      const warp = periodicFbm2(u, v, 4, 3, 503);
      const fine = periodicNoise2(u, v, 64, 611);
      const micro = periodicNoise2(u, v, 128, 719);
      const phase = (u * 6.0 + v * 19.0 + (warp - 0.5) * 2.1) * TWO_PI;
      const baseWave = 0.5 + 0.5 * Math.sin(phase);
      const gentleRipple = Math.pow(baseWave, 1.4) + 0.08 * Math.sin(phase * 2.0 + 0.45);

      sandHeight[idx] = gentleRipple * 0.34 + warp * 0.22 + fine * 0.12 + micro * 0.08;
      sandRough[idx] = clamp01(0.84 + micro * 0.12 - smoothstep(0.65, 0.95, gentleRipple) * 0.06);
    }
  }
  const sandNormalData = buildNormalDataFromHeight(sandHeight, rSize, 1.35, sandRough);
  const sandRippleNormalRough = new THREE.DataTexture(sandNormalData, rSize, rSize, THREE.RGBAFormat);
  configureTex(sandRippleNormalRough, false);

  // --- 1b. Angular Faceted Rocky Gravel & Embedded Cobble Height / Normal / AO Maps (512x512 desktop / 256x256 mobile) ---
  const gSize = isMobileLite ? 256 : 512;
  const gScale = gSize / 512;
  const gMask = gSize - 1;
  const gTotal = gSize * gSize;
  const gHeight = new Float32Array(gTotal);
  const gStone = new Float32Array(gTotal);
  const gTint = new Float32Array(gTotal);
  const gRough = new Float32Array(gTotal);
  const gCrevice = new Float32Array(gTotal).fill(1.0);

  // Coarse pitted compacted dirt matrix underneath the gravel stones
  for (let y = 0; y < gSize; y++) {
    const v = y / gSize;
    for (let x = 0; x < gSize; x++) {
      const u = x / gSize;
      const idx = y * gSize + x;
      const baseMacro = periodicFbm2(u, v, 5, 3, 907);
      const baseMid = periodicFbm2(u, v, 18, 2, 1013);
      const grit = periodicNoise2(u, v, 96, 1117);
      gHeight[idx] = 0.06 + baseMacro * 0.13 + baseMid * 0.08 + grit * 0.05;
      gTint[idx] = 0.45 + (baseMid - 0.5) * 0.25;
      gRough[idx] = clamp01(0.92 + (grit - 0.5) * 0.10);
    }
  }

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

  // Tier 1: Fine angular crushed grit & tiny pebbles (carpet the dirt matrix)
  const tier1Count = isMobileLite ? 360 : 1500;
  for (let i = 0; i < tier1Count; i++) {
    const cx = nextRand() * gSize;
    const cy = nextRand() * gSize;
    const rx = randRange(2.6, 6.8) * gScale;
    const ry = rx * randRange(0.54, 0.94);
    stampAngularStone(cx, cy, Math.max(1.4, rx), Math.max(1.2, ry), nextRand() * TWO_PI, randRange(0.14, 0.30), 0.72, nextRand(), randRange(0.78, 0.94));
  }

  // Tier 2: Medium chunky crushed canyon gravel (organically clustered into rocky pockets)
  const tier2Count = isMobileLite ? 110 : 380;
  for (let i = 0; i < tier2Count; i++) {
    const cx = nextRand() * gSize;
    const cy = nextRand() * gSize;
    const cluster = periodicFbm2(cx / gSize, cy / gSize, 3, 2, 1301);
    if (cluster < 0.34 && nextRand() > 0.35) continue;
    const rx = randRange(7.5, 16.5) * gScale;
    const ry = rx * randRange(0.52, 0.90);
    stampAngularStone(cx, cy, Math.max(2.5, rx), Math.max(2.0, ry), nextRand() * TWO_PI, randRange(0.28, 0.52), 0.92, nextRand(), randRange(0.74, 0.90));
  }

  // Tier 3: Large embedded flat sandstone cobbles & fractured rock chunks
  const tier3Count = isMobileLite ? 20 : 58;
  for (let i = 0; i < tier3Count; i++) {
    const cx = nextRand() * gSize;
    const cy = nextRand() * gSize;
    const rx = randRange(17.0, 34.0) * gScale;
    const ry = rx * randRange(0.50, 0.86);
    stampAngularStone(cx, cy, Math.max(5.0, rx), Math.max(4.0, ry), nextRand() * TWO_PI, randRange(0.44, 0.72), 1.0, nextRand(), randRange(0.72, 0.88));
  }

  // Normalize height to [0..1]
  let maxGH = 0.001;
  for (let i = 0; i < gTotal; i++) {
    if (gHeight[i] > maxGH) maxGH = gHeight[i];
  }
  const invMaxGH = 1.0 / maxGH;
  for (let i = 0; i < gTotal; i++) gHeight[i] *= invMaxGH;

  // Compute true multi-pixel local cavity AO from (height - localAverage) * contactCrevice
  const blurTmp = new Float32Array(gTotal);
  const blurMean = new Float32Array(gTotal);
  const bRad = isMobileLite ? 3 : 5;
  const invSpan = 1 / (bRad * 2 + 1);
  for (let y = 0; y < gSize; y++) {
    const row = y * gSize;
    for (let x = 0; x < gSize; x++) {
      let sum = 0;
      for (let k = -bRad; k <= bRad; k++) sum += gHeight[row + ((x + k) & gMask)];
      blurTmp[row + x] = sum * invSpan;
    }
  }
  for (let y = 0; y < gSize; y++) {
    for (let x = 0; x < gSize; x++) {
      let sum = 0;
      for (let k = -bRad; k <= bRad; k++) sum += blurTmp[((y + k) & gMask) * gSize + x];
      blurMean[y * gSize + x] = sum * invSpan;
    }
  }

  const gravelDataRgba = new Uint8Array(gTotal * 4);
  for (let i = 0; i < gTotal; i++) {
    const cav = clamp01(0.74 + (gHeight[i] - blurMean[i]) * 2.65) * gCrevice[i];
    const p4 = i * 4;
    gravelDataRgba[p4] = Math.round(clamp01(cav) * 255);
    gravelDataRgba[p4 + 1] = Math.round(clamp01(gStone[i]) * 255);
    gravelDataRgba[p4 + 2] = Math.round(clamp01(gTint[i]) * 255);
    gravelDataRgba[p4 + 3] = Math.round(clamp01(gRough[i]) * 255);
  }

  const trailGravelNorData = buildNormalDataFromHeight(gHeight, gSize, 4.4, gHeight);
  const trailGravelNor = new THREE.DataTexture(trailGravelNorData, gSize, gSize, THREE.RGBAFormat);
  configureTex(trailGravelNor, false);

  const trailGravelData = new THREE.DataTexture(gravelDataRgba, gSize, gSize, THREE.RGBAFormat);
  configureTex(trailGravelData, false);

  // --- 2. Lightweight Procedural Fallbacks (active for ~30ms until photoscans decode, or if offline) ---
  const pSize = isMobileLite ? 64 : 128;
  const pTotal = pSize * pSize;
  const fbCliffDiffData = new Uint8Array(pTotal * 4);
  const fbCliffH = new Float32Array(pTotal);
  const fbCliffArmData = new Uint8Array(pTotal * 4);
  const fbCliffDispData = new Uint8Array(pTotal * 4);
  const fbOnes = new Float32Array(pTotal).fill(1);

  for (let y = 0; y < pSize; y++) {
    const v = y / pSize;
    for (let x = 0; x < pSize; x++) {
      const u = x / pSize;
      const idx = y * pSize + x;
      const n1 = periodicFbm2(u, v, 6, 3, 101);
      const n2 = periodicFbm2(u, v, 18, 3, 211);
      const bed = smoothstep(0.08, 0.26, (v * 6 + (n1 - 0.5) * 0.35 + 10) % 1);
      const h = bed * 0.5 + n2 * 0.35 + n1 * 0.15;
      fbCliffH[idx] = h;
      const ao = clamp01(0.55 + 0.45 * bed);
      const lum = clamp01(0.45 + 0.35 * h);
      const p4 = idx * 4;
      fbCliffDiffData[p4] = Math.round(lum * 165);
      fbCliffDiffData[p4 + 1] = Math.round(lum * 124);
      fbCliffDiffData[p4 + 2] = Math.round(lum * 88);
      fbCliffDiffData[p4 + 3] = 255;
      const dByte = Math.round(clamp01(h) * 255);
      fbCliffArmData[p4] = Math.round(ao * 255);
      fbCliffArmData[p4 + 1] = Math.round((0.88 - bed * 0.12) * 255);
      fbCliffArmData[p4 + 2] = dByte; // Pack displacement height into unused B channel of ARM!
      fbCliffArmData[p4 + 3] = 255;
      fbCliffDispData[p4] = dByte;
      fbCliffDispData[p4 + 1] = dByte;
      fbCliffDispData[p4 + 2] = dByte;
      fbCliffDispData[p4 + 3] = 255;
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
  const fbCliffDisp = makeProcTex(fbCliffDispData, false);
  const neutralDiff = makeSolidDataTexture(148, 136, 118, 255, THREE.SRGBColorSpace);
  const sandFbDiff = makeSolidDataTexture(166, 134, 98, 255, THREE.SRGBColorSpace);
  const neutralNor = makeSolidDataTexture(128, 128, 255, 255, THREE.NoColorSpace);
  const neutralArm = makeSolidDataTexture(235, 215, 0, 255, THREE.NoColorSpace);
  allManaged.push(neutralDiff, sandFbDiff, neutralNor, neutralArm);

  const cliffDiff = { value: fbCliffDiff as THREE.Texture };
  const cliffNor = { value: fbCliffNor as THREE.Texture };
  const cliffArm = { value: fbCliffArm as THREE.Texture };
  const cliffDisp = { value: fbCliffDisp as THREE.Texture };
  const caprockDiff = { value: neutralDiff as THREE.Texture };
  const caprockNor = { value: fbCliffNor as THREE.Texture };
  const caprockArm = { value: fbCliffArm as THREE.Texture };
  const sandDiff = { value: sandFbDiff as THREE.Texture };
  const sandNor = { value: neutralNor as THREE.Texture };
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
    if (file.endsWith('.ktx2')) {
      const kLoader = getKtx2Loader();
      if (kLoader) {
        kLoader.load(
          `./textures/${file}`,
          (kTex) => {
            kTex.wrapS = THREE.RepeatWrapping;
            kTex.wrapT = THREE.RepeatWrapping;
            kTex.anisotropy = fastMode ? 1 : aniso;
            kTex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            kTex.needsUpdate = true;
            allManaged.push(kTex);
            holder.value = kTex;
            if (onReady) onReady();
          },
          undefined,
          () => {}
        );
        return;
      }
    }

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

  // Diffuse maps use hardware S3TC BC1 (~8x lower VRAM); ARM+Disp & normal maps stay 8-bit lossless
  // so uncorrelated (AO, Roughness, Displacement) channels never suffer 1D BC1 RGB565 line quantization!
  streamInto(cliffDiff, 'cliff_side_diff_1k.jpg', true, markCliffLoaded, true);
  streamInto(cliffNor, 'cliff_side_nor_gl_1k.jpg', false, markCliffLoaded, false);
  streamInto(cliffArm, 'cliff_side_arm_1k.jpg', false, markCliffLoaded, false, 'cliff_side_disp_1k.jpg');

  streamInto(caprockDiff, 'rock_boulder_dry_diff_1k.jpg', true, undefined, true);
  streamInto(caprockNor, 'rock_boulder_dry_nor_gl_1k.jpg', false, undefined, false);
  streamInto(caprockArm, 'rock_boulder_dry_arm_1k.jpg', false, undefined, false);

  if (!isMobileLite) {
    streamInto(sandDiff, 'dense_sand_diff_1k.jpg', true, undefined, true);
    streamInto(sandNor, 'dense_sand_nor_gl_1k.jpg', false, undefined, false);
  }

  streamInto(gravelDiff, 'sandy_gravel_02_diff_1k.jpg', true, undefined, true);
  streamInto(gravelNor, 'sandy_gravel_02_nor_gl_1k.jpg', false, undefined, false);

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
    cliffDisp,
    caprockDiff,
    caprockNor,
    caprockArm,
    sandDiff,
    sandNor,
    gravelDiff,
    gravelNor,
    sandRippleNormalRough,
    trailGravelNor,
    trailGravelData,
    planks,
    photoscanMix,
    setFastFilterMode() {
      fastMode = true;
      for (const tex of allManaged) {
        tex.anisotropy = 1;
        tex.minFilter = THREE.LinearMipmapNearestFilter;
        tex.needsUpdate = true;
      }
    },
    dispose() {
      if (texWorker) {
        texWorker.terminate();
        texWorker = null;
      }
      if (ktx2Loader) {
        ktx2Loader.dispose();
        ktx2Loader = null;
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
