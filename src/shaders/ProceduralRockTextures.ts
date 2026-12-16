import * as THREE from 'three';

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
export function createProceduralRockTextures(maxAnisotropy = 8): ProceduralRockTextureSet {
  const aniso = Math.min(16, Math.max(1, maxAnisotropy));
  const allManaged: THREE.Texture[] = [];
  let fastMode = false;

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

  // --- 1. Procedural Wind-Blown Sand Ripple Normal + Micro-Roughness Overlay (256x256) ---
  const rSize = 256;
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

  // --- 2. Lightweight Procedural Fallbacks (active for ~30ms until photoscans decode, or if offline) ---
  const pSize = 128;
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
      fbCliffArmData[p4] = Math.round(ao * 255);
      fbCliffArmData[p4 + 1] = Math.round((0.88 - bed * 0.12) * 255);
      fbCliffArmData[p4 + 2] = 0;
      fbCliffArmData[p4 + 3] = 255;
      const dByte = Math.round(clamp01(h) * 255);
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

  // --- 3. Stream Real 1K CC0 Photoscans from ./textures/ ---
  const loader = new THREE.TextureLoader();
  const streamInto = (
    holder: { value: THREE.Texture },
    file: string,
    isSrgb: boolean,
    onReady?: () => void
  ) => {
    loader.load(
      `./textures/${file}`,
      (tex) => {
        configureTex(tex, isSrgb);
        holder.value = tex;
        if (onReady) onReady();
      },
      undefined,
      () => {
        // Keep procedural fallback silently if offline
      }
    );
  };

  let cliffLoadedCount = 0;
  const markCliffLoaded = () => {
    cliffLoadedCount++;
    if (cliffLoadedCount >= 3) photoscanMix.value = 1.0;
  };

  streamInto(cliffDiff, 'cliff_side_diff_1k.jpg', true, markCliffLoaded);
  streamInto(cliffNor, 'cliff_side_nor_gl_1k.jpg', false, markCliffLoaded);
  streamInto(cliffArm, 'cliff_side_arm_1k.jpg', false, markCliffLoaded);
  streamInto(cliffDisp, 'cliff_side_disp_1k.jpg', false);

  streamInto(caprockDiff, 'rock_boulder_dry_diff_1k.jpg', true);
  streamInto(caprockNor, 'rock_boulder_dry_nor_gl_1k.jpg', false);
  streamInto(caprockArm, 'rock_boulder_dry_arm_1k.jpg', false);

  streamInto(sandDiff, 'dense_sand_diff_1k.jpg', true);
  streamInto(sandNor, 'dense_sand_nor_gl_1k.jpg', false);

  streamInto(gravelDiff, 'sandy_gravel_02_diff_1k.jpg', true);
  streamInto(gravelNor, 'sandy_gravel_02_nor_gl_1k.jpg', false);

  // Weathered timber planks for suspension bridges & kicker lips (standard MeshStandardMaterial slots)
  const loadStandardTex = (file: string, isSrgb: boolean, repeatX: number, repeatY: number) => {
    const tex = loader.load(`./textures/${file}`);
    configureTex(tex, isSrgb);
    tex.repeat.set(repeatX, repeatY);
    return tex;
  };
  const planks: PlankTextureSet = {
    map: loadStandardTex('weathered_planks_diff_1k.jpg', true, 1, 1),
    normalMap: loadStandardTex('weathered_planks_nor_gl_1k.jpg', false, 1, 1),
    armMap: loadStandardTex('weathered_planks_arm_1k.jpg', false, 1, 1),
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
      for (const tex of allManaged) tex.dispose();
    },
  };
}
