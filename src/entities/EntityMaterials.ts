import * as THREE from 'three';
import {
  CANYON_MACRO_PROBE_PARS,
  CanyonShaderUniforms,
  LIGHTS_BEGIN_SPLIT_PT,
} from '../shaders/CanyonRockMaterial';
import { IS_MOBILE_LITE } from '../core/DeviceProfile';

const sharedPbrCache = new Map<string, PairedPBRTextures>();

function getOrBuildCachedPBR(key: string, builder: () => PairedPBRTextures): PairedPBRTextures {
  const existing = sharedPbrCache.get(key);
  if (existing) return existing;
  const built = builder();
  built.map.userData.sharedCached = true;
  built.bumpMap.userData.sharedCached = true;
  built.normalMap.userData.sharedCached = true;
  built.roughnessMap.userData.sharedCached = true;
  sharedPbrCache.set(key, built);
  return built;
}

/**
 * Returns MeshStandardMaterial on mobile devices (eliminating heavy #define PHYSICAL / sheen / clearcoat
 * Metal shader compilation) while preserving full MeshPhysicalMaterial on desktop.
 */
export function createEntitySurfaceMaterial(
  standardParams: THREE.MeshStandardMaterialParameters,
  physicalExtras?: THREE.MeshPhysicalMaterialParameters
): THREE.MeshStandardMaterial {
  if (IS_MOBILE_LITE) {
    return new THREE.MeshStandardMaterial(standardParams);
  }
  return new THREE.MeshPhysicalMaterial({
    ...standardParams,
    ...physicalExtras,
  });
}

function seededHash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Generates paired diffuse + Sobel tangent-space normal + spatially-varying roughness textures
 * for high-detail character, bike, weapon & prop surfaces, plus static sub-mesh geometry batching.
 */
export interface PairedPBRTextures {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
}

export interface GeometryPartSpec {
  geo: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
}

/**
 * Merges multiple transformed BufferGeometries sharing the same material into a single indexed
 * BufferGeometry so complex procedural props/vehicles/characters render in 1 draw call per material.
 */
export function mergeTransformedGeometries(parts: readonly GeometryPartSpec[]): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;
  let hasUv = true;

  for (let i = 0; i < parts.length; i++) {
    const g = parts[i].geo;
    const pos = g.attributes.position;
    totalVerts += pos.count;
    totalIndices += g.index ? g.index.count : pos.count;
    if (!g.attributes.uv) hasUv = false;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = hasUv ? new Float32Array(totalVerts * 2) : null;
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

  const tmpPos = new THREE.Vector3();
  const tmpNorm = new THREE.Vector3();
  const normalMat = new THREE.Matrix3();

  let vOffset = 0;
  let iOffset = 0;

  for (let p = 0; p < parts.length; p++) {
    const { geo, matrix } = parts[p];
    if (!geo.attributes.normal) geo.computeVertexNormals();
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const normAttr = geo.attributes.normal as THREE.BufferAttribute;
    const uvAttr = hasUv ? (geo.attributes.uv as THREE.BufferAttribute) : null;

    if (matrix) {
      normalMat.getNormalMatrix(matrix);
    }

    for (let i = 0; i < posAttr.count; i++) {
      tmpPos.fromBufferAttribute(posAttr, i);
      tmpNorm.fromBufferAttribute(normAttr, i);
      if (matrix) {
        tmpPos.applyMatrix4(matrix);
        tmpNorm.applyMatrix3(normalMat).normalize();
      }
      const dst3 = (vOffset + i) * 3;
      positions[dst3] = tmpPos.x;
      positions[dst3 + 1] = tmpPos.y;
      positions[dst3 + 2] = tmpPos.z;
      normals[dst3] = tmpNorm.x;
      normals[dst3 + 1] = tmpNorm.y;
      normals[dst3 + 2] = tmpNorm.z;

      if (uvs && uvAttr) {
        const dst2 = (vOffset + i) * 2;
        uvs[dst2] = uvAttr.getX(i);
        uvs[dst2 + 1] = uvAttr.getY(i);
      }
    }

    if (geo.index) {
      const idxArr = geo.index.array;
      for (let k = 0; k < idxArr.length; k++) {
        indices[iOffset + k] = vOffset + idxArr[k];
      }
      iOffset += idxArr.length;
    } else {
      for (let k = 0; k < posAttr.count; k++) {
        indices[iOffset + k] = vOffset + k;
      }
      iOffset += posAttr.count;
    }

    vOffset += posAttr.count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Converts a grayscale height canvas into a smooth 3x3 Sobel tangent-space normal DataTexture
 * plus a spatially-coupled roughness DataTexture (eliminating 8-bit finite-difference bump stair-stepping).
 */
function buildNormalAndRoughnessFromBumpCanvas(
  cBump: HTMLCanvasElement,
  bCtx: CanvasRenderingContext2D,
  normalStrength: number,
  roughFromHeight: (h01: number, x: number, y: number, rByte: number, bByte: number) => number,
  wrap = false,
  repeatX = 1,
  repeatY = 1
): { normalMap: THREE.DataTexture; roughnessMap: THREE.DataTexture } {
  const w = cBump.width;
  const h = cBump.height;
  const img = bCtx.getImageData(0, 0, w, h).data;
  const heights = new Float32Array(w * h);
  const roughRgba = new Uint8Array(w * h * 4);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const p4 = idx * 4;
      const hVal = img[p4 + 1] / 255;
      heights[idx] = hVal;
      const r01 = Math.max(0.04, Math.min(1.0, roughFromHeight(hVal, x, y, img[p4], img[p4 + 2])));
      const rByte = Math.round(r01 * 255);
      roughRgba[p4] = rByte;
      roughRgba[p4 + 1] = rByte;
      roughRgba[p4 + 2] = rByte;
      roughRgba[p4 + 3] = 255;
    }
  }

  const normRgba = new Uint8Array(w * h * 4);
  const sampleH = (sx: number, sy: number): number => {
    const xx = wrap ? ((sx % w) + w) % w : sx < 0 ? 0 : sx >= w ? w - 1 : sx;
    const yy = wrap ? ((sy % h) + h) % h : sy < 0 ? 0 : sy >= h ? h - 1 : sy;
    return heights[yy * w + xx];
  };

  for (let y = 0; y < h; y++) {
    const srcY = h - 1 - y;
    for (let x = 0; x < w; x++) {
      const tl = sampleH(x - 1, srcY - 1);
      const tc = sampleH(x, srcY - 1);
      const tr = sampleH(x + 1, srcY - 1);
      const ml = sampleH(x - 1, srcY);
      const mr = sampleH(x + 1, srcY);
      const bl = sampleH(x - 1, srcY + 1);
      const bc = sampleH(x, srcY + 1);
      const br = sampleH(x + 1, srcY + 1);

      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * normalStrength;
      const dy = (tl + 2 * tc + tr - (bl + 2 * bc + br)) * normalStrength;
      const inv = 1.0 / Math.hypot(dx, dy, 1.0);
      const nx = -dx * inv;
      const ny = -dy * inv;
      const nz = inv;

      const dst4 = (y * w + x) * 4;
      normRgba[dst4] = Math.round((nx * 0.5 + 0.5) * 255);
      normRgba[dst4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      normRgba[dst4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      normRgba[dst4 + 3] = 255;
    }
  }

  const roughFlipped = new Uint8Array(w * h * 4);
  const rowBytes = w * 4;
  for (let y = 0; y < h; y++) {
    const srcOff = (h - 1 - y) * rowBytes;
    const dstOff = y * rowBytes;
    roughFlipped.set(roughRgba.subarray(srcOff, srcOff + rowBytes), dstOff);
  }

  const configureDataTex = (arr: Uint8Array) => {
    const tex = new THREE.DataTexture(arr, w, h, THREE.RGBAFormat);
    tex.wrapS = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    tex.wrapT = wrap ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    if (repeatX !== 1 || repeatY !== 1) tex.repeat.set(repeatX, repeatY);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = IS_MOBILE_LITE ? 2 : 4;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    normalMap: configureDataTex(normRgba),
    roughnessMap: configureDataTex(roughFlipped),
  };
}

export interface MotoGraphicsColors {
  key: string;
  gradTop: string;
  gradMid: string;
  gradBot: string;
  pinstripe: string;
}

const DEFAULT_MOTO_COLORS: MotoGraphicsColors = {
  key: 'moto-graphics',
  gradTop: '#ec6222',
  gradMid: '#d14c16',
  gradBot: '#98431f',
  pinstripe: '#e8a838',
};

export function createMotoGraphicsTexture(colors: MotoGraphicsColors = DEFAULT_MOTO_COLORS): PairedPBRTextures {
  return getOrBuildCachedPBR(colors.key, () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  // Rich factory desert-rally fairing base with subtle vertical shading
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, colors.gradTop);
  grad.addColorStop(0.62, colors.gradMid);
  grad.addColorStop(1, colors.gradBot);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Sharp factory racing graphics (bone cream + matte graphite + accent pinstripe)
  ctx.fillStyle = '#f3ead8';
  ctx.beginPath();
  ctx.moveTo(0, 80);
  ctx.lineTo(size, 32);
  ctx.lineTo(size, 70);
  ctx.lineTo(0, 118);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#1f2126';
  ctx.beginPath();
  ctx.moveTo(0, 122);
  ctx.lineTo(size, 74);
  ctx.lineTo(size, 98);
  ctx.lineTo(0, 146);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = colors.pinstripe;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, 77);
  ctx.lineTo(size, 29);
  ctx.stroke();

  // Molded louver vents & panel seam lines in bump map
  bCtx.strokeStyle = '#383838';
  bCtx.lineWidth = 3;
  for (let i = 0; i < 4; i++) {
    bCtx.beginPath();
    bCtx.moveTo(32 + i * 18, 152);
    bCtx.lineTo(52 + i * 18, 198);
    bCtx.stroke();
    ctx.strokeStyle = 'rgba(20, 14, 10, 0.45)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(32 + i * 18, 152);
    ctx.lineTo(52 + i * 18, 198);
    ctx.stroke();
  }

  // Canyon dust splatter & desert brush scuff marks
  for (let i = 0; i < 220; i++) {
    const x = seededHash(i * 1.3 + 4) * size;
    const y = 128 + seededHash(i * 2.1 + 9) * 128;
    const r = 1.0 + seededHash(i * 3.7) * 3.6;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(178, 120, 76, 0.24)' : 'rgba(54, 34, 20, 0.18)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    bCtx.fillStyle = 'rgba(235, 168, 90, 0.35)';
    bCtx.fillRect(x, y, r, r);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.55,
    (h01, _x, _y, rByte, bByte) => {
      const mudMask = Math.max(0, (rByte - bByte) / 145);
      const ventMask = h01 < 0.35 ? 0.32 : 0.0;
      return 0.34 + mudMask * 0.56 + ventMask;
    }
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

export function createNumberPlateTexture(numStr = '42', bandColor = '#d9531e'): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;

  ctx.fillStyle = '#ece2cc';
  ctx.fillRect(0, 0, size, size);

  // Dark border outline
  ctx.strokeStyle = '#1f2024';
  ctx.lineWidth = 14;
  ctx.strokeRect(12, 12, size - 24, size - 24);

  // Subtle top sponsor band
  ctx.fillStyle = bandColor;
  ctx.fillRect(20, 20, size - 40, 34);

  // Bold enduro race number
  ctx.fillStyle = '#1c1b1e';
  ctx.font = 'bold 138px Impact, Arial Black, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(numStr, size * 0.5, size * 0.60);

  // Dust specks
  for (let i = 0; i < 120; i++) {
    ctx.fillStyle = 'rgba(130, 86, 52, 0.18)';
    ctx.fillRect(seededHash(i * 5.1) * size, seededHash(i * 9.3) * size, 3, 3);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

export function createKnobbyTirePBR(): PairedPBRTextures {
  return getOrBuildCachedPBR('knobby-tire', () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctxD = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const ctxB = cBump.getContext('2d')!;

  // Dusty canyon clay packed into rubber grooves
  ctxD.fillStyle = '#473324';
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = '#222222';
  ctxB.fillRect(0, 0, size, size);

  // Aggressive staggered motocross knob blocks with angled shoulder paddles
  for (let row = 0; row < 12; row++) {
    const y = row * (size / 12);
    const shift = (row % 2) * 32;
    for (let col = 0; col < 4; col++) {
      const x = (col * 64 + shift) % size;
      ctxD.fillStyle = '#17171a';
      ctxD.fillRect(x + 6, y + 3, 38, 14);
      // Slight worn charcoal crown highlights on knob tops
      ctxD.fillStyle = '#29292e';
      ctxD.fillRect(x + 10, y + 5, 30, 8);

      ctxB.fillStyle = '#f2f2f2';
      ctxB.fillRect(x + 6, y + 3, 38, 14);
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(9, 2);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(9, 2);
  bumpMap.needsUpdate = true;

  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    ctxB,
    2.35,
    (h01) => 0.98 - h01 * 0.22,
    true,
    9,
    2
  );

  return { map, bumpMap, normalMap, roughnessMap };
  });
}

export function createLeatherPBR(baseHex = '#663c24', accentHex = '#c88d42'): PairedPBRTextures {
  return getOrBuildCachedPBR(`leather:${baseHex}:${accentHex}`, () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Organic pebble leather grain + weathered creases + canyon dust patina
  for (let i = 0; i < 1600; i++) {
    const x = seededHash(i * 3.1 + 1) * size;
    const y = seededHash(i * 7.3 + 5) * size;
    const w = 2 + seededHash(i * 1.9) * 3;
    const light = i % 3 === 0;
    ctx.fillStyle = light ? 'rgba(195, 142, 98, 0.11)' : 'rgba(18, 10, 6, 0.15)';
    ctx.fillRect(x, y, w, w * 0.8);
    bCtx.fillStyle = light ? 'rgba(200, 200, 200, 0.28)' : 'rgba(60, 60, 60, 0.28)';
    bCtx.fillRect(x, y, w, w * 0.8);
  }

  // Moto jacket stitched yoke, central spine seam & brass accent stripe
  ctx.fillStyle = accentHex;
  ctx.globalAlpha = 0.34;
  ctx.fillRect(16, 66, size - 32, 16);
  ctx.globalAlpha = 1.0;

  ctx.strokeStyle = 'rgba(22, 12, 7, 0.65)';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, size - 36, size - 36);
  ctx.beginPath();
  ctx.moveTo(18, 86);
  ctx.lineTo(size - 18, 86);
  ctx.moveTo(size * 0.5, 86);
  ctx.lineTo(size * 0.5, size - 18);
  ctx.stroke();

  // Dashed contrast saddle stitching
  ctx.strokeStyle = 'rgba(226, 192, 134, 0.45)';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(22, 91);
  ctx.lineTo(size - 22, 91);
  ctx.moveTo(size * 0.5 - 5, 92);
  ctx.lineTo(size * 0.5 - 5, size - 22);
  ctx.stroke();
  ctx.setLineDash([]);

  bCtx.strokeStyle = '#252525';
  bCtx.lineWidth = 4;
  bCtx.strokeRect(18, 18, size - 36, size - 36);
  bCtx.beginPath();
  bCtx.moveTo(18, 86);
  bCtx.lineTo(size - 18, 86);
  bCtx.stroke();

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.75,
    (h01, _x, y) => {
      const lowerDust = Math.max(0, (y / size - 0.55) * 0.35);
      return 0.92 - h01 * 0.34 + lowerDust;
    }
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

export function createFabricWeavePBR(
  baseHex: string,
  dustHex = 'rgba(176, 126, 86, 0.22)'
): PairedPBRTextures {
  return getOrBuildCachedPBR(`fabric:${baseHex}:${dustHex}`, () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Subtle woven twill canvas/denim crosshatch
  for (let y = 0; y < size; y += 4) {
    ctx.fillStyle = y % 8 === 0 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.06)';
    ctx.fillRect(0, y, size, 2);
    bCtx.fillStyle = y % 8 === 0 ? '#969696' : '#6c6c6c';
    bCtx.fillRect(0, y, size, 2);
  }
  for (let x = 0; x < size; x += 4) {
    ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(x, 0, 2, size);
  }

  // Lower-hem canyon dust weathering gradient
  const dustGrad = ctx.createLinearGradient(0, size * 0.55, 0, size);
  dustGrad.addColorStop(0, 'rgba(0,0,0,0)');
  dustGrad.addColorStop(1, dustHex);
  ctx.fillStyle = dustGrad;
  ctx.fillRect(0, size * 0.55, size, size * 0.45);

  // Vertical fabric folds
  for (let i = 0; i < 6; i++) {
    const fx = 22 + i * 42;
    const foldGrad = ctx.createLinearGradient(fx - 14, 0, fx + 14, 0);
    foldGrad.addColorStop(0, 'rgba(0,0,0,0)');
    foldGrad.addColorStop(0.5, 'rgba(0,0,0,0.14)');
    foldGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = foldGrad;
    ctx.fillRect(fx - 14, 0, 28, size);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.35,
    (h01, _x, y) => 0.84 + (1.0 - h01) * 0.14 + Math.max(0, (y / size - 0.5) * 0.12),
    true
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

export function createWalnutGripPBR(): PairedPBRTextures {
  return getOrBuildCachedPBR('walnut-grip', () => {
  const size = 128;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = '#5c2e16';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Rich walnut grain lines
  for (let y = 0; y < size; y += 2) {
    const v = Math.sin(y * 0.25) * 0.5 + 0.5;
    ctx.fillStyle = v > 0.5 ? 'rgba(130, 68, 34, 0.28)' : 'rgba(28, 12, 6, 0.30)';
    ctx.fillRect(0, y, size, 2);
  }

  // Fine diamond checkering in grip center
  bCtx.strokeStyle = '#303030';
  bCtx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(22, 10, 5, 0.38)';
  ctx.lineWidth = 1.2;
  for (let i = -size; i < size * 2; i += 10) {
    bCtx.beginPath();
    bCtx.moveTo(i, 0);
    bCtx.lineTo(i + size, size);
    bCtx.moveTo(i, size);
    bCtx.lineTo(i + size, 0);
    bCtx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.moveTo(i, size);
    ctx.lineTo(i + size, 0);
    ctx.stroke();
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.85,
    (h01) => (h01 < 0.35 ? 0.92 : 0.56 + (1.0 - h01) * 0.24)
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

export function createBrushedSteelPBR(baseHex = '#383d46'): PairedPBRTextures {
  return getOrBuildCachedPBR(`steel:${baseHex}`, () => {
  const size = 128;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  for (let i = 0; i < 240; i++) {
    const y = seededHash(i * 4.7) * size;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(220, 232, 245, 0.09)' : 'rgba(10, 12, 16, 0.14)';
    ctx.fillRect(0, y, size, 1.5);
    bCtx.fillStyle = i % 2 === 0 ? '#969696' : '#686868';
    bCtx.fillRect(0, y, size, 1.5);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.25,
    (h01) => 0.68 + (0.5 - h01) * 0.38,
    true
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

/**
 * Corrugated, weathered red frontier fuel drum texture with yellow hazard band,
 * black chevron warning stripe, chipped rust edges & desert dust coat.
 */
export function createExplosiveBarrelPBR(): PairedPBRTextures {
  return getOrBuildCachedPBR('explosive-barrel', () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;

  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  // Sun-faded industrial crimson drum paint
  const grad = ctx.createLinearGradient(0, 0, 0, size);
  grad.addColorStop(0, '#9e261a');
  grad.addColorStop(0.5, '#b82d1e');
  grad.addColorStop(1, '#7a2016');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);

  // Center hazard yellow-ochre band + warning diamond
  ctx.fillStyle = '#dfa32e';
  ctx.fillRect(0, 96, size, 64);

  // Diagonal black caution stripes at edges of hazard band
  ctx.fillStyle = '#1f1c1a';
  ctx.fillRect(0, 92, size, 6);
  ctx.fillRect(0, 158, size, 6);
  for (let x = -32; x < size + 32; x += 28) {
    ctx.beginPath();
    ctx.moveTo(x, 98);
    ctx.lineTo(x + 12, 98);
    ctx.lineTo(x + 4, 110);
    ctx.lineTo(x - 8, 110);
    ctx.closePath();
    ctx.fill();
  }

  // Bold stenciled flame/danger icon in middle of hazard band (repeated twice around cylinder)
  for (const cx of [64, 192]) {
    ctx.fillStyle = '#1e1916';
    ctx.beginPath();
    ctx.moveTo(cx, 113);
    ctx.lineTo(cx + 16, 134);
    ctx.lineTo(cx, 154);
    ctx.lineTo(cx - 16, 134);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#e54720';
    ctx.beginPath();
    ctx.moveTo(cx, 120);
    ctx.lineTo(cx + 9, 134);
    ctx.lineTo(cx, 147);
    ctx.lineTo(cx - 9, 134);
    ctx.closePath();
    ctx.fill();
  }

  // Rolled steel hoop ribs in diffuse & bump
  for (const ry of [12, 82, 174, 244]) {
    const ribGrad = ctx.createLinearGradient(0, ry - 6, 0, ry + 6);
    ribGrad.addColorStop(0, 'rgba(20,10,8,0.45)');
    ribGrad.addColorStop(0.5, 'rgba(255,215,190,0.22)');
    ribGrad.addColorStop(1, 'rgba(20,10,8,0.45)');
    ctx.fillStyle = ribGrad;
    ctx.fillRect(0, ry - 6, size, 12);

    bCtx.fillStyle = '#e2e2e2';
    bCtx.fillRect(0, ry - 4, size, 8);
  }

  // Chipped rust spots, paint scratches & canyon dust along base
  for (let i = 0; i < 360; i++) {
    const x = seededHash(i * 4.3 + 2) * size;
    const y = seededHash(i * 6.7 + 11) * size;
    const r = 1.2 + seededHash(i * 2.9) * 4.2;
    const isRust = i % 3 !== 0;
    ctx.fillStyle = isRust ? 'rgba(72, 34, 18, 0.36)' : 'rgba(166, 120, 82, 0.22)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (isRust) {
      bCtx.fillStyle = 'rgba(220, 52, 35, 0.48)';
      bCtx.fillRect(x, y, r, r);
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.wrapS = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    2.1,
    (h01, _x, y, rByte, bByte) => {
      const rustMask = Math.max(0, (rByte - bByte) / 170);
      const ribSheen = h01 > 0.72 ? -0.14 : 0.0;
      const baseDust = Math.max(0, (y / size - 0.72) * 0.65);
      return 0.48 + rustMask * 0.46 + baseDust + ribSheen;
    },
    true
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}

/**
 * Bakes analytical local mechanical crevice, core-proximity & underside ambient occlusion into
 * `aCavityOcc` (0 = open lit exterior, up to ~0.58 = deep inner pocket / cooling-fin slot).
 * Any geometry sharing the material without `aCavityOcc` safely defaults to 0.0 in WebGL.
 */
export function bakeCavityOcclusionAttribute(
  geo: THREE.BufferGeometry,
  opts?: {
    center?: THREE.Vector3;
    coreRadius?: number;
    undersideStrength?: number;
    creviceStrength?: number;
  }
): THREE.BufferGeometry {
  geo.computeBoundingBox();
  const bb = geo.boundingBox!;
  const center = opts?.center ?? bb.getCenter(new THREE.Vector3());
  const size = bb.getSize(new THREE.Vector3());
  const maxSpan = Math.max(0.05, Math.max(size.x, size.y, size.z) * 0.5);
  const coreRad = opts?.coreRadius ?? maxSpan;
  const underStr = opts?.undersideStrength ?? 0.30;
  const crevStr = opts?.creviceStrength ?? 0.36;

  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const norm = geo.attributes.normal as THREE.BufferAttribute;
  const occ = new Float32Array(pos.count);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const outDir = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(norm, i);
    outDir.subVectors(v, center);
    const dist = outDir.length();
    if (dist > 1e-4) outDir.divideScalar(dist);
    else outDir.set(0, 1, 0);

    // Inward-facing normals & recessed inner-radius pockets accumulate mechanical cavity occlusion
    const radialOpen = THREE.MathUtils.clamp(dist / Math.max(0.02, coreRad), 0, 1);
    const facingInward = THREE.MathUtils.clamp(0.5 - 0.5 * n.dot(outDir), 0, 1);
    const downFacing = THREE.MathUtils.clamp(-n.y, 0, 1);
    const lowHeight = THREE.MathUtils.clamp(1.0 - (v.y - bb.min.y) / Math.max(0.04, size.y), 0, 1);

    const cavity = (1.0 - radialOpen * 0.72) * (0.45 + 0.55 * facingInward) * crevStr;
    const underside = (downFacing * 0.65 + lowHeight * 0.35) * underStr;
    occ[i] = Math.min(0.62, Math.max(0, cavity + underside));
  }

  geo.setAttribute('aCavityOcc', new THREE.BufferAttribute(occ, 1));
  return geo;
}

/**
 * Enhances a standard/physical entity material with `aCavityOcc` indirect crevice AO so
 * cooling fins, frame cradles, wheel hubs, and coat folds show deep grounded shadow without
 * darkening geometries that omit `aCavityOcc`.
 */
export function applyEntityCavityAO(mat: THREE.MeshStandardMaterial, _keyTag?: string): void {
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) : ''}|ent-cav`;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aCavityOcc;
        varying float vCavityOcc;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vCavityOcc = aCavityOcc;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vCavityOcc;`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          float cavAO = clamp(1.0 - vCavityOcc, 0.36, 1.0);
          reflectedLight.indirectDiffuse *= cavAO;
          reflectedLight.indirectSpecular *= cavAO;
          reflectedLight.directDiffuse *= mix(1.0, cavAO, 0.38);
        }`
      );
  };
}

/**
 * Injects 3D altitude-aware Macro Canyon Shadow & Sky-Dome AO probe into dynamic vehicle/rider materials
 * so riding deep inside shadowed gorge corridors dims direct sun & adds warm sandstone wall bounce,
 * while launching high off kickers above the shadow line breaks back into blazing sunlight!
 */
export function applyDynamicMacroShadowProbe(
  mat: THREE.MeshStandardMaterial,
  uniforms: CanyonShaderUniforms,
  _keyTag?: string
): void {
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) : ''}|dyn-mp`;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    if (uniforms.uMacroLightTex) shader.uniforms.uMacroLightTex = uniforms.uMacroLightTex;
    if (uniforms.uMacroLightBounds) shader.uniforms.uMacroLightBounds = uniforms.uMacroLightBounds;
    shader.uniforms.uBiomeBounceColor =
      uniforms.uBiomeBounceColor ?? { value: new THREE.Color(0.58, 0.34, 0.20) };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vDynWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 dynWp = modelMatrix * vec4( transformed, 1.0 );
        vDynWorldPos = dynWp.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uBiomeBounceColor;
        varying vec3 vDynWorldPos;
        ${CANYON_MACRO_PROBE_PARS}`
      )
      .replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_SPLIT_PT)
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        {
          vec2 macroLit = sampleCanyonMacroLight(vDynWorldPos);
          vec3 sunDiff = max(vec3(0.0), reflectedLight.directDiffuse - canyonPtDirectDiff);
          vec3 sunSpec = max(vec3(0.0), reflectedLight.directSpecular - canyonPtDirectSpec);
          reflectedLight.directDiffuse = canyonPtDirectDiff + sunDiff * macroLit.x;
          reflectedLight.directSpecular = canyonPtDirectSpec + sunSpec * macroLit.x;
          reflectedLight.indirectDiffuse *= macroLit.y;
          reflectedLight.indirectSpecular *= macroLit.y;
          reflectedLight.indirectDiffuse += diffuseColor.rgb * (uBiomeBounceColor * 1.65) * ((1.0 - macroLit.x) * 0.22 * macroLit.y);
        }`
      );
  };
}

/**
 * Generates weathered frontier pine supply/ammo crate diffuse + Sobel normal + roughness PBR maps.
 */
export function createWoodenCratePBR(): PairedPBRTextures {
  return getOrBuildCachedPBR('wooden-crate', () => {
  const size = 256;
  const cDiff = document.createElement('canvas');
  cDiff.width = size;
  cDiff.height = size;
  const ctx = cDiff.getContext('2d')!;
  const cBump = document.createElement('canvas');
  cBump.width = size;
  cBump.height = size;
  const bCtx = cBump.getContext('2d')!;

  ctx.fillStyle = '#7c5838';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#888888';
  bCtx.fillRect(0, 0, size, size);

  // Horizontal rough-sawn pine slats + dark gaps
  const slats = 5;
  const slatH = size / slats;
  for (let s = 0; s < slats; s++) {
    const y0 = s * slatH;
    const tone = (seededHash(s * 9.1) - 0.5) * 18;
    ctx.fillStyle = `rgb(${122 + tone}, ${86 + tone * 0.8}, ${54 + tone * 0.6})`;
    ctx.fillRect(0, y0 + 2, size, slatH - 4);
    ctx.fillStyle = '#2b1b10';
    ctx.fillRect(0, y0, size, 3);
    bCtx.fillStyle = '#222222';
    bCtx.fillRect(0, y0, size, 3);

    for (let g = 0; g < 18; g++) {
      const gy = y0 + 4 + seededHash(s * 31 + g) * (slatH - 8);
      ctx.strokeStyle = g % 2 === 0 ? 'rgba(54, 34, 18, 0.30)' : 'rgba(164, 122, 78, 0.22)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(size * 0.33, gy + 3, size * 0.66, gy - 3, size, gy + 1);
      ctx.stroke();
      bCtx.strokeStyle = 'rgba(105, 105, 105, 0.45)';
      bCtx.beginPath();
      ctx.moveTo(0, gy);
      bCtx.moveTo(0, gy);
      bCtx.lineTo(size, gy + 1);
      bCtx.stroke();
    }
  }

  // Perimeter framing battens + diagonal cross brace + iron nail heads
  const frameW = 24;
  ctx.fillStyle = '#68472b';
  ctx.fillRect(0, 0, size, frameW);
  ctx.fillRect(0, size - frameW, size, frameW);
  ctx.fillRect(0, 0, frameW, size);
  ctx.fillRect(size - frameW, 0, frameW, size);

  bCtx.fillStyle = '#c4c4c4';
  bCtx.fillRect(0, 0, size, frameW);
  bCtx.fillRect(0, size - frameW, size, frameW);
  bCtx.fillRect(0, 0, frameW, size);
  bCtx.fillRect(size - frameW, 0, frameW, size);

  // Stenciled frontier cargo marking
  ctx.save();
  ctx.fillStyle = 'rgba(30, 22, 16, 0.68)';
  ctx.font = 'bold 24px Impact, Arial Black, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('KAIBAB CO.', size * 0.5, size * 0.47);
  ctx.font = 'bold 18px Impact, Arial Black, sans-serif';
  ctx.fillStyle = 'rgba(158, 42, 24, 0.72)';
  ctx.fillText('SUPPLY · 44', size * 0.5, size * 0.60);
  ctx.restore();

  // Iron corner straps & nails
  ctx.fillStyle = '#2a2624';
  bCtx.fillStyle = '#f0f0f0';
  for (const [cx, cy] of [
    [0, 0],
    [size - 30, 0],
    [0, size - 30],
    [size - 30, size - 30],
  ]) {
    ctx.fillRect(cx, cy, 30, 30);
    bCtx.fillRect(cx, cy, 30, 30);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  map.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.needsUpdate = true;
  const { normalMap, roughnessMap } = buildNormalAndRoughnessFromBumpCanvas(
    cBump,
    bCtx,
    1.85,
    (h01) => (h01 > 0.88 ? 0.54 : 0.84 + (0.5 - h01) * 0.16)
  );
  return { map, bumpMap, normalMap, roughnessMap };
  });
}
