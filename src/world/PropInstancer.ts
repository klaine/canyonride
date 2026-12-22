import * as THREE from 'three';
import { CanyonPath, PathBranch } from './CanyonPath';
import type { CanyonWorldGeometry } from './CanyonGenerator';
import type { CanyonTheme } from './CanyonTheme';
import type {
  BoulderChunkColliderData,
  SolidStructureColliderData,
} from './WorldObstacles';
import { SeededRandom } from '../core/SeededRandom';
import { buildFallenShape, type FallenShapeKind } from './FallenBlockShapes';
import { createFallenTrunkGeometry, placeHazards } from './HazardProps';
import { buildTurnSigns, createWarningBoardTexture } from './TurnSigns';
import { buildBiomeFormations } from './BiomeFormations';
import { buildBiomeTrees } from './BiomeTrees';
import { TrackClearanceIndex } from './TrackClearance';
import {
  applyCanyonAerialHaze,
  applyCanyonFoliageShader,
  CanyonShaderUniforms,
  createCanyonRockMaterial,
} from '../shaders/CanyonRockMaterial';
import { FrameBudget, LoadingProgressCallback } from '../core/LoadingProgress';

export interface PropInstancerRig {
  group: THREE.Group;
  rockVariantGeos: THREE.BufferGeometry[];
  boulderChunks: BoulderChunkColliderData[];
  solidSigns: SolidStructureColliderData[];
  signLanternPositions: THREE.Vector3[];
  updateVisibility: (playerS: number, playerPos?: THREE.Vector3) => void;
  dispose: () => void;
}

type RockArchetype =
  | 'canyon_block'
  | 'cliff_overhang'
  | 'river_boulder'
  | 'trail_cobble'
  | 'trail_flagstone'
  | 'cave_stalagmite';

function rockHash3(ix: number, iy: number, iz: number, seed: number): number {
  let h =
    (Math.imul(ix, 374761393) +
      Math.imul(iy, 668265263) +
      Math.imul(iz, 2147483647) +
      Math.imul(seed, 1442695041)) |
    0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function rockNoise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const n000 = rockHash3(ix, iy, iz, seed);
  const n100 = rockHash3(ix + 1, iy, iz, seed);
  const n010 = rockHash3(ix, iy + 1, iz, seed);
  const n110 = rockHash3(ix + 1, iy + 1, iz, seed);
  const n001 = rockHash3(ix, iy, iz + 1, seed);
  const n101 = rockHash3(ix + 1, iy, iz + 1, seed);
  const n011 = rockHash3(ix, iy + 1, iz + 1, seed);
  const n111 = rockHash3(ix + 1, iy + 1, iz + 1, seed);

  const nx00 = n000 + (n100 - n000) * ux;
  const nx10 = n010 + (n110 - n010) * ux;
  const nx01 = n001 + (n101 - n001) * ux;
  const nx11 = n011 + (n111 - n011) * ux;
  const nxy0 = nx00 + (nx10 - nx00) * uy;
  const nxy1 = nx01 + (nx11 - nx01) * uy;
  return nxy0 + (nxy1 - nxy0) * uz;
}

function rockFbm3(x: number, y: number, z: number, seed: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * rockNoise3(x * freq, y * freq, z * freq, seed + i * 29);
    norm += amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return sum / norm;
}

function rockRidge3(x: number, y: number, z: number, seed: number): number {
  const n = rockNoise3(x, y, z, seed);
  const r = 1.0 - Math.abs(n * 2.0 - 1.0);
  return r * r;
}

/**
 * Converts Three.js's non-indexed IcosahedronGeometry into an indexed shared-vertex sphere so
 * computeVertexNormals() yields organic smooth rock shading instead of faceted low-poly triangles.
 */
function createWeldedIcosahedron(detail: number): THREE.BufferGeometry {
  const raw = new THREE.IcosahedronGeometry(1.0, detail);
  const rawPos = raw.attributes.position as THREE.BufferAttribute;
  const vertMap = new Map<string, number>();
  const uniquePos: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < rawPos.count; i++) {
    const x = rawPos.getX(i);
    const y = rawPos.getY(i);
    const z = rawPos.getZ(i);
    const key = `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
    let idx = vertMap.get(key);
    if (idx === undefined) {
      idx = uniquePos.length / 3;
      vertMap.set(key, idx);
      uniquePos.push(x, y, z);
    }
    indices.push(idx);
  }
  raw.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(uniquePos, 3));
  geo.setIndex(indices);
  return geo;
}

/**
 * Sculpts high-resolution welded geological boulders & cobbles with smooth-beveled fracture planes,
 * multi-octave 3D crag/ridge displacement, and baked per-vertex crevice & base AO (`aVertexAO`).
 */
function createSculptedRockGeometry(
  variantSeed: number,
  archetype: RockArchetype,
  detail: number
): THREE.BufferGeometry {
  const geo = createWeldedIcosahedron(detail);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const rng = new SeededRandom(`rock-v3-${archetype}-${variantSeed}`);
  const nSeed = variantSeed * 97 + (archetype === 'river_boulder' ? 311 : 17);

  // Soft-beveled planar fracture cuts (fewer & gentler on water-worn river boulders, sharper on sandstone blocks)
  const planeCount = archetype === 'river_boulder' ? 6 : archetype === 'canyon_block' ? 9 : 7;
  const planes: { nx: number; ny: number; nz: number; dist: number; softness: number }[] = [];
  for (let i = 0; i < planeCount; i++) {
    const theta = rng.range(0, Math.PI * 2);
    const y = rng.range(-0.72, 0.72);
    const r = Math.sqrt(Math.max(0.01, 1 - y * y));
    planes.push({
      nx: Math.cos(theta) * r,
      ny: y,
      nz: Math.sin(theta) * r,
      dist: archetype === 'river_boulder' ? rng.range(0.72, 0.94) : rng.range(0.62, 0.88),
      softness: archetype === 'river_boulder' ? 0.24 : 0.12,
    });
  }

  // Asymmetric elongation factors unique per variant so no two boulders feel identical
  const asymX = rng.range(0.96, 1.24);
  const asymZ = rng.range(0.88, 1.16);
  const tiltX = rng.range(-0.16, 0.16);
  const tiltZ = rng.range(-0.16, 0.16);

  const vertAO = new Float32Array(pos.count);
  const v = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const ux = v.x;
    const uy = v.y;
    const uz = v.z;

    // 1. Broad asymmetric organic massing before fracture slicing
    const macroMass = (rockFbm3(ux * 1.35 + 2.1, uy * 1.35 - 1.4, uz * 1.35 + 3.7, nSeed, 3) - 0.5) * 0.34;
    v.multiplyScalar(1.0 + macroMass);

    // 2. Smoothly beveled planar rock fracture cuts (avoids harsh N64 origami edges)
    let cutDepth = 0;
    for (const p of planes) {
      const d = v.x * p.nx + v.y * p.ny + v.z * p.nz;
      const diff = d - p.dist;
      if (diff > -p.softness) {
        // C1 smooth hinge: ramps smoothly from 0 at -softness into linear planar slice above +softness
        const t = Math.max(0, Math.min(1, (diff + p.softness) / (2 * p.softness)));
        const excess = diff > p.softness ? diff : p.softness * t * t;
        const factor = archetype === 'river_boulder' ? 0.72 : 0.86;
        v.x -= p.nx * excess * factor;
        v.y -= p.ny * excess * factor;
        v.z -= p.nz * excess * factor;
        cutDepth += excess;
      }
    }

    // 3. Archetype-specific geological sculpting (stratified sandstone vs water-worn river schist vs cobbles)
    const cragFbm = rockFbm3(ux * 2.8 + 5.2, uy * 2.8 + 1.1, uz * 2.8 - 3.4, nSeed + 41, 3) - 0.5;
    const ridge = rockRidge3(ux * 3.4 - 1.7, uy * 3.4 + 4.3, uz * 3.4 + 2.2, nSeed + 83);
    const fineChip = (rockNoise3(ux * 6.5, uy * 6.5, uz * 6.5, nSeed + 127) - 0.5) * 0.055;

    let creviceDepth = 0;
    if (archetype === 'cliff_overhang') {
      // Cantilevered stratified sandstone slab with eroded undercut pocket & flat weathered shelf cap
      const bedY = uy * 3.8 + cragFbm * 0.9 + variantSeed * 0.5;
      const bedNotch = Math.pow(0.5 + 0.5 * Math.sin(bedY * Math.PI * 2.0), 4.0);
      const disp = cragFbm * 0.20 + (ridge - 0.44) * 0.14 - bedNotch * 0.09 + fineChip;
      v.multiplyScalar(1.0 + disp);
      const cantilever = uy > -0.15 ? 1.0 + Math.max(0, uy + 0.15) * 0.34 : 0.82 + (uy + 1.0) * 0.21;
      v.x *= asymX * 1.24 * cantilever;
      v.z *= asymZ * 1.06;
      v.y = (v.y > 0.44 ? 0.44 + (v.y - 0.44) * 0.32 : v.y) * 0.68 + (ux * 0.14 + uz * tiltZ);
      creviceDepth = (uy < 0.05 ? (0.05 - uy) * 0.55 : 0) + bedNotch * 0.45 + Math.max(0, -cragFbm) * 0.45;
    } else if (archetype === 'canyon_block') {
      // Smooth sedimentary bedding grooves + angular chipped rock ribs
      const bedY = uy * 4.2 + cragFbm * 1.1 + variantSeed * 0.7;
      const bedNotch = Math.pow(0.5 + 0.5 * Math.sin(bedY * Math.PI * 2.0), 4.0);
      const disp = cragFbm * 0.22 + (ridge - 0.45) * 0.14 - bedNotch * 0.085 + fineChip;
      v.multiplyScalar(1.0 + disp);
      // Slight flared seated base & natural weathered upper table
      const baseFlare = uy < 0 ? 1.0 + -uy * 0.14 : 1.0;
      v.x *= asymX * baseFlare;
      v.z *= asymZ * baseFlare;
      v.y = (v.y > 0.56 ? 0.56 + (v.y - 0.56) * 0.48 : v.y) * 0.76 + (ux * tiltX + uz * tiltZ);
      creviceDepth = bedNotch * 0.42 + Math.max(0, 0.45 - ridge) * 0.35 + Math.max(0, -cragFbm) * 0.5;
    } else if (archetype === 'river_boulder') {
      // Water-worn rounded-angular Vishnu Schist & granite whaleback boulders with river erosion flutes
      const flute = Math.sin(uy * 7.5 + cragFbm * 3.2) * 0.045;
      const hollow = Math.max(0, 0.38 - ridge) * 0.16;
      const disp = cragFbm * 0.16 + flute - hollow + fineChip * 0.7;
      v.multiplyScalar(1.0 + disp);
      // Heavy bulbous grounded lower shoulders + rounded asymmetric dome top (never a flat pancake!)
      const lowerHeft = uy < 0.1 ? 1.0 + Math.max(0, 0.1 - uy) * 0.22 : 1.0 - (uy - 0.1) * 0.12;
      v.x *= asymX * lowerHeft;
      v.z *= asymZ * lowerHeft;
      v.y = v.y * 0.84 + (ux * tiltX * 1.2 + uz * tiltZ * 1.2);
      creviceDepth = hollow * 2.2 + Math.max(0, -cragFbm) * 0.45;
    } else if (archetype === 'cave_stalagmite') {
      // Tapered calcite/sandstone dripstone stalagmite with flared mineral base & vertical drip flutes
      const ang = Math.atan2(uz, ux);
      const flute = Math.sin(ang * 7.0 + uy * 2.4 + cragFbm * 2.2) * 0.085;
      const tier = Math.sin(uy * 9.5 + cragFbm * 2.6) * 0.055;
      const disp = cragFbm * 0.14 + flute + tier + fineChip * 0.6;
      v.multiplyScalar(1.0 + disp);
      const h01 = Math.max(0, Math.min(1, (uy + 1.0) * 0.5));
      const taper = h01 < 0.28 ? 1.18 - h01 * 0.55 : Math.max(0.16, 1.04 - (h01 - 0.28) * 1.16);
      v.x *= asymX * taper;
      v.z *= asymZ * taper;
      v.y *= 1.14;
      creviceDepth = Math.max(0, -flute * 3.8) + Math.max(0, -tier * 3.2) + Math.max(0, -cragFbm) * 0.4;
    } else if (archetype === 'trail_flagstone') {
      // Flat weathered broken sandstone slab for flush trail embedding
      const disp = cragFbm * 0.14 + (ridge - 0.5) * 0.08 + fineChip * 0.6;
      v.multiplyScalar(1.0 + disp);
      v.x *= asymX * 1.15;
      v.z *= asymZ * 1.05;
      v.y = (v.y > 0.28 ? 0.28 + (v.y - 0.28) * 0.22 : v.y) * 0.52;
      creviceDepth = Math.max(0, -cragFbm) * 0.4;
    } else {
      // Natural weathered angular trail cobble
      const disp = cragFbm * 0.18 + (ridge - 0.45) * 0.10 + fineChip * 0.7;
      v.multiplyScalar(1.0 + disp);
      v.x *= asymX;
      v.z *= asymZ;
      v.y *= 0.68;
      creviceDepth = Math.max(0, -cragFbm) * 0.45 + Math.max(0, 0.4 - ridge) * 0.3;
    }

    pos.setXYZ(i, v.x, v.y, v.z);

    // Bake realistic per-vertex cavity + underside ambient occlusion
    const bottomAO = Math.max(0, Math.min(1, 0.58 + (uy + 0.7) * 0.34));
    const cavity = Math.max(0.34, Math.min(1.0, 1.0 - creviceDepth * 0.78 - cutDepth * 0.10));
    vertAO[i] = Math.max(0.32, Math.min(1.0, bottomAO * cavity));
  }

  geo.setAttribute('aVertexAO', new THREE.BufferAttribute(vertAO, 1));
  geo.computeVertexNormals();
  return geo;
}

interface BrokenRockPart {
  kind: FallenShapeKind;
  seed: number;
  /** Centre, edge lengths (before the whole rock is fitted to its box) and turn about y. */
  at: [number, number, number];
  size: [number, number, number];
  yaw: number;
}

/**
 * Outcrops and loose trail rock as angular broken blocks (FallenBlockShapes polyhedra): beds stacked with
 * slightly different outlines, or a block with a piece fallen off it. `box` is x/y/z min, max of the whole rock,
 * which placement (rockExtents) relies on. Keyed by the same variant seeds as createSculptedRockGeometry.
 */
const BROKEN_ROCKS: Record<number, { box: [number, number, number, number, number, number]; parts: BrokenRockPart[] }> = {
  // Three beds, each stepped back from the one below
  1: {
    box: [-1.16, 1.09, -0.8, 0.64, -1.01, 1.2],
    parts: [
      { kind: 'block', seed: 41, at: [0, -0.4, 0], size: [2.1, 0.72, 1.95], yaw: 0 },
      { kind: 'slab', seed: 42, at: [0.12, 0.08, -0.1], size: [1.75, 0.42, 1.7], yaw: 0.22 },
      { kind: 'block', seed: 43, at: [-0.2, 0.42, 0.08], size: [1.2, 0.46, 1.25], yaw: -0.3 },
    ],
  },
  // A tall jointed block with a piece fallen off one side
  2: {
    box: [-0.94, 0.82, -0.76, 0.58, -1.08, 1.01],
    parts: [
      { kind: 'split', seed: 44, at: [-0.12, 0, -0.18], size: [1.5, 1.35, 1.6], yaw: 0.15 },
      { kind: 'chunk', seed: 45, at: [0.45, -0.38, 0.7], size: [0.9, 0.62, 0.8], yaw: 0.7 },
    ],
  },
  // A hard cap bed overhanging a softer, narrower one
  3: {
    box: [-1.5, 1.41, -0.69, 0.48, -1.26, 1.26],
    parts: [
      { kind: 'block', seed: 46, at: [-0.1, -0.35, 0], size: [2.1, 0.75, 1.85], yaw: 0.1 },
      { kind: 'slab', seed: 47, at: [0.05, 0.2, 0.02], size: [2.85, 0.5, 2.45], yaw: -0.06 },
    ],
  },
  21: {
    box: [-1.08, 1.17, -0.68, 0.72, -0.9, 1.02],
    parts: [{ kind: 'chunk', seed: 48, at: [0, 0, 0], size: [1, 1, 1], yaw: 0 }],
  },
  22: {
    box: [-1.02, 1.17, -0.49, 0.22, -0.9, 1.1],
    parts: [{ kind: 'slab', seed: 49, at: [0, 0, 0], size: [1, 1, 1], yaw: 0 }],
  },
  23: {
    box: [-1.19, 0.99, -0.65, 0.75, -0.91, 0.77],
    parts: [{ kind: 'chunk', seed: 50, at: [0, 0, 0], size: [1, 1, 1], yaw: 0 }],
  },
};

function createBrokenRockGeometry(variantSeed: number, detail: 1 | 2): THREE.BufferGeometry {
  const { box, parts } = BROKEN_ROCKS[variantSeed];
  const pos: number[] = [];
  const nor: number[] = [];
  const ao: number[] = [];
  const idx: number[] = [];
  for (const part of parts) {
    const shape = buildFallenShape(part.kind, part.seed, detail);
    const base = pos.length / 3;
    const c = Math.cos(part.yaw);
    const sn = Math.sin(part.yaw);
    const [sx, sy, sz] = part.size;
    for (let i = 0; i < shape.ao.length; i++) {
      const x = shape.positions[i * 3] * sx;
      const z = shape.positions[i * 3 + 2] * sz;
      pos.push(part.at[0] + x * c + z * sn, part.at[1] + shape.positions[i * 3 + 1] * sy, part.at[2] - x * sn + z * c);
      const nx = shape.normals[i * 3] / sx;
      const nz = shape.normals[i * 3 + 2] / sz;
      nor.push(nx * c + nz * sn, shape.normals[i * 3 + 1] / sy, -nx * sn + nz * c);
      ao.push(shape.ao[i]);
    }
    for (const i of shape.index) idx.push(base + i);
  }
  // Fit the whole rock to its box; normals take the inverse scale
  for (let a = 0; a < 3; a++) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = a; i < pos.length; i += 3) {
      lo = Math.min(lo, pos[i]);
      hi = Math.max(hi, pos[i]);
    }
    const k = (box[a * 2 + 1] - box[a * 2]) / (hi - lo);
    for (let i = a; i < pos.length; i += 3) {
      pos[i] = box[a * 2] + (pos[i] - lo) * k;
      nor[i] /= k;
    }
  }
  const height = box[3] - box[2];
  for (let i = 0; i < ao.length; i++) ao[i] *= 0.72 + 0.28 * Math.min(1, ((pos[i * 3 + 1] - box[2]) / height) * 1.6);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('aVertexAO', new THREE.Float32BufferAttribute(ao, 1));
  geo.setIndex(idx);
  geo.normalizeNormals();
  return geo;
}

/** The rock mesh of a variant: broken blocks where there are any, else water-worn / dripstone sculpting. */
function createRockVariantGeometry(variantSeed: number, archetype: RockArchetype, detail: number): THREE.BufferGeometry {
  if (!BROKEN_ROCKS[variantSeed]) return createSculptedRockGeometry(variantSeed, archetype, detail);
  // Only the near outcrops on desktop (detail 3) get subdivided faces
  return createBrokenRockGeometry(variantSeed, detail >= 3 ? 2 : 1);
}

interface FoliageSprigTextures {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
}

/**
 * Generates a 256x256 alpha-cutout desert shrub branch sprig diffuse + normal DataTexture
 * (pure math, works in both WebGL and headless Node).
 * - 'sage_juniper': gnarled grey-brown twigs with dense dusty silver-sage & Utah juniper scale-needle clusters
 * - 'river_willow': slender arching olive-brown stems with delicate feathery riparian willow / tamarisk leaves
 */
function createFoliageSprigTextures(style: 'sage_juniper' | 'river_willow'): FoliageSprigTextures {
  const size = 256;
  const total = size * size;
  const rgba = new Uint8Array(total * 4);
  const height = new Float32Array(total);
  const alphaF = new Float32Array(total);
  const rng = new SeededRandom(`foliage-sprig-${style}`);

  const paintPixel = (
    px: number,
    py: number,
    r: number,
    g: number,
    b: number,
    a: number,
    h: number
  ) => {
    if (px < 0 || px >= size || py < 0 || py >= size) return;
    const idx = py * size + px;
    if (h >= height[idx] - 0.04 || alphaF[idx] < 0.2) {
      const blend = Math.max(0, Math.min(1, a));
      const prevA = alphaF[idx];
      const outA = Math.max(prevA, blend);
      const w = prevA < 0.05 ? 1.0 : Math.min(1.0, blend * 1.15);
      const p4 = idx * 4;
      rgba[p4] = Math.round(rgba[p4] * (1 - w) + Math.min(255, Math.max(0, r)) * w);
      rgba[p4 + 1] = Math.round(rgba[p4 + 1] * (1 - w) + Math.min(255, Math.max(0, g)) * w);
      rgba[p4 + 2] = Math.round(rgba[p4 + 2] * (1 - w) + Math.min(255, Math.max(0, b)) * w);
      rgba[p4 + 3] = Math.round(outA * 255);
      alphaF[idx] = outA;
      if (h > height[idx]) height[idx] = h;
    }
  };

  const drawSegment = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    rad0: number,
    rad1: number,
    col: [number, number, number],
    hBase: number
  ) => {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(4, Math.ceil(dist * 1.6));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = x0 + (x1 - x0) * t;
      const cy = y0 + (y1 - y0) * t;
      const rad = rad0 + (rad1 - rad0) * t;
      const rCeil = Math.ceil(rad + 1.2);
      const ix0 = Math.floor(cx) - rCeil;
      const ix1 = Math.floor(cx) + rCeil;
      const iy0 = Math.floor(cy) - rCeil;
      const iy1 = Math.floor(cy) + rCeil;
      for (let py = iy0; py <= iy1; py++) {
        for (let px = ix0; px <= ix1; px++) {
          const d = Math.hypot(px - cx, py - cy);
          if (d > rad + 0.8) continue;
          const cov = Math.max(0, Math.min(1, (rad + 0.6 - d) / 1.1));
          const shade = 0.72 + 0.35 * (1.0 - d / Math.max(0.5, rad));
          paintPixel(px, py, col[0] * shade, col[1] * shade, col[2] * shade, cov, hBase + cov * 0.25);
        }
      }
    }
  };

  const drawLeafCluster = (
    cx: number,
    cy: number,
    ang: number,
    len: number,
    wid: number,
    baseCol: [number, number, number],
    tipCol: [number, number, number],
    hBase: number,
    lobed: boolean
  ) => {
    const cosA = Math.cos(ang);
    const sinA = Math.sin(ang);
    const bound = Math.ceil(Math.max(len, wid) * 1.25 + 2);
    const x0 = Math.floor(cx) - bound;
    const x1 = Math.floor(cx) + bound;
    const y0 = Math.floor(cy) - bound;
    const y1 = Math.floor(cy) + bound;

    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px - cx;
        const dy = py - cy;
        const along = dx * cosA + dy * sinA;
        const across = -dx * sinA + dy * cosA;
        const u = along / len; // 0..1 along leaflet
        if (u < -0.10 || u > 1.08) continue;

        // Serrated / feathery botanical leaflet envelope
        const taper = Math.sin(Math.max(0, Math.min(1, u)) * Math.PI);
        const serrate = lobed ? 0.76 + 0.28 * Math.sin(u * Math.PI * 5.0) : 0.85 + 0.16 * Math.sin(u * Math.PI * 7.0);
        const halfW = wid * Math.pow(Math.max(0.001, taper), 0.72) * serrate;
        const distNorm = Math.abs(across) / Math.max(0.4, halfW);
        if (distNorm > 1.15) continue;

        const cov = Math.max(0, Math.min(1, (1.08 - distNorm) * 2.8));
        const rib = 1.0 - Math.min(1.0, distNorm * 0.65);
        const cr = (baseCol[0] + (tipCol[0] - baseCol[0]) * u) * (0.80 + 0.28 * rib);
        const cg = (baseCol[1] + (tipCol[1] - baseCol[1]) * u) * (0.80 + 0.28 * rib);
        const cb = (baseCol[2] + (tipCol[2] - baseCol[2]) * u) * (0.80 + 0.28 * rib);
        paintPixel(px, py, cr, cg, cb, cov, hBase + rib * 0.35 + u * 0.12);
      }
    }
  };

  const isSage = style === 'sage_juniper';
  const barkCol: [number, number, number] = isSage ? [84, 71, 58] : [76, 62, 46];
  const twigTips: { x: number; y: number; ang: number }[] = [];

  // Primary woody stem rising from bottom center (v = 0.05 -> v = 0.84)
  const stemX0 = size * 0.50;
  const stemY0 = size * 0.04;
  const stemX1 = size * (0.50 + rng.range(-0.04, 0.04));
  const stemY1 = size * 0.56;
  drawSegment(stemX0, stemY0, stemX1, stemY1, 4.2, 2.1, barkCol, 0.28);

  // Forked woody sub-twigs fanning up and outward organically
  const subCount = isSage ? 7 : 8;
  for (let b = 0; b < subCount; b++) {
    const tStem = 0.22 + (b / Math.max(1, subCount - 1)) * 0.76;
    const sx = stemX0 + (stemX1 - stemX0) * tStem;
    const sy = stemY0 + (stemY1 - stemY0) * tStem;
    const side = b % 2 === 0 ? -1 : 1;
    const spread = isSage ? rng.range(0.32, 1.02) : rng.range(0.24, 0.88);
    const ang = Math.PI * 0.5 + side * spread * (1.0 - tStem * 0.35) + rng.range(-0.14, 0.14);
    const len = size * rng.range(0.24, 0.42) * (1.08 - tStem * 0.25);
    const ex = Math.max(18, Math.min(size - 18, sx + Math.cos(ang) * len));
    const ey = Math.max(24, Math.min(size - 14, sy + Math.sin(ang) * len));
    drawSegment(sx, sy, ex, ey, 2.2 * (1.0 - tStem * 0.35), 0.9, barkCol, 0.30);

    const nodes = 5;
    for (let n = 1; n <= nodes; n++) {
      const nt = n / nodes;
      twigTips.push({
        x: sx + (ex - sx) * nt,
        y: sy + (ey - sy) * nt,
        ang: ang + rng.range(-0.45, 0.45),
      });
    }
  }
  // Crown apex twig
  drawSegment(stemX1, stemY1, size * 0.5 + rng.range(-10, 10), size * 0.88, 2.0, 0.8, barkCol, 0.30);
  for (let n = 0; n < 4; n++) {
    twigTips.push({
      x: stemX1 + rng.range(-10, 10),
      y: stemY1 + (size * 0.32 * (n + 1)) / 4,
      ang: Math.PI * 0.5 + rng.range(-0.55, 0.55),
    });
  }

  // Paint dense overlapping feathery desert sage/juniper needle tufts or willow lance-leaves along every sub-twig
  for (const node of twigTips) {
    const tuftCount = isSage ? rng.int(4, 6) : rng.int(4, 7);
    for (let k = 0; k < tuftCount; k++) {
      const aOff = node.ang + rng.range(-1.15, 1.15);
      const isDry = rng.chance(isSage ? 0.14 : 0.08);
      const hLayer = 0.36 + rng.range(0.0, 0.45);
      const shade = 0.72 + (node.y / size) * 0.38;

      let baseCol: [number, number, number];
      let tipCol: [number, number, number];
      if (isDry) {
        baseCol = [94 * shade, 76 * shade, 50 * shade];
        tipCol = [142 * shade, 118 * shade, 82 * shade];
      } else if (isSage) {
        // Authentic desert canyon dusty warm silver-sage & sun-bleached juniper olive
        baseCol = [66 * shade, 70 * shade, 48 * shade];
        tipCol = [124 * shade, 126 * shade, 92 * shade];
      } else {
        // Feathery riparian desert willow / tamarisk olive-sage
        baseCol = [48 * shade, 68 * shade, 40 * shade];
        tipCol = [96 * shade, 122 * shade, 72 * shade];
      }

      const len = isSage ? rng.range(18, 34) : rng.range(24, 44);
      const wid = isSage ? rng.range(6.5, 12.5) : rng.range(3.8, 7.2);
      drawLeafCluster(
        node.x + rng.range(-4, 4),
        node.y + rng.range(-4, 4),
        aOff,
        len,
        wid,
        baseCol,
        tipCol,
        hLayer,
        isSage
      );
    }
  }

  // Dilate RGB slightly into alpha=0 border pixels so mipmap linear filtering never produces black fringes!
  const dilate = new Uint8Array(rgba);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (rgba[idx * 4 + 3] > 20) continue;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let oy = -2; oy <= 2; oy++) {
        const ny = y + oy;
        if (ny < 0 || ny >= size) continue;
        for (let ox = -2; ox <= 2; ox++) {
          const nx = x + ox;
          if (nx < 0 || nx >= size) continue;
          const n4 = (ny * size + nx) * 4;
          if (rgba[n4 + 3] > 80) {
            sr += rgba[n4];
            sg += rgba[n4 + 1];
            sb += rgba[n4 + 2];
            cnt++;
          }
        }
      }
      if (cnt > 0) {
        const p4 = idx * 4;
        dilate[p4] = Math.round(sr / cnt);
        dilate[p4 + 1] = Math.round(sg / cnt);
        dilate[p4 + 2] = Math.round(sb / cnt);
      }
    }
  }
  rgba.set(dilate);

  // Compute crisp Sobel normal map from foliage sprig height buffer
  const norm = new Uint8Array(total * 4);
  for (let y = 0; y < size; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(size - 1, y + 1);
    for (let x = 0; x < size; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(size - 1, x + 1);
      const dx = (height[y * size + xp] - height[y * size + xm]) * 3.2;
      const dy = (height[yp * size + x] - height[ym * size + x]) * 3.2;
      const inv = 1.0 / Math.hypot(-dx, -dy, 1.0);
      const p4 = (y * size + x) * 4;
      norm[p4] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      norm[p4 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      norm[p4 + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      norm[p4 + 3] = 255;
    }
  }

  const setup = (data: Uint8Array, srgb: boolean) => {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: setup(rgba, true),
    normalMap: setup(norm, false),
  };
}

/**
 * Fine 44-blade sun-cured Arizona canyon bunchgrass & Indian ricegrass tuft
 * (slender arching/drooping blades + delicate rising seed-plume stalks; muted earth/straw/olive palette).
 */
function createBunchgrassGeometry(): THREE.BufferGeometry {
  const bladeCount = 44;
  const plumeCount = 6;
  const segsPerBlade = 4;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const rng = new SeededRandom('desert-bunchgrass-v3');

  const rootCol = new THREE.Color(0x271f15);
  const midDry = new THREE.Color(0x6d5d3b);
  const midOlive = new THREE.Color(0x4b512e);
  const tipStraw = new THREE.Color(0xa6946b);
  const tipOlive = new THREE.Color(0x7c7b4d);
  const tmpCol = new THREE.Color();
  const bladeMid = new THREE.Color();
  const bladeTip = new THREE.Color();

  let vertOffset = 0;
  for (let b = 0; b < bladeCount; b++) {
    const ringFrac = b / bladeCount;
    const az = b * 2.399963 + rng.range(-0.18, 0.18); // golden angle distribution
    const isOuter = ringFrac > 0.45;
    const lean = isOuter ? rng.range(0.52, 1.12) : rng.range(0.18, 0.56);
    const height = isOuter ? rng.range(0.24, 0.58) : rng.range(0.42, 0.78);
    const droop = isOuter ? rng.range(0.28, 0.52) : rng.range(0.14, 0.30);
    const baseW = rng.range(0.011, 0.021);
    const baseR = isOuter ? rng.range(0.06, 0.18) : rng.range(0.01, 0.08);
    const twist = rng.range(-0.55, 0.55);

    const dryMix = rng.range(0.0, 1.0);
    bladeMid.copy(midOlive).lerp(midDry, dryMix);
    bladeTip.copy(tipOlive).lerp(tipStraw, Math.min(1.0, dryMix + 0.28));

    const cosA = Math.cos(az);
    const sinA = Math.sin(az);

    for (let s = 0; s <= segsPerBlade; s++) {
      const t = s / segsPerBlade;
      const arch = Math.pow(t, 1.48) * lean * height;
      const cx = cosA * (baseR + arch);
      const cz = sinA * (baseR + arch);
      const cy = height * (t - droop * t * t * t) - 0.02;
      const halfW = baseW * (1.0 - t * 0.92);

      const tAz = az + twist * t;
      const sideX = -Math.sin(tAz);
      const sideZ = Math.cos(tAz);

      positions.push(
        cx - sideX * halfW,
        cy,
        cz - sideZ * halfW,
        cx + sideX * halfW,
        cy,
        cz + sideZ * halfW
      );

      if (t < 0.42) tmpCol.copy(rootCol).lerp(bladeMid, t / 0.42);
      else tmpCol.copy(bladeMid).lerp(bladeTip, (t - 0.42) / 0.58);

      colors.push(tmpCol.r, tmpCol.g, tmpCol.b, tmpCol.r, tmpCol.g, tmpCol.b);
    }

    for (let s = 0; s < segsPerBlade; s++) {
      const i0 = vertOffset + s * 2;
      const i1 = i0 + 1;
      const i2 = i0 + 2;
      const i3 = i0 + 3;
      indices.push(i0, i1, i2, i1, i3, i2);
    }
    vertOffset += (segsPerBlade + 1) * 2;
  }

  // Tall fine golden seed-plume stalks rising above the bunchgrass clump
  const plumeCol = new THREE.Color(0xb8a57a);
  for (let p = 0; p < plumeCount; p++) {
    const az = p * 2.399963 + rng.range(-0.3, 0.3);
    const height = rng.range(0.68, 0.96);
    const lean = rng.range(0.22, 0.48);
    const cosA = Math.cos(az);
    const sinA = Math.sin(az);
    const sideX = -sinA;
    const sideZ = cosA;

    for (let s = 0; s <= segsPerBlade; s++) {
      const t = s / segsPerBlade;
      const arch = Math.pow(t, 1.65) * lean * height;
      const cx = cosA * (0.03 + arch);
      const cz = sinA * (0.03 + arch);
      const cy = height * (t - 0.16 * t * t) - 0.02;
      // Thin stalk swelling slightly into a feathery wheat seed-plume near the tip
      const halfW = t > 0.62 ? 0.022 * Math.sin(((t - 0.62) / 0.38) * Math.PI) + 0.005 : 0.006;

      positions.push(
        cx - sideX * halfW,
        cy,
        cz - sideZ * halfW,
        cx + sideX * halfW,
        cy,
        cz + sideZ * halfW
      );
      tmpCol.copy(rootCol).lerp(t > 0.6 ? plumeCol : midDry, Math.min(1, t * 1.25));
      colors.push(tmpCol.r, tmpCol.g, tmpCol.b, tmpCol.r, tmpCol.g, tmpCol.b);
    }
    for (let s = 0; s < segsPerBlade; s++) {
      const i0 = vertOffset + s * 2;
      const i1 = i0 + 1;
      const i2 = i0 + 2;
      const i3 = i0 + 3;
      indices.push(i0, i1, i2, i1, i3, i2);
    }
    vertOffset += (segsPerBlade + 1) * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Realistic 28-leaf Fibonacci-spiral Desert Agave / Banana Yucca rosette:
 * - 8 dried curling tan-brown dead lower skirt leaves hugging the ground
 * - 20 recurved 3D V-channeled glaucous sage-blue succulent sword leaves tapering to dark terminal spines
 */
function createAgaveGeometry(): THREE.BufferGeometry {
  const leafCount = 28;
  const segs = 4;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const rng = new SeededRandom('desert-agave-v3');

  const coreCol = new THREE.Color(0x1b241b);
  const midSage = new THREE.Color(0x475a4a);
  const edgeBloom = new THREE.Color(0x6d7d6a);
  const spineCol = new THREE.Color(0x2d1b12);
  const deadBase = new THREE.Color(0x3a2c1c);
  const deadTip = new THREE.Color(0x6e563a);
  const tmp = new THREE.Color();

  let vertOffset = 0;
  for (let b = 0; b < leafCount; b++) {
    const frac = b / (leafCount - 1); // 0 = innermost upright, 1 = outermost dead skirt
    const isDeadSkirt = frac > 0.72;
    const az = b * 2.399963 + rng.range(-0.08, 0.08);
    const tilt = 0.22 + frac * 1.18 + rng.range(-0.05, 0.05);
    const len = isDeadSkirt ? rng.range(0.42, 0.62) : 0.44 + Math.sin(frac * Math.PI * 0.85) * 0.34 + rng.range(-0.04, 0.04);
    const maxW = isDeadSkirt ? 0.048 : 0.052 + (1.0 - Math.abs(frac - 0.4) * 1.2) * 0.024;
    const recurve = isDeadSkirt ? 0.24 : 0.14 * frac;

    const dirX = Math.cos(az) * Math.sin(tilt);
    const dirY = Math.cos(tilt);
    const dirZ = Math.sin(az) * Math.sin(tilt);
    const sideX = -Math.sin(az);
    const sideZ = Math.cos(az);
    // Upward perpendicular to leaf direction for V-channel concavity
    const upX = -Math.cos(az) * Math.cos(tilt);
    const upY = Math.sin(tilt);
    const upZ = -Math.sin(az) * Math.cos(tilt);

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const wProfile = Math.sin(Math.pow(t, 0.65) * Math.PI * 0.82 + 0.32) * (1.0 - t * 0.92);
      const halfW = maxW * Math.max(0.02, wProfile);
      const grooveDepth = halfW * (isDeadSkirt ? 0.25 : 0.48) * (1.0 - t * 0.7);
      const archDip = -recurve * t * t * len;

      const cx = dirX * len * t + Math.cos(az) * 0.03;
      const cy = Math.max(0.01, dirY * len * t + 0.02 + archDip);
      const cz = dirZ * len * t + Math.sin(az) * 0.03;

      // 3-vertex V-grooved cross section (left raised rim, sunken central keel, right raised rim)
      positions.push(
        cx - sideX * halfW + upX * grooveDepth,
        cy + upY * grooveDepth,
        cz - sideZ * halfW + upZ * grooveDepth,
        cx,
        cy,
        cz,
        cx + sideX * halfW + upX * grooveDepth,
        cy + upY * grooveDepth,
        cz + sideZ * halfW + upZ * grooveDepth
      );

      if (isDeadSkirt) {
        tmp.copy(deadBase).lerp(deadTip, t);
        colors.push(tmp.r, tmp.g, tmp.b, tmp.r * 0.85, tmp.g * 0.85, tmp.b * 0.85, tmp.r, tmp.g, tmp.b);
      } else {
        const edgeC = new THREE.Color().copy(coreCol).lerp(edgeBloom, Math.min(1, t * 1.2));
        const midC = new THREE.Color().copy(coreCol).lerp(midSage, Math.min(1, t * 1.15));
        if (t > 0.85) {
          edgeC.lerp(spineCol, (t - 0.85) / 0.15);
          midC.lerp(spineCol, (t - 0.85) / 0.15);
        }
        colors.push(edgeC.r, edgeC.g, edgeC.b, midC.r, midC.g, midC.b, edgeC.r, edgeC.g, edgeC.b);
      }
    }

    for (let s = 0; s < segs; s++) {
      const r0 = vertOffset + s * 3;
      const r1 = vertOffset + (s + 1) * 3;
      indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
      indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
    }
    vertOffset += (segs + 1) * 3;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Welded articulated Southwest Prickly Pear Cactus (Opuntia) with flattened waxy sage-olive pads
 * and warm terracotta-ochre fruit buds along upper rims.
 */
function createPricklyPearGeometry(): THREE.BufferGeometry {
  const rng = new SeededRandom('desert-opuntia-v1');
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const padBase = createWeldedIcosahedron(2);
  const pPos = padBase.attributes.position as THREE.BufferAttribute;
  const pIdx = padBase.index!.array;

  const corkCol = new THREE.Color(0x524634);
  const padDark = new THREE.Color(0x3b4831);
  const padLit = new THREE.Color(0x63704e);
  const fruitCol = new THREE.Color(0x8c3a23);
  const tmp = new THREE.Color();

  const appendPad = (
    ox: number,
    oy: number,
    oz: number,
    sx: number,
    sy: number,
    sz: number,
    rotX: number,
    rotY: number,
    rotZ: number,
    isBase: boolean,
    isFruit = false
  ) => {
    const euler = new THREE.Euler(rotX, rotY, rotZ, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(euler);
    const v = new THREE.Vector3();
    const baseVert = positions.length / 3;

    for (let i = 0; i < pPos.count; i++) {
      v.set(pPos.getX(i), pPos.getY(i), pPos.getZ(i));
      // Slight pear-shaped taper toward base + subtle organic areole dimples
      const pearTaper = isFruit ? 1.0 : 0.84 + (v.y + 1.0) * 0.14;
      const dimple = isFruit ? 0 : Math.sin(v.x * 11.0 + v.y * 9.0) * Math.cos(v.y * 10.0) * 0.035;
      v.x *= sx * pearTaper * (1.0 + dimple);
      v.y *= sy * (1.0 + dimple * 0.5);
      v.z *= sz * (1.0 + dimple);
      v.applyQuaternion(q);
      v.x += ox;
      v.y += oy;
      v.z += oz;
      positions.push(v.x, v.y, v.z);

      if (isFruit) {
        tmp.copy(fruitCol).multiplyScalar(0.85 + Math.max(0, pPos.getY(i)) * 0.25);
      } else {
        const hNorm = Math.max(0, Math.min(1, (pPos.getY(i) + 1.0) * 0.5));
        tmp.copy(padDark).lerp(padLit, hNorm);
        if (isBase && hNorm < 0.45) tmp.lerp(corkCol, (0.45 - hNorm) / 0.45);
        tmp.multiplyScalar(0.92 + Math.max(0, dimple) * 2.2);
      }
      colors.push(tmp.r, tmp.g, tmp.b);
    }
    for (let i = 0; i < pIdx.length; i++) indices.push(baseVert + pIdx[i]);
  };

  // Rooted main cladode + 4 branching daughter pads + tiny desert prickly-pear buds
  appendPad(0, 0.22, 0, 0.20, 0.26, 0.052, 0.08, 0.1, -0.06, true);
  appendPad(0.20, 0.46, 0.05, 0.18, 0.23, 0.046, 0.14, 0.55, -0.42, false);
  appendPad(-0.18, 0.44, -0.06, 0.17, 0.22, 0.045, -0.10, -0.45, 0.46, false);
  appendPad(0.02, 0.64, -0.02, 0.15, 0.20, 0.042, -0.12, 1.15, 0.12, false);
  appendPad(-0.28, 0.26, 0.14, 0.16, 0.20, 0.046, 0.22, 1.25, 0.55, true);
  // Subtle desert pear buds along upper pad crowns
  for (let f = 0; f < 3; f++) {
    appendPad(
      rng.range(-0.20, 0.22),
      rng.range(0.62, 0.82),
      rng.range(-0.08, 0.08),
      0.036,
      0.048,
      0.036,
      rng.range(-0.2, 0.2),
      rng.range(0, Math.PI),
      rng.range(-0.2, 0.2),
      false,
      true
    );
  }
  padBase.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a genuinely realistic desert shrub split into:
 * 1. `woodGeo`: gnarled, crooked multi-forked weathered trunk, roots & secondary twigs
 * 2. `foliageGeo`: 34..38 curved, V-folded 3D alpha-cutout sprig cards clustered organically around branch tips
 *    with radial interior ambient occlusion (completely replaces low-poly green icosahedron blobs!).
 */
function createBranchingShrubGeometries(style: 'sage_juniper' | 'river_willow'): {
  woodGeo: THREE.BufferGeometry;
  foliageGeo: THREE.BufferGeometry;
} {
  const isSage = style === 'sage_juniper';
  const rng = new SeededRandom(`branching-shrub-${style}-v3`);

  // --- 1. Gnarled woody skeleton ---
  const wPos: number[] = [];
  const wCol: number[] = [];
  const wIdx: number[] = [];
  const barkDark = new THREE.Color(isSage ? 0x352b22 : 0x30261c);
  const barkSilver = new THREE.Color(isSage ? 0x6a5d4f : 0x564636);
  const tmpCol = new THREE.Color();

  const addBranchTube = (pts: THREE.Vector3[], rStart: number, rEnd: number, radialSegs = 5) => {
    const baseVert = wPos.length / 3;
    const rings = pts.length;
    const tang = new THREE.Vector3();
    const refUp = new THREE.Vector3();
    const right = new THREE.Vector3();
    const perp = new THREE.Vector3();

    for (let r = 0; r < rings; r++) {
      const t = r / (rings - 1);
      const rad = rStart + (rEnd - rStart) * t;
      if (r === 0) tang.subVectors(pts[1], pts[0]).normalize();
      else if (r === rings - 1) tang.subVectors(pts[r], pts[r - 1]).normalize();
      else tang.subVectors(pts[r + 1], pts[r - 1]).normalize();

      refUp.set(Math.abs(tang.y) > 0.9 ? 1 : 0, Math.abs(tang.y) > 0.9 ? 0 : 1, 0);
      right.crossVectors(tang, refUp).normalize();
      perp.crossVectors(right, tang).normalize();

      tmpCol.copy(barkDark).lerp(barkSilver, Math.min(1, t * 0.85 + 0.15));
      for (let s = 0; s < radialSegs; s++) {
        const a = (s / radialSegs) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        wPos.push(
          pts[r].x + (right.x * ca + perp.x * sa) * rad,
          pts[r].y + (right.y * ca + perp.y * sa) * rad,
          pts[r].z + (right.z * ca + perp.z * sa) * rad
        );
        wCol.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }

    for (let r = 0; r < rings - 1; r++) {
      const r0 = baseVert + r * radialSegs;
      const r1 = baseVert + (r + 1) * radialSegs;
      for (let s = 0; s < radialSegs; s++) {
        const sNext = (s + 1) % radialSegs;
        wIdx.push(r0 + s, r0 + sNext, r1 + s, r0 + sNext, r1 + sNext, r1 + s);
      }
    }
  };

  interface FoliageAnchor {
    pos: THREE.Vector3;
    dir: THREE.Vector3;
    ao: number;
  }
  const anchors: FoliageAnchor[] = [];

  const primaryCount = isSage ? 5 : 6;
  for (let b = 0; b < primaryCount; b++) {
    const az = (b / primaryCount) * Math.PI * 2 + rng.range(-0.34, 0.34);
    const spread = isSage ? rng.range(0.32, 0.62) : rng.range(0.42, 0.78);
    const hTop = isSage ? rng.range(0.62, 0.98) : rng.range(0.88, 1.32);

    const p0 = new THREE.Vector3(Math.cos(az) * 0.04, -0.06, Math.sin(az) * 0.04);
    const p1 = new THREE.Vector3(
      Math.cos(az + rng.range(-0.25, 0.25)) * spread * 0.38,
      hTop * 0.36,
      Math.sin(az + rng.range(-0.25, 0.25)) * spread * 0.38
    );
    const p2 = new THREE.Vector3(
      Math.cos(az + rng.range(-0.32, 0.32)) * spread * 0.76,
      hTop * 0.74,
      Math.sin(az + rng.range(-0.32, 0.32)) * spread * 0.76
    );
    const p3 = new THREE.Vector3(
      Math.cos(az) * spread * (isSage ? 0.98 : 1.18),
      hTop * (isSage ? 1.0 : 0.94),
      Math.sin(az) * spread * (isSage ? 0.98 : 1.18)
    );
    addBranchTube([p0, p1, p2, p3], isSage ? 0.055 : 0.042, 0.012, 5);

    const tipDir = new THREE.Vector3().subVectors(p3, p2).normalize();
    anchors.push({ pos: p2.clone(), dir: tipDir.clone(), ao: 0.68 });
    anchors.push({ pos: p3.clone(), dir: tipDir.clone(), ao: 0.96 });

    // 2 forked secondary twigs off each primary limb
    for (let st = 0; st < 2; st++) {
      const subStart = st === 0 ? p1.clone().lerp(p2, 0.55) : p2.clone();
      const sAz = az + (st === 0 ? -1 : 1) * rng.range(0.45, 0.95);
      const sLen = isSage ? rng.range(0.24, 0.42) : rng.range(0.32, 0.55);
      const subMid = subStart
        .clone()
        .add(new THREE.Vector3(Math.cos(sAz) * sLen * 0.55, sLen * (isSage ? 0.48 : 0.36), Math.sin(sAz) * sLen * 0.55));
      const subEnd = subStart
        .clone()
        .add(new THREE.Vector3(Math.cos(sAz) * sLen, sLen * (isSage ? 0.72 : 0.22), Math.sin(sAz) * sLen));
      addBranchTube([subStart, subMid, subEnd], 0.022, 0.008, 4);

      const sDir = new THREE.Vector3().subVectors(subEnd, subStart).normalize();
      anchors.push({ pos: subMid, dir: sDir, ao: 0.74 });
      anchors.push({ pos: subEnd, dir: sDir, ao: 0.98 });
    }
  }
  // Central crown anchor
  anchors.push({ pos: new THREE.Vector3(0, isSage ? 0.68 : 0.95, 0), dir: new THREE.Vector3(0, 1, 0), ao: 0.82 });

  // --- 2. Curved, V-folded 3D Alpha-Cutout Foliage Sprig Cards ---
  const fPos: number[] = [];
  const fUv: number[] = [];
  const fCol: number[] = [];
  const fIdx: number[] = [];

  const appendCurvedSprigCard = (
    origin: THREE.Vector3,
    yaw: number,
    pitch: number,
    roll: number,
    cardW: number,
    cardH: number,
    aoInner: number,
    aoOuter: number
  ) => {
    const baseVert = fPos.length / 3;
    const euler = new THREE.Euler(pitch, yaw, roll, 'YXZ');
    const q = new THREE.Quaternion().setFromEuler(euler);
    const v = new THREE.Vector3();

    // 3 columns x 3 rows folded V-cupped botanical sprig card (volumetric from all camera angles!)
    for (let r = 0; r <= 2; r++) {
      const rv = r / 2; // 0 = twig base, 1 = sunlit sprig tip
      const archZ = -rv * rv * cardH * 0.18;
      const shade = aoInner + (aoOuter - aoInner) * rv;
      for (let c = 0; c <= 2; c++) {
        const cu = c / 2; // 0..1
        const lx = (cu - 0.5) * cardW;
        const cupZ = Math.abs(cu - 0.5) * cardW * 0.28; // V-fold across width so card never looks razor-flat
        const ly = rv * cardH - cardH * 0.14;
        const lz = archZ + cupZ;

        v.set(lx, ly, lz).applyQuaternion(q).add(origin);
        fPos.push(v.x, v.y, v.z);
        fUv.push(cu, rv);
        fCol.push(shade, shade, shade);
      }
    }

    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < 2; c++) {
        const a = baseVert + r * 3 + c;
        const b = a + 1;
        const d = a + 3;
        const e = d + 1;
        fIdx.push(a, b, d, b, e, d);
      }
    }
  };

  // Mount crossed pairs of airy sprig cards on each woody branch anchor (~38 cards per shrub)
  for (const anc of anchors) {
    const baseYaw = Math.atan2(anc.pos.x, anc.pos.z);
    const cardsHere = anc.ao > 0.85 ? 2 : 1;
    for (let k = 0; k < cardsHere; k++) {
      const yaw = baseYaw + k * 1.45 + rng.range(-0.55, 0.55);
      const pitch = isSage ? rng.range(0.18, 0.78) : rng.range(0.32, 1.05);
      const roll = rng.range(-0.45, 0.45);
      const cardW = isSage ? rng.range(0.42, 0.64) : rng.range(0.56, 0.86);
      const cardH = isSage ? rng.range(0.40, 0.62) : rng.range(0.62, 0.96);
      const jitterPos = anc.pos
        .clone()
        .add(new THREE.Vector3(rng.range(-0.08, 0.08), rng.range(-0.06, 0.06), rng.range(-0.08, 0.08)));
      appendCurvedSprigCard(jitterPos, yaw, pitch, roll, cardW, cardH, anc.ao * 0.58, anc.ao);
    }
  }

  const woodGeo = new THREE.BufferGeometry();
  woodGeo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
  woodGeo.setAttribute('color', new THREE.Float32BufferAttribute(wCol, 3));
  woodGeo.setIndex(wIdx);
  woodGeo.computeVertexNormals();

  const foliageGeo = new THREE.BufferGeometry();
  foliageGeo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  foliageGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
  foliageGeo.setAttribute('color', new THREE.Float32BufferAttribute(fCol, 3));
  foliageGeo.setIndex(fIdx);
  foliageGeo.computeVertexNormals();

  return { woodGeo, foliageGeo };
}

/**
 * Lightweight 6-card volumetric cross-cluster Far-LOD foliage geometry (>135m away),
 * cutting distant shrub vertex count and alpha-cutout overdraw by ~84%.
 */
function createFarLodShrubFoliageGeometry(style: 'sage_juniper' | 'river_willow'): THREE.BufferGeometry {
  const isSage = style === 'sage_juniper';
  const rng = new SeededRandom(`far-lod-shrub-${style}`);
  const fPos: number[] = [];
  const fUv: number[] = [];
  const fCol: number[] = [];
  const fIdx: number[] = [];
  const v = new THREE.Vector3();
  const cardCount = 6;
  const radius = isSage ? 0.34 : 0.48;
  const centerY = isSage ? 0.46 : 0.68;

  for (let i = 0; i < cardCount; i++) {
    const yaw = (i / cardCount) * Math.PI * 2 + 0.25;
    const pitch = isSage ? 0.32 : 0.44;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, yaw, rng.range(-0.2, 0.2), 'YXZ'));
    const w = isSage ? 0.78 : 1.08;
    const h = isSage ? 0.72 : 1.06;
    const ox = Math.sin(yaw) * radius * 0.55;
    const oz = Math.cos(yaw) * radius * 0.55;
    const baseVert = fPos.length / 3;

    const corners: [number, number, number, number, number][] = [
      [-w * 0.5, -h * 0.18, 0, 0, 0.62],
      [w * 0.5, -h * 0.18, 1, 0, 0.62],
      [-w * 0.5, h * 0.82, 0, 1, 0.96],
      [w * 0.5, h * 0.82, 1, 1, 0.96],
    ];
    for (const [lx, ly, cu, cv, shade] of corners) {
      v.set(lx, ly, 0).applyQuaternion(q);
      fPos.push(v.x + ox, v.y + centerY * 0.5, v.z + oz);
      fUv.push(cu, cv);
      fCol.push(shade, shade, shade);
    }
    fIdx.push(baseVert, baseVert + 1, baseVert + 2, baseVert + 1, baseVert + 3, baseVert + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(fCol, 3));
  geo.setIndex(fIdx);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sun-bleached gnarled twisted desert juniper driftwood / deadwood snag geometry.
 */
function createGnarledDriftwoodGeometry(): THREE.BufferGeometry {
  const rng = new SeededRandom('desert-gnarled-driftwood-v1');
  const wPos: number[] = [];
  const wCol: number[] = [];
  const wIdx: number[] = [];
  const rootDark = new THREE.Color(0x3a2e23);
  const bleached = new THREE.Color(0x9a8c79);
  const tmpCol = new THREE.Color();

  const addTwistedLimb = (pts: THREE.Vector3[], r0: number, r1: number, segs = 6) => {
    const baseVert = wPos.length / 3;
    const tang = new THREE.Vector3();
    const refUp = new THREE.Vector3();
    const right = new THREE.Vector3();
    const perp = new THREE.Vector3();

    for (let r = 0; r < pts.length; r++) {
      const t = r / (pts.length - 1);
      const rad = r0 + (r1 - r0) * Math.pow(t, 0.82);
      if (r === 0) tang.subVectors(pts[1], pts[0]).normalize();
      else if (r === pts.length - 1) tang.subVectors(pts[r], pts[r - 1]).normalize();
      else tang.subVectors(pts[r + 1], pts[r - 1]).normalize();

      refUp.set(Math.abs(tang.y) > 0.9 ? 1 : 0, Math.abs(tang.y) > 0.9 ? 0 : 1, 0);
      right.crossVectors(tang, refUp).normalize();
      perp.crossVectors(right, tang).normalize();

      tmpCol.copy(rootDark).lerp(bleached, Math.min(1, t * 0.9 + 0.15));
      for (let s = 0; s < segs; s++) {
        const a = (s / segs) * Math.PI * 2 + t * 2.4;
        const flute = 1.0 + 0.18 * Math.sin(s * 2.0 + t * 5.0);
        const ca = Math.cos(a) * rad * flute;
        const sa = Math.sin(a) * rad * flute;
        wPos.push(
          pts[r].x + right.x * ca + perp.x * sa,
          pts[r].y + right.y * ca + perp.y * sa,
          pts[r].z + right.z * ca + perp.z * sa
        );
        wCol.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
    }
    for (let r = 0; r < pts.length - 1; r++) {
      const a0 = baseVert + r * segs;
      const a1 = baseVert + (r + 1) * segs;
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs;
        wIdx.push(a0 + s, a0 + sn, a1 + s, a0 + sn, a1 + sn, a1 + s);
      }
    }
  };

  // Reclining gnarled main trunk + 3 twisted sun-bleached splintered dead branches
  addTwistedLimb(
    [
      new THREE.Vector3(-0.62, 0.02, -0.10),
      new THREE.Vector3(-0.22, 0.14, 0.06),
      new THREE.Vector3(0.24, 0.26, -0.05),
      new THREE.Vector3(0.68, 0.44, 0.12),
      new THREE.Vector3(0.95, 0.62, 0.04),
    ],
    0.13,
    0.022,
    6
  );
  addTwistedLimb(
    [
      new THREE.Vector3(-0.08, 0.17, 0.02),
      new THREE.Vector3(0.08, 0.46, 0.24),
      new THREE.Vector3(0.22, 0.76, 0.34),
    ],
    0.065,
    0.012,
    5
  );
  addTwistedLimb(
    [
      new THREE.Vector3(0.32, 0.29, -0.03),
      new THREE.Vector3(0.46, 0.52, -0.26),
      new THREE.Vector3(0.66, 0.70, -0.36),
    ],
    0.052,
    0.010,
    5
  );
  addTwistedLimb(
    [
      new THREE.Vector3(-0.46, 0.05, -0.06),
      new THREE.Vector3(-0.72, 0.18, 0.20),
    ],
    0.068,
    0.014,
    5
  );

  // Subtle random bark knot jitter
  for (let i = 0; i < wPos.length; i += 3) {
    wPos[i + 1] += rng.range(-0.008, 0.008);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(wPos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(wCol, 3));
  geo.setIndex(wIdx);
  geo.computeVertexNormals();
  return geo;
}

interface PropChunk {
  sStart: number;
  sEnd: number;
  cx: number;
  cz: number;
  radius: number;
  group: THREE.Group;
  nearMeshes: THREE.InstancedMesh[];
  farMeshes: THREE.InstancedMesh[];
  shadowCasters: THREE.InstancedMesh[];
  inShadow: boolean;
  isNearLod: boolean;
}

interface PlantInstanceEntry {
  matrix: THREE.Matrix4;
  shadowDeficit: number;
  skyDeficit: number;
}

interface RockInstanceEntry {
  matrix: THREE.Matrix4;
  shadowDeficit: number;
  skyDeficit: number;
  waterY: number;
  groundY: number;
}

const cachedSprigTextures = new Map<
  'sage_juniper' | 'river_willow',
  ReturnType<typeof createFoliageSprigTextures>
>();

function getCachedFoliageSprigTextures(
  style: 'sage_juniper' | 'river_willow'
): ReturnType<typeof createFoliageSprigTextures> {
  const existing = cachedSprigTextures.get(style);
  if (existing) return existing;
  const created = createFoliageSprigTextures(style);
  cachedSprigTextures.set(style, created);
  return created;
}

interface CachedRockGeoSet {
  rockVariants: THREE.BufferGeometry[];
  rockVariantsFar: THREE.BufferGeometry[];
  rockExtents: { radius: number; minY: number; maxY: number }[];
}
const cachedRockGeoSets = new Map<string, CachedRockGeoSet>();

function getCachedRockGeos(
  heroDetail: number,
  farBoulderDetail: number,
  cobbleDetail: number
): CachedRockGeoSet {
  const key = `${heroDetail}-${farBoulderDetail}-${cobbleDetail}`;
  const existing = cachedRockGeoSets.get(key);
  if (existing) return existing;

  const rockVariants = [
    createRockVariantGeometry(1, 'canyon_block', heroDetail),
    createRockVariantGeometry(2, 'canyon_block', heroDetail),
    createRockVariantGeometry(3, 'cliff_overhang', heroDetail),
    createRockVariantGeometry(11, 'river_boulder', heroDetail),
    createRockVariantGeometry(12, 'river_boulder', heroDetail),
    createRockVariantGeometry(21, 'trail_cobble', cobbleDetail),
    createRockVariantGeometry(22, 'trail_flagstone', cobbleDetail),
    createRockVariantGeometry(23, 'trail_cobble', 1),
    createRockVariantGeometry(31, 'cave_stalagmite', heroDetail),
  ];
  const rockVariantsFar = [
    createRockVariantGeometry(1, 'canyon_block', farBoulderDetail),
    createRockVariantGeometry(2, 'canyon_block', farBoulderDetail),
    createRockVariantGeometry(3, 'cliff_overhang', farBoulderDetail),
    createRockVariantGeometry(11, 'river_boulder', farBoulderDetail),
    createRockVariantGeometry(12, 'river_boulder', farBoulderDetail),
    createRockVariantGeometry(31, 'cave_stalagmite', farBoulderDetail),
  ];
  const rockExtents = rockVariants.map((geo) => {
    geo.computeBoundingBox();
    const { min, max } = geo.boundingBox!;
    return { radius: (max.x - min.x + max.z - min.z) / 4, minY: min.y, maxY: max.y };
  });

  const built: CachedRockGeoSet = { rockVariants, rockVariantsFar, rockExtents };
  cachedRockGeoSets.set(key, built);
  return built;
}

async function warmCachedRockGeosAsync(
  heroDetail: number,
  farBoulderDetail: number,
  cobbleDetail: number,
  budget: FrameBudget,
  isCancelled?: () => boolean
): Promise<boolean> {
  const key = `${heroDetail}-${farBoulderDetail}-${cobbleDetail}`;
  if (cachedRockGeoSets.has(key)) return true;

  const specs: [number, RockArchetype, number][] = [
    [1, 'canyon_block', heroDetail],
    [2, 'canyon_block', heroDetail],
    [3, 'cliff_overhang', heroDetail],
    [11, 'river_boulder', heroDetail],
    [12, 'river_boulder', heroDetail],
    [21, 'trail_cobble', cobbleDetail],
    [22, 'trail_flagstone', cobbleDetail],
    [23, 'trail_cobble', 1],
    [31, 'cave_stalagmite', heroDetail],
  ];
  const farSpecs: [number, RockArchetype, number][] = [
    [1, 'canyon_block', farBoulderDetail],
    [2, 'canyon_block', farBoulderDetail],
    [3, 'cliff_overhang', farBoulderDetail],
    [11, 'river_boulder', farBoulderDetail],
    [12, 'river_boulder', farBoulderDetail],
    [31, 'cave_stalagmite', farBoulderDetail],
  ];
  const rockVariants: THREE.BufferGeometry[] = [];
  for (const [seed, arch, detail] of specs) {
    if (isCancelled?.()) {
      for (const g of rockVariants) g.dispose();
      return false;
    }
    rockVariants.push(createRockVariantGeometry(seed, arch, detail));
    await budget.yieldIfNeeded();
  }
  const rockVariantsFar: THREE.BufferGeometry[] = [];
  for (const [seed, arch, detail] of farSpecs) {
    if (isCancelled?.()) {
      for (const g of rockVariants) g.dispose();
      for (const g of rockVariantsFar) g.dispose();
      return false;
    }
    rockVariantsFar.push(createRockVariantGeometry(seed, arch, detail));
    await budget.yieldIfNeeded();
  }
  const rockExtents = rockVariants.map((geo) => {
    geo.computeBoundingBox();
    const { min, max } = geo.boundingBox!;
    return { radius: (max.x - min.x + max.z - min.z) / 4, minY: min.y, maxY: max.y };
  });
  cachedRockGeoSets.set(key, { rockVariants, rockVariantsFar, rockExtents });
  return true;
}

interface CachedFloraSignGeos {
  grassGeo: THREE.BufferGeometry;
  agaveGeo: THREE.BufferGeometry;
  cactusGeo: THREE.BufferGeometry;
  sageRig: ReturnType<typeof createBranchingShrubGeometries>;
  willowRig: ReturnType<typeof createBranchingShrubGeometries>;
  sageFarFoliageGeo: THREE.BufferGeometry;
  willowFarFoliageGeo: THREE.BufferGeometry;
  driftwoodGeo: THREE.BufferGeometry;
  trunkGeo: THREE.BufferGeometry;
  postGeo: THREE.BufferGeometry;
  signGeo: THREE.BufferGeometry;
  lanternCageGeo: THREE.BufferGeometry;
  lanternGlassGeo: THREE.BufferGeometry;
}
let cachedFloraSignGeos: CachedFloraSignGeos | null = null;

function getCachedFloraSignGeos(): CachedFloraSignGeos {
  if (cachedFloraSignGeos) return cachedFloraSignGeos;
  cachedFloraSignGeos = {
    grassGeo: createBunchgrassGeometry(),
    agaveGeo: createAgaveGeometry(),
    cactusGeo: createPricklyPearGeometry(),
    sageRig: createBranchingShrubGeometries('sage_juniper'),
    willowRig: createBranchingShrubGeometries('river_willow'),
    sageFarFoliageGeo: createFarLodShrubFoliageGeometry('sage_juniper'),
    willowFarFoliageGeo: createFarLodShrubFoliageGeometry('river_willow'),
    driftwoodGeo: createGnarledDriftwoodGeometry(),
    trunkGeo: createFallenTrunkGeometry(),
    postGeo: new THREE.CylinderGeometry(0.08, 0.1, 2.15, 6),
    signGeo: new THREE.BoxGeometry(0.84, 0.56, 0.1),
    lanternCageGeo: new THREE.ConeGeometry(0.12, 0.08, 7),
    lanternGlassGeo: new THREE.CylinderGeometry(0.074, 0.064, 0.18, 8),
  };
  return cachedFloraSignGeos;
}

function createCanyonPropsBuilder(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  isSoftware = false,
  worldGeo?: CanyonWorldGeometry,
  theme?: CanyonTheme,
  isMobileLite = false
) {
  const effTheme = theme ?? path.theme;
  const flora = effTheme.flora;
  const lowPolyProps = isSoftware || isMobileLite;
  const mobileStepMult = isMobileLite ? 1.55 : 1.0;
  const grassStepScale = (1.0 / Math.max(0.20, flora.grassDensity)) * mobileStepMult;
  const allowAgave = flora.agaveDensity > 0.01;
  const allowCactus = flora.cactusDensity > 0.01;
  const allowSage = flora.sageDensity > 0.01;
  const agaveStepScale = (1.0 / Math.max(0.30, flora.agaveDensity)) * mobileStepMult;
  const cactusStepScale = (1.0 / Math.max(0.28, flora.cactusDensity)) * mobileStepMult;
  const sageStepScale = (1.0 / Math.max(0.35, flora.sageDensity)) * mobileStepMult;
  const boulderStepScale = (1.0 / Math.max(0.55, flora.boulderDensity)) * (isMobileLite ? 1.25 : 1.0);
  const willowChance =
    flora.willowDensity <= 0.01
      ? 0
      : Math.max(0.18, Math.min(0.92, 0.72 * flora.willowDensity)) * (isMobileLite ? 0.78 : 1.0);
  const riverRockChance = Math.max(0.28, Math.min(0.88, 0.58 * flora.boulderDensity)) * (isMobileLite ? 0.80 : 1.0);
  const shoreRockChance = Math.max(0.22, Math.min(0.82, 0.48 * flora.boulderDensity)) * (isMobileLite ? 0.80 : 1.0);

  const rootGroup = new THREE.Group();
  const dummy = new THREE.Object3D();
  // Dedicated RNG so prop adjustments never perturb encounter/bridge layout
  const propRng = new SeededRandom(`${path.seed}-props-v2`);

  const rockMat = createCanyonRockMaterial(uniforms, {
    hasTrailInfo: false,
    isPropRock: true,
    keySuffix: 'prop-rock-v3',
  });
  const heroDetail = lowPolyProps ? 2 : 3;
  const farBoulderDetail = isMobileLite ? 1 : 2;
  const cobbleDetail = lowPolyProps ? 1 : 2;
  const { rockVariants, rockVariantsFar, rockExtents } = getCachedRockGeos(
    heroDetail,
    farBoulderDetail,
    cobbleDetail
  );
  const {
    grassGeo,
    agaveGeo,
    cactusGeo,
    sageRig,
    willowRig,
    sageFarFoliageGeo,
    willowFarFoliageGeo,
    driftwoodGeo,
    trunkGeo,
    postGeo,
    signGeo,
    lanternCageGeo,
    lanternGlassGeo,
  } = getCachedFloraSignGeos();
  const disposableInstGeos: THREE.BufferGeometry[] = [];

  const sampleRockLit = (wx: number, wy: number, wz: number) =>
    worldGeo ? worldGeo.sampleMacroLighting(wx, wy, wz) : { shadowDeficit: 0.15, skyDeficit: 0.18 };

  const grassMat = new THREE.MeshStandardMaterial({
    color:
      effTheme.biomeId === 'alpine_gorge'
        ? 0x62b858
        : effTheme.biomeId === 'himalaya'
          ? 0xc4be98
          : 0xffffff,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    grassMat,
    uniforms,
    0.055,
    effTheme.biomeId === 'alpine_gorge'
      ? new THREE.Color(0.42, 0.76, 0.28)
      : effTheme.biomeId === 'himalaya'
        ? new THREE.Color(0.76, 0.74, 0.62)
        : new THREE.Color(0.86, 0.74, 0.40),
    'prop-bunchgrass-wind',
    { normalUpBlend: 0.55, useInstLit: true, tintVariance: 0.18 }
  );

  const agaveMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.74,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    agaveMat,
    uniforms,
    0.014,
    new THREE.Color(0.42, 0.56, 0.34),
    'prop-agave-wind',
    { normalUpBlend: 0.18, useInstLit: true, tintVariance: 0.14 }
  );

  const cactusMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.68,
    metalness: 0.02,
  });
  applyCanyonFoliageShader(
    cactusMat,
    uniforms,
    0.004,
    new THREE.Color(0.38, 0.52, 0.28),
    'prop-cactus-wind',
    { normalUpBlend: 0.12, useInstLit: true, tintVariance: 0.14 }
  );

  const sageSprigTex = getCachedFoliageSprigTextures('sage_juniper');
  const willowSprigTex = getCachedFoliageSprigTextures('river_willow');

  const shrubWoodMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.94,
    metalness: 0.0,
  });
  applyCanyonFoliageShader(
    shrubWoodMat,
    uniforms,
    0.010,
    new THREE.Color(0.18, 0.14, 0.10),
    'prop-shrub-wood',
    { normalUpBlend: 0.08, useInstLit: true, tintVariance: 0.12 }
  );

  // Same wood, but a trunk this size doesn't sway
  const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0 });
  applyCanyonFoliageShader(trunkMat, uniforms, 0, new THREE.Color(0, 0, 0), 'prop-trunk', {
    normalUpBlend: 0,
    useInstLit: true,
    tintVariance: 0.1,
  });

  const useAlphaToCov = !isMobileLite && !isSoftware;
  const sageFoliageMat = new THREE.MeshStandardMaterial({
    map: sageSprigTex.map,
    normalMap: sageSprigTex.normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    vertexColors: true,
    alphaTest: useAlphaToCov ? 0.28 : 0.40,
    alphaToCoverage: useAlphaToCov,
    roughness: 0.86,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    sageFoliageMat,
    uniforms,
    0.028,
    new THREE.Color(0.48, 0.54, 0.30),
    'prop-sage-foliage',
    { normalUpBlend: 0.58, useInstLit: true, tintVariance: 0.18 }
  );

  const willowFoliageMat = new THREE.MeshStandardMaterial({
    map: willowSprigTex.map,
    normalMap: willowSprigTex.normalMap,
    normalScale: new THREE.Vector2(0.80, 0.80),
    vertexColors: true,
    alphaTest: useAlphaToCov ? 0.28 : 0.38,
    alphaToCoverage: useAlphaToCov,
    roughness: 0.82,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });
  applyCanyonFoliageShader(
    willowFoliageMat,
    uniforms,
    0.042,
    new THREE.Color(0.44, 0.62, 0.28),
    'prop-willow-foliage',
    { normalUpBlend: 0.58, useInstLit: true, tintVariance: 0.16 }
  );

  const propMaxS = path.isCircuit ? path.totalLength : path.totalLength + 260;
  const chunkCount = Math.max(4, Math.round(propMaxS / 150));
  const chunkSpan = propMaxS / chunkCount;
  const propChunks: PropChunk[] = [];
  const boulderChunks: BoulderChunkColliderData[] = [];
  const solidSigns: SolidStructureColliderData[] = [];
  const signLanternPositions: THREE.Vector3[] = [];
  const trackClearance = new TrackClearanceIndex(path);

  const laneVert = new THREE.Vector3();
  /** How far (m) a rock on `side` (+-1 along right2D) reaches past a line 0.2 m outside the trail edge, within 3 m along it. */
  const laneIntrusion = (
    geo: THREE.BufferGeometry,
    matrix: THREE.Matrix4,
    s: number,
    branch: PathBranch,
    side: number,
    ledgeY: number
  ): number => {
    const lanes = [-3, 0, 3].map((ds) => path.samplePath(Math.max(0, Math.min(path.totalLength, s + ds)), branch));
    const pos = geo.attributes.position;
    let worst = 0;
    for (let i = 0; i < pos.count; i++) {
      laneVert.fromBufferAttribute(pos as THREE.BufferAttribute, i).applyMatrix4(matrix);
      if (laneVert.y < ledgeY - 0.3) continue;
      for (const l of lanes) {
        const dx = laneVert.x - l.trailPos.x;
        const dz = laneVert.z - l.trailPos.z;
        // Only the lane cross-section this vertex sits beside
        if (Math.abs(dx * -l.right2D.z + dz * l.right2D.x) > 1.6) continue;
        worst = Math.max(worst, l.halfWidth + 0.2 - (dx * l.right2D.x + dz * l.right2D.z) * side);
      }
    }
    return worst;
  };

  const populateChunk = (ci: number) => {
    const sStart = ci * chunkSpan;
    const sEnd = (ci + 1) * chunkSpan;
    // Expand chunk S-bounds to cover long multi-metre hazards (e.g. 114m rock spines) owned by this chunk
    let chunkMinS = sStart;
    let chunkMaxS = sEnd;
    for (const h of path.layout.hazards) {
      if (h.s >= sStart && h.s < sEnd) {
        chunkMinS = Math.min(chunkMinS, h.s - h.length * 0.5 - 4);
        chunkMaxS = Math.max(chunkMaxS, h.s + h.length * 0.5 + 4);
      }
    }
    const chunkGroup = new THREE.Group();
    rootGroup.add(chunkGroup);
    const chunkShadowCasters: THREE.InstancedMesh[] = [];
    const chunkNearMeshes: THREE.InstancedMesh[] = [];
    const chunkFarMeshes: THREE.InstancedMesh[] = [];
    const psA = path.samplePath(Math.min(path.totalLength, sStart), 'main').trailPos;
    const psM = path.samplePath(Math.min(path.totalLength, (sStart + sEnd) * 0.5), 'main').trailPos;
    const psB = path.samplePath(Math.min(path.totalLength, sEnd), 'main').trailPos;
    const chCx = (psA.x + psM.x + psB.x) / 3;
    const chCz = (psA.z + psM.z + psB.z) / 3;
    const chRad =
      Math.max(
        Math.hypot(psA.x - chCx, psA.z - chCz),
        Math.hypot(psB.x - chCx, psB.z - chCz),
        Math.hypot(psM.x - chCx, psM.z - chCz)
      ) + 90;
    propChunks.push({
      sStart: chunkMinS,
      sEnd: chunkMaxS,
      cx: chCx,
      cz: chCz,
      radius: chRad,
      group: chunkGroup,
      nearMeshes: chunkNearMeshes,
      farMeshes: chunkFarMeshes,
      shadowCasters: chunkShadowCasters,
      inShadow: true,
      isNearLod: true,
    });

    const variantEntries: RockInstanceEntry[][] = rockVariants.map(() => []);
    const grassEntries: PlantInstanceEntry[] = [];
    const agaveEntries: PlantInstanceEntry[] = [];
    const cactusEntries: PlantInstanceEntry[] = [];
    const sageEntries: PlantInstanceEntry[] = [];
    const willowEntries: PlantInstanceEntry[] = [];
    const driftwoodEntries: PlantInstanceEntry[] = [];
    const trunkEntries: PlantInstanceEntry[] = [];

    const pushPlant = (list: PlantInstanceEntry[], wx: number, wy: number, wz: number) => {
      const lit = sampleRockLit(wx, wy + 0.35, wz);
      list.push({
        matrix: dummy.matrix.clone(),
        shadowDeficit: lit.shadowDeficit,
        skyDeficit: lit.skyDeficit,
      });
    };

    const pushRock = (
      variantIdx: number,
      shadowDeficit: number,
      skyDeficit: number,
      waterY: number,
      groundY: number
    ) => {
      variantEntries[variantIdx].push({
        matrix: dummy.matrix.clone(),
        shadowDeficit,
        skyDeficit,
        waterY,
        groundY,
      });
    };

    const populateTrailSegment = (branch: PathBranch, segMinS: number, segMaxS: number) => {
      const lo = Math.max(segMinS, sStart);
      const hi = Math.min(segMaxS, sEnd);
      if (hi <= lo) return;

      const isBlockedBridgeOrFork = (s: number) => {
        const ps = path.samplePath(s, branch);
        if (ps.onBridge || ps.wallSide === 0) return true;
        // Keep bridge approaches & landings clear on BOTH branches so cliff-toe rocks never block a bridge portal
        const brPad = path.isCircuit ? 18 : 14;
        if (path.bridges.some((br) => br.branch === branch && (Math.abs(path.wrapDelta(s, br.sStart)) < brPad || Math.abs(path.wrapDelta(s, br.sEnd)) < brPad || (s > br.sStart - brPad && s < br.sEnd + brPad)))) {
          return true;
        }
        if (path.jumpCrossings.some((jc) => jc.branch === branch && s > jc.sTakeoff - jc.kickerLength - 14 && s < jc.sLand + 18)) {
          return true;
        }
        if (path.forkZones.some((fz) => Math.abs(s - fz.sSplitDecision) < 14 || Math.abs(s - fz.sMergeEnd) < 12)) {
          return true;
        }
        // Nothing is left standing where the ledge fell away
        if (branch !== 'main') return false;
        if (path.layout.hazards.some((h) => h.kind === 'washout' && Math.abs(s - h.s) < h.length / 2 + 2)) return true;
        if (path.layout.fords.some((f) => Math.abs(s - f.s) < f.halfLength + 3)) return true;
        if (path.layout.banks.some((b) => s > b.sStart + 4 && s < b.sEnd - 4)) return true;
        // Nothing grows in the dark or across bore tunnel mouths
        const tunPad = path.isCircuit ? 14 : 4;
        if (
          path.layout.tunnels.some(
            (t) =>
              (t.branch ?? 'main') === branch &&
              (Math.abs(path.wrapDelta(s, t.sStart)) < tunPad ||
                Math.abs(path.wrapDelta(s, t.sEnd)) < tunPad ||
                (s > t.sStart - tunPad && s < t.sEnd + tunPad))
          )
        ) {
          return true;
        }
        return false;
      };

      // 1. Hero trailside outcrops & intermittent outer-gorge sandstone parapets (strictly outside riding corridor!)
      for (let s = lo; s < hi; s += propRng.range(4.8, 8.6) * boulderStepScale) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        // wallSign = +1 when cliff wall is on left (-d) & gorge is on right (+d); -1 when on Right Canyon Wall!
        const wallSign = ps.wallSide === 1 ? -1 : 1;

        const nearFeature =
          path.drops.some((dr) => dr.branch === branch && s > dr.sLipStart - 12 && s < dr.sSlopeEnd + 10) ||
          path.kickers.some((k) => k.branch === branch && s > k.sStart - 6 && s < k.sEnd + 8);

        // Inner cliff-toe stratified outcrops (grounded against real terrain on circuits so they NEVER float!)
        const inSX = propRng.range(1.4, 2.8);
        const inSY = propRng.range(1.0, 2.3);
        const inSZ = propRng.range(1.4, 3.0);
        const inRad = Math.max(inSX, inSZ) * 1.28;
        const innerD = path.isCircuit
          ? -wallSign * (ps.halfWidth + 0.45 + inRad * 0.55 + propRng.range(0.0, 0.5))
          : -wallSign * (ps.halfWidth + 0.55 + inRad * 0.86 + propRng.range(0.0, 0.35)); // (the cliff foot is ~1.4 m out)
        const inX = ps.trailPos.x + ps.right2D.x * innerD;
        const inZ = ps.trailPos.z + ps.right2D.z * innerD;
        let placeInner = true;
        let inY = Math.min(ps.ledgeY + propRng.range(0.0, 0.7), ps.ledgeY + inSY * 0.18);
        if (path.isCircuit && worldGeo) {
          const groundCheck = worldGeo.sampleTerrainY(s, inX, ps.ledgeY + 3.2, inZ);
          if (groundCheck === null || groundCheck < ps.ledgeY - 0.8 || groundCheck > ps.ledgeY + 2.8) {
            placeInner = false;
          } else {
            inY = Math.min(groundCheck - inSY * 0.45, ps.ledgeY + inSY * 0.05);
          }
        }
        // Keep cliff-toe boulders strictly clear of any parallel opposite-branch lane or cliff-bore tunnel!
        if (
          placeInner &&
          trackClearance.overlapsTrack(inX, inZ, inRad, inY - inSY, inY + inSY, 0.85, branch)
        ) {
          placeInner = false;
        }
        if (placeInner) {
          dummy.position.set(inX, inY, inZ);
          dummy.rotation.set(
            propRng.range(-0.16, 0.16),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.16, 0.16)
          );
          dummy.scale.set(inSX, inSY, inSZ);
          dummy.updateMatrix();
          // Broad-based canyon_block variants (0 or 1) on circuits & mountain slopes so outcrops never cantilever into thin air
          const inVariant = path.isCircuit || effTheme.isColdMountain ? propRng.int(0, 1) : propRng.int(0, 2);
          // Angular corners reach further than the radius estimate: slide the block out until all of it clears the lane
          const intrusion = laneIntrusion(rockVariants[inVariant], dummy.matrix, s, branch, -wallSign, ps.ledgeY);
          if (intrusion > 0) {
            dummy.position.x += ps.right2D.x * -wallSign * intrusion;
            dummy.position.z += ps.right2D.z * -wallSign * intrusion;
            dummy.updateMatrix();
          }
          const inLit = sampleRockLit(inX, ps.ledgeY + 0.6, inZ);
          pushRock(inVariant, inLit.shadowDeficit, inLit.skyDeficit, -999, ps.ledgeY);
        }

        // Protruding 3D sandstone cliff-face ledges high up (8..18m) & deeply embedded so they NEVER block path or camera.
        // Skip on circuits and sloped mountain ranges (which use angled mountainsides instead of sheer 72-deg canyon walls!).
        if (propRng.chance(0.50) && !path.isCircuit && !effTheme.isColdMountain) {
          const cliffH = propRng.range(8.0, 18.0);
          const retreatEst = Math.pow(cliffH / 38.0, 1.12) * 12.5;
          const crSX = propRng.range(3.0, 5.2);
          const crSY = propRng.range(1.4, 2.6);
          const crSZ = propRng.range(3.0, 5.2);
          const crRad = Math.max(crSX, crSZ) * 1.28;
          const cragD = -wallSign * (ps.halfWidth + 2.4 + retreatEst + crRad * 0.95);
          const crX = ps.trailPos.x + ps.right2D.x * cragD;
          const crZ = ps.trailPos.z + ps.right2D.z * cragD;
          let crY = ps.ledgeY + cliffH;
          let cragGrounded = true;
          if (!path.isCircuit && worldGeo) {
            // Where the wall lies back below the crag, seat it on the slope instead of leaving it hanging
            const slope = worldGeo.sampleTerrainSurface(s, crX, crY, crZ, 10.0);
            if (slope === null) cragGrounded = false;
            else if (slope.y < crY + crSY * 0.1) crY = slope.y - crSY * 0.1;
          }
          if (path.isCircuit && worldGeo) {
            const rockCheck = worldGeo.sampleTerrainY(s, crX, crY + 6.0, crZ);
            if (rockCheck === null || rockCheck < crY - 1.5) cragGrounded = false;
          }
          if (cragGrounded) {
            dummy.position.set(crX, crY, crZ);
            dummy.rotation.set(
              propRng.range(-0.08, 0.08),
              propRng.range(0, Math.PI * 2),
              propRng.range(-0.08, 0.08)
            );
            dummy.scale.set(crSX, crSY, crSZ);
            dummy.updateMatrix();
            const crLit = sampleRockLit(crX, crY, crZ);
            pushRock(propRng.int(0, 2), crLit.shadowDeficit, crLit.skyDeficit, -999, -999);
          }
        }

        // Intermittent outer-gorge framing sandstone parapets (deeply rooted into solid outer lip — NEVER hovering in air!)
        const inForkApproach =
          branch === 'main' &&
          path.forkZones.some((fz) => s > fz.sWidenStart - 6 && s < fz.sSplitDecision + 14);
        if (!nearFeature && !inForkApproach && Math.sin(s * 0.032 + 1.1) > 0.42 && propRng.chance(0.50)) {
          const outSX = propRng.range(1.05, 1.85);
          const outSY = propRng.range(1.25, 2.35);
          const outSZ = propRng.range(1.15, 2.05);
          // Anchor center right on the solid outer shoulder lip (cliff edge is at ps.halfWidth + 0.18)
          // so the inner bulk rests on solid ledge ground while the deep base embeds into the drop face!
          const outerD = wallSign * (ps.halfWidth + 0.04 + outSX * 0.20);
          const outX = ps.trailPos.x + ps.right2D.x * outerD;
          const outZ = ps.trailPos.z + ps.right2D.z * outerD;
          const innerCheckD = wallSign * (ps.halfWidth - 0.18);
          const checkX = ps.trailPos.x + ps.right2D.x * innerCheckD;
          const checkZ = ps.trailPos.z + ps.right2D.z * innerCheckD;
          const sampledCenterY = worldGeo ? worldGeo.sampleTerrainY(s, outX, ps.ledgeY + 1.6, outZ) : ps.ledgeY;
          const sampledShoulderY = worldGeo ? worldGeo.sampleTerrainY(s, checkX, ps.ledgeY + 1.6, checkZ) : ps.ledgeY;
          if (
            sampledCenterY !== null &&
            sampledShoulderY !== null &&
            sampledCenterY >= ps.ledgeY - 1.35 &&
            sampledCenterY <= ps.ledgeY + 1.2 &&
            sampledShoulderY >= ps.ledgeY - 0.55 &&
            sampledShoulderY <= ps.ledgeY + 1.2
          ) {
            const baseAnchorY = Math.min(sampledShoulderY, Math.max(sampledCenterY, ps.ledgeY - 0.45));
            const outY = baseAnchorY - outSY * propRng.range(0.42, 0.54);
            dummy.position.set(outX, outY, outZ);
            dummy.rotation.set(
              propRng.range(-0.10, 0.10),
              propRng.range(0, Math.PI * 2),
              propRng.range(-0.10, 0.10)
            );
            dummy.scale.set(outSX, outSY, outSZ);
            dummy.updateMatrix();
            const outLit = sampleRockLit(outX, ps.ledgeY + 0.4, outZ);
            const nearRiverWaterY = ps.ledgeY - ps.riverY < 8.0 ? ps.riverY : -999;
            // Strictly use broad-based canyon_block variants (0 or 1), never cantilevered cliff_overhang (2)!
            pushRock(propRng.int(0, 1), outLit.shadowDeficit, outLit.skyDeficit, nearRiverWaterY, baseAnchorY);
          }
        }
      }

      // 2. Trail-shoulder scree clusters & flush-embedded low-profile trail cobbles/flagstones
      // (adds crisp 3D shadow-casting rocky depth across the trail without ever obstructing the bike!)
      for (let s = lo; s < hi; s += propRng.range(1.15, 2.05) * mobileStepMult) {
        if (isBlockedBridgeOrFork(s)) continue;
        const nearDropOrKicker =
          path.drops.some((dr) => dr.branch === branch && s > dr.sLipStart - 5 && s < dr.sLipEnd + 6) ||
          path.kickers.some((k) => k.branch === branch && s > k.sStart - 2 && s < k.sEnd + 2);
        if (nearDropOrKicker) continue;
        // Deep sand has swallowed most of the stones
        if (path.surfaceBlend(s, branch) > 0.5) continue;

        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const trailLit = sampleRockLit(ps.trailPos.x, ps.ledgeY + 0.3, ps.trailPos.z);

        // 2a. Clustered angular scree cobbles along both cliff-wall & gorge-rim trail shoulders
        // (Strictly clamped inside the solid outer drop lip so cobbles never overhang into empty air!)
        const clusterCount = propRng.int(2, 4);
        const onWallShoulder = propRng.chance(0.64);
        const mainSide = onWallShoulder ? -wallSign : wallSign;
        const baseD = onWallShoulder
          ? mainSide * ps.halfWidth * propRng.range(0.68, 1.04)
          : mainSide * ps.halfWidth * propRng.range(0.62, 0.86);
        for (let c = 0; c < clusterCount; c++) {
          const sOff = propRng.range(-0.9, 0.9);
          const psC = Math.abs(sOff) > 0.15 ? path.samplePath(Math.min(path.totalLength - 2, Math.max(2, s + sOff)), branch) : ps;
          const minAllowedD = wallSign === -1 ? -(psC.halfWidth - 0.22) : -psC.halfWidth * 1.06;
          const maxAllowedD = wallSign === 1 ? psC.halfWidth - 0.22 : psC.halfWidth * 1.06;
          const d = Math.max(minAllowedD, Math.min(maxAllowedD, baseD + propRng.range(-0.55, 0.55)));
          const sc = propRng.range(0.09, 0.27) * (c === 0 ? 1.15 : 0.78);
          const sy = sc * propRng.range(0.32, 0.56);
          const cx = psC.trailPos.x + psC.right2D.x * d;
          const cz = psC.trailPos.z + psC.right2D.z * d;
          let cy = psC.ledgeY + path.relief.height(psC.s, d, psC.halfWidth, branch) - sy * 0.22;
          if (path.isCircuit && worldGeo && !onWallShoulder) {
            const gY = worldGeo.sampleTerrainY(psC.s, cx, psC.ledgeY + 1.0, cz);
            if (gY === null || gY < psC.ledgeY - 0.55) continue;
            cy = gY - sy * 0.25;
          }
          dummy.position.set(cx, cy, cz);
          dummy.rotation.set(
            propRng.range(-0.20, 0.20),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.20, 0.20)
          );
          dummy.scale.set(sc * propRng.range(0.95, 1.48), sy, sc * propRng.range(0.85, 1.35));
          dummy.updateMatrix();
          pushRock(propRng.chance(0.55) ? 5 : 6, trailLit.shadowDeficit, trailLit.skyDeficit, -999, psC.ledgeY);
        }

        // 2b. Flush-embedded low-profile sandstone flagstones & pebbles across the path crown & outer ruts
        // (strictly 3..6.5cm tall & seated into the dirt so wheels roll naturally over them with real micro-shadows!)
        if (propRng.chance(0.68)) {
          const onCrown = propRng.chance(0.45);
          const midD = onCrown
            ? ps.halfWidth * propRng.range(-0.15, 0.15)
            : (propRng.chance(0.5) ? -1 : 1) * ps.halfWidth * propRng.range(0.36, 0.66);
          const wX = propRng.range(0.14, 0.34);
          const wZ = propRng.range(0.12, 0.30);
          const hY = propRng.range(0.045, 0.095);
          dummy.position.set(
            ps.trailPos.x + ps.right2D.x * midD,
            ps.ledgeY + path.relief.height(s, midD, ps.halfWidth, branch) - hY * 0.36,
            ps.trailPos.z + ps.right2D.z * midD
          );
          dummy.rotation.set(
            propRng.range(-0.10, 0.10),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.10, 0.10)
          );
          dummy.scale.set(wX, hY, wZ);
          dummy.updateMatrix();
          pushRock(propRng.chance(0.55) ? 6 : 5, trailLit.shadowDeficit, trailLit.skyDeficit, -999, ps.ledgeY);
        }
      }

      // 2c. Loose stones kicked out of the wheel rut onto its lips, plus fines shed along the cliff toe.
      // Small & numerous, so they use a low-poly rock, cast no shadow and stop at the near LOD.
      const stoneRng = new SeededRandom(`${path.seed}-stones-${branch}-${ci}`);
      for (let s = lo; s < hi; s += stoneRng.range(0.45, 0.95) * mobileStepMult) {
        if (isBlockedBridgeOrFork(s)) continue;
        if (path.surfaceBlend(s, branch) > 0.5 && !stoneRng.chance(0.15)) continue;
        const ps = path.samplePath(s, branch);
        const toeSide = ps.wallSide === 1 ? 1 : -1;
        const lit = sampleRockLit(ps.trailPos.x, ps.ledgeY + 0.3, ps.trailPos.z);
        const rutD = path.relief.rutCenter(s, ps.halfWidth, branch);
        const count = stoneRng.int(2, 4);
        for (let c = 0; c < count; c++) {
          const atToe = stoneRng.chance(0.34);
          const spread = stoneRng.range(0.62, 1.25) + stoneRng.next() * stoneRng.next() * 1.4;
          const rawD = atToe
            ? toeSide * ps.halfWidth * stoneRng.range(0.8, 1.04)
            : rutD + (stoneRng.chance(0.5) ? -1 : 1) * spread;
          const maxD = ps.halfWidth - 0.15;
          const d = toeSide === 1 ? Math.max(-maxD, rawD) : Math.min(maxD, rawD);
          const surf = path.getSurfaceInfo(s, d, undefined, branch);
          if (surf.isKicker || surf.isDropLip || surf.onBridgeStyle) continue;
          const sc = atToe ? stoneRng.range(0.045, 0.17) : stoneRng.range(0.024, 0.085);
          const sy = sc * stoneRng.range(0.55, 0.9);
          dummy.position.set(
            ps.trailPos.x + ps.right2D.x * d,
            surf.groundY + sy * 0.25,
            ps.trailPos.z + ps.right2D.z * d
          );
          dummy.rotation.set(
            stoneRng.range(-0.5, 0.5),
            stoneRng.range(0, Math.PI * 2),
            stoneRng.range(-0.5, 0.5)
          );
          dummy.scale.set(sc * stoneRng.range(0.9, 1.5), sy, sc * stoneRng.range(0.8, 1.3));
          dummy.updateMatrix();
          pushRock(7, lit.shadowDeficit, lit.skyDeficit, -999, surf.groundY);
        }
      }

      // 3. Sun-Cured Desert Bunchgrass & Indian Ricegrass Tufts
      for (let s = lo; s < hi; s += propRng.range(2.2, 3.6) * grassStepScale) {
        if (isBlockedBridgeOrFork(s)) continue;
        const nearDrop = path.drops.some(
          (dr) => dr.branch === branch && s > dr.sLipStart - 3 && s < dr.sLipEnd + 5
        );
        if (nearDrop) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;

        const clumpCount = propRng.int(1, 2);
        for (let c = 0; c < clumpCount; c++) {
          const onWallSide = propRng.chance(0.64);
          const side = onWallSide ? -wallSign : wallSign;
          const d = onWallSide
            ? side * ps.halfWidth * propRng.range(0.84, 1.06)
            : side * Math.min(ps.halfWidth - 0.18, ps.halfWidth * propRng.range(0.78, 0.94));
          const gx = ps.trailPos.x + ps.right2D.x * d;
          const gz = ps.trailPos.z + ps.right2D.z * d;
          let gy = ps.ledgeY + (onWallSide ? 0.04 : -0.02);
          if (path.isCircuit && worldGeo) {
            const gY = worldGeo.sampleTerrainY(s, gx, ps.ledgeY + 1.2, gz);
            if (gY === null || gY < ps.ledgeY - 0.50 || gY > ps.ledgeY + 1.5) continue;
            gy = gY - 0.03;
          }
          dummy.position.set(gx, gy, gz);
          dummy.rotation.set(
            propRng.range(-0.08, 0.08),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.08, 0.08)
          );
          const sc = propRng.range(0.75, 1.38);
          dummy.scale.set(sc, sc * propRng.range(0.82, 1.22), sc);
          dummy.updateMatrix();
          pushPlant(grassEntries, gx, gy, gz);
        }
      }

      // 4. Sculpted Fibonacci-Spiral Desert Agave / Banana Yucca Rosettes (disabled on cold mountain biomes)
      if (allowAgave) {
        for (let s = lo; s < hi; s += propRng.range(10, 17) * agaveStepScale) {
          if (isBlockedBridgeOrFork(s)) continue;
          const ps = path.samplePath(s, branch);
          const wallSign = ps.wallSide === 1 ? -1 : 1;
          const onWallSide = propRng.chance(0.62) || ps.halfWidth < 3;
          const side = onWallSide ? -wallSign : wallSign;
          const d = onWallSide
            ? side * ps.halfWidth * propRng.range(0.90, 1.06)
            : side * Math.min(ps.halfWidth - 0.22, ps.halfWidth * propRng.range(0.82, 0.93));
          const ax = ps.trailPos.x + ps.right2D.x * d;
          const az = ps.trailPos.z + ps.right2D.z * d;
          let ay = ps.ledgeY - 0.01;
          if (path.isCircuit && worldGeo) {
            const gY = worldGeo.sampleTerrainY(s, ax, ps.ledgeY + 1.2, az);
            if (gY === null || gY < ps.ledgeY - 0.50 || gY > ps.ledgeY + 1.5) continue;
            ay = gY - 0.03;
          }
          dummy.position.set(ax, ay, az);
          dummy.rotation.set(propRng.range(-0.08, 0.08), propRng.range(0, Math.PI * 2), propRng.range(-0.08, 0.08));
          dummy.scale.setScalar(propRng.range(0.85, 1.40));
          dummy.updateMatrix();
          pushPlant(agaveEntries, ax, ay, az);
        }
      }

      // 4b. Clumping Desert Prickly Pear Cacti tucked strictly on solid cliff-toe apron or rim shoulder (disabled on mountain biomes)
      if (allowCactus) {
        for (let s = lo; s < hi; s += propRng.range(18, 32) * cactusStepScale) {
          if (isBlockedBridgeOrFork(s)) continue;
          const ps = path.samplePath(s, branch);
          const wallSign = ps.wallSide === 1 ? -1 : 1;
          const onWallSide = propRng.chance(0.80) || ps.halfWidth < 3;
          const d = onWallSide
            ? -wallSign * (ps.halfWidth + propRng.range(0.15, 0.92))
            : wallSign * (ps.halfWidth - propRng.range(0.05, 0.25));
          const cx = ps.trailPos.x + ps.right2D.x * d;
          const cz = ps.trailPos.z + ps.right2D.z * d;
          const sampledY = worldGeo ? worldGeo.sampleTerrainY(s, cx, ps.ledgeY + 1.2, cz) : null;
          if (worldGeo && path.isCircuit && sampledY === null) continue;
          if (sampledY !== null && sampledY < ps.ledgeY - 0.65) continue;
          const cy = (sampledY !== null ? sampledY : ps.ledgeY) - 0.03;
          dummy.position.set(cx, cy, cz);
          dummy.rotation.set(propRng.range(-0.08, 0.08), propRng.range(0, Math.PI * 2), propRng.range(-0.08, 0.08));
          dummy.scale.setScalar(propRng.range(0.75, 1.18));
          dummy.updateMatrix();
          pushPlant(cactusEntries, cx, cy, cz);
        }
      }

      // 5. Gnarled Branching Desert Sagebrush & Utah Juniper Shrubs strictly grounded on cliff toes & rim shoulders
      if (allowSage) {
        for (let s = lo; s < hi; s += propRng.range(7.5, 13.5) * sageStepScale) {
          if (isBlockedBridgeOrFork(s)) continue;
          const ps = path.samplePath(s, branch);
          const wallSign = ps.wallSide === 1 ? -1 : 1;
          const onWallSide = propRng.chance(0.76) || ps.halfWidth < 3;
          const d = onWallSide
            ? -wallSign * (ps.halfWidth + propRng.range(0.40, 1.15))
            : wallSign * (ps.halfWidth - propRng.range(0.02, 0.28));
          const jx = ps.trailPos.x + ps.right2D.x * d;
          const jz = ps.trailPos.z + ps.right2D.z * d;
          const sampledY = worldGeo ? worldGeo.sampleTerrainY(s, jx, ps.ledgeY + 1.5, jz) : null;
          if (worldGeo && path.isCircuit && sampledY === null) continue;
          if (sampledY !== null && sampledY < ps.ledgeY - 0.85) continue;
          const jy = (sampledY !== null ? sampledY : ps.ledgeY) - 0.04;
          dummy.position.set(jx, jy, jz);
          dummy.rotation.set(
            propRng.range(-0.10, 0.10),
            propRng.range(0, Math.PI * 2),
            propRng.range(-0.10, 0.10)
          );
          const sc = propRng.range(0.92, 1.65);
          dummy.scale.set(sc * propRng.range(0.92, 1.25), sc * propRng.range(0.84, 1.16), sc);
          dummy.updateMatrix();
          pushPlant(sageEntries, jx, jy, jz);
        }
      }

      // 5b. Gnarled Sun-Bleached Desert Juniper Driftwood & Deadwood Snags along dry cliff toes
      for (let s = lo; s < hi; s += propRng.range(26, 46)) {
        if (isBlockedBridgeOrFork(s)) continue;
        const ps = path.samplePath(s, branch);
        const wallSign = ps.wallSide === 1 ? -1 : 1;
        const d = -wallSign * (ps.halfWidth + propRng.range(0.65, 1.45));
        const dx = ps.trailPos.x + ps.right2D.x * d;
        const dz = ps.trailPos.z + ps.right2D.z * d;
        const sampledY = worldGeo ? worldGeo.sampleTerrainY(s, dx, ps.ledgeY + 1.5, dz) : null;
        if (worldGeo && path.isCircuit && sampledY === null) continue;
        if (sampledY !== null && sampledY < ps.ledgeY - 0.75) continue;
        const dy = (sampledY !== null ? sampledY : ps.ledgeY) - 0.03;
        dummy.position.set(dx, dy, dz);
        dummy.rotation.set(propRng.range(-0.12, 0.12), propRng.range(0, Math.PI * 2), propRng.range(-0.12, 0.12));
        dummy.scale.setScalar(propRng.range(0.85, 1.48));
        dummy.updateMatrix();
        pushPlant(driftwoodEntries, dx, dy, dz);
      }
    };

    // Populate entire main route + every diverging 'alt' high line (when present)!
    populateTrailSegment('main', path.isCircuit ? 4 : 12, path.isCircuit ? path.totalLength - 4 : path.totalLength - 22);
    for (const fz of path.forkZones) {
      if (fz.forkBridge) {
        const altEnd = fz.returnBridge ? fz.returnBridge.sStart - 4 : fz.sMergeEnd - 6;
        populateTrailSegment('alt', fz.forkBridge.sEnd + 4, altEnd);
      }
    }

    // 6. Grounded Riverbank Boulder Clusters, Half-Submerged Waterline Schist Rocks & Riparian Scrub
    placeHazards(path, sStart, sEnd, {
      rockExtent: (v) => rockExtents[v],
      rock: (v, position, rotation, scale, groundY, sAt) => {
        dummy.position.copy(position);
        dummy.rotation.copy(rotation);
        dummy.scale.copy(scale);
        dummy.updateMatrix();
        // Freshly broken rock outdoors gets a subtle contrast lift; cave stalagmites darken cleanly under cavern roofs!
        const lit = sampleRockLit(position.x, groundY + 0.5, position.z);
        const cover = path.tunnelCover(sAt);
        const shadowDef = Math.max(lit.shadowDeficit * 0.7, cover * 0.86);
        const skyDef = Math.max(cover * 0.80, Math.max(-0.5, lit.skyDeficit - 0.55) * (1 - cover * 0.85));
        pushRock(v, shadowDef, skyDef, -999, groundY);
      },
      log: (position, rotation, scale) => {
        dummy.position.copy(position);
        dummy.rotation.copy(rotation);
        dummy.scale.copy(scale);
        dummy.updateMatrix();
        dummy.rotation.order = 'XYZ';
        pushPlant(trunkEntries, position.x, position.y, position.z);
      },
    });

    const placeRiverRock = (
      sPos: number,
      signedDist: number,
      scX: number,
      scY: number,
      scZ: number,
      variantIdx: number,
      buryFrac: number
    ) => {
      const sClamped = Math.max(6, Math.min(propMaxS - 6, sPos));
      const dwR = path.sampleExtendedDualWall(sClamped);
      const bx = dwR.riverCenter.x + dwR.riverRight2D.x * signedDist;
      const bz = dwR.riverCenter.z + dwR.riverRight2D.z * signedDist;
      const bRad = Math.max(scX, scZ) * 1.24;
      if (path.isCircuit) {
        // Keep river boulders strictly clear of ANY low circuit shelf, horseshoe bridge, or jump landing!
        for (let ts = 0; ts < path.totalLength; ts += 10) {
          const psR = path.samples[ts];
          if (Math.abs(psR.ledgeY - dwR.riverY) < 24.0) {
            if (Math.hypot(bx - psR.trailPos.x, bz - psR.trailPos.z) < psR.halfWidth + bRad + 5.0) return;
          }
        }
      } else if (sClamped <= path.totalLength + 12) {
        const psR = path.samplePath(Math.min(path.totalLength, sClamped), 'main');
        const distToTrail = Math.hypot(bx - psR.trailPos.x, bz - psR.trailPos.z);
        // Strictly keep clear of the low finish-line bike trail!
        if (distToTrail < psR.halfWidth + bRad + 3.2 && Math.abs(psR.ledgeY - psR.riverY) < 22.0) return;
      }

      let bedY = dwR.riverY + 0.15;
      let shadowDeficit = 0.32;
      let skyDeficit = 0.34;
      if (worldGeo) {
        const env = worldGeo.sampleRiverEnvironment(sClamped, signedDist, bx, dwR.riverY, bz);
        bedY = dwR.riverY - env.waterDepth;
        shadowDeficit = env.shadowDeficit;
        skyDeficit = env.skyDeficit;
        if (Math.abs(signedDist) >= dwR.riverHalfWidth - 0.5) {
          const meshY = worldGeo.sampleTerrainY(sClamped, bx, bedY + 5.0, bz);
          if (meshY !== null) {
            // Reject steep gorge-wall hits so riverbank boulders never perch high up vertical cliffs
            if (meshY > dwR.riverY + 6.5) return;
            bedY = meshY;
          } else if (path.isCircuit) {
            // Never float a riverbank boulder when terrain sample misses!
            return;
          }
        }
      }

      // Seat the boulder deeply into the actual riverbank / riverbed height so it NEVER hovers or perches awkwardly!
      const centerY = bedY + scY * (0.44 - buryFrac);
      dummy.position.set(bx, centerY, bz);
      dummy.rotation.set(
        propRng.range(-0.26, 0.26),
        propRng.range(0, Math.PI * 2),
        propRng.range(-0.26, 0.26)
      );
      dummy.scale.set(scX, scY, scZ);
      dummy.updateMatrix();
      pushRock(variantIdx, shadowDeficit, skyDeficit, dwR.riverY, bedY);
    };

    const riverMaxS = path.isCircuit ? path.canyonLength : propMaxS;
    for (let s = Math.max(18, sStart); s < Math.min(riverMaxS, sEnd); s += propRng.range(10, 19)) {
      const dw = path.sampleExtendedDualWall(s);
      for (const side of [-1, 1]) {
        if (propRng.chance(willowChance)) {
          const bankDist = dw.riverHalfWidth + propRng.range(2.6, 8.8);
          const bx = dw.riverCenter.x + dw.riverRight2D.x * side * bankDist;
          const bz = dw.riverCenter.z + dw.riverRight2D.z * side * bankDist;
          if (path.isCircuit) {
            let hitsTrack = false;
            for (let ts = 0; ts < path.totalLength; ts += 10) {
              const psCheck = path.samples[ts];
              if (
                Math.abs(psCheck.ledgeY - dw.riverY) < 22.0 &&
                Math.hypot(bx - psCheck.trailPos.x, bz - psCheck.trailPos.z) < psCheck.halfWidth + 5.0
              ) {
                hitsTrack = true;
                break;
              }
            }
            if (hitsTrack) continue;
          } else if (s <= path.totalLength + 12) {
            const psCheck = path.samplePath(Math.min(path.totalLength, s), 'main');
            if (
              Math.hypot(bx - psCheck.trailPos.x, bz - psCheck.trailPos.z) < psCheck.halfWidth + 3.4 &&
              Math.abs(psCheck.ledgeY - psCheck.riverY) < 20.0
            ) {
              continue;
            }
          }
          let bushY = dw.riverY + 0.18;
          let shadowD = 0.35;
          let skyD = 0.35;
          if (worldGeo) {
            const env = worldGeo.sampleRiverEnvironment(s, side * bankDist, bx, dw.riverY, bz);
            bushY = Math.max(dw.riverY + 0.08, dw.riverY - env.waterDepth - 0.06);
            const meshY = worldGeo.sampleTerrainY(s, bx, bushY + 4.5, bz);
            if (meshY !== null) {
              if (meshY > dw.riverY + 5.5) continue;
              if (meshY >= dw.riverY - 0.15) bushY = meshY - 0.05;
            } else if (path.isCircuit) {
              continue;
            }
            shadowD = env.shadowDeficit;
            skyD = env.skyDeficit;
          }
          dummy.position.set(bx, bushY, bz);
          const sc = propRng.range(1.4, 2.8);
          dummy.scale.set(sc * propRng.range(0.95, 1.28), sc * propRng.range(0.85, 1.15), sc);
          dummy.rotation.set(propRng.range(-0.08, 0.08), propRng.range(0, Math.PI * 2), propRng.range(-0.08, 0.08));
          dummy.updateMatrix();
          willowEntries.push({
            matrix: dummy.matrix.clone(),
            shadowDeficit: shadowD,
            skyDeficit: skyD,
          });

          // Occasional washed-up bleached river driftwood log on gravel bars
          if (propRng.chance(0.28)) {
            dummy.position.set(bx + propRng.range(-1.8, 1.8), bushY - 0.04, bz + propRng.range(-1.8, 1.8));
            dummy.rotation.set(propRng.range(-0.1, 0.1), propRng.range(0, Math.PI * 2), propRng.range(-0.1, 0.1));
            dummy.scale.setScalar(propRng.range(1.15, 2.05));
            dummy.updateMatrix();
            driftwoodEntries.push({
              matrix: dummy.matrix.clone(),
              shadowDeficit: shadowD,
              skyDeficit: skyD,
            });
          }
        }

        // 6a. Organic Riverbank Rockfall & Talus Megaboulder Clusters (1 hero + 2..4 flanking satellite boulders)
        if (propRng.chance(riverRockChance)) {
          const heroDist = side * (dw.riverHalfWidth + propRng.range(2.2, 11.5));
          const hSX = propRng.range(2.4, 5.2);
          const hSY = propRng.range(1.8, 3.8);
          const hSZ = propRng.range(2.2, 4.8);
          const heroVariant = propRng.chance(0.55) ? propRng.int(3, 4) : propRng.int(0, 1);
          placeRiverRock(s, heroDist, hSX, hSY, hSZ, heroVariant, propRng.range(0.36, 0.50));

          const satCount = propRng.int(2, 4);
          for (let k = 0; k < satCount; k++) {
            const satS = s + propRng.range(-4.5, 4.5);
            const satDist = heroDist + propRng.range(-3.6, 3.6);
            const sSX = propRng.range(0.85, 2.3);
            const sSY = propRng.range(0.65, 1.8);
            const sSZ = propRng.range(0.80, 2.2);
            const satVariant = propRng.chance(0.70) ? propRng.int(3, 4) : 5;
            placeRiverRock(satS, satDist, sSX, sSY, sSZ, satVariant, propRng.range(0.32, 0.48));
          }
        }

        // 6b. Half-Submerged Water's-Edge River Boulders (wet dark glossy lower halves emerging from shallow water!)
        if (propRng.chance(shoreRockChance)) {
          const shoreS = s + propRng.range(-3.5, 3.5);
          const shoreDist = side * (dw.riverHalfWidth + propRng.range(-2.2, 1.8));
          const wSX = propRng.range(1.4, 3.2);
          const wSY = propRng.range(1.0, 2.2);
          const wSZ = propRng.range(1.3, 3.0);
          placeRiverRock(shoreS, shoreDist, wSX, wSY, wSZ, propRng.int(3, 4), propRng.range(0.34, 0.48));

          // Small companion river cobble beside the waterline boulder
          if (propRng.chance(0.7)) {
            placeRiverRock(
              shoreS + propRng.range(-2.2, 2.2),
              shoreDist + propRng.range(-1.6, 1.6),
              propRng.range(0.55, 1.25),
              propRng.range(0.45, 0.95),
              propRng.range(0.55, 1.20),
              propRng.chance(0.6) ? 3 : 5,
              0.38
            );
          }
        }
      }
    }

    const chunkBoulders: { variantIdx: number; matrix: THREE.Matrix4 }[] = [];
    for (let v = 0; v < rockVariants.length; v++) {
      const entries = variantEntries[v];
      if (entries.length === 0) continue;
      // Solid boulders, outcrops (0..4) & cave stalagmites (8 -> farSlot 5); flush cobbles/pebbles (5..7) don't block shots
      const farSlot = v < 5 ? v : v === 8 ? 5 : -1;
      if (farSlot >= 0) {
        for (let i = 0; i < entries.length; i++) {
          chunkBoulders.push({ variantIdx: farSlot, matrix: entries[i].matrix });
        }
      }
      const baseGeo = rockVariants[v];
      const instGeo = new THREE.BufferGeometry();
      instGeo.setAttribute('position', baseGeo.attributes.position);
      instGeo.setAttribute('normal', baseGeo.attributes.normal);
      instGeo.setAttribute('aVertexAO', baseGeo.attributes.aVertexAO);
      if (baseGeo.index) instGeo.setIndex(baseGeo.index);

      const metaArr = new Float32Array(entries.length * 4);
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        metaArr[i * 4] = e.shadowDeficit;
        metaArr[i * 4 + 1] = e.skyDeficit;
        metaArr[i * 4 + 2] = e.waterY;
        metaArr[i * 4 + 3] = e.groundY;
      }
      const metaAttr = new THREE.InstancedBufferAttribute(metaArr, 4);
      instGeo.setAttribute('aInstGeoMeta', metaAttr);
      disposableInstGeos.push(instGeo);

      const inst = new THREE.InstancedMesh(instGeo, rockMat, entries.length);
      // Tiny 3..6cm flush trail cobbles/flagstones (farSlot < 0) are below shadow normalBias and skip CSM cascades
      const castsShadow = farSlot >= 0;
      inst.castShadow = castsShadow;
      if (!castsShadow) inst.userData.skipFarCascade = true;
      if (castsShadow) chunkShadowCasters.push(inst);
      inst.receiveShadow = true;
      for (let i = 0; i < entries.length; i++) inst.setMatrixAt(i, entries[i].matrix);
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      chunkGroup.add(inst);
      chunkNearMeshes.push(inst);

      // 2nd-tier Far LOD for hero boulders & cave stalagmites (~75% fewer vertices beyond 135m!)
      if (farSlot >= 0) {
        const farBase = rockVariantsFar[farSlot];
        const farInstGeo = new THREE.BufferGeometry();
        farInstGeo.setAttribute('position', farBase.attributes.position);
        farInstGeo.setAttribute('normal', farBase.attributes.normal);
        farInstGeo.setAttribute('aVertexAO', farBase.attributes.aVertexAO);
        if (farBase.index) farInstGeo.setIndex(farBase.index);
        farInstGeo.setAttribute('aInstGeoMeta', metaAttr);
        disposableInstGeos.push(farInstGeo);

        const farInst = new THREE.InstancedMesh(farInstGeo, rockMat, entries.length);
        farInst.castShadow = false;
        farInst.receiveShadow = true;
        farInst.instanceMatrix = inst.instanceMatrix;
        farInst.boundingSphere = inst.boundingSphere;
        farInst.visible = false;
        chunkGroup.add(farInst);
        chunkFarMeshes.push(farInst);
      }
    }
    boulderChunks.push({ sStart: chunkMinS, sEnd: chunkMaxS, entries: chunkBoulders });

    const addPlantInstances = (
      baseGeo: THREE.BufferGeometry,
      mat: THREE.Material,
      entries: PlantInstanceEntry[],
      castShadow: boolean,
      lodTier: 'both' | 'near' | 'far' = 'both'
    ) => {
      if (entries.length === 0) return;
      const instGeo = new THREE.BufferGeometry();
      instGeo.setAttribute('position', baseGeo.attributes.position);
      instGeo.setAttribute('normal', baseGeo.attributes.normal);
      if (baseGeo.attributes.color) instGeo.setAttribute('color', baseGeo.attributes.color);
      if (baseGeo.attributes.uv) instGeo.setAttribute('uv', baseGeo.attributes.uv);
      if (baseGeo.index) instGeo.setIndex(baseGeo.index);

      const litArr = new Float32Array(entries.length * 2);
      for (let i = 0; i < entries.length; i++) {
        litArr[i * 2] = entries[i].shadowDeficit;
        litArr[i * 2 + 1] = entries[i].skyDeficit;
      }
      instGeo.setAttribute('aInstLit', new THREE.InstancedBufferAttribute(litArr, 2));
      disposableInstGeos.push(instGeo);

      const inst = new THREE.InstancedMesh(instGeo, mat, entries.length);
      inst.castShadow = castShadow && lodTier !== 'far';
      // Alpha-cutout foliage cards & low scrub skip the depth-override far CSM atlas (near cascade handles them with alphaTest)
      inst.userData.skipFarCascade = true;
      if (inst.castShadow) chunkShadowCasters.push(inst);
      inst.receiveShadow = true;
      for (let i = 0; i < entries.length; i++) inst.setMatrixAt(i, entries[i].matrix);
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      if (lodTier === 'near') {
        chunkNearMeshes.push(inst);
      } else if (lodTier === 'far') {
        inst.visible = false;
        chunkFarMeshes.push(inst);
      }
      chunkGroup.add(inst);
    };

    const castFloraShadow = !isSoftware && !isMobileLite;
    addPlantInstances(grassGeo, grassMat, grassEntries, false, 'near');
    addPlantInstances(agaveGeo, agaveMat, agaveEntries, castFloraShadow, 'both');
    addPlantInstances(cactusGeo, cactusMat, cactusEntries, !isSoftware, 'both');
    addPlantInstances(driftwoodGeo, shrubWoodMat, driftwoodEntries, castFloraShadow, 'both');
    addPlantInstances(trunkGeo, trunkMat, trunkEntries, true, 'both');
    addPlantInstances(sageRig.woodGeo, shrubWoodMat, sageEntries, castFloraShadow, 'near');
    addPlantInstances(sageRig.foliageGeo, sageFoliageMat, sageEntries, castFloraShadow, 'near');
    addPlantInstances(sageFarFoliageGeo, sageFoliageMat, sageEntries, false, 'far');
    addPlantInstances(willowRig.woodGeo, shrubWoodMat, willowEntries, castFloraShadow, 'near');
    addPlantInstances(willowRig.foliageGeo, willowFoliageMat, willowEntries, castFloraShadow, 'near');
    addPlantInstances(willowFarFoliageGeo, willowFoliageMat, willowEntries, false, 'far');
  };

  let postMat!: THREE.MeshStandardMaterial;
  let dropSignMat!: THREE.MeshStandardMaterial;
  let bridgeSignMat!: THREE.MeshStandardMaterial;
  let turnSigns!: ReturnType<typeof buildTurnSigns>;
  let lanternIronMat!: THREE.MeshStandardMaterial;
  let lanternGlowMat!: THREE.MeshStandardMaterial;
  let biomeFormations!: ReturnType<typeof buildBiomeFormations>;
  let biomeTrees!: ReturnType<typeof buildBiomeTrees>;

  const buildSignsStep = () => {
    // 7. Rustic Weathered Timber Warning Posts before Strata Drops AND Mandatory Gorge Bridge Crossings
    postMat = new THREE.MeshStandardMaterial({ color: 0x563620, roughness: 0.9 });
    applyCanyonAerialHaze(postMat, uniforms, 'prop-post');
    dropSignMat = new THREE.MeshStandardMaterial({
      map: createWarningBoardTexture('DROP', '#d47e28'),
      roughness: 0.76,
    });
    applyCanyonAerialHaze(dropSignMat, uniforms, 'prop-sign-drop');
    bridgeSignMat = new THREE.MeshStandardMaterial({
      map: createWarningBoardTexture('BRIDGE', '#d6a034'),
      roughness: 0.76,
    });
    applyCanyonAerialHaze(bridgeSignMat, uniforms, 'prop-sign-bridge');

    turnSigns = buildTurnSigns(path, postGeo, postMat, (mat, key) => applyCanyonAerialHaze(mat, uniforms, key));
    rootGroup.add(turnSigns.group);
    lanternIronMat = new THREE.MeshStandardMaterial({ color: 0x26211e, roughness: 0.55, metalness: 0.78 });
    applyCanyonAerialHaze(lanternIronMat, uniforms, 'prop-lantern-iron');
    const isWarmLitTheme =
      effTheme.timeOfDayId === 'dawn' || effTheme.timeOfDayId === 'sunset' || effTheme.rainIntensity > 0.15;
    lanternGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffb65c,
      emissive: 0xff7b1c,
      emissiveIntensity: isWarmLitTheme ? 3.4 : 0.75,
      roughness: 0.22,
    });

    const attachSignLantern = (wx: number, wy: number, wz: number, sAt: number) => {
      const glass = new THREE.Mesh(lanternGlassGeo, lanternGlowMat);
      glass.position.set(wx, wy, wz);
      const cap = new THREE.Mesh(lanternCageGeo, lanternIronMat);
      cap.position.y = 0.11;
      glass.add(cap);
      rootGroup.add(glass);
      solidSigns.push({ sStart: sAt - 4, sEnd: sAt + 4, object: glass });
      signLanternPositions.push(new THREE.Vector3(wx, wy, wz));
    };

    for (const dr of path.drops) {
      for (const lead of [28, 13]) {
        const sSign = Math.max(40, dr.sLipStart - lead);
        const ps = path.samplePath(sSign, dr.branch);
        if (ps.onBridge) continue;
        const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
        const wallSign = ps.wallSide === 1 ? -1 : 1; // +1 => wall on left (-d), gorge lip on right (+d)
        const sideSign = lead === 28 ? -wallSign : wallSign;
        const onWallSide = sideSign === -wallSign;
        // Place strictly outside the rideable lane right at the cliff toe or anchored into the outer shoulder lip
        const dPost = sideSign * (ps.halfWidth + (onWallSide ? 0.96 : 0.16));
        const dBoard = dPost + sideSign * (onWallSide ? 0.0 : 0.14);

        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(
          ps.trailPos.x + ps.right2D.x * dPost,
          ps.ledgeY + 0.60,
          ps.trailPos.z + ps.right2D.z * dPost
        );
        post.castShadow = true;

        const board = new THREE.Mesh(signGeo, dropSignMat);
        board.position.set(
          ps.trailPos.x + ps.right2D.x * dBoard,
          ps.ledgeY + 1.5,
          ps.trailPos.z + ps.right2D.z * dBoard
        );
        board.rotation.y = yaw;
        board.castShadow = true;

        rootGroup.add(post, board);
        solidSigns.push(
          { sStart: sSign - 4, sEnd: sSign + 4, object: post },
          { sStart: sSign - 4, sEnd: sSign + 4, object: board }
        );
      }
    }

    // Bridge approach marker posts on mandatory & main-merge crossings
    for (const br of path.bridges) {
      if (br.role === 'optional_fork') continue;
      const sWarn = path.isCircuit ? path.advanceS(br.sStart, -16) : br.sStart - 16;
      const ps = path.samplePath(sWarn, br.branch);
      // Never float bridge warning posts in mid-air over a jump chasm, on another bridge, or inside a bore tunnel!
      if (
        ps.onBridge ||
        ps.wallSide === 0 ||
        path.jumpCrossings.some((jc) => jc.branch === br.branch && sWarn >= jc.sTakeoff - 4 && sWarn <= jc.sLand + 6) ||
        path.layout.tunnels.some((t) => (t.branch ?? 'main') === br.branch && sWarn > t.sStart - 4 && sWarn < t.sEnd + 4)
      ) {
        continue;
      }
      const yaw = Math.atan2(-ps.tangent2D.x, -ps.tangent2D.z);
      const wallSign = ps.wallSide === 1 ? -1 : 1;
      for (const side of [-1, 1]) {
        const onWallSide = side === -wallSign;
        const dPost = side * (ps.halfWidth + (onWallSide ? 0.96 : 0.16));
        const dBoard = dPost + side * (onWallSide ? 0.0 : 0.14);
        const post = new THREE.Mesh(postGeo, postMat);
        post.position.set(
          ps.trailPos.x + ps.right2D.x * dPost,
          ps.ledgeY + 0.60,
          ps.trailPos.z + ps.right2D.z * dPost
        );
        post.castShadow = true;
        const board = new THREE.Mesh(signGeo, bridgeSignMat);
        board.position.set(
          ps.trailPos.x + ps.right2D.x * dBoard,
          ps.ledgeY + 1.5,
          ps.trailPos.z + ps.right2D.z * dBoard
        );
        board.rotation.y = yaw;
        board.castShadow = true;
        rootGroup.add(post, board);
        solidSigns.push(
          { sStart: sWarn - 4, sEnd: sWarn + 4, object: post },
          { sStart: sWarn - 4, sEnd: sWarn + 4, object: board }
        );
        if (side === -wallSign) {
          attachSignLantern(
            ps.trailPos.x + ps.right2D.x * dPost,
            ps.ledgeY + 1.88,
            ps.trailPos.z + ps.right2D.z * dPost,
            sWarn
          );
        }
      }
    }
  };

  const buildFormationsStep = () => {
    biomeFormations = buildBiomeFormations(
      path,
      uniforms,
      worldGeo,
      effTheme,
      isSoftware,
      isMobileLite,
      trackClearance
    );
    rootGroup.add(biomeFormations.group);
  };

  const buildTreesStep = () => {
    biomeTrees = buildBiomeTrees(
      path,
      uniforms,
      worldGeo,
      effTheme,
      isSoftware,
      isMobileLite,
      trackClearance
    );
    rootGroup.add(biomeTrees.group);
  };

  const disposePartial = () => {
    biomeFormations?.dispose();
    biomeTrees?.dispose();
    rockMat.dispose();
    for (const g of disposableInstGeos) g.dispose();
    grassMat.dispose();
    agaveMat.dispose();
    cactusMat.dispose();
    trunkMat.dispose();
    turnSigns?.dispose();
    shrubWoodMat.dispose();
    sageFoliageMat.dispose();
    willowFoliageMat.dispose();
    lanternIronMat?.dispose();
    lanternGlowMat?.dispose();
    postMat?.dispose();
    dropSignMat?.dispose();
    bridgeSignMat?.dispose();
  };

  const finalize = (): PropInstancerRig => ({
    group: rootGroup,
    rockVariantGeos: rockVariantsFar,
    boulderChunks,
    solidSigns,
    signLanternPositions,
    updateVisibility(playerS: number, playerPos?: THREE.Vector3) {
      biomeFormations.updateVisibility(playerS, playerPos);
      biomeTrees.updateVisibility(playerS, playerPos);
      const spatial = path.isCircuit && playerPos !== undefined;
      for (let i = 0; i < propChunks.length; i++) {
        const pc = propChunks[i];
        let visible: boolean;
        let wantNear: boolean;
        let wantShadow: boolean;
        if (spatial) {
          const dist = Math.hypot(pc.cx - playerPos.x, pc.cz - playerPos.z) - pc.radius;
          visible = dist < 760;
          wantNear = dist < 310;
          wantShadow = visible && dist < 110;
        } else {
          visible = pc.sEnd >= playerS - 160 && pc.sStart <= playerS + 680;
          wantNear = pc.sEnd >= playerS - 110 && pc.sStart <= playerS + 285;
          wantShadow = visible && pc.sEnd >= playerS - 75 && pc.sStart <= playerS + 90;
        }
        pc.group.visible = visible;
        if (visible) {
          if (wantNear !== pc.isNearLod) {
            pc.isNearLod = wantNear;
            for (let j = 0; j < pc.nearMeshes.length; j++) pc.nearMeshes[j].visible = wantNear;
            for (let j = 0; j < pc.farMeshes.length; j++) pc.farMeshes[j].visible = !wantNear;
          }
        }
        if (wantShadow !== pc.inShadow) {
          pc.inShadow = wantShadow;
          for (let j = 0; j < pc.shadowCasters.length; j++) {
            pc.shadowCasters[j].castShadow = wantShadow;
          }
        }
      }
      for (let i = 0; i < solidSigns.length; i++) {
        const sg = solidSigns[i];
        let vis: boolean;
        let castSh: boolean;
        if (spatial) {
          const d = Math.hypot(sg.object.position.x - playerPos.x, sg.object.position.z - playerPos.z);
          vis = d < 540;
          castSh = vis && d < 95;
        } else {
          vis = sg.sEnd >= playerS - 120 && sg.sStart <= playerS + 520;
          castSh = vis && sg.sEnd >= playerS - 65 && sg.sStart <= playerS + 85;
        }
        sg.object.visible = vis;
        sg.object.castShadow = castSh;
      }
    },
    dispose() {
      disposePartial();
    },
  });

  return {
    chunkCount,
    populateChunk,
    buildSignsStep,
    buildFormationsStep,
    buildTreesStep,
    disposePartial,
    finalize,
  };
}

export function buildCanyonProps(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  isSoftware = false,
  worldGeo?: CanyonWorldGeometry,
  theme?: CanyonTheme,
  isMobileLite = false
): PropInstancerRig {
  const builder = createCanyonPropsBuilder(path, uniforms, isSoftware, worldGeo, theme, isMobileLite);
  for (let ci = 0; ci < builder.chunkCount; ci++) builder.populateChunk(ci);
  builder.buildSignsStep();
  builder.buildFormationsStep();
  builder.buildTreesStep();
  return builder.finalize();
}

/**
 * Time-sliced async version of buildCanyonProps: warms sculpted boulder/foliage caches,
 * populates prop chunks, warning signs, biome formations, and canyon trees across frames
 * so the browser stays responsive and shows smooth progress.
 */
export async function buildCanyonPropsAsync(
  path: CanyonPath,
  uniforms: CanyonShaderUniforms,
  isSoftware = false,
  worldGeo?: CanyonWorldGeometry,
  theme?: CanyonTheme,
  isMobileLite = false,
  onProgress?: LoadingProgressCallback,
  isCancelled?: () => boolean
): Promise<PropInstancerRig | null> {
  const budget = new FrameBudget(12);
  const lowPolyProps = isSoftware || isMobileLite;
  const heroDetail = lowPolyProps ? 2 : 3;
  const farBoulderDetail = isMobileLite ? 1 : 2;
  const cobbleDetail = lowPolyProps ? 1 : 2;

  onProgress?.(0.02, 'SCULPTING ROCKS & FLORA');
  await budget.yieldNow();
  if (isCancelled?.()) return null;

  const okRocks = await warmCachedRockGeosAsync(heroDetail, farBoulderDetail, cobbleDetail, budget, isCancelled);
  if (!okRocks || isCancelled?.()) return null;

  if (!cachedFloraSignGeos) {
    getCachedFloraSignGeos();
    await budget.yieldIfNeeded();
    if (isCancelled?.()) return null;
  }
  getCachedFoliageSprigTextures('sage_juniper');
  await budget.yieldIfNeeded();
  if (isCancelled?.()) return null;
  getCachedFoliageSprigTextures('river_willow');
  await budget.yieldIfNeeded();
  if (isCancelled?.()) return null;

  const builder = createCanyonPropsBuilder(path, uniforms, isSoftware, worldGeo, theme, isMobileLite);
  onProgress?.(0.16, 'PLACING CANYON PROPS', `ZONE 1 / ${builder.chunkCount}`);
  for (let ci = 0; ci < builder.chunkCount; ci++) {
    if (isCancelled?.()) {
      builder.disposePartial();
      return null;
    }
    builder.populateChunk(ci);
    if (budget.shouldYield()) {
      onProgress?.(
        0.16 + ((ci + 1) / Math.max(1, builder.chunkCount)) * 0.48,
        'PLACING CANYON PROPS',
        `ZONE ${ci + 1} / ${builder.chunkCount}`
      );
      await budget.yieldNow();
    }
  }
  if (isCancelled?.()) {
    builder.disposePartial();
    return null;
  }

  onProgress?.(0.66, 'PLACING TRAIL SIGNS');
  await budget.yieldNow();
  if (isCancelled?.()) {
    builder.disposePartial();
    return null;
  }
  builder.buildSignsStep();

  onProgress?.(0.76, 'SCULPTING CLIFF FORMATIONS');
  await budget.yieldNow();
  if (isCancelled?.()) {
    builder.disposePartial();
    return null;
  }
  builder.buildFormationsStep();

  onProgress?.(0.88, 'GROWING CANYON TREES');
  await budget.yieldNow();
  if (isCancelled?.()) {
    builder.disposePartial();
    return null;
  }
  builder.buildTreesStep();

  onProgress?.(1.0, 'CANYON PROPS READY');
  return builder.finalize();
}
